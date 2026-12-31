/* eslint-env node */
// Headless torture-harness helpers for the Direct (Spectator) mode conflict/stall suite.
//
// Everything here wires REAL production modules together:
//   - AppStateRepository / ChatStateRepository / MultihogRepository on a disposable SQLite root
//   - the real spectator-service functions (getSpectatorStatus, configureSpectator,
//     controlSpectator, requestPilotDecision, commitPilotTurn)
//   - the real GenerationCoordinator with a deterministic scripted provider (offline) or a
//     live OpenAI-compatible endpoint (--live)
//   - the real browser client (public/scripts/multihog/spectator-client.js) through a thin
//     async fetch adapter that returns native Response objects with production-like error JSON
//   - the real createSpectatorController (public/scripts/multihog/spectator-controller.js)
//
// No revision check is faked and no validator is weakened: conflicts are produced by the
// production code paths themselves.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { MultihogStateError } from '../src/multihog/errors.js';
import {
    commitPilotTurn,
    configureSpectator,
    controlSpectator,
    getSpectatorStatus,
    requestPilotDecision,
} from '../src/multihog/spectator-service.js';
import * as spectatorClient from '../public/scripts/multihog/spectator-client.js';
import { createSpectatorController } from '../public/scripts/multihog/spectator-controller.js';

export const VALID_SESSION_STATUSES = Object.freeze([
    'inactive', 'paused', 'running', 'stepping', 'stopping', 'stopped',
]);

const WATCHDOG_PROGRESS_OPS = new Set([
    'decide', 'commit', 'config', 'control:play', 'control:pause',
    'control:resume', 'control:takeover', 'control:disconnect',
]);

export const COMBAT_MEMO = [
    '[CHARACTER]',
    'Aldric (Knight): 24/24 HP',
    'Status: Healthy',
    '[/CHARACTER]',
    '[COMBAT]',
    'Round: 2',
    'Initiative: Aldric 18, Ash Ghoul 12',
    '[/COMBAT]',
    'SENTINEL-OMEGA-7',
].join('\n');

export const PLAYER_BIO = 'A sworn knight who vowed to return the burial sword before dawn. BIO-SENTINEL-9.';

function parseJson(value, fallback = null) {
    if (value == null) return fallback;
    try { return JSON.parse(value); } catch { return fallback; }
}

