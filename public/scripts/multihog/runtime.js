let initialization;

function installStylesheet() {
    if (document.querySelector('link[data-first-party-multihog]')) return;
    for (const file of ['style.css', 'light-theme.css']) {
        const stylesheet = document.createElement('link');
        stylesheet.rel = 'stylesheet';
        stylesheet.href = `/scripts/extensions/multihog/${file}`;
        stylesheet.dataset.firstPartyMultihog = 'true';
        document.head.appendChild(stylesheet);
    }
}

/** Initialize Multihog explicitly as a first-party application subsystem. */
export function initFirstPartyMultihog() {
    if (initialization) return initialization;
    initialization = (async () => {
        installStylesheet();
        const module = await import('../extensions/multihog/index.js');
        await module.multihogReady;
    })();
    return initialization;
}

/** Mount Multihog's Wand menu actions once initExtensions() has created #extensionsMenu. */
export async function mountFirstPartyWandActions() {
    if (!initialization) return;
    await initialization;
    const module = await import('../extensions/multihog/index.js');
    module.installWandTrackerToggle();
}

let applyServerProgress;
let progressModule;

/** Forward server-owned progress in order, and fence lazy startup against navigation. */
export function syncFirstPartyServerRun(run, viewSignal) {
    if (!initialization || viewSignal?.aborted) return;
    if (applyServerProgress) {
        try {
            applyServerProgress(run);
        } catch (error) {
            console.warn('[Multihog] Server turn progress could not be applied:', error);
        }
        return;
    }
    progressModule ??= initialization.then(() => import('./generation-progress-view.js'))
        .then(module => { applyServerProgress = module.syncServerGenerationProgress; });
    void progressModule.then(() => {
        if (!viewSignal?.aborted) applyServerProgress(run);
    }).catch(error => console.warn('[Multihog] Server turn progress could not be applied:', error));
}

/** Captured routing and combat inputs, never the compatibility settings object. */
export async function readFirstPartyGenerationConfiguration() {
    await initFirstPartyMultihog();
    const { readGenerationConfiguration } = await import('./generation-configuration.js');
    return readGenerationConfiguration();
}

export async function readFirstPartyAgentConnection(kind) {
    await initFirstPartyMultihog();
    const { readAgentConnection } = await import('./generation-configuration.js');
    return readAgentConnection(kind);
}

/** Adopt campaign and lore revisions committed by a transactional swipe selection. */
export async function refreshFirstPartyCampaign(chatId) {
    await initFirstPartyMultihog();
    const module = await import('../extensions/multihog/index.js');
    return module.refreshCommittedCampaign(chatId);
}

/** Commit pending first-party edits before a server-owned turn snapshots profiles. */
export async function flushFirstPartyMultihogState() {
    await initFirstPartyMultihog();
    const store = await import('../extensions/multihog/src/state/sqlite-state-store.js');
    await store.flushStateSaves();
}

/** Core navigation is a UI lifecycle, separate from durable content events. */
export async function notifyFirstPartyChatOpened(identity) {
    if (!initialization) return;
    await initialization;
    const module = await import('../extensions/multihog/index.js');
    await module.openCommittedChat(Object.freeze({ chatId: identity.chatId, name: identity.name,
        revision: identity.revision, state: identity.state }));
}

/** Recover an earned advancement if the chat was closed when its turn finished. */
export async function offerFirstPartyQueuedLevelUp(chatId) {
    if (!initialization) return;
    await initialization;
    const { offerCommittedLevelUps } = await import('../extensions/multihog/index.js');
    await offerCommittedLevelUps({ chatId });
}

/**
 * Phase 2 interception: when a pending level-up choice awaits on the current chat,
 * route the user's message directly to the Level-Up Agent instead of the Narrator.
 */
