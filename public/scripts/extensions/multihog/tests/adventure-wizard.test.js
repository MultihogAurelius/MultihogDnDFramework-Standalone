import { describe, expect, it, vi } from 'vitest';

const creationOverrides = vi.hoisted(() => ({}));
vi.mock('../../../multihog/character-creator-state.js', () => ({
    readCreatorPreferences: () => ({}),
    readCharacterCreationConfiguration: () => ({
        onboardingGenre: 'fantasy',
        onboardingLevel: '1',
        onboardingGearTier: 'auto',
        onboardingUseCombatScalingGuide: true,
        ...creationOverrides,
        modules: { character: true, time: false, inventory: true, spells: false, abilities: false },
    }),
    readCharacterCreationMemo: () => '',
    setCharacterCreatorPanelOpen: vi.fn(),
}));
vi.mock('../../../multihog/character-creator-editor.js', () => ({
    saveCharacterCreatorValues: vi.fn(),
    createCharacterPresetEditor: vi.fn(),
}));
vi.mock('../../../multihog/biography-generation-client.js', () => ({ generateCharacterBiography: vi.fn() }));
vi.mock('../../../multihog/character-setup-client.js', () => ({
    captureCharacterSetupSession: vi.fn(),
    ensureCharacterSetupSession: vi.fn(),
    runCharacterSetupInstruction: vi.fn(),
}));
vi.mock('../../../../script.js', () => ({ characters: [], this_chid: 0, getRequestHeaders: () => ({}), main_api: 'openai' }));
vi.mock('../../../openai.js', () => ({ getChatCompletionModel: () => 'gpt-narrator', oai_settings: {} }));
vi.mock('../../../generation-client.js', () => ({ buildGenerationProfileDraft: () => null }));
vi.mock('../../../native-generation-profile.js', () => ({ resolveNativeUtilityProfile: vi.fn() }));
vi.mock('../../../multihog/agent-view-refresh.js', () => ({ refreshAgentManifestNow: vi.fn() }));
vi.mock('../../../multihog/tracker-view.js', () => ({ refreshRenderedView: vi.fn() }));
vi.mock('../../../multihog/calendar-configuration.js', () => ({ bindCalendarConfiguration: vi.fn() }));
vi.mock('../src/state/sqlite-state-store.js', () => ({ readStateComponent: vi.fn(), commitCampaignValues: vi.fn() }));
vi.mock('../ui-editors.js', () => ({ openPcSectionEditor: vi.fn() }));
vi.mock('../../../popup.js', () => ({ Popup: vi.fn(), POPUP_RESULT: { AFFIRMATIVE: 1 }, POPUP_TYPE: { CONFIRM: 2 } }));
vi.mock('../../../multihog/world-import-client.js', () => ({
    estimateWorldImportChunks: ({ source = '', worldBooks = null } = {}) => {
        const has = Boolean(String(source || '').trim() || (Array.isArray(worldBooks) && worldBooks.length));
        return has ? { chunks: 1, uncertain: true } : { chunks: 0, uncertain: false };
    },
}));

import { createAdventureWizardCoordinator } from '../src/state/adventure-wizard-coordinator.js';
import {
    buildCharacterWorldContext,
    buildInitialTimeBlock,
    buildWizardOpeningInstruction,
    estimateAdventureModelCalls,
    injectInitialTimeBlock,
    resolveAdventureStageConnections,
} from '../../../multihog/adventure-wizard-client.js';
import { buildCharacterGenerationPrompt } from '../character-creator.js';
import { formatXpTablePromptBlock } from '../../../multihog/xp-progression.js';

function makeHarness(overrides = {}) {
    let chatId = 'chat-1';
    let scopeId = 'scope-1';
    let scopeRevision = 1;
    let idSeq = 1;
    const entries = [];
    const calls = [];

    const deps = {
        ensureSession: vi.fn(async () => ({
            chatId,
            assertCurrent: () => {
                if (deps._detached || chatId !== 'chat-1') {
                    throw Object.assign(new Error('The chat changed during setup.'), { code: 'CHARACTER_SETUP_DETACHED' });
                }
            },
        })),
        flushState: vi.fn(async () => {}),
        applyConfiguration: vi.fn(async () => {}),
        saveGenre: vi.fn(async () => {}),
        ensureInitialTime: vi.fn(async () => {
            calls.push('time:seed');
        }),
        readScopeState: vi.fn(async () => ({
            chatId,
            scopeId,
            scopeRevision,
            bookRevisions: {},
            entries: entries.map(e => ({ ...e })),
        })),
        readLoreEntries: vi.fn(async ids => ids.map(id => entries.find(e => e.id === id) || { id, category: 'LOC', label: id, body: `Lore for ${id}` })),
        runWorldImport: vi.fn(async () => {
            calls.push('import');
            const id = `WI:${idSeq++}`;
            entries.push({ id, category: 'WI', label: 'Imported World', body: 'Imported canon' });
            scopeRevision += 1;
            return { ok: true, detached: false, affectedIds: new Set([id]) };
        }),
        generateEntityBatch: vi.fn(async ({ category, count }) => {
            calls.push(`entities:${category}:${count}`);
            return {
                category,
                requestedCount: count,
                entities: Array.from({ length: count }, (_, i) => ({
                    category,
                    label: `${category}-${idSeq + i}`,
                    keys: [`${category}-${idSeq + i}`],
                    fields: [{ key: 'Overview', value: `Details for ${category}-${idSeq + i}` }],
                    content: '',
                })),
                missingCount: 0,
            };
        }),
        commitEntities: vi.fn(async ({ entities: batch }) => {
            const created = batch.map(item => {
                const row = { id: `${item.category}:${idSeq++}`, category: item.category, label: item.label, path: item.label, book: item.category,
                    keys: item.keys || [item.label], fields: item.fields || [], content: item.content || '' };
                entries.push(row);
                return row;
            });
            scopeRevision += 1;
            return { ok: true, created, scopeRevision, bookRevisions: {} };
        }),
        generateIntegration: vi.fn(async ({ generatedEntryIds }) => {
            calls.push(`integration:${generatedEntryIds.length}`);
            return { updates: generatedEntryIds.map(id => ({ id, content: 'Connected.' })) };
        }),
        commitIntegration: vi.fn(async ({ updates }) => {
            scopeRevision += 1;
            return { ok: true, updatedIds: updates.map(u => u.id), scopeRevision };
        }),
        generateScenario: vi.fn(async () => {
            calls.push('scenario');
            const ref = entries[0] ? [entries[0].id] : [];
            return {
                title: 'Storm at the Crossing',
                scenario: 'Rain batters the timber bridge as rumors spread.',
                startingLocationId: entries.find(e => e.category === 'LOC')?.id || null,
                referenceIds: ref,
                references: ref.map(id => entries.find(e => e.id === id)).filter(Boolean),
            };
        }),
        createCharacter: vi.fn(async () => {
            calls.push('character:sheet');
            return { charName: 'Talia Vance', wordCount: 150, memo: '[CHARACTER]\nName: Talia Vance\n[/CHARACTER]' };
        }),
        createPlayerCard: vi.fn(async () => {
            calls.push('character:card');
            return 'Species:\nHuman\n\nPersonality:\nResolute.';
        }),
        commitPlayerCard: vi.fn(async () => true),
        startOpening: vi.fn(async () => {
            calls.push('opening');
        }),
        refreshManifest: vi.fn(async () => {}),
        ...overrides,
    };

    return {
        deps,
        calls,
        entries,
        setChatId(next) { chatId = next; },
        setScopeId(next) { scopeId = next; },
        bumpScopeRevision() { scopeRevision += 1; },
        coordinator: createAdventureWizardCoordinator(deps),
    };
}

