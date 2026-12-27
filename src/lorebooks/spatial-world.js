import { validLocationTier } from './location-tree.js';
import { randomUUID } from 'node:crypto';
import { roadGeometry } from '../../public/scripts/multihog/road-geometry.js';
import { bearingToRadians } from '../../public/scripts/multihog/site-placement.js';

export { placeSitesInTerritory } from '../../public/scripts/multihog/site-placement.js';

export function emptyWorld() {
    return { worldId: randomUUID(), initialized: false, territories: {}, sites: {}, routes: [] };
}

export function isWorldInitialized(world) {
    return Boolean(world?.initialized && (
        Object.keys(world.sites || {}).length > 0
        || Object.keys(world.territories || {}).length > 0
    ));
}

/** Return true when the scope's campaign-config enables World Maps (omitted flags stay off for existing campaigns). */
export function isWorldMapsEnabledForScope(database, scopeId) {
    if (!database || !scopeId) return true;
    const hasComponents = database.prepare(
        'SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=\'multihog_components\'').get();
    if (!hasComponents) return true;
    const row = database.prepare(`SELECT payload FROM multihog_components
        WHERE scope_type = 'campaign' AND component_name = 'campaign-config'
        AND (scope_id = ? OR json_extract(payload, '$.lorebookScopeId') = ?) LIMIT 1`).get(scopeId, scopeId);
    if (!row) return true;
    try {
        return JSON.parse(row.payload)?.syspromptModules?.world_maps === true;
    } catch {
        return false;
    }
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
    if (!isWorldInitialized(world) && !placement) return { x: 0, y: 0 };
    const id = placement?.relativeTo;
    const anchor = Object.hasOwn(world.sites, id) ? world.sites[id]
        : Object.hasOwn(world.territories || {}, id) && world.territories[id];
    check(anchor, 'Choose a placed anchor site or territory in this world.');
    check(!Object.hasOwn(placement, 'x') && !Object.hasOwn(placement, 'y'), 'Supply a relative placement.');
    if (placement.routeId !== undefined || placement.fraction !== undefined) {
        const route = world.routes?.find(r => r.id === placement.routeId);
        check(route && (route.from === id || route.to === id) && placement.legs === undefined && placement.bearing === undefined,
            'Use an existing routeId and one of its endpoints as relativeTo, without legs or bearing.');
        const other = world.sites[route.from === id ? route.to : route.from];
        check(other && (placement.fraction === undefined || (placement.distance === undefined && placement.unit === undefined)),
            'Use either fraction or a distance along the route.');
        const fraction = placement.fraction === undefined ? kilometers(placement) / route.distance : placement.fraction;
        check(Number.isFinite(fraction) && fraction >= 0 && fraction <= 1, 'Position must lie along the route.');
        const forward = route.from === id;
        return roadGeometry(forward ? anchor : other, forward ? other : anchor,
            routeWaypoints(world, route)).pointAt(forward ? fraction : 1 - fraction);
    }
    if (placement.legs !== undefined) {
        check(Array.isArray(placement.legs) && placement.legs.length > 0 && placement.legs.length <= 16
            && placement.distance === undefined && placement.bearing === undefined && placement.unit === undefined,
        'Use 1–16 relative legs without an additional bearing or distance.');
        return placement.legs.reduce((point, leg) => offsetPoint(point, leg), anchor);
    }
    if (placement.distance === undefined && placement.bearing === undefined) return { x: anchor.x, y: anchor.y };
    return offsetPoint(anchor, placement);
}

export function routeWaypoints(world, route) {
    let point = world.sites[route.from];
    return (route.bends || []).map(bend => {
        point = offsetPoint(point, bend);
        return point;
    });
}

export function interpolatePosition(a, b, fraction) {
    return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
}

