import { formatEntityBody } from '../lorebooks/entity-fields.js';
import { isSkeletonEntry, isWorldReportEntry } from '../../public/scripts/extensions/multihog/src/state/lore-entry-role.js';
import {
    dungeonSiteRootsMatch,
    getDungeonMessageText,
    normalizeDungeonLabel,
    normalizeMapSiteKind,
    stripCapturedDungeonMapsFromPrompt,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import {
    STAGE_A_MAX_CHILD_LOCS,
    STAGE_A_MAX_CHILD_SNIPPET_CHARS,
    STAGE_A_MAX_LOC_CHARS,
    compactLocationSnippet,
    findDirectChildLocations,
    formatStageALocationLoreTree,
    resolveEnclosingLocationParent,
    resolveLocationLoreEntry,
} from '../../public/scripts/extensions/multihog/map-agent-classifier.js';
import { OFFERED_OPTIONS_HEADER, markCyoaChoiceBlocksUnchosen, neutralizeOfferedOptionMarkerLines, stripEvidencePayloads } from '../../public/scripts/extensions/multihog/src/state/present-now.js';
import { cleanToolCallMessage } from '../../public/scripts/extensions/multihog/memo-processor.js';

export const DEFAULT_STAGE_A_LIMITS = Object.freeze({
    maxChildren: STAGE_A_MAX_CHILD_LOCS,
    maxChildSnippetChars: STAGE_A_MAX_CHILD_SNIPPET_CHARS,
    maxCurrentLocChars: STAGE_A_MAX_LOC_CHARS,
});

export const DEFAULT_STAGE_B_LIMITS = Object.freeze({
    maxHistoryTurns: 10,
    maxHistoryChars: 10000,
    maxChildLocs: 8,
    maxEntityEntries: 10,
    maxEntryChars: 2200,
    maxLoreChars: 12000,
    maxQuestsChars: 2500,
    maxMapContextChars: 4000,
    maxWorldReports: 3,
    maxWorldReportChars: 2500,
    maxEconomyChars: 1200,
    maxTotalChars: 28000,
});

function text(value) {
    return String(value || '').trim();
}

function boundText(value, maxChars) {
    const str = text(value);
    if (!str || !Number.isFinite(maxChars) || maxChars <= 0) return '';
    if (str.length <= maxChars) return str;
    return `${str.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function isSkeletonRow(row) {
    return isSkeletonEntry(row) || String(row?.role || '').toLowerCase() === 'skeleton';
}

function isWorldRow(row) {
    if (isSkeletonRow(row)) return false;
    return isWorldReportEntry(row)
        || String(row?.role || '').toLowerCase() === 'world_report'
        || String(row?.category || '').toUpperCase() === 'WORLD';
}

function stripTransientMarkup(raw) {
    return String(raw || '')
        .replace(/<details[^>]*>[\s\S]*?<\/details>/gi, '')
        .replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi, '')
        .trim();
}

function escapeRegExp(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readEntriesSafe(lore, ids) {
    if (!lore || typeof lore.readEntries !== 'function' || !ids.length) return new Map();
    const rows = lore.readEntries(ids) || [];
    return new Map(rows.map(row => [row.id, row]));
}

/**
 * Stage A helper: resolve the current Location footer against LOC catalog entries
 * (deepest segment first, with breadcrumb fallback), plus the enclosing top-level
 * parent LOC and its map status (MAPPED vs UNMAPPED), reading only bounded entries.
 */
export function resolveStageALocationLoreTree({
    lore = null,
    scopeId = '',
    catalog = null,
    currentLocation = '',
    mappedSites = null,
    limits = {},
} = {}) {
    const rows = Array.isArray(catalog)
        ? catalog
        : (lore && typeof lore.catalog === 'function' ? lore.catalog({ scopeId }) : []);
    const match = resolveLocationLoreEntry(rows, currentLocation);
    const parentResolution = resolveEnclosingLocationParent(rows, currentLocation, mappedSites);
    if (!match && !parentResolution) return null;

    const maxChildren = Math.max(0, Number(limits.maxChildren ?? DEFAULT_STAGE_A_LIMITS.maxChildren));
    const maxChildSnippetChars = Math.max(40, Number(limits.maxChildSnippetChars ?? DEFAULT_STAGE_A_LIMITS.maxChildSnippetChars));
    const maxCurrentLocChars = Math.max(200, Number(limits.maxCurrentLocChars ?? DEFAULT_STAGE_A_LIMITS.maxCurrentLocChars));

    const matchedChildrenAll = match ? findDirectChildLocations(rows, match.row) : [];
    const cappedMatchedRows = maxChildren > 0 ? matchedChildrenAll.slice(0, maxChildren) : [];

    const parentRow = parentResolution?.enclosingParent || null;
    const parentChildrenAll = parentResolution?.childRows || [];
    const cappedParentRows = maxChildren > 0 ? parentChildrenAll.slice(0, maxChildren) : [];

    const targetIds = [...new Set([
        ...(match ? [match.row.id] : []),
        ...(parentRow ? [parentRow.id] : []),
        ...cappedMatchedRows.map(child => child.id),
        ...cappedParentRows.map(child => child.id),
    ])];
    const entriesById = readEntriesSafe(lore, targetIds);

    const toChildSummary = (childRow) => {
        const read = entriesById.get(childRow.id);
        const childBody = read ? formatEntityBody(read.fields, read.entry?.content || '') : '';
        return {
            id: childRow.id,
            label: childRow.label || childRow.path || childRow.id,
            path: childRow.path || '',
            hasMap: Boolean(childRow.hasMap),
            snippet: compactLocationSnippet(childBody, maxChildSnippetChars),
        };
    };

    const matchedRead = match ? entriesById.get(match.row.id) : null;
    const matchedRawBody = matchedRead
        ? formatEntityBody(matchedRead.fields, matchedRead.entry?.content || '')
        : '';
    const matchedBody = boundText(matchedRawBody, maxCurrentLocChars);
    const children = cappedMatchedRows.map(toChildSummary);
    const totalChildCount = matchedChildrenAll.length;
    const omittedChildCount = Math.max(0, totalChildCount - children.length);

    let enclosingParent = null;
    if (parentResolution && parentRow) {
        const parentRead = entriesById.get(parentRow.id);
        const parentRawBody = parentRead
            ? formatEntityBody(parentRead.fields, parentRead.entry?.content || '')
            : '';
        const parentBody = boundText(parentRawBody, maxCurrentLocChars);
        const parentChildren = cappedParentRows.map(toChildSummary);
        const parentTotalChildCount = parentChildrenAll.length;
        const parentOmittedChildCount = Math.max(0, parentTotalChildCount - parentChildren.length);
        enclosingParent = {
            id: parentRow.id,
            label: parentRow.label || parentRow.path || parentRow.id,
            path: parentRow.path || '',
            hasMap: parentResolution.mapStatus === 'MAPPED',
            body: parentBody,
            mapStatus: parentResolution.mapStatus,
            mappedSite: parentResolution.mappedSite,
            walkedUp: parentResolution.walkedUp,
            currentSubLocation: parentResolution.currentSubLocation,
            leafSegment: parentResolution.leafSegment,
            children: parentChildren,
            totalChildCount: parentTotalChildCount,
            omittedChildCount: parentOmittedChildCount,
        };
    }

    const matchedHasMap = Boolean(
        match?.row?.hasMap
        || (enclosingParent && match?.row?.id === enclosingParent.id && enclosingParent.mapStatus === 'MAPPED'),
    );

    const tree = {
        requestedLocation: text(currentLocation),
        matched: match ? {
            id: match.row.id,
            label: match.row.label || match.row.path || match.row.id,
            path: match.row.path || '',
            hasMap: matchedHasMap,
            body: matchedBody,
        } : null,
        matchedSegment: match?.matchedSegment || '',
        fellBack: Boolean(match?.fellBack),
        children,
        totalChildCount,
        omittedChildCount,
        enclosingParent,
        formatted: '',
    };
    tree.formatted = formatStageALocationLoreTree(tree);
    return tree;
}

/**
 * Build a bounded recent campaign history window (last ~maxTurns turns) stripped
 * of private map/reality blocks for Stage B creation or building population.
 */
export function buildHydratedChatHistory(messages, {
    maxTurns = DEFAULT_STAGE_B_LIMITS.maxHistoryTurns,
    maxChars = DEFAULT_STAGE_B_LIMITS.maxHistoryChars,
    sites = null,
    includeHidden = null,
    preserveUnchosenOptions = false,
} = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const clone = list.map(msg => ({
        ...msg,
        content: Array.isArray(msg?.content)
            ? msg.content.map(part => (part && typeof part === 'object' ? { ...part } : part))
            : msg?.content,
    }));
    stripCapturedDungeonMapsFromPrompt(clone, sites ? { sites } : undefined);

    const turnLimit = Math.max(1, Number(maxTurns) || DEFAULT_STAGE_B_LIMITS.maxHistoryTurns);
    const charLimit = Math.max(400, Number(maxChars) || DEFAULT_STAGE_B_LIMITS.maxHistoryChars);

    const filterEvidence = typeof includeHidden === 'boolean' || preserveUnchosenOptions;
    const eligibleMessage = msg => Boolean(msg && !msg.is_system
        && (!filterEvidence || includeHidden === true || !msg.is_hidden)
        && (!filterEvidence || !(msg.extra?.summary || msg.extra?.is_summary || msg.extra?.summary_data)));
    const formattedEntries = [];
    let userTurnsSeen = 0;
    for (let i = clone.length - 1; i >= 0; i--) {
        const msg = clone[i];
        if (!eligibleMessage(msg)) continue;
        const rawBody = getDungeonMessageText(msg);
        const toolStripped = preserveUnchosenOptions ? cleanToolCallMessage(rawBody) : rawBody;
        if (preserveUnchosenOptions && toolStripped === null) continue;
        const body = preserveUnchosenOptions ? toolStripped : stripTransientMarkup(rawBody);
        if (!body) continue;
        const safeBody = preserveUnchosenOptions && msg.is_user
            ? neutralizeOfferedOptionMarkerLines(stripEvidencePayloads(body)) : body;
        const evidenceBody = preserveUnchosenOptions && !msg.is_user
            ? markCyoaChoiceBlocksUnchosen(safeBody) : safeBody;
        if (!evidenceBody) continue;
        const role = msg.is_user ? 'PLAYER' : 'NARRATOR';
        const rolePrefix = preserveUnchosenOptions && evidenceBody.startsWith(OFFERED_OPTIONS_HEADER)
            ? `${role}:\n` : `${role}: `;
        formattedEntries.unshift({ isUser: Boolean(msg.is_user), line: `${rolePrefix}${evidenceBody}` });
        if (msg.is_user) {
            userTurnsSeen += 1;
            if (userTurnsSeen >= turnLimit) break;
        } else if (!msg.is_user && formattedEntries.length >= turnLimit * 2) {
            break;
        }
    }

    const totalBeforeCharCap = formattedEntries.length;
    const kept = [];
    let usedChars = 0;
    for (let i = formattedEntries.length - 1; i >= 0; i--) {
        const line = formattedEntries[i].line;
        const cost = line.length + (kept.length ? 2 : 0);
        if (kept.length && usedChars + cost > charLimit) break;
        if (!kept.length && line.length > charLimit) {
            // Never slice through a generated option-boundary pair. Opted-in
            // entries are omitted atomically; legacy callers keep the old cap.
            if (preserveUnchosenOptions) continue;
            kept.unshift(`${line.slice(0, Math.max(0, charLimit - 1)).trimEnd()}…`);
            usedChars = kept[0].length;
            break;
        }
        kept.unshift(line);
        usedChars += cost;
    }

    const truncated = userTurnsSeen < list.filter(message => eligibleMessage(message) && message.is_user).length
        || kept.length < totalBeforeCharCap
        || (kept[0]?.endsWith('…') && formattedEntries.some(entry => entry.line.length > charLimit));

    return {
        text: kept.join('\n\n'),
        turnCount: Math.max(kept.filter(line => line.startsWith('PLAYER:')).length, kept.length ? 1 : 0),
        messageCount: kept.length,
        truncated,
    };
}

function isQuestRelevant(questLine, searchTerms) {
    if (!searchTerms.length) return false;
    const normalizedLine = normalizeDungeonLabel(questLine);
    if (!normalizedLine) return false;
    return searchTerms.some(term => term.length >= 3 && normalizedLine.includes(term));
}

/**
 * Extract active quests/objectives from tracker memo or quest array, prioritizing
 * entries matching the target site, parent location, factions, or NPCs.
 */
export function extractHydratedActiveQuests(settings, searchTerms = [], {
    maxChars = DEFAULT_STAGE_B_LIMITS.maxQuestsChars,
} = {}) {
    const normalizedTerms = [...new Set(
        (Array.isArray(searchTerms) ? searchTerms : [])
            .map(term => normalizeDungeonLabel(term))
            .filter(term => term.length >= 3),
    )];

    const memoMatch = String(settings?.currentMemo || '').match(/\[QUESTS\]([\s\S]*?)\[\/QUESTS\]/i);
    let rawLines = [];
    if (memoMatch) {
        rawLines = memoMatch[1]
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line && !/^(?:none\.?|n\/a|\(none\))$/i.test(line));
    }

    if (!rawLines.length && Array.isArray(settings?.quests)) {
        rawLines = settings.quests
            .filter((quest) => {
                if (!quest) return false;
                const status = String(quest.status || quest.state || 'active').toLowerCase();
                return !['completed', 'done', 'failed', 'abandoned', 'cancelled'].includes(status);
            })
            .map((quest) => {
                if (typeof quest === 'string') return quest.trim();
                const title = text(quest.title || quest.name || quest.id);
                const summary = text(quest.objective || quest.description || quest.summary || quest.detail);
                if (!title && !summary) return '';
                return `- ${title}${summary ? `: ${summary}` : ''}`;
            })
            .filter(Boolean);
    }

    if (!rawLines.length) return '';

    const prioritized = [];
    const secondary = [];
    for (const line of rawLines) {
        if (isQuestRelevant(line, normalizedTerms)) {
            prioritized.push(line);
        } else {
            secondary.push(line);
        }
    }

    const ordered = [...prioritized, ...secondary];
    const selected = [];
    let usedChars = 0;
    for (const line of ordered) {
        const nextCost = line.length + (selected.length ? 1 : 0);
        if (selected.length && usedChars + nextCost > maxChars) break;
        if (!selected.length && line.length > maxChars) {
            selected.push(boundText(line, maxChars));
            break;
        }
        selected.push(line);
        usedChars += nextCost;
    }
    return selected.join('\n');
}

function summarizeAreas(document, highlightAreaId = '') {
    const areas = Array.isArray(document?.areas) ? document.areas : [];
    if (!areas.length) return '(none)';
    return areas.map((area) => {
        const mark = highlightAreaId && area.id === highlightAreaId ? ' [TARGET]' : '';
        return `${area.name || area.id} (${area.id}, ${area.knowledge || 'UNREVEALED'})${mark}`;
    }).join('; ');
}

function summarizeAssetsInArea(document, areaId, highlightBuildingId = '') {
    const assets = (Array.isArray(document?.assets) ? document.assets : [])
        .filter(asset => asset.location === areaId);
    if (!assets.length) return '- None.';
    return assets.map((asset) => {
        const mark = highlightBuildingId && asset.id === highlightBuildingId ? ' [TARGET BUILDING]' : '';
        const detail = text(asset.detail) ? ` — ${text(asset.detail)}` : '';
        return `- ${asset.name} (${asset.id} | ${asset.kind} | ${asset.state} | ${asset.knowledge})${mark}${detail}`;
    }).join('\n');
}

/**
 * Summarize parent map layout/area (for attachTo or FILL_BUILDING) and sibling
 * or absorbed child maps (for include[] or same-host peers).
 */
export function buildParentAndSiblingMapContext({
    loadedSites = null,
    parentSite = '',
    attachTo = null,
    include = [],
    buildingTarget = null,
    maxChars = DEFAULT_STAGE_B_LIMITS.maxMapContextChars,
} = {}) {
    const sites = Object.values(loadedSites?.sites || {});
    if (!sites.length) return '';

    const sections = [];
    const parentName = text(attachTo?.site) || text(parentSite);
    const parentRecord = parentName
        ? sites.find(record => dungeonSiteRootsMatch(record?.siteRoot, parentName))
        : null;

    if (parentRecord?.document) {
        const doc = parentRecord.document;
        const areas = Array.isArray(doc.areas) ? doc.areas : [];
        const targetCellName = text(attachTo?.cell) || text(buildingTarget?.area?.name) || text(buildingTarget?.area?.id);
        const targetArea = buildingTarget?.area
            || (targetCellName
                ? areas.find(area => area.id === targetCellName
                    || normalizeDungeonLabel(area.name) === normalizeDungeonLabel(targetCellName))
                : null)
            || null;
        const parentLines = [
            `Parent Site: ${doc.site || parentRecord.siteRoot} (${normalizeMapSiteKind(doc.kind)}, Threat: ${doc.threat || 'LOW'})`,
            `Parent Areas: ${summarizeAreas(doc, targetArea?.id)}`,
        ];
        if (targetArea) {
            const geom = Array.isArray(targetArea.geometry) && targetArea.geometry.length
                ? targetArea.geometry.join(' ')
                : '(none)';
            const routes = Array.isArray(targetArea.connections) && targetArea.connections.length
                ? targetArea.connections.map(conn => `${conn.to} (${conn.state || 'OPEN'}${conn.detail ? `: ${conn.detail}` : ''})`).join('; ')
                : '(none)';
            parentLines.push(
                `Target Parent Area: ${targetArea.name} (${targetArea.id})`,
                `Area Geometry: ${geom}`,
                `Area Connections: ${routes}`,
                'Existing Assets in Target Area:',
                summarizeAssetsInArea(doc, targetArea.id, buildingTarget?.building?.id || ''),
            );
        }
        sections.push(parentLines.join('\n'));

        const siblingDocs = sites.filter((record) => {
            const childDoc = record?.document;
            return childDoc?.hostSite
                && dungeonSiteRootsMatch(childDoc.hostSite, parentRecord.siteRoot)
                && !dungeonSiteRootsMatch(record.siteRoot, parentRecord.siteRoot);
        });
        if (siblingDocs.length) {
            const siblingLines = siblingDocs.map((record) => {
                const childDoc = record.document;
                const firstArea = Array.isArray(childDoc.areas) ? childDoc.areas[0] : null;
                return `- ${childDoc.site || record.siteRoot} (${normalizeMapSiteKind(childDoc.kind)}, Threat: ${childDoc.threat || 'LOW'})${firstArea ? `, Entrance: ${firstArea.name}` : ''}`;
            });
            sections.push(`Existing Child/Sibling Maps Hosted by ${parentRecord.siteRoot}:\n${siblingLines.join('\n')}`);
        }
    }

    const includeNames = Array.isArray(include) ? include.map(item => text(item)).filter(Boolean) : [];
    if (includeNames.length) {
        const absorbed = [];
        for (const name of includeNames) {
            const childRecord = sites.find(record => dungeonSiteRootsMatch(record?.siteRoot, name));
            if (!childRecord?.document) {
                absorbed.push(`- ${name}: (referenced for settlement absorption)`);
                continue;
            }
            const childDoc = childRecord.document;
            const areaList = (Array.isArray(childDoc.areas) ? childDoc.areas : [])
                .map(area => `${area.name} (${area.knowledge || 'UNREVEALED'})`)
                .slice(0, 6)
                .join(', ');
            absorbed.push(`- ${childDoc.site || childRecord.siteRoot} (${normalizeMapSiteKind(childDoc.kind)}, Threat: ${childDoc.threat || 'LOW'}) — Areas: ${areaList || '(none)'}`);
        }
        if (absorbed.length) {
            sections.push(`Absorbed Child Maps (include[]):\n${absorbed.join('\n')}`);
        }
    }

    return boundText(sections.join('\n\n'), maxChars);
}

/**
 * Load recent World Progression reports and the campaign Economy Anchor (if set).
 */
export function buildWorldContextAnchors({
    lore = null,
    catalog = [],
    scopeState = {},
    settings = {},
    limits = {},
} = {}) {
    const maxWorldReports = Math.max(0, Number(limits.maxWorldReports ?? DEFAULT_STAGE_B_LIMITS.maxWorldReports));
    const maxWorldReportChars = Math.max(200, Number(limits.maxWorldReportChars ?? DEFAULT_STAGE_B_LIMITS.maxWorldReportChars));
    const maxEconomyChars = Math.max(100, Number(limits.maxEconomyChars ?? DEFAULT_STAGE_B_LIMITS.maxEconomyChars));

    const activeWorldSet = new Set(Array.isArray(scopeState?.activeWorldKeys) ? scopeState.activeWorldKeys : []);
    const worldCandidates = (Array.isArray(catalog) ? catalog : [])
        .filter(isWorldRow)
        .sort((a, b) => {
            const aActive = activeWorldSet.has(a.id) ? 1 : 0;
            const bActive = activeWorldSet.has(b.id) ? 1 : 0;
            if (aActive !== bActive) return bActive - aActive;
            const aNum = Number(String(a.id || '').split(':')[1]) || 0;
            const bNum = Number(String(b.id || '').split(':')[1]) || 0;
            return bNum - aNum;
        })
        .slice(0, maxWorldReports);

    const entriesById = readEntriesSafe(lore, worldCandidates.map(row => row.id));
    const worldReports = [];
    let usedChars = 0;
    for (const row of worldCandidates) {
        const read = entriesById.get(row.id);
        const body = read ? formatEntityBody(read.fields, read.entry?.content || '') : '';
        const cleanBody = text(body);
        if (!cleanBody) continue;
        const header = `#### ${row.path || row.label || row.id} (${row.id})`;
        const block = `${header}\n${cleanBody}`;
        const remaining = maxWorldReportChars - usedChars - (worldReports.length ? 2 : 0);
        if (remaining < 120) break;
        const clipped = boundText(block, remaining);
        worldReports.push(clipped);
        usedChars += clipped.length + (worldReports.length > 1 ? 2 : 0);
    }

    const economyAnchor = boundText(settings?.economyAnchor, maxEconomyChars);
    return {
        worldReports,
        economyAnchor,
    };
}

