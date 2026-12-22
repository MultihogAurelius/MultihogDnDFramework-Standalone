import { createHash, randomUUID } from 'node:crypto';
import { allocateAwards } from '../../public/scripts/multihog/xp-awards.js';
import { resolveCampaignPlayer } from '../../public/scripts/extensions/multihog/src/state/player-identity.js';
import { benchReward, suggestLevel } from '../../public/scripts/multihog/progression.js';
import { getNextLevelXp } from '../../public/scripts/multihog/xp-progression.js';
import { foldLegacyPlayerXp, isPlayerProgressionLine, parseXpProgression, uniqueXpProgression } from '../../public/scripts/multihog/player-xp.js';
import { findMemoActorId } from '../../public/scripts/multihog/memo-actor-identity.js';
import { secureRollDie } from '../../public/scripts/multihog/dice-engine.js';
import { memoActors } from './memo-actors.js';
import { readVariantEffect, recordComponentEffect, recordProgression } from './variant-effects.js';
import { recordLifecycleEvent } from './lifecycle-events.js';
import { recordTrackerHistory } from './tracker-history.js';
import { HISTORY_RETENTION_BYTES } from '../user-state/history-retention.js';
import { ChatStateError } from '../chat-state/errors.js';

const hash = text => createHash('sha256').update(text).digest('hex');
const xpPattern = /\b(?:XP|Total)\s*:\s*(\d+(?:,\d{3})*)(?:[ \t]*\/[ \t]*([\d,]+))?|\bLevel\s+\d+\s*:\s*([\d,]+)\s*\/\s*([\d,]+)/id;
const playerXpPattern = /^[ \t]*(?:\(\((?:XB|XPBAR)\)\)[ \t]*)?(?:Level[ \t]*:?[ \t]*\d+[ \t]*\|?[ \t]*)?(?:XP|Total|Experience)[ \t]*:[ \t]*([\d,]+)(?:[ \t]*\/[ \t]*([\d,]+))?|^[ \t]*(?:\(\((?:XB|XPBAR)\)\)[ \t]*)?Level[ \t]+\d+[ \t]*:[ \t]*([\d,]+)[ \t]*\/[ \t]*([\d,]+)/imd;
const earnedPattern = /(?:^|\n)XP from awards: ([+-]?\d+)\b/id;
const levelPattern = /\bLevel\s*:?\s*(\d+)\b/i;

export function progressionRoster(tracker, playerId, narratorPlayerName) {
    const memo = tracker.currentMemo || '';
    const actors = memoActors(tracker).filter(a => a.tag !== 'COMBAT');
    const result = [];
    for (const tag of ['CHARACTER', 'PARTY', 'BENCHED PARTY']) {
        const block = memo.match(new RegExp('\\[' + tag + '\\]([\\s\\S]*?)\\[/' + tag + '\\]', 'i'));
        if (!block) continue;
        const body = block[1].trim();
        const lines = body.split('\n');
        const offset = block.index + tag.length + 2 + block[1].indexOf(body);
        const members = actors.filter(a => a.tag === tag);
        const player = tag === 'CHARACTER';
        if (player) members.splice(1);
        for (const [i, member] of members.entries()) {
            const id = player ? playerId : findMemoActorId(tracker.memoActorBindings, member.label);
            const entry = lines.slice(member.line, members[i + 1]?.line).join('\n');
            const inlineProgression = parseXpProgression(entry);
            const xpBlock = player && !inlineProgression && memo.match(/\[XP\]([\s\S]*?)\[\/XP\]/i);
            const source = xpBlock ? xpBlock[1] : entry;
            const start = xpBlock ? xpBlock.index + 4 : offset + lines.slice(0, member.line).reduce((n, line) => n + line.length + 1, 0);
            let match = source.match(playerXpPattern) ?? (player ? null : source.match(xpPattern));
            // Experience can also describe a background, such as a number of years.
            if (match && /\bExperience\b/i.test(match[0]) && !isPlayerProgressionLine(source.slice(match.index).split('\n', 1)[0])) match = null;
            const earned = !match && source.match(earnedPattern);
            const token = match || earned;
            const group = match?.[3] ? 3 : 1;
            const digits = token?.[group];
            const thresholdDigits = match?.[group + 1];
            const level = inlineProgression?.level ?? Number(source.match(levelPattern)?.[1] || entry.match(levelPattern)?.[1]);
            const progression = parseXpProgression(source);
            const label = player ? resolveCampaignPlayer(tracker).name || narratorPlayerName || member.label : member.label;
            result.push({ id, label, player, benched: tag === 'BENCHED PARTY', entry, level,
                ...(progression?.xpFloor !== undefined ? { xpFloor: progression.xpFloor } : {}),
                xp: digits ? Number(digits.replaceAll(',', '')) : null,
                threshold: thresholdDigits ? Number(thresholdDigits.replaceAll(',', '')) : null,
                thresholdDigits,
                thresholdPosition: thresholdDigits ? start + match.indices[group + 1][0] : null,
                partial: !match, end: start + source.trimEnd().length,
                position: digits ? start + token.indices[group][0] : null, digits });
        }
    }
    return result;
}

