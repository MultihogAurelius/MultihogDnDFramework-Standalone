import { getCurrentChatName, getRequestHeaders } from '../../../../../../script.js';
import { getChatIdentity, getChatViewSignal } from '../../../../../chat-state-client.js';
import { submitEvolutionTask } from '../../../../../chat-submission-service.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../../../popup.js';
import { multihogFetchJson } from '../../../../../multihog/api-fetch.js';
import { readCampaignMaps } from '../../../../../multihog/campaign-lore-views.js';
import { readCampaignLoreContext } from '../../../../../multihog/lore-catalog.js';
import { askStudio } from '../../../../../multihog/studio-assistant.js';
import { generateUuid } from '../../../../../multihog/uuid.js';
import { createMutationEnvelopeStore } from '../../../../../multihog/mutation-envelope.js';

const campaignExportMutations = createMutationEnvelopeStore();
import { createGeographyDraft, mountReview, parseGeographyDraft } from '../../../../../multihog/world-review.js';
import { mountWorldChart } from '../../../../../multihog/world-chart.js';
import { getCampaignComponentRevision, flushStateSaves, readStateComponent } from '../../state/sqlite-state-store.js';
import { currentCampaignTimeMinutes, currentCampaignTimeLabel, delayJourney, setCampaignTimeLabel } from '../../../map-evolution-debug.js';
import { readEvolutionCurveballSettings } from '../../../map-evolution-curveballs.js';
import { simulationEntry, filterTimeline, runSimulation, simulationSchedule } from '../../../world-simulation.js';

const button = (action, icon, label) => `<button type="button" data-action="${action}"><i class="fa-solid fa-${icon}" aria-hidden="true"></i>${label}</button>`;

function choices(select, rows, empty) {
    const previous = select.value;
    select.replaceChildren(new Option(empty, ''), ...rows.map(([id, label]) => new Option(label, id)));
    if (rows.some(([id]) => id === previous)) select.value = previous;
}

function readWorld(path, body, signal) {
    return multihogFetchJson('/api/multihog/' + path, { method: 'POST', headers: getRequestHeaders(),
        body: JSON.stringify(body), signal });
}

function changeDetails(change) {
    const detail = document.createElement('details');
    const summary = document.createElement('summary');
    const pre = document.createElement('pre');
    const value = (row, field) => row?.[field] == null ? 'â€”' : JSON.stringify(row[field]);
    summary.textContent = `${change.name} Â· ${change.kind} Â· ${change.site}`;
    pre.textContent = change.fields.map(field => `${field}: ${value(change.before, field)} â†’ ${value(change.after, field)}`).join('\n');
    detail.append(summary, pre);
    return detail;
}

