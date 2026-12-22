import { extractMemoSection, foldLegacyPlayerXp, formatXpBlockLine, parseIntString, parseXpBlock, parseXpProgression, writeCharacterProgression } from './player-xp.js';
import { MAX_XP_LEVEL, clampXpLevel, getNextLevelXp, normalizeXpForLevel } from './xp-progression.js';
import { mergeTrackerMemo } from '../extensions/multihog/memo-processor.js';
import { actorName, memoActors } from './memo-actor-identity.js';

export { extractMemoSection, formatXpBlockLine, parseXpBlock, parseXpProgression } from './player-xp.js';
export { XP_LEVEL_THRESHOLDS as EXTENDED_XP_THRESHOLDS, getNextLevelXp as xpThresholdForLevel } from './xp-progression.js';

export const ASI_FEAT_LEVELS = Object.freeze([4, 8, 12, 16, 19]);
export const LEVEL_UP_MAX_DOCS_PER_SCOPE = 20;
export const LEVEL_UP_MAX_DOC_BYTES = 128 * 1024;
export const LEVEL_UP_MAX_TOTAL_BYTES = 512 * 1024;
export const LEVEL_UP_MAX_TOKENS_CAP = 200_000;
export const LEVEL_UP_SECTION_TAGS = Object.freeze(['CHARACTER', 'PARTY', 'BENCHED PARTY', 'ABILITIES', 'SPELLS']);
export const LEVEL_UP_CHOICE_STEPS = Object.freeze(['attribute', 'feature', 'bab', 'skills', 'spells', 'other']);

export function isLevelUpPrompt(message, targetLevel) {
    const extra = message?.extra;
    return Number.isInteger(targetLevel) && message?.is_system === true && extra?.multihogLevelUp === true && extra.targetLevel === targetLevel
        && ['proposal', 'clarify'].includes(extra.levelUpPhase);
}

export function findActiveLevelUpPrompt(messages, targetLevel) {
    const message = messages.findLast(entry => !(entry?.extra?.multihogLevelUp === true
        && entry.extra.levelUpPhase === 'choice' && entry.extra.targetLevel === targetLevel));
    return isLevelUpPrompt(message, targetLevel) ? message : null;
}

const textEncoder = new TextEncoder();

function byteLength(value) {
    return textEncoder.encode(String(value || '')).byteLength;
}
function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * Advance across cumulative thresholds while retaining total earned XP.
 * The rolledXp field retains its existing wire name.
 */
export function rolloverXp(level, currentXp) {
    const startingLevel = clampXpLevel(level);
    const { xp } = normalizeXpForLevel(startingLevel, currentXp);
    let targetLevel = startingLevel;
    while (targetLevel < MAX_XP_LEVEL && xp >= getNextLevelXp(targetLevel)) {
        targetLevel += 1;
    }

    return {
        targetLevel,
        rolledXp: xp,
        nextThreshold: getNextLevelXp(targetLevel),
        levelsGained: targetLevel - startingLevel,
    };
}

/**
 * Deterministically inspect a State Tracker memo transition for a level-up trigger.
 * Fires when either the parsed level integer increases OR `currentXp >= xpThreshold`.
 * Guards against duplicate triggers via `lastProcessedLevel` and active `pendingLevelUp`.
 * @param {{ previousMemo?: string, nextMemo?: string, lastProcessedLevel?: number|null, pendingLevelUp?: object|null }} params
 * @returns {{ previousLevel: number, newLevel: number, currentXp: number, xpThreshold: number, rolledXp: number, nextThreshold: number, triggerReason: string } | null}
 */
export function detectLevelUpTrigger({
    previousMemo = '',
    nextMemo = '',
    lastProcessedLevel = null,
    pendingLevelUp = null,
} = {}) {
    const next = parseXpBlock(nextMemo);
    if (!next) return null;
    const prev = parseXpBlock(previousMemo);

    const levelIncreased = prev !== null && next.level > prev.level;
    const xpThreshold = getNextLevelXp(next.level);
    const thresholdCrossed = next.level < MAX_XP_LEVEL && next.currentXp >= xpThreshold;
    if (!levelIncreased && !thresholdCrossed) return null;

    const rollover = rolloverXp(next.level, next.currentXp);
    const targetLevel = rollover.targetLevel;

    const processedLevel = Number.isInteger(lastProcessedLevel) && lastProcessedLevel >= 1
        ? lastProcessedLevel
        : null;
    if (processedLevel !== null && targetLevel <= processedLevel) return null;

    const pendingTarget = Number.isInteger(pendingLevelUp?.targetLevel) ? pendingLevelUp.targetLevel : null;
    if (pendingTarget !== null && pendingTarget >= targetLevel) return null;

    const baseLevel = prev
        ? prev.level
        : (thresholdCrossed ? next.level : Math.max(1, next.level - 1));
    const previousLevel = processedLevel !== null ? Math.max(baseLevel, processedLevel) : baseLevel;
    if (targetLevel <= previousLevel) return null;

    const triggerReason = levelIncreased && thresholdCrossed
        ? 'level-and-threshold'
        : levelIncreased ? 'level-increased' : 'xp-threshold-crossed';

    return {
        previousLevel,
        newLevel: targetLevel,
        currentXp: next.currentXp,
        xpThreshold,
        rolledXp: rollover.rolledXp,
        nextThreshold: rollover.nextThreshold,
        triggerReason,
    };
}