// Tracker output can describe an injury or relocation but has no authority to award XP.
export function preserveTrackedXp(tracker, memo, memoXp = false) {
    const prior = progressionRoster(tracker);
    const actors = progressionRoster({ ...tracker, currentMemo: memo });
    for (const actor of actors.reverse()) {
        if (!actor.id || actor.player || actor.position === null) continue;
        const matches = prior.filter(other => other.id === actor.id && other.partial === actor.partial);
        const old = matches[0];
        if (matches.length !== 1 || !old.digits) continue;
        if (memoXp) {
            if (!validMemoXp(old) || !uniqueXpProgression(actor.entry)) continue;
            const fields = entry => entry.split(/\r?\n/).filter(isPlayerProgressionLine);
            const oldFields = fields(old.entry);
            const newFields = fields(actor.entry);
            // Replace only progression rows, even when the tracker joined or split them.
            const start = actor.end - actor.entry.trimEnd().length;
            const eol = actor.entry.includes('\r\n') ? '\r\n' : '\n';
            let index = 0;
            const restored = actor.entry.trimEnd().split(eol).flatMap(line => {
                if (!isPlayerProgressionLine(line)) return [line];
                if (oldFields.length !== newFields.length) return index++ === 0 ? oldFields : [];
                return oldFields.filter(field => field.includes('/') === line.includes('/'));
            }).join(eol);
            memo = memo.slice(0, start) + restored + memo.slice(actor.end);
            continue;
        }
        if (actor.thresholdPosition !== null && old.thresholdDigits && actor.level === old.level) {
            memo = memo.slice(0, actor.thresholdPosition) + old.thresholdDigits + memo.slice(actor.thresholdPosition + actor.thresholdDigits.length);
        }
        memo = memo.slice(0, actor.position) + old.digits + memo.slice(actor.position + actor.digits.length);
    }
    return memo;
}

function suggestion(actor, level, config, rolls) {
    const entry = actor.entry;
    const mod = stat => {
        const value = entry.match(new RegExp('\\b' + stat + '(?: mod)?\\s*:?\\s*(?:\\d+\\s*\\()?([+-]\\d+)', 'i'));
        return value ? Number(value[1]) : undefined;
    };
    const hp = entry.match(/(\d+)\s*\/\s*(\d+)\s*HP\b/i);
    return suggestLevel({ level, includeXp: config.stockProgression !== false && !config.memoXp, hpMode: config.hpMode, rolls,
        contributions: entry.match(/Pre-CON HP:\s*(\d+(?:\s*,\s*\d+)*)/i)?.[1]?.split(',').map(Number),
        previousCon: Number(entry.match(/Previous CON mod:\s*([+-]?\d+)/i)?.[1]),
        archetype: entry.match(/Archetype:\s*([^|,\n]+)/i)?.[1],
        casting: entry.match(/Casting:\s*(full|half|third)/i)?.[1]?.toLowerCase(),
        int: mod('INT'), con: mod('CON'), dex: mod('DEX'), wis: mod('WIS'),
        hp: Number(hp?.[1]), maxHp: Number(hp?.[2]) }, secureRollDie);
}

