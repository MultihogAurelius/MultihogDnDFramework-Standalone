/**
 * Pure, DOM-free runner for SillyTavern prompt-time regex scripts.
 *
 * Mirrors the `isPrompt: true` path of `public/scripts/extensions/regex/engine.js`
 * so GLOBAL, SCOPED (character), and PRESET regex scripts run inside Multihog's
 * server-side prompt composer without requiring the browser chat pipeline.
 */

export const REGEX_PLACEMENT = Object.freeze({
    USER_INPUT: 1,
    AI_OUTPUT: 2,
    SLASH_COMMAND: 3,
    WORLD_INFO: 5,
    REASONING: 6,
});

export const SUBSTITUTE_FIND_REGEX = Object.freeze({
    NONE: 0,
    RAW: 1,
    ESCAPED: 2,
});

function sanitizeRegexMacro(value) {
    return (value && typeof value === 'string')
        ? value.replaceAll(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/gs, ch => {
            switch (ch) {
                case '\n': return '\\n';
                case '\r': return '\\r';
                case '\t': return '\\t';
                case '\v': return '\\v';
                case '\f': return '\\f';
                case '\0': return '\\0';
                default: return '\\' + ch;
            }
        })
        : value;
}

/**
 * Parse a SillyTavern regex string (`/pattern/flags` or plain pattern).
 * @param {string} input
 * @returns {RegExp|null}
 */
export function regexFromString(input) {
    if (typeof input !== 'string' || !input) return null;
    try {
        const match = input.match(/(\/?)(.+)\1([a-z]*)/i);
        if (!match) return null;
        if (match[3] && !/^(?!.*?(.).*?\1)[gimsuy]+$/i.test(match[3])) {
            return new RegExp(input);
        }
        return new RegExp(match[2], match[3]);
    } catch {
        return null;
    }
}

function filterTrimStrings(value, trimStrings, expandMacros) {
    if (!Array.isArray(trimStrings) || !trimStrings.length) return value;
    let out = value;
    for (const rawTrim of trimStrings) {
        if (typeof rawTrim !== 'string' || !rawTrim) continue;
        const trim = expandMacros ? expandMacros(rawTrim) : rawTrim;
        if (trim) out = out.replaceAll(trim, '');
    }
    return out;
}

/**
 * True if a script can participate in outgoing prompt composition (`isPrompt: true`).
 * @param {object} script
 * @returns {boolean}
 */
export function isPromptRegexScript(script) {
    if (!script || script.disabled) return false;
    if (typeof script.findRegex !== 'string' || !script.findRegex) return false;
    if (typeof script.replaceString !== 'string') return false;
    if (!Array.isArray(script.placement)) return false;
    if (!script.placement.includes(REGEX_PLACEMENT.USER_INPUT) && !script.placement.includes(REGEX_PLACEMENT.AI_OUTPUT)) {
        return false;
    }
    return Boolean(script.promptOnly) || (!script.markdownOnly && !script.promptOnly);
}

/**
 * True if a script applies to World Info text during prompt composition (`isPrompt: true`).
 * @param {object} script
 * @returns {boolean}
 */
export function isWorldInfoRegexScript(script) {
    if (!script || script.disabled) return false;
    if (typeof script.findRegex !== 'string' || !script.findRegex) return false;
    if (typeof script.replaceString !== 'string') return false;
    if (!Array.isArray(script.placement) || !script.placement.includes(REGEX_PLACEMENT.WORLD_INFO)) {
        return false;
    }
    return Boolean(script.promptOnly) || (!script.markdownOnly && !script.promptOnly);
}

/**
 * Apply SillyTavern regex scripts to a single prompt message string (`isPrompt: true`).
 * @param {string} rawString
 * @param {Array<object>} scripts
 * @param {{ placement: number, depth?: number, expandMacros?: (value: string) => string }} options
 * @returns {string}
 */
export function applyPromptRegexScripts(rawString, scripts, { placement, depth, expandMacros } = {}) {
    if (typeof rawString !== 'string' || !rawString || !Array.isArray(scripts) || !scripts.length || placement == null) {
        return typeof rawString === 'string' ? rawString : '';
    }
    let finalString = rawString;
    for (const script of scripts) {
        if (!script || script.disabled || typeof script.findRegex !== 'string' || !script.findRegex) continue;
        if (typeof script.replaceString !== 'string') continue;
        if (!(script.promptOnly || (!script.markdownOnly && !script.promptOnly))) continue;
        if (!Array.isArray(script.placement) || !script.placement.includes(placement)) continue;

        if (typeof depth === 'number') {
            if (script.minDepth !== null && script.minDepth !== undefined && script.minDepth !== '' && !Number.isNaN(Number(script.minDepth))) {
                const minDepth = Number(script.minDepth);
                if (minDepth >= -1 && depth < minDepth) continue;
            }
            if (script.maxDepth !== null && script.maxDepth !== undefined && script.maxDepth !== '' && !Number.isNaN(Number(script.maxDepth))) {
                const maxDepth = Number(script.maxDepth);
                if (maxDepth >= 0 && depth > maxDepth) continue;
            }
        }

        let pattern = script.findRegex;
        const subMode = Number(script.substituteRegex || 0);
        if (expandMacros) {
            if (subMode === SUBSTITUTE_FIND_REGEX.RAW) {
                pattern = expandMacros(pattern);
            } else if (subMode === SUBSTITUTE_FIND_REGEX.ESCAPED) {
                pattern = sanitizeRegexMacro(expandMacros(pattern));
            }
        }

        const regex = regexFromString(pattern);
        if (!regex) continue;

        finalString = finalString.replace(regex, function (...args) {
            const replaceTemplate = script.replaceString.replace(/{{match}}/gi, '$0');
            const replaced = replaceTemplate.replaceAll(/\$(\d+)|\$<([^>]+)>/g, (_, num, groupName) => {
                let captured = '';
                if (num !== undefined) {
                    captured = args[Number(num)];
                } else if (groupName) {
                    const groups = args[args.length - 1];
                    captured = groups && typeof groups === 'object' ? groups[groupName] : '';
                }
                if (!captured || typeof captured !== 'string') return '';
                return filterTrimStrings(captured, script.trimStrings, expandMacros);
            });
            return expandMacros ? expandMacros(replaced) : replaced;
        });
    }
    return finalString;
}
