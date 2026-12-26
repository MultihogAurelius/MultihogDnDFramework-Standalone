import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, test, expect } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { maintainRecoveryBases } from '../src/app-state/backup.js';
import { recoverUserStateDatabase } from '../src/user-state/recovery.js';
import { guidance } from '../public/scripts/multihog/progression-guidance.js';

let root, directories, app, lore, chats, state;
function open() {
    app = new AppStateRepository(root);
    lore = new LorebookRepository(root);
    chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
    state = new MultihogRepository(root);
}
function close() { state.close(); chats.close(); lore.close(); app.close(); }
function setDefault(value) {
    return state.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
        expectedRevision: state.getComponent('global', 'current', 'global-config').revision,
        mutationId: crypto.randomUUID(), operations: [{ type: 'set', path: 'npcRelationshipMaxDefault', value }] });
}
function setNarratorDefaults(value) {
    return state.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
        expectedRevision: state.getComponent('global', 'current', 'global-config').revision,
        mutationId: crypto.randomUUID(), operations: [{ type: 'set', path: 'narratorDefaults', value }] });
}
function request(overrides = {}) {
    return { chatId: crypto.randomUUID(), kind: 'character', ownerKey: 'fixture', name: crypto.randomUUID(),
        mutationId: crypto.randomUUID(), messages: [{ is_user: false, mes: 'A first scene.' }], ...overrides };
}
function scale(chatId) { return state.inspectNpcCardPreferences({ chatId }).preferences.npcRelationshipMax; }
function setCampaignFields(chatId, component, fields) {
    state.commitComponent({ scope: 'campaign', scopeId: chatId, component,
        expectedRevision: state.getStoredComponent('campaign', chatId, component).revision,
        mutationId: crypto.randomUUID(), operations: Object.entries(fields).map(([path, value]) => ({ type: 'set', path, value })) });
}
function preferenceSource({ chatId, revision, loadToken }) { return { chatId, expectedRevision: revision, loadToken }; }
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-campaign-defaults-'));
    directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    open();
});
afterEach(() => { close(); fs.rmSync(root, { recursive: true, force: true }); });

test.each(['character', 'group'])('%s creation captures its configured scale with committed component revisions', kind => {
    setDefault(300);
    const global = state.getComponent('global', 'current', 'global-config');
    const input = request({ kind }), result = chats.createChat(input);
    expect(result.componentRevisions).toEqual({ 'tracker-config': 1, tracker: 1, 'campaign-config': 1 });
    expect(state.getComponent('campaign', result.chatId, 'tracker')).toMatchObject({ revision: 1, value: { npcRelationshipMax: 300 } });
    expect(state.getComponent('global', 'current', 'global-config')).toEqual(global);
    const events = state.database.prepare('SELECT event_type, component_revisions_json FROM multihog_lifecycle_events WHERE mutation_id = ? ORDER BY sequence').all(input.mutationId);
    expect(events.map(row => row.event_type)).toEqual(['campaign:changed', 'chat:committed']);
    for (const event of events) expect(JSON.parse(event.component_revisions_json)).toEqual({ 'tracker-config': 1, tracker: 1, 'campaign-config': 1 });
});

test('factory scales remain sparse and existing campaigns never inherit later default changes', () => {
    const implicit = chats.createChat(request());
    setDefault(300);
    const first = chats.createChat(request());
    setDefault(400);
    const second = chats.createChat(request());
    expect([scale(implicit.chatId), scale(first.chatId), scale(second.chatId)]).toEqual([150, 300, 400]);
    expect(state.getComponent('campaign', implicit.chatId, 'tracker').revision).toBe(0);
    setDefault(150);
    const factory = chats.createChat(request());
    expect(factory.componentRevisions).toEqual({ 'tracker-config': 1, 'campaign-config': 1 });
    expect(state.getComponent('campaign', factory.chatId, 'tracker').revision).toBe(0);
});

