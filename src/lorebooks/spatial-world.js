import { validLocationTier } from './location-tree.js';
import { randomUUID } from 'node:crypto';

export function emptyWorld() {
    return { worldId: randomUUID(), initialized: false, territories: {}, sites: {}, routes: [] };
}

const compass = 'N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW'.split(' ');
const knowledge = ['hidden', 'known', 'located', 'visited'];

function check(ok, message) {
    if (!ok) throw Object.assign(new TypeError(message), { status: 400, code: 'INVALID_GEOGRAPHY' });
}

function kilometers({ distance, unit = 'km' }) {
    const factor = { km: 1, m: 1 / 1000, mi: 1.609344, ft: 0.0003048 }[unit];
    check(Number.isFinite(distance) && distance * factor > 0 && Number.isFinite(distance * factor), 'Expected a positive distance in km, m, mi or ft.');
    return distance * factor;
}

export function previewPosition(world, placement) {
    if (!world.initialized && !placement) return { x: 0, y: 0 };
    const id = placement?.relativeTo;
    const anchor = Object.hasOwn(world.sites, id) ? world.sites[id]
        : Object.hasOwn(world.territories || {}, id) && world.territories[id];
    check(anchor, 'Choose a placed anchor site or territory in this world.');
    if (placement.distance === undefined && placement.bearing === undefined) return { x: anchor.x, y: anchor.y };
    const { bearing } = placement;
    const degrees = typeof bearing === 'string' ? compass.indexOf(bearing.toUpperCase()) * 22.5 : bearing;
    check(Number.isFinite(degrees) && degrees >= 0 && degrees < 360, 'Use a compass point or degrees from 0 to below 360.');
    const angle = degrees * Math.PI / 180;
    const distance = kilometers(placement);
    const x = anchor.x + distance * Math.sin(angle), y = anchor.y + distance * Math.cos(angle);
    check(Number.isFinite(x) && Number.isFinite(y), 'Position outside world range.');
    return { x, y };
}

export function relativePosition(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const degrees = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
    return { distance: Math.hypot(dx, dy), degrees, bearing: compass[Math.round(degrees / 22.5) % 16] };
}

export function nearby(world, origin, catalog) {
    const labels = new Map(catalog.map(row => [row.id, row.label]));
    return Object.entries(world.sites).filter(([, site]) => site !== origin)
        .map(([id, site]) => ({ id, label: labels.get(id), ...relativePosition(origin, site) }))
        .sort((a, b) => a.distance - b.distance).slice(0, 12);
}

export function locationRows(db, scopeId) {
    return db.prepare(`SELECT e.public_id id, e.label, p.public_id parentId,
        json_extract(e.extra_json,'$.extensions.locationTier') tier,
        json_extract(e.extra_json,'$.extensions.provisionalName') provisional,
        (SELECT h.public_id FROM map_sites m JOIN entries h ON h.id=m.host_entry_id WHERE m.entry_id=e.id) hostId,
        EXISTS(SELECT 1 FROM map_sites m WHERE m.entry_id=e.id) hasMap
        FROM entries e JOIN scope_books s ON s.lorebook_id=e.lorebook_id
        LEFT JOIN entries p ON p.id=e.parent_id WHERE s.scope_id=? AND e.category='LOC'
        AND coalesce(json_extract(e.extra_json,'$.extensions.rpgSkeleton'),0)<>1 ORDER BY e.id`).all(scopeId);
}

export function ancestry(rows, id) {
    const chain = [];
    const seen = new Set();
    while (id) {
        const row = rows.get(id);
        check(row && !seen.has(id), 'Dangling or circular location ancestry at ' + id);
        seen.add(id);
        chain.push(row);
        id = row.parentId;
    }
    return chain;
}

// Older worlds have no circles. Fit them once from the pre-edit positions so
// subsequent placements can never stretch the established boundaries.
export function territoryGeometry(world, locations) {
    if (world.territories) return world.territories;
    const rows = new Map(locations.map(row => [row.id, row]));
    const members = new Map(locations.filter(row => row.tier === 'T1').map(row => [row.id, []]));
    for (const [id, point] of Object.entries(world.sites)) {
        for (const row of ancestry(rows, id)) members.get(row.id)?.push(point);
    }
    const result = {};
    for (const [id, points] of members) {
        const midpoint = key => {
            const values = points.map(point => point[key]);
            return values.length ? (Math.min(...values) + Math.max(...values)) / 2 : 0;
        };
        const center = { x: midpoint('x'), y: midpoint('y') };
        const radius = Math.max(10, ...points.map(point => Math.ceil(relativePosition(center, point).distance)));
        result[id] = { ...center, radius, estimated: true };
    }
    return result;
}

