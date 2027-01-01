import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { commitGenerationMutation } from './generation-transaction.js';
import { composeManualEvolutionPlan, validateManualEvolutionOptions } from './manual-evolution-plan.js';
import { captureEvolutionLeaves } from './evolution-history.js';
import { committedSimulationActivity, legacySimulationActivity } from './simulation-activity.js';
import { computeEvidenceRevision } from './chronicle-context.js';
import { pruneChronicleAccountsForJobs, readChronicleAccountsForTicks } from './chronicle-store.js';
import { locationRows, projectWorld } from '../lorebooks/spatial-world.js';
import { seedLibraryWorld } from './world-library-install.js';
import { getWorldLibrary } from './world-library.js';
import { MultihogRevisionConflictError, MultihogStateError } from './errors.js';
import { assertIndependentInputRevisions } from './world-input-revisions.js';
import { commitForumWindow, FORUM_RETAINED_POSTS, forumState, pinForum, readForumPosts } from './evolution-forum.js';
import { NATIVE_WORLD_PROFILE_ID, readNativeGenerationProfile } from './native-profile-capture.js';
import { extractCurrentTimeStr, parseInWorldTime } from '../../public/scripts/extensions/multihog/memo-processor.js';

export { NATIVE_WORLD_PROFILE_ID } from './native-profile-capture.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_LIMIT = 16 * 1024 * 1024;
const TIMELINE_PAYLOAD_LIMIT = 1024 * 1024;
const forumListenersByDatabase = new WeakMap();
const json = value => JSON.stringify(value ?? null);
const parse = (value, fallback = null) => {
    try { return JSON.parse(value); } catch { return fallback; }
};
const checksum = value => crypto.createHash('sha256').update(value).digest('hex');

function requiredMutationId(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 256) {
        throw new MultihogStateError('A bounded mutation ID is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    return value;
}

function requiredWorldId(value) {
    const id = String(value || '');
    if (!UUID.test(id)) throw new MultihogStateError('A valid runtime world UUID is required.', 'INVALID_WORLD_ID', 400);
    return id;
}

function requiredRevision(value, label = 'world') {
    if (!Number.isInteger(value) || value < 1) {
        throw new MultihogStateError(`A current ${label} revision is required.`, 'REVISION_CONTRACT_REQUIRED', 428);
    }
    return value;
}

function readSnapshot(database, callback) {
    const own = !database.isTransaction;
    if (own) database.exec('BEGIN');
    try {
        const result = callback();
        if (own) database.exec('COMMIT');
        return result;
    } catch (error) {
        if (own && database.isTransaction) database.exec('ROLLBACK');
        throw error;
    }
}

function worldRow(database, worldId) {
    const row = database.prepare('SELECT * FROM multihog_world_simulations WHERE id = ?').get(requiredWorldId(worldId));
    if (!row) throw new MultihogStateError('Independent world simulation not found.', 'WORLD_SIMULATION_NOT_FOUND', 404);
    return row;
}

function profileSnapshot(row) {
    if (!row) throw new MultihogStateError('Generation profile not found.', 'GENERATION_PROFILE_NOT_FOUND', 404);
    return {
        id: row.id, name: row.name, provider: row.provider, revision: Number(row.revision),
        config: parse(row.config_json, {}), secretRefs: parse(row.secret_refs_json, {}),
    };
}

function nativeProfileSnapshot(repository, expectedRevision) {
    const captured = readNativeGenerationProfile(repository, { expectedRevision });
    return {
        id: NATIVE_WORLD_PROFILE_ID, name: 'Native connection', provider: captured.provider,
        revision: Number(captured.nativeSettingsRevision), config: captured.config, secretRefs: captured.secretRefs,
        nativeSettingsRevision: Number(captured.nativeSettingsRevision), native: true,
    };
}

function componentSnapshots(database, worldId) {
    return Object.fromEntries(database.prepare(`SELECT component_name, revision, payload FROM multihog_components
        WHERE (scope_type = 'global' AND scope_id = 'current' AND component_name = 'global-config')
           OR (scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config')`)
        .all(worldId).map(row => [row.component_name, { revision: Number(row.revision), value: parse(row.payload, {}) }]));
}

function inputRevisions(database, worldId, profileRevision) {
    const world = worldRow(database, worldId);
    const revisions = { world: Number(world.revision), profile: Number(profileRevision || 0), loreScope: 0 };
    for (const row of database.prepare(`SELECT component_name, revision FROM multihog_components
        WHERE (scope_type = 'global' AND scope_id = 'current')
           OR (scope_type = 'campaign' AND scope_id = ?)`).all(worldId)) {
        revisions[row.component_name] = Number(row.revision);
    }
    const config = database.prepare(`SELECT payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config'`).get(worldId);
    const scopeId = String(parse(config?.payload, {})?.lorebookScopeId || worldId);
    revisions.loreScope = Number(database.prepare('SELECT revision FROM scope_state WHERE scope_id = ?').get(scopeId)?.revision || 0);
    return { revisions, scopeId };
}

function jobView(row, worldId) {
    if (!row) return null;
    return {
        id: row.id, runId: row.run_id, chatId: null, worldId, kind: row.kind,
        required: Boolean(row.required), status: row.status, dependencies: parse(row.dependencies_json, []),
        inputRevisions: parse(row.input_revisions_json, {}), payload: parse(row.payload_json, {}),
        output: parse(row.output_json, null), attempts: Number(row.attempt_count),
        nextAttemptAt: row.next_attempt_at == null ? null : Number(row.next_attempt_at),
        error: parse(row.error_json, null), completedAt: row.completed_at == null ? null : Number(row.completed_at),
    };
}

function disableScheduleForJob(database, job, now) {
    const expected = parse(job.input_revisions_json, {}).scheduleRevision;
    if (expected == null) return;
    database.prepare(`UPDATE multihog_world_schedules SET enabled = 0, revision = revision + 1, updated_at = ?
        WHERE world_id = ? AND enabled = 1 AND revision = ?`).run(now, job.world_id, Number(expected));
}

function scheduleView(row) {
    if (!row) return null;
    return {
        worldId: row.world_id, revision: Number(row.revision), enabled: Boolean(row.enabled),
        advanceMinutes: Number(row.advance_minutes), intervalMs: Number(row.interval_ms),
        profileId: row.profile_id, profileRevision: Number(row.profile_revision),
        options: parse(row.options_json, {}), nextRunAt: Number(row.next_run_at),
        mutationId: row.mutation_id, updatedAt: Number(row.updated_at),
    };
}

function runView(database, row) {
    if (!row) throw new MultihogStateError('World simulation run not found.', 'WORLD_SIMULATION_RUN_NOT_FOUND', 404);
    const prompt = parse(row.prompt_snapshot_json, {});
    const jobs = database.prepare('SELECT * FROM multihog_world_generation_jobs WHERE run_id = ? ORDER BY created_at, id').all(row.id)
        .map(job => jobView(job, row.world_id));
    return {
        id: row.id, chatId: null, worldId: row.world_id, mode: prompt.mode || 'manual', status: row.status,
        profile: parse(row.profile_snapshot_json, {}), promptSnapshot: prompt,
        inputRevisions: parse(row.input_revisions_json, {}), jobs,
        error: parse(row.error_json, null), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
        finalizedAt: row.finalized_at == null ? null : Number(row.finalized_at),
        providerAccounting: [], activity: [], assistantMessage: null, draft: null,
    };
}

function clockFromTracker(value) {
    const block = String(value?.currentMemo || '').match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i)?.[1] || '';
    const label = extractCurrentTimeStr(block);
    return { label, minutes: parseInWorldTime(label) };
}

