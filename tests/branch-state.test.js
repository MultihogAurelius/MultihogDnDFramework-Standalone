import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { maintainRecoveryBases } from '../src/app-state/backup.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { readVariantEffect, inheritVariantEffect, writeBranchVariantEffect } from '../src/multihog/variant-effects.js';
import { recoverUserStateDatabase } from '../src/user-state/recovery.js';
import { readVisualSubject } from '../src/multihog/visual-subjects.js';
import { projectVisualReferences } from '../src/multihog/visual-references.js';

describe('historical isolated campaign branches', () => {
    let directories, app, chats, lore, multihog, source, first, second, firstVariant, secondVariant, npcId, futureId;
    function open() {
        app = new AppStateRepository(directories.root);
        lore = new LorebookRepository(directories.root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        multihog = new MultihogRepository(directories.root);
    }
    function close() { multihog?.close(); multihog = null; chats?.close(); chats = null; lore?.close(); lore = null; app?.close(); app = null; }
    function field(component, key, value, variantId, mutationId) {
        return multihog.commitComponent({ scope: 'campaign', scopeId: source.chatId, component, variantId, mutationId,
            expectedRevision: multihog.getComponent('campaign', source.chatId, component).revision,
            operations: [{ type: 'set', path: key, value }] });
    }
    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'campaign-branch-'));
        directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
        for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
        open();
        source = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'Source', mutationId: 'source',
            messages: [{ is_user: false, mes: 'Meet NPC:1.', extra: { preserved: true } }, { is_user: false, mes: 'Later developments.' }] });
        [first, second] = chats.getChat(source.chatId).messages;
        firstVariant = chats.listMessageVariants({ chatId: source.chatId, messageId: first.message_id }).selectedVariantId;
        secondVariant = chats.listMessageVariants({ chatId: source.chatId, messageId: second.message_id }).selectedVariantId;
        field('tracker', 'currentMemo', 'First picture.', firstVariant, 'first-memo');
        field('map', 'dungeonReality', { current: 'first' }, firstVariant, 'first-map');
        field('scheduler', 'routerLastRunChatLength', 1, firstVariant, 'first-cadence');
        npcId = lore.commitEntries({ scopeId: source.chatId, chatId: source.chatId, variantId: firstVariant, mutationId: 'first-lore',
            operations: [{ op: 'create', book: 'People', category: 'NPC', label: 'Sera', content: 'First biography.',
                entry: { comment: 'Sera', content: 'First biography.', key: ['Sera'], keysecondary: ['Captain'],
                    customField: 'keep', extensions: { custom: true } } }] }).created[0].id;
        lore.saveScopeState({ scopeId: source.chatId, chatId: source.chatId, variantId: firstVariant, mutationId: 'first-scope',
            expectedRevision: lore.getScopeState(source.chatId).revision, state: { activeRouterKeys: [npcId], campaignBooks: ['People'] } });
        field('tracker', 'npcRelationshipValues', { [npcId]: { friendship: 1 } }, firstVariant, 'first-relationships');
        field('tracker', 'currentMemo', 'Second picture.', secondVariant, 'second-memo');
        field('map', 'dungeonReality', { current: 'second' }, secondVariant, 'second-map');
        field('scheduler', 'routerLastRunChatLength', 2, secondVariant, 'second-cadence');
        futureId = lore.commitEntries({ scopeId: source.chatId, chatId: source.chatId, variantId: secondVariant, mutationId: 'second-lore',
            operations: [{ op: 'replace', id: npcId, content: 'Future biography.' },
                { op: 'create', book: 'People', category: 'NPC', label: 'Future rival', content: 'Not met yet.' }] }).created[0].id;
        lore.saveScopeState({ scopeId: source.chatId, chatId: source.chatId, variantId: secondVariant, mutationId: 'second-scope',
            expectedRevision: lore.getScopeState(source.chatId).revision,
            state: { activeRouterKeys: [npcId, futureId], campaignBooks: ['People'] } });
    });
    afterEach(() => { close(); fs.rmSync(directories.root, { recursive: true, force: true }); });

    test('permanent chat delete removes private state atomically and retries from its receipt', () => {
        const command = { chatId: source.chatId, expectedRevision: source.revision, loadToken: source.loadToken,
            mutationId: 'auto-purge', purge: true };
        expect(() => chats.deleteChat({ ...command, expectedRevision: source.revision - 1 })).toThrow();
        expect(lore.listBooks().map(b => b.name)).toContain('People');
        const result = chats.deleteChat(command);
        expect(result).toMatchObject({ deleted: true, purged: true });
        expect(result.loadToken).toBeUndefined();
        expect(chats.deleteChat(command)).toEqual(result);
        expect(chats.previewDeletedCampaigns()).toEqual([]);
        expect(lore.listBooks()).toEqual([]);
        expect(lore.getScopeState(source.chatId).revision).toBe(0);
        expect(lore.database.prepare('SELECT 1 FROM multihog_components WHERE scope_id=?').get(source.chatId)).toBeUndefined();
        expect(lore.database.prepare('SELECT 1 FROM chat_messages WHERE chat_id=?').get(source.chatId)).toBeUndefined();
    });

    test('automatic purge only reclaims this campaign’s unreferenced undo and variant data', () => {
        const db = lore.database;
        const other = chats.createChat({ kind: 'character', ownerKey: 'other', name: 'Keep', mutationId: 'keep-history' });
        for (const hash of ['shared', 'private', 'unrelated']) {
            db.prepare('INSERT INTO history_blobs VALUES (?, ?, 1, 1)').run(hash, Buffer.from('x'));
        }
        db.prepare('INSERT INTO campaign_history VALUES (?, 9, ?, ?, 1)').run(source.chatId, 'shared', 'private');
        db.prepare('INSERT INTO campaign_redo VALUES (?, 0, ?, NULL, 1)').run(other.chatId, 'shared');
        const effects = db.prepare(`SELECT b.checksum FROM multihog_variant_effect_blobs b
            JOIN multihog_variant_effect_sets s ON s.checksum=b.checksum WHERE s.chat_id=?`).all(source.chatId);
        expect(effects.length).toBeGreaterThan(0);
        chats.deleteChat({ ...source, expectedRevision: source.revision, mutationId: 'purge-history', purge: true });
        expect(db.prepare('SELECT checksum FROM history_blobs WHERE checksum IN (?, ?, ?) ORDER BY checksum')
            .all('shared', 'private', 'unrelated').map(row => row.checksum))
            .toEqual(['shared', 'unrelated']);
        for (const effect of effects) {
            expect(db.prepare('SELECT 1 FROM multihog_variant_effect_blobs WHERE checksum=?').get(effect.checksum)).toBeUndefined();
        }
    });

    test('automatic deletion keeps a branch parent even if the child has been recycled', () => {
        const branch = chats.branchChat(request());
        const child = chats.getChat(branch.chatId);
        chats.deleteChat({ ...child, expectedRevision: child.revision, mutationId: 'recycle-child' });
        const result = chats.deleteChat({ ...source, expectedRevision: source.revision, mutationId: 'keep-parent', purge: true });
        expect(result.purged).toBe(false);
        expect(chats.previewDeletedCampaigns().find(c => c.chatId === source.chatId).child).toBe(branch.chatId);
        expect(lore.getScopeState(source.chatId).value.campaignBooks).toEqual(['People']);
    });

    test('automatic delete purges private books while keeping another campaign’s shared book', () => {
        const other = chats.createChat({ kind: 'character', ownerKey: 'other', name: 'Private', mutationId: 'other' });
        const privateName = seedWorld(other.chatId);
        lore.attachBookToScope(other.chatId, 'People');
        expect(chats.deleteChat({ ...other, expectedRevision: other.revision, mutationId: 'auto', purge: true }).purged).toBe(true);
        expect(lore.listBooks().map(b => b.name)).not.toContain(privateName);
        expect(lore.getScopeState(source.chatId).value.campaignBooks).toEqual(['People']);
        expect(chats.getChat(source.chatId).chatId).toBe(source.chatId);
    });

    test('purge all preview reserves a shared owner and can purge the remaining eligible set', () => {
        const a = deletedCampaign();
        const b = deletedCampaign();
        const c = deletedCampaign();
        lore.attachBookToScope(b.chatId, a.book);
        const preview = chats.previewDeletedCampaigns();
        const eligible = preview.filter(plan => !plan.blocked && !plan.keepForSharedBook);
        expect(eligible).toHaveLength(2);
        expect(chats.purgeDeletedCampaigns(selection(...eligible)).purged).toContain(c.chatId);
        expect(chats.previewDeletedCampaigns()).toHaveLength(1);
        expect(lore.listBooks().map(book => book.name)).toContain(a.book);
    });

    test('narrator deletion only purges newly deleted chats and protects branch parents', () => {
        const recycled = deletedCampaign();
        const branch = chats.branchChat(request());
        const result = chats.deleteOwnerChats({ kind: 'character', ownerKey: 'sera', mutationId: 'narrator', purge: true });
        expect(result.deleted).toBe(2);
        expect(chats.previewDeletedCampaigns().map(c => c.chatId).sort()).toEqual([source.chatId, recycled.chatId].sort());
        expect(chats.listChats({ includeDeleted: true }).map(c => c.chatId)).not.toContain(branch.chatId);
        expect(lore.listBooks().map(b => b.name)).toContain(recycled.book);
    });

    function deletedCampaign() {
        const chat = chats.createChat({ kind: 'character', ownerKey: 'sera', name: crypto.randomUUID(),
            mutationId: crypto.randomUUID(), messages: [{ mes: 'Remember this.' }] });
        const book = seedWorld(chat.chatId);
        const deleted = chats.deleteChat({ ...chat, expectedRevision: chat.revision, mutationId: crypto.randomUUID() });
        return { ...deleted, book };
    }

    function selection(...plans) {
        return { confirm: 'PURGE_SELECTED', mutationId: crypto.randomUUID(),
            campaigns: plans.map(({ chatId, token }) => ({ chatId, token })) };
    }

    test('selected purge removes private data once and preserves shared lore and unselected chats', () => {
        const target = deletedCampaign();
        const keep = deletedCampaign();
        lore.attachBookToScope(target.chatId, 'People');
        const plan = chats.previewDeletedCampaigns().find(c => c.chatId === target.chatId);
        expect(plan.messages).toBe(1);
        expect(plan.books).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'People', shared: 1 }),
            expect.objectContaining({ name: target.book, entries: 1, shared: 0 }),
        ]));
        const payload = selection(plan);
        expect(() => chats.purgeDeletedCampaigns({ ...payload, confirm: '' })).toThrow(/confirm/i);
        expect(chats.purgeDeletedCampaigns(payload).purged).toEqual([target.chatId]);
        expect(chats.purgeDeletedCampaigns(payload).purged).toEqual([target.chatId]);
        expect(chats.previewDeletedCampaigns().map(c => c.chatId)).toEqual([keep.chatId]);
        expect(lore.listBooks().map(b => b.name).sort()).toEqual(['People', keep.book].sort());
        expect(lore.getScopeState(target.chatId).revision).toBe(0);
        expect(lore.getScopeState(source.chatId).value.campaignBooks).toEqual(['People']);
    });

    test('a restored chat or changed book ownership invalidates the entire selection', () => {
        const a = deletedCampaign();
        const b = deletedCampaign();
        const plans = chats.previewDeletedCampaigns();
        lore.attachBookToScope(source.chatId, a.book);
        expect(() => chats.purgeDeletedCampaigns(selection(...plans))).toThrow(/review/i);
        const refreshed = chats.previewDeletedCampaigns();
        chats.restoreChat({ ...b, expectedRevision: b.revision, mutationId: 'restore' });
        expect(() => chats.purgeDeletedCampaigns(selection(...refreshed))).toThrow(/only deleted/i);
        expect(chats.previewDeletedCampaigns().map(c => c.chatId)).toEqual([a.chatId]);
        expect(chats.getChat(b.chatId).chatId).toBe(b.chatId);
    });

    test('a shared scope cannot be purged through either endpoint', () => {
        const target = deletedCampaign();
        const before = chats.previewDeletedCampaigns();
        // Simulate an ambiguous legacy binding that current scope writers refuse to create.
        field('campaign-config', 'lorebookScopeId', source.chatId, secondVariant, 'shared-scope');
        lore.database.prepare(`UPDATE multihog_components SET payload=json_set(payload,'$.lorebookScopeId',?)
            WHERE scope_id=? AND component_name='campaign-config'`).run(target.chatId, source.chatId);
        expect(chats.previewDeletedCampaigns()[0].blocked).toMatch(/shared/);
        expect(() => chats.purgeDeletedCampaigns(selection(...before))).toThrow(/review/i);
        expect(() => chats.purgeChat({ chatId: target.chatId, mutationId: 'direct',
            confirm: `PURGE-${target.chatId}` })).toThrow(/shared/i);
        expect(lore.getScopeState(target.chatId).value.campaignBooks).toEqual([target.book]);
    });

    test('selecting every owner of a shared book rolls back the batch', () => {
        const a = deletedCampaign();
        const b = deletedCampaign();
        lore.attachBookToScope(b.chatId, a.book);
        expect(() => chats.purgeDeletedCampaigns(selection(...chats.previewDeletedCampaigns()))).toThrow(/one owner/);
        expect(chats.previewDeletedCampaigns()).toHaveLength(2);
        expect(lore.listBooks().map(book => book.name)).toEqual(expect.arrayContaining([a.book, b.book]));
    });

    function seedWorld(scopeId = crypto.randomUUID()) {
        const book = `World ${scopeId}`;
        lore.commitEntries({ scopeId, mutationId: crypto.randomUUID(),
            operations: [{ op: 'create', book, category: 'NPC', label: 'Keeper', content: 'Guard.' }] });
        lore.saveScopeState({ scopeId, expectedRevision: lore.getScopeState(scopeId).revision,
            mutationId: crypto.randomUUID(), state: { campaignBooks: [book] } });
        return book;
    }

    test('orphan cleanup protects chat tombstones, shared, native, redirected and simulated worlds', () => {
        const chat = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'Keep', mutationId: 'keep' });
        seedWorld(chat.chatId);
        expect(lore.previewOrphanWorlds().worlds).toEqual([]);
        chats.deleteChat({ ...chat, expectedRevision: chat.revision, mutationId: 'soft-delete' });
        const shared = seedWorld();
        lore.attachBookToScope(source.chatId, shared);
        const native = crypto.randomUUID();
        seedWorld(native);
        lore.deleteScope(native);
        const redirected = crypto.randomUUID();
        seedWorld(redirected);
        field('campaign-config', 'lorebookScopeId', redirected, secondVariant, 'redirect');
        const simulation = crypto.randomUUID();
        seedWorld(simulation);
        lore.database.prepare('INSERT INTO multihog_world_simulations VALUES (?, ?, 1, ?, 1, ?, 1, 1)')
            .run(simulation, crypto.randomUUID(), 'Keep', 'ready');
        expect(lore.previewOrphanWorlds().worlds).toEqual([]);
    });

    test('an edit after preview invalidates cleanup even when the name and entry count stay the same', () => {
        const scopeId = crypto.randomUUID();
        const book = seedWorld(scopeId);
        const preview = lore.previewOrphanWorlds();
        const { id } = lore.database.prepare('SELECT public_id AS id FROM entries WHERE lorebook_id=?')
            .get(preview.worlds[0].id);
        lore.commitEntries({ scopeId, mutationId: crypto.randomUUID(),
            operations: [{ op: 'replace', id, content: 'New content.' }] });
        expect(() => lore.deleteOrphanWorlds(preview.token)).toThrow(/review/i);
        expect(lore.previewOrphanWorlds().worlds[0].name).toBe(book);
    });

    test('cleanup requires the exact preview and rechecks ownership atomically', () => {
        const firstBook = seedWorld();
        const secondBook = seedWorld();
        const preview = lore.previewOrphanWorlds();
        expect(preview.worlds.map(w => w.name)).toEqual([firstBook, secondBook]);
        expect(preview.worlds[0].entries).toBe(1);
        expect(() => lore.deleteOrphanWorlds()).toThrow(/review/i);
        lore.attachBookToScope(source.chatId, secondBook);
        expect(() => lore.deleteOrphanWorlds(preview.token)).toThrow(/review/i);
        const refreshed = lore.previewOrphanWorlds();
        expect(refreshed.worlds.map(w => w.name)).toEqual([firstBook]);
        expect(lore.deleteOrphanWorlds(refreshed.token).deleted).toBe(1);
        expect(lore.listBooks().map(b => b.name)).toContain(secondBook);
        expect(lore.listBooks().map(b => b.name)).not.toContain(firstBook);
        expect(() => lore.deleteOrphanWorlds(refreshed.token)).toThrow(/review/i);
    });
    function request(overrides = {}) { return { sourceChatId: source.chatId, throughMessageId: first.message_id,
        targetChatId: crypto.randomUUID(), name: 'Separate timeline', expectedRevision: source.revision,
        loadToken: source.loadToken, mutationId: 'branch', ...overrides }; }
    test('a spatial branch owns a remapped frame and independent discovery', () => {
        const scopeId = source.chatId;
        lore.commitEntries({ scopeId, mutationId: 'geography', activateWorld: true,
            expectedScopeRevision: lore.getScopeState(scopeId).revision,
            operations: ['North', 'Ford', 'Warrens'].map((label, index) => ({ op: 'create', category: 'LOC', book: 'Places',
                label, extensions: { locationTier: index ? 'T2' : 'T1' }, parentId: index ? '$created:0' : null })),
            geography: { sites: [{ id: '$created:1', state: 'visited' },
                { id: '$created:2', placement: { relativeTo: '$created:1', bearing: 'NW', distance: 18 } }],
            routes: [{ from: '$created:1', to: '$created:2', distance: 24, name: 'Trail' }] } });
        const original = lore.getScopeState(scopeId).value.spatial;
        const branch = chats.branchChat(request({ throughMessageId: second.message_id }));
        const copy = lore.getScopeState(branch.chatId);
        const world = copy.value.spatial;
        expect(world.worldId).not.toBe(original.worldId);
        expect(Object.keys(world.sites)).not.toEqual(Object.keys(original.sites));
        expect(Object.keys(world.territories)).not.toEqual(Object.keys(original.territories));
        expect(Object.values(world.territories)).toEqual(Object.values(original.territories));
        expect(world.sites[world.routes[0].from].state).toBe('visited');
        lore.commitEntries({ scopeId: branch.chatId, mutationId: 'learn', operations: [], expectedScopeRevision: copy.revision,
            geography: { sites: [{ id: world.routes[0].to, state: 'located' }] } });
        expect(lore.getScopeState(scopeId).value.spatial).toEqual(original);
    });

    function sourcePicture() {
        return { chat: chats.getChat(source.chatId), scope: lore.getScopeState(source.chatId), book: lore.getBook('People'),
            bookRevision: lore.getBookRevision('People'),
            components: multihog.database.prepare('SELECT * FROM multihog_components WHERE scope_type = \'campaign\' AND scope_id = ? ORDER BY component_name').all(source.chatId),
            effects: [readVariantEffect(multihog.database, firstVariant), readVariantEffect(multihog.database, secondVariant)] };
    }

    test('branches remap immutable Skeleton source books in state and effects without rewriting unrelated counts', () => {
        const sourceId = multihog.inspectSkeletonSources({ chatId: source.chatId }).books[0].id;
        const inspected = multihog.inspectSkeletonSources({ chatId: source.chatId });
        multihog.commitSkeletonSources({ chatId: source.chatId, scopeId: inspected.scopeId, mapRevision: inspected.mapRevision,
            configRevision: inspected.configRevision, inspectionToken: inspected.token, mutationId: 'source-choice', operations: [{ type: 'select', bookIds: [sourceId] }] });
        field('map', 'worldProgressionSkeletonFactions', sourceId, null, 'unchanged-count');
        const effect = readVariantEffect(multihog.database, firstVariant);
        effect.components.map.fields.worldProgressionSkeletonLorebookFilter = { before: { present: false }, after: { present: true, value: [sourceId] } };
        multihog.database.exec('BEGIN IMMEDIATE');
        writeBranchVariantEffect(multihog.database, { variantId: firstVariant, chatId: source.chatId, effect, now: Date.now() });
        multihog.database.exec('COMMIT');
        const before = sourcePicture(), result = chats.branchChat(request());
        expect(sourcePicture()).toEqual(before);
        const view = multihog.inspectSkeletonSources({ chatId: result.chatId }), clonedId = view.books[0].id;
        expect(clonedId).not.toBe(sourceId); expect(view.selectedBookIds).toEqual([clonedId]); expect(view.selectionValid).toBe(true);
        expect(multihog.getComponent('campaign', result.chatId, 'map').value.worldProgressionSkeletonFactions).toBe(sourceId);
        const message = chats.getChat(result.chatId).messages[0], variant = chats.listMessageVariants({ chatId: result.chatId, messageId: message.message_id }).selectedVariantId;
        expect(readVariantEffect(multihog.database, variant).components.map.fields.worldProgressionSkeletonLorebookFilter.after.value).toEqual([clonedId]);
    });
    test('a source choice absent from an older branch baseline rejects atomically instead of retaining a parent book ID', () => {
        lore.commitEntries({ scopeId: source.chatId, chatId: source.chatId, variantId: secondVariant, mutationId: 'future-source-book',
            operations: [{ op: 'create', book: 'Future archive', category: 'LOC', label: 'Future place', content: 'Not known in the first scene.' }] });
        const inspected = multihog.inspectSkeletonSources({ chatId: source.chatId }), id = inspected.books.find(book => book.name === 'Future archive').id;
        multihog.commitSkeletonSources({ chatId: source.chatId, scopeId: inspected.scopeId, mapRevision: inspected.mapRevision,
            configRevision: inspected.configRevision, inspectionToken: inspected.token, mutationId: 'future-source-choice', operations: [{ type: 'select', bookIds: [id] }] });
        const before = sourcePicture(), input = request();
        expect(() => chats.branchChat(input)).toThrow(expect.objectContaining({ code: 'BRANCH_BASELINE_UNAVAILABLE' }));
        expect(sourcePicture()).toEqual(before); expect(lore.getBook('Future archive')).not.toBeNull();
        expect(multihog.database.prepare('SELECT id FROM chats WHERE id = ?').get(input.targetChatId)).toBeUndefined();
    });

    test('earlier branches inherit the chosen picture and cloned IDs without changing the source', () => {
        const before = sourcePicture();
        const result = chats.branchChat(request());
        const targetNpc = result.entryIdMap[npcId];
        expect(sourcePicture()).toEqual(before);
        expect(multihog.getComponent('campaign', result.chatId, 'tracker').value).toMatchObject({
            currentMemo: 'First picture.', npcRelationshipValues: { [targetNpc]: { friendship: 1 } } });
        expect(multihog.getComponent('campaign', result.chatId, 'map').value.dungeonReality).toEqual({ current: 'first' });
        expect(multihog.getComponent('campaign', result.chatId, 'scheduler').value.routerLastRunChatLength).toBe(1);
        expect(lore.getScopeState(result.chatId).value.activeRouterKeys).toEqual([targetNpc]);
        expect(lore.catalog({ scopeId: result.chatId })).toHaveLength(1);
        expect(lore.readEntries([targetNpc])[0].entry).toMatchObject({ content: 'First biography.', customField: 'keep' });
        const targetMessage = chats.getChat(result.chatId).messages[0];
        expect(targetMessage.message_id).not.toBe(first.message_id);
        expect(targetMessage.mes).toBe(`Meet ${targetNpc}.`);
        expect(targetMessage.extra).toEqual({ preserved: true });
        const variant = chats.listMessageVariants({ chatId: result.chatId, messageId: targetMessage.message_id }).selectedVariantId;
        expect(readVariantEffect(multihog.database, variant).lore.entries[targetNpc].after).toMatchObject({
            publicId: targetNpc, id: Number(targetNpc.split(':')[1]), book: result.bookIdMap.People });
        lore.commitEntries({ scopeId: result.chatId, mutationId: 'branch-edit', operations: [{ op: 'replace', id: targetNpc, content: 'Branch-only edit.' }] });
        expect(lore.readEntries([npcId])[0].entry.content).toBe('Future biography.');
        expect(lore.verifySearchIndex()).toBe(true);
    });
    test('branches remap memo actor UUIDs with their bound visual subjects and variant effects', () => {
        field('tracker', 'currentMemo', '[PARTY]\nAsh: 8/10 HP\n[/PARTY]', secondVariant, 'memo-actor-baseline');
        const subject = chats.resolveVisualSubject({ chatId: source.chatId, expectedRevision: source.revision, loadToken: source.loadToken,
            selector: { kind: 'character', label: 'Ash' }, mutationId: 'memo-actor-subject' }).subject;
        multihog.commitVisualReference({ chatId: source.chatId, expectedChatRevision: source.revision, expectedVisualRevision: 0,
            mutationId: 'memo-actor-image', variantId: secondVariant, target: { subjectId: subject.id, subjectChecksum: subject.checksum }, reference: 'https://example.invalid/ash.png' });
        const result = chats.branchChat(request({ throughMessageId: second.message_id }));
        const tracker = multihog.getStoredComponent('campaign', result.chatId, 'tracker');
        const actorId = Object.keys(tracker.value.memoActorBindings)[0];
        expect(actorId).not.toBe(subject.actorId);
        const row = multihog.database.prepare('SELECT id,source_key FROM multihog_visual_subjects WHERE chat_id = ? AND source_kind = \'memo\'').get(result.chatId);
        expect(row.source_key).toBe(actorId); expect(row.id).not.toBe(subject.id);
        expect(readVisualSubject(multihog.database, result.chatId, row.id)).toMatchObject({ actorId, label: 'Ash' });
        expect(multihog.getComponent('campaign', result.chatId, 'visual').value.customPortraits.ash).toBe('https://example.invalid/ash.png');
        const message = chats.getChat(result.chatId).messages.at(-1);
        const variantId = chats.listMessageVariants({ chatId: result.chatId, messageId: message.message_id }).selectedVariantId;
        const effect = JSON.stringify(readVariantEffect(multihog.database, variantId));
        expect(effect).toContain(actorId); expect(effect).not.toContain(subject.actorId);
    });

    test('branches clone immutable visual subjects and remap UUID-keyed references and effects together', async () => {
        const subject = chats.resolveVisualSubject({ chatId: source.chatId, expectedRevision: source.revision, loadToken: source.loadToken,
            selector: { kind: 'npc', entryId: npcId }, mutationId: 'source-visual-subject' }).subject;
        const imageReference = 'https://example.invalid/retained-image.png';
        multihog.commitVisualReference({ chatId: source.chatId, expectedChatRevision: source.revision,
            expectedVisualRevision: 0, mutationId: 'visual-baseline', variantId: firstVariant,
            target: { subjectId: subject.id, subjectChecksum: subject.checksum }, reference: imageReference });
        const before = sourcePicture();
        const contract = request();
        await maintainRecoveryBases(chats);
        chats.testHooks.beforeCommit = () => { throw new Error('visual-branch-fault'); };
        expect(() => chats.branchChat(contract)).toThrow('visual-branch-fault');
        delete chats.testHooks.beforeCommit;
        expect(multihog.database.prepare('SELECT count(*) n FROM multihog_visual_subjects WHERE chat_id = ?').get(contract.targetChatId).n).toBe(0);
        expect(sourcePicture()).toEqual(before);
        const result = chats.branchChat(contract);
        const clonedId = result.visualSubjectIdMap[subject.id];
        expect(clonedId).toMatch(/^[a-f0-9-]{36}$/);
        expect(clonedId).not.toBe(subject.id);
        expect(readVisualSubject(multihog.database, result.chatId, clonedId)).toMatchObject({ id: clonedId, entryId: result.entryIdMap[npcId], content: 'First biography.' });
        expect(() => readVisualSubject(multihog.database, result.chatId, subject.id)).toThrow();
        const references = multihog.getStoredComponent('campaign', result.chatId, 'visual').value.visualReferences;
        expect(references).toEqual({ [clonedId]: imageReference });
        const display = projectVisualReferences(multihog.database, result.chatId, references);
        expect(display.byEntryId[result.entryIdMap[npcId]]).toMatchObject({ subjectId: clonedId, reference: imageReference });
        const message = chats.getChat(result.chatId).messages[0];
        const variant = chats.listMessageVariants({ chatId: result.chatId, messageId: message.message_id }).selectedVariantId;
        expect(JSON.stringify(readVariantEffect(multihog.database, variant))).toContain(clonedId);
        expect(JSON.stringify(readVariantEffect(multihog.database, variant))).not.toContain(subject.id);
        expect(sourcePicture()).toEqual(before);
        expect(chats.branchChat(contract).visualSubjectIdMap).toEqual(result.visualSubjectIdMap);
        close(); open();
        expect(readVisualSubject(multihog.database, result.chatId, clonedId).entryId).toBe(result.entryIdMap[npcId]);
        expect(multihog.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
        close();
        fs.writeFileSync(path.join(directories.root, 'user-state.sqlite3'), 'damaged disposable visual branch');
        recoverUserStateDatabase(directories);
        open();
        expect(readVisualSubject(multihog.database, result.chatId, clonedId).entryId).toBe(result.entryIdMap[npcId]);
        expect(multihog.getStoredComponent('campaign', result.chatId, 'visual').value.visualReferences).toEqual({ [clonedId]: imageReference });
        expect(projectVisualReferences(multihog.database, result.chatId,
            multihog.getStoredComponent('campaign', result.chatId, 'visual').value.visualReferences).bySubjectId[clonedId].reference).toBe(imageReference);
        expect(multihog.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
    });

    test('injected failure leaves no partial branch, lore, component or identity reservation', () => {
        const before = sourcePicture();
        const input = request();
        const high = lore.database.prepare('SELECT value FROM lorebook_metadata WHERE key = \'entry-id-high-water\'').get();
        chats.testHooks.beforeCommit = () => { throw new Error('branch commit failure'); };
        expect(() => chats.branchChat(input)).toThrow('branch commit failure');
        delete chats.testHooks.beforeCommit;
        expect(sourcePicture()).toEqual(before);
        expect(lore.database.prepare('SELECT value FROM lorebook_metadata WHERE key = \'entry-id-high-water\'').get()).toEqual(high);
        expect(lore.listBooks()).toHaveLength(1);
        expect(chats.listChats()).toHaveLength(1);
        const result = chats.branchChat(input);
        expect(chats.branchChat(input).entryIdMap).toEqual(result.entryIdMap);
        expect(chats.listChats()).toHaveLength(2);
    });

    test('conflicting hand edits refuse a historical branch rather than copying future state', () => {
        field('tracker', 'currentMemo', 'Hand edit.', null, 'hand-edit');
        const before = sourcePicture();
        expect(() => chats.branchChat(request())).toThrow(expect.objectContaining({ code: 'VARIANT_EFFECT_CONFLICT' }));
        expect(sourcePicture()).toEqual(before);
        expect(chats.listChats()).toHaveLength(1);
    });

    test('deleted historical entries receive reserved branch IDs and return on a different swipe', () => {
        swipeSource();
        const created = lore.commitEntries({ scopeId: source.chatId, chatId: source.chatId, variantId: secondVariant,
            mutationId: 'swipe-created-npc', operations: [{ op: 'create', book: 'Swipe people', category: 'NPC',
                label: 'Vanishing guide', content: 'Only exists in Beta.' }] }).created[0].id;
        chats.selectMessageVariant({ chatId: source.chatId, messageId: first.message_id, variantId: firstVariant,
            expectedRevision: source.revision, loadToken: source.loadToken, mutationId: 'return-alpha' });
        source = chats.getChat(source.chatId);
        expect(lore.readEntries([created])).toEqual([]);
        const result = chats.branchChat(request());
        const reserved = result.entryIdMap[created];
        expect(reserved).toMatch(/^NPC:\d+$/);
        expect(lore.readEntries([reserved])).toEqual([]);
        const later = lore.commitEntries({ scopeId: source.chatId, mutationId: 'later-npc', operations: [
            { op: 'create', book: 'People', category: 'NPC', label: 'Later arrival', content: 'Later.' },
        ] }).created[0].id;
        expect(Number(later.split(':')[1])).toBeGreaterThan(Number(reserved.split(':')[1]));
        const message = chats.getChat(result.chatId).messages[0];
        const variants = chats.listMessageVariants({ chatId: result.chatId, messageId: message.message_id });
        chats.selectMessageVariant({ chatId: result.chatId, messageId: message.message_id,
            variantId: variants.variants.find(row => row.swipeId === 1).variantId, expectedRevision: 1,
            loadToken: result.loadToken, mutationId: 'restore-branch-guide' });
        expect(lore.readEntries([reserved])[0].entry.content).toBe('Only exists in Beta.');
        expect(lore.readEntries([created])).toEqual([]);
        expect(lore.verifySearchIndex()).toBe(true);
    });

    test('branch book names avoid case-insensitive and sanitized projection collisions', () => {
        const one = chats.branchChat(request({ name: 'Timeline:one', mutationId: 'name-one' }));
        const two = chats.branchChat(request({ name: 'Timelineone', mutationId: 'name-two' }));
        expect(one.bookIdMap.People).toBe('People (Timelineone)');
        expect(two.bookIdMap.People).toBe('People (Timelineone) 2');
        expect(lore.readEntries([one.entryIdMap[npcId]])[0].entry.content).toBe('First biography.');
        expect(lore.readEntries([two.entryIdMap[npcId]])[0].entry.content).toBe('First biography.');
        expect(lore.getBook('People').entries).toBeDefined();
    });

    test('contradictory pre-turn records from an older SQLite build fail closed', () => {
        swipeSource();
        const effect = readVariantEffect(multihog.database, secondVariant);
        effect.components.tracker.fields.currentMemo.before = { present: true, value: 'Alpha state.' };
        multihog.database.exec('BEGIN IMMEDIATE');
        try {
            writeBranchVariantEffect(multihog.database, { chatId: source.chatId, variantId: secondVariant, effect, now: Date.now() });
            multihog.database.exec('COMMIT');
        } catch (error) { multihog.database.exec('ROLLBACK'); throw error; }
        const before = sourcePicture();
        expect(() => chats.branchChat(request())).toThrow(expect.objectContaining({ code: 'BRANCH_BASELINE_UNAVAILABLE' }));
        expect(sourcePicture()).toEqual(before);
    });

    test('an acknowledged branch retry survives later source edits and emits one target lifecycle pair', () => {
        const input = request();
        const result = chats.branchChat(input);
        chats.renameChat({ chatId: source.chatId, name: 'Renamed source', expectedRevision: source.revision,
            loadToken: source.loadToken, mutationId: 'rename-source' });
        expect(chats.branchChat(input).entryIdMap).toEqual(result.entryIdMap);
        const events = multihog.listEvents().filter(event => event.chatId === result.chatId);
        expect(events.filter(event => event.type === 'campaign:changed')).toHaveLength(1);
        expect(events.filter(event => event.type === 'lore:changed')).toHaveLength(1);
        expect(() => chats.branchChat(request({ targetChatId: undefined, mutationId: 'unidentified' })))
            .toThrow(expect.objectContaining({ code: 'TARGET_CHAT_ID_REQUIRED' }));
    });

    test('pruned historical effects and changed boundary text fail closed', () => {
        expect(() => chats.branchChat(request({ branchMessagePayload: { mes: 'Different story.' } })))
            .toThrow(expect.objectContaining({ code: 'BRANCH_VARIANT_CONFLICT' }));
        multihog.database.prepare('UPDATE multihog_variant_effect_sets SET invalidated_at = 1 WHERE variant_id = ?').run(secondVariant);
        expect(() => chats.branchChat(request())).toThrow(expect.objectContaining({ code: 'BRANCH_BASELINE_UNAVAILABLE' }));
        expect(chats.listChats()).toHaveLength(1);
    });

    test('corrupted-primary recovery restores isolated books, remapped effects and source state together', async () => {
        await maintainRecoveryBases(chats);
        const before = sourcePicture();
        const input = request();
        const result = chats.branchChat(input);
        close();
        fs.writeFileSync(path.join(directories.root, 'user-state.sqlite3'), 'corrupt disposable branch database');
        recoverUserStateDatabase(directories); open();
        expect(sourcePicture()).toEqual(before);
        expect(chats.branchChat(input).entryIdMap).toEqual(result.entryIdMap);
        const targetNpc = result.entryIdMap[npcId];
        expect(lore.readEntries([targetNpc])[0].entry.content).toBe('First biography.');
        expect(lore.getScopeState(result.chatId).value.activeRouterKeys).toEqual([targetNpc]);
        expect(multihog.getComponent('campaign', result.chatId, 'tracker').value.currentMemo).toBe('First picture.');
        expect(chats.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    function swipeSource() {
        source = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'Swipe source', mutationId: 'swipe-source',
            messages: [{ is_user: false, mes: 'Alpha', swipe_id: 0, swipes: ['Alpha', 'Beta'] }] });
        first = chats.getChat(source.chatId).messages[0];
        firstVariant = chats.listMessageVariants({ chatId: source.chatId, messageId: first.message_id }).selectedVariantId;
        field('tracker', 'currentMemo', 'Alpha state.', firstVariant, 'alpha-memo');
        const payload = JSON.stringify({ is_user: false, mes: 'Beta', swipe_id: 1, swipes: ['Alpha', 'Beta'] });
        secondVariant = crypto.randomUUID();
        const now = Date.now();
        multihog.database.prepare(`INSERT INTO multihog_message_variants(id, chat_id, message_id, payload_json, checksum, created_at)
            VALUES (?, ?, ?, ?, ?, ?)`).run(secondVariant, source.chatId, first.message_id, payload,
            crypto.createHash('sha256').update(payload).digest('hex'), now);
        multihog.database.prepare('INSERT INTO multihog_variant_slots(message_id, swipe_id, variant_id) VALUES (?, 1, ?)').run(first.message_id, secondVariant);
        multihog.database.prepare('UPDATE multihog_variant_selection SET variant_id = ? WHERE message_id = ?').run(secondVariant, first.message_id);
        inheritVariantEffect(multihog.database, { fromVariantId: firstVariant, toVariantId: secondVariant, chatId: source.chatId, now });
        field('tracker', 'currentMemo', 'Beta state.', secondVariant, 'beta-memo');
        multihog.database.prepare('UPDATE chat_messages SET payload_json = ?, payload_checksum = ?, search_text = ? WHERE message_id = ?')
            .run(payload, crypto.createHash('sha256').update(payload).digest('hex'), 'Beta', first.message_id);
        return { payload };
    }

    test('branching an unselected swipe clones both immutable variants and their independent pictures', () => {
        swipeSource();
        const before = sourcePicture();
        const result = chats.branchChat(request({ throughVariantId: firstVariant }));
        const message = chats.getChat(result.chatId).messages[0];
        expect(message.mes).toBe('Alpha');
        expect(multihog.getComponent('campaign', result.chatId, 'tracker').value.currentMemo).toBe('Alpha state.');
        const variants = chats.listMessageVariants({ chatId: result.chatId, messageId: message.message_id });
        expect(variants.variants).toHaveLength(2);
        expect(variants.variants.map(row => row.variantId)).not.toContain(firstVariant);
        expect(variants.variants.map(row => row.variantId)).not.toContain(secondVariant);
        chats.selectMessageVariant({ chatId: result.chatId, messageId: message.message_id,
            variantId: variants.variants.find(row => row.swipeId === 1).variantId, expectedRevision: 1,
            loadToken: result.loadToken, mutationId: 'select-branch-beta' });
        expect(multihog.getComponent('campaign', result.chatId, 'tracker').value.currentMemo).toBe('Beta state.');
        expect(sourcePicture()).toEqual(before);
    });

    test('a pruned requested swipe branches from the original pre-turn baseline without queueing a rebuild', () => {
        swipeSource();
        multihog.database.prepare('UPDATE multihog_variant_effect_sets SET invalidated_at = 1 WHERE variant_id = ?').run(firstVariant);
        const before = sourcePicture();
        const result = chats.branchChat(request({ throughVariantId: firstVariant }));
        expect(result.rebuild).toBeNull();
        expect(multihog.getComponent('campaign', result.chatId, 'tracker').value.currentMemo).toBeUndefined();
        expect(chats.getChat(result.chatId).messages[0].mes).toBe('Alpha');
        expect(sourcePicture()).toEqual(before);
        expect(multihog.getJobsStatus({ chatId: result.chatId }).generationReady).toBe(true);
        expect(multihog.database.prepare(`SELECT count(*) AS count FROM multihog_generation_runs
            WHERE chat_id = ? AND json_extract(prompt_snapshot_json, '$.mode') = 'rebuild'`)
            .get(result.chatId).count).toBe(0);
    });

    test('prototype-named message contents and nested keys survive branching verbatim', () => {
        const names = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'ordinary'];
        const protoChat = chats.createChat({
            kind: 'character', ownerKey: 'sera', name: 'Proto source', mutationId: 'proto-source',
            messages: names.map(name => ({
                is_user: false,
                mes: name,
                extra: { [name]: name, nested: { [name]: `val:${name}` } },
            })),
        });
        const branch = chats.branchChat({
            sourceChatId: protoChat.chatId,
            targetChatId: crypto.randomUUID(),
            name: 'Proto branch',
            expectedRevision: protoChat.revision,
            loadToken: protoChat.loadToken,
            mutationId: 'proto-branch',
        });
        const copied = chats.getChat(branch.chatId).messages;
        expect(copied.map(row => row.mes)).toEqual(names);
        names.forEach((name, idx) => {
            expect(Object.hasOwn(copied[idx].extra, name)).toBe(true);
            expect(copied[idx].extra[name]).toBe(name);
            expect(copied[idx].extra.nested[name]).toBe(`val:${name}`);
        });
        expect(chats.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    test('book names do not rewrite unrelated campaign settings, custom tags, or extra keys', () => {
        lore.commitEntries({
            scopeId: source.chatId, chatId: source.chatId, variantId: firstVariant, mutationId: 'collision-books',
            operations: [
                { op: 'create', book: 'downtime', category: 'NOTE', label: 'Downtime', content: 'Book matching pacing.' },
                { op: 'create', book: 'CUSTOM', category: 'NOTE', label: 'Custom', content: 'Book matching tag.' },
            ],
        });
        field('campaign-config', 'narrativePacing', 'downtime', null, 'set-pacing');
        field('campaign-config', 'setup', { version: 4, customFieldStates: { CUSTOM: true }, syspromptSnippetStates: {}, gameSystemStates: {} }, null, 'set-setup');
        field('campaign-config', 'blockOrder', ['CHARACTER', 'CUSTOM'], null, 'set-block-order');
        const branch = chats.branchChat(request({ throughMessageId: first.message_id, name: 'Collision branch', mutationId: 'collision-branch' }));
        const config = multihog.getComponent('campaign', branch.chatId, 'campaign-config').value;
        expect(config.narrativePacing).toBe('downtime');
        expect(config.setup.customFieldStates).toEqual({ CUSTOM: true });
        expect(config.blockOrder).toEqual(['CHARACTER', 'CUSTOM']);
        expect(branch.bookIdMap.downtime).toBe('downtime (Collision branch)');
        expect(branch.bookIdMap.CUSTOM).toBe('CUSTOM (Collision branch)');
    });

    test('lowercase and mixed-case compact entry IDs are remapped on branch', () => {
        const mixedChat = chats.createChat({
            kind: 'character', ownerKey: 'sera', name: 'Mixed case source', mutationId: 'mixed-source',
            messages: [{ is_user: false, mes: 'Placeholder' }],
        });
        const firstMixed = chats.getChat(mixedChat.chatId).messages[0];
        const firstMixedVariant = chats.listMessageVariants({ chatId: mixedChat.chatId, messageId: firstMixed.message_id }).selectedVariantId;
        const localNpc = lore.commitEntries({
            scopeId: mixedChat.chatId, chatId: mixedChat.chatId, variantId: firstMixedVariant, mutationId: 'mixed-lore',
            operations: [{ op: 'create', book: 'MixedPeople', category: 'NPC', label: 'Mira', content: 'Guide.' }],
        }).created[0].id;
        chats.commitChat({
            chatId: mixedChat.chatId, expectedRevision: mixedChat.revision, loadToken: mixedChat.loadToken,
            mutationId: 'mixed-edit',
            operations: [{ type: 'message.replace', messageId: firstMixed.message_id,
                payload: { is_user: false, mes: `Literal ${localNpc} ${localNpc.toLowerCase()} Npc:${localNpc.split(':')[1]}` } }],
        });
        const latest = chats.getChat(mixedChat.chatId);
        const branch = chats.branchChat({
            sourceChatId: mixedChat.chatId,
            targetChatId: crypto.randomUUID(),
            name: 'Mixed branch',
            expectedRevision: latest.revision,
            loadToken: latest.loadToken,
            mutationId: 'mixed-branch',
        });
        const mapped = branch.entryIdMap[localNpc];
        expect(chats.getChat(branch.chatId).messages[0].mes).toBe(`Literal ${mapped} ${mapped} ${mapped}`);
    });

    test('historical branches do not copy visual subjects created after the boundary', () => {
        const futureSubject = chats.resolveVisualSubject({
            chatId: source.chatId, expectedRevision: source.revision, loadToken: source.loadToken,
            selector: { kind: 'npc', entryId: futureId }, mutationId: 'future-visual-subject',
        }).subject;
        const earlyBranch = chats.branchChat(request({ throughMessageId: first.message_id, name: 'Early timeline', mutationId: 'early-no-future-subject' }));
        expect(earlyBranch.visualSubjectIdMap).toEqual({});
        expect(multihog.database.prepare('SELECT count(*) n FROM multihog_visual_subjects WHERE chat_id = ?').get(earlyBranch.chatId).n).toBe(0);
        const lateBranch = chats.branchChat(request({ throughMessageId: second.message_id, name: 'Late timeline', mutationId: 'late-has-future-subject' }));
        const clonedId = lateBranch.visualSubjectIdMap[futureSubject.id];
        expect(readVisualSubject(multihog.database, lateBranch.chatId, clonedId).entryId).toBe(lateBranch.entryIdMap[futureId]);
    });

    test('default-latest branch records the actual boundary message ID', () => {
        const branch = chats.branchChat(request({ throughMessageId: undefined, mutationId: 'default-latest' }));
        const row = chats.database.prepare('SELECT branch_message_id FROM chats WHERE id = ?').get(branch.chatId);
        expect(row.branch_message_id).toBe(second.message_id);
    });

    test('acknowledged branch retry succeeds while source is soft-deleted', () => {
        const input = request({ mutationId: 'retry-deleted-source' });
        const created = chats.branchChat(input);
        chats.deleteChat({ chatId: source.chatId, expectedRevision: source.revision, loadToken: source.loadToken, mutationId: 'delete-source' });
        expect(chats.branchChat(input).chatId).toBe(created.chatId);
    });

    test('purging a deleted source with a live branch throws CHAT_HAS_BRANCHES', () => {
        const branch = chats.branchChat(request({ mutationId: 'live-child' }));
        chats.deleteChat({ chatId: source.chatId, expectedRevision: source.revision, loadToken: source.loadToken, mutationId: 'delete-parent' });
        expect(() => chats.purgeChat({ chatId: source.chatId, mutationId: 'purge-parent', confirm: `PURGE-${source.chatId}` }))
            .toThrow(expect.objectContaining({ code: 'CHAT_HAS_BRANCHES', status: 409 }));
        expect(chats.getChat(branch.chatId).chatId).toBe(branch.chatId);
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    test('rewind redo preserves unselected swipe effects for subsequent branching', () => {
        const rc = chats.createChat({
            kind: 'character', ownerKey: 'sera', name: 'Redo swipe source', mutationId: 'redo-swipe-source',
            messages: [{ is_user: false, mes: 'Alpha', swipe_id: 0, swipes: ['Alpha', 'Beta'] }],
        });
        const msg = chats.getChat(rc.chatId).messages[0];
        const alphaId = chats.listMessageVariants({ chatId: rc.chatId, messageId: msg.message_id }).selectedVariantId;
        multihog.commitComponent({
            scope: 'campaign', scopeId: rc.chatId, component: 'tracker', variantId: alphaId, mutationId: 'alpha-memo-redo',
            expectedRevision: multihog.getComponent('campaign', rc.chatId, 'tracker').revision,
            operations: [{ type: 'set', path: 'currentMemo', value: 'memo-A' }],
        });
        const betaId = crypto.randomUUID();
        const betaPayload = JSON.stringify({ is_user: false, mes: 'Beta', swipe_id: 1, swipes: ['Alpha', 'Beta'] });
        const now = Date.now();
        multihog.database.prepare(`INSERT INTO multihog_message_variants(id, chat_id, message_id, payload_json, checksum, created_at)
            VALUES (?, ?, ?, ?, ?, ?)`).run(betaId, rc.chatId, msg.message_id, betaPayload,
            crypto.createHash('sha256').update(betaPayload).digest('hex'), now);
        multihog.database.prepare('INSERT INTO multihog_variant_slots(message_id, swipe_id, variant_id) VALUES (?, 1, ?)').run(msg.message_id, betaId);
        multihog.database.prepare('UPDATE multihog_variant_selection SET variant_id = ? WHERE message_id = ?').run(betaId, msg.message_id);
        inheritVariantEffect(multihog.database, { fromVariantId: alphaId, toVariantId: betaId, chatId: rc.chatId, now });
        multihog.commitComponent({
            scope: 'campaign', scopeId: rc.chatId, component: 'tracker', variantId: betaId, mutationId: 'beta-memo-redo',
            expectedRevision: multihog.getComponent('campaign', rc.chatId, 'tracker').revision,
            operations: [{ type: 'set', path: 'currentMemo', value: 'memo-B' }],
        });
        multihog.database.prepare('UPDATE chat_messages SET payload_json = ?, payload_checksum = ?, search_text = ? WHERE message_id = ?')
            .run(betaPayload, crypto.createHash('sha256').update(betaPayload).digest('hex'), 'Beta', msg.message_id);

        const rewound = chats.commitChat({
            chatId: rc.chatId, expectedRevision: rc.revision, loadToken: rc.loadToken, mutationId: 'rewind-swipes',
            operations: [{ type: 'snapshot.replace', messages: [], allowClear: true }],
        });
        const redone = chats.redoLastRewind({ chatId: rc.chatId, expectedRevision: rewound.revision, loadToken: rewound.loadToken, mutationId: 'redo-swipes' });
        const restoredAlpha = chats.branchChat({
            sourceChatId: rc.chatId, throughMessageId: msg.message_id, throughVariantId: alphaId,
            targetChatId: crypto.randomUUID(), name: 'Branch A after redo', expectedRevision: redone.revision,
            loadToken: redone.loadToken, mutationId: 'branch-alpha-after-redo',
        });
        expect(multihog.getComponent('campaign', restoredAlpha.chatId, 'tracker').value.currentMemo).toBe('memo-A');
    });
});
