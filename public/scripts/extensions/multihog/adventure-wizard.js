import { refreshManagedMain } from '../../multihog/main-prompt-runtime.js';
import { refreshPromptConfigurationViews } from '../../multihog/prompt-configuration-views.js';
import { readCreatorPreferences, readCharacterCreationMemo, readCharacterCreationConfiguration } from '../../multihog/character-creator-state.js';
import { saveCharacterCreatorValues } from '../../multihog/character-creator-editor.js';
import { ensureCharacterSetupSession } from '../../multihog/character-setup-client.js';
import { formatFriendlyWorldLabel, getSelectedSavedWorld, setSelectedSavedWorld } from '../../multihog/selected-world-state.js';
import { refreshAgentManifestNow } from '../../multihog/agent-view-refresh.js';
import { captureLorebookTask } from '../../multihog/lorebook-actions.js';
import { attachCardArtwork, createWorldImportControls, executeWorldImport } from '../../multihog/world-import-client.js';
import {
    WIZARD_CONNECTION_GLOBAL_FIELDS,
    buildCharacterWorldContext,
    buildWizardOpeningInstruction,
    commitAdventureEntityBatch,
    commitAdventureIntegrationBatch,
    estimateAdventureModelCalls,
    generateAdventureAutofill,
    generateAdventureEconomyAnchor,
    generateAdventureEntityBatch,
    generateAdventureIntegration,
    generateAdventureScenario,
    injectInitialTimeBlock,
    inspectAdventureScopeState,
    loadAdventureWizardProfiles,
    planAdventureWorldRoutes,
    revealAdventureInitialWorld,
    readAdventureLoreEntries,
    readLiveNarratorConnectionInfo,
    resolveAdventureStageConnections,
} from '../../multihog/adventure-wizard-client.js';
import { getChatIdentity } from '../../chat-state-client.js';
import { startOpeningNarrative } from '../../chat-submission-service.js';
import { isServerGenerationFailureHandled } from '../../multihog/generation-failure.js';
import { CALENDAR_FIELDS } from '../../multihog/calendar-configuration-contract.js';
import { refreshCalendarConfiguration } from '../../multihog/calendar-configuration.js';
import { readOnboardingDraft, patchOnboardingDraft, clearOnboardingDraft } from '../../multihog/onboarding-draft-state.js';
import { syncEconomyAnchorView } from '../../multihog/economy-anchor-editor.js';
import { readStateComponent, commitCampaignValues, flushStateSaves } from './src/state/sqlite-state-store.js';
import { pickGenreCharacterName } from './src/state/character-names.js';
import {
    buildInstantActionPromptSection,
    normalizeInstantActionInstructions,
    resolveInstantActionPlayerCardWords,
    resolveInstantActionStartingLevel,
} from './src/state/instant-action-instructions.js';
import { createAdventureWizardCoordinator } from './src/state/adventure-wizard-coordinator.js';
import { applyWorldCreationLock, neutralizeWorldCreationInputs } from './src/state/world-creation-lock.js';
import { ADVENTURE_DEFAULT_COUNTS } from './adventure-wizard-prompts.js';
import {
    addPlayerCardToLorebookAgent,
    generatePersonaBio,
    generateQuickStartCharacter,
    getArchetypesForGenre,
} from './character-creator.js';
import { escapeHtml } from './memo-processor.js';

function secureRandom() {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / (0xFFFFFFFF + 1);
}

function pickRandomArchetype(list) {
    if (!list.length) return 'Fighter';
    const idx = Math.floor(secureRandom() * list.length);
    return list[idx] || list[0];
}

function formatElapsed(ms) {
    const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function clampCount(raw) {
    const n = Number.parseInt(String(raw ?? '0'), 10);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(20, n));
}

function populateArchetypeSelect(select, genre) {
    if (!select) return;
    const prev = select.value;
    select.innerHTML = '';
    const auto = document.createElement('option');
    auto.value = '__random__';
    auto.textContent = '✨ Random archetype';
    select.appendChild(auto);
    const none = document.createElement('option');
    none.value = '__none__';
    none.textContent = 'None (freeform)';
    select.appendChild(none);
    for (const cls of getArchetypesForGenre(genre)) {
        const opt = document.createElement('option');
        opt.value = cls;
        opt.textContent = cls;
        select.appendChild(opt);
    }
    if ([...select.options].some(o => o.value === prev)) select.value = prev;
    else select.value = '__random__';
}

function buildLiveCoordinator(rootEl, onStateChange) {
    let adventureWorldLauncher = null;
    return createAdventureWizardCoordinator({
        ensureSession: ({ genre, prepare, expectedChatId }) => ensureCharacterSetupSession({ genre, prepare, expectedChatId }),
        prepareLibraryWorld: async (world, signal) => {
            const { characters, this_chid } = await import('../../script.js');
            let avatar = characters[this_chid]?.avatar || '';
            if (!avatar) {
                const { ensureDefaultNarratorCard } = await import('./src/ui/game-master-card.js');
                avatar = await ensureDefaultNarratorCard(signal);
            }
            if (!avatar) throw new Error('Choose a Narrator before launching the adventure.');
            let title = world.title;
            if (!title) {
                const { previewSavedWorld } = await import('../../multihog/world-library-client.js');
                title = (await previewSavedWorld(world.worldId, world.revision, { signal })).package.title;
            }
            const { createAdventureWorldLauncher } = await import('../../multihog/adventure-world-launch.js');
            adventureWorldLauncher ??= createAdventureWorldLauncher();
            try {
                const launched = await adventureWorldLauncher.launch({
                    worldId: world.worldId, revision: world.revision, name: `${title} Adventure`,
                    ownerKey: avatar.replace(/\.png$/i, ''), avatar, signal,
                });
                patchOnboardingDraft('adventureWizard', { chatId: launched.chatId, launchedChatId: '' });
                return launched;
            } catch (error) {
                if (error?.launched?.chatId) patchOnboardingDraft('adventureWizard', { launchedChatId: error.launched.chatId });
                throw error;
            }
        },
        flushState: () => flushStateSaves(),
        applyConfiguration: async () => {
            await refreshManagedMain();
            refreshPromptConfigurationViews(document);
        },
        saveGenre: genre => saveCharacterCreatorValues(rootEl || {}, { onboardingGenre: genre }),
        ensureInitialTime: async ({ chatId }) => {
            if (!chatId) return;
            const scheduler = readStateComponent('scheduler', { chatId, fields: CALENDAR_FIELDS }).value || {};
            const tracker = readStateComponent('tracker', { chatId, fields: ['currentMemo'] });
            const currentMemo = tracker.value?.currentMemo || '';
            const nextMemo = injectInitialTimeBlock(currentMemo, scheduler);
            if (nextMemo === currentMemo) return;
            await commitCampaignValues(
                { currentMemo: nextMemo },
                { component: 'tracker', chatId: tracker.scopeId, expectedRevision: tracker.revision },
            );
        },
        readScopeState: () => inspectAdventureScopeState(),
        readLoreEntries: ids => readAdventureLoreEntries(ids),
        runWorldImport: async (input, { connectionSettings, targetChatId, stopSignal }) => {
            const task = captureLorebookTask({ label: 'Create Adventure Import', notifyError: () => {} });
            return executeWorldImport(input, { task, connectionSettings, targetChatId, stopSignal });
        },
        generateEntityBatch: opts => generateAdventureEntityBatch(opts),
        commitEntities: opts => commitAdventureEntityBatch(opts),
        planWorldRoutes: opts => planAdventureWorldRoutes(opts),
        revealInitialWorld: opts => revealAdventureInitialWorld(opts),
        generateIntegration: opts => generateAdventureIntegration(opts),
        commitIntegration: opts => commitAdventureIntegrationBatch(opts),
        generateEconomyAnchor: opts => generateAdventureEconomyAnchor(opts),
        saveEconomyAnchor: async ({ chatId, economyAnchor, economySchema = null }) => {
            if (!chatId) return;
            const cfg = readStateComponent('campaign-config', { chatId, fields: ['economyAnchor', 'economySchema'] });
            await commitCampaignValues(
                { economyAnchor, economySchema },
                { component: 'campaign-config', chatId: cfg.scopeId || chatId, expectedRevision: cfg.revision },
            );
            await refreshManagedMain();
            refreshPromptConfigurationViews(document);
            syncEconomyAnchorView();
            const trackerView = await import('../../multihog/tracker-view.js');
            trackerView.refreshRenderedView?.();
        },
        generateScenario: opts => generateAdventureScenario(opts),
        rollArchetype: genre => readCharacterCreationConfiguration().customCreationEnabled ? '__random__' : pickRandomArchetype(getArchetypesForGenre(genre)),
        createCharacter: async ({ session, genre, character, connectToWorld, economyAnchor, scenario, openingLoreEntries, connectionSettings }) => {
            const prefs = readCreatorPreferences([
                'onboardingLevel', 'onboardingGearTier', 'onboardingPersonaWords', 'onboardingPersonaWordsCustom',
            ]);
            const levelSel = character.level ?? prefs.onboardingLevel ?? '1';
            const noLevel = levelSel === 'none';
            const level = noLevel
                ? null
                : (character.randomLevel
                    ? resolveInstantActionStartingLevel({ noLevel: false, randomLevel: true, random: secureRandom })
                    : Math.max(1, Math.min(20, Number.parseInt(String(levelSel), 10) || 1)));
            const gearTier = character.gearTier || prefs.onboardingGearTier || 'auto';
            const wordCount = resolveInstantActionPlayerCardWords(
                character.personaWords || prefs.onboardingPersonaWords || '150',
                character.personaWordsCustom ?? prefs.onboardingPersonaWordsCustom,
            );
            const instantActionInstructions = normalizeInstantActionInstructions(character.instructions || '');
            const worldContext = connectToWorld
                ? buildCharacterWorldContext({ scenario, openingLoreEntries })
                : '';

            const { charName } = await generateQuickStartCharacter({
                session,
                genre,
                className: character.className,
                level,
                gearTier,
                nameVal: character.nameVal || '',
                instantActionInstructions,
                worldContext,
                economyAnchor,
                connectionSettings,
            });
            const memo = readCharacterCreationMemo(session.chatId);
            return { charName, wordCount, memo };
        },
        createPlayerCard: async ({ charName, wordCount, character, connectToWorld, scenario, openingLoreEntries, connectionSettings, signal }) => {
            const instantActionInstructions = normalizeInstantActionInstructions(character.instructions || '');
            const worldContext = connectToWorld
                ? buildCharacterWorldContext({ scenario, openingLoreEntries })
                : '';
            return generatePersonaBio(
                charName,
                wordCount,
                buildInstantActionPromptSection(instantActionInstructions),
                { worldContext, connectionSettings, signal, throwOnError: true },
            );
        },
        commitPlayerCard: (charName, bio, wordCount) => addPlayerCardToLorebookAgent(charName, bio, wordCount),
        startOpening: async ({ targetChatId, scenario, character, connectToWorld, economyAnchor, openingLoreEntries, openingInstructions, signal }) => {
            const instruction = buildWizardOpeningInstruction({
                scenario,
                characterName: character?.charName || '',
                characterMemo: character?.memo || '',
                playerBio: character?.bio || '',
                connectToWorld: connectToWorld === true,
                economyAnchor,
                openingLoreEntries,
                openingInstructions,
            });
            await startOpeningNarrative({
                instruction,
                source: 'adventure-wizard-opening',
                signal,
                targetChatId,
                allowLegacyGreeting: false,
            });
        },
        refreshManifest: () => refreshAgentManifestNow(),
        onStateChange,
    });
}

