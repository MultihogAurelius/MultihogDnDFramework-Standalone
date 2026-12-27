import { chat_metadata, getCurrentChatName, getRequestHeaders } from '../../../../../../script.js';
import { branchSqliteChat, getChatIdentity, getChatViewSignal } from '../../../../../chat-state-client.js';
import { submitEvolutionTask } from '../../../../../chat-submission-service.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../../../popup.js';
import { multihogFetchJson } from '../../../../../multihog/api-fetch.js';
import { readCampaignMaps } from '../../../../../multihog/campaign-lore-views.js';
import { askStudio } from '../../../../../multihog/studio-assistant.js';
import { mountWorldChart } from '../../../../../multihog/world-chart.js';
import { createWorldBaseline } from '../../../../../multihog/world-package.js';
import { openWorldChat, openWorldPackages } from '../../../../../multihog/world-packages.js';
import { getCampaignComponentRevision, flushStateSaves, readStateComponent } from '../../state/sqlite-state-store.js';
import { currentCampaignTimeMinutes, currentCampaignTimeLabel, delayJourney } from '../../../map-evolution-debug.js';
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
    const value = (row, field) => row?.[field] == null ? '—' : JSON.stringify(row[field]);
    summary.textContent = `${change.name} · ${change.kind} · ${change.site}`;
    pre.textContent = change.fields.map(field => `${field}: ${value(change.before, field)} → ${value(change.after, field)}`).join('\n');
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
            ${button('create', 'globe', 'Create a World')}${button('copy', 'copy', 'Copy Campaign for Simulation')}
            ${button('source', 'arrow-left', 'Return to Source')}${button('export', 'download', 'Export Baseline')}
            ${button('play', 'person-walking', 'Enter Play')}
        </div>
        <div data-simulation hidden>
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
            <label class="rt-simulation-check"><input type="checkbox" data-reveal> Reveal author view and spoilers</label>
            <div data-author hidden>
                <div class="rt-studio-fields">
                    <section><h4>World map</h4><div class="mh-world" data-chart></div>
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
        </div>
        <p role="status" aria-live="polite"></p>`;
    const field = key => host.querySelector(`[data-${key}]`);
    const action = key => host.querySelector(`[data-action="${key}"]`);
    const status = host.querySelector('[role=status]');
    let active = getChatIdentity(), signal = getChatViewSignal();
    let mapCount = null;
    let sites = [], records = [], comparison = [], busy = false, running = false, stop = null;
    const dialog = new Popup(host, POPUP_TYPE.TEXT, '', { wide: true, large: true, leftAlign: true,
        allowVerticalScrolling: true, okButton: 'Close', onClosing: () => !busy });
    dialog.dlg.classList.add('rt-world-simulation-dialog');
    const loaded = () => active.state === 'loaded' && !signal.aborted && getChatIdentity().chatId === active.chatId;
    const source = () => loaded() ? chat_metadata.simulation_source : null;
    const capture = () => { mapCount = null; active = getChatIdentity(); signal = getChatViewSignal(); };
    const schedule = () => simulationSchedule(Number(field('duration').value), Number(field('step').value), field('continuous').checked);
    const assertActive = () => { if (!loaded()) throw new Error('The active world changed.'); };
    const report = text => { status.textContent = text; };

    function sync() {
        const isCopy = Boolean(source());
        const entry = simulationEntry({ loaded: loaded(), mapCount, copy: isCopy,
            clockReady: loaded() && currentCampaignTimeMinutes() >= 0 });
        field('world').textContent = loaded() && (mapCount || entry.branch || entry.run)
            ? [getCurrentChatName(), mapCount === 1 ? '1 map' : mapCount + ' maps', currentCampaignTimeLabel()].filter(Boolean).join(' · ')
            : '';
        field('guidance').textContent = entry.guidance;
        action('create').hidden = Boolean(entry.exportable || entry.run);
        field('report').disabled = mapCount === 0;
        if (mapCount === 0) field('report').checked = true;
        action('copy').hidden = !entry.branch;
        action('source').hidden = !isCopy;
        action('export').hidden = !entry.exportable;
        action('play').hidden = !isCopy;
        field('simulation').hidden = !entry.run;
        field('settings').inert = busy;
        try { field('schedule').textContent = schedule().label; } catch (error) { field('schedule').textContent = error.message; }
        for (const control of host.querySelectorAll('button[data-action]')) control.disabled = busy;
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
            heading.textContent = `${tick.timeLabel} · ${tick.status || (tick.changes.length ? 'Committed' : 'No matching changes')}`;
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
                heading.textContent = `${tick.timeLabel} · ${tick.status || (changes.length ? 'Committed' : 'No matching changes')}`;
                other.append(heading, ...changes.map(changeDetails));
            }
            if (!comparable.length) other.textContent = 'This branch has no recorded ticks.';
        }
    }

    async function refreshAuthor() {
        assertActive();
        const [{ sites: mapped }, timeline, chart, branches] = await Promise.all([
            readCampaignMaps(), readWorld('evolution/timeline', { chatId: active.chatId }, signal),
            readWorld('maps/world', { chatId: active.chatId, action: 'gm' }, signal).catch(error => ({ error: error.message })),
            readWorld('evolution/branches', { chatId: active.chatId }, signal),
        ]);
        assertActive();
        if (!field('reveal').checked) return;
        sites = mapped;
        records = timeline;
        choices(field('site'), sites.map(row => [row.entryId, row.siteRoot]), 'All sites');
        choices(field('tick'), records.map(row => [row.id, row.timeLabel || row.id]).reverse(), 'All ticks');
        choices(field('branch'), branches.map(row => [row.id, row.name]), 'Choose a branch');
        const { value } = readStateComponent('map', { fields: ['mapEvolutionJourneys'] });
        choices(field('journey'), (value.mapEvolutionJourneys || []).filter(row => row.status === 'in_transit' && row.connectionKind === 'route')
            .map(row => [row.id, `${row.payload?.carrier?.name || 'Traveler'} · ${row.arrivesAtLabel}`]), 'Select a journey');
        if (!chart.active) field('chart').textContent = chart.error || 'This world has no chart available.';
        else mountWorldChart(field('chart'), chart, site => {
            field('site').value = sites.some(row => row.entryId === site.id) ? site.id : '';
            paintTimeline();
        });
        paintTimeline();
    }

    async function refreshScope(wanted) {
        assertActive();
        const { sites: mapped } = await readCampaignMaps();
        assertActive();
        mapCount = mapped.length;
        choices(field('scope'), mapped.map(row => [row.entryId, row.siteRoot]), mapped.length ? 'All mapped sites' : 'Region only');
        if (wanted && mapped.some(row => row.entryId === wanted)) field('scope').value = wanted;
        if (field('reveal').checked) await refreshAuthor();
    }

    async function copyWorld() {
        assertActive();
        await flushStateSaves();
        assertActive();
        const name = `${getCurrentChatName().slice(0, 130)} · Simulation ${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
        const copied = await branchSqliteChat({ name, headers: getRequestHeaders(), simulationCopy: true });
        assertActive();
        const priorScope = field('scope').value || siteId;
        await openWorldChat(copied);
        capture();
        await refreshScope(copied.entryIdMap?.[priorScope]);
    }

    async function simulate() {
        assertActive();
        if (!source()) throw new Error('Create a simulation copy first.');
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
                report(`Tick ${count} committed · ${output.timeLabel}`);
                if (field('reveal').checked) {
                    try { await refreshAuthor(); } catch (error) { report(`Tick ${count} committed · ${output.timeLabel}. ${error.message}`); }
                }
            } });
        report(`${stop.signal.aborted ? 'Stopped' : 'Completed'} after ${ticks} tick${ticks === 1 ? '' : 's'}.`);
    }

    async function exportBaseline() {
        assertActive();
        await flushStateSaves();
        assertActive();
        const { sites: mapped } = await readCampaignMaps();
        assertActive();
        if (!mapped.length) throw new Error('This world has no mapped sites to export.');
        const form = document.createElement('div');
        form.className = 'rt-map-studio';
        form.innerHTML = '<h3>Export a new baseline</h3><p>The package includes selected current maps, routes between them and author instructions. It may contain spoilers.</p>' +
            '<label>Sites<select multiple></select></label>';
        const select = form.querySelector('select');
        for (const row of mapped) select.add(new Option(row.siteRoot, row.entryId, false, field('scope').value === row.entryId));
        if (await new Popup(form, POPUP_TYPE.CONFIRM, '', { okButton: 'Review Baseline', leftAlign: true }).show() !== POPUP_RESULT.AFFIRMATIVE) return;
        assertActive();
        const selected = new Set([...select.selectedOptions].map(option => option.value));
        if (!selected.size) throw new Error('Select at least one site to export.');
        const [{ sites: current }, chart] = await Promise.all([readCampaignMaps(), readWorld('maps/world', {
            chatId: active.chatId, action: 'gm',
        }, signal)]);
        assertActive();
        const maps = current.filter(row => selected.has(row.entryId));
        if (maps.length !== selected.size) throw new Error('A selected map was removed. Select the sites again.');
        const instructions = readStateComponent('campaign-config', { fields: ['worldInstructions'] }).value.worldInstructions;
        const intervalHours = readStateComponent('global-config', { fields: ['mapEvolutionIntervalHours'] }).value.mapEvolutionIntervalHours;
        const title = getCurrentChatName().slice(0, 100) + ' · Baseline';
        const premise = chat_metadata.multihogScenario?.context || `Starting state for ${getCurrentChatName()}.`;
        await openWorldPackages(createWorldBaseline({ title, premise, time: currentCampaignTimeLabel(), maps, chart, instructions, intervalHours }), { inSimulation: true });
        capture();
        field('reveal').checked = false;
        field('author').hidden = true;
        await refreshScope();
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
        if (!field('reveal').checked) return;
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
        if (target === field('reveal')) {
            field('author').hidden = !target.checked;
            if (!target.checked) field('account').replaceChildren();
            else try { await refreshAuthor(); } catch (error) { report(error.message); }
        }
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
                await openWorldPackages(undefined, { inSimulation: true });
                capture();
                if (loaded()) await refreshScope();
            } else if (task === 'copy') await copyWorld();
            else if (task === 'source') {
                assertActive();
                const baseline = source();
                await openWorldChat({ chatId: baseline.chatId, name: baseline.label });
                capture();
                field('reveal').checked = false;
                field('author').hidden = true;
                field('account').replaceChildren();
                await refreshScope();
            } else if (task === 'play') {
                field('reveal').checked = false;
                field('author').hidden = true;
                busy = false;
                await dialog.completeAffirmative();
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
            if (field('reveal').checked && loaded()) await refreshAuthor().catch(() => {});
        } finally {
            busy = false;
            running = false;
            sync();
        }
    };
    sync();
    if (loaded()) {
        try { await refreshScope(siteId); } catch (error) { report(error.message); }
    }
    sync();
    await dialog.show();
}
