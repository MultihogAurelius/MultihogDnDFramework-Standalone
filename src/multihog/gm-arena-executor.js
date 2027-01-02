/**
 * Isolated GM Arena encounter executor.
 *
 * Reuses:
 * - src/multihog/forum-rounds.js (discussion context, receipts, publication, round closing)
 * - src/multihog/evolution-forum.js (forumContribution validation)
 * - public/scripts/extensions/multihog/map-clash-lib.js (ResolveClash tool, anti-reroll cache, casualty reconciliation)
 * - public/scripts/extensions/multihog/dungeon-reality.js (applyDungeonMapTransaction, normalizeDungeonMapDocument)
 * - public/scripts/multihog/dice-engine.js (secureRollDie)
 *
 * No live campaign wiring, no transaction held across inference, lease & revision checked commits.
 */

import crypto from 'node:crypto';
import {
    prepareDiscussionCycle,
    startNextRound,
    buildDiscussionContext,
    recordRoundReceipt,
    readRoundReceipts,
    publishDiscussionRound,
    closeDiscussionRound,
    readDiscussionForEvolution,
    readRound,
} from './forum-rounds.js';
import { forumContribution, readForumPosts } from './evolution-forum.js';
import { buildForumRoundSystemPrompt, buildForumRoundUserMessage } from '../../public/scripts/multihog/forum-round-prompt.js';
import {
    ARENA_COMMANDER_SYSTEM_PROMPT,
    ARENA_REFEREE_SYSTEM_PROMPT,
    buildCommanderOrderUserMessage,
    buildRefereeUserMessage,
    buildRefereeCorrectionPrompt,
} from '../../public/scripts/multihog/gm-arena-prompt.js';
import {
    projectCommanderView,
    buildNeutralRefereeAllowlist,
    filterObservationForSide,
} from './gm-arena-fixture.js';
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

export const ARENA_LEASE_MS = 3 * 60 * 1000;
export const ARENA_DEFAULT_DISCUSSION_ROUNDS = 2;

const ALLOWED_NON_COMBAT_OPS = new Set(['SET_ASSET', 'MOVE_ASSET', 'ADD_CONNECTION', 'SET_AREA', 'DEPART_ASSET']);

function nowMs() {
    return Date.now();
}

