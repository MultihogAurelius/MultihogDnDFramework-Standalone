import crypto from 'node:crypto';
import { MultihogRevisionConflictError, MultihogStateError } from './errors.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { resolveCampaignPlayer } from '../../public/scripts/extensions/multihog/src/state/player-identity.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';
import { buildSpectatorPilotPayload } from './spectator-context.js';
import {
    classifySpectatorStop,
    detectPilotDefeat,
    detectPilotLoop,
    normalizeSpectatorPreset,
    sanitizePilotAction,
    SPECTATOR_PRESETS,
    pilotPreview,
} from '../../public/scripts/multihog/spectator-pilot.js';

const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const MAX_OBJECTIVE_BYTES = 4000;
const MAX_ORDERS_BYTES = 8000;
const MAX_HISTORY_ITEMS = 20;
const MAX_DELAY_MS = 30_000;
const MAX_TURN_LIMIT = 500;
const TERMINAL_GEN_STATUSES = new Set(['finalized', 'failed', 'aborted', 'barrier_failed']);
const TERMINAL_UTILITY_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

function parseJson(value, fallback) {
    if (value == null) return fallback;
    try { return JSON.parse(value); } catch { return fallback; }
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function runInTx(database, fn) {
    const ownsTx = !database.isTransaction;
    if (ownsTx) database.exec('BEGIN IMMEDIATE');
    try {
        const result = fn();
        if (ownsTx) database.exec('COMMIT');
        return result;
    } catch (error) {
        if (ownsTx && database.isTransaction) database.exec('ROLLBACK');
        throw error;
    }
}

function assertChatExists(database, chatId) {
    const id = String(chatId || '').trim();
    if (!id) throw new MultihogStateError('chatId is required.', 'CHAT_ID_REQUIRED', 400);
    const chat = database.prepare('SELECT id, revision FROM chats WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!chat) throw new MultihogStateError('Chat not found.', 'CHAT_NOT_FOUND', 404);
    return { id, revision: Number(chat.revision) };
}

function validateControllerId(controllerId) {
    const clean = String(controllerId || '').trim();
    if (!clean || clean.length > 128) {
        throw new MultihogStateError('A valid controllerId is required.', 'INVALID_SPECTATOR_CONTROLLER', 400);
    }
    return clean;
}

function readRow(database, chatId) {
    return database.prepare('SELECT * FROM multihog_spectator_sessions WHERE chat_id = ?').get(chatId) || null;
}

function ensureRow(database, chatId, now = Date.now()) {
    const existing = readRow(database, chatId);
    if (existing) return existing;
    database.prepare(`INSERT INTO multihog_spectator_sessions(
        chat_id, revision, status, pending_stop_target, preset, objective, orders,
        orders_revision, turn_limit, turns_completed, delay_ms, controller_id,
        authority_epoch, active_pilot_run_id, active_generation_run_id,
        pending_submission_json, last_action_message_id, last_action_text,
        stop_reason_json, action_history_json, location_history_json, updated_at
    ) VALUES (?, 1, 'inactive', NULL, 'roleplay', '', '', 1, NULL, 0, 1500, NULL, 1, NULL, NULL, NULL, NULL, '', NULL, '[]', '[]', ?)`)
        .run(chatId, now);
    return readRow(database, chatId);
}

function readUtilityStatus(database, runId) {
    if (!runId) return null;
    const row = database.prepare('SELECT id, status, output_json, error_json, input_revisions_json FROM multihog_utility_runs WHERE id = ?').get(runId);
    if (!row) return null;
    return {
        id: row.id,
        status: row.status,
        output: parseJson(row.output_json, null),
        error: parseJson(row.error_json, null),
        inputRevisions: parseJson(row.input_revisions_json, null),
    };
}

/** Rebuild the exact player-visible fingerprint captured when Pilot was queued. */
function capturePilotContext(database, repository, chatId, session, controllerId, authorityEpoch, excludeMessageId = null) {
    const global = repository.getComponent('global', 'current', MULTIHOG_COMPONENTS.GLOBAL_CONFIG);
    const campaign = repository.getComponent('campaign', chatId, MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG);
    const tracker = repository.getComponent('campaign', chatId, MULTIHOG_COMPONENTS.TRACKER);
    const inputRevisions = {};
    buildSpectatorPilotPayload({
        kind: 'spectator-pilot',
        controllerId,
        authorityEpoch: Number(authorityEpoch),
        ordersRevision: Number(session.orders_revision),
        preset: session.preset,
        objective: session.objective || '',
        orders: session.orders || '',
    }, { ...global.value, ...campaign.value }, null, {
        database,
        scope: 'campaign',
        chatId,
        components: {
            [MULTIHOG_COMPONENTS.GLOBAL_CONFIG]: global,
            [MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG]: campaign,
            [MULTIHOG_COMPONENTS.TRACKER]: tracker,
        },
        inputRevisions,
        excludeMessageId,
    });
    return {
        globalConfig: Number(global.revision),
        campaignConfig: Number(campaign.revision),
        tracker: Number(tracker.revision),
        spectatorContextChecksum: inputRevisions.spectatorContextChecksum,
    };
}

function pilotContextMismatch(pilotRun, current) {
    const expected = pilotRun.inputRevisions || {};
    const fields = ['globalConfig', 'campaignConfig', 'tracker', 'spectatorContextChecksum']
        .filter(key => expected[key] !== current[key]);
    return fields;
}

function readGenerationSummary(repository, runId) {
    if (!runId) return null;
    try {
        const run = repository.getGenerationRun(runId);
        const mutation = run.mutationId ? null : repository.database?.prepare?.('SELECT mutation_id FROM multihog_generation_runs WHERE id = ?')?.get(runId);
        return {
            id: run.id,
            status: run.status,
            mutationId: run.mutationId || mutation?.mutation_id || null,
            userMessageId: run.userMessageId || null,
            assistantMessageId: run.assistantMessageId || null,
            selectedVariantId: run.selectedVariantId || null,
            error: run.error || null,
        };
    } catch {
        return null;
    }
}

function staleDecision(reason, details = {}) {
    return new MultihogStateError(
        'This pilot decision is stale and was discarded because control, orders, or the chat changed.',
        'SPECTATOR_STALE_DECISION',
        409,
        { reason, ...details },
    );
}

function discardPilotSubmission(database, chatId, pilotRunId, now = Date.now()) {
    const current = readRow(database, chatId);
    const pending = parseJson(current?.pending_submission_json, null);
    if (!current || (current.active_pilot_run_id !== pilotRunId && pending?.pilotRunId !== pilotRunId)) return false;
    database.prepare(`UPDATE multihog_spectator_sessions SET
        revision = revision + 1,
        active_pilot_run_id = NULL,
        pending_submission_json = NULL,
        updated_at = ?
        WHERE chat_id = ? AND (active_pilot_run_id = ? OR json_extract(pending_submission_json, '$.pilotRunId') = ?)`)
        .run(now, chatId, pilotRunId, pilotRunId);
    return true;
}

/**
 * Attach a queued Narrator run to its Pilot decision. In strict mode this runs
 * inside ChatStateRepository.queueGeneration's transaction and throws to roll
 * back both writes when authority changed. Non-strict mode is the compatibility
 * path for older repositories and never overwrites a newer session state.
 */
function attachSpectatorGeneration({
    database,
    chatId,
    controllerId,
    authorityEpoch,
    pilotRunId,
    pending,
    actionText,
    nextActionHistory,
    generation,
    now,
    strict = true,
}) {
    const current = readRow(database, chatId);
    if (!current) throw staleDecision('authority');
    if (current.active_generation_run_id === generation.runId) {
        const currentPending = parseJson(current.pending_submission_json, null);
        if (current.active_pilot_run_id === pilotRunId || currentPending?.pilotRunId === pilotRunId) {
            database.prepare(`UPDATE multihog_spectator_sessions SET
                revision = revision + 1, active_pilot_run_id = NULL, pending_submission_json = NULL, updated_at = ?
                WHERE chat_id = ?`).run(now, chatId);
            return readRow(database, chatId);
        }
        return current;
    }

    const currentPending = parseJson(current.pending_submission_json, null);
    const pendingMatches = Boolean(currentPending)
        && currentPending.pilotRunId === pilotRunId
        && currentPending.mutationId === pending.mutationId
        && currentPending.messageId === pending.messageId
        && Number(currentPending.chatRevision) === Number(pending.chatRevision)
        && Number(currentPending.ordersRevision) === Number(pending.ordersRevision)
        && Number(currentPending.authorityEpoch) === Number(pending.authorityEpoch);
    const authorityOk = (current.status === 'running' || current.status === 'stepping')
        && current.controller_id === controllerId
        && Number(current.authority_epoch) === Number(authorityEpoch)
        && Number(current.authority_epoch) === Number(pending.authorityEpoch);
    const ordersOk = pendingMatches && Number(current.orders_revision) === Number(pending.ordersRevision);
    const revisionOk = pendingMatches && Number(generation.revision) === Number(pending.chatRevision) + 1;
    const pilotOk = pendingMatches && current.active_pilot_run_id === pilotRunId && !current.active_generation_run_id;
    if (!authorityOk || !ordersOk || !revisionOk || !pilotOk) {
        if (!strict) return current;
        const reason = !authorityOk ? 'authority' : (!ordersOk ? 'orders' : 'chat-revision');
        throw staleDecision(reason);
    }

    const result = database.prepare(`UPDATE multihog_spectator_sessions SET
        revision = revision + 1,
        active_pilot_run_id = NULL,
        active_generation_run_id = ?,
        pending_submission_json = NULL,
        last_action_message_id = ?,
        last_action_text = ?,
        action_history_json = ?,
        turns_completed = turns_completed + 1,
        updated_at = ?
        WHERE chat_id = ? AND active_pilot_run_id = ? AND active_generation_run_id IS NULL
            AND pending_submission_json = ?`)
        .run(generation.runId, generation.userMessageId, actionText, JSON.stringify(nextActionHistory), now,
            chatId, pilotRunId, current.pending_submission_json);
    if (result.changes !== 1) {
        if (!strict) return readRow(database, chatId);
        throw staleDecision('authority');
    }
    return readRow(database, chatId);
}

function appendBounded(list, value, max = MAX_HISTORY_ITEMS) {
    if (!value) return list.slice(-max);
    return [...list, value].slice(-max);
}

function suggestedObjectiveFromTracker(trackerValue) {
    const quests = trackerValue?.quests;
    if (!Array.isArray(quests)) return '';
    const active = quests.find(q => q && typeof q === 'object' && String(q.title || q.name || '').trim()
        && !/completed|failed|done|abandoned/i.test(String(q.status || '')))
        || quests.find(q => q && typeof q === 'object' && String(q.title || q.name || '').trim());
    if (!active) return '';
    const title = String(active.title || active.name || '').trim();
    const detail = String(active.objective || active.summary || active.description || '').trim();
    return detail ? `${title}: ${detail}`.slice(0, 400) : title.slice(0, 400);
}

function computePhase(row, pilotRun, generationRun) {
    if (!row || row.status === 'inactive') return 'manual';
    if (row.status === 'stopping') return 'finishing-turn';
    if (row.status === 'paused') return 'paused';
    if (row.status === 'stopped') return 'stopped';
    if (pilotRun && !TERMINAL_UTILITY_STATUSES.has(pilotRun.status)) return 'pilot-deciding';
    if (generationRun && !TERMINAL_GEN_STATUSES.has(generationRun.status)) {
        return generationRun.selectedVariantId ? 'world-updating' : 'narrator-responding';
    }
    return 'waiting-next-turn';
}

function serializeSession(row, { database, repository, controllerId = null, chatId }) {
    const effective = row || {
        chat_id: chatId,
        revision: 0,
        status: 'inactive',
        pending_stop_target: null,
        preset: 'roleplay',
        objective: '',
        orders: '',
        orders_revision: 1,
        turn_limit: null,
        turns_completed: 0,
        delay_ms: 1500,
        controller_id: null,
        authority_epoch: 1,
        active_pilot_run_id: null,
        active_generation_run_id: null,
        pending_submission_json: null,
        last_action_message_id: null,
        last_action_text: '',
        stop_reason_json: null,
        updated_at: 0,
    };
    const pilotRun = readUtilityStatus(database, effective.active_pilot_run_id);
    const generationRun = readGenerationSummary(repository, effective.active_generation_run_id);
    const ownsControl = Boolean(controllerId && effective.controller_id && effective.controller_id === controllerId);
    const controlledByOther = Boolean(
        controllerId
        && effective.controller_id
        && effective.controller_id !== controllerId
        && (effective.status === 'running' || effective.status === 'stepping'),
    );
    const pending = parseJson(effective.pending_submission_json, null);
    const livePilotStream = pilotRun?.status === 'running'
        ? repository.readSpectatorPilotStream?.(effective.active_pilot_run_id) || null
        : null;
    const { text: pilotStreamText, thought: pilotStreamThought } = pilotRun?.status === 'succeeded'
        ? { text: pilotRun.output?.action || '', thought: pilotRun.output?.thought || '' }
        : pilotPreview(livePilotStream?.content);
    const pilotStreamReasoning = Boolean(livePilotStream?.reasoning && !pilotStreamText);

    return {
        chatId: effective.chat_id,
        revision: Number(effective.revision),
        status: effective.status,
        pendingStopTarget: effective.pending_stop_target || null,
        preset: normalizeSpectatorPreset(effective.preset),
        objective: effective.objective || '',
        orders: effective.orders || '',
        ordersRevision: Number(effective.orders_revision),
        turnLimit: effective.turn_limit == null ? null : Number(effective.turn_limit),
        turnsCompleted: Number(effective.turns_completed),
        delayMs: Number(effective.delay_ms),
        controllerId: effective.controller_id || null,
        ownsControl,
        controlledByOther,
        authorityEpoch: Number(effective.authority_epoch),
        activePilotRunId: effective.active_pilot_run_id || null,
        activeGenerationRunId: effective.active_generation_run_id || null,
        pilotStatus: pilotRun?.status || null,
        pilotError: pilotRun?.error || null,
        pilotStreamText,
        pilotStreamThought,
        pilotStreamReasoning,
        generationStatus: generationRun?.status || null,
        pendingSubmission: pending ? {
            pilotRunId: pending.pilotRunId,
            ordersRevision: Number(pending.ordersRevision),
            chatRevision: Number(pending.chatRevision),
        } : null,
        phase: computePhase(effective, pilotRun, generationRun),
        lastActionMessageId: effective.last_action_message_id || null,
        lastActionText: effective.last_action_text || '',
        stopReason: parseJson(effective.stop_reason_json, null),
        updatedAt: Number(effective.updated_at || 0),
    };
}

function recoverOrphanedPilot(database, repository, chatId, now) {
    const row = readRow(database, chatId);
    if (!row || row.active_pilot_run_id || row.active_generation_run_id || row.pending_submission_json
        || (row.status !== 'running' && row.status !== 'stepping') || !row.controller_id) return row;
    const candidate = database.prepare(`SELECT id, policy_json, input_revisions_json FROM multihog_utility_runs
        WHERE chat_id = ? AND caller_id = 'spectator-pilot'
        ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(chatId);
    if (!candidate) return row;
    const policy = parseJson(candidate.policy_json, null);
    const input = parseJson(candidate.input_revisions_json, null);
    const chat = database.prepare('SELECT revision FROM chats WHERE id = ? AND deleted_at IS NULL').get(chatId);
    if (!chat || !policy || !input
        || Number(policy.authorityEpoch) !== Number(row.authority_epoch)
        || Number(policy.ordersRevision) !== Number(row.orders_revision)
        || Number(input.chat) !== Number(chat.revision)) return row;
    const context = capturePilotContext(database, repository, chatId, row, row.controller_id, row.authority_epoch);
    if (pilotContextMismatch({ inputRevisions: input }, context).length) return row;
    const pending = {
        pilotRunId: candidate.id,
        controllerId: row.controller_id,
        authorityEpoch: Number(row.authority_epoch),
        ordersRevision: Number(row.orders_revision),
        chatRevision: Number(chat.revision),
        messageId: crypto.randomUUID(),
        mutationId: `spectator-turn:${candidate.id}`,
    };
    database.prepare(`UPDATE multihog_spectator_sessions SET
        revision = revision + 1, active_pilot_run_id = ?, pending_submission_json = ?, updated_at = ?
        WHERE chat_id = ? AND active_pilot_run_id IS NULL AND active_generation_run_id IS NULL
            AND pending_submission_json IS NULL`)
        .run(candidate.id, JSON.stringify(pending), now, chatId);
    return readRow(database, chatId);
}

function recoverOrphanedGeneration(database, chatId, now) {
    const row = readRow(database, chatId);
    const pending = parseJson(row?.pending_submission_json, null);
    if (!row || row.active_generation_run_id || !pending?.pilotRunId || !pending?.mutationId) return row;
    if (row.active_pilot_run_id && row.active_pilot_run_id !== pending.pilotRunId) return row;
    const run = database.prepare(`SELECT id, user_message_id, assistant_message_id, mutation_id, created_at
        FROM multihog_generation_runs WHERE chat_id = ? AND mutation_id = ?`).get(chatId, pending.mutationId);
    if (!run?.user_message_id || run.mutation_id !== `spectator-turn:${pending.pilotRunId}`) return row;
    const latest = database.prepare(`SELECT id FROM multihog_generation_runs
        WHERE chat_id = ? AND mutation_id LIKE 'spectator-turn:%'
        ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(chatId);
    if (latest?.id !== run.id) return row;
    const message = database.prepare('SELECT ordinal, payload_json FROM chat_messages WHERE chat_id = ? AND message_id = ?')
        .get(chatId, run.user_message_id);
    const payload = parseJson(message?.payload_json, null);
    if (!message || payload?.extra?.spectator?.pilotRunId !== pending.pilotRunId) return row;
    if (row.last_action_message_id && row.last_action_message_id !== run.user_message_id) {
        const last = database.prepare('SELECT ordinal FROM chat_messages WHERE chat_id = ? AND message_id = ?')
            .get(chatId, row.last_action_message_id);
        if (last && Number(last.ordinal) > Number(message.ordinal)) return row;
    }
    const alreadyCounted = row.last_action_message_id === run.user_message_id;
    const actionText = String(payload.mes || row.last_action_text || '');
    const history = asArray(parseJson(row.action_history_json, []));
    const nextHistory = alreadyCounted ? history : appendBounded(history, actionText);
    database.prepare(`UPDATE multihog_spectator_sessions SET
        revision = revision + 1,
        active_pilot_run_id = NULL,
        active_generation_run_id = ?,
        pending_submission_json = NULL,
        last_action_message_id = ?,
        last_action_text = ?,
        action_history_json = ?,
        turns_completed = turns_completed + ?,
        updated_at = ?
        WHERE chat_id = ? AND active_generation_run_id IS NULL AND pending_submission_json = ?`)
        .run(run.id, run.user_message_id, actionText, JSON.stringify(nextHistory), alreadyCounted ? 0 : 1,
            now, chatId, row.pending_submission_json);
    return readRow(database, chatId);
}

/**
 * Reconcile any settled pilot or Narrator run attached to this spectator row.
 * Must run inside an active SQLite transaction.
 */
function reconcileRow(database, repository, chatId, now = Date.now()) {
    recoverOrphanedPilot(database, repository, chatId, now);
    const row = recoverOrphanedGeneration(database, chatId, now);
    if (!row) return null;

    let changed = false;
    let status = row.status;
    let pendingStopTarget = row.pending_stop_target;
    let controllerId = row.controller_id;
    let authorityEpoch = Number(row.authority_epoch);
    let activePilotRunId = row.active_pilot_run_id;
    let activeGenerationRunId = row.active_generation_run_id;
    let pendingSubmissionJson = row.pending_submission_json;
    let stopReason = parseJson(row.stop_reason_json, null);
    let locationHistory = asArray(parseJson(row.location_history_json, []));

    if (activePilotRunId) {
        const pilotRun = readUtilityStatus(database, activePilotRunId);
        if (!pilotRun) {
            activePilotRunId = null;
            pendingSubmissionJson = null;
            if (status === 'running' || status === 'stepping') {
                status = 'paused';
                authorityEpoch++;
            }
            changed = true;
        } else if (pilotRun.status === 'failed') {
            activePilotRunId = null;
            pendingSubmissionJson = null;
            if (status === 'running' || status === 'stepping') {
                status = 'stopped';
                authorityEpoch++;
                stopReason = {
                    ...classifySpectatorStop({
                        error: pilotRun.error || { code: 'SPECTATOR_PILOT_FAILED', message: 'The player pilot failed to produce a move.' },
                    }),
                    lastActionMessageId: row.last_action_message_id || null,
                    lastActionText: row.last_action_text || '',
                    recoveryAction: 'resume',
                };
            }
            changed = true;
        } else if (pilotRun.status === 'cancelled') {
            activePilotRunId = null;
            pendingSubmissionJson = null;
            if (status === 'running' || status === 'stepping') {
                status = 'paused';
                authorityEpoch++;
            }
            changed = true;
        }
    }

    if (activeGenerationRunId) {
        const genRun = readGenerationSummary(repository, activeGenerationRunId);
        if (!genRun || TERMINAL_GEN_STATUSES.has(genRun.status)) {
            activeGenerationRunId = null;
            changed = true;

            if (!genRun) {
                if (status === 'stopping') {
                    status = pendingStopTarget || 'paused';
                    if (status === 'inactive') controllerId = null;
                    pendingStopTarget = null;
                } else if (status === 'running' || status === 'stepping') {
                    status = 'paused';
                    authorityEpoch++;
                }
            } else if (genRun.status === 'finalized') {
                const campaignConfig = repository.getComponent('campaign', chatId, MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG).value || {};
                const scopeId = String(campaignConfig.lorebookScopeId || chatId);
                const loc = resolveCommittedLocation(database, { chatId, scopeId });
                const locKey = loc.kind === 'mapped' && loc.siteId
                    ? `${loc.siteId}/${loc.areaId || ''}`
                    : (loc.locationText || '');
                if (locKey) locationHistory = appendBounded(locationHistory, locKey);

                const tracker = repository.getComponent('campaign', chatId, MULTIHOG_COMPONENTS.TRACKER).value || {};
                const defeated = detectPilotDefeat(tracker.currentMemo || '');
                if (defeated) {
                    status = 'stopped';
                    pendingStopTarget = null;
                    authorityEpoch++;
                    stopReason = {
                        ...classifySpectatorStop({ memo: tracker.currentMemo || '' }),
                        lastActionMessageId: row.last_action_message_id || genRun.userMessageId || null,
                        lastActionText: row.last_action_text || '',
                        lastNarrationMessageId: genRun.assistantMessageId || null,
                        outcomeSummary: 'Character defeated in play.',
                        recoveryAction: 'take-over-or-review',
                    };
                } else if (status === 'stopping') {
                    status = pendingStopTarget || 'paused';
                    if (status === 'inactive') controllerId = null;
                    pendingStopTarget = null;
                } else if (status === 'stepping') {
                    status = 'paused';
                } else if (status === 'running' && row.turn_limit != null && Number(row.turns_completed) >= Number(row.turn_limit)) {
                    status = 'stopped';
                    authorityEpoch++;
                    stopReason = {
                        ...classifySpectatorStop({ turnLimitReached: true }),
                        message: `Completed ${Number(row.turns_completed)} of ${Number(row.turn_limit)} turn(s).`,
                        lastActionMessageId: row.last_action_message_id || genRun.userMessageId || null,
                        lastActionText: row.last_action_text || '',
                        lastNarrationMessageId: genRun.assistantMessageId || null,
                        recoveryAction: 'resume',
                    };
                }
            } else {
                const failureMessage = genRun.status === 'barrier_failed'
                    ? 'Required turn processing failed or paused. Use the turn status banner to retry, continue, or stop.'
                    : (genRun.error?.message || 'The Narrator turn did not complete.');
                const failureCode = genRun.error?.code || (genRun.status === 'barrier_failed' ? 'TURN_BARRIER_FAILED' : 'GENERATION_FAILED');
                if (status === 'stopping') {
                    status = pendingStopTarget || 'paused';
                    if (status === 'inactive') controllerId = null;
                    pendingStopTarget = null;
                    if (genRun.status === 'barrier_failed' || genRun.status === 'failed') {
                        stopReason = {
                            ...classifySpectatorStop({ error: { code: failureCode, message: failureMessage } }),
                            lastActionMessageId: row.last_action_message_id || genRun.userMessageId || null,
                            lastActionText: row.last_action_text || '',
                            lastNarrationMessageId: genRun.assistantMessageId || null,
                            recoveryAction: 'use-turn-banner',
                        };
                    }
                } else {
                    status = 'stopped';
                    authorityEpoch++;
                    stopReason = {
                        ...classifySpectatorStop({ error: { code: failureCode, message: failureMessage } }),
                        lastActionMessageId: row.last_action_message_id || genRun.userMessageId || null,
                        lastActionText: row.last_action_text || '',
                        lastNarrationMessageId: genRun.assistantMessageId || null,
                        recoveryAction: 'use-turn-banner',
                    };
                }
            }
        }
    }

    if (changed) {
        database.prepare(`UPDATE multihog_spectator_sessions SET
            revision = revision + 1,
            status = ?,
            pending_stop_target = ?,
            controller_id = ?,
            authority_epoch = ?,
            active_pilot_run_id = ?,
            active_generation_run_id = ?,
            pending_submission_json = ?,
            stop_reason_json = ?,
            location_history_json = ?,
            updated_at = ?
            WHERE chat_id = ?`)
            .run(
                status,
                pendingStopTarget || null,
                controllerId || null,
                authorityEpoch,
                activePilotRunId || null,
                activeGenerationRunId || null,
                pendingSubmissionJson || null,
                stopReason ? JSON.stringify(stopReason) : null,
                JSON.stringify(locationHistory),
                now,
                chatId,
            );
        return readRow(database, chatId);
    }
    return row;
}

function abortUtilitySafely(coordinator, runId, reason) {
    if (!coordinator || !runId) return;
    try {
        coordinator.abortUtility(runId, `spectator-abort:${runId}:${reason}:${crypto.randomUUID()}`);
    } catch {
        // The utility run may already be terminal; authority_epoch guarantees late results cannot commit.
    }
}

export function getSpectatorStatus({ database, repository, chatId, controllerId = null }) {
    const cleanController = controllerId ? String(controllerId).trim() : null;
    const chat = assertChatExists(database, chatId);
    const row = runInTx(database, () => reconcileRow(database, repository, chat.id, Date.now()));
    const tracker = repository.getComponent('campaign', chat.id, MULTIHOG_COMPONENTS.TRACKER).value || {};
    const player = resolveCampaignPlayer(tracker);
    return {
        session: serializeSession(row, { database, repository, controllerId: cleanController, chatId: chat.id }),
        character: { name: player.name || 'Player', hasPersona: Boolean(player.bio || player.name) },
        suggestedObjective: suggestedObjectiveFromTracker(tracker),
    };
}

export function configureSpectator({
    database,
    repository,
    coordinator = null,
    chatId,
    expectedSessionRevision,
    preset,
    objective,
    orders,
    turnLimit,
    delayMs,
    controllerId = null,
}) {
    const chat = assertChatExists(database, chatId);
    if (preset !== undefined && !SPECTATOR_PRESETS.includes(preset)) {
        throw new MultihogStateError('preset must be "roleplay" or "competitive".', 'INVALID_SPECTATOR_CONFIG', 400);
    }
    if (objective !== undefined && (typeof objective !== 'string' || Buffer.byteLength(objective) > MAX_OBJECTIVE_BYTES || CONTROL_CHAR_RE.test(objective))) {
        throw new MultihogStateError('objective must be plain text up to 4,000 bytes.', 'INVALID_SPECTATOR_CONFIG', 400);
    }
    if (orders !== undefined && (typeof orders !== 'string' || Buffer.byteLength(orders) > MAX_ORDERS_BYTES || CONTROL_CHAR_RE.test(orders))) {
        throw new MultihogStateError('orders must be plain text up to 8,000 bytes.', 'INVALID_SPECTATOR_CONFIG', 400);
    }
    if (turnLimit !== undefined && turnLimit !== null && (!Number.isSafeInteger(turnLimit) || turnLimit < 1 || turnLimit > MAX_TURN_LIMIT)) {
        throw new MultihogStateError(`turnLimit must be null or an integer between 1 and ${MAX_TURN_LIMIT}.`, 'INVALID_SPECTATOR_CONFIG', 400);
    }
    if (delayMs !== undefined && (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS)) {
        throw new MultihogStateError(`delayMs must be an integer between 0 and ${MAX_DELAY_MS}.`, 'INVALID_SPECTATOR_CONFIG', 400);
    }

    const now = Date.now();
    let abortedPilotRunId = null;
    const updated = runInTx(database, () => {
        const existing = reconcileRow(database, repository, chat.id, now);
        const existingRevision = existing ? Number(existing.revision) : 0;
        if (expectedSessionRevision !== undefined && Number(expectedSessionRevision) !== existingRevision) {
            throw new MultihogRevisionConflictError(Number(expectedSessionRevision), existingRevision, 'Spectator session changed. Refresh before saving orders.');
        }
        const current = existing || ensureRow(database, chat.id, now);
        const nextPreset = preset !== undefined ? preset : current.preset;
        const nextObjective = objective !== undefined ? objective : current.objective;
        const nextOrders = orders !== undefined ? orders : current.orders;
        const nextTurnLimit = turnLimit !== undefined ? turnLimit : current.turn_limit;
        const nextDelayMs = delayMs !== undefined ? delayMs : current.delay_ms;

        abortedPilotRunId = current.active_pilot_run_id || null;
        let nextStatus = current.status;
        let nextStopTarget = current.pending_stop_target;
        if (current.status === 'running' || current.status === 'stepping') {
            if (current.active_generation_run_id) {
                nextStatus = 'stopping';
                nextStopTarget = 'paused';
            } else {
                nextStatus = 'paused';
                nextStopTarget = null;
            }
        } else if (current.status === 'inactive') {
            nextStatus = 'paused';
        }

        const briefingChanged = nextPreset !== current.preset
            || nextObjective !== current.objective
            || nextOrders !== current.orders;
        const nextOrdersRevision = Number(current.orders_revision) + (briefingChanged ? 1 : 0);
        const nextEpoch = Number(current.authority_epoch) + (abortedPilotRunId || current.status === 'running' || current.status === 'stepping' || briefingChanged ? 1 : 0);

        database.prepare(`UPDATE multihog_spectator_sessions SET
            revision = revision + 1,
            status = ?,
            pending_stop_target = ?,
            preset = ?,
            objective = ?,
            orders = ?,
            orders_revision = ?,
            turn_limit = ?,
            delay_ms = ?,
            authority_epoch = ?,
            active_pilot_run_id = NULL,
            pending_submission_json = NULL,
            stop_reason_json = NULL,
            updated_at = ?
            WHERE chat_id = ?`)
            .run(nextStatus, nextStopTarget || null, nextPreset, nextObjective, nextOrders,
                nextOrdersRevision, nextTurnLimit == null ? null : Number(nextTurnLimit), Number(nextDelayMs),
                nextEpoch, now, chat.id);
        return readRow(database, chat.id);
    });

    abortUtilitySafely(coordinator, abortedPilotRunId, 'config');
    return {
        session: serializeSession(updated, { database, repository, controllerId: controllerId ? String(controllerId).trim() : null, chatId: chat.id }),
    };
}

export function controlSpectator({
    database,
    repository,
    coordinator = null,
    chats,
    chatId,
    action,
    controllerId,
    expectedSessionRevision,
    expectedChatRevision,
    loadToken,
    takeControl = false,
}) {
    const validActions = new Set(['open', 'play', 'step', 'pause', 'takeover', 'disconnect']);
    if (!validActions.has(action)) {
        throw new MultihogStateError('Unsupported spectator control action.', 'INVALID_SPECTATOR_ACTION', 400);
    }
    const chat = assertChatExists(database, chatId);
    const cleanController = action === 'open'
        ? (controllerId ? String(controllerId).trim() : null)
        : validateControllerId(controllerId);

    const now = Date.now();
    let abortedPilotRunId = null;

    const updated = runInTx(database, () => {
        const existing = reconcileRow(database, repository, chat.id, now);
        const existingRevision = existing ? Number(existing.revision) : 0;
        if (expectedSessionRevision !== undefined && expectedSessionRevision !== null
            && Number(expectedSessionRevision) !== existingRevision
            && action !== 'disconnect') {
            throw new MultihogRevisionConflictError(Number(expectedSessionRevision), existingRevision, 'Spectator session changed in another tab.');
        }
        const current = existing || ensureRow(database, chat.id, now);

        if (action === 'open') {
            if (current.status === 'inactive') {
                database.prepare('UPDATE multihog_spectator_sessions SET revision = revision + 1, status = \'paused\', updated_at = ? WHERE chat_id = ?')
                    .run(now, chat.id);
                return readRow(database, chat.id);
            }
            return current;
        }

        if (action === 'play' || action === 'step') {
            if (!chats || typeof chats.validateLoadedChat !== 'function') {
                throw new MultihogStateError('Chat load validation is unavailable.', 'CHAT_VALIDATION_UNAVAILABLE', 503);
            }
            chats.validateLoadedChat({ chatId: chat.id, expectedRevision: expectedChatRevision, loadToken });
            const isPromotingActiveStep = action === 'play'
                && current.status === 'stepping'
                && current.controller_id === cleanController;
            if (isPromotingActiveStep) {
                const activeRun = repository.getActiveGenerationRun(chat.id);
                if (activeRun?.status === 'barrier_failed') {
                    throw new MultihogStateError('Required turn processing failed. Retry or continue from the turn status banner before resuming Direct.', 'TURN_BARRIER_FAILED', 409, { runId: activeRun.id });
                }
                database.prepare(`UPDATE multihog_spectator_sessions SET
                    revision = revision + 1,
                    status = 'running',
                    pending_stop_target = NULL,
                    updated_at = ?
                    WHERE chat_id = ?`)
                    .run(now, chat.id);
                return readRow(database, chat.id);
            }
            const activeRun = repository.getActiveGenerationRun(chat.id);
            if (activeRun) {
                if (activeRun.status === 'barrier_failed') {
                    throw new MultihogStateError('Required turn processing failed. Retry or continue from the turn status banner before resuming Direct.', 'TURN_BARRIER_FAILED', 409, { runId: activeRun.id });
                }
                throw new MultihogStateError('Wait for the current turn to finish before starting the player pilot.', 'GENERATION_IN_PROGRESS', 409, { runId: activeRun.id });
            }
            if (current.controller_id && current.controller_id !== cleanController
                && (current.status === 'running' || current.status === 'stepping')
                && !takeControl) {
                throw new MultihogStateError('Another tab is currently controlling Direct for this chat.', 'SPECTATOR_AUTHORITY_CONFLICT', 409);
            }
            if (current.active_pilot_run_id) {
                abortedPilotRunId = current.active_pilot_run_id;
            }
            const priorStop = parseJson(current.stop_reason_json, null);
            const resetTurns = action === 'play' && (current.status === 'inactive' || priorStop?.code === 'TURN_LIMIT_REACHED');
            const nextStatus = action === 'play' ? 'running' : 'stepping';
            database.prepare(`UPDATE multihog_spectator_sessions SET
                revision = revision + 1,
                status = ?,
                pending_stop_target = NULL,
                controller_id = ?,
                authority_epoch = authority_epoch + 1,
                turns_completed = ?,
                active_pilot_run_id = NULL,
                pending_submission_json = NULL,
                stop_reason_json = NULL,
                updated_at = ?
                WHERE chat_id = ?`)
                .run(nextStatus, cleanController, resetTurns ? 0 : Number(current.turns_completed), now, chat.id);
            return readRow(database, chat.id);
        }

        if (action === 'pause') {
            abortedPilotRunId = current.active_pilot_run_id || null;
            const nextStatus = current.active_generation_run_id ? 'stopping' : 'paused';
            const nextTarget = current.active_generation_run_id ? 'paused' : null;
            database.prepare(`UPDATE multihog_spectator_sessions SET
                revision = revision + 1,
                status = ?,
                pending_stop_target = ?,
                authority_epoch = authority_epoch + 1,
                active_pilot_run_id = NULL,
                pending_submission_json = NULL,
                updated_at = ?
                WHERE chat_id = ?`)
                .run(nextStatus, nextTarget, now, chat.id);
            return readRow(database, chat.id);
        }

        if (action === 'takeover') {
            abortedPilotRunId = current.active_pilot_run_id || null;
            const nextStatus = current.active_generation_run_id ? 'stopping' : 'inactive';
            const nextTarget = current.active_generation_run_id ? 'inactive' : null;
            database.prepare(`UPDATE multihog_spectator_sessions SET
                revision = revision + 1,
                status = ?,
                pending_stop_target = ?,
                controller_id = NULL,
                authority_epoch = authority_epoch + 1,
                active_pilot_run_id = NULL,
                pending_submission_json = NULL,
                stop_reason_json = NULL,
                updated_at = ?
                WHERE chat_id = ?`)
                .run(nextStatus, nextTarget, now, chat.id);
            return readRow(database, chat.id);
        }

        // action === 'disconnect': only pause if this exact tab owns an active running/stepping session.
        if (current.controller_id !== cleanController || (current.status !== 'running' && current.status !== 'stepping')) {
            return current;
        }
        abortedPilotRunId = current.active_pilot_run_id || null;
        const nextStatus = current.active_generation_run_id ? 'stopping' : 'paused';
        const nextTarget = current.active_generation_run_id ? 'paused' : null;
        database.prepare(`UPDATE multihog_spectator_sessions SET
            revision = revision + 1,
            status = ?,
            pending_stop_target = ?,
            authority_epoch = authority_epoch + 1,
            active_pilot_run_id = NULL,
            pending_submission_json = NULL,
            updated_at = ?
            WHERE chat_id = ?`)
            .run(nextStatus, nextTarget, now, chat.id);
        return readRow(database, chat.id);
    });

    abortUtilitySafely(coordinator, abortedPilotRunId, action);
    return {
        session: serializeSession(updated, { database, repository, controllerId: cleanController, chatId: chat.id }),
    };
}

export function requestPilotDecision({
    database,
    repository,
    coordinator = null,
    chats,
    chatId,
    controllerId,
    authorityEpoch,
    expectedSessionRevision,
    expectedOrdersRevision,
    expectedChatRevision,
    loadToken,
    profileId,
    expectedProfileRevision,
    expectedGlobalRevision,
    expectedCampaignRevision,
    expectedTrackerRevision,
    mutationId,
}) {
    const chat = assertChatExists(database, chatId);
    const cleanController = validateControllerId(controllerId);
    if (!mutationId) throw new MultihogStateError('mutationId is required.', 'REVISION_CONTRACT_REQUIRED', 428);

    const now = Date.now();
    // Phase 1: Validate authority, revisions, idle state, and turn barrier.
    const snapshot = runInTx(database, () => {
        chats.validateLoadedChat({ chatId: chat.id, expectedRevision: expectedChatRevision, loadToken });
        const current = reconcileRow(database, repository, chat.id, now);
        if (!current || (current.status !== 'running' && current.status !== 'stepping')) {
            throw new MultihogStateError('Direct is not running.', 'SPECTATOR_NOT_RUNNING', 409);
        }
        if (current.controller_id !== cleanController || Number(current.authority_epoch) !== Number(authorityEpoch)) {
            throw new MultihogStateError('Spectator turn authority has changed.', 'SPECTATOR_AUTHORITY_CONFLICT', 409);
        }
        if (expectedSessionRevision !== undefined && Number(current.revision) !== Number(expectedSessionRevision)) {
            throw new MultihogRevisionConflictError(Number(expectedSessionRevision), Number(current.revision), 'Spectator session changed.');
        }
        if (Number(current.orders_revision) !== Number(expectedOrdersRevision)) {
            throw new MultihogStateError('Spectator orders changed before this decision started.', 'SPECTATOR_STALE_DECISION', 409);
        }
        if (current.active_pilot_run_id) {
            throw new MultihogStateError('A pilot decision is already in flight.', 'SPECTATOR_DECISION_IN_PROGRESS', 409);
        }
        if (current.active_generation_run_id) {
            throw new MultihogStateError('A Narrator turn is still settling.', 'GENERATION_IN_PROGRESS', 409);
        }
        const jobs = repository.getJobsStatus({ chatId: chat.id });
        if (jobs.failed?.length) {
            throw new MultihogStateError('Required post-turn work failed.', 'TURN_BARRIER_FAILED', 409, { jobs: jobs.failed });
        }
        if (!jobs.generationReady) {
            throw new MultihogStateError('Required post-turn work is still running.', 'TURN_BARRIER_PENDING', 409);
        }
        return {
            authorityEpoch: Number(current.authority_epoch),
            ordersRevision: Number(current.orders_revision),
            preset: current.preset,
            objective: current.objective,
            orders: current.orders,
        };
    });

    // Phase 2: Queue utility run in its own owning transaction.
    const queued = repository.queueUtilityRun({
        callerId: 'spectator-pilot',
        purpose: 'Spectator Pilot',
        scope: 'campaign',
        chatId: chat.id,
        expectedChatRevision,
        profileId,
        expectedProfileRevision,
        expectedGlobalRevision,
        expectedCampaignRevision,
        expectedTrackerRevision,
        mutationId,
        intent: {
            kind: 'spectator-pilot',
            controllerId: cleanController,
            authorityEpoch: snapshot.authorityEpoch,
            ordersRevision: snapshot.ordersRevision,
            preset: snapshot.preset,
            objective: snapshot.objective,
            orders: snapshot.orders,
        },
    });

    // Phase 3: Atomically attach the queued pilot run if authority/orders remain intact.
    let conflictError = null;
    const attached = runInTx(database, () => {
        const current = readRow(database, chat.id);
        if (!current
            || (current.status !== 'running' && current.status !== 'stepping')
            || current.controller_id !== cleanController
            || Number(current.authority_epoch) !== snapshot.authorityEpoch
            || Number(current.orders_revision) !== snapshot.ordersRevision
            || current.active_pilot_run_id) {
            conflictError = new MultihogStateError('Spectator state changed while queuing the pilot decision.', 'SPECTATOR_STALE_DECISION', 409);
            return null;
        }
        const pendingSubmission = {
            pilotRunId: queued.runId,
            controllerId: cleanController,
            authorityEpoch: snapshot.authorityEpoch,
            ordersRevision: snapshot.ordersRevision,
            chatRevision: Number(expectedChatRevision),
            messageId: crypto.randomUUID(),
            mutationId: `spectator-turn:${queued.runId}`,
        };

        database.prepare(`UPDATE multihog_spectator_sessions SET
            revision = revision + 1,
            active_pilot_run_id = ?,
            pending_submission_json = ?,
            updated_at = ?
            WHERE chat_id = ?`)
            .run(queued.runId, JSON.stringify(pendingSubmission), now, chat.id);

        return readRow(database, chat.id);
    });

    if (conflictError) {
        abortUtilitySafely(coordinator, queued.runId, 'decide-race');
        throw conflictError;
    }

    return {
        pilotRunId: queued.runId,
        session: serializeSession(attached, { database, repository, controllerId: cleanController, chatId: chat.id }),
    };
}

export function commitPilotTurn({
    database,
    repository,
    chats,
    chatId,
    controllerId,
    authorityEpoch,
    pilotRunId,
    loadToken,
    profileId = null,
    agentProfileIds = {},
    mapDistanceMode,
    combatPrefetch,
}) {
    const chat = assertChatExists(database, chatId);
    const cleanController = validateControllerId(controllerId);
    const cleanPilotRunId = String(pilotRunId || '').trim();
    if (!cleanPilotRunId) {
        throw new MultihogStateError('pilotRunId is required.', 'INVALID_SPECTATOR_SUBMISSION', 400);
    }

    const now = Date.now();
    let staleError = null;
    let completedPilotRun = null;
    // Phase 1: Reconcile, triple-check authority/orders/chat revision, validate output, check loops.
    const checked = runInTx(database, () => {
        const current = reconcileRow(database, repository, chat.id, now);
        if (!current) {
            staleError = new MultihogStateError('No Spectator session exists for this chat.', 'SPECTATOR_STALE_DECISION', 409);
            return { done: true, result: null };
        }

        // Idempotent retry: if this exact pilot decision already created the active generation run, return it.
        if (current.active_generation_run_id) {
            const existing = readGenerationSummary(repository, current.active_generation_run_id);
            if (existing && existing.mutationId === `spectator-turn:${cleanPilotRunId}`) {
                return {
                    done: true,
                    result: {
                        committed: true,
                        reused: true,
                        generation: { runId: existing.id, chatId: chat.id, userMessageId: existing.userMessageId },
                        session: serializeSession(current, { database, repository, controllerId: cleanController, chatId: chat.id }),
                    },
                };
            }
        }
        // Also guard against retry after the generation run already finalized.
        const alreadyQueued = database.prepare('SELECT id, user_message_id FROM multihog_generation_runs WHERE mutation_id = ?')
            .get(`spectator-turn:${cleanPilotRunId}`);
        if (alreadyQueued) {
            return {
                done: true,
                result: {
                    committed: true,
                    reused: true,
                    generation: { runId: alreadyQueued.id, chatId: chat.id, userMessageId: alreadyQueued.user_message_id },
                    session: serializeSession(current, { database, repository, controllerId: cleanController, chatId: chat.id }),
                },
            };
        }

        const freshChat = database.prepare('SELECT revision FROM chats WHERE id = ? AND deleted_at IS NULL').get(chat.id);
        if (!freshChat) {
            throw new MultihogStateError('Chat not found.', 'CHAT_NOT_FOUND', 404);
        }
        const pending = parseJson(current.pending_submission_json, null);
        const authorityOk = (current.status === 'running' || current.status === 'stepping')
            && current.controller_id === cleanController
            && Number(current.authority_epoch) === Number(authorityEpoch);
        const ordersOk = Boolean(pending)
            && pending.pilotRunId === cleanPilotRunId
            && Number(current.orders_revision) === Number(pending.ordersRevision);
        const revisionOk = Boolean(pending) && Number(freshChat.revision) === Number(pending.chatRevision);

        if (!authorityOk || !ordersOk || !revisionOk) {
            if (current.active_pilot_run_id === cleanPilotRunId || pending?.pilotRunId === cleanPilotRunId) {
                database.prepare(`UPDATE multihog_spectator_sessions SET
                    revision = revision + 1,
                    active_pilot_run_id = NULL,
                    pending_submission_json = NULL,
                    updated_at = ?
                    WHERE chat_id = ?`).run(now, chat.id);
            }
            const reason = !authorityOk ? 'authority' : (!ordersOk ? 'orders' : 'chat-revision');
            staleError = new MultihogStateError(
                'This pilot decision is stale and was discarded because control, orders, or the chat changed.',
                'SPECTATOR_STALE_DECISION',
                409,
                { reason },
            );
            return { done: true, result: null };
        }

        const pilotRun = readUtilityStatus(database, cleanPilotRunId);
        if (!pilotRun) {
            database.prepare(`UPDATE multihog_spectator_sessions SET
                revision = revision + 1, status = 'stopped', authority_epoch = authority_epoch + 1,
                active_pilot_run_id = NULL, pending_submission_json = NULL, stop_reason_json = ?, updated_at = ?
                WHERE chat_id = ?`)
                .run(JSON.stringify({
                    category: 'broken-turn',
                    code: 'SPECTATOR_PILOT_MISSING',
                    message: 'The pilot decision record could not be found.',
                    lastActionMessageId: current.last_action_message_id || null,
                    lastActionText: current.last_action_text || '',
                    recoveryAction: 'resume',
                }), now, chat.id);
            return { done: true, result: { committed: false, session: serializeSession(readRow(database, chat.id), { database, repository, controllerId: cleanController, chatId: chat.id }) } };
        }

        if (!TERMINAL_UTILITY_STATUSES.has(pilotRun.status)) {
            return { done: true, result: { committed: false, pending: true, session: serializeSession(current, { database, repository, controllerId: cleanController, chatId: chat.id }) } };
        }

        if (pilotRun.status !== 'succeeded') {
            return { done: true, result: { committed: false, session: serializeSession(current, { database, repository, controllerId: cleanController, chatId: chat.id }) } };
        }

        completedPilotRun = pilotRun;
        const context = capturePilotContext(database, repository, chat.id, current, cleanController, authorityEpoch);
        const contextFields = pilotContextMismatch(pilotRun, context);
        if (contextFields.length) {
            discardPilotSubmission(database, chat.id, cleanPilotRunId, now);
            staleError = staleDecision('context-revision', { fields: contextFields });
            return { done: true, result: null };
        }

        const sanitized = sanitizePilotAction(pilotRun.output?.action ?? pilotRun.output?.content ?? '');
        if (!sanitized.ok) {
            database.prepare(`UPDATE multihog_spectator_sessions SET
                revision = revision + 1, status = 'stopped', authority_epoch = authority_epoch + 1,
                active_pilot_run_id = NULL, pending_submission_json = NULL, stop_reason_json = ?, updated_at = ?
                WHERE chat_id = ?`)
                .run(JSON.stringify({
                    category: 'broken-turn',
                    code: sanitized.code,
                    message: sanitized.reason,
                    lastActionMessageId: current.last_action_message_id || null,
                    lastActionText: current.last_action_text || '',
                    recoveryAction: 'resume',
                }), now, chat.id);
            return { done: true, result: { committed: false, session: serializeSession(readRow(database, chat.id), { database, repository, controllerId: cleanController, chatId: chat.id }) } };
        }

        const actionText = sanitized.text;
        const actionHistory = asArray(parseJson(current.action_history_json, []));
        const locationHistory = asArray(parseJson(current.location_history_json, []));
        const nextActionHistory = appendBounded(actionHistory, actionText);
        const loop = detectPilotLoop(nextActionHistory, locationHistory);
        if (loop.stuck) {
            const tracker = repository.getComponent('campaign', chat.id, MULTIHOG_COMPONENTS.TRACKER).value || {};
            const stop = classifySpectatorStop({
                memo: tracker.currentMemo || '',
                actionHistory,
                lastAction: actionText,
                loop,
            });
            database.prepare(`UPDATE multihog_spectator_sessions SET
                revision = revision + 1, status = 'stopped', authority_epoch = authority_epoch + 1,
                active_pilot_run_id = NULL, pending_submission_json = NULL, stop_reason_json = ?, updated_at = ?
                WHERE chat_id = ?`)
                .run(JSON.stringify({
                    ...stop,
                    lastActionMessageId: current.last_action_message_id || null,
                    lastActionText: actionText,
                    recoveryAction: 'edit-orders-or-take-over',
                }), now, chat.id);
            return { done: true, result: { committed: false, session: serializeSession(readRow(database, chat.id), { database, repository, controllerId: cleanController, chatId: chat.id }) } };
        }

        const tracker = repository.getComponent('campaign', chat.id, MULTIHOG_COMPONENTS.TRACKER).value || {};
        const player = resolveCampaignPlayer(tracker);
        return {
            done: false,
            pending,
            actionText,
            thought: pilotRun.output?.thought,
            nextActionHistory,
            preset: normalizeSpectatorPreset(current.preset),
            ordersRevision: Number(current.orders_revision),
            playerName: player.name || 'Player',
        };
    });

    if (staleError) throw staleError;
    if (checked.done) return checked.result;

    // Phase 2: Submit through the ordinary player turn path (owns its own SQLite transaction).
    let queued;
    let attachedInQueue = false;
    try {
        queued = chats.queueGeneration({
            chatId: chat.id,
            expectedRevision: Number(checked.pending.chatRevision),
            loadToken,
            mutationId: checked.pending.mutationId,
            userMessageId: checked.pending.messageId,
            profileId,
            agentProfileIds,
            ...(mapDistanceMode === 'imperial' ? { mapDistanceMode } : {}),
            ...(combatPrefetch ? { combatPrefetch: true } : {}),
            onGenerationQueued: ({ database: queueDatabase, generation }) => {
                // Recheck the actual Pilot inputs under the queue write lock. Exclude only
                // the pending player message so it cannot invalidate its own decision.
                const queueContext = capturePilotContext(queueDatabase, repository, chat.id,
                    readRow(queueDatabase, chat.id), cleanController, authorityEpoch, checked.pending.messageId);
                const queueFields = pilotContextMismatch(completedPilotRun, queueContext);
                if (queueFields.length) throw staleDecision('context-revision', { fields: queueFields });
                const attached = attachSpectatorGeneration({
                    database: queueDatabase,
                    chatId: chat.id,
                    controllerId: cleanController,
                    authorityEpoch,
                    pilotRunId: cleanPilotRunId,
                    pending: checked.pending,
                    actionText: checked.actionText,
                    nextActionHistory: checked.nextActionHistory,
                    generation,
                    now,
                    strict: true,
                });
                attachedInQueue = attached?.active_generation_run_id === generation.runId;
            },
            userMessage: {
                name: checked.playerName,
                is_user: true,
                mes: checked.actionText,
                extra: {
                    multihogPlayer: true,
                    spectator: {
                        authoredBy: 'spectator',
                        preset: checked.preset,
                        ...(checked.thought ? { thought: checked.thought } : {}),
                        ordersRevision: checked.ordersRevision,
                        pilotRunId: cleanPilotRunId,
                    },
                },
            },
        });
    } catch (error) {
        if (error?.code === 'REVISION_CONFLICT' || error?.code === 'SPECTATOR_STALE_DECISION') {
            runInTx(database, () => discardPilotSubmission(database, chat.id, cleanPilotRunId, now));
            if (error.code === 'SPECTATOR_STALE_DECISION') throw error;
            throw staleDecision('chat-revision');
        }
        throw error;
    }

    // Phase 3 is idempotent for older queue implementations and for a retry whose
    // acknowledgement was interrupted. The normal path already attached in phase 2.
    const updated = runInTx(database, () => {
        if (attachedInQueue) return readRow(database, chat.id);
        return attachSpectatorGeneration({
            database,
            chatId: chat.id,
            controllerId: cleanController,
            authorityEpoch,
            pilotRunId: cleanPilotRunId,
            pending: checked.pending,
            actionText: checked.actionText,
            nextActionHistory: checked.nextActionHistory,
            generation: queued,
            now,
            strict: false,
        });
    });

    return {
        committed: true,
        generation: {
            runId: queued.runId,
            chatId: chat.id,
            userMessageId: queued.userMessageId,
            assistantMessageId: queued.assistantMessageId,
            revision: queued.revision,
        },
        session: serializeSession(updated, { database, repository, controllerId: cleanController, chatId: chat.id }),
    };
}
