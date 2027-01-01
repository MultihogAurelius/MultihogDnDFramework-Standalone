import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { setConfigFilePath } from '../src/util.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { createBlankWorldLibrary } from '../src/multihog/world-library-create.js';
import { exportCampaignWorld, exportIndependentWorld, getWorldLibrary, importWorldLibrary } from '../src/multihog/world-library.js';
import { installWorld } from '../src/multihog/world-package.js';
import { SALT_BELOW } from '../public/scripts/multihog/world-package.js';
import { WorldSimulationRuntime, NATIVE_WORLD_PROFILE_ID } from '../src/multihog/world-simulation.js';
import { MULTIHOG_COMPONENTS } from '../public/scripts/multihog/schema-registry.js';
import { runWorldSimulationTick } from '../src/multihog/world-simulation-worker.js';
import { WorldSimulationScheduler } from '../src/multihog/world-simulation-scheduler.js';
import { replayable, replayGeography, simulationSceneAt, simulationSchedule } from '../public/scripts/multihog/simulation-replay.js';
import { chartRoad } from '../public/scripts/multihog/world-chart.js';

test('replay keeps minute zero and simultaneous road events fixed while placing untimed site cues by ID', () => {
    const port = { id: 'one', label: 'Salt Port' };
    const hamlet = { id: 'two', label: 'Salt Port' };
    const activity = {
        start: 0, end: 100, incomplete: true, legs: [], geometry: [{ id: 'road' }],
        sites: [{ ...port, point: { x: 4, y: 7 } }],
        events: [
            { kind: 'arrival', id: 'arrival', at: 0, name: 'Crew', from: hamlet, to: port },
            { kind: 'encounter', id: 'clash', at: 0, routeId: 'road', fraction: 0.3, name: 'Road',
                outcome: 'clash', parties: [{ name: 'Crew' }, { name: 'Bandits' }] },
            { kind: 'changed', id: 'gate', at: null, name: 'Gate', site: port },
            { kind: 'changed', id: 'walkout', name: 'Crew', site: port },
            { kind: 'removed', id: 'spoilage', name: 'Grain', site: hamlet },
            { kind: 'site', id: 'lost', site: { id: 'three', label: 'Salt Port' } },
        ],
    };
    const world = { sites: [{ id: 'one', x: 9, y: 10 }, { id: 'two', x: 11, y: 12 }] };
    const beats = [{ eventIds: ['walkout'], title: 'The walkout', caption: 'The crew stopped work.' },
        { eventIds: ['gate'], title: 'The repair', caption: 'The gate was repaired.' }];
    const schedule = simulationSchedule(activity, beats, world);
    expect(schedule.stops[0]).toMatchObject([0, [
        { marker: { point: { x: 4, y: 7 } } },
        { marker: { routeId: 'road', fraction: 0.3 } },
    ]]);
    expect(schedule.stops.slice(1).map(([, [cue]]) => cue)).toMatchObject([
        { title: 'The walkout', interpreted: true },
        { title: 'The repair', interpreted: true },
        { reference: 'Current-map reference', marker: { point: { x: 11, y: 12 } } },
        { reference: 'Map position unavailable', caption: 'Details are unavailable.' },
    ]);
    expect(schedule.stops.slice(1).every(([position]) => position > 0 && position < 100)).toBe(true);
    expect(activity.events[2].at).toBeNull();
    expect(simulationSchedule({ ...activity, start: null }).clock).toBe(false);
    expect(replayable({ ...activity, events: [] })).toBe(false);
});

test('quiet-tick restraint omits only validated routine local events while preserving factual fallback and transit', () => {
    const port = { id: 'salt-port', label: 'Salt Port', point: { x: 2, y: 3 } };
    const watch = {
        id: 'watch', kind: 'changed', name: 'Harbor Watch', site: port,
        detail: 'Routine quay rounds completed. All gates secure. No incidents or changes.',
    };
    const watchActivity = { start: 0, end: 480, legs: [], geometry: [], events: [watch] };

    // No account, legacy account ({ beats: [] }), and bad reference keep the factual fallback at minute 240.
    for (const interp of [[], { beats: [] }, { beats: [], routineEventIds: ['foreign'] }]) {
        const schedule = simulationSchedule(watchActivity, interp);
        expect(replayable(watchActivity, interp)).toBe(true);
        expect(schedule.stops).toHaveLength(1);
        expect(schedule.stops[0][0]).toBe(240);
        expect(schedule.stops[0][1][0].title).toContain('Harbor Watch changed');
    }

    // Explicit routine decision suppresses cue, stop, and replayability without mutating activity.
    const quietInterp = { beats: [], routineEventIds: ['watch'] };
    expect(replayable(watchActivity, quietInterp)).toBe(false);
    expect(simulationSchedule(watchActivity, quietInterp).stops).toEqual([]);
    expect(watchActivity.events).toEqual([watch]);

    // Mixed tick: routine watch disappears, gate repair and protected travel/encounters remain.
    const mixedActivity = {
        start: 0, end: 480,
        legs: [{ journeyId: 'j1', routeId: 'r1', name: 'Courier', from: 0, to: 480, beginning: 0, ending: 1 }],
        geometry: [{ id: 'r1', from: port, to: { id: 'hill', label: 'Hill', point: { x: 8, y: 9 } }, bends: [] }],
        events: [
            watch,
            { id: 'repair', kind: 'changed', name: 'Sluice Gate', site: port, detail: 'Hinge pin replaced.' },
            { id: 'dep', kind: 'departure', at: 0, journeyId: 'j1', name: 'Courier', from: port, to: { id: 'hill', label: 'Hill' } },
            { id: 'arr', kind: 'arrival', at: 480, journeyId: 'j1', name: 'Courier', from: port, to: { id: 'hill', label: 'Hill' } },
            { id: 'enc', kind: 'encounter', at: 240, routeId: 'r1', fraction: 0.5, name: 'Salt Road', outcome: 'parley',
                parties: [{ journeyId: 'j1', name: 'Courier' }, { journeyId: 'j2', name: 'Patrol' }] },
        ],
    };
    const mixedInterp = { beats: [], routineEventIds: ['watch', 'dep', 'arr', 'enc'] };
    const mixedSchedule = simulationSchedule(mixedActivity, mixedInterp);
    const stopEventIds = mixedSchedule.stops.flatMap(([, cues]) => cues.flatMap(cue => cue.events.map(ev => ev.id)));
    expect(replayable(mixedActivity, mixedInterp)).toBe(true);
    expect(stopEventIds).not.toContain('watch');
    expect(stopEventIds).toEqual(expect.arrayContaining(['repair', 'dep', 'arr', 'enc']));
    expect(mixedActivity.events).toHaveLength(5);
});
setConfigFilePath(path.resolve('../default/config.yaml'));

let root, directories, app, chats, lore, state, runtime, saved;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-simulation-'));
    directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
    app = new AppStateRepository(root);
    chats = new ChatStateRepository(directories, { reconcileProjections: false });
    lore = new LorebookRepository(root);
    state = new MultihogRepository(root);
    saved = importWorldLibrary(app, createBlankWorldLibrary({ title: 'Independent', premise: 'No player here.' }), { mutationId: 'import' });
    runtime = new WorldSimulationRuntime({ database: state.database, repository: state, lore, app, userRoot: root });
    state.database.prepare(`INSERT INTO multihog_generation_profiles(
        id, name, provider, config_json, secret_refs_json, revision, created_at, updated_at
    ) VALUES ('profile', 'Test', 'openai', '{}', '{}', 1, 1, 1)`).run();
});

