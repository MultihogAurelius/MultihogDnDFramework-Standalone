import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { expect, test } from '@jest/globals';
import { setConfigFilePath } from '../src/util.js';
setConfigFilePath(path.resolve('../default/config.yaml'));
const { initializeAppStateRoot, closeAppStateRepository } = await import('../src/app-state/registry.js');
const { initializeChatStateRoot, closeChatStateRepository } = await import('../src/chat-state/registry.js');
const { initializeMultihogRoot, closeMultihogRepository, getMultihogRepository, getMultihogStatus } = await import('../src/multihog/registry.js');
const { initializeLorebookRoot, closeLorebookRepository } = await import('../src/lorebooks/registry.js');
const { router } = await import('../src/endpoints/multihog.js');
const { installWorld } = await import('../src/multihog/world-package.js');
const { SALT_BELOW } = await import('../public/scripts/multihog/world-package.js');
const { runWorldSimulationTick } = await import('../src/multihog/world-simulation-worker.js');
const { WorldSimulationRuntime } = await import('../src/multihog/world-simulation.js');
const { exportCampaignWorld } = await import('../src/multihog/world-library.js');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeDirectories(root) {
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));
    return directories;
}

function initializeUser(root, directories) {
    const appState = initializeAppStateRoot(root);
    const chats = initializeChatStateRoot(directories);
    const state = initializeMultihogRoot(root, { directories, chats });
    const lore = initializeLorebookRoot(root, directories.worlds);
    return { appState, chats, lore, state };
}

async function startServer(resolveDirectories) {
    const app = express(); app.use(express.json());
    app.use((request, _response, next) => { request.user = { directories: resolveDirectories(request) }; next(); });
    app.use('/api/multihog', router);
    return new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
}

function postTo(server) {
    return async (endpoint, body, headers = {}) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/multihog/${endpoint}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
    };
}

async function stopServer(server, roots) {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    for (const root of roots) {
        closeMultihogRepository(root); closeChatStateRepository(root); closeLorebookRepository(root); closeAppStateRepository(root);
    }
}

function forumEventReader(reader) {
    let buffered = '';
    return async () => {
        while (!buffered.includes('\n\n')) {
            const chunk = await reader.read();
            if (chunk.done) throw new Error('Forum stream ended before an event.');
            buffered += chunk.value;
        }
        const end = buffered.indexOf('\n\n');
        const event = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        return { id: event.match(/^id: (\d+)/m)?.[1], data: JSON.parse(event.match(/^data: (.*)/m)[1]) };
    };
}

