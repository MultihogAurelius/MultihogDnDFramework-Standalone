import { getChatIdentity } from '../chat-state-client.js';
import { readStateComponent } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { createOwnedPreferenceEditor } from './owned-preference-editor.js';
import { validWorldDriftSettings } from './world-drift-config.js';

const fields = {
    'global-config': ['worldProgressionEnabled', 'worldProgressionIntervalHours'],
    'campaign-config': ['worldProgressionLocationsPerReport', 'worldProgressionDrift'],
    scheduler: ['worldProgressionLastFiredAtMinutes', 'worldProgressionLastFiredPeriodLabel', 'worldProgressionNextDueAtMinutes'],
};
function valid(key, value) {
    if (key === 'worldProgressionEnabled') return typeof value === 'boolean';
    if (key === 'worldProgressionIntervalHours') return Number.isSafeInteger(value) && value >= 1;
    if (key === 'worldProgressionLocationsPerReport') return Number.isSafeInteger(value) && value >= 1 && value <= 12;
    if (key === 'worldProgressionDrift') return validWorldDriftSettings(value);
    return ['worldProgressionLastFiredAtMinutes', 'worldProgressionNextDueAtMinutes'].includes(key) ? value === -1 : key === 'worldProgressionLastFiredPeriodLabel' && value === '';
}
export const WORLD_PREFERENCE_SCHEMA = Object.freeze({ label: 'World', fields, valid,
    matches: (actual, expected, key) => key === 'worldProgressionDrift'
        ? validWorldDriftSettings(actual) && Object.keys(expected).every(field => Array.isArray(expected[field])
            ? expected[field].every((weight, i) => actual[field][i] === weight)
            : actual[field] === expected[field])
        : Object.is(actual, expected),
    validGroup: (authority, keys) => authority !== 'scheduler' || fields.scheduler.every(key => keys.includes(key)) });

export function readWorldPanelState({ identity = getChatIdentity, read = readStateComponent } = {}) {
    const target = identity();
    const result = { ...read('global-config', { fields: fields['global-config'] }).value };
    if (target.state !== 'loaded' || !target.chatId) return { ...result, currentMemo: '', available: false };
    for (const [component, selected] of [['campaign-config', fields['campaign-config']],
        ['scheduler', [...fields.scheduler, 'use24hTime', 'useDdMmYyFormat']], ['tracker', ['currentMemo']]]) {
        const view = read(component, { chatId: target.chatId, fields: selected });
        if (view.scopeId !== target.chatId) throw new Error('The World Currents campaign is not loaded.');
        Object.assign(result, view.value);
    }
    return { ...result, chatId: target.chatId, available: true };
}

/** A World panel owns scalar preferences or one atomic timeline reset, never a settings snapshot. */
export function createWorldPanelEditor(component, options = {}) {
    return createOwnedPreferenceEditor(component, WORLD_PREFERENCE_SCHEMA, options);
}
