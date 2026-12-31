import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
    listSavedWorlds: vi.fn(),
    previewSavedWorld: vi.fn(),
    openWorldLibraryManager: vi.fn(),
    readOnboardingDraft: vi.fn(),
    patchOnboardingDraft: vi.fn(),
    clearOnboardingDraft: vi.fn(),
    readStateComponent: vi.fn(),
    selectedWorld: null,
    importControls: null,
    estimateAdventureModelCalls: vi.fn(),
    resolveAdventureStageConnections: vi.fn(),
    loadAdventureWizardProfiles: vi.fn(),
    generateAdventureAutofill: vi.fn(),
    refreshCalendarConfiguration: vi.fn(),
    runFull: vi.fn(),
    coordinator: vi.fn(),
}));

vi.mock('../../../multihog/world-library-client.js', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...actual,
        listSavedWorlds: f.listSavedWorlds,
        previewSavedWorld: f.previewSavedWorld,
    };
});
vi.mock('../../../multihog/world-library-manager.js', () => ({
    openWorldLibraryManager: f.openWorldLibraryManager,
}));
vi.mock('../../../multihog/selected-world-state.js', () => ({
    formatFriendlyWorldLabel: world => world.title,
    getSelectedSavedWorld: () => f.selectedWorld,
    setSelectedSavedWorld: selection => { f.selectedWorld = selection; },
}));
vi.mock('../../../multihog/onboarding-draft-state.js', () => ({
    readOnboardingDraft: f.readOnboardingDraft,
    patchOnboardingDraft: f.patchOnboardingDraft,
    clearOnboardingDraft: f.clearOnboardingDraft,
}));
vi.mock('../../../chat-state-client.js', () => ({
    getChatIdentity: () => ({ chatId: 'chat-1' }),
}));
vi.mock('../../../multihog/main-prompt-runtime.js', () => ({ refreshManagedMain: vi.fn() }));
vi.mock('../../../multihog/prompt-configuration-views.js', () => ({ refreshPromptConfigurationViews: vi.fn() }));
vi.mock('../../../multihog/character-creator-state.js', () => ({
    readCreatorPreferences: () => ({}),
    readCharacterCreationMemo: () => '',
    readCharacterCreationConfiguration: () => ({}),
}));
vi.mock('../../../multihog/character-creator-editor.js', () => ({ saveCharacterCreatorValues: vi.fn() }));
vi.mock('../../../multihog/character-setup-client.js', () => ({ ensureCharacterSetupSession: vi.fn() }));
vi.mock('../../../multihog/agent-view-refresh.js', () => ({ refreshAgentManifestNow: vi.fn() }));
vi.mock('../../../multihog/lorebook-actions.js', () => ({ captureLorebookTask: vi.fn() }));
vi.mock('../../../multihog/world-import-client.js', () => ({
    attachCardArtwork: vi.fn(),
    createWorldImportControls: () => f.importControls,
    executeWorldImport: vi.fn(),
}));
vi.mock('../../../multihog/adventure-wizard-client.js', () => ({
    WIZARD_CONNECTION_GLOBAL_FIELDS: [],
    buildCharacterWorldContext: vi.fn(),
    buildWizardOpeningInstruction: vi.fn(),
    commitAdventureEntityBatch: vi.fn(),
    commitAdventureIntegrationBatch: vi.fn(),
    estimateAdventureModelCalls: f.estimateAdventureModelCalls,
    generateAdventureAutofill: f.generateAdventureAutofill,
    generateAdventureEconomyAnchor: vi.fn(),
    generateAdventureEntityBatch: vi.fn(),
    generateAdventureIntegration: vi.fn(),
    generateAdventureScenario: vi.fn(),
    injectInitialTimeBlock: vi.fn(),
    inspectAdventureScopeState: vi.fn(),
    loadAdventureWizardProfiles: f.loadAdventureWizardProfiles,
    planAdventureWorldRoutes: vi.fn(),
    revealAdventureInitialWorld: vi.fn(),
    readAdventureLoreEntries: vi.fn(),
    readLiveNarratorConnectionInfo: () => null,
    resolveAdventureStageConnections: f.resolveAdventureStageConnections,
}));
vi.mock('../../../chat-submission-service.js', () => ({ startOpeningNarrative: vi.fn() }));
vi.mock('../../../multihog/generation-failure.js', () => ({ isServerGenerationFailureHandled: () => false }));
vi.mock('../../../multihog/calendar-configuration-contract.js', () => ({ CALENDAR_FIELDS: [] }));
vi.mock('../../../multihog/calendar-configuration.js', () => ({ refreshCalendarConfiguration: f.refreshCalendarConfiguration }));
vi.mock('../../../multihog/economy-anchor-editor.js', () => ({ syncEconomyAnchorView: vi.fn() }));
vi.mock('../../../multihog/tracker-view.js', () => ({ refreshRenderedView: vi.fn(), syncMemoView: vi.fn(), refreshArtworkViews: vi.fn() }));
vi.mock('../portraits.js', () => ({ beginAutoGenerationHold: vi.fn(), endAutoGenerationHold: vi.fn() }));
vi.mock('../src/state/sqlite-state-store.js', () => ({
    readStateComponent: f.readStateComponent,
    commitCampaignValues: vi.fn(),
    flushStateSaves: vi.fn(),
}));
vi.mock('../src/state/character-names.js', () => ({ pickGenreCharacterName: vi.fn() }));
vi.mock('../src/state/instant-action-instructions.js', () => ({
    buildInstantActionPromptSection: vi.fn(),
    normalizeInstantActionInstructions: vi.fn(),
    resolveInstantActionPlayerCardWords: vi.fn(),
    resolveInstantActionStartingLevel: vi.fn(),
}));
vi.mock('../src/state/adventure-wizard-coordinator.js', () => ({
    createAdventureWizardCoordinator: f.coordinator.mockImplementation(() => ({
        getState: () => ({
            running: false,
            startedAt: null,
            finishedAt: null,
            currentOperation: '',
            phase: 'idle',
            chatId: null,
            importedIds: [],
            importArtwork: null,
            generatedEntities: [],
            generatedCounts: { LOC: 0, FAC: 0, NPC: 0 },
            requestedCounts: { LOC: 0, FAC: 0, NPC: 0 },
            scenario: null,
            character: null,
            openingDone: false,
        }),
        noteUpstreamChange: vi.fn(),
        runFull: f.runFull,
        continueFromCheckpoint: vi.fn(),
        retryFailedStage: vi.fn(),
        regenerateScenario: vi.fn(),
        updateScenarioDraft: vi.fn(),
        cancel: vi.fn(),
        reset: vi.fn(() => true),
    })),
}));
vi.mock('../adventure-wizard-prompts.js', () => ({
    ADVENTURE_DEFAULT_COUNTS: { LOC: 4, FAC: 2, NPC: 6 },
}));
vi.mock('../character-creator.js', () => ({
    addPlayerCardToLorebookAgent: vi.fn(),
    generatePersonaBio: vi.fn(),
    generateQuickStartCharacter: vi.fn(),
    getArchetypesForGenre: () => ['Fighter'],
}));
vi.mock('../memo-processor.js', () => ({ escapeHtml: value => String(value) }));

