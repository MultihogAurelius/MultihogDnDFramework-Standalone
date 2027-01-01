import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { executeMapEvolutionJob } from '../src/multihog/map-evolution-executor.js';
import { executeLorebookAgentJob } from '../src/multihog/lorebook-agent-executor.js';
import { maintainRecoveryBases } from '../src/app-state/backup.js';
import { recoverUserStateDatabase } from '../src/user-state/recovery.js';
import { WORLD_REPORT_METADATA_KEY } from '../public/scripts/extensions/multihog/world-progression-lib.js';
import { recordEvolutionHistory } from '../src/multihog/evolution-history.js';
import { MAP_EVOLUTION_CURVEBALL_DEFAULTS } from '../public/scripts/extensions/multihog/map-evolution-curveballs.js';
import { simulationBranches, simulationTimeline } from '../src/multihog/simulation-timeline.js';

describe('durable manual World Evolution', () => {
    let directories, app, chats, lore, state, chat, profile, siteId;
    const transaction = { operation_id: 'manual-evolution-1', operations: [{ op: 'SET_AREA', area_id: 'square',
        geometry_append: ['A ration notice.'], evidence: 'EVOLVED', cause: 'New restrictions.' }] };
    function open() {
        app = new AppStateRepository(directories.root);
        lore = new LorebookRepository(directories.root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        state = new MultihogRepository(directories.root);
    }
    function close() { state?.close(); state = null; chats?.close(); chats = null; lore?.close(); lore = null; app?.close(); app = null; }
    function field(component, key, value, mutationId = crypto.randomUUID()) {
        const scope = component === 'global-config' ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : chat.chatId;
        return state.commitComponent({ scope, scopeId, component, mutationId,
            expectedRevision: state.getComponent(scope, scopeId, component).revision,
            operations: [{ type: 'set', path: key, value }] });
    }
    function seed(book, scopeId, label = 'Old Ward') {
        lore.replaceBook(book, { entries: { 0: { uid: 0, comment: label, key: [label], extensions: { rpgCategory: 'LOC' },
            content: `[CORE]\n${label}\n[/CORE]\n[MAP]\n${JSON.stringify({ version: 3, site: label, kind: 'SETTLEMENT',
                areas: [{ id: 'square', name: 'Square', knowledge: 'KNOWN', geometry: ['Empty square.'], connections: [] }],
                assets: [] })}\n[/MAP]` } } }, { scopeId });
        return lore.catalog({ scopeId }).find(row => row.label === label).id;
    }
    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-evolution-'));
        directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
        for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
        open();
        chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Manual map', mutationId: 'create',
            messages: [{ is_user: false, mes: 'Elsewhere. (Location: Southern road)' }] });
        profile = state.saveGenerationProfile({ name: 'Evolution', provider: 'openai', config: { model: 'frozen-model' },
            secretRefs: { apiKey: 'api_key_openai' }, mutationId: 'profile', expectedRevision: 0 });
        field('tracker', 'currentMemo', '[TIME]\nCurrent Time: 06:00 AM, Day 2\n[/TIME]');
        field('global-config', 'mapEvolutionEnabled', false);
        siteId = seed('Human readable atlas', chat.chatId);
    });
    afterEach(() => { close(); fs.rmSync(directories.root, { recursive: true, force: true }); });
    function request(options = {}) { return { chatId: chat.chatId, expectedRevision: chat.revision,
        loadToken: chat.loadToken, profileId: profile.id, expectedProfileRevision: profile.revision,
        mutationId: 'manual-map', options: { siteIds: [siteId], ...options } }; }
    function provider(capture = []) { return { async *dispatch(request) {
        capture.push(request); yield { type: 'delta', text: JSON.stringify(transaction) };
    } }; }
    function worker(capture) { return new GenerationCoordinator(state, { chats, lore, directories,
        readSecret: () => 'fixture-secret', provider: provider(capture) }); }

    test('autonomous Overview reviews carry committed damage and rebuilding forward without a chat turn or PC', async () => {
        chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Observer', mutationId: 'observer-overviews' });
        field('tracker', 'currentMemo', '[TIME]\nCurrent Time: 06:00 AM, Day 2\n[/TIME]');
        lore.replaceBook('Lantern atlas', { entries: {} }, { scopeId: chat.chatId });
        const chronicle = '[Day 1] The keeper opened the inn.';
        const oldOverview = 'A bustling taproom beside the east gate. A vaulted cellar lies beneath it.';
        const { created: [parent, inn] } = lore.commitEntries({ scopeId: chat.chatId, mutationId: 'inn-lore', operations: [
            { op: 'create', category: 'LOC', book: 'Lantern atlas', label: 'Karrow Vale', fields: { Overview: 'A valley of farming towns.' },
                extensions: { locationTier: 'T1' } },
            { op: 'create', category: 'LOC', book: 'Lantern atlas', label: 'Lantern Inn', parentId: '$created:0', content: chronicle,
                fields: { Overview: oldOverview, Secrets: 'A tunnel below the cellar.' }, keys: ['Lantern Inn'],
                extensions: { locationTier: 'T2', custom: { keep: true } } },
        ] });
        siteId = inn.id;
        const initialMap = { version: 3, site: 'Lantern Inn', kind: 'SETTLEMENT', areas: [
            { id: 'taproom', name: 'Taproom', knowledge: 'KNOWN', geometry: ['Oak roof above a busy taproom.'], connections: [] },
        ], assets: [] };
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'inn-map', operations: [{ op: 'setMap', id: siteId, document: initialMap }] });
        const read = () => lore.readEntries([siteId])[0];
        const original = read();
        const parentOriginal = lore.readEntries([parent.id])[0];
        const ruin = 'The Lantern Inn is a roofless stone shell beside the east gate. Its vaulted cellar remains intact.';
        const rebuilt = 'The Lantern Inn has a restored taproom beside the east gate. Its vaulted cellar remains intact.';
        const edit = (content, reason) => ({ location_fields: [{ id: siteId, field: 'Overview', content, reason }] });
        const cases = [
            ['partial-fire', 'A contained kitchen fire singed a beam.', oldOverview, null],
            ['unverified-report', null, oldOverview, null],
            ['canceled-demolition', null, oldOverview, null],
            ['transient-event', null, oldOverview, null],
            ['confirmed-fire', 'The fire destroyed the roof and taproom. The stone shell and vaulted cellar survive.', oldOverview,
                edit(ruin, 'The fire destroyed the roof and taproom.')],
            ['quiet-after-fire', null, ruin, null],
            ['rebuilding', 'The taproom and its roof have been rebuilt over the original vaulted cellar.', ruin,
                edit(rebuilt, 'Rebuilding restored the taproom and roof.')],
        ];
        const reviewSystemPrompts = [];
        let lastRun;
        for (const [name, outcome, expectedOverview, action] of cases) {
            const input = { ...request({ lookback: 0 }), mutationId: name };
            const queued = chats.queueEvolutionTask(input);
            const job = state.claimNextJob({ kinds: ['map-evolution'] });
            await executeMapEvolutionJob({ repository: state, chats, lore, job, directories, readSecret: () => 'fixture',
                provider: { async *dispatch() {
                    yield { type: 'delta', text: JSON.stringify(outcome ? { operation_id: name, operations: [{
                        op: 'SET_AREA', area_id: 'taproom', geometry_append: [outcome], evidence: 'EVOLVED', cause: outcome,
                    }] } : { noop: true }) };
                } } });
            expect(read().fields[0].value).toBe(expectedOverview);
            expect(chats.queueEvolutionTask(input).runId).toBe(queued.runId);
            let review = state.claimNextJob({ kinds: ['lorebook-agent'] });
            if (outcome) {
                expect(review.payload.locationReview.targetIds).toEqual([siteId, parent.id]);
                const committedMap = lore.getMap(siteId).document;
                if (name === 'confirmed-fire') {
                    const rejected = await executeLorebookAgentJob({ repository: state, lore, job: review, directories,
                        readSecret: () => 'fixture', provider: { async *dispatch() {
                            yield { type: 'tool_call', name: 'commit', arguments: JSON.stringify(edit('[MAP]forged[/MAP]', 'A forged edit.')) };
                        } } }).catch(error => error);
                    expect(rejected.code).toBe('LOREBOOK_AGENT_INVALID_ACTION');
                    const pending = state.completeJob({ jobId: review.id, leaseToken: review.leaseToken,
                        error: { code: rejected.code, message: rejected.message }, rejectedCall: rejected.rejectedCall });
                    expect(pending.jobs.find(row => row.id === review.id).status).toBe('waiting_retry');
                    expect(lore.getMap(siteId).document).toEqual(committedMap);
                    expect(read().fields[0].value).toBe(oldOverview);
                    state.retryGeneration(queued.runId);
                    review = state.claimNextJob({ kinds: ['lorebook-agent'] });
                    expect(review.attempts).toBe(2);
                }
                await executeLorebookAgentJob({ repository: state, lore, job: review, directories, readSecret: () => 'fixture',
                    provider: { async *dispatch(req) {
                        expect(req.tools.map(tool => tool.function.name)).toEqual(['commit']);
                        expect(Object.keys(req.tools[0].function.parameters.properties)).toEqual(['location_fields']);
                        reviewSystemPrompts.push(req.messages[0].content);
                        expect(req.messages[1].content).toContain(outcome);
                        expect(req.messages[1].content).toContain(expectedOverview);
                        expect(req.messages[1].content).toContain(chronicle);
                        expect(req.messages[1].content).toContain(parentOriginal.fields[0].value);
                        expect(req.messages[1].content).not.toContain('LINKED PLAYER CHARACTER');
                        expect(req.messages[1].content).not.toContain('A tunnel below the cellar.');
                        yield { type: 'tool_call', name: 'commit', arguments: JSON.stringify(action || {}) };
                    } } });
                expect(lore.getMap(siteId).document).toEqual(committedMap);
                expect(state.getGenerationRun(queued.runId).jobs.filter(job => job.kind === 'lorebook-agent')).toHaveLength(1);
            } else {
                expect(review).toBeNull();
            }
            lastRun = state.getGenerationRun(queued.runId);
            expect(lastRun.status).toBe('finalized');
            expect({ ...read().entry, fields: original.fields }).toEqual(original.entry);
            expect(read().fields).toEqual([{ key: 'Overview', value: action?.location_fields[0].content || expectedOverview }, original.fields[1]]);
            expect(lore.readEntries([parent.id])[0]).toEqual(parentOriginal);
        }
        expect(reviewSystemPrompts).toHaveLength(3);
        expect(reviewSystemPrompts.every(prompt => !prompt.includes('Before using location_fields for an ID, call read_entry'))).toBe(true);
        const review = lastRun.jobs.find(job => job.kind === 'lorebook-agent');
        expect(review.payload.locationReview.changes).toBeUndefined();
        const row = state.database.prepare('SELECT * FROM lore_change_sets WHERE mutation_id = ?').get(`job-lore:${review.id}`);
        const history = JSON.parse(zlib.gunzipSync(row.compressed_payload).toString('utf8'));
        expect(history.overviewReviews).toEqual([{ id: siteId, reason: 'Rebuilding restored the taproom and roof.',
            source: { kind: 'map-evolution', jobId: review.payload.locationReview.sourceId } }]);
        const revert = action => {
            const view = state.listEvolutionHistory(chat.chatId);
            state.changeEvolutionHistory({ chatId: chat.chatId, ...view.history[0],
                expectedRevisions: view.expectedRevisions, action, mutationId: `${action}-rebuild` }, lore);
        };
        revert('undo');
        expect(read().fields[0].value).toBe(ruin);
        revert('redo');
        expect(read().fields[0].value).toBe(rebuilt);
        expect(chats.getChat(chat.chatId).messages).toEqual([]);
    });
    test('an empty campaign can branch twice, simulate multiple ticks and hand each committed clock to regional progression', async () => {
        chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Observer', mutationId: 'observer' });
        field('tracker', 'currentMemo', '[TIME]\nCurrent Time: 06:00 AM, Day 2\n[/TIME]');
        const id = seed('Observer atlas', chat.chatId);
        const original = lore.getMap(id);
        const copies = [];
        for (const copy of ['Winter', 'Summer']) {
            const branch = chats.branchChat({ sourceChatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
                simulationCopy: true, name: copy, targetChatId: crypto.randomUUID(), mutationId: copy });
            const scope = branch.chatId;
            copies.push({ id: scope, name: copy });
            const mapped = branch.entryIdMap[id];
            expect(mapped).not.toBe(id);
            const clock = () => state.getComponent('campaign', scope, 'tracker');
            const initial = clock().revision;
            for (let tick = 0; tick < 2; tick++) {
                const calls = [];
                const input = { ...request(), chatId: scope, loadToken: branch.loadToken, expectedRevision: branch.revision,
                    mutationId: copy + tick, options: { siteIds: [mapped], advanceMinutes: 1440, instruction: tick ? '' : copy + ' arrives.',
                        simulation: { worldReport: true, curveballs: MAP_EVOLUTION_CURVEBALL_DEFAULTS, trackerRevision: clock().revision } } };
                const queued = chats.queueEvolutionTask(input);
                const coordinator = new GenerationCoordinator(state, { chats, lore, directories, readSecret: () => 'fixture',
                    provider: { async *dispatch(req) {
                        calls.push(req);
                        if (req.purpose === 'world-progression') {
                            yield { type: 'delta', text: '## Wider Currents\nSupply contracts shift.' };
                            yield { type: 'done', finishReason: 'stop' };
                        } else yield { type: 'delta', text: tick ? '{"noop":true}' : JSON.stringify(transaction) };
                    } } });
                await coordinator.waitForIdle();
                const run = state.getGenerationRun(queued.runId);
                expect(run.jobs.map(job => job.error)).toEqual([null, null]);
                expect(run.status).toBe('finalized');
                expect(run.jobs.find(row => row.kind === 'map-evolution').output.timeLabel)
                    .toBe(run.jobs.find(row => row.kind === 'world-progression').output.periodLabel);
                const timeline = simulationTimeline(state, scope);
                expect(timeline).toHaveLength(tick + 1);
                expect(timeline.at(-1).regional).toContain('Supply contracts shift.');
                expect(timeline.at(-1).changes).toHaveLength(tick ? 0 : 1);
                expect(timeline[0].changes[0]).toMatchObject({ rooms: ['square'], fields: ['geometry'] });
                expect(calls.map(row => row.purpose)).toEqual(['map-evolution', 'world-progression']);
                if (!tick) expect(calls[0].messages[1].content).toContain(copy + ' arrives.');
                expect(chats.queueEvolutionTask(input).runId).toBe(queued.runId);
                expect(() => chats.queueEvolutionTask({ ...input, mutationId: copy + '-stale' + tick })).toThrow(/clock changed/);
                expect(clock().revision).toBe(initial + tick + 1);
                expect(chats.getChat(scope).messages).toEqual([]);
                expect(lore.getMap(mapped).document.areas[0].geometry).toContain('A ration notice.');
            }
            expect(lore.getMap(id)).toEqual(original);
            expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('Day 2');
        }
        expect(simulationBranches(state, chat.chatId)).toHaveLength(2);
        expect(simulationBranches(state, copies[1].id)).toEqual(expect.arrayContaining([
            copies[0], { id: chat.chatId, name: 'Observer' },
        ]));
    });

    test.each([100, 2000])('manual Evolution consumes only reached due override %i', async due => {
        field('scheduler', 'mapEvolutionNextDueBySite', { [siteId]: due });
        const queued = chats.queueEvolutionTask(request());
        await worker([]).waitForIdle();
        const result = state.getGenerationRun(queued.runId);
        expect(result.status).toBe('finalized');
        const scheduler = state.getComponent('campaign', chat.chatId, 'scheduler').value;
        expect(scheduler.mapEvolutionNextDueBySite).toEqual(due <= 1800 ? {} : { [siteId]: due });
        expect(scheduler.mapEvolutionLastFiredBySite[siteId]).toBe('06:00 AM, Day 2');
    });

    test('queues one idempotent target, survives restart and never generates chat text', async () => {
        const input = request({ instruction: 'Add the ration notice.', lookback: 0 });
        const queued = chats.queueEvolutionTask(input);
        expect(chats.queueEvolutionTask(input).runId).toBe(queued.runId);
        expect(state.getGenerationRun(queued.runId).jobs.map(job => job.kind)).toEqual(['map-evolution']);
        expect(() => chats.queueGeneration({ chatId: chat.chatId, expectedRevision: chat.revision,
            loadToken: chat.loadToken, mutationId: 'too-early', userMessage: { is_user: true, mes: 'Next' } }))
            .toThrow(expect.objectContaining({ code: 'TURN_BARRIER_PENDING' }));
        close(); open();
        field('global-config', 'mapEvolutionSystemPrompt', 'Do not use this later prompt.');
        const captures = [];
        await worker(captures).waitForIdle();
        expect(state.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(captures).toHaveLength(1);
        expect(captures[0].profile.config.model).toBe('frozen-model');
        expect(captures[0].messages[0].content).toContain('Direct Command agent');
        expect(captures[0].messages[1].content).toContain('Add the ration notice.');
        expect(captures[0].messages[1].content).not.toContain('Elsewhere.');
        expect(chats.getChat(chat.chatId).revision).toBe(chat.revision);
        expect(chats.getChat(chat.chatId).messages).toHaveLength(1);
        expect(JSON.stringify(lore.getMap(siteId).document)).toContain('A ration notice.');
        expect(lore.listHistory(chat.chatId)).toHaveLength(1);
        expect(state.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);
    });

    test('a map rename preserves ID-owned memory, clocks and interval overrides across restart', async () => {
        chats.queueEvolutionTask(request());
        await worker().waitForIdle();
        const beforeMap = state.getComponent('campaign', chat.chatId, 'map').value;
        const beforeClock = state.getComponent('campaign', chat.chatId, 'scheduler').value.mapEvolutionLastFiredBySite;
        expect(Object.keys(beforeMap.mapEvolutionBacklogBySite)).toEqual([siteId]);
        expect(Object.keys(beforeClock)).toEqual([siteId]);
        field('scheduler', 'mapEvolutionIntervalHoursBySite', { [siteId]: 4 });
        field('map', 'mapEvolutionSelectedSiteIds', [siteId]);
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'rename-map', operations: [
            { op: 'patch', id: siteId, label: 'New Ward' },
            { op: 'setMap', id: siteId, document: { ...lore.getMap(siteId).document, site: 'New Ward' } },
        ] });
        close(); open();
        const captures = [];
        const queued = chats.queueEvolutionTask({ ...request(), mutationId: 'after-rename' });
        const coordinator = new GenerationCoordinator(state, { chats, lore, directories,
            readSecret: () => 'fixture-secret', provider: { async *dispatch(input) {
                captures.push(input); yield { type: 'delta', text: '{"noop":true}' };
            } } });
        await coordinator.waitForIdle();
        expect(state.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(captures[0].messages[1].content).toContain('New Ward');
        expect(captures[0].messages[1].content).toContain('New restrictions.');
        const after = state.getComponent('campaign', chat.chatId, 'map').value;
        expect(Object.keys(after.mapEvolutionBacklogBySite)).toEqual([siteId]);
        expect(after.mapEvolutionBacklogBySite[siteId][0]).toEqual(beforeMap.mapEvolutionBacklogBySite[siteId][0]);
        expect(state.getComponent('campaign', chat.chatId, 'scheduler').value).toMatchObject({
            mapEvolutionLastFiredBySite: beforeClock, mapEvolutionIntervalHoursBySite: { [siteId]: 4 },
        });
        expect(after.mapEvolutionSelectedSiteIds).toEqual([siteId]);
    });

    test('rejects foreign, duplicate and non-ID targets and stale profile revisions before queuing', () => {
        const foreign = seed('Foreign atlas', 'other-campaign');
        for (const options of [{ siteIds: [foreign] }, { siteIds: ['Old Ward'] }, { siteIds: [siteId, siteId] },
            { periodLabel: 'Spoof time' }, { lookback: -1 }, { advanceMinutes: -1 }, { advanceMinutes: 0.5 },
            { advanceMinutes: 52560001 }]) expect(() => chats.queueEvolutionTask(request(options))).toThrow();
        expect(() => chats.queueEvolutionTask({ ...request(), expectedProfileRevision: 99 }))
            .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
        expect(state.getJobsStatus({ chatId: chat.chatId }).requiredPending).toBe(0);
    });

    test('simulation freezes its owning scheduler clock policy without prematurely advancing time', () => {
        field('scheduler', 'use24hTime', true);
        const before = state.getComponent('campaign', chat.chatId, 'tracker');
        const queued = chats.queueEvolutionTask(request({ advanceMinutes: 480 }));
        const plan = state.getGenerationRun(queued.runId).promptSnapshot.manualEvolution;
        expect(plan.timeAdvance.timeLabel).toContain('14:00'); expect(plan.timeAdvance.timeLabel).not.toContain('PM');
        expect(state.getComponent('campaign', chat.chatId, 'tracker')).toEqual(before);
    });

    test('simulation commits time, map and clocks together, never before the provider finishes', async () => {
        const before = state.getComponent('campaign', chat.chatId, 'tracker');
        const queued = chats.queueEvolutionTask(request({ advanceMinutes: 480 }));
        expect(state.getComponent('campaign', chat.chatId, 'tracker')).toEqual(before);
        const job = state.claimNextJob({ kinds: ['map-evolution'] });
        const captures = [];
        const args = { repository: state, chats, lore, directories, job, readSecret: () => 'fixture-secret',
            provider: { async *dispatch(input) {
                captures.push(input);
                expect(state.getComponent('campaign', chat.chatId, 'tracker')).toEqual(before);
                yield { type: 'delta', text: JSON.stringify(transaction) };
            } } };
        state.testHooks.beforeCommit = () => { throw new Error('atomic simulation fault'); };
        await expect(executeMapEvolutionJob(args)).rejects.toThrow('atomic simulation fault');
        delete state.testHooks.beforeCommit;
        expect(state.getComponent('campaign', chat.chatId, 'tracker')).toEqual(before);
        expect(JSON.stringify(lore.getMap(siteId).document)).not.toContain('A ration notice.');
        await executeMapEvolutionJob(args);
        const after = state.getComponent('campaign', chat.chatId, 'tracker');
        expect(after.revision).toBe(before.revision + 1);
        expect(after.value.currentMemo).toContain('02:00 PM');
        expect(JSON.stringify(lore.getMap(siteId).document)).toContain('A ration notice.');
        expect(state.getComponent('campaign', chat.chatId, 'scheduler').value.mapEvolutionLastFiredBySite[siteId])
            .toContain('02:00 PM');
        expect(state.getGenerationRun(queued.runId).jobs[0].output.timeLabel).toContain('02:00 PM');
        expect(captures).toHaveLength(2);
        expect(captures[0].messages).toEqual(captures[1].messages);
        const trace = state.getComponent('campaign', chat.chatId, 'map').value.mapEvolutionBacklogBySite[siteId].at(-1).rolls;
        expect(trace).toHaveLength(1);
        expect(trace[0].chance).toBeCloseTo(-Math.expm1(-8 / 96), 10);
        expect(captures[0].messages[1].content.includes('CURVEBALL FOR THIS WINDOW')).toBe(Boolean(trace[0].category));
    });

    test('simulation rejects a changed tracker without overwriting a hand edit', async () => {
        chats.queueEvolutionTask(request({ advanceMinutes: 480 }));
        // Direct SQL emulates an independent committed writer; normal UI writes are barrier-blocked.
        state.database.prepare(`UPDATE multihog_components SET revision = revision + 1
            WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'tracker'`).run(chat.chatId);
        const job = state.claimNextJob({ kinds: ['map-evolution'] });
        await expect(executeMapEvolutionJob({ repository: state, chats, lore, directories, job,
            readSecret: () => 'fixture-secret', provider: provider() })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('06:00 AM');
    });

    test('bounded Evolution undo/redo restores only affected leaves and maps atomically', async () => {
        const priorMemo = state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo;
        const queued = chats.queueEvolutionTask(request({ advanceMinutes: 480 }));
        await worker().waitForIdle();
        const history = state.listEvolutionHistory(chat.chatId);
        expect(history.history).toHaveLength(1);
        expect(state.getGenerationRun(queued.runId).jobs[0].output.evolutionUndoAvailable).toBe(true);
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'unrelated-lore-edit', operations: [
            { op: 'append', id: siteId, content: 'An unrelated annotation.' },
            { op: 'patch', id: siteId, extensions: { custom: { retained: true } } },
        ] });
        field('map', 'mapEvolutionBacklogBySite', {
            ...state.getComponent('campaign', chat.chatId, 'map').value.mapEvolutionBacklogBySite,
            'Another.site': [{ summary: 'Keep this unrelated site memory.' }],
        });
        const envelope = (action, mutationId) => {
            const view = state.listEvolutionHistory(chat.chatId);
            return { chatId: chat.chatId, ...view.history[0], expectedRevisions: view.expectedRevisions, action, mutationId };
        };
        const undo = envelope('undo', 'undo-evolution');
        state.testHooks.beforeCommit = () => { throw new Error('undo fault'); };
        expect(() => state.changeEvolutionHistory(undo, lore)).toThrow('undo fault');
        delete state.testHooks.beforeCommit;
        expect(JSON.stringify(lore.getMap(siteId).document)).toContain('A ration notice.');
        expect(state.listEvolutionHistory(chat.chatId).history[0].undone).toBe(false);
        const undone = state.changeEvolutionHistory(undo, lore);
        expect(state.changeEvolutionHistory(undo, lore)).toEqual(undone);
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toBe(priorMemo);
        const entry = lore.readEntries([siteId])[0].entry;
        expect(entry.content).not.toContain('A ration notice.');
        expect(entry.content).toContain('An unrelated annotation.');
        expect(entry.extensions.custom).toEqual({ retained: true });
        expect(state.getComponent('campaign', chat.chatId, 'map').value.mapEvolutionBacklogBySite['Another.site'])
            .toEqual([{ summary: 'Keep this unrelated site memory.' }]);
        close(); open();
        expect(state.listEvolutionHistory(chat.chatId).history[0].undone).toBe(true);
        state.changeEvolutionHistory(envelope('redo', 'redo-evolution'), lore);
        expect(JSON.stringify(lore.getMap(siteId).document)).toContain('A ration notice.');
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('02:00 PM');
        expect(chats.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
    });

    test('simulation ticks share one undo group and a new pass discards its redo tail', async () => {
        const historyGroupId = crypto.randomUUID();
        for (let index = 0; index < 2; index++) {
            chats.queueEvolutionTask({ ...request({ advanceMinutes: 480, historyGroupId }), mutationId: `tick-${index}` });
            await worker().waitForIdle();
        }
        let view = state.listEvolutionHistory(chat.chatId);
        expect(view.history).toHaveLength(1);
        expect(view.history[0].id).toBe(historyGroupId);
        const tickIds = simulationTimeline(state, chat.chatId).map(tick => tick.id);
        expect(new Set(tickIds).size).toBe(2);
        const [first, latest] = simulationTimeline(state, chat.chatId);
        expect(first.activity.legs).toEqual([]);
        expect(first.activity.events).toEqual(expect.arrayContaining([expect.objectContaining({
            kind: 'changed', name: 'Square', site: expect.objectContaining({ id: siteId }),
        })]));
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('10:00 PM');
        state.changeEvolutionHistory({ chatId: chat.chatId, ...view.history[0], expectedRevisions: view.expectedRevisions,
            action: 'undo', mutationId: 'undo-group' }, lore);
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('06:00 AM');
        expect(JSON.stringify(lore.getMap(siteId).document)).not.toContain('A ration notice.');
        expect(simulationTimeline(state, chat.chatId)).toHaveLength(0);
        view = state.listEvolutionHistory(chat.chatId);
        state.changeEvolutionHistory({ chatId: chat.chatId, ...view.history[0], expectedRevisions: view.expectedRevisions,
            action: 'redo', mutationId: 'redo-group' }, lore);
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('10:00 PM');
        expect(simulationTimeline(state, chat.chatId).map(tick => tick.id)).toEqual(tickIds);
        const restored = simulationTimeline(state, chat.chatId);
        expect(restored[0].activity).toMatchObject(first.activity);
        expect(restored[1].activity).toMatchObject(latest.activity);
        view = state.listEvolutionHistory(chat.chatId);
        state.changeEvolutionHistory({ chatId: chat.chatId, ...view.history[0], expectedRevisions: view.expectedRevisions,
            action: 'undo', mutationId: 'undo-group-again' }, lore);
        chats.queueEvolutionTask({ ...request({ advanceMinutes: 60 }), mutationId: 'new-pass-after-undo' });
        await worker().waitForIdle();
        expect(state.listEvolutionHistory(chat.chatId).history).toHaveLength(1);
        expect(state.listEvolutionHistory(chat.chatId).history[0].id).not.toBe(historyGroupId);
        expect(simulationTimeline(state, chat.chatId).some(tick => tickIds.includes(tick.id))).toBe(false);
    });

    test('retains at most five Evolution passes per campaign', async () => {
        for (let index = 0; index < 7; index++) {
            chats.queueEvolutionTask({ ...request({ advanceMinutes: 60 }), mutationId: `bounded-pass-${index}` });
            await worker().waitForIdle();
        }
        expect(state.listEvolutionHistory(chat.chatId).history).toHaveLength(5);
        const timeline = simulationTimeline(state, chat.chatId);
        expect(timeline).toHaveLength(7);
        expect(timeline.every(tick => tick.activity?.version === 1)).toBe(true);
        expect(state.database.prepare('SELECT sum(raw_bytes + length(compressed_payload)) AS bytes FROM multihog_evolution_history').get().bytes)
            .toBeLessThanOrEqual(16 * 1024 * 1024);
    });

    test('history quota counts inflated data and skips oversized undo payloads', () => {
        const chunk = 'x'.repeat(2 * 1024 * 1024);
        const writes = [{ component: 'tracker', operations: [{ type: 'set', path: 'currentMemo', value: `${chunk}after` }] }];
        const fake = { database: state.database, getComponent: (_scope, _chatId, component) => ({
            value: component === 'campaign-config' ? {} : { currentMemo: `${chunk}after` },
        }) };
        const before = { scopeId: chat.chatId, maps: [], components: [
            { component: 'tracker', path: 'currentMemo', leaf: { present: true, value: `${chunk}before` } },
        ] };
        for (let index = 0; index < 5; index++) recordEvolutionHistory(fake, {
            id: `quota-${index}`, chatId: chat.chatId, writes, before, now: index,
        });
        const quota = state.database.prepare('SELECT count(*) AS count, sum(raw_bytes + length(compressed_payload)) AS bytes FROM multihog_evolution_history').get();
        expect(quota.count).toBeLessThan(5);
        expect(quota.bytes).toBeLessThanOrEqual(16 * 1024 * 1024);
        const huge = { ...before, components: [{ ...before.components[0],
            leaf: { present: true, value: 'x'.repeat(16 * 1024 * 1024) } }] };
        expect(recordEvolutionHistory(fake, { id: 'too-large', chatId: chat.chatId, writes, before: huge, now: 9 })).toBe(false);
        expect(state.listEvolutionHistory(chat.chatId).history.some(row => row.id === 'too-large')).toBe(false);
    });

    test('Evolution undo fails closed for an affected hand edit or corrupted history', async () => {
        chats.queueEvolutionTask(request({ advanceMinutes: 480 })); await worker().waitForIdle();
        const view = state.listEvolutionHistory(chat.chatId);
        const input = { chatId: chat.chatId, ...view.history[0], expectedRevisions: view.expectedRevisions,
            action: 'undo', mutationId: 'conflicting-undo' };
        const original = state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo;
        field('tracker', 'currentMemo', `${original}\nHand edit`);
        input.expectedRevisions = state.listEvolutionHistory(chat.chatId).expectedRevisions;
        expect(() => state.changeEvolutionHistory(input, lore)).toThrow(expect.objectContaining({ code: 'HISTORY_CONFLICT' }));
        expect(JSON.stringify(lore.getMap(siteId).document)).toContain('A ration notice.');
        field('tracker', 'currentMemo', original);
        state.database.prepare('UPDATE multihog_evolution_history SET compressed_payload = ? WHERE id = ?')
            .run(Buffer.from('corrupt history'), input.id);
        input.expectedRevisions = state.listEvolutionHistory(chat.chatId).expectedRevisions;
        expect(() => state.changeEvolutionHistory(input, lore)).toThrow(expect.objectContaining({ code: 'HISTORY_CORRUPT' }));
    });

    test('an intervening lore edit or injected commit fault leaves clocks, maps, undo and job together', async () => {
        const queued = chats.queueEvolutionTask(request());
        const job = state.claimNextJob({ kinds: ['map-evolution'] });
        const before = lore.getBook('Human readable atlas');
        const clock = state.getComponent('campaign', chat.chatId, 'scheduler');
        const args = { repository: state, chats, lore, directories, job, readSecret: () => 'fixture-secret', provider: provider() };
        state.testHooks.beforeCommit = () => { throw new Error('injected map commit'); };
        await expect(executeMapEvolutionJob(args)).rejects.toThrow('injected map commit');
        delete state.testHooks.beforeCommit;
        expect(lore.getBook('Human readable atlas')).toEqual(before);
        expect(state.getComponent('campaign', chat.chatId, 'scheduler')).toEqual(clock);
        expect(lore.listHistory(chat.chatId)).toHaveLength(0);
        args.provider = { async *dispatch() {
            lore.commitEntries({ scopeId: chat.chatId, mutationId: 'hand-edit', operations: [{ op: 'append', id: siteId, content: 'User annotation.' }] });
            yield { type: 'delta', text: JSON.stringify(transaction) };
        } };
        await expect(executeMapEvolutionJob(args)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        expect(lore.readEntries([siteId])[0].entry.content).toContain('User annotation.');
        expect(JSON.stringify(lore.getMap(siteId).document)).not.toContain('A ration notice.');
        expect(state.getComponent('campaign', chat.chatId, 'scheduler')).toEqual(clock);
        expect(state.getGenerationRun(queued.runId).jobs[0].status).toBe('running');
    });

    test('corrupted-primary recovery restores the acknowledged manual result and effects', async () => {
        await maintainRecoveryBases(chats);
        const queued = chats.queueEvolutionTask(request({ advanceMinutes: 480 }));
        await worker().waitForIdle();
        close();
        fs.writeFileSync(path.join(directories.root, 'user-state.sqlite3'), 'corrupt disposable manual map database');
        recoverUserStateDatabase(directories); open();
        expect(state.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(chats.queueEvolutionTask(request({ advanceMinutes: 480 })).runId).toBe(queued.runId);
        expect(JSON.stringify(lore.getMap(siteId).document)).toContain('A ration notice.');
        expect(state.getComponent('campaign', chat.chatId, 'scheduler').value.mapEvolutionLastFiredBySite[siteId]).toContain('02:00 PM');
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('02:00 PM');
        const history = state.listEvolutionHistory(chat.chatId);
        expect(history.history).toHaveLength(1);
        state.changeEvolutionHistory({ chatId: chat.chatId, ...history.history[0], expectedRevisions: history.expectedRevisions,
            action: 'undo', mutationId: 'recovered-undo' }, lore);
        expect(state.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('06:00 AM');
        expect(JSON.stringify(lore.getMap(siteId).document)).not.toContain('A ration notice.');
        expect(chats.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
        expect(chats.database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    test('invalid map output receives bounded corrections without committing a partial pass', async () => {
        const queued = chats.queueEvolutionTask(request({ instruction: 'Add a notice.' }));
        const prompts = [];
        await new GenerationCoordinator(state, { chats, lore, directories, readSecret: () => 'fixture-secret',
            provider: { async *dispatch(input) {
                prompts.push(input.messages[1].content);
                expect(JSON.stringify(lore.getMap(siteId).document)).not.toContain('A ration notice.');
                yield { type: 'delta', text: prompts.length === 1 ? 'Invalid JSON.' : JSON.stringify(transaction) };
            } } }).waitForIdle();
        expect(prompts).toHaveLength(2);
        expect(prompts[1]).toContain('CORRECTION PASS 1');
        expect(prompts.join('')).not.toContain('CURVEBALL FOR THIS WINDOW');
        expect(state.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(JSON.stringify(lore.getMap(siteId).document)).toContain('A ration notice.');
    });

    test('replays one rejection, one correction tool error, and an atomic final Evolution commit', async () => {
        field('global-config', 'mapEvolutionCompressEnabled', false);
        field('map', 'mapEvolutionThreadsBySite', { [siteId]: [{
            id: 'prior:nave', at: 'Day 1, 08:05', status: 'open', op: 'SET_AREA', subjectId: 'nave',
            cause: 'The party stepped through the great doors into the Entrance Hall.',
        }] });
        const initial = {
            operation_id: 'evo-basilica-d1-0810',
            operations: [
                { op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'nave', thread_status: 'resolved',
                    cause: 'The party stepped into the Entrance Hall and back out onto the landing; the arrival observation is spent.' },
                { op: 'ADD_ASSET', evidence: 'EVOLVED', name: 'Custodian Aldric', kind: 'CREATURE', location: 'vestry',
                    state: 'ACTIVE', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                    detail: 'An aging custodian bracing a settled timber in the guard room; the creaking heard from the nave is his work.',
                    cause: 'The basilica custodians maintain it; the guard room timber has been settling and creaking, so the morning round includes bracing it.',
                    thread_status: 'open' },
            ],
        };
        const final = {
            ...initial,
            operations: [
                { op: 'SET_AREA', evidence: 'EVOLVED', area_id: 'nave', geometry_append: [], thread_status: 'resolved',
                    cause: initial.operations[0].cause },
                initial.operations[1],
            ],
        };
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'evolution-contract-map', operations: [{
            op: 'setMap', id: siteId,
            document: {
                version: 3, site: 'Old Ward', kind: 'INTERIOR',
                areas: [
                    { id: 'nave', name: 'Entrance Hall', knowledge: 'VISITED', geometry: ['Nave geometry.'], connections: [] },
                    { id: 'vestry', name: 'Guard Room', knowledge: 'UNREVEALED', geometry: [], connections: [] },
                    { id: 'hell-stair', name: 'Reliquary Stair', knowledge: 'UNREVEALED', geometry: [], connections: [] },
                ],
                assets: [{ id: 'fissure-gateway', kind: 'SUBDUNGEON', name: 'Buried Ossuary', location: 'hell-stair',
                    state: 'ACTIVE', knowledge: 'UNREVEALED', detail: 'The stairs descend.' }],
            },
        }] });
        const documentBefore = structuredClone(lore.getMap(siteId).document);
        const mapComponentBefore = structuredClone(state.getComponent('campaign', chat.chatId, 'map').value);
        const queued = chats.queueEvolutionTask({ ...request({ lookback: 0 }), mutationId: 'evolution-contract-replay' });
        const job = state.claimNextJob({ kinds: ['map-evolution'] });
        const calls = [];
        const run = await executeMapEvolutionJob({
            repository: state, chats, lore, job, directories, readSecret: () => 'fixture-secret',
            provider: { async *dispatch(input) {
                calls.push({ messages: input.messages.map(message => ({ ...message })), tools: input.tools || [] });
                expect(lore.getMap(siteId).document).toEqual(documentBefore);
                expect(state.getComponent('campaign', chat.chatId, 'map').value).toEqual(mapComponentBefore);
                if (calls.length === 1) {
                    yield { type: 'delta', text: JSON.stringify(initial) };
                    return;
                }
                if (calls.length === 2) {
                    yield { type: 'tool_call', id: 'call-empty', name: 'ResolveClash', arguments: JSON.stringify({ clashes: [] }) };
                    return;
                }
                yield { type: 'delta', text: JSON.stringify(final) };
            } },
        });
        expect(calls).toHaveLength(3);
        const outerCorrections = calls.filter(call => call.messages.at(-1)?.role === 'user'
            && /^CORRECTION PASS \d+/.test(String(call.messages.at(-1).content || '')));
        expect(outerCorrections).toHaveLength(1);
        const correction = calls[1].messages.at(-1);
        expect(correction.role).toBe('user');
        expect(correction.content).toContain('CORRECTION PASS 1');
        expect(correction.content).toContain('ASSET_NOT_FOUND');
        expect(correction.content).toContain('map.operations[0].asset_id');
        expect(correction.content).toContain('fissure-gateway');
        const toolError = calls[2].messages.at(-1);
        expect(toolError.role).toBe('tool');
        expect(toolError.content).toContain('must be an array of 1 to 6 clash objects');
        expect(calls[2].messages.some(message => message.role === 'user'
            && String(message.content).includes('CORRECTION PASS 2'))).toBe(false);
        const storedJob = run.jobs.find(row => row.id === job.id);
        expect(storedJob).toMatchObject({ status: 'succeeded', attempts: 1, nextAttemptAt: null });
        expect(storedJob.output.changed).toBe(true);
        expect(storedJob.output.sites[0]).toMatchObject({ changed: true, operationId: 'evo-basilica-d1-0810' });
        expect(state.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(state.getGenerationRun(queued.runId).jobs.filter(row => row.kind === 'map-evolution')).toHaveLength(1);
        expect(state.getGenerationRun(queued.runId).jobs.filter(row => row.kind === 'map-evolution'
            && row.status === 'waiting_retry')).toHaveLength(0);
        const stored = lore.getMap(siteId);
        expect(stored.document.areas.find(area => area.id === 'nave').geometry).toEqual(['Nave geometry.']);
        expect(stored.document.assets).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'fissure-gateway' }),
            expect.objectContaining({ name: 'Custodian Aldric', location: 'vestry', knowledge: 'UNREVEALED' }),
        ]));
        expect(stored.operationIds).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'evo-basilica-d1-0810' }),
        ]));
    });

    test('the player bubble is enforced by validation, not merely by prompt instructions', async () => {
        const message = chats.getChat(chat.chatId).messages[0];
        const updated = chats.commitChat({ chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'enter-square', operations: [{ type: 'message.replace', messageId: message.message_id,
                payload: { ...message, mes: '(Location: Old Ward :: Square)' } }] });
        chat = { ...chat, ...updated };
        chats.queueEvolutionTask(request());
        const job = state.claimNextJob({ kinds: ['map-evolution'] });
        await expect(executeMapEvolutionJob({ repository: state, chats, lore, directories, job,
            readSecret: () => 'fixture-secret', provider: provider() })).rejects.toMatchObject({ code: 'PLAYER_BUBBLE_FROZEN' });
        expect(JSON.stringify(lore.getMap(siteId).document)).not.toContain('A ration notice.');
        expect(state.getComponent('campaign', chat.chatId, 'scheduler').value.mapEvolutionLastFiredBySite).toBeUndefined();
    });

    test('background World Evolution skips frozen-area operations without blocking play', async () => {
        field('global-config', 'mapEvolutionEnabled', true);
        field('global-config', 'routerEnabled', true);
        field('global-config', 'mapEvolutionIntervalHours', 1);
        field('scheduler', 'mapEvolutionTickScope', 'all');
        field('scheduler', 'mapEvolutionLastFiredBySite', { [siteId]: 'Day 1, 08:00' });
        field('tracker', 'currentMemo', '[TIME]\nDay 1, 12:00\n[/TIME]');
        // Add a second non-frozen area before queuing so sibling ops can commit cleanly.
        const fresh = lore.getMap(siteId);
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'add-gate-area', operations: [{
            op: 'setMap', id: siteId,
            document: { ...fresh.document, areas: [...fresh.document.areas, { id: 'gate', name: 'Gate', knowledge: 'UNKNOWN', geometry: [], connections: [] }] },
        }] });
        const message = chats.getChat(chat.chatId).messages[0];
        const updated = chats.commitChat({ chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'enter-square-bg', operations: [{ type: 'message.replace', messageId: message.message_id,
                payload: { ...message, mes: '(Location: Old Ward :: Square)' } }] });
        chat = { ...chat, ...updated };
        const profile = state.saveGenerationProfile({ name: 'Bg Evo', provider: 'openai', config: { model: 'fixture' },
            secretRefs: { apiKey: 'api_key_openai' }, expectedRevision: 0, mutationId: 'bg-evo-profile' });
        const queued = chats.queueGeneration({ chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'bg-evo-turn', profileId: profile.id, userMessage: { is_user: true, mes: 'Wait in the square.' } });
        const pre = state.claimNextJob({ kinds: ['pre-prompt-context'] });
        state.completeJob({ jobId: pre.id, leaseToken: pre.leaseToken });
        new GenerationCoordinator(state).runOnce();
        const narrator = state.claimNextJob({ kinds: ['narrator'] });
        chats.finalizeGeneration({ runId: queued.runId, jobId: narrator.id, leaseToken: narrator.leaseToken,
            mutationId: 'bg-evo-narrator', payload: { name: 'Narrator', is_user: false, mes: 'Quiet noon.\n(Location: Old Ward :: Square)' } });
        let dep;
        while ((dep = state.claimNextJob({ kinds: ['map-and-relationships', 'keyword-activation', 'state-tracker', 'combat-rng'] }))) {
            state.completeJob({ jobId: dep.id, leaseToken: dep.leaseToken });
        }
        const mixedTx = {
            operation_id: 'evo-mixed-bubble',
            operations: [
                { op: 'ADD_ASSET', evidence: 'EVOLVED', name: 'Frozen notice.', kind: 'OBJECT', location: 'square',
                    state: 'ACTIVE', knowledge: 'UNREVEALED', cause: 'Should be skipped.' },
                { op: 'ADD_ASSET', evidence: 'EVOLVED', name: 'Gate lantern.', kind: 'OBJECT', location: 'gate',
                    state: 'ACTIVE', knowledge: 'UNREVEALED', cause: 'Lit at the gate.' },
            ],
        };
        const job = state.claimNextJob({ kinds: ['map-evolution'] });
        let calls = 0;
        await executeMapEvolutionJob({ repository: state, chats, lore, directories, job, readSecret: () => 'fixture-secret',
            provider: { async *dispatch() { calls++; yield { type: 'delta', text: JSON.stringify(mixedTx) }; } } });
        expect(calls).toBe(1);
        const doc = JSON.stringify(lore.getMap(siteId).document);
        expect(doc).not.toContain('Frozen notice.');
        expect(doc).toContain('Gate lantern.');
        const storedJob = state.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id);
        expect(storedJob.status).toBe('succeeded');
        expect(storedJob.output.sites[0].skippedFrozen).toEqual([
            { op: 'ADD_ASSET', frozenAreaId: 'square', field: 'location' },
        ]);
    });

    test('scoped report outcomes, causal memory and compression commit with the map', async () => {
        field('global-config', 'mapEvolutionCompressThreshold', 500);
        const openThread = { id: 'open:1', at: 'Day 1, 08:00', status: 'open', op: 'SET_ASSET',
            subjectId: 'gate', cause: 'The gate is still barred.' };
        field('map', 'mapEvolutionThreadsBySite', { [siteId]: [openThread, ...Array.from({ length: 12 }, (_, index) => ({
            id: `closed:${index}`, at: 'Day 1, 09:00', status: 'resolved', op: 'MOVE_ASSET', subjectId: `patrol-${index}`,
            cause: 'The patrol returned to its usual route. '.repeat(100),
        }))] });
        lore.replaceBook('Pressure records', { entries: { 0: { uid: 0, comment: 'Rationing', key: [],
            content: '## Old Ward\nNew rationing pressure.', extensions: { rpgCategory: 'WORLD', [WORLD_REPORT_METADATA_KEY]: {
                reportId: 'world-pressure-1', periodLabel: 'Day 2', selectedLocations: ['Old Ward'],
            } } } } }, { scopeId: chat.chatId });
        const queued = chats.queueEvolutionTask(request());
        const purposes = [];
        const prompts = [];
        await new GenerationCoordinator(state, { chats, lore, directories, readSecret: () => 'fixture-secret',
            provider: { async *dispatch(input) {
                purposes.push(input.purpose);
                const compress = input.purpose === 'map-evolution-compress';
                prompts.push(input.messages[1].content);
                yield { type: 'delta', text: JSON.stringify(compress ? { digests: [{ at: 'Day 1', summary: 'Patrols settled.' }] }
                    : { ...transaction, report_outcomes: [{ report_id: 'world-pressure-1', status: 'materialized' }] }) };
            } } }).waitForIdle();
        expect(purposes).toEqual(['map-evolution', 'map-evolution-compress']);
        expect(prompts[0]).toContain('New rationing pressure.');
        expect(prompts[0]).toContain('The gate is still barred.');
        expect(prompts[1]).toContain('OPEN THREADS — keep these verbatim');
        expect(state.getGenerationRun(queued.runId).status).toBe('finalized');
        const memory = state.getComponent('campaign', chat.chatId, 'map').value;
        expect(memory.mapEvolutionThreadsBySite[siteId]).toEqual(expect.arrayContaining([
            expect.objectContaining(openThread), expect.objectContaining({ compressed: true, summary: 'Patrols settled.' }),
        ]));
        expect(memory.mapEvolutionWorldReportApplications[siteId]['world-pressure-1'].status).toBe('materialized');
        expect(JSON.stringify(lore.getMap(siteId).document)).toContain('A ration notice.');
    });

    test('applies configured curveball weights and rejects invalid curveball settings', async () => {
        expect(() => field('campaign-config', 'mapEvolutionCurveballs',
            { enabled: true, meanHours: 96, weights: [50, 50, 1, 0, 0, 0, 0] })).toThrow(/weights totaling 100%/i);

        field('campaign-config', 'mapEvolutionCurveballs',
            { enabled: true, meanHours: 0.01, weights: [0, 0, 0, 0, 0, 0, 100] });
        const prompts = [];
        chats.queueEvolutionTask(request({ advanceMinutes: 480 }));
        await new GenerationCoordinator(state, { chats, lore, directories, readSecret: () => 'fixture-secret',
            provider: { async *dispatch(input) {
                prompts.push(input.messages[1].content);
                yield { type: 'delta', text: JSON.stringify(transaction) };
            } } }).waitForIdle();
        const trace = state.getComponent('campaign', chat.chatId, 'map').value.mapEvolutionBacklogBySite[siteId].at(-1).rolls;
        expect(trace).toHaveLength(1);
        expect(trace[0].category).toBe('Major disruption');
        expect(prompts[0]).toContain('CURVEBALL FOR THIS WINDOW');
        expect(prompts[0]).toContain('Major disruption');

        field('campaign-config', 'mapEvolutionCurveballs',
            { enabled: false, meanHours: 96, weights: [25, 20, 20, 15, 10, 5, 5] });
        const disabledPrompts = [];
        chats.queueEvolutionTask({ ...request({ advanceMinutes: 480 }), mutationId: 'manual-map-disabled' });
        await new GenerationCoordinator(state, { chats, lore, directories, readSecret: () => 'fixture-secret',
            provider: { async *dispatch(input) {
                disabledPrompts.push(input.messages[1].content);
                yield { type: 'delta', text: JSON.stringify({ ...transaction, operation_id: 'op-disabled' }) };
            } } }).waitForIdle();
        expect(disabledPrompts[0]).not.toContain('CURVEBALL FOR THIS WINDOW');
        expect(state.getComponent('campaign', chat.chatId, 'map').value.mapEvolutionBacklogBySite[siteId].at(-1).rolls).toHaveLength(1);
    });

    test('clash casualties reconciled after a noop response mark the site changed and queue Location Overview review', async () => {
        lore.replaceBook('Clash atlas', { entries: {} }, { scopeId: chat.chatId });
        const { created: [village] } = lore.commitEntries({
            scopeId: chat.chatId, mutationId: 'clash-noop-seed',
            operations: [{
                op: 'create', category: 'LOC', book: 'Clash atlas', label: 'Millbrook',
                keys: ['Millbrook'], fields: { Overview: 'A quiet farming village.' },
                extensions: { locationTier: 'T2' },
                map: { document: {
                    version: 3, site: 'Millbrook', kind: 'SETTLEMENT',
                    areas: [{ id: 'gate', name: 'North Gate', knowledge: 'KNOWN', geometry: ['Timber gate.'], connections: [] }],
                    assets: [
                        { id: 'raiders', kind: 'GROUP', name: 'Goblin raiders', location: 'gate', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, detail: 'Attacking.' },
                        { id: 'militia', kind: 'GROUP', name: 'Village militia', location: 'gate', state: 'ALERT', knowledge: 'KNOWN', count: 6, detail: 'Defending.' },
                    ],
                } },
            }],
        });
        siteId = village.id;
        const queued = chats.queueEvolutionTask({ ...request({ lookback: 0 }), mutationId: 'clash-noop-job' });
        const job = state.claimNextJob({ kinds: ['map-evolution'] });
        let step = 0;
        const run = await executeMapEvolutionJob({
            repository: state, chats, lore, job, directories, readSecret: () => 'fixture',
            testHooks: { rollClashDie: sides => (sides === 6 ? 3 : 1) },
            provider: { async *dispatch() {
                step++;
                if (step === 1) {
                    yield {
                        type: 'tool_call', id: 'call-1', name: 'ResolveClash',
                        arguments: JSON.stringify({
                            clashes: [{
                                attacker_ids: ['raiders'], defender_ids: ['militia'],
                                attacker_quality: 'irregular', defender_quality: 'trained',
                                fortification: 'light', tactical_edge: 'even', engagement: 'desperate',
                                objective: 'break the north gate',
                            }],
                        }),
                    };
                    return;
                }
                yield { type: 'delta', text: JSON.stringify({ noop: true }) };
            } },
        });
        const evoJob = run.jobs.find(row => row.id === job.id);
        expect(evoJob.status).toBe('succeeded');
        expect(evoJob.output.changed).toBe(true);
        expect(evoJob.output.sites[0].changed).toBe(true);
        const afterDoc = lore.getMap(siteId).document;
        expect(afterDoc.assets.find(a => a.id === 'raiders').state).toBe('DEAD');
        expect(afterDoc.assets.find(a => a.id === 'militia').state).toBe('DEAD');

        const mapValue = state.getComponent('campaign', chat.chatId, 'map').value;
        const backlog = mapValue.mapEvolutionBacklogBySite[siteId];
        expect(backlog.at(-1).kind).toBe('commit');
        expect(backlog.at(-1).summary).not.toBe('No material map change was committed.');
        expect(mapValue.mapEvolutionThreadsBySite[siteId]).toEqual(expect.arrayContaining([
            expect.objectContaining({ subjectId: 'raiders', status: 'resolved' }),
            expect.objectContaining({ subjectId: 'militia', status: 'resolved' }),
        ]));

        const review = state.claimNextJob({ kinds: ['lorebook-agent'] });
        expect(review?.payload?.locationReview?.sourceId).toBe(job.id);
        const changedIds = review.payload.locationReview.changes.flatMap(change => change.deltas.map(delta => delta.id));
        expect(changedIds).toEqual(expect.arrayContaining(['raiders', 'militia']));
        expect(chats.queueEvolutionTask({ ...request({ lookback: 0 }), mutationId: 'clash-noop-job' }).runId).toBe(queued.runId);
    });

    test.each(['scope', 'book'])('noop completion rejects concurrent %s edits without advancing watermarks', async kind => {
        const queued = chats.queueEvolutionTask({ ...request({ lookback: 0 }), mutationId: `noop-race-${kind}` });
        const job = state.claimNextJob({ kinds: ['map-evolution'] });
        const schedulerBefore = state.getComponent('campaign', chat.chatId, 'scheduler');
        const mapBefore = state.getComponent('campaign', chat.chatId, 'map');
        let mutatedState;
        const raceProvider = { async *dispatch() {
            if (kind === 'scope') {
                const scope = lore.getScopeState(chat.chatId);
                lore.saveScopeState({
                    scopeId: chat.chatId, mutationId: `concurrent-scope-${kind}`, expectedRevision: scope.revision,
                    state: { ...scope.value, pinnedRouterKeys: [siteId] },
                });
                mutatedState = lore.getScopeState(chat.chatId);
            } else {
                const bookName = lore.getMap(siteId).book;
                const book = lore.getBook(bookName);
                const firstKey = Object.keys(book.entries)[0];
                book.entries[firstKey].comment += ' (edited)';
                lore.replaceBook(bookName, book, { expectedRevision: lore.getBookRevision(bookName) });
                mutatedState = lore.getBook(bookName);
            }
            yield { type: 'delta', text: JSON.stringify({ noop: true }) };
        } };
        await expect(executeMapEvolutionJob({
            repository: state, chats, lore, job, directories, readSecret: () => 'fixture', provider: raceProvider,
        })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });

        const actual = kind === 'scope' ? lore.getScopeState(chat.chatId) : lore.getBook(lore.getMap(siteId).book);
        expect(actual).toEqual(mutatedState);
        expect(state.getComponent('campaign', chat.chatId, 'scheduler')).toEqual(schedulerBefore);
        expect(state.getComponent('campaign', chat.chatId, 'map')).toEqual(mapBefore);
        expect(state.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id).status).toBe('running');
    });

    test('compression clips oversized provider timestamps before persisting threads', async () => {
        field('global-config', 'mapEvolutionCompressThreshold', 500);
        const hugeAt = 'A'.repeat(1024 * 1024);
        const seededArcs = Array.from({ length: 6 }, (_, index) => ({
            id: `digest:l0:${index}:old`, at: `Day ${index + 1}`, status: 'transformed', op: 'DIGEST',
            subjectId: '', actor: '', cause: `Arc ${index}.`, summary: `Arc ${index} summary.`,
            compressed: true, layer: 0,
        }));
        const closed = Array.from({ length: 12 }, (_, index) => ({
            id: `closed:${index}`, at: 'Day 1, 09:00', status: 'resolved', op: 'MOVE_ASSET',
            subjectId: `patrol-${index}`, cause: 'The patrol returned to its usual route. '.repeat(100),
        }));
        field('map', 'mapEvolutionThreadsBySite', { [siteId]: [...seededArcs, ...closed] });
        const queued = chats.queueEvolutionTask({ ...request({ lookback: 0 }), mutationId: 'compress-huge-at' });
        await new GenerationCoordinator(state, {
            chats, lore, directories, readSecret: () => 'fixture-secret',
            provider: { async *dispatch(input) {
                if (input.purpose === 'map-evolution-compress') {
                    yield { type: 'delta', text: JSON.stringify({
                        digests: [{ at: hugeAt, summary: 'Patrols settled.' }],
                        era_digests: [{ at: hugeAt, summary: 'An entire era settled.' }],
                    }) };
                    return;
                }
                yield { type: 'delta', text: JSON.stringify(transaction) };
            } },
        }).waitForIdle();
        expect(state.getGenerationRun(queued.runId).status).toBe('finalized');
        const threads = state.getComponent('campaign', chat.chatId, 'map').value.mapEvolutionThreadsBySite[siteId];
        const serialized = JSON.stringify(threads);
        expect(serialized.length).toBeLessThan(10_000);
        for (const entry of threads.filter(item => item.compressed)) {
            expect(entry.at.length).toBeLessThanOrEqual(120);
        }
    });
});
