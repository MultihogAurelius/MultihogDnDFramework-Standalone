import { prepareBatch, commitBatch, visibleBeat, combatEndLine, combatRetryTurnLine } from './combat-chain.js';
import { applyLiveCombatActivation, completeCombatFooter, expandPromptMacros, mergeSnapshotSettings } from '../../public/scripts/multihog/prompt-snapshot.js';
import { applyPromptRegexScripts, REGEX_PLACEMENT } from '../../public/scripts/multihog/prompt-regex.js';
import { measurePromptText } from './prompt-accounting.js';
import { modelCorrection } from './model-correction.js';
import crypto from 'node:crypto';
import { MultihogStateError } from './errors.js';
import { resolvePromptMedia } from './prompt-attachments.js';
import { resolveNarratorName } from './prompt-sources.js';
import { commitNarratorTool, readNarratorToolResults } from './narrator-tool-store.js';
import { CREATE_AREA_MAP_TOOL_NAME } from './map-architect-executor.js';
import { createNarratorDiceTools, DICE_TOOL_NAMES } from './dice-tools.js';
import { executeJoinParty } from './party-recruitment.js';
import { createNarratorStartCombatTool, executeJoinCombatTool } from './combat-initializer.js';
import { INSPECT_CONNECTED_MAP_TOOL, INSPECT_CONNECTED_MAP_TOOL_NAME, createConnectedMapInspector } from './connected-map-inspection.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { START_COMBAT_TOOL_NAME } from '../../public/scripts/multihog/combat-tool-contract.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { attachJourney, executeTravel, survey, SURVEY_TOOL, TRAVEL_TOOL } from './party-travel.js';
import { presentTravelDistances } from '../../public/scripts/multihog/spatial-presentation.js';
import { stripCyoaChoiceBlocks } from '../../public/scripts/extensions/multihog/src/state/present-now.js';
import { isLocationMappingEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { findFooterLocationField, findLatestDungeonLocation, inspectMappedRoomFooter, isOpenCountryLocation, pickActiveSiteForLocation } from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { MAPPED_ROOM_REPAIR, TRAVEL_LOCATION_RETRY, TRAVEL_NARRATION_READY, TRAVEL_NARRATION_RETRY } from '../../public/scripts/multihog/spatial-prompts.js';
import { BENCH_TOOL_NAME } from '../../public/scripts/multihog/bench-contract.js';
import { normalizeBenchRequest } from './bench-timers.js';
import { buildToolInvocationMessage, resolveToolDisplayName } from '../../public/scripts/multihog/tool-invocation-format.js';
import {
    composeNarratorMessages,
    logNarratorToolResult,
    redactSecrets,
    resolveGenerationSecrets,
    resolveProviderEndpoint,
} from './provider-dispatch.js';

const MAX_TOOL_ROUNDS = 8;
const NARRATOR_LEASE_MS = 5 * 60 * 1000;
const STREAM_CHECKPOINT_INTERVAL_MS = 500;
const STREAM_CHECKPOINT_MAX_PENDING_BYTES = 2 * 1024;
const ABORT_CHECK_INTERVAL_MS = 100;
const PRIVATE_NARRATOR_TOOLS = new Set([START_COMBAT_TOOL_NAME, 'join_combat', INSPECT_CONNECTED_MAP_TOOL_NAME]);

function joinProseSegments(prefix, continuation) {
    const pre = String(prefix || '');
    const cont = String(continuation || '');
    if (!pre.trim()) return cont;
    if (!cont.trim()) return pre;
    const cleanPrefix = pre.trimEnd();
    const trimmedPrefix = cleanPrefix.trim();
    const cleanCont = cont.trimStart();
    if (cleanCont.startsWith(trimmedPrefix)) return cleanCont;
    return `${cleanPrefix}\n\n${cleanCont}`;
}

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function currentDraft(chats, run) {
    const chat = chats.getChat(run.chatId);
    return (chat.drafts || []).find(draft => draft.draftId === run.draftId) || null;
}

function applyReplyFormatting(text, snapshot, { isContinue = false } = {}) {
    let out = String(text ?? '');
    const formatting = asObject(snapshot?.replyFormatting);
    if (formatting.collapseNewlines) {
        out = out.replace(/\n{3,}/g, '\n\n');
    }
    if (formatting.trimSentences && !isContinue && out.trim()) {
        const match = out.match(/^([\s\S]*[.!?…"'”’)\]])\s+[^.!?…"'”’)\]]*$/);
        if (match && match[1].trim()) out = match[1];
    }
    const ordinaryScripts = Array.isArray(snapshot?.ordinaryRegexScripts) ? snapshot.ordinaryRegexScripts : [];
    if (ordinaryScripts.length && out) {
        out = applyPromptRegexScripts(out, ordinaryScripts, {
            placement: REGEX_PLACEMENT.AI_OUTPUT,
            depth: 0,
            expandMacros: value => expandPromptMacros(value, snapshot),
        });
    }
    return out;
}

export function reconcileFinalCombatSlices(rawSlices, rawMes, finalMes, snapshot) {
    if (!Array.isArray(rawSlices) || !rawSlices.length) return undefined;
    const raw = String(rawMes ?? '');
    const finalText = String(finalMes ?? '');
    const result = [];
    let prevEnd = 0;
    for (let i = 0; i < rawSlices.length; i++) {
        const entry = rawSlices[i];
        const start = i === 0 ? 0 : Math.min(finalText.length, prevEnd + (finalText.slice(prevEnd, prevEnd + 2) === '\n\n' ? 2 : 0));
        let end;
        if (i === rawSlices.length - 1) {
            end = finalText.length;
        } else {
            const rawPrefix = raw.slice(0, entry.end);
            if (finalText.startsWith(rawPrefix)) {
                end = rawPrefix.length;
            } else {
                const formattedPrefix = applyReplyFormatting(rawPrefix, snapshot, { isContinue: true });
                if (finalText.startsWith(formattedPrefix)) {
                    end = formattedPrefix.length;
                } else {
                    const nextRawStart = rawSlices[i + 1]?.start ?? entry.end;
                    const needle = raw.slice(nextRawStart, nextRawStart + 48).trim();
                    const found = needle ? finalText.indexOf(needle, prevEnd) : -1;
                    if (found >= 0) {
                        let boundary = found;
                        while (boundary > prevEnd && finalText[boundary - 1] === '\n') boundary--;
                        end = boundary;
                    } else {
                        end = Math.min(finalText.length, Math.max(prevEnd, Number(entry.end) || prevEnd));
                    }
                }
            }
        }
        prevEnd = end;
        result.push({
            index: entry.index ?? i,
            start,
            end,
            label: entry.label || '',
            ...(entry.trackerDisplay ? { trackerDisplay: entry.trackerDisplay } : {}),
        });
    }
    return result;
}

function assistantPayload(run, draftPayload) {
    const payload = asObject(draftPayload);
    const mes = applyReplyFormatting(payload.mes, run.promptSnapshot, { isContinue: run.mode === 'continue' });
    const tokenCount = mes ? measurePromptText(mes).textTokens : 0;
    const extra = {
        ...asObject(payload.extra),
        ...(tokenCount > 0 ? { token_count: tokenCount } : {}),
    };
    return {
        ...payload,
        name: payload.name || resolveNarratorName(run),
        is_user: false,
        is_system: false,
        send_date: payload.send_date ?? run.createdAt,
        gen_finished: Date.now(),
        mes,
        extra,
    };
}

async function correctMappedRoom(reply, snapshot, provider, request, observe) {
    if (!snapshot.lore?.maps || !isLocationMappingEnabled(mergeSnapshotSettings(snapshot))) {
        observe?.({ decision: 'mapping-unavailable' });
        return;
    }
    const inspection = inspectMappedRoomFooter(snapshot.lore.maps, reply.mes);
    observe?.(inspection);
    if (inspection.decision === 'ambiguous-site') {
        throw new MultihogStateError('The Location field matches more than one hosted map. The narrative draft was retained.', 'NARRATOR_LOCATION_INVALID', 422);
    }
    if (inspection.decision === 'host-gateway-conflict') {
        throw new MultihogStateError('The Location field appends a direct host gateway as a room inside its child map. The narrative draft was retained.', 'NARRATOR_LOCATION_INVALID', 422);
    }
    const previousLocation = () => findLatestDungeonLocation((snapshot.chat?.messages || []).map(row => row.payload || row));
    if (inspection.decision === 'no-usable-field') {
        const previous = previousLocation();
        if (isOpenCountryLocation(previous)) return;
        const previousSite = pickActiveSiteForLocation(Object.values(snapshot.lore.maps), previous);
        if (previousSite) {
            throw new MultihogStateError('The reply has no usable Location field after a mapped site. The narrative draft was retained.', 'NARRATOR_LOCATION_INVALID', 422);
        }
        return;
    }
    const { repair } = inspection;
    if (!repair) return;
    const { start, end, path, rooms } = repair;
    const setRoom = room => {
        const field = `(Location: ${[...path, room].join(', ')})`;
        reply.mes = reply.mes.slice(0, start) + field + reply.mes.slice(end);
        reply.extra.token_count = measurePromptText(reply.mes).textTokens;
    };
    if (repair.namedRoom) return setRoom(repair.namedRoom);
    const narration = stripCyoaChoiceBlocks(reply.mes.slice(0, start))
        .replace(/(?:\(Status:|\(XP:)[^\r\n]*$/i, '')
        .replace(/^\s*\d+[.)]\s+.*$/gm, '')
        .replace(/[\s*|]+$/, '').slice(-1600);
    const previous = previousLocation();
    const messages = [
        { role: 'system', content: MAPPED_ROOM_REPAIR },
        { role: 'user', content: JSON.stringify({ path: path.join(', '), rooms, previous, narration }) },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
        request.signal?.throwIfAborted();
        let answer = '';
        let rejection;
        try {
            for await (const event of provider.dispatch({ ...request, purpose: 'narrator:location', messages, tools: [] })) {
                if (event.type === 'delta') answer += event.text || '';
                if (event.type === 'tool_call') rejection = 'correction-tool-call';
                if (event.finishReason === 'length') rejection = 'correction-output-truncated';
            }
        } catch {
            request.signal?.throwIfAborted();
            rejection = 'correction-provider-interruption';
        }
        const room = answer.trim();
        if (!rejection && rooms.includes(room)) return setRoom(room);
        observe?.({ decision: 'correction-rejected', attempt: attempt + 1, reason: rejection ?? 'not-an-exact-room' });
        messages.push(...modelCorrection({ message: 'Return just one exact listed room name.' }));
    }
    throw new MultihogStateError('Could not confirm the occupied room after two Location corrections. The narrative draft was retained.', 'NARRATOR_LOCATION_INVALID', 422);
}

function parseToolArguments(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch { return { raw: String(raw) }; }
}

function appendToolMessages(messages, call, result, mapDistanceMode) {
    if (call.name === 'travel' || call.name === 'survey') result = presentTravelDistances(result, mapDistanceMode);
    return [
        ...messages,
        {
            role: 'assistant',
            content: call.assistantContent || '',
            ...(call.providerContinuity ? { providerContinuity: call.providerContinuity } : {}),
            tool_calls: [{
                id: call.id || call.name,
                type: 'function',
                function: { name: call.name, arguments: typeof call.arguments === 'string'
                    ? call.arguments : JSON.stringify(call.arguments || {}) },
            }],
        },
        { role: 'tool', tool_call_id: call.id || call.name, content: typeof result === 'string' ? result : JSON.stringify(result) },
    ];
}

function toInvocation({ call, result, error = false, reasoning = null, promptSnapshot = null }) {
    const rawParameters = call.arguments === undefined
        ? '{}'
        : typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments);
    const rawResult = result === undefined || result === null
        ? ''
        : typeof result === 'string' ? result : JSON.stringify(result);
    return {
        id: call.id,
        displayName: resolveToolDisplayName(call.name, promptSnapshot),
        name: call.name,
        parameters: rawParameters,
        result: rawResult,
        error: Boolean(error),
        signature: call.signature || null,
        reasoning: reasoning || null,
    };
}

function buildIntermediaryMessage({ run, avatar, content, reasoning, reasoningDuration, genStarted, api, model, combatSliceIndex }) {
    if (run.mode === 'continue') return null;
    const text = String(content || '');
    const thought = String(reasoning || '');
    if ((text === '' || text === '...') && !thought) return null;
    return {
        message_id: crypto.randomUUID(),
        ...(avatar ? { original_avatar: avatar, force_avatar: '/thumbnail?type=avatar&file=' + encodeURIComponent(avatar) } : {}),
        name: resolveNarratorName(run),
        is_user: false,
        is_system: false,
        send_date: run.createdAt,
        gen_started: genStarted,
        gen_finished: Date.now(),
        mes: text,
        extra: {
            ...(thought ? {
                reasoning: thought,
                reasoning_type: 'model',
                reasoning_duration: reasoningDuration,
            } : {}),
            ...(api ? { api } : {}),
            ...(model ? { model } : {}),
            is_tool_intermediary: true,
            tool_intermediary_for: run.assistantMessageId,
            source_run_id: run.id,
            ...(Number.isInteger(combatSliceIndex) ? { combat_slice_index: combatSliceIndex } : {}),
        },
    };
}

function roundInterruptMessages({ run, avatar, content, reasoning, reasoningDuration, genStarted, invocations, api, model, combatSliceIndex }) {
    invocations = invocations.filter(item => !PRIVATE_NARRATOR_TOOLS.has(item.name));
    if (!invocations.length) return [];
    const intermediary = buildIntermediaryMessage({ run, avatar, content, reasoning, reasoningDuration, genStarted, api, model, combatSliceIndex });
    const drawer = buildToolInvocationMessage(invocations, {
        api,
        model,
        sendDate: Date.now(),
        sourceRunId: run.id,
        messageId: crypto.randomUUID(),
        combatSliceIndex,
    });
    return [...(intermediary ? [intermediary] : []), drawer];
}

/**
 * Runs a claimed Narrator job: resolve secrets, dispatch the provider, persist
 * each stream chunk to chat_stream_drafts before it is visible, execute
 * first-party tools server-side, and promote the draft when the reply is complete.
 */
export async function executeNarratorJob({
    repository,
    chats,
    lore,
    job,
    provider,
    directories,
    tools = {},
    testHooks = {},
    readSecret,
    registerPendingDraft,
    signal,
}) {
    signal?.throwIfAborted();
    const run = repository.getGenerationRun(job.runId);
    let lastAbortCheckAt = 0;
    const isRunAborted = (force = false) => {
        if (signal?.aborted) return true;
        const now = Date.now();
        if (!force && now - lastAbortCheckAt < ABORT_CHECK_INTERVAL_MS) return false;
        lastAbortCheckAt = now;
        return (typeof repository.getGenerationRunStatus === 'function'
            ? repository.getGenerationRunStatus(run.id)
            : repository.getGenerationRun(run.id).status) === 'aborted';
    };
    if (run.status === 'aborted') return { status: 'aborted' };
    if (!run.promptSnapshot || run.promptSnapshot.status === 'pending' || !run.promptSnapshot.checksum) {
        throw new MultihogStateError('Narrator jobs require a committed prompt snapshot.', 'PROMPT_SNAPSHOT_REQUIRED', 409);
    }
    if (!run.draftId) {
        throw new MultihogStateError('Narrator jobs require a durable stream draft.', 'DRAFT_NOT_FOUND', 404);
    }
    const narratorBaseProfile = run.profile.combatNarrator ?? run.profile;
    const stoppingStrings = run.promptSnapshot.replyFormatting?.stoppingStrings;
    const narratorProfile = Array.isArray(stoppingStrings) && stoppingStrings.length && !narratorBaseProfile?.config?.stop?.length
        ? { ...narratorBaseProfile, config: { ...asObject(narratorBaseProfile.config), stop: stoppingStrings } }
        : narratorBaseProfile;
    resolveProviderEndpoint(narratorProfile);
    const secrets = resolveGenerationSecrets(directories, narratorProfile?.secretRefs, { readSecret });
    const invoke = (name) => testHooks[name]?.();

    let draft = currentDraft(chats, run);
    if (!draft) {
        if (isRunAborted(true)) return { status: 'aborted' };
        throw new MultihogStateError('Narrator jobs require a durable stream draft.', 'DRAFT_NOT_FOUND', 404);
    }
    const api = String(narratorProfile?.provider || '');
    const model = String(narratorProfile?.config?.model || '');
    const avatar = run.promptSnapshot.groupSpeaker?.avatar;
    const interruptMessages = Array.isArray(draft.payload?.interruptMessages)
        ? structuredClone(draft.payload.interruptMessages)
        : [];
    const seenInvocationIds = new Set(interruptMessages.flatMap(msg =>
        Array.isArray(msg?.extra?.tool_invocations) ? msg.extra.tool_invocations.map(item => item.id) : []));
    let dirtyInterrupts = false;

    const liveTracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER).value;
    const composeOptions = {
        userMessageId: run.userMessageId,
        combatSchedule: isCombatMemoActive(liveTracker.currentMemo) ? liveTracker.combatSchedule : null,
        resolveMedia: references => resolvePromptMedia(directories.root, references),
        includeReasoningContinuity: true,
        ...(run.promptSnapshot.maxContext ? {
            maxContext: run.promptSnapshot.maxContext,
            countTokens: list => list.reduce((sum, item) => sum + measurePromptText(typeof item.content === 'string' ? item.content : JSON.stringify(item.content ?? '')).textTokens + 6, 0),
        } : {}),
    };
    let messages = composeNarratorMessages(applyLiveCombatActivation(run.promptSnapshot, liveTracker), composeOptions);
    let initialMessageCount = messages.length;
    let batchStarted = false;
    // Replay any stored tool calls from a resumed run.
    const missingStoredInvocations = [];
    let restNarration;
    let travelled = false;
    let completedTravel = null;
    let retriedTravelNarration = false;
    const mapInspector = isLocationMappingEnabled(mergeSnapshotSettings(run.promptSnapshot))
        ? createConnectedMapInspector(run.promptSnapshot)
        : null;
    let carriedPrefix = Number(draft.payload?.carriedPrefixLength) > 0
        ? String(draft.payload.mes || '').slice(0, Number(draft.payload.carriedPrefixLength))
        : '';
    let carriedReasoning = carriedPrefix ? String(draft.payload?.extra?.reasoning || '') : '';
    let carriedReasoningDuration = carriedPrefix ? (Number(draft.payload?.extra?.reasoning_duration) || 0) : 0;
    let slicePrefix = '';
    for (const stored of readNarratorToolResults(repository.database, run.id)) {
        if (stored.call.name === 'internal_combat_slice') continue;
        if (stored.call.name === 'travel' && stored.result?.moved) {
            travelled = true;
            completedTravel = stored.result;
        }
        if (stored.call.name === 'long_rest') {
            restNarration = stored.result.narration;
            continue;
        }
        if (stored.call.name === INSPECT_CONNECTED_MAP_TOOL_NAME) {
            mapInspector?.replayStored(stored.call, stored.result);
        }
        messages = appendToolMessages(messages, stored.call, stored.result, run.promptSnapshot.mapDistanceMode);
        if (PRIVATE_NARRATOR_TOOLS.has(stored.call.name)) {
            if (!draft.payload?.carriedPrefixLength && !draft.payload?.combatProgress
                && typeof stored.call.assistantContent === 'string' && stored.call.assistantContent.trim()) {
                carriedPrefix = joinProseSegments(carriedPrefix, stored.call.assistantContent);
            }
            continue;
        }
        if (!seenInvocationIds.has(stored.call.id)) {
            missingStoredInvocations.push(toInvocation({
                call: stored.call,
                result: stored.result,
                promptSnapshot: run.promptSnapshot,
            }));
            seenInvocationIds.add(stored.call.id);
        }
    }
    if (['JOIN_COMBAT_UNAVAILABLE', 'JOIN_PARTY_UNAVAILABLE', 'INVALID_DICE_ARGUMENTS', 'BENCH_TOOL_UNAVAILABLE', 'DICE_TOOL_UNAVAILABLE', 'START_COMBAT_TOOL_UNAVAILABLE', 'INSPECT_CONNECTED_MAP_UNAVAILABLE', 'NARRATOR_TOOL_LIMIT', 'NARRATOR_EMPTY_RESPONSE'].includes(job.error?.code)) {
        messages.push(...modelCorrection(job.error));
    }
    const isLiveCombatActive = () => isCombatMemoActive(
        repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER)?.value?.currentMemo,
    );
    if (missingStoredInvocations.length) {
        const storedSliceIndex = draft.payload?.combatProgress?.currentSlice?.index
            ?? draft.payload?.combatProgress?.count
            ?? (isLiveCombatActive() ? 0 : undefined);
        interruptMessages.push(buildToolInvocationMessage(missingStoredInvocations, {
            api,
            model,
            sendDate: Date.now(),
            sourceRunId: run.id,
            messageId: crypto.randomUUID(),
            combatSliceIndex: Number.isInteger(storedSliceIndex) ? storedSliceIndex : undefined,
        }));
        dirtyInterrupts = true;
    }
    if (job.payload?.clientToolResult && job.payload?.clientToolCall) {
        logNarratorToolResult({ runId: run.id, jobId: job.id, call: job.payload.clientToolCall, result: job.payload.clientToolResult, secrets });
        messages = appendToolMessages(messages, job.payload.clientToolCall, job.payload.clientToolResult);
        if (!seenInvocationIds.has(job.payload.clientToolCall.id)) {
            const clientCall = job.payload.clientToolCall;
            const invocation = toInvocation({
                call: clientCall,
                result: job.payload.clientToolResult,
                reasoning: clientCall.reasoning || null,
                promptSnapshot: run.promptSnapshot,
            });
            interruptMessages.push(...roundInterruptMessages({
                run,
                avatar,
                content: clientCall.assistantContent || '',
                reasoning: clientCall.reasoning || '',
                reasoningDuration: Number(clientCall.reasoningDuration) || 0,
                genStarted: Number(draft.payload?.gen_started) || run.createdAt,
                invocations: [invocation],
                api,
                model,
            }));
            seenInvocationIds.add(clientCall.id);
            dirtyInterrupts = true;
        }
    }
    const activeTools = { ...tools };
    delete activeTools[CREATE_AREA_MAP_TOOL_NAME];
    for (const name of DICE_TOOL_NAMES) delete activeTools[name];
    delete activeTools[BENCH_TOOL_NAME];
    delete activeTools[START_COMBAT_TOOL_NAME];
    delete activeTools.join_combat;
    delete activeTools.travel;
    delete activeTools.survey;
    delete activeTools[INSPECT_CONNECTED_MAP_TOOL_NAME];
    if (mapInspector?.available) {
        activeTools[INSPECT_CONNECTED_MAP_TOOL_NAME] = {
            definition: INSPECT_CONNECTED_MAP_TOOL,
            execute: args => mapInspector.inspect(args),
        };
    }
    if (run.promptSnapshot.travel && !isLiveCombatActive()) {
        activeTools.survey = { definition: SURVEY_TOOL, execute: args => survey(run.promptSnapshot.travel, args) };
        activeTools.travel = { definition: TRAVEL_TOOL, execute: executeTravel };
    }
    delete activeTools.join_party;
    if (run.promptSnapshot.joinPartyTool) {
        activeTools.join_party = { definition: run.promptSnapshot.joinPartyTool, execute: executeJoinParty };
    }
    delete activeTools.long_rest;
    if (run.promptSnapshot.longRestTool && !isLiveCombatActive()) {
        activeTools.long_rest = { definition: run.promptSnapshot.longRestTool };
    }
    const diceTools = createNarratorDiceTools(run.promptSnapshot);
    const configured = run.promptSnapshot.components?.['campaign-config']?.value?.customRng;
    const diceNames = new Set([...DICE_TOOL_NAMES, ...Object.keys(diceTools), ...(configured?.tools || []).map(tool => tool.name)]);
    if ([...diceNames].some(name => Object.hasOwn(activeTools, name))) {
        throw new MultihogStateError('Dice tool name conflicts with another tool.', 'INVALID_DICE_TOOL', 409);
    }
    Object.assign(activeTools, diceTools);
    if (run.promptSnapshot.startCombatTool && !isLiveCombatActive()) {
        Object.assign(activeTools, createNarratorStartCombatTool(run.promptSnapshot, {
            rollDie: testHooks.rollInitiativeDie,
        }));
    }
    if (run.promptSnapshot.benchTriggerMode === 'tool' && run.promptSnapshot.benchTool) {
        activeTools[BENCH_TOOL_NAME] = {
            definition: run.promptSnapshot.benchTool,
            execute(args) {
                const request = normalizeBenchRequest(run.promptSnapshot.components?.tracker?.value || {}, args);
                return request ? `Bench recorded for ${request.name} when this reply commits.`
                    : 'Bench rejected. Provide a uniquely named party member, an errand, hours, and a DC.';
            },
        };
    }
    // Keep frozen dice definitions first as encounter and recruitment tools come and go.
    const buildRegisteredTools = () => Object.entries(activeTools)
        .sort(([a], [b]) => Number(diceNames.has(b)) - Number(diceNames.has(a)))
        .map(([name, spec]) => spec.definition || ({
            type: 'function',
            function: { name, description: spec.description || name, parameters: spec.parameters || { type: 'object', properties: {} } },
        }));

    const continuation = run.mode === 'continue'
        ? run.promptSnapshot.chat.messages.find(message => message.id === run.promptSnapshot.targetMessageId)?.payload : null;
    if (run.mode === 'continue' && !continuation) {
        throw new MultihogStateError('The frozen continuation target is missing.', 'INVALID_GENERATION_TARGET', 409);
    }
    const baseRoundPayload = (genStarted = Date.now()) => {
        const next = {
            ...(run.mode === 'continue' ? asObject(continuation) : {}),
            ...(avatar ? { original_avatar: avatar, force_avatar: '/thumbnail?type=avatar&file=' + encodeURIComponent(avatar) } : {}),
            name: resolveNarratorName(run),
            is_user: false,
            is_system: false,
            send_date: run.createdAt,
            gen_started: genStarted,
            mes: continuation ? String(run.promptSnapshot.continuationPrefix ?? continuation.mes ?? '') : '',
            extra: run.mode === 'continue' ? { ...asObject(continuation?.extra) } : {},
            ...(interruptMessages.length ? { interruptMessages: interruptMessages.slice() } : {}),
        };
        return next;
    };
    let payload = baseRoundPayload(Date.now());
    let streamed = false;
    let emittedStreamingEvent = false;
    let pendingBytes = 0;
    let lastCheckpointAt = Date.now();
    let lastEventLoopYieldAt = lastCheckpointAt;
    let hasPreview = false;
    registerPendingDraft?.((includeCheckpointed = false) => pendingBytes || (includeCheckpointed && hasPreview)
        ? { revision: Number(draft.revision), payload } : null);

    const persist = async (nextPayload) => {
        signal?.throwIfAborted();
        invoke('beforeCheckpoint');
        const expectedDraftRevision = Number(draft.revision);
        const result = chats.checkpointStream({
            draftId: run.draftId,
            expectedDraftRevision,
            mutationId: `narrator-checkpoint:${run.draftId}:${expectedDraftRevision}`,
            payload: nextPayload,
        });
        draft = { ...draft, revision: result.draftRevision, payload: nextPayload };
        payload = nextPayload;
        invoke('afterCheckpoint');
        repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: NARRATOR_LEASE_MS });
        if (!emittedStreamingEvent) {
            repository.recordGenerationEvent({
                runId: run.id,
                type: 'generation:streaming',
                mutationId: `narrator-streaming:${run.id}:${result.draftRevision}`,
                payload: { draftId: run.draftId, draftRevision: result.draftRevision },
            });
            emittedStreamingEvent = true;
        }
        pendingBytes = 0;
        lastCheckpointAt = Date.now();
        lastEventLoopYieldAt = lastCheckpointAt;
        // SQLite writes and a provider body can both complete on the same microtask
        // turn. Yield after each durable batch so SSE/polling timers can publish it.
        await new Promise(resolve => setTimeout(resolve, 0));
        return result;
    };

    const flushPending = async (force = false) => {
        if (!pendingBytes) return null;
        const now = Date.now();
        if (!force && pendingBytes < STREAM_CHECKPOINT_MAX_PENDING_BYTES
            && now - lastCheckpointAt < STREAM_CHECKPOINT_INTERVAL_MS) {
            if (now - lastEventLoopYieldAt >= 16) {
                lastEventLoopYieldAt = now;
                // Yield through the timers phase so the 60 Hz SSE preview interval runs during fast bursts.
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            return null;
        }
        return persist(payload);
    };

    if (dirtyInterrupts) {
        await persist(payload);
    }

    let used = 0;
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const latest = repository.getGenerationRun(run.id);
        if (latest.status === 'aborted') return { status: 'aborted' };
        if (restNarration) {
            payload.mes = restNarration;
            streamed = true;
            break;
        }
        if (draft.payload?.combatProgress?.done) {
            payload = draft.payload;
            streamed = true;
            break;
        }
        if (run.promptSnapshot.joinCombatTool && isLiveCombatActive()) {
            activeTools.join_combat = { definition: run.promptSnapshot.joinCombatTool, execute: executeJoinCombatTool };
        } else delete activeTools.join_combat;
        const batch = prepareBatch(repository, run, job, draft, used);
        const control = latest.jobs.find(item => item.id === job.id)?.payload;
        if (batch?.count && !batch.closing && batch.progress.rolls === undefined
            && control?.combatManual && !control?.combatPrefetch && control.combatGranted !== batch.count) {
            return repository.pauseForClientTool({ jobId: job.id, leaseToken: job.leaseToken,
                combatBoundary: true, toolCall: { name: 'combat-batch' } });
        }
        const pending = batch?.progress?.pending;
        if (batch && !batchStarted) {
            batchStarted = true;
            for (const msg of interruptMessages) {
                if (msg && !Number.isInteger(msg.extra?.combat_slice_index)) {
                    msg.extra = { ...asObject(msg.extra), combat_slice_index: 0 };
                }
            }
            delete activeTools[START_COMBAT_TOOL_NAME];
            if (batch.rolls && !run.promptSnapshot.dicePolicy) for (const name of diceNames) delete activeTools[name];
            const batchTracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER).value;
            const base = composeNarratorMessages(applyLiveCombatActivation(run.promptSnapshot, batchTracker), { ...composeOptions, omitRng: true });
            messages = [...base, ...messages.slice(initialMessageCount)];
        }
        const prefix = batch?.prefix ? batch.prefix + '\n\n' : '';
        if (batch) {
            const currentSlice = { index: batch.count, start: prefix.length, label: batch.label || '' };
            const baseProgress = batch.progress || { count: 0, batchSize: batch.plan.batchSize, revision: batch.revision, length: 0 };
            const progressWithSlice = {
                ...baseProgress,
                slices: Array.isArray(baseProgress.slices) ? baseProgress.slices : [],
                currentSlice,
            };
            payload = pending ? draft.payload : { ...baseRoundPayload(), mes: prefix, combatProgress: progressWithSlice };
            if (!batch.closing && batch.progress?.rolls === undefined) {
                await persist({ ...payload, combatProgress: { ...payload.combatProgress, rolls: batch.rolls } });
            }
            streamed = Boolean(pending);
        }
        invoke('beforeDispatch');
        const startReplyWith = run.promptSnapshot.replyFormatting?.startReplyWith;
        const useStartReplyWith = typeof startReplyWith === 'string' && startReplyWith.length > 0
            && run.mode !== 'continue' && !batch && round === 0;
        if (useStartReplyWith && !String(payload.mes || '').startsWith(startReplyWith)) {
            payload = { ...payload, mes: `${startReplyWith}${payload.mes || ''}` };
        }
        if (!batch && !pending && carriedPrefix && payload.mes !== carriedPrefix) {
            payload = {
                ...payload,
                mes: carriedPrefix,
                carriedPrefixLength: carriedPrefix.length,
                ...(carriedReasoning ? {
                    extra: {
                        ...asObject(payload.extra),
                        reasoning: carriedReasoning,
                        reasoning_type: 'model',
                        reasoning_duration: carriedReasoningDuration,
                    },
                } : {}),
            };
        }
        const request = {
            purpose: 'narrator',
            runId: run.id,
            jobId: job.id,
            profile: narratorProfile,
            secrets,
            messages: [
                ...messages,
                ...(activeTools.join_combat && !batch?.closing ? [{ role: 'system', content: 'When reinforcements arrive, call join_combat with only new enemies or non-party allies before declaring stats or taking their turns. Use join_party for permanent recruits. They receive initiative automatically. Follow the updated order without replaying actions.' }] : []),
                ...(travelled && !retriedTravelNarration && !batch?.closing ? [{ role: 'system', content: TRAVEL_NARRATION_READY }] : []),
                ...(batch ? [batch.instruction] : []),
                ...(useStartReplyWith ? [{ role: 'assistant', content: startReplyWith }] : []),
            ],
            tools: batch?.closing || travelled ? [] : buildRegisteredTools(),
            signal,
        };
        const pendingTools = [];
        let assistantContent = pending ? payload.mes.slice(prefix.length) : '';
        let roundReasoning = '';
        let roundReasoningStart = null;
        let roundReasoningEnd = null;
        let finishReason;
        let roundProviderContinuity = null;
        try {
            for await (const event of pending ? [] : provider.dispatch(request)) {
                if (isRunAborted()) return { status: 'aborted' };
                if (event.type === 'delta' && event.text) {
                    hasPreview = true;
                    assistantContent += event.text;
                    streamed ||= /\S/.test(event.text);
                    const nextMes = batch
                        ? prefix + visibleBeat(slicePrefix ? joinProseSegments(slicePrefix, assistantContent) : assistantContent, batch.plan?.final || batch.closing)
                        : carriedPrefix
                            ? joinProseSegments(carriedPrefix, assistantContent)
                            : `${payload.mes || ''}${event.text}`;
                    payload = { ...payload, mes: nextMes };
                    pendingBytes += Buffer.byteLength(String(event.text));
                    await flushPending();
                } else if (event.type === 'reasoning' && event.text) {
                    hasPreview = true;
                    if (roundReasoningStart === null) roundReasoningStart = Date.now();
                    roundReasoningEnd = Date.now();
                    roundReasoning += event.text;
                    payload = {
                        ...payload,
                        extra: {
                            ...asObject(payload.extra),
                            reasoning: `${payload.extra?.reasoning || ''}${event.text}`,
                            reasoning_type: 'model',
                            reasoning_duration: Math.max(0, roundReasoningEnd - roundReasoningStart),
                        },
                    };
                    pendingBytes += Buffer.byteLength(String(event.text));
                    await flushPending();
                } else if (event.type === 'tool_call' && event.name) {
                    pendingTools.push(event);
                } else if (event.type === 'done') {
                    finishReason = event.finishReason;
                    if (event.providerContinuity) {
                        roundProviderContinuity = event.providerContinuity;
                    }
                }
            }
        } catch (error) {
            if (error.code && error.code !== 'PROVIDER_DISPATCH_FAILED') throw error;
            if (String(error.message || '').startsWith('injected')) throw error;
            throw new MultihogStateError(
                redactSecrets(error.message, secrets),
                error.code || 'PROVIDER_DISPATCH_FAILED',
                error.status || 502,
                redactSecrets(error.details, secrets),
            );
        }
        await flushPending(true);

        if (travelled && !pendingTools.length && /<tool_call\b|<function=travel\b/i.test(assistantContent)) {
            // Some local models echo a tool call as plain text in the tools-disabled round.
            // Keep the committed result and retry only the scene, never the movement.
            payload = baseRoundPayload();
            streamed = false;
            await persist(payload);
            if (retriedTravelNarration || round === MAX_TOOL_ROUNDS) {
                throw new MultihogStateError('Travel succeeded but narration repeated a tool call.', 'TRAVEL_ALREADY_MOVED', 409);
            }
            retriedTravelNarration = true;
            messages = [...messages, { role: 'system', content: TRAVEL_NARRATION_RETRY }];
            continue;
        }
        if (travelled && !pendingTools.length && completedTravel && isOpenCountryLocation(completedTravel.location)) {
            const footer = findFooterLocationField(assistantContent);
            if (footer && !isOpenCountryLocation(footer.location)) {
                if (retriedTravelNarration || round === MAX_TOOL_ROUNDS) {
                    throw new MultihogStateError('Travel succeeded but the Location footer contradicts the committed open-country result.',
                        'TRAVEL_LOCATION_CONFLICT', 409);
                }
                payload = baseRoundPayload();
                streamed = false;
                await persist(payload);
                retriedTravelNarration = true;
                messages = [...messages, { role: 'system',
                    content: `${TRAVEL_LOCATION_RETRY}\nCommitted travel location: ${completedTravel.location}` }];
                continue;
            }
        }
        if (travelled && pendingTools.length) {
            throw new MultihogStateError('Narrate the completed leg and wait for player input.', 'TRAVEL_ALREADY_MOVED', 409);
        }
        if (pendingTools.some(call => call.name === 'travel') && (!activeTools.travel || pendingTools.length !== 1 || isLiveCombatActive())) {
            throw new MultihogStateError('Call travel alone outside combat.', 'TRAVEL_UNAVAILABLE', 409);
        }
        const rest = pendingTools.find(call => call.name === 'long_rest');
        if (rest) {
            const narration = parseToolArguments(rest.arguments)?.narration;
            if (!activeTools.long_rest || batch || isLiveCombatActive() || pendingTools.length !== 1
                || typeof narration !== 'string' || !narration.trim() || narration.length > 8000
                || /<choices\b|\(Status:\s*\d/im.test(narration)) {
                throw new MultihogStateError('Call long_rest alone with brief wake-up narration and no footer or choices.', 'INVALID_LONG_REST', 422);
            }
            const call = { ...rest, id: rest.id || `${run.id}:rest` };
            const result = commitNarratorTool(repository, { job, call, renderResult: () => ({ narration: narration.trim() }) });
            payload.mes = result.narration;
            streamed = true;
            break;
        }
        if (batch && !pendingTools.length) {
            const beat = payload.mes.slice(prefix.length).trim();
            if (!beat || finishReason === 'length') throw new MultihogStateError('Incomplete combat narration.', 'NARRATOR_EMPTY_RESPONSE', 502);
            if (batch.closing) {
                const priorSlices = Array.isArray(payload.combatProgress?.slices) ? payload.combatProgress.slices : [];
                const closingSlice = { index: batch.count, start: prefix.length, end: payload.mes.length, label: batch.label || '' };
                const doneProgress = { ...payload.combatProgress, slices: [...priorSlices, closingSlice], done: true };
                delete doneProgress.currentSlice;
                await persist({ ...payload, combatProgress: doneProgress });
                break;
            }
            const fullSliceAssistant = slicePrefix ? joinProseSegments(slicePrefix, assistantContent) : assistantContent;
            const isPlayerSlice = batch.plan?.slice?.length === 1 && batch.plan.slice[0]?.role === 'player';
            const retryTurn = isPlayerSlice && combatRetryTurnLine.test(fullSliceAssistant);
            if (!pending) await persist({ ...payload, combatProgress: { ...payload.combatProgress, pending: true, endCombat: combatEndLine.test(fullSliceAssistant), ...(retryTurn ? { retryTurn: true } : {}) } });
            payload = await commitBatch({ repository, chats, lore, job, provider, directories, readSecret, signal, run },
                batch, draft, payload, beat);
            draft = { ...draft, revision: Number(draft.revision) + 1, payload };
            slicePrefix = '';
            used++;
            round = -1;
            continue;
        }
        if (!pendingTools.length) {
            if (!streamed && finishReason === 'length') {
                throw new MultihogStateError('The Narrator reached its output token limit before writing a reply. Increase the response limit or lower reasoning effort, then start a new turn.',
                    'NARRATOR_OUTPUT_LIMIT', 422);
            }
            break;
        }
        if (round === MAX_TOOL_ROUNDS) {
            throw new MultihogStateError('Use fewer tool rounds and write the narrative once the required results are available.', 'NARRATOR_TOOL_LIMIT', 502);
        }

        const roundReasoningDuration = roundReasoningStart === null ? 0 : Math.max(0, roundReasoningEnd - roundReasoningStart);
        const roundInvocations = [];
        for (const [toolIndex, pending] of pendingTools.entries()) {
            const call = {
                ...pending,
                id: pending.id || `${run.id}:${used}:${round}:${toolIndex}`,
                assistantContent,
                ...(toolIndex === 0 && roundProviderContinuity ? { providerContinuity: roundProviderContinuity } : {}),
            };
            const handler = activeTools[call.name];
            if (!handler && call.name === 'join_party') {
                throw new MultihogStateError('Recruitment is unavailable. Use only declared tools.', 'JOIN_PARTY_UNAVAILABLE', 409);
            }
            if (!handler && call.name === BENCH_TOOL_NAME) {
                throw new MultihogStateError('Skip bench tool calls for this turn. Continue using the tools declared in this prompt.', 'BENCH_TOOL_UNAVAILABLE', 409);
            }
            if (!handler && diceNames.has(call.name)) {
                throw new MultihogStateError('Use only dice tools declared in this prompt. If none are available, continue without calling one.', 'DICE_TOOL_UNAVAILABLE', 409);
            }
            if (!handler && call.name === 'join_combat') {
                throw new MultihogStateError('join_combat requires an active encounter.', 'JOIN_COMBAT_UNAVAILABLE', 409);
            }
            if (!handler && call.name === START_COMBAT_TOOL_NAME) {
                throw new MultihogStateError('Combat is already active or start_combat is unavailable on this turn. Continue using the active combat state without calling start_combat.', 'START_COMBAT_TOOL_UNAVAILABLE', 409);
            }
            if (!handler && call.name === INSPECT_CONNECTED_MAP_TOOL_NAME) {
                throw new MultihogStateError('inspect_connected_map is unavailable on this turn. Continue using the maps already provided without calling inspect_connected_map.', 'INSPECT_CONNECTED_MAP_UNAVAILABLE', 409);
            }
            if (!handler || typeof handler.execute !== 'function') {
                if (roundInvocations.length) {
                    interruptMessages.push(...roundInterruptMessages({
                        run,
                        avatar,
                        content: assistantContent,
                        reasoning: roundReasoning,
                        reasoningDuration: roundReasoningDuration,
                        genStarted: payload.gen_started,
                        invocations: roundInvocations,
                        api,
                        model,
                        combatSliceIndex: batch ? batch.count : (isLiveCombatActive() ? 0 : undefined),
                    }));
                    payload = batch ? { ...baseRoundPayload(), mes: batch.prefix, combatProgress: payload.combatProgress } : baseRoundPayload(Date.now());
                    await persist(payload);
                }
                return repository.pauseForClientTool({
                    jobId: job.id,
                    leaseToken: job.leaseToken,
                    toolCall: {
                        id: call.id,
                        name: call.name,
                        arguments: parseToolArguments(call.arguments),
                        ...(roundInvocations.length ? {} : {
                            assistantContent,
                            ...(roundReasoning ? { reasoning: roundReasoning, reasoningDuration: roundReasoningDuration } : {}),
                            ...(roundProviderContinuity ? { providerContinuity: roundProviderContinuity } : {}),
                        }),
                        ...(call.signature ? { signature: call.signature } : {}),
                    },
                });
            }
            const source = call.name === 'join_party' ? 'party-recruitment' : diceNames.has(call.name)
                ? 'dice'
                : call.name === START_COMBAT_TOOL_NAME || call.name === 'join_combat'
                    ? 'combat-initializer'
                    : 'narrator-tool';
            const reportProgress = (stage, detail = null) => repository.recordGenerationActivity({ job, source, stage, detail });
            reportProgress('tool-start');
            try {
                // Advance the frozen cursor's tracker revision in the same commit as the roster.
                const progress = payload.combatProgress;
                const combatCheckpoint = batch && ['join_party', 'join_combat'].includes(call.name) ? {
                    revision: progress.revision, draftRevision: draft.revision,
                    onCommitted(nextPayload) {
                        payload = nextPayload;
                        draft = { ...draft, revision: Number(draft.revision) + 1, payload };
                    },
                    payload: { ...payload, mes: batch.prefix, combatProgress: { ...progress, revision: progress.revision + 1 } },
                } : undefined;
                const returned = await handler.execute(parseToolArguments(call.arguments), {
                    run, job, chats, repository, lore, provider, directories, readSecret, signal, toolCall: call, reportProgress,
                    combatCheckpoint, rollDie: testHooks.rollInitiativeDie, travelDie: testHooks.travelDie,
                });
                signal?.throwIfAborted();
                const result = commitNarratorTool(repository, { job, call, lore, renderResult: () => returned });
                if (call.name === 'travel' && result?.moved) {
                    travelled = true;
                    completedTravel = result;
                }
                signal?.throwIfAborted();
                logNarratorToolResult({ runId: run.id, jobId: job.id, call, result, secrets });
                let toolError = (call.name === 'travel' && !result?.moved)
                    || (call.name === 'join_party' && !result.startsWith('Joined:'))
                    || (call.name === 'join_combat' && result.startsWith('No change.'))
                    || (call.name === INSPECT_CONNECTED_MAP_TOOL_NAME && typeof result === 'string' && result.startsWith('Inspection unavailable'));
                if (call.name === START_COMBAT_TOOL_NAME) {
                    const combatNowActive = isLiveCombatActive();
                    if (combatNowActive) {
                        delete activeTools[START_COMBAT_TOOL_NAME];
                        delete activeTools.long_rest;
                        delete activeTools.travel;
                        delete activeTools.survey;
                        const liveValue = repository.getComponent('campaign', run.chatId, 'tracker').value;
                        const schedule = liveValue.combatSchedule;
                        if (schedule?.summary) composeOptions.combatSchedule = schedule;
                        // The frozen snapshot predates this combat: switch its combat-dependent
                        // sections (rng_system roll format, memo contribution) to the live
                        // tracker immediately instead of waiting for the next run's snapshot.
                        const combatSnapshot = applyLiveCombatActivation(run.promptSnapshot, liveValue);
                        if (schedule?.summary || combatSnapshot !== run.promptSnapshot) {
                            const base = composeNarratorMessages(combatSnapshot, composeOptions);
                            messages = [...base, ...messages.slice(initialMessageCount)];
                            initialMessageCount = base.length;
                        }
                    } else toolError = true;
                }
                reportProgress(toolError ? 'tool-failed' : 'tool-finished');
                messages = appendToolMessages(messages, call, result, run.promptSnapshot.mapDistanceMode);
                roundInvocations.push(toInvocation({
                    call,
                    result,
                    error: toolError,
                    reasoning: roundReasoning,
                    promptSnapshot: run.promptSnapshot,
                }));
                seenInvocationIds.add(call.id);
            } catch (error) {
                logNarratorToolResult({ runId: run.id, jobId: job.id, call, error, secrets });
                if (!signal?.aborted) reportProgress('tool-failed');
                throw error;
            }
        }
        if (roundInvocations.length) {
            const hasVisibleInvocation = roundInvocations.some(item => !PRIVATE_NARRATOR_TOOLS.has(item.name));
            const roundFullContent = batch
                ? (slicePrefix ? joinProseSegments(slicePrefix, assistantContent) : assistantContent)
                : (carriedPrefix ? joinProseSegments(carriedPrefix, assistantContent) : assistantContent);
            if (hasVisibleInvocation) {
                interruptMessages.push(...roundInterruptMessages({
                    run,
                    avatar,
                    content: roundFullContent,
                    reasoning: roundReasoning,
                    reasoningDuration: roundReasoningDuration,
                    genStarted: payload.gen_started,
                    invocations: roundInvocations,
                    api,
                    model,
                    combatSliceIndex: batch ? batch.count : (isLiveCombatActive() ? 0 : undefined),
                }));
                carriedPrefix = '';
                carriedReasoning = '';
                carriedReasoningDuration = 0;
                slicePrefix = '';
                payload = batch ? { ...baseRoundPayload(), mes: batch.prefix, combatProgress: payload.combatProgress } : baseRoundPayload(Date.now());
            } else if (batch) {
                slicePrefix = roundFullContent;
                payload = {
                    ...payload,
                    mes: batch.prefix + visibleBeat(slicePrefix, false),
                };
            } else {
                carriedPrefix = roundFullContent;
                if (roundReasoning) {
                    carriedReasoning = carriedReasoning ? `${carriedReasoning}\n\n${roundReasoning}` : roundReasoning;
                    carriedReasoningDuration += roundReasoningDuration;
                }
                payload = {
                    ...baseRoundPayload(payload.gen_started),
                    mes: carriedPrefix,
                    ...(carriedPrefix ? { carriedPrefixLength: carriedPrefix.length } : {}),
                    ...(carriedReasoning ? {
                        extra: {
                            ...asObject(payload.extra),
                            reasoning: carriedReasoning,
                            reasoning_type: 'model',
                            reasoning_duration: carriedReasoningDuration,
                        },
                    } : {}),
                };
            }
            streamed = false;
            await persist(payload);
        }
    }

    if (!streamed) {
        throw new MultihogStateError('Write the narrative reply after any tool results. The reply must contain visible text.', 'NARRATOR_EMPTY_RESPONSE', 502);
    }
    const { interruptMessages: finalInterrupts = [], ...finalDraftPayload } = payload;
    const rawSlices = payload.combatProgress?.slices;
    const combatBatchSize = payload.combatProgress?.batchSize;
    const combatDone = Boolean(payload.combatProgress?.done);
    if (combatDone) {
        const tracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
        finalDraftPayload.mes = completeCombatFooter(run.promptSnapshot, tracker.value.currentMemo || '', payload.mes, {
            retryTurn: Boolean(payload.combatProgress?.retryTurn),
        });
    }
    const rawFinalMes = String(finalDraftPayload.mes || '');
    delete finalDraftPayload.combatProgress;
    delete finalDraftPayload.carriedPrefixLength;
    if (Number(draft.revision) === 1 && !Object.keys(asObject(draft.payload)).length) {
        await persist(payload);
    }
    invoke('beforeFinalize');
    signal?.throwIfAborted();
    const finalizedPayload = assistantPayload(run, finalDraftPayload);
    await correctMappedRoom(finalizedPayload, run.promptSnapshot, provider, {
        runId: run.id, jobId: job.id, profile: narratorProfile, secrets, signal,
    }, testHooks.onLocationValidation);
    signal?.throwIfAborted();
    attachJourney(repository, run, finalizedPayload);
    const combatSlices = combatDone && Array.isArray(rawSlices) && rawSlices.length
        ? reconcileFinalCombatSlices(rawSlices, rawFinalMes, finalizedPayload.mes, run.promptSnapshot)
        : undefined;
    const finalized = chats.finalizeGeneration({
        runId: run.id,
        jobId: job.id,
        leaseToken: job.leaseToken,
        mutationId: `narrator-finalize:${run.id}:${job.id}`,
        payload: finalizedPayload,
        interruptMessages: finalInterrupts,
        ...(combatSlices?.length ? { combatMeta: { slices: combatSlices, batchSize: combatBatchSize } } : {}),
    });
    if (finalized.loreChanged) lore?.reconcileProjections?.();
    return { status: 'finalized', ...finalized };
}

export {
    MAX_TOOL_ROUNDS,
    NARRATOR_LEASE_MS,
    STREAM_CHECKPOINT_INTERVAL_MS,
    STREAM_CHECKPOINT_MAX_PENDING_BYTES,
};
