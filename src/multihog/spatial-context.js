import { territoryGeometry, relativePosition, ancestry, nearby, previewPosition, projectWorld, locationRows, isWorldInitialized } from '../lorebooks/spatial-world.js';
import { findLatestDungeonLocation, isOpenCountryLocation, splitLocationSegments } from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';

function walkChainById(byId, startId) {
    const chain = [];
    const seen = new Set();
    let id = startId;
    while (id && !seen.has(id)) {
        const row = byId.get(id);
        if (!row) break;
        seen.add(id);
        chain.push(row);
        id = row.parentId;
    }
    return chain;
}

function walkChainBySegments(rows, byId, segments) {
    for (const name of [...segments].reverse()) {
        const matches = rows.filter(row => row.label === name);
        if (matches.length === 1) return walkChainById(byId, matches[0].id);
    }
    return [];
}

export function occupiedLocationChain(rows, messages, { spatialOccupancy = undefined } = {}) {
    const available = new Set(rows.map(row => row.id));
    const byId = new Map(rows.map(row => [row.id, available.has(row.parentId) ? row : { ...row, parentId: null }]));
    if (spatialOccupancy !== undefined) {
        if (!spatialOccupancy || spatialOccupancy.isUncertain || !spatialOccupancy.kind) return [];
        if (spatialOccupancy.kind === 'mapped' && spatialOccupancy.siteId && byId.has(spatialOccupancy.siteId)) {
            return walkChainById(byId, spatialOccupancy.siteId);
        }
        if (spatialOccupancy.kind === 'open_country') {
            if (spatialOccupancy.territoryId && byId.has(spatialOccupancy.territoryId)) {
                return walkChainById(byId, spatialOccupancy.territoryId);
            }
            const crumbs = Array.isArray(spatialOccupancy.breadcrumb) ? spatialOccupancy.breadcrumb
                : splitLocationSegments(spatialOccupancy.locationText || '');
            return walkChainBySegments(rows, byId, crumbs);
        }
        if (spatialOccupancy.kind === 'unmapped') {
            if (spatialOccupancy.parentSiteId && byId.has(spatialOccupancy.parentSiteId)) {
                return walkChainById(byId, spatialOccupancy.parentSiteId);
            }
            const crumbs = Array.isArray(spatialOccupancy.breadcrumb) ? spatialOccupancy.breadcrumb
                : splitLocationSegments(spatialOccupancy.locationText || '');
            return walkChainBySegments(rows, byId, crumbs);
        }
        return [];
    }
    const path = splitLocationSegments(findLatestDungeonLocation(messages));
    return walkChainBySegments(rows, byId, path);
}

export function occupiedLocationIds(database, scopeId, messages, { chatId = null, spatialOccupancy = undefined } = {}) {
    if (!database || !scopeId) return [];
    const hasLore = database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'entries\'').get()
        && database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'scope_books\'').get();
    if (!hasLore) return [];
    const resolved = spatialOccupancy !== undefined
        ? spatialOccupancy
        : (chatId ? resolveCommittedLocation(database, { chatId, scopeId }) : undefined);
    return occupiedLocationChain(locationRows(database, scopeId), messages, { spatialOccupancy: resolved }).map(row => row.id);
}

