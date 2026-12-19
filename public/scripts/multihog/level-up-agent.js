import { generateUuid } from './uuid.js';
import { getChatIdentity, getChatViewSignal, createSqliteChatMessageAppend } from '../chat-state-client.js';
import { resolveNativeUtilityProfile } from '../native-generation-profile.js';
import { runUtilityGeneration } from './utility-generation-client.js';
import {
    readStateComponent,
    commitCampaignValues,
    flushStateSaves,
    refreshDatabaseCampaign,
} from '../extensions/multihog/src/state/sqlite-state-store.js';
import { computeDelta } from '../extensions/multihog/memo-processor.js';
import { deferLevelUps, nextQueuedLevelUps } from './level-up-deferral.js';
import { applyLevelUpMemoSections, isLevelUpPrompt } from './level-up-contract.js';
import {
    setLevelUpWorkingState,
    clearLevelUpWorkingState,
    trackInFlightLevelUp,
    untrackInFlightLevelUp,
    isLevelUpAgentActive,
    abortLevelUpAgent,
} from './level-up-working-state.js';
import { broadcastStateTrackerStep } from '../extensions/multihog/src/ui/panel/agent-terminal.js';

export { isLevelUpAgentActive, abortLevelUpAgent };

function emitLevelUpTerminalStep(type, content, metadata = {}) {
    if (typeof globalThis.document?.dispatchEvent !== 'function') return;
    broadcastStateTrackerStep(type, content, { serverOwned: true, ...metadata });
}

function forwardLevelUpStream(run) {
    const stream = run?.stream;
    if (!stream || typeof stream.text !== 'string') return;
    if (typeof globalThis.document?.dispatchEvent !== 'function') return;
    globalThis.document.dispatchEvent(new CustomEvent('rt_agent_terminal_stream', {
        detail: {
            source: stream.source || 'state_tracker',
            attemptId: stream.attemptId || `${run.id || 'level-up'}:${run.attempts || 1}`,
            end: Number.isFinite(stream.end) ? stream.end : stream.text.length,
            text: stream.text,
        },
    }));
}

function combineSignals(viewSignal, runSignal) {
    if (!viewSignal) return { signal: runSignal, cleanup: () => {} };
    if (viewSignal.aborted) return { signal: viewSignal, cleanup: () => {} };
    const controller = new AbortController();
    const onViewAbort = () => controller.abort(viewSignal.reason);
    const onRunAbort = () => controller.abort(runSignal.reason);
    viewSignal.addEventListener('abort', onViewAbort, { once: true });
    runSignal.addEventListener('abort', onRunAbort, { once: true });
    return {
        signal: controller.signal,
        cleanup: () => {
            viewSignal.removeEventListener('abort', onViewAbort);
            runSignal.removeEventListener('abort', onRunAbort);
        },
    };
}

let chatRenderBridge = null;

/** Register the host chat renderer/notifier so background Level-Up runs render directly into chat. */
export function registerLevelUpChatBridge(bridge) {
    chatRenderBridge = bridge || null;
    return () => {
        if (chatRenderBridge === bridge) chatRenderBridge = null;
    };
}

/**
 * Resolve the shared character creation connection profile, falling back cleanly to the
 * default/utility connection whenever no dedicated profile is configured or available.
 */
