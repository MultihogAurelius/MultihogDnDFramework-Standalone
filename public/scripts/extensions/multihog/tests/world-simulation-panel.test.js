import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    uuidCounter: 0,
    popups: [],
    identity: { state: 'unloaded', chatId: '' },
    characters: { 'char-1': { avatar: 'gm.png' } },
    thisChid: 'char-1',
    promptValue: 'Foo',
    listSimulations: vi.fn(),
    getStatus: vi.fn(),
    getTimeline: vi.fn(),
    listProfiles: vi.fn(),
    exportSim: vi.fn(),
    launchWorld: vi.fn(),
    startSim: vi.fn(),
    advanceSim: vi.fn(),
    setSchedule: vi.fn(),
    openWorldChat: vi.fn(),
    onChanged: vi.fn(),
}));

vi.mock('../../../popup.js', () => ({
    POPUP_TYPE: { TEXT: 1 },
    Popup: class {
        constructor(host, type, text, options) {
            this.host = host;
            this.options = options;
            state.popups.push(this);
        }
        show() {
            return new Promise(resolve => { this.resolveShow = resolve; });
        }
        close(value) { this.resolveShow?.(value); }
    },
}));

vi.mock('../src/ui/settings-popup.js', () => ({ applySettingsThemeToPopup: () => {} }));

vi.mock('../../../multihog/uuid.js', () => ({ generateUuid: () => `uuid-${++state.uuidCounter}` }));

vi.mock('../../../chat-state-client.js', () => ({ getChatIdentity: () => state.identity }));

vi.mock('../../../multihog/world-packages.js', () => ({ openWorldChat: state.openWorldChat }));

vi.mock('../../../../script.js', () => ({ characters: state.characters, this_chid: state.thisChid }));

vi.mock('../../../multihog/world-library-client.js', async importOriginal => {
    const actual = await importOriginal();
    return {
        ...actual,
        listWorldSimulations: state.listSimulations,
        getWorldSimulationStatus: state.getStatus,
        getWorldSimulationTimeline: state.getTimeline,
        listWorldSimulationProfiles: state.listProfiles,
        exportWorldSimulation: state.exportSim,
        launchSavedWorld: state.launchWorld,
        startWorldSimulation: state.startSim,
        advanceWorldSimulation: state.advanceSim,
        setWorldSimulationSchedule: state.setSchedule,
    };
});

/** Minimal DOM stand-in: the panel only stores elements, queries them by selector and
 *  dispatches one captured click listener, so no HTML parsing is required. */
class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.dataset = {};
        this.disabled = false;
        this.value = '';
        this.textContent = '';
        this.queries = new Map();
        this.listeners = new Map();
    }
    set className(value) { this._className = value; }
    get className() { return this._className || ''; }
    set innerHTML(value) { this._innerHTML = value; }
    get innerHTML() { return this._innerHTML || ''; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    querySelector(selector) {
        if (!this.queries.has(selector)) this.queries.set(selector, new FakeElement('div'));
        return this.queries.get(selector);
    }
}

function statusFixture(overrides = {}) {
    return {
        worldId: 'sim-1', revision: 7, scopeRevision: 3, globalRevision: 11,
        componentRevisions: { 'global-config': 2 }, bookRevisions: { 'book-1': 1 },
        status: 'idle', activeRun: null, schedule: null,
        clock: { label: 'Day 1, 08:00' }, journeys: [],
        ...overrides,
    };
}

function exportReceipt(id, revision, title) {
    return { world: { id, revision, title, format: 'multihog-world-library', version: 1 } };
}

async function flush(rounds = 500) {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
}

async function openPanel() {
    const { openIndependentWorldSimulation } = await import('../../../multihog/world-simulation-panel.js');
    const promise = openIndependentWorldSimulation({ worldId: 'lib-1', revision: 4, onChanged: state.onChanged });
    await flush();
    const popup = state.popups[0];
    const host = popup.host;
    return {
        promise, popup, host,
        click: action => host.listeners.get('click')({ target: { closest: () => ({ dataset: { action } }) } }),
    };
}

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    state.uuidCounter = 0;
    state.popups = [];
    state.identity = { state: 'unloaded', chatId: '' };
    state.promptValue = 'Foo';
    for (const fn of [state.listSimulations, state.getStatus, state.getTimeline, state.listProfiles,
        state.exportSim, state.launchWorld, state.startSim, state.advanceSim, state.setSchedule,
        state.openWorldChat, state.onChanged]) fn.mockReset();
    state.listSimulations.mockResolvedValue([{
        simulationId: 'sim-1', worldId: 'sim-1', libraryWorldId: 'lib-1', libraryRevision: 4,
        title: 'Sim World', revision: 5, status: 'idle', chatId: null, schedule: null,
    }]);
    state.getStatus.mockResolvedValue(statusFixture());
    state.getTimeline.mockResolvedValue([]);
    state.listProfiles.mockResolvedValue([{ id: 'prof-1', name: 'Profile', revision: 2 }]);
    state.launchWorld.mockImplementation(async args => ({ chatId: args.chatId, name: args.name }));
    state.openWorldChat.mockImplementation(async ({ chatId }) => { state.identity = { state: 'loaded', chatId }; });
    globalThis.document = { createElement: tag => new FakeElement(tag) };
    globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
    globalThis.prompt = vi.fn(() => state.promptValue);
});