export function spatialScene(database, scopeId, world, messages, { chatId = null, spatialOccupancy = undefined } = {}) {
    if (!world) return null;
    const rows = locationRows(database, scopeId);
    const rowById = new Map(rows.map(row => [row.id, row]));
    const siteStateById = new Map(Object.entries(world.sites || {}).map(([id, site]) => [id, site?.state]));
    const payloads = messages.map(row => row.payload || row);
    const resolved = spatialOccupancy !== undefined
        ? spatialOccupancy
        : (chatId ? resolveCommittedLocation(database, { chatId, scopeId }) : undefined);
    const latestFooter = resolved !== undefined ? (resolved?.locationText || '') : findLatestDungeonLocation(payloads);
    const current = occupiedLocationChain(rows, payloads, { spatialOccupancy: resolved });
    const view = projectWorld(world, rows, false, current.map(item => item.id));
    const occupiedSiteRow = current.find(item => item.tier === 'T2') || null;
    const visible = view.sites.filter(site => site.x !== undefined);
    const origin = view.sites.find(row => occupiedSiteRow && row.id === occupiedSiteRow.id && row.x !== undefined)
        || (occupiedSiteRow && Object.hasOwn(world.sites || {}, occupiedSiteRow.id)
            ? { id: occupiedSiteRow.id, label: occupiedSiteRow.label, ...world.sites[occupiedSiteRow.id] }
            : null);
    const ordered = [...current].reverse();
    const occupiedRegions = ordered.filter(row => row.tier === 'T1');
    const openCountry = !occupiedSiteRow && ((resolved !== undefined ? Boolean(resolved?.isOpenCountry) : isOpenCountryLocation(latestFooter)) || occupiedRegions.length > 0);
    const currentHierarchy = {
        regions: occupiedRegions.map(row => row.label),
        site: ordered.find(row => row.tier === 'T2')?.label || null,
        localities: ordered.filter(row => row.tier === 'T3').map(row => row.label),
        ...(openCountry ? { openCountry: true } : {}),
    };
    const revealed = id => ['known', 'located', 'visited'].includes(siteStateById.get(id));
    const isRouteVisibleInScene = (route) => route?.known === true
        && revealed(route.from)
        && revealed(route.to)
        && rowById.has(route.from)
        && rowById.has(route.to);
    if (origin) {
        const related = nearby({ sites: Object.fromEntries(visible.map(site => [site.id, site])) }, origin, visible)
            .map(row => [row.label, row.bearing, Number(row.distance.toFixed(2))]);
        const territories = view.territories.map(circle => {
            const { bearing, distance } = relativePosition(origin, circle);
            return { label: circle.label, radiusKm: circle.radius, centerBearing: bearing, centerKm: +distance.toFixed(3),
                inside: distance <= circle.radius + 1e-9 };
        }).sort((a, b) => a.centerKm - b.centerKm).slice(0, 12);
        const connections = new Set();
        const roads = (world.routes || [])
            .filter(route => isRouteVisibleInScene(route) && (route.from === origin.id || route.to === origin.id))
            .slice(0, 8)
            .map(route => {
                const otherId = route.from === origin.id ? route.to : route.from;
                connections.add(otherId);
                const learned = String(route.learned || '').trim();
                return [route.name, rowById.get(otherId)?.label, route.distance, ...(learned ? [learned] : [])];
            });
        // A turn can cross a junction before another prompt is composed.
        const onward = (world.routes || [])
            .filter(route => isRouteVisibleInScene(route) && route.from !== origin.id && route.to !== origin.id
                && (connections.has(route.from) || connections.has(route.to)))
            .slice(0, 8)
            .map(route => [route.name, rowById.get(route.from).label, rowById.get(route.to).label,
                route.distance, ...(route.learned ? [route.learned] : [])]);
        return { distanceUnit: 'km', territories, current: currentHierarchy, nearbyKm: related,
            learned: view.sites.filter(site => site.learned).slice(0, 8).map(site => [site.label, site.learned]),
            roads, ...(onward.length ? { onward } : {}) };
    }
    const deepestTerritoryId = current.find(item => item.tier === 'T1')?.id || null;
    const territoryOrigin = deepestTerritoryId
        ? view.territories.find(circle => circle.id === deepestTerritoryId && circle.x !== undefined)
        : null;
    const occupiedTerritoryIds = new Set(occupiedRegions.map(row => row.id));
    const siteInOccupiedTerritory = (siteId, siteCoords) => {
        if (!occupiedTerritoryIds.size) return false;
        let id = siteId;
        const seen = new Set();
        while (id && !seen.has(id)) {
            if (occupiedTerritoryIds.has(id)) return true;
            seen.add(id);
            id = rowById.get(id)?.parentId || null;
        }
        return Boolean(territoryOrigin && siteCoords && relativePosition(territoryOrigin, siteCoords).distance <= territoryOrigin.radius + 1e-9);
    };
    const territorySites = visible.filter(site => siteInOccupiedTerritory(site.id, site));
    const territorySiteIds = new Set(
        Object.entries(world.sites || {})
            .filter(([id, site]) => site?.state !== 'hidden' && siteInOccupiedTerritory(id, site))
            .map(([id]) => id),
    );
    const territories = territoryOrigin ? view.territories.map(circle => {
        const { bearing, distance } = relativePosition(territoryOrigin, circle);
        return { label: circle.label, radiusKm: circle.radius, centerBearing: bearing, centerKm: +distance.toFixed(3),
            inside: occupiedTerritoryIds.has(circle.id) || distance <= territoryOrigin.radius + circle.radius + 1e-9 };
    }).sort((a, b) => a.centerKm - b.centerKm).slice(0, 12) : [];
    const sitesInTerritory = territoryOrigin
        ? territorySites.map(site => {
            const { bearing, distance } = relativePosition(territoryOrigin, site);
            return [site.label, bearing, Number(distance.toFixed(2))];
        }).sort((a, b) => a[2] - b[2]).slice(0, 12)
        : territorySites.map(site => [site.label]).slice(0, 12);
    const roads = (world.routes || [])
        .filter(route => isRouteVisibleInScene(route) && (territorySiteIds.has(route.from) || territorySiteIds.has(route.to)))
        .slice(0, 8)
        .map(route => {
            const learned = String(route.learned || '').trim();
            return [route.name, rowById.get(route.from)?.label, rowById.get(route.to)?.label, route.distance, ...(learned ? [learned] : [])];
        });
    return {
        distanceUnit: 'km',
        territories,
        current: currentHierarchy,
        ...(territoryOrigin ? {
            territoryAnchor: {
                label: territoryOrigin.label,
                radiusKm: territoryOrigin.radius,
                note: 'Approximate territory center; party position in open country is not pinned.',
            },
        } : {}),
        ...(sitesInTerritory.length ? { sitesInTerritoryKm: sitesInTerritory } : {}),
        nearbyKm: [],
        learned: view.sites.filter(site => site.learned).slice(0, 8).map(site => [site.label, site.learned]),
        roads,
    };
}