/** Deterministic LCG so --seed fully controls fuzz ordering. */
export function createSeededRandom(seed) {
    let state = 0;
    for (const byte of Buffer.from(String(seed))) state = (Math.imul(state, 31) + byte) >>> 0;
    state = state || 1;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

export function createGate() {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    return { promise, release, held: true };
}

/**
 * Metrics recorder. Every service/client operation funnels through here so the
 * report can show firstShot vs retries, every 409 with details.reason, and the
 * zombie/stale/duplicate/pause counters.
 */
export function createRecorder(scenario) {
    const recorder = {
        scenario,
        ops: [],
        conflicts: [],
        violations: [],
        notes: [],
        lastProgressAt: Date.now(),
        counters: {
            ops: 0,
            firstShotOps: 0,
            retriedOps: 0,
            conflicts409: 0,
            zombieRunningCount: 0,
            staleCommitCount: 0,
            duplicateTurnCount: 0,
            pauseConflictCount: 0,
            maxRecoveryMs: 0,
            // Short aliases keep the human-readable report compact.
            zombie: 0,
            stale: 0,
            duplicate: 0,
            pause: 0,
            takeover: 0,
            barrierFailed: 0,
            staleByReason: {},
        },
        recordOp(op) {
            // Status/jobs polling is liveness of the observer, not progress of
            // the simulation. Only real control/decision/commit activity (or an
            // explicit provider event) may keep the watchdog alive.
            if (op.progress === true || (op.progress === undefined && WATCHDOG_PROGRESS_OPS.has(op.op))) {
                recorder.lastProgressAt = Date.now();
            }
            const normalized = {
                ...op,
                endpoint: op.endpoint || op.op,
                status: Number(op.status || 0),
                injectionSeam: op.injectionSeam || op.seam || null,
                recovery: op.recovery || null,
            };
            recorder.ops.push(normalized);
            recorder.counters.ops++;
            if (normalized.retried) recorder.counters.retriedOps++;
            else recorder.counters.firstShotOps++;
            if (normalized.recoveryMs > recorder.counters.maxRecoveryMs) {
                recorder.counters.maxRecoveryMs = Number(normalized.recoveryMs);
            }
            if (normalized.status === 409) {
                recorder.counters.conflicts409++;
                recorder.conflicts.push({
                    scenario: recorder.scenario,
                    op: normalized.op,
                    endpoint: normalized.endpoint,
                    status: normalized.status,
                    httpStatus: normalized.status,
                    code: normalized.code || null,
                    reason: normalized.reason || normalized.details?.reason || null,
                    details: normalized.details || null,
                    injectionSeam: normalized.injectionSeam,
                    recovery: normalized.recovery,
                    retried: Boolean(normalized.retried),
                    ms: normalized.ms || 0,
                });
                if (normalized.code === 'SPECTATOR_STALE_DECISION') {
                    recorder.counters.stale++;
                    const reason = normalized.reason || 'unknown';
                    recorder.counters.staleByReason[reason] = (recorder.counters.staleByReason[reason] || 0) + 1;
                }
                if (normalized.op === 'control:pause' && !normalized.ok) recorder.counters.pauseConflictCount++;
            }
            if (normalized.op === 'control:pause' || normalized.op === 'control:disconnect') recorder.counters.pause++;
            if (normalized.op === 'control:takeover') recorder.counters.takeover++;
            return normalized;
        },
        violation(message, context) {
            recorder.violations.push({ scenario: recorder.scenario, message, context: context || null });
        },
        note(message) {
            recorder.notes.push(message);
        },
    };
    return recorder;
}

/**
 * Wrap a direct service call with the same recording the fetch adapter performs,
 * so service-level and client-level operations appear identically in the report.
 */
export async function recordedCall(recorder, op, fn, {
    retried = false, endpoint = null, injectionSeam = null, recovery = null, recoveryMs = 0,
} = {}) {
    const started = performance.now();
    const descriptor = typeof op === 'string' ? { op } : op;
    try {
        const result = await fn();
        recorder.recordOp({
            ...descriptor,
            retried,
            ok: true,
            endpoint: endpoint || descriptor.endpoint || descriptor.op,
            status: descriptor.status || (descriptor.op === 'decide' ? 202 : 200),
            code: null,
            reason: null,
            injectionSeam,
            recovery,
            recoveryMs,
            ms: Math.round(performance.now() - started),
        });
        return result;
    } catch (error) {
        recorder.recordOp({
            ...descriptor,
            retried,
            ok: false,
            endpoint: endpoint || descriptor.endpoint || descriptor.op,
            status: Number(error?.status || 500),
            code: error?.code || null,
            reason: error?.details?.reason || null,
            details: error?.details || null,
            injectionSeam,
            recovery,
            recoveryMs,
            ms: Math.round(performance.now() - started),
        });
        throw error;
    }
}

export function markConflictRecovery(recorder, conflict, recovery, started = performance.now()) {
    if (!conflict) return;
    const recoveryMs = Math.max(0, Math.round(performance.now() - started));
    conflict.recovery = recovery;
    conflict.recoveryMs = recoveryMs;
    const op = recorder.ops.find(item => item.op === conflict.op && item.status === conflict.status
        && item.code === conflict.code && !item.recovery);
    if (op) {
        op.recovery = recovery;
        op.recoveryMs = recoveryMs;
    }
    recorder.counters.maxRecoveryMs = Math.max(recorder.counters.maxRecoveryMs, recoveryMs);
}

/**
 * Deterministic scripted provider. Behavior knobs:
 *   pilot:     string | (callIndex, request) => string   pilot reply text (Thought:/Action: format)
 *   narrator:  string | (callIndex, request) => string   narrator reply text
 *   holdPilot / holdNarrator: gate object from createGate(); dispatch awaits gate.promise
 *   failPilot / failNarrator: Error | (callIndex) => Error; thrown before any yield
 *   onDispatch(request, record): observation hook
 * Other purposes (post-turn agents) complete with an empty done event, which the
 * production executors treat as a cadence no-op when the features are disabled.
 */
export function createScriptedProvider(behavior = {}) {
    const calls = [];
    const transcript = [];
    const provider = {
        calls,
        transcript,
        behavior,
        async* dispatch(request) {
            const record = {
                purpose: request.purpose,
                runId: request.runId || null,
                jobId: request.jobId || null,
                messageCount: request.messages?.length || 0,
                at: Date.now(),
            };
            calls.push(record);
            const entry = {
                purpose: request.purpose,
                runId: request.runId || null,
                jobId: request.jobId || null,
                messages: request.messages || [],
                tools: request.tools || [],
                events: [],
            };
            transcript.push(entry);
            const emit = event => {
                entry.events.push(event);
                behavior.onEvent?.(event, entry);
                return event;
            };
            behavior.onDispatch?.(request, record);
            const latency = typeof behavior.latencyMs === 'object' && behavior.latencyMs !== null
                ? behavior.latencyMs[request.purpose] : behavior.latencyMs;
            if (Number(latency) > 0) await delay(Number(latency));
            const index = calls.filter(call => call.purpose === request.purpose).length;
            const gate = behavior.holds?.[request.purpose]
                || (request.purpose === 'Spectator Pilot' ? behavior.holdPilot : null)
                || (request.purpose === 'narrator' ? behavior.holdNarrator : null);
            if (gate) await gate.promise;
            const failure = behavior.failPurposes?.[request.purpose]
                ?? (request.purpose === 'Spectator Pilot' ? behavior.failPilot : null)
                ?? (request.purpose === 'narrator' ? behavior.failNarrator : null);
            if (failure) {
                throw typeof failure === 'function' ? failure(index, request) : failure;
            }
            const purposeOutput = behavior.outputs?.[request.purpose] ?? behavior.purposeOutputs?.[request.purpose];
            if (purposeOutput !== undefined) {
                const text = typeof purposeOutput === 'function' ? purposeOutput(index, request) : purposeOutput;
                if (text) yield emit({ type: 'delta', text });
                yield emit({ type: 'done', finishReason: 'stop' });
                return;
            }
            if (request.purpose === 'Spectator Pilot') {
                const text = typeof behavior.pilot === 'function'
                    ? behavior.pilot(index, request)
                    : (behavior.pilot || `Thought: I should press on, move ${index}.\nAction: I advance cautiously into the nave, move ${index}.`);
                if (text) yield emit({ type: 'delta', text });
                yield emit({ type: 'done', finishReason: 'stop' });
                return;
            }
            if (request.purpose === 'narrator') {
                const text = typeof behavior.narrator === 'function'
                    ? behavior.narrator(index, request)
                    : (behavior.narrator || 'Cold ash swirls across the nave. Somewhere below, stone grinds on stone.');
                if (text) yield emit({ type: 'delta', text });
                yield emit({ type: 'done', finishReason: 'stop' });
                return;
            }
            yield emit({ type: 'done', finishReason: 'stop' });
        },
    };
    return provider;
}

/**
 * Create the full real stack on a disposable SQLite root.
 * options.providerBehavior feeds createScriptedProvider (offline mode).
 * options.provider overrides the provider entirely (live mode).
 */
export function createFixture({
    seed = 42, providerBehavior = {}, provider = null, profileSpec = null, coordinatorOptions = {},
    root: existingRoot = null, chatId: existingChatId = null, profileId: existingProfileId = null, initialize = true,
} = {}) {
    const root = existingRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'spectator-conflicts-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));

    const app = new AppStateRepository(directories.root);
    const lore = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
    const chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
    const state = new MultihogRepository(directories.root);

    const chat = initialize ? chats.createChat({
        kind: 'character',
        ownerKey: 'narrator',
        name: 'Cathedral Expedition',
        mutationId: `create-chat-${seed}`,
        messages: [{
            is_user: false,
            name: 'Narrator',
            mes: 'Rain lashes the steps of the Cathedral of Ash. Inside, the healer coughs softly beside the lantern.',
        }],
    }) : chats.getChat(existingChatId);
    const chatId = chat.chatId;

    const profile = initialize ? state.saveGenerationProfile({
        name: profileSpec?.name || 'Spectator Conflicts Model',
        provider: profileSpec?.provider || 'openrouter',
        config: profileSpec?.config || { model: 'test/pilot' },
        secretRefs: profileSpec?.secretRefs || { apiKey: 'api_key_openrouter' },
        expectedRevision: 0,
        mutationId: `create-profile-${seed}`,
    }) : state.listGenerationProfiles().find(candidate => candidate.id === existingProfileId);
    if (!profile) throw new Error('The disposable fixture profile could not be reopened.');

    function setComponent(component, key, value) {
        const scope = component === 'global-config' ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : chatId;
        state.commitComponent({
            scope,
            scopeId,
            component,
            expectedRevision: state.getComponent(scope, scopeId, component).revision,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: key, value }],
        });
    }
    if (initialize) {
        setComponent('tracker', 'playerCharacter', { name: 'Aldric', bio: PLAYER_BIO });
        setComponent('tracker', 'currentMemo', COMBAT_MEMO);
        setComponent('global-config', 'enabled', false);
        setComponent('global-config', 'routerEnabled', false);
    }

    const scriptedProvider = provider || createScriptedProvider(providerBehavior);
    let coordinator = new GenerationCoordinator(state, {
        chats,
        lore,
        directories,
        provider: scriptedProvider,
        readSecret: () => 'fixture-secret',
        pollIntervalMs: 25,
        ...coordinatorOptions,
    });
    // Keep the real finalize method and add only an observation/fault seam after
    // its committed return. Hooks are synchronous, like the production method.
    const originalFinalize = chats.finalizeGeneration;
    chats.finalizeGeneration = function finalizeWithHarnessHook(...args) {
        const result = originalFinalize.apply(this, args);
        providerBehavior.afterFinalize?.({ chats, state, args, result });
        return result;
    };

    const fixture = {
        root,
        directories,
        app,
        lore,
        chats,
        state,
        database: state.database,
        chatId,
        profile,
        provider: scriptedProvider,
        providerBehavior,
        coordinator,
        coordinatorOptions,
        seed,
        setComponent,
        seat(controllerId = 'tab-a') {
            return { database: state.database, repository: state, chats, coordinator, chatId, controllerId };
        },
        liveChat() {
            return chats.getChat(chatId);
        },
        revisions() {
            return {
                expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
                expectedCampaignRevision: state.getComponent('campaign', chatId, 'campaign-config').revision,
                expectedTrackerRevision: state.getComponent('campaign', chatId, 'tracker').revision,
            };
        },
        status(controllerId = 'tab-a') {
            return getSpectatorStatus({ database: state.database, repository: state, chatId, controllerId });
        },
        /** Drain the coordinator, then reconcile the session row through a real status read. */
        async settle(controllerId = 'tab-a') {
            await coordinator.waitForIdle();
            return fixture.status(controllerId).session;
        },
        trackerValue() {
            return state.getComponent('campaign', chatId, 'tracker').value || {};
        },
        restartCoordinator({ start = false } = {}) {
            coordinator.stop();
            coordinator = new GenerationCoordinator(state, {
                chats,
                lore,
                directories,
                provider: scriptedProvider,
                readSecret: () => 'fixture-secret',
                pollIntervalMs: 25,
                ...coordinatorOptions,
            });
            fixture.coordinator = coordinator;
            if (start) coordinator.start();
            return coordinator;
        },
        close({ removeRoot = true } = {}) {
            try { coordinator.stop(); } catch { /* already stopped */ }
            try { state.close(); } catch { /* already closed */ }
            try { chats.close(); } catch { /* already closed */ }
            try { lore.close(); } catch { /* already closed */ }
            try { app.close(); } catch { /* already closed */ }
            if (removeRoot) fs.rmSync(root, { recursive: true, force: true });
        },
    };
    return fixture;
}

