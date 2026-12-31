import showdown from 'showdown';
import { guidance, guidanceText } from '../../../multihog/progression-guidance.js';
import { creationRequest, creationSystem } from '../../../multihog/creation-prompts.js';
import { applyAwards, completeMemoLevel, progressionRoster, preserveTrackedXp } from '../../../../../src/multihog/progression.js';
import { buildLevelUpPayload } from '../../../../../src/multihog/level-up-generation.js';
import { recruitmentMessages } from '../../../../../src/multihog/party-recruitment.js';
import { applyLevelUpMemoSections } from '../../../multihog/level-up-contract.js';
import { buildModulesInstructionText } from '../../../multihog/module-prompt.js';
import { allocateAwards, formatAwards, matchAwardEnd, stripAwards } from '../../../multihog/xp-awards.js';
import { memoActors, reconcileMemoActorBindings } from '../../../../../src/multihog/memo-actors.js';
import { it, expect } from 'vitest';
import { suggestLevel, benchReward, conAdjustment } from '../../../multihog/progression.js';

it('preserves companion floors during tracking and skips ambiguous XP edits', () => {
    const currentMemo = '[PARTY]Kit: 10/10 HP\nLevel: 2 | XP: 300/900 | XP Floor: 300\nNotes: Hello[/PARTY]';
    const tracker = { currentMemo, memoActorBindings: reconcileMemoActorBindings({}, currentMemo) };
    const output = currentMemo.replace(' | XP Floor: 300', '').replace('Hello', 'Updated');
    expect(preserveTrackedXp(tracker, output, true)).toEqual(currentMemo.replace('Hello', 'Updated'));
    tracker.currentMemo = currentMemo.replace('Notes:', 'XP: 1/5\nNotes:');
    const actors = progressionRoster(tracker);
    const result = applyAwards(tracker, actors, [{ grants: { [actors[0].id]: 999 } }], [], 'v', 'm', { stockProgression: false });
    expect(result.currentMemo).toBe(tracker.currentMemo);
});

it('omits stock XP values in custom and XP-off creation prompts', () => {
    for (const xp of [true, false]) {
        const settings = { modules: { character: true, party: true, xp }, progressionSettings: { stockProgression: false } };
        const prompt = creationSystem(settings) + creationRequest(settings, { level: 5 });
        expect(prompt).not.toMatch(/XP_TABLE|xpMin|xpMax|6,500\/14,000/);
        expect(prompt.includes('XP Floor')).toBe(xp);
    }
});

it('uses selected guidance and sheet values for custom advancement and recruitment', () => {
    const settings = { progressionSettings: { stockProgression: false, shared: ['house'] },
        progressionLibrary: [{ id: 'house', title: 'House', content: 'Advance every 100 XP.' }] };
    const actor = { actorId: 'player', player: true, memoXp: true, previousLevel: 22, newLevel: 23, xpThreshold: 100, currentXp: 110, rolledXp: 110 };
    const currentMemo = '[CHARACTER]Kit: 10/10 HP\nLevel: 22 | XP: 110/100[/CHARACTER]';
    const intent = { ...actor };
    delete intent.memoXp;
    delete intent.player;
    const payload = buildLevelUpPayload({ ...intent, kind: 'level-up' }, {}, '', {
        database: { prepare: () => ({ all: () => [] }) }, chatId: 'chat', inputRevisions: {},
        components: { 'campaign-config': { value: settings }, 'global-config': { value: settings },
            tracker: { value: { currentMemo, progressionQueue: [actor] } } },
    });
    for (const messages of [payload.messages, recruitmentMessages({ settings, name: 'Finn', outline: 'Scout', memo: currentMemo })]) {
        expect(messages[0].content).toContain('Advance every 100 XP.');
        expect(messages[0].content).toContain('XP Floor');
        expect(messages[0].content).not.toMatch(/XP_TABLE|355,000/);
    }
    const updated = applyLevelUpMemoSections(currentMemo, { CHARACTER: 'Kit: 11/11 HP\nLevel: 23 | XP: 10/100' },
        { actor, newLevel: 23, rolledXp: 110 });
    expect(updated).toContain('Level: 23 | XP: 10/100');
});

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
    const text = [{ target: ' nimue   mortis ', amount: 50, reason: 'Lock' }];
    const awards = allocateAwards(text, roster, 'individual');
    expect(awards[0].grants).toEqual({ [id]: 50 });
    expect(allocateAwards(text, [], 'shared', awards)).toEqual(awards);
    expect(allocateAwards(text, [...roster, ...roster])).toEqual([]);
    expect(allocateAwards([{ target: 'Unknown', amount: 50, reason: 'Lock' }], roster)).toEqual([]);
    expect(allocateAwards([{ target: 'PARTY', amount: 9007199254740992, reason: 'Huge' }], roster)).toEqual([]);
    expect(stripAwards('[XP: nimue   mortis :50|Lock]story')).toBe('story');
    expect(reconcileMemoActorBindings({ currentMemo, memoActorBindings: bindings },
        currentMemo.replaceAll('PARTY', 'BENCHED PARTY'))).toEqual(bindings);
});