function scoreEntityRelevance(row, primaryCorpus, historyCorpus, activeScopeSet) {
    const label = normalizeDungeonLabel(row.label);
    const keys = (Array.isArray(row.keys) ? row.keys : [])
        .map(key => normalizeDungeonLabel(key))
        .filter(key => key.length >= 3);
    const terms = [...new Set([label, ...keys].filter(term => term.length >= 3))];
    if (!terms.length) return activeScopeSet.has(row.id) ? 1 : 0;

    let score = 0;
    const matchesCorpus = (corpus, term) => {
        if (!corpus || !term) return false;
        if (term.length <= 4) {
            return new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i').test(corpus);
        }
        return corpus.includes(term);
    };

    if (terms.some(term => matchesCorpus(primaryCorpus, term))) score += 4;
    if (terms.some(term => matchesCorpus(historyCorpus, term))) score += 3;
    if (score > 0 && activeScopeSet.has(row.id)) score += 1;
    return score;
}

/**
 * Format a hydrated Stage B dossier into a single bounded prompt block.
 */
export function formatHydratedMapContext(dossier, {
    includeHistory = true,
    maxTotalChars = DEFAULT_STAGE_B_LIMITS.maxTotalChars,
} = {}) {
    if (!dossier || typeof dossier !== 'object') return '';
    const sections = [];

    if (includeHistory && text(dossier.recentHistory)) {
        sections.push(`### RECENT CAMPAIGN HISTORY\n${text(dossier.recentHistory)}`);
    }

    if (Array.isArray(dossier.loreEntries) && dossier.loreEntries.length) {
        const blocks = dossier.loreEntries.map((entry) => {
            const label = entry.path || entry.label || entry.id;
            return `#### [${entry.category}] ${label} (${entry.id})\n${entry.body}`;
        });
        sections.push(`### RELEVANT LOREBOOK ENTRIES (LOC / FAC / NPC)\n${blocks.join('\n\n')}`);
    }

    if (text(dossier.activeQuests)) {
        sections.push(`### ACTIVE QUESTS & OBJECTIVES\n${text(dossier.activeQuests)}`);
    }

    if (text(dossier.parentSiblingMaps)) {
        sections.push(`### PARENT & SIBLING MAP CONTEXT\n${text(dossier.parentSiblingMaps)}`);
    }

    if (Array.isArray(dossier.worldAnchors?.worldReports) && dossier.worldAnchors.worldReports.length) {
        sections.push(`### WORLD PROGRESSION REPORTS\n${dossier.worldAnchors.worldReports.join('\n\n')}`);
    }

    if (text(dossier.worldAnchors?.economyAnchor)) {
        sections.push(`### CAMPAIGN ECONOMY ANCHOR\n${text(dossier.worldAnchors.economyAnchor)}`);
    }

    if (!sections.length) return '';
    const header = 'HYDRATED CAMPAIGN DOSSIER (STAGE B)\nTreat these records as authoritative campaign context when designing or populating the target site.\n\n';
    return boundText(`${header}${sections.join('\n\n')}`, maxTotalChars);
}

