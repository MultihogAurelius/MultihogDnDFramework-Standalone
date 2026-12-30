import { parseDiceFormula, rollDiceFormula, secureRollDie } from './dice-engine.js';

export const operations = {
    roll: { needs: ['formula'], fields: ['dice', 'total'] },
    check: { needs: ['formula', 'target', 'compare'], fields: ['dice', 'total', 'comparison', 'outcome', 'margin'] },
    integer: { needs: ['min', 'max'], extra: ['labels'], fields: ['total', 'label'] },
    choice: { needs: ['options'], extra: ['weights'], fields: ['label'] },
    faces: { needs: ['faces'], fields: ['label'] },
    pool: { needs: ['count', 'sides', 'target', 'compare'], fields: ['dice', 'matches', 'total'] },
    explode: { needs: ['sides', 'trigger', 'cap'], extra: ['count'], fields: ['dice', 'total'] },
};
export const samples = { who: 'Mira', for: 'Stealth', formula: '2d6+3', target: 14, compare: 'lte',
    min: 0, max: 1, labels: ['Heads', 'Tails'], options: ['Rain', 'Sun'], weights: [1, 2],
    faces: ['Blank', 'Blank', 'Star'], count: 4, sides: 6, trigger: 6, cap: 5 };
const reserved = ['RollTheDice', 'RollTheDiceD100', 'BenchPartyMember', 'CreateAreaMap', 'start_combat', 'join_combat', 'join_party', 'long_rest', 'travel', 'survey', 'inspect_connected_map'];
export class DiceArgumentError extends TypeError {}

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const bounded = (value, n) => typeof value === 'string' && value.trim() && value.length <= n && !/[\p{Cc}]/u.test(value);
function requireValid(condition, message) {
    if (!condition) throw new DiceArgumentError(message);
}
function uniqueName(name, used) {
    requireValid(typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(name)
        && !(name in Object.prototype) && name !== 'prototype' && !used.has(name.toLowerCase()), 'Invalid, reserved or duplicate name. Use 1–48 letters, digits or underscores starting with a letter.');
    used.add(name.toLowerCase());
}
export function inputType(key) {
    return Array.isArray(samples[key]) ? 'array' : typeof samples[key];
}
function validateValue(key, value) {
    const type = inputType(key);
    if (type === 'array') {
        requireValid(Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(item =>
            key === 'weights' ? Number.isInteger(item) && item >= 0 && item <= 1e6 : bounded(item, 80)), 'Supply 1–100 short labels or nonnegative integer weights for ' + key + '.');
        if (key === 'weights') requireValid(value.some(Boolean), 'Weights cannot all be zero.');
    } else if (type === 'number') {
        requireValid(Number.isFinite(value) && Math.abs(value) <= 1e9 && (key === 'target' || Number.isInteger(value)), 'Invalid numeric ' + key + '.');
        if (['count', 'cap', 'sides', 'trigger'].includes(key)) requireValid(value >= 1 && (!['count', 'cap'].includes(key) || value <= 100), 'Use positive sizes and at most 100 dice or extra draws.');
    } else {
        requireValid(bounded(value, 512), 'Supply short text for ' + key + '.');
        if (key === 'formula') requireValid(parseDiceFormula(value), 'Supply one valid dice formula such as 2d6+3.');
        if (key === 'compare') requireValid(['gte', 'lte'].includes(value), 'Use gte or lte.');
    }
}
function validateCombination(v) {
    if (v.min !== undefined && v.max !== undefined) {
        const size = v.max - v.min + 1;
        requireValid(size >= 1 && size <= 1e9 && (!v.labels || v.labels.length === size), 'Use an inclusive range of 1–1000000000 faces and one label per face.');
    }
    if (v.options && v.weights) requireValid(v.options.length === v.weights.length, 'Supply one weight per option.');
    if (v.trigger && v.sides) requireValid(v.trigger <= v.sides, 'Explosion trigger exceeds die size.');
}

