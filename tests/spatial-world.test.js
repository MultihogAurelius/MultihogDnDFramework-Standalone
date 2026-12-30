import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyGeography, emptyWorld, hiddenLocationIds, isWorldInitialized, nearby, planSiteRoutes, previewPosition, projectWorld, relativePosition, rollRouteCount } from '../src/lorebooks/spatial-world.js';
import { presentSpatialScene } from '../public/scripts/multihog/spatial-presentation.js';
import { agentGeography, neighborhood, resolvePartyPlacement, spatialScene } from '../src/multihog/spatial-context.js';
import { normalizeLocationTier } from '../src/lorebooks/location-tree.js';
import { prepareWorldChanges, worldRequest } from '../src/multihog/world-map.js';
import { travelContext, travelSummary } from '../src/multihog/party-travel.js';
import { markerLayout, chartRoad } from '../public/scripts/multihog/world-chart.js';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';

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

test('empty-world initialization resets when all locations are deleted and self-heals stuck initialized worlds', () => {
    const cleared = applyGeography(world, {}, []);
    expect(cleared.initialized).toBe(false);
    expect(cleared.territories).toEqual({});
    expect(cleared.sites).toEqual({});
    expect(cleared.routes).toEqual([]);
    expect(isWorldInitialized(cleared)).toBe(false);

    const rebuilt = applyGeography(cleared, {
        territories: [{ id: 'LOC:1', radius: 18, unit: 'km', state: 'visited' }],
    }, [locations[0]]);
    expect(rebuilt.initialized).toBe(true);
    expect(rebuilt.territories['LOC:1']).toMatchObject({ x: 0, y: 0, radius: 18, state: 'visited' });

    expect(() => applyGeography(cleared, {
        territories: [
            { id: 'LOC:1', radius: 18, unit: 'km' },
            { id: 'LOC:6', radius: 12, unit: 'km' },
        ],
    }, [locations[0], { ...locations[0], id: 'LOC:6', label: 'Other' }])).toThrow(/anchor/);

    const stuck = { worldId: 'stuck', initialized: true, territories: {}, sites: {}, routes: [] };
    expect(isWorldInitialized(stuck)).toBe(false);
    expect(previewPosition(stuck)).toEqual({ x: 0, y: 0 });
    const healed = applyGeography(stuck, {
        territories: [{ id: 'LOC:1', radius: 15, unit: 'km', state: 'visited' }],
    }, [locations[0]]);
    expect(healed.initialized).toBe(true);
    expect(healed.territories['LOC:1']).toMatchObject({ x: 0, y: 0, radius: 15, state: 'visited' });

    // Deleting one site prunes only routes attached to it, leaving remaining sites and initialized: true intact.
    const withoutShrine = applyGeography(world, {}, locations.filter(item => item.id !== 'LOC:4'));
    expect(withoutShrine.initialized).toBe(true);
    expect(withoutShrine.sites['LOC:4']).toBeUndefined();
    expect(withoutShrine.routes.map(route => route.name)).toEqual(['Silt River trail', 'Shortcut']);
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

describe('world map deletion', () => {
    let root, app, chats, lore, repo, chatId, scopeId;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-map-delete-'));
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root);
        chats = new ChatStateRepository({
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        }, { reconcileProjections: false });
        repo = new MultihogRepository(root);
        chatId = chats.createChat({
            kind: 'character',
            ownerKey: 'fixture',
            name: 'Map Delete Test',
            mutationId: 'chat-init',
            messages: [{ is_user: true, mes: 'Start.' }],
        }).chatId;
        scopeId = chatId;
        const cfg = repo.getComponent('campaign', chatId, 'campaign-config');
        repo.commitComponent({
            scope: 'campaign',
            scopeId: chatId,
            component: 'campaign-config',
            expectedRevision: cfg.revision,
            mutationId: 'cfg-init',
            operations: [
                { type: 'set', path: 'lorebookScopeId', value: scopeId },
                { type: 'set', path: 'syspromptModules', value: { world_maps: true } },
            ],
        });
        lore.replaceBook('Test Locations', { entries: {} });
        lore.saveScopeState({
            scopeId,
            chatId,
            mutationId: 'seed-scope-books',
            expectedRevision: lore.getScopeState(scopeId).revision,
            state: { ...lore.getScopeState(scopeId).value, campaignBooks: ['Test Locations'] },
        });
        const bookRev = lore.getBookRevision('Test Locations');
        const created = lore.commitEntries({
            scopeId,
            chatId,
            mutationId: 'seed-locs',
            expectedScopeRevision: lore.getScopeState(scopeId).revision,
            expectedBookRevisions: { 'Test Locations': bookRev },
            activateWorld: true,
            operations: [
                { op: 'create', category: 'LOC', book: 'Test Locations', label: 'Ashvale', keys: ['Ashvale'], extensions: { locationTier: 'T1', provisionalName: false } },
                { op: 'create', category: 'LOC', book: 'Test Locations', label: 'Ember Town', keys: ['Ember Town'], parentId: '$created:0', extensions: { locationTier: 'T2', provisionalName: false } },
                { op: 'create', category: 'NPC', book: 'Test Locations', label: 'Warden Mara', keys: ['Mara'] },
            ],
            geography: {
                territories: [{ id: '$created:0', radius: 30, unit: 'km' }],
                sites: [{ id: '$created:1', state: 'visited', placement: { relativeTo: '$created:0', bearing: 'E', distance: 5, unit: 'km' } }],
                routes: [],
            },
        });
        const locIds = created.created.filter(row => row.id.startsWith('LOC:')).map(row => row.id);
        lore.saveScopeState({
            scopeId,
            chatId,
            mutationId: 'seed-keys',
            expectedRevision: lore.getScopeState(scopeId).revision,
            state: { ...lore.getScopeState(scopeId).value, activeRouterKeys: locIds, pinnedRouterKeys: [locIds[0]] },
        });
    });

    afterEach(() => {
        repo?.close();
        chats?.close();
        lore?.close();
        app?.close();
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('clearWorldMap actually removes spatial state so it cannot resurrect', () => {
        expect(lore.getScopeState(scopeId).value.spatial).toBeTruthy();
        const before = lore.getScopeState(scopeId);
        const result = lore.clearWorldMap({
            scopeId,
            chatId,
            mutationId: 'clear-only',
            expectedRevision: before.revision,
        });
        expect(result.scopeState.value.spatial).toBeUndefined();
        expect(lore.getScopeState(scopeId).value.spatial).toBeUndefined();
        expect(result.scopeState.value.activeRouterKeys.length).toBe(2);
    });

    test('worldRequest delete removes spatial only by default, and also removes LOC entries when deleteLocations is true', async () => {
        const gmBefore = await worldRequest({ repository: repo, lore }, { action: 'gm', chatId });
        expect(gmBefore.active).toBe(true);
        expect(gmBefore.locations).toHaveLength(2);

        const keepResult = await worldRequest({ repository: repo, lore }, {
            action: 'delete',
            chatId,
            source: gmBefore.source,
            mutationId: 'del-keep-locs',
        });
        expect(keepResult.ok).toBe(true);
        expect(keepResult.deletedLocations).toBe(0);
        const gmAfterKeep = await worldRequest({ repository: repo, lore }, { action: 'gm', chatId });
        expect(gmAfterKeep.active).toBe(false);
        expect(gmAfterKeep.locations).toHaveLength(2);

        const fullResult = await worldRequest({ repository: repo, lore }, {
            action: 'delete',
            chatId,
            source: gmAfterKeep.source,
            mutationId: 'del-with-locs',
            deleteLocations: true,
        });
        expect(fullResult.ok).toBe(true);
        expect(fullResult.deletedLocations).toBe(2);

        const gmAfterFull = await worldRequest({ repository: repo, lore }, { action: 'gm', chatId });
        expect(gmAfterFull.active).toBe(false);
        expect(gmAfterFull.locations).toHaveLength(0);
        expect(lore.getScopeState(scopeId).value.spatial).toBeUndefined();
        expect(lore.getScopeState(scopeId).value.activeRouterKeys).toEqual([]);
        expect(lore.getScopeState(scopeId).value.pinnedRouterKeys).toEqual([]);
        // Non-LOC entries remain intact.
        const remaining = repo.database.prepare('SELECT public_id, category FROM entries').all();
        expect(remaining).toHaveLength(1);
        expect(remaining[0].category).toBe('NPC');
    });
});

test('parallel roads follow their own mapped bends in both directions and survive knowledge updates', () => {
    const rows = locations.slice(0, 3);
    const bends = [{ bearing: 'E', distance: 4 }];
    const via = applyGeography(emptyWorld(), {
        territories: [{ id: 'LOC:1', radius: 15 }],
        sites: [{ id: 'LOC:2', placement: { relativeTo: 'LOC:1' }, state: 'visited' },
            { id: 'LOC:3', placement: { relativeTo: 'LOC:2', legs: [...bends, { bearing: 'N', distance: 6 }] }, state: 'visited' }],
        routes: [
            { from: 'LOC:2', to: 'LOC:3', name: 'East fork', distance: 10, known: true, bends },
            { from: 'LOC:3', to: 'LOC:2', name: 'West fork', distance: 10, known: true, bends: [{ bearing: 'W', distance: 4 }] },
        ],
    }, rows);
    const [east, west] = via.routes;
    const updated = applyGeography(via, { routes: [{ id: east.id, learned: 'East first' }] }, rows);
    expect(updated.routes[0].bends).toEqual(bends);
    const view = projectWorld(updated, rows);
    const layout = markerLayout(view.sites, '', view.territories, null, view.routes);
    const [right, left] = view.routes.map(r => chartRoad(layout.points.get(r.from), layout.points.get(r.to), r.waypoints.map(layout.project)));
    expect(right.mx).toBeGreaterThan(left.mx);
    expect(right.my).toBeGreaterThan(left.my);
    const fromEast = previewPosition(updated, { relativeTo: east.from, routeId: east.id, distance: 7 });
    expect(fromEast).toMatchObject({ x: 4, y: expect.closeTo(3) });
    expect(previewPosition(updated, { relativeTo: east.to, routeId: east.id, distance: 3 })).toEqual(fromEast);
    expect(right.pointAt(0.7)).toMatchObject({ x: expect.closeTo(layout.project(fromEast).x), y: expect.closeTo(layout.project(fromEast).y) });
    expect(previewPosition(updated, { relativeTo: west.from, routeId: west.id, distance: 7 }).x).toBeCloseTo(0);
    expect(() => applyGeography(via, { routes: [{ id: east.id, bends: [] }] }, rows)).toThrow(/Preserve/);
    expect(() => applyGeography(via, { routes: [{ id: east.id, distance: 8 }] }, rows, rows, true)).toThrow(/shorter/);
    expect(() => applyGeography(via, { routes: [{ id: east.id, distance: 100, bends: [{ bearing: 'W', distance: 20 }] }] }, rows, rows, true)).toThrow(/outside/);
});

test('validateWorld rejects [OPEN] as a location label and spatialScene surfaces T1 open-country context and roads', () => {
    expect(() => applyGeography(emptyWorld(), {
        territories: [{ id: 'LOC:1', radius: 20 }],
        sites: [{ id: 'LOC:2', placement: { relativeTo: 'LOC:1' }, state: 'visited' }],
    }, [
        { id: 'LOC:1', tier: 'T1', parentId: null, label: 'Northern Lands' },
        { id: 'LOC:2', tier: 'T2', parentId: 'LOC:1', label: '[OPEN]' },
    ])).toThrow(/\[OPEN\]/);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-open-scene-'));
    const app = new AppStateRepository(dir);
    const lore = new LorebookRepository(dir);
    try {
        const scopeId = 'chat-open';
        lore.replaceBook('Camp_Locations', { entries: {} });
        lore.saveScopeState({
            scopeId,
            chatId: scopeId,
            mutationId: 'seed-scope',
            expectedRevision: lore.getScopeState(scopeId).revision,
            state: { ...lore.getScopeState(scopeId).value, campaignBooks: ['Camp_Locations'] },
        });
        lore.commitEntries({
            scopeId,
            chatId: scopeId,
            mutationId: 'seed-open-world',
            expectedScopeRevision: lore.getScopeState(scopeId).revision,
            expectedBookRevisions: { Camp_Locations: lore.getBookRevision('Camp_Locations') },
            activateWorld: true,
            operations: [
                { op: 'create', book: 'Camp_Locations', category: 'LOC', label: 'Northern Lands', content: 'Broad hills.', extensions: { locationTier: 'T1' } },
                { op: 'create', book: 'Camp_Locations', category: 'LOC', label: 'Eastern Reach', content: 'Coastal flats.', extensions: { locationTier: 'T1' } },
                { op: 'create', book: 'Camp_Locations', category: 'LOC', label: 'Karrow Ford', parentId: '$created:0', content: 'River crossing.', extensions: { locationTier: 'T2' } },
                { op: 'create', book: 'Camp_Locations', category: 'LOC', label: 'Saltwatch', parentId: '$created:1', content: 'Border fort.', extensions: { locationTier: 'T2' } },
            ],
            geography: {
                territories: [
                    { id: '$created:0', radius: 20, unit: 'km', state: 'visited' },
                    { id: '$created:1', radius: 20, unit: 'km', placement: { relativeTo: '$created:0', bearing: 'E', distance: 35, unit: 'km' }, state: 'known' },
                ],
                sites: [
                    { id: '$created:2', placement: { relativeTo: '$created:0', bearing: 'W', distance: 5, unit: 'km' }, state: 'visited' },
                    { id: '$created:3', placement: { relativeTo: '$created:1', bearing: 'W', distance: 5, unit: 'km' }, state: 'located' },
                ],
                routes: [
                    { from: '$created:2', to: '$created:3', name: 'Old Mill Road', distance: 38, unit: 'km', known: true },
                ],
            },
        });
        const openWorld = lore.getScopeState(scopeId).value.spatial;
        const scene = spatialScene(app.database, scopeId, openWorld, [
            { payload: { is_user: false, mes: 'The road winds east.\n\n*(Status: 20/20 HP) | (XP: 0/300) | (Location: Northern Lands, [OPEN])*' } },
        ]);
        expect(scene.current).toEqual({ regions: ['Northern Lands'], site: null, localities: [], openCountry: true });
        expect(scene.territoryAnchor).toMatchObject({ label: 'Northern Lands', radiusKm: 20 });
        expect(scene.sitesInTerritoryKm).toEqual([['Karrow Ford', 'W', 5]]);
        expect(scene.roads).toEqual([['Old Mill Road', 'Karrow Ford', 'Saltwatch', 38]]);
        expect(scene.territories.map(t => t.label)).toContain('Northern Lands');

        // Auto-discovery territory (unset state) with only hidden sites still appears on Player view when occupied.
        const hiddenSitesWorld = applyGeography(emptyWorld(), {
            territories: [{ id: 'LOC:1', radius: 25 }],
            sites: [{ id: 'LOC:2', placement: { relativeTo: 'LOC:1', bearing: 'E', distance: 5 }, state: 'hidden' }],
        }, [
            { id: 'LOC:1', tier: 'T1', parentId: null, label: 'Saltmir Coast' },
            { id: 'LOC:2', tier: 'T2', parentId: 'LOC:1', label: 'Gullharrow' },
        ]);
        expect(projectWorld(hiddenSitesWorld, [
            { id: 'LOC:1', tier: 'T1', parentId: null, label: 'Saltmir Coast' },
            { id: 'LOC:2', tier: 'T2', parentId: 'LOC:1', label: 'Gullharrow' },
        ], false).territories).toEqual([]);
        expect(projectWorld(hiddenSitesWorld, [
            { id: 'LOC:1', tier: 'T1', parentId: null, label: 'Saltmir Coast' },
            { id: 'LOC:2', tier: 'T2', parentId: 'LOC:1', label: 'Gullharrow' },
        ], false, ['LOC:1']).territories.map(t => t.label)).toEqual(['Saltmir Coast']);

        // Updating an existing territory's discovery state without re-supplying radius succeeds.
        const visitedCoast = applyGeography(hiddenSitesWorld, {
            territories: [{ id: 'LOC:1', state: 'visited' }],
        }, [
            { id: 'LOC:1', tier: 'T1', parentId: null, label: 'Saltmir Coast' },
            { id: 'LOC:2', tier: 'T2', parentId: 'LOC:1', label: 'Gullharrow' },
        ]);
        expect(visitedCoast.territories['LOC:1'].state).toBe('visited');
        expect(visitedCoast.territories['LOC:1'].radius).toBe(25);
    } finally {
        lore.close();
        app.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('spatialScene surfaces known routes to known-only sites, resolves occupied known sites without openCountry, and exposes relative anchors', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-known-routes-'));
    const app = new AppStateRepository(dir);
    const lore = new LorebookRepository(dir);
    try {
        const scopeId = 'chat-known-routes';
        lore.replaceBook('Camp_Locations', { entries: {} });
        lore.saveScopeState({
            scopeId,
            chatId: scopeId,
            mutationId: 'seed-scope',
            expectedRevision: lore.getScopeState(scopeId).revision,
            state: { ...lore.getScopeState(scopeId).value, campaignBooks: ['Camp_Locations'] },
        });
        const seeded = lore.commitEntries({
            scopeId,
            chatId: scopeId,
            mutationId: 'seed-known-world',
            expectedScopeRevision: lore.getScopeState(scopeId).revision,
            expectedBookRevisions: { Camp_Locations: lore.getBookRevision('Camp_Locations') },
            activateWorld: true,
            operations: [
                { op: 'create', book: 'Camp_Locations', category: 'LOC', label: 'Karrow Vale', content: 'Valley.', extensions: { locationTier: 'T1' } },
                { op: 'create', book: 'Camp_Locations', category: 'LOC', label: 'Karrow Ford', parentId: '$created:0', content: 'Ford.', extensions: { locationTier: 'T2' } },
                { op: 'create', book: 'Camp_Locations', category: 'LOC', label: 'Nine Watchtowers', parentId: '$created:0', content: 'Towers.', extensions: { locationTier: 'T2' } },
                { op: 'create', book: 'Camp_Locations', category: 'LOC', label: 'Hidden Crypt', parentId: '$created:0', content: 'Secret.', extensions: { locationTier: 'T2' } },
            ],
            geography: {
                territories: [{ id: '$created:0', radius: 20, unit: 'km', state: 'visited' }],
                sites: [
                    { id: '$created:1', placement: { relativeTo: '$created:0' }, state: 'visited' },
                    { id: '$created:2', placement: { relativeTo: '$created:0', bearing: 'N', distance: 12, unit: 'km' }, state: 'known', learned: 'North on the ridge' },
                    { id: '$created:3', placement: { relativeTo: '$created:0', bearing: 'S', distance: 8, unit: 'km' }, state: 'hidden' },
                ],
                routes: [
                    { from: '$created:1', to: '$created:2', name: 'Cutter\'s Run', distance: 14, unit: 'km', known: true, learned: 'Cairn at the fork' },
                    { from: '$created:1', to: '$created:2', name: 'Smugglers\' Path', distance: 13, unit: 'km', known: false, learned: 'Secret path' },
                    { from: '$created:1', to: '$created:3', name: 'Crypt Road', distance: 10, unit: 'km', known: true, learned: 'Hidden endpoint' },
                ],
            },
        });
        const [, ford, towers] = seeded.created;
        const spatial = lore.getScopeState(scopeId).value.spatial;
        const rows = lore.catalog({ scopeId });

        // At Karrow Ford: Cutter's Run (to known-only Nine Watchtowers) appears with learned text,
        // without exposing Nine Watchtowers coordinates or leaking secret routes / hidden endpoints.
        const atFord = spatialScene(app.database, scopeId, spatial, [
            { payload: { is_user: false, mes: 'In town.\n\n*(Location: Karrow Vale, Karrow Ford)*' } },
        ]);
        expect(atFord.distanceUnit).toBe('km');
        expect(atFord.nearbyKm).toEqual([]);
        expect(atFord.roads).toEqual([['Cutter\'s Run', 'Nine Watchtowers', 14, 'Cairn at the fork']]);
        expect(JSON.stringify(atFord)).not.toMatch(/Smugglers|Hidden Crypt|Crypt Road/);

        // Standing at a known-only T2 site resolves origin and its known roads without openCountry: true.
        const atTowers = spatialScene(app.database, scopeId, spatial, [
            { payload: { is_user: false, mes: 'At the towers.\n\n*(Location: Karrow Vale, Nine Watchtowers)*' } },
        ]);
        expect(atTowers.distanceUnit).toBe('km');
        expect(atTowers.current).toEqual({ regions: ['Karrow Vale'], site: 'Nine Watchtowers', localities: [] });
        expect(atTowers.roads).toEqual([['Cutter\'s Run', 'Karrow Ford', 14, 'Cairn at the fork']]);
        // The Ford is a transfer point. Never expose the connecting road until
        // both its far endpoint and the connection itself have been learned.
        expect(atTowers.onward).toBeUndefined();
        const disclosed = structuredClone(spatial);
        disclosed.sites[seeded.created[3].id].state = 'known';
        const onwardScene = () => spatialScene(app.database, scopeId, disclosed, [
            { payload: { is_user: false, mes: '(Location: Karrow Vale, Nine Watchtowers)' } },
        ]);
        const connection = disclosed.routes.find(route => route.name === 'Crypt Road');
        connection.learned = 'Leaves the Ford at 08:26. Return at 17:02.';
        expect(onwardScene().onward).toEqual([['Crypt Road', 'Karrow Ford', 'Hidden Crypt', 10, connection.learned]]);
        connection.known = false;
        expect(onwardScene().onward).toBeUndefined();
        expect(JSON.stringify(onwardScene())).not.toContain('08:26');

        // Open country includes known route touching a known-only site without leaking its coordinates.
        const inOpen = spatialScene(app.database, scopeId, spatial, [
            { payload: { is_user: false, mes: 'On the road.\n\n*(Location: Karrow Vale, [OPEN])*' } },
        ]);
        expect(inOpen.distanceUnit).toBe('km');
        expect(inOpen.current.openCountry).toBe(true);
        expect(inOpen.sitesInTerritoryKm).toEqual([['Karrow Ford', 'N', 0]]);
        expect(inOpen.roads).toEqual([['Cutter\'s Run', 'Karrow Ford', 'Nine Watchtowers', 14, 'Cairn at the fork']]);
        const canonicalWorld = structuredClone(spatial);
        const canonicalScene = structuredClone(inOpen);
        const imperial = presentSpatialScene(inOpen, 'imperial');
        expect(imperial).toMatchObject({
            distanceUnit: 'mi',
            sitesInTerritory: [['Karrow Ford', 'N', { value: 0, unit: 'ft' }]],
            roads: [['Cutter\'s Run', 'Karrow Ford', 'Nine Watchtowers', { value: 8.6992, unit: 'mi' }, 'Cairn at the fork']],
        });
        expect(JSON.stringify(imperial)).not.toMatch(/Smugglers|Hidden Crypt|Crypt Road|sitesInTerritoryKm|radiusKm/);
        expect(presentSpatialScene(inOpen, 'metric')).toEqual(canonicalScene);
        expect(inOpen).toEqual(canonicalScene);
        expect(spatial).toEqual(canonicalWorld);

        const fix = { scopeId, territoryId: seeded.created[0].id, position: { x: 0.2, y: 6 } };
        const readTravel = partyTravel => travelContext(app.database, scopeId, spatial,
            [{ is_user: false, mes: '(Location: Karrow Vale, [OPEN])' }],
            { currentMemo: '[TIME]\nDay 1, 09:00\n[/TIME]', partyTravel });
        expect(readTravel({ ...fix, scopeId: 'other' })).toBeNull();
        expect(readTravel(fix).routes).toEqual([]);
        const departure = { routeId: spatial.routes[0].id, progress: 0.5, forward: true, position: { x: 0, y: 6 } };
        const access = travelSummary(readTravel({ ...fix, departure }));
        expect(access.roadAccess).toEqual([expect.objectContaining({ road: 'Cutter\'s Run', directKm: 0.2, alongKm: 7 })]);
        expect(JSON.stringify(access)).not.toMatch(/Smugglers|Hidden Crypt|Crypt Road|"x"|"y"/);
        const moved = readTravel({ ...fix, leg: { routeId: departure.routeId, progress: 0.5, forward: true } });
        expect(moved.leg).toBeNull();
        expect(moved.position).toEqual(fix.position);

        // projectWorld keeps map markers/links strictly gated for known-only endpoints.
        const playerView = projectWorld(spatial, rows, false);
        expect(playerView.sites.find(s => s.id === towers.id)).not.toHaveProperty('x');
        expect(playerView.routes).toEqual([{ learned: 'Cairn at the fork' }]);

        // The private view includes undiscovered sites, with direction and range only.
        const geo = agentGeography(lore, spatial, rows, [
            { payload: { is_user: false, mes: '*(Location: Karrow Vale, Karrow Ford)*' } },
        ]);
        const territoryId = seeded.created[0].id;
        expect(geo.positions[ford.id]).toEqual({ relativeTo: territoryId, bearing: 'here', km: 0, state: 'visited' });
        expect(geo.positions[towers.id]).toEqual({ relativeTo: territoryId, bearing: 'N', km: 12, state: 'known' });
        expect(JSON.stringify(geo)).not.toMatch(/"(x|y|origin|sitesKm|territoriesKm)":/);
        const routeId = spatial.routes.find(r => r.name === 'Cutter\'s Run').id;
        const along = { relativeTo: ford.id, routeId, distance: 3500, unit: 'm' };
        expect(previewPosition(spatial, along)).toEqual({ x: 0, y: 3 });
        expect(previewPosition(spatial, { relativeTo: towers.id, routeId, fraction: 0.75 })).toEqual({ x: 0, y: 3 });
        expect(() => previewPosition(spatial, { ...along, distance: 15000 })).toThrow(/along the route/);
        expect(() => previewPosition(spatial, { ...along, relativeTo: territoryId })).toThrow(/endpoint/);
        expect(() => previewPosition(spatial, { relativeTo: ford.id, x: 2, y: 3 })).toThrow(/relative/);
        const party = { territoryId, position: { x: 3, y: -4 } };
        const placement = { relativeTo: '$party', legs: [{ bearing: 'W', distance: 3000, unit: 'm' }, { bearing: 'N', distance: 4 }] };
        const measured = neighborhood(lore, spatial, rows, { placement, target: towers.id }, party);
        expect(measured.measurement).toEqual({ target: towers.id, bearing: 'N', km: 12 });
        expect(JSON.stringify(measured)).not.toMatch(/"(x|y|origin)":/);
        const resolved = resolvePartyPlacement(placement, spatial, party);
        expect(previewPosition(spatial, resolved).x).toBeCloseTo(0);
        expect(previewPosition(spatial, resolved).y).toBeCloseTo(0);
        expect(() => resolvePartyPlacement(placement, spatial)).toThrow(/No party anchor/);
        expect(() => previewPosition(spatial, { relativeTo: ford.id, legs: [] })).toThrow(/legs/);
        expect(() => previewPosition(spatial, { relativeTo: ford.id, legs: placement.legs, bearing: 'NE' })).toThrow(/legs/);
        expect(geo.neighborhood.originId).toBe(ford.id);
        const preview = neighborhood(lore, spatial, rows, { id: ford.id, placement: { relativeTo: ford.id, bearing: 'E', distance: 5 } });
        expect(preview.originId).toBeNull();
    } finally {
        lore.close();
        app.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('applyGeography reports specific diagnostics for invalid route endpoints, name, and knowledge', () => {
    const withLocality = [...locations.slice(0, 3), { id: 'LOC:6', tier: 'T3', parentId: 'LOC:2', label: 'East Gate' }];
    const base = applyGeography(emptyWorld(), {
        territories: [{ id: 'LOC:1', radius: 40, unit: 'km', state: 'visited' }],
        sites: [
            { id: 'LOC:2', placement: { relativeTo: 'LOC:1', bearing: 'W', distance: 5, unit: 'km' }, state: 'visited' },
            { id: 'LOC:3', placement: { relativeTo: 'LOC:1', bearing: 'E', distance: 5, unit: 'km' }, state: 'visited' },
        ],
    }, withLocality);

    const routeErr = route => () => applyGeography(base, { routes: [route] }, withLocality);

    expect(routeErr({ from: 'LOC:1', to: 'LOC:2', name: 'Bad T1', distance: 12, unit: 'km', known: true }))
        .toThrow(/routes\[0\]\.from \(LOC:1, "North"\) is a T1 location, not a T2 site\./);
    expect(routeErr({ from: 'LOC:2', to: 'LOC:6', name: 'Bad T3', distance: 12, unit: 'km', known: true }))
        .toThrow(/routes\[0\]\.to \(LOC:6, "East Gate"\) is a T3 location, not a T2 site\./);
    expect(routeErr({ from: 'LOC:2', to: 'LOC:999', name: 'Missing', distance: 12, unit: 'km', known: true }))
        .toThrow(/routes\[0\]\.to \("LOC:999"\) is not a known T2 site ID\./);
    expect(routeErr({ from: 'LOC:2', to: 'LOC:2', name: 'Loop', distance: 1, unit: 'km', known: true }))
        .toThrow(/routes\[0\] needs two different T2 sites \(from and to are both LOC:2\)\./);
    expect(routeErr({ from: 'LOC:2', to: 'LOC:3', name: '   ', distance: 12, unit: 'km', known: true }))
        .toThrow(/routes\[0\]\.name must be a nonempty route name string/);
    expect(routeErr({ from: 'LOC:2', to: 'LOC:3', name: 'King Road', distance: 12, unit: 'km', known: 'yes' }))
        .toThrow(/routes\[0\]\.known must be a boolean\./);
});
