import crypto from 'node:crypto';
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
    captureCampaignWorld, deleteWorldLibrary, duplicateWorldLibrary, exportCampaignWorld, getWorldLibrary, importWorldLibrary,
    launchWorldLibrary, listWorldLibrary, renameWorldLibrary,
} from '../src/multihog/world-library.js';
import { SALT_BELOW } from '../public/scripts/multihog/world-package.js';
import { writeEntryFieldsVerbatim } from '../src/lorebooks/entity-fields.js';
import { applyJourneyArrivalToDocument, dueJourneysAt } from '../public/scripts/extensions/multihog/map-transit-lib.js';

let root, directories, app, lore, chats, state;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-library-'));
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

function install(name = 'Source', world = SALT_BELOW) {
    return installWorld(chats, lore, { ownerKey: 'fixture', name, mutationId: `install-${name}`, world });
}

function exportSource(source, name = 'Library world') {
    return exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: name, mutationId: `export-${name}` });
}

function launch(saved, name = 'Launched', options = {}) {
    return launchWorldLibrary({ app, chats, lore, worldId: saved.world.id, expectedWorldRevision: saved.world.revision,
        ownerKey: 'fixture', name, mutationId: `launch-${name}`, ...options });
}

function setPartyEscortedAsset(source, assetId, { location = 'party', lastLocation = null, escort = true } = {}) {
    const row = state.database.prepare(`SELECT m.entry_id, m.document_json, a.extra_json
        FROM map_sites m JOIN entries e ON e.id=m.entry_id JOIN map_assets a ON a.entry_id=m.entry_id
        WHERE e.public_id=? AND a.asset_id=?`).get(source.ids.hamlet, assetId);
    if (!row) throw new Error(`Missing fixture asset ${assetId}`);
    const raw = JSON.parse(row.document_json || '{}');
    const rawAsset = raw.assets?.find(asset => asset.id === assetId);
    if (rawAsset) {
        rawAsset.location = location;
        if (lastLocation) rawAsset.last_location = lastLocation;
        else delete rawAsset.last_location;
        if (escort) rawAsset.escort = { chatId: source.chatId };
        else delete rawAsset.escort;
    }
    const extra = { ...JSON.parse(row.extra_json || '{}') };
    if (escort) extra.escort = { chatId: source.chatId };
    else delete extra.escort;
    if (lastLocation) extra.last_location = lastLocation;
    else delete extra.last_location;
    state.database.prepare('UPDATE map_assets SET location=?, extra_json=? WHERE entry_id=? AND asset_id=?')
        .run(location, JSON.stringify(extra), row.entry_id, assetId);
    state.database.prepare('UPDATE map_sites SET document_json=? WHERE entry_id=?').run(JSON.stringify(raw), row.entry_id);
}

test('a full library export installs an independent world with fresh identities and no campaign chronicle', () => {
    const source = install();
    const chronicle = lore.getMap(source.ids.hamlet);
    lore.commitEntries({ scopeId: source.chatId, mutationId: 'chronicle', operations: [
        { op: 'replace', id: source.ids.hamlet, content: 'Day 99: the protagonist burned the inn.' },
    ] });
    const map = chronicle.document;
    map.extensionDocument = { future: true };
    map.areas[0].extensionArea = 'keep-area';
    map.areas[0].connections[0].extensionConnection = 'keep-connection';
    map.assets[0].extensionAsset = 'keep-asset';
    lore.commitEntries({ scopeId: source.chatId, mutationId: 'unknown-map-fields', operations: [
        { op: 'setMap', id: source.ids.hamlet, document: map, operationIds: [] },
    ] });
    state.database.exec('BEGIN IMMEDIATE');
    try {
        lore.withTransaction(state.database, view => {
            const row = state.database.prepare('SELECT id FROM entries WHERE public_id=?').get(source.ids.hamlet);
            writeEntryFieldsVerbatim(state.database, row.id, [{ key: 'Overview', value: '  Permanent text stays verbatim.  ' }]);
        });
        state.database.exec('COMMIT');
    } catch (error) {
        state.database.exec('ROLLBACK');
        throw error;
    }

    const saved = exportSource(source);
    expect(saved.world.format).toBe('multihog-world-library');
    expect(saved.world.id).not.toBe(source.chatId);
    expect(JSON.stringify(saved.world)).not.toContain('Day 99');
    expect(JSON.stringify(saved.world)).not.toContain('protagonist burned');
    expect(saved.world.locations.find(location => location.key === source.ids.hamlet).fields[0].value)
        .toBe('  Permanent text stays verbatim.  ');
    expect(listWorldLibrary(app)).toHaveLength(1);

    const launched = launch(saved);
    expect(launched.chatId).not.toBe(source.chatId);
    expect(launched.ids[source.ids.hamlet]).not.toBe(source.ids.hamlet);
    const restoredMap = lore.getMap(launched.ids[source.ids.hamlet]).document;
    expect(restoredMap.extensionDocument).toEqual({ future: true });
    expect(restoredMap.areas[0].extensionArea).toBe('keep-area');
    expect(restoredMap.areas[0].connections[0].extensionConnection).toBe('keep-connection');
    expect(restoredMap.assets[0].extensionAsset).toBe('keep-asset');
    expect(restoredMap.playerMemory).toBeUndefined();
    expect(lore.readEntries([launched.ids[source.ids.hamlet]])[0].entry.content).toBe('');
    expect(lore.readEntries([launched.ids[source.ids.hamlet]])[0].fields[0].value).toBe('  Permanent text stays verbatim.  ');
    expect(state.getComponent('campaign', launched.chatId, 'tracker').value.currentMemo).toContain('Day 1, 08:00');
    expect(state.getComponent('campaign', launched.chatId, 'tracker').value.quests).toBeUndefined();
    expect(getWorldLibrary(app, saved.world.id).world.id).toBe(saved.world.id);
});

