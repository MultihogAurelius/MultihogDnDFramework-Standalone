import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { isCyoaEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import {
    assembleCanonicalCombatBlock,
    buildStartCombatDirective,
    extractCombatBlock,
    formatLlmStartCombatToolResult,
    formatStartCombatToolResult,
    parseAndValidateTurnOrder,
    parseParticipantInitiativesFromMemo,
    rollCombatInitiative,
    START_COMBAT_TOOL_NAME,
    validateInitializedCombatBlock,
    validateStartCombatArgs,
} from '../../public/scripts/multihog/combat-tool-contract.js';
import {
    executeRollDiceBatch,
    ROLL_DICE_BATCH_TOOL,
    ROLL_DICE_BATCH_TOOL_NAME,
} from '../../public/scripts/multihog/dice-tool-contract.js';
import { initiativeMode } from '../../public/scripts/multihog/combat-settings.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { resolveCombatPrompt } from '../../public/scripts/extensions/multihog/constants.js';
import {
    computeDelta,
    mergeTrackerMemo,
    reconcileTrackerMemo,
} from '../../public/scripts/extensions/multihog/memo-processor.js';
import { hydrateRuntimeView } from '../../public/scripts/extensions/multihog/src/state/state-hydration.js';
import { generationProfileFor } from './generation-profile-selection.js';
import {
    DEFAULT_COMBAT_INITIALIZER_PROMPT,
    expandPromptTemplate,
    LLM_INITIATIVE_PROMPT_ADDENDUM,
} from '../../public/scripts/multihog/gameplay-prompts.js';
import { generationSettings } from './generation-settings.js';
import { visualMemoBlocks } from './memo-actors.js';
import { modelCorrection } from './model-correction.js';
import { insertCombatants, insertCombatantsWithOrder, occupiedNames } from './combat-arrivals.js';
import { createSchedule, encounterSchedule } from '../../public/scripts/multihog/combat-batches.js';
import { commitNarratorTool, readNarratorToolResults } from './narrator-tool-store.js';
import { redactSecrets, resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { MultihogStateError } from './errors.js';

const COMBAT_INIT_LEASE_MS = 5 * 60 * 1000;
const MAX_INIT_TOOL_ROUNDS = 3;

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
    return String(value || '').trim();
}

function extractContextBlocks(memo) {
    const blocks = visualMemoBlocks(memo);
    const out = [];
    for (const tag of ['CHARACTER', 'PARTY', 'XP']) {
        if (blocks[tag]) out.push(`[${tag}]\n${blocks[tag]}\n[/${tag}]`);
    }
    return out.join('\n\n');
}

function formatRecentScene(chats, run) {
    const messages = chats?.getChat?.(run.chatId)?.messages || [];
    const recent = messages
        .filter(message => !message.is_system && text(message.mes))
        .slice(-4)
        .map(message => {
            const speaker = message.is_user ? 'Player' : (message.name || 'Narrator');
            const body = text(message.mes);
            return `${speaker}: ${body.length > 1200 ? `${body.slice(0, 1200)}...` : body}`;
        });
    return recent.join('\n\n');
}

function formatActiveLore(snapshot) {
    const entries = Array.isArray(snapshot?.lore?.activeEntries) ? snapshot.lore.activeEntries : [];
    if (!entries.length) return '';
    const prioritized = [
        ...entries.filter(entry => /Combat Profile\s*:/i.test(String(entry.content || ''))),
        ...entries.filter(entry => !/Combat Profile\s*:/i.test(String(entry.content || ''))).slice(0, 8),
    ];
    const seen = new Set();
    const lines = [];
    for (const entry of prioritized) {
        const key = String(entry.id || entry.label || '');
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const label = text(entry.label || entry.id);
        const content = text(entry.content);
        if (!content) continue;
        const limit = /Combat Profile\s*:/i.test(content) ? 1500 : 500;
        lines.push(`### ${label}\n${content.length > limit ? `${content.slice(0, limit)}...` : content}`);
    }
    return lines.join('\n\n');
}

/** Compose the system + user messages for the dedicated Combat Initializer call. */
export function composeCombatInitializerMessages({
    chats,
    run,
    args,
    settings,
    currentMemo,
    occupied,
    mode = 'stock',
    existingOrderLine = '',
    existingParticipants = [],
}) {
    const combatFormat = resolveCombatPrompt(settings?.stockPrompts?.combat);
    const baseSystemPrompt = expandPromptTemplate(
        settings?.combatInitializerPrompt || DEFAULT_COMBAT_INITIALIZER_PROMPT,
        { combatFormat },
    );
    const initiativePrompt = String(settings?.combatInitiativePrompt || '').trim() || LLM_INITIATIVE_PROMPT_ADDENDUM;
    const systemPrompt = mode === 'llm'
        ? `${baseSystemPrompt}\n\n${initiativePrompt}`
        : baseSystemPrompt;

    const mechanicalContext = extractContextBlocks(currentMemo);
    const sceneContext = formatRecentScene(chats, run);
    const loreContext = formatActiveLore(run.promptSnapshot);

    const userPrompt = [
        occupied && 'REINFORCEMENTS ONLY. Generate only the requested arrivals. Omit unrequested sides, including ENEMIES for allies alone. Never repeat existing actors. Use distinct names. Already present: ' + [...occupied].join(', '),
        mode === 'llm' && existingOrderLine ? `## CURRENT INITIATIVE / TURN ORDER (include all active participants plus arrivals in your updated Initiative/Turn Order: line)\n${existingOrderLine}` : '',
        mode === 'llm' && existingParticipants.length ? `## EXISTING ACTIVE PARTICIPANTS TO KEEP IN TURN ORDER\n${existingParticipants.map(item => `- ${item.name}`).join('\n')}` : '',
        `## ENEMIES TO INITIALIZE\n${args.enemies.length ? args.enemies.map(item => `- ${item}`).join('\n') : '(none)'}`,
        `## NON-PARTY ALLIES TO INITIALIZE\n${args.allies.length ? args.allies.map(item => `- ${item}`).join('\n') : '(none)'}`,
        mode === 'llm' && args.party?.length ? `## PARTY MEMBERS JOINING COMBAT\n${args.party.map(item => `- ${item}`).join('\n')}` : '',
        `## TACTICAL CONTEXT\n${args.context}`,
        mechanicalContext ? `## CURRENT CHARACTER & PARTY CONTEXT\n${mechanicalContext}` : '',
        sceneContext ? `## ACTIVE SCENE CONTEXT\n${sceneContext}` : '',
        loreContext ? `## ACTIVE LORE CONTEXT\n${loreContext}` : '',
        '## OUTPUT ONLY THE [COMBAT]...[/COMBAT] BLOCK:',
    ].filter(Boolean).join('\n\n');

    return [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
    ];
}

function appendBatchToolExchange(messages, toolCalls, results) {
    return [
        ...messages,
        {
            role: 'assistant',
            content: '',
            tool_calls: toolCalls.map(call => ({
                id: call.id || call.name,
                type: 'function',
                function: {
                    name: call.name,
                    arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {}),
                },
            })),
        },
        ...results.map(({ call, content }) => ({
            role: 'tool',
            tool_call_id: call.id || call.name,
            content,
        })),
    ];
}

