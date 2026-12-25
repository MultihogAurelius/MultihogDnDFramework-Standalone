import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(path.resolve('../default/config.yaml'));
const { initializeLorebookRoot, closeLorebookRepository } = await import('../src/lorebooks/registry.js');
const { router } = await import('../src/endpoints/worldinfo.js');

describe('read-only campaign lore catalog HTTP contract', () => {
    let root, repository, server, url;
    beforeEach(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'lore-catalog-http-'));
        const worlds = path.join(root, 'worlds');
        repository = initializeLorebookRoot(root, worlds);
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => { request.user = { directories: { root, worlds } }; next(); });
        app.use('/api/worldinfo', router);
        server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
        url = `http://127.0.0.1:${server.address().port}/api/worldinfo/catalog`;
    });
    afterEach(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        closeLorebookRepository(root);
        fs.rmSync(root, { recursive: true, force: true });
    });
    async function post(body) {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    }

    test('returns exact associated labels and activation state without bodies, logs or reconciliation writes', async () => {
        const book = repository.replaceBook('Human readable name', { entries: {
            0: { uid: 0, comment: 'Sera', key: ['Sera'], content: 'Private body', extensions: { rpgCategory: 'NPC' } },
        } }, { scopeId: 'scope-a' });
        repository.replaceBook('Foreign campaign', { entries: { 0: { uid: 0, comment: 'Foreign', key: [], content: 'Foreign body' } } },
            { scopeId: 'scope-b' });
        const id = book.data.entries[0].extensions.multihogStableId;
        repository.saveScopeState({ scopeId: 'scope-a', expectedRevision: 0, mutationId: 'pin',
            state: { pinnedRouterKeys: [id], routerLog: [{ secret: 'Not part of catalog response' }] } });
        const before = repository.getScopeState('scope-a');
        const result = await post({ scopeId: 'scope-a', includeScopeState: true });
        expect(result.status).toBe(200);
        expect(result.body.books).toEqual(['Human readable name']);
        expect(result.body.entries.map(row => row.id)).toEqual([id]);
        expect(result.body.scopeState).toEqual({ revision: before.revision,
            value: { activeRouterKeys: [], activeWorldKeys: [], pinnedRouterKeys: [id], hiddenLocationIds: [] } });
        expect(JSON.stringify(result.body)).not.toMatch(/Private body|Foreign body|Not part of catalog/);
        expect(repository.getScopeState('scope-a')).toEqual(before);
        expect((await post({ scopeId: 'scope-a' })).body.scopeState).toBeUndefined();
    });

    test('empty scope reads do not create state; missing scope fails closed', async () => {
        const before = repository.database.prepare('SELECT count(*) n FROM scope_state').get().n;
        const result = await post({ scopeId: 'empty-scope', includeScopeState: true });
        expect(result).toEqual({ status: 200, body: { books: [], entries: [], scopeState: {
            revision: 0, value: { activeRouterKeys: [], activeWorldKeys: [], pinnedRouterKeys: [], hiddenLocationIds: [] },
        } } });
        expect(repository.database.prepare('SELECT count(*) n FROM scope_state').get().n).toBe(before);
        expect(await post({ includeScopeState: true })).toMatchObject({ status: 400, body: { code: 'SCOPE_REQUIRED' } });
    });

    test('projects hidden World Map sites and their descendants into hiddenLocationIds without leaking spatial data', async () => {
        const book = repository.replaceBook('Locations', { entries: {
            0: { uid: 0, comment: 'Silt Road', key: ['Silt Road'], content: 'Territory', extensions: { rpgCategory: 'LOC', locationTier: 'T1' } },
            1: { uid: 1, comment: 'Karrow Ford', key: ['Karrow Ford'], content: 'Hidden site', extensions: { rpgCategory: 'LOC', locationTier: 'T2' } },
            2: { uid: 2, comment: 'Ford Approaches', key: ['Ford Approaches'], content: 'Sub-locality', extensions: { rpgCategory: 'LOC', locationTier: 'T3' } },
        } }, { scopeId: 'scope-hidden' });
        const t1 = book.data.entries[0].extensions.multihogStableId;
        const t2 = book.data.entries[1].extensions.multihogStableId;
        const t3 = book.data.entries[2].extensions.multihogStableId;
        const getRowId = publicId => repository.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(publicId).id;
        repository.database.prepare('UPDATE entries SET parent_id = ? WHERE id = ?').run(getRowId(t1), getRowId(t2));
        repository.database.prepare('UPDATE entries SET parent_id = ? WHERE id = ?').run(getRowId(t2), getRowId(t3));
        const spatial = {
            worldId: 'world-1',
            initialized: true,
            territories: { [t1]: { x: 0, y: 0, radius: 10, confirmed: true } },
            sites: { [t2]: { x: 4, y: 0, state: 'hidden', learned: 'Secret crossing notes' } },
            routes: [],
        };
        repository.database.prepare('INSERT INTO scope_state(scope_id, state_json, revision, updated_at) VALUES (?, ?, 1, ?)').run(
            'scope-hidden', JSON.stringify({ spatial }), Date.now(),
        );
        const result = await post({ scopeId: 'scope-hidden', includeScopeState: true });
        expect(result.status).toBe(200);
        expect(result.body.scopeState.value.hiddenLocationIds.sort()).toEqual([t2, t3].sort());
        expect(JSON.stringify(result.body)).not.toMatch(/Secret crossing notes|"radius":10|"worldId"/);
    });
});
