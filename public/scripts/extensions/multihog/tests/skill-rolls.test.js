import { describe, expect, it } from 'vitest';
import { matchRollEnd, parseCombatRoll, parseCustomRoll, parseSkillRoll } from '../../../multihog/skill-rolls.js';

describe('GM skill roll presentation', () => {
    it('counts meeting the DC as a success', () => {
        expect(parseSkillRoll('(Perception: DC 14)', '(Roll: 5 + 9 = 14)')).toMatchObject({ success: true, total: '14' });
    });

    it('keeps natural die highlights independent of the total', () => {
        expect(parseSkillRoll('(Sleight of Hand: DC 20)', '(Roll: 20 - 1 = 19)')).toMatchObject({ die: '20', success: false });
        expect(parseSkillRoll('(Rune-lore: DC 10)', '(Roll: 1 + 9 = 10)')).toMatchObject({ die: '1', success: true });
    });

    it('accepts [Roll]/[Mod] labels and trailing verdicts on separate roll lines', () => {
        expect(parseSkillRoll('(Beast-Tongue: DC 10)', '(Roll: 1 [Roll] + 2 [Mod] = 3)')).toMatchObject({
            label: 'Beast-Tongue', target: 'DC 10', die: '1', formula: '1 + 2 =', total: '3', success: false,
        });
        expect(parseSkillRoll('(Investigation: DC 15)', '(Roll: 10 + 0 = 10 — failure)')).toMatchObject({
            label: 'Investigation', target: 'DC 15', die: '10', formula: '10 + 0 =', total: '10', success: false,
        });
        expect(parseSkillRoll('(Will save: DC 14)', '(Roll: 7 + 3 = 10 — failure)')).toMatchObject({
            label: 'Will save', target: 'DC 14', die: '7', formula: '7 + 3 =', total: '10', success: false,
        });
        expect(parseSkillRoll('(Will save: DC 14)', '(Roll: 7 + 3 = 10 — success)')).toMatchObject({
            success: false,
        });
    });

    it('accepts optional context notes after the DC on the check line', () => {
        expect(parseSkillRoll('(Survival: DC 16, fog and trampled peat)', '(Roll: 3 + 4 = 7)')).toEqual({
            label: 'Survival', target: 'DC 16', die: '3', formula: '3 + 4 =', total: '7', success: false, attack: false,
        });
        expect(parseSkillRoll('(Investigation: DC 15 — hurried search)', '(Roll: 12 + 3 = 15)')).toMatchObject({
            label: 'Investigation', target: 'DC 15', total: '15', success: true,
        });
    });

    it.each(['(Roll: 21 + 0 = 21)', '(Roll: 3 + 2 = 6)', '(Roll: 12)', '(Roll: 5 + 9 = 14) prose'])('leaves %s untouched', roll => {
        expect(parseSkillRoll('(Perception: DC 14)', roll)).toBeNull();
    });
});

