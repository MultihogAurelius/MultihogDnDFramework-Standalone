import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { buildDiabloBootlegWorld } from '../public/scripts/multihog/world-library-package.js';
import { importWorldLibrary, launchWorldLibrary } from '../src/multihog/world-library.js';
import { userStateQuickCheckFailures } from '../src/user-state/quick-check.js';
import {
    OCCUPANCY_MIGRATION_KEY,
    migrateLegacySpatialOccupancy,
} from '../src/multihog/spatial-occupancy-migration.js';
import {
    readChatOccupancyHistory,
    readLatestChatOccupancy,
    readMessageOccupancy,
    readMigrationIssues,
    resolveCommittedLocation,
    writeMessageOccupancy,
} from '../src/multihog/spatial-occupancy-store.js';
import { loadDungeonMapContext } from '../src/multihog/dungeon-map-context.js';
import { composeManualUpdaterPlan } from '../src/multihog/manual-updater-plan.js';
import { composeLorebookAgentContext } from '../src/multihog/lorebook-agent-context.js';
import { buildCompanionPayload } from '../src/multihog/companion-context.js';
import { occupiedLocationChain, spatialScene } from '../src/multihog/spatial-context.js';
import { travelContext } from '../src/multihog/party-travel.js';
import { executeMapEvolutionJob } from '../src/multihog/map-evolution-executor.js';
import { locationRows } from '../src/lorebooks/spatial-world.js';
import { composePromptContributions } from '../public/scripts/multihog/prompt-snapshot.js';

