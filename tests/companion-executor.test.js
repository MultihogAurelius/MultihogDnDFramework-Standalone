import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { executeUtilityGeneration } from '../src/multihog/utility-generation-executor.js';
import { maintainRecoveryBases } from '../src/app-state/backup.js';
import { recoverUserStateDatabase } from '../src/user-state/recovery.js';
import { companionRunStatus } from '../src/multihog/companion-run.js';

describe('durable server Companion loop', () => {
    let directories, app, chats, lore, state, chat, profile, npc;
    function open() {
        app = new AppStateRepository(directories.root); lore = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false }); state = new MultihogRepository(directories.root);
    }
    function close() { state?.close(); chats?.close(); lore?.close(); app?.close(); }
    function field(component, key, value) {
        const scope = component === 'global-config' ? 'global' : 'campaign', scopeId = scope === 'global' ? 'current' : chat.chatId;
        state.commitComponent({ scope, scopeId, component, expectedRevision: state.getComponent(scope, scopeId, component).revision,
            mutationId: crypto.randomUUID(), operations: [{ type: 'set', path: key, value }] });
    }
    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-executor-'));
        directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'), groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
        Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true })); open();
        chat = chats.createChat({ kind: 'character', ownerKey: 'narrator', name: 'Companion campaign', mutationId: 'chat',
            messages: [{ is_user: true, mes: 'We enter the abbey.' }, { is_user: false, mes: 'The hall is quiet. <choices><button>Wait &amp; listen.</button><button>Open the door.</button></choices> (Location: Abbey :: Landing)' }] });
        profile = state.saveGenerationProfile({ name: 'Companion test', provider: 'openrouter', config: { model: 'test/original' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'profile' });
        field('tracker', 'currentMemo', '[TIME]\nDay 1, 06:00\n[/TIME]');
        field('global-config', 'adventureCompanionPreferences', { injectMap: false, lookback: 2 });
        field('campaign-config', 'syspromptModules', { CYOA_mode: true });
        npc = lore.commitEntries({ scopeId: chat.chatId, mutationId: 'lore', operations: [
            { op: 'create', book: 'NPCs', category: 'NPC', label: 'Sera', content: 'A captain.', keys: ['Sera'] },
        ] }).created[0].id;
    });
    afterEach(() => { close(); fs.rmSync(directories.root, { recursive: true, force: true }); });
    function queue(text = 'Update the time, please.', options = {}) {
        const profiles = Object.fromEntries(['narrator', 'state-tracker', 'lorebook-agent', 'map-updater'].map(kind => [kind, { id: profile.id, revision: profile.revision }]));
        return state.queueUtilityRun({ callerId: 'companion-turn', purpose: 'Adventure Companion', scope: 'campaign', chatId: chat.chatId,
            expectedChatRevision: chat.revision, profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
            expectedCampaignRevision: state.getComponent('campaign', chat.chatId, 'campaign-config').revision,
            expectedTrackerRevision: state.getComponent('campaign', chat.chatId, 'tracker').revision,
            expectedCompanionRevision: state.getComponent('campaign', chat.chatId, 'companion').revision,
            intent: { kind: 'companion-turn', text, profiles }, mutationId: 'companion', ...options });
    }
    test('lore history allows undo during pure Companion chat and blocks rewind once Companion enters mutating actions', async () => {
        const queued = queue();
        await step(model({ name: 'command_state_tracker', args: { instruction: 'Correct the time.' } }));
        expect(state.getUtilityRun(queued.runId).output.phase).toBe('actions');
        const request = { scopeId: chat.chatId, expectedRevision: lore.inspectHistory(chat.chatId).revision,
            action: 'undo', mutationId: 'companion-blocked-lore-history' };
        expect(() => lore.commitHistory(request)).toThrow('Companion request');
        expect(lore.readEntries([npc])).toHaveLength(1);
        expect(lore.database.prepare('SELECT 1 FROM mutation_receipts WHERE mutation_id = ?').get(request.mutationId)).toBeUndefined();
    });

    function model(action, captures = []) {
        let turns = 0;
        return { async *dispatch(request) {
            captures.push(request);
            if (request.purpose === 'Adventure Companion') {
                if (++turns === 1 && action) {
                    yield { type: 'tool_call', id: 'action-1', name: action.name, arguments: JSON.stringify(action.args) };
                    yield { type: 'done', finishReason: 'tool_calls' }; return;
                }
                yield { type: 'delta', text: 'The requested work is complete.' }; yield { type: 'done', finishReason: 'stop' }; return;
            }
            if (request.purpose === 'state-tracker') { yield { type: 'delta', text: '[TIME]\nDay 1, 09:00\n[/TIME]' }; return; }
            if (request.purpose === 'lorebook-agent') { yield { type: 'tool_call', name: 'commit', arguments: JSON.stringify({ update: [{ id: npc, content: 'A trusted ally.' }] }) }; return; }
            throw new Error(`Unexpected provider request: ${request.purpose}`);
        } };
    }
    const worker = provider => new GenerationCoordinator(state, { chats, lore, directories, provider, readSecret: () => 'fixture-secret' });
    const history = () => state.getComponent('campaign', chat.chatId, 'companion').value.adventureCompanion.history;
    async function step(provider) {
        const run = state.claimNextUtilityRun();
        return executeUtilityGeneration({ repository: state, chats, run, provider, directories, readSecret: () => 'fixture-secret' });
    }
    test('read-only conversation commits user and assistant exactly once without a browser transcript save', async () => {
        const queued = queue('What do you think?');
        expect(state.getActiveCompanionRun(chat.chatId).id).toBe(queued.runId);
        expect(state.getActiveCompanionRun('another-chat')).toBeNull();
        const status = companionRunStatus(state.getUtilityRun(queued.runId));
        expect(status.messages).toBeUndefined(); expect(status.policy).toBeUndefined();
        expect(status.profile).toBeUndefined(); expect(status.output).toBeNull();
        expect(history()).toEqual([{ role: 'user', content: 'What do you think?' }]);
        await worker(model(null)).waitForIdle();
        expect(state.getUtilityRun(queued.runId)).toMatchObject({ status: 'succeeded', output: { content: 'The requested work is complete.', companionRevision: 2 } });
        expect(history()).toHaveLength(2);
        expect(state.getActiveCompanionRun(chat.chatId)).toBeNull();
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });
    test('disabled Lorebook commands produce an unavailable receipt without creating a child', async () => {
        field('global-config', 'routerEnabled', false);
        const queued = queue();
        await worker(model({ name: 'command_lorebook_agent', args: { instruction: 'Record this.' } })).waitForIdle();
        expect(state.getUtilityRun(queued.runId)).toMatchObject({ status: 'succeeded', output: { actions: [{ success: false, status: 'unavailable' }] } });
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });
    test('rejects cached browser-owned Companion requests before any transcript or job write', () => {
        expect(() => queue('Old client', { callerId: 'companion-agent-turn', messages: [{ role: 'user', content: 'Do something' }] }))
            .toThrow('Browser-owned Companion requests are retired');
        expect(state.getComponent('campaign', chat.chatId, 'companion').value).toEqual({});
        expect(state.getActiveCompanionRun(chat.chatId)).toBeNull();
    });
    test.each(['command_state_tracker', 'command_lorebook_agent'])('%s yields to a durable child and resumes with its authoritative receipt', async name => {
        const queued = queue(), captures = [];
        await worker(model({ name, args: { instruction: 'Apply the requested correction.' } }, captures)).waitForIdle();
        const run = state.getUtilityRun(queued.runId);
        expect(run.status).toBe('succeeded');
        expect(run.output.actions).toHaveLength(1);
        expect(run.messages).toEqual([]);
        expect(run.tools).toEqual([]);
        expect(run.policy.profiles).toBeUndefined();
        expect(run.output.actions[0]).toMatchObject({ success: true, status: 'completed', childRunId: expect.any(String) });
        expect(captures.filter(request => request.purpose === 'Adventure Companion')).toHaveLength(2);
        expect(captures.at(-1).messages.at(-1).role).toBe('tool');
        if (name === 'command_state_tracker') expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('09:00');
        else expect(lore.readEntries([npc])[0].entry.content).toContain('A trusted ally.');
        expect(chats.getChat(chat.chatId).messages).toHaveLength(2);
        expect(history()).toHaveLength(2);
    });
    test('a saved command survives restart without asking the model to choose it again', async () => {
        const queued = queue(), first = model({ name: 'command_state_tracker', args: { instruction: 'Correct the time.' } });
        const originalPrompt = state.getUtilityRun(queued.runId).messages;
        await step(first);
        expect(state.getUtilityRun(queued.runId).output.phase).toBe('actions');
        expect(state.getUtilityRun(queued.runId).messages).toEqual(originalPrompt);
        close(); open();
        const captures = [];
        await worker(model(null, captures)).waitForIdle();
        expect(state.getUtilityRun(queued.runId).status).toBe('succeeded');
        expect(captures.map(request => request.purpose)).toEqual(['state-tracker', 'Adventure Companion']);
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(1);
    });
    test('child queue failure rolls back both child creation and parent advancement', async () => {
        const queued = queue();
        await step(model({ name: 'command_state_tracker', args: { instruction: 'Correct time.' } }));
        chats.testHooks.beforeCommit = () => { throw new Error('Injected child queue failure'); };
        await step(model(null));
        expect(state.getUtilityRun(queued.runId)).toMatchObject({ status: 'waiting_retry', output: { phase: 'actions' } });
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
        chats.testHooks.beforeCommit = undefined;
        state.database.prepare('UPDATE multihog_utility_runs SET next_attempt_at = 0').run();
        await worker(model(null)).waitForIdle();
        expect(state.getUtilityRun(queued.runId).status).toBe('succeeded');
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(1);
    });
    test('a combined request opens with the newly committed lore', async () => {
        chat = chats.createChat({ kind: 'character', ownerKey: 'narrator', name: 'Combined', mutationId: 'combined-chat', messages: [] });
        field('tracker', 'currentMemo', '[CHARACTER]\nName: Mara\n[/CHARACTER]');
        npc = lore.commitEntries({ scopeId: chat.chatId, mutationId: 'ally', operations: [
            { op: 'create', book: 'Allies', category: 'NPC', label: 'Kestrel', content: 'A stranger.', keys: ['Kestrel'] },
        ] }).created[0].id;
        field('global-config', 'adventureOpeningInstructionPrompt', 'Open with a weather report.');
        const queued = queue('Make Kestrel an ally and open the scene.');
        const provider = model(null);
        await worker({ async *dispatch(request) {
            if (request.purpose === 'Adventure Companion') {
                yield { type: 'delta', text: '<companion_action type="lorebook_agent">Make Kestrel an ally.</companion_action><companion_action type="generate_opening">Start at dawn.</companion_action>' };
                yield { type: 'done', finishReason: 'stop' };
            } else if (request.purpose === 'lorebook-agent') yield* provider.dispatch(request);
            else yield { type: 'delta', text: 'Dawn breaks.' };
        } }).waitForIdle();
        const run = state.getUtilityRun(queued.runId);
        expect(run.output.actions.map(action => action.action)).toEqual(['Lorebook Agent', 'Opening scene']);
        const { instruction } = state.getGenerationRun(run.output.generationRunId).promptSnapshot;
        expect(instruction).toContain('A trusted ally.');
        expect(instruction).toContain('Open with a weather report.');
    });
    test('opening uses the existing sheet and scoped lore without submitting a player turn', async () => {
        chat = chats.createChat({ kind: 'character', ownerKey: 'narrator', name: 'Opening', mutationId: 'opening-chat', messages: [] });
        field('tracker', 'currentMemo', '[CHARACTER]\nName: Mara\n[/CHARACTER]');
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'intro-lore', operations: [
            { op: 'create', book: 'Opening NPCs', category: 'NPC', label: 'Kestrel', content: 'A ferryman.', keys: ['Kestrel'] },
        ] });
        const queued = queue('Write my opening.');
        await step(model({ name: 'generate_opening', args: { instruction: 'Start at dawn.' } }));
        await step(model(null));
        const run = state.getUtilityRun(queued.runId);
        expect(run).toMatchObject({ status: 'succeeded', output: { generationRunId: expect.any(String) } });
        const prompt = JSON.stringify(state.getGenerationRun(run.output.generationRunId));
        for (const text of ['Mara', 'Kestrel', 'Start at dawn.', 'What You Know']) expect(prompt).toContain(text);
        expect(prompt).not.toContain('A captain.');
        expect(chats.getChat(chat.chatId).messages).toHaveLength(0);
    });
    test('player action and final Companion reply commit atomically using the frozen Narrator profile', async () => {
        const queued = queue('Choose for me.');
        await step(model({ name: 'act_for_user', args: { choice_index: 1, commentary: 'Quiet feet, sharp eyes.' } }));
        state.saveGenerationProfile({ id: profile.id, name: profile.name, provider: profile.provider, config: { model: 'test/changed' },
            secretRefs: profile.secretRefs, expectedRevision: profile.revision, mutationId: 'changed-profile' });
        await step(model(null));
        const run = state.getUtilityRun(queued.runId);
        expect(run).toMatchObject({ status: 'succeeded', output: { content: 'Quiet feet, sharp eyes.', generationRunId: expect.any(String) } });
        expect(chats.getChat(chat.chatId).messages.at(-1).mes).toBe('Wait & listen.');
        expect(state.getGenerationRun(run.output.generationRunId).profile.config.model).toBe('test/original');
        expect(history().at(-1).content).toBe('Quiet feet, sharp eyes.');
    });
    test('failure during player-turn queueing leaves no user turn or falsely acknowledged reply', async () => {
        const queued = queue('Take my turn.');
        await step(model({ name: 'act_for_user', args: { action_text: 'Open the door.', commentary: 'Fortune favors curiosity.' } }));
        chats.testHooks.beforeCommit = () => { throw new Error('Injected player queue failure'); };
        await step(model(null));
        expect(chats.getChat(chat.chatId).messages).toHaveLength(2);
        expect(history()).toHaveLength(1);
        expect(state.getUtilityRun(queued.runId).status).toBe('waiting_retry');
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });
    test('Map Updater commits through its durable worker before the Companion summary', async () => {
        lore.replaceBook('Places', { entries: { 0: { uid: 0, comment: 'Abbey', key: ['Abbey'], content: `[CORE]\nAbbey\n[/CORE]\n[MAP]\n${JSON.stringify({ version: 3, site: 'Abbey',
            areas: [{ id: 'landing', name: 'Landing', knowledge: 'VISITED', geometry: ['Quiet landing.'], connections: [] }], assets: [] })}\n[/MAP]`, extensions: { rpgCategory: 'LOC' } } } }, { scopeId: chat.chatId });
        const queued = queue('Record the posted notice.'), base = model({ name: 'command_map_updater', args: { instruction: 'Record the notice at the landing.' } });
        const provider = { async *dispatch(request) {
            if (request.purpose !== 'map-updater') { yield* base.dispatch(request); return; }
            yield { type: 'delta', text: JSON.stringify({ operation_id: 'companion-notice', operations: [{ op: 'SET_AREA', area_id: 'landing',
                geometry_append: ['A posted notice.'], evidence: 'CONFIRMED', cause: 'The user requested the notice.' }] }) };
        } };
        await worker(provider).waitForIdle();
        expect(state.getUtilityRun(queued.runId)).toMatchObject({ status: 'succeeded', output: { actions: [expect.objectContaining({ action: 'Map Updater', success: true })] } });
        const site = lore.catalog({ scopeId: chat.chatId }).find(entry => entry.label === 'Abbey');
        expect(JSON.stringify(lore.getMap(site.id).document)).toContain('A posted notice.');
    });
    test('a failed follow-up summary preserves the committed command receipt', async () => {
        const queued = queue(), base = model({ name: 'command_state_tracker', args: { instruction: 'Correct time.' } });
        let companionCalls = 0;
        const provider = { async *dispatch(request) {
            if (request.purpose === 'Adventure Companion' && ++companionCalls === 2) throw new Error('Summary transport failed');
            yield* base.dispatch(request);
        } };
        await worker(provider).waitForIdle();
        expect(state.getUtilityRun(queued.runId)).toMatchObject({ status: 'succeeded', output: { content: expect.stringContaining('authoritative') } });
        expect(history()).toHaveLength(2);
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('09:00');
    });
    test('explicit Retry resumes a failed child, not a second command', async () => {
        const queued = queue(), base = model({ name: 'command_state_tracker', args: { instruction: 'Correct time.' } });
        const broken = { async *dispatch(request) {
            if (request.purpose === 'state-tracker') throw new Error('Provider unavailable');
            yield* base.dispatch(request);
        } };
        const coordinator = worker(broken);
        for (let attempt = 0; attempt < 9 && state.getUtilityRun(queued.runId).status !== 'failed'; attempt++) {
            state.database.prepare('UPDATE multihog_generation_jobs SET next_attempt_at = 0').run();
            state.database.prepare('UPDATE multihog_utility_runs SET next_attempt_at = 0').run();
            await coordinator.waitForIdle();
        }
        expect(state.getUtilityRun(queued.runId)).toMatchObject({ status: 'failed', output: { phase: 'waiting' } });
        expect(history()).toHaveLength(1);
        state.retryUtilityRun({ runId: queued.runId, mutationId: 'retry-companion' });
        await worker(model(null)).waitForIdle();
        expect(state.getUtilityRun(queued.runId).status).toBe('succeeded');
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(1);
        expect(history()).toHaveLength(2);
    });
    test('deletion confirms the Companion and its child together, then cancels both', async () => {
        const queued = queue();
        await step(model({ name: 'command_state_tracker', args: { instruction: 'Correct time.' } }));
        await step(model(null));
        const childId = state.getUtilityRun(queued.runId).output.childRunId;
        const current = chats.getChat(chat.chatId);
        const request = { chatId: chat.chatId, expectedRevision: current.revision, loadToken: current.loadToken, mutationId: 'delete' };
        expect(() => chats.deleteChat({ ...request, cancelRunIds: [queued.runId] })).toThrow(expect.objectContaining({
            code: 'CHAT_DELETE_CONFIRMATION_REQUIRED', details: { runIds: expect.arrayContaining([childId, queued.runId]) },
        }));
        expect(state.getUtilityRun(queued.runId).status).not.toBe('cancelled');
        expect(state.getGenerationRun(childId).status).not.toBe('aborted');
        const result = chats.deleteChat({ ...request, cancelRunIds: [queued.runId, childId] });
        expect(result.deleted).toBe(true);
        expect(state.getGenerationRun(childId).status).toBe('aborted');
        expect(state.getUtilityRun(queued.runId).status).toBe('cancelled');
    });

    test('an idle failed Companion allows deletion and rejects a delayed retry', () => {
        const queued = queue();
        state.database.prepare('UPDATE multihog_utility_runs SET status = ? WHERE id = ?').run('failed', queued.runId);
        expect(chats.deleteChat({ chatId: chat.chatId, expectedRevision: chat.revision,
            loadToken: chat.loadToken, mutationId: 'delete' }).deleted).toBe(true);
        expect(() => state.retryUtilityRun({ runId: queued.runId, mutationId: 'late-retry' }))
            .toThrow(expect.objectContaining({ code: 'CHAT_NOT_FOUND' }));
        expect(state.getUtilityRun(queued.runId).status).toBe('failed');
    });

    test('cancel stops the owned child and preserves already acknowledged transcript data', async () => {
        const queued = queue();
        await step(model({ name: 'command_state_tracker', args: { instruction: 'Correct time.' } }));
        await step(model(null));
        const childId = state.getUtilityRun(queued.runId).output.childRunId;
        const result = state.abortUtilityRun({ runId: queued.runId, mutationId: 'cancel-companion' });
        expect(result.childJobIds).toHaveLength(1);
        expect(state.getGenerationRun(childId).status).toBe('aborted');
        expect(state.getUtilityRun(queued.runId).status).toBe('cancelled');
        expect(history()).toHaveLength(1);
        field('tracker', 'currentMemo', 'An intentional later edit.');
    });
    test('fallback action batches execute in order and produce one final transcript reply', async () => {
        const queued = queue('Fix the time and record the alliance.'), captures = [], base = model(null, captures);
        let first = true;
        const provider = { async *dispatch(request) {
            if (request.purpose === 'Adventure Companion' && first) {
                first = false;
                yield { type: 'delta', text: '<companion_action type="state_tracker">Correct time.</companion_action><companion_action type="lorebook_agent">Record alliance.</companion_action>' };
                yield { type: 'done', finishReason: 'stop' }; return;
            }
            yield* base.dispatch(request);
        } };
        await worker(provider).waitForIdle();
        expect(state.getUtilityRun(queued.runId).output.actions.map(action => action.action)).toEqual(['State Tracker', 'Lorebook Agent']);
        expect(captures.map(request => request.purpose)).toEqual(['state-tracker', 'lorebook-agent', 'Adventure Companion']);
        expect(history()).toHaveLength(2);
    });
    test('the action limit rejects an oversized batch before any command is dispatched', async () => {
        const queued = queue('Perform many commands.');
        const provider = { async *dispatch() {
            yield { type: 'delta', text: '<companion_action type="state_tracker">Do work.</companion_action>'.repeat(5) };
            yield { type: 'done', finishReason: 'stop' };
        } };
        await worker(provider).waitForIdle();
        expect(state.getUtilityRun(queued.runId)).toMatchObject({ status: 'succeeded', output: { content: expect.stringContaining('action limit') } });
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });
    test('acknowledged Companion transcript and child effects survive primary database corruption', async () => {
        await maintainRecoveryBases(chats);
        const queued = queue();
        await worker(model({ name: 'command_state_tracker', args: { instruction: 'Correct time.' } })).waitForIdle();
        const before = state.getUtilityRun(queued.runId), transcript = history();
        close();
        fs.writeFileSync(path.join(directories.root, 'user-state.sqlite3'), 'corrupt disposable Companion database');
        recoverUserStateDatabase(directories); open();
        expect(state.getUtilityRun(queued.runId).output).toEqual(before.output);
        expect(history()).toEqual(transcript);
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('09:00');
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(1);
        expect(state.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
        expect(state.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });
    test('browser-shaped owner hints cannot bypass the active Companion guard once actions are in progress', async () => {
        const queued = queue();
        await step(model({ name: 'command_state_tracker', args: { instruction: 'Correct the time.' } }));
        const forged = { runId: queued.runId, leaseToken: 'forged' };
        expect(() => chats.queueGeneration({ chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'forged-player', userMessage: { is_user: true, mes: 'An unrelated turn.' }, profileId: profile.id,
            companion: forged, companionOwnerId: queued.runId })).toThrow(expect.objectContaining({ code: 'COMPANION_IN_PROGRESS' }));
        expect(() => chats.queueTrackerTask({ chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'forged-command', profileId: profile.id, expectedProfileRevision: profile.revision,
            options: { mode: 'direct', instruction: 'An unrelated command.' }, companion: forged })).toThrow(expect.objectContaining({ code: 'COMPANION_IN_PROGRESS' }));
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });
    test('streams Companion replies concurrently on its own lane while a Narrator combat turn is held open', async () => {
        const profiles = Object.fromEntries(['narrator', 'state-tracker', 'lorebook-agent', 'map-updater'].map(kind => [kind, { id: profile.id, revision: profile.revision }]));
        chats.queueGeneration({
            chatId: chat.chatId,
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            mutationId: 'active-combat-stream',
            userMessage: { is_user: true, mes: 'I parry and riposte!' },
            profileId: profile.id,
        });
        let releaseNarrator;
        const narratorStarted = new Promise(resolve => {
            releaseNarrator = resolve;
        });
        let finishNarrator;
        const narratorGate = new Promise(resolve => {
            finishNarrator = resolve;
        });
        const coordinator = worker({ async *dispatch(request) {
            if (request.purpose === 'Adventure Companion') {
                yield { type: 'delta', text: '<companion_action type="state_tracker">Heal 5 HP.</companion_action>' };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            releaseNarrator();
            await narratorGate;
            yield { type: 'delta', text: 'Steel rings in the abbey.' };
            yield { type: 'done', finishReason: 'stop' };
        } });
        coordinator.runOnce();
        await narratorStarted;

        // Queue and complete a multi-step Companion conversation WHILE Narrator is actively streaming in-flight!
        const companionProvider = { async *dispatch(request) {
            if (request.purpose === 'Adventure Companion') {
                const hasObservation = request.messages.some(msg => typeof msg.content === 'string' && msg.content.includes('FIRST-PARTY ACTION RESULTS'));
                if (!hasObservation) {
                    yield { type: 'delta', text: '<companion_action type="state_tracker">Heal 5 HP.</companion_action>' };
                } else {
                    yield { type: 'delta', text: 'Flanking grants +2 to melee attacks; ask me again once this combat turn finishes to adjust HP.' };
                }
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            throw new Error(`Unexpected request while Narrator is active: ${request.purpose}`);
        } };
        coordinator.provider = companionProvider;

        const queued = state.queueUtilityRun({
            callerId: 'companion-turn',
            purpose: 'Adventure Companion',
            scope: 'campaign',
            chatId: chat.chatId,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
            expectedCompanionRevision: state.getComponent('campaign', chat.chatId, 'companion').revision,
            intent: { kind: 'companion-turn', text: 'How does flanking work, and heal me 5 HP?', profiles },
            mutationId: 'concurrent-companion-turn',
        });

        for (let tick = 0; tick < 6 && state.getUtilityRun(queued.runId).status !== 'succeeded'; tick++) {
            coordinator.runOnce();
            await Promise.allSettled([...coordinator.companionInFlight.values()].map(entry => entry.execution));
        }

        const completedCompanion = state.getUtilityRun(queued.runId);
        expect(completedCompanion).toMatchObject({
            status: 'succeeded',
            output: {
                content: expect.stringContaining('Flanking grants +2'),
                actions: [{
                    action: 'State Tracker',
                    success: false,
                    status: 'unavailable',
                    message: expect.stringContaining('campaign turn or background job is running'),
                }],
            },
        });
        // Narrator is STILL streaming in-flight when Companion finishes!
        expect(coordinator.inFlight.size).toBe(1);
        finishNarrator();
        await coordinator.waitForIdle();
    });
    test('declines stale mutating actions cleanly if the campaign advances while Companion is thinking', async () => {
        const queued = queue('Advance the clock.');
        // While Companion is thinking in model phase, the player edits their sheet directly.
        field('tracker', 'currentMemo', '[TIME]\nDay 1, 07:30\n[/TIME]');
        let companionCalls = 0;
        await worker({ async *dispatch(request) {
            if (request.purpose === 'Adventure Companion') {
                if (++companionCalls === 1) {
                    yield { type: 'tool_call', id: 'stale-1', name: 'command_state_tracker', arguments: JSON.stringify({ instruction: 'Set time to 09:00.' }) };
                    yield { type: 'done', finishReason: 'tool_calls' };
                } else {
                    yield { type: 'delta', text: 'Your sheet changed while I was thinking, so I left it untouched.' };
                    yield { type: 'done', finishReason: 'stop' };
                }
                return;
            }
            throw new Error(`Stale child job should not have been dispatched: ${request.purpose}`);
        } }).waitForIdle();
        const run = state.getUtilityRun(queued.runId);
        expect(run).toMatchObject({
            status: 'succeeded',
            output: {
                content: 'Your sheet changed while I was thinking, so I left it untouched.',
                actions: [{
                    action: 'State Tracker',
                    success: false,
                    status: 'unavailable',
                    message: expect.stringContaining('campaign state changed while Companion was responding'),
                }],
            },
        });
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('07:30');
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });
    test('server transcript appends retain the 100-message cap and unknown conversation metadata', async () => {
        field('companion', 'adventureCompanion', { customMetadata: { keep: true }, history: Array.from({ length: 100 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `History ${i}` })) });
        const queued = queue('A new question.');
        await worker(model(null)).waitForIdle();
        const component = state.getComponent('campaign', chat.chatId, 'companion').value.adventureCompanion;
        expect(component.history).toHaveLength(100);
        expect(component.history[0].content).toBe('History 2');
        expect(component.customMetadata).toEqual({ keep: true });
        expect(state.getUtilityRun(queued.runId).messages).toEqual([]);
    });
    test('temporary global Companion turns run without saving to campaign state and reject actions', async () => {
        const queued = state.queueUtilityRun({
            callerId: 'companion-turn', purpose: 'Adventure Companion', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
            intent: { kind: 'companion-turn', text: 'Try updating tracker without a chat.', history: [] },
            mutationId: 'companion-temp-exec',
        });
        let turns = 0;
        const provider = { async *dispatch(request) {
            expect(request.tools).toEqual([]);
            if (++turns === 1) {
                yield { type: 'delta', text: '<companion_action type="state_tracker">Add a torch.</companion_action>' };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            yield { type: 'delta', text: 'No active chat is loaded, so I cannot update the tracker.' };
            yield { type: 'done', finishReason: 'stop' };
        } };
        await worker(provider).waitForIdle();
        const run = state.getUtilityRun(queued.runId);
        expect(run).toMatchObject({
            status: 'succeeded',
            scope: 'global',
            chatId: null,
            output: {
                content: 'No active chat is loaded, so I cannot update the tracker.',
                companionRevision: null,
                actions: [{ action: 'State Tracker', success: false, status: 'unavailable', message: 'This action requires an active chat.' }],
            },
        });
        expect(state.getComponent('campaign', chat.chatId, 'companion').revision).toBe(0);
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });
});
