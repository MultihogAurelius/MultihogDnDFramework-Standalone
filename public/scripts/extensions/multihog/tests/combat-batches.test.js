import { formatStartCombatToolResult, parseAndValidateTurnOrder, parseParticipantInitiativesFromMemo, rollCombatInitiative } from '../../../multihog/combat-tool-contract.js';
import { describe, expect, it } from 'vitest';
import { prepareBatch } from '../../../../../src/multihog/combat-chain.js';
import { composeNarratorMessages, completeCombatFooter } from '../../../multihog/prompt-snapshot.js';
import { planCombat, createSchedule, combatDirective } from '../../../multihog/combat-batches.js';

const run = { id: 'turn', assistantMessageId: 'message' };
function fixture(size, opening = true) {
    const names = Array.from({ length: size }, (_, i) => 'Raider ' + (i + 1));
    const entries = [{ role: 'enemies', members: names, total: 15 }, { role: 'player', members: ['Hero'], total: 12 }];
    return { currentMemo: ['[CHARACTER]', 'Hero: 12/12 HP', '[/CHARACTER]', '[COMBAT]', 'COMBAT ROUND 2',
        'Initiative/Turn Order: Raiders (15) -> Hero (12)', 'ENEMIES:', ...names.map(name => name + ': 3/3 HP'), '[/COMBAT]'].join('\n'),
    combatSchedule: createSchedule(entries, opening ? run.id : 'previous', 'message') };
}