export function compileCustomRng(profile) {
    requireValid(profile?.version === 1, 'Unsupported custom RNG version. Load a version 1 profile or use built-in RNG.');
    requireValid(Array.isArray(profile.tools) && profile.tools.length <= 8
        && JSON.stringify(profile).length <= 32768, 'Use up to 8 tools in a profile up to 32 KiB.');
    const names = new Set(reserved.map(name => name.toLowerCase()));
    const policies = [], definitions = [];
    let queuedCount = 0;
    for (const tool of profile.tools) {
        requireValid(record(tool) && Object.hasOwn(operations, tool.operation) && record(tool.inputs), 'Choose a supported dice operation and inputs.');
        const { operation, name, description, inputs, output } = tool;
        requireValid(typeof operation === 'string' && !['handler', 'schema', 'parameters', 'execute', 'script'].some(key => Object.hasOwn(tool, key)),
            'Use declarative operations and inputs only.');
        uniqueName(name, names);
        const { needs, extra = [], fields } = operations[operation];
        requireValid(bounded(description, 600), name + ' needs a one-line description up to 600 characters.');
        for (const flag of ['enabled', 'percentage', 'queue']) requireValid(tool[flag] === undefined || typeof tool[flag] === 'boolean', 'Invalid ' + flag + ' option.');
        requireValid(Array.isArray(output) && output.length && new Set(output).size === output.length
            && output.every(field => fields.includes(field)), 'Select valid result fields for ' + name + '.');
        const properties = {}, required = [], values = {}, aliases = new Set();
        for (const [key, spec] of Object.entries(inputs)) {
            requireValid(['who', 'for', ...needs, ...extra].includes(key) && record(spec)
                && ['disabled', 'fixed', 'required', 'optional'].includes(spec.mode), 'Unsupported input or mode for ' + name + '.');
            const type = inputType(key);
            requireValid(spec.type === undefined || spec.type === type, 'Wrong type for ' + key + '.');
            requireValid((spec.default === undefined || spec.mode === 'optional') && (spec.value === undefined || spec.mode === 'fixed'),
                'Only fixed inputs take values and only optional inputs take defaults.');
            if (spec.mode === 'disabled') continue;
            if (spec.mode === 'fixed') {
                validateValue(key, spec.value);
                values[key] = spec.value;
                continue;
            }
            const alias = spec.name ?? key;
            uniqueName(alias, aliases);
            requireValid(alias !== 'raw', 'The name raw is reserved for malformed calls.');
            requireValid(alias === key || !Object.hasOwn(inputs, alias), 'An alias cannot shadow another input.');
            const property = { type };
            if (type === 'array') property.items = { type: key === 'weights' ? 'integer' : 'string' };
            if (key === 'compare') property.enum = ['lte', 'gte'];
            if (spec.description !== undefined) {
                requireValid(bounded(spec.description, 300), 'Invalid argument description.');
                property.description = spec.description;
            }
            if (spec.mode === 'required') required.push(alias);
            else if (spec.default !== undefined) {
                validateValue(key, spec.default);
                values[key] = spec.default;
                property.description = (property.description || key) + ' (default ' + JSON.stringify(spec.default) + ')';
            }
            properties[alias] = property;
        }
        for (const key of needs) requireValid(values[key] !== undefined || inputs[key]?.mode === 'required'
            || (operation === 'check' && key === 'target' && inputs.target?.mode === 'optional'), 'Missing required binding or default for ' + key + '.');
        validateCombination(values);
        if (operation === 'check') {
            for (const label of [tool.success, tool.failure]) requireValid(label === undefined || bounded(label, 48), 'Use short outcome labels.');
            if (inputs.target.mode === 'optional' && inputs.target.default === undefined) requireValid(output.includes('total'), 'Optional checks must return a raw total.');
        } else requireValid(!tool.percentage && tool.success === undefined && tool.failure === undefined, 'Outcome settings require a check.');
        if (operation === 'integer' && output.includes('label')) requireValid(values.labels || inputs.labels?.mode === 'required', 'Bind labels before displaying them.');
        if (tool.queue) requireValid(operation === 'roll' && inputs.formula.mode === 'fixed' && !Object.keys(properties).length
            && parseDiceFormula(values.formula).reduce((sum, term) => sum + (term.count || 0), 0) <= 20, 'Queue only fixed raw rolls of at most 20 dice with no arguments.');
        if (tool.enabled === false) continue;
        if (tool.queue) {
            requireValid(++queuedCount <= 4 && values.formula.length <= 64 && !values.who && !values.for,
                'Use at most four anonymous queues with short formulas.');
        }
        policies.push(tool);
        if (!tool.queue) definitions.push({ type: 'function', function: { name, description,
            parameters: { type: 'object', properties, required, additionalProperties: false } } });
    }
    const queues = profile.queues === undefined ? [] : profile.queues;
    requireValid(Array.isArray(queues) && queuedCount + queues.length <= 4, 'Use up to four queues.');
    for (const queue of queues) {
        requireValid(record(queue), 'Invalid queue.');
        uniqueName(queue.name, names);
        const { rows, columns, instructions, exhaustion, fallback } = queue;
        requireValid(Number.isInteger(rows) && rows >= 1 && rows <= 32, 'Use 1–32 rows per queue.');
        requireValid(bounded(instructions, 600), 'Give each queue one line of instructions up to 600 characters.');
        requireValid(['stop', 'wrap', 'tool'].includes(exhaustion), 'Choose stop, wrap or tool on exhaustion.');
        if (exhaustion === 'tool') requireValid(definitions.some(d => d.function.name === fallback), 'Choose an enabled fallback tool.');
        requireValid(Array.isArray(columns) && columns.length && columns.length <= 8, 'Use 1–8 columns per queue.');
        const labels = new Set();
        for (const column of columns) {
            requireValid(record(column), 'Invalid queue column.');
            uniqueName(column.name, labels);
            const terms = bounded(column.formula, 64) && parseDiceFormula(column.formula);
            requireValid(terms && terms.reduce((n, term) => n + (term.count || 0), 0) <= 20,
                'Use a valid formula with up to 20 dice per column, such as 2d6+3.');
        }
    }
    requireValid((policies.length || queues.length) && JSON.stringify(definitions).length <= 16384, 'Enable at least one tool or queue and keep schemas under 16 KiB.');
    return { definitions, policies, queues };
}

