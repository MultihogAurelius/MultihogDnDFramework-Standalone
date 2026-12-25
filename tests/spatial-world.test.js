import { applyGeography, emptyWorld, hiddenLocationIds, nearby, planSiteRoutes, previewPosition, projectWorld, relativePosition, rollRouteCount } from '../src/lorebooks/spatial-world.js';
import { normalizeLocationTier } from '../src/lorebooks/location-tree.js';
import { prepareWorldChanges } from '../src/multihog/world-map.js';
import { markerLayout } from '../public/scripts/multihog/world-chart.js';

const locations = ['North', 'Ford', 'Warrens', 'Shrine', 'Secret'].map((label, index) => ({
    id: 'LOC:' + (index + 1), tier: index ? 'T2' : 'T1', parentId: index ? 'LOC:1' : null, label,
}));
const northWest = { relativeTo: 'LOC:2', bearing: 'NW', distance: 18 };
const world = applyGeography(emptyWorld(), { sites: [
    { id: 'LOC:2', state: 'visited' }, { id: 'LOC:3', placement: northWest, state: 'visited' },
    { id: 'LOC:4', placement: { ...northWest, bearing: 90 }, state: 'known', learned: 'East of Ford' },
    { id: 'LOC:5', placement: { ...northWest, distance: 9999 } },
], routes: [
    { from: 'LOC:2', to: 'LOC:3', name: 'Silt River trail', distance: 24, known: true },
    { from: 'LOC:2', to: 'LOC:3', name: 'Shortcut', distance: 19 },
    { from: 'LOC:2', to: 'LOC:4', name: 'Private name', distance: 39, known: true, learned: 'Old road east' },
] }, locations);

test('directions are relative, positions survive corrections and routes constrain them', () => {
    const a = world.sites['LOC:2'], b = world.sites['LOC:3'];
    expect(b.x).toBeCloseTo(-12.728);
    expect(b.y).toBeCloseTo(12.728);
    expect(relativePosition(a, b)).toMatchObject({ bearing: 'NW', distance: 18 });
    expect(relativePosition(b, a).bearing).toBe('SE');
    expect(previewPosition(world, { ...northWest, unit: 'm', distance: 1000, bearing: 90 }).x).toBeCloseTo(1);
    expect(() => applyGeography(world, { sites: [{ id: 'LOC:3', placement: northWest }] }, locations)).toThrow(/correction/);
    expect(() => applyGeography(world, { sites: [{ id: 'LOC:3', correct: true, placement: { ...northWest, distance: 25 } }] }, locations, [], true)).toThrow(/shorter/);
    for (const distance of [null, 0, '18', NaN, Infinity, -1]) expect(() => previewPosition(world, { ...northWest, distance })).toThrow();
});

test('server filters hidden markers and links, known directions do not affect framing', () => {
    const player = projectWorld(world, locations);
    const gm = projectWorld(world, locations, true);
    expect(gm.routes).toHaveLength(3);
    expect(player).toEqual(projectWorld(world, locations));
    expect(player.sites[2]).toEqual({ id: 'LOC:4', label: 'Shrine', state: 'known', learned: 'East of Ford' });
    expect(player.routes[1]).toEqual({ learned: 'Old road east' });
    expect(JSON.stringify(player)).not.toMatch(/Shortcut|Secret|Private name|LOC:5/);
    expect(markerLayout(player.sites).points.size).toBe(2);
    expect(markerLayout(player.sites).scale).toBeGreaterThan(markerLayout(gm.sites).scale);
    expect(markerLayout([]).points.size).toBe(0);
    expect(markerLayout([player.sites[0]]).points.get('LOC:2').x).toBe(420);
});

test('100 sites, bounded lookups, no pairwise storage and no origin reset', () => {
    const rows = [locations[0], ...Array.from({ length: 100 }, (_, i) => ({ ...locations[1], id: 'LOC:' + (i + 2), label: 'Site ' + i }))];
    const full = applyGeography(emptyWorld(), { sites: rows.slice(1).map(({ id }, index) => ({
        id, placement: index ? { ...northWest, distance: index } : undefined,
    })) }, rows);
    expect(Object.keys(full.sites)).toHaveLength(100);
    expect(nearby(full, full.sites['LOC:2'], rows)).toHaveLength(12);
    const remaining = applyGeography(full, {}, rows.filter(item => item.id !== 'LOC:2'));
    expect(remaining.sites['LOC:3']).toEqual(full.sites['LOC:3']);
    expect(() => previewPosition(remaining)).toThrow(/anchor/);
});

