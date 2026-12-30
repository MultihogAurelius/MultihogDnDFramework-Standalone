import { DEVELOPMENT_TYPES, DYNAMISM_PRESETS, MAGNITUDE_TYPES, readWorldDriftSettings, validWorldDriftSettings, WORLD_DRIFT_DEFAULTS } from './world-drift-config.js';
import { readWorldPanelState } from './world-panel-state.js';

function driftWeightControls(labels, field, title) {
    return `<fieldset style="min-width:0; display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%, 210px),1fr)); gap:8px 18px; padding:8px 10px;">
        <legend>${title}</legend>
        ${labels.map((label, index) => `<label style="min-width:0; display:flex; align-items:center; gap:8px; justify-content:space-between; margin:0;">
            <span style="min-width:0; line-height:1.25;">${label}</span>
            <span style="flex-shrink:0; display:inline-flex; align-items:center; gap:4px; white-space:nowrap;"><input type="number" class="text_pole" style="width:4.5em; margin:0;" min="0" max="100" step="0.01"
                required data-drift-weight="${field}" data-index="${index}"><span>%</span></span>
        </label>`).join('')}
    </fieldset>`;
}

export function renderExternalDriftMenu() {
    return `
        <details data-world-drift-menu style="margin-bottom:8px;">
            <summary>
                <span style="display:inline-flex; align-items:center; gap:4px; vertical-align:middle;">
                    <input type="checkbox" data-drift-field="enabled" aria-label="Enable External Drift" disabled style="margin:0;">
                    <span>External Drift (RNG curveballs to force variety)</span>
                </span>
            </summary>
            <fieldset data-drift-settings disabled style="min-width:0; display:grid; gap:6px; padding:6px;">
                <div style="font-size:0.78em; opacity:0.8;">
                    <a href="https://github.com/MultihogAurelius/MultihogSimulationSandbox/discussions/11" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-book-open" aria-hidden="true"></i> Curveball &amp; RNG Guide</a>
                </div>
                <label>Dynamism Preset
                    <select data-drift-field="preset">${[...Object.keys(DYNAMISM_PRESETS), 'Custom'].map(preset => `<option>${preset}</option>`).join('')}</select>
                </label>
                <label style="display:flex; align-items:center; gap:6px; margin:0;"><input type="checkbox" data-drift-field="domainRolls" style="margin:0;"> Enable Domain Rolls</label>
                <label style="display:flex; align-items:center; gap:6px; margin:0;"><input type="checkbox" data-drift-field="originRolls" style="margin:0;"> Enable Origin Rolls</label>
                <label style="display:flex; align-items:center; gap:6px; margin:0;"><input type="checkbox" data-drift-field="temporalScaling" style="margin:0;"> Enable Temporal Scaling</label>
                <label>Reference Interval
                    <input type="number" class="text_pole" style="width:6em;" min="0.01" step="any"
                        required data-drift-field="referenceHours"> in-world hours
                </label>
                <div data-drift-custom hidden>
                    <p>Each table must total 100%.</p>
                    ${driftWeightControls(DEVELOPMENT_TYPES, 'developmentWeights', 'Custom Development Probabilities')}
                    ${driftWeightControls(MAGNITUDE_TYPES, 'magnitudeWeights', 'Custom Magnitude Probabilities')}
                </div>
                <div style="display:flex; flex-wrap:wrap; gap:6px;">
                    <button type="button" class="menu_button" data-drift-save style="width:max-content; white-space:nowrap;">Save Drift Settings</button>
                    <button type="button" class="menu_button" data-drift-reset style="width:max-content; white-space:nowrap;">Reset to Defaults</button>
                </div>
                <label style="display:flex; align-items:center; gap:4px;">
                    <input type="checkbox" data-drift-force disabled>
                    Force development where no in-world time has elapsed
                </label>
            </fieldset>
        </details>
    `;
}