export async function openWorldSimulation({ siteId = '' } = {}) {
    const host = document.createElement('div');
    host.className = 'rt-map-studio rt-world-simulation';
    host.innerHTML = `
        <h3>Simulate a World</h3>
        <p data-world></p>
        <p data-guidance></p>
        <div class="rt-studio-bar">
            ${button('create', 'globe', 'Create or Manage Worlds')}
            ${button('export', 'download', 'Export World As…')}
            ${button('play', 'person-walking', 'Enter Play')}
        </div>
        <p role="status" aria-live="polite"></p>
        <div data-simulation hidden>
            <div class="rt-simulation-layout">
                <section>
                    <h4>World map</h4>
                    <p>Author view · includes undiscovered geography.</p>
                    <div class="mh-world" data-chart></div>
                    <div class="rt-studio-bar">
                        ${button('edit-map', 'pen-to-square', 'Edit Geography')}
                        ${button('local-map', 'map-location-dot', 'Open Site Map')}
                    </div>
                    <label>Local site<select data-local-site></select></label>
                    <section data-map-editor hidden>
                        <label>Describe a map change<textarea data-map-instruction rows="2" maxlength="7000"></textarea></label>
                        <div class="rt-studio-bar">
                            ${button('draft-map', 'wand-magic-sparkles', 'Draft With AI')}
                            ${button('preview-map', 'eye', 'Preview Changes')}
                            ${button('commit-map', 'check', 'Apply to Campaign')}
                            ${button('cancel-map', 'xmark', 'Discard Draft')}
                        </div>
                        <div class="mh-world-form" data-map-form></div>
                    </section>
                </section>
                <section>
                    <h4>Simulation</h4>
                    <div class="rt-studio-bar" data-start-clock hidden>
                        <label>Starting time<input data-start-time placeholder="Day 1, 08:00"></label>
                        ${button('start-clock', 'clock', 'Set Starting Time')}
                    </div>
                    <section data-settings>
                        <div class="rt-studio-bar">
                            <label>Scope<select data-scope></select></label>
                            <label>Duration (hours)<input type="number" data-duration value="24" min="1" max="876000"></label>
                            <label>Tick interval (hours)<input type="number" data-step value="8" min="1" max="876000"></label>
                        </div>
                        <div class="rt-studio-bar">
                            <label class="rt-simulation-check"><input type="checkbox" data-continuous> Run until stopped</label>
                            <label class="rt-simulation-check"><input type="checkbox" data-report checked> Regional reports</label>
                            <label class="rt-simulation-check"><input type="checkbox" data-curveballs checked> Curveballs</label>
                        </div>
                        <label>Event for the next tick<textarea data-event rows="2" maxlength="8000" placeholder="Early snow closes the mountain pass"></textarea></label>
                    </section>
                    <div class="rt-studio-bar">
                        ${button('save', 'play', 'Run Simulation')}${button('stop', 'stop', 'Stop After Tick')}
                        <output data-schedule></output>
                    </div>
                </section>
            </div>
            <div data-author>
                <div class="rt-studio-fields">
                    <section><h4>Journeys</h4>
                        <div class="rt-studio-bar"><label>In-transit route<select data-journey></select></label>
                            <label>Delay (hours)<input data-delay type="number" min="1" max="8760" value="24"></label></div>
                        <label>Reason for delay<input data-reason maxlength="500"></label>
                        <div class="rt-studio-bar">${button('delay', 'hourglass-half', 'Delay Journey')}</div>
                    </section>
                    <section><h4>Timeline</h4>
                        <label>Tick<select data-tick></select></label>
                        <div class="rt-studio-bar">
                            <label>Site<select data-site></select></label><label>Room<select data-room></select></label>
                            <label>Faction<input data-faction></label><label>Subject<input data-subject></label>
                        </div>
                        <div data-feed></div>
                        <label>Compare with<select data-branch></select></label>
                        <div data-comparison></div>
                        <details><summary>Diagnostics</summary><pre data-diagnostics></pre></details>
                        <details><summary>Current site state</summary><pre data-raw></pre></details>
                    </section>
                </div>
                <div class="rt-studio-bar">${button('account', 'book-open', 'Write Account')}
                    ${button('advice', 'lightbulb', 'Request Advice')}</div>
                <div data-account></div>
            </div>
        </div>`;
    const field = key => host.querySelector(`[data-${key}]`);
    const action = key => host.querySelector(`[data-action="${key}"]`);
    const status = host.querySelector('[role=status]');
    let active = getChatIdentity(), signal = getChatViewSignal();
    let mapCount = null;
    let chart = null, geography = null, sites = [], records = [], comparison = [], busy = false, running = false, stop = null;
    const dialog = new Popup(host, POPUP_TYPE.TEXT, '', { wide: true, large: true, leftAlign: true,
        allowVerticalScrolling: true, okButton: 'Close', onClosing: () => !busy });
    dialog.dlg.classList.add('rt-world-simulation-dialog');
    const loaded = () => active.state === 'loaded' && !signal.aborted && getChatIdentity().chatId === active.chatId;
    function capture() {
        const next = getChatIdentity();
        if (next.chatId !== active.chatId || signal.aborted) {
            mapCount = null;
            chart = null;
            sites = [];
            records = [];
            comparison = [];
            closeGeography();
            field('account').replaceChildren();
            paintChart(null);
            paintTimeline();
        }
        active = next;
        signal = getChatViewSignal();
    }
    const schedule = () => simulationSchedule(Number(field('duration').value), Number(field('step').value), field('continuous').checked);
    const assertActive = () => { if (!loaded()) throw new Error('The active world changed.'); };
    const report = text => { status.textContent = text; };

    function sync() {
        const clockReady = loaded() && currentCampaignTimeMinutes() >= 0;
        const entry = simulationEntry({ loaded: loaded(), mapCount, clockReady });
        field('world').textContent = loaded() && mapCount != null
            ? [getCurrentChatName(), mapCount === 1 ? '1 map' : mapCount + ' maps', currentCampaignTimeLabel()].filter(Boolean).join(' Â· ')
            : '';
        field('guidance').textContent = entry.guidance;
        action('create').hidden = loaded() && Boolean(mapCount || chart?.active || entry.run);
        field('report').disabled = mapCount === 0;
        if (mapCount === 0) field('report').checked = true;
        action('export').hidden = !entry.exportable;
        action('play').hidden = !loaded();
        field('simulation').hidden = !loaded();
        field('map-editor').inert = busy;

        field('settings').inert = busy;
        field('start-clock').hidden = clockReady;
        field('start-time').disabled = busy;
        try { field('schedule').textContent = schedule().label; } catch (error) { field('schedule').textContent = error.message; }
        for (const control of host.querySelectorAll('button[data-action]')) control.disabled = busy;
        action('save').disabled = busy || !entry.run || Boolean(geography);
        action('delay').disabled = busy || Boolean(geography) || !field('journey').value;
        action('edit-map').disabled = busy || !chart?.source || chart.disabled || Boolean(geography);
        action('local-map').disabled = busy || !field('local-site').value || Boolean(geography);
        action('commit-map').disabled = busy || !geography?.approved;
        action('export').disabled = busy || Boolean(geography);
        action('start-clock').disabled = busy || Boolean(geography);
        action('stop').disabled = !running || stop.signal.aborted;
    }

    function paintTimeline() {
        const selected = sites.find(row => row.entryId === field('site').value);
        choices(field('room'), (selected?.document.areas || []).map(room => [room.id, room.name]), 'All rooms');
        const selectedTick = field('tick').value;
        const filtered = filterTimeline(records, { siteId: field('site').value, room: field('room').value,
            faction: field('faction').value, subject: field('subject').value });
        const ticks = filtered.filter(tick => !selectedTick || tick.id === selectedTick).reverse();
        const feed = field('feed');
        feed.replaceChildren();
        for (const tick of ticks) {
            const heading = document.createElement('h5');
            heading.textContent = `${tick.timeLabel} Â· ${tick.status || (tick.changes.length ? 'Committed' : 'No matching changes')}`;
            feed.append(heading, ...tick.changes.map(changeDetails));
            if (tick.regional) {
                const regional = document.createElement('details');
                const label = document.createElement('summary');
                const text = document.createElement('pre');
                label.textContent = 'Regional report';
                text.textContent = tick.regional;
                regional.append(label, text);
                feed.append(regional);
            }
        }
        if (!ticks.length) feed.textContent = 'No recorded ticks yet.';
        field('diagnostics').textContent = JSON.stringify(ticks.map(({ changes, regional, ...tick }) => tick), null, 2);
        field('raw').textContent = selected ? JSON.stringify(selected.document, null, 2) : 'Select a site to inspect its current state.';
        const other = field('comparison');
        other.replaceChildren();
        if (field('branch').value) {
            const filters = { room: field('room').value, faction: field('faction').value, subject: field('subject').value };
            const comparable = filterTimeline(comparison, filters).slice().reverse();
            for (const tick of comparable) {
                const heading = document.createElement('h5');
                const changes = selected ? tick.changes.filter(change => change.site === selected.siteRoot) : tick.changes;
                heading.textContent = `${tick.timeLabel} Â· ${tick.status || (changes.length ? 'Committed' : 'No matching changes')}`;
                other.append(heading, ...changes.map(changeDetails));
            }
            if (!comparable.length) other.textContent = 'This branch has no recorded ticks.';
        }
    }

    function paintChart(data) {
        const container = field('chart');
        if (!data?.active && !data?.sites) {
            container.textContent = data?.error || (data?.disabled
                ? 'Enable World Maps in Components to edit overland geography.'
                : 'No overland chart yet. Local maps are available below.');
            return;
        }
        mountWorldChart(container, data, site => {
            const local = sites.some(row => row.entryId === site.id) ? site.id : '';
            field('site').value = local;
            field('local-site').value = local;
            paintTimeline();
            sync();
        });
    }

    async function refreshAuthor() {
        assertActive();
        const [mapped, world] = await Promise.all([
            readCampaignMaps().catch(error => ({ sites: [], error: error.message })),
            readWorld('maps/world', { chatId: active.chatId, action: 'gm' }, signal)
                .catch(error => ({ error: error.message })),
        ]);
        assertActive();
        sites = mapped.sites;
        mapCount = mapped.error ? null : sites.length;
        chart = world;
        const options = sites.map(row => [row.entryId, row.siteRoot]);
        choices(field('scope'), options, sites.length ? 'All mapped sites' : 'Region only');
        choices(field('site'), options, 'All sites');
        choices(field('local-site'), options, 'Select a site');
        if (!geography) paintChart(chart);
        const { value } = readStateComponent('map', { fields: ['mapEvolutionJourneys'] });
        choices(field('journey'), (value.mapEvolutionJourneys || []).filter(row => row.status === 'in_transit' && row.connectionKind === 'route')
            .map(row => [row.id, `${row.payload?.carrier?.name || 'Traveler'} · ${row.arrivesAtLabel}`]), 'Select a journey');
        if (mapped.error) report(mapped.error);
        const [timeline, branches] = await Promise.all([
            readWorld('evolution/timeline', { chatId: active.chatId }, signal),
            readWorld('evolution/branches', { chatId: active.chatId }, signal),
        ]);
        assertActive();
        records = timeline;
        choices(field('tick'), records.map(row => [row.id, row.timeLabel || row.id]).reverse(), 'All ticks');
        choices(field('branch'), branches.map(row => [row.id, row.name]), 'Choose a branch');
        paintTimeline();
    }

    function closeGeography() {
        geography = null;
        field('map-editor').hidden = true;
        field('map-form').replaceChildren();
        field('map-instruction').value = '';
    }

    function editGeography() {
        const { locations, territories = [], sites: points = [], source } = chart;
        const positions = new Map([...territories, ...points].map(point => [point.id, point]));
        geography = {
            source,
            catalog: locations.map(row => ({ ...row, position: positions.get(row.id) })),
            draft: createGeographyDraft(chart),
            approved: null,
        };
        drawGeographyForm();
        field('map-editor').hidden = false;
    }

    function drawGeographyForm() {
        mountReview(field('map-form'), geography.draft, geography.catalog, () => {
            if (geography.approved) {
                geography.approved = null;
                paintChart(chart);
            }
            report('Preview the revised draft before applying it.');
            sync();
        });
    }

    async function previewGeography(draft) {
        assertActive();
        const { source } = geography;
        geography.approved = null;
        const preview = await readWorld('maps/world', { chatId: active.chatId, action: 'preview', source, draft }, signal);
        assertActive();
        return preview;
    }

    async function proposeGeography() {
        const instruction = field('map-instruction').value.trim();
        if (!instruction) throw new Error('Describe the geography change you want to make.');
        report('Drafting geography changes…');
        const answer = await askStudio('geography', {
            draft: geography.draft,
            landmarks: geography.catalog.filter(row => row.position).map(({ id, position: { x, y } }) => ({ id, x, y })),
        }, instruction);
        assertActive();
        const draft = parseGeographyDraft(answer, chart);
        const submitted = JSON.stringify(draft);
        const preview = await previewGeography(draft);
        geography.draft = draft;
        drawGeographyForm();
        approvePreview(JSON.stringify(draft) === submitted ? preview : await previewGeography(draft));
    }

    function approvePreview(preview) {
        paintChart(preview);
        if (geography.draft.conflicts?.length) {
            report(geography.draft.conflicts.join(' '));
            return;
        }
        geography.approved = { source: geography.source, draft: structuredClone(geography.draft), mutationId: generateUuid() };
        report('Draft preview · review the map before applying changes to this campaign.');
    }

    async function simulate() {
        assertActive();
        if (!simulationEntry({ loaded: true, mapCount, clockReady: currentCampaignTimeMinutes() >= 0 }).run) throw new Error('The campaign clock or maps are unavailable.');
        const target = active.chatId;
        const selected = field('scope').value;
        const worldReport = field('report').checked;
        const { value } = readStateComponent('campaign-config', { fields: ['mapEvolutionCurveballs'] });
        const curveballs = { ...readEvolutionCurveballSettings(value.mapEvolutionCurveballs), enabled: field('curveballs').checked };
        const plan = schedule();
        const instruction = field('event').value.trim();
        stop = new AbortController();
        running = true;
        sync();
        const ticks = await runSimulation({ schedule: plan, instruction,
            stopped: () => stop.signal.aborted,
            send: async intent => {
                assertActive();
                await flushStateSaves();
                assertActive();
                return submitEvolutionTask({ ...intent, ...(selected && { siteIds: [selected] }),
                    simulation: { worldReport, curveballs, trackerRevision: getCampaignComponentRevision(target, 'tracker') } },
                { stopSignal: stop.signal, targetChatId: target });
            },
            afterTick: async (count, output) => {
                field('event').value = '';
                sync();
                report(`Tick ${count} committed Â· ${output.timeLabel}`);
                try { await refreshAuthor(); } catch (error) { report(`Tick ${count} committed Â· ${output.timeLabel}. ${error.message}`); }
            } });
        report(`${stop.signal.aborted ? 'Stopped' : 'Completed'} after ${ticks} tick${ticks === 1 ? '' : 's'}.`);
    }

    async function exportBaseline() {
        assertActive();
        await flushStateSaves();
        capture();
        assertActive();
        const exportTarget = { chatId: active.chatId, revision: active.revision, loadToken: active.loadToken };
        const exportSignal = signal;
        const assertExportTarget = () => {
            const identity = getChatIdentity();
            if (exportSignal.aborted || identity.state !== 'loaded' || identity.chatId !== exportTarget.chatId
                || identity.revision !== exportTarget.revision || identity.loadToken !== exportTarget.loadToken) {
                throw new Error('The active world changed during export.');
            }
        };
        const form = document.createElement('div');
        form.className = 'rt-map-studio';
        form.innerHTML = '<h3>Export World As…</h3>'
            + '<p>Save an independent library copy of the complete world map, local maps, permanent location lore and world-owned simulation state.</p>'
            + '<p>Messages, protagonist and party state, player knowledge, quests, memo, Narrator settings and execution history stay behind. Absolute world time is preserved.</p>'
            + '<label>World name<input data-export-name maxlength="120"></label><p data-export-status role="status"></p>';
        form.querySelector('[data-export-name]').value = `${getCurrentChatName().slice(0, 100)} · World`;
        const result = await new Popup(form, POPUP_TYPE.CONFIRM, '', { okButton: 'Export World', leftAlign: true }).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) return;
        assertExportTarget();
        const name = form.querySelector('[data-export-name]').value.trim();
        if (!name) throw new Error('Enter a world name.');
        const [{ inspectAdventureScopeState }, { exportCampaignWorldAs, requireWorldExportReceipt }] = await Promise.all([
            import('../../../../../multihog/adventure-wizard-client.js'),
            import('../../../../../multihog/world-library-client.js'),
        ]);
        assertExportTarget();
        capture();
        assertActive();
        const scopeContext = readCampaignLoreContext();
        if (!scopeContext || scopeContext.chatId !== active.chatId) throw new Error('Load a campaign before exporting.');
        // Pin every authority the export candidate binds before the asynchronous
        // scope inspection so a navigation, scope retarget or revision change
        // during the inspection can never mix campaigns into one candidate.
        const pinned = {
            chatId: active.chatId,
            revision: active.revision,
            loadToken: active.loadToken,
            signal,
            scopeId: scopeContext.scopeId,
            componentRevisions: Object.fromEntries(['campaign-config', 'scheduler', 'map', 'tracker'].map(component => [
                component, getCampaignComponentRevision(active.chatId, component),
            ])),
            globalRevision: readStateComponent('global-config', { fields: [] }).revision,
        };
        const scope = await inspectAdventureScopeState();
        capture();
        const identity = getChatIdentity();
        const scopeAfter = readCampaignLoreContext();
        if (pinned.signal.aborted || identity.state !== 'loaded' || identity.chatId !== pinned.chatId
            || identity.revision !== pinned.revision || identity.loadToken !== pinned.loadToken) {
            throw new Error('The active world changed during export inspection.');
        }
        if (!scopeAfter || scopeAfter.chatId !== pinned.chatId || scopeAfter.scopeId !== pinned.scopeId
            || scope.chatId !== pinned.chatId || scope.scopeId !== pinned.scopeId) {
            throw new Error('The campaign lore scope changed during export inspection.');
        }
        for (const [component, revision] of Object.entries(pinned.componentRevisions)) {
            if (getCampaignComponentRevision(pinned.chatId, component) !== revision) {
                throw new Error('The campaign state changed during export inspection.');
            }
        }
        if (readStateComponent('global-config', { fields: [] }).revision !== pinned.globalRevision) {
            throw new Error('The campaign state changed during export inspection.');
        }
        const candidate = { chatId: pinned.chatId, expectedChatRevision: pinned.revision, loadToken: pinned.loadToken,
            expectedScopeRevision: scope.scopeRevision, expectedGlobalRevision: pinned.globalRevision,
            componentRevisions: pinned.componentRevisions, bookRevisions: scope.bookRevisions, name };
        const key = `${active.chatId}:${JSON.stringify(candidate)}`;
        const args = campaignExportMutations.get(key, () => candidate);
        try {
            const saved = requireWorldExportReceipt(await exportCampaignWorldAs({ ...args, signal }));
            campaignExportMutations.acknowledge(key);
            assertActive();
            report(`Saved “${saved.world.title}” as library world ${saved.world.id}.`);
            capture();
            if (loaded()) await refreshAuthor();
        } catch (error) {
            campaignExportMutations.fail(key, error);
            throw error;
        }
    }

    async function writeAccount(kind) {
        const changes = filterTimeline(records, { siteId: field('site').value, room: field('room').value,
            faction: field('faction').value, subject: field('subject').value })
            .filter(tick => !field('tick').value || tick.id === field('tick').value)
            .flatMap(tick => tick.changes.map(change => {
                const { before, after, fields, id, ...summary } = change;
                const values = row => Object.fromEntries(fields.filter(key => row?.[key] !== undefined).map(key => [key, row[key]]));
                return { tick: tick.id, time: tick.timeLabel, id, ...summary,
                    before: values(before), after: values(after) };
            }));
        if (!changes.length) throw new Error('Select a tick or site with recorded changes.');
        const request = kind === 'advice'
            ? 'Provide author advice. Cite the applicable tick and change IDs for each suggestion.'
            : 'Write an account of committed changes. Cite the tick and change IDs for every claim. Omit advice.';
        const answer = JSON.parse(await askStudio('history', changes, request +
            ' Return only a JSON array with objects {"text":"One claim or suggestion","citations":["exact change ID"]}.'));
        const ids = new Set(changes.map(change => change.id));
        if (!Array.isArray(answer) || !answer.length || !answer.every(row => typeof row?.text === 'string'
            && row.text.trim() && Array.isArray(row.citations) && row.citations.length && row.citations.every(id => ids.has(id)))) {
            throw new Error('The response included a claim without a valid citation to a recorded change.');
        }
        assertActive();
        const heading = document.createElement('h4');
        heading.textContent = kind === 'advice' ? 'AI author advice' : 'AI account';
        const body = document.createElement('ul');
        for (const { text, citations } of answer) {
            const line = document.createElement('li');
            line.textContent = `${text} [${citations.join(', ')}]`;
            body.append(line);
        }
        field('account').replaceChildren(heading, body);
    }

    host.onchange = async ({ target }) => {
        if (target === field('branch')) {
            const id = target.value;
            comparison = [];
            try {
                const timeline = id ? await readWorld('evolution/timeline', { chatId: id }, signal) : [];
                assertActive();
                if (field('branch').value === id) comparison = timeline;
            } catch (error) { report(error.message); }
            paintTimeline();
        }
        if (target.matches('[data-tick],[data-site],[data-room],[data-subject],[data-faction]')) paintTimeline();
        sync();
    };
    host.onclick = async event => {
        const task = event.target.closest('button[data-action]')?.dataset.action;
        if (task === 'stop' && running) { stop.abort(); sync(); report('Stopping after the current tick.'); return; }
        if (!task || busy) return;
        busy = true;
        sync();
        try {
            if (task === 'create') {
                const { openWorldLibraryManager } = await import('../../../../../multihog/world-library-manager.js');
                await openWorldLibraryManager();
                capture();
                if (loaded()) await refreshAuthor();
            } else if (task === 'edit-map') {
                assertActive();
                editGeography();
            } else if (task === 'cancel-map') {
                closeGeography();
                paintChart(chart);
                report('Draft discarded.');
                await refreshAuthor();
            } else if (task === 'preview-map') {
                approvePreview(await previewGeography(geography.draft));
            } else if (task === 'draft-map') {
                await proposeGeography();
            } else if (task === 'commit-map') {
                assertActive();
                try {
                    await readWorld('maps/world', { chatId: active.chatId, action: 'commit', ...geography.approved }, signal);
                } catch (error) {
                    if (error.status === 409 || error.code === 'REVISION_CONFLICT') {
                        geography.approved = null;
                        throw new Error('The campaign map changed. Discard this draft and reopen Edit Geography.');
                    }
                    throw error;
                }
                closeGeography();
                report('Geography saved to this campaign.');
                await refreshAuthor();
            } else if (task === 'local-map') {
                assertActive();
                const site = sites.find(row => row.entryId === field('local-site').value);
                const { openDungeonMapReadablePopup } = await import('./dungeon-map-panel.js');
                assertActive();
                await openDungeonMapReadablePopup(site.document, { siteId: site.entryId, siteLabel: site.siteRoot });
                await refreshAuthor();
            } else if (task === 'play') {
                busy = false;
                await dialog.completeAffirmative();
            } else if (task === 'start-clock') {
                assertActive();
                const result = await setCampaignTimeLabel(field('start-time').value);
                if (!result.ok) throw new Error(result.error);
                report('Campaign clock set.');
            } else if (task === 'save') await simulate();
            else if (task === 'export') await exportBaseline();
            else if (task === 'delay') {
                assertActive();
                await delayJourney(field('journey').value, Number(field('delay').value) * 60, field('reason').value.trim());
                await refreshAuthor();
                report('Journey delayed.');
            } else await writeAccount(task);
        } catch (error) {
            report(error.message);
            if (loaded() && !geography) await refreshAuthor().catch(() => {});
        } finally {
            busy = false;
            running = false;
            sync();
        }
    };
    sync();
    if (loaded()) {
        try { await refreshAuthor(); } catch (error) { report(error.message); }
        if (sites.some(row => row.entryId === siteId)) {
            for (const key of ['scope', 'site', 'local-site']) field(key).value = siteId;
            paintTimeline();
        }
    }
    sync();
    await dialog.show();
}