export function renderCustomRoll(tool, args, rollDie = secureRollDie) {
    requireValid(record(args), 'Supply an argument object.');
    const v = {}, remaining = new Set(Object.keys(args));
    for (const [key, spec] of Object.entries(tool.inputs)) {
        if (spec.mode === 'disabled') continue;
        const alias = spec.name ?? key;
        if (spec.mode === 'fixed') v[key] = spec.value;
        else if (remaining.delete(alias)) v[key] = args[alias];
        else if (spec.mode === 'optional') {
            if (spec.default === undefined) continue;
            v[key] = spec.default;
        } else throw new DiceArgumentError('Supply ' + alias + '.');
        validateValue(key, v[key]);
    }
    requireValid(!remaining.size, 'Remove undeclared or fixed arguments.');
    validateCombination(v);
    const show = field => tool.output.includes(field);
    const title = [v.who, v.for && '(' + v.for + ')'].filter(Boolean).join(' ');
    const prefix = title ? title + ' · ' : '';
    const draw = sides => {
        const n = rollDie(sides);
        requireValid(Number.isInteger(n) && n >= 1 && n <= sides, 'Sample die must be 1–' + sides + '.');
        return n;
    };
    if (tool.operation === 'integer') {
        const n = draw(v.max - v.min + 1) + v.min - 1;
        return prefix + [show('total') && String(n), show('label') && v.labels[n - v.min]].filter(Boolean).join(' · ');
    }
    if (tool.operation === 'faces') return prefix + v.faces[draw(v.faces.length) - 1];
    if (tool.operation === 'choice') {
        const weights = v.weights || v.options.map(() => 1);
        let ticket = draw(weights.reduce((a, b) => a + b));
        return prefix + v.options[weights.findIndex(weight => (ticket -= weight) <= 0)];
    }
    const pool = tool.operation === 'pool', explode = tool.operation === 'explode';
    const formula = pool || explode ? (v.count || 1) + 'd' + v.sides : v.formula;
    const roll = rollDiceFormula(formula, { rollDie: draw });
    let total = Number(roll.total);
    let capHit = false;
    if (explode) {
        let extraDraws = 0;
        for (let i = 0; i < roll.rolls.length; i++) {
            if (Number(roll.rolls[i]) !== v.trigger) continue;
            if (extraDraws >= v.cap) {
                capHit = true;
                break;
            }
            const n = draw(v.sides);
            roll.rolls.push(String(n));
            total += n;
            extraDraws++;
        }
    }
    const parts = [formula];
    if (show('dice')) parts.push('[' + roll.rolls.join(', ') + ']');
    if (show('total')) parts.push('= ' + total);
    const lower = v.compare === 'lte';
    if (pool && show('matches')) parts.push('· matches ' + roll.rolls.filter(n => lower ? Number(n) <= v.target : Number(n) >= v.target).length);
    if (explode && capHit) parts.push('(extra draw limit reached)');
    if (tool.operation === 'check' && v.target !== undefined) {
        const margin = lower ? v.target - total : total - v.target;
        const line = [];
        if (show('comparison')) line.push(total + (lower ? ' ≤ ' : ' ≥ ') + v.target + (tool.percentage ? '%' : ''));
        if (show('outcome')) line.push((line.length ? '→ ' : '') + (margin >= 0 ? tool.success ?? 'SUCCESS' : tool.failure ?? 'FAILURE'));
        if (show('margin')) line.push('(margin ' + (margin >= 0 ? '+' : '') + margin + ')');
        if (line.length) return prefix + parts.join(' ') + '\n' + line.join(' ');
    }
    return prefix + parts.join(' ');
}