function direction(from, to) {
    const { distance, bearing } = relativePosition(from, to);
    return { bearing: distance < 1e-9 ? 'here' : bearing, km: +distance.toFixed(3) };
}

// Shared by live lore, world reconciliation and focused map proposals.
// Children use their own parent as anchor. Root regions share one reference.
export function relativeCatalog(world, rows) {
    if (!world) return {};
    const territories = territoryGeometry(world, rows);
    const points = { ...territories, ...world.sites };
    const reference = Object.keys(territories)[0] || Object.keys(world.sites)[0];
    const byId = new Map(rows.map(row => [row.id, row]));
    return Object.fromEntries(Object.entries(points).map(([id, point]) => {
        const parent = byId.get(id)?.parentId;
        const anchor = Object.hasOwn(points, parent) ? parent : reference;
        return [id, {
            ...(id === anchor ? { reference: true } : { relativeTo: anchor, ...direction(points[anchor], point) }),
            ...(territories[id] ? { radiusKm: point.radius } : {}),
            state: point.state,
        }];
    }));
}

export function resolvePartyPlacement(placement, world, party) {
    if (placement?.relativeTo !== '$party') return placement;
    const center = world.territories?.[party?.territoryId];
    if (!center || !party?.position) throw new TypeError('No party anchor here. Use an established site or territory.');
    const point = previewPosition({ sites: { $party: party.position } }, placement);
    const { distance, degrees } = relativePosition(center, point);
    return { relativeTo: party.territoryId, ...(distance ? { bearing: degrees, distance, unit: 'km' } : {}) };
}

export function neighborhood(lore, world, catalog, { id, placement, target }, party) {
    placement = resolvePartyPlacement(placement, world, party);
    const row = catalog.find(item => item.id === id);
    const siteId = row?.tier === 'T3' ? ancestry(new Map(catalog.map(item => [item.id, item])), id).find(item => item.tier === 'T2')?.id : id;
    const territories = territoryGeometry(world, catalog);
    const site = world.sites[siteId] || territories[siteId];
    const origin = placement ? previewPosition({ ...world, territories }, placement) : site;
    if (!origin || (!placement && !Object.hasOwn(world.sites, siteId) && !Object.hasOwn(territories, siteId))) throw new TypeError('Use a placed site or territory ID.');
    const neighbors = nearby(world, origin, catalog);
    const ids = new Set([id, siteId, ...neighbors.map(row => row.id)]);
    let measurement;
    if (target) {
        const destination = Object.hasOwn(world.sites, target) ? world.sites[target]
            : Object.hasOwn(territories, target) && territories[target];
        if (!destination) throw new TypeError('Use a placed site or territory as target.');
        measurement = { target, ...direction(origin, destination) };
    }
    return { originId: !placement ? siteId : null, measurement, neighbors,
        inside: Object.entries(territories)
            .filter(([, circle]) => relativePosition(origin, circle).distance <= circle.radius + 1e-9).map(([key]) => key),
        routes: world.routes.filter(row => ids.has(row.from) || ids.has(row.to)).slice(0, 24)
            .map(({ id, name, from, to, distance, known, learned }) => ({ id, name, from, to, distance, known, learned })),
        entrances: catalog.filter(row => row.hasMap && ids.has(row.id)).map(row => ({
            id: row.id, entrance: lore.getMap(row.id)?.document?.areas?.[0]?.name,
        })) };
}

