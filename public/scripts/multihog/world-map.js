import { createGeographyDraft, mountReview } from './world-review.js';
import { generateUuid } from './uuid.js';
import { getRequestHeaders } from '../../script.js';
import { multihogFetch } from './api-fetch.js';
import { readCampaignLoreContext, readCampaignLoreEntry } from './lore-catalog.js';
import { readCampaignMaps } from './campaign-lore-views.js';
import { getDistanceUnits, setDistanceUnits } from './distance-units.js';
import { mountWorldChart } from './world-chart.js';

export function openWorldMap({ initialTab = 'player' } = {}) {
    const target = readCampaignLoreContext();
    if (!target) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'mh-world';
    dialog.innerHTML = `<header class="mh-tools"><h2>World map</h2><select aria-label="Distance units"><option value="metric">Metric (km)</option><option value="imperial">Imperial (mi)</option></select><button type="button" data-world-action="player">Player</button><button type="button" data-world-action="gm">GM</button><button type="button" data-world-action="export" hidden>Export World As…</button>
        <button type="button" data-world-action="close" class="close-world">Close</button></header><p role="status"></p><main></main><article></article>`;
    document.body.append(dialog);
    dialog.showModal();
    const unitsSelect = dialog.querySelector('select');
    unitsSelect.value = getDistanceUnits();
    const player = dialog.querySelector('[data-world-action="player"]');
    const gm = dialog.querySelector('[data-world-action="gm"]');
    const exportBtn = dialog.querySelector('[data-world-action="export"]');
    const close = dialog.querySelector('[data-world-action="close"]');
    const main = dialog.querySelector('main'), info = dialog.querySelector('article'), status = dialog.querySelector('p');
    const abort = () => dialog.remove();
    target.signal?.addEventListener('abort', abort, { once: true });
    let localOpen = false;
    let currentTab = null;
    let pendingReview = null;
    const setTabPressed = tab => {
        currentTab = tab;
        player.setAttribute('aria-pressed', String(tab === 'player'));
        gm.setAttribute('aria-pressed', String(tab === 'gm'));
    };
    function projectPreviewForPlayer(data) {
        if (!data) return { territories: [], sites: [], routes: [] };
        const sites = [];
        const markers = new Set();
        for (const site of data.sites || []) {
            if (site.state === 'hidden') continue;
            const item = { id: site.id, label: site.label, state: site.state, learned: site.learned };
            if (site.state !== 'known') {
                markers.add(site.id);
                Object.assign(item, { x: site.x, y: site.y, hasMap: Boolean(site.hasMap), territories: site.territories || [] });
            }
            sites.push(item);
        }
        const routes = (data.routes || []).filter(route => route.known).map(route =>
            markers.has(route.from) && markers.has(route.to) ? { ...route } : { learned: route.learned });
        const visibleTerritories = new Set(sites.flatMap(site => (site.territories || []).map(row => row.id)));
        const territories = (data.territories || []).filter(t => {
            if (t.state === 'hidden') return false;
            return Boolean((t.state && t.state !== 'hidden') || visibleTerritories.has(t.id));
        });
        return { territories, sites, routes };
    }
    dialog.onclose = () => {
        if (localOpen) return;
        if (dialog.open) return;
        target.signal?.removeEventListener('abort', abort);
        dialog.remove();
    };
    close.onclick = () => dialog.close();
    const PREVIEW_DETACHED_KEY = 'multihog.worldPreviewDetached';
    let previewDetached = true;
    try { previewDetached = globalThis.localStorage?.getItem(PREVIEW_DETACHED_KEY) !== 'false'; } catch { /* ignore */ }
    function setPreviewDetached(next) {
        previewDetached = Boolean(next);
        try { globalThis.localStorage?.setItem(PREVIEW_DETACHED_KEY, String(previewDetached)); } catch { /* ignore */ }
        dialog.classList.toggle('is-detached', previewDetached);
    }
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
    function notes(draft) {
        const sections = [['evidence', 'Evidence'], ['inferences', 'Inferences'], ['conflicts', 'Conflicts']].filter(([key]) => draft[key]?.length);
        if (!sections.length) return null;
        const box = document.createElement('details');
        box.className = 'mh-world-notes';
        box.open = Boolean(draft.conflicts?.length);
        const summary = document.createElement('summary');
        summary.textContent = 'Lorebook Agent notes · ' + sections.map(([key, label]) => draft[key].length + ' ' + label.toLowerCase()).join(' · ');
        const body = document.createElement('div');
        body.className = 'mh-world-notes-body';
        for (const [key, label] of sections) {
            const section = document.createElement('section');
            if (key === 'conflicts') section.className = 'is-conflict';
            const heading = document.createElement('h3');
            heading.textContent = label;
            const list = document.createElement('ul');
            for (const item of draft[key]) {
                const li = document.createElement('li');
                li.textContent = String(item);
                list.append(li);
            }
            section.append(heading, list);
            body.append(section);
        }
        box.append(summary, body);
        return box;
    }
    async function renderPlayerReview(state) {
        pendingReview = state;
        setTabPressed('player');
        exportBtn.hidden = true;
        dialog.classList.remove('is-review');
        main.replaceChildren();
        info.replaceChildren();
        const lead = text(main, 'Unconfirmed preview · Player view. Only player-visible geography is shown. Switch to GM to edit or confirm.');
        lead.className = 'mh-world-lead';
        const actions = document.createElement('div');
        actions.className = 'mh-tools';
        button(actions, 'Open GM editor', () => review(state.source, state.draft, state.active, state.catalog, 'gm'));
        button(actions, 'Cancel', () => {
            pendingReview = null;
            return load(false);
        });
        main.append(actions);
        const chart = document.createElement('div');
        main.append(chart);
        if (!state.previewData) {
            try {
                state.previewData = await request('preview', { source: state.source, draft: state.draft });
            } catch (error) {
                status.textContent = error.message + ' — switch to GM to fix the draft.';
                return;
            }
        }
        if (currentTab !== 'player' || !chart.isConnected) return;
        mountWorldChart(chart, projectPreviewForPlayer(state.previewData), open);
    }
    function review(source, draft, active, catalog = draft.locations, tab = 'gm') {
        const state = pendingReview && pendingReview.source === source ? pendingReview : { source, draft, active, catalog, previewData: null };
        state.draft = draft;
        state.active = active;
        state.catalog = catalog;
        pendingReview = state;
        if (tab === 'player') return renderPlayerReview(state);
        setTabPressed('gm');
        exportBtn.hidden = true;
        main.replaceChildren();
        info.replaceChildren();
        dialog.classList.add('is-review');
        const lead = text(main, 'GM review · Private geography and undiscovered locations may appear here. Nothing changes until confirmation.');
        lead.className = 'mh-world-lead';
        const noteBox = notes(draft);
        if (noteBox) main.append(noteBox);
        const split = document.createElement('div');
        split.className = 'mh-world-split';
        const left = document.createElement('div');
        left.className = 'mh-world-editor';
        const form = document.createElement('div'), advanced = document.createElement('details');
        form.className = 'mh-world-form';
        advanced.innerHTML = '<summary>Advanced JSON</summary>';
        const editor = document.createElement('textarea');
        editor.setAttribute('aria-label', 'Geography proposal');
        editor.value = JSON.stringify(draft, null, 2);
        advanced.append(editor);
        const tools = document.createElement('div');
        tools.className = 'mh-tools mh-world-actions';
        left.append(form, advanced);
        const previewPane = document.createElement('aside');
        previewPane.className = 'mh-world-preview';
        const chart = document.createElement('div'), paths = document.createElement('details');
        previewPane.append(chart, paths);
        split.append(left, previewPane);
        main.append(split, tools);
        const applyLayout = () => {
            dialog.classList.toggle('is-detached', previewDetached);
            split.classList.toggle('is-detached', previewDetached);
        };
        applyLayout();
        let approved;
        let previewTimer = null;
        function clearPreviewTimer() {
            if (previewTimer !== null) {
                clearTimeout(previewTimer);
                previewTimer = null;
            }
        }
        async function preview() {
            clearPreviewTimer();
            const raw = editor.value;
            let parsed;
            try {
                parsed = JSON.parse(raw);
            } catch (error) {
                save.disabled = true;
                status.textContent = 'Invalid JSON: ' + error.message;
                return;
            }
            try {
                const data = await request('preview', { source, draft: parsed });
                if (editor.value !== raw || !form.isConnected) return;
                mountWorldChart(chart, data, site => { status.textContent = site.label + ' · ' + site.id; });
                paths.innerHTML = '<summary>Location hierarchy</summary>';
                paths.open = true;
                tree(paths, data.locations);
                approved = { source, draft: parsed, mutationId: generateUuid() };
                state.draft = approved.draft;
                state.previewData = data;
                save.disabled = Boolean(approved.draft.conflicts?.length);
                status.textContent = save.disabled
                    ? 'Resolve the listed conflicts and clear the conflicts array before confirming.'
                    : '';
            } catch (error) {
                if (editor.value !== raw || !form.isConnected) return;
                save.disabled = true;
                status.textContent = error.message;
            }
        }
        function schedulePreview() {
            save.disabled = true;
            clearPreviewTimer();
            previewTimer = setTimeout(() => {
                previewTimer = null;
                if (form.isConnected) preview();
            }, 250);
        }
        const detachBtn = button(tools, previewDetached ? 'Move preview below' : 'Move preview beside', () => {
            setPreviewDetached(!previewDetached);
            applyLayout();
            detachBtn.textContent = previewDetached ? 'Move preview below' : 'Move preview beside';
        });
        button(tools, 'Refresh preview', preview);
        button(tools, 'Cancel', () => {
            clearPreviewTimer();
            pendingReview = null;
            return load(true);
        }).classList.add('push-right');
        const save = button(tools, active ? 'Confirm changes' : 'Confirm and enable', async () => {
            clearPreviewTimer();
            await request('commit', approved);
            pendingReview = null;
            await load(false);
        });
        save.classList.add('is-primary');
        const changed = value => {
            state.draft = value;
            editor.value = JSON.stringify(value, null, 2);
            schedulePreview();
        };
        mountReview(form, draft, catalog, changed);
        editor.value = JSON.stringify(draft, null, 2);
        editor.oninput = schedulePreview;
        editor.onchange = run(() => {
            const parsed = JSON.parse(editor.value);
            state.draft = parsed;
            mountReview(form, parsed, catalog, changed);
            return preview();
        });
        save.disabled = true;
        return preview();
    }
    async function load(privateView) {
        const data = await request(privateView ? 'gm' : 'player');
        setTabPressed(privateView ? 'gm' : 'player');
        dialog.classList.remove('is-review');
        main.replaceChildren();
        info.replaceChildren();
        if (!data.active) {
            exportBtn.hidden = true;
            text(main, 'Your campaign was created before the World Map feature. This wizard builds a world map from your existing location data and reconciles it with the feature. Your local maps stay unchanged. Reviewing the proposal may reveal GM knowledge.');
            button(main, 'Ask Lorebook Agent', async () => {
                const { source, draft, locations } = await request('propose');
                if (!draft.conflicts?.length) {
                    try {
                        await request('preview', { source, draft });
                        await request('commit', { source, draft, mutationId: generateUuid() });
                        pendingReview = null;
                        await load(privateView);
                        return;
                    } catch {
                        // Fall through to the review editor so the user can fix validation errors.
                    }
                }
                await review(source, draft, false, locations, privateView ? 'gm' : 'player');
            });
            if (privateView) button(main, 'Classify manually', () => review(data.source, {
                locations: data.locations.map(({ id, label, parentId, tier }) => ({ id, label, parentId, tier })),
                sites: [], routes: [], transfers: [],
            }, false, data.locations, 'gm'));
            return;
        }
        exportBtn.hidden = false;
        const chart = document.createElement('div');
        main.append(chart);
        mountWorldChart(chart, data, open);
        if (privateView) {
            const positions = new Map([...data.territories, ...data.sites].map(point => [point.id, point]));
            const actions = document.createElement('div');
            actions.className = 'mh-tools';
            main.append(actions);
            button(actions, 'Edit geography', () => review(data.source, createGeographyDraft(data), true,
                data.locations.map(row => ({ ...row, position: positions.get(row.id) })), 'gm'));
            button(actions, 'Delete world map', async () => {
                if (!globalThis.confirm?.('Delete the current world map? Territory circles, site positions, and routes will be cleared. Your location lore entries and local maps will be kept so you can rebuild the world map with the Lorebook Agent.')) return;
                await request('delete', { source: data.source, mutationId: generateUuid() });
                pendingReview = null;
                await load(true);
            }).classList.add('is-danger');
            const paths = document.createElement('details');
            paths.innerHTML = '<summary>Location hierarchy</summary>';
            main.append(paths);
            tree(paths, data.locations);
        }
    }
    async function switchTab(tab) {
        if (currentTab === tab) return;
        if (pendingReview) return review(pendingReview.source, pendingReview.draft, pendingReview.active, pendingReview.catalog, tab);
        return load(tab === 'gm');
    }
    unitsSelect.onchange = run(async () => {
        setDistanceUnits(unitsSelect.value);
        if (pendingReview) return review(pendingReview.source, pendingReview.draft, pendingReview.active, pendingReview.catalog, currentTab || 'player');
        return load(currentTab === 'gm');
    });
    player.onclick = run(() => switchTab('player'));
    gm.onclick = run(() => switchTab('gm'));
    exportBtn.onclick = run(async () => {
        const { exportActiveCampaignWorld } = await import('../extensions/multihog/src/ui/panel/world-export.js');
        const { saved, cancelled } = await exportActiveCampaignWorld();
        if (!cancelled && saved?.world) {
            status.textContent = `Saved “${saved.world.title}” to World Library.`;
        }
    });
    (initialTab === 'gm' ? gm : player).click();
}