/** Format the authoritative cumulative XP line for a numeric level. */
export function formatCumulativeXpLine(level, rawXp) {
    const { xp, nextLevelXp } = normalizeXpForLevel(level, rawXp);
    return formatXpBlockLine({ level: clampXpLevel(level), currentXp: xp, xpThreshold: nextLevelXp });
}

/** Normalize player XP and any explicit level/XP fields in party sheets. */
export function normalizeTrackerMemoXp(memo) {
    if (typeof memo !== 'string') return memo;
    memo = foldLegacyPlayerXp(memo);
    const playerXp = parseXpBlock(memo);
    if (playerXp) {
        const { level, currentXp, xpThreshold } = playerXp;
        const { xp, nextLevelXp } = normalizeXpForLevel(level, currentXp);
        if (xp !== currentXp || nextLevelXp !== xpThreshold || level !== clampXpLevel(level)) {
            memo = extractMemoSection(memo, 'CHARACTER')
                ? writeCharacterProgression(memo, { level: clampXpLevel(level), currentXp: xp, xpThreshold: nextLevelXp })
                : memo.replace(/(\[XP\])[\s\S]*?(\[\/XP\])/i, (_, open, close) =>
                    `${open}\n${formatCumulativeXpLine(level, xp)}\n${close}`);
        }
    }
    return memo.replace(/\[(PARTY|BENCHED PARTY)\][\s\S]*?\[\/\1\]/gi, block =>
        block.replace(/\bLevel(\s*:?\s*)(\d+)([ \t]*(?:\|[ \t]*|\r?\n[ \t]*)XP[ \t]*:[ \t]*)([\d,]+)([ \t]*\/[ \t]*)([\d,]+)/gi,
            (line, separator, level, xpLabel, current, slash, threshold) => {
                const { xp, nextLevelXp } = normalizeXpForLevel(level, current);
                const normalizedLevel = clampXpLevel(level);
                if (normalizedLevel === Number(level) && xp === parseIntString(current) && nextLevelXp === parseIntString(threshold)) return line;
                return `Level${separator}${normalizedLevel}${xpLabel}${xp.toLocaleString('en-US')}${slash}${nextLevelXp.toLocaleString('en-US')}`;
            }));
}

/** Strip outer `[TAG]...[/TAG]` wrapper if the model accidentally included one inside `updatedMemoSections`. */
function unwrapSectionBody(tag, body) {
    const cleanTag = String(tag || '').trim().toUpperCase();
    const escaped = cleanTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return String(body || '')
        .trim()
        .replace(new RegExp(`^\\[${escaped}\\]\\s*`, 'i'), '')
        .replace(new RegExp(`\\s*\\[\\/${escaped}\\]$`, 'i'), '')
        .trim();
}

/**
 * Apply updated memo sections from the Level-Up Agent onto the committed State Memo,
 * preserving unrelated sections and enforcing cumulative player progression.
 * @param {string} currentMemo
 * @param {Record<string, string>} updatedMemoSections
 * @param {{ newLevel?: number, rolledXp?: number, nextThreshold?: number }} [xpState]
 * @returns {string}
 */
