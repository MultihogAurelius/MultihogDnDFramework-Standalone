import fs from 'node:fs';
import { expect, jest, test } from '@jest/globals';
import { compileCustomRng, customGuidance, customQueue, renderCustomRoll } from '../public/scripts/multihog/custom-rng.js';
import { newDiceQueue, newDiceTool, percentileExample, skillExample } from '../public/scripts/multihog/dice-presets.js';
import { buildManagedMainPrompt } from '../public/scripts/multihog/managed-main.js';
import { composePromptContributions } from '../public/scripts/multihog/prompt-snapshot.js';
import { batchRolls } from '../src/multihog/combat-chain.js';
import { buildDicePayload, parseDiceDraft } from '../src/multihog/dice-builder.js';

function run(tool, args, ...values) {
    const { policies } = compileCustomRng({ version: 1, tools: [tool] });
    return renderCustomRoll(policies[0], args, () => values.shift());
}

test('d100 preset supports inclusive roll-under checks and pre-seeded rolls', () => {
    const preset = percentileExample();
    expect(run(preset.tools[0], { chance: 60 }, 60)).toContain('SUCCESS');
    expect(run(preset.tools[0], { chance: 60 }, 61)).toContain('FAIL');
    expect(customQueue(preset, () => 100)).toContain('12. 1d100 [100] = 100');
});

test('custom comparisons keep direction, explicit presentation, zero and signed targets', () => {
    const check = newDiceTool('check');
    check.inputs.formula.value = '1d20';
    check.inputs.compare = { mode: 'optional', default: 'lte' };
    check.inputs.target.mode = 'optional';
    expect(run(check, {}, 3)).toBe('1d20 [3] = 3');
    expect(run(check, { skill: 0 }, 3)).toContain('3 ≤ 0 → FAILURE (margin -3)');
    expect(run(check, { skill: 3 }, 3)).toContain('3 ≤ 3 → SUCCESS (margin +0)');
    check.inputs.formula.value = '2d6-8';
    expect(run(check, { skill: -6, compare: 'gte' }, 1, 2)).toContain('-5 ≥ -6 → SUCCESS (margin +1)');
    check.percentage = true;
    check.success = 'HIT';
    check.inputs.formula.value = '1d100';
    expect(run(check, { skill: 80 }, 80)).toContain('80 ≤ 80% → HIT');
    expect(run(skillExample().tools[1], { who: 'Mira', formula: '1d8+3' }, 6)).toBe('Mira · 1d8+3 [6] = 9');
});

test('hidden arguments, malformed formulas and bad weights draw nothing', () => {
    const draw = jest.fn();
    const [check, damage] = skillExample().tools;
    const valid = { who: 'Mira', for: 'Stealth', skill: 14 };
    for (const extra of [{ formula: '1d20' }, { compare: 'gte' }, { target: 8 }, { skill: null }]) {
        expect(() => renderCustomRoll(check, { ...valid, ...extra }, draw)).toThrow();
    }
    for (const formula of ['bad', '1d6,1d20', '10000d8', '1d6+']) {
        expect(() => renderCustomRoll(damage, { who: 'Mira', formula }, draw)).toThrow();
    }
    const choice = newDiceTool('choice');
    choice.inputs.weights = { mode: 'required' };
    for (const weights of [[], [0, 0], [-1, 1], [1], [1.1, 1]]) expect(() => renderCustomRoll(choice, { weights }, draw)).toThrow();
    expect(draw).not.toHaveBeenCalled();
});

