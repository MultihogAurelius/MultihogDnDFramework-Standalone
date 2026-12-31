import { exactPatchSections } from '../../public/scripts/multihog/module-prompt.js';
import { extractEffectIdentity, splitStatusEffects } from './tracker-status-duration.js';

const COMMAND_TAG = /\[[ \t]*\/?[ \t]*(?:STAT_DIFF|PATCH)(?=[ \t\]\r\n]|$)[^\]\r\n]*(?:\]|$)/gim;
const SECTION_TAG = /\[(\/)?([^\][\r\n]+)\]/g;
const ACTION_FIELDS = new Map([
    ['EXACT', ['Section', 'Old', 'New']],
    ['INSERT', ['Section', 'After', 'New']],
    ['DELETE', ['Section', 'Old']],
    // Accept older replies during rollout. Never advertise these sheet formats.
    ['DIFF', ['Item', 'Change']],
    ['ADD', ['Entry']],
    ['REMOVE', ['Old']],
    ['REPLACE', ['Old', 'New']],
]);
const MAX_COMMANDS = 16;
const MAX_FIELD_LENGTH = 160;
const REST_LAST_LINE = /^Last Rest:[ \t]*(.*)$/im;
const HEALTHY_STATUS_RE = /^(?:healthy|none|n\/a|-|—)$/i;
const GROUP_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function hasTrackerPatchCollision(memo, customFields) {
    return /\[\s*\/?\s*(?:STAT_DIFF|PATCH)\s*\]/i.test(memo)
        || (Array.isArray(customFields) && customFields.some(field => field?.enabled !== false && typeof field?.tag === 'string'
            && ['STAT_DIFF', 'PATCH'].includes(field.tag.trim().toUpperCase())));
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
export function extractTrackerPatches(response, enabled, xpEnabled = false) {
    const tags = [];
    for (const tag of response.matchAll(COMMAND_TAG)) {
        if (!enabled && !xpEnabled) return invalid('PATCH is unavailable for this Tracker turn.');
        if (tags.length >= MAX_COMMANDS * 2) return invalid('Too many PATCH commands.');
        tags.push(tag);
    }
    const unwrapped = response.replace(/<\/?memo>/gi, '').trim();
    const noChange = /^NO_CHANGES_DETECTED\b/im.test(unwrapped);
    if (enabled && noChange && !/^NO_CHANGES_DETECTED$/i.test(unwrapped)) return invalid('NO_CHANGES_DETECTED must appear alone.');
    if (tags.length % 2) return invalid('PATCH tags must be paired.');
    if (!tags.length) return { requests: [], memo: response };
    const sections = trackerSections(response).filter(section => !['STAT_DIFF', 'PATCH'].includes(section.tag));
    const pairedOpenings = new Set(sections.map(section => section.start));
    const unclosed = [...response.matchAll(/^[ \t]*(\[[A-Z][A-Z_ ]*\])[ \t]*\r?$/gm)]
        .map(match => match.index + match[0].indexOf(match[1]))
        .filter(start => !pairedOpenings.has(start) && !tags.some(tag => tag.index === start));
    const requests = [];
    const selectors = new Set();
    const errors = [];
    let errorLength = 0;
    const preview = (text, max = 80) => {
        const clean = String(text || '').replace(/[\r\n\u2028\u2029\0]+/g, ' ');
        return clean.length > max ? clean.slice(0, max - 3) + '...' : clean;
    };
    const patchLabel = (number, data = {}) => {
        const target = [preview(data.Entity, 48), preview(data.Category, 24)].filter(Boolean).join(' / ');
        return `PATCH #${number}${target ? ` (${target})` : ''}`;
    };
    const addError = message => {
        if (errors.length >= 4) return;
        const added = (errors.length ? 1 : 0) + message.length;
        if (errors.length && errorLength + added > 950) return;
        errors.push(message);
        errorLength += added;
    };
    let memo = '';
    let end = 0;
    for (let i = 0; i < tags.length; i += 2) {
        const patchNumber = i / 2 + 1;
        const start = tags[i].index;
        const close = tags[i + 1].index;
        const after = close + tags[i + 1][0].length;
        const legacy = tags[i][0] === '[STAT_DIFF]';
        if ((!legacy && tags[i][0] !== '[PATCH]') || tags[i + 1][0] !== (legacy ? '[/STAT_DIFF]' : '[/PATCH]')
            || sections.some(section => start < section.end && after > section.start)
            || unclosed.some(offset => offset < start)
            || response.slice(response.lastIndexOf('\n', start - 1) + 1, start).trim()
            || response.slice(after, response.indexOf('\n', after) < 0 ? undefined : response.indexOf('\n', after)).trim()) {
            addError(`${patchLabel(patchNumber)}: Return each PATCH as a standalone block outside memo sections.`);
            continue;
        }
        const body = response.slice(start + tags[i][0].length, close);
        if (body.length > 2400 + 8 * 1040) {
            addError(`${patchLabel(patchNumber)}: PATCH fields are too long.`);
            continue;
        }
        const lines = body.split(/\r?\n/);
        const award = !legacy && lines[1] === 'Action: XP';
        const action = legacy || award ? 'DIFF' : lines[1]?.match(/^Action: (.+)$/)?.[1];
        const lineEdit = ['EXACT', 'INSERT', 'DELETE'].includes(action);
        const tail = ACTION_FIELDS.get(action);
        if (!tail) {
            const rawAction = legacy ? 'DIFF' : lines[1]?.trim() || '';
            addError(`${patchLabel(patchNumber)}: Unknown PATCH action${rawAction ? ` ${JSON.stringify(preview(rawAction))}` : ''}. Expected Action: EXACT, INSERT or DELETE.`);
            continue;
        }
        const fields = legacy ? [] : ['Action'];
        if (!legacy && lines[2]?.trimStart().startsWith('Group ID:')) fields.push('Group ID');
        if (!lineEdit) {
            if (legacy || lines[fields.length + 1]?.trimStart().startsWith('Scope:')) fields.push('Scope');
            fields.push('Entity', 'Category');
            if (lines[fields.length]?.trim() === 'Category: Inventory') fields.push('Group');
        }
        const context = [];
        if (lineEdit) {
            fields.push('Section');
            for (let n = 0; n < 8 && lines[fields.length + 1]?.trimStart().startsWith('Context:'); n++) {
                fields.push('Context');
            }
            fields.push(...tail.slice(1));
        } else fields.push(...tail);
        if (lines.length > fields.length + 2 || lines[0].trim() || lines.at(-1).trim()) {
            addError(`${patchLabel(patchNumber)}: Use one line per PATCH field with no extra or blank lines.`);
            continue;
        }
        const data = {};
        let fieldError = false;
        for (const [index, field] of fields.entries()) {
            const line = lines[index + 1]?.trimStart() ?? '';
            const label = action === 'ADD' && field === 'Entry' && line.startsWith('ADD:') ? 'ADD' : field;
            if (!line.startsWith(label + ':')) {
                const previous = index ? ` after ${fields[index - 1]}:` : '';
                const found = line ? ` Got ${JSON.stringify(preview(line))}.` : ' Line was missing.';
                const mismatchedAction = action === 'DIFF' && field === 'Item'
                    ? { ADD: 'ADD', Entry: 'ADD', REMOVE: 'REMOVE', Old: 'REMOVE or REPLACE', REPLACE: 'REPLACE', New: 'REPLACE' }[line.split(':')[0]]
                    : null;
                const hint = mismatchedAction
                    ? ` Set Action: ${mismatchedAction} instead of Action: DIFF.`
                    : action === 'DIFF' && data.Category === 'Status'
                        ? ' Use Action: ADD, REMOVE, or REPLACE for Status patches.'
                        : '';
                addError(`${patchLabel(patchNumber, data)}: ${action} patch expected ${field}:${previous}${found}${hint}`);
                fieldError = true;
                break;
            }
            const value = line.slice(label.length + 1).trim();
            const limit = lineEdit && field !== 'Section' ? 1024 : ['Entry', 'Old', 'New'].includes(field) ? 512 : MAX_FIELD_LENGTH;
            if (!value || value.length > limit || /[\r\n\u2028\u2029\0]/.test(value)) {
                addError(`${patchLabel(patchNumber, data)}: ${action} patch requires a nonempty single-line ${field} value up to ${limit} characters.`);
                fieldError = true;
                break;
            }
            if (field === 'Context') context.push(value);
            else data[field] = value;
        }
        if (fieldError) continue;
        const { Scope: scope, Entity: entity, Category: category, Group: group, Change: amount } = data;
        const groupId = data['Group ID'] || null;
        if (groupId && !GROUP_ID_RE.test(groupId)) {
            addError(`${patchLabel(patchNumber, data)}: Invalid PATCH Group ID ${JSON.stringify(preview(groupId, 40))}.`);
            continue;
        }
        if (award && category !== 'XP') return invalid('Expected Category: XP.');
        if (category === 'XP' ? !xpEnabled : !enabled) {
            addError(`${patchLabel(patchNumber, data)}: This PATCH category is unavailable for this turn.`);
            continue;
        }
        if (lineEdit) {
            const old = data.Old ?? data.After;
            const section = data.Section.replace(/^\[(.*)\]$/, '$1').trim().toUpperCase();
            const key = JSON.stringify([section, old, context]);
            if (!section || selectors.has(key) || /[[\]]/.test(section)) {
                addError(`${patchLabel(patchNumber)}: Use one change per line with a bare section name.`);
                continue;
            }
            if (action === 'EXACT' && old === data.New) {
                memo += response.slice(end, start);
                end = after;
                continue;
            }
            selectors.add(key);
            requests.push({ action, groupId, section, old, context, replacement: data.New ?? '' });
            memo += response.slice(end, start);
            end = after;
            continue;
        }
        if (category === 'XP' && (legacy || action !== 'DIFF' || scope || groupId || !/^\+?(?:\d{1,3}(?:,\d{3})+|\d+)$/.test(amount))) {
            addError(`${patchLabel(patchNumber, data)}: Use a standalone positive XP award without Scope or Group ID.`);
            continue;
        }
        if ((scope && !['PLAYER', 'PARTY'].includes(scope)) || !['Spells', 'Abilities', 'Inventory', 'Status', 'Combat', 'XP'].includes(category)
            || (legacy && category !== 'Spells') || (category === 'Inventory' && (scope === 'PARTY'
                || !['Gear', 'Other Items'].includes(group)))) {
            addError(`${patchLabel(patchNumber, data)}: Unsupported PATCH scope or category.`);
            continue;
        }
        const request = { action, groupId, scope, entity, category, group, item: data.Item };
        if (action === 'DIFF') {
            const isXp = category === 'XP';
            request.change = Number(isXp ? amount.replaceAll(',', '') : amount);
            const validChange = isXp
                ? /^\+?(?:\d{1,3}(?:,\d{3})+|\d+)$/.test(amount)
                : /^[+-]\d+$/.test(amount);
            if (!validChange || !Number.isSafeInteger(request.change) || !request.change) {
                addError(`${patchLabel(patchNumber, data)}: Invalid PATCH change ${JSON.stringify(preview(amount, 40))}. Expected a nonzero signed integer such as -1 or +3.`);
                continue;
            }
            if (category === 'Spells') {
                request.level = Number(data.Item.match(/^Level ([1-9]\d*) Slot$/)?.[1]);
                if (!Number.isSafeInteger(request.level) || request.change > 0) {
                    addError(`${patchLabel(patchNumber, data)}: Only spell-slot expenditure is supported (Item: Level N Slot, negative signed integer Change).`);
                    continue;
                }
            } else if (category === 'Combat') {
                if (data.Item !== 'Total AC') {
                    addError(`${patchLabel(patchNumber, data)}: Only Total AC is supported for Combat DIFF.`);
                    continue;
                }
            } else if (category === 'Status') {
                addError(`${patchLabel(patchNumber, data)}: Use Action: ADD, REMOVE, or REPLACE for Status patches (not DIFF).`);
                continue;
            }
        } else {
            if (category === 'Spells') {
                addError(`${patchLabel(patchNumber, data)}: Use complete sections for spell selection.`);
                continue;
            }
            if (category === 'Combat') {
                addError(`${patchLabel(patchNumber, data)}: Only Action: DIFF is supported for Combat patches.`);
                continue;
            }
            request.old = data.Old;
            request.entry = data.Entry || data.New;
            const oldName = data.Old && entryName(category, data.Old);
            const newName = request.entry && entryName(category, request.entry);
            if ((data.Old && !oldName) || (request.entry && !newName) || (oldName && newName && oldName !== newName)) {
                addError(`${patchLabel(patchNumber, data)}: Use one named PATCH entry. Keep the name stable on replacement.`);
                continue;
            }
            request.item = oldName || newName;
        }
        const key = JSON.stringify([entity, category, group, request.item]);
        if (selectors.has(key)) {
            addError(`${patchLabel(patchNumber, data)}: Combine changes for the same PATCH target into one command.`);
            continue;
        }
        selectors.add(key);
        requests.push(request);
        memo += response.slice(end, start);
        end = after;
    }
    if (errors.length) return invalid(errors.join('\n'));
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

const INVENTORY_PREFIX = /^- [^\s[\]<>]+ \[(?:Common|Uncommon|Rare|Epic|Legendary|Artifact)\] /u;
const ABILITY_COUNT = /; (\d+)\/(\d+) per (?:short rest|long rest|day|combat)\)$/;

function entryName(category, entry) {
    if (category === 'Status') {
        if (/[[\]<>]/.test(entry)) return null;
        const split = splitStatusEffects(entry, 0);
        if (!split || split.length !== 1) return null;
        const id = extractEffectIdentity(split[0].text);
        return id && !HEALTHY_STATUS_RE.test(id) ? id : null;
    }
    // Only canonical unequipped rows can be created or removed. Never accept
    // extra tags, equipment flags or a second entry inside replacement text.
    if (category === 'Inventory') {
        if (!INVENTORY_PREFIX.test(entry)) return null;
        const body = entry.replace(INVENTORY_PREFIX, '');
        if (/[[\]<>]/.test(body)) return null;
        const match = body.match(/^([^()]+?)(?: x([1-9]\d*))?(?: \([^()]+\))* \(~[^()]+\)$/);
        if (!match || / x\d+\b/.test(match[1]) || (match[2] && !Number.isSafeInteger(Number(match[2])))) return null;
        return match[1].trim();
    }
    if (/[[\]<>]/.test(entry)) return null;
    const name = entry.match(/^([^();]+) \([^()]+\)$/)?.[1]?.trim();
    const count = entry.match(ABILITY_COUNT);
    if ((entry.includes(';') || /\d+\/\d+/.test(entry)) && (!count || Number(count[1]) > Number(count[2])
        || !Number.isSafeInteger(Number(count[2])) || entry.split(';').length !== 2)) return null;
    return name;
}

// Mask notes without shifting UTF-16 offsets into the original memo.
function plainFields(text, keepSlots = false) {
    let depth = 0;
    let start = 0;
    let result = '';
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '(' && depth++ === 0) start = i;
        if (!depth) result += text[i];
        else if (text[i] === ')' && --depth === 0) {
            const group = text.slice(start, i + 1);
            result += keepSlots && /^\(\s*\d+\s*\/\s*\d+\s*\)$/.test(group) ? group : ' '.repeat(group.length);
        }
    }
    return depth ? text : result;
}

