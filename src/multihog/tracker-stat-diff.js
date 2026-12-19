const COMMAND_TAG = /\[[ \t]*\/?[ \t]*STAT_DIFF(?=[ \t\]\r\n]|$)[^\]\r\n]*(?:\]|$)/gim;
const SECTION_TAG = /\[(\/)?([^\][\r\n]+)\]/g;
const FIELDS = ['Scope', 'Entity', 'Category', 'Item', 'Change'];
const MAX_COMMANDS = 16;
const MAX_FIELD_LENGTH = 160;
const REST_LAST_LINE = /^Last Rest:[ \t]*(.*)$/im;

export function hasStatDiffCollision(memo, customFields) {
    return /\[\s*\/?\s*STAT_DIFF\s*\]/i.test(memo)
        || (Array.isArray(customFields) && customFields.some(field => typeof field?.tag === 'string'
            && field.tag.trim().toUpperCase() === 'STAT_DIFF'));
}

/**
 * Find paired sections and retain their original bounds. Inline bracket
 * annotations with no closing tag do not create sections.
 */
function trackerSections(memo) {
    const sections = [];
    const open = new Map();
    for (const match of memo.matchAll(SECTION_TAG)) {
        const tag = match[2].trim().toUpperCase();
        const start = match.index;
        const end = start + match[0].length;
        const pending = open.get(tag) || [];
        if (!match[1]) {
            pending.push({ tag, start, bodyStart: end });
            open.set(tag, pending);
        } else if (pending.length) {
            const section = pending.pop();
            sections.push({ ...section, bodyEnd: start, end });
        }
    }
    return sections.sort((a, b) => a.start - b.start);
}

function topLevelSections(memo) {
    const sections = trackerSections(memo);
    return sections.filter(section => !sections.some(other => other.start < section.start && other.end >= section.end));
}

function invalid(reason) {
    return { error: reason, requests: [], memo: '' };
}

/** Strip standalone commands before ordinary memo output is interpreted. */
export function extractStatDiffs(response, enabled) {
    const tags = [];
    for (const tag of response.matchAll(COMMAND_TAG)) {
        if (!enabled) return invalid('STAT_DIFF is unavailable for this Tracker turn.');
        if (tags.length >= MAX_COMMANDS * 2) return invalid('Too many STAT_DIFF commands.');
        tags.push(tag);
    }
    const unwrapped = response.replace(/<\/?memo>/gi, '').trim();
    const noChange = /^NO_CHANGES_DETECTED\b/im.test(unwrapped);
    if (enabled && noChange && !/^NO_CHANGES_DETECTED$/i.test(unwrapped)) return invalid('NO_CHANGES_DETECTED must appear alone.');
    if (tags.length % 2) return invalid('STAT_DIFF tags must be paired.');
    if (!tags.length) return { requests: [], memo: response };
    const sections = trackerSections(response).filter(section => section.tag !== 'STAT_DIFF');
    const pairedOpenings = new Set(sections.map(section => section.start));
    const unclosed = [...response.matchAll(/^[ \t]*(\[[A-Z][A-Z_ ]*\])[ \t]*\r?$/gm)]
        .map(match => match.index + match[0].indexOf(match[1]))
        .filter(start => !pairedOpenings.has(start) && !tags.some(tag => tag.index === start));
    const requests = [];
    const selectors = new Set();
    let memo = '';
    let end = 0;
    for (let i = 0; i < tags.length; i += 2) {
        const start = tags[i].index;
        const close = tags[i + 1].index;
        const after = close + tags[i + 1][0].length;
        if (tags[i][0] !== '[STAT_DIFF]' || tags[i + 1][0] !== '[/STAT_DIFF]'
            || sections.some(section => start < section.end && after > section.start)
            || unclosed.some(offset => offset < start)
            || response.slice(response.lastIndexOf('\n', start - 1) + 1, start).trim()
            || response.slice(after, response.indexOf('\n', after) < 0 ? undefined : response.indexOf('\n', after)).trim()) {
            return invalid('Return each STAT_DIFF as a standalone block outside memo sections.');
        }
        const body = response.slice(start + tags[i][0].length, close);
        if (body.length > FIELDS.length * (MAX_FIELD_LENGTH + 24)) return invalid('STAT_DIFF fields are too long.');
        const lines = body.split(/\r?\n/);
        if (lines.length !== FIELDS.length + 2 || lines[0].trim() || lines.at(-1).trim()) {
            return invalid('STAT_DIFF requires exactly five single-line fields.');
        }
        const values = FIELDS.map((field, j) => {
            const line = lines[j + 1];
            const colon = line.indexOf(':');
            return colon >= 0 && line.slice(0, colon).trim() === field ? line.slice(colon + 1).trim() : '';
        });
        if (values.some(value => !value || value.length > MAX_FIELD_LENGTH || /[\r\n\u2028\u2029]/.test(value))) {
            return invalid('Use the required STAT_DIFF fields in order.');
        }
        const [scope, entity, category, item, amount] = values;
        const change = Number(amount);
        const level = Number(item.match(/^Level ([1-9]\d*) Slot$/)?.[1]);
        if (!['PLAYER', 'PARTY'].includes(scope) || category !== 'Spells' || !Number.isSafeInteger(level)
            || !/^-\d+$/.test(amount) || !Number.isSafeInteger(change) || change >= 0) {
            return invalid('STAT_DIFF currently supports only confirmed spell-slot expenditure.');
        }
        const key = JSON.stringify([scope, entity, level]);
        if (selectors.has(key)) return invalid('Combine spends for the same STAT_DIFF target into one command.');
        selectors.add(key);
        requests.push({ scope, entity, item, level, change });
        memo += response.slice(end, start);
        end = after;
    }
    return { requests, memo: memo + response.slice(end) };
}

