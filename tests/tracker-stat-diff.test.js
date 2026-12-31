import { describe, expect, test } from '@jest/globals';
import { extractTrackerPatches, hasTrackerPatchCollision, mergeTrackerPatchResponse, planTrackerPatches, spliceTrackerPatches } from '../src/multihog/tracker-stat-diff.js';
import { mergeTrackerMemo } from '../public/scripts/extensions/multihog/memo-processor.js';
import { buildModulesInstructionText, buildTrackerPatchInstruction } from '../public/scripts/multihog/module-prompt.js';

test('offers EXACT for enabled custom modules even without a standard sheet', () => {
    const text = buildModulesInstructionText({
        modules: { character: true }, stockPrompts: { character: 'Hero' },
        gameSystems: [{ customFieldTag: 'MANA' }],
        customFields: [
            { enabled: true, tag: 'mana', prompt: 'Track spell points.' },
            { enabled: true, tag: 'Debt' },
            { enabled: false, tag: 'Hidden' },
        ],
    });
    expect(text).toContain('[CHARACTER]: Hero');
    expect(text).toContain('[MANA] (custom): Track spell points.');
    expect(text).toContain('[DEBT] (custom)');
    expect(text).not.toContain('[HIDDEN]');
    const prompt = buildTrackerPatchInstruction({}, [{ enabled: true, tag: 'mana' }]);
    expect(prompt).toContain('Action: EXACT');
    expect(prompt).toContain('Section: MANA');
    expect(prompt).not.toContain('Entity: Exact name');
});

describe('format-independent EXACT patches', () => {
    const card = '[CHARACTER]\r\nManny (Private Investigator)\r\nHP: 11/11\r\n  FP: 11/11  \r\nGear: .38 (shots 6/6) | Knife\r\n[/CHARACTER]';
    const custom = '[MANA]\n| Fire | 3 |\n[/MANA]';
    const original = card + '\n' + custom;
    const customFields = [{ tag: 'mana', enabled: true }];
    const exact = (section, old, next) => `[PATCH]\nAction: EXACT\nGroup ID: turn\nSection: ${section}\nOld: ${old}\nNew: ${next}\n[/PATCH]`;
    const fatigue = exact('CHARACTER', 'FP: 11/11', 'FP: 9/11');
    const mana = exact('MANA', '| Fire | 3 |', '| Fire | 2 |');
    function apply(commands, options = {}) {
        const parsed = extractTrackerPatches(commands.join('\n'), true);
        expect(parsed.error).toBeUndefined();
        return mergeTrackerPatchResponse({ original, displayed: original, modules: { character: true }, customFields,
            output: '', requests: parsed.requests, unchanged: { memo: original }, ...options });
    }

    test('matches only contiguous unique context for all three operations', () => {
        const sheet = '[MANA]\r\nA\r\n  Pool  \r\nFull\r\nB\r\nPool\r\nFull\r\n[/MANA]';
        const run = (...commands) => apply(commands, { original: sheet, displayed: sheet, unchanged: { memo: sheet } });
        const patch = (owner, action, body) => `[PATCH]\nAction: ${action}\nSection: MANA\nContext: ${owner}\nContext: Pool\n${body}\n[/PATCH]`;
        const change = patch('B', 'EXACT', 'Old: Full\nNew: Empty');
        const remove = patch('A', 'DELETE', 'Old: Full');
        const insert = patch('B', 'INSERT', 'After: Full\nNew: Ice');
        expect(run(change, remove).memo).toBe(sheet.replace('Full\r\nB', 'B').replace('Full', 'Empty'));
        expect(run(insert).memo).toBe(sheet.replace('Full\r\n[', 'Full\r\nIce\r\n['));
        for (const bad of [change.replace('Context: B\n', ''), change.replace('Context: Pool\n', ''), change.replace('Context: B', 'Context: C')]) {
            expect(run(bad).applied).toBe(0);
        }
        expect(run(insert, insert.replace('Context: B', 'Context: Full\nContext: B')).invalid).toBe(true);
    });

    test('inserts and deletes linked lines without normalizing adjacent text', () => {
        const insert = '[PATCH]\nAction: INSERT\nGroup ID: turn\nSection: CHARACTER\nAfter: FP: 11/11\nNew: Heat: 3\n[/PATCH]';
        const remove = '[PATCH]\nAction: DELETE\nGroup ID: turn\nSection: MANA\nOld: | Fire | 3 |\n[/PATCH]';
        expect(apply([insert, remove]).memo).toBe(original.replace('11/11  \r\n', '11/11  \r\n  Heat: 3\r\n').replace('| Fire | 3 |\n', ''));
        expect(apply([insert, remove.replace('Fire', 'Ice')]).memo).toBe(original);
        expect(apply([insert.replace('Heat: 3', '[/CHARACTER]')]).memo).toBe(original);
    });

    test('preserves unrelated bytes and formatting across card and custom sections', () => {
        const result = apply([fatigue, mana, exact('CHARACTER', 'Gear: .38 (shots 6/6) | Knife', 'Gear: .38 (shots 5/6) | Knife')]);
        expect(result.applied).toBe(3);
        expect(result.memo).toBe(original.replace('FP: 11', 'FP: 9').replace('shots 6', 'shots 5').replace('Fire | 3', 'Fire | 2'));
        expect(apply([mana], { modules: {} }).applied).toBe(1);
    });
    test('rejects ambiguity, stale context, disabled sections and partial matches', () => {
        for (const changed of [original + '\n' + custom, original.replace('3 |', '3 |\n| Fire | 3 |'), original.replace('3 |', '4 |')]) {
            expect(apply([mana], { original: changed }).applied).toBe(0);
        }
        expect(apply([mana], { displayed: card }).applied).toBe(0);
        expect(apply([mana], { output: custom.replace('3 |', '4 |') }).applied).toBe(0);
        expect(apply([fatigue, mana], { customFields: [] }).memo).toBe(original);
        expect(apply([exact('CHARACTER', '11/11', '9/11')]).applied).toBe(0);
        expect(apply([exact('CHARACTER', 'HP: 11/11', '[/CHARACTER]')]).applied).toBe(0);
        expect(extractTrackerPatches(fatigue, false, true).error).toBeTruthy();
    });

    test('normalizes bracketed section names and skips no-op EXACT patches', () => {
        const bracketed = exact('[CHARACTER]', 'FP: 11/11', 'FP: 9/11');
        const spaced = exact('[ MANA ]', '| Fire | 3 |', '| Fire | 2 |');
        const noop = exact('CHARACTER', 'HP: 11/11', 'HP: 11/11');
        const result = apply([bracketed, spaced, noop]);
        expect(result.applied).toBe(2);
        expect(result.memo).toBe(original.replace('FP: 11', 'FP: 9').replace('Fire | 3', 'Fire | 2'));

        const onlyNoop = extractTrackerPatches(noop, true);
        expect(onlyNoop.error).toBeUndefined();
        expect(onlyNoop.requests).toEqual([]);
        expect(onlyNoop.memo).toBe('');

        expect(extractTrackerPatches(exact('[]', 'FP: 11/11', 'FP: 9/11'), true).error).toContain('bare section name');
        expect(extractTrackerPatches(exact('CH[AR]', 'FP: 11/11', 'FP: 9/11'), true).error).toContain('bare section name');
        expect(extractTrackerPatches(fatigue + '\n' + fatigue, true).error).toContain('bare section name');
    });
});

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