describe('combat scheduling', () => {
    it.each([[1, true], [1, false], [4, true], [4, false]])('hands a player-first opening to the player without resolving the pending shot (size %i, CYOA %s)', (combatBatchSize, cyoaEnabled) => {
        const tracker = fixture(1);
        tracker.currentMemo = tracker.currentMemo.replace('ROUND 2', 'ROUND 1').replace('Raiders (15) -> Hero (12)', 'Hero (23) -> Raider 1 (13)');
        tracker.combatSchedule = createSchedule([
            { role: 'player', members: ['Hero'], total: 23 },
            { role: 'enemies', members: ['Raider 1'], total: 13 },
        ], run.id, 'message');
        const repository = { getComponent: () => ({ value: tracker, revision: 1 }), recordGenerationActivity() {} };
        const promptSnapshot = { components: { 'global-config': { value: { enabled: true, syspromptModules: { CYOA_mode: cyoaEnabled }, combatBatchSize } } } };
        const batch = prepareBatch(repository, { ...run, promptSnapshot }, {}, { payload: { mes: 'I fire an arrow.' } }, 0);
        expect(batch).toMatchObject({ closing: true, rolls: '', plan: { playerRound: 1, slice: [] } });
        expect(batch.instruction.content).toContain('No actions, rolls');
        if (cyoaEnabled) expect(batch.instruction.content).toContain('Offer choices');
        else expect(batch.instruction.content).not.toContain('Offer choices');
    });

    it('resolves the player alone before wrapping to the first enemy', () => {
        const tracker = fixture(1, false);
        const first = planCombat(tracker, run, { batchSize: 1 });
        expect(first.slice).toMatchObject([{ role: 'player', round: 2 }]);
        expect(combatDirective(first, 0)).toContain('No NPC turns');
        const last = planCombat(tracker, run, { batchSize: 1, count: 1, cursor: first.slice[0].id, round: 2 });
        expect(last.slice).toMatchObject([{ name: 'Raider 1', round: 3 }]);
        expect(combatDirective(last, 1)).toContain('Return control in round 3');
    });

    it('retains encounter history and restores older chat without mutating it', () => {
        const snapshot = { contributions: [{ kind: 'main', content: 'Rules' }], chat: { messages: [
            { id: 'old', payload: { mes: 'Old story' } },
            { id: 'start', payload: { mes: 'Fight begins' } },
            { id: 'new', payload: { mes: 'I parry', is_user: true } },
        ] } };
        const isolated = JSON.stringify(composeNarratorMessages(snapshot, { combatSchedule: { startMessageId: 'start', summary: 'The ambush' } }));
        expect(isolated).not.toContain('Old story');
        for (const text of ['Fight begins', 'I parry', 'The ambush']) expect(isolated).toContain(text);
        expect(JSON.stringify(composeNarratorMessages(snapshot))).toContain('Old story');
    });

    it('skips dead enemies but schedules a dramatic boss death save', () => {
        const tracker = fixture(3);
        tracker.currentMemo = tracker.currentMemo.replaceAll('3/3 HP', '0/3 HP').replace('Raider 2: 0/3 HP', 'Raider 2: 0/3 HP\nBoss Death Saves: Yes');
        expect(planCombat(tracker, run).queue).toMatchObject([{ name: 'Raider 2', type: 'death save only' }]);
    });

    it.each([1, 3, 10, 24])('uses a frozen batch size of %i for gating, slicing and prompt totals', size => {
        const configured = { ...run, promptSnapshot: { components: { 'global-config': { value: { combatBatchSize: size } } } } };
        expect(planCombat(fixture(size), configured).final).toBe(true);
        const plan = planCombat(fixture(size + 1), configured);
        expect(plan.slice).toHaveLength(size);
        expect(combatDirective(plan, 0)).toContain('BATCH 1/2');
        expect(combatDirective(plan, 0)).toContain('**⚔ Name**');
        expect(planCombat(fixture(25), run, { batchSize: size }).slice).toHaveLength(size);
    });

    it('repairs a missing final footer once with player data and the last known location', () => {
        const snapshot = { chat: { messages: [
            { is_user: false, mes: '*(Status: 102/126 HP) | (XP: 100000/120000) | (Location: Karrow Ford, Silt Road)*\n*Level 12 | 01:00 AM, Day 1*' },
            { is_user: true, mes: 'Attack' },
        ] } };
        const memo = '[CHARACTER]\nIanthe: 102/126 HP\n[/CHARACTER]\n[XP]\nLevel: 12 | XP: 100000/120000\n[/XP]\n[TIME]\nCurrent Time: 02:00 AM, Day 1\n[/TIME]';
        const reply = 'Bull charges.\n<choices>Attack</choices>';
        const fixed = completeCombatFooter(snapshot, memo, reply);
        expect(fixed).toBe(reply + '\n\n*(Status: 102/126 HP) | (XP: 100000/120000) | (Location: Karrow Ford, Silt Road)*\n*Level 12 | 02:00 AM, Day 1*');
        expect(completeCombatFooter(snapshot, memo, fixed)).toBe(fixed);
        expect(completeCombatFooter(snapshot, '', reply)).toBe(reply);
        // Falls back to prior footer XP/Level when memo lacks [XP].
        const noXpMemo = '[CHARACTER]\nIanthe: 102/126 HP\n[/CHARACTER]\n[TIME]\nCurrent Time: 02:00 AM, Day 1\n[/TIME]';
        expect(completeCombatFooter(snapshot, noXpMemo, reply)).toBe(fixed);
        // Works without XP anywhere by emitting Status + Location and time.
        const noXpSnapshot = { chat: { messages: [
            { is_user: false, mes: '*(Location: Karrow Ford, Silt Road)*' },
            { is_user: true, mes: 'Attack' },
        ] } };
        expect(completeCombatFooter(noXpSnapshot, noXpMemo, reply)).toBe(
            reply + '\n\n*(Status: 102/126 HP) | (Location: Karrow Ford, Silt Road)*\n*02:00 AM, Day 1*',
        );
        // Appends Location on a partial retry_turn footer missing Location.
        expect(completeCombatFooter(noXpSnapshot, noXpMemo, 'Blocked.\n*(Status: 102/126 HP)*', { retryTurn: true }))
            .toBe('Blocked.\n*(Status: 102/126 HP)*\n*(Location: Karrow Ford, Silt Road)*');
        snapshot.components = { 'global-config': { value: { syspromptModules: { end_of_output_footer: false } } } };
        expect(completeCombatFooter(snapshot, memo, reply)).toBe(reply);
    });

    it('instructs player-slice <retry_turn/> to keep the current Location in the normal footer', () => {
        const tracker = fixture(1, false);
        const first = planCombat(tracker, run, { batchSize: 1 });
        const directive = combatDirective(first, 0);
        expect(directive).toContain('<retry_turn/>');
        expect(directive).toContain('normal footer (keeping the current Location)');
    });

    it.each([0, 1, 4, 5, 7, 12, 13, 18, 36, 37])('bounds %i actors', size => {
        const plan = planCombat(fixture(size), run);
        expect(plan.queue).toHaveLength(size);
        expect(plan.slice).toHaveLength(Math.min(1, size));
        expect(plan.final).toBe(size <= 1);
    });

    it('wraps within a slice and preserves mandatory checks', () => {
        const tracker = fixture(7, false);
        tracker.combatSchedule.actors.push({ id: 'party', role: 'party', name: 'Sera', total: 5 });
        tracker.currentMemo += '\n[PARTY]\nSera: 0/10 HP\n[/PARTY]';
        tracker.currentMemo = tracker.currentMemo.replace('Raider 1: 3/3 HP', 'Raider 1: ? HP');
        const plan = planCombat(tracker, run, { batchSize: 4 });
        expect(plan.slice[0]).toMatchObject({ name: 'Sera', round: 2, type: 'death save only' });
        expect(plan.slice[1]).toMatchObject({ name: 'Raider 1', round: 3, type: 'act' });
        expect(combatDirective(plan, 0)).toContain('Do NOT');
        expect(combatDirective(plan, 0)).not.toContain('Raider 4');
        tracker.currentMemo = tracker.currentMemo.replace('Raider 6: 3/3 HP', 'Raider 6: 0/3 HP | Status: Dead');
        const next = planCombat(tracker, run, { batchSize: 4, cursor: plan.slice.at(-1).id, round: 3 });
        expect(next.queue.map(item => item.name)).toEqual(['Raider 4', 'Raider 5', 'Raider 7']);
        expect(combatDirective(next, 1)).toContain('updated CYOA');
    });

    it('recovers unambiguous groups and rejects missing player boundaries and mixed scores', () => {
        const tracker = fixture(7);
        delete tracker.combatSchedule;
        const plan = planCombat(tracker, run);
        expect(plan.slice).toMatchObject([{ role: 'player' }]);
        expect(plan.queue).toHaveLength(8);
        expect(planCombat(tracker, run, { batchSize: 4 }).queue).toHaveLength(7);
        const mixed = { currentMemo: tracker.currentMemo.replace('Raiders (15) -> Hero (12)', 'Raiders -> Hero (12)') };
        expect(planCombat(mixed, run)).toBeNull();
        tracker.currentMemo = tracker.currentMemo.replace('Hero (12)', 'Missing (12)');
        expect(planCombat(tracker, run)).toBeNull();
    });

    it('stops at incapacitation and distinguishes duplicate slots', () => {
        const tracker = fixture(8);
        tracker.combatSchedule.actors[1].name = 'Raider 1';
        tracker.currentMemo = tracker.currentMemo.replace('Raider 2:', 'Raider 1:');
        expect(new Set(planCombat(tracker, run).queue.map(item => item.id)).size).toBe(8);
        tracker.currentMemo = tracker.currentMemo.replace('12/12 HP', '0/12 HP');
        expect(planCombat(tracker, run).queue).toEqual([]);
    });
});

