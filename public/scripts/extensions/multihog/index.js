import { presentJourney, renderJourney } from './journey-card.js';
import { applyChatSetup } from './src/state/chat-setup.js';
import { multihogFetch } from '../../multihog/api-fetch.js';
import { Popup } from '../../popup.js';
import { isAdmin } from '../../user.js';
import { showSettingsConfirmPopup, withSettingsPopupTheme } from './src/ui/settings-popup.js';
import { refreshSettingsView } from '../../multihog/settings-view.js';
import { registerLayoutResetCommand } from '../../multihog/layout-reset-command.js';
import { refreshArtworkViews, refreshRenderedView, syncMemoView } from '../../multihog/tracker-view.js';
import { isAgentPanelVisible, scheduleAgentManifestRefresh, refreshAgentManifestNow, refreshLorebookAgentViewsNow } from "../../multihog/agent-view-refresh.js";
import { showPortraitSettingsMenu, showLocationImageSettingsMenu } from '../../multihog/visual-settings-dialogs.js';
import { showRelationshipSettings } from '../../multihog/relationship-settings.js';
import { bindSettingsHelpIcons, showComponentsExplanation, showLorebookAgentDocumentation, showNarrativePacingExplanation, showQuestsHardcoreExplanation, showRngExplanation } from '../../multihog/help-dialogs.js';
import { renderRuntimeStatus } from '../../multihog/runtime-status.js';
import { bindRuntimePower } from '../../multihog/runtime-power.js';
import { setPanelContentMode } from "../../multihog/panel-content-mode.js";

import { EXAMPLES, COLOR_EXAMPLES, RESERVED_TRACKER_TAGS } from "./constants.js";
import { DEFAULT_MODULES, MODULE_BOOK_CATEGORY, normalizeStockPromptOverrides, getNpcRelationshipMax, clampRelationshipValue, relationshipBarPct, applyRelTierBadgeElement, sanitizeRouterState, DEFAULT_NPC_SECTIONS, DEFAULT_PC_SECTIONS, clearExtensionLocalStorageUiState } from "./state-manager.js";
import { refreshManagedMain } from '../../multihog/main-prompt-runtime.js';

import { runManualTracker } from '../../multihog/tracker-actions.js';
import { mountApiConnectionsGenerationProfiles, showGenerationProfiles } from '../../multihog/generation-profiles-ui.js';
import { showImageJobs } from '../../multihog/image-jobs-ui.js';
import { triggerCurrentSceneArt } from '../../multihog/image-generation-client.js';

import { readVisualState } from '../../multihog/visual-state.js';


import { syncLocationMappingRuntime, registerDiceSlashCommand, getNarrativeBlocks } from './narrative-hooks.js';
import { escapeHtml, cleanToolCallMessage, extractCurrentTimeStr, parseInWorldTime, sanitizeLorebookRecordContent, memoForGmContext } from "./memo-processor.js";
import { formatCurrentCampaignTime as formatInWorldTime } from '../../multihog/campaign-time.js';
import { renderCommittedMemo } from '../../multihog/raw-memo-editor.js';
import { readTrackerDisplayState } from '../../multihog/tracker-display-state.js';
import { moveTrackerHistoryCursor } from '../../multihog/tracker-history-view.js';
import { getTrackerHistoryIndex, selectTrackerHistoryIndex, resetTrackerHistorySelection } from '../../multihog/tracker-history-selection.js';
import { renderWorldScheduleStatus, renderEvolutionScheduleStatus } from '../../multihog/schedule-status.js';
import { bindNativeScheduleControls, refreshNativeScheduleControls } from '../../multihog/native-schedule-controls.js';
import { renderExternalDriftMenu } from '../../multihog/world-drift-controls.js';
import { renderEvolutionCurveballMenu } from '../../multihog/evolution-curveball-controls.js';
import { bindEvolutionSiteControls, refreshMapEvolutionSelectedList } from '../../multihog/evolution-site-controls.js';
import { bindNativeAgentConfiguration, refreshNativeAgentConfiguration } from '../../multihog/native-agent-configuration.js';
import { bindCalendarConfiguration } from '../../multihog/calendar-configuration.js';

import { bindPortraitPromptLibrary, refreshPortraitPromptLibrary } from '../../multihog/portrait-prompt-library.js';
import { PORTRAIT_PROMPT_FIELDS } from '../../multihog/portrait-prompt-contract.js';
import { refreshProsePortraits } from '../../multihog/combat-turns.js';
import { IMAGE_PREFERENCE_FIELDS } from '../../multihog/image-preferences-contract.js';
import { NPC_CARD_FIELDS } from '../../multihog/npc-card-preferences.js';
import { refreshPromptConfigurationViews, registerPromptConfigurationView } from '../../multihog/prompt-configuration-views.js';
import { openPromptLibrary, renderPromptLibraryBadge } from '../../multihog/prompt-library-ui.js';
import { bindSkeletonSourceControls } from '../../multihog/skeleton-source-controls.js';
import { bindWorldNextDueControl } from '../../multihog/world-next-due-control.js';
import { installPromptReleaseUpdates } from '../../multihog/prompt-release-ui.js';
import { bindNativePromptResets } from '../../multihog/native-prompt-resets.js';
import { escapeHtmlWithColor, renderLorebookTerminal, terminalCommitKey, MARKER_TYPE_MAP, getMarkerLibraryKeys } from "./renderer.js";
import { initializeDebugViewer, refreshDebugViewer, toggleDebugViewer } from './debug-viewer.js';
import { getLorebookManifest, deleteDungeonMapFromLocationEntry, isRouterRunning, stopRouterPass } from './router.js';
import { isUpdaterTaskRunning as isMapUpdaterRunning, stopUpdaterTask as stopMapUpdaterPass } from '../../chat-submission-service.js';
import { isMapEvolutionRunning, listMappedEvolutionSites, runMapEvolutionPass, stopMapEvolutionPass } from './map-evolution.js';
import { installStoryMode } from './src/ui/story-mode.js';
import { installSpectatorUi } from './src/ui/spectator-ui.js';
import { installCyoaKeyboardNav } from './src/ui/cyoa-keyboard-nav.js';
import { power_user } from '../../power-user.js';
import { applyMultihogUpdate, showMoreMessages, chat, deleteChatFrom, isGenerating, doNavbarIconClick, getCurrentChatId, getRequestHeaders, getShowMultihogUpdateDialog, setShowMultihogUpdateDialog, addOneMessage, updateMessageBlock, reloadCurrentChat } from '../../../script.js';
import { eventSource, event_types } from '../../events.js';
import { readDeferredLevelUps } from '../../multihog/level-up-deferral.js';
import { isLevelUpAgentActive, registerLevelUpChatBridge, runLevelUpAgent } from '../../multihog/level-up-agent.js';
import { findActiveLevelUpPrompt } from '../../multihog/level-up-contract.js';
import { bindLevelUpDocsControls, refreshLevelUpDocsControls } from '../../multihog/level-up-docs-ui.js';
import {
    clearLevelUpWorkingState,
    getLevelUpWorkingState,
    syncPendingLevelUpBanner,
} from '../../multihog/level-up-banner.js';
import {
    bindLevelUpChoiceButtons,
    syncLevelUpChoiceButtonStates,
} from '../../multihog/level-up-choices.js';
import { renderTemplateAsync } from '../../templates.js';

import { submitUserMessage, submitLorebookTask } from '../../chat-submission-service.js';
import { isServerGenerationFailureHandled } from '../../multihog/generation-failure.js';
import { captureWorldTask } from '../../multihog/world-actions.js';
import { getChatIdentity, getChatViewSignal, reconcileSqlitePendingLevelUp } from '../../chat-state-client.js';
import { captureWorldHistoryPurge } from '../../multihog/world-history-actions.js';
import { updateSkeletonStatus } from '../../multihog/skeleton-status-view.js';
import { bindConnectionControls, refreshConnectionControls } from '../../multihog/connection-controls.js';
import { registerMessageRenderHandler } from '../../message-render-service.js';
import { scaleImageToLandscape, applyPortraitData, applyLocationImageData, autoGeneratePartyPortraits, removeAllPortraits, checkAndTriggerAutoGenerations, autoGenerateEnemyPortraits, forceCheckAutoGenerations, resetAutoGenerationTracking, resolveLocationImageWithMeta, normalizeLocationPath, buildLocationPath, resolvePortraitSrcForPlayerCharacter, triggerBackgroundPortraitGeneration, hasPollinationsKey, savePollinationsKey, imageGenToast } from "./portraits.js";
import { fileToDataUrl } from '../../multihog/image-file.js';
import { buildImmersionSceneState, renderImmersionViewHtml, loadLocationEntryByPath, loadNpcEntryByKey } from "./immersion.js";
import { countEmbeddedPortraitDataUrls, purgeAllPortraitData, lookupCustomPortraitSrc, collectAllPortraitRefs, isManagedPortraitPath } from './portrait-storage.js';
import { loadPanelGeometry, loadDeltaHeight, makeDraggable, makeResizableTR, makeResizableBR, makeResizableBL, setupResizeObserver, setupDeltaResize, canResizePanels, jqueryToggleSlide, resolveViewportClampedGeometry, clampFloatingPanelToViewport } from './ui-geometry.js';
import { applyCustomTheme, bindLightThemeBrightness, bindStatusFooterBackground, openThemeWizard, readThemeSettings, refreshSavedThemesList, saveThemeToLibrary, selectTrackerTheme, undoThemeChange } from './theme-manager.js';

import { createOrSelectGameMasterCard, resolveNarratorCardName } from './src/ui/game-master-card.js';

import { bindAdventureCompanionSettingsDrawer, openAdventureCompanion, closeAdventureCompanion, loadAdventureCompanionForChat } from './adventure-companion.js';
import { openDisplayGroupsManager } from './display-groups.js';
import { refreshOrderList, exportModules, importModulesFromJson, openNpcSectionEditor, openPcSectionEditor } from "./ui-editors.js";
import { openGameSystemWizard, openManageGameSystems, openSystemPromptControlRoom, syncAllNarratorTogglesForUnlockState } from './game-systems.js';
import { LOCATION_MAPPING_SECTION_TAG, findActiveUnlockedBaseOverride } from "./src/state/section-enabled.js";
import { bindNativeNarratorOptions, readNarratorOptions } from '../../multihog/narrator-options.js';
import { readCyoaConfiguration } from '../../multihog/cyoa-configuration-editor.js';
import { showCyoaSettingsPopup } from '../../multihog/cyoa-settings-dialog.js';
import { updateCyoaStyle } from '../../multihog/cyoa-style.js';
import { openDiceBuilder } from '../../multihog/dice-builder.js';
import { openManageGameCartridges, promptAndSaveCurrentAsCartridge } from './game-cartridges.js';
import {
    deleteNpcFromLibrary,
    exportNpcToFile,
    fetchSrcAsDataUrl,
    importNpcPackages,
} from './npc-library.js';
const RENDERING_TAGS_LIBRARY = [];
import { bindRenderedCardEvents } from './src/ui/panel/card-events.js';

import { scalePanelBackgroundImage, applyPanelBackgroundToDom, applyTrackerThemeToDom, refreshDayNightCycleFromMemo, refreshDayNightCycleFromCurrentMemo, PANEL_BG_TRACKER_KEYS, PANEL_BG_AGENT_KEYS } from './src/ui/panel/panel-appearance.js';
import { bindPanelBackgroundControls } from './src/ui/panel/panel-background-controls.js';
import {
    readStateComponent,
    commitGlobalValues,
    approveCustomFieldValue,
    flushStateSaves,
    getStateStoreStatus,
    initializeSqliteStateStore,
    installDatabaseChatChangeGuard,
    ensureDatabaseCampaignLoaded,
    getActiveDatabaseCampaignId,
    refreshDatabaseCampaign,
    getBootstrapEventCursor,
    resetLoadedStateToFactory,
    clearTrackerDocument,
    refreshTrackerHistory,
    onStateViewsChanged,
    flushHeldStateViewNotifications,
} from './src/state/sqlite-state-store.js';
import { registerLevelUpTriggerHandler, registerLongRestHandler, resetServerGenerationProgress, updateAgentStatusIndicator } from '../../multihog/generation-progress-view.js';
import { registerCombatRetryReloadHandler, syncActiveCombatBanner } from '../../multihog/combat-init-banner.js';
import { clearCombatTrackerDisplayOverride, isCombatTrackerRefreshDeferred } from '../../multihog/combat-slice-gate.js';
import { startPreparation } from '../../multihog/spell-preparation-ui.js';
import { resumeAfterRest } from '../../../script.js';
import { restContinuation } from '../../multihog/spell-preparation.js';
import { refreshImmersionView, resetSceneView } from './src/ui/panel/panel-scene-view.js';
import { campaignRefreshTargets, createLifecycleFeed, summarizeLifecycleBatch } from '../../multihog/lifecycle-client.js';
import { bindRelationshipFeedback } from '../../multihog/relationship-feedback.js';
import { generateCustomField } from '../../multihog/custom-field-generation-client.js';
import { renderCustomFieldPreview } from './renderer.js';
import { captureUtilityEditorContext, assertUtilityEditorContext } from '../../multihog/utility-editor-context.js';
import { createCustomModuleEditor } from '../../multihog/custom-module-editor.js';
import { inspectCustomModuleClear } from '../../multihog/custom-module-clear.js';
import { createPanel as buildPanel } from './src/ui/panel/panel-builder.js';
import { createChatStateLoader } from './src/features/chat/chat-state-loader.js';

import { openImageGenerationSettings } from '../../multihog/image-generation-settings-link.js';
import { branchCampaignChat } from './src/features/chat/branch-campaign.js';
import {
    initSettingsOverlay,
    openSettingsOverlay,
    closeSettingsOverlay,
    getSettingsOverlayRoot,
    openConnectionsModelsSettings,
    setSettingsDrawerOpen,
} from './src/ui/settings-overlay.js';
import { installSillyTavernChangesNotice } from './src/ui/sillytavern-changes-notice.js';
import { installWhatsNew } from './src/ui/whatsnew.js';
import { decorateCyoaMechanicsInButton, replaceCyoaChoiceHosts, restoreEscapedCyoaChoiceMarkup, splitMixedCyoaChoiceHost } from './src/ui/panel/cyoa-markup.js';
import { decorateStatusFooter } from './src/ui/panel/status-footer.js';
import { decorateChatXpAwards } from '../../multihog/xp-awards.js';
import { applyRevealIn } from './src/ui/reveal-in.js';


import { applyMapThemeToRoot } from './src/state/map-themes.js';
import { bindMapThemeControls, refreshMapThemeControls } from '../../multihog/map-theme-controls.js';
import { readMapThemePreferences } from '../../multihog/map-theme-editor.js';

