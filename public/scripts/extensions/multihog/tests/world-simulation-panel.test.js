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
    previewWorld: vi.fn(),
    exportSim: vi.fn(),
    launchWorld: vi.fn(),
    startSim: vi.fn(),
    advanceSim: vi.fn(),
    cancelSim: vi.fn(),
    setSchedule: vi.fn(),
    openWorldChat: vi.fn(),
    onChanged: vi.fn(),
    storage: new Map(),
}));

vi.mock('../../../popup.js', () => ({
    POPUP_TYPE: { TEXT: 1, CONFIRM: 2 },
    POPUP_RESULT: { AFFIRMATIVE: 1, CANCELLED: 0 },
    Popup: class {
        constructor(host, type, text, options) {
            this.host = host;
            this.type = type;
            this.options = options;
            state.popups.push(this);
        }
        show() {
            // Auto-drive themed text prompt popups using state.promptValue (matching prior window.prompt tests).
            if (this.type === 2) {
                const input = findByAttr(this.host, 'promptInput');
                if (state.promptValue === null) return Promise.resolve(0);
                if (input) input.value = state.promptValue;
                return Promise.resolve(1);
            }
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
        previewSavedWorld: state.previewWorld,
        exportWorldSimulation: state.exportSim,
        launchSavedWorld: state.launchWorld,
        startWorldSimulation: state.startSim,
        advanceWorldSimulation: state.advanceSim,
        cancelWorldSimulationTick: state.cancelSim,
        setWorldSimulationSchedule: state.setSchedule,
    };
});

function findByAttr(root, datasetKey) {
    if (!root) return null;
    if (root.dataset && Object.hasOwn(root.dataset, datasetKey)) return root;
    for (const child of root.children || []) {
        const match = findByAttr(child, datasetKey);
        if (match) return match;
    }
    return null;
}

/** Minimal DOM stand-in supporting elements, classList, dataset, attributes, and events. */
class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.dataset = {};
        this.attributes = new Map();
        this.classes = new Set();
        this.disabled = false;
        this.hidden = false;
        this.open = false;
        this.value = '';
        this.textContent = '';
        this.queries = new Map();
        this.listeners = new Map();
        this.classList = {
            add: (...names) => names.forEach(n => this.classes.add(n)),
            remove: (...names) => names.forEach(n => this.classes.delete(n)),
            toggle: (name, force) => {
                const next = force !== undefined ? Boolean(force) : !this.classes.has(name);
                if (next) this.classes.add(name);
                else this.classes.delete(name);
                return next;
            },
            contains: name => this.classes.has(name),
        };
    }
    set className(value) {
        this._className = value;
        this.classes = new Set(String(value || '').split(/\s+/).filter(Boolean));
    }
    get className() { return this._className || ''; }
    set innerHTML(value) { this._innerHTML = value; }
    get innerHTML() { return this._innerHTML || ''; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    dispatch(type, event = {}) { this.listeners.get(type)?.(event); }
    querySelector(selector) {
        if (!this.queries.has(selector)) this.queries.set(selector, new FakeElement('div'));
        return this.queries.get(selector);
    }
    querySelectorAll(selector) {
        if (selector !== 'details[open][data-chronicle-key]') return [];
        return this.children.flatMap(child => [
            ...(child.tagName === 'details' && child.open && child.dataset.chronicleKey ? [child] : []),
            ...child.querySelectorAll(selector),
        ]);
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
        click: (action, extraDataset = {}) => host.listeners.get('click')({
            target: { closest: () => ({ dataset: { action, ...extraDataset } }) },
        }),
    };
}

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    state.uuidCounter = 0;
    state.popups = [];
    state.storage.clear();
    state.identity = { state: 'unloaded', chatId: '' };
    state.promptValue = 'Foo';
    for (const fn of [state.listSimulations, state.getStatus, state.getTimeline, state.listProfiles,
        state.previewWorld, state.exportSim, state.launchWorld, state.startSim, state.advanceSim, state.cancelSim,
        state.setSchedule, state.openWorldChat, state.onChanged]) fn.mockReset();
    state.listSimulations.mockResolvedValue([{
        simulationId: 'sim-1', worldId: 'sim-1', libraryWorldId: 'lib-1', libraryRevision: 4,
        title: 'Sim World', revision: 5, status: 'idle', chatId: null, schedule: null,
    }]);
    state.getStatus.mockResolvedValue(statusFixture());
    state.getTimeline.mockResolvedValue([]);
    state.listProfiles.mockResolvedValue([{ id: 'prof-1', name: 'Profile', revision: 2 }]);
    state.previewWorld.mockRejectedValue(new Error('no preview in test'));
    state.launchWorld.mockImplementation(async args => ({ chatId: args.chatId, name: args.name }));
    state.openWorldChat.mockImplementation(async ({ chatId }) => { state.identity = { state: 'loaded', chatId }; });
    globalThis.document = { createElement: tag => new FakeElement(tag) };
    globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
    globalThis.localStorage = {
        getItem: key => state.storage.get(key) ?? null,
        setItem: (key, value) => { state.storage.set(key, String(value)); },
    };
});