describe('Create Adventure coordinator — pipeline paths, retries, checkpoints, and safety', () => {
    it('uses the same random archetype for worldbuilding and character creation after review', async () => {
        const h = makeHarness({
            rollArchetype: vi.fn(() => 'Scout'),
            generateEconomyAnchor: vi.fn(async () => ''),
        });
        const config = {
            genre: 'fantasy',
            counts: { LOC: 1 },
            reviewBeforeContinuing: true,
            guideWorldWithCharacter: true,
            character: { className: '__random__', instructions: 'Former royal courier.' },
        };
        expect((await h.coordinator.runFull(config)).paused).toBe(true);
        for (const generate of [h.deps.generateEntityBatch, h.deps.generateIntegration, h.deps.generateEconomyAnchor]) {
            expect(generate).toHaveBeenCalledWith(expect.objectContaining({
                characterTheme: 'Archetype: Scout\nInitial setup: Former royal courier.',
            }));
        }
        expect((await h.coordinator.continueFromCheckpoint(config)).paused).toBe(true);
        expect(h.deps.createCharacter).toHaveBeenCalledWith(expect.objectContaining({
            character: { className: 'Scout', instructions: 'Former royal courier.' },
        }));
        expect(h.deps.rollArchetype).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['by default', {}],
        ['when creating only the world', { createCharacter: false, guideWorldWithCharacter: true }],
    ])('omits character themes %s', async (_label, options) => {
        const h = makeHarness();
        expect((await h.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 1 },
            ...options,
            character: { className: 'Scout', instructions: 'Former royal courier.' },
        })).ok).toBe(true);
        expect(h.deps.generateEntityBatch.mock.calls[0][0].characterTheme).toBeUndefined();
    });

    it('runs default one-click generated world path (4 LOC, 2 FAC, 6 NPC) in strict order and discards temporary scenario', async () => {
        const h = makeHarness({
            generateEconomyAnchor: vi.fn(),
            saveEconomyAnchor: vi.fn(),
        });
        const result = await h.coordinator.runFull({
            genre: 'fantasy',
            premise: 'Frontier succession crisis',
            counts: { LOC: 4, FAC: 2, NPC: 6 },
            connectToWorld: true,
        });

        expect(result.completed).toBe(true);
        expect(h.calls).toEqual([
            'time:seed',
            'entities:LOC:4',
            'entities:FAC:2',
            'entities:NPC:6',
            'integration:12',
            'scenario',
            'character:sheet',
            'character:card',
            'opening',
        ]);
        expect(h.deps.runWorldImport).not.toHaveBeenCalled();
        expect(h.deps.startOpening).toHaveBeenCalledTimes(1);
        expect(result.state.generatedCounts).toEqual({ LOC: 4, FAC: 2, NPC: 6 });
        expect(result.state.scenario).toBeNull();
    });

    it('runs a direct lore request once without generating a character or an opening', async () => {
        const generateLore = vi.fn();
        const h = makeHarness({ generateLore });
        const config = { loreInstruction: 'Create rival guilds', createCharacter: false, generateOpening: false };
        expect((await h.coordinator.runFull(config)).worldOnly).toBe(true);
        expect(generateLore).toHaveBeenCalledWith(expect.objectContaining({ instruction: config.loreInstruction, targetChatId: 'chat-1' }));
        expect(h.calls).toEqual(['time:seed']);
    });

    it('keeps direct lore through an opening retry and refuses an empty stage selection', async () => {
        const generateLore = vi.fn();
        const h = makeHarness({ generateLore, startOpening: vi.fn().mockRejectedValueOnce(new Error('Interrupted')) });
        const config = { loreInstruction: 'Create a ferryman' };
        expect((await h.coordinator.runFull(config)).failedStage.stage).toBe('opening');
        expect((await h.coordinator.retryFailedStage(config)).completed).toBe(true);
        expect(generateLore).toHaveBeenCalledTimes(1);
        const empty = makeHarness();
        expect((await empty.coordinator.runFull({ generateLore: false, createCharacter: false, generateOpening: false })).ok).toBe(false);
        expect(empty.deps.ensureSession).not.toHaveBeenCalled();
    });

    it('can stop after character creation or use an existing character for an opening', async () => {
        const h = makeHarness();
        await h.coordinator.runFull({ generateLore: false, generateOpening: false });
        expect(h.calls).toEqual(['time:seed', 'character:sheet', 'character:card']);
        const existing = { charName: 'Mara', memo: 'A ferry pilot' };
        const ready = makeHarness({ readCharacter: () => existing });
        await ready.coordinator.runFull({ generateLore: false, createCharacter: false, generateOpening: true });
        expect(ready.calls).toEqual(['time:seed', 'scenario', 'opening']);
        expect(ready.deps.startOpening).toHaveBeenCalledWith(expect.objectContaining({ character: existing }));
    });

    it('runs all remaining pipeline paths with zero model calls for skipped stages', async () => {
        // Path 2: Import with additions
        const h2 = makeHarness();
        await h2.coordinator.runFull({
            genre: 'fantasy',
            importInput: { source: 'Imported kingdom lore.' },
            counts: { LOC: 1, FAC: 0, NPC: 2 },
        });
        expect(h2.calls).toEqual(['time:seed', 'import', 'entities:LOC:1', 'entities:NPC:2', 'integration:3', 'scenario', 'character:sheet', 'character:card', 'opening']);

        // Path 3: Import only (0 additional counts -> skips Stage 3 and Stage 4)
        const h3 = makeHarness();
        await h3.coordinator.runFull({
            genre: 'fantasy',
            importInput: { source: 'Imported only lore.' },
            counts: { LOC: 0, FAC: 0, NPC: 0 },
        });
        expect(h3.calls).toEqual(['time:seed', 'import', 'scenario', 'character:sheet', 'character:card', 'opening']);
        expect(h3.deps.generateEntityBatch).not.toHaveBeenCalled();
        expect(h3.deps.generateIntegration).not.toHaveBeenCalled();

        // Path 4: No import and zero counts (skips Stages 2, 3, 4)
        const h4 = makeHarness();
        await h4.coordinator.runFull({
            genre: 'scifi',
            premise: 'Lone salvage ship',
            counts: { LOC: 0, FAC: 0, NPC: 0 },
        });
        expect(h4.calls).toEqual(['time:seed', 'scenario', 'character:sheet', 'character:card', 'opening']);
        expect(h4.deps.runWorldImport).not.toHaveBeenCalled();
        expect(h4.deps.generateEntityBatch).not.toHaveBeenCalled();
        expect(h4.deps.generateIntegration).not.toHaveBeenCalled();
    });

    it('retries a failed entity batch at most once, retains successful work, and blocks downstream stages on persistent failure', async () => {
        let attempts = 0;
        const h = makeHarness({
            generateEntityBatch: vi.fn(async ({ category }) => {
                attempts += 1;
                if (category === 'LOC') {
                    throw Object.assign(new Error('Provider timeout'), { code: 'PROVIDER_ERROR' });
                }
                return { category, entities: [] };
            }),
        });

        const res = await h.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 2, FAC: 1, NPC: 1 },
        });

        expect(res.ok).toBe(false);
        expect(attempts).toBe(2); // Initial attempt + 1 automatic retry
        expect(res.failedStage.stage).toBe('entities');
        expect(h.deps.generateIntegration).not.toHaveBeenCalled();
        expect(h.deps.generateScenario).not.toHaveBeenCalled();
        expect(h.deps.createCharacter).not.toHaveBeenCalled();
        expect(h.deps.startOpening).not.toHaveBeenCalled();
    });

    it('reconciles uncertain entity commits without duplicating already-committed entries', async () => {
        let commitCalls = 0;
        let entriesRef;
        let bumpRev;
        const h = makeHarness({
            commitEntities: vi.fn(async ({ entities: batch }) => {
                commitCalls += 1;
                const created = batch.map((item, i) => {
                    const row = { id: `${item.category}:${100 + i}`, category: item.category, label: item.label, path: item.label, book: item.category,
                        keys: item.keys || [item.label], fields: item.fields || [], content: item.content || '' };
                    entriesRef.push(row);
                    return row;
                });
                bumpRev();
                if (commitCalls === 1) {
                    // Simulate server committed before network connection dropped
                    throw Object.assign(new Error('Network dropped after commit'), { status: 0 });
                }
                return { ok: true, created, scopeRevision: 2, bookRevisions: {} };
            }),
        });
        entriesRef = h.entries;
        bumpRev = () => h.bumpScopeRevision();

        const res = await h.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 2, FAC: 0, NPC: 0 },
        });
        expect(res.completed).toBe(true);
        // Reconciled from live catalog: did NOT replay commit or duplicate LOC entries!
        expect(commitCalls).toBe(1);
        expect(res.state.generatedCounts.LOC).toBe(2);
    });

    it('does not reconcile same-label rows with different durable content', async () => {
        let commitCalls = 0;
        let entriesRef;
        let bumpRev;
        const h = makeHarness({
            commitEntities: vi.fn(async ({ entities: batch }) => {
                commitCalls += 1;
                const created = batch.map((item, i) => ({
                    id: `${item.category}:${200 + i}`, category: item.category, label: item.label, path: item.label, book: item.category,
                    keys: item.keys || [item.label], fields: item.fields || [], content: commitCalls === 1 ? 'unrelated concurrent content' : (item.content || ''),
                }));
                entriesRef.push(...created);
                bumpRev();
                if (commitCalls === 1) throw Object.assign(new Error('Network dropped after unrelated commit'), { status: 0 });
                return { ok: true, created, scopeRevision: 2, bookRevisions: {} };
            }),
        });
        entriesRef = h.entries;
        bumpRev = () => h.bumpScopeRevision();
        const res = await h.coordinator.runFull({ genre: 'fantasy', counts: { LOC: 2, FAC: 0, NPC: 0 } });
        expect(commitCalls).toBe(2);
        expect(res.completed).toBe(true);
    });

    it('does not treat an unrelated scope revision as integration success', async () => {
        let commitCalls = 0;
        const h = makeHarness({
            commitIntegration: vi.fn(async ({ updates }) => {
                commitCalls += 1;
                h.bumpScopeRevision();
                if (commitCalls === 1) throw Object.assign(new Error('Integration response lost'), { status: 0 });
                return { ok: true, updatedIds: updates.map(update => update.id), scopeRevision: 2, bookRevisions: {} };
            }),
        });
        const res = await h.coordinator.runFull({ genre: 'fantasy', counts: { LOC: 1, FAC: 0, NPC: 0 } });
        expect(commitCalls).toBe(2);
        expect(res.completed).toBe(true);
    });

    it('never automatically replays Stage 7 opening narration on failure', async () => {
        const h = makeHarness({
            startOpening: vi.fn(async () => { throw new Error('Narrator stream error'); }),
        });
        const res = await h.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 0, FAC: 0, NPC: 0 },
        });
        expect(res.ok).toBe(false);
        expect(res.failedStage.stage).toBe('opening');
        expect(h.deps.startOpening).toHaveBeenCalledTimes(1);
    });

    it('supports Review before continuing checkpoints, scenario editing, independent scenario regeneration, and duplicate-click guard', async () => {
        const h = makeHarness({
            generateEconomyAnchor: vi.fn(),
            saveEconomyAnchor: vi.fn(),
        });
        const config = {
            genre: 'fantasy',
            counts: { LOC: 1, FAC: 0, NPC: 0 },
            reviewBeforeContinuing: true,
        };

        const cp1 = await h.coordinator.runFull(config);
        expect(cp1.paused).toBe(true);
        expect(cp1.checkpoint).toBe('post-scenario');
        expect(h.deps.createCharacter).not.toHaveBeenCalled();

        // Edit scenario draft directly
        h.coordinator.updateScenarioDraft('Edited custom scenario opening.');
        expect(h.coordinator.getState().scenario.scenario).toBe('Edited custom scenario opening.');

        // Independent scenario regeneration does not touch world entities or integration
        const regen = await h.coordinator.regenerateScenario(config);
        expect(regen.paused).toBe(true);
        expect(h.deps.generateEntityBatch).toHaveBeenCalledTimes(1);
        expect(h.deps.generateIntegration).toHaveBeenCalledTimes(1);
        expect(h.deps.generateScenario).toHaveBeenCalledTimes(2);

        // Continue to Checkpoint 2 (after character creation)
        const cp2 = await h.coordinator.continueFromCheckpoint(config);
        expect(cp2.paused).toBe(true);
        expect(cp2.checkpoint).toBe('post-character');
        expect(h.deps.createCharacter).toHaveBeenCalledTimes(1);
        expect(h.deps.startOpening).not.toHaveBeenCalled();

        // Continue to Stage 7 opening
        const done = await h.coordinator.continueFromCheckpoint(config);
        expect(done.completed).toBe(true);
        expect(h.deps.startOpening).toHaveBeenCalledTimes(1);
    });

    it('ignores duplicate launch clicks while running and aborts cleanly on cancellation or chat switch', async () => {
        let releaseBatch;
        const h = makeHarness({
            generateEntityBatch: vi.fn(() => new Promise(resolve => {
                releaseBatch = () => resolve({
                    category: 'LOC',
                    entities: [{ category: 'LOC', label: 'Keep', keys: ['Keep'], fields: [{ key: 'Overview', value: 'Fort.' }], content: '' }],
                    missingCount: 0,
                });
            })),
        });

        const firstRun = h.coordinator.runFull({ genre: 'fantasy', counts: { LOC: 1, FAC: 0, NPC: 0 } });
        // Wait a microtask for ensureSession/flush/etc.
        await new Promise(r => setTimeout(r, 10));
        const duplicate = await h.coordinator.runFull({ genre: 'fantasy', counts: { LOC: 1, FAC: 0, NPC: 0 } });
        expect(duplicate.ignored).toBe(true);

        // Cancel in flight
        h.coordinator.cancel();
        releaseBatch();
        const cancelled = await firstRun;
        expect(cancelled.cancelled).toBe(true);
        expect(h.deps.startOpening).not.toHaveBeenCalled();

        // Chat switch aborts before opening
        let switchChat;
        const hSwitch = makeHarness({
            generateScenario: vi.fn(async () => {
                switchChat('other-chat');
                return { title: 'X', scenario: 'Y', referenceIds: [], references: [] };
            }),
        });
        switchChat = next => hSwitch.setChatId(next);
        const switched = await hSwitch.coordinator.runFull({ genre: 'fantasy', counts: { LOC: 0, FAC: 0, NPC: 0 } });
        expect(switched.ok).toBe(false);
        expect(hSwitch.deps.createCharacter).not.toHaveBeenCalled();
        expect(hSwitch.deps.startOpening).not.toHaveBeenCalled();
    });

    it('respects connectToWorld toggle cleanly', async () => {
        const hOff = makeHarness();
        await hOff.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 1, FAC: 0, NPC: 0 },
            connectToWorld: false,
        });
        expect(hOff.deps.createCharacter.mock.calls[0][0].connectToWorld).toBe(false);
        expect(hOff.deps.createCharacter.mock.calls[0][0].scenario).toBeNull();
        expect(hOff.deps.createPlayerCard.mock.calls[0][0].scenario).toBeNull();
    });
});