async function initializeCast(context, args, settings, liveMemo, partyNames, occupied, options = {}) {
    const {
        run,
        job,
        chats,
        repository,
        provider,
        directories,
        readSecret,
        signal,
        reportProgress,
        rollDie,
    } = context;
    const mode = options.mode || 'stock';
    const orderParticipants = options.orderParticipants || [];
    const existingOrderLine = options.existingOrderLine || '';
    const existingParticipants = options.existingParticipants || [];

    const generationProfile = generationProfileFor(run, 'combat-initializer');
    resolveProviderEndpoint(generationProfile);
    const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
    const profile = {
        ...generationProfile,
        config: { ...asObject(generationProfile.config), stream: true },
    };

    const baseMessages = composeCombatInitializerMessages({
        chats,
        run,
        args,
        occupied,
        settings,
        currentMemo: liveMemo,
        mode,
        existingOrderLine,
        existingParticipants,
    });

    let attemptMessages = [...baseMessages];
    let validated = null;
    let lastError = 'Combat Initializer did not return a valid [COMBAT] block.';

    for (let attempt = 0; attempt <= 1; attempt++) {
        const batchRolls = [];
        signal?.throwIfAborted();
        if (job?.id && job?.leaseToken) {
            repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: COMBAT_INIT_LEASE_MS });
        }
        reportProgress?.(attempt === 0 ? 'combat-init' : 'combat-init-retry');

        let rawOutput = '';
        let loopMessages = [...attemptMessages];
        const maxToolRounds = mode === 'llm' ? MAX_INIT_TOOL_ROUNDS : 0;

        for (let round = 0; round <= maxToolRounds; round++) {
            signal?.throwIfAborted();
            rawOutput = '';
            const toolCalls = [];
            try {
                for await (const event of provider.dispatch({
                    purpose: 'combat-initializer',
                    runId: run.id,
                    jobId: job?.id,
                    profile,
                    secrets,
                    messages: loopMessages,
                    tools: mode === 'llm' ? [ROLL_DICE_BATCH_TOOL] : undefined,
                    signal,
                })) {
                    signal?.throwIfAborted();
                    if (event.type === 'delta' && event.text) rawOutput += event.text;
                    if (event.type === 'tool_call' && event.name) toolCalls.push(event);
                }
            } catch (error) {
                signal?.throwIfAborted();
                if (error instanceof MultihogStateError && error.code && error.code !== 'PROVIDER_DISPATCH_FAILED') {
                    throw error;
                }
                const reason = redactSecrets(String(error?.message || 'Provider request failed.'), secrets);
                return { error: reason };
            }

            if (mode !== 'llm' || !toolCalls.length) break;

            if (round >= maxToolRounds) {
                return { error: 'Combat Initializer exceeded the maximum number of initiative roll tool rounds.' };
            }

            const toolResults = [];
            for (const call of toolCalls) {
                if (call.name !== ROLL_DICE_BATCH_TOOL_NAME) {
                    toolResults.push({
                        call,
                        content: JSON.stringify({ error: `Unsupported tool "${call.name}". Use "${ROLL_DICE_BATCH_TOOL_NAME}" or output [COMBAT]...[/COMBAT].` }),
                    });
                    continue;
                }
                let parsedArgs;
                try {
                    parsedArgs = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : call.arguments;
                } catch {
                    toolResults.push({
                        call,
                        content: JSON.stringify({ error: 'Invalid JSON arguments for RollDiceBatch.' }),
                    });
                    continue;
                }
                const rolled = executeRollDiceBatch(parsedArgs, { rollDie });
                if (!rolled.ok) {
                    toolResults.push({
                        call,
                        content: JSON.stringify({ error: rolled.error }),
                    });
                    continue;
                }
                batchRolls.push(...rolled.results);
                toolResults.push({
                    call,
                    content: JSON.stringify({ rolls: rolled.results }),
                });
            }
            loopMessages = appendBatchToolExchange(loopMessages, toolCalls, toolResults);
        }

        const hasNewEntities = args.enemies.length > 0 || args.allies.length > 0;
        let check;
        if (!hasNewEntities && mode === 'llm' && occupied) {
            check = { ok: true, entities: [] };
        } else {
            check = validateInitializedCombatBlock(rawOutput, {
                partyNames,
                requireEnemies: args.enemies.length > 0,
                requireRef: mode !== 'llm',
            });
        }
        if (occupied && check.ok && check.entities.length) {
            const names = new Set([...occupied, ...partyNames.map(name => name.toLowerCase())]);
            if (check.entities.some(entity => names.has(entity.name.toLowerCase()))) {
                check = { error: 'Use unique new names. Do not repeat existing combatants or party members.' };
            } else if (['enemies', 'allies'].some(side => Boolean(args[side].length) !== check.entities.some(entity => entity.side === side))) {
                check = { error: 'Include exactly the requested sides, with individual sheets for all arrivals.' };
            } else if (check.entities.some(entity => entity.lines.some(line => /^\[\/?[\w ]+\]|^(?:Initiative\/Turn Order:|COMBAT ROUND)/i.test(line)))) {
                check = { error: 'Do not embed memo sections or initiative inside a combatant sheet.' };
            }
        }
        if (check.ok && mode === 'llm') {
            const orderCheck = parseAndValidateTurnOrder(rawOutput, {
                entities: check.entities,
                partyParticipants: orderParticipants,
            });
            if (!orderCheck.ok) {
                check = orderCheck;
            } else {
                check = {
                    ...check,
                    orderResult: orderCheck,
                    batchRolls,
                };
            }
        }
        if (check.ok) {
            validated = check;
            break;
        }
        lastError = check.error;
        if (attempt === 0) {
            attemptMessages = [...baseMessages, ...modelCorrection({ message: check.error })];
        }
    }

    return validated || { error: lastError };
}

