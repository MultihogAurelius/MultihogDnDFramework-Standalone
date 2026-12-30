import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { installWorld } from '../src/multihog/world-package.js';
import {
    exportCampaignWorld, importWorldLibrary,
    launchWorldLibrary, listWorldLibrary, renameWorldLibrary,
} from '../src/multihog/world-library.js';
import { SALT_BELOW } from '../public/scripts/multihog/world-package.js';
import { buildDiabloBootlegWorld } from '../public/scripts/multihog/world-library-package.js';
import { writeEntryFieldsVerbatim } from '../src/lorebooks/entity-fields.js';
import { applyJourneyArrivalToDocument, dueJourneysAt } from '../public/scripts/extensions/multihog/map-transit-lib.js';
import { formatCampaignTime } from '../src/multihog/campaign-time.js';

let root, directories, app, lore, chats, state;

function openRepositories() {
    app = new AppStateRepository(root);
    lore = new LorebookRepository(root);
    chats = new ChatStateRepository(directories, { reconcileProjections: false });
    state = new MultihogRepository(root);
}

function closeRepositories() {
    for (const repository of [state, chats, lore, app]) repository?.close();
}

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-roundtrip-'));
    directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
    openRepositories();
});

afterEach(() => {
    closeRepositories();
    fs.rmSync(root, { recursive: true, force: true });
});

function installSource(name = 'Roundtrip Source', world = SALT_BELOW) {
    return installWorld(chats, lore, { ownerKey: 'fixture', name, mutationId: `install-${name}`, world });
}

function setField(chatId, component, path, value, mutationId) {
    return state.commitComponent({
        scope: 'campaign', scopeId: chatId, component,
        expectedRevision: state.getComponent('campaign', chatId, component).revision,
        mutationId, operations: [{ type: 'set', path, value }],
    });
}

function exportSource(source, name = 'Roundtrip World') {
    return exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: name, mutationId: `export-${name}` });
}

function launch(saved, name = 'Restored Campaign') {
    return launchWorldLibrary({ app, chats, lore, worldId: saved.world.id, expectedWorldRevision: saved.world.revision,
        ownerKey: 'fixture', name, mutationId: `launch-${name}` });
}

test('reports incomplete hosted entrances and preserves explicit IDs through map edits and package round trips', () => {
    const world = buildDiabloBootlegWorld();
    const cathedral = world.locations.find(location => location.key === 'cathedral');
    cathedral.map.document.areas.reverse();
    const saved = importWorldLibrary(app, world, { mutationId: 'import-explicit-entrance' });
    expect(saved.warnings).toBeUndefined();
    const campaign = launch(saved);
    const stored = lore.listMaps({ scopeId: campaign.chatId }).find(map => map.label === cathedral.label);
    const cathedralId = stored.entryId;
    expect(stored.document.entranceAreaId).toBe('nave');
    expect(stored.document.areas[0].id).not.toBe('nave');
    const document = stored.document;
    document.areas.find(area => area.id === 'nave').name = 'Renamed Nave';
    lore.commitEntries({ scopeId: campaign.chatId, mutationId: 'rename-entrance',
        expectedBookRevisions: { [stored.book]: stored.bookRevision },
        operations: [{ op: 'setMap', id: cathedralId, document, hosting: {
            hostEntryId: stored.hostEntryId, hostAreaId: stored.hostAreaId,
        } }] });
    const exported = exportSource(campaign);
    const restored = launch(importWorldLibrary(app, exported.world, { mutationId: 'reimport-entrance' }), 'Second Campaign');
    closeRepositories();
    openRepositories();
    const copied = lore.listMaps({ scopeId: restored.chatId }).find(map => map.label === cathedral.label);
    expect(copied.document.entranceAreaId).toBe('nave');
    expect(copied.document.areas.find(area => area.id === 'nave').name).toBe('Renamed Nave');

    delete cathedral.map.document.entranceAreaId;
    world.locations.find(location => location.key === 'hell').map.document.entranceAreaId = 'stale';
    const incomplete = importWorldLibrary(app, world, { mutationId: 'import-incomplete-entrances' });
    expect(incomplete.warnings).toEqual([
        'Map cathedral has no entrance area ID.',
        'Map hell references missing entrance area stale.',
    ]);
    expect(incomplete.world.locations.find(location => location.key === 'hell').map.document.entranceAreaId).toBe('stale');
});