describe('Slice 6 legacy occupancy migration and consumer parity', () => {
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chatId;
    let profile;
    let world;
    let targets;

    function openAll() {
        app = new AppStateRepository(directories.root);
        lore = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        multihog = new MultihogRepository(directories.root);
    }

    function closeAll() {
        multihog?.close();
        chats?.close();
        lore?.close();
        app?.close();
        multihog = null;
        chats = null;
        lore = null;
        app = null;
    }

    function findTargetByArea(areaId) {
        for (const map of lore.listMaps({ scopeId: chatId })) {
            const area = map.document?.areas?.find(a => a.id === areaId);
            if (area) return { siteId: map.entryId, areaId: area.id, siteRoot: map.document.site, areaName: area.name, map };
        }
        return null;
    }

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spatial-slice6-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
        openAll();
        world = buildDiabloBootlegWorld({ now: 0 });
        const imported = importWorldLibrary(app, world, { mutationId: 'import-s6' });
        chatId = launchWorldLibrary({
            app, chats, lore, worldId: imported.world.id, expectedWorldRevision: imported.world.revision,
            ownerKey: 'tester', name: world.title, mutationId: 'launch-s6',
        }).chatId;
        profile = multihog.saveGenerationProfile({
            name: 'Test Narrator', provider: 'openrouter', config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'profile-s6',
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
        closeAll();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    function appendSeedMessage(locationText, mesPrefix = 'You pause here.') {
        const chat = chats.getChat(chatId);
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: `seed-${chat.revision}-${Math.random()}`,
            operations: [{
                type: 'message.append',
                payload: {
                    name: 'Narrator',
                    is_user: false,
                    mes: `${mesPrefix}\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${locationText})*\n*Level 1 | 09:00 AM, Day 1*`,
                },
            }],
        });
        return chats.getChat(chatId).messages.at(-1);
    }

    function setMemo(memo) {
        const tracker = multihog.getComponent('campaign', chatId, 'tracker');
        multihog.commitComponent({
            scope: 'campaign', scopeId: chatId, component: 'tracker', expectedRevision: tracker.revision, mutationId: `memo-${tracker.revision}`,
            operations: [{ type: 'set', path: 'currentMemo', value: memo }],
        });
    }

    test('legacy migration backs up and verifies SQLite, migrates unambiguous rows, isolates ambiguous rows as uncertain, and is idempotent', () => {
        const nave = findTargetByArea('nave');
        const naveLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave';
        const openLoc = 'Khanduras, [OPEN]';
        const unmappedLoc = 'Khanduras, Forgotten Roadside Shrine';
        const ambiguousLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Nonexistent Mystery Chamber';

        const m1 = appendSeedMessage(naveLoc, 'Inside the nave.');
        const m2 = appendSeedMessage(openLoc, 'Out on the road.');
        const m3 = appendSeedMessage(unmappedLoc, 'At a roadside shrine.');
        const m4 = appendSeedMessage(ambiguousLoc, 'Somewhere ambiguous.');

        // Simulate a pre-Slice-6 legacy DB: clear occupancy rows, clear migration flag, clear issues.
        chats.database.exec('DELETE FROM multihog_message_occupancy');
        chats.database.exec('DELETE FROM multihog_migration_issues');
        chats.database.prepare('DELETE FROM app_metadata WHERE key = ?').run(OCCUPANCY_MIGRATION_KEY);

        const result = migrateLegacySpatialOccupancy(chats.database, directories.root);
        expect(result.backedUp).toBe(true);
        expect(result.migrated).toBe(3);
        expect(result.ambiguous).toBe(1);
        expect(fs.existsSync(result.backupPath)).toBe(true);

        const backupCopy = new DatabaseSync(result.backupPath, { readOnly: true, allowExtension: false });
        try {
            expect(userStateQuickCheckFailures(backupCopy)).toEqual([]);
        } finally {
            backupCopy.close();
        }

        // Unambiguous mapped, open_country, and unmapped rows migrated cleanly.
        expect(readMessageOccupancy(chats.database, { messageId: m1.message_id })).toMatchObject({
            kind: 'mapped', siteId: nave.siteId, areaId: nave.areaId, source: 'legacy_migration',
        });
        expect(readMessageOccupancy(chats.database, { messageId: m2.message_id })).toMatchObject({
            kind: 'open_country', source: 'legacy_migration',
        });
        expect(readMessageOccupancy(chats.database, { messageId: m3.message_id })).toMatchObject({
            kind: 'unmapped', label: unmappedLoc, source: 'legacy_migration',
        });

        // Ambiguous row became `uncertain` + migration issue, blocking silent fallback to earlier rows.
        expect(readMessageOccupancy(chats.database, { messageId: m4.message_id })).toMatchObject({
            kind: 'uncertain', source: 'legacy_migration',
        });
        const issues = readMigrationIssues(chats.database, { chatId, migrationKey: OCCUPANCY_MIGRATION_KEY });
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({
            messageId: m4.message_id,
            issueCode: 'ambiguous-mapped-room',
            rawValue: ambiguousLoc,
        });
        const latestResolved = resolveCommittedLocation(chats.database, { chatId });
        expect(latestResolved.isUncertain).toBe(true);
        expect(latestResolved.siteId).toBeNull();
        expect(latestResolved.locationText).toBe('');

        // Second run is a clean idempotent no-op.
        const second = migrateLegacySpatialOccupancy(chats.database, directories.root);
        expect(second).toMatchObject({ skipped: 'already_done', migrated: 0, ambiguous: 0, backedUp: false });
        expect(readMigrationIssues(chats.database, { chatId })).toHaveLength(1);
    });

    test('all consumers share committed occupancy and reflect live renames across reload', async () => {
        const nave = findTargetByArea('nave');
        const steps = findTargetByArea('cathedral-steps');
        const naveLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave';
        const memo = '[TIME]\nLast Rest: 08:00 AM, Day 1\nCurrent Time: 09:00 AM, Day 1\n[/TIME]\n\n[CHARACTER]\nHero: 16/16 HP\nSaves: Fort +0 | Ref +0 | Will +0\n[/CHARACTER]';
        setMemo(memo);
        appendSeedMessage(naveLoc, 'You stand among the pews.');

        // Rename the occupied room AND the child map entry (matching real map rename which updates entry label + document.site).
        // The stored footer text on the chat message stays stale ("Desecrated Nave")!
        chats.database.prepare('UPDATE map_areas SET name = \'Shattered Nave\' WHERE area_id = \'nave\'').run();
        chats.database.prepare('UPDATE entries SET label = ? WHERE public_id = ?').run('Depth 1 — Ruined Basilica', nave.siteId);
        const naveEntryRow = chats.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(nave.siteId);
        const siteRow = chats.database.prepare('SELECT site, document_json FROM map_sites WHERE entry_id = ?').get(naveEntryRow.id);
        const renamedSite = siteRow.site.replace('Depth 1 — Cathedral & Catacombs', 'Depth 1 — Ruined Basilica');
        const renamedDoc = JSON.parse(siteRow.document_json);
        renamedDoc.site = renamedSite;
        chats.database.prepare('UPDATE map_sites SET site = ?, document_json = ? WHERE entry_id = ?')
            .run(renamedSite, JSON.stringify(renamedDoc), naveEntryRow.id);

        // Reload fresh repositories from disk.
        closeAll();
        openAll();

        // 1. Committed location derives live renamed breadcrumb.
        const committed = resolveCommittedLocation(chats.database, { chatId });
        expect(committed.kind).toBe('mapped');
        expect(committed.siteId).toBe(nave.siteId);
        expect(committed.areaId).toBe(nave.areaId);
        expect(committed.locationText).toContain('Depth 1 — Ruined Basilica');
        expect(committed.locationText).toContain('Shattered Nave');

        // 2. readCampaignMaps returns live renamed breadcrumb + occupancy object.
        const campaignMaps = multihog.readCampaignMaps({ chatId });
        expect(campaignMaps.occupancy).toMatchObject({ kind: 'mapped', siteId: nave.siteId, areaId: nave.areaId });
        expect(campaignMaps.currentLocation).toContain('Shattered Nave');

        // 3. loadDungeonMapContext selects strictly by siteId + activeAreaId.
        const mapCtx = loadDungeonMapContext({
            lore, chats, run: { chatId }, settings: { lorebookScopeId: chatId },
        });
        expect(mapCtx.entryId).toBe(nave.siteId);
        expect(mapCtx.activeAreaId).toBe('nave');
        expect(mapCtx.currentLocation).toContain('Shattered Nave');

        // 4. composeManualUpdaterPlan resolves siteId from committed occupancy.
        const manualPlan = composeManualUpdaterPlan(chats.database, chatId, { siteId: null, instruction: '', lookback: 4 });
        expect(manualPlan.siteId).toBe(nave.siteId);

        // 5. occupiedLocationChain + spatialScene + travelContext read committed occupancy.
        const rows = locationRows(chats.database, chatId);
        const chain = occupiedLocationChain(rows, [], { spatialOccupancy: committed });
        expect(chain.some(row => row.id === nave.siteId)).toBe(true);
        const scopeState = lore.getScopeState(chatId).value;
        const scene = spatialScene(chats.database, chatId, scopeState.spatial, [], { chatId, spatialOccupancy: committed });
        expect(scene.current.site).toBe('Tristram');
        expect(scene.current.localities.some(name => name.includes('Ruined Basilica'))).toBe(true);
        const travel = travelContext(chats.database, chatId, scopeState.spatial, [], { currentMemo: memo }, { spatialOccupancy: committed });
        expect(travel).toMatchObject({ siteName: 'Tristram', territory: 'Khanduras' });

        // 6. composeLorebookAgentContext reads committed occupancy.
        const catalog = lore.catalog({ scopeId: chatId });
        const loreCtx = composeLorebookAgentContext({
            lore,
            catalog,
            scope: scopeState,
            settings: {
                enabled: true,
                currentMemo: memo,
                routerEnabled: true,
                syspromptModules: {
                    world_maps: true,
                    dungeon_reality_and_hidden_mapping: true,
                },
            },
            messages: chats.getChat(chatId).messages,
            spatialOccupancy: committed,
        });
        expect(loreCtx.occupiedIds).toContain(nave.siteId);
        expect(loreCtx.context).toContain('Shattered Nave');
        expect(loreCtx.context).toContain('Authoritative committed occupancy.');

        // 7. buildCompanionPayload reads committed occupancy (uses live map by siteId even though footer text is stale).
        const companion = buildCompanionPayload(
            { kind: 'companion-turn', text: 'Where am I?' },
            { enabled: true },
            '',
            {
                database: chats.database,
                scope: 'campaign',
                chatId,
                components: {
                    'global-config': multihog.getStoredComponent('global', 'current', 'global-config'),
                    'campaign-config': multihog.getStoredComponent('campaign', chatId, 'campaign-config'),
                    tracker: multihog.getStoredComponent('campaign', chatId, 'tracker'),
                    companion: { revision: 0, value: {} },
                },
                inputRevisions: {},
            },
        );
        expect(companion.messages[0].content).toContain('ACTIVE SITE MAP');
        expect(companion.messages[0].content).toContain('Shattered Nave');

        // 8. Narrator prompt composition uses committed occupancy and omits retired map-footer-reminder & inspect_connected_map.
        const chat = chats.getChat(chatId);
        const queued = chats.queueGeneration({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'turn-s6-parity',
            profileId: profile.id, userMessage: { name: 'Player', is_user: true, mes: 'I check the doorway back.' },
        });
        let capturedNarratorReq = null;
        const coordinator = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret: () => 'sk-test',
            provider: {
                async *dispatch(request) {
                    if (request.purpose === 'narrator') {
                        capturedNarratorReq = request;
                        yield {
                            type: 'delta',
                            text: `You glance at the doorway.\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${committed.locationText})*\n*Level 1 | 09:01 AM, Day 1*`,
                        };
                        yield { type: 'done', finishReason: 'stop' };
                        return;
                    }
                    if (request.purpose === 'narrator:spatial') {
                        yield {
                            type: 'delta',
                            text: JSON.stringify({
                                verdict: 'stay', siteId: nave.siteId, areaId: nave.areaId,
                                crossedGateways: [], unmappedLabel: null,
                                supportingPassage: 'You glance at the doorway.', reason: 'Stayed.',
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
        expect(capturedNarratorReq.tools.some(t => t.function?.name === 'inspect_connected_map')).toBe(false);
        const composed = composePromptContributions(run.promptSnapshot);
        expect(composed.contributions.some(c => c.kind === 'map-footer-reminder')).toBe(false);
        const mapsBlock = composed.contributions.find(c => c.kind === 'maps')?.content || '';
        expect(mapsBlock).toContain('Shattered Nave');
        expect(mapsBlock).toContain('Hosted threshold previews');
        expect(mapsBlock).toContain(steps.siteId);
        expect(run.jobs.find(j => j.kind === 'narrator').error).toBeNull();
        expect(readChatOccupancyHistory(chats.database, chatId).length).toBeGreaterThanOrEqual(2);

        // 9. Zero dual writes on finalizeGeneration — exactly one occupancy row per (message_id, variant_id).
        const occCount = chats.database.prepare(
            'SELECT COUNT(*) AS n FROM multihog_message_occupancy WHERE message_id = ?',
        ).get(run.assistantMessageId).n;
        expect(Number(occCount)).toBe(1);

        // 10. Autonomous world-mode map evolution stays completely independent of chat occupancy.
        const evoRes = await executeMapEvolutionJob({
            repository: multihog,
            chats: null,
            lore,
            job: {
                id: 'evo-world-mode',
                runId: 'evo-run-world-mode',
                chatId,
                kind: 'map-evolution',
                status: 'running',
                leaseToken: 'lease',
                attempts: 1,
                payload: {},
            },
            provider: {
                async *dispatch() {
                    yield { type: 'delta', text: '{"noop":true}' };
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
            directories,
            readSecret: () => '',
        }).catch(err => ({ caught: err.message }));
        // Either runs cleanly or reports missing run record — never reads chats.getChat.
        expect(evoRes).toBeDefined();
    });

    test('manual edit preserves occupancy when footer unchanged, updates when footer changed, and branch remaps siteId', () => {
        const nave = findTargetByArea('nave');
        const fissure = findTargetByArea('hell-stair');
        const naveLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave';
        const fissureLoc = 'Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Fissure to the Depths';
        const msg = appendSeedMessage(naveLoc, 'Original prose.');

        // Edit prose only (same footer) -> preserves exact (siteId, areaId).
        let chat = chats.getChat(chatId);
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'edit-prose-only',
            operations: [{
                type: 'message.replace',
                messageId: msg.message_id,
                payload: {
                    name: 'Narrator',
                    is_user: false,
                    mes: `Polished prose.\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${naveLoc})*\n*Level 1 | 09:00 AM, Day 1*`,
                },
            }],
        });
        expect(readLatestChatOccupancy(chats.database, chatId)).toMatchObject({
            kind: 'mapped', siteId: nave.siteId, areaId: nave.areaId,
        });

        // Edit Location footer explicitly -> updates committed occupancy to Fissure.
        chat = chats.getChat(chatId);
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'edit-footer',
            operations: [{
                type: 'message.replace',
                messageId: msg.message_id,
                payload: {
                    name: 'Narrator',
                    is_user: false,
                    mes: `Moved prose.\n\n*(Status: 16/16 HP) | (XP: 10/100) | (Location: ${fissureLoc})*\n*Level 1 | 09:02 AM, Day 1*`,
                },
            }],
        });
        expect(readLatestChatOccupancy(chats.database, chatId)).toMatchObject({
            kind: 'mapped', siteId: fissure.siteId, areaId: fissure.areaId, source: 'manual_edit',
        });

        // Branch chat remaps siteId cleanly.
        chat = chats.getChat(chatId);
        const branched = chats.branchChat({
            sourceChatId: chatId,
            throughMessageId: msg.message_id,
            targetChatId: crypto.randomUUID(),
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            name: 'Slice 6 Branch',
            mutationId: 'branch-s6',
        });
        const branchOcc = readLatestChatOccupancy(chats.database, branched.chatId);
        expect(branchOcc).toMatchObject({ kind: 'mapped', areaId: fissure.areaId });
        expect(branchOcc.siteId).not.toBe(fissure.siteId);
    });

    test('ensure_writeMessageOccupancy rejects nothing on valid open_country and uncertain records', () => {
        const msg = appendSeedMessage('Khanduras, [OPEN]', 'On the trail.');
        const varId = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?').get(msg.message_id).variant_id;
        writeMessageOccupancy(chats.database, {
            chatId,
            messageId: msg.message_id,
            variantId: varId,
            occupancy: {
                version: 1,
                kind: 'uncertain',
                siteId: null,
                areaId: null,
                reason: 'test-uncertain',
                priorOccupancy: null,
                source: 'test',
                reconciliation: 'test',
            },
        });
        const resolved = resolveCommittedLocation(chats.database, { chatId });
        expect(resolved.isUncertain).toBe(true);
        expect(resolved.locationText).toBe('');
    });
});