function sectionsFor(sections, tag) {
    return sections.filter(section => section.tag === tag && !sections.some(other =>
        other.tag !== tag && other.start < section.start && other.end >= section.end));
}

function linesIn(memo, sections, section) {
    const body = memo.slice(section.bodyStart, section.bodyEnd);
    const nested = sections.filter(other => other.start >= section.bodyStart && other.start < section.bodyEnd);
    return [...body.matchAll(/[^\r\n]+/g)].flatMap(line => {
        const start = section.bodyStart + line.index;
        const contentStart = start + line[0].length - line[0].trimStart().length;
        return nested.some(other => other.start <= contentStart && other.end > contentStart) ? [] : [{ text: line[0], start }];
    });
}

function sheetHeader(line) {
    const label = line.trim().replace(/^[-*+•–—][ \t]+/, '');
    if (/^(?:Combat|Gear|Proficiencies|Attr|Saves|Skills|Traits|Feats|Abilities|Spells|HD|Status):/i.test(label)) return null;
    const owner = label.match(/^(.+?):[ \t]*(?:(?:\(\([^)]*\)\))[ \t]*)*[+-]?[\d,]+(?:[ \t]*\/[ \t]*[\d,]+)?[ \t]+HP\b/i)?.[1]?.trim();
    const boundary = owner || label.match(/^(.+?\([^()]+\))\s*:|^(.+?):[ \t]*(?:Benched|HP)\b/i)?.slice(1).find(Boolean);
    return boundary && { owner, entity: boundary.trim().replace(/[ \t]+\([^()]+\)$/, '') };
}

function resolveSlot(memo, modules, { scope, entity, level }) {
    const player = scope === 'PLAYER';
    const sheetTag = player ? 'CHARACTER' : 'PARTY';
    const slotTag = player ? 'SPELLS' : 'PARTY';
    if (!modules.spells || !modules[sheetTag.toLowerCase()]) return { reason: 'module-disabled' };
    const sections = trackerSections(memo);
    const sheets = sectionsFor(sections, sheetTag);
    const slotSections = player ? sectionsFor(sections, slotTag) : sheets;
    if (sheets.length > 1 || slotSections.length > 1) return { reason: 'duplicate-section' };
    if (sheets.length !== 1 || slotSections.length !== 1) return { reason: 'missing-section' };
    const lines = linesIn(memo, sections, sheets[0]);
    const headers = lines.flatMap(({ text }, index) => {
        const header = sheetHeader(text);
        return header ? [{ ...header, index }] : [];
    });
    const matches = headers.filter(header => header.entity === entity);
    if (matches.length > 1 || (player && headers.length > 1)) return { reason: 'ambiguous-owner' };
    if (!matches[0]?.owner) return { reason: 'missing-owner' };
    const header = matches[0];
    const nextHeader = headers[headers.indexOf(header) + 1];
    const slotLines = player ? linesIn(memo, sections, slotSections[0]) : lines.slice(header.index + 1, nextHeader?.index);
    const prefix = player ? /^[ \t]*Level[ \t]+(\d+)\b/i : /^[ \t]*Spells:[ \t]*Level[ \t]+(\d+)\b/i;
    const rows = slotLines.flatMap(line => {
        const match = line.text.match(prefix);
        return match && Number(match[1]) === level ? [{ ...line, prefixLength: match[0].length }] : [];
    });
    if (rows.length !== 1) return { reason: rows.length ? 'duplicate-row' : 'missing-row' };
    const row = rows[0];
    const counter = row.text.slice(row.prefixLength).match(/^([ \t]+\([ \t]*)(\d+)([ \t]*\/[ \t]*)(\d+)[ \t]*\)[ \t]*:/);
    if (!counter) return { reason: 'invalid-counter' };
    const oldValue = Number(counter[2]);
    const maximum = Number(counter[4]);
    if (!Number.isSafeInteger(oldValue) || !Number.isSafeInteger(maximum) || oldValue > maximum) return { reason: 'invalid-counter' };
    const start = row.start + row.prefixLength + counter[1].length;
    return { start, end: start + counter[2].length, digits: counter[2], counter: counter[0], oldValue, maximum,
        owner: header.owner, row: row.text.trim() };
}

