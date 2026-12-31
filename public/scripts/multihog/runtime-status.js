import { readStateComponent } from '../extensions/multihog/src/state/sqlite-state-store.js';

// Presentation only. Durable job/session ownership remains on the server.
let trackerBusy = false;
export const isTrackerBusy = () => trackerBusy;

export function readRuntimeStatus(read = readStateComponent) {
    const view = read('global-config', { fields: ['enabled', 'paused', 'routerEnabled'] });
    if (view.scopeId !== 'current') throw new Error('Runtime policy authority is not loaded.');
    return view.value;
}

/** Paint committed policy without changing configuration, prompts or job state. */
export function renderRuntimeStatus(root = globalThis.document, { state = readRuntimeStatus() } = {}) {
    const node = id => root?.querySelector?.(`#${id}`);
    const enabled = Boolean(state.enabled), paused = Boolean(state.paused);
    const panel = node('rpg-tracker-panel');
    panel?.classList.toggle('is-disabled', !enabled);
    panel?.classList.toggle('is-paused', enabled && paused);
    const header = panel?.querySelector('.rpg-tracker-header');
    if (header && header.style.pointerEvents !== 'auto') header.style.pointerEvents = 'auto';
    const indicator = node('rpg-tracker-status');
    indicator?.classList.toggle('active', enabled);
    indicator?.classList.toggle('running', trackerBusy);
    const stop = node('rpg-tracker-stop-btn');
    if (stop && stop.disabled === trackerBusy) stop.disabled = !trackerBusy;
    const pause = node('rpg-tracker-pause-btn');
    if (pause) {
        const glyph = !enabled || paused ? '▶' : '⏸';
        const title = !enabled || paused ? 'Resume Tracker' : 'Pause Tracker';
        if (pause.textContent !== glyph) pause.textContent = glyph;
        if (pause.title !== title) pause.title = title;
    }
    const banner = node('rpg-tracker-pause-banner');
    const bannerText = enabled && paused ? 'TRACKER UPDATES PAUSED' : '';
    if (banner && banner.textContent !== bannerText) banner.textContent = bannerText;
    const power = node('rpg-tracker-enable-btn');
    if (power) { power.style.opacity = enabled ? '' : '0.35'; power.title = enabled ? 'Disable Multihog Framework' : 'Enable Multihog Framework'; }
    const checkbox = node('rpg_tracker_enabled');
    if (checkbox) checkbox.checked = enabled;
    node('rpg-tracker-agent')?.classList.toggle('is-agent-disabled', !enabled || !state.routerEnabled);
    const lore = node('rpg_tracker_router_enabled');
    if (lore) lore.checked = Boolean(state.routerEnabled);
}

export function setTrackerBusy(busy, root = globalThis.document) {
    if (trackerBusy === Boolean(busy)) return;
    trackerBusy = Boolean(busy);
    renderRuntimeStatus(root);
}