afterEach(async () => {
    for (const popup of state.popups) popup.close();
    await flush();
    vi.useRealTimers();
    delete globalThis.document;
    delete globalThis.Option;
    delete globalThis.localStorage;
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

describe('world simulation panel UX', () => {
    it('defaults to Simple mode and persists Advanced mode toggles', async () => {
        const panel = await openPanel();
        expect(panel.host.dataset.simMode).toBe('simple');
        expect(panel.host.classList.contains('is-advanced')).toBe(false);

        panel.click('mode-advanced');
        expect(panel.host.dataset.simMode).toBe('advanced');
        expect(panel.host.classList.contains('is-advanced')).toBe(true);
        expect(state.storage.get('multihog.worldSimulationMode')).toBe('advanced');

        panel.click('mode-simple');
        expect(panel.host.dataset.simMode).toBe('simple');
        expect(panel.host.classList.contains('is-advanced')).toBe(false);
        expect(state.storage.get('multihog.worldSimulationMode')).toBe('simple');
        panel.popup.close();
        await panel.promise;
    });

    it('displays live chain of thought, phase, and tools while a tick is running', async () => {
        state.getStatus.mockResolvedValueOnce(statusFixture({
            activeRun: { id: 'run-1', createdAt: Date.now() - 12000 },
            liveProgress: {
                runId: 'run-1',
                phase: 'Thinking…',
                reasoning: 'Evaluating Hearthwick grain blockade.',
                output: '',
                toolCalls: ['map_inspect', 'map_update'],
            },
        }));
        const panel = await openPanel();
        const liveCot = panel.host.querySelector('[data-live-cot]');
        expect(liveCot.hidden).toBe(false);
        expect(panel.host.querySelector('[data-live-cot-summary]').textContent).toBe('Live chain of thought · Thinking…');
        expect(panel.host.querySelector('[data-live-cot-tools]').textContent).toBe('Tools: map_inspect → map_update');
        expect(panel.host.querySelector('[data-live-cot-text]').textContent).toBe('Evaluating Hearthwick grain blockade.');

        state.getStatus.mockResolvedValueOnce(statusFixture({ activeRun: null, liveProgress: null }));
        await panel.click('refresh');
        await flush();
        expect(liveCot.hidden).toBe(true);

        panel.popup.close();
        await panel.promise;
    });

    it('keeps polling live chain of thought while Advance World is pending', async () => {
        const panel = await openPanel();
        panel.host.querySelector('[data-profile]').value = 'prof-1';
        panel.host.querySelector('[data-hours]').value = '8';
        let resolveAdvance;
        state.advanceSim.mockImplementationOnce(() => new Promise(resolve => { resolveAdvance = resolve; }));
        const clickPromise = panel.click('advance');
        await flush(100);

        state.getStatus.mockResolvedValueOnce(statusFixture({
            activeRun: { id: 'run-live', createdAt: Date.now() - 5000 },
            liveProgress: {
                runId: 'run-live',
                phase: 'Thinking…',
                reasoning: 'Streaming live thoughts during manual advance.',
                output: '',
                toolCalls: [],
            },
        }));
        await vi.advanceTimersByTimeAsync(2000);
        await flush(100);
        expect(panel.host.querySelector('[data-live-cot]').hidden).toBe(false);
        expect(panel.host.querySelector('[data-live-cot-text]').textContent)
            .toBe('Streaming live thoughts during manual advance.');

        state.getStatus.mockResolvedValueOnce(statusFixture({ activeRun: null, liveProgress: null }));
        resolveAdvance({ result: { run: { jobs: [{ output: { timeLabel: 'Day 1, 16:00' } }] } } });
        await clickPromise;
        await flush(100);
        expect(panel.host.querySelector('[data-live-cot]').hidden).toBe(true);

        panel.popup.close();
        await panel.promise;
    });

    it('shows the start card and hides runtime controls when no runtime exists yet', async () => {
        state.listSimulations.mockResolvedValueOnce([]);
        const panel = await openPanel();
        expect(panel.host.querySelector('[data-start-card]').hidden).toBe(false);
        expect(panel.host.querySelector('[data-runtime-controls]').hidden).toBe(true);
        panel.popup.close();
        await panel.promise;
    });

    it('notifies onChanged when starting a simulation and toggling continuous mode', async () => {
        state.listSimulations.mockResolvedValueOnce([]);
        state.startSim.mockResolvedValueOnce({
            simulationId: 'sim-2', worldId: 'sim-2', libraryWorldId: 'lib-1', libraryRevision: 4,
            title: 'Sim World', revision: 1, status: 'idle', chatId: null, schedule: null,
        });
        const panel = await openPanel();
        expect(state.onChanged).toHaveBeenCalledTimes(0);

        await panel.click('start');
        await flush();
        expect(state.onChanged).toHaveBeenCalledTimes(1);

        const enabledSchedule = {
            revision: 1, enabled: true, advanceMinutes: 480, intervalMs: 5000,
            profileId: 'prof-1', profileRevision: 2, options: {},
        };
        state.setSchedule.mockResolvedValueOnce({ schedule: enabledSchedule });
        panel.host.querySelector('[data-profile]').value = 'prof-1';
        panel.host.querySelector('[data-hours]').value = '8';
        panel.host.querySelector('[data-interval]').value = '5';
        await panel.click('continuous');
        await flush();
        expect(state.onChanged).toHaveBeenCalledTimes(2);

        state.setSchedule.mockResolvedValueOnce({ schedule: { ...enabledSchedule, revision: 2, enabled: false } });
        await panel.click('stop-continuous');
        await flush();
        expect(state.onChanged).toHaveBeenCalledTimes(3);

        panel.popup.close();
        await panel.promise;
    });

    it('shows Cancel Tick while a run is active and cancels it', async () => {
        state.getStatus.mockResolvedValueOnce(statusFixture({ activeRun: { id: 'run-1', createdAt: Date.now() - 65000 } }));
        state.cancelSim.mockResolvedValueOnce({ cancelled: true, worldId: 'sim-1', runIds: ['run-1'], revision: 7 });
        state.getStatus.mockResolvedValueOnce(statusFixture({ activeRun: null }));
        const panel = await openPanel();
        const cancelBtn = panel.host.querySelector('[data-action="cancel-tick"]');
        expect(cancelBtn.hidden).toBe(false);
        expect(cancelBtn.disabled).toBe(false);

        await panel.click('cancel-tick');
        await flush();
        expect(state.cancelSim).toHaveBeenCalledTimes(1);
        expect(state.cancelSim.mock.calls[0][0]).toBe('sim-1');
        expect(state.cancelSim.mock.calls[0][1]).toBe(7);
        expect(state.onChanged).toHaveBeenCalledTimes(1);
        expect(cancelBtn.hidden).toBe(true);

        panel.popup.close();
        await panel.promise;
    });

    it('forwards duration preset and optional event prose into advanceWorldSimulation and clears event input', async () => {
        const panel = await openPanel();
        panel.host.querySelector('[data-profile]').value = 'prof-1';
        panel.click('preset', { presetHours: '24' });
        expect(panel.host.querySelector('[data-hours]').value).toBe('24');

        panel.host.querySelector('[data-event]').value = 'Early snow closes the pass';
        const tick = Promise.withResolvers();
        state.advanceSim.mockReturnValueOnce(tick.promise);
        const advance = panel.click('advance');
        const runtime = panel.host.querySelector('[data-runtime]');
        expect(runtime.dataset.working).toBe('true');
        expect(runtime.children[0].textContent).toContain('Tick in progress');
        tick.resolve({ result: { run: { jobs: [{ output: { timeLabel: 'Day 2, 08:00' } }] } } });
        await advance;
        expect(runtime.dataset.working).toBe('false');

        expect(state.advanceSim).toHaveBeenCalledWith(expect.objectContaining({
            options: { advanceMinutes: 1440, instruction: 'Early snow closes the pass' },
        }));
        expect(panel.host.querySelector('[data-event]').value).toBe('');
        panel.popup.close();
        await panel.promise;
    });

    it('indicates continuous operation between ticks and a tick still running after the schedule stops', async () => {
        const schedule = { enabled: true, advanceMinutes: 480, intervalMs: 5000 };
        state.getStatus.mockResolvedValueOnce(statusFixture({ schedule }));
        const panel = await openPanel();
        const runtime = panel.host.querySelector('[data-runtime]');
        expect(runtime.dataset.working).toBe('true');
        expect(runtime.children[0].textContent).toContain('Running continuously');

        state.getStatus.mockResolvedValueOnce(statusFixture({ activeRun: { id: 'run-1' } }));
        await vi.advanceTimersByTimeAsync(2000);
        expect(runtime.dataset.working).toBe('true');
        expect(runtime.children[0].textContent).toContain('Tick in progress');

        await vi.advanceTimersByTimeAsync(2000);
        expect(runtime.dataset.working).toBe('false');
        expect(runtime.children[0].textContent).toContain('Idle');
    });

    it('preserves the independent simulation headline and technical status across identical polls', async () => {
        const panel = await openPanel();
        const runtime = panel.host.querySelector('[data-runtime]');
        const children = [...runtime.children];
        await vi.advanceTimersByTimeAsync(2000);
        expect(runtime.children.length).toBe(children.length);
        children.forEach((child, index) => expect(runtime.children[index]).toBe(child));
        panel.popup.close();
        await panel.promise;
    });

    it('keeps Chronicle evidence open across polling refreshes when timeline is unchanged or updated', async () => {
        const tick1 = {
            id: 'run-1', status: 'finalized', timeLabel: 'Day 1, 16:00',
            activity: { events: [{ kind: 'site', site: { id: 'LOC:1', label: 'Salt Port' } }], legs: [] },
        };
        const tick2 = { id: 'run-2', status: 'finalized', timeLabel: 'Day 2, 00:00', output: { changed: true, affectedIds: ['LOC:1'] } };
        state.getTimeline.mockResolvedValueOnce([tick1]);
        const panel = await openPanel();
        const timeline = panel.host.querySelector('[data-timeline]');
        expect(timeline.children.some(child => child.textContent === 'Follow new ticks' && !child.hidden)).toBe(true);
        const evidence = () => {
            const card = timeline.children.find(child => child.tagName === 'article');
            return findByAttr(card.children.find(child => child.tagName === 'section'), 'chronicleKey');
        };
        const firstDetail = evidence();
        const card = timeline.children.find(child => child.tagName === 'article');
        expect(card.children.some(child => child.children.some(action => action.textContent === 'Play tick'))).toBe(true);
        expect(firstDetail).toBeTruthy();
        firstDetail.open = true;

        // Unchanged poll should not replace the DOM node.
        state.getTimeline.mockResolvedValueOnce([tick1]);
        vi.advanceTimersByTime(2000);
        await flush();
        expect(evidence()).toBe(firstDetail);
        expect(firstDetail.open).toBe(true);

        // Updated poll rebuilds timeline but preserves open state for run-1.
        state.getTimeline.mockResolvedValueOnce([tick1, tick2]);
        vi.advanceTimersByTime(2000);
        await flush();
        const rebuilt = evidence();
        expect(rebuilt).not.toBe(firstDetail);
        expect(rebuilt.open).toBe(true);
        expect(timeline.children.filter(child => child.tagName === 'article')).toHaveLength(2);
        panel.popup.close();
        await panel.promise;
    });

    it('holds every crossed replay stop at 4× and then plays the queued site-only tick', async () => {
        const { createSimulationReplay } = await import('../../../multihog/simulation-replay.js');
        let callback, now = 0, caption;
        vi.stubGlobal('requestAnimationFrame', fn => { callback = fn; return 1; });
        vi.stubGlobal('cancelAnimationFrame', () => { callback = null; });
        const time = vi.spyOn(performance, 'now').mockImplementation(() => now);
        const frame = value => { now = value; callback(now); };
        try {
            const chart = { data: { sites: [], routes: [] }, setActivity: vi.fn(),
                setReplay: (_geography, _focus, strip) => { caption = strip; } };
            const root = new FakeElement('section');
            let beats = [];
            const readCues = vi.fn(id => id === 'travel' ? beats : []);
            const replay = createSimulationReplay(root, () => chart, undefined, readCues);
            const first = { id: 'travel', activity: { start: 0, end: 100, geometry: [], legs: [],
                events: [{ kind: 'departure', at: 0, journeyId: 'trip', name: 'Crew',
                    from: { id: 'port', label: 'Port' }, to: { id: 'hill', label: 'Hill' } },
                { kind: 'arrival', at: 100, journeyId: 'trip', name: 'Crew',
                    from: { id: 'port', label: 'Port' }, to: { id: 'hill', label: 'Hill' } },
                { id: 'gate', kind: 'changed', site: { id: 'port', label: 'Port' }, name: 'Gate' }] } };
            const second = { id: 'local', activity: { start: 100, end: 200, geometry: [], legs: [],
                events: [{ kind: 'changed', site: { id: 'port', label: 'Port' }, name: 'Storehouse' }] } };
            const speed = root.children[0].children[3];
            speed.value = '4';
            replay.follow([first]);
            replay.update([{ id: second.id, status: 'streaming' }, first]);
            replay.update([second, first]);
            const title = () => caption.children[0]?.children[0]?.textContent;
            expect(title()).toContain('left Port');
            beats = [{ eventIds: ['gate'], title: 'Gate repaired', caption: 'The gate held through the storm.' }];
            frame(1400);
            frame(10000);
            expect(title()).toBe('Gate changed');
            frame(20000);
            expect(title()).toContain('arrived at Hill');
            frame(30000);
            frame(32000);
            frame(35000);
            expect(title()).toBe('Storehouse changed');
            // Cues are not re-queried mid-play during first's active frames; queue admission checks eligibility.
            const callsAfterPlay = readCues.mock.calls.length;
            frame(36000);
            expect(readCues.mock.calls.length).toBe(callsAfterPlay);
            replay.play(first);
            root.children[2].children[1].onclick();
            expect(title()).toBe('Gate repaired');
            replay.clear();
            expect(root.hidden).toBe(true);
        } finally {
            time.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('hides Follow new ticks and Play tick when all ticks are interpreted routine, and skips newly quiet queued ticks without stalling', async () => {
        const watchTick = {
            id: 'watch-1',
            status: 'finalized',
            timeLabel: 'Day 2, 08:00',
            activity: {
                start: 0, end: 480, legs: [], geometry: [],
                events: [{
                    id: 'watch-1/1', kind: 'changed', name: 'Harbor Watch',
                    site: { id: 'salt-port', label: 'Salt Port' },
                    detail: 'Routine quay rounds completed. All gates secure. No incidents or changes.',
                }],
            },
            chronicles: [{
                id: 'acc-watch-1', tickId: 'watch-1', selectionKey: '', isComplete: true, revision: 1,
                payload: {
                    places: [{
                        key: 'p0', placeKey: 'site/salt-port', location: 'Salt Port',
                        prose: 'Routine watch rounds passed quietly.',
                        sources: [1], sourceEventIds: ['watch-1/1'], routineEventIds: ['watch-1/1'],
                    }],
                    cues: [],
                    routineEventIds: ['watch-1/1'],
                },
            }],
        };
        state.getTimeline.mockResolvedValueOnce([watchTick]);
        const panel = await openPanel();
        const timeline = panel.host.querySelector('[data-timeline]');
        const followBtn = timeline.children.find(child => child.textContent === 'Follow new ticks');
        expect(followBtn?.hidden).toBe(true);
        const card = timeline.children.find(child => child.tagName === 'article');
        const toolbar = card.children.find(child => child.className === 'rt-world-library-toolbar');
        expect(toolbar.children.some(child => child.textContent === 'Play tick' && !child.hidden)).toBe(false);
        panel.popup.close();
        await panel.promise;

        // Direct replay queue test: active playing schedule freezes; queued tick that turns routine is skipped cleanly.
        const { createSimulationReplay } = await import('../../../multihog/simulation-replay.js');
        let callback, now = 0, caption;
        vi.stubGlobal('requestAnimationFrame', fn => { callback = fn; return 1; });
        vi.stubGlobal('cancelAnimationFrame', () => { callback = null; });
        const time = vi.spyOn(performance, 'now').mockImplementation(() => now);
        const frame = value => { now = value; callback(now); };
        try {
            const chart = { data: { sites: [], routes: [] }, setActivity: vi.fn(),
                setReplay: (_geo, _focus, strip) => { caption = strip; } };
            const root = new FakeElement('section');
            const routineByTick = new Map();
            const getInterpretation = id => ({ beats: [], routineEventIds: routineByTick.get(id) || [] });
            const replay = createSimulationReplay(root, () => chart, undefined, getInterpretation);
            const first = { id: 't1', activity: { start: 0, end: 100, geometry: [], legs: [],
                events: [{ id: 't1/1', kind: 'changed', at: 0, site: { id: 'port', label: 'Port' }, name: 'First repair' }] } };
            const second = { id: 't2', activity: { start: 100, end: 200, geometry: [], legs: [],
                events: [{ id: 't2/1', kind: 'changed', site: { id: 'port', label: 'Port' }, name: 'Harbor Watch' }] } };
            const third = { id: 't3', activity: { start: 200, end: 300, geometry: [], legs: [],
                events: [{ id: 't3/1', kind: 'changed', at: 200, site: { id: 'port', label: 'Port' }, name: 'Gate hinge replaced' }] } };
            const alreadyQuiet = { id: 't0', activity: { start: 0, end: 50, geometry: [], legs: [],
                events: [{ id: 't0/1', kind: 'changed', site: { id: 'port', label: 'Port' }, name: 'Old routine' }] } };
            routineByTick.set('t0', ['t0/1']);
            replay.follow([first]);
            replay.update([third, second, alreadyQuiet, first]);
            // Mark first and second routine mid-play: first stays frozen on screen, second is skipped at playback start.
            routineByTick.set('t1', ['t1/1']);
            routineByTick.set('t2', ['t2/1']);
            replay.recheckQueue();
            const title = () => caption.children[0]?.children[0]?.textContent;
            expect(title()).toBe('First repair changed');
            frame(1400);
            frame(20000);
            expect(title()).toBe('Gate hinge replaced changed');

            // Jump to latest skips a newly quiet newest tick and lands on the latest eligible tick.
            const newestQuiet = { id: 't4', activity: { start: 300, end: 400, geometry: [], legs: [],
                events: [{ id: 't4/1', kind: 'changed', site: { id: 'port', label: 'Port' }, name: 'Quiet watch' }] } };
            routineByTick.set('t4', ['t4/1']);
            replay.update([newestQuiet, third, second, first]);
            const jumpBtn = root.children[0].children.find(child => child.textContent === 'Jump to latest');
            jumpBtn.onclick();
            expect(title()).toBe('Gate hinge replaced changed');

            // Next event at end of schedule skips newly quiet queued tick without stalling.
            const nextBtn = root.children[0].children.find(child => child.textContent === 'Next event');
            nextBtn.onclick();
            replay.clear();
            expect(root.hidden).toBe(true);
        } finally {
            time.mockRestore();
            vi.unstubAllGlobals();
        }
    });
});