test('bounded operations preserve multiplicity and distinguish matches, sums and capped explosions', () => {
    const coin = newDiceTool('integer');
    expect(run(coin, {}, 1)).toBe('0 · Heads');
    coin.inputs.max.value = 0;
    coin.inputs.labels.value = ['Only'];
    expect(run(coin, {}, 1)).toBe('0 · Only');
    const faces = newDiceTool('faces');
    expect([1, 2, 3].map(n => run(faces, {}, n))).toEqual(['Blank', 'Blank', 'Star']);
    const choice = newDiceTool('choice');
    expect([1, 2, 3].map(n => run(choice, {}, n))).toEqual(['Rain', 'Sun', 'Sun']);
    expect(run(newDiceTool('pool'), {}, 2, 3, 5, 6)).toBe('4d6 [2, 3, 5, 6] = 16 · matches 3');
    const explode = newDiceTool('explode');
    explode.inputs.cap.value = 1;
    expect(run(explode, {}, 6, 6)).toContain('= 12 (extra draw limit reached)');
    expect(run(explode, {}, 6, 2)).toBe('1d6 [6, 2] = 8');

    const multi = newDiceTool('explode');
    multi.inputs.count = { mode: 'fixed', value: 3 };
    multi.inputs.cap.value = 2;
    // First die triggers even when last die is not 6
    expect(run(multi, {}, 6, 2, 2, 4)).toBe('3d6 [6, 2, 2, 4] = 14');
    // Extra draws are bounded by cap (2), not total dice length
    expect(run(multi, {}, 6, 6, 6, 2, 3)).toBe('3d6 [6, 6, 6, 2, 3] = 23 (extra draw limit reached)');
    // Chaining explosions stop cleanly at cap even when final drawn die is not a trigger
    expect(run(multi, {}, 6, 2, 2, 6, 6)).toBe('3d6 [6, 2, 2, 6, 6] = 22 (extra draw limit reached)');
});

test('wizard and manual profiles share validation and schemas', () => {
    const example = skillExample();
    const json = JSON.stringify(example);
    expect(buildDicePayload({ kind: 'dice-builder', description: '3d6 under' }).messages[0].content).toContain(json);
    expect(compileCustomRng(parseDiceDraft(json))).toEqual(compileCustomRng(example));
    expect(() => parseDiceDraft('{"unsupported":"No deck draws"}')).toThrow('No deck draws');
    for (const name of ['SkillCheck', 'constructor', 'prototype', 'RollTheDice', 'start_combat', 'BenchPartyMember', 'long_rest', 'CreateAreaMap']) {
        example.tools[1].name = name;
        expect(() => compileCustomRng(example)).toThrow();
    }
});

test('managed combat uses custom tools without stock dice and respects prompt ownership', () => {
    const customRng = skillExample();
    const config = { customRng, rngEnabled: true, diceFunctionTool: true, currentMemo: '[COMBAT]Round 2[/COMBAT]' };
    const snapshot = { components: { 'campaign-config': { value: config } } };
    expect(batchRolls(snapshot, 'turn')).toBe('');
    expect(composePromptContributions(snapshot).rng).toEqual({});
    const raw = fs.readFileSync(new URL('../public/scripts/extensions/multihog/sysprompt.txt', import.meta.url), 'utf8');
    const main = buildManagedMainPrompt(raw, config);
    expect(main).toContain(customGuidance(customRng));
    expect(main).not.toMatch(/RNG_QUEUE|RollTheDice|\d?d20\b/);
    const override = { id: 'my', origin: 'unlocked_base', baseTag: 'rng_system', scope: 'global', enabled: true, globalEnabled: true, content: 'My dice' };
    const authored = buildManagedMainPrompt('<rng_system>Stock</rng_system>', { ...config, syspromptSnippetDatabase: [override] });
    expect(authored).toContain('My dice');
    expect(authored).not.toContain('SkillCheck');
});

test('only explicit fixed queues are seeded and reused, hybrid leaves other tools available', () => {
    const customRng = skillExample();
    const roll = newDiceTool('roll', 'Weather');
    customRng.tools.push(roll);
    roll.queue = true;
    expect(() => compileCustomRng(customRng)).toThrow('Queue');
    roll.inputs.formula = { mode: 'fixed', value: '1d6' };
    expect(compileCustomRng(customRng).definitions).toHaveLength(2);
    const custom = customQueue(customRng, () => 4);
    expect(custom).toContain('12. 1d6 [4] = 4');
    const config = { customRng, rngEnabled: true };
    const snapshot = { components: { 'campaign-config': { value: config } }, rng: { custom } };
    expect(composePromptContributions(snapshot).rng).toEqual({ custom });
    expect(batchRolls(snapshot, 'turn')).toContain('Weather');
    config.rngEnabled = false;
    expect(batchRolls(snapshot, 'turn')).toBe('');
    expect(composePromptContributions(snapshot).rng).toEqual({});
});

