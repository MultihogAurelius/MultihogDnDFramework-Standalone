import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
    listSavedWorlds: vi.fn(),
    previewSavedWorld: vi.fn(),
    openWorldLibraryManager: vi.fn(),
    readOnboardingDraft: vi.fn(),
    patchOnboardingDraft: vi.fn(),
    clearOnboardingDraft: vi.fn(),
    readStateComponent: vi.fn(),
    abortControllers: [],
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
    createWorldImportControls: vi.fn(),
    executeWorldImport: vi.fn(),
}));
vi.mock('../../../multihog/adventure-wizard-client.js', () => ({
    WIZARD_CONNECTION_GLOBAL_FIELDS: [],
    buildCharacterWorldContext: vi.fn(),
    buildWizardOpeningInstruction: vi.fn(),
    commitAdventureEntityBatch: vi.fn(),
    commitAdventureIntegrationBatch: vi.fn(),
    estimateAdventureModelCalls: () => ({ uncertain: false, total: 0 }),
    generateAdventureAutofill: vi.fn(),
    generateAdventureEconomyAnchor: vi.fn(),
    generateAdventureEntityBatch: vi.fn(),
    generateAdventureIntegration: vi.fn(),
    generateAdventureScenario: vi.fn(),
    injectInitialTimeBlock: vi.fn(),
    inspectAdventureScopeState: vi.fn(),
    loadAdventureWizardProfiles: vi.fn(async () => ({ all: [], selectable: [] })),
    planAdventureWorldRoutes: vi.fn(),
    revealAdventureInitialWorld: vi.fn(),
    readAdventureLoreEntries: vi.fn(),
    readLiveNarratorConnectionInfo: () => null,
    resolveAdventureStageConnections: () => ({
        canLaunch: true,
        enabledList: [],
        sharedNarratorStages: [],
        unavailableStages: [],
        stages: {
            import: { connectionSettings: null },
            world: { connectionSettings: null },
            scenario: { connectionSettings: null },
            character: { connectionSettings: null },
        },
    }),
}));
vi.mock('../../../chat-submission-service.js', () => ({ startOpeningNarrative: vi.fn() }));
vi.mock('../../../multihog/generation-failure.js', () => ({ isServerGenerationFailureHandled: () => false }));
vi.mock('../../../multihog/calendar-configuration-contract.js', () => ({ CALENDAR_FIELDS: [] }));
vi.mock('../../../multihog/calendar-configuration.js', () => ({ refreshCalendarConfiguration: vi.fn() }));
vi.mock('../../../multihog/economy-anchor-editor.js', () => ({ syncEconomyAnchorView: vi.fn() }));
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
    createAdventureWizardCoordinator: () => ({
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
        runFull: vi.fn(),
        continueFromCheckpoint: vi.fn(),
        retryFailedStage: vi.fn(),
        regenerateScenario: vi.fn(),
        updateScenarioDraft: vi.fn(),
        cancel: vi.fn(),
        reset: vi.fn(() => true),
    }),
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

const NativeAbortController = globalThis.AbortController;
const worldA = { id: 'world-a', revision: 1, title: 'Alpha' };
const worldB = { id: 'world-b', revision: 2, title: 'Beta' };

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function previewResult(world) {
    return {
        revision: world.revision,
        package: { id: world.id, title: world.title, locations: [], geography: { routes: [] } },
    };
}

async function flushAsync() {
    await new Promise(resolve => setTimeout(resolve, 0));
}

function createHarness() {
    const picker = new FakeElement('select');
    const preview = new FakeElement('div');
    const createWorldBtn = new FakeElement('button');
    const premise = new FakeElement('textarea');
    const section = new FakeElement('div');
    const elements = new Map([
        ['#rt-aw-world', picker],
        ['#rt-aw-world-preview', preview],
        ['#rt-aw-create-world', createWorldBtn],
        ['#rt-aw-premise', premise],
    ]);
    section.querySelector = selector => elements.get(selector) || null;
    section.querySelectorAll = () => [];
    const root = { querySelector: selector => selector === '#rt-adventure-wizard' ? section : null };
    bindAdventureWizardEvents(root);
    return { section, picker, preview, createWorldBtn, premise };
}

async function startRefresh(harness) {
    const callCount = f.listSavedWorlds.mock.calls.length;
    await harness.createWorldBtn.emit('click');
    await vi.waitFor(() => expect(f.listSavedWorlds).toHaveBeenCalledTimes(callCount + 1));
    return { request: f.listSavedWorlds.mock.results.at(-1).value };
}

async function selectWorld(harness, worldId) {
    const callCount = f.previewSavedWorld.mock.calls.length;
    harness.picker.value = worldId;
    await harness.picker.emit('change');
    await vi.waitFor(() => expect(f.previewSavedWorld).toHaveBeenCalledTimes(callCount + 1));
    return { request: f.previewSavedWorld.mock.results.at(-1).value };
}