describe('GM combat roll presentation', () => {
    it.each([
        ['13 [Roll] + 9 [Mod] = 22 vs AC 15', true],
        ['10 [Roll] - 2 [Mod] = 8 vs AC 8', true],
        ['8 [Roll] + 3 [Mod] = 11 vs AC 12', false],
        ['1 [Roll] + 15 [Mod] = 16 vs AC 12', false],
        ['20 [Roll] + 0 [Mod] = 20 vs AC 25', true],
        ['11 [Roll] + 9 [Mod] = 20 vs AC 15; disadvantage rolls: 11/11', true],
        ['19 [Roll] + 4 [Mod] = 23 vs AC 15; advantage rolls: 19/10', true],
        ['18 [Roll] + 4 [Mod] + 1 [Death-Tithe] = 23 vs AC 13 — hit', true],
        ['10 [Roll] + 4 [Mod] - 2 [Cover] = 12 vs AC 13 — miss', false],
        ['5 [Roll] + 4 [Mod] + 2 [Bless] = 11 vs AC 15 — hit', false],
        ['12 / 20 [Roll — disadvantage, take 12] + 7 [Mod] = 19 vs AC 14', true],
    ])('displays attack %s', (roll, success) => {
        expect(parseCombatRoll(`(Attack: ${roll})`)).toMatchObject({ label: 'Attack', success });
    });

    it('preserves extra attack modifier labels in the rendered formula', () => {
        expect(parseCombatRoll('(Attack: 18 [Roll] + 4 [Mod] + 1 [Death-Tithe] = 23 vs AC 13 — hit)')).toEqual({
            label: 'Attack',
            die: '18',
            total: '23',
            success: true,
            attack: true,
            target: 'AC 13',
            formula: '18 + 4 + 1 [Death-Tithe] =',
        });
        expect(parseCombatRoll('(Attack: 12 / 20 [Roll — disadvantage, take 12] + 7 [Mod] = 19 vs AC 14)')).toEqual({
            label: 'Attack',
            die: '12',
            total: '19',
            success: true,
            attack: true,
            target: 'AC 14',
            formula: '12 / 20 [disadvantage, take 12] + 7 =',
        });
        expect(parseCombatRoll('(Attack: 17 [Roll] + 7 [Mod, including Road Rustle] = 24 vs AC 16)')).toEqual({
            label: 'Attack',
            die: '17',
            total: '24',
            success: true,
            attack: true,
            target: 'AC 16',
            formula: '17 + 7 [including Road Rustle] =',
        });
        expect(parseCombatRoll('(Attack: 17 [Roll] + 5 [Mod] + 2 Road Rustle = 24 vs AC 16)')).toEqual({
            label: 'Attack',
            die: '17',
            total: '24',
            success: true,
            attack: true,
            target: 'AC 16',
            formula: '17 + 5 + 2 [Road Rustle] =',
        });
    });

    it('preserves trailing notes and unbracketed labels on damage rolls', () => {
        expect(parseCombatRoll('(Damage: 2d6 → 5 + 3 = 8 precision — Mara threatens the cutpurse)')).toEqual({
            label: 'Damage',
            formula: '2d6 → 5 + 3 =',
            total: '8',
            type: 'precision',
            note: '— Mara threatens the cutpurse',
        });
        expect(parseCombatRoll('(Damage: 2d6 + 4 → 4 + 1 + 4 = 9 piercing; critical)')).toEqual({
            label: 'Damage',
            formula: '2d6 + 4 → 4 + 1 + 4 =',
            total: '9',
            type: 'piercing',
            note: '; critical',
        });
        expect(parseCombatRoll('(Damage: d6 + 4 + 2d6 Sneak Attack → 3 + 4 + 2 + 4 = 13 piercing)')).toEqual({
            label: 'Damage',
            formula: 'd6 + 4 + 2d6 Sneak Attack → 3 + 4 + 2 + 4 =',
            total: '13',
            type: 'piercing',
        });
        expect(parseCombatRoll('(Damage: d8 + 3 + 2 Road Rustle → 1 + 3 + 2 = 6 slashing; Ford’s Stamina −4 → 2 slashing)')).toEqual({
            label: 'Damage',
            formula: 'd8 + 3 + 2 Road Rustle → 1 + 3 + 2 =',
            total: '6',
            type: 'slashing',
            note: '; Ford’s Stamina −4 → 2 slashing',
        });
        expect(parseCombatRoll('(Damage: d8 + 2d6 Death-Tithe - 1 → 4 + 3 + 2 - 1 = 8 slashing)')).toEqual({
            label: 'Damage',
            formula: 'd8 + 2d6 Death-Tithe - 1 → 4 + 3 + 2 - 1 =',
            total: '8',
            type: 'slashing',
        });
    });

    it('parses inline parenthetical die breakdowns in damage rolls', () => {
        expect(parseCombatRoll('(Damage: 2d10 (2 + 2) + 3 → 7 piercing)')).toEqual({
            label: 'Damage',
            formula: '2d10 (2 + 2) + 3 →',
            total: '7',
            type: 'piercing',
        });
        expect(parseCombatRoll('(Damage: 2d8 (4 + 4) + 1 → 9 piercing)')).toEqual({
            label: 'Damage',
            formula: '2d8 (4 + 4) + 1 →',
            total: '9',
            type: 'piercing',
        });
        expect(parseCombatRoll('(Damage: 2d6 (3 + 4) → 7 fire)')).toEqual({
            label: 'Damage',
            formula: '2d6 (3 + 4) →',
            total: '7',
            type: 'fire',
        });
    });

    it.each([
        '(Damage: 2d10 (2 + 2) + 3 → 8 piercing)',   // sum mismatch: 2+2+3=7 ≠ 8
        '(Damage: 2d10 (2 + 2) + 3 → 7)',             // missing damage type
        '(Damage: 2d10 (2 + 2) + → 7 piercing)',      // dangling modifier
        '(Damage: 2d10 () + 3 → 7 piercing)',         // empty parens
    ])('leaves %s untouched', text => {
        expect(parseCombatRoll(text)).toBeNull();
    });

    it('parses single-line combat save rolls vs DC', () => {
        expect(parseCombatRoll('(Fortitude Save: 11 [Roll] + 4 [Mod] = 15 vs DC 14)')).toEqual({
            label: 'Fortitude Save',
            die: '11',
            total: '15',
            success: true,
            attack: false,
            target: 'DC 14',
            formula: '11 + 4 =',
        });
        expect(parseCombatRoll('(Dexterity Save: 1 [Roll] + 15 [Mod] = 16 vs DC 14)')).toMatchObject({
            label: 'Dexterity Save',
            die: '1',
            total: '16',
            success: true,
            attack: false,
            target: 'DC 14',
        });
        expect(parseCombatRoll('(Will Save: 20 [Roll] - 2 [Mod] = 18 vs DC 20 — fail)')).toMatchObject({
            label: 'Will Save',
            die: '20',
            total: '18',
            success: false,
            attack: false,
            target: 'DC 20',
        });
        expect(matchRollEnd('*(Fortitude Save: 11 [Roll] + 4 [Mod] = 15 vs DC 14)*', 0))
            .toBe('*(Fortitude Save: 11 [Roll] + 4 [Mod] = 15 vs DC 14)*'.length);
    });

    it('matches wrapped roll ends for all new combat formats', () => {
        const cases = [
            '*(Damage: d6 + 4 + 2d6 Sneak Attack → 3 + 4 + 2 + 4 = 13 piercing)*',
            '*(Attack: 17 [Roll] + 7 [Mod, including Road Rustle] = 24 vs AC 16)*',
            '*(Damage: d8 + 3 + 2 Road Rustle → 1 + 3 + 2 = 6 slashing; Ford’s Stamina −4 → 2 slashing)*',
            '***(Attack: 19 \\[Roll\\] + 7 \\[Mod\\] = 26 vs AC 16 — CRIT)***',
            '***(Fort Save: 9 + 4 = 13 vs DC 14 — FAIL) (Injury poison: 1 Str damage)***',
            "***(Grapple: ++Bull++ 9 + 10 = 19 vs ++Grey++'s 18 — HELD)***",
            '***(Attack: 8 \\[Roll\\] + 9 = 17 vs AC 16 — HIT)***',
            '***(Attack: 5 \\[Roll\\] + 4 = 9 vs AC 16 — MISS)***',
        ];
        for (const text of cases) {
            expect(matchRollEnd(text, 0)).toBe(text.length);
        }
    });

    it('parses a discarded disadvantage die after the AC target', () => {
        const roll = '(Attack: 10 [Roll] + 6 [Mod] = 16 vs AC 14; disadvantage—17 discarded)';
        expect(parseCombatRoll(roll)).toEqual({
            label: 'Attack',
            die: '10',
            total: '16',
            success: true,
            attack: true,
            target: 'AC 14',
            formula: '10 + 6 =',
        });
        const wrapped = `***${roll}***`;
        expect(matchRollEnd(wrapped, 0)).toBe(wrapped.length);
    });
    it('parses escaped brackets, omitted labels, crit/held verdicts, trailing parentheticals, and opposed targets', () => {
        expect(parseCombatRoll('(Attack: 19 \\[Roll\\] + 7 \\[Mod\\] = 26 vs AC 16 — CRIT)')).toEqual({
            label: 'Attack',
            die: '19',
            total: '26',
            success: true,
            attack: true,
            target: 'AC 16',
            formula: '19 + 7 =',
        });
        expect(parseCombatRoll('(Fort Save: 9 + 4 = 13 vs DC 14 — FAIL) (Injury poison: 1 Str damage)')).toEqual({
            label: 'Fort Save',
            die: '9',
            total: '13',
            success: false,
            attack: false,
            target: 'DC 14',
            formula: '9 + 4 =',
            note: '(Injury poison: 1 Str damage)',
        });
        expect(parseCombatRoll("(Grapple: ++Bull++ 9 + 10 = 19 vs ++Grey++'s 18 — HELD)")).toEqual({
            label: 'Grapple',
            die: '9',
            total: '19',
            success: true,
            attack: false,
            target: "Grey's 18",
            formula: 'Bull 9 + 10 =',
        });
        expect(parseCombatRoll('(Attack: 8 \\[Roll\\] + 9 = 17 vs AC 16 — HIT)')).toEqual({
            label: 'Attack',
            die: '8',
            total: '17',
            success: true,
            attack: true,
            target: 'AC 16',
            formula: '8 + 9 =',
        });
        expect(parseCombatRoll('(Attack: 5 \\[Roll\\] + 4 = 9 vs AC 16 — MISS)')).toEqual({
            label: 'Attack',
            die: '5',
            total: '9',
            success: false,
            attack: true,
            target: 'AC 16',
            formula: '5 + 4 =',
        });
        expect(parseCombatRoll('(Attack: 1 [Roll] + 7 [Mod] = 8 vs AC 16 — NAT 1, MISS)')).toEqual({
            label: 'Attack',
            die: '1',
            total: '8',
            success: false,
            attack: true,
            target: 'AC 16',
            formula: '1 + 7 =',
        });
        expect(parseCombatRoll('(Attack: 20 [Roll] + 5 [Mod] = 25 vs AC 16 — NAT 20, CRIT)')).toMatchObject({
            label: 'Attack',
            die: '20',
            total: '25',
            success: true,
            attack: true,
            target: 'AC 16',
        });
        expect(parseCombatRoll('(Attack: 12 + 5 [Bless] = 17 vs Touch AC 16 — hit)')).toMatchObject({
            label: 'Attack',
            die: '12',
            total: '17',
            success: true,
            attack: true,
            target: 'TOUCH AC 16',
            formula: '12 + 5 [Bless] =',
        });
        expect(parseCombatRoll('(Trip: 15 [d20] + 6 = 21 vs. CMD 20 — tripped)')).toMatchObject({
            label: 'Trip',
            die: '15',
            total: '21',
            success: true,
            attack: false,
            target: 'CMD 20',
        });
        expect(parseCombatRoll('(Escape: 4 + 5 = 9 vs 18 — broken)')).toMatchObject({
            label: 'Escape',
            die: '4',
            total: '9',
            success: false,
            attack: false,
            target: 'vs 18',
        });
        expect(parseCombatRoll('(Attack: 15 [Roll] = 15 vs AC 14 — hit)')).toMatchObject({
            label: 'Attack',
            die: '15',
            total: '15',
            success: true,
            attack: true,
            target: 'AC 14',
            formula: '15 =',
        });
        expect(parseCombatRoll("(Grapple: ++Bull++ 9 + 10 = 18 vs ++Grey++'s 18 — HELD)")).toBeNull();
    });

    it.each([
        ['d8 + 3 →', '9', 'piercing'],
        ['d8 + 3 + d6 [Hunter’s Mark] → 4 + 3 + 3 =', '10', 'piercing'],
        ['d8 [Bow] + d6 [Hunter\'s Mark] →', '8', 'piercing'],
        ['2d6 →', '7', 'fire'],
        ['3 darts → 2 + 3 + 5 =', '10', 'force'],
        ['Magic Missile dart 1 → 2 + 1 =', '3', 'force'],
        ['Magic Missile dart 2 → 2 + 1 =', '3', 'force'],
        ['Magic Missile dart 3 → 4 + 1 =', '5', 'force'],
    ])('preserves %s with its total and type', (formula, total, type) => {
        expect(parseCombatRoll(`(Damage: ${formula} ${total} ${type})`)).toEqual({ label: 'Damage', formula, total, type });
    });

    it.each([
        '(Damage: 3 darts → 2 + 3 + 5 = 11 force)',
        '(Damage: Magic Missile dart 1 → 2 + 1 = 4 force)',
        '(Damage: Magic Missile dart 1 → 3 force)',
        '(Damage: 3 darts → 2 + 3 = 5 force)',
        '(Damage: d8 + 3 → unknown)',
        '(Damage: d8 + 3 + d6 [Hunter’s Mark] → 4 + 3 + 3 = 11 piercing)',
        '(Damage: d8 [Bow]6 → 6 piercing)',
        '(Attack: 13 [Roll] + 9 [Mod] = 21 vs AC 15)',
    ])('leaves %s untouched', text => {
        expect(parseCombatRoll(text)).toBeNull();
    });
});

describe('custom RNG display', () => {
    it.each([
        ['Hacking: 3d6 → 11 vs 14', 'Success'],
        ['Sanity: d100 → 73 vs 45', 'Failure'],
        ['Intimidation: 6d6 → 4 successes', 'Critical Success'],
        ['Attack: 2d6 → 7', 'Success at a cost'],
    ])('keeps the supplied verdict for %s', (body, verdict) => {
        expect(parseCustomRoll(`(${body} | ${verdict})`)).toMatchObject({ custom: true, verdict });
    });

    it('does not invent a verdict for raw rolls', () => {
        expect(parseCustomRoll('(Weather: d6 → Fog)')).toEqual({
            custom: true, label: 'Weather', formula: 'd6 →', total: 'Fog', verdict: undefined,
        });
    });

    it.each(['(Test: d6 → 3 | )', '(Test: d6 → 3 | Pass | Fail)', '(Test: d6 → )', '(Damage: 3 darts → 2 + 3 = 5 force)'])('leaves %s alone', text => {
        expect(parseCustomRoll(text)).toBeNull();
    });
});