afterEach(() => {
    for (const repository of [state, chats, lore, app]) repository?.close();
    fs.rmSync(root, { recursive: true, force: true });
});

const provider = { async *dispatch() { throw new Error('The no-map tick must not call a model.'); } };

test('an independent world runs a production tick without any chat row or player message', async () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'start' });
    expect(simulation.chatId).toBeNull();
    expect(state.database.prepare('SELECT count(*) AS count FROM chats').get().count).toBe(0);
    expect(state.database.prepare('SELECT count(*) AS count FROM chat_messages').get().count).toBe(0);
    expect(runtime.get(simulation.worldId).clock.label).toBe('Day 1, 08:00');
    expect(runtime.get(simulation.worldId).globalRevision).toBe(state.getStoredComponent('global', 'current', 'global-config').revision);

    const queued = runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision,
        mutationId: 'tick', profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } });
    expect(queued.chatId).toBeNull();
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId, coordinator: { provider } });
    expect(result.run.status).toBe('finalized');
    expect(result.run.chatId).toBeNull();
    expect(result.run.jobs[0].output.skipped).toBe('no_maps');
    expect(JSON.stringify(result.run)).not.toContain('leaseToken');
    expect(JSON.stringify(result.run)).not.toContain('lease_token');
    expect(runtime.get(simulation.worldId).revision).toBe(simulation.revision + 1);
    expect(state.database.prepare('SELECT count(*) AS count FROM chats').get().count).toBe(0);
    for (const table of ['campaign_history', 'campaign_redo']) {
        expect(state.database.prepare(`SELECT count(*) AS count FROM ${table} WHERE campaign_key = ?`).get(simulation.worldId).count).toBe(0);
    }
    expect(state.database.prepare('SELECT count(*) AS count FROM multihog_lifecycle_events WHERE chat_id = ?').get(simulation.worldId).count).toBe(0);

    const exported = exportIndependentWorld({ app, repository: state, worldId: simulation.worldId,
        title: 'Evolved independent', mutationId: 'export', expected: { worldRevision: simulation.revision + 1 } });
    expect(exported.world.title).toBe('Evolved independent');
    expect(exported.world.simulation.clock.label).toBe('Day 1, 09:00 AM');
    expect(exported.world.simulation).not.toHaveProperty('messages');
    expect(exported.world.locations.every(location => !location.extra.player)).toBe(true);
});

test('a mapped world tick uses the production executor without player or chat context', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Source', mutationId: 'source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Mapped', mutationId: 'mapped-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'mapped-start' });
    const [map] = lore.listMaps({ scopeId: simulation.worldId });
    expect(map).toBeTruthy();
    const requests = [];
    const area = lore.getMap(map.entryId).document.areas[0];
    const mappedProvider = { async *dispatch(request) {
        requests.push(request);
        yield { type: 'delta', text: JSON.stringify({ operation_id: 'independent-tick', operations: [{
            op: 'SET_AREA', area_id: area.id, geometry_append: ['A world-only change.'],
            evidence: 'EVOLVED', cause: 'The independent author simulation advanced this map.',
        }] }) };
    } };
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'mapped-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { siteIds: [map.entryId], advanceMinutes: 60 } });
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        coordinator: { provider: mappedProvider, directories, readSecret: () => 'fixture' } });
    expect(result.run.status).toBe('finalized');
    expect(result.run.chatId).toBeNull();
    expect(requests.length).toBeGreaterThan(0);
    const prompt = requests[0].messages.find(message => message.role === 'user')?.content || '';
    expect(prompt).toContain('AUTHOR MODE');
    expect(prompt).not.toContain('PLAYER BUBBLE');
    expect(prompt).not.toContain('RECENT STORY');
    expect(requests[0].tools).toBeUndefined();
    expect(chats.getChat(source.chatId).messages).toEqual([]);
    expect(state.database.prepare('SELECT count(*) AS count FROM chat_messages').get().count).toBe(0);
    expect(state.database.prepare('SELECT count(*) AS count FROM lore_change_sets WHERE scope_id = ?').get(simulation.worldId).count).toBe(0);
    expect(state.database.prepare('SELECT count(*) AS count FROM multihog_lifecycle_events WHERE chat_id = ?').get(simulation.worldId).count).toBe(0);
    expect(lore.getMap(map.entryId).document.areas[0].geometry).toContain('A world-only change.');
    expect(runtime.timeline(simulation.worldId)[0].payload.after.maps.length).toBeGreaterThan(0);
    const tick = runtime.timeline(simulation.worldId, { includePayload: false })[0];
    expect(tick).toMatchObject({
        payload: null, activity: { version: 1, events: [expect.objectContaining({ kind: 'changed', name: area.name,
            fields: [expect.objectContaining({ field: 'geometry', after: expect.stringContaining('A world-only change.') })] })] },
    });
    expect(tick.activity.legs).toEqual([]);
    expect(tick.activity.events[0]).not.toHaveProperty('at');
    expect(tick.activity.sites).toEqual([{ id: map.entryId, label: map.document.site,
        point: expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }) }]);
    expect(replayable(tick.activity)).toBe(true);
    expect(simulationSchedule(tick.activity).stops[0][1][0].marker.point).toEqual(tick.activity.sites[0].point);
    const evolved = exportIndependentWorld({ app, repository: state, worldId: simulation.worldId,
        title: 'Evolved mapped', mutationId: 'mapped-export-evolved', expected: { worldRevision: simulation.revision + 1 } });
    const restored = evolved.world.locations.find(location => location.map?.document.site === map.document.site);
    expect(restored.map.document.areas[0].geometry).toContain('A world-only change.');
});

test('a disabled scheduled world does not call the provider or advance its map', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Disabled source', mutationId: 'disabled-source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Disabled world', mutationId: 'disabled-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'disabled-start' });
    const scheduler = state.getStoredComponent('campaign', simulation.worldId, 'scheduler');
    const payload = JSON.stringify({ ...scheduler.value, mapEvolutionEnabled: false });
    state.database.prepare(`UPDATE multihog_components SET revision = revision + 1, payload = ?, checksum = ?, updated_at = ?
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'scheduler'`)
        .run(payload, createHash('sha256').update(payload).digest('hex'), Date.now(), simulation.worldId);
    runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'disabled-schedule', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    state.database.prepare('UPDATE multihog_world_schedules SET next_run_at = 0 WHERE world_id = ?').run(simulation.worldId);
    runtime.queueDueSchedule(simulation.worldId);
    let calls = 0;
    const provider = { async *dispatch() { calls += 1; throw new Error('disabled schedule called provider'); } };
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        coordinator: { provider, directories, readSecret: () => 'fixture' } });
    expect(result.run.status).toBe('finalized');
    expect(result.run.jobs[0].output.skipped).toBe('disabled');
    expect(calls).toBe(0);
});