export function applyLevelUpMemoSections(currentMemo, updatedMemoSections = {}, xpState = {}) {
    const sections = asObject(updatedMemoSections) || {};
    if (xpState.actor && !xpState.actor.player) {
        const findRows = memo => memoActors({ currentMemo: memo })
            .filter(row => row.tag === 'PARTY' || row.tag === 'BENCHED PARTY');
        const select = rows => {
            const matches = rows.filter(row => actorName(row.label) === actorName(xpState.actor.label));
            if (matches.length !== 1) throw new Error('The level-up must include exactly one sheet for the selected companion.');
            const row = matches[0];
            const next = rows[rows.indexOf(row) + 1];
            const lines = row.content.split('\n');
            return { row, lines, end: next?.tag === row.tag ? next.line : lines.length };
        };
        const { row, lines, end } = select(findRows(currentMemo));
        const body = unwrapSectionBody(row.tag, sections[row.tag]);
        const updated = select(findRows(`[${row.tag}]\n${body}\n[/${row.tag}]`));
        const entry = updated.lines.slice(updated.row.line, updated.end).join('\n').trimEnd();
        const trailing = lines.slice(row.line, end).join('\n').match(/\s*$/)[0];
        lines.splice(row.line, end - row.line, entry + trailing);
        const pattern = new RegExp(`(\\[${row.tag}\\])([\\s\\S]*?)(\\[/${row.tag}\\])`, 'i');
        return currentMemo.replace(pattern, (_, open, original, close) =>
            open + original.replace(row.content, () => lines.join('\n')) + close);
    }
    let memo = currentMemo || '';
    const blocks = LEVEL_UP_SECTION_TAGS.flatMap(tag => {
        if (xpState.actor?.memoXp && (tag === 'PARTY' || tag === 'BENCHED PARTY')) return [];
        const body = unwrapSectionBody(tag, sections[tag]);
        return body ? ['[' + tag + ']\n' + body + '\n[/' + tag + ']'] : [];
    });
    if (xpState.actor) {
        for (const block of blocks) {
            const tag = block.slice(1, block.indexOf(']'));
            const pattern = new RegExp('\\[' + tag + '\\][\\s\\S]*?\\[/' + tag + '\\]', 'i');
            memo = pattern.test(memo) ? memo.replace(pattern, () => block) : memo + '\n' + block;
        }
    } else if (blocks.length) {
        memo = mergeTrackerMemo(memo, blocks.join('\n\n'), { allowBench: false }).memo;
    }

    if (xpState.actor?.memoXp) return memo;
    const level = xpState.actor?.reverse ? xpState.actor.previousLevel : xpState.newLevel;
    const earned = Number.isInteger(level) && level >= 1
        ? { level, currentXp: xpState.rolledXp, xpThreshold: xpState.actor?.nextThreshold ?? getNextLevelXp(level) }
        : parseXpProgression(unwrapSectionBody('XP', sections.XP)) ?? parseXpBlock(currentMemo);
    if (earned && extractMemoSection(memo, 'CHARACTER')) {
        return writeCharacterProgression(foldLegacyPlayerXp(memo), earned);
    }
    // Old progression records can lack a sheet. Keep their earned XP until a sheet exists.
    if (earned) {
        const legacy = '[XP]\n' + formatXpBlockLine(earned) + '\n[/XP]';
        return /\[XP\][\s\S]*?\[\/XP\]/i.test(memo)
            ? memo.replace(/\[XP\][\s\S]*?\[\/XP\]/i, () => legacy)
            : [memo, legacy].filter(Boolean).join('\n\n');
    }
    return foldLegacyPlayerXp(memo);
}

/**
 * Extract only the compact sections needed by the Level-Up Agent from a State Memo.
 * Never dumps unrelated lorebook entries or full inventory clutter.
 * @param {string} memo
 * @returns {{ xp: string, character: string, party: string, benchedParty: string, abilities: string, spells: string, equipment: string }}
 */
export function extractFocusedTrackerContext(memo) {
    const inventoryBody = extractMemoSection(memo, 'INVENTORY');
    const xp = parseXpBlock(memo);
    const equipmentLines = inventoryBody
        ? inventoryBody
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => /^Gear:/i.test(line) || /\[E\]/i.test(line))
        : [];
    return {
        xp: xp ? formatXpBlockLine(xp) : '',
        character: extractMemoSection(memo, 'CHARACTER'),
        party: extractMemoSection(memo, 'PARTY'),
        benchedParty: extractMemoSection(memo, 'BENCHED PARTY'),
        abilities: extractMemoSection(memo, 'ABILITIES'),
        spells: extractMemoSection(memo, 'SPELLS'),
        equipment: equipmentLines.join('\n'),
    };
}

/** True when `level` is a standard ASI/Feat progression milestone. */
export function isAsiFeatLevel(level) {
    return ASI_FEAT_LEVELS.includes(Number(level));
}