export async function resolveLevelUpProfile({
    read = readStateComponent,
    resolveProfile = resolveNativeUtilityProfile,
    headers,
} = {}) {
    const global = read('global-config', {
        fields: [
            'characterCreationConnectionSource',
            'characterCreationConnectionProfileId',
            'characterCreationCompletionPresetId',
            'levelUpMaxTokens',
        ],
    });
    const settings = global.value || {};
    const source = String(settings.characterCreationConnectionSource || 'default');
    const profileId = String(settings.characterCreationConnectionProfileId || '').trim();
    const presetId = String(settings.characterCreationCompletionPresetId || '').trim();
    const maxTokens = Number(settings.levelUpMaxTokens) > 0 ? Number(settings.levelUpMaxTokens) : 0;

    if (source === 'profile' && profileId) {
        try {
            return await resolveProfile({
                headers,
                profileKey: 'level-up',
                settings: {
                    connectionSource: 'profile',
                    connectionProfileId: profileId,
                    completionPresetId: presetId,
                    ...(maxTokens ? { maxTokens } : {}),
                },
            });
        } catch (error) {
            console.warn('[Multihog] Character creation profile unavailable; falling back to default connection:', error);
        }
    }

    try {
        return await resolveProfile({
            headers,
            profileKey: 'level-up',
            settings: {
                connectionSource: 'default',
                connectionProfileId: '',
                completionPresetId: source === 'default' ? presetId : '',
                ...(maxTokens ? { maxTokens } : {}),
            },
        });
    } catch (error) {
        if (!presetId) throw error;
        return await resolveProfile({
            headers,
            profileKey: 'level-up',
            settings: {
                connectionSource: 'default',
                connectionProfileId: '',
                completionPresetId: '',
                ...(maxTokens ? { maxTokens } : {}),
            },
        });
    }
}

async function defaultAppendMessage(message, { headers, identity, signal, onMessageCommitted, levelUpUpdate, replaceLevelUp } = {}) {
    const fullMessage = {
        ...structuredClone(message),
        message_id: message.message_id || generateUuid(),
        send_date: message.send_date ?? Date.now(),
    };
    const commit = createSqliteChatMessageAppend({
        message: fullMessage,
        levelUpUpdate,
        replaceLevelUp,
        headers,
        identity: identity(),
        signal: signal(),
    });
    const result = await commit.commit();
    if (!result.detached) {
        (onMessageCommitted || chatRenderBridge?.onMessageCommitted)?.(fullMessage);
        if (levelUpUpdate) await refreshDatabaseCampaign(result.chatId);
    }
    return { ...result, message: fullMessage };
}

/**
 * Phase 1: Run the accepted actor's next queued level.
 * Choice level-ups persist `pendingLevelUp` on the campaign tracker and pause normal narration.
 */