/** Resolve and merge mid-fight arrivals in System-driven (`llm`) initiative mode. */
export async function resolveLlmCombatArrivals({
    context,
    tracker,
    run,
    settings,
    memo,
    names,
    occupied,
    args,
    party = [],
}) {
    const schedule = encounterSchedule(tracker, run, party);
    const existingBody = extractCombatBlock(memo) || '';
    const existingOrderLine = existingBody.match(/^\s*Initiative(?:\s*\/\s*turn order)?\s*:\s*(.+)$/im)?.[0]?.trim() || '';
    const existingActors = (schedule?.actors || []).filter(actor => {
        const lower = actor.name.toLowerCase();
        return !(tracker.combatDefeatedUi || []).some(card => card.name?.toLowerCase() === lower);
    });
    const existingParticipants = existingActors.map(actor => ({ name: actor.name, role: actor.role }));
    const orderParticipants = [...existingParticipants, ...party];
    const result = await initializeCast(context, args, settings, memo, names, occupied, {
        mode: 'llm',
        orderParticipants,
        existingOrderLine,
        existingParticipants,
    });
    if (result.error) return { error: result.error };
    context.signal?.throwIfAborted();
    const update = insertCombatantsWithOrder(tracker, run, result.entities, result.orderResult, memo, party);
    if (!update) return { error: 'Could not reconcile the current roster and turn order. Do not invent turns.' };
    return { ...update, batchRolls: result.batchRolls };
}

