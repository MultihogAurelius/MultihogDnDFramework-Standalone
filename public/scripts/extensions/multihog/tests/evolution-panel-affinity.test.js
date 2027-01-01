import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ identity: { chatId: 'A' }, controller: null,
    popup: vi.fn(), describe: vi.fn(), advance: vi.fn(), evolve: vi.fn(), stop: vi.fn() }));
vi.mock('../../../chat-state-client.js', () => ({ getChatIdentity: () => mocks.identity,
    getChatViewSignal: () => mocks.controller.signal }));
vi.mock('../../../popup.js', () => ({ callGenericPopup: mocks.popup, POPUP_TYPE: { TEXT: 1 } }));
vi.mock('../src/state/sqlite-state-store.js', () => ({ readStateComponent: () => ({ value: { mapEvolutionIntervalHours: 8 } }) }));
vi.mock('../map-evolution-debug.js', () => ({ MAP_ASSET_KINDS: [], describeEvolutionSandbox: mocks.describe,
    advanceCampaignTime: mocks.advance, currentCampaignTimeLabel: vi.fn(), debugAddAsset: vi.fn(),
    debugClearEvolutionHistory: vi.fn(), debugRedoLastEvolutionPass: vi.fn(), debugRunEvolution: mocks.evolve,
    debugSetAsset: vi.fn(), debugSimulateTicks: vi.fn(), debugStopEvolution: mocks.stop,
    debugUndoLastEvolutionPass: vi.fn(), setCampaignTimeLabel: vi.fn() }));

import { openMapEvolutionTestingGround } from '../src/ui/panel/panel-map-evolution-debug.js';
import { appendEvolutionThreads, describeEvolutionThreads } from '../map-evolution-lib.js';

