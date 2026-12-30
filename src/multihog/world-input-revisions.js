import { MultihogStateError } from './errors.js';

/** Recheck the immutable input fingerprint while the completion write lock is held. */
export function assertIndependentInputRevisions(repository, run, job) {
    if (!run.worldId) return;
    const expected = job.inputRevisions || run.inputRevisions;
    if (!expected || typeof expected !== 'object') return;
    const database = repository.database;
    const check = (label, expectedRevision, actualRevision) => {
        if (expectedRevision !== undefined && Number(expectedRevision) !== Number(actualRevision || 0)) {
            throw new MultihogStateError(`The queued ${label} changed after the tick was queued.`, 'REVISION_CONFLICT', 409,
                { label, expected: Number(expectedRevision), actual: Number(actualRevision || 0) });
        }
    };
    check('world', expected.world, database.prepare('SELECT revision FROM multihog_world_simulations WHERE id = ?').get(run.worldId)?.revision);
    for (const [component, revision] of Object.entries(expected)) {
        if (['world', 'profile', 'loreScope', 'scheduleRevision'].includes(component)) continue;
        const global = component === 'global-config';
        const row = database.prepare(`SELECT revision FROM multihog_components
            WHERE scope_type = ? AND scope_id = ? AND component_name = ?`).get(global ? 'global' : 'campaign', global ? 'current' : run.worldId, component);
        check(component, revision, row?.revision);
    }
    if (expected.loreScope !== undefined) {
        const scopeId = String(run.promptSnapshot?.manualEvolution?.scopeId || run.worldId);
        check('lore scope', expected.loreScope,
            database.prepare('SELECT revision FROM scope_state WHERE scope_id = ?').get(scopeId)?.revision);
    }
    if (expected.scheduleRevision !== undefined) {
        check('schedule', expected.scheduleRevision,
            database.prepare('SELECT revision FROM multihog_world_schedules WHERE world_id = ?').get(run.worldId)?.revision);
    }
}
