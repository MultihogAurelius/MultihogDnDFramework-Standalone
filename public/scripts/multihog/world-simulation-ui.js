import { Popup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';
import { applySettingsThemeToPopup } from '../extensions/multihog/src/ui/settings-popup.js';
import { simulationEventText } from './simulation-replay.js';
export { formatFriendlyWorldLabel } from './selected-world-state.js';

export const SIMULATION_MODE_STORAGE_KEY = 'multihog.worldSimulationMode';

export const SIMULATION_DURATION_PRESETS = Object.freeze([
    Object.freeze({ id: '1h', label: '+1 Hour', hours: 1, stepHours: 1 }),
    Object.freeze({ id: '8h', label: '+8 Hours', hours: 8, stepHours: 8 }),
    Object.freeze({ id: '1d', label: '+1 Day', hours: 24, stepHours: 8 }),
    Object.freeze({ id: '1w', label: '+1 Week', hours: 168, stepHours: 24 }),
]);

/** UI-only preference for Simple vs. Advanced simulation view. */
export function readSimulationUiMode() {
    try {
        return globalThis.localStorage?.getItem(SIMULATION_MODE_STORAGE_KEY) === 'advanced' ? 'advanced' : 'simple';
    } catch {
        return 'simple';
    }
}

export function writeSimulationUiMode(mode) {
    const normalized = mode === 'advanced' ? 'advanced' : 'simple';
    try {
        globalThis.localStorage?.setItem(SIMULATION_MODE_STORAGE_KEY, normalized);
    } catch { /* ignore storage errors */ }
    return normalized;
}

function summarizeValue(value) {
    if (value == null || value === '') return '—';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) return value.length ? `${value.length} item${value.length === 1 ? '' : 's'}` : 'none';
    if (typeof value === 'object') {
        const keys = Object.keys(value);
        return keys.length ? keys.join(', ') : 'none';
    }
    return String(value);
}

/** Convert a structured timeline diff into a plain-language single-line summary. */
export function formatHumanChange(change) {
    const name = String(change?.name || change?.subject || 'Update').trim();
    const site = String(change?.site || '').trim();
    const kind = String(change?.kind || '').trim().toLowerCase();
    const fields = Array.isArray(change?.fields) ? change.fields : [];
    const where = site ? ` at ${site}` : '';
    const detail = fields
        .filter(field => change?.before?.[field] !== change?.after?.[field])
        .slice(0, 3)
        .map(field => {
            const before = summarizeValue(change?.before?.[field]);
            const after = summarizeValue(change?.after?.[field]);
            if (before === '—' && after !== '—') return `${field}: ${after}`;
            if (before !== '—' && after === '—') return `${field} cleared`;
            return `${field}: ${before} → ${after}`;
        })
        .join(' · ');
    if (kind === 'created' || kind === 'added' || kind === 'arrived') {
        return `${name} ${kind}${where}${detail ? ` (${detail})` : ''}`;
    }
    if (kind === 'removed' || kind === 'deleted' || kind === 'departed') {
        return `${name} ${kind}${where}`;
    }
    if (detail) return `${name}${where} — ${detail}`;
    return [name, kind, site].filter(Boolean).join(' · ');
}

/** Produce a concise human-readable headline for an independent simulation tick. */
export function formatIndependentTickSummary(tick) {
    const time = String(tick?.timeLabel || tick?.createdAt || 'Tick').trim();
    const status = String(tick?.status || 'recorded').trim();
    const output = tick?.output;
    if (output?.skipped) return `${time} · Skipped (${output.skipped})`;
    if (tick?.activity) {
        const { events, incomplete, legs } = tick.activity;
        if (events.length) {
            const headline = simulationEventText(events[0], { brief: true });
            return `${time} · ${headline}${events.length > 1 ? ` · +${events.length - 1} more` : ''}`;
        }
        if (legs.length) return `${time} · Travel in progress`;
        return `${time} · ${incomplete ? 'Partial history' : 'No material changes'}`;
    }
    if (typeof output?.summary === 'string' && output.summary.trim()) {
        return `${time} · ${output.summary.trim()}`;
    }
    if (status === 'finalized' || status === 'succeeded') {
        const affected = Array.isArray(output?.affectedIds) ? output.affectedIds.length : 0;
        if (output?.changed === false) return `${time} · Quiet tick (no changes)`;
        if (affected > 0) return `${time} · Updated ${affected} record${affected === 1 ? '' : 's'}`;
        if (output?.changed === true) return `${time} · Changes committed`;
        return `${time} · Completed`;
    }
    return `${time} · ${status}`;
}

function isAffirmative(result) {
    return result === 1 || result === POPUP_RESULT?.AFFIRMATIVE;
}

/** Themed text input modal that validates inline before closing (never loses input). */
export async function openThemedTextPrompt({
    title = 'Enter value',
    description = '',
    label = 'Name',
    value = '',
    placeholder = '',
    okButton = 'Save',
    maxLength = 120,
    emptyError = 'Enter a value.',
} = {}) {
    const form = document.createElement('div');
    form.className = 'rt-map-studio rt-world-prompt';
    const heading = document.createElement('h3');
    heading.textContent = title;
    form.append(heading);
    if (description) {
        const desc = document.createElement('p');
        desc.className = 'rt-world-library-help';
        desc.textContent = description;
        form.append(desc);
    }
    const labelEl = document.createElement('label');
    labelEl.textContent = label;
    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.promptInput = '';
    input.maxLength = maxLength;
    input.value = String(value ?? '');
    if (placeholder) input.placeholder = placeholder;
    labelEl.append(input);
    const statusEl = document.createElement('p');
    statusEl.dataset.promptStatus = '';
    statusEl.setAttribute('role', 'status');
    statusEl.className = 'rt-world-prompt-status';
    form.append(labelEl, statusEl);

    const dialog = new Popup(form, POPUP_TYPE.CONFIRM, '', {
        okButton,
        cancelButton: 'Cancel',
        leftAlign: true,
        onClosing: popup => {
            if (!isAffirmative(popup?.result)) return true;
            const trimmed = input.value.trim();
            if (!trimmed) {
                statusEl.textContent = emptyError;
                input.focus?.();
                return false;
            }
            return true;
        },
    });
    applySettingsThemeToPopup(dialog);
    const result = await dialog.show();
    if (!isAffirmative(result)) return null;
    const trimmed = input.value.trim();
    return trimmed || null;
}

/** Themed confirmation modal replacing native window.confirm. */
export async function openThemedConfirm({
    title = 'Confirm',
    body = '',
    okButton = 'Confirm',
    cancelButton = 'Cancel',
    destructive = false,
} = {}) {
    const host = document.createElement('div');
    host.className = `rt-map-studio rt-world-prompt${destructive ? ' is-destructive' : ''}`;
    const heading = document.createElement('h3');
    heading.textContent = title;
    const textEl = document.createElement('p');
    textEl.className = 'rt-world-library-help';
    textEl.textContent = body;
    host.append(heading, textEl);
    const dialog = new Popup(host, POPUP_TYPE.CONFIRM, '', {
        okButton,
        cancelButton,
        leftAlign: true,
    });
    applySettingsThemeToPopup(dialog);
    const result = await dialog.show();
    return isAffirmative(result);
}