test('scheduled world ticks honor due sites and tick count when the Writers’ Room is enabled', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Cadence source', mutationId: 'cadence-source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Cadence world', mutationId: 'cadence-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'cadence-start' });
    const enabled = runtime.setForum({ worldId: simulation.worldId, expectedRevision: simulation.revision,
        mutationId: 'cadence-forum', enabled: true });
    const maps = lore.listMaps({ scopeId: simulation.worldId });
    expect(maps).toHaveLength(2);
    const [first, second] = maps;
    const scheduler = state.getStoredComponent('campaign', simulation.worldId, 'scheduler');
    const payload = JSON.stringify({ ...scheduler.value, mapEvolutionEnabled: true, mapEvolutionTickScope: 'all',
        mapEvolutionTickCount: 1, mapEvolutionTickRandomize: false,
        mapEvolutionNextDueBySite: { [first.entryId]: 0, [second.entryId]: 100000 },
        mapEvolutionLastFiredBySite: {}, mapEvolutionIntervalHoursBySite: {} });
    state.database.prepare(`UPDATE multihog_components SET revision = revision + 1, payload = ?, checksum = ?, updated_at = ?
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'scheduler'`)
        .run(payload, createHash('sha256').update(payload).digest('hex'), Date.now(), simulation.worldId);
    runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: enabled.revision,
        expectedScheduleRevision: 0, mutationId: 'cadence-schedule', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    state.database.prepare('UPDATE multihog_world_schedules SET next_run_at = 0 WHERE world_id = ?').run(simulation.worldId);
    runtime.queueDueSchedule(simulation.worldId);
    const area = lore.getMap(first.entryId).document.areas[0];
    const secondBefore = lore.getMap(second.entryId).document;
    let calls = 0;
    const provider = { async *dispatch() {
        calls += 1;
        yield { type: 'delta', text: JSON.stringify({ operation_id: `cadence-${calls}`, operations: [{
            op: 'SET_AREA', area_id: area.id, geometry_append: [`cadence ${calls}`], evidence: 'EVOLVED', cause: 'Scheduled cadence test.',
        }], forum: [{ channel: 'room', text: 'Has anyone seen the fog on the road?' }] }) };
    } };
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        coordinator: { provider, directories, readSecret: () => 'fixture' } });
    expect(calls).toBe(1);
    expect(result.run.status).toBe('finalized');
    expect(lore.getMap(first.entryId).document.areas[0].geometry).toContain('cadence 1');
    expect(lore.getMap(second.entryId).document).toEqual(secondBefore);
    expect(runtime.readForum(simulation.worldId).posts).toEqual([
        expect.objectContaining({ siteId: first.entryId, text: 'Has anyone seen the fog on the road?' }),
    ]);
});

test('stale ticks and exact retries preserve the independent revision contract', async () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'start-retry' });
    const input = { worldId: simulation.worldId, expectedRevision: simulation.revision,
        mutationId: 'tick-retry', profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } };
    const first = runtime.queueTick(input);
    const replay = runtime.queueTick(input);
    expect(replay.runId).toBe(first.runId);
    await runWorldSimulationTick({ runtime, worldId: simulation.worldId, coordinator: { provider } });
    expect(() => runtime.queueTick({ ...input, mutationId: 'stale-tick' })).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(runtime.timeline(simulation.worldId)).toHaveLength(1);
});

test('queued world ticks reject changed input revisions before execution', async () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'input-revision-start' });
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'input-revision-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } });
    const before = runtime.get(simulation.worldId);
    const scheduler = state.getStoredComponent('campaign', simulation.worldId, 'scheduler');
    const payload = JSON.stringify({ ...scheduler.value, mapEvolutionTickCount: 99 });
    state.database.prepare(`UPDATE multihog_components SET revision = revision + 1, payload = ?, checksum = ?, updated_at = ?
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'scheduler'`)
        .run(payload, createHash('sha256').update(payload).digest('hex'), Date.now(), simulation.worldId);
    let calls = 0;
    const provider = { async *dispatch() { calls += 1; } };
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId, coordinator: { provider } });
    expect(result.run.error).toEqual(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(calls).toBe(0);
    expect(runtime.get(simulation.worldId).clock).toEqual(before.clock);
});

test('queued world ticks reject input changes that arrive during provider execution', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Completion race source', mutationId: 'completion-race-source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Completion race', mutationId: 'completion-race-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'completion-race-start' });
    const [map] = lore.listMaps({ scopeId: simulation.worldId });
    const area = lore.getMap(map.entryId).document.areas[0];
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'completion-race-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { siteIds: [map.entryId], advanceMinutes: 60 } });
    let mutated = false;
    const provider = { async *dispatch() {
        if (!mutated) {
            mutated = true;
            const config = state.getStoredComponent('campaign', simulation.worldId, 'campaign-config');
            const payload = JSON.stringify(config.value);
            state.database.prepare(`UPDATE multihog_components SET revision = revision + 1, payload = ?, checksum = ?, updated_at = ?
                WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config'`)
                .run(payload, createHash('sha256').update(payload).digest('hex'), Date.now(), simulation.worldId);
        }
        yield { type: 'delta', text: JSON.stringify({ operation_id: 'completion-race', operations: [{
            op: 'SET_AREA', area_id: area.id, geometry_append: ['must not commit after input changed'],
            evidence: 'EVOLVED', cause: 'Completion race regression.',
        }] }) };
    } };
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        coordinator: { provider, directories, readSecret: () => 'fixture' } });
    expect(mutated).toBe(true);
    expect(result.run.status).toBe('failed');
    expect(result.run.error).toEqual(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(JSON.stringify(lore.getMap(map.entryId).document)).not.toContain('must not commit after input changed');
    expect(runtime.get(simulation.worldId).revision).toBe(simulation.revision);
});

test('run status reads are snapshot-consistent across connections', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'snapshot-start' });
    const queued = runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'snapshot-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } });
    const secondDatabase = new DatabaseSync(state.databasePath, { enableForeignKeyConstraints: true, timeout: 5000 });
    const originalPrepare = state.database.prepare.bind(state.database);
    let injected = false;
    state.database.prepare = sql => {
        const statement = originalPrepare(sql);
        if (injected || !String(sql).includes('SELECT * FROM multihog_world_generation_runs WHERE id = ?')) return statement;
        return new Proxy(statement, {
            get(target, property) {
                if (property !== 'get') {
                    const value = Reflect.get(target, property, target);
                    return typeof value === 'function' ? value.bind(target) : value;
                }
                return (...args) => {
                    const row = target.get(...args);
                    if (row && !injected) {
                        injected = true;
                        secondDatabase.exec('BEGIN IMMEDIATE');
                        secondDatabase.prepare('UPDATE multihog_world_generation_runs SET status = ? WHERE id = ?').run('finalized', queued.runId);
                        secondDatabase.prepare('UPDATE multihog_world_generation_jobs SET status = ? WHERE id = ?').run('succeeded', queued.jobId);
                        secondDatabase.exec('COMMIT');
                    }
                    return row;
                };
            },
        });
    };
    try {
        const view = runtime.getGenerationRun(queued.runId);
        const pair = [view.status, view.jobs[0].status];
        expect([[ 'streaming', 'queued' ], [ 'finalized', 'succeeded' ]]).toContainEqual(pair);
    } finally {
        state.database.prepare = originalPrepare;
        secondDatabase.close();
    }
});