test('an exact launch retry returns the original receipt after the fresh chat was reused', () => {
    const saved = exportSource(install());
    const fresh = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Retry target', mutationId: 'retry-fresh' });
    const options = { reuseChatId: fresh.chatId, expectedChatRevision: fresh.revision, loadToken: fresh.loadToken };
    const first = launch(saved, 'Retry launch', options);
    const retry = launch(saved, 'Retry launch', options);
    expect(retry.chatId).toBe(first.chatId);
    expect(retry.revision).toBe(first.revision);
    expect(retry.reused).toBe(true);
    expect(chats.listChats({})).toHaveLength(2);
});

test('launch retry binds the fresh-chat load token into the mutation identity', () => {
    const saved = exportSource(install());
    const fresh = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Token target', mutationId: 'token-fresh' });
    const options = { reuseChatId: fresh.chatId, expectedChatRevision: fresh.revision, loadToken: fresh.loadToken };
    launch(saved, 'Token launch', options);
    for (const loadToken of ['wrong-token', undefined]) {
        const retry = { ...options, loadToken };
        if (loadToken === undefined) delete retry.loadToken;
        expect(() => launch(saved, 'Token launch', retry)).toThrow(expect.objectContaining({ code: 'MUTATION_ID_REUSE' }));
    }
    expect(chats.listChats({})).toHaveLength(2);
});

test('launch reuses only an eligible fresh chat and rechecks revision and population state', () => {
    const saved = exportSource(install());
    const fresh = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Fresh draft', mutationId: 'fresh-draft' });
    const launched = launch(saved, 'Reused', { reuseChatId: fresh.chatId,
        expectedChatRevision: fresh.revision, loadToken: fresh.loadToken });
    expect(launched.chatId).toBe(fresh.chatId);
    expect(launched.revision).toBe(fresh.revision + 1);
    expect(launched.reused).toBe(true);
    expect(launched.loadToken).not.toBe(fresh.loadToken);
    expect(chats.listChats({})).toHaveLength(2);
    const populated = chats.getLoadIdentity(fresh.chatId);
    expect(() => launch(saved, 'Duplicate target', { reuseChatId: fresh.chatId,
        expectedChatRevision: populated.revision, loadToken: populated.loadToken })).toThrow(expect.objectContaining({ code: 'CHAT_NOT_UNTOUCHED' }));

    const other = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Other fresh', mutationId: 'other-fresh' });
    expect(() => launch(saved, 'Stale target', { reuseChatId: other.chatId,
        expectedChatRevision: other.revision + 1, loadToken: other.loadToken })).toThrow(expect.objectContaining({ code: 'LOAD_TOKEN_REQUIRED' }));
});