afterEach(async () => {
    for (const popup of state.popups) popup.close();
    await flush();
    vi.useRealTimers();
    delete globalThis.document;
    delete globalThis.Option;
    delete globalThis.prompt;
});

describe('world simulation panel export & launch retry identities', () => {
    it('retries an uncertain launch against the same exported world and launch mutation identity', async () => {
        const panel = await openPanel();
        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        state.launchWorld.mockRejectedValueOnce(new Error('launch response lost'));
        await panel.click('launch');
        expect(state.exportSim).toHaveBeenCalledTimes(1);
        expect(state.launchWorld).toHaveBeenCalledTimes(1);

        state.exportSim.mockResolvedValueOnce(exportReceipt('w2', 4, 'Foo'));
        await panel.click('launch');

        expect(state.exportSim).toHaveBeenCalledTimes(1);
        const launches = state.launchWorld.mock.calls.map(call => call[0]);
        expect(launches).toHaveLength(2);
        expect(launches[0].worldId).toBe('w1');
        expect(launches[1].worldId).toBe('w1');
        expect(launches[1].chatId).toBe(launches[0].chatId);
        expect(launches[1].mutationId).toBe(launches[0].mutationId);
        expect(state.onChanged).toHaveBeenCalledTimes(1);
        panel.popup.close();
        await panel.promise;
    });

    it('replays the pinned export mutation when a launch retry follows an uncertain export failure and a refresh', async () => {
        const panel = await openPanel();
        state.exportSim.mockRejectedValueOnce(new Error('socket hang up'));
        await panel.click('launch');
        expect(state.exportSim).toHaveBeenCalledTimes(1);

        state.getStatus.mockResolvedValueOnce(statusFixture({ revision: 8, globalRevision: 12 }));
        await panel.click('refresh');

        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        await panel.click('launch');

        const exports = state.exportSim.mock.calls.map(call => call[0]);
        expect(exports).toHaveLength(2);
        expect(exports[1].mutationId).toBe(exports[0].mutationId);
        expect(exports[1].expectedWorldRevision).toBe(exports[0].expectedWorldRevision);
        expect(exports[1].expectedGlobalRevision).toBe(exports[0].expectedGlobalRevision);
        expect(state.launchWorld.mock.calls[0][0].worldId).toBe('w1');
        panel.popup.close();
        await panel.promise;
    });

    it('starts a new operation when Export & launch is clicked again after a successful launch', async () => {
        const panel = await openPanel();
        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        await panel.click('launch');
        expect(state.onChanged).toHaveBeenCalledTimes(1);

        state.exportSim.mockResolvedValueOnce(exportReceipt('w2', 4, 'Foo'));
        await panel.click('launch');

        const exports = state.exportSim.mock.calls.map(call => call[0]);
        expect(exports).toHaveLength(2);
        expect(exports[1].mutationId).not.toBe(exports[0].mutationId);
        expect(state.launchWorld.mock.calls[1][0].worldId).toBe('w2');
        panel.popup.close();
        await panel.promise;
    });

    it('starts a new operation when the world name changes after an uncertain launch failure', async () => {
        const panel = await openPanel();
        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        state.launchWorld.mockRejectedValueOnce(new Error('launch response lost'));
        await panel.click('launch');

        state.promptValue = 'Bar';
        state.exportSim.mockResolvedValueOnce(exportReceipt('w2', 4, 'Bar'));
        await panel.click('launch');

        const exports = state.exportSim.mock.calls.map(call => call[0]);
        expect(exports).toHaveLength(2);
        expect(exports[1].name).toBe('Bar');
        expect(exports[1].mutationId).not.toBe(exports[0].mutationId);
        expect(state.launchWorld.mock.calls[1][0].worldId).toBe('w2');
        panel.popup.close();
        await panel.promise;
    });

    it('starts a fresh export when another action advanced the world after an uncertain launch failure', async () => {
        const panel = await openPanel();
        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        state.launchWorld.mockRejectedValueOnce(new Error('launch response lost'));
        await panel.click('launch');

        panel.host.querySelector('[data-profile]').value = 'prof-1';
        panel.host.querySelector('[data-hours]').value = '8';
        state.advanceSim.mockResolvedValueOnce({ result: { run: { jobs: [{ output: { timeLabel: 'Day 1, 16:00' } }] } } });
        state.getStatus.mockResolvedValueOnce(statusFixture({ revision: 8, globalRevision: 12 }));
        await panel.click('advance');

        state.exportSim.mockResolvedValueOnce(exportReceipt('w2', 4, 'Foo'));
        await panel.click('launch');

        const exports = state.exportSim.mock.calls.map(call => call[0]);
        expect(exports).toHaveLength(2);
        expect(exports[1].expectedWorldRevision).toBe(8);
        expect(exports[1].mutationId).not.toBe(exports[0].mutationId);
        expect(state.launchWorld.mock.calls[1][0].worldId).toBe('w2');
        panel.popup.close();
        await panel.promise;
    });

    it('replays the pinned export mutation when retrying Export after an uncertain failure and a refresh', async () => {
        const panel = await openPanel();
        state.exportSim.mockRejectedValueOnce(new Error('socket hang up'));
        await panel.click('export');

        state.getStatus.mockResolvedValueOnce(statusFixture({ revision: 8, globalRevision: 12 }));
        await panel.click('refresh');

        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        await panel.click('export');

        const exports = state.exportSim.mock.calls.map(call => call[0]);
        expect(exports).toHaveLength(2);
        expect(exports[1].mutationId).toBe(exports[0].mutationId);
        expect(exports[1].expectedWorldRevision).toBe(exports[0].expectedWorldRevision);
        expect(state.onChanged).toHaveBeenCalledTimes(1);
        panel.popup.close();
        await panel.promise;
    });

    it('starts a fresh export after a definitive export rejection', async () => {
        const panel = await openPanel();
        state.exportSim.mockRejectedValueOnce(Object.assign(new Error('revision conflict'),
            { status: 409, code: 'REVISION_CONFLICT' }));
        await panel.click('launch');

        state.getStatus.mockResolvedValueOnce(statusFixture({ revision: 8, globalRevision: 12 }));
        await panel.click('refresh');

        state.exportSim.mockResolvedValueOnce(exportReceipt('w2', 4, 'Foo'));
        await panel.click('launch');

        const exports = state.exportSim.mock.calls.map(call => call[0]);
        expect(exports).toHaveLength(2);
        expect(exports[1].expectedWorldRevision).toBe(8);
        expect(exports[1].mutationId).not.toBe(exports[0].mutationId);
        panel.popup.close();
        await panel.promise;
    });

    it('keeps the unresolved launch identity when the name prompt is cancelled', async () => {
        const panel = await openPanel();
        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        state.launchWorld.mockRejectedValueOnce(new Error('launch response lost'));
        await panel.click('launch');

        state.promptValue = null;
        await panel.click('launch');
        expect(state.exportSim).toHaveBeenCalledTimes(1);
        expect(state.launchWorld).toHaveBeenCalledTimes(1);

        state.promptValue = 'Foo';
        state.exportSim.mockResolvedValue(exportReceipt('w2', 4, 'Foo'));
        await panel.click('launch');

        expect(state.exportSim).toHaveBeenCalledTimes(1);
        const launches = state.launchWorld.mock.calls.map(call => call[0]);
        expect(launches).toHaveLength(2);
        expect(launches[1].worldId).toBe('w1');
        expect(launches[1].mutationId).toBe(launches[0].mutationId);
        panel.popup.close();
        await panel.promise;
    });

    it('keeps the unresolved launch identity when another action fails', async () => {
        const panel = await openPanel();
        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        state.launchWorld.mockRejectedValueOnce(new Error('launch response lost'));
        await panel.click('launch');

        panel.host.querySelector('[data-profile]').value = 'prof-1';
        panel.host.querySelector('[data-hours]').value = '8';
        state.advanceSim.mockRejectedValueOnce(new Error('tick failed'));
        await panel.click('advance');

        state.exportSim.mockResolvedValue(exportReceipt('w2', 4, 'Foo'));
        await panel.click('launch');

        expect(state.exportSim).toHaveBeenCalledTimes(1);
        const launches = state.launchWorld.mock.calls.map(call => call[0]);
        expect(launches).toHaveLength(2);
        expect(launches[1].worldId).toBe('w1');
        expect(launches[1].mutationId).toBe(launches[0].mutationId);
        panel.popup.close();
        await panel.promise;
    });

    it('starts a fresh export when Export is clicked again after a successful export and a refresh', async () => {
        const panel = await openPanel();
        state.exportSim.mockResolvedValueOnce(exportReceipt('w1', 3, 'Foo'));
        await panel.click('export');
        expect(state.onChanged).toHaveBeenCalledTimes(1);

        state.getStatus.mockResolvedValueOnce(statusFixture({ revision: 8, globalRevision: 12 }));
        await panel.click('refresh');

        state.exportSim.mockResolvedValueOnce(exportReceipt('w2', 4, 'Foo'));
        await panel.click('export');

        const exports = state.exportSim.mock.calls.map(call => call[0]);
        expect(exports).toHaveLength(2);
        expect(exports[1].expectedWorldRevision).toBe(8);
        expect(exports[1].mutationId).not.toBe(exports[0].mutationId);
        panel.popup.close();
        await panel.promise;
    });
});
