import { describe, expect, test } from '@jest/globals';
import { SPATIAL_AGENT, SPATIAL_PROPOSAL } from '../public/scripts/multihog/spatial-prompts.js';
import { prepareWorldChanges } from '../src/multihog/world-map.js';

const karrowLegacyRows = [
    { id: 'LOC:847', label: 'Karrow Ford', parentId: null, tier: null, provisional: false },
    { id: 'LOC:848', label: 'The Reaping Yard', parentId: 'LOC:847', tier: null, provisional: false },
    { id: 'LOC:849', label: 'Grimlash Warrens', parentId: null, tier: null, provisional: false },
    { id: 'LOC:850', label: 'The Ninefold Barrows', parentId: null, tier: null, provisional: false },
    { id: 'LOC:861', label: 'Ninth Mound', parentId: 'LOC:850', tier: null, provisional: false },
    { id: 'LOC:864', label: 'East Gate', parentId: 'LOC:847', tier: null, provisional: false },
    { id: 'LOC:995', label: 'Reaping Court Tally-Hall', parentId: 'LOC:847', tier: null, provisional: false },
    { id: 'LOC:997', label: 'North-Gate Chapel', parentId: 'LOC:847', tier: null, provisional: false },
];

describe('spatial reconciliation prompt contract', () => {
    const combined = `${SPATIAL_AGENT}\n${SPATIAL_PROPOSAL}`;

    test('specifies string tier enums and real-world scale rules', () => {
        expect(combined).toContain('tier must be the string "T1", "T2", or "T3"');
        expect(combined).toContain('Never a town, dungeon or building');
        expect(combined).toContain('create the T1 territory (provisional if unnamed in lore)');
        expect(combined).toContain('Never promote buildings, gates, yards, chapels or rooms to T2');
    });

    test('requires sites entries for existing and new T2 sites during reconciliation', () => {
        expect(combined).toContain('For every T2 site (existing or new) not yet placed');
        expect(combined).toContain('include one territories entry for every T1 and one sites entry for every T2');
        expect(combined).toContain('first omits placement');
        expect(combined).toContain('placement.relativeTo');
    });

    test('discourages heavy sibling T1 overlap and single-axis alignment by default', () => {
        expect(combined).toContain('distinct regions by default');
        expect(combined).toContain('radius A + radius B ≤ center-to-center distance');
        expect(combined).toContain('avoid placing two siblings on opposite bearings 180° apart');
        expect(combined).toContain('never include T3 localities in sites');
        expect(combined).toContain('Put new locations (no id) first in locations');
        expect(combined).toContain('Omit id on new routes');
    });

    test('clarifies that target.brief must not add T3 sub-areas during a focused map pass', () => {
        expect(combined).toContain('For a focused map request add only the exact target and its missing ancestors.');
        expect(combined).toContain('never create T3 districts, streets, rooms, or sub-areas requested in target.brief during this pass');
    });

    test('directs the Lorebook Agent to establish concrete geography instead of hedging', () => {
        expect(combined).toContain('both chronicler and world-builder');
        expect(combined).toContain('never write meta placeholders like "bounds not yet established in lore"');
    });
});