test('an expired world job lease resumes the same run without duplicate work', async () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'lease-start' });
    const input = { worldId: simulation.worldId, expectedRevision: simulation.revision,
        mutationId: 'lease-tick', profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } };
    const queued = runtime.queueTick(input);
    const claimed = runtime.claimNextJob(simulation.worldId);
    expect(claimed.id).toBe(queued.jobId);
    state.database.prepare('UPDATE multihog_world_generation_jobs SET lease_expires_at = 0 WHERE id = ?').run(claimed.id);

    const resumed = runtime.queueTick({ ...input, mutationId: 'lease-resume' });
    expect(resumed).toEqual(expect.objectContaining({ runId: queued.runId, jobId: queued.jobId, resumed: true }));
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId, coordinator: { provider } });
    expect(result.run.status).toBe('finalized');
    expect(state.database.prepare('SELECT count(*) AS count FROM multihog_world_generation_runs WHERE world_id = ?').get(simulation.worldId).count).toBe(1);
    expect(state.database.prepare('SELECT count(*) AS count FROM multihog_world_generation_jobs WHERE world_id = ?').get(simulation.worldId).count).toBe(1);
});

test('a stale concurrent claim cannot receive the same job lease', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'claim-race-start' });
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'claim-race-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } });
    const secondDatabase = new DatabaseSync(state.databasePath, { enableForeignKeyConstraints: true, timeout: 5000 });
    try {
        secondDatabase.exec('PRAGMA busy_timeout = 5000');
        const originalPrepare = secondDatabase.prepare.bind(secondDatabase);
        let injected = false;
        secondDatabase.prepare = sql => {
            const statement = originalPrepare(sql);
            if (injected || !String(sql).includes('SELECT id, attempt_count FROM multihog_world_generation_jobs')) return statement;
            return new Proxy(statement, {
                get(target, property) {
                    if (property !== 'get') {
                        const value = Reflect.get(target, property, target);
                        return typeof value === 'function' ? value.bind(target) : value;
                    }
                    return (...args) => {
                        const candidate = target.get(...args);
                        if (candidate && !injected) {
                            injected = true;
                            // The first connection commits while the second connection
                            // still holds its stale queued-candidate snapshot.
                            runtime.claimNextJob(simulation.worldId);
                        }
                        return candidate;
                    };
                },
            });
        };
        const secondRuntime = new WorldSimulationRuntime({ database: secondDatabase,
            repository: { database: secondDatabase, userRoot: root, testHooks: {} }, lore, app, userRoot: root });
        expect(secondRuntime.claimNextJob(simulation.worldId)).toBeNull();
    } finally {
        secondDatabase.close();
    }
});

test('independent world mode rejects player chronicles without changing the map or publishing a proposed post', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Chronicle source', mutationId: 'chronicle-source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Chronicle world', mutationId: 'chronicle-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'chronicle-start' });
    const enabled = runtime.setForum({ worldId: simulation.worldId, expectedRevision: simulation.revision,
        mutationId: 'chronicle-forum', enabled: true });
    const [map] = lore.listMaps({ scopeId: simulation.worldId });
    const area = lore.getMap(map.entryId).document.areas[0];
    const before = lore.getMap(map.entryId).document;
    const playerProvider = { async *dispatch() {
        yield { type: 'delta', text: JSON.stringify({ operation_id: 'player-chronicle', operations: [{
            op: 'SET_AREA', area_id: area.id, geometry_append: ['A world-only change.'], evidence: 'EVOLVED',
            cause: 'World author change.',
        }], chronicles: [{ area_id: area.id, text: 'The player saw this.' }],
        forum: [{ channel: 'room', text: 'This draft comes from a rejected map pass.' }] }) };
    } };
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: enabled.revision, mutationId: 'chronicle-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { siteIds: [map.entryId], advanceMinutes: 60 } });
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        coordinator: { provider: playerProvider, directories, readSecret: () => 'fixture' } });
    expect(result.run.status).toBe('failed');
    expect(result.run.error.code).toBe('WORLD_PLAYER_STATE_UNSUPPORTED');
    expect(lore.getMap(map.entryId).document).toEqual(before);
    expect(runtime.readForum(simulation.worldId).posts).toEqual([]);
    expect(JSON.stringify(result.run)).not.toContain('This draft comes from a rejected map pass.');
    expect(state.database.prepare('SELECT count(*) AS count FROM chat_messages').get().count).toBe(0);
});

test('runtime copies and the saved library remain independent', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Isolation source', mutationId: 'isolation-source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Isolation world', mutationId: 'isolation-export' });
    const first = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'isolation-first' });
    const second = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'isolation-second' });
    const [firstMap] = lore.listMaps({ scopeId: first.worldId });
    const [secondMap] = lore.listMaps({ scopeId: second.worldId });
    const firstArea = lore.getMap(firstMap.entryId).document.areas[0];
    const secondBefore = lore.getMap(secondMap.entryId).document;
    const branchProvider = { async *dispatch() {
        yield { type: 'delta', text: JSON.stringify({ operation_id: 'independent-branch', operations: [{
            op: 'SET_AREA', area_id: firstArea.id, geometry_append: ['Independent branch only.'], evidence: 'EVOLVED',
            cause: 'Only the first runtime should change.',
        }] }) };
    } };
    runtime.queueTick({ worldId: first.worldId, expectedRevision: first.revision, mutationId: 'isolation-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { siteIds: [firstMap.entryId], advanceMinutes: 60 } });
    const result = await runWorldSimulationTick({ runtime, worldId: first.worldId,
        coordinator: { provider: branchProvider, directories, readSecret: () => 'fixture' } });
    expect(result.run.status).toBe('finalized');
    expect(lore.getMap(firstMap.entryId).document.areas[0].geometry).toContain('Independent branch only.');
    expect(lore.getMap(secondMap.entryId).document).toEqual(secondBefore);
    const stored = getWorldLibrary(app, library.world.id);
    expect(stored.world.revision).toBe(library.world.revision);
    expect(JSON.stringify(stored.world)).not.toContain('Independent branch only.');
});