export function wireExternalDrift(root, { savePolicy, readState = readWorldPanelState,
    listen = (node, type, listener) => node.addEventListener(type, listener),
}) {
    const driftPanel = root.querySelector('[data-drift-settings]');
    const driftToggle = root.querySelector('[data-drift-field="enabled"]');
    const forceDrift = root.querySelector('[data-drift-force]');
    const customPanel = root.querySelector('[data-drift-custom]');
    const driftFields = [...(driftPanel?.querySelectorAll('[data-drift-field]') || [])];
    const bind = (node, type, listener) => { if (node) listen(node, type, listener); };
    bind(driftToggle, 'click', event => event.stopPropagation());
    const weightFields = [...(driftPanel?.querySelectorAll('[data-drift-weight]') || [])];
    let lastDriftView;
    let driftSaving = false;
    const showCustom = preset => { if (customPanel) customPanel.hidden = preset !== 'Custom'; };
    function paintDrift(state) {
        if (!driftPanel) return;
        const { enabled, ...policy } = readWorldDriftSettings(state.worldProgressionDrift);
        const view = JSON.stringify([state.chatId, policy]);
        driftPanel.disabled = !state.available || driftSaving;
        if (driftToggle) {
            driftToggle.disabled = driftPanel.disabled;
            driftToggle.checked = enabled;
        }
        forceDrift.disabled = !state.available || !enabled
            || (policy.preset === 'Custom' && policy.developmentWeights[0] === 100);
        if (forceDrift.disabled || lastDriftView?.chatId !== state.chatId) forceDrift.checked = false;
        if (view === lastDriftView?.view) return;
        lastDriftView = { view, chatId: state.chatId };
        for (const input of driftFields) {
            const value = policy[input.dataset.driftField];
            if (input.type === 'checkbox') input.checked = value;
            else input.value = String(value);
        }
        for (const input of weightFields) input.value = String(policy[input.dataset.driftWeight][input.dataset.index]);
        showCustom(policy.preset);
    }
    async function saveDrift(policy, { refreshFields = true } = {}) {
        if (!validWorldDriftSettings(policy)) {
            toastr.error('Set a reference interval of at least 0.01 hours and make each probability table total 100%. Use up to two decimals per weight.', 'World Progression');
            return;
        }
        if (driftSaving) return;
        driftSaving = true;
        driftPanel.disabled = true;
        if (driftToggle) driftToggle.disabled = true;
        try {
            await savePolicy(policy);
            if (refreshFields) lastDriftView = { chatId: lastDriftView?.chatId };
        } catch { /* The owning editor reports acknowledgement failures. */ } finally {
            driftSaving = false;
            paintDrift(readState());
        }
    }
    bind(driftToggle, 'change', () => {
        const state = readState();
        const current = readWorldDriftSettings(state.worldProgressionDrift);
        const enabled = driftToggle.checked;
        driftToggle.checked = current.enabled;
        if (!state.available || driftToggle.disabled || enabled === current.enabled) return;
        void saveDrift({ ...current, enabled }, { refreshFields: false });
    });
    bind(driftFields.find(input => input.dataset.driftField === 'preset'), 'change', event => showCustom(event.target.value));
    bind(driftPanel?.querySelector('[data-drift-save]'), 'click', () => {
        const current = readWorldDriftSettings(readState().worldProgressionDrift);
        const policy = {
            ...structuredClone(current),
            ...Object.fromEntries(driftFields.map(input => [input.dataset.driftField,
                input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.valueAsNumber : input.value])),
        };
        if (policy.preset === 'Custom') {
            for (const input of weightFields) policy[input.dataset.driftWeight][Number(input.dataset.index)] = input.valueAsNumber;
        }
        void saveDrift(policy);
    });
    bind(driftPanel?.querySelector('[data-drift-reset]'), 'click', () => { void saveDrift(WORLD_DRIFT_DEFAULTS); });
    return { paint: paintDrift, forceDevelopment: () => Boolean(forceDrift?.checked && !forceDrift.disabled) };
}