/** Reopen the same disposable root after a simulated server process crash. */
export function reopenFixture(fixture) {
    const options = {
        seed: fixture.seed,
        root: fixture.root,
        chatId: fixture.chatId,
        profileId: fixture.profile.id,
        initialize: false,
        provider: fixture.provider,
        providerBehavior: fixture.providerBehavior,
        coordinatorOptions: fixture.coordinatorOptions,
    };
    fixture.close({ removeRoot: false });
    return createFixture(options);
}

/** Age durable leases to model the timeout elapsed while a server was down. */
export function expireFixtureLeases(fixture) {
    for (const table of ['multihog_generation_jobs', 'multihog_utility_runs', 'multihog_image_jobs']) {
        fixture.database.prepare(`UPDATE ${table} SET lease_expires_at = 0 WHERE status = 'running'`).run();
    }
}

function jsonResponse(status, body) {
    return new Response(JSON.stringify(body === undefined ? null : body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

/**
 * Thin async fetch adapter. Routes the spectator HTTP surface to the REAL service
 * functions and returns native Response objects. Error bodies mirror
 * src/endpoints/multihog.js sendError exactly: { error, code, details } with
 * details omitted and the message replaced for status >= 500.
 */
export function createHarnessFetch(fixture, recorder, {
    scenario = recorder?.scenario || 'unknown', injectionSeam = null, recovery = null,
} = {}) {
    const routeOp = (pathname, body) => {
        if (pathname === '/api/multihog/spectator/status') return 'status';
        if (pathname === '/api/multihog/spectator/config') return 'config';
        if (pathname === '/api/multihog/spectator/control') return `control:${body?.action || '?'}`;
        if (pathname === '/api/multihog/spectator/decide') return 'decide';
        if (pathname === '/api/multihog/spectator/commit-turn') return 'commit';
        if (pathname === '/api/multihog/jobs/status') return 'jobs';
        return pathname;
    };
    return async function harnessFetch(url, init = {}) {
        const target = new URL(url, 'http://localhost/');
        const pathname = target.pathname;
        if (pathname === '/csrf-token') {
            return jsonResponse(200, { token: 'spectator-conflicts-harness' });
        }
        let body = {};
        if (typeof init.body === 'string' && init.body) {
            try { body = JSON.parse(init.body); } catch { body = {}; }
        }
        const op = routeOp(pathname, body);
        const seam = typeof injectionSeam === 'function' ? injectionSeam(pathname, body) : injectionSeam;
        const started = performance.now();
        let response;
        try {
            const seat = { database: fixture.database, repository: fixture.state, coordinator: fixture.coordinator, chats: fixture.chats };
            if (pathname === '/api/multihog/spectator/status') {
                response = jsonResponse(200, getSpectatorStatus({
                    database: fixture.database,
                    repository: fixture.state,
                    chatId: String(target.searchParams.get('chatId') || ''),
                    controllerId: target.searchParams.get('controllerId') || null,
                }));
            } else if (pathname === '/api/multihog/spectator/config') {
                response = jsonResponse(200, configureSpectator({
                    ...seat,
                    chatId: body.chatId,
                    expectedSessionRevision: body.expectedSessionRevision,
                    preset: body.preset,
                    objective: body.objective,
                    orders: body.orders,
                    turnLimit: body.turnLimit,
                    delayMs: body.delayMs,
                    controllerId: body.controllerId,
                }));
            } else if (pathname === '/api/multihog/spectator/control') {
                response = jsonResponse(200, controlSpectator({
                    ...seat,
                    chatId: body.chatId,
                    action: body.action,
                    controllerId: body.controllerId,
                    expectedSessionRevision: body.expectedSessionRevision,
                    expectedChatRevision: body.expectedChatRevision,
                    loadToken: body.loadToken,
                    takeControl: body.takeControl === true,
                }));
            } else if (pathname === '/api/multihog/spectator/decide') {
                response = jsonResponse(202, requestPilotDecision({
                    ...seat,
                    chatId: body.chatId,
                    controllerId: body.controllerId,
                    authorityEpoch: body.authorityEpoch,
                    expectedSessionRevision: body.expectedSessionRevision,
                    expectedOrdersRevision: body.expectedOrdersRevision,
                    expectedChatRevision: body.expectedChatRevision,
                    loadToken: body.loadToken,
                    profileId: body.profileId,
                    expectedProfileRevision: body.expectedProfileRevision,
                    expectedGlobalRevision: body.expectedGlobalRevision,
                    expectedCampaignRevision: body.expectedCampaignRevision,
                    expectedTrackerRevision: body.expectedTrackerRevision,
                    mutationId: body.mutationId,
                }));
            } else if (pathname === '/api/multihog/spectator/commit-turn') {
                response = jsonResponse(200, commitPilotTurn({
                    database: fixture.database,
                    repository: fixture.state,
                    chats: fixture.chats,
                    chatId: body.chatId,
                    controllerId: body.controllerId,
                    authorityEpoch: body.authorityEpoch,
                    pilotRunId: body.pilotRunId,
                    loadToken: body.loadToken,
                    profileId: body.profileId,
                    agentProfileIds: body.agentProfileIds || {},
                    mapDistanceMode: body.mapDistanceMode,
                    combatPrefetch: body.combatPrefetch,
                }));
            } else if (pathname === '/api/multihog/jobs/status') {
                response = jsonResponse(200, fixture.state.getJobsStatus({
                    chatId: target.searchParams.get('chatId') || undefined,
                }));
            } else {
                response = jsonResponse(404, { error: 'Not found.', code: 'NOT_FOUND' });
            }
        } catch (error) {
            // Mirror sendError in src/endpoints/multihog.js.
            let status = error instanceof MultihogStateError ? error.status : Number(error?.status || 0);
            let code = error.code || 'MULTIHOG_ERROR';
            let message = error.message;
            if (!status && error instanceof TypeError) {
                status = 400;
                code = 'INVALID_REQUEST';
            } else if (!status) {
                status = 500;
            }
            if (status >= 500) {
                code = 'MULTIHOG_ERROR';
                message = 'Internal server error';
            }
            response = jsonResponse(status, {
                error: message,
                code,
                details: status >= 500 ? undefined : error.details,
            });
        }
        const recoveryOutcome = typeof recovery === 'function' ? recovery(pathname, body, response) : recovery;
        if (recorder) {
            let parsed = null;
            try { parsed = await response.clone().json(); } catch { parsed = null; }
            recorder.recordOp({
                op,
                endpoint: pathname,
                retried: false,
                ok: response.ok,
                status: response.status,
                code: parsed?.code || null,
                reason: parsed?.details?.reason || null,
                details: parsed?.details || null,
                injectionSeam: seam,
                recovery: recoveryOutcome,
                ms: Math.round(performance.now() - started),
                via: 'fetch-adapter',
                scenario,
            });
        }
        return response;
    };
}

/** Real browser client (spectator-client.js) bound to the harness fetch adapter. */
export function createHarnessClient(fetchImpl) {
    return {
        getSpectatorStatus: (chatId, options = {}) => spectatorClient.getSpectatorStatus(chatId, { ...options, fetchImpl }),
        configureSpectator: (body, options = {}) => spectatorClient.configureSpectator(body, { ...options, fetchImpl }),
        controlSpectator: (body, options = {}) => spectatorClient.controlSpectator(body, { ...options, fetchImpl }),
        requestSpectatorDecision: (body, options = {}) => spectatorClient.requestSpectatorDecision(body, { ...options, fetchImpl }),
        commitSpectatorTurn: (body, options = {}) => spectatorClient.commitSpectatorTurn(body, { ...options, fetchImpl }),
        sendSpectatorDisconnectBeacon: (body, options = {}) => spectatorClient.sendSpectatorDisconnectBeacon(body, { ...options, fetchImpl }),
    };
}

function createMemoryStorage(tabId) {
    const map = new Map();
    if (tabId) map.set('multihog_spectator_tab_id', tabId);
    return {
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => { map.set(key, String(value)); },
        removeItem: key => { map.delete(key); },
        map,
    };
}

/**
 * Wire the REAL createSpectatorController headlessly:
 * real client (through the fetch adapter), real identity read from ChatStateRepository,
 * in-memory sessionStorage pinned to a deterministic controllerId.
 * options.identityOverride simulates unloaded/loading chat states.
 */
export function createHarnessController(fixture, fetchImpl, {
    controllerId,
    identityOverride = null,
    waitLoadedChat = null,
    readState = null,
    refreshState = async () => {},
    flushState = async () => {},
    resolvePilotProfile = null,
    resolveTurnProfiles = null,
    observeGeneration = async () => {},
    getJobsStatus = null,
    isSmoothStreaming = () => false,
    client: clientOverride = null,
    pollMs = 25,
    timers = globalThis,
    doc = null,
    onChange = null,
} = {}) {
    const storage = createMemoryStorage(controllerId);
    const client = clientOverride || createHarnessClient(fetchImpl);
    const controller = createSpectatorController({
        client,
        getIdentity: () => {
            if (identityOverride) return identityOverride();
            const live = fixture.chats.getChat(fixture.chatId);
            return {
                state: 'loaded',
                chatId: fixture.chatId,
                name: live.name,
                revision: live.revision,
                loadToken: live.loadToken,
                conflict: null,
            };
        },
        getViewSignal: () => new AbortController().signal,
        waitLoadedChat,
        readState: readState || (() => ({
            globalRevision: fixture.state.getComponent('global', 'current', 'global-config').revision,
            campaignRevision: fixture.state.getComponent('campaign', fixture.chatId, 'campaign-config').revision,
            trackerRevision: fixture.state.getComponent('campaign', fixture.chatId, 'tracker').revision,
        })),
        refreshState,
        flushState,
        resolvePilotProfile: resolvePilotProfile || (async () => ({ id: fixture.profile.id, revision: fixture.profile.revision })),
        resolveTurnProfiles: resolveTurnProfiles || (async () => ({ profileId: fixture.profile.id, agentProfileIds: {} })),
        observeGeneration,
        getJobsStatus: getJobsStatus || (async chatId => fixture.state.getJobsStatus({ chatId })),
        isSmoothStreaming,
        doc,
        storage,
        pollMs,
        timers,
        view: { onChange },
    });
    return { controller, storage, client };
}

/** Poll a controller snapshot until predicate(state) holds or the deadline passes. */
export async function waitForController(controller, predicate, { timeoutMs = 15000, intervalMs = 25, label = 'condition' } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const state = controller.getState();
        if (predicate(state)) return state;
        await delay(intervalMs);
    }
    throw new Error(`Timed out waiting for controller ${label}`);
}

/**
 * Inspect the final durable state and detect zombies/duplicates.
 * zombie: session row references a pilot/generation run that is missing or terminal
 *         while the session still claims it is active (checked after reconcile).
 * duplicate: two chat messages sharing a message_id or spectator pilotRunId, or two
 *         generation runs sharing a mutation_id.
 */
export function inspectDatabase(fixture) {
    const database = fixture.database;
    const chatId = fixture.chatId;
    const sessionRow = database.prepare('SELECT * FROM multihog_spectator_sessions WHERE chat_id = ?').get(chatId) || null;
    const chatRow = database.prepare('SELECT id, revision, deleted_at FROM chats WHERE id = ?').get(chatId) || null;
    const messages = fixture.chats.getChat(chatId)?.messages || [];
    const generationRuns = database.prepare(
        `SELECT id, status, mutation_id, user_message_id, assistant_message_id, input_revisions_json, created_at
        FROM multihog_generation_runs WHERE chat_id = ? ORDER BY created_at, rowid`,
    ).all(chatId);
    const utilityRuns = database.prepare(
        `SELECT id, status, caller_id, purpose, mutation_id, input_revisions_json, output_json
        FROM multihog_utility_runs WHERE chat_id = ? ORDER BY created_at, rowid`,
    ).all(chatId);
    const imageJobs = database.prepare(
        `SELECT id, status, mutation_id, request_json, output_json, error_json, revision, attempt_count
        FROM multihog_image_jobs WHERE chat_id = ? ORDER BY created_at, rowid`,
    ).all(chatId);
    const componentRows = database.prepare(
        `SELECT component_name, revision, payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? ORDER BY component_name`,
    ).all(chatId);
    const jobs = fixture.state.getJobsStatus({ chatId });

    const zombies = [];
    if (sessionRow) {
        if (sessionRow.active_pilot_run_id) {
            const run = utilityRuns.find(run => run.id === sessionRow.active_pilot_run_id);
            if (!run) zombies.push({ kind: 'pilot-missing', runId: sessionRow.active_pilot_run_id });
            else if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
                zombies.push({ kind: 'pilot-terminal', runId: run.id, status: run.status });
            }
        }
        if (sessionRow.active_generation_run_id) {
            const run = generationRuns.find(run => run.id === sessionRow.active_generation_run_id);
            if (!run) zombies.push({ kind: 'generation-missing', runId: sessionRow.active_generation_run_id });
            else if (['finalized', 'failed', 'aborted', 'barrier_failed'].includes(run.status)) {
                zombies.push({ kind: 'generation-terminal', runId: run.id, status: run.status });
            }
        }
    }

    const duplicates = [];
    const seenMessageIds = new Map();
    const seenPilotRunIds = new Map();
    for (const message of messages) {
        const id = message.message_id || message.id;
        if (id) {
            if (seenMessageIds.has(id)) duplicates.push({ kind: 'message-id', id });
            seenMessageIds.set(id, true);
        }
        const pilotRunId = message.extra?.spectator?.pilotRunId;
        if (pilotRunId) {
            if (seenPilotRunIds.has(pilotRunId)) duplicates.push({ kind: 'pilot-run-message', pilotRunId });
            seenPilotRunIds.set(pilotRunId, true);
        }
    }
    const seenMutations = new Map();
    for (const run of generationRuns) {
        if (!run.mutation_id) continue;
        if (seenMutations.has(run.mutation_id)) duplicates.push({ kind: 'generation-mutation', mutationId: run.mutation_id });
        seenMutations.set(run.mutation_id, true);
    }

    const spectatorMessages = messages.filter(message => message.extra?.spectator?.authoredBy === 'spectator');

    return {
        session: sessionRow ? {
            revision: Number(sessionRow.revision),
            status: sessionRow.status,
            pendingStopTarget: sessionRow.pending_stop_target || null,
            preset: sessionRow.preset,
            ordersRevision: Number(sessionRow.orders_revision),
            turnsCompleted: Number(sessionRow.turns_completed),
            controllerId: sessionRow.controller_id || null,
            authorityEpoch: Number(sessionRow.authority_epoch),
            activePilotRunId: sessionRow.active_pilot_run_id || null,
            activeGenerationRunId: sessionRow.active_generation_run_id || null,
            pendingSubmission: sessionRow.pending_submission_json ? JSON.parse(sessionRow.pending_submission_json) : null,
            stopReason: sessionRow.stop_reason_json ? JSON.parse(sessionRow.stop_reason_json) : null,
            lastActionText: sessionRow.last_action_text || '',
        } : null,
        chat: chatRow ? { revision: Number(chatRow.revision), deleted: chatRow.deleted_at !== null } : null,
        messageCount: messages.length,
        spectatorMessageCount: spectatorMessages.length,
        messages: messages.map(message => ({
            id: message.message_id || message.id,
            isUser: Boolean(message.is_user),
            text: message.mes || '',
            spectator: message.extra?.spectator || null,
        })),
        generationRuns: generationRuns.map(run => ({
            id: run.id,
            status: run.status,
            mutationId: run.mutation_id,
            userMessageId: run.user_message_id || null,
            assistantMessageId: run.assistant_message_id || null,
            inputRevisions: parseJson(run.input_revisions_json, {}),
            createdAt: Number(run.created_at),
        })),
        utilityRuns: utilityRuns.map(run => ({
            id: run.id,
            status: run.status,
            callerId: run.caller_id,
            purpose: run.purpose,
            mutationId: run.mutation_id,
            inputRevisions: parseJson(run.input_revisions_json, {}),
            output: parseJson(run.output_json, null),
        })),
        imageJobs: imageJobs.map(job => ({
            id: job.id,
            status: job.status,
            mutationId: job.mutation_id,
            revision: Number(job.revision),
            attempts: Number(job.attempt_count),
            request: parseJson(job.request_json, {}),
            output: parseJson(job.output_json, null),
            error: parseJson(job.error_json, null),
        })),
        components: Object.fromEntries(componentRows.map(row => [row.component_name, {
            revision: Number(row.revision), value: parseJson(row.payload, {}),
        }])),
        jobs: {
            generationReady: jobs.generationReady,
            failed: jobs.failed.map(job => ({ kind: job.kind, status: job.status })),
            requiredPending: jobs.requiredPending,
        },
        zombies,
        duplicates,
    };
}

/**
 * Invariant checks run after every chaos operation and at scenario end.
 * Returns an array of violation strings (also recorded by the caller).
 */
export function checkInvariants(fixture, inspect, { lastChatRevision = 0, lastSessionRevision = 0 } = {}) {
    const violations = [];
    const session = inspect.session;
    if (session) {
        if (!VALID_SESSION_STATUSES.includes(session.status)) {
            violations.push(`invalid session status ${JSON.stringify(session.status)}`);
        }
        if (!(session.revision > 0)) violations.push(`session revision must be positive, got ${session.revision}`);
        if (session.revision < lastSessionRevision) {
            violations.push(`session revision regressed ${lastSessionRevision} -> ${session.revision}`);
        }
        if (!(session.authorityEpoch > 0)) violations.push(`authority epoch must be positive, got ${session.authorityEpoch}`);
        // turns_completed counts turns in the current control run and resets when play
        // starts from inactive; chat history persists. It may never exceed the number of
        // spectator-authored messages that actually exist.
        if (session.turnsCompleted > inspect.spectatorMessageCount) {
            violations.push(`turns_completed ${session.turnsCompleted} exceeds spectator-authored messages ${inspect.spectatorMessageCount}`);
        }
        if (session.status === 'inactive' && session.controllerId) {
            violations.push('inactive session still holds a controller_id');
        }
        if ((session.status === 'running' || session.status === 'stepping') && !session.controllerId) {
            violations.push('active session has no controller');
        }
        if (session.pendingSubmission && !session.activePilotRunId && !session.activeGenerationRunId) {
            violations.push('pending submission has no attached Pilot or generation run');
        }
    }
    for (const message of inspect.messages || []) {
        if (!message.spectator) continue;
        const pilotRunId = message.spectator.pilotRunId;
        const run = (inspect.generationRuns || []).find(candidate => candidate.userMessageId === message.id);
        if (!pilotRunId || !run || run.mutationId !== `spectator-turn:${pilotRunId}`) {
            violations.push(`stale or unmatched spectator commit ${message.id || '(unknown)'}`);
        }
    }
    if (inspect.chat) {
        if (inspect.chat.revision < lastChatRevision) {
            violations.push(`chat revision regressed ${lastChatRevision} -> ${inspect.chat.revision}`);
        }
        if (inspect.chat.deleted) violations.push('chat was deleted during the scenario');
    }
    for (const zombie of inspect.zombies) {
        violations.push(`zombie ${zombie.kind} run ${zombie.runId}${zombie.status ? ` (${zombie.status})` : ''}`);
    }
    for (const duplicate of inspect.duplicates) {
        violations.push(`duplicate ${duplicate.kind} ${duplicate.id || duplicate.pilotRunId || duplicate.mutationId}`);
    }
    return violations;
}

/** Neutralize browser-only globals so the real controller module runs headlessly. */
export function neutralizeBrowserGlobals() {
    const saved = {};
    for (const key of ['EventSource', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', 'location']) {
        saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
        try {
            Object.defineProperty(globalThis, key, { value: undefined, configurable: true, writable: true });
        } catch { /* non-configurable; leave as is */ }
    }
    return () => {
        for (const [key, descriptor] of Object.entries(saved)) {
            try {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else delete globalThis[key];
            } catch { /* best effort */ }
        }
    };
}
