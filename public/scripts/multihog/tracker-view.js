import { initiativeWarning } from './combat-tool-contract.js';
import { refreshCampaignRecordsView } from '../extensions/multihog/src/ui/panel/campaign-records-controller.js';
import { substituteParams } from '../../script.js';
import { readTrackerDisplayState } from './tracker-display-state.js';
import { parseQuestsFromMemo, isArchivedQuestStatus, extractCurrentTimeStr, computeDelta } from '../extensions/multihog/memo-processor.js';
import { getTrackerHistoryIndex } from './tracker-history-selection.js';
import { readPanelUi } from './panel-ui-state.js';
import { buildCombatDisplayMemo } from '../extensions/multihog/src/state/combat-persistence.js';
import { getActiveChatId } from '../extensions/multihog/state-manager.js';
import { createNoChatBanner } from './no-chat-gate.js';
import { loadCollapsed, loadDetached, isOnboardingMemo, renderTabModeView, renderMemoAsCards, renderQuestLog, getTimeOfDayInfo } from '../extensions/multihog/renderer.js';
import { captureXpGainAnimationState, playXpGainAnimation } from '../extensions/multihog/src/ui/panel/xp-gain-animation.js';
import { captureBarChangeAnimationState, playBarChangeAnimations } from '../extensions/multihog/src/ui/panel/bar-change-animation.js';
import { bindRenderedCardEvents } from '../extensions/multihog/src/ui/panel/card-events.js';
import { isCharacterCreatorPanelOpen } from './character-creator-state.js';
import { showCharacterRollPanel } from '../extensions/multihog/character-creator.js';
import { createDetachedPanel } from '../extensions/multihog/src/ui/panel/detached-panel.js';
import { checkAndTriggerAutoGenerations } from '../extensions/multihog/portraits.js';
import { renderCommittedMemo } from './raw-memo-editor.js';
import { syncEconomyAnchorView } from './economy-anchor-editor.js';
import { refreshDayNightCycleFromMemo, applyPanelBackgroundToDom } from '../extensions/multihog/src/ui/panel/panel-appearance.js';
import { sectionPages as _sectionPages } from './tracker-render-state.js';
import { isAgentPanelVisible } from './agent-view-refresh.js';
import { refreshProsePortraits } from './combat-turns.js';
import { getChatViewSignal } from '../chat-state-client.js';
import { refreshImmersionView } from '../extensions/multihog/src/ui/panel/panel-scene-view.js';
import { isLevelUpAgentActive } from './level-up-working-state.js';
import { getCombatTrackerDisplayOverride } from './combat-slice-gate.js';

let artworkFrame;
export function refreshArtworkViews() {
    artworkFrame ??= requestAnimationFrame(() => {
        artworkFrame = null;
        refreshRenderedView();
        refreshProsePortraits();
        if (isAgentPanelVisible()) {
            void refreshCampaignRecordsView('artwork').catch(() => {});
        } else {
            void refreshImmersionView().catch(() => {});
        }
    });
}

const renderedRegions = new WeakMap();
function updateRegion(element, html, context = '', warning = '', beforeReplace) {
    const previous = renderedRegions.get(element);
    if (previous?.html === html && previous.context === context && previous.warning === warning) return false;
    beforeReplace?.();
    element.innerHTML = html;
    showInitiativeWarning(element, warning);
    renderedRegions.set(element, { html, context, warning });
    return true;
}

export function substituteDisplayMacros(text) {
    if (!text) return text;
    try {
        return substituteParams(text);
    } catch (_) {
        return text;
    }
}

export function scheduleDeferred(fn) {
    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => { void fn(); }, { timeout: 2500 });
    } else {
        setTimeout(() => { void fn(); }, 0);
    }
}

/**
 * Quests for UI display: active quests from memo; archived from settings.quests when enabled.
 * @param {string} memoText
 * @returns {any[]}
 */
