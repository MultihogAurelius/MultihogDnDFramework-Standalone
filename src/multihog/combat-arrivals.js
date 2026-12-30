import { encounterSchedule, planCombat } from '../../public/scripts/multihog/combat-batches.js';
import { extractCombatBlock, isUnsafeCombatantName, rollCombatInitiative } from '../../public/scripts/multihog/combat-tool-contract.js';
import { parseCombatants, parseCombatSideHeader } from '../../public/scripts/extensions/multihog/src/state/combat-persistence.js';

export function occupiedNames(tracker) {
    return new Set([
        ...parseCombatants(extractCombatBlock(tracker.currentMemo)).map(card => card.name),
        ...(tracker.combatSchedule?.actors || []).map(actor => actor.name),
        ...(tracker.combatDefeatedUi || []).map(card => card.name),
    ].map(name => name?.toLowerCase()));
}

// Stock (d20 + Ref) mode only: keep original lines (including annotations and defeated actors omitted from the order).
// Insert after existing ties, preserving every old actor ID, including the batch cursor.
export function insertCombatants(tracker, run, entities, party, rollDie, memo = tracker.currentMemo) {
    const schedule = encounterSchedule(tracker, run, party);
    const blocks = [...memo.matchAll(/\[COMBAT\]([\s\S]*?)\[\/COMBAT\]/gi)];
    if (!Array.isArray(schedule?.actors) || !Array.isArray(schedule.entries) || blocks.length !== 1 || memo.match(/\[\/?COMBAT\]/gi)?.length !== 2) return null;
    const block = blocks[0][0];
    const newline = block.includes('\r\n') ? '\r\n' : '\n';
    const lines = block.split(/\r?\n/);
    if (!/^\[COMBAT\]\s*$/i.test(lines[0]) || !/^\s*\[\/COMBAT\]$/i.test(lines.at(-1))) return null;
    const positions = test => lines.flatMap((line, index) => test(line) ? [index] : []);
    const order = positions(line => /^\s*Initiative\/Turn Order:/i.test(line));
    const allies = positions(line => parseCombatSideHeader(line) === 'allies');
    const enemies = positions(line => parseCombatSideHeader(line) === 'enemies');
    if (order.length !== 1 || enemies.length !== 1 || allies.length > 1 || allies[0] < enemies[0] || order[0] >= enemies[0]) return null;
    const orderLine = lines[order[0]];
    const tokens = orderLine.slice(orderLine.indexOf(':') + 1).split('->');
    const totals = tokens.map(token => Number(token.trim().match(/\(([+-]?\d+(?:\.\d+)?)\)$/)?.[1]));
    if (totals.some((total, i) => !Number.isFinite(total) || Math.abs(total) > Number.MAX_SAFE_INTEGER || total > totals[i - 1])) return null;

    const occupied = occupiedNames(tracker);
    for (const token of tokens) occupied.add(token.trim().replace(/\s*\([+-]?\d+(?:\.\d+)?\)$/, '').toLowerCase());
    for (const { name } of [...entities, ...party]) {
        if (occupied.has(name.toLowerCase()) || isUnsafeCombatantName(name)) return null;
        occupied.add(name.toLowerCase());
    }
    const { entries } = rollCombatInitiative(entities, party, { rollDie });
    const actors = [...schedule.actors];
    for (const entry of entries) {
        const index = totals.findIndex(total => total < entry.total);
        const at = index < 0 ? totals.length : index;
        const trailing = at === tokens.length ? '' : ' ';
        if (!trailing) tokens[at - 1] += ' ';
        tokens.splice(at, 0, ' ' + entry.label + ' (' + entry.total + ')' + trailing);
        totals.splice(at, 0, entry.total);
        actors.push({ id: 'added-' + actors.length, role: entry.role, name: entry.label, total: entry.total });
    }
    lines[order[0]] = orderLine.slice(0, orderLine.indexOf(':') + 1) + tokens.join('->');
    const additions = side => entities.filter(entity => entity.side === side).flatMap(entity => entity.lines);
    lines.splice(allies[0] ?? lines.length - 1, 0, ...additions('enemies'));
    const friendly = additions('allies');
    if (friendly.length) lines.splice(-1, 0, ...(!allies.length ? ['NON-PARTY ALLIES:'] : []), ...friendly);

    const descending = (a, b) => b.total - a.total;
    const combatBlock = lines.join(newline);
    const currentMemo = memo.replace(block, () => combatBlock);
    const combatSchedule = { ...schedule, actors: actors.sort(descending), entries: [...schedule.entries, ...entries].sort(descending) };
    const plan = planCombat({ currentMemo, combatSchedule }, run);
    if (!plan) return null;
    return { currentMemo, combatSchedule: plan.schedule, combatBlock, entries };
}