test('an entire locality subtree needs explicit transfer', () => {
    const gate = { tier: 'T3', id: 'LOC:6', parentId: 'LOC:2', label: 'Gate' };
    const before = [...locations, gate, { ...gate, id: 'LOC:7', parentId: gate.id, label: 'Guardhouse' }];
    const after = before.map(row => row === gate ? { ...row, parentId: 'LOC:3' } : row);
    expect(() => applyGeography(world, {}, after, before)).toThrow(/transfer/);
    expect(applyGeography(world, { transfers: [gate.id] }, after, before, true)).toEqual(world);
    expect(() => applyGeography(world, {}, [...locations, { ...gate, parentId: 'LOC:1' }])).toThrow(/T3/);
    expect(() => applyGeography(world, {}, [...locations, { ...gate, parentId: gate.id }])).toThrow(/circular/);
});

test('numeric and string 1–3 tiers normalize to canonical T1–T3', () => {
    expect(normalizeLocationTier(1)).toBe('T1');
    expect(normalizeLocationTier(2)).toBe('T2');
    expect(normalizeLocationTier(3)).toBe('T3');
    expect(normalizeLocationTier('1')).toBe('T1');
    expect(normalizeLocationTier('T2')).toBe('T2');
    expect(normalizeLocationTier(4)).toBe(4);
    expect(normalizeLocationTier('T4')).toBe('T4');

    const prepared = prepareWorldChanges({ rows: [], world: null }, {
        locations: [
            { label: 'North', tier: 1, provisional: false },
            { label: 'Ford', tier: 2, parentId: '$record:0', provisional: false },
            { label: 'Gate', tier: 3, parentId: '$record:1', provisional: false },
        ],
        sites: [{ id: '$record:1', state: 'visited' }],
        routes: [],
    }, 'Lorebook', true);
    expect(prepared.operations.map(op => op.extensions.locationTier)).toEqual(['T1', 'T2', 'T3']);
    expect(prepared.preview.sites.map(site => site.id)).toEqual(['$record:1']);
});

test('empty circles anchor other territories and accept boundary sites without moving or expanding', () => {
    const rows = [locations[0], { ...locations[0], id: 'LOC:6', label: 'East' }];
    const base = applyGeography(emptyWorld(), { territories: [
        { id: 'LOC:1', radius: 10000, unit: 'm' },
        { id: 'LOC:6', radius: 10, placement: { relativeTo: 'LOC:1', bearing: 'E', distance: 15 } },
    ] }, rows);
    const gm = projectWorld(base, rows, true);
    expect(projectWorld(base, rows).territories).toEqual([]);
    const revealed = applyGeography(base, { territories: [{ id: 'LOC:1', state: 'known' }] }, rows, rows);
    expect(projectWorld(revealed, rows).territories.map(row => row.id)).toEqual(['LOC:1']);
    const hiddenAgain = applyGeography(revealed, { territories: [{ id: 'LOC:1', state: 'hidden' }] }, rows, rows, true);
    expect(projectWorld(hiddenAgain, rows).territories).toEqual([]);
    expect(hiddenLocationIds(hiddenAgain, [...rows, locations[1]]).sort()).toEqual(['LOC:1', 'LOC:2']);
    expect(() => applyGeography(revealed, { territories: [{ id: 'LOC:1', state: 'hidden' }] }, rows, rows)).toThrow(/discovery/);
    expect(markerLayout([], '', gm.territories).circles).toHaveLength(2);
    expect(markerLayout([], 'LOC:6', gm.territories).circles[0]).toMatchObject({ x: 420, y: expect.closeTo(230), r: 152.5 });
    const withSite = [...rows, locations[1]];
    const place = distance => applyGeography(base, { sites: [{ id: 'LOC:2', state: 'visited',
        placement: { relativeTo: 'LOC:1', bearing: 'E', distance } }] }, withSite, rows);
    const next = place(10);
    expect(next.territories).toEqual(base.territories);
    expect(projectWorld(next, withSite).territories.map(row => row.id)).toEqual(['LOC:1']);
    expect(() => place(11)).toThrow(/outside North/);
    const edit = { territories: [{ id: 'LOC:1', radius: 12, correct: true }] };
    expect(() => applyGeography(next, edit, withSite)).toThrow(/correction/);
    expect(applyGeography(next, edit, withSite, withSite, true).territories['LOC:1'].radius).toBe(12);
    edit.territories[0].radius = 9;
    expect(() => applyGeography(next, edit, withSite, withSite, true)).toThrow(/outside North/);
});

test('nested territory membership constrains every site, including reparenting', () => {
    const rows = [locations[0], { ...locations[0], id: 'LOC:6', label: 'Dale', parentId: 'LOC:1' },
        { ...locations[1], parentId: 'LOC:6' }];
    const changes = { territories: [{ id: 'LOC:1', radius: 5 },
        { id: 'LOC:6', radius: 10, placement: { relativeTo: 'LOC:1' } }],
    sites: [{ id: 'LOC:2', placement: { relativeTo: 'LOC:6', bearing: 'N', distance: 7 } }] };
    expect(() => applyGeography(emptyWorld(), changes, rows)).toThrow(/outside North/);
    const separate = rows.map(row => row.id === 'LOC:6' ? { ...row, parentId: null } : row);
    const initial = applyGeography(emptyWorld(), changes, separate);
    expect(() => applyGeography(initial, {}, rows, separate)).toThrow(/outside North/);
    changes.territories[0].placement = { relativeTo: 'LOC:2' };
    expect(() => applyGeography(emptyWorld(), changes, rows)).toThrow(/Circular placement/);
});