export function validateWorld(world, locations, before = [], transfers = []) {
    const rows = new Map(locations.map(row => [row.id, row]));
    const previous = new Map(before.map(row => [row.id, row]));
    const siblings = new Map();
    const territories = territoryGeometry(world, locations);
    for (const [id, circle] of Object.entries(territories)) {
        check(rows.get(id)?.tier === 'T1' && [circle.x, circle.y, circle.radius].every(Number.isFinite)
            && circle.radius > 0, 'Invalid territory circle ' + id);
    }
    for (const row of locations) {
        const chain = ancestry(rows, row.id);
        const parent = chain[1]?.tier ?? null;
        check(validLocationTier(row.tier, parent),
            row.id + ' requires T1 territory, T2 under territory or T3 under site/locality.');
        check(!row.hostId || row.hostId === row.parentId, 'Preserve the mapped entrance under ' + row.hostId);
        const key = JSON.stringify([row.parentId, row.label.trim().normalize('NFKC').toLowerCase()]);
        check(!siblings.has(key) || !(siblings.get(key) || row.provisional), 'Use distinct provisional sibling names.');
        siblings.set(key, row.provisional);
        if (row.tier === 'T1') check(territories[row.id], 'Missing territory circle for ' + row.id);
        if (row.tier === 'T2') {
            const site = world.sites[row.id];
            check(site, 'Missing placement for ' + row.id);
            for (const ancestor of chain.slice(1)) {
                const circle = territories[ancestor.id];
                check(circle, 'Missing territory circle for ' + ancestor.id);
                const distance = relativePosition(circle, site).distance;
                check(distance <= circle.radius + 1e-9,
                    `${row.label} (${row.id}) is outside ${ancestor.label} (${distance.toFixed(3)} km from center, radius ${circle.radius} km).`);
            }
        }
        if (row.tier === 'T3' && previous.get(row.id)?.tier === 'T3') {
            const oldSite = ancestry(previous, row.id).find(item => item.tier === 'T2')?.id;
            check(chain.some(item => item.id === oldSite && item.tier === 'T2')
                || chain.some(item => item.tier === 'T3' && transfers.includes(item.id)), 'Explicit transfer required for ' + row.id);
        }
    }
    for (const id of Object.keys(world.sites)) check(rows.get(id)?.tier === 'T2', 'Invalid world site ' + id);
    for (const route of world.routes) {
        const a = world.sites[route.from], b = world.sites[route.to];
        check(a && b && route.from !== route.to, 'Route needs two different placed sites.');
        check(route.distance + 0.005 >= relativePosition(a, b).distance, 'Route shorter than direct distance: ' + route.name);
    }
}

function detail(text = '') {
    check(typeof text === 'string' && text.length <= 512, 'Use at most 512 characters of learned details.');
    return text.trim();
}

