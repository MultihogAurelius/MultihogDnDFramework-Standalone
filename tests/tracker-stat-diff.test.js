import { describe, expect, test } from '@jest/globals';
import { extractStatDiffs, mergeSpellSlotResponse, planSpellSlotDiffs, spliceSpellSlotDiffs } from '../src/multihog/tracker-stat-diff.js';
import { mergeTrackerMemo } from '../public/scripts/extensions/multihog/memo-processor.js';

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
    const parsed = extractStatDiffs(response, true);
    if (parsed.error) throw new Error(parsed.error);
    return mergeSpellSlotResponse({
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
            expect(extractStatDiffs(source, true)).toEqual(expect.objectContaining({ error: expect.any(String) }));
        });
    }

    test('gates commands and keeps the ordinary no-change response', () => {
        expect(extractStatDiffs(command(), false).error).toBeDefined();
        expect(extractStatDiffs('NO_CHANGES_DETECTED', true)).toEqual({ requests: [], memo: 'NO_CHANGES_DETECTED' });
    });

    test('rejects repeated spans and stale splice text before modifying the memo', () => {
        const [edit] = planSpellSlotDiffs(memo, modules, extractStatDiffs(command(), true).requests);
        expect(spliceSpellSlotDiffs(memo, [edit, edit])).toBeNull();
        expect(spliceSpellSlotDiffs(memo.replace('10/10): Shield', '09/10): Shield'), [edit])).toBeNull();
    });
});
