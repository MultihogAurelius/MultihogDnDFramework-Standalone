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
import {
    SPATIAL_OCCUPANCY_VERSION,
    deriveMappedBreadcrumb,
    formatOccupancyLocation,
    projectLocationFooter,
    resolveFooterLocationToCandidate,
    validateCommittedOccupancy,
} from '../public/scripts/multihog/spatial-occupancy.js';
import {
    readLatestChatOccupancy,
    readMessageOccupancy,
    resolveOccupancyBreadcrumbFromDb,
    writeMessageOccupancy,
} from '../src/multihog/spatial-occupancy-store.js';
import { validateReconciliationVerdict } from '../src/multihog/spatial-reconciliation.js';
import { buildCompactSpatialGraph } from '../src/multihog/shadow-spatial-judgment.js';
import { buildDiabloBootlegWorld } from '../public/scripts/multihog/world-library-package.js';
import { importWorldLibrary, launchWorldLibrary } from '../src/multihog/world-library.js';

function makeFixtureMaps() {
    return [
        {
            entryId: 'LOC:1',
            siteRoot: 'Khanduras :: Tristram',
            label: 'Tristram',
            hostEntryId: null,
            hostAreaId: null,
            document: {
                version: 3,
                site: 'Khanduras :: Tristram',
                kind: 'SETTLEMENT',
                areas: [
                    { id: 'square', name: 'Village Square', connections: [{ to: 'steps', state: 'OPEN' }] },
                    { id: 'steps', name: 'Cathedral Approach', connections: [{ to: 'square', state: 'OPEN' }] },
                ],
                assets: [
                    { id: 'cath-gw', kind: 'SUBDUNGEON', name: 'Depth 1 — Cathedral', location: 'steps', state: 'ACTIVE' },
                ],
            },
        },
        {
            entryId: 'LOC:2',
            siteRoot: 'Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral',
            label: 'Depth 1 — Cathedral',
            hostEntryId: 'LOC:1',
            hostAreaId: 'steps',
            document: {
                version: 3,
                site: 'Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral',
                kind: 'DUNGEON',
                entranceAreaId: 'nave',
                areas: [
                    { id: 'nave', name: 'Desecrated Nave', connections: [{ to: 'fissure', state: 'OPEN' }] },
                    { id: 'fissure', name: 'Fissure to the Depths', connections: [{ to: 'nave', state: 'OPEN' }] },
                ],
                assets: [],
            },
        },
    ];
}

