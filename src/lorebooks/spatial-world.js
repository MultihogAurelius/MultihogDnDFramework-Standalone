import { validLocationTier } from './location-tree.js';
import { randomUUID } from 'node:crypto';

export function emptyWorld() {
    return { worldId: randomUUID(), initialized: false, sites: {}, routes: [] };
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
    const anchor = world.sites[placement?.relativeTo];
    check(anchor && Object.hasOwn(world.sites, placement.relativeTo), 'Choose a placed anchor site in this world.');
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

export function validateWorld(world, locations, before = [], transfers = []) {
    const rows = new Map(locations.map(row => [row.id, row]));
    const previous = new Map(before.map(row => [row.id, row]));
    const siblings = new Map();
    for (const row of locations) {
        const chain = ancestry(rows, row.id);
        const parent = chain[1]?.tier ?? null;
        check(validLocationTier(row.tier, parent),
            row.id + ' requires T1 territory, T2 under territory or T3 under site/locality.');
        check(!row.hostId || row.hostId === row.parentId, 'Preserve the mapped entrance under ' + row.hostId);
        const key = JSON.stringify([row.parentId, row.label.trim().normalize('NFKC').toLowerCase()]);
        check(!siblings.has(key) || !(siblings.get(key) || row.provisional), 'Use distinct provisional sibling names.');
        siblings.set(key, row.provisional);
        if (row.tier === 'T2') check(world.sites[row.id], 'Missing placement for ' + row.id);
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
    const { sites = [], routes = [], transfers = [] } = changes;
    check([sites, routes, transfers].every(list => Array.isArray(list) && list.length <= 2000), 'Invalid geography batch.');
    for (const id of Object.keys(world.sites)) if (!ids.has(id)) delete world.sites[id];
    for (const change of sites) {
        const { id, placement, state, learned } = change;
        check(typeof id === 'string' && !Object.hasOwn(change, 'x') && !Object.hasOwn(change, 'y'), 'Use relative placement only.');
        check(ids.has(id), 'Expected a T2 site: ' + id);
        let site = world.sites[id];
        if (!site || placement) {
            check(!site || (manual && change.correct === true && placement.relativeTo !== id), 'Established site requires explicit manual correction: ' + id);
            try {
                site = world.sites[id] = { state: 'hidden', learned: '', ...site, ...previewPosition(world, placement) };
            } catch (error) {
                if (error?.code === 'INVALID_GEOGRAPHY' && !error.message.startsWith(id + ':')) {
                    error.message = id + ': ' + error.message;
                }
                throw error;
            }
            world.initialized = true;
        }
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
    return { sites, routes };
}
