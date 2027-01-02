import { waitForSummaryChecks } from './summaryception-work.js';
import { generateUuid } from './uuid.js';
import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { isCombatTrackerRefreshDeferred } from './combat-slice-gate.js';
import {
    commitSpectatorTurn,
    configureSpectator,
    controlSpectator,
    getSpectatorStatus,
    requestSpectatorDecision,
    sendSpectatorDisconnectBeacon,
} from './spectator-client.js';
import { multihogFetch } from './api-fetch.js';

const TAB_ID_STORAGE_KEY = 'multihog_spectator_tab_id';
const POLL_INTERVAL_MS = 400;
const MAX_DECISION_CONFLICT_RETRIES = 3;

export function getOrCreateSpectatorTabId(storage = globalThis.sessionStorage) {
    try {
        const existing = storage?.getItem?.(TAB_ID_STORAGE_KEY);
        if (existing && typeof existing === 'string' && existing.length <= 128) return existing;
        const created = generateUuid();
        storage?.setItem?.(TAB_ID_STORAGE_KEY, created);
        return created;
    } catch {
        return generateUuid();
    }
}

async function defaultGetJobsStatus(chatId, { headers, fetchImpl, signal } = {}) {
    const response = await multihogFetch(`/api/multihog/jobs/status?chatId=${encodeURIComponent(chatId)}`, {
        method: 'GET',
        cache: 'no-store',
        headers,
        fetchImpl,
        signal,
    });
    if (!response.ok) throw new Error(`Could not read the turn barrier (HTTP ${response.status}).`);
    const status = await response.json();
    if (!status || typeof status.generationReady !== 'boolean' || !Array.isArray(status.failed)) {
        throw new Error('The turn barrier returned an invalid status response.');
    }
    return status;
}

function defaultIsSmoothStreaming() {
    return Boolean(globalThis.document?.documentElement?.classList?.contains?.('rt-smooth-streaming'));
}

/**
 * Browser-side Direct controller.
 *
 * SQLite holds authoritative session status, orders, and turn locks.
 * This controller owns only the tab-scoped controller ID, cancellable polling
 * timers, advance mode (Manual vs Auto), scrollback lock / unseen tracking,
 * and intent submission.
 */
