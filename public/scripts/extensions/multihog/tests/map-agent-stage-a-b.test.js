import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MULTIHOG_COMPONENTS } from '../../../multihog/schema-registry.js';
import {
    MAP_AGENT_ACTIONS,
    buildLockedTurn1CanonPrompt,
    DEFAULT_MAP_AGENT_CLASSIFIER_SYSTEM_PROMPT,
    STAGE_A_MAX_CHILD_LOCS,
    compactLocationSnippet,
    findDirectChildLocations,
    resolveLocationLoreEntry,
} from '../map-agent-classifier.js';
import { AppStateRepository } from '../../../../../src/app-state/repository.js';
import { ChatStateRepository } from '../../../../../src/chat-state/repository.js';
import { LorebookRepository } from '../../../../../src/lorebooks/repository.js';
import { MultihogRepository } from '../../../../../src/multihog/repository.js';
import { GenerationCoordinator } from '../../../../../src/multihog/generation-coordinator.js';
import {
    MAP_UPDATER_JOB_KIND,
    executeMapUpdaterJob,
} from '../../../../../src/multihog/map-updater-executor.js';
import { executeNarratorJob } from '../../../../../src/multihog/narrator-executor.js';
import { DETERMINISTIC_POST_TURN_KINDS, executePostTurnJob } from '../../../../../src/multihog/post-turn-executor.js';
import {
    buildHydratedChatHistory,
    extractHydratedActiveQuests,
    hydrateMapCreationContext,
    resolveStageALocationLoreTree,
} from '../../../../../src/multihog/map-agent-hydration.js';

const SECRET = 'sk-map-agent-stage-a-b-secret';

function passage(to, detail) {
    return { to, state: 'OPEN', detail };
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
                geometry: ['A cobblestone square ringed by timbered storefronts.'],
                connections: [
                    passage('north-gate', 'Cobble lane leading north.'),
                    passage('dockside', 'Sloped flagstone ramp toward the river.'),
                    passage('temple-ward', 'Quiet cobbled side street.'),
                ],
            },
            {
                id: 'north-gate',
                name: 'North Gate',
                knowledge: 'UNREVEALED',
                geometry: ['Stone arch and timber watchtower.'],
                connections: [passage('market-square', 'Cobble lane leading north.')],
            },
            {
                id: 'dockside',
                name: 'Dockside',
                knowledge: 'UNREVEALED',
                geometry: ['Tarred timber piers overlooking black water.'],
                connections: [passage('market-square', 'Sloped flagstone ramp toward the river.')],
            },
            {
                id: 'temple-ward',
                name: 'Temple Ward',
                knowledge: 'UNREVEALED',
                geometry: ['Weathered gables around a lantern-lit plaza.'],
                connections: [passage('market-square', 'Quiet cobbled side street.')],
            },
        ],
    };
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
                geometry: ['A damp stone landing beside an iron sluice wheel.'],
                connections: [passage('outer-hall', 'Moss-slick limestone steps.')],
            },
            {
                id: 'outer-hall',
                name: 'Outer Hall',
                knowledge: 'UNREVEALED',
                geometry: ['A flooded pillared gallery.'],
                connections: [
                    passage('gate-landing', 'Moss-slick limestone steps.'),
                    passage('side-shrine', 'A low arched passage.'),
                    passage('inner-vault', 'A bronze siphon gate.'),
                ],
            },
            {
                id: 'side-shrine',
                name: 'Side Shrine',
                knowledge: 'UNREVEALED',
                geometry: ['Carved river-god reliefs above stagnant water.'],
                connections: [passage('outer-hall', 'A low arched passage.')],
            },
            {
                id: 'inner-vault',
                name: 'Inner Vault',
                knowledge: 'UNREVEALED',
                geometry: ['Smuggler coffer room behind iron bars.'],
                connections: [passage('outer-hall', 'A bronze siphon gate.')],
            },
        ],
    };
}

function blob(request) {
    return (request.messages || []).map(message => String(message.content || '')).join('\n');
}

it('keeps outdoor exploration at site scale when a landmark promotes its enclosing dungeon', () => {
    expect(DEFAULT_MAP_AGENT_CLASSIFIER_SYSTEM_PROMPT).toContain('smallest coherent site');
    expect(DEFAULT_MAP_AGENT_CLASSIFIER_SYSTEM_PROMPT).toContain('even before the first roll');
    const prompt = buildLockedTurn1CanonPrompt('', {
        site: 'Whispering Woods', kind: 'DUNGEON', entrance: 'Hollowed Trunk',
        currentFooter: 'Ashenvale, Whispering Woods, Hollowed Trunk',
        parentPromotion: { label: 'Whispering Woods', leafSegment: 'Hollowed Trunk' },
    });
    expect(prompt).toContain('LOCKED ROOM 1 CANON');
    expect(prompt).not.toContain('SETTLEMENT SEEDING');
    expect(prompt).not.toContain('district');
});

