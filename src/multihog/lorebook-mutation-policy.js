import { CAMPAIGN_DATE_PATTERN } from '../../public/scripts/multihog/calendar-date.js';
import { MultihogStateError } from './errors.js';

const invalid = message => { throw new MultihogStateError(message, 'LOREBOOK_AGENT_INVALID_ACTION', 502); };
const protectedTag = /\[\/?(?:CORE|MAP)\]/i;

/** Automatic WI summary writes must replace a topic as a whole, without a session log. */
export function violatesLoreSummaryPolicy(action, item, category = 'WI') {
    if (String(category || 'WI').toUpperCase() !== 'WI') return false;
    const prefix = new RegExp(String.raw`^\s*\[\s*(?:${CAMPAIGN_DATE_PATTERN}|\d{1,2}:\d{2}|\d{1,4}[/-]\d{1,2}[/-]\d{1,4})`, 'im');
    return action === 'update' || prefix.test(item.content || '') || prefix.test(item.label || '');
}

const normalizeEventLine = line => String(line || '').trim().replace(/\s+/g, ' ').toLowerCase();

const eventClock = String.raw`(?:(?:0?[1-9]|1[0-2]):[0-5]\d\s*[AP]M|(?:[01]?\d|2[0-3]):[0-5]\d)`;
const eventTimestamp = new RegExp(String.raw`^\[\s*` + CAMPAIGN_DATE_PATTERN + String.raw`\s*,\s*` + eventClock + String.raw`\s*\]\s+`, 'i');
const anotherEvent = new RegExp(String.raw`\[\s*` + CAMPAIGN_DATE_PATTERN + String.raw`\s*[,\]]`, 'i');

/** Validate only submitted lines so legacy entries remain appendable. */
export function validateLorebookEventMutation(action, item, existingContent = '') {
    if (action === 'record' && !String(item?.label || '').trim()) {
        invalid('EVENT entry requires a non-empty title.');
    }
    const content = String(item?.content ?? '').trim();
    if (!content) {
        invalid('EVENT entry requires non-empty content.');
    }
    if (protectedTag.test(content)) {
        invalid('EVENT chronicle content cannot contain CORE or MAP markers.');
    }
    const submittedLines = content.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const seen = new Set();
    for (const line of submittedLines) {
        const prefix = eventTimestamp.exec(line);
        if (!prefix || anotherEvent.test(line.slice(prefix[0].length))) {
            invalid('Each EVENT development needs its own line starting with the in-world date and clock time, e.g. [Day 1, 11:10 AM] or [05 Jun 2002, 14:00]. Use the corresponding narrative footer.');
        }
        const normalized = normalizeEventLine(line);
        if (seen.has(normalized)) {
            invalid('EVENT entry contains duplicate lines.');
        }
        seen.add(normalized);
    }
    if (action === 'update' && existingContent) {
        const existingLines = new Set(
            String(existingContent).split(/\r?\n/).map(normalizeEventLine).filter(Boolean),
        );
        if (submittedLines.some(line => existingLines.has(normalizeEventLine(line)))) {
            invalid('EVENT append duplicates an existing line. Append only new material developments.');
        }
    }
    return content;
}

/** Generic lore tools own narrative chronicles, never structured field/map tables. */
export function validateLorebookRecord(content) {
    if (/\[\/?MAP\]/i.test(content)) invalid('Only the map service can create objective MAP data.');
    if (/\[\/?CORE\]/i.test(content)) invalid('Structured identity fields belong in fields, not [CORE] markers.');
    return content;
}

export function validateLorebookAppend(content) {
    if (protectedTag.test(content)) invalid('Append accepts narrative only; use explicit core-field or map tools.');
    return content;
}

export function prepareLorebookRewrite(_original, content) {
    if (protectedTag.test(String(content || ''))) {
        invalid('Generic rewrite cannot introduce CORE or MAP markers; identity fields and maps live in dedicated tables.');
    }
    return String(content || '');
}

/** Consolidation operates over chronicles only; structured fields and maps never sit in chronicle text. */
export function validateLorebookConsolidation(_survivor, targets) {
    for (const target of targets) {
        if (/\[\/?MAP\]/i.test(target)) invalid('Consolidation cannot remove a mapped entry.');
        if (/\[\/?CORE\]/i.test(target)) invalid('Consolidation cannot discard protected identity markers.');
    }
}
