import { createHash, randomUUID } from 'node:crypto';
import {
    applyBenchCommands, benchedPartyEntries, extractCurrentTimeStr, findActivePartyMember, parseInWorldTime, removeDepartedPartyMembers,
} from '../../public/scripts/extensions/multihog/memo-processor.js';
import { BENCH_TOOL_NAME, parseBenchTags } from '../../public/scripts/multihog/bench-contract.js';
import { secureRollDie } from '../../public/scripts/multihog/dice-engine.js';
import { DEFAULT_BENCH_RETURN_NARRATIVE_PROMPT, expandPromptTemplate } from '../../public/scripts/multihog/gameplay-prompts.js';
import { actorName, reconcileMemoActorBindings, visualMemoBlocks } from './memo-actors.js';
import { findMemoActorId } from '../../public/scripts/multihog/memo-actor-identity.js';
import { readNarratorToolResults } from './narrator-tool-store.js';
import { recordComponentEffect } from './variant-effects.js';
import { recordTrackerHistory } from './tracker-history.js';
import { HISTORY_RETENTION_BYTES } from '../user-state/history-retention.js';
import { recordLifecycleEvent } from './lifecycle-events.js';

const RETIRED_TIMER_LIMIT = 512;
export const EARLY_BENCH_RETURN = Object.freeze({
    earlyReturnChance: 0.12,
    earlyReturnMinEtaHours: 2,
    earlyReturnMinRatio: 0.30,
    earlyReturnMaxRatio: 0.65,
});

export function expectedBenchReturnAt(timer) {
    const original = timer?.original_return_at;
    return Number.isSafeInteger(original) && original >= 0 ? original : timer?.return_at;
}

function anchorBenchTimer(database, chatId, id, time, now) {
    database.prepare(`UPDATE multihog_bench_timers SET benched_at = ?, original_return_at = ? + duration,
        return_at = ? + coalesce(nullif(trigger_duration, 0), duration), updated_at = ?
        WHERE chat_id = ? AND id = ? AND return_at IS NULL`).run(time, time, time, now, chatId, id);
}

export function benchWorldTime(memo) {
    const time = parseInWorldTime(extractCurrentTimeStr(visualMemoBlocks(memo).TIME));
    return Number.isSafeInteger(time) && time >= 0 ? time : null;
}

function checkModifier(task, lines) {
    const skills = lines.find(line => /^Key Skills:|^Skills:/i.test(line)) || '';
    const attributes = lines.find(line => /^Attr:/i.test(line)) || '';
    let skill = 'Survival', attribute = 'WIS';
    if (/\b(scout\w*|recon\w*|watch\w*)\b/i.test(task)) skill = 'Perception';
    if (/\b(study\w*|research\w*|investigat\w*)\b/i.test(task)) [skill, attribute] = ['Investigation', 'INT'];
    if (/\b(sneak\w*|infiltrat\w*|sabotag\w*|spy\w*)\b/i.test(task)) [skill, attribute] = ['Stealth', 'DEX'];
    if (/\b(negotia\w*|shopp\w*|buy\w*|persuad\w*)\b/i.test(task)) [skill, attribute] = ['Persuasion', 'CHA'];
    if (/\b(rest\w*|recover\w*)\b/i.test(task)) [skill, attribute] = ['Medicine', 'CON'];
    const skillMod = skills.match(new RegExp(`\\b${skill}\\s*([+-]\\d{1,2})\\b`, 'i'))?.[1];
    const attrMod = attributes.match(new RegExp(`\\b${attribute}\\s*\\d{1,2}\\s*\\(([+-]?\\d{1,2})\\)`, 'i'))?.[1];
    return Number(skillMod ?? attrMod ?? 0);
}