describe('Testing Ground popup owns its campaign view', () => {
    let close, popup;
    beforeEach(() => {
        vi.clearAllMocks();
        popup = undefined;
        const elements = new Map();
        vi.stubGlobal('document', { createElement: () => ({ querySelectorAll: () => [], querySelector(selector) {
            if (!elements.has(selector)) {
                const listeners = new Map();
                const element = {
                    value: '', textContent: '', innerHTML: '', focus: vi.fn(),
                    addEventListener: (name, listener) => listeners.set(name, listener),
                    dispatch: (name, target = element) => listeners.get(name)?.({ target }),
                    click: () => element.dispatch('click'),
                };
                elements.set(selector, element);
            }
            return elements.get(selector);
        } }) });
        mocks.identity = { chatId: 'A' }; mocks.controller = new AbortController();
        mocks.describe.mockResolvedValue({ sites: [], history: [], timeLabel: '10:00 AM, Day 1' });
        mocks.advance.mockResolvedValue({ ok: false, error: 'fixture failure' });
        mocks.popup.mockImplementation(element => {
            popup = element;
            return new Promise(resolve => { close = resolve; });
        });
    });
    afterEach(() => { close?.(); vi.unstubAllGlobals(); });

    it('dispatches an open view but rejects later actions even after returning to the same chat', async () => {
        const pending = openMapEvolutionTestingGround();
        await vi.waitFor(() => expect(popup).toBeDefined());
        await popup.querySelector('[data-debug-action="advance-day"]').click();
        expect(mocks.advance).toHaveBeenCalledWith(1440);
        mocks.controller.abort();
        mocks.controller = new AbortController();
        await popup.querySelector('[data-debug-action="advance-day"]').click();
        expect(mocks.advance).toHaveBeenCalledTimes(1);
        expect(popup.querySelector('[data-debug="status"]').textContent).toContain('no longer open');
        close(); await pending;
    });

    it('never mounts a popup whose initial scoped read finished after navigation', async () => {
        let release;
        mocks.describe.mockImplementation(() => new Promise(resolve => { release = resolve; }));
        const pending = openMapEvolutionTestingGround();
        mocks.controller.abort(); mocks.identity = { chatId: 'B' };
        release({ sites: [], history: [] });
        await pending;
        expect(mocks.popup).not.toHaveBeenCalled();
    });

    it('stops the running pass from the popup and refreshes the map', async () => {
        const pass = Promise.withResolvers();
        mocks.evolve.mockReturnValue(pass.promise);
        mocks.stop.mockResolvedValue({ requested: true, stopped: true });
        mocks.describe.mockResolvedValue({ siteId: 'LOC:1', siteRoot: 'Gatehouse', sites: [], history: [] });
        const pending = openMapEvolutionTestingGround();
        await vi.waitFor(() => expect(popup).toBeDefined());
        expect(popup.innerHTML).toContain('Stop Evolution');
        const evolve = popup.querySelector('[data-debug-action="evolve"]');
        const evolution = evolve.click();
        expect(evolve.disabled).toBe(true);
        await popup.querySelector('[data-debug-action="stop-evolution"]').click();
        expect(mocks.stop).toHaveBeenCalledOnce();
        pass.resolve({ ok: false, skipped: 'stopped' });
        await evolution;
        expect(popup.innerHTML).toContain('World Evolution stopped.');
        expect(evolve.disabled).toBe(false);
        expect(mocks.describe).toHaveBeenCalledTimes(2);
        close(); await pending;
    });

    it('filters open and closed threads and keeps following the same route when a tick resolves it', async () => {
        const view = (ledger, siteId = 'LOC:1') => ({
            siteId, siteRoot: 'Gatehouse', history: [],
            sites: [{ entryId: 'LOC:1', siteRoot: 'Gatehouse' }, { entryId: 'LOC:2', siteRoot: 'Keep' }],
            threads: describeEvolutionThreads(ledger, siteId),
        });
        const ledger = {
            'LOC:1': [
                { id: 'a:0', subjectId: 'gate->yard', status: 'open', cause: 'The gate stuck halfway.' },
                { id: 'b:0', subjectId: 'gate->yard', status: 'open', cause: 'The watch began clearing it.' },
                { id: 'c:0', subjectId: 'yard', status: 'resolved', cause: 'The inspection ended.' },
                { id: 'd:0', subjectId: 'watch', status: 'transformed', cause: 'Repair crew called.' },
                { id: 'older:0', compressed: true, cause: 'Earlier patrols took a different route.', summary: 'Earlier patrols took a different route.' },
            ],
        };
        mocks.describe.mockResolvedValue(view(ledger));
        const pending = openMapEvolutionTestingGround();
        await vi.waitFor(() => expect(popup).toBeDefined());
        expect(popup.innerHTML).toContain('gate-&gt;yard · OPEN');
        expect(popup.innerHTML).toContain('yard · RESOLVED');
        const filter = popup.querySelector('[data-debug="thread-filter"]');
        const subject = popup.querySelector('[data-debug="thread-subject"]');
        const threads = popup.querySelector('[data-debug="threads"]');
        filter.value = 'open';
        await filter.dispatch('change');
        expect(threads.innerHTML).toContain('The watch began clearing it.');
        expect(threads.innerHTML).not.toContain('The gate stuck halfway.');
        expect(threads.innerHTML).not.toContain('The inspection ended.');

        filter.value = 'closed';
        await filter.dispatch('change');
        expect(threads.innerHTML).toContain('The inspection ended.');
        expect(threads.innerHTML).toContain('TRANSFORMED');
        expect(threads.innerHTML).toContain('DIGEST');
        expect(threads.innerHTML).not.toContain('The watch began clearing it.');
        expect(threads.innerHTML).toContain('data-debug-thread-subject="yard"');
        const follow = (id) => threads.dispatch('click', {
            closest: () => ({ dataset: { debugThreadSubject: id } }),
        });
        await follow('yard');
        expect(threads.innerHTML).toContain('The inspection ended.');
        expect(threads.innerHTML).not.toContain('Repair crew called.');

        subject.value = '';
        await subject.dispatch('change');
        filter.value = 'open';
        await filter.dispatch('change');
        expect(threads.innerHTML).toContain('data-debug-thread-subject="gate-&gt;yard"');
        await follow('gate->yard');
        expect(subject.value).toBe('gate->yard');
        expect(filter.value).toBe('all');
        expect(threads.innerHTML).toContain('The gate stuck halfway.');
        expect(threads.innerHTML).toContain('The watch began clearing it.');
        expect(threads.innerHTML).not.toContain('The inspection ended.');
        expect(threads.innerHTML).toContain('Site digests may contain older events');

        mocks.advance.mockResolvedValue({ ok: true, timeLabel: 'Day 2' });
        mocks.describe.mockResolvedValue(view(appendEvolutionThreads(ledger, 'LOC:1', [{
            id: 'e:0', subjectId: 'gate->yard', status: 'resolved', cause: 'The gate opened again.',
        }])));
        await popup.querySelector('[data-debug-action="advance-day"]').click();
        expect(popup.innerHTML).toContain('value="gate-&gt;yard" selected>gate-&gt;yard · RESOLVED');
        expect(popup.innerHTML).toContain('The gate opened again.');

        mocks.describe.mockResolvedValue(view({}, 'LOC:2'));
        const site = popup.querySelector('[data-debug="site"]');
        site.value = 'LOC:2';
        await site.dispatch('change');
        expect(popup.innerHTML).not.toContain('gate-&gt;yard');
        expect(popup.innerHTML).toContain('value="" selected>All thread subjects');
        close(); await pending;
    });
});