describe('Map Agent Stage A LOC tree and Stage B lazy context hydration', () => {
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
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'map-agent-stage-ab-'));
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
            name: 'Stage A/B Campaign',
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
            { type: 'set', path: 'currentMemo', value: '[TIME]\nDay 3, 09:30 AM\n[/TIME]' },
        ], 'seed-memo');
    });

    afterEach(() => {
        close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    function commitLore(operations, mutationId, scopeState = undefined) {
        const currentScope = lore.getScopeState(chat.chatId);
        return lore.commitEntries({
            scopeId: chat.chatId,
            mutationId,
            operations,
            expectedScopeRevision: currentScope.revision,
            ...(scopeState ? { scopeState } : {}),
        });
    }

    function drainContextJobs() {
        while (true) {
            const job = multihog.claimNextJob({ kinds: ['pre-prompt-context', 'derived-rebuild-context', 'prompt-snapshot'] });
            if (!job) break;
            if (job.kind === 'pre-prompt-context') multihog.completePrePromptContextJob({ jobId: job.id, leaseToken: job.leaseToken });
            else if (job.kind === 'derived-rebuild-context') multihog.completeRebuildContextJob({ jobId: job.id, leaseToken: job.leaseToken });
            else multihog.completePromptSnapshotJob({ jobId: job.id, leaseToken: job.leaseToken });
        }
    }

    function drainPostTurnBeforeUpdater({ skipAll = false } = {}) {
        const kinds = ['map-and-relationships', 'keyword-activation', 'state-tracker', 'combat-rng'];
        if (skipAll) {
            kinds.push(
                MAP_UPDATER_JOB_KIND,
                'world-progression',
                'world-progression-recheck',
                'map-evolution',
                'lorebook-agent',
                'lorebook-cleanup',
            );
        }
        while (true) {
            const job = multihog.claimNextJob({ kinds });
            if (!job) break;
            if (DETERMINISTIC_POST_TURN_KINDS.includes(job.kind)) {
                const completion = executePostTurnJob({ repository: multihog, chats, lore, job });
                multihog.completeJob({ jobId: job.id, leaseToken: job.leaseToken, ...completion });
            } else {
                multihog.completeJob({
                    jobId: job.id,
                    leaseToken: job.leaseToken,
                    output: { skipped: 'test_harness_drain' },
                });
            }
        }
    }

    function drainPostTurnAfterUpdater() {
        while (true) {
            const postJob = multihog.claimNextJob({
                kinds: ['world-progression', 'world-progression-recheck', 'map-evolution', 'lorebook-agent', 'lorebook-cleanup'],
            });
            if (!postJob) break;
            multihog.completeJob({
                jobId: postJob.id,
                leaseToken: postJob.leaseToken,
                output: { skipped: 'test_harness_drain' },
            });
        }
    }

    async function commitSimulatedTurn(userMes, assistantMes, { skipPostTurn = false } = {}) {
        drainPostTurnAfterUpdater();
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
        drainContextJobs();
        const narratorJob = multihog.claimNextJob({ kinds: ['narrator'] });
        await executeNarratorJob({
            repository: multihog,
            chats,
            lore,
            job: narratorJob,
            directories,
            readSecret,
            provider: {
                async *dispatch(request) {
                    if (request?.purpose === 'narrator:spatial' || request?.purpose === 'narrator:spatial-reconcile') {
                        const graphText = String(request.messages?.[1]?.content || '').split('## COMPACT SPATIAL GRAPH\n')[1]?.split('\n\n')[0] || '{}';
                        const graph = JSON.parse(graphText);
                        const match = /\(Location:\s*([^)]+)\)/i.exec(assistantMes);
                        const locParts = match ? match[1].split(',').map(p => p.trim().toLowerCase()) : [];
                        const leaf = locParts.at(-1) || '';
                        let pickedSite = null;
                        let pickedArea = null;
                        for (const s of graph.sites || []) {
                            const found = (s.areas || []).find(a => a.name.toLowerCase() === leaf);
                            if (found) { pickedSite = s; pickedArea = found; break; }
                        }
                        const payload = request.purpose === 'narrator:spatial'
                            ? (pickedSite && pickedArea
                                ? { verdict: 'move', siteId: pickedSite.siteId, areaId: pickedArea.id, crossedGateways: [], unmappedLabel: null, supportingPassage: 'Entered mapped area.', reason: 'Mock shadow agreement.' }
                                : { verdict: 'unmapped', siteId: null, areaId: null, crossedGateways: [], unmappedLabel: leaf || 'Unmapped', supportingPassage: 'Unmapped scene.', reason: 'No mapped site.' })
                            : (pickedSite && pickedArea
                                ? { kind: 'mapped', siteId: pickedSite.siteId, areaId: pickedArea.id, crossedGateways: [], unmappedLabel: null, supportingPassage: 'Entered mapped area.', reason: 'Mock reconciliation.' }
                                : { kind: 'unmapped', siteId: null, areaId: null, crossedGateways: [], unmappedLabel: leaf || 'Unmapped', supportingPassage: 'Unmapped scene.', reason: 'No mapped site.' });
                        yield { type: 'delta', text: JSON.stringify(payload) };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    yield { type: 'delta', text: assistantMes };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        drainContextJobs();
        drainPostTurnBeforeUpdater({ skipAll: skipPostTurn });
        return queued;
    }

    async function appendPriorTurns(turns) {
        for (const turn of turns) {
            await commitSimulatedTurn(turn.user, turn.assistant, { skipPostTurn: true });
        }
    }

    function queueTurnRun(userMes, assistantMes) {
        return commitSimulatedTurn(userMes, assistantMes, { skipPostTurn: false });
    }

    function jobOutput(runId, jobId) {
        return multihog.getGenerationRun(runId).jobs.find(job => job.id === jobId)?.output;
    }

    it('resolves deepest matching LOC with breadcrumb fallback, excludes skeletons, and caps child LOC summaries at 15', () => {
        // Seed Kingdom -> Riverton -> Market Square, plus a skeleton LOC and 20 children under Capital.
        const ops = [
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Kingdom of Valen',
                content: 'Mist-shrouded northern realm of terraced river valleys.',
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Riverton',
                parentId: '$created:0',
                content: 'Busy river trade town spanning timber piers and slate terraces.',
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Ashen Cistern',
                parentId: '$created:1',
                content: 'Multi-chamber flooded aqueduct vault beneath the canal district.',
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Skeleton Annex',
                parentId: '$created:1',
                role: 'skeleton',
                extensions: { rpgSkeleton: true },
                content: 'Should never appear.',
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Highreach Capital',
                content: 'Sprawling capital citadel with dozens of distinct wards.',
            },
        ];
        const capitalIdx = 4;
        for (let i = 1; i <= 20; i++) {
            ops.push({
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: `Ward ${String(i).padStart(2, '0')}`,
                parentId: `$created:${capitalIdx}`,
                content: `District ${i} with Guildhall, canal sluice, and terraced tenements.\nSecond summary line about trade.`,
            });
        }
        commitLore(ops, 'seed-stage-a-locs');

        const readSpy = vi.spyOn(lore, 'readEntries');

        // 1. Breadcrumb fallback: deepest segment "Unlisted Watchtower" missing -> falls back to Riverton.
        const fallbackTree = resolveStageALocationLoreTree({
            lore,
            scopeId: chat.chatId,
            currentLocation: 'Kingdom of Valen, Riverton, Unlisted Watchtower',
        });
        expect(fallbackTree).not.toBeNull();
        expect(fallbackTree.fellBack).toBe(true);
        expect(fallbackTree.matched.label).toBe('Riverton');
        expect(fallbackTree.children.map(c => c.label)).toEqual(['Ashen Cistern']);
        expect(fallbackTree.formatted).toContain('## CURRENT LOCATION LORE');
        expect(fallbackTree.formatted).toContain('Matched via breadcrumb fallback');
        expect(fallbackTree.formatted).toContain('Multi-chamber flooded aqueduct vault');
        expect(fallbackTree.formatted).not.toContain('Skeleton Annex');
        // Never reads the whole catalog (25+ entries); reads only Riverton, enclosing parent, and 1 visible child.
        expect(readSpy).toHaveBeenCalledWith(expect.arrayContaining([fallbackTree.matched.id]));
        expect(readSpy.mock.calls[0][0].length).toBeLessThanOrEqual(3);

        readSpy.mockClear();

        // 2. Large capital with 20 children caps cleanly at 15 and omits 5.
        const cappedTree = resolveStageALocationLoreTree({
            lore,
            scopeId: chat.chatId,
            currentLocation: 'Highreach Capital',
        });
        expect(cappedTree.matched.label).toBe('Highreach Capital');
        expect(cappedTree.totalChildCount).toBe(20);
        expect(cappedTree.children).toHaveLength(STAGE_A_MAX_CHILD_LOCS);
        expect(cappedTree.omittedChildCount).toBe(5);
        expect(cappedTree.formatted).toContain(`### Direct Child Locations (${STAGE_A_MAX_CHILD_LOCS} of 20)`);
        expect(cappedTree.formatted).toContain('(+5 more child locations omitted)');
        expect(readSpy.mock.calls[0][0].length).toBe(1 + STAGE_A_MAX_CHILD_LOCS);

        readSpy.mockClear();

        // 3. Missing LOC omits section without error and performs 0 readEntries calls.
        const missingTree = resolveStageALocationLoreTree({
            lore,
            scopeId: chat.chatId,
            currentLocation: 'Windswept Steppe, Milepost Twelve',
        });
        expect(missingTree).toBeNull();
        expect(readSpy).not.toHaveBeenCalled();

        // Utility checks on pure helpers.
        expect(compactLocationSnippet('# Heading\nGeneral: Granite bridge spanning the gorge.\nExtra prose.')).toBe('Granite bridge spanning the gorge.');
        expect(resolveLocationLoreEntry([], 'Anywhere')).toBeNull();
        expect(findDirectChildLocations([], null)).toEqual([]);
    });

    it('never invokes Stage B hydration on NO_OP, UPDATE_EXISTING, or duplicate CREATE_MAP', async () => {
        // Turn 1: Unmapped wilderness NO_OP
        commitLore([
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Greytrail Heath',
                content: 'Open windy moorland with sheep paths and zero interior buildings.',
            },
        ], 'seed-wilderness-loc');

        const noopQueued = await queueTurnRun(
            'We hike west across the moor.',
            'Wind bends the heather across the open moor.\n\n(Location: Greytrail Heath)',
        );
        let updaterJob = multihog.claimNextJob({ kinds: [MAP_UPDATER_JOB_KIND] });
        const hydrateSpy = vi.fn(hydrateMapCreationContext);
        const classifyPrompts = [];

        await executeMapUpdaterJob({
            repository: multihog,
            chats,
            lore,
            job: updaterJob,
            directories,
            readSecret,
            hydrateContext: hydrateSpy,
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'map-updater:classify') {
                        classifyPrompts.push(blob(request));
                        yield { type: 'delta', text: JSON.stringify({ action: MAP_AGENT_ACTIONS.NO_OP, reason: 'Open moorland LOC.' }) };
                        yield { type: 'done', finishReason: 'stop' };
                    }
                },
            },
        });
        expect(jobOutput(noopQueued.runId, updaterJob.id)).toMatchObject({ ok: true, noop: true, action: MAP_AGENT_ACTIONS.NO_OP });
        expect(hydrateSpy).not.toHaveBeenCalled();
        expect(classifyPrompts[0]).toContain('## CURRENT LOCATION LORE');
        expect(classifyPrompts[0]).toContain('Open windy moorland with sheep paths and zero interior buildings.');

        // Turn 2: Seed a mapped SETTLEMENT and verify UPDATE_EXISTING + duplicate CREATE_MAP both skip Stage B.
        const settlement = makeSettlementTopology('Riverton');
        commitLore([
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Riverton',
                content: 'River town mapped below.',
                map: { document: settlement, operationIds: ['seed-riverton'] },
            },
        ], 'seed-riverton-map');

        // 2a: UPDATE_EXISTING
        const updateQueued = await queueTurnRun(
            'I walk north to North Gate.',
            'You stroll past the timber watchtower.\n\n(Location: Riverton, North Gate)',
        );
        updaterJob = multihog.claimNextJob({ kinds: [MAP_UPDATER_JOB_KIND] });
        const updaterPrompts = [];
        await executeMapUpdaterJob({
            repository: multihog,
            chats,
            lore,
            job: updaterJob,
            directories,
            readSecret,
            hydrateContext: hydrateSpy,
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'map-updater:classify') {
                        yield { type: 'delta', text: JSON.stringify({ action: MAP_AGENT_ACTIONS.UPDATE_EXISTING, site: 'Riverton', reason: 'Moved districts.' }) };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    updaterPrompts.push(blob(request));
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operation_id: 'riverton-gate-visit',
                            operations: [{ op: 'SET_AREA', area_id: 'north-gate', knowledge: 'VISITED', cause: 'Entered North Gate.' }],
                        }),
                    };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        expect(jobOutput(updateQueued.runId, updaterJob.id)).toMatchObject({ ok: true, action: MAP_AGENT_ACTIONS.UPDATE_EXISTING, changed: true });
        expect(hydrateSpy).not.toHaveBeenCalled();
        expect(updaterPrompts[0]).not.toContain('HYDRATED CAMPAIGN DOSSIER');

        // 2b: Duplicate CREATE_MAP against existing mapped Riverton
        const dupQueued = await queueTurnRun(
            'Look around Market Square.',
            'Lanterns swing above the cobbles.\n\n(Location: Riverton, Market Square)',
        );
        updaterJob = multihog.claimNextJob({ kinds: [MAP_UPDATER_JOB_KIND] });
        await executeMapUpdaterJob({
            repository: multihog,
            chats,
            lore,
            job: updaterJob,
            directories,
            readSecret,
            hydrateContext: hydrateSpy,
            provider: {
                async *dispatch() {
                    yield { type: 'delta', text: JSON.stringify({ action: MAP_AGENT_ACTIONS.CREATE_MAP, site: 'The Riverton', kind: 'SETTLEMENT', attachTo: null, include: [] }) };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        expect(jobOutput(dupQueued.runId, updaterJob.id)).toMatchObject({ ok: true, action: MAP_AGENT_ACTIONS.NO_OP, duplicatePrevented: true });
        expect(hydrateSpy).not.toHaveBeenCalled();
    });

    it('invokes Stage B hydration on CREATE_MAP (lean escalation -> brief -> architect) and passes rich dossier & parent/sibling context', async () => {
        // 1. Seed parent SETTLEMENT + standalone peer INTERIORS + rich lorebook + quests + world report + economy anchor.
        const parentSettlement = makeSettlementTopology('Riverton');
        const created = commitLore([
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Riverton',
                content: 'Bustling river crossroads controlled by Harbor Guild wardens.',
                map: { document: parentSettlement, operationIds: ['seed-parent-riverton'] },
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Ashen Cistern',
                parentId: '$created:0',
                keys: ['Cistern'],
                content: 'Flooded ancient aqueduct under Dockside where smugglers store alchemical silver.',
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Submerged Conduit',
                parentId: '$created:1',
                content: 'Half-sunken sluice tunnel behind the gatehouse.',
            },
            {
                op: 'create',
                book: 'Campaign_World',
                category: 'FAC',
                label: 'Red Lantern Syndicate',
                keys: ['Syndicate', 'smugglers'],
                content: 'Racketeers using Ashen Cistern to bypass harbor tariffs.',
            },
            {
                op: 'create',
                book: 'Campaign_World',
                category: 'NPC',
                label: 'Vespera Voss',
                keys: ['Vespera'],
                content: 'One-eyed quartermaster holding the brass ledger inside Ashen Cistern.',
            },
            {
                op: 'create',
                book: 'Campaign_World',
                category: 'NPC',
                label: 'Unrelated Shepherd',
                keys: ['Shepherd'],
                content: 'Herds goats in distant southern hills.',
            },
            {
                op: 'create',
                book: 'Campaign_World',
                category: 'WORLD',
                label: 'Day 2 World Progression',
                role: 'world_report',
                extensions: { rpgWorldProgression: { periodLabel: 'Day 2' } },
                content: 'Harbor patrols doubled after the Syndicate bribed the night sluice-keeper.',
            },
        ], 'seed-create-dossier');
        const worldReportId = created.created[6].id;
        commitLore([], 'mark-world-active', { activeWorldKeys: [worldReportId] });

        commit(MULTIHOG_COMPONENTS.TRACKER, [
            {
                type: 'set',
                path: 'currentMemo',
                value: '[TIME]\nDay 3, 10:15 AM\n[/TIME]\n\n[QUESTS]\n- Recover the Brass Ledger held by Vespera Voss in Ashen Cistern for the Red Lantern Syndicate.\n[/QUESTS]',
            },
        ], 'seed-quests');
        commit(MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG, [
            {
                type: 'set',
                path: 'economyAnchor',
                value: 'Silver marks are scarce; contraband alchemical vials fetch 40 sp.',
            },
        ], 'seed-economy');

        await appendPriorTurns([
            {
                user: 'Ask the dockhand about the Syndicate.',
                assistant: 'The dockhand whispers that Vespera Voss moved crates through the Ashen Cistern sluice gate.\n\n(Location: Riverton, Dockside)',
            },
            {
                user: 'Buy oil and rope at the wharf.',
                assistant: 'Merchants complain about silver shortages after harbor tariffs rose.\n\n(Location: Riverton, Dockside)',
            },
        ]);

        const createQueued = await queueTurnRun(
            'I pry open the iron grate behind Dockside and drop onto the cistern landing.',
            'You lower yourself onto a slick stone landing where a rusty sluice wheel hums beside an iron grate.\n\n(Location: Riverton, Ashen Cistern, Gate Landing)',
        );
        const updaterJob = multihog.claimNextJob({ kinds: [MAP_UPDATER_JOB_KIND] });
        const hydrateSpy = vi.fn(hydrateMapCreationContext);
        const requests = [];

        await executeMapUpdaterJob({
            repository: multihog,
            chats,
            lore,
            job: updaterJob,
            directories,
            readSecret,
            hydrateContext: hydrateSpy,
            provider: {
                async *dispatch(request) {
                    requests.push(request);
                    const promptText = blob(request);
                    if (request.purpose === 'map-updater:classify') {
                        // Lean Stage A escalation without prompt/brief_description -> triggers Stage B brief synthesis.
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                action: MAP_AGENT_ACTIONS.CREATE_MAP,
                                site: 'Ashen Cistern',
                                kind: 'DUNGEON',
                                attachTo: { site: 'Riverton', cell: 'Dockside' },
                                include: [],
                                reason: 'Multi-room flooded dungeon entered beneath Dockside.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'map-architect:brief') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                entrance: 'Gate Landing',
                                kind: 'DUNGEON',
                                scale: 'SMALL',
                                threat: 'HIGH',
                                prompt: 'Syndicate smuggler cistern beneath Dockside with Vespera Voss and brass ledger.',
                                brief_description: 'Flooded smuggler cistern running beneath Riverton Dockside.',
                                keywords: ['Cistern'],
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (promptText.includes('CREATE ONE PRIVATE TOPOLOGY')) {
                        yield { type: 'delta', text: JSON.stringify(makeDungeonTopology('Ashen Cistern', 'Gate Landing')) };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (promptText.includes('POPULATE ONE LOCKED PRIVATE MAP')) {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                assets: [
                                    {
                                        id: 'rusty-sluice-wheel',
                                        kind: 'OBJECT',
                                        name: 'Rusty Sluice Wheel',
                                        location: 'gate-landing',
                                        state: 'ACTIVE',
                                        knowledge: 'KNOWN',
                                        detail: 'Locked beside the entry grate.',
                                        origin: 'INITIAL_MAP',
                                    },
                                    {
                                        id: 'vespera-voss',
                                        kind: 'CREATURE',
                                        name: 'Vespera Voss',
                                        location: 'inner-vault',
                                        state: 'ACTIVE',
                                        knowledge: 'UNREVEALED',
                                        detail: 'Quartermaster clutching the brass ledger.',
                                        origin: 'INITIAL_MAP',
                                    },
                                ].filter(asset => promptText.includes('"' + asset.location + '"', promptText.lastIndexOf('Populate only these locations:'))),
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                },
            },
        });

        const createOut = jobOutput(createQueued.runId, updaterJob.id);
        expect(createOut?.error).toBeUndefined();
        expect(createOut).toMatchObject({
            ok: true,
            action: MAP_AGENT_ACTIONS.CREATE_MAP,
            changed: true,
        });
        expect(hydrateSpy).toHaveBeenCalledTimes(1);

        const classifyReq = requests.find(r => r.purpose === 'map-updater:classify');
        const briefReq = requests.find(r => r.purpose === 'map-architect:brief');
        const topoReq = requests.find(r => r.purpose === 'map-architect:topology');
        const placeReq = requests.find(r => r.purpose === 'map-architect:placement');

        expect(blob(classifyReq)).toContain('## CURRENT LOCATION LORE');
        expect(blob(classifyReq)).toContain('Submerged Conduit');
        expect(blob(classifyReq)).not.toContain('CAMPAIGN ECONOMY ANCHOR');

        for (const stageBReq of [briefReq, topoReq, placeReq]) {
            const text = blob(stageBReq);
            expect(text).toContain('HYDRATED CAMPAIGN DOSSIER (STAGE B)');
            expect(text).toContain('Vespera Voss');
            expect(text).toContain('Red Lantern Syndicate');
            expect(text).not.toContain('Unrelated Shepherd');
            expect(text).toContain('Recover the Brass Ledger');
            expect(text).toContain('Parent Site: Riverton');
            expect(text).toContain('Target Parent Area: Dockside (dockside)');
            expect(text).toContain('Harbor patrols doubled');
            expect(text).toContain('Silver marks are scarce');
            // Multi-turn earlier history preserved!
            expect(text).toContain('Ask the dockhand about the Syndicate');
        }
        expect(blob(briefReq)).toContain('Use the starting room or outdoor area as entrance');
        expect(blob(topoReq)).toContain('LOCKED ROOM 1 CANON');
        expect(blob(topoReq)).toContain('LOCKED TURN 1 CANON');
        expect(blob(placeReq)).toContain('LOCKED TURN 1 CANON');

        const savedSite = lore.listMaps({ scopeId: chat.chatId }).find(m => m.document?.site === 'Ashen Cistern'
            || String(m.siteRoot || '').includes('Ashen Cistern'));
        expect(savedSite).toBeTruthy();
        const doc = savedSite.document;
        expect(doc.hostSite).toBe('Riverton');
        expect(doc.assets.some(a => a.name === 'Vespera Voss')).toBe(true);
    });

    it('includes existing child map details during host SETTLEMENT absorption (include[])', async () => {
        const childDungeon = makeDungeonTopology('Ashen Cistern', 'Gate Landing');
        commitLore([
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Ashen Cistern',
                content: 'Standalone flooded dungeon.',
                map: { document: childDungeon, operationIds: ['seed-child-cistern'] },
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Riverton',
                content: 'Port town standing directly above the Ashen Cistern.',
            },
        ], 'seed-include-test');

        const loadedSites = {
            sites: {
                'Ashen Cistern': {
                    siteRoot: 'Ashen Cistern',
                    document: childDungeon,
                },
            },
        };
        const dossier = hydrateMapCreationContext({
            lore,
            settings: { currentMemo: '' },
            messages: [
                { is_user: true, mes: 'Climb up the manhole into town.' },
                { is_user: false, mes: 'You emerge into Riverton Market Square.\n\n(Location: Riverton, Market Square)' },
            ],
            scopeId: chat.chatId,
            action: MAP_AGENT_ACTIONS.CREATE_MAP,
            targetSite: 'Riverton',
            include: ['Ashen Cistern'],
            loadedSites,
            currentLocation: 'Riverton, Market Square',
        });

        expect(dossier.parentSiblingMaps).toContain('Absorbed Child Maps (include[])');
        expect(dossier.parentSiblingMaps).toContain('Ashen Cistern (DUNGEON, Threat: HIGH)');
        expect(dossier.parentSiblingMaps).toContain('Gate Landing (VISITED)');
    });

    it('invokes Stage B hydration on FILL_BUILDING with parent settlement, quests, lore, world report, and economy anchor', async () => {
        const settlement = makeSettlementTopology('Riverton');
        settlement.assets = [
            {
                id: 'rusty-anchor-inn',
                kind: 'BUILDING',
                name: 'Rusty Anchor Inn',
                location: 'market-square',
                state: 'ACTIVE',
                knowledge: 'KNOWN',
                notEntered: true,
                detail: 'Creaking riverside tavern smelling of brine and pipeweed.',
                owner: 'Captain Maeve',
            },
        ];

        const created = commitLore([
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Riverton',
                content: 'River town with a tense waterfront.',
                map: { document: settlement, operationIds: ['seed-riverton-inn'] },
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Rusty Anchor Inn',
                parentId: '$created:0',
                content: 'Two-story taproom known as neutral ground for river pilots.',
            },
            {
                op: 'create',
                book: 'Campaign_World',
                category: 'NPC',
                label: 'Captain Maeve',
                keys: ['Maeve', 'Rusty Anchor'],
                content: 'Retired river pilot tending the Rusty Anchor Inn taproom.',
            },
            {
                op: 'create',
                book: 'Campaign_World',
                category: 'WORLD',
                label: 'Day 3 Waterfront Bulletin',
                role: 'world_report',
                extensions: { rpgWorldProgression: { periodLabel: 'Day 3' } },
                content: 'Curfew lanterns now patrol Market Square after sundown.',
            },
        ], 'seed-fill-building');
        commitLore([], 'activate-fill-world', { activeWorldKeys: [created.created[3].id] });

        commit(MULTIHOG_COMPONENTS.TRACKER, [
            {
                type: 'set',
                path: 'currentMemo',
                value: '[TIME]\nDay 3, 07:00 PM\n[/TIME]\n\n[QUESTS]\n- Meet Captain Maeve at Rusty Anchor Inn regarding the missing barge.\n[/QUESTS]',
            },
        ], 'seed-fill-quests');
        commit(MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG, [
            {
                type: 'set',
                path: 'economyAnchor',
                value: 'Spiced ale costs 2 cp; river charts start at 15 sp.',
            },
        ], 'seed-fill-economy');
        const globalConfig = multihog.getComponent('global', 'current', MULTIHOG_COMPONENTS.GLOBAL_CONFIG);
        multihog.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: globalConfig.revision,
            mutationId: 'seed-fill-hidden-history',
            operations: [{ type: 'set', path: 'routerIncludeHidden', value: false }],
        });

        await appendPriorTurns([
            {
                user: 'Ask who owns the tavern on Market Square.',
                assistant: 'A sweeper points toward Rusty Anchor Inn and mentions Captain Maeve.\n\n(Location: Riverton, Market Square)',
            },
        ]);

        const fillQueued = await queueTurnRun(
            'Push through the tavern doors.',
            'Lantern light warms the salt-stained beams of the Rusty Anchor Inn as Captain Maeve eyes you from behind the bar.\n\n(Location: Riverton, Market Square, Rusty Anchor Inn)',
        );
        const updaterJob = multihog.claimNextJob({ kinds: [MAP_UPDATER_JOB_KIND] });
        const hydrateSpy = vi.fn(args => hydrateMapCreationContext({
            ...args,
            messages: [...args.messages,
                { is_user: false, is_hidden: true, mes: 'Hidden swipe: the inn is empty.' },
                { is_user: false, mes: 'A visible offer follows.\n<choices><button>Search the bar</button></choices>' },
            ],
        }));
        let fillPrompt = '';

        await executeMapUpdaterJob({
            repository: multihog,
            chats,
            lore,
            job: updaterJob,
            directories,
            readSecret,
            hydrateContext: hydrateSpy,
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'map-updater:classify') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                action: MAP_AGENT_ACTIONS.FILL_BUILDING,
                                site: 'Riverton',
                                building: 'Rusty Anchor Inn',
                                reason: 'Party stepped into Rusty Anchor Inn for the first time.',
                            }),
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    fillPrompt = blob(request);
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operation_id: 'fill-rusty-anchor',
                            operations: [
                                {
                                    op: 'ADD_ASSET',
                                    evidence: 'CONFIRMED',
                                    name: 'Captain Maeve',
                                    kind: 'CREATURE',
                                    location: 'rusty-anchor-inn',
                                    state: 'ACTIVE',
                                    knowledge: 'KNOWN',
                                    detail: 'Behind the tavern bar.',
                                    cause: 'Met inside the Rusty Anchor Inn.',
                                },
                                {
                                    op: 'SET_ASSET',
                                    evidence: 'CONFIRMED',
                                    asset_id: 'rusty-anchor-inn',
                                    notEntered: false,
                                    cause: 'Resolved Rusty Anchor Inn interior.',
                                },
                            ],
                        }),
                    };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });

        expect(jobOutput(fillQueued.runId, updaterJob.id)).toMatchObject({ ok: true, action: MAP_AGENT_ACTIONS.FILL_BUILDING, changed: true });
        expect(hydrateSpy).toHaveBeenCalledTimes(1);
        expect(fillPrompt).toContain('## HYDRATED CAMPAIGN CONTEXT');
        expect(fillPrompt).toContain('Parent Site: Riverton (SETTLEMENT');
        expect(fillPrompt).toContain('rusty-anchor-inn');
        expect(fillPrompt).toContain('Two-story taproom');
        expect(fillPrompt).toContain('Captain Maeve');
        expect(fillPrompt).toContain('Meet Captain Maeve at Rusty Anchor Inn');
        expect(fillPrompt).toContain('Curfew lanterns now patrol Market Square');
        expect(fillPrompt).toContain('Spiced ale costs 2 cp');
        expect(fillPrompt).toContain('Ask who owns the tavern on Market Square.');
        expect(fillPrompt).not.toContain('Hidden swipe: the inn is empty.');
        expect(fillPrompt).toContain('OFFERED OPTION TEXT — not evidence of selection, observation, or completion; a later explicit Narrator outcome controls:');
        expect(fillPrompt).toContain('- Search the bar\nEND OFFERED OPTION TEXT');
    });

    it('filters hidden and summary messages and marks options only when hydrated evidence boundaries are requested', () => {
        const messages = [
            { is_user: true, mes: 'Enter the inn.' },
            { is_user: false, is_hidden: true, mes: 'Hidden swipe fact.' },
            { is_user: false, extra: { summary: true }, mes: 'Summary fact.' },
            { is_user: false, mes: 'Visible fact.\n<choices><button>Offered action</button></choices>' },
            { is_user: false, mes: '<choices><button>Solo offer</button></choices>' },
        ];
        const filtered = buildHydratedChatHistory(messages, { includeHidden: false, preserveUnchosenOptions: true });
        expect(filtered.text).not.toContain('Hidden swipe fact.');
        expect(filtered.text).not.toContain('Summary fact.');
        expect(filtered.text).toContain('Visible fact.');
        expect(filtered.text).toContain('OFFERED OPTION TEXT — not evidence of selection, observation, or completion; a later explicit Narrator outcome controls:');
        expect(filtered.text).toContain('- Offered action\nEND OFFERED OPTION TEXT');
        expect(filtered.text).toContain('NARRATOR:\nOFFERED OPTION TEXT — not evidence of selection, observation, or completion; a later explicit Narrator outcome controls:');
        expect(filtered.text).toContain('- Solo offer\nEND OFFERED OPTION TEXT');

        const legacy = buildHydratedChatHistory(messages, {});
        expect(legacy.text).toContain('Hidden swipe fact.');
        expect(legacy.text).toContain('Summary fact.');
        expect(legacy.text).not.toContain('OFFERED OPTION TEXT');
    });

    it('drops tool shells from opted-in hydrated history while preserving legacy callers', () => {
        const messages = [
            { is_user: false, mes: '<code>{"name":"private_lookup","result":"The dragon is dead.<button>Open lair</button>"}</code>' },
            { is_user: false, mes: '{"name":"private_raw","result":"Secret <button>Open vault</button>"}' },
            { is_user: false, mes: 'Visible narrative.' },
        ];
        const filtered = buildHydratedChatHistory(messages, {
            includeHidden: false,
            preserveUnchosenOptions: true,
        });
        expect(filtered.text).toBe('NARRATOR: Visible narrative.');
        expect(filtered.text).not.toContain('private_lookup');
        expect(filtered.text).not.toContain('private_raw');
        expect(filtered.text).not.toContain('Open lair');
        expect(filtered.text).not.toContain('Open vault');

        const legacy = buildHydratedChatHistory(messages, {});
        expect(legacy.text).toContain('private_lookup');
        expect(legacy.text).toContain('private_raw');
    });

    it('keeps hydrated marker pairs atomic and computes truncation from eligible messages', () => {
        const capped = buildHydratedChatHistory([
            { is_user: true, mes: 'Enter.' },
            { is_user: false, mes: '<choices><button>Keep</button></choices>' },
            { is_user: false, mes: 'x'.repeat(300) + '\n<choices><button>Offer</button></choices>' },
        ], { maxTurns: 2, maxChars: 400, includeHidden: false, preserveUnchosenOptions: true });
        const lines = capped.text.split('\n');
        const count = value => lines.filter(line => line === value).length;
        expect(count('OFFERED OPTION TEXT — not evidence of selection, observation, or completion; a later explicit Narrator outcome controls:')).toBe(1);
        expect(count('END OFFERED OPTION TEXT')).toBe(1);
        expect(count('UNCHOSEN OPTIONS — offered only; not selected, observed, or completed:')).toBe(0);
        expect(count('END UNCHOSEN OPTIONS')).toBe(0);
        expect(capped.text).toContain('- Keep\nEND OFFERED OPTION TEXT');
        expect(capped.text).not.toContain('- Offer\n');
        expect(capped.text).not.toContain('x'.repeat(300));
        expect(capped.text.length).toBeLessThanOrEqual(400);
        expect(capped.truncated).toBe(true);

        const eligible = buildHydratedChatHistory([
            { is_user: true, mes: 'Visible player turn.' },
            { is_user: false, mes: 'Visible Narrator turn.' },
            { is_user: true, is_hidden: true, mes: 'Hidden newest player turn.' },
            { is_user: false, extra: { summary: true }, mes: 'Newest summary.' },
        ], { maxTurns: 1, includeHidden: false, preserveUnchosenOptions: true });
        expect(eligible.text).toContain('Visible player turn.');
        expect(eligible.text).toContain('Visible Narrator turn.');
        expect(eligible.text).not.toContain('Hidden newest player turn.');
        expect(eligible.text).not.toContain('Newest summary.');
        expect(eligible.truncated).toBe(false);
    });

    it('handles empty lore/quests/world anchors, short Turn-1 history, history-window capping, and pendingLevelUp skip cleanly', async () => {
        // 1. History capping across 25 turns keeps newest intact and marks truncated=true.
        const longMessages = [];
        for (let i = 1; i <= 25; i++) {
            longMessages.push({ is_user: true, mes: `Player turn ${i} ` + 'x'.repeat(180) });
            longMessages.push({ is_user: false, mes: `Narrator turn ${i} ` + 'y'.repeat(180) });
        }
        const cappedHistory = buildHydratedChatHistory(longMessages, { maxTurns: 8, maxChars: 1600 });
        expect(cappedHistory.truncated).toBe(true);
        expect(cappedHistory.text).toContain('Narrator turn 25');
        expect(cappedHistory.text).not.toContain('Player turn 1 ');
        expect(cappedHistory.text.length).toBeLessThanOrEqual(1650);

        // 2. Empty quests / Turn-1 empty lorebook / unset World Progression & Economy Anchor.
        expect(extractHydratedActiveQuests({ currentMemo: '[QUESTS]\nNone.\n[/QUESTS]' })).toBe('');
        const emptyDossier = hydrateMapCreationContext({
            lore,
            settings: { currentMemo: '[TIME]\nDay 1, 08:00 AM\n[/TIME]' },
            messages: [
                { is_user: true, mes: 'Enter the old cellar.' },
                { is_user: false, mes: 'Cobwebs drape the stone steps.\n\n(Location: Old Cellar, Entry Steps)' },
            ],
            scopeId: chat.chatId,
            action: MAP_AGENT_ACTIONS.CREATE_MAP,
            targetSite: 'Old Cellar',
            currentLocation: 'Old Cellar, Entry Steps',
        });
        expect(emptyDossier.loreEntries).toEqual([]);
        expect(emptyDossier.activeQuests).toBe('');
        expect(emptyDossier.parentSiblingMaps).toBe('');
        expect(emptyDossier.worldAnchors.worldReports).toEqual([]);
        expect(emptyDossier.worldAnchors.economyAnchor).toBe('');
        expect(emptyDossier.formattedDossier).toContain('Enter the old cellar.');

        // 3. Intercepted pendingLevelUp turns skip both Stage A and Stage B completely.
        commit(MULTIHOG_COMPONENTS.TRACKER, [
            { type: 'set', path: 'pendingLevelUp', value: { previousLevel: 1, targetLevel: 2, choicePrompt: 'Choose ASI or Feat.' } },
        ], 'set-pending-levelup');
        const spyDispatch = vi.fn();
        turnSeq += 1;
        const lvlIdentity = chats.getLoadIdentity(chat.chatId);
        const lvlQueued = chats.queueGeneration({
            chatId: chat.chatId,
            expectedRevision: lvlIdentity.revision,
            loadToken: lvlIdentity.loadToken,
            mutationId: `queue-turn-${turnSeq}`,
            userMessage: { name: 'Player', is_user: true, mes: 'Gain level 2.' },
            profileId: profile.id,
        });
        await new GenerationCoordinator(multihog, {
            chats,
            lore,
            directories,
            readSecret,
            provider: {
                async *dispatch(request) {
                    spyDispatch(request.purpose);
                    yield { type: 'delta', text: request.purpose === 'narrator' ? 'You level up!' : '{}' };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        }).waitForIdle();
        expect(spyDispatch).not.toHaveBeenCalledWith('map-updater:classify');
        expect(spyDispatch).not.toHaveBeenCalledWith('map-architect:brief');
        expect(multihog.getGenerationRun(lvlQueued.runId).jobs.find(j => j.kind === MAP_UPDATER_JOB_KIND)).toMatchObject({
            status: 'succeeded',
            output: expect.objectContaining({ changed: false, skipped: 'level_up_intercepted' }),
        });
    });

    it('allows manual Map Updater firing when no existing map matches the footer and runs Stage A + Stage B', async () => {
        commitLore([
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Ashen Cistern',
                content: 'Flooded underground cistern with sluice chambers.',
            },
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Outer Hall',
                parentId: '$created:0',
                content: 'Pillared cistern hall behind the landing.',
            },
        ], 'seed-manual-unmapped-loc');

        await appendPriorTurns([
            {
                user: 'Climb down to the cistern grate.',
                assistant: 'Water echoes below.\n\n(Location: Ashen Cistern, Gate Landing)',
            },
        ]);

        const identity = chats.getLoadIdentity(chat.chatId);
        const queued = chats.queueUpdaterTask({
            chatId: chat.chatId,
            expectedRevision: identity.revision,
            loadToken: identity.loadToken,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'manual-unmapped-stage-ab',
            options: { siteId: null, instruction: 'Create the cistern map from the narrative.' },
        });

        expect(multihog.getGenerationRun(queued.runId).promptSnapshot.manualUpdater.siteId).toBeNull();
        const requests = [];
        await new GenerationCoordinator(multihog, {
            chats,
            lore,
            directories,
            readSecret,
            provider: {
                async *dispatch(request) {
                    requests.push(request);
                    const promptText = blob(request);
                    if (request.purpose === 'map-updater:classify') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                action: MAP_AGENT_ACTIONS.CREATE_MAP,
                                site: 'Ashen Cistern',
                                kind: 'DUNGEON',
                                attachTo: null,
                                include: [],
                                reason: 'Manual command on unmapped multi-room LOC.',
                            }),
                        };
                    } else if (request.purpose === 'map-architect:brief') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                entrance: 'Gate Landing',
                                kind: 'DUNGEON',
                                scale: 'SMALL',
                                threat: 'HIGH',
                                prompt: 'Underground cistern with Gate Landing and Outer Hall.',
                                brief_description: 'Flooded underground cistern.',
                            }),
                        };
                    } else if (promptText.includes('CREATE ONE PRIVATE TOPOLOGY')) {
                        yield { type: 'delta', text: JSON.stringify(makeDungeonTopology('Ashen Cistern', 'Gate Landing')) };
                    } else if (promptText.includes('POPULATE ONE LOCKED PRIVATE MAP')) {
                        yield { type: 'delta', text: JSON.stringify({ assets: [] }) };
                    }
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        }).waitForIdle();

        const run = multihog.getGenerationRun(queued.runId);
        expect(run.status).toBe('finalized');
        expect(run.jobs.find(j => j.kind === MAP_UPDATER_JOB_KIND).output).toMatchObject({
            ok: true,
            changed: true,
            action: MAP_AGENT_ACTIONS.CREATE_MAP,
            siteRoot: 'Ashen Cistern',
        });
        expect(blob(requests.find(r => r.purpose === 'map-updater:classify'))).toContain('## CURRENT LOCATION LORE');
        expect(blob(requests.find(r => r.purpose === 'map-updater:classify'))).toContain('Create the cistern map from the narrative.');
        expect(lore.listMaps({ scopeId: chat.chatId })).toHaveLength(1);
    });

    it('routes an untargeted direct command naming an existing map to that map instead of Stage A', async () => {
        const karrowDoc = {
            version: 3,
            site: 'Karrow Ford',
            kind: 'SETTLEMENT',
            threat: 'LOW',
            areas: [{ id: 'north-gate', name: 'North Gate', role: 'entrance', knowledge: 'VISITED', geometry: ['Gatehouse road.'], connections: [] }],
            assets: [{
                id: 'corvane-aslh',
                name: 'Corvane Aslh',
                kind: 'CREATURE',
                location: 'north-gate',
                state: 'ACTIVE',
                knowledge: 'KNOWN',
                detail: 'Very long bloated NPC note that should be trimmed down to a brief summary.',
                origin: 'NARRATOR_ESTABLISHED',
            }],
        };
        const created = commitLore([
            {
                op: 'create',
                book: 'Campaign_Locations',
                category: 'LOC',
                label: 'Karrow Ford',
                keywords: ['Karrow Ford'],
                content: 'A small river town.',
            },
        ], 'seed-karrow-ford');
        const karrowEntryId = created.created[0].id;
        commitLore([
            { op: 'setMap', id: karrowEntryId, document: karrowDoc },
        ], 'seed-karrow-ford-map');

        await appendPriorTurns([
            {
                user: 'Follow the tracks east onto the moor.',
                assistant: 'Fog rolls over the peat.\n\n(Location: Ninefold Moor, Tithe-Road Causeway, Abandoned Sledge)',
            },
        ]);

        const identity = chats.getLoadIdentity(chat.chatId);
        const queued = chats.queueUpdaterTask({
            chatId: chat.chatId,
            expectedRevision: identity.revision,
            loadToken: identity.loadToken,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'manual-direct-named-other-map',
            options: { siteId: null, instruction: 'Debloat the NPC entries in Karrow Ford.' },
        });

        expect(multihog.getGenerationRun(queued.runId).promptSnapshot.manualUpdater.siteId).toBe(karrowEntryId);
        const requests = [];
        await new GenerationCoordinator(multihog, {
            chats,
            lore,
            directories,
            readSecret,
            provider: {
                async *dispatch(request) {
                    requests.push(request);
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operation_id: 'debloat-karrow-npc',
                            operations: [{
                                op: 'SET_ASSET',
                                asset_id: 'corvane-aslh',
                                detail: 'Court clerk at the north gate.',
                                cause: 'User requested trimming bloated NPC notes.',
                            }],
                        }),
                    };
                },
            },
        }).waitForIdle();

        expect(requests.some(r => r.purpose === 'map-updater:classify')).toBe(false);
        expect(requests.some(r => r.purpose.startsWith('map-architect'))).toBe(false);
        expect(requests.some(r => r.purpose === 'map-updater')).toBe(true);
        const directPromptText = blob(requests.find(r => r.purpose === 'map-updater'));
        expect(directPromptText).toContain('DIRECT MAP COMMAND');
        expect(directPromptText).toContain('Exact site root: Karrow Ford');
        const updatedAsset = lore.getMap(karrowEntryId).document.assets.find(a => a.id === 'corvane-aslh');
        expect(updatedAsset.detail).toBe('Court clerk at the north gate.');
    });

    it('uses the Map Architect profile for brief/topology/placement and the Map Updater profile for Stage A classification on normal turns', async () => {
        const updaterProfile = multihog.saveGenerationProfile({
            name: 'Map Updater Qwen',
            provider: 'openrouter',
            config: { model: 'qwen/qwen4-35b-a3b' },
            secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: 0,
            mutationId: 'create-updater-profile',
        });
        const architectProfile = multihog.saveGenerationProfile({
            name: 'Map Architect Luna',
            provider: 'openai',
            config: { model: 'gpt-6-luna' },
            secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: 0,
            mutationId: 'create-architect-profile',
        });

        const identity = chats.getLoadIdentity(chat.chatId);
        chats.queueGeneration({
            chatId: chat.chatId,
            expectedRevision: identity.revision,
            loadToken: identity.loadToken,
            mutationId: 'queue-distinct-profiles',
            userMessage: { name: 'Player', is_user: true, mes: 'Enter the old cistern.' },
            profileId: profile.id,
            agentProfileIds: {
                'map-updater': updaterProfile.id,
                'map-architect': architectProfile.id,
            },
        });

        const seen = [];
        await new GenerationCoordinator(multihog, {
            chats,
            lore,
            directories,
            readSecret,
            provider: {
                async *dispatch(request) {
                    seen.push({
                        purpose: request.purpose,
                        provider: request.profile?.provider,
                        model: request.profile?.config?.model,
                    });
                    const promptText = blob(request);
                    if (request.purpose === 'narrator') {
                        yield { type: 'delta', text: 'You step onto the cistern landing.\n\n(Location: Ashen Cistern, Gate Landing)' };
                    } else if (request.purpose === 'map-updater:classify') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                action: MAP_AGENT_ACTIONS.CREATE_MAP,
                                site: 'Ashen Cistern',
                                kind: 'DUNGEON',
                                attachTo: null,
                                include: [],
                                reason: 'Entered unmapped multi-room dungeon.',
                            }),
                        };
                    } else if (request.purpose === 'map-architect:brief') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                entrance: 'Gate Landing',
                                kind: 'DUNGEON',
                                scale: 'SMALL',
                                threat: 'HIGH',
                                prompt: 'Flooded underground cistern.',
                                brief_description: 'A flooded underground cistern.',
                            }),
                        };
                    } else if (promptText.includes('CREATE ONE PRIVATE TOPOLOGY')) {
                        yield { type: 'delta', text: JSON.stringify(makeDungeonTopology('Ashen Cistern', 'Gate Landing')) };
                    } else if (promptText.includes('POPULATE ONE LOCKED PRIVATE MAP')) {
                        yield { type: 'delta', text: JSON.stringify({ assets: [] }) };
                    } else {
                        yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    }
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        }).waitForIdle();

        expect(seen.find(item => item.purpose === 'map-updater:classify')).toMatchObject({
            provider: 'openrouter',
            model: 'qwen/qwen4-35b-a3b',
        });
        for (const archPurpose of ['map-architect:brief', 'map-architect:topology', 'map-architect:placement']) {
            expect(seen.find(item => item.purpose === archPurpose)).toMatchObject({
                provider: 'openai',
                model: 'gpt-6-luna',
            });
        }
    });
});