describe('Create Adventure routing, call estimates, and world-context isolation', () => {
    const profiles = [
        { id: 'prof-lore', name: 'Fast Lore', provider: 'openai', config: { model: 'gpt-4o-mini' }, revision: 1 },
        { id: 'prof-story', name: 'Narrator Copy', provider: 'openai', config: { model: 'gpt-narrator' }, revision: 1 },
    ];
    const narrator = { available: true, provider: 'openai', model: 'gpt-narrator', label: 'Narrator (gpt-narrator)' };
    const savedSettings = {
        routerConnectionSource: 'profile',
        routerConnectionProfileId: 'prof-lore',
        connectionSource: 'default',
        connectionProfileId: '',
        characterCreationConnectionSource: 'profile',
        characterCreationConnectionProfileId: 'prof-lore',
    };

    it('resolves defaults, Scenario inheritance, run-only overrides, shared Narrator warnings, and unavailable profiles without substituting Narrator', () => {
        const defaultRes = resolveAdventureStageConnections({
            worldChoice: 'agent:lorebook',
            scenarioChoice: 'same:world',
            savedSettings,
            profiles,
            narrator,
            enabledStages: { import: false, world: true, scenario: true, character: true, opening: true },
        });
        expect(defaultRes.canLaunch).toBe(true);
        expect(defaultRes.stages.world.profileName).toBe('Fast Lore');
        expect(defaultRes.stages.scenario.profileName).toBe('Fast Lore');
        expect(defaultRes.sharedNarratorStages).toHaveLength(0);

        // Switch World to Narrator -> Scenario inherits Narrator and flags shared Narrator warning
        const sharedRes = resolveAdventureStageConnections({
            worldChoice: 'narrator',
            scenarioChoice: 'same:world',
            savedSettings,
            profiles,
            narrator,
            enabledStages: { import: false, world: true, scenario: true, character: true, opening: true },
        });
        expect(sharedRes.stages.world.usesNarratorModel).toBe(true);
        expect(sharedRes.stages.scenario.usesNarratorModel).toBe(true);
        expect(sharedRes.sharedNarratorStages.map(s => s.key)).toEqual(['world', 'scenario']);

        // Unavailable saved profile blocks launch and NEVER substitutes Narrator
        const missingRes = resolveAdventureStageConnections({
            worldChoice: 'profile:deleted-profile-99',
            scenarioChoice: 'same:world',
            savedSettings,
            profiles,
            narrator,
            enabledStages: { import: false, world: true, scenario: true, character: true, opening: true },
        });
        expect(missingRes.canLaunch).toBe(false);
        expect(missingRes.unavailableStages.map(s => s.key)).toEqual(['world', 'scenario']);
        expect(missingRes.stages.world.error).toContain('deleted-profile-99');
        expect(missingRes.stages.world.connectionSettings).toBeNull();
    });

    it('computes accurate pre-launch model call estimates for default, zero-count, large-count, and import runs', () => {
        const def = estimateAdventureModelCalls({ counts: { LOC: 4, FAC: 2, NPC: 6 } });
        expect(def.total).toBe(9);
        expect(def.breakdown.economy).toBe(1);
        expect(def.uncertain).toBe(false);

        const zero = estimateAdventureModelCalls({ counts: { LOC: 0, FAC: 0, NPC: 0 } });
        expect(zero.total).toBe(5);
        expect(zero.breakdown.entities).toBe(0);
        expect(zero.breakdown.integration).toBe(0);
        expect(zero.breakdown.economy).toBe(1);

        const large = estimateAdventureModelCalls({ counts: { LOC: 12, FAC: 2, NPC: 14 } });
        expect(large.breakdown.locBatches).toBe(2);
        expect(large.breakdown.npcBatches).toBe(3);
        expect(large.total).toBe(2 + 1 + 3 + 1 + 1 + 1 + 2 + 1);

        const withImport = estimateAdventureModelCalls({
            importInput: { source: 'A sprawling frontier world.' },
            counts: { LOC: 0, FAC: 0, NPC: 0 },
        });
        expect(withImport.breakdown.import).toBe(1);
        expect(withImport.total).toBe(6);
        expect(withImport.uncertain).toBe(true);
    });

    it('replaces character rules and expands only authored placeholders in custom mode', () => {
        Object.assign(creationOverrides, { customCreationEnabled: true, creationRealistic: 'Use {{gearTier}} equipment',
            creationMechanics: 'Choose a trade for {{name}}', creationHorror: 'Ghosts' });
        try {
            const { prompt } = buildCharacterGenerationPrompt({ genre: 'realistic', level: 4, nameVal: 'Ada {{level}}',
                classRaw: '__random__', gearTier: 'mundane', instantActionInstructions: 'A sailor',
                worldContext: 'At sea' });
            expect(prompt).toContain('Choose a trade for Ada {{level}}');
            expect(prompt).toContain('Use mundane equipment');
            expect(prompt).toContain('A sailor');
            expect(prompt).toContain('At sea');
            expect(prompt).toContain('CHARACTER, INVENTORY');
            expect(prompt).not.toMatch(/Class:|Level:|Hit Dice|D&D|Firearms|Fighter|Ghosts|XP_TABLE|BAB/);
        } finally {
            for (const key of Object.keys(creationOverrides)) delete creationOverrides[key];
        }
    });

    it('sets cumulative starting XP in the shared Character Creator and Quick Start prompt', () => {
        const { prompt } = buildCharacterGenerationPrompt({ genre: 'fantasy', classRaw: 'Ranger', level: 4 });
        expect(prompt).toContain(formatXpTablePromptBlock());
        expect(prompt).toContain('XP is cumulative across levels');
        expect(prompt).toContain('set current XP to XP_TABLE[N]');
        expect(prompt).toContain('Level: 4 | XP: 2,700/6,500');
        expect(prompt).toContain('Put this line immediately below the player’s HP header');
        expect(prompt).not.toContain('[XP]');
    });

    it('keeps world context strictly separate so world text cannot override character levels or explicit Initial Setup', () => {
        const { prompt } = buildCharacterGenerationPrompt({
            genre: 'fantasy',
            classRaw: 'Ranger',
            level: 1,
            gearTier: 'auto',
            instantActionInstructions: '',
            worldContext: 'The 15th-level archmage rules Level 12 dungeons beneath Blackwater.',
        });

        expect(prompt).toContain('STARTING LEVEL: 1 (mandatory — the character MUST be exactly Level 1');
        expect(prompt).toContain('HD = character level');
        expect(prompt).toContain('dX (1/1)');
        expect(prompt).toContain('WORLD & SCENARIO CONTEXT');
        expect(prompt).toContain('never override the starting level'.toLowerCase().replace('never', 'NEVER'));

        // Explicit Initial Setup still overrides level as designed
        const explicit = buildCharacterGenerationPrompt({
            genre: 'fantasy',
            classRaw: 'Ranger',
            level: 1,
            gearTier: 'auto',
            instantActionInstructions: 'Level 5 veteran scout',
            worldContext: 'Level 18 dragon citadel.',
        });
        expect(explicit.prompt).toContain('STARTING LEVEL: 5');
        expect(explicit.prompt).toContain('HD = character level');
        expect(explicit.prompt).toContain('dX (5/5)');

        const noLevelPrompt = buildCharacterGenerationPrompt({
            genre: 'fantasy',
            classRaw: 'Ranger',
            level: null,
            gearTier: 'auto',
        }).prompt;
        expect(noLevelPrompt).not.toContain('HD = character level');
    });

    it('builds bounded character world context and one-time opening instructions', () => {
        const worldCtx = buildCharacterWorldContext({
            scenario: { title: 'Blackwater', scenario: 'Ore shipments have vanished.' },
            openingLoreEntries: [{ id: 'LOC:1', category: 'LOC', path: 'Blackwater', body: 'Mining town.' }],
        });
        expect(worldCtx).toContain('Blackwater');
        expect(worldCtx).toContain('[LOC:1]');

        const opening = buildWizardOpeningInstruction({
            scenario: { title: 'Blackwater', scenario: 'Ore shipments have vanished.' },
            characterName: 'Talia',
            playerBio: 'A seasoned scout.',
            openingLoreEntries: [{ id: 'LOC:1', category: 'LOC', path: 'Blackwater', body: 'Mining town.' }],
            openingInstructions: 'Start at dusk.',
        });
        expect(opening).toContain('OPENING SCENARIO');
        expect(opening).toContain('Talia');
        expect(opening).toContain('first encounter with the world, even if their character grew up here');
        expect(opening).toContain('one immediate event, encounter, or opportunity');
        expect(opening).toContain('OPENING LORE (narrator reference)');
        expect(opening).toContain('[LOC:1]');
        expect(opening).toContain('preserve hidden motives, secrets');
        expect(opening).toContain('Start at dusk.');
        expect(opening).not.toContain('Who You Are');
        expect(opening).not.toContain('What You Know');
        expect(opening).not.toContain('unexplained insider shorthand');
        expect(new TextEncoder().encode(opening).length).toBeLessThanOrEqual(24 * 1024);

        const connectedOpening = buildWizardOpeningInstruction({
            scenario: { title: 'Blackwater', scenario: 'Ore shipments have vanished.' },
            characterName: 'Talia',
            playerBio: 'A seasoned scout.',
            connectToWorld: true,
            openingLoreEntries: [{ id: 'LOC:1', category: 'LOC', path: 'Blackwater', body: 'Mining town.' }],
            openingInstructions: 'Start at dusk.',
        });
        expect(connectedOpening).toContain('The character is a local, but the player is seeing this setting for the first time.');
        expect(connectedOpening).toContain('unexplained insider shorthand');
        expect(connectedOpening).toContain('**Who You Are** (3 bullets max):');
        expect(connectedOpening).toContain('**Role:**');
        expect(connectedOpening).toContain('**Standing:**');
        expect(connectedOpening).toContain('**Current Hook:**');
        expect(connectedOpening).toContain('**What You Know** (3–5 bullets max):');
    });

    it('supports world-only runs when createCharacter is false, skipping scenario, character, and opening while injecting [TIME]', async () => {
        const h = makeHarness({
            generateEconomyAnchor: vi.fn(),
            saveEconomyAnchor: vi.fn(),
        });
        const result = await h.coordinator.runFull({
            genre: 'fantasy',
            premise: 'Borderland duchy',
            counts: { LOC: 4, FAC: 2, NPC: 6 },
            createCharacter: false,
        });

        expect(result.ok).toBe(true);
        expect(result.completed).toBe(true);
        expect(result.worldOnly).toBe(true);
        expect(h.calls).toEqual([
            'time:seed',
            'entities:LOC:4',
            'entities:FAC:2',
            'entities:NPC:6',
            'integration:12',
        ]);
        expect(h.deps.ensureInitialTime).toHaveBeenCalledWith({ chatId: 'chat-1' });
        expect(h.deps.generateScenario).not.toHaveBeenCalled();
        expect(h.deps.createCharacter).not.toHaveBeenCalled();
        expect(h.deps.createPlayerCard).not.toHaveBeenCalled();
        expect(h.deps.startOpening).not.toHaveBeenCalled();
        expect(result.state.openingDone).toBe(false);

        const worldOnlyEst = estimateAdventureModelCalls({
            counts: { LOC: 4, FAC: 2, NPC: 6 },
            includeCharacter: false,
        });
        expect(worldOnlyEst.total).toBe(5);
        expect(worldOnlyEst.breakdown.economy).toBe(1);
        expect(worldOnlyEst.breakdown.scenario).toBe(0);
        expect(worldOnlyEst.breakdown.character).toBe(0);
        expect(worldOnlyEst.breakdown.opening).toBe(0);
    });

    it('runs Economy Anchor after Stage 4 and commits before createCharacter === false early exit', async () => {
        const anchor = 'Currency: 1 Silver Mark ≈ $10 USD (10 Bits = 1 Mark)\nBenchmarks: Meal 1 Mark | Labor 8 Marks/day | Sword 40 Marks | Cottage 2,500 Marks\nTrade Rule: Scale prices proportionally; used goods sell at 30–50%; scarce/illegal 2–3×.';
        const saveEconomyAnchor = vi.fn(async ({ economyAnchor }) => {
            h.calls.push(`economy:save:${economyAnchor.slice(0, 8)}`);
        });
        const h = makeHarness({
            generateEconomyAnchor: vi.fn(async () => {
                h.calls.push('economy:gen');
                return anchor;
            }),
            saveEconomyAnchor,
        });
        const result = await h.coordinator.runFull({
            genre: 'fantasy',
            premise: 'Borderland duchy',
            counts: { LOC: 1, FAC: 1, NPC: 0 },
            createCharacter: false,
        });

        expect(result.ok).toBe(true);
        expect(result.worldOnly).toBe(true);
        expect(h.calls).toEqual([
            'time:seed',
            'entities:LOC:1',
            'entities:FAC:1',
            'integration:2',
            'economy:gen',
            'economy:save:Currency',
        ]);
        expect(saveEconomyAnchor).toHaveBeenCalledWith({ chatId: 'chat-1', economyAnchor: anchor, economySchema: null });
        expect(result.state.economyDone).toBe(true);
        expect(result.state.economyAnchor).toBe(anchor);
    });

    it('runs Economy Anchor even when Stage 3/4 are skipped (Stage 2 World Import only) and passes it unconditionally when connectToWorld is false', async () => {
        const anchor = 'Currency: 1 Credit ≈ $1 USD\nBenchmarks: Ration 8 Cr | Labor 90 Cr/day | Sidearm 450 Cr | Shuttle 90,000 Cr\nTrade Rule: Scale prices proportionally; used goods sell at 30–50%; scarce/illegal 2–3×.';
        const h = makeHarness({
            generateEconomyAnchor: vi.fn(async () => {
                h.calls.push('economy:gen');
                return anchor;
            }),
            saveEconomyAnchor: vi.fn(async () => {
                h.calls.push('economy:save');
            }),
        });
        const result = await h.coordinator.runFull({
            genre: 'scifi',
            premise: 'Belt mining syndicate',
            importInput: { source: 'Imported station lore.' },
            counts: { LOC: 0, FAC: 0, NPC: 0 },
            connectToWorld: false,
        });

        expect(result.completed).toBe(true);
        expect(h.calls).toEqual(['time:seed', 'import', 'economy:gen', 'economy:save', 'scenario', 'character:sheet', 'character:card', 'opening']);
        expect(h.deps.generateEntityBatch).not.toHaveBeenCalled();
        expect(h.deps.generateIntegration).not.toHaveBeenCalled();
        expect(h.deps.generateScenario.mock.calls[0][0].economyAnchor).toBe(anchor);
        expect(h.deps.createCharacter.mock.calls[0][0].connectToWorld).toBe(false);
        expect(h.deps.createCharacter.mock.calls[0][0].economyAnchor).toBe(anchor);
        expect(h.deps.startOpening.mock.calls[0][0].economyAnchor).toBe(anchor);

        const { prompt } = buildCharacterGenerationPrompt({
            genre: 'scifi',
            classRaw: 'Pilot',
            level: 1,
            gearTier: 'auto',
            worldContext: '',
            economyAnchor: anchor,
        });
        expect(prompt).toContain('--- ECONOMY ANCHOR (AUTHORITATIVE PRICING) ---');
        expect(prompt).toContain('1 Credit ≈ $1 USD');
        expect(prompt.indexOf('--- ECONOMY ANCHOR (AUTHORITATIVE PRICING) ---')).toBeGreaterThan(prompt.indexOf('--- REQUIREMENTS ---'));
        expect(prompt).not.toContain('WORLD & SCENARIO CONTEXT');

        const withAnchorOpening = buildWizardOpeningInstruction({
            scenario: { title: 'Ceres Dock', scenario: 'A freighter misses docking.' },
            characterName: 'Vex',
            economyAnchor: anchor,
        });
        expect(withAnchorOpening).toContain('ECONOMY ANCHOR (AUTHORITATIVE PRICING):');
        expect(withAnchorOpening).toContain('1 Credit ≈ $1 USD');

        const withoutAnchorOpening = buildWizardOpeningInstruction({
            scenario: { title: 'Ceres Dock', scenario: 'A freighter misses docking.' },
            characterName: 'Vex',
        });
        expect(withoutAnchorOpening).not.toContain('ECONOMY ANCHOR');
    });

    it('retries Economy Anchor once on transient failure and stops after second failure', async () => {
        const anchor = 'Currency: 1 Coin ≈ $20 USD\nBenchmarks: Meal 1 Coin | Labor 6 Coins/day | Blade 15 Coins | House 1,000 Coins\nTrade Rule: Scale prices proportionally; used goods sell at 30–50%; scarce/illegal 2–3×.';
        let attempts = 0;
        const saveRecover = vi.fn(async () => {});
        const hRecover = makeHarness({
            generateEconomyAnchor: vi.fn(async () => {
                attempts += 1;
                if (attempts === 1) throw new Error('Transient provider timeout');
                return anchor;
            }),
            saveEconomyAnchor: saveRecover,
        });
        const recovered = await hRecover.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 0, FAC: 0, NPC: 0 },
            createCharacter: false,
        });
        expect(recovered.completed).toBe(true);
        expect(attempts).toBe(2);
        expect(recovered.state.economyAnchor).toBe(anchor);
        expect(saveRecover).toHaveBeenCalledWith({
            chatId: 'chat-1',
            economyAnchor: anchor,
            economySchema: null,
        });

        const schema = {
            version: 1,
            tiers: [{ slot: 'high', name: 'Coin', unit: 'Coins', aliases: ['Coin'], emoji: '🪙', value: 1, prefix: false, tone: 'gold' }],
            usdPeg: '1 Coin ≈ $20 USD',
            benchmarks: 'Meal 1 Coin',
            tradeRule: 'Scale proportionally.',
        };
        const saveStructured = vi.fn(async () => {});
        const hStructured = makeHarness({
            generateEconomyAnchor: vi.fn(async () => ({ economyAnchor: anchor, economySchema: schema })),
            saveEconomyAnchor: saveStructured,
        });
        const structured = await hStructured.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 0, FAC: 0, NPC: 0 },
            createCharacter: false,
        });
        expect(structured.completed).toBe(true);
        expect(saveStructured).toHaveBeenCalledWith({
            chatId: 'chat-1',
            economyAnchor: anchor,
            economySchema: schema,
        });

        const hFail = makeHarness({
            generateEconomyAnchor: vi.fn(async () => {
                throw new Error('Persistent upstream failure');
            }),
        });
        const failed = await hFail.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 0, FAC: 0, NPC: 0 },
            createCharacter: false,
        });
        expect(failed.ok).toBe(false);
        expect(failed.failedStage.stage).toBe('economy');
        expect(hFail.deps.generateEconomyAnchor).toHaveBeenCalledTimes(2);
    });

    it('skips Economy Anchor generation and excludes its call estimate when economyAnchor toggle is false', async () => {
        const offEst = estimateAdventureModelCalls({
            counts: { LOC: 4, FAC: 2, NPC: 6 },
            includeEconomy: false,
        });
        expect(offEst.total).toBe(8);
        expect(offEst.breakdown.economy).toBe(0);

        const h = makeHarness({
            generateEconomyAnchor: vi.fn(),
            saveEconomyAnchor: vi.fn(),
        });
        const result = await h.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 0, FAC: 0, NPC: 0 },
            economyAnchor: false,
            createCharacter: false,
        });
        expect(result.completed).toBe(true);
        expect(result.state.economyDone).toBe(true);
        expect(result.state.economyAnchor).toBe('');
        expect(h.deps.generateEconomyAnchor).not.toHaveBeenCalled();
        expect(h.deps.saveEconomyAnchor).not.toHaveBeenCalled();
    });

    it('builds and injects the initial [TIME] seed block cleanly across empty, seed-only, and active memos', () => {
        expect(buildInitialTimeBlock({})).toBe('[TIME]\nLast Rest: N/A\nCurrent Time: 08:00 AM, Day 1\n[/TIME]');
        expect(buildInitialTimeBlock({ useDdMmYyFormat: true, use24hTime: true, initialDate: '15/03/1492', initialTime: '19:30' }))
            .toBe('[TIME]\nLast Rest: N/A\nCurrent Time: 19:30, 15 Mar 1492\n[/TIME]');

        // Empty memo receives [TIME]
        const seeded = injectInitialTimeBlock('', { use24hTime: true, initialTime: '06:00' });
        expect(seeded).toBe('[TIME]\nLast Rest: N/A\nCurrent Time: 06:00, Day 1\n[/TIME]');

        // [TIME]-only onboarding seed refreshes when scheduler changes
        const refreshed = injectInitialTimeBlock(seeded, { useDdMmYyFormat: true, initialDate: '01/05/2030', initialTime: '09:15 AM' });
        expect(refreshed).toBe('[TIME]\nLast Rest: N/A\nCurrent Time: 09:15 AM, 01 May 2030\n[/TIME]');

        // Non-empty memo without [TIME] gets [TIME] prepended
        const prepended = injectInitialTimeBlock('[CHARACTER]\nName: Aria\n[/CHARACTER]', {});
        expect(prepended).toBe('[TIME]\nLast Rest: N/A\nCurrent Time: 08:00 AM, Day 1\n[/TIME]\n\n[CHARACTER]\nName: Aria\n[/CHARACTER]');

        // Active campaign memo with existing [TIME] is preserved unchanged
        const active = '[TIME]\nLast Rest: 06:00 AM, Day 2\nCurrent Time: 02:00 PM, Day 2\n[/TIME]\n\n[CHARACTER]\nName: Aria\n[/CHARACTER]';
        expect(injectInitialTimeBlock(active, {})).toBe(active);
    });

    it('resetWorldMapLocations clears LOC progress so Generate World Map Only regenerates instead of returning immediately', async () => {
        const h = makeHarness();
        const first = await h.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 2, FAC: 0, NPC: 0 },
            worldMapTierPlan: { t1Count: 1, t2PerT1: 1 },
            economyAnchor: false,
            createCharacter: false,
        });
        expect(first.completed).toBe(true);
        expect(first.state.generatedCounts.LOC).toBe(2);
        expect(first.state.entitiesDone).toBe(true);
        expect(h.deps.generateEntityBatch).toHaveBeenCalledTimes(2);

        h.coordinator.resetWorldMapLocations();
        const afterReset = h.coordinator.getState();
        expect(afterReset.generatedCounts.LOC).toBe(0);
        expect(afterReset.generatedEntities).toHaveLength(0);
        expect(afterReset.entitiesDone).toBe(false);

        const second = await h.coordinator.runFull({
            genre: 'fantasy',
            counts: { LOC: 2, FAC: 0, NPC: 0 },
            worldMapTierPlan: { t1Count: 1, t2PerT1: 1 },
            economyAnchor: false,
            createCharacter: false,
        });
        expect(second.completed).toBe(true);
        expect(second.state.generatedCounts.LOC).toBe(2);
        expect(h.deps.generateEntityBatch).toHaveBeenCalledTimes(4);
    });

    it('keeps Fill for Me in adventure setup and moves the tier limits to Create a World', async () => {
        const { readFileSync } = await import('node:fs');
        const { ADVENTURE_WORLD_TIER_LIMITS } = await import('../adventure-wizard-prompts.js');
        expect(ADVENTURE_WORLD_TIER_LIMITS).toEqual({ MAX_T1: 4, MAX_T2_PER_T1: 3 });

        const renderer = readFileSync(new URL('../renderer.js', import.meta.url), 'utf8');
        expect(renderer).toContain('id="rt-aw-fill-me"');
        expect(renderer).toContain('id="rt-aw-fill-me-instructions"');
        expect(renderer).toContain('id="rt-aw-fill-page"');
        expect(renderer).toContain('id="rt-aw-reset-all"');
        expect(renderer.indexOf('id="rt-aw-fill-me"')).toBeLessThan(renderer.indexOf('id="rt-aw-fill-me-instructions"'));
        expect(renderer.indexOf('id="rt-aw-fill-me-instructions"')).toBeLessThan(renderer.indexOf('id="rt-aw-fill-page"'));
        expect(renderer.indexOf('id="rt-aw-fill-page"')).toBeLessThan(renderer.indexOf('id="rt-aw-reset-all"'));
        expect(renderer).toContain('id="rt-aw-autofill-prompt"');
        expect(renderer).toContain('id="rt-aw-autofill-instructions"');
        expect(renderer).toContain('id="rt-aw-autofill-run"');
        expect(renderer).toContain('Fill All for Me');
        expect(renderer).toContain('id="rt-aw-autofill-run-page"');
        expect(renderer.indexOf('id="rt-aw-autofill-run"')).toBeLessThan(renderer.indexOf('id="rt-aw-autofill-run-page"'));
        expect(renderer).toContain('id="rt-aw-world"');
        expect(renderer).toContain('id="rt-aw-create-world"');
        expect(renderer).not.toContain('data-aw-pane="worldmap"');
        expect(renderer).not.toContain('id="rt-aw-count-loc"');
        const creator = readFileSync(new URL('../../../multihog/world-packages.js', import.meta.url), 'utf8');
        expect(creator).toMatch(/data-regions[^>]*max="4"/);
        expect(creator).toMatch(/data-sites[^>]*max="3"/);
    });
});