export function normalizeBenchRequest(tracker, args) {
    if (typeof args?.name !== 'string' || typeof args?.task !== 'string'
        || !args.name.trim() || args.name.length > 500 || !args.task.trim() || args.task.length > 1000
        || /[\r\n]|\[\/?[A-Z][A-Z_ ]*\]/i.test(args.task) || !Number.isFinite(args.eta_hours) || !Number.isFinite(args.dc)) return null;
    const entry = findActivePartyMember(tracker.currentMemo, args.name)
        || benchedPartyEntries(tracker.currentMemo).find(row => actorName(row.name) === actorName(args.name));
    if (!entry) return null;
    const memberKey = findMemoActorId(tracker.memoActorBindings, entry?.name);
    return { memberKey, name: entry.name, task: args.task.trim(), etaHours: Math.max(1, Math.min(720, args.eta_hours)),
        dc: Math.max(5, Math.min(30, Math.round(args.dc))), currentWorldTime: benchWorldTime(tracker.currentMemo) };
}

export function committedBenchRequests(database, runId, snapshot, text) {
    if (!snapshot.benchTriggerMode) return [];
    const tracker = snapshot.components?.tracker?.value || {};
    const entries = snapshot.benchTriggerMode === 'tool'
        ? readNarratorToolResults(database, runId).filter(({ call }) => call.name === BENCH_TOOL_NAME).map(({ call }) => {
            try { return typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments; } catch { return null; }
        }) : parseBenchTags(text);
    const requests = new Map();
    for (const entry of entries) {
        const request = normalizeBenchRequest(tracker, entry);
        if (request) requests.set(request.memberKey || actorName(request.name), request);
    }
    return [...requests.values()];
}

export function parsePermanentDepartures(text) {
    return [...String(text || '').matchAll(/\*\(\s*Left the party:\s*([^\r\n]{1,500}?)\s+[—–-]\s+[^\r\n]+?\)\*/gi)]
        .slice(0, 64).map(match => match[1].trim());
}

export function benchDeparturesForVariant(database, variantId) {
    return database.prepare(`SELECT t.member_id AS memberKey, t.member_label AS name, t.task,
        t.duration / 60.0 AS etaHours, t.dc, t.benched_at AS currentWorldTime
        FROM multihog_bench_departures d JOIN multihog_bench_timers t ON t.chat_id = d.chat_id AND t.id = d.timer_id
        WHERE d.variant_id = ? ORDER BY t.created_at, t.id`).all(variantId);
}

export function partyDepartureMemo(tracker, requests, departures) {
    const prior = tracker.currentMemo || '';
    const benches = requests.flatMap(request => {
        const name = tracker.memoActorBindings?.[request.memberKey]?.label;
        return name ? [{ name, reason: request.task }] : [];
    });
    const moved = applyBenchCommands(prior, prior, { benches, unbenches: [] });
    const memo = removeDepartedPartyMembers(moved, departures);
    return memo !== prior || benches.length ? memo : undefined;
}

/** Apply the explicit GM departure in the same transaction that promotes its owning variant. */
export function commitPartyDepartures(database, { chatId, variantId, requests, departures, mutationId, runId, messageId, chatRevision, now }) {
    if (!requests.length && !departures.length) return null;
    const stored = database.prepare(`SELECT revision, payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'tracker'`).get(chatId);
    if (!stored) return null;
    const prior = JSON.parse(stored.payload);
    const roster = requests.some(request => !request.memberKey)
        ? { ...prior, memoActorBindings: reconcileMemoActorBindings(prior, prior.currentMemo) } : prior;
    const boundRequests = requests.map(request => request.memberKey ? request : {
        ...request, memberKey: findMemoActorId(roster.memoActorBindings, request.name),
    });
    const currentMemo = partyDepartureMemo(roster, boundRequests, departures);
    if (currentMemo === undefined) return null;
    const next = { ...prior, currentMemo };
    const bindings = reconcileMemoActorBindings(roster, currentMemo);
    if (Object.keys(bindings).length) next.memoActorBindings = bindings;
    else delete next.memoActorBindings;
    updateBenchTimers(database, chatId, prior, next, now, boundRequests, variantId);
    const payload = JSON.stringify(next);
    if (payload === stored.payload) return null;
    if (currentMemo !== prior.currentMemo) recordTrackerHistory(database, chatId, prior.currentMemo, now, HISTORY_RETENTION_BYTES);
    const revision = Number(stored.revision) + 1;
    database.prepare(`UPDATE multihog_components SET payload = ?, checksum = ?, revision = ?, mutation_id = ?, updated_at = ?
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'tracker'`)
        .run(payload, createHash('sha256').update(payload).digest('hex'), revision, mutationId, now, chatId);
    recordComponentEffect(database, { variantId, chatId, component: 'tracker', before: prior, after: next,
        paths: ['currentMemo', 'memoActorBindings', 'benchTimerIds'], now });
    recordLifecycleEvent(database, { type: 'campaign:changed', chatId, variantId, messageId, chatRevision,
        generationId: runId, componentRevisions: { tracker: revision }, mutationId, now });
    return revision;
}