function offsetPoint(anchor, placement) {
    check(placement && typeof placement === 'object', 'Each leg needs a bearing and distance.');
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
        check(!/^\[open\]$/i.test(String(row.label || '').trim()), '"[OPEN]" is an occupancy marker, not a location record.');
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
        const bends = routeWaypoints(world, route);
        const path = roadGeometry(a, b, bends);
        check(route.distance + 0.005 >= path.length, 'Route shorter than mapped distance: ' + route.name);
        if (bends.length) {
            const endAreas = new Set(ancestry(rows, route.to).map(row => row.id));
            for (const area of ancestry(rows, route.from).slice(1)) {
                if (!endAreas.has(area.id)) continue;
                const circle = territories[area.id];
                check(bends.every(point => relativePosition(circle, point).distance <= circle.radius + 1e-9),
                    'Road bend outside ' + area.label);
            }
        }
    }
}

function detail(text = '') {
    check(typeof text === 'string' && text.length <= 1000, 'Use at most 1000 characters of learned details.');
    return text.trim();
}

export function applyGeography(previous, changes, locations, before = [], manual = false) {
    const world = structuredClone(previous);
    const ids = new Set(locations.filter(row => row.tier === 'T2').map(row => row.id));
    const territoryIds = new Set(locations.filter(row => row.tier === 'T1').map(row => row.id));
    const locById = new Map(locations.map(row => [row.id, row]));
    const { territories = [], sites = [], routes = [], transfers = [] } = changes;
    check([territories, sites, routes, transfers].every(list => Array.isArray(list) && list.length <= 2000), 'Invalid geography batch.');
    world.territories ??= territoryGeometry(world, before.length ? before : locations);
    for (const id of Object.keys(world.territories)) if (!territoryIds.has(id)) delete world.territories[id];
    for (const id of Object.keys(world.sites)) if (!ids.has(id)) delete world.sites[id];
    world.routes = (world.routes || []).filter(route => ids.has(route.from) && ids.has(route.to));
    if (!Object.keys(world.territories).length && !Object.keys(world.sites).length) {
        world.initialized = false;
    }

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
    for (const { id, state } of territories) {
        if (state === undefined || state === '') continue;
        const circle = world.territories[id];
        if (!circle) continue;
        check(knowledge.includes(state) && (manual || !circle.state || knowledge.indexOf(state) >= knowledge.indexOf(circle.state)), 'Invalid discovery change for ' + id);
        circle.state = state;
    }
    for (const { id, state, learned } of sites) {
        const site = world.sites[id];
        if (state !== undefined) {
            check(knowledge.includes(state) && (manual || knowledge.indexOf(state) >= knowledge.indexOf(site.state)), 'Invalid discovery change for ' + id);
            site.state = state;
        }
        if (learned !== undefined) site.learned = detail(learned);
    }
    for (const [routeIndex, change] of routes.entries()) {
        const index = world.routes.findIndex(row => row.id === change.id);
        const old = world.routes[index];
        check(!change.id || old, 'Unknown route ID.');
        if (manual && old && change.remove === true) {
            world.routes.splice(index, 1);
            continue;
        }
        const { from = old?.from, to = old?.to, name = old?.name, known = old?.known ?? false, learned = old?.learned } = change;
        const fromAreaId = Object.hasOwn(change, 'fromAreaId')
            ? (change.fromAreaId == null ? '' : String(change.fromAreaId).trim())
            : String(old?.fromAreaId || '').trim();
        const toAreaId = Object.hasOwn(change, 'toAreaId')
            ? (change.toAreaId == null ? '' : String(change.toAreaId).trim())
            : String(old?.toAreaId || '').trim();
        check(fromAreaId.length <= 128 && toAreaId.length <= 128, `routes[${routeIndex}] entrance area ID must be at most 128 characters.`);
        const checkRouteEndpoint = (value, field) => {
            if (ids.has(value)) return;
            if (typeof value !== 'string' || !value.trim()) {
                check(false, `routes[${routeIndex}].${field} is required and must be a T2 site ID (never a T1 territory or T3 locality).`);
            }
            const loc = locById.get(value);
            if (loc) {
                check(false, `routes[${routeIndex}].${field} (${value}, "${loc.label}") is a ${loc.tier || 'non-T2'} location, not a T2 site. Routes connect two T2 sites only; anchor the route to its parent T2 site or omit it.`);
            }
            check(false, `routes[${routeIndex}].${field} (${JSON.stringify(value)}) is not a known T2 site ID. Use an existing T2 LOC ID from the catalog or "$record:N" for a T2 LOC created in record[].`);
        };
        checkRouteEndpoint(from, 'from');
        checkRouteEndpoint(to, 'to');
        check(from !== to, `routes[${routeIndex}] needs two different T2 sites (from and to are both ${from}).`);
        check(typeof name === 'string' && Boolean(detail(name)), `routes[${routeIndex}].name must be a nonempty route name string (max 1000 characters).`);
        check(typeof known === 'boolean', `routes[${routeIndex}].known must be a boolean.`);
        const distance = change.distance === undefined && old ? old.distance : kilometers(change);
        const oldFromArea = String(old?.fromAreaId || '').trim();
        const oldToArea = String(old?.toAreaId || '').trim();
        check(!old || manual || (
            from === old.from && to === old.to && name === old.name && distance === old.distance && (!old.known || known)
            && (!oldFromArea || fromAreaId === oldFromArea)
            && (!oldToArea || toAreaId === oldToArea)
        ), 'Preserve established routes.');
        const bends = change.bends === undefined ? old?.bends : change.bends;
        if (bends !== undefined) {
            check(Array.isArray(bends) && bends.length <= 16, 'Use up to 16 road bends.');
            check(bends.every(bend => bend && typeof bend === 'object' && Object.keys(bend).every(key => ['bearing', 'distance', 'unit'].includes(key))),
                'Each bend needs a bearing and distance with optional unit.');
            check(!old || manual || JSON.stringify(bends) === JSON.stringify(old.bends || []), 'Preserve established road bends.');
        }
        const route = {
            id: old?.id || randomUUID(),
            ...(bends?.length ? { bends: structuredClone(bends) } : {}),
            from,
            to,
            name: name.trim(),
            distance,
            known,
            learned: detail(learned),
            ...(fromAreaId ? { fromAreaId } : {}),
            ...(toAreaId ? { toAreaId } : {}),
        };
        check(!world.routes.some(item => item !== old && item.name === route.name
            && ((item.from === from && item.to === to) || (item.to === from && item.from === to))), 'Route already recorded: ' + route.name);
        if (old) world.routes[index] = route;
        else world.routes.push(route);
    }
    validateWorld(world, locations, before, manual ? transfers : []);
    return world;
}