describe('spatial reconciliation harness (mock LLM JSON drafts)', () => {
    test('Karrow Ford legacy campaign backfills T1 territories and keeps towns T2 / buildings T3', () => {
        const draft = {
            locations: [
                { label: 'Silt Crossing Reach', tier: 'T1', provisional: true, overview: 'Provisional river-valley territory around Karrow Ford.' },
                { label: 'Cindermouth Hills', tier: 'T1', provisional: false, overview: 'Porous tuff hills containing Grimlash Warrens.' },
                { label: 'Ninefold Moor', tier: 'T1', provisional: true, overview: 'Peat moor east of the Silt where the Ninefold Barrows stand.' },
                { id: 'LOC:847', tier: 'T2', parentId: '$record:0', provisional: false },
                { id: 'LOC:848', tier: 'T3', parentId: 'LOC:847', provisional: false },
                { id: 'LOC:849', tier: 'T2', parentId: '$record:1', provisional: false },
                { id: 'LOC:850', tier: 'T2', parentId: '$record:2', provisional: false },
                { id: 'LOC:861', tier: 'T3', parentId: 'LOC:850', provisional: false },
                { id: 'LOC:864', tier: 'T3', parentId: 'LOC:847', provisional: false },
                { id: 'LOC:995', tier: 'T3', parentId: 'LOC:847', provisional: false },
                { id: 'LOC:997', tier: 'T3', parentId: 'LOC:847', provisional: false },
            ],
            sites: [
                { id: 'LOC:847', state: 'visited', learned: 'Palisaded river town at the Silt crossing.' },
                { id: 'LOC:849', state: 'hidden', placement: { relativeTo: 'LOC:847', bearing: 'NW', distance: 22, unit: 'km' } },
                { id: 'LOC:850', state: 'visited', placement: { relativeTo: 'LOC:847', bearing: 'E', distance: 13, unit: 'km' }, learned: 'Nine turf-capped burial mounds east of the Silt.' },
            ],
            routes: [
                { from: 'LOC:847', to: 'LOC:850', name: 'East Tithe-Road', distance: 16, unit: 'km', known: true },
                { from: 'LOC:849', to: 'LOC:847', name: 'Downstream Silt Approach', distance: 29, unit: 'km', known: false },
            ],
            evidence: [],
            inferences: [],
            conflicts: [],
        };

        const prepared = prepareWorldChanges({ rows: karrowLegacyRows, world: null }, draft, 'Campaign Lore', true);
        const byId = new Map(prepared.preview.locations.map(row => [row.id, row]));

        expect(byId.get('$record:0')).toMatchObject({ tier: 'T1', parentId: null, provisional: true });
        expect(byId.get('$record:1')).toMatchObject({ tier: 'T1', parentId: null, provisional: false });
        expect(byId.get('$record:2')).toMatchObject({ tier: 'T1', parentId: null, provisional: true });

        expect(byId.get('LOC:847')).toMatchObject({ tier: 'T2', parentId: '$record:0' });
        expect(byId.get('LOC:849')).toMatchObject({ tier: 'T2', parentId: '$record:1' });
        expect(byId.get('LOC:850')).toMatchObject({ tier: 'T2', parentId: '$record:2' });

        for (const localityId of ['LOC:848', 'LOC:864', 'LOC:995', 'LOC:997']) {
            expect(byId.get(localityId)).toMatchObject({ tier: 'T3', parentId: 'LOC:847' });
        }
        expect(byId.get('LOC:861')).toMatchObject({ tier: 'T3', parentId: 'LOC:850' });

        expect(prepared.preview.sites.map(site => site.id).sort()).toEqual(['LOC:847', 'LOC:849', 'LOC:850']);
        expect(prepared.preview.routes).toHaveLength(2);
        expect(prepared.operations.filter(op => op.op === 'create')).toHaveLength(3);
        expect(prepared.operations.filter(op => op.op === 'patch' && op.id === 'LOC:847')[0].parentId).toBe('$created:0');
    });

    test('numeric tier fallback (1/2/3) works with backfilled T1s', () => {
        const draft = {
            locations: [
                { label: 'Silt Valley', tier: 1, provisional: true },
                { id: 'LOC:847', tier: 2, parentId: '$record:0', provisional: false },
                { id: 'LOC:997', tier: 3, parentId: 'LOC:847', provisional: false },
            ],
            sites: [{ id: 'LOC:847', state: 'visited' }],
            routes: [],
        };

        const prepared = prepareWorldChanges({ rows: [karrowLegacyRows[0], karrowLegacyRows[7]], world: null }, draft, 'Lore', true);
        expect(prepared.operations.map(op => op.extensions.locationTier)).toEqual(['T1', 'T2', 'T3']);
        expect(prepared.preview.sites.map(site => site.id)).toEqual(['LOC:847']);
    });

    test('deep T3 locality chain inherits its nearest T2 site without promoting rooms', () => {
        const rows = [
            { id: 'LOC:10', label: 'Alderhaven', parentId: null, tier: null, provisional: false },
            { id: 'LOC:11', label: 'Dock Ward', parentId: 'LOC:10', tier: null, provisional: false },
            { id: 'LOC:12', label: 'The Rusty Anchor', parentId: 'LOC:11', tier: null, provisional: false },
            { id: 'LOC:13', label: 'Smuggler Cellar', parentId: 'LOC:12', tier: null, provisional: false },
        ];
        const draft = {
            locations: [
                { label: 'Alder Coast', tier: 'T1', provisional: false },
                { id: 'LOC:10', tier: 'T2', parentId: '$record:0', provisional: false },
                { id: 'LOC:11', tier: 'T3', parentId: 'LOC:10', provisional: false },
                { id: 'LOC:12', tier: 'T3', parentId: 'LOC:11', provisional: false },
                { id: 'LOC:13', tier: 'T3', parentId: 'LOC:12', provisional: false },
            ],
            sites: [{ id: 'LOC:10', state: 'visited' }],
            routes: [],
        };

        const prepared = prepareWorldChanges({ rows, world: null }, draft, 'Lore', true);
        expect(prepared.preview.sites.map(site => site.id)).toEqual(['LOC:10']);
        expect(prepared.preview.locations.filter(row => row.tier === 'T3').map(row => row.id)).toEqual(['LOC:11', 'LOC:12', 'LOC:13']);
    });

    test('rejects broken drafts: empty sites, T3 under T1, route shorter than direct span, circular ancestry', () => {
        const baseRows = [karrowLegacyRows[0], karrowLegacyRows[2], karrowLegacyRows[7]];
        const missingSites = {
            locations: [
                { label: 'Valley', tier: 'T1', provisional: true },
                { id: 'LOC:847', tier: 'T2', parentId: '$record:0', provisional: false },
            ],
            sites: [],
            routes: [],
        };
        expect(() => prepareWorldChanges({ rows: [karrowLegacyRows[0]], world: null }, missingSites, 'Lore', true))
            .toThrow(/Missing placement for LOC:847/);

        const t3UnderT1 = {
            locations: [
                { label: 'Valley', tier: 'T1', provisional: true },
                { id: 'LOC:997', tier: 'T3', parentId: '$record:0', provisional: false },
            ],
            sites: [],
            routes: [],
        };
        expect(() => prepareWorldChanges({ rows: [karrowLegacyRows[7]], world: null }, t3UnderT1, 'Lore', true))
            .toThrow(/T3/);

        const shortRoute = {
            locations: [
                { label: 'Valley', tier: 'T1', provisional: true },
                { id: 'LOC:847', tier: 'T2', parentId: '$record:0', provisional: false },
                { id: 'LOC:849', tier: 'T2', parentId: '$record:0', provisional: false },
            ],
            sites: [
                { id: 'LOC:847', state: 'visited' },
                { id: 'LOC:849', state: 'hidden', placement: { relativeTo: 'LOC:847', bearing: 'N', distance: 10, unit: 'km' } },
            ],
            routes: [{ from: 'LOC:847', to: 'LOC:849', name: 'Impossible Path', distance: 5, unit: 'km', known: false }],
        };
        expect(() => prepareWorldChanges({ rows: [karrowLegacyRows[0], karrowLegacyRows[2]], world: null }, shortRoute, 'Lore', true))
            .toThrow(/shorter/);

        const cycle = {
            locations: [
                { id: 'LOC:847', tier: 'T1', parentId: 'LOC:997', provisional: false },
                { id: 'LOC:997', tier: 'T1', parentId: 'LOC:847', provisional: false },
            ],
            sites: [],
            routes: [],
        };
        expect(() => prepareWorldChanges({ rows: baseRows, world: null }, cycle, 'Lore', true))
            .toThrow(/circular/);
    });
});
