import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { installWorld } from '../src/multihog/world-package.js';
import { createBlankWorldLibrary } from '../src/multihog/world-library-create.js';
import {
    deleteWorldLibrary, duplicateWorldLibrary, exportCampaignWorld, exportIndependentWorld, getWorldLibrary,
    importWorldLibrary, launchWorldLibrary, listWorldLibrary, renameWorldLibrary,
} from '../src/multihog/world-library.js';
import { WorldSimulationRuntime } from '../src/multihog/world-simulation.js';
import { runWorldSimulationTick } from '../src/multihog/world-simulation-worker.js';
import { SALT_BELOW } from '../public/scripts/multihog/world-package.js';
import { userStateQuickCheckFailures } from '../src/user-state/quick-check.js';

let root, directories, app, chats, lore, state, runtime;

function openRepositories() {
    app = new AppStateRepository(root);
    chats = new ChatStateRepository(directories, { reconcileProjections: false });
    lore = new LorebookRepository(root);
    state = new MultihogRepository(root);
    runtime = new WorldSimulationRuntime({ database: state.database, repository: state, lore, app, userRoot: root });
    state.database.prepare(`INSERT OR IGNORE INTO multihog_generation_profiles(
        id, name, provider, config_json, secret_refs_json, revision, created_at, updated_at
    ) VALUES ('fuzz-profile', 'Fuzz', 'openai', '{}', '{}', 1, 1, 1)`).run();
}

function closeRepositories() {
    for (const repository of [state, chats, lore, app]) {
        try { repository?.close(); } catch { /* already closed during a reopen step */ }
    }
}

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-library-fuzz-'));
    directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
    openRepositories();
});

afterEach(() => {
    closeRepositories();
    fs.rmSync(root, { recursive: true, force: true });
});

function setField(chatId, component, path, value, mutationId) {
    return state.commitComponent({ scope: 'campaign', scopeId: chatId, component,
        expectedRevision: state.getComponent('campaign', chatId, component).revision,
        mutationId, operations: [{ type: 'set', path, value }] });
}

function snapshotMaps(chatId) {
    return JSON.stringify(lore.listMaps({ scopeId: chatId }).map(map => ({
        id: map.entryId, document: lore.getMap(map.entryId).document,
    })).sort((a, b) => a.id.localeCompare(b.id)));
}

