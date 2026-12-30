import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import { extractDungeonMapSection, parseDungeonMapDocument } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { LOCATION_MAPPING_SECTION_TAG } from '../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { MULTIHOG_COMPONENTS } from '../public/scripts/multihog/schema-registry.js';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { composeMapUpdaterUserPrompt, currentTimeFrom, executeMapUpdaterJob } from '../src/multihog/map-updater-executor.js';
import { MultihogRepository } from '../src/multihog/repository.js';

const SECRET = 'sk-test-secret-value';
const PREFIX = 'TestCamp';
const SITE = 'Hall of Bones';
const OCCUPANCY = {
    operation_id: 'occ-test-001',
    operations: [{
        op: 'SET_AREA',
        area_id: 'ossuary',
        knowledge: 'VISITED',
        geometry_append: ['The party tracks mud onto the ossuary floor.'],
        evidence: 'CONFIRMED',
        cause: 'The party entered the ossuary.',
    }],
};

function scriptedProvider(events, capture = {}, { classify = { action: 'UPDATE_EXISTING', site: SITE, reason: 'Occupancy update.' } } = {}) {
    return {
        async *dispatch(request) {
            capture.last = request;
            capture.requests = capture.requests || [];
            capture.requests.push(request);
            if (request.purpose === 'map-updater:classify') {
                yield { type: 'delta', text: JSON.stringify(classify) };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            for (const event of events) yield event;
        },
    };
}

function exitScopeProvider(requests, leakedDestination, guideDeparture) {
    return { async *dispatch(request) {
        if (request.purpose === 'map-updater:classify') {
            yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: SITE, reason: 'Moved.' }) };
            yield { type: 'done', finishReason: 'stop' };
            return;
        }
        requests.push(request);
        const prompt = String(request.messages[1]?.content || '');
        const output = prompt.includes('SITE EXIT CLEANUP')
            ? (prompt.startsWith('CORRECTION PASS') ? guideDeparture : leakedDestination)
            : { noop: true };
        yield { type: 'delta', text: JSON.stringify(output) };
        yield { type: 'done', finishReason: 'stop' };
    } };
}

function correctionProvider(requests, invalid, corrected, classifySite = SITE) {
    let occupancyCalls = 0;
    return { async *dispatch(request) {
        if (request.purpose === 'map-updater:classify') {
            yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: classifySite, reason: 'Update.' }) };
            yield { type: 'done', finishReason: 'stop' };
            return;
        }
        requests.push(request);
        occupancyCalls++;
        yield { type: 'delta', text: JSON.stringify(occupancyCalls === 1 ? invalid : corrected) };
        yield { type: 'done', finishReason: 'stop' };
    } };
}

function occupancyRequest(capture) {
    return (capture.requests || []).find(request =>
        (request.messages || []).some(message => String(message.content || '').includes('UPDATE THE ATTACHED MAP')));
}

