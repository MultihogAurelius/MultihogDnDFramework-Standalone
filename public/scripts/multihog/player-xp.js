export function parseIntString(raw) {
    const cleaned = String(raw ?? '').replace(/,/g, '').trim();
    if (!/^\d+$/.test(cleaned)) return null;
    const parsed = Number.parseInt(cleaned, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Extract the inner body of a `[TAG]...[/TAG]` block from a State Memo.
 * @param {string} memo
 * @param {string} tag
 * @returns {string}
 */
export function extractMemoSection(memo, tag) {
    const cleanTag = String(tag || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!cleanTag || typeof memo !== 'string') return '';
    const match = memo.match(new RegExp(`\\[${cleanTag}\\]([\\s\\S]*?)\\[\\/${cleanTag}\\]`, 'i'));
    return match ? match[1].trim() : '';
}

/**
 * Read player progression from the character sheet or a legacy XP block.
 * Supports `Level: 3 | XP: 0/2,700`, `Total: 1,200 / 2,700 XP (Level 3)`, and multiline `Level:` + `XP:` lines.
 * @param {string} memo
 * @returns {{ level: number, currentXp: number, xpThreshold: number, raw: string } | null}
 */
export function parseXpBlock(memo) {
    return parseXpProgression(extractMemoSection(memo, 'CHARACTER'))
        ?? parseXpProgression(extractMemoSection(memo, 'XP'));
}

/** Automation needs exactly one level and one XP field on this actor's sheet. */
export function uniqueXpProgression(body) {
    const fields = /^\s*(?:\(\((?:XB|XPBAR)\)\)\s*)?(?:Level|XP|Experience|Total)\s*:/i;
    const lines = body.split(/\r?\n/).filter(line => fields.test(line) || isPlayerProgressionLine(line));
    if (!lines.every(isPlayerProgressionLine)) return null;
    const levels = lines.filter(line => /\bLevel\b/i.test(line));
    const totals = lines.filter(line => /\//.test(line));
    if (levels.length !== 1 || totals.length !== 1) return null;
    return parseXpProgression(body);
}

/** Parse progression fields from a memo block or an individual sheet. */
export function parseXpProgression(body) {
    const lines = body.split(/\r?\n/).map(line => line.trim().replace(/^\(\((?:XB|XPBAR)\)\)\s*/i, '')).filter(isPlayerProgressionLine);
    for (const line of lines) {
        const totalMatch = line.match(/Total:\s*([\d,]+)\s*\/\s*([\d,]+)\s*XP\s*\(\s*Level\s*(\d+)\s*\)/i);
        if (totalMatch) {
            const currentXp = parseIntString(totalMatch[1]);
            const xpThreshold = parseIntString(totalMatch[2]);
            const level = parseIntString(totalMatch[3]);
            if (level && level >= 1 && currentXp !== null && xpThreshold !== null) {
                return { level, currentXp, xpThreshold, ...floorFields(line), raw: body };
            }
        }
        const inlineMatch = line.match(/\bLevel\s+(\d+)\s*:\s*([\d,]+)\s*\/\s*([\d,]+)\s*XP\b/i)
            ?? line.match(/(?:Level\s*:?\s*(\d+)\s*\|?\s*)?(?:XP|Experience)\s*:\s*([\d,]+)\s*\/\s*([\d,]+)/i);
        if (inlineMatch) {
            const currentXp = parseIntString(inlineMatch[2]);
            const xpThreshold = parseIntString(inlineMatch[3]);
            let level = inlineMatch[1] ? parseIntString(inlineMatch[1]) : null;
            if (!level) {
                const levelLine = lines.map(field => field.match(/^Level[ \t]*:[ \t]*(\d+)$/i)).find(Boolean);
                level = levelLine ? parseIntString(levelLine[1]) : null;
            }
            if (level && level >= 1 && currentXp !== null && xpThreshold !== null) {
                return { level, currentXp, xpThreshold, ...floorFields(line), raw: body };
            }
        }
    }
    return null;
}

function floorFields(line) {
    const floor = line.match(/\|\s*XP Floor:\s*([\d,]+)\s*$/i);
    return floor ? { xpFloor: parseIntString(floor[1]) } : {};
}

/** Format a canonical progression line. */
export function formatXpBlockLine({ level, currentXp, xpThreshold, xpFloor }) {
    const fmt = n => Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');
    return `Level: ${level} | XP: ${fmt(currentXp)}/${fmt(xpThreshold)}` + (Number.isSafeInteger(xpFloor) ? ' | XP Floor: ' + fmt(xpFloor) : '');
}
const characterBlock = /\[CHARACTER\]([\s\S]*?)\[\/CHARACTER\]/i;
const legacyXpBlock = /\[XP\]([\s\S]*?)\[\/XP\]/i;
export function isPlayerProgressionLine(line) {
    const field = line.trim().replace(/\s*\|\s*XP Floor:\s*[\d,]+$/i, '').replace(/^\(\((?:XB|XPBAR)\)\)[ \t]*/i, '');
    return /^Level[ \t]*:[ \t]*\d+$/i.test(field)
        || /^(?:Level[ \t]*:?[ \t]*\d+[ \t]*\|?[ \t]*)?(?:XP|Experience)[ \t]*:[ \t]*[\d,]+[ \t]*\/[ \t]*[\d,]+$/i.test(field)
        || /^Level[ \t]+\d+[ \t]*:[ \t]*[\d,]+[ \t]*\/[ \t]*[\d,]+[ \t]*XP$/i.test(field)
        || /^Total:[ \t]*[\d,]+[ \t]*\/[ \t]*[\d,]+[ \t]*XP[ \t]*\([ \t]*Level[ \t]*\d+[ \t]*\)$/i.test(field);
}

function withoutProgression(body) {
    return body.split(/\r?\n/).filter(line => !isPlayerProgressionLine(line)).join('\n').trim();
}

export function isProgressionOnly(body) {
    return !!parseXpProgression(body) && !withoutProgression(body);
}

/** Replace the player progression fields and preserve the rest of the sheet. */
export function writeCharacterProgression(memo, progression) {
    const character = memo.match(characterBlock);
    if (!character) return memo;
    if (!progression && !parseXpProgression(character[1])) return memo;
    const body = withoutProgression(character[1]);
    const lines = body ? body.split('\n') : [];
    if (progression) lines.splice(1, 0, formatXpBlockLine(progression));
    return memo.replace(characterBlock, () => '[CHARACTER]\n' + lines.join('\n') + '\n[/CHARACTER]');
}

/** Fold legacy progression into an existing sheet without altering totals or thresholds. */
export function foldLegacyPlayerXp(memo) {
    if (typeof memo !== 'string') return memo;
    const character = memo.match(characterBlock);
    const legacy = memo.match(legacyXpBlock);
    const progression = legacy && parseXpProgression(legacy[1]);
    if (!character || !progression) return memo;
    const remaining = withoutProgression(legacy[1]);
    const result = parseXpProgression(character[1]) ? memo : writeCharacterProgression(memo, progression);
    return result.replace(legacyXpBlock, () => remaining ? '[XP]\n' + remaining + '\n[/XP]' : '').trim();
}