test('the Writers’ Room streams committed posts, resumes by sequence, and enforces world ownership', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-http-'));
    const first = makeDirectories(path.join(root, 'first'));
    const second = makeDirectories(path.join(root, 'second'));
    const lifetime = new AbortController();
    let server;
    try {
        const { appState, chats, lore, state } = initializeUser(first.root, first);
        initializeUser(second.root, second);
        const runtime = new WorldSimulationRuntime({ database: state.database, repository: state, lore, app: appState });
        const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Source campaign', mutationId: 'forum-source', world: SALT_BELOW });
        const library = exportCampaignWorld({ app: appState, repository: state, chatId: source.chatId,
            title: 'Forum HTTP', mutationId: 'forum-export' });
        const { worldId, revision } = runtime.create({ libraryWorldId: library.world.id,
            expectedLibraryRevision: library.world.revision, mutationId: 'forum-world' });
        const profile = state.saveGenerationProfile({ name: 'Scripted', provider: 'openai', mutationId: 'forum-profile', expectedRevision: 0 });
        server = await startServer(request => request.get('x-user') === 'second' ? second : first);
        const endpoint = `http://127.0.0.1:${server.address().port}/api/multihog/worlds/simulation/forum/stream?worldId=${worldId}`;
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(4000)]);
        const foreign = await fetch(endpoint, { headers: { 'x-user': 'second' }, signal });
        expect(foreign.status).toBe(404);
        await foreign.body.cancel();
        const response = await fetch(endpoint, { signal });
        expect(response.headers.get('content-type')).toContain('text/event-stream');
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        const nextFrame = forumEventReader(reader);
        expect(await nextFrame()).toMatchObject({ id: '0', data: { enabled: false, reset: true, posts: [] } });
        expect(await postTo(server)('worlds/simulation/forum',
            { worldId, expectedRevision: revision, mutationId: 'forum-on', enabled: true })).toMatchObject({ status: 200 });
        expect(await nextFrame()).toMatchObject({ id: '0', data: { enabled: true, posts: [] } });

        // Verify dedicated + knowledgeBoundary flags flow through the endpoint
        expect(await postTo(server)('worlds/simulation/forum',
            { worldId, expectedRevision: revision + 1, mutationId: 'forum-dedicated', enabled: true,
                dedicated: true, knowledgeBoundary: false })).toMatchObject({ status: 200 });
        expect(await nextFrame()).toMatchObject({ id: '0', data: { enabled: true, dedicated: true, knowledgeBoundary: false, posts: [] } });
        // Reset back to defaults for the rest of the test
        expect(await postTo(server)('worlds/simulation/forum',
            { worldId, expectedRevision: revision + 2, mutationId: 'forum-reset', enabled: true,
                dedicated: false, knowledgeBoundary: true })).toMatchObject({ status: 200 });
        expect(await nextFrame()).toMatchObject({ id: '0', data: { enabled: true, dedicated: false, knowledgeBoundary: true, posts: [] } });

        const site = lore.listMaps({ scopeId: worldId })[0];
        const queued = runtime.queueTick({ worldId, expectedRevision: revision + 3, mutationId: 'forum-tick',
            profileId: profile.id, expectedProfileRevision: profile.revision, options: { siteIds: [site.entryId], advanceMinutes: 60 } });
        const pitch = 'Could the roads close before sunset?';
        const provider = { async *dispatch() {
            yield { type: 'delta', text: JSON.stringify({ noop: true, forum: [{ channel: 'room', text: pitch }] }) };
            yield { type: 'done' };
        } };
        const result = await runWorldSimulationTick({ runtime, ...queued, coordinator: { provider, readSecret: () => '' } });
        expect(result.run.status).toBe('finalized');
        expect(await nextFrame()).toMatchObject({ id: '1', data: { reset: false,
            posts: [{ siteId: site.entryId, text: pitch, parent: null }] } });
        await reader.cancel();
        const reconnected = await fetch(endpoint, { headers: { 'Last-Event-ID': '1' }, signal });
        const resumedReader = reconnected.body.pipeThrough(new TextDecoderStream()).getReader();
        const nextResumed = forumEventReader(resumedReader);
        expect(await nextResumed()).toMatchObject({ id: '1', data: { enabled: true, reset: false, posts: [] } });
        const disable = { worldId, expectedRevision: revision + 4, mutationId: 'forum-off', enabled: false };
        expect(await postTo(server)('worlds/simulation/forum', { ...disable, expectedRevision: revision })).toMatchObject({ status: 409 });
        expect(await postTo(server)('worlds/simulation/forum', disable)).toMatchObject({ status: 200 });
        expect(await nextResumed()).toMatchObject({ id: '1', data: { enabled: false, reset: false, posts: [] } });
        await resumedReader.cancel();
        const timeline = await postTo(server)('worlds/simulation/timeline', { worldId, includePayload: true });
        expect(JSON.stringify(timeline.body)).not.toContain(pitch);
    } finally {
        lifetime.abort();
        await stopServer(server, [first.root, second.root]);
        fs.rmSync(root, { force: true, recursive: true });
    }
});