/** Leave previous episodes available for variant history. Only one episode is active per member. */
export function benchPartyMember(database, chatId, request, {
    previousId, variantId, modifier = 0, now = Date.now(), rng = Math.random, config = EARLY_BENCH_RETURN,
} = {}) {
    const { memberKey, name, task, etaHours, dc, currentWorldTime } = request;
    const hours = Math.max(1, Math.min(720, etaHours));
    const duration = Math.round(hours * 60);
    const difficulty = Math.max(5, Math.min(30, Math.round(dc)));
    const recorded = variantId && database.prepare(`SELECT d.timer_id FROM multihog_bench_departures d
        JOIN multihog_bench_timers t ON t.chat_id = d.chat_id AND t.id = d.timer_id
        WHERE d.chat_id = ? AND d.variant_id = ? AND t.member_id = ? ORDER BY t.created_at DESC, t.id LIMIT 1`)
        .get(chatId, variantId, memberKey);
    if (recorded) return recorded.timer_id;
    const previous = previousId && database.prepare('SELECT * FROM multihog_bench_timers WHERE chat_id = ? AND id = ? AND member_id = ?')
        .get(chatId, previousId, memberKey);
    if (previous && (previous.roll_result_json || (previous.task === task && previous.duration === duration && previous.dc === difficulty))) {
        if (variantId) linkBenchDeparture(database, chatId, previousId, variantId);
        return previousId;
    }
    const time = Number.isSafeInteger(currentWorldTime) && currentWorldTime >= 0 ? currentWorldTime : null;
    let triggerDuration = duration;
    if (hours >= config.earlyReturnMinEtaHours && config.earlyReturnChance > 0 && rng() < config.earlyReturnChance) {
        const ratio = config.earlyReturnMinRatio + rng() * (config.earlyReturnMaxRatio - config.earlyReturnMinRatio);
        triggerDuration = Math.min(duration, Math.max(60, Math.round(duration * ratio)));
    }
    const id = randomUUID();
    database.prepare(`INSERT INTO multihog_bench_timers
        (chat_id, id, member_id, member_label, task, benched_at, return_at, duration, dc, modifier, created_at, updated_at,
         original_return_at, is_early, trigger_duration)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(chatId, id, memberKey, name, task, time, time === null ? null : time + triggerDuration, duration, difficulty, modifier, now, now,
            time === null ? -1 : time + duration, Number(triggerDuration < duration), triggerDuration);
    if (variantId) linkBenchDeparture(database, chatId, id, variantId);
    return id;
}

export function linkBenchDeparture(database, chatId, timerId, variantId) {
    database.prepare('INSERT OR IGNORE INTO multihog_bench_departures(chat_id, timer_id, variant_id) VALUES (?, ?, ?)')
        .run(chatId, timerId, variantId);
}

/** Match committed GM intents by UUID. Tracker edits can clear an absence but cannot start its timer. */
export function updateBenchTimers(database, chatId, prior, next, now, requests = [], variantId = null) {
    const previouslyBenched = new Set(benchedPartyEntries(prior.currentMemo).map(entry => actorName(entry.name)));
    const roster = new Map(benchedPartyEntries(next.currentMemo).map(entry => [actorName(entry.name), entry]));
    const time = benchWorldTime(next.currentMemo);
    const requested = new Map(requests.map(request => [request.memberKey, request]));
    const pointers = {};
    for (const [memberId, { label }] of Object.entries(next.memoActorBindings || {})) {
        const name = actorName(label);
        const entry = roster.get(name);
        if (!entry) continue;
        const previousName = actorName(prior.memoActorBindings?.[memberId]?.label || label);
        const previousId = previouslyBenched.has(previousName) ? prior.benchTimerIds?.[memberId] : undefined;
        const request = requested.get(memberId);
        if (request) {
            pointers[memberId] = benchPartyMember(database, chatId, { ...request, name: label }, {
                previousId, variantId, modifier: checkModifier(request.task, entry.lines), now,
            });
        } else if (previousId) {
            pointers[memberId] = previousId;
        }
        if (pointers[memberId] && time !== null) {
            anchorBenchTimer(database, chatId, pointers[memberId], time, now);
        }
    }
    if (Object.keys(pointers).length) next.benchTimerIds = pointers;
    else delete next.benchTimerIds;
    for (const [memberId, id] of Object.entries(prior.benchTimerIds || {})) {
        if (pointers[memberId] !== id) database.prepare(`UPDATE multihog_bench_timers SET status = 'RESOLVED', updated_at = ?
            WHERE chat_id = ? AND id = ?`).run(now, chatId, id);
    }
    // Keep active absences plus a bounded archive for undo, alternate variants, and branching.
    database.prepare(`DELETE FROM multihog_bench_timers WHERE chat_id = ? AND id IN (
        SELECT id FROM multihog_bench_timers WHERE chat_id = ? AND id NOT IN (SELECT value FROM json_each(?))
        ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)`)
        .run(chatId, chatId, JSON.stringify(Object.values(pointers)), RETIRED_TIMER_LIMIT);
}

const narrative = {
    'CRITICAL SUCCESS': 'Narrate an exceptional success and a strong result from the errand.',
    SUCCESS: 'Narrate a successful errand and a clean return or report.',
    FAILURE: 'Narrate a setback or incomplete result when the errand comes back into the story.',
    'CRITICAL FAILURE': 'They do NOT return cleanly. Narrate an injured return, overdue silence, or a rescue hook.',
};

const earlyNarrative = {
    'CRITICAL SUCCESS': 'They finished exceptionally fast, caught a lucky break, or found exactly what they needed.',
    SUCCESS: 'They finished fast, caught a lucky break, or found what they needed immediately.',
    FAILURE: 'They hit a dead end, were spooked by a patrol, or had to abort empty-handed.',
    'CRITICAL FAILURE': 'Narrate an abrupt retreat back to the party, an injured arrival, or an arrival with pursuers close behind.',
};

function formatBenchDuration(minutes) {
    const hours = Math.floor(minutes / 60), remainder = minutes % 60;
    return [hours && `${hours}h`, remainder && `${remainder}m`].filter(Boolean).join(' ') || '0m';
}

function directive(timer, name, result, elapsed, customTemplate) {
    const { roll, modifier, total, dc, tier } = result;
    const math = modifier < 0 ? `- ${-modifier}` : `+ ${modifier}`;
    const timing = result.early
        ? `TIMING: Returned EARLY (after ${formatBenchDuration(elapsed)} of an expected ${formatBenchDuration(timer.duration)}). Narrate their arrival this turn and give a sensible reason consistent with the check outcome.\n`
        : '';
    let outcome;
    if (customTemplate !== undefined && customTemplate !== DEFAULT_BENCH_RETURN_NARRATIVE_PROMPT) {
        outcome = expandPromptTemplate(String(customTemplate || ''), {
            early: Boolean(result.early),
            normal: !result.early,
            criticalSuccess: tier === 'CRITICAL SUCCESS',
            success: tier === 'SUCCESS',
            failure: tier === 'FAILURE',
            criticalFailure: tier === 'CRITICAL FAILURE',
            tier,
            name,
        }).trim();
    } else {
        outcome = (result.early ? earlyNarrative : narrative)[tier];
    }
    return `[BENCH RETURN DUE — MANDATORY]\n${name}'s errand (${JSON.stringify(timer.task)}) has concluded.\n`
        + `Pre-return check: ${tier} (rolled ${roll} ${math} = ${total} vs DC ${dc}).\n`
        + timing + `Resolve their return this turn.${outcome ? ` ${outcome}` : ''} If they rejoin, narrate unbenching without re-declaring stats.`;
}

/** Freeze random outcomes in the same transaction as the generation's prompt snapshot. */
export function captureBenchReturns(database, { chatId, tracker, mode, targetMessageId }) {
    const lookup = database.prepare('SELECT * FROM multihog_bench_timers WHERE chat_id = ? AND id = ?');
    const time = benchWorldTime(tracker.currentMemo);
    let due;
    if (mode === 'swipe') {
        // A swipe recreates a turn, including its original results. Its own post-turn clock
        // advance must not make new errands due retroactively.
        due = database.prepare(`SELECT t.* FROM multihog_bench_timers t
            WHERE t.chat_id = ? AND t.id IN (
                SELECT r.timer_id FROM multihog_bench_returns r
                JOIN multihog_message_variants v ON v.id = r.variant_id
                WHERE v.chat_id = t.chat_id AND v.message_id = ? AND r.chat_id = t.chat_id
                UNION
                SELECT json_extract(b.value, '$.timerId') FROM multihog_message_variants v
                JOIN multihog_generation_runs g ON g.id = v.source_run_id
                JOIN json_each(g.prompt_snapshot_json, '$.benchReturns') b
                WHERE v.chat_id = t.chat_id AND v.message_id = ? AND g.status = 'aborted'
            ) ORDER BY t.return_at, t.id`).all(chatId, targetMessageId, targetMessageId);
    } else {
        const active = new Set(benchedPartyEntries(tracker.currentMemo).map(entry => actorName(entry.name)));
        const alreadyDelivered = database.prepare(`SELECT 1 FROM multihog_bench_returns r
            JOIN multihog_variant_selection s ON s.variant_id = r.variant_id WHERE r.chat_id = ? AND r.timer_id = ?`);
        due = [];
        for (const [memberId, id] of Object.entries(tracker.benchTimerIds || {})) {
            if (!active.has(actorName(tracker.memoActorBindings?.[memberId]?.label))) continue;
            const timer = lookup.get(chatId, id);
            if (!timer || timer.member_id !== memberId || alreadyDelivered.get(chatId, id)) continue;
            if (timer.roll_result_json) due.push(timer);
            else if (timer.return_at === null && time !== null) {
                anchorBenchTimer(database, chatId, id, time, Date.now());
            } else if (time !== null && time >= timer.return_at) due.push(timer);
        }
        due.sort((a, b) => a.return_at - b.return_at || a.id.localeCompare(b.id));
    }
    const campaignConfigRow = database.prepare(`SELECT payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config'`).get(chatId);
    const benchTemplate = campaignConfigRow ? JSON.parse(campaignConfigRow.payload || '{}').benchReturnNarrativePrompt : undefined;
    return due.map(timer => {
        let result = timer.roll_result_json ? JSON.parse(timer.roll_result_json) : null;
        const name = tracker.memoActorBindings?.[timer.member_id]?.label || timer.member_label;
        if (!result) {
            const roll = secureRollDie(20), total = roll + timer.modifier;
            const margin = total - timer.dc;
            let tier = margin >= 0 ? 'SUCCESS' : 'FAILURE';
            if (roll === 20 || (roll !== 1 && margin >= 10)) tier = 'CRITICAL SUCCESS';
            else if (roll === 1 || margin <= -10) tier = 'CRITICAL FAILURE';
            const early = timer.is_early === 1 && time !== null && time < timer.original_return_at;
            const weight = timer.task.match(/^\[(routine|minor|standard|major)\]/i)?.[1]?.toLowerCase() || 'standard';
            result = { roll, modifier: timer.modifier, total, dc: timer.dc, tier, weight, ...(early ? { early } : {}) };
            result.text = directive(timer, name, result, time - timer.benched_at, benchTemplate);
            database.prepare(`UPDATE multihog_bench_timers SET roll_result_json = ?, status = 'PENDING_RESOLUTION',
                updated_at = ? WHERE chat_id = ? AND id = ?`).run(JSON.stringify(result), Date.now(), chatId, timer.id);
        } else if (mode !== 'swipe' && timer.status !== 'PENDING_RESOLUTION') {
            database.prepare(`UPDATE multihog_bench_timers SET status = 'PENDING_RESOLUTION', updated_at = ?
                WHERE chat_id = ? AND id = ?`).run(Date.now(), chatId, timer.id);
        }
        return { timerId: timer.id, text: result.text };
    });
}

export function commitBenchReturns(database, chatId, variantId, returns, { finalize = false, now = Date.now() } = {}) {
    for (const { timerId } of returns || []) {
        database.prepare(`INSERT OR IGNORE INTO multihog_bench_returns (chat_id, timer_id, variant_id)
            SELECT chat_id, id, ? FROM multihog_bench_timers WHERE chat_id = ? AND id = ?`)
            .run(variantId, chatId, timerId);
        if (finalize) database.prepare(`UPDATE multihog_bench_timers SET status = CASE
            WHEN json_extract(roll_result_json, '$.tier') = 'CRITICAL FAILURE'
                AND coalesce(json_extract(roll_result_json, '$.early'), 0) = 0 THEN 'OVERDUE' ELSE 'RESOLVED' END,
            updated_at = ? WHERE chat_id = ? AND id = ? AND roll_result_json IS NOT NULL`).run(now, chatId, timerId);
    }
}

export function overdueBenchNames(database, chatId, tracker) {
    const overdue = database.prepare(`SELECT t.member_id FROM multihog_bench_timers t
        JOIN multihog_bench_returns r ON r.chat_id = t.chat_id AND r.timer_id = t.id
        JOIN multihog_variant_selection s ON s.variant_id = r.variant_id
        WHERE t.chat_id = ? AND t.id = ? AND json_extract(t.roll_result_json, '$.tier') = 'CRITICAL FAILURE'
        AND coalesce(json_extract(t.roll_result_json, '$.early'), 0) = 0 LIMIT 1`);
    return Object.entries(tracker.benchTimerIds || {}).flatMap(([memberId, id]) => {
        const name = tracker.memoActorBindings?.[memberId]?.label;
        return name && overdue.get(chatId, id)?.member_id === memberId ? [name] : [];
    });
}

export function inheritBenchVariantLinks(database, fromVariantId, toVariantId) {
    database.prepare(`INSERT OR IGNORE INTO multihog_bench_returns (chat_id, timer_id, variant_id)
        SELECT chat_id, timer_id, ? FROM multihog_bench_returns WHERE variant_id = ?`)
        .run(toVariantId, fromVariantId);
    database.prepare(`INSERT OR IGNORE INTO multihog_bench_departures (chat_id, timer_id, variant_id)
        SELECT chat_id, timer_id, ? FROM multihog_bench_departures WHERE variant_id = ?`)
        .run(toVariantId, fromVariantId);
}
