import { Popup, POPUP_TYPE } from '../popup.js';
import { applySettingsThemeToPopup } from '../extensions/multihog/src/ui/settings-popup.js';
import {
    advanceWorldSimulation, exportWorldSimulation, getWorldSimulationStatus, getWorldSimulationTimeline,
    listWorldSimulations, listWorldSimulationProfiles, setWorldSimulationSchedule, startWorldSimulation, requireWorldExportReceipt,
} from './world-library-client.js';
import { createMutationEnvelopeStore, isDefinitiveMutationError } from './mutation-envelope.js';

const simulationMutations = createMutationEnvelopeStore();

function node(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
}

/** Author-only simulation UI. It never reads or activates a loaded chat. */
export async function openIndependentWorldSimulation({ worldId, revision, onChanged = () => {} } = {}) {
    const host = node('div', 'rt-world-library-manager rt-independent-simulation');
    host.innerHTML = '<h3>Independent World Simulation</h3>'
        + '<p class="rt-world-library-help">This runtime has its own world UUID, clock and author timeline. No chat, player message, Narrator turn or active character is used.</p>'
        + '<div data-library></div><div data-runtime></div>'
        + '<div class="rt-world-library-toolbar">'
        + '<label>Hours per tick <input type="number" data-hours min="1" max="876000" value="8"></label>'
        + '<label>Real seconds between ticks <input type="number" data-interval min="1" max="86400" value="5"></label>'
        + '<label>Generation profile <select data-profile></select></label>'
        + '</div><div class="rt-world-library-toolbar">'
        + '<button type="button" class="rt-world-library-button" data-action="start">Start simulation</button>'
        + '<button type="button" class="rt-world-library-button" data-action="advance">Advance world</button>'
        + '<button type="button" class="rt-world-library-button" data-action="continuous">Run continuously</button>'
        + '<button type="button" class="rt-world-library-button" data-action="stop-continuous">Stop continuous</button>'
        + '<button type="button" class="rt-world-library-button" data-action="refresh">Refresh</button>'
        + '<button type="button" class="rt-world-library-button" data-action="export">Export evolved world</button>'
        + '<button type="button" class="rt-world-library-button" data-action="launch">Export & launch adventure</button>'
        + '</div><p class="rt-world-library-help">Continuous ticks run on the server and continue after this panel closes.</p>'
        + '<div data-timeline></div><p data-status role="status" aria-live="polite"></p>';
    const status = host.querySelector('[data-status]');
    const profile = host.querySelector('[data-profile]');
    const hours = host.querySelector('[data-hours]');
    const interval = host.querySelector('[data-interval]');
    let library = { worldId, revision }, simulation = null, current = null, busy = false, refreshing = false;
    let exported = null, adventureLauncher = null;
    // One unresolved export/launch operation per action; see operationFence below.
    const operationFences = new Map();
    let closed = false, refreshSerial = 0, profileSerial = 0;
    const lifetime = new AbortController();
    function invalidatePanel() {
        closed = true;
        refreshSerial++;
        profileSerial++;
        lifetime.abort();
    }
    const dialog = new Popup(host, POPUP_TYPE.TEXT, '', { leftAlign: true, wide: true, large: true,
        allowVerticalScrolling: true, okButton: 'Close', onClosing: () => {
            if (busy) return false;
            invalidatePanel();
            return true;
        } });
    applySettingsThemeToPopup(dialog);
    const report = message => { if (!closed) status.textContent = String(message || ''); };

    function render() {
        if (closed) return;
        host.querySelector('[data-library]').textContent = `${library.worldId} · saved revision ${library.revision}`;
        const runtime = host.querySelector('[data-runtime]');
        runtime.replaceChildren();
        if (!simulation) {
            runtime.append(node('p', '', 'No independent runtime yet. Start one to create a separate world scope.'));
        } else {
            runtime.append(node('p', 'rt-simulation-identity',
                `${simulation.title} · runtime ${simulation.worldId} · revision ${current?.revision ?? simulation.revision} · ${current?.status || simulation.status}`));
            if (current) {
                runtime.append(node('p', '', `Clock: ${current.clock?.label || 'unavailable'} · ${current.journeys?.length || 0} journeys · chat: none`));
            }
        }
        for (const action of ['start', 'advance', 'continuous', 'stop-continuous', 'refresh', 'export', 'launch']) {
            const button = host.querySelector(`[data-action="${action}"]`);
            button.disabled = busy || (action === 'start' && Boolean(simulation)) || (action !== 'start' && !simulation);
        }
        host.querySelector('[data-action="advance"]').disabled ||= !profile.value || !current || Boolean(current.activeRun);
        host.querySelector('[data-action="continuous"]').disabled ||= !profile.value || !current
            || Boolean(current.activeRun) || Boolean(current.schedule?.enabled);
        host.querySelector('[data-action="stop-continuous"]').disabled ||= !current?.schedule?.enabled;
        host.querySelector('[data-action="refresh"]').disabled ||= !simulation;
        host.querySelector('[data-action="export"]').disabled ||= !current || Boolean(current.activeRun);
        host.querySelector('[data-action="launch"]').disabled ||= !current || Boolean(current.activeRun);
        if (current?.schedule) {
            runtime.append(node('p', '', current.schedule.enabled
                ? `Continuous · ${current.schedule.advanceMinutes / 60} h per tick · one tick every ${current.schedule.intervalMs / 1000} real seconds`
                : 'Continuous simulation is stopped.'));
        }
    }
    async function refreshTimeline(serial) {
        if (!simulation || closed) { host.querySelector('[data-timeline]').replaceChildren(); return; }
        const timeline = await getWorldSimulationTimeline(simulation.worldId, { signal: lifetime.signal });
        if (closed || serial !== refreshSerial) return;
        const hostTimeline = host.querySelector('[data-timeline]');
        hostTimeline.replaceChildren(node('h4', '', 'Author timeline'));
        if (!timeline.length) hostTimeline.append(node('p', '', 'No ticks recorded yet.'));
        for (const tick of timeline) {
            const detail = node('details', 'rt-simulation-tick');
            detail.append(node('summary', '', `${tick.timeLabel || tick.createdAt} · ${tick.status}${tick.output?.skipped ? ` · ${tick.output.skipped}` : ''}`));
            const pre = node('pre', '', JSON.stringify({ output: tick.output, history: tick.history }, null, 2));
            detail.append(pre);
            hostTimeline.append(detail);
        }
    }
    async function refresh() {
        if (!simulation || closed) return;
        const serial = ++refreshSerial;
        refreshing = true;
        try {
            const next = await getWorldSimulationStatus(simulation.worldId, undefined, { signal: lifetime.signal });
            if (closed || serial !== refreshSerial) return;
            current = next;
            simulation = { ...simulation, ...current };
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
    async function loadProfiles() {
        const serial = ++profileSerial;
        try {
            const profiles = await listWorldSimulationProfiles({ signal: lifetime.signal });
            if (closed || serial !== profileSerial) return;
            profile.replaceChildren(...profiles.map(item => new Option(`${item.name} · rev ${item.revision}`, item.id)));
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
        const action = event.target.closest('button[data-action]')?.dataset.action;
        if (!action || busy || closed) return;
        invalidateRefresh();
        busy = true;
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
                report('Independent runtime started.');
                await refresh();
            } else if (action === 'advance') {
                const selectedProfile = (await listWorldSimulationProfiles({ signal: lifetime.signal })).find(item => item.id === profile.value);
                if (!selectedProfile) throw new Error('Choose an available generation profile.');
                const minutes = Number(hours.value) * 60;
                if (!Number.isSafeInteger(minutes) || minutes < 60) throw new Error('Choose a whole number of hours.');
                const key = `tick:${simulation.worldId}:${selectedProfile.id}:${selectedProfile.revision}:${minutes}`;
                const args = simulationMutations.get(key, () => ({ worldId: simulation.worldId, expectedRevision: current.revision,
                    profileId: selectedProfile.id, expectedProfileRevision: selectedProfile.revision,
                    options: { advanceMinutes: minutes } }));
                let result;
                try {
                    result = await advanceWorldSimulation({ ...args, signal: lifetime.signal });
                    simulationMutations.acknowledge(key);
                } catch (error) {
                    simulationMutations.fail(key, error);
                    throw error;
                }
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
            } else if (action === 'refresh') {
                await refresh();
                report('World status refreshed.');
            } else if (action === 'launch') {
                const name = globalThis.prompt('Name the evolved library world', `${simulation.title} · evolved`);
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
                report(`Launched an independent adventure from ${launchedWorld.world.title}. Opening narration remains a separate step.`);
                if (!closed) onChanged();
            } else if (action === 'export') {
                const name = globalThis.prompt('Name the evolved library world', `${simulation.title} · evolved`);
                if (name === null) return;
                const fence = operationFence('export', name);
                try {
                    exported = await exportCurrent(name, fence);
                    operationFences.delete('export');
                    report(`Saved evolved world ${exported.world.id} at revision ${exported.world.revision}.`);
                    if (!closed) onChanged();
                } catch (error) {
                    // A definitive export rejection did not commit; the next click may start fresh.
                    if (isDefinitiveMutationError(error)) operationFences.delete('export');
                    throw error;
                }
            }
        } catch (error) { report(error.message); } finally { busy = false; render(); }
    });
    try {
        const simulations = await listWorldSimulations({ signal: lifetime.signal });
        if (closed) return exported;
        simulation = simulations.find(item => item.libraryWorldId === library.worldId) || null;
        if (simulation) await refresh();
    } catch (error) { if (!closed) report(error.message); }
    if (!closed) await loadProfiles();
    if (closed) return exported;
    render();
    const poller = setInterval(() => {
        if (!closed && simulation && !busy && !refreshing) void refresh().catch(error => report(error.message));
    }, 2000);
    try { await dialog.show(); } finally { clearInterval(poller); invalidatePanel(); }
    return exported;
}
