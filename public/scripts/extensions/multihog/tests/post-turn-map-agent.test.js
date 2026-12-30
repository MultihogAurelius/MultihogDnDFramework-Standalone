import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MULTIHOG_COMPONENTS } from '../../../multihog/schema-registry.js';
import { buildManagedMainPrompt } from '../../../multihog/managed-main.js';
import { composeNarratorMessages } from '../../../multihog/prompt-snapshot.js';
import {
    DEFAULT_MAP_AGENT_CLASSIFIER_SYSTEM_PROMPT,
    MAP_AGENT_ACTIONS,
    extractTurnFootersAndMessages,
    findDuplicateMappedSite,
    parseMapAgentClassification,
} from '../map-agent-classifier.js';
import { parseDungeonMapDocument } from '../dungeon-reality.js';
import { AppStateRepository } from '../../../../../src/app-state/repository.js';
import { ChatStateRepository } from '../../../../../src/chat-state/repository.js';
import { LorebookRepository } from '../../../../../src/lorebooks/repository.js';
import { MultihogRepository } from '../../../../../src/multihog/repository.js';
import { GenerationCoordinator } from '../../../../../src/multihog/generation-coordinator.js';

const SECRET = 'sk-post-turn-map-agent-secret';

function passage(to, detail) {
    return { to, state: 'OPEN', detail };
}

function makeDungeonTopology(site = 'Ashen Cistern', entrance = 'Gate Landing') {
    return {
        version: 3,
        site,
        kind: 'DUNGEON',
        threat: 'HIGH',
        areas: [
            {
                id: 'gate-landing',
                name: entrance,
                knowledge: 'VISITED',
                geometry: ['A damp stone landing overlooking black water.'],
                connections: [passage('outer-hall', 'A worn stone corridor.')],
            },
            {
                id: 'outer-hall',
                name: 'Outer Hall',
                knowledge: 'UNREVEALED',
                geometry: ['A pillared flagstone hall.'],
                connections: [
                    passage('gate-landing', 'A worn stone corridor.'),
                    passage('side-alcove', 'A low arched niche.'),
                    passage('rear-vault', 'A narrow stair.'),
                ],
            },
            {
                id: 'side-alcove',
                name: 'Side Alcove',
                knowledge: 'UNREVEALED',
                geometry: ['A damp storage alcove cut into the rock.'],
                connections: [passage('outer-hall', 'A low arched niche.')],
            },
            {
                id: 'rear-vault',
                name: 'Rear Vault',
                knowledge: 'UNREVEALED',
                geometry: ['A vaulted chamber beside the sluice.'],
                connections: [passage('outer-hall', 'A narrow stair.')],
            },
        ],
    };
}

function makeSettlementTopology(site = 'Riverton') {
    return {
        version: 3,
        site,
        kind: 'SETTLEMENT',
        threat: 'LOW',
        areas: [
            {
                id: 'market-square',
                name: 'Market Square',
                knowledge: 'VISITED',
                geometry: ['A cobblestone square ringed by timbered shops.'],
                connections: [
                    passage('north-gate', 'Cobble lane leading to the gate.'),
                    passage('river-wharf', 'Sloped flagstone ramp to the river.'),
                    passage('chapel-lane', 'Narrow flagged lane.'),
                ],
            },
            {
                id: 'north-gate',
                name: 'North Gate',
                knowledge: 'UNREVEALED',
                geometry: ['Stone arch and timber watchtower.'],
                connections: [passage('market-square', 'Cobble lane leading to the gate.')],
            },
            {
                id: 'river-wharf',
                name: 'River Wharf',
                knowledge: 'UNREVEALED',
                geometry: ['Tarred timber pilings above the current.'],
                connections: [passage('market-square', 'Sloped flagstone ramp to the river.')],
            },
            {
                id: 'chapel-lane',
                name: 'Chapel Lane',
                knowledge: 'UNREVEALED',
                geometry: ['Quiet row of stone gables and moss.'],
                connections: [passage('market-square', 'Narrow flagged lane.')],
            },
        ],
    };
}

function makeInteriorTopology(site = 'Clockwork Workshop', entrance = 'Shop Floor') {
    return {
        version: 3,
        site,
        kind: 'INTERIOR',
        threat: 'LOW',
        areas: [
            {
                id: 'shop-floor',
                name: entrance,
                knowledge: 'VISITED',
                geometry: ['Workbench cluttered with brass gears.'],
                connections: [
                    passage('back-storage', 'A latched oak door.'),
                    passage('assay-office', 'A narrow timber stair.'),
                ],
            },
            {
                id: 'back-storage',
                name: 'Back Storage',
                knowledge: 'UNREVEALED',
                geometry: ['Shelved crates and oil lamps.'],
                connections: [
                    passage('shop-floor', 'A latched oak door.'),
                    passage('cellar-bench', 'A steep cellar ladder.'),
                ],
            },
            {
                id: 'assay-office',
                name: 'Assay Office',
                knowledge: 'UNREVEALED',
                geometry: ['Scales and ledgers behind frosted glass.'],
                connections: [passage('shop-floor', 'A narrow timber stair.')],
            },
            {
                id: 'cellar-bench',
                name: 'Cellar Bench',
                knowledge: 'UNREVEALED',
                geometry: ['Cool brick alcove with brass molds.'],
                connections: [passage('back-storage', 'A steep cellar ladder.')],
            },
        ],
    };
}

function blob(request) {
    return (request.messages || []).map(message => String(message.content || '')).join('\n');
}

