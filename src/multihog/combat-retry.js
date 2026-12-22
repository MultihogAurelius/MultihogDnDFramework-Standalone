import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { ChatStateError } from '../chat-state/errors.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { applyDerivedEffectState, buildPendingToolEffect, readVariantEffect } from './variant-effects.js';

const MAX_PENDING_EFFECT_BYTES = 16 * 1024 * 1024;
const CHOICES_TAG_RE = /<choices\b/i;

const hash = text => crypto.createHash('sha256').update(text).digest('hex');

function parse(value, fallback = null) {
    try { return JSON.parse(value); } catch { return fallback; }
}

function isAssistantPayload(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (payload.is_user) return false;
    if (payload.is_system && !payload.extra?.multihogLevelUp) return false;
    if (payload.extra?.is_tool_intermediary) return false;
    return true;
}

function readTrackerValue(database, chatId) {
    const row = database.prepare(`SELECT payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'tracker'`).get(chatId);
    return row ? parse(row.payload, {}) : {};
}

function readVariantForMessage(database, messageId) {
    return database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
        .get(messageId)?.variant_id || null;
}

function activeCombatTransition(database, messageId) {
    const variantId = readVariantForMessage(database, messageId);
    if (!variantId) return null;
    const effect = readVariantEffect(database, variantId);
    const memoField = effect?.components?.tracker?.fields?.currentMemo;
    if (!memoField) return null;
    const before = memoField.before?.present ? isCombatMemoActive(memoField.before.value) : false;
    const after = memoField.after?.present ? isCombatMemoActive(memoField.after.value) : false;
    return { before, after };
}

function runOwnsStartCombat(database, runId, tracker) {
    if (!runId) return false;
    if (tracker.combatSchedule?.encounterId === runId) return true;
    const row = database.prepare(`SELECT 1 FROM multihog_narrator_tools
        WHERE run_id = ? AND json_extract(call_json, '$.name') = 'start_combat' LIMIT 1`).get(runId);
    return Boolean(row);
}

/**
 * Deterministically locate the assistant message representing the first round
 * and first player CYOA action of the current combat.
 *
 * Resolution order for the combat initiator message:
 * 1. Non-legacy `tracker.combatSchedule.startMessageId` committed in `chat_messages`.
 * 2. Latest committed assistant message whose generation run called `start_combat`
 *    (provided no later committed message exited combat).
 * 3. Retroactive scan backward through committed `currentMemo` effect transitions
 *    for `!beforeActive && afterActive` (stopping if an exit `beforeActive && !afterActive` is crossed).
 *
 * Then advance forward from that initiator message (inclusive) to the first
 * committed assistant message containing `<choices>` (falling back to the initiator
 * message itself if no message carries `<choices>`).
 */
