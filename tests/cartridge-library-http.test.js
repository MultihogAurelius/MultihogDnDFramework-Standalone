import { skillExample } from '../public/scripts/multihog/dice-presets.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { expect, test } from '@jest/globals';
import { setConfigFilePath } from '../src/util.js';
setConfigFilePath(path.resolve('../default/config.yaml'));
const { initializeAppStateRoot, closeAppStateRepository } = await import('../src/app-state/registry.js');
const { initializeChatStateRoot, closeChatStateRepository } = await import('../src/chat-state/registry.js');
const { initializeMultihogRoot, closeMultihogRepository } = await import('../src/multihog/registry.js');
const { closeLorebookRepository } = await import('../src/lorebooks/registry.js');
const { router } = await import('../src/endpoints/multihog.js');

test('Cartridge library operations capture committed source and allocate identities atomically', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-room-http-'));
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));
    let server;
    try {
        initializeAppStateRoot(root);
        const chats = initializeChatStateRoot(directories);
        const repo = initializeMultihogRoot(root, { directories, chats });
        const chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Control Room', mutationId: 'create' });
        const app = express(); app.use(express.json());
        app.use((request, _response, next) => { request.user = { directories }; next(); });
        app.use('/api/multihog', router);
        server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
        const post = async body => {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/multihog/cartridges/commit`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            return { status: response.status, body: await response.json() };
        };
        const base = (operation, mutationId) => ({ operation, mutationId, chatId: chat.chatId, expectedChatRevision: chat.revision,
            expectedGlobalRevision: repo.getComponent('global', 'current', 'global-config').revision,
            expectedCampaignRevision: repo.getComponent('campaign', chat.chatId, 'campaign-config').revision });
        repo.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config', expectedRevision: 0,
            mutationId: 'custom-source', operations: [{ type: 'set', path: 'systemPromptTemplate', value: 'Committed extractor' },
                { type: 'set', path: 'customRng', value: skillExample() }] });
        const create = base({ type: 'create', metadata: { name: 'Rules', description: '', icon: 'G' } }, 'create-library');
        const first = await post(create); expect(first.status).toBe(200); expect(await post(create)).toEqual(first);
        const id = first.body.cartridgeId; expect(id).toMatch(/^[0-9a-f-]{36}$/);
        expect(first.body.cartridge.payload.customRng).toEqual(skillExample());
        expect(first.body.cartridge.payload.systemPromptTemplate).toBe('Committed extractor');
        expect(repo.getComponent('campaign', chat.chatId, 'campaign-config').revision).toBe(1);
        expect(() => repo.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config', expectedRevision: 1,
            mutationId: 'old-array-writer', operations: [{ type: 'set', path: 'gameCartridges', value: [] }] }))
            .toThrow(expect.objectContaining({ code: 'CARTRIDGE_INTENT_REQUIRED' }));
        expect((await post({ ...create, mutationId: 'forged', payload: {} })).status).toBe(400);
        expect((await post({ ...create, mutationId: 'stale' })).status).toBe(409);
        const importedFieldId = 'f337d682-5be3-4e5c-a7bb-6dd1c98891f3';
        const imported = await post(base({ type: 'import', cartridge: { format: 'multihog-game-cartridge', version: 1,
            name: 'Rules', description: '', icon: 'G', payload: { customFields: [{ id: importedFieldId, scope: 'chat', enabled: true,
                tag: 'COURAGE', label: 'Courage', icon: 'C', prompt: 'Track courage', template: '' }] } } }, 'import-library'));
        expect(imported.status).toBe(200); expect(imported.body.cartridge.name).toBe('Rules (2)');
        expect(imported.body.cartridge.payload.customFields[0].id).not.toBe(importedFieldId);
        expect(repo.getComponent('global', 'current', 'global-config').value.trackerModuleDatabase).toBeUndefined();
        const metadata = base({ type: 'metadata', cartridgeId: id, metadata: { name: 'Renamed', description: 'New', icon: 'R' } }, 'rename-library');
        const before = repo.getComponent('global', 'current', 'global-config');
        repo.testHooks.beforeCommit = () => { throw new Error('Injected rollback'); };
        expect((await post(metadata)).status).toBe(500); expect(repo.getComponent('global', 'current', 'global-config')).toEqual(before);
        delete repo.testHooks.beforeCommit;
        const renamed = await post(metadata); expect(renamed.status).toBe(200); expect(renamed.body.cartridge.id).toBe(id);
        expect(renamed.body.cartridge.payload).toEqual(first.body.cartridge.payload);
        const updated = await post(base({ type: 'update', cartridgeId: id }, 'update-library'));
        expect(updated.status).toBe(200); expect(updated.body.cartridge.id).toBe(id);
        expect((await post(base({ type: 'delete', cartridgeId: '__stock__' }, 'delete-stock'))).status).toBe(400);
        const dice = base({ type: 'rng', cartridgeId: id, customRng: skillExample() }, 'edit-dice');
        const edited = await post(dice);
        expect(edited.body.cartridge.payload).toEqual({ ...updated.body.cartridge.payload, customRng: skillExample() });
        expect(await post(dice)).toEqual(edited);
        expect((await post({ ...dice, mutationId: 'stale-dice' })).status).toBe(409);
        expect((await post(base({ ...dice.operation, customRng: { version: 99 } }, 'invalid-dice'))).status).toBe(400);
        expect(repo.getComponent('campaign', chat.chatId, 'campaign-config').value.customRng).toEqual(skillExample());
        expect(() => repo.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: repo.getComponent('global', 'current', 'global-config').revision,
            mutationId: 'direct-default-writer', operations: [{ type: 'set', path: 'newCampaignCartridgeId', value: id }] }))
            .toThrow(expect.objectContaining({ code: 'CARTRIDGE_INTENT_REQUIRED' }));
        expect((await post(base({ type: 'setDefault', cartridgeId: '__stock__' }, 'default-stock'))).status).toBe(400);
        expect((await post(base({ type: 'setDefault', cartridgeId: '00000000-0000-4000-8000-000000000000' }, 'default-missing'))).status).toBe(404);
        const setDefaultNoChat = {
            operation: { type: 'setDefault', cartridgeId: id },
            mutationId: 'default-no-chat',
            chatId: '',
            expectedGlobalRevision: repo.getComponent('global', 'current', 'global-config').revision,
        };
        const chosen = await post(setDefaultNoChat);
        expect(chosen.status).toBe(200);
        expect(chosen.body).toMatchObject({ ok: true, chatId: '', cartridgeId: id, newCampaignCartridgeId: id });
        expect(await post(setDefaultNoChat)).toEqual(chosen);
        expect(repo.getComponent('global', 'current', 'global-config').value.newCampaignCartridgeId).toBe(id);
        expect((await post({ ...setDefaultNoChat, mutationId: 'stale-default' })).status).toBe(409);
        const cleared = await post({
            operation: { type: 'setDefault', cartridgeId: null },
            mutationId: 'clear-default',
            chatId: '',
            expectedGlobalRevision: repo.getComponent('global', 'current', 'global-config').revision,
        });
        expect(cleared.status).toBe(200);
        expect(cleared.body.newCampaignCartridgeId).toBeNull();
        expect(repo.getComponent('global', 'current', 'global-config').value.newCampaignCartridgeId).toBeUndefined();
        const reselected = await post({
            operation: { type: 'setDefault', cartridgeId: id },
            mutationId: 'reselect-default',
            chatId: '',
            expectedGlobalRevision: repo.getComponent('global', 'current', 'global-config').revision,
        });
        expect(reselected.status).toBe(200);
        const deleted = await post(base({ type: 'delete', cartridgeId: id }, 'delete-library'));
        expect(deleted.status).toBe(200);
        expect(repo.getComponent('global', 'current', 'global-config').value.newCampaignCartridgeId).toBeUndefined();
        expect(repo.getComponent('global', 'current', 'global-config').value.gameCartridges).toHaveLength(1);

        // Progression docs: create/update bundles only referenced docs, strips companion actors, preserves explicit shared: [].
        const docShared = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
        const docPlayer = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
        const docCompanionOnly = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
        const docUnselected = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
        const globalRev = repo.getComponent('global', 'current', 'global-config').revision;
        repo.commitComponent({
            scope: 'global', scopeId: 'current', component: 'global-config', expectedRevision: globalRev,
            mutationId: 'seed-prog-library',
            operations: [{
                type: 'set', path: 'progressionLibrary',
                value: [
                    { id: docShared, title: 'Shared Rules', content: 'Shared body' },
                    { id: docPlayer, title: 'Player Rules', content: 'Player body' },
                    { id: docCompanionOnly, title: 'Companion Rules', content: 'Companion body' },
                    { id: docUnselected, title: 'Other Campaign', content: 'Do not bundle' },
                ],
            }],
        });
        const campaignRev = repo.getComponent('campaign', chat.chatId, 'campaign-config').revision;
        repo.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config', expectedRevision: campaignRev,
            mutationId: 'seed-prog-settings',
            operations: [{
                type: 'set', path: 'progressionSettings',
                value: {
                    distribution: 'individual',
                    shared: [docShared],
                    actors: {
                        player: { docs: [docPlayer], preparationDocs: [docPlayer] },
                        'companion-actor-uuid': { docs: [docCompanionOnly] },
                    },
                },
            }],
        });
        const savedProg = await post(base({ type: 'create', metadata: { name: 'Prog Pack', description: '', icon: 'P' } }, 'create-prog-pack'));
        expect(savedProg.status).toBe(200);
        expect(savedProg.body.cartridge.payload.progressionLibrary.map(d => d.id).sort()).toEqual([docShared, docPlayer].sort());
        expect(savedProg.body.cartridge.payload.progressionSettings).toEqual({
            distribution: 'individual',
            shared: [docShared],
            actors: { player: { docs: [docPlayer], preparationDocs: [docPlayer] } },
        });

        // Explicit shared: [] is preserved and bundles zero docs.
        repo.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: repo.getComponent('campaign', chat.chatId, 'campaign-config').revision,
            mutationId: 'empty-shared-prog',
            operations: [{ type: 'set', path: 'progressionSettings', value: { shared: [] } }],
        });
        const savedEmpty = await post(base({ type: 'update', cartridgeId: savedProg.body.cartridgeId }, 'update-empty-shared'));
        expect(savedEmpty.status).toBe(200);
        expect(savedEmpty.body.cartridge.payload.progressionSettings).toEqual({ shared: [] });
        expect(savedEmpty.body.cartridge.payload.progressionLibrary).toBeUndefined();

        // Import reallocates fresh UUIDs, remaps references, keeps 'core', preserves unreferenced imported docs, and rejects bad docs/dangling refs.
        const importedDocId = 'legacy-doc-1';
        const importedExtraDocId = 'legacy-doc-extra';
        const progImport = await post(base({
            type: 'import',
            cartridge: {
                format: 'multihog-game-cartridge', version: 1, name: 'Imported Prog', description: '', icon: 'I',
                payload: {
                    progressionLibrary: [
                        { id: importedDocId, title: 'Imported Guide', content: 'Imported rules' },
                        { id: importedExtraDocId, title: 'Extra Doc', content: 'Optional reference' },
                    ],
                    progressionSettings: {
                        shared: [importedDocId, 'core'],
                        actors: { player: { docs: [importedDocId], preparationDocs: [importedDocId] }, 'old-npc': { docs: [importedExtraDocId] } },
                    },
                },
            },
        }, 'import-prog-pack'));
        expect(progImport.status).toBe(200);
        const importedDocs = progImport.body.cartridge.payload.progressionLibrary;
        expect(importedDocs).toHaveLength(2);
        const remappedMain = importedDocs.find(d => d.title === 'Imported Guide').id;
        expect(remappedMain).toMatch(/^[0-9a-f-]{36}$/);
        expect(remappedMain).not.toBe(importedDocId);
        expect(progImport.body.cartridge.payload.progressionSettings).toEqual({
            shared: [remappedMain, 'core'],
            actors: { player: { docs: [remappedMain], preparationDocs: [remappedMain] } },
        });
        expect((await post(base({
            type: 'import',
            cartridge: {
                format: 'multihog-game-cartridge', version: 1, name: 'Bad Core ID', description: '', icon: 'X',
                payload: { progressionLibrary: [{ id: 'core', title: 'Bad', content: 'No' }] },
            },
        }, 'import-bad-core'))).status).toBe(400);
        expect((await post(base({
            type: 'import',
            cartridge: {
                format: 'multihog-game-cartridge', version: 1, name: 'Dangling', description: '', icon: 'X',
                payload: {
                    progressionLibrary: [{ id: 'd1', title: 'One', content: 'Body' }],
                    progressionSettings: { shared: ['missing-id'] },
                },
            },
        }, 'import-dangling-ref'))).status).toBe(400);

        expect(repo.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
    } finally {
        closeMultihogRepository(root); closeChatStateRepository(root); closeLorebookRepository(root); closeAppStateRepository(root);
        if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
        fs.rmSync(root, { recursive: true, force: true });
    }
});