test.each(['character', 'group'])('%s New Chat inherits saved preferences into a fresh campaign', kind => {
    const source = chats.createChat(request({ kind }));
    const lorebookScopeId = crypto.randomUUID();
    setCampaignFields(source.chatId, 'campaign-config', { narrativePacing: 'high_agency', rngEnabled: false,
        routerDirectPrompt: 'Use the campaign rules.', lorebookScopeId, routerCampaignPrefix: 'Previous campaign' });
    setCampaignFields(source.chatId, 'tracker', { npcRelationshipMax: 300, currentMemo: 'The previous adventure.' });
    setCampaignFields(source.chatId, 'scheduler', { use24hTime: true, initialTime: '15:20', worldProgressionLastFiredAtMinutes: 400 });
    setCampaignFields(source.chatId, 'map', { dungeonMapRevealAll: true, mapEvolutionSelectedSiteIds: ['LOC:1'] });
    setDefault(400);
    setNarratorDefaults({ narrativePacing: 'downtime' });

    const input = request({ kind, messages: [], preferenceSource: preferenceSource(source) });
    const target = chats.createChat(input);
    const read = (id, component) => state.getStoredComponent('campaign', id, component).value;
    expect(target.chatId).not.toBe(source.chatId);
    expect(chats.getChat(target.chatId).messages).toEqual([]);
    expect(target.componentRevisions).toEqual({ 'tracker-config': 1, 'campaign-config': 1, tracker: 1, scheduler: 1, map: 1 });
    expect(read(target.chatId, 'campaign-config')).toEqual({ narrativePacing: 'high_agency', rngEnabled: false,
        routerDirectPrompt: 'Use the campaign rules.' });
    expect(read(target.chatId, 'tracker')).toEqual({ npcRelationshipMax: 300 });
    expect(read(target.chatId, 'scheduler')).toEqual({ use24hTime: true, initialTime: '15:20' });
    expect(read(target.chatId, 'map')).toEqual({ dungeonMapRevealAll: true });
    expect(read(source.chatId, 'campaign-config').lorebookScopeId).toBe(lorebookScopeId);

    setCampaignFields(source.chatId, 'campaign-config', { narrativePacing: 'normal' });
    expect(chats.createChat(input)).toEqual(target);
    expect(read(target.chatId, 'campaign-config').narrativePacing).toBe('high_agency');
    const blank = chats.createChat(request({ kind }));
    expect(scale(blank.chatId)).toBe(400);
    expect(read(blank.chatId, 'campaign-config').narrativePacing).toBe('downtime');
});

test('a source with sparse preferences keeps its factory settings when the global defaults change', () => {
    const source = chats.createChat(request());
    setCampaignFields(source.chatId, 'tracker-config', { trackerPatchEnabled: false });
    setDefault(400);
    setNarratorDefaults({ narrativePacing: 'downtime' });
    const target = chats.createChat(request({ preferenceSource: preferenceSource(source) }));
    expect(target.componentRevisions).toEqual({ 'tracker-config': 1 });
    const patchEnabled = id => state.getComponent('campaign', id, 'tracker-config').value.trackerPatchEnabled;
    expect([patchEnabled(source.chatId), patchEnabled(target.chatId)]).toEqual([false, true]);
    expect(scale(target.chatId)).toBe(150);
    expect(state.getStoredComponent('campaign', target.chatId, 'campaign-config').value).toEqual({});
});

test('creation rejects an unrelated or stale preference source without creating a chat', () => {
    const source = chats.createChat(request());
    expect(() => chats.createChat(request({ ownerKey: 'other', preferenceSource: preferenceSource(source) })))
        .toThrow(expect.objectContaining({ code: 'CHAT_PREFERENCE_SOURCE_MISMATCH', status: 409 }));
    chats.renameChat({ chatId: source.chatId, name: 'Renamed', expectedRevision: source.revision,
        loadToken: source.loadToken, mutationId: crypto.randomUUID() });
    expect(() => chats.createChat(request({ preferenceSource: preferenceSource(source) })))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT', status: 409 }));
    expect(chats.database.prepare('SELECT count(*) AS n FROM chats').get().n).toBe(1);
    expect(chats.database.prepare('SELECT count(*) AS n FROM chat_owners').get().n).toBe(1);
});

