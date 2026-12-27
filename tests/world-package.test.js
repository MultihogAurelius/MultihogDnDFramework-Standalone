import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { installWorld } from '../src/multihog/world-package.js';
import { worldRequest } from '../src/multihog/world-map.js';
import { SALT_BELOW, buildGeneratedWorld, createWorldBaseline, validateWorldPackage } from '../public/scripts/multihog/world-package.js';
import { composeNarratorMessages } from '../public/scripts/multihog/prompt-snapshot.js';
import { markerLayout } from '../public/scripts/multihog/world-chart.js';

let root, app, lore, chats, state;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'world-package-'));
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    app = new AppStateRepository(root);
    lore = new LorebookRepository(root);
    chats = new ChatStateRepository(directories, { reconcileProjections: false });
    state = new MultihogRepository(root);
});
afterEach(() => {
    for (const db of [state, chats, lore, app]) db?.close();
    fs.rmSync(root, { recursive: true, force: true });
});
const install = (name, world = SALT_BELOW) => installWorld(chats, lore, { ownerKey: 'fixture', name, mutationId: 'new-' + name, world });

test('generated maps, faction members and road endpoints survive installation', async () => {
    const rooms = [{ name: 'Spring', detail: 'A deep well', resident: 'Ada', faction: 'Guild' },
        { name: 'Quay', detail: 'Dry nets' }];
    const draft = { sites: [{ id: 'east', name: 'East', rooms }, { id: 'west', name: 'West', rooms }],
        roads: [{ from: 'east', to: 'west', km: 5, name: 'Causeway' }],
        factions: [{ name: 'Guild', text: 'Rations water.' }], lore: [{ name: 'Drought', text: 'No rain.' }] };
    const build = () => buildGeneratedWorld({ title: 'Marsh', premise: 'A dry summer.' }, JSON.stringify(draft));
    const { chatId, ids } = install('Marsh', build());
    expect(lore.getMap(ids.east).document.assets[0]).toMatchObject({ name: 'Ada', faction: 'Guild' });
    expect(ids['entry-faction-0']).toBeTruthy();
    expect(ids['entry-wi-0']).toBeTruthy();
    const chart = await worldRequest({ repository: state, lore }, { chatId, action: 'gm' });
    expect(chart.routes).toHaveLength(1);
    draft.sites.push({ id: 'island', name: 'Island', rooms });
    expect(build).toThrow('disconnected');
});

test.each([undefined, 'E'])('short roads leave space between sites even with a shared bearing hint of %s', async bearingHint => {
    const names = ['Tidewall Post', 'Mirefin Shallows', 'The Sunken Bell', 'Gullrock Ledge'];
    const rooms = [{ name: 'Landing', detail: 'Dry nets.' }, { name: 'Watch', detail: 'A lookout.' }];
    const draft = {
        sites: names.map((name, i) => ({ id: 'site-' + i, name, rooms, bearingHint })),
        roads: [3, 4, 6, 5].map((km, i) => ({ from: 'site-' + i, to: 'site-' + ((i + 1) % 4), km, name: 'Road ' + i })),
        factions: [{ name: 'Guild', text: 'Rations water.' }],
        lore: [{ name: 'Drought', text: 'No rain.' }],
    };
    const world = buildGeneratedWorld({ title: 'Tidewall', premise: 'The sea is rising.' }, JSON.stringify(draft));
    const { chatId } = install('Tidewall', world);
    const chart = await worldRequest({ repository: state, lore }, { chatId, action: 'gm' });
    const { points } = markerLayout(chart.sites, '', chart.territories, null, chart.routes);
    expect(points.size).toBe(4);
    const markers = [...points.values()];
    const gaps = markers.flatMap((a, i) => markers.slice(i + 1).map(b => Math.hypot(a.x - b.x, a.y - b.y)));
    expect(Math.min(...gaps)).toBeGreaterThan(45);
    expect(chart.routes.map(route => route.distance)).toEqual([3, 4, 6, 5]);
    for (const route of chart.routes) {
        const a = points.get(route.from).site, b = points.get(route.to).site;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(route.distance);
    }
});

