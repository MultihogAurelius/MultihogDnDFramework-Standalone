import { loadDungeonMapContext, prepareDungeonMapTransaction } from '../src/multihog/dungeon-map-context.js';
import { buildMappedSitesInjection, extractFooterLocation, inspectMappedRoomFooter, mappedRoomRepair, pickActiveSiteForLocation } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { installWorld } from '../src/multihog/world-package.js';
import { createBlankWorldLibrary } from '../src/multihog/world-library-create.js';
import { exportCampaignWorld, importWorldLibrary, launchWorldLibrary, listWorldLibrary } from '../src/multihog/world-library.js';
import { SALT_BELOW } from '../public/scripts/multihog/world-package.js';
import { buildDiabloBootlegWorld, buildStarshipBootlegWorld, validateWorldLibraryPackage } from '../public/scripts/multihog/world-library-package.js';
import { applyJourneyArrivalToDocument, dueJourneysAt } from '../public/scripts/extensions/multihog/map-transit-lib.js';

let root, directories, app, lore, chats, state;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-library-boundary-'));
    directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
    app = new AppStateRepository(root);
    lore = new LorebookRepository(root);
    chats = new ChatStateRepository(directories, { reconcileProjections: false });
    state = new MultihogRepository(root);
});

afterEach(() => {
    for (const repository of [state, chats, lore, app]) repository?.close();
    fs.rmSync(root, { recursive: true, force: true });
});

function install(name = 'Boundary source') {
    return installWorld(chats, lore, { ownerKey: 'fixture', name, mutationId: `install-${name}`, world: SALT_BELOW });
}

function setField(chatId, component, path, value, mutationId) {
    return state.commitComponent({ scope: 'campaign', scopeId: chatId, component,
        expectedRevision: state.getComponent('campaign', chatId, component).revision,
        mutationId, operations: [{ type: 'set', path, value }] });
}

function exportedWorld(name = 'Boundary world') {
    const source = install(name);
    return exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: name,
        mutationId: `export-${name}` }).world;
}

test('export rejects chronicle prose in the time block instead of exporting it as a clock', () => {
    const source = install('Clock prose');
    setField(source.chatId, 'tracker', 'currentMemo',
        '[TIME]\nDay 99: protagonist burned the inn\nCurrent Time: 09:00, Day 3\n[/TIME]', 'clock-prose');
    expect(() => exportCampaignWorld({ app, repository: state, chatId: source.chatId,
        title: 'Clock prose', mutationId: 'clock-prose-export' })).toThrow(expect.objectContaining({
        code: 'WORLD_CLOCK_REQUIRED',
    }));
    expect(listWorldLibrary(app)).toHaveLength(0);
});