export const REGION_SCALE_RADIUS_KM = Object.freeze({
    compact: 11,
    medium: 20,
    large: 38,
    vast: 75,
});

/**
 * Compute guaranteed non-overlapping T1 territory circles from qualitative hints
 * (`scale`, `layout: 'center'|'outer'`, optional `bearingHint`).
 */
export function placeRegionsFromIntent(specs, { existingCircles = {}, gapKm = 6 } = {}) {
    const placed = Object.entries(existingCircles).map(([id, c]) => ({ id, x: c.x, y: c.y, radius: c.radius }));
    const ordered = [...specs].sort((a, b) => Number(b.layout === 'center') - Number(a.layout === 'center'));
    const outerCount = Math.max(1, ordered.filter(s => s.layout !== 'center').length);
    const result = {};
    let outerIdx = 0;

    for (const spec of ordered) {
        const radius = REGION_SCALE_RADIUS_KM[spec.scale] ?? REGION_SCALE_RADIUS_KM.medium;
        if (!placed.length) {
            result[spec.id] = { x: 0, y: 0, radius, estimated: false };
            placed.push({ id: spec.id, x: 0, y: 0, radius });
            if (spec.layout !== 'center') outerIdx++;
            continue;
        }
        const anchor = placed[0];
        const fallbackAngle = (outerIdx / outerCount) * Math.PI * 2;
        const baseAngle = bearingToRadians(spec.bearingHint, fallbackAngle);
        if (spec.layout !== 'center') outerIdx++;

        let chosen = null;
        for (let angleTry = 0; angleTry < 16 && !chosen; angleTry++) {
            const angle = baseAngle + (angleTry === 0 ? 0 : (angleTry % 2 ? 1 : -1) * Math.ceil(angleTry / 2) * (Math.PI / 12));
            let dist = anchor.radius + radius + gapKm;
            for (let step = 0; step < 40; step++) {
                const x = Math.round((anchor.x + dist * Math.sin(angle)) * 10) / 10;
                const y = Math.round((anchor.y + dist * Math.cos(angle)) * 10) / 10;
                const overlaps = placed.some(p => Math.hypot(x - p.x, y - p.y) < p.radius + radius + gapKm * 0.5);
                if (!overlaps) {
                    chosen = { x, y, radius, estimated: false };
                    break;
                }
                dist += Math.max(6, radius * 0.5);
            }
        }
        if (!chosen) {
            const fallbackDist = Math.max(...placed.map(p => Math.hypot(p.x - anchor.x, p.y - anchor.y) + p.radius)) + radius + gapKm;
            chosen = {
                x: Math.round((anchor.x + fallbackDist * Math.sin(baseAngle)) * 10) / 10,
                y: Math.round((anchor.y + fallbackDist * Math.cos(baseAngle)) * 10) / 10,
                radius,
                estimated: false,
            };
        }
        result[spec.id] = chosen;
        placed.push({ id: spec.id, ...chosen });
    }
    return result;
}