export { RENDERING_TAGS_LIBRARY };
export { bindRenderedCardEvents };
export { applyPanelBackgroundToDom, applyTrackerThemeToDom };
RENDERING_TAGS_LIBRARY.push(...getMarkerLibraryKeys().map(key => `((${key})) ${MARKER_TYPE_MAP[key].example}`));
export const FOLDER_NAME = 'multihog';
function syncPersistenceSafetyWarning(status = getStateStoreStatus()) {
    const warningId = 'rpg-tracker-persistence-warning';
    let warning = document.getElementById(warningId);
    if (!status.unsafe) {
        warning?.remove();
        return;
    }
    if (!warning) {
        warning = document.createElement('div');
        warning.id = warningId;
        warning.className = 'rpg-tracker-persistence-warning';
        warning.setAttribute('role', 'alert');
        document.body?.appendChild(warning);
    }
    warning.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i><span><b>Multihog changes are not safely stored.</b> Keep this tab open. The framework will keep retrying automatically.</span>';
}
/** Compact colored tier badge for NPC grid cards. */


/** Row of both tier badges (friendship + affection) for the NPC grid card. */


/** Full "Friendship tier: FRIENDLY — genuine warmth..." block with visible hint text. Used in the NPC detail popup. */



function onNativeConfigurationSaved({ keys = [] } = {}) {
    trackerPanel?.refreshSchedules();
    if (keys.includes('debugBenchEta')) {
        refreshRenderedView();
        const chatId = getActiveDatabaseCampaignId();
        if (chatId) void refreshCommittedCampaign(chatId).catch(error => console.error('[Multihog] Bench ETA refresh failed:', error));
    }
    if (keys.some(key => NPC_CARD_FIELDS.includes(key))) { refreshPromptConfigurationViews(document); refreshRenderedView(); }
    if (keys.some(key => IMAGE_PREFERENCE_FIELDS.includes(key))) {
        const displayImageKeys = ['enablePortraits', 'npcPortraits', 'locationImages', 'portraitAutoApplyLocationBackground', 'portraitAutoGenerateSceneView', 'agentImmersionMode'];
        if (keys.includes('enablePortraits')) refreshRenderedView();
        if (keys.includes('prosePortraits') || keys.includes('enablePortraits')) refreshProsePortraits();
        if (keys.some(key => displayImageKeys.includes(key))) {
            void refreshLorebookAgentViewsNow({ forceLayoutRefresh: true }).catch(error => console.error('[Multihog] Image view refresh failed:', error));
        }
        const auto = ['portraitAutoGeneratePlayer', 'portraitAutoGenerateParty', 'portraitAutoGenerateEnemies', 'portraitAutoGenerateNpcs', 'portraitAutoGenerateLocations'];
        const selected = keys.filter(key => auto.includes(key));
        if (selected.length && Object.values(readStateComponent('global-config', { fields: selected }).value).some(Boolean)) {
            void forceCheckAutoGenerations(refreshArtworkViews).catch(error => console.error('[Multihog] Automatic image check failed:', error));
        }
        if (keys.includes('portraitAutoGenerateSceneView')) {
            const cfg = readStateComponent('global-config', { fields: ['portraitAutoGenerateSceneView', 'locationImages', 'portraitGeneratorSource'] }).value;
            const identity = getChatIdentity();
            if (cfg.portraitAutoGenerateSceneView && cfg.locationImages && identity.state === 'loaded' && identity.chatId && identity.revision) {
                void triggerCurrentSceneArt({
                    chatId: identity.chatId,
                    expectedChatRevision: identity.revision,
                    source: cfg.portraitGeneratorSource || 'pollinations',
                    headers: getRequestHeaders(),
                }).then(res => {
                    if (res?.queued) imageGenToast('info', 'Generating scene art for current location…', 'RPG Tracker');
                }).catch(error => {
                    console.error('[Multihog] Real-Time scene art trigger failed:', error);
                    toastr.error(error?.message || 'Could not start scene art generation.', 'RPG Tracker');
                });
            }
        }
    }
    if (keys.some(key => PORTRAIT_PROMPT_FIELDS.includes(key))) refreshPortraitPromptLibrary();
    if (keys.includes('dayNightCycleEnabled')) refreshDayNightCycleFromCurrentMemo();
    if (keys.some(key => ['panelLayoutMode', 'inventoryWorthMode', 'showTotalInventoryValue', 'narrativePacing', 'customSysprompt', 'animateAllCustomBarChanges', 'animateHpBarChanges'].includes(key))) refreshRenderedView();
    if (keys.includes('chatLinkEnabled')) {
        const enabled = readStateComponent('global-config', { fields: ['chatLinkEnabled'] }).value.chatLinkEnabled;
        toastr[enabled ? 'success' : 'info'](enabled ? 'Chat Link behavior enabled.' : 'Chat Link behavior paused. Campaign data remains attached to this chat.', 'RPG Tracker');
    }
}


/** Confirm the inspected immutable campaign targets, then await one atomic commit. */
async function confirmAndPurgeWorldHistory({ skeletonOnly = false } = {}) {
    const task = captureWorldHistoryPurge({ skeletonOnly });
    const subject = skeletonOnly ? 'World Skeleton' : 'World History';
    let acknowledged = false;
    try {
        const inspection = await task.inspect();
        if (inspection.detached) return;
        if (skeletonOnly && !inspection.skeletonCleared) {
            toastr.info('This campaign has no skeleton entries.', subject);
            return;
        }
        const body = skeletonOnly
            ? `Delete all ${inspection.skeletonCleared} skeleton premises in this campaign? World Reports and ordinary campaign lore will be kept.`
            : `
            <div style="text-align:left; font-size:13px; line-height:1.5;">
                <p>Remove the inspected World Currents history from this campaign?</p>
                <ul style="margin:8px 0; padding-left:20px;">
                    <li>${inspection.worldCleared} metadata-tagged World Currents report(s)</li>
                    <li>${inspection.skeletonCleared} metadata-tagged Skeleton seed entries</li>
                    <li>The campaign's World timer, location advancement clocks, Skeleton summary and report-application references</li>
                </ul>
                <p>Ordinary lore, maps, chat messages and other campaigns are not removed. Book names do not select these targets.</p>
                <p>If any inspected entry or state changes while this dialog is open, the purge is rejected.</p>
            </div>`;
        const choice = await Popup.show.confirm(skeletonOnly ? 'Delete World Skeleton?' : 'Purge World History for this Campaign?', body,
            withSettingsPopupTheme({ okButton: skeletonOnly ? 'Delete Skeleton' : 'Purge', cancelButton: 'Cancel' }));
        if (choice !== 1 || !task.isCurrent()) return;
        const result = await task.purge();
        if (result.detached || !task.isCurrent()) return;
        acknowledged = result.ok === true;
        if (result.refreshRequired) {
            toastr.warning(`${subject} was removed, but the view could not refresh. Reload before editing.`, 'World Currents');
            return;
        }
        renderWorldScheduleStatus();
        await updateSkeletonStatus();
        if (!task.isCurrent()) return;
        scheduleAgentManifestRefresh(true);
        const message = skeletonOnly ? `Deleted ${result.skeletonCleared} skeleton entries.`
            : `Purged ${result.worldCleared} report(s) and ${result.skeletonCleared} skeleton entries.`;
        if (result.projection?.healthy === false) toastr.warning(`${message} Compatibility projections still require repair.`, 'World Currents');
        else toastr.success(message, 'World Currents');
    } catch (error) {
        if (task.isCurrent()) toastr.error(acknowledged
            ? `${subject} was removed, but its display could not refresh: ${error.message}`
            : `Purge failed: ${error.message}`, 'World Currents');
    }
}

function sleepMs(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}



// The entrypoint mounts controllers after acknowledged campaign state loads.
let trackerPanel = null;
let spectatorUi = null;
let displayedChatId = null;
let bindLevelUpChoicesRef = null;
let syncLevelUpChoicesRef = null;
function refreshScheduleControls() {
    refreshNativeScheduleControls();
    trackerPanel?.refreshSchedules();
}

const loadChatState = createChatStateLoader({
    isAgentPanelVisible,
    normalizeStockPromptOverrides,
    refreshOrderList,
    refreshScheduleControls,
    renderRouter: () => trackerPanel?.renderRouter(),
    resetAutoGenerationTracking,
    sanitizeRouterState,
    scheduleAgentManifestRefresh,
    scheduleAutoApply,
    syncMemoView,
});


/** Adopt an explicitly opened core chat, never an extension refresh signal. */
export async function openCommittedChat(identity) {
    if (identity?.state !== 'loaded' && identity?.state !== 'unloaded') return;
    const resolvedId = String(identity.chatId || '');
    if (displayedChatId === resolvedId) {
        refreshScheduleControls();
        refreshNativeAgentConfiguration();
        bindNativeNarratorOptions();
        return;
    }
    await ensureDatabaseCampaignLoaded(resolvedId);
    if (getActiveDatabaseCampaignId() !== resolvedId) return;
    if (resolvedId) {
        const signal = getChatViewSignal();
        const current = getChatIdentity();
        const pending = readStateComponent('tracker', { chatId: resolvedId, fields: ['pendingLevelUp'] }).value?.pendingLevelUp;
        if (current.chatId === resolvedId && current.state === 'loaded' && pending && !findActiveLevelUpPrompt(chat, pending.targetLevel)) {
            try {
                const result = await reconcileSqlitePendingLevelUp({ headers: getRequestHeaders(), identity: current, signal });
                if (!result.detached) await refreshDatabaseCampaign(resolvedId);
            } catch (error) {
                if (!signal.aborted) console.warn('[Multihog] Could not reconcile the deleted level-up prompt:', error);
            }
        }
        if (signal.aborted || getActiveDatabaseCampaignId() !== resolvedId) return;
    }
    displayedChatId = resolvedId;
    relationshipDisplayChanged();
    resetSceneView();
    resetServerGenerationProgress();
    loadChatState(resolvedId);
    if (!resolvedId) {
        refreshScheduleControls();
        resetTrackerHistorySelection();
        syncMemoView();
        void trackerPanel?.renderRouter();
        loadAdventureCompanionForChat(null);
    }
    void spectatorUi?.open(resolvedId || null);
    syncAllNarratorTogglesForUnlockState();
    bindNativeNarratorOptions();
    scheduleAgentManifestRefresh(true);
    refreshNativeAgentConfiguration();
    clearLevelUpWorkingState();
    refreshLevelUpDocsControls(document);
    syncPendingLevelUpBanner(document);
    updateAgentStatusIndicator();
    bindLevelUpChoicesRef?.();
    void refreshDebugViewer(chat);
}


/**
 * Emergency UI rebuild: clear stuck layout localStorage (detached agent off-screen,
 * missing Lorebook Agent tab, hidden panel) and recreate the tracker panels.
 * @param {{ quiet?: boolean }} [opts]
 * @returns {string} status message
 */
function resetTrackerUi(opts = {}) {
    const quiet = !!opts.quiet;
    try { if (typeof closeAdventureCompanion === 'function') closeAdventureCompanion(); } catch (_) {}

    // Layout / visibility keys that can leave the UI unreachable
    localStorage.removeItem('rpg_tracker_agent_detached');
    localStorage.removeItem('rpg_tracker_adventure_companion_detached');
    localStorage.removeItem('rpg_tracker_dungeon_map_detached');
    setPanelContentMode('tracker');
    localStorage.setItem('rpg_tracker_visible', 'true');
    for (const key of [...Object.keys(localStorage)]) {
        if (key === 'rpg_tracker_geometry' || key.startsWith('rpg_tracker_geometry_')) {
            localStorage.removeItem(key);
        }
    }

    document.getElementById('rpg-tracker-panel')?.remove();
    document.querySelector('body > #rpg-tracker-agent')?.remove();
    document.querySelectorAll('body > .rpg-tracker-detached-panel').forEach((el) => el.remove());

    createPanel();
    renderRuntimeStatus();
    if (typeof applyPanelBackgroundToDom === 'function') applyPanelBackgroundToDom();

    const msg = 'Multihog UI reset: panels rebuilt, detached/layout state cleared.';
    if (!quiet && typeof toastr !== 'undefined') {
        toastr['success'](msg, 'RPG Tracker');
    }
    console.log('[RPG Tracker]', msg);
    return msg;
}

function toggleTrackerPanelVisibility() {
    const panel = document.getElementById('rpg-tracker-panel');
    if (!panel) return;
    const isHidden = panel.style.display === 'none';
    panel.style.display = isHidden ? 'flex' : 'none';
    localStorage.setItem('rpg_tracker_visible', String(isHidden));
}

export function installWandTrackerToggle() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;
    document.getElementById('multihog_toggle_tracker_wand')?.remove();
    const wandToggle = $('<button type="button" id="multihog_toggle_tracker_wand" class="wand-menu-action list-group-item"></button>');
    wandToggle.append('<i class="fa-solid fa-table-columns" aria-hidden="true"></i>', $('<span></span>').text('Toggle State Tracker'));
    wandToggle.on('click', toggleTrackerPanelVisibility);
    $(menu).append(wandToggle);
}

let lastRelationshipPaint;
function relationshipDisplayChanged() {
    const chatId = getActiveDatabaseCampaignId();
    if (!chatId) return false;
    const signal = getChatViewSignal();
    const values = readStateComponent('tracker', { chatId, fields: [
        'npcRelationshipMax', 'npcRelationshipValues', 'npcRelationshipLog',
    ] }).value;
    const key = JSON.stringify(values);
    const changed = lastRelationshipPaint?.signal !== signal || lastRelationshipPaint.key !== key;
    lastRelationshipPaint = { signal, key };
    return changed;
}

/** Re-render the panels that read campaign state a server-owned job just committed. */
function applyServerCampaignRefresh(changes) {
    const targets = campaignRefreshTargets(changes);
    if (targets.tracker) {
        clearCombatTrackerDisplayOverride(getActiveDatabaseCampaignId());
        syncMemoView();
        syncPendingLevelUpBanner(document);
        syncLevelUpChoicesRef?.();
    }
    if (targets.config) refreshLevelUpDocsControls(document);
    if (isAgentPanelVisible() && !targets.lore && (targets.config || targets.tracker || targets.scheduler)) {
        void trackerPanel?.renderRouter({ statusOnly: true });
    }
    if (targets.scheduler) trackerPanel?.refreshSchedules();
    if (targets.artwork) refreshArtworkViews();
    const relationshipsChanged = targets.tracker && relationshipDisplayChanged();
    if ((targets.records || relationshipsChanged) && isAgentPanelVisible()) {
        void refreshLorebookAgentViewsNow().catch(() => {});
    } else if (!targets.tracker && !targets.artwork && (targets.lore || targets.map)) {
        void refreshImmersionView().catch(() => {});
    }
    if (targets.lore) {
        if (isAgentPanelVisible()) void trackerPanel?.renderRouter({ updateScene: false });
        document.dispatchEvent(new CustomEvent('rt_lore_history_changed', { detail: { source: 'server-pass' } }));
        setTimeout(() => {
            const chatId = getActiveDatabaseCampaignId();
            if (chatId && !isLevelUpAgentActive(chatId)) {
                void checkAndTriggerAutoGenerations(refreshArtworkViews).catch(error => {
                    console.warn('[Multihog] Post-lore automatic art check failed:', error);
                });
            }
        }, 0);
    }
}