describe('server-owned Map Updater execution', () => {
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chat;

    function open() {
        app = new AppStateRepository(directories.root);
        lore = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        multihog = new MultihogRepository(directories.root);
    }

    function close() {
        multihog?.close(); multihog = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
    }

    function readSecret(_directories, key) {
        return key === 'api_key_openrouter' ? SECRET : '';
    }

    function commit(component, operations, mutationId) {
        const current = multihog.getComponent('campaign', chat.chatId, component);
        return multihog.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component,
            expectedRevision: current.revision,
            mutationId,
            operations,
        });
    }

    function seedLocationsBook(bookName = `${PREFIX}_Locations`, scopeId = chat.chatId, kind = 'DUNGEON') {
        commit(MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG, [
            { type: 'set', path: 'routerCampaignPrefix', value: PREFIX },
        ], `seed-prefix:${bookName}`);
        lore.replaceBook(bookName, {
            entries: {
                0: {
                    uid: 0,
                    key: [SITE],
                    comment: SITE,
                    content: `[CORE]\nA bone-lined hall.\n[/CORE]\n[MAP]\n${JSON.stringify({
                        version: 3,
                        site: SITE,
                        kind,
                        areas: [{
                            id: 'ossuary',
                            name: 'Ossuary',
                            knowledge: 'UNREVEALED',
                            geometry: ['Dust and stacked femurs.'],
                            connections: [],
                        }],
                        assets: [],
                    }, null, 2)}\n[/MAP]`,
                    extensions: { rpgCategory: 'LOC' },
                },
            },
        }, { scopeId });
    }

    function mapDocument(bookName = `${PREFIX}_Locations`) {
        const book = lore.getBook(bookName);
        const entry = Object.values(book.entries)[0];
        return lore.getMap(entry.extensions.multihogStableId).document;
    }

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-map-updater-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
        open();
        chat = chats.createChat({
            kind: 'character', ownerKey: 'sera', name: 'Campaign',
            messages: [], mutationId: 'create-chat',
        });
        fs.writeFileSync(path.join(directories.root, 'secrets.json'), JSON.stringify({ api_key_openrouter: SECRET }));
        commit(MULTIHOG_COMPONENTS.TRACKER, [
            { type: 'set', path: 'currentMemo', value: '[TIME]\nDay 1, 06:00\n[/TIME]' },
        ], 'seed-memo');
    });

    afterEach(() => {
        close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    function queue() {
        const profile = multihog.saveGenerationProfile({
            name: 'Narrator', provider: 'openrouter', config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'create-profile',
        });
        return chats.queueGeneration({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'queue-map-updater-turn',
            userMessage: { name: 'Player', is_user: true, mes: 'Enter the ossuary.' },
            profileId: profile.id,
        });
    }

    function finalizeTurn(location = `${SITE}, Ossuary`, narrative = 'Cormac steps into the ossuary.') {
        const queued = queue();
        const pre = multihog.claimNextJob();
        multihog.completeJob({ jobId: pre.id, leaseToken: pre.leaseToken });
        new GenerationCoordinator(multihog).runOnce();
        const narrator = multihog.claimNextJob({ kinds: ['narrator'] });
        chats.finalizeGeneration({
            runId: queued.runId, jobId: narrator.id, leaseToken: narrator.leaseToken,
            mutationId: 'finalize-map-updater-turn',
            payload: {
                name: 'Narrator',
                is_user: false,
                mes: `${narrative}\n\n(Location: ${location})`,
            },
        });
        return queued;
    }

    function worker(events, capture = {}) {
        return new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret,
            provider: scriptedProvider(events, capture),
        });
    }

    function claimUpdater(location = `${SITE}, Ossuary`, narrative) {
        const queued = finalizeTurn(location, narrative);
        multihog.database.prepare("UPDATE multihog_generation_jobs SET status = 'succeeded' WHERE run_id = ? AND kind <> 'map-updater'")
            .run(queued.runId);
        return multihog.claimNextJob({ kinds: ['map-updater'] });
    }

    test('uses the latest narrative timestamp and preserves the memo fallback', () => {
        const settings = { currentMemo: '[TIME]\nCurrent Time: 08:00 AM, Day 1\n[/TIME]' };
        const recentStory = [
            'Narrator: The earlier room settles.\n*Level 1 | 08:10 AM, Day 1*',
            'Player: I enter the archives.',
            'Narrator: The latest hall falls quiet.\n*Level 1 | 08:15 AM, Day 1*',
        ].join('\n\n');
        expect(currentTimeFrom(settings, recentStory)).toBe('08:15 AM, Day 1');
        expect(currentTimeFrom(settings, 'Narrator: No clock appears here.')).toBe('08:00 AM, Day 1');
    });

    test('places current-site story scope before the recent story', () => {
        const prompt = composeMapUpdaterUserPrompt({
            context: { siteRoot: 'Archives', document: { kind: 'INTERIOR', areas: [], assets: [] } },
            currentLocation: 'Archives, Entrance Hall',
        }, { recentStory: 'Narrator: Earlier landing geometry.', memo: '', currentTime: '08:00 AM, Day 1' });
        const scope = 'Do not copy direct-host, gateway, exterior, or pre-entry geometry into this child map';
        const catchUp = 'Earlier story may establish catch-up facts inside this same map';
        expect(prompt).toContain(scope);
        expect(prompt).toContain(catchUp);
        expect(prompt.indexOf(scope)).toBeLessThan(prompt.indexOf('Narrator: Earlier landing geometry.'));
    });

    test('automatic occupancy marks offered Narrator options as unchosen in the real request', async () => {
        seedLocationsBook();
        const job = claimUpdater(SITE, 'Cormac steps into the ossuary.\n<choices>\n<button>Ring the Old Pilgrim Bell</button>\n<button>Leave</button>\n</choices>');
        const capture = {};
        await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: JSON.stringify(OCCUPANCY) }], capture) });
        const request = occupancyRequest(capture);
        const prompt = (request.messages || []).map(message => String(message.content || '')).join('\n');
        expect(prompt.match(/Do not copy direct-host/g)).toHaveLength(1);
        expect(prompt).toContain('OFFERED OPTION TEXT — not evidence of selection, observation, or completion; a later explicit Narrator outcome controls:');
        expect(prompt).toContain('- Ring the Old Pilgrim Bell\n- Leave\nEND OFFERED OPTION TEXT');
        expect(prompt).toContain('cannot alone justify ADD_ASSET, KNOWN, observed:true, or a thread');
    });

    test('automatic occupancy rejects a hosted gateway alias atomically before correction', async () => {
        const gatewayName = 'Old Ecclesiastical Quarter and the Pilgrims’ Landing';
        const childRoot = `${SITE} :: ${gatewayName} :: Archives`;
        const book = `${PREFIX}_Locations`;
        commit(MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG, [
            { type: 'set', path: 'routerCampaignPrefix', value: PREFIX },
        ], 'seed-hosted-prefix');
        lore.replaceBook(book, { entries: {} }, { scopeId: chat.chatId });
        const created = lore.commitEntries({
            scopeId: chat.chatId,
            mutationId: 'seed-hosted-occupancy-guard',
            expectedScopeRevision: lore.getScopeState(chat.chatId).revision,
            operations: [
                { op: 'create', book, category: 'LOC', label: SITE, keys: [SITE],
                    fields: { Overview: 'A ruined keep.' },
                    map: { document: { version: 3, site: SITE, kind: 'SETTLEMENT', areas: [
                        { id: 'ossuary', name: gatewayName, knowledge: 'KNOWN', geometry: ['Stone steps.'], connections: [] },
                    ], assets: [] } } },
                { op: 'create', book, category: 'LOC', label: 'Archives', parentId: '$created:0',
                    fields: { Overview: 'A dry archive.' },
                    map: { document: { version: 3, site: childRoot, kind: 'INTERIOR', hostSite: SITE,
                        hostBrief: 'Above the steps.', areas: [
                            { id: 'nave', name: 'Entrance Hall', knowledge: 'UNREVEALED', geometry: [], connections: [] },
                        ], assets: [] }, hosting: { hostEntryId: '$created:0', hostAreaId: 'ossuary' } } },
            ],
        });
        const childId = created.created[1].id;
        const job = claimUpdater(`${childRoot}, Entrance Hall`);
        const valid = { op: 'SET_AREA', area_id: 'nave', knowledge: 'VISITED',
            evidence: 'CONFIRMED', cause: 'The party entered the archive.' };
        const invalid = { operation_id: 'hosted-gateway-1', operations: [valid, {
            op: 'ADD_AREA', name: gatewayName, knowledge: 'VISITED', geometry: ['Exterior geometry.'],
            connections: ['nave'], evidence: 'CONFIRMED', cause: 'The earlier landing remained outside.',
        }], chronicles: [{ area_id: gatewayName, text: 'The earlier landing remained outside.' }] };
        const corrected = { operation_id: 'hosted-gateway-1', operations: [valid] };
        const requests = [];
        await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: correctionProvider(requests, invalid, corrected, childRoot) });
        expect(requests).toHaveLength(2);
        expect(requests[1].messages[1].content).toContain('HOST_GATEWAY_AREA_CONFLICT');
        const stored = lore.getMap(childId);
        expect(stored.document.areas.map(area => area.name)).toEqual(['Entrance Hall']);
        expect(stored.document.areas[0].knowledge).toBe('VISITED');
        expect(stored.operationIds).toContainEqual(expect.objectContaining({ id: 'hosted-gateway-1' }));
        expect(lore.readEntries([childId])[0].entry.content).not.toContain('The earlier landing remained outside.');
        expect(multihog.getGenerationRun(job.runId).jobs.find(item => item.id === job.id).output)
            .toMatchObject({ ok: true, changed: true });
    });

    test('correction feedback includes complete rejected operations beyond the excerpt', async () => {
        seedLocationsBook();
        const job = claimUpdater();
        const requests = [];
        const invalid = {
            operation_id: 'long-correction-1',
            operations: [
                { op: 'SET_AREA', area_id: 'ossuary', geometry_append: ['x'.repeat(1400)],
                    evidence: 'CONFIRMED', cause: 'Long but valid geometry.' },
                { op: 'ADD_AREA', name: 'Invalid Room', knowledge: 'UNREVEALED', detail: 'not allowed',
                    evidence: 'CONFIRMED', cause: 'Invalid detail.' },
            ],
        };
        const corrected = { operation_id: 'long-correction-1', operations: [OCCUPANCY.operations[0]] };
        const provider = correctionProvider(requests, invalid, corrected);

        await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider });

        expect(requests).toHaveLength(2);
        const correction = requests[1].messages[1].content;
        expect(correction).toContain('PREVIOUS OUTPUT EXCERPT (up to 1000 characters)');
        expect(correction).toContain('COMPLETE REJECTED OPERATIONS (untruncated)');
        expect(correction).toContain('Do not copy direct-host, gateway, exterior, or pre-entry geometry into this child map');
        expect(correction).toContain('"name": "Invalid Room"');
        expect(correction).toContain('"detail": "not allowed"');
        expect(correction).not.toContain('Long but valid geometry.');
        expect(mapDocument().areas.some(area => area.name === 'Invalid Room')).toBe(false);
        expect(mapDocument().areas[0].knowledge).toBe('VISITED');
        expect(multihog.getGenerationRun(job.runId).jobs.find(item => item.id === job.id).output)
            .toMatchObject({ ok: true, changed: true });
        const entry = Object.values(lore.getBook(`${PREFIX}_Locations`).entries)[0];
        expect(lore.getMap(entry.extensions.multihogStableId).operationIds)
            .toContainEqual(expect.objectContaining({ id: 'long-correction-1' }));
    });

    test('adds an unentered building without a correction request for the redundant default', async () => {
        seedLocationsBook(undefined, undefined, 'SETTLEMENT');
        const job = claimUpdater();
        const capture = {};
        const transaction = {
            operation_id: 'add-house',
            operations: [{
                op: 'ADD_ASSET',
                kind: 'BUILDING',
                name: 'Aline\'s House',
                location: 'ossuary',
                state: 'ACTIVE',
                knowledge: 'KNOWN',
                notEntered: true,
                detail: 'A small cottage with a propped pane.',
                cause: 'The party saw the cottage.',
                evidence: 'CONFIRMED',
            }],
        };
        await executeMapUpdaterJob({
            repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: JSON.stringify(transaction) }], capture),
        });
        expect(capture.requests.filter(request => request.purpose === 'map-updater')).toHaveLength(1);
        expect(mapDocument().assets).toEqual([expect.objectContaining({ name: 'Aline\'s House', notEntered: true })]);
    });

    test('names the [CHARACTER] player and [PARTY] companions as never-assets in the review prompt', async () => {
        seedLocationsBook();
        commit(MULTIHOG_COMPONENTS.TRACKER, [{
            type: 'set',
            path: 'currentMemo',
            value: '[CHARACTER]\nRambo (Rim Marine): 23/23 HP\nStatus: Healthy\n[/CHARACTER]\n'
                + '[PARTY]\nSeraphina: 42/42 HP\nStatus: Healthy\n[/PARTY]',
        }], 'seed-player-memo');
        const job = claimUpdater();
        const capture = {};
        await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: JSON.stringify(OCCUPANCY) }], capture) });
        const request = occupancyRequest(capture);
        const prompt = (request.messages || []).map(message => String(message.content || '')).join('\n');
        expect(prompt).toContain('PLAYER & PARTY (must not exist as assets)');
        expect(prompt).toContain('Player character (from the memo [CHARACTER] sheet');
        expect(prompt).toContain('Rambo');
        expect(prompt).toContain('- Seraphina');
    });

    test('reads arbitrary scoped book names and ignores a matching prefix book owned by another scope', async () => {
        seedLocationsBook('The River Atlas');
        seedLocationsBook(`${PREFIX}_Locations`, 'foreign-scope');
        const job = claimUpdater();
        await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: JSON.stringify(OCCUPANCY) }]) });
        expect(mapDocument('The River Atlas').areas[0].knowledge).toBe('VISITED');
        expect(mapDocument().areas[0].knowledge).toBe('UNREVEALED');
        expect(lore.listScopeBooks(chat.chatId)).toEqual(['The River Atlas']);
    });

    test('duplicate canonical map roots fail closed instead of choosing a book', async () => {
        seedLocationsBook('First Atlas'); seedLocationsBook('Second Atlas');
        const job = claimUpdater();
        await expect(executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: JSON.stringify(OCCUPANCY) }]) }))
            .rejects.toMatchObject({ code: 'MAP_SITE_AMBIGUOUS' });
        expect(mapDocument('First Atlas').areas[0].knowledge).toBe('UNREVEALED');
        expect(mapDocument('Second Atlas').areas[0].knowledge).toBe('UNREVEALED');
    });

    test('pre-commit failure rolls back map, operation marker, watermark and job result together', async () => {
        seedLocationsBook();
        const job = claimUpdater();
        const before = lore.getBook(`${PREFIX}_Locations`);
        const scheduler = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER);
        multihog.testHooks.beforeCommit = () => { throw new Error('atomic map failure'); };
        await expect(executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: JSON.stringify(OCCUPANCY) }]) }))
            .rejects.toThrow('atomic map failure');
        delete multihog.testHooks.beforeCommit;
        expect(lore.getBook(`${PREFIX}_Locations`)).toEqual(before);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER)).toEqual(scheduler);
        expect(lore.listHistory(chat.chatId)).toHaveLength(0);
        expect(multihog.getGenerationRun(job.runId).jobs.find(item => item.id === job.id).status).toBe('running');
        await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: JSON.stringify(OCCUPANCY) }]) });
        expect(mapDocument().areas[0].knowledge).toBe('VISITED');
        expect(lore.listHistory(chat.chatId)).toHaveLength(1);
    });

    test('a hand edit during the provider response is retained and rejects the stale map transaction', async () => {
        seedLocationsBook();
        const job = claimUpdater();
        let edited;
        const provider = { async *dispatch(request) {
            if (request.purpose === 'map-updater:classify') {
                yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: SITE, reason: 'Update.' }) };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            const book = lore.getBook(`${PREFIX}_Locations`);
            book.entries[0].content += '\nA manual lore edit must survive.';
            lore.replaceBook(`${PREFIX}_Locations`, book, { expectedRevision: lore.getBookRevision(`${PREFIX}_Locations`) });
            edited = lore.getBook(`${PREFIX}_Locations`);
            yield { type: 'delta', text: JSON.stringify(OCCUPANCY) };
        } };
        await expect(executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider }))
            .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        expect(lore.getBook(`${PREFIX}_Locations`)).toEqual(edited);
        expect(mapDocument().areas[0].knowledge).toBe('UNREVEALED');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision).toBe(0);
    });

    test.each([JSON.stringify(OCCUPANCY), '{"noop":true}'])('a scope edit during response %s rejects completion without advancing watermarks', async response => {
        seedLocationsBook();
        const job = claimUpdater();
        const before = lore.getBook(`${PREFIX}_Locations`);
        let changed;
        const provider = { async *dispatch(request) {
            if (request.purpose === 'map-updater:classify') {
                yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: SITE, reason: 'Update.' }) };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            const scope = lore.getScopeState(chat.chatId);
            const id = lore.catalog({ scopeId: chat.chatId })[0].id;
            lore.saveScopeState({ scopeId: chat.chatId, mutationId: 'manual-pin', expectedRevision: scope.revision,
                state: { ...scope.value, pinnedRouterKeys: [id] } });
            changed = lore.getScopeState(chat.chatId);
            yield { type: 'delta', text: response };
        } };
        await expect(executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider }))
            .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        expect(lore.getScopeState(chat.chatId)).toEqual(changed);
        expect(lore.getBook(`${PREFIX}_Locations`)).toEqual(before);
        expect(lore.listHistory(chat.chatId)).toEqual([]);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision).toBe(0);
        expect(multihog.getGenerationRun(job.runId).jobs.find(item => item.id === job.id).status).toBe('running');
    });

    test('a no-op cannot acknowledge a map edited during the response', async () => {
        seedLocationsBook();
        const job = claimUpdater();
        let edited;
        const provider = { async *dispatch(request) {
            if (request.purpose === 'map-updater:classify') {
                yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: SITE, reason: 'Update.' }) };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            const book = lore.getBook(`${PREFIX}_Locations`);
            book.entries[0].content += '\nA concurrent hand edit.';
            lore.replaceBook(`${PREFIX}_Locations`, book, { expectedRevision: lore.getBookRevision(`${PREFIX}_Locations`) });
            edited = lore.getBook(`${PREFIX}_Locations`);
            yield { type: 'delta', text: '{"noop":true}' };
        } };
        await expect(executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider }))
            .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        expect(lore.getBook(`${PREFIX}_Locations`)).toEqual(edited);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision).toBe(0);
    });

    test('a tracker update during generation does not discard the map updater result', async () => {
        seedLocationsBook();
        const job = claimUpdater();
        let tracker;
        const provider = { async *dispatch(request) {
            if (request.purpose === 'map-updater:classify') {
                yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: SITE, reason: 'Update.' }) };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            commit(MULTIHOG_COMPONENTS.TRACKER, [{ type: 'set', path: 'currentMemo', value: '[PARTY]\nNew party member\n[/PARTY]' }], 'roster-edit');
            tracker = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
            yield { type: 'delta', text: JSON.stringify(OCCUPANCY) };
        } };
        const run = await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider });
        expect(run.jobs.find(item => item.id === job.id).status).toBe('succeeded');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER)).toEqual(tracker);
    });

    test('a scheduler change during generation rejects and reports the conflicting component', async () => {
        seedLocationsBook();
        const job = claimUpdater();
        const provider = { async *dispatch(request) {
            if (request.purpose === 'map-updater:classify') {
                yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: SITE, reason: 'Update.' }) };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            commit(MULTIHOG_COMPONENTS.SCHEDULER, [{ type: 'set', path: 'mapUpdaterLastRunChatLength', value: 99 }], 'scheduler-edit');
            yield { type: 'delta', text: JSON.stringify(OCCUPANCY) };
        } };
        const error = await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider })
            .then(() => null, failure => failure);
        expect(error).toMatchObject({ code: 'REVISION_CONFLICT', message: 'Component "scheduler" changed (0 → 1).' });
        const run = multihog.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
            error: { code: error.code, message: error.message } });
        expect(run.jobs.find(item => item.id === job.id).status).toBe('waiting_retry');
        expect(run.activity.map(item => item.stage)).toEqual(['updater-classify', 'updater-review', 'updater-save', 'revision-retry']);
        expect(run.activity.at(-1).detail).toBe('Component "scheduler" changed (0 → 1).');
        expect(mapDocument().areas[0].knowledge).toBe('UNREVEALED');
        expect(lore.listHistory(chat.chatId)).toEqual([]);
    });

    test('oversized UTF-8 output is isolated without committing any map or watermark or blocking future turns', async () => {
        seedLocationsBook();
        const job = claimUpdater();
        const provider = scriptedProvider([{ type: 'delta', text: '界'.repeat(700_000) }]);
        const result = await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider });
        expect(result.jobs.find(item => item.id === job.id)).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ ok: false, changed: false, action: 'ERROR', error: expect.objectContaining({ code: 'MAP_UPDATER_RESPONSE_TOO_LARGE' }) }),
        });
        expect(mapDocument().areas[0].knowledge).toBe('UNREVEALED');
        expect(lore.listHistory(chat.chatId)).toEqual([]);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision).toBe(0);
    });

    test('departure and arrival inspect their maps before either provider response', async () => {
        seedLocationsBook();
        const departedSite = 'Old Vault';
        const arrivalId = lore.catalog({ scopeId: chat.chatId })[0].id;
        const arrivalDoc = lore.getMap(arrivalId).document;
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'seed-departure', operations: [{
            op: 'create', book: 'Departure Atlas', category: 'LOC', label: departedSite,
            fields: { Overview: 'Departed site.' }, content: '', keys: [departedSite],
            map: { document: { ...structuredClone(arrivalDoc), site: departedSite } },
        }] });
        commit(MULTIHOG_COMPONENTS.MAP, [{ type: 'set', path: 'mapUpdaterLastSiteRoot', value: departedSite }], 'previous-site');
        const exitId = lore.catalog({ scopeId: chat.chatId }).find(row => row.label === departedSite).id;
        commit('campaign-config', [{ type: 'set', path: 'worldInstructions', value: { sites: {
            [exitId]: { updater: 'Watch the vault.' }, [arrivalId]: { updater: 'Track echoes.', evolution: 'Villagers migrate.' },
        } } }], 'instructions');
        const job = claimUpdater();
        const beforeMap = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP);
        const prompts = [];
        let edited;
        const provider = { async *dispatch(request) {
            if (request.purpose === 'map-updater:classify') {
                yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: SITE, reason: 'Moved.' }) };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            prompts.push(request.messages[1].content);
            if (prompts.length === 1) {
                const updatedDoc = structuredClone(arrivalDoc);
                updatedDoc.areas[0].name = 'A changed arrival map';
                lore.commitEntries({ scopeId: chat.chatId, mutationId: 'edit-arrival', operations: [
                    { op: 'setMap', id: arrivalId, document: updatedDoc },
                ] });
                edited = lore.getBook(`${PREFIX}_Locations`);
            }
            yield { type: 'delta', text: '{"noop":true}' };
        } };
        await expect(executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider }))
            .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        expect(prompts).toHaveLength(2);
        expect(prompts[0]).toContain('SITE EXIT CLEANUP');
        expect(prompts[0]).toContain('Do not use ADD_AREA, ADD_ASSET, SET_AREA, or SET_CONNECTION here.');
        expect(prompts[0]).toContain('destination changes belong to the destination map\'s own pass.');
        expect(prompts[0]).toContain('Watch the vault.');
        expect(prompts[0]).not.toContain('Track echoes.');
        expect(prompts[1]).toContain('Track echoes.');
        expect(prompts[1]).not.toMatch(/Watch the vault\.|Villagers migrate\./);
        expect(prompts[1]).toContain('ossuary | Ossuary');
        expect(prompts[1]).not.toContain('A changed arrival map');
        expect(lore.getBook(`${PREFIX}_Locations`)).toEqual(edited);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP)).toEqual(beforeMap);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision).toBe(0);
    });

    test('exit cleanup rejects destination creation but preserves existing-asset departures', async () => {
        seedLocationsBook();
        const departedSite = 'Old Vault';
        const arrivalId = lore.catalog({ scopeId: chat.chatId })[0].id;
        const arrivalDoc = lore.getMap(arrivalId).document;
        const departedDoc = {
            ...structuredClone(arrivalDoc), site: departedSite,
            assets: [{ id: 'guide', name: 'Guide', kind: 'CREATURE', location: 'ossuary',
                state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Waits by the gate.' }],
        };
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'seed-exit-scope', operations: [{
            op: 'create', book: 'Departure Atlas', category: 'LOC', label: departedSite,
            fields: { Overview: 'Departed site.' }, content: '', keys: [departedSite],
            map: { document: departedDoc },
        }] });
        commit(MULTIHOG_COMPONENTS.MAP, [{ type: 'set', path: 'mapUpdaterLastSiteRoot', value: departedSite }], 'previous-site');
        const job = claimUpdater();
        const requests = [];
        const operationId = 'exit-cleanup-1';
        const leakedDestination = {
            operation_id: operationId,
            operations: [
                { op: 'ADD_AREA', evidence: 'CONFIRMED', name: 'Chamber of the Broken Censers',
                    knowledge: 'VISITED', geometry: ['Destination room.'], observed: true,
                    cause: 'The party entered the destination chamber.', thread_status: 'resolved' },
                { op: 'ADD_ASSET', evidence: 'CONFIRMED', name: 'Broken Censers', kind: 'OBJECT',
                    location: 'Chamber of the Broken Censers', state: 'ACTIVE', knowledge: 'KNOWN',
                    detail: 'Seven broken censers.', observed: true,
                    cause: 'The party saw the destination censers.', thread_status: 'resolved' },
            ],
        };
        const guideDeparture = {
            operation_id: operationId,
            operations: [{ op: 'SET_ASSET', asset_id: 'guide', state: 'LEFT', knowledge: 'KNOWN',
                detail: 'Departed with the party.', evidence: 'CONFIRMED', observed: true,
                cause: 'The guide left the old vault with the party.', actor: 'guide', thread_status: 'resolved' }],
        };
        const provider = exitScopeProvider(requests, leakedDestination, guideDeparture);

        await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider });

        const correction = requests.find(request => String(request.messages[1]?.content || '').startsWith('CORRECTION PASS'));
        expect(correction).toBeDefined();
        expect(correction.messages[1].content).toContain('EXIT_PASS_OPERATION_FORBIDDEN');
        const departed = mapDocument('Departure Atlas');
        expect(departed.areas.some(area => area.name === 'Chamber of the Broken Censers')).toBe(false);
        expect(departed.assets.some(asset => asset.name === 'Broken Censers')).toBe(false);
        expect(departed.assets).toContainEqual(expect.objectContaining({ id: 'guide', state: 'LEFT' }));
    });

    test('re-entering the pending departure map runs one occupancy pass, not competing replacements of the same entry', async () => {
        seedLocationsBook();
        commit(MULTIHOG_COMPONENTS.MAP, [
            { type: 'set', path: 'mapUpdaterLastSiteRoot', value: SITE },
            { type: 'set', path: 'mapUpdaterPendingExitRoot', value: SITE },
        ], 'pending-reentry');
        const job = claimUpdater();
        commit(MULTIHOG_COMPONENTS.SCHEDULER, [
            { type: 'set', path: 'mapUpdaterLastRunChatLength', value: chats.getChat(chat.chatId).messages.length },
        ], 'not-due-but-reentered');
        const capture = {};
        await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: JSON.stringify(OCCUPANCY) }], capture) });
        expect(capture.requests.filter(request => request.purpose === 'map-updater')).toHaveLength(1);
        expect(capture.requests.find(request => request.purpose === 'map-updater').messages[1].content).not.toContain('SITE EXIT CLEANUP');
        expect(mapDocument().areas[0].knowledge).toBe('VISITED');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).value)
            .toMatchObject({ mapUpdaterPendingExitRoot: '', mapUpdaterLastSiteRoot: SITE });
        expect(lore.listHistory(chat.chatId)).toHaveLength(1);
    });

    test.each([
        { componentChecks: null },
        { componentChecks: [{ component: 'unknown', expectedRevision: 0 }] },
        { componentChecks: [{ component: MULTIHOG_COMPONENTS.TRACKER, expectedRevision: -1 }] },
        { componentChecks: [{ component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG, expectedRevision: 0 }] },
        { componentChecks: Array(8).fill({ component: MULTIHOG_COMPONENTS.TRACKER, expectedRevision: 0 }) },
        { loreChecks: { expectedScopeRevision: 0, expectedBookRevisions: [] } },
        { loreChecks: { expectedScopeRevision: -1, expectedBookRevisions: {} } },
        { loreChecks: { expectedScopeRevision: 0, expectedBookRevisions: { Atlas: '1' } } },
    ])('malformed job input checks fail without completing the job: %j', checks => {
        seedLocationsBook();
        const job = claimUpdater();
        expect(() => multihog.completeJob({ jobId: job.id, leaseToken: job.leaseToken, ...checks }))
            .toThrow(expect.objectContaining({ code: 'INVALID_JOB_INPUT_CHECKS' }));
        expect(multihog.getGenerationRun(job.runId).jobs.find(item => item.id === job.id).status).toBe('running');
    });

    test('disabling Multihog skips automatic occupancy without dispatch', async () => {
        seedLocationsBook();
        const global = multihog.getComponent('global', 'current', MULTIHOG_COMPONENTS.GLOBAL_CONFIG);
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: global.revision, mutationId: 'disable-multihog', operations: [{ type: 'set', path: 'enabled', value: false }] });
        const job = claimUpdater();
        let dispatched = false;
        const provider = { async *dispatch() { dispatched = true; throw new Error('Should not dispatch'); } };
        const result = await executeMapUpdaterJob({ repository: multihog, chats, lore, job, directories, readSecret, provider });
        expect(dispatched).toBe(false);
        expect(result.jobs.find(item => item.id === job.id)).toMatchObject({ status: 'succeeded', output: { changed: false, skipped: 'disabled' } });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision).toBe(0);
    });

    test('skips occupancy when location mapping is off', async () => {
        seedLocationsBook();
        commit(MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG, [{
            type: 'set', path: 'syspromptModules', value: { [LOCATION_MAPPING_SECTION_TAG]: false },
        }], 'mapping-off');
        const capture = {};
        const queued = finalizeTurn();
        await worker([
            { type: 'delta', text: JSON.stringify(OCCUPANCY) },
            { type: 'done', finishReason: 'stop' },
        ], capture).waitForIdle();
        const job = multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'map-updater');
        expect(job.required).toBe(true);
        expect(job).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ skipped: 'location_mapping_off', changed: false }),
        });
        expect(occupancyRequest(capture)).toBeUndefined();
        expect(mapDocument().areas[0].knowledge).toBe('UNREVEALED');
    });

    test('skips occupancy when the cadence watermark says it is not due', async () => {
        seedLocationsBook();
        const queued = finalizeTurn();
        commit(MULTIHOG_COMPONENTS.SCHEDULER, [
            { type: 'set', path: 'mapUpdaterLastRunChatLength', value: chats.getChat(chat.chatId).messages.length },
        ], 'seed-watermark');
        const capture = {};
        await worker([
            { type: 'delta', text: JSON.stringify(OCCUPANCY) },
            { type: 'done', finishReason: 'stop' },
        ], capture).waitForIdle();
        const job = multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'map-updater');
        expect(job.required).toBe(true);
        expect(job).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ skipped: 'not_due', changed: false }),
        });
        expect(occupancyRequest(capture)).toBeUndefined();
        expect(mapDocument().areas[0].knowledge).toBe('UNREVEALED');
    });

    test('occupancy uses the Narrator profile and commits lore plus watermarks', async () => {
        seedLocationsBook();
        const capture = {};
        const queued = finalizeTurn();
        await worker([
            { type: 'delta', text: JSON.stringify(OCCUPANCY) },
            { type: 'done', finishReason: 'stop' },
        ], capture).waitForIdle();
        const run = multihog.getGenerationRun(queued.runId);
        const updater = run.jobs.find(job => job.kind === 'map-updater');
        expect(updater.required).toBe(true);
        expect(updater).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ changed: true, ok: true }),
        });
        const request = occupancyRequest(capture);
        expect(request.profile.config.model).toBe('test/model');
        expect(request.profile.config.stream).toBe(true);
        expect(JSON.stringify(request.messages)).toContain(SITE);
        expect(JSON.stringify(request.messages)).not.toContain(SECRET);
        const ossuary = mapDocument().areas.find(area => area.id === 'ossuary');
        expect(ossuary.knowledge).toBe('VISITED');
        expect(ossuary.geometry).toEqual(expect.arrayContaining(['The party tracks mud onto the ossuary floor.']));
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value)
            .toMatchObject({ mapUpdaterLastRunChatLength: 2 });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).value)
            .toMatchObject({ mapUpdaterLastSiteRoot: SITE });
        expect(updater.output.commitSummary.items).toEqual(expect.arrayContaining([
            { label: `Site: ${SITE} · UPDATE_EXISTING` },
            expect.objectContaining({ label: expect.stringMatching(new RegExp(`^Map updated \\[LOC:\\d+\\] ${SITE}$`)) }),
            {
                label: 'Updated area: Ossuary',
                detail: 'knowledge: UNREVEALED → VISITED · +geometry: "The party tracks mud onto the ossuary floor." · cause: The party entered the ossuary.',
            },
        ]));
        const renderedSummary = JSON.stringify(updater.output.commitSummary);
        expect(renderedSummary).not.toContain('Component: scheduler');
        expect(renderedSummary).not.toContain('mapUpdaterLastRunChatLength');
        expect(renderedSummary).not.toContain('mapUpdaterLastSiteRoot');
        expect(renderedSummary).not.toContain('mapEvolutionThreadsBySite');
    });

    test('does not redirect map mutations when the campaign scope changes during the provider call', async () => {
        seedLocationsBook();
        const queued = finalizeTurn();
        let changed = false;
        const provider = { async *dispatch(request) {
            if (request.purpose === 'map-updater:classify') {
                yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: SITE, reason: 'Update.' }) };
                yield { type: 'done', finishReason: 'stop' };
                return;
            }
            const occupancy = request.messages.some(message => String(message.content).includes('UPDATE THE ATTACHED MAP'));
            if (occupancy && !changed) {
                changed = true;
                commit(MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG, [
                    { type: 'set', path: 'lorebookScopeId', value: 'future-scope' },
                ], 'scope-change-during-provider');
            }
            yield { type: 'delta', text: occupancy ? JSON.stringify(OCCUPANCY) : 'NO_CHANGES_DETECTED' };
            yield { type: 'done', finishReason: 'stop' };
        } };
        await new GenerationCoordinator(multihog, { chats, lore, directories, readSecret, provider }).waitForIdle();
        expect(changed).toBe(true);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'map-updater').status).toBe('succeeded');
        expect(mapDocument().areas[0].knowledge).toBe('VISITED');
        expect(lore.listScopeBooks(chat.chatId)).toContain(`${PREFIX}_Locations`);
        expect(lore.listHistory('future-scope')).toHaveLength(0);
        expect(lore.listScopeBooks('future-scope')).toHaveLength(0);
    });

    test('treats a noop occupancy pass as a successful no-op and stamps the watermark', async () => {
        seedLocationsBook();
        const queued = finalizeTurn();
        await worker([
            { type: 'delta', text: '{"noop":true}' },
            { type: 'done', finishReason: 'stop' },
        ]).waitForIdle();
        const job = multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'map-updater');
        expect(job.required).toBe(true);
        expect(job).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ changed: false, noop: true }),
        });
        expect(lore.listHistory(chat.chatId)).toEqual([]);
        expect(mapDocument().areas[0].knowledge).toBe('UNREVEALED');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).value)
            .toMatchObject({ mapUpdaterLastRunChatLength: 2 });
    });

    test('empty occupancy responses are isolated cleanly without advancing the watermark or blocking future turns', async () => {
        seedLocationsBook();
        const initial = claimUpdater();
        const coordinator = worker([{ type: 'done', finishReason: 'stop' }]);
        // Release the explicitly claimed fixture job for the coordinator.
        multihog.database.prepare("UPDATE multihog_generation_jobs SET status = 'queued', attempt_count = 0 WHERE id = ?").run(initial.id);
        await coordinator.waitForIdle();
        const run = multihog.getGenerationRun(initial.runId);
        const job = run.jobs.find(item => item.kind === 'map-updater');
        expect(job).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({
                ok: false,
                changed: false,
                action: 'ERROR',
                error: expect.objectContaining({ code: 'MAP_UPDATER_EMPTY_RESPONSE' }),
            }),
        });
        expect(run.status).toBe('finalized');
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);
        expect(mapDocument().areas[0].knowledge).toBe('UNREVEALED');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision).toBe(0);
        expect(lore.listHistory(chat.chatId)).toEqual([]);
    });

    test('skips automatic Map Updater when combat mode is active and there is no active map', async () => {
        commit(MULTIHOG_COMPONENTS.TRACKER, [
            { type: 'set', path: 'currentMemo', value: '[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Hero (18) -> Goblin (12)\n[/COMBAT]' },
        ], 'combat-no-map');
        const capture = {};
        const queued = finalizeTurn();
        await worker([], capture).waitForIdle();
        const job = multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'map-updater');
        expect(job).toMatchObject({
            status: 'succeeded',
            output: {
                changed: false,
                skipped: 'combat_active_no_map',
            },
        });
        expect((capture.requests || []).filter(req => String(req.purpose || '').startsWith('map-'))).toHaveLength(0);
    });

    test('blocks automatic CREATE_MAP when combat mode is active even with an active map', async () => {
        seedLocationsBook();
        commit(MULTIHOG_COMPONENTS.TRACKER, [
            { type: 'set', path: 'currentMemo', value: '[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Hero (18) -> Goblin (12)\n[/COMBAT]' },
        ], 'combat-with-map');
        const capture = {};
        const queued = finalizeTurn();
        await new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret,
            provider: scriptedProvider([], capture, {
                classify: {
                    action: 'CREATE_MAP',
                    site: 'New Crypt',
                    kind: 'DUNGEON',
                    reason: 'Entered a new area.',
                },
            }),
        }).waitForIdle();
        const job = multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'map-updater');
        expect(job).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({
                ok: true,
                changed: false,
                noop: true,
                action: 'NO_OP',
                skipped: 'combat_active_create_disabled',
            }),
        });
        expect((capture.requests || []).filter(req => String(req.purpose || '').startsWith('map-') && req.purpose !== 'map-updater:classify')).toHaveLength(0);
    });
});