test('exports selected current maps with their guidance and roads as an independent baseline', async () => {
    const source = install('Source');
    const chatId = source.chatId;
    const maps = [source.ids.hamlet, source.ids['supply-port']].map(entryId => {
        const { document } = lore.getMap(entryId);
        return { entryId, siteRoot: document.site, document };
    });
    expect(maps[0].document.assets.find(asset => asset.id === 'camping-supplies')?.partyReserve).toBe(true);
    const chart = await worldRequest({ repository: state, lore }, { chatId, action: 'gm' });
    const instructions = state.getComponent('campaign', chatId, 'campaign-config').value.worldInstructions;
    const exported = createWorldBaseline({ title: 'Winter baseline', premise: 'The carter prepares to depart.',
        time: 'Day 3, 10:00', maps, chart, instructions, intervalHours: 6 });
    const { sites, routes } = exported;
    expect(sites.map(site => site.name)).toEqual(['The Hamlet', 'Salt Port']);
    expect(sites[0].evolution).toBe(SALT_BELOW.sites[0].evolution);
    expect(routes).toMatchObject([{ from: sites[1].id, to: sites[0].id, fromAreaId: 'pass', toAreaId: 'gatehouse', km: 20 }]);
    const copy = install('Reinstalled', exported);
    expect(copy.ids[sites[0].id]).not.toBe(source.ids.hamlet);
    expect(lore.getMap(copy.ids[sites[0].id]).document.assets[0].count).toBe(12);
    const reinstalled = await worldRequest({ repository: state, lore }, { chatId: copy.chatId, action: 'gm' });
    expect(reinstalled.sites.find(site => site.label === 'Salt Port')).toMatchObject({ x: expect.closeTo(0), y: expect.closeTo(16) });
    expect(state.getComponent('campaign', chatId, 'tracker').value.currentMemo).toContain('Day 1, 08:00');
    expect(state.getComponent('campaign', copy.chatId, 'tracker').value.currentMemo).toContain('Day 3, 10:00');
});

test('two installs preserve local map references, isolate stocks and place only the player premise in the opening', () => {
    const first = install('One');
    expect(install('One')).toEqual(first);
    const second = install('Two', validateWorldPackage(SALT_BELOW));
    expect(first.chatId).not.toBe(second.chatId);
    expect(first.ids.hamlet).not.toBe(second.ids.hamlet);
    const chat = chats.getChat(first.chatId);
    expect(chat.messages).toEqual([]);
    const config = state.getComponent('campaign', first.chatId, 'campaign-config').value;
    const components = { 'campaign-config': { value: config } };
    const opening = JSON.stringify(composeNarratorMessages({ managedMain: 'Narrate.', chat, components }));
    expect(opening).toContain(SALT_BELOW.premise);
    expect(opening).toContain('Count what the party actually carries');
    expect(opening).not.toContain('Surviving keepers');
    const later = JSON.stringify(composeNarratorMessages({ managedMain: 'Narrate.', mode: 'append', components,
        chat: { ...chat, messages: [{ role: 'assistant', content: 'The carter enters the square.' }] } }));
    expect(later).toContain('Count what the party actually carries');
    expect(later).not.toContain('Rising water threatens the supply route');
    expect(config.worldInstructions.sites[first.ids.abbey].evolution).toContain('Surviving keepers');
    expect(state.getComponent('campaign', first.chatId, 'tracker').value.currentMemo).toContain('The missing shift');
    expect(lore.getScopeState(first.chatId).value.spatial.routes[0]).toMatchObject({
        from: first.ids['supply-port'], to: first.ids.hamlet, fromAreaId: 'pass', toAreaId: 'gatehouse',
    });
    const map = lore.getMap(first.ids.hamlet).document;
    map.assets[0].count = 4;
    lore.commitEntries({ scopeId: first.chatId, mutationId: 'stock', operations: [{ op: 'setMap', id: first.ids.hamlet, document: map, operationIds: [] }] });
    expect(lore.getMap(first.ids.hamlet).document.assets[0].count).toBe(4);
    expect(lore.getMap(second.ids.hamlet).document.assets[0].count).toBe(12);
    expect(SALT_BELOW.sites[0].map.assets[0].count).toBe(12);
});

test('rejects machine settings and unresolved references, rolls back a spatial failure and allows premise-only installation', () => {
    expect(() => install('Machine', { ...SALT_BELOW, apiKey: 'excluded' })).toThrow(/Unsupported/);
    const invalid = structuredClone(SALT_BELOW);
    invalid.routes[0].toAreaId = 'absent';
    expect(() => install('Endpoint', invalid)).toThrow(/endpoint/);
    invalid.routes[0].toAreaId = 'gatehouse';
    invalid.routes[0].km = 1;
    expect(() => install('Rollback', invalid)).toThrow(/shorter/);
    expect(chats.listChats({})).toHaveLength(0);
    expect(lore.catalog({})).toHaveLength(0);
    const fresh = install('Rollback', { format: 'multihog-world', version: 1, title: 'Winter', premise: 'The ice is melting.' });
    expect(lore.catalog({ scopeId: fresh.chatId })).toHaveLength(1);
});
