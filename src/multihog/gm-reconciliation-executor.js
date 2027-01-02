/**
 * Experimental two-agent reconciliation executor (alternative to the 3-agent GM Arena).
 *
 * Flow (per ordinary Map Evolution interval):
 *   1. Home GM proposes ordinary developments via DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT
 *      (sees ONLY the home view — zero private foreign mandates or unseen foreign positions).
 *   2. Impartial Reconciliation GM simulates autonomous foreign expedition mandates and
 *      reconciles them against the home proposal + original committed reality.
 *   3. Existing validation, spatial clash eligibility, ResolveClash, casualty reconciliation,
 *      and atomic SQLite commit apply ONCE.
 *
 * No settlement takeover, no remote commander calls, no encounter state machine,
 * no forum rounds, no dormancy/reactivation lifecycle.
 */

import crypto from 'node:crypto';
import { DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT } from '../../public/scripts/extensions/multihog/map-evolution-prompt.js';
import {
    buildHomeEvolutionUserMessage,
    buildReconciliationUserMessage,
    buildReconciliationCorrectionPrompt,
    RECONCILIATION_SYSTEM_PROMPT,
} from '../../public/scripts/multihog/gm-reconciliation-prompt.js';
import {
    applyDungeonMapTransaction,
    normalizeDungeonMapDocument,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import {
    MAX_CLASH_TOOL_ROUNDS,
    RESOLVE_CLASH_TOOL,
    RESOLVE_CLASH_TOOL_NAME,
    executeResolveClashBatch,
    formatClashReceiptsForCorrection,
    reconcileClashCasualties,
} from '../../public/scripts/extensions/multihog/map-clash-lib.js';
import { secureRollDie } from '../../public/scripts/multihog/dice-engine.js';
import { checkClashSpatialEligibility, formatArenaClock } from './gm-arena-executor.js';

const TRUNCATED_FINISH_REASONS = new Set(['length', 'max_tokens']);

function parseJsonObject(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fenced) {
            try {
                const parsed = JSON.parse(fenced[1].trim());
                return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
            } catch {
                return null;
            }
        }
        return null;
    }
}

async function collectTurn(provider, request) {
    let text = '';
    const toolCalls = [];
    let finishReason = null;
    for await (const event of provider.dispatch(request)) {
        if (event.type === 'delta' && event.text) text += event.text;
        if (event.type === 'tool_call' && event.name) toolCalls.push(event);
        if (event.type === 'done' && event.finishReason) finishReason = event.finishReason;
    }
    return { text, toolCalls, finishReason };
}

function appendToolExchange(messages, assistantText, toolCalls, toolResults) {
    return [
        ...messages,
        {
            role: 'assistant',
            content: assistantText || '',
            tool_calls: toolCalls.map(call => ({
                id: call.id || call.name,
                type: 'function',
                function: {
                    name: call.name,
                    arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {}),
                },
            })),
        },
        ...toolResults.map(({ call, content }) => ({
            role: 'tool',
            tool_call_id: call.id || call.name,
            content,
        })),
    ];
}

function isTruncated(finishReason) {
    return TRUNCATED_FINISH_REASONS.has(String(finishReason || '').trim().toLowerCase());
}

/**
 * Filter the authoritative map for the ordinary Home GM so unseen foreign assets
 * (marked hiddenFromHome or sitting in non-home-occupied concealed areas) never leak
 * their private presence or mandates.
 */
export function buildHomeViewDocument(document, { foreignAssetIds = new Set(), hiddenForeignAssetIds = new Set() } = {}) {
    const cloned = structuredClone(document);
    cloned.assets = (cloned.assets || [])
        .filter(asset => !hiddenForeignAssetIds.has(asset.id))
        .map(asset => {
            if (!foreignAssetIds.has(asset.id)) return asset;
            // Visible foreign assets expose only observable physical facts, never mandates.
            const clean = { ...asset };
            delete clean.mandate;
            return clean;
        });
    return cloned;
}

function collectDepartedIds(list) {
    const ids = new Set();
    for (const dep of (Array.isArray(list) ? list : [])) {
        if (dep?.assetId) ids.add(dep.assetId);
        for (const item of (Array.isArray(dep?.cargo) ? dep.cargo : [])) {
            if (item?.id) ids.add(item.id);
        }
    }
    return ids;
}