export async function executeJoinCombatTool(rawArgs, context) {
    const { repository, run, toolCall, job, signal, rollDie, combatCheckpoint } = context;
    signal?.throwIfAborted();
    const previous = readNarratorToolResults(repository.database, run.id).find(item => item.call.id === toolCall.id);
    if (previous) return previous.result;
    const tracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
    const memo = tracker.value.currentMemo;
    if (!isCombatMemoActive(memo)) return 'No change. Combat is not active.';
    const parsed = validateStartCombatArgs(rawArgs, { joining: true });
    if (!parsed.ok) return 'No change. ' + parsed.error;
    const args = parsed.value;
    const participants = parseParticipantInitiativesFromMemo(memo);
    const occupied = occupiedNames(tracker.value);
    const party = [];
    for (const name of args.party) {
        const matches = participants.party.filter(member => member.name === name);
        if (matches.length !== 1 || occupied.has(name.toLowerCase()) || party.includes(matches[0])) {
            return 'No change. Specify each unscheduled party member once by exact sheet name.';
        }
        party.push(matches[0]);
    }
    const names = participants.all.map(member => member.name);
    if ([...args.enemies, ...args.allies].some(name => occupied.has(name.toLowerCase()) || names.some(n => n.toLowerCase() === name.toLowerCase()))) {
        return 'No change. Supply only new combatants. Use party for existing unscheduled companions.';
    }
    const settings = hydrateRuntimeView(generationSettings(repository, run, [MULTIHOG_COMPONENTS.TRACKER, MULTIHOG_COMPONENTS.SCHEDULER]));
    const mode = initiativeMode(settings?.initiativeMode ?? run.promptSnapshot?.components?.['global-config']?.value?.initiativeMode);

    if (mode === 'llm') {
        const update = await resolveLlmCombatArrivals({
            context,
            tracker: tracker.value,
            run,
            settings,
            memo,
            names,
            occupied,
            args,
            party,
        });
        if (update.error) return 'No change. ' + update.error;
        const { currentMemo, combatSchedule, combatBlock, entries, batchRolls } = update;
        return commitNarratorTool(repository, {
            job, call: toolCall, combatCheckpoint,
            trackerWrite(prior, revision) {
                if (revision !== tracker.revision) throw new MultihogStateError('Combat changed during arrival.', 'COMBAT_CONFLICT', 409);
                return { next: { ...prior, currentMemo, combatSchedule, lastDelta: computeDelta(memo, currentMemo) },
                    paths: ['currentMemo', 'combatSchedule', 'lastDelta', 'memoActorBindings'] };
            },
            renderResult: () => formatLlmStartCombatToolResult({
                combatBlock,
                entries,
                batchRolls,
                directive: 'Joined combat. Continue from the current position. Follow the updated batch if present. Never replay turns. A passed initiative waits until next round.',
            }),
        });
    }

    let entities = [];
    if (args.enemies.length || args.allies.length) {
        const result = await initializeCast(context, args, settings, memo, names, occupied, { mode: 'stock' });
        if (result.error) return 'No change. ' + result.error;
        entities = result.entities;
    }
    signal?.throwIfAborted();
    const update = insertCombatants(tracker.value, run, entities, party, rollDie);
    if (!update) return 'No change. Could not reconcile the current roster and turn order. Do not invent turns.';
    const { currentMemo, combatSchedule, combatBlock, entries } = update;
    return commitNarratorTool(repository, {
        job, call: toolCall, combatCheckpoint,
        trackerWrite(prior, revision) {
            if (revision !== tracker.revision) throw new MultihogStateError('Combat changed during arrival.', 'COMBAT_CONFLICT', 409);
            return { next: { ...prior, currentMemo, combatSchedule, lastDelta: computeDelta(memo, currentMemo) },
                paths: ['currentMemo', 'combatSchedule', 'lastDelta', 'memoActorBindings'] };
        },
        renderResult: () => formatStartCombatToolResult({ combatBlock, entries,
            directive: 'Joined combat. Continue from the current position. Follow the updated batch if present. Never replay turns. A passed initiative waits until next round.' }),
    });
}