export function getDisplayQuests(memoText, view = readTrackerDisplayState({ layout: true })) {
    const s = { ...view.tracker, ...view.config };
    const showArchive = s.syspromptModules?.questsShowArchive !== false;
    const memoQuests = parseQuestsFromMemo(memoText);
    const activeFromMemo = memoQuests.filter(q => !isArchivedQuestStatus(q.status));

    if (!showArchive) {
        return activeFromMemo;
    }

    const memoIds = new Set(memoQuests.map(q => q.id));
    const archivedFromSettings = (s.quests || []).filter(q =>
        isArchivedQuestStatus(q.status) && !memoIds.has(q.id),
    );
    // Include archived rows still in memo until the next strip pass
    const archivedFromMemo = memoQuests.filter(q => isArchivedQuestStatus(q.status));

    const seen = new Set();
    /** @type {any[]} */
    const deduped = [];
    for (const q of [...activeFromMemo, ...archivedFromMemo, ...archivedFromSettings]) {
        if (!q?.id || seen.has(q.id)) continue;
        seen.add(q.id);
        deduped.push(q);
    }

    if (memoQuests.length > 0 || /\[QUESTS\]/i.test(memoText || '')) {
        return deduped;
    }
    if (getTrackerHistoryIndex() === -1 && s.quests && s.quests.length > 0) {
        return s.quests;
    }
    return activeFromMemo;
}

function showInitiativeWarning(root, warning) {
    if (!warning) return;
    const order = root.querySelector('.rt-combat-initiative');
    if (!order) return;
    const note = document.createElement('small');
    note.textContent = warning;
    order.after(note);
}

