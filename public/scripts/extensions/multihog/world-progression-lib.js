/**
 * Pure helpers for location-centric World Currents.
 *
 * World Currents may read entity lore as context for a place, but locations
 * and wider currents are its only simulation subjects. Hidden [MAP] data never
 * crosses this boundary.
 */
import { normalizeDungeonLabel, normalizeMapSiteKind, pickActiveSiteForLocation, stripDungeonMapSection } from './dungeon-reality.js';
import { parseInWorldTime } from './memo-processor.js';
import { isSkeletonEntry, isWorldReportEntry } from './src/state/lore-entry-role.js';

export const WORLD_REPORT_METADATA_KEY = 'rpgWorldProgression';
const SKELETON_LABEL_PREFIX = /^(?:LOCATION|FACTION|CONFLICT):\s*/i;
const MAX_LOCATION_DEPTH = 2;
const lorePath = label => String(label || '').split(/\s*::\s*/).filter(Boolean);

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function entryLabel(entry) {
    return String(entry?.comment || entry?.key?.[0] || '').trim();
}

function entryKeys(entry) {
    return [
        ...(Array.isArray(entry?.key) ? entry.key : []),
        ...(Array.isArray(entry?.keysecondary) ? entry.keysecondary : []),
    ].map(value => String(value || '').trim()).filter(Boolean);
}

function labelIsExcluded(label, keys, excludedTerms) {
    const values = [label, ...(keys || [])].map(normalizeDungeonLabel).filter(Boolean);
    return excludedTerms.some(term => values.some(value => value.includes(term)));
}

function textMentionsAny(text, labels) {
    const haystack = normalizeDungeonLabel(text);
    if (!haystack) return false;
    return labels.some(label => {
        const needle = normalizeDungeonLabel(label);
        if (!needle) return false;
        return haystack === needle
            || haystack.startsWith(`${needle} `)
            || haystack.endsWith(` ${needle}`)
            || haystack.includes(` ${needle} `);
    });
}

function renderRecord(record) {
    return `### ${record.label}\n${record.content}`;
}

/** Resolve the canonical map host chain. Missing, ambiguous and cyclic hosts have no eligible root. */
export function resolveWorldProgressionRoot(site, sites) {
    const seen = new Set();
    while (site) {
        const key = normalizeDungeonLabel(site.siteRoot);
        const identity = site.entryId || key;
        if (!key || seen.has(identity)) return null;
        seen.add(identity);
        if (site.hostEntryId) {
            site = sites.find(candidate => candidate.entryId === site.hostEntryId);
            continue;
        }
        const host = normalizeDungeonLabel(site.document?.hostSite);
        if (host) {
            const matches = sites.filter(candidate => normalizeDungeonLabel(candidate.siteRoot) === host);
            site = matches.length === 1 ? matches[0] : null;
            continue;
        }
        const parent = site.parentId && sites.find(candidate => candidate.entryId === site.parentId);
        if (parent) {
            site = parent;
            continue;
        }
        const unique = sites.filter(candidate => normalizeDungeonLabel(candidate.siteRoot) === key).length === 1;
        return unique && normalizeMapSiteKind(site.document?.kind) !== 'INTERIOR' ? site : null;
    }
    return null;
}

/**
 * Build dossiers for the first two levels of readable location lore.
 * Explicit map hosting and asset ownership keep local places with their host.
 *
 * @returns {{ dossiers: Array<{name:string, aliases:string[], text:string, hasNarrativeLore:boolean}>, globalContext:string }}
 */