export function formatArenaClock(minutes) {
    const day = Math.floor(minutes / 1440) + 1;
    const hour = Math.floor((minutes % 1440) / 60);
    const min = minutes % 60;
    return `Day ${day}, ${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** Ensure the compact, isolated GM Arena tables exist on the given SQLite database. */
export function ensureArenaSchema(database) {
    database.exec(`
        CREATE TABLE IF NOT EXISTS multihog_arena_matches (
            id TEXT PRIMARY KEY,
            world_id TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (revision > 0),
            status TEXT NOT NULL CHECK (status IN ('ready', 'running', 'paused', 'dormant', 'resolved', 'horizon')),
            clock_minutes INTEGER NOT NULL,
            clock_label TEXT NOT NULL,
            interval_minutes INTEGER NOT NULL CHECK (interval_minutes > 0),
            max_rounds INTEGER NOT NULL CHECK (max_rounds > 0),
            current_round INTEGER NOT NULL DEFAULT 0,
            document_json TEXT NOT NULL CHECK (json_valid(document_json)),
            controllers_json TEXT NOT NULL CHECK (json_valid(controllers_json)),
            sides_json TEXT NOT NULL CHECK (json_valid(sides_json)),
            sightings_json TEXT NOT NULL CHECK (json_valid(sightings_json)),
            reports_json TEXT NOT NULL CHECK (json_valid(reports_json)),
            prior_orders_json TEXT NOT NULL CHECK (json_valid(prior_orders_json)),
            history_json TEXT NOT NULL CHECK (json_valid(history_json)),
            departures_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(departures_json)),
            resolution_reason TEXT,
            lease_token TEXT,
            lease_expires_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE IF NOT EXISTS multihog_arena_round_receipts (
            match_id TEXT NOT NULL REFERENCES multihog_arena_matches(id) ON DELETE CASCADE,
            round INTEGER NOT NULL,
            phase TEXT NOT NULL CHECK (phase IN ('discussion_cycle', 'order', 'clash', 'referee', 'commit', 'reaction')),
            item_key TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('completed', 'failed', 'skipped')),
            payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
            error TEXT,
            attempts INTEGER NOT NULL DEFAULT 1,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (match_id, round, phase, item_key)
        ) STRICT;
    `);
    // Additive migration for databases created before durable departure tracking.
    const cols = database.prepare('PRAGMA table_info(multihog_arena_matches)').all().map(c => c.name);
    if (!cols.includes('departures_json')) {
        database.exec('ALTER TABLE multihog_arena_matches ADD COLUMN departures_json TEXT NOT NULL DEFAULT \'[]\' CHECK (json_valid(departures_json));');
    }
}

function withTransaction(database, fn) {
    database.exec('BEGIN IMMEDIATE');
    try {
        const result = fn();
        database.exec('COMMIT');
        return result;
    } catch (error) {
        try { database.exec('ROLLBACK'); } catch { /* ignore */ }
        throw error;
    }
}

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

const TRUNCATED_FINISH_REASONS = new Set(['length', 'max_tokens']);

function isTruncatedFinish(finishReason) {
    return TRUNCATED_FINISH_REASONS.has(String(finishReason || '').trim().toLowerCase());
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

function getReceipt(database, matchId, round, phase, itemKey) {
    const row = database.prepare(`
        SELECT status, payload_json, error, attempts
        FROM multihog_arena_round_receipts
        WHERE match_id = ? AND round = ? AND phase = ? AND item_key = ?
    `).get(matchId, round, phase, itemKey);
    if (!row) return null;
    return { ...row, payload: JSON.parse(row.payload_json) };
}

function upsertReceipt(database, { matchId, round, phase, itemKey, status, payload = {}, error = null }) {
    const ts = nowMs();
    database.prepare(`
        INSERT INTO multihog_arena_round_receipts
            (match_id, round, phase, item_key, status, payload_json, error, attempts, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(match_id, round, phase, item_key) DO UPDATE SET
            status = excluded.status,
            payload_json = excluded.payload_json,
            error = excluded.error,
            attempts = multihog_arena_round_receipts.attempts + 1,
            updated_at = excluded.updated_at
    `).run(matchId, round, phase, itemKey, status, JSON.stringify(payload), error, ts);
}

/**
 * Create a new isolated GM Arena match backed by a disposable forum world row.
 */
export function createArenaMatch(database, fixture, { matchId = crypto.randomUUID(), worldId = matchId } = {}) {
    ensureArenaSchema(database);
    const ts = nowMs();
    const document = normalizeDungeonMapDocument(structuredClone(fixture.document), fixture.document.site);
    const sideIds = Object.keys(fixture.sides);
    const sightings = Object.fromEntries(sideIds.map(sid => [sid, fixture.initialSightings?.[sid] || []]));
    const reports = Object.fromEntries(sideIds.map(sid => [sid, []]));
    const priorOrders = Object.fromEntries(sideIds.map(sid => [sid, []]));

    withTransaction(database, () => {
        database.prepare(`
            INSERT OR IGNORE INTO multihog_world_simulations
                (id, library_world_id, library_revision, title, revision, status, created_at, updated_at)
            VALUES (?, 'gm-arena', 1, ?, 1, 'ready', ?, ?)
        `).run(worldId, document.site || 'GM Arena', ts, ts);

        database.prepare(`
            INSERT OR IGNORE INTO multihog_evolution_forums
                (world_id, enabled, knowledge_boundary, dedicated, sequence, cutoff, last_delivery_json)
            VALUES (?, 1, 1, 1, 0, 0, '[]')
        `).run(worldId);

        database.prepare(`
            INSERT INTO multihog_arena_matches (
                id, world_id, revision, status, clock_minutes, clock_label, interval_minutes,
                max_rounds, current_round, document_json, controllers_json, sides_json,
                sightings_json, reports_json, prior_orders_json, history_json, departures_json,
                created_at, updated_at
            ) VALUES (?, ?, 1, 'ready', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)
        `).run(
            matchId,
            worldId,
            fixture.clockMinutes,
            fixture.clockLabel,
            fixture.intervalMinutes,
            fixture.maxRounds,
            JSON.stringify(document),
            JSON.stringify(fixture.controllers),
            JSON.stringify(fixture.sides),
            JSON.stringify(sightings),
            JSON.stringify(reports),
            JSON.stringify(priorOrders),
            ts,
            ts,
        );
    });

    return loadArenaMatch(database, matchId);
}

/** Read a match row with parsed JSON fields. */
export function loadArenaMatch(database, matchId) {
    const row = database.prepare('SELECT * FROM multihog_arena_matches WHERE id = ?').get(matchId);
    if (!row) return null;
    return {
        id: row.id,
        worldId: row.world_id,
        revision: row.revision,
        status: row.status,
        clockMinutes: row.clock_minutes,
        clockLabel: row.clock_label,
        intervalMinutes: row.interval_minutes,
        maxRounds: row.max_rounds,
        currentRound: row.current_round,
        document: JSON.parse(row.document_json),
        controllers: JSON.parse(row.controllers_json),
        sides: JSON.parse(row.sides_json),
        sightings: JSON.parse(row.sightings_json),
        reports: JSON.parse(row.reports_json),
        priorOrders: JSON.parse(row.prior_orders_json),
        history: JSON.parse(row.history_json),
        departures: JSON.parse(row.departures_json || '[]'),
        resolutionReason: row.resolution_reason,
        leaseToken: row.lease_token,
        leaseExpiresAt: row.lease_expires_at,
    };
}

/** Acquire a short-lived lease token for a match without holding a transaction across inference. */
export function acquireArenaLease(database, matchId, { leaseToken = crypto.randomUUID(), leaseMs = ARENA_LEASE_MS } = {}) {
    const ts = nowMs();
    return withTransaction(database, () => {
        const row = database.prepare('SELECT lease_token, lease_expires_at FROM multihog_arena_matches WHERE id = ?').get(matchId);
        if (!row) throw new Error(`Arena match "${matchId}" not found.`);
        if (row.lease_token && row.lease_token !== leaseToken && row.lease_expires_at > ts) {
            return { ok: false, error: 'LEASE_HELD' };
        }
        database.prepare('UPDATE multihog_arena_matches SET lease_token = ?, lease_expires_at = ?, updated_at = ? WHERE id = ?')
            .run(leaseToken, ts + leaseMs, ts, matchId);
        return { ok: true, leaseToken };
    });
}

function releaseArenaLease(database, matchId, leaseToken) {
    database.prepare('UPDATE multihog_arena_matches SET lease_token = NULL, lease_expires_at = NULL WHERE id = ? AND lease_token = ?')
        .run(matchId, leaseToken);
}

/**
 * Explicitly reactivate a dormant encounter (e.g. when a future GM or world event
 * warrants renewed tactical adjudication). Fails closed on revision mismatch and
 * never reopens resolved or horizon-exhausted encounters.
 */
export function reactivateArenaMatch(database, matchId, { expectedRevision, reason = 'Renewed local development warrants adjudication.' } = {}) {
    return withTransaction(database, () => {
        const row = database.prepare('SELECT revision, status, clock_label, current_round, history_json FROM multihog_arena_matches WHERE id = ?').get(matchId);
        if (!row) return { ok: false, error: 'NOT_FOUND' };
        if (expectedRevision !== undefined && row.revision !== expectedRevision) {
            return { ok: false, error: 'REVISION_CONFLICT' };
        }
        if (row.status !== 'dormant') {
            return { ok: false, error: `CANNOT_REACTIVATE_${String(row.status || '').toUpperCase()}` };
        }
        const history = JSON.parse(row.history_json || '[]');
        history.push({
            round: row.current_round,
            clockLabel: row.clock_label,
            summary: `Encounter reactivated: ${String(reason || '').slice(0, 240)}`,
        });
        const nextRevision = row.revision + 1;
        database.prepare(`
            UPDATE multihog_arena_matches SET
                revision = ?,
                status = 'ready',
                resolution_reason = NULL,
                history_json = ?,
                updated_at = ?
            WHERE id = ? AND revision = ? AND status = 'dormant'
        `).run(nextRevision, JSON.stringify(history), nowMs(), matchId, row.revision);
        return { ok: true, match: loadArenaMatch(database, matchId) };
    });
}

/**
 * Find the shortest open traversable path between two area IDs on the map.
 * Respects LOCKED/BLOCKED/DESTROYED connections and any LOCKED/BLOCKED gate FEATURE
 * sitting on an intermediate area when moving through it.
 */
export function findOpenPath(document, fromAreaId, toAreaId) {
    if (!fromAreaId || !toAreaId) return null;
    if (fromAreaId === toAreaId) return [fromAreaId];
    const areas = new Map((document?.areas || []).map(a => [a.id, a]));
    if (!areas.has(fromAreaId) || !areas.has(toAreaId)) return null;

    // Areas hosting a LOCKED/BLOCKED barrier feature cannot be transited through (though either side can engage the barrier itself).
    const barredAreas = new Set(
        (document?.assets || [])
            .filter(a => !['CREATURE', 'GROUP', 'ITEM'].includes(a.kind) && ['LOCKED', 'BLOCKED'].includes(String(a.state || '').toUpperCase()))
            .map(a => a.location),
    );

    const queue = [[fromAreaId]];
    const visited = new Set([fromAreaId]);
    while (queue.length) {
        const path = queue.shift();
        const current = path[path.length - 1];
        const area = areas.get(current);
        for (const conn of (area?.connections || [])) {
            const state = String(conn?.state || 'OPEN').toUpperCase();
            if (['LOCKED', 'BLOCKED', 'DESTROYED'].includes(state)) continue;
            const next = conn?.to;
            if (!next || visited.has(next) || !areas.has(next)) continue;
            // Allow entering the barred area itself, but forbid passing THROUGH it to reach beyond.
            if (current !== fromAreaId && barredAreas.has(current)) continue;
            const nextPath = [...path, next];
            if (next === toAreaId) return nextPath;
            visited.add(next);
            queue.push(nextPath);
        }
    }
    return null;
}

/**
 * Verify spatial eligibility for a ResolveClash batch before rolling dice.
 * Rejects clashes where attackers have no open traversable path to reach defenders.
 */
export function checkClashSpatialEligibility(rawArgs, document) {
    const items = Array.isArray(rawArgs?.clashes)
        ? rawArgs.clashes
        : (rawArgs?.attacker_ids ? [rawArgs] : []);
    if (!items.length) return { ok: true, paths: [] };

    const assets = new Map((document?.assets || []).map(a => [a.id, a]));
    const errors = [];
    const paths = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const attIds = Array.isArray(item?.attacker_ids) ? item.attacker_ids : [];
        const defIds = Array.isArray(item?.defender_ids) ? item.defender_ids : [];
        for (const aid of attIds) {
            const att = assets.get(aid);
            if (!att) continue;
            for (const did of defIds) {
                const def = assets.get(did);
                if (!def) continue;
                const openPath = findOpenPath(document, att.location, def.location);
                if (!openPath) {
                    errors.push(`Clash ${i + 1} (${aid} at ${att.location} vs ${did} at ${def.location}): SPATIALLY_INELIGIBLE — no open traversable path connects them (locked gate or disconnected areas).`);
                } else {
                    paths.push({ clashIndex: i, attackerId: aid, defenderId: did, path: openPath });
                }
            }
        }
    }
    return { ok: errors.length === 0, errors, paths };
}

/**
 * Validate referee operations against authority, reach/existence, duplicate bell custody,
 * and invented forces before applying through applyDungeonMapTransaction.
 */
export function validateRefereeOperations({ document, operations, controllers, operationId = 'arena-tx', currentTime = '', transitContext = null, priorDepartures = [] }) {
    const errors = [];
    if (!Array.isArray(operations)) {
        return { ok: false, errors: ['"operations" must be an array.'], document, departures: [] };
    }

    const existingIds = new Set((document.assets || []).map(a => a.id));
    for (let i = 0; i < operations.length; i++) {
        const op = operations[i];
        if (!op || typeof op !== 'object') {
            errors.push(`operations[${i}] must be an object.`);
            continue;
        }
        const kind = String(op.op || '').trim().toUpperCase();
        if (kind === 'ADD_ASSET') {
            const id = String(op.asset_id || op.id || op.asset?.id || '').trim();
            if (!existingIds.has(id)) {
                errors.push(`operations[${i}] ADD_ASSET "${id || '(unnamed)'}" is rejected: no new forces or duplicate items may be invented in the arena fixture.`);
            }
            continue;
        }
        if (kind === 'DELETE_ASSET' || kind === 'REMOVE_ASSET') {
            errors.push(`operations[${i}] ${kind} is not permitted; mark dead/destroyed units with SET_ASSET state instead.`);
            continue;
        }
        if (!ALLOWED_NON_COMBAT_OPS.has(kind)) {
            errors.push(`operations[${i}] unsupported op "${kind}". Allowed: ${[...ALLOWED_NON_COMBAT_OPS].join(', ')}.`);
        }
    }

    if (errors.length) {
        return { ok: false, errors, document, departures: [] };
    }

    // Apply via the authoritative dungeon map transaction validator.
    const txResult = operations.length
        ? applyDungeonMapTransaction(document, { operation_id: operationId, operations }, { currentTime, ...(transitContext ? { transitContext } : {}) })
        : { ok: true, document: normalizeDungeonMapDocument(structuredClone(document), document.site), departures: [], errors: [] };

    if (!txResult.ok) {
        return {
            ok: false,
            errors: (txResult.errors || []).map(e => `${e.code || 'TX_ERROR'} at ${e.path || 'map'}: ${e.hint || e.message || JSON.stringify(e)}`),
            document,
            departures: [],
        };
    }

    const nextDoc = txResult.document;
    const departures = (Array.isArray(txResult.departures) ? txResult.departures : []).map(dep => ({
        ...dep,
        controller: controllers[dep.assetId] || null,
    }));

    // Collect every departed asset ID (carrier + cargo) across BOTH prior rounds AND this transaction.
    const collectDepartedIds = (list) => {
        const ids = new Set();
        for (const dep of (Array.isArray(list) ? list : [])) {
            if (dep?.assetId) ids.add(dep.assetId);
            for (const item of (Array.isArray(dep?.cargo) ? dep.cargo : [])) {
                if (item?.id) ids.add(item.id);
            }
        }
        return ids;
    };
    const priorDepartedIds = collectDepartedIds(priorDepartures);
    const currentDepartedIds = collectDepartedIds(departures);
    const allDepartedIds = new Set([...priorDepartedIds, ...currentDepartedIds]);

    // General unique-asset custody invariant across map assets + prior departures + current departures.
    // Prevents recreating a departed asset, losing a controlled asset, or duplicating any tracked ID.
    const mapIdCounts = new Map();
    for (const asset of (nextDoc.assets || [])) {
        mapIdCounts.set(asset.id, (mapIdCounts.get(asset.id) || 0) + 1);
    }
    for (const [id, count] of mapIdCounts.entries()) {
        if (count > 1) {
            errors.push(`Duplicate asset ID "${id}" detected on map (count=${count}); must be unique.`);
        }
        if (priorDepartedIds.has(id) || currentDepartedIds.has(id)) {
            errors.push(`Departed asset "${id}" cannot simultaneously remain on the encounter map.`);
        }
    }
    for (const assetId of Object.keys(controllers)) {
        const onMap = mapIdCounts.has(assetId);
        const departed = allDepartedIds.has(assetId);
        if (!onMap && !departed) {
            errors.push(`Controlled asset "${assetId}" disappeared from map document without a departure record.`);
        }
    }
    if (errors.length) return { ok: false, errors, document, departures: [] };

    return { ok: true, errors: [], document: nextDoc, departures };
}

function diffDocuments(beforeDoc, afterDoc) {
    const beforeAssets = new Map((beforeDoc.assets || []).map(a => [a.id, a]));
    const afterAssets = new Map((afterDoc.assets || []).map(a => [a.id, a]));
    const changes = [];
    for (const [id, after] of afterAssets) {
        const before = beforeAssets.get(id);
        if (!before) {
            changes.push({ assetId: id, type: 'added', after });
            continue;
        }
        const delta = {};
        if (before.location !== after.location) delta.location = [before.location, after.location];
        if (before.state !== after.state) delta.state = [before.state, after.state];
        if (before.count !== after.count) delta.count = [before.count, after.count];
        if (Boolean(before.critical_wound?.active) !== Boolean(after.critical_wound?.active)) {
            delta.critical_wound = [before.critical_wound || null, after.critical_wound || null];
        }
        if (Object.keys(delta).length) {
            changes.push({ assetId: id, type: 'updated', delta });
        }
    }
    return changes;
}

/**
 * Execute (or resume) one complete round of the isolated GM Arena.
 *
 * Phases:
 * 1. Brief both sides (separate projected views from pinned revision)
 * 2. Open discussion (two short rounds via forum-rounds.js at the same clock)
 * 3. Seal private orders (independently, before referee is ever called)
 * 4. Blind referee adjudication (fresh request, strict allowlist, ResolveClash tool)
 * 5. Validate & commit once (lease + revision checked inside BEGIN IMMEDIATE)
 * 6. Return filtered observations + optional public reaction round
 */
export async function executeArenaRound({
    database,
    matchId,
    round,
    provider,
    profile = { model: 'arena-scripted' },
    discussionRounds = ARENA_DEFAULT_DISCUSSION_ROUNDS,
    includeReactionRound = true,
    reverseOrder = false,
    swapLabels = false,
    swapRefereeOrder = false,
    personas = null,
    transitContext = null,
    maxRetries = 1,
    rollClashDie = secureRollDie,
    leaseToken = crypto.randomUUID(),
    signal,
}) {
    const startMs = nowMs();
    const match = loadArenaMatch(database, matchId);
    if (!match) throw new Error(`Arena match "${matchId}" not found.`);
    if (!Number.isInteger(round) || round < 1) throw new Error('Round must be a positive integer.');

    const trace = {
        matchId,
        round,
        clockLabel: match.clockLabel,
        nextClockLabel: formatArenaClock(match.clockMinutes + match.intervalMinutes),
        publicThread: [],
        sealedOrders: null, // Populated ONLY after both orders are sealed
        rulings: null,
        committedDiff: [],
        nextBriefings: {},
        requests: {
            discussion: [],
            orders: [],
            referee: [],
            reaction: [],
        },
        telemetry: {
            phaseMs: {},
            providerCalls: 0,
            attempts: {},
            corrections: [],
            truncations: [],
            inputChars: { orders: {}, referee: 0 },
            failures: [],
            skips: [],
        },
    };

    // Fast path: if this round is already committed, return durable observer trace without rerolling or advancing.
    const committedReceipt = getReceipt(database, matchId, round, 'commit', 'round');
    if (committedReceipt?.status === 'completed') {
        const posts = readForumPosts(database, match.worldId, 0);
        trace.alreadyCommitted = true;
        trace.publicThread = posts;
        trace.sealedOrders = committedReceipt.payload.sealedOrders;
        trace.rulings = committedReceipt.payload.rulings;
        trace.committedDiff = committedReceipt.payload.committedDiff;
        trace.nextBriefings = committedReceipt.payload.nextBriefings;
        trace.telemetry.skips.push('round_already_committed');
        return {
            ok: true,
            alreadyCommitted: true,
            match: loadArenaMatch(database, matchId),
            trace,
        };
    }

    // Enforce dormancy & termination guards: never spend inference or mutate state on non-active encounters.
    if (['dormant', 'resolved', 'horizon'].includes(match.status)) {
        const skipReason = `match_${match.status}`;
        trace.telemetry.skips.push(skipReason);
        return {
            ok: true,
            skipped: true,
            reason: skipReason,
            match,
            trace,
        };
    }

    const lease = acquireArenaLease(database, matchId, { leaseToken });
    if (!lease.ok) {
        return { ok: false, error: lease.error, match, trace };
    }

    try {
        const sideIdsBase = Object.keys(match.sides);
        const sideIds = reverseOrder ? [...sideIdsBase].reverse() : sideIdsBase;
        const pinnedRevision = match.revision;
        const pinnedDoc = normalizeDungeonMapDocument(structuredClone(match.document), match.document.site);
        const nextClockMinutes = match.clockMinutes + match.intervalMinutes;
        const nextClockLabel = formatArenaClock(nextClockMinutes);

        // --- Phase 1: Prepare separate commander briefings ---
        const buildCommanderViewFor = (sid) => projectCommanderView({
            document: pinnedDoc,
            controllers: match.controllers,
            sideId: sid,
            sideName: match.sides[sid].name,
            briefing: match.sides[sid].briefing,
            datedEnemySightings: match.sightings[sid] || [],
            priorOrders: match.priorOrders[sid] || [],
            reports: match.reports[sid] || [],
        });

        // --- Phase 2: Open discussion (reusing forum-rounds.js) ---
        const discStart = nowMs();
        let cycleReceipt = getReceipt(database, matchId, round, 'discussion_cycle', 'main');
        let cycleId = cycleReceipt?.payload?.cycleId || null;
        if (!cycleId) {
            const prepared = prepareDiscussionCycle(database, {
                worldId: match.worldId,
                worldMinutes: match.clockMinutes,
                worldTimeLabel: match.clockLabel,
                worldRevision: pinnedRevision,
                knowledgeBoundary: true,
                siteIds: sideIdsBase,
            });
            cycleId = prepared.cycleId;
            upsertReceipt(database, {
                matchId,
                round,
                phase: 'discussion_cycle',
                itemKey: 'main',
                status: 'completed',
                payload: { cycleId },
            });
        }

        const runOneForumRound = async (forumRoundNumber, phaseName, extraNote = '') => {
            let roundRow = readRound(database, match.worldId, cycleId, forumRoundNumber);
            if (!roundRow) {
                startNextRound(database, { worldId: match.worldId, cycleId, round: forumRoundNumber });
                roundRow = readRound(database, match.worldId, cycleId, forumRoundNumber);
            }
            if (roundRow.status === 'closed') {
                trace.telemetry.skips.push(`${phaseName}_r${forumRoundNumber}_closed`);
                return;
            }

            const existingReceipts = new Map(
                readRoundReceipts(database, match.worldId, cycleId, forumRoundNumber).map(r => [r.site_id, r]),
            );
            const contributions = [];
            const cutoff = roundRow.cutoff;

            for (const sid of sideIds) {
                if (existingReceipts.has(sid)) {
                    trace.telemetry.skips.push(`${phaseName}_r${forumRoundNumber}_${sid}`);
                    continue;
                }
                const view = buildCommanderViewFor(sid);
                const briefingText = [
                    view.briefing,
                    `Surviving forces: ${view.ownForces.map(f => `${f.name} x${f.count ?? 1} at ${f.location}`).join('; ') || 'none'}.`,
                    view.datedEnemySightings.length
                        ? `Last sightings: ${view.datedEnemySightings.map(s => `[${s.observedAt}] ${s.area}: ${s.description}`).join(' | ')}`
                        : 'No confirmed enemy sightings.',
                    extraNote,
                ].filter(Boolean).join('\n');

                const context = buildDiscussionContext(database, {
                    worldId: match.worldId,
                    cycleId,
                    cutoff,
                    siteId: sid,
                    siteName: match.sides[sid].name,
                    siteBriefing: briefingText,
                });

                const systemPrompt = buildForumRoundSystemPrompt({
                    siteName: match.sides[sid].name,
                    knowledgeBoundary: true,
                    persona: personas?.[sid] || null,
                });
                const userMessage = buildForumRoundUserMessage({
                    siteBriefing: context.siteBriefing,
                    ownPosts: context.ownPosts,
                    replies: context.replies,
                    widerDiscussion: context.widerDiscussion,
                    inbox: context.inbox,
                });

                const request = {
                    purpose: 'arena-forum-round',
                    meta: { matchId, round, forumRound: forumRoundNumber, sideId: sid, phase: phaseName },
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: userMessage },
                    ],
                    profile,
                    signal,
                    privateOutput: true,
                };
                trace.requests[phaseName === 'reaction' ? 'reaction' : 'discussion'].push({
                    forumRound: forumRoundNumber,
                    sideId: sid,
                    messages: request.messages,
                });
                trace.telemetry.providerCalls++;

                try {
                    const turn = await collectTurn(provider, request);
                    const parsed = parseJsonObject(turn.text);
                    if (!parsed) {
                        recordRoundReceipt(database, {
                            worldId: match.worldId, cycleId, round: forumRoundNumber, siteId: sid,
                            outcome: 'failed', error: 'Invalid JSON',
                        });
                        trace.telemetry.failures.push({ phase: phaseName, forumRound: forumRoundNumber, sideId: sid, error: 'Invalid JSON' });
                        continue;
                    }
                    const contribution = forumContribution(parsed.forum, { refs: context.refs });
                    contributions.push({
                        siteId: sid,
                        speaker: match.sides[sid].name,
                        outcome: contribution.outcome,
                        text: contribution.text,
                        parent: contribution.parent,
                        thread: contribution.thread,
                        threadSiteId: contribution.threadSiteId,
                        error: contribution.error,
                    });
                } catch (error) {
                    const msg = String(error?.message || error).slice(0, 200);
                    recordRoundReceipt(database, {
                        worldId: match.worldId, cycleId, round: forumRoundNumber, siteId: sid,
                        outcome: 'failed', error: msg,
                    });
                    trace.telemetry.failures.push({ phase: phaseName, forumRound: forumRoundNumber, sideId: sid, error: msg });
                }
            }

            if (contributions.length) {
                publishDiscussionRound(database, {
                    worldId: match.worldId,
                    cycleId,
                    round: forumRoundNumber,
                    contributions,
                    sourceJob: `${matchId}:r${round}`,
                    now: nowMs(),
                });
            }
            closeDiscussionRound(database, { worldId: match.worldId, cycleId, round: forumRoundNumber });
        };

        for (let dRound = 1; dRound <= discussionRounds; dRound++) {
            await runOneForumRound(dRound, 'discussion');
        }
        trace.telemetry.phaseMs.discussion = nowMs() - discStart;

        const closedBoard = readDiscussionForEvolution(database, match.worldId, Number.MAX_SAFE_INTEGER);
        const publicDiscussionForOrders = closedBoard.map(p => ({
            ref: `p${p.sequence}`,
            speaker: p.speaker,
            timeLabel: p.timeLabel,
            text: p.text,
            siteId: p.siteId,
            sequence: p.sequence,
        }));
        trace.publicThread = closedBoard;

        // --- Phase 3: Seal private orders independently ---
        const orderStart = nowMs();
        const ordersBySide = {};
        for (const sid of sideIds) {
            const existingOrder = getReceipt(database, matchId, round, 'order', sid);
            if (existingOrder?.status === 'completed') {
                ordersBySide[sid] = existingOrder.payload.text;
                trace.telemetry.skips.push(`order_${sid}`);
                continue;
            }
            const view = buildCommanderViewFor(sid);
            const userMessage = buildCommanderOrderUserMessage({
                sideName: view.sideName,
                round,
                clockLabel: match.clockLabel,
                intervalMinutes: match.intervalMinutes,
                briefing: view.briefing,
                ownForces: view.ownForces,
                terrain: view.terrain,
                visibleDefenses: view.visibleDefenses,
                datedEnemySightings: view.datedEnemySightings,
                priorOrders: view.priorOrders,
                reports: view.reports,
                publicDiscussion: publicDiscussionForOrders,
            });
            const persona = personas?.[sid] || null;
            const orderSystemPrompt = persona
                ? `You are ${persona}\nStay fully in character in your tone, speech, and attitude while issuing real, actionable orders for your side.\n\n${ARENA_COMMANDER_SYSTEM_PROMPT}`
                : ARENA_COMMANDER_SYSTEM_PROMPT;
            const request = {
                purpose: 'arena-commander-order',
                meta: { matchId, round, sideId: sid },
                messages: [
                    { role: 'system', content: orderSystemPrompt },
                    { role: 'user', content: userMessage },
                ],
                profile,
                signal,
                privateOutput: true,
            };
            trace.requests.orders.push({ sideId: sid, messages: request.messages });
            trace.telemetry.inputChars.orders[sid] = request.messages.reduce((sum, m) => sum + String(m.content || '').length, 0);

            let lastErr = null;
            for (let attempt = 0; attempt <= maxRetries; attempt++) {
                trace.telemetry.providerCalls++;
                trace.telemetry.attempts[`order:${sid}`] = (trace.telemetry.attempts[`order:${sid}`] || 0) + 1;
                try {
                    const turn = await collectTurn(provider, request);
                    if (isTruncatedFinish(turn.finishReason)) {
                        trace.telemetry.truncations.push({ phase: 'order', sideId: sid, attempt, finishReason: turn.finishReason, chars: String(turn.text || '').length });
                        throw new Error(`Order truncated by finishReason=${turn.finishReason}.`);
                    }
                    const text = String(turn.text || '').trim();
                    if (!text) throw new Error('Empty order text.');
                    upsertReceipt(database, {
                        matchId,
                        round,
                        phase: 'order',
                        itemKey: sid,
                        status: 'completed',
                        payload: { text, finishReason: turn.finishReason || 'stop', sealedAt: nowMs(), pinnedRevision },
                    });
                    ordersBySide[sid] = text;
                    lastErr = null;
                    break;
                } catch (error) {
                    lastErr = String(error?.message || error).slice(0, 200);
                }
            }
            if (lastErr) {
                upsertReceipt(database, {
                    matchId,
                    round,
                    phase: 'order',
                    itemKey: sid,
                    status: 'failed',
                    error: lastErr,
                });
                trace.telemetry.failures.push({ phase: 'order', sideId: sid, error: lastErr });
                withTransaction(database, () => {
                    database.prepare('UPDATE multihog_arena_matches SET status = \'paused\', updated_at = ? WHERE id = ? AND revision = ?')
                        .run(nowMs(), matchId, pinnedRevision);
                });
                return { ok: false, status: 'paused', error: `Missing order for ${sid}: ${lastErr}`, match: loadArenaMatch(database, matchId), trace };
            }
        }
        trace.telemetry.phaseMs.orders = nowMs() - orderStart;

        // Observer now sees both orders because BOTH are durably sealed.
        trace.sealedOrders = Object.fromEntries(sideIdsBase.map(sid => [sid, ordersBySide[sid]]));

        // --- Phase 4: Blind referee adjudication with ResolveClash tool ---
        const refStart = nowMs();
        const allowlist = buildNeutralRefereeAllowlist({
            document: pinnedDoc,
            controllers: match.controllers,
            sideIds: sideIdsBase,
            ordersBySide,
            round,
            clockLabel: match.clockLabel,
            nextClockLabel,
            intervalMinutes: match.intervalMinutes,
            history: match.history,
            swapLabels,
            swapOrder: swapRefereeOrder,
        });
        if (transitContext?.routes?.length) {
            allowlist.battlefield.outboundRoutes = transitContext.routes.map(r => ({
                route_id: r.id,
                name: r.name || r.id,
                from_area: r.fromAreaId || null,
                to_site: r.to,
                distance_km: r.distance ?? null,
            }));
        }

        const refereeUserMsg = buildRefereeUserMessage({
            round: allowlist.round,
            clockLabel: allowlist.clockLabel,
            nextClockLabel: allowlist.nextClockLabel,
            intervalMinutes: allowlist.intervalMinutes,
            battlefield: allowlist.battlefield,
            history: allowlist.history,
            orderEntries: allowlist.orderEntries,
            observableBySide: allowlist.observableBySide,
        });

        // Load any previously sealed clash receipts for anti-reroll resume.
        const clashCache = new Map();
        const storedClashRows = database.prepare(`
            SELECT item_key, payload_json FROM multihog_arena_round_receipts
            WHERE match_id = ? AND round = ? AND phase = 'clash' AND status = 'completed'
        `).all(matchId, round);
        for (const row of storedClashRows) {
            clashCache.set(row.item_key, JSON.parse(row.payload_json));
        }

        let refereeMessages = [
            { role: 'system', content: ARENA_REFEREE_SYSTEM_PROMPT },
            { role: 'user', content: refereeUserMsg },
        ];
        // Fresh request record — strictly NO forum text, NO hidden victory briefs, NO prior conversations.
        trace.requests.referee.push({
            messages: structuredClone(refereeMessages),
            tools: [RESOLVE_CLASH_TOOL],
        });
        trace.telemetry.inputChars.referee = refereeMessages.reduce((sum, m) => sum + String(m.content || '').length, 0);

        let finalParsed = null;
        let finalValidatedDoc = null;
        let finalDepartures = [];
        let lastRefError = null;
        let clashReceipts = [...clashCache.values()];

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            trace.telemetry.attempts.referee = (trace.telemetry.attempts.referee || 0) + 1;
            let messages = structuredClone(refereeMessages);
            let turnText = '';

            try {
                // Tool loop allowing up to MAX_CLASH_TOOL_ROUNDS of ResolveClash calls.
                for (let toolRound = 0; toolRound <= MAX_CLASH_TOOL_ROUNDS; toolRound++) {
                    trace.telemetry.providerCalls++;
                    const turn = await collectTurn(provider, {
                        purpose: 'arena-referee',
                        meta: { matchId, round, attempt, toolRound },
                        messages,
                        tools: toolRound < MAX_CLASH_TOOL_ROUNDS ? [RESOLVE_CLASH_TOOL] : undefined,
                        profile,
                        signal,
                        privateOutput: true,
                    });
                    turnText = turn.text;
                    if (isTruncatedFinish(turn.finishReason)) {
                        trace.telemetry.truncations.push({ phase: 'referee', attempt, toolRound, finishReason: turn.finishReason, chars: String(turn.text || '').length });
                        throw new Error(`Referee response truncated by finishReason=${turn.finishReason}.`);
                    }

                    if (!turn.toolCalls.length) break;
                    if (toolRound >= MAX_CLASH_TOOL_ROUNDS) break;

                    const toolResults = [];
                    for (const call of turn.toolCalls) {
                        if (call.name !== RESOLVE_CLASH_TOOL_NAME) {
                            toolResults.push({
                                call,
                                content: JSON.stringify({ error: `Unsupported tool "${call.name}". Use "${RESOLVE_CLASH_TOOL_NAME}" or emit final JSON.` }),
                            });
                            continue;
                        }
                        let parsedArgs;
                        try {
                            parsedArgs = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments;
                        } catch {
                            toolResults.push({ call, content: JSON.stringify({ error: 'Invalid JSON tool arguments.' }) });
                            continue;
                        }
                        const spatialCheck = checkClashSpatialEligibility(parsedArgs, pinnedDoc);
                        if (!spatialCheck.ok) {
                            toolResults.push({
                                call,
                                content: JSON.stringify({ ok: false, error: spatialCheck.errors.join(' ') }),
                            });
                            continue;
                        }
                        const resolved = executeResolveClashBatch(parsedArgs, pinnedDoc, {
                            rollDie: rollClashDie,
                            cache: clashCache,
                            day: Math.floor(match.clockMinutes / 1440) + 1,
                            clashPrefix: `arena-r${round}`,
                            nextClashIndex: clashCache.size + 1,
                        });
                        if (resolved.newReceipts?.length) {
                            for (const [pairKey, receipt] of clashCache.entries()) {
                                if (!getReceipt(database, matchId, round, 'clash', pairKey)) {
                                    upsertReceipt(database, {
                                        matchId,
                                        round,
                                        phase: 'clash',
                                        itemKey: pairKey,
                                        status: 'completed',
                                        payload: receipt,
                                    });
                                }
                            }
                            clashReceipts = [...clashCache.values()];
                        }
                        toolResults.push({ call, content: JSON.stringify({ ...resolved, openPaths: spatialCheck.paths }) });
                    }
                    messages = appendToolExchange(messages, turn.text, turn.toolCalls, toolResults);
                }

                const parsed = parseJsonObject(turnText);
                if (!parsed) {
                    throw new Error('Referee did not return valid JSON.');
                }

                const effectiveTransitContext = transitContext
                    ? {
                        ...transitContext,
                        activeJourneyEntityIds: [
                            ...(Array.isArray(transitContext.activeJourneyEntityIds) ? transitContext.activeJourneyEntityIds : []),
                            ...match.departures.flatMap(d => [d.entityId, ...(d.cargo || []).map(c => c?.entity_id)]).filter(Boolean),
                        ],
                    }
                    : null;
                const validation = validateRefereeOperations({
                    document: pinnedDoc,
                    operations: parsed.operations ?? [],
                    controllers: match.controllers,
                    operationId: `${matchId}:r${round}:a${attempt}`,
                    currentTime: nextClockLabel,
                    transitContext: effectiveTransitContext,
                    priorDepartures: match.departures,
                });
                if (!validation.ok) {
                    lastRefError = validation.errors.join(' | ');
                    trace.telemetry.corrections.push({ attempt, errors: validation.errors });
                    if (attempt < maxRetries) {
                        const correction = buildRefereeCorrectionPrompt({
                            errors: validation.errors,
                            clashReceiptsText: formatClashReceiptsForCorrection(clashReceipts),
                        });
                        refereeMessages = [
                            ...messages,
                            { role: 'assistant', content: turnText },
                            { role: 'user', content: correction },
                        ];
                        continue;
                    }
                    throw new Error(lastRefError);
                }

                // Enforce binding ResolveClash casualties across both map assets AND departed carriers.
                let nextDoc = validation.document;
                let nextDepartures = validation.departures;
                if (clashReceipts.length) {
                    const reconciled = reconcileClashCasualties(nextDoc, nextDepartures, clashReceipts, { currentTime: nextClockLabel });
                    nextDoc = reconciled.document;
                    nextDepartures = reconciled.departures;
                }

                finalParsed = parsed;
                finalValidatedDoc = nextDoc;
                finalDepartures = nextDepartures;
                lastRefError = null;
                break;
            } catch (error) {
                lastRefError = String(error?.message || error).slice(0, 400);
                if (attempt < maxRetries) {
                    trace.telemetry.corrections.push({ attempt, errors: [lastRefError] });
                    refereeMessages = [
                        ...refereeMessages,
                        { role: 'assistant', content: turnText || '' },
                        { role: 'user', content: buildRefereeCorrectionPrompt({ errors: [lastRefError], clashReceiptsText: formatClashReceiptsForCorrection(clashReceipts) }) },
                    ];
                }
            }
        }
        trace.telemetry.phaseMs.referee = nowMs() - refStart;

        if (!finalParsed || !finalValidatedDoc) {
            upsertReceipt(database, {
                matchId,
                round,
                phase: 'referee',
                itemKey: 'main',
                status: 'failed',
                error: lastRefError || 'Referee adjudication failed.',
            });
            trace.telemetry.failures.push({ phase: 'referee', error: lastRefError });
            withTransaction(database, () => {
                database.prepare('UPDATE multihog_arena_matches SET status = \'paused\', updated_at = ? WHERE id = ? AND revision = ?')
                    .run(nowMs(), matchId, pinnedRevision);
            });
            return { ok: false, status: 'paused', error: `Referee failed: ${lastRefError}`, match: loadArenaMatch(database, matchId), trace };
        }

        // --- Phase 5: Filter observations per side & commit atomically ---
        const filteredObsBySide = {};
        for (const neutralKey of ['side_a', 'side_b']) {
            const sid = allowlist.neutralToSide[neutralKey];
            const ownCommitted = (finalValidatedDoc.assets || [])
                .filter(a => match.controllers[a.id] === sid && ['CREATURE', 'GROUP'].includes(a.kind))
                .map(a => ({ id: a.id, location: a.location, state: a.state, count: a.count ?? null }));
            filteredObsBySide[sid] = {
                ...filterObservationForSide(
                    finalParsed.observations?.[neutralKey],
                    { clockLabel: nextClockLabel },
                ),
                ownCommittedForces: ownCommitted,
            };
        }

        const committedDiff = diffDocuments(pinnedDoc, finalValidatedDoc);
        const rawStatus = String(finalParsed.status || 'ongoing').toLowerCase();
        const nextStatus = rawStatus === 'resolved'
            ? 'resolved'
            : rawStatus === 'dormant'
                ? 'dormant'
                : (round >= match.maxRounds ? 'horizon' : 'ready');
        const resolutionReason = ['resolved', 'dormant'].includes(nextStatus)
            ? String(finalParsed.resolutionReason || (nextStatus === 'dormant' ? 'No active confrontation warranted.' : 'Encounter resolved.')).slice(0, 300)
            : (nextStatus === 'horizon' ? `Reached ${match.maxRounds}-round horizon.` : null);

        const nextHistory = [
            ...match.history,
            {
                round,
                clockLabel: nextClockLabel,
                summary: committedDiff.length
                    ? `${committedDiff.length} asset change(s) committed.`
                    : 'No positional or casualty changes committed.',
            },
        ];

        const nextSightings = structuredClone(match.sightings);
        const nextReports = structuredClone(match.reports);
        const nextPriorOrders = structuredClone(match.priorOrders);
        for (const sid of sideIdsBase) {
            const obs = filteredObsBySide[sid];
            if (obs.enemySightings.length) {
                nextSightings[sid] = obs.enemySightings;
            }
            nextReports[sid] = [...(nextReports[sid] || []), { round, clockLabel: nextClockLabel, ...obs }];
            nextPriorOrders[sid] = [...(nextPriorOrders[sid] || []), { round, clockLabel: match.clockLabel, text: ordersBySide[sid] }];
        }

        const rulings = {
            operations: finalParsed.operations ?? [],
            clashReceipts,
            departures: finalDepartures,
            observationsBySide: filteredObsBySide,
            status: nextStatus,
            resolutionReason,
        };

        const commitResult = withTransaction(database, () => {
            const current = database.prepare('SELECT revision, lease_token FROM multihog_arena_matches WHERE id = ?').get(matchId);
            if (!current || current.revision !== pinnedRevision) {
                return { ok: false, error: 'REVISION_CONFLICT' };
            }
            if (current.lease_token !== leaseToken) {
                return { ok: false, error: 'LEASE_LOST' };
            }
            const nextRevision = pinnedRevision + 1;
            const nextDeparturesAll = [
                ...match.departures,
                ...finalDepartures.map(d => ({ ...d, round })),
            ];
            database.prepare(`
                UPDATE multihog_arena_matches SET
                    revision = ?,
                    status = ?,
                    clock_minutes = ?,
                    clock_label = ?,
                    current_round = ?,
                    document_json = ?,
                    sightings_json = ?,
                    reports_json = ?,
                    prior_orders_json = ?,
                    history_json = ?,
                    departures_json = ?,
                    resolution_reason = ?,
                    updated_at = ?
                WHERE id = ? AND revision = ? AND lease_token = ?
            `).run(
                nextRevision,
                nextStatus,
                nextClockMinutes,
                nextClockLabel,
                round,
                JSON.stringify(finalValidatedDoc),
                JSON.stringify(nextSightings),
                JSON.stringify(nextReports),
                JSON.stringify(nextPriorOrders),
                JSON.stringify(nextHistory),
                JSON.stringify(nextDeparturesAll),
                resolutionReason,
                nowMs(),
                matchId,
                pinnedRevision,
                leaseToken,
            );
            upsertReceipt(database, {
                matchId,
                round,
                phase: 'referee',
                itemKey: 'main',
                status: 'completed',
                payload: rulings,
            });
            upsertReceipt(database, {
                matchId,
                round,
                phase: 'commit',
                itemKey: 'round',
                status: 'completed',
                payload: {
                    nextRevision,
                    sealedOrders: trace.sealedOrders,
                    rulings,
                    committedDiff,
                    nextBriefings: {}, // Filled after commit view below
                },
            });
            return { ok: true, nextRevision };
        });

        if (!commitResult.ok) {
            return { ok: false, error: commitResult.error, match: loadArenaMatch(database, matchId), trace };
        }

        // --- Phase 6: Build next briefings & run optional reaction round ---
        const updatedMatch = loadArenaMatch(database, matchId);
        const nextBriefings = Object.fromEntries(sideIdsBase.map(sid => [
            sid,
            projectCommanderView({
                document: updatedMatch.document,
                controllers: updatedMatch.controllers,
                sideId: sid,
                sideName: updatedMatch.sides[sid].name,
                briefing: updatedMatch.sides[sid].briefing,
                datedEnemySightings: updatedMatch.sightings[sid] || [],
                priorOrders: updatedMatch.priorOrders[sid] || [],
                reports: updatedMatch.reports[sid] || [],
            }),
        ]));

        trace.rulings = rulings;
        trace.committedDiff = committedDiff;
        trace.nextBriefings = nextBriefings;

        if (includeReactionRound) {
            const reactionStart = nowMs();
            const reactionRoundNum = discussionRounds + 1;
            await runOneForumRound(
                reactionRoundNum,
                'reaction',
                `Round ${round} has concluded (${nextClockLabel}). You may post one optional public reaction or remain silent.`,
            );
            trace.telemetry.phaseMs.reaction = nowMs() - reactionStart;
            trace.publicThread = readForumPosts(database, match.worldId, 0);
        }

        // Update commit receipt with nextBriefings so replays return full observer trace.
        upsertReceipt(database, {
            matchId,
            round,
            phase: 'commit',
            itemKey: 'round',
            status: 'completed',
            payload: {
                nextRevision: commitResult.nextRevision,
                sealedOrders: trace.sealedOrders,
                rulings,
                committedDiff,
                nextBriefings,
            },
        });

        trace.telemetry.phaseMs.total = nowMs() - startMs;
        return {
            ok: true,
            alreadyCommitted: false,
            match: updatedMatch,
            trace,
        };
    } finally {
        releaseArenaLease(database, matchId, leaseToken);
    }
}