/** Re-read the memo after each level without allocating another die roll. */
export function currentSuggestion(tracker, item) {
    if (!item.actorId) return item;
    const matches = progressionRoster(tracker, item.player ? item.actorId : undefined).filter(a => a.id === item.actorId);
    if (matches.length !== 1) return { ...item, advice: { rolls: item.advice?.rolls } };
    const actor = matches[0];
    const advice = item.reverse ? item.advice : suggestion(actor, item.newLevel, item, item.advice?.rolls || []);
    return { ...item, label: actor.label, benched: actor.benched, advice };
}

function totals(awards) {
    const sums = {};
    for (const award of awards) {
        for (const [id, amount] of Object.entries(award.grants)) sums[id] = (sums[id] || 0) + amount;
    }
    return sums;
}

function advancementThreshold(actor, target) {
    return !actor.player && target === actor.level + 1 && Number.isSafeInteger(actor.threshold) && actor.threshold > 0
        ? actor.threshold : getNextLevelXp(target - 1);
}

function queueCrossedLevels(queue, actor, previousXp, xp, source, config) {
    if (config.stockProgression === false) {
        if (!validMemoXp(actor) || !actor.threshold || previousXp >= actor.threshold || xp < actor.threshold
            || queue.some(item => item.actorId === actor.id)) return;
        queue.push({ ...source, memoXp: true, actorId: actor.id, player: actor.player, label: actor.label, benched: actor.benched,
            previousLevel: actor.level, newLevel: actor.level + 1, currentXp: xp, rolledXp: xp,
            xpThreshold: actor.threshold, xpFloor: actor.xpFloor ?? 0, hpMode: config.hpMode || 'fixed',
            advice: suggestion(actor, actor.level + 1, config) });
        return;
    }
    if (!Number.isInteger(actor.level) || actor.level < 1 || actor.level >= 20 || actor.partial) return;
    for (let target = actor.level + 1; target <= 20; target++) {
        const xpThreshold = advancementThreshold(actor, target);
        if (xp < xpThreshold) break;
        if (queue.some(item => item.actorId === actor.id && item.newLevel === target)) continue;
        if (previousXp >= xpThreshold) break;
        queue.push({ actorId: actor.id, player: actor.player, label: actor.label, benched: actor.benched, ...source,
            previousLevel: target - 1, newLevel: target, currentXp: xp, rolledXp: xp,
            xpThreshold, nextThreshold: getNextLevelXp(target), hpMode: config.hpMode || 'fixed', advice: suggestion(actor, target, config) });
    }
}

function validMemoXp(actor) {
    if (!actor || actor.partial || !Number.isSafeInteger(actor.level + 1) || actor.level < 1) return false;
    const floor = actor.xpFloor === undefined ? 0 : actor.xpFloor;
    const parsed = uniqueXpProgression(actor.entry);
    return parsed && parsed.level === actor.level && parsed.currentXp === actor.xp && parsed.xpThreshold === actor.threshold
        && Number.isSafeInteger(floor) && floor <= actor.xp && (actor.threshold === 0 || actor.threshold > floor);
}

export function completeMemoLevel(prior, value, item) {
    const find = tracker => {
        const rows = progressionRoster(tracker, item.player ? item.actorId : undefined).filter(actor => actor.id === item.actorId);
        return rows.length === 1 ? rows[0] : null;
    };
    const before = find(prior);
    const after = find(value);
    if (!validMemoXp(before) || before.level !== item.previousLevel || before.xp !== item.currentXp
        || before.threshold !== item.xpThreshold || before.xp < before.threshold || !before.threshold
        || !validMemoXp(after) || after.level !== before.level + 1
        || (before.xpFloor > 0 && !after.xpFloor)
        || (after.xpFloor > 0 ? after.xpFloor !== before.threshold || after.xp !== before.xp
            : after.xp !== before.xp - before.threshold)) {
        throw new ChatStateError('Check the level, XP total, next threshold and XP Floor for the selected character.', 'INVALID_LEVEL_UP', 422);
    }
    const { messageId, variantId, trackerRunId, hpMode } = item;
    queueCrossedLevels(value.progressionQueue, after, 0, after.xp, { messageId, variantId, trackerRunId }, { stockProgression: false, hpMode });
}

