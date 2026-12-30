import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MULTIHOG_COMPONENTS } from '../public/scripts/multihog/schema-registry.js';
import { maintainRecoveryBases } from '../src/app-state/backup.js';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { readEntrySnapshot } from '../src/lorebooks/entry-snapshot.js';
import { writeStoredMap } from '../src/lorebooks/map-store.js';
import { normalizeDungeonMapDocument } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { recoverUserStateDatabase } from '../src/user-state/recovery.js';
import { chatReaderForRebuild, queueDerivedRebuild, rebuildProfile } from '../src/multihog/derived-rebuild.js';
import { pruneVariantEffectData } from '../src/multihog/effect-retention.js';
import { readVariantEffect, recordLoreEffect } from '../src/multihog/variant-effects.js';

function makeDirectories() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-variant-effects-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const directory of Object.values(directories).slice(1)) fs.mkdirSync(directory, { recursive: true });
    return directories;
}

function effectRow(database, variantId) {
    const row = database.prepare(`SELECT e.effect_json, e.checksum, e.raw_bytes, b.compressed_json FROM multihog_variant_effect_sets e
        LEFT JOIN multihog_variant_effect_blobs b ON b.checksum = e.checksum WHERE e.variant_id = ?`).get(variantId);
    const text = row.effect_json.length ? Buffer.from(row.effect_json).toString('utf8') : zlib.gunzipSync(row.compressed_json).toString('utf8');
    return { text, checksum: row.checksum, rawBytes: Number(row.raw_bytes), effect: JSON.parse(text) };
}