export function findCombatRetryTarget(database, chatId, { activeRun = null } = {}) {
    const tracker = readTrackerValue(database, chatId);
    if (!isCombatMemoActive(tracker.currentMemo)) {
        throw new ChatStateError('Combat is not currently active.', 'COMBAT_NOT_ACTIVE', 409);
    }

    const rows = database.prepare(`SELECT message_id, ordinal, payload_json
        FROM chat_messages WHERE chat_id = ? ORDER BY ordinal`).all(chatId);
    const messages = rows.map(row => ({
        messageId: row.message_id,
        ordinal: Number(row.ordinal),
        payload: parse(row.payload_json, {}),
    }));
    const byId = new Map(messages.map((message, index) => [message.messageId, index]));

    let startIndex = -1;
    let source = '';

    const schedule = tracker.combatSchedule;
    const scheduledId = schedule?.startMessageId;
    const isLegacySchedule = typeof schedule?.encounterId === 'string' && schedule.encounterId.startsWith('legacy-');
    if (scheduledId && !isLegacySchedule && byId.has(scheduledId)) {
        const idx = byId.get(scheduledId);
        if (isAssistantPayload(messages[idx].payload)) {
            startIndex = idx;
            source = 'schedule';
        }
    }

    if (startIndex < 0) {
        const toolStart = database.prepare(`SELECT r.assistant_message_id AS message_id, m.ordinal
            FROM multihog_narrator_tools t
            JOIN multihog_generation_runs r ON r.id = t.run_id
            JOIN chat_messages m ON m.chat_id = r.chat_id AND m.message_id = r.assistant_message_id
            WHERE r.chat_id = ? AND json_extract(t.call_json, '$.name') = 'start_combat'
            ORDER BY m.ordinal DESC LIMIT 1`).get(chatId);
        if (toolStart?.message_id && byId.has(toolStart.message_id)) {
            const idx = byId.get(toolStart.message_id);
            let endedAfter = false;
            for (let i = idx + 1; i < messages.length; i++) {
                if (!isAssistantPayload(messages[i].payload)) continue;
                const transition = activeCombatTransition(database, messages[i].messageId);
                if (transition?.before && !transition.after) {
                    endedAfter = true;
                    break;
                }
            }
            if (!endedAfter && isAssistantPayload(messages[idx].payload)) {
                startIndex = idx;
                source = 'start_combat_tool';
            }
        }
    }

    if (startIndex < 0) {
        for (let i = messages.length - 1; i >= 0; i--) {
            if (!isAssistantPayload(messages[i].payload)) continue;
            const transition = activeCombatTransition(database, messages[i].messageId);
            if (!transition) continue;
            if (!transition.before && transition.after) {
                startIndex = i;
                source = 'memo_transition';
                break;
            }
            if (transition.before && !transition.after) {
                break;
            }
        }
    }

    if (startIndex < 0) {
        if (activeRun && (runOwnsStartCombat(database, activeRun.id, tracker)
            || (scheduledId && scheduledId === activeRun.assistant_message_id))) {
            throw new ChatStateError('Wait for Round 1 to finish before retrying combat.', 'COMBAT_RETRY_UNAVAILABLE', 409);
        }
        throw new ChatStateError('Could not locate the start of the current combat.', 'COMBAT_START_NOT_FOUND', 409);
    }

    let targetIndex = startIndex;
    for (let i = startIndex; i < messages.length; i++) {
        if (!isAssistantPayload(messages[i].payload)) continue;
        if (CHOICES_TAG_RE.test(String(messages[i].payload?.mes || ''))) {
            targetIndex = i;
            break;
        }
    }

    const start = messages[startIndex];
    const target = messages[targetIndex];
    const hasCommittedAfter = targetIndex < messages.length - 1;
    const hasActiveRunAfter = Boolean(activeRun && activeRun.assistant_message_id !== target.messageId);
    if (!hasCommittedAfter && !hasActiveRunAfter) {
        throw new ChatStateError('Already at Round 1 of this combat.', 'COMBAT_RETRY_AT_START', 409);
    }

    return {
        source,
        startMessageId: start.messageId,
        startOrdinal: start.ordinal,
        messageId: target.messageId,
        ordinal: target.ordinal,
        deletedMessageIds: messages.slice(targetIndex + 1).map(message => message.messageId),
    };
}

/**
 * Rewind uncommitted narrator tool effects for an active run in reverse ordinal
 * order, collecting any conflicts into the caller's shared review map.
 */
export function rewindPendingNarratorToolEffects(database, { chatId, runId, conflicts, now }) {
    const rows = database.prepare(`SELECT call_id, ordinal, effects, effects_checksum
        FROM multihog_narrator_tools
        WHERE run_id = ? AND effects IS NOT NULL
        ORDER BY ordinal DESC`).all(runId);
    const result = { componentRevisions: {}, loreChanged: false };
    for (const row of rows) {
        let serialized;
        try {
            serialized = zlib.gunzipSync(row.effects, { maxOutputLength: MAX_PENDING_EFFECT_BYTES }).toString('utf8');
        } catch {
            throw new ChatStateError('Pending tool effects cannot be decoded.', 'TOOL_EFFECT_CORRUPT', 503);
        }
        if (hash(serialized) !== row.effects_checksum) {
            throw new ChatStateError('Pending tool effects failed their checksum.', 'TOOL_EFFECT_CORRUPT', 503);
        }
        const outgoing = buildPendingToolEffect(JSON.parse(serialized));
        const review = conflicts && {
            kept: details => conflicts.has(JSON.stringify(details)),
            keep(details, value) {
                conflicts.set(JSON.stringify(details), {
                    details,
                    messageId: null,
                    digest: hash(JSON.stringify(value)),
                });
            },
        };
        let reverted;
        try {
            reverted = applyDerivedEffectState(database, {
                chatId,
                outgoing,
                allowAlreadyReverted: true,
                preservePortraits: true,
                now,
                review,
            });
        } catch (error) {
            if (error.code !== 'VARIANT_EFFECT_CONFLICT') throw error;
            const { entryId, component, path, pinned } = error.details || {};
            const field = entryId ? `lore entry ${entryId}` : [component, path].filter(Boolean).join('.');
            let message = field
                ? `Cannot rewind ${field} because it differs from the recorded turn state.`
                : 'Cannot rewind the campaign because it differs from the recorded turn state.';
            if (pinned) message = `Cannot delete lore entry ${entryId} while it is pinned.`;
            throw new ChatStateError(message, 'CHAT_REWIND_CONFLICT', 409, { ...error.details, runId });
        }
        Object.assign(result.componentRevisions, reverted.componentRevisions);
        result.loreChanged ||= reverted.loreChanged;
    }
    return result;
}
