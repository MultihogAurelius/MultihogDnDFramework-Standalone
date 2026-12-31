import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { ImageJobRepository } from '../src/multihog/image-jobs.js';
import {
    DEFAULT_MANAGED_MEDIA_LIMIT,
    ORPHAN_AUTO_PRUNE_AGE_MS,
    compressGeneratedImage,
    decodeImageImport,
    fetchRemoteImage,
    resolveManagedMediaLimit,
} from '../src/multihog/managed-media.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { maintainRecoveryBases } from '../src/app-state/backup.js';
import { recoverUserStateDatabase } from '../src/user-state/recovery.js';

describe('SQLite managed image imports', () => {
    let root, directories, app, chats, repo, chat, subject, lore;
    const dataUrl = 'data:image/png;base64,AQID';
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-media-'));
        directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'), groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
        Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        repo = new MultihogRepository(root);
        chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Images', mutationId: 'create' });
        repo.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker', expectedRevision: 0,
            mutationId: 'player', operations: [{ type: 'set', path: 'playerCharacter', value: { name: 'Sera', bio: 'Captain' } }] });
        subject = chats.resolveVisualSubject({ chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            selector: { kind: 'player' }, mutationId: 'subject' }).subject;
    });
    afterEach(() => { repo?.close(); chats?.close(); lore?.close(); app?.close(); fs.rmSync(root, { recursive: true, force: true }); });
    const count = () => repo.database.prepare('SELECT count(*) n FROM multihog_image_media').get().n;
    function attach(mutationId = 'attach', expectedRevision = 0, reference = dataUrl) {
        return repo.commitVisualReference({ chatId: chat.chatId, expectedChatRevision: chat.revision,
            expectedVisualRevision: expectedRevision, mutationId, reference,
            target: { subjectId: subject.id, subjectChecksum: subject.checksum } });
    }
    test('bytes and reference commit atomically, deduplicate and retry idempotently', () => {
        const result = attach();
        expect(result.value.customPortraits.sera).toMatch(/^\/api\/multihog\/images\/media\/[a-f0-9]{64}$/);
        expect(result.value.visualReferences).toEqual({ [subject.id]: result.reference });
        expect([...repo.images.media(result.reference.split('/').pop()).content]).toEqual([1, 2, 3]);
        expect(attach()).toEqual(result);
        attach('attach-again', 1);
        expect(count()).toBe(1);
    });
    test('stale revisions and failures roll back both media and references', () => {
        expect(() => attach('stale', 5)).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
        expect(count()).toBe(0);
        repo.testHooks.beforeCommit = () => { throw new Error('injected'); };
        expect(() => attach()).toThrow('injected');
        expect(count()).toBe(0);
        expect(repo.getComponent('campaign', chat.chatId, 'visual').revision).toBe(0);
        delete repo.testHooks.beforeCommit;
        expect(attach().revision).toBe(1);
    });
    test('lost acknowledgement retries without adding a second media row or revision', () => {
        repo.testHooks.afterCommit = () => { throw new Error('lost acknowledgement'); };
        expect(() => attach()).toThrow('lost acknowledgement');
        delete repo.testHooks.afterCommit;
        expect(attach()).toMatchObject({ revision: 1 });
        expect(count()).toBe(1);
    });
    test('standalone imports require mutation IDs, enforce quota and reject reused IDs', () => {
        expect(() => repo.images.importMedia({ dataUrl })).toThrow(expect.objectContaining({ status: 428 }));
        const images = new ImageJobRepository(repo, { mediaLimitBytes: 3 });
        const first = images.importMedia({ dataUrl, mutationId: 'import' });
        expect(images.importMedia({ dataUrl, mutationId: 'import' })).toEqual(first);
        expect(() => images.importMedia({ dataUrl: 'data:image/png;base64,BAUG', mutationId: 'import' })).toThrow();
        expect(() => images.importMedia({ dataUrl: 'data:image/png;base64,BAUG', mutationId: 'over-limit' })).toThrow(expect.objectContaining({ code: 'IMAGE_MEDIA_LIMIT' }));
        expect(count()).toBe(1);
    });
    test('rejects malformed base64 and unsupported media without writing', () => {
        for (const value of ['data:image/svg+xml;base64,AQID', 'data:image/png;base64,AQ', 'data:image/png;base64,!!!!', 'https://example.invalid/image']) {
            expect(() => decodeImageImport(value)).toThrow();
        }
        expect(count()).toBe(0);
    });
    test('clearing a reference preserves shared authoritative media', () => {
        attach();
        attach('clear', 1, null);
        expect(count()).toBe(1);
    });
    function clear(overrides = {}) {
        return repo.clearVisualReferences({ chatId: chat.chatId, expectedChatRevision: chat.revision,
            expectedVisualRevision: 1, fields: ['customPortraits', 'customLocationImages'], mutationId: 'clear-images', ...overrides });
    }
    test('explicit bulk clear owns its map edits, retains other visual data and shared bytes', () => {
        attach();
        repo.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'visual', expectedRevision: 1, mutationId: 'scene',
            operations: [{ type: 'set', path: 'sceneArtCadence', value: { subjectId: subject.id, messageId: 'scene-retained' } }] });
        const result = clear({ expectedVisualRevision: 2 });
        expect(result).toMatchObject({ revision: 3, clearedReferences: 1,
            value: { customPortraits: {}, customLocationImages: {}, sceneArtCadence: { subjectId: subject.id, messageId: 'scene-retained' } } });
        expect(clear({ expectedVisualRevision: 2 })).toEqual(result);
        expect(count()).toBe(1);
    });
    test('invalid fields, stale revisions and injected failures leave all references untouched', () => {
        attach();
        for (const request of [{ fields: ['currentMemo'] }, { fields: [] }, { fields: ['customPortraits', 'customPortraits'] },
            { references: {} }, { expectedVisualRevision: 0 }, { expectedChatRevision: chat.revision + 1 }]) {
            expect(() => clear(request)).toThrow();
        }
        repo.testHooks.beforeCommit = () => { throw new Error('clear failure'); };
        expect(() => clear()).toThrow('clear failure');
        delete repo.testHooks.beforeCommit;
        expect(repo.getComponent('campaign', chat.chatId, 'visual').value.customPortraits.sera).toBeTruthy();
        expect(count()).toBe(1);
        expect(clear().revision).toBe(2);
    });
    test('bulk clear supports one field and idempotent retry after lost acknowledgement', () => {
        attach();
        repo.testHooks.afterCommit = () => { throw new Error('clear acknowledgement lost'); };
        expect(() => clear({ fields: ['customPortraits'] })).toThrow('clear acknowledgement lost');
        delete repo.testHooks.afterCommit;
        expect(clear({ fields: ['customPortraits'] })).toMatchObject({ revision: 2, clearedFields: ['customPortraits'] });
        expect(repo.getComponent('campaign', chat.chatId, 'visual').revision).toBe(2);
        expect(count()).toBe(1);
    });
    function library(operations, expectedRevision = 0, mutationId = 'library') {
        return repo.commitNpcLibrary({ operations, expectedRevision, mutationId });
    }
    const npc = { op: 'create', name: 'Sera', content: '[CORE]A captain.[/CORE]', keys: ['Captain'], portraitSrc: dataUrl };
    test('retired whole-catalog and nested writes are rejected before any mutation', () => {
        for (const path of ['npcLibrary', 'npcLibrary.0.name']) {
            expect(() => repo.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
                expectedRevision: 0, mutationId: `old-${path}`, operations: [{ type: 'set', path, value: [] }] }))
                .toThrow(expect.objectContaining({ code: 'NPC_LIBRARY_INTENT_REQUIRED', status: 410 }));
        }
        expect(repo.getComponent('global', 'current', 'global-config').revision).toBe(0);
        expect(count()).toBe(0);
    });
    test('library record identity and portrait bytes commit and retry together', () => {
        const result = library([npc]);
        expect(result.records[0].id).toMatch(/^[a-f0-9-]{36}$/);
        expect(result.records[0].portraitPath).toMatch(/^\/api\/multihog\/images\/media\/[a-f0-9]{64}$/);
        expect(library([npc])).toEqual(result);
        expect(count()).toBe(1);
        expect(result.value.npcLibrary).toHaveLength(1);
    });
    test('a bad package rolls back every imported record and image', () => {
        expect(() => library([npc, { ...npc, name: 'Other', portraitSrc: 'data:image/png;base64,invalid' }])).toThrow();
        expect(count()).toBe(0);
        expect(repo.getComponent('global', 'current', 'global-config').revision).toBe(0);
    });
    test('stale catalog revisions and ambiguous names cannot overwrite a record', () => {
        const result = library([npc]);
        expect(() => library([{ ...npc, name: 'Other' }], 0, 'stale')).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
        expect(() => library([npc], 1, 'duplicate')).toThrow(expect.objectContaining({ code: 'NPC_LIBRARY_NAME_CONFLICT' }));
        expect(() => library([{ ...npc, id: result.records[0].id }], 1, 'forged-id')).toThrow();
        expect(repo.getComponent('global', 'current', 'global-config').value.npcLibrary).toHaveLength(1);
    });
    test('batch imports suffix name collisions on the server without accepting embedded IDs', () => {
        const result = library([{ ...npc, uniqueName: true }, { ...npc, uniqueName: true }]);
        expect(result.records.map(record => record.name)).toEqual(['Sera', 'Sera (2)']);
        expect(new Set(result.affectedIds).size).toBe(2);
        expect(count()).toBe(1);
    });
    test('updates and deletes target immutable record IDs and retain shared media', () => {
        const first = library([{ ...npc, notes: 'Retain notes' }]).records[0];
        const updated = library([{ op: 'update', id: first.id, name: 'Serena', content: 'Updated captain.', keys: ['Serena'] }], 1, 'update');
        expect(updated.records[0]).toMatchObject({ id: first.id, name: 'Serena', notes: 'Retain notes', portraitPath: first.portraitPath });
        const cleared = library([{ op: 'update', id: first.id, name: 'Serena', content: 'Updated captain.', keys: [], portraitSrc: '' }], 2, 'clear-image');
        expect(cleared.records[0].portraitPath).toBe('');
        expect(library([{ op: 'delete', id: first.id }], 3, 'delete').value).not.toHaveProperty('npcLibrary');
        expect(count()).toBe(1);
        expect(() => library([{ op: 'delete', id: first.id }], 4, 'delete-again')).toThrow(expect.objectContaining({ code: 'NPC_LIBRARY_NOT_FOUND' }));
    });
    test('missing or corrupt reused media cannot be acknowledged as a valid library portrait', () => {
        expect(() => library([{ ...npc, portraitSrc: `/api/multihog/images/media/${'a'.repeat(64)}` }]))
            .toThrow(expect.objectContaining({ code: 'IMAGE_NOT_FOUND' }));
        const imported = repo.images.importMedia({ dataUrl, mutationId: 'media' });
        repo.database.prepare('UPDATE multihog_image_media SET content = ? WHERE checksum = ?').run(Buffer.from([9]), imported.checksum);
        expect(() => library([{ ...npc, portraitSrc: imported.reference }]))
            .toThrow(expect.objectContaining({ code: 'IMAGE_CORRUPT' }));
        expect(repo.getComponent('global', 'current', 'global-config').revision).toBe(0);
    });
    test('library failures roll back and a lost acknowledgement retries one committed record', () => {
        repo.testHooks.beforeCommit = () => { throw new Error('injected'); };
        expect(() => library([npc])).toThrow('injected');
        expect(count()).toBe(0);
        delete repo.testHooks.beforeCommit;
        repo.testHooks.afterCommit = () => { throw new Error('lost acknowledgement'); };
        expect(() => library([npc])).toThrow('lost acknowledgement');
        delete repo.testHooks.afterCommit;
        expect(library([npc]).value.npcLibrary).toHaveLength(1);
        expect(count()).toBe(1);
    });
    test('corruption recovery replays an acknowledged bulk clear without deleting shared media', async () => {
        attach();
        await maintainRecoveryBases(chats);
        const result = clear();
        repo.close(); chats.close(); lore.close(); app.close(); repo = null; chats = null; lore = null; app = null;
        fs.writeFileSync(path.join(root, 'user-state.sqlite3'), 'deliberately damaged');
        recoverUserStateDatabase(directories);
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        repo = new MultihogRepository(root);
        expect(repo.getComponent('campaign', chat.chatId, 'visual').value).toEqual(result.value);
        expect(clear()).toEqual(result);
        expect(count()).toBe(1);
    });
    test.each(['visual', 'library'])('corruption recovery replays acknowledged %s media and its reference together', async kind => {
        await maintainRecoveryBases(chats);
        const result = kind === 'visual' ? attach() : library([npc]);
        repo.close(); chats.close(); lore.close(); app.close(); repo = null; chats = null; lore = null; app = null;
        fs.writeFileSync(path.join(root, 'user-state.sqlite3'), 'deliberately damaged');
        recoverUserStateDatabase(directories);
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        repo = new MultihogRepository(root);
        const component = kind === 'visual' ? repo.getComponent('campaign', chat.chatId, 'visual') : repo.getComponent('global', 'current', 'global-config');
        expect(component.value).toEqual(result.value);
        expect(count()).toBe(1);
        const reference = kind === 'visual' ? result.reference : result.records[0].portraitPath;
        expect([...repo.images.media(reference.split('/').pop()).content]).toEqual([1, 2, 3]);
    });
    test('default quota is 2 GiB and honors global managedImageQuotaMb including Unlimited', () => {
        expect(DEFAULT_MANAGED_MEDIA_LIMIT).toBe(2 * 1024 * 1024 * 1024);
        expect(resolveManagedMediaLimit(repo.database)).toBe(DEFAULT_MANAGED_MEDIA_LIMIT);
        repo.commitComponent({
            scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 0, mutationId: 'quota-512',
            operations: [{ type: 'set', path: 'managedImageQuotaMb', value: 512 }],
        });
        expect(resolveManagedMediaLimit(repo.database)).toBe(512 * 1024 * 1024);
        repo.commitComponent({
            scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 1, mutationId: 'quota-unlimited',
            operations: [{ type: 'set', path: 'managedImageQuotaMb', value: 0 }],
        });
        expect(resolveManagedMediaLimit(repo.database)).toBe(0);
        expect(() => repo.commitComponent({
            scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 2, mutationId: 'quota-invalid',
            operations: [{ type: 'set', path: 'managedImageQuotaMb', value: 16 }],
        })).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE_QUOTA' }));
    });
    test('stale orphans are auto-reclaimed when over quota while fresh unreferenced blobs throw IMAGE_MEDIA_LIMIT with details', () => {
        const images = new ImageJobRepository(repo, { mediaLimitBytes: 3 });
        const stale = images.importMedia({ dataUrl, mutationId: 'stale-orphan' });
        repo.database.prepare('UPDATE multihog_image_media SET created_at = ? WHERE checksum = ?')
            .run(Date.now() - ORPHAN_AUTO_PRUNE_AGE_MS - 1000, stale.checksum);
        const replacement = images.importMedia({ dataUrl: 'data:image/png;base64,BAUG', mutationId: 'new-image' });
        expect(replacement.bytes).toBe(3);
        expect(count()).toBe(1);
        expect(() => images.importMedia({ dataUrl: 'data:image/png;base64,BwgJ', mutationId: 'over-fresh' }))
            .toThrow(expect.objectContaining({
                code: 'IMAGE_MEDIA_LIMIT',
                status: 413,
                details: expect.objectContaining({ usedBytes: 3, limitBytes: 3, orphanCount: 1, orphanBytes: 3 }),
            }));
    });
    test('pruneMedia removes only orphans when includeReferenced is false', () => {
        const attached = attach('attached-ref', 0, dataUrl);
        repo.images.importMedia({ dataUrl: 'data:image/png;base64,BAUG', mutationId: 'orphan-1' });
        const result = repo.images.pruneMedia({ mutationId: 'prune-orphans', targetBytes: null, includeReferenced: false });
        expect(result).toMatchObject({ deletedCount: 1, deletedOrphanCount: 1, deletedReferencedCount: 0, freedBytes: 3 });
        expect(repo.images.media(attached.reference.split('/').pop())).toBeTruthy();
        expect(count()).toBe(1);
    });
    test('pruneMedia with includeReferenced removes orphans first then oldest referenced and scrubs dangling refs', () => {
        const visual = attach('visual-ref', 0, dataUrl);
        const lib = library([{ ...npc, portraitSrc: 'data:image/png;base64,BAUG' }], 0, 'lib-ref');
        repo.images.importMedia({ dataUrl: 'data:image/png;base64,BwgJ', mutationId: 'orphan-ref' });
        const result = repo.images.pruneMedia({ mutationId: 'prune-all', targetBytes: 9, includeReferenced: true });
        expect(result).toMatchObject({ deletedCount: 3, deletedOrphanCount: 1, deletedReferencedCount: 2, freedBytes: 9, usedBytes: 0 });
        expect(repo.getComponent('campaign', chat.chatId, 'visual').value.visualReferences).toEqual({});
        expect(repo.getComponent('global', 'current', 'global-config').value.npcLibrary[0].portraitPath).toBe('');
        // Saving global-config after pruning must not fail with IMAGE_NOT_FOUND
        expect(lib.records[0].id).toBeTruthy();
        expect(visual.reference).toBeTruthy();
        expect(() => repo.commitNpcLibrary({
            expectedRevision: repo.getComponent('global', 'current', 'global-config').revision,
            mutationId: 'update-after-prune',
            operations: [{ op: 'update', id: lib.records[0].id, name: 'Sera', content: 'Updated.', keys: ['Sera'] }],
        })).not.toThrow();
    });
    test('compressGeneratedImage shrinks a large PNG to WebP and leaves tiny buffers untouched', async () => {
        const tiny = { content: Buffer.from([1, 2, 3]), contentType: 'image/png', model: 'flux' };
        expect(await compressGeneratedImage(tiny)).toBe(tiny);

        await import('../src/fetch-patch.js');
        const { Jimp } = await import('../src/jimp.js');
        const img = new Jimp({ width: 256, height: 256 });
        for (let y = 0; y < 256; y++) {
            for (let x = 0; x < 256; x++) {
                img.setPixelColor((((x * 3) & 255) << 24 | ((y * 5) & 255) << 16 | (((x ^ y) * 7) & 255) << 8 | 255) >>> 0, x, y);
            }
        }
        const png = Buffer.from(await img.getBuffer('image/png'));
        expect(png.length).toBeGreaterThan(16 * 1024);
        const compressed = await compressGeneratedImage({ content: png, contentType: 'image/png', model: 'flux' });
        expect(['image/webp', 'image/jpeg']).toContain(compressed.contentType);
        expect(compressed.content.length).toBeLessThan(png.length);
    });
    test('fetchRemoteImage validates URLs, follows bounded redirects, and detects image format by magic bytes', async () => {
        const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
        const seen = [];
        const redirectFetch = async (url, init) => {
            seen.push({ url, redirect: init.redirect, hasAgent: Boolean(init.agent) });
            if (seen.length === 1) {
                return { status: 302, ok: false, headers: { get: key => key === 'location' ? '/final.png' : null }, body: { destroy() {} } };
            }
            return { status: 200, ok: true, arrayBuffer: async () => pngBytes };
        };
        const fetched = await fetchRemoteImage('https://cdn.example.com/start', { fetchImpl: redirectFetch });
        expect(fetched.contentType).toBe('image/png');
        expect(fetched.content).toEqual(pngBytes);
        expect(seen).toEqual([
            { url: 'https://cdn.example.com/start', redirect: 'manual', hasAgent: true },
            { url: 'https://cdn.example.com/final.png', redirect: 'manual', hasAgent: true },
        ]);

        await expect(fetchRemoteImage('file:///etc/passwd', { fetchImpl: redirectFetch }))
            .rejects.toMatchObject({ code: 'INVALID_IMAGE_REQUEST', status: 400 });
        await expect(fetchRemoteImage('https://user:pass@cdn.example.com/a.png', { fetchImpl: redirectFetch }))
            .rejects.toMatchObject({ code: 'INVALID_IMAGE_REQUEST', status: 400 });
        await expect(fetchRemoteImage('https://cdn.example.com/not-image', {
            fetchImpl: async () => ({ status: 200, ok: true, arrayBuffer: async () => Buffer.from('<html>hi</html>') }),
        })).rejects.toMatchObject({ code: 'INVALID_IMAGE_REQUEST', status: 400 });
        await expect(fetchRemoteImage('https://cdn.example.com/404', {
            fetchImpl: async () => ({ status: 404, ok: false, body: { destroy() {} } }),
        })).rejects.toMatchObject({ code: 'REMOTE_IMAGE_FETCH_FAILED', status: 502 });
        await expect(fetchRemoteImage('https://cdn.example.com/loop', {
            fetchImpl: async () => ({ status: 302, ok: false, headers: { get: () => 'https://cdn.example.com/loop' }, body: { destroy() {} } }),
            maxRedirects: 2,
        })).rejects.toMatchObject({ code: 'REMOTE_IMAGE_FETCH_FAILED', status: 502 });
    });
});