function diffDocuments(beforeDoc, afterDoc) {
    const beforeMap = new Map((beforeDoc.assets || []).map(a => [a.id, a]));
    const afterMap = new Map((afterDoc.assets || []).map(a => [a.id, a]));
    const changes = [];
    for (const [id, after] of afterMap) {
        const before = beforeMap.get(id);
        if (!before) {
            changes.push({ assetId: id, type: 'added', location: after.location, state: after.state });
            continue;
        }
        const delta = {};
        if (before.location !== after.location) delta.location = [before.location, after.location];
        if (before.state !== after.state) delta.state = [before.state, after.state];
        if (before.count !== after.count) delta.count = [before.count, after.count];
        if (before.detail !== after.detail) delta.detailChanged = true;
        if (Object.keys(delta).length) changes.push({ assetId: id, type: 'updated', delta });
    }
    for (const [id] of beforeMap) {
        if (!afterMap.has(id)) changes.push({ assetId: id, type: 'removed_or_departed' });
    }
    return changes;
}

/**
 * Execute one ordinary evolution interval using two-agent reconciliation:
 *   Phase 1: Ordinary Home GM proposal (cached in caller-supplied savedHomeProposal on retry)
 *   Phase 2: Impartial Reconciliation GM with ResolveClash + autonomous foreign mandates
 *   Phase 3: Transaction validation, casualty reconciliation, custody invariant
 */
