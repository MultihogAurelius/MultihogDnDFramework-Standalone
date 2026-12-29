import crypto from 'node:crypto';
import { isRoutineSuppressible, placeKey, placeOf, readChronicle, resolveTimelineIdentities } from '../../public/scripts/multihog/chronicle-reader.js';
import { MultihogStateError } from './errors.js';
import { measurePromptText } from './prompt-accounting.js';

export const CHRONICLE_MAX_INPUT_TOKENS = 20_000;
export const CHRONICLE_PROMPT_VERSION = 'chronicle-v3';
export const CHRONICLE_FORMAT_VERSION = 2;
const MAX_TRANSPORT_BYTES = 512 * 1024;
const CONTEXT_WINDOW_KEYS = ['contextLength', 'context_length', 'maxContext', 'max_context', 'n_ctx', 'contextWindow'];

function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

/** Hash committed activity independently of transient undo flags. */
export function computeEvidenceRevision(activity) {
    if (!activity || typeof activity !== 'object') return '';
    const stable = { ...activity };
    delete stable.undone;
    return crypto.createHash('sha256').update(canonicalJson(stable)).digest('hex');
}

/** Ensure every event in a tick has a stable durable ID without mutating activity. */
export function normalizeActivityEventIds(tickId, activity) {
    const events = Array.isArray(activity?.events) ? activity.events : [];
    return events.map((event, index) => (event?.id ? event : { ...event, id: `${tickId}/${index + 1}` }));
}

export function resolveTokenizerSpec(profile, requestedBudget = CHRONICLE_MAX_INPUT_TOKENS) {
    const config = profile?.config || {};
    const modelName = String(
        config.model || config.modelId || config.model_name || config.openai_model || config.modelName || profile?.name || '',
    ).trim();
    let margin = 1.15;
    if (/^(?:gpt-3\.5|gpt-4(?:-turbo|-\d{4}|$)|text-embedding)/i.test(modelName)) margin = 1.0;
    else if (/^(?:gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|o1|o3|o4)/i.test(modelName)) margin = 1.05;

    const inputTokenBudget = Number.isSafeInteger(requestedBudget) && requestedBudget >= 1
        ? Math.min(CHRONICLE_MAX_INPUT_TOKENS, requestedBudget)
        : CHRONICLE_MAX_INPUT_TOKENS;

    let windowBudget = null;
    for (const key of CONTEXT_WINDOW_KEYS) {
        const value = Number(config[key]);
        if (Number.isFinite(value) && value > 0) {
            const windowTokens = Math.floor(value);
            const headroom = windowTokens <= 1024
                ? Math.floor(windowTokens * 0.5)
                : Math.min(4096, Math.max(1024, Math.floor(windowTokens * 0.25)));
            windowBudget = Math.max(1, windowTokens - headroom);
            break;
        }
    }

    const effectiveInputBudget = windowBudget !== null ? Math.min(inputTokenBudget, windowBudget) : inputTokenBudget;
    return { tokenizer: 'cl100k_base', margin, modelName, inputTokenBudget, effectiveInputBudget };
}

export function countChronicleMessagesTokens(messages, tokenizerSpec = { margin: 1.15 }) {
    const margin = Number.isFinite(tokenizerSpec?.margin) && tokenizerSpec.margin >= 1 ? tokenizerSpec.margin : 1.15;
    let raw = 0;
    for (const msg of messages) {
        const content = typeof msg?.content === 'string' ? msg.content : JSON.stringify(msg?.content ?? '');
        raw += measurePromptText(content).textTokens;
    }
    return Math.ceil(raw * margin) + 8 * messages.length + 12;
}

function serializeUserRequest(places, history = null) {
    const records = history ? { places, history } : { places };
    return JSON.stringify({ task: 'chronicle', instructions: '', records });
}

function eventEvidence(event, ref = null) {
    const out = {};
    if (ref !== null) out.ref = ref;
    if (event.kind) out.kind = event.kind;
    if (event.name) out.name = event.name;
    if (event.entityId) out.entityId = event.entityId;
    if (event.journeyId) out.journeyId = event.journeyId;
    if (event.atLabel) out.time = event.atLabel;
    if (Number.isFinite(event.at)) out.minute = event.at;
    if (event.from?.label) out.from = event.from.label;
    if (event.to?.label) out.to = event.to.label;
    if (event.outcome) out.outcome = event.outcome;
    if (event.detail) out.detail = event.detail;
    if (event.explanation?.cause) out.reason = event.explanation.cause;
    if (event.explanation?.actor) out.actor = event.explanation.actor;
    if (event.parties?.length) {
        out.parties = event.parties.map(({ name, action, fromCount, toCount, journeyId, entityId }) => ({
            name,
            ...(journeyId ? { journeyId } : {}),
            ...(entityId ? { entityId } : {}),
            ...(action ? { action } : {}),
            ...(fromCount !== undefined ? { fromCount } : {}),
            ...(toCount !== undefined ? { toCount } : {}),
        }));
    }
    if (event.fields?.length) out.fields = event.fields;
    return out;
}

