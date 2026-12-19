import crypto from 'node:crypto';
import { restContinuation } from '../../public/scripts/multihog/spell-preparation.js';

export const POST_TURN_KINDS = Object.freeze([
    'map-and-relationships', 'keyword-activation', 'state-tracker', 'combat-rng',
    'map-updater', 'world-progression', 'map-evolution', 'lorebook-agent', 'lorebook-cleanup', 'world-progression-recheck',
]);

// Terminal while the wizard is open, so the original turn can finalize and
// accept preparation writes. Only these untouched jobs can be resumed.
export function deferRestJobs(database, runId, now) {
    database.prepare(`UPDATE multihog_generation_jobs SET status = 'cancelled',
        output_json = '{"deferred":"long-rest"}', updated_at = ?, completed_at = ?
        WHERE run_id = ? AND kind IN (SELECT value FROM json_each(?))
        AND status = 'queued' AND attempt_count = 0`).run(now, now, runId, JSON.stringify(POST_TURN_KINDS));
}

export function resumeRestJobs(database, snapshot, { runId, chatId, inputRevisions, predecessorJobId, now }) {
    if (snapshot.mode !== 'reply' || snapshot.instruction !== restContinuation || !snapshot.targetMessageId) return null;
    const jobs = database.prepare(`SELECT j.id, j.kind FROM multihog_generation_jobs j
        JOIN multihog_generation_runs r ON r.id = j.run_id
        JOIN multihog_variant_selection s ON s.variant_id = r.selected_variant_id AND s.message_id = r.assistant_message_id
        WHERE r.chat_id = ? AND r.assistant_message_id = ? AND r.status = 'finalized'
        AND j.status = 'cancelled' AND json_extract(j.output_json, '$.deferred') = 'long-rest'`)
        .all(chatId, snapshot.targetMessageId);
    if (!jobs.length) return null;
    const ids = Object.fromEntries(jobs.map(job => [job.kind, job.id]));
    if (jobs.length !== POST_TURN_KINDS.length || !POST_TURN_KINDS.every(kind => ids[kind])) {
        throw new Error('Incomplete deferred Long Rest pipeline.');
    }
    // Keep the existing dependency graph and normal agent scheduling checks.
    // Only its first job needs a new predecessor after the handoff.
    const resume = database.prepare(`UPDATE multihog_generation_jobs SET run_id = ?, status = 'queued',
        input_revisions_json = ?, output_json = NULL, completed_at = NULL, updated_at = ?,
        dependencies_json = CASE WHEN kind = 'map-and-relationships' THEN ? ELSE dependencies_json END WHERE id = ?`);
    for (const job of jobs) resume.run(runId, inputRevisions, now, JSON.stringify([predecessorJobId]), job.id);
    return ids;
}

/** Queue the same required graph for a finalized reply and a derived-state rebuild. */
export function queuePostTurnPipeline(database, { runId, chatId, inputRevisions, predecessorJobId, now, payload = {}, partyDepartures = {} }) {
    const ids = Object.fromEntries(POST_TURN_KINDS.map(kind => [kind, crypto.randomUUID()]));
    const dependencies = {
        'map-and-relationships': predecessorJobId ? [predecessorJobId] : [],
        'keyword-activation': [ids['map-and-relationships']],
        'state-tracker': [ids['keyword-activation']],
        'combat-rng': [ids['state-tracker']],
        'map-updater': [ids['combat-rng']],
        'world-progression': [ids['combat-rng']],
        'map-evolution': [ids['combat-rng']],
        'lorebook-agent': [ids['map-updater'], ids['world-progression'], ids['map-evolution']],
        'lorebook-cleanup': [ids['lorebook-agent']],
        'world-progression-recheck': [ids['lorebook-cleanup']],
    };
    const insert = database.prepare(`INSERT INTO multihog_generation_jobs(
        id, run_id, chat_id, kind, required, status, dependencies_json, input_revisions_json,
        payload_json, attempt_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 1, 'queued', ?, ?, ?, 0, ?, ?)`);
    const revisions = typeof inputRevisions === 'string' ? inputRevisions : JSON.stringify(inputRevisions || {});
    for (const kind of POST_TURN_KINDS) insert.run(ids[kind], runId, chatId, kind,
        JSON.stringify(dependencies[kind]), revisions,
        JSON.stringify(kind === 'map-and-relationships' ? { ...payload, ...partyDepartures } : payload), now, now);
    return ids;
}
