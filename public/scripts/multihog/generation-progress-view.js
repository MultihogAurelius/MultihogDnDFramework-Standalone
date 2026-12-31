import { createServerRunSync } from '../extensions/multihog/src/features/generation/server-run-sync.js';
import { getActiveDatabaseCampaignId, readStateComponent } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { broadcastAgentStep, broadcastStateTrackerStep } from '../extensions/multihog/src/ui/panel/agent-terminal.js';
import { isLorebookTaskRunning, isUpdaterTaskRunning } from '../chat-submission-service.js';
import { isMapEvolutionRunning } from '../extensions/multihog/map-evolution.js';
import { setTrackerBusy } from './runtime-status.js';
import { clearLevelUpWorkingState, isLevelUpAgentActive } from './level-up-working-state.js';
import { clearCombatInitBanner, syncCombatInitBannerFromRun } from './combat-init-banner.js';
import { getSharedCombatSliceGate } from './combat-slice-gate.js';

// Presentation only; server jobs and committed components remain authoritative.
let serverAgentBusy = false;
let serverWorkingTabs = new Set();
let levelUpDetectedHandler = null;
let levelUpTriggerHandler = null;
let restHandler;
const handledRests = new Set();
const deferredLevelUpTriggers = new Map();
let revealSyncAttached = false;

function flushDeferredLevelUpTriggers() {
    const gate = getSharedCombatSliceGate();
    for (const [runId, entry] of deferredLevelUpTriggers) {
        const view = gate.getView(runId);
        if (view?.active && !view.finalReleased) continue;
        deferredLevelUpTriggers.delete(runId);
        levelUpTriggerHandler?.(entry);
    }
}

function ensureRevealSyncListener() {
    if (revealSyncAttached || !globalThis.document?.addEventListener) return;
    revealSyncAttached = true;
    globalThis.document.addEventListener('rt_combat_reveal_sync', flushDeferredLevelUpTriggers);
}

export function registerLongRestHandler(handler) {
    restHandler = handler;
}
const detectedLevelUpRuns = new Set();
const handledLevelUpRuns = new Set();

export function registerLevelUpDetectedHandler(handler) {
    levelUpDetectedHandler = typeof handler === 'function' ? handler : null;
    return () => { if (levelUpDetectedHandler === handler) levelUpDetectedHandler = null; };
}

export function registerLevelUpTriggerHandler(handler) {
    levelUpTriggerHandler = typeof handler === 'function' ? handler : null;
    return () => { if (levelUpTriggerHandler === handler) levelUpTriggerHandler = null; };
}

export function updateAgentStatusIndicator(running = isLorebookTaskRunning(), root = globalThis.document) {
    const stop = root?.getElementById?.('rt-agent-stop-btn');
    const play = root?.getElementById?.('rt-agent-router-manual-run');
    const canStop = isLorebookTaskRunning() || isUpdaterTaskRunning() || serverAgentBusy;
    const busy = running || canStop || serverAgentBusy;
    if (stop && stop.disabled === canStop) stop.disabled = !canStop;
    const opacity = busy ? '0.3' : '';
    if (play && play.style.opacity !== opacity) play.style.opacity = opacity;
    const workingTabs = new Set(serverWorkingTabs);
    if (isLorebookTaskRunning()) workingTabs.add('lorebook_agent');
    if (isUpdaterTaskRunning()) workingTabs.add('map_updater');
    if (isMapEvolutionRunning()) workingTabs.add('map_evolution');
    const activeChatId = getActiveDatabaseCampaignId();
    if (activeChatId && isLevelUpAgentActive(activeChatId)) workingTabs.add('state_tracker');
    const terminalTabs = root?.getElementById?.('rt-agent-terminal-tabs');
    if (terminalTabs?.querySelectorAll) {
        for (const btn of terminalTabs.querySelectorAll('.rt-agent-terminal-tab-btn')) {
            btn.classList.toggle('rt-agent-terminal-tab-working', workingTabs.has(btn.getAttribute('data-terminal-tab')));
        }
    }
}