export async function executeReconciliationInterval({
    document,
    clockMinutes,
    intervalMinutes,
    foreignExpeditions = [],
    history = [],
    homeObservations = [],
    transitContext = null,
    priorDepartures = [],
    trackedIds = [],
    hiddenForeignAssetIds = new Set(),
    domesticNote = '',
    savedHomeProposal = null,
    provider,
    profile = { model: 'reconciliation-scripted' },
    maxRetries = 2,
    rollClashDie = secureRollDie,
    signal,
}) {
    const t0 = Date.now();
    const pinnedDoc = normalizeDungeonMapDocument(structuredClone(document), document.site);
    const clockLabel = formatArenaClock(clockMinutes);
    const nextClockMinutes = clockMinutes + intervalMinutes;
    const nextClockLabel = formatArenaClock(nextClockMinutes);
    const outboundRoutes = Array.isArray(transitContext?.routes) ? transitContext.routes : [];

    const foreignAssetIds = new Set(foreignExpeditions.flatMap(e => e.assetIds || []));
    const telemetry = {
        phaseMs: {},
        providerCalls: 0,
        homeSkippedFromCache: Boolean(savedHomeProposal),
        inputChars: { home: 0, reconciliation: 0 },
        outputChars: { home: 0, reconciliation: 0 },
        corrections: [],
        truncations: [],
        failures: [],
    };

    // --- Phase 1: Ordinary Home Map Evolution proposal (never committed before reconciliation) ---
    let homeProposal = savedHomeProposal;
    let homeRequestMessages = null;
    if (!homeProposal) {
        const homeStart = Date.now();
        const homeViewDoc = buildHomeViewDocument(pinnedDoc, { foreignAssetIds, hiddenForeignAssetIds });
        const homeUserMsg = buildHomeEvolutionUserMessage({
            document: homeViewDoc,
            clockLabel,
            nextClockLabel,
            intervalMinutes,
            history,
            homeObservations,
            outboundRoutes,
            domesticNote,
        });
        homeRequestMessages = [
            { role: 'system', content: DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT },
            { role: 'user', content: homeUserMsg },
        ];
        telemetry.inputChars.home = homeRequestMessages.reduce((s, m) => s + String(m.content || '').length, 0);

        let lastHomeErr = null;
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            telemetry.providerCalls++;
            try {
                const turn = await collectTurn(provider, {
                    purpose: 'recon-home-evolution',
                    meta: { clockLabel, attempt },
                    messages: homeRequestMessages,
                    profile,
                    signal,
                    privateOutput: true,
                });
                telemetry.outputChars.home += String(turn.text || '').length;
                if (isTruncated(turn.finishReason)) {
                    telemetry.truncations.push({ phase: 'home', attempt, finishReason: turn.finishReason });
                    throw new Error(`Home proposal truncated (finishReason=${turn.finishReason}).`);
                }
                const parsed = parseJsonObject(turn.text);
                if (!parsed) throw new Error('Home GM did not return valid JSON.');
                homeProposal = parsed.noop
                    ? { noop: true, operations: [] }
                    : { operation_id: parsed.operation_id || `home-${clockMinutes}`, operations: Array.isArray(parsed.operations) ? parsed.operations : [] };
                lastHomeErr = null;
                break;
            } catch (error) {
                lastHomeErr = String(error?.message || error).slice(0, 300);
                telemetry.corrections.push({ phase: 'home', attempt, errors: [lastHomeErr] });
            }
        }
        telemetry.phaseMs.home = Date.now() - homeStart;
        if (!homeProposal || lastHomeErr) {
            telemetry.failures.push({ phase: 'home', error: lastHomeErr || 'Home GM failed.' });
            return { ok: false, phase: 'home', error: lastHomeErr || 'Home GM failed.', homeProposal: null, telemetry };
        }
    }

    // --- Phase 2: Impartial Reconciliation GM ---
    const reconStart = Date.now();
    const reconUserMsg = buildReconciliationUserMessage({
        document: pinnedDoc,
        clockLabel,
        nextClockLabel,
        intervalMinutes,
        homeProposal,
        foreignExpeditions,
        history,
        outboundRoutes,
    });
    let reconMessages = [
        { role: 'system', content: RECONCILIATION_SYSTEM_PROMPT },
        { role: 'user', content: reconUserMsg },
    ];
    telemetry.inputChars.reconciliation = reconMessages.reduce((s, m) => s + String(m.content || '').length, 0);

    const clashCache = new Map();
    let clashReceipts = [];
    let finalParsed = null;
    let finalDoc = null;
    let finalDepartures = [];
    let lastReconErr = null;

    const priorDepartedIds = collectDepartedIds(priorDepartures);
    const effectiveTransitContext = transitContext
        ? {
            ...transitContext,
            activeJourneyEntityIds: [
                ...(Array.isArray(transitContext.activeJourneyEntityIds) ? transitContext.activeJourneyEntityIds : []),
                ...priorDepartures.flatMap(d => [d.entityId, ...(d.cargo || []).map(c => c?.entity_id)]).filter(Boolean),
            ],
        }
        : null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        let messages = structuredClone(reconMessages);
        let turnText = '';
        try {
            for (let toolRound = 0; toolRound <= MAX_CLASH_TOOL_ROUNDS; toolRound++) {
                telemetry.providerCalls++;
                const turn = await collectTurn(provider, {
                    purpose: 'recon-reconcile',
                    meta: { clockLabel, attempt, toolRound },
                    messages,
                    tools: toolRound < MAX_CLASH_TOOL_ROUNDS ? [RESOLVE_CLASH_TOOL] : undefined,
                    profile,
                    signal,
                    privateOutput: true,
                });
                turnText = turn.text;
                telemetry.outputChars.reconciliation += String(turn.text || '').length;
                if (isTruncated(turn.finishReason)) {
                    telemetry.truncations.push({ phase: 'reconciliation', attempt, toolRound, finishReason: turn.finishReason });
                    throw new Error(`Reconciliation truncated (finishReason=${turn.finishReason}).`);
                }
                if (!turn.toolCalls.length) break;
                if (toolRound >= MAX_CLASH_TOOL_ROUNDS) break;

                const toolResults = [];
                for (const call of turn.toolCalls) {
                    if (call.name !== RESOLVE_CLASH_TOOL_NAME) {
                        toolResults.push({ call, content: JSON.stringify({ error: `Unsupported tool "${call.name}".` }) });
                        continue;
                    }
                    let parsedArgs;
                    try {
                        parsedArgs = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments;
                    } catch {
                        toolResults.push({ call, content: JSON.stringify({ error: 'Invalid JSON tool arguments.' }) });
                        continue;
                    }
                    const spatial = checkClashSpatialEligibility(parsedArgs, pinnedDoc);
                    if (!spatial.ok) {
                        toolResults.push({ call, content: JSON.stringify({ ok: false, error: spatial.errors.join(' ') }) });
                        continue;
                    }
                    const resolved = executeResolveClashBatch(parsedArgs, pinnedDoc, {
                        rollDie: rollClashDie,
                        cache: clashCache,
                        day: Math.floor(clockMinutes / 1440) + 1,
                        clashPrefix: `recon-${clockMinutes}`,
                        nextClashIndex: clashCache.size + 1,
                    });
                    clashReceipts = [...clashCache.values()];
                    toolResults.push({ call, content: JSON.stringify({ ...resolved, openPaths: spatial.paths }) });
                }
                messages = appendToolExchange(messages, turn.text, turn.toolCalls, toolResults);
            }

            const parsed = parseJsonObject(turnText);
            if (!parsed) throw new Error('Reconciliation GM did not return valid JSON.');
            const operations = Array.isArray(parsed.operations) ? parsed.operations : [];
            const operationId = parsed.operation_id || `recon-${clockMinutes}-${crypto.randomUUID().slice(0, 8)}`;

            const txResult = operations.length
                ? applyDungeonMapTransaction(pinnedDoc, { operation_id: operationId, operations }, {
                    currentTime: nextClockLabel,
                    ...(effectiveTransitContext ? { transitContext: effectiveTransitContext } : {}),
                })
                : { ok: true, document: normalizeDungeonMapDocument(structuredClone(pinnedDoc), pinnedDoc.site), departures: [], errors: [] };

            if (!txResult.ok) {
                const errs = (txResult.errors || []).map(e => `${e.code || 'TX_ERROR'} at ${e.path || 'map'}: ${e.hint || e.message || JSON.stringify(e)}`);
                throw new Error(errs.join(' | '));
            }

            let nextDoc = txResult.document;
            let nextDepartures = Array.isArray(txResult.departures) ? txResult.departures : [];
            if (clashReceipts.length) {
                const reconciled = reconcileClashCasualties(nextDoc, nextDepartures, clashReceipts, { currentTime: nextClockLabel });
                nextDoc = reconciled.document;
                nextDepartures = reconciled.departures;
            }

            // General unique-asset custody invariant across map + prior departures + current departures.
            const currentDepartedIds = collectDepartedIds(nextDepartures);
            const allDepartedIds = new Set([...priorDepartedIds, ...currentDepartedIds]);
            const mapCounts = new Map();
            for (const asset of (nextDoc.assets || [])) {
                mapCounts.set(asset.id, (mapCounts.get(asset.id) || 0) + 1);
            }
            const custodyErrors = [];
            for (const [id, count] of mapCounts.entries()) {
                if (count > 1) custodyErrors.push(`Duplicate asset ID "${id}" on map (count=${count}).`);
                if (priorDepartedIds.has(id) || currentDepartedIds.has(id)) {
                    custodyErrors.push(`Departed asset "${id}" cannot remain on the map.`);
                }
            }
            for (const tid of trackedIds) {
                if (!mapCounts.has(tid) && !allDepartedIds.has(tid)) {
                    custodyErrors.push(`Tracked asset "${tid}" disappeared without a departure record.`);
                }
            }
            if (custodyErrors.length) throw new Error(custodyErrors.join(' | '));

            finalParsed = parsed;
            finalDoc = nextDoc;
            finalDepartures = nextDepartures;
            lastReconErr = null;
            break;
        } catch (error) {
            lastReconErr = String(error?.message || error).slice(0, 400);
            telemetry.corrections.push({ phase: 'reconciliation', attempt, errors: [lastReconErr] });
            if (attempt < maxRetries) {
                reconMessages = [
                    ...messages,
                    { role: 'assistant', content: turnText || '' },
                    { role: 'user', content: buildReconciliationCorrectionPrompt({ errors: [lastReconErr], clashReceiptsText: formatClashReceiptsForCorrection(clashReceipts) }) },
                ];
            }
        }
    }
    telemetry.phaseMs.reconciliation = Date.now() - reconStart;
    telemetry.phaseMs.total = Date.now() - t0;

    if (!finalParsed || !finalDoc) {
        telemetry.failures.push({ phase: 'reconciliation', error: lastReconErr || 'Reconciliation failed.' });
        // Return saved homeProposal so a caller can retry Phase 2 without rerunning Phase 1!
        return { ok: false, phase: 'reconciliation', error: lastReconErr || 'Reconciliation failed.', homeProposal, clashReceipts, telemetry };
    }

    const updatedExpeditions = foreignExpeditions.map(exp => {
        const note = finalParsed.expeditionNotes?.[exp.id];
        if (!note) return exp;
        return {
            ...exp,
            mandateStatus: note.mandateStatus || exp.mandateStatus || 'active',
            observations: [
                ...(exp.observations || []),
                ...(Array.isArray(note.observations) ? note.observations.map(o => `[${nextClockLabel}] ${String(o).slice(0, 260)}`) : []),
            ].slice(-10),
            lastSummary: String(note.summary || '').slice(0, 400),
        };
    });

    const committedDiff = diffDocuments(pinnedDoc, finalDoc);
    return {
        ok: true,
        document: finalDoc,
        clockMinutes: nextClockMinutes,
        clockLabel: nextClockLabel,
        homeProposal,
        homeRequestMessages,
        finalOperations: Array.isArray(finalParsed.operations) ? finalParsed.operations : [],
        clashReceipts,
        departures: finalDepartures,
        expeditions: updatedExpeditions,
        homeObservation: finalParsed.homeObservation || null,
        committedDiff,
        historyEntry: {
            clockLabel: nextClockLabel,
            summary: committedDiff.length
                ? `${committedDiff.length} change(s) committed.`
                : 'No material changes committed.',
        },
        telemetry,
    };
}