test('World library HTTP routes manage saved worlds with revision and mutation contracts', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-library-http-'));
    const directories = makeDirectories(root);
    let server;
    try {
        const { appState, chats, lore, state } = initializeUser(root, directories);
        const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Source campaign', mutationId: 'install-source', world: SALT_BELOW });
        server = await startServer(() => directories);
        const post = postTo(server);

        // POST /worlds/list - empty library
        const empty = await post('worlds/list', {});
        expect(empty).toMatchObject({ status: 200, cache: 'no-store', body: { worlds: [] } });

        // POST /worlds/export - export binds to the exact loaded chat revision
        const missingToken = await post('worlds/export', { chatId: source.chatId, expectedChatRevision: 1,
            name: 'No token', mutationId: 'export-no-token' });
        expect(missingToken).toMatchObject({ status: 428, cache: 'no-store', body: { code: 'LOAD_TOKEN_REQUIRED' } });
        const moved = chats.getLoadIdentity(source.chatId);
        chats.renameChat({ chatId: source.chatId, name: 'Source campaign renamed', expectedRevision: moved.revision,
            loadToken: moved.loadToken, mutationId: 'rename-source-chat' });
        const staleChat = await post('worlds/export', { chatId: source.chatId, expectedChatRevision: moved.revision,
            loadToken: moved.loadToken, name: 'Stale chat', mutationId: 'export-stale-chat' });
        expect(staleChat).toMatchObject({ status: 409, cache: 'no-store', body: { code: 'REVISION_CONFLICT' } });
        const identity = chats.getLoadIdentity(source.chatId);
        const exportRequest = { chatId: source.chatId, expectedChatRevision: identity.revision, loadToken: identity.loadToken,
            name: 'Library world', mutationId: 'export-http' };
        const globalRevision = state.getComponent('global', 'current', 'global-config').revision;
        expect(await post('worlds/export', { ...exportRequest, expectedGlobalRevision: globalRevision + 1,
            mutationId: 'export-stale-global' })).toMatchObject({ status: 409, cache: 'no-store', body: { code: 'REVISION_CONFLICT' } });
        const exported = await post('worlds/export', exportRequest);
        expect(exported.status).toBe(200);
        expect(exported.cache).toBe('no-store');
        expect(exported.body.idempotent).toBe(false);
        expect(exported.body.world.format).toBe('multihog-world-library');
        expect(exported.body.world.version).toBe(1);
        expect(exported.body.world.id).toMatch(UUID_PATTERN);
        expect(exported.body.world.title).toBe('Library world');
        expect(exported.body.world.revision).toBe(1);
        expect(exported.body.world.geography.worldId).toMatch(UUID_PATTERN);
        expect(exported.body.world.locations.length).toBeGreaterThan(0);
        expect(exported.body.summary).toMatchObject({ id: exported.body.world.id, title: 'Library world', revision: 1 });
        expect(exported.body.source.chatRevision).toBe(identity.revision);
        const worldId = exported.body.world.id;
        const exportedWorld = exported.body.world;
        // exact retry replays the original receipt without allocating a new world
        const exportRetry = await post('worlds/export', exportRequest);
        expect(exportRetry.status).toBe(200);
        expect(exportRetry.body).toEqual({ ...exported.body, idempotent: true });
        // the same mutation ID with a changed request is a conflict, not a duplicate write
        const exportReuse = await post('worlds/export', { ...exportRequest, name: 'Changed title' });
        expect(exportReuse).toMatchObject({ status: 409, cache: 'no-store', body: { code: 'MUTATION_ID_REUSE' } });
        // a stale world-scope revision is a 409, never a 500
        const staleScope = await post('worlds/export', { ...exportRequest, expectedScopeRevision: 999, mutationId: 'export-stale-scope' });
        expect(staleScope).toMatchObject({ status: 409, body: { code: 'REVISION_CONFLICT' } });

        // POST /worlds/list - the saved world is listed
        const listed = await post('worlds/list', {});
        expect(listed.status).toBe(200);
        expect(listed.cache).toBe('no-store');
        expect(listed.body.worlds).toHaveLength(1);
        expect(listed.body.worlds[0]).toMatchObject({ id: worldId, title: 'Library world', revision: 1 });

        // POST /worlds/preview
        const preview = await post('worlds/preview', { worldId, expectedRevision: 1 });
        expect(preview.status).toBe(200);
        expect(preview.cache).toBe('no-store');
        expect(preview.body.revision).toBe(1);
        expect(preview.body.package.id).toBe(worldId);
        expect(preview.body.package.format).toBe('multihog-world-library');
        expect(preview.body.world).toMatchObject({ id: worldId, title: 'Library world', revision: 1 });
        expect(await post('worlds/preview', { worldId, expectedRevision: 2 }))
            .toMatchObject({ status: 409, cache: 'no-store', body: { code: 'REVISION_CONFLICT' } });
        expect(await post('worlds/preview', { worldId: 'not-a-uuid', expectedRevision: 1 }))
            .toMatchObject({ status: 400, body: { code: 'INVALID_WORLD_ID' } });
        expect(await post('worlds/preview', { worldId }))
            .toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });
        expect(await post('worlds/preview', { worldId: crypto.randomUUID(), expectedRevision: 1 }))
            .toMatchObject({ status: 404, cache: 'no-store', body: { code: 'WORLD_NOT_FOUND' } });
        expect(await post('worlds/preview', {})).toMatchObject({ status: 400, body: { code: 'INVALID_WORLD_ID' } });

        // POST /worlds/import - a second copy with fresh identities
        const importRequest = { package: exportedWorld, title: 'Imported world', mutationId: 'import-http' };
        const imported = await post('worlds/import', importRequest);
        expect(imported.status).toBe(200);
        expect(imported.cache).toBe('no-store');
        expect(imported.body.idempotent).toBe(false);
        expect(imported.body.world.id).toMatch(UUID_PATTERN);
        expect(imported.body.world.id).not.toBe(worldId);
        expect(imported.body.world.title).toBe('Imported world');
        expect(imported.body.world.revision).toBe(1);
        expect(imported.body.world.geography.worldId).not.toBe(exportedWorld.geography.worldId);
        expect(imported.body.summary.id).toBe(imported.body.world.id);
        const importRetry = await post('worlds/import', importRequest);
        expect(importRetry.body).toEqual({ ...imported.body, idempotent: true });
        const importedId = imported.body.world.id;
        // malformed imports are client errors, never 500s
        const broken = await post('worlds/import', { package: { format: 'multihog-world-library', version: 1 }, mutationId: 'import-broken' });
        expect(broken).toMatchObject({ status: 400, cache: 'no-store', body: { code: 'INVALID_WORLD_LIBRARY' } });
        const scenario = await post('worlds/import', { package: SALT_BELOW, mutationId: 'import-scenario' });
        expect(scenario).toMatchObject({ status: 400, body: { code: 'SCENARIO_V1_COMPATIBILITY_REQUIRED' } });
        const emptyImport = await post('worlds/import', { mutationId: 'import-empty' });
        expect(emptyImport).toMatchObject({ status: 400, body: { code: 'INVALID_WORLD_LIBRARY' } });
        const noMutation = await post('worlds/import', { package: exportedWorld });
        expect(noMutation).toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });
        const importReuse = await post('worlds/import', { ...importRequest, title: 'Changed import' });
        expect(importReuse).toMatchObject({ status: 409, body: { code: 'MUTATION_ID_REUSE' } });

        // POST /worlds/rename
        const renameRequest = { worldId, name: 'Renamed world', expectedRevision: 1, mutationId: 'rename-http' };
        const renamed = await post('worlds/rename', renameRequest);
        expect(renamed.status).toBe(200);
        expect(renamed.cache).toBe('no-store');
        expect(renamed.body.idempotent).toBe(false);
        expect(renamed.body.world.title).toBe('Renamed world');
        expect(renamed.body.world.revision).toBe(2);
        const renameRetry = await post('worlds/rename', renameRequest);
        expect(renameRetry.body).toEqual({ ...renamed.body, idempotent: true });
        expect(await post('worlds/rename', { ...renameRequest, mutationId: 'rename-stale' }))
            .toMatchObject({ status: 409, body: { code: 'REVISION_CONFLICT' } });
        // a no-op rename keeps the revision and replays idempotently
        const noopRequest = { worldId, name: 'Renamed world', expectedRevision: 2, mutationId: 'rename-noop' };
        const noop = await post('worlds/rename', noopRequest);
        expect(noop.status).toBe(200);
        expect(noop.body.idempotent).toBe(true);
        expect(noop.body.world.revision).toBe(2);
        expect(await post('worlds/rename', noopRequest)).toEqual(noop);
        expect(await post('worlds/rename', { worldId, name: 'X', mutationId: 'rename-missing-rev' }))
            .toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });
        expect(await post('worlds/rename', { worldId: 'bad-id', name: 'X', expectedRevision: 1, mutationId: 'rename-bad-id' }))
            .toMatchObject({ status: 400, body: { code: 'INVALID_WORLD_ID' } });
        expect(await post('worlds/rename', { worldId, name: '   ', expectedRevision: 2, mutationId: 'rename-bad-name' }))
            .toMatchObject({ status: 400, body: { code: 'INVALID_WORLD_NAME' } });
        expect(await post('worlds/rename', { worldId, name: 'X', expectedRevision: 2 }))
            .toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });
        expect(await post('worlds/rename', { worldId: crypto.randomUUID(), name: 'X', expectedRevision: 1, mutationId: 'rename-missing' }))
            .toMatchObject({ status: 404, body: { code: 'WORLD_NOT_FOUND' } });

        // POST /worlds/duplicate
        const duplicateRequest = { worldId, expectedRevision: 2, mutationId: 'duplicate-http' };
        const duplicated = await post('worlds/duplicate', duplicateRequest);
        expect(duplicated.status).toBe(200);
        expect(duplicated.cache).toBe('no-store');
        expect(duplicated.body.idempotent).toBe(false);
        expect(duplicated.body.world.id).toMatch(UUID_PATTERN);
        expect(duplicated.body.world.id).not.toBe(worldId);
        expect(duplicated.body.world.title).toBe('Renamed world copy');
        expect(duplicated.body.world.revision).toBe(1);
        const duplicateRetry = await post('worlds/duplicate', duplicateRequest);
        expect(duplicateRetry.body).toEqual({ ...duplicated.body, idempotent: true });
        const duplicatedId = duplicated.body.world.id;
        expect(await post('worlds/duplicate', { worldId, mutationId: 'duplicate-missing-rev' }))
            .toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });
        expect(await post('worlds/duplicate', { ...duplicateRequest, expectedRevision: 1, mutationId: 'duplicate-stale' }))
            .toMatchObject({ status: 409, body: { code: 'REVISION_CONFLICT' } });
        expect(await post('worlds/duplicate', { ...duplicateRequest, worldId: crypto.randomUUID(), mutationId: 'duplicate-missing' }))
            .toMatchObject({ status: 404, body: { code: 'WORLD_NOT_FOUND' } });

        // POST /worlds/launch - install the saved world as a new campaign
        const launchRequest = { worldId, expectedWorldRevision: 2, ownerKey: 'fixture', name: 'Launched campaign', mutationId: 'launch-http' };
        const launched = await post('worlds/launch', launchRequest);
        expect(launched.status).toBe(200);
        expect(launched.cache).toBe('no-store');
        expect(launched.body.chatId).toMatch(UUID_PATTERN);
        expect(launched.body.chatId).not.toBe(source.chatId);
        expect(launched.body.revision).toBeGreaterThanOrEqual(1);
        expect(launched.body.loadToken).toBeTruthy();
        expect(Object.keys(launched.body.ids || {}).length).toBeGreaterThan(0);
        expect(chats.listChats({})).toHaveLength(2);
        const launchRetry = await post('worlds/launch', launchRequest);
        expect(launchRetry.status).toBe(200);
        expect(launchRetry.body).toEqual(launched.body);
        // launch validation errors are client errors, never 500s
        expect(await post('worlds/launch', { ...launchRequest, reuseFreshChat: 'yes', mutationId: 'launch-bad-reuse' }))
            .toMatchObject({ status: 400, cache: 'no-store', body: { code: 'INVALID_WORLD_TARGET' } });
        expect(await post('worlds/launch', { ...launchRequest, reuseFreshChat: true, chatId: undefined,
            mutationId: 'launch-missing-reuse-target' }))
            .toMatchObject({ status: 400, cache: 'no-store', body: { code: 'INVALID_WORLD_TARGET' } });
        expect(await post('worlds/launch', { ...launchRequest, ownerKey: 'missing-narrator', mutationId: 'launch-bad-owner' }))
            .toMatchObject({ status: 400, body: { code: 'INVALID_NARRATOR_OWNER' } });
        expect(await post('worlds/launch', { ...launchRequest, kind: 'group', mutationId: 'launch-group' }))
            .toMatchObject({ status: 400, body: { code: 'GROUP_CHAT_UNSUPPORTED' } });
        expect(await post('worlds/launch', { worldId, ownerKey: 'fixture', name: 'X', mutationId: 'launch-missing-rev' }))
            .toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });
        expect(await post('worlds/launch', { worldId, expectedWorldRevision: 2, ownerKey: 'fixture', name: 'X' }))
            .toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });
        expect(await post('worlds/launch', { ...launchRequest, name: 'Stale launch', expectedWorldRevision: 1, mutationId: 'launch-stale' }))
            .toMatchObject({ status: 409, cache: 'no-store', body: { code: 'REVISION_CONFLICT' } });
        expect(await post('worlds/launch', { ...launchRequest, name: '', mutationId: 'launch-bad-name' }))
            .toMatchObject({ status: 400, body: { code: 'INVALID_WORLD_TARGET' } });
        expect(await post('worlds/launch', { ...launchRequest, worldId: 'bad-id', mutationId: 'launch-bad-id' }))
            .toMatchObject({ status: 400, body: { code: 'INVALID_WORLD_ID' } });

        // POST /worlds/launch with fresh-chat reuse
        const fresh = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Fresh draft', mutationId: 'fresh-draft' });
        const reuseRequest = { worldId, expectedWorldRevision: 2, ownerKey: 'fixture', name: 'Reused campaign', mutationId: 'launch-reuse',
            reuseFreshChat: true, chatId: fresh.chatId, expectedChatRevision: fresh.revision, loadToken: fresh.loadToken };
        const reused = await post('worlds/launch', reuseRequest);
        expect(reused.status).toBe(200);
        expect(reused.cache).toBe('no-store');
        expect(reused.body.chatId).toBe(fresh.chatId);
        expect(reused.body.revision).toBe(fresh.revision + 1);
        expect(reused.body.reused).toBe(true);
        expect(chats.listChats({})).toHaveLength(3);
        const reuseRetry = await post('worlds/launch', reuseRequest);
        expect(reuseRetry.body).toEqual(reused.body);
        // a populated chat can no longer be reused
        const populated = chats.getLoadIdentity(fresh.chatId);
        expect(await post('worlds/launch', { ...reuseRequest, mutationId: 'launch-reuse-again',
            expectedChatRevision: populated.revision, loadToken: populated.loadToken }))
            .toMatchObject({ status: 409, body: { code: 'CHAT_NOT_UNTOUCHED' } });

        // POST /worlds/delete
        expect(await post('worlds/delete', { worldId, expectedRevision: 1, mutationId: 'delete-stale' }))
            .toMatchObject({ status: 409, body: { code: 'REVISION_CONFLICT' } });
        const deleteRequest = { worldId, expectedRevision: 2, mutationId: 'delete-http' };
        const deleted = await post('worlds/delete', deleteRequest);
        expect(deleted.status).toBe(200);
        expect(deleted.cache).toBe('no-store');
        expect(deleted.body).toMatchObject({ deleted: true, idempotent: false, revision: 2 });
        const deleteRetry = await post('worlds/delete', deleteRequest);
        expect(deleteRetry.body).toEqual({ ...deleted.body, idempotent: true });
        expect(await post('worlds/delete', { worldId: crypto.randomUUID(), expectedRevision: 1, mutationId: 'delete-missing' }))
            .toMatchObject({ status: 404, cache: 'no-store', body: { code: 'WORLD_NOT_FOUND' } });
        expect(await post('worlds/delete', { worldId, mutationId: 'delete-missing-rev' }))
            .toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });
        expect(await post('worlds/delete', { worldId: 'bad-id', expectedRevision: 1, mutationId: 'delete-bad-id' }))
            .toMatchObject({ status: 400, body: { code: 'INVALID_WORLD_ID' } });
        expect(await post('worlds/delete', { worldId, expectedRevision: 2 }))
            .toMatchObject({ status: 428, body: { code: 'REVISION_CONTRACT_REQUIRED' } });

        // the library now holds only the imported and duplicated copies
        const afterDelete = await post('worlds/list', {});
        expect(afterDelete.body.worlds.map(world => world.id).sort()).toEqual([importedId, duplicatedId].sort());
        expect(await post('worlds/preview', { worldId, expectedRevision: 2 }))
            .toMatchObject({ status: 404, body: { code: 'WORLD_NOT_FOUND' } });
        // an exact launch retry still returns its original receipt after the saved world was deleted
        const launchAfterDelete = await post('worlds/launch', launchRequest);
        expect(launchAfterDelete.status).toBe(200);
        expect(launchAfterDelete.body).toEqual(launched.body);
        expect(chats.listChats({})).toHaveLength(3);

        // a malformed JSON body is rejected with 400 by the JSON parser, not a 500
        const malformed = await fetch(`http://127.0.0.1:${server.address().port}/api/multihog/worlds/preview`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"worldId":',
        });
        expect(malformed.status).toBe(400);

        expect(appState.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
    } finally {
        await stopServer(server, [root]);
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('an exact export retry replays after the source chat changes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-library-http-retry-'));
    const directories = makeDirectories(root);
    let server;
    try {
        const { chats, lore } = initializeUser(root, directories);
        const source = installWorld(chats, lore, {
            ownerKey: 'fixture', name: 'Retry source', mutationId: 'retry-source', world: SALT_BELOW,
        });
        server = await startServer(() => directories);
        const post = postTo(server);
        const identity = chats.getLoadIdentity(source.chatId);
        const request = { chatId: source.chatId, expectedChatRevision: identity.revision, loadToken: identity.loadToken,
            name: 'Retry world', mutationId: 'export-retry-after-change' };
        const first = await post('worlds/export', request);
        expect(first.status).toBe(200);
        const current = chats.getLoadIdentity(source.chatId);
        chats.renameChat({ chatId: source.chatId, name: 'Source renamed', expectedRevision: current.revision,
            loadToken: current.loadToken, mutationId: 'rename-retry-source' });
        const retry = await post('worlds/export', request);
        expect(retry.status).toBe(200);
        expect(retry.body).toEqual({ ...first.body, idempotent: true });
        expect((await post('worlds/list', {})).body.worlds).toHaveLength(1);
    } finally {
        await stopServer(server, [root]);
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('World library HTTP routes isolate saved worlds per user', async () => {
    const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'world-library-http-a-'));
    const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'world-library-http-b-'));
    const directoriesA = makeDirectories(rootA);
    const directoriesB = makeDirectories(rootB);
    let server;
    try {
        const { chats: chatsA, lore: loreA } = initializeUser(rootA, directoriesA);
        const { chats: chatsB } = initializeUser(rootB, directoriesB);
        chatsB.createChat({ kind: 'character', ownerKey: 'fixture', name: 'User B chat', mutationId: 'b-chat' });
        const source = installWorld(chatsA, loreA, { ownerKey: 'fixture', name: 'User A campaign', mutationId: 'install-a', world: SALT_BELOW });
        const identityA = chatsA.getLoadIdentity(source.chatId);
        server = await startServer(request => request.headers['x-test-user'] === 'b' ? directoriesB : directoriesA);
        const post = postTo(server);
        const asA = (endpoint, body) => post(endpoint, body, { 'x-test-user': 'a' });
        const asB = (endpoint, body) => post(endpoint, body, { 'x-test-user': 'b' });

        const exported = await asA('worlds/export', { chatId: source.chatId, expectedChatRevision: identityA.revision,
            loadToken: identityA.loadToken, name: 'User A world', mutationId: 'export-a' });
        expect(exported.status).toBe(200);
        expect(exported.cache).toBe('no-store');
        const worldId = exported.body.world.id;

        // user B cannot see, preview, rename, delete or launch user A's saved world
        expect(await asB('worlds/list', {})).toMatchObject({ status: 200, cache: 'no-store', body: { worlds: [] } });
        expect(await asB('worlds/preview', { worldId, expectedRevision: 1 }))
            .toMatchObject({ status: 404, cache: 'no-store', body: { code: 'WORLD_NOT_FOUND' } });
        expect(await asB('worlds/rename', { worldId, name: 'Stolen', expectedRevision: 1, mutationId: 'rename-b' }))
            .toMatchObject({ status: 404, body: { code: 'WORLD_NOT_FOUND' } });
        expect(await asB('worlds/delete', { worldId, expectedRevision: 1, mutationId: 'delete-b' }))
            .toMatchObject({ status: 404, body: { code: 'WORLD_NOT_FOUND' } });
        expect(await asB('worlds/launch', { worldId, expectedWorldRevision: 1, ownerKey: 'fixture', name: 'B launch', mutationId: 'launch-b' }))
            .toMatchObject({ status: 404, body: { code: 'WORLD_NOT_FOUND' } });
        expect(chatsB.listChats({})).toHaveLength(1);

        // user A still sees exactly one saved world
        const listA = await asA('worlds/list', {});
        expect(listA.body.worlds).toHaveLength(1);
        expect(listA.body.worlds[0].id).toBe(worldId);

        // user B can import its own copy; the libraries stay independent
        const importedB = await asB('worlds/import', { package: exported.body.world, title: 'User B copy', mutationId: 'import-b' });
        expect(importedB.status).toBe(200);
        expect(importedB.body.world.id).not.toBe(worldId);
        expect((await asA('worlds/list', {})).body.worlds).toHaveLength(1);
        const listB = await asB('worlds/list', {});
        expect(listB.body.worlds).toHaveLength(1);
        expect(listB.body.worlds[0].id).toBe(importedB.body.world.id);
    } finally {
        await stopServer(server, [rootA, rootB]);
        fs.rmSync(rootA, { recursive: true, force: true });
        fs.rmSync(rootB, { recursive: true, force: true });
    }
});