test('XP accepts positive awards only on eligible turns and coexists with sheet patches', () => {
    const award = '[PATCH]\nAction: XP\nEntity: PARTY\nCategory: XP\nItem: Discovery\nChange: +50\n[/PATCH]';
    expect(extractTrackerPatches(award, true).error).toBeTruthy();
    expect(extractTrackerPatches(award, false, true).requests).toMatchObject([{ category: 'XP', change: 50 }]);
    expect(extractTrackerPatches(award.replace('+50', '50'), false, true).requests).toMatchObject([{ category: 'XP', change: 50 }]);
    expect(extractTrackerPatches(award.replace('+50', '+1,500'), false, true).requests).toMatchObject([{ category: 'XP', change: 1500 }]);
    expect(extractTrackerPatches(award.replace('+50', '1,500'), false, true).requests).toMatchObject([{ category: 'XP', change: 1500 }]);
    expect(extractTrackerPatches(command() + '\n' + award, true, true).requests).toHaveLength(2);
    for (const change of ['-50', '+0', '0', '+1,50', '+9007199254740992']) {
        expect(extractTrackerPatches(award.replace('+50', change), true, true).error).toBeTruthy();
    }
});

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

    test('ignores repeated and nested notes while preserving every other character', () => {
        const note = '(🐺 senses (hearing)) (extra; detail)';
        const source = original.replace(focus, 'Focus ' + note + ' (gain (1d6); 2 / 3 per day) (custom)')
            .replace('Level 1 (10/10)', 'Level 1 ' + note + ' (10/10) (prepared)')
            .replace('Potion x10', 'Potion ' + note + ' x10')
            .replace('Status: Healthy', 'Combat: Total AC 15 ' + note + '\r\nStatus: Healthy');
        const slot = patch('DIFF', 'Item: Level 1 Slot\nChange: -1', 'Spells');
        const ac = patch('DIFF', 'Item: Total AC\nChange: +1', 'Combat', true);
        expect(run([spend, stack, slot, ac].join('\n'), source).memo).toBe(source
            .replace('2 / 3', '1 / 3').replace('x10', 'x9').replace('10/10', '9/10').replace('AC 15', 'AC 16'));
        const ambiguous = source.replace('2 / 3', '1/2; 2 / 3');
        expect(run(spend, ambiguous).memo).toBe(ambiguous);
        const passive = original.replace(focus, 'Focus (1/2 damage from cold)');
        expect(run(spend, passive).memo).toBe(passive);
        const active = original.replace('Status: Healthy', 'Status: (+) Focus ' + note);
        const duplicate = patch('ADD', 'Entry: (+) Focus (1m)', 'Status', true);
        expect(run(duplicate, active).skipped[0].reason).toBe('entry-conflict');
    });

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

    test('offers just three memo operations', () => {
        const prompt = buildTrackerPatchInstruction(enabled);
        expect(prompt.match(/Action: [A-Z]+/g)).toEqual(['Action: EXACT', 'Action: INSERT', 'Action: DELETE']);
        expect(prompt).not.toMatch(/Category:|Entity:|DIFF/);
    });

    test('reports patch number, target, offending line, and multiple errors within retry bounds', () => {
        const attempt1 = [
            '[PATCH]', 'Action: DIFF', 'Entity: Ignis', 'Category: Status',
            'REMOVE: (+) Bardic Inspiration (+1d6 to one attack roll, ability check, or saving throw, 10m)', '[/PATCH]',
            '[PATCH]', 'Action: DIFF', 'Entity: Liora Reed', 'Category: Abilities',
            'Item: Bardic Inspiration', 'Change: -1', '[/PATCH]',
        ].join('\n');
        const err1 = extractTrackerPatches(attempt1, true).error;
        expect(err1).toContain('PATCH #1 (Ignis / Status)');
        expect(err1).toContain('expected Item: after Category:');
        expect(err1).toContain('Got "REMOVE:');
        expect(err1).toContain('Set Action: REMOVE instead of Action: DIFF.');
        expect(err1).not.toContain('PATCH #2');

        const attempt2 = [
            '[PATCH]', 'Action: REMOVE', 'Entity: Ignis', 'Category: Status',
            'Old: (+) Bardic Inspiration (+1d6 to one attack roll, ability check, or saving throw, 10m)', '[/PATCH]',
            '[PATCH]', 'Action: DIFF', 'Entity: Liora Reed', 'Category: Abilities',
            'Item: Bardic Inspiration', 'Change: 1/3 per long rest', '[/PATCH]',
        ].join('\n');
        const err2 = extractTrackerPatches(attempt2, true).error;
        expect(err2).toContain('PATCH #2 (Liora Reed / Abilities)');
        expect(err2).toContain('Invalid PATCH change "1/3 per long rest"');

        const attempt3 = [
            '[PATCH]', 'Action: DIFF', 'Entity: Ignis', 'Category: Status',
            'REMOVE: (+) Bardic Inspiration (+1d6 to one attack roll, ability check, or saving throw, 10m)', '[/PATCH]',
            '[PATCH]', 'Action: DIFF', 'Entity: Liora Reed', 'Category: Abilities',
            'REPLACE: Bardic Inspiration (Grant an ally 1d6; 2/3 per long rest)',
            'New: Bardic Inspiration (Grant an ally 1d6; 1/3 per long rest)', '[/PATCH]',
        ].join('\n');
        const err3 = extractTrackerPatches(attempt3, true).error;
        expect(err3).toContain('PATCH #1 (Ignis / Status)');
        expect(err3).toContain('PATCH #2 (Liora Reed / Abilities)');
        expect(err3).toContain('Set Action: REPLACE instead of Action: DIFF.');
        expect(err3.length).toBeLessThanOrEqual(1000);

        const statusDiff = ['[PATCH]', 'Action: DIFF', 'Entity: Ignis', 'Category: Status', 'Item: Mage Armor', 'Change: -1', '[/PATCH]'].join('\n');
        expect(extractTrackerPatches(statusDiff, true).error).toContain('Use Action: ADD, REMOVE, or REPLACE for Status patches (not DIFF).');

        const manyBad = Array.from({ length: 6 }, (_, i) =>
            ['[PATCH]', 'Action: DIFF', `Entity: Hero ${i + 1}`, 'Category: Abilities', 'Item: Focus', 'Change: bad', '[/PATCH]'].join('\n'),
        ).join('\n');
        const manyErr = extractTrackerPatches(manyBad, true).error;
        expect(manyErr.split('\n')).toHaveLength(4);
        expect(manyErr.length).toBeLessThanOrEqual(1000);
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

    test('hasTrackerPatchCollision flags enabled PATCH/STAT_DIFF modules and ignores disabled ones', () => {
        expect(hasTrackerPatchCollision('', [{ tag: 'PATCH', enabled: false }])).toBe(false);
        expect(hasTrackerPatchCollision('', [{ tag: 'STAT_DIFF', enabled: false }])).toBe(false);
        expect(hasTrackerPatchCollision('', [{ tag: 'PATCH', enabled: true }])).toBe(true);
        expect(hasTrackerPatchCollision('', [{ tag: 'STAT_DIFF' }])).toBe(true);
        expect(hasTrackerPatchCollision('[PATCH]\nfoo\n[/PATCH]', [{ tag: 'PATCH', enabled: false }])).toBe(true);
    });
});
