import { extractCombatBlock, combatRoster, stripTrailingUnitIndex, pluralizeGroupName } from './combat-tool-contract.js';
import { parseCombatants, isResolvedCombatantStatusLine, enemyDiesAtZero } from '../extensions/multihog/src/state/combat-persistence.js';

import { combatBatchSize } from './combat-settings.js';
export { COMBAT_BATCH_SIZE } from './combat-settings.js';
export const MAX_COMBAT_SLICES = 6;

export function createSchedule(entries, encounterId, startMessageId) {
    return { encounterId, startMessageId, entries, actors: entries.flatMap((entry, slot) =>
        entry.members.map((name, index) => ({ id: slot + '-' + index, name, role: entry.role, total: entry.total }))) };
}

function roster(memo) {
    return [
        ...combatRoster(memo).filter(card => card.role === 'player' || !card.lines.some(isResolvedCombatantStatusLine)),
        ...parseCombatants(extractCombatBlock(memo)).map(card => ({ ...card, role: card.side })),
    ];
}

function legacy(memo, cards, run) {
    const order = extractCombatBlock(memo)?.match(/Initiative\/Turn Order:\s*(.+)/i)?.[1];
    if (!order) return null;
    const entries = [];
    const remaining = new Set(cards);
    const tokens = order.split(/\s*(?:->|→)\s*/).map(token => token.trim()).filter(Boolean);
    if (!tokens.length) return null;
    let scoredCount = 0;
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const match = token.match(/^(.+?)\s*\(([+-]?\d+(?:\.\d+)?)\)$/);
        if (match) scoredCount++;
        const label = (match ? match[1] : token).trim();
        const total = match ? Number(match[2]) : (tokens.length - i) * 10;
        const members = cards.filter(({ name }) => name === label ||
            (stripTrailingUnitIndex(name) !== name && pluralizeGroupName(stripTrailingUnitIndex(name)) === label));
        if (!members.length || members.some(card => !remaining.delete(card) || card.role !== members[0].role)
            || new Set(members.map(card => card.name)).size !== members.length) return null;
        entries.push({ label, role: members[0].role, members: members.map(card => card.name), total });
    }
    if (scoredCount > 0 && scoredCount < tokens.length) return null;
    return remaining.size ? null : createSchedule(entries, 'legacy-' + run.id, run.assistantMessageId);
}

export function encounterSchedule(tracker, run, joiningParty) {
    const memo = tracker.currentMemo || '';
    if (tracker.combatSchedule) return tracker.combatSchedule;
    const existing = roster(memo).filter(card => card.role !== 'party' || !joiningParty.some(member => member.name === card.name));
    return legacy(memo, existing, run);
}

function action(card) {
    if (!card || card.lines.some(isResolvedCombatantStatusLine)) return null;
    const body = card.lines.join('\n');
    const hp = body.match(/:\s*(-?[\d,]+)(?:\/[\d,?]+)?\s*HP\b/i);
    const health = hp ?? body.match(/^\s*HP\s*:\s*(-?[\d,]+)(?=\/|\s|$)/im);
    if ((health && Number(health[1].replaceAll(',', '')) <= 0) || /Status:\s*dying\b/i.test(body)) return enemyDiesAtZero(card) ? null : 'death save only';
    if (/Status:[^|\n]*(?:incapacitated|unconscious|paralyzed|stunned)/i.test(body)) return 'recovery check only';
    return 'act';
}

export function planCombat(tracker, run, progress = {}) {
    const batchSize = combatBatchSize(progress.batchSize ?? run.promptSnapshot?.components?.['global-config']?.value?.combatBatchSize);
    const memo = tracker.currentMemo || '';
    const cards = roster(memo);
    const schedule = tracker.combatSchedule || legacy(memo, cards, run);
    if (!Array.isArray(schedule?.actors) || schedule.actors.some(actor => !actor?.id || !actor.name || !Number.isFinite(actor.total))
        || new Set(schedule.actors.map(actor => actor.id)).size !== schedule.actors.length) return null;
    const actors = schedule.actors.map(actor => actor.role === 'player' && cards[0]?.role === 'player'
        ? { ...actor, name: cards[0].name } : actor);
    const available = cards.slice();
    const live = new Map();
    for (const actor of actors) {
        const index = available.findIndex(card => card.role === actor.role && card.name === actor.name);
        if (index >= 0) live.set(actor.id, available.splice(index, 1)[0]);
    }
    // Only admit reinforcements with an explicit initiative position.
    for (const card of available) {
        const token = extractCombatBlock(memo)?.split('Initiative/Turn Order:')[1]?.split('\n')[0]
            .split('->').map(value => value.trim()).find(value => value.startsWith(card.name + ' ('));
        const roll = token?.match(/\(([+-]?\d+(?:\.\d+)?)\)$/);
        if (!roll) return null;
        const actor = { name: card.name, role: card.role, total: Number(roll[1]), id: 'added-' + actors.length };
        actors.push(actor);
        live.set(actor.id, card);
    }
    actors.sort((a, b) => b.total - a.total);
    const player = actors.find(actor => actor.role === 'player');
    if (!player || actors.filter(actor => actor.role === 'player').length !== 1 || !live.has(player.id)) return null;
    const opening = schedule.encounterId === run.id;
    const cursor = progress.cursor ?? (opening ? null : player.id);
    const start = cursor === null ? 0 : actors.findIndex(actor => actor.id === cursor) + 1;
    if (cursor !== null && !start) return null;
    let round = progress.round ?? (Number(extractCombatBlock(memo)?.match(/COMBAT ROUND\s+(\d+)/i)?.[1]) || 1);
    const queue = [];
    const stopped = action(live.get(player.id)) !== 'act' || !cards.some(card => card.role === 'enemies' && action(card));
    if (batchSize === 1 && !opening && !progress.count && progress.cursor == null && !stopped) {
        queue.push({ ...player, round, type: 'resolve the submitted player action once' });
    }
    for (let i = start; i < start + actors.length; i++) {
        if (i === actors.length) round++;
        const actor = actors[i % actors.length];
        if (actor.id === player.id) break;
        const type = action(live.get(actor.id));
        if (type && !stopped && !(round === progress.round && progress.acted?.includes(actor.id))) {
            queue.push({ ...actor, round, type });
        }
    }
    return { schedule: { ...schedule, actors }, queue, opening, stopped, playerRound: round,
        batchSize, totalRemaining: Math.ceil(queue.length / batchSize),
        slice: queue.slice(0, batchSize), final: queue.length <= batchSize };
}