test('concurrent identical world mutations replay one receipt', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-library-http-concurrent-'));
    const directories = makeDirectories(root);
    let server;
    try {
        const { chats, lore } = initializeUser(root, directories);
        const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Concurrent source', mutationId: 'install-concurrent', world: SALT_BELOW });
        server = await startServer(() => directories);
        const post = postTo(server);
        const identity = chats.getLoadIdentity(source.chatId);
        const request = { chatId: source.chatId, expectedChatRevision: identity.revision, loadToken: identity.loadToken,
            name: 'Concurrent world', mutationId: 'export-concurrent' };
        const [first, second] = await Promise.all([post('worlds/export', request), post('worlds/export', request)]);
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        expect(first.body.world.id).toBe(second.body.world.id);
        expect(first.body.world.revision).toBe(second.body.world.revision);
        expect((await post('worlds/list', {})).body.worlds).toHaveLength(1);
    } finally {
        await stopServer(server, [root]);
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('world creation and independent simulation routes do not require a chat', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-simulation-http-'));
    const directories = makeDirectories(root);
    let server;
    try {
        const { chats, state } = initializeUser(root, directories);
        server = await startServer(() => directories);
        const post = postTo(server);
        state.database.prepare(`INSERT INTO multihog_generation_profiles(
            id, name, provider, config_json, secret_refs_json, revision, created_at, updated_at
        ) VALUES ('http-profile', 'HTTP', 'openai', '{}', '{}', 1, 1, 1)`).run();
        const createRequest = { title: 'HTTP independent', premise: 'Author only.', time: 'Day 1, 08:00', mutationId: 'create-http' };
        const created = await post('worlds/create', createRequest);
        expect(created.status).toBe(200);
        const createdRetry = await post('worlds/create', createRequest);
        expect(createdRetry.status).toBe(200);
        expect(createdRetry.body).toEqual({ ...created.body, idempotent: true });
        expect((await post('worlds/list', {})).body.worlds).toHaveLength(1);
        expect(created.body.world.format).toBe('multihog-world-library');
        const started = await post('worlds/simulation/start', { libraryWorldId: created.body.world.id,
            expectedLibraryRevision: created.body.world.revision, mutationId: 'start-http' });
        expect(started.status).toBe(200);
        expect(started.body.chatId).toBeNull();
        const status = await post('worlds/simulation/status', { worldId: started.body.worldId, expectedRevision: 1 });
        expect(status.status).toBe(200);
        expect(status.body.clock.label).toBe('Day 1, 08:00');
        expect(status.body.chatId).toBeNull();
        const chartStatus = await post('worlds/simulation/status', { worldId: started.body.worldId, includeChart: true });
        expect(chartStatus.status).toBe(200);
        expect(chartStatus.body).toHaveProperty('chart');
        expect(chartStatus.body.siteLabels.some(([, name]) => name === 'Region 1 · Site 1')).toBe(true);
        expect(status.body).not.toHaveProperty('chart');
        const forbidden = await post('campaign/commit', { chatId: started.body.worldId, component: 'tracker', expectedRevision: 1,
            mutationId: 'http-world-scope-write', operations: [{ type: 'set', path: 'currentMemo', value: '' }] });
        expect(forbidden).toMatchObject({ status: 409, body: { code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' } });
        const exported = await post('worlds/simulation/export', { worldId: started.body.worldId, expectedWorldRevision: 1,
            expectedScopeRevision: status.body.scopeRevision, expectedGlobalRevision: status.body.globalRevision,
            componentRevisions: status.body.componentRevisions, bookRevisions: status.body.bookRevisions,
            name: 'HTTP evolved', mutationId: 'export-http-independent' });
        expect(exported.status).toBe(200);
        expect(exported.body.world.title).toBe('HTTP evolved');
        expect(chats.listChats({})).toHaveLength(0);
        expect((await post('worlds/simulation/list', {})).body.simulations).toHaveLength(1);
        expect((await post('worlds/simulation/schedule/status', { worldId: started.body.worldId })).body.schedule).toBeNull();
        const scheduled = await post('worlds/simulation/schedule', { worldId: started.body.worldId,
            expectedWorldRevision: 1, expectedScheduleRevision: 0, enabled: true, advanceMinutes: 60, intervalMs: 1000,
            profileId: 'http-profile', expectedProfileRevision: 1, mutationId: 'schedule-http' });
        expect(scheduled.status).toBe(200);
        expect(scheduled.body.schedule).toMatchObject({ enabled: true, revision: 1, advanceMinutes: 60 });
        const stopped = await post('worlds/simulation/schedule', { worldId: started.body.worldId,
            expectedWorldRevision: 1, expectedScheduleRevision: 1, enabled: false, advanceMinutes: 60, intervalMs: 1000,
            profileId: 'http-profile', expectedProfileRevision: 1, mutationId: 'schedule-http-stop' });
        expect(stopped.body.schedule).toMatchObject({ enabled: false, revision: 2 });
        const ticked = await post('worlds/simulation/tick', { worldId: started.body.worldId, expectedRevision: 1,
            profileId: 'http-profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 }, mutationId: 'tick-http' });
        expect(ticked.status).toBe(200);
        expect(ticked.body.result.run.status).toBe('finalized');
        expect(ticked.body.result.run.chatId).toBeNull();
        expect(chats.listChats({})).toHaveLength(0);
    } finally {
        await stopServer(server, [root]);
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('failed Multihog initialization leaves recovery mode closed to writes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-registry-failure-'));
    const directories = makeDirectories(root);
    initializeAppStateRoot(root);
    const chats = initializeChatStateRoot(directories);
    try {
        expect(() => initializeMultihogRoot(root, { directories, chats, lore: {}, worldPollIntervalMs: Symbol('invalid') })).toThrow();
        expect(() => getMultihogRepository(root)).toThrow(expect.objectContaining({ code: 'DATABASE_UNAVAILABLE' }));
        expect(getMultihogStatus(root)).toEqual(expect.objectContaining({ healthy: false, writable: false }));
    } finally {
        closeMultihogRepository(root);
        closeChatStateRepository(root);
        closeAppStateRepository(root);
        fs.rmSync(root, { recursive: true, force: true });
    }
});