export async function runLevelUpAgent({
    chatId,
    trigger,
    regenerate = false,
    read = readStateComponent,
    flush = flushStateSaves,
    identity = getChatIdentity,
    signal = getChatViewSignal,
    resolveProfile = resolveNativeUtilityProfile,
    runUtility = runUtilityGeneration,
    appendMessage = defaultAppendMessage,
    getPrompt = level => chatRenderBridge?.getPendingPrompt?.(level),
    getHeaders = () => chatRenderBridge?.getHeaders?.() || {},
    onMessageCommitted,
    onTrackerUpdated,
} = {}) {
    if (!chatId || !trigger || !Number.isInteger(trigger.newLevel)) return null;
    if (isLevelUpAgentActive(chatId)) return { skipped: 'in-flight' };
    const dedupeKey = `${chatId}:${trigger.newLevel}`;
    if (!trackInFlightLevelUp(dedupeKey)) return { skipped: 'in-flight' };

    try {
        await flush();
        const currentIdentity = identity();
        if (currentIdentity.state !== 'loaded' || currentIdentity.chatId !== chatId) {
            return { skipped: 'chat-unloaded' };
        }
        const tracker = read('tracker', {
            chatId,
            fields: ['currentMemo', 'progressionQueue', 'lastProcessedLevel', 'pendingLevelUp'],
        });
        const queued = nextQueuedLevelUps(tracker.value.progressionQueue).find(item => item.actorId === trigger.actorId);
        if (trigger.actorId && JSON.stringify(queued) !== JSON.stringify(trigger)) return { skipped: 'stale' };
        if (!trigger.actorId && Number.isInteger(tracker.value?.lastProcessedLevel)
            && tracker.value.lastProcessedLevel >= trigger.newLevel) {
            clearLevelUpWorkingState(chatId);
            chatRenderBridge?.onBannerStateChanged?.();
            return { skipped: 'already-processed' };
        }
        const existingPending = tracker.value?.pendingLevelUp;
        const priorPrompt = regenerate ? getPrompt(trigger.newLevel) : null;
        if (regenerate && (existingPending?.targetLevel !== trigger.newLevel
            || existingPending?.actor?.actorId !== trigger.actorId
            || !isLevelUpPrompt(priorPrompt, trigger.newLevel) || !priorPrompt.message_id)) {
            throw new Error('The active level-up prompt is no longer available.');
        }
        if (!regenerate && Number.isInteger(existingPending?.targetLevel)) {
            clearLevelUpWorkingState(chatId);
            chatRenderBridge?.onBannerStateChanged?.();
            return { skipped: 'already-pending' };
        }

        const runController = new AbortController();
        setLevelUpWorkingState({
            chatId,
            previousLevel: trigger.previousLevel,
            targetLevel: trigger.newLevel,
            phase: 'working',
            abort: () => runController.abort(new DOMException('Level-Up Agent was stopped.', 'AbortError')),
        });
        chatRenderBridge?.onBannerStateChanged?.();
        emitLevelUpTerminalStep('thought', `Level-Up Agent started (Level ${trigger.previousLevel} → Level ${trigger.newLevel}).`, { chatId });

        const headers = getHeaders();
        const profile = await resolveLevelUpProfile({ read, resolveProfile, headers });
        const global = read('global-config', { fields: [] });
        const campaign = read('campaign-config', { chatId, fields: [] });
        const viewSignal = signal();
        if (viewSignal.aborted || identity().chatId !== chatId) return { skipped: 'chat-changed' };
        if (runController.signal.aborted) {
            emitLevelUpTerminalStep('finish', 'Level-Up Agent was stopped.', { chatId });
            return { skipped: 'aborted' };
        }

        const combined = combineSignals(viewSignal, runController.signal);
        let run;
        try {
            run = await runUtility({
                callerId: 'level-up-agent',
                purpose: 'Level-Up Agent',
                scope: 'campaign',
                chatId,
                expectedChatRevision: currentIdentity.revision,
                expectedGlobalRevision: global.revision,
                expectedCampaignRevision: campaign.revision,
                expectedTrackerRevision: tracker.revision,
                profileId: profile.id,
                expectedProfileRevision: profile.revision,
                intent: {
                    kind: 'level-up',
                    ...(trigger.actorId ? { actorId: trigger.actorId } : {}),
                    previousLevel: trigger.previousLevel,
                    newLevel: trigger.newLevel,
                    currentXp: trigger.currentXp,
                    xpThreshold: trigger.xpThreshold,
                    rolledXp: trigger.rolledXp,
                    nextThreshold: trigger.nextThreshold,
                    ...(regenerate ? { regenerate: true } : {}),
                },
                headers,
                signal: combined.signal,
                onRun: forwardLevelUpStream,
            });
        } catch (error) {
            if (runController.signal.aborted && !viewSignal.aborted) {
                emitLevelUpTerminalStep('finish', 'Level-Up Agent was stopped.', { chatId });
                return { skipped: 'aborted' };
            }
            if (!viewSignal.aborted) {
                emitLevelUpTerminalStep('error', `Level-Up Agent failed: ${error?.message || 'Unknown error.'}`, { chatId });
            }
            throw error;
        } finally {
            combined.cleanup();
        }
        forwardLevelUpStream(run);

        const result = run?.output?.levelUp;
        if (!result) throw new Error('Level-Up Agent returned no structured progression output.');
        if (regenerate && !result.requiresChoice) throw new Error('Regeneration must return a level-up choice.');
        if (runController.signal.aborted && !viewSignal.aborted) {
            emitLevelUpTerminalStep('finish', 'Level-Up Agent was stopped.', { chatId });
            return { skipped: 'aborted' };
        }
        if (viewSignal.aborted || identity().chatId !== chatId) return { skipped: 'chat-changed' };

        const latestTracker = read('tracker', { chatId, fields: ['currentMemo', 'progressionQueue', 'lastProcessedLevel', 'pendingLevelUp', 'memoActorBindings'] });
        if (latestTracker.revision !== tracker.revision || identity().revision !== currentIdentity.revision) throw new Error('The campaign changed during advancement.');
        const priorMemo = String(latestTracker.value?.currentMemo || '');

        if (!result.requiresChoice) {
            const nextMemo = applyLevelUpMemoSections(priorMemo, result.updatedMemoSections, {
                newLevel: trigger.newLevel, actor: trigger.actorId
                    ? { ...trigger, label: latestTracker.value.memoActorBindings?.[trigger.actorId]?.label ?? trigger.label } : null,
                rolledXp: trigger.currentXp,
            });
            const lastDelta = computeDelta(priorMemo, nextMemo);
            const values = {
                currentMemo: nextMemo,
                lastDelta,
                ...(trigger.actorId ? { progressionQueue: tracker.value.progressionQueue.filter(item => item !== queued) } : { lastProcessedLevel: trigger.newLevel }),
                pendingLevelUp: null,
            };
            await appendMessage({
                name: 'Level-Up Agent',
                is_user: false,
                is_system: true,
                mes: result.summaryMarkdown,
                extra: {
                    type: 'level_up',
                    multihogLevelUp: true,
                    levelUpPhase: 'resolved',
                    ...(trigger.actorId ? { actorId: trigger.actorId } : {}),
                    targetLevel: trigger.newLevel,
                },
            }, { headers, identity, signal, levelUpUpdate: { expectedRevision: latestTracker.revision, values }, onMessageCommitted });
            emitLevelUpTerminalStep('result', `Level-Up Agent resolved Level ${trigger.newLevel}.`, { chatId });
            clearLevelUpWorkingState(chatId);
            untrackInFlightLevelUp(dedupeKey);
            chatRenderBridge?.onBannerStateChanged?.();
            onTrackerUpdated?.();
            chatRenderBridge?.onTrackerUpdated?.();
            return { status: 'resolved', targetLevel: trigger.newLevel, result };
        }

        const pendingLevelUp = {
            ...(regenerate ? existingPending : {}),
            ...(trigger.actorId ? { actor: trigger } : {}),
            previousLevel: trigger.previousLevel,
            targetLevel: trigger.newLevel,
            currentXp: trigger.currentXp,
            xpThreshold: trigger.xpThreshold,
            rolledXp: trigger.rolledXp,
            nextThreshold: trigger.nextThreshold,
            precomputedGains: {
                ...(result.precomputedGains || {}),
                updatedBlocks: result.updatedMemoSections || {},
            },
            choicePrompt: result.choicePrompt || '',
            requiresChoiceReason: result.requiresChoiceReason || 'Player build choice required.',
            createdAt: regenerate ? existingPending.createdAt : Date.now(),
            ...(result.choiceSteps?.length ? { remainingSteps: result.choiceSteps } : {}),
        };
        const values = { pendingLevelUp };
        await appendMessage({
            ...priorPrompt,
            name: 'Level-Up Agent',
            is_user: false,
            is_system: true,
            mes: [result.summaryMarkdown, result.choicePrompt && !result.summaryMarkdown.includes(result.choicePrompt)
                ? result.choicePrompt : ''].filter(Boolean).join('\n\n'),
            extra: {
                ...priorPrompt?.extra,
                type: 'level_up',
                multihogLevelUp: true,
                levelUpPhase: priorPrompt?.extra.levelUpPhase ?? 'proposal',
                ...(trigger.actorId ? { actorId: trigger.actorId } : {}),
                targetLevel: trigger.newLevel,
            },
        }, { headers, identity, signal, levelUpUpdate: { expectedRevision: latestTracker.revision, values },
            replaceLevelUp: regenerate, onMessageCommitted });
        emitLevelUpTerminalStep('result', `Level-Up Agent prepared choices for Level ${trigger.newLevel}.`, { chatId });
        clearLevelUpWorkingState(chatId);
        untrackInFlightLevelUp(dedupeKey);
        chatRenderBridge?.onBannerStateChanged?.();
        onTrackerUpdated?.();
        chatRenderBridge?.onTrackerUpdated?.();
        return { status: 'pending', targetLevel: trigger.newLevel, pendingLevelUp, result };
    } finally {
        untrackInFlightLevelUp(dedupeKey);
        clearLevelUpWorkingState(chatId);
        chatRenderBridge?.onBannerStateChanged?.();
    }
}

