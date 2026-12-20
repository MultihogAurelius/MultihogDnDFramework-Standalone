import showdown from 'showdown';
import { guidance, guidanceText } from '../../../multihog/progression-guidance.js';
import { applyLevelUpMemoSections } from '../../../multihog/level-up-contract.js';
import { buildModulesInstructionText } from '../../../multihog/module-prompt.js';
import { allocateAwards, formatAwards, stripAwards } from '../../../multihog/xp-awards.js';
import { memoActors, reconcileMemoActorBindings } from '../../../../../src/multihog/memo-actors.js';
import { it, expect } from 'vitest';
import { suggestLevel, benchReward, conAdjustment } from '../../../multihog/progression.js';

it('suggests simultaneous rewards without changing inputs or rerolling', () => {
    const input = Object.freeze({ level: 12, archetype: 'Spellcaster', casting: 'full', int: 4, con: 1,
        hp: 18, maxHp: 28, hpMode: 'higher', memo: 'Curse freezes BAB at +2' });
    const advice = suggestLevel(input, () => 5);
    expect(advice).toMatchObject({ feat: true, attribute: true, feature: true, skillRanks: 4,
        rolls: [5, 5], hp: 24, maxHp: 34, slots: [4, 3, 3, 3, 2, 1] });
    expect(suggestLevel({ ...input, rolls: advice.rolls }, () => { throw Error(); })).toEqual(advice);
    expect(suggestLevel({ level: 12 })).not.toHaveProperty('bab');
});

it('floors each prior HP contribution and rounds bench rewards once', () => {
    expect(conAdjustment([6, 2], -1, -2)).toBe(-1);
    expect(conAdjustment([6, 2], -2, -1)).toBe(1);
    expect(benchReward(5, 'standard', 'success')).toBe(750);
    expect(benchReward(5, 'standard', 'failure')).toBe(187);
    expect(benchReward(20, 'major', 'criticalSuccess')).toBe(0);
});

it('ignores spell slot lines and generic non-HP bars when parsing memo actors', () => {
    const currentMemo = [
        '[PARTY]',
        'Ilthara Sunquill (Wizard): 22/22 HP',
        'Level: 3 | XP: 900/2700',
        'Spells: Cantrips: Fire Bolt, Mage Hand',
        'Spells: Level 1 (2/4): Magic Missile, Shield',
        '((BAR)) Spells: 2/4',
        '((B)) Mana: 10/10',
        'Elara (Ranger) ((HPB)) 26/30',
        '[/PARTY]',
    ].join('\n');
    expect(memoActors({ currentMemo }).map(actor => actor.label)).toEqual([
        'Ilthara Sunquill (Wizard)',
        'Elara (Ranger)',
    ]);
    expect(Object.values(reconcileMemoActorBindings({}, currentMemo)).map(actor => actor.label)).toEqual([
        'Ilthara Sunquill (Wizard)',
        'Elara (Ranger)',
    ]);
});

it('binds a pasted companion once and retains grants through renames', () => {
    const currentMemo = '[PARTY]Name: Nimue Mortis | Level: 5 | XP: 0\nLore weaving ~ sapphire[/PARTY]';
    const bindings = reconcileMemoActorBindings({}, currentMemo);
    const [id] = Object.keys(bindings);
    const roster = memoActors({ currentMemo }).map(actor => ({ ...actor, id }));
    const text = '[XP: nimue   mortis :50|Lock]';
    const awards = allocateAwards(text, roster, 'individual');
    expect(awards[0].grants).toEqual({ [id]: 50 });
    expect(allocateAwards(text, [], 'shared', awards)).toEqual(awards);
    expect(allocateAwards(text, [...roster, ...roster])).toEqual([]);
    expect(allocateAwards('[XP:Unknown:50|Lock]', roster)).toEqual([]);
    expect(allocateAwards('+50 XP [XP:PARTY:9007199254740992|Huge]', roster)).toEqual([]);
    expect(stripAwards(text + 'story')).toBe('story');
    expect(reconcileMemoActorBindings({ currentMemo, memoActorBindings: bindings },
        currentMemo.replaceAll('PARTY', 'BENCHED PARTY'))).toEqual(bindings);
});

it('renders XP amount, recipient and reason through chat Markdown', () => {
    const markdown = new showdown.Converter({ simpleLineBreaks: true });
    const text = "Discovery.\n\n[XP:Kieran Coppervein:50|Examined the ford-soldier's corpse]";
    const html = markdown.makeHtml(formatAwards(text));
    expect(html).toContain('<strong>+50 XP for Kieran Coppervein</strong> — Examined the ford&#45;soldier&#39;s corpse');
    expect(html).toContain('<p>Discovery.</p>');
    expect(html).not.toContain('[XP:');
    expect(markdown.makeHtml(formatAwards('[XP:PARTY:150|Found <b>the vault</b>]')))
        .toContain('<strong>+150 XP for the party</strong> — Found &#60;b&#62;the vault&#60;&#47;b&#62;');
    expect(formatAwards('[XP:PARTY:0|No award]')).toBe('[XP:PARTY:0|No award]');
});

