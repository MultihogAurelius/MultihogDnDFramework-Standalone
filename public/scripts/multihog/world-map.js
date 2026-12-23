import { mountReview } from './world-review.js';
import { generateUuid } from './uuid.js';
import { getRequestHeaders } from '../../script.js';
import { multihogFetch } from './api-fetch.js';
import { readCampaignLoreContext, readCampaignLoreEntry } from './lore-catalog.js';
import { readCampaignMaps } from './campaign-lore-views.js';
import { mountWorldChart } from './world-chart.js';

export function openWorldMap() {
    const target = readCampaignLoreContext();
    if (!target) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'mh-world';
    dialog.innerHTML = `<header class="mh-tools"><h2>World map</h2><button>Player</button><button>GM</button>
        <button class="close-world">Close</button></header><p role="status"></p><main></main><article></article>`;
    document.body.append(dialog);
    dialog.showModal();
    const [player, gm, close] = dialog.querySelectorAll('button');
    const main = dialog.querySelector('main'), info = dialog.querySelector('article'), status = dialog.querySelector('p');
    const abort = () => dialog.remove();
    target.signal?.addEventListener('abort', abort, { once: true });
    let localOpen = false;
    dialog.onclose = () => {
        if (localOpen) return;
        if (dialog.open) return;
        target.signal?.removeEventListener('abort', abort);
        dialog.remove();
    };
    close.onclick = () => dialog.close();
    let pending = false;
    async function request(action, body = {}) {
        if (target.signal?.aborted || !dialog.isConnected) throw new Error('Campaign changed.');
        const response = await multihogFetch('/api/multihog/maps/world', { method: 'POST', headers: getRequestHeaders(),
            signal: target.signal, body: JSON.stringify({ chatId: target.chatId, action, ...body }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not load geography.');
        if (target.signal?.aborted || !dialog.isConnected || readCampaignLoreContext()?.scopeId !== target.scopeId) throw new Error('Campaign changed.');
        return result;
    }
    function run(action) {
        return async event => {
            if (pending) return;
            pending = true;
            status.textContent = 'Working…';
            try {
                await action(event);
                if (status.textContent === 'Working…') status.textContent = '';
            } catch (error) { status.textContent = error.message; } finally { pending = false; }
        };
    }
    function button(container, label, action) {
        const node = document.createElement('button');
        node.textContent = label;
        node.onclick = run(action);
        container.append(node);
        return node;
    }
    function text(container, value) {
        const node = document.createElement('p');
        node.textContent = value;
        container.append(node);
        return node;
    }
    async function open(site) {
        info.replaceChildren();
        text(info, [site.label, site.state, site.learned].filter(Boolean).join(' · '));
        if (site.x === undefined) return;
        button(info, 'Read lore', async () => {
            const row = await readCampaignLoreEntry(site.id, 'LOC');
            text(info, [row?.renderedCore, row?.content].filter(Boolean).join('\n') || 'No description.');
        });
        if (site.hasMap) button(info, 'Local map', async () => {
            const { sites, currentLocation } = await readCampaignMaps();
            const match = sites.find(row => row.entryId === site.id);
            if (!match) throw new Error('Local map changed. Refresh the view.');
            const { openDungeonMapReadablePopup } = await import('../extensions/multihog/src/ui/panel/dungeon-map-panel.js');
            if (target.signal.aborted || !dialog.open) return;
            localOpen = true;
            dialog.close();
            try { await openDungeonMapReadablePopup(match.document, { siteId: site.id, siteLabel: match.siteRoot, currentLocation }); } finally {
                localOpen = false;
                if (dialog.isConnected) dialog.showModal();
            }
        });
    }
    function tree(container, locations) {
        const byId = new Map(locations.map(row => [row.id, row]));
        for (const row of locations) {
            const path = [row.label];
            let parent = byId.get(row.parentId);
            while (parent && path.length <= locations.length) {
                path.unshift(parent.label);
                parent = byId.get(parent.parentId);
            }
            text(container, row.tier + ' · ' + path.join(' › ') + ' (' + row.id + ')' + (row.provisional ? ' · provisional' : ''));
        }
    }
    function review(source, draft, active, catalog = draft.locations) {
        main.replaceChildren();
        info.replaceChildren();
        text(main, 'GM review · Private geography and undiscovered locations may appear here. Nothing changes until confirmation.');
        for (const key of ['evidence', 'inferences', 'conflicts']) {
            if (draft[key]?.length) text(main, key.toUpperCase() + '\n' + draft[key].join('\n'));
        }
        const form = document.createElement('div'), advanced = document.createElement('details');
        form.className = 'mh-world-form';
        advanced.innerHTML = '<summary>Advanced JSON</summary>';
        const editor = document.createElement('textarea');
        editor.setAttribute('aria-label', 'Geography proposal');
        editor.value = JSON.stringify(draft, null, 2);
        advanced.append(editor);
        main.append(form, advanced);
        const tools = document.createElement('div'), chart = document.createElement('div'), paths = document.createElement('details');
        tools.className = 'mh-tools';
        main.append(tools, chart, paths);
        let approved;
        async function preview() {
            const raw = editor.value;
            const data = await request('preview', { source, draft: JSON.parse(raw) });
            if (editor.value !== raw) return;
            mountWorldChart(chart, data, site => { status.textContent = site.label + ' · ' + site.id; });
            paths.innerHTML = '<summary>Location hierarchy</summary>';
            paths.open = true;
            tree(paths, data.locations);
            approved = { source, draft: JSON.parse(raw), mutationId: generateUuid() };
            save.disabled = Boolean(approved.draft.conflicts?.length);
            if (save.disabled) status.textContent = 'Resolve the listed conflicts and clear the conflicts array before confirming.';
        }
        button(tools, 'Preview changes', preview);
        const save = button(tools, active ? 'Confirm changes' : 'Confirm and enable', async () => {
            await request('commit', approved);
            await load(false);
        });
        button(tools, 'Cancel', () => load(false));
        function invalidate() {
            save.disabled = true;
            chart.replaceChildren();
            paths.replaceChildren();
        }
        const changed = value => {
            editor.value = JSON.stringify(value, null, 2);
            invalidate();
        };
        mountReview(form, draft, catalog, changed);
        editor.value = JSON.stringify(draft, null, 2);
        editor.oninput = invalidate;
        editor.onchange = run(() => mountReview(form, JSON.parse(editor.value), catalog, changed));
        save.disabled = true;
        return preview();
    }
    async function load(privateView) {
        const data = await request(privateView ? 'gm' : 'player');
        player.setAttribute('aria-pressed', String(!privateView));
        gm.setAttribute('aria-pressed', String(privateView));
        main.replaceChildren();
        info.replaceChildren();
        if (!data.active) {
            text(main, 'Your local maps are unchanged. Reconcile this campaign to enable the world map. Review may reveal GM knowledge.');
            button(main, 'Ask Lorebook Agent', async () => {
                const { source, draft, locations } = await request('propose');
                await review(source, draft, false, locations);
            });
            if (privateView) button(main, 'Classify manually', () => review(data.source, {
                locations: data.locations.map(({ id, label, parentId, tier }) => ({ id, label, parentId, tier })),
                sites: [], routes: [], transfers: [],
            }, false));
            return;
        }
        const chart = document.createElement('div');
        main.append(chart);
        mountWorldChart(chart, data, open);
        if (privateView) {
            button(main, 'Edit geography', () => review(data.source, {
                locations: data.locations.map(({ id, label, parentId, tier, provisional }) => ({ id, label, parentId, tier, provisional: Boolean(provisional) })),
                sites: data.sites.map(({ id, state, learned }) => ({ id, state, learned })),
                routes: data.routes, transfers: [],
            }, true));
            const paths = document.createElement('details');
            paths.innerHTML = '<summary>Location hierarchy</summary>';
            main.append(paths);
            tree(paths, data.locations);
        }
    }
    player.onclick = run(() => load(false));
    gm.onclick = run(() => load(true));
    player.click();
}