describe('post-turn Map Agent architecture', () => {
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chat;
    let profile;
    let turnSeq = 0;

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

    function readSecret(_dirs, key) {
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

    beforeEach(() => {
        turnSeq = 0;
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'post-turn-map-agent-'));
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
            kind: 'character',
            ownerKey: 'sera',
            name: 'Campaign',
            messages: [],
            mutationId: 'create-chat',
        });
        fs.writeFileSync(path.join(directories.root, 'secrets.json'), JSON.stringify({ api_key_openrouter: SECRET }));
        profile = multihog.saveGenerationProfile({
            name: 'Narrator',
            provider: 'openrouter',
            config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: 0,
            mutationId: 'create-profile',
        });
        const globalCfg = multihog.getComponent('global', 'current', MULTIHOG_COMPONENTS.GLOBAL_CONFIG);
        multihog.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: globalCfg.revision,
            mutationId: 'enable-multihog',
            operations: [{ type: 'set', path: 'enabled', value: true }],
        });
        commit(MULTIHOG_COMPONENTS.TRACKER, [
            { type: 'set', path: 'currentMemo', value: '[TIME]\nDay 1, 08:00 AM\n[/TIME]' },
        ], 'seed-memo');
    });

    afterEach(() => {
        close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    function runTurnWithProvider(userMes, provider, extras = {}) {
        turnSeq += 1;
        const identity = chats.getLoadIdentity(chat.chatId);
        const queued = chats.queueGeneration({
            chatId: chat.chatId,
            expectedRevision: identity.revision,
            loadToken: identity.loadToken,
            mutationId: `queue-turn-${turnSeq}`,
            userMessage: { name: 'Player', is_user: true, mes: userMes },
            profileId: profile.id,
        });
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret, provider, tools: extras.tools, testHooks: extras.testHooks,
        });
        return { queued, done: coordinator.waitForIdle() };
    }

    it('keeps Narrator prompts read-only without CreateAreaMap rules and places schema rules exclusively in Map Agent', () => {
        const rawMain = readFileSync(new URL('../sysprompt.txt', import.meta.url), 'utf8');
        const rawLegacy = readFileSync(new URL('../sysprompt_legacy.txt', import.meta.url), 'utf8');
        for (const raw of [rawMain, rawLegacy]) {
            const managed = buildManagedMainPrompt(raw, { enabled: true });
            expect(managed).toContain('<dungeon_reality>');
            expect(managed).toContain('[DUNGEON_REALITY — INTERNAL GM CANON]');
            expect(managed).toContain('Successful Perception checks reveal existing hidden assets/creatures in DUNGEON_REALITY');
            expect(managed).toContain('external post-turn Map Agent');
            expect(managed).not.toContain('CreateAreaMap');
            expect(managed).not.toContain('standalone_parent_maps');
            expect(managed).not.toContain('sub_child_maps');
            expect(managed).not.toContain('BUILDING_promotion');
            expect(managed).not.toContain('map_assets');
            expect(managed).not.toContain('field_rules');
            expect(managed).not.toContain('attachTo');
            expect(managed).not.toContain('include[]');
        }
        for (const expected of [
            '<standalone_parent_maps>',
            '<sub_child_maps>',
            '<BUILDING_promotion>',
            '<map_assets>',
            '<field_rules>',
            'nesting depth limit of 3',
            'SETTLEMENT itself can never be nested',
            'attachTo',
            'include',
            'LOCKED ROOM 1 CANON',
        ]) {
            expect(DEFAULT_MAP_AGENT_CLASSIFIER_SYSTEM_PROMPT).toContain(expected);
        }
    });

    it('excludes CreateAreaMap from the live Narrator tool list even if passed via options', async () => {
        const capture = {};
        const provider = {
            async *dispatch(request) {
                capture.requests = capture.requests || [];
                capture.requests.push(request);
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You walk along the muddy road.\n\n*(Location: Western Road)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield { type: 'delta', text: JSON.stringify({ action: 'NO_OP', reason: 'Road transition space.' }) };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };
        const { done } = runTurnWithProvider('Walk down the road.', provider, {
            tools: {
                CreateAreaMap: { execute: () => { throw new Error('Must never be called by Narrator'); } },
                TestReadTool: { execute: () => 'ok' },
            },
        });
        await done;
        const narratorReq = capture.requests.find(req => req.purpose === 'narrator');
        expect(narratorReq.tools.some(tool => tool.function?.name === 'CreateAreaMap')).toBe(false);
        expect(narratorReq.tools.some(tool => tool.function?.name === 'TestReadTool')).toBe(true);
    });

    it('runs the post-turn Map Agent when no active map exists and NO_OP performs zero DB writes', async () => {
        const globalCfg = multihog.getComponent('global', 'current', MULTIHOG_COMPONENTS.GLOBAL_CONFIG);
        multihog.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: globalCfg.revision,
            mutationId: 'disable-other-map-agents',
            operations: [
                { type: 'set', path: 'worldProgressionEnabled', value: false },
                { type: 'set', path: 'mapEvolutionEnabled', value: false },
            ],
        });
        const capture = {};
        const provider = {
            async *dispatch(request) {
                capture.requests = capture.requests || [];
                capture.requests.push(request);
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You stop briefly at a roadside outhouse before continuing.\n\n*(Location: Forest Road, Outhouse)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield { type: 'delta', text: JSON.stringify({ action: 'NO_OP', reason: 'Single-room roadside stop.' }) };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };
        const { queued, done } = runTurnWithProvider('Check the outhouse on the road.', provider);
        await done;
        const classifyReq = capture.requests.find(req => req.purpose === 'map-updater:classify');
        expect(classifyReq).toBeDefined();
        const userText = classifyReq.messages[1].content;
        expect(userText).toContain('PLAYER: Check the outhouse on the road.');
        expect(userText).toContain('You stop briefly at a roadside outhouse');
        expect(userText).toContain('Current footer: Forest Road, Outhouse');
        expect(userText).toContain('[MAPPED_SITES — INTERNAL]');
        expect(userText).not.toContain('[DUNGEON_REALITY — INTERNAL GM CANON]');

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.jobs.find(j => j.kind === 'map-updater')).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ ok: true, changed: false, noop: true, action: MAP_AGENT_ACTIONS.NO_OP }),
        });
        expect(lore.listMaps({ scopeId: chat.chatId })).toEqual([]);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER).revision).toBe(0);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).revision).toBe(0);
    });

    it('creates a map post-turn with Turn-1 locked canon, enforces 1-map-per-turn cap, and feeds Turn 2 Narrator canon', async () => {
        const capture = {};
        const dungeon = makeDungeonTopology('Ashen Cistern', 'Gate Landing');
        const provider = {
            async *dispatch(request) {
                capture.requests = capture.requests || [];
                capture.requests.push(request);
                const text = blob(request);
                if (request.purpose === 'narrator') {
                    yield {
                        type: 'delta',
                        text: turnSeq === 1
                            ? 'You descend the wet steps into the Gate Landing of the Ashen Cistern, where a rusted iron lantern hangs beside a wooden skiff.\n\n*(Location: Ashen Cistern, Gate Landing)*'
                            : 'You peer toward the corridor.\n\n*(Location: Ashen Cistern, Gate Landing)*',
                    };
                } else if (request.purpose === 'map-updater:classify') {
                    // Return an array of 2 create objects to verify 1-map-per-turn cap enforcement.
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            action: 'CREATE_MAP',
                            create: [
                                {
                                    site: 'Ashen Cistern',
                                    entrance: 'Gate Landing',
                                    kind: 'DUNGEON',
                                    scale: 'SMALL',
                                    threat: 'HIGH',
                                    prompt: 'Flooded underground cistern with a wooden skiff and iron lantern at Gate Landing.',
                                    brief_description: 'A flooded stone cistern.',
                                    attachTo: null,
                                    include: [],
                                },
                                {
                                    site: 'Ignored Extra Site',
                                    entrance: 'Door',
                                    kind: 'INTERIOR',
                                    scale: 'SMALL',
                                    threat: 'LOW',
                                    prompt: 'Must never be created.',
                                    brief_description: 'Ignored.',
                                    attachTo: null,
                                    include: [],
                                },
                            ],
                            reason: 'Party entered an unmapped multi-room dungeon.',
                        }),
                    };
                } else if (text.includes('CREATE ONE PRIVATE TOPOLOGY')) {
                    yield { type: 'delta', text: JSON.stringify(dungeon) };
                } else if (text.includes('POPULATE ONE LOCKED PRIVATE MAP')) {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            assets: [
                                { id: 'skiff', name: 'Wooden Skiff', kind: 'OBJECT', location: 'gate-landing', state: 'ACTIVE', knowledge: 'KNOWN', origin: 'INITIAL_MAP', detail: 'Moored beside the wet steps.' },
                                { id: 'cistern-ghoul', name: 'Cistern Ghoul', kind: 'CREATURE', location: 'rear-vault', state: 'ACTIVE', knowledge: 'UNREVEALED', origin: 'INITIAL_MAP', detail: 'Lurking near the sluice.' },
                            ].filter(asset => text.includes('"' + asset.location + '"', text.lastIndexOf('Populate only these locations:'))),
                        }),
                    };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const parsedCap = parseMapAgentClassification(JSON.stringify({
            action: 'CREATE_MAP',
            create: [
                { site: 'One', entrance: 'E1', kind: 'DUNGEON', scale: 'SMALL', threat: 'LOW', prompt: 'P1', brief_description: 'B1' },
                { site: 'Two', entrance: 'E2', kind: 'DUNGEON', scale: 'SMALL', threat: 'LOW', prompt: 'P2', brief_description: 'B2' },
            ],
        }));
        expect(parsedCap.ok).toBe(true);
        expect(parsedCap.create.site).toBe('One');

        const turn1 = runTurnWithProvider('Descend into the Ashen Cistern.', provider);
        await turn1.done;

        const topologyReq = capture.requests.find(req => req.purpose === 'map-architect:topology');
        expect(blob(topologyReq)).toContain('LOCKED TURN 1 CANON');
        expect(blob(topologyReq)).toContain('Gate Landing');
        expect(blob(topologyReq)).toContain('rusted iron lantern hangs beside a wooden skiff');

        const maps = lore.listMaps({ scopeId: chat.chatId });
        expect(maps).toHaveLength(1);
        expect(maps[0].document.site).toBe('Ashen Cistern');
        expect(maps[0].document.areas[0]).toMatchObject({ name: 'Gate Landing', knowledge: 'VISITED' });
        expect(maps[0].document.assets.some(a => a.name === 'Cistern Ghoul' && a.knowledge === 'UNREVEALED')).toBe(true);

        // Turn 2: verify Narrator prompt snapshot automatically receives MAPPED_SITES + DUNGEON_REALITY canon.
        const turn2 = runTurnWithProvider('Look down the corridor.', {
            async *dispatch(request) {
                capture.turn2 = capture.turn2 || [];
                capture.turn2.push(request);
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You listen in the dark.\n\n*(Location: Ashen Cistern, Gate Landing)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield { type: 'delta', text: JSON.stringify({ action: 'NO_OP', reason: 'Only looking.' }) };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        });
        await turn2.done;
        const turn2Run = multihog.getGenerationRun(turn2.queued.runId);
        const turn2NarratorBlob = JSON.stringify(composeNarratorMessages(turn2Run.promptSnapshot));
        expect(turn2NarratorBlob).toContain('[MAPPED_SITES — INTERNAL]');
        expect(turn2NarratorBlob).toContain('Ashen Cistern (DUNGEON)');
        expect(turn2NarratorBlob).toContain('[DUNGEON_REALITY — INTERNAL GM CANON]');
        expect(turn2NarratorBlob).toContain('Cistern Ghoul');
    });

    it('routes UPDATE_EXISTING for movement, rumored SUSPECTED assets, and enemy repositioning', async () => {
        lore.replaceBook('Locations', {
            entries: {
                0: {
                    uid: 0,
                    comment: 'Riverton',
                    key: ['Riverton'],
                    content: `[CORE]\nA frontier town.\n[/CORE]\n[MAP]\n${JSON.stringify({
                        ...makeSettlementTopology('Riverton'),
                        assets: [
                            { id: 'watch-patrol', name: 'Watch Patrol', kind: 'GROUP', location: 'north-gate', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 3, detail: 'Town guards.' },
                            { id: 'rusty-mug', name: 'Rusty Mug Tavern', kind: 'BUILDING', location: 'market-square', state: 'ACTIVE', knowledge: 'KNOWN', notEntered: true, detail: 'Timber tavern.' },
                        ],
                    }, null, 2)}\n[/MAP]`,
                    extensions: { rpgCategory: 'LOC' },
                },
            },
        }, { scopeId: chat.chatId });

        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'Rumors say smuggled powder kegs sit inside the Rusty Mug Tavern as the Watch Patrol marches into Market Square.\n\n*(Location: Riverton, Market Square)*' };
                } else if (request.purpose === 'narrator:spatial') {
                    const graphText = String(request.messages?.[1]?.content || '').split('## COMPACT SPATIAL GRAPH\n')[1]?.split('\n\n')[0] || '{}';
                    const graph = JSON.parse(graphText);
                    const site = graph.sites?.find(s => /Riverton/i.test(s.siteRoot || s.label));
                    const area = site?.areas?.find(a => a.id === 'market-square');
                    yield { type: 'delta', text: JSON.stringify({ verdict: 'move', siteId: site.siteId, areaId: area.id, crossedGateways: [], unmappedLabel: null, supportingPassage: 'Watch Patrol marches into Market Square.', reason: 'In Market Square.' }) };
                } else if (request.purpose === 'map-updater:classify') {
                    yield { type: 'delta', text: JSON.stringify({ action: 'UPDATE_EXISTING', site: 'Riverton', reason: 'Patrol moved and tavern rumor established.' }) };
                } else if (request.purpose === 'map-updater') {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operation_id: 'riverton-rumor-and-move',
                            operations: [
                                { op: 'MOVE_ASSET', asset_id: 'watch-patrol', to: 'market-square', knowledge: 'KNOWN', evidence: 'CONFIRMED', cause: 'Watch Patrol marched into Market Square.' },
                                { op: 'ADD_ASSET', name: 'Smuggled Powder Kegs', kind: 'HAZARD', location: 'rusty-mug', state: 'ACTIVE', knowledge: 'SUSPECTED', evidence: 'CONFIRMED', detail: 'Rumored hidden powder kegs.', cause: 'Rumors established powder kegs inside the tavern.' },
                            ],
                        }),
                    };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const { queued, done } = runTurnWithProvider('Ask around Market Square.', provider);
        await done;
        const run = multihog.getGenerationRun(queued.runId);
        expect(run.jobs.find(j => j.kind === 'map-updater').output).toMatchObject({
            ok: true, changed: true, action: MAP_AGENT_ACTIONS.UPDATE_EXISTING,
        });
        const updated = lore.listMaps({ scopeId: chat.chatId })[0].document;
        expect(updated.assets.find(a => a.id === 'watch-patrol')).toMatchObject({ location: 'market-square', knowledge: 'KNOWN' });
        expect(updated.assets.find(a => a.name === 'Smuggled Powder Kegs')).toMatchObject({ location: 'rusty-mug', knowledge: 'SUSPECTED' });
    });

    it('routes FILL_BUILDING for an unpopulated BUILDING inside a SETTLEMENT and marks notEntered:false', async () => {
        lore.replaceBook('Locations', {
            entries: {
                0: {
                    uid: 0,
                    comment: 'Riverton',
                    key: ['Riverton'],
                    content: `[CORE]\nA frontier town.\n[/CORE]\n[MAP]\n${JSON.stringify({
                        ...makeSettlementTopology('Riverton'),
                        assets: [
                            { id: 'bullion-general-store', name: 'Bullion General Store', kind: 'BUILDING', location: 'market-square', state: 'ACTIVE', knowledge: 'KNOWN', notEntered: true, detail: 'Corner dry goods store.' },
                        ],
                    }, null, 2)}\n[/MAP]`,
                    extensions: { rpgCategory: 'LOC' },
                },
            },
        }, { scopeId: chat.chatId });

        const capture = {};
        const provider = {
            async *dispatch(request) {
                capture.requests = capture.requests || [];
                capture.requests.push(request);
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You push open the bell-hung door of the Bullion General Store and greet the shopkeeper Mira behind the counter.\n\n*(Location: Riverton, Market Square, Bullion General Store)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield { type: 'delta', text: JSON.stringify({ action: 'FILL_BUILDING', site: 'Riverton', building: 'Bullion General Store', reason: 'Entered unpopulated building.' }) };
                } else if (request.purpose === 'map-updater') {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operation_id: 'fill-bullion-store',
                            operations: [
                                { op: 'ADD_ASSET', name: 'Mira', kind: 'CREATURE', location: 'bullion-general-store', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Shopkeeper tending the counter.', cause: 'Encountered inside the store.' },
                                { op: 'SET_ASSET', asset_id: 'bullion-general-store', notEntered: false, cause: 'First entry resolved the store interior.' },
                            ],
                        }),
                    };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const { queued, done } = runTurnWithProvider('Step inside Bullion General Store.', provider);
        await done;
        const updaterReq = capture.requests.find(req => req.purpose === 'map-updater');
        expect(updaterReq.messages[1].content).toContain('FIRST-ENTRY BUILDING POPULATION');
        expect(multihog.getGenerationRun(queued.runId).jobs.find(j => j.kind === 'map-updater').output).toMatchObject({
            ok: true, changed: true, action: MAP_AGENT_ACTIONS.FILL_BUILDING,
        });
        const updated = lore.listMaps({ scopeId: chat.chatId })[0].document;
        expect(updated.assets.find(a => a.id === 'bullion-general-store').notEntered).toBe(false);
        expect(updated.assets.find(a => a.name === 'Mira')).toMatchObject({ location: 'bullion-general-store', kind: 'CREATURE' });
    });

    it('promotes a BUILDING to SUBINTERIOR via attachTo when play spans multiple connected rooms', async () => {
        lore.replaceBook('Locations', {
            entries: {
                0: {
                    uid: 0,
                    comment: 'Riverton',
                    key: ['Riverton'],
                    content: `[CORE]\nA frontier town.\n[/CORE]\n[MAP]\n${JSON.stringify({
                        ...makeSettlementTopology('Riverton'),
                        assets: [
                            { id: 'clockwork-workshop', name: 'Clockwork Workshop', kind: 'BUILDING', location: 'market-square', state: 'ACTIVE', knowledge: 'KNOWN', notEntered: false, detail: 'A gear-smith workshop.' },
                        ],
                    }, null, 2)}\n[/MAP]`,
                    extensions: { rpgCategory: 'LOC' },
                },
            },
        }, { scopeId: chat.chatId });

        const workshop = makeInteriorTopology('Clockwork Workshop', 'Shop Floor');
        const provider = {
            async *dispatch(request) {
                const text = blob(request);
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You cross the Shop Floor and unlatch the door into Back Storage to look for the missing ledger.\n\n*(Location: Riverton, Market Square, Clockwork Workshop, Back Storage)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            action: 'CREATE_MAP',
                            create: {
                                site: 'Clockwork Workshop',
                                entrance: 'Shop Floor',
                                kind: 'INTERIOR',
                                scale: 'SMALL',
                                threat: 'LOW',
                                prompt: 'Multi-room workshop spanning Shop Floor and Back Storage.',
                                brief_description: 'A multi-room clockwork workshop.',
                                attachTo: { site: 'Riverton', cell: 'Market Square' },
                                include: [],
                            },
                            reason: 'Play expanded across multiple connected rooms inside Clockwork Workshop.',
                        }),
                    };
                } else if (text.includes('CREATE ONE PRIVATE TOPOLOGY')) {
                    yield { type: 'delta', text: JSON.stringify(workshop) };
                } else if (text.includes('POPULATE ONE LOCKED PRIVATE MAP')) {
                    yield { type: 'delta', text: JSON.stringify({ assets: [] }) };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const { queued, done } = runTurnWithProvider('Search from the shop floor into back storage.', provider);
        await done;
        expect(multihog.getGenerationRun(queued.runId).jobs.find(j => j.kind === 'map-updater').output).toMatchObject({
            ok: true, changed: true, action: MAP_AGENT_ACTIONS.CREATE_MAP,
        });
        const maps = lore.listMaps({ scopeId: chat.chatId });
        const parent = maps.find(m => m.document.site === 'Riverton');
        const child = maps.find(m => m.document.hostSite === 'Riverton');
        expect(parent.document.assets.find(a => a.name === 'Clockwork Workshop')).toMatchObject({
            kind: 'SUBINTERIOR',
            knowledge: 'KNOWN',
        });
        expect(child).toBeDefined();
        expect(child.document.areas[0]).toMatchObject({ name: 'Shop Floor', knowledge: 'VISITED' });
    });

    it('absorbs an existing standalone child map into a new host SETTLEMENT via include[] on exit', async () => {
        const cistern = makeDungeonTopology('Ashen Cistern', 'Gate Landing');
        lore.replaceBook('Locations', {
            entries: {
                0: {
                    uid: 0,
                    comment: 'Ashen Cistern',
                    key: ['Ashen Cistern'],
                    content: `[CORE]\nA cistern.\n[/CORE]\n[MAP]\n${JSON.stringify({ ...cistern, assets: [] }, null, 2)}\n[/MAP]`,
                    extensions: { rpgCategory: 'LOC' },
                },
            },
        }, { scopeId: chat.chatId });
        const peerId = lore.catalog({ scopeId: chat.chatId })[0].id;
        commit(MULTIHOG_COMPONENTS.MAP, [
            { type: 'set', path: 'mapUpdaterLastSiteRoot', value: 'Ashen Cistern' },
        ], 'seed-last-site');

        const settlement = makeSettlementTopology('Riverton');
        const provider = {
            async *dispatch(request) {
                const text = blob(request);
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You climb out of the cistern hatch into the busy Market Square of Riverton.\n\n*(Location: Riverton, Market Square)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            action: 'CREATE_MAP',
                            create: {
                                site: 'Riverton',
                                entrance: 'Market Square',
                                kind: 'SETTLEMENT',
                                scale: 'SMALL',
                                threat: 'LOW',
                                prompt: 'Frontier river town containing the Ashen Cistern beneath Market Square.',
                                brief_description: 'A bustling river town.',
                                attachTo: null,
                                include: ['Ashen Cistern'],
                            },
                            reason: 'Exited standalone cistern into previously unmapped host settlement Riverton.',
                        }),
                    };
                } else if (text.includes('CREATE ONE PRIVATE TOPOLOGY')) {
                    yield { type: 'delta', text: JSON.stringify(settlement) };
                } else if (text.includes('POPULATE ONE LOCKED PRIVATE MAP')) {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            assets: [{
                                id: 'ashen-cistern',
                                name: 'Ashen Cistern',
                                kind: 'SUBDUNGEON',
                                location: 'market-square',
                                state: 'ACTIVE',
                                knowledge: 'KNOWN',
                                origin: 'INITIAL_MAP',
                                detail: 'Cistern beneath the square.',
                            }].filter(asset => text.includes('"' + asset.location + '"', text.lastIndexOf('Populate only these locations:'))),
                        }),
                    };
                } else if (request.purpose === 'map-updater') {
                    yield { type: 'delta', text: '{"noop":true}' };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const { queued, done } = runTurnWithProvider('Climb out of the cistern into Riverton.', provider);
        await done;
        expect(multihog.getGenerationRun(queued.runId).jobs.find(j => j.kind === 'map-updater').output).toMatchObject({
            ok: true, changed: true, action: MAP_AGENT_ACTIONS.CREATE_MAP, siteRoot: 'Riverton',
        });
        expect(lore.readEntries([peerId])[0]).toMatchObject({
            path: 'Riverton :: Market Square :: Ashen Cistern',
            entry: { comment: 'Ashen Cistern' },
        });
    });

    it.each([
        ['Gate Landing', 0, true],
        ['', 1, true],
        ['Imaginary Room', 2, true],
        ['Invalid', 2, false],
    ])('validates the room before committing a turn ending in "%s"', async (room, calls, success) => {
        const global = multihog.getComponent('global', 'current', MULTIHOG_COMPONENTS.GLOBAL_CONFIG);
        multihog.commitComponent({
            scope: 'global', scopeId: 'current', component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: global.revision, mutationId: 'use-default-power',
            operations: [{ type: 'delete', path: 'enabled' }],
        });
        const map = { ...makeDungeonTopology(), assets: [] };
        lore.replaceBook('Locations', { entries: { 0: {
            uid: 0, comment: map.site, key: [map.site], extensions: { rpgCategory: 'LOC' },
            content: `[CORE]Site.[/CORE]\n[MAP]\n${JSON.stringify(map)}\n[/MAP]`,
        } } }, { scopeId: chat.chatId });
        const narration = location => `Earlier scene. ${'x'.repeat(1800)}\nYou stand on the landing.\n<choices>1. Look around.</choices>\n***(Status: 85/85 HP) | (XP: 48,000/64,000) | (Location: ${location})***\n***Level 9 | 08:27 AM, Day 1***`;
        const original = narration([map.site, room].filter(Boolean).join(', '));
        const requests = [];
        const validation = [];
        let reconcileCalls = 0;
        const provider = {
            async* dispatch(request) {
                requests.push(request);
                let text = 'NO_CHANGES_DETECTED';
                if (request.purpose === 'narrator') text = original;
                if (request.purpose === 'narrator:spatial') {
                    const graphText = String(request.messages?.[1]?.content || '').split('## COMPACT SPATIAL GRAPH\n')[1]?.split('\n\n')[0] || '{}';
                    const graph = JSON.parse(graphText);
                    const site = graph.sites?.[0];
                    text = JSON.stringify({
                        verdict: calls ? 'insufficient_evidence' : 'move',
                        siteId: calls ? null : site.siteId,
                        areaId: calls ? null : 'gate-landing',
                        crossedGateways: [],
                        unmappedLabel: null,
                        supportingPassage: calls ? '' : 'You stand on the landing.',
                        reason: calls ? 'Room mismatch.' : 'On Gate Landing.',
                    });
                }
                if (request.purpose === 'narrator:spatial-reconcile') {
                    reconcileCalls++;
                    const graphText = String(request.messages?.[1]?.content || '').split('## COMPACT SPATIAL GRAPH\n')[1]?.split('\n\n')[0] || '{}';
                    const graph = JSON.parse(graphText);
                    const site = graph.sites?.[0];
                    text = success && reconcileCalls === calls
                        ? JSON.stringify({ kind: 'mapped', siteId: site.siteId, areaId: 'gate-landing', crossedGateways: [], unmappedLabel: null, supportingPassage: 'You stand on the landing.', reason: 'Resolved Gate Landing.' })
                        : 'Changed prose (Location: Ashen Cistern, Outer Hall)';
                }
                if (request.purpose === 'map-updater:classify') text = '{"action":"NO_OP"}';
                yield { type: 'delta', text };
                yield { type: 'done', finishReason: 'stop' };
            },
        };
        const { queued, done } = runTurnWithProvider('Look around.', provider, {
            testHooks: { onLocationValidation: event => validation.push(event) },
        });
        await done;
        expect(requests.filter(r => r.purpose === 'narrator')).toHaveLength(1);
        expect(requests.filter(r => r.purpose === 'narrator:location')).toHaveLength(0);
        expect(blob(requests.find(r => r.purpose === 'narrator'))).toContain('[MAPPED_SITES');
        expect(reconcileCalls).toBe(calls);
        for (const request of requests.filter(r => r.purpose === 'narrator:spatial-reconcile')) {
            expect(request.tools).toEqual([]);
            expect(blob(request)).toContain('Gate Landing');
            expect(blob(request)).toContain('You stand on the landing.');
            expect(blob(request)).not.toMatch(/<choices>|Status:|XP:|MAPPED_SITES|TRACKER STATE/);
        }
        const stored = chats.getChat(chat.chatId);
        if (success) {
            expect(stored.messages.at(-1).mes).toBe(narration('Ashen Cistern, Gate Landing'));
            expect(blob(requests.find(r => r.purpose === 'state-tracker'))).toContain('Ashen Cistern, Gate Landing');
        } else {
            const run = multihog.getGenerationRun(queued.runId);
            expect(run.jobs.find(job => job.kind === 'narrator')).toMatchObject({ status: 'failed', attempts: 1, error: { code: 'NARRATOR_LOCATION_INVALID' } });
            expect(stored.drafts.find(row => row.draftId === run.draftId).payload.mes).toBe(original);
            expect(stored.messages.at(-1).is_user).toBe(true);
            expect(requests.some(r => r.purpose.startsWith('map-updater'))).toBe(false);
        }
    });

    it.each([
        { kind: 'DUNGEON', makeMap: () => makeDungeonTopology(), location: 'Ashen Cistern, Gate Landing' },
        { kind: 'INTERIOR', makeMap: () => makeInteriorTopology(), location: 'Clockwork Workshop, Shop Floor' },
        { kind: 'SETTLEMENT', makeMap: () => makeSettlementTopology(), location: 'Riverton, Market Square' },
    ])('retains a footerless draft when committed history places the party inside a mapped $kind', async ({ makeMap, location }) => {
        const map = { ...makeMap(), assets: [] };
        lore.replaceBook('Locations', { entries: { 0: {
            uid: 0, comment: map.site, key: [map.site], extensions: { rpgCategory: 'LOC' },
            content: `[CORE]Site.[/CORE]\n[MAP]\n${JSON.stringify(map)}\n[/MAP]`,
        } } }, { scopeId: chat.chatId });
        const current = chats.getChat(chat.chatId);
        chats.commitChat({
            chatId: chat.chatId, expectedRevision: current.revision, loadToken: current.loadToken, mutationId: 'room-history',
            operations: [{ type: 'message.append', payload: { is_user: false, mes: `(Location: ${location})` } }],
        });
        const original = 'You listen briefly at the gate.';
        const mapDocuments = () => lore.listMaps({ scopeId: chat.chatId }).map(site => ({ entryId: site.entryId, document: site.document }));
        const loreContent = () => lore.catalog({ scopeId: chat.chatId }).map(entry => ({
            id: entry.id, label: entry.label, entry: entry.entry, fields: entry.fields,
        }));
        const trackerValue = () => multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value;
        const before = { maps: mapDocuments(), lore: loreContent(), tracker: trackerValue() };
        const requests = [];
        const { queued, done } = runTurnWithProvider('I pause to listen.', { async* dispatch(request) {
            requests.push(request.purpose);
            yield { type: 'delta', text: request.purpose === 'narrator' ? original : 'NO_CHANGES_DETECTED' };
            yield { type: 'done', finishReason: 'stop' };
        } });
        await done;
        const run = multihog.getGenerationRun(queued.runId);
        expect(run.assistantMessage).toBeNull();
        expect(run.jobs.find(job => job.kind === 'narrator')).toMatchObject({
            status: 'failed', attempts: 1, error: { code: 'NARRATOR_LOCATION_INVALID' },
        });
        expect(run.draft.payload.mes).toBe(original);
        expect(requests).toEqual(['narrator']);
        expect(mapDocuments()).toEqual(before.maps);
        expect(loreContent()).toEqual(before.lore);
        expect(trackerValue()).toEqual(before.tracker);
    });

    it('retains a draft when a hosted child footer appends its full direct gateway', async () => {
        const gatewayName = 'Old Ecclesiastical Quarter and the Pilgrims’ Landing';
        const host = { version: 3, site: 'Red Keep', kind: 'SETTLEMENT', areas: [
            { id: 'steps', name: gatewayName, knowledge: 'KNOWN', geometry: ['Stone steps.'], connections: [] },
        ], assets: [] };
        const child = { version: 3, site: `Red Keep :: ${gatewayName} :: Archives`, kind: 'INTERIOR',
            hostSite: 'Red Keep', hostBrief: 'Above the steps.', areas: [
                { id: 'nave', name: 'Entrance Hall', knowledge: 'VISITED', geometry: [], connections: [] },
                { id: 'pilgrims-landing', name: 'Pilgrims\' Landing', knowledge: 'VISITED', geometry: [], connections: [] },
            ], assets: [] };
        const entries = [host, child].map((map, uid) => ({
            uid, comment: map.site, key: [map.site], extensions: { rpgCategory: 'LOC' },
            content: `[CORE]Site.[/CORE]\n[MAP]\n${JSON.stringify(map)}\n[/MAP]`,
        }));
        lore.replaceBook('Locations', { entries: { ...entries } }, { scopeId: chat.chatId });
        const current = chats.getChat(chat.chatId);
        chats.commitChat({
            chatId: chat.chatId, expectedRevision: current.revision, loadToken: current.loadToken,
            mutationId: 'hosted-gateway-history',
            operations: [{ type: 'message.append', payload: { is_user: false,
                mes: `(Location: Red Keep, ${gatewayName}, Archives, Entrance Hall)` } }],
        });
        const original = `You step onto the landing.\n\n(Location: Red Keep, ${gatewayName}, Archives, ${gatewayName})`;
        const requests = [];
        const validation = [];
        const before = lore.listMaps({ scopeId: chat.chatId }).map(site => site.document);
        expect(before).toHaveLength(2);
        const { queued, done } = runTurnWithProvider('Leave the archives.', { async* dispatch(request) {
            requests.push(request.purpose);
            yield { type: 'delta', text: request.purpose === 'narrator' ? original : 'NO_CHANGES_DETECTED' };
            yield { type: 'done', finishReason: 'stop' };
        } }, { testHooks: { onLocationValidation: event => validation.push(event) } });
        await done;
        const run = multihog.getGenerationRun(queued.runId);
        expect(validation[0].decision).toBe('host-gateway-conflict');
        expect(requests).toEqual(['narrator']);
        expect(run.assistantMessage).toBeNull();
        expect(run.jobs.find(job => job.kind === 'narrator')).toMatchObject({
            status: 'failed', attempts: 1, error: { code: 'NARRATOR_LOCATION_INVALID' },
        });
        expect(run.draft.payload.mes).toBe(original);
        expect(lore.listMaps({ scopeId: chat.chatId }).map(site => site.document)).toEqual(before);
    });

    it.each([false, true])('reviews similarly named hosted dungeons before creation (separate=%s)', async separate => {
        const title = 'Depth 1 — Cathedral & Catacombs';
        const root = 'Tristram :: Cathedral Approach :: ' + title;
        const town = makeSettlementTopology('Tristram');
        town.areas[0].name = 'Cathedral Approach';
        town.areas[1].name = 'Cathedral Grounds';
        town.assets = [{ id: 'gateway', name: title, kind: 'SUBDUNGEON', location: 'market-square', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'The nave.' }];
        const cathedral = { ...makeDungeonTopology(root, 'Desecrated Nave'), hostSite: 'Tristram', hostBrief: 'Above the steps.', assets: [] };
        const entries = [town, cathedral].map((map, uid) => ({
            uid, comment: map.site, key: [map.site], extensions: { rpgCategory: 'LOC' },
            content: `[CORE]Site.[/CORE]\n[MAP]\n${JSON.stringify(map)}\n[/MAP]`,
        }));
        lore.replaceBook('Locations', { entries: { ...entries } }, { scopeId: chat.chatId });
        const site = separate ? 'Eastern Cathedral' : 'Blackened Cathedral';
        const evidence = 'Both cathedrals stand on opposite banks of the river.';
        const attempts = [];
        const provider = {
            async* dispatch(request) {
                let text = 'NO_CHANGES_DETECTED';
                if (request.purpose === 'narrator') {
                    text = `${separate ? evidence : 'You enter the nave.'}\n\n*(Location: Tristram, Cathedral Grounds, ${site})*`;
                } else if (request.purpose === 'map-updater:classify') {
                    attempts.push(blob(request));
                    text = JSON.stringify({
                        action: 'CREATE_MAP', site, kind: 'DUNGEON', scale: 'SMALL', entrance: 'Gate Landing',
                        prompt: 'Map the cathedral.', brief_description: 'A cathedral.',
                        attachTo: { site: 'Tristram', cell: 'Cathedral Grounds' },
                        ...(separate && attempts.length > 1 ? { distinctFrom: { site: root, evidence } } : {}),
                    });
                } else if (request.purpose === 'map-architect:topology') {
                    text = JSON.stringify(makeDungeonTopology(site));
                } else if (request.purpose === 'map-architect:placement') {
                    text = JSON.stringify({ assets: [] });
                }
                yield { type: 'delta', text };
                yield { type: 'done', finishReason: 'stop' };
            },
        };
        const { queued, done } = runTurnWithProvider('Enter the cathedral.', provider);
        await done;
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toContain('distinctFrom');
        const output = multihog.getGenerationRun(queued.runId).jobs.find(job => job.kind === 'map-updater').output;
        expect(output, JSON.stringify(output)).toMatchObject({ ok: true, changed: separate, action: separate ? 'CREATE_MAP' : 'NO_OP' });
        expect(lore.listMaps({ scopeId: chat.chatId })).toHaveLength(separate ? 3 : 2);
    });

    it('prevents duplicate map creation when the site already exists in MAPPED_SITES despite casing/article drift', async () => {
        const cistern = makeDungeonTopology('Ashen Cistern', 'Gate Landing');
        lore.replaceBook('Locations', {
            entries: {
                0: {
                    uid: 0,
                    comment: 'Ashen Cistern',
                    key: ['Ashen Cistern'],
                    content: `[CORE]\nA cistern.\n[/CORE]\n[MAP]\n${JSON.stringify({ ...cistern, assets: [] }, null, 2)}\n[/MAP]`,
                    extensions: { rpgCategory: 'LOC' },
                },
            },
        }, { scopeId: chat.chatId });

        const dupCheck = findDuplicateMappedSite(
            { 'ashen cistern': { siteRoot: 'Ashen Cistern', document: cistern } },
            { site: 'the  ASHEN cistern' },
        );
        expect(dupCheck?.siteRoot).toBe('Ashen Cistern');

        const capture = {};
        const provider = {
            async *dispatch(request) {
                capture.requests = capture.requests || [];
                capture.requests.push(request);
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You step into the cistern.\n\n*(Location: the ashen cistern, Gate Landing)*' };
                } else if (request.purpose === 'narrator:spatial') {
                    const graphText = String(request.messages?.[1]?.content || '').split('## COMPACT SPATIAL GRAPH\n')[1]?.split('\n\n')[0] || '{}';
                    const graph = JSON.parse(graphText);
                    const site = graph.sites?.[0];
                    yield { type: 'delta', text: JSON.stringify({ verdict: 'move', siteId: site.siteId, areaId: 'gate-landing', crossedGateways: [], unmappedLabel: null, supportingPassage: 'You step into the cistern.', reason: 'Entered cistern.' }) };
                } else if (request.purpose === 'map-updater:classify') {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            action: 'CREATE_MAP',
                            create: {
                                site: 'the ashen cistern',
                                entrance: 'Gate Landing',
                                kind: 'DUNGEON',
                                scale: 'SMALL',
                                threat: 'HIGH',
                                prompt: 'Duplicate attempt.',
                                brief_description: 'Duplicate.',
                                attachTo: null,
                                include: [],
                            },
                            reason: 'Accidental duplicate create.',
                        }),
                    };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const { queued, done } = runTurnWithProvider('Enter the cistern.', provider);
        await done;
        expect(capture.requests.some(r => r.purpose.startsWith('map-architect'))).toBe(false);
        expect(lore.listMaps({ scopeId: chat.chatId })).toHaveLength(1);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(j => j.kind === 'map-updater').output).toMatchObject({
            ok: true, changed: false, noop: true, action: MAP_AGENT_ACTIONS.NO_OP, duplicatePrevented: true, existingSite: 'Ashen Cistern',
        });
    });

    it('skips the Map Agent on intercepted pendingLevelUp turns', async () => {
        commit(MULTIHOG_COMPONENTS.TRACKER, [
            {
                type: 'set',
                path: 'pendingLevelUp',
                value: { previousLevel: 1, targetLevel: 2, choicePrompt: 'Choose ASI or Feat.' },
            },
        ], 'set-pending-levelup');

        const capture = {};
        const provider = {
            async *dispatch(request) {
                capture.requests = capture.requests || [];
                capture.requests.push(request);
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'Level up choice acknowledged.' };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const { queued, done } = runTurnWithProvider('Option A: +2 DEX', provider);
        await done;
        expect(capture.requests.some(r => r.purpose.startsWith('map-updater'))).toBe(false);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(j => j.kind === 'map-updater')).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ changed: false, skipped: 'level_up_intercepted' }),
        });
    });

    it('handles transient post-turn Map Agent failures gracefully without corrupting state or blocking future turns', async () => {
        const failProvider = {
            async *dispatch(request) {
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You camp along the ridge.\n\n*(Location: Misty Ridge)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    throw new Error('Upstream classifier 503');
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const turn1 = runTurnWithProvider('Set camp on the ridge.', failProvider);
        await turn1.done;
        const run1 = multihog.getGenerationRun(turn1.queued.runId);
        expect(run1.status).toBe('finalized');
        expect(run1.jobs.find(j => j.kind === 'map-updater')).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ ok: false, changed: false, action: 'ERROR' }),
        });
        expect(multihog.getJobsStatus({ chatId: chat.chatId }).generationReady).toBe(true);
        expect(lore.listMaps({ scopeId: chat.chatId })).toEqual([]);

        // Next turn proceeds unblocked.
        const nextProvider = {
            async *dispatch(request) {
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'Dawn breaks over the ridge.\n\n*(Location: Misty Ridge)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield { type: 'delta', text: JSON.stringify({ action: 'NO_OP', reason: 'Wilderness ridge.' }) };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };
        const turn2 = runTurnWithProvider('Pack up camp at dawn.', nextProvider);
        await turn2.done;
        expect(multihog.getGenerationRun(turn2.queued.runId).status).toBe('finalized');
    });

    it('retries invalid Stage A classification once with modelCorrection feedback', async () => {
        const classifyMessages = [];
        let classifyCalls = 0;
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You ride along the moor.\n\n*(Location: Misty Moor)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    classifyCalls++;
                    classifyMessages.push(request.messages);
                    yield {
                        type: 'delta',
                        text: classifyCalls === 1
                            ? 'not valid json at all'
                            : JSON.stringify({ action: 'NO_OP', reason: 'Open moor.' }),
                    };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const turn = runTurnWithProvider('Keep riding north.', provider);
        await turn.done;
        const run = multihog.getGenerationRun(turn.queued.runId);
        expect(classifyCalls).toBe(2);
        expect(classifyMessages[1].some(msg => String(msg.content).includes('PREVIOUS ATTEMPT'))).toBe(true);
        expect(run.jobs.find(j => j.kind === 'map-updater')).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ ok: true, noop: true, action: 'NO_OP' }),
        });
    });

    it('surfaces CREATE_MAP failures, feeds previous error on retry, and pauses after 3 failed turns', async () => {
        const topologyPrompts = [];
        let commitCalls = 0;
        const makeCreateProvider = () => ({
            async *dispatch(request) {
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You stand inside the cistern.\n\n*(Location: Ashen Cistern, Gate Landing)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            action: 'CREATE_MAP',
                            site: 'Ashen Cistern',
                            entrance: 'Gate Landing',
                            kind: 'DUNGEON',
                            scale: 'SMALL',
                            threat: 'HIGH',
                            prompt: 'Map the flooded cistern.',
                            brief_description: 'A flooded underground cistern.',
                            attachTo: null,
                            include: [],
                            reason: 'Inside unmapped dungeon.',
                        }),
                    };
                } else if (request.purpose === 'map-architect:topology') {
                    topologyPrompts.push(String(request.messages[1].content));
                    yield { type: 'delta', text: JSON.stringify(makeDungeonTopology()) };
                } else if (request.purpose === 'map-architect:placement') {
                    yield { type: 'delta', text: JSON.stringify({ assets: [] }) };
                } else if (request.purpose === 'lorebook-agent') {
                    yield { type: 'delta', text: 'Action: commit({})' };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        });

        const origCompleteJob = multihog.completeJob.bind(multihog);
        multihog.completeJob = (args) => {
            if (args?.loreWrite?.operations?.length) {
                commitCalls++;
                throw new Error(`Disk write rejected (${SECRET})`);
            }
            return origCompleteJob(args);
        };

        try {
            const turn1 = runTurnWithProvider('Look around the landing.', makeCreateProvider());
            await turn1.done;
            const run1 = multihog.getGenerationRun(turn1.queued.runId);
            const job1 = run1.jobs.find(j => j.kind === 'map-updater');
            expect(run1.status).toBe('finalized');
            expect(job1.output).toMatchObject({
                ok: false,
                changed: false,
                action: 'ERROR',
                stage: 'save',
                siteRoot: 'Ashen Cistern',
                failedAttempts: 1,
                maxAttempts: 3,
                paused: false,
                error: { code: 'MAP_ARCHITECT_SAVE_FAILED' },
            });
            expect(job1.output.error.message).toContain('Disk write rejected');
            expect(job1.output.error.message).not.toContain(SECRET);
            expect(run1.activity.find(item => item.stage === 'updater-failed')?.detail).toContain('Disk write rejected');
            expect(run1.activity.find(item => item.stage === 'updater-failed')?.detail).not.toContain(SECRET);
            expect(topologyPrompts[0]).not.toContain('PREVIOUS ATTEMPT FAILED');

            const turn2 = runTurnWithProvider('Check the archway.', makeCreateProvider());
            await turn2.done;
            const job2 = multihog.getGenerationRun(turn2.queued.runId).jobs.find(j => j.kind === 'map-updater');
            expect(job2.output).toMatchObject({ ok: false, failedAttempts: 2, paused: false });
            expect(topologyPrompts[1]).toContain('PREVIOUS ATTEMPT FAILED');
            expect(topologyPrompts[1]).toContain('Disk write rejected');
            expect(topologyPrompts[1]).not.toContain(SECRET);

            const turn3 = runTurnWithProvider('Listen at the sluice.', makeCreateProvider());
            await turn3.done;
            const run3 = multihog.getGenerationRun(turn3.queued.runId);
            const job3 = run3.jobs.find(j => j.kind === 'map-updater');
            expect(job3.output).toMatchObject({ ok: false, failedAttempts: 3, paused: true });
            expect(run3.activity.some(item => item.stage === 'updater-create-paused')).toBe(true);
            expect(topologyPrompts[2]).toContain('PREVIOUS ATTEMPT FAILED');

            // Turn 4: paused — does not redraw topology or attempt another save.
            const turn4 = runTurnWithProvider('Light a fresh torch.', makeCreateProvider());
            await turn4.done;
            const job4 = multihog.getGenerationRun(turn4.queued.runId).jobs.find(j => j.kind === 'map-updater');
            expect(job4.output).toMatchObject({
                ok: true,
                changed: false,
                noop: true,
                skipped: 'create_map_retry_limit',
                paused: true,
                failedAttempts: 3,
            });
            expect(topologyPrompts).toHaveLength(3);
            expect(commitCalls).toBe(3);
        } finally {
            multihog.completeJob = origCompleteJob;
        }
    });

    it('clears recorded creation failure state once CREATE_MAP succeeds on retry', async () => {
        const topologyPrompts = [];
        let shouldFail = true;
        const makeProvider = () => ({
            async *dispatch(request) {
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: 'You enter the cistern.\n\n*(Location: Ashen Cistern, Gate Landing)*' };
                } else if (request.purpose === 'map-updater:classify') {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            action: 'CREATE_MAP',
                            site: 'Ashen Cistern',
                            entrance: 'Gate Landing',
                            kind: 'DUNGEON',
                            scale: 'SMALL',
                            threat: 'HIGH',
                            prompt: 'Map the cistern.',
                            brief_description: 'A flooded cistern.',
                            attachTo: null,
                            include: [],
                            reason: 'Unmapped site.',
                        }),
                    };
                } else if (request.purpose === 'map-architect:topology') {
                    topologyPrompts.push(String(request.messages[1].content));
                    if (shouldFail) {
                        yield { type: 'delta', text: '{"site":"Ashen Cistern"}' };
                    } else {
                        yield { type: 'delta', text: JSON.stringify(makeDungeonTopology()) };
                    }
                } else if (request.purpose === 'map-architect:placement') {
                    yield { type: 'delta', text: JSON.stringify({ assets: [] }) };
                } else if (request.purpose === 'lorebook-agent') {
                    yield { type: 'delta', text: 'Action: commit({})' };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        });

        const turn1 = runTurnWithProvider('Enter the cistern.', makeProvider());
        await turn1.done;
        const mapAfterFail = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).value;
        expect(mapAfterFail.mapCreationFailuresBySite['site:ashen cistern']).toMatchObject({
            attempts: 1,
            paused: false,
            stage: 'topology',
            code: 'MAP_ARCHITECT_TOPOLOGY_INVALID',
        });

        shouldFail = false;
        const turn2 = runTurnWithProvider('Probe the gate.', makeProvider());
        await turn2.done;
        const job2 = multihog.getGenerationRun(turn2.queued.runId).jobs.find(j => j.kind === 'map-updater');
        expect(job2.output).toMatchObject({ ok: true, changed: true, createdMap: true });
        expect(topologyPrompts.at(-1)).toContain('PREVIOUS ATTEMPT FAILED');
        expect(topologyPrompts.at(-1)).toContain('stage="topology"');
        const mapAfterSuccess = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.MAP).value;
        expect(mapAfterSuccess.mapCreationFailuresBySite).toEqual({});
    });

    it('extracts previous and current footers while stripping private map blocks', () => {
        const extracted = extractTurnFootersAndMessages([
            { is_user: true, message_id: 'u1', mes: 'Approach gate.' },
            { is_user: false, message_id: 'a1', mes: 'Gate is ahead.\n\n*(Location: Riverton, North Gate)*' },
            { is_user: true, message_id: 'u2', mes: 'Enter Market Square.' },
            { is_user: false, message_id: 'a2', mes: 'Lanterns glow.\n<div hidden data-dungeon-map>{"site":"Riverton"}</div>\n\n*(Location: Riverton, Market Square)*' },
        ], { userMessageId: 'u2', assistantMessageId: 'a2' });
        expect(extracted.playerMessage).toBe('Enter Market Square.');
        expect(extracted.previousFooter).toBe('Riverton, North Gate');
        expect(extracted.currentFooter).toBe('Riverton, Market Square');
        expect(extracted.narratorMessage).not.toContain('data-dungeon-map');
    });

    it('blocks automatic post-turn map creation whenever the Narrator footer ends in [OPEN]', async () => {
        const requests = [];
        const provider = {
            async *dispatch(request) {
                requests.push(request);
                if (request.purpose === 'narrator') {
                    yield {
                        type: 'delta',
                        text: 'Ahead on the salt flats, the drowned Tidegate arch rises from the sea.\n\n*(Status: 9/9 HP) | (XP: 0/300) | (Location: Saltmir Coast, [OPEN])*\n*Level 1 | 02:00 AM, Day 1*',
                    };
                } else {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const { queued, done } = runTurnWithProvider('Look out over the flats.', provider);
        await done;
        expect(requests.some(r => r.purpose.startsWith('map-updater'))).toBe(false);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(j => j.kind === 'map-updater')).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ changed: false, skipped: 'open_country_no_map' }),
        });
        expect(lore.listMaps({ scopeId: chat.chatId })).toEqual([]);
    });
});
