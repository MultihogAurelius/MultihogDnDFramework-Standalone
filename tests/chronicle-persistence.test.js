import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { WorldSimulationRuntime } from '../src/multihog/world-simulation.js';
import { createBlankWorldLibrary } from '../src/multihog/world-library-create.js';
import { exportIndependentWorld, importWorldLibrary } from '../src/multihog/world-library.js';
import { simulationTimeline } from '../src/multihog/simulation-timeline.js';
import { buildChronicleRequestBatches, countChronicleMessagesTokens, resolveTokenizerSpec } from '../src/multihog/chronicle-context.js';
import { pruneChronicleAccountsWithinTransaction } from '../src/multihog/chronicle-store.js';
import { createHash } from 'node:crypto';
import { replayable, simulationSchedule } from '../public/scripts/multihog/simulation-replay.js';

describe('Persistent Chronicles and budgeted historical context', () => {
    let root, directories, app, chats, lore, state, runtime, saved, profile, chat;

    function openRepositories() {
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        state = new MultihogRepository(root);
        runtime = new WorldSimulationRuntime({ database: state.database, repository: state, lore, app, userRoot: root });
    }

    function closeRepositories() {
        state?.close();
        chats?.close();
        lore?.close();
        app?.close();
        state = chats = lore = app = runtime = null;
    }

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicle-persist-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
        openRepositories();
        saved = importWorldLibrary(app, createBlankWorldLibrary({ title: 'Brine Coast', premise: 'A port town.' }), { mutationId: 'import-world' });
        chat = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'Campaign', messages: [], mutationId: 'create-chat' });
        profile = state.saveGenerationProfile({
            name: 'Chronicle Model', provider: 'openrouter', config: { model: 'gpt-4o-mini' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'create-profile',
        });
    });

    afterEach(() => {
        closeRepositories();
        fs.rmSync(root, { recursive: true, force: true });
    });

    function seedWorldTick(worldId, index, { events, start = index * 60, end = (index + 1) * 60, timeLabel = `Day 1, ${String(8 + index).padStart(2, '0')}:00` }) {
        const runId = `world-run-${index}`;
        const jobId = `world-job-${index}`;
        const now = Date.now() + index * 1000;
        const normalizedEvents = events.map((event, i) => ({ id: `${jobId}/${i + 1}`, ...event }));
        const activity = {
            version: 1, start, end, startLabel: `Day 1, ${String(7 + index).padStart(2, '0')}:00`, endLabel: timeLabel,
            events: normalizedEvents, legs: [], geometry: [], incomplete: false, jobId,
        };
        state.database.prepare(`INSERT INTO multihog_world_generation_runs(
            id, world_id, status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at, finalized_at
        ) VALUES (?, ?, 'finalized', '{}', ?, '{}', ?, ?, ?, ?)`).run(
            runId, worldId, JSON.stringify({ manualEvolution: { timeAdvance: { timeLabel } } }), `mut-wr-${index}`, now, now, now,
        );
        state.database.prepare(`INSERT INTO multihog_world_generation_jobs(
            id, run_id, world_id, kind, required, status, output_json, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, 'map-evolution', 1, 'succeeded', ?, ?, ?, ?)`).run(
            jobId, runId, worldId, JSON.stringify({ activity, timeLabel, changed: true }), now, now, now,
        );
        return { runId, jobId, activity };
    }

    function seedCampaignTick(chatId, index, { events, historyId = null, variantId = '', undone = 0, timeLabel = `Day 1, ${String(8 + index).padStart(2, '0')}:00` }) {
        const runId = `camp-run-${index}`;
        const jobId = `camp-job-${index}`;
        const now = Date.now() + index * 1000;
        const normalizedEvents = events.map((event, i) => ({ id: `${jobId}/${i + 1}`, ...event }));
        const activity = {
            version: 1, start: index * 60, end: (index + 1) * 60, endLabel: timeLabel,
            events: normalizedEvents, legs: [], geometry: [], incomplete: false,
            scopeId: chatId, jobId, ...(historyId ? { historyId } : {}), ...(variantId ? { variantId } : {}), ...(undone ? { undone } : {}),
        };
        state.database.prepare(`INSERT INTO multihog_generation_runs(
            id, chat_id, status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at, finalized_at
        ) VALUES (?, ?, 'finalized', '{}', '{}', '{}', ?, ?, ?, ?)`).run(runId, chatId, `mut-cr-${index}`, now, now, now);
        state.database.prepare(`INSERT INTO multihog_generation_jobs(
            id, run_id, chat_id, kind, required, status, output_json, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, 'map-evolution', 1, 'succeeded', ?, ?, ?, ?)`).run(
            jobId, runId, chatId, JSON.stringify({ activity, timeLabel }), now, now, now,
        );
        return { runId, jobId, activity };
    }

    function makeCoordinator(handler) {
        const calls = [];
        const provider = {
            async *dispatch(req) {
                calls.push(req);
                const text = await handler(req, calls.length - 1);
                yield { type: 'delta', text };
                yield { type: 'done' };
            },
        };
        const coordinator = new GenerationCoordinator(state, {
            chats, directories, provider, readSecret: () => 'secret', pollIntervalMs: 1_000_000,
        });
        return { coordinator, calls };
    }

    test('saves independent world Chronicles, survives >5 ticks and server restart with zero provider calls, and keeps export clean', async () => {
        const sim = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'start-sim' });
        const ticks = [];
        for (let i = 0; i < 7; i++) {
            ticks.push(seedWorldTick(sim.worldId, i, {
                events: [{ kind: 'changed', name: `Gate ${i}`, site: { id: 'salt-port', label: 'Salt Port' },
                    fields: [{ field: 'detail', before: `State ${i}`, after: `State ${i + 1}` }] }],
            }));
        }

        const { coordinator, calls } = makeCoordinator(() => JSON.stringify({
            places: [{ key: 'p0', prose: 'The sluice crew finished repairs.', sources: [1],
                beats: [{ sources: [1], title: 'Gate work', caption: 'Crew adjusted the gate.', icon: 'hammer', effect: 'pulse' }] }],
        }));

        const targetTick = ticks[6];
        const queued = state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'q-world-6',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: targetTick.runId, jobId: targetTick.jobId } },
        });
        expect(queued.status).toBe('queued');
        coordinator.runOnce();
        await coordinator.waitForIdle();
        expect(calls).toHaveLength(1);

        // Prompt/profile change alone must NOT trigger a rewrite.
        state.saveGenerationProfile({
            id: profile.id, name: 'Chronicle Model v2', provider: 'openrouter', config: { model: 'gpt-4o' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: profile.revision, mutationId: 'update-profile',
        });

        // Simulate full server restart against the same SQLite DB file.
        closeRepositories();
        openRepositories();

        const timeline = runtime.timeline(sim.worldId, { includePayload: false });
        const restored = timeline.find(item => item.id === targetTick.runId);
        expect(restored.chronicles).toHaveLength(1);
        expect(restored.chronicles[0].payload.places[0]).toMatchObject({
            placeKey: 'site/salt-port',
            prose: 'The sluice crew finished repairs.',
            sourceEventIds: [`${targetTick.jobId}/1`],
        });
        expect(restored.chronicles[0].payload.cues[0]).toMatchObject({
            title: 'Gate work',
            eventIds: [`${targetTick.jobId}/1`],
        });

        // Requesting again reuses saved account with zero provider calls.
        const updatedProfile = state.listGenerationProfiles().find(item => item.id === profile.id);
        const reused = state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: updatedProfile.id, expectedProfileRevision: updatedProfile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'q-world-6-reuse',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: targetTick.runId } },
        });
        expect(reused).toMatchObject({ reused: true, runId: null, status: 'succeeded' });
        expect(calls).toHaveLength(1);

        // Exporting the world never leaks Chronicle presentation data.
        const status = runtime.get(sim.worldId);
        const exported = exportIndependentWorld({
            app, repository: state, worldId: sim.worldId, title: 'Exported Clean', mutationId: 'exp-clean',
            expected: {
                worldRevision: status.revision, scopeRevision: status.scopeRevision,
                globalRevision: status.globalRevision, componentRevisions: status.componentRevisions,
                bookRevisions: status.bookRevisions,
            },
        });
        expect(JSON.stringify(exported.world)).not.toContain('The sluice crew finished repairs.');
    });

    test('deduplicates concurrent requests, prefers complete account when filtering, and preserves account on failed regeneration', async () => {
        const sim = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'start-dedup' });
        const tick = seedWorldTick(sim.worldId, 0, {
            events: [
                { kind: 'changed', name: 'Gate', site: { id: 'port', label: 'Salt Port' } },
                { kind: 'changed', name: 'Mill', site: { id: 'hamlet', label: 'Hamlet' } },
            ],
        });

        const first = state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'dedup-1',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId } },
        });
        const second = state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'dedup-2',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId, siteId: 'port' } },
        });
        expect(second).toMatchObject({ deduplicated: true, runId: first.runId });

        const { coordinator, calls } = makeCoordinator((req, idx) => {
            if (idx === 0) {
                return JSON.stringify({
                    places: [
                        { key: 'p0', prose: 'Complete port account.', sources: [1] },
                        { key: 'p1', prose: 'Complete hamlet account.', sources: [2] },
                    ],
                });
            }
            if (idx === 1) return 'not-valid-json';
            return JSON.stringify({
                places: [
                    { key: 'p0', prose: 'Regenerated port.', sources: [1] },
                    { key: 'p1', prose: 'Regenerated hamlet.', sources: [2] },
                ],
            });
        });
        coordinator.runOnce();
        await coordinator.waitForIdle();
        expect(calls).toHaveLength(1);

        // Filtered read reuses the complete account without inference.
        const filtered = state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'dedup-filtered',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId, siteId: 'port' } },
        });
        expect(filtered).toMatchObject({ reused: true, account: { isComplete: true, revision: 1 } });

        // Regeneration with stale revision fails with 409.
        expect(() => state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'regen-stale',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId, regenerate: true, expectedAccountRevision: 0 } },
        })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));

        // Failed regeneration leaves rev 1 intact.
        const regenFail = state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'regen-fail',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId, regenerate: true, expectedAccountRevision: 1 } },
        });
        coordinator.runOnce();
        await coordinator.waitForIdle();
        expect(state.getUtilityRun(regenFail.runId).status).toBe('waiting_retry');
        state.database.prepare('UPDATE multihog_utility_runs SET status = \'cancelled\', completed_at = ? WHERE id = ?').run(Date.now(), regenFail.runId);
        expect(runtime.timeline(sim.worldId)[0].chronicles[0]).toMatchObject({
            revision: 1,
            payload: { places: [expect.objectContaining({ prose: 'Complete port account.' }), expect.anything()] },
        });

        // Successful regeneration replaces at rev 2.
        const regenOk = state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'regen-ok',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId, regenerate: true, expectedAccountRevision: 1 } },
        });
        expect(regenOk.status).toBe('queued');
        coordinator.runOnce();
        await coordinator.waitForIdle();
        expect(runtime.timeline(sim.worldId)[0].chronicles[0]).toMatchObject({
            revision: 2,
            payload: { places: [expect.objectContaining({ prose: 'Regenerated port.' }), expect.anything()] },
        });
    });

    test('campaign undo/redo hides and restores accounts, invalidates dependent context, and cascades deletes', async () => {
        const tick1 = seedCampaignTick(chat.chatId, 0, {
            events: [{ kind: 'changed', name: 'Sluice', site: { id: 'port', label: 'Salt Port' } }],
        });
        const tick2 = seedCampaignTick(chat.chatId, 1, {
            events: [{ kind: 'changed', name: 'Sluice', site: { id: 'port', label: 'Salt Port' } }],
        });

        const { coordinator, calls } = makeCoordinator((req, idx) => JSON.stringify({
            places: [{ key: 'p0', prose: idx === 0 ? 'First sluice account.' : 'Second sluice account.', sources: [1] }],
        }));

        for (const tick of [tick1, tick2]) {
            state.queueUtilityRun({
                callerId: 'map-studio', purpose: 'Map Studio', scope: 'campaign',
                chatId: chat.chatId, expectedChatRevision: chat.revision,
                profileId: profile.id, expectedProfileRevision: profile.revision,
                expectedGlobalRevision: 0, expectedCampaignRevision: 0, tools: [], policy: {},
                mutationId: `camp-chr-${tick.jobId}`,
                intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                    target: { ownerKind: 'campaign', ownerId: chat.chatId, tickId: tick.jobId } },
            });
            coordinator.runOnce();
            await coordinator.waitForIdle();
        }
        expect(calls).toHaveLength(2);
        // Second request must have received first tick in background history.
        const secondUser = JSON.parse(calls[1].messages[1].content);
        expect(secondUser.records.history.priorAccounts).toHaveLength(1);
        expect(secondUser.records.history.committedFacts).toHaveLength(1);

        // Undo tick1: both tick1 AND dependent tick2's account become ineligible.
        state.database.prepare('UPDATE multihog_generation_jobs SET output_json = json_set(output_json, \'$.activity.undone\', 1) WHERE id = ?').run(tick1.jobId);
        const afterUndo = simulationTimeline(state, chat.chatId);
        expect(afterUndo.map(t => t.id)).toEqual([tick2.jobId]);
        expect(afterUndo[0].chronicles).toEqual([]);

        // Redo tick1: both saved accounts return with zero provider calls!
        state.database.prepare('UPDATE multihog_generation_jobs SET output_json = json_set(output_json, \'$.activity.undone\', 0) WHERE id = ?').run(tick1.jobId);
        const afterRedo = simulationTimeline(state, chat.chatId);
        expect(afterRedo.map(t => t.id)).toEqual([tick1.jobId, tick2.jobId]);
        expect(afterRedo[0].chronicles[0].payload.places[0].prose).toBe('First sluice account.');
        expect(afterRedo[1].chronicles[0].payload.places[0].prose).toBe('Second sluice account.');
        expect(calls).toHaveLength(2);

        // Deleting the chat cascades deletion of multihog_chronicle_accounts.
        state.database.prepare('DELETE FROM chat_owner_state WHERE current_chat_id = ?').run(chat.chatId);
        state.database.prepare('DELETE FROM chats WHERE id = ?').run(chat.chatId);
        expect(state.database.prepare('SELECT count(*) AS count FROM multihog_chronicle_accounts').get().count).toBe(0);
    });

    test('enforces 5k/10k/20k budgets, excludes future ticks, preserves Priority 1 > 2 > 3, and splits oversized current evidence', async () => {
        const longNote = 'The wagon wheel broke beside the brine culvert while guards counted salted barrels. '.repeat(25);
        const ticks = [];
        for (let i = 0; i < 12; i++) {
            ticks.push({
                tickId: `t-${i}`,
                evidenceRevision: `rev-${i}`,
                timeLabel: `Day ${i + 1}, 08:00`,
                activity: {
                    events: [
                        { id: `t-${i}/1`, kind: 'changed', name: 'Crew', entityId: i === 0 || i === 10 ? 'crew-a' : undefined,
                            site: { id: 'port', label: 'Salt Port' }, detail: `Step ${i}: ${longNote}` },
                        ...(i !== 10 ? [{ id: `t-${i}/2`, kind: 'changed', name: 'Guard', site: { id: 'other', label: 'Far Ridge' },
                            detail: `Unrelated ${i}: ${longNote}` }] : []),
                    ],
                    legs: [], geometry: [],
                },
            });
        }
        const savedAccountsByTickId = new Map();
        for (let i = 0; i < 12; i++) {
            savedAccountsByTickId.set(`t-${i}`, [{
                id: `acc-${i}`,
                isComplete: true,
                payload: {
                    places: [{
                        placeKey: 'site/port', location: 'Salt Port',
                        prose: `Prior account ${i}. ` + 'Old details about Salt Port. '.repeat(40),
                        sourceEventIds: [`t-${i}/1`],
                    }],
                },
            }]);
        }

        const systemPrompt = 'Write connected past-tense prose.';
        for (const budget of [5_000, 10_000, 20_000]) {
            const built = buildChronicleRequestBatches({
                systemPrompt,
                profile: { config: { model: 'custom-local-model' } },
                ticks,
                targetIndex: 10, // tick 11 is in the FUTURE and must be excluded!
                savedAccountsByTickId,
                inputTokenBudget: budget,
            });
            expect(built.batches).toHaveLength(1);
            expect(built.metadata.effectiveInputBudget).toBe(budget);
            expect(built.metadata.measuredInputTokens).toBeLessThanOrEqual(budget);
            const payload = JSON.parse(built.batches[0].userContent);
            // Current tick excludes unrelated site? No, targetIndex is complete tick 10.
            // History must exclude targetIndex (Step 10) AND future (Step 11) AND unrelated Far Ridge.
            const histJson = JSON.stringify(payload.records.history || {});
            expect(histJson).not.toContain('Step 10:');
            expect(histJson).not.toContain('Step 11:');
            expect(histJson).not.toContain('Prior account 10.');
            expect(histJson).not.toContain('Prior account 11.');
            expect(histJson).not.toContain('Unrelated ');
            // Verify chronological ordering of committedFacts.
            const times = (payload.records.history?.committedFacts || []).map(item => item.time);
            expect(times).toEqual([...times].sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])));
        }

        // Smaller model context window leaves headroom without output cap.
        const smallSpec = resolveTokenizerSpec({ config: { model: 'local-8b', contextLength: 4096 } }, 20_000);
        expect(smallSpec.effectiveInputBudget).toBe(3072);

        // Oversized single indivisible event group is reported in omittedGroups rather than silently dropped.
        const hugeTicks = [{
            tickId: 'huge', evidenceRevision: 'rev-huge', timeLabel: 'Day 1, 08:00',
            activity: {
                events: [
                    { id: 'huge/1', kind: 'changed', name: 'Normal', site: { id: 'p1', label: 'Port' }, detail: 'Short update.' },
                    { id: 'huge/2', kind: 'encounter', name: 'Road', routeId: 'r1', outcome: 'clash',
                        detail: 'Massive clash report. '.repeat(800),
                        parties: [{ name: 'A' }, { name: 'B' }] },
                ],
                legs: [], geometry: [],
            },
        }];
        const splitBuilt = buildChronicleRequestBatches({
            systemPrompt,
            profile: { config: { model: 'local-model', contextLength: 2048 } },
            ticks: hugeTicks,
            targetIndex: 0,
            inputTokenBudget: 20_000,
        });
        expect(splitBuilt.batches).toHaveLength(1);
        expect(splitBuilt.omittedGroups).toEqual([expect.objectContaining({ eventIds: ['huge/2'], reason: 'EXCEEDS_INPUT_BUDGET' })]);
        expect(splitBuilt.metadata.historicalInputs.gaps).toContain('current-event-group-oversized');

        // Splitting across two normal places runs sequentially and merges into one saved account.
        const sim = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'start-split' });
        const splitTick = seedWorldTick(sim.worldId, 0, {
            events: [
                { kind: 'changed', name: 'North', site: { id: 'north', label: 'North Gate' }, detail: 'Gate work. '.repeat(160) },
                { kind: 'changed', name: 'South', site: { id: 'south', label: 'South Gate' }, detail: 'Pier work. '.repeat(160) },
            ],
        });
        state.saveGenerationProfile({
            id: profile.id, name: 'Small Ctx', provider: 'openrouter', config: { model: 'gpt-4', contextLength: 2048 },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: profile.revision, mutationId: 'small-profile',
        });
        const smallProfile = state.listGenerationProfiles().find(p => p.id === profile.id);
        const { coordinator, calls } = makeCoordinator((req) => {
            const parsed = JSON.parse(req.messages[1].content);
            expect(countChronicleMessagesTokens(req.messages, resolveTokenizerSpec(smallProfile, 20_000))).toBeLessThanOrEqual(smallProfile.config.contextLength);
            const place = parsed.records.places[0];
            return JSON.stringify({ places: [{ key: place.key, prose: `${place.location} account.`, sources: [place.current[0].ref] }] });
        });
        state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: smallProfile.id, expectedProfileRevision: smallProfile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'split-run',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: splitTick.runId } },
        });
        coordinator.runOnce();
        await coordinator.waitForIdle();
        expect(calls.length).toBe(2);
        const merged = runtime.timeline(sim.worldId)[0].chronicles[0];
        expect(merged.payload.places.map(p => p.placeKey)).toEqual(['site/north', 'site/south']);
        expect(merged.metadata.splitRequestCount).toBe(2);

        // Count cap pruning keeps newest 200 accounts while preserving the newly saved row.
        const insert = state.database.prepare(`INSERT INTO multihog_chronicle_accounts(
            id, owner_kind, owner_id, world_id, scope_id, variant_id, audience, tick_id, job_id,
            evidence_revision, selection_key, is_complete, revision, payload_json, metadata_json, checksum, raw_bytes, created_at, updated_at
        ) VALUES (?, 'world', ?, ?, ?, '', 'author', ?, ?, 'rev', '', 1, 1, '{}', '{}', 'chk', 10, ?, ?)`);
        for (let i = 0; i < 205; i++) insert.run(`prune-${i}`, sim.worldId, sim.worldId, sim.worldId, `pt-${i}`, `pj-${i}`, i, i);
        pruneChronicleAccountsWithinTransaction(state.database, { ownerKind: 'world', ownerId: sim.worldId, preserveId: merged.id });
        expect(state.database.prepare('SELECT count(*) AS count FROM multihog_chronicle_accounts WHERE owner_id = ?').get(sim.worldId).count).toBe(200);
    });

    test('persists routineEventIds across restart, merges split batches, honors filters and undo/redo, and keeps legacy v1 fallback', async () => {
        const sim = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'start-routine' });
        const tick = seedWorldTick(sim.worldId, 0, {
            events: [
                { kind: 'changed', name: 'Harbor Watch', site: { id: 'salt-port', label: 'Salt Port' },
                    detail: 'Routine quay rounds completed. All gates secure. No incidents or changes.' },
                { kind: 'changed', name: 'Mill', site: { id: 'hamlet', label: 'Hamlet' },
                    detail: 'Grain sacks spoiled after roof leak.' },
            ],
        });

        // 1. Filtered account marks only Salt Port watch routine; Hamlet stays untouched.
        const { coordinator, calls } = makeCoordinator((req, idx) => {
            if (idx === 0) {
                return JSON.stringify({
                    places: [{ key: 'p0', prose: 'Quiet watch at Salt Port.', sources: [1], beats: [], routineSources: [1] }],
                });
            }
            if (idx === 1) return 'invalid-json';
            return JSON.stringify({
                places: [{ key: 'p0', prose: 'Updated watch and gate check.', sources: [1],
                    beats: [{ sources: [1], title: 'Watch alert', caption: 'Crew spotted a loose chain.' }], routineSources: [] }],
            });
        });
        state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'routine-filtered',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId, siteId: 'salt-port' } },
        });
        coordinator.runOnce();
        await coordinator.waitForIdle();
        expect(calls).toHaveLength(1);

        // Full server restart restores routineEventIds without inference and preserves raw activity.events.
        closeRepositories();
        openRepositories();
        const reloaded = runtime.timeline(sim.worldId, { includePayload: false })[0];
        expect(reloaded.activity.events).toHaveLength(2);
        expect(reloaded.chronicles[0].metadata).toMatchObject({ formatVersion: 2, promptVersion: 'chronicle-v3' });
        expect(reloaded.chronicles[0].payload.routineEventIds).toEqual([`${tick.jobId}/1`]);
        expect(reloaded.chronicles[0].payload.places[0].routineEventIds).toEqual([`${tick.jobId}/1`]);

        // Failed regeneration preserves routine decision; successful regeneration replaces it.
        const postRestartProfile = state.listGenerationProfiles().find(p => p.id === profile.id);
        const failRegen = state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: postRestartProfile.id, expectedProfileRevision: postRestartProfile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'routine-regen-fail',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId, siteId: 'salt-port', regenerate: true, expectedAccountRevision: 1 } },
        });
        const regenCtx = makeCoordinator((req, idx) => idx === 0
            ? 'bad-json'
            : JSON.stringify({
                places: [{ key: 'p0', prose: 'Updated watch.', sources: [1],
                    beats: [{ sources: [1], title: 'Watch alert', caption: 'Crew spotted a loose chain.' }] }],
            }));
        regenCtx.coordinator.runOnce();
        await regenCtx.coordinator.waitForIdle();
        state.database.prepare('UPDATE multihog_utility_runs SET status = \'cancelled\', completed_at = ? WHERE id = ?').run(Date.now(), failRegen.runId);
        expect(runtime.timeline(sim.worldId)[0].chronicles[0].payload.routineEventIds).toEqual([`${tick.jobId}/1`]);

        state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: postRestartProfile.id, expectedProfileRevision: postRestartProfile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'routine-regen-ok',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: sim.worldId, tickId: tick.runId, siteId: 'salt-port', regenerate: true, expectedAccountRevision: 1 } },
        });
        regenCtx.coordinator.runOnce();
        await regenCtx.coordinator.waitForIdle();
        const afterRegen = runtime.timeline(sim.worldId)[0].chronicles[0];
        expect(afterRegen.revision).toBe(2);
        expect(afterRegen.payload.routineEventIds).toEqual([]);
        expect(afterRegen.payload.cues[0]).toMatchObject({ title: 'Watch alert', eventIds: [`${tick.jobId}/1`] });

        // 2. Split batch merges a routine decision from batch 1 with a beat from batch 2.
        const splitSim = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'start-split-routine' });
        const splitTick = seedWorldTick(splitSim.worldId, 10, {
            events: [
                { kind: 'changed', name: 'North Watch', site: { id: 'north', label: 'North Gate' }, detail: 'Watch ok. '.repeat(160) },
                { kind: 'changed', name: 'South Pier', site: { id: 'south', label: 'South Pier' }, detail: 'Pier work. '.repeat(160) },
            ],
        });
        state.saveGenerationProfile({
            id: postRestartProfile.id, name: 'Small Ctx', provider: 'openrouter', config: { model: 'gpt-4', contextLength: 2048 },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: postRestartProfile.revision, mutationId: 'small-routine-profile',
        });
        const smallProfile = state.listGenerationProfiles().find(p => p.id === postRestartProfile.id);
        const splitCoord = makeCoordinator((req) => {
            const place = JSON.parse(req.messages[1].content).records.places[0];
            if (place.location === 'North Gate') {
                return JSON.stringify({ places: [{ key: place.key, prose: 'Quiet watch.', sources: [place.current[0].ref], beats: [], routineSources: [place.current[0].ref] }] });
            }
            return JSON.stringify({ places: [{ key: place.key, prose: 'Pier repaired.', sources: [place.current[0].ref],
                beats: [{ sources: [place.current[0].ref], title: 'Pier repaired', caption: 'Crew fixed the pier.' }] }] });
        });
        state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: smallProfile.id, expectedProfileRevision: smallProfile.revision,
            expectedGlobalRevision: 0, tools: [], policy: {}, mutationId: 'split-routine-run',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'world', ownerId: splitSim.worldId, tickId: splitTick.runId } },
        });
        splitCoord.coordinator.runOnce();
        await splitCoord.coordinator.waitForIdle();
        const splitMerged = runtime.timeline(splitSim.worldId)[0].chronicles[0];
        expect(splitMerged.metadata.splitRequestCount).toBe(2);
        expect(splitMerged.payload.routineEventIds).toEqual([`${splitTick.jobId}/1`]);
        expect(splitMerged.payload.cues).toHaveLength(1);
        expect(splitMerged.payload.cues[0].eventIds).toEqual([`${splitTick.jobId}/2`]);

        // 3. Campaign undo hides routine account and redo restores it with zero provider calls.
        const campTick = seedCampaignTick(chat.chatId, 0, {
            events: [{ kind: 'changed', name: 'Harbor Watch', site: { id: 'port', label: 'Salt Port' } }],
        });
        const campCoord = makeCoordinator(() => JSON.stringify({
            places: [{ key: 'p0', prose: 'Quiet watch.', sources: [1], beats: [], routineSources: [1] }],
        }));
        state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'campaign',
            chatId: chat.chatId, expectedChatRevision: chat.revision,
            profileId: smallProfile.id, expectedProfileRevision: smallProfile.revision,
            expectedGlobalRevision: 0, expectedCampaignRevision: 0, tools: [], policy: {}, mutationId: 'camp-routine-run',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '',
                target: { ownerKind: 'campaign', ownerId: chat.chatId, tickId: campTick.jobId } },
        });
        campCoord.coordinator.runOnce();
        await campCoord.coordinator.waitForIdle();
        expect(simulationTimeline(state, chat.chatId)[0].chronicles[0].payload.routineEventIds).toEqual([`${campTick.jobId}/1`]);
        state.database.prepare('UPDATE multihog_generation_jobs SET output_json = json_set(output_json, \'$.activity.undone\', 1) WHERE id = ?').run(campTick.jobId);
        expect(simulationTimeline(state, chat.chatId)).toEqual([]);
        state.database.prepare('UPDATE multihog_generation_jobs SET output_json = json_set(output_json, \'$.activity.undone\', 0) WHERE id = ?').run(campTick.jobId);
        expect(simulationTimeline(state, chat.chatId)[0].chronicles[0].payload.routineEventIds).toEqual([`${campTick.jobId}/1`]);
        expect(campCoord.calls).toHaveLength(1);

        // 4. Legacy v1 SQLite account without routineEventIds hydrates cleanly and retains factual fallback.
        const legacySim = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'start-legacy-v1' });
        const legacyTick = seedWorldTick(legacySim.worldId, 20, {
            events: [{ kind: 'changed', name: 'Harbor Watch', site: { id: 'salt-port', label: 'Salt Port' },
                detail: 'Routine quay rounds completed. All gates secure.' }],
        });
        const legacyPayload = {
            formatVersion: 1,
            places: [{ key: 'p0', placeKey: 'site/salt-port', location: 'Salt Port', prose: 'Old v1 prose.', sources: [1], sourceEventIds: [`${legacyTick.jobId}/1`], beats: [] }],
            cues: [], refMap: { 1: `${legacyTick.jobId}/1` }, omittedGroups: [],
        };
        const legacyRev = runtime.timeline(legacySim.worldId)[0].evidenceRevision;
        const legacyMeta = { formatVersion: 1, promptVersion: 'chronicle-v2', sourceRevision: legacyRev, historicalInputs: { priorTicks: [], priorAccounts: [], gaps: [] }, coverage: { isComplete: true, omittedGroups: [], gaps: [] } };
        const lpj = JSON.stringify(legacyPayload);
        const lmj = JSON.stringify(legacyMeta);
        const lchk = createHash('sha256').update(`${lpj}\n${lmj}`).digest('hex');
        state.database.prepare(`INSERT INTO multihog_chronicle_accounts(
            id, owner_kind, owner_id, world_id, scope_id, variant_id, audience, tick_id, job_id,
            evidence_revision, selection_key, is_complete, revision, payload_json, metadata_json, checksum, raw_bytes, created_at, updated_at
        ) VALUES ('acc-v1', 'world', ?, ?, ?, '', 'author', ?, ?, ?, '', 1, 1, ?, ?, ?, ?, 1, 1)`).run(
            legacySim.worldId, legacySim.worldId, legacySim.worldId, legacyTick.runId, legacyTick.jobId,
            legacyRev, lpj, lmj, lchk, Buffer.byteLength(lpj) + Buffer.byteLength(lmj),
        );
        const legacyHydrated = runtime.timeline(legacySim.worldId)[0];
        expect(legacyHydrated.chronicles).toHaveLength(1);
        expect(legacyHydrated.chronicles[0].payload.routineEventIds).toBeUndefined();
        expect(replayable(legacyHydrated.activity, { beats: legacyHydrated.chronicles[0].payload.cues, routineEventIds: [] })).toBe(true);
        expect(simulationSchedule(legacyHydrated.activity, { beats: [], routineEventIds: [] }).stops).toHaveLength(1);
    });
});