it('renders XP amount, recipient and reason through chat Markdown', () => {
    const markdown = new showdown.Converter({ simpleLineBreaks: true });
    const text = 'Discovery.\n\n[XP:Kieran Coppervein:50|Examined the ford-soldier\'s corpse]';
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
    const award = [{ target: 'Elara', amount: 50, reason: 'Found the vault' }];
    expect(allocateAwards(award, [ranger, { ...cleric, benched: true }])[0].grants).toEqual({ a: 50 });
    expect(allocateAwards(award, [ranger, cleric])).toEqual([]);
    expect(allocateAwards(award, [ranger, { id: 'player', label: 'Elara', player: true }])).toEqual([]);
    expect(allocateAwards([{ target: 'Elara (Cleric)', amount: 50, reason: 'Found the vault' }], [ranger, cleric], 'individual')[0].grants).toEqual({ b: 50 });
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
const partyAward = [{ target: 'PARTY', amount: 100, reason: 'Found the vault' }];
const namedAward = [{ target: 'Nimue Mortis', amount: 50, reason: 'Picked the lock' }];

it('gives the full Shared award to each active member, even for a named tag', () => {
    expect(allocateAwards(partyAward, roster)[0].grants).toEqual({ player: 100, nimue: 100 });
    expect(allocateAwards(namedAward, roster, 'shared')[0].grants).toEqual({ player: 50, nimue: 50 });
    expect(allocateAwards([{ target: 'Elara', amount: 50, reason: 'Picked the lock' }], roster, 'shared')).toEqual([]);
});

it.each([
    [100, 1, 100], [100, 2, 71], [100, 3, 58], [100, 4, 50],
    [5, 2, 4], [5, 4, 3], [1, 4, 1],
])('splits %i XP across %i active members for %i XP each', (amount, count, share) => {
    const active = [player, ...Array.from({ length: count - 1 }, (_, index) => ({ id: `companion-${index}` }))];
    const awards = allocateAwards([{ target: 'PARTY', amount, reason: 'Found the vault' }], [...active, benched], 'split');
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
    expect(allocateAwards([{ target: 'Kieran', amount: 50, reason: 'Picked the lock' }], roster, 'player-only')[0].grants).toEqual({ player: 50 });
    expect(allocateAwards(namedAward, roster, 'player-only')).toEqual([]);
});

it.each([
    ['(XP: PARTY +100 | Found the Ruined Vestry)', 100, 'Found the Ruined Vestry'],
    ['[XP: PARTY +100 | Found the Ruined Vestry]', 100, 'Found the Ruined Vestry'],
    ['*(Party XP +50: Goblin medicine chest thief defeated)*', 50, 'Goblin medicine chest thief defeated'],
    ['(Party XP +50: Goblin medicine chest thief defeated)', 50, 'Goblin medicine chest thief defeated'],
    ['_(Party XP: +50 — Defeated Klarg (bugbear))_', 50, 'Defeated Klarg (bugbear)'],
    ['**(Party XP: 50 | Found the vault)**', 50, 'Found the vault'],
    ['*(+50 Party XP - Cleared the camp)*', 50, 'Cleared the camp'],
    ['*(XP +50: Saved the merchant)*', 50, 'Saved the merchant'],
    ['(XP: 150 — Found the coal-road under the north wall and its blocked bend toward the vault stair)', 150, 'Found the coal-road under the north wall and its blocked bend toward the vault stair'],
    ['*(+1,500 XP — Resolved the contract)*', 1500, 'Resolved the contract'],
    ['[XP:PARTY:1,000,000|Found the vault]', 1000000, 'Found the vault'],
    ['*(+50 XP: Saved the merchant)*', 50, 'Saved the merchant'],
])('accepts shorthand party XP format %s', (line, amount, reason) => {
    expect(matchAwardEnd(line, 0)).toBe(line.length);
    expect(stripAwards(`Story.\n\n${line}`)).toBe('Story.\n\n');
    expect(formatAwards(line)).toBe(`**+${amount.toLocaleString()} XP for the party** — ${reason.replace(/[\p{P}\p{S}]/gu, char => `&#${char.codePointAt(0)};`)}`);
});

it.each(['', '*', '**', '***', '_', '__', '___'])('accepts canonical XP tags with %s emphasis', style => {
    const line = `${style}[XP:PARTY:50|Diagnosed the stag’s black-iron wound]${style}`;
    expect(stripAwards(`Story.\n${line}`)).toBe('Story.\n');
    expect(formatAwards(line)).toBe('**+50 XP for the party** — Diagnosed the stag&#8217;s black&#45;iron wound');
});

it.each(['', '*', '**', '***', '_', '__', '___'])('accepts parenthesized XP tags with %s emphasis', style => {
    const line = `${style}(XP:PARTY:50|Diagnosed the stag’s black-iron wound)${style}`;
    expect(stripAwards(`Story.\n${line}`)).toBe('Story.\n');
    expect(formatAwards(line)).toBe('**+50 XP for the party** — Diagnosed the stag&#8217;s black&#45;iron wound');
});

it('ignores zero XP and plain prose when formatting chat', () => {
    for (const line of ['(XP: 10,050/14,000)', '(+1,50 XP — Bad grouping)', '(XP: 100/300)', '*(He remembered his XP: +50 from before)*', '*(Party XP: 0 | No award)*']) {
        expect(formatAwards(line)).toBe(line);
    }
});

it('unlocks iterative attacks from BAB across progression tracks', () => {
    const at = (level, archetype = 'martial') => suggestLevel({ level, archetype });
    expect(at(5)).not.toHaveProperty('secondAttack');
    expect(at(6).secondAttack).toBe(1);
    expect(at(10)).not.toHaveProperty('thirdAttack');
    expect(at(11).thirdAttack).toBe(1);
    expect(at(15)).not.toHaveProperty('fourthAttack');
    expect(at(16)).toMatchObject({ bab: 16, secondAttack: 11, thirdAttack: 6, fourthAttack: 1 });
    expect(at(15, 'hybrid').thirdAttack).toBe(1);
    expect(at(12, 'spellcaster').secondAttack).toBe(1);
    expect(at(20, 'noncombatant')).not.toHaveProperty('secondAttack');
});

it.each(['Experience', 'XP'])('awards split-line %s and completes custom advancement', field => {
    const currentMemo = '[CHARACTER]\r\nName: Mara\r\nLevel: 2\r\nNotes: keep me\r\n' + field + ': 890/900\r\n[/CHARACTER]';
    const tracker = { currentMemo };
    const award = value => applyAwards(value, progressionRoster(value, 'pc'), [{ grants: { pc: 20 } }], [], 'v', 'm', { stockProgression: false });
    const next = award(tracker);
    expect(next.currentMemo).toBe(currentMemo.replace('890', '910'));
    expect(next.progressionQueue[0]).toMatchObject({ actorId: 'pc', newLevel: 3, currentXp: 910 });
    completeMemoLevel(next, { currentMemo: next.currentMemo.replace('Level: 2', 'Level: 3').replace('910/900', '10/1500'), progressionQueue: [] }, next.progressionQueue[0]);
    const ambiguous = currentMemo.replace('Notes:', 'Level: 4\r\nNotes:');
    expect(award({ currentMemo: ambiguous }).currentMemo).toBe(ambiguous);
    const duplicate = currentMemo.replace('Notes:', 'XP: 1\r\nNotes:');
    expect(award({ currentMemo: duplicate }).currentMemo).toBe(duplicate);
});

it('preserves split companion XP and level while allowing unrelated changes', () => {
    const currentMemo = '[PARTY]Name: Ivo\nLevel: 2\nNotes: Hello\nXP: 400/900 | XP Floor: 300\n[/PARTY]';
    const tracker = { currentMemo, memoActorBindings: reconcileMemoActorBindings({}, currentMemo) };
    const output = currentMemo.replace('400', '500').replace('Level: 2', 'Level: 3').replace('Hello', 'Updated');
    expect(preserveTrackedXp(tracker, output, true)).toBe(currentMemo.replace('Hello', 'Updated'));
});

it('leaves background experience alone when there is no XP threshold', () => {
    const currentMemo = '[CHARACTER]Name: Mara\nLevel: 2\nExperience: 5 years[/CHARACTER]';
    expect(progressionRoster({ currentMemo }, 'pc')[0].position).toBeNull();
});