export function refreshRenderedView() {
    if (!readPanelUi('renderedViewActive')) return;
    const view = readTrackerDisplayState({ layout: true });
    const s = { ...view.tracker, ...view.config };
    const historyIndex = getTrackerHistoryIndex(view.history);
    const displayOverride = historyIndex === -1
        ? getCombatTrackerDisplayOverride(view.chatId || getActiveChatId())
        : null;
    const memo = historyIndex === -1
        ? (displayOverride ? displayOverride.currentMemo : s.currentMemo)
        : view.history.memos[historyIndex];
    const defeatedUi = displayOverride ? displayOverride.combatDefeatedUi : s.combatDefeatedUi;
    const scheduleEntries = (displayOverride?.combatSchedule ?? s.combatSchedule)?.entries;
    const warning = historyIndex === -1 ? initiativeWarning(scheduleEntries) : '';
    const displayMemo = substituteDisplayMacros(historyIndex === -1
        ? buildCombatDisplayMemo(memo, defeatedUi)
        : memo);
    const xpAnimationContext = `${getActiveChatId() || 'global'}::${historyIndex === -1 ? 'live' : `history-${historyIndex}`}`;

    const collapsed = loadCollapsed();
    const detached = loadDetached();

    // Extract world time from THIS snapshot for frustration computation
    const timeMatch = (memo || '').match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i);
    const currentTime = timeMatch ? extractCurrentTimeStr(timeMatch[1]) : '';

    const el = document.getElementById('rpg-tracker-render');
    const panel = document.getElementById('rpg-tracker-panel');
    if (el && panel?.style.display !== 'none' && !panel?.classList.contains('rt-panel-collapsed')
        && !panel?.classList.contains('rt-panel-mode-agent')) {
        const onboarding = isOnboardingMemo(memo);
        const existingOnboarding = onboarding ? el.querySelector('.rt-empty') : null;
        const previousOnboardingKey = el.dataset?.onboardingChatKey;
        const preserveActiveFlow = Boolean(existingOnboarding?.querySelector(
            '#rt-adventure-wizard.is-open, .rt-quickstart button.is-busy, .rt-random-char-btn.is-busy, #rt-cr-generate-btn.is-busy',
        ));
        if (!view.chatId) {
            if (preserveActiveFlow) return;
            delete el.dataset?.onboardingChatKey;
            if (renderedRegions.get(el)?.context === 'no-chat') return;
            el.replaceChildren(createNoChatBanner({
                variant: 'empty',
                title: 'No chat open',
                message: 'Start a new chat to continue.',
            }));
            renderedRegions.set(el, { context: 'no-chat' });
            const footerTime = document.getElementById('rt-footer-time');
            if (footerTime) footerTime.style.display = 'none';
            return;
        }
        const xpAnimationHost = el;
        let capturedXp, capturedBars;
        let replaced = false;
        const questsEnabled = s.syspromptModules?.quests !== false && !onboarding;
        const onboardingChatKey = view.chatId;
        const preserveOnboardingDom = Boolean(existingOnboarding) && (
            previousOnboardingKey === onboardingChatKey || preserveActiveFlow
        );

        if (!preserveOnboardingDom) {
            let html;

            if (s.panelLayoutMode === 'tabs') {
                const questsCtx = questsEnabled ? { quests: getDisplayQuests(displayMemo, view), currentTime } : null;
                html = renderTabModeView(displayMemo, _sectionPages, questsCtx);
            } else {
                html = renderMemoAsCards(displayMemo, null, _sectionPages);
                // Append quest log section if module is enabled and we are not on the onboarding screen
                if (questsEnabled) {
                    html += renderQuestLog(getDisplayQuests(displayMemo, view), currentTime, collapsed, detached);
                }
            }

            replaced = updateRegion(el, html, xpAnimationContext, warning, () => {
                capturedXp = captureXpGainAnimationState(xpAnimationHost, xpAnimationContext);
                capturedBars = captureBarChangeAnimationState(el, xpAnimationContext);
            });
        }
        if (el.dataset) {
            if (onboarding && previousOnboardingKey !== onboardingChatKey) el.dataset.onboardingChatKey = onboardingChatKey;
            else if (!onboarding && previousOnboardingKey) delete el.dataset.onboardingChatKey;
        }
        if (replaced) {
            playXpGainAnimation(xpAnimationHost, capturedXp, xpAnimationContext);
            playBarChangeAnimations(el, capturedBars, xpAnimationContext);
            bindRenderedCardEvents(el, memo, false);

            // Restore Character Creator panel if it was open before the DOM swap (onboarding screen only)
            if (onboarding) {
                const emptyEl = el.querySelector('.rt-empty');
                if (emptyEl && isCharacterCreatorPanelOpen()) {
                    showCharacterRollPanel(emptyEl);
                }
            }
        }

        // In Tab Mode, surface the current in-world time in the footer so it stays
        // glanceable without needing to open the Time tab.
        const footerTime = document.getElementById('rt-footer-time');
        if (footerTime) {
            if (s.panelLayoutMode === 'tabs' && currentTime) {
                const { emoji, color } = getTimeOfDayInfo(currentTime);
                const label = emoji ? `${emoji} ${currentTime}` : currentTime;
                const title = `Current Time: ${currentTime}`;
                const textColor = color !== 'inherit' ? color : '';
                if (footerTime.style.display !== 'inline-flex') footerTime.style.display = 'inline-flex';
                if (footerTime.style.color !== textColor) footerTime.style.color = textColor;
                if (footerTime.textContent !== label) footerTime.textContent = label;
                if (footerTime.title !== title) footerTime.title = title;
            } else {
                footerTime.style.display = 'none';
            }
        }
    }

    // Update any detached panels
    detached.forEach(tag => {
        const panel = document.getElementById(`rt-detached-panel-${tag}`);
        if (panel) {
            const body = panel.querySelector('.rpg-tracker-detached-body');
            if (body) {
                let capturedXp, capturedBars;
                const html = tag === 'QUESTS'
                    ? renderQuestLog(getDisplayQuests(displayMemo, view), currentTime, collapsed, detached, 'QUESTS')
                    : renderMemoAsCards(displayMemo, tag, _sectionPages);
                if (!updateRegion(body, html, xpAnimationContext, tag === 'COMBAT' ? warning : '', () => {
                    capturedXp = captureXpGainAnimationState(body, xpAnimationContext);
                    capturedBars = captureBarChangeAnimationState(body, xpAnimationContext);
                })) return;
                playXpGainAnimation(body, capturedXp, xpAnimationContext);
                playBarChangeAnimations(body, capturedBars, xpAnimationContext);
                bindRenderedCardEvents(body, memo, true);
            }
        } else {
            // Panel missing, recreate it
            createDetachedPanel(tag, { refresh: refreshRenderedView });
        }
    });

    if (displayOverride) {
        refreshDayNightCycleFromMemo(memo || '');
    }
}

