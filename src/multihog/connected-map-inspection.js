import {
    coerceAssetState,
    findLatestDungeonLocation,
    formatDungeonMapForNarrator,
    inspectMappedRoomFooter,
    isOpenCountryLocation,
    normalizeDungeonLabel,
    pickActiveSiteForLocation,
    splitLocationSegments,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { INSPECT_CONNECTED_MAP_DESCRIPTION } from '../../public/scripts/multihog/spatial-prompts.js';

export const INSPECT_CONNECTED_MAP_TOOL_NAME = 'inspect_connected_map';
export const MAX_MAP_INSPECTIONS_PER_RUN = 3;
export const MAX_INSPECTION_CALLS_PER_RUN = 6;

const HEADER = '[CONNECTED_MAP — INTERNAL GM CANON (READ-ONLY)]';
const FOOTER = '[/CONNECTED_MAP]';
const BLOCKED_GATEWAY_STATES = new Set(['LOCKED', 'BLOCKED', 'DESTROYED', 'REMOVED', 'LEFT']);
const GATEWAY_ASSET_KINDS = new Set(['SUBDUNGEON', 'SUBINTERIOR']);

export const INSPECT_CONNECTED_MAP_TOOL = {
    type: 'function',
    function: {
        name: INSPECT_CONNECTED_MAP_TOOL_NAME,
        description: INSPECT_CONNECTED_MAP_DESCRIPTION,
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                site: {
                    type: 'string',
                    description: 'Exact site path, child or gateway name, or scoped entry ID (e.g. LOC:12) from the active map or a previously inspected connected map.',
                },
                direction: {
                    type: 'string',
                    enum: ['child', 'parent'],
                    description: 'Optional link direction when traversing from the active or already-inspected maps.',
                },
            },
        },
    },
};

function leafLabel(siteRoot) {
    const parts = splitLocationSegments(siteRoot);
    return parts.at(-1) || String(siteRoot || '').trim();
}

function findGatewayAsset(hostDocument, hostAreaId, childSite, childCountAtArea) {
    const candidates = (hostDocument?.assets || []).filter(asset =>
        GATEWAY_ASSET_KINDS.has(String(asset?.kind || '').toUpperCase())
        && asset.location === hostAreaId);
    if (!candidates.length) return null;
    const childRootNorm = normalizeDungeonLabel(childSite?.siteRoot);
    const childLeafNorm = normalizeDungeonLabel(leafLabel(childSite?.siteRoot));
    const exact = candidates.filter(asset => {
        const nameNorm = normalizeDungeonLabel(asset.name);
        return (childRootNorm && nameNorm === childRootNorm) || (childLeafNorm && nameNorm === childLeafNorm);
    });
    if (exact.length === 1) return exact[0];
    if (candidates.length === 1 && childCountAtArea === 1) return candidates[0];
    return null;
}

function collectEdges(source, scopedSites, byId) {
    const edges = [];
    if (!source?.entryId || !source.document) return edges;

    if (source.hostEntryId) {
        const parent = byId.get(source.hostEntryId);
        const gatewayArea = parent?.document?.areas?.find(area => area.id === source.hostAreaId) || null;
        const entranceArea = source.document.areas?.find(area => area.id === source.document.entranceAreaId) || null;
        const childCountAtArea = parent
            ? scopedSites.filter(site => site.hostEntryId === parent.entryId && site.hostAreaId === source.hostAreaId).length
            : 0;
        const gatewayAsset = parent && gatewayArea
            ? findGatewayAsset(parent.document, gatewayArea.id, source, childCountAtArea)
            : null;
        const assetState = gatewayAsset ? coerceAssetState(gatewayAsset.state) : '';
        const blockedState = BLOCKED_GATEWAY_STATES.has(assetState) ? assetState : '';
        let staleReason = '';
        if (!parent?.document) staleReason = `parent map "${source.hostEntryId}" is missing from this scope`;
        else if (!gatewayArea) staleReason = `host gateway area "${source.hostAreaId || ''}" is missing on "${parent.siteRoot}"`;
        else if (!entranceArea) staleReason = `entrance area "${source.document.entranceAreaId || ''}" is missing on "${source.siteRoot}"`;

        edges.push({
            direction: 'parent',
            source,
            sourceArea: entranceArea,
            target: parent || { entryId: source.hostEntryId, siteRoot: source.hostEntryId },
            targetArea: gatewayArea,
            gatewayAsset,
            blockedState,
            staleReason,
        });
    }

    const children = scopedSites.filter(site => site.hostEntryId === source.entryId);
    for (const child of children) {
        const childCountAtArea = children.filter(site => site.hostAreaId === child.hostAreaId).length;
        const gatewayArea = source.document.areas?.find(area => area.id === child.hostAreaId) || null;
        const entranceArea = child.document?.areas?.find(area => area.id === child.document.entranceAreaId) || null;
        const gatewayAsset = gatewayArea
            ? findGatewayAsset(source.document, gatewayArea.id, child, childCountAtArea)
            : null;
        const assetState = gatewayAsset ? coerceAssetState(gatewayAsset.state) : '';
        const blockedState = BLOCKED_GATEWAY_STATES.has(assetState) ? assetState : '';
        let staleReason = '';
        if (!child.document) staleReason = `child map "${child.siteRoot}" has no document`;
        else if (!gatewayArea) staleReason = `gateway area "${child.hostAreaId || ''}" is missing on "${source.siteRoot}"`;
        else if (!entranceArea) staleReason = `entrance area "${child.document.entranceAreaId || ''}" is missing on "${child.siteRoot}"`;

        edges.push({
            direction: 'child',
            source,
            sourceArea: gatewayArea,
            target: child,
            targetArea: entranceArea,
            gatewayAsset,
            blockedState,
            staleReason,
        });
    }

    return edges;
}