function sameSlot(a, b) {
    return !b.reason && a.owner === b.owner && a.counter === b.counter;
}

/** Resolve all requests against one revision. Offsets are UTF-16 string indices. */
export function planSpellSlotDiffs(original, modules, requests, { displayed = original, candidate = original } = {}) {
    return requests.map(request => {
        const source = resolveSlot(original, modules, request);
        if (source.reason) return { request, reason: source.reason };
        if (displayed !== original) {
            const visible = resolveSlot(displayed, modules, request);
            if (!sameSlot(source, visible) || source.row !== visible.row) return { request, reason: 'displayed-target-changed' };
        }
        const target = candidate === original ? source : resolveSlot(candidate, modules, request);
        if (!sameSlot(source, target)) return { request, reason: 'section-conflict' };
        const newValue = target.oldValue + request.change;
        if (!Number.isSafeInteger(newValue) || newValue < 0 || newValue > target.maximum) {
            return { request, reason: 'insufficient-slots' };
        }
        return { request, ...target, newValue };
    });
}

/** Verify all original digits and overlapping spans before applying any splice. */
export function spliceSpellSlotDiffs(memo, edits) {
    const descending = [...edits].sort((a, b) => b.start - a.start);
    let nextStart = memo.length;
    for (const edit of descending) {
        if (edit.end > nextStart || memo.slice(edit.start, edit.end) !== edit.digits) return null;
        nextStart = edit.start;
    }
    for (const edit of descending) memo = memo.slice(0, edit.start) + edit.newValue + memo.slice(edit.end);
    return memo;
}

function slotSectionsFor(scope) {
    return scope === 'PLAYER' ? ['CHARACTER', 'SPELLS'] : ['PARTY', 'BENCHED PARTY'];
}

export function omitTrackerSections(memo, tags) {
    const sections = trackerSections(memo);
    for (const section of sections.reverse()) {
        if (tags.has(section.tag) && !sections.some(other => tags.has(other.tag) && other.start < section.start && other.end >= section.end)) {
            memo = memo.slice(0, section.start) + memo.slice(section.end);
        }
    }
    return memo;
}

/** Overlay only selected sections, leaving untouched source bytes in place. */
function overlayTrackerSections(original, replacement, tags, { removeMissing = false } = {}) {
    const prior = topLevelSections(original);
    const incoming = topLevelSections(replacement);
    const edits = [];
    let tail = '';
    for (const tag of tags) {
        const old = prior.filter(section => section.tag === tag);
        const next = incoming.filter(section => section.tag === tag);
        if (!next.length && !removeMissing) continue;
        const blocks = next.map(section => replacement.slice(section.start, section.end)).join('\n\n');
        if (old.length) {
            for (const [index, section] of old.entries()) edits.push({ ...section, text: index === 0 ? blocks : '' });
        } else if (blocks) tail += '\n\n' + blocks;
    }
    let result = original;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
        result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    }
    return result + tail;
}