function safeFailureResult(reason) {
    return `Combat initialization failed: ${reason} Combat is NOT active and tracker state was left unchanged.`;
}

/** Execute `start_combat`: call Combat Initializer, validate, roll deterministic initiative, and commit Round 1. */
export async function executeStartCombatTool(rawArgs, context = {}) {
    const { run, job, repository, signal, toolCall, rollDie } = context;
    signal?.throwIfAborted();

    if (toolCall?.id) {
        const existing = readNarratorToolResults(repository.database, run.id)
            .find(item => item.call.id === toolCall.id);
        if (existing) return existing.result;
    }

    const parsedArgs = validateStartCombatArgs(rawArgs);
    if (!parsedArgs.ok) {
        return safeFailureResult(parsedArgs.error);
    }

    const liveTracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER).value || {};
    const liveMemo = String(liveTracker.currentMemo || '');
    if (isCombatMemoActive(liveMemo)) {
        return 'Combat is already active. Continue using the current [COMBAT] state without calling start_combat.';
    }

    const settings = hydrateRuntimeView(generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
        MULTIHOG_COMPONENTS.SCHEDULER,
    ]));
    const fallbackPlayerName = run.promptSnapshot?.player?.name || run.promptSnapshot?.persona?.name || '';
    const participants = parseParticipantInitiativesFromMemo(liveMemo, fallbackPlayerName);
    const partyNames = participants.all.map(member => member.name);

    const mode = initiativeMode(settings?.initiativeMode ?? run.promptSnapshot?.components?.['global-config']?.value?.initiativeMode);
    const validated = await initializeCast(context, parsedArgs.value, settings, liveMemo, partyNames, undefined, {
        mode,
        orderParticipants: participants.all,
    });
    if (validated.error) return safeFailureResult(validated.error);

    const initiative = mode === 'llm'
        ? validated.orderResult
        : rollCombatInitiative(validated.entities, participants.all, { rollDie });
    const combatBlock = assembleCanonicalCombatBlock({
        entities: validated.entities,
        orderLine: initiative.orderLine,
        round: 1,
    });
    const startDirective = buildStartCombatDirective({ cyoaEnabled: isCyoaEnabled(settings) });
    const formattedResult = mode === 'llm'
        ? formatLlmStartCombatToolResult({
            combatBlock,
            entries: initiative.entries,
            batchRolls: validated.batchRolls,
            directive: startDirective,
        })
        : formatStartCombatToolResult({
            combatBlock,
            entries: initiative.entries,
            directive: startDirective,
        });

    const memoPolicy = {
        modules: settings.modules || {},
        questsFrustration: Boolean(settings.syspromptModules?.questsFrustration),
        allowBench: false,
    };

    try {
        commitNarratorTool(repository, {
            job,
            call: toolCall,
            trackerWrite: prior => {
                const priorMemo = String(prior.currentMemo || '');
                if (isCombatMemoActive(priorMemo)) {
                    throw new MultihogStateError('Combat is already active.', 'COMBAT_ALREADY_ACTIVE', 409);
                }
                const merged = mergeTrackerMemo(priorMemo, combatBlock, {
                    ...memoPolicy,
                    combatDefeatedUi: [],
                });
                const reconciled = reconcileTrackerMemo(merged.memo, prior.quests || [], {
                    ...memoPolicy,
                    checkDeadlines: true,
                });
                const nextMemo = reconciled.memo;
                const next = {
                    ...prior,
                    combatSchedule: {
                        ...createSchedule(initiative.entries, run.id, run.assistantMessageId),
                        ...(run.promptSnapshot?.components?.['global-config']?.value?.isolateCombatContext !== false
                            ? { summary: parsedArgs.value.context } : {}),
                    },
                    currentMemo: nextMemo,
                    lastDelta: computeDelta(priorMemo.trim(), nextMemo),
                    combatDefeatedUi: [],
                };
                if (JSON.stringify(reconciled.quests) !== JSON.stringify(prior.quests || [])) {
                    next.quests = reconciled.quests;
                }
                return {
                    next,
                    paths: ['combatSchedule', 'currentMemo', 'lastDelta', 'combatDefeatedUi', 'memoActorBindings',
                        ...(Object.hasOwn(next, 'quests') && next.quests !== prior.quests ? ['quests'] : [])],
                };
            },
            renderResult: () => formattedResult,
        });
    } catch (error) {
        if (error?.code === 'COMBAT_ALREADY_ACTIVE') {
            return 'Combat is already active. Continue using the current [COMBAT] state without calling start_combat.';
        }
        throw error;
    }

    return formattedResult;
}

/** Build the server-side `start_combat` tool map entry when frozen in the prompt snapshot. */
export function createNarratorStartCombatTool(snapshot, { rollDie } = {}) {
    if (!snapshot?.startCombatTool) return {};
    return {
        [START_COMBAT_TOOL_NAME]: {
            definition: snapshot.startCombatTool,
            execute(args, context) {
                return executeStartCombatTool(args, { ...context, rollDie });
            },
        },
    };
}