test('an independent mid-journey tick arrives once and exports without author chronicles', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Journey source', mutationId: 'journey-source', world: SALT_BELOW });
    const route = structuredClone(lore.getScopeState(source.chatId).value.spatial.routes[0]);
    const setField = (component, path, value, mutationId) => state.commitComponent({
        scope: 'campaign', scopeId: source.chatId, component,
        expectedRevision: state.getComponent('campaign', source.chatId, component).revision,
        mutationId, operations: [{ type: 'set', path, value }],
    });
    setField('tracker', 'currentMemo', '[TIME]\nCurrent Time: 09:00, Day 3\n[/TIME]\nPrivate player note.', 'journey-clock');
    const departedAtMinutes = 2 * 1440 + 7 * 60;
    const arrivesAtMinutes = 2 * 1440 + 11 * 60;
    setField('map', 'mapEvolutionJourneys', [{
        id: 'caravan', status: 'in_transit', departureOperationId: 'depart-caravan', arrivalOperationId: '',
        fromSiteId: route.from, toSiteId: route.to, connectionKind: 'route', routeId: route.id, distanceKm: route.distance,
        entryAreaId: route.fromAreaId, departedAtMinutes, departedAtLabel: '07:00, Day 3',
        travelMinutes: arrivesAtMinutes - departedAtMinutes, arrivesAtMinutes, arrivesAtLabel: '11:00, Day 3',
        delayMinutes: 15, pending: { customField: { keep: 'verbatim' } },
        startProgress: 0.5, entityId: 'caravan-entity', checkedJourneyIds: ['checked-crossing'],
        payload: {
            carrier: { id: 'carrier-caravan', entity_id: 'caravan-entity', kind: 'GROUP', name: 'Salt caravan', location: route.fromAreaId,
                state: 'ACTIVE', knowledge: 'KNOWN', count: 2, detail: 'World-owned carrier.' },
            cargo: [{ id: 'cargo-caravan', entity_id: 'cargo-entity-caravan', kind: 'OBJECT', name: 'Salt cargo', location: 'carrier-caravan',
                state: 'INTACT', knowledge: 'KNOWN', count: 20, detail: 'Sealed cargo.' }],
            passengers: [{ id: 'passenger-caravan', entity_id: 'passenger-entity-caravan', kind: 'CREATURE', name: 'Passenger', location: 'carrier-caravan',
                state: 'ACTIVE', knowledge: 'KNOWN', detail: 'World-owned passenger.' }],
        },
        handoff: { observable: 'Salt caravan is on the road.', actorIntent: 'Deliver cargo.', sourceThreadIds: ['private-thread'] },
    }], 'journey-state');
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Journey world', mutationId: 'journey-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'journey-start' });
    expect(runtime.get(simulation.worldId).clock.label).toBe('09:00, Day 3');
    const destinationSiteId = runtime.get(simulation.worldId).journeys.find(journey => journey.id === 'caravan').toSiteId;
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'journey-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 120, siteIds: [destinationSiteId] } });
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId, coordinator: { provider } });
    expect(result.run.status).toBe('finalized');
    expect(result.run.jobs[0].output.arrivals).toHaveLength(1);
    const arrived = runtime.get(simulation.worldId).journeys.find(journey => journey.id === 'caravan');
    expect(arrived.status).toBe('arrived');
    expect(arrived.payload).toBeNull();
    const arrivedAssets = lore.listMaps({ scopeId: simulation.worldId })
        .flatMap(map => lore.getMap(map.entryId).document.assets)
        .filter(asset => asset.entity_id === 'caravan-entity');
    expect(arrivedAssets).toHaveLength(1);
    const arrivedPassengers = lore.listMaps({ scopeId: simulation.worldId })
        .flatMap(map => lore.getMap(map.entryId).document.assets)
        .filter(asset => asset.entity_id === 'passenger-entity-caravan');
    expect(arrivedPassengers).toHaveLength(1);
    const current = runtime.get(simulation.worldId);
    const evolved = exportIndependentWorld({ app, repository: state, worldId: simulation.worldId,
        title: 'Evolved journey', mutationId: 'journey-evolved-export', expected: { worldRevision: current.revision } });
    expect(JSON.stringify(evolved.world)).not.toContain('private-thread');
    expect(JSON.stringify(evolved.world)).not.toContain('Private player note');
    expect(evolved.world.simulation).not.toHaveProperty('activity');
    const exportedJourney = evolved.world.simulation.map.mapEvolutionJourneys.find(journey => journey.id === 'caravan');
    expect(exportedJourney.status).toBe('arrived');
    expect(exportedJourney.delayMinutes).toBe(15);
    expect(exportedJourney.pending).toEqual({ customField: { keep: 'verbatim' } });

    const activity = runtime.timeline(simulation.worldId, { includePayload: false })[0].activity;
    expect(activity).toMatchObject({ start: 2 * 1440 + 9 * 60, end: arrivesAtMinutes, incomplete: false });
    expect(activity.events).toContainEqual(expect.objectContaining({
        kind: 'arrival', name: 'Salt caravan', journeyId: 'caravan', localCarrierId: arrivedAssets[0].id,
        at: arrivesAtMinutes, to: expect.objectContaining({ id: destinationSiteId }),
    }));
    const [leg] = activity.legs;
    expect(leg).toMatchObject({ journeyId: 'caravan', beginning: 0.75, ending: 1 });
    const halfway = simulationSceneAt(activity, activity.start + 60);
    expect(halfway.markers).toEqual([{ routeId: leg.routeId, fraction: 0.875, label: 'Salt caravan' }]);
    expect(simulationSceneAt(activity, activity.end).caption).toContain('Salt caravan arrived');
    expect(simulationSceneAt(activity, activity.start + 60)).toEqual(halfway);
    const runtimeChart = runtime.get(simulation.worldId, { includeChart: true });
    expect(runtimeChart.chart.sites.map(site => site.id)).toContain(destinationSiteId);

    state.close();
    state = new MultihogRepository(root);
    runtime = new WorldSimulationRuntime({ database: state.database, repository: state, lore, app, userRoot: root });
    expect(runtime.timeline(simulation.worldId, { includePayload: false })[0].activity).toEqual(activity);
});

test('replay keeps the surrounding world and uses recorded roads without changing live geography', () => {
    const territory = { id: 'coast', label: 'Coast' };
    const world = {
        sites: [{ id: 'port', x: 8, y: 4, territories: [territory] }, { id: 'abbey', x: 7, y: 1 }],
        routes: [{ id: 'road', waypoints: [] }, { id: 'other', from: 'port', to: 'abbey' }],
        territories: [territory], traffic: { travelers: [] },
    };
    const road = { id: 'road', from: { id: 'port', label: 'Port', point: { x: 1, y: 4 } },
        to: { id: 'hamlet', label: 'Hamlet', point: { x: 2, y: 1 } }, bends: [{ x: 2, y: 4 }] };
    const replay = replayGeography({ geometry: [road], events: [] }, world);
    expect(replay.sites.map(site => site.id)).toEqual(['port', 'abbey', 'hamlet']);
    expect(replay.sites[0]).toMatchObject({ x: 1, territories: [territory] });
    expect(replay.routes).toEqual([expect.objectContaining({ waypoints: road.bends }), world.routes[1]]);
    expect(replay.territories).toEqual([territory]);
    expect(replay.traffic).toBeUndefined();
    expect(world.sites[0].x).toBe(8);
    expect(world.routes[0].waypoints).toEqual([]);
});

test('recorded fractions follow a bend in either direction and travelers are isolated by journey ID', () => {
    const activity = { events: [], legs: [
        { journeyId: 'a', name: 'Scout', routeId: 'road', from: 0, to: 480, beginning: 0, ending: 1 },
        { journeyId: 'b', name: 'Scout', routeId: 'road', from: 0, to: 480, beginning: 1, ending: 0 },
    ] };
    const road = chartRoad({ x: 0, y: 0 }, { x: 4, y: 4 }, [{ x: 0, y: 4 }]);
    expect(simulationSceneAt(activity, 120).markers.map(marker => marker.fraction)).toEqual([0.25, 0.75]);
    const first = simulationSceneAt(activity, 120, 'a').markers[0];
    const second = simulationSceneAt(activity, 120, 'b').markers[0];
    expect(road.pointAt(first.fraction)).toEqual({ x: 0, y: 2 });
    expect(road.pointAt(second.fraction)).toEqual({ x: 2, y: 4 });
});

test('a due claim rejects a concurrent schedule revision change', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'schedule-revision-start' });
    runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'schedule-revision-enable', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    state.database.prepare('UPDATE multihog_world_schedules SET next_run_at = 0 WHERE world_id = ?').run(simulation.worldId);
    const secondDatabase = new DatabaseSync(state.databasePath, { enableForeignKeyConstraints: true, timeout: 5000 });
    const originalExec = state.database.exec.bind(state.database);
    let injected = false;
    state.database.exec = sql => {
        if (!injected && sql === 'BEGIN IMMEDIATE') {
            injected = true;
            secondDatabase.prepare(`UPDATE multihog_world_schedules SET revision = revision + 1, options_json = ?
                WHERE world_id = ?`).run(JSON.stringify({ instruction: 'changed by another writer' }), simulation.worldId);
        }
        return originalExec(sql);
    };
    try {
        expect(() => runtime.queueDueSchedule(simulation.worldId)).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
        expect(state.database.prepare('SELECT count(*) AS count FROM multihog_world_generation_runs WHERE world_id = ?')
            .get(simulation.worldId).count).toBe(0);
    } finally {
        state.database.exec = originalExec;
        secondDatabase.close();
    }
});