test('new character and group chats capture narrator defaults while existing chats and branches keep their own choices', () => {
    const original = chats.createChat(request());
    setDefault(300);
    setNarratorDefaults({ narrativePacing: 'shorter_outputs', rngEnabled: false, npcRelationshipBars: true,
        syspromptModules: { quests: false, party_bench: false } });
    const first = chats.createChat(request());
    expect(first.componentRevisions).toEqual({ 'tracker-config': 1, tracker: 1, 'campaign-config': 1 });
    setNarratorDefaults({ narrativePacing: 'downtime' });
    close(); open();
    const next = chats.createChat(request({ kind: 'group' }));
    const branch = chats.branchChat({ sourceChatId: first.chatId, throughMessageId: first.createdMessageIds[0],
        targetChatId: crypto.randomUUID(), name: 'Narrator branch', expectedRevision: first.revision,
        loadToken: first.loadToken, mutationId: crypto.randomUUID() });
    const campaign = chatId => state.getStoredComponent('campaign', chatId, 'campaign-config');
    expect(campaign(original.chatId).revision).toBe(0);
    expect(campaign(next.chatId).value).toEqual({ narrativePacing: 'downtime', syspromptModules: { world_maps: true } });
    for (const id of [first.chatId, branch.chatId]) expect(campaign(id).value).toMatchObject({
        narrativePacing: 'shorter_outputs', rngEnabled: false, npcRelationshipBars: true,
        modules: { party: true, 'benched party': false },
        syspromptModules: { quests: false, party_bench: false, CYOA_mode: true },
    });
});

test.each([150, 300])('branches inherit source scale %s instead of the current new-chat default', initial => {
    setDefault(initial);
    const source = chats.createChat(request());
    setCampaignFields(source.chatId, 'tracker-config', { trackerPatchEnabled: false });
    setDefault(400);
    const messageId = chats.getChat(source.chatId).messages[0].message_id;
    const branch = chats.branchChat({ sourceChatId: source.chatId, throughMessageId: messageId,
        targetChatId: crypto.randomUUID(), name: 'Branch', expectedRevision: source.revision,
        loadToken: source.loadToken, mutationId: crypto.randomUUID() });
    expect(scale(source.chatId)).toBe(initial);
    expect(scale(branch.chatId)).toBe(initial);
    expect(state.getComponent('campaign', branch.chatId, 'tracker-config').value.trackerPatchEnabled).toBe(false);
    expect(scale(chats.createChat(request()).chatId)).toBe(400);
});

test.each(['beforeRedo', 'afterRedo', 'beforeCommit'])('%s failure leaves no partial chat, owner, message or tracker', hook => {
    setDefault(300);
    const input = request();
    chats.testHooks = { [hook]() { throw new Error('creation fault'); } };
    expect(() => chats.createChat(input)).toThrow('creation fault');
    for (const table of ['chats', 'chat_owners', 'chat_messages']) {
        expect(chats.database.prepare(`SELECT count(*) AS n FROM ${table}`).get().n).toBe(0);
    }
    expect(state.database.prepare("SELECT count(*) AS n FROM multihog_components WHERE scope_type = 'campaign' AND scope_id = ?").get(input.chatId).n).toBe(0);
    chats.testHooks = {};
    expect(scale(chats.createChat(input).chatId)).toBe(300);
});