describe('saved-library adventure launch', () => {
    it('installs once on explicit launch and leaves opening narration as a separate checkpoint', async () => {
        const h = makeHarness({ prepareLibraryWorld: vi.fn(async () => {}) });
        const config = { genre: 'fantasy', counts: { LOC: 0, FAC: 0, NPC: 0 },
            libraryWorld: { worldId: 'world-a', revision: 2 }, deferOpening: true };
        const launched = await h.coordinator.runFull(config);
        expect(launched.paused).toBe(true);
        expect(launched.state.phase).toBe('checkpoint-character');
        expect(h.deps.prepareLibraryWorld).toHaveBeenCalledTimes(1);
        expect(h.deps.startOpening).not.toHaveBeenCalled();
        const opened = await h.coordinator.continueFromCheckpoint(config);
        expect(opened.completed).toBe(true);
        expect(h.deps.prepareLibraryWorld).toHaveBeenCalledTimes(1);
        expect(h.deps.startOpening).toHaveBeenCalledTimes(1);
    });

    it('rejects a session that does not match the launched world chat', async () => {
        const h = makeHarness({
            prepareLibraryWorld: vi.fn(async () => ({ chatId: 'world-chat' })),
            ensureSession: vi.fn(async () => ({ chatId: 'other-chat', assertCurrent: vi.fn() })),
        });
        const result = await h.coordinator.runFull({ genre: 'fantasy', counts: { LOC: 0, FAC: 0, NPC: 0 },
            libraryWorld: { worldId: 'world-a', revision: 2 }, deferOpening: true, createCharacter: false, economyAnchor: false });
        expect(result.ok).toBe(false);
        expect(result.error).toMatchObject({ code: 'CHAT_CHANGED' });
        expect(h.deps.ensureSession).toHaveBeenCalledWith(expect.objectContaining({ expectedChatId: 'world-chat' }));
        expect(h.deps.ensureInitialTime).not.toHaveBeenCalled();
    });

    it('does not start session setup when saved-world preparation is cancelled', async () => {
        let releasePreparation;
        const h = makeHarness({
            prepareLibraryWorld: vi.fn(() => new Promise(resolve => { releasePreparation = resolve; })),
        });
        const running = h.coordinator.runFull({ genre: 'fantasy', counts: { LOC: 0, FAC: 0, NPC: 0 },
            libraryWorld: { worldId: 'world-a', revision: 2 }, deferOpening: true });
        await vi.waitFor(() => expect(h.deps.prepareLibraryWorld).toHaveBeenCalledTimes(1));
        h.coordinator.cancel();
        releasePreparation();
        const result = await running;
        expect(result.cancelled).toBe(true);
        expect(h.deps.ensureSession).not.toHaveBeenCalled();
    });

    it('reset clears the installed chat, scope, session and checkpoint state', async () => {
        const h = makeHarness({ prepareLibraryWorld: vi.fn(async () => {}) });
        const config = { genre: 'fantasy', counts: { LOC: 0, FAC: 0, NPC: 0 },
            libraryWorld: { worldId: 'world-a', revision: 2 }, deferOpening: true };
        await h.coordinator.runFull(config);
        expect(h.coordinator.getState()).toEqual(expect.objectContaining({ chatId: 'chat-1', scopeId: 'scope-1', phase: 'checkpoint-character' }));
        expect(h.coordinator.reset()).toBe(true);
        expect(h.coordinator.getState()).toEqual(expect.objectContaining({
            chatId: null, scopeId: null, phase: 'idle', scenario: null, character: null, openingDone: false,
        }));
        await h.coordinator.runFull(config);
        expect(h.deps.prepareLibraryWorld).toHaveBeenCalledTimes(2);
        expect(h.deps.ensureSession).toHaveBeenCalledTimes(2);
    });
});