export function agentGeography(lore, world, catalog, messages, party, { spatialOccupancy = undefined } = {}) {
    const rows = catalog.filter(row => row.category === 'LOC' && !row.isSkeleton);
    const chain = occupiedLocationChain(rows, messages, { spatialOccupancy });
    const id = chain.find(row => row.tier === 'T2')?.id
        || chain.find(row => row.tier === 'T1')?.id
        || Object.keys(world.sites)[0];
    const active = chain.find(row => row.hasMap);
    return { initialized: isWorldInitialized(world), positions: relativeCatalog(world, rows), occupied: chain.map(row => row.id),
        ...(party ? { party: { anchor: '$party', relativeTo: party.territoryId,
            ...direction(world.territories[party.territoryId], party.position) } } : {}),
        activeMap: active && lore.getMap(active.id)?.document?.areas?.slice(0, 30).map(area => [area.name, area.knowledge]),
        locations: rows.map(row => [row.id, row.label, row.tier, row.parentId, row.provisional, world.sites[row.id]?.state]),
        neighborhood: party ? neighborhood(lore, world, rows, { placement: { relativeTo: '$party' } }, party)
            : id && neighborhood(lore, world, rows, { id }) };
}

const string = { type: 'string' };
const learnedString = { type: 'string', maxLength: 1000, description: 'Concise player-safe directions, landmarks, and hazards (max 1000 characters).' };
const locRef = { type: 'string', description: 'Existing LOC compact ID (e.g. "LOC:12") or bare "$record:N" index (never "LOC:$record:N").' };
const distance = { distance: { type: 'number', exclusiveMinimum: 0 }, unit: { type: 'string', enum: ['km', 'm', 'mi', 'ft'] } };
const placement = { type: 'object', properties: {
    relativeTo: { type: 'string', description: 'Existing LOC compact ID (e.g. "LOC:12") or bare "$record:N" (never "LOC:$record:N") of an already-placed or earlier territory/site, or "$party" only when supplied in private geography.' },
    bearing: { type: ['string', 'number'] }, ...distance,
    routeId: { type: 'string', description: 'Existing route from the relativeTo endpoint. Use with distance or fraction.' },
    fraction: { type: 'number', minimum: 0, maximum: 1, description: 'Fraction along routeId, e.g. 0.5 for halfway.' },
    legs: { type: 'array', minItems: 1, maxItems: 16, description: 'Ordered straight displacements from relativeTo. Omit outer bearing, distance and unit.',
        items: { type: 'object', properties: { bearing: { type: ['string', 'number'] }, ...distance }, required: ['bearing', 'distance'], additionalProperties: false } },
},
required: ['relativeTo'], additionalProperties: false };

export function spatialTools(tools, importing) {
    const props = tools.find(tool => tool.function.name === 'commit').function.parameters.properties;
    props.record.items.properties.tier = { type: 'string', enum: ['T1', 'T2', 'T3'] };
    props.record.items.properties.provisional = { type: 'boolean' };
    if (props.rename) props.rename.items.properties.provisional = { type: 'boolean' };
    props.territories = { type: 'array',
        description: 'Top-level array (not inside record) placing or updating T1 territories. Omit placement only for the very first item in an uninitialized world.',
        items: { type: 'object', required: ['id'], additionalProperties: false,
            properties: { id: locRef, placement, radius: distance.distance, unit: distance.unit,
                state: { type: 'string', enum: ['hidden', 'known', 'located', 'visited'] } } } };
    props.sites = { type: 'array',
        description: 'Top-level array (not inside record) placing or updating T2 sites.',
        items: { type: 'object', required: ['id'], additionalProperties: false,
            properties: { id: locRef, placement, state: { type: 'string', enum: ['hidden', 'known', 'located', 'visited'] }, learned: learnedString } } };
    if (!importing) props.routes = { type: 'array',
        description: 'Top-level array (not inside record) of routes between two T2 sites.',
        items: { type: 'object', additionalProperties: false,
            properties: { id: string, from: locRef, to: locRef, name: string, ...distance, known: { type: 'boolean' }, learned: learnedString,
                bends: { ...placement.properties.legs, description: 'Optional established bends on a new road. Each displacement starts at from or the previous bend. The final segment to the endpoint is automatic. Total route distance must cover all segments.' } } } };
    tools.push({ type: 'function', function: { name: 'neighborhood', description: 'Inspect by id or preview a relative placement before committing. Add target to measure the direct bearing and distance from there to any placed site or region center.',
        parameters: { type: 'object', properties: { id: string, placement, target: string }, additionalProperties: false } } });
}

export function geographyReferences(args, resolve) {
    const placements = rows => (rows || []).map(row => ({ ...row, id: resolve(row.id),
        ...(row.placement ? { placement: { ...row.placement, relativeTo: resolve(row.placement.relativeTo) } } : {}) }));
    return { territories: placements(args.territories), sites: placements(args.sites),
        routes: (args.routes || []).map(row => ({ ...row, from: resolve(row.from), to: resolve(row.to) })) };
}
