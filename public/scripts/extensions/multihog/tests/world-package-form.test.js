import { expect, it, vi } from 'vitest';
import { openWorldPackages } from '../../../multihog/world-packages.js';
import { askStudio } from '../../../multihog/studio-assistant.js';

const launchWorld = vi.hoisted(() => ({ create: vi.fn(), simulation: vi.fn(), closed: null }));
vi.mock('../src/ui/panel/world-simulation.js', () => ({ openWorldSimulation: launchWorld.simulation }));
vi.mock('../../../multihog/studio-assistant.js', () => ({ askStudio: vi.fn() }));
vi.mock('../../../../script.js', () => ({ characters: [{ name: 'GM', avatar: 'GM.png' }], this_chid: 0,
    isChatSaving: false, isGenerating: () => false, getRequestHeaders: () => ({}) }));
vi.mock('../../../chat-state-client.js', () => ({ getChatViewSignal: () => new AbortController().signal,
    createSqliteChat: launchWorld.create, getChatIdentity: () => ({ chatId: 'created' }) }));
vi.mock('../../../popup.js', () => ({ POPUP_TYPE: { TEXT: 1 }, Popup: class {
    show() { return new Promise(resolve => { launchWorld.closed = resolve; }); }
    completeAffirmative() { launchWorld.closed(); }
} }));

it('only previews loaded or successfully generated content and retires stale drafts', async () => {
    const fields = new Map();
    const field = key => {
        if (!fields.has(key)) fields.set(key, { value: '', options: [], add() {} });
        return fields.get(key);
    };
    const host = { querySelector: field };
    vi.stubGlobal('document', { createElement: () => host });
    vi.stubGlobal('Option', class {});
    try {
        const dialog = openWorldPackages();
        const edit = (key, value) => {
            const target = field('[data-' + key + ']');
            target.value = value;
            host.oninput({ target });
        };
        const intent = action => host.onclick({ target: { closest: () => ({ dataset: { action } }) } });
        const preview = field('[data-preview]');
        expect(preview.hidden).toBe(true);
        await intent('salt');
        expect(preview.hidden).toBe(false);
        expect(askStudio).not.toHaveBeenCalled();
        edit('title', 'Tide flats');
        edit('premise', 'A fishing village.');
        expect(preview.hidden).toBe(true);
        askStudio.mockResolvedValueOnce('{}');
        await intent('generate');
        expect(preview.hidden).toBe(true);
        expect(host.inert).toBe(false);
        const rooms = [{ name: 'Wharf', detail: 'Rope' }, { name: 'Yard', detail: 'Sails' }];
        askStudio.mockResolvedValueOnce(JSON.stringify({
            sites: [{ id: 'a', name: 'Port', rooms }, { id: 'b', name: 'Beach', rooms }],
            roads: [{ from: 'a', to: 'b', name: 'Trail', km: 4 }],
            factions: [{ name: 'Fishers', text: 'They compete for the catch.' }],
            lore: [{ name: 'Storm', text: 'It broke the pier.' }],
        }));
        await intent('generate');
        expect(askStudio).toHaveBeenLastCalledWith('world', expect.objectContaining({ title: 'Tide flats', premise: 'A fishing village.' }));
        expect(preview.hidden).toBe(false);
        expect(field('[data-review]').textContent).toContain('Fishers');
        expect(field('[data-action=save]').disabled).toBe(false);
        edit('time', 'invalid');
        expect(field('[data-action=save]').disabled).toBe(true);
        edit('time', 'Day 1, 08:00');
        expect(field('[data-action=save]').disabled).toBe(false);
        field('[data-owner]').value = 'GM.png';
        launchWorld.create.mockResolvedValue({ chatId: 'created' });
        await intent('save');
        expect(launchWorld.create).toHaveBeenCalledWith(expect.objectContaining({
            name: 'Tide flats', world: expect.objectContaining({ title: 'Tide flats', routes: [expect.objectContaining({ name: 'Trail' })] }),
        }));
        await dialog;
        expect(launchWorld.simulation).toHaveBeenCalledOnce();
        expect(askStudio).toHaveBeenCalledTimes(2);
    } finally {
        vi.unstubAllGlobals();
    }
});