test('lost acknowledgement and restart retry a server-allocated chat ID without recapturing defaults', () => {
    setDefault(300);
    const input = request({ chatId: undefined });
    chats.testHooks = { afterCommit() { throw new Error('lost creation acknowledgement'); } };
    expect(() => chats.createChat(input)).toThrow('lost creation acknowledgement');
    chats.testHooks = {};
    const id = chats.database.prepare('SELECT id FROM chats').get().id;
    setDefault(400);
    const retried = chats.createChat(input);
    expect(retried.chatId).toBe(id); expect(scale(id)).toBe(300);
    close(); open();
    expect(chats.createChat(input)).toEqual(retried);
    expect(chats.database.prepare('SELECT count(*) AS n FROM chats').get().n).toBe(1);
    expect(fs.readdirSync(directories.chats, { recursive: true }).filter(name => name.endsWith('.jsonl'))).toHaveLength(1);
});

test('verified-base corruption recovery replays acknowledged creation and its captured scale once', async () => {
    setDefault(300);
    await maintainRecoveryBases(chats);
    const input = request({ chatId: undefined }), saved = chats.createChat(input);
    setDefault(400);
    close();
    fs.writeFileSync(path.join(root, 'user-state.sqlite3'), 'corrupt disposable creation database');
    recoverUserStateDatabase(directories); open();
    expect(chats.createChat(input)).toEqual(saved);
    expect(scale(saved.chatId)).toBe(300);
    expect(state.getComponent('global', 'current', 'global-config').value.npcRelationshipMaxDefault).toBe(400);
    expect(chats.database.prepare('SELECT count(*) AS n FROM chats').get().n).toBe(1);
    expect(state.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
    expect(state.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

test.each(['checksum', 'value'])('invalid global %s aborts creation without partial rows', failure => {
    setDefault(300);
    const payload = JSON.stringify({ npcRelationshipMaxDefault: 1 });
    const hash = failure === 'checksum' ? 'wrong' : crypto.createHash('sha256').update(payload).digest('hex');
    state.database.prepare("UPDATE multihog_components SET payload = ?, checksum = ? WHERE scope_type = 'global' AND component_name = 'global-config'").run(payload, hash);
    expect(() => chats.createChat(request())).toThrow(expect.objectContaining({ code: failure === 'checksum' ? 'STATE_CHECKSUM_MISMATCH' : 'INVALID_RELATIONSHIP_DEFAULT' }));
    expect(chats.database.prepare('SELECT count(*) AS n FROM chats').get().n).toBe(0);
    expect(chats.database.prepare('SELECT count(*) AS n FROM chat_owners').get().n).toBe(0);
    expect(chats.database.prepare("SELECT count(*) AS n FROM multihog_components WHERE scope_type = 'campaign'").get().n).toBe(0);
});

test('new campaigns without a source chat start from the chosen default cartridge without altering existing campaigns', () => {
    const existing = chats.createChat(request());
    setNarratorDefaults({ narrativePacing: 'downtime', syspromptModules: { quests: false } });
    setDefault(250);

    const snippetId = '11111111-1111-4111-8111-111111111111';
    const fieldId = '22222222-2222-4222-8222-222222222222';
    const imported = state.commitCartridge({
        expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
        mutationId: 'import-default-cartridge',
        operation: {
            type: 'import',
            cartridge: {
                format: 'multihog-game-cartridge',
                version: 1,
                name: 'Grimdark',
                description: 'Custom rules',
                icon: 'G',
                payload: {
                    customCreationEnabled: true,
                    creationUserPrompt: 'Create grimdark {{name}}',
                    systemPromptTemplate: 'Grimdark extractor',
                    narrativePacing: 'high_agency',
                    use24hTime: true,
                    useDdMmYyFormat: true,
                    customSyspromptLibrary: [{ id: snippetId, scope: 'chat', enabled: true, name: 'Grim Rule', content: '<grim/>' }],
                    customFields: [{ id: fieldId, tag: 'DREAD', scope: 'chat', enabled: true, label: 'Dread', prompt: 'Track dread' }],
                },
            },
        },
    });
    const newSnippetId = imported.cartridge.payload.customSyspromptLibrary[0].id;
    const newFieldId = imported.cartridge.payload.customFields[0].id;
    state.commitCartridge({
        expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
        mutationId: 'set-default-cartridge',
        operation: { type: 'setDefault', cartridgeId: imported.cartridgeId },
    });

    const created = chats.createChat(request({ messages: [] }));
    expect(created.componentRevisions).toEqual({ 'tracker-config': 1, tracker: 1, 'campaign-config': 1, scheduler: 1 });
    expect(scale(created.chatId)).toBe(250);
    expect(state.getStoredComponent('campaign', created.chatId, 'campaign-config').value).toMatchObject({
        customCreationEnabled: true,
        creationUserPrompt: 'Create grimdark {{name}}',
        systemPromptTemplate: 'Grimdark extractor',
        narrativePacing: 'high_agency',
        setup: {
            version: 4,
            syspromptSnippetStates: { [newSnippetId]: true },
            customFieldStates: { DREAD: true },
        },
    });
    expect(state.getStoredComponent('campaign', created.chatId, 'scheduler').value).toEqual({
        use24hTime: true,
        useDdMmYyFormat: true,
    });
    expect(state.getComponent('global', 'current', 'global-config').value.syspromptSnippetDatabase)
        .toEqual([expect.objectContaining({ id: newSnippetId, scope: 'chat', content: '<grim/>' })]);
    expect(state.getComponent('global', 'current', 'global-config').value.trackerModuleDatabase)
        .toEqual([expect.objectContaining({ id: newFieldId, tag: 'DREAD', scope: 'chat' })]);
    // Existing campaign stays untouched.
    expect(state.getStoredComponent('campaign', existing.chatId, 'campaign-config').revision).toBe(0);
    expect(state.getStoredComponent('campaign', existing.chatId, 'scheduler').revision).toBe(0);

    // A second new campaign reuses the registered catalog entries without bumping global-config.
    const globalBeforeSecond = state.getComponent('global', 'current', 'global-config').revision;
    const second = chats.createChat(request({ messages: [] }));
    expect(state.getComponent('global', 'current', 'global-config').revision).toBe(globalBeforeSecond);
    expect(state.getStoredComponent('campaign', second.chatId, 'campaign-config').value.customCreationEnabled).toBe(true);

    // A new chat opened from an existing campaign still inherits from that source chat.
    const inherited = chats.createChat(request({ messages: [], preferenceSource: preferenceSource(existing) }));
    expect(state.getStoredComponent('campaign', inherited.chatId, 'campaign-config').revision).toBe(0);

    // A fault during chat creation rolls back any global catalog update atomically.
    const globalBeforeFault = state.getComponent('global', 'current', 'global-config');
    const secondImport = state.commitCartridge({
        expectedGlobalRevision: globalBeforeFault.revision,
        mutationId: 'import-second-cartridge',
        operation: {
            type: 'import',
            cartridge: {
                format: 'multihog-game-cartridge',
                version: 1,
                name: 'Sci-Fi',
                description: '',
                icon: 'S',
                payload: {
                    customFields: [{ id: '33333333-3333-4333-8333-333333333333', tag: 'FUEL', scope: 'chat', enabled: true, label: 'Fuel', prompt: 'Track fuel' }],
                },
            },
        },
    });
    state.commitCartridge({
        expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
        mutationId: 'set-second-default',
        operation: { type: 'setDefault', cartridgeId: secondImport.cartridgeId },
    });
    const beforeFault = state.getComponent('global', 'current', 'global-config');
    const faultInput = request({ messages: [] });
    chats.testHooks = { beforeCommit() { throw new Error('catalog fault'); } };
    expect(() => chats.createChat(faultInput)).toThrow('catalog fault');
    chats.testHooks = {};
    expect(state.getComponent('global', 'current', 'global-config')).toEqual(beforeFault);
    expect(chats.database.prepare('SELECT id FROM chats WHERE id = ?').get(faultInput.chatId)).toBeUndefined();
});

test('missing default cartridge fails chat creation closed without partial rows', () => {
    const payload = JSON.stringify({ newCampaignCartridgeId: '99999999-9999-4999-8999-999999999999', gameCartridges: [] });
    const hash = crypto.createHash('sha256').update(payload).digest('hex');
    state.database.prepare("INSERT OR REPLACE INTO multihog_components(scope_type, scope_id, component_name, revision, payload, checksum, mutation_id, updated_at) VALUES ('global', 'current', 'global-config', 1, ?, ?, 'seed', 0)").run(payload, hash);
    expect(() => chats.createChat(request())).toThrow(expect.objectContaining({ code: 'CARTRIDGE_NOT_FOUND', status: 503 }));
    expect(chats.database.prepare('SELECT count(*) AS n FROM chats').get().n).toBe(0);
    expect(chats.database.prepare("SELECT count(*) AS n FROM multihog_components WHERE scope_type = 'campaign'").get().n).toBe(0);
});

test('default cartridge installs progression documents atomically for Quick Start, creator, and companions on new campaigns', () => {
    const existingCampaign = chats.createChat(request());
    const docId = '55555555-5555-4555-8555-555555555555';
    const imported = state.commitCartridge({
        expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
        mutationId: 'import-prog-default-cartridge',
        operation: {
            type: 'import',
            cartridge: {
                format: 'multihog-game-cartridge',
                version: 1,
                name: 'Custom Ruleset',
                description: 'Carries progression doc',
                icon: 'C',
                payload: {
                    progressionLibrary: [
                        { id: docId, title: 'Custom Creation Rules', content: 'Use 3d6 in order and custom classes.' },
                    ],
                    progressionSettings: {
                        distribution: 'shared',
                        hpMode: 'maximum',
                        shared: [docId],
                        actors: { player: { docs: [docId], preparationDocs: [docId] } },
                    },
                },
            },
        },
    });
    const installedDocId = imported.cartridge.payload.progressionLibrary[0].id;
    state.commitCartridge({
        expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
        mutationId: 'set-prog-default-cartridge',
        operation: { type: 'setDefault', cartridgeId: imported.cartridgeId },
    });

    const first = chats.createChat(request({ messages: [] }));
    const globalAfterFirst = state.getComponent('global', 'current', 'global-config');
    const campaignFirst = state.getStoredComponent('campaign', first.chatId, 'campaign-config').value;
    expect(globalAfterFirst.value.progressionLibrary).toEqual([
        expect.objectContaining({ id: installedDocId, title: 'Custom Creation Rules', content: 'Use 3d6 in order and custom classes.' }),
    ]);
    expect(campaignFirst.progressionSettings).toEqual({
        distribution: 'shared',
        hpMode: 'maximum',
        shared: [installedDocId],
        actors: { player: { docs: [installedDocId], preparationDocs: [installedDocId] } },
    });

    // Quick Start / Character Creator ('player') and Companions / party recruitment (null) both see the doc immediately.
    expect(guidance(globalAfterFirst.value.progressionLibrary, campaignFirst.progressionSettings, 'player', campaignFirst))
        .toEqual([expect.objectContaining({ id: installedDocId, title: 'Custom Creation Rules' })]);
    expect(guidance(globalAfterFirst.value.progressionLibrary, campaignFirst.progressionSettings, null, campaignFirst))
        .toEqual([expect.objectContaining({ id: installedDocId, title: 'Custom Creation Rules' })]);

    // Existing campaign remains untouched.
    expect(state.getStoredComponent('campaign', existingCampaign.chatId, 'campaign-config').revision).toBe(0);

    // Second new campaign reuses the installed doc without bumping global-config revision.
    const second = chats.createChat(request({ messages: [] }));
    expect(state.getComponent('global', 'current', 'global-config').revision).toBe(globalAfterFirst.revision);
    expect(state.getStoredComponent('campaign', second.chatId, 'campaign-config').value.progressionSettings).toEqual(campaignFirst.progressionSettings);
});