function groupEventsByPlace(events, { siteId = '' } = {}) {
    const groups = new Map();
    for (const [index, event] of events.entries()) {
        if (siteId && ![event.site?.id, event.from?.id, event.to?.id].includes(siteId)) continue;
        const site = placeOf(event);
        const key = String(placeKey(event));
        if (!groups.has(key)) groups.set(key, { placeKey: key, location: site?.label || event.name || 'Location unavailable', items: [] });
        groups.get(key).items.push({ event, ref: index + 1, eventId: event.id });
    }
    return [...groups.values()];
}

function makeBatchSpec(systemPrompt, placeGroups, history, tokenizerSpec) {
    const requestPlaces = placeGroups.map((group, i) => ({
        key: `p${i}`,
        location: group.location,
        current: group.items.map(item => eventEvidence(item.event, item.ref)),
    }));
    const placeMap = placeGroups.map((group, i) => ({
        key: `p${i}`,
        placeKey: group.placeKey,
        location: group.location,
        refMap: Object.fromEntries(group.items.map(item => [item.ref, item.eventId])),
    }));
    const userContent = serializeUserRequest(requestPlaces, history);
    const messages = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
    ];
    const measuredInputTokens = countChronicleMessagesTokens(messages, tokenizerSpec);
    const measuredInputBytes = Buffer.byteLength(userContent, 'utf8');
    return { messages, userContent, placeMap, requestPlaces, measuredInputTokens, measuredInputBytes };
}

function atomicEventGroupsForPlace(group) {
    const buckets = [];
    const byMinute = new Map();
    for (const item of group.items) {
        if (item.event.kind === 'encounter') {
            buckets.push([item]);
            continue;
        }
        if (Number.isFinite(item.event.at)) {
            const key = item.event.at;
            if (!byMinute.has(key)) {
                const bucket = [];
                byMinute.set(key, bucket);
                buckets.push(bucket);
            }
            byMinute.get(key).push(item);
            continue;
        }
        buckets.push([item]);
    }
    return buckets.map(items => ({ placeKey: group.placeKey, location: group.location, items }));
}

function fitsBudget(batch, tokenizerSpec) {
    return batch.measuredInputTokens <= tokenizerSpec.effectiveInputBudget
        && batch.measuredInputBytes <= MAX_TRANSPORT_BYTES;
}

function assembleHistoryPayload(selectedFacts, selectedAccounts, gaps) {
    if (!selectedFacts.length && !selectedAccounts.length && !gaps.length) return null;
    const history = {};
    if (selectedFacts.length) {
        const orderedFacts = [...selectedFacts].sort((a, b) => a.orderIndex - b.orderIndex || a.eventOrder - b.eventOrder);
        history.committedFacts = orderedFacts.map(item => ({
            time: item.time,
            location: item.location,
            events: item.events.map(event => eventEvidence(event, null)),
        }));
    }
    if (selectedAccounts.length) {
        const orderedAccounts = [...selectedAccounts].sort((a, b) => a.orderIndex - b.orderIndex || a.placeOrder - b.placeOrder);
        history.priorAccounts = orderedAccounts.map(item => ({
            time: item.time,
            location: item.location,
            prose: item.prose,
        }));
    }
    if (gaps.length) history.gaps = [...new Set(gaps)];
    return history;
}

function collectHistoricalInputs(selectedFacts, selectedAccounts, gaps) {
    const priorTickMap = new Map();
    for (const item of [...selectedFacts, ...selectedAccounts]) {
        if (item.tickId && item.evidenceRevision && !priorTickMap.has(item.tickId)) {
            priorTickMap.set(item.tickId, { tickId: item.tickId, evidenceRevision: item.evidenceRevision });
        }
    }
    const accountRefs = [];
    const seenAccounts = new Set();
    for (const item of selectedAccounts) {
        const key = `${item.accountId}:${item.placeKey}`;
        if (seenAccounts.has(key)) continue;
        seenAccounts.add(key);
        accountRefs.push({
            accountId: item.accountId,
            tickId: item.tickId,
            evidenceRevision: item.evidenceRevision,
            placeKey: item.placeKey,
        });
    }
    return {
        priorTicks: [...priorTickMap.values()],
        priorAccounts: accountRefs,
        gaps: [...new Set(gaps)],
    };
}

