import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POPUP_RESULT } from '../../../popup.js';

const state = vi.hoisted(() => ({
    popups: [],
    openPromises: [],
    identity: null,
    viewController: null,
    scopeId: 'scope-A',
    componentRevisions: {},
    globalRevision: 7,
    inspectCalls: 0,
    inspectImpl: null,
    resolveInspect: null,
    exportCampaignWorldAs: vi.fn(),
}));

vi.mock('../../../../script.js', () => ({
    getCurrentChatName: () => 'Chat A',
    getRequestHeaders: () => ({}),
}));

vi.mock('../../../chat-state-client.js', () => ({
    getChatIdentity: () => ({ ...state.identity }),
    getChatViewSignal: () => state.viewController.signal,
}));

vi.mock('../../../popup.js', () => ({
    POPUP_TYPE: { TEXT: 1, CONFIRM: 2 },
    POPUP_RESULT: { AFFIRMATIVE: 'affirmative', CANCELLED: 'cancelled' },
    Popup: class {
        constructor(host, type, text, options) {
            this.host = host;
            this.options = options;
            this.dlg = new FakeElement('div');
            state.popups.push(this);
        }
        show() {
            return new Promise(resolve => { this.resolveShow = resolve; });
        }
        close(value) { this.resolveShow?.(value); }
    },
}));

vi.mock('../../../chat-submission-service.js', () => ({ submitEvolutionTask: vi.fn() }));

vi.mock('../../../multihog/api-fetch.js', () => ({
    multihogFetchJson: path => Promise.resolve(
        String(path).includes('timeline') || String(path).includes('branches') ? [] : {}),
}));

vi.mock('../../../multihog/campaign-lore-views.js', () => ({
    readCampaignMaps: () => Promise.resolve({ sites: [] }),
}));

vi.mock('../../../multihog/studio-assistant.js', () => ({ askStudio: vi.fn() }));

vi.mock('../../../multihog/uuid.js', () => ({ generateUuid: () => 'uuid-1' }));

vi.mock('../../../multihog/mutation-envelope.js', () => ({
    createMutationEnvelopeStore: () => ({
        get: (key, makeArgs) => makeArgs(),
        acknowledge: () => {},
        fail: () => {},
    }),
}));

vi.mock('../../../multihog/world-review.js', () => ({
    createGeographyDraft: vi.fn(),
    mountReview: vi.fn(),
    parseGeographyDraft: vi.fn(),
}));

vi.mock('../../../multihog/world-chart.js', () => ({ mountWorldChart: vi.fn() }));

vi.mock('../src/state/sqlite-state-store.js', () => ({
    flushStateSaves: () => Promise.resolve(),
    getCampaignComponentRevision: (chatId, component) => state.componentRevisions[component] || 0,
    readStateComponent: (component, { fields = [] } = {}) => ({
        component,
        revision: component === 'global-config' ? state.globalRevision : (state.componentRevisions[component] || 0),
        value: component === 'map' ? { mapEvolutionJourneys: [] } : {},
    }),
}));

vi.mock('../map-evolution-debug.js', () => ({
    currentCampaignTimeMinutes: () => 480,
    currentCampaignTimeLabel: () => 'Day 1, 08:00',
    delayJourney: vi.fn(),
    setCampaignTimeLabel: vi.fn(),
}));

vi.mock('../map-evolution-curveballs.js', () => ({
    readEvolutionCurveballSettings: () => ({ enabled: false }),
}));

vi.mock('../world-simulation.js', () => ({
    simulationEntry: () => ({ guidance: '', exportable: true, run: false }),
    filterTimeline: () => [],
    runSimulation: vi.fn(),
    simulationSchedule: () => ({ label: 'Schedule' }),
}));

vi.mock('../../../multihog/lore-catalog.js', () => ({
    readCampaignLoreContext: () => (state.identity?.state === 'loaded' && state.identity?.chatId
        ? { chatId: state.identity.chatId, scopeId: state.scopeId, signal: state.viewController.signal }
        : null),
}));

vi.mock('../../../multihog/adventure-wizard-client.js', () => ({
    inspectAdventureScopeState: () => {
        state.inspectCalls++;
        return state.inspectImpl();
    },
}));