test('concurrent identical launches replay one receipt across repository connections', () => {
    const saved = exportSource(install());
    const secondChats = new ChatStateRepository(directories, { reconcileProjections: false });
    let first;
    try {
        // Keep the independent recovery sequence from masking the receipt race.
        secondChats.redo.nextSequence = 1000000;
        const request = { worldId: saved.world.id, expectedWorldRevision: saved.world.revision,
            ownerKey: 'fixture', name: 'Concurrent launch', mutationId: 'launch-concurrent-race' };
        const originalExec = secondChats.database.exec.bind(secondChats.database);
        let injected = false;
        secondChats.database.exec = sql => {
            if (!injected && sql === 'BEGIN IMMEDIATE') {
                injected = true;
                // The second caller has already checked its receipt in the
                // old implementation. Commit the first request before it
                // takes the write lock; the fixed implementation rechecks
                // the receipt only after this lock is acquired.
                first = launchWorldLibrary({ app, chats, lore, ...request });
            }
            return originalExec(sql);
        };
        const second = launchWorldLibrary({ app, chats: secondChats, lore, ...request });
        expect(second.chatId).toBe(first.chatId);
        expect(second.revision).toBe(first.revision);
        expect(chats.listChats({})).toHaveLength(2);
    } finally {
        secondChats.close();
    }
});

test('launch does not reuse a fresh chat after a prior rename', () => {
    const saved = exportSource(install());
    const fresh = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Fresh before rename', mutationId: 'fresh-before-rename' });
    const initial = chats.getLoadIdentity(fresh.chatId);
    chats.renameChat({ chatId: fresh.chatId, name: 'Renamed before launch', expectedRevision: initial.revision,
        loadToken: initial.loadToken, mutationId: 'rename-fresh-before-launch' });
    const renamed = chats.getLoadIdentity(fresh.chatId);
    expect(() => launch(saved, 'Must allocate instead', { reuseChatId: fresh.chatId,
        expectedChatRevision: renamed.revision, loadToken: renamed.loadToken }))
        .toThrow(expect.objectContaining({ code: 'CHAT_NOT_UNTOUCHED' }));
    expect(chats.listChats({})).toHaveLength(2);
});

test('launch rejects schema-valid non-default campaign state without messages', () => {
    const saved = exportSource(install());
    for (const [component, value] of [
        ['scheduler', { mapEvolutionTickCount: 99 }],
        ['campaign-config', { narrativePacing: 'high_agency' }],
    ]) {
        const fresh = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: `Nondefault ${component}`,
            mutationId: `nondefault-fresh-${component}` });
        const payload = JSON.stringify(value);
        state.database.prepare(`INSERT INTO multihog_components(scope_type, scope_id, component_name, revision, payload, checksum, mutation_id, updated_at)
            VALUES ('campaign', ?, ?, 1, ?, ?, 'nondefault-injection', ?)`)
            .run(fresh.chatId, component, payload, crypto.createHash('sha256').update(payload).digest('hex'), Date.now());
        expect(() => launch(saved, `Nondefault ${component}`, { reuseChatId: fresh.chatId,
            expectedChatRevision: fresh.revision, loadToken: fresh.loadToken }))
            .toThrow(expect.objectContaining({ code: 'CHAT_NOT_UNTOUCHED' }));
    }
    expect(chats.listChats({})).toHaveLength(3);
});

test('export rejects a stale book fingerprint after the book set changes', () => {
    const source = install('Fingerprint source');
    const fingerprint = captureCampaignWorld({ repository: state, chatId: source.chatId, database: state.database }).source.bookRevisions;
    const scopeRevision = lore.getScopeState(source.chatId).revision;
    lore.commitEntries({ scopeId: source.chatId, mutationId: 'fingerprint-add-book', operations: [
        { op: 'create', book: 'Fingerprint extra', category: 'WI', label: 'Extra', keys: [], content: '' },
    ] });
    expect(lore.getScopeState(source.chatId).revision).toBe(scopeRevision);
    expect(() => exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Stale books',
        mutationId: 'stale-book-export', expected: { bookRevisions: fingerprint } }))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(listWorldLibrary(app)).toHaveLength(0);
});

test('export rejects a campaign scope retargeted to another campaign', () => {
    const first = install('Ownership one');
    const second = install('Ownership two');
    const config = state.getComponent('campaign', first.chatId, 'campaign-config');
    expect(() => state.commitComponent({ scope: 'campaign', scopeId: first.chatId, component: 'campaign-config',
        expectedRevision: config.revision, mutationId: 'ownership-retarget', operations: [
            { type: 'set', path: 'lorebookScopeId', value: second.chatId },
        ] })).toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    // Simulate a legacy corrupted row to retain coverage of the export-time guard.
    const payload = JSON.stringify({ ...config.value, lorebookScopeId: second.chatId });
    state.database.prepare(`UPDATE multihog_components SET payload = ?, checksum = ?
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config'`).run(
        payload, crypto.createHash('sha256').update(payload).digest('hex'), first.chatId);
    expect(() => exportSource(first, 'Stolen scope')).toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    expect(listWorldLibrary(app)).toHaveLength(0);
});