function historyPayload(database, id) {
    const row = database.prepare('SELECT * FROM multihog_world_evolution_history WHERE id = ?').get(id);
    if (!row) return null;
    try {
        const raw = zlib.gunzipSync(row.compressed_payload).toString('utf8');
        if (checksum(raw) !== row.checksum) throw new Error('checksum');
        return JSON.parse(raw);
    } catch {
        throw new MultihogStateError('World simulation history failed verification.', 'HISTORY_CORRUPT', 503);
    }
}

/** Durable, chat-free runtime-world persistence and worker adapter. */
export class WorldSimulationRuntime {
    constructor({ database, repository, lore, app, userRoot = repository?.userRoot, testHooks = {} }) {
        if (!database || !repository || !lore || !app) throw new TypeError('World simulation repositories are required.');
        this.database = database;
        this.repository = repository;
        this.lore = lore;
        this.app = app;
        this.userRoot = userRoot;
        this.testHooks = testHooks;
        this.liveProgress = new Map();
        this.liveListeners = new Map();
        if (!forumListenersByDatabase.has(database)) forumListenersByDatabase.set(database, new Map());
        this.forumListeners = forumListenersByDatabase.get(database);
    }

    forumEnabled(worldId) {
        return Boolean(forumState(this.database, worldId)?.enabled);
    }

    readForum(worldId, after = null) {
        return readSnapshot(this.database, () => {
            const { id } = worldRow(this.database, worldId);
            const board = forumState(this.database, id);
            const sequence = board?.sequence ?? 0;
            const floor = Math.max(0, sequence - FORUM_RETAINED_POSTS);
            const reset = after === null || after < floor || after > sequence;
            return { enabled: Boolean(board?.enabled), sequence, floor, reset,
                knowledgeBoundary: board?.knowledge_boundary !== 0,
                dedicated: Boolean(board?.dedicated),
                posts: readForumPosts(this.database, id, reset ? 0 : after) };
        });
    }

