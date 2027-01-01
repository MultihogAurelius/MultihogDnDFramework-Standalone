import { Popup, POPUP_TYPE } from '../popup.js';
import { applySettingsThemeToPopup } from '../extensions/multihog/src/ui/settings-popup.js';
import {
    advanceWorldSimulation, cancelWorldSimulationTick, exportWorldSimulation, getWorldSimulationStatus, getWorldSimulationTimeline,
    listWorldSimulations, listWorldSimulationProfiles, previewSavedWorld, setWorldSimulationSchedule,
    startWorldSimulation, requireWorldExportReceipt, setWorldSimulationForum,
} from './world-library-client.js';
import { mountWorldForum } from './world-forum-panel.js';
import { worldLibraryChart } from './world-library-package.js';
import { setSelectedSavedWorld } from './selected-world-state.js';
import { createChronicleReader } from './chronicle-reader.js';
import { mountWorldChart } from './world-chart.js';
import { simulationEventText, activeJourneyLabel, appendSimulationActivity, createSimulationReplay, openChronicleDetails, replayable } from './simulation-replay.js';
import { createMutationEnvelopeStore, isDefinitiveMutationError } from './mutation-envelope.js';
import {
    formatIndependentTickSummary,
    openThemedTextPrompt,
    readSimulationUiMode,
    SIMULATION_DURATION_PRESETS,
    writeSimulationUiMode,
} from './world-simulation-ui.js';

const simulationMutations = createMutationEnvelopeStore();

function node(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
}

function tickIdentity(tick, index) {
    return String(tick?.id || tick?.runId || `${tick?.timeLabel || tick?.createdAt || 'tick'}-${index}`);
}

function timelineSignature(timeline) {
    return JSON.stringify((timeline || []).map((tick, index) => [
        tickIdentity(tick, index),
        tick?.status || '',
        tick?.timeLabel || '',
        tick?.output || null,
        tick?.activity || null,
        (tick?.chronicles || []).map(item => [item.id, item.revision, item.selectionKey]),
    ]));
}

