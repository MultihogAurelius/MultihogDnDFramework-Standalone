import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { composeNarratorMessages } from '../src/multihog/provider-dispatch.js';
import {
    INSPECT_CONNECTED_MAP_TOOL_NAME,
    MAX_MAP_INSPECTIONS_PER_RUN,
    createConnectedMapInspector,
} from '../src/multihog/connected-map-inspection.js';
import { buildDiabloBootlegWorld } from '../public/scripts/multihog/world-library-package.js';
import { importWorldLibrary, launchWorldLibrary } from '../src/multihog/world-library.js';
import { visibleToolMessage } from '../public/scripts/multihog/tool-invocation-format.js';

function makeDoc(site, areas, assets = [], extra = {}) {
    return { version: 3, site, kind: 'DUNGEON', areas, assets, ...extra };
}

function makeSnapshot({ maps, location, messages = [], settings = {} }) {
    return {
        mode: 'append',
        components: {
            'global-config': { value: { enabled: true, ...settings } },
            'campaign-config': { value: { enabled: true } },
            tracker: { value: { currentMemo: '[TIME]\nCurrent Time: 09:00 AM, Day 1\n[/TIME]' } },
        },
        lore: { maps: Object.fromEntries(maps.map(site => [site.entryId, site])) },
        chat: {
            messages: [
                ...(location ? [{ id: 'prev-a', payload: { is_user: false, mes: `You stand here.\n\n*(Location: ${location})*` } }] : []),
                ...messages,
                { id: 'u1', payload: { is_user: true, mes: 'I look ahead.' } },
            ],
        },
    };
}

