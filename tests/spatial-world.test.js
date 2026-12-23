import { applyGeography, emptyWorld, nearby, previewPosition, projectWorld, relativePosition } from '../src/lorebooks/spatial-world.js';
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
