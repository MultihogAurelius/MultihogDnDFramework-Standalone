import { expect, it } from 'vitest';
import { applyDraft, eligibleCasters, preparationRoster, proposal, spellTarget } from '../../../multihog/spell-preparation.js';

const currentMemo = ['[CHARACTER]', 'Tav: 20/30 HP', '[/CHARACTER]', '[SPELLS]', 'Cantrips: Light',
    'Level 1 (1/3): Shield', '[/SPELLS]', '[PARTY]', 'Ari (Mage): 5/7 HP', 'Spells: Cantrips: Light',
    'Spells: Level 1 (2/2): Sleep', 'Bran: 4/6 HP', 'Spells: Level 1 (2/2): Sleep', '[/PARTY]'].join('\r\n');
const tracker = { currentMemo };
const roster = preparationRoster(tracker);

it('distinguishes no participants from an unknown or ambiguous eligibility result', () => {
    expect(eligibleCasters('NONE', roster)).toEqual([]);
    expect(eligibleCasters('Ari (Mage)\nTav', roster)).toEqual([roster[1], roster[0]]);
    expect(eligibleCasters('Ari', roster)).toEqual([roster[1]]);
    expect(() => eligibleCasters('Ari', [...roster, { label: 'Ari (Cleric)' }])).toThrow();
    expect(() => eligibleCasters('Unknown', roster)).toThrow();
    expect(() => eligibleCasters('Bran', [...roster, roster[2]])).toThrow();
});

it('applies the reviewed plain text only to the selected companion', () => {
    const target = spellTarget(tracker, roster[1]);
    const spell = 'Frost (30 ft, STR save, 1 round)';
    const draft = proposal('Try this.\n[SPELLS]\nSpells: Cantrips: Light\nSpells: Level 1 (2/2): ' + spell + '\n[/SPELLS]', false);
    expect(applyDraft(currentMemo, target, draft, false)).toBe(currentMemo.replace('Sleep', spell));
    expect(() => applyDraft(currentMemo, target, draft + '\nBran: 0/6 HP', false)).toThrow();
});

it('leaves discussion and competing proposals out of the draft and allows house rules', () => {
    const target = spellTarget(tracker, roster[0]);
    expect(proposal('Shield is a reaction.', true)).toBeNull();
    expect(proposal(target.text + target.text, true)).toBeNull();
    const draft = proposal(target.text.replace('Shield', 'Wish, Shield'), true);
    expect(applyDraft(currentMemo, target, draft, true)).toBe(currentMemo.replace('Shield', 'Wish, Shield'));
    expect(() => spellTarget({ currentMemo: currentMemo + target.text }, roster[0])).toThrow();
});
