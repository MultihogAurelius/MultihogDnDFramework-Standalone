/* eslint-env node */
// Scenario definitions for the Direct (Spectator) conflict/stall torture suite.
// Imported by test-spectator-conflicts-prompt.js after setConfigFilePath().
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
    COMBAT_MEMO,
    PLAYER_BIO,
    checkInvariants,
    createFixture,
    createGate,
    createHarnessController,
    createHarnessFetch,
    createRecorder,
    createSeededRandom,
    expireFixtureLeases,
    inspectDatabase,
    recordedCall,
    reopenFixture,
    waitForController,
} from './spectator-conflicts-harness.js';
import { beginSummaryCheck } from '../public/scripts/multihog/summaryception-work.js';
import {
    commitPilotTurn,
    configureSpectator,
    controlSpectator,
    getSpectatorStatus,
    requestPilotDecision,
} from '../src/multihog/spectator-service.js';
import { MultihogStateError } from '../src/multihog/errors.js';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

async function waitForPilotRunning(fixture, pilotRunId, { timeoutMs = 10000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const run = fixture.state.getUtilityRun(pilotRunId);
        if (run?.status === 'running') return run;
        if (run && ['succeeded', 'failed', 'cancelled'].includes(run.status)) {
            throw new Error(`Pilot run ${pilotRunId} reached ${run.status} before the mid-pilot window`);
        }
        await delay(5);
    }
    throw new Error(`Timed out waiting for pilot run ${pilotRunId} to be running`);
}

async function waitForNarratorDispatch(fixture, { timeoutMs = 15000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (fixture.provider.calls.some(call => call.purpose === 'narrator')) return;
        fixture.coordinator.runOnce();
        await delay(10);
    }
    throw new Error('Timed out waiting for the narrator dispatch');
}

/** requestPilotDecision with the standard revision contract, recorded. */
function decide(fixture, recorder, session, { controllerId = 'tab-a', tag, retried = false, revisions = null } = {}) {
    const seat = fixture.seat(controllerId);
    const liveChat = fixture.liveChat();
    return recordedCall(recorder, 'decide', () => requestPilotDecision({
        ...seat,
        coordinator: fixture.coordinator,
        authorityEpoch: session.authorityEpoch,
        expectedSessionRevision: session.revision,
        expectedOrdersRevision: session.ordersRevision,
        expectedChatRevision: liveChat.revision,
        loadToken: liveChat.loadToken,
        profileId: fixture.profile.id,
        expectedProfileRevision: fixture.profile.revision,
        mutationId: `decide-${tag}-${crypto.randomUUID()}`,
        ...(revisions || fixture.revisions()),
    }), { retried });
}

/** commitPilotTurn with the standard contract, recorded. */
function commit(fixture, recorder, session, pilotRunId, { controllerId = 'tab-a', retried = false, combatPrefetch = false } = {}) {
    const seat = fixture.seat(controllerId);
    return recordedCall(recorder, 'commit', () => commitPilotTurn({
        ...seat,
        authorityEpoch: session.authorityEpoch,
        pilotRunId,
        loadToken: fixture.liveChat().loadToken,
        profileId: fixture.profile.id,
        combatPrefetch,
    }), { retried });
}

function play(fixture, recorder, { controllerId = 'tab-a', expectedSessionRevision } = {}) {
    const seat = fixture.seat(controllerId);
    const liveChat = fixture.liveChat();
    return recordedCall(recorder, 'control:play', () => controlSpectator({
        ...seat,
        action: 'play',
        expectedChatRevision: liveChat.revision,
        loadToken: liveChat.loadToken,
        ...(expectedSessionRevision === undefined ? {} : { expectedSessionRevision }),
    }));
}

function pause(fixture, recorder, { controllerId = 'tab-a' } = {}) {
    const seat = fixture.seat(controllerId);
    return recordedCall(recorder, 'control:pause', () => controlSpectator({
        ...seat, action: 'pause', expectedSessionRevision: getSpectatorStatus(seat).session.revision,
    }));
}

/** decide -> drain -> commit -> drain, all recorded. */
async function fullTurn(fixture, recorder, { controllerId = 'tab-a', tag, retried = false, combatPrefetch = false } = {}) {
    const seat = fixture.seat(controllerId);
    let session = getSpectatorStatus(seat).session;
    if (session.status !== 'running' && session.status !== 'stepping') {
        session = (await play(fixture, recorder, { controllerId })).session;
    }
    const decided = await decide(fixture, recorder, session, { controllerId, tag, retried });
    await fixture.coordinator.waitForIdle();
    const committed = await commit(fixture, recorder, session, decided.pilotRunId, { controllerId, retried, combatPrefetch });
    await fixture.coordinator.waitForIdle();
    return { decided, committed, session: getSpectatorStatus(seat).session };
}

/** Run fn expecting a production conflict; record a violation when it does not match. */
async function expectConflict(recorder, op, fn, { code, status = 409, reason = null }, { retried = false, injectionSeam = null, recovery = null } = {}) {
    try {
        await recordedCall(recorder, op, fn, { retried, injectionSeam, recovery });
    } catch (error) {
        const problems = [];
        if (code && error?.code !== code) problems.push(`code ${error?.code} != expected ${code}`);
        if (status && Number(error?.status) !== status) problems.push(`status ${error?.status} != expected ${status}`);
        if (reason && error?.details?.reason !== reason) {
            problems.push(`details.reason ${JSON.stringify(error?.details?.reason)} != expected ${JSON.stringify(reason)}`);
        }
        if (problems.length) {
            recorder.violation(`${op}: conflict mismatch (${problems.join('; ')})`, { message: error?.message });
        }
        return error;
    }
    recorder.violation(`${op}: expected conflict ${code} but the call succeeded`);
    return null;
}

function bumpChatMetadata(fixture, recorder, tag) {
    const liveChat = fixture.liveChat();
    return recordedCall(recorder, 'metadata.patch', () => fixture.chats.commitChat({
        chatId: fixture.chatId,
        expectedRevision: liveChat.revision,
        loadToken: liveChat.loadToken,
        mutationId: `meta-${tag}-${crypto.randomUUID()}`,
        operations: [{ type: 'metadata.patch', patch: { bgTimestamp: Date.now() } }],
    }));
}

function bumpComponentSync(fixture, recorder, component, key, value, tag) {
    const scope = component === 'global-config' ? 'global' : 'campaign';
    const scopeId = scope === 'global' ? 'current' : fixture.chatId;
    const before = fixture.state.getComponent(scope, scopeId, component);
    const result = fixture.state.commitComponent({
        scope,
        scopeId,
        component,
        expectedRevision: before.revision,
        mutationId: `${tag}-${crypto.randomUUID()}`,
        operations: [{ type: 'set', path: key, value }],
    });
    recorder.recordOp({
        op: `component:${component}`, endpoint: '/api/multihog/component/commit', ok: true, status: 200,
        injectionSeam: `before spectator decide (${tag})`,
    });
    return result;
}

function bumpVisualSync(fixture, recorder, tag) {
    const live = fixture.liveChat();
    const visual = fixture.state.getStoredComponent('campaign', fixture.chatId, 'visual');
    const result = fixture.state.clearVisualReferences({
        chatId: fixture.chatId,
        expectedChatRevision: live.revision,
        expectedVisualRevision: visual.revision,
        fields: ['customPortraits'],
        mutationId: `${tag}-${crypto.randomUUID()}`,
    });
    recorder.recordOp({
        op: 'component:visual', endpoint: '/api/multihog/visual/references/clear', ok: true, status: 200,
        injectionSeam: 'visual-only negative restraint before spectator decide',
    });
    return result;
}

function recordInvariantViolations(recorder, violations) {
    for (const message of violations) recorder.violation(`invariant: ${message}`);
}

function recordInspectMetrics(recorder, inspect) {
    const staleCommits = (inspect.messages || []).filter(message => {
        if (!message.spectator) return false;
        const run = (inspect.generationRuns || []).find(candidate => candidate.userMessageId === message.id);
        return !message.spectator.pilotRunId || !run || run.mutationId !== `spectator-turn:${message.spectator.pilotRunId}`;
    }).length;
    recorder.counters.staleCommitCount += staleCommits;
    recorder.counters.zombieRunningCount += inspect.zombies.length;
    recorder.counters.duplicateTurnCount += inspect.duplicates.length;
}

function markRecoveredConflicts(recorder, conflicts, recovery, started) {
    const recoveryMs = Math.max(0, Math.round(performance.now() - started));
    for (const conflict of conflicts) {
        conflict.recovery = recovery;
        conflict.recoveryMs = recoveryMs;
    }
    if (conflicts.length) recorder.counters.maxRecoveryMs = Math.max(recorder.counters.maxRecoveryMs, recoveryMs);
}

/** Standard scenario epilogue: settle, inspect, check invariants, stash final DB state. */
async function epilogue(ctx, { lastChatRevision = 0, lastSessionRevision = 0 } = {}) {
    const { fixture, recorder } = ctx;
    const session = await fixture.settle();
    const inspect = inspectDatabase(fixture);
    recordInvariantViolations(recorder, checkInvariants(fixture, inspect, { lastChatRevision, lastSessionRevision }));
    recordInspectMetrics(recorder, inspect);
    ctx.finalInspect = inspect;
    ctx.finalSession = session;
    return inspect;
}

async function configureAndPlay(fixture, recorder, { controllerId = 'tab-a', orders = 'Recover the burial sword. Bring everyone home.' } = {}) {
    const seat = fixture.seat(controllerId);
    await recordedCall(recorder, 'config', () => configureSpectator({
        ...seat, expectedSessionRevision: 0, preset: 'roleplay', objective: '', orders,
    }));
    await play(fixture, recorder, { controllerId });
}

const ASYNC_COMBAT_MEMO = `[TIME]\nCurrent Time: 06:00 AM, Day 2\n[/TIME]\n${COMBAT_MEMO}`;

/** Seed a real mapped site and enable the production post-turn Evolution graph. */
function seedAsyncMap(fixture) {
    const label = 'Cathedral Nave';
    const document = {
        version: 3, site: label, kind: 'SETTLEMENT',
        areas: [{ id: 'nave', name: 'Nave', knowledge: 'KNOWN', geometry: ['Cold ash covers the pews.'], connections: [] }],
        assets: [],
    };
    fixture.lore.replaceBook('Async Torture Atlas', { entries: { 0: {
        uid: 0, comment: label, key: [label], extensions: { rpgCategory: 'LOC' },
        content: `[CORE]\n${label}\n[/CORE]\n[MAP]\n${JSON.stringify(document)}\n[/MAP]`,
    } } }, { scopeId: fixture.chatId });
    const site = fixture.lore.catalog({ scopeId: fixture.chatId }).find(row => row.label === label);
    if (!site) throw new Error('The async torture map was not seeded.');
    fixture.setComponent('tracker', 'currentMemo', ASYNC_COMBAT_MEMO);
    fixture.setComponent('global-config', 'enabled', true);
    fixture.setComponent('global-config', 'routerEnabled', true);
    fixture.setComponent('global-config', 'mapEvolutionEnabled', true);
    fixture.setComponent('global-config', 'mapEvolutionCompressEnabled', false);
    fixture.setComponent('scheduler', 'mapEvolutionTickCount', 1);
    fixture.setComponent('scheduler', 'mapEvolutionTickRandomize', false);
    fixture.setComponent('scheduler', 'mapEvolutionTickScope', 'all');
    fixture.setComponent('scheduler', 'mapEvolutionNextDueBySite', { [site.id]: 0 });
    fixture.setComponent('map', 'mapEvolutionSelectedSiteIds', [site.id]);
    return site.id;
}

function installImageLane(fixture, gate, onStart = () => {}) {
    const imageFetch = async () => {
        onStart();
        await gate.promise;
        return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
    };
    // Keep the option as well as the live property so reopen/restart preserves it.
    fixture.coordinatorOptions.imageFetch = imageFetch;
    fixture.coordinator.imageFetch = imageFetch;
}

function queuePortraitImage(fixture, recorder, tag) {
    const live = fixture.liveChat();
    const visual = fixture.state.getStoredComponent('campaign', fixture.chatId, 'visual');
    const subject = fixture.chats.resolveVisualSubject({
        chatId: fixture.chatId, expectedRevision: live.revision, loadToken: live.loadToken,
        selector: { kind: 'player' }, mutationId: `${tag}-subject`,
    }).subject;
    const queued = fixture.state.images.queue({
        chatId: fixture.chatId, expectedChatRevision: live.revision, expectedVisualRevision: visual.revision,
        target: { subjectId: subject.id, subjectChecksum: subject.checksum },
        source: 'pollinations', prompt: 'A sworn knight beside a ash-choked cathedral nave.',
        model: 'flux', allowFallback: false, mutationId: `${tag}-image`,
    });
    recorder.recordOp({
        op: 'image:queue', endpoint: '/api/multihog/images/start', ok: true, status: 202,
        injectionSeam: tag, jobId: queued.jobId,
    });
    return { jobId: queued.jobId, subject };
}

function imageRow(fixture, jobId) {
    return fixture.database.prepare('SELECT * FROM multihog_image_jobs WHERE id = ?').get(jobId);
}

async function pumpUntil(fixture, predicate, { timeoutMs = 15000, label = 'condition' } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        fixture.coordinator.runOnce();
        if (predicate()) return;
        await delay(5);
    }
    throw new Error(`Timed out waiting for ${label}`);
}

/** Simulate a server process kill on a disposable root, then reopen the same durable state. */
async function crashAndReopen(ctx, { gates = [], seam = 'server kill' } = {}) {
    const previous = ctx.fixture;
    const executions = [
        ...previous.coordinator.inFlight.values(),
        ...previous.coordinator.imageInFlight.values(),
    ].map(value => value?.execution || value).filter(Boolean);
    previous.coordinator.stop();
    const next = reopenFixture(previous);
    ctx.fixture = next;
    expireFixtureLeases(next);
    // The old workers may finish only against their now-closed repositories. Release
    // their provider gates after reopen so they cannot write into the new connection.
    for (const gate of gates) gate.release();
    const behavior = next.providerBehavior;
    behavior.holdPilot?.release?.();
    behavior.holdNarrator?.release?.();
    for (const gate of Object.values(behavior.holds || {})) gate.release();
    behavior.holdPilot = null;
    behavior.holdNarrator = null;
    behavior.holds = {};
    await Promise.allSettled(executions);
    ctx.recorder.recordOp({
        op: 'server:crash-reopen', endpoint: 'disposable://server/reopen', ok: true, status: 200,
        progress: true, injectionSeam: seam,
    });
    return next;
}

