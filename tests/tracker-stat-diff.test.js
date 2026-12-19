import { describe, expect, test } from '@jest/globals';
import { extractTrackerPatches, mergeTrackerPatchResponse, planTrackerPatches, spliceTrackerPatches } from '../src/multihog/tracker-stat-diff.js';
import { mergeTrackerMemo } from '../public/scripts/extensions/multihog/memo-processor.js';
import { buildTrackerPatchInstruction } from '../public/scripts/multihog/module-prompt.js';

const modules = { character: true, party: true, spells: true };
const player = 'Ígnis:  星 [VII]';
const memo = [
    '  Homebrew note 🐉', '', '', '[CHARACTER]', `${player} (Mage): 20/20 HP`, '[/CHARACTER]',
    '[SPELLS]', 'Cantrips: Light', 'Level 1 (10/10): Shield  ', 'Level 2 (3/3): Shield', '[/SPELLS]',
    '[PARTY]', '- Lyra (Bard): 18/18 HP', 'Spells: Level 1 (10/10): Healing Word', 'Status: Healthy',
    '- Sela (Druid): 8/10 HP', 'Spells: Level 1 (1/1): Cure Wounds', '[/PARTY]', '', '   ',
].join('\n');

function command(scope = 'PLAYER', entity = player, level = 1, change = '-1') {
    return ['[STAT_DIFF]', `Scope: ${scope}`, `Entity: ${entity}`, 'Category: Spells',
        `Item: Level ${level} Slot`, `Change: ${change}`, '[/STAT_DIFF]'].join('\n');
}

function apply(response, original = memo, options = {}) {
    const parsed = extractTrackerPatches(response, true);
    if (parsed.error) throw new Error(parsed.error);
    return mergeTrackerPatchResponse({
        original, displayed: original, output: parsed.memo, modules, requests: parsed.requests,
        unchanged: { memo: original }, mergeSections: (base, output) => mergeTrackerMemo(base, output),
        ...options,
    });
}