it('uses the same custom sheets for both initiative modes and batching', () => {
    const currentMemo = '[character]\nName: Mara\nHP: 18/18\nInitiative: +5\nSaves: Ref +1\n[/character]\n'
        + '[party]\nName: Ivo\nHP: 12/12\nInitiative: +2\n[/party]\n'
        + '[COMBAT]\nInitiative/Turn Order: Ivo (18) -> Mara (15) -> Wolf (9)\nENEMIES:\nWolf: 7/7 HP\n[/COMBAT]';
    const { all } = parseParticipantInitiativesFromMemo(currentMemo);
    expect(all).toEqual([{ name: 'Mara', mod: 5, role: 'player' }, { name: 'Ivo', mod: 2, role: 'party' }]);
    expect(planCombat({ currentMemo }, run).schedule.actors.map(actor => actor.name)).toEqual(['Ivo', 'Mara', 'Wolf']);
    expect(planCombat({ currentMemo: currentMemo.replace('18/18', '0/18') }, run).stopped).toBe(true);
    const namesakes = currentMemo.replace('Name: Ivo', 'Ivo (Scout): 10/10 HP\nAttributes: DEX 16 (+3)\nName: Ivo (Mage)');
    const participants = parseParticipantInitiativesFromMemo(namesakes);
    expect(participants.party.map(actor => [actor.name, actor.mod])).toEqual([['Ivo (Scout)', 3], ['Ivo (Mage)', 2]]);
    expect(parseAndValidateTurnOrder('[COMBAT]\nInitiative/Turn Order: Ivo (Scout) -> Mara -> Ivo (Mage)\n[/COMBAT]',
        { partyParticipants: participants.all }).ok).toBe(true);
});

it('reports missing modifiers separately from an explicit zero', () => {
    const { all } = parseParticipantInitiativesFromMemo('[CHARACTER]Name: Mara\nInitiative: +0[/CHARACTER]\n[PARTY]Name: Ivo[/PARTY]');
    const { entries } = rollCombatInitiative([], all, { rollDie: () => 10 });
    const report = formatStartCombatToolResult({ entries, combatBlock: '' });
    expect(report).toContain('Ivo used +0');
    expect(report).not.toContain('Mara used +0');
});