import { bindAdventureWizardEvents } from '../adventure-wizard.js';

class FakeClassList {
    constructor() { this.values = new Set(); }
    contains(value) { return this.values.has(value); }
    add(...values) { for (const value of values) this.values.add(value); }
    remove(...values) { for (const value of values) this.values.delete(value); }
    toggle(value, force) {
        if (force === true) { this.values.add(value); return true; }
        if (force === false) { this.values.delete(value); return false; }
        if (this.values.has(value)) { this.values.delete(value); return false; }
        this.values.add(value);
        return true;
    }
}

class FakeOption {
    constructor(text, value) {
        this.tagName = 'OPTION';
        this.textContent = text;
        this.value = value;
    }
}

class FakeElement {
    constructor(tagName = 'div') {
        this.tagName = tagName.toUpperCase();
        this.children = [];
        this.options = [];
        this.value = '';
        this.textContent = '';
        this.innerHTML = '';
        this.style = {};
        this.dataset = {};
        this.classList = new FakeClassList();
        this.listeners = new Map();
        this.attributes = new Map();
        this.isConnected = true;
        this.disabled = false;
        this.checked = false;
        this.hidden = false;
    }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(listener);
    }
    async emit(type) {
        const results = (this.listeners.get(type) || []).map(listener => listener({ target: this }));
        await Promise.all(results);
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    appendChild(child) {
        this.children.push(child);
        if (child?.tagName === 'OPTION') this.options.push(child);
        return child;
    }
    replaceChildren(...children) {
        this.children = [...children];
        this.options = children.filter(child => child?.tagName === 'OPTION');
        this.value = this.options[0]?.value || '';
    }
    add(option) {
        const wasEmpty = this.options.length === 0;
        this.children.push(option);
        this.options.push(option);
        if (wasEmpty) this.value = option.value;
    }
    insertAdjacentElement() {}
    focus() {}
}