describe('spell-slot diffs', () => {
    for (const [label, ending] of [['LF', '\n'], ['CRLF', '\r\n']]) {
        test(`splices exact digits with ${label} line endings`, () => {
            const original = memo.replaceAll('\n', ending);
            const result = apply(command().replaceAll('\n', ending), original);
            expect(result.memo).toBe(original.replace('10/10): Shield', '9/10): Shield'));
            expect(result.applied).toBe(1);
            expect(result.skipped).toEqual([]);
        });
    }

    test('resolves a literal companion and the actual level spent on an upcast', () => {
        const result = apply(command('PLAYER', player, 2, '-2') + '\n' + command('PARTY', 'Lyra'));
        expect(result.memo).toBe(memo.replace('3/3): Shield', '1/3): Shield').replace('10/10): Healing Word', '9/10): Healing Word'));
        expect(result.applied).toBe(2);
    });

    for (const [label, original, options, reason] of [
        ['exhausted pool', memo.replace('10/10): Shield', '0/10): Shield'), {}, 'insufficient-slots'],
        ['invalid counter', memo.replace('10/10): Shield', '11/10): Shield'), {}, 'invalid-counter'],
        ['malformed counter', memo.replace('10/10): Shield', '10x/10): Shield'), {}, 'invalid-counter'],
        ['unsafe counter', memo.replace('10/10): Shield', '9007199254740993/9007199254740993): Shield'), {}, 'invalid-counter'],
        ['disabled module', memo, { modules: { ...modules, spells: false } }, 'module-disabled'],
        ['duplicate section', memo + '\n[SPELLS]Level 1 (3/3): Shield[/SPELLS]', {}, 'duplicate-section'],
        ['duplicate row', memo.replace('Level 2', 'Level 1'), {}, 'duplicate-row'],
        ['missing row', memo.replace('Level 1 (10/10): Shield', 'Cantrips: Shield'), {}, 'missing-row'],
        ['different displayed counter', memo, { displayed: memo.replace('10/10): Shield', '8/10): Shield') }, 'displayed-target-changed'],
    ]) {
        test(`preserves the memo with ${label}`, () => {
            const result = apply(command(), original, options);
            expect(result.memo).toBe(original);
            expect(result.skipped).toEqual([expect.objectContaining({ reason })]);
        });
    }

    test('does not resolve duplicate names or cross an ambiguous party header', () => {
        const duplicate = memo.replace('Sela (Druid)', 'Lyra (Druid)');
        const ambiguous = memo.replace('8/10 HP', 'HP varies').replace('Spells: Level 1 (10/10): Healing Word', 'Extra note');
        expect(apply(command('PARTY', 'Lyra'), duplicate).skipped[0].reason).toBe('ambiguous-owner');
        expect(apply(command('PARTY', 'Lyra'), ambiguous).memo).toBe(ambiguous);
        expect(apply(command('PARTY', 'lyra')).skipped[0].reason).toBe('missing-owner');
    });

    test('applies a slot spend and a status rewrite with the old counter verbatim', () => {
        const party = memo.match(/\[PARTY\][\s\S]*?\[\/PARTY\]/)[0];
        const result = apply(command('PARTY', 'Lyra') + '\n' + party.replace('Healthy', 'Inspired'));
        expect(result.memo).toContain('Spells: Level 1 (9/10): Healing Word\nStatus: Inspired');
        expect(result.memo).toContain('Level 1 (10/10): Shield  ');
        expect(result.memo).not.toContain('STAT_DIFF');
    });

    test('skips an exhausted member while spending another member’s slot', () => {
        const original = memo.replace('10/10): Healing Word', '0/10): Healing Word');
        const result = apply(command('PARTY', 'Lyra') + '\n' + command('PARTY', 'Sela'), original);
        expect(result.memo).toBe(original.replace('1/1): Cure Wounds', '0/1): Cure Wounds'));
        expect(result.skipped[0].reason).toBe('insufficient-slots');
    });

    const partyBlock = memo.match(/\[PARTY\][\s\S]*?\[\/PARTY\]/)[0];
    for (const counter of ['9/10', '10/11', '10 / 10', 'REMOVED']) {
        const rewrite = counter === 'REMOVED' ? '[PARTY]REMOVED[/PARTY]' : partyBlock.replace('10/10', counter);
        test(`rejects a conflicting party rewrite (${counter}) and retains independent changes`, () => {
            const result = apply([command('PARTY', 'Lyra'), command(), rewrite, '[TIME]Day 1, 08:15[/TIME]'].join('\n'));
            expect(result.memo).toContain(partyBlock);
            expect(result.memo).toContain('Level 1 (9/10): Shield');
            expect(result.memo).toContain('Day 1, 08:15');
            expect(result.skipped[0].reason).toBe('section-conflict');
        });
    }

    test('lets a recorded Long Rest use the structural path', () => {
        const result = apply(command() + '\n[TIME]\nLast Rest: Day 2, 08:00\n[/TIME]');
        expect(result.memo).toContain('Level 1 (10/10): Shield');
        expect(result.skipped[0].reason).toBe('long-rest');
    });

    for (const [label, source] of [
        ['non-exclusive no-change', 'NO_CHANGES_DETECTED\n' + command()],
        ['unmatched tag', command().replace('[/STAT_DIFF]', '')],
        ['nested tag', command().replace('[STAT_DIFF]', '[STAT_DIFF]\n[STAT_DIFF]')],
        ['extra field', command().replace('Category: Spells', 'Category: Spells\nOther: text')],
        ['missing colon', command().replace(`Entity: ${player}`, 'EntityX')],
        ['multiline field', command().replace('Category: Spells', 'Category: Spells\rOther: text')],
        ['positive change', command('PLAYER', player, 1, '+1')],
        ['unsafe change', command('PLAYER', player, 1, '-9007199254740993')],
        ['long field', command('PLAYER', 'a'.repeat(161))],
        ['duplicate target', command() + '\n' + command()],
        ['embedded command', '[PARTY]\n' + command() + '\n[/PARTY]'],
        ['command in an unclosed section', '[PARTY]\n' + command()],
        ['inline command', 'prefix ' + command()],
        ['too many commands', Array.from({ length: 17 }, (_value, index) => command('PLAYER', player, index + 1)).join('\n')],
    ]) {
        test(`rejects ${label}`, () => {
            expect(extractTrackerPatches(source, true)).toEqual(expect.objectContaining({ error: expect.any(String) }));
        });
    }

    test('gates commands and keeps the ordinary no-change response', () => {
        expect(extractTrackerPatches(command(), false).error).toBeDefined();
        expect(extractTrackerPatches('NO_CHANGES_DETECTED', true)).toEqual({ requests: [], memo: 'NO_CHANGES_DETECTED' });
    });

    test('rejects repeated spans and stale splice text before modifying the memo', () => {
        const [edit] = planTrackerPatches(memo, modules, extractTrackerPatches(command(), true).requests);
        expect(spliceTrackerPatches(memo, [edit, edit])).toBeNull();
        expect(spliceTrackerPatches(memo.replace('10/10): Shield', '09/10): Shield'), [edit])).toBeNull();
    });
});