export function applyAwards(tracker, actors, awards, previous, variantId, messageId, config = {}) {
    const next = structuredClone(tracker);
    const old = totals(previous);
    const sums = totals(awards);
    const queue = next.progressionQueue || [];
    for (const item of queue) if (item.messageId === messageId) item.variantId = variantId;
    const completed = tracker.earnedLevels || {};
    for (const actor of actors.slice().sort((a, b) => b.end - a.end)) {
        const { id, player, label, level, position, digits } = actor;
        const delta = (sums[id] || 0) - (old[id] || 0);
        if (!id || !delta || actors.filter(a => a.id === id).length !== 1) continue;
        if (config.stockProgression === false && !actor.partial && !validMemoXp(actor)) continue;
        if (position === null) {
            // A missing baseline cannot establish eligibility. Keep the delta in the editable sheet.
            next.currentMemo = next.currentMemo.slice(0, actor.end) + '\nXP from awards: ' + delta + next.currentMemo.slice(actor.end);
            continue;
        }
        const xp = actor.xp + delta;
        if (!Number.isSafeInteger(xp) || xp < 0) throw new ChatStateError('Review the edited XP total.', 'XP_CONFLICT', 409);
        next.currentMemo = next.currentMemo.slice(0, position) + (digits.includes(',') ? xp.toLocaleString('en-US') : xp) + next.currentMemo.slice(position + digits.length);
        if (config.stockProgression === false) {
            for (let i = queue.length - 1; i >= 0; i--) {
                const pending = queue[i];
                if (pending.actorId !== id) continue;
                const choice = next.pendingLevelUp?.actor?.actorId === id;
                if (xp < actor.threshold || !actor.threshold || !validMemoXp(actor)) {
                    queue.splice(i, 1);
                    if (choice) next.pendingLevelUp = null;
                } else {
                    pending.currentXp = pending.rolledXp = xp;
                    if (choice) Object.assign(next.pendingLevelUp, { actor: pending, currentXp: xp, rolledXp: xp });
                }
            }
            queueCrossedLevels(queue, actor, actor.xp, xp, { variantId, messageId }, config);
            continue;
        }
        if (actor.partial || !Number.isInteger(level) || level < 1 || level > 20) continue;
        // The current companion sheet can carry a threshold from an older campaign or a hand edit.
        // If a later level is earned in the same award, the shared table governs that transition.
        const threshold = target => advancementThreshold(actor, target);
        const earned = item => xp >= (item.xpThreshold ?? threshold(item.newLevel));
        for (let i = queue.length - 1; i >= 0; i--) {
            const pending = queue[i];
            if (pending.actorId !== id) continue;
            if (pending.reverse && !earned(pending)) continue;
            const pendingChoice = next.pendingLevelUp?.actor?.actorId === id
                && next.pendingLevelUp.targetLevel === pending.newLevel;
            if (pending.reverse || !earned(pending) || xp < threshold(level + 1)) {
                if (pendingChoice) next.pendingLevelUp = null;
                queue.splice(i, 1);
            } else {
                pending.currentXp = pending.rolledXp = xp;
                if (pendingChoice) {
                    next.pendingLevelUp.currentXp = next.pendingLevelUp.rolledXp = xp;
                    next.pendingLevelUp.actor = pending;
                }
            }
        }
        if (delta < 0) {
            for (const record of completed[id] || []) {
                if (earned(record) || record.newLevel > level
                    || queue.some(item => item.actorId === id && item.newLevel === record.newLevel)) continue;
                queue.unshift({ ...record, label, player, benched: actor.benched, actorId: id, messageId, variantId, reverse: true,
                    currentXp: xp, rolledXp: xp, xpThreshold: record.xpThreshold ?? threshold(record.newLevel),
                    nextThreshold: record.xpThreshold ?? threshold(record.newLevel) });
            }
        }
        queueCrossedLevels(queue, actor, actor.xp, xp, { variantId, messageId }, config);
    }
    if (next.currentMemo !== tracker.currentMemo) next.currentMemo = foldLegacyPlayerXp(next.currentMemo);
    if (queue.length || tracker.progressionQueue) next.progressionQueue = queue;
    return next;
}