export const DEFAULT_COMBAT_DEATH_RULE = 'Enemies die immediately at 0 HP without death saves unless explicitly marked "Boss Death Saves: Yes".';

export function combatDirective(plan, count, deathRule = DEFAULT_COMBAT_DEATH_RULE, { cyoaEnabled = true } = {}) {
    if (!plan?.slice?.length) {
        return cyoaEnabled
            ? 'Closing beat only. No actions, rolls, new mechanical changes or repeated events. Offer choices only if the player can act.'
            : 'Closing beat only. No actions, rolls, new mechanical changes or repeated events.';
    }
    const resolvedDeathRule = String(deathRule ?? DEFAULT_COMBAT_DEATH_RULE).trim();
    const retryLine = cyoaEnabled
        ? 'Resolve ONLY the submitted player action and immediate consequences. No NPC turns. Do not invent further player decisions. If the action cannot be attempted (out of range, unsafe/blocked path, unavailable item/resource, or requires player input) and the player’s turn is NOT spent, explain why, put <retry_turn/> on its own line, and give updated CYOA options and the normal footer (keeping the current Location) so control returns immediately to the player without running NPC turns. This overrides the no-footer/no-CYOA limit below.'
        : 'Resolve ONLY the submitted player action and immediate consequences. No NPC turns. Do not invent further player decisions. If the action cannot be attempted (out of range, unsafe/blocked path, unavailable item/resource, or requires player input) and the player’s turn is NOT spent, explain why, put <retry_turn/> on its own line, and give the normal footer (keeping the current Location) so control returns immediately to the player without running NPC turns. This overrides the no-footer limit below.';
    const endCombatLine = cyoaEnabled
        ? 'If combat ends, immediately skip ALL remaining turns, even the entire list. Narrate the outcome, then put <end_combat/> on its own line and give normal noncombat choices and footer. This overrides all batch limits below. Never fill turns with standby actions or HP recaps.'
        : 'If combat ends, immediately skip ALL remaining turns, even the entire list. Narrate the outcome, then put <end_combat/> on its own line and give the normal footer. This overrides all batch limits below. Never fill turns with standby actions or HP recaps.';
    const closingLine = plan.final
        ? (cyoaEnabled ? 'Return control in round ' + plan.playerRound + '. Present updated CYOA options if appropriate.' : 'Return control in round ' + plan.playerRound + '.')
        : (cyoaEnabled
            ? 'End on the final assigned action or its immediate consequence. No summary, transition, closing remark or footer. Do NOT advance to the player or output CYOA options.'
            : 'End on the final assigned action or its immediate consequence. No summary, transition, closing remark or footer. Do NOT advance to the player.');
    return [
        'COMBAT BATCH ' + (count + 1) + '/' + (count + plan.totalRemaining) + ' overrides normal combat instructions.',
        plan.batchSize === 1
            ? plan.slice[0].role === 'player'
                ? retryLine
                : 'Resolve only the named combatant. Do not replay or invent a player action or take another combatant’s turn.'
            : count || plan.opening ? 'Do not replay the player action.' : 'Resolve the submitted player action once before these turns.',
        ...(resolvedDeathRule ? [resolvedDeathRule] : []),
        'Before the first NPC and after each action, check whether combat is over. Honor an explicit exit from combat mode, successful escape, surrender, or no remaining active opposition. A failed escape alone does not end combat.',
        endCombatLine,
        'Only while combat continues, resolve ONLY these actors in order, observing round boundaries exactly once. Allow reactions. Skip newly defeated actors. Stop for incapacitation or required player input.',
        'Never mention batches, count who has acted or is waiting, or recap initiative progress. Continue directly with the action.',
        'Start each turn actually narrated (including a submitted player action) with **⚔ Name** in its own paragraph, blank line before and after. Replace Name with the exact actor name from initiative. No headings for targets, reactions, skipped turns or choices.',
        ...plan.slice.map(item => 'Round ' + item.round + ' | ' + item.name + ' | ' + item.type),
        closingLine,
    ].join('\n');
}
