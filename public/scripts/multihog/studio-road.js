import { getRequestHeaders } from '../../script.js';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../popup.js';
import { readCampaignLoreContext } from './lore-catalog.js';
import { readCampaignMaps } from './campaign-lore-views.js';
import { multihogFetch } from './api-fetch.js';
import { generateUuid } from './uuid.js';

export async function linkSites(from, room, assertCurrent) {
    const target = readCampaignLoreContext();
    async function request(action, body = {}) {
        assertCurrent();
        const response = await multihogFetch('/api/multihog/maps/world', { method: 'POST', headers: getRequestHeaders(),
            signal: target.signal, body: JSON.stringify({ chatId: target.chatId, action, ...body }) });
        const result = await response.json();
        assertCurrent();
        if (!response.ok) throw new Error(result.error || 'Could not load geography.');
        return result;
    }
    const world = await request('gm');
    const origin = world.sites?.find(site => site.id === from);
    if (!origin) throw new Error('Enable World Maps and place this site first.');
    const { sites } = await readCampaignMaps();
    assertCurrent();
    const destinations = world.sites.filter(site => site.id !== from && sites.some(row => row.entryId === site.id));
    if (!destinations.length) throw new Error('Place a second mapped site on the world map first.');
    const panel = document.createElement('div');
    panel.className = 'rt-map-studio';
    panel.innerHTML = `<h3></h3><label>Road name<input data-name maxlength="160"></label>
        <label>Destination<select data-to></select></label><label>Arrival<select data-room></select></label>
        <label>Distance in km<input data-km type="number" step="any"></label>
        <p>Save a two-way road on the world map. It starts hidden from players. Returning travelers arrive in the selected room.</p>`;
    panel.querySelector('h3').textContent = 'New road from ' + room.name;
    const destination = panel.querySelector('[data-to]');
    const arrival = panel.querySelector('[data-room]');
    const distance = panel.querySelector('[data-km]');
    for (const site of destinations) destination.add(new Option(site.label, site.id));
    destination.onchange = () => {
        const site = destinations.find(row => row.id === destination.value);
        distance.value = String(Math.max(1, Math.ceil(Math.hypot(site.x - origin.x, site.y - origin.y))));
        arrival.replaceChildren(new Option('Default entrance', ''));
        for (const area of sites.find(row => row.entryId === site.id).document.areas) arrival.add(new Option(area.name, area.id));
    };
    destination.onchange();
    const answer = await callGenericPopup(panel, POPUP_TYPE.CONFIRM, '', { okButton: 'Save Road' });
    if (answer !== POPUP_RESULT.AFFIRMATIVE) return false;
    const route = { from, fromAreaId: room.id, to: destination.value, toAreaId: arrival.value || null,
        name: panel.querySelector('[data-name]').value.trim(), distance: distance.valueAsNumber, unit: 'km', known: false };
    await request('commit', { source: world.source, mutationId: generateUuid(),
        draft: { locations: [], sites: [], territories: [], routes: [route] } });
    return true;
}
