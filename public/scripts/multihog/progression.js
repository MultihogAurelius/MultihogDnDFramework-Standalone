import { XP_LEVEL_THRESHOLDS as floors } from './xp-progression.js';

export const attackProgression = `Use BAB alone to unlock primary weapon attacks at BAB +6, +11 and +16 (2, 3 and 4 attacks respectively). Start with one attack even at BAB +0. Subtract 5 cumulatively from the first modified attack total for each iterative attack. No overall attack cap.
Dual wielding adds one offhand attack at its own weapon total minus 5. Improved and Greater Two-Weapon Fighting add offhand attacks at minus 10 and minus 15 respectively. Omit ability modifiers from offhand damage unless explicitly granted. Use listed natural attack routines separately from BAB progression. Apply explicit class, feat and homebrew exceptions. Keep temporary attacks such as Haste off the permanent sheet.`;

const tracks = {
    'heavy martial': [12, 1, 'Fortitude', 2],
    martial: [10, 1, 'Fortitude', 2],
    skirmisher: [8, .75, 'Reflex', 4],
    hybrid: [8, .75, 'Fortitude Will', 2],
    specialist: [8, .75, 'Reflex Will', 6],
    spellcaster: [6, .5, 'Will', 2],
    noncombatant: [6, .15, 'Will', 4],
};

const slots = {
    full: '2 3 42 43 432 433 4331 4332 43331 43332 433321 433321 4333211 4333211 43332111 43332111 433321111 433331111 433332111 433332211',
    half: '- 2 3 3 42 42 43 43 432 432 433 433 4331 4331 4332 4332 43331 43331 43332 43332',
    third: '- - 2 3 3 3 42 42 42 43 43 43 432 432 432 433 433 433 4331 4331',
};

/** Maximum spell slots by tier, starting at tier 1. */
export function spellSlotsAtLevel(casting, level) {
    const row = Object.hasOwn(slots, casting) ? slots[casting].split(' ')[level - 1] : undefined;
    return row && row !== '-' ? Array.from(row, Number) : [];
}

export function benchReward(level, weight, outcome, span = floors[level] - floors[level - 1]) {
    const factor = { routine: 0, minor: 2, standard: 4, major: 8 }[weight];
    const result = { criticalSuccess: 6, success: 4, failure: 1, criticalFailure: 0 }[outcome];
    return Math.floor(span * factor * result / 160) || 0;
}

export function conAdjustment(contributions, before, after) {
    if (![before, after].every(Number.isInteger) || !Array.isArray(contributions)
        || !contributions.every(n => Number.isInteger(n) && n > 0)) return undefined;
    const total = mod => contributions.reduce((sum, n) => sum + Math.max(1, n + mod), 0);
    return total(after) - total(before);
}

export function suggestLevel({ level, includeXp = true, archetype, casting, int, con, dex, wis, hpMode = 'fixed', rolls, hp, maxHp,
    previousCon, contributions }, roll = die => Math.floor(Math.random() * die) + 1) {
    if (!Number.isInteger(level) || !Object.hasOwn(floors, level - 1)) return {};
    const advice = {
        level, ...(includeXp ? { xpMin: floors[level - 1], xpMax: level < 20 ? floors[level] - 1 : null } : {}),
        feat: level === 1 || level % 3 === 0,
        attribute: level % 4 === 0, feature: level === 1 || level % 2 === 0,
    };
    const start = { full: 1, half: 2, third: 3 }[casting];
    if (level >= start) {
        advice.slots = spellSlotsAtLevel(casting, level);
        advice.newSpells = casting === 'full' ? (level === 1 ? 4 : 2)
            : level === start ? 2 : casting === 'half' ? 1 : level % 2;
        advice.newCantrips = level === start ? (start === 1 ? 3 : 2) : Number([4, 10].includes(level));
    }
    const key = typeof archetype === 'string' ? archetype.trim().toLowerCase() : '';
    if (!Object.hasOwn(tracks, key)) return advice;
    const [die, rate, strong, ranks] = tracks[key];
    advice.bab = Math.floor(level * rate);
    if (advice.bab >= 6) advice.secondAttack = advice.bab - 5;
    if (advice.bab >= 11) advice.thirdAttack = advice.bab - 10;
    if (advice.bab >= 16) advice.fourthAttack = advice.bab - 15;
    for (const [save, mod] of Object.entries({ Fortitude: con, Reflex: dex, Will: wis })) {
        const base = strong.includes(save) ? 2 + Math.floor(level / 2) : Math.floor(level / 3);
        advice[save] = Number.isInteger(mod) ? { base, total: base + mod } : { base };
    }
    if (Number.isInteger(int)) advice.skillRanks = Math.max(1, ranks + Math.floor(int / 2));
    const mode = level === 1 ? 'maximum' : hpMode;
    const count = mode === 'higher' ? 2 : ['roll', 'minimum'].includes(mode) ? 1 : 0;
    advice.rolls = rolls ?? Array.from({ length: count }, () => roll(die));
    if (advice.rolls.length !== count || !advice.rolls.every(n => Number.isInteger(n) && n >= 1 && n <= die)) return advice;
    const result = Math.max(...advice.rolls);
    const contribution = { maximum: die, fixed: die / 2 + 1, roll: result, minimum: Math.max(result, die / 2), higher: result }[mode];
    if (!Number.isFinite(contribution)) return advice;
    advice.contribution = contribution;
    if (Number.isInteger(con)) {
        const delta = contributions?.length === level - 1 ? conAdjustment(contributions, previousCon, con) : undefined;
        advice.hpGain = Math.max(1, contribution + con) + (delta ?? 0);
        if ([hp, maxHp].every(Number.isInteger) && level > 1) {
            advice.hp = hp + advice.hpGain;
            advice.maxHp = maxHp + advice.hpGain;
        }
    }
    return advice;
}
