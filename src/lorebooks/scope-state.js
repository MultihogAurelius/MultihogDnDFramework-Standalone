import { LORE_SCOPE_STATE_KEYS } from '../../public/scripts/multihog/schema-registry.js';

const ID = /^[A-Z][A-Z0-9_]{0,31}:[1-9]\d*$/;
const KNOWN_KEYS = new Set(LORE_SCOPE_STATE_KEYS);
// Unknown fields are preserved for forward compatibility, but prompt-injection
// payloads are never valid canonical lore scope state.
const NON_PERSISTENT_KEYS = new Set(['injectedPrompt']);

export function sanitizeScopeState(state) {
    const source = state && typeof state === 'object' && !Array.isArray(state) ? state : {};
    const clean = {};
    for (const [key, value] of Object.entries(source)) {
        if (NON_PERSISTENT_KEYS.has(key)) continue;
        if (!KNOWN_KEYS.has(key)) {
            if (value !== undefined) clean[key] = structuredClone(value);
            continue;
        }
        if (key === 'campaignBooks') {
            clean[key] = [...new Set((Array.isArray(value) ? value : [])
                .map(item => String(item || '').trim().slice(0, 255)).filter(Boolean))].slice(0, 1024);
        } else if (key === 'routerLog') {
            clean[key] = structuredClone(Array.isArray(value) ? value.slice(0, 250) : []);
            while (clean[key].length && Buffer.byteLength(JSON.stringify(clean[key])) > 1024 * 1024) clean[key].pop();
        } else {
            clean[key] = [...new Set((Array.isArray(value) ? value : [])
                .map(item => String(item || '').trim()).filter(item => ID.test(item)))];
        }
    }
    return clean;
}

/** Caller owns BEGIN IMMEDIATE, revision validation, effects, lifecycle and acknowledgement. */
export function writeScopeStateWithinTransaction(database, scopeId, state, now) {
    database.prepare(`INSERT INTO scope_state(scope_id, state_json, revision, updated_at)
        VALUES (?, ?, 1, ?) ON CONFLICT(scope_id) DO UPDATE SET state_json = excluded.state_json,
        revision = scope_state.revision + 1, updated_at = excluded.updated_at`)
        .run(scopeId, JSON.stringify({ ...sanitizeScopeState(state), spatial: state?.spatial }), now);
}
