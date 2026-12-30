import { expect, it, vi } from 'vitest';
import { listLegacyAdventureWorlds, openLegacyWorldPackages, listAdventureWorlds as listSavedAdventureWorlds, openWorldChat } from '../../../multihog/world-packages.js';
import { multihogFetchJson } from '../../../multihog/api-fetch.js';
import { askStudio } from '../../../multihog/studio-assistant.js';
import { mountWorldChart } from '../../../multihog/world-chart.js';

const launchWorld = vi.hoisted(() => ({ create: vi.fn(), open: vi.fn(), simulation: vi.fn(), closed: null, chatId: 'created' }));
vi.mock('../../../multihog/api-fetch.js', () => ({ multihogFetchJson: vi.fn() }));
vi.mock('../../../multihog/world-chart.js', () => ({ mountWorldChart: vi.fn() }));
vi.mock('../src/ui/panel/world-simulation.js', () => ({ openWorldSimulation: launchWorld.simulation }));
vi.mock('../../../multihog/studio-assistant.js', () => ({ askStudio: vi.fn() }));
vi.mock('../../../../script.js', () => ({ characters: [{ name: 'GM', avatar: 'GM.png' }], this_chid: 0,
    isChatSaving: false, isGenerating: () => false, getRequestHeaders: () => ({}), openCharacterChat: launchWorld.open,
    saveChatConditional: vi.fn() }));
vi.mock('../../../chat-state-client.js', () => ({ getChatViewSignal: () => new AbortController().signal,
    createSqliteChat: launchWorld.create, getChatIdentity: () => ({ state: 'loaded', chatId: launchWorld.chatId }) }));
vi.mock('../../../popup.js', () => ({ POPUP_TYPE: { TEXT: 1 }, Popup: class {
    show() { return new Promise(resolve => { launchWorld.closed = resolve; }); }
    completeAffirmative() { launchWorld.closed(); }
} }));

it('lists same-name campaigns by immutable identity and skips unavailable narrators', async () => {
    multihogFetchJson.mockResolvedValueOnce({ chats: [
        { chatId: 'first', name: 'Port', owner: { key: 'GM' } },
        { chatId: 'second', name: 'Port', owner: { key: 'GM' } },
        { chatId: 'missing', name: 'Port', owner: { key: 'Missing' } },
    ] });
    const worlds = await listLegacyAdventureWorlds();
    expect(worlds.map(world => world.chatId)).toEqual(['first', 'second']);
    expect(worlds[0].label).not.toEqual(worlds[1].label);
});

it('lists only saved library worlds without chat identity or chat navigation', async () => {
    multihogFetchJson.mockResolvedValueOnce({ worlds: [{ id: 'world-a', title: 'Port', revision: 2 }] });
    const worlds = await listSavedAdventureWorlds();
    expect(multihogFetchJson).toHaveBeenCalledWith('/api/multihog/worlds/list', expect.anything(), expect.any(Function));
    expect(multihogFetchJson.mock.calls.some(call => call[0] === '/api/chats/list')).toBe(false);
    expect(worlds).toEqual([expect.objectContaining({ worldId: 'world-a', chatId: null, revision: 2 })]);
});

function mockForm() {
    const fields = new Map();
    const field = key => {
        if (!fields.has(key)) fields.set(key, { value: '', defaultValue: '', options: [], add(option) { this.options.push(option); } });
        return fields.get(key);
    };
    const host = { querySelector: field };
    vi.stubGlobal('document', { createElement: () => host });
    vi.stubGlobal('Option', class {
        constructor(text, value) { this.text = text; this.value = value; }
    });
    const intent = action => host.onclick({ target: { closest: () => ({ dataset: { action } }) } });
    return { field, host, intent };
}

