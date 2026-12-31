/**
 * Client-side per-slice display gate for async prefetched combat turns.
 * Pure state machine (safe in Node/Vitest without DOM globals).
 */
export function createCombatSliceGate({ onChange } = {}) {
    const listeners = new Set();
    if (typeof onChange === 'function') listeners.add(onChange);

    let state = emptyState();
    let stickyDisplay = null;

    function emptyState() {
        return {
            active: false,
            runId: null,
            chatId: null,
            startedLocally: false,
            prefetch: false,
            manual: true,
            manualOverride: null,
            batchSize: 1,
            revealedIndex: 0,
            settledSliceIndex: -1,
            slices: [],
            currentSlice: null,
            done: false,
            finalized: false,
            finalReleased: false,
            latestRun: null,
            latestMessageRun: null,
            visibleInterruptIds: new Set(),
        };
    }

    function emit(payload) {
        for (const listener of listeners) {
            listener(payload);
        }
    }

    function reset({ notify = true } = {}) {
        const hadState = state.active || state.runId !== null || stickyDisplay !== null;
        const chatId = state.chatId || stickyDisplay?.chatId || null;
        state = emptyState();
        stickyDisplay = null;
        if (notify && hadState) {
            emit({ reason: 'reset', chatId, view: null });
        }
    }

    function beginRun(runId, { chatId = null } = {}) {
        if (!runId) return;
        const next = emptyState();
        next.runId = runId;
        next.chatId = chatId || null;
        next.startedLocally = true;
        state = next;
        stickyDisplay = null;
    }

    function getView(runId = state.runId) {
        if (!state.active || !runId || state.runId !== runId) return null;
        const committedCount = state.slices.length;
        const lastCommittedIndex = committedCount - 1;
        const isBarrierBlocked = state.latestRun?.status === 'barrier_failed' && !state.finalized;
        const hasNextSlice = (state.done || isBarrierBlocked)
            ? state.revealedIndex < lastCommittedIndex
            : committedCount > state.revealedIndex;
        const isFinalSlice = Boolean(state.done && committedCount > 0 && state.revealedIndex >= lastCommittedIndex);
        const gated = Boolean(state.manual && hasNextSlice);
        const waitingForNext = Boolean(state.manual && hasNextSlice);
        const textEnd = gated ? (state.slices[state.revealedIndex]?.end ?? null) : null;
        const holdFinalCommit = Boolean(state.finalized && !state.finalReleased && state.manual && hasNextSlice);
        const displayIndex = state.manual
            ? state.revealedIndex
            : Math.min(Math.max(0, state.settledSliceIndex + 1), Math.max(0, committedCount - 1));
        const streamingNextCommitted = !state.manual && state.settledSliceIndex + 1 < committedCount;
        const activeSlice = state.slices[displayIndex];
        const bannerLabel = streamingNextCommitted && activeSlice?.label
            ? activeSlice.label
            : (!state.manual && state.currentSlice?.label && state.currentSlice.index > state.settledSliceIndex
                ? state.currentSlice.label
                : (activeSlice?.label || (state.currentSlice?.index === state.revealedIndex ? state.currentSlice?.label : '') || ''));
        const deferTrackerRefresh = Boolean(
            state.active
            && !state.finalReleased
            && (committedCount > 0 || state.finalized),
        );
        return {
            active: state.active,
            runId: state.runId,
            chatId: state.chatId,
            manual: state.manual,
            manualOverride: state.manualOverride,
            batchSize: state.batchSize,
            revealedIndex: state.revealedIndex,
            settledSliceIndex: state.settledSliceIndex,
            committedCount,
            hasNextSlice,
            isFinalSlice,
            gated,
            waitingForNext,
            textEnd,
            holdFinalCommit,
            bannerLabel,
            deferTrackerRefresh,
            serverFinalized: state.finalized,
            finalReleased: state.finalReleased,
            run: state.latestRun,
            messageRun: state.latestMessageRun,
        };
    }

    function observeRun(run, { renderMessage = false, messageRun = run, smoothStreaming = false } = {}) {
        if (!run?.id) return getView();

        const job = run.jobs?.find(item => item.kind === 'narrator');
        const progress = run.draft?.payload?.combatProgress;
        const outputSlices = Array.isArray(job?.output?.combatSlices) ? job.output.combatSlices : null;
        const finalized = Boolean(run.selectedVariantId || run.assistantMessage);

        if ((run.status === 'aborted' || run.status === 'failed') && !finalized) {
            if (state.runId === run.id) reset();
            return null;
        }

        const isPrefetch = Boolean(job?.payload?.combatPrefetch) && Boolean(progress || outputSlices?.length);
        if (!isPrefetch) {
            if (state.runId === run.id && state.active) {
                state.latestRun = run;
                if (renderMessage) state.latestMessageRun = run;
            }
            return getView(run.id);
        }

        const incomingSlices = Array.isArray(progress?.slices)
            ? progress.slices
            : (outputSlices || []);

        if (state.runId !== run.id) {
            // Page reload after completion shows the finalized message directly without gating.
            if (finalized) return null;
            state = emptyState();
            state.runId = run.id;
            state.chatId = run.chatId || null;
            state.startedLocally = false;
            // Page reload mid-combat starts at the already-committed count and gates later slices.
            state.revealedIndex = incomingSlices.length;
            state.settledSliceIndex = incomingSlices.length - 1;
            if (incomingSlices.length > 0) {
                const reloadInterrupts = Array.isArray(run.interruptMessages)
                    ? run.interruptMessages
                    : Array.isArray(run.draft?.payload?.interruptMessages)
                        ? run.draft.payload.interruptMessages
                        : [];
                for (const msg of reloadInterrupts) {
                    if (msg?.message_id && !Number.isInteger(msg.extra?.combat_slice_index)) {
                        state.visibleInterruptIds.add(msg.message_id);
                    }
                }
            }
        } else if (!state.active && !state.startedLocally && finalized) {
            return null;
        }

        if (state.finalReleased) {
            return null;
        }

        const prevDeferred = getView(run.id)?.deferTrackerRefresh ?? false;
        const hadSlices = state.slices.length;

        state.active = true;
        state.chatId = run.chatId || state.chatId;
        state.prefetch = true;
        if (finalized && outputSlices?.length) {
            state.slices = outputSlices.slice();
        } else if (incomingSlices.length >= state.slices.length) {
            state.slices = incomingSlices.slice();
        }
        state.currentSlice = progress?.currentSlice || null;
        state.batchSize = progress?.batchSize ?? job?.output?.combatBatchSize ?? state.batchSize ?? 1;
        state.done = Boolean(progress?.done || outputSlices?.length || finalized);
        state.finalized = finalized;
        state.latestRun = run;
        if (renderMessage) state.latestMessageRun = messageRun;

        if (hadSlices === 0 && incomingSlices.length === 0) {
            const interrupts = Array.isArray(run.interruptMessages)
                ? run.interruptMessages
                : Array.isArray(run.draft?.payload?.interruptMessages)
                    ? run.draft.payload.interruptMessages
                    : [];
            for (const msg of interrupts) {
                if (msg?.message_id) state.visibleInterruptIds.add(msg.message_id);
            }
        }

        if (typeof job?.payload?.combatManual === 'boolean') {
            if (state.manualOverride !== null) {
                // Keep manualOverride for the rest of this run so a stale client-side
                // campaign-config cache cannot revert the user's in-run toggle.
                if (job.payload.combatManual === state.manualOverride) {
                    state.manual = job.payload.combatManual;
                }
            } else {
                state.manual = job.payload.combatManual;
            }
        }

        // Release gating if the run hit a barrier failure with no more buffered slices to reveal.
        if (run.status === 'barrier_failed' && !finalized && state.revealedIndex >= state.slices.length - 1) {
            state.manual = false;
        }

        const view = getView(run.id);
        let settledNow = false;
        if (!smoothStreaming && state.slices[state.revealedIndex] && state.settledSliceIndex < state.revealedIndex) {
            state.settledSliceIndex = state.revealedIndex;
            settledNow = true;
        }
        const nextView = settledNow ? getView(run.id) : view;
        if (settledNow) {
            emit({ reason: 'settled', chatId: state.chatId, view: nextView });
        } else if (nextView && nextView.deferTrackerRefresh !== prevDeferred) {
            emit({ reason: 'observe', chatId: state.chatId, view: nextView });
        }
        return nextView;
    }

    function observeVisibleLength(visibleLength) {
        if (!state.active || state.finalReleased || !Number.isFinite(visibleLength)) return false;
        const maxSettle = state.manual
            ? Math.min(state.revealedIndex, state.slices.length - 1)
            : state.slices.length - 1;
        const prev = state.settledSliceIndex;
        while (state.settledSliceIndex < maxSettle) {
            const next = state.slices[state.settledSliceIndex + 1];
            if (!next || visibleLength < next.end) break;
            state.settledSliceIndex += 1;
        }
        if (state.settledSliceIndex !== prev) {
            emit({ reason: 'settled', chatId: state.chatId, view: getView(state.runId) });
            return true;
        }
        return false;
    }

    function onSmoothStreamingIdle() {
        if (!state.active || state.finalReleased) return false;
        const target = state.manual
            ? Math.min(state.revealedIndex, state.slices.length - 1)
            : state.slices.length - 1;
        if (target > state.settledSliceIndex && state.slices[target]) {
            state.settledSliceIndex = target;
            emit({ reason: 'settled', chatId: state.chatId, view: getView(state.runId) });
            return true;
        }
        return false;
    }

    function getDisplayTrackerOverride(chatId) {
        if (state.active && !state.finalReleased) {
            if (chatId && state.chatId && String(chatId) !== String(state.chatId)) return null;
            return state.settledSliceIndex >= 0 ? (state.slices[state.settledSliceIndex]?.trackerDisplay || null) : null;
        }
        if (stickyDisplay) {
            if (chatId && stickyDisplay.chatId && String(chatId) !== String(stickyDisplay.chatId)) return null;
            return stickyDisplay.trackerDisplay;
        }
        return null;
    }

    function clearStickyDisplay(chatId) {
        if (stickyDisplay && (!chatId || !stickyDisplay.chatId || String(chatId) === String(stickyDisplay.chatId))) {
            stickyDisplay = null;
        }
    }

    function gateRunForDisplay(run) {
        const view = getView(run?.id);
        if (!view || (!view.gated && !view.holdFinalCommit)) return run;

        const sourcePayload = run.assistantMessage?.payload || run.draft?.payload || {};
        const fullMes = String(sourcePayload.mes ?? '');
        const gatedMes = view.textEnd !== null ? fullMes.slice(0, view.textEnd) : fullMes;

        const rawExtra = sourcePayload.extra && typeof sourcePayload.extra === 'object' ? sourcePayload.extra : {};
        const stripReasoning = Boolean(
            (state.currentSlice && state.currentSlice.index > state.revealedIndex)
            || state.finalized,
        );
        const gatedExtra = stripReasoning
            ? Object.fromEntries(Object.entries(rawExtra).filter(([key]) =>
                !['reasoning', 'reasoning_type', 'reasoning_duration', 'reasoning_display_text'].includes(key)))
            : { ...rawExtra };
        gatedExtra.streaming = true;

        const rawInterrupts = Array.isArray(run.interruptMessages)
            ? run.interruptMessages
            : Array.isArray(run.draft?.payload?.interruptMessages)
                ? run.draft.payload.interruptMessages
                : null;
        const isInterruptVisible = msg => {
            if (!msg?.message_id) return false;
            const sliceIndex = msg.extra?.combat_slice_index;
            if (Number.isInteger(sliceIndex)) return sliceIndex <= state.revealedIndex;
            return state.visibleInterruptIds.has(msg.message_id);
        };
        const gatedInterrupts = rawInterrupts
            ? rawInterrupts.filter(isInterruptVisible)
            : undefined;

        const gated = {
            ...run,
            status: 'streaming',
            selectedVariantId: null,
            assistantMessage: null,
            draft: {
                ...(run.draft || {}),
                payload: {
                    ...sourcePayload,
                    mes: gatedMes,
                    extra: gatedExtra,
                },
            },
        };
        if (gatedInterrupts !== undefined) {
            gated.interruptMessages = gatedInterrupts;
        } else {
            delete gated.interruptMessages;
        }
        return gated;
    }

    function advanceSlice() {
        const view = getView();
        if (!view || !view.waitingForNext) return false;
        state.revealedIndex += 1;
        emit({ reason: 'advance', chatId: state.chatId, view: getView() });
        return true;
    }

    function setManual(manual, { visibleLength = 0 } = {}) {
        const nextManual = Boolean(manual);
        state.manual = nextManual;
        state.manualOverride = nextManual;
        if (state.active) {
            if (!nextManual) {
                state.revealedIndex = state.done
                    ? Math.max(0, state.slices.length - 1)
                    : (state.currentSlice?.index ?? state.slices.length);
            } else {
                const idx = state.slices.findIndex(slice => visibleLength <= slice.end);
                state.revealedIndex = idx >= 0
                    ? idx
                    : (state.currentSlice?.index ?? state.slices.length);
            }
        }
        emit({ reason: 'mode', chatId: state.chatId, view: getView() });
    }

    function markFinalReleased(runId = state.runId) {
        if (!runId || state.runId !== runId) return false;
        if (!state.active) {
            state = emptyState();
            return false;
        }
        if (state.finalReleased) return false;
        const chatId = state.chatId;
        const lastDisplay = state.slices.at(-1)?.trackerDisplay || null;
        stickyDisplay = lastDisplay ? { chatId, trackerDisplay: lastDisplay } : null;
        state.finalReleased = true;
        state = emptyState();
        emit({ reason: 'released', chatId, view: null });
        return true;
    }

    function flushToFinal() {
        if (!state.active || !state.finalized || state.finalReleased) return false;
        state.manual = false;
        state.revealedIndex = Math.max(0, state.slices.length - 1);
        emit({ reason: 'flush', chatId: state.chatId, view: getView() });
        return true;
    }

    function isActive() {
        return Boolean(state.active && !state.finalReleased);
    }

    function isFinalizedPending() {
        return Boolean(state.active && state.finalized && !state.finalReleased);
    }

    function isTrackerRefreshDeferred(chatId) {
        if (!state.active || state.finalReleased) return false;
        if (chatId && state.chatId && String(chatId) !== String(state.chatId)) return false;
        return Boolean(getView(state.runId)?.deferTrackerRefresh);
    }

    function subscribe(listener) {
        if (typeof listener !== 'function') return () => {};
        listeners.add(listener);
        return () => listeners.delete(listener);
    }

    return {
        beginRun,
        observeRun,
        observeVisibleLength,
        onSmoothStreamingIdle,
        getDisplayTrackerOverride,
        clearStickyDisplay,
        getView,
        gateRunForDisplay,
        advanceSlice,
        setManual,
        markFinalReleased,
        flushToFinal,
        isActive,
        isFinalizedPending,
        isTrackerRefreshDeferred,
        reset,
        subscribe,
    };
}

let sharedGate = null;

export function getSharedCombatSliceGate() {
    if (!sharedGate) {
        sharedGate = createCombatSliceGate();
    }
    return sharedGate;
}

export function isCombatTrackerRefreshDeferred(chatId) {
    return sharedGate ? sharedGate.isTrackerRefreshDeferred(chatId) : false;
}

export function isCombatSliceGateActive() {
    return sharedGate ? sharedGate.isActive() : false;
}

export function getCombatTrackerDisplayOverride(chatId) {
    return sharedGate ? sharedGate.getDisplayTrackerOverride(chatId) : null;
}

export function clearCombatTrackerDisplayOverride(chatId) {
    sharedGate?.clearStickyDisplay(chatId);
}