/** Author-only simulation UI. It never reads or activates a loaded chat. */
export async function openIndependentWorldSimulation({ worldId, revision, onChanged = () => {} } = {}) {
    const host = node('div', 'rt-world-library-manager rt-independent-simulation');
    let uiMode = readSimulationUiMode();
    const presetMarkup = SIMULATION_DURATION_PRESETS.map(preset =>
        `<button type="button" class="rt-sim-preset-btn" data-action="preset" data-preset-hours="${preset.hours}" aria-pressed="false">${preset.label}</button>`).join('');
    host.innerHTML = `<header class="rt-sim-header">
            <div class="rt-sim-header-copy">
                <div class="rt-sim-title-row">
                    <h3 data-title>Independent World Simulation</h3>
                    <span class="rt-sim-badge">Independent World</span>
                </div>
                <p class="rt-world-library-help">Advances on its own persistent clock — no chat, character, or Narrator turn required.</p>
            </div>
            <div class="rt-sim-mode-toggle" role="group" aria-label="Simulation view mode">
                <button type="button" data-action="mode-simple" aria-pressed="${uiMode === 'simple'}">Simple</button>
                <button type="button" data-action="mode-advanced" aria-pressed="${uiMode === 'advanced'}">Advanced</button>
            </div>
        </header>
        <div class="rt-sim-advanced-only rt-world-library-meta" data-library></div>
        <section data-replay class="rt-sim-replay" hidden></section>
        <div class="mh-world rt-sim-preview-chart" data-chart hidden></div>
        <div data-runtime></div>
        <section class="rt-sim-start-card" data-start-card hidden>
            <p class="rt-world-library-help">Start an independent simulation copy of this world. Your saved library entry remains untouched until you save evolved state back.</p>
            <button type="button" class="rt-world-library-button is-primary" data-action="start"><i class="fa-solid fa-play" aria-hidden="true"></i>Start Simulation</button>
        </section>
        <div class="rt-sim-stack" data-runtime-controls>
            <div class="rt-sim-presets" role="group" aria-label="Quick duration presets">${presetMarkup}</div>
            <label>Introduce an event (optional)<textarea data-event rows="2" maxlength="8000" placeholder="e.g., Early snow closes the mountain pass"></textarea></label>
            <div class="rt-sim-advanced-only rt-world-library-toolbar rt-sim-advanced-settings">
                <label>Hours per tick <input type="number" data-hours min="1" max="876000" value="8"></label>
                <label>Real seconds between ticks <input type="number" data-interval min="1" max="86400" value="5"></label>
                <label>Generation profile <select data-profile></select></label>
            </div>
            <div class="rt-world-library-toolbar">
                <button type="button" class="rt-world-library-button is-primary" data-action="advance"><i class="fa-solid fa-forward-step" aria-hidden="true"></i>Advance World</button>
                <button type="button" class="rt-world-library-button is-danger" data-action="cancel-tick" hidden><i class="fa-solid fa-ban" aria-hidden="true"></i>Cancel Tick</button>
                <div class="rt-sim-continuous-slot">
                    <button type="button" class="rt-world-library-button" data-action="continuous"><i class="fa-solid fa-rotate" aria-hidden="true"></i>Run Continuously</button>
                    <button type="button" class="rt-world-library-button is-danger" data-action="stop-continuous"><i class="fa-solid fa-stop" aria-hidden="true"></i>Stop Continuous</button>
                </div>
                <button type="button" class="rt-world-library-button rt-sim-advanced-only" data-action="refresh"><i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>Refresh</button>
                <button type="button" class="rt-world-library-button" data-action="export"><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i>Save to Library</button>
                <button type="button" class="rt-world-library-button" data-action="launch"><i class="fa-solid fa-person-walking" aria-hidden="true"></i>Play This World</button>
                <button type="button" class="rt-world-library-button" data-action="forum-disclosure" aria-expanded="false" aria-controls="rt-independent-forum"><i class="fa-solid fa-comments" aria-hidden="true"></i>Writers’ Room</button>
            </div>
            <section id="rt-independent-forum" class="rt-sim-stack rt-world-forum" data-forum hidden aria-label="Writers’ Room">
                <p class="rt-world-library-help">Private GM discussion. May contain spoilers. Ideas may never become world events.</p>
                <div class="rt-world-library-toolbar">
                    <button type="button" class="rt-world-library-button" data-action="forum-toggle" disabled>Enable Writers’ Room</button>
                    <label>Thread <select data-forum-thread disabled></select></label>
                </div>
                <div class="rt-world-library-toolbar" data-forum-settings hidden>
                    <label title="Dedicated inference gives each GM their own forum-only call before map evolution. Off uses the integrated path where forum posts ride inside map responses.">
                        <input type="checkbox" data-forum-dedicated> Dedicated inference
                    </label>
                    <label title="When on, GMs are warned not to leak discussion contents into character knowledge. When off (Open), no such warning is given.">
                        <input type="checkbox" data-forum-open-policy> Open knowledge policy
                    </label>
                </div>
                <p class="rt-world-library-help" role="status" data-forum-status></p>
                <ol class="rt-world-forum-feed" data-forum-feed></ol>
            </section>
            <details class="rt-sim-live-cot" data-live-cot open hidden>
                <summary data-live-cot-summary>Live chain of thought</summary>
                <div class="rt-sim-live-cot-tools" data-live-cot-tools hidden></div>
                <pre class="rt-sim-live-cot-text" data-live-cot-text></pre>
            </details>
            <p class="rt-world-library-help">Continuous ticks run on the server and keep running after this panel closes.</p>
            <div class="rt-sim-stack" data-timeline></div>
        </div>
        <p data-status role="status" aria-live="polite"></p>`;
    const status = host.querySelector('[data-status]');
    const titleEl = host.querySelector('[data-title]');
    const chartEl = host.querySelector('[data-chart]');
    const startCard = host.querySelector('[data-start-card]');
    const runtimeControls = host.querySelector('[data-runtime-controls]');
    const eventInput = host.querySelector('[data-event]');
    const profile = host.querySelector('[data-profile]');
    const hours = host.querySelector('[data-hours]');
    const interval = host.querySelector('[data-interval]');
    const forumDisclosure = host.querySelector('[data-action="forum-disclosure"]');
    const forum = mountWorldForum(host.querySelector('[data-forum]'), expanded =>
        forumDisclosure.setAttribute('aria-expanded', String(expanded)), {
        onSettingsChange: async ({ worldId: fid, dedicated, knowledgeBoundary }) => {
            if (!current || fid !== simulation?.worldId) return;
            const key = `forum-settings:${fid}:${current.revision}:${dedicated}:${knowledgeBoundary}`;
            const args = simulationMutations.get(key, () => ({
                worldId: fid, expectedRevision: current.revision,
                enabled: true, dedicated, knowledgeBoundary,
            }));
            try {
                await setWorldSimulationForum({ ...args, signal: lifetime.signal });
                simulationMutations.acknowledge(key);
            } catch (error) {
                simulationMutations.fail(key, error);
                report(error.message || String(error));
            }
            operationFences.clear();
            await refresh();
        },
    });
    if (!hours.value) hours.value = '8';
    if (!interval.value) interval.value = '5';
    let library = { worldId, revision }, simulation = null, current = null, pendingAction = '', refreshing = false;
    let exported = null, adventureLauncher = null;
    // One unresolved export/launch operation per action; see operationFence below.
    const operationFences = new Map();
    let lastTimelineSig = '';
    let lastRuntimeJourneys;
    const reader = createChronicleReader();
    let replay, liveChart, lastChartSig, chartLabels = new Map(), selectedSite = '', latestTimeline = [];
    let closed = false, refreshSerial = 0, profileSerial = 0;
    let cotStream = null, cotStreamWorldId = '', cotRafId = 0, liveStreamProgress = null;
    const lifetime = new AbortController();
    function stopCotStream() {
        if (cotRafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(cotRafId);
        cotRafId = 0;
        cotStream?.close?.();
        cotStream = null;
        cotStreamWorldId = '';
        liveStreamProgress = null;
    }
    const runtime = host.querySelector('[data-runtime]');
    const runtimeHeadline = node('p', 'rt-simulation-identity');
    const runtimeJourneys = node('ul', 'rt-sim-journey-strip');
    const runtimeTechnical = node('p', 'rt-sim-advanced-only rt-world-library-meta');
    const runtimeSchedule = node('p', 'rt-world-library-help');
    runtime.append(runtimeHeadline, runtimeJourneys, runtimeTechnical, runtimeSchedule);

    function setText(element, text) {
        if (element && element.textContent !== text) element.textContent = text;
    }
    function setHidden(element, hidden) {
        if (element && element.hidden !== hidden) element.hidden = hidden;
    }
    function paintLiveCot() {
        const liveCot = host.querySelector('[data-live-cot]');
        if (!liveCot) return;
        const tickRunning = pendingAction === 'advance' || Boolean(current?.activeRun);
        const progress = liveStreamProgress || current?.liveProgress;
        const showCot = Boolean(simulation) && tickRunning;
        setHidden(liveCot, !showCot);
        if (!showCot) return;
        const summary = host.querySelector('[data-live-cot-summary]');
        const tools = host.querySelector('[data-live-cot-tools]');
        const text = host.querySelector('[data-live-cot-text]');
        const phaseLabel = progress?.phase || 'Waiting for model…';
        setText(summary, `${progress?.phaseOnly ? 'Live tick' : 'Live chain of thought'} · ${phaseLabel}`);
        if (tools) {
            const toolList = Array.isArray(progress?.toolCalls) ? progress.toolCalls : [];
            setHidden(tools, !toolList.length);
            setText(tools, toolList.length ? `Tools: ${toolList.join(' → ')}` : '');
        }
        setHidden(text, Boolean(progress?.phaseOnly));
        if (text) {
            const body = progress?.reasoning
                || (progress?.output ? `(Response preview)\n${progress.output}` : 'Waiting for reasoning or response tokens…');
            if (text.textContent === body) return;
            const nearBottom = text.scrollHeight - text.clientHeight - text.scrollTop < 48;
            const tail = text.lastChild;
            if (tail?.nodeType === 3 && tail.data === text.textContent && body.startsWith(tail.data)) {
                tail.appendData(body.slice(tail.length));
            } else {
                text.textContent = body;
            }
            if (nearBottom) text.scrollTop = text.scrollHeight;
        }
    }
    function scheduleCotPaint() {
        if (closed) return;
        if (typeof requestAnimationFrame !== 'function') {
            paintLiveCot();
            return;
        }
        if (cotRafId) return;
        cotRafId = requestAnimationFrame(() => {
            cotRafId = 0;
            if (!closed) paintLiveCot();
        });
    }
    function ensureCotStream() {
        const nextWorldId = simulation?.worldId || '';
        if (closed || !nextWorldId || typeof EventSource !== 'function') return;
        if (cotStream && cotStreamWorldId === nextWorldId) return;
        stopCotStream();
        cotStreamWorldId = nextWorldId;
        cotStream = new EventSource(`/api/multihog/worlds/simulation/stream?worldId=${encodeURIComponent(nextWorldId)}`);
        cotStream.onmessage = event => {
            if (closed) return;
            try {
                liveStreamProgress = JSON.parse(event.data);
            } catch { return; }
            scheduleCotPaint();
        };
    }
    function invalidatePanel() {
        closed = true;
        refreshSerial++;
        profileSerial++;
        stopCotStream();
        forum.close();
        lifetime.abort();
        replay?.clear();
        liveChart?.dispose();
    }
    const dialog = new Popup(host, POPUP_TYPE.TEXT, '', { leftAlign: true, wide: true, large: true,
        allowVerticalScrolling: true, okButton: 'Close', onClosing: () => {
            if (pendingAction) return false;
            invalidatePanel();
            return true;
        } });
    applySettingsThemeToPopup(dialog);
    const report = message => { if (!closed) status.textContent = String(message || ''); };

    function applyUiMode(nextMode) {
        uiMode = writeSimulationUiMode(nextMode);
        if (host.dataset) host.dataset.simMode = uiMode;
        host.classList?.toggle?.('is-advanced', uiMode === 'advanced');
        const simpleBtn = host.querySelector('[data-action="mode-simple"]');
        const advBtn = host.querySelector('[data-action="mode-advanced"]');
        simpleBtn?.setAttribute?.('aria-pressed', String(uiMode === 'simple'));
        advBtn?.setAttribute?.('aria-pressed', String(uiMode === 'advanced'));
        simpleBtn?.classList?.toggle?.('is-active', uiMode === 'simple');
        advBtn?.classList?.toggle?.('is-active', uiMode === 'advanced');
    }

    function syncPresetHighlights() {
        const currentHours = Number(hours.value);
        for (const presetBtn of host.querySelectorAll?.('[data-action="preset"]') || []) {
            const matches = Number(presetBtn.dataset?.presetHours) === currentHours;
            presetBtn.setAttribute?.('aria-pressed', String(matches));
            presetBtn.classList?.toggle?.('is-active', matches);
        }
    }

    function render() {
        if (closed) return;
        if (forum.worldId && forum.worldId !== simulation?.worldId) forum.close();
        forum.updateBusy(Boolean(pendingAction || current?.activeRun));
        setText(host.querySelector('[data-library]'), `Source ID: ${library.worldId} · saved revision ${library.revision}`);
        if (simulation?.title) setText(titleEl, simulation.title);
        setHidden(startCard, Boolean(simulation));
        setHidden(runtimeControls, !simulation);
        const tickRunning = pendingAction === 'advance' || Boolean(current?.activeRun);
        const scheduleEnabled = Boolean(current?.schedule?.enabled);
        const startingSchedule = pendingAction === 'continuous' && !scheduleEnabled;
        const working = String(Boolean(simulation) && (tickRunning || scheduleEnabled || startingSchedule));
        if (runtime.dataset.working !== working) runtime.dataset.working = working;
        setHidden(runtimeTechnical, !simulation);
        setHidden(runtimeSchedule, !scheduleEnabled);
        if (!simulation) {
            setText(runtimeHeadline, 'No independent runtime started yet for this world.');
            setHidden(runtimeJourneys, true);
        } else {
            const headlineParts = [
                current?.clock?.label ? `Clock: ${current.clock.label}` : 'Clock: unavailable',
            ];
            const journeys = (current?.journeys || []).filter(journey => journey.status === 'in_transit');
            const journeyCount = journeys.length;
            if (journeyCount > 0) headlineParts.push(`${journeyCount} active journey${journeyCount === 1 ? '' : 's'}`);
            if (tickRunning) {
                const elapsedSec = current?.activeRun?.createdAt
                    ? Math.max(0, Math.floor((Date.now() - Number(current.activeRun.createdAt)) / 1000))
                    : 0;
                const elapsedLabel = elapsedSec >= 60
                    ? `${Math.floor(elapsedSec / 60)}m ${elapsedSec % 60}s`
                    : `${elapsedSec}s`;
                headlineParts.push(elapsedSec > 0 ? `Tick in progress (${elapsedLabel})…` : 'Tick in progress…');
            } else if (scheduleEnabled) headlineParts.push('Running continuously');
            else if (startingSchedule) headlineParts.push('Starting continuous simulation…');
            else headlineParts.push('Idle');
            setText(runtimeHeadline, headlineParts.join(' · '));
            const labels = journeys.map(journey => activeJourneyLabel(journey, chartLabels, current?.clock?.minutes));
            if (lastRuntimeJourneys?.length !== labels.length || labels.some((label, index) => label !== lastRuntimeJourneys[index])) {
                runtimeJourneys.replaceChildren(...labels.map(label => node('li', 'rt-sim-journey-item', label)));
                lastRuntimeJourneys = labels;
            }
            setHidden(runtimeJourneys, !journeyCount);
            setText(runtimeTechnical,
                `${simulation.title} · runtime ${simulation.worldId} · revision ${current?.revision ?? simulation.revision} · ${current?.status || simulation.status} · chat: none`);
        }
        const blocked = Boolean(pendingAction) || !simulation;
        const tickUnavailable = !profile.value || !current || Boolean(current.activeRun);
        const running = !current || Boolean(current.activeRun);
        const disabled = {
            start: Boolean(pendingAction || simulation),
            advance: blocked || tickUnavailable,
            continuous: blocked || tickUnavailable || scheduleEnabled,
            'stop-continuous': blocked || !scheduleEnabled,
            refresh: blocked,
            export: blocked || running,
            launch: blocked || running,
        };
        for (const [action, value] of Object.entries(disabled)) {
            const button = host.querySelector(`[data-action="${action}"]`);
            if (button.disabled !== value) button.disabled = value;
        }
        setHidden(host.querySelector('[data-action="stop-continuous"]'), !scheduleEnabled);
        setHidden(host.querySelector('[data-action="continuous"]'), scheduleEnabled);
        const cancelBtn = host.querySelector('[data-action="cancel-tick"]');
        if (cancelBtn) {
            const canCancel = Boolean(simulation) && tickRunning;
            setHidden(cancelBtn, !canCancel);
            const cancelDisabled = !canCancel || pendingAction === 'cancel-tick';
            if (cancelBtn.disabled !== cancelDisabled) cancelBtn.disabled = cancelDisabled;
        }
        if (scheduleEnabled) {
            setText(runtimeSchedule,
                `Automatic ticks: +${current.schedule.advanceMinutes / 60} h every ${current.schedule.intervalMs / 1000} real second${current.schedule.intervalMs === 1000 ? '' : 's'}.`);
        }
        ensureCotStream();
        paintLiveCot();
        syncPresetHighlights();
    }
    async function refreshTimeline(serial) {
        if (!simulation || closed) {
            lastTimelineSig = '';
            host.querySelector('[data-timeline]').replaceChildren();
            return;
        }
        const steps = await getWorldSimulationTimeline(simulation.worldId, { signal: lifetime.signal });
        if (closed || serial !== refreshSerial) return;
        const timeline = steps.map((tick, index) => ({ ...tick, id: tickIdentity(tick, index) }));
        const sig = timelineSignature(timeline);
        if (sig === lastTimelineSig) return;
        lastTimelineSig = sig;
        latestTimeline = timeline;
        paintTimeline(timeline);
        replay?.update(timeline);
    }

    function playback() {
        return replay ??= createSimulationReplay(host.querySelector('[data-replay]'), () => liveChart,
            () => paintChart(current?.chart), reader.interpretation);
    }

    function paintTimeline(timeline) {
        const hostTimeline = host.querySelector('[data-timeline]');
        const expanded = openChronicleDetails(hostTimeline);
        hostTimeline.replaceChildren(node('h4', '', 'Chronicle'));
        if (reader.history(hostTimeline, timeline, () => paintTimeline(latestTimeline), simulationEventText)) return;
        if (selectedSite) {
            const clear = node('button', 'rt-sim-preset-btn', 'Show all sites');
            clear.type = 'button';
            clear.onclick = () => { selectedSite = ''; paintTimeline(latestTimeline); };
            hostTimeline.append(node('p', '', chartLabels.get(selectedSite)), clear);
        }
        if (!timeline.length) {
            hostTimeline.append(node('p', 'rt-world-library-help', 'No ticks recorded yet. Advance the world to start its chronicle.'));
            return;
        }
        const isTickReplayable = tick => replayable(tick.activity, reader.interpretation(tick.id, tick.activity));
        const follow = node('button', 'rt-sim-preset-btn', 'Follow new ticks');
        follow.type = 'button';
        follow.onclick = () => playback().follow(latestTimeline);
        follow.hidden = !timeline.some(isTickReplayable);
        hostTimeline.append(follow);
        const syncFollow = () => {
            follow.hidden = !latestTimeline.some(isTickReplayable);
            replay?.recheckQueue?.();
        };
        timeline.forEach((tick, index) => {
            const id = tickIdentity(tick, index);
            const card = node('article', 'rt-sim-chronicle-item');
            card.append(node('h5', '', formatIndependentTickSummary(tick)));
            if (tick.activity) {
                appendSimulationActivity(card, tick.activity, () => playback().play(tick), {
                    siteId: selectedSite,
                    tickId: id,
                    expanded,
                    reader,
                    previous: timeline[index + 1]?.activity,
                    onAccountChange: syncFollow,
                    chronicleTarget: {
                        ownerKind: 'world',
                        ownerId: simulation.worldId,
                        scopeId: tick.scopeId || simulation.worldId,
                        tickId: tick.id,
                        jobId: tick.jobId || tick.activity?.jobId || '',
                    },
                });
            }
            const rawDetails = node('details', 'rt-sim-advanced-only rt-sim-raw-diffs');
            rawDetails.dataset.chronicleKey = `${id}/raw`;
            rawDetails.open = expanded.has(rawDetails.dataset.chronicleKey);
            rawDetails.append(node('summary', '', 'Raw tick data (JSON)'));
            rawDetails.append(node('pre', '', JSON.stringify({ output: tick.output, history: tick.history }, null, 2)));
            card.append(rawDetails);
            hostTimeline.append(card);
        });
    }
    async function refresh() {
        if (!simulation || closed) return;
        const serial = ++refreshSerial;
        refreshing = true;
        try {
            const next = await getWorldSimulationStatus(simulation.worldId, undefined, { signal: lifetime.signal, includeChart: true });
            if (closed || serial !== refreshSerial) return;
            current = next;
            simulation = { ...simulation, ...current };
            chartLabels = new Map(current.siteLabels || []);
            if (selectedSite && !chartLabels.has(selectedSite)) selectedSite = '';
            paintChart(current.chart);
            render();
            await refreshTimeline(serial);
        } catch (error) {
            if (!closed && serial === refreshSerial) throw error;
        } finally {
            if (serial === refreshSerial) refreshing = false;
        }
    }
    function invalidateRefresh() {
        refreshSerial++;
        refreshing = false;
    }
    function exportCandidate(name) {
        return { worldId: simulation.worldId, expectedWorldRevision: current.revision,
            expectedScopeRevision: current.scopeRevision, expectedGlobalRevision: current.globalRevision,
            componentRevisions: current.componentRevisions, bookRevisions: current.bookRevisions, name };
    }
    function exportKey(candidate) {
        return `export:${simulation.worldId}:${JSON.stringify(candidate)}`;
    }
    /** One unresolved export/launch operation per action. While it is unresolved, a retry with the
     *  same name reuses the pinned candidate and key so the retained mutation envelope — and therefore
     *  its mutation ID — is replayed exactly, and a completed export receipt is reused instead of
     *  re-exporting a new world. The fence is released by a successful operation, a definitive export
     *  rejection, a different name, or a successful state-changing action, so a genuinely new user
     *  action can start a new operation. */
    function operationFence(action, name) {
        let fence = operationFences.get(action);
        if (!fence || fence.name !== name) {
            const candidate = exportCandidate(name);
            fence = { name, candidate, key: exportKey(candidate), receipt: null };
            operationFences.set(action, fence);
        }
        return fence;
    }
    async function exportCurrent(name, fence = null) {
        const candidate = fence ? fence.candidate : exportCandidate(name);
        const key = fence ? fence.key : exportKey(candidate);
        const args = simulationMutations.get(key, () => candidate);
        try {
            const result = requireWorldExportReceipt(await exportWorldSimulation({ ...args, signal: lifetime.signal }));
            simulationMutations.acknowledge(key);
            return result;
        } catch (error) {
            simulationMutations.fail(key, error);
            throw error;
        }
    }
    function paintChart(data) {
        if (typeof document.createElementNS !== 'function' || (replay && !host.querySelector('[data-replay]').hidden)) return;
        const chartSig = JSON.stringify(data || null);
        if (chartSig === lastChartSig) return;
        lastChartSig = chartSig;
        liveChart?.dispose();
        liveChart = null;
        chartEl.hidden = !(data?.sites?.length || data?.territories?.length);
        if (!chartEl.hidden) {
            liveChart = mountWorldChart(chartEl, data, site => {
                if (!simulation) return report(site.label);
                selectedSite = site.id;
                paintTimeline(latestTimeline);
            });
        }
    }

    async function loadPreviewChart() {
        if (simulation) return;
        if (typeof previewSavedWorld !== 'function' || typeof document.createElementNS !== 'function') return;
        try {
            const result = await previewSavedWorld(library.worldId, library.revision, { signal: lifetime.signal });
            if (closed || simulation || !result?.package) return;
            if (result.package.title && titleEl && !simulation?.title) titleEl.textContent = result.package.title;
            paintChart(worldLibraryChart(result.package));
        } catch {
            /* Preview chart is optional; simulation controls work without it. */
        }
    }
    async function loadProfiles() {
        const serial = ++profileSerial;
        try {
            const profiles = await listWorldSimulationProfiles({ signal: lifetime.signal });
            if (closed || serial !== profileSerial) return;
            profile.replaceChildren(...profiles.map(item => new Option(item.name, item.id)));
            if (!profiles.length) {
                profile.replaceChildren(new Option('No generation connection available', ''));
                report('Configure a generation connection before running a modeled world tick.');
            }
            profile.dataset.revision = profiles.find(item => item.id === profile.value)?.revision || '';
        } catch (error) { if (!closed && serial === profileSerial) report(error.message); }
    }
    profile.addEventListener('change', () => {
        const serial = ++profileSerial;
        profile.dataset.revision = '';
        void listWorldSimulationProfiles({ signal: lifetime.signal }).then(profiles => {
            if (closed || serial !== profileSerial) return;
            profile.dataset.revision = profiles.find(item => item.id === profile.value)?.revision || '';
        }).catch(error => { if (!closed && serial === profileSerial) report(error.message); });
    });
    host.addEventListener('click', async event => {
        const btn = event.target.closest('button[data-action]');
        const action = btn?.dataset.action;
        if (action === 'mode-simple' || action === 'mode-advanced') {
            applyUiMode(action === 'mode-advanced' ? 'advanced' : 'simple');
            return;
        }
        if (action === 'preset') {
            if (pendingAction || closed) return;
            const presetHours = Number(btn.dataset?.presetHours);
            if (Number.isFinite(presetHours) && presetHours > 0) {
                hours.value = String(presetHours);
                syncPresetHighlights();
            }
            return;
        }
        if (action === 'forum-disclosure') {
            if (!simulation || closed) return;
            if (forum.worldId) forum.close();
            else forum.open(simulation.worldId);
            return;
        }
        if (action === 'cancel-tick') {
            if (!simulation || !current || closed || pendingAction === 'cancel-tick') return;
            const prevPending = pendingAction;
            pendingAction = 'cancel-tick';
            render();
            try {
                const key = `cancel:${simulation.worldId}:${current.activeRun?.id || current.revision}`;
                const args = simulationMutations.get(key, () => ({ worldId: simulation.worldId, expectedRevision: current.revision }));
                try {
                    await cancelWorldSimulationTick(args.worldId, args.expectedRevision, { mutationId: args.mutationId, signal: lifetime.signal });
                    simulationMutations.acknowledge(key);
                } catch (error) {
                    simulationMutations.fail(key, error);
                    throw error;
                }
                report('Tick cancelled.');
                await refresh();
                if (!closed) onChanged();
            } catch (error) {
                report(error.message);
            } finally {
                pendingAction = prevPending === 'advance' ? '' : prevPending;
                render();
            }
            return;
        }
        if (!action || pendingAction || closed) return;
        invalidateRefresh();
        pendingAction = action;
        render();
        try {
            if (action === 'start') {
                const key = `start:${library.worldId}:${library.revision}`;
                const args = simulationMutations.get(key, () => ({ libraryWorldId: library.worldId, expectedLibraryRevision: library.revision }));
                try {
                    simulation = await startWorldSimulation({ ...args, signal: lifetime.signal });
                    simulationMutations.acknowledge(key);
                } catch (error) {
                    simulationMutations.fail(key, error);
                    throw error;
                }
                operationFences.clear();
                report('Independent simulation ready.');
                await refresh();
                if (!closed) onChanged();
            } else if (action === 'forum-toggle') {
                if (!current || forum.worldId !== simulation?.worldId) return;
                const enabled = !forum.enabled;
                const key = `forum:${forum.worldId}:${current.revision}:${enabled}`;
                const args = simulationMutations.get(key, () => ({
                    worldId: forum.worldId, expectedRevision: current.revision, enabled,
                    // Preserve current settings when toggling; defaults apply on first enable.
                    ...(!enabled ? {} : {
                        dedicated: forum.dedicated,
                        knowledgeBoundary: forum.knowledgeBoundary,
                    }),
                }));
                try {
                    await setWorldSimulationForum({ ...args, signal: lifetime.signal });
                    simulationMutations.acknowledge(key);
                } catch (error) {
                    simulationMutations.fail(key, error);
                    throw error;
                }
                operationFences.clear();
                await refresh();
                if (!closed) onChanged();
            } else if (action === 'advance') {
                const selectedProfile = (await listWorldSimulationProfiles({ signal: lifetime.signal })).find(item => item.id === profile.value);
                if (!selectedProfile) throw new Error('Choose an available generation profile.');
                const minutes = Number(hours.value) * 60;
                if (!Number.isSafeInteger(minutes) || minutes < 60) throw new Error('Choose a whole number of hours.');
                const instruction = String(eventInput?.value || '').trim();
                const tickOptions = { advanceMinutes: minutes, ...(instruction ? { instruction } : {}) };
                const key = `tick:${simulation.worldId}:${selectedProfile.id}:${selectedProfile.revision}:${minutes}:${instruction}`;
                const args = simulationMutations.get(key, () => ({ worldId: simulation.worldId, expectedRevision: current.revision,
                    profileId: selectedProfile.id, expectedProfileRevision: selectedProfile.revision,
                    options: tickOptions }));
                let result;
                try {
                    result = await advanceWorldSimulation({ ...args, signal: lifetime.signal });
                    simulationMutations.acknowledge(key);
                } catch (error) {
                    simulationMutations.fail(key, error);
                    throw error;
                }
                if (instruction && eventInput) eventInput.value = '';
                operationFences.clear();
                report(`Tick committed: ${result.result?.run?.jobs?.[0]?.output?.timeLabel || 'world advanced'}.`);
                await refresh();
            } else if (action === 'continuous') {
                const selectedProfile = (await listWorldSimulationProfiles({ signal: lifetime.signal })).find(item => item.id === profile.value);
                if (!selectedProfile || !current) throw new Error('Choose an available generation profile.');
                const minutes = Number(hours.value) * 60;
                const seconds = Number(interval.value);
                if (!Number.isSafeInteger(minutes) || minutes < 60 || !Number.isSafeInteger(seconds) || seconds < 1) {
                    throw new Error('Choose whole hours and at least one real second between ticks.');
                }
                const key = `schedule:start:${simulation.worldId}:${selectedProfile.id}:${selectedProfile.revision}:${minutes}:${seconds}`;
                const args = simulationMutations.get(key, () => ({ worldId: simulation.worldId, expectedWorldRevision: current.revision,
                    expectedScheduleRevision: current.schedule?.revision || 0, enabled: true, advanceMinutes: minutes,
                    intervalMs: seconds * 1000, profileId: selectedProfile.id, expectedProfileRevision: selectedProfile.revision, options: {} }));
                let result;
                try {
                    result = await setWorldSimulationSchedule({ ...args, signal: lifetime.signal });
                    simulationMutations.acknowledge(key);
                } catch (error) {
                    simulationMutations.fail(key, error);
                    throw error;
                }
                operationFences.clear();
                if (!closed) {
                    current = { ...current, schedule: result.schedule };
                    simulation = { ...simulation, schedule: result.schedule };
                }
                report('Continuous simulation started on the server.');
                render();
                if (!closed) onChanged();
            } else if (action === 'stop-continuous') {
                const schedule = current?.schedule;
                if (!schedule?.enabled) return;
                const key = `schedule:stop:${simulation.worldId}:${schedule.revision}`;
                const args = simulationMutations.get(key, () => ({ worldId: simulation.worldId, expectedWorldRevision: current.revision,
                    expectedScheduleRevision: schedule.revision, enabled: false, advanceMinutes: schedule.advanceMinutes,
                    intervalMs: schedule.intervalMs, profileId: schedule.profileId, expectedProfileRevision: schedule.profileRevision,
                    options: schedule.options }));
                let result;
                try {
                    result = await setWorldSimulationSchedule({ ...args, signal: lifetime.signal });
                    simulationMutations.acknowledge(key);
                } catch (error) {
                    simulationMutations.fail(key, error);
                    throw error;
                }
                operationFences.clear();
                if (!closed) {
                    current = { ...current, schedule: result.schedule };
                    simulation = { ...simulation, schedule: result.schedule };
                }
                report('Continuous simulation stopped; the current world is preserved.');
                render();
                if (!closed) onChanged();
            } else if (action === 'refresh') {
                await refresh();
                report('World status refreshed.');
            } else if (action === 'launch') {
                const name = await openThemedTextPrompt({
                    title: 'Save & Launch Adventure',
                    description: 'Save a snapshot of this evolved world to the library and install an independent copy for play.',
                    label: 'World name',
                    value: `${simulation.title} · evolved`,
                    okButton: 'Save & Launch',
                    emptyError: 'Enter a world name.',
                });
                if (name === null) return;
                const fence = operationFence('launch', name);
                let launchedWorld = fence.receipt;
                if (!launchedWorld) {
                    try {
                        launchedWorld = await exportCurrent(name, fence);
                        fence.receipt = launchedWorld;
                    } catch (error) {
                        // A definitive export rejection did not commit; the next click may start fresh.
                        if (isDefinitiveMutationError(error)) operationFences.delete('launch');
                        throw error;
                    }
                }
                const { characters, this_chid } = await import('../../script.js');
                let avatar = characters[this_chid]?.avatar || '';
                if (!avatar) {
                    const { ensureDefaultNarratorCard } = await import('../extensions/multihog/src/ui/game-master-card.js');
                    avatar = await ensureDefaultNarratorCard(lifetime.signal);
                }
                if (!avatar) throw new Error('Choose a Narrator before launching the adventure.');
                const { createAdventureWorldLauncher } = await import('./adventure-world-launch.js');
                adventureLauncher ??= createAdventureWorldLauncher();
                await adventureLauncher.launch({ worldId: launchedWorld.world.id,
                    revision: launchedWorld.world.revision, name: `${launchedWorld.world.title} Adventure`,
                    ownerKey: avatar.replace(/\.png$/i, ''), avatar, signal: lifetime.signal });
                operationFences.delete('launch');
                exported = launchedWorld;
                setSelectedSavedWorld({
                    worldId: launchedWorld.world.id,
                    revision: Number(launchedWorld.world.revision),
                    title: launchedWorld.world.title,
                });
                report(`Launched an independent adventure from “${launchedWorld.world.title}”. Close this window to open it; opening narration remains a separate step.`);
                if (!closed) onChanged();
            } else if (action === 'export') {
                const name = await openThemedTextPrompt({
                    title: 'Save Evolved World',
                    description: 'Save an independent snapshot of this simulation to the World Library.',
                    label: 'World name',
                    value: `${simulation.title} · evolved`,
                    okButton: 'Save to Library',
                    emptyError: 'Enter a world name.',
                });
                if (name === null) return;
                const fence = operationFence('export', name);
                try {
                    exported = await exportCurrent(name, fence);
                    operationFences.delete('export');
                    report(`Saved “${exported.world.title}” to the World Library.`);
                    if (!closed) onChanged();
                } catch (error) {
                    // A definitive export rejection did not commit; the next click may start fresh.
                    if (isDefinitiveMutationError(error)) operationFences.delete('export');
                    throw error;
                }
            }
        } catch (error) { report(error.message); } finally { pendingAction = ''; render(); }
    });
    applyUiMode(uiMode);
    try {
        const simulations = await listWorldSimulations({ signal: lifetime.signal });
        if (closed) return exported;
        simulation = simulations.find(item => item.libraryWorldId === library.worldId) || null;
        if (simulation) await refresh();
    } catch (error) { if (!closed) report(error.message); }
    if (!closed) void loadPreviewChart();
    if (!closed) await loadProfiles();
    if (closed) return exported;
    render();
    const poller = setInterval(() => {
        if (!closed && simulation && (!pendingAction || pendingAction === 'advance') && !refreshing) {
            void refresh().catch(error => { if (!pendingAction) report(error.message); });
        }
    }, 2000);
    try { await dialog.show(); } finally { clearInterval(poller); invalidatePanel(); }
    return exported;
}