it('only previews loaded or successfully generated content and retires stale drafts', async () => {
    const { field, host, intent } = mockForm();
    field('[data-time]').defaultValue = 'Day 1, 08:00';
    try {
        multihogFetchJson.mockResolvedValueOnce({ chats: [] });
        const dialog = openLegacyWorldPackages();
        const edit = (key, value) => {
            const target = field('[data-' + key + ']');
            target.value = value;
            host.oninput({ target });
        };
        const preview = field('[data-preview]');
        expect(preview.hidden).toBe(true);
        await intent('salt');
        expect(preview.hidden).toBe(false);
        expect(askStudio).not.toHaveBeenCalled();
        await intent('reset');
        expect(preview.hidden).toBe(true);
        expect(field('[data-title]').value).toBe('');
        edit('title', 'Tide flats');
        edit('premise', 'A fishing village.');
        expect(preview.hidden).toBe(true);
        edit('regions', '2');
        edit('sites', '1');
        edit('flavor', 'Tidal flats');
        askStudio.mockResolvedValueOnce('{}');
        await intent('generate');
        expect(preview.hidden).toBe(true);
        expect(host.inert).toBe(false);
        const rooms = [{ name: 'Wharf', detail: 'Rope' }, { name: 'Yard', detail: 'Sails' }];
        askStudio.mockResolvedValueOnce(JSON.stringify({
            regions: ['North', 'South'], sites: [{ id: 'a', name: 'Port', rooms }, { id: 'b', name: 'Beach', rooms }],
            roads: [{ from: 'a', to: 'b', name: 'Trail', km: 4 }],
            factions: [{ name: 'Fishers', text: 'They compete for the catch.' }],
            lore: [{ name: 'Storm', text: 'It broke the pier.' }],
        }));
        await intent('generate');
        expect(askStudio).toHaveBeenLastCalledWith('world', expect.objectContaining({ title: 'Tide flats', premise: 'A fishing village.' }), 'Tidal flats');
        expect(preview.hidden).toBe(false);
        expect(field('[data-review]').textContent).toContain('Fishers');
        expect(field('[data-action=save]').disabled).toBe(false);
        expect(field('[data-generate-label]').textContent).toBe('Regenerate World');
        expect(askStudio).toHaveBeenLastCalledWith('world', expect.objectContaining({ regionCount: 2, sitesPerRegion: 1 }), 'Tidal flats');
        askStudio.mockRejectedValueOnce(new Error('Offline'));
        await intent('generate');
        expect(preview.hidden).toBe(false);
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
        await expect(dialog).resolves.toBe(true);
        expect(launchWorld.simulation).not.toHaveBeenCalled();
        expect(askStudio).toHaveBeenCalledTimes(3);
    } finally {
        vi.unstubAllGlobals();
    }
});

it('switches between a draft and saved worlds, and activates the selected UUID without installing a package', async () => {
    const { field, intent } = mockForm();
    launchWorld.create.mockClear();
    multihogFetchJson.mockResolvedValueOnce({ chats: [
        { chatId: 'first', name: 'Port', owner: { key: 'GM' } },
        { chatId: 'second', name: 'Port', owner: { key: 'GM' } },
        { chatId: 'missing', name: 'Lost Port', owner: { key: 'Missing' } },
    ] });
    launchWorld.open.mockImplementationOnce(async (_name, chatId) => { launchWorld.chatId = chatId; });
    try {
        const dialog = openLegacyWorldPackages();
        const select = field('[data-world]');
        await vi.waitFor(() => expect(select.options.map(option => option.value)).toEqual(['first', 'second', 'missing']));
        expect(select.options[2].disabled).toBe(true);
        await intent('salt');
        const firstMap = { active: true, sites: [{ label: 'First Port' }] };
        let resolveFirstMap;
        multihogFetchJson.mockReturnValueOnce(new Promise(resolve => { resolveFirstMap = resolve; }));
        select.value = 'first';
        const firstPreview = select.onchange();
        expect(field('[data-editor]').hidden).toBe(true);
        expect(launchWorld.open).not.toHaveBeenCalled();
        select.value = '';
        await select.onchange();
        expect(field('[data-editor]').hidden).toBe(false);
        expect(field('[data-preview]').hidden).toBe(false);
        const secondMap = { active: true, sites: [{ label: 'Second Port' }] };
        multihogFetchJson.mockResolvedValueOnce(secondMap);
        select.value = 'second';
        await select.onchange();
        expect(multihogFetchJson).toHaveBeenLastCalledWith('/api/multihog/maps/world', expect.objectContaining({
            body: JSON.stringify({ chatId: 'second', action: 'gm' }),
        }), expect.any(Function));
        expect(mountWorldChart).toHaveBeenLastCalledWith(field('[data-saved-chart]'), secondMap, expect.any(Function));
        resolveFirstMap(firstMap);
        await firstPreview;
        expect(mountWorldChart).toHaveBeenLastCalledWith(field('[data-saved-chart]'), secondMap, expect.any(Function));
        await intent('save');
        await expect(dialog).resolves.toBe(true);
        expect(launchWorld.open).toHaveBeenCalledWith('Port', 'second');
        expect(launchWorld.create).not.toHaveBeenCalled();
        expect(launchWorld.simulation).not.toHaveBeenCalled();
    } finally {
        launchWorld.chatId = 'created';
        vi.unstubAllGlobals();
    }
});

it('adopts the canonical identity returned by the fenced core chat opener', async () => {
    launchWorld.chatId = 'requested-chat';
    launchWorld.open.mockImplementationOnce(async () => {
        launchWorld.chatId = 'canonical-chat';
        return { state: 'loaded', chatId: 'canonical-chat', name: 'Port' };
    });
    try {
        const opened = await openWorldChat({ chatId: 'requested-chat', name: 'Port', avatar: 'GM.png' }, { forceReload: true });
        expect(opened).toMatchObject({ state: 'loaded', chatId: 'canonical-chat' });
    } finally {
        launchWorld.chatId = 'created';
    }
});