/** Merge newcomers and an LLM-authored updated turn order into an active combat block. */
export function insertCombatantsWithOrder(tracker, run, entities, orderResult, memo = tracker.currentMemo, joiningParty = []) {
    const schedule = encounterSchedule(tracker, run, joiningParty);
    const blocks = [...memo.matchAll(/\[COMBAT\]([\s\S]*?)\[\/COMBAT\]/gi)];
    if (!Array.isArray(schedule?.actors) || blocks.length !== 1 || memo.match(/\[\/?COMBAT\]/gi)?.length !== 2) return null;
    const block = blocks[0][0];
    const newline = block.includes('\r\n') ? '\r\n' : '\n';
    const lines = block.split(/\r?\n/);
    if (!/^\[COMBAT\]\s*$/i.test(lines[0]) || !/^\s*\[\/COMBAT\]$/i.test(lines.at(-1))) return null;
    const positions = test => lines.flatMap((line, index) => test(line) ? [index] : []);
    const order = positions(line => /^\s*Initiative(?:\s*\/\s*turn order)?\s*:/i.test(line));
    const allies = positions(line => parseCombatSideHeader(line) === 'allies');
    const enemies = positions(line => parseCombatSideHeader(line) === 'enemies');
    if (order.length !== 1 || enemies.length !== 1 || allies.length > 1 || allies[0] < enemies[0] || order[0] >= enemies[0]) return null;
    if (entities.some(entity => isUnsafeCombatantName(entity.name))) return null;

    lines[order[0]] = orderResult.orderLine;
    const additions = side => entities.filter(entity => entity.side === side).flatMap(entity => entity.lines);
    const newEnemies = additions('enemies');
    if (newEnemies.length) lines.splice(allies[0] ?? lines.length - 1, 0, ...newEnemies);
    const friendly = additions('allies');
    if (friendly.length) lines.splice(-1, 0, ...(!allies.length ? ['NON-PARTY ALLIES:'] : []), ...friendly);

    const existingByKey = new Map(schedule.actors.map(actor => [`${actor.role}:${actor.name.toLowerCase()}`, actor]));
    let nextId = schedule.actors.length;
    const updatedActors = orderResult.entries.map(entry => {
        const key = `${entry.role}:${entry.label.toLowerCase()}`;
        const existing = existingByKey.get(key);
        if (existing) {
            existingByKey.delete(key);
            return { ...existing, total: entry.total };
        }
        return { id: 'added-' + (nextId++), role: entry.role, name: entry.label, total: entry.total };
    });
    // Preserve defeated/omitted actors still in schedule so cursor history stays valid.
    for (const remaining of existingByKey.values()) {
        updatedActors.push(remaining);
    }

    const descending = (a, b) => b.total - a.total;
    const combatBlock = lines.join(newline);
    const currentMemo = memo.replace(block, () => combatBlock);
    const combatSchedule = {
        ...schedule,
        actors: updatedActors.sort(descending),
        entries: orderResult.entries.slice().sort(descending),
    };
    const plan = planCombat({ currentMemo, combatSchedule }, run);
    if (!plan) return null;
    return { currentMemo, combatSchedule: plan.schedule, combatBlock, entries: orderResult.entries };
}