test('an old failed tick does not disable a newer schedule revision', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Stale failure source', mutationId: 'stale-failure-source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Stale failure world', mutationId: 'stale-failure-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'stale-failure-start' });
    const [dueMap] = lore.listMaps({ scopeId: simulation.worldId });
    const scheduler = state.getStoredComponent('campaign', simulation.worldId, 'scheduler');
    const schedulerPayload = JSON.stringify({ ...scheduler.value, mapEvolutionNextDueBySite: { [dueMap.entryId]: 0 } });
    state.database.prepare(`UPDATE multihog_components SET revision = revision + 1, payload = ?, checksum = ?, updated_at = ?
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'scheduler'`)
        .run(schedulerPayload, createHash('sha256').update(schedulerPayload).digest('hex'), Date.now(), simulation.worldId);
    runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'stale-failure-enable', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    state.database.prepare('UPDATE multihog_world_schedules SET next_run_at = 0 WHERE world_id = ?').run(simulation.worldId);
    runtime.queueDueSchedule(simulation.worldId);
    const before = runtime.getSchedule(simulation.worldId);
    let changed = false, newer;
    const provider = { async *dispatch() {
        if (!changed) {
            changed = true;
            newer = runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
                expectedScheduleRevision: before.revision, mutationId: 'newer-schedule', enabled: true, advanceMinutes: 60, intervalMs: 2000,
                profileId: 'profile', expectedProfileRevision: 1, options: { instruction: 'newer schedule' } });
        }
        throw new Error('old provider failed');
    } };
    await runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        coordinator: { provider, directories, readSecret: () => 'fixture' } });
    expect(newer).toBeTruthy();
    expect(runtime.getSchedule(simulation.worldId)).toEqual(expect.objectContaining({ enabled: true, revision: newer.revision }));
});

test('continuous schedules resume durable jobs after restart and advance later ticks', async () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'schedule-start' });
    const schedule = runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'schedule-enable', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    expect(schedule).toEqual(expect.objectContaining({ enabled: true, revision: 1, advanceMinutes: 60 }));
    state.database.prepare('UPDATE multihog_world_schedules SET next_run_at = 0 WHERE world_id = ?').run(simulation.worldId);
    const scheduled = runtime.queueDueSchedule(simulation.worldId);
    expect(scheduled).toEqual(expect.objectContaining({ status: 'queued', chatId: null }));
    expect(runtime.getSchedule(simulation.worldId)).toEqual(expect.objectContaining({ enabled: true, revision: 2 }));

    const scheduler = new WorldSimulationScheduler({ runtime, coordinator: { provider } });
    await scheduler.runDue();
    expect(runtime.timeline(simulation.worldId)).toHaveLength(1);
    expect(runtime.get(simulation.worldId).status).toBe('ready');

    state.database.prepare('UPDATE multihog_world_schedules SET next_run_at = 0 WHERE world_id = ?').run(simulation.worldId);
    await scheduler.runDue();
    expect(runtime.timeline(simulation.worldId)).toHaveLength(2);
    expect(runtime.get(simulation.worldId).clock.label).toBe('Day 1, 10:00 AM');
    expect(state.database.prepare('SELECT count(*) AS count FROM chats').get().count).toBe(0);
    expect(() => runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'schedule-stale', enabled: false, advanceMinutes: 60, intervalMs: 1000 }))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    scheduler.stop();
});

test('a scheduled claim and its job roll back together before commit', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'atomic-schedule-start' });
    runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'atomic-schedule-enable', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    state.database.prepare('UPDATE multihog_world_schedules SET next_run_at = 0 WHERE world_id = ?').run(simulation.worldId);
    const now = Date.now();
    runtime.testHooks.beforeCommit = () => { throw new Error('injected schedule commit failure'); };
    expect(() => runtime.queueDueSchedule(simulation.worldId, now)).toThrow('injected schedule commit failure');
    delete runtime.testHooks.beforeCommit;
    expect(runtime.getSchedule(simulation.worldId)).toEqual(expect.objectContaining({ enabled: true, revision: 1, nextRunAt: 0 }));
    expect(state.database.prepare('SELECT count(*) AS count FROM multihog_world_generation_runs WHERE world_id = ?').get(simulation.worldId).count).toBe(0);
    const queued = runtime.queueDueSchedule(simulation.worldId, now);
    expect(queued).toEqual(expect.objectContaining({ worldId: simulation.worldId, chatId: null, status: 'queued' }));
    expect(runtime.getSchedule(simulation.worldId)).toEqual(expect.objectContaining({ enabled: true, revision: 2 }));
    expect(state.database.prepare('SELECT count(*) AS count FROM multihog_world_generation_runs WHERE world_id = ?').get(simulation.worldId).count).toBe(1);
});

test('the native fallback profile ID cannot be shadowed by a saved profile', () => {
    expect(() => state.saveGenerationProfile({ id: NATIVE_WORLD_PROFILE_ID, name: 'Reserved', provider: 'openai',
        config: {}, secretRefs: {}, expectedRevision: 0, mutationId: 'reserved-native-profile' }))
        .toThrow(expect.objectContaining({ code: 'RESERVED_PROFILE_ID' }));
    expect(state.database.prepare('SELECT 1 FROM multihog_generation_profiles WHERE id = ?').get(NATIVE_WORLD_PROFILE_ID)).toBeUndefined();
});

test('the acknowledged native connection can run an independent tick without a saved profile', async () => {
    const previous = app.getDocument('native-settings', 'current');
    const native = app.commitDocument({ type: 'native-settings', key: 'current', expectedRevision: previous?.revision || 0,
        mutationId: 'native-world-profile', value: { main_api: 'openai', oai_settings: {
            chat_completion_source: 'openrouter', openrouter_model: 'test-model', reasoning_effort: 'high',
            openrouter_providers: ['fixture'], openrouter_allow_fallbacks: false,
        }, api_key_openai: 'SECRET_SENTINEL', unrelated: 'UNRELATED_SENTINEL' } });
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'native-start' });
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'native-tick',
        profileId: NATIVE_WORLD_PROFILE_ID, expectedProfileRevision: native.revision, options: { advanceMinutes: 60 } });
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId, coordinator: { provider } });
    expect(result.run.status).toBe('finalized');
    expect(result.run.profile).toEqual(expect.objectContaining({ id: NATIVE_WORLD_PROFILE_ID, native: true,
        nativeSettingsRevision: native.revision }));
    expect(JSON.stringify(result.run.profile)).not.toContain('SECRET_SENTINEL');
    expect(JSON.stringify(result.run.profile)).not.toContain('UNRELATED_SENTINEL');
});

test('independent export rejects an active tick instead of capturing a moving world', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'active-export-start' });
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'active-export-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } });
    expect(() => exportIndependentWorld({ app, repository: state, worldId: simulation.worldId,
        title: 'Too early', mutationId: 'active-export', expected: { worldRevision: simulation.revision } }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SIMULATION_IN_PROGRESS' }));
});

