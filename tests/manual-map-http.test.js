import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { expect, test } from '@jest/globals';
import { setConfigFilePath } from '../src/util.js';
import { projectDungeonMapForPlayer, resolveCurrentMapPlacement } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { applyJourneyArrivalToDocument } from '../public/scripts/extensions/multihog/map-transit-lib.js';
import { agentGeography } from '../src/multihog/spatial-context.js';
import { createMapStudio } from '../public/scripts/extensions/multihog/map-studio.js';
setConfigFilePath(path.resolve('../default/config.yaml'));
const { initializeAppStateRoot, closeAppStateRepository } = await import('../src/app-state/registry.js');
const { initializeChatStateRoot, closeChatStateRepository } = await import('../src/chat-state/registry.js');
const { initializeMultihogRoot, closeMultihogRepository } = await import('../src/multihog/registry.js');
const { initializeLorebookRoot, closeLorebookRepository } = await import('../src/lorebooks/registry.js');
const { router } = await import('../src/endpoints/multihog.js');

test('manual map HTTP inspection freezes ownership/revisions; replacement acknowledges once and stale edits fail closed', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-map-http-'));
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));
    let server;
    try {
        initializeAppStateRoot(root);
        const chats = initializeChatStateRoot(directories);
        initializeMultihogRoot(root, { directories, chats });
        const lore = initializeLorebookRoot(root, directories.worlds);
        const chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Map editor', mutationId: 'create-map-chat',
            messages: [{ is_user: false, mes: 'Sera waits. (Location: Ward)' }] });
        const document = { version: 3, site: 'Ward', kind: 'SETTLEMENT', areas: [{ id: 'square', name: 'Square',
            knowledge: 'VISITED', connections: [], geometry: ['Old square.'] }], assets: [
            { id: 'hound', name: 'Hound', kind: 'CREATURE', location: 'square', state: 'ACTIVE', knowledge: 'KNOWN', behavior: 'Follows scents.' },
        ] };
        lore.replaceBook('Mutable label', { entries: { 0: { uid: 0, comment: 'Ward', extensions: { rpgCategory: 'LOC' },
            content: '[CORE]\nPreserve me.\n[/CORE]\n[MAP]\n' + JSON.stringify(document) + '\n[/MAP]' } } }, { scopeId: chat.chatId });
        const siteId = lore.catalog({ scopeId: chat.chatId })[0].id;
        lore.replaceBook('People', { entries: { 0: { uid: 0, comment: 'Sera', content: 'NPC-only body.', extensions: { rpgCategory: 'NPC' } } } }, { scopeId: chat.chatId });
        const app = express(); app.use(express.json());
        app.use((request, _response, next) => { request.user = { directories }; next(); });
        app.use('/api/multihog', router);
        server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
        const post = async (endpoint, body) => {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/multihog/${endpoint}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
        };
        const inspected = await post('maps/inspect', { chatId: chat.chatId, siteId });
        const maps = await post('maps/list', { chatId: chat.chatId });
        expect(maps).toMatchObject({ status: 200, cache: 'no-store', body: { currentLocation: 'Ward' } });
        expect(maps.body.sites.map(row => row.entryId)).toEqual([siteId]); expect(JSON.stringify(maps.body)).not.toContain('NPC-only body');
        const npcs = await post('lore/present-npcs', { chatId: chat.chatId });
        expect(npcs).toMatchObject({ status: 200, cache: 'no-store' });
        expect(npcs.body.entries.map(row => row.label)).toEqual(['Sera']);
        expect(inspected.status).toBe(200); expect(inspected.cache).toBe('no-store');
        expect(inspected.body).toMatchObject({ chatId: chat.chatId, scopeId: chat.chatId, siteId, bookRevision: 1 });
        const draft = createMapStudio(inspected.body.document);
        draft.edit({ geometry: ['New square.'] });
        draft.add('Provisioner');
        draft.add('Storehouse');
        draft.passage('provisioner', { state: 'LOCKED', detail: 'Iron key' });
        const edited = draft.validate();
        const input = { chatId: chat.chatId, siteId, expectedBookRevision: inspected.body.bookRevision,
            expectedRevisions: inspected.body.expectedRevisions, mutationId: 'http-map-edit', command: { type: 'replace-map', document: edited } };
        const result = await post('evolution/sandbox/commit', input);
        expect(result).toMatchObject({ status: 200, body: { mapReplaced: true, entryId: siteId, mutationId: input.mutationId } });
        expect(result.body.document).toBeUndefined();
        expect(await post('evolution/sandbox/commit', input)).toEqual(result);
        const after = lore.readEntries([siteId]);
        expect(after[0].renderedCore).toContain('Preserve me.');
        expect(after[0].fields).toEqual([{ key: 'Overview', value: 'Preserve me.' }]);
        expect(lore.getMap(siteId).document.areas[0].geometry).toContain('New square.');
        expect(await post('evolution/sandbox/commit', { ...input, mutationId: 'stale-map' })).toMatchObject({ status: 409 });
        expect(await post('maps/inspect', { chatId: chat.chatId, siteId: 'LOC:999' })).toMatchObject({ status: 409 });
        expect(await post('evolution/sandbox/commit', { chatId: chat.chatId, siteId, command: input.command })).toMatchObject({ status: 428 });
        expect(lore.readEntries([siteId])).toEqual(after);

        const inspect = async () => (await post('maps/inspect', { chatId: chat.chatId, siteId })).body;
        const before = await inspect();
        const layout = createMapStudio(before.document);
        const point = { x: 54, y: 180 };
        layout.move('provisioner', point);
        const save = { ...input, mutationId: 'layout', expectedBookRevision: before.bookRevision,
            expectedRevisions: before.expectedRevisions, command: { type: 'replace-map', document: layout.validate() } };
        for (const [index, roomPositions] of [{ missing: point }, null, [], ...[-1, 0.1, '12', null, 32769].map(x => ({
            provisioner: { x, y: 10 },
        }))].entries()) {
            expect(await post('evolution/sandbox/commit', { ...save, mutationId: 'invalid-' + index,
                command: { ...save.command, document: { ...save.command.document, roomPositions } },
            })).toMatchObject({ status: 400, body: { code: 'MAP_DOCUMENT_INVALID' } });
        }
        const receipt = await post('evolution/sandbox/commit', save);
        expect(receipt.status).toBe(200);
        expect(await post('evolution/sandbox/commit', save)).toEqual(receipt);
        expect(await post('evolution/sandbox/commit', { ...save, mutationId: 'layout-stale' })).toMatchObject({ status: 409 });
        const saved = await inspect();
        expect(saved.bookRevision).toBe(before.bookRevision + 1);
        expect(saved.document).toEqual({ ...before.document, roomPositions: { provisioner: point } });
        expect(projectDungeonMapForPlayer(saved.document)).toEqual(projectDungeonMapForPlayer(before.document));

        function checkArrivals(map, entrance) {
            const arrive = entryAreaId => applyJourneyArrivalToDocument(map, {
                id: 'guest-trip', fromSiteId: 'LOC:99', toSiteId: siteId, entityId: 'guest-1',
                departedAtMinutes: 0, travelMinutes: 60, arrivesAtMinutes: 60, entryAreaId,
                payload: { carrier: { id: 'guest', kind: 'CREATURE', name: 'Guest', state: 'ACTIVE', knowledge: 'UNREVEALED' } },
            }).document.assets.find(asset => asset.entity_id === 'guest-1').location;
            expect(arrive(null)).toBe(entrance);
            expect(arrive('provisioner')).toBe('provisioner');
            expect(resolveCurrentMapPlacement(map, 'Ward :: Provisioner').area.id).toBe('provisioner');
            const world = { sites: { [siteId]: { x: 0, y: 0, state: 'visited' } }, territories: {}, routes: [] };
            const context = agentGeography(lore, world, lore.catalog({ scopeId: chat.chatId }), []);
            expect(context.neighborhood.entrances).toContainEqual({ id: siteId, entrance: map.areas[0].name });
        }
        checkArrivals(saved.document, 'square');
        const gate = createMapStudio(saved.document, 'Ward :: Provisioner');
        gate.select('square');
        gate.add('Gatehouse');
        gate.setEntrance();
        const entranceSave = { ...save, mutationId: 'gatehouse', expectedBookRevision: saved.bookRevision,
            expectedRevisions: saved.expectedRevisions, command: { type: 'replace-map', document: gate.validate() } };
        const ack = await post('evolution/sandbox/commit', entranceSave);
        expect(ack.status).toBe(200);
        expect(await post('evolution/sandbox/commit', entranceSave)).toEqual(ack);
        expect(await post('evolution/sandbox/commit', { ...save, mutationId: 'old-entrance' })).toMatchObject({ status: 409 });
        const reopenedGate = (await inspect()).document;
        expect(reopenedGate.areas[0]).toMatchObject({ id: 'gatehouse', knowledge: 'UNREVEALED' });
        expect(reopenedGate.assets).toEqual(saved.document.assets);
        expect(projectDungeonMapForPlayer(reopenedGate)).toEqual(projectDungeonMapForPlayer(saved.document));
        checkArrivals(reopenedGate, 'gatehouse');
        const walk = async (from, to) => {
            const { body } = await post('maps/inspect', { chatId: chat.chatId, siteId });
            const reopened = createMapStudio(body.document);
            expect(reopened.map.roomPositions).toEqual({ provisioner: point });
            reopened.select(from);
            expect(reopened.room.connections.some(edge => edge.to === to)).toBe(true);
            const operationId = 'walk-' + to;
            return post('evolution/sandbox/commit', {
                chatId: chat.chatId, siteId, expectedBookRevision: body.bookRevision, expectedRevisions: body.expectedRevisions,
                mutationId: operationId, command: { type: 'map-transaction', transaction: { operation_id: operationId,
                    operations: [{ op: 'MOVE_ASSET', evidence: 'AUTONOMOUS', asset_id: 'hound', from, to, cause: 'Following a scent.' }] } },
            });
        };
        expect(await walk('square', 'provisioner')).toMatchObject({ status: 200 });
        expect(await walk('provisioner', 'storehouse')).toMatchObject({ status: 400, body: { error: expect.stringContaining('LOCKED') } });
        expect(lore.getMap(siteId).document.assets[0].location).toBe('provisioner');
        expect(await walk('provisioner', 'square')).toMatchObject({ status: 200 });
        expect(lore.getMap(siteId).document.assets[0].location).toBe('square');
        const returned = await inspect();
        checkArrivals(returned.document, 'gatehouse');
        expect(returned.document.roomPositions).toEqual({ provisioner: point });
        const reset = createMapStudio(returned.document);
        reset.resetLayout();
        expect((await inspect()).document.roomPositions).toEqual({ provisioner: point });
        expect(await post('evolution/sandbox/commit', {
            ...save, mutationId: 'reset-layout', expectedBookRevision: returned.bookRevision,
            expectedRevisions: returned.expectedRevisions, command: { type: 'replace-map', document: reset.validate() },
        })).toMatchObject({ status: 200 });
        expect((await inspect()).document.roomPositions).toBeUndefined();
    } finally {
        if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
        closeMultihogRepository(root); closeChatStateRepository(root); closeLorebookRepository(root); closeAppStateRepository(root);
        fs.rmSync(root, { recursive: true, force: true });
    }
});