test('escorted inhabitants detach only to a verified world location or abort unchanged', () => {
    const source = install('Escort source');
    setPartyEscortedAsset(source, 'mara', { lastLocation: 'provisioner' });
    const saved = exportSource(source, 'Detached escort');
    const exportedAsset = saved.world.locations.find(location => location.key === source.ids.hamlet)
        .map.document.assets.find(asset => asset.id === 'mara');
    expect(exportedAsset.location).toBe('provisioner');
    expect(exportedAsset.escort).toBeUndefined();
    expect(JSON.stringify(exportedAsset)).not.toContain(source.chatId);
    const launched = launch(saved, 'Detached launch');
    expect(lore.getMap(launched.ids[source.ids.hamlet]).document.assets.find(asset => asset.id === 'mara').location)
        .toBe('provisioner');

    const unsafeSource = install('Unsafe escort source');
    setPartyEscortedAsset(unsafeSource, 'mara');
    const before = listWorldLibrary(app).length;
    expect(() => exportSource(unsafeSource, 'Must not save')).toThrow(expect.objectContaining({ code: 'UNSAFE_WORLD_REFERENCE' }));
    expect(listWorldLibrary(app)).toHaveLength(before);
    expect(lore.getMap(unsafeSource.ids.hamlet).document.assets.find(asset => asset.id === 'mara').location).toBe('party');
});

test('party-located assets without an escort marker still detach only to a verified world location', () => {
    const source = install('Party location source');
    setPartyEscortedAsset(source, 'mara', { lastLocation: 'provisioner', escort: false });
    const saved = exportSource(source, 'Party location detached');
    const exportedAsset = saved.world.locations.find(location => location.key === source.ids.hamlet)
        .map.document.assets.find(asset => asset.id === 'mara');
    expect(exportedAsset.location).toBe('provisioner');
    expect(exportedAsset.escort).toBeUndefined();
});

test('export rejects raw map and relational row divergence', () => {
    const source = install('Divergent map');
    const row = state.database.prepare(`SELECT m.entry_id FROM map_sites m JOIN entries e ON e.id=m.entry_id
        JOIN map_assets a ON a.entry_id=m.entry_id WHERE e.public_id=? AND a.asset_id='camping-supplies'`).get(source.ids.hamlet);
    state.database.prepare('UPDATE map_assets SET extra_json=json_set(extra_json, \'$.count\', 99) WHERE entry_id=? AND asset_id=\'camping-supplies\'').run(row.entry_id);
    expect(() => exportSource(source, 'Divergent export')).toThrow(expect.objectContaining({ code: 'UNSAFE_WORLD_REFERENCE' }));
    expect(listWorldLibrary(app)).toHaveLength(0);
});