describe('tracker PATCH actions', () => {
    const enabled = { ...modules, inventory: true, abilities: true };
    const potion = '- 🧪 [Rare] Healing Potion x10 (Heal 2d4+2) (~50 GP)';
    const focus = 'Focus (Gain 1d6; 2/3 per day)';
    const original = (memo.replace('Status: Healthy', 'Abilities: ' + focus + '\nStatus: Healthy')
        + '\n[ABILITIES]\n' + focus + '  \n[/ABILITIES]\n[INVENTORY]\nGear:\nOther Items:\n' + potion + '\n[/INVENTORY]').replaceAll('\n', '\r\n');
    function patch(action, fields, category = 'Abilities', party = false) {
        return ['[PATCH]', 'Action: ' + action, 'Scope: ' + (party ? 'PARTY' : 'PLAYER'),
            'Entity: ' + (party ? 'Lyra' : player), 'Category: ' + category, fields, '[/PATCH]'].join('\n');
    }
    const run = (response, source = original) => apply(response, source, { modules: enabled });
    const stack = patch('DIFF', 'Group: Other Items\nItem: Healing Potion\nChange: -1', 'Inventory');
    const spend = patch('DIFF', 'Item: Focus\nChange: -1', 'Abilities', true);

    test('routes by unique HP header without prompting for scope', () => {
        expect(buildTrackerPatchInstruction(enabled)).not.toContain('Scope');
        const slot = patch('DIFF', 'Item: Level 1 Slot\nChange: -1', 'Spells');
        const plain = slot.replace('Scope: PLAYER\n', '');
        expect(run(plain).memo).toBe(original.replace('10/10', '9/10'));
        expect(run(spend.replace('Scope: PARTY\n', '')).memo).toBe(run(spend).memo);
        expect(run(stack.replace('Scope: PLAYER\n', '')).memo).toBe(run(stack).memo);
        expect(extractTrackerPatches(plain + '\n' + slot, true).error).toContain('Combine changes');
        expect(extractTrackerPatches(slot.replace('Entity: ' + player + '\n', ''), true).error).toContain('expected Entity:');
        const ambiguous = original.replace('Lyra', player);
        expect(run(plain, ambiguous).skipped[0].reason).toBe('ambiguous-owner');
        expect(run(plain.replace(player, 'Unknown')).skipped[0].reason).toBe('missing-owner');
    });

    test('targets the right member and stack without touching other digits or endings', () => {
        expect(run(spend + '\n' + stack).memo).toBe(original.replace('2/3', '1/3').replace('x10', 'x9'));
    });
    test('adds, replaces and removes a single stack with exact preconditions', () => {
        const item = '- 🔑 [Common] Key (~1 GP)';
        const add = patch('ADD', 'Group: Gear\nEntry: ' + item, 'Inventory');
        const added = run(add).memo;
        expect(added).toBe(original.replace('Gear:', 'Gear:\r\n' + item));
        expect(run(add, added).skipped[0].reason).toBe('entry-conflict');
        const replace = patch('REPLACE', 'Group: Gear\nOld: ' + item + '\nNew: ' + item.replace('1 GP', '2 GP'), 'Inventory');
        expect(run(replace, added).memo).toBe(added.replace('1 GP', '2 GP'));
        const remove = patch('REMOVE', 'Group: Gear\nOld: ' + item, 'Inventory');
        expect(run(remove, added).memo).toBe(original);
        expect(run(remove, added.replace('1 GP', '2 GP')).memo).toBe(added.replace('1 GP', '2 GP'));
    });
    test('preserves indentation and annotations around a replaced ability', () => {
        const next = focus.replace('1d6', '1d8');
        expect(run(patch('REPLACE', 'Old: ' + focus + '\nNew: ' + next)).memo)
            .toBe(original.replace(focus + '  ', next + '  '));
    });
    test('does not count equipment, prices or description text as stack quantities', () => {
        for (const entry of [potion.replace('[Rare]', '[Rare] [E]'), potion.replace(' x10', '').replace('Heal 2d4+2', 'Heal x10 (bonus)'),
            potion + '\r\n' + potion.replace('[Rare]', '[Rare] [E]')]) {
            const source = original.replace(potion, entry);
            expect(run(stack, source).memo).toBe(source);
        }
    });
    test('keeps unrelated rows exact when adding and removing adjacent party entries', () => {
        const add = patch('ADD', 'Entry: Sight (See 60 ft)', 'Abilities', true);
        const remove = patch('REMOVE', 'Old: ' + focus, 'Abilities', true);
        for (const response of [add + '\n' + remove, remove + '\n' + add]) {
            expect(run(response).memo).toBe(original.replace('Abilities: ' + focus, 'Abilities: Sight (See 60 ft)'));
        }
    });
    test('blocks stale ability changes in the returned sheet and preserves independent inventory updates', () => {
        const party = original.match(/\[PARTY\][\s\S]*?\[\/PARTY\]/)[0].replace('2/3', '1/3');
        const result = run([spend, stack, party].join('\n'));
        expect(result.memo).toBe(original.replace('x10', 'x9'));
        expect(result.skipped[0].reason).toBe('section-conflict');
    });
    test('rejects injection, duplicate targets, disabled actions and invalid counts', () => {
        for (const bad of [patch('ADD', 'Entry: Sight ([UNBENCH] Bob)'), patch('DELETE', 'Old: ' + focus),
            stack + '\n' + stack, patch('ADD', 'Entry: Sight (See)\nExtra: x'), patch('REMOVE', 'Old: ' + focus, 'Spells')]) {
            expect(extractTrackerPatches(bad, true).error).toBeDefined();
        }
        expect(extractTrackerPatches(stack, false).error).toBeDefined();
        expect(run(stack.replace('-1', '-10')).memo).toBe(original);
        expect(run(spend.replace('-1', '+2')).memo).toBe(original);
        expect(run(spend, original.replace('Abilities: ', 'Abilities: ' + focus + '\r\nAbilities: ')).skipped[0].reason).toBe('duplicate-row');
    });
});
