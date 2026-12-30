import {
    EVOLUTION_CURVEBALL_CATEGORIES,
    MAP_EVOLUTION_CURVEBALL_DEFAULTS,
    readEvolutionCurveballSettings,
    validEvolutionCurveballSettings,
} from '../extensions/multihog/map-evolution-curveballs.js';
import { readEvolutionPanelState } from './evolution-panel-state.js';

function numericValue(input) {
    if (typeof input.valueAsNumber === 'number') return input.valueAsNumber;
    return String(input.value ?? '').trim() === '' ? NaN : Number(input.value);
}

function formatTotal(weights) {
    const cents = weights.reduce((sum, weight) => sum + (Number.isFinite(weight) ? Math.round(weight * 100) : 0), 0);
    const total = (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2);
    return { cents, text: `Total: ${total}%` };
}

export function renderEvolutionCurveballMenu() {
    return `
        <details data-evolution-curveball-menu style="margin-bottom:8px;">
            <summary>
                <span style="display:inline-flex; align-items:center; gap:4px; vertical-align:middle;">
                    <input type="checkbox" data-curveball-field="enabled" aria-label="Enable Curveball RNG" disabled style="margin:0;">
                    <span>Curveball RNG (weighted evolution directions)</span>
                </span>
            </summary>
            <fieldset data-curveball-settings disabled style="min-width:0; display:grid; gap:6px; padding:6px;">
                <div style="font-size:0.78em; opacity:0.8;">
                    <a href="https://github.com/MultihogAurelius/MultihogSimulationSandbox/discussions/11" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-book-open" aria-hidden="true"></i> Curveball &amp; RNG Guide</a>
                </div>
                <label style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">Mean interval
                    <span style="white-space:nowrap;">
                        <input type="number" class="text_pole" style="width:6em;" min="0.01" step="any"
                            required data-curveball-field="meanHours"> in-world hours
                    </span>
                </label>
                <div style="font-size:0.78em; opacity:0.65; line-height:1.35;">
                    Average in-world time between curveballs (default 96h). Independent of tick cadence.
                </div>
                <fieldset style="min-width:0; display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%, 240px),1fr)); gap:8px 18px; padding:8px 10px;">
                    <legend>Category Weights (must total 100%)</legend>
                    ${EVOLUTION_CURVEBALL_CATEGORIES.map((label, index) => `<label style="min-width:0; display:flex; align-items:center; gap:8px; justify-content:space-between; margin:0;">
                        <span style="min-width:0; line-height:1.25;">${label}</span>
                        <span style="flex-shrink:0; display:inline-flex; align-items:center; gap:4px; white-space:nowrap;"><input type="number" class="text_pole" style="width:4.5em; margin:0;" min="0" max="100" step="0.01"
                            required data-curveball-weight data-index="${index}"><span>%</span></span>
                    </label>`).join('')}
                </fieldset>
                <div data-curveball-total style="font-size:0.78em; opacity:0.75;">Total: 100%</div>
                <div style="display:flex; flex-wrap:wrap; gap:6px;">
                    <button type="button" class="menu_button" data-curveball-save style="width:max-content; white-space:nowrap;">Save Curveball Settings</button>
                    <button type="button" class="menu_button" data-curveball-reset style="width:max-content; white-space:nowrap;">Reset to Defaults</button>
                </div>
            </fieldset>
        </details>
    `;
}

export function wireEvolutionCurveballs(root, { savePolicy, readState = readEvolutionPanelState,
    listen = (node, type, listener) => node.addEventListener(type, listener),
}) {
    const panel = root.querySelector('[data-curveball-settings]');
    const toggle = root.querySelector('[data-curveball-field="enabled"]');
    const totalEl = panel?.querySelector('[data-curveball-total]');
    const meanInput = panel?.querySelector('[data-curveball-field="meanHours"]');
    const weightInputs = [...(panel?.querySelectorAll('[data-curveball-weight]') || [])];
    const bind = (node, type, listener) => { if (node) listen(node, type, listener); };
    bind(toggle, 'click', event => event.stopPropagation());
    let lastView;
    let saving = false;

    function updateTotal(weights) {
        if (!totalEl) return;
        const { cents, text } = formatTotal(weights);
        totalEl.textContent = cents === 10000 ? text : `${text} (must equal 100%)`;
        if (totalEl.style) totalEl.style.color = cents === 10000 ? '' : 'var(--warning, #e5a93c)';
    }

    function paint(state) {
        if (!panel) return;
        const { enabled, ...policy } = readEvolutionCurveballSettings(state.mapEvolutionCurveballs);
        const view = JSON.stringify([state.chatId, policy]);
        panel.disabled = !state.available || saving;
        if (toggle) {
            toggle.disabled = panel.disabled;
            toggle.checked = enabled;
        }
        if (view === lastView?.view) return;
        lastView = { view, chatId: state.chatId };
        if (meanInput) meanInput.value = String(policy.meanHours);
        for (const input of weightInputs) input.value = String(policy.weights[Number(input.dataset.index)]);
        updateTotal(policy.weights);
    }

    async function save(policy, { refreshFields = true } = {}) {
        if (!validEvolutionCurveballSettings(policy)) {
            toastr.error('Set a mean interval of at least 0.01 hours and make the category weights total 100%. Use up to two decimals per weight.', 'Map Evolution');
            return;
        }
        if (saving) return;
        saving = true;
        panel.disabled = true;
        if (toggle) toggle.disabled = true;
        try {
            await savePolicy(policy);
            if (refreshFields) lastView = { chatId: lastView?.chatId };
        } catch { /* The owning editor reports acknowledgement failures. */ } finally {
            saving = false;
            paint(readState());
        }
    }

    bind(toggle, 'change', () => {
        const state = readState();
        const current = readEvolutionCurveballSettings(state.mapEvolutionCurveballs);
        const enabled = toggle.checked;
        toggle.checked = current.enabled;
        if (!state.available || toggle.disabled || enabled === current.enabled) return;
        void save({ ...current, enabled }, { refreshFields: false });
    });

    for (const input of weightInputs) {
        bind(input, 'input', () => {
            updateTotal(weightInputs.map(numericValue));
        });
    }

    bind(panel?.querySelector('[data-curveball-save]'), 'click', () => {
        const current = readEvolutionCurveballSettings(readState().mapEvolutionCurveballs);
        const policy = {
            ...structuredClone(current),
            meanHours: meanInput ? numericValue(meanInput) : current.meanHours,
            weights: [...current.weights],
        };
        for (const input of weightInputs) policy.weights[Number(input.dataset.index)] = numericValue(input);
        void save(policy);
    });

    bind(panel?.querySelector('[data-curveball-reset]'), 'click', () => {
        void save(MAP_EVOLUTION_CURVEBALL_DEFAULTS);
    });

    return { paint };
}