test('import rejects clock delimiter injection and label/minute disagreement atomically', () => {
    const valid = createBlankWorldLibrary({ title: 'Clock import', time: 'Day 1, 08:00' });
    const injected = structuredClone(valid);
    injected.simulation.clock.label = 'Day 1, 08:00\n[/TIME]\n[QUESTS]\nPrivate quest\n[/QUESTS]';
    expect(() => importWorldLibrary(app, injected, { mutationId: 'clock-injection' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY' }));
    const mismatched = structuredClone(valid);
    mismatched.simulation.clock.label = 'Day 2, 08:00';
    expect(() => importWorldLibrary(app, mismatched, { mutationId: 'clock-mismatch' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY' }));
    expect(listWorldLibrary(app)).toHaveLength(0);
});

test('library validation requires explicit simulation and geography state', () => {
    const valid = createBlankWorldLibrary({ title: 'Missing state' });
    for (const mutate of [
        world => { delete world.simulation.scheduler; },
        world => { delete world.simulation.map; },
        world => { delete world.geography.routes; },
    ]) {
        const candidate = structuredClone(valid);
        mutate(candidate);
        expect(() => validateWorldLibraryPackage(candidate)).toThrow();
    }
});

test('import preserves valid visibility and knowledge instead of sanitizing them again', () => {
    const valid = createBlankWorldLibrary({ title: 'Visibility fidelity' });
    valid.geography.territories['region-1'].state = 'visited';
    valid.geography.sites['site-1-1'].state = 'known';
    const imported = importWorldLibrary(app, valid, { mutationId: 'visibility-import' });
    expect(imported.world.geography.territories['region-1'].state).toBe('visited');
    expect(imported.world.geography.sites['site-1-1'].state).toBe('known');
});

test('boundary filtering recognizes case and snake-case aliases without accepting party state', () => {
    const valid = createBlankWorldLibrary({ title: 'Alias boundary' });
    for (const key of ['chat_id', 'OWNER_CHAT_ID', 'Player_ID', 'playercharacter']) {
        const candidate = structuredClone(valid);
        candidate.locations[0].extra[key] = 'private-campaign-reference';
        expect(() => importWorldLibrary(app, candidate, { mutationId: `alias-${key}` }))
            .toThrow(expect.objectContaining({ code: 'UNSAFE_WORLD_REFERENCE' }));
    }
    expect(listWorldLibrary(app)).toHaveLength(0);
});

test('a valid area ID player is preserved rather than treated as an escort destination', () => {
    const valid = exportedWorld('Player area');
    const location = valid.locations.find(item => item.map?.document?.areas?.length >= 2
        && item.map.document.assets?.length);
    expect(location).toBeTruthy();
    const document = location.map.document;
    const oldAreaId = document.areas.find(area => document.assets.some(asset => asset.location === area.id))?.id || document.areas[0].id;
    const otherAreaId = document.areas.find(area => area.id !== oldAreaId).id;
    document.areas.find(area => area.id === oldAreaId).id = 'player';
    for (const area of document.areas) {
        for (const connection of area.connections || []) if (connection.to === oldAreaId) connection.to = 'player';
    }
    for (const asset of document.assets) {
        if (asset.location === oldAreaId) asset.location = 'player';
        if (asset.last_location === oldAreaId) asset.last_location = otherAreaId;
        asset.route = (asset.route || []).map(id => id === oldAreaId ? 'player' : id);
    }
    for (const route of valid.geography.routes) {
        if (route.fromAreaId === oldAreaId) route.fromAreaId = 'player';
        if (route.toAreaId === oldAreaId) route.toAreaId = 'player';
    }
    const imported = importWorldLibrary(app, valid, { mutationId: 'player-area-import' });
    const restored = imported.world.locations.find(item => item.key === location.key).map.document;
    expect(restored.areas.some(area => area.id === 'player')).toBe(true);
    expect(restored.assets.some(asset => asset.location === 'player')).toBe(true);
});

test('dangling simulation site references are rejected during import', () => {
    const valid = createBlankWorldLibrary({ title: 'Dangling simulation' });
    valid.simulation.map.mapEvolutionSelectedSiteIds = ['LOC:999999'];
    valid.simulation.scheduler.mapEvolutionLastFiredBySite = { 'LOC:999999': 'Day 1, 08:00' };
    valid.simulation.campaignConfig.worldInstructions.sites['LOC:999999'] = { premise: 'Missing' };
    expect(() => importWorldLibrary(app, valid, { mutationId: 'dangling-simulation' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY' }));
    expect(listWorldLibrary(app)).toHaveLength(0);
});

function seedHostedGatewayCampaign(name) {
    const source = install(name);
    const hamletDoc = lore.getMap(source.ids.hamlet).document;
    const hostAreaId = hamletDoc.areas[0].id;
    const undercroftDoc = {
        version: 3, site: 'Cathedral Undercroft', kind: 'DUNGEON',
        hostSite: hamletDoc.site, hostBrief: 'Worn trapdoor beneath the hamlet.',
        areas: [
            { id: 'crypt-landing', name: 'Crypt Landing', knowledge: 'UNREVEALED', geometry: ['Cold stone steps.'], connections: [] },
        ],
        assets: [
            { id: 'bone-raiders', kind: 'GROUP', name: 'Bone raiders', location: 'crypt-landing',
                state: 'ACTIVE', knowledge: 'UNREVEALED', count: 5, detail: 'Waiting below.' },
        ],
    };
    const created = lore.commitEntries({
        scopeId: source.chatId,
        mutationId: `seed-gateway-${name}`,
        expectedScopeRevision: lore.getScopeState(source.chatId).revision,
        operations: [{
            op: 'create', book: `World ${source.chatId}`, category: 'LOC', label: 'Cathedral Undercroft',
            keys: ['Cathedral Undercroft'], parentId: source.ids.hamlet,
            fields: [{ key: 'Overview', value: 'A vaulted crypt beneath the hamlet.' }],
            extensions: { locationTier: 'T3' },
            map: { document: undercroftDoc, hosting: { hostEntryId: source.ids.hamlet, hostAreaId } },
        }],
    });
    return { source, hamletId: source.ids.hamlet, supplyPortId: source.ids['supply-port'],
        undercroftId: created.created[0].id, hostAreaId, childAreaId: 'crypt-landing' };
}

test('import rejects inconsistent journeys and active trips to unmapped destinations atomically', () => {
    const valid = createBlankWorldLibrary({ title: 'Journey validation', sitesPerRegion: 2 });
    valid.geography.routes = [{
        id: 'old-road', from: 'site-1-1', to: 'site-1-2', name: 'Old Road', distance: 10, bends: [],
    }];
    const journey = {
        id: 'journey-1', status: 'in_transit', fromSiteId: 'site-1-1', toSiteId: 'site-1-2', entityId: 'carrier-entity',
        connectionKind: 'route', routeId: 'old-road', departedAtMinutes: 0, travelMinutes: 60, arrivesAtMinutes: 60,
        payload: { carrier: { id: 'carrier', kind: 'GROUP', name: 'Carrier' } },
    };
    valid.simulation.map.mapEvolutionJourneys = [journey];
    const inconsistent = structuredClone(valid);
    inconsistent.simulation.map.mapEvolutionJourneys[0].arrivesAtMinutes = 61;
    expect(() => importWorldLibrary(app, inconsistent, { mutationId: 'journey-time-mismatch' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY', message: expect.stringMatching(/arrival must equal departure/i) }));
    expect(() => importWorldLibrary(app, valid, { mutationId: 'journey-unmapped-destination' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY', message: expect.stringMatching(/without a local map/i) }));
    expect(listWorldLibrary(app)).toHaveLength(0);
});

test('zero-minute hosted gateway journeys export, import, launch, arrive, and re-export while overland routes still require positive travel time', () => {
    const arrivedFixture = seedHostedGatewayCampaign('Gateway arrived');
    setField(arrivedFixture.source.chatId, 'map', 'mapEvolutionJourneys', [{
        id: 'gw-arrived', status: 'arrived', connectionKind: 'gateway',
        routeId: `gateway:${arrivedFixture.undercroftId}`,
        fromSiteId: arrivedFixture.undercroftId, toSiteId: arrivedFixture.hamletId,
        entryAreaId: arrivedFixture.hostAreaId, entityId: 'bone-raiders-entity',
        departedAtMinutes: 480, travelMinutes: 0, arrivesAtMinutes: 480, payload: null,
    }], 'set-gw-arrived');
    const savedArrived = exportCampaignWorld({ app, repository: state, chatId: arrivedFixture.source.chatId,
        title: 'Gateway arrived export', mutationId: 'export-gw-arrived' });
    expect(savedArrived.world.simulation.map.mapEvolutionJourneys).toHaveLength(1);
    expect(savedArrived.world.simulation.map.mapEvolutionJourneys[0]).toMatchObject({
        id: 'gw-arrived', status: 'arrived', connectionKind: 'gateway', travelMinutes: 0,
    });

    const transitFixture = seedHostedGatewayCampaign('Gateway transit');
    setField(transitFixture.source.chatId, 'map', 'mapEvolutionJourneys', [{
        id: 'gw-transit', status: 'in_transit', connectionKind: 'gateway',
        routeId: `gateway:${transitFixture.undercroftId}`,
        fromSiteId: transitFixture.undercroftId, toSiteId: transitFixture.hamletId,
        entryAreaId: transitFixture.hostAreaId, entityId: 'bone-raiders-transit',
        departedAtMinutes: 480, travelMinutes: 0, arrivesAtMinutes: 480,
        payload: {
            carrier: { id: 'bone-raiders', entity_id: 'bone-raiders-transit', kind: 'GROUP', name: 'Bone raiders',
                location: transitFixture.childAreaId, state: 'ACTIVE', knowledge: 'UNREVEALED', count: 5, detail: 'Ascending.' },
            cargo: [],
        },
        handoff: { observable: 'Bone raiders emerged from the crypt.', actorIntent: 'Raid the hamlet.' },
    }], 'set-gw-transit');
    const savedTransit = exportCampaignWorld({ app, repository: state, chatId: transitFixture.source.chatId,
        title: 'Gateway transit export', mutationId: 'export-gw-transit' });
    const reimported = importWorldLibrary(app, savedTransit.world, { mutationId: 'reimport-gw-transit' });
    const launched = launchWorldLibrary({ app, chats, lore, worldId: reimported.world.id,
        expectedWorldRevision: reimported.world.revision, ownerKey: 'fixture',
        name: 'Gateway launched', mutationId: 'launch-gw-transit' });
    const launchedChildId = launched.ids[transitFixture.undercroftId];
    const launchedHamletId = launched.ids[transitFixture.hamletId];
    const launchedJourneys = state.getComponent('campaign', launched.chatId, 'map').value.mapEvolutionJourneys;
    expect(launchedJourneys).toHaveLength(1);
    expect(launchedJourneys[0]).toMatchObject({
        id: 'gw-transit',
        routeId: `gateway:${launchedChildId}`,
        fromSiteId: launchedChildId,
        toSiteId: launchedHamletId,
        travelMinutes: 0,
    });
    const due = dueJourneysAt(launchedJourneys, 480);
    expect(due).toHaveLength(1);
    const arrival = applyJourneyArrivalToDocument(lore.getMap(launchedHamletId).document, due[0], { currentTime: 'Day 1, 08:00' });
    expect(arrival.ok).toBe(true);
    expect(arrival.alreadyApplied).toBe(false);
    expect(arrival.document.assets.some(asset => asset.entity_id === 'bone-raiders-transit' && asset.location === transitFixture.hostAreaId)).toBe(true);
    const reexported = exportCampaignWorld({ app, repository: state, chatId: launched.chatId,
        title: 'Gateway reexport', mutationId: 'reexport-gw-transit' });
    expect(reexported.world.simulation.map.mapEvolutionJourneys[0].routeId).toBe(`gateway:${launchedChildId}`);

    const base = structuredClone(savedTransit.world);
    const route = base.geography.routes[0];
    for (const [label, mutate, message] of [
        ['overland zero route', world => {
            world.simulation.map.mapEvolutionJourneys = [{
                id: 'overland-zero', status: 'in_transit', connectionKind: 'route',
                routeId: route.id, fromSiteId: route.from, toSiteId: route.to, entityId: 'entity-zero',
                departedAtMinutes: 480, travelMinutes: 0, arrivesAtMinutes: 480,
                payload: { carrier: { id: 'carrier-zero', kind: 'GROUP', name: 'Zero' } },
            }];
        }, 'Journey travel time must be positive.'],
        ['overland zero omitted kind', world => {
            world.simulation.map.mapEvolutionJourneys = [{
                id: 'overland-omitted', status: 'in_transit',
                routeId: route.id, fromSiteId: route.from, toSiteId: route.to, entityId: 'entity-omitted',
                departedAtMinutes: 480, travelMinutes: 0, arrivesAtMinutes: 480,
                payload: { carrier: { id: 'carrier-omitted', kind: 'GROUP', name: 'Omitted' } },
            }];
        }, 'Journey travel time must be positive.'],
        ['negative gateway travel', world => {
            world.simulation.map.mapEvolutionJourneys[0].travelMinutes = -1;
            world.simulation.map.mapEvolutionJourneys[0].arrivesAtMinutes = 479;
        }, 'Journey travelMinutes must be a non-negative integer.'],
        ['invalid connectionKind', world => {
            world.simulation.map.mapEvolutionJourneys[0].connectionKind = 'portal';
        }, 'Invalid journey connection kind.'],
    ]) {
        const candidate = structuredClone(base);
        mutate(candidate);
        expect(() => importWorldLibrary(app, candidate, { mutationId: `reject-${label}` }))
            .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY', message }));
    }
});

test('import rejects exact and padded duplicate journey IDs atomically', () => {
    const valid = exportedWorld('Duplicate journey');
    const route = valid.geography.routes[0];
    const makeJourney = (id, entityId) => ({
        id, status: 'in_transit', connectionKind: 'route', routeId: route.id,
        fromSiteId: route.from, toSiteId: route.to, entityId,
        departedAtMinutes: 480, travelMinutes: 60, arrivesAtMinutes: 540,
        payload: { carrier: { id: `carrier-${entityId}`, entity_id: entityId, kind: 'GROUP', name: entityId } },
    });
    const before = listWorldLibrary(app).length;

    const exact = structuredClone(valid);
    exact.simulation.map.mapEvolutionJourneys = [makeJourney('duplicate', 'entity-a'), makeJourney('duplicate', 'entity-b')];
    expect(() => importWorldLibrary(app, exact, { mutationId: 'duplicate-exact' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY', message: expect.stringMatching(/Duplicate journey ID/i) }));

    const padded = structuredClone(valid);
    padded.simulation.map.mapEvolutionJourneys = [makeJourney('duplicate', 'entity-a'), makeJourney(' duplicate ', 'entity-b')];
    expect(() => importWorldLibrary(app, padded, { mutationId: 'duplicate-padded' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY', message: expect.stringMatching(/Duplicate journey ID/i) }));

    expect(listWorldLibrary(app)).toHaveLength(before);
});

test('import rejects nonexistent gateways and mismatched route or gateway endpoints while allowing both valid gateway directions', () => {
    const fixture = seedHostedGatewayCampaign('Gateway topology');
    const base = exportCampaignWorld({ app, repository: state, chatId: fixture.source.chatId,
        title: 'Gateway topology base', mutationId: 'export-gw-topology' }).world;
    const before = listWorldLibrary(app).length;
    const route = base.geography.routes[0];
    const makeJourney = overrides => ({
        id: 'topology-journey', status: 'in_transit', connectionKind: 'gateway',
        routeId: `gateway:${fixture.undercroftId}`,
        fromSiteId: fixture.undercroftId, toSiteId: fixture.hamletId,
        entityId: 'ghost-entity', departedAtMinutes: 480, travelMinutes: 0, arrivesAtMinutes: 480,
        payload: { carrier: { id: 'ghost-carrier', entity_id: 'ghost-entity', kind: 'GROUP', name: 'Ghost caravan' } },
        ...overrides,
    });

    for (const [label, overrides, pattern] of [
        ['empty gateway suffix', { routeId: 'gateway:' }, /unknown gateway/i],
        ['missing gateway target', { routeId: 'gateway:does-not-exist' }, /unknown gateway/i],
        ['unhosted mapped site', { routeId: `gateway:${fixture.hamletId}`, fromSiteId: fixture.hamletId, toSiteId: fixture.supplyPortId }, /unknown gateway/i],
        ['mismatched gateway endpoints', { fromSiteId: fixture.undercroftId, toSiteId: fixture.supplyPortId }, /does not connect its endpoints/i],
        ['mismatched route endpoints', { connectionKind: 'route', routeId: route.id, travelMinutes: 60, arrivesAtMinutes: 540,
            fromSiteId: fixture.hamletId, toSiteId: fixture.undercroftId }, /does not connect its endpoints/i],
    ]) {
        const candidate = structuredClone(base);
        candidate.simulation.map.mapEvolutionJourneys = [makeJourney(overrides)];
        expect(() => importWorldLibrary(app, candidate, { mutationId: `reject-${label}` }))
            .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY', message: expect.stringMatching(pattern) }));
    }
    expect(listWorldLibrary(app)).toHaveLength(before);

    const descend = structuredClone(base);
    descend.simulation.map.mapEvolutionJourneys = [makeJourney({
        id: 'gw-descend', fromSiteId: fixture.hamletId, toSiteId: fixture.undercroftId,
        entryAreaId: fixture.childAreaId,
    })];
    expect(importWorldLibrary(app, descend, { mutationId: 'accept-gw-descend' }).world.simulation.map.mapEvolutionJourneys)
        .toHaveLength(1);

    const ascend = structuredClone(base);
    ascend.simulation.map.mapEvolutionJourneys = [makeJourney({
        id: 'gw-ascend', fromSiteId: fixture.undercroftId, toSiteId: fixture.hamletId,
        entryAreaId: fixture.hostAreaId,
    })];
    expect(importWorldLibrary(app, ascend, { mutationId: 'accept-gw-ascend' }).world.simulation.map.mapEvolutionJourneys)
        .toHaveLength(1);
});

test('duplicate location labels retain distinct IDs and parent references on launch', () => {
    const valid = createBlankWorldLibrary({ title: 'Duplicate labels' });
    const original = valid.locations.find(location => location.key === 'site-1-1');
    const duplicate = structuredClone(original);
    duplicate.key = 'site-1-copy';
    valid.locations.push(duplicate);
    const saved = importWorldLibrary(app, valid, { mutationId: 'duplicate-label-import' });
    const launched = launchWorldLibrary({ app, chats, lore, worldId: saved.world.id,
        expectedWorldRevision: saved.world.revision, ownerKey: 'fixture', name: 'Duplicate label launch',
        mutationId: 'duplicate-label-launch' });
    const firstId = launched.ids['site-1-1'], secondId = launched.ids['site-1-copy'];
    expect(firstId).toBeTruthy();
    expect(secondId).toBeTruthy();
    expect(secondId).not.toBe(firstId);
    const rows = state.database.prepare(`SELECT e.public_id, e.label, p.public_id AS parent_public_id
        FROM entries e LEFT JOIN entries p ON p.id=e.parent_id WHERE e.public_id IN (?, ?)`).all(firstId, secondId);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map(row => row.label))).toEqual(new Set([original.label]));
    expect(rows.every(row => row.parent_public_id === launched.ids['region-1'])).toBe(true);
});

test('concurrent identical lore mutations replay one receipt across connections', () => {
    const second = new LorebookRepository(root);
    try {
        const request = { scopeId: 'global', mutationId: 'lore-race-create', operations: [
            { op: 'create', book: 'Race book', category: 'NPC', label: 'Race entry', keys: ['Race entry'], content: '' },
        ] };
        let first;
        const originalExec = second.database.exec.bind(second.database);
        let injected = false;
        second.database.exec = sql => {
            if (!injected && sql === 'BEGIN IMMEDIATE') {
                injected = true;
                first = lore.commitEntries(request);
            }
            return originalExec(sql);
        };
        const secondResult = second.commitEntries(request);
        expect(first.idempotent).toBe(false);
        expect(secondResult.idempotent).toBe(true);
        expect(secondResult.created).toEqual(first.created);
        expect(lore.database.prepare('SELECT 1 FROM entries WHERE label = ?').all('Race entry')).toHaveLength(1);
    } finally {
        second.close();
    }
});

test('launch restores the exact validated clock without memo injection', () => {
    const valid = createBlankWorldLibrary({ title: 'Clock launch', time: 'Day 4, 06:30' });
    const saved = importWorldLibrary(app, valid, { mutationId: 'clock-launch-import' });
    const launched = launchWorldLibrary({ app, chats, lore, worldId: saved.world.id,
        expectedWorldRevision: saved.world.revision, ownerKey: 'fixture', name: 'Clock launch',
        mutationId: 'clock-launch' });
    const memo = state.getComponent('campaign', launched.chatId, 'tracker').value.currentMemo;
    expect(memo).toBe('[TIME]\nCurrent Time: Day 4, 06:30\n[/TIME]');
    expect(memo).not.toContain('[QUESTS]');
});

test('import rejects malformed journey cargo and passengers atomically', () => {
    const valid = exportedWorld('Malformed cargo');
    const route = valid.geography.routes[0];
    const before = listWorldLibrary(app).length;
    const baseJourney = payload => ({
        id: 'bad-cargo-journey', status: 'in_transit', connectionKind: 'route', routeId: route.id,
        fromSiteId: route.from, toSiteId: route.to, entityId: 'carrier-entity',
        departedAtMinutes: 480, travelMinutes: 60, arrivesAtMinutes: 540,
        payload: {
            carrier: { id: 'carrier', entity_id: 'carrier-entity', kind: 'GROUP', name: 'Caravan' },
            ...payload,
        },
    });
    for (const [label, payload, pattern] of [
        ['cargo null entry', { cargo: [null] }, /cargo item must be an object/i],
        ['cargo missing id', { cargo: [{}] }, /cargo item needs an ID/i],
        ['cargo object', { cargo: { id: 'crate', kind: 'OBJECT', name: 'Crate' } }, /cargo must be an array/i],
        ['cargo null', { cargo: null }, /cargo must be an array/i],
        ['passengers null entry', { passengers: [null] }, /passenger must be an object/i],
        ['passengers object', { passengers: { id: 'p1', name: 'Guest' } }, /passengers must be an array/i],
    ]) {
        const candidate = structuredClone(valid);
        candidate.simulation.map.mapEvolutionJourneys = [baseJourney(payload)];
        expect(() => importWorldLibrary(app, candidate, { mutationId: `reject-${label}` }))
            .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY', message: expect.stringMatching(pattern) }));
    }
    const badRouteEntry = structuredClone(valid);
    badRouteEntry.simulation.map.mapEvolutionJourneys = [baseJourney({})];
    badRouteEntry.simulation.map.mapEvolutionJourneys[0].entryAreaId = 'missing-dest-area';
    expect(() => importWorldLibrary(app, badRouteEntry, { mutationId: 'reject-bad-route-entry-area' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY', message: expect.stringMatching(/missing entry area missing-dest-area/i) }));
    const validDestOnlyArea = 'dest-gatehouse';
    const withDestEntry = structuredClone(valid);
    const destDoc = withDestEntry.locations.find(loc => loc.key === route.to)?.map?.document;
    if (destDoc && !destDoc.areas.some(area => area.id === validDestOnlyArea)) {
        destDoc.areas.push({ id: validDestOnlyArea, name: 'Gatehouse', connections: [] });
    }
    withDestEntry.simulation.map.mapEvolutionJourneys = [baseJourney({})];
    withDestEntry.simulation.map.mapEvolutionJourneys[0].entryAreaId = validDestOnlyArea;
    expect(importWorldLibrary(app, withDestEntry, { mutationId: 'accept-route-dest-entry-area' })
        .world.simulation.map.mapEvolutionJourneys[0].entryAreaId).toBe(validDestOnlyArea);
    expect(listWorldLibrary(app)).toHaveLength(before + 1);
});

test('Diablo bootleg starter world imports, launches, and preserves both nested dungeon sublevels', () => {
    const diablo = buildDiabloBootlegWorld();
    const imported = importWorldLibrary(app, diablo, { mutationId: 'import-diablo-bootleg' });
    const launched = launchWorldLibrary({
        app,
        chats,
        lore,
        worldId: imported.world.id,
        expectedWorldRevision: imported.world.revision,
        ownerKey: 'fixture',
        name: 'Tristram Run',
        mutationId: 'launch-diablo-bootleg',
    });
    const entries = lore.catalog({ scopeId: launched.chatId });
    const byLabel = new Map(entries.map(entry => [entry.label, entry]));
    expect(byLabel.get('Tristram')).toBeTruthy();
    expect(imported.world.geography.routes).toMatchObject([{
        from: 'hearthwick', fromAreaId: 'east-gate', to: 'tristram', toAreaId: 'stone-bridge', distance: 6,
    }]);
    const village = lore.getMap(byLabel.get('Hearthwick').id).document;
    expect(village.assets.filter(asset => asset.kind === 'CREATURE')).toHaveLength(5);
    expect(village.assets).toContainEqual(expect.objectContaining({ id: 'grain', count: 24 }));
    expect(lore.getMap(byLabel.get('Tristram').id).document.assets).toContainEqual(expect.objectContaining({ id: 'supplies', count: 16 }));
    const depth1 = lore.getMap(byLabel.get('Depth 1 — Cathedral & Catacombs').id);
    const depth2 = lore.getMap(byLabel.get('Depth 2 — Caves & Hellscape').id);
    expect(depth1.hostEntryId).toBe(byLabel.get('Tristram').id);
    expect(depth1.hostAreaId).toBe('cathedral-steps');
    expect(depth2.hostEntryId).toBe(byLabel.get('Depth 1 — Cathedral & Catacombs').id);
    expect(depth2.hostAreaId).toBe('hell-stair');
    const sites = lore.listMaps({ scopeId: launched.chatId }).map(site => ({ ...site, siteRoot: site.document.site }));
    const gateway = 'Khanduras, Tristram, Cathedral Approach';
    const title = 'Depth 1 — Cathedral & Catacombs';
    for (const currentLocation of ['Khanduras, Tristram', gateway, 'Khanduras, Tristram, Cathedral Grounds']) {
        const manifest = buildMappedSitesInjection(sites, { currentLocation });
        expect(manifest).toContain('Desecrated Nave');
        expect(manifest).toContain('Reuse the existing gateway');
        expect(manifest).not.toContain('Magma Throat');
    }
    expect(lore.getMap(depth1.hostEntryId).document.assets).toContainEqual(expect.objectContaining({
        kind: 'SUBDUNGEON', name: title, location: 'cathedral-steps',
    }));
    expect(depth1.document.assets).toContainEqual(expect.objectContaining({ kind: 'SUBDUNGEON', location: 'hell-stair' }));
    const checkRoom = location => mappedRoomRepair(sites, `***(Location: ${location})***`);
    expect(checkRoom(gateway)).toBeNull();
    expect(checkRoom('Khanduras, Tristram, ' + title + ', Desecrated Nave').namedRoom).toBe('Desecrated Nave');
    expect(checkRoom('Khanduras, [OPEN]')).toBeNull();
    expect(checkRoom('Khanduras, Unmapped Ruins')).toBeNull();
    expect(checkRoom(gateway + ', ' + title + ', Desecrated Nave')).toBeNull();
    expect(checkRoom(gateway + ', Desecrated Nave')).toMatchObject({
        path: ['Khanduras', 'Tristram', 'Cathedral Approach', title],
        namedRoom: 'Desecrated Nave',
    });
    expect(checkRoom(gateway + ', outside the Desecrated Nave')).toBeNull();
    const deepest = 'Depth 2 — Caves & Hellscape';
    const deepPath = [gateway, title, 'Fissure to the Depths', deepest];
    for (const shortened of [
        ['Khanduras, Tristram', title, 'Fissure to the Depths', deepest, 'Magma Throat'],
        ['Khanduras, Tristram', title, deepest, 'Magma Throat'],
        [...deepPath, 'magma throat'],
    ]) {
        expect(checkRoom(shortened.join(', '))).toMatchObject({
            path: ['Khanduras', 'Tristram', 'Cathedral Approach', title, 'Fissure to the Depths', deepest],
            namedRoom: 'Magma Throat',
        });
        expect(pickActiveSiteForLocation(sites, shortened.join(', '))?.entryId).toBe(depth2.entryId);
    }
    expect(checkRoom(deepPath.join(', '))).toMatchObject({
        namedRoom: null,
        rooms: expect.arrayContaining(['Magma Throat', 'Bridge of Cinders']),
    });
    expect(checkRoom([...deepPath, 'Magma Threat'].join(', ')).namedRoom).toBeNull();
    for (const invalid of [gateway + ', ' + title, 'Khanduras, Tristram, ' + title, 'Khanduras, Tristram, ' + title + ', Desecrated Nave']) {
        const repair = checkRoom(invalid);
        expect(repair.path.join(', ')).toBe(gateway + ', ' + title);
        expect(repair.rooms).toContain('Desecrated Nave');
    }
    for (const location of [gateway + ', ' + title, 'Khanduras, Tristram, ' + title, gateway + ', ' + title + ', Desecrated Nave']) {
        expect(pickActiveSiteForLocation(sites, location)?.siteRoot).toBe(depth1.document.site);
    }
    const validChat = chats.getChat(launched.chatId);
    chats.commitChat({
        chatId: launched.chatId, expectedRevision: validChat.revision, loadToken: validChat.loadToken,
        mutationId: `seed-loc-valid-${validChat.revision}`,
        operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: `***(Location: ${gateway + ', ' + title + ', Desecrated Nave'})***`, is_user: false } }],
    });
    expect(loadDungeonMapContext({ lore, run: { chatId: launched.chatId }, chats }).siteRoot).toBe(depth1.document.site);
    const lastChat = chats.getChat(launched.chatId);
    chats.commitChat({
        chatId: launched.chatId, expectedRevision: lastChat.revision, loadToken: lastChat.loadToken,
        mutationId: `seed-loc-deep-${lastChat.revision}`,
        operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: '(Location: ' + [...deepPath, 'Magma Throat'].join(', ') + ')', is_user: false } }],
    });
    expect(loadDungeonMapContext({
        lore, run: { chatId: launched.chatId }, siteId: depth1.entryId, chats,
    }).isActiveSite).toBe(false);
});

test('occupancy updates preserve hosted identity when the stored host brief is null', () => {
    const imported = importWorldLibrary(app, buildDiabloBootlegWorld({ now: 0 }), {
        mutationId: 'import-hosted-occupancy',
    });
    const launched = launchWorldLibrary({
        app, chats, lore, worldId: imported.world.id, expectedWorldRevision: imported.world.revision,
        ownerKey: 'fixture', name: 'Hosted occupancy', mutationId: 'launch-hosted-occupancy',
    });
    const byLabel = new Map(lore.catalog({ scopeId: launched.chatId }).map(entry => [entry.label, entry]));
    const before = ['Depth 1 — Cathedral & Catacombs', 'Depth 2 — Caves & Hellscape']
        .map(label => lore.getMap(byLabel.get(label).id));
    expect(before[0].document.hostBrief).toBeNull();
    expect(before[1].document.hostBrief).toBeNull();

    const prepared = prepareDungeonMapTransaction({
        lore,
        context: { entryId: before[0].entryId, bookRevision: before[0].bookRevision },
        transaction: {
            operation_id: 'hosted-occupancy-identity',
            operations: [{
                op: 'SET_AREA', area_id: 'nave', geometry_append: ['Muddy footprints cross the nave.'],
                evidence: 'CONFIRMED', cause: 'The party entered the nave.',
            }],
        },
    });
    expect(prepared.ok).toBe(true);
    lore.commitEntries({
        scopeId: launched.chatId,
        mutationId: 'commit-hosted-occupancy',
        operations: prepared.operations,
        expectedBookRevisions: prepared.expectedBookRevisions,
        expectedScopeRevision: lore.getScopeState(launched.chatId).revision,
    });

    const after = before.map(map => lore.getMap(map.entryId));
    for (let index = 0; index < before.length; index++) {
        expect(after[index]).toMatchObject({
            parentId: before[index].parentId,
            hostEntryId: before[index].hostEntryId,
            hostAreaId: before[index].hostAreaId,
            path: before[index].path,
            siteRoot: before[index].siteRoot,
            document: {
                site: before[index].document.site,
                hostSite: before[index].document.hostSite,
                hostBrief: before[index].document.hostBrief,
            },
        });
    }
    expect(after[0].document.areas.find(area => area.id === 'nave').geometry).toContain('Muddy footprints cross the nave.');
});

test('hosted occupancy rejects direct gateway names but allows distinct shorter names', () => {
    const source = install('Hosted gateway write guard');
    const gatewayName = 'Old Ecclesiastical Quarter and the Pilgrims’ Landing';
    const host = lore.getMap(source.ids.hamlet);
    const hostAreaId = host.document.areas[0].id;
    const hostDocument = { ...host.document, areas: host.document.areas.map((area, index) =>
        index ? area : { ...area, name: gatewayName }) };
    lore.commitEntries({
        scopeId: source.chatId,
        mutationId: 'rename-hosted-gateway-write-guard',
        expectedScopeRevision: lore.getScopeState(source.chatId).revision,
        expectedBookRevisions: { [host.book]: host.bookRevision },
        operations: [{ op: 'setMap', id: host.entryId, document: hostDocument }],
    });
    const created = lore.commitEntries({
        scopeId: source.chatId,
        mutationId: 'seed-hosted-gateway-write-guard',
        expectedScopeRevision: lore.getScopeState(source.chatId).revision,
        operations: [{
            op: 'create', book: `World ${source.chatId}`, category: 'LOC', label: 'Archives',
            keys: ['Archives'], parentId: source.ids.hamlet,
            fields: { Overview: 'A dry archive.' }, extensions: { locationTier: 'T3' },
            map: { document: { version: 3, site: 'Archives', kind: 'INTERIOR', hostSite: hostDocument.site,
                hostBrief: 'Above the steps.', areas: [
                    { id: 'nave', name: 'Entrance Hall', knowledge: 'VISITED', geometry: [], connections: [] },
                ], assets: [] }, hosting: { hostEntryId: source.ids.hamlet, hostAreaId } } },
        ],
    });
    const child = created.created[0];
    const before = lore.getMap(child.id);
    const attempt = (name, operationId, protectHostGateway = true) => prepareDungeonMapTransaction({
        lore,
        context: { entryId: child.id, bookRevision: lore.getMap(child.id).bookRevision },
        protectHostGateway,
        transaction: { operation_id: operationId, operations: [{
            op: 'ADD_AREA', name, knowledge: 'VISITED', geometry: [], connections: ['nave'],
            evidence: 'CONFIRMED', observed: true, cause: 'The party entered the room.',
        }] },
    });
    const exact = attempt(gatewayName, 'gateway-exact');
    const alias = attempt('Pilgrims\' Landing', 'gateway-alias');
    expect(attempt(hostAreaId, 'gateway-id-as-local-name').ok).toBe(true);
    const distinct = attempt('Reading Room', 'gateway-distinct');
    const extension = attempt('Pilgrims Landing Annex', 'gateway-extension');
    const sharedDefault = attempt(gatewayName, 'gateway-shared-default', false);
    expect({ exact: exact.ok, alias: alias.ok, distinct: distinct.ok, extension: extension.ok, sharedDefault: sharedDefault.ok }).toEqual({
        exact: false, alias: true, distinct: true, extension: true, sharedDefault: true,
    });
    expect(exact.errors).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'HOST_GATEWAY_AREA_CONFLICT', path: 'map.operations[0].name' }),
    ]));
    expect(exact.operations).toBeUndefined();
    expect(lore.getMap(child.id).document).toEqual(before.document);
    const legacy = attempt(gatewayName, 'gateway-legacy', false);
    expect(legacy.ok).toBe(true);
    lore.commitEntries({
        scopeId: source.chatId,
        mutationId: 'commit-legacy-gateway-alias',
        expectedScopeRevision: lore.getScopeState(source.chatId).revision,
        expectedBookRevisions: legacy.expectedBookRevisions,
        operations: legacy.operations,
    });
    expect(attempt(gatewayName, 'gateway-legacy')).toMatchObject({ ok: true, alreadyApplied: true });
    expect(attempt(gatewayName, 'gateway-new-after-legacy').ok).toBe(false);
});

test('hosted child footers reject full gateway labels but preserve rooms and exits', () => {
    const gatewayName = 'Old Ecclesiastical Quarter and the Pilgrims’ Landing';
    const host = { entryId: 'LOC:1', siteRoot: 'Marches :: Red Keep', document: { kind: 'SETTLEMENT',
        areas: [{ id: 'steps', name: gatewayName }] } };
    const child = { entryId: 'LOC:2', hostEntryId: 'LOC:1', hostAreaId: 'steps',
        siteRoot: `Marches :: Red Keep :: ${gatewayName} :: Archives`, document: { kind: 'INTERIOR', areas: [
            { id: 'nave', name: 'Entrance Hall' }, { id: 'pilgrims-landing', name: 'Pilgrims\' Landing' },
        ] } };
    const footer = suffix => `(Location: Marches, Red Keep, ${gatewayName}, Archives, ${suffix})`;
    expect(inspectMappedRoomFooter([host, child], footer(gatewayName)).decision).toBe('host-gateway-conflict');
    expect(inspectMappedRoomFooter([host, child], footer('Pilgrims\' Landing')).decision).toBe('accepted');
    expect(inspectMappedRoomFooter([host, child], footer('Entrance Hall')).decision).toBe('accepted');
    expect(inspectMappedRoomFooter([host, child], `(Location: Marches, Red Keep, ${gatewayName})`).decision).toBe('outside-room-scope');
    const unhosted = { ...child, hostEntryId: null, hostAreaId: null };
    expect(inspectMappedRoomFooter([unhosted], footer('Pilgrims\' Landing')).decision).toBe('accepted');
});

test('hosted exit reminders put the canonical host gateway beside the action', () => {
    const gatewayName = 'Old Ecclesiastical Quarter and the Pilgrims’ Landing';
    const host = { entryId: 'LOC:1', siteRoot: 'Marches :: Red Keep', document: { kind: 'SETTLEMENT',
        areas: [{ id: 'steps', name: gatewayName }] } };
    const child = { entryId: 'LOC:2', hostEntryId: 'LOC:1', hostAreaId: 'steps',
        siteRoot: `Marches :: Red Keep :: ${gatewayName} :: Archives`, document: { kind: 'INTERIOR', areas: [
            { id: 'nave', name: 'Entrance Hall' }, { id: 'pilgrims-landing', name: 'Pilgrims\' Landing' },
        ] } };
    expect(buildMappedSitesInjection([host, child], { currentLocation: 'Marches, Red Keep, ' + gatewayName })).toContain('Pilgrims\' Landing');
});

test('an exact mapped path outranks a similar path independently of catalogue order', () => {
    const keep = { siteRoot: 'Marches :: Red Keep', entryId: 'LOC:1' };
    const keel = { siteRoot: 'Marches :: Red Keel', entryId: 'LOC:2' };
    expect(pickActiveSiteForLocation([keep, keel], 'Marches, Red Keel, Entrance Hall')).toBe(keel);
    expect(pickActiveSiteForLocation([keel, keep], 'Marches, Red Keep, Entrance Hall')).toBe(keep);
});

test('a same-named host building keeps a title-omitted footer on the host map', () => {
    const host = { siteRoot: 'Marches :: Red Keep', document: { kind: 'SETTLEMENT',
        areas: [{ name: 'Steps' }], assets: [{ name: 'Entrance Hall', kind: 'BUILDING' }] } };
    const child = { siteRoot: 'Marches :: Red Keep :: Steps :: Crypt', document: { kind: 'INTERIOR',
        areas: [{ name: 'Entrance Hall' }] } };
    const location = 'Marches, Red Keep, Steps, Entrance Hall';
    expect(pickActiveSiteForLocation([host, child], location)).toBe(host);
    expect(mappedRoomRepair([host, child], '(Location: ' + location + ')')).toBeNull();
});

test('a shared room name at a shared gateway leaves the omitted child identity ambiguous', () => {
    const host = { siteRoot: 'Marches :: Red Keep', document: { kind: 'SETTLEMENT', areas: [{ name: 'Steps' }] } };
    const children = ['Crypt', 'Ossuary'].map(name => ({
        siteRoot: 'Marches :: Red Keep :: Steps :: ' + name,
        document: { kind: 'INTERIOR', areas: [{ name: 'Entrance Hall' }] },
    }));
    const footer = location => '(Location: Marches, Red Keep, Steps, ' + location + ')';
    expect(inspectMappedRoomFooter([host, ...children], footer('Entrance Hall')).decision).toBe('ambiguous-site');
    expect(inspectMappedRoomFooter([host, ...children], footer('Crypt, Entrance Hall')).decision).toBe('accepted');
});

test.each(['Nave, East Transept', 'Vestry / Sacristy', 'Library (Lower Level)'])(
    'accepts the exact mapped room %s without requesting correction', room => {
        const site = { siteRoot: 'Marches :: Red Keep', document: { kind: 'INTERIOR', areas: [{ name: room }] } };
        const location = 'Marches, Red Keep, ' + room;
        const message = 'You look around.\n\n*(Location: ' + location + ')*';
        expect(extractFooterLocation(message)).toBe(location);
        expect(mappedRoomRepair([site], message)).toBeNull();
    },
);

test('Starship Troopers bootleg starter world imports and launches cleanly', () => {
    const starship = buildStarshipBootlegWorld();
    const imported = importWorldLibrary(app, starship, { mutationId: 'import-starship-bootleg' });
    const launched = launchWorldLibrary({
        app,
        chats,
        lore,
        worldId: imported.world.id,
        expectedWorldRevision: imported.world.revision,
        ownerKey: 'fixture',
        name: 'Bug Hunt Run',
        mutationId: 'launch-starship-bootleg',
    });
    const entries = lore.catalog({ scopeId: launched.chatId });
    expect(entries.map(entry => entry.label)).toEqual(expect.arrayContaining([
        'Dropzone Bravo', 'Crash Ridge', 'Outpost Whiskey', 'The Hive Crater',
    ]));
    const scope = lore.getScopeState(launched.chatId).value;
    const byLabel = new Map(entries.map(entry => [entry.label, entry]));
    expect(scope.activeRouterKeys).toEqual(expect.arrayContaining([
        byLabel.get('Klendathu Rim').id,
        byLabel.get('Dropzone Bravo').id,
    ]));
    expect(scope.spatial.territories[byLabel.get('Klendathu Rim').id].state).toBe('visited');
    expect(scope.spatial.sites[byLabel.get('Dropzone Bravo').id].state).toBe('visited');
    expect(scope.spatial.sites[byLabel.get('Crash Ridge').id].state).toBe('located');
    expect(scope.spatial.routes.some(route => route.known === true)).toBe(true);

    // Launching the same world a second time with the same display name succeeds with a numeric suffix.
    const second = launchWorldLibrary({
        app,
        chats,
        lore,
        worldId: imported.world.id,
        expectedWorldRevision: imported.world.revision,
        ownerKey: 'fixture',
        name: 'Bug Hunt Run',
        mutationId: 'launch-starship-bootleg-2',
    });
    expect(second.chatId).not.toBe(launched.chatId);
    expect(second.name).toBe('Bug Hunt Run (2)');
});