/** Container host marked [data-world-creation]; the lock disables its controls. */
function makeHost(controls) {
    return { hidden: false, matches: () => false, querySelectorAll: () => controls };
}

/** Host that is itself a control (e.g. a marked textarea); the lock disables it via matches(). */
function makeSelfHost(control) {
    control.matches = selector => selector.includes('textarea') || selector.includes('input');
    control.querySelectorAll = () => [];
    return control;
}

const worldA = { id: 'world-a', revision: 1, title: 'Alpha' };

function previewResult(world) {
    return {
        revision: world.revision,
        package: { id: world.id, title: world.title, locations: [], geography: { routes: [] } },
    };
}

function createHarness() {
    const picker = new FakeElement('select');
    const preview = new FakeElement('div');
    const createWorldBtn = new FakeElement('button');
    const premise = new FakeElement('textarea');
    premise.value = 'typed premise';
    const worldInstructions = new FakeElement('textarea');
    worldInstructions.value = 'typed instructions';
    const facCount = new FakeElement('input');
    facCount.value = '3';
    const npcCount = new FakeElement('input');
    npcCount.value = '6';
    const economyAnchor = new FakeElement('input');
    economyAnchor.checked = true;
    const startTime = new FakeElement('input');
    startTime.value = '08:00 AM';
    const segButton = new FakeElement('button');
    const startingCircumstances = new FakeElement('textarea');
    startingCircumstances.value = 'opener circumstances';
    const openingInstructions = new FakeElement('textarea');
    openingInstructions.value = 'opener instructions';
    const charName = new FakeElement('input');
    const generateBtn = new FakeElement('button');
    const fillMeBtn = new FakeElement('button');
    const fillPageBtn = new FakeElement('button');
    const fillScope = new FakeElement('select');
    fillScope.value = 'world';
    const campaignSettings = new FakeElement('details');
    const estimateEl = new FakeElement('div');
    const echo = new FakeElement('div');
    echo.dataset.worldTargetEcho = 'adventure';
    const importBrowse = new FakeElement('button');

    const paneControls = [premise, worldInstructions, facCount, npcCount, economyAnchor, startTime,
        startingCircumstances, openingInstructions, charName];

    const hosts = [
        makeHost([segButton, startTime]),
        makeSelfHost(premise),
        makeHost([importBrowse]),
        makeHost([facCount, npcCount]),
        makeSelfHost(worldInstructions),
        makeHost([economyAnchor]),
    ];

    f.importControls = {
        controls: [importBrowse],
        hasSource: () => true,
        getValue: () => ({ source: 'pasted setting', extraInstructions: '', worldBooks: null, chunkTokens: 1000 }),
        setDisabled: vi.fn(flag => { for (const control of f.importControls.controls) control.disabled = Boolean(flag); }),
        validate: () => ({ ok: true }),
        clear: vi.fn(),
        isReading: () => false,
        setStatus: vi.fn(),
    };

    const section = new FakeElement('div');
    const elements = new Map([
        ['[data-aw-pane="review"]', new FakeElement('div')],
        ['#rt-aw-begin-opening', new FakeElement('button')],
        ['#rt-aw-retry-stage', new FakeElement('button')],
        ['#rt-aw-world', picker],
        ['#rt-aw-world-preview', preview],
        ['#rt-aw-create-world', createWorldBtn],
        ['#rt-aw-premise', premise],
        ['#rt-aw-world-instructions', worldInstructions],
        ['#rt-aw-count-fac', facCount],
        ['#rt-aw-count-npc', npcCount],
        ['#rt-aw-economy-anchor', economyAnchor],
        ['#rt-aw-start-time', startTime],
        ['#rt-aw-starting-circumstances', startingCircumstances],
        ['#rt-aw-opening-instructions', openingInstructions],
        ['#rt-quickstart-name', charName],
        ['#rt-aw-generate-play', generateBtn],
        ['#rt-aw-fill-me', fillMeBtn],
        ['#rt-aw-fill-page', fillPageBtn],
        ['#rt-fill-scope', fillScope],
        ['#rt-campaign-world', campaignSettings],
        ['#rt-aw-call-estimate', estimateEl],
        ['#rt-aw-import-host', new FakeElement('div')],
    ]);
    section.querySelector = selector => elements.get(selector) ?? null;
    section.querySelectorAll = selector => {
        if (selector === '.rt-aw-pane input, .rt-aw-pane textarea, .rt-aw-pane select') return paneControls;
        if (selector === '#rt-aw-date-seg button, #rt-aw-clock-seg button') return [segButton];
        return [];
    };
    const root = {
        querySelector: selector => (selector === '#rt-adventure-wizard' ? section : null),
        querySelectorAll: selector => {
            if (selector === '[data-world-creation]') return hosts;
            if (selector === '[data-world-target-echo]') return [echo];
            return [];
        },
    };
    bindAdventureWizardEvents(root);
    return { section, picker, preview, createWorldBtn, premise, worldInstructions, facCount, npcCount,
        economyAnchor, startTime, segButton, startingCircumstances, openingInstructions, charName,
        generateBtn, fillMeBtn, fillPageBtn, fillScope, campaignSettings, estimateEl, echo,
        importBrowse, hosts };
}