export function createSpectatorController({
    getIdentity = getChatIdentity,
    getViewSignal = getChatViewSignal,
    getHeaders = () => ({}),
    readState,
    refreshState = async () => {},
    waitLoadedChat = null,
    flushState = async () => {},
    resolvePilotProfile,
    resolveTurnProfiles,
    observeGeneration = async () => {},
    getJobsStatus = defaultGetJobsStatus,
    isSmoothStreaming = defaultIsSmoothStreaming,
    isCombatRevealPending = isCombatTrackerRefreshDeferred,
    doc = globalThis.document,
    client = {
        getSpectatorStatus,
        configureSpectator,
        controlSpectator,
        requestSpectatorDecision,
        commitSpectatorTurn,
        sendSpectatorDisconnectBeacon,
    },
    view = {},
    storage = globalThis.sessionStorage,
    pollMs = POLL_INTERVAL_MS,
    timers = globalThis,
} = {}) {
    const controllerId = getOrCreateSpectatorTabId(storage);
    let session = null;
    let character = { name: 'Player', hasPersona: false };
    let suggestedObjective = '';
    let activeChatId = null;
    let drawerOpen = false;
    let busy = false;
    let viewEpoch = 0;
    let errorMessage = '';
    let settlePollErrorMessage = '';
    let advanceMode = 'manual';
    let waitingSmoothStream = false;
    let revealAutoActive = false;
    let revealCleanup = null;
    let revealPromise = null;
    let loopToken = 0;
    let pollTimer = null;
    let delayCancel = null;
    let disposed = false;
    let disconnectBeaconSent = false;

    // Independent scrollback state — browsing history never advances time or submits a turn.
    let scrolledUp = false;
    let firstUnseenMessageId = null;
    let unseenCount = 0;
    const seenUnseenIds = new Set();

    function snapshot() {
        return {
            chatId: activeChatId,
            controllerId,
            session,
            character,
            suggestedObjective,
            drawerOpen,
            busy,
            errorMessage,
            advanceMode,
            waitingSmoothStream,
            revealAutoActive,
            scrolledUp,
            firstUnseenMessageId,
            unseenCount,
        };
    }

    let source, streamRun, previewFrame;
    function syncStream(runId) {
        if (streamRun === runId || !globalThis.EventSource) return;
        source?.close();
        if (previewFrame != null) cancelAnimationFrame(previewFrame);
        previewFrame = null;
        streamRun = runId;
        if (!runId) return;
        source = new EventSource('/api/multihog/utility/' + encodeURIComponent(runId) + '/preview');
        source.addEventListener('pilot:preview', event => {
            if (streamRun !== runId || session?.activePilotRunId !== runId || disposed) return;
            const { thought, text, thinking } = JSON.parse(event.data);
            session = { ...session, pilotStatus: 'running', pilotStreamText: text,
                pilotStreamThought: thought, pilotStreamReasoning: thinking };
            previewFrame ??= requestAnimationFrame(() => {
                previewFrame = null;
                emit();
            });
        });
    }

    function emit() {
        syncStream(!disposed && ['queued', 'running'].includes(session?.pilotStatus) ? session.activePilotRunId : null);
        if (!disposed) view.onChange?.(snapshot());
    }

    function clearTimers() {
        if (pollTimer !== null) {
            timers.clearTimeout?.(pollTimer);
            pollTimer = null;
        }
        if (delayCancel) {
            delayCancel();
            delayCancel = null;
        }
    }

    function cancelLoop() {
        loopToken++;
        clearTimers();
    }

    function cancellableWait(ms, token) {
        if (ms <= 0 || token !== loopToken) return Promise.resolve();
        return new Promise(resolve => {
            const finish = () => {
                timers.clearTimeout?.(id);
                if (delayCancel === finish) delayCancel = null;
                resolve();
            };
            const id = timers.setTimeout(finish, ms);
            delayCancel = finish;
        });
    }

    function isTurnRevealPending(chatId = activeChatId) {
        return Boolean(isSmoothStreaming?.() || (chatId && isCombatRevealPending?.(chatId)));
    }

    function clearRevealHold({ notify = false } = {}) {
        if (revealCleanup) {
            revealCleanup({ notify });
            return;
        }
        if (waitingSmoothStream || revealAutoActive) {
            waitingSmoothStream = false;
            revealAutoActive = false;
            if (notify && !disposed) emit();
        }
    }

    function ensureRevealHold(chatId = activeChatId) {
        if (!chatId || disposed || activeChatId !== chatId || !isTurnRevealPending(chatId)) {
            clearRevealHold({ notify: false });
            return Promise.resolve();
        }
        if (revealPromise) return revealPromise;
        waitingSmoothStream = true;
        revealPromise = new Promise(resolve => {
            let done = false;
            let timerId = null;
            const cleanup = ({ notify = true } = {}) => {
                if (done) return;
                done = true;
                doc?.removeEventListener?.('rt_smooth_streaming_sync', onSync);
                doc?.removeEventListener?.('rt_combat_reveal_sync', onSync);
                if (timerId !== null) timers.clearTimeout?.(timerId);
                if (revealCleanup === cleanup) {
                    revealCleanup = null;
                    revealPromise = null;
                }
                waitingSmoothStream = false;
                revealAutoActive = false;
                if (notify && !disposed) emit();
                resolve();
            };
            const onSync = () => {
                if (disposed || activeChatId !== chatId || !isTurnRevealPending(chatId)) cleanup({ notify: true });
            };
            const poll = () => {
                if (disposed || activeChatId !== chatId || !isTurnRevealPending(chatId)) {
                    cleanup({ notify: true });
                    return;
                }
                timerId = timers.setTimeout(poll, pollMs);
            };
            revealCleanup = cleanup;
            doc?.addEventListener?.('rt_smooth_streaming_sync', onSync);
            doc?.addEventListener?.('rt_combat_reveal_sync', onSync);
            timerId = timers.setTimeout(poll, pollMs);
        });
        return revealPromise;
    }

    const drawerOpenKey = chatId => `multihog_spectator_drawer_open:${chatId}`;
    function readSavedDrawerOpen(chatId) {
        if (!chatId) return false;
        try {
            return storage?.getItem?.(drawerOpenKey(chatId)) === 'true';
        } catch {
            return false;
        }
    }
    function writeSavedDrawerOpen(chatId, openState) {
        if (!chatId) return;
        try {
            storage?.setItem?.(drawerOpenKey(chatId), openState ? 'true' : 'false');
        } catch {
            // Best-effort presentation preference only.
        }
    }

    const advanceModeKey = chatId => `multihog_spectator_advance_mode:${chatId}`;
    function readSavedAdvanceMode(chatId) {
        if (!chatId) return null;
        try {
            const value = storage?.getItem?.(advanceModeKey(chatId));
            return value === 'auto' || value === 'manual' ? value : null;
        } catch {
            return null;
        }
    }
    function writeSavedAdvanceMode(chatId, mode) {
        if (!chatId) return;
        try {
            storage?.setItem?.(advanceModeKey(chatId), mode);
        } catch {
            // Best-effort presentation preference only.
        }
    }

    function applyStatusResponse(response) {
        if (!response?.session || typeof response.session.status !== 'string'
            || !Number.isFinite(Number(response.session.revision))) {
            throw new Error('Direct status returned an invalid response.');
        }
        const hadActiveGeneration = Boolean(session?.activeGenerationRunId);
        const wasAutoRunning = Boolean(session?.status === 'running' && advanceMode === 'auto');
        session = response.session;
        if (session?.status === 'running') {
            advanceMode = 'auto';
            writeSavedAdvanceMode(session.chatId || activeChatId, 'auto');
        }
        if (response?.character) character = response.character;
        if (typeof response?.suggestedObjective === 'string') suggestedObjective = response.suggestedObjective;
        const targetChatId = session?.chatId || activeChatId;
        if (hadActiveGeneration && !session?.activeGenerationRunId && isTurnRevealPending(targetChatId)) {
            if (wasAutoRunning) revealAutoActive = true;
            void ensureRevealHold(targetChatId);
        }
    }

    function isCurrentLoop(chatId, token) {
        return !disposed && token === loopToken && activeChatId === chatId;
    }

    async function requireLoadedIdentity(chatId, token, purpose) {
        let identity = getIdentity();
        if (waitLoadedChat && identity?.state === 'loading' && identity.chatId === chatId) {
            await waitLoadedChat(chatId);
            if (!isCurrentLoop(chatId, token)) return null;
        }
        identity = getIdentity();
        if (identity?.state !== 'loaded' || identity.chatId !== chatId || !identity.loadToken) {
            throw new Error(`The chat must be loaded before ${purpose}.`);
        }
        return identity;
    }

    async function refreshStatus(chatId = activeChatId) {
        if (!chatId) return null;
        const epoch = viewEpoch;
        const response = await client.getSpectatorStatus(chatId, {
            controllerId,
            headers: getHeaders(),
        });
        if (epoch !== viewEpoch || activeChatId !== chatId || disposed) return null;
        if (response?.session?.revision < session?.revision) return session;
        applyStatusResponse(response);
        emit();
        return session;
    }

    function scheduleSettlePoll(chatId, token) {
        if (!isCurrentLoop(chatId, token)) return;
        if (!session) return;
        const settling = session.status === 'stopping'
            || Boolean(session.activeGenerationRunId)
            || Boolean(session.activePilotRunId && (session.status === 'running' || session.status === 'stepping'));
        if (!settling) return;
        pollTimer = timers.setTimeout(() => {
            pollTimer = null;
            if (!isCurrentLoop(chatId, token)) return;
            void refreshStatus(chatId).then(() => {
                if (!isCurrentLoop(chatId, token)) return;
                // A successful authoritative refresh clears only the transient polling
                // error, not a separate action error raised while the poll was in flight.
                if (settlePollErrorMessage && errorMessage === settlePollErrorMessage) errorMessage = '';
                settlePollErrorMessage = '';
                scheduleSettlePoll(chatId, token);
            }).catch(err => {
                if (!isCurrentLoop(chatId, token)) return;
                errorMessage = err?.message || 'Could not refresh Pilot status.';
                settlePollErrorMessage = errorMessage;
                emit();
                // Keep the reconciliation lane alive across transient transport failures.
                scheduleSettlePoll(chatId, token);
            });
        }, pollMs);
    }

    async function waitForGenerationBarrier(chatId, token) {
        while (isCurrentLoop(chatId, token)) {
            const status = await getJobsStatus(chatId, { headers: getHeaders(), signal: getViewSignal?.() });
            if (!isCurrentLoop(chatId, token)) return false;
            if (!status || typeof status.generationReady !== 'boolean' || !Array.isArray(status.failed)) {
                throw new Error('The turn barrier returned an invalid status response.');
            }
            if (status.failed.length) {
                throw new Error('Required post-turn work failed. Resolve it from the turn status banner before resuming.');
            }
            if (status.generationReady) return true;
            await cancellableWait(pollMs, token);
        }
        return false;
    }

    async function runLoop(chatId, token) {
        let decisionConflictRetries = 0;
        try {
            while (isCurrentLoop(chatId, token)) {
                if (!session || (session.status !== 'running' && session.status !== 'stepping') || !session.ownsControl) {
                    return;
                }

                // If an accepted Narrator turn is still settling, wait for it before asking the pilot again.
                if (session.activeGenerationRunId) {
                    await cancellableWait(pollMs, token);
                    if (!isCurrentLoop(chatId, token)) return;
                    await refreshStatus(chatId);
                    continue;
                }

                // If a pilot decision is already in flight, wait for it to finish.
                if (session.activePilotRunId) {
                    const pilotRunId = session.activePilotRunId;
                    const epoch = session.authorityEpoch;
                    if (session.pilotStatus === 'queued' || session.pilotStatus === 'running' || session.pilotStatus === 'waiting_retry' || !session.pilotStatus) {
                        await cancellableWait(pollMs, token);
                        if (!isCurrentLoop(chatId, token)) return;
                        await refreshStatus(chatId);
                        continue;
                    }
                    // Pilot finished; resolve turn profiles and submit through ordinary player turn path.
                    const turnProfiles = await resolveTurnProfiles();
                    if (!isCurrentLoop(chatId, token)) return;
                    let identity = await requireLoadedIdentity(chatId, token, 'submitting a pilot move');
                    if (!identity) return;
                    // Profile resolution can yield to a status poll. Never submit the
                    // captured Pilot/epoch if the authoritative session moved on.
                    if (session?.activePilotRunId !== pilotRunId || session?.authorityEpoch !== epoch) {
                        await refreshStatus(chatId);
                        continue;
                    }
                    // Summaryception may begin after the decision barrier. Do not commit
                    // across that save, and re-read identity/authority after it settles.
                    await waitForSummaryChecks(chatId);
                    if (!isCurrentLoop(chatId, token)) return;
                    identity = await requireLoadedIdentity(chatId, token, 'submitting a pilot move');
                    if (!identity) return;
                    if (session?.activePilotRunId !== pilotRunId || session?.authorityEpoch !== epoch) {
                        await refreshStatus(chatId);
                        continue;
                    }
                    let commitResult;
                    try {
                        commitResult = await client.commitSpectatorTurn({
                            chatId,
                            controllerId,
                            authorityEpoch: epoch,
                            pilotRunId,
                            loadToken: identity.loadToken,
                            profileId: turnProfiles.profileId,
                            agentProfileIds: turnProfiles.agentProfileIds,
                            mapDistanceMode: turnProfiles.mapDistanceMode,
                            combatPrefetch: turnProfiles.combatPrefetch,
                        }, { headers: getHeaders() });
                    } catch (commitError) {
                        if (commitError?.code === 'SPECTATOR_STALE_DECISION'
                            && ['chat-revision', 'context-revision'].includes(commitError?.details?.reason)
                            && decisionConflictRetries < MAX_DECISION_CONFLICT_RETRIES) {
                            decisionConflictRetries++;
                            await refreshStatus(chatId);
                            if (!isCurrentLoop(chatId, token)) return;
                            if (!session || !session.ownsControl || (session.status !== 'running' && session.status !== 'stepping')) {
                                return;
                            }
                            await refreshState(chatId);
                            if (!isCurrentLoop(chatId, token)) return;
                            await cancellableWait(Math.min(pollMs, 200), token);
                            if (!isCurrentLoop(chatId, token)) return;
                            continue;
                        }
                        throw commitError;
                    }
                    if (!isCurrentLoop(chatId, token)) return;
                    const validCommitResult = commitResult && typeof commitResult === 'object'
                        && ((commitResult.committed === true && typeof commitResult.generation?.runId === 'string')
                            || (commitResult.committed === false && typeof commitResult.session?.status === 'string'));
                    if (!validCommitResult || (commitResult.committed === false && !commitResult.pending
                        && ['running', 'stepping'].includes(commitResult.session?.status))) {
                        throw new Error('The Pilot commit endpoint returned an invalid response.');
                    }
                    // Keep the finished preview visible until the committed player
                    // message is loaded, so its reveal cursor survives the handoff.
                    if (commitResult?.committed && commitResult.generation?.runId) {
                        decisionConflictRetries = 0;
                        await observeGeneration(commitResult.generation.runId, chatId);
                        if (!isCurrentLoop(chatId, token)) return;
                        if (commitResult.session && (!session || commitResult.session.revision >= session.revision)) {
                            session = commitResult.session;
                        }
                        emit();
                        // Wait for the committed Narrator turn and required post-turn barrier to finish.
                        while (isCurrentLoop(chatId, token) && session?.activeGenerationRunId) {
                            await cancellableWait(pollMs, token);
                            if (!isCurrentLoop(chatId, token)) return;
                            await refreshStatus(chatId);
                        }
                        if (!isCurrentLoop(chatId, token)) return;
                        if (isTurnRevealPending(chatId)) {
                            if (advanceMode === 'auto' && session?.status === 'running') revealAutoActive = true;
                            const hold = ensureRevealHold(chatId);
                            emit();
                            await hold;
                            if (!isCurrentLoop(chatId, token)) return;
                        }
                        if (session?.status === 'running' && session.ownsControl) {
                            const delay = Math.max(0, Number(session.delayMs) || 0);
                            if (delay > 0) await cancellableWait(delay, token);
                            continue;
                        }
                        return;
                    }
                    if (commitResult?.session) session = commitResult.session;
                    emit();
                    if (commitResult?.pending) {
                        await cancellableWait(pollMs, token);
                        if (!isCurrentLoop(chatId, token)) return;
                        await refreshStatus(chatId);
                        continue;
                    }
                    // Stopped, paused, or failed — exit loop and show stop summary.
                    return;
                }

                // Ready for a new pilot decision.
                const barrierClear = await waitForGenerationBarrier(chatId, token);
                if (!barrierClear || !isCurrentLoop(chatId, token)) return;

                await waitForSummaryChecks(chatId);
                if (!isCurrentLoop(chatId, token)) return;
                await flushState();
                if (!isCurrentLoop(chatId, token)) return;
                await refreshState(chatId);
                if (!isCurrentLoop(chatId, token)) return;
                const pilotProfile = await resolvePilotProfile();
                if (!isCurrentLoop(chatId, token)) return;
                const identity = await requireLoadedIdentity(chatId, token, 'requesting a pilot move');
                if (!identity) return;
                if (!session || (session.status !== 'running' && session.status !== 'stepping') || !session.ownsControl) {
                    await refreshStatus(chatId);
                    continue;
                }
                const revisions = readState();
                const epoch = session.authorityEpoch;
                let decideResult;
                try {
                    decideResult = await client.requestSpectatorDecision({
                        chatId,
                        controllerId,
                        authorityEpoch: epoch,
                        expectedSessionRevision: session.revision,
                        expectedOrdersRevision: session.ordersRevision,
                        expectedChatRevision: identity.revision,
                        loadToken: identity.loadToken,
                        profileId: pilotProfile.id,
                        expectedProfileRevision: pilotProfile.revision,
                        expectedGlobalRevision: revisions.globalRevision,
                        expectedCampaignRevision: revisions.campaignRevision,
                        expectedTrackerRevision: revisions.trackerRevision,
                        mutationId: generateUuid(),
                    }, { headers: getHeaders() });
                } catch (decideError) {
                    if (decideError?.code === 'REVISION_CONFLICT' && decisionConflictRetries < MAX_DECISION_CONFLICT_RETRIES) {
                        decisionConflictRetries++;
                        if (!isCurrentLoop(chatId, token)) return;
                        await refreshState(chatId);
                        if (!isCurrentLoop(chatId, token)) return;
                        await refreshStatus(chatId);
                        await cancellableWait(Math.min(pollMs, 200), token);
                        if (!isCurrentLoop(chatId, token)) return;
                        continue;
                    }
                    throw decideError;
                }
                if (!isCurrentLoop(chatId, token)) return;
                if (!decideResult || typeof decideResult.pilotRunId !== 'string' || !decideResult.pilotRunId
                    || typeof decideResult.session?.status !== 'string'
                    || decideResult.session.activePilotRunId !== decideResult.pilotRunId) {
                    throw new Error('The Pilot decision endpoint returned an invalid response.');
                }
                if (decideResult?.session) session = decideResult.session;
                emit();
            }
        } catch (error) {
            if (!isCurrentLoop(chatId, token)) return;
            await refreshStatus(chatId).catch(() => {});
            if (!isCurrentLoop(chatId, token)) return;
            const stillRunning = Boolean(session?.ownsControl && (session.status === 'running' || session.status === 'stepping'));
            if ((error?.code === 'SPECTATOR_STALE_DECISION' || error?.code === 'SPECTATOR_NOT_RUNNING') && !stillRunning) {
                return;
            }
            errorMessage = error?.message || 'Direct encountered an error.';
            if (stillRunning) {
                try {
                    const paused = await client.controlSpectator({
                        chatId,
                        action: 'pause',
                        controllerId,
                        expectedSessionRevision: session.revision,
                    }, { headers: getHeaders() });
                    if (isCurrentLoop(chatId, token) && paused?.session) session = paused.session;
                } catch {
                    await refreshStatus(chatId).catch(() => {});
                }
            }
            emit();
        }
    }

    async function open(chatId) {
        disconnectBeaconSent = false;
        cancelLoop();
        clearRevealHold({ notify: false });
        viewEpoch++;
        busy = Boolean(chatId);
        character = { name: 'Player', hasPersona: false };
        suggestedObjective = '';
        const previousChatId = activeChatId;
        if (previousChatId && previousChatId !== chatId && session?.ownsControl
            && (session.status === 'running' || session.status === 'stepping')) {
            void client.controlSpectator({
                chatId: previousChatId,
                action: 'disconnect',
                controllerId,
            }, { headers: getHeaders() }).catch(() => {});
        }
        syncStream(null);
        activeChatId = chatId || null;
        session = null;
        errorMessage = '';
        scrolledUp = false;
        firstUnseenMessageId = null;
        unseenCount = 0;
        seenUnseenIds.clear();
        drawerOpen = false;
        advanceMode = readSavedAdvanceMode(activeChatId) || 'manual';
        emit();
        if (!activeChatId) return null;
        const token = ++loopToken;
        try {
            const response = await client.getSpectatorStatus(activeChatId, {
                controllerId,
                headers: getHeaders(),
            });
            if (!isCurrentLoop(activeChatId, token)) return null;
            applyStatusResponse(response);
            drawerOpen = session?.status !== 'inactive' && readSavedDrawerOpen(activeChatId);
            // Reload safety: pause further decisions if this same tab reloaded while running/stepping.
            if (session?.ownsControl && (session.status === 'running' || session.status === 'stepping')) {
                if (session.status === 'running') {
                    advanceMode = 'auto';
                    writeSavedAdvanceMode(activeChatId, 'auto');
                }
                const paused = await client.controlSpectator({
                    chatId: activeChatId,
                    action: 'disconnect',
                    controllerId,
                }, { headers: getHeaders() });
                if (!isCurrentLoop(activeChatId, token)) return null;
                if (paused?.session) session = paused.session;
            }
            busy = false;
            emit();
            scheduleSettlePoll(activeChatId, token);
            return session;
        } catch (error) {
            if (!isCurrentLoop(activeChatId, token)) return null;
            busy = false;
            errorMessage = error?.message || 'Could not load Direct status.';
            emit();
            return null;
        }
    }

    async function openSpectatorPanel() {
        if (!activeChatId || busy) return;
        errorMessage = '';
        if (!session || session.status === 'inactive') {
            const epoch = viewEpoch;
            busy = true;
            emit();
            try {
                const response = await client.controlSpectator({
                    chatId: activeChatId,
                    action: 'open',
                    controllerId,
                    expectedSessionRevision: session?.revision,
                }, { headers: getHeaders() });
                if (epoch !== viewEpoch) return false;
                if (response?.session) session = response.session;
                drawerOpen = true;
                writeSavedDrawerOpen(activeChatId, true);
            } catch (error) {
                if (epoch !== viewEpoch) return false;
                errorMessage = error?.message || 'Could not open Direct.';
                globalThis.toastr?.error?.(errorMessage, 'Direct');
            } finally {
                if (epoch === viewEpoch) {
                    busy = false;
                    emit();
                }
            }
            return;
        }
        drawerOpen = !drawerOpen;
        writeSavedDrawerOpen(activeChatId, drawerOpen);
        emit();
    }

    function setDrawerOpen(openState) {
        drawerOpen = Boolean(openState);
        writeSavedDrawerOpen(activeChatId, drawerOpen);
        emit();
    }

    async function saveConfig(patch = {}) {
        if (!activeChatId || busy) return false;
        cancelLoop();
        const epoch = viewEpoch;
        busy = true;
        errorMessage = '';
        emit();
        try {
            const response = await client.configureSpectator({
                chatId: activeChatId,
                controllerId,
                expectedSessionRevision: session?.revision,
                ...patch,
            }, { headers: getHeaders() });
            if (epoch !== viewEpoch) return false;
            if (response?.session) session = response.session;
            const token = loopToken;
            scheduleSettlePoll(activeChatId, token);
            return true;
        } catch (error) {
            if (epoch !== viewEpoch) return false;
            errorMessage = error?.message || 'Could not save Pilot orders.';
            await refreshStatus(activeChatId).catch(() => {});
            return false;
        } finally {
            if (epoch === viewEpoch) {
                busy = false;
                emit();
            }
        }
    }

    async function startAction(action, { takeControl = false, configPatch = null } = {}) {
        if (!activeChatId || busy) return false;
        disconnectBeaconSent = false;
        cancelLoop();
        clearRevealHold({ notify: false });
        const epoch = viewEpoch;
        busy = true;
        errorMessage = '';
        emit();
        try {
            if (configPatch) {
                const configured = await client.configureSpectator({
                    chatId: activeChatId,
                    controllerId,
                    expectedSessionRevision: session?.revision,
                    ...configPatch,
                }, { headers: getHeaders() });
                if (epoch !== viewEpoch) return false;
                if (configured?.session) session = configured.session;
            }
            const identity = getIdentity();
            if (identity.state !== 'loaded' || identity.chatId !== activeChatId || !identity.loadToken) {
                throw new Error('Load a campaign chat before starting Direct.');
            }
            const response = await client.controlSpectator({
                chatId: activeChatId,
                action,
                controllerId,
                expectedSessionRevision: session?.revision,
                expectedChatRevision: identity.revision,
                loadToken: identity.loadToken,
                takeControl,
            }, { headers: getHeaders() });
            if (epoch !== viewEpoch) return false;
            if (response?.session) session = response.session;
            drawerOpen = false;
            writeSavedDrawerOpen(activeChatId, false);
            busy = false;
            emit();
            const token = ++loopToken;
            void runLoop(activeChatId, token);
            return true;
        } catch (error) {
            if (epoch !== viewEpoch) return false;
            errorMessage = error?.message || 'Could not start Direct.';
            await refreshStatus(activeChatId).catch(() => {});
            if (epoch !== viewEpoch) return false;
            busy = false;
            emit();
            return false;
        }
    }

    async function pause() {
        if (!activeChatId || busy) return false;
        cancelLoop();
        revealAutoActive = false;
        if (session && session.status !== 'running' && session.status !== 'stepping'
            && !session.activePilotRunId && !session.activeGenerationRunId) {
            emit();
            return true;
        }
        const epoch = viewEpoch;
        busy = true;
        errorMessage = '';
        emit();
        try {
            const response = await client.controlSpectator({
                chatId: activeChatId,
                action: 'pause',
                controllerId,
                expectedSessionRevision: session?.revision,
            }, { headers: getHeaders() });
            if (epoch !== viewEpoch) return false;
            if (response?.session) session = response.session;
            const token = loopToken;
            scheduleSettlePoll(activeChatId, token);
            return true;
        } catch (error) {
            if (epoch !== viewEpoch) return false;
            errorMessage = error?.message || 'Could not pause Direct.';
            await refreshStatus(activeChatId).catch(() => {});
            return false;
        } finally {
            if (epoch === viewEpoch) {
                busy = false;
                emit();
            }
        }
    }

    async function takeOver() {
        if (!activeChatId || busy) return false;
        cancelLoop();
        clearRevealHold({ notify: false });
        const epoch = viewEpoch;
        busy = true;
        errorMessage = '';
        emit();
        try {
            const response = await client.controlSpectator({
                chatId: activeChatId,
                action: 'takeover',
                controllerId,
                expectedSessionRevision: session?.revision,
            }, { headers: getHeaders() });
            if (epoch !== viewEpoch) return false;
            if (response?.session) session = response.session;
            drawerOpen = false;
            writeSavedDrawerOpen(activeChatId, false);
            scrolledUp = false;
            firstUnseenMessageId = null;
            unseenCount = 0;
            seenUnseenIds.clear();
            const token = loopToken;
            scheduleSettlePoll(activeChatId, token);
            return true;
        } catch (error) {
            if (epoch !== viewEpoch) return false;
            errorMessage = error?.message || 'Could not take over control.';
            await refreshStatus(activeChatId).catch(() => {});
            return false;
        } finally {
            if (epoch === viewEpoch) {
                busy = false;
                emit();
            }
        }
    }

    function handlePageHide() {
        if (disposed || disconnectBeaconSent || !activeChatId || !session?.ownsControl) return;
        if (session.status !== 'running' && session.status !== 'stepping') return;
        cancelLoop();
        disconnectBeaconSent = true;
        client.sendSpectatorDisconnectBeacon({
            chatId: activeChatId,
            action: 'disconnect',
            controllerId,
        }, { headers: getHeaders() });
    }

    // Scrollback & Follow Live controls — strictly view-only; never submit turns or advance time.
    function onUserScroll({ atBottom }) {
        const nextScrolledUp = !atBottom;
        if (nextScrolledUp === scrolledUp && (!atBottom || unseenCount === 0)) return;
        scrolledUp = nextScrolledUp;
        if (atBottom) {
            firstUnseenMessageId = null;
            unseenCount = 0;
            seenUnseenIds.clear();
        }
        emit();
    }

    function onNewMessage(messageId) {
        if (!scrolledUp || !session || session.status === 'inactive') return;
        const id = messageId ? String(messageId) : null;
        if (id) {
            if (seenUnseenIds.has(id)) return;
            seenUnseenIds.add(id);
            if (!firstUnseenMessageId) firstUnseenMessageId = id;
        }
        unseenCount++;
        emit();
    }

    function isAutoScrollPaused() {
        return Boolean(scrolledUp && session && session.status !== 'inactive');
    }

    function followLive() {
        scrolledUp = false;
        firstUnseenMessageId = null;
        unseenCount = 0;
        seenUnseenIds.clear();
        emit();
        view.scrollToBottom?.();
    }

    function jumpToFirstUnseen() {
        if (!firstUnseenMessageId) return;
        const targetId = firstUnseenMessageId;
        view.scrollToMessage?.(targetId);
    }

    function jumpToLastExchange() {
        const targetId = session?.stopReason?.lastActionMessageId || session?.lastActionMessageId;
        if (!targetId) return;
        view.scrollToMessage?.(targetId);
    }

    function dispose() {
        if (disposed) return;
        // The UI removes its pagehide listener before disposal. Reuse the same
        // best-effort disconnect so disabling/closing the view cannot leave an
        // unattended Auto session running with no controller able to commit it.
        handlePageHide();
        disposed = true;
        syncStream(null);
        clearRevealHold({ notify: false });
        cancelLoop();
    }

    async function setAdvanceMode(mode, { start = true } = {}) {
        const nextMode = mode === 'auto' ? 'auto' : 'manual';
        if (!start) {
            advanceMode = nextMode;
            writeSavedAdvanceMode(activeChatId, nextMode);
            emit();
            return true;
        }
        if (nextMode === advanceMode) {
            if (nextMode === 'auto' && !waitingSmoothStream && session && session.status !== 'running' && session.status !== 'stopping' && !session.controlledByOther) {
                return startAction('play');
            }
            return true;
        }
        advanceMode = nextMode;
        writeSavedAdvanceMode(activeChatId, nextMode);
        emit();
        if (!activeChatId || !session || session.status === 'inactive') return true;
        if (nextMode === 'manual') {
            if (session.status === 'running' || session.status === 'stepping' || revealAutoActive) {
                return pause();
            }
            return true;
        }
        if (session.controlledByOther || waitingSmoothStream) return false;
        return startAction('play');
    }

    return {
        get controllerId() { return controllerId; },
        getState: snapshot,
        open,
        openSpectatorPanel,
        setDrawerOpen,
        setAdvanceMode,
        rememberPacing: writeSavedAdvanceMode,
        refreshStatus,
        saveConfig,
        play: options => { advanceMode = 'auto'; writeSavedAdvanceMode(activeChatId, 'auto'); return startAction('play', options); },
        step: options => {
            advanceMode = 'manual';
            writeSavedAdvanceMode(activeChatId, 'manual');
            return startAction('step', options);
        },
        nextAction: options => startAction('step', options),
        takeControl: () => { advanceMode = 'auto'; writeSavedAdvanceMode(activeChatId, 'auto'); return startAction('play', { takeControl: true }); },
        pause,
        takeOver,
        handlePageHide,
        onUserScroll,
        onNewMessage,
        isAutoScrollPaused,
        followLive,
        jumpToFirstUnseen,
        jumpToLastExchange,
        dispose,
    };
}