test('seeded stateful library and simulation chain preserves identity, isolation and absolute time', async () => {
    let seed = 0x5eed1234;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
    };
    const shuffle = values => {
        const result = [...values];
        for (let index = result.length - 1; index > 0; index--) {
            const other = Math.floor(random() * (index + 1));
            [result[index], result[other]] = [result[other], result[index]];
        }
        return result;
    };
    const pick = values => values[Math.floor(random() * values.length)];

    const source = installWorld(chats, lore, { ownerKey: 'fixture', name: 'Fuzz source', mutationId: 'fuzz-source', world: SALT_BELOW });
    const route = structuredClone(lore.getScopeState(source.chatId).value.spatial.routes[0]);
    const departedAtMinutes = 2 * 1440 + 7 * 60;
    const arrivesAtMinutes = departedAtMinutes + 240;
    setField(source.chatId, 'tracker', 'currentMemo', '[TIME]\nCurrent Time: 09:00, Day 3\n[/TIME]\nPrivate fuzz note.', 'fuzz-clock');
    setField(source.chatId, 'map', 'mapEvolutionJourneys', [{
        id: 'fuzz-caravan', status: 'in_transit', departureOperationId: 'fuzz-departure', arrivalOperationId: '',
        fromSiteId: route.from, toSiteId: route.to, connectionKind: 'route', routeId: route.id, distanceKm: route.distance,
        entryAreaId: route.fromAreaId, departedAtMinutes, departedAtLabel: '07:00, Day 3',
        travelMinutes: 240, arrivesAtMinutes, arrivesAtLabel: '11:00, Day 3', startProgress: 0.5,
        entityId: 'fuzz-caravan-entity', checkedJourneyIds: ['fuzz-crossing'],
        payload: {
            carrier: { id: 'fuzz-carrier', entity_id: 'fuzz-caravan-entity', kind: 'GROUP', name: 'Fuzz caravan',
                location: route.fromAreaId, state: 'ACTIVE', knowledge: 'KNOWN', count: 1, detail: 'World-owned carrier.' },
            cargo: [],
        },
        handoff: { observable: 'Fuzz caravan is on the road.', actorIntent: 'Deliver cargo.', sourceThreadIds: ['private-fuzz-thread'] },
    }], 'fuzz-journey');

    const base = exportCampaignWorld({ app, repository: state, chatId: source.chatId,
        title: 'Fuzz base', mutationId: 'fuzz-base-export' });
    const baseId = base.world.id;
    const protectedAdventure = launchWorldLibrary({ app, chats, lore, worldId: baseId, expectedWorldRevision: base.world.revision,
        ownerKey: 'fixture', name: 'Protected adventure', mutationId: 'fuzz-protected-launch' });
    const journeyRuntime = runtime.create({ libraryWorldId: baseId, expectedLibraryRevision: base.world.revision,
        mutationId: 'fuzz-journey-start' });
    importWorldLibrary(app, createBlankWorldLibrary({ title: 'Fuzz blank', premise: 'Independent author world.' }),
        { title: 'Fuzz blank', mutationId: 'fuzz-blank-import' });

    const basePackage = JSON.stringify(getWorldLibrary(app, baseId).world);
    const protectedMaps = snapshotMaps(protectedAdventure.chatId);
    const runtimeIds = new Set([journeyRuntime.worldId]);
    const libraryClock = new Map(), runtimeClock = new Map();

    function assertCaravanTiming(journey) {
        expect(journey.departedAtMinutes).toBe(departedAtMinutes);
        expect(journey.arrivesAtMinutes).toBe(arrivesAtMinutes);
    }

    function assertJourneys(journeys) {
        for (const journey of journeys || []) {
            expect(Number.isSafeInteger(journey.departedAtMinutes)).toBe(true);
            expect(Number.isSafeInteger(journey.arrivesAtMinutes)).toBe(true);
            expect(journey.arrivesAtMinutes).toBeGreaterThanOrEqual(journey.departedAtMinutes);
            if (journey.id === 'fuzz-caravan') assertCaravanTiming(journey);
        }
    }

    function assertInvariants() {
        const summaries = listWorldLibrary(app);
        const ids = summaries.map(world => world.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toContain(baseId);
        expect(JSON.stringify(getWorldLibrary(app, baseId).world)).toBe(basePackage);
        expect(snapshotMaps(protectedAdventure.chatId)).toBe(protectedMaps);
        const packages = summaries.map(summary => getWorldLibrary(app, summary.id).world);
        expect(new Set(packages.map(world => world.geography.worldId)).size).toBe(packages.length);
        for (const world of packages) {
            if (!libraryClock.has(world.id)) libraryClock.set(world.id, world.simulation.clock.minutes);
            expect(world.simulation.clock.minutes).toBeGreaterThanOrEqual(libraryClock.get(world.id));
            libraryClock.set(world.id, world.simulation.clock.minutes);
            assertJourneys(world.simulation.map.mapEvolutionJourneys);
        }
        for (const id of runtimeIds) {
            const current = runtime.get(id);
            expect(current.chatId).toBeNull();
            if (!runtimeClock.has(id)) runtimeClock.set(id, current.clock.minutes);
            expect(current.clock.minutes).toBeGreaterThanOrEqual(runtimeClock.get(id));
            runtimeClock.set(id, current.clock.minutes);
            assertJourneys(current.journeys);
        }
        expect(chats.listChats({}).some(chat => runtimeIds.has(chat.chatId))).toBe(false);
    }

    let step = 0;
    const mutation = name => `fuzz-${name}-${step}`;
    const summaries = () => listWorldLibrary(app);
    const mutable = () => summaries().filter(world => world.id !== baseId);

    const handlers = {
        create: async () => {
            const title = `Fuzz created ${step}`;
            const result = importWorldLibrary(app, createBlankWorldLibrary({ title, premise: 'Fuzz author world.' }),
                { title, mutationId: mutation('create') });
            expect(result.world.id).not.toBe(baseId);
        },
        rename: async () => {
            const target = pick(mutable());
            expect(target).toBeTruthy();
            const result = renameWorldLibrary(app, target.id, { title: `${target.title} renamed ${step}`,
                expectedRevision: target.revision, mutationId: mutation('rename') });
            expect(result.world.id).toBe(target.id);
            expect(result.world.revision).toBe(target.revision + 1);
        },
        duplicate: async () => {
            const target = pick(summaries());
            const result = duplicateWorldLibrary(app, target.id, { expectedRevision: target.revision, mutationId: mutation('duplicate') });
            expect(result.world.id).not.toBe(target.id);
            expect(getWorldLibrary(app, target.id).world.revision).toBe(target.revision);
        },
        delete: async () => {
            const target = pick(mutable());
            expect(target).toBeTruthy();
            const result = deleteWorldLibrary(app, target.id, { expectedRevision: target.revision, mutationId: mutation('delete') });
            expect(result.deleted).toBe(true);
            expect(summaries().some(world => world.id === target.id)).toBe(false);
        },
        launch: async () => {
            const target = pick(summaries());
            const result = launchWorldLibrary({ app, chats, lore, worldId: target.id, expectedWorldRevision: target.revision,
                ownerKey: 'fixture', name: `Fuzz adventure ${step}`, mutationId: mutation('launch') });
            expect(result.chatId).not.toBe(protectedAdventure.chatId);
            expect(getWorldLibrary(app, target.id).world.revision).toBe(target.revision);
        },
        simulate: async () => {
            const target = pick(summaries());
            const beforeChats = chats.listChats({}).length;
            const result = runtime.create({ libraryWorldId: target.id, expectedLibraryRevision: target.revision,
                mutationId: mutation('simulate') });
            expect(result.chatId).toBeNull();
            expect(chats.listChats({})).toHaveLength(beforeChats);
            runtimeIds.add(result.worldId);
        },
        tick: async () => {
            const id = journeyRuntime.worldId;
            const before = runtime.get(id);
            const [map] = lore.listMaps({ scopeId: id });
            expect(map).toBeTruthy();
            const mutationId = mutation('tick');
            runtime.queueTick({ worldId: id, expectedRevision: before.revision, mutationId,
                profileId: 'fuzz-profile', expectedProfileRevision: 1, options: { advanceMinutes: 60, siteIds: [map.entryId] } });
            const provider = { async *dispatch() {
                const area = lore.getMap(map.entryId).document.areas[0];
                yield { type: 'delta', text: JSON.stringify({ operation_id: `${mutationId}-operation`, operations: [{
                    op: 'SET_AREA', area_id: area.id, geometry_append: [`Fuzz tick ${step}`], evidence: 'EVOLVED', cause: 'Fuzz author change.',
                }] }) };
            } };
            const result = await runWorldSimulationTick({ runtime, worldId: id,
                coordinator: { provider, directories, readSecret: () => 'fixture' } });
            expect(result.run.status).toBe('finalized');
            expect(runtime.get(id).clock.minutes).toBe(before.clock.minutes + 60);
        },
        exportRuntime: async () => {
            const id = journeyRuntime.worldId;
            const current = runtime.get(id);
            const result = exportIndependentWorld({ app, repository: state, worldId: id, title: `Fuzz evolved ${step}`,
                mutationId: mutation('export-runtime'), expected: { worldRevision: current.revision,
                    scopeRevision: current.scopeRevision, globalRevision: current.globalRevision,
                    componentRevisions: current.componentRevisions, bookRevisions: current.bookRevisions } });
            expect(result.world.id).not.toBe(baseId);
            expect(result.world.simulation.clock.minutes).toBe(current.clock.minutes);
            expect(runtime.get(id).revision).toBe(current.revision);
        },
        reopen: async () => {
            const beforeLibrary = summaries().map(world => [world.id, world.revision]).sort();
            const beforeRuntimes = runtime.list().map(world => [world.worldId, world.revision]).sort();
            const beforeChats = chats.listChats({}).length;
            closeRepositories();
            openRepositories();
            expect(summaries().map(world => [world.id, world.revision]).sort()).toEqual(beforeLibrary);
            expect(runtime.list().map(world => [world.worldId, world.revision]).sort()).toEqual(beforeRuntimes);
            expect(chats.listChats({})).toHaveLength(beforeChats);
        },
    };

    async function runOperation(operation) {
        const handler = handlers[operation];
        if (!handler) throw new Error(`Unknown fuzz operation ${operation}`);
        return handler();
    }

    assertInvariants();
    const operations = ['create', ...shuffle(['rename', 'duplicate', 'delete', 'launch', 'simulate', 'tick', 'exportRuntime', 'reopen'])];
    for (step = 0; step < operations.length; step++) {
        const operation = operations[step];
        try {
            await runOperation(operation);
            assertInvariants();
            expect(userStateQuickCheckFailures(state.database)).toEqual([]);
        } catch (error) {
            error.message = `Fuzz step ${step} (${operation}, seed 0x5eed1234): ${error.message}`;
            throw error;
        }
    }
    expect(userStateQuickCheckFailures(state.database)).toEqual([]);
    expect(lore.verifySearchIndex()).toBe(true);
}, 30000);
