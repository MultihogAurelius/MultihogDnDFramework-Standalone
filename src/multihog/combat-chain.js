import { customQueue } from '../../public/scripts/multihog/custom-rng.js';
import { stripAwards } from '../../public/scripts/multihog/xp-awards.js';
import { randomInt } from 'node:crypto';
import { buildRngBlock, combatFooterReminder, expandPromptMacros, makeRngQueue, mergeSnapshotSettings, RNG_QUEUE_LEN } from '../../public/scripts/multihog/prompt-snapshot.js';
import { isCyoaEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { planCombat, combatDirective, MAX_COMBAT_SLICES } from '../../public/scripts/multihog/combat-batches.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { executeStateTrackerJob } from './state-tracker-executor.js';
import { commitNarratorTool } from './narrator-tool-store.js';
import { MultihogStateError } from './errors.js';

function paused(message, code = 'COMBAT_PAUSED') {
    throw new MultihogStateError(message, code, 409);
}

export const combatEndLine = /^\s*<end_combat\s*\/>\s*$/im;
export const combatRetryTurnLine = /^\s*<retry_turn\s*\/>\s*$/im;

export function visibleBeat(text, final) {
    if (combatEndLine.test(text)) return text.replace(combatEndLine, '\n').trimStart();
    if (combatRetryTurnLine.test(text)) return text.replace(combatRetryTurnLine, '\n').trimStart();
    return final ? text : text.split(/<choices\b|\*\(Status:/i)[0].replace(/<[^>]*$/, '');
}

// Checkpoint this assignment before dispatch. Tool continuations and retries share it
// until commitBatch replaces the draft progress for the next slice.
export function batchRolls(snapshot, turnId, random = () => randomInt(2 ** 32) / 2 ** 32, actors = 0) {
    const settings = mergeSnapshotSettings(snapshot);
    if (settings.enabled === false || !settings.rngEnabled) return '';
    if (settings.customRng != null) return customQueue(settings.customRng);
    const blocks = [];
    if (settings.rngQueueD20 !== false) blocks.push(buildRngBlock(makeRngQueue(Math.max(RNG_QUEUE_LEN, actors), false, random), false, turnId));
    if (settings.rngQueueD100) blocks.push(buildRngBlock(makeRngQueue(null, true, random), true, turnId));
    return blocks.join('\n');
}

export function prepareBatch(repository, run, job, draft, used) {
    const progress = draft.payload?.combatProgress;
    const tracker = repository.getComponent('campaign', run.chatId, 'tracker');
    const active = isCombatMemoActive(tracker.value.currentMemo);
    if (!progress && (!active || run.mode === 'continue')) return null;
    if (progress && progress.revision !== tracker.revision) paused('Tracker changed. Review combat state.', 'COMBAT_CONFLICT');
    const plan = active ? planCombat(tracker.value, run, progress) : null;
    if (!progress && !plan) {
        repository.recordGenerationActivity({ job, source: 'combat-initializer', stage: 'batch-fallback', detail: 'Ambiguous initiative. Using normal resolution.' });
        return null;
    }
    // When the player wins initiative, use the action-free closing beat to hand over control.
    const playerFirst = !progress && plan.opening && !plan.stopped && !plan.slice.length;
    if (!progress && !playerFirst && plan.final && (plan.batchSize !== 1 || !plan.slice.length)) return null;
    if (active && !plan) paused('Invalid combat position.');
    const count = progress?.count || 0;
    const closing = !plan?.slice?.length;
    const limit = plan?.batchSize === 1 ? Math.max(MAX_COMBAT_SLICES, plan.schedule.actors.length) : MAX_COMBAT_SLICES;
    if (!closing && Math.max(used, progress?.segment || 0) >= limit) paused('Combat paused at the batch limit.', 'COMBAT_LIMIT');
    const prefixLength = progress ? (progress.length || 0) : (Number(draft.payload?.carriedPrefixLength) || 0);
    const prefix = String(draft.payload.mes || '').slice(0, prefixLength);
    const campaignConfig = run.promptSnapshot?.components?.['campaign-config']?.value || {};
    const cyoaEnabled = isCyoaEnabled(mergeSnapshotSettings(run.promptSnapshot));
    const directive = combatDirective(plan, count, campaignConfig.combatDeathRulePrompt, { cyoaEnabled });
    const rolls = closing ? '' : progress?.rolls ?? batchRolls(run.promptSnapshot, run.id + '-' + (count + 1), undefined, plan.slice.length);
    const actor = plan?.slice[0];
    const actorName = actor ? (expandPromptMacros(actor.name, run.promptSnapshot) || actor.name) : '';
    const detail = playerFirst ? 'Round ' + plan.playerRound + ' — Player’s turn'
        : closing ? 'Concluding combat…'
            : plan.batchSize === 1 ? 'Round ' + actor.round + ' — ' + actorName + '’s turn'
                : 'Round ' + actor.round + ' — Resolving combat batch ' + (count + 1) + '/' + (count + plan.totalRemaining) + '…';
    repository.recordGenerationActivity({ job, source: 'combat-initializer', stage: 'combat-batch', detail });
    return { plan, closing, prefix, count, revision: tracker.revision, progress, rolls, label: detail, instruction: {
        role: 'system', content: [directive, 'Latest authoritative state:', tracker.value.currentMemo,
            prefix && 'Already narrated (continue without replay):\n' + stripAwards(prefix).slice(-8000),
            rolls && !run.promptSnapshot.dicePolicy && 'Only the queues below apply to these actions. Start each at line 1. Earlier narration consumes no lines here. Never infer offsets from previous attacks or damage. Use these queues instead of dice tools.',
            rolls, (closing || plan.final) && combatFooterReminder(run.promptSnapshot)].filter(Boolean).join('\n'),
    } };
}

function normalizeTurnName(raw) {
    return String(raw || '')
        .replace(/^(?:⚔️?\s*)+/u, '')
        .replace(/\s*(?:['’]s\s+turn)?\s*:?\s*$/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function actorCandidateNames(actor, promptSnapshot) {
    const names = new Set();
    for (const raw of [expandPromptMacros(actor?.name, promptSnapshot), actor?.name]) {
        const normalized = normalizeTurnName(raw);
        if (normalized) names.add(normalized);
    }
    return [...names];
}

export function analyzeBatchCoverage(slice, sliceText, promptSnapshot) {
    if (!Array.isArray(slice) || slice.length <= 1) {
        return { completed: slice || [], omittedBeforeLast: [], zeroMatchedWithHeadings: false };
    }
    const text = String(sliceText || '');
    const candidatesByIndex = slice.map(actor => actorCandidateNames(actor, promptSnapshot));
    const headingRx = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)\s*⚔️?\s*(.+?)\s*(?:\*\*|__)\s*$/gm;
    const headings = [...text.matchAll(headingRx)].map(match => normalizeTurnName(match[1])).filter(Boolean);

    if (headings.length) {
        const matched = new Set();
        for (const heading of headings) {
            const exactUnmatched = candidatesByIndex.findIndex((names, idx) => !matched.has(idx) && names.includes(heading));
            if (exactUnmatched >= 0) {
                matched.add(exactUnmatched);
                continue;
            }
            const exactAny = candidatesByIndex.findIndex((names, idx) => matched.has(idx) && names.includes(heading));
            if (exactAny >= 0) {
                matched.add(exactAny);
            }
        }
        if (matched.size === 0) {
            return { completed: [], omittedBeforeLast: slice, zeroMatchedWithHeadings: true };
        }
        const lastIdx = Math.max(...matched);
        return {
            completed: slice.slice(0, lastIdx + 1),
            omittedBeforeLast: slice.slice(0, lastIdx).filter((_, i) => !matched.has(i)),
            zeroMatchedWithHeadings: false,
        };
    }

    const byName = new Map();
    for (let idx = 0; idx < candidatesByIndex.length; idx++) {
        for (const name of candidatesByIndex[idx]) {
            if (!byName.has(name)) byName.set(name, []);
            byName.get(name).push(idx);
        }
    }
    const sortedNames = [...byName.keys()].sort((a, b) => b.length - a.length);
    let masked = text;
    const matched = new Set();
    for (const name of sortedNames) {
        const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name).replace(/\\ /g, '\\s+').replace(/ +/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'giu');
        let found = false;
        masked = masked.replace(pattern, match => {
            found = true;
            return ' '.repeat(match.length);
        });
        if (found) {
            for (const idx of byName.get(name)) matched.add(idx);
        }
    }
    if (matched.size === 0) {
        return { completed: slice, omittedBeforeLast: [], zeroMatchedWithHeadings: false };
    }
    const lastIdx = Math.max(...matched);
    return {
        completed: slice.slice(0, lastIdx + 1),
        omittedBeforeLast: slice.slice(0, lastIdx).filter((_, i) => !matched.has(i)),
        zeroMatchedWithHeadings: false,
    };
}

export async function commitBatch(context, batch, draft, payload, sliceText) {
    const { repository, job, signal, run } = context;
    const { plan, count, progress } = batch;
    repository.recordGenerationActivity({ job, source: 'combat-initializer', stage: 'combat-batch', detail: 'Updating combat state…' });
    const endCombat = payload.combatProgress.endCombat;
    const retryTurn = Boolean(payload.combatProgress.retryTurn && plan.slice.length === 1 && plan.slice[0]?.role === 'player');
    const coverage = (endCombat || retryTurn)
        ? { completed: plan.slice, omittedBeforeLast: [], zeroMatchedWithHeadings: false }
        : analyzeBatchCoverage(plan.slice, sliceText, run.promptSnapshot);
    if (coverage.zeroMatchedWithHeadings || !coverage.completed.length) {
        paused('Combat batch did not resolve any assigned combatants.', 'COMBAT_INCOMPLETE_BATCH');
    }
    const completed = coverage.completed;
    const { operations, revision, xpAwards } = await executeStateTrackerJob({ ...context, sliceText, endCombat });
    signal?.throwIfAborted();
    if (revision !== batch.revision) paused('Tracker revision conflict.', 'COMBAT_CONFLICT');
    const last = completed.at(-1);
    const acted = [...(progress?.round === last.round ? progress.acted || [] : []),
        ...completed.filter(item => item.round === last.round).map(item => item.id)];
    const segment = job.payload?.combatGranted === count ? 1 : (progress?.segment || 0) + 1;
    const priorSlices = Array.isArray(progress?.slices) ? progress.slices : [];
    const sliceStart = Number.isInteger(progress?.currentSlice?.start)
        ? progress.currentSlice.start
        : (batch.prefix ? batch.prefix.length + 2 : 0);
    const sliceEntry = { index: count, start: sliceStart, end: payload.mes.length, label: batch.label || '' };
    const slices = [...priorSlices, sliceEntry];
    const nextProgress = { count: count + 1, batchSize: plan.batchSize, segment, cursor: last.id, round: last.round, acted,
        revision: revision + 1, length: payload.mes.length, slices };
    const nextPayload = {
        ...payload,
        combatProgress: (endCombat || retryTurn)
            ? { count: count + 1, batchSize: plan.batchSize, done: true, ...(retryTurn ? { retryTurn: true } : {}), revision: revision + 1, slices }
            : nextProgress,
    };
    nextPayload.combatProgress.xpAwards = [...progress?.xpAwards || [], ...xpAwards];
    commitNarratorTool(repository, {
        job, call: { id: 'batch-' + count, name: 'internal_combat_slice', arguments: JSON.stringify(endCombat ? { endCombat } : retryTurn ? { retryTurn } : completed) },
        combatCheckpoint: { revision, draftRevision: draft.revision, payload: nextPayload },
        renderResult: () => 'committed',
        trackerWrite(prior) {
            const next = { ...prior, ...Object.fromEntries(operations.map(op => [op.path, op.value])) };
            if (isCombatMemoActive(next.currentMemo)) {
                if (endCombat) paused('Unable to end combat.');
                next.combatSchedule = plan.schedule;
                if (retryTurn) {
                    nextProgress.done = true;
                } else {
                    if (coverage.omittedBeforeLast.length) {
                        const postUpdate = planCombat(next, run, progress || {});
                        if (!postUpdate) paused('Unable to reconcile initiative.');
                        const stillPending = coverage.omittedBeforeLast.filter(item =>
                            postUpdate.queue.some(q => q.id === item.id && q.round === item.round));
                        if (stillPending.length) {
                            paused('Combat batch skipped ' + stillPending.map(item => item.name).join(', ') + '.', 'COMBAT_INCOMPLETE_BATCH');
                        }
                    }
                    const remaining = planCombat(next, run, nextProgress);
                    if (!remaining) paused('Unable to reconcile initiative.');
                    const round = remaining.queue.length || remaining.stopped ? last.round : remaining.playerRound;
                    next.currentMemo = next.currentMemo.replace(/COMBAT ROUND\s+\d+/i, 'COMBAT ROUND ' + round);
                    nextProgress.done = plan.final && !remaining.queue.length;
                    if (remaining.queue[0]?.id === last.id && remaining.queue[0].round === last.round) paused('Initiative failed to advance.');
                    if (remaining.queue.length) {
                        nextPayload.mes = visibleBeat(payload.mes, false).trimEnd();
                        nextProgress.length = nextPayload.mes.length;
                        sliceEntry.end = nextPayload.mes.length;
                    }
                }
            } else nextProgress.done = plan.final;
            sliceEntry.trackerDisplay = {
                currentMemo: String(next.currentMemo || ''),
                combatDefeatedUi: Array.isArray(next.combatDefeatedUi) ? structuredClone(next.combatDefeatedUi) : [],
                combatSchedule: next.combatSchedule ? structuredClone(next.combatSchedule) : null,
            };
            return { next, paths: [...new Set([...operations.map(op => op.path), 'combatSchedule', 'currentMemo', 'memoActorBindings'])] };
        },
    });
    return nextPayload;
}