export const ROUTE_COUNT_WEIGHTS = Object.freeze({ one: 0.75, two: 0.20, three: 0.05 });
const TWO_ROUTE_THRESHOLD = 0.95;

/**
 * Roll how many distinct named routes connect a pair of T2 sites.
 * Because the cyclic road web already provides alternate multi-hop paths, most edges
 * stay a clean single road (75% 1, 20% 2, 5% 3). Tight local hops (< 25 km) never
 * stack parallel tracks, and triples are reserved for long or cross-region crossings.
 */
export function rollRouteCount(rng = Math.random, { distanceKm = Infinity, crossRegion = false } = {}) {
    if (distanceKm < 25 && !crossRegion) return 1;
    const roll = rng();
    if (roll < ROUTE_COUNT_WEIGHTS.one) return 1;
    if (roll < TWO_ROUTE_THRESHOLD) return 2;
    return (distanceKm >= 60 || crossRegion) ? 3 : 2;
}

/**
 * Deterministically plan a connected, cyclic T2-to-T2 road network using exact placed
 * coordinates: builds a Minimum Spanning Tree for full connectivity, then adds shortest
 * planar Gabriel-graph cross-links so the map forms real loops, flanks, and shortcuts
 * instead of a 1D hallway. Skips pairs that already have routes and rolls 1/2/3 parallel
 * routes per new edge (45%/40%/15%).
 */