const applyProgress = createServerRunSync({
    getActiveChatId: getActiveDatabaseCampaignId,
    onTrackerProgress: broadcastStateTrackerStep,
    onAgentProgress: broadcastAgentStep,
    setTrackerBusy,
    setAgentBusy(busy) {
        serverAgentBusy = busy;
    },
    setWorkingTabs(tabs) {
        serverWorkingTabs = new Set(tabs);
    },
});

export function syncServerGenerationProgress(run) {
    const previousBusy = serverAgentBusy;
    const previousTabs = serverWorkingTabs;
    applyProgress(run);
    if (serverAgentBusy !== previousBusy || serverWorkingTabs !== previousTabs) updateAgentStatusIndicator();
    if (run?.mode !== 'manual' && run?.mode !== 'rebuild') syncCombatInitBannerFromRun(run, globalThis.document, {
        getCombatManual: chatId => {
            try { return readStateComponent('campaign-config', { chatId, fields: ['combatManual'] }).value.combatManual; } catch { return undefined; }
        },
        getTrackerMemo: chatId => {
            try { return readStateComponent('tracker', { chatId, fields: ['currentMemo'] }).value.currentMemo; } catch { return ''; }
        },
    });
    if (!run?.id) return;
    if (restHandler && run.status === 'finalized' && !handledRests.has(run.id)
        && run.jobs?.some(job => ['narrator', 'state-tracker'].includes(job.kind) && job.status === 'succeeded' && job.output?.longRest)) {
        handledRests.add(run.id);
        if (handledRests.size > 128) handledRests.delete(handledRests.values().next().value);
        // Standalone manual tracking may have no message to rewind.
        const restRunId = run.mode === 'manual' && !run.selectedVariantId ? undefined : run.id;
        restHandler(run.chatId, run.assistantMessageId, run.mode, restRunId);
    }
    const trackerJob = (run.jobs || []).find(job =>
        job?.kind === 'state-tracker' && job?.status === 'succeeded' && job?.output?.levelUpTrigger);

    if (run.status === 'failed' || run.status === 'aborted') {
        if (detectedLevelUpRuns.has(run.id) && !handledLevelUpRuns.has(run.id)) {
            handledLevelUpRuns.add(run.id);
            while (handledLevelUpRuns.size > 128) handledLevelUpRuns.delete(handledLevelUpRuns.keys().next().value);
            levelUpDetectedHandler?.({ chatId: run.chatId, runId: run.id, trigger: null, cancelled: true });
        }
        return;
    }

    if (trackerJob && !detectedLevelUpRuns.has(run.id) && !handledLevelUpRuns.has(run.id)) {
        detectedLevelUpRuns.add(run.id);
        while (detectedLevelUpRuns.size > 128) detectedLevelUpRuns.delete(detectedLevelUpRuns.keys().next().value);
        levelUpDetectedHandler?.({ chatId: run.chatId, runId: run.id, trigger: trackerJob.output.levelUpTrigger });
    }

    if (run.status !== 'finalized' || handledLevelUpRuns.has(run.id) || !trackerJob) return;
    handledLevelUpRuns.add(run.id);
    while (handledLevelUpRuns.size > 128) handledLevelUpRuns.delete(handledLevelUpRuns.keys().next().value);
    const triggerPayload = { chatId: run.chatId, runId: run.id, trigger: trackerJob.output.levelUpTrigger };
    const gateView = getSharedCombatSliceGate().getView(run.id);
    if (gateView?.active && !gateView.finalReleased) {
        ensureRevealSyncListener();
        deferredLevelUpTriggers.set(run.id, triggerPayload);
        return;
    }
    levelUpTriggerHandler?.(triggerPayload);
}
export function resetServerGenerationProgress() {
    handledRests.clear();
    deferredLevelUpTriggers.clear();
    applyProgress.reset();
    clearLevelUpWorkingState();
    clearCombatInitBanner();
    updateAgentStatusIndicator();
    globalThis.document?.dispatchEvent?.(new Event('rt_agent_terminal_reset'));
}