export async function maybeInterceptPendingLevelUp(options = {}) {
    await initFirstPartyMultihog();
    const { readStateComponent } = await import('../extensions/multihog/src/state/sqlite-state-store.js');
    const { getChatIdentity } = await import('../chat-state-client.js');
    const current = getChatIdentity();
    const chatId = options.chatId || current.chatId;
    if (!chatId || current.chatId !== chatId || current.state !== 'loaded') return { intercepted: false };
    if (readStateComponent('campaign-config', { chatId, fields: ['modules'] }).value?.modules?.xp === false) return { intercepted: false };
    const tracker = readStateComponent('tracker', { chatId, fields: ['pendingLevelUp', 'progressionQueue'] });
    if (!tracker?.value?.pendingLevelUp) {
        const { runLevelUpAgent } = await import('./level-up-agent.js');
        const { isLevelUpDeferred, nextQueuedLevelUps } = await import('./level-up-deferral.js');
        const select = queue => nextQueuedLevelUps(queue).find(item =>
            !isLevelUpDeferred(chatId, item) && (!options.selectTrigger || options.selectTrigger(item)));
        let trigger = select(tracker?.value?.progressionQueue);
        while (trigger) {
            const result = await runLevelUpAgent({ chatId, trigger, onMessageCommitted: options.onAgentMessageCommitted });
            if (result?.status !== 'resolved' || getChatIdentity().chatId !== chatId) return { intercepted: true };
            trigger = select(readStateComponent('tracker', { chatId, fields: ['progressionQueue'] }).value?.progressionQueue);
        }
        return { intercepted: false };
    }
    const { resolvePendingLevelUp } = await import('./level-up-agent.js');
    return resolvePendingLevelUp({
        chatId,
        playerMessage: options.text,
        playerName: options.playerName,
        getHeaders: () => options.headers || {},
        onPlayerMessageCommitted: options.onPlayerMessageCommitted,
        onAgentMessageCommitted: options.onAgentMessageCommitted,
        onTrackerUpdated: options.onTrackerUpdated,
    });
}

/** Clear the active campaign's tracker memo, quests, and history, optionally unlinking its PC Card. */
export async function clearFirstPartyTracker({ removePcCard = false } = {}) {
    await initFirstPartyMultihog();
    const [{ clearTrackerDocument }, { resetTrackerHistorySelection }, { syncMemoView }, { getChatIdentity }] = await Promise.all([
        import('../extensions/multihog/src/state/sqlite-state-store.js'),
        import('./tracker-history-selection.js'),
        import('./tracker-view.js'),
        import('../chat-state-client.js'),
    ]);
    const before = getChatIdentity();
    await clearTrackerDocument();
    let pcCardRemoved = false;
    let pcCardError = null;
    if (removePcCard && before.chatId && getChatIdentity().chatId === before.chatId) {
        try {
            const { createPlayerCardEditor } = await import('./player-card-editor.js');
            const editor = createPlayerCardEditor();
            if (editor.card) {
                await editor.unlink();
                pcCardRemoved = true;
            }
        } catch (error) {
            pcCardError = error;
        }
    }
    resetTrackerHistorySelection();
    syncMemoView();
    const dp = document.getElementById('rpg-tracker-delta-content');
    if (dp) dp.innerHTML = '<span class="delta-empty">Log cleared.</span>';
    return { pcCardRemoved, pcCardError };
}

/** Open the State Tracker panel in Raw View and focus the memo textarea. */
export async function openFirstPartyRawView() {
    await initFirstPartyMultihog();
    const panel = document.getElementById('rpg-tracker-panel');
    const viewBtn = document.getElementById('rpg-tracker-view-btn');
    const memoEl = document.getElementById('rpg-tracker-memo');
    if (!(panel instanceof HTMLElement) || !(viewBtn instanceof HTMLElement) || !(memoEl instanceof HTMLTextAreaElement)) {
        return false;
    }
    if (panel.style.display === 'none') {
        panel.style.display = 'flex';
        try { localStorage.setItem('rpg_tracker_visible', 'true'); } catch { /* ignore storage errors */ }
    }
    if (panel.classList.contains('rt-panel-collapsed')) {
        const collapseBtn = panel.querySelector('#rpg-tracker-collapse-btn');
        if (collapseBtn instanceof HTMLElement) collapseBtn.click();
    }
    if (panel.classList.contains('rt-panel-mode-agent')) {
        const trackerModeBtn = panel.querySelector('#rt-panel-mode-tracker');
        if (trackerModeBtn instanceof HTMLElement) trackerModeBtn.click();
    }
    if (panel.classList.contains('rt-tutorial-active')) {
        viewBtn.click();
    }
    const { readPanelUi } = await import('./panel-ui-state.js');
    if (readPanelUi('renderedViewActive')) {
        viewBtn.click();
        // Wait for rawMemo.flush() inside the toggle handler before focusing the textarea.
        for (let i = 0; i < 40 && readPanelUi('renderedViewActive'); i++) {
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    }
    if (!readPanelUi('renderedViewActive') && memoEl.style.display !== 'none') {
        memoEl.focus();
    }
    return true;
}

/** Open the Adventure Companion bot chat inside the Multihog panel. */
export async function openFirstPartyAdventureCompanion() {
    await initFirstPartyMultihog();
    const { openAdventureCompanion } = await import('../extensions/multihog/adventure-companion.js');
    openAdventureCompanion();
    return true;
}