export function planSiteRoutes(world, locations, { rng = Math.random, maxPairs = 32, targetEdgeFactor = 1.5, minDetourRatio = 1.22 } = {}) {
    const siteIds = Object.keys(world?.sites || {});
    if (siteIds.length < 2) return [];
    const labels = new Map(locations.map(row => [row.id, row.label]));
    const existingPairs = new Set((world.routes || []).map(r => [r.from, r.to].sort().join('/')));
    const selectedKeys = new Set();
    const edges = [];

    const addEdge = (from, to, distance) => {
        const key = [from, to].sort().join('/');
        if (selectedKeys.has(key)) return false;
        selectedKeys.add(key);
        edges.push({ from, to, key, distance });
        return true;
    };

    // 1. Prim's MST so every site is reachable.
    const inTree = new Set([siteIds[0]]);
    while (inTree.size < siteIds.length && edges.length < maxPairs) {
        let best = null;
        for (const from of inTree) {
            for (const to of siteIds) {
                if (inTree.has(to)) continue;
                const d = relativePosition(world.sites[from], world.sites[to]).distance;
                if (!best || d < best.distance) best = { from, to, distance: d };
            }
        }
        if (!best) break;
        inTree.add(best.to);
        addEdge(best.from, best.to, best.distance);
    }

    // Seed adjacency with any pre-existing routes so detour ratios reflect the real graph.
    const allEdgesForGraph = () => [
        ...edges,
        ...(world.routes || []).map(r => ({
            from: r.from,
            to: r.to,
            distance: relativePosition(world.sites[r.from], world.sites[r.to]).distance,
        })).filter(r => Number.isFinite(r.distance)),
    ];
    const shortestPath = (start, goal) => {
        const adj = new Map(siteIds.map(id => [id, []]));
        for (const e of allEdgesForGraph()) {
            if (!adj.has(e.from) || !adj.has(e.to)) continue;
            adj.get(e.from).push([e.to, e.distance]);
            adj.get(e.to).push([e.from, e.distance]);
        }
        const dist = new Map([[start, 0]]);
        const visited = new Set();
        while (visited.size < siteIds.length) {
            let cur = null, curD = Infinity;
            for (const [id, d] of dist.entries()) {
                if (!visited.has(id) && d < curD) { cur = id; curD = d; }
            }
            if (cur === null || cur === goal) break;
            visited.add(cur);
            for (const [nxt, w] of adj.get(cur) || []) {
                if (curD + w < (dist.get(nxt) ?? Infinity)) dist.set(nxt, curD + w);
            }
        }
        return dist.get(goal) ?? Infinity;
    };

    // 2. Gabriel-graph local cross-links (keeps nearby neighborhoods naturally triangulated).
    const mstCount = edges.length;
    const targetEdges = Math.min(
        maxPairs,
        siteIds.length >= 4 ? Math.max(mstCount + 2, Math.round(siteIds.length * targetEdgeFactor))
            : siteIds.length === 3 ? 3 : mstCount,
    );
    const gabrielCandidates = [];
    for (let i = 0; i < siteIds.length; i++) {
        for (let j = i + 1; j < siteIds.length; j++) {
            const a = siteIds[i], b = siteIds[j];
            const key = [a, b].sort().join('/');
            if (selectedKeys.has(key) || existingPairs.has(key)) continue;
            const pa = world.sites[a], pb = world.sites[b];
            const d2 = (pb.x - pa.x) ** 2 + (pb.y - pa.y) ** 2;
            let blocked = false;
            for (let k = 0; k < siteIds.length; k++) {
                if (k === i || k === j) continue;
                const pc = world.sites[siteIds[k]];
                if ((pc.x - pa.x) ** 2 + (pc.y - pa.y) ** 2 + (pc.x - pb.x) ** 2 + (pc.y - pb.y) ** 2 < d2) {
                    blocked = true;
                    break;
                }
            }
            if (!blocked) gabrielCandidates.push({ from: a, to: b, distance: Math.sqrt(d2) });
        }
    }
    gabrielCandidates.sort((a, b) => a.distance - b.distance);
    const gabrielCap = Math.max(mstCount + 1, Math.min(targetEdges - 1, mstCount + Math.ceil(siteIds.length * 0.35)));
    for (const c of gabrielCandidates) {
        if (edges.length >= gabrielCap) break;
        addEdge(c.from, c.to, c.distance);
    }

    // 3. Greedy high-detour chord pass: punches diagonals straight across hollow loops/hoops
    // by adding whichever unconnected pair currently suffers the worst graph-distance detour.
    while (edges.length < targetEdges) {
        let bestChord = null;
        for (let i = 0; i < siteIds.length; i++) {
            for (let j = i + 1; j < siteIds.length; j++) {
                const a = siteIds[i], b = siteIds[j];
                const key = [a, b].sort().join('/');
                if (selectedKeys.has(key) || existingPairs.has(key)) continue;
                const direct = relativePosition(world.sites[a], world.sites[b]).distance;
                if (!(direct > 0)) continue;
                const detour = shortestPath(a, b) / direct;
                if (detour < minDetourRatio && edges.length >= mstCount + Math.min(2, Math.floor(siteIds.length / 2))) continue;
                if (!bestChord || detour > bestChord.detour + 0.05 || (Math.abs(detour - bestChord.detour) <= 0.05 && direct < bestChord.distance)) {
                    bestChord = { from: a, to: b, distance: direct, detour };
                }
            }
        }
        if (!bestChord) break;
        addEdge(bestChord.from, bestChord.to, bestChord.distance);
    }

    const parentById = new Map(locations.map(row => [row.id, row.parentId]));
    const slots = [];
    for (const edge of edges) {
        if (existingPairs.has(edge.key)) continue;
        existingPairs.add(edge.key);
        const crossRegion = Boolean(parentById.get(edge.from) && parentById.get(edge.to) && parentById.get(edge.from) !== parentById.get(edge.to));
        slots.push({
            from: edge.from,
            to: edge.to,
            fromLabel: labels.get(edge.from) || edge.from,
            toLabel: labels.get(edge.to) || edge.to,
            routeCount: rollRouteCount(rng, { distanceKm: edge.distance, crossRegion }),
            minDistanceKm: Math.ceil(edge.distance * 10) / 10,
        });
    }
    return slots;
}

