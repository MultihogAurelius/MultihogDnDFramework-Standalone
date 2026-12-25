import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { executeUtilityGeneration } from '../src/multihog/utility-generation-executor.js';
import { composeNarratorMessages } from '../public/scripts/multihog/prompt-snapshot.js';
import { DEFAULT_ADVENTURE_ENTITY_SYSTEM_PROMPT } from '../public/scripts/extensions/multihog/adventure-wizard-prompts.js';

function textProvider(responseText, onDispatch = () => {}) {
    return {
        async *dispatch(input) {
            onDispatch(input);
            yield { type: 'delta', text: typeof responseText === 'function' ? responseText(input) : responseText };
            yield { type: 'done', finishReason: 'stop' };
        },
    };
}

describe('Create Adventure server-side generation and atomic SQLite commits', () => {
    let directories, app, chats, lore, state, chat, profile;

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adventure-gen-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
        app = new AppStateRepository(directories.root);
        lore = new LorebookRepository(directories.root, directories.worlds);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        state = new MultihogRepository(directories.root);
        chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Wizard Campaign', mutationId: 'create-chat', messages: [] });
        profile = state.saveGenerationProfile({
            name: 'World Profile',
            provider: 'openai',
            config: { model: 'gpt-world-test' },
            secretRefs: { apiKey: 'api_key_openai' },
            mutationId: 'create-profile',
            expectedRevision: 0,
        });
    });

    afterEach(() => {
        state?.close();
        chats?.close();
        lore?.close();
        app?.close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    function revisions() {
        return {
            expectedChatRevision: chats.getChat(chat.chatId).revision,
            expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
            expectedCampaignRevision: state.getComponent('campaign', chat.chatId, 'campaign-config').revision,
            expectedTrackerRevision: state.getComponent('campaign', chat.chatId, 'tracker').revision,
        };
    }

    async function runUtility(callerId, purpose, intent, provider, includeTracker = false) {
        const rev = revisions();
        const queued = state.queueUtilityRun({
            callerId,
            purpose,
            scope: 'campaign',
            chatId: chat.chatId,
            expectedChatRevision: rev.expectedChatRevision,
            expectedGlobalRevision: rev.expectedGlobalRevision,
            expectedCampaignRevision: rev.expectedCampaignRevision,
            ...(includeTracker ? { expectedTrackerRevision: rev.expectedTrackerRevision } : {}),
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            intent,
            mutationId: crypto.randomUUID(),
        });
        const claimed = state.claimNextUtilityRun();
        expect(claimed.id).toBe(queued.runId);
        return executeUtilityGeneration({
            repository: state,
            run: claimed,
            provider,
            directories,
            readSecret: () => 'test-key',
            chats,
        });
    }

    test('generates LOC/FAC/NPC with hierarchy, validates counts/duplicates, and commits without pinning or skeletons', async () => {
        const seenPrompts = [];
        const locRun = await runUtility('adventure-wizard-entities', 'Adventure World Entities', {
            kind: 'adventure-entities',
            category: 'LOC',
            count: 2,
            genre: 'fantasy',
            premise: 'A frontier kingdom in a succession crisis.',
            characterTheme: 'Archetype: Scout\nInitial setup: Former royal courier.',
        }, textProvider(JSON.stringify({
            entities: [
                { category: 'LOC', label: 'Blackwater', keys: ['Blackwater', 'mining town'], fields: { Overview: 'A timber-and-slate mining town.' } },
                { category: 'LOC', label: 'Old Shaft', parentId: '$batch:0', keys: ['Old Shaft', 'Blackwater'], fields: { Overview: 'A flooded iron mine beneath Blackwater.' } },
            ],
        }), input => seenPrompts.push(input)), true);

        expect(locRun.status).toBe('succeeded');
        expect(locRun.output.batch.entities).toHaveLength(2);
        expect(locRun.output.batch.missingCount).toBe(0);
        expect(seenPrompts[0].messages[0].content).toContain(DEFAULT_ADVENTURE_ENTITY_SYSTEM_PROMPT.slice(0, 60));
        expect(seenPrompts[0].messages[1].content).toContain('## PLAYER CHARACTER THEMES\nArchetype: Scout\nInitial setup: Former royal courier.');

        const scopeBefore = lore.getScopeState(chat.chatId);
        const commitId = crypto.randomUUID();
        const committed = state.commitAdventureEntities({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scopeBefore.revision,
            expectedBookRevisions: {},
            mutationId: commitId,
            entities: locRun.output.batch.entities,
        }, lore);

        expect(committed.ok).toBe(true);
        expect(committed.created).toHaveLength(2);
        expect(committed.created[1].path).toBe('Blackwater :: Old Shaft');

        // Exact retry with same mutationId is idempotent.
        const replay = state.commitAdventureEntities({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scopeBefore.revision,
            expectedBookRevisions: {},
            mutationId: commitId,
            entities: locRun.output.batch.entities,
        }, lore);
        expect(replay.created).toEqual(committed.created);

        // Revision conflict fails closed with 409.
        expect(() => state.commitAdventureEntities({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scopeBefore.revision,
            expectedBookRevisions: {},
            mutationId: crypto.randomUUID(),
            entities: [{ category: 'FAC', label: 'Late Faction', keys: ['Late Faction'], fields: { Overview: 'Stale.' } }],
        }, lore)).toThrow(/scope changed/i);

        // Generated entries are ordinary campaign lore (no skeleton, not pinned, not auto-activated).
        const catalog = lore.catalog({ scopeId: chat.chatId });
        expect(catalog).toHaveLength(2);
        expect(catalog.every(e => !e.isSkeleton)).toBe(true);
        const scopeAfter = lore.getScopeState(chat.chatId);
        expect(scopeAfter.value.activeRouterKeys || []).toEqual([]);
        expect(scopeAfter.value.pinnedRouterKeys || []).toEqual([]);

        // Duplicate name in a subsequent batch is rejected and reported as missingCount.
        const dupRun = await runUtility('adventure-wizard-entities', 'Adventure World Entities', {
            kind: 'adventure-entities',
            category: 'LOC',
            count: 2,
            genre: 'fantasy',
        }, textProvider(JSON.stringify({
            entities: [
                { category: 'LOC', label: 'Blackwater', keys: ['Blackwater'], fields: { Overview: 'Duplicate!' } },
                { category: 'LOC', label: 'Old Kingsroad', keys: ['Kingsroad'], fields: { Overview: 'Rutted frontier trade road.' } },
            ],
        })), true);
        expect(dupRun.status).toBe('succeeded');
        expect(dupRun.output.batch.entities).toHaveLength(1);
        expect(dupRun.output.batch.entities[0].label).toBe('Old Kingsroad');
        expect(dupRun.output.batch.missingCount).toBe(1);

        // Stage 3 strips bogus "content" key from fields, rescues into timestamped chronicle, and rejects direct "content" field commit.
        const npcRun = await runUtility('adventure-wizard-entities', 'Adventure World Entities', {
            kind: 'adventure-entities',
            category: 'NPC',
            count: 1,
            genre: 'fantasy',
        }, textProvider(JSON.stringify({
            entities: [{
                category: 'NPC',
                label: 'Redcoat Marlow',
                keys: ['Marlow'],
                fields: {
                    Species: 'Human, male.',
                    'Brief Background': 'Former mason.',
                    content: 'Has been letting one specific wagon through untouched.',
                },
            }],
        })), true);
        expect(npcRun.status).toBe('succeeded');
        const marlow = npcRun.output.batch.entities[0];
        expect(marlow.fields.some(f => f.key.toLowerCase() === 'content')).toBe(false);
        expect(marlow.content).toBe('[Day 1, 08:00 AM] Has been letting one specific wagon through untouched.');

        const scopeNow = lore.getScopeState(chat.chatId);
        expect(() => state.commitAdventureEntities({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scopeNow.revision,
            expectedBookRevisions: {},
            mutationId: crypto.randomUUID(),
            entities: [{ category: 'NPC', label: 'Bad Field NPC', keys: ['Bad'], fields: { content: 'Illegal field' } }],
        }, lore)).toThrow(/"content" is not a valid structured field/i);
    });

    test('world integration updates generated entries while strictly protecting imported entries', async () => {
        // Seed an imported entry first
        lore.replaceBook('Imported Lore', {
            entries: {
                0: {
                    uid: 0,
                    comment: 'Crown Charter',
                    key: ['Crown Charter'],
                    content: 'Imported royal decree — sacred canon.',
                    extensions: { rpgCategory: 'WI' },
                },
            },
        }, { scopeId: chat.chatId });
        const importedEntry = lore.catalog({ scopeId: chat.chatId })[0];

        // Commit two generated entries
        const scope0 = lore.getScopeState(chat.chatId);
        const bookRevs0 = Object.fromEntries(lore.listScopeBooks(chat.chatId).map(b => [b, lore.getBookRevision(b)]));
        const committed = state.commitAdventureEntities({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scope0.revision,
            expectedBookRevisions: bookRevs0,
            mutationId: crypto.randomUUID(),
            entities: [
                { category: 'FAC', label: 'Iron Brotherhood', keys: ['Iron Brotherhood'], fields: { Overview: 'Frontier mercenary company.' } },
                {
                    category: 'NPC',
                    label: 'Captain Voss',
                    keys: ['Voss', 'Captain Voss'],
                    fields: {
                        Species: 'Human, male, forty-four.',
                        Body: 'Lean and scarred.',
                        'Worn Equipment': 'Red wool cloak.',
                        Personality: 'Calculating.',
                        'Brief Background': 'Veteran officer.',
                        'Habits/Behaviors': 'Notches bridge-posts.',
                        Strengths: 'Ambush craft.',
                        Flaws: 'Hangs men on suspicion.',
                    },
                },
            ],
        }, lore);
        const generatedIds = committed.created.map(c => c.id);

        // Attempt by model to modify imported entry fails with ADVENTURE_PROTECTED_IMPORT_VIOLATION.
        const badIntegration = await runUtility('adventure-wizard-integration', 'Adventure World Integration', {
            kind: 'adventure-integration',
            genre: 'fantasy',
            generatedEntryIds: generatedIds,
        }, textProvider(JSON.stringify({
            updates: [
                { id: importedEntry.id, content: 'Rewritten imported text!' },
            ],
        })));
        expect(badIntegration.status).toBe('failed');
        expect(badIntegration.error.code).toBe('ADVENTURE_PROTECTED_IMPORT_VIOLATION');

        // Direct commit attempt targeting imported entry also fails closed.
        const scope1 = lore.getScopeState(chat.chatId);
        expect(() => state.commitAdventureIntegration({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scope1.revision,
            expectedBookRevisions: {},
            allowedEntryIds: generatedIds,
            updates: [{ id: importedEntry.id, content: 'Tampered' }],
            mutationId: crypto.randomUUID(),
        }, lore)).toThrow(/protected or disallowed/i);

        // Direct commit attempt targeting a read-only NPC field fails closed.
        expect(() => state.commitAdventureIntegration({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scope1.revision,
            expectedBookRevisions: {},
            allowedEntryIds: generatedIds,
            updates: [{ id: generatedIds[1], fields: { Personality: 'Rewritten read-only field' } }],
            mutationId: crypto.randomUUID(),
        }, lore)).toThrow(/read-only/i);

        // Direct commit attempt with bogus "content" field inside fields fails closed.
        expect(() => state.commitAdventureIntegration({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scope1.revision,
            expectedBookRevisions: {},
            allowedEntryIds: generatedIds,
            updates: [{ id: generatedIds[1], fields: { content: 'Not a field' } }],
            mutationId: crypto.randomUUID(),
        }, lore)).toThrow(/"content" is not a valid structured field/i);

        // Valid integration updates Brief Background + timestamped chronicle while preserving all read-only NPC fields and dropping bogus "content" field.
        const goodIntegration = await runUtility('adventure-wizard-integration', 'Adventure World Integration', {
            kind: 'adventure-integration',
            genre: 'fantasy',
            generatedEntryIds: generatedIds,
        }, textProvider(JSON.stringify({
            updates: [
                {
                    id: generatedIds[1],
                    fields: {
                        Species: 'Should not change',
                        Body: 'Should not change',
                        'Worn Equipment': 'Should not change',
                        Personality: 'Should not change',
                        'Brief Background': 'Officer in the Iron Brotherhood hired under the Crown Charter.',
                        'Habits/Behaviors': 'Should not change',
                        Strengths: 'Should not change',
                        Flaws: 'Should not change',
                        content: 'Bogus field key should never be stored',
                    },
                    content: 'Secretly diverting ore shipments along the frontier.',
                },
            ],
        })));
        expect(goodIntegration.status).toBe('succeeded');

        const bookRevs1 = Object.fromEntries(lore.listScopeBooks(chat.chatId).map(b => [b, lore.getBookRevision(b)]));
        const applied = state.commitAdventureIntegration({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scope1.revision,
            expectedBookRevisions: bookRevs1,
            allowedEntryIds: generatedIds,
            updates: goodIntegration.output.integration.updates,
            mutationId: crypto.randomUUID(),
        }, lore);
        expect(applied.ok).toBe(true);
        expect(applied.updatedIds).toEqual([generatedIds[1]]);

        // Imported entry remains untouched.
        const importedAfter = lore.readEntries([importedEntry.id])[0];
        expect(importedAfter.entry.content).toBe('Imported royal decree — sacred canon.');
        expect(importedAfter.revision).toBe(1);

        // Generated NPC keeps read-only fields verbatim, updates only Brief Background, never stores "content" as a field, and timestamps chronicle.
        const vossAfter = lore.readEntries([generatedIds[1]])[0];
        expect(vossAfter.entry.content).toBe('[Day 1, 08:00 AM] Secretly diverting ore shipments along the frontier.');
        const fieldByKey = Object.fromEntries(vossAfter.fields.map(f => [f.key, f.value]));
        expect(fieldByKey.Species).toBe('Human, male, forty-four.');
        expect(fieldByKey.Body).toBe('Lean and scarred.');
        expect(fieldByKey['Worn Equipment']).toBe('Red wool cloak.');
        expect(fieldByKey.Personality).toBe('Calculating.');
        expect(fieldByKey['Brief Background']).toBe('Officer in the Iron Brotherhood hired under the Crown Charter.');
        expect(fieldByKey['Habits/Behaviors']).toBe('Notches bridge-posts.');
        expect(fieldByKey.Strengths).toBe('Ambush craft.');
        expect(fieldByKey.Flaws).toBe('Hangs men on suspicion.');
        expect(fieldByKey.content).toBeUndefined();
    });

    test('scenario generation validates catalog references and returns empty references when catalog is empty', async () => {
        // Empty catalog: hallucinated references are stripped to []
        const emptyRun = await runUtility('adventure-wizard-scenario', 'Adventure Initial Scenario', {
            kind: 'adventure-scenario',
            genre: 'scifi',
            premise: 'A derelict orbital ring at the edge of charted space.',
        }, textProvider(JSON.stringify({
            title: 'Cold Orbit',
            scenario: 'Docking bay four hums on reserve power as salvage beacons blink outside.',
            startingLocationId: 'LOC:999',
            referenceIds: ['LOC:999', 'NPC:42'],
        })));
        expect(emptyRun.status).toBe('succeeded');
        expect(emptyRun.output.scenario.referenceIds).toEqual([]);
        expect(emptyRun.output.scenario.startingLocationId).toBeNull();
        expect(chats.getChat(chat.chatId).metadata?.multihogScenario).toBeUndefined();

        // Populate catalog and verify only real IDs survive validation
        const scope = lore.getScopeState(chat.chatId);
        const committed = state.commitAdventureEntities({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scope.revision,
            expectedBookRevisions: {},
            mutationId: crypto.randomUUID(),
            entities: [
                { category: 'LOC', label: 'Relay Four', keys: ['Relay Four'], fields: { Overview: 'Ring docking hub.' } },
                { category: 'NPC', label: 'Juno Kestrel', keys: ['Juno'], fields: { Personality: 'Wary.' } },
            ],
        }, lore);
        const [loc, npc] = committed.created;

        const populatedRun = await runUtility('adventure-wizard-scenario', 'Adventure Initial Scenario', {
            kind: 'adventure-scenario',
            genre: 'scifi',
            startingCircumstances: 'A quarantine klaxon just shut off.',
        }, textProvider(JSON.stringify({
            title: 'Quarantine Lifted',
            scenario: 'At Relay Four, Juno Kestrel watches the airlock seals disengage.',
            startingLocationId: loc.id,
            referenceIds: [loc.id, npc.id, 'FAC:999'],
        })));
        expect(populatedRun.status).toBe('succeeded');
        expect(populatedRun.output.scenario.startingLocationId).toBe(loc.id);
        expect(populatedRun.output.scenario.referenceIds).toEqual([loc.id, npc.id]);
        expect(populatedRun.output.scenario.references.map(r => r.label)).toEqual(['Relay Four', 'Juno Kestrel']);
    });

    test('persona-biography accepts separate bounded worldContext and uses custom editable prompts', async () => {
        // Customize entity prompt in global-config and verify it is used
        const globalRev = state.getComponent('global', 'current', 'global-config').revision;
        state.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: 'global-config',
            expectedRevision: globalRev,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'adventureWizardEntitySystemPrompt', value: 'CUSTOM ENTITY PROMPT SENTINEL' }],
        });

        let capturedEntitySystem = '';
        await runUtility('adventure-wizard-entities', 'Adventure World Entities', {
            kind: 'adventure-entities',
            category: 'FAC',
            count: 1,
            genre: 'horror',
        }, textProvider(JSON.stringify({
            entities: [{ category: 'FAC', label: 'Lantern Wardens', keys: ['Lantern Wardens'], fields: { Overview: 'Night watch.' } }],
        }), input => { capturedEntitySystem = input.messages[0].content; }), true);
        expect(capturedEntitySystem).toContain('CUSTOM ENTITY PROMPT SENTINEL');

        // Persona biography accepts separate worldContext
        let capturedBioUser = '';
        const bioRun = await runUtility('character-creator-persona-bio', 'Character Biography', {
            kind: 'persona-biography',
            name: 'Mira',
            wordCount: 150,
            hints: 'Player preference: cautious tracker.',
            worldContext: 'Starting in Blackwater where ore shipments have vanished.',
        }, textProvider(
            'Species:\nHuman\n\nBody:\nLean and weathered.\n\nWorn Equipment:\nWool cloak and lantern.\n\nPersonality:\nQuietly observant.\n\nBackground:\nGrew up near Blackwater watching ore convoys.\n\nHabits & Behaviors:\nChecks locks twice.\n\nStrengths:\nSharp eyes.\n\nFlaws:\nSlow to trust.',
            input => { capturedBioUser = input.messages[1].content; },
        ), true);
        expect(bioRun.status).toBe('succeeded');
        expect(capturedBioUser).toContain('WORLD & SCENARIO CONTEXT');
        expect(capturedBioUser).toContain('Blackwater');
    });

    test('opening narrator instruction applies once on reply turn and does not leak to subsequent turns', () => {
        const openingMessages = composeNarratorMessages({
            mode: 'reply',
            targetMessageId: null,
            instruction: 'ONE-TIME WIZARD OPENING SCENARIO: Dusk over Blackwater.',
            chat: { messages: [] },
            components: {},
        });
        expect(openingMessages.some(m => m.content.includes('ONE-TIME WIZARD OPENING SCENARIO'))).toBe(true);

        const nextTurnMessages = composeNarratorMessages({
            mode: 'append',
            chat: {
                messages: [
                    { payload: { is_user: false, mes: 'Dusk settles over Blackwater.' } },
                    { payload: { is_user: true, mes: 'I walk to the tavern.' } },
                ],
            },
            components: {},
        });
        expect(nextTurnMessages.some(m => m.content.includes('ONE-TIME WIZARD OPENING SCENARIO'))).toBe(false);
    });

    test('economy anchor utility uses compact LOC/FAC manifest, low temperature, and injects into scenario when persisted', async () => {
        const scope = lore.getScopeState(chat.chatId);
        state.commitAdventureEntities({
            chatId: chat.chatId,
            scopeId: chat.chatId,
            expectedScopeRevision: scope.revision,
            expectedBookRevisions: {},
            mutationId: crypto.randomUUID(),
            entities: [
                { category: 'LOC', label: 'Saltwharf', keys: ['Saltwharf'], fields: { Overview: 'Fog-bound fishing quay.' } },
                { category: 'FAC', label: 'Harbor Guild', keys: ['Harbor Guild'], fields: { Overview: 'Controls dock tariffs.' } },
                { category: 'NPC', label: 'Bram Holt', keys: ['Bram'], fields: { Personality: 'Gruff dockhand.' } },
            ],
        }, lore);

        let capturedInput = null;
        const econOutput = JSON.stringify({
            tiers: [
                {
                    slot: 'high',
                    name: 'Silver Crown',
                    unit: 'Crowns',
                    aliases: ['Crown', 'Silver Crowns'],
                    emoji: '💰',
                    value: 10,
                    prefix: false,
                    tone: 'silver',
                },
                {
                    slot: 'low',
                    name: 'Bit',
                    unit: 'Bits',
                    aliases: ['Bit'],
                    emoji: '🪙',
                    value: 1,
                    prefix: false,
                    tone: 'copper',
                },
            ],
            usdPeg: '1 Silver Crown ≈ $50 USD',
            benchmarks: 'Meal 1 Bit | Labor 2 Crowns/day | Cutlass 12 Crowns | Skiff 350 Crowns',
            tradeRule: 'Scale prices proportionally; merchants buy used goods at 30–50%; illegal or scarce goods cost 2–3×.',
        });
        const econRun = await runUtility('adventure-wizard-economy', 'Adventure Economy Anchor', {
            kind: 'adventure-economy',
            genre: 'fantasy',
            premise: 'Coastal smuggling port.',
        }, textProvider(econOutput, input => { capturedInput = input; }));

        expect(econRun.status).toBe('succeeded');
        expect(capturedInput.profile.config.temperature).toBe(0.3);
        expect(capturedInput.responseFormat?.type).toBe('json_schema');
        expect(capturedInput.responseFormat?.json_schema?.name).toBe('adventure_economy_anchor');
        expect(capturedInput.messages[1].content).toContain('(LOC) Saltwharf');
        expect(capturedInput.messages[1].content).toContain('(FAC) Harbor Guild');
        expect(capturedInput.messages[1].content).not.toContain('Bram Holt');
        expect(econRun.output.economySchema).toMatchObject({
            version: 1,
            usdPeg: '1 Silver Crown ≈ $50 USD',
            tiers: [
                expect.objectContaining({ slot: 'high', unit: 'Crowns', emoji: '💰', value: 10, tone: 'silver' }),
                expect.objectContaining({ slot: 'low', unit: 'Bits', emoji: '🪙', value: 1, tone: 'copper' }),
            ],
        });
        expect(econRun.output.economyAnchor).toContain('Currency:');
        expect(econRun.output.economyAnchor).toContain('Silver Crown (Crowns)');
        expect(econRun.output.economyAnchor).toContain('1 Silver Crown ≈ $50 USD');
        expect(econRun.output.economyAnchor).toContain('Benchmarks: Meal 1 Bit');
        expect(econRun.output.economyAnchor).toContain('Trade Rule: Scale prices proportionally');

        // Scenario omits ECONOMY ANCHOR when unset in campaign-config
        let scenarioUserWithout = '';
        await runUtility('adventure-wizard-scenario', 'Adventure Initial Scenario', {
            kind: 'adventure-scenario',
            genre: 'fantasy',
            premise: 'Coastal smuggling port.',
        }, textProvider(JSON.stringify({
            title: 'Tide Gate',
            scenario: 'Lanterns sway over Saltwharf.',
            startingLocationId: null,
            referenceIds: [],
        }), input => { scenarioUserWithout = input.messages[1].content; }));
        expect(scenarioUserWithout).not.toContain('## ECONOMY ANCHOR');

        // Persist economyAnchor and economySchema in campaign-config and verify scenario includes it
        const cfgRev = state.getComponent('campaign', chat.chatId, 'campaign-config').revision;
        state.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: 'campaign-config',
            expectedRevision: cfgRev,
            mutationId: crypto.randomUUID(),
            operations: [
                { type: 'set', path: 'economyAnchor', value: econRun.output.economyAnchor },
                { type: 'set', path: 'economySchema', value: econRun.output.economySchema },
            ],
        });

        let scenarioUserWith = '';
        await runUtility('adventure-wizard-scenario', 'Adventure Initial Scenario', {
            kind: 'adventure-scenario',
            genre: 'fantasy',
            premise: 'Coastal smuggling port.',
        }, textProvider(JSON.stringify({
            title: 'Tide Gate',
            scenario: 'Lanterns sway over Saltwharf.',
            startingLocationId: null,
            referenceIds: [],
        }), input => { scenarioUserWith = input.messages[1].content; }));
        expect(scenarioUserWith).toContain('## ECONOMY ANCHOR');
        expect(scenarioUserWith).toContain('1 Silver Crown ≈ $50 USD');

        // Unspecified genre ('') is accepted for Character Creator's "None — AI decides" mode
        let unspecifiedGenreUser = '';
        const unspecifiedRun = await runUtility('adventure-wizard-economy', 'Adventure Economy Anchor', {
            kind: 'adventure-economy',
            genre: '',
            premise: 'Cyberpunk orbital bazaar.',
        }, textProvider(
            JSON.stringify({
                tiers: [{ slot: 'low', name: 'Shard', unit: 'Shards', aliases: ['Shard'], emoji: '💳', value: 1, prefix: false, tone: 'violet' }],
                usdPeg: '1 Shard ≈ $5 USD',
                benchmarks: 'Meal 1 Shard | Labor 10 Shards/day | Cyberdeck 120 Shards | Hab 8,000 Shards',
                tradeRule: 'Scale proportionally.',
            }),
            input => { unspecifiedGenreUser = input.messages[1].content; },
        ));
        expect(unspecifiedRun.status).toBe('succeeded');
        expect(unspecifiedGenreUser).toContain('Unspecified (derive from premise, background, and world lore)');
        expect(unspecifiedRun.output.economySchema.tiers).toHaveLength(1);

        // Optional existingInventory is included in the user prompt when provided and omitted when absent
        let inventoryUserWith = '';
        const invRun = await runUtility('adventure-wizard-economy', 'Adventure Economy Anchor', {
            kind: 'adventure-economy',
            genre: '',
            existingInventory: 'Funds: 18 Silver Guilders\n- Fine Compass\n- Waxed Cloak',
        }, textProvider(
            JSON.stringify({
                tiers: [{ slot: 'low', name: 'Silver Guilder', unit: 'Guilders', aliases: ['Guilder', 'Silver Guilders'], emoji: '🪙', value: 1, prefix: false, tone: 'silver' }],
                usdPeg: '1 Silver Guilder ≈ $10 USD',
                benchmarks: 'Meal 1 Guilder | Labor 3 Guilders/day | Compass 15 Guilders | Cottage 600 Guilders',
                tradeRule: 'Scale proportionally.',
            }),
            input => { inventoryUserWith = input.messages[1].content; },
        ));
        expect(invRun.status).toBe('succeeded');
        expect(inventoryUserWith).toContain('## EXISTING INVENTORY');
        expect(inventoryUserWith).toContain('Funds: 18 Silver Guilders');
        expect(unspecifiedGenreUser).not.toContain('## EXISTING INVENTORY');

        // Reject incomplete schema (no currency tiers)
        const invalidRun = await runUtility('adventure-wizard-economy', 'Adventure Economy Anchor', {
            kind: 'adventure-economy',
            genre: 'fantasy',
            premise: 'Coastal smuggling port.',
        }, textProvider(JSON.stringify({
            tiers: [],
            usdPeg: '1 GP ≈ $100 USD',
            benchmarks: '',
            tradeRule: '',
        })));
        expect(invalidRun.status).toBe('failed');
        expect(invalidRun.error?.code).toBe('INVALID_ADVENTURE_ECONOMY_OUTPUT');
    });
});
