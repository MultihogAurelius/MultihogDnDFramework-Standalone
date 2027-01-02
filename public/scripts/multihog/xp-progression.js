/** Cumulative XP required to reach each level (index 0 = Level 1). */
export const XP_LEVEL_THRESHOLDS = Object.freeze([
    0, 300, 900, 2_700, 6_500, 14_000, 23_000, 34_000, 48_000, 64_000,
    85_000, 100_000, 120_000, 140_000, 165_000, 195_000, 225_000, 265_000, 305_000, 355_000,
]);

export const MAX_XP_LEVEL = XP_LEVEL_THRESHOLDS.length;

export function clampXpLevel(level) {
    return Math.max(1, Math.min(MAX_XP_LEVEL, Number.parseInt(String(level), 10) || 1));
}

export function getXpFloorForLevel(level) {
    return XP_LEVEL_THRESHOLDS[clampXpLevel(level) - 1];
}

export function getNextLevelXp(level) {
    return XP_LEVEL_THRESHOLDS[Math.min(clampXpLevel(level), MAX_XP_LEVEL - 1)];
}

export function normalizeXpForLevel(level, rawXp) {
    const xp = Number(typeof rawXp === 'string' ? rawXp.replace(/,/g, '') : rawXp);
    return {
        xp: Math.max(Number.isFinite(xp) ? xp : 0, getXpFloorForLevel(level)),
        nextLevelXp: getNextLevelXp(level),
    };
}

/**
 * Return the cumulative XP floor required to reach `level` (0 for Level 1),
 * or `null` when `level` is missing or invalid.
 * @param {number|string|null|undefined} level
 * @returns {number|null}
 */
export function getLevelThreshold(level) {
    const lvl = Number.parseInt(String(level ?? '').trim(), 10);
    if (!Number.isInteger(lvl) || lvl < 1) return null;
    return getXpFloorForLevel(lvl);
}

/**
 * Compute XP progress bar fill percentage (0–100) within the current level segment.
 * Falls back safely for missing levels, max-level caps, and custom/non-standard XP curves.
 * @param {number} currentXp
 * @param {number} nextLevelXp
 * @param {number|string|null|undefined} [level]
 * @param {number} [memoFloor]
 * @returns {number}
 */
export function computeXpBarPercentage(currentXp, nextLevelXp, level, memoFloor) {
    const cur = Number(currentXp);
    const max = Number(nextLevelXp);
    if (!Number.isFinite(cur) || !Number.isFinite(max) || max <= 0) return 0;

    const lvl = Number.parseInt(String(level ?? '').trim(), 10);
    if (memoFloor !== undefined) return max > memoFloor ? Math.min(100, Math.max(0, (cur - memoFloor) / (max - memoFloor) * 100)) : 0;
    const floorXp = getLevelThreshold(level);
    if (floorXp === null) {
        return Math.min(100, Math.max(0, (cur / max) * 100));
    }
    if (floorXp < max) {
        const span = max - floorXp;
        return Math.min(100, Math.max(0, ((cur - floorXp) / span) * 100));
    }
    if (Number.isInteger(lvl) && lvl >= MAX_XP_LEVEL && cur >= floorXp) {
        return 100;
    }
    return Math.min(100, Math.max(0, (cur / max) * 100));
}

export function formatXpTablePromptBlock(title = 'Cumulative XP by level (XP_TABLE)') {
    const entries = XP_LEVEL_THRESHOLDS.map((xp, index) => `Level ${index + 1}: ${xp.toLocaleString('en-US')}`);
    const rows = [];
    for (let index = 0; index < entries.length; index += 5) {
        rows.push(entries.slice(index, index + 5).join(' | '));
    }
    return `${title}\n${rows.join('\n')}`;
}