function resolveEntry(memo, lines, section, owner, request) {
    const { category, scope, group, item, action } = request;
    const inventory = category === 'Inventory';
    const prefix = scope === 'PARTY' ? 'Abilities: ' : '';
    let anchor = section.bodyStart;
    if (inventory) {
        const headers = lines.filter(line => line.text.trim() === group + ':');
        if (headers.length !== 1) return { reason: 'missing-group' };
        const index = lines.indexOf(headers[0]);
        const next = lines.findIndex((line, i) => i > index && /^(Gear|Other Items):$/.test(line.text.trim()));
        lines = lines.slice(index + 1, next < 0 ? undefined : next);
        anchor = headers[0].start + headers[0].text.length;
    } else if (prefix) {
        const row = lines.find(line => line.text.trim().startsWith('Abilities:'))
            || lines.find(line => /^(Spells|HD|Status):/.test(line.text.trim()));
        if (!row) return { reason: 'missing-row' };
        anchor = row.start;
    }
    const matches = [];
    for (const line of lines) {
        const text = line.text.trim();
        if (!text.startsWith(prefix)) continue;
        const entry = text.slice(prefix.length);
        const plain = plainFields(entry).replace(INVENTORY_PREFIX, '').replace(/^[-*] /, '').trim();
        const name = inventory ? plain.replace(/\s+x\d+$/, '') : entry.split('(', 1)[0].replace(/^[-*] /, '').trim();
        if ((action === 'DIFF' ? name : entryName(category, entry)) === item) {
            matches.push({ ...line, entry });
        } else {
            // A noncanonical namesake (including equipped gear) makes the
            // selection unsafe even if one canonical row also matches.
            const label = inventory ? entry.replace(INVENTORY_PREFIX, '').replace(/^\[E\] /, '') : entry.replace(/^[-*] /, '');
            if (label.startsWith(item) && /^(?:$| \(| x\d+\b|:)/.test(label.slice(item.length))) {
                return { reason: 'entry-conflict' };
            }
        }
    }
    if (action === 'ADD') {
        if (matches.length) return { reason: 'entry-conflict' };
        const eol = memo.slice(section.start, section.end).match(/\r?\n/)?.[0] || '\n';
        const newValue = prefix ? prefix + request.entry + eol : eol + request.entry + (/^[\r\n]/.test(memo.slice(anchor)) ? '' : eol);
        return { owner, start: anchor, end: anchor, expected: '', newValue };
    }
    if (matches.length !== 1) return { reason: matches.length ? 'duplicate-row' : 'missing-row' };
    const line = matches[0];
    const row = line.text.trim();
    const offset = line.start + line.text.indexOf(line.entry);
    if (action !== 'DIFF') {
        if (line.entry !== request.old) return { reason: 'entry-conflict' };
        if (action === 'REPLACE') return { owner, counter: row, start: offset, end: offset + line.entry.length,
            expected: line.entry, newValue: request.entry };
        const end = line.start + line.text.length;
        const after = end + (memo.slice(end).match(/^\r?\n/)?.[0].length || 0);
        return { owner, counter: row, start: line.start, end: after, expected: memo.slice(line.start, after), newValue: '' };
    }
    const counters = inventory
        ? [...plainFields(line.entry).matchAll(/(?<=\sx)[1-9]\d*(?=\s*$)/g)]
        : [...line.entry.matchAll(/(?<=[;(]\s*)(\d+)\s*\/\s*(\d+)(?=\s*(?:[);,]|$|(?:per|uses?|charges?)\b))/gi)];
    if (counters.length !== 1) return { reason: 'invalid-counter' };
    const [match] = counters;
    const oldValue = Number(inventory ? match[0] : match[1]);
    const maximum = inventory ? Number.MAX_SAFE_INTEGER : Number(match[2]);
    if (!Number.isSafeInteger(maximum) || oldValue > maximum) return { reason: 'invalid-counter' };
    const start = offset + match.index;
    const expected = inventory ? match[0] : match[1];
    return { owner, counter: row, oldValue, maximum, start, end: start + expected.length, expected };
}

function resolveStatusEffect(memo, lines, owner, request) {
    const statusRows = lines.filter(line => /^[ \t]*Status:/i.test(line.text));
    if (statusRows.length !== 1) return { reason: statusRows.length ? 'duplicate-row' : 'missing-row' };
    const row = statusRows[0];
    const colonIndex = row.text.indexOf(':');
    const rawValue = row.text.slice(colonIndex + 1);
    const valueOffset = row.start + colonIndex + 1;
    const trimmed = rawValue.trim();
    const rowText = row.text.trim();
    const isHealthy = !trimmed || HEALTHY_STATUS_RE.test(trimmed);

    if (request.action === 'ADD') {
        if (isHealthy) {
            const leading = rawValue.length - rawValue.trimStart().length;
            if (!trimmed) {
                return { owner, counter: rowText, start: valueOffset, end: valueOffset + rawValue.length,
                    expected: rawValue, newValue: ' ' + request.entry };
            }
            const start = valueOffset + leading;
            return { owner, counter: rowText, start, end: start + trimmed.length,
                expected: trimmed, newValue: request.entry };
        }
        const effects = splitStatusEffects(rawValue, valueOffset);
        if (!effects?.length) return { reason: 'invalid-counter' };
        if (effects.some(effect => extractEffectIdentity(effect.text) === request.item)) {
            return { reason: 'entry-conflict' };
        }
        const last = effects[effects.length - 1];
        return { owner, counter: rowText, start: last.end, end: last.end, expected: '', newValue: ', ' + request.entry };
    }

    if (isHealthy) return { reason: 'missing-row' };
    const effects = splitStatusEffects(rawValue, valueOffset);
    if (!effects) return { reason: 'invalid-counter' };
    const matches = effects.filter(effect => extractEffectIdentity(effect.text) === request.item);
    if (matches.length !== 1) return { reason: matches.length ? 'duplicate-row' : 'missing-row' };
    const target = matches[0];
    if (target.text !== request.old) return { reason: 'entry-conflict' };

    if (request.action === 'REPLACE') {
        return { owner, counter: rowText, start: target.start, end: target.end,
            expected: target.text, newValue: request.entry };
    }

    // REMOVE
    if (effects.length === 1) {
        return { owner, counter: rowText, start: target.start, end: target.end,
            expected: target.text, newValue: 'Healthy' };
    }
    const index = effects.indexOf(target);
    if (index === 0) {
        const next = effects[1];
        return { owner, counter: rowText, start: target.start, end: next.start,
            expected: memo.slice(target.start, next.start), newValue: '' };
    }
    const prev = effects[index - 1];
    return { owner, counter: rowText, start: prev.end, end: target.end,
        expected: memo.slice(prev.end, target.end), newValue: '' };
}

function resolveCombatTotalAc(lines, owner) {
    const matches = [];
    for (const line of lines) {
        if (!/^[ \t]*Combat:/i.test(line.text)) continue;
        for (const match of plainFields(line.text).matchAll(/(?:^[ \t]*Combat:|\|)[ \t]*Total AC(?:[ \t]*:[ \t]*|[ \t]+)(\d+)(?=[ \t]*(?:\||$))/gi)) {
            const prefixLen = match[0].length - match[1].length;
            matches.push({ line, match, start: line.start + match.index + prefixLen, digits: match[1] });
        }
    }
    if (matches.length !== 1) return { reason: matches.length ? 'duplicate-row' : 'missing-row' };
    const found = matches[0];
    const oldValue = Number(found.digits);
    if (!Number.isSafeInteger(oldValue) || oldValue < 0) return { reason: 'invalid-counter' };
    return { owner, counter: found.line.text.trim(), oldValue, maximum: Number.MAX_SAFE_INTEGER,
        start: found.start, end: found.start + found.digits.length, expected: found.digits };
}

function locateOwner(memo, entity) {
    const sections = trackerSections(memo);
    let scope;
    for (const tag of ['CHARACTER', 'PARTY']) {
        for (const section of sectionsFor(sections, tag)) {
            for (const line of linesIn(memo, sections, section)) {
                if (sheetHeader(line.text)?.entity !== entity) continue;
                if (scope) return { reason: 'ambiguous-owner' };
                scope = tag === 'CHARACTER' ? 'PLAYER' : 'PARTY';
            }
        }
    }
    return scope ? { scope } : { reason: 'missing-owner' };
}

function resolveExactLine(memo, request) {
    const sections = trackerSections(memo);
    const matches = sectionsFor(sections, request.section);
    if (matches.length !== 1) return { reason: matches.length ? 'duplicate-section' : 'missing-section' };
    const [section] = matches;
    // Match a contiguous suffix, never search forward from a distant header.
    const context = request.context ?? [];
    const lines = linesIn(memo, sections, section);
    const rows = lines.filter((line, index) => {
        if (line.text.trim() !== request.old || index < context.length) return false;
        return context.every((text, offset) => {
            const at = index - context.length + offset;
            const prev = lines[at];
            return prev.text.trim() === text
                && /^\r?\n$/.test(memo.slice(prev.start + prev.text.length, lines[at + 1].start));
        });
    });
    if (rows.length !== 1) return { reason: rows.length ? 'duplicate-row' : 'missing-row' };
    const [row] = rows;
    const start = row.start + row.text.indexOf(request.old);
    const end = start + request.old.length;
    // Keep memo structure intact, including inline annotations and nested blocks.
    const brackets = text => JSON.stringify(text.match(/\[[^\][]*\]|[[\]]/g));
    const insert = request.action === 'INSERT';
    const remove = request.action === 'DELETE';
    const counter = memo.slice(section.bodyStart, section.bodyEnd).replaceAll('\r\n', '\n').trim();
    if (brackets(insert ? '' : request.old) !== brackets(request.replacement)
        || (['CHARACTER', 'PARTY'].includes(request.section) && /\b(?:XP|Level|Lvl)\b/i.test((insert ? '' : request.old) + ' ' + request.replacement))
        || sections.some(other => other !== section && other.start < end && other.end > start)) {
        return { reason: 'protected-line' };
    }
    const rowEnd = row.start + row.text.length;
    const newline = memo.slice(rowEnd).match(/^\r?\n/)?.[0];
    if (insert) {
        const indent = row.text.slice(0, start - row.start);
        const separator = newline ?? (memo.includes('\r\n') ? '\r\n' : '\n');
        return { rowStart: row.start, start: rowEnd, end: rowEnd, expected: '', newValue: separator + indent + request.replacement, counter };
    }
    if (remove) {
        const stop = rowEnd + (newline?.length ?? 0);
        return { rowStart: row.start, start: row.start, end: stop, expected: memo.slice(row.start, stop), newValue: '', counter };
    }
    return { rowStart: row.start, start, end, expected: request.old, newValue: request.replacement, counter };
}

function resolveTarget(memo, modules, request) {
    if (request.section) return resolveExactLine(memo, request);
    if (!request.scope) {
        const owner = locateOwner(memo, request.entity);
        if (owner.reason) return owner;
        if (owner.scope === 'PARTY' && request.category === 'Inventory') return { reason: 'party-inventory' };
        const target = resolveTarget(memo, modules, { ...request, scope: owner.scope });
        return { ...target, resolvedScope: owner.scope };
    }
    const { scope, entity, level, category } = request;
    const player = scope === 'PLAYER';
    const sheetTag = player ? 'CHARACTER' : 'PARTY';
    const inlineSheetCategory = category === 'Status' || category === 'Combat';
    const resourceTag = player && !inlineSheetCategory ? category.toUpperCase() : sheetTag;
    if (!modules[sheetTag.toLowerCase()] || (!inlineSheetCategory && !modules[category.toLowerCase()])) {
        return { reason: 'module-disabled' };
    }
    const sections = trackerSections(memo);
    const sheets = sectionsFor(sections, sheetTag);
    const resourceSections = player && !inlineSheetCategory ? sectionsFor(sections, resourceTag) : sheets;
    if (sheets.length > 1 || resourceSections.length > 1) return { reason: 'duplicate-section' };
    if (sheets.length !== 1 || resourceSections.length !== 1) return { reason: 'missing-section' };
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
    const resourceLines = player && !inlineSheetCategory
        ? linesIn(memo, sections, resourceSections[0])
        : lines.slice(header.index + 1, nextHeader?.index);
    if (category === 'Status') return resolveStatusEffect(memo, resourceLines, header.owner, request);
    if (category === 'Combat') return resolveCombatTotalAc(resourceLines, header.owner);
    if (category !== 'Spells') return resolveEntry(memo, resourceLines, resourceSections[0], header.owner, request);
    const prefix = player ? /^[ \t]*Level[ \t]+(\d+)\b/i : /^[ \t]*Spells:[ \t]*Level[ \t]+(\d+)\b/i;
    const rows = resourceLines.flatMap(line => {
        const match = line.text.match(prefix);
        return match && Number(match[1]) === level ? [{ ...line, prefixLength: match[0].length }] : [];
    });
    if (rows.length !== 1) return { reason: rows.length ? 'duplicate-row' : 'missing-row' };
    const row = rows[0];
    const counter = plainFields(row.text.slice(row.prefixLength), true).match(/^([ \t]*\([ \t]*)(\d+)([ \t]*\/[ \t]*)(\d+)[ \t]*\)[ \t]*:/);
    if (!counter) return { reason: 'invalid-counter' };
    const oldValue = Number(counter[2]);
    const maximum = Number(counter[4]);
    if (!Number.isSafeInteger(oldValue) || !Number.isSafeInteger(maximum) || oldValue > maximum) return { reason: 'invalid-counter' };
    const start = row.start + row.prefixLength + counter[1].length;
    return { start, end: start + counter[2].length, expected: counter[2], counter: counter[0], oldValue, maximum,
        owner: header.owner, row: row.text.trim() };
}

function sameTarget(a, b) {
    return !b.reason && a.resolvedScope === b.resolvedScope && a.owner === b.owner && a.counter === b.counter;
}

/** Resolve all requests against one revision. Offsets are UTF-16 string indices. */
export function planTrackerPatches(original, modules, requests, { displayed = original, candidate = original, customFields } = {}) {
    const allowed = exactPatchSections(modules, customFields);
    return requests.map(request => {
        if (request.section && !allowed.has(request.section)) return { request, reason: 'module-disabled' };
        const source = resolveTarget(original, modules, request);
        if (source.reason) return { request, reason: source.reason };
        if (displayed !== original) {
            const visible = resolveTarget(displayed, modules, request);
            if (!sameTarget(source, visible) || source.row !== visible.row) return { request, reason: 'displayed-target-changed' };
        }
        const target = candidate === original ? source : resolveTarget(candidate, modules, request);
        if (!sameTarget(source, target)) return { request, reason: 'section-conflict' };
        if (request.action !== 'DIFF') return { request, ...target };
        const newValue = target.oldValue + request.change;
        const minimum = request.category === 'Inventory' ? 1 : 0;
        if (!Number.isSafeInteger(newValue) || newValue < minimum || newValue > target.maximum) {
            return { request, reason: request.category === 'Spells' ? 'insufficient-slots' : 'out-of-range' };
        }
        return { request, ...target, newValue };
    });
}

/** Verify all original text and overlapping spans before applying any splice. */
export function spliceTrackerPatches(memo, edits) {
    const descending = [...edits].reverse().sort((a, b) => b.start - a.start || b.end - a.end);
    const anchors = new Set();
    for (const edit of descending) {
        if (!edit.request?.section) continue;
        if (anchors.has(edit.rowStart)) return null;
        anchors.add(edit.rowStart);
    }
    let nextStart = memo.length;
    for (const edit of descending) {
        if (edit.end > nextStart || memo.slice(edit.start, edit.end) !== edit.expected) return null;
        nextStart = edit.start;
    }
    for (const edit of descending) memo = memo.slice(0, edit.start) + edit.newValue + memo.slice(edit.end);
    return memo;
}

function relatedSections({ scope, category, entity, section }, original) {
    if (section) return [section];
    scope ??= locateOwner(original, entity).scope;
    if (!scope) return ['CHARACTER', 'PARTY', 'BENCHED PARTY', category.toUpperCase()];
    if (scope === 'PARTY') return ['PARTY', 'BENCHED PARTY'];
    if (category === 'Status' || category === 'Combat') return ['CHARACTER'];
    return ['CHARACTER', category.toUpperCase()];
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

export function trackerRestChanged(original, candidate) {
    const lastRest = memo => sectionsFor(trackerSections(memo), 'TIME').map(section =>
        memo.slice(section.bodyStart, section.bodyEnd).match(REST_LAST_LINE)?.[1]?.trim());
    const prior = lastRest(original);
    return lastRest(candidate).some(value => value && !prior.includes(value));
}

/** Validate returned sheets before normalization and again against the final merge. */
export function mergeTrackerPatchResponse({ original, displayed, output, modules, customFields, requests, mergeSections, unchanged, hasBenchCommands }) {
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
        for (const edit of planTrackerPatches(original, modules, requests, { displayed, customFields, candidate: beforeMerge })) {
            if (!edit.reason || rejected.has(edit.request)) continue;
            rejected.set(edit.request, edit.reason);
            if (['insufficient-slots', 'out-of-range'].includes(edit.reason)) continue;
            const related = relatedSections(edit.request, original).filter(tag => returned.has(tag));
            const conflicting = related.filter(tag => planTrackerPatches(original, modules, [edit.request], {
                displayed, customFields, candidate: overlayTrackerSections(original, beforeMerge, [tag], { removeMissing: true }),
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
    const edits = planTrackerPatches(original, modules, requests, { displayed, customFields, candidate: result.memo });
    const failedGroups = new Set();
    for (const edit of edits) {
        const reason = rejected.get(edit.request) || edit.reason
            || (relatedSections(edit.request, original).some(tag => blocked.has(tag)) && 'section-conflict');
        if (reason && edit.request.groupId) failedGroups.add(edit.request.groupId);
    }
    const skipped = [];
    const applicable = [];
    for (const edit of edits) {
        const directReason = rejected.get(edit.request) || edit.reason
            || (relatedSections(edit.request, original).some(tag => blocked.has(tag)) && 'section-conflict');
        const reason = directReason || (edit.request.groupId && failedGroups.has(edit.request.groupId) && 'group-failed');
        if (reason) skipped.push({ request: edit.request, reason });
        else applicable.push(edit);
    }
    // Check if any applicable grouped edits overlap/conflict before splicing.
    let memo = spliceTrackerPatches(result.memo, applicable);
    if (memo === null && applicable.some(edit => edit.request.groupId)) {
        return { ...result, memo: null, invalid: true, applied: 0, skipped };
    }
    return { ...result, memo, invalid: memo === null, applied: applicable.length, skipped };
}

export function trackerPatchNotice({ request, reason }) {
    const target = request.section ? `[${request.section}] ${request.old.slice(0, 60)}` : `${request.entity} · ${request.category === 'Spells' ? request.item.toLowerCase() : request.item}`;
    if (reason === 'long-rest') return `${target} patch skipped. Long Rest uses the complete-section update.`;
    const details = {
        'protected-line': 'This edit touches protected progression or section markup.',
        'out-of-range': 'The requested count is outside its allowed range.',
        'entry-conflict': 'The entry already exists or its text has changed.',
        'missing-group': 'The inventory group is missing or ambiguous.',
        'module-disabled': 'The required module is disabled.',
        'party-inventory': 'Inventory patches apply only to the player.',
        'duplicate-section': 'More than one matching memo section exists.',
        'missing-section': 'A required memo section is missing.',
        'ambiguous-owner': 'More than one sheet header matches.',
        'missing-owner': 'The named owner was not found.',
        'duplicate-row': 'More than one line matches. Include more preceding context.',
        'missing-row': 'The line or its preceding context was not found.',
        'invalid-counter': 'The resource counter is invalid.',
        'displayed-target-changed': 'The displayed counter differs from the saved memo.',
        'section-conflict': 'The returned sheet conflicts with the saved resource row.',
        'insufficient-slots': 'There are too few available slots.',
        'group-failed': 'Another edit in the same Group ID failed.',
    };
    return `${target} unchanged. ${details[reason]} Review the sheet manually.`;
}