it('matches a unique companion name and requires a qualifier when active names collide', () => {
    const ranger = { id: 'a', label: 'Elara (Ranger)' };
    const cleric = { id: 'b', label: 'Elara (Cleric)' };
    const award = '[XP:Elara:50|Found the vault]';
    expect(allocateAwards(award, [ranger, { ...cleric, benched: true }])[0].grants).toEqual({ a: 50 });
    expect(allocateAwards(award, [ranger, cleric])).toEqual([]);
    expect(allocateAwards(award, [ranger, { id: 'player', label: 'Elara', player: true }])).toEqual([]);
    expect(allocateAwards('[XP:Elara (Cleric):50|Found the vault]', [ranger, cleric], 'individual')[0].grants).toEqual({ b: 50 });
});

it('adds companion progression instructions to a saved party module prompt', () => {
    const stockPrompts = { party: 'Keep my party fields.' };
    const enabled = buildModulesInstructionText({ stockPrompts, modules: { party: true } });
    expect(enabled).toContain('Keep my party fields.');
    expect(enabled).toContain('Level: N | XP: current/next');
    expect(enabled).toContain('Companion cumulative XP by level (PARTY_XP_TABLE)');
    expect(buildModulesInstructionText({ stockPrompts, modules: { party: false } })).not.toContain('PARTY_XP_TABLE');
});

it('orders personal guidance first, opts out and returns to zero documents', () => {
    const library = [{ id: 'a', title: 'A', content: 'Keep my curse.' }, { id: 'b', title: 'B', content: 'Other rule.' }];
    const actors = { nimue: { docs: ['b', 'a'], optOut: true } };
    expect(guidance(library, { actors, shared: ['core'] }, 'nimue')).toEqual([library[1], library[0]]);
    actors.nimue.optOut = false;
    expect(guidance(library, { actors, shared: ['a', 'core'] }, 'nimue').map(doc => doc.id)).toEqual(['b', 'a', 'core']);
    expect(guidanceText(guidance(library, { shared: [] }))).toBe('');
    expect(guidance(library).map(doc => doc.id)).toEqual(['core']);
    expect(guidance(library, { shared: ['a'] }).map(doc => doc.id)).toEqual(['a']);
});

it('applies companion sections without normalizing player exceptions', () => {
    const memo = '[XP]Level: 5 | XP: 0/14000[/XP]\n[CHARACTER]BAB frozen at +2. Mooncraft ◇[/CHARACTER]\n'
        + '[BENCHED PARTY]\nAli: 8/10 HP\nLevel: 2 | XP: 340/300\n\nBea: 9/9 HP\n[/BENCHED PARTY]';
    const result = applyLevelUpMemoSections(memo, {
        'BENCHED PARTY': 'Bea: 1/1 HP\nAli: 14/16 HP\nLevel: 3 | XP: 340/2,700',
        XP: 'Level: 9',
    }, { actor: { player: false, label: 'Ali' } });
    expect(result).toBe(memo.replace('8/10 HP\nLevel: 2 | XP: 340/300', '14/16 HP\nLevel: 3 | XP: 340/2,700'));
});

it('caps spell tiers and grants the correct budgets', () => {
    for (const [casting, tiers, spells, cantrips] of [['full', 9, 42, 5], ['half', 5, 20, 4], ['third', 4, 10, 4]]) {
        const gains = Array.from({ length: 20 }, (_, i) => suggestLevel({ level: i + 1, casting }));
        expect(gains.at(-1).slots).toHaveLength(tiers);
        expect(gains.reduce((total, gain) => total + (gain.newSpells || 0), 0)).toBe(spells);
        expect(gains.reduce((total, gain) => total + (gain.newCantrips || 0), 0)).toBe(cantrips);
        expect(gains.filter(gain => gain.feature)).toHaveLength(11);
        expect(gains.filter(gain => gain.feat)).toHaveLength(7);
    }
});

const player = { id: 'player', label: 'Kieran', player: true };
const companion = { id: 'nimue', label: 'Nimue Mortis (Wizard)' };
const benched = { id: 'elara', label: 'Elara (Ranger)', benched: true };
const roster = [player, companion, benched];
const partyAward = '[XP:PARTY:100|Found the vault]';
const namedAward = '[XP:Nimue Mortis:50|Picked the lock]';

it('gives the full Shared award to each active member, even for a named tag', () => {
    expect(allocateAwards(partyAward, roster)[0].grants).toEqual({ player: 100, nimue: 100 });
    expect(allocateAwards(namedAward, roster, 'shared')[0].grants).toEqual({ player: 50, nimue: 50 });
    expect(allocateAwards('[XP:Elara:50|Picked the lock]', roster, 'shared')).toEqual([]);
});

