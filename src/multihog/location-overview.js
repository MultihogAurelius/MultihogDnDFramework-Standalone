import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { normalizeLocationTier } from '../lorebooks/location-tree.js';
import { MultihogStateError } from './errors.js';

export function isTieredLocation(row) {
    return row?.category === 'LOC' && ['T1', 'T2', 'T3'].includes(normalizeLocationTier(row.tier));
}

export const overviewMapVersion = document => createHash('sha256').update(JSON.stringify(document ?? null)).digest('hex');
const MAP_RECORD_EXCLUSIONS = new Set(['knowledge', 'playerMemory']);
const mapFacts = record => Object.fromEntries(Object.entries(record || {}).filter(([key]) => !MAP_RECORD_EXCLUSIONS.has(key)));

function changedFacts(before, after) {
    const old = mapFacts(before), next = mapFacts(after);
    const facts = Object.create(null);
    for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
        if (isDeepStrictEqual(old[key], next[key])) continue;
        if (key === 'geometry' && Array.isArray(old[key]) && Array.isArray(next[key])) {
            facts.geometry = { removed: old[key].filter(fact => !next[key].includes(fact)),
                added: next[key].filter(fact => !old[key].includes(fact)) };
        } else {
            facts[key] = { before: old[key] ?? null, after: next[key] ?? null };
        }
    }
    return facts;
}

export const LOCATION_FIELDS_TOOL = {
    type: 'array', maxItems: 64,
    description: 'Optional replacements of an inspected permanent Location Overview supported by a confirmed outcome.',
    items: { type: 'object', additionalProperties: false, required: ['id', 'field', 'content', 'reason'],
        properties: {
            id: { type: 'string', description: 'Exact compact ID of an inspected T1–T3 LOC target.' },
            field: { type: 'string', enum: ['Overview'] },
            content: { type: 'string', minLength: 1, maxLength: 8000 },
            reason: { type: 'string', minLength: 1, maxLength: 1000 },
        } },
};

function invalid(message) {
    throw new MultihogStateError(message, 'LOREBOOK_AGENT_INVALID_ACTION', 502);
}

export function prepareLocationOverviews({ items, inspected, source, args }) {
    if (!items?.length) return [];
    if (!source || items.length > 64) invalid('Overview edits require a confirmed source and at most 64 items.');
    const edits = new Map();
    for (const { id, field, content, reason } of items) {
        const row = inspected.get(id);
        const overview = row?.fields.find(item => item.key.toLowerCase() === 'overview');
        if (!isTieredLocation(row) || !overview || !Number.isInteger(row.revision)) {
            invalid('Use an inspected, scoped T1–T3 location with an existing Overview.');
        }
        if (args.delete_ids?.includes(id) || args.rename?.some(item => item.id === id)
            || args.consolidate?.some(item => item.survivor === id || item.targets.includes(id))) {
            invalid('An Overview edit cannot share a target with a delete, rename, or consolidation.');
        }
        const prose = content.trim();
        const cause = reason.trim();
        const headers = ['Core', 'Map', 'Permanent', 'Chronicle', ...row.fields.map(item => item.key)]
            .map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        if (field !== 'Overview' || !prose || prose.length > 8000 || !cause || cause.length > 1000
            || /\[[^\]\r\n]+\]|^\s*(?:#{1,6}\s|```|~~~)|\n\s*[\w][\w /&()'’-]{0,127}:/m.test(prose)
            || new RegExp(`\\b(?:${headers})\\s*:`, 'i').test(prose)) {
            invalid('Provide only plain Overview prose and a short reason tied to the confirmed outcome.');
        }
        const previous = edits.get(id);
        if (previous && (previous.patch[overview.key] !== prose || previous.overviewReview.reason !== cause)) {
            invalid('Conflicting Overview proposals for the same location.');
        }
        edits.set(id, { op: 'setFields', id, patch: { [overview.key]: prose }, overviewReview: {
            expectedRevision: row.revision, reason: cause, source,
        } });
    }
    return [...edits.values()].filter(edit => {
        const [key, value] = Object.entries(edit.patch)[0];
        return value !== inspected.get(edit.id).fields.find(item => item.key === key).value;
    });
}

/** Describe committed differences by immutable map ID and by stable local IDs within each map. */
export function mapOverviewChanges(beforeMaps, afterMaps) {
    const changes = [];
    for (const [id, after] of afterMaps) {
        const before = beforeMaps.get(id)?.document;
        if (!before || isDeepStrictEqual(before, after.document)) continue;
        const deltas = [];
        for (const section of ['areas', 'assets']) {
            const old = new Map((before[section] || []).map(item => [item.id, item]));
            const next = new Map((after.document[section] || []).map(item => [item.id, item]));
            for (const key of new Set([...old.keys(), ...next.keys()])) {
                const facts = changedFacts(old.get(key), next.get(key));
                if (!Object.keys(facts).length) continue;
                const record = next.get(key) || old.get(key);
                deltas.push({ section, id: key, name: record.name, kind: record.kind, facts });
            }
        }
        const metadata = document => Object.fromEntries(Object.entries(document).filter(([key]) => !['areas', 'assets'].includes(key)));
        const siteFacts = changedFacts(metadata(before), metadata(after.document));
        if (Object.keys(siteFacts).length) deltas.unshift({ section: 'site', facts: siteFacts });
        if (!deltas.length) continue;
        changes.push({ id: after.id, version: overviewMapVersion(after.document),
            areas: deltas.filter(delta => delta.section === 'areas').map(({ id, name }) => ({ id, name })),
            buildings: deltas.filter(delta => delta.kind === 'BUILDING').map(delta => delta.name),
            deltas: deltas.slice(0, 40).map(({ section, id, name, facts }) => ({
                section, id, name, facts: JSON.stringify(facts).slice(0, 2400),
            })), omitted: Math.max(0, deltas.length - 40) });
    }
    return changes;
}

/** Limit an autonomous review to changed map owners, their ancestry and unambiguous linked localities. */
export function locationReviewTargets(catalog, changes, maps) {
    const byId = new Map(catalog.filter(isTieredLocation).map(row => [row.id, row]));
    const targets = new Set();
    const addAncestry = id => {
        while (byId.has(id) && !targets.has(id)) {
            targets.add(id);
            id = byId.get(id).parentId;
        }
    };
    const belongsToMap = (row, ownerId) => {
        const seen = new Set();
        while (row?.parentId && !seen.has(row.parentId)) {
            if (row.parentId === ownerId) return true;
            seen.add(row.parentId);
            row = byId.get(row.parentId);
            if (row?.hasMap) return false;
        }
        return false;
    };
    for (const change of changes) {
        addAncestry(change.id);
        const areas = new Set(change.areas.map(area => area.id));
        for (const map of maps) {
            if (map.hostEntryId === change.id && areas.has(map.hostAreaId)) addAncestry(map.id);
        }
        for (const name of new Set([...change.areas.map(area => area.name), ...change.buildings])) {
            const matches = catalog.filter(row => isTieredLocation(row) && row.label === name && belongsToMap(row, change.id));
            if (matches.length === 1) addAncestry(matches[0].id);
        }
    }
    return [...targets];
}