/**
 * Phase 2: If `pendingLevelUp` is active on the current chat, intercept the user's
 * next message before it reaches the Narrator and route it to the Level-Up Agent.
 */
export async function resolvePendingLevelUp({
    chatId,
    playerMessage,
    playerName = 'Player',
    read = readStateComponent,
    flush = flushStateSaves,
    identity = getChatIdentity,
    signal = getChatViewSignal,
    resolveProfile = resolveNativeUtilityProfile,
    runUtility = runUtilityGeneration,
    appendMessage = defaultAppendMessage,
    getHeaders = () => chatRenderBridge?.getHeaders?.() || {},
    onPlayerMessageCommitted,
    onAgentMessageCommitted,
    onTrackerUpdated,
} = {}) {
    await flush();
    const currentIdentity = identity();
    const activeChatId = chatId || currentIdentity.chatId;
    if (!activeChatId || currentIdentity.state !== 'loaded' || currentIdentity.chatId !== activeChatId) return { intercepted: false };

    const tracker = read('tracker', {
        chatId: activeChatId,
        fields: ['currentMemo', 'progressionQueue', 'pendingLevelUp', 'lastProcessedLevel'],
    });
    const pending = tracker.value?.pendingLevelUp;
    if (!pending || !Number.isInteger(pending.targetLevel)) return { intercepted: false };

    const text = String(playerMessage || '').trim();
    if (!text) return { intercepted: false };
    if (isLevelUpAgentActive(activeChatId)) return { intercepted: true };

    const headers = getHeaders();
    const viewSignal = signal();
    const resolvingKey = `${activeChatId}:${pending.targetLevel}`;
    if (!trackInFlightLevelUp(resolvingKey)) return { intercepted: true };
    const runController = new AbortController();
    setLevelUpWorkingState({
        chatId: activeChatId,
        previousLevel: pending.previousLevel,
        targetLevel: pending.targetLevel,
        phase: 'resolving',
        abort: () => runController.abort(new DOMException('Level-Up Agent was stopped.', 'AbortError')),
    });
    chatRenderBridge?.onBannerStateChanged?.();
    emitLevelUpTerminalStep('thought', `Level-Up Agent is applying choice for Level ${pending.targetLevel}.`, { chatId: activeChatId });

    try {
        await appendMessage({
            name: playerName || 'Player',
            is_user: true,
            is_system: false,
            mes: text,
            extra: {
                multihogLevelUp: true,
                levelUpPhase: 'choice',
                targetLevel: pending.targetLevel,
            },
        }, { headers, identity, signal, onMessageCommitted: onPlayerMessageCommitted });

        if (viewSignal.aborted || identity().chatId !== activeChatId) {
            return { intercepted: true, detached: true };
        }

        const profile = await resolveLevelUpProfile({ read, resolveProfile, headers });
        const freshIdentity = identity();
        const global = read('global-config', { fields: [] });
        const campaign = read('campaign-config', { chatId: activeChatId, fields: [] });
        const freshTracker = read('tracker', { chatId: activeChatId, fields: ['currentMemo', 'progressionQueue', 'pendingLevelUp'] });

        if (freshTracker.revision !== tracker.revision) throw new Error('Review the updated memo before resolving the choice.');
        if (runController.signal.aborted && !viewSignal.aborted) {
            emitLevelUpTerminalStep('finish', 'Level-Up Agent was stopped.', { chatId: activeChatId });
            return { intercepted: true, aborted: true };
        }
        const combined = combineSignals(viewSignal, runController.signal);
        let run;
        try {
            run = await runUtility({
                callerId: 'level-up-agent',
                purpose: 'Level-Up Agent',
                scope: 'campaign',
                chatId: activeChatId,
                expectedChatRevision: freshIdentity.revision,
                expectedGlobalRevision: global.revision,
                expectedCampaignRevision: campaign.revision,
                expectedTrackerRevision: freshTracker.revision,
                profileId: profile.id,
                expectedProfileRevision: profile.revision,
                intent: {
                    kind: 'level-up-resolve',
                    playerMessage: text,
                },
                headers,
                signal: combined.signal,
                onRun: forwardLevelUpStream,
            });
        } catch (error) {
            if (runController.signal.aborted && !viewSignal.aborted) {
                emitLevelUpTerminalStep('finish', 'Level-Up Agent was stopped.', { chatId: activeChatId });
                return { intercepted: true, aborted: true };
            }
            if (!viewSignal.aborted) {
                emitLevelUpTerminalStep('error', `Level-Up Agent failed: ${error?.message || 'Unknown error.'}`, { chatId: activeChatId });
            }
            throw error;
        } finally {
            combined.cleanup();
        }
        forwardLevelUpStream(run);

        const result = run?.output?.levelUpResolve;
        if (!result) throw new Error('Level-Up Agent returned no resolution output.');
        if (runController.signal.aborted && !viewSignal.aborted) {
            emitLevelUpTerminalStep('finish', 'Level-Up Agent was stopped.', { chatId: activeChatId });
            return { intercepted: true, aborted: true };
        }
        if (viewSignal.aborted || identity().chatId !== activeChatId) {
            return { intercepted: true, detached: true };
        }

        const latestTracker = read('tracker', { chatId: activeChatId, fields: ['currentMemo', 'progressionQueue', 'memoActorBindings'] });
        if (latestTracker.revision !== freshTracker.revision || identity().revision !== freshIdentity.revision) throw new Error('The campaign changed during advancement.');
        if (result.resolved) {
            const priorMemo = String(latestTracker.value?.currentMemo || '');
            const nextMemo = applyLevelUpMemoSections(priorMemo, result.updatedMemoSections, {
                newLevel: pending.targetLevel, actor: pending.actor
                    ? { ...pending.actor, label: latestTracker.value.memoActorBindings?.[pending.actor.actorId]?.label ?? pending.actor.label } : null,
                rolledXp: pending.currentXp ?? pending.rolledXp,
            });
            const lastDelta = computeDelta(priorMemo, nextMemo);
            const values = {
                currentMemo: nextMemo,
                lastDelta,
                ...(pending.actor ? { progressionQueue: latestTracker.value.progressionQueue.filter(item => item.actorId !== pending.actor.actorId
                    || item.newLevel !== pending.targetLevel) } : { lastProcessedLevel: pending.targetLevel }),
                pendingLevelUp: null,
            };
            await appendMessage({
                name: 'Level-Up Agent',
                is_user: false,
                is_system: true,
                mes: result.replyMarkdown,
                extra: {
                    type: 'level_up',
                    multihogLevelUp: true,
                    levelUpPhase: 'resolved',
                    ...(pending.actor ? { actorId: pending.actor.actorId } : {}),
                    targetLevel: pending.targetLevel,
                },
            }, { headers, identity, signal, levelUpUpdate: { expectedRevision: latestTracker.revision, values }, onMessageCommitted: onAgentMessageCommitted });
            emitLevelUpTerminalStep('result', `Level-Up Agent applied choice for Level ${pending.targetLevel}.`, { chatId: activeChatId });
            clearLevelUpWorkingState(activeChatId);
            untrackInFlightLevelUp(resolvingKey);
            chatRenderBridge?.onBannerStateChanged?.();
            onTrackerUpdated?.();
            chatRenderBridge?.onTrackerUpdated?.();
            return { intercepted: true, resolved: true, targetLevel: pending.targetLevel, result };
        }

        const nextPending = {
            ...pending,
            choicePrompt: result.replyMarkdown,
        };
        if (pending.remainingSteps?.length && result.choiceAccepted) {
            const [accepted, ...remainingSteps] = pending.remainingSteps;
            nextPending.remainingSteps = remainingSteps;
            nextPending.acceptedChoices = { ...pending.acceptedChoices, [accepted]: result.appliedChoiceSummary };
        }
        await appendMessage({
            name: 'Level-Up Agent',
            is_user: false,
            is_system: true,
            mes: result.replyMarkdown,
            extra: {
                type: 'level_up',
                multihogLevelUp: true,
                levelUpPhase: 'clarify',
                ...(pending.actor ? { actorId: pending.actor.actorId } : {}),
                targetLevel: pending.targetLevel,
            },
        }, { headers, identity, signal, onMessageCommitted: onAgentMessageCommitted,
            levelUpUpdate: { expectedRevision: latestTracker.revision, values: { pendingLevelUp: nextPending } } });
        emitLevelUpTerminalStep('result', `Level-Up Agent requested clarification for Level ${pending.targetLevel}.`, { chatId: activeChatId });
        clearLevelUpWorkingState(activeChatId);
        untrackInFlightLevelUp(resolvingKey);
        chatRenderBridge?.onBannerStateChanged?.();
        return { intercepted: true, resolved: false, targetLevel: pending.targetLevel, result };
    } finally {
        untrackInFlightLevelUp(resolvingKey);
        clearLevelUpWorkingState(activeChatId);
        chatRenderBridge?.onBannerStateChanged?.();
    }
}