async function loadWorlds(harness) {
    await harness.createWorldBtn.emit('click');
    await vi.waitFor(() => expect(f.listSavedWorlds).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));
}

async function selectWorld(harness, worldId) {
    harness.picker.value = worldId;
    await harness.picker.emit('change');
    await vi.waitFor(() => expect(f.previewSavedWorld).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));
}

beforeEach(() => {
    f.listSavedWorlds.mockReset().mockResolvedValue([worldA]);
    f.previewSavedWorld.mockReset().mockResolvedValue(previewResult(worldA));
    f.openWorldLibraryManager.mockReset().mockResolvedValue(undefined);
    f.readOnboardingDraft.mockReset().mockReturnValue(null);
    f.patchOnboardingDraft.mockReset();
    f.clearOnboardingDraft.mockReset();
    f.readStateComponent.mockReset().mockReturnValue({ value: {}, revision: 0, scopeId: 'scope-1' });
    f.estimateAdventureModelCalls.mockReset().mockReturnValue({ uncertain: false, total: 4 });
    f.resolveAdventureStageConnections.mockReset().mockImplementation(() => ({
        canLaunch: true,
        enabledList: [],
        sharedNarratorStages: [],
        unavailableStages: [],
        stages: {
            import: { connectionSettings: null },
            world: { available: true, connectionSettings: { profileId: 'p1' }, profileName: 'Profile One' },
            scenario: { connectionSettings: null },
            character: { connectionSettings: null },
        },
    }));
    f.loadAdventureWizardProfiles.mockReset().mockResolvedValue({ all: [], selectable: [] });
    f.generateAdventureAutofill.mockReset();
    f.refreshCalendarConfiguration.mockReset();
    f.runFull.mockReset();
    f.selectedWorld = null;
    vi.stubGlobal('document', {
        activeElement: null,
        createElement: tagName => new FakeElement(tagName),
    });
    vi.stubGlobal('Option', FakeOption);
    vi.stubGlobal('toastr', { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('Instant Action Advanced saved-world lock', () => {
    it('takes world-creation fields away when a saved world is selected', async () => {
        const harness = createHarness();
        await loadWorlds(harness);
        await selectWorld(harness, worldA.id);

        for (const host of harness.hosts) expect(host.hidden).toBe(true);
        expect(harness.segButton.disabled).toBe(true);
        expect(harness.startTime.disabled).toBe(true);
        expect(harness.premise.disabled).toBe(true);
        expect(harness.importBrowse.disabled).toBe(true);
        expect(harness.facCount.disabled).toBe(true);
        expect(harness.npcCount.disabled).toBe(true);
        expect(harness.worldInstructions.disabled).toBe(true);
        expect(harness.economyAnchor.disabled).toBe(true);
        expect(harness.echo.textContent).toContain('Alpha');
        expect(harness.echo.textContent).toContain('genre follows the world');

        // Character and opening fields stay editable.
        expect(harness.startingCircumstances.disabled).toBe(false);
        expect(harness.openingInstructions.disabled).toBe(false);
        expect(harness.charName.disabled).toBe(false);

        expect(harness.fillScope.value).toBe('character');
        expect(harness.fillPageBtn.disabled).toBe(false);

        // Estimates and stage connections use the neutralized inputs.
        const estimateArgs = f.estimateAdventureModelCalls.mock.calls.at(-1)[0];
        expect(estimateArgs.importInput).toBeNull();
        expect(estimateArgs.counts).toEqual({ LOC: 0, FAC: 0, NPC: 0 });
        expect(estimateArgs.includeEconomy).toBe(false);
        const resolveArgs = f.resolveAdventureStageConnections.mock.calls.at(-1)[0];
        expect(resolveArgs.enabledStages).toEqual({
            import: false, world: false, scenario: true, character: true, opening: true,
        });
    });

    it('neutralizes world-creation inputs in the generation config while a saved world is loaded', async () => {
        const harness = createHarness();
        await loadWorlds(harness);
        await selectWorld(harness, worldA.id);

        await harness.generateBtn.emit('click');
        await vi.waitFor(() => expect(f.runFull).toHaveBeenCalled());
        const config = f.runFull.mock.calls[0][0];
        expect(config.libraryWorld).toEqual({ worldId: 'world-a', revision: 1, title: 'Alpha' });
        expect(config.deferOpening).toBe(true);
        expect(config.premise).toBe('');
        expect(config.worldInstructions).toBe('');
        expect(config.importInput).toBeNull();
        expect(config.counts).toEqual({ LOC: 0, FAC: 0, NPC: 0 });
        expect(config.economyAnchor).toBe(false);
        // Opener and character inputs still flow through untouched.
        expect(config.startingCircumstances).toBe('opener circumstances');
        expect(config.openingInstructions).toBe('opener instructions');
        expect(config.createCharacter).toBe(true);
    });

    it('passes world-creation inputs through for a fresh world', async () => {
        const harness = createHarness();
        await loadWorlds(harness);

        await harness.generateBtn.emit('click');
        await vi.waitFor(() => expect(f.runFull).toHaveBeenCalled());
        const config = f.runFull.mock.calls[0][0];
        expect(config.libraryWorld).toBeNull();
        expect(config.premise).toBe('typed premise');
        expect(config.worldInstructions).toBe('typed instructions');
        expect(config.importInput).toEqual(expect.objectContaining({ source: 'pasted setting' }));
        expect(config.counts).toEqual({ LOC: 0, FAC: 3, NPC: 6 });
        expect(config.economyAnchor).toBe(true);
    });

    it('restores world-creation fields when the saved world is cleared', async () => {
        const harness = createHarness();
        await loadWorlds(harness);
        await selectWorld(harness, worldA.id);
        expect(harness.premise.disabled).toBe(true);

        harness.picker.value = '';
        await harness.picker.emit('change');
        await new Promise(resolve => setTimeout(resolve, 0));

        for (const host of harness.hosts) expect(host.hidden).toBe(false);
        expect(harness.premise.disabled).toBe(false);
        expect(harness.worldInstructions.disabled).toBe(false);
        expect(harness.facCount.disabled).toBe(false);
        expect(harness.npcCount.disabled).toBe(false);
        expect(harness.economyAnchor.disabled).toBe(false);
        expect(harness.startTime.disabled).toBe(false);
        expect(harness.importBrowse.disabled).toBe(false);
        expect(harness.fillPageBtn.disabled).toBe(false);
        expect(harness.echo.textContent).toContain('Using a fresh world');
        // The calendar segment buttons are re-enabled through the calendar refresh path.
        expect(f.refreshCalendarConfiguration).toHaveBeenCalled();
    });

    it('shows inline review and recovery only when the coordinator needs input', () => {
        const { section, generateBtn } = createHarness();
        const review = section.querySelector('[data-aw-pane="review"]');
        const { onStateChange } = f.coordinator.mock.calls.at(-1)[0];
        const initial = f.coordinator.mock.results.at(-1).value.getState();
        expect(review.style.display).toBe('none');
        onStateChange({ ...initial, phase: 'checkpoint-character' });
        expect(review.style.display).toBe('');
        expect(generateBtn.hidden).toBe(true);
        expect(section.querySelector('#rt-aw-begin-opening').style.display).toBe('');
        onStateChange({ ...initial, phase: 'failed' });
        expect(review.style.display).toBe('');
        expect(section.querySelector('#rt-aw-retry-stage').style.display).toBe('');
        onStateChange(initial);
        expect(review.style.display).toBe('none');
        expect(generateBtn.hidden).toBe(false);
    });

    it('offers fresh campaign settings in Manage / Create only without a saved world', async () => {
        const harness = createHarness();
        await loadWorlds(harness);
        expect(f.openWorldLibraryManager.mock.calls.at(-1)[0].campaignSettings).toBe(harness.campaignSettings);
        await selectWorld(harness, worldA.id);
        await harness.createWorldBtn.emit('click');
        await vi.waitFor(() => expect(f.listSavedWorlds).toHaveBeenCalledTimes(2));
        expect(f.openWorldLibraryManager.mock.calls.at(-1)[0].campaignSettings).toBeNull();
    });

    it('rejects a stale world fill target while a saved world is loaded', async () => {
        const harness = createHarness();
        await loadWorlds(harness);
        await selectWorld(harness, worldA.id);

        harness.fillScope.value = 'world';
        await harness.fillPageBtn.emit('click');
        await vi.waitFor(() => expect(globalThis.toastr.warning).toHaveBeenCalled());
        expect(globalThis.toastr.warning.mock.calls[0][0]).toContain('taken away');
        expect(f.generateAdventureAutofill).not.toHaveBeenCalled();
    });

    it('keeps Fill for Me working for character and opener while skipping world fields', async () => {
        const harness = createHarness();
        await loadWorlds(harness);
        await selectWorld(harness, worldA.id);
        f.generateAdventureAutofill.mockResolvedValue({
            genre: 'horror',
            premise: 'AI premise',
            worldInstructions: 'AI instructions',
            countFac: 5,
            countNpc: 2,
            charName: 'Hero',
            startingCircumstances: 'AI circumstances',
            openingInstructions: 'AI opening',
        });

        await harness.fillMeBtn.emit('click');
        await vi.waitFor(() => expect(f.generateAdventureAutofill).toHaveBeenCalled());
        await vi.waitFor(() => expect(harness.charName.value).toBe('Hero'));

        // World-creation fields keep their typed values; character/opener fields fill.
        expect(harness.premise.value).toBe('typed premise');
        expect(harness.worldInstructions.value).toBe('typed instructions');
        expect(harness.facCount.value).toBe('3');
        expect(harness.npcCount.value).toBe('6');
        expect(harness.startingCircumstances.value).toBe('AI circumstances');
        expect(harness.openingInstructions.value).toBe('AI opening');

        // The hidden genre pickers are not flipped by autofill either.
        await harness.generateBtn.emit('click');
        await vi.waitFor(() => expect(f.runFull).toHaveBeenCalled());
        expect(f.runFull.mock.calls.at(-1)[0].genre).toBe('fantasy');
    });
});