export function applyGeography(previous, changes, locations, before = [], manual = false) {
    const world = structuredClone(previous);
    const ids = new Set(locations.filter(row => row.tier === 'T2').map(row => row.id));
    const territoryIds = new Set(locations.filter(row => row.tier === 'T1').map(row => row.id));
    const { territories = [], sites = [], routes = [], transfers = [] } = changes;
    check([territories, sites, routes, transfers].every(list => Array.isArray(list) && list.length <= 2000), 'Invalid geography batch.');
    world.territories ??= territoryGeometry(world, before.length ? before : locations);
    for (const id of Object.keys(world.territories)) if (!territoryIds.has(id)) delete world.territories[id];
    for (const id of Object.keys(world.sites)) if (!ids.has(id)) delete world.sites[id];

    // Resolve both types together. A site may anchor a circle or vice versa.
    const pending = new Map();
    for (const change of [...territories, ...sites]) {
        check(typeof change?.id === 'string' && !Object.hasOwn(change, 'x') && !Object.hasOwn(change, 'y'), 'Use relative placement only.');
        check(!pending.has(change.id), 'Repeated placement for ' + change.id);
        pending.set(change.id, change);
    }
    for (const { id } of territories) check(territoryIds.has(id), 'Expected a T1 territory: ' + id);
    for (const { id } of sites) check(ids.has(id), 'Expected a T2 site: ' + id);
    const visiting = new Set();
    function place(id) {
        if (!pending.has(id)) return;
        check(!visiting.has(id), 'Circular placement at ' + id);
        visiting.add(id);
        const change = pending.get(id);
        const { placement } = change;
        const territory = territoryIds.has(id);
        const table = territory ? world.territories : world.sites;
        const old = table[id];
        const radius = territory && change.radius !== undefined
            ? kilometers({ distance: change.radius, unit: change.unit }) : old?.radius;
        check(!territory || radius, 'Supply a positive radius for ' + id);
        const resize = territory && old && (radius !== old.radius || (old.estimated && change.correct));
        if (old && (placement || resize)) {
            check(manual && change.correct === true, 'Established geography requires explicit manual correction: ' + id);
        }
        if (placement) place(placement.relativeTo);
        if (!old || placement || resize) {
            let position;
            try {
                position = old && !placement ? {} : previewPosition(world, placement);
            } catch (error) {
                error.message = id + ': ' + error.message;
                throw error;
            }
            table[id] = territory ? { ...old, ...position, radius, estimated: false }
                : { state: 'hidden', learned: '', ...old, ...position };
            world.initialized = true;
        }
        visiting.delete(id);
        pending.delete(id);
    }
    for (const id of pending.keys()) place(id);
    // Compatibility with pre-circle proposals that only supply sites.
    if (!territories.length && locations.some(row => row.tier === 'T1' && !world.territories[row.id])) {
        const estimates = territoryGeometry({ sites: world.sites }, locations);
        for (const id of territoryIds) world.territories[id] ??= estimates[id];
    }
    for (const { id, state, learned } of sites) {
        const site = world.sites[id];
        if (state !== undefined) {
            check(knowledge.includes(state) && (manual || knowledge.indexOf(state) >= knowledge.indexOf(site.state)), 'Invalid discovery change for ' + id);
            site.state = state;
        }
        if (learned !== undefined) site.learned = detail(learned);
    }
    for (const change of routes) {
        const index = world.routes.findIndex(row => row.id === change.id);
        const old = world.routes[index];
        check(!change.id || old, 'Unknown route ID.');
        if (manual && old && change.remove === true) {
            world.routes.splice(index, 1);
            continue;
        }
        const { from = old?.from, to = old?.to, name = old?.name, known = old?.known ?? false, learned = old?.learned } = change;
        check(ids.has(from) && ids.has(to) && detail(name) && typeof known === 'boolean', 'Invalid route endpoints, name or knowledge.');
        const distance = change.distance === undefined && old ? old.distance : kilometers(change);
        check(!old || manual || (from === old.from && to === old.to && name === old.name && distance === old.distance && (!old.known || known)), 'Preserve established routes.');
        const route = { id: old?.id || randomUUID(), from, to, name: name.trim(), distance, known, learned: detail(learned) };
        check(!world.routes.some(item => item !== old && item.name === route.name
            && ((item.from === from && item.to === to) || (item.to === from && item.from === to))), 'Route already recorded: ' + route.name);
        if (old) world.routes[index] = route;
        else world.routes.push(route);
    }
    validateWorld(world, locations, before, manual ? transfers : []);
    return world;
}

export function projectWorld(world, locations, gm = false) {
    const rows = new Map(locations.map(row => [row.id, row]));
    const sites = [], markers = new Set();
    for (const [id, site] of Object.entries(world.sites)) {
        if (!gm && site.state === 'hidden') continue;
        const { label, hasMap } = rows.get(id);
        const item = { id, label, state: site.state, learned: site.learned };
        if (gm || site.state !== 'known') {
            markers.add(id);
            Object.assign(item, { x: site.x, y: site.y, hasMap: Boolean(hasMap),
                territories: ancestry(rows, id).slice(1).map(row => ({ id: row.id, label: row.label })) });
        }
        sites.push(item);
    }
    const routes = world.routes.filter(route => gm || route.known).map(route =>
        markers.has(route.from) && markers.has(route.to) ? { ...route } : { learned: route.learned });
    const visible = new Set(sites.flatMap(site => site.territories?.map(row => row.id) || []));
    const privateEstimates = new Set();
    if (!gm) {
        for (const id of Object.keys(world.sites)) {
            if (!markers.has(id)) for (const row of ancestry(rows, id)) privateEstimates.add(row.id);
        }
    }
    const territories = [];
    for (const [id, circle] of Object.entries(territoryGeometry(world, locations))) {
        if (!gm && (!visible.has(id) || (circle.estimated && privateEstimates.has(id)))) continue;
        const { x, y, radius } = circle;
        territories.push({ id, label: rows.get(id).label, x, y, radius,
            ancestors: ancestry(rows, id).slice(1).map(row => row.id),
            ...(gm && circle.estimated ? { estimated: true } : {}) });
    }
    return { territories, sites, routes };
}