export const customRollFormat = 'For visible rolls use *(Label: dice or method → result with any target | Outcome)*. Example: *(Hacking: 3d6 → 11 vs 14 | Success)*. Use the actual rules and outcome labels, including degrees of success. Keep each roll on one line, plain text inside, one arrow and one pipe. Put each roll on its own line with a blank line before and after; never put narration on a roll line. For raw results omit the pipe and outcome. Never reveal hidden information.';

export function customGuidance(profile) {
    const { policies, queues } = compileCustomRng(profile);
    return ['<rng_system>', 'Use these mechanics in and out of combat. Commit targets before rolling and honor selected choice targets. Interpret ties, criticals and consequences under the game rules.',
        ...policies.map(tool => (tool.queue ? 'Use queue ' : 'Call ') + tool.name + ' — ' + tool.description),
        ...queues.map(q => 'Use queue ' + q.name + ' (' + q.columns.map(c => c.name + '=' + c.formula).join(', ') + ') — ' + q.instructions),
        customRollFormat,
        '</rng_system>'].join('\n');
}

export function customQueue(profile, rollDie) {
    const { policies, queues } = compileCustomRng(profile);
    const queued = policies.filter(tool => tool.queue);
    const blocks = [];
    if (queued.length) blocks.push(['Private rolls for this turn or combat batch. Start each list at 1. Consume in action order, reveal only used results. Never reuse or wrap. On exhaustion pause for the next turn. Do not spend rolls to propose choices.',
        ...queued.map(tool => tool.name + '\n' + Array.from({ length: 12 }, (_, i) =>
            (i + 1) + '. ' + renderCustomRoll(tool, {}, rollDie)).join('\n'))].join('\n'));
    for (const q of queues) {
        const end = q.exhaustion === 'wrap' ? 'Restart at row 1.'
            : q.exhaustion === 'tool' ? 'Call ' + q.fallback + ' for further rolls.' : 'Pause until the next turn.';
        blocks.push(['Private queue ' + q.name + ' for this turn or combat batch. Start at row 1. Reveal only used results. Do not spend rolls to propose choices.',
            q.instructions + ' On exhaustion: ' + end,
            ...Array.from({ length: q.rows }, (_, i) => (i + 1) + ': ' + q.columns.map(c =>
                c.name + '=' + rollDiceFormula(c.formula, { rollDie }).total).join(' '))].join('\n'));
    }
    return blocks.join('\n\n');
}