/** Keep existing companion work in sync with edits without treating those edits as awards. */
export function reconcileCompanionProgression(tracker) {
    const queue = tracker.progressionQueue;
    if (!queue?.length) return tracker;
    const actors = progressionRoster(tracker);
    const progressionQueue = queue.flatMap(item => {
        if (item.memoXp) {
            const rows = actors.filter(actor => item.player ? actor.player : actor.id === item.actorId);
            const actor = rows[0];
            return rows.length === 1 && validMemoXp(actor) && actor.level === item.previousLevel && actor.threshold && actor.xp >= actor.threshold
                ? [{ ...item, label: actor.label, xpThreshold: actor.threshold, currentXp: actor.xp, rolledXp: actor.xp }] : [];
        }
        if (item.player) return [item];
        const matches = actors.filter(actor => actor.id === item.actorId && !actor.partial && Number.isSafeInteger(actor.xp));
        if (matches.length !== 1) return [];
        const actor = matches[0];
        const firstThreshold = actor.threshold > 0 ? actor.threshold : getNextLevelXp(actor.level);
        const xpThreshold = item.newLevel === actor.level + 1 ? firstThreshold : item.xpThreshold;
        const eligible = item.reverse ? actor.level >= item.newLevel && actor.xp < xpThreshold
            : actor.level < item.newLevel && actor.xp >= Math.max(xpThreshold, firstThreshold);
        return eligible ? [{ ...item, label: actor.label, xpThreshold, currentXp: actor.xp, rolledXp: actor.xp }] : [];
    });
    const next = { ...tracker, progressionQueue };
    const pending = tracker.pendingLevelUp;
    if (pending?.actor && (!pending.actor.player || pending.actor.memoXp)) {
        const head = progressionQueue.find(item => item.actorId === pending.actor.actorId);
        next.pendingLevelUp = head?.actorId === pending.actor.actorId && head.newLevel === pending.targetLevel
            ? { ...pending, actor: head, currentXp: head.currentXp, rolledXp: head.rolledXp } : null;
    }
    return next;
}

/** An explicit State Tracker task may set companion XP directly. */
export function trackCompanionXpCrossings(prior, value, trackerRunId, config = {}, playerId) {
    const before = progressionRoster(prior, playerId);
    const after = progressionRoster(value, playerId);
    const queue = [...value.progressionQueue || []];
    for (const actor of after) {
        if (!actor.id || actor.xp === null || after.filter(row => row.id === actor.id).length !== 1) continue;
        const matches = before.filter(row => row.id === actor.id);
        const previous = matches[0];
        if (matches.length !== 1 || previous.level !== actor.level || previous.partial
            || !Number.isSafeInteger(previous.xp) || !Number.isSafeInteger(actor.xp) || previous.xp >= actor.xp) continue;
        queueCrossedLevels(queue, actor, previous.xp, actor.xp, { trackerRunId }, config);
    }
    if (queue.length) value.progressionQueue = queue;
}

// Allocate once inside the owning transaction so branches and edits retain the same player.
export function progressionPlayerId(db, chatId, chat = db.prepare('SELECT metadata_json FROM chats WHERE id = ?').get(chatId)) {
    const metadata = JSON.parse(chat.metadata_json);
    const origin = metadata.multihogProgression ?? {};
    if (!origin.playerId) {
        metadata.multihogProgression = { version: 1, ...origin, playerId: randomUUID() };
        db.prepare('UPDATE chats SET metadata_json = ? WHERE id = ?').run(JSON.stringify(metadata), chatId);
    }
    return metadata.multihogProgression.playerId;
}