/**
 * Stage B lazy context hydration: invoked ONLY when Stage A classifies CREATE_MAP
 * or FILL_BUILDING. Assembles a bounded campaign dossier from SQLite/state stores.
 */
export function hydrateMapCreationContext({
    lore = null,
    settings = {},
    messages = [],
    scopeId = '',
    action = '',
    targetSite = '',
    parentSite = '',
    attachTo = null,
    include = [],
    buildingTarget = null,
    loadedSites = null,
    currentLocation = '',
    stageALocTree = null,
    parentPromotion = null,
    includeHidden = null,
    preserveUnchosenOptions = false,
    limits = {},
} = {}) {
    const mergedLimits = { ...DEFAULT_STAGE_B_LIMITS, ...limits };
    const recentHistory = buildHydratedChatHistory(messages, {
        maxTurns: mergedLimits.maxHistoryTurns,
        maxChars: mergedLimits.maxHistoryChars,
        sites: loadedSites?.sites || null,
        includeHidden,
        preserveUnchosenOptions,
    });

    const catalog = lore && typeof lore.catalog === 'function' ? (lore.catalog({ scopeId }) || []) : [];
    const scopeState = lore && typeof lore.getScopeState === 'function' ? (lore.getScopeState(scopeId)?.value || {}) : {};
    const activeScopeSet = new Set(
        ['activeRouterKeys', 'keywordActivatedKeys', 'pinnedRouterKeys'].flatMap(key => scopeState[key] || []),
    );

    // 1. Collect target, promoted parent, current, and enclosing LOC entries + relevant direct children.
    const locMatches = [];
    if (parentPromotion?.entryId) {
        const promotedRow = catalog.find(row => row.id === parentPromotion.entryId);
        if (promotedRow) locMatches.push(promotedRow);
    }
    for (const candidateLocation of [targetSite, currentLocation, attachTo?.site, parentSite]) {
        const matched = resolveLocationLoreEntry(catalog, candidateLocation);
        if (matched?.row && !locMatches.some(row => row.id === matched.row.id)) {
            locMatches.push(matched.row);
        }
    }
    if (stageALocTree?.matched?.id) {
        const stageARow = catalog.find(row => row.id === stageALocTree.matched.id);
        if (stageARow && !locMatches.some(row => row.id === stageARow.id)) {
            locMatches.splice(parentPromotion?.entryId ? 1 : 0, 0, stageARow);
        }
    }

    const primaryLoc = locMatches[0] || null;
    const directChildren = primaryLoc ? findDirectChildLocations(catalog, primaryLoc) : [];
    const historyNorm = normalizeDungeonLabel(recentHistory.text);
    const targetBuildingNorm = normalizeDungeonLabel(buildingTarget?.building?.name || buildingTarget?.untrackedName || '');
    const effectiveChildCap = parentPromotion
        ? Math.max(mergedLimits.maxChildLocs, STAGE_A_MAX_CHILD_LOCS)
        : mergedLimits.maxChildLocs;
    const prioritizedChildren = [...directChildren].sort((a, b) => {
        const aNorm = normalizeDungeonLabel(a.label);
        const bNorm = normalizeDungeonLabel(b.label);
        const aScore = (targetBuildingNorm && aNorm && aNorm.includes(targetBuildingNorm) ? 2 : 0)
            + (historyNorm && aNorm && historyNorm.includes(aNorm) ? 1 : 0);
        const bScore = (targetBuildingNorm && bNorm && bNorm.includes(targetBuildingNorm) ? 2 : 0)
            + (historyNorm && bNorm && historyNorm.includes(bNorm) ? 1 : 0);
        return bScore - aScore;
    }).slice(0, effectiveChildCap);

    const locRowsToRead = [...locMatches];
    for (const child of prioritizedChildren) {
        if (!locRowsToRead.some(row => row.id === child.id)) locRowsToRead.push(child);
    }

    const locEntriesMap = readEntriesSafe(lore, locRowsToRead.map(row => row.id));
    const loreEntries = [];
    let usedLoreChars = 0;
    const locBodyFragments = [];

    for (const row of locRowsToRead) {
        const read = locEntriesMap.get(row.id);
        const rawBody = read ? formatEntityBody(read.fields, read.entry?.content || '') : '';
        const clippedBody = boundText(rawBody, mergedLimits.maxEntryChars);
        if (!clippedBody) continue;
        locBodyFragments.push(clippedBody);
        if (usedLoreChars + clippedBody.length > mergedLimits.maxLoreChars) continue;
        loreEntries.push({
            id: row.id,
            category: 'LOC',
            label: row.label || row.path || row.id,
            path: row.path || '',
            body: clippedBody,
        });
        usedLoreChars += clippedBody.length;
    }

    // 2. Collect relevant FAC and NPC entries referenced by the site, parent, LOC bodies, or recent turns.
    const primaryCorpus = normalizeDungeonLabel([
        targetSite,
        parentSite,
        attachTo?.site,
        attachTo?.cell,
        currentLocation,
        parentPromotion?.label,
        parentPromotion?.currentSubLocation,
        parentPromotion?.leafSegment,
        ...(Array.isArray(parentPromotion?.childLocations) ? parentPromotion.childLocations : []),
        buildingTarget?.building?.name,
        buildingTarget?.untrackedName,
        ...locBodyFragments,
    ].filter(Boolean).join(' '));

    const entityCandidates = catalog
        .filter((row) => {
            if (isSkeletonRow(row) || isWorldRow(row)) return false;
            const cat = String(row.category || '').toUpperCase();
            return cat === 'FAC' || cat === 'NPC';
        })
        .map(row => ({
            row,
            score: scoreEntityRelevance(row, primaryCorpus, historyNorm, activeScopeSet),
        }))
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, mergedLimits.maxEntityEntries);

    const entityEntriesMap = readEntriesSafe(lore, entityCandidates.map(item => item.row.id));
    for (const { row } of entityCandidates) {
        const read = entityEntriesMap.get(row.id);
        const rawBody = read ? formatEntityBody(read.fields, read.entry?.content || '') : '';
        const clippedBody = boundText(rawBody, mergedLimits.maxEntryChars);
        if (!clippedBody) continue;
        if (usedLoreChars + clippedBody.length > mergedLimits.maxLoreChars) break;
        loreEntries.push({
            id: row.id,
            category: String(row.category || '').toUpperCase(),
            label: row.label || row.path || row.id,
            path: row.path || '',
            body: clippedBody,
        });
        usedLoreChars += clippedBody.length;
    }

    // 3. Extract active quests touching the site, parent, LOCs, or matched entities.
    const questSearchTerms = [
        targetSite,
        parentSite,
        attachTo?.site,
        parentPromotion?.label,
        parentPromotion?.currentSubLocation,
        parentPromotion?.leafSegment,
        buildingTarget?.building?.name,
        buildingTarget?.untrackedName,
        ...loreEntries.map(entry => entry.label),
    ].filter(Boolean);
    const activeQuests = extractHydratedActiveQuests(settings, questSearchTerms, {
        maxChars: mergedLimits.maxQuestsChars,
    });

    // 4. Parent / sibling / absorbed child map context.
    const parentSiblingMaps = buildParentAndSiblingMapContext({
        loadedSites,
        parentSite,
        attachTo,
        include,
        buildingTarget,
        maxChars: mergedLimits.maxMapContextChars,
    });

    // 5. World Progression reports + Economy Anchor.
    const worldAnchors = buildWorldContextAnchors({
        lore,
        catalog,
        scopeState,
        settings,
        limits: mergedLimits,
    });

    const dossier = {
        action,
        recentHistory: recentHistory.text,
        historyTurnCount: recentHistory.turnCount,
        historyTruncated: recentHistory.truncated,
        loreEntries,
        activeQuests,
        parentSiblingMaps,
        worldAnchors,
        formattedReferenceContext: '',
        formattedDossier: '',
    };

    dossier.formattedReferenceContext = formatHydratedMapContext(dossier, {
        includeHistory: false,
        maxTotalChars: mergedLimits.maxTotalChars,
    });
    dossier.formattedDossier = formatHydratedMapContext(dossier, {
        includeHistory: true,
        maxTotalChars: mergedLimits.maxTotalChars,
    });

    return dossier;
}