/**
 * Build budgeted Chronicle request batches. Strictly excludes targetIndex and all later ticks from background.
 * Priority: 1. prompt + current evidence, 2. recent committed facts, 3. earlier validated accounts.
 */
export function buildChronicleRequestBatches({
    systemPrompt,
    profile,
    ticks,
    targetIndex,
    siteId = '',
    savedAccountsByTickId = new Map(),
    prunedHistory = false,
    inputTokenBudget = CHRONICLE_MAX_INPUT_TOKENS,
}) {
    const tokenizerSpec = resolveTokenizerSpec(profile, inputTokenBudget);
    const targetTick = ticks[targetIndex];
    if (!targetTick?.activity) {
        throw new MultihogStateError('Target simulation tick has no committed activity.', 'CHRONICLE_TICK_NOT_FOUND', 404);
    }

    const prefixTicks = ticks.slice(0, targetIndex + 1).map(tick => ({
        ...tick,
        activity: {
            ...tick.activity,
            events: normalizeActivityEventIds(tick.tickId, tick.activity),
        },
    }));
    const currentTick = prefixTicks[targetIndex];
    const currentGroups = groupEventsByPlace(currentTick.activity.events, { siteId });
    if (!currentGroups.length) {
        throw new MultihogStateError('No matching recorded events on this tick.', 'CHRONICLE_NO_EVENTS', 400);
    }

    const { eventKeys } = resolveTimelineIdentities(prefixTicks);
    const baseBatch = makeBatchSpec(systemPrompt, currentGroups, null, tokenizerSpec);
    const omittedGroups = [];

    if (!fitsBudget(baseBatch, tokenizerSpec)) {
        // Priority 1 exceeds budget: split at place boundaries, then atomic event-group boundaries.
        const batches = [];
        let pending = [];
        const flushPending = () => {
            if (!pending.length) return;
            batches.push(makeBatchSpec(systemPrompt, pending, null, tokenizerSpec));
            pending = [];
        };
        for (const group of currentGroups) {
            const candidate = makeBatchSpec(systemPrompt, [...pending, group], null, tokenizerSpec);
            if (fitsBudget(candidate, tokenizerSpec)) {
                pending.push(group);
                continue;
            }
            flushPending();
            const solo = makeBatchSpec(systemPrompt, [group], null, tokenizerSpec);
            if (fitsBudget(solo, tokenizerSpec)) {
                pending.push(group);
                continue;
            }
            const atomicGroups = atomicEventGroupsForPlace(group);
            let atomicPending = [];
            const flushAtomic = () => {
                if (!atomicPending.length) return;
                const combined = {
                    placeKey: group.placeKey,
                    location: group.location,
                    items: atomicPending.flatMap(piece => piece.items),
                };
                batches.push(makeBatchSpec(systemPrompt, [combined], null, tokenizerSpec));
                atomicPending = [];
            };
            for (const piece of atomicGroups) {
                const pieceSolo = makeBatchSpec(systemPrompt, [piece], null, tokenizerSpec);
                if (!fitsBudget(pieceSolo, tokenizerSpec)) {
                    omittedGroups.push({
                        placeKey: group.placeKey,
                        location: group.location,
                        eventIds: piece.items.map(item => item.eventId),
                        reason: 'EXCEEDS_INPUT_BUDGET',
                        measuredTokens: pieceSolo.measuredInputTokens,
                    });
                    continue;
                }
                const combinedPiece = {
                    placeKey: group.placeKey,
                    location: group.location,
                    items: [...atomicPending.flatMap(item => item.items), ...piece.items],
                };
                if (fitsBudget(makeBatchSpec(systemPrompt, [combinedPiece], null, tokenizerSpec), tokenizerSpec)) {
                    atomicPending.push(piece);
                } else {
                    flushAtomic();
                    atomicPending.push(piece);
                }
            }
            flushAtomic();
        }
        flushPending();

        if (!batches.length) {
            throw new MultihogStateError(
                'Current tick evidence exceeds the Chronicle input token budget.',
                'CHRONICLE_INPUT_TOO_LARGE',
                422,
                { omittedGroups },
            );
        }

        const totalTokens = batches.reduce((sum, batch) => sum + batch.measuredInputTokens, 0);
        const totalBytes = batches.reduce((sum, batch) => sum + batch.measuredInputBytes, 0);
        const gaps = prunedHistory ? ['older-history-pruned'] : [];
        gaps.push('history-omitted-current-split');
        if (omittedGroups.length) gaps.push('current-event-group-oversized');
        return {
            batches,
            omittedGroups,
            metadata: {
                formatVersion: CHRONICLE_FORMAT_VERSION,
                promptVersion: CHRONICLE_PROMPT_VERSION,
                model: tokenizerSpec.modelName,
                tokenizer: tokenizerSpec.tokenizer,
                tokenizerMargin: tokenizerSpec.margin,
                inputTokenBudget: tokenizerSpec.inputTokenBudget,
                effectiveInputBudget: tokenizerSpec.effectiveInputBudget,
                measuredInputTokens: totalTokens,
                measuredInputBytes: totalBytes,
                splitRequestCount: batches.length,
                historicalInputs: { priorTicks: [], priorAccounts: [], gaps: [...new Set(gaps)] },
            },
        };
    }

    // Collect relevance identifiers from the current tick's filtered events.
    const targetPlaceKeys = new Set();
    const targetJourneyIds = new Set();
    const targetSubjectKeys = new Set();
    for (const group of currentGroups) {
        targetPlaceKeys.add(group.placeKey);
        for (const { event } of group.items) {
            if (event.from?.id) targetPlaceKeys.add(`site/${event.from.id}`);
            if (event.to?.id) targetPlaceKeys.add(`site/${event.to.id}`);
            if (event.journeyId) targetJourneyIds.add(event.journeyId);
            for (const party of event.parties || []) {
                if (party.journeyId) targetJourneyIds.add(party.journeyId);
            }
            for (const key of eventKeys.get(event.id) || eventKeys.get(event) || []) targetSubjectKeys.add(key);
        }
    }

    const eventMatchesTarget = event => {
        const key = String(placeKey(event));
        if (targetPlaceKeys.has(key)) return true;
        if (event.from?.id && targetPlaceKeys.has(`site/${event.from.id}`)) return true;
        if (event.to?.id && targetPlaceKeys.has(`site/${event.to.id}`)) return true;
        if (event.journeyId && targetJourneyIds.has(event.journeyId)) return true;
        if (event.parties?.some(party => party.journeyId && targetJourneyIds.has(party.journeyId))) return true;
        const keys = eventKeys.get(event.id) || eventKeys.get(event) || [];
        return keys.some(subjectKey => targetSubjectKeys.has(subjectKey));
    };

    // Priority 2 candidates: recent committed facts strictly before targetIndex (newest first for selection).
    const factCandidates = [];
    for (let i = targetIndex - 1; i >= 0; i--) {
        const priorTick = prefixTicks[i];
        const byPlace = new Map();
        const priorEvents = priorTick.activity?.events || [];
        priorEvents.forEach((event, eventIndex) => {
            if (!eventMatchesTarget(event)) return;
            const key = String(placeKey(event));
            const site = placeOf(event);
            if (!byPlace.has(key)) {
                byPlace.set(key, {
                    tickId: priorTick.tickId,
                    evidenceRevision: priorTick.evidenceRevision,
                    time: priorTick.timeLabel || priorTick.activity?.endLabel || `Tick ${i + 1}`,
                    placeKey: key,
                    location: site?.label || event.name || 'Location unavailable',
                    events: [],
                    orderIndex: i,
                    eventOrder: eventIndex,
                });
            }
            byPlace.get(key).events.push(event);
        });
        for (const group of byPlace.values()) factCandidates.push(group);
    }

    // Priority 3 candidates: earlier validated location accounts strictly before targetIndex (newest first for selection).
    const accountCandidates = [];
    const seenAccountTickPlaces = new Set();
    for (let i = targetIndex - 1; i >= 0; i--) {
        const priorTick = prefixTicks[i];
        const savedList = savedAccountsByTickId.get(priorTick.tickId) || [];
        if (!savedList.length) continue;
        // Complete account first, then filtered accounts. Deduplicate overlapping places per tick.
        const sorted = [...savedList].sort((a, b) => Number(Boolean(b.isComplete)) - Number(Boolean(a.isComplete)));
        for (const account of sorted) {
            const places = account.payload?.places || [];
            places.forEach((place, placeOrder) => {
                const dedupKey = `${priorTick.tickId}:${place.placeKey}`;
                if (seenAccountTickPlaces.has(dedupKey)) return;
                const citedIds = Array.isArray(place.sourceEventIds) ? place.sourceEventIds : [];
                let relevant = targetPlaceKeys.has(String(place.placeKey || ''));
                if (!relevant) {
                    const tickEvents = priorTick.activity?.events || [];
                    relevant = citedIds.some(eventId => {
                        const keys = eventKeys.get(eventId) || [];
                        if (keys.some(k => targetSubjectKeys.has(k))) return true;
                        const ev = tickEvents.find(row => row.id === eventId);
                        return ev ? eventMatchesTarget(ev) : false;
                    });
                }
                if (!relevant) return;
                seenAccountTickPlaces.add(dedupKey);
                accountCandidates.push({
                    accountId: account.id,
                    tickId: priorTick.tickId,
                    evidenceRevision: priorTick.evidenceRevision,
                    time: priorTick.timeLabel || priorTick.activity?.endLabel || `Tick ${i + 1}`,
                    placeKey: String(place.placeKey || ''),
                    location: place.location || 'Location unavailable',
                    prose: place.prose,
                    orderIndex: i,
                    placeOrder,
                });
            });
        }
    }

    const priority2SoftCap = Math.min(6000, Math.max(1000, Math.round(tokenizerSpec.effectiveInputBudget * 0.3)));
    const priority2Ceiling = Math.min(tokenizerSpec.effectiveInputBudget, baseBatch.measuredInputTokens + priority2SoftCap);

    const selectedFacts = [];
    const deferredFacts = [];
    const selectedAccounts = [];
    const gaps = prunedHistory ? ['older-history-pruned'] : [];
    let trimmedFacts = false;
    let trimmedAccounts = false;

    // 1. Pack Priority 2 up to soft cap.
    for (const candidate of factCandidates) {
        const trial = makeBatchSpec(systemPrompt, currentGroups, assembleHistoryPayload([...selectedFacts, candidate], selectedAccounts, gaps), tokenizerSpec);
        if (trial.measuredInputTokens <= priority2Ceiling && trial.measuredInputBytes <= MAX_TRANSPORT_BYTES) {
            selectedFacts.push(candidate);
        } else {
            deferredFacts.push(candidate);
        }
    }

    // 2. Pack Priority 3 into remaining budget.
    for (const candidate of accountCandidates) {
        const trial = makeBatchSpec(systemPrompt, currentGroups, assembleHistoryPayload(selectedFacts, [...selectedAccounts, candidate], gaps), tokenizerSpec);
        if (fitsBudget(trial, tokenizerSpec)) {
            selectedAccounts.push(candidate);
        } else {
            trimmedAccounts = true;
        }
    }

    // 3. Spill remaining Priority 2 into leftover headroom if Priority 3 left space.
    for (const candidate of deferredFacts) {
        const trial = makeBatchSpec(systemPrompt, currentGroups, assembleHistoryPayload([...selectedFacts, candidate], selectedAccounts, gaps), tokenizerSpec);
        if (fitsBudget(trial, tokenizerSpec)) {
            selectedFacts.push(candidate);
        } else {
            trimmedFacts = true;
        }
    }

    if (trimmedFacts) gaps.push('committed-history-trimmed');
    if (trimmedAccounts) gaps.push('prior-accounts-trimmed');

    // Final recount after serialization; trim oldest Priority 3 then oldest Priority 2 if needed.
    let finalBatch = makeBatchSpec(systemPrompt, currentGroups, assembleHistoryPayload(selectedFacts, selectedAccounts, gaps), tokenizerSpec);
    while (!fitsBudget(finalBatch, tokenizerSpec) && (selectedAccounts.length || selectedFacts.length)) {
        if (selectedAccounts.length) {
            selectedAccounts.sort((a, b) => a.orderIndex - b.orderIndex || a.placeOrder - b.placeOrder);
            selectedAccounts.shift();
            if (!gaps.includes('prior-accounts-trimmed')) gaps.push('prior-accounts-trimmed');
        } else {
            selectedFacts.sort((a, b) => a.orderIndex - b.orderIndex || a.eventOrder - b.eventOrder);
            selectedFacts.shift();
            if (!gaps.includes('committed-history-trimmed')) gaps.push('committed-history-trimmed');
        }
        finalBatch = makeBatchSpec(systemPrompt, currentGroups, assembleHistoryPayload(selectedFacts, selectedAccounts, gaps), tokenizerSpec);
    }

    return {
        batches: [finalBatch],
        omittedGroups,
        metadata: {
            formatVersion: CHRONICLE_FORMAT_VERSION,
            promptVersion: CHRONICLE_PROMPT_VERSION,
            model: tokenizerSpec.modelName,
            tokenizer: tokenizerSpec.tokenizer,
            tokenizerMargin: tokenizerSpec.margin,
            inputTokenBudget: tokenizerSpec.inputTokenBudget,
            effectiveInputBudget: tokenizerSpec.effectiveInputBudget,
            measuredInputTokens: finalBatch.measuredInputTokens,
            measuredInputBytes: finalBatch.measuredInputBytes,
            splitRequestCount: 1,
            historicalInputs: collectHistoricalInputs(selectedFacts, selectedAccounts, gaps),
        },
    };
}