// Called inside the owning chat mutation, after the outer response has been assembled.
export function commitAwards(db, { chatId, messageId, variantId, rewards = [], now, mutationId, returns = [], snapshot, trackerJob = false, edit = false, notices = [] }) {
    const chat = db.prepare('SELECT metadata_json, revision FROM chats WHERE id = ?').get(chatId);
    const previous = readVariantEffect(db, variantId)?.progression;
    if (edit && !previous) return;
    const read = db.prepare('SELECT * FROM multihog_components WHERE scope_type = \'campaign\' AND scope_id = ? AND component_name = ?');
    const row = read.get(chatId, 'tracker');
    if (!row) return;
    const settings = read.get(chatId, 'campaign-config');
    if (hash(row.payload) !== row.checksum || (settings && hash(settings.payload) !== settings.checksum)) {
        throw new ChatStateError('Progression data failed verification.', 'CHECKSUM_MISMATCH', 503);
    }
    const components = snapshot?.components;
    const campaign = components ? components['campaign-config']?.value : JSON.parse(settings?.payload || '{}');
    if (campaign?.modules?.xp === false) return;
    const playerId = progressionPlayerId(db, chatId, chat);
    const config = campaign?.progressionSettings || {};
    const tracker = JSON.parse(row.payload);
    const narratorPlayerName = snapshot?.player?.name || snapshot?.persona?.name;
    const actors = progressionRoster(tracker, playerId, narratorPlayerName);
    const original = progressionRoster(components?.tracker?.value || tracker, playerId, narratorPlayerName);
    const roster = previous?.roster || original.map(({ id, label, player, benched }) => ({ id, label, player, benched }));
    const mode = previous?.mode || config.distribution || 'shared';
    // Edits and continuations inherit the prior credits. Only newly tracked text adds awards.
    const awards = [...previous?.awards || []];
    for (const reward of rewards) {
        const [award] = allocateAwards([reward], roster, mode);
        if (!award || Object.keys(award.grants).some(id => actors.filter(actor => actor.id === id).length !== 1)) {
            notices.push(`Skipped ${reward.amount} XP for ${reward.target}. Check the active roster and Party XP setting.`);
            continue;
        }
        if (config.stockProgression === false) {
            for (const actor of actors.filter(row => Object.hasOwn(award.grants, row.id))) {
                if (validMemoXp(actor)) continue;
                if (!actor.partial) {
                    notices.push('Skipped ' + award.grants[actor.id] + ' XP for ' + actor.label + '. Check for ambiguous XP lines or an invalid threshold or floor.');
                    delete award.grants[actor.id];
                } else notices.push('Check the XP line for ' + actor.label + '. Automatic advancement needs one level, XP total and threshold.');
            }
        }
        awards.push(award);
    }
    const bench = [...previous?.bench || []];
    for (const { timerId } of returns) {
        if (bench.some(entry => entry.timerId === timerId)) continue;
        const timer = db.prepare('SELECT member_id, roll_result_json FROM multihog_bench_timers WHERE chat_id = ? AND id = ?').get(chatId, timerId);
        const actor = actors.find(a => a.id === timer?.member_id);
        if (!actor || !timer?.roll_result_json) continue;
        const result = JSON.parse(timer.roll_result_json);
        const tier = { 'CRITICAL SUCCESS': 'criticalSuccess', SUCCESS: 'success', FAILURE: 'failure', 'CRITICAL FAILURE': 'criticalFailure' }[result.tier];
        const span = config.stockProgression === false ? (validMemoXp(actor) && actor.threshold ? actor.threshold - (actor.xpFloor ?? 0) : 0) : undefined;
        bench.push({ timerId, grants: { [actor.id]: benchReward(actor.level, result.weight || 'standard', tier, span) } });
    }
    const next = applyAwards(tracker, actors, [...awards, ...bench], [...previous?.awards || [], ...previous?.bench || []], variantId, messageId, config);
    recordProgression(db, { chatId, variantId, now, progression: { roster, awards, mode, bench } });
    const payload = JSON.stringify(next);
    if (payload === row.payload) return;
    if (next.currentMemo !== tracker.currentMemo) recordTrackerHistory(db, chatId, tracker.currentMemo, now, HISTORY_RETENTION_BYTES);
    const updated = db.prepare(`UPDATE multihog_components SET payload = ?, checksum = ?, revision = revision + 1, mutation_id = ?, updated_at = ?
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'tracker' AND revision = ?`)
        .run(payload, hash(payload), mutationId, now, chatId, row.revision);
    if (!updated.changes) throw new ChatStateError('Tracker changed.', 'REVISION_CONFLICT', 409);
    recordComponentEffect(db, { chatId, variantId, component: 'tracker', before: tracker, after: next,
        paths: ['currentMemo', 'progressionQueue', 'pendingLevelUp'], now });
    recordLifecycleEvent(db, { type: 'campaign:changed', chatId, variantId, messageId, chatRevision: trackerJob ? chat.revision : chat.revision + 1,
        componentRevisions: { tracker: row.revision + 1 }, mutationId, now });
    return row.revision + 1;
}