function trackerRestChanged(original, candidate) {
    const lastRest = memo => sectionsFor(trackerSections(memo), 'TIME').map(section =>
        memo.slice(section.bodyStart, section.bodyEnd).match(REST_LAST_LINE)?.[1]?.trim());
    const prior = lastRest(original);
    return lastRest(candidate).some(value => value && !prior.includes(value));
}

/** Validate returned sheets before normalization and again against the final merge. */
export function mergeSpellSlotResponse({ original, displayed, output, modules, requests, mergeSections, unchanged, hasBenchCommands }) {
    const returned = new Set(topLevelSections(output).map(section => section.tag));
    if (hasBenchCommands) {
        returned.add('PARTY');
        returned.add('BENCHED PARTY');
    }
    const candidate = overlayTrackerSections(original, output, returned);
    const rest = trackerRestChanged(original, candidate);
    const rejected = new Map();
    const blocked = new Set();
    const inspect = beforeMerge => {
        for (const edit of planSpellSlotDiffs(original, modules, requests, { displayed, candidate: beforeMerge })) {
            if (!edit.reason || rejected.has(edit.request)) continue;
            rejected.set(edit.request, edit.reason);
            if (edit.reason === 'insufficient-slots') continue;
            const related = slotSectionsFor(edit.request.scope).filter(tag => returned.has(tag));
            const conflicting = related.filter(tag => planSpellSlotDiffs(original, modules, [edit.request], {
                displayed, candidate: overlayTrackerSections(original, beforeMerge, [tag], { removeMissing: true }),
            })[0].reason);
            for (const tag of conflicting.length ? conflicting : related) blocked.add(tag);
        }
    };
    const merge = () => {
        let structural = omitTrackerSections(output, blocked);
        const tags = new Set([...returned].filter(tag => !blocked.has(tag)));
        if (hasBenchCommands && (blocked.has('PARTY') || blocked.has('BENCHED PARTY'))) {
            structural = structural.replace(/^[ \t]*(?:[-*+•–—][ \t]*)?\[UNBENCH\][^\r\n]*/gim, '');
            const remaining = topLevelSections(structural);
            if (!remaining.some(section => section.tag === 'BENCHED PARTY')) tags.delete('BENCHED PARTY');
            if (!remaining.some(section => section.tag === 'PARTY')) tags.delete('PARTY');
        }
        if (!tags.size) return unchanged;
        const processed = mergeSections(original, structural);
        if (tags.has('TIME')) tags.add('QUESTS');
        return { ...processed, memo: overlayTrackerSections(original, processed.memo, tags, { removeMissing: true }) };
    };
    if (!rest) inspect(candidate);
    let result = merge();
    if (rest) return { ...result, applied: 0, skipped: requests.map(request => ({ request, reason: 'long-rest' })) };
    const blockedCount = blocked.size;
    inspect(result.memo);
    if (blocked.size !== blockedCount) result = merge();
    const edits = planSpellSlotDiffs(original, modules, requests, { displayed, candidate: result.memo });
    const skipped = [];
    const applicable = [];
    for (const edit of edits) {
        const reason = rejected.get(edit.request) || edit.reason
            || (slotSectionsFor(edit.request.scope).some(tag => blocked.has(tag)) && 'section-conflict');
        if (reason) skipped.push({ request: edit.request, reason });
        else applicable.push(edit);
    }
    const memo = spliceSpellSlotDiffs(result.memo, applicable);
    return { ...result, memo, invalid: memo === null, applied: applicable.length, skipped };
}

export function statDiffNotice({ request, reason }) {
    const target = `${request.entity} · ${request.item.toLowerCase()}`;
    if (reason === 'long-rest') return `${target} spend skipped. Long Rest uses the complete-section update.`;
    const details = {
        'module-disabled': 'The required module is disabled.',
        'duplicate-section': 'More than one matching memo section exists.',
        'missing-section': 'A required memo section is missing.',
        'ambiguous-owner': 'More than one sheet header matches.',
        'missing-owner': 'The named caster was not found.',
        'duplicate-row': 'More than one slot row matches.',
        'missing-row': 'The slot row was not found.',
        'invalid-counter': 'The slot counter is invalid.',
        'displayed-target-changed': 'The displayed counter differs from the saved memo.',
        'section-conflict': 'The returned sheet conflicts with the saved slot row.',
        'insufficient-slots': 'There are too few available slots.',
    };
    return `${target} unchanged. ${details[reason]} Review the sheet manually.`;
}