/** Release the composer and defer any queued advancement to the Tracker. */
export async function dismissPendingLevelUp({
    chatId,
    read = readStateComponent,
    commit = commitCampaignValues,
    identity = getChatIdentity,
    onTrackerUpdated,
} = {}) {
    const activeChatId = chatId || identity().chatId;
    if (!activeChatId) return false;
    const tracker = read('tracker', { chatId: activeChatId, fields: ['pendingLevelUp', 'lastProcessedLevel', 'progressionQueue'] });
    const pending = tracker.value?.pendingLevelUp;
    if (!pending) return false;
    const nextProcessed = Math.max(
        Number(tracker.value?.lastProcessedLevel || 0),
        Number(pending.targetLevel || 0),
    ) || null;
    await commit({
        pendingLevelUp: null,
        ...(!pending.actor && nextProcessed ? { lastProcessedLevel: nextProcessed } : {}),
    }, {
        chatId: activeChatId,
        component: 'tracker',
        expectedRevision: tracker.revision,
        mutationId: generateUuid(),
    });
    if (pending.actor) deferLevelUps(activeChatId, (tracker.value.progressionQueue || [])
        .filter(item => item.actorId === pending.actor.actorId));
    onTrackerUpdated?.();
    chatRenderBridge?.onTrackerUpdated?.();
    return true;
}

/** Defer a queued actor's advancement from the banner to their Tracker card. */
export function deferQueuedLevelUp({
    chatId,
    actorId,
    read = readStateComponent,
    identity = getChatIdentity,
    onTrackerUpdated,
} = {}) {
    const activeChatId = chatId || identity().chatId;
    if (!activeChatId || !actorId) return false;
    const queue = read('tracker', { chatId: activeChatId, fields: ['progressionQueue'] }).value?.progressionQueue || [];
    const items = queue.filter(item => item.actorId === actorId);
    if (!items.length) return false;
    deferLevelUps(activeChatId, items);
    onTrackerUpdated?.();
    chatRenderBridge?.onTrackerUpdated?.();
    return true;
}