test('queue presets work alone, freeze per turn and regenerate in combat', () => {
    const customRng = { version: 1, tools: [], queues: [newDiceQueue('D20'), newDiceQueue('D100')] };
    expect(compileCustomRng(customRng).definitions).toEqual([]);
    const custom = customQueue(customRng, sides => sides);
    expect(custom).toContain('12: d20=20 d4=4 d6=6 d8=8 d10=10 d12=12');
    expect(custom).toContain('30: d100=100');
    expect(custom).toContain('Restart at row 1');
    const snapshot = { components: { 'campaign-config': { value: { customRng, rngEnabled: true } } }, rng: { custom } };
    expect(composePromptContributions(snapshot).rng).toEqual({ custom });
    expect(batchRolls(snapshot, 'turn')).toContain('30: d100=');
    expect(parseDiceDraft(JSON.stringify(customRng))).toEqual(customRng);
});

test('named columns use formula totals and fallback must be callable', () => {
    const queue = newDiceQueue();
    queue.rows = 2;
    queue.columns = [{ name: 'Attack', formula: '2d20kh1' }, { name: 'Damage', formula: '2d6+3' }];
    const profile = { version: 1, tools: [newDiceTool('roll')], queues: [queue] };
    expect(customQueue(profile, () => 2)).toContain('Pause until the next turn.\n1: Attack=2 Damage=7\n2: Attack=2 Damage=7');
    queue.exhaustion = 'tool';
    queue.fallback = 'Roll';
    expect(customQueue(profile)).toContain('Call Roll for further rolls');
    expect(customGuidance(profile)).toContain('Attack=2d20kh1');
    for (const invalid of [{ rows: 33 }, { rows: 1.5 }, { name: 'roll' }, { fallback: 'Missing' },
        { columns: [] }, { columns: [queue.columns[0], queue.columns[0]] },
        { columns: [{ name: 'Damage', formula: '21d6' }] }]) {
        const draw = jest.fn();
        expect(() => customQueue({ ...profile, queues: [{ ...queue, ...invalid }] }, draw)).toThrow();
        expect(draw).not.toHaveBeenCalled();
    }
    profile.tools[0].enabled = false;
    expect(() => compileCustomRng(profile)).toThrow('fallback');
});

test('Fate/Fudge (NdF) formulas work in custom checks and queues', () => {
    const check = newDiceTool('check', 'FateCheck');
    check.inputs.formula.value = '4dF+2';
    check.inputs.compare = { mode: 'fixed', value: 'gte' };
    check.inputs.target = { mode: 'fixed', value: 2 };
    expect(run(check, {}, 1, 2, 3, 3)).toBe('4dF+2 [-1, 0, +1, +1] = 3\n3 ≥ 2 → SUCCESS (margin +1)');
    check.inputs.formula.value = '4dF';
    check.inputs.target.value = 0;
    expect(run(check, {}, 1, 1, 2, 2)).toContain('-2 ≥ 0 → FAILURE (margin -2)');

    const queue = newDiceQueue();
    queue.rows = 2;
    queue.columns = [{ name: 'Fate', formula: '4dF' }];
    expect(customQueue({ version: 1, tools: [], queues: [queue] }, () => 2)).toContain('1: Fate=0');
    const draw = jest.fn();
    expect(() => customQueue({ version: 1, tools: [], queues: [{ ...queue, columns: [{ name: 'Fate', formula: '21dF' }] }] }, draw)).toThrow();
    expect(draw).not.toHaveBeenCalled();
});
