import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { buildDiabloBootlegWorld } from '../public/scripts/multihog/world-library-package.js';
import { importWorldLibrary, launchWorldLibrary } from '../src/multihog/world-library.js';
import { visibleToolMessage } from '../public/scripts/multihog/tool-invocation-format.js';

describe('Narrator prose survival across private combat tools and combat retry_turn', () => {
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chatId;
    let profile;
    let targets;

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'narrator-prose-combat-'));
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

    test('preserves streamed approach prose exactly once across start_combat with batching and survives resume', async () => {
        const fissureLocation = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths';
        const magmaLocation = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths, Depth 2 — Caves & Hellscape, Magma Throat';
        seedLocation(fissureLocation);
        const cfg = multihog.getComponent('campaign', chatId, 'campaign-config');
        multihog.commitComponent({
            scope: 'campaign', scopeId: chatId, component: 'campaign-config', expectedRevision: cfg.revision, mutationId: 'batch-1',
            operations: [{ type: 'set', path: 'combatManual', value: false }],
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
        let firstNarratorTools = null;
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
                        firstNarratorTools = request.tools || [];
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

        // Retired inspect_connected_map tool must no longer be offered.
        expect(firstNarratorTools.some(t => t.function?.name === 'inspect_connected_map')).toBe(false);
        const run = multihog.getGenerationRun(queued.runId);
        const finalMes = run.assistantMessage.payload.mes;
        expect(finalMes.split(approachProse).length - 1).toBe(1);
        expect(finalMes).toContain('Lava Maw lunges across the stone!');
        expect(chats.getChat(chatId).messages.some(m => m.extra?.is_tool_intermediary)).toBe(false);

        // Historical inspect_connected_map drawers remain defensively stripped from display.
        expect(visibleToolMessage({ is_system: true, extra: { tool_invocations: [{ name: 'inspect_connected_map' }] } })).toBeNull();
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