/** Refresh panels after a committed non-generation mutation, such as swipe selection. */
export async function refreshCommittedCampaign(chatId) {
    const result = await refreshDatabaseCampaign(chatId);
    if (result.refreshed) applyServerCampaignRefresh(result);
    return result;
}

/** Sync the Tracker and composer banner after committed level-ups; no modal popup. */
export async function offerCommittedLevelUps({ chatId, runId }) {
    const identity = getChatIdentity();
    const signal = getChatViewSignal();
    if (identity.chatId !== chatId || identity.state !== 'loaded') return;
    if (runId) await refreshCommittedCampaign(chatId);
    if (signal.aborted) return;
    syncPendingLevelUpBanner(document);
}

let handleCommittedGenerationEvents = () => {};

function startCommittedLifecycleFeed() {
    const refresh = async (force = false, loreChanged = false, visualChanged = false) => {
        const chatId = getActiveDatabaseCampaignId();
        const signal = getChatViewSignal();
        const result = await refreshDatabaseCampaign(chatId, { includeGlobal: true, force });
        if (signal.aborted || chatId !== getActiveDatabaseCampaignId() || result.eventCursor == null) {
            throw new Error('The active chat changed during committed refresh; retrying for the new identity.');
        }
        const components = visualChanged && !result.components.includes('visual')
            ? [...result.components, 'visual']
            : result.components;
        applyServerCampaignRefresh({ ...result, components, loreScopeChanged: result.loreScopeChanged || loreChanged });
        if (result.globalChanged) refreshSettingsView();
        return result.eventCursor;
    };
    const isLifecycleVisualDeferred = activeChatId => isCombatTrackerRefreshDeferred(activeChatId)
        || document.documentElement.classList.contains('rt-smooth-streaming');
    let deferredRefresh = null;
    let deferredLevelUpEvents = [];
    let deferredChatId = null;
    let deferredView = null;
    const flushDeferredLifecycle = event => {
        const activeChatId = getActiveDatabaseCampaignId();
        if (deferredView?.aborted || (deferredChatId && activeChatId !== deferredChatId)) {
            deferredRefresh = null;
            deferredLevelUpEvents = [];
            deferredChatId = null;
            deferredView = null;
            return;
        }
        const reason = event?.type === 'rt_combat_reveal_sync' ? event.detail?.reason : null;
        if (reason === 'settled') {
            refreshRenderedView();
            return;
        }
        if (reason === 'released') {
            if (!deferredRefresh) {
                clearCombatTrackerDisplayOverride(activeChatId);
            }
            refreshRenderedView();
        }
        if (isLifecycleVisualDeferred(activeChatId)) return;
        const pendingRefresh = deferredRefresh;
        const pendingLevelUps = deferredLevelUpEvents;
        deferredRefresh = null;
        deferredLevelUpEvents = [];
        deferredChatId = null;
        deferredView = null;
        if (pendingRefresh?.adopted) {
            flushHeldStateViewNotifications();
            if (pendingRefresh.adopted.globalChanged) refreshSettingsView();
            applyServerCampaignRefresh({ components: [...pendingRefresh.adopted.components], loreScopeChanged: pendingRefresh.adopted.loreScopeChanged });
            for (const ev of pendingLevelUps) {
                void offerCommittedLevelUps({ chatId: ev.chatId })
                    .catch(error => toastr.error(error.message, 'Level-Up Agent'));
            }
        } else if (pendingRefresh) {
            void refresh(false, pendingRefresh.loreChanged, pendingRefresh.visualChanged)
                .then(() => {
                    for (const ev of pendingLevelUps) {
                        void offerCommittedLevelUps({ chatId: ev.chatId, runId: ev.generationId, variantId: ev.variantId })
                            .catch(error => toastr.error(error.message, 'Level-Up Agent'));
                    }
                })
                .catch(error => {
                    console.error('[Multihog] Deferred lifecycle refresh failed:', error);
                    toastr.error(error.message, 'Committed state refresh');
                });
        } else {
            for (const ev of pendingLevelUps) {
                void offerCommittedLevelUps({ chatId: ev.chatId, runId: ev.generationId, variantId: ev.variantId })
                    .catch(error => toastr.error(error.message, 'Level-Up Agent'));
            }
        }
    };
    document.addEventListener('rt_combat_reveal_sync', flushDeferredLifecycle);
    document.addEventListener('rt_smooth_streaming_sync', flushDeferredLifecycle);
    const feed = createLifecycleFeed({
        cursor: getBootstrapEventCursor(),
        readPage: async (after, signal) => {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 15_000);
            const cancel = () => controller.abort();
            signal.addEventListener('abort', cancel, { once: true });
            try {
                const response = await multihogFetch(`/api/multihog/events?after=${after}&limit=100`, {
                    headers: getRequestHeaders(), cache: 'no-store', signal: controller.signal,
                });
                if (!response.ok) throw new Error(`Committed lifecycle feed failed (${response.status}).`);
                return await response.json();
            } finally {
                clearTimeout(timeout);
                signal.removeEventListener('abort', cancel);
            }
        },
        onEvents: async events => {
            const batchView = getChatViewSignal();
            const summary = summarizeLifecycleBatch(events, getActiveDatabaseCampaignId());
            const activeChatId = getActiveDatabaseCampaignId();
            const defer = isLifecycleVisualDeferred(activeChatId);
            if (summary.refresh) {
                if (defer) {
                    deferredChatId = activeChatId;
                    deferredView = batchView;
                    deferredRefresh = {
                        loreChanged: Boolean(deferredRefresh?.loreChanged || summary.loreChanged),
                        visualChanged: Boolean(deferredRefresh?.visualChanged || summary.visualChanged),
                        adopted: deferredRefresh?.adopted,
                    };
                    // Smooth Streaming only hides prose and tracker text; adopt committed state now so Visuals/Map and the location background switch when generation finishes.
                    if (!isCombatTrackerRefreshDeferred(activeChatId)) {
                        const result = await refreshDatabaseCampaign(activeChatId, { includeGlobal: true, silent: true });
                        if (!batchView.aborted && activeChatId === getActiveDatabaseCampaignId() && result.eventCursor != null) {
                            // The last reveal can finish while the read is in flight.
                            if (!deferredRefresh) {
                                flushHeldStateViewNotifications();
                                if (result.globalChanged) refreshSettingsView();
                                const components = summary.visualChanged ? [...result.components, 'visual'] : result.components;
                                applyServerCampaignRefresh({ components, loreScopeChanged: result.loreScopeChanged || summary.loreChanged });
                            } else {
                                const adopted = deferredRefresh.adopted || { components: new Set(), loreScopeChanged: false, globalChanged: false };
                                adopted.globalChanged = adopted.globalChanged || Boolean(result.globalChanged);
                                for (const component of result.components) adopted.components.add(component);
                                if (summary.visualChanged) adopted.components.add('visual');
                                adopted.loreScopeChanged = adopted.loreScopeChanged || result.loreScopeChanged || summary.loreChanged;
                                deferredRefresh.adopted = adopted;
                                if (adopted.loreScopeChanged || result.components.some(component => ['map', 'tracker', 'visual', 'campaign-config'].includes(component)) || summary.visualChanged) {
                                    void refreshImmersionView().catch(() => {});
                                }
                            }
                        }
                    }
                } else {
                    await refresh(false, summary.loreChanged, summary.visualChanged);
                }
            }
            if (batchView.aborted) throw new Error('The active chat changed during committed refresh; retrying for the new identity.');
            handleCommittedGenerationEvents(summary.events);
            for (const event of summary.events) {
                if (event.type !== 'turn:barrier-satisfied') continue;
                if (isLifecycleVisualDeferred(activeChatId)) {
                    deferredChatId = activeChatId;
                    deferredView = batchView;
                    deferredLevelUpEvents.push(event);
                } else {
                    void offerCommittedLevelUps({ chatId: event.chatId, runId: summary.refresh ? undefined : event.generationId, variantId: event.variantId })
                        .catch(error => toastr.error(error.message, 'Level-Up Agent'));
                }
            }
            if (summary.events.some(event => event.type === 'prompt:snapshot-committed') && !summary.loreChanged && isAgentPanelVisible()) {
                void trackerPanel?.renderRouter({ updateScene: false });
            }
            if (!summary.loreChanged && summary.events.some(event => event.type === 'generation:finalized' || event.type === 'turn:barrier-satisfied')) {
                document.dispatchEvent(new CustomEvent('rt_generation_tick'));
            }
        },
        onReset: () => {
            clearCombatTrackerDisplayOverride(getActiveDatabaseCampaignId());
            deferredRefresh = null;
            deferredLevelUpEvents = [];
            deferredChatId = null;
            deferredView = null;
            return refresh(true, true);
        },
        onError: error => {
            console.error('[Multihog] Committed lifecycle refresh failed:', error);
            toastr.error(error.message, 'Committed state refresh');
        },
    });
    window.addEventListener('pagehide', () => feed.stop());
    window.addEventListener('pageshow', () => feed.start());
    feed.start();
}



/**
 * UI Implementation
 */
function createPanel() {
    trackerPanel = buildPanel({
        DEFAULT_MODULES,
        MODULE_BOOK_CATEGORY,
        DEFAULT_NPC_SECTIONS,
        DEFAULT_PC_SECTIONS,
        applyLocationImageData,
        applyPanelBackgroundToDom,
        applyPortraitData,
        applyRelTierBadgeElement,
        autoGenerateEnemyPortraits,
        autoGeneratePartyPortraits,
        buildImmersionSceneState,
        buildLocationPath,
        canResizePanels,
        checkAndTriggerAutoGenerations,
        clampFloatingPanelToViewport,
        resolveViewportClampedGeometry,
        clampRelationshipValue,
        confirmAndPurgeWorldHistory,
        deleteDungeonMapFromLocationEntry,
        deleteNpcFromLibrary,
        escapeHtml,
        escapeHtmlWithColor,
        exportNpcToFile,
        extractCurrentTimeStr,
        fetchSrcAsDataUrl,
        formatInWorldTime,
        getLorebookManifest,
        getNarrativeBlocks,
        getNpcRelationshipMax,
        getRequestHeaders,
        importNpcPackages,
        isMapUpdaterRunning,
        isMapEvolutionRunning,
        loadChatState,
        loadDeltaHeight,
        loadLocationEntryByPath,
        loadNpcEntryByKey,
        loadPanelGeometry,
        lookupCustomPortraitSrc,
        makeDraggable,
        makeResizableBL,
        makeResizableBR,
        makeResizableTR,
        memoForGmContext,
        navigateSnapshot,
        normalizeLocationPath,
        openNpcSectionEditor,
        openPcSectionEditor,
        parseInWorldTime,
        refreshAgentManifestNow,
        refreshArtworkViews,
        refreshDayNightCycleFromMemo,
        refreshLorebookAgentViewsNow,
        refreshRenderedView,
        relationshipBarPct,
        removeAllPortraits,
        renderImmersionViewHtml,
        renderLorebookTerminal,
        terminalCommitKey,
        resolveLocationImageWithMeta,
        resolvePortraitSrcForPlayerCharacter,
        runMapEvolutionPass,
        listMappedEvolutionSites,
        sanitizeLorebookRecordContent,
        scaleImageToLandscape,
        setupDeltaResize,
        setupResizeObserver,
        showLocationImageSettingsMenu,
        showPortraitSettingsMenu,
        stopRouterPass,
        stopMapUpdaterPass,
        stopMapEvolutionPass,
        syncMemoView,
        triggerBackgroundPortraitGeneration,
        updateAgentStatusIndicator,
    });
    return trackerPanel;
}

async function navigateSnapshot(direction) {
    const identity = getChatIdentity(), signal = getChatViewSignal();
    if (identity.state !== 'loaded') return;
    try {
        const before = readTrackerDisplayState();
        if (getTrackerHistoryIndex() === -1 || before.history.stale) await refreshTrackerHistory();
        if (signal.aborted || getChatIdentity().chatId !== identity.chatId) return;
        const view = readTrackerDisplayState();
        selectTrackerHistoryIndex(view.history, moveTrackerHistoryCursor(view.history, getTrackerHistoryIndex(view.history), direction));
        syncMemoView();
    } catch (error) { if (!signal.aborted) toastr.error(error.message || 'History unavailable.', 'Multihog'); }
}

function updateUIMemo(text) {
    if (getTrackerHistoryIndex() !== -1) return; // don't clobber snapshot view
    const textarea = /** @type {HTMLTextAreaElement|null} */ (document.getElementById('rpg-tracker-memo'));
    if (textarea) renderCommittedMemo(textarea, text);
    const counter = document.getElementById('rpg-tracker-count');
    if (counter) counter.textContent = `~${Math.round(text.length / 2.62)} tokens`;
}


const RENDER_HINTS = {
    CHARACTER: {
        label: 'Entity Rows — HP Bars (Characters)',
        description: 'Each entity is one row with an HP bar. First line: "Name (Race/Class): cur/max HP". Sub-lines: Combat (BAB), Gear, Attr, Saves, Skills, Traits, Feats, Abilities, HD, Status.',
        example: 'Korgath Iron-Hide (Dwarven Warrior): 32/32 HP\nCombat: BAB: +2 | Ranged (1 attack): +3 | Melee (1 attack): +5\nGear: Volcanic Mace (+1 / 2d6+3), AC: 13 (Furs)\nAttr: STR 16 (+3), DEX 12 (+1), CON 16 (+3), INT 8 (-1), WIS 16 (+3), CHA 6 (-2)\nSaves: Fort +6 | Ref +1 | Will +1\nSkills: Athletics +5, Intimidation +4\nTraits: Darkvision (60 ft)\nFeats: Power Attack (-2 melee attack, +4 melee damage)\nAbilities: Second Wind (Recover 1d10+2 HP; 1/1 per short rest)\nAbilities: Action Surge (Take another action; 1/1 per short rest)\nHD: d10 (2/2)\nStatus: Healthy'
    },
    COMBAT: {
        label: 'Entity Rows — HP Bars (Enemies)',
        description: 'Entity rows with COMBAT ROUND header. Martial: weapon Att/def. Caster: Spell Atk + Spell DC + backup weapon, then Cantrips/Level N Spells lines (same rendering as PARTY).',
        example: 'COMBAT ROUND 1\nInitiative/Turn Order: Cultist Acolyte (15) -> Elite Enforcer (10)\nENEMIES:\nCultist Acolyte: 15/15 HP\nAtt/def: Spell Atk +4 | Spell DC 14 | Dagger (1 attack, +1 / 1d4-1 Piercing) | Robes (AC: 11)\nSaves: Fort +1, Ref +2, Will +3\nAbilities: Arcane Ward (Reduce incoming damage by 3; 1/1)\nSpells: Cantrips: Fire Bolt, Prestidigitation\nSpells: Level 1 (2/2): Magic Missile, Shield\nOther: Soldier Tier Spellcaster\nStatus: Healthy\n\nElite Enforcer: 42/42 HP\nAtt/def: Warhammer (2 attacks, +9/+4 / 1d10+4 Bludgeoning) | Plate Armor (AC: 17)\nSaves: Fort +5, Ref +3, Will +4\nAbilities: Brutal Strike (On a Warhammer hit, deal +1d10 Bludgeoning damage and force a Fort DC 16 save or knock the target prone; 2/2)\nOther: Elite Tier\nStatus: Healthy'
    },
    SPELLS: {
        label: 'Spell Pips — Slot Tracker',
        description: 'One line per spell level. Cantrips: comma-separated names. Slots: "Level N (available/max): Spell1, Spell2".',
        example: 'Cantrips: Guidance, Resistance\nLevel 1 (2/2): Cure Wounds, Shield of Faith\nLevel 2 (1/3): Hold Person, Silence'
    },
    INVENTORY: {
        label: 'Bullet Points — Item List',
        description: 'One item per line. Leading "- " dashes are stripped. Supports <font color=...> tags for rarity/class coloring.',
        example: 'Gear:\n- 🗡️ [Rare] Volcanic Mace +1 (2d6+3 Fire) (~350 GP)\nOther Items:\n- 🧪 [Uncommon] Healing Potion x3 (Restores 2d4+2 HP) (~50 GP)'
    },
    ABILITIES: {
        label: 'Oval Pills — Trait Tags',
        description: 'Each line becomes a clickable pill. Text in parentheses (e.g. 10/15) is tracked as a resource. Supports <font color=...> tags.',
        example: 'Lay on Hands (Heal 1 HP per point; 10/15 per long rest)\nDivine Sense (Detect celestials, fiends and undead; 3/4 per long rest)\nDarkvision (See in darkness within 60 ft)'
    }
};