it.each([
    [100, 1, 100], [100, 2, 71], [100, 3, 58], [100, 4, 50],
    [5, 2, 4], [5, 4, 3], [1, 4, 1],
])('splits %i XP across %i active members for %i XP each', (amount, count, share) => {
    const active = [player, ...Array.from({ length: count - 1 }, (_, index) => ({ id: `companion-${index}` }))];
    const awards = allocateAwards(`[XP:PARTY:${amount}|Found the vault]`, [...active, benched], 'split');
    expect(awards[0].grants).toEqual(Object.fromEntries(active.map(actor => [actor.id, share])));
});

it.each(['split', 'individual'])('grants full credit for a named award in %s mode', mode => {
    expect(allocateAwards(namedAward, roster, mode)[0].grants).toEqual({ nimue: 50 });
});

it('uses the soft split as a fallback for party tags in Individual mode', () => {
    expect(allocateAwards(partyAward, roster, 'individual')[0].grants).toEqual({ player: 71, nimue: 71 });
});

it('awards only the player in Player-only mode', () => {
    expect(allocateAwards(partyAward, roster, 'player-only')[0].grants).toEqual({ player: 100 });
    expect(allocateAwards('[XP:Kieran:50|Picked the lock]', roster, 'player-only')[0].grants).toEqual({ player: 50 });
    expect(allocateAwards(namedAward, roster, 'player-only')).toEqual([]);
});

it.each([
    ['*(Party XP +50: Goblin medicine chest thief defeated)*', 50, 'Goblin medicine chest thief defeated'],
    ['(Party XP +50: Goblin medicine chest thief defeated)', 50, 'Goblin medicine chest thief defeated'],
    ['_(Party XP: +50 — Defeated Klarg (bugbear))_', 50, 'Defeated Klarg (bugbear)'],
    ['**(Party XP: 50 | Found the vault)**', 50, 'Found the vault'],
    ['*(+50 Party XP - Cleared the camp)*', 50, 'Cleared the camp'],
    ['*(XP +50: Saved the merchant)*', 50, 'Saved the merchant'],
    ['*(+50 XP: Saved the merchant)*', 50, 'Saved the merchant'],
])('accepts shorthand party XP format %s', (line, amount, reason) => {
    const awards = allocateAwards(line, roster, 'shared');
    expect(awards).toHaveLength(1);
    expect(awards[0]).toMatchObject({ name: 'party', amount, reason, grants: { player: amount, nimue: amount } });
    expect(stripAwards(`Story.\n\n${line}`)).toBe('Story.\n\n');
    expect(formatAwards(line)).toBe(`**+${amount.toLocaleString()} XP for the party** — ${reason.replace(/[\p{P}\p{S}]/gu, char => `&#${char.codePointAt(0)};`)}`);
});

it.each(['', '*', '**', '***', '_', '__', '___'])('accepts canonical XP tags with %s emphasis', style => {
    const line = `${style}[XP:PARTY:50|Diagnosed the stag’s black-iron wound]${style}`;
    expect(allocateAwards(line, roster, 'shared')[0]).toMatchObject({
        name: 'party', amount: 50, reason: 'Diagnosed the stag’s black-iron wound',
    });
    expect(stripAwards(`Story.\n${line}`)).toBe('Story.\n');
    expect(formatAwards(line)).toBe('**+50 XP for the party** — Diagnosed the stag&#8217;s black&#45;iron wound');
});

it.each(['', '*', '**', '***', '_', '__', '___'])('accepts parenthesized XP tags with %s emphasis', style => {
    const line = `${style}(XP:PARTY:50|Diagnosed the stag’s black-iron wound)${style}`;
    expect(allocateAwards(line, roster, 'shared')[0]).toMatchObject({
        name: 'party', amount: 50, reason: 'Diagnosed the stag’s black-iron wound',
    });
    expect(stripAwards(`Story.\n${line}`)).toBe('Story.\n');
    expect(formatAwards(line)).toBe('**+50 XP for the party** — Diagnosed the stag&#8217;s black&#45;iron wound');
});

it('accepts named parenthesized awards and parentheses in reasons', () => {
    expect(allocateAwards('(XP:Nimue Mortis:50|Examined the wound (left flank))', roster, 'individual')[0])
        .toMatchObject({ name: 'nimue mortis', amount: 50, reason: 'Examined the wound (left flank)' });
    expect(allocateAwards('(XP:PARTY:0|No award)', roster)).toEqual([]);
});

it('does not double-match canonical tags or match plain XP prose', () => {
    const wrapped = '*(XP: [XP:PARTY:40|Backed the Open Road charter])*';
    expect(allocateAwards(wrapped, roster, 'shared')).toHaveLength(1);
    expect(allocateAwards('(XP: 100/300)', roster, 'shared')).toEqual([]);
    expect(allocateAwards('*(He remembered his XP: +50 from before)*', roster, 'shared')).toEqual([]);
    expect(allocateAwards('*(Party XP: 0 | No award)*', roster, 'shared')).toEqual([]);
    expect(formatAwards('*(Party XP: 0 | No award)*')).toBe('*(Party XP: 0 | No award)*');
});