vi.mock('../../../multihog/world-library-client.js', () => ({
    exportCampaignWorldAs: args => state.exportCampaignWorldAs(args),
    requireWorldExportReceipt: result => result,
}));

/** Minimal DOM stand-in: the panel only stores elements, queries them by selector and
 *  dispatches one captured click handler, so no HTML parsing is required. */
class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.dataset = {};
        this.value = '';
        this.textContent = '';
        this.checked = false;
        this.disabled = false;
        this.hidden = false;
        this.inert = false;
        this.queries = new Map();
        this.classList = { add() {}, remove() {}, toggle() {} };
    }
    set className(value) { this._className = value; }
    get className() { return this._className || ''; }
    set innerHTML(value) { this._innerHTML = value; }
    get innerHTML() { return this._innerHTML || ''; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    querySelector(selector) {
        if (!this.queries.has(selector)) this.queries.set(selector, new FakeElement('div'));
        return this.queries.get(selector);
    }
    querySelectorAll() { return []; }
}

function scopeFixture(overrides = {}) {
    return { chatId: 'chat-A', scopeId: 'scope-A', scopeRevision: 5, bookRevisions: { 'book-1': 2 }, entries: [], ...overrides };
}

/** Mirror chat-state-client navigation: abort the current view, then load another chat. */
function navigateTo(chatId) {
    state.viewController.abort();
    state.viewController = new AbortController();
    state.identity = { chatId, name: chatId, revision: 1, loadToken: `token-${chatId}`, state: 'loaded', conflict: null };
    state.scopeId = `scope-${chatId}`;
}

function deferInspect() {
    state.inspectImpl = () => new Promise(resolve => { state.resolveInspect = resolve; });
}

async function flush(rounds = 500) {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
}

async function settle() {
    await flush();
    await new Promise(resolve => setTimeout(resolve, 0));
    await flush();
}

async function waitFor(check, label) {
    for (let i = 0; i < 50; i++) {
        if (check()) return;
        await settle();
    }
    throw new Error(`Timed out waiting for ${label}.`);
}

async function openPanel() {
    const { openWorldSimulation } = await import('../src/ui/panel/world-simulation.js');
    const promise = openWorldSimulation();
    state.openPromises.push(promise);
    await waitFor(() => state.popups.length >= 1, 'simulation dialog');
    const dialog = state.popups[0];
    return {
        promise,
        host: dialog.host,
        click: action => dialog.host.onclick({ target: { closest: () => ({ dataset: { action } }) } }),
        status: () => dialog.host.querySelector('[role=status]').textContent,
    };
}

async function beginExport(panel) {
    const clickPromise = panel.click('export');
    await waitFor(() => state.popups.length >= 2, 'export confirmation popup');
    const exportPopup = state.popups[1];
    exportPopup.host.querySelector('[data-export-name]').value = 'My World';
    return { clickPromise, exportPopup };
}

/** Confirm the export dialog and hold the scope inspection open for a deterministic race. */
async function confirmExport(exportPopup) {
    deferInspect();
    exportPopup.close(POPUP_RESULT.AFFIRMATIVE);
    await waitFor(() => state.inspectCalls === 1, 'scope inspection');
}

beforeEach(() => {
    vi.resetModules();
    state.popups = [];
    state.openPromises = [];
    state.identity = { chatId: 'chat-A', name: 'Chat A', revision: 3, loadToken: 'token-A', state: 'loaded', conflict: null };
    state.viewController = new AbortController();
    state.scopeId = 'scope-A';
    state.componentRevisions = { 'campaign-config': 2, scheduler: 4, map: 6, tracker: 8 };
    state.globalRevision = 7;
    state.inspectCalls = 0;
    state.resolveInspect = null;
    state.inspectImpl = () => Promise.resolve(scopeFixture());
    state.exportCampaignWorldAs.mockReset();
    state.exportCampaignWorldAs.mockResolvedValue({
        world: { id: 'world-1', revision: 1, title: 'My World', format: 'multihog-world-library', version: 1 },
    });
    globalThis.document = { createElement: tag => new FakeElement(tag) };
    globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
});