async function resolveRequest(request, value) {
    request.resolve(value);
    await request.promise;
    await flushAsync();
}

beforeEach(() => {
    vi.clearAllMocks();
    f.listSavedWorlds.mockReset();
    f.previewSavedWorld.mockReset();
    f.openWorldLibraryManager.mockReset().mockResolvedValue(undefined);
    f.readOnboardingDraft.mockReset().mockReturnValue(null);
    f.patchOnboardingDraft.mockReset();
    f.clearOnboardingDraft.mockReset();
    f.readStateComponent.mockReset().mockReturnValue({ value: {}, revision: 0, scopeId: 'scope-1' });
    f.abortControllers.length = 0;
    vi.stubGlobal('document', {
        activeElement: null,
        createElement: tagName => new FakeElement(tagName),
    });
    vi.stubGlobal('Option', FakeOption);
    vi.stubGlobal('AbortController', class extends NativeAbortController {
        constructor(...args) {
            super(...args);
            f.abortControllers.push(this);
        }
    });
    vi.stubGlobal('toastr', { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('Create Adventure world controller hostile async ordering', () => {
    it('does not let a stale list response overwrite a newer world selection', async () => {
        const harness = createHarness();
        f.listSavedWorlds.mockResolvedValueOnce([worldA, worldB]);
        const initialList = (await startRefresh(harness)).request;
        await initialList;
        await flushAsync();
        f.patchOnboardingDraft.mockClear();

        const staleList = deferred();
        f.listSavedWorlds.mockImplementationOnce(() => staleList.promise);
        await startRefresh(harness);
        const preview = deferred();
        f.previewSavedWorld.mockImplementationOnce(() => preview.promise);
        await selectWorld(harness, worldB.id);

        await resolveRequest(staleList, [worldA]);
        await resolveRequest(preview, previewResult(worldB));

        expect(harness.picker.value).toBe(worldB.id);
        expect(harness.preview.textContent).toContain('Beta');
        expect(f.patchOnboardingDraft).toHaveBeenLastCalledWith('adventureWizard', expect.objectContaining({
            worldId: worldB.id,
            worldRevision: worldB.revision,
        }));
    });

    it('does not paint or save a preview after the section disconnects', async () => {
        const harness = createHarness();
        f.listSavedWorlds.mockResolvedValueOnce([worldA]);
        const initialList = (await startRefresh(harness)).request;
        await initialList;
        await flushAsync();
        f.patchOnboardingDraft.mockClear();

        const preview = deferred();
        f.previewSavedWorld.mockImplementationOnce(() => preview.promise);
        await selectWorld(harness, worldA.id);
        const savesBeforeResponse = f.patchOnboardingDraft.mock.calls.length;
        const loadingText = harness.preview.textContent;

        harness.section.isConnected = false;
        await resolveRequest(preview, previewResult(worldA));

        expect(harness.preview.textContent).toBe(loadingText);
        expect(f.patchOnboardingDraft).toHaveBeenCalledTimes(savesBeforeResponse);
    });

    it('does not paint or save a preview after its controller is aborted without a newer serial', async () => {
        const harness = createHarness();
        f.listSavedWorlds.mockResolvedValueOnce([worldA]);
        const initialList = (await startRefresh(harness)).request;
        await initialList;
        await flushAsync();
        f.patchOnboardingDraft.mockClear();

        const preview = deferred();
        f.previewSavedWorld.mockImplementationOnce(() => preview.promise);
        await selectWorld(harness, worldA.id);
        const savesBeforeResponse = f.patchOnboardingDraft.mock.calls.length;
        const loadingText = harness.preview.textContent;

        f.abortControllers.at(-1).abort();
        await resolveRequest(preview, previewResult(worldA));

        expect(harness.preview.textContent).toBe(loadingText);
        expect(f.patchOnboardingDraft).toHaveBeenCalledTimes(savesBeforeResponse);
    });

    it('preserves a draft with a pending installed chat identity across reload', () => {
        f.readOnboardingDraft.mockReturnValue({ chatId: 'old-chat', launchedChatId: 'installed-chat', premise: 'Keep this draft' });
        const harness = createHarness();
        expect(f.clearOnboardingDraft).not.toHaveBeenCalled();
        expect(harness.premise.value).toBe('Keep this draft');
    });

    it('retains the pending installed identity when ordinary draft fields are saved', async () => {
        f.readOnboardingDraft.mockReturnValue({ launchedChatId: 'installed-chat' });
        const harness = createHarness();
        f.patchOnboardingDraft.mockClear();
        harness.premise.value = 'Edited premise';
        await harness.premise.emit('input');
        expect(f.patchOnboardingDraft).toHaveBeenLastCalledWith('adventureWizard', expect.objectContaining({
            launchedChatId: 'installed-chat', premise: 'Edited premise',
        }));
    });
});
