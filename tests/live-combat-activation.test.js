import { describe, expect, test } from '@jest/globals';

import {
    applyLiveCombatActivation,
    composeNarratorMessages,
    mergeSnapshotSettings,
} from '../public/scripts/multihog/prompt-snapshot.js';
import { transformBaseSectionContent } from '../public/scripts/multihog/prompt-sections.js';

const PRE_COMBAT_MEMO = '[TIME]\nCurrent Time: 08:00 AM, Day 1\n[/TIME]\n[CHARACTER]\nRambo: 23/23 HP\n[/CHARACTER]';
const COMBAT_MEMO = `${PRE_COMBAT_MEMO}\n[COMBAT]\nCOMBAT ROUND 1\nENEMIES:\nWarrior Bug One: 26/26 HP\nAtt/def: Claws (1 attack, +5) | Chitinous Carapace (AC: 14)\n[/COMBAT]`;

function frozenSnapshot(configValue = {}) {
    const snapshot = {
        mode: 'append',
        components: {
            tracker: { value: { currentMemo: PRE_COMBAT_MEMO } },
            'campaign-config': { value: { rngEnabled: true, diceFunctionTool: true, ...configValue } },
        },
        chat: { messages: [{ payload: { is_user: true, mes: 'Begin.' } }] },
        startCombatTool: { type: 'function', function: { name: 'start_combat' } },
    };
    // Build the frozen managed-main exactly the way the snapshot job would have:
    // the rng_system transform evaluated against the pre-combat memo.
    const settings = mergeSnapshotSettings(snapshot);
    const rngSection = transformBaseSectionContent('rng_system', 'base rng inner', settings);
    snapshot.managedMain = `<constraints>\nCore rules\n</constraints>\n\n${rngSection}`;
    snapshot.contributions = [
        { kind: 'managed-main', content: snapshot.managedMain },
        { kind: 'memo', content: `PREAMBLE\n\n## TRACKER STATE 0 (Current)\n${PRE_COMBAT_MEMO}` },
    ];
    return snapshot;
}

function liveTracker(memo = COMBAT_MEMO) {
    return { currentMemo: memo, combatSchedule: { summary: 'Ambush at the wire.', startMessageId: 'm1' } };
}

function systemText(messages) {
    return messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
}

function userText(messages) {
    return messages.filter(message => message.role === 'user').map(message => message.content).join('\n');
}