function buildHierarchy() {
    const tristram = {
        entryId: 'LOC:1',
        siteRoot: 'Khanduras :: Tristram',
        hostEntryId: null,
        hostAreaId: null,
        document: {
            version: 3,
            site: 'Khanduras :: Tristram',
            kind: 'SETTLEMENT',
            areas: [
                { id: 'square', name: 'Village Square', knowledge: 'VISITED', geometry: ['A stone well.'], connections: [{ to: 'steps', state: 'OPEN', detail: 'Up the hill' }] },
                { id: 'steps', name: 'Cathedral Approach', knowledge: 'VISITED', geometry: ['Mossy steps.'], connections: [{ to: 'square', state: 'OPEN', detail: 'Downhill' }] },
            ],
            assets: [
                { id: 'cath-gw', kind: 'SUBDUNGEON', name: 'Depth 1 — Cathedral & Catacombs', location: 'steps', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Blackened doors.' },
                { id: 'annex-gw', kind: 'SUBDUNGEON', name: 'Archives', location: 'steps', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Small side door.' },
            ],
        },
    };
    const cathedral = {
        entryId: 'LOC:2',
        siteRoot: 'Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral & Catacombs',
        hostEntryId: 'LOC:1',
        hostAreaId: 'steps',
        document: makeDoc(
            'Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral & Catacombs',
            [
                { id: 'nave', name: 'Desecrated Nave', knowledge: 'UNREVEALED', geometry: ['Ash-covered pews.'], connections: [{ to: 'fissure', state: 'OPEN', detail: 'Down' }] },
                { id: 'fissure', name: 'Fissure to the Depths', knowledge: 'UNREVEALED', geometry: ['Obsidian lip.'], connections: [{ to: 'nave', state: 'OPEN', detail: 'Up' }] },
            ],
            [
                { id: 'fissure-gw', kind: 'SUBDUNGEON', name: 'Depth 2 — Caves & Hellscape', location: 'fissure', state: 'ACTIVE', knowledge: 'UNREVEALED', detail: 'Sulfurous stair.' },
                { id: 'dead', kind: 'CREATURE', name: 'Risen Dead', location: 'nave', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 5, detail: 'Shambles in the ash.' },
            ],
            { entranceAreaId: 'nave' },
        ),
    };
    const hell = {
        entryId: 'LOC:3',
        siteRoot: 'Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral & Catacombs :: Fissure to the Depths :: Depth 2 — Caves & Hellscape',
        hostEntryId: 'LOC:2',
        hostAreaId: 'fissure',
        document: makeDoc(
            'Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral & Catacombs :: Fissure to the Depths :: Depth 2 — Caves & Hellscape',
            [
                { id: 'magma', name: 'Magma Throat', knowledge: 'UNREVEALED', geometry: ['Basalt stepping stones.'], connections: [] },
            ],
            [
                { id: 'maw', kind: 'CREATURE', name: 'Lava Maw', location: 'magma', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 3, detail: 'Hound-sized magma beasts.' },
            ],
            { entranceAreaId: 'magma' },
        ),
    };
    const annex = {
        entryId: 'LOC:4',
        siteRoot: 'Khanduras :: Tristram :: Cathedral Approach :: Archives',
        hostEntryId: 'LOC:1',
        hostAreaId: 'steps',
        document: makeDoc(
            'Khanduras :: Tristram :: Cathedral Approach :: Archives',
            [{ id: 'lobby', name: 'Reading Room', knowledge: 'UNREVEALED', geometry: ['Dusty stacks.'], connections: [] }],
            [],
            { entranceAreaId: 'lobby' },
        ),
    };
    const isolated = {
        entryId: 'LOC:5',
        siteRoot: 'Khanduras :: Far Keep',
        hostEntryId: null,
        hostAreaId: null,
        document: makeDoc('Khanduras :: Far Keep', [{ id: 'gate', name: 'Outer Gate', knowledge: 'UNREVEALED', geometry: ['Iron gate.'], connections: [] }]),
    };
    return { tristram, cathedral, hell, annex, isolated };
}

describe('connected map inspection resolver', () => {
    test('gates availability on an unambiguous active site with verified links', () => {
        const { tristram, cathedral, isolated } = buildHierarchy();
        expect(createConnectedMapInspector(makeSnapshot({ maps: [tristram, cathedral], location: 'Khanduras, Tristram, Cathedral Approach' })).available).toBe(true);
        expect(createConnectedMapInspector(makeSnapshot({ maps: [tristram, cathedral], location: 'Khanduras, [OPEN]' })).available).toBe(false);
        expect(createConnectedMapInspector(makeSnapshot({ maps: [isolated], location: 'Khanduras, Far Keep, Outer Gate' })).available).toBe(false);
        expect(createConnectedMapInspector(makeSnapshot({ maps: [tristram, cathedral], location: '' })).available).toBe(false);
    });

    test('supports outbound child, multi-hop frontier, reverse parent, and sibling disambiguation', () => {
        const { tristram, cathedral, hell, annex, isolated } = buildHierarchy();
        const inspector = createConnectedMapInspector(makeSnapshot({
            maps: [tristram, cathedral, hell, annex, isolated],
            location: 'Khanduras, Tristram, Cathedral Approach',
        }));

        // Ambiguous direction: 'child' with two siblings on the same landing.
        const ambig = inspector.inspect({ direction: 'child' });
        expect(ambig).toContain('Inspection unavailable (ambiguous_target)');
        expect(ambig).toContain('Archives');

        // Unconnected site refused.
        expect(inspector.inspect({ site: 'Far Keep' })).toContain('Inspection unavailable (not_connected)');

        // Exact child works and formats using Narrator map formatter.
        const depth1 = inspector.inspect({ site: 'Depth 1 — Cathedral & Catacombs' });
        expect(depth1).toContain('[CONNECTED_MAP — INTERNAL GM CANON (READ-ONLY)]');
        expect(depth1).toContain('Link: Khanduras :: Tristram (Cathedral Approach) -> Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral & Catacombs (Desecrated Nave) [LOC:2/nave]');
        expect(depth1).toContain('Area: Desecrated Nave [UNREVEALED]');
        expect(depth1).toContain('Risen Dead');

        // Repeat call is deduplicated and does not consume the distinct cap.
        expect(inspector.inspect({ site: 'LOC:2' })).toContain('Already inspected');

        // Multi-hop: Depth 2 is now on the frontier via LOC:2.
        const depth2 = inspector.inspect({ site: 'Depth 2 — Caves & Hellscape' });
        expect(depth2).toContain('[LOC:3/magma]');
        expect(depth2).toContain('Lava Maw');

        // Sibling annex is still reachable via LOC:1 (6th call).
        const sibling = inspector.inspect({ site: 'Archives' });
        expect(sibling).toContain('[LOC:4/lobby]');
        expect(sibling).toContain('Reading Room');

        // 7th call in the same turn hits the total call cap.
        expect(inspector.inspect({ site: 'LOC:2' })).toContain('Inspection unavailable (limit_reached)');

        // Reverse parent inspection from Depth 2.
        const reverse = createConnectedMapInspector(makeSnapshot({
            maps: [tristram, cathedral, hell],
            location: 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths, Depth 2 — Caves & Hellscape, Magma Throat',
        }));
        const parentRes = reverse.inspect({ direction: 'parent' });
        expect(parentRes).toContain('[LOC:2/fissure]');
        expect(parentRes).toContain('Area: Fissure to the Depths');
    });

    test('refuses stale links, blocked gateways, and enforces inspection limits including replay', () => {
        const { tristram, cathedral, hell, annex } = buildHierarchy();
        // Stale entranceAreaId and unknown target
        const staleChild = structuredClone(cathedral);
        delete staleChild.document.entranceAreaId;
        const staleInspector = createConnectedMapInspector(makeSnapshot({
            maps: [tristram, staleChild],
            location: 'Khanduras, Tristram, Cathedral Approach',
        }));
        expect(staleInspector.inspect({ site: 'Nonexistent Crypt' })).toContain('Inspection unavailable (missing_target)');
        expect(staleInspector.inspect({ site: 'LOC:2' })).toContain('Inspection unavailable (stale_link)');

        // Blocked SUBDUNGEON gateway
        const blockedHost = structuredClone(tristram);
        blockedHost.document.assets[0].state = 'LOCKED';
        const blockedInspector = createConnectedMapInspector(makeSnapshot({
            maps: [blockedHost, cathedral],
            location: 'Khanduras, Tristram, Cathedral Approach',
        }));
        expect(blockedInspector.inspect({ site: 'LOC:2' })).toContain('Inspection unavailable (inaccessible_link)');
        expect(blockedInspector.inspect({ site: 'LOC:2' })).toContain('LOCKED');

        // Cap enforcement across replayStored
        const extraChild = {
            ...structuredClone(annex),
            entryId: 'LOC:9',
            siteRoot: 'Khanduras :: Tristram :: Cathedral Approach :: Vault',
            document: makeDoc('Khanduras :: Tristram :: Cathedral Approach :: Vault', [{ id: 'v', name: 'Vault Room', geometry: [], connections: [] }], [], { entranceAreaId: 'v' }),
        };
        const capped = createConnectedMapInspector(makeSnapshot({
            maps: [tristram, cathedral, hell, annex, extraChild],
            location: 'Khanduras, Tristram, Cathedral Approach',
        }));
        const r1 = capped.inspect({ site: 'LOC:2' });
        const r2 = capped.inspect({ site: 'LOC:3' });
        const r3 = capped.inspect({ site: 'LOC:4' });
        expect(r1).toContain('[CONNECTED_MAP');
        expect(r2).toContain('[CONNECTED_MAP');
        expect(r3).toContain('[CONNECTED_MAP');
        expect(capped.inspect({ site: 'LOC:9' })).toContain('Inspection unavailable (limit_reached)');

        const replayed = createConnectedMapInspector(makeSnapshot({
            maps: [tristram, cathedral, hell, annex, extraChild],
            location: 'Khanduras, Tristram, Cathedral Approach',
        }));
        expect(MAX_MAP_INSPECTIONS_PER_RUN).toBe(3);
        replayed.replayStored({ name: INSPECT_CONNECTED_MAP_TOOL_NAME }, r1);
        replayed.replayStored({ name: INSPECT_CONNECTED_MAP_TOOL_NAME }, r2);
        replayed.replayStored({ name: INSPECT_CONNECTED_MAP_TOOL_NAME }, r3);
        expect(replayed.inspect({ site: 'LOC:9' })).toContain('Inspection unavailable (limit_reached)');
    });
});

describe('Narrator execution with inspect_connected_map, prose survival, and combat retry_turn', () => {
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chatId;
    let profile;
    let targets;

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connected-map-inspection-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        multihog = new MultihogRepository(root);
        const world = buildDiabloBootlegWorld({ now: 0 });
        const imported = importWorldLibrary(app, world, { mutationId: 'import-world' });
        chatId = launchWorldLibrary({
            app, chats, lore, worldId: imported.world.id, expectedWorldRevision: imported.world.revision,
            ownerKey: 'tester', name: world.title, mutationId: 'launch-world',
        }).chatId;
        profile = multihog.saveGenerationProfile({
            name: 'Test Narrator', provider: 'openrouter', config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'profile',
        });
        const catalog = lore.catalog({ scopeId: chatId });
        const maps = lore.listMaps({ scopeId: chatId });
        targets = new Map();
        for (const loc of world.locations.filter(l => l.map)) {
            const entry = catalog.find(e => e.label === loc.label);
            const map = maps.find(m => m.entryId === entry.id);
            targets.set(loc.key, map);
        }
    });

    afterEach(() => {
        multihog?.close();
        chats?.close();
        lore?.close();
        app?.close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    function seedLocation(locationText, extraMemo = '') {
        const chat = chats.getChat(chatId);
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: `seed-${chat.revision}`,
            operations: [{
                type: 'message.append',
                payload: { name: 'Narrator', is_user: false, mes: `You pause here.\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${locationText})*\n*Level 1 | 09:00 AM, Day 1*` },
            }],
        });
        const tracker = multihog.getComponent('campaign', chatId, 'tracker');
        multihog.commitComponent({
            scope: 'campaign', scopeId: chatId, component: 'tracker', expectedRevision: tracker.revision, mutationId: `tracker-${tracker.revision}`,
            operations: [{
                type: 'set', path: 'currentMemo',
                value: extraMemo || '[TIME]\nLast Rest: 08:00 AM, Day 1\nCurrent Time: 09:00 AM, Day 1\n[/TIME]\n\n[CHARACTER]\nHero: 16/16 HP\nSaves: Fort +0 | Ref +0 | Will +0\n[/CHARACTER]',
            }],
        });
    }

    function queueTurn(mes) {
        const chat = chats.getChat(chatId);
        return chats.queueGeneration({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: `turn-${chat.revision}`,
            profileId: profile.id, userMessage: { name: 'Player', is_user: true, mes },
        });
    }

    test('preserves streamed approach prose exactly once across inspect_connected_map, stays read-only and private', async () => {
        const approachLocation = 'Khanduras, Tristram, Cathedral Approach';
        const naveLocation = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave';
        seedLocation(approachLocation);
        const mapsBefore = JSON.stringify(lore.listMaps({ scopeId: chatId }));
        const catalogBefore = JSON.stringify(lore.catalog({ scopeId: chatId }));
        const trackerBefore = JSON.stringify(multihog.getComponent('campaign', chatId, 'tracker').value);

        const approachProse = 'You climb the cracked stone steps and push open the blackened cathedral doors.';
        const queued = queueTurn('I step inside the cathedral.');
        const requests = [];
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'move',
                                siteId: targets.get('cathedral').entryId,
                                areaId: 'nave',
                                crossedGateways: [{
                                    fromSiteId: targets.get('tristram').entryId, fromAreaId: 'cathedral-steps',
                                    toSiteId: targets.get('cathedral').entryId, toAreaId: 'nave',
                                }],
                                unmappedLabel: null,
                                supportingPassage: 'Ash coats toppled oak pews inside.',
                                reason: 'Entered nave.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose !== 'narrator') {
                        yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    requests.push(request);
                    if (requests.length === 1) {
                        yield { type: 'delta', text: approachProse };
                        yield { type: 'tool_call', id: 'insp-1', name: INSPECT_CONNECTED_MAP_TOOL_NAME, arguments: JSON.stringify({ site: 'Depth 1 — Cathedral & Catacombs' }) };
                        yield { type: 'done', finishReason: 'tool_calls' };
                    } else {
                        // Deliberately echo approachProse to verify deduplication.
                        yield { type: 'delta', text: `${approachProse}\n\nAsh coats toppled oak pews inside.\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${naveLocation})*\n*Level 1 | 09:02 AM, Day 1*` };
                        yield { type: 'done', finishReason: 'stop' };
                    }
                },
            },
        });
        await coordinator.waitForIdle();

        expect(requests[0].tools.some(t => t.function?.name === INSPECT_CONNECTED_MAP_TOOL_NAME)).toBe(true);
        const toolResultMsg = requests[1].messages.find(m => m.role === 'tool');
        expect(toolResultMsg.content).toContain('[CONNECTED_MAP — INTERNAL GM CANON (READ-ONLY)]');
        expect(toolResultMsg.content).toContain('Desecrated Nave');

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.assistantMessage.payload.mes.split(approachProse).length - 1).toBe(1);
        expect(run.assistantMessage.payload.mes).toContain('Ash coats toppled oak pews inside.');
        expect(run.assistantMessage.payload.mes).not.toContain('CONNECTED_MAP');

        const messages = chats.getChat(chatId).messages;
        expect(messages.some(m => m.extra?.is_tool_intermediary)).toBe(false);
        expect(messages.some(m => m.extra?.tool_invocations?.some(i => i.name === INSPECT_CONNECTED_MAP_TOOL_NAME))).toBe(false);
        expect(JSON.stringify(messages)).not.toContain('CONNECTED_MAP');

        // Read-only invariant
        expect(JSON.stringify(lore.listMaps({ scopeId: chatId }))).toBe(mapsBefore);
        expect(JSON.stringify(lore.catalog({ scopeId: chatId }))).toBe(catalogBefore);
        expect(JSON.stringify(multihog.getComponent('campaign', chatId, 'tracker').value)).toBe(trackerBefore);

        // Next turn prompt does not leak private tool output
        const nextPrompt = composeNarratorMessages({ chat: { messages: messages.map(payload => ({ id: payload.message_id, payload })) } });
        expect(JSON.stringify(nextPrompt)).not.toContain('CONNECTED_MAP');

        // visibleToolMessage strips inspect_connected_map defensively
        expect(visibleToolMessage({ is_system: true, extra: { tool_invocations: [{ name: INSPECT_CONNECTED_MAP_TOOL_NAME }] } })).toBeNull();
    });

    test('preserves streamed approach prose exactly once across start_combat with batching and survives resume', async () => {
        const fissureLocation = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths';
        const magmaLocation = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths, Depth 2 — Caves & Hellscape, Magma Throat';
        seedLocation(fissureLocation);
        const cfg = multihog.getComponent('campaign', chatId, 'campaign-config');
        multihog.commitComponent({
            scope: 'campaign', scopeId: chatId, component: 'campaign-config', expectedRevision: cfg.revision, mutationId: 'batch-1',
            operations: [
                { type: 'set', path: 'combatManual', value: false },
            ],
        });
        const gcfg = multihog.getComponent('global', 'current', 'global-config');
        multihog.commitComponent({
            scope: 'global', scopeId: 'current', component: 'global-config', expectedRevision: gcfg.revision, mutationId: 'batch-size-1',
            operations: [{ type: 'set', path: 'combatBatchSize', value: 1 }],
        });

        const approachProse = 'You commit to the rift and descend the crooked obsidian steps onto the basalt slabs.';
        const queued = queueTurn('I go down the obsidian steps.');
        let narratorRound = 0;
        let injected = false;
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            testHooks: {
                rollInitiativeDie: () => 10,
                beforeFinalize() {
                    if (!injected) {
                        injected = true;
                        throw new Error('injected:beforeFinalize');
                    }
                },
            },
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'combat-initializer') {
                        yield {
                            type: 'delta',
                            text: '[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Lava Maw (15) -> Hero (10)\nENEMIES:\nLava Maw: 22/22 HP\nAtt/def: Bite (1 attack, +6 / 1d8+3) | Hide (AC: 14)\nSaves: Fort +4, Ref +3, Will +1\nOther: Soldier\nStatus: Healthy\n[/COMBAT]',
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'move',
                                siteId: targets.get('hell').entryId,
                                areaId: 'magma-throat',
                                crossedGateways: [{
                                    fromSiteId: targets.get('cathedral').entryId, fromAreaId: 'hell-stair',
                                    toSiteId: targets.get('hell').entryId, toAreaId: 'magma-throat',
                                }],
                                unmappedLabel: null,
                                supportingPassage: 'descend the crooked obsidian steps onto the basalt slabs.',
                                reason: 'Descended to Magma Throat.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial-reconcile') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                kind: 'mapped',
                                siteId: targets.get('hell').entryId,
                                areaId: 'magma-throat',
                                crossedGateways: [{
                                    fromSiteId: targets.get('cathedral').entryId, fromAreaId: 'hell-stair',
                                    toSiteId: targets.get('hell').entryId, toAreaId: 'magma-throat',
                                }],
                                unmappedLabel: null,
                                supportingPassage: 'descend the crooked obsidian steps onto the basalt slabs.',
                                reason: 'Approach prose places the party in Magma Throat; combat footer defaulted to prior location.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose !== 'narrator') {
                        yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    narratorRound++;
                    if (narratorRound === 1) {
                        yield { type: 'delta', text: approachProse };
                        yield { type: 'tool_call', id: 'sc-1', name: 'start_combat', arguments: JSON.stringify({ enemies: ['Lava Maw'], context: 'Party descended onto stepping stones.' }) };
                        yield { type: 'done', finishReason: 'tool_calls' };
                    } else if (narratorRound === 2) {
                        yield { type: 'delta', text: '**⚔ Lava Maw**\n\nLava Maw lunges across the stone!\n' };
                        yield { type: 'done', finishReason: 'stop' };
                    } else {
                        yield { type: 'delta', text: `The beast resets on the slab.\n\n<choices><button>1. Strike back</button></choices>\n\n*(Status: 12/16 HP) | (XP: 10/100) | (Location: ${magmaLocation})*\n*Level 1 | 09:05 AM, Day 1*` };
                        yield { type: 'done', finishReason: 'stop' };
                    }
                },
            },
        });
        await coordinator.waitForIdle();
        const narratorJob = multihog.getGenerationRun(queued.runId).jobs.find(j => j.kind === 'narrator');
        expect(narratorJob.status).toBe('waiting_retry');
        multihog.database.prepare('UPDATE multihog_generation_jobs SET next_attempt_at = 0 WHERE id = ?').run(narratorJob.id);
        await coordinator.waitForIdle();

        const run = multihog.getGenerationRun(queued.runId);
        const finalMes = run.assistantMessage.payload.mes;
        expect(finalMes.split(approachProse).length - 1).toBe(1);
        expect(finalMes).toContain('Lava Maw lunges across the stone!');
        expect(chats.getChat(chatId).messages.some(m => m.extra?.is_tool_intermediary)).toBe(false);
        expect(targets.get('hell')).toBeTruthy();
    });

    test('completes a valid stay footer when a combat player slice returns <retry_turn/> without Location', async () => {
        const magmaLocation = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths, Depth 2 — Caves & Hellscape, Magma Throat';
        const combatMemo = [
            '[TIME]', 'Last Rest: 08:00 AM, Day 1', 'Current Time: 09:52 AM, Day 1', '[/TIME]',
            '[CHARACTER]', 'Player: 3/16 HP', 'Saves: Fort +0 | Ref +0 | Will +0', '[/CHARACTER]',
            '[COMBAT]', 'COMBAT ROUND 1',
            'Initiative/Turn Order: Player (15) -> Lava Maw (10)',
            'ENEMIES:', 'Lava Maw: 22/22 HP', 'Att/def: Bite (1 attack, +6 / 1d8+3) | Hide (AC: 14)', 'Status: Healthy',
            '[/COMBAT]',
        ].join('\n');
        seedLocation(magmaLocation, combatMemo);
        const gcfg = multihog.getComponent('global', 'current', 'global-config');
        multihog.commitComponent({
            scope: 'global', scopeId: 'current', component: 'global-config', expectedRevision: gcfg.revision, mutationId: 'batch-1-rt',
            operations: [{ type: 'set', path: 'combatBatchSize', value: 1 }],
        });
        const queued = queueTurn('If safe, I proceed to the stone bridge.');
        let validationEvent = null;
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            testHooks: { onLocationValidation: event => { validationEvent ??= event; } },
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'stay',
                                siteId: targets.get('hell').entryId,
                                areaId: 'magma-throat',
                                crossedGateways: [],
                                unmappedLabel: null,
                                supportingPassage: 'advancing safely is impossible.',
                                reason: 'Stayed in Magma Throat.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose !== 'narrator') {
                        yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    yield {
                        type: 'delta',
                        text: '**⚔ Player**\n\nLava Maw blocks the near slab; advancing safely is impossible.\n<retry_turn/>\n<choices><button>1. Fight</button></choices>',
                    };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        await coordinator.waitForIdle();

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.jobs.find(j => j.kind === 'narrator').error).toBeNull();
        expect(validationEvent?.decision).toBe('accepted');
        expect(run.assistantMessage.payload.mes).toContain(`(Location: ${magmaLocation})`);
        expect(run.assistantMessage.payload.mes).toContain('(XP: 10/100)');
        expect(run.assistantMessage.payload.mes).not.toContain('<retry_turn/>');
    });
});