/** Run the real expiry path once, then make its already-earned retries immediately due. */
function driveExpiredLeaseRecovery(fixture, recorder, seam) {
    fixture.coordinator.runOnce();
    for (const table of ['multihog_generation_jobs', 'multihog_utility_runs', 'multihog_image_jobs']) {
        fixture.database.prepare(`UPDATE ${table} SET next_attempt_at = 0 WHERE status = 'waiting_retry'`).run();
    }
    recorder.recordOp({
        op: 'lease:recovery-due', endpoint: 'disposable://server/lease-recovery', ok: true, status: 200,
        progress: true, injectionSeam: seam,
    });
}

/** Apply the same metadata + hidden-message write Summaryception makes, through the real chat transaction. */
function saveSummarySnapshot(fixture, recorder, tag, { hideLatestAssistant = true } = {}) {
    const live = fixture.liveChat();
    const metadata = structuredClone(live.metadata || {});
    const assistant = [...live.messages].reverse().find(message => !message.is_user);
    metadata.summaryception = {
        ...(metadata.summaryception || {}),
        summarizedUpTo: assistant ? live.messages.indexOf(assistant) : -1,
        layers: [[{
            id: `summary-${tag}`, text: 'Earlier combat summary preserved across async work.',
            turnRange: [0, assistant ? live.messages.indexOf(assistant) : 0],
            span: [0, assistant ? live.messages.indexOf(assistant) : 0], sourceHash: `hash-${tag}`,
        }]],
        ghostedIndices: assistant ? [live.messages.indexOf(assistant)] : [],
    };
    const operations = [{ type: 'metadata.replace', metadata }];
    if (hideLatestAssistant && assistant) {
        const { message_id: messageId, ...payload } = assistant;
        operations.push({ type: 'message.replace', messageId, payload: {
            ...payload, is_system: true, extra: { ...(payload.extra || {}), sc_ghosted: true },
        } });
    }
    return recordedCall(recorder, 'summary.save', () => fixture.chats.commitChat({
        chatId: fixture.chatId, expectedRevision: live.revision, loadToken: live.loadToken,
        mutationId: `summary-${tag}-${crypto.randomUUID()}`, operations,
    }), { endpoint: '/api/chats/commit', injectionSeam: tag });
}

/**
 * Capture real production prompt/tool contracts without an LLM endpoint. The
 * scripted provider only supplies deterministic deltas after the real composers
 * and executors have built the requests.
 */