/** Validate global/campaign Level-Up Reference Documents array for SQLite commits. */
export function invalidLevelUpReferenceDocs(value, changed = []) {
    for (const key of ['levelUpReferenceDocs', 'campaignLevelUpReferenceDocs', 'progressionLibrary']) {
        if (!changed.includes(key) || value[key] === undefined) continue;
        const docs = value[key];
        if (!Array.isArray(docs)) return `${key} must be an array of reference documents.`;
        if (docs.length > LEVEL_UP_MAX_DOCS_PER_SCOPE) return `${key} cannot exceed ${LEVEL_UP_MAX_DOCS_PER_SCOPE} documents.`;
        let totalBytes = 0;
        const seenIds = new Set();
        for (const doc of docs) {
            if (!asObject(doc)) return `Each entry in ${key} must be an object.`;
            if (typeof doc.id !== 'string' || !doc.id.trim() || doc.id.length > 128 || /[\x00-\x1f]/.test(doc.id)) {
                return 'Level-Up reference document IDs must be bounded non-empty strings.';
            }
            if (seenIds.has(doc.id)) return 'Duplicate Level-Up reference document IDs are not allowed.';
            seenIds.add(doc.id);
            if (typeof doc.title !== 'string' || !doc.title.trim() || doc.title.length > 160 || /[\x00-\x1f]/.test(doc.title)) {
                return 'Level-Up reference document titles must be non-empty strings up to 160 characters.';
            }
            if (typeof doc.content !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(doc.content)) {
                return 'Level-Up reference document content must be valid plain text.';
            }
            const docBytes = byteLength(doc.content);
            if (docBytes > LEVEL_UP_MAX_DOC_BYTES) {
                return `Level-Up reference document "${doc.title}" exceeds the ${LEVEL_UP_MAX_DOC_BYTES / 1024} KB limit.`;
            }
            totalBytes += docBytes;
            if (doc.enabled !== undefined && typeof doc.enabled !== 'boolean') {
                return 'Level-Up reference document enabled flag must be boolean.';
            }
            if (doc.updatedAt !== undefined && (!Number.isFinite(Number(doc.updatedAt)) || Number(doc.updatedAt) < 0)) {
                return 'Level-Up reference document updatedAt must be a non-negative timestamp.';
            }
        }
        if (totalBytes > LEVEL_UP_MAX_TOTAL_BYTES) {
            return `${key} total content exceeds the ${LEVEL_UP_MAX_TOTAL_BYTES / 1024} KB limit.`;
        }
    }
    return null;
}

/** Validate `lastProcessedLevel` and `pendingLevelUp` tracker fields for SQLite commits. */
export function invalidLevelUpTrackerState(value, changed = []) {
    if (changed.includes('lastProcessedLevel') && value.lastProcessedLevel !== undefined && value.lastProcessedLevel !== null) {
        const lvl = value.lastProcessedLevel;
        if (!Number.isSafeInteger(lvl) || lvl < 1 || lvl > 20) {
            return 'lastProcessedLevel must be null or an integer between 1 and 20.';
        }
    }
    if (changed.includes('pendingLevelUp') && value.pendingLevelUp !== undefined && value.pendingLevelUp !== null) {
        const pending = asObject(value.pendingLevelUp);
        if (!pending) return 'pendingLevelUp must be null or an object.';
        if (!Number.isSafeInteger(pending.previousLevel) || pending.previousLevel < 1 || (!pending.actor?.memoXp && pending.previousLevel > 19)) {
            return 'pendingLevelUp.previousLevel must be an integer between 1 and 19.';
        }
        if (!Number.isSafeInteger(pending.targetLevel) || pending.targetLevel <= pending.previousLevel || (!pending.actor?.memoXp && pending.targetLevel > 20)) {
            return 'pendingLevelUp.targetLevel must be an integer greater than previousLevel up to 20.';
        }
        for (const numKey of ['currentXp', 'xpThreshold', 'rolledXp', 'nextThreshold']) {
            if (pending[numKey] !== undefined && (!Number.isSafeInteger(pending[numKey]) || pending[numKey] < 0)) {
                return `pendingLevelUp.${numKey} must be a non-negative integer.`;
            }
        }
        if (pending.choicePrompt !== undefined && (typeof pending.choicePrompt !== 'string' || byteLength(pending.choicePrompt) > 16 * 1024)) {
            return 'pendingLevelUp.choicePrompt must be a bounded string.';
        }
        if (pending.requiresChoiceReason !== undefined && (typeof pending.requiresChoiceReason !== 'string' || pending.requiresChoiceReason.length > 512)) {
            return 'pendingLevelUp.requiresChoiceReason must be a bounded string.';
        }
        if (pending.precomputedGains !== undefined && !asObject(pending.precomputedGains)) {
            return 'pendingLevelUp.precomputedGains must be an object.';
        }
        if (pending.createdAt !== undefined && (!Number.isFinite(Number(pending.createdAt)) || Number(pending.createdAt) < 0)) {
            return 'pendingLevelUp.createdAt must be a non-negative timestamp.';
        }
    }
    return null;
}

/** Validate `levelUpMaxTokens` for SQLite commits. */
export function invalidLevelUpMaxTokens(value, changed = []) {
    if (!changed.includes('levelUpMaxTokens') || value.levelUpMaxTokens === undefined) return null;
    const raw = value.levelUpMaxTokens;
    if (!Number.isSafeInteger(raw) || raw < 0 || raw > LEVEL_UP_MAX_TOKENS_CAP) {
        return `levelUpMaxTokens must be an integer between 0 and ${LEVEL_UP_MAX_TOKENS_CAP}.`;
    }
    return null;
}
