import { operations, samples } from './custom-rng.js';

export function newDiceTool(operation, name = 'Roll') {
    const { needs, fields } = operations[operation];
    const inputs = Object.fromEntries(needs.map(key => [key, { mode: 'fixed', value: structuredClone(samples[key]) }]));
    if (operation === 'roll') inputs.formula = { mode: 'required' };
    if (operation === 'check') {
        inputs.formula.value = '3d6';
        inputs.target = { mode: 'required', name: 'skill' };
    }
    if (operation === 'integer') inputs.labels = { mode: 'fixed', value: [...samples.labels] };
    if (operation === 'pool') inputs.target.value = 5;
    if (operation === 'choice') inputs.weights = { mode: 'fixed', value: [...samples.weights] };
    return { name, operation, description: 'Resolve a ' + operation + ' roll.', inputs, output: [...fields] };
}

export function skillExample() {
    const check = newDiceTool('check', 'SkillCheck');
    check.description = 'Roll 3d6 at or below effective skill. Supply skill after modifiers.';
    check.inputs = { who: { mode: 'required' }, for: { mode: 'required' }, ...check.inputs };
    const damage = newDiceTool('roll', 'DamageRoll');
    damage.description = 'Roll damage with one dice formula including modifiers.';
    damage.inputs = { who: { mode: 'required' }, ...damage.inputs };
    return { version: 1, tools: [check, damage] };
}

export function percentileExample() {
    const check = newDiceTool('check', 'ChanceCheck');
    check.description = 'Roll 1d100 at or below the effective skill or percentage chance after modifiers.';
    check.inputs.formula.value = '1d100';
    check.inputs.target.name = 'chance';
    check.percentage = true;
    const queue = newDiceTool('roll', 'PercentileRoll');
    queue.description = 'Use the next d100 result for a pre-seeded percentile check. Equal or lower succeeds.';
    queue.inputs.formula = { mode: 'fixed', value: '1d100' };
    queue.queue = true;
    return { version: 1, tools: [check, queue] };
}

export function newDiceQueue(kind = 'custom') {
    const dice = kind === 'D20' ? [20, 4, 6, 8, 10, 12] : [kind === 'D100' ? 100 : 6];
    return {
        name: kind === 'custom' ? 'Queue' : kind + 'Queue',
        rows: kind === 'D100' ? 30 : 12,
        columns: dice.map(sides => ({ name: 'd' + sides, formula: '1d' + sides })),
        instructions: kind === 'D20'
            ? 'Consume rows in order. Use d20 for attacks and checks with applicable modifiers and the matching damage die on the same row. For extra damage dice consume successive rows using that column.'
            : kind === 'D100' ? 'Consume one row per percentile check in action order. Roll at or below the modified chance to succeed.'
                : 'Consume one row per action in order.',
        exhaustion: kind === 'custom' ? 'stop' : 'wrap',
    };
}