describe('variant-owned derived state', () => {
    let directories;
    let app;
    let chats;
    let lorebooks;
    let multihog;
    let chat;

    beforeEach(() => {
        directories = makeDirectories();
        app = new AppStateRepository(directories.root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        lorebooks = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        chat = chats.createChat({
            kind: 'character', ownerKey: 'sera', name: 'Campaign', messages: [], mutationId: 'create-chat',
        });
        multihog = new MultihogRepository(directories.root);
    });

    afterEach(() => {
        multihog?.close();
        lorebooks?.close();
        chats?.close();
        app?.close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    function commitField(component, path, value, { variantId, mutationId, revision }) {
        return multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component, expectedRevision: revision,
            mutationId, variantId, operations: [{ type: 'set', path, value }],
        });
    }

    function historicalTimeline() {
        const profile = multihog.saveGenerationProfile({ name: 'Rebuild provider', provider: 'openrouter',
            config: { model: 'fixture/model' }, secretRefs: {}, expectedRevision: 0, mutationId: 'rebuild-profile' });
        const profileText = JSON.stringify(profile);
        chats.database.prepare(`INSERT INTO multihog_rebuild_profiles(chat_id, profile_json, checksum, updated_at)
            VALUES (?, ?, ?, ?)`).run(chat.chatId, profileText, crypto.createHash('sha256').update(profileText).digest('hex'), Date.now());
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: 0, mutationId: 'rebuild-disable-lore', operations: [{ type: 'set', path: 'routerEnabled', value: false }] });
        const first = chats.commitChat({ chatId: chat.chatId, expectedRevision: chat.revision,
            loadToken: chat.loadToken, mutationId: 'historical-first', operations: [{ type: 'message.append', payload: {
                name: 'Narrator', mes: 'Original past', swipes: ['Original past'], swipe_id: 0,
            } }] });
        const message = chats.getChat(chat.chatId).messages[0];
        const catalog = chats.listMessageVariants({ chatId: chat.chatId, messageId: message.message_id });
        const alternate = chats.commitChat({ chatId: chat.chatId, expectedRevision: first.revision,
            loadToken: first.loadToken, mutationId: 'historical-alternate', operations: [{ type: 'message.replace',
                messageId: message.message_id, payload: { ...message, mes: 'Alternate past',
                    swipes: ['Original past', 'Alternate past'], swipe_id: 1 } }] });
        const incoming = chats.listMessageVariants({ chatId: chat.chatId, messageId: message.message_id }).selectedVariantId;
        const original = chats.selectMessageVariant({ chatId: chat.chatId, messageId: message.message_id,
            variantId: catalog.selectedVariantId, expectedRevision: alternate.revision, loadToken: alternate.loadToken,
            mutationId: 'historical-return-original' });
        commitField('tracker', 'currentMemo', '[TIME]\nCurrent Time: 01:00 PM, Day 1\n[/TIME]', {
            variantId: catalog.selectedVariantId, mutationId: 'historical-effect-a', revision: 0,
        });
        const last = chats.commitChat({ chatId: chat.chatId, expectedRevision: original.revision,
            loadToken: original.loadToken, mutationId: 'historical-next', operations: [
                { type: 'message.append', payload: { name: 'Player', is_user: true, mes: 'Later question' } },
                { type: 'message.append', payload: { name: 'Narrator', mes: 'Future reply' } },
            ] });
        const future = chats.getChat(chat.chatId).messages[2];
        const futureVariant = chats.listMessageVariants({ chatId: chat.chatId, messageId: future.message_id }).selectedVariantId;
        commitField('tracker', 'currentMemo', '[TIME]\nCurrent Time: 02:00 PM, Day 1\n[/TIME]', {
            variantId: futureVariant, mutationId: 'historical-effect-c', revision: 1,
        });
        return { last, messageId: message.message_id, incoming, futureId: future.message_id };
    }

    test('historical swipe selection rewinds and queues a single chronological replay', () => {
        const history = historicalTimeline();
        commitField('tracker', 'lastDelta', 'Hand edit', { mutationId: 'historical-hand-edit', revision: 2 });
        pruneVariantEffectData(chats.database, 0);
        const request = { chatId: chat.chatId, messageId: history.messageId, variantId: history.incoming,
            expectedRevision: history.last.revision, loadToken: history.last.loadToken, mutationId: 'historical-select' };
        const selected = chats.selectMessageVariant(request);
        expect(selected.rebuild).toMatchObject({ required: true, turns: [
            { messageId: history.messageId, variantId: history.incoming }, { messageId: history.futureId },
        ] });
        expect(chats.selectMessageVariant(request).rebuild).toEqual(selected.rebuild);
        expect(chats.getChat(chat.chatId).messages.map(message => message.mes)).toEqual(['Alternate past', 'Later question', 'Future reply']);
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toBeUndefined();
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.lastDelta).toBe('Hand edit');
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(false);
        expect(chats.database.prepare('SELECT count(*) AS count FROM multihog_generation_runs').get().count).toBe(1);
    });

    test('explicitly queued rebuild runs isolate prefix history and reject waiving a missing context', () => {
        const history = historicalTimeline();
        const rebuilt = queueDerivedRebuild(chats.database, {
            chatId: chat.chatId, ordinal: 0, revision: history.last.revision,
            profile: rebuildProfile(chats.database, chat.chatId), mutationId: 'explicit-rebuild-check', now: Date.now(),
        });
        expect(rebuilt.turns).toHaveLength(2);
        const firstRun = multihog.getGenerationRun(rebuilt.runId);
        expect(chatReaderForRebuild(chats, { ...firstRun, promptSnapshot: { rebuild: { throughMessageId: history.messageId } } })
            .getChat(chat.chatId).messages.map(message => message.mes)).toEqual(['Original past']);
        const context = firstRun.jobs.find(job => job.kind === 'derived-rebuild-context');
        chats.database.prepare("UPDATE multihog_generation_jobs SET status = 'failed' WHERE id = ?").run(context.id);
        chats.database.prepare("UPDATE multihog_generation_runs SET status = 'barrier_failed' WHERE id = ?").run(rebuilt.runId);
        const run = multihog.getGenerationRun(rebuilt.runId);
        expect(() => multihog.waiveFailedJobs({ runId: run.id, jobIds: [context.id], inputRevisions: run.inputRevisions,
            expectedRevision: history.last.revision, mutationId: 'waive-missing-context' }))
            .toThrow(expect.objectContaining({ code: 'REBUILD_CONTEXT_WAIVER_REJECTED' }));
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(false);
    });

    test.each(['replace', 'delete', 'reorder', 'snapshot', 'clear'])('historical %s preserves derived state without rebuilding; clear still rewinds', kind => {
        const history = historicalTimeline();
        const messages = chats.getChat(chat.chatId).messages;
        const operations = {
            replace: [{ type: 'message.replace', messageId: history.messageId, payload: { ...messages[0], mes: `${messages[0].mes}!` } }],
            delete: [{ type: 'message.delete', messageId: history.messageId }],
            reorder: [{ type: 'messages.reorder', messageIds: messages.map(row => row.message_id).reverse() }],
            snapshot: [{ type: 'snapshot.replace', messages: [{ ...messages[0], mes: `${messages[0].mes}!` }, ...messages.slice(1)] }],
            clear: [{ type: 'messages.clear', confirm: 'CLEAR_CHAT' }],
        }[kind];
        const committed = chats.commitChat({ chatId: chat.chatId, expectedRevision: history.last.revision,
            loadToken: history.last.loadToken, mutationId: `historical-${kind}`, operations });
        expect(committed.rebuild).toBeNull();
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);
        expect(chats.database.prepare('SELECT count(*) AS count FROM multihog_generation_runs').get().count).toBe(0);
        if (kind === 'clear') {
            expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toBeUndefined();
            expect(chats.getChat(chat.chatId).messages).toEqual([]);
        } else {
            expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('02:00 PM');
        }
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    test('deleting a selected historical swipe compacts slots and replays the remaining timeline', () => {
        const history = historicalTimeline();
        const catalog = chats.listMessageVariants({ chatId: chat.chatId, messageId: history.messageId });
        pruneVariantEffectData(chats.database, 0);
        const deleted = chats.deleteMessageVariant({ chatId: chat.chatId, messageId: history.messageId,
            variantId: catalog.selectedVariantId, expectedRevision: history.last.revision,
            loadToken: history.last.loadToken, mutationId: 'delete-old-selected' });
        expect(deleted.message).toMatchObject({ mes: 'Alternate past', swipe_id: 0, swipes: ['Alternate past'] });
        expect(deleted.rebuild).toMatchObject({ required: true, turns: [
            { messageId: history.messageId, variantId: history.incoming }, { messageId: history.futureId },
        ] });
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(false);
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toBeUndefined();
        expect(chats.listMessageVariants({ chatId: chat.chatId, messageId: history.messageId }).variants).toHaveLength(1);
    });

    test('identical effect payloads share one checksum-addressed compressed blob', () => {
        for (const name of ['Dedup A', 'Dedup B']) {
            const target = chats.createChat({ kind: 'character', ownerKey: 'sera', name,
                messages: [{ name: 'Narrator', mes: 'Same' }], mutationId: `create-${name}` });
            const message = chats.getChat(target.chatId).messages[0];
            const variantId = chats.listMessageVariants({ chatId: target.chatId, messageId: message.message_id }).selectedVariantId;
            multihog.commitComponent({ scope: 'campaign', scopeId: target.chatId, component: 'tracker',
                expectedRevision: 0, mutationId: `effect-${name}`, variantId,
                operations: [{ type: 'set', path: 'currentMemo', value: 'Shared memo' }] });
        }
        const stored = chats.database.prepare('SELECT checksum, length(effect_json) AS inlineBytes FROM multihog_variant_effect_sets').all();
        expect(stored).toHaveLength(2);
        expect(stored[0].checksum).toBe(stored[1].checksum);
        expect(stored.every(row => row.inlineBytes === 0)).toBe(true);
        expect(chats.database.prepare('SELECT count(*) AS count FROM multihog_variant_effect_blobs').get().count).toBe(1);
    });

    test('full snapshots cannot switch a derived swipe behind the variant selector', () => {
        const first = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'swipe-guard-append', operations: [{ type: 'message.append', payload: {
                name: 'Narrator', mes: 'A', swipe_id: 0, swipes: ['A', 'B'],
            } }],
        });
        const message = chats.getChat(chat.chatId).messages[0];
        const variantId = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(message.message_id).variant_id;
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Belongs to A', {
            variantId, mutationId: 'swipe-guard-effect', revision: 0,
        });
        const switched = { ...message, mes: 'B', swipe_id: 1 };
        for (const [mutationId, operations] of [
            ['swipe-guard-replace', [{ type: 'message.replace', messageId: message.message_id, payload: switched }]],
            ['swipe-guard-snapshot', [{ type: 'snapshot.replace', messages: [switched] }]],
        ]) {
            expect(() => chats.commitChat({ chatId: chat.chatId, expectedRevision: first.revision,
                loadToken: first.loadToken, mutationId, operations }))
                .toThrow(expect.objectContaining({ code: 'VARIANT_SELECTION_REQUIRED' }));
        }
        expect(chats.getChat(chat.chatId).messages[0].mes).toBe('A');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toBe('Belongs to A');
    });

    test('variant catalog supplies IDs for swipe slots and selecting an older slot retains the complete swipe list', () => {
        const first = chats.commitChat({ chatId: chat.chatId, expectedRevision: chat.revision,
            loadToken: chat.loadToken, mutationId: 'slot-a', operations: [{ type: 'message.append', payload: {
                name: 'Narrator', mes: 'A', swipe_id: 0, swipes: ['A'], swipe_info: [{ extra: {} }],
            } }] });
        const message = chats.getChat(chat.chatId).messages[0];
        const variantA = chats.listMessageVariants({ chatId: chat.chatId, messageId: message.message_id }).selectedVariantId;
        const second = chats.commitChat({ chatId: chat.chatId, expectedRevision: first.revision,
            loadToken: first.loadToken, mutationId: 'slot-b', operations: [{ type: 'message.replace',
                messageId: message.message_id, payload: { ...message, mes: 'B', swipe_id: 1,
                    swipes: ['A', 'B'], swipe_info: [{ extra: {} }, { extra: {} }] } }] });
        const catalog = chats.listMessageVariants({ chatId: chat.chatId, messageId: message.message_id });
        expect(catalog.variants.map(item => item.swipeId)).toEqual([0, 1]);
        expect(catalog.variants[0].variantId).toBe(variantA);
        const selected = chats.selectMessageVariant({ chatId: chat.chatId, messageId: message.message_id,
            variantId: variantA, expectedRevision: second.revision, loadToken: second.loadToken,
            mutationId: 'select-slot-a' });
        expect(selected.message).toMatchObject({ mes: 'A', swipe_id: 0, swipes: ['A', 'B'] });
        expect(chats.getChat(chat.chatId).messages[0].swipes).toEqual(['A', 'B']);
    });

    test('deleting an unselected swipe compacts durable slots without changing derived state', () => {
        let identity = chat;
        for (const [index, text] of ['A', 'B', 'C'].entries()) {
            const previous = chats.getChat(chat.chatId).messages[0];
            identity = chats.commitChat({ chatId: chat.chatId, expectedRevision: identity.revision,
                loadToken: identity.loadToken, mutationId: `delete-slot-build-${index}`,
                operations: [{ type: previous ? 'message.replace' : 'message.append',
                    ...(previous ? { messageId: previous.message_id } : {}),
                    payload: { name: 'Narrator', mes: text, swipe_id: index,
                        swipes: ['A', 'B', 'C'].slice(0, index + 1) } }] });
        }
        const messageId = chats.getChat(chat.chatId).messages[0].message_id;
        const catalog = chats.listMessageVariants({ chatId: chat.chatId, messageId });
        const selected = catalog.selectedVariantId;
        const removed = chats.deleteMessageVariant({ chatId: chat.chatId, messageId,
            variantId: catalog.variants[0].variantId, expectedRevision: identity.revision,
            loadToken: identity.loadToken, mutationId: 'delete-unselected-a' });
        expect(removed.message).toMatchObject({ mes: 'C', swipe_id: 1, swipes: ['B', 'C'] });
        expect(chats.listMessageVariants({ chatId: chat.chatId, messageId }).variants)
            .toMatchObject([{ swipeId: 0 }, { swipeId: 1, variantId: selected }]);
        chats.close();
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        expect(chats.listMessageVariants({ chatId: chat.chatId, messageId }).variants)
            .toMatchObject([{ swipeId: 0 }, { swipeId: 1, variantId: selected }]);
        expect(chats.deleteMessageVariant({ chatId: chat.chatId, messageId,
            variantId: catalog.variants[0].variantId, expectedRevision: identity.revision,
            loadToken: identity.loadToken, mutationId: 'delete-unselected-a' })).toMatchObject(removed);
        expect(() => chats.selectMessageVariant({ chatId: chat.chatId, messageId,
            variantId: catalog.variants[0].variantId, expectedRevision: removed.revision,
            loadToken: removed.loadToken, mutationId: 'select-deleted' }))
            .toThrow(expect.objectContaining({ code: 'MESSAGE_VARIANT_NOT_FOUND' }));
        const secondCatalog = chats.listMessageVariants({ chatId: chat.chatId, messageId });
        const removedAgain = chats.deleteMessageVariant({ chatId: chat.chatId, messageId,
            variantId: secondCatalog.variants[0].variantId, expectedRevision: removed.revision,
            loadToken: removed.loadToken, mutationId: 'delete-unselected-b' });
        expect(removedAgain.message).toMatchObject({ mes: 'C', swipe_id: 0, swipes: ['C'] });
        expect(chats.listMessageVariants({ chatId: chat.chatId, messageId }).variants)
            .toMatchObject([{ swipeId: 0, variantId: selected }]);
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        expect(chats.database.prepare('PRAGMA quick_check').all()[0].quick_check).toBe('ok');
    });

    test('deleting the selected swipe switches effects atomically and rolls back on conflict', () => {
        const first = chats.commitChat({ chatId: chat.chatId, expectedRevision: chat.revision,
            loadToken: chat.loadToken, mutationId: 'delete-selected-first',
            operations: [{ type: 'message.append', payload: {
                name: 'Narrator', mes: 'A', swipe_id: 0, swipes: ['A'],
            } }] });
        const messageId = chats.getChat(chat.chatId).messages[0].message_id;
        const variantA = chats.listMessageVariants({ chatId: chat.chatId, messageId }).selectedVariantId;
        const second = chats.commitChat({ chatId: chat.chatId, expectedRevision: first.revision,
            loadToken: first.loadToken, mutationId: 'delete-selected-second',
            operations: [{ type: 'message.replace', messageId, payload: {
                name: 'Narrator', mes: 'B', swipe_id: 1, swipes: ['A', 'B'],
            } }] });
        const variantB = chats.listMessageVariants({ chatId: chat.chatId, messageId }).selectedVariantId;
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Memo B', {
            variantId: variantB, mutationId: 'delete-selected-effect-b', revision: 0,
        });
        const selectA = chats.selectMessageVariant({ chatId: chat.chatId, messageId, variantId: variantA,
            expectedRevision: second.revision, loadToken: second.loadToken, mutationId: 'delete-selected-select-a' });
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Memo A', {
            variantId: variantA, mutationId: 'delete-selected-effect-a',
            revision: multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).revision,
        });
        const selectB = chats.selectMessageVariant({ chatId: chat.chatId, messageId, variantId: variantB,
            expectedRevision: selectA.revision, loadToken: selectA.loadToken, mutationId: 'delete-selected-select-b' });
        const request = { chatId: chat.chatId, messageId, variantId: variantB,
            expectedRevision: selectB.revision, loadToken: selectB.loadToken };
        chats.testHooks.beforeCommit = () => { throw new Error('injected failure'); };
        expect(() => chats.deleteMessageVariant({ ...request, mutationId: 'delete-selected-failure' }))
            .toThrow('injected failure');
        delete chats.testHooks.beforeCommit;
        expect(chats.getChat(chat.chatId).messages[0].mes).toBe('B');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toBe('Memo B');
        const deleted = chats.deleteMessageVariant({ ...request, mutationId: 'delete-selected-success' });
        expect(deleted.message).toMatchObject({ mes: 'A', swipe_id: 0, swipes: ['A'] });
        expect(deleted.componentRevisions.tracker).toBeGreaterThan(0);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toBe('Memo A');
        expect(chats.database.prepare(`SELECT 1 FROM multihog_variant_effect_sets WHERE variant_id = ?`)
            .get(variantB)).toBeUndefined();
        expect(() => chats.deleteMessageVariant({ ...request, mutationId: 'delete-selected-stale' }))
            .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
        expect(() => chats.deleteMessageVariant({ chatId: chat.chatId, messageId,
            variantId: variantA, expectedRevision: deleted.revision, loadToken: deleted.loadToken,
            mutationId: 'delete-final-variant' }))
            .toThrow(expect.objectContaining({ code: 'LAST_MESSAGE_VARIANT' }));
    });

    test('replays an acknowledged swipe deletion after database corruption', async () => {
        const first = chats.commitChat({ chatId: chat.chatId, expectedRevision: chat.revision,
            loadToken: chat.loadToken, mutationId: 'recovery-first', operations: [{ type: 'message.append',
                payload: { name: 'Narrator', mes: 'A', swipe_id: 0, swipes: ['A'] } }] });
        const messageId = chats.getChat(chat.chatId).messages[0].message_id;
        const second = chats.commitChat({ chatId: chat.chatId, expectedRevision: first.revision,
            loadToken: first.loadToken, mutationId: 'recovery-second', operations: [{ type: 'message.replace',
                messageId, payload: { name: 'Narrator', mes: 'B', swipe_id: 1, swipes: ['A', 'B'] } }] });
        await maintainRecoveryBases(chats);
        const catalog = chats.listMessageVariants({ chatId: chat.chatId, messageId });
        const deleted = chats.deleteMessageVariant({ chatId: chat.chatId, messageId,
            variantId: catalog.variants[0].variantId, expectedRevision: second.revision,
            loadToken: second.loadToken, mutationId: 'recovery-delete-a' });
        expect(deleted.message).toMatchObject({ mes: 'B', swipe_id: 0, swipes: ['B'] });
        multihog.close(); multihog = null;
        lorebooks.close(); lorebooks = null;
        chats.close(); chats = null;
        app.close(); app = null;
        fs.writeFileSync(path.join(directories.root, 'user-state.sqlite3'), 'corrupt disposable test database');
        recoverUserStateDatabase(directories);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        expect(chats.getChat(chat.chatId).messages[0]).toMatchObject({ mes: 'B', swipe_id: 0, swipes: ['B'] });
        expect(chats.listMessageVariants({ chatId: chat.chatId, messageId }).variants)
            .toMatchObject([{ swipeId: 0, variantId: catalog.variants[1].variantId }]);
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    test.each(['Campaign_NPCs', 'Renamed People'])('swaps tracker, map, scheduler, and lore for book %s, or fails closed', bookName => {
        lorebooks.replaceBook('Campaign_NPCs', { entries: {} }, { scopeId: chat.chatId });
        const appended = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'append-swipe-a',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'First swipe.' } }],
        });
        const messageId = chats.getChat(chat.chatId).messages[0].message_id;
        const variantA = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(messageId).variant_id;
        const trackerA = commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Memo A', {
            variantId: variantA, mutationId: 'tracker-a',
            revision: multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).revision,
        });
        commitField(MULTIHOG_COMPONENTS.MAP, 'dungeonReality', { site: 'A' }, {
            variantId: variantA, mutationId: 'map-a',
            revision: multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).revision,
        });
        const createdA = lorebooks.commitEntries({
            scopeId: chat.chatId, chatId: chat.chatId, variantId: variantA, mutationId: 'lore-a',
            expectedScopeRevision: lorebooks.getScopeState(chat.chatId).revision,
            operations: [{ op: 'create', book: 'Campaign_NPCs', category: 'NPC', label: 'Sera', keys: ['Sera'], content: 'Alpha.' }],
        });
        const entryA = createdA.created[0].id;
        const scopeA = lorebooks.getScopeState(chat.chatId);
        lorebooks.saveScopeState({
            scopeId: chat.chatId, chatId: chat.chatId, variantId: variantA, mutationId: 'scope-a',
            expectedRevision: scopeA.revision,
            state: { ...scopeA.value, keywordActivatedKeys: [entryA], campaignBooks: ['Campaign_NPCs'] },
        });

        const replaced = chats.commitChat({
            chatId: chat.chatId, expectedRevision: appended.revision, loadToken: appended.loadToken,
            mutationId: 'append-swipe-b',
            operations: [{ type: 'message.replace', messageId, payload: { name: 'Narrator', is_user: false, mes: 'Second swipe.' } }],
        });
        const variantB = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(messageId).variant_id;
        expect(variantB).not.toBe(variantA);
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Memo B', {
            variantId: variantB, mutationId: 'tracker-b', revision: trackerA.revision,
        });
        commitField(MULTIHOG_COMPONENTS.MAP, 'dungeonReality', { site: 'B' }, {
            variantId: variantB, mutationId: 'map-b',
            revision: multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).revision,
        });
        commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'routerLastRunChatLength', 4, {
            variantId: variantB, mutationId: 'scheduler-b',
            revision: multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision,
        });
        lorebooks.commitEntries({
            scopeId: chat.chatId, chatId: chat.chatId, variantId: variantB, mutationId: 'lore-b',
            expectedScopeRevision: lorebooks.getScopeState(chat.chatId).revision,
            operations: [
                { op: 'replace', id: entryA, content: 'Beta.' },
                { op: 'create', book: 'Campaign_NPCs', category: 'NPC', label: 'Mira', keys: ['Mira'], content: 'Only on the second swipe.' },
            ],
        });
        const entryB = lorebooks.catalog({ scopeId: chat.chatId }).find(row => row.label === 'Mira').id;
        const scopeB = lorebooks.getScopeState(chat.chatId);
        lorebooks.saveScopeState({
            scopeId: chat.chatId, chatId: chat.chatId, variantId: variantB, mutationId: 'scope-b',
            expectedRevision: scopeB.revision,
            state: { ...scopeB.value, keywordActivatedKeys: [entryA, entryB] },
        });
        if (bookName !== 'Campaign_NPCs') {
            lorebooks.renameBook({ bookId: lorebooks.getBookId('Campaign_NPCs'), name: bookName,
                expectedRevision: lorebooks.getBookRevision('Campaign_NPCs'), mutationId: 'rename-swipe-book' });
        }

        for (const variantId of [variantA, variantB]) {
            const stored = effectRow(chats.database, variantId);
            expect(stored.checksum).toBe(crypto.createHash('sha256').update(stored.text).digest('hex'));
            expect(stored.rawBytes).toBe(Buffer.byteLength(stored.text));
            expect(stored.effect.components.scheduler.fields.routerLastRunChatLength.before).toEqual({ present: false });
        }
        expect(effectRow(chats.database, variantA).effect.components.tracker.fields.currentMemo.before).toEqual({ present: false });
        expect(effectRow(chats.database, variantB).effect.components.tracker.fields.currentMemo.before).toEqual({ present: false });
        expect(effectRow(chats.database, variantA).effect.components.tracker.fields.currentMemo.after.value).toBe('Memo A');
        expect(effectRow(chats.database, variantB).effect.components.tracker.fields.currentMemo.after.value).toBe('Memo B');

        const selectedA = chats.selectMessageVariant({
            chatId: chat.chatId, messageId, variantId: variantA,
            expectedRevision: replaced.revision, loadToken: replaced.loadToken, mutationId: 'select-a',
        });
        expect(chats.getChat(chat.chatId).messages[0].mes).toBe('First swipe.');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('Memo A');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).value.dungeonReality).toEqual({ site: 'A' });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value.routerLastRunChatLength).toBeUndefined();
        expect(lorebooks.getScopeState(chat.chatId).value.keywordActivatedKeys).toEqual([entryA]);
        expect(lorebooks.getScopeState(chat.chatId).value.campaignBooks).toEqual([bookName]);
        expect(lorebooks.readEntries([entryA])[0]).toMatchObject({ book: bookName, entry: { content: 'Alpha.' } });
        expect(lorebooks.readEntries([entryB])).toEqual([]);
        const repeated = chats.selectMessageVariant({
            chatId: chat.chatId, messageId, variantId: variantA,
            expectedRevision: replaced.revision, loadToken: replaced.loadToken, mutationId: 'select-a',
        });
        expect(repeated.revision).toBe(selectedA.revision);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).revision)
            .toBe(selectedA.componentRevisions.tracker);

        const selectedB = chats.selectMessageVariant({
            chatId: chat.chatId, messageId, variantId: variantB,
            expectedRevision: selectedA.revision, loadToken: selectedA.loadToken, mutationId: 'select-b',
        });
        expect(chats.getChat(chat.chatId).messages[0].mes).toBe('Second swipe.');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('Memo B');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).value.dungeonReality).toEqual({ site: 'B' });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value.routerLastRunChatLength).toBe(4);
        expect(lorebooks.getScopeState(chat.chatId).value.keywordActivatedKeys).toEqual([entryA, entryB]);
        expect(lorebooks.readEntries([entryA])[0].entry.content).toBe('Beta.');
        expect(lorebooks.readEntries([entryB])[0].entry.content).toBe('Only on the second swipe.');

        expect(() => chats.selectMessageVariant({
            chatId: chat.chatId, messageId, variantId: variantA,
            expectedRevision: selectedA.revision, loadToken: selectedA.loadToken, mutationId: 'select-stale',
        })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
        expect(chats.getChat(chat.chatId).messages[0].mes).toBe('Second swipe.');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('Memo B');

        chats.testHooks.beforeCommit = () => { throw new Error('injected failure'); };
        expect(() => chats.selectMessageVariant({
            chatId: chat.chatId, messageId, variantId: variantA,
            expectedRevision: selectedB.revision, loadToken: selectedB.loadToken, mutationId: 'select-rollback',
        })).toThrow('injected failure');
        delete chats.testHooks.beforeCommit;
        expect(chats.getChat(chat.chatId).messages[0].mes).toBe('Second swipe.');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('Memo B');
        expect(lorebooks.readEntries([entryA])[0].entry.content).toBe('Beta.');

        const reopenedToken = chats.getLoadIdentity(chat.chatId);
        chats.close();
        lorebooks.close();
        multihog.close();
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        lorebooks = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        multihog = new MultihogRepository(directories.root);
        const afterRestart = chats.selectMessageVariant({
            chatId: chat.chatId, messageId, variantId: variantA,
            expectedRevision: reopenedToken.revision, loadToken: reopenedToken.loadToken, mutationId: 'select-after-restart',
        });
        expect(chats.getChat(chat.chatId).messages[0].mes).toBe('First swipe.');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('Memo A');
        expect(lorebooks.readEntries([entryB])).toEqual([]);

        multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).revision,
            mutationId: 'manual-memo', operations: [{ type: 'set', path: 'currentMemo', value: 'Edited by hand' }],
        });
        expect(() => chats.selectMessageVariant({
            chatId: chat.chatId, messageId, variantId: variantB,
            expectedRevision: afterRestart.revision, loadToken: afterRestart.loadToken, mutationId: 'select-conflict',
        })).toThrow(expect.objectContaining({ code: 'VARIANT_EFFECT_CONFLICT' }));
        expect(chats.getChat(chat.chatId).messages[0].mes).toBe('First swipe.');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('Edited by hand');
    });

    test('records keyword activation on the selected variant during post-turn', () => {
        const book = lorebooks.replaceBook('NPCs', {
            entries: { 0: { uid: 0, key: ['Mira'], comment: 'Mira', content: 'Ferry keeper.', extensions: { rpgCategory: 'NPC' } } },
        }, { scopeId: chat.chatId });
        const miraId = book.data.entries[0].extensions.multihogStableId;
        const queued = chats.queueGeneration({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'queue-keyword-variant', userMessage: { name: 'Player', is_user: true, mes: 'Call to Mira.' },
        });
        const prePrompt = multihog.claimNextJob();
        multihog.completeJob({ jobId: prePrompt.id, leaseToken: prePrompt.leaseToken, output: { promptReady: true } });
        new GenerationCoordinator(multihog).runOnce();
        const narrator = multihog.claimNextJob({ kinds: ['narrator'] });
        chats.finalizeGeneration({
            runId: queued.runId, jobId: narrator.id, leaseToken: narrator.leaseToken,
            mutationId: 'finalize-keyword-variant', payload: { name: 'Narrator', is_user: false, mes: 'Mira waves from the ford.' },
        });
        new GenerationCoordinator(multihog, { chats, lore: lorebooks }).runOnce();
        const variantId = multihog.getGenerationRun(queued.runId).selectedVariantId;
        const stored = effectRow(chats.database, variantId);
        expect(stored.effect.lore.scopeFields.keywordActivatedKeys.after.value).toEqual([miraId]);
        expect(lorebooks.getScopeState(chat.chatId).value.keywordActivatedKeys).toEqual([miraId]);
    });

    test('clearing a chat reverses turn activations while preserving later pins, activations, and deactivations', () => {
        const scopeId = chat.chatId;
        const items = lorebooks.commitEntries({
            scopeId, mutationId: 'rewind-activation-entries',
            operations: ['Prior match', 'Prior active', 'Removed by turn', 'Pinned later', 'Turn match', 'Turn active', 'Later match']
                .map(label => ({ op: 'create', book: 'NPCs', category: 'NPC', label, content: 'Campaign entry' })),
        }).created;
        const [priorMatch, priorActive, removedByTurn, pinned, turnMatch, turnActive, laterMatch] = items.map(entry => entry.id);
        const writeScope = (patch, mutationId, variantId = null) => {
            const scope = lorebooks.getScopeState(scopeId);
            return lorebooks.saveScopeState({
                scopeId, chatId: scopeId, variantId, mutationId, expectedRevision: scope.revision,
                state: { ...scope.value, ...patch },
            });
        };
        writeScope({
            keywordActivatedKeys: [priorMatch],
            activeRouterKeys: [priorActive, removedByTurn],
        }, 'activation-baseline');
        const turn = chats.commitChat({
            chatId: scopeId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'activation-reply',
            operations: [{ type: 'message.append', payload: { mes: 'Reply with lore activations' } }],
        });
        const reply = chats.getChat(scopeId).messages[0];
        const variantId = chats.listMessageVariants({ chatId: scopeId, messageId: reply.message_id }).selectedVariantId;
        writeScope({
            keywordActivatedKeys: [priorMatch, pinned, turnMatch],
            activeRouterKeys: [priorActive, turnActive, pinned],
        }, 'activation-turn', variantId);
        lorebooks.commitScopeIntent({
            scopeId, expectedRevision: lorebooks.getScopeState(scopeId).revision, mutationId: 'activation-later-pin',
            action: 'set-pin', id: pinned, pinned: true,
        });
        lorebooks.commitScopeIntent({
            scopeId, expectedRevision: lorebooks.getScopeState(scopeId).revision, mutationId: 'activation-later-deactivate',
            action: 'deactivate', id: priorActive,
        });
        writeScope({ keywordActivatedKeys: [laterMatch, priorMatch, turnMatch] }, 'activation-later-match');

        const ack = chats.commitChat({
            chatId: scopeId, expectedRevision: turn.revision, loadToken: turn.loadToken, mutationId: 'activation-clear',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        expect(ack.loreChanged).toBe(true);
        expect(chats.getChat(scopeId).messages).toEqual([]);
        expect(lorebooks.getScopeState(scopeId).value).toMatchObject({
            keywordActivatedKeys: [laterMatch, priorMatch],
            activeRouterKeys: [pinned, removedByTurn],
            pinnedRouterKeys: [pinned],
        });
    });

    test('clearing a chat rejects removal of a lore entry that was pinned after its turn', () => {
        const scopeId = chat.chatId;
        const turn = chats.commitChat({
            chatId: scopeId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'pinned-entry-turn',
            operations: [{ type: 'message.append', payload: { mes: 'Reply introducing an NPC' } }],
        });
        const reply = chats.getChat(scopeId).messages[0];
        const variantId = chats.listMessageVariants({ chatId: scopeId, messageId: reply.message_id }).selectedVariantId;
        const [{ id }] = lorebooks.commitEntries({
            scopeId, chatId: scopeId, variantId, mutationId: 'pinned-entry-create',
            operations: [{ op: 'create', book: 'NPCs', category: 'NPC', label: 'New NPC', content: 'Campaign entry' }],
        }).created;
        lorebooks.commitScopeIntent({
            scopeId, expectedRevision: lorebooks.getScopeState(scopeId).revision, mutationId: 'pinned-entry-pin',
            action: 'set-pin', id, pinned: true,
        });

        expect(() => chats.commitChat({
            chatId: scopeId, expectedRevision: turn.revision, loadToken: turn.loadToken, mutationId: 'pinned-entry-clear',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        })).toThrow(expect.objectContaining({ code: 'CHAT_REWIND_CONFLICT', details: expect.objectContaining({ entryId: id, pinned: true }) }));
        expect(chats.getChat(scopeId).messages).toEqual([reply]);
        expect(lorebooks.getScopeState(scopeId).value.pinnedRouterKeys).toEqual([id]);
        expect(readEntrySnapshot(chats.database, id)).toBeTruthy();
    });

    test('historical edits without a captured rebuild profile succeed without rewinding or rebuilding', () => {
        const first = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'append-first',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: 'First.' } }],
        });
        const firstId = chats.getChat(chat.chatId).messages[0].message_id;
        const firstVariantId = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(firstId).variant_id;
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Derived from first', {
            variantId: firstVariantId, mutationId: 'first-effect', revision: 0,
        });
        const second = chats.commitChat({
            chatId: chat.chatId, expectedRevision: first.revision, loadToken: first.loadToken,
            mutationId: 'append-second',
            operations: [{ type: 'message.append', payload: { name: 'Player', mes: 'Second.' } }],
        });
        let revision = second.revision;
        let loadToken = second.loadToken;
        const edited = chats.commitChat({
            chatId: chat.chatId, expectedRevision: revision, loadToken,
            mutationId: 'edit-first',
            operations: [{ type: 'message.replace', messageId: firstId, payload: { name: 'Narrator', mes: 'First! ' } }],
        });
        expect(edited.rebuild).toBeNull();
        revision = edited.revision;
        loadToken = edited.loadToken;

        const reordered = chats.commitChat({
            chatId: chat.chatId, expectedRevision: revision, loadToken,
            mutationId: 'reorder',
            operations: [{ type: 'messages.reorder', messageIds: chats.getChat(chat.chatId).messages.map(row => row.message_id).reverse() }],
        });
        expect(reordered.rebuild).toBeNull();
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toBe('Derived from first');
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);
    });

    test('deleting the latest message reverses its effects atomically, including snapshot omission', () => {
        const first = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'append-tail-a',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: 'First.' } }],
        });
        const firstMessage = chats.getChat(chat.chatId).messages[0];
        const firstVariantId = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(firstMessage.message_id).variant_id;
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'First memo', {
            variantId: firstVariantId, mutationId: 'tail-first-effect', revision: 0,
        });
        const second = chats.commitChat({
            chatId: chat.chatId, expectedRevision: first.revision, loadToken: first.loadToken,
            mutationId: 'append-tail-b',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: 'Second.' } }],
        });
        const secondMessage = chats.getChat(chat.chatId).messages[1];
        const secondVariantId = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(secondMessage.message_id).variant_id;
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Second memo', {
            variantId: secondVariantId, mutationId: 'tail-second-effect', revision: 1,
        });

        chats.testHooks.beforeCommit = () => { throw new Error('injected failure'); };
        expect(() => chats.commitChat({
            chatId: chat.chatId, expectedRevision: second.revision, loadToken: second.loadToken,
            mutationId: 'delete-tail-failed', operations: [{ type: 'message.delete', messageId: secondMessage.message_id }],
        })).toThrow('injected failure');
        delete chats.testHooks.beforeCommit;
        expect(chats.getChat(chat.chatId).messages).toHaveLength(2);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toBe('Second memo');

        const removed = chats.commitChat({
            chatId: chat.chatId, expectedRevision: second.revision, loadToken: second.loadToken,
            mutationId: 'delete-tail', operations: [{ type: 'message.delete', messageId: secondMessage.message_id }],
        });
        expect(removed.componentRevisions.tracker).toBe(3);
        expect(chats.getChat(chat.chatId).messages).toEqual([firstMessage]);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toBe('First memo');
        expect(chats.commitChat({
            chatId: chat.chatId, expectedRevision: removed.revision, loadToken: removed.loadToken,
            mutationId: 'snapshot-remove-tail',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        }).componentRevisions.tracker).toBe(4);
        expect(chats.getChat(chat.chatId).messages).toEqual([]);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toBeUndefined();
    });

    test.each([
        ['Uses: 0/1\nTime: 2', true],
        ['Uses: 0/1\nTime: 3', false],
        ['New line\nUses: 1/1\nTime: 2', false],
    ])('tail rewind preserves independent tracker edits and rejects ambiguous changes (%s)', (live, safe) => {
        let identity = chat;
        for (const time of [1, 2]) {
            identity = chats.commitChat({
                chatId: chat.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken,
                mutationId: 'append-' + time, operations: [{ type: 'message.append', payload: { mes: 'Reply ' + time } }],
            });
            const messageId = chats.getChat(chat.chatId).messages.at(-1).message_id;
            const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId }).selectedVariantId;
            commitField('tracker', 'currentMemo', 'Uses: 1/1\nTime: ' + time, {
                variantId, mutationId: 'turn-' + time, revision: time - 1,
            });
        }
        commitField('tracker', 'currentMemo', live, { mutationId: 'edit', revision: 2 });
        const remove = () => chats.commitChat({
            chatId: chat.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken,
            mutationId: 'delete-tail', operations: [{ type: 'message.delete', messageId: chats.getChat(chat.chatId).messages.at(-1).message_id }],
        });
        if (safe) remove();
        else expect(remove).toThrow(expect.objectContaining({ code: 'CHAT_REWIND_CONFLICT' }));
        expect(chats.getChat(chat.chatId).messages).toHaveLength(safe ? 1 : 2);
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo)
            .toBe(safe ? 'Uses: 0/1\nTime: 1' : live);
    });

    test.each(['undo', 'redo', 'manual edit'])('tail deletion after Tracker history handles %s', outcome => {
        let identity = chat;
        const append = (text, isUser = false) => {
            identity = chats.commitChat({
                chatId: chat.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken,
                mutationId: `append-${text}`, operations: [{ type: 'message.append', payload: { mes: text, is_user: isUser } }],
            });
            return chats.getChat(chat.chatId).messages.at(-1);
        };
        const commitMemo = (message, memo, delta, revision) => {
            const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: message.message_id }).selectedVariantId;
            return multihog.commitComponent({
                scope: 'campaign', scopeId: chat.chatId, component: 'tracker', expectedRevision: revision,
                mutationId: `tracker-${memo}`, variantId, operations: [
                    { type: 'set', path: 'currentMemo', value: memo },
                    { type: 'set', path: 'lastDelta', value: delta },
                    ...(memo === 'First memo' ? [{ type: 'set', path: 'quests', value: [{ id: 'first-quest' }] }] : []),
                ],
            });
        };
        const greeting = append('Greeting');
        commitMemo(greeting, 'Initial memo', 'Initial delta', 0);
        commitMemo(append('First reply'), 'First memo', 'First delta', 1);
        const history = multihog.listTrackerHistory(chat.chatId);
        const undo = multihog.changeTrackerHistory({
            chatId: chat.chatId, action: 'undo', mutationId: 'undo-first-reply',
            expectedRevision: history.revision, token: history.token,
        });
        expect(undo.value).toMatchObject({ currentMemo: 'Initial memo', lastDelta: '', quests: [] });
        let revision = undo.revision;
        if (outcome === 'redo') {
            const redone = multihog.listTrackerHistory(chat.chatId);
            revision = multihog.changeTrackerHistory({ chatId: chat.chatId, action: 'redo', mutationId: 'redo-first-reply',
                expectedRevision: redone.revision, token: redone.token }).revision;
        }
        if (outcome === 'manual edit') revision = commitField('tracker', 'currentMemo', 'Independent memo edit', {
            mutationId: 'manual-memo', revision,
        }).revision;
        append('Follow-up', true);
        commitMemo(append('Second reply'), 'Second memo', 'Second delta', revision);
        const request = {
            chatId: chat.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken,
            mutationId: 'delete-after-tracker-undo', operations: [{ type: 'snapshot.replace', messages: [greeting] }],
        };

        if (outcome === 'manual edit') {
            expect(() => chats.commitChat(request)).toThrow(expect.objectContaining({
                code: 'CHAT_REWIND_CONFLICT', details: expect.objectContaining({ component: 'tracker', path: 'currentMemo' }),
            }));
            expect(chats.getChat(chat.chatId).messages).toHaveLength(4);
            expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toBe('Second memo');
            try {
                chats.commitChat(request);
            } catch (error) {
                expect(error.details.fields).toContain('tracker.currentMemo');
                request.operations[0].keepRewindConflicts = error.details.token;
            }
            chats.commitChat({ ...request, mutationId: 'keep-independent-edit' });
            expect(chats.getChat(chat.chatId).messages).toEqual([greeting]);
            expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toBe('Independent memo edit');
        } else {
            chats.commitChat(request);
            expect(chats.getChat(chat.chatId).messages).toEqual([greeting]);
            expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value)
                .toMatchObject({ currentMemo: 'Initial memo', lastDelta: 'Initial delta' });
        }
    });

    test('tail rewind retains a turn portrait and reverts its location image', () => {
        const saved = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'image-turn',
            operations: ['Greeting', 'Later reply'].map(mes => ({ type: 'message.append', payload: { mes } })),
        });
        const [greeting, reply] = chats.getChat(chat.chatId).messages;
        const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: reply.message_id }).selectedVariantId;
        const entries = lorebooks.commitEntries({ scopeId: chat.chatId, mutationId: 'image-subjects', operations: [
            { op: 'create', book: 'Characters', category: 'NPC', label: 'Ash', content: 'A traveler.' },
            { op: 'create', book: 'Locations', category: 'LOC', label: 'Village', content: 'A village.' },
        ] }).created;
        const references = ['https://example.invalid/ash.png', 'https://example.invalid/village.png'];
        const subjects = entries.map(({ id }, index) => {
            const kind = index === 0 ? 'npc' : 'location';
            const { subject } = chats.resolveVisualSubject({ chatId: chat.chatId, expectedRevision: saved.revision,
                loadToken: saved.loadToken, selector: { kind, entryId: id }, mutationId: `resolve-${kind}` });
            multihog.commitVisualReference({ chatId: chat.chatId, expectedChatRevision: saved.revision,
                expectedVisualRevision: index, target: { subjectId: subject.id, subjectChecksum: subject.checksum },
                reference: references[index], variantId, mutationId: `apply-${kind}` });
            return subject;
        });

        chats.commitChat({ chatId: chat.chatId, expectedRevision: saved.revision, loadToken: saved.loadToken,
            mutationId: 'rewind-image-turn', operations: [{ type: 'snapshot.replace', messages: [greeting] }] });

        const visual = multihog.getComponent('campaign', chat.chatId, 'visual').value;
        expect(visual.visualReferences).toEqual({ [subjects[0].id]: references[0] });
        expect(visual.visualReferencesByEntryId[entries[0].id].reference).toBe(references[0]);
    });

    test.each(['independent move', 'overlapping edit', 'edit to turn-created asset'])('tail deletion after a map roster change checks a later %s', outcome => {
        const saved = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'asset-turn',
            operations: ['Greeting', 'Later reply'].map(mes => ({ type: 'message.append', payload: { mes } })),
        });
        const [greeting, reply] = chats.getChat(chat.chatId).messages;
        const map = { version: 3, site: 'Village', kind: 'SETTLEMENT',
            areas: ['square', 'market'].map(id => ({ id, name: id, knowledge: 'VISITED' })),
            assets: [
                { id: 'elder', kind: 'CREATURE', name: 'Elder', location: 'square', detail: 'Waiting' },
                { id: 'old-cart', kind: 'OBJECT', name: 'Old cart', location: 'square' },
            ] };
        const scopeId = chat.chatId;
        const id = lorebooks.commitEntries({ scopeId, mutationId: 'seed-asset-map', operations: [
            { op: 'create', book: 'Locations', category: 'LOC', label: 'Village', content: 'Village', map: { document: map } },
        ] }).created[0].id;
        const writeMap = (mutationId, document, operationIds, variantId) => lorebooks.commitEntries({
            scopeId, mutationId, chatId: chat.chatId, variantId, operations: [{ op: 'setMap', id, document, operationIds }],
        });
        const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: reply.message_id }).selectedVariantId;
        const { document } = readEntrySnapshot(chats.database, id).map;
        const newAsset = { id: 'new-cart', kind: 'OBJECT', name: 'New cart', location: 'square' };
        document.assets = [newAsset, { ...document.assets[0], detail: 'Reading the notice' }];
        writeMap('turn-asset-edit', document, [{ id: 'replace-cart', signature: 'abc12345' }], variantId);
        const liveMap = readEntrySnapshot(chats.database, id).map;
        const elder = liveMap.document.assets.find(asset => asset.id === 'elder');
        elder.location = 'market';
        if (outcome === 'overlapping edit') elder.detail = 'Selling apples';
        if (outcome === 'edit to turn-created asset') liveMap.document.assets.find(asset => asset.id === 'new-cart').location = 'market';
        writeMap('manual-asset-edit', liveMap.document, liveMap.operationIds);
        const request = { chatId: chat.chatId, expectedRevision: saved.revision, loadToken: saved.loadToken,
            mutationId: 'rewind-asset-turn', operations: [{ type: 'snapshot.replace', messages: [greeting] }] };

        if (outcome === 'independent move') {
            chats.commitChat(request);
            expect(chats.getChat(chat.chatId).messages).toEqual([greeting]);
            const rewound = readEntrySnapshot(chats.database, id).map;
            expect(rewound.operationIds).toEqual([]);
            expect(rewound.document.assets.map(asset => asset.id)).toEqual(['elder', 'old-cart']);
            expect(rewound.document.assets[0]).toMatchObject({ location: 'market', detail: 'Waiting' });
        } else {
            expect(() => chats.commitChat(request)).toThrow(expect.objectContaining({ code: 'CHAT_REWIND_CONFLICT' }));
            expect(chats.getChat(chat.chatId).messages).toEqual([greeting, reply]);
            expect(readEntrySnapshot(chats.database, id).map).toEqual(liveMap);
            let token;
            try {
                chats.commitChat(request);
            } catch (error) {
                expect(error.details.fields).toEqual(['lore entry ' + id]);
                token = error.details.token;
            }
            expect(token).toBeTruthy();
            request.operations[0].keepRewindConflicts = token;
            elder.detail = 'Changed during review';
            writeMap('another-edit', liveMap.document, liveMap.operationIds);
            try {
                chats.commitChat({ ...request, mutationId: 'stale-review' });
                throw new Error('Stale review succeeded');
            } catch (error) {
                expect(error.code).toBe('CHAT_REWIND_CONFLICT');
                expect(error.details.token).not.toBe(token);
                request.operations[0].keepRewindConflicts = error.details.token;
            }
            chats.commitChat({ ...request, mutationId: 'confirmed-review' });
            expect(chats.getChat(chat.chatId).messages).toEqual([greeting]);
            expect(readEntrySnapshot(chats.database, id).map).toEqual(liveMap);
        }
    });

    test('tail deletion compares and restores legacy lore effects using structured maps and fields', () => {
        const saved = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'legacy-entry-turn',
            operations: ['Greeting', 'Later reply'].map(mes => ({ type: 'message.append', payload: { mes } })),
        });
        const [greeting, reply] = chats.getChat(chat.chatId).messages;
        const map = { version: 3, site: 'Crypt', kind: 'DUNGEON',
            areas: [{ id: 'hall', name: 'Hall', knowledge: 'VISITED', geometry: ['New geometry'], connections: [] }], assets: [] };
        const entryId = lorebooks.commitEntries({
            scopeId: chat.chatId, mutationId: 'converted-location',
            operations: [{ op: 'create', book: 'Locations', category: 'LOC', label: 'Crypt', keys: ['Crypt'],
                content: 'New chronicle', fields: { Overview: 'New overview' }, map: { document: map } }],
        }).created[0].id;
        const legacyBase = { ...readEntrySnapshot(chats.database, entryId) };
        for (const key of ['fields', 'map', 'role', 'parentId', 'parentPublicId']) delete legacyBase[key];
        const legacyBody = (text, document) => `[CORE]\n${text} overview\n[/CORE]\n\n${text} chronicle\n\n[MAP]\n${JSON.stringify(document)}\n[/MAP]`;
        const beforeMap = { ...map, areas: [{ ...map.areas[0], geometry: ['Old geometry'] }] };
        recordLoreEffect(chats.database, {
            chatId: chat.chatId, scopeId: chat.chatId,
            variantId: chats.listMessageVariants({ chatId: chat.chatId, messageId: reply.message_id }).selectedVariantId,
            entriesBefore: { [entryId]: { ...legacyBase, content: legacyBody('Old', beforeMap) } },
            entriesAfter: { [entryId]: { ...legacyBase, content: legacyBody('New', map) } },
        });

        chats.commitChat({
            chatId: chat.chatId, expectedRevision: saved.revision, loadToken: saved.loadToken, mutationId: 'rewind-legacy-entry',
            operations: [{ type: 'snapshot.replace', messages: [greeting] }],
        });
        expect(chats.getChat(chat.chatId).messages).toEqual([greeting]);
        expect(readEntrySnapshot(chats.database, entryId)).toMatchObject({
            content: 'Old chronicle', fields: [{ key: 'Overview', value: 'Old overview' }],
            map: { document: { areas: [{ geometry: ['Old geometry'] }] } },
        });
    });

    test('rejects effect writes from an unselected or foreign variant before changing state', () => {
        const appended = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'append-owner-test',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: 'First.' } }],
        });
        const messageId = chats.getChat(chat.chatId).messages[0].message_id;
        const oldVariant = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(messageId).variant_id;
        const replaced = chats.commitChat({
            chatId: chat.chatId, expectedRevision: appended.revision, loadToken: appended.loadToken,
            mutationId: 'replace-owner-test',
            operations: [{ type: 'message.replace', messageId, payload: { name: 'Narrator', mes: 'Second.' } }],
        });
        const selectedVariant = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(messageId).variant_id;
        expect(selectedVariant).not.toBe(oldVariant);
        const other = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'Other', messages: [
            { name: 'Narrator', mes: 'Foreign.' },
        ], mutationId: 'other-chat' });
        const foreignMessage = chats.getChat(other.chatId).messages[0].message_id;
        const foreignVariant = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(foreignMessage).variant_id;

        for (const variantId of [oldVariant, foreignVariant]) {
            expect(() => commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Should not land', {
                variantId, mutationId: `wrong-component:${variantId}`, revision: 0,
            })).toThrow(expect.objectContaining({ code: 'VARIANT_TARGET_CONFLICT' }));
            expect(() => lorebooks.saveScopeState({
                scopeId: chat.chatId, chatId: chat.chatId, variantId,
                mutationId: `wrong-lore:${variantId}`, expectedRevision: lorebooks.getScopeState(chat.chatId).revision,
                state: { keywordActivatedKeys: ['NPC:999'] },
            })).toThrow(expect.objectContaining({ code: 'VARIANT_TARGET_CONFLICT' }));
        }
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).revision).toBe(0);
        expect(lorebooks.getScopeState(chat.chatId).value.keywordActivatedKeys).toBeUndefined();
        expect(chats.getChat(chat.chatId).revision).toBe(replaced.revision);
        expect(commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'Selected', {
            variantId: selectedVariant, mutationId: 'selected-component', revision: 0,
        }).value.currentMemo).toBe('Selected');
    });

    test('deleting a trailing user message via snapshot after client UI normalization does not rewind or rebuild earlier turns', () => {
        const history = historicalTimeline();
        const messages = chats.getChat(chat.chatId).messages;
        const queued = chats.queueGeneration({
            chatId: chat.chatId, expectedRevision: history.last.revision, loadToken: history.last.loadToken,
            mutationId: 'aborted-tail-turn', userMessage: { name: 'Player', is_user: true, mes: 'Canceled prompt' },
        });
        expect(queued.userMessage).toMatchObject({ message_id: queued.userMessageId, name: 'Player', is_user: true, mes: 'Canceled prompt' });
        multihog.abortGeneration(queued.runId, { expectedRevision: queued.revision, mutationId: 'abort-tail-turn' });

        // Simulate client-side UI normalization on earlier unchanged turns (different send_date,
        // is_system: false, extra.streaming: false, single-swipe arrays, token_count, key order).
        const browserMessages = messages.map(message => ({
            extra: { ...(message.extra || {}), streaming: false, token_count: 42 },
            is_system: false,
            send_date: Number(message.send_date || 0) + 25,
            mes: message.mes,
            name: message.name,
            is_user: Boolean(message.is_user),
            message_id: message.message_id,
            ...(message.is_user ? {} : {
                swipe_id: Number(message.swipe_id ?? 0),
                swipes: Array.isArray(message.swipes) ? message.swipes : [message.mes],
                swipe_info: Array.isArray(message.swipe_info) ? message.swipe_info : [{ extra: {} }],
            }),
        }));
        const committed = chats.commitChat({
            chatId: chat.chatId, expectedRevision: queued.revision, loadToken: queued.loadToken,
            mutationId: 'delete-aborted-tail-snapshot',
            operations: [{ type: 'snapshot.replace', messages: browserMessages }],
        });
        expect(committed.rebuild).toBeNull();
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toContain('02:00 PM');
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);
    });

    test('hiding and unhiding historical messages via snapshot or message.replace does not rewind or rebuild campaign state', () => {
        const history = historicalTimeline();
        const messages = chats.getChat(chat.chatId).messages;
        const originalThirdVariant = chats.listMessageVariants({ chatId: chat.chatId, messageId: messages[2].message_id }).selectedVariantId;

        const hiddenSnapshot = chats.commitChat({
            chatId: chat.chatId,
            expectedRevision: history.last.revision,
            loadToken: history.last.loadToken,
            mutationId: 'hide-historical-snapshot',
            operations: [{
                type: 'snapshot.replace',
                metadata: { summaryception: { lastSummarizedIndex: 2 } },
                messages: messages.map(message => ({
                    ...message,
                    is_system: true,
                    extra: { ...(message.extra || {}), summaryception_hidden: true },
                })),
            }],
        });
        expect(hiddenSnapshot.rebuild).toBeNull();
        expect(chats.getChat(chat.chatId).messages.every(message => message.is_system === true)).toBe(true);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toContain('02:00 PM');
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);

        chats.database.prepare(`UPDATE multihog_variant_effect_sets
            SET effect_json = x'', checksum = '', raw_bytes = 0, invalidated_at = 1 WHERE variant_id = ?`).run(originalThirdVariant);
        const prunedThird = chats.database.prepare('SELECT invalidated_at, raw_bytes FROM multihog_variant_effect_sets WHERE variant_id = ?')
            .get(originalThirdVariant);
        expect(prunedThird.invalidated_at).not.toBeNull();
        expect(Number(prunedThird.raw_bytes)).toBe(0);

        const unhiddenSnapshot = chats.commitChat({
            chatId: chat.chatId,
            expectedRevision: hiddenSnapshot.revision,
            loadToken: hiddenSnapshot.loadToken,
            mutationId: 'unhide-historical-snapshot',
            operations: [{
                type: 'snapshot.replace',
                messages,
            }],
        });
        expect(unhiddenSnapshot.rebuild).toBeNull();
        expect(chats.getChat(chat.chatId).messages.every(message => !message.is_system)).toBe(true);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toContain('02:00 PM');
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);

        expect(chats.listMessageVariants({ chatId: chat.chatId, messageId: messages[2].message_id }).selectedVariantId)
            .toBe(originalThirdVariant);
        const restoredThird = chats.database.prepare('SELECT selected, invalidated_at, raw_bytes FROM multihog_variant_effect_sets WHERE variant_id = ?')
            .get(originalThirdVariant);
        expect(restoredThird.selected).toBe(1);
        expect(restoredThird.invalidated_at).toBeNull();
        expect(Number(restoredThird.raw_bytes)).toBeGreaterThan(0);

        const activeFirstVariant = chats.listMessageVariants({ chatId: chat.chatId, messageId: messages[0].message_id }).selectedVariantId;
        const restoredFirst = chats.database.prepare('SELECT selected, invalidated_at, raw_bytes FROM multihog_variant_effect_sets WHERE variant_id = ?')
            .get(activeFirstVariant);
        expect(restoredFirst.selected).toBe(1);
        expect(restoredFirst.invalidated_at).toBeNull();
        expect(Number(restoredFirst.raw_bytes)).toBeGreaterThan(0);

        const currentMessages = chats.getChat(chat.chatId).messages;
        const hiddenSingle = chats.commitChat({
            chatId: chat.chatId,
            expectedRevision: unhiddenSnapshot.revision,
            loadToken: unhiddenSnapshot.loadToken,
            mutationId: 'hide-historical-replace',
            operations: [{
                type: 'message.replace',
                messageId: currentMessages[0].message_id,
                payload: { ...currentMessages[0], is_system: true },
            }],
        });
        expect(hiddenSingle.rebuild).toBeNull();
        expect(chats.getChat(chat.chatId).messages[0].is_system).toBe(true);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toContain('02:00 PM');
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);
    });

    test('an in-flight or failed campaign rebuild can be aborted to cancel remaining jobs and unblock the chat', async () => {
        const history = historicalTimeline();
        const rebuilt = queueDerivedRebuild(chats.database, {
            chatId: chat.chatId, ordinal: 0, revision: history.last.revision,
            profile: rebuildProfile(chats.database, chat.chatId), mutationId: 'abortable-rebuild', now: Date.now(),
        });
        expect(rebuilt.required).toBe(true);
        let dispatched;
        let release;
        const started = new Promise(resolve => { dispatched = resolve; });
        const blocked = new Promise(resolve => { release = resolve; });
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore: lorebooks, directories, readSecret: () => '',
            provider: {
                async *dispatch(request) {
                    dispatched(request);
                    await blocked;
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    yield { type: 'done' };
                },
            },
        });
        coordinator.runOnce();
        const request = await started;
        try {
            const aborted = coordinator.abortGeneration(rebuilt.runId, {
                expectedRevision: history.last.revision, mutationId: 'stop-rebuild-run',
            });
            expect(aborted.aborted).toBe(true);
            expect(aborted.run.status).toBe('aborted');
            expect(request.signal.aborted).toBe(true);
            expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);
            expect(multihog.getActiveGenerationRun(chat.chatId)).toBeNull();
        } finally { release(); }
        await coordinator.waitForIdle();
    });

    test('map creation on a turn is undone on rewind, restored identically on redo, and can rewind again', () => {
        const timeline = historicalTimeline();
        const messages = chats.getChat(chat.chatId).messages;
        const retained = messages.slice(0, 2);
        const turn2Msg = messages[2];
        const turn2Variant = chats.listMessageVariants({ chatId: chat.chatId, messageId: turn2Msg.message_id }).selectedVariantId;
        const priorMemo = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo;

        const mapDocument = normalizeDungeonMapDocument({
            site: 'Sunken Crypt',
            kind: 'DUNGEON',
            areas: [
                { id: 'area-1', label: 'Entry Hall', tier: 'T1', visited: true, connections: [] },
            ],
            assets: [],
        }, 'Sunken Crypt');
        const scope = lorebooks.getScopeState(chat.chatId);
        const committed = lorebooks.commitEntries({
            scopeId: chat.chatId,
            chatId: chat.chatId,
            variantId: turn2Variant,
            mutationId: 'map-redo-t2-create-map',
            expectedScopeRevision: scope.revision,
            expectedBookRevisions: {},
            operations: [{
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Sunken Crypt',
                keys: ['Sunken Crypt'],
                content: 'Cold stone steps descending beneath the chapel.',
            }],
        });
        const createdId = committed.created[0].id;
        const entryRow = chats.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(createdId);
        writeStoredMap(chats.database, entryRow.id, mapDocument, ['op-crypt-1']);
        const afterEntry = readEntrySnapshot(chats.database, createdId);
        recordLoreEffect(chats.database, {
            variantId: turn2Variant,
            chatId: chat.chatId,
            scopeId: chat.chatId,
            scopeBefore: scope.value,
            scopeAfter: lorebooks.getScopeState(chat.chatId).value,
            entriesBefore: { [createdId]: null },
            entriesAfter: { [createdId]: afterEntry },
            now: Date.now(),
        });
        expect(readEntrySnapshot(chats.database, createdId)?.map?.document?.site).toBe('Sunken Crypt');
        expect(readVariantEffect(chats.database, turn2Variant)?.lore?.entries?.[createdId]).toBeDefined();

        const loadedBefore = chats.getChat(chat.chatId);
        const rewound = chats.commitChat({
            chatId: chat.chatId,
            expectedRevision: timeline.last.revision,
            loadToken: loadedBefore.loadToken,
            mutationId: 'map-redo-rewind-1',
            operations: [{ type: 'snapshot.replace', messages: retained }],
        });
        expect(readEntrySnapshot(chats.database, createdId)).toBeNull();
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).not.toBe(priorMemo);

        const redone = chats.redoLastRewind({
            chatId: chat.chatId,
            expectedRevision: rewound.revision,
            loadToken: rewound.loadToken,
            mutationId: 'map-redo-redo-1',
        });
        expect(redone.messages).toHaveLength(1);
        expect(redone.messages[0].message_id).toBe(turn2Msg.message_id);
        expect(redone.loreChanged).toBe(true);
        const restored = readEntrySnapshot(chats.database, createdId);
        expect(restored).not.toBeNull();
        expect(restored.map?.document?.site).toBe('Sunken Crypt');
        expect(restored.map?.operationIds).toEqual(['op-crypt-1']);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe(priorMemo);

        const rewoundAgain = chats.commitChat({
            chatId: chat.chatId,
            expectedRevision: redone.revision,
            loadToken: redone.loadToken,
            mutationId: 'map-redo-rewind-2',
            operations: [{ type: 'snapshot.replace', messages: retained }],
        });
        expect(readEntrySnapshot(chats.database, createdId)).toBeNull();
        expect(rewoundAgain.loreChanged).toBe(true);
    });

    test('tail rewind after detaching a turn-created map treats empty site maps and last-site id as reverted and supports redo', () => {
        const saved = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'detach-rewind-turn',
            operations: [
                { type: 'message.append', payload: { name: 'Player', is_user: true, mes: 'Begin.' } },
                { type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Opening at Tidegate.' } },
            ],
        });
        const [, reply] = chats.getChat(chat.chatId).messages;
        const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: reply.message_id }).selectedVariantId;
        const created = lorebooks.commitEntries({
            scopeId: chat.chatId, mutationId: 'seed-tidegate',
            operations: [{ op: 'create', book: 'Locations', category: 'LOC', label: 'Tidegate', content: 'A stone arch.' }],
        }).created[0].id;
        const mapDoc = {
            version: 3, site: 'Tidegate', kind: 'DUNGEON',
            areas: [{ id: 'arch', name: 'Arch', knowledge: 'KNOWN', connections: [], geometry: ['Dark stone.'] }],
            assets: [],
        };
        lorebooks.commitEntries({
            scopeId: chat.chatId, chatId: chat.chatId, variantId, mutationId: 'turn-create-map',
            operations: [{ op: 'setMap', id: created, document: mapDoc, operationIds: [{ id: 'init', signature: 'sig1' }] }],
        });
        let schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            { [created]: '02:00 AM, Day 1' }, { variantId, mutationId: 'turn-baseline-fired', revision: 0 }).revision;
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastSiteId',
            created, { variantId, mutationId: 'turn-baseline-site', revision: schedRev }).revision;

        // Simulate detach-map writing empty object and empty string out of band.
        lorebooks.commitEntries({
            scopeId: chat.chatId, mutationId: 'manual-detach-lore',
            operations: [{ op: 'removeMap', id: created }],
        });
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            {}, { mutationId: 'manual-detach-fired', revision: schedRev }).revision;
        commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastSiteId',
            '', { mutationId: 'manual-detach-site', revision: schedRev });

        const rewound = chats.commitChat({
            chatId: chat.chatId, expectedRevision: saved.revision, loadToken: saved.loadToken,
            mutationId: 'rewind-after-detach',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        expect(chats.getChat(chat.chatId).messages).toEqual([]);
        const schedulerAfterRewind = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value;
        expect(schedulerAfterRewind.mapEvolutionLastFiredBySite).toBeUndefined();
        expect(schedulerAfterRewind.mapEvolutionLastSiteId).toBeUndefined();

        const redone = chats.redoLastRewind({
            chatId: chat.chatId, expectedRevision: rewound.revision, loadToken: rewound.loadToken,
            mutationId: 'redo-after-detach-rewind',
        });
        expect(redone.messages).toHaveLength(2);
        expect(redone.messages.map(m => m.message_id)).toEqual(chats.getChat(chat.chatId).messages.map(m => m.message_id));
        const schedulerAfterRedo = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value;
        expect(schedulerAfterRedo.mapEvolutionLastFiredBySite).toEqual({ [created]: '02:00 AM, Day 1' });
        expect(schedulerAfterRedo.mapEvolutionLastSiteId).toBe(created);
    });

    test('per-site dictionary rewind preserves independent edits to other sites and fails closed on conflicting edits', () => {
        const saved = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'site-map-turn',
            operations: [
                { type: 'message.append', payload: { name: 'Narrator', mes: 'Greeting' } },
                { type: 'message.append', payload: { name: 'Narrator', mes: 'Later turn' } },
            ],
        });
        const [greeting, reply] = chats.getChat(chat.chatId).messages;
        const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: reply.message_id }).selectedVariantId;

        let schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            { 'LOC:1': '01:00 AM, Day 1', 'LOC:2': '01:00 AM, Day 1' }, { mutationId: 'seed-fired', revision: 0 }).revision;
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            { 'LOC:1': '02:00 AM, Day 1', 'LOC:2': '01:00 AM, Day 1' }, { variantId, mutationId: 'turn-fired', revision: schedRev }).revision;
        let mapRev = commitField(MULTIHOG_COMPONENTS.MAP, 'mapEvolutionThreadsBySite',
            { 'LOC:2': [{ summary: 'Keep me' }] }, { mutationId: 'seed-threads', revision: 0 }).revision;
        mapRev = commitField(MULTIHOG_COMPONENTS.MAP, 'mapEvolutionThreadsBySite',
            { 'LOC:1': [{ summary: 'Turn thread' }], 'LOC:2': [{ summary: 'Keep me' }] }, { variantId, mutationId: 'turn-threads', revision: mapRev }).revision;

        // Conflicting edit on LOC:1 itself (neither before nor after) must fail closed.
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            { 'LOC:1': '05:00 AM, Day 1', 'LOC:2': '01:00 AM, Day 1' }, { mutationId: 'conflict-loc1', revision: schedRev }).revision;
        const rewindRequest = {
            chatId: chat.chatId, expectedRevision: saved.revision, loadToken: saved.loadToken,
            mutationId: 'rewind-site-map-conflict',
            operations: [{ type: 'snapshot.replace', messages: [greeting] }],
        };
        let conflictError;
        try {
            chats.commitChat(rewindRequest);
        } catch (error) {
            conflictError = error;
        }
        expect(conflictError).toMatchObject({
            code: 'CHAT_REWIND_CONFLICT',
            details: expect.objectContaining({ fields: ['scheduler.mapEvolutionLastFiredBySite'] }),
        });

        // Restoring LOC:1 to its recorded value while independently modifying/removing LOC:2 succeeds.
        commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            { 'LOC:1': '02:00 AM, Day 1', 'LOC:2': '04:00 AM, Day 1' }, { mutationId: 'edit-loc2-fired', revision: schedRev });
        commitField(MULTIHOG_COMPONENTS.MAP, 'mapEvolutionThreadsBySite',
            { 'LOC:1': [{ summary: 'Turn thread' }] }, { mutationId: 'remove-loc2-threads', revision: mapRev });

        chats.commitChat({ ...rewindRequest, mutationId: 'rewind-site-map-ok' });
        expect(chats.getChat(chat.chatId).messages).toEqual([greeting]);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value.mapEvolutionLastFiredBySite)
            .toEqual({ 'LOC:1': '01:00 AM, Day 1', 'LOC:2': '04:00 AM, Day 1' });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).value.mapEvolutionThreadsBySite)
            .toEqual({});
    });

    test('multi-turn rewind succeeds after detaching a site baselined in an earlier turn', () => {
        const saved = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'multi-turn-sites',
            operations: [
                { type: 'message.append', payload: { name: 'Narrator', mes: 'Turn 1' } },
                { type: 'message.append', payload: { name: 'Narrator', mes: 'Turn 2' } },
            ],
        });
        const [m1, m2] = chats.getChat(chat.chatId).messages;
        const v1 = chats.listMessageVariants({ chatId: chat.chatId, messageId: m1.message_id }).selectedVariantId;
        const v2 = chats.listMessageVariants({ chatId: chat.chatId, messageId: m2.message_id }).selectedVariantId;

        let schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            { 'LOC:1': '02:00 AM, Day 1' }, { variantId: v1, mutationId: 'v1-fire', revision: 0 }).revision;
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            { 'LOC:1': '02:00 AM, Day 1', 'LOC:2': '03:00 AM, Day 1' }, { variantId: v2, mutationId: 'v2-fire', revision: schedRev }).revision;

        // Out-of-band detach of LOC:1 leaves only LOC:2.
        commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'mapEvolutionLastFiredBySite',
            { 'LOC:2': '03:00 AM, Day 1' }, { mutationId: 'detach-loc1', revision: schedRev });

        chats.commitChat({
            chatId: chat.chatId, expectedRevision: saved.revision, loadToken: saved.loadToken,
            mutationId: 'rewind-both-turns',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        expect(chats.getChat(chat.chatId).messages).toEqual([]);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value.mapEvolutionLastFiredBySite)
            .toBeUndefined();
    });

    test('tail rewind succeeds after world-history purge writes sentinel empty defaults', () => {
        const saved = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'world-purge-turn',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: 'Opening' } }],
        });
        const [reply] = chats.getChat(chat.chatId).messages;
        const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: reply.message_id }).selectedVariantId;

        let schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'worldProgressionLastFiredAtMinutes',
            120, { variantId, mutationId: 'wp-minutes', revision: 0 }).revision;
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'worldProgressionLastFiredPeriodLabel',
            'Day 1, 02:00 AM', { variantId, mutationId: 'wp-label', revision: schedRev }).revision;
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'worldProgressionLocationLastAdvanced',
            {}, { variantId, mutationId: 'wp-locs', revision: schedRev }).revision;

        // Simulate world-history purge writing sentinel defaults out of band.
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'worldProgressionLastFiredAtMinutes',
            -1, { mutationId: 'purge-minutes', revision: schedRev }).revision;
        schedRev = commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'worldProgressionLastFiredPeriodLabel',
            '', { mutationId: 'purge-label', revision: schedRev }).revision;
        commitField(MULTIHOG_COMPONENTS.SCHEDULER, 'worldProgressionLocationLastAdvanced',
            {}, { mutationId: 'purge-locs', revision: schedRev });

        chats.commitChat({
            chatId: chat.chatId, expectedRevision: saved.revision, loadToken: saved.loadToken,
            mutationId: 'rewind-after-purge',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        expect(chats.getChat(chat.chatId).messages).toEqual([]);
        const scheduler = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value;
        expect(scheduler.worldProgressionLastFiredAtMinutes).toBeUndefined();
        expect(scheduler.worldProgressionLastFiredPeriodLabel).toBeUndefined();
        expect(scheduler.worldProgressionLocationLastAdvanced).toBeUndefined();
    });

    test('redo preserves immutable message UUIDs across routine snapshot save and subsequent rewind (Issue 1)', () => {
        let rev = chat.revision;
        let token = chat.loadToken;
        let trackerRev = 0;
        const turnIds = [];
        for (let i = 0; i < 24; i++) {
            const appended = chats.commitChat({
                chatId: chat.chatId, expectedRevision: rev, loadToken: token,
                mutationId: `uuid-turn-${i}`,
                operations: [
                    { type: 'message.append', payload: { name: 'Player', is_user: true, mes: `Action ${i}` } },
                    { type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: `Reply ${i}` } },
                ],
            });
            rev = appended.revision;
            token = appended.loadToken;
            const msgs = chats.getChat(chat.chatId).messages;
            const assistantMsg = msgs.at(-1);
            turnIds.push(msgs.at(-2).message_id, assistantMsg.message_id);
            const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: assistantMsg.message_id }).selectedVariantId;
            trackerRev = commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', `memo-${i}`, {
                variantId, mutationId: `uuid-memo-${i}`, revision: trackerRev,
            }).revision;
        }
        expect(turnIds).toHaveLength(48);

        // Rewind all 48 messages in one step and redo them — every message keeps its UUID.
        const rewoundAll = chats.commitChat({
            chatId: chat.chatId, expectedRevision: rev, loadToken: token,
            mutationId: 'uuid-rewind-all',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        const redoneAll = chats.redoLastRewind({
            chatId: chat.chatId, expectedRevision: rewoundAll.revision, loadToken: rewoundAll.loadToken,
            mutationId: 'uuid-redo-all',
        });
        expect(redoneAll.messages).toHaveLength(48);
        expect(redoneAll.messages.map(m => m.message_id)).toEqual(turnIds);

        // Routine snapshot save using the redo response messages preserves IDs, variants, and effects.
        const routineSave = chats.commitChat({
            chatId: chat.chatId, expectedRevision: redoneAll.revision, loadToken: redoneAll.loadToken,
            mutationId: 'uuid-routine-save',
            operations: [{ type: 'snapshot.replace', messages: redoneAll.messages }],
        });
        expect(chats.database.prepare('SELECT count(*) AS n FROM multihog_variant_effect_sets WHERE chat_id = ?').get(chat.chatId).n).toBe(24);

        // Second rewind of the latest turn restores memo-22 (not memo-23).
        chats.commitChat({
            chatId: chat.chatId, expectedRevision: routineSave.revision, loadToken: routineSave.loadToken,
            mutationId: 'uuid-rewind-last',
            operations: [{ type: 'snapshot.replace', messages: redoneAll.messages.slice(0, 46) }],
        });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('memo-22');
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        expect(chats.database.prepare('PRAGMA quick_check').all()).toEqual([{ quick_check: 'ok' }]);
    });

    test('40 consecutive deletions and redos preserve all messages, UUIDs, effects, and tracker state without a 10-entry cutoff (Issue 2)', () => {
        let rev = chat.revision;
        let token = chat.loadToken;
        let trackerRev = 0;
        const originalIds = [];
        for (let i = 0; i < 40; i++) {
            const appended = chats.commitChat({
                chatId: chat.chatId, expectedRevision: rev, loadToken: token,
                mutationId: `depth-append-${i}`,
                operations: [{ type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: `Turn ${i}` } }],
            });
            rev = appended.revision;
            token = appended.loadToken;
            const msg = chats.getChat(chat.chatId).messages.at(-1);
            originalIds.push(msg.message_id);
            const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: msg.message_id }).selectedVariantId;
            trackerRev = commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', `memo-${i}`, {
                variantId, mutationId: `depth-memo-${i}`, revision: trackerRev,
            }).revision;
        }

        for (let remaining = 39; remaining >= 0; remaining--) {
            const current = chats.getChat(chat.chatId).messages;
            const rewound = chats.commitChat({
                chatId: chat.chatId, expectedRevision: rev, loadToken: token,
                mutationId: `depth-rewind-${remaining}`,
                operations: [{ type: 'snapshot.replace', messages: current.slice(0, remaining), allowClear: remaining === 0 }],
            });
            rev = rewound.revision;
            token = rewound.loadToken;
            expect(rewound.redoCount).toBe(40 - remaining);
        }
        expect(chats.getChat(chat.chatId).messages).toHaveLength(0);
        expect(chats.getChat(chat.chatId).redoCount).toBe(40);

        for (let i = 0; i < 40; i++) {
            const redone = chats.redoLastRewind({
                chatId: chat.chatId, expectedRevision: rev, loadToken: token,
                mutationId: `depth-redo-${i}`,
            });
            rev = redone.revision;
            token = redone.loadToken;
            expect(redone.messages).toHaveLength(1);
            expect(redone.messages[0].message_id).toBe(originalIds[i]);
            expect(redone.redoCount).toBe(39 - i);
        }
        expect(chats.getChat(chat.chatId).messages).toHaveLength(40);
        expect(chats.getChat(chat.chatId).messages.map(m => m.message_id)).toEqual(originalIds);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('memo-39');
        expect(chats.database.prepare('SELECT count(*) AS n FROM multihog_variant_effect_sets WHERE chat_id = ?').get(chat.chatId).n).toBe(40);
        expect(chats.database.prepare('SELECT count(*) AS n FROM multihog_message_variants WHERE chat_id = ?').get(chat.chatId).n).toBe(40);
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        expect(chats.database.prepare('PRAGMA quick_check').all()).toEqual([{ quick_check: 'ok' }]);
    });

    test('zero-effect chats still capture and restore server redo snapshots (Issue 2)', () => {
        const added = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'no-effect-add',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Plain line' } }],
        });
        const originalId = chats.getChat(chat.chatId).messages[0].message_id;
        const rewound = chats.commitChat({
            chatId: chat.chatId, expectedRevision: added.revision, loadToken: added.loadToken,
            mutationId: 'no-effect-rewind',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        expect(rewound.redoCount).toBe(1);
        const redone = chats.redoLastRewind({
            chatId: chat.chatId, expectedRevision: rewound.revision, loadToken: rewound.loadToken,
            mutationId: 'no-effect-redo',
        });
        expect(redone.redoCount).toBe(0);
        expect(redone.messages).toHaveLength(1);
        expect(redone.messages[0].message_id).toBe(originalId);
    });

    test('rewind fails closed when an effect row is missing for a variant with has_effects=1, while effect-free messages still rewind (Issue 3A)', () => {
        const added = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'corrupt-add',
            operations: [
                { type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Effect-free' } },
                { type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Turn 1' } },
                { type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Turn 2' } },
            ],
        });
        const [m0, m1, m2] = chats.getChat(chat.chatId).messages;
        const v1 = chats.listMessageVariants({ chatId: chat.chatId, messageId: m1.message_id }).selectedVariantId;
        const v2 = chats.listMessageVariants({ chatId: chat.chatId, messageId: m2.message_id }).selectedVariantId;
        let trackerRev = commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'memo-1', {
            variantId: v1, mutationId: 'corrupt-m1', revision: 0,
        }).revision;
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'memo-2', {
            variantId: v2, mutationId: 'corrupt-m2', revision: trackerRev,
        });

        // Simulate missing row corruption on v2.
        chats.database.prepare('DELETE FROM multihog_variant_effect_sets WHERE variant_id = ?').run(v2);
        expect(() => chats.commitChat({
            chatId: chat.chatId, expectedRevision: added.revision, loadToken: added.loadToken,
            mutationId: 'corrupt-rewind',
            operations: [{ type: 'snapshot.replace', messages: [m0, m1] }],
        })).toThrow(expect.objectContaining({ code: 'VARIANT_EFFECTS_MISSING', status: 409 }));
        expect(chats.getChat(chat.chatId).messages).toHaveLength(3);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('memo-2');

        // Also test legitimate effect-free assistant message rewinds cleanly.
        const fresh = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'EffectFree', messages: [], mutationId: 'ef-create' });
        const efAdd = chats.commitChat({
            chatId: fresh.chatId, expectedRevision: fresh.revision, loadToken: fresh.loadToken,
            mutationId: 'ef-add',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'No effect' } }],
        });
        chats.commitChat({
            chatId: fresh.chatId, expectedRevision: efAdd.revision, loadToken: efAdd.loadToken,
            mutationId: 'ef-rewind',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        expect(chats.getChat(fresh.chatId).messages).toEqual([]);
    });

    test('effect writers reject user, plain system, and tool-intermediary variants while allowing level-up system messages; hidden message effects still rewind (Issue 3B)', () => {
        const added = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'roles-add',
            operations: [
                { type: 'message.append', payload: { name: 'Player', is_user: true, mes: 'Hi' } },
                { type: 'message.append', payload: { name: 'System', is_system: true, mes: 'Note' } },
                { type: 'message.append', payload: { name: 'Tool', is_user: false, mes: 'Call', extra: { is_tool_intermediary: true } } },
                { type: 'message.append', payload: { name: 'LevelUp', is_system: true, mes: 'Ding', extra: { multihogLevelUp: true } } },
                { type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Reply' } },
            ],
        });
        const [userMsg, sysMsg, toolMsg, lvlMsg, narratorMsg] = chats.getChat(chat.chatId).messages;
        for (const [label, msg] of [['user', userMsg], ['system', sysMsg], ['tool', toolMsg]]) {
            const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: msg.message_id }).selectedVariantId;
            expect(() => commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', `bad-${label}`, {
                variantId, mutationId: `bad-comp-${label}`, revision: 0,
            })).toThrow(expect.objectContaining({ code: 'VARIANT_TARGET_CONFLICT', status: 409 }));
            expect(() => lorebooks.commitEntries({
                scopeId: chat.chatId, chatId: chat.chatId, variantId,
                mutationId: `bad-lore-${label}`,
                operations: [{ op: 'create', book: 'Test', category: 'NPC', label: `Bad-${label}`, content: 'x' }],
            })).toThrow(expect.objectContaining({ code: 'VARIANT_TARGET_CONFLICT', status: 409 }));
        }
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBeUndefined();

        // Level-up system message remains eligible.
        const lvlVariant = chats.listMessageVariants({ chatId: chat.chatId, messageId: lvlMsg.message_id }).selectedVariantId;
        const lvlWrite = commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'memo-lvl', {
            variantId: lvlVariant, mutationId: 'ok-lvl', revision: 0,
        });

        // Narrator message gains effect, is later hidden as is_system=true, and rewind must still revert its effect.
        const narVariant = chats.listMessageVariants({ chatId: chat.chatId, messageId: narratorMsg.message_id }).selectedVariantId;
        commitField(MULTIHOG_COMPONENTS.TRACKER, 'currentMemo', 'memo-nar', {
            variantId: narVariant, mutationId: 'ok-nar', revision: lvlWrite.revision,
        });
        const hidden = chats.commitChat({
            chatId: chat.chatId, expectedRevision: added.revision, loadToken: added.loadToken,
            mutationId: 'hide-narrator',
            operations: [{ type: 'message.replace', messageId: narratorMsg.message_id, payload: { ...narratorMsg, is_system: true } }],
        });
        chats.commitChat({
            chatId: chat.chatId, expectedRevision: hidden.revision, loadToken: hidden.loadToken,
            mutationId: 'rewind-hidden-narrator',
            operations: [{ type: 'snapshot.replace', messages: [userMsg, sysMsg, toolMsg, lvlMsg] }],
        });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe('memo-lvl');
    });

    test('redo faithfully restores chat metadata captured before rewind (Issue 4)', () => {
        const seeded = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'meta-seed',
            operations: [
                { type: 'metadata.patch', patch: { note: 'original' } },
                { type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Turn 1' } },
            ],
        });
        const rewound = chats.commitChat({
            chatId: chat.chatId, expectedRevision: seeded.revision, loadToken: seeded.loadToken,
            mutationId: 'meta-rewind',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true, metadata: { note: 'changed-during-rewind' } }],
        });
        expect(chats.getChat(chat.chatId).metadata.note).toBe('changed-during-rewind');

        const patched = chats.commitChat({
            chatId: chat.chatId, expectedRevision: rewound.revision, loadToken: rewound.loadToken,
            mutationId: 'meta-after-rewind',
            operations: [{ type: 'metadata.patch', patch: { note: 'changed-after-rewind', extra: true } }],
        });
        expect(chats.getChat(chat.chatId).metadata.note).toBe('changed-after-rewind');

        const redone = chats.redoLastRewind({
            chatId: chat.chatId, expectedRevision: patched.revision, loadToken: patched.loadToken,
            mutationId: 'meta-redo',
        });
        expect(redone.metadata.note).toBe('original');
        expect(redone.metadata.extra).toBeUndefined();
        expect(chats.getChat(chat.chatId).metadata.note).toBe('original');
        expect(chats.getChat(chat.chatId).metadata.extra).toBeUndefined();
    });

    test('snapshot append invalidates stale redo rows and colliding redo rows fail cleanly with CHAT_REDO_CONFLICT (Issue 5)', () => {
        const seeded = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'stale-seed',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Turn 1' } }],
        });
        const rewound = chats.commitChat({
            chatId: chat.chatId, expectedRevision: seeded.revision, loadToken: seeded.loadToken,
            mutationId: 'stale-rewind',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        expect(rewound.redoCount).toBe(1);

        // Appending a new message via snapshot.replace invalidates redo rows.
        const appended = chats.commitChat({
            chatId: chat.chatId, expectedRevision: rewound.revision, loadToken: rewound.loadToken,
            mutationId: 'stale-append-snapshot',
            operations: [{ type: 'snapshot.replace', messages: [{ message_id: crypto.randomUUID(), name: 'Narrator', is_user: false, mes: 'New branch' }] }],
        });
        expect(appended.redoCount).toBe(0);
        expect(() => chats.redoLastRewind({
            chatId: chat.chatId, expectedRevision: appended.revision, loadToken: appended.loadToken,
            mutationId: 'stale-redo-empty',
        })).toThrow(expect.objectContaining({ code: 'CHAT_REDO_EMPTY', status: 404 }));

        // Even if a stale redo row is injected directly with a colliding ordinal, redo throws CHAT_REDO_CONFLICT instead of ERR_SQLITE_ERROR.
        const colliding = chats.getChat(chat.chatId).messages[0];
        chats.database.prepare(`INSERT INTO multihog_chat_rewind_redo(chat_id, base_revision, messages_json, effects_json, metadata_json, created_at)
            VALUES (?, ?, ?, '[]', '{}', ?)`).run(
            chat.chatId,
            appended.revision,
            JSON.stringify({
                messages: [{
                    message_id: crypto.randomUUID(),
                    ordinal: 0,
                    payload_json: JSON.stringify({ name: 'Narrator', mes: 'Stale' }),
                    payload_checksum: crypto.createHash('sha256').update('{"name":"Narrator","mes":"Stale"}').digest('hex'),
                    search_text: 'Stale',
                    speaker: 'Narrator',
                    revision: 1,
                    created_at: Date.now(),
                    updated_at: Date.now(),
                }],
                variants: [],
                selections: [],
                slots: [],
            }),
            Date.now(),
        );
        expect(() => chats.redoLastRewind({
            chatId: chat.chatId, expectedRevision: appended.revision, loadToken: appended.loadToken,
            mutationId: 'stale-redo-conflict',
        })).toThrow(expect.objectContaining({ code: 'CHAT_REDO_CONFLICT', status: 409 }));
        expect(chats.getChat(chat.chatId).messages).toEqual([colliding]);

        // queueGeneration also invalidates pending redo snapshots.
        const queuedChat = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'QueueRedo', messages: [], mutationId: 'qr-create' });
        const qrAdd = chats.commitChat({
            chatId: queuedChat.chatId, expectedRevision: queuedChat.revision, loadToken: queuedChat.loadToken,
            mutationId: 'qr-add',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'Old' } }],
        });
        const qrRewind = chats.commitChat({
            chatId: queuedChat.chatId, expectedRevision: qrAdd.revision, loadToken: qrAdd.loadToken,
            mutationId: 'qr-rewind',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        expect(qrRewind.redoCount).toBe(1);
        const queued = chats.queueGeneration({
            chatId: queuedChat.chatId, expectedRevision: qrRewind.revision, loadToken: qrRewind.loadToken,
            mutationId: 'qr-queue', userMessage: { name: 'Player', is_user: true, mes: 'Forward' },
        });
        expect(queued.redoCount).toBe(0);
    });

    test('scenario baseline protection rejects clearing or deleting the opening message even with zero effect rows (Issue 6)', () => {
        const scenarioChat = chats.createChat({
            kind: 'character', ownerKey: 'sera', name: 'ScenarioGuard',
            metadata: { multihogScenario: { title: 'Gate', context: 'Opening.' } },
            messages: [{ name: 'Narrator', is_user: false, mes: 'Opening scene.' }],
            mutationId: 'sg-create',
        });
        const [opening] = chats.getChat(scenarioChat.chatId).messages;
        expect(chats.database.prepare('SELECT count(*) AS n FROM multihog_variant_effect_sets WHERE chat_id = ?').get(scenarioChat.chatId).n).toBe(0);

        for (const [label, operations] of [
            ['messages.clear', [{ type: 'messages.clear', confirm: 'CLEAR_CHAT' }]],
            ['snapshot.replace-empty', [{ type: 'snapshot.replace', messages: [], allowClear: true }]],
            ['message.delete-opening', [{ type: 'message.delete', messageId: opening.message_id }]],
        ]) {
            expect(() => chats.commitChat({
                chatId: scenarioChat.chatId, expectedRevision: scenarioChat.revision, loadToken: scenarioChat.loadToken,
                mutationId: `sg-${label}`,
                operations,
            })).toThrow(expect.objectContaining({ code: 'BASELINE_PROTECTED', status: 409 }));
        }
        expect(chats.getChat(scenarioChat.chatId).messages).toHaveLength(1);
    });
});