afterEach(async () => {
    for (const popup of state.popups) popup.close();
    await flush();
    for (const promise of state.openPromises) await promise;
    delete globalThis.document;
    delete globalThis.Option;
});

describe('world simulation panel export retarget fence', () => {
    it('exports the pinned campaign when the scope inspection completes without changes', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        await confirmExport(exportPopup);
        state.resolveInspect(scopeFixture());
        await clickPromise;

        expect(state.exportCampaignWorldAs).toHaveBeenCalledTimes(1);
        const args = state.exportCampaignWorldAs.mock.calls[0][0];
        expect(args).toMatchObject({
            chatId: 'chat-A',
            expectedChatRevision: 3,
            loadToken: 'token-A',
            expectedScopeRevision: 5,
            expectedGlobalRevision: 7,
            componentRevisions: { 'campaign-config': 2, scheduler: 4, map: 6, tracker: 8 },
            bookRevisions: { 'book-1': 2 },
            name: 'My World',
        });
        expect(panel.status()).toContain('world-1');
    });

    it('never exports a different chat after navigation during confirmation', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        navigateTo('chat-B');
        state.inspectImpl = () => Promise.resolve(scopeFixture({ chatId: 'chat-B', scopeId: 'scope-chat-B' }));
        exportPopup.close(POPUP_RESULT.AFFIRMATIVE);
        await clickPromise;

        expect(state.exportCampaignWorldAs).not.toHaveBeenCalled();
        expect(panel.status()).toContain('The active world changed');
    });

    it('never exports when the active chat changes during scope inspection', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        await confirmExport(exportPopup);
        navigateTo('chat-B');
        state.resolveInspect(scopeFixture());
        await clickPromise;

        expect(state.exportCampaignWorldAs).not.toHaveBeenCalled();
        expect(panel.status()).toBe('The active world changed during export inspection.');
    });

    it('never exports when the lore scope is retargeted during scope inspection', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        await confirmExport(exportPopup);
        state.scopeId = 'scope-B';
        state.resolveInspect(scopeFixture());
        await clickPromise;

        expect(state.exportCampaignWorldAs).not.toHaveBeenCalled();
        expect(panel.status()).toBe('The campaign lore scope changed during export inspection.');
    });

    it('never exports when the chat revision changes during scope inspection', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        await confirmExport(exportPopup);
        state.identity = { ...state.identity, revision: 4 };
        state.resolveInspect(scopeFixture());
        await clickPromise;

        expect(state.exportCampaignWorldAs).not.toHaveBeenCalled();
        expect(panel.status()).toBe('The active world changed during export inspection.');
    });

    it('never exports when the load token changes during scope inspection', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        await confirmExport(exportPopup);
        state.identity = { ...state.identity, loadToken: 'token-A2' };
        state.resolveInspect(scopeFixture());
        await clickPromise;

        expect(state.exportCampaignWorldAs).not.toHaveBeenCalled();
        expect(panel.status()).toBe('The active world changed during export inspection.');
    });

    it('never exports when a component revision changes during scope inspection', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        await confirmExport(exportPopup);
        state.componentRevisions = { ...state.componentRevisions, tracker: 9 };
        state.resolveInspect(scopeFixture());
        await clickPromise;

        expect(state.exportCampaignWorldAs).not.toHaveBeenCalled();
        expect(panel.status()).toBe('The campaign state changed during export inspection.');
    });

    it('never exports when the global revision changes during scope inspection', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        await confirmExport(exportPopup);
        state.globalRevision = 8;
        state.resolveInspect(scopeFixture());
        await clickPromise;

        expect(state.exportCampaignWorldAs).not.toHaveBeenCalled();
        expect(panel.status()).toBe('The campaign state changed during export inspection.');
    });

    it('never exports when the chat view signal is invalidated during scope inspection', async () => {
        const panel = await openPanel();
        const { clickPromise, exportPopup } = await beginExport(panel);
        await confirmExport(exportPopup);
        state.viewController.abort();
        state.viewController = new AbortController();
        state.resolveInspect(scopeFixture());
        await clickPromise;

        expect(state.exportCampaignWorldAs).not.toHaveBeenCalled();
        expect(panel.status()).toBe('The active world changed during export inspection.');
    });
});