describe('spatial-occupancy contract & projection', () => {
    test('validates all four occupancy kinds and keeps uncertain distinct from stay/mapped', () => {
        expect(validateCommittedOccupancy({
            version: SPATIAL_OCCUPANCY_VERSION,
            kind: 'mapped',
            siteId: 'LOC:2',
            areaId: 'nave',
            breadcrumbSnapshot: ['Khanduras', 'Tristram', 'Cathedral Approach', 'Depth 1 — Cathedral', 'Desecrated Nave'],
        }).ok).toBe(true);

        expect(validateCommittedOccupancy({
            version: SPATIAL_OCCUPANCY_VERSION,
            kind: 'open_country',
            siteId: null,
            areaId: null,
            territoryId: 'LOC:1',
            breadcrumbSnapshot: ['Khanduras', '[OPEN]'],
        })).toMatchObject({ ok: true, value: { kind: 'open_country', breadcrumbSnapshot: ['Khanduras'] } });

        expect(validateCommittedOccupancy({
            version: SPATIAL_OCCUPANCY_VERSION,
            kind: 'unmapped',
            siteId: null,
            areaId: null,
            label: 'Muddy Side Tunnel',
            breadcrumbSnapshot: ['Muddy Side Tunnel'],
        }).ok).toBe(true);

        const uncertain = validateCommittedOccupancy({
            version: SPATIAL_OCCUPANCY_VERSION,
            kind: 'uncertain',
            siteId: null,
            areaId: null,
            reason: 'Narration contradicts itself.',
            priorOccupancy: { siteId: 'LOC:2', areaId: 'nave' },
        });
        expect(uncertain.ok).toBe(true);
        expect(uncertain.value.siteId).toBeNull();
        expect(uncertain.value.areaId).toBeNull();
        expect(formatOccupancyLocation(uncertain.value)).toBeNull();

        // Reject invalid payloads.
        expect(validateCommittedOccupancy({ version: 2, kind: 'mapped', siteId: 'LOC:2', areaId: 'nave', breadcrumbSnapshot: [] }).ok).toBe(false);
        expect(validateCommittedOccupancy({ version: 1, kind: 'mapped', siteId: 'LOC:2', areaId: '', breadcrumbSnapshot: [] }).ok).toBe(false);
        expect(validateCommittedOccupancy({ version: 1, kind: 'uncertain', siteId: 'LOC:2', areaId: 'nave', reason: 'bad' }).ok).toBe(false);
        expect(validateCommittedOccupancy({ version: 1, kind: 'unmapped', label: '', breadcrumbSnapshot: [] }).ok).toBe(false);
    });

    test('derives breadcrumbs strictly by (siteId, areaId) across renames and area reordering', () => {
        const maps = makeFixtureMaps();
        expect(deriveMappedBreadcrumb(maps, 'LOC:2', 'nave')).toEqual([
            'Khanduras', 'Tristram', 'Cathedral Approach', 'Depth 1 — Cathedral', 'Desecrated Nave',
        ]);

        // Reorder areas and rename host gateway, child map, and room.
        const renamed = structuredClone(maps);
        renamed[0].document.areas[1].name = 'Ruined Steps';
        renamed[1].label = 'Sunken Basilica';
        renamed[1].document.areas.reverse();
        renamed[1].document.areas.find(a => a.id === 'nave').name = 'Ash-Choked Nave';

        expect(deriveMappedBreadcrumb(renamed, 'LOC:2', 'nave')).toEqual([
            'Khanduras', 'Tristram', 'Ruined Steps', 'Sunken Basilica', 'Ash-Choked Nave',
        ]);
        // Non-existent IDs return null rather than falling back to array index 0.
        expect(deriveMappedBreadcrumb(renamed, 'LOC:2', 'missing-room')).toBeNull();
    });

    test('projects only the Location field while preserving Status, HP, XP, Level, and Time verbatim', () => {
        const maps = makeFixtureMaps();
        const text = [
            'You step carefully past the broken pews.',
            '',
            '*(Status: 14/16 HP) | (XP: 25/100) | (Location: Old Wrong Room)*',
            '*Level 2 | 09:15 AM, Day 1*',
        ].join('\n');
        const occ = {
            version: 1,
            kind: 'mapped',
            siteId: 'LOC:2',
            areaId: 'nave',
            breadcrumbSnapshot: ['Fallback'],
        };
        const projected = projectLocationFooter(text, occ, maps);
        expect(projected).toBe([
            'You step carefully past the broken pews.',
            '',
            '*(Status: 14/16 HP) | (XP: 25/100) | (Location: Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral, Desecrated Nave)*',
            '*Level 2 | 09:15 AM, Day 1*',
        ].join('\n'));

        // Appends footer cleanly if missing.
        expect(projectLocationFooter('Short reply.', occ, maps)).toBe(
            'Short reply.\n\n*(Location: Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral, Desecrated Nave)*',
        );

        // Uncertain leaves text untouched.
        expect(projectLocationFooter(text, { version: 1, kind: 'uncertain', reason: 'ambiguous' }, maps)).toBe(text);
    });

    test('resolveFooterLocationToCandidate handles settlement, dungeon, open country, and unmapped', () => {
        const maps = makeFixtureMaps();
        expect(resolveFooterLocationToCandidate(maps, 'Khanduras, Tristram, Village Square')).toMatchObject({
            kind: 'mapped', siteId: 'LOC:1', areaId: 'square',
        });
        expect(resolveFooterLocationToCandidate(maps, 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral, Fissure to the Depths')).toMatchObject({
            kind: 'mapped', siteId: 'LOC:2', areaId: 'fissure',
        });
        expect(resolveFooterLocationToCandidate(maps, 'Khanduras, [OPEN]')).toMatchObject({
            kind: 'open_country', breadcrumbSnapshot: ['Khanduras'],
        });
        expect(resolveFooterLocationToCandidate(maps, 'Some Distant Hamlet')).toMatchObject({
            kind: 'unmapped', label: 'Some Distant Hamlet',
        });
    });

    test('validateReconciliationVerdict enforces graph membership and non-forced restraint', () => {
        const graph = buildCompactSpatialGraph(makeFixtureMaps());
        expect(validateReconciliationVerdict(JSON.stringify({
            kind: 'mapped',
            siteId: 'LOC:2',
            areaId: 'nave',
            crossedGateways: [{ fromSiteId: 'LOC:1', fromAreaId: 'steps', toSiteId: 'LOC:2', toAreaId: 'nave' }],
            supportingPassage: 'You step into the nave.',
            reason: 'Entered nave.',
        }), graph).ok).toBe(true);

        expect(validateReconciliationVerdict(JSON.stringify({
            kind: 'mapped', siteId: 'LOC:2', areaId: 'nonexistent', supportingPassage: 'x',
        }), graph).ok).toBe(false);

        expect(validateReconciliationVerdict(JSON.stringify({
            kind: 'unmapped', siteId: 'LOC:2', areaId: 'nave', unmappedLabel: 'Cave', supportingPassage: 'x',
        }), graph).ok).toBe(false);

        expect(validateReconciliationVerdict(JSON.stringify({
            kind: 'uncertain', siteId: null, areaId: null, reason: 'Contradictory text.',
        }), graph).ok).toBe(true);
    });
});