function uniqueByTarget(edges) {
    const seen = new Set();
    return edges.filter(edge => {
        const key = `${edge.direction}:${edge.source.entryId}:${edge.target.entryId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function matchSiteRecord(site, rawQuery) {
    const query = String(rawQuery || '').trim();
    if (!query || !site) return 0;
    if (site.entryId && site.entryId.toLowerCase() === query.toLowerCase()) return 4;
    const norm = normalizeDungeonLabel(query);
    if (!norm) return 0;
    if (normalizeDungeonLabel(site.siteRoot) === norm) return 3;
    if (normalizeDungeonLabel(leafLabel(site.siteRoot)) === norm) return 2;
    return 0;
}

function edgeMatchScore(edge, rawQuery) {
    const targetScore = matchSiteRecord(edge.target, rawQuery);
    if (targetScore) return targetScore;
    const norm = normalizeDungeonLabel(rawQuery);
    if (!norm) return 0;
    if (edge.gatewayAsset && normalizeDungeonLabel(edge.gatewayAsset.name) === norm) return 2;
    const area = edge.direction === 'child' ? edge.sourceArea : edge.targetArea;
    if (area && normalizeDungeonLabel(area.name) === norm) return 1;
    return 0;
}

function formatEdgeSummary(edges) {
    const valid = edges.filter(edge => edge.target?.siteRoot && edge.target?.entryId);
    if (!valid.length) return 'none';
    return valid.map(edge => `${edge.target.siteRoot} [${edge.target.entryId}] (${edge.direction}${edge.staleReason ? ', stale' : edge.blockedState ? `, ${edge.blockedState}` : ''})`).join('; ');
}

function extractInspectedTargetId(result) {
    if (typeof result !== 'string' || !result.startsWith(HEADER)) return '';
    const match = /^Link:\s*.*?\[([^\]/]+)\/[^\]]+\]\s*$/m.exec(result);
    return match ? match[1].trim() : '';
}

export function createConnectedMapInspector(promptSnapshot) {
    const rawMaps = Object.values(promptSnapshot?.lore?.maps || {});
    const byId = new Map();
    for (const site of rawMaps) {
        if (!site?.entryId || !site?.document) continue;
        if (!byId.has(site.entryId)) byId.set(site.entryId, site);
    }
    const scopedSites = [...byId.values()];
    const chatPayloads = (promptSnapshot?.chat?.messages || []).map(row => row?.payload || row);
    const currentLocation = findLatestDungeonLocation(chatPayloads);
    const activeFooter = currentLocation && !isOpenCountryLocation(currentLocation)
        ? inspectMappedRoomFooter(promptSnapshot?.lore?.maps || {}, `(Location: ${currentLocation})`)
        : null;
    const candidateActive = currentLocation && !isOpenCountryLocation(currentLocation) && activeFooter?.decision !== 'ambiguous-site'
        ? pickActiveSiteForLocation(scopedSites, currentLocation)
        : null;
    const duplicateActiveRoot = candidateActive
        ? scopedSites.filter(site => normalizeDungeonLabel(site.siteRoot) === normalizeDungeonLabel(candidateActive.siteRoot)).length !== 1
        : false;
    const activeSite = candidateActive && !duplicateActiveRoot ? candidateActive : null;

    const inspectedSiteIds = new Set(activeSite ? [activeSite.entryId] : []);
    let distinctInspections = 0;
    let totalCalls = 0;

    const activeEdges = activeSite ? collectEdges(activeSite, scopedSites, byId) : [];
    const available = Boolean(activeSite && activeEdges.some(edge => !edge.staleReason));

    function frontierEdges() {
        const all = [];
        for (const id of inspectedSiteIds) {
            const site = byId.get(id);
            if (site) all.push(...collectEdges(site, scopedSites, byId));
        }
        return uniqueByTarget(all);
    }

    function replayStored(call, result) {
        if (call?.name !== INSPECT_CONNECTED_MAP_TOOL_NAME) return;
        totalCalls++;
        const targetId = extractInspectedTargetId(result);
        if (targetId && byId.has(targetId) && !inspectedSiteIds.has(targetId)) {
            inspectedSiteIds.add(targetId);
            distinctInspections++;
        }
    }

    function inspect(rawArgs = {}) {
        if (totalCalls >= MAX_INSPECTION_CALLS_PER_RUN) {
            return `Inspection unavailable (limit_reached): Reached the limit of ${MAX_INSPECTION_CALLS_PER_RUN} connected-map inspection calls for this turn. Continue using the maps already provided.`;
        }
        totalCalls++;
        if (!activeSite) {
            return 'Inspection unavailable (no_active_map): No unambiguous mapped site is currently occupied. Do not invent a destination.';
        }

        const siteQuery = String(rawArgs?.site || '').trim();
        const direction = rawArgs?.direction === 'child' || rawArgs?.direction === 'parent'
            ? rawArgs.direction
            : '';
        const allFrontier = frontierEdges();
        const unvisitedFrontier = allFrontier.filter(edge => !inspectedSiteIds.has(edge.target.entryId));

        if (!siteQuery && !direction) {
            return `Inspection unavailable (missing_target): Provide a connected site name, entry ID, or direction ("parent" or "child"). Available connections: ${formatEdgeSummary(unvisitedFrontier)}.`;
        }

        if (siteQuery) {
            const already = [...inspectedSiteIds]
                .map(id => byId.get(id))
                .filter(Boolean)
                .map(site => ({ site, score: matchSiteRecord(site, siteQuery) }))
                .filter(item => item.score > 0)
                .sort((a, b) => b.score - a.score);
            if (already.length && already[0].score > (already[1]?.score || 0)) {
                const matched = already[0].site;
                return `Already inspected ${matched.siteRoot} [${matched.entryId}] in this turn. Use the map already provided above without calling inspect_connected_map again.`;
            }
        }

        const directional = direction
            ? unvisitedFrontier.filter(edge => edge.direction === direction)
            : unvisitedFrontier;

        let matchedEdges = [];
        if (siteQuery) {
            const scored = directional
                .map(edge => ({ edge, score: edgeMatchScore(edge, siteQuery) }))
                .filter(item => item.score > 0)
                .sort((a, b) => b.score - a.score);
            if (scored.length) {
                const topScore = scored[0].score;
                matchedEdges = scored.filter(item => item.score === topScore).map(item => item.edge);
            }
        } else {
            matchedEdges = directional;
        }

        if (matchedEdges.length > 1) {
            return `Inspection unavailable (ambiguous_target): Multiple connected maps match "${siteQuery || direction}": ${formatEdgeSummary(matchedEdges)}. Specify an exact site path or entry ID.`;
        }

        const edge = matchedEdges[0];
        if (!edge) {
            if (siteQuery) {
                const disconnected = scopedSites.filter(site => !inspectedSiteIds.has(site.entryId) && matchSiteRecord(site, siteQuery) > 0);
                if (disconnected.length) {
                    return `Inspection unavailable (not_connected): "${siteQuery}" (${disconnected[0].siteRoot} [${disconnected[0].entryId}]) is not directly connected to the current or inspected maps. Do not invent a link.`;
                }
            }
            return `Inspection unavailable (missing_target): No connected map matches "${siteQuery || direction}". Available connections: ${formatEdgeSummary(unvisitedFrontier)}. Do not invent a destination.`;
        }

        if (edge.staleReason) {
            return `Inspection unavailable (stale_link): Cannot inspect "${edge.target.siteRoot}" because ${edge.staleReason}. Do not invent a destination.`;
        }

        if (edge.blockedState) {
            return `Inspection unavailable (inaccessible_link): Gateway to "${edge.target.siteRoot}" is ${edge.blockedState}. Do not invent passage or a destination.`;
        }

        if (distinctInspections >= MAX_MAP_INSPECTIONS_PER_RUN) {
            return `Inspection unavailable (limit_reached): Maximum of ${MAX_MAP_INSPECTIONS_PER_RUN} connected-map inspections reached for this turn. Continue using the maps already provided.`;
        }

        inspectedSiteIds.add(edge.target.entryId);
        distinctInspections++;

        return [
            HEADER,
            `Link: ${edge.source.siteRoot} (${edge.sourceArea.name}) -> ${edge.target.siteRoot} (${edge.targetArea.name}) [${edge.target.entryId}/${edge.targetArea.id}]`,
            'Inspection only: this does not move the party, mark areas visited, reveal secrets, create maps, or advance time. Reveal only what the party can perceive or discover in play.',
            '',
            formatDungeonMapForNarrator(edge.target.document, edge.target.siteRoot),
            FOOTER,
        ].join('\n');
    }

    return { available, inspect, replayStored };
}