test('active journeys retain absolute timing, cargo, route continuity, and single-arrival behavior', () => {
    const source = install('Journey source');
    const scope = lore.getScopeState(source.chatId);
    const route = structuredClone(scope.value.spatial.routes[0]);
    lore.commitEntries({ scopeId: source.chatId, mutationId: 'bend-route', operations: [], manualWorld: true,
        expectedScopeRevision: scope.revision, geography: { routes: [{
            id: route.id, bends: [{ bearing: 'NE', distance: 2, unit: 'km' }], distance: route.distance + 5,
        }] } });
    const updatedRoute = lore.getScopeState(source.chatId).value.spatial.routes[0];
    Object.assign(route, updatedRoute);
    const setField = (component, path, value, mutationId) => state.commitComponent({
        scope: 'campaign', scopeId: source.chatId, component,
        expectedRevision: state.getComponent('campaign', source.chatId, component).revision,
        mutationId, operations: [{ type: 'set', path, value }],
    });
    setField('tracker', 'currentMemo', '[TIME]\nCurrent Time: 09:00, Day 3\n[/TIME]\nPrivate player note.', 'journey-clock');
    setField('tracker', 'quests', [{ title: 'Private party quest', objective: 'Do not export this.' }], 'journey-quests');
    const departedAtMinutes = 2 * 1440 + 7 * 60;
    const arrivesAtMinutes = 2 * 1440 + 11 * 60;
    const makeJourney = (id, entityId, fromSiteId, toSiteId, entryAreaId, name) => ({
        id, status: 'in_transit', departureOperationId: `depart-${id}`, arrivalOperationId: '',
        fromSiteId, toSiteId, connectionKind: 'route', routeId: route.id, distanceKm: route.distance,
        entryAreaId, departedAtMinutes, departedAtLabel: '07:00, Day 3', travelMinutes: arrivesAtMinutes - departedAtMinutes,
        arrivesAtMinutes, arrivesAtLabel: '11:00, Day 3', startProgress: 0.5, entityId,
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
        makeJourney('caravan', 'caravan-entity', route.from, route.to, route.fromAreaId, 'Salt caravan'),
        makeJourney('delayed-traveler', 'traveler-entity', route.to, route.from, route.toAreaId, 'Delayed traveler'),
    ];
    journeys[1].departedAtMinutes -= 45;
    journeys[1].arrivesAtMinutes += 45;
    journeys[1].travelMinutes += 90;
    journeys[1].delayMinutes = 45;
    setField('map', 'mapEvolutionJourneys', journeys, 'journey-state');
    const saved = exportSource(source, 'Journey library');
    expect(saved.world.simulation.clock).toEqual({ label: '09:00, Day 3', minutes: 3420 });
    expect(saved.world.simulation.map.mapEvolutionJourneys).toHaveLength(2);
    expect(JSON.stringify(saved.world)).not.toContain('Private player note');
    expect(JSON.stringify(saved.world)).not.toContain('Private party quest');
    expect(JSON.stringify(saved.world)).not.toContain('private-thread');
    expect(saved.world.geography.routes[0].bends).toEqual([{ bearing: 'NE', distance: 2, unit: 'km' }]);

    const launched = launch(saved, 'Journey launch');
    const restored = state.getComponent('campaign', launched.chatId, 'map').value.mapEvolutionJourneys;
    expect(restored).toHaveLength(2);
    const restoredCaravan = restored.find(journey => journey.id === 'caravan');
    expect(restoredCaravan.fromSiteId).toBe(launched.ids[route.from]);
    expect(restoredCaravan.toSiteId).toBe(launched.ids[route.to]);
    expect(restoredCaravan.departedAtMinutes).toBe(departedAtMinutes);
    expect(restoredCaravan.arrivesAtMinutes).toBe(arrivesAtMinutes);
    expect(restoredCaravan.checkedJourneyIds).toEqual(['checked-crossing']);
    expect(restoredCaravan.payload.cargo[0].count).toBe(20);
    expect(restoredCaravan.payload.cargo[0].knowledge).toBe('UNREVEALED');
    expect(restoredCaravan.handoff.sourceThreadIds).toBeUndefined();
    expect(restored.find(journey => journey.id === 'delayed-traveler').delayMinutes).toBe(45);
    expect(state.getComponent('campaign', launched.chatId, 'tracker').value.currentMemo).toContain('09:00, Day 3');
    expect(state.getComponent('campaign', launched.chatId, 'tracker').value.quests).toBeUndefined();

    const due = dueJourneysAt(restored, arrivesAtMinutes, { siteIds: [launched.ids[route.to]] });
    expect(due.map(journey => journey.id)).toEqual(['caravan']);
    const destination = lore.getMap(launched.ids[route.to]).document;
    const arrival = applyJourneyArrivalToDocument(destination, restoredCaravan, { currentTime: '11:00, Day 3' });
    expect(arrival.ok).toBe(true);
    expect(arrival.alreadyApplied).not.toBe(true);
    const arrivedAssets = arrival.document.assets.filter(asset => asset.entity_id === 'caravan-entity');
    expect(arrivedAssets).toHaveLength(1);
    expect(arrivedAssets[0].location).toBe(route.toAreaId);
    const repeated = applyJourneyArrivalToDocument(arrival.document, restoredCaravan, { currentTime: '11:00, Day 3' });
    expect(repeated.alreadyApplied).toBe(true);
    expect(repeated.document.assets.filter(asset => asset.entity_id === 'caravan-entity')).toHaveLength(1);
});

test('library mutations replay their original receipts without allocating new identities', () => {
    const source = install('Receipt source');
    const exportRequest = { app, repository: state, chatId: source.chatId, title: 'Receipt world', mutationId: 'export-retry' };
    const exported = exportCampaignWorld(exportRequest);
    const exportRetry = exportCampaignWorld(exportRequest);
    expect(exportRetry.world.id).toBe(exported.world.id);
    expect(exportRetry.world.revision).toBe(exported.world.revision);
    expect(exportRetry.idempotent).toBe(true);
    expect(() => exportCampaignWorld({ ...exportRequest, title: 'Changed request' }))
        .toThrow(expect.objectContaining({ code: 'MUTATION_ID_REUSE' }));
    expect(listWorldLibrary(app)).toHaveLength(1);

    const importRequest = { title: 'Imported receipt', mutationId: 'import-retry' };
    const imported = importWorldLibrary(app, exported.world, importRequest);
    const importRetry = importWorldLibrary(app, exported.world, importRequest);
    expect(importRetry.world.id).toBe(imported.world.id);
    expect(importRetry.idempotent).toBe(true);

    const duplicateRequest = { expectedRevision: exported.world.revision, mutationId: 'duplicate-retry' };
    const duplicate = duplicateWorldLibrary(app, exported.world.id, duplicateRequest);
    const duplicateRetry = duplicateWorldLibrary(app, exported.world.id, duplicateRequest);
    expect(duplicateRetry.world.id).toBe(duplicate.world.id);
    expect(duplicateRetry.idempotent).toBe(true);

    const renameRequest = { title: 'Renamed receipt', expectedRevision: exported.world.revision, mutationId: 'rename-retry' };
    const renamed = renameWorldLibrary(app, exported.world.id, renameRequest);
    const renameRetry = renameWorldLibrary(app, exported.world.id, renameRequest);
    expect(renameRetry.world.id).toBe(renamed.world.id);
    expect(renameRetry.world.revision).toBe(renamed.world.revision);
    expect(renameRetry.idempotent).toBe(true);
    expect(listWorldLibrary(app)).toHaveLength(3);

    const noopRequest = { title: 'Imported receipt', expectedRevision: imported.world.revision, mutationId: 'noop-retry' };
    const noop = renameWorldLibrary(app, imported.world.id, noopRequest);
    const noopRetry = renameWorldLibrary(app, imported.world.id, noopRequest);
    expect(noop.idempotent).toBe(true);
    expect(noopRetry.world.revision).toBe(imported.world.revision);
    expect(noopRetry.idempotent).toBe(true);
});

test('a failed library installation rolls back and the same launch can recover', () => {
    const saved = exportSource(install('Rollback source'));
    const before = chats.listChats({}).length;
    const request = () => launch(saved, 'Rolled back launch');
    chats.testHooks.beforeCommit = () => { throw new Error('injected library commit failure'); };
    expect(request).toThrow('injected library commit failure');
    delete chats.testHooks.beforeCommit;
    expect(chats.listChats({})).toHaveLength(before);
    const recovered = request();
    expect(recovered.chatId).toBeTruthy();
    expect(chats.listChats({})).toHaveLength(before + 1);
});

test('launch retry survives deletion of the saved library entry', () => {
    const saved = exportSource(install('Delete after launch'));
    const first = launch(saved, 'Persistent launch');
    deleteWorldLibrary(app, saved.world.id, { expectedRevision: saved.world.revision, mutationId: 'delete-after-launch' });
    const retry = launch(saved, 'Persistent launch');
    expect(retry.chatId).toBe(first.chatId);
    expect(retry.revision).toBe(first.revision);
    expect(chats.listChats({})).toHaveLength(2);
});

test('export stops on chat-dependent, party, open-thread, and pending-report state', () => {
    const setField = (source, component, path, value, mutationId) => state.commitComponent({
        scope: 'campaign', scopeId: source.chatId, component,
        expectedRevision: state.getComponent('campaign', source.chatId, component).revision,
        mutationId, operations: [{ type: 'set', path, value }],
    });
    const expectFailure = (source, name, code) => expect(() => exportSource(source, name))
        .toThrow(expect.objectContaining({ code }));

    const activeScope = install('Active scope');
    setField(activeScope, 'scheduler', 'mapEvolutionTickScope', 'active', 'active-scope');
    expectFailure(activeScope, 'Active scope export', 'WORLD_CHAT_DEPENDENT_STATE');

    const openThread = install('Open thread');
    setField(openThread, 'map', 'mapEvolutionThreadsBySite', {
        [openThread.ids.hamlet]: [{ id: 'open-thread', status: 'open' }],
    }, 'open-thread');
    expectFailure(openThread, 'Open thread export', 'UNSAFE_WORLD_REFERENCE');

    const partyContact = install('Party contact');
    const tracker = state.getStoredComponent('campaign', partyContact.chatId, 'tracker');
    const trackerValue = { ...tracker.value, partyTravel: {
        scopeId: partyContact.chatId, contact: { journeyId: 'party-journey' },
    } };
    const trackerPayload = JSON.stringify(trackerValue);
    state.database.prepare(`UPDATE multihog_components SET payload=?, checksum=?, revision=revision+1
        WHERE scope_type='campaign' AND scope_id=? AND component_name='tracker'`).run(trackerPayload,
        crypto.createHash('sha256').update(trackerPayload).digest('hex'), partyContact.chatId);
    expectFailure(partyContact, 'Party contact export', 'UNSAFE_WORLD_REFERENCE');

    const partyJourney = install('Party journey');
    setField(partyJourney, 'map', 'mapEvolutionJourneys', [{
        id: 'party-journey', status: 'in_transit', payload: { carrier: { id: 'party', kind: 'PARTY' } },
    }], 'party-journey');
    expectFailure(partyJourney, 'Party journey export', 'UNSAFE_WORLD_REFERENCE');

    const pendingReport = install('Pending report');
    const entry = state.database.prepare('SELECT extra_json FROM entries WHERE public_id=?').get(pendingReport.ids.hamlet);
    const extra = JSON.parse(entry.extra_json);
    extra.extensions = { ...(extra.extensions || {}), rpgWorldProgression: { consolidated: false } };
    state.database.prepare('UPDATE entries SET extra_json=? WHERE public_id=?').run(JSON.stringify(extra), pendingReport.ids.hamlet);
    expectFailure(pendingReport, 'Pending report export', 'WORLD_REPORT_STATE_UNSUPPORTED');

    const progression = install('Progression schedule');
    setField(progression, 'scheduler', 'worldProgressionNextDueAtMinutes', 123, 'progression-schedule');
    expectFailure(progression, 'Progression schedule export', 'WORLD_REPORT_STATE_UNSUPPORTED');
    expect(listWorldLibrary(app)).toHaveLength(0);
});

test('world cadence is restored as campaign overrides without copying global connection settings', () => {
    const source = install('Cadence source');
    const set = (scope, scopeId, component, operations, mutationId) => state.commitComponent({
        scope, scopeId, component,
        expectedRevision: state.getComponent(scope, scopeId, component).revision,
        mutationId, operations,
    });
    set('global', 'current', 'global-config', [
        { type: 'set', path: 'mapEvolutionEnabled', value: false },
        { type: 'set', path: 'mapEvolutionIntervalHours', value: 9 },
        { type: 'set', path: 'mapEvolutionOnSiteIntervalHours', value: 3 },
        { type: 'set', path: 'mapEvolutionOnSiteIntervalMinutes', value: 17 },
        { type: 'set', path: 'mapEvolutionOnSitePreset', value: 'standard' },
        { type: 'set', path: 'connectionProfileId', value: 'private-connection' },
    ], 'cadence-global');
    set('campaign', source.chatId, 'scheduler', [
        { type: 'set', path: 'mapEvolutionTickScope', value: 'all' },
        { type: 'set', path: 'mapEvolutionTickCount', value: 4 },
        { type: 'set', path: 'mapEvolutionTickRandomize', value: false },
        { type: 'set', path: 'use24hTime', value: false },
        { type: 'set', path: 'useDdMmYyFormat', value: true },
    ], 'cadence-scheduler');
    const saved = exportSource(source, 'Cadence world');
    set('global', 'current', 'global-config', [
        { type: 'set', path: 'mapEvolutionIntervalHours', value: 99 },
        { type: 'set', path: 'mapEvolutionEnabled', value: true },
    ], 'cadence-global-changed');
    const launched = launch(saved, 'Cadence launch');
    const scheduler = state.getComponent('campaign', launched.chatId, 'scheduler').value;
    expect(scheduler).toMatchObject({
        mapEvolutionEnabled: false, mapEvolutionIntervalHours: 9,
        mapEvolutionOnSiteIntervalHours: 3, mapEvolutionOnSiteIntervalMinutes: 17,
        mapEvolutionOnSitePreset: 'standard', mapEvolutionTickScope: 'all',
        mapEvolutionTickCount: 4, mapEvolutionTickRandomize: false,
        use24hTime: false, useDdMmYyFormat: true,
    });
    expect(scheduler.connectionProfileId).toBeUndefined();
    expect(state.getComponent('global', 'current', 'global-config').value.mapEvolutionIntervalHours).toBe(99);
});

test('library import rejects excluded, chat-dependent, and dangling state without writing a world', () => {
    const saved = exportSource(install('Strict import source'), 'Strict import');
    const before = listWorldLibrary(app).length;
    const dirty = structuredClone(saved.world);
    dirty.simulation.campaignConfig.quests = [{ title: 'not world state' }];
    expect(() => importWorldLibrary(app, dirty, { mutationId: 'dirty-import' }))
        .toThrow(expect.objectContaining({ code: 'UNSAFE_WORLD_REFERENCE' }));
    const party = structuredClone(saved.world);
    const partyMap = party.locations.find(location => location.map?.document?.areas?.length).map.document;
    partyMap.assets.push({ id: 'party-group', kind: 'GROUP', isPlayer: true, location: partyMap.areas[0].id });
    expect(() => importWorldLibrary(app, party, { mutationId: 'party-import' }))
        .toThrow(expect.objectContaining({ code: 'UNSAFE_WORLD_REFERENCE' }));
    const chronicle = structuredClone(saved.world);
    chronicle.locations.find(location => location.map?.document?.areas?.length).map.document.areas[0].chronicles = [{ text: 'Private account' }];
    expect(() => importWorldLibrary(app, chronicle, { mutationId: 'chronicle-import' }))
        .toThrow(expect.objectContaining({ code: 'UNSAFE_WORLD_REFERENCE' }));
    const active = structuredClone(saved.world);
    active.simulation.scheduler.mapEvolutionTickScope = 'active';
    expect(() => importWorldLibrary(app, active, { mutationId: 'active-import' }))
        .toThrow(expect.objectContaining({ code: 'UNSAFE_WORLD_REFERENCE' }));
    const dangling = structuredClone(saved.world);
    const mapped = dangling.locations.find(location => location.map?.document?.assets?.length);
    mapped.map.document.assets[0].location = 'missing-location';
    expect(() => importWorldLibrary(app, dangling, { mutationId: 'dangling-import' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY' }));
    const incompatible = structuredClone(saved.world);
    const containerMap = incompatible.locations.find(location => {
        const assets = location.map?.document?.assets || [];
        return assets.some(asset => asset.kind === 'CREATURE') && assets.some(asset => asset.kind === 'OBJECT');
    });
    const creature = containerMap.map.document.assets.find(asset => asset.kind === 'CREATURE');
    creature.location = containerMap.map.document.assets.find(asset => asset.kind === 'OBJECT').id;
    expect(() => importWorldLibrary(app, incompatible, { mutationId: 'incompatible-import' }))
        .toThrow(expect.objectContaining({ code: 'INVALID_WORLD_LIBRARY' }));
    expect(listWorldLibrary(app)).toHaveLength(before);
});

test('library import, duplicate, rename, and delete preserve independent identities and retry contracts', () => {
    const source = install('Source');
    expect(listWorldLibrary(app)).toHaveLength(0);
    const saved = exportSource(source, 'Duplicate name');
    const firstImport = importWorldLibrary(app, saved.world, { title: 'Duplicate name', mutationId: 'import-first' });
    const secondImport = importWorldLibrary(app, saved.world, { title: 'Duplicate name', mutationId: 'import-second' });
    expect(firstImport.world.id).not.toBe(secondImport.world.id);
    expect(firstImport.world.geography.worldId).not.toBe(secondImport.world.geography.worldId);
    expect(listWorldLibrary(app)).toHaveLength(3);
    expect(() => importWorldLibrary(app, SALT_BELOW, { mutationId: 'legacy-import' }))
        .toThrow(expect.objectContaining({ code: 'SCENARIO_V1_COMPATIBILITY_REQUIRED' }));
    expect(() => duplicateWorldLibrary(app, saved.world.id, { expectedRevision: saved.world.revision }))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONTRACT_REQUIRED' }));

    const duplicate = duplicateWorldLibrary(app, saved.world.id, {
        expectedRevision: saved.world.revision, mutationId: 'duplicate-world',
    });
    expect(duplicate.world.id).not.toBe(saved.world.id);
    const renamed = renameWorldLibrary(app, duplicate.world.id, {
        title: 'Renamed copy', expectedRevision: duplicate.world.revision, mutationId: 'rename-world',
    });
    expect(renamed.world.title).toBe('Renamed copy');
    expect(renamed.world.revision).toBe(duplicate.world.revision + 1);
    expect(() => renameWorldLibrary(app, duplicate.world.id, {
        title: 'Stale rename', expectedRevision: duplicate.world.revision, mutationId: 'stale-rename',
    })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));

    const deletion = { expectedRevision: renamed.world.revision, mutationId: 'delete-world' };
    expect(deleteWorldLibrary(app, duplicate.world.id, deletion).deleted).toBe(true);
    const repeated = deleteWorldLibrary(app, duplicate.world.id, deletion);
    expect(repeated.idempotent).toBe(true);
    expect(listWorldLibrary(app).some(world => world.id === duplicate.world.id)).toBe(false);
});