describe('applyLiveCombatActivation', () => {
    test('switches the frozen pre-combat rng_system to the combat attack-vs-AC roll format', () => {
        const frozen = frozenSnapshot();
        expect(frozen.managedMain).toContain('Output the DC, roll, and success/failure in parentheses');
        expect(frozen.managedMain).not.toContain('ROLL FORMAT');

        const patched = applyLiveCombatActivation(frozen, liveTracker());
        expect(patched).not.toBe(frozen);
        expect(patched.managedMain).toContain('ROLL FORMAT (strict)');
        expect(patched.managedMain).toContain('vs AC 14');
        expect(patched.managedMain).not.toContain('Output the DC, roll, and success/failure in parentheses');

        const mainContribution = patched.contributions.find(item => item.kind === 'managed-main');
        expect(mainContribution.content).toContain('ROLL FORMAT (strict)');
        expect(mainContribution.content).toContain('vs AC 14');
    });

    test('refreshes the memo contribution and tracker component from the live tracker', () => {
        const frozen = frozenSnapshot();
        const patched = applyLiveCombatActivation(frozen, liveTracker());
        expect(patched.components.tracker.value.currentMemo).toBe(COMBAT_MEMO);
        const memo = patched.contributions.find(item => item.kind === 'memo');
        expect(memo.content).toContain('## TRACKER STATE 0 (Current)');
        expect(memo.content).toContain('[COMBAT]');
        expect(memo.content).toContain('Warrior Bug One');
    });

    test('drops start_combat from the patched copy so the tool hint is not re-advertised', () => {
        const frozen = frozenSnapshot();
        // Without a combat schedule the frozen snapshot advertises the start_combat hint.
        expect(systemText(composeNarratorMessages(frozen, { combatSchedule: null })))
            .toContain('When calling start_combat');

        const patched = applyLiveCombatActivation(frozen, liveTracker());
        expect(patched.startCombatTool).toBeUndefined();
        const system = systemText(composeNarratorMessages(patched, { combatSchedule: null }));
        expect(system).toContain('vs AC 14');
        expect(system).not.toContain('When calling start_combat');

        // The frozen snapshot is untouched.
        expect(frozen.startCombatTool).toBeDefined();
        expect(frozen.managedMain).toContain('Output the DC, roll');
        expect(frozen.components.tracker.value.currentMemo).toBe(PRE_COMBAT_MEMO);
        expect(frozen.contributions.find(item => item.kind === 'memo').content).not.toContain('Warrior Bug One');
    });

    test('composes combat instructions end-to-end through composeNarratorMessages', () => {
        const frozen = frozenSnapshot();
        expect(systemText(composeNarratorMessages(frozen, {}))).toContain('Output the DC, roll');

        const patched = applyLiveCombatActivation(frozen, liveTracker());
        const messages = composeNarratorMessages(patched, { combatSchedule: liveTracker().combatSchedule });
        const system = systemText(messages);
        expect(system).toContain('ROLL FORMAT (strict)');
        expect(system).toContain('vs AC 14');
        expect(userText(messages)).toContain('Warrior Bug One');
    });

    test('returns the snapshot unchanged when the live tracker is not in combat', () => {
        const frozen = frozenSnapshot();
        expect(applyLiveCombatActivation(frozen, { currentMemo: PRE_COMBAT_MEMO })).toBe(frozen);
        expect(applyLiveCombatActivation(frozen, {})).toBe(frozen);
        expect(applyLiveCombatActivation(frozen, null)).toBe(frozen);
    });

    test('returns the snapshot unchanged when the frozen memo already had combat active', () => {
        const frozen = frozenSnapshot();
        frozen.components.tracker.value.currentMemo = COMBAT_MEMO;
        const live = liveTracker(`${COMBAT_MEMO}\nWarrior Bug One: 19/26 HP`);
        expect(applyLiveCombatActivation(frozen, live)).toBe(frozen);
    });

    test('leaves custom RNG guidance untouched while still refreshing memo and tools', () => {
        const frozen = frozenSnapshot();
        // Inject a custom RNG profile after building the fixture so the frozen
        // managed-main keeps a hand-written custom guidance section.
        frozen.components['campaign-config'].value.customRng = { policy: 'custom' };
        frozen.managedMain = '<rng_system>\ncustom guidance text\n</rng_system>';
        frozen.contributions = [
            { kind: 'managed-main', content: frozen.managedMain },
            { kind: 'memo', content: 'OLD MEMO' },
        ];
        const patched = applyLiveCombatActivation(frozen, liveTracker());
        expect(patched).not.toBe(frozen);
        expect(patched.managedMain).toBe('<rng_system>\ncustom guidance text\n</rng_system>');
        expect(patched.contributions.find(item => item.kind === 'managed-main').content).toBe(frozen.managedMain);
        expect(patched.contributions.find(item => item.kind === 'memo').content).toContain('Warrior Bug One');
        expect(patched.startCombatTool).toBeUndefined();
    });

    test('leaves the rng_system section untouched when RNG is disabled', () => {
        const frozen = frozenSnapshot({ rngEnabled: false });
        const before = frozen.managedMain;
        const patched = applyLiveCombatActivation(frozen, liveTracker());
        expect(patched).not.toBe(frozen);
        expect(patched.managedMain).toBe(before);
        expect(patched.contributions.find(item => item.kind === 'memo').content).toContain('Warrior Bug One');
    });

    test('switches from dice-tool DC rolls to the d100 queue text in hybrid d100 mode', () => {
        const frozen = frozenSnapshot({ diceD100Mode: true });
        expect(frozen.managedMain).toContain('Output the DC, roll');
        const patched = applyLiveCombatActivation(frozen, liveTracker());
        expect(patched.managedMain).toContain('RNG_QUEUE_d100');
        expect(patched.managedMain).not.toContain('Output the DC, roll');
    });

    test('handles snapshots without frozen contributions via the managedMain string', () => {
        const frozen = frozenSnapshot();
        delete frozen.contributions;
        const patched = applyLiveCombatActivation(frozen, liveTracker());
        expect(patched.managedMain).toContain('ROLL FORMAT (strict)');
        expect(patched.managedMain).toContain('vs AC 14');
        // composeNarratorMessages falls back to recomposing contributions from the
        // patched components, which now carry the live combat memo.
        const messages = composeNarratorMessages(patched, { combatSchedule: liveTracker().combatSchedule });
        expect(userText(messages)).toContain('Warrior Bug One');
    });
});