/** Validate and merge one or more split Chronicle batch outputs into durable event-ID-linked storage format. */
export function validateAndMergeChronicleBatches(batchOutputs, batchSpecs, omittedGroups = []) {
    const placesByKey = new Map();
    const refMap = {};
    const cues = [];
    const usedCueEventIds = new Set();
    const routineEventIdSet = new Set();

    batchSpecs.forEach((spec, batchIndex) => {
        const raw = batchOutputs[batchIndex];
        let parsed;
        try {
            parsed = readChronicle(raw, { places: spec.requestPlaces });
        } catch {
            return;
        }
        parsed.forEach((row, placeIndex) => {
            if (!row) return;
            const map = spec.placeMap[placeIndex];
            const requestPlace = spec.requestPlaces[placeIndex];
            if (!map || !requestPlace) return;
            Object.assign(refMap, map.refMap);
            const sourceEventIds = [...new Set(row.sources.map(ref => map.refMap[ref]).filter(Boolean))];
            if (!placesByKey.has(map.placeKey)) {
                placesByKey.set(map.placeKey, {
                    key: map.key,
                    placeKey: map.placeKey,
                    location: map.location,
                    prose: row.prose,
                    sources: [...row.sources],
                    sourceEventIds,
                    beats: [],
                    routineSources: [],
                    routineEventIds: [],
                });
            } else {
                const target = placesByKey.get(map.placeKey);
                target.prose = `${target.prose}\n\n${row.prose}`;
                target.sources = [...new Set([...target.sources, ...row.sources])];
                target.sourceEventIds = [...new Set([...target.sourceEventIds, ...sourceEventIds])];
            }
            const target = placesByKey.get(map.placeKey);
            for (const beat of row.beats || []) {
                if (target.beats.length >= 3 || cues.length >= 24) break;
                const eventIds = [...new Set(beat.sources.map(ref => map.refMap[ref]).filter(Boolean))];
                if (!eventIds.length || eventIds.some(id => usedCueEventIds.has(id))) continue;
                const durableBeat = { ...beat, eventIds };
                target.beats.push(durableBeat);
                cues.push(durableBeat);
                eventIds.forEach(id => usedCueEventIds.add(id));
            }
            for (const ref of row.routineSources || []) {
                const matched = requestPlace.current.filter(event => event.ref === ref);
                if (matched.length !== 1 || !isRoutineSuppressible(matched[0])) continue;
                const eventId = map.refMap[ref];
                if (!eventId || usedCueEventIds.has(eventId)) continue;
                if (!target.routineSources.includes(ref)) target.routineSources.push(ref);
                if (!target.routineEventIds.includes(eventId)) target.routineEventIds.push(eventId);
                routineEventIdSet.add(eventId);
            }
        });
    });

    if (!placesByKey.size) {
        throw new MultihogStateError('The Chronicle did not cite the supplied current records in places[].sources (cite routineSources refs in sources too).', 'INVALID_CHRONICLE_OUTPUT', 422);
    }

    for (const id of usedCueEventIds) routineEventIdSet.delete(id);
    const places = [...placesByKey.values()].map((place, index) => ({
        ...place,
        key: `p${index}`,
        routineEventIds: place.routineEventIds.filter(id => !usedCueEventIds.has(id)),
    }));
    return {
        formatVersion: CHRONICLE_FORMAT_VERSION,
        places,
        cues,
        routineEventIds: [...routineEventIdSet],
        refMap,
        omittedGroups: Array.isArray(omittedGroups) ? omittedGroups : [],
    };
}