test('a failed tick durably stops its continuous schedule', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'failure-start' });
    runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'failure-schedule', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'failure-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } });
    const job = runtime.claimNextJob(simulation.worldId);
    runtime.completeJob({ jobId: job.id, leaseToken: job.leaseToken, error: { code: 'TEST_FAILURE', message: 'Stop the schedule.' } });
    expect(runtime.get(simulation.worldId).status).toBe('failed');
    expect(runtime.getSchedule(simulation.worldId)).toEqual(expect.objectContaining({ enabled: false, revision: 2 }));
    const current = runtime.get(simulation.worldId);
    const reenabled = runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: current.revision,
        expectedScheduleRevision: current.schedule.revision, mutationId: 'failure-reenable', enabled: true,
        advanceMinutes: 60, intervalMs: 1000, profileId: 'profile', expectedProfileRevision: 1, options: {} });
    expect(reenabled.enabled).toBe(true);
    expect(runtime.get(simulation.worldId).status).toBe('ready');
});

test('exact tick replay is bound to its original run instead of a later job', async () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'replay-start' });
    const firstInput = { worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'replay-first',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } };
    const first = runtime.queueTick(firstInput);
    await runWorldSimulationTick({ runtime, worldId: simulation.worldId, coordinator: { provider } });
    const second = runtime.queueTick({ ...firstInput, expectedRevision: simulation.revision + 1, mutationId: 'replay-second' });
    await expect(runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        jobId: first.jobId, runId: second.runId, coordinator: { provider } })).rejects.toThrow(expect.objectContaining({ code: 'WORLD_SIMULATION_RUN_MISMATCH' }));
    const runOnly = await runWorldSimulationTick({ runtime, worldId: simulation.worldId, runId: first.runId, coordinator: { provider } });
    expect(runOnly.run).toEqual(expect.objectContaining({ id: first.runId, status: 'finalized' }));
    const replay = runtime.queueTick(firstInput);
    expect(replay.runId).toBe(first.runId);
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        jobId: replay.jobId, runId: replay.runId, coordinator: { provider } });
    expect(result.run).toEqual(expect.objectContaining({ id: first.runId, status: 'finalized' }));
    expect(state.database.prepare('SELECT status FROM multihog_world_generation_jobs WHERE id = ?').get(second.jobId).status).toBe('queued');
});

test('a due schedule does not consume an unrelated active tick', async () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'contended-start' });
    runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'contended-schedule', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'contended-manual',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } });
    state.database.prepare('UPDATE multihog_world_schedules SET next_run_at = 0 WHERE world_id = ?').run(simulation.worldId);
    expect(() => runtime.queueDueSchedule(simulation.worldId)).toThrow(expect.objectContaining({ code: 'WORLD_SIMULATION_IN_PROGRESS' }));
    expect(runtime.getSchedule(simulation.worldId).revision).toBe(1);
    await runWorldSimulationTick({ runtime, worldId: simulation.worldId, coordinator: { provider } });
    expect(runtime.queueDueSchedule(simulation.worldId)).toEqual(expect.objectContaining({ status: 'queued', chatId: null }));
    expect(runtime.getSchedule(simulation.worldId).revision).toBe(2);
});

test('interrupted claims fail terminally at the bounded retry limit', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'exhausted-start' });
    runtime.setSchedule({ worldId: simulation.worldId, expectedWorldRevision: simulation.revision,
        expectedScheduleRevision: 0, mutationId: 'exhausted-schedule', enabled: true, advanceMinutes: 60, intervalMs: 1000,
        profileId: 'profile', expectedProfileRevision: 1, options: {} });
    const queued = runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'exhausted-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 } });
    runtime.claimNextJob(simulation.worldId);
    state.database.prepare('UPDATE multihog_world_generation_jobs SET attempt_count = 4, lease_expires_at = 0 WHERE id = ?').run(queued.jobId);
    expect(() => runtime.claimNextJob(simulation.worldId)).not.toThrow();
    expect(state.database.prepare('SELECT status, error_json FROM multihog_world_generation_jobs WHERE id = ?').get(queued.jobId))
        .toEqual(expect.objectContaining({ status: 'failed' }));
    expect(runtime.getGenerationRun(queued.runId).status).toBe('failed');
    expect(runtime.get(simulation.worldId).status).toBe('failed');
    expect(runtime.getSchedule(simulation.worldId).enabled).toBe(false);
});