    subscribeForum(worldId, listener) {
        const { id } = worldRow(this.database, worldId);
        const listeners = this.forumListeners.get(id) || new Set();
        this.forumListeners.set(id, listeners);
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
            if (!listeners.size) this.forumListeners.delete(id);
        };
    }

    #notifyForum(worldId) {
        for (const listener of this.forumListeners.get(worldId) || []) {
            try { listener(); } catch { /* disconnected observer */ }
        }
    }

    /** Public wrapper for dedicated discussion round publication notifications. */
    notifyForumPublished(worldId) {
        const { id } = worldRow(this.database, worldId);
        this.#notifyForum(id);
    }

    setForum({ worldId, expectedRevision, mutationId, enabled, knowledgeBoundary = true, dedicated = false }) {
        const id = requiredWorldId(worldId);
        requiredRevision(expectedRevision);
        if (typeof enabled !== 'boolean') throw new MultihogStateError('Choose whether to enable the Writers’ Room.', 'INVALID_FORUM_SETTING', 400);
        if (typeof knowledgeBoundary !== 'boolean') throw new MultihogStateError('Choose whether to enforce the knowledge boundary.', 'INVALID_FORUM_SETTING', 400);
        if (typeof dedicated !== 'boolean') throw new MultihogStateError('Choose the forum inference mode.', 'INVALID_FORUM_SETTING', 400);
        const result = this.#mutation(mutationId, { action: 'world.simulation.forum', worldId: id, expectedRevision, enabled, knowledgeBoundary, dedicated }, () => {
            const world = worldRow(this.database, id);
            if (world.revision !== expectedRevision) throw new MultihogRevisionConflictError(expectedRevision, world.revision);
            const active = this.database.prepare(`SELECT 1 FROM multihog_world_generation_runs
                WHERE world_id = ? AND status IN ('queued', 'streaming') LIMIT 1`).get(id);
            if (active) throw new MultihogStateError('Wait for the tick to finish before changing the Writers’ Room.',
                'WORLD_SIMULATION_IN_PROGRESS', 409);
            const current = forumState(this.database, id);
            if (enabled === this.forumEnabled(id)
                && Number(knowledgeBoundary) === (current?.knowledge_boundary ?? 1)
                && Number(dedicated) === (current?.dedicated ?? 0)) {
                return { enabled, knowledgeBoundary, dedicated, revision: world.revision };
            }
            const now = Date.now();
            this.database.prepare(`INSERT INTO multihog_evolution_forums (world_id, enabled, knowledge_boundary, dedicated) VALUES (?, ?, ?, ?)
                ON CONFLICT(world_id) DO UPDATE SET enabled = excluded.enabled, knowledge_boundary = excluded.knowledge_boundary,
                    dedicated = excluded.dedicated, pinned_job = NULL`)
                .run(id, Number(enabled), Number(knowledgeBoundary), Number(dedicated));
            this.database.prepare('UPDATE multihog_world_simulations SET revision = revision + 1, updated_at = ? WHERE id = ?').run(now, id);
            return { enabled, knowledgeBoundary, dedicated, revision: world.revision + 1 };
        });
        this.#notifyForum(id);
        return result;
    }

    /** Subscribe to in-memory live progress updates for a running simulation tick. */
    subscribeLiveProgress(worldId, listener) {
        const key = String(worldId || '');
        if (!key || typeof listener !== 'function') return () => {};
        let set = this.liveListeners.get(key);
        if (!set) {
            set = new Set();
            this.liveListeners.set(key, set);
        }
        set.add(listener);
        return () => {
            set.delete(listener);
            if (!set.size) this.liveListeners.delete(key);
        };
    }

    #emitLiveProgress(worldId, payload) {
        const set = this.liveListeners.get(String(worldId || ''));
        if (!set) return;
        for (const listener of set) {
            try { listener(payload); } catch { /* ignore disconnected listener */ }
        }
    }

    /** Record bounded in-memory streaming progress (CoT, tool calls, phase) for a running tick. */
    recordLiveProgress(worldId, runId, { reset = false, phase, reasoningDelta, outputDelta, toolCall, round, phaseOnly = false } = {}) {
        const key = String(worldId || '');
        if (!key || !runId) return;
        const MAX_REASONING = 12000;
        const MAX_OUTPUT = 2000;
        const prev = (!reset && this.liveProgress.get(key)?.runId === runId)
            ? this.liveProgress.get(key)
            : { runId, phase: '', reasoning: '', output: '', toolCalls: [], round: 0, updatedAt: Date.now(),
                ...(phaseOnly ? { phaseOnly: true } : {}) };
        const next = {
            ...prev,
            runId,
            ...(phase !== undefined ? { phase: String(phase).slice(0, 120) } : {}),
            ...(round !== undefined ? { round: Number(round) || 0 } : {}),
            updatedAt: Date.now(),
        };
        if (reasoningDelta) {
            const combined = prev.reasoning + String(reasoningDelta);
            next.reasoning = combined.length > MAX_REASONING ? combined.slice(-MAX_REASONING) : combined;
        }
        if (outputDelta) {
            const combined = prev.output + String(outputDelta);
            next.output = combined.length > MAX_OUTPUT ? combined.slice(-MAX_OUTPUT) : combined;
        }
        if (toolCall) {
            next.toolCalls = [...prev.toolCalls.slice(-7), String(toolCall).slice(0, 80)];
        }
        this.liveProgress.set(key, next);
        this.#emitLiveProgress(key, { ...next, toolCalls: [...next.toolCalls] });
    }

    getLiveProgress(worldId, runId) {
        const entry = this.liveProgress.get(String(worldId || ''));
        if (!entry || (runId && entry.runId !== runId)) return null;
        return { ...entry, toolCalls: [...entry.toolCalls] };
    }

    clearLiveProgress(worldId) {
        const key = String(worldId || '');
        this.liveProgress.delete(key);
        this.#emitLiveProgress(key, null);
    }

    get facade() { return { database: this.database, userRoot: this.userRoot, testHooks: this.testHooks }; }

    getComponent(scope, scopeId, component) { return this.repository.getComponent(scope, scopeId, component); }
    getStoredComponent(scope, scopeId, component, options) { return this.repository.getStoredComponent(scope, scopeId, component, options); }
    sealEvolutionResult({ jobId, leaseToken, key, result }) { return this.repository.sealEvolutionResult({ jobId, leaseToken, key, result }); }

    #mutation(mutationId, request, apply) {
        requiredMutationId(mutationId);
        return commitGenerationMutation(this.facade, { mutationId, request, apply });
    }

    #profile(profileId, expectedRevision) {
        if (profileId === NATIVE_WORLD_PROFILE_ID) return nativeProfileSnapshot(this.repository, expectedRevision);
        const row = this.database.prepare('SELECT * FROM multihog_generation_profiles WHERE id = ?').get(profileId);
        const profile = profileSnapshot(row);
        if (Number(row.revision) !== Number(expectedRevision)) {
            throw new MultihogStateError('The selected generation profile changed.', 'REVISION_CONFLICT', 409);
        }
        return profile;
    }

    create({ libraryWorldId, expectedLibraryRevision, mutationId }) {
        const libraryId = requiredWorldId(libraryWorldId);
        requiredRevision(expectedLibraryRevision, 'saved-world');
        const result = this.#mutation(mutationId, { action: 'world.simulation.start', libraryWorldId: libraryId, expectedLibraryRevision }, () => {
            const { world } = getWorldLibrary(this.app, libraryId, { expectedRevision: expectedLibraryRevision });
            const worldId = crypto.randomUUID(), now = Date.now();
            this.database.prepare(`INSERT INTO multihog_world_simulations(
                id, library_world_id, library_revision, title, revision, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 1, 'ready', ?, ?)`)
                .run(worldId, libraryId, expectedLibraryRevision, world.title, now, now);
            const preferences = {};
            this.lore.withTransaction(this.database, view => seedLibraryWorld(this.database, view, worldId, world, preferences));
            const insert = this.database.prepare(`INSERT INTO multihog_components(
                scope_type, scope_id, component_name, revision, payload, checksum, mutation_id, updated_at
            ) VALUES ('campaign', ?, ?, 1, ?, ?, ?, ?)`);
            for (const [component, value] of Object.entries(preferences)) {
                if (!value || !Object.keys(value).length) continue;
                const payload = json(value);
                insert.run(worldId, component, payload, checksum(payload), `world-seed:${worldId}`, now);
            }
            return { simulationId: worldId, worldId, libraryWorldId: libraryId, libraryRevision: expectedLibraryRevision,
                revision: 1, status: 'ready', chatId: null };
        });
        try { this.lore.reconcileProjections(); } catch { /* Dirty projections retry without undoing the committed runtime. */ }
        return result;
    }

    delete({ worldId, expectedRevision, mutationId }) {
        const id = requiredWorldId(worldId);
        requiredRevision(expectedRevision);
        const result = this.#mutation(mutationId, { action: 'world.simulation.delete', worldId: id, expectedRevision }, () => {
            const world = worldRow(this.database, id);
            if (Number(world.revision) !== Number(expectedRevision)) {
                throw new MultihogRevisionConflictError(Number(expectedRevision), Number(world.revision), 'The independent world changed.');
            }
            const now = Date.now();
            const runningJob = this.database.prepare(`SELECT j.id FROM multihog_world_generation_jobs j
                JOIN multihog_world_generation_runs r ON r.id = j.run_id
                WHERE j.world_id = ? AND r.status IN ('queued', 'streaming')
                  AND j.status = 'running' AND COALESCE(j.lease_expires_at, 0) > ?
                LIMIT 1`).get(id, now);
            if (runningJob) {
                throw new MultihogStateError('This independent world has a tick in progress. Wait for it to finish before deleting.',
                    'WORLD_SIMULATION_IN_PROGRESS', 409);
            }
            const config = this.database.prepare(`SELECT payload FROM multihog_components
                WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config'`).get(id);
            const scopeId = String(parse(config?.payload, {})?.lorebookScopeId || id);
            this.database.prepare('DELETE FROM multihog_components WHERE scope_type = \'campaign\' AND scope_id = ?').run(id);
            const bookIds = this.database.prepare('SELECT lorebook_id FROM scope_books WHERE scope_id = ?').all(scopeId)
                .map(row => Number(row.lorebook_id));
            this.database.prepare('DELETE FROM lore_change_sets WHERE scope_id = ?').run(scopeId);
            this.database.prepare('DELETE FROM mutation_receipts WHERE scope_id = ?').run(scopeId);
            this.database.prepare('DELETE FROM scope_books WHERE scope_id = ?').run(scopeId);
            this.database.prepare('DELETE FROM scope_state WHERE scope_id = ?').run(scopeId);
            for (const bookId of bookIds) {
                const stillReferenced = this.database.prepare('SELECT 1 FROM scope_books WHERE lorebook_id = ? LIMIT 1').get(bookId);
                if (stillReferenced) continue;
                const book = this.database.prepare('SELECT id, name, projection_checksum FROM lorebooks WHERE id = ?').get(bookId);
                if (!book) continue;
                if (book.projection_checksum !== null) {
                    const filename = `${String(book.name || '').replace(/[<>:"/\\|?*]/g, '_')}.json`;
                    this.database.prepare(`INSERT INTO projection_tombstones(filename, created_at) VALUES (?, ?)
                        ON CONFLICT(filename) DO UPDATE SET created_at = excluded.created_at`).run(filename, now);
                }
                this.database.prepare('DELETE FROM lorebooks WHERE id = ?').run(book.id);
            }
            // Cascades multihog_world_schedules, runs, jobs, evolution_history, and chronicle_accounts.
            this.database.prepare('DELETE FROM multihog_world_simulations WHERE id = ?').run(id);
            return { deleted: true, simulationId: id, worldId: id, revision: expectedRevision };
        });
        this.#notifyForum(id);
        try { this.lore.reconcileProjections(); } catch { /* Dirty projections retry without undoing the committed delete. */ }
        return result;
    }

    list() {
        return readSnapshot(this.database, () => this.database.prepare('SELECT * FROM multihog_world_simulations ORDER BY created_at DESC').all().map(row => ({
            simulationId: row.id, worldId: row.id, libraryWorldId: row.library_world_id,
            libraryRevision: Number(row.library_revision), title: row.title, revision: Number(row.revision),
            status: row.status, chatId: null,
            schedule: scheduleView(this.database.prepare('SELECT * FROM multihog_world_schedules WHERE world_id = ?').get(row.id)),
        })));
    }

    get(worldId, { expectedRevision, includeChart = false } = {}) {
        return readSnapshot(this.database, () => {
            const row = worldRow(this.database, worldId);
            if (expectedRevision !== undefined) {
                requiredRevision(expectedRevision);
                if (Number(row.revision) !== Number(expectedRevision)) {
                    throw new MultihogRevisionConflictError(Number(expectedRevision), Number(row.revision), 'The independent world changed.');
                }
            }
            const tracker = this.repository.getStoredComponent('campaign', row.id, 'tracker');
            const map = this.repository.getStoredComponent('campaign', row.id, 'map');
            const active = this.database.prepare(`SELECT * FROM multihog_world_generation_runs
            WHERE world_id = ? AND status IN ('queued', 'streaming') ORDER BY created_at DESC LIMIT 1`).get(row.id);
            const clock = clockFromTracker(tracker.value);
            const config = this.repository.getStoredComponent('campaign', row.id, 'campaign-config');
            const global = this.repository.getStoredComponent('global', 'current', 'global-config');
            const scopeId = String(config.value.lorebookScopeId || row.id);
            const scopeState = this.database.prepare(`SELECT revision${includeChart ? ', state_json' : ''} FROM scope_state WHERE scope_id = ?`).get(scopeId);
            const scopeRevision = Number(scopeState?.revision || 0);
            const spatial = includeChart ? parse(scopeState?.state_json)?.spatial : null;
            const locations = includeChart ? locationRows(this.database, scopeId) : [];
            const bookRevisions = Object.fromEntries(this.database.prepare(`SELECT b.name, b.revision FROM scope_books s
            JOIN lorebooks b ON b.id = s.lorebook_id WHERE s.scope_id = ? ORDER BY b.id`).all(scopeId)
                .map(book => [book.name, Number(book.revision)]));
            return {
                simulationId: row.id, worldId: row.id, libraryWorldId: row.library_world_id,
                libraryRevision: Number(row.library_revision), title: row.title, revision: Number(row.revision), status: row.status,
                chatId: null, clock, scopeRevision, globalRevision: global.revision, bookRevisions,
                ...(includeChart ? {
                    chart: spatial ? projectWorld(spatial, locations, true) : null,
                    siteLabels: locations.map(({ id, label }) => [id, label]),
                } : {}),
                journeys: Array.isArray(map.value.mapEvolutionJourneys) ? map.value.mapEvolutionJourneys : [],
                componentRevisions: Object.fromEntries(['tracker', 'scheduler', 'map', 'campaign-config'].map(component => [
                    component, this.repository.getStoredComponent('campaign', row.id, component).revision,
                ])),
                activeRun: active ? runView(this.database, active) : null,
                liveProgress: active ? this.getLiveProgress(row.id, active.id) : null,
                schedule: this.getSchedule(row.id),
            };
        });
    }

    getSchedule(worldId) {
        return readSnapshot(this.database, () => {
            const id = requiredWorldId(worldId);
            worldRow(this.database, id);
            return scheduleView(this.database.prepare('SELECT * FROM multihog_world_schedules WHERE world_id = ?').get(id));
        });
    }

    getGenerationRun(runId) {
        return readSnapshot(this.database, () => {
            const row = this.database.prepare('SELECT * FROM multihog_world_generation_runs WHERE id = ?').get(String(runId || ''));
            return runView(this.database, row);
        });
    }

    #enqueueTick({ id, expectedRevision, profileId, expectedProfileRevision, intent, mutationId, scheduleRevision = undefined, scheduled = false }) {
        const world = worldRow(this.database, id);
        if (Number(world.revision) !== Number(expectedRevision)) {
            throw new MultihogRevisionConflictError(Number(expectedRevision), Number(world.revision));
        }
        const active = this.database.prepare(`SELECT * FROM multihog_world_generation_runs
            WHERE world_id = ? AND status IN ('queued', 'streaming') ORDER BY created_at DESC LIMIT 1`).get(id);
        if (active) {
            const job = this.database.prepare('SELECT * FROM multihog_world_generation_jobs WHERE run_id = ? ORDER BY created_at DESC LIMIT 1').get(active.id);
            const now = Date.now();
            if (!job || (job.status === 'running' && Number(job.lease_expires_at || 0) > now)) {
                throw new MultihogStateError('This independent world already has a tick in progress.',
                    'WORLD_SIMULATION_IN_PROGRESS', 409, { runId: active.id });
            }
            // A queued, retry-pending, or expired lease is resumed, never duplicated.
            return { runId: active.id, jobId: job.id, worldId: id, chatId: null,
                revision: expectedRevision, status: 'queued', resumed: true };
        }
        const profile = this.#profile(profileId, expectedProfileRevision);
        const plan = composeManualEvolutionPlan(this.database, id, intent, { allowEmpty: true });
        const scheduledPlan = scheduled ? { ...plan, scheduled: true, scheduledSiteIds: intent.siteIds } : plan;
        if (scheduleRevision === undefined) {
            const schedule = this.database.prepare('SELECT revision FROM multihog_world_schedules WHERE world_id = ?').get(id);
            scheduleRevision = schedule ? Number(schedule.revision) : null;
        }
        const revisions = inputRevisions(this.database, id, expectedProfileRevision);
        if (scheduleRevision != null) revisions.revisions.scheduleRevision = Number(scheduleRevision);
        const runId = crypto.randomUUID(), jobId = crypto.randomUUID(), now = Date.now();
        this.database.prepare(`INSERT INTO multihog_world_generation_runs(
            id, world_id, status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at
        ) VALUES (?, ?, 'streaming', ?, ?, ?, ?, ?, ?)`).run(runId, id, json(profile),
            json({ mode: 'manual', agentKind: 'map-evolution', components: componentSnapshots(this.database, id), manualEvolution: scheduledPlan }),
            json(revisions.revisions), mutationId, now, now);
        this.database.prepare(`INSERT INTO multihog_world_generation_jobs(
            id, run_id, world_id, kind, required, status, dependencies_json, input_revisions_json, payload_json, attempt_count, created_at, updated_at
        ) VALUES (?, ?, ?, 'map-evolution', 1, 'queued', '[]', ?, '{}', 0, ?, ?)`)
            .run(jobId, runId, id, json(revisions.revisions), now, now);
        this.database.prepare('UPDATE multihog_world_simulations SET status = \'running\', updated_at = ? WHERE id = ?').run(now, id);
        return { runId, jobId, worldId: id, chatId: null, revision: expectedRevision, status: 'queued' };
    }

    queueTick({ worldId, expectedRevision, mutationId, profileId, expectedProfileRevision, options = {} }) {
        const id = requiredWorldId(worldId);
        requiredRevision(expectedRevision);
        requiredMutationId(mutationId);
        if (!profileId || !Number.isInteger(expectedProfileRevision) || expectedProfileRevision < 1) {
            throw new MultihogStateError('A generation profile and revision are required.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        const intent = validateManualEvolutionOptions({ ...options, simulation: undefined });
        return this.#mutation(mutationId, { action: 'world.simulation.tick', worldId: id, expectedRevision,
            profileId, expectedProfileRevision, options: intent }, () => this.#enqueueTick({
            id, expectedRevision, profileId, expectedProfileRevision, intent, mutationId,
        }));
    }

    /** Abort any queued, retry-pending, or running tick for this world so the scheduler stops resuming it. */
    cancelActiveTick({ worldId, expectedRevision, mutationId }) {
        const id = requiredWorldId(worldId);
        requiredRevision(expectedRevision);
        requiredMutationId(mutationId);
        return this.#mutation(mutationId, { action: 'world.simulation.cancel', worldId: id, expectedRevision }, () => {
            const world = worldRow(this.database, id);
            if (Number(world.revision) !== Number(expectedRevision)) {
                throw new MultihogRevisionConflictError(Number(expectedRevision), Number(world.revision), 'The independent world changed.');
            }
            const activeRuns = this.database.prepare(`SELECT id FROM multihog_world_generation_runs
                WHERE world_id = ? AND status IN ('queued', 'streaming')`).all(id);
            const now = Date.now();
            const cancelError = json({ code: 'WORLD_SIMULATION_CANCELLED', message: 'Tick cancelled by user.' });
            const runIds = [];
            for (const run of activeRuns) {
                runIds.push(run.id);
                const jobs = this.database.prepare(`SELECT * FROM multihog_world_generation_jobs
                    WHERE run_id = ? AND status IN ('queued', 'waiting_retry', 'running')`).all(run.id);
                for (const job of jobs) disableScheduleForJob(this.database, job, now);
                this.database.prepare(`UPDATE multihog_world_generation_jobs
                    SET status = 'cancelled', error_json = ?, lease_token = NULL, lease_expires_at = NULL,
                        next_attempt_at = NULL, updated_at = ?, completed_at = ?
                    WHERE run_id = ? AND status IN ('queued', 'waiting_retry', 'running')`)
                    .run(cancelError, now, now, run.id);
                this.database.prepare(`UPDATE multihog_world_generation_runs
                    SET status = 'aborted', error_json = ?, updated_at = ?
                    WHERE id = ?`).run(cancelError, now, run.id);
            }
            if (runIds.length || world.status === 'running') {
                this.database.prepare('UPDATE multihog_world_simulations SET status = \'ready\', updated_at = ? WHERE id = ?')
                    .run(now, id);
            }
            this.clearLiveProgress(id);
            return { cancelled: runIds.length > 0, worldId: id, runIds, revision: Number(world.revision) };
        });
    }

    /** Claim a due slot and enqueue its job in the same durable transaction. */
    queueDueSchedule(worldId, now = Date.now()) {
        const id = requiredWorldId(worldId);
        const row = this.database.prepare(`SELECT * FROM multihog_world_schedules
            WHERE world_id = ? AND enabled = 1 AND next_run_at <= ?`).get(id, now);
        if (!row) return null;
        const world = worldRow(this.database, id);
        const revision = Number(row.revision), nextRunAt = Number(row.next_run_at);
        const mutationId = `world-schedule-atomic:${id}:${nextRunAt}:${revision}`;
        const result = this.#mutation(mutationId, { action: 'world.simulation.schedule.claim', worldId: id,
            expectedScheduleRevision: revision, expectedWorldRevision: Number(world.revision), nextRunAt }, () => {
            const current = this.database.prepare('SELECT * FROM multihog_world_schedules WHERE world_id = ?').get(id);
            const currentWorld = worldRow(this.database, id);
            if (current && Number(current.revision) !== revision) {
                throw new MultihogRevisionConflictError(revision, Number(current.revision), 'The independent world schedule changed before claim.');
            }
            if (!current || !current.enabled || Number(current.next_run_at) !== nextRunAt
                || nextRunAt > now || Number(currentWorld.revision) !== Number(world.revision)) return null;
            const active = this.database.prepare(`SELECT id FROM multihog_world_generation_runs
                WHERE world_id = ? AND status IN ('queued', 'streaming') LIMIT 1`).get(id);
            if (active) {
                throw new MultihogStateError('Wait for the active independent world tick before claiming a scheduled slot.',
                    'WORLD_SIMULATION_IN_PROGRESS', 409, { runId: active.id });
            }
            const followingRunAt = now + Number(current.interval_ms);
            this.database.prepare(`UPDATE multihog_world_schedules SET revision = revision + 1, next_run_at = ?, updated_at = ?
                WHERE world_id = ?`).run(followingRunAt, now, id);
            const claim = scheduleView(this.database.prepare('SELECT * FROM multihog_world_schedules WHERE world_id = ?').get(id));
            const intent = validateManualEvolutionOptions({ ...parse(current.options_json, {}),
                advanceMinutes: Number(current.advance_minutes), simulation: undefined });
            const tick = this.#enqueueTick({ id, expectedRevision: Number(currentWorld.revision),
                profileId: current.profile_id, expectedProfileRevision: Number(current.profile_revision), intent, mutationId,
                scheduleRevision: Number(claim.revision), scheduled: true });
            return { claim, tick };
        });
        return result?.tick || null;
    }

    setSchedule({ worldId, expectedWorldRevision, expectedScheduleRevision, mutationId, enabled = false,
        advanceMinutes = 60, intervalMs = 1000, profileId = '', expectedProfileRevision = 0, options = {} }) {
        const id = requiredWorldId(worldId);
        requiredRevision(expectedWorldRevision);
        requiredMutationId(mutationId);
        if (!Number.isInteger(expectedScheduleRevision) || expectedScheduleRevision < 0) {
            throw new MultihogStateError('A current schedule revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        if (typeof enabled !== 'boolean') throw new MultihogStateError('Schedule enabled must be a boolean.', 'INVALID_WORLD_SCHEDULE', 400);
        const minutes = Number(advanceMinutes), delay = Number(intervalMs);
        if (!Number.isSafeInteger(minutes) || minutes <= 0 || minutes > 52560000
            || !Number.isSafeInteger(delay) || delay < 1000 || delay > 86400000) {
            throw new MultihogStateError('Choose a positive whole-hour tick and a real delay from 1 second to 24 hours.', 'INVALID_WORLD_SCHEDULE', 400);
        }
        const intent = validateManualEvolutionOptions({ ...(options || {}), advanceMinutes: minutes, simulation: undefined });
        if (intent.historyGroupId) throw new MultihogStateError('Independent worlds cannot use chat history branches.', 'WORLD_CHAT_DEPENDENT_STATE', 409);
        const cleanOptions = { siteIds: intent.siteIds, instruction: intent.instruction, lookback: intent.lookback };
        if (enabled && (!profileId || !Number.isInteger(expectedProfileRevision) || expectedProfileRevision < 1)) {
            throw new MultihogStateError('A generation profile and revision are required.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        return this.#mutation(mutationId, { action: 'world.simulation.schedule', worldId: id, expectedWorldRevision,
            expectedScheduleRevision, enabled, advanceMinutes: minutes, intervalMs: delay, profileId, expectedProfileRevision,
            options: cleanOptions }, () => {
            const world = worldRow(this.database, id);
            if (Number(world.revision) !== Number(expectedWorldRevision)) {
                throw new MultihogRevisionConflictError(Number(expectedWorldRevision), Number(world.revision), 'The independent world changed.');
            }
            const current = this.database.prepare('SELECT * FROM multihog_world_schedules WHERE world_id = ?').get(id);
            const currentRevision = Number(current?.revision || 0);
            if (currentRevision !== Number(expectedScheduleRevision)) {
                throw new MultihogRevisionConflictError(expectedScheduleRevision, currentRevision, 'The independent world schedule changed.');
            }
            if (enabled) this.#profile(profileId, expectedProfileRevision);
            const now = Date.now();
            if (enabled && world.status === 'failed') {
                this.database.prepare('UPDATE multihog_world_simulations SET status = \'ready\', updated_at = ? WHERE id = ?').run(now, id);
            }
            const next = {
                enabled: enabled ? 1 : 0,
                advanceMinutes: enabled ? minutes : Number(current?.advance_minutes || minutes),
                intervalMs: enabled ? delay : Number(current?.interval_ms || delay),
                profileId: enabled ? String(profileId) : String(current?.profile_id || ''),
                profileRevision: enabled ? expectedProfileRevision : Number(current?.profile_revision || 0),
                options: enabled ? cleanOptions : (current ? parse(current.options_json, {}) : cleanOptions),
                nextRunAt: enabled ? now + delay : Number(current?.next_run_at || 0),
            };
            if (current) {
                this.database.prepare(`UPDATE multihog_world_schedules SET revision = ?, enabled = ?, advance_minutes = ?,
                    interval_ms = ?, profile_id = ?, profile_revision = ?, options_json = ?, next_run_at = ?, mutation_id = ?, updated_at = ?
                    WHERE world_id = ?`).run(currentRevision + 1, next.enabled, next.advanceMinutes, next.intervalMs,
                    next.profileId, next.profileRevision, json(next.options), next.nextRunAt, mutationId, now, id);
            } else {
                this.database.prepare(`INSERT INTO multihog_world_schedules(
                    world_id, revision, enabled, advance_minutes, interval_ms, profile_id, profile_revision,
                    options_json, next_run_at, mutation_id, updated_at
                ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, next.enabled, next.advanceMinutes, next.intervalMs,
                    next.profileId, next.profileRevision, json(next.options), next.nextRunAt, mutationId, now);
            }
            return scheduleView(this.database.prepare('SELECT * FROM multihog_world_schedules WHERE world_id = ?').get(id));
        });
    }

    /** Claim one durable world job. Leases are renewable and expire without touching chats. */
    claimNextJob(worldId, { jobId = null } = {}) {
        const id = requiredWorldId(worldId), now = Date.now();
        const target = jobId ? ' AND id = ?' : '';
        const params = jobId ? [id, String(jobId), now, now] : [id, now, now];
        const candidate = this.database.prepare(`SELECT id, attempt_count FROM multihog_world_generation_jobs
            WHERE world_id = ?${target} AND (status = 'queued' OR (status = 'waiting_retry' AND next_attempt_at <= ?)
                OR (status = 'running' AND lease_expires_at <= ?)) ORDER BY created_at LIMIT 1`).get(...params);
        if (!candidate) return null;
        if (Number(candidate.attempt_count) >= 4) {
            const error = { code: 'WORLD_SIMULATION_RETRY_EXHAUSTED',
                message: 'The independent world tick exhausted its bounded recovery attempts.' };
            this.#mutation(`world-claim-exhausted:${candidate.id}:4`,
                { action: 'world.simulation.claim.exhausted', jobId: candidate.id, attempt: 4 }, () => {
                    const job = this.database.prepare('SELECT * FROM multihog_world_generation_jobs WHERE id = ?').get(candidate.id);
                    const eligible = job && (job.status === 'queued'
                        || (job.status === 'waiting_retry' && Number(job.next_attempt_at || 0) <= now)
                        || (job.status === 'running' && Number(job.lease_expires_at || 0) <= now));
                    if (!eligible) return null;
                    const failedAt = Date.now(), worldId = job.world_id;
                    this.database.prepare(`UPDATE multihog_world_generation_jobs SET status = 'failed', error_json = ?,
                        lease_token = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?, completed_at = ?
                        WHERE id = ?`).run(json(error), failedAt, failedAt, job.id);
                    this.database.prepare(`UPDATE multihog_world_generation_runs SET status = 'failed', error_json = ?, updated_at = ?
                        WHERE id = ?`).run(json(error), failedAt, job.run_id);
                    this.database.prepare('UPDATE multihog_world_simulations SET status = \'failed\', updated_at = ? WHERE id = ?')
                        .run(failedAt, worldId);
                    disableScheduleForJob(this.database, job, failedAt);
                    return { failed: true, jobId: job.id, runId: job.run_id };
                });
            return null;
        }
        const attempt = Number(candidate.attempt_count) + 1;
        const leaseToken = crypto.randomUUID();
        // A lease is a capability, not a replayable response. A fresh internal
        // mutation ID forces the transaction's eligibility recheck instead of
        // returning the first caller's lease to a stale concurrent claimant.
        const result = this.#mutation(`world-claim:${candidate.id}:${attempt}:${crypto.randomUUID()}`,
            { action: 'world.simulation.claim', jobId: candidate.id, attempt }, () => {
                const job = this.database.prepare('SELECT * FROM multihog_world_generation_jobs WHERE id = ?').get(candidate.id);
                if (!job || job.world_id !== id || Number(job.attempt_count) + 1 !== attempt) return null;
                const eligible = job.status === 'queued' || (job.status === 'waiting_retry' && Number(job.next_attempt_at || 0) <= now)
                    || (job.status === 'running' && Number(job.lease_expires_at || 0) <= now);
                if (!eligible) return null;
                this.database.prepare(`UPDATE multihog_world_generation_jobs SET status = 'running', attempt_count = ?,
                    lease_token = ?, lease_expires_at = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?`)
                    .run(attempt, leaseToken, now + 180000, now, job.id);
                this.database.prepare('UPDATE multihog_world_generation_runs SET status = \'streaming\', updated_at = ? WHERE id = ?').run(now, job.run_id);
                pinForum(this.database, id, job.id);
                return { id: job.id, runId: job.run_id, leaseToken, attempt };
            });
        if (!result) return null;
        const row = this.database.prepare('SELECT * FROM multihog_world_generation_jobs WHERE id = ?').get(result.id);
        return { ...jobView(row, id), leaseToken: result.leaseToken, attempts: result.attempt };
    }

    renewJobLease({ jobId, leaseToken, leaseMs = 180000 }) {
        const now = Date.now();
        const result = this.database.prepare(`UPDATE multihog_world_generation_jobs SET lease_expires_at = ?, updated_at = ?
            WHERE id = ? AND status = 'running' AND lease_token = ? AND lease_expires_at > ?`)
            .run(now + Math.max(1000, Number(leaseMs) || 180000), now, String(jobId || ''), leaseToken, now);
        if (Number(result.changes) !== 1) throw new MultihogStateError('World simulation job lease is no longer valid.',
            'GENERATION_JOB_LEASE_CONFLICT', 409);
        return { jobId, leaseExpiresAt: now + Math.max(1000, Number(leaseMs) || 180000) };
    }

    recordProviderAccounting() { return null; }

    completeJob({ jobId, leaseToken, output = null, error = null, componentWrites = [], loreWrite = null, loreRepository = this.lore,
        simulationTransit = null, loreChecks = null, forumPasses = null }) {
        const id = String(jobId || '');
        const result = this.#mutation(`world-job-complete:${id}:${leaseToken}`,
            { action: 'world.simulation.complete', jobId: id, leaseToken, output, error,
                ...(loreChecks ? { loreChecks } : {}),
                ...(forumPasses?.length ? { forumPasses } : {}),
                componentWrites, loreWrite: loreWrite ? { operations: loreWrite.operations, expectedScopeRevision: loreWrite.expectedScopeRevision,
                    expectedBookRevisions: loreWrite.expectedBookRevisions } : null }, () => {
                const now = Date.now();
                const job = this.database.prepare('SELECT * FROM multihog_world_generation_jobs WHERE id = ?').get(id);
                if (!job || job.status !== 'running' || job.lease_token !== leaseToken || Number(job.lease_expires_at) <= now) {
                    throw new MultihogStateError('World simulation job lease is no longer valid.', 'GENERATION_JOB_LEASE_CONFLICT', 409);
                }
                const worldId = job.world_id, run = this.database.prepare('SELECT * FROM multihog_world_generation_runs WHERE id = ?').get(job.run_id);
                if (!run) throw new MultihogStateError('World simulation run not found.', 'WORLD_SIMULATION_RUN_NOT_FOUND', 404);
                if (error) {
                    disableScheduleForJob(this.database, job, now);
                    this.database.prepare(`UPDATE multihog_world_generation_jobs SET status = 'failed', error_json = ?, lease_token = NULL,
                    lease_expires_at = NULL, updated_at = ?, completed_at = ? WHERE id = ?`).run(json(error), now, now, id);
                    this.database.prepare('UPDATE multihog_world_generation_runs SET status = \'failed\', error_json = ?, updated_at = ? WHERE id = ?')
                        .run(json(error), now, run.id);
                    this.database.prepare('UPDATE multihog_world_simulations SET status = \'failed\', updated_at = ? WHERE id = ?').run(now, worldId);
                    return runView(this.database, this.database.prepare('SELECT * FROM multihog_world_generation_runs WHERE id = ?').get(run.id));
                }
                // The executor checked at entry, but input may have changed while the provider ran.
                // Recheck under this transaction's write lock before any component or lore mutation.
                assertIndependentInputRevisions(this, runView(this.database, run), job);
                if (loreChecks) {
                    const scopeId = String(parse(run.prompt_snapshot_json, {})?.manualEvolution?.scopeId || worldId);
                    const actual = Number(this.database.prepare('SELECT revision FROM scope_state WHERE scope_id = ?').get(scopeId)?.revision || 0);
                    if (actual !== loreChecks.expectedScopeRevision) {
                        throw new MultihogRevisionConflictError(
                            loreChecks.expectedScopeRevision,
                            actual,
                            `Lore scope "${scopeId}" changed (${loreChecks.expectedScopeRevision} → ${actual}).`,
                        );
                    }
                    for (const [name, expected] of Object.entries(loreChecks.expectedBookRevisions || {})) {
                        const book = this.database.prepare(`SELECT b.revision FROM lorebooks b JOIN scope_books s ON s.lorebook_id = b.id
                            WHERE s.scope_id = ? AND b.name = ? COLLATE NOCASE`).get(scopeId, name);
                        if (!book || Number(book.revision) !== expected) {
                            const actualBookRev = book ? Number(book.revision) : 'missing';
                            throw new MultihogStateError(
                                `Scoped lorebook "${name}" changed (${expected} → ${actualBookRev}).`, 'REVISION_CONFLICT', 409);
                        }
                    }
                }
                const before = (componentWrites.length || loreWrite) ? captureEvolutionLeaves(this.repository, worldId, componentWrites, loreWrite?.operations) : null;
                for (const write of componentWrites) {
                    const actual = this.repository.getComponent('campaign', worldId, write.component).revision;
                    if (actual !== write.expectedRevision) throw new MultihogRevisionConflictError(write.expectedRevision, actual);
                }
                let loreResult = null;
                if (loreWrite) {
                    loreResult = loreRepository.withTransaction(this.database, view => view.commitEntries({
                        scopeId: worldId, chatId: null, mutationId: `world-lore:${id}`, operations: loreWrite.operations,
                        expectedScopeRevision: loreWrite.expectedScopeRevision, expectedBookRevisions: loreWrite.expectedBookRevisions || {},
                        allowIndependentWorld: true,
                    }));
                }
                const componentRevisions = {};
                for (const write of componentWrites) {
                    const committed = this.repository.applyWorldComponentWrite({
                        scope: 'campaign', scopeId: worldId, component: write.component, expectedRevision: write.expectedRevision,
                        operations: write.operations, mutationId: `world-component:${id}:${write.component}`,
                    }, now);
                    componentRevisions[write.component] = committed.revision;
                }
                const after = before ? captureEvolutionLeaves(this.repository, worldId, componentWrites, loreWrite?.operations) : null;
                if (before) {
                    const raw = json({ version: 1, scopeId: before.scopeId, before, after });
                    if (Buffer.byteLength(raw) <= HISTORY_LIMIT) {
                        const compressed = zlib.gzipSync(raw);
                        this.database.prepare(`INSERT INTO multihog_world_evolution_history(
                        id, world_id, run_id, compressed_payload, checksum, raw_bytes, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET compressed_payload = excluded.compressed_payload,
                        checksum = excluded.checksum, raw_bytes = excluded.raw_bytes, run_id = excluded.run_id`).run(
                            id, worldId, run.id, compressed, checksum(raw), Buffer.byteLength(raw), now);
                        this.database.prepare(`DELETE FROM multihog_world_evolution_history WHERE world_id = ? AND id NOT IN (
                        SELECT id FROM multihog_world_evolution_history WHERE world_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 5)`)
                            .run(worldId, worldId);
                    }
                }
                const activity = committedSimulationActivity(simulationTransit, (before?.maps || []).map((map, index) => ({
                    id: map.id, before: map.document, after: after.maps[index]?.document,
                })), id);
                const committedOutput = { ...output, changed: Boolean(componentWrites.length || loreWrite),
                    ...(activity ? { activity } : {}),
                    ...(loreResult ? { affectedIds: loreResult.affectedIds, created: loreResult.created } : {}),
                    ...(Object.keys(componentRevisions).length ? { componentRevisions } : {}) };
                this.database.prepare(`UPDATE multihog_world_generation_jobs SET status = 'succeeded', output_json = ?, error_json = NULL,
                lease_token = NULL, lease_expires_at = NULL, updated_at = ?, completed_at = ? WHERE id = ?`)
                    .run(json(committedOutput), now, now, id);
                if (activity) {
                    const prunedIds = this.database.prepare(`SELECT id FROM multihog_world_generation_jobs
                        WHERE id IN (SELECT id FROM multihog_world_generation_jobs WHERE world_id = ? AND status = 'succeeded'
                            ORDER BY completed_at DESC, rowid DESC LIMIT -1 OFFSET 100)
                        AND json_type(output_json, '$.activity') = 'object'`).all(worldId).map(row => row.id);
                    if (prunedIds.length) {
                        pruneChronicleAccountsForJobs(this.database, 'world', worldId, prunedIds);
                        this.database.prepare(`UPDATE multihog_world_generation_jobs SET output_json = json_remove(output_json, '$.activity')
                            WHERE id IN (SELECT id FROM multihog_world_generation_jobs WHERE world_id = ? AND status = 'succeeded'
                                ORDER BY completed_at DESC, rowid DESC LIMIT -1 OFFSET 100)
                            AND json_type(output_json, '$.activity') = 'object'`).run(worldId);
                    }
                }
                this.database.prepare('UPDATE multihog_world_generation_runs SET status = \'finalized\', updated_at = ?, finalized_at = ? WHERE id = ?')
                    .run(now, now, run.id);
                this.database.prepare('UPDATE multihog_world_simulations SET revision = revision + 1, status = \'ready\', updated_at = ? WHERE id = ?')
                    .run(now, worldId);
                if (forumPasses?.length) commitForumWindow(this.database, { worldId, jobId: id, now, passes: forumPasses });
                return runView(this.database, this.database.prepare('SELECT * FROM multihog_world_generation_runs WHERE id = ?').get(run.id));
            });
        if (forumPasses?.some(pass => pass.contribution.outcome === 'posted')) this.#notifyForum(result.worldId);
        if (loreWrite) {
            try { this.lore.reconcileProjections(); } catch { /* Dirty projections retry without rolling back committed world state. */ }
        }
        return result;
    }

    timeline(worldId, { limit = 50, includePayload = true } = {}) {
        const id = requiredWorldId(worldId);
        worldRow(this.database, id);
        const config = this.repository.getStoredComponent('campaign', id, 'campaign-config');
        const scopeId = String(config?.value?.lorebookScopeId || id);
        const bounded = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
        const runs = this.database.prepare('SELECT * FROM multihog_world_generation_runs WHERE world_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(id, bounded);
        const items = runs.map(row => {
            const history = this.database.prepare(`SELECT id, checksum AS token, raw_bytes, created_at AS createdAt
                FROM multihog_world_evolution_history WHERE run_id = ?`).get(row.id);
            const rawBytes = Number(history?.raw_bytes || 0);
            const include = includePayload === true && rawBytes <= TIMELINE_PAYLOAD_LIMIT;
            const jobRow = this.database.prepare('SELECT id, output_json FROM multihog_world_generation_jobs WHERE run_id = ? ORDER BY created_at LIMIT 1').get(row.id);
            const output = parse(jobRow?.output_json, null);
            let detailed = null;
            if (history && rawBytes <= TIMELINE_PAYLOAD_LIMIT && (include || (output && !output.activity && !output.skipped))) {
                try {
                    detailed = historyPayload(this.database, history.id);
                } catch (error) {
                    if (include || error.code !== 'HISTORY_CORRUPT') throw error;
                }
            }
            const evidenceRevision = output?.activity ? computeEvidenceRevision(output.activity) : '';
            return { id: row.id, runId: row.id, jobId: jobRow?.id || '', worldId: id, scopeId, evidenceRevision,
                status: row.status, createdAt: Number(row.created_at),
                timeLabel: parse(row.prompt_snapshot_json, {})?.manualEvolution?.timeAdvance?.timeLabel || '',
                output,
                activity: output?.activity || legacySimulationActivity(output, detailed),
                history: history ? { id: history.id, token: history.token, rawBytes, createdAt: Number(history.createdAt) } : null,
                ...(history && includePayload === true && !include ? { payloadTruncated: true } : {}),
                payload: include ? detailed : null,
            };
        });
        const chroniclesByTick = readChronicleAccountsForTicks(this.database, {
            ownerKind: 'world',
            ownerId: id,
            scopeId,
            audience: 'author',
            ticks: items.map(item => ({ tickId: item.id, variantId: '', evidenceRevision: item.evidenceRevision })),
        });
        return items.map(item => ({ ...item, chronicles: chroniclesByTick.get(item.id) || [] }));
    }
}

export function createWorldSimulationRuntime(options) {
    return new WorldSimulationRuntime(options);
}
