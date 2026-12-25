import { territoryGeometry, relativePosition, ancestry, nearby, previewPosition, projectWorld, locationRows } from '../lorebooks/spatial-world.js';
import { findLatestDungeonLocation, splitLocationSegments } from '../../public/scripts/extensions/multihog/dungeon-reality.js';

export function occupiedLocationChain(rows, messages) {
    const path = splitLocationSegments(findLatestDungeonLocation(messages));
    const available = new Set(rows.map(row => row.id));
    const byId = new Map(rows.map(row => [row.id, available.has(row.parentId) ? row : { ...row, parentId: null }]));
    for (const name of [...path].reverse()) {
        const matches = rows.filter(row => row.label === name);
        if (matches.length === 1) {
            const chain = [];
            const seen = new Set();
            let id = matches[0].id;
            while (id && !seen.has(id)) {
                const row = byId.get(id);
                if (!row) break;
                seen.add(id);
                chain.push(row);
                id = row.parentId;
            }
            return chain;
        }
    }
    return [];
}

export function occupiedLocationIds(database, scopeId, messages) {
    if (!database || !scopeId) return [];
    const hasLore = database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'entries\'').get()
        && database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'scope_books\'').get();
    if (!hasLore) return [];
    return occupiedLocationChain(locationRows(database, scopeId), messages).map(row => row.id);
}

export function spatialScene(database, scopeId, world, messages) {
    if (!world) return null;
    const rows = locationRows(database, scopeId);
    const view = projectWorld(world, rows);
    const current = occupiedLocationChain(rows, messages.map(row => row.payload || row));
    const origin = view.sites.find(row => current.some(item => item.id === row.id) && row.x !== undefined);
    const visible = view.sites.filter(site => site.x !== undefined);
    const related = origin ? nearby({ sites: Object.fromEntries(visible.map(site => [site.id, site])) }, origin, visible)
        .map(row => [row.label, row.bearing, Number(row.distance.toFixed(2))]) : [];
    const territories = origin ? view.territories.map(circle => {
        const { bearing, distance } = relativePosition(origin, circle);
        return { label: circle.label, radiusKm: circle.radius, centerBearing: bearing, centerKm: +distance.toFixed(3),
            inside: distance <= circle.radius + 1e-9 };
    }).sort((a, b) => a.centerKm - b.centerKm).slice(0, 12) : [];
    const ordered = [...current].reverse();
    const currentHierarchy = {
        regions: ordered.filter(row => row.tier === 'T1').map(row => row.label),
        site: ordered.find(row => row.tier === 'T2')?.label || null,
        localities: ordered.filter(row => row.tier === 'T3').map(row => row.label),
    };
    return { territories, current: currentHierarchy, nearbyKm: related,
        learned: view.sites.filter(site => site.learned).slice(0, 8).map(site => [site.label, site.learned]),
        roads: view.routes.filter(route => origin && [route.from, route.to].includes(origin.id)).slice(0, 8)
            .map(route => [route.name, visible.find(site => site.id === (route.from === origin.id ? route.to : route.from))?.label, route.distance]) };
}

export function neighborhood(lore, world, catalog, { id, placement }) {
    const row = catalog.find(item => item.id === id);
    const siteId = row?.tier === 'T3' ? ancestry(new Map(catalog.map(item => [item.id, item])), id).find(item => item.tier === 'T2')?.id : id;
    const territories = territoryGeometry(world, catalog);
    const site = world.sites[siteId] || territories[siteId];
    const origin = placement ? previewPosition({ ...world, territories }, placement) : site;
    if (!origin || (!placement && !Object.hasOwn(world.sites, siteId) && !Object.hasOwn(territories, siteId))) throw new TypeError('Use a placed site or territory ID.');
    const neighbors = nearby(world, origin, catalog);
    const ids = new Set([id, siteId, ...neighbors.map(row => row.id)]);
    return { origin, neighbors,
        inside: Object.entries(territories)
            .filter(([, circle]) => relativePosition(origin, circle).distance <= circle.radius + 1e-9).map(([key]) => key),
        routes: world.routes.filter(row => ids.has(row.from) || ids.has(row.to)).slice(0, 24),
        entrances: catalog.filter(row => row.hasMap && ids.has(row.id)).map(row => ({
            id: row.id, entrance: lore.getMap(row.id)?.document?.areas?.[0]?.name,
        })) };
}

export function agentGeography(lore, world, catalog, messages) {
    const rows = catalog.filter(row => row.category === 'LOC' && !row.isSkeleton);
    const chain = occupiedLocationChain(rows, messages);
    const id = chain.find(row => row.tier === 'T2')?.id || Object.keys(world.sites)[0];
    const active = chain.find(row => row.hasMap);
    return { initialized: world.initialized, territoriesKm: territoryGeometry(world, rows), occupied: chain.map(row => row.id),
        activeMap: active && lore.getMap(active.id)?.document?.areas?.slice(0, 30).map(area => [area.name, area.knowledge]),
        locations: rows.map(row => [row.id, row.label, row.tier, row.parentId, row.provisional, world.sites[row.id]?.state]),
        neighborhood: id && neighborhood(lore, world, rows, { id }) };
}

const string = { type: 'string' };
const distance = { distance: { type: 'number', exclusiveMinimum: 0 }, unit: { type: 'string', enum: ['km', 'm', 'mi', 'ft'] } };
const placement = { type: 'object', properties: { relativeTo: string, bearing: { type: ['string', 'number'] }, ...distance },
    required: ['relativeTo'], additionalProperties: false };

export function spatialTools(tools, importing) {
    const props = tools.find(tool => tool.function.name === 'commit').function.parameters.properties;
    props.record.items.properties.tier = { type: 'string', enum: ['T1', 'T2', 'T3'] };
    props.record.items.properties.provisional = { type: 'boolean' };
    if (props.rename) props.rename.items.properties.provisional = { type: 'boolean' };
    props.territories = { type: 'array', items: { type: 'object', required: ['id', 'radius'], additionalProperties: false,
        properties: { id: string, placement, radius: distance.distance, unit: distance.unit,
            state: { type: 'string', enum: ['hidden', 'known', 'located', 'visited'] } } } };
    props.sites = { type: 'array', items: { type: 'object', required: ['id'], additionalProperties: false,
        properties: { id: string, placement, state: { type: 'string', enum: ['hidden', 'known', 'located', 'visited'] }, learned: string } } };
    if (!importing) props.routes = { type: 'array', items: { type: 'object', additionalProperties: false,
        properties: { id: string, from: string, to: string, name: string, ...distance, known: { type: 'boolean' }, learned: string } } };
    tools.push({ type: 'function', function: { name: 'neighborhood', description: 'Inspect a site or territory by id or preview a placement before committing.',
        parameters: { type: 'object', properties: { id: string, placement }, additionalProperties: false } } });
}

export function geographyReferences(args, resolve) {
    const placements = rows => (rows || []).map(row => ({ ...row, id: resolve(row.id),
        ...(row.placement ? { placement: { ...row.placement, relativeTo: resolve(row.placement.relativeTo) } } : {}) }));
    return { territories: placements(args.territories), sites: placements(args.sites),
        routes: (args.routes || []).map(row => ({ ...row, from: resolve(row.from), to: resolve(row.to) })) };
}