/** Remap restored IDs back to source keys using the inverse mapping. */
function inverseRemapGeography(restoredSpatial, inverseMapping) {
    const result = structuredClone(restoredSpatial);
    const remapRef = ref => (ref && inverseMapping.has(ref) ? inverseMapping.get(ref) : ref);
    const newTerritories = {};
    for (const [restoredKey, value] of Object.entries(result.territories || {})) {
        newTerritories[remapRef(restoredKey)] = value;
        if (value.placement?.relativeTo) value.placement.relativeTo = remapRef(value.placement.relativeTo);
    }
    result.territories = newTerritories;
    const newSites = {};
    for (const [restoredKey, value] of Object.entries(result.sites || {})) {
        newSites[remapRef(restoredKey)] = value;
        if (value.placement?.relativeTo) value.placement.relativeTo = remapRef(value.placement.relativeTo);
    }
    result.sites = newSites;
    result.routes = (result.routes || []).map(route => ({
        ...route, from: remapRef(route.from), to: remapRef(route.to),
    }));
    delete result.worldId; // each copy receives a fresh worldId
    return result;
}

/** Remap restored journey site references back to source keys. */
function inverseRemapJourneys(journeys, inverseMapping) {
    const remapRef = ref => (ref && inverseMapping.has(ref) ? inverseMapping.get(ref) : ref);
    return (journeys || []).map(j => ({
        ...j, fromSiteId: remapRef(j.fromSiteId), toSiteId: remapRef(j.toSiteId),
    }));
}

/** Remap restored scheduler site-keyed maps back to source keys. */
function inverseRemapScheduler(scheduler, inverseMapping) {
    const remapRef = ref => (ref && inverseMapping.has(ref) ? inverseMapping.get(ref) : ref);
    const result = structuredClone(scheduler || {});
    for (const field of ['mapEvolutionLastFiredBySite', 'mapEvolutionNextDueBySite', 'mapEvolutionIntervalHoursBySite']) {
        if (result[field] && typeof result[field] === 'object') {
            const remapped = {};
            for (const [key, value] of Object.entries(result[field])) remapped[remapRef(key)] = value;
            result[field] = remapped;
        }
    }
    return result;
}

/** Remap restored worldInstructions site keys back to source keys. */
function inverseRemapWorldInstructions(instructions, inverseMapping) {
    const remapRef = ref => (ref && inverseMapping.has(ref) ? inverseMapping.get(ref) : ref);
    const result = structuredClone(instructions || {});
    if (result.sites && typeof result.sites === 'object') {
        const remapped = {};
        for (const [key, value] of Object.entries(result.sites)) remapped[remapRef(key)] = value;
        result.sites = remapped;
    }
    return result;
}