test('legacy estimates freeze before edits and private sites cannot leak through the player circle', () => {
    const legacy = structuredClone(world);
    delete legacy.territories;
    const estimate = projectWorld(legacy, locations, true).territories[0];
    expect(estimate.estimated).toBe(true);
    expect(projectWorld(legacy, locations).territories).toEqual([]);
    const frozen = applyGeography(legacy, {}, locations, locations);
    expect(frozen.territories['LOC:1'].radius).toBe(estimate.radius);
    expect(legacy.territories).toBeUndefined();
    expect(() => applyGeography(legacy, { sites: [{ id: 'LOC:6', placement: {
        relativeTo: 'LOC:1', bearing: 'W', distance: estimate.radius + 1,
    } }] }, [...locations, { ...locations[1], id: 'LOC:6', label: 'New' }], locations)).toThrow(/outside/);
});

test('rollRouteCount and planSiteRoutes keep most edges single-route with earned parallel alternatives', () => {
    expect(rollRouteCount(() => 0.0)).toBe(1);
    expect(rollRouteCount(() => 0.749)).toBe(1);
    expect(rollRouteCount(() => 0.75)).toBe(2);
    expect(rollRouteCount(() => 0.949)).toBe(2);
    expect(rollRouteCount(() => 0.95)).toBe(3);
    expect(rollRouteCount(() => 0.999)).toBe(3);
    // Tight local hops stay single-route; medium hops cap at 2.
    expect(rollRouteCount(() => 0.99, { distanceKm: 15, crossRegion: false })).toBe(1);
    expect(rollRouteCount(() => 0.99, { distanceKm: 40, crossRegion: false })).toBe(2);
    expect(rollRouteCount(() => 0.99, { distanceKm: 40, crossRegion: true })).toBe(3);

    const rows = [
        { id: 'LOC:1', label: 'Valley', tier: 'T1', parentId: null },
        { id: 'LOC:2', label: 'Alpha', tier: 'T2', parentId: 'LOC:1' },
        { id: 'LOC:3', label: 'Beta', tier: 'T2', parentId: 'LOC:1' },
        { id: 'LOC:4', label: 'Gamma', tier: 'T2', parentId: 'LOC:1' },
    ];
    const sampleWorld = {
        initialized: true,
        territories: { 'LOC:1': { x: 0, y: 0, radius: 50 } },
        sites: {
            'LOC:2': { x: 0, y: 0, state: 'hidden' },
            'LOC:3': { x: 10, y: 0, state: 'hidden' },
            'LOC:4': { x: 40, y: 0, state: 'hidden' },
        },
        routes: [{ id: 'r1', from: 'LOC:2', to: 'LOC:3', name: 'Existing Road', distance: 12, known: false }],
    };
    const rolls = [0.85]; // 2 routes for the 30 km edge (LOC:3 <-> LOC:4)
    let i = 0;
    const slots = planSiteRoutes(sampleWorld, rows, { rng: () => rolls[i++] ?? 0 });
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatchObject({ from: 'LOC:3', to: 'LOC:4', routeCount: 2, minDistanceKm: 30 });
    expect(slots[1]).toMatchObject({ from: 'LOC:2', to: 'LOC:4', routeCount: 1, minDistanceKm: 40 });

    // A 4-site square/diamond must include cycle edges (not just a 3-edge 1D MST path).
    const diamondRows = ['R1', 'A', 'B', 'C', 'D'].map((label, idx) => ({
        id: 'LOC:' + (idx + 1), label, tier: idx ? 'T2' : 'T1', parentId: idx ? 'LOC:1' : null,
    }));
    const diamondWorld = {
        initialized: true,
        territories: { 'LOC:1': { x: 0, y: 0, radius: 50 } },
        sites: {
            'LOC:2': { x: 0, y: 20, state: 'hidden' },
            'LOC:3': { x: 20, y: 0, state: 'hidden' },
            'LOC:4': { x: 0, y: -20, state: 'hidden' },
            'LOC:5': { x: -20, y: 0, state: 'hidden' },
        },
        routes: [],
    };
    const cycleSlots = planSiteRoutes(diamondWorld, diamondRows, { rng: () => 0.1 });
    expect(cycleSlots.length).toBeGreaterThanOrEqual(4);
    const degree = {};
    for (const s of cycleSlots) {
        degree[s.from] = (degree[s.from] || 0) + 1;
        degree[s.to] = (degree[s.to] || 0) + 1;
    }
    expect(Object.values(degree).every(d => d >= 2)).toBe(true);
});