let lastArtScan;
function scheduleMemoArtworkScan(chatId, memo) {
    const signal = getChatViewSignal();
    if (!chatId || lastArtScan?.signal === signal && lastArtScan.memo === memo) return;
    const scan = lastArtScan = { signal, memo };
    scheduleDeferred(async () => {
        if (signal.aborted || scan !== lastArtScan || chatId !== getActiveChatId() || isLevelUpAgentActive(chatId)) {
            if (scan === lastArtScan) lastArtScan = null;
            return;
        }
        try {
            await checkAndTriggerAutoGenerations(refreshArtworkViews);
        } catch (error) {
            if (scan === lastArtScan) lastArtScan = null;
            console.error('[RPG Tracker] Automatic artwork scan failed:', error);
        }
    });
}

export function syncMemoView() {
    const textarea = /** @type {HTMLTextAreaElement|null} */ (document.getElementById('rpg-tracker-memo'));
    const navLabel = document.getElementById('rpg-tracker-nav-label');
    const btnBack = /** @type {HTMLButtonElement|null} */ (document.getElementById('rpg-tracker-nav-back'));
    const btnFwd = /** @type {HTMLButtonElement|null} */ (document.getElementById('rpg-tracker-nav-fwd'));
    const counter = document.getElementById('rpg-tracker-count');
    if (!textarea || !navLabel) return;

    const view = readTrackerDisplayState(), history = view.history;
    const index = getTrackerHistoryIndex(history);
    const currentPos = index + 1;

    if (index === -1) {
        // LIVE stone
        renderCommittedMemo(textarea, view.tracker.currentMemo);
        textarea.readOnly = !view.chatId;
        navLabel.classList.remove('clickable');
        navLabel.title = 'Current Live State';
    } else {
        // Snapshot stone
        if (textarea.value !== history.memos[index]) textarea.value = history.memos[index];
        textarea.readOnly = true;
        navLabel.classList.add('clickable');
        navLabel.title = 'Click to RESTORE this state as LIVE';
    }

    const label = currentPos === 0 ? '[ LIVE ]' : `[ -${currentPos} 🔄 ]`;
    if (navLabel.textContent !== label) navLabel.textContent = label;

    if (btnBack) btnBack.disabled = !view.chatId || (!history.stale && currentPos >= history.memos.length);
    if (btnFwd) btnFwd.disabled = currentPos <= 0;

    const count = `~${Math.round(textarea.value.length / 2.62)} tokens`;
    if (counter && counter.textContent !== count) counter.textContent = count;
    syncEconomyAnchorView();

    // Update delta panel: always show the diff that created the currently-viewed state
    const deltaPanel = document.getElementById('rpg-tracker-delta-content');
    if (deltaPanel) {
        let deltaHtml = '';
        const activeIdx = index;

        if (activeIdx === -1) {
            deltaHtml = view.tracker.lastDelta || '<span class="delta-empty">No changes yet.</span>';
        } else {
            const current = history.memos[activeIdx];
            const previous = history.memos[activeIdx + 1] || '';
            deltaHtml = computeDelta(previous, current);
        }
        updateRegion(deltaPanel, deltaHtml);
    }

    // Day/Night Cycle — tint all tracker panels + header sky badge from [TIME].
    refreshDayNightCycleFromMemo(textarea.value || '');
    applyPanelBackgroundToDom();

    refreshRenderedView();
    if (!getCombatTrackerDisplayOverride(view.chatId)) scheduleMemoArtworkScan(view.chatId, view.tracker.currentMemo);
    void refreshImmersionView();
}