export async function captureRequestContracts(ctx) {
    const { fixture, recorder } = ctx;
    await configureAndPlay(fixture, recorder);
    const session = getSpectatorStatus(fixture.seat('tab-a')).session;
    const decided = await decide(fixture, recorder, session, { tag: 'dry-run-contract' });
    await fixture.coordinator.waitForIdle();
    const committed = await commit(fixture, recorder, session, decided.pilotRunId, { combatPrefetch: true });
    if (!committed.committed) recorder.violation('dry-run could not queue the contract turn');
    await fixture.coordinator.waitForIdle();
    const transcript = fixture.provider.transcript || [];
    const pilot = transcript.find(entry => entry.purpose === 'Spectator Pilot');
    const narrator = transcript.find(entry => entry.purpose === 'narrator');
    if (!pilot) recorder.violation('dry-run did not capture the real Spectator Pilot request');
    if (!narrator) recorder.violation('dry-run did not capture the real Narrator request');
    for (const entry of [pilot, narrator].filter(Boolean)) {
        if (!Array.isArray(entry.messages) || !entry.messages.some(message => message.role === 'system')
            || !entry.messages.some(message => message.role === 'user')) {
            recorder.violation(`dry-run ${entry.purpose} request is missing system/user payloads`);
        }
        if (!Array.isArray(entry.tools)) recorder.violation(`dry-run ${entry.purpose} tool schema list is invalid`);
    }
    ctx.dryRunContracts = transcript.map(entry => ({
        purpose: entry.purpose,
        runId: entry.runId,
        jobId: entry.jobId,
        messages: entry.messages,
        tools: entry.tools,
        events: entry.events,
    }));
    ctx.finalSession = getSpectatorStatus(fixture.seat('tab-a')).session;
    ctx.finalInspect = inspectDatabase(fixture);
    return ctx.dryRunContracts;
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

export const scenarios = [
    {
        name: 'baseline-combat-carryover',
        description: 'Clean Direct turns; combat memo, bio and message shape must carry over exactly.',
        liveSupport: 'degraded',
        async run(ctx) {
            const { fixture, recorder, options: opts } = ctx;
            await configureAndPlay(fixture, recorder);
            const turns = 4;
            for (let index = 1; index <= turns; index++) {
                const { committed } = await fullTurn(fixture, recorder, { tag: `baseline-${index}`, combatPrefetch: true });
                if (!committed.committed) recorder.violation(`turn ${index} did not commit`);
                else ctx.metrics.firstShotCommits++;
            }
            const session = await fixture.settle();
            const inspect = inspectDatabase(fixture);
            if (session.status !== 'running') recorder.violation(`baseline session status ${session.status} != running`);
            if (session.turnsCompleted !== turns) recorder.violation(`turns_completed ${session.turnsCompleted} != ${turns}`);
            if (inspect.spectatorMessageCount !== turns) recorder.violation(`spectator messages ${inspect.spectatorMessageCount} != ${turns}`);
            if (inspect.messageCount !== 1 + turns * 2) recorder.violation(`message count ${inspect.messageCount} != ${1 + turns * 2}`);
            const tracker = fixture.trackerValue();
            if (tracker.currentMemo !== COMBAT_MEMO) recorder.violation('combat memo did not carry over verbatim');
            if (tracker.playerCharacter?.bio !== PLAYER_BIO) recorder.violation('player bio did not carry over verbatim');
            if (!inspect.jobs.generationReady) recorder.violation('post-turn barrier not ready after baseline turns');
            if (inspect.jobs.failed.length) recorder.violation(`failed jobs: ${JSON.stringify(inspect.jobs.failed)}`);
            if (recorder.conflicts.length) recorder.violation(`unexpected 409s in baseline: ${JSON.stringify(recorder.conflicts)}`);
            const pilotCalls = fixture.provider.calls.filter(call => call.purpose === 'Spectator Pilot').length;
            const narratorCalls = fixture.provider.calls.filter(call => call.purpose === 'narrator').length;
            if (pilotCalls !== turns) recorder.violation(`pilot dispatches ${pilotCalls} != ${turns}`);
            if (narratorCalls !== turns) recorder.violation(`narrator dispatches ${narratorCalls} != ${turns}`);
            for (const message of fixture.liveChat().messages) {
                const spectator = message.extra?.spectator;
                if (!spectator) continue;
                if (spectator.authoredBy !== 'spectator') recorder.violation('spectator message missing authoredBy');
                if (spectator.preset !== 'roleplay') recorder.violation(`spectator preset ${spectator.preset} != roleplay`);
                if (!spectator.pilotRunId) recorder.violation('spectator message missing pilotRunId');
                if (!(spectator.ordersRevision >= 1)) recorder.violation('spectator message missing ordersRevision');
                if (opts.cot && !spectator.thought) recorder.note('turn committed without a pilot thought (cot)');
            }
            await epilogue(ctx);
        },
    },
    {
        name: 'mid-pilot-metadata-bump',
        description: 'A same-tab metadata save during Pilot streaming updates the tab identity like saveSqliteChatMetadata; the stale commit must 409/chat-revision, then re-decide and commit exactly once.',
        liveSupport: 'full',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            const behavior = fixture.provider.behavior;
            const gate = createGate();
            behavior.holdPilot = gate;
            const live = fixture.liveChat();
            let identity = { state: 'loaded', chatId: fixture.chatId, revision: live.revision, loadToken: live.loadToken, conflict: null };
            fixture.coordinator.start();
            const harness = createHarnessController(fixture, createHarnessFetch(fixture, recorder, {
                injectionSeam: pathname => pathname.endsWith('/commit-turn') ? 'Pilot stream -> same-tab metadata.patch' : null,
            }), {
                controllerId: 'tab-a', pollMs: 10, identityOverride: () => ({ ...identity }),
            });
            const recoveryStarted = performance.now();
            try {
                await harness.controller.open(fixture.chatId);
                if (!await harness.controller.saveConfig({ preset: 'roleplay', orders: 'Recover the burial sword.' })) {
                    recorder.violation(`metadata setup config failed: ${harness.controller.getState().errorMessage}`);
                }
                if (!await harness.controller.step()) recorder.violation(`metadata step failed: ${harness.controller.getState().errorMessage}`);
                await waitForController(harness.controller, state => Boolean(state.session?.activePilotRunId), { label: 'metadata Pilot in flight' });
                const pilotRunId = harness.controller.getState().session.activePilotRunId;
                await waitForPilotRunning(fixture, pilotRunId);
                await bumpChatMetadata(fixture, recorder, 'mid-pilot-controller');
                const updated = fixture.liveChat();
                identity = { ...identity, revision: updated.revision, loadToken: updated.loadToken };
                gate.release();
                behavior.holdPilot = null;
                await waitForController(harness.controller, state => state.session?.status === 'paused' && state.session.turnsCompleted === 1, {
                    timeoutMs: 20000, label: 'same-tab metadata recovery',
                });
                const state = harness.controller.getState();
                if (state.errorMessage) recorder.violation(`same-tab metadata recovery ended with error: ${state.errorMessage}`);
                const stale = recorder.conflicts.filter(conflict => conflict.code === 'SPECTATOR_STALE_DECISION' && conflict.reason === 'chat-revision');
                if (stale.length !== 1) recorder.violation(`expected one stale/chat-revision 409, got ${JSON.stringify(stale)}`);
                const commits = recorder.ops.filter(op => op.op === 'commit');
                if (commits.length !== 2) recorder.violation(`expected stale commit plus clean retry, got ${commits.length}`);
                if (fixture.liveChat().messages.length !== 3) recorder.violation('metadata recovery did not commit exactly one turn');
                markRecoveredConflicts(recorder, stale, 're-decide and commit succeeded', recoveryStarted);
                ctx.metrics.retryRecoveredCommits++;
                await epilogue(ctx);
            } finally {
                gate.release();
                behavior.holdPilot = null;
                harness.controller.dispose();
                fixture.coordinator.stop();
            }
        },
    },
    {
        name: 'mid-pilot-cross-tab-chat-edit',
        description: 'Another tab edits chat while this tab Pilot is in flight but this tab identity stays stale; the decision must be discarded, retries bounded, and the session paused with a visible error.',
        liveSupport: 'full',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            const behavior = fixture.provider.behavior;
            const gate = createGate();
            behavior.holdPilot = gate;
            const live = fixture.liveChat();
            const staleIdentity = { state: 'loaded', chatId: fixture.chatId, revision: live.revision, loadToken: live.loadToken, conflict: null };
            const fetchImpl = createHarnessFetch(fixture, recorder, {
                injectionSeam: pathname => pathname.endsWith('/commit-turn') ? 'cross-tab metadata.patch with stale tab identity' : null,
            });
            fixture.coordinator.start();
            const tabA = createHarnessController(fixture, fetchImpl, {
                controllerId: 'tab-a', pollMs: 10, identityOverride: () => ({ ...staleIdentity }),
            });
            const tabB = createHarnessController(fixture, fetchImpl, { controllerId: 'tab-b', pollMs: 10 });
            const recoveryStarted = performance.now();
            try {
                await tabA.controller.open(fixture.chatId);
                if (!await tabA.controller.saveConfig({ preset: 'roleplay', orders: 'Recover the burial sword.' })) {
                    recorder.violation(`cross-tab setup config failed: ${tabA.controller.getState().errorMessage}`);
                }
                if (!await tabA.controller.step()) recorder.violation(`cross-tab step failed: ${tabA.controller.getState().errorMessage}`);
                await waitForController(tabA.controller, state => Boolean(state.session?.activePilotRunId), { label: 'cross-tab Pilot in flight' });
                await waitForPilotRunning(fixture, tabA.controller.getState().session.activePilotRunId);
                await tabB.controller.open(fixture.chatId);
                if (!tabB.controller.getState().session?.controlledByOther) recorder.violation('second tab does not see the owner authority boundary');

                // The other tab's native save changes SQLite, but tab-a's identity is
                // deliberately not updated (unlike the same-tab metadata scenario).
                await bumpChatMetadata(fixture, recorder, 'cross-tab-stale-identity');
                gate.release();
                behavior.holdPilot = null;
                await waitForController(tabA.controller, state => state.session?.status === 'paused' && Boolean(state.errorMessage), {
                    timeoutMs: 20000, label: 'cross-tab fail-closed pause',
                });
                const state = tabA.controller.getState();
                if (!state.errorMessage) recorder.violation('cross-tab failure was silent');
                if (state.session.activePilotRunId || state.session.pendingSubmission || state.session.activeGenerationRunId) {
                    recorder.violation('cross-tab failure left active work attached');
                }
                if (fixture.liveChat().messages.length !== 1) recorder.violation('cross-tab stale identity committed a message');
                if (fixture.state.database.prepare('SELECT COUNT(*) AS n FROM multihog_generation_runs WHERE chat_id = ?').get(fixture.chatId).n !== 0) {
                    recorder.violation('cross-tab stale identity left a generation run');
                }
                const decides = recorder.ops.filter(op => op.op === 'decide');
                const commits = recorder.ops.filter(op => op.op === 'commit');
                if (decides.length > 4 || commits.length > 4) recorder.violation(`retries were not bounded: decide=${decides.length} commit=${commits.length}`);
                if (!recorder.conflicts.some(conflict => conflict.code === 'SPECTATOR_STALE_DECISION' && conflict.reason === 'chat-revision')) {
                    recorder.violation('cross-tab edit did not produce the expected stale/chat-revision conflict');
                }
                markRecoveredConflicts(recorder, recorder.conflicts, 'fail-closed pause succeeded', recoveryStarted);
                await epilogue(ctx);
            } finally {
                gate.release();
                behavior.holdPilot = null;
                tabA.controller.dispose();
                tabB.controller.dispose();
                fixture.coordinator.stop();
            }
        },
    },
    {
        name: 'commit-phase1-phase2-race',
        description: 'Races between decision and commit: pause (authority), early commit while the pilot runs (pending), duplicate commit (idempotent reuse), orders edit, and pause during the accepted Narrator turn (stopping -> paused exactly once).',
        liveSupport: 'full',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            const behavior = fixture.provider.behavior;
            const seat = fixture.seat('tab-a');
            await configureAndPlay(fixture, recorder);

            // A real metadata commit inside queueGeneration moves chats.revision after
            // phase 1 validated it. The repository, not a mock error, raises the conflict.
            const raceSession = getSpectatorStatus(seat).session;
            const raceDecided = await decide(fixture, recorder, raceSession, { tag: 'phase1-phase2' });
            await fixture.coordinator.waitForIdle();
            const originalQueue = fixture.chats.queueGeneration;
            fixture.chats.queueGeneration = function queueWithMetadataRace(options) {
                const live = fixture.liveChat();
                fixture.chats.commitChat({
                    chatId: fixture.chatId,
                    expectedRevision: live.revision,
                    loadToken: live.loadToken,
                    mutationId: `phase1-phase2-metadata-${crypto.randomUUID()}`,
                    operations: [{ type: 'metadata.patch', patch: { bgTimestamp: Date.now() } }],
                });
                recorder.recordOp({ op: 'metadata.patch', endpoint: '/api/multihog/chat/commit', ok: true, status: 200, injectionSeam: 'commitPilotTurn phase1 -> queueGeneration' });
                return originalQueue.call(this, options);
            };
            try {
                await expectConflict(recorder, 'commit', () => commitPilotTurn({
                    ...seat, authorityEpoch: raceSession.authorityEpoch, pilotRunId: raceDecided.pilotRunId,
                    loadToken: fixture.liveChat().loadToken, profileId: fixture.profile.id,
                }), { code: 'SPECTATOR_STALE_DECISION', reason: 'chat-revision' });
            } finally {
                fixture.chats.queueGeneration = originalQueue;
            }
            const afterPhaseRace = getSpectatorStatus(seat).session;
            if (afterPhaseRace.activePilotRunId || afterPhaseRace.pendingSubmission) {
                recorder.violation('phase1/phase2 conflict left Pilot or pending submission attached');
            }
            if (fixture.liveChat().messages.length !== 1) recorder.violation('phase1/phase2 conflict appended a stale message');
            if (fixture.state.database.prepare('SELECT id FROM multihog_generation_runs WHERE mutation_id = ?')
                .get(`spectator-turn:${raceDecided.pilotRunId}`)) recorder.violation('phase1/phase2 conflict left a generation run');

            // (a) Pause lands between decide and commit -> stale/authority, nothing appended.
            const gateA = createGate();
            behavior.holdPilot = gateA;
            let session = getSpectatorStatus(seat).session;
            const decidedA = await decide(fixture, recorder, session, { tag: 'race-a' });
            fixture.coordinator.runOnce();
            await waitForPilotRunning(fixture, decidedA.pilotRunId);
            await pause(fixture, recorder);
            gateA.release();
            behavior.holdPilot = null;
            await fixture.coordinator.waitForIdle();
            await expectConflict(recorder, 'commit', () => commitPilotTurn({
                ...seat, authorityEpoch: session.authorityEpoch, pilotRunId: decidedA.pilotRunId,
                loadToken: fixture.liveChat().loadToken, profileId: fixture.profile.id,
            }), { code: 'SPECTATOR_STALE_DECISION', reason: 'authority' });
            if (fixture.liveChat().messages.length !== 1) recorder.violation('(a) message appended despite authority race');
            if (getSpectatorStatus(seat).session.status !== 'paused') recorder.violation('(a) session not paused after race');

            // (f) Commit while the pilot is still running -> pending, then commit succeeds after settle.
            await play(fixture, recorder);
            session = getSpectatorStatus(seat).session;
            const gateF = createGate();
            behavior.holdPilot = gateF;
            const decidedF = await decide(fixture, recorder, session, { tag: 'race-f' });
            fixture.coordinator.runOnce();
            await waitForPilotRunning(fixture, decidedF.pilotRunId);
            const early = await commit(fixture, recorder, session, decidedF.pilotRunId);
            if (early.committed !== false || early.pending !== true) {
                recorder.violation(`(f) early commit should be pending, got ${JSON.stringify({ committed: early.committed, pending: early.pending })}`);
            }
            gateF.release();
            behavior.holdPilot = null;
            await fixture.coordinator.waitForIdle();
            const committedF = await commit(fixture, recorder, session, decidedF.pilotRunId, { retried: true });
            if (!committedF.committed) recorder.violation('(f) commit after pilot settle did not commit');
            await fixture.coordinator.waitForIdle();

            // (d) Duplicate commit retry -> idempotent reuse, no second message.
            const messagesBeforeDuplicate = fixture.liveChat().messages.length;
            const duplicate = await commit(fixture, recorder, session, decidedF.pilotRunId, { retried: true });
            if (!duplicate.reused) recorder.violation('(d) duplicate commit was not recognized as a reuse');
            if (duplicate.generation?.runId !== committedF.generation?.runId) recorder.violation('(d) reuse returned a different generation run');
            if (fixture.liveChat().messages.length !== messagesBeforeDuplicate) recorder.violation('(d) duplicate commit appended a message');

            // (c) Orders edit mid-pilot -> stale decision. configure pauses a running session and
            // bumps the epoch, so production reports reason "authority" (checked before orders).
            session = getSpectatorStatus(seat).session;
            const gateC = createGate();
            behavior.holdPilot = gateC;
            const decidedC = await decide(fixture, recorder, session, { tag: 'race-c' });
            fixture.coordinator.runOnce();
            await waitForPilotRunning(fixture, decidedC.pilotRunId);
            const ordersBefore = getSpectatorStatus(seat).session.ordersRevision;
            await recordedCall(recorder, 'config', () => configureSpectator({
                ...seat, orders: 'Retreat if the healer coughs blood.',
                expectedSessionRevision: getSpectatorStatus(seat).session.revision,
            }));
            if (getSpectatorStatus(seat).session.ordersRevision <= ordersBefore) recorder.violation('(c) orders revision did not advance');
            gateC.release();
            behavior.holdPilot = null;
            await fixture.coordinator.waitForIdle();
            await expectConflict(recorder, 'commit', () => commitPilotTurn({
                ...seat, authorityEpoch: session.authorityEpoch, pilotRunId: decidedC.pilotRunId,
                loadToken: fixture.liveChat().loadToken, profileId: fixture.profile.id,
            }), { code: 'SPECTATOR_STALE_DECISION', reason: 'authority' });
            if (fixture.liveChat().messages.length !== messagesBeforeDuplicate) recorder.violation('(c) message appended despite orders race');

            // (e) Pause during the accepted Narrator turn -> stopping -> paused exactly once.
            await play(fixture, recorder);
            session = getSpectatorStatus(seat).session;
            const decidedE = await decide(fixture, recorder, session, { tag: 'race-e' });
            await fixture.coordinator.waitForIdle();
            const gateE = createGate();
            behavior.holdNarrator = gateE;
            const committedE = await commit(fixture, recorder, session, decidedE.pilotRunId);
            if (!committedE.committed) recorder.violation('(e) commit did not commit');
            await waitForNarratorDispatch(fixture);
            const stopping = await pause(fixture, recorder);
            if (stopping.session.status !== 'stopping' || stopping.session.pendingStopTarget !== 'paused') {
                recorder.violation(`(e) expected stopping->paused, got ${stopping.session.status}->${stopping.session.pendingStopTarget}`);
            }
            gateE.release();
            behavior.holdNarrator = null;
            await fixture.coordinator.waitForIdle();
            const settledE = getSpectatorStatus(seat).session;
            if (settledE.status !== 'paused') recorder.violation(`(e) session did not settle to paused: ${settledE.status}`);
            if (settledE.turnsCompleted !== 2) recorder.violation(`(e) turns_completed ${settledE.turnsCompleted} != 2`);

            // (g) Pause from the real post-finalizeGeneration hook. The accepted
            // turn is durable already; it must settle once and leave no active pointer.
            await play(fixture, recorder);
            session = getSpectatorStatus(seat).session;
            const decidedG = await decide(fixture, recorder, session, { tag: 'after-finalize' });
            await fixture.coordinator.waitForIdle();
            const messagesBeforeG = fixture.liveChat().messages.length;
            const turnsBeforeG = getSpectatorStatus(seat).session.turnsCompleted;
            behavior.afterFinalize = () => {
                const current = getSpectatorStatus(seat).session;
                if (current.status !== 'running' && current.status !== 'stepping') return;
                controlSpectator({
                    ...seat, action: 'pause', controllerId: 'tab-a', expectedSessionRevision: current.revision,
                });
                recorder.recordOp({
                    op: 'control:pause', endpoint: '/api/multihog/spectator/control', ok: true, status: 200,
                    injectionSeam: 'after finalizeGeneration',
                });
            };
            const committedG = await commit(fixture, recorder, session, decidedG.pilotRunId);
            if (!committedG.committed) recorder.violation('(g) after-finalize setup did not commit');
            await fixture.coordinator.waitForIdle();
            behavior.afterFinalize = null;
            const settledG = getSpectatorStatus(seat).session;
            if (settledG.status !== 'paused' || settledG.activeGenerationRunId || settledG.activePilotRunId || settledG.pendingSubmission) {
                recorder.violation(`(g) after-finalize pause left active work: ${JSON.stringify(settledG)}`);
            }
            if (settledG.turnsCompleted !== turnsBeforeG + 1) recorder.violation('(g) after-finalize turn count changed incorrectly');
            if (fixture.liveChat().messages.length !== messagesBeforeG + 2) recorder.violation('(g) after-finalize turn did not settle exactly once');
            await epilogue(ctx);
        },
    },
    {
        name: 'persistent-revision-storm',
        description: 'A real chat metadata bump before every queueGeneration forces chat-revision conflicts; the controller must exhaust exactly three retries and pause with the refreshed session revision.',
        liveSupport: 'full',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            const originalQueue = fixture.chats.queueGeneration;
            let injections = 0;
            fixture.chats.queueGeneration = function queueWithRevisionStorm(options) {
                const live = fixture.liveChat();
                fixture.chats.commitChat({
                    chatId: fixture.chatId,
                    expectedRevision: live.revision,
                    loadToken: live.loadToken,
                    mutationId: `persistent-storm-${injections}-${crypto.randomUUID()}`,
                    operations: [{ type: 'metadata.patch', patch: { bgTimestamp: Date.now() } }],
                });
                injections++;
                recorder.recordOp({
                    op: 'metadata.patch', endpoint: '/api/multihog/chat/commit', ok: true, status: 200,
                    injectionSeam: 'before every commitPilotTurn queueGeneration',
                });
                return originalQueue.call(this, options);
            };
            fixture.coordinator.start();
            const harness = createHarnessController(fixture, createHarnessFetch(fixture, recorder, {
                injectionSeam: pathname => pathname.endsWith('/commit-turn') ? 'before every commitPilotTurn queueGeneration' : null,
            }), {
                controllerId: 'tab-a', pollMs: 10,
            });
            try {
                await harness.controller.open(fixture.chatId);
                if (!await harness.controller.saveConfig({ preset: 'roleplay', orders: 'Hold the line.' })) {
                    recorder.violation(`storm setup config failed: ${harness.controller.getState().errorMessage}`);
                }
                const recoveryStarted = performance.now();
                if (!await harness.controller.play()) recorder.violation(`storm play failed: ${harness.controller.getState().errorMessage}`);
                await waitForController(harness.controller, state => state.session?.status === 'paused' && Boolean(state.errorMessage), {
                    timeoutMs: 20000, label: 'persistent revision retry exhaustion',
                });
                const commits = recorder.ops.filter(op => op.op === 'commit');
                const decides = recorder.ops.filter(op => op.op === 'decide');
                if (commits.length !== 4) recorder.violation(`expected initial commit plus 3 retries, got ${commits.length}`);
                if (decides.length !== 4) recorder.violation(`retry counter reset on decide success: ${decides.length} decisions`);
                if (injections !== 4) recorder.violation(`expected four real metadata injections, got ${injections}`);
                const pauseConflicts = recorder.conflicts.filter(conflict => conflict.op === 'control:pause');
                if (pauseConflicts.length) recorder.violation(`pause hit a revision conflict: ${JSON.stringify(pauseConflicts)}`);
                const final = getSpectatorStatus(fixture.seat('tab-a')).session;
                if (final.status !== 'paused' || final.activePilotRunId || final.pendingSubmission || final.activeGenerationRunId) {
                    recorder.violation(`storm did not fail closed: ${JSON.stringify(final)}`);
                }
                if (fixture.liveChat().messages.length !== 1) recorder.violation('storm committed a stale Pilot message');
                if (fixture.state.database.prepare('SELECT COUNT(*) AS n FROM multihog_generation_runs WHERE chat_id = ?').get(fixture.chatId).n !== 0) {
                    recorder.violation('storm left a generation run behind');
                }
                markRecoveredConflicts(recorder, recorder.conflicts.filter(conflict => conflict.op === 'commit'), 'fail-closed pause succeeded', recoveryStarted);
                await epilogue(ctx);
            } finally {
                fixture.chats.queueGeneration = originalQueue;
                harness.controller.dispose();
                fixture.coordinator.stop();
            }
        },
    },
    {
        name: 'component-revision-storm',
        description: 'Real tracker/campaign/global writes before decide: one or two transient conflicts recover with refreshed revisions; continuous conflicts exhaust retries and pause. Visual-only writes remain a negative restraint because Visual is not Pilot input.',
        liveSupport: 'full',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            let mode = 'transient';
            let faults = 0;
            const baseFetch = createHarnessFetch(fixture, recorder, {
                injectionSeam: pathname => pathname.endsWith('/decide') ? 'component write immediately before requestSpectatorDecision' : null,
            });
            const fetchImpl = async (url, init = {}) => {
                const pathname = new URL(url, 'http://localhost/').pathname;
                if (pathname.endsWith('/decide') && (mode === 'continuous' || (mode === 'transient' && faults < 2))) {
                    const component = faults % 2 === 0 ? 'tracker' : 'campaign-config';
                    bumpComponentSync(fixture, recorder, component,
                        component === 'tracker' ? 'quests' : 'verboseLogging',
                        component === 'tracker' ? [{ title: `Storm quest ${faults}`, status: 'active' }] : true,
                        `component-storm-${mode}-${faults}`);
                    faults++;
                }
                return baseFetch(url, init);
            };
            // Visual is deliberately not a Spectator Pilot input revision. This write
            // must not create a fictitious conflict or a stale commit.
            bumpVisualSync(fixture, recorder, 'visual-negative-restraint');
            fixture.coordinator.start();
            const harness = createHarnessController(fixture, fetchImpl, { controllerId: 'tab-a', pollMs: 10 });
            const recoveryStarted = performance.now();
            try {
                await harness.controller.open(fixture.chatId);
                if (!await harness.controller.saveConfig({ preset: 'roleplay', orders: 'Hold the line.' })) {
                    recorder.violation(`component setup config failed: ${harness.controller.getState().errorMessage}`);
                }
                if (!await harness.controller.step()) recorder.violation(`component step failed: ${harness.controller.getState().errorMessage}`);
                await waitForController(harness.controller, state => state.session?.status === 'paused' && state.session.turnsCompleted === 1, {
                    timeoutMs: 20000, label: 'transient component recovery',
                });
                const transientConflicts = recorder.conflicts.filter(conflict => conflict.op === 'decide' && conflict.code === 'REVISION_CONFLICT');
                if (transientConflicts.length !== 2) recorder.violation(`expected two transient component conflicts, got ${transientConflicts.length}`);
                if (harness.controller.getState().errorMessage) recorder.violation(`transient component recovery error: ${harness.controller.getState().errorMessage}`);
                markRecoveredConflicts(recorder, transientConflicts, 're-decide with refreshed component revisions', recoveryStarted);
                ctx.metrics.retryRecoveredCommits++;

                const decideBefore = recorder.ops.filter(op => op.op === 'decide').length;
                const commitBefore = recorder.ops.filter(op => op.op === 'commit').length;
                mode = 'continuous';
                faults = 0;
                const continuousStarted = performance.now();
                if (!await harness.controller.play()) recorder.violation(`continuous component play failed: ${harness.controller.getState().errorMessage}`);
                await waitForController(harness.controller, state => state.session?.status === 'paused' && Boolean(state.errorMessage), {
                    timeoutMs: 20000, label: 'continuous component fail-closed pause',
                });
                const continuousDecides = recorder.ops.filter(op => op.op === 'decide').slice(decideBefore);
                const continuousCommits = recorder.ops.filter(op => op.op === 'commit').slice(commitBefore);
                if (continuousDecides.length !== 4) recorder.violation(`continuous component storm made ${continuousDecides.length} decisions instead of 4`);
                if (continuousCommits.length !== 0) recorder.violation('continuous component storm committed a turn');
                const continuousConflicts = recorder.conflicts.filter(conflict => conflict.op === 'decide' && conflict.code === 'REVISION_CONFLICT' && !transientConflicts.includes(conflict));
                if (continuousConflicts.length !== 4) recorder.violation(`expected four continuous component conflicts, got ${continuousConflicts.length}`);
                if (recorder.conflicts.some(conflict => conflict.op === 'control:pause')) recorder.violation('component exhaustion pause hit a revision conflict');
                markRecoveredConflicts(recorder, continuousConflicts, 'fail-closed pause succeeded', continuousStarted);
                await epilogue(ctx);
            } finally {
                harness.controller.dispose();
                fixture.coordinator.stop();
            }
        },
    },
    {
        name: 'mid-pilot-context-edit',
        description: 'A real tracker write after Pilot context freezes but before commit must reject the stale action, re-decide once, and fail closed under continuous edits without a chat revision change.',
        liveSupport: 'full',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            let mode = 'transient';
            let edits = 0;
            const baseFetch = createHarnessFetch(fixture, recorder, {
                injectionSeam: pathname => pathname.endsWith('/commit-turn') ? 'Pilot context frozen -> tracker write before commit' : null,
            });
            const fetchImpl = async (url, init = {}) => {
                const pathname = new URL(url, 'http://localhost/').pathname;
                if (pathname.endsWith('/commit-turn') && (mode === 'continuous' || edits === 0)) {
                    const before = fixture.liveChat().revision;
                    bumpComponentSync(fixture, recorder, 'tracker', 'quests',
                        [{ title: `Mid-pilot context ${mode} ${edits}`, status: 'active' }], `mid-pilot-context-${edits}`);
                    edits++;
                    if (fixture.liveChat().revision !== before) {
                        recorder.violation('tracker-only context injection unexpectedly changed chat revision');
                    }
                }
                return baseFetch(url, init);
            };
            fixture.coordinator.start();
            const harness = createHarnessController(fixture, fetchImpl, { controllerId: 'tab-a', pollMs: 10 });
            try {
                await harness.controller.open(fixture.chatId);
                if (!await harness.controller.saveConfig({ preset: 'roleplay', orders: 'Hold the line.' })) {
                    recorder.violation(`context setup config failed: ${harness.controller.getState().errorMessage}`);
                }
                if (!await harness.controller.step()) recorder.violation(`context step failed: ${harness.controller.getState().errorMessage}`);
                await waitForController(harness.controller, state => state.session?.status === 'paused'
                    && state.session?.turnsCompleted === 1, { label: 'mid-pilot context recovery', timeoutMs: 20000 });
                const transient = recorder.conflicts.filter(conflict => conflict.code === 'SPECTATOR_STALE_DECISION'
                    && conflict.reason === 'context-revision');
                if (transient.length !== 1) recorder.violation(`expected one context-revision conflict, got ${JSON.stringify(transient)}`);
                if (recorder.ops.filter(op => op.op === 'commit').length !== 2
                    || recorder.ops.filter(op => op.op === 'decide').length !== 2) {
                    recorder.violation('transient context edit did not re-decide exactly once');
                }
                if (fixture.liveChat().messages.length !== 3) recorder.violation('stale context action appended a message');
                if (harness.controller.getState().errorMessage) recorder.violation(`context recovery error: ${harness.controller.getState().errorMessage}`);
                markRecoveredConflicts(recorder, transient, 're-decide with refreshed tracker context', performance.now());
                ctx.metrics.retryRecoveredCommits++;

                mode = 'continuous';
                const decideBefore = recorder.ops.filter(op => op.op === 'decide').length;
                const commitBefore = recorder.ops.filter(op => op.op === 'commit').length;
                const messagesBefore = fixture.liveChat().messages.length;
                if (!await harness.controller.play()) recorder.violation(`continuous context play failed: ${harness.controller.getState().errorMessage}`);
                await waitForController(harness.controller, state => state.session?.status === 'paused'
                    && Boolean(state.errorMessage), { label: 'continuous context fail-closed pause', timeoutMs: 20000 });
                if (recorder.ops.filter(op => op.op === 'decide').length - decideBefore !== 4
                    || recorder.ops.filter(op => op.op === 'commit').length - commitBefore !== 4) {
                    recorder.violation('continuous context edits did not exhaust at four decisions/commits');
                }
                if (fixture.liveChat().messages.length !== messagesBefore) recorder.violation('continuous context edits committed a stale turn');
                if (recorder.conflicts.some(conflict => conflict.op === 'control:pause')) {
                    recorder.violation('context exhaustion pause hit a revision conflict');
                }
                await epilogue(ctx);
            } finally {
                harness.controller.dispose();
                fixture.coordinator.stop();
            }
        },
    },
    {
        name: 'reload-flap-and-unloaded-chat',
        description: 'Controller reload flaps pause exactly once via disconnect; an unloaded chat identity must refuse to start Direct and never create a greeting or empty loaded chat.',
        liveSupport: 'degraded',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            const behavior = fixture.provider.behavior;
            const gate = createGate();
            behavior.holdPilot = gate;
            const fetchImpl = createHarnessFetch(fixture, recorder);
            fixture.coordinator.start();
            try {
                const first = createHarnessController(fixture, fetchImpl, { controllerId: 'tab-a' });
                await first.controller.open(fixture.chatId);
                await first.controller.saveConfig({ preset: 'roleplay', orders: 'Hold the line.' });
                await first.controller.play();
                await waitForController(first.controller, state => state.session?.status === 'running', { label: 'first running' });
                await waitForController(first.controller, state => Boolean(state.session?.activePilotRunId), { label: 'pilot in flight' });

                // Reload flap 1: a fresh controller with the same tab id opens the chat.
                const flapped = createHarnessController(fixture, fetchImpl, { controllerId: 'tab-a' });
                const flapSession = await flapped.controller.open(fixture.chatId);
                if (flapSession?.status !== 'paused') recorder.violation(`reload flap did not pause: ${flapSession?.status}`);
                // Reload flap 2: opening again must not pause twice or create a second session.
                const flappedAgain = createHarnessController(fixture, fetchImpl, { controllerId: 'tab-a' });
                const secondSession = await flappedAgain.controller.open(fixture.chatId);
                if (secondSession?.status !== 'paused') recorder.violation(`second flap changed status: ${secondSession?.status}`);
                const disconnects = recorder.ops.filter(op => op.op === 'control:disconnect' && op.ok);
                if (disconnects.length !== 1) recorder.violation(`expected exactly one disconnect pause, got ${disconnects.length}`);
                const sessionRows = fixture.database.prepare('SELECT COUNT(*) AS n FROM multihog_spectator_sessions WHERE chat_id = ?').get(fixture.chatId).n;
                if (sessionRows !== 1) recorder.violation(`expected one session row, got ${sessionRows}`);
                gate.release();
                behavior.holdPilot = null;
                await fixture.coordinator.waitForIdle();
                if (getSpectatorStatus(fixture.seat('tab-a')).session.turnsCompleted !== 0) recorder.violation('flap committed turns');
                first.controller.dispose();
                flapped.controller.dispose();
                flappedAgain.controller.dispose();

                // Unloaded chat identity: Direct must refuse to start and must not create messages.
                const messagesBefore = fixture.liveChat().messages.length;
                const unloaded = createHarnessController(fixture, fetchImpl, {
                    controllerId: 'tab-c',
                    identityOverride: () => ({ state: 'unloaded', chatId: '', revision: 0, loadToken: '', conflict: null }),
                });
                await unloaded.controller.open(fixture.chatId);
                if ((await unloaded.controller.play()) !== false) recorder.violation('unloaded chat started Direct');
                if (!/load a campaign chat/i.test(unloaded.controller.getState().errorMessage || '')) {
                    recorder.violation(`unloaded chat error message missing: ${unloaded.controller.getState().errorMessage}`);
                }
                if (fixture.liveChat().messages.length !== messagesBefore) {
                    recorder.violation('messages changed after refused start (greeting created after load failure)');
                }
                // A forged load token must fail closed at the service boundary.
                const session = getSpectatorStatus(fixture.seat('tab-c')).session;
                await expectConflict(recorder, 'decide', () => unloaded.client.requestSpectatorDecision({
                    chatId: fixture.chatId, controllerId: 'tab-c',
                    authorityEpoch: session.authorityEpoch,
                    expectedSessionRevision: session.revision,
                    expectedOrdersRevision: session.ordersRevision,
                    expectedChatRevision: fixture.liveChat().revision,
                    loadToken: 'forged-token',
                    profileId: fixture.profile.id, expectedProfileRevision: fixture.profile.revision,
                    ...fixture.revisions(),
                    mutationId: `decide-forged-${crypto.randomUUID()}`,
                }), { code: 'LOAD_TOKEN_REQUIRED', status: 428 });
                if (fixture.liveChat().messages.length !== messagesBefore) recorder.violation('messages changed after forged token');
                unloaded.controller.dispose();

                // Identity state races at both asynchronous seams. Each case uses the
                // real controller, real service, and real load tokens on the same chat.
                let expectedTurns = 0;
                const runIdentityCase = async (name, seam, identityState) => {
                    const current = fixture.liveChat();
                    let identity = { state: 'loaded', chatId: fixture.chatId, revision: current.revision, loadToken: current.loadToken, conflict: null };
                    let waitCalls = 0;
                    const bodies = [];
                    const caseFetch = async (url, init = {}) => {
                        const pathname = new URL(url, 'http://localhost/').pathname;
                        if (pathname.endsWith('/decide') || pathname.endsWith('/commit-turn')) {
                            try { bodies.push({ pathname, body: JSON.parse(init.body || '{}') }); } catch { /* malformed fault payload */ }
                        }
                        return fetchImpl(url, init);
                    };
                    const profileHook = async () => {
                        identity = identityState === 'loading'
                            ? { state: 'loading', chatId: fixture.chatId, revision: 0, loadToken: '', conflict: null }
                            : identityState === 'conflict'
                                ? { state: 'conflict', chatId: fixture.chatId, revision: current.revision, loadToken: current.loadToken, conflict: { reason: name } }
                                : { state: 'unloaded', chatId: '', revision: 0, loadToken: '', conflict: null };
                        return seam === 'decide'
                            ? { id: fixture.profile.id, revision: fixture.profile.revision }
                            : { profileId: fixture.profile.id, agentProfileIds: {} };
                    };
                    const harness = createHarnessController(fixture, caseFetch, {
                        controllerId: 'tab-a',
                        pollMs: 10,
                        identityOverride: () => ({ ...identity }),
                        waitLoadedChat: async () => {
                            waitCalls++;
                            const ready = fixture.liveChat();
                            identity = { state: 'loaded', chatId: fixture.chatId, revision: ready.revision, loadToken: ready.loadToken, conflict: null };
                            return identity;
                        },
                        ...(seam === 'decide' ? { resolvePilotProfile: profileHook } : { resolveTurnProfiles: profileHook }),
                    });
                    try {
                        await harness.controller.open(fixture.chatId);
                        await harness.controller.saveConfig({ preset: 'roleplay', orders: 'Hold the line.' });
                        await harness.controller.step();
                        if (identityState === 'loading') {
                            expectedTurns++;
                            await waitForController(harness.controller, state => state.session?.status === 'paused' && state.session.turnsCompleted === expectedTurns, {
                                timeoutMs: 20000, label: `${name} loading recovery`,
                            });
                            if (waitCalls !== 1) recorder.violation(`${name}: expected one waitLoadedChat call, got ${waitCalls}`);
                            if (harness.controller.getState().errorMessage) recorder.violation(`${name}: ${harness.controller.getState().errorMessage}`);
                            const request = bodies.find(item => item.pathname.endsWith(seam === 'decide' ? '/decide' : '/commit-turn'));
                            if (!request || request.body.loadToken !== identity.loadToken) recorder.violation(`${name}: request did not use the refreshed identity`);
                        } else {
                            await waitForController(harness.controller, state => state.session?.status === 'paused' && Boolean(state.errorMessage), {
                                timeoutMs: 20000, label: `${name} fail-closed pause`,
                            });
                            if (waitCalls !== 0) recorder.violation(`${name}: unloaded/conflict unexpectedly waited for load`);
                        }
                        await fixture.coordinator.waitForIdle();
                    } finally {
                        harness.controller.dispose();
                    }
                };
                await runIdentityCase('loading-before-decide', 'decide', 'loading');
                await runIdentityCase('loading-before-commit', 'commit', 'loading');
                await runIdentityCase('unloaded-before-decide', 'decide', 'unloaded');
                await runIdentityCase('unloaded-before-commit', 'commit', 'unloaded');
                await runIdentityCase('conflict-before-decide', 'decide', 'conflict');
                await runIdentityCase('conflict-before-commit', 'commit', 'conflict');
                const identitySession = getSpectatorStatus(fixture.seat('tab-a')).session;
                if (identitySession.turnsCompleted !== expectedTurns) recorder.violation(`identity cases turns ${identitySession.turnsCompleted} != ${expectedTurns}`);
                if (fixture.liveChat().messages.length !== 1 + expectedTurns * 2) recorder.violation('identity failure cases created or lost messages');
            } finally {
                fixture.coordinator.stop();
            }
            await epilogue(ctx);
        },
    },
    {
        name: 'authority-orders-takeover-restraint',
        description: 'Takeover during an accepted turn settles through stopping to inactive; epochs and orders revisions advance monotonically; late commits stay rejected; non-owner disconnects stay restrained.',
        liveSupport: 'full',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            const behavior = fixture.provider.behavior;
            const seat = fixture.seat('tab-a');
            await configureAndPlay(fixture, recorder);

            const ensureTabA = async () => {
                const current = getSpectatorStatus(seat).session;
                if (current.status === 'running' && current.controllerId === 'tab-a') return;
                const live = fixture.liveChat();
                await recordedCall(recorder, 'control:play', () => controlSpectator({
                    ...seat, action: 'play', controllerId: 'tab-a', takeControl: true,
                    expectedSessionRevision: current.revision,
                    expectedChatRevision: live.revision, loadToken: live.loadToken,
                }));
            };
            const authorityActions = ['pause', 'configure', 'takeover', 'disconnect', 'second-tab-play', 'nonowner-disconnect'];
            for (const action of authorityActions) {
                await ensureTabA();
                const authoritySession = getSpectatorStatus(seat).session;
                const gate = createGate();
                behavior.holdPilot = gate;
                const decidedAuthority = await decide(fixture, recorder, authoritySession, { tag: `authority-${action}` });
                fixture.coordinator.runOnce();
                await waitForPilotRunning(fixture, decidedAuthority.pilotRunId);
                const messagesBeforeAuthority = fixture.liveChat().messages.length;
                const current = getSpectatorStatus(seat).session;
                if (action === 'configure') {
                    await recordedCall(recorder, 'config', () => configureSpectator({
                        ...seat, controllerId: 'tab-a', orders: `Orders changed during ${action}.`,
                        expectedSessionRevision: current.revision,
                    }));
                } else if (action === 'second-tab-play') {
                    const live = fixture.liveChat();
                    await recordedCall(recorder, 'control:play', () => controlSpectator({
                        ...seat, action: 'play', controllerId: 'tab-b', takeControl: true,
                        expectedSessionRevision: current.revision,
                        expectedChatRevision: live.revision, loadToken: live.loadToken,
                    }));
                } else {
                    const controllerId = action === 'nonowner-disconnect' ? 'tab-b' : 'tab-a';
                    const controlAction = action === 'nonowner-disconnect' ? 'disconnect' : action;
                    await recordedCall(recorder, `control:${controlAction}`, () => controlSpectator({
                        ...seat, action: controlAction, controllerId,
                        expectedSessionRevision: current.revision,
                    }));
                }
                gate.release();
                behavior.holdPilot = null;
                await fixture.coordinator.waitForIdle();
                if (action === 'nonowner-disconnect') {
                    const restrained = getSpectatorStatus(seat).session;
                    if (restrained.status !== 'running' || restrained.controllerId !== 'tab-a') {
                        recorder.violation('non-owner disconnect disturbed the active Pilot session');
                    }
                    await pause(fixture, recorder);
                }
                const authorityConflictStart = recorder.conflicts.length;
                const authorityConflictStarted = performance.now();
                await expectConflict(recorder, 'commit', () => commitPilotTurn({
                    ...seat, authorityEpoch: authoritySession.authorityEpoch, pilotRunId: decidedAuthority.pilotRunId,
                    loadToken: fixture.liveChat().loadToken, profileId: fixture.profile.id,
                }), { code: 'SPECTATOR_STALE_DECISION', reason: 'authority' }, { injectionSeam: `mid-Pilot ${action}` });
                markRecoveredConflicts(recorder, recorder.conflicts.slice(authorityConflictStart), 'stale decision discarded; no message', authorityConflictStarted);
                if (fixture.liveChat().messages.length !== messagesBeforeAuthority) {
                    recorder.violation(`${action}: stale Pilot action committed a message`);
                }
                if (fixture.state.database.prepare('SELECT id FROM multihog_generation_runs WHERE mutation_id = ?')
                    .get(`spectator-turn:${decidedAuthority.pilotRunId}`)) recorder.violation(`${action}: stale Pilot action left a generation`);
                const cleanup = getSpectatorStatus(seat).session;
                if (cleanup.status === 'running' || cleanup.status === 'stepping') {
                    await pause(fixture, recorder, { controllerId: cleanup.controllerId || 'tab-a' });
                }
                await fixture.coordinator.waitForIdle();
            }
            await ensureTabA();

            // The same authority operations during an accepted Narrator turn may
            // settle that one turn, but never append a second player action.
            for (const action of authorityActions) {
                await ensureTabA();
                const narratorSession = getSpectatorStatus(seat).session;
                const spectatorBefore = fixture.liveChat().messages.filter(message => message.extra?.spectator).length;
                const decidedNarrator = await decide(fixture, recorder, narratorSession, { tag: `narrator-${action}` });
                await fixture.coordinator.waitForIdle();
                const narratorGate = createGate();
                behavior.holdNarrator = narratorGate;
                const accepted = await commit(fixture, recorder, narratorSession, decidedNarrator.pilotRunId);
                if (!accepted.committed) recorder.violation(`${action}: Narrator setup did not commit`);
                await waitForNarratorDispatch(fixture);
                const messagesBeforeAction = fixture.liveChat().messages.length;
                const current = getSpectatorStatus(seat).session;
                if (action === 'configure') {
                    await recordedCall(recorder, 'config', () => configureSpectator({
                        ...seat, controllerId: 'tab-a', orders: `Narrator orders ${action}.`,
                        expectedSessionRevision: current.revision,
                    }));
                } else if (action === 'second-tab-play') {
                    const live = fixture.liveChat();
                    await expectConflict(recorder, 'control:play', () => controlSpectator({
                        ...seat, action: 'play', controllerId: 'tab-b', takeControl: true,
                        expectedSessionRevision: current.revision,
                        expectedChatRevision: live.revision, loadToken: live.loadToken,
                    }), { code: 'GENERATION_IN_PROGRESS' }, { injectionSeam: 'mid-Narrator second-tab take-control' });
                } else {
                    const controllerId = action === 'nonowner-disconnect' ? 'tab-b' : 'tab-a';
                    const controlAction = action === 'nonowner-disconnect' ? 'disconnect' : action;
                    await recordedCall(recorder, `control:${controlAction}`, () => controlSpectator({
                        ...seat, action: controlAction, controllerId,
                        expectedSessionRevision: current.revision,
                    }));
                }
                narratorGate.release();
                behavior.holdNarrator = null;
                await fixture.coordinator.waitForIdle();
                const settledNarrator = getSpectatorStatus(seat).session;
                const spectatorAfter = fixture.liveChat().messages.filter(message => message.extra?.spectator).length;
                if (spectatorAfter !== spectatorBefore + 1) recorder.violation(`${action}: expected one accepted spectator turn, got ${spectatorAfter - spectatorBefore}`);
                if (fixture.liveChat().messages.length !== messagesBeforeAction + 1) recorder.violation(`${action}: Narrator turn did not settle exactly once`);
                const expectedStatus = ['pause', 'configure', 'disconnect'].includes(action) ? 'paused'
                    : action === 'takeover' ? 'inactive' : 'running';
                if (settledNarrator.status !== expectedStatus) recorder.violation(`${action}: expected ${expectedStatus}, got ${settledNarrator.status}`);
                if (action === 'second-tab-play') {
                    markRecoveredConflicts(recorder, recorder.conflicts.filter(conflict => conflict.injectionSeam === 'mid-Narrator second-tab take-control'), 'refused; accepted turn settled exactly once', performance.now());
                }
                const messagesBeforeLateNarrator = fixture.liveChat().messages.length;
                const lateNarrator = await commit(fixture, recorder, narratorSession, decidedNarrator.pilotRunId, { retried: true });
                if (!lateNarrator.reused) recorder.violation(`${action}: late accepted commit was not idempotent`);
                if (fixture.liveChat().messages.length !== messagesBeforeLateNarrator) recorder.violation(`${action}: late commit duplicated a turn`);
                const cleanupNarrator = getSpectatorStatus(seat).session;
                if (cleanupNarrator.status === 'running' || cleanupNarrator.status === 'stepping') {
                    await pause(fixture, recorder, { controllerId: cleanupNarrator.controllerId || 'tab-a' });
                }
                await fixture.coordinator.waitForIdle();
            }
            await ensureTabA();

            // Takeover while the Narrator turn is accepted and in flight.
            let session = getSpectatorStatus(seat).session;
            const decided = await decide(fixture, recorder, session, { tag: 'takeover' });
            await fixture.coordinator.waitForIdle();
            const gate = createGate();
            behavior.holdNarrator = gate;
            const committed = await commit(fixture, recorder, session, decided.pilotRunId);
            if (!committed.committed) recorder.violation('takeover setup commit failed');
            await waitForNarratorDispatch(fixture);
            const epochBefore = getSpectatorStatus(seat).session.authorityEpoch;
            const takeover = await recordedCall(recorder, 'control:takeover', () => controlSpectator({
                ...seat, action: 'takeover', expectedSessionRevision: getSpectatorStatus(seat).session.revision,
            }));
            if (takeover.session.status !== 'stopping' || takeover.session.pendingStopTarget !== 'inactive') {
                recorder.violation(`takeover expected stopping->inactive, got ${takeover.session.status}->${takeover.session.pendingStopTarget}`);
            }
            gate.release();
            behavior.holdNarrator = null;
            await fixture.coordinator.waitForIdle();
            const settled = getSpectatorStatus(seat).session;
            if (settled.status !== 'inactive') recorder.violation(`takeover did not settle to inactive: ${settled.status}`);
            if (settled.controllerId) recorder.violation('inactive session still holds a controller_id');
            if (settled.authorityEpoch <= epochBefore) recorder.violation('authority epoch did not advance on takeover');

            // Late commit against the taken-over session: the pilot turn was already committed
            // before the takeover, so production answers with the idempotent reuse (same run,
            // no new message) rather than appending twice or corrupting the session.
            const messagesBeforeLate = fixture.liveChat().messages.length;
            const late = await recordedCall(recorder, 'commit', () => commitPilotTurn({
                ...seat, authorityEpoch: session.authorityEpoch, pilotRunId: decided.pilotRunId,
                loadToken: fixture.liveChat().loadToken, profileId: fixture.profile.id,
            }), { retried: true });
            if (!late.reused) recorder.violation(`late commit after takeover was not an idempotent reuse: ${JSON.stringify({ committed: late.committed, reused: late.reused })}`);
            if (late.generation?.runId !== committed.generation?.runId) recorder.violation('late commit returned a different generation run');
            if (fixture.liveChat().messages.length !== messagesBeforeLate) recorder.violation('late commit appended a message after takeover');

            // Orders edits advance orders_revision monotonically.
            await play(fixture, recorder);
            let previousOrdersRevision = getSpectatorStatus(seat).session.ordersRevision;
            for (let index = 0; index < 3; index++) {
                const configured = await recordedCall(recorder, 'config', () => configureSpectator({
                    ...seat, orders: `restraint-orders-${index}`,
                    expectedSessionRevision: getSpectatorStatus(seat).session.revision,
                }));
                if (configured.session.ordersRevision !== previousOrdersRevision + 1) {
                    recorder.violation(`orders revision ${configured.session.ordersRevision} != ${previousOrdersRevision + 1}`);
                }
                previousOrdersRevision = configured.session.ordersRevision;
                const current = getSpectatorStatus(seat).session;
                if (current.status === 'paused') await play(fixture, recorder, { expectedSessionRevision: current.revision });
            }

            // Restraint: disconnect from a non-owner tab must not pause the running session.
            if (getSpectatorStatus(seat).session.status === 'running') {
                await recordedCall(recorder, 'control:disconnect', () => controlSpectator({
                    database: fixture.database, repository: fixture.state, chats: fixture.chats,
                    chatId: fixture.chatId, action: 'disconnect', controllerId: 'tab-b',
                }));
                if (getSpectatorStatus(seat).session.status !== 'running') recorder.violation('non-owner disconnect paused the session');
            }
            await epilogue(ctx);
        },
    },
    {
        name: 'barrier-failure-detached-job',
        description: 'A non-retryable Narrator failure must barrier-fail the run, stop the session with TURN_BARRIER_FAILED and refuse resume; an abandoned in-flight pilot must be cancelled and detached without zombies.',
        liveSupport: 'degraded',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            const behavior = fixture.provider.behavior;
            const seat = fixture.seat('tab-a');

            // Part A: non-retryable narrator failure -> barrier_failed -> stopped -> resume refused.
            await configureAndPlay(fixture, recorder);
            behavior.failNarrator = new MultihogStateError('Injected non-retryable narrator failure', 'HELPER_OUTPUT_LIMIT', 502);
            const session = getSpectatorStatus(seat).session;
            const decided = await decide(fixture, recorder, session, { tag: 'barrier' });
            await fixture.coordinator.waitForIdle();
            const committed = await commit(fixture, recorder, session, decided.pilotRunId);
            if (!committed.committed) recorder.violation('barrier setup commit failed');
            await fixture.coordinator.waitForIdle();
            behavior.failNarrator = null;
            const inspect = inspectDatabase(fixture);
            if (!inspect.generationRuns.some(run => run.status === 'barrier_failed')) {
                recorder.violation(`no barrier_failed run: ${JSON.stringify(inspect.generationRuns.map(run => run.status))}`);
            }
            if (!inspect.jobs.failed.length) recorder.violation('no failed required job after barrier failure');
            else recorder.counters.barrierFailed++;
            const stopped = getSpectatorStatus(seat).session;
            if (stopped.status !== 'stopped') recorder.violation(`session ${stopped.status} != stopped after barrier failure`);
            if (stopped.stopReason?.code !== 'TURN_BARRIER_FAILED') {
                recorder.violation(`stopReason ${JSON.stringify(stopped.stopReason?.code)} != TURN_BARRIER_FAILED`);
            }
            await expectConflict(recorder, 'control:play', () => controlSpectator({
                ...seat, action: 'play',
                expectedChatRevision: fixture.liveChat().revision, loadToken: fixture.liveChat().loadToken,
            }), { code: 'TURN_BARRIER_FAILED' });
            await epilogue(ctx);

            // Part B (fresh fixture): an abandoned in-flight pilot must be cancelled and
            // detached by pause, leaving no zombie reference behind.
            const fixtureB = createFixture({ seed: ctx.options.seed + 777, providerBehavior: {} });
            const recorderB = createRecorder(`${ctx.scenario}:detached`);
            try {
                const behaviorB = fixtureB.provider.behavior;
                const gateB = createGate();
                behaviorB.holdPilot = gateB;
                const seatB = fixtureB.seat('tab-a');
                await configureAndPlay(fixtureB, recorderB);
                const sessionB = getSpectatorStatus(seatB).session;
                const decidedB = await decide(fixtureB, recorderB, sessionB, { tag: 'detached' });
                fixtureB.coordinator.runOnce();
                await waitForPilotRunning(fixtureB, decidedB.pilotRunId);
                // Never commit: pause abandons the in-flight decision.
                await pause(fixtureB, recorderB);
                gateB.release();
                behaviorB.holdPilot = null;
                await fixtureB.coordinator.waitForIdle();
                const runB = fixtureB.state.getUtilityRun(decidedB.pilotRunId);
                if (runB?.status !== 'cancelled') recorderB.violation(`detached pilot run ${runB?.status} != cancelled`);
                const afterB = getSpectatorStatus(seatB).session;
                if (afterB.status !== 'paused') recorderB.violation(`detached session ${afterB.status} != paused`);
                if (afterB.activePilotRunId) recorderB.violation('detached pilot run still attached (zombie)');
                if (afterB.pendingSubmission) recorderB.violation('detached pending submission not cleared');
                const inspectB = inspectDatabase(fixtureB);
                recordInvariantViolations(recorderB, checkInvariants(fixtureB, inspectB));
                recordInspectMetrics(recorderB, inspectB);
                // Fold part B into this scenario's record.
                recorder.ops.push(...recorderB.ops);
                recorder.conflicts.push(...recorderB.conflicts);
                for (const [key, value] of Object.entries(recorderB.counters)) {
                    if (typeof value === 'number') recorder.counters[key] = (recorder.counters[key] || 0) + value;
                }
                for (const violation of recorderB.violations) recorder.violations.push(violation);
                ctx.detachedInspect = inspectB;
            } finally {
                fixtureB.close();
            }

            // Part C: a separate real manual Tracker run fails while Direct is
            // running. It is not the spectator active_generation_run_id, but the
            // normal turn barrier must still refuse the next Pilot decision.
            const fixtureC = createFixture({ seed: ctx.options.seed + 778, providerBehavior: {} });
            const recorderC = createRecorder(`${ctx.scenario}:detached-manual-job`);
            try {
                const behaviorC = fixtureC.provider.behavior;
                const seatC = fixtureC.seat('tab-a');
                await configureAndPlay(fixtureC, recorderC);
                const liveC = fixtureC.liveChat();
                const manual = fixtureC.chats.queueTrackerTask({
                    chatId: fixtureC.chatId,
                    expectedRevision: liveC.revision,
                    loadToken: liveC.loadToken,
                    mutationId: `detached-manual-${crypto.randomUUID()}`,
                    profileId: fixtureC.profile.id,
                    expectedProfileRevision: fixtureC.profile.revision,
                    options: { mode: 'update' },
                });
                behaviorC.failPurposes = {
                    'state-tracker': new MultihogStateError('Injected detached Tracker failure', 'HELPER_OUTPUT_LIMIT', 502),
                };
                await fixtureC.coordinator.waitForIdle();
                const manualInspect = inspectDatabase(fixtureC);
                const manualRun = manualInspect.generationRuns.find(run => run.id === manual.runId);
                if (!manualRun || !['failed', 'barrier_failed'].includes(manualRun.status)) {
                    recorderC.violation(`detached manual run did not fail: ${JSON.stringify(manualRun)}`);
                }
                if (!manualInspect.jobs.failed.length) recorderC.violation('detached manual run has no failed required job');
                const sessionC = getSpectatorStatus(seatC).session;
                if (sessionC.activeGenerationRunId === manual.runId) recorderC.violation('manual job was incorrectly attached as the spectator turn');
                await expectConflict(recorderC, 'decide', () => requestPilotDecision({
                    ...seatC,
                    coordinator: fixtureC.coordinator,
                    authorityEpoch: sessionC.authorityEpoch,
                    expectedSessionRevision: sessionC.revision,
                    expectedOrdersRevision: sessionC.ordersRevision,
                    expectedChatRevision: fixtureC.liveChat().revision,
                    loadToken: fixtureC.liveChat().loadToken,
                    profileId: fixtureC.profile.id,
                    expectedProfileRevision: fixtureC.profile.revision,
                    ...fixtureC.revisions(),
                    mutationId: `decide-detached-manual-${crypto.randomUUID()}`,
                }), { code: 'TURN_BARRIER_FAILED' }, { injectionSeam: 'detached manual required-job failure' });
                await pause(fixtureC, recorderC);
                const afterC = getSpectatorStatus(seatC).session;
                if (afterC.status !== 'paused' || afterC.activePilotRunId || afterC.activeGenerationRunId || afterC.pendingSubmission) {
                    recorderC.violation(`detached manual failure did not pause cleanly: ${JSON.stringify(afterC)}`);
                }
                recordInvariantViolations(recorderC, checkInvariants(fixtureC, manualInspect));
                recordInspectMetrics(recorderC, manualInspect);
                ctx.detachedManualInspect = manualInspect;
                recorder.ops.push(...recorderC.ops);
                recorder.conflicts.push(...recorderC.conflicts);
                for (const [key, value] of Object.entries(recorderC.counters)) {
                    if (typeof value === 'number') recorder.counters[key] = (recorder.counters[key] || 0) + value;
                }
                for (const violation of recorderC.violations) recorder.violations.push(violation);
            } finally {
                fixtureC.close();
            }
        },
    },
    {
        name: 'image-context-barrier-race',
        description: 'Complete real targeted artwork after Auto Direct queues combat turns but before pre-prompt/prompt-snapshot validation; independent images must never become a turn barrier.',
        liveSupport: 'skip',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            await configureAndPlay(fixture, recorder);
            const subjectIds = new Set();
            for (let turn = 1; turn <= 2; turn++) {
                const seat = fixture.seat('tab-a');
                const session = getSpectatorStatus(seat).session;
                const decided = await decide(fixture, recorder, session, { tag: `image-context-${turn}` });
                await fixture.coordinator.waitForIdle();
                const image = queuePortraitImage(fixture, recorder, `image-context-${turn}`);
                subjectIds.add(image.subject.id);
                const committed = await commit(fixture, recorder, session, decided.pilotRunId, {
                    combatPrefetch: true,
                });
                if (!committed.committed) {
                    recorder.violation(`image-context turn ${turn} did not commit: ${JSON.stringify(committed)}`);
                    break;
                }
                ctx.metrics.firstShotCommits++;
                // No coordinator poll runs between queueGeneration and this real image
                // completion. This is the exact independent-lane/context race window.
                const claimed = fixture.state.images.claim();
                if (!claimed || claimed.id !== image.jobId) {
                    recorder.violation(`image-context turn ${turn} could not claim its real artwork job`);
                    break;
                }
                const completed = fixture.state.images.complete({
                    jobId: claimed.id,
                    leaseToken: claimed.leaseToken,
                    image: { content: Buffer.from([1, 2, 3, turn]), contentType: 'image/png', model: 'flux' },
                });
                recorder.recordOp({
                    op: 'image:complete', endpoint: '/api/multihog/images/complete', ok: completed.status === 'succeeded',
                    status: completed.status === 'succeeded' ? 200 : 409,
                    code: completed.error?.code || null, details: completed.error || null,
                    injectionSeam: `after generation queue, before context jobs (turn ${turn})`, jobId: image.jobId,
                });
                if (completed.status !== 'succeeded' || !completed.output?.applied) {
                    recorder.violation(`image-context turn ${turn} artwork did not apply: ${JSON.stringify(completed)}`);
                    break;
                }
                await fixture.coordinator.waitForIdle();
                const run = fixture.state.getGenerationRun(committed.generation.runId);
                const contextFailure = run.jobs.find(job => job.error?.code === 'GENERATION_INPUT_REVISION_CONFLICT');
                if (contextFailure) {
                    recorder.recordOp({
                        op: 'generation:context', endpoint: '/api/multihog/generation/jobs/complete', ok: false, status: 409,
                        code: contextFailure.error.code, details: contextFailure.error,
                        injectionSeam: `artwork before ${contextFailure.kind} (turn ${turn})`,
                    });
                    recorder.violation(`artwork poisoned ${contextFailure.kind} on turn ${turn}`);
                }
                if (run.status !== 'finalized') {
                    recorder.violation(`image-context turn ${turn} ended ${run.status}, not finalized`);
                    break;
                }
            }
            await pause(fixture, recorder);
            const inspect = await epilogue(ctx);
            if (inspect.session?.turnsCompleted !== 2) {
                recorder.violation(`image-context turnsCompleted ${inspect.session?.turnsCompleted} != 2`);
            }
            if (inspect.messageCount !== 5 || inspect.spectatorMessageCount !== 2) {
                recorder.violation(`image-context message counts ${inspect.messageCount}/${inspect.spectatorMessageCount} != 5/2`);
            }
            if (inspect.imageJobs.length !== 2 || inspect.imageJobs.some(job => job.status !== 'succeeded' || !job.output?.applied)) {
                recorder.violation(`image-context artwork jobs did not both apply: ${JSON.stringify(inspect.imageJobs)}`);
            }
            for (const subjectId of subjectIds) {
                if (!inspect.components.visual?.value?.visualReferences?.[subjectId]) {
                    recorder.violation(`image-context visual reference ${subjectId} was lost`);
                }
            }
        },
    },
    {
        name: 'async-image-map-summary',
        description: 'Real targeted artwork, automatic Map Evolution, and Summaryception-style chat writes overlap an Auto combat turn; late work must not duplicate or overwrite a newer turn.',
        liveSupport: 'skip',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            const behavior = fixture.provider.behavior;
            const imageGate = createGate();
            const narratorGate = createGate();
            const evolutionGate = createGate();
            let finishSummary = null;
            let controllerHarness = null;
            try {
                const siteId = seedAsyncMap(fixture);
                behavior.outputs = { 'map-evolution': '{"noop":true}' };
                behavior.holdNarrator = narratorGate;
                behavior.holds = { 'map-evolution': evolutionGate };
                installImageLane(fixture, imageGate);
                await configureAndPlay(fixture, recorder);
                const image = queuePortraitImage(fixture, recorder, 'async-integrated');
                const seat = fixture.seat('tab-a');
                const session = getSpectatorStatus(seat).session;
                const decided = await decide(fixture, recorder, session, { tag: 'async-integrated' });
                await pumpUntil(fixture, () => fixture.state.getUtilityRun(decided.pilotRunId)?.status === 'succeeded', {
                    label: 'integrated Pilot completion',
                });
                await pumpUntil(fixture, () => imageRow(fixture, image.jobId)?.status === 'running', {
                    label: 'integrated artwork dispatch',
                });
                const committed = await commit(fixture, recorder, session, decided.pilotRunId, { combatPrefetch: true });
                if (!committed.committed) {
                    recorder.violation(`integrated turn did not commit: ${JSON.stringify(committed)}`);
                    return;
                }
                ctx.metrics.firstShotCommits++;
                const runId = committed.generation.runId;
                await pumpUntil(fixture, () => fixture.provider.calls.some(call => call.purpose === 'narrator'), {
                    label: 'integrated Narrator dispatch',
                });
                // The browser defers this save while the server-owned run is active.
                recorder.recordOp({
                    op: 'summary.deferred', endpoint: '/api/chats/save', ok: true, status: 202,
                    injectionSeam: 'Narrator/Map Evolution active; Summaryception save deferred',
                });
                narratorGate.release();
                behavior.holdNarrator = null;
                await pumpUntil(fixture, () => fixture.provider.calls.some(call => call.purpose === 'map-evolution'), {
                    label: 'integrated Map Evolution dispatch',
                });
                // Artwork has an independent lane and may finish while Evolution is held.
                imageGate.release();
                await pumpUntil(fixture, () => ['succeeded', 'failed', 'cancelled'].includes(imageRow(fixture, image.jobId)?.status), {
                    label: 'integrated artwork completion',
                });
                const artwork = imageRow(fixture, image.jobId);
                if (artwork?.status !== 'succeeded') {
                    recorder.violation(`integrated artwork did not complete: ${JSON.stringify(artwork)}`);
                }
                const output = artwork?.output_json ? JSON.parse(artwork.output_json) : null;
                if (!output?.applied) recorder.violation('integrated artwork was not applied to its immutable target');
                evolutionGate.release();
                behavior.holds = {};
                await pumpUntil(fixture, () => fixture.state.getGenerationRun(runId).status === 'finalized', {
                    label: 'integrated required turn barrier',
                });
                // This is the deferred Summaryception metadata + hide write, now using
                // the refreshed loaded identity after the real barrier has finalized.
                saveSummarySnapshot(fixture, recorder, 'async-integrated');
                const evolution = fixture.state.getGenerationRun(runId).jobs.find(job => job.kind === 'map-evolution');
                if (evolution?.status !== 'succeeded') recorder.violation(`Map Evolution did not finish cleanly: ${evolution?.status}`);
                if (!fixture.lore.getMap(siteId)) recorder.violation('Map Evolution lost the seeded site');
                const second = await fullTurn(fixture, recorder, { tag: 'async-after-summary', combatPrefetch: true });
                if (!second.committed.committed) recorder.violation('the turn after summary/artwork did not commit');
                else ctx.metrics.firstShotCommits++;
                await pause(fixture, recorder);

                // A real browser controller must wait for an actual pending
                // Summaryception check before reading revisions and deciding.
                let flushCalled = false;
                fixture.coordinator.start();
                controllerHarness = createHarnessController(fixture, createHarnessFetch(fixture, recorder), {
                    controllerId: 'tab-a', pollMs: 5,
                    flushState: async () => { flushCalled = true; },
                    resolveTurnProfiles: async () => ({ profileId: fixture.profile.id, agentProfileIds: {}, combatPrefetch: true }),
                });
                await controllerHarness.controller.open(fixture.chatId);
                if (!await controllerHarness.controller.saveConfig({ preset: 'roleplay', orders: 'Hold the line through the async storm.' })) {
                    recorder.violation('integrated controller config failed');
                }
                finishSummary = beginSummaryCheck(fixture.chatId);
                const decidesBeforeSummary = recorder.ops.filter(op => op.op === 'decide').length;
                if (!await controllerHarness.controller.step()) {
                    recorder.violation(`integrated controller Step failed: ${controllerHarness.controller.getState().errorMessage}`);
                }
                await delay(60);
                if (flushCalled) recorder.violation('controller crossed the pending summary barrier');
                if (recorder.ops.filter(op => op.op === 'decide').length !== decidesBeforeSummary) {
                    recorder.violation('controller requested a Pilot decision while summarization was pending');
                }
                saveSummarySnapshot(fixture, recorder, 'async-controller-summary');
                finishSummary();
                finishSummary = null;
                await waitForController(controllerHarness.controller, state => state.session?.status === 'paused'
                    && state.session?.turnsCompleted === 3, { label: 'integrated post-summary Step', timeoutMs: 20000 });
                if (!flushCalled) recorder.violation('controller never flushed state after the summary completed');
                ctx.metrics.firstShotCommits++;
                controllerHarness.controller.dispose();
                controllerHarness = null;

                const inspect = inspectDatabase(fixture);
                recordInvariantViolations(recorder, checkInvariants(fixture, inspect));
                recordInspectMetrics(recorder, inspect);
                if (inspect.messageCount !== 7) recorder.violation(`integrated message count ${inspect.messageCount} != 7`);
                if (inspect.spectatorMessageCount !== 3) recorder.violation(`integrated spectator count ${inspect.spectatorMessageCount} != 3`);
                if (inspect.imageJobs.length !== 1) recorder.violation(`integrated image job count ${inspect.imageJobs.length} != 1`);
                if (!inspect.components.visual?.value?.visualReferences?.[image.subject.id]) {
                    recorder.violation('integrated visual reference disappeared after the next turn');
                }
                if (!inspect.chat || !fixture.liveChat().metadata.summaryception) recorder.violation('summary metadata was lost');
                if (fixture.trackerValue().currentMemo !== ASYNC_COMBAT_MEMO) recorder.violation('combat memo changed during integrated async work');
                ctx.finalInspect = inspect;
                await epilogue(ctx);
            } finally {
                finishSummary?.();
                controllerHarness?.controller.dispose();
                imageGate.release();
                narratorGate.release();
                evolutionGate.release();
                behavior.holdNarrator = null;
                behavior.holds = {};
                fixture.coordinator.stop();
            }
        },
    },
    {
        name: 'late-summary-commit-barrier',
        description: 'Summaryception begins after Pilot decision and saves before commit; the controller must wait, reject the old chat revision once, and re-decide without overlapping the generation barrier.',
        liveSupport: 'skip',
        async run(ctx) {
            const { fixture, recorder } = ctx;
            let finishLateSummary = null;
            let lateSummaryStarted = false;
            fixture.coordinator.start();
            const harness = createHarnessController(fixture, createHarnessFetch(fixture, recorder), {
                controllerId: 'tab-a', pollMs: 5,
                resolveTurnProfiles: async () => {
                    if (!lateSummaryStarted) {
                        lateSummaryStarted = true;
                        finishLateSummary = beginSummaryCheck(fixture.chatId);
                    }
                    return { profileId: fixture.profile.id, agentProfileIds: {}, combatPrefetch: true };
                },
            });
            try {
                await harness.controller.open(fixture.chatId);
                if (!await harness.controller.saveConfig({ preset: 'roleplay', orders: 'Preserve the summary barrier.' })) {
                    recorder.violation(`late-summary config failed: ${harness.controller.getState().errorMessage}`);
                }
                if (!await harness.controller.step()) recorder.violation(`late-summary step failed: ${harness.controller.getState().errorMessage}`);
                await waitForController(harness.controller, state => Boolean(finishLateSummary && state.session?.activePilotRunId), {
                    label: 'late summary before commit', timeoutMs: 20000,
                });
                const commitsBefore = recorder.ops.filter(op => op.op === 'commit').length;
                await delay(60);
                if (recorder.ops.filter(op => op.op === 'commit').length !== commitsBefore) {
                    recorder.violation('controller committed while the late summary was pending');
                }
                saveSummarySnapshot(fixture, recorder, 'late-summary-commit');
                finishLateSummary();
                finishLateSummary = null;
                await waitForController(harness.controller, state => state.session?.status === 'paused'
                    && state.session?.turnsCompleted === 1, { label: 'late-summary re-decide recovery', timeoutMs: 20000 });
                const stale = recorder.conflicts.filter(conflict => conflict.code === 'SPECTATOR_STALE_DECISION'
                    && conflict.reason === 'chat-revision');
                if (stale.length !== 1) recorder.violation(`expected one late-summary chat-revision conflict, got ${JSON.stringify(stale)}`);
                if (recorder.ops.filter(op => op.op === 'commit').length - commitsBefore !== 2
                    || recorder.ops.filter(op => op.op === 'decide').length !== 2) {
                    recorder.violation('late summary did not produce exactly one stale commit and one clean re-decide');
                }
                if (fixture.liveChat().messages.length !== 3 || !fixture.liveChat().metadata.summaryception) {
                    recorder.violation('late-summary recovery lost the message or summary metadata');
                }
                if (harness.controller.getState().errorMessage) recorder.violation(`late-summary recovery error: ${harness.controller.getState().errorMessage}`);
                markRecoveredConflicts(recorder, stale, 'wait for summary, reject old revision, re-decide', performance.now());
                ctx.metrics.retryRecoveredCommits++;
                await epilogue(ctx);
            } finally {
                finishLateSummary?.();
                harness.controller.dispose();
                fixture.coordinator.stop();
            }
        },
    },
    {
        name: 'crash-reload-recovery',
        description: 'Kill disposable servers during Pilot, Narrator, Map Evolution, and artwork work; refresh real browser controllers and verify durable exactly-once recovery or fail-closed disconnect.',
        liveSupport: 'skip',
        async run(ctx) {
            const { recorder } = ctx;
            let fixture = ctx.fixture;
            const behavior = fixture.providerBehavior;
            const gates = [];
            let controllerHarness = null;
            const refreshController = async () => {
                controllerHarness?.controller.dispose();
                controllerHarness = createHarnessController(fixture, createHarnessFetch(fixture, recorder), {
                    controllerId: 'tab-a', pollMs: 5,
                    resolveTurnProfiles: async () => ({ profileId: fixture.profile.id, agentProfileIds: {}, combatPrefetch: true }),
                });
                await controllerHarness.controller.open(fixture.chatId);
                return controllerHarness.controller;
            };
            try {
                // 1. Kill the server while the real Pilot utility stream is running.
                const pilotGate = createGate();
                gates.push(pilotGate);
                behavior.holdPilot = pilotGate;
                await configureAndPlay(fixture, recorder);
                let session = getSpectatorStatus(fixture.seat('tab-a')).session;
                const pilotDecision = await decide(fixture, recorder, session, { tag: 'crash-pilot' });
                fixture.coordinator.start();
                await waitForPilotRunning(fixture, pilotDecision.pilotRunId);
                await crashAndReopen(ctx, { gates: [pilotGate], seam: 'Pilot utility stream' });
                fixture = ctx.fixture;
                driveExpiredLeaseRecovery(fixture, recorder, 'expired Pilot lease');
                await pumpUntil(fixture, () => fixture.state.getUtilityRun(pilotDecision.pilotRunId)?.status === 'failed', {
                    label: 'Pilot fail-closed lease recovery', timeoutMs: 20000,
                });
                session = getSpectatorStatus(fixture.seat('tab-a')).session;
                if (session.status !== 'stopped' || session.stopReason?.code !== 'UTILITY_LEASE_EXPIRED'
                    || session.activePilotRunId || session.activeGenerationRunId || session.turnsCompleted !== 0) {
                    recorder.violation(`killed Pilot did not fail closed: ${JSON.stringify(session)}`);
                }

                // Refresh sees the durable stop, then an explicit new Step resumes with a
                // new Pilot identity. The killed decision must never commit late.
                let controller = await refreshController();
                if (controller.getState().session?.status !== 'stopped') {
                    recorder.violation('browser refresh hid the durable Pilot failure');
                }
                fixture.coordinator.start();
                if (!await controller.step()) recorder.violation(`post-crash Step failed: ${controller.getState().errorMessage}`);
                await waitForController(controller, state => state.session?.status === 'paused'
                    && state.session?.turnsCompleted === 1, { label: 'post-Pilot crash resume', timeoutMs: 20000 });
                const utilityRuns = fixture.database.prepare('SELECT id, status FROM multihog_utility_runs ORDER BY created_at').all();
                if (utilityRuns.length !== 2 || utilityRuns[0].id !== pilotDecision.pilotRunId
                    || utilityRuns[0].status !== 'failed' || utilityRuns[1].status !== 'succeeded') {
                    recorder.violation(`post-crash Pilot identities are not exactly failed-old/succeeded-new: ${JSON.stringify(utilityRuns)}`);
                }
                if (fixture.liveChat().messages.length !== 3) recorder.violation('post-crash resume duplicated or lost a turn');
                ctx.metrics.firstShotCommits++;
                controller.dispose();
                controllerHarness = null;

                // 2. Kill Narrator streaming, refresh before restart, and retry the same run.
                const narratorGate = createGate();
                gates.push(narratorGate);
                behavior.holdNarrator = narratorGate;
                session = getSpectatorStatus(fixture.seat('tab-a')).session;
                if (session.status !== 'running') session = (await play(fixture, recorder)).session;
                const narratorDecision = await decide(fixture, recorder, session, { tag: 'crash-narrator' });
                await fixture.coordinator.waitForIdle();
                const narratorCommit = await commit(fixture, recorder, session, narratorDecision.pilotRunId, { combatPrefetch: true });
                if (!narratorCommit.committed) throw new Error(`Narrator crash setup did not commit: ${JSON.stringify(narratorCommit)}`);
                ctx.metrics.firstShotCommits++;
                const narratorRunId = narratorCommit.generation.runId;
                await pumpUntil(fixture, () => fixture.provider.calls.some(call => call.purpose === 'narrator')
                    && fixture.state.getGenerationRun(narratorRunId).jobs.find(job => job.kind === 'narrator')?.status === 'running', {
                    label: 'Narrator crash window',
                });
                await crashAndReopen(ctx, { gates: [narratorGate], seam: 'Narrator stream' });
                fixture = ctx.fixture;
                controller = await refreshController();
                const stopping = controller.getState().session;
                if (!['stopping', 'paused'].includes(stopping?.status) || stopping?.activeGenerationRunId !== narratorRunId) {
                    recorder.violation(`browser refresh did not disconnect the killed Narrator cleanly: ${JSON.stringify(stopping)}`);
                }
                driveExpiredLeaseRecovery(fixture, recorder, 'expired Narrator lease');
                await pumpUntil(fixture, () => fixture.state.getGenerationRun(narratorRunId).status === 'finalized', {
                    label: 'Narrator retry after browser refresh', timeoutMs: 20000,
                });
                await waitForController(controller, state => state.session?.status === 'paused'
                    && state.session?.turnsCompleted === 2, { label: 'Narrator refresh recovery', timeoutMs: 20000 });
                if (fixture.liveChat().messages.length !== 5) recorder.violation('Narrator restart duplicated or lost a message');
                controller.dispose();
                controllerHarness = null;

                // 3. Hold the real post-turn Map Evolution agent, kill it, and refresh.
                const siteId = seedAsyncMap(fixture);
                const evolutionGate = createGate();
                gates.push(evolutionGate);
                behavior.outputs = { 'map-evolution': '{"noop":true}' };
                behavior.holds = { 'map-evolution': evolutionGate };
                session = getSpectatorStatus(fixture.seat('tab-a')).session;
                if (session.status !== 'running') session = (await play(fixture, recorder)).session;
                const evolutionDecision = await decide(fixture, recorder, session, { tag: 'crash-evolution' });
                await fixture.coordinator.waitForIdle();
                const evolutionCommit = await commit(fixture, recorder, session, evolutionDecision.pilotRunId, { combatPrefetch: true });
                if (!evolutionCommit.committed) throw new Error('Map Evolution crash setup did not commit');
                ctx.metrics.firstShotCommits++;
                const evolutionRunId = evolutionCommit.generation.runId;
                await pumpUntil(fixture, () => fixture.provider.calls.some(call => call.purpose === 'map-evolution')
                    && fixture.state.getGenerationRun(evolutionRunId).jobs.find(job => job.kind === 'map-evolution')?.status === 'running', {
                    label: 'Map Evolution crash window',
                });
                await crashAndReopen(ctx, { gates: [evolutionGate], seam: 'Map Evolution stream' });
                fixture = ctx.fixture;
                controller = await refreshController();
                driveExpiredLeaseRecovery(fixture, recorder, 'expired Map Evolution lease');
                await pumpUntil(fixture, () => fixture.state.getGenerationRun(evolutionRunId).status === 'finalized', {
                    label: 'Map Evolution retry after browser refresh', timeoutMs: 20000,
                });
                await waitForController(controller, state => state.session?.status === 'paused'
                    && state.session?.turnsCompleted === 3, { label: 'Map Evolution refresh recovery', timeoutMs: 20000 });
                if (!fixture.lore.getMap(siteId)) recorder.violation('Map Evolution restart lost the seeded site');
                const evolutionJob = fixture.state.getGenerationRun(evolutionRunId).jobs.find(job => job.kind === 'map-evolution');
                if (evolutionJob?.status !== 'succeeded') recorder.violation(`Map Evolution retry ended ${evolutionJob?.status}`);
                controller.dispose();
                controllerHarness = null;

                // 4. Kill the independent artwork fetch, refresh, and retry its real lease.
                const imageGate = createGate();
                gates.push(imageGate);
                installImageLane(fixture, imageGate);
                const image = queuePortraitImage(fixture, recorder, 'crash-image');
                await pumpUntil(fixture, () => imageRow(fixture, image.jobId)?.status === 'running', {
                    label: 'artwork crash window',
                });
                await crashAndReopen(ctx, { gates: [imageGate], seam: 'artwork fetch' });
                fixture = ctx.fixture;
                controller = await refreshController();
                driveExpiredLeaseRecovery(fixture, recorder, 'expired artwork lease');
                await pumpUntil(fixture, () => ['succeeded', 'failed', 'cancelled'].includes(imageRow(fixture, image.jobId)?.status), {
                    label: 'artwork retry after server restart', timeoutMs: 20000,
                });
                const recoveredImage = imageRow(fixture, image.jobId);
                const recoveredOutput = recoveredImage?.output_json ? JSON.parse(recoveredImage.output_json) : null;
                if (recoveredImage?.status !== 'succeeded' || !recoveredOutput?.applied) {
                    recorder.violation(`artwork did not recover exactly once: ${JSON.stringify(recoveredImage)}`);
                }
                controller.dispose();
                controllerHarness = null;

                // The same Auto combat campaign must still accept a clean turn afterwards.
                const finalTurn = await fullTurn(fixture, recorder, { tag: 'after-crash-storm', combatPrefetch: true });
                if (!finalTurn.committed.committed) recorder.violation('Auto combat did not continue after the crash storm');
                else ctx.metrics.firstShotCommits++;
                await pause(fixture, recorder);

                // 5. Disposal without open/pagehide must not leave an unattended Auto loop.
                const disposeGate = createGate();
                gates.push(disposeGate);
                behavior.holdPilot = disposeGate;
                controller = await refreshController();
                const disconnectsBeforeDispose = recorder.ops.filter(op => op.op === 'control:disconnect').length;
                const messagesBeforeDispose = fixture.liveChat().messages.length;
                fixture.coordinator.start();
                if (!await controller.play()) recorder.violation(`dispose setup could not start Auto: ${controller.getState().errorMessage}`);
                await waitForController(controller, state => Boolean(state.session?.activePilotRunId), {
                    label: 'dispose Pilot in flight',
                });
                await waitForPilotRunning(fixture, controller.getState().session.activePilotRunId);
                controller.dispose();
                controllerHarness = null;
                disposeGate.release();
                behavior.holdPilot = null;
                await pumpUntil(fixture, () => {
                    const current = getSpectatorStatus(fixture.seat('tab-a')).session;
                    return current.status === 'paused' && !current.activePilotRunId && !current.activeGenerationRunId
                        && recorder.ops.filter(op => op.op === 'control:disconnect').length === disconnectsBeforeDispose + 1;
                }, { label: 'real controller dispose disconnect', timeoutMs: 20000 });
                if (fixture.liveChat().messages.length !== messagesBeforeDispose) {
                    recorder.violation('disposed controller committed an orphaned Pilot turn');
                }
                const inspect = await epilogue(ctx);
                if (inspect.session?.turnsCompleted !== 4 || inspect.messageCount !== 9 || inspect.spectatorMessageCount !== 4) {
                    recorder.violation(`crash storm turn/message mismatch: ${JSON.stringify({
                        turns: inspect.session?.turnsCompleted, messages: inspect.messageCount, spectator: inspect.spectatorMessageCount,
                    })}`);
                }
                if (inspect.generationRuns.length !== 4 || inspect.generationRuns.some(run => run.status !== 'finalized')) {
                    recorder.violation(`crash storm generation runs are not exactly four finalized runs: ${JSON.stringify(inspect.generationRuns)}`);
                }
                if (inspect.imageJobs.length !== 1 || inspect.imageJobs[0].status !== 'succeeded') {
                    recorder.violation(`crash storm duplicated artwork jobs: ${JSON.stringify(inspect.imageJobs)}`);
                }
                if (fixture.trackerValue().currentMemo !== ASYNC_COMBAT_MEMO) recorder.violation('combat memo changed across server kills');
            } finally {
                controllerHarness?.controller.dispose();
                for (const gate of gates) gate.release();
                fixture.providerBehavior.holdPilot = null;
                fixture.providerBehavior.holdNarrator = null;
                fixture.providerBehavior.holds = {};
                fixture.coordinator.stop();
            }
        },
    },
    {
        name: 'chaos-combat-fuzz',
        description: 'Seeded fuzz over decide/commit/pause/config/metadata/cross-tab/component operations plus disposable server kills and real browser refreshes, with invariant checks after every operation.',
        liveSupport: 'degraded',
        async run(ctx) {
            const { recorder, options: opts } = ctx;
            let fixture = ctx.fixture;
            const random = createSeededRandom(`${opts.seed}:chaos-fuzz`);
            const behavior = fixture.provider.behavior;
            let pilotIndex = 0;
            behavior.pilot = () => {
                pilotIndex++;
                return `Thought: considering move ${pilotIndex}.\nAction: I take varied action number ${pilotIndex} among the pews.`;
            };
            const seat = fixture.seat('tab-a');
            await configureAndPlay(fixture, recorder);
            let lastChatRevision = fixture.liveChat().revision;
            let lastSessionRevision = getSpectatorStatus(seat).session.revision;

            const ensureRunning = async () => {
                const current = getSpectatorStatus(seat).session;
                if (current.status !== 'running' && current.status !== 'stepping') await play(fixture, recorder);
            };

            const ops = [
                async function opFullTurn(tag) {
                    await ensureRunning();
                    await fullTurn(fixture, recorder, { tag });
                },
                async function opMetadataBumpMidPilot(tag) {
                    await ensureRunning();
                    const gate = createGate();
                    behavior.holdPilot = gate;
                    const session = getSpectatorStatus(seat).session;
                    const decided = await decide(fixture, recorder, session, { tag: `fuzz-meta-${tag}` });
                    fixture.coordinator.runOnce();
                    await waitForPilotRunning(fixture, decided.pilotRunId);
                    await bumpChatMetadata(fixture, recorder, `fuzz-${tag}`);
                    gate.release();
                    behavior.holdPilot = null;
                    await fixture.coordinator.waitForIdle();
                    await expectConflict(recorder, 'commit', () => commitPilotTurn({
                        ...seat, authorityEpoch: session.authorityEpoch, pilotRunId: decided.pilotRunId,
                        loadToken: fixture.liveChat().loadToken, profileId: fixture.profile.id,
                    }), { code: 'SPECTATOR_STALE_DECISION', reason: 'chat-revision' });
                },
                async function opDuplicateCommit(tag) {
                    await ensureRunning();
                    const session = getSpectatorStatus(seat).session;
                    const decided = await decide(fixture, recorder, session, { tag: `fuzz-duplicate-${tag}` });
                    await fixture.coordinator.waitForIdle();
                    const first = await commit(fixture, recorder, session, decided.pilotRunId);
                    if (!first.committed) {
                        recorder.violation(`fuzz duplicate setup did not commit: ${tag}`);
                        return;
                    }
                    ctx.metrics.firstShotCommits++;
                    const messagesBefore = fixture.liveChat().messages.length;
                    const duplicate = await commit(fixture, recorder, session, decided.pilotRunId, { retried: true });
                    if (!duplicate.reused || duplicate.generation?.runId !== first.generation?.runId) {
                        recorder.violation(`fuzz duplicate commit was not idempotent: ${tag}`);
                        recorder.counters.duplicateTurnCount++;
                    }
                    if (fixture.liveChat().messages.length !== messagesBefore) {
                        recorder.violation(`fuzz duplicate commit appended a message: ${tag}`);
                        recorder.counters.duplicateTurnCount++;
                    }
                    await fixture.coordinator.waitForIdle();
                },
                async function opPauseResume() {
                    const current = getSpectatorStatus(seat).session;
                    if (current.status === 'running' || current.status === 'stepping') await pause(fixture, recorder);
                    await ensureRunning();
                },
                async function opCrossTabPlay() {
                    await ensureRunning();
                    await expectConflict(recorder, 'control:play', () => controlSpectator({
                        database: fixture.database, repository: fixture.state, chats: fixture.chats,
                        chatId: fixture.chatId, action: 'play', controllerId: 'tab-b',
                        expectedChatRevision: fixture.liveChat().revision, loadToken: fixture.liveChat().loadToken,
                    }), { code: 'SPECTATOR_AUTHORITY_CONFLICT' });
                },
                async function opStaleConfig(tag) {
                    const current = getSpectatorStatus(seat).session;
                    await expectConflict(recorder, 'config', () => configureSpectator({
                        ...seat, orders: `fuzz-stale-${tag}`,
                        expectedSessionRevision: Math.max(0, current.revision - 1),
                    }), { code: 'REVISION_CONFLICT' });
                },
                async function opComponentBump(tag) {
                    const tracker = fixture.state.getComponent('campaign', fixture.chatId, 'tracker');
                    fixture.state.commitComponent({
                        scope: 'campaign', scopeId: fixture.chatId, component: 'tracker',
                        expectedRevision: tracker.revision, mutationId: `fuzz-component-${tag}-${crypto.randomUUID()}`,
                        operations: [{ type: 'set', path: 'quests', value: [{ title: `Fuzz quest ${tag}`, status: 'active' }] }],
                    });
                },
                async function opServerCrashRestart(tag) {
                    await ensureRunning();
                    const gate = createGate();
                    behavior.holdNarrator = gate;
                    const session = getSpectatorStatus(seat).session;
                    const decided = await decide(fixture, recorder, session, { tag: `fuzz-crash-${tag}` });
                    await fixture.coordinator.waitForIdle();
                    const committed = await commit(fixture, recorder, session, decided.pilotRunId, { combatPrefetch: true });
                    if (!committed.committed) {
                        recorder.violation(`fuzz crash setup did not commit: ${tag}`);
                        return;
                    }
                    ctx.metrics.firstShotCommits++;
                    const runId = committed.generation.runId;
                    await pumpUntil(fixture, () => fixture.provider.calls.some(call => call.purpose === 'narrator')
                        && fixture.state.getGenerationRun(runId).jobs.find(job => job.kind === 'narrator')?.status === 'running', {
                        label: `fuzz Narrator crash window ${tag}`,
                    });
                    await crashAndReopen(ctx, { gates: [gate], seam: `seeded chaos server kill ${tag}` });
                    fixture = ctx.fixture;
                    Object.assign(seat, fixture.seat('tab-a'));
                    driveExpiredLeaseRecovery(fixture, recorder, `fuzz expired Narrator lease ${tag}`);
                    await pumpUntil(fixture, () => fixture.state.getGenerationRun(runId).status === 'finalized', {
                        label: `fuzz Narrator restart recovery ${tag}`, timeoutMs: 20000,
                    });
                },
                async function opBrowserRefresh(tag) {
                    const harness = createHarnessController(fixture, createHarnessFetch(fixture, recorder), {
                        controllerId: 'tab-a', pollMs: 5,
                    });
                    try {
                        await harness.controller.open(fixture.chatId);
                        recorder.recordOp({
                            op: 'browser:refresh', endpoint: 'disposable://browser/refresh', ok: true, status: 200,
                            progress: true, injectionSeam: `seeded chaos browser refresh ${tag}`,
                        });
                        const current = getSpectatorStatus(seat).session;
                        if (['running', 'stepping'].includes(current.status) || current.activePilotRunId || current.activeGenerationRunId) {
                            recorder.violation(`fuzz browser refresh ${tag} left active control: ${JSON.stringify(current)}`);
                        }
                    } finally {
                        harness.controller.dispose();
                    }
                },
                async function opDisconnectFlap() {
                    const current = getSpectatorStatus(seat).session;
                    if (current.status === 'running' || current.status === 'stepping') {
                        await recordedCall(recorder, 'control:disconnect', () => controlSpectator({
                            ...seat, action: 'disconnect',
                        }));
                    }
                    await ensureRunning();
                },
            ];

            for (let index = 0; index < opts.fuzzTurns; index++) {
                const op = ops[Math.floor(random() * ops.length)];
                const tag = `${index}`;
                await delay(Math.floor(random() * 20));
                try {
                    await op(tag);
                } catch (error) {
                    recorder.violation(`fuzz op ${op.name} (${tag}) threw unexpectedly: ${error?.code || error?.message}`);
                }
                behavior.holdPilot = null;
                behavior.holdNarrator = null;
                await fixture.coordinator.waitForIdle();
                // Reconcile through the real status path before sampling durable
                // pointers; terminal runs are cleared by that production read.
                getSpectatorStatus(seat);
                const inspect = inspectDatabase(fixture);
                recordInvariantViolations(recorder, checkInvariants(fixture, inspect, { lastChatRevision, lastSessionRevision })
                    .map(message => `fuzz ${tag}/${op.name}: ${message}`));
                recordInspectMetrics(recorder, inspect);
                lastChatRevision = inspect.chat?.revision ?? lastChatRevision;
                lastSessionRevision = inspect.session?.revision ?? lastSessionRevision;
            }
            // A real controller loading flap at the decide seam must wait for the
            // loaded identity and finish one clean turn, not exit its runLoop.
            const liveBeforeFlap = fixture.liveChat();
            let flapIdentity = { state: 'loaded', chatId: fixture.chatId, revision: liveBeforeFlap.revision, loadToken: liveBeforeFlap.loadToken, conflict: null };
            let flapWaits = 0;
            const flapMessagesBefore = fixture.liveChat().messages.length;
            const flap = createHarnessController(fixture, createHarnessFetch(fixture, recorder), {
                controllerId: 'tab-a',
                pollMs: 10,
                identityOverride: () => ({ ...flapIdentity }),
                resolvePilotProfile: async () => {
                    flapIdentity = { state: 'loading', chatId: fixture.chatId, revision: 0, loadToken: '', conflict: null };
                    return { id: fixture.profile.id, revision: fixture.profile.revision };
                },
                waitLoadedChat: async () => {
                    flapWaits++;
                    const ready = fixture.liveChat();
                    flapIdentity = { state: 'loaded', chatId: fixture.chatId, revision: ready.revision, loadToken: ready.loadToken, conflict: null };
                    return flapIdentity;
                },
            });
            fixture.coordinator.start();
            try {
                await flap.controller.open(fixture.chatId);
                await flap.controller.saveConfig({ preset: 'roleplay', orders: 'Hold the line.' });
                await flap.controller.step();
                await waitForController(flap.controller, state => state.session?.status === 'paused'
                    && fixture.liveChat().messages.length === flapMessagesBefore + 2, {
                    timeoutMs: 20000, label: 'chaos loading flap recovery',
                });
                if (flapWaits < 1) recorder.violation('chaos loading flap never waited for the loaded chat');
                if (flap.controller.getState().errorMessage) recorder.violation(`chaos loading flap error: ${flap.controller.getState().errorMessage}`);
                ctx.metrics.firstShotCommits++;
            } finally {
                flap.controller.dispose();
                fixture.coordinator.stop();
            }
            const flapInspect = inspectDatabase(fixture);
            lastChatRevision = flapInspect.chat?.revision ?? lastChatRevision;
            lastSessionRevision = flapInspect.session?.revision ?? lastSessionRevision;
            for (const conflict of recorder.conflicts) {
                if (conflict.status >= 500) recorder.violation(`fuzz saw a 5xx: ${JSON.stringify(conflict)}`);
            }
            const tracker = fixture.trackerValue();
            if (tracker.currentMemo !== COMBAT_MEMO) recorder.violation('combat memo did not survive the fuzz storm');
            if (tracker.playerCharacter?.bio !== PLAYER_BIO) recorder.violation('player bio did not survive the fuzz storm');
            recorder.note(`chaos serverCrashes=${recorder.ops.filter(op => op.op === 'server:crash-reopen').length} browserRefreshes=${recorder.ops.filter(op => op.op === 'browser:refresh').length}`);
            const finalInspect = await epilogue(ctx, { lastChatRevision, lastSessionRevision });
            if (finalInspect.session?.turnsCompleted !== finalInspect.spectatorMessageCount
                || finalInspect.generationRuns.length !== finalInspect.spectatorMessageCount
                || finalInspect.generationRuns.some(run => run.status !== 'finalized')) {
                recorder.violation(`fuzz turn/generation mismatch: ${JSON.stringify({
                    turns: finalInspect.session?.turnsCompleted,
                    spectator: finalInspect.spectatorMessageCount,
                    runs: finalInspect.generationRuns.map(run => run.status),
                })}`);
            }
        },
    },
];