export function buildWorldProgressionLocationDossiers(archiveBooks, {
    exclusionList = '',
    sites = [],
} = {}) {
    const excludedTerms = String(exclusionList || '')
        .split(',')
        .map(normalizeDungeonLabel)
        .filter(Boolean);
    const locationRecords = [];
    const contextualRecords = [];

    for (const [bookName, book] of Object.entries(archiveBooks || {})) {
        if (!book?.entries) continue;
        for (const [uid, entry] of Object.entries(book.entries)) {
            if (isWorldReportEntry(entry)) continue;
            const skeleton = isSkeletonEntry(entry);
            const category = String(entry?.extensions?.rpgCategory || '').toUpperCase();
            // Legacy named-individual seeds belong to the retired entity-level
            // skeleton design. Preserve them on disk, but never expose them to WP.
            if (skeleton && category === 'NPC') continue;
            const label = skeleton ? entryLabel(entry).replace(SKELETON_LABEL_PREFIX, '').trim() : entryLabel(entry);
            const content = stripDungeonMapSection(String(entry?.content || '')).trim();
            if (!label || !content) continue;
            const keys = entryKeys(entry);
            const record = {
                bookName,
                uid,
                label,
                keys,
                content,
                skeleton,
                category,
                global: ['FAC', 'EVENT'].includes(category),
            };
            if (category === 'LOC') locationRecords.push(record);
            else contextualRecords.push(record);
        }
    }

    // Skeleton entries are only unrealized seeds. Once normal campaign lore
    // contains the same named subject, the live record is authoritative and
    // the Day-0 seed leaves World Currents's readable context entirely.
    const materializedLabels = new Set(
        [...locationRecords, ...contextualRecords]
            .filter(record => !record.skeleton)
            .map(record => `${record.category}:${normalizeDungeonLabel(record.label)}`),
    );
    const isSupersededSkeleton = record => record.skeleton
        && materializedLabels.has(`${record.category}:${normalizeDungeonLabel(record.label)}`);

    const rootBySite = new Map(sites.map(site => [site, resolveWorldProgressionRoot(site, sites)]));
    const byEntry = new Map(sites.filter(site => site.entryId).map(site => [site.entryId, site]));
    const byRoot = new Map();
    const rootsByPath = new Map();
    const assetOwners = new Map();
    const addRoot = name => {
        const key = normalizeDungeonLabel(name);
        if (!key || byRoot.has(key) || labelIsExcluded(name, [], excludedTerms)) return;
        byRoot.set(key, {
            name,
            locationRecords: [],
            childRecords: [],
            contextualRecords: [],
            aliases: new Set([name]),
            hasNarrativeLore: false,
        });
    };
    for (const [site, root] of rootBySite) {
        const path = site.path || site.siteRoot;
        if (site === root && lorePath(path).length <= MAX_LOCATION_DEPTH) {
            addRoot(site.siteRoot);
            rootsByPath.set(normalizeDungeonLabel(path), normalizeDungeonLabel(site.siteRoot));
            byRoot.get(normalizeDungeonLabel(site.siteRoot))?.aliases.add(path);
        }
        for (const asset of site.document?.assets || []) {
            const key = normalizeDungeonLabel(asset.name);
            if (!assetOwners.has(key)) assetOwners.set(key, new Set());
            assetOwners.get(key).add(root);
        }
    }
    const assignments = locationRecords.filter(record => !isSupersededSkeleton(record)).map(record => {
        const labelKey = normalizeDungeonLabel(record.label);
        const segments = lorePath(record.label);
        const site = byEntry.get(record.uid) || sites.find(candidate => [candidate.path, candidate.siteRoot]
            .some(path => normalizeDungeonLabel(path) === labelKey));
        const parentSite = segments.length > 1 ? pickActiveSiteForLocation(sites, segments.slice(0, -1).join(' :: ')) : null;
        const parentRoot = rootBySite.get(parentSite);
        const leafOwners = assetOwners.get(normalizeDungeonLabel(segments.at(-1)));
        const owners = assetOwners.get(labelKey) || (parentRoot && leafOwners?.has(parentRoot) ? new Set([parentRoot]) : null);
        const root = site ? rootBySite.get(site) : owners?.size === 1 ? [...owners][0] : null;
        if (site || owners) {
            const key = normalizeDungeonLabel(root?.siteRoot);
            if (!root || lorePath(root.path || root.siteRoot).length <= MAX_LOCATION_DEPTH) {
                if (site === root) rootsByPath.set(labelKey, key);
                return { record, key, rootRecord: site === root };
            }
        }
        if (segments.length <= MAX_LOCATION_DEPTH) {
            addRoot(record.label);
            rootsByPath.set(labelKey, labelKey);
            return { record, key: labelKey, rootRecord: true };
        }
        return { record, segments, rootRecord: false };
    });
    for (const { record, key: assignedKey, segments, rootRecord } of assignments) {
        const key = assignedKey ?? [MAX_LOCATION_DEPTH, 1]
            .map(depth => rootsByPath.get(normalizeDungeonLabel(segments.slice(0, depth).join(' :: '))))
            .find(Boolean);
        const dossier = byRoot.get(key);
        if (!dossier) continue;
        if (labelIsExcluded(record.label, record.keys, excludedTerms)) {
            if (rootRecord) byRoot.delete(key);
            continue;
        }
        (rootRecord ? dossier.locationRecords : dossier.childRecords).push(record);
        dossier.aliases.add(record.label);
        const leaf = String(record.label).split(/\s*::\s*/).at(-1)?.trim();
        if (leaf) dossier.aliases.add(leaf);
        if (!record.skeleton) dossier.hasNarrativeLore = true;
    }

    for (const dossier of byRoot.values()) {
        const aliases = [...dossier.aliases];
        for (const record of contextualRecords.filter(record => !isSupersededSkeleton(record))) {
            const searchable = `${record.label}\n${record.keys.join('\n')}\n${record.content}`;
            if (textMentionsAny(searchable, aliases)) dossier.contextualRecords.push(record);
        }
    }

    const dossiers = [...byRoot.values()]
        .map(dossier => {
            const seen = new Set();
            const unique = records => records.filter(record => {
                const key = `${record.bookName}::${record.uid}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
            const location = unique(dossier.locationRecords);
            const children = unique(dossier.childRecords).slice(0, 6);
            // Factions/events are rendered once in wider-world context below;
            // avoid duplicating them inside every location dossier they mention.
            const context = unique(dossier.contextualRecords.filter(record => !record.global));
            const blocks = [
                '## LOCATION LORE',
                location.map(renderRecord).join('\n\n') || '(No readable location lore.)',
            ];
            if (children.length) {
                const summaries = children.map(record => {
                    const summary = record.content.replace(/\s+/g, ' ');
                    return `- ${record.label}: ${summary.length > 200 ? `${summary.slice(0, 197).trimEnd()}…` : summary}`;
                });
                blocks.push('', '## SUB-LOCATIONS / LOCAL CONTEXT (READ-ONLY — DO NOT CREATE SEPARATE HEADINGS)', summaries.join('\n'));
            }
            if (context.length) {
                blocks.push('', '## PERTINENT CONTEXT (READ-ONLY CONSTRAINTS)', context.map(renderRecord).join('\n\n'));
            }
            return {
                name: dossier.name,
                aliases: [...dossier.aliases],
                text: blocks.join('\n'),
                hasNarrativeLore: dossier.hasNarrativeLore,
            };
        })
        .sort((left, right) => left.name.localeCompare(right.name));

    const globalRecords = contextualRecords.filter(record => record.global && !isSupersededSkeleton(record));
    const globalContext = globalRecords.length
        ? globalRecords.map(renderRecord).join('\n\n')
        : '(No separate regional or global lore records.)';

    return { dossiers, globalContext };
}

function firedMinutes(label) {
    const value = parseInWorldTime(String(label || ''));
    return Number.isFinite(value) && value >= 0 ? value : -1;
}

function shuffle(items, random) {
    const out = [...items];
    for (let index = out.length - 1; index > 0; index--) {
        const next = Math.floor(random() * (index + 1));
        [out[index], out[next]] = [out[next], out[index]];
    }
    return out;
}

/** Oldest-unadvanced locations first; randomization only breaks equal-time cohorts. */
export function selectWorldProgressionLocations(dossiers, {
    count = 3,
    lastAdvanced = {},
    randomize = true,
    random = Math.random,
    sites = [],
    currentLocation = '',
} = {}) {
    const limit = Math.max(1, Math.min(12, Number(count) || 3));
    const available = new Map((dossiers || []).map(dossier => [normalizeDungeonLabel(dossier.name), dossier]));
    const activeSite = pickActiveSiteForLocation(sites, currentLocation);
    const active = resolveWorldProgressionRoot(activeSite, sites);
    const locationPaths = [...available.values()].flatMap(dossier =>
        (dossier.aliases || [dossier.name]).map(siteRoot => ({ siteRoot, dossier })));
    const match = pickActiveSiteForLocation(locationPaths, currentLocation);
    const activeKey = normalizeDungeonLabel(activeSite !== active && active ? active.siteRoot : match?.dossier.name || active?.siteRoot);
    const current = available.get(activeKey);
    available.delete(activeKey);
    const rows = [...available.values()].map(dossier => ({
        dossier,
        last: firedMinutes(lastAdvanced?.[normalizeDungeonLabel(dossier.name)]),
    }));
    const cohorts = new Map();
    for (const row of rows) {
        if (!cohorts.has(row.last)) cohorts.set(row.last, []);
        cohorts.get(row.last).push(row.dossier);
    }
    const ordered = current ? [current] : [];
    for (const minute of [...cohorts.keys()].sort((a, b) => a - b)) {
        const cohort = cohorts.get(minute);
        ordered.push(...(randomize ? shuffle(cohort, typeof random === 'function' ? random : Math.random) : cohort));
    }
    return ordered.slice(0, limit);
}

function cleanHeading(line) {
    return String(line || '')
        .trim()
        .replace(/^#{1,6}\s*/, '')
        .replace(/^\*\*(.*?)\*\*$/, '$1')
        .replace(/:\s*$/, '')
        .trim();
}

function isWiderCurrentsHeading(label) {
    const key = normalizeDungeonLabel(label);
    return ['wider currents', 'global currents', 'regional currents', 'wider world', 'global'].includes(key);
}

/**
 * Extract one location section plus Wider Currents from a prose World Report.
 * Legacy unsectioned reports fall back to the full report only when they name
 * the site. No entity/map matching is performed.
 */
export function extractWorldReportForLocation(reportText, siteRoot, coverage = []) {
    const report = String(reportText || '').trim();
    const siteKey = normalizeDungeonLabel(siteRoot);
    if (!report || !siteKey) return '';
    const headings = [...new Set([siteRoot, ...(Array.isArray(coverage) ? coverage : [])].map(String).filter(Boolean))];
    const headingKeys = new Map(headings.map(label => [normalizeDungeonLabel(label), label]));
    const lines = report.split(/\r?\n/);
    const sections = [];
    let current = null;
    for (const line of lines) {
        const cleaned = cleanHeading(line);
        const key = normalizeDungeonLabel(cleaned);
        const markdownHeading = /^\s*#{1,6}\s+/.test(line);
        const recognized = headingKeys.has(key) || isWiderCurrentsHeading(cleaned);
        if (markdownHeading || (recognized && (String(line).trim() === cleaned || /^\*\*/.test(String(line).trim())))) {
            if (current) sections.push(current);
            current = { label: cleaned, key, lines: [] };
            continue;
        }
        if (current) current.lines.push(line);
    }
    if (current) sections.push(current);

    const selected = sections.filter(section => section.key === siteKey || isWiderCurrentsHeading(section.label));
    if (selected.length) {
        return selected
            .map(section => `## ${section.label}\n${section.lines.join('\n').trim()}`.trim())
            .filter(Boolean)
            .join('\n\n');
    }
    return !sections.length && textMentionsAny(report, [siteRoot]) ? report : '';
}

/**
 * Select recent global pressure plus the latest reports explicitly targeted at
 * this location. Targeted reports remain discoverable even in very large map
 * stacks where they have fallen outside the global lookback.
 */
export function selectPendingWorldReportsForLocation(reports, siteRoot, {
    lookback = 5,
    applied = {},
} = {}) {
    const limit = Math.max(1, Math.min(20, Number(lookback) || 5));
    const siteKey = normalizeDungeonLabel(siteRoot);
    const rows = Array.isArray(reports) ? reports : [];
    const recent = rows.slice(-limit);
    const targeted = rows.filter(report => (report.selectedLocations || [])
        .some(location => normalizeDungeonLabel(location) === siteKey))
        .slice(-limit);
    const candidateIds = new Set([...recent, ...targeted].map(report => report.reportId));
    return rows.filter(report => candidateIds.has(report.reportId)).map(report => {
        if (!report.reportId || applied?.[report.reportId]) return null;
        const excerpt = extractWorldReportForLocation(
            report.content,
            siteRoot,
            report.selectedLocations,
        );
        return excerpt ? { ...report, excerpt } : null;
    }).filter(Boolean);
}

export function normalizeWorldReportMetadata(entry, bookName = '', uid = '') {
    const raw = entry?.extensions?.[WORLD_REPORT_METADATA_KEY];
    const coverage = Array.isArray(raw?.selectedLocations)
        ? raw.selectedLocations.map(value => String(value || '').trim()).filter(Boolean)
        : [];
    return {
        reportId: String(raw?.reportId || `${bookName}::${uid}`).trim(),
        periodLabel: String(raw?.periodLabel || entry?.comment || '').trim(),
        selectedLocations: coverage,
    };
}

export function stampLocationAdvancement(lastAdvanced, locations, periodLabel) {
    const next = clone(lastAdvanced && typeof lastAdvanced === 'object' ? lastAdvanced : {});
    for (const location of locations || []) {
        const key = normalizeDungeonLabel(location);
        if (key) next[key] = String(periodLabel || '').trim();
    }
    return next;
}