export function hiddenLocationIds(world, locations = []) {
    const direct = new Set();
    if (world?.sites && typeof world.sites === 'object') {
        for (const [id, site] of Object.entries(world.sites)) {
            if (site?.state === 'hidden') direct.add(id);
        }
    }
    if (world?.territories && typeof world.territories === 'object') {
        for (const [id, circle] of Object.entries(world.territories)) {
            if (circle?.state === 'hidden') direct.add(id);
        }
    }
    if (!direct.size) return [];
    const rows = new Map((locations || []).map(row => [row.id, row]));
    const hidden = new Set(direct);
    for (const row of rows.values()) {
        if (hidden.has(row.id)) continue;
        const seen = new Set([row.id]);
        let parentId = row.parentId;
        while (parentId && !seen.has(parentId)) {
            if (direct.has(parentId)) {
                hidden.add(row.id);
                break;
            }
            seen.add(parentId);
            parentId = rows.get(parentId)?.parentId || null;
        }
    }
    return [...hidden];
}

export function projectWorld(world, locations, gm = false, occupiedIds = []) {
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
    const hiddenSites = new Set(Object.entries(world.sites || {}).filter(([, site]) => site?.state === 'hidden').map(([id]) => id));
    const routes = world.routes
        .filter(route => gm || (route.known && !hiddenSites.has(route.from) && !hiddenSites.has(route.to)))
        .map(route => {
            if (!(markers.has(route.from) && markers.has(route.to))) return { learned: route.learned };
            const publicRoute = { ...route, ...(route.bends?.length ? { waypoints: routeWaypoints(world, route) } : {}) };
            if (gm) return publicRoute;
            delete publicRoute.bends;
            delete publicRoute.fromAreaId;
            delete publicRoute.toAreaId;
            return publicRoute;
        });
    const visible = new Set(sites.flatMap(site => site.territories?.map(row => row.id) || []));
    for (const id of occupiedIds || []) {
        if (!rows.has(id)) continue;
        for (const row of ancestry(rows, id)) {
            if (row.tier === 'T1') visible.add(row.id);
        }
    }
    const privateEstimates = new Set();
    if (!gm) {
        for (const id of Object.keys(world.sites)) {
            if (!markers.has(id)) for (const row of ancestry(rows, id)) privateEstimates.add(row.id);
        }
    }
    const territories = [];
    for (const [id, circle] of Object.entries(territoryGeometry(world, locations))) {
        const explicitlyVisible = circle.state && circle.state !== 'hidden';
        const explicitlyHidden = circle.state === 'hidden';
        if (!gm && (explicitlyHidden || (!explicitlyVisible && !visible.has(id)) || (circle.estimated && privateEstimates.has(id)))) continue;
        const { x, y, radius } = circle;
        territories.push({ id, label: rows.get(id).label, x, y, radius,
            ...(circle.state ? { state: circle.state } : {}),
            ancestors: ancestry(rows, id).slice(1).map(row => row.id),
            ...(gm && circle.estimated ? { estimated: true } : {}) });
    }
    return { territories, sites, routes };
}