// Row type options shared by both the custom field editor and the global sub-field rules list
const ROW_TYPE_OPTIONS = [
    ['pills', 'Pills (comma-separated chips)'],
    ['badge', 'Badge (single chip)'],
    ['highlight', 'Highlight (paren emphasis)'],
    ['hp_bar', 'HP Bar (X/Y progress)'],
    ['xp_bar', 'XP Bar (X/Y with optional level)'],
    ['kv', 'Key / Value pair'],
    ['text', 'Plain Text'],
];


let _autoApplyTimer = null;
function scheduleAutoApply() {
    syncLocationMappingRuntime();
    const s = readStateComponent('global-config', { fields: ['enabled', 'customSysprompt'] }).value;
    if (!s.enabled || s.customSysprompt) return;
    if (_autoApplyTimer) clearTimeout(_autoApplyTimer);
    _autoApplyTimer = setTimeout(() => { _autoApplyTimer = null; refreshManagedMain(); }, 400);
}

const CONNECTION_SETTINGS_UI = [
    { key: 'state_tracker', control: '#rpg_tracker_connection_source', slot: '#rpg_connection_slot_state_tracker', label: 'State Tracker' },
    { key: 'combat_initializer', control: '#rpg_combat_initializer_connection_source', slot: '#rpg_connection_slot_combat_initializer', label: 'Combat Initializer & Combat Narrator' },
    { key: 'lorebook_agent', control: '#rpg_tracker_router_source', slot: '#rpg_connection_slot_lorebook_agent', label: 'Lorebook Agent' },
    { key: 'adventure_companion', control: '#rpg_adventure_companion_connection_source', slot: '#rpg_connection_slot_adventure_companion', label: 'Adventure Companion' },
    { key: 'game_system_wizard', control: '#rpg_gs_wizard_connection_source', slot: '#rpg_connection_slot_game_system_wizard', label: 'Game System Wizard' },
    { key: 'map_architect', control: '#rpg_map_architect_connection_source', slot: '#rpg_connection_slot_map_architect', label: 'Map Architect' },
    { key: 'map_runtime', control: '#rpg_map_runtime_connection_source', slot: '#rpg_connection_slot_map_runtime', label: 'Map Updater' },
    { key: 'map_evolution', control: '#rpg_map_evolution_connection_source', slot: '#rpg_connection_slot_map_evolution', label: 'World Evolution' },
    { key: 'world_progression', control: '#rpg_world_connection_source', slot: '#rpg_connection_slot_world_progression', label: 'World Currents' },
    { key: 'portraits', control: '#rpg_portrait_connection_source', slot: '#rpg_connection_slot_portraits', label: 'Portrait Generation' },
];

function normalizeCentralConnectionDrawer(drawer, key, label) {
    if (!(drawer instanceof HTMLElement)) return;
    const drawerHeader = drawer.querySelector(':scope > .inline-drawer-toggle');
    drawerHeader?.classList.add('rt-centered-drawer-header', 'rt-central-connection-header');
    drawerHeader?.querySelectorAll(':scope > i:not(.inline-drawer-icon)').forEach(icon => icon.remove());
    const title = drawerHeader?.querySelector('b');
    if (title && label) title.textContent = label;

    drawer.classList.add('rt-central-connection-drawer');
    drawer.classList.remove('open');
    drawer.dataset.connectionKey = key;
    const content = drawer.querySelector(':scope > .inline-drawer-content');
    if (content instanceof HTMLElement) content.style.display = 'none';
}

function openMapThemesSettings() {
    openSettingsOverlay('maparchitect');
    const drawer = document.getElementById('rpg_map_themes_drawer');
    setSettingsDrawerOpen(drawer);
    setTimeout(() => drawer?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }), 80);
}

function organizeConnectionSettingsUI() {
    const settingsRoot = getSettingsOverlayRoot() || document.querySelector('.rpg-tracker-settings');
    if (!settingsRoot) return;

    for (const definition of CONNECTION_SETTINGS_UI) {
        const control = settingsRoot.querySelector(definition.control);
        const drawer = control?.closest('.inline-drawer');
        const slot = settingsRoot.querySelector(definition.slot);
        if (!(drawer instanceof HTMLElement) || !(slot instanceof HTMLElement) || drawer.parentElement === slot) continue;

        const originalParent = drawer.parentElement;
        if (originalParent && !settingsRoot.querySelector(`.rt-connection-shortcut[data-connection-key="${definition.key}"]`)) {
            const shortcut = document.createElement('div');
            shortcut.className = 'rt-connection-shortcut';
            shortcut.dataset.connectionKey = definition.key;
            shortcut.innerHTML = `<span><b>${definition.label} connection</b><small>Managed in Connections &amp; Models.</small></span><button type="button" class="menu_button interactable rt-connection-shortcut-button" data-connection-target="${definition.key}"><i class="fa-solid fa-plug"></i> Configure</button>`;
            originalParent.insertBefore(shortcut, drawer);
        }

        normalizeCentralConnectionDrawer(drawer, definition.key, definition.label);
        slot.appendChild(drawer);
    }

    normalizeCentralConnectionDrawer(
        document.getElementById('rpg_character_creation_connection_drawer'),
        'character_creation',
        'Character Creation & Progression',
    );
}

/**
 * Initialization
 */