/**
 * Bind Create Adventure wizard controls inside the onboarding panel.
 * Keeps temporary wizard state in memory for the current panel lifetime.
 * @param {HTMLElement} rootEl
 */
export function bindAdventureWizardEvents(rootEl) {
    if (!rootEl) return;
    const section = /** @type {HTMLElement|null} */ (rootEl.querySelector('#rt-adventure-wizard'));
    if (!section || /** @type {any} */ (section)._awBound) return;
    /** @type {any} */ (section)._awBound = true;

    const toggleBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-toggle'));
    const bodyEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-body'));
    const tabButtons = [...section.querySelectorAll('.rt-aw-tab-btn')];
    const panes = [...section.querySelectorAll('.rt-aw-pane')];

    // Auto-fill controls
    const fillMeBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-fill-me'));
    const fillMeInstructionsBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-fill-me-instructions'));
    const fillPageBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-fill-page'));
    const resetAllBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-reset-all'));
    const autofillPromptEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-autofill-prompt'));
    const autofillInstructionsInput = /** @type {HTMLTextAreaElement|null} */ (section.querySelector('#rt-aw-autofill-instructions'));
    const autofillRunBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-autofill-run'));
    const autofillRunPageBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-autofill-run-page'));
    const autofillCancelPromptBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-autofill-cancel-prompt'));
    const startTimeInput = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-start-time'));
    const clockSegEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-clock-seg'));

    const picker = rootEl.querySelector('#rt-aw-world') || section.querySelector('#rt-aw-world');
    const createWorldBtn = rootEl.querySelector('#rt-aw-create-world') || section.querySelector('#rt-aw-create-world');
    const clearWorldBtn = rootEl.querySelector('[data-world="clear"]') || section.querySelector('[data-world="clear"]');
    const simulateWorldBtn = rootEl.querySelector('[data-world="simulate"]') || section.querySelector('[data-world="simulate"]');
    const openWorldBtn = rootEl.querySelector('[data-world="open"]') || section.querySelector('[data-world="open"]');
    const campaigns = new Map();
    let worldSelection = null, worldListSerial = 0, worldListController = null, worldPreviewSerial = 0, worldPreviewController = null;
    let worldPreviewHost = rootEl.querySelector('#rt-aw-world-preview') || section.querySelector('#rt-aw-world-preview');
    if (picker && !worldPreviewHost) {
        worldPreviewHost = document.createElement('div');
        worldPreviewHost.id = 'rt-aw-world-preview';
        worldPreviewHost.className = 'rt-aw-world-preview';
        const worldChoice = section.querySelector('.rt-aw-world-choice');
        (worldChoice || picker).insertAdjacentElement('afterend', worldPreviewHost);
    }
    function syncSharedWorldTarget() {
        setSelectedSavedWorld(worldSelection);
        if (clearWorldBtn) clearWorldBtn.hidden = !worldSelection;
        if (openWorldBtn) openWorldBtn.hidden = !worldSelection;
        for (const el of rootEl.querySelectorAll?.('[data-genre-picker]') || []) {
            el.hidden = Boolean(worldSelection);
            for (const control of el.querySelectorAll?.('button, select') || []) {
                control.disabled = Boolean(worldSelection);
            }
        }
        applyWorldCreationLock(rootEl, Boolean(worldSelection));
        const qsBegin = rootEl.querySelector('#rt-quickstart-begin');
        const qsRoll = rootEl.querySelector('#rt-quickstart-roll-name');
        const hasQsGenre = Boolean(rootEl.querySelector('.rt-quickstart-genre-btn.is-selected'));
        if (qsBegin && !qsBegin.classList.contains('is-busy')) qsBegin.disabled = !(worldSelection || hasQsGenre);
        if (qsRoll && !qsRoll.classList.contains('is-busy')) qsRoll.disabled = !(worldSelection || hasQsGenre);
        const label = worldSelection?.title || 'Saved world';
        for (const el of rootEl.querySelectorAll?.('[data-world-target-echo]') || []) {
            if (worldSelection) {
                el.hidden = false;
                el.textContent = el.dataset?.worldTargetEcho === 'adventure'
                    ? `Using saved world: ${label} (genre follows the world; world-creation options are taken away)`
                    : `Will launch in saved world: ${label} (genre follows the world)`;
            } else if (el.dataset?.worldTargetEcho === 'adventure') {
                el.hidden = false;
                el.textContent = 'Using a fresh world (choose a saved world above to reuse one).';
            } else {
                el.hidden = true;
                el.textContent = '';
            }
        }
        refreshMeta();
    }
    function paintWorldPreview(text = '') {
        if (worldPreviewHost) worldPreviewHost.textContent = text;
    }
    async function selectWorldDraft() {
        if (!picker || !section.isConnected) return;
        const world = campaigns.get(picker.value) || null;
        worldSelection = world ? { worldId: world.id, revision: Number(world.revision), title: world.title } : null;
        syncSharedWorldTarget();
        const requestedSelection = worldSelection;
        const serial = ++worldPreviewSerial;
        worldPreviewController?.abort();
        const previewController = new AbortController();
        worldPreviewController = previewController;
        const isActive = () => section.isConnected && !previewController.signal.aborted;
        if (!isActive()) return;
        if (!world) {
            paintWorldPreview('No saved world selected — options below start in a fresh world.');
            saveWizardDraft();
            return;
        }
        paintWorldPreview(`Loading ${world.title} (revision ${world.revision})…`);
        try {
            const { previewSavedWorld, isCurrentWorldPreview } = await import('../../multihog/world-library-client.js');
            const result = await previewSavedWorld(world.id, world.revision, { signal: previewController.signal });
            if (!isActive() || !isCurrentWorldPreview({ selection: requestedSelection, requestId: serial,
                currentSelection: worldSelection, currentRequestId: worldPreviewSerial })) return;
            const summary = result.package;
            const locations = Array.isArray(summary.locations) ? summary.locations.length : 0;
            const routes = Array.isArray(summary.geography?.routes) ? summary.geography.routes.length : 0;
            paintWorldPreview(`${summary.title} · ${locations} locations · ${routes} routes — read-only preview until you launch or simulate.`);
        } catch (error) {
            if (isActive() && serial === worldPreviewSerial) paintWorldPreview(error.message);
        }
        if (!isActive()
            || serial !== worldPreviewSerial
            || (requestedSelection?.worldId || '') !== (worldSelection?.worldId || '')
            || Number(requestedSelection?.revision || 0) !== Number(worldSelection?.revision || 0)) return;
        saveWizardDraft();
    }
    async function populateWorlds() {
        if (!picker || !section.isConnected) return;
        const serial = ++worldListSerial;
        const selectionSerial = worldPreviewSerial;
        worldListController?.abort();
        const controller = new AbortController();
        worldListController = controller;
        const isCurrent = () => serial === worldListSerial
            && !controller.signal.aborted
            && section.isConnected
            && selectionSerial === worldPreviewSerial;
        try {
            const { listSavedWorlds } = await import('../../multihog/world-library-client.js');
            const worlds = await listSavedWorlds({ signal: controller.signal });
            if (!isCurrent()) return;
            campaigns.clear();
            picker.replaceChildren(new Option('None (fresh world)', ''));
            for (const world of worlds) {
                campaigns.set(world.id, world);
                picker.add(new Option(formatFriendlyWorldLabel(world, worlds), world.id));
            }
            const preferred = getSelectedSavedWorld() || worldSelection;
            if (preferred && campaigns.has(preferred.worldId)) {
                const current = campaigns.get(preferred.worldId);
                worldSelection = { worldId: current.id, revision: Number(current.revision), title: current.title };
                picker.value = current.id;
            } else {
                worldSelection = null;
                picker.value = '';
            }
            syncSharedWorldTarget();
            paintWorldPreview(worldSelection ? `Selected “${worldSelection.title}”.` : 'No saved world selected — options below start in a fresh world.');
            saveWizardDraft();
        } catch (error) {
            if (isCurrent()) toastr.error(error.message);
        } finally {
            if (worldListController === controller) worldListController = null;
        }
    }
    function refreshWorlds() {
        if (picker) void populateWorlds();
    }
    picker?.addEventListener('change', () => { void selectWorldDraft(); });
    clearWorldBtn?.addEventListener('click', () => {
        if (!picker) return;
        picker.value = '';
        void selectWorldDraft();
    });
    createWorldBtn?.addEventListener('click', async () => {
        const { openWorldLibraryManager } = await import('../../multihog/world-library-manager.js');
        await openWorldLibraryManager({ mode: 'manage', onChanged: refreshWorlds });
        refreshWorlds();
    });
    simulateWorldBtn?.addEventListener('click', async () => {
        if (simulateWorldBtn.disabled) return;
        simulateWorldBtn.disabled = true;
        try {
            if (worldSelection?.worldId && Number.isInteger(worldSelection.revision) && worldSelection.revision > 0) {
                const { openIndependentWorldSimulation } = await import('../../multihog/world-simulation-panel.js');
                await openIndependentWorldSimulation({
                    worldId: worldSelection.worldId,
                    revision: worldSelection.revision,
                    onChanged: refreshWorlds,
                });
            } else {
                const { openWorldLibraryManager } = await import('../../multihog/world-library-manager.js');
                await openWorldLibraryManager({ mode: 'simulate', onChanged: refreshWorlds });
            }
            refreshWorlds();
        } catch (error) {
            globalThis.toastr?.error(error.message, 'World Simulation');
        } finally {
            simulateWorldBtn.disabled = false;
        }
    });
    let directWorldLauncher = null;
    openWorldBtn?.addEventListener('click', async () => {
        if (openWorldBtn.disabled || !worldSelection?.worldId || !Number.isInteger(worldSelection.revision) || worldSelection.revision < 1) return;
        openWorldBtn.disabled = true;
        try {
            const { characters, this_chid } = await import('../../script.js');
            let avatar = characters[this_chid]?.avatar || '';
            if (!avatar) {
                const { ensureDefaultNarratorCard } = await import('./src/ui/game-master-card.js');
                avatar = await ensureDefaultNarratorCard();
            }
            if (!avatar) throw new Error('Choose a Narrator before opening the world in chat.');
            const { createAdventureWorldLauncher } = await import('../../multihog/adventure-world-launch.js');
            directWorldLauncher ??= createAdventureWorldLauncher();
            await directWorldLauncher.launch({
                worldId: worldSelection.worldId,
                revision: worldSelection.revision,
                name: `${worldSelection.title} Adventure`,
                ownerKey: avatar.replace(/\.png$/i, ''),
                avatar,
            });
        } catch (error) {
            if (error?.name !== 'AbortError') globalThis.toastr?.error(error.message, 'Open in Chat');
        } finally {
            openWorldBtn.disabled = false;
        }
    });

    // World controls
    const genreButtons = [...section.querySelectorAll('.rt-aw-genre-btn')];
    const premiseInput = /** @type {HTMLTextAreaElement|null} */ (section.querySelector('#rt-aw-premise'));
    const importHost = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-import-host'));
    const facCountInput = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-count-fac'));
    const npcCountInput = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-count-npc'));
    const worldInstructionsInput = /** @type {HTMLTextAreaElement|null} */ (section.querySelector('#rt-aw-world-instructions'));
    const economyAnchorCb = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-economy-anchor'));

    // Character controls
    const createCharCb = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-create-character'));
    const charFieldsEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-char-fields'));
    const guideWorldCb = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-guide-world'));
    const connectWorldCb = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-connect-world'));
    const charNameInput = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-char-name'));
    const rollNameBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-roll-name'));
    const charClassSelect = /** @type {HTMLSelectElement|null} */ (section.querySelector('#rt-aw-char-class'));
    const charLevelSelect = /** @type {HTMLSelectElement|null} */ (section.querySelector('#rt-aw-char-level'));
    const randomLevelCb = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-random-level'));
    const gearTierSelect = /** @type {HTMLSelectElement|null} */ (section.querySelector('#rt-aw-gear-tier'));
    const personaWordsSelect = /** @type {HTMLSelectElement|null} */ (section.querySelector('#rt-aw-persona-words'));
    const personaWordsCustom = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-persona-words-custom'));
    const charInstructionsInput = /** @type {HTMLTextAreaElement|null} */ (section.querySelector('#rt-aw-char-instructions'));

    // Adventure controls
    const startingCircumstancesInput = /** @type {HTMLTextAreaElement|null} */ (section.querySelector('#rt-aw-starting-circumstances'));
    const openingInstructionsInput = /** @type {HTMLTextAreaElement|null} */ (section.querySelector('#rt-aw-opening-instructions'));
    const reviewModeCb = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-aw-review-mode'));

    // Generation Models controls
    const worldModelSelect = /** @type {HTMLSelectElement|null} */ (section.querySelector('#rt-aw-model-world'));
    const scenarioModelSelect = /** @type {HTMLSelectElement|null} */ (section.querySelector('#rt-aw-model-scenario'));
    const refreshModelsBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-refresh-models'));
    const modelsPreviewEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-models-preview'));
    const narratorWarningEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-narrator-warning'));
    const profileErrorEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-profile-error'));

    // Review controls
    const reviewWorldSummary = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-review-world'));
    const attachArtworkBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-attach-artwork'));
    const scenarioTitleEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-scenario-title'));
    const scenarioEditor = /** @type {HTMLTextAreaElement|null} */ (section.querySelector('#rt-aw-scenario-editor'));
    const scenarioRefsEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-scenario-refs'));
    const regenScenarioBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-regen-scenario'));
    const reviewCharEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-review-char'));
    const continueCharBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-continue-char'));
    const beginOpeningBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-begin-opening'));
    const retryStageBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-retry-stage'));

    // Footer & status controls
    const callEstimateEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-call-estimate'));
    const elapsedEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-elapsed'));
    const entityProgressEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-entity-progress'));
    const statusEl = /** @type {HTMLElement|null} */ (section.querySelector('#rt-aw-status'));
    const generateBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-generate-play'));
    const cancelBtn = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-aw-cancel'));

    let selectedGenre = section.querySelector('.rt-aw-genre-btn.is-selected')?.getAttribute('data-genre') || 'fantasy';
    let activeTab = 'world';
    let currentTab = 'world';
    let countsTouchedByUser = false;
    let savedWorldModel = '';
    let savedScenarioModel = '';
    let prevHadImport = false;
    let profilesData = { all: [], selectable: [] };
    let profilesLoaded = false;
    let profilesLoading = false;
    let timerId = null;
    let latestResolvedConnections = null;
    let latestState = null;
    let autofillRunning = false;
    let autofillController = null;
    const expandedFields = new Set();

    const autofillTextareas = {
        premise: premiseInput,
        worldInstructions: worldInstructionsInput,
        charInstructions: charInstructionsInput,
        startingCircumstances: startingCircumstancesInput,
        openingInstructions: openingInstructionsInput,
    };
    const PAGE_TEXTAREA_KEYS = {
        all: Object.keys(autofillTextareas),
        world: ['premise', 'worldInstructions'],
        character: ['charInstructions'],
        adventure: ['startingCircumstances', 'openingInstructions'],
    };

    function fitTextareaToContent(el) {
        if (!el) return;
        if (!el.value) {
            el.style.height = '';
            return;
        }
        if (el.offsetParent === null) return;
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight + 4}px`;
    }

    function fitExpandedTextareas() {
        for (const [key, el] of Object.entries(autofillTextareas)) {
            if (expandedFields.has(key)) fitTextareaToContent(el);
        }
    }

    function resetAllTextareaHeights() {
        expandedFields.clear();
        for (const el of Object.values(autofillTextareas)) {
            if (el) el.style.height = '';
        }
    }

    const importControls = importHost
        ? createWorldImportControls(importHost, {
            compact: true,
            showHeading: false,
            showNote: true,
            onChange: () => {
                const hasImport = importControls.hasSource();
                if (hasImport && !prevHadImport && !countsTouchedByUser) {
                    if (facCountInput) facCountInput.value = '0';
                    if (npcCountInput) npcCountInput.value = '0';
                } else if (!hasImport && prevHadImport && !countsTouchedByUser) {
                    if (facCountInput) facCountInput.value = String(ADVENTURE_DEFAULT_COUNTS.FAC);
                    if (npcCountInput) npcCountInput.value = String(ADVENTURE_DEFAULT_COUNTS.NPC);
                }
                prevHadImport = hasImport;
                refreshMeta();
                coordinator.noteUpstreamChange(readWizardConfig());
            },
        })
        : null;

    function switchTab(name) {
        currentTab = name;
        if (['world', 'character', 'adventure'].includes(name)) activeTab = name;
        tabButtons.forEach(btn => {
            const active = btn.getAttribute('data-aw-tab') === name;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', String(active));
        });
        panes.forEach(pane => {
            const active = pane.getAttribute('data-aw-pane') === name;
            pane.style.display = active ? '' : 'none';
        });
        fitExpandedTextareas();
    }

    function saveWizardDraft() {
        patchOnboardingDraft('adventureWizard', {
            chatId: getChatIdentity()?.chatId || '',
            launchedChatId: readOnboardingDraft('adventureWizard')?.launchedChatId || '',
            worldId: worldSelection?.worldId || '',
            worldRevision: worldSelection?.revision || 0,
            open: section.classList.contains('is-open'),
            activeTab,
            autofillExpandedFields: [...expandedFields].join(','),
            genre: selectedGenre,
            premise: premiseInput?.value || '',
            countsTouchedByUser,
            countFac: clampCount(facCountInput?.value),
            countNpc: clampCount(npcCountInput?.value),
            worldInstructions: worldInstructionsInput?.value || '',
            economyAnchor: economyAnchorCb ? Boolean(economyAnchorCb.checked) : true,
            createCharacter: createCharCb ? Boolean(createCharCb.checked) : true,
            guideWorldWithCharacter: Boolean(guideWorldCb?.checked),
            connectToWorld: connectWorldCb ? Boolean(connectWorldCb.checked) : true,
            charName: charNameInput?.value || '',
            charClass: charClassSelect?.value || '__random__',
            charLevel: charLevelSelect?.value || '1',
            randomLevel: Boolean(randomLevelCb?.checked),
            gearTier: gearTierSelect?.value || 'auto',
            personaWords: personaWordsSelect?.value || '150',
            personaWordsCustom: personaWordsCustom?.value || '',
            charInstructions: charInstructionsInput?.value || '',
            startingCircumstances: startingCircumstancesInput?.value || '',
            openingInstructions: openingInstructionsInput?.value || '',
            reviewMode: Boolean(reviewModeCb?.checked),
            worldModel: worldModelSelect?.value || savedWorldModel || 'agent:lorebook',
            scenarioModel: scenarioModelSelect?.value || savedScenarioModel || 'same:world',
        });
    }

    function readCounts() {
        return {
            LOC: 0,
            FAC: clampCount(facCountInput?.value),
            NPC: clampCount(npcCountInput?.value),
        };
    }

    function readSavedConnectionSettings() {
        try {
            return readStateComponent('global-config', { fields: WIZARD_CONNECTION_GLOBAL_FIELDS }).value || {};
        } catch {
            return {};
        }
    }

    function refreshModelSelectors() {
        const selectable = profilesData.selectable || [];
        const populate = (select, builtins, preferred = '') => {
            if (!select) return;
            const prev = select.value || preferred;
            select.innerHTML = '';
            for (const [value, label] of builtins) {
                const opt = document.createElement('option');
                opt.value = value;
                opt.textContent = label;
                select.appendChild(opt);
            }
            for (const profile of selectable) {
                const opt = document.createElement('option');
                opt.value = `profile:${profile.id}`;
                const modelTag = profile.config?.model ? ` (${profile.config.model})` : '';
                opt.textContent = `Profile: ${profile.name}${modelTag}`;
                select.appendChild(opt);
            }
            if (prev && ![...select.options].some(o => o.value === prev)) {
                const missing = document.createElement('option');
                missing.value = prev;
                missing.textContent = `Unavailable (${prev.replace(/^profile:/, '')})`;
                select.appendChild(missing);
            }
            select.value = prev || builtins[0][0];
        };

        populate(worldModelSelect, [
            ['agent:lorebook', 'Lorebook Agent (default)'],
            ['agent:tracker', 'State Tracker'],
            ['narrator', 'Narrator'],
        ], savedWorldModel);
        populate(scenarioModelSelect, [
            ['same:world', 'Same as World Generation (default)'],
            ['narrator', 'Narrator'],
        ], savedScenarioModel);
    }

    function refreshMeta() {
        const { counts, importInput, includeEconomy } = neutralizeWorldCreationInputs({
            worldSelected: Boolean(worldSelection),
            counts: readCounts(),
            importInput: importControls?.hasSource() ? importControls.getValue() : null,
            includeEconomy: economyAnchorCb ? Boolean(economyAnchorCb.checked) : true,
        });
        const includeCharacter = createCharCb ? Boolean(createCharCb.checked) : true;
        const estimate = estimateAdventureModelCalls({ importInput, counts, includeEconomy, includeCharacter });
        if (callEstimateEl) {
            const approx = estimate.uncertain ? '~' : '';
            const suffix = estimate.uncertain ? ' (estimated — includes import chunks)' : '';
            callEstimateEl.textContent = `Estimated model calls: ${approx}${estimate.total}${suffix}`;
        }

        const totalEntities = counts.LOC + counts.FAC + counts.NPC;
        const resolved = resolveAdventureStageConnections({
            worldChoice: worldModelSelect?.value || 'agent:lorebook',
            scenarioChoice: scenarioModelSelect?.value || 'same:world',
            savedSettings: readSavedConnectionSettings(),
            profiles: profilesData.all || [],
            narrator: readLiveNarratorConnectionInfo(),
            enabledStages: {
                import: Boolean(importInput),
                world: totalEntities > 0 || includeEconomy,
                scenario: includeCharacter,
                character: includeCharacter,
                opening: includeCharacter,
            },
        });
        latestResolvedConnections = resolved;

        if (modelsPreviewEl) {
            modelsPreviewEl.innerHTML = resolved.enabledList.map(stage => {
                const statusClass = stage.available ? 'rt-aw-model-ok' : 'rt-aw-model-bad';
                const modelText = stage.available
                    ? `${escapeHtml(stage.profileName)} · ${escapeHtml(stage.model || 'default')}`
                    : escapeHtml(stage.error || stage.profileName);
                return `<div class="rt-aw-model-row ${statusClass}">
                    <span class="rt-aw-model-stage">${escapeHtml(stage.label)}</span>
                    <span class="rt-aw-model-value">${modelText}</span>
                </div>`;
            }).join('');
        }

        if (narratorWarningEl) {
            if (resolved.sharedNarratorStages.length) {
                const names = resolved.sharedNarratorStages.map(s => s.label.replace(/^Stage[s]?\s+[\d–]+\s+—\s+/, '')).join(', ');
                narratorWarningEl.textContent = `Shared Narrator model across: ${names}.`;
                narratorWarningEl.style.display = '';
            } else {
                narratorWarningEl.textContent = '';
                narratorWarningEl.style.display = 'none';
            }
        }

        if (profileErrorEl) {
            if (resolved.unavailableStages.length) {
                profileErrorEl.textContent = resolved.unavailableStages.map(s => s.error).join(' ');
                profileErrorEl.style.display = '';
            } else {
                profileErrorEl.textContent = '';
                profileErrorEl.style.display = 'none';
            }
        }

        updateButtons(latestState || coordinator.getState());
    }

    async function loadProfiles() {
        if (profilesLoading) return;
        profilesLoading = true;
        if (refreshModelsBtn) refreshModelsBtn.disabled = true;
        try {
            profilesData = await loadAdventureWizardProfiles();
            profilesLoaded = true;
            refreshModelSelectors();
            refreshMeta();
        } catch (error) {
            if (profileErrorEl) {
                profileErrorEl.textContent = error.message || 'Could not load saved generation profiles.';
                profileErrorEl.style.display = '';
            }
        } finally {
            profilesLoading = false;
            if (refreshModelsBtn) refreshModelsBtn.disabled = false;
        }
    }

    function readWizardConfig() {
        const { counts, importInput, includeEconomy, premise, worldInstructions } = neutralizeWorldCreationInputs({
            worldSelected: Boolean(worldSelection),
            counts: readCounts(),
            importInput: importControls?.hasSource() ? importControls.getValue() : null,
            includeEconomy: economyAnchorCb ? Boolean(economyAnchorCb.checked) : true,
            premise: premiseInput?.value?.trim() || '',
            worldInstructions: worldInstructionsInput?.value?.trim() || '',
        });
        const includeCharacter = createCharCb ? Boolean(createCharCb.checked) : true;
        const totalEntities = counts.LOC + counts.FAC + counts.NPC;
        const resolved = latestResolvedConnections || resolveAdventureStageConnections({
            worldChoice: worldModelSelect?.value || 'agent:lorebook',
            scenarioChoice: scenarioModelSelect?.value || 'same:world',
            savedSettings: readSavedConnectionSettings(),
            profiles: profilesData.all || [],
            narrator: readLiveNarratorConnectionInfo(),
            enabledStages: {
                import: Boolean(importInput),
                world: totalEntities > 0 || includeEconomy,
                scenario: includeCharacter,
                character: includeCharacter,
                opening: includeCharacter,
            },
        });
        return {
            genre: selectedGenre,
            libraryWorld: worldSelection ? { ...worldSelection } : null,
            deferOpening: Boolean(worldSelection),
            premise,
            worldInstructions,
            importInput,
            counts,
            economyAnchor: includeEconomy,
            createCharacter: includeCharacter,
            guideWorldWithCharacter: Boolean(guideWorldCb?.checked),
            connectToWorld: connectWorldCb ? Boolean(connectWorldCb.checked) : true,
            character: {
                nameVal: charNameInput?.value?.trim() || '',
                className: charClassSelect?.value || '__random__',
                level: charLevelSelect?.value || '1',
                randomLevel: Boolean(randomLevelCb?.checked),
                gearTier: gearTierSelect?.value || 'auto',
                personaWords: personaWordsSelect?.value || '150',
                personaWordsCustom: personaWordsCustom?.value || '',
                instructions: charInstructionsInput?.value || '',
            },
            startingCircumstances: startingCircumstancesInput?.value?.trim() || '',
            adventureInstructions: '',
            openingInstructions: openingInstructionsInput?.value?.trim() || '',
            reviewBeforeContinuing: Boolean(reviewModeCb?.checked),
            connections: {
                import: resolved.stages.import?.connectionSettings || null,
                world: resolved.stages.world?.connectionSettings || null,
                scenario: resolved.stages.scenario?.connectionSettings || null,
                character: resolved.stages.character?.connectionSettings || null,
            },
        };
    }

    function updateElapsed(s) {
        if (!elapsedEl) return;
        if (!s?.startedAt) {
            elapsedEl.textContent = '0:00';
            return;
        }
        const end = s.running ? Date.now() : (s.finishedAt || Date.now());
        elapsedEl.textContent = formatElapsed(end - s.startedAt);
    }

    function updateButtons(s) {
        const running = Boolean(s?.running);
        const busy = running || autofillRunning;
        const worldLocked = Boolean(s?.chatId);
        if (picker) picker.disabled = busy || worldLocked;
        if (createWorldBtn) createWorldBtn.disabled = busy || worldLocked;
        const canLaunch = Boolean(latestResolvedConnections?.canLaunch ?? true);
        const includeCharacter = createCharCb ? Boolean(createCharCb.checked) : true;

        if (generateBtn) {
            generateBtn.disabled = busy || !canLaunch || Boolean(s?.openingDone);
            generateBtn.textContent = !includeCharacter
                ? '🗺️ Prepare Adventure'
                : (reviewModeCb?.checked ? '🗺️ Generate & Review' : '🗺️ Generate & Play');
        }
        if (fillMeBtn) fillMeBtn.disabled = busy || Boolean(s?.openingDone);
        if (fillMeInstructionsBtn) fillMeInstructionsBtn.disabled = busy || Boolean(s?.openingDone);
        const worldTabTakenAway = currentTab === 'world' && Boolean(worldSelection);
        if (fillPageBtn) fillPageBtn.disabled = busy || Boolean(s?.openingDone) || currentTab === 'review' || worldTabTakenAway;
        if (resetAllBtn) resetAllBtn.disabled = busy || Boolean(s?.openingDone);
        if (autofillRunBtn) autofillRunBtn.disabled = busy || Boolean(s?.openingDone);
        if (autofillRunPageBtn) autofillRunPageBtn.disabled = busy || Boolean(s?.openingDone) || currentTab === 'review' || worldTabTakenAway;
        if (autofillCancelPromptBtn) autofillCancelPromptBtn.disabled = busy;
        if (autofillInstructionsInput) autofillInstructionsInput.disabled = busy;
        if (cancelBtn) {
            cancelBtn.style.display = busy ? '' : 'none';
            cancelBtn.disabled = !busy;
        }
        if (continueCharBtn) {
            continueCharBtn.style.display = (!busy && s?.phase === 'checkpoint-scenario') ? '' : 'none';
            continueCharBtn.disabled = busy || !canLaunch;
        }
        if (beginOpeningBtn) {
            beginOpeningBtn.style.display = (!busy && s?.phase === 'checkpoint-character') ? '' : 'none';
            beginOpeningBtn.disabled = busy || !canLaunch;
        }
        if (retryStageBtn) {
            retryStageBtn.style.display = (!busy && s?.phase === 'failed') ? '' : 'none';
            retryStageBtn.disabled = busy || !canLaunch;
        }
        if (regenScenarioBtn) {
            regenScenarioBtn.style.display = (!busy && Boolean(s?.scenario) && !s?.openingDone) ? '' : 'none';
            regenScenarioBtn.disabled = busy || !canLaunch;
        }
        if (attachArtworkBtn) {
            attachArtworkBtn.style.display = (!busy && Boolean(s?.importArtwork) && (s?.importedIds?.length > 0)) ? '' : 'none';
        }

        // Disable configuration inputs during active generation
        const lockFields = busy;
        section.querySelectorAll('.rt-aw-pane input, .rt-aw-pane textarea, .rt-aw-pane select').forEach(el => {
            if (el === scenarioEditor) {
                /** @type {HTMLTextAreaElement} */ (el).disabled = lockFields || !s?.scenario || Boolean(s?.openingDone);
                return;
            }
            if (charFieldsEl?.contains(el)) {
                /** @type {HTMLInputElement} */ (el).disabled = lockFields || !includeCharacter;
                return;
            }
            /** @type {HTMLInputElement} */ (el).disabled = lockFields;
        });
        if (charFieldsEl) charFieldsEl.classList.toggle('is-disabled', !includeCharacter);
        genreButtons.forEach(btn => { /** @type {HTMLButtonElement} */ (btn).disabled = lockFields; });
        if (lockFields) {
            section.querySelectorAll('#rt-aw-date-seg button, #rt-aw-clock-seg button').forEach(btn => {
                /** @type {HTMLButtonElement} */ (btn).disabled = true;
            });
        } else {
            refreshCalendarConfiguration();
        }
        if (rollNameBtn) rollNameBtn.disabled = lockFields || !includeCharacter;
        if (worldModelSelect) worldModelSelect.disabled = lockFields;
        if (scenarioModelSelect) scenarioModelSelect.disabled = lockFields;
        importControls?.setDisabled(lockFields);
        // Re-apply the saved-world lock last: the loops above re-enable controls
        // on every render, and world-creation fields stay taken away while a
        // saved world is loaded.
        applyWorldCreationLock(rootEl, Boolean(worldSelection));
    }

    function renderReview(s) {
        if (reviewWorldSummary) {
            const importedCount = s.importedIds.length;
            const gen = s.generatedEntities;
            if (!importedCount && !gen.length) {
                reviewWorldSummary.innerHTML = '<div class="rt-aw-muted">No world entries committed yet.</div>';
            } else {
                const items = gen.map(e => `<li><strong>[${escapeHtml(e.category)}]</strong> ${escapeHtml(e.path || e.label)}</li>`).join('');
                reviewWorldSummary.innerHTML = `
                    <div class="rt-aw-review-stats">Imported entries: <strong>${importedCount}</strong> · Generated entries: <strong>${gen.length}</strong> (LOC ${s.generatedCounts.LOC}, FAC ${s.generatedCounts.FAC}, NPC ${s.generatedCounts.NPC})</div>
                    ${items ? `<ul class="rt-aw-entity-list">${items}</ul>` : ''}`;
            }
        }

        if (scenarioTitleEl) {
            scenarioTitleEl.textContent = s.scenario?.title
                ? `${s.scenario.title}${s.scenarioStale ? ' (inputs changed — regenerate to refresh)' : ''}`
                : (s.openingDone ? 'Scenario delivered to opening narration (discarded).' : 'Not generated yet.');
        }

        if (scenarioEditor && document.activeElement !== scenarioEditor) {
            scenarioEditor.value = s.scenario?.scenario || '';
        }

        if (scenarioRefsEl) {
            const refs = s.scenario?.references || [];
            if (!refs.length) {
                scenarioRefsEl.innerHTML = '<span class="rt-aw-muted">No lore references attached.</span>';
            } else {
                scenarioRefsEl.innerHTML = refs.map(r => `<span class="rt-aw-ref-pill">[${escapeHtml(r.category)}] ${escapeHtml(r.path || r.label)}</span>`).join('');
            }
        }

        if (reviewCharEl) {
            if (!s.character) {
                const includeCharacter = createCharCb ? Boolean(createCharCb.checked) : true;
                reviewCharEl.innerHTML = includeCharacter
                    ? '<div class="rt-aw-muted">Character not generated yet.</div>'
                    : '<div class="rt-aw-muted">Character creation skipped — use the Character Creator to build your character.</div>';
            } else {
                reviewCharEl.innerHTML = `<div><strong>${escapeHtml(s.character.charName)}</strong> (${s.character.wordCount}w Player Card)</div>
                    <div class="rt-aw-char-preview">${escapeHtml(s.character.bio)}</div>`;
            }
        }
    }

    function renderState(s) {
        latestState = s;
        if (s.running && !timerId) {
            timerId = setInterval(() => updateElapsed(latestState), 500);
        } else if (!s.running && timerId) {
            clearInterval(timerId);
            timerId = null;
        }
        updateElapsed(s);

        if (entityProgressEl) {
            const req = s.requestedCounts || readCounts();
            const gen = s.generatedCounts || { LOC: 0, FAC: 0, NPC: 0 };
            const parts = [];
            if (req.FAC > 0 || gen.FAC > 0) parts.push(`Factions ${gen.FAC}/${req.FAC}`);
            if (req.NPC > 0 || gen.NPC > 0) parts.push(`NPCs ${gen.NPC}/${req.NPC}`);
            entityProgressEl.textContent = parts.length ? parts.join(' · ') : 'No additional entities requested';
        }

        if (statusEl) {
            statusEl.textContent = s.currentOperation || 'Configure your adventure and click Generate & Play.';
        }

        renderReview(s);
        updateButtons(s);

        if (s.phase === 'checkpoint-scenario' || s.phase === 'checkpoint-character') {
            switchTab('review');
        }
    }

    const coordinator = buildLiveCoordinator(rootEl, renderState);

    async function runWithHold(action) {
        if (!profilesLoaded) await loadProfiles();
        refreshMeta();
        if (!latestResolvedConnections?.canLaunch) {
            toastr.error(latestResolvedConnections?.unavailableStages?.[0]?.error || 'Select an available generation profile before launching.', 'Create Adventure');
            return;
        }
        if (importControls?.hasSource()) {
            const check = importControls.validate({ allowEmpty: false });
            if (!check.ok) {
                switchTab('world');
                toastr.error(check.error, 'Create Adventure');
                return;
            }
        }

        const [portraits, view] = await Promise.all([
            import('./portraits.js').catch(() => null),
            import('../../multihog/tracker-view.js').catch(() => null),
        ]);
        portraits?.beginAutoGenerationHold?.();
        try {
            const outcome = await action();
            if (outcome?.ignored) return;
            if (outcome?.completed) {
                clearOnboardingDraft('adventureWizard');
                resetAllTextareaHeights();
                if (outcome.worldOnly) {
                    view?.syncMemoView?.();
                    toastr.success('Adventure ready. Create your character to begin.', 'Create Adventure');
                } else {
                    toastr.success(`Adventure ready: ${outcome.state?.character?.charName || 'Begin'}`, 'Create Adventure');
                }
            } else if (outcome?.cancelled) {
                toastr.info('Create Adventure cancelled. Committed lore was preserved.', 'Create Adventure');
            } else if (outcome?.failedStage) {
                if (!isServerGenerationFailureHandled(outcome.error)) {
                    toastr.error(`Stopped at ${outcome.failedStage.stage}: ${outcome.failedStage.message}`, 'Create Adventure', { timeOut: 8000 });
                }
            }
        } finally {
            portraits?.endAutoGenerationHold?.(view?.refreshAll || null);
        }
    }

    // Toggle drawer
    toggleBtn?.addEventListener('click', () => {
        const open = section.classList.toggle('is-open');
        toggleBtn.setAttribute('aria-expanded', String(open));
        if (bodyEl) bodyEl.style.display = open ? '' : 'none';
        if (open) {
            refreshWorlds();
            refreshMeta();
            fitExpandedTextareas();
            if (!profilesLoaded) void loadProfiles();
        }
        saveWizardDraft();
    });

    // Tabs
    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.getAttribute('data-aw-tab') || 'world';
            switchTab(tab);
            refreshMeta();
            saveWizardDraft();
        });
    });

    // Genre selection
    genreButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            selectedGenre = btn.getAttribute('data-genre') || 'fantasy';
            genreButtons.forEach(b => {
                const isSel = b === btn;
                b.classList.toggle('is-selected', isSel);
                b.setAttribute('aria-pressed', String(isSel));
            });
            populateArchetypeSelect(charClassSelect, selectedGenre);
            coordinator.noteUpstreamChange(readWizardConfig());
            saveWizardDraft();
        });
    });

    populateArchetypeSelect(charClassSelect, selectedGenre);

    rollNameBtn?.addEventListener('click', () => {
        if (charNameInput) charNameInput.value = pickGenreCharacterName(selectedGenre);
        saveWizardDraft();
    });

    for (const input of [facCountInput, npcCountInput]) {
        input?.addEventListener('input', () => {
            countsTouchedByUser = true;
            refreshMeta();
            saveWizardDraft();
        });
        input?.addEventListener('change', () => {
            countsTouchedByUser = true;
            input.value = String(clampCount(input.value));
            refreshMeta();
            saveWizardDraft();
        });
    }

    personaWordsSelect?.addEventListener('change', () => {
        if (personaWordsCustom) {
            personaWordsCustom.style.display = personaWordsSelect.value === 'other' ? 'inline-block' : 'none';
        }
        saveWizardDraft();
    });

    for (const field of [premiseInput, worldInstructionsInput, startingCircumstancesInput, openingInstructionsInput, charInstructionsInput, connectWorldCb, guideWorldCb]) {
        field?.addEventListener('input', () => { coordinator.noteUpstreamChange(readWizardConfig()); saveWizardDraft(); });
        field?.addEventListener('change', () => { coordinator.noteUpstreamChange(readWizardConfig()); saveWizardDraft(); });
    }

    for (const field of [charNameInput, charClassSelect, charLevelSelect, randomLevelCb, gearTierSelect, personaWordsCustom]) {
        field?.addEventListener('input', saveWizardDraft);
        field?.addEventListener('change', saveWizardDraft);
    }

    economyAnchorCb?.addEventListener('change', () => {
        refreshMeta();
        saveWizardDraft();
    });
    createCharCb?.addEventListener('change', () => {
        refreshMeta();
        renderReview(latestState || coordinator.getState());
        saveWizardDraft();
    });
    reviewModeCb?.addEventListener('change', () => { updateButtons(latestState || coordinator.getState()); saveWizardDraft(); });
    worldModelSelect?.addEventListener('change', () => { savedWorldModel = worldModelSelect.value; refreshMeta(); saveWizardDraft(); });
    scenarioModelSelect?.addEventListener('change', () => { savedScenarioModel = scenarioModelSelect.value; refreshMeta(); saveWizardDraft(); });
    refreshModelsBtn?.addEventListener('click', () => void loadProfiles());

    scenarioEditor?.addEventListener('input', () => {
        coordinator.updateScenarioDraft(scenarioEditor.value);
    });

    generateBtn?.addEventListener('click', () => {
        void runWithHold(() => coordinator.runFull(readWizardConfig()));
    });

    continueCharBtn?.addEventListener('click', () => {
        void runWithHold(() => coordinator.continueFromCheckpoint(readWizardConfig()));
    });

    beginOpeningBtn?.addEventListener('click', () => {
        void runWithHold(() => coordinator.continueFromCheckpoint(readWizardConfig()));
    });

    retryStageBtn?.addEventListener('click', () => {
        void runWithHold(() => coordinator.retryFailedStage(readWizardConfig()));
    });

    regenScenarioBtn?.addEventListener('click', () => {
        void runWithHold(() => coordinator.regenerateScenario(readWizardConfig()));
    });

    cancelBtn?.addEventListener('click', () => {
        if (autofillRunning) {
            autofillController?.abort();
            return;
        }
        coordinator.cancel();
    });

    function setAutofillPromptOpen(open) {
        if (autofillPromptEl) autofillPromptEl.style.display = open ? '' : 'none';
        fillMeInstructionsBtn?.setAttribute('aria-expanded', String(open));
        if (open) autofillInstructionsInput?.focus();
    }

    function formatAutofillTime(hhmm) {
        const match = String(hhmm || '').trim().match(/^(\d{2}):(\d{2})$/);
        if (!match) return '';
        const hour = Number.parseInt(match[1], 10);
        const minute = match[2];
        const use24h = Boolean(clockSegEl?.querySelector('button[data-value="24"].active'));
        if (use24h) return `${String(hour).padStart(2, '0')}:${minute}`;
        const period = hour >= 12 ? 'PM' : 'AM';
        const hour12 = hour % 12 === 0 ? 12 : hour % 12;
        return `${String(hour12).padStart(2, '0')}:${minute} ${period}`;
    }

    function readCurrentAutofillFields() {
        return {
            genre: selectedGenre,
            startTime: startTimeInput?.value?.trim() || '',
            premise: premiseInput?.value?.trim() || '',
            worldInstructions: worldInstructionsInput?.value?.trim() || '',
            countFac: clampCount(facCountInput?.value),
            countNpc: clampCount(npcCountInput?.value),
            charName: charNameInput?.value?.trim() || '',
            charClass: charClassSelect?.value || '__random__',
            charLevel: charLevelSelect?.value || '',
            charInstructions: charInstructionsInput?.value?.trim() || '',
            startingCircumstances: startingCircumstancesInput?.value?.trim() || '',
            openingInstructions: openingInstructionsInput?.value?.trim() || '',
        };
    }

    function applyAutofillResult(filled, { page = 'all' } = {}) {
        if (!filled || typeof filled !== 'object') return;
        const applyWorld = page === 'all' || page === 'world';
        const applyCharacter = page === 'all' || page === 'character';
        const applyAdventure = page === 'all' || page === 'adventure';

        if (applyWorld && !worldSelection && typeof filled.genre === 'string' && ['fantasy', 'realistic', 'scifi', 'horror'].includes(filled.genre)) {
            selectedGenre = filled.genre;
            genreButtons.forEach(b => {
                const isSel = b.getAttribute('data-genre') === selectedGenre;
                b.classList.toggle('is-selected', isSel);
                b.setAttribute('aria-pressed', String(isSel));
            });
            populateArchetypeSelect(charClassSelect, selectedGenre);
        }
        if ((applyWorld || applyAdventure) && startTimeInput && !startTimeInput.disabled && filled.startTime) {
            const formatted = formatAutofillTime(filled.startTime);
            if (formatted) {
                startTimeInput.value = formatted;
                startTimeInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }
        if (applyWorld && !worldSelection) {
            if (premiseInput && typeof filled.premise === 'string') premiseInput.value = filled.premise;
            if (worldInstructionsInput && typeof filled.worldInstructions === 'string') worldInstructionsInput.value = filled.worldInstructions;
            countsTouchedByUser = true;
            if (facCountInput && typeof filled.countFac === 'number') facCountInput.value = String(clampCount(filled.countFac));
            if (npcCountInput && typeof filled.countNpc === 'number') npcCountInput.value = String(clampCount(filled.countNpc));
        }
        if (applyCharacter && createCharCb?.checked !== false) {
            if (charNameInput && typeof filled.charName === 'string') charNameInput.value = filled.charName;
            if (charClassSelect && typeof filled.charClass === 'string' && [...charClassSelect.options].some(o => o.value === filled.charClass)) {
                charClassSelect.value = filled.charClass;
            }
            if (charLevelSelect && filled.charLevel && [...charLevelSelect.options].some(o => o.value === String(filled.charLevel))) {
                charLevelSelect.value = String(filled.charLevel);
                if (randomLevelCb) randomLevelCb.checked = false;
            }
            if (charInstructionsInput && typeof filled.charInstructions === 'string') charInstructionsInput.value = filled.charInstructions;
        }
        if (applyAdventure) {
            if (startingCircumstancesInput && typeof filled.startingCircumstances === 'string') startingCircumstancesInput.value = filled.startingCircumstances;
            if (openingInstructionsInput && typeof filled.openingInstructions === 'string') openingInstructionsInput.value = filled.openingInstructions;
        }
        for (const key of PAGE_TEXTAREA_KEYS[page] || PAGE_TEXTAREA_KEYS.all) {
            if (autofillTextareas[key]?.value) expandedFields.add(key);
        }
        fitExpandedTextareas();
        coordinator.noteUpstreamChange(readWizardConfig());
        refreshMeta();
        saveWizardDraft();
    }

    function resetAllFields() {
        if (autofillRunning || latestState?.running) return;
        if (coordinator.reset && !coordinator.reset()) return;
        selectedGenre = 'fantasy';
        genreButtons.forEach(b => {
            const isSel = b.getAttribute('data-genre') === selectedGenre;
            b.classList.toggle('is-selected', isSel);
            b.setAttribute('aria-pressed', String(isSel));
        });
        populateArchetypeSelect(charClassSelect, selectedGenre);
        for (const el of Object.values(autofillTextareas)) {
            if (el) el.value = '';
        }
        if (charNameInput) charNameInput.value = '';
        if (autofillInstructionsInput) autofillInstructionsInput.value = '';
        setAutofillPromptOpen(false);
        const hasImport = Boolean(importControls?.hasSource());
        countsTouchedByUser = false;
        if (facCountInput) facCountInput.value = hasImport ? '0' : String(ADVENTURE_DEFAULT_COUNTS.FAC);
        if (npcCountInput) npcCountInput.value = hasImport ? '0' : String(ADVENTURE_DEFAULT_COUNTS.NPC);
        if (economyAnchorCb) economyAnchorCb.checked = true;
        if (createCharCb) createCharCb.checked = true;
        if (connectWorldCb) connectWorldCb.checked = true;
        if (guideWorldCb) guideWorldCb.checked = false;
        if (reviewModeCb) reviewModeCb.checked = false;
        if (charClassSelect) charClassSelect.value = '__random__';
        const defaultLevel = String(readCreatorPreferences(['onboardingLevel']).onboardingLevel || '1');
        if (charLevelSelect && [...charLevelSelect.options].some(o => o.value === defaultLevel)) {
            charLevelSelect.value = defaultLevel;
        } else if (charLevelSelect) {
            charLevelSelect.value = '1';
        }
        if (randomLevelCb) randomLevelCb.checked = false;
        if (gearTierSelect) gearTierSelect.value = 'auto';
        if (personaWordsSelect) personaWordsSelect.value = '150';
        if (personaWordsCustom) {
            personaWordsCustom.value = '';
            personaWordsCustom.style.display = 'none';
        }
        resetAllTextareaHeights();
        worldSelection = null;
        worldListSerial++;
        worldListController?.abort();
        worldListController = null;
        worldPreviewSerial++;
        worldPreviewController?.abort();
        worldPreviewController = null;
        campaigns.clear();
        if (picker) {
            picker.replaceChildren(new Option('New adventure without a saved world', ''));
            picker.value = '';
        }
        paintWorldPreview('No saved world selected. A new adventure will not import the currently open campaign.');
        syncSharedWorldTarget();
        clearOnboardingDraft('adventureWizard');
        coordinator.noteUpstreamChange(readWizardConfig());
        refreshMeta();
        renderReview(latestState || coordinator.getState());
        if (statusEl) statusEl.textContent = 'Adventure fields reset to defaults.';
        toastr.info('Create Adventure fields reset to defaults.', 'Create Adventure');
    }

    async function runAutofill({ instructions = '', page = 'all', triggerBtn = fillMeBtn, closePrompt = page === 'all' } = {}) {
        if (autofillRunning || latestState?.running) return;
        if (page === 'world' && worldSelection) {
            toastr.warning('World-creation fields are taken away while a saved world is loaded. Fill the Character or Opener tab, or clear the world to start fresh.', 'Fill This Page');
            return;
        }
        if (page === 'character' && createCharCb && !createCharCb.checked) {
            toastr.warning('Enable "Create character" first to fill the Character tab.', 'Fill This Page');
            return;
        }
        if (!profilesLoaded) await loadProfiles();
        refreshMeta();
        const worldStage = latestResolvedConnections?.stages?.world;
        if (!worldStage?.available || !worldStage.connectionSettings) {
            toastr.error(worldStage?.error || 'World Generation connection is unavailable. Choose a valid profile first.', 'Fill for Me');
            return;
        }
        const origHtml = triggerBtn?.innerHTML || '';
        const isPage = page !== 'all';
        const actionLabel = isPage ? 'Fill This Page' : 'Fill for Me';
        autofillRunning = true;
        autofillController = new AbortController();
        if (triggerBtn) {
            triggerBtn.classList.add('is-busy');
            triggerBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Filling…';
        }
        if (statusEl) {
            statusEl.textContent = isPage
                ? `Drafting this tab with ${worldStage.profileName}…`
                : `Drafting adventure setup with ${worldStage.profileName}…`;
        }
        updateButtons(latestState || coordinator.getState());
        try {
            const filled = await generateAdventureAutofill({
                genre: selectedGenre,
                instructions,
                page,
                ...(isPage ? { currentFields: readCurrentAutofillFields() } : {}),
                worldMapsEnabled: false,
                createCharacter: createCharCb ? Boolean(createCharCb.checked) : true,
                hasImport: Boolean(importControls?.hasSource()),
                connectionSettings: worldStage.connectionSettings,
                signal: autofillController.signal,
            });
            autofillRunning = false;
            autofillController = null;
            applyAutofillResult(filled, { page });
            if (closePrompt) setAutofillPromptOpen(false);
            if (statusEl) {
                statusEl.textContent = isPage
                    ? 'Current tab filled — review or edit before launching.'
                    : 'Adventure fields filled — review or edit any tab, then click Generate & Play.';
            }
            toastr.success(
                isPage ? 'Tab fields drafted from your current setup.' : 'Adventure fields drafted. Review and edit before launching.',
                actionLabel,
            );
        } catch (error) {
            if (error?.name === 'AbortError' || error?.code === 'ABORTED') {
                if (statusEl) statusEl.textContent = `${actionLabel} cancelled.`;
                toastr.info(`${actionLabel} cancelled.`, actionLabel);
            } else if (!isServerGenerationFailureHandled(error)) {
                if (statusEl) statusEl.textContent = error?.message || `${actionLabel} failed.`;
                toastr.error(error?.message || 'Could not auto-fill Create Adventure.', actionLabel);
            }
        } finally {
            autofillRunning = false;
            autofillController = null;
            if (triggerBtn) {
                triggerBtn.classList.remove('is-busy');
                triggerBtn.innerHTML = origHtml;
            }
            updateButtons(latestState || coordinator.getState());
        }
    }

    fillMeBtn?.addEventListener('click', () => {
        void runAutofill({ triggerBtn: fillMeBtn });
    });

    fillMeInstructionsBtn?.addEventListener('click', () => {
        const isOpen = autofillPromptEl?.style.display !== 'none';
        setAutofillPromptOpen(!isOpen);
    });

    fillPageBtn?.addEventListener('click', () => {
        if (!['world', 'character', 'adventure'].includes(currentTab)) return;
        const promptOpen = autofillPromptEl?.style.display !== 'none';
        const instructions = promptOpen ? (autofillInstructionsInput?.value?.trim() || '') : '';
        void runAutofill({ instructions, page: currentTab, triggerBtn: fillPageBtn });
    });

    resetAllBtn?.addEventListener('click', () => {
        resetAllFields();
    });

    autofillCancelPromptBtn?.addEventListener('click', () => {
        setAutofillPromptOpen(false);
    });

    autofillRunBtn?.addEventListener('click', () => {
        const text = autofillInstructionsInput?.value?.trim() || '';
        if (!text) {
            toastr.warning('Enter instructions first, or use Fill for Me for a random concept.', 'Fill for Me');
            autofillInstructionsInput?.focus();
            return;
        }
        void runAutofill({ instructions: text, triggerBtn: autofillRunBtn, closePrompt: true });
    });

    autofillRunPageBtn?.addEventListener('click', () => {
        if (!['world', 'character', 'adventure'].includes(currentTab)) return;
        const text = autofillInstructionsInput?.value?.trim() || '';
        if (!text) {
            toastr.warning('Enter instructions first, or use Fill This Page above.', 'Fill This Page');
            autofillInstructionsInput?.focus();
            return;
        }
        void runAutofill({ instructions: text, page: currentTab, triggerBtn: autofillRunPageBtn, closePrompt: true });
    });

    autofillInstructionsInput?.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            autofillRunBtn?.click();
        }
    });

    attachArtworkBtn?.addEventListener('click', async () => {
        const s = coordinator.getState();
        if (!s.importArtwork || !s.importedIds.length) return;
        await attachCardArtwork(s.importArtwork, new Set(s.importedIds), () => Boolean(section.isConnected));
    });

    const rawSavedDraft = readOnboardingDraft('adventureWizard');
    const currentChatId = getChatIdentity()?.chatId || '';
    const savedDraft = rawSavedDraft && rawSavedDraft.chatId && rawSavedDraft.chatId !== currentChatId
        && !rawSavedDraft.launchedChatId
        ? (clearOnboardingDraft('adventureWizard'), null)
        : rawSavedDraft;
    if (savedDraft) {
        if (typeof savedDraft.worldId === 'string' && savedDraft.worldId
            && Number.isInteger(savedDraft.worldRevision) && savedDraft.worldRevision > 0) {
            worldSelection = { worldId: savedDraft.worldId, revision: savedDraft.worldRevision };
        }
        if (typeof savedDraft.autofillExpandedFields === 'string' && savedDraft.autofillExpandedFields) {
            for (const key of savedDraft.autofillExpandedFields.split(',')) {
                if (Object.hasOwn(autofillTextareas, key)) expandedFields.add(key);
            }
        }
        if (typeof savedDraft.genre === 'string' && ['fantasy', 'realistic', 'scifi', 'horror'].includes(savedDraft.genre)) {
            selectedGenre = savedDraft.genre;
            genreButtons.forEach(b => {
                const isSel = b.getAttribute('data-genre') === selectedGenre;
                b.classList.toggle('is-selected', isSel);
                b.setAttribute('aria-pressed', String(isSel));
            });
            populateArchetypeSelect(charClassSelect, selectedGenre);
        }
        if (premiseInput && typeof savedDraft.premise === 'string') premiseInput.value = savedDraft.premise;
        if (typeof savedDraft.countsTouchedByUser === 'boolean') countsTouchedByUser = savedDraft.countsTouchedByUser;
        if (facCountInput && typeof savedDraft.countFac === 'number') facCountInput.value = String(clampCount(savedDraft.countFac));
        if (npcCountInput && typeof savedDraft.countNpc === 'number') npcCountInput.value = String(clampCount(savedDraft.countNpc));
        if (worldInstructionsInput && typeof savedDraft.worldInstructions === 'string') worldInstructionsInput.value = savedDraft.worldInstructions;
        if (economyAnchorCb && typeof savedDraft.economyAnchor === 'boolean') economyAnchorCb.checked = savedDraft.economyAnchor;
        if (createCharCb && typeof savedDraft.createCharacter === 'boolean') createCharCb.checked = savedDraft.createCharacter;
        if (guideWorldCb) guideWorldCb.checked = savedDraft.guideWorldWithCharacter === true;
        if (connectWorldCb && typeof savedDraft.connectToWorld === 'boolean') connectWorldCb.checked = savedDraft.connectToWorld;
        if (charNameInput && typeof savedDraft.charName === 'string') charNameInput.value = savedDraft.charName;
        if (charClassSelect && typeof savedDraft.charClass === 'string' && [...charClassSelect.options].some(o => o.value === savedDraft.charClass)) {
            charClassSelect.value = savedDraft.charClass;
        }
        if (charLevelSelect && typeof savedDraft.charLevel === 'string' && [...charLevelSelect.options].some(o => o.value === savedDraft.charLevel)) {
            charLevelSelect.value = savedDraft.charLevel;
        }
        if (randomLevelCb && typeof savedDraft.randomLevel === 'boolean') randomLevelCb.checked = savedDraft.randomLevel;
        if (gearTierSelect && typeof savedDraft.gearTier === 'string' && [...gearTierSelect.options].some(o => o.value === savedDraft.gearTier)) {
            gearTierSelect.value = savedDraft.gearTier;
        }
        if (personaWordsSelect && typeof savedDraft.personaWords === 'string' && [...personaWordsSelect.options].some(o => o.value === savedDraft.personaWords)) {
            personaWordsSelect.value = savedDraft.personaWords;
        }
        if (personaWordsCustom && typeof savedDraft.personaWordsCustom === 'string') {
            personaWordsCustom.value = savedDraft.personaWordsCustom;
        }
        if (personaWordsCustom && personaWordsSelect) {
            personaWordsCustom.style.display = personaWordsSelect.value === 'other' ? 'inline-block' : 'none';
        }
        if (charInstructionsInput && typeof savedDraft.charInstructions === 'string') charInstructionsInput.value = savedDraft.charInstructions;
        if (startingCircumstancesInput && typeof savedDraft.startingCircumstances === 'string') startingCircumstancesInput.value = savedDraft.startingCircumstances;
        if (openingInstructionsInput && typeof savedDraft.openingInstructions === 'string') openingInstructionsInput.value = savedDraft.openingInstructions;
        if (reviewModeCb && typeof savedDraft.reviewMode === 'boolean') reviewModeCb.checked = savedDraft.reviewMode;
        if (typeof savedDraft.worldModel === 'string') savedWorldModel = savedDraft.worldModel;
        if (typeof savedDraft.scenarioModel === 'string') savedScenarioModel = savedDraft.scenarioModel;
        if (typeof savedDraft.activeTab === 'string' && ['world', 'character', 'adventure'].includes(savedDraft.activeTab)) {
            switchTab(savedDraft.activeTab);
        }
        if (savedDraft.open === true) {
            refreshWorlds();
            section.classList.add('is-open');
            toggleBtn?.setAttribute('aria-expanded', 'true');
            if (bodyEl) bodyEl.style.display = '';
            fitExpandedTextareas();
            if (!profilesLoaded) void loadProfiles();
        }
    }

    syncSharedWorldTarget();
    if (rootEl.querySelector('#rt-world-bar')) {
        refreshWorlds();
    }
    refreshModelSelectors();
    refreshMeta();
    renderState(coordinator.getState());
}