describe('spatial occupancy atomic persistence & reconciliation gate', () => {
    let tempRoot;
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chatId;
    let targets;
    let profile;

    function openAll() {
        app = new AppStateRepository(directories.root);
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        lore = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        multihog = new MultihogRepository(directories.root);
    }

    function closeAll() {
        multihog?.close();
        lore?.close();
        chats?.close();
        app?.close();
    }

    function seedDiabloWorld() {
        const worldPkg = buildDiabloBootlegWorld({ now: 0 });
        const imported = importWorldLibrary(app, worldPkg, { mutationId: 'import-diablo' });
        const launched = launchWorldLibrary({
            app, chats, lore,
            worldId: imported.world.id,
            expectedWorldRevision: imported.world.revision,
            ownerKey: 'tester',
            name: worldPkg.title,
            mutationId: 'launch-diablo',
        });
        chatId = launched.chatId;
        targets = new Map();
        const cat = lore.catalog({ scopeId: chatId });
        for (const row of cat) {
            const m = lore.getMap(row.id);
            if (!m?.document?.areas) continue;
            for (const area of m.document.areas) {
                targets.set(`${row.label}::${area.id}`, {
                    siteId: row.id,
                    entryRowId: row.rowId,
                    areaId: area.id,
                    areaName: area.name,
                    siteRoot: m.document.site,
                });
            }
        }
        profile = multihog.saveGenerationProfile({
            name: 'Test', provider: 'custom', config: { model: 'test-model', endpoint: 'http://127.0.0.1:1/v1' },
            secretRefs: {}, expectedRevision: 0, mutationId: 'prof-1',
        });
    }

    function seedLocationMessage(location, memo = '[TIME]\nCurrent Time: 09:00 AM, Day 1\n[/TIME]\n[CHARACTER]\nPlayer: 16/16 HP\n[/CHARACTER]') {
        const live = chats.getChat(chatId);
        chats.commitChat({
            chatId,
            expectedRevision: live.revision,
            loadToken: live.loadToken,
            mutationId: `seed-${Date.now()}-${Math.random()}`,
            operations: [
                { type: 'message.append', payload: { name: 'Player', is_user: true, mes: 'Wait.' } },
                { type: 'message.append', payload: { name: 'Game Master', is_user: false, mes: `Standing ready.\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${location})*\n*Level 1 | 09:00 AM, Day 1*` } },
            ],
        });
        const tracker = multihog.getComponent('campaign', chatId, 'tracker');
        multihog.commitComponent({
            scope: 'campaign', scopeId: chatId, component: 'tracker',
            expectedRevision: tracker.revision, mutationId: `memo-${Date.now()}-${Math.random()}`,
            operations: [{ type: 'set', path: 'currentMemo', value: memo }],
        });
    }

    function queueTurn(userText) {
        const live = chats.getChat(chatId);
        return chats.queueGeneration({
            chatId,
            expectedRevision: live.revision,
            loadToken: live.loadToken,
            mutationId: `q-${Date.now()}-${Math.random()}`,
            profileId: profile.id,
            userMessage: { name: 'Player', is_user: true, mes: userText },
        });
    }

    function findTargetByArea(areaId) {
        for (const t of targets.values()) {
            if (t.areaId === areaId) return t;
        }
        throw new Error(`Area not found: ${areaId}`);
    }

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-slice5-'));
        directories = {
            root: tempRoot,
            chats: path.join(tempRoot, 'chats'),
            groupChats: path.join(tempRoot, 'group chats'),
            groups: path.join(tempRoot, 'groups'),
            worlds: path.join(tempRoot, 'worlds'),
        };
        for (const d of Object.values(directories)) fs.mkdirSync(d, { recursive: true });
        openAll();
        seedDiabloWorld();
    });

    afterEach(() => {
        closeAll();
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    test('fast-path agree-mapped commits atomically, survives reload, rename, rewind/redo, and branch remapping', async () => {
        const nave = findTargetByArea('nave');
        const steps = findTargetByArea('cathedral-steps');
        const stepsLoc = 'Khanduras, Tristram, Cathedral Approach';
        const naveLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave';
        seedLocationMessage(stepsLoc);

        const requests = [];
        const queued = queueTurn('I step inside the cathedral.');
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            provider: {
                async *dispatch(request) {
                    requests.push(request);
                    if (request.purpose === 'narrator') {
                        yield { type: 'reasoning', text: 'Secret chain of thought about crypts.' };
                        yield { type: 'delta', text: `You step across the threshold into the Desecrated Nave.\n\n<choices><button>Explore</button></choices>\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${naveLoc})*\n*Level 1 | 09:05 AM, Day 1*` };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'move',
                                siteId: nave.siteId,
                                areaId: nave.areaId,
                                crossedGateways: [{
                                    fromSiteId: steps.siteId, fromAreaId: steps.areaId,
                                    toSiteId: nave.siteId, toAreaId: nave.areaId,
                                }],
                                unmappedLabel: null,
                                supportingPassage: 'You step across the threshold into the Desecrated Nave.',
                                reason: 'Entered nave.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        await coordinator.waitForIdle();

        // Exactly 1 shadow call, 0 reconcile calls, strict redaction verified.
        const shadowReqs = requests.filter(r => r.purpose === 'narrator:spatial');
        expect(shadowReqs).toHaveLength(1);
        expect(requests.filter(r => r.purpose === 'narrator:spatial-reconcile')).toHaveLength(0);
        expect(shadowReqs[0].messages[1].content).not.toContain('Secret chain of thought');
        expect(shadowReqs[0].messages[1].content).not.toContain('<choices>');
        expect(shadowReqs[0].messages[1].content).not.toContain('Location:');

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.spatialOccupancy).toMatchObject({
            version: 1,
            kind: 'mapped',
            siteId: nave.siteId,
            areaId: nave.areaId,
            source: 'reconciled',
            reconciliation: 'agree-mapped',
        });

        // Reload through fresh repositories.
        closeAll();
        openAll();
        const reloaded = readLatestChatOccupancy(chats.database, chatId);
        expect(reloaded).toMatchObject({
            messageId: run.assistantMessageId,
            kind: 'mapped',
            siteId: nave.siteId,
            areaId: nave.areaId,
        });

        // Rename the room directly in SQLite — identity stays pinned to (siteId, areaId), live breadcrumb reflects rename.
        multihog.database.prepare('UPDATE map_areas SET name = \'Shattered Nave\' WHERE area_id = \'nave\'').run();
        const renamedCrumbs = resolveOccupancyBreadcrumbFromDb(multihog.database, chatId, reloaded);
        expect(renamedCrumbs.at(-1)).toBe('Shattered Nave');

        // Complete/waive post-turn jobs so rewind can run cleanly.
        multihog.database.prepare('UPDATE multihog_generation_jobs SET status = \'waived\' WHERE run_id = ? AND kind <> \'narrator\'').run(queued.runId);
        multihog.database.prepare('UPDATE multihog_generation_runs SET status = \'finalized\' WHERE id = ?').run(queued.runId);

        // Rewind & redo preserves committed occupancy.
        const beforeRewind = chats.getChat(chatId);
        const assistantIdx = beforeRewind.messages.findIndex(m => m.message_id === run.assistantMessageId);
        const rewound = chats.commitChat({
            chatId,
            expectedRevision: beforeRewind.revision,
            loadToken: beforeRewind.loadToken,
            mutationId: 'rewind-1',
            operations: [{ type: 'snapshot.replace', messages: beforeRewind.messages.slice(0, assistantIdx) }],
        });
        expect(readMessageOccupancy(chats.database, { messageId: run.assistantMessageId })).toBeNull();
        const redone = chats.redoLastRewind({
            chatId,
            expectedRevision: rewound.revision,
            loadToken: rewound.loadToken,
            mutationId: 'redo-1',
        });
        expect(redone.affectedMessageIds).toContain(run.assistantMessageId);
        expect(readMessageOccupancy(chats.database, { messageId: run.assistantMessageId })).toMatchObject({
            kind: 'mapped',
            siteId: nave.siteId,
            areaId: nave.areaId,
        });

        // Branch chat remaps siteId in cloned occupancy row.
        const liveForBranch = chats.getChat(chatId);
        const branched = chats.branchChat({
            sourceChatId: chatId,
            throughMessageId: run.assistantMessageId,
            targetChatId: crypto.randomUUID(),
            expectedRevision: liveForBranch.revision,
            loadToken: liveForBranch.loadToken,
            name: 'Slice 5 Branch',
            mutationId: 'branch-1',
        });
        const branchOcc = readLatestChatOccupancy(chats.database, branched.chatId);
        expect(branchOcc).toMatchObject({ kind: 'mapped', areaId: nave.areaId });
        expect(branchOcc.siteId).not.toBe(nave.siteId);
    });

    test('conflict-hold wrong-footer catch repairs footer and commits without replaying tools', async () => {
        const magma = findTargetByArea('magma-throat');
        const bridge = findTargetByArea('lava-bridge');
        const bridgeLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths, Depth 2 — Caves & Hellscape, Bridge of Cinders';
        const magmaLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths, Depth 2 — Caves & Hellscape, Magma Throat';
        seedLocationMessage(bridgeLoc);
        // Seed committed occupancy for the previous message.
        const seedChat = chats.getChat(chatId);
        const prevMsgId = seedChat.messages.at(-1).message_id;
        const prevVarId = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?').get(prevMsgId).variant_id;
        writeMessageOccupancy(chats.database, {
            chatId,
            messageId: prevMsgId,
            variantId: prevVarId,
            occupancy: {
                version: 1, kind: 'mapped', siteId: bridge.siteId, areaId: bridge.areaId,
                breadcrumbSnapshot: bridgeLoc.split(', '), source: 'reconciled', reconciliation: 'agree-mapped',
            },
        });

        let narratorCalls = 0;
        let combatInitCalls = 0;
        let reconcilePayload = '';
        const queued = queueTurn('I edge back onto the causeway.');
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'narrator') {
                        narratorCalls++;
                        if (narratorCalls === 1) {
                            yield { type: 'delta', text: 'You back onto the Bridge of Cinders stone behind you.' };
                            yield { type: 'tool_call', id: 'sc-once', name: 'start_combat', arguments: JSON.stringify({ enemies: ['Lava Maw'], context: 'Skirmish.' }) };
                            yield { type: 'done', finishReason: 'tool_calls' };
                            return;
                        }
                        yield {
                            type: 'delta',
                            // Deliberately wrong footer (Magma Throat) while prose stays on Bridge of Cinders.
                            text: `<think>hidden</think>\nYou brace firmly on the Bridge of Cinders.\n\n<choices><button>Hold</button></choices>\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${magmaLoc})*\n*Level 1 | 09:05 AM, Day 1*`,
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'combat-initializer') {
                        combatInitCalls++;
                        yield {
                            type: 'delta',
                            text: '[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Lava Maw (15) -> Player (10)\nENEMIES:\nLava Maw: 22/22 HP\nAtt/def: Bite (1 attack, +6 / 1d8+3) | Hide (AC: 14)\nSaves: Fort +4, Ref +3, Will +1\nOther: Soldier\nStatus: Healthy\n[/COMBAT]',
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'stay',
                                siteId: bridge.siteId,
                                areaId: bridge.areaId,
                                crossedGateways: [],
                                unmappedLabel: null,
                                supportingPassage: 'You brace firmly on the Bridge of Cinders.',
                                reason: 'Still on bridge.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial-reconcile') {
                        reconcilePayload = request.messages[1].content;
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                kind: 'mapped',
                                siteId: bridge.siteId,
                                areaId: bridge.areaId,
                                crossedGateways: [],
                                unmappedLabel: null,
                                supportingPassage: 'You brace firmly on the Bridge of Cinders.',
                                reason: 'Prose confirms Bridge of Cinders; footer was wrong.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        await coordinator.waitForIdle();

        // Redaction verified on reconciliation judge too.
        expect(reconcilePayload).not.toContain('<think>');
        expect(reconcilePayload).not.toContain('<choices>');
        // Combat initializer tool ran exactly once (not replayed!).
        expect(combatInitCalls).toBe(1);

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.spatialOccupancy).toMatchObject({
            kind: 'mapped',
            siteId: bridge.siteId,
            areaId: bridge.areaId,
            source: 'adjudicated',
            reconciliation: 'recovered',
        });
        expect(run.assistantMessage.payload.mes).toContain(`(Location: ${bridgeLoc})`);
        expect(run.assistantMessage.payload.mes).not.toContain(`(Location: ${magmaLoc})`);
        expect(magma.siteId).toBe(bridge.siteId);
    });

    test('conflict-hold threshold false-stay recovery confirms Narrator room without tool replay', async () => {
        const steps = findTargetByArea('cathedral-steps');
        const nave = findTargetByArea('nave');
        const stepsLoc = 'Khanduras, Tristram, Cathedral Approach';
        const naveLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave';
        seedLocationMessage(stepsLoc);

        const queued = queueTurn('I step inside the threshold.');
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'narrator') {
                        yield {
                            type: 'delta',
                            text: `You cross the doorway and stand on the ash of the Desecrated Nave.\n\n*(Location: ${naveLoc})*`,
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial') {
                        // Simulate conservative stay bias.
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'stay', siteId: steps.siteId, areaId: steps.areaId,
                                crossedGateways: [], supportingPassage: 'You cross the doorway', reason: 'Too cautious.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial-reconcile') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                kind: 'mapped', siteId: nave.siteId, areaId: nave.areaId,
                                crossedGateways: [{ fromSiteId: steps.siteId, fromAreaId: steps.areaId, toSiteId: nave.siteId, toAreaId: nave.areaId }],
                                supportingPassage: 'stand on the ash of the Desecrated Nave.',
                                reason: 'Party is inside the nave.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        await coordinator.waitForIdle();

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.spatialOccupancy).toMatchObject({
            kind: 'mapped', siteId: nave.siteId, areaId: nave.areaId, source: 'adjudicated', reconciliation: 'recovered',
        });
        expect(run.assistantMessage.payload.mes).toContain(`(Location: ${naveLoc})`);
    });

    test('unmapped restraint commits unmapped without forcing a mapped room', async () => {
        const nave = findTargetByArea('nave');
        const naveLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave';
        seedLocationMessage(naveLoc);

        const queued = queueTurn('I crawl through a collapsed narrow tunnel.');
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'narrator') {
                        yield {
                            type: 'delta',
                            text: 'You wriggle deep into a narrow muddy crawlspace beyond the nave wall.\n\n*(Location: Muddy Crawlspace)*',
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'unmapped', siteId: null, areaId: null, crossedGateways: [],
                                unmappedLabel: 'Muddy Crawlspace',
                                supportingPassage: 'a narrow muddy crawlspace beyond the nave wall.',
                                reason: 'Not in graph.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        await coordinator.waitForIdle();

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.spatialOccupancy).toMatchObject({
            kind: 'unmapped', siteId: null, areaId: null, label: 'Muddy Crawlspace', reconciliation: 'agree-unmapped',
        });
        expect(nave.siteId).toBeTruthy();
    });

    test('uncertain adjudication fails closed, retains draft, and releases zero post-turn jobs', async () => {
        const naveLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave';
        const stepsLoc = 'Khanduras, Tristram, Cathedral Approach';
        const steps = findTargetByArea('cathedral-steps');
        seedLocationMessage(stepsLoc);

        const queued = queueTurn('I try the door.');
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'narrator') {
                        yield {
                            type: 'delta',
                            text: `Smoke obscures whether you stepped inside or stayed out.\n\n*(Location: ${naveLoc})*`,
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'stay', siteId: steps.siteId, areaId: steps.areaId,
                                crossedGateways: [], supportingPassage: 'Smoke obscures', reason: 'Unclear.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial-reconcile') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                kind: 'uncertain', siteId: null, areaId: null,
                                crossedGateways: [], unmappedLabel: null,
                                supportingPassage: '', reason: 'Genuinely ambiguous.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    throw new Error(`Dependent job must NOT run: ${request.purpose}`);
                },
            },
        });
        await coordinator.waitForIdle();

        const run = multihog.getGenerationRun(queued.runId);
        const narratorJob = run.jobs.find(j => j.kind === 'narrator');
        expect(narratorJob.status).toBe('failed');
        expect(narratorJob.error?.code).toBe('NARRATOR_LOCATION_INVALID');
        expect(run.assistantMessage).toBeNull();
        expect(run.draft).not.toBeNull();
        expect(run.jobs.filter(j => !['pre-prompt-context', 'prompt-snapshot', 'narrator'].includes(j.kind))).toEqual([]);
    });

    test('unmapped adjudication preserves ancestor breadcrumb context inside a mapped site boundary', async () => {
        const magmaLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths, Depth 2 — Caves & Hellscape, Magma Throat';
        const hellStairLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths';
        const magma = findTargetByArea('magma-throat');
        seedLocationMessage(hellStairLoc);

        const queued = queueTurn('I descend the obsidian stairs.');
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'narrator') {
                        yield {
                            type: 'delta',
                            text: `Your boots reach the first stepping stone above a glowing crack.\n\n*(Location: ${magmaLoc})*`,
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'unmapped', siteId: null, areaId: null,
                                crossedGateways: [],
                                unmappedLabel: 'First stepping stone at the fissure\'s lip',
                                supportingPassage: 'Your boots reach the first stepping stone',
                                reason: 'Threshold feature.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial-reconcile') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                kind: 'unmapped', siteId: null, areaId: null,
                                crossedGateways: [],
                                unmappedLabel: 'First stepping stone at the fissure\'s lip',
                                supportingPassage: 'Your boots reach the first stepping stone',
                                reason: 'Refused to force mapped room.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        await coordinator.waitForIdle();

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.spatialOccupancy).toMatchObject({
            kind: 'unmapped',
            siteId: null,
            areaId: null,
            parentSiteId: magma.siteId,
            label: 'First stepping stone at the fissure\'s lip',
            reconciliation: 'unmapped-restraint',
        });
        expect(run.spatialOccupancy.breadcrumbSnapshot).toEqual([
            'Khanduras',
            'Tristram',
            'Cathedral Approach',
            'Depth 1 — Cathedral & Catacombs',
            'Fissure to the Depths',
            'Depth 2 — Caves & Hellscape',
        ]);
        expect(run.assistantMessage.payload.mes).toContain(
            '(Location: Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths, Depth 2 — Caves & Hellscape, First stepping stone at the fissure\'s lip)',
        );
    });
});