export const multihogReady = (async function init() {
    // Guard against double-init (e.g. browser serving a cached copy of this script
    // while the fresh copy also loads). Remove any stale panel/settings first.
    document.getElementById('rpg-tracker-panel')?.remove();
    document.querySelectorAll('.rpg-tracker-settings').forEach(el => el.remove());
    document.getElementById('rt-settings-overlay')?.remove();
    closeSettingsOverlay();

    // Load global configuration and the active campaign before building the UI.
    try {
        await initializeSqliteStateStore({
            getRequestHeaders,
            chatId: getCurrentChatId() || null,
            onStatus: syncPersistenceSafetyWarning,
        });
        installDatabaseChatChangeGuard();
    } catch (error) {
        console.error('[RPG Tracker] SQLite state initialization failed:', error);
        syncPersistenceSafetyWarning({ unsafe: true });
        throw error;
    }


    applyMapThemeToRoot(readMapThemePreferences().mapTheme);
    createPanel();
    applyTrackerThemeToDom();

    const storyMode = installStoryMode({
        getPortrait: name => resolvePortraitSrcForPlayerCharacter(null, name),
        getChat: () => chat,
        showMoreMessages,
        autoScroll: () => power_user.auto_scroll_chat_to_bottom,
        isGenerating,
        undoPending: deleteChatFrom,
    });
    spectatorUi = installSpectatorUi({
        storyMode,
        getPortrait: name => resolvePortraitSrcForPlayerCharacter(null, name),
        getChat: () => chat,
        getHeaders: getRequestHeaders,
    });
    installCyoaKeyboardNav();
    installWandTrackerToggle();

    try {
        // Load Settings UI using the dynamic folder name
        // Use a cache-busting parameter to ensure we get the fresh file from the server
        const cacheBust = { v: Date.now() };
        const settingsHtml = await renderTemplateAsync(`/scripts/extensions/${FOLDER_NAME}/settings.html`, cacheBust, true, true, true);

        // Inject settings into the overlay BEFORE ID-based jQuery bindings below.
        initSettingsOverlay(settingsHtml, { folderName: FOLDER_NAME, readUpdateDialogPreference: getShowMultihogUpdateDialog });
        $('#multihog_campaign_cleanup').on('click', async () => {
            const { reviewWorldCleanup } = await import('./src/ui/campaign-cleanup.js');
            await reviewWorldCleanup();
        });
        const updateButton = document.getElementById('multihog_update_button');
        if (isAdmin()) {
            const updateDialog = document.getElementById('multihog_show_update_dialog');
            updateDialog?.addEventListener('change', () => setShowMultihogUpdateDialog(updateDialog.checked));
            updateButton?.addEventListener('click', async () => {
                updateButton.disabled = true;
                try {
                    await applyMultihogUpdate();
                } finally {
                    updateButton.disabled = false;
                }
            });
        } else {
            updateButton?.closest('.rt-so-update-card')?.remove();
        }
        installSillyTavernChangesNotice();
        installWhatsNew();
        bindNativeAgentConfiguration(document, { afterSaved: onNativeConfigurationSaved });
        bindCalendarConfiguration(document);
        bindNativePromptResets(document);
        document.getElementById('rpg_world_progression_drift_menu')?.insertAdjacentHTML('beforeend', renderExternalDriftMenu());
        document.getElementById('rpg_map_evolution_curveball_menu')?.insertAdjacentHTML('beforeend', renderEvolutionCurveballMenu());
        const scheduleControls = bindNativeScheduleControls(document, { afterSaved: () => {
            trackerPanel?.refreshSchedules();
            void refreshMapEvolutionSelectedList();
        } });

        organizeConnectionSettingsUI();
        bindConnectionControls(document);
        document.addEventListener('click', async event => {
            const button = event.target.closest?.('[data-rt-level-up-actor]');
            if (!button) return;
            event.preventDefault();
            const { chatId, state } = getChatIdentity();
            const signal = getChatViewSignal();
            if (state !== 'loaded' || getLevelUpWorkingState(chatId)) return;
            const trigger = readDeferredLevelUps(chatId).find(item => item.actorId === button.dataset.rtLevelUpActor);
            if (!trigger) return;
            button.disabled = true;
            try {
                await runLevelUpAgent({ chatId, trigger });
            } catch (error) {
                if (!signal.aborted) toastr.error(error.message, 'Level-Up Agent');
            } finally {
                button.disabled = false;
            }
        });
        bindLevelUpDocsControls(document, { onXpChange: async () => {
            refreshOrderList();
            refreshRenderedView();
            syncPendingLevelUpBanner(document);
            await refreshManagedMain();
        } });
        syncPendingLevelUpBanner(document);
        registerCombatRetryReloadHandler(async () => {
            setCyoaGenerating(false);
            await reloadCurrentChat();
            finalizeCyoaNarratorRender(true);
            storyMode?.render?.();
        });
        registerLongRestHandler((chatId, targetMessageId, mode, restRunId) => startPreparation({
            restRunId,
            resume: mode === 'manual' ? null : callerSignal => resumeAfterRest({ chatId, targetMessageId, instruction: restContinuation, callerSignal }),
            chatId, headers: getRequestHeaders(), refresh: refreshCommittedCampaign,
            recent: () => chat.filter(m => !m.is_system && !m.extra?.isHidden).slice(-10)
                .map(m => m.name + ': ' + m.mes).join('\n').slice(-10000),
            updated() {
                syncMemoView();
                refreshRenderedView();
            },
        }));
        registerLevelUpTriggerHandler(({ chatId, runId, trigger }) => {
            void offerCommittedLevelUps({ chatId, runId, variantId: trigger.variantId })
                .catch(error => toastr.error(error.message, 'Level-Up Agent'));
        });
        registerLevelUpChatBridge({
            getHeaders: getRequestHeaders,
            getPendingPrompt(targetLevel) {
                return findActiveLevelUpPrompt(chat, targetLevel);
            },
            onMessageCommitted(message) {
                const index = chat.findIndex(entry => entry?.message_id === message.message_id);
                if (index === -1) {
                    chat.push(message);
                    addOneMessage(message);
                } else {
                    chat[index] = message;
                    updateMessageBlock(index, message);
                }
            },
            onBannerStateChanged() {
                syncPendingLevelUpBanner(document);
                updateAgentStatusIndicator();
                // Render handlers run before insertion. Recheck the latest prompt once the reply is mounted.
                syncLevelUpChoicesRef?.();
            },
            onTrackerUpdated() {
                syncMemoView();
                refreshRenderedView();
                syncPendingLevelUpBanner(document);
                updateAgentStatusIndicator();
                syncLevelUpChoicesRef?.();
            },
        });

        const settingsDrawerToggleSelector = '#rt-settings-overlay .rpg-tracker-settings .inline-drawer-toggle';
        $(document).off('click.rpgTrackerSettingsDrawers');
        $(document).on('click.rpgTrackerSettingsDrawers', settingsDrawerToggleSelector, function (e) {
            // Never steal clicks from controls that live in a header row.
            if ($(e.target).closest('input, select, textarea, button, a, label.checkbox_label').length) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            const drawer = $(this).closest('.inline-drawer');
            if (!drawer.length) return;
            const content = drawer.find('> .inline-drawer-content');
            drawer.toggleClass('open');
            jqueryToggleSlide(content, drawer.hasClass('open'));
        });
        $(document).on('click.rpgTrackerSettingsDrawers', '#rt-settings-overlay .rt-connection-shortcut-button', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openConnectionsModelsSettings(String($(this).data('connectionTarget') || ''));
        });
        $(document).on('click.rpgTrackerSettingsDrawers', '#rpg_open_map_themes', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openMapThemesSettings();
        });
        $('#rpg_tracker_open_settings').off('click').on('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openSettingsOverlay();
        });

        bindMapThemeControls({ readFile: fileToDataUrl, scale: scalePanelBackgroundImage });
        bindAdventureCompanionSettingsDrawer();
        $('#multihog_generation_profiles').on('click', async () => {
            try { await showGenerationProfiles(); await refreshConnectionControls(document, { reloadCatalog: true }); }
            catch (error) { toastr.error(error.message, 'Generation profiles'); }
        });
        mountApiConnectionsGenerationProfiles({
            onChanged: () => refreshConnectionControls(document, { reloadCatalog: true }),
            onOpenConnections: openConnectionsModelsSettings,
        });
        bindEvolutionSiteControls();

        // --- Revisioned Prompt Defaults release review ---
        const promptRelease = installPromptReleaseUpdates(document, {
            saveCartridge: version => promptAndSaveCurrentAsCartridge({
                title: 'Save Current Config as Game Cartridge', okButton: 'Save & Update', initialName: 'Pre-update backup (v' + version + ')',
            }),
        });


        const imageSettingsShortcut = document.getElementById('multihog_open_image_generation');
        imageSettingsShortcut?.addEventListener('click', async () => {
            imageSettingsShortcut.disabled = true;
            try {
                await openImageGenerationSettings({ openDrawer: doNavbarIconClick, closeOverlay: closeSettingsOverlay });
            } catch (error) {
                toastr.error(error.message, 'Image Generation');
            } finally { imageSettingsShortcut.disabled = false; }
        });
        bindRuntimePower(document);
        bindSettingsHelpIcons();


        // Panel background images (State Tracker + detached Lorebook Agent)
        bindPanelBackgroundControls({
            idPrefix: 'rpg_tracker_panel_bg', keys: PANEL_BG_TRACKER_KEYS, readFile: fileToDataUrl,
            dayToast: 'State Tracker background set.', nightToast: 'State Tracker night background set.',
        });
        bindPanelBackgroundControls({
            idPrefix: 'rpg_agent_panel_bg', keys: PANEL_BG_AGENT_KEYS, readFile: fileToDataUrl,
            dayToast: 'Lorebook Agent background set.', nightToast: 'Lorebook Agent night background set.',
        });



        $('#toggle_rpg_tracker_panel').on('click', () => {
            toggleTrackerPanelVisibility();
        });
        $('#rpg_tracker_debug_button').on('click', () => {
            initializeDebugViewer();
            toggleDebugViewer();
            void refreshDebugViewer(chat);
        });

        $('#multihog_image_jobs').on('click', () => { void showImageJobs().catch(error => toastr.error(error.message, 'Image jobs')); });
        const syncManagedImageQuota = () => {
            const quotaEl = document.getElementById('rpg_managed_image_quota_mb');
            if (!quotaEl) return;
            const current = readStateComponent('global-config', { fields: ['managedImageQuotaMb'] }).value.managedImageQuotaMb;
            const resolved = current === 0 ? 0 : (Number.isSafeInteger(current) && current >= 128 ? current : 2048);
            quotaEl.value = String(resolved);
        };
        syncManagedImageQuota();
        const refreshCombatBanner = () => syncActiveCombatBanner(document, {
            getTrackerMemo: chatId => {
                try { return readStateComponent('tracker', { chatId, fields: ['currentMemo'] }).value.currentMemo; } catch { return ''; }
            },
            getCombatManual: chatId => {
                try { return readStateComponent('campaign-config', { chatId, fields: ['combatManual'] }).value.combatManual; } catch { return undefined; }
            },
        });
        onStateViewsChanged((changes) => {
            if (changes?.components?.includes?.('global-config')) syncManagedImageQuota();
            refreshCombatBanner();
        });
        refreshCombatBanner();
        $('#rpg_managed_image_quota_mb').on('change', async function () {
            const select = /** @type {HTMLSelectElement} */ (this);
            const nextValue = Number(select.value);
            if (!Number.isSafeInteger(nextValue)) return;
            const prevRevision = readStateComponent('global-config', { fields: ['managedImageQuotaMb'] }).revision;
            select.disabled = true;
            try {
                await commitGlobalValues({ managedImageQuotaMb: nextValue }, { expectedRevision: prevRevision });
                toastr.success(nextValue === 0 ? 'Image storage quota set to Unlimited.' : `Image storage quota set to ${nextValue >= 1024 ? `${nextValue / 1024} GB` : `${nextValue} MB`}.`, 'Image storage');
            } catch (error) {
                toastr.error(error.message || 'Could not update image storage quota.', 'Image storage');
                syncManagedImageQuota();
            } finally {
                select.disabled = false;
            }
        });

        $('#rpg_tracker_pollinations_key').val('').attr('placeholder', hasPollinationsKey() ? 'Stored securely' : 'sk_… or pk_…').on('change', async function () {
            const input = $(this);
            const saved = await savePollinationsKey(String(input.val() || ''));
            input.val('').attr('placeholder', saved ? 'Stored securely' : 'sk_… or pk_…');
            if (saved) toastr['success']('Pollinations key stored securely.', 'RPG Tracker');
            else toastr['error']('Could not store the Pollinations key.', 'RPG Tracker');
        });


        // RNG Help Popup Trigger (Settings)
        $('.rt-rng-help-icon').on('click', (e) => {
            e.stopPropagation();
            showRngExplanation();
        });
        $('.rt-narrative-pacing-help').on('click', (e) => {
            e.stopPropagation();
            showNarrativePacingExplanation();
        });

        $('#rpg_tracker_router_docs_btn').on('click', (e) => {
            e.stopPropagation();
            showLorebookAgentDocumentation();
        });


        $('#rpg_tracker_tutorial_help').on('click', function () {
            openAdventureCompanion();
        });


        $('#rpg_tracker_create_game_master_card').on('click', async function () {
            const btn = /** @type {HTMLButtonElement} */ (this);
            const name = resolveNarratorCardName($('#rpg_tracker_game_master_name').val());
            btn.disabled = true;
            try {
                await createOrSelectGameMasterCard({ name });
            } finally {
                btn.disabled = false;
            }
        });

        $('#rpg_tracker_purge_all_portraits').on('click', async function () {
            const s = readVisualState();
            const embedded = countEmbeddedPortraitDataUrls(s);
            const fileRefs = [...collectAllPortraitRefs(s)].filter(isManagedPortraitPath).length;
            const totalMaps = Object.keys(s.customPortraits || {}).length
                + Object.keys(s.customLocationImages || {}).length;
            if (totalMaps === 0 && embedded === 0 && fileRefs === 0) {
                return toastr['info']('No portraits to purge.', 'RPG Tracker');
            }
            const msg = [
                'Clear ALL campaign portrait and location image references?',
                '',
                `• ${totalMaps} portrait reference(s) in this campaign`,
                embedded > 0 ? `• ${embedded} still embedded in settings (will be removed)` : null,
                fileRefs > 0 ? `• ${fileRefs} legacy file reference(s)` : null,
                '',
                'Memos, lorebooks, and chat history are not affected.',
                'Image bytes are retained because other campaigns or library records may use them.',
                'This cannot be undone.',
            ].filter(Boolean).join('\n');
            if (!confirm(msg)) return;
            try {
                await purgeAllPortraitData();
                refreshRenderedView();
                toastr['success']('Campaign image references cleared. Shared image bytes are retained.', 'RPG Tracker');
            } catch (err) {
                console.error('[RPG Tracker] Portrait purge failed:', err);
                toastr['error']('Portrait purge failed — see console.', 'RPG Tracker');
            }
        });

        // Core navigation and committed SQLite events are the first-party lifecycle.
        const bootChatId = getActiveDatabaseCampaignId();
        displayedChatId = bootChatId;
        if (bootChatId && readStateComponent('global-config', { fields: ['chatLinkEnabled'] }).value.chatLinkEnabled) {
            loadChatState(bootChatId);
            refreshSettingsView();
            syncAllNarratorTogglesForUnlockState();
        }

        // ─── Dice System ───
        syncLocationMappingRuntime();
        registerDiceSlashCommand();
        registerLayoutResetCommand(resetTrackerUi);

        initializeDebugViewer();

        bindPortraitPromptLibrary(document);


        // Theme Select + Wizard
        const themeSettings = readThemeSettings().value;
        const themeSelect = /** @type {HTMLSelectElement|null} */ (document.getElementById('rpg_tracker_theme_select'));
        if (themeSelect) themeSelect.value = themeSettings.trackerTheme || 'rt-theme-native';

        const wizardBlock = document.getElementById('rpg_tracker_theme_wizard_block');
        const showHideWizard = (theme) => {
            if (wizardBlock) wizardBlock.style.display = theme === 'rt-theme-custom' ? 'block' : 'none';
        };
        showHideWizard(themeSettings.trackerTheme || 'rt-theme-native');

        // Theme Wizard buttons
        document.getElementById('rpg_tracker_theme_generate')?.addEventListener('click', () => {
            void openThemeWizard(false, { headers: getRequestHeaders() });
        });
        document.getElementById('rpg_tracker_theme_iterate')?.addEventListener('click', () => {
            if (!readThemeSettings().value.customTheme) {
                toastr['info']('No custom theme to iterate on. Generating a new one instead.', 'Theme Wizard');
                void openThemeWizard(false, { headers: getRequestHeaders() });
            } else {
                void openThemeWizard(true, { headers: getRequestHeaders() });
            }
        });

        // Restore appearance immediately, and enable its writers after both settings documents load.
        if (themeSettings.customTheme) applyCustomTheme(themeSettings.customTheme);
        if (themeSelect) themeSelect.disabled = true;
        void promptRelease.startup.then(() => {
            if (themeSelect) themeSelect.disabled = false;
            bindLightThemeBrightness();
            bindStatusFooterBackground();
        });

        themeSelect?.addEventListener('change', async () => {
            if (themeSelect.disabled) return;
            themeSelect.disabled = true;
            try {
                const result = await selectTrackerTheme(themeSelect.value);
                showHideWizard(result.value.trackerTheme);
            } catch (error) {
                themeSelect.value = readThemeSettings().value.trackerTheme || 'rt-theme-native';
                toastr.error(error.message, 'Theme save failed');
            } finally {
                themeSelect.disabled = false;
            }
        });

        document.getElementById('rpg_tracker_theme_save')?.addEventListener('click', async () => {
            const view = readThemeSettings();
            if (!view.value.customTheme) {
                toastr['warning']('No custom theme to save. Generate one first!', 'Theme Wizard');
                return;
            }
            const name = prompt('Enter a name for this theme:', 'My Custom Theme');
            if (name && name.trim()) {
                const trimmedName = name.trim();
                let overwrite = false;
                if (Object.hasOwn(view.value.savedThemes || {}, trimmedName)) {
                    if (!confirm(`A theme named "${trimmedName}" already exists. Overwrite?`)) return;
                    overwrite = true;
                }
                try { await saveThemeToLibrary(trimmedName, view, overwrite); }
                catch (error) { toastr.error(error.message, 'Theme library save failed'); return; }
                refreshSavedThemesList();
                toastr['success'](`Saved "${name}" to library.`, 'Theme Library');
            }
        });
        document.getElementById('rpg_tracker_theme_wizard_undo')?.addEventListener('click', () => {
            void undoThemeChange().catch(error => toastr.error(error.message, 'Theme Undo failed'));
        });

        refreshSavedThemesList();


        // Initial order list refresh
        refreshOrderList();

        $('#rpg_tracker_manage_display_groups').on('click', () => {
            void openDisplayGroupsManager({ onCommitted: refreshRenderedView })
                .catch(error => toastr.error(error.message, 'Display Groups'));
        });

        $('#rpg_tracker_add_custom_field').on('click', async function () {
            let newTag = 'NEW_FIELD';
            let counter = 1;
            const catalog = readStateComponent('global-config', { fields: ['trackerModuleDatabase'] }).value.trackerModuleDatabase;
            const isTagTaken = (tag) => RESERVED_TRACKER_TAGS.includes(tag) || catalog.some(f => f.tag.toUpperCase() === tag);

            while (isTagTaken(counter === 1 ? newTag : `${newTag}_${counter}`)) {
                counter++;
            }
            if (counter > 1) newTag = `${newTag}_${counter}`;

            $(this).prop('disabled', true);
            try {
                const editor = createCustomModuleEditor();
                const result = await editor.submit({ type: 'create', field: {
                    tag: newTag, label: 'New Field', icon: '📝', prompt: '',
                    template: EXAMPLES + '\n\n' + COLOR_EXAMPLES,
                }, enabled: true, scope: getActiveDatabaseCampaignId() ? 'chat' : 'global' });
                if (!result.detached) refreshOrderList();
            } catch (error) { toastr.error('Module was not saved: ' + error.message, 'Multihog'); }
            finally { $(this).prop('disabled', false); }
        });

        // ── AI Custom Field Creator ──
        $('#rpg_tracker_add_custom_field_ai').on('click', async function () {
            const editorContext = captureUtilityEditorContext();
            editorContext.viewSignal = getChatViewSignal();
            const view = editorContext.globalView;

            const inputContent = `
                    <div style="display:flex; flex-direction:column; gap:10px; width:100%; box-sizing:border-box;">
                        <div style="font-size:13px; opacity:0.9; font-weight:bold;">🪄 AI Custom Field Creator</div>
                        <div style="font-size:11px; opacity:0.7; line-height:1.4;">
                            Describe what you want to track in plain language. The AI will generate a field name, icon, prompt instruction, and rendering template.
                        </div>
                        <textarea id="rt_ai_field_desc" rows="4" class="text_pole"
                            style="font-size:12px; resize:vertical; width:100%;"
                            placeholder="Example: A corruption tracker that goes up when the player does evil acts. Show it as a bar out of 100 and list corruption effects as pills."></textarea>
                    </div>
                `;

            let description = '';
            const inputResult = await showSettingsConfirmPopup('Describe Your Custom Field', inputContent, {
                okButton: 'Generate', cancelButton: 'Cancel',
                onClosing: popup => {
                    description = popup.content.querySelector('#rt_ai_field_desc')?.value?.trim() || '';
                    return true;
                },
            });
            if (!inputResult) return;

            if (!description) {
                toastr['warning']('Please describe what you want to track.', 'AI Field Creator');
                return;
            }

            toastr['info']('Generating custom field with AI...', 'AI Field Creator', { timeOut: 3000 });
            try {
                assertUtilityEditorContext(editorContext);
                const parsed = await generateCustomField({ description, view, context: editorContext });
                assertUtilityEditorContext(editorContext);

                // Show preview for approval
                const previewContent = `
                        <div style="display:flex; flex-direction:column; gap:10px; width:100%; box-sizing:border-box; max-height:80vh;">
                            <div style="font-size:13px; font-weight:bold;">🪄 AI Generated Custom Field</div>
                            <div style="border: 1px solid rgba(255,255,255,0.15); border-radius:8px; padding:12px; background:rgba(255,255,255,0.03); overflow-y:auto;">
                                <div><b>Tag:</b> [${escapeHtml(parsed.tag)}]</div>
                                <div><b>Label:</b> ${escapeHtml(parsed.icon)} ${escapeHtml(parsed.label)}</div>
                                <div style="margin-top:6px;"><b>AI Prompt:</b></div>
                                <div style="font-size:11px; opacity:0.8; white-space:pre-wrap; padding:6px 8px; background:rgba(0,0,0,0.2); border-radius:4px; margin-top:2px;">${escapeHtml(parsed.prompt)}</div>
                                <div style="margin-top:6px;"><b>Example Template:</b></div>
                                <div style="font-size:11px; opacity:0.8; white-space:pre-wrap; padding:6px 8px; background:rgba(0,0,0,0.2); border-radius:4px; margin-top:2px; font-family:monospace;">${escapeHtml(parsed.template)}</div>
                                <div style="margin-top:12px; font-weight:bold; font-size:12px;">Live Preview:</div>
                                <div id="rt_ai_cfe_preview_view" class="rpg-tracker-render-view" style="margin-top:4px; border:1px solid rgba(255,255,255,0.1); border-radius:6px; background:rgba(0,0,0,0.2); padding:4px;"></div>
                            </div>
                        </div>
                    `;

                const approved = await showSettingsConfirmPopup('Accept Custom Field?', previewContent, {
                    onOpen: popup => {
                        const renderView = popup.content.querySelector('#rt_ai_cfe_preview_view');
                        if (renderView) renderView.innerHTML = renderCustomFieldPreview(parsed);
                    },
                });
                if (!approved) {
                    toastr['info']('Custom field creation cancelled.', 'AI Field Creator');
                    return;
                }

                assertUtilityEditorContext(editorContext);
                const approval = await approveCustomFieldValue(parsed, { context: editorContext });
                if (approval.detached) return;
                refreshOrderList();
                toastr['success'](`Custom field "${parsed.label}" created!`, 'AI Field Creator');
            } catch (err) {
                console.error('[RPG Tracker] AI Field Creator error:', err);
                toastr['error'](`Failed to create field: ${err.message}`, 'AI Field Creator');
            }
        });

        $('#rpg_tracker_export_all_modules').on('click', () => {
            const fields = readStateComponent('global-config', { fields: ['trackerModuleDatabase'] }).value.trackerModuleDatabase || [];
            if (fields.length === 0) {
                toastr['info']('No custom modules to export.', 'Multihog Framework');
                return;
            }
            exportModules(fields);
        });

        $('#rpg_tracker_import_modules').on('click', async () => {
            let pastedValue = '';

            // Attach the file input directly to body so the OS file picker
            // doesn't steal focus away from the popup and trigger its "outside click" dismiss.
            const fileInput = /** @type {HTMLInputElement} */ (document.createElement('input'));
            fileInput.type = 'file';
            fileInput.accept = '.json';
            fileInput.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
            document.body.appendChild(fileInput);

            const content = `
                    <div style="display:flex; flex-direction:column; gap:8px; width:100%; box-sizing:border-box;">
                        <p style="margin:0; font-size:12px; opacity:0.7;">
                            Paste the module export code (JSON) below or load it from a file.
                        </p>
                        <textarea id="rt_import_blob" rows="12" class="text_pole"
                            style="font-family:monospace; font-size:11px; resize:vertical; width:100%;"
                            placeholder='{"format": "multihog-custom-module", ...}'
                        ></textarea>
                        <button id="rt_import_file_btn" class="menu_button interactable" style="width:100%;">
                            <i class="fa-solid fa-file-upload"></i> Load from File
                        </button>
                    </div>
                `;

            setTimeout(() => {
                const fileBtn = document.getElementById('rt_import_file_btn');
                const textarea = /** @type {HTMLTextAreaElement} */ (document.getElementById('rt_import_blob'));

                if (textarea) {
                    textarea.addEventListener('input', () => {
                        pastedValue = textarea.value;
                    });
                }

                if (fileBtn) {
                    fileBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        fileInput.click();
                    });
                }

                fileInput.addEventListener('change', () => {
                    const file = fileInput.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = (ev) => {
                        const text = String(ev.target?.result || '');
                        pastedValue = text;
                        if (textarea) textarea.value = text;
                    };
                    reader.readAsText(file);
                    fileInput.value = ''; // allow re-selecting same file
                });
            }, 100);

            const result = await showSettingsConfirmPopup('📥 Import Custom Module(s)', content, { okButton: 'Import', cancelButton: 'Cancel' });
            document.body.removeChild(fileInput);

            if (result && pastedValue.trim()) {
                await importModulesFromJson(pastedValue);
            }
        });

        $('#rpg_tracker_delete_all_custom_modules').on('click', async function () {
            $(this).prop('disabled', true);
            try {
                const review = inspectCustomModuleClear();
                if (!review.count) { toastr.info('No custom modules to delete.', 'Multihog'); return; }
                if (!confirm(`Delete ALL (${review.count}) custom modules?\n\nThis also removes their data from the current campaign's tracker, not other campaigns' memo text. Stock modules and unrelated memo text remain unchanged.\n\nProceed?`)) return;
                const result = await review.submit();
                if (result.detached) return;
                refreshOrderList(); syncMemoView();
                toastr.success('Custom modules and selected tracker data deleted.', 'Multihog');
            } catch (error) { toastr.error('Modules were not deleted: ' + error.message, 'Multihog'); }
            finally { $(this).prop('disabled', false); }
        });

        $('#rt_btn_tag_library').on('click', async function () {
            const { tryRenderMarker } = await import('./renderer.js');

            const escapeHtml = (unsafe) => (unsafe || '').replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");

            let html = `<div class="rpg-tracker-panel rt-tag-library-modal" style="display:flex; flex-direction:column; gap:8px; max-height:60vh; overflow-y:auto; padding-right:10px; position:relative; top:auto; right:auto; width:100%; height:auto; background:transparent; border:none; box-shadow:none; resize:none;">`;
            html += `<div class="rt-tag-library-tip">
                💡 Color any tag with a named-color suffix, e.g. <code>((PILLPINK))</code>, <code>((BARRED))</code>, or <code>((PROGRESSGOLDENROD))</code>. For an exact named or hex color, use <code>((TAG - COLOR))</code> (e.g. <code>((PILLS - rebeccapurple))</code> or <code>((PLS - #E5FFCC))</code>). Bar-type tags (<code>((BAR))</code>, <code>((XPBAR))</code>, <code>((PROGRESS))</code>) additionally support a two-color gradient: <code>((BAR - #E5FFCC #003300))</code>.
            </div>`;
            for (let i = 0; i < RENDERING_TAGS_LIBRARY.length; i++) {
                const item = RENDERING_TAGS_LIBRARY[i];
                // Pass a unique per-item line index so preview entries that share
                // a default label (e.g. no colon in the example text) don't all
                // resolve to the same barId and recolor together.
                const rendered = tryRenderMarker(item, 'TAGLIB', '', i) || `<i>(Failed to render)</i>`;
                html += `<div class="rt-tag-library-preview">
                    <code class="rt-tag-library-preview-code">${escapeHtml(item)}</code>
                    <div class="rt-tag-library-rendered-tray">${rendered}</div>
                </div>`;
            }
            html += '</div>';

            await showSettingsConfirmPopup('🎨 Rendering Tags Library', html, { okButton: 'Close', cancelButton: false });
        });


        $('#rpg_tracker_btn_update_sysprompt_general').on('click', async function () {
            try {
                await flushStateSaves();
                await refreshManagedMain();
                toastr['success']('Main preview refreshed from committed configuration.', 'Multihog');
            } catch (error) {
                console.error('[Multihog] Main preview refresh failed:', error);
                toastr['error']('Main preview could not be refreshed.', 'Multihog');
            }
        });


        $('#rpg_tracker_btn_edit_npc_sections').on('click', function () {
            openNpcSectionEditor();
        });

        $('#rpg_tracker_btn_edit_pc_sections, #rpg_tracker_btn_edit_pc_sections_agent').on('click', function () {
            openPcSectionEditor();
        });

        // ── Centralized Prompt Library (Customization) ──
        $('#rpg_tracker_btn_prompt_library').on('click', () => openPromptLibrary({
            openControlRoom: () => openSystemPromptControlRoom(),
            openGameSystemWizard: () => openGameSystemWizard(),
            openCyoa: () => showCyoaSettingsPopup(),
            openEconomyAnchor: () => document.getElementById('rpg_economy_anchor_edit_btn')?.click(),
        }));
        registerPromptConfigurationView(document, 'prompt-library-badge', () => renderPromptLibraryBadge(document));
        onStateViewsChanged(() => renderPromptLibraryBadge(document));
        renderPromptLibraryBadge(document);

        // ── Game Systems (Wizard / Manage / System Prompt Control Room) ──
        // Heavy logic lives in game-systems.js; these are thin bindings only.
        $('#rpg_tracker_btn_game_system_wizard').on('click', () => openGameSystemWizard());
        $('#rpg_tracker_btn_manage_game_systems').on('click', () => openManageGameSystems());
        $('#rpg_tracker_btn_control_room').on('click', () => openSystemPromptControlRoom());
        $('#multihog_open_control_room_from_prompt_viewer').on('click', function (event) {
            event.preventDefault();
            openSystemPromptControlRoom();
        });

        // ── Game Cartridges (save/load/export/import full configuration) ──
        // Heavy logic lives in game-cartridges.js; this is a thin binding only.
        $('#rt_build_rng').on('click', () => openDiceBuilder().catch(error => toastr.error(error.message, 'Custom RNG Builder')));
        $('#rpg_tracker_btn_manage_cartridges').on('click', () => openManageGameCartridges());


        // ── CYOA Clickable Choice Engine ──────────────────────────────────────────
        // Scans .mes_text blocks for <button> elements inside <choices> and makes
        // them send their text content as a user message when clicked.
        // Replicated from st-clickable-inputs approach — no external extension needed.

        /**
         * ST welcome screen (no active chat). Hosts welcomePanel + welcome_prompt
         * system messages with drawer-opener chrome buttons — never CYOA.
         * @see public/scripts/welcome-screen.js openWelcomeScreen
         */
        function isSillyTavernWelcomeScreen() {
            return !getCurrentChatId();
        }

        /**
         * Message DOM from ST welcome / system-UI templates (type attr from mes.extra.type).
         * @param {Element|null} el
         */
        function isSillyTavernWelcomeMesBlock(el) {
            const mes = el?.closest?.('.mes');
            if (!(mes instanceof HTMLElement)) return false;
            const type = mes.getAttribute('type') || '';
            return type === 'welcome_prompt' || type === 'welcome' || !!mes.querySelector('.welcomePanel');
        }

        /**
         * ST chrome buttons (API Connections / Character Management / Extensions, etc.).
         * Never treat as CYOA choices — they open drawers via data-target.
         * @param {Element|null} btn
         */
        function isSillyTavernChromeButton(btn) {
            if (!(btn instanceof HTMLElement) || btn.tagName !== 'BUTTON') return false;
            return btn.classList.contains('drawer-opener')
                || btn.classList.contains('menu_button')
                || btn.hasAttribute('data-target')
                || !!btn.closest('.welcomePanel, .welcomeShortcuts');
        }

        /** @param {HTMLButtonElement[]} buttons */
        function areAllSillyTavernChromeButtons(buttons) {
            return buttons.length > 0 && buttons.every(isSillyTavernChromeButton);
        }

        /**
         * Undo a mistaken CYOA wrap of ST welcome chrome (clone strips our click handlers).
         * @param {ParentNode} root
         */
        function repairHijackedSillyTavernChromeButtons(root) {
            root.querySelectorAll('div.rt-cyoa-choices').forEach((wrap) => {
                const buttons = Array.from(wrap.querySelectorAll(':scope > button'));
                if (!areAllSillyTavernChromeButtons(buttons)) return;
                const restore = document.createElement('div');
                restore.className = 'flex-container';
                buttons.forEach((btn) => {
                    const clean = /** @type {HTMLButtonElement} */ (btn.cloneNode(true));
                    clean.removeAttribute('data-cyoa-bound');
                    delete clean.dataset.cyoaRaw;
                    delete clean.dataset.cyoaDecorated;
                    clean.classList.remove('rt-cyoa-incomplete');
                    restore.appendChild(clean);
                });
                wrap.replaceWith(restore);
            });
            root.querySelectorAll('button[data-cyoa-bound="true"]').forEach((btn) => {
                if (!isSillyTavernChromeButton(btn)) return;
                const clean = /** @type {HTMLButtonElement} */ (btn.cloneNode(true));
                clean.removeAttribute('data-cyoa-bound');
                delete clean.dataset.cyoaRaw;
                delete clean.dataset.cyoaDecorated;
                clean.classList.remove('rt-cyoa-incomplete');
                btn.replaceWith(clean);
            });
        }

        /** @param {Element|null} el */
        function isCyoaChoicesWrap(el) {
            return !!(el && (
                el.tagName === 'CHOICES'
                || (el.tagName === 'DIV' && el.classList.contains('rt-cyoa-choices'))
            ));
        }

        /**
         * @param {ParentNode} root
         */
        function flattenCyoaChoiceBlocks(root) {
            // Some ST renderers/sanitizers show custom XML-like tags as literal
            // `&lt;choices&gt;` / `&lt;button&gt;` text. Restore only complete multi-choice
            // blocks, then continue through the normal DOM-button path below.
            if (root instanceof HTMLElement) {
                const restoredHtml = restoreEscapedCyoaChoiceMarkup(root.innerHTML);
                if (restoredHtml !== root.innerHTML) root.innerHTML = restoredHtml;
            }

            // 1) Convert any <choices>…</choices> into <div class="rt-cyoa-choices">.
            root.querySelectorAll('choices').forEach((choicesEl) => {
                const buttons = Array.from(choicesEl.querySelectorAll('button')).filter((b) => !isSillyTavernChromeButton(b));
                if (!buttons.length) {
                    choicesEl.remove();
                    return;
                }
                replaceCyoaChoiceHosts([choicesEl], buttons);
            });

            // 1b) ST often renders all choices in one <p> with <br> between buttons.
            root.querySelectorAll('p, div').forEach((host) => {
                if (host.closest('.rt-cyoa-choices, choices')) return;
                if (host.classList?.contains('rt-cyoa-choices')) return;
                if (host.classList?.contains('flex-container') && host.querySelector(':scope > button.drawer-opener, :scope > button.menu_button')) return;
                const buttons = Array.from(host.querySelectorAll(':scope > button'));
                if (buttons.length < 2) return;
                if (areAllSillyTavernChromeButtons(buttons)) return;
                const isChoiceBlock = Array.from(host.childNodes).every((n) => {
                    if (n.nodeType === Node.TEXT_NODE) return !String(n.textContent || '').trim();
                    if (n.nodeType !== Node.ELEMENT_NODE) return false;
                    const tag = /** @type {Element} */ (n).tagName;
                    return tag === 'BUTTON' || tag === 'BR';
                });
                if (!isChoiceBlock) {
                    splitMixedCyoaChoiceHost(host, isSillyTavernChromeButton);
                    return;
                }
                replaceCyoaChoiceHosts([host], buttons);
            });

            // 1c) Re-flatten already-normalized wraps that got re-wrapped by ST re-render.
            root.querySelectorAll('div.rt-cyoa-choices').forEach((choicesEl) => {
                const buttons = Array.from(choicesEl.querySelectorAll('button'));
                if (!buttons.length) return;
                if (areAllSillyTavernChromeButtons(buttons)) return;
                const alreadyFlat = buttons.every((btn) => btn.parentElement === choicesEl)
                    && Array.from(choicesEl.childNodes).every((n) =>
                        n.nodeType === Node.ELEMENT_NODE && /** @type {Element} */ (n).tagName === 'BUTTON');
                if (alreadyFlat) return;
                while (choicesEl.firstChild) choicesEl.removeChild(choicesEl.firstChild);
                buttons.forEach((btn) => choicesEl.appendChild(btn));
            });

            // 2) If ST stripped <choices>, gather consecutive <p><button> hosts into one wrap.
            const kids = Array.from(root.childNodes);
            /** @type {HTMLElement[]} */
            let run = [];
            const flush = () => {
                if (run.length < 2) { run = []; return; }
                /** @type {HTMLButtonElement[]} */
                const buttons = [];
                for (const el of run) {
                    if (el.tagName === 'BUTTON') buttons.push(/** @type {HTMLButtonElement} */ (el));
                    else buttons.push(.../** @type {NodeListOf<HTMLButtonElement>} */ (el.querySelectorAll('button')));
                }
                if (buttons.length < 2) { run = []; return; }
                if (areAllSillyTavernChromeButtons(buttons)) { run = []; return; }
                if (buttons.every((b) => b.closest('.rt-cyoa-choices, choices'))) { run = []; return; }
                replaceCyoaChoiceHosts(run, buttons);
                run = [];
            };

            const isCyoaButtonHost = (/** @type {ChildNode} */ node) => {
                if (node.nodeType !== Node.ELEMENT_NODE) return false;
                const el = /** @type {HTMLElement} */ (node);
                if (isCyoaChoicesWrap(el)) return false;
                if (el.tagName === 'BUTTON') return !isSillyTavernChromeButton(el);
                if (el.tagName === 'P' || el.tagName === 'DIV') {
                    const buttons = el.querySelectorAll(':scope > button');
                    if (buttons.length !== 1 || el.childElementCount !== 1) return false;
                    return !isSillyTavernChromeButton(buttons[0]);
                }
                return false;
            };
            const isGapJunk = (/** @type {ChildNode} */ node) => {
                if (node.nodeType === Node.TEXT_NODE) return !String(node.textContent || '').trim();
                if (node.nodeType !== Node.ELEMENT_NODE) return false;
                const el = /** @type {HTMLElement} */ (node);
                if (el.tagName === 'BR') return true;
                if ((el.tagName === 'P' || el.tagName === 'DIV') && !el.textContent?.trim() && !el.querySelector('button')) return true;
                return false;
            };

            for (const node of kids) {
                if (isCyoaButtonHost(node)) {
                    run.push(/** @type {HTMLElement} */ (node));
                    continue;
                }
                if (run.length && isGapJunk(node)) {
                    node.parentNode?.removeChild(node);
                    continue;
                }
                flush();
            }
            flush();
        }

        let _cyoaGenerating = false;

        /** Mark empty / still-streaming choice buttons so CSS can hide them. */
        function syncCyoaStreamingPlaceholders(root = document) {
            const scope = root === document || root === document.documentElement
                ? document.querySelectorAll('#chat .mes_text button')
                : root.querySelectorAll('button');
            scope.forEach((btn) => {
                if (!(btn instanceof HTMLButtonElement)) return;
                // Ignore unrelated buttons inside message chrome if any leak through
                if (btn.closest('.mes_block') && !btn.closest('.mes_text')) return;
                const text = (btn.textContent || '').trim();
                if (!text) btn.classList.add('rt-cyoa-incomplete');
                else btn.classList.remove('rt-cyoa-incomplete');
            });
        }

        function setCyoaGenerating(active) {
            _cyoaGenerating = !!active;
            document.documentElement.classList.toggle('rt-cyoa-streaming', _cyoaGenerating);
            if (_cyoaGenerating) syncCyoaStreamingPlaceholders();
        }

        function cyoaBindChoiceButtons({ allowFlatten = true, root = document } = {}) {
            const narrator = readNarratorOptions();
            if (!narrator.available || !narrator.values.CYOA_mode || readStateComponent('global-config', { fields: ['enabled'] }).value.enabled === false) return;
            if (!readCyoaConfiguration().useButtonTags) return;
            const blocks = root instanceof Element && root.matches('.mes_text')
                ? [root]
                : root.querySelectorAll(root === document ? '#chat .mes_text' : '.mes_text');
            // Welcome screen (no chat) + welcome_prompt/welcome system messages host ST
            // drawer chrome — never flatten/bind those as CYOA choices.
            if (isSillyTavernWelcomeScreen()) {
                blocks.forEach(repairHijackedSillyTavernChromeButtons);
                return;
            }
            blocks.forEach(block => {
                if (isSillyTavernWelcomeMesBlock(block)) {
                    repairHijackedSillyTavernChromeButtons(block);
                    return;
                }
                repairHijackedSillyTavernChromeButtons(block);
                // Flattening mid-stream fights ST's live HTML updates and leaves empty shells.
                if (allowFlatten && !_cyoaGenerating) flattenCyoaChoiceBlocks(block);
                syncCyoaStreamingPlaceholders(block);
                block.querySelectorAll('button').forEach(btn => {
                    if (isSillyTavernChromeButton(btn)) return;
                    if (btn.getAttribute('data-levelup-choice') === 'true' || btn.closest('.rt-levelup-choices')) return;
                    const text = (btn.textContent || '').trim();
                    if (!text) return; // still streaming / empty shell
                    // Don't rewrite button HTML or bind clicks until the stream finishes —
                    // decorate() uses innerHTML and fights live streaming updates.
                    if (_cyoaGenerating) return;
                    decorateCyoaMechanicsInButton(btn);
                    if (btn.getAttribute('data-cyoa-bound') === 'true') return;

                    btn.setAttribute('data-cyoa-bound', 'true');

                    btn.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (btn.closest('.rt-spectator-locked')) return;
                        const clickText = (btn.dataset.cyoaRaw || btn.textContent || '').trim();
                        if (!clickText) return;
                        void submitUserMessage(clickText, { source: 'multihog:cyoa' }).catch((error) => {
                            console.error('[Multihog] CYOA submission failed:', error);
                            if (!isServerGenerationFailureHandled(error)) {
                                toastr.error(error?.message || 'Could not submit the selected action.', 'CYOA');
                            }
                        });
                    });
                });
            });
        }

        function finalizeCyoaNarratorRender(force = false) {
            // Do not tear down streaming state or flatten draft choices before commitFinalRender finishes.
            if (!force && (document.documentElement.classList.contains('rt-smooth-streaming')
                || document.documentElement.classList.contains('rt-combat-waiting'))) return;
            const latest = document.querySelector('#chat .mes:last-child');
            if (!force && isGenerating() && latest?.matches('[is_user="false"]:not([is_system="true"])') && !latest.querySelector('.rt-status-strip')) return;
            setCyoaGenerating(false);
            updateCyoaStyle();

            if (latest) cyoaBindChoiceButtons({ root: latest, allowFlatten: true });
        }

        function isActiveChatPendingLevelUp() {
            const current = getChatIdentity();
            if (current.state !== 'loaded' || !current.chatId || getLevelUpWorkingState(current.chatId)) return false;
            const pending = readStateComponent('tracker', {
                chatId: current.chatId,
                fields: ['pendingLevelUp'],
            })?.value?.pendingLevelUp;
            return Boolean(pending && Number.isInteger(pending.targetLevel));
        }

        function isLevelUpMesElement(mesEl) {
            if (!(mesEl instanceof Element)) return false;
            const mesId = Number(mesEl.getAttribute('mesid'));
            if (Number.isInteger(mesId) && chat[mesId]?.extra?.multihogLevelUp === true) return true;
            return mesEl.getAttribute('type') === 'level_up';
        }

        function isLatestLevelUpMesElement(mesEl) {
            const all = Array.from(document.querySelectorAll('#chat .mes')).filter(isLevelUpMesElement);
            return Boolean(mesEl && all.length && all[all.length - 1] === mesEl);
        }

        function bindLevelUpChoicesIn(root = document, message = null) {
            updateCyoaStyle();
            bindLevelUpChoiceButtons({
                root,
                message,
                isLevelUpMessage: isLevelUpMesElement,
                isPending: (mesEl) => isActiveChatPendingLevelUp() && (!mesEl || isLatestLevelUpMesElement(mesEl)),
                decorate: decorateCyoaMechanicsInButton,
                isChromeButton: isSillyTavernChromeButton,
                onInactive: () => toastr.info('This level-up choice has already been resolved.', 'Level-Up Agent'),
                onError: (error) => {
                    console.error('[Multihog] Level-Up choice submission failed:', error);
                    if (!isServerGenerationFailureHandled(error)) {
                        toastr.error(error?.message || 'Could not submit the selected level-up choice.', 'Level-Up Agent');
                    }
                },
                submit: (clickText) => submitUserMessage(clickText, { source: 'multihog:level-up-choice' }),
            });
        }

        bindLevelUpChoicesRef = () => bindLevelUpChoicesIn(document);
        syncLevelUpChoicesRef = () => syncLevelUpChoiceButtonStates(
            document,
            isActiveChatPendingLevelUp(),
            isLatestLevelUpMesElement,
        );

        let footerCache;
        function currentFooterOptions() {
            const chatId = getActiveDatabaseCampaignId();
            if (!chatId) return { layout: null, stockProgression: true };
            const globalRevision = readStateComponent('global-config', { fields: [] }).revision;
            const campaignRevision = readStateComponent('campaign-config', { fields: [] }).revision;
            if (footerCache?.chatId === chatId && footerCache.globalRevision === globalRevision
                && footerCache.campaignRevision === campaignRevision) return footerCache.options;
            const config = { ...readStateComponent('global-config', { fields: ['syspromptSnippetDatabase', 'customSysprompt'] }).value };
            const campaignConfig = readStateComponent('campaign-config', { fields: ['setup', 'progressionSettings'] }).value;
            applyChatSetup(config, campaignConfig.setup);
            const item = findActiveUnlockedBaseOverride(config.customSyspromptLibrary, 'end_of_output_footer');
            const layout = !config.customSysprompt && item?.enabled ? item.footerLayout : null;
            const stockProgression = campaignConfig.progressionSettings?.stockProgression !== false;
            const options = { layout, stockProgression };
            footerCache = { chatId, globalRevision, campaignRevision, options };
            return options;
        }

        registerMessageRenderHandler(({ messageElement, message, streaming, generationUpdate }) => {
            const holdDraftChoices = Boolean(generationUpdate && streaming && power_user.smooth_streaming);
            messageElement?.classList?.toggle('mh-hold-draft-choices', holdDraftChoices);
            if (generationUpdate) setCyoaGenerating(Boolean(streaming));
            updateCyoaStyle();
            if (!streaming) bindLevelUpChoicesIn(messageElement, message);
            if (!streaming && message?.message_id) spectatorUi?.notifyMessageAdded(message.message_id);
            cyoaBindChoiceButtons({ root: messageElement, allowFlatten: !streaming });
            decorateChatXpAwards(messageElement?.querySelector?.('.mes_text'), message);
            if (!streaming && !message?.is_user && !message?.is_system && readStateComponent('global-config', { fields: ['enabled'] }).value.enabled !== false) {
                const { layout, stockProgression } = currentFooterOptions();
                decorateStatusFooter(messageElement, generationUpdate, layout, { stockProgression });
            }
            const journey = renderJourney(messageElement, message, generationUpdate, streaming);
            const resumeJourney = journey && messageElement.dataset.journeyPresentation === journey.dataset.runId;
            if ((generationUpdate || resumeJourney) && messageElement?.querySelectorAll) {
                // Drafts can reach the choice tags before the committed journey metadata arrives.
                if (holdDraftChoices) {
                    delete messageElement.dataset.rtRevealchoices;
                } else if (power_user.smooth_streaming && !document.documentElement.classList.contains('rt-smooth-streaming-skipped')) {
                    const choices = Array.from(messageElement.querySelectorAll('.mes_text .rt-cyoa-choices, .mes_text choices, .mes_text button[data-cyoa-bound]:not(.rt-cyoa-choices *, choices *)'));
                    presentJourney(journey, choices, () => applyRevealIn(messageElement, 'choices', choices,
                        { staggerSelector: 'button', staggerMs: 140 }));
                } else {
                    if (messageElement.dataset) delete messageElement.dataset.rtRevealchoices;
                    messageElement.querySelectorAll('.mes_text .rt-cyoa-choices.rt-reveal-in, .mes_text choices.rt-reveal-in')
                        .forEach(el => el.classList.remove('rt-reveal-in'));
                }
            }
            if (generationUpdate && messageElement?.querySelectorAll) {
                messageElement.querySelectorAll('.mes_text .mh-skill-roll').forEach((roll, idx) => {
                    applyRevealIn(messageElement, 'roll' + idx, [roll]);
                });
                messageElement.querySelectorAll('.mes_text .mh-xp-award').forEach((award, idx) => {
                    applyRevealIn(messageElement, 'xp' + idx, [award]);
                });
                messageElement.querySelectorAll('.mes_text .mh-combat-turn').forEach((turn, idx) => {
                    applyRevealIn(messageElement, 'turn' + idx, [turn]);
                });
            }
            if (generationUpdate && !streaming) void refreshDebugViewer([message]);
        });

        handleCommittedGenerationEvents = events => {
            const terminal = events.some(event => event.type === 'generation:finalized' || event.type === 'generation:failed');
            for (const event of events) {
                if (!terminal && (event.type === 'generation:queued' || event.type === 'generation:streaming')) setCyoaGenerating(true);
                if (event.type === 'generation:finalized' || event.type === 'generation:failed') finalizeCyoaNarratorRender(event.type === 'generation:failed');
            }
        };
        eventSource.on(event_types.MESSAGE_DELETED, () => {
            if (!isGenerating()) finalizeCyoaNarratorRender(true);
            syncLevelUpChoicesRef?.();
            storyMode?.render?.();
        });
        updateCyoaStyle();
        bindLevelUpChoicesIn(document);
        cyoaBindChoiceButtons();
        if (readStateComponent('global-config', { fields: ['enabled'] }).value.enabled !== false) {
            const { layout, stockProgression } = currentFooterOptions();
            document.querySelectorAll('#chat .mes[is_user="false"]:not([is_system="true"])').forEach(element => decorateStatusFooter(element, false, layout, { stockProgression }));
        }

        // ── CYOA Settings Popup ───────────────────────────────────────────────────

        // Native settings and onboarding use the same revisioned narrator owner.
        bindNativeNarratorOptions(document, { onSaved: async (key, result, isCurrent) => {
            if (!result.chatId) return;
            if (key === LOCATION_MAPPING_SECTION_TAG) syncLocationMappingRuntime();
            if (!isCurrent()) return;
            refreshOrderList();
            refreshRenderedView();
        } });

        // ── CYOA Settings Cog Buttons ──
        document.getElementById('rpg_cyoa_visual_settings_btn')?.addEventListener('click', () => showCyoaSettingsPopup({ visualsOnly: true }));
        document.getElementById('rpg_cyoa_settings_btn')?.addEventListener('click', () => showCyoaSettingsPopup());
        document.getElementById('rt_onboarding_cyoa_settings_btn')?.addEventListener('click', () => showCyoaSettingsPopup());

        document.getElementById('rpg_relationship_settings_btn')?.addEventListener('click', () => {
            void showRelationshipSettings({ onSaved: scheduleAutoApply })
                .catch(error => toastr.error(error.message, 'Relationship settings were not saved'));
        });

        // Quests Help Trigger
        $('#rt_quests_hardcore_help').on('click', (e) => {
            e.stopPropagation();
            showQuestsHardcoreExplanation();
        });

        // Components Help Trigger
        $('#rt_components_help').on('click', (e) => {
            e.stopPropagation();
            showComponentsExplanation();
        });


        // Quests Help Trigger

        // Router Agent Settings

        $('#rpg_tracker_branch_campaign_btn').on('click', async function () {
            const btn = $(this);
            btn.prop('disabled', true);
            try {
                await branchCampaignChat();
            } finally {
                btn.prop('disabled', false);
            }
        });

        $('#rt-agent-router-full-audit, #rt-agent-router-full-audit-panel').on('click', async function () {
            const auditChatId = getChatIdentity().chatId;
            const auditViewSignal = getChatViewSignal();
            const confirmHtml = `
                    <div style="text-align: left; font-size: 0.9em; line-height: 1.5;">
                        <p>You are about to run a <b>Full Audit</b> of the entire chat history through the Lorebook Agent.</p>
                        <p style="margin-top: 8px;">⏳ This may take <b>several minutes</b> depending on the size of your chat. The agent will process the history in chunks, rebuilding and updating your lorebooks sequentially.</p>
                        <p style="margin-top: 8px; color: #ffa500;">New generations wait until the audit finishes. Switching chats does not cancel it.</p>
                    </div>
                `;
            const confirmed = await showSettingsConfirmPopup('📚 Lorebook Agent Full Audit', confirmHtml, {
                okButton: 'Start Full Audit',
                cancelButton: 'Cancel'
            });
            if (!confirmed || auditViewSignal.aborted || getChatIdentity().chatId !== auditChatId) return;

            const btn = $(this);
            btn.prop('disabled', true);
            // Also disable the other button (settings vs panel)
            $('#rt-agent-router-full-audit, #rt-agent-router-full-audit-panel').prop('disabled', true);
            try {
                if (isRouterRunning()) throw new Error("Lorebook Agent is already running.");
                const result = await submitLorebookTask({ mode: "audit" });
                if (result.detached) return;
                if (result.status !== "finalized") {
                    toastr.info("Lorebook full audit stopped before completion.");
                    return;
                }
                toastr.success("Lorebook full audit complete.", "Lorebook Agent");
            } catch (e) {
                console.error("[RPG Tracker] Agent Full Audit failed:", e);
                if (auditViewSignal.aborted) return;
                toastr.error("Agent Full Audit failed.");
            } finally {
                $('#rt-agent-router-full-audit, #rt-agent-router-full-audit-panel').prop('disabled', false);
            }
        });

        refreshNativeAgentConfiguration();

        refreshNativeAgentConfiguration();


        refreshNativeAgentConfiguration();

        // ── World Currents settings ─────────────────────────────────────────
        const $wpGenerateNow = $('#rpg_world_progression_generate_now');
        function updateWorldProgressionLastFiredDisplay() { renderWorldScheduleStatus(); }
        updateWorldProgressionLastFiredDisplay();

        // ── Override Next Report button ──────────────────────────────────────────
        bindWorldNextDueControl(document.getElementById('rpg_world_progression_btn_override_next'));

        $wpGenerateNow.on('click', async function () {
            const task = captureWorldTask();
            $wpGenerateNow.prop('disabled', true).text('Generating…');
            try {
                const result = await task.run({ forceDevelopment: scheduleControls.forceDevelopment() });
                if (!result.success) return;
                updateWorldProgressionLastFiredDisplay();
                toastr['success']('World Currents report generated.', 'World Currents');
            } catch (e) {
                toastr['error'](`World Currents error: ${e.message}`, 'World Currents');
            } finally {
                $wpGenerateNow.prop('disabled', false).html('<i class="fa-solid fa-globe"></i> Generate Now (current period)');
            }
        });

        const $wpFireWithInstructions = $('#rpg_world_progression_fire_with_instructions');
        $wpFireWithInstructions.on('click', async function () {
            const task = captureWorldTask();

            const popupBody = `
                <div style="display:flex; flex-direction:column; gap:10px; width:100%; box-sizing:border-box;">
                    <div style="font-size:13px; opacity:0.9; font-weight:bold;">🌍 Fire with Extra Instructions</div>
                    <div style="font-size:11px; opacity:0.7; line-height:1.4;">
                        Enter extra instructions to append to the World Currents system prompt for this run only (e.g., "make things pick up", "get more chaotic").
                    </div>
                    <textarea id="rt_wp_extra_instructions_settings" rows="4" class="text_pole"
                        style="font-size:12px; resize:vertical; width:100%;"
                        placeholder="e.g. Make the factions more aggressive, increase conflicts, or introduce a major weather event."></textarea>
                </div>
            `;

            let extraInstructions = '';
            setTimeout(() => {
                const textarea = document.getElementById('rt_wp_extra_instructions_settings');
                if (textarea) {
                    textarea.addEventListener('input', () => { extraInstructions = textarea.value.trim(); });
                }
            }, 100);

            const choice = await showSettingsConfirmPopup('World Currents', popupBody, { okButton: 'Fire', cancelButton: 'Cancel' });
            if (!choice || !task.isCurrent()) return;
            $wpFireWithInstructions.prop('disabled', true).text('Generating…');
            try {
                const result = await task.run({ instruction: extraInstructions, forceDevelopment: scheduleControls.forceDevelopment() });
                if (!result.success) return;
                updateWorldProgressionLastFiredDisplay();
                toastr['success']('World Currents report generated.', 'World Currents');
            } catch (e) {
                toastr['error'](`World Currents error: ${e.message}`, 'World Currents');
            } finally {
                $wpFireWithInstructions.prop('disabled', false).html('<i class="fa-solid fa-wand-magic-sparkles"></i> Fire with Extra Instructions');
            }
        });


        $('#rpg_world_progression_purge_history').on('click', () => { void confirmAndPurgeWorldHistory(); });

        const $wpConsolidateCount = $('#rpg_world_progression_consolidate_count');
        const $wpConsolidateNow = $('#rpg_world_progression_btn_consolidate_now');

        $wpConsolidateNow.on('click', async function () {
            const task = captureWorldTask();
            const count = parseInt(String($wpConsolidateCount.val() || '')) || 7;
            if (count < 2 || count > 128) {
                toastr['warning']('Please enter between 2 and 128 reports to consolidate.', 'World Currents');
                return;
            }
            if (!confirm(`Are you sure you want to consolidate the oldest ${count} raw reports right now?`)) {
                return;
            }

            if (!task.isCurrent()) return;
            $wpConsolidateNow.prop('disabled', true).text('Consolidating…');
            try {
                const result = await task.run({ mode: 'consolidate', count });
                if (!result.success) return;
                toastr['success'](`Consolidated ${result.count} reports into "${result.periodLabel}".`, 'World Currents');
            } catch (e) {
                toastr['error'](`Consolidation error: ${e.message}`, 'World Currents');
            } finally {
                $wpConsolidateNow.prop('disabled', false).html('<i class="fa-solid fa-compress"></i> Consolidate Now');
            }
        });

        // ── World Skeleton wiring ───────────────────────────────────────────────
        const $wpSkeletonAtmosphereLookback = $('#rpg_world_progression_skeleton_atmosphere_lookback');
        const $wpGenerateAtmosphere = $('#rpg_world_progression_btn_generate_atmosphere');
        const $wpGenerateSkeleton = $('#rpg_world_progression_btn_generate_skeleton');
        const $wpAddSkeleton = $('#rpg_world_progression_btn_add_skeleton');
        $('#rpg_world_progression_btn_edit_skeleton').on('click', async () => {
            const { openMultihogLoreEditor } = await import('../../multihog/lore-editor.js');
            await openMultihogLoreEditor({ skeleton: true });
            await updateSkeletonStatus();
        });
        $('#rpg_world_progression_btn_delete_skeleton').on('click', () => { void confirmAndPurgeWorldHistory({ skeletonOnly: true }); });

        const skeletonSources = bindSkeletonSourceControls(document);
        void skeletonSources?.refresh();

        $wpGenerateAtmosphere.on('click', async function () {
            const task = captureWorldTask();
            const lookback = Number($wpSkeletonAtmosphereLookback.val());
            $wpGenerateAtmosphere.prop('disabled', true).html('<i class="fa-solid fa-spinner fa-spin"></i> Generating…');
            try {
                const result = await task.run({ mode: 'source', lookback });
                if (!result.success) return;
                refreshNativeAgentConfiguration();
                toastr['success']('Skeleton Source auto-generated successfully.', 'World Skeleton');
            } catch (e) {
                toastr['error'](`Failed to generate Skeleton Source: ${e.message}`, 'World Skeleton');
            } finally {
                $wpGenerateAtmosphere.prop('disabled', false).html('<i class="fa-solid fa-wand-magic-sparkles"></i> Auto-Generate');
            }
        });


        $wpGenerateSkeleton.on('click', async function () {
            const task = captureWorldTask();
            $wpGenerateSkeleton.prop('disabled', true).html('<i class="fa-solid fa-spinner fa-spin"></i> Generating…');
            try {
                const result = await task.run({ mode: 'skeleton', append: false });
                if (!result.success) return;
                await updateSkeletonStatus();
                if (task.isCurrent()) toastr['success'](`World Skeleton generated: ${result.count} entries created.`, 'World Skeleton');
            } catch (e) {
                toastr['error'](`World Skeleton error: ${e.message}`, 'World Skeleton');
            } finally {
                $wpGenerateSkeleton.prop('disabled', false).html('<i class="fa-solid fa-wand-magic-sparkles"></i> Generate Skeleton');
            }
        });

        $wpAddSkeleton.on('click', async function () {
            const task = captureWorldTask();
            $wpAddSkeleton.prop('disabled', true).html('<i class="fa-solid fa-spinner fa-spin"></i> Adding…');
            try {
                const result = await task.run({ mode: 'skeleton', append: true });
                if (!result.success) return;
                await updateSkeletonStatus();
                if (task.isCurrent()) toastr['success'](`World Skeleton updated: ${result.count} additional entries added.`, 'World Skeleton');
            } catch (e) {
                toastr['error'](`World Skeleton error: ${e.message}`, 'World Skeleton');
            } finally {
                $wpAddSkeleton.prop('disabled', false).html('<i class="fa-solid fa-plus"></i> Add to Skeleton');
            }
        });

        // Populate status on load
        updateSkeletonStatus();
        // ── End World Currents settings ─────────────────────────────────────


        $('#rpg_tracker_btn_update').on('click', async function () {
            if (!chat || chat.length === 0) return toastr['info']("No chat history found.", "RPG Tracker");

            let lastAssistantMsg = "";
            for (let i = chat.length - 1; i >= 0; i--) {
                // Look for any message that isn't the user and isn't empty.
                // We include 'system' messages because some Narrator extensions/prompts
                // might mark their output as system, and we still want to track state from them.
                if (!chat[i].is_user && chat[i].mes && chat[i].mes.trim()) {
                    lastAssistantMsg = chat[i].mes;
                    break;
                }
            }
            if (!lastAssistantMsg) return toastr['info']("No assistant message with content found.", "RPG Tracker");

            toastr['info']("Triggering manual State Update...", "RPG Tracker");
            const result = await runManualTracker({ mode: 'update' });
            if (result.success) toastr[result.changed ? 'success' : 'info'](result.message, 'State Tracker');
            else if (result.status !== 'detached') toastr.error(result.message, 'State Tracker');
        });

        $('#rpg_tracker_btn_clear').on('click', async function () {
            if (confirm("Are you sure you want to clear the memory history and wipe the tracker?")) {
                try { await clearTrackerDocument(); }
                catch (error) {
                    toastr.error(error.message || 'Tracker was not cleared.', 'Multihog');
                    return;
                }
                resetTrackerHistorySelection();
                updateUIMemo("");
                refreshRenderedView();
                const dp = document.getElementById('rpg-tracker-delta-content');
                if (dp) dp.innerHTML = '<span class="delta-empty">Log cleared.</span>';
                toastr['success']("RPG Tracker logic wiped.", "RPG Tracker");
            }
        });

        $('#rpg_tracker_btn_factory_reset').on('click', async function () {
            if (!confirm("Reset Multihog configuration?\n\nThis restores factory settings and clears the active campaign's tracker, maps, scheduler, visual references, Companion state, and memo undo history.\n\nChats, lorebooks, other campaigns, managed image files, and your manual System Prompt Editor text are retained. Proceed?")) return;

            try {
                await resetLoadedStateToFactory();
                clearExtensionLocalStorageUiState();
                updateUIMemo('');
                resetAutoGenerationTracking();
                toastr['success']('Framework reset to factory defaults. Reloading in 2 seconds…', 'RPG Tracker');
                setTimeout(() => location.reload(), 2000);
            } catch (err) {
                console.error('[RPG Tracker] Factory reset failed:', err);
                toastr['error'](`Factory reset failed: ${err.message || err}`, 'RPG Tracker');
            }
        });




    } catch (e) {
        console.error("[RPG Tracker] Failed to build settings UI", e);
        throw e;
    }

    // Managed mode supplies the derived narrator prompt shown under System Prompt Editor.
    await refreshManagedMain();

    // ── Debug harness (safe to leave in — only runs when called manually) ──
    // Usage from DevTools console:
    //   window.rpgDebug.testCleanToolCall(someMessage)
    //   window.rpgDebug.testCleanToolCall()   <- uses last assistant message from chat
    const _dbgWin = /** @type {any} */ (window);
    _dbgWin.rpgDebug = _dbgWin.rpgDebug || {};
    _dbgWin.rpgDebug.testCleanToolCall = function (text) {
        if (text === undefined) {
            // Auto-grab the last non-user message from the current chat
            const last = chat && [...chat].reverse().find(m => !m.is_user && m['role'] !== 'user');
            text = last ? (last.mes || last['content'] || '') : '';
            if (!text) { console.warn('[rpgDebug] No assistant message found in chat.'); return; }
        }
        const result = cleanToolCallMessage(text);
        const saved = text.length - result.length;
        console.group('%c[rpgDebug] cleanToolCallMessage', 'font-weight:bold;color:#7c4dff');
        console.log('%cINPUT  (%d chars)', 'color:#aaa', text.length, text);
        console.log('%cOUTPUT (%d chars)', 'color:#4caf50', result.length, result);
        console.log(
            saved > 0
                ? `%c✅ Stripped ${saved} chars (~${Math.round(saved / 4)} tokens)`
                : '%c⚠️  Nothing stripped — not a tool-call JSON (original returned unchanged)',
            `font-weight:bold;color:${saved > 0 ? '#4caf50' : '#f44336'}`
        );
        console.groupEnd();
        return result;
    };

    bindRelationshipFeedback();
    startCommittedLifecycleFeed();
})();

/**
 * Renders the debug info into the Agent panel's debug drawer.
 */