test('full-fidelity round-trip: export, fresh-scope install, reopen, compare, advance, retry', () => {
    // ── Step 1: Seed the source campaign with a rich world ────────────────────
    const source = installSource('Roundtrip Source');
    const sourceChatId = source.chatId;

    const initialScope = lore.getScopeState(sourceChatId);
    const initialRoute = structuredClone(initialScope.value.spatial.routes[0]);
    const originalTerritoryId = Object.keys(initialScope.value.spatial.territories)[0];

    // ── Step 2: Add a second overlapping territory (T1) ───────────────────────
    const territoryResult = lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-overlapping-territory',
        expectedScopeRevision: initialScope.revision,
        operations: [
            { op: 'create', category: 'LOC', book: `World ${sourceChatId}`, label: 'The Ashen Marches',
                keys: ['Ashen Marches'], extensions: { locationTier: 'T1', provisionalName: false } },
        ],
        geography: {
            territories: [
                { id: '$created:0', radius: 25, unit: 'km', state: 'located',
                    placement: { relativeTo: originalTerritoryId, bearing: 'E', distance: 8, unit: 'km' } },
            ],
        },
    });
    const overlappingTerritoryId = territoryResult.created[0].id;

    // ── Step 3: Add a T3 interior under the hamlet (T2) ───────────────────────
    const hamletId = source.ids.hamlet;
    const t3Result = lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-t3-interior',
        operations: [
            { op: 'create', category: 'LOC', book: `World ${sourceChatId}`, label: 'The Flooded Cellar',
                keys: ['Flooded Cellar'], parentId: hamletId,
                extensions: { locationTier: 'T3', provisionalName: false },
                fields: [{ key: 'Overview', value: 'A T3 interior beneath the hamlet square.' }] },
        ],
    });
    const t3InteriorId = t3Result.created[0].id;

    // ── Step 4: Create a burned inn (T2 with burn-damaged map) ────────────────
    const scopeBeforeBurnedInn = lore.getScopeState(sourceChatId);
    const burnedInnResult = lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-burned-inn',
        expectedScopeRevision: scopeBeforeBurnedInn.revision,
        operations: [
            { op: 'create', category: 'LOC', book: `World ${sourceChatId}`, label: 'The Burned Inn',
                keys: ['Burned Inn'], parentId: overlappingTerritoryId,
                extensions: { locationTier: 'T2', provisionalName: false },
                fields: [{ key: 'Overview', value: 'A charred ruin where travelers once stayed.' }] },
        ],
        geography: {
            sites: [
                { id: '$created:0', state: 'known',
                    placement: { relativeTo: overlappingTerritoryId, bearing: 'NE', distance: 5, unit: 'km' } },
            ],
        },
    });
    const burnedInnId = burnedInnResult.created[0].id;

    const burnedInnMap = {
        version: 3, kind: 'SETTLEMENT', site: 'The Burned Inn',
        areas: [
            { id: 'burned-common-room', name: 'Burned Common Room', geometry: ['Charred beams hang from the ceiling.'],
                knowledge: 'UNREVEALED', connections: [{ to: 'burned-kitchen', state: 'OPEN', detail: '' }] },
            { id: 'burned-kitchen', name: 'Burned Kitchen', geometry: ['Ash covers the cold hearth.'],
                knowledge: 'UNREVEALED', connections: [{ to: 'burned-common-room', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'charred-table', kind: 'OBJECT', name: 'Charred Table', location: 'burned-common-room',
                state: 'DESTROYED', knowledge: 'UNREVEALED', detail: 'Only the iron legs remain.' },
            { id: 'ash-pile', kind: 'OBJECT', name: 'Ash Pile', location: 'burned-kitchen',
                state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Nothing of value remains.' },
        ],
    };
    lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'set-burned-inn-map',
        operations: [
            { op: 'setmap', id: burnedInnId, document: burnedInnMap, operationIds: [] },
        ],
    });

    // ── Step 5: Add duplicate place names (two T2 sites with same label) ──────
    const scopeBeforeDupTerritory = lore.getScopeState(sourceChatId);
    const duplicateTerritoryResult = lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-duplicate-territory',
        expectedScopeRevision: scopeBeforeDupTerritory.revision,
        operations: [
            { op: 'create', category: 'LOC', book: `World ${sourceChatId}`, label: 'The Northern Reaches',
                keys: ['Northern Reaches'], extensions: { locationTier: 'T1', provisionalName: false } },
        ],
        geography: {
            territories: [
                { id: '$created:0', radius: 20, unit: 'km', state: 'hidden',
                    placement: { relativeTo: originalTerritoryId, bearing: 'N', distance: 30, unit: 'km' } },
            ],
        },
    });
    const duplicateTerritoryId = duplicateTerritoryResult.created[0].id;

    const scopeBeforeDup1 = lore.getScopeState(sourceChatId);
    lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-duplicate-1',
        expectedScopeRevision: scopeBeforeDup1.revision,
        operations: [
            { op: 'create', category: 'LOC', book: `World ${sourceChatId}`, label: 'Crossroads',
                keys: ['Crossroads'], parentId: overlappingTerritoryId,
                extensions: { locationTier: 'T2', provisionalName: false } },
        ],
        geography: {
            sites: [{ id: '$created:0', state: 'known',
                placement: { relativeTo: overlappingTerritoryId, bearing: 'SE', distance: 10, unit: 'km' } }],
        },
    });

    const scopeBeforeDup2 = lore.getScopeState(sourceChatId);
    lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-duplicate-2',
        expectedScopeRevision: scopeBeforeDup2.revision,
        operations: [
            { op: 'create', category: 'LOC', book: `World ${sourceChatId}`, label: 'Crossroads',
                keys: ['Crossroads'], parentId: duplicateTerritoryId,
                extensions: { locationTier: 'T2', provisionalName: false } },
        ],
        geography: {
            sites: [{ id: '$created:0', state: 'hidden',
                placement: { relativeTo: duplicateTerritoryId, bearing: 'E', distance: 8, unit: 'km' } }],
        },
    });

    // ── Step 6: Add a hidden road (route with known: false) ───────────────────
    const scopeBeforeHiddenRoad = lore.getScopeState(sourceChatId);
    lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-hidden-road',
        expectedScopeRevision: scopeBeforeHiddenRoad.revision,
        manualWorld: true,
        operations: [],
        geography: {
            routes: [{
                from: hamletId, to: burnedInnId, name: 'The Hidden Path',
                distance: 100, known: false, unit: 'km',
                bends: [{ bearing: 'NW', distance: 3, unit: 'km' }],
            }],
        },
    });

    // ── Step 7: Bend the existing route and add bends ─────────────────────────
    const scopeBeforeBend = lore.getScopeState(sourceChatId);
    lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'bend-main-route',
        expectedScopeRevision: scopeBeforeBend.revision,
        manualWorld: true,
        operations: [],
        geography: {
            routes: [{
                id: initialRoute.id,
                bends: [{ bearing: 'NE', distance: 2, unit: 'km' }, { bearing: 'E', distance: 1, unit: 'km' }],
                distance: initialRoute.distance + 5,
            }],
        },
    });
    const scopeAfterBend = lore.getScopeState(sourceChatId);
    const bentRoute = scopeAfterBend.value.spatial.routes.find(r => r.id === initialRoute.id);

    // ── Step 8: Set up the campaign clock and journeys ────────────────────────
    const currentTimeMinutes = 3 * 1440 + 9 * 60; // Day 4, 09:00
    const currentTimeLabel = formatCampaignTime(state.database, sourceChatId, currentTimeMinutes);
    setField(sourceChatId, 'tracker', 'currentMemo',
        `[TIME]\nCurrent Time: ${currentTimeLabel}\n[/TIME]\nPrivate player note about the party.`,
        'set-clock');
    setField(sourceChatId, 'tracker', 'quests',
        [{ title: 'Private party quest', objective: 'Do not export this.' }],
        'set-quests');

    const departedAtMinutes = 3 * 1440 + 6 * 60; // Day 4, 06:00
    const caravanArrivesAtMinutes = 3 * 1440 + 14 * 60; // Day 4, 14:00
    const travelerDepartedAtMinutes = 3 * 1440 + 5 * 60 - 45; // Day 4, 04:15 (delayed)
    const travelerArrivesAtMinutes = 3 * 1440 + 16 * 60 + 45; // Day 4, 16:45

    const makeJourney = (id, entityId, fromSiteId, toSiteId, entryAreaId, name) => ({
        id, status: 'in_transit', departureOperationId: `depart-${id}`, arrivalOperationId: '',
        fromSiteId, toSiteId, connectionKind: 'route', routeId: bentRoute.id, distanceKm: bentRoute.distance,
        entryAreaId, departedAtMinutes, departedAtLabel: '06:00, Day 4', travelMinutes: caravanArrivesAtMinutes - departedAtMinutes,
        arrivesAtMinutes: caravanArrivesAtMinutes, arrivesAtLabel: '14:00, Day 4', startProgress: 0.5, entityId,
        checkedJourneyIds: ['checked-crossing'],
        payload: {
            carrier: { id: `carrier-${id}`, entity_id: entityId, kind: 'GROUP', name, location: entryAreaId,
                state: 'ACTIVE', knowledge: 'KNOWN', count: 2, detail: 'World-owned carrier.' },
            cargo: [{ id: `cargo-${id}`, entity_id: `cargo-entity-${id}`, kind: 'OBJECT', name: 'Salt cargo',
                location: `carrier-${id}`, state: 'INTACT', knowledge: 'KNOWN', count: 20, detail: 'Sealed cargo.' }],
        },
        handoff: { observable: `${name} is on the road.`, actorIntent: 'Deliver cargo.', sourceThreadIds: ['private-thread'] },
    });

    const journeys = [
        makeJourney('caravan', 'caravan-entity', bentRoute.from, bentRoute.to, bentRoute.fromAreaId, 'Salt caravan'),
        makeJourney('delayed-traveler', 'traveler-entity', bentRoute.to, bentRoute.from, bentRoute.toAreaId, 'Delayed traveler'),
    ];
    journeys[1].departedAtMinutes = travelerDepartedAtMinutes;
    journeys[1].arrivesAtMinutes = travelerArrivesAtMinutes;
    journeys[1].travelMinutes = travelerArrivesAtMinutes - travelerDepartedAtMinutes;
    journeys[1].delayMinutes = 45;

    setField(sourceChatId, 'map', 'mapEvolutionJourneys', journeys, 'set-journeys');

    // ── Step 9: Add player-specific chronicle (should NOT be exported) ────────
    lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-chronicle',
        operations: [
            { op: 'replace', id: hamletId, content: 'Day 99: the protagonist burned the inn. The party fled in fear.' },
        ],
    });

    // Add unknown map fields to the hamlet
    const hamletMap = lore.getMap(hamletId);
    const mapDocument = hamletMap.document;
    mapDocument.extensionDocument = { future: true, unknownField: 'preserve-me' };
    mapDocument.areas[0].extensionArea = 'keep-area';
    mapDocument.areas[0].connections[0].extensionConnection = 'keep-connection';
    mapDocument.assets[0].extensionAsset = 'keep-asset';
    lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'add-unknown-map-fields',
        operations: [
            { op: 'setMap', id: hamletId, document: mapDocument, operationIds: [] },
        ],
    });

    // Add permanent fields verbatim (with whitespace to test fidelity)
    state.database.exec('BEGIN IMMEDIATE');
    try {
        lore.withTransaction(state.database, view => {
            const row = state.database.prepare('SELECT id FROM entries WHERE public_id=?').get(hamletId);
            writeEntryFieldsVerbatim(state.database, row.id, [
                { key: 'Overview', value: '  Permanent text stays verbatim.  ' },
                { key: 'UnknownField', value: 'Unknown field value' },
            ]);
        });
        state.database.exec('COMMIT');
    } catch (error) {
        state.database.exec('ROLLBACK');
        throw error;
    }

    // ── Step 10: Create an unrelated campaign ─────────────────────────────────
    const unrelated = chats.createChat({
        kind: 'character', ownerKey: 'fixture', name: 'Unrelated Campaign',
        mutationId: 'create-unrelated',
        messages: [{ is_user: true, mes: 'This is an unrelated conversation.' }],
    });
    const unrelatedWorld = installWorld(chats, lore, {
        ownerKey: 'fixture', name: 'Unrelated World Campaign', mutationId: 'install-unrelated', world: SALT_BELOW,
    });

    // ── Step 11: Capture source journeys before export ────────────────────────
    const sourceJourneysBefore = state.getComponent('campaign', sourceChatId, 'map').value.mapEvolutionJourneys;

    // ── Step 12: Export the world ─────────────────────────────────────────────
    const saved = exportSource(source, 'Full Fidelity Roundtrip');

    // Verify the export contains the expected structure
    expect(saved.world.format).toBe('multihog-world-library');
    expect(saved.world.id).not.toBe(sourceChatId);
    expect(saved.world.locations.length).toBeGreaterThanOrEqual(6);
    expect(Object.keys(saved.world.geography.territories).length).toBeGreaterThanOrEqual(3);
    expect(Object.keys(saved.world.geography.sites).length).toBeGreaterThanOrEqual(7);
    expect(saved.world.geography.routes.length).toBeGreaterThanOrEqual(2);
    expect(saved.world.simulation.map.mapEvolutionJourneys).toHaveLength(2);
    expect(saved.world.simulation.clock.minutes).toBe(currentTimeMinutes);

    // Verify NO campaign history or unrelated data crossed the boundary
    const exportedJson = JSON.stringify(saved.world);
    expect(exportedJson).not.toContain('Day 99');
    expect(exportedJson).not.toContain('protagonist burned');
    expect(exportedJson).not.toContain('Private player note');
    expect(exportedJson).not.toContain('Private party quest');
    expect(exportedJson).not.toContain('private-thread');
    expect(exportedJson).not.toContain('Unrelated Campaign');
    expect(exportedJson).not.toContain('unrelated conversation');

    // Verify permanent fields are preserved verbatim
    const hamletLocation = saved.world.locations.find(loc => loc.key === hamletId);
    expect(hamletLocation).toBeDefined();
    expect(hamletLocation.fields.find(f => f.key === 'Overview').value).toBe('  Permanent text stays verbatim.  ');
    expect(hamletLocation.fields.find(f => f.key === 'UnknownField').value).toBe('Unknown field value');

    // Verify unknown map fields are preserved
    expect(hamletLocation.map.document.extensionDocument).toEqual({ future: true, unknownField: 'preserve-me' });
    expect(hamletLocation.map.document.areas[0].extensionArea).toBe('keep-area');
    expect(hamletLocation.map.document.areas[0].connections[0].extensionConnection).toBe('keep-connection');
    expect(hamletLocation.map.document.assets[0].extensionAsset).toBe('keep-asset');

    // Verify hidden road is exported with known: false
    const hiddenRoad = saved.world.geography.routes.find(r => r.name === 'The Hidden Path');
    expect(hiddenRoad).toBeDefined();
    expect(hiddenRoad.known).toBe(false);
    expect(hiddenRoad.bends).toEqual([{ bearing: 'NW', distance: 3, unit: 'km' }]);

    // Verify bent route is exported with bends
    const exportedBentRoute = saved.world.geography.routes.find(r => r.id === bentRoute.id);
    expect(exportedBentRoute.bends).toEqual([
        { bearing: 'NE', distance: 2, unit: 'km' },
        { bearing: 'E', distance: 1, unit: 'km' },
    ]);

    // Verify duplicate place names are both present
    expect(saved.world.locations.filter(loc => loc.label === 'Crossroads')).toHaveLength(2);

    // Verify T3 interior is present
    const t3Location = saved.world.locations.find(loc => loc.key === t3InteriorId);
    expect(t3Location).toBeDefined();
    expect(t3Location.extra.extensions.locationTier).toBe('T3');
    expect(t3Location.parentKey).toBe(hamletId);

    // Verify burned inn is present
    const burnedInnLocation = saved.world.locations.find(loc => loc.key === burnedInnId);
    expect(burnedInnLocation).toBeDefined();
    expect(burnedInnLocation.map.document.areas[0].name).toBe('Burned Common Room');

    // ── Step 13: Install into a fresh scope (launch) ──────────────────────────
    const restored = launch(saved, 'Restored Roundtrip Campaign');
    const restoredChatId = restored.chatId;
    expect(restoredChatId).not.toBe(sourceChatId);
    expect(restoredChatId).not.toBe(unrelated.chatId);
    expect(restoredChatId).not.toBe(unrelatedWorld.chatId);

    // ── Step 14: Close and reopen all repositories ────────────────────────────
    closeRepositories();
    openRepositories();

    // ── Step 15: Build ID mapping from saved.world.locations order → restored entries ordered by uid ──
    const restoredBookName = `World ${restoredChatId}`;
    const restoredRows = state.database.prepare(`
        SELECT e.public_id, e.uid, e.label, p.public_id as parent_public_id
        FROM entries e
        JOIN lorebooks b ON b.id = e.lorebook_id
        LEFT JOIN entries p ON p.id = e.parent_id
        WHERE b.name = ? AND e.category = 'LOC'
        ORDER BY e.uid
    `).all(restoredBookName);

    // Verify lengths match and labels align index-by-index
    expect(restoredRows).toHaveLength(saved.world.locations.length);
    const forwardMapping = new Map();  // source key → restored public ID
    const inverseMapping = new Map();  // restored public ID → source key
    for (let i = 0; i < saved.world.locations.length; i++) {
        const savedLoc = saved.world.locations[i];
        const restoredRow = restoredRows[i];
        expect(restoredRow.label).toBe(savedLoc.label);
        forwardMapping.set(savedLoc.key, restoredRow.public_id);
        inverseMapping.set(restoredRow.public_id, savedLoc.key);
    }

    // ── Step 16: Compare restored geography to saved.world.geography (inverse remapped) ──
    const restoredScope = lore.getScopeState(restoredChatId);
    const restoredSpatial = restoredScope.value.spatial;
    const restoredGeographyInverse = inverseRemapGeography(restoredSpatial, inverseMapping);
    const savedGeographyNormalised = structuredClone(saved.world.geography);
    delete savedGeographyNormalised.worldId;
    expect(restoredGeographyInverse).toEqual(savedGeographyNormalised);

    // ── Step 17: Compare restored simulation to saved.world.simulation (inverse remapped) ──
    const restoredMapComponent = state.getComponent('campaign', restoredChatId, 'map').value;
    const restoredSchedulerComponent = state.getComponent('campaign', restoredChatId, 'scheduler').value;
    const restoredConfigComponent = state.getComponent('campaign', restoredChatId, 'campaign-config').value;

    const restoredJourneysInverse = inverseRemapJourneys(restoredMapComponent.mapEvolutionJourneys, inverseMapping);
    expect(restoredJourneysInverse).toEqual(saved.world.simulation.map.mapEvolutionJourneys);

    const restoredSchedulerInverse = inverseRemapScheduler(restoredSchedulerComponent, inverseMapping);
    // Only compare the fields that were exported (SCHEDULER_FIELDS subset)
    const exportedSchedulerKeys = Object.keys(saved.world.simulation.scheduler);
    for (const key of exportedSchedulerKeys) {
        expect(restoredSchedulerInverse[key]).toEqual(saved.world.simulation.scheduler[key]);
    }

    const restoredConfigInverse = {
        worldInstructions: inverseRemapWorldInstructions(restoredConfigComponent.worldInstructions, inverseMapping),
    };
    expect(restoredConfigInverse.worldInstructions).toEqual(saved.world.simulation.campaignConfig.worldInstructions);

    // Clock is restored into the tracker
    const restoredTracker = state.getComponent('campaign', restoredChatId, 'tracker').value;
    expect(restoredTracker.currentMemo).toContain(saved.world.simulation.clock.label);
    expect(restoredTracker.currentMemo).not.toContain('Private player note');
    expect(restoredTracker.quests).toBeUndefined();

    // ── Step 18: Compare restored locations to saved.world.locations (inverse remapped) ──
    for (let i = 0; i < saved.world.locations.length; i++) {
        const savedLoc = saved.world.locations[i];
        const restoredRow = restoredRows[i];
        const restoredEntry = lore.readEntries([restoredRow.public_id])[0];

        expect(restoredEntry.entry.comment).toBe(savedLoc.label);
        expect(restoredEntry.entry.content).toBe(''); // chronicle stays behind
        expect(restoredEntry.fields).toEqual(savedLoc.fields);
        expect(restoredEntry.entry.key).toEqual(savedLoc.keywords.primary);
        expect(restoredEntry.entry.keysecondary).toEqual(savedLoc.keywords.secondary);
        const restoredExtra = { ...restoredEntry.entry };
        for (const key of ['uid', 'key', 'keysecondary', 'comment', 'content', 'fields']) delete restoredExtra[key];
        restoredExtra.extensions = { ...restoredExtra.extensions };
        delete restoredExtra.extensions.multihogStableId;
        expect(restoredExtra).toEqual(savedLoc.extra);

        // Parent relationship (inverse remapped)
        const restoredParentSourceKey = restoredEntry.parentId ? inverseMapping.get(restoredEntry.parentId) : null;
        expect(restoredParentSourceKey).toBe(savedLoc.parentKey ?? null);

        // Map document comparison, including the no-map case.
        const restoredMap = lore.getMap(restoredRow.public_id)?.document || null;
        expect(restoredMap).toEqual(savedLoc.map?.document ?? null);
        expect(restoredMap?.playerMemory).toBeUndefined();
        expect(restoredEntry.hasMap).toBe(Boolean(savedLoc.map));
    }

    // ── Step 19: Verify journey endpoints are correctly remapped in restored state ──
    const restoredJourneys = restoredMapComponent.mapEvolutionJourneys;
    expect(restoredJourneys).toHaveLength(2);
    const restoredCaravan = restoredJourneys.find(j => j.id === 'caravan');
    const restoredTraveler = restoredJourneys.find(j => j.id === 'delayed-traveler');
    expect(restoredCaravan).toBeDefined();
    expect(restoredTraveler).toBeDefined();

    expect(restoredCaravan.fromSiteId).toBe(forwardMapping.get(bentRoute.from));
    expect(restoredCaravan.toSiteId).toBe(forwardMapping.get(bentRoute.to));
    expect(restoredTraveler.fromSiteId).toBe(forwardMapping.get(bentRoute.to));
    expect(restoredTraveler.toSiteId).toBe(forwardMapping.get(bentRoute.from));

    // Verify journey timing is preserved
    expect(restoredCaravan.departedAtMinutes).toBe(departedAtMinutes);
    expect(restoredCaravan.arrivesAtMinutes).toBe(caravanArrivesAtMinutes);
    expect(restoredCaravan.travelMinutes).toBe(caravanArrivesAtMinutes - departedAtMinutes);
    expect(restoredCaravan.startProgress).toBe(0.5);
    expect(restoredTraveler.delayMinutes).toBe(45);

    // Verify remaining travel time is identical for source and restored copies
    const sourceRemainingMinutes = sourceJourneysBefore.find(j => j.id === 'caravan').arrivesAtMinutes - currentTimeMinutes;
    const restoredRemainingMinutes = restoredCaravan.arrivesAtMinutes - currentTimeMinutes;
    expect(restoredRemainingMinutes).toBe(sourceRemainingMinutes);

    // Verify cargo is intact and knowledge is sanitized
    expect(restoredCaravan.payload.cargo).toHaveLength(1);
    expect(restoredCaravan.payload.cargo[0].count).toBe(20);
    expect(restoredCaravan.payload.cargo[0].state).toBe('INTACT');
    expect(restoredCaravan.payload.cargo[0].knowledge).toBe('UNREVEALED');

    // Verify handoff sourceThreadIds are stripped
    expect(restoredCaravan.handoff.sourceThreadIds).toBeUndefined();

    // ── Step 20: Verify no chronicle or unrelated data crossed into the restored scope ──
    const restoredEntryIds = state.database.prepare(
        'SELECT e.public_id FROM entries e JOIN lorebooks b ON b.id = e.lorebook_id WHERE b.name = ?',
    ).all(restoredBookName).map(row => row.public_id);
    const restoredEntries = lore.readEntries(restoredEntryIds);
    for (const entry of restoredEntries) {
        const json = JSON.stringify(entry);
        expect(json).not.toContain('Day 99');
        expect(json).not.toContain('protagonist burned');
        expect(json).not.toContain('Private player note');
        expect(json).not.toContain('Private party quest');
        expect(json).not.toContain('unrelated conversation');
    }

    // ── Step 21: Advance both source and restored copies under equivalent inputs ──
    const arrivalTimeMinutes = caravanArrivesAtMinutes;
    const arrivalTimeLabel = formatCampaignTime(state.database, sourceChatId, arrivalTimeMinutes);

    // Check due journeys at arrival time (source uses bentRoute.to, restored uses its remapped ID)
    const sourceDueAtArrival = dueJourneysAt(sourceJourneysBefore, arrivalTimeMinutes, {
        siteIds: [bentRoute.to],
    });
    const restoredDueAtArrival = dueJourneysAt(restoredJourneys, arrivalTimeMinutes, {
        siteIds: [restoredCaravan.toSiteId],
    });
    expect(sourceDueAtArrival.map(j => j.id)).toEqual(['caravan']);
    expect(restoredDueAtArrival.map(j => j.id)).toEqual(['caravan']);

    // Apply arrival to both source and restored destination maps
    const sourceDestinationMap = lore.getMap(bentRoute.to).document;
    const restoredDestinationMap = lore.getMap(restoredCaravan.toSiteId).document;

    const sourceArrival = applyJourneyArrivalToDocument(sourceDestinationMap, sourceJourneysBefore.find(j => j.id === 'caravan'), {
        currentTime: arrivalTimeLabel,
    });
    const restoredArrival = applyJourneyArrivalToDocument(restoredDestinationMap, restoredCaravan, {
        currentTime: arrivalTimeLabel,
    });

    expect(sourceArrival.ok).toBe(true);
    expect(restoredArrival.ok).toBe(true);
    expect(sourceArrival.alreadyApplied).not.toBe(true);
    expect(restoredArrival.alreadyApplied).not.toBe(true);

    // Verify exactly one arrival of the carrier entity
    expect(sourceArrival.document.assets.filter(a => a.entity_id === 'caravan-entity')).toHaveLength(1);
    expect(restoredArrival.document.assets.filter(a => a.entity_id === 'caravan-entity')).toHaveLength(1);

    // Verify cargo arrived intact
    const sourceArrivedCargo = sourceArrival.document.assets.filter(a => a.entity_id === 'cargo-entity-caravan');
    const restoredArrivedCargo = restoredArrival.document.assets.filter(a => a.entity_id === 'cargo-entity-caravan');
    expect(sourceArrivedCargo).toHaveLength(1);
    expect(restoredArrivedCargo).toHaveLength(1);
    expect(sourceArrivedCargo[0].count).toBe(20);
    expect(restoredArrivedCargo[0].count).toBe(20);
    expect(sourceArrivedCargo[0].state).toBe('INTACT');
    expect(restoredArrivedCargo[0].state).toBe('INTACT');

    // Retry the arrival - should be idempotent
    const sourceRetry = applyJourneyArrivalToDocument(sourceArrival.document, sourceJourneysBefore.find(j => j.id === 'caravan'), {
        currentTime: arrivalTimeLabel,
    });
    const restoredRetry = applyJourneyArrivalToDocument(restoredArrival.document, restoredCaravan, {
        currentTime: arrivalTimeLabel,
    });

    expect(sourceRetry.alreadyApplied).toBe(true);
    expect(restoredRetry.alreadyApplied).toBe(true);

    // Verify counts didn't change on retry
    expect(sourceRetry.document.assets.filter(a => a.entity_id === 'caravan-entity')).toHaveLength(1);
    expect(restoredRetry.document.assets.filter(a => a.entity_id === 'caravan-entity')).toHaveLength(1);

    // ── Step 22: Revision conflict check ──────────────────────────────────────
    // saved.world.revision is the current stored revision; +1 is stale/future and must conflict
    expect(() => renameWorldLibrary(app, saved.world.id, {
        title: 'Stale Rename', expectedRevision: saved.world.revision + 1, mutationId: 'stale-rename',
    })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));

    // ── Step 23: Independent edit check ───────────────────────────────────────
    // Edit the source campaign's map and verify the restored copy is unchanged
    const sourceMapBefore = lore.getMap(bentRoute.to).document;
    const modifiedSourceMap = structuredClone(sourceMapBefore);
    modifiedSourceMap.areas[0].name = 'Modified Source Area';
    lore.commitEntries({
        scopeId: sourceChatId,
        mutationId: 'modify-source-map',
        operations: [
            { op: 'setMap', id: bentRoute.to, document: modifiedSourceMap, operationIds: [] },
        ],
    });
    const restoredMapAfterSourceEdit = lore.getMap(restoredCaravan.toSiteId).document;
    expect(restoredMapAfterSourceEdit.areas[0].name).not.toBe('Modified Source Area');
    expect(restoredMapAfterSourceEdit.areas[0].name).toBe(sourceDestinationMap.areas[0].name);

    // Edit the restored copy and verify the source is unchanged
    const restoredMapBefore = lore.getMap(restoredCaravan.toSiteId).document;
    const modifiedRestoredMap = structuredClone(restoredMapBefore);
    modifiedRestoredMap.areas[0].name = 'Modified Restored Area';
    lore.commitEntries({
        scopeId: restoredChatId,
        mutationId: 'modify-restored-map',
        operations: [
            { op: 'setMap', id: restoredCaravan.toSiteId, document: modifiedRestoredMap, operationIds: [] },
        ],
    });
    const sourceMapAfterRestoredEdit = lore.getMap(bentRoute.to).document;
    expect(sourceMapAfterRestoredEdit.areas[0].name).toBe('Modified Source Area');
    expect(sourceMapAfterRestoredEdit.areas[0].name).not.toBe('Modified Restored Area');

    // ── Step 24: Repeated import request (idempotency) ────────────────────────
    const importRequest = { title: 'Repeated Import', mutationId: 'repeated-import' };
    const firstImport = importWorldLibrary(app, saved.world, importRequest);
    const secondImport = importWorldLibrary(app, saved.world, importRequest);
    expect(secondImport.world.id).toBe(firstImport.world.id);
    expect(secondImport.idempotent).toBe(true);
    expect(listWorldLibrary(app).filter(w => w.title === 'Repeated Import')).toHaveLength(1);
});