test('independent world UUIDs cannot use chat history or generic scope APIs', () => {
    installWorld(chats, lore, { ownerKey: 'fixture', name: 'Ownership source', mutationId: 'ownership-source', world: SALT_BELOW });
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'ownership-world' });
    const worldId = simulation.worldId;
    const before = lore.getScopeState(worldId);
    for (const read of [() => state.listTrackerHistory(worldId), () => state.listEvolutionHistory(worldId)]) {
        expect(read).toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    }
    expect(() => state.changeTrackerHistory({ chatId: worldId, expectedRevision: runtime.get(worldId).componentRevisions.tracker,
        mutationId: 'world-history-forbidden', token: 'invalid', action: 'clear' }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    expect(() => lore.deleteScope(worldId)).toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    expect(() => lore.saveScopeState({ scopeId: worldId, mutationId: 'world-scope-forbidden', expectedRevision: before.revision, state: {} }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    expect(() => lore.commitEntries({ scopeId: worldId, mutationId: 'world-entry-forbidden', operations: [] }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    expect(lore.getScopeState(worldId)).toEqual(before);
});

test('chat-only writes and independent scope retargeting are rejected', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'scope-start' });
    expect(() => state.commitComponent({ scope: 'campaign', scopeId: simulation.worldId, component: 'tracker', expectedRevision: 1,
        mutationId: 'chat-only-world-write', operations: [{ type: 'set', path: 'currentMemo', value: '' }] }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    const config = state.getComponent('campaign', simulation.worldId, 'campaign-config');
    expect(() => state.applyWorldComponentWrite({ scope: 'campaign', scopeId: simulation.worldId, component: 'campaign-config',
        expectedRevision: config.revision, mutationId: 'scope-retarget', operations: [{ type: 'set', path: 'lorebookScopeId', value: 'other-scope' }] }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    const owner = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Scope owner', messages: [], mutationId: 'scope-owner' });
    const ownerConfig = state.getComponent('campaign', owner.chatId, 'campaign-config');
    expect(() => state.commitComponent({ scope: 'campaign', scopeId: owner.chatId, component: 'campaign-config',
        expectedRevision: ownerConfig.revision, mutationId: 'owner-retargets-world', operations: [
            { type: 'set', path: 'lorebookScopeId', value: simulation.worldId },
        ] })).toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    expect(() => state.clearTracker({ chatId: simulation.worldId, expectedRevision: 1, mutationId: 'clear-world-tracker' }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
    const expectedRevisions = Object.fromEntries(Object.values(MULTIHOG_COMPONENTS).map(component => [component, 0]));
    expect(() => state.resetConfiguration({ chatId: simulation.worldId, expectedRevisions, mutationId: 'reset-world-configuration' }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
});

test('independent export requires an explicit world-owned campaign configuration', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'missing-config-start' });
    state.database.prepare(`DELETE FROM multihog_components
        WHERE scope_type='campaign' AND scope_id=? AND component_name='campaign-config'`).run(simulation.worldId);
    expect(() => exportIndependentWorld({ app, repository: state, worldId: simulation.worldId,
        title: 'Missing owner', mutationId: 'missing-config-export', expected: { worldRevision: simulation.revision } }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SCOPE_OWNERSHIP_REQUIRED' }));
});

test('independent world noop ticks reject concurrent map-book edits without advancing watermarks', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Noop race source', mutationId: 'noop-race-source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'Noop race', mutationId: 'noop-race-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'noop-race-start' });
    const [map] = lore.listMaps({ scopeId: simulation.worldId });
    const schedulerBefore = state.getStoredComponent('campaign', simulation.worldId, 'scheduler');
    runtime.queueTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'noop-race-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { siteIds: [map.entryId], advanceMinutes: 60 } });
    let editedBook;
    const provider = { async *dispatch() {
        const book = lore.getBook(map.book);
        const firstKey = Object.keys(book.entries)[0];
        book.entries[firstKey].comment += ' (concurrent edit)';
        lore.replaceBook(map.book, book, { expectedRevision: lore.getBookRevision(map.book) });
        editedBook = lore.getBook(map.book);
        yield { type: 'delta', text: JSON.stringify({ noop: true }) };
    } };
    const result = await runWorldSimulationTick({ runtime, worldId: simulation.worldId,
        coordinator: { provider, directories, readSecret: () => 'fixture' } });
    expect(result.run.status).toBe('failed');
    expect(result.run.error).toEqual(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(lore.getBook(map.book)).toEqual(editedBook);
    expect(state.getStoredComponent('campaign', simulation.worldId, 'scheduler').value.mapEvolutionLastFiredBySite)
        .toEqual(schedulerBefore.value.mapEvolutionLastFiredBySite);
    expect(runtime.get(simulation.worldId).revision).toBe(simulation.revision);
});

test('deleting an active simulation removes its schedule, components, and scope while preserving the library world', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'delete-sim-start' });
    runtime.setSchedule({
        worldId: simulation.worldId, expectedWorldRevision: simulation.revision, expectedScheduleRevision: 0,
        mutationId: 'delete-sim-schedule', enabled: true, advanceMinutes: 60, intervalMs: 5000,
        profileId: 'profile', expectedProfileRevision: 1, options: {},
    });
    expect(runtime.list().some(item => item.worldId === simulation.worldId)).toBe(true);

    expect(() => runtime.delete({ worldId: simulation.worldId, expectedRevision: simulation.revision + 1, mutationId: 'delete-sim-stale' }))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));

    const deleted = runtime.delete({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'delete-sim-ok' });
    expect(deleted).toEqual({ deleted: true, simulationId: simulation.worldId, worldId: simulation.worldId, revision: simulation.revision });
    expect(runtime.list().some(item => item.worldId === simulation.worldId)).toBe(false);
    expect(state.database.prepare('SELECT 1 FROM multihog_world_schedules WHERE world_id = ?').get(simulation.worldId)).toBeUndefined();
    expect(state.database.prepare('SELECT 1 FROM multihog_components WHERE scope_type = \'campaign\' AND scope_id = ?').get(simulation.worldId)).toBeUndefined();
    expect(state.database.prepare('SELECT 1 FROM scope_state WHERE scope_id = ?').get(simulation.worldId)).toBeUndefined();
    expect(state.database.prepare('SELECT 1 FROM multihog_world_simulations WHERE id = ?').get(simulation.worldId)).toBeUndefined();
    expect(getWorldLibrary(app, saved.world.id).world.id).toBe(saved.world.id);

    // Exact retry replays the committed receipt.
    expect(runtime.delete({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'delete-sim-ok' })).toEqual(deleted);
});

test('deleting an active simulation refuses while a tick is actively running', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'delete-running-start' });
    runtime.queueTick({
        worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'delete-running-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 },
    });
    runtime.claimNextJob(simulation.worldId, { leaseMs: 60000 });
    expect(() => runtime.delete({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'delete-running-attempt' }))
        .toThrow(expect.objectContaining({ code: 'WORLD_SIMULATION_IN_PROGRESS' }));
    expect(runtime.list().some(item => item.worldId === simulation.worldId)).toBe(true);
});

test('cancelling an active tick stops the lease, prevents scheduler resume, and disables its schedule', () => {
    const simulation = runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'cancel-start' });
    runtime.setSchedule({
        worldId: simulation.worldId, expectedWorldRevision: simulation.revision, expectedScheduleRevision: 0,
        mutationId: 'cancel-schedule', enabled: true, advanceMinutes: 60, intervalMs: 5000,
        profileId: 'profile', expectedProfileRevision: 1, options: {},
    });
    const queued = runtime.queueTick({
        worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'cancel-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { advanceMinutes: 60 },
    });
    runtime.claimNextJob(simulation.worldId, { leaseMs: 60000 });
    expect(() => runtime.cancelActiveTick({ worldId: simulation.worldId, expectedRevision: simulation.revision + 1, mutationId: 'cancel-stale' }))
        .toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));

    const cancelled = runtime.cancelActiveTick({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'cancel-ok' });
    expect(cancelled).toEqual({ cancelled: true, worldId: simulation.worldId, runIds: [queued.runId], revision: simulation.revision });
    expect(runtime.getGenerationRun(queued.runId).status).toBe('aborted');
    expect(runtime.getGenerationRun(queued.runId).jobs[0].status).toBe('cancelled');
    expect(runtime.get(simulation.worldId).status).toBe('ready');
    expect(runtime.get(simulation.worldId).activeRun).toBeNull();
    expect(runtime.getSchedule(simulation.worldId).enabled).toBe(false);
    expect(runtime.claimNextJob(simulation.worldId)).toBeNull();

    // Deleting the world is now allowed immediately without waiting for lease expiry.
    expect(runtime.delete({ worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'cancel-then-delete' }).deleted).toBe(true);
});

test('independent tick streams bounded live reasoning progress while running and clears it after completion', async () => {
    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'CoT source', mutationId: 'cot-source', world: SALT_BELOW });
    const library = exportCampaignWorld({ app, repository: state, chatId: source.chatId, title: 'CoT world', mutationId: 'cot-export' });
    const simulation = runtime.create({ libraryWorldId: library.world.id, expectedLibraryRevision: library.world.revision, mutationId: 'cot-start' });
    const [map] = lore.listMaps({ scopeId: simulation.worldId });
    const queued = runtime.queueTick({
        worldId: simulation.worldId, expectedRevision: simulation.revision, mutationId: 'cot-tick',
        profileId: 'profile', expectedProfileRevision: 1, options: { siteIds: [map.entryId], advanceMinutes: 60 },
    });
    let snapshotMidRun = null;
    const cotProvider = {
        async *dispatch() {
            yield { type: 'reasoning', text: 'Checking grain stocks at Tristram. ' };
            yield { type: 'tool_call', id: 'tc-1', name: 'map_inspect', arguments: '{}' };
            yield { type: 'reasoning', text: 'Road remains open.' };
            snapshotMidRun = runtime.get(simulation.worldId).liveProgress;
            yield { type: 'delta', text: JSON.stringify({ noop: true }) };
        },
    };
    const result = await runWorldSimulationTick({
        runtime, worldId: simulation.worldId, jobId: queued.jobId, runId: queued.runId,
        coordinator: { provider: cotProvider, directories, readSecret: () => 'fixture' },
    });
    expect(result.run.status).toBe('finalized');
    expect(snapshotMidRun).toMatchObject({
        runId: queued.runId,
        reasoning: 'Checking grain stocks at Tristram. Road remains open.',
        toolCalls: ['map_inspect'],
    });
    expect(runtime.get(simulation.worldId).liveProgress).toBeNull();
});
