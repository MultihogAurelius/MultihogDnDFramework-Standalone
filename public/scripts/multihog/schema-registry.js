import { CREATION_KEYS } from './creation-prompts.js';
import { GAMEPLAY_CAMPAIGN_PROMPT_KEYS, GAMEPLAY_GLOBAL_PROMPT_KEYS } from './gameplay-prompts.js';
/**
 * First-party Multihog state authority registry.
 *
 * This module deliberately has no browser or Node dependencies so the server,
 * browser store, migrations, and exhaustiveness tests all consume one mapping.
 */

export const MULTIHOG_COMPONENTS = Object.freeze({
    GLOBAL_CONFIG: 'global-config',
    CAMPAIGN_CONFIG: 'campaign-config',
    TRACKER_CONFIG: 'tracker-config',
    TRACKER: 'tracker',
    SCHEDULER: 'scheduler',
    MAP: 'map',
    VISUAL: 'visual',
    COMPANION: 'companion',
});

export const LORE_SCOPE_STATE_KEYS = Object.freeze([
    'activeRouterKeys', 'activeWorldKeys', 'keywordActivatedKeys', 'pinnedRouterKeys',
    'campaignBooks', 'routerLog',
]);

export const BROWSER_UI_STATE_KEYS = Object.freeze([
    'trackerCollapsed', 'agentCollapsed', 'agentKeysCollapsed', 'renderedViewActive',
    'agentSettingsOpen', 'agentModulesOpen', 'agentConsoleOpen', 'agentTerminalTab', 'agentTerminalStream',
    'agentMapEvolutionOpen', 'agentWorldOpen', 'trackerContentMode',
]);

/** Fields whose authority is a bounded normalized history table, not a component payload. */
export const NORMALIZED_HISTORY_STATE_KEYS = Object.freeze(['memoHistory', 'dungeonMapHistory']);

const COMPONENT_KEYS = Object.freeze({
    [MULTIHOG_COMPONENTS.TRACKER]: Object.freeze([
        'partyTravel', 'currentMemo', 'combatDefeatedUi', 'combatSchedule', 'combatAftermath', 'lastDelta', 'quests',
        'lastProcessedLevel', 'pendingLevelUp', 'progressionQueue', 'earnedLevels',
        'playerCharacter', 'npcRelationshipMax', 'npcRelationshipValues', 'npcRelationshipLog',
        'memoActorBindings', 'benchEtaByActorId', 'debugBenchEtaByActorId',
    ]),
    [MULTIHOG_COMPONENTS.SCHEDULER]: Object.freeze([
        'routerLastRunChatLength', 'routerLastRunAt', 'routerCompletedPasses', 'mapUpdaterLastRunChatLength',
        'mapUpdaterLastRunAt', 'mapEvolutionLastFiredBySite', 'mapEvolutionNextDueBySite', 'mapEvolutionTickScope',
        'mapEvolutionTickCount', 'mapEvolutionTickRandomize', 'mapEvolutionIntervalHoursBySite',
        'worldProgressionLocationLastAdvanced', 'worldProgressionLastFiredAtMinutes',
        'worldProgressionLastFiredPeriodLabel', 'use24hTime', 'useDdMmYyFormat',
        'worldProgressionNextDueAtMinutes',
        'initialDate', 'initialTime',
        'mapEvolutionLastSiteId',
    ]),
    [MULTIHOG_COMPONENTS.MAP]: Object.freeze([
        'dungeonReality', 'dungeonMapRevealAll', 'mapUpdaterLastSiteRoot',
        'mapUpdaterPendingExitRoot', 'mapCreationFailuresBySite',
        'mapEvolutionBacklogBySite', 'mapEvolutionThreadsBySite', 'mapEvolutionJourneys',
        'mapEvolutionSelectedSiteIds',
        'mapEvolutionWorldReportLookback', 'mapEvolutionWorldReportApplications',
        'worldProgressionSkeletonFactions', 'worldProgressionSkeletonLocations',
        'worldProgressionSkeletonConflicts', 'worldProgressionSkeletonAtmosphereSummary',
        'worldProgressionSkeletonAtmosphereLookback', 'worldProgressionSkeletonUseExisting',
        'worldProgressionSkeletonUseLorebooks', 'worldProgressionSkeletonLorebookFilter',
        'worldProgressionSkeletonLorebookOnly', 'worldProgressionConsolidateEnabled',
        'worldProgressionConsolidateInterval', 'worldProgressionExclusionList',
    ]),
    [MULTIHOG_COMPONENTS.VISUAL]: Object.freeze([
        'customPortraits', 'customLocationImages',
        'sceneArtCadence',
        'visualReferences', 'unassignedVisualReferences', 'visualReferencesByEntryId', 'visualReferencesByActorId', 'visualReferencesBySubjectId',
    ]),
    [MULTIHOG_COMPONENTS.COMPANION]: Object.freeze(['adventureCompanion']),
    [MULTIHOG_COMPONENTS.TRACKER_CONFIG]: Object.freeze(['trackerPatchEnabled']),
    [MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG]: Object.freeze([
        'worldInstructions',
        'syspromptSectionOrder', 'syspromptModules', 'cyoaConfig', 'narrativePacing', 'combatManual',
        'npcRelationshipBars', 'rngEnabled', 'customRng', 'diceFunctionTool', 'diceD100Mode', 'benchTriggerMode',
        'rngToolD20', 'rngToolD100', 'rngQueueD20', 'rngQueueD100',
        ...CREATION_KEYS,
        ...GAMEPLAY_CAMPAIGN_PROMPT_KEYS,
        'systemPromptTemplate', 'userPromptSuffix', 'modules', 'blockOrder', 'stockPrompts',
        'modulePageSizes', 'narratorHiddenModules', 'routerCampaignPrefix', 'routerLookback',
        'routerDirectPrompt', 'routerDirectLookback',
        'stateTrackerDirectPrompt', 'mapUpdaterDirectPrompt', 'mapUpdaterDirectLookback',
        'mapUpdaterDirectPromptOpen', 'mapEvolutionDirectPrompt', 'mapEvolutionDirectLookback', 'mapEvolutionCurveballs',
        'mapArchitectDirectPrompt', 'mapArchitectDirectLookback', 'routerDefaultPosition',
        'routerDefaultDepth', 'routerDefaultOrder', 'routerDefaultRole', 'loreInjectionPosition',
        'loreInjectionDepth', 'loreInjectionRole', 'worldProgressionLookback',
        'worldProgressionHistoryLookback', 'worldProgressionInjectionPosition',
        'worldProgressionInjectionDepth', 'worldProgressionInjectionRole',
        'worldProgressionLocationsPerReport', 'worldProgressionLocationRandomize', 'worldProgressionDrift',
        'setup', 'lorebookScopeId', 'economyAnchor', 'economySchema', 'campaignLevelUpReferenceDocs', 'progressionSettings',
        'verboseLogging',
    ]),
});

/** Explicit global authority. Adding defaults requires an intentional registry assignment. */
export const GLOBAL_CONFIG_KEYS = Object.freeze([
    '_activePreset_npcSectionPresets', '_activePreset_pcSectionPresets', 'activeMapThemePresetId', 'activePortraitPromptPresetId',
    'adventureCompanionCompletionPresetId', 'adventureCompanionConnectionProfileId', 'adventureCompanionConnectionSource', 'adventureCompanionMaxTokens', 'adventureCompanionPreferences',
    'spectatorPilotCompletionPresetId', 'spectatorPilotConnectionProfileId', 'spectatorPilotConnectionSource',
    'adventureWizardEntitySystemPrompt', 'adventureWizardIntegrationSystemPrompt', 'adventureWizardScenarioSystemPrompt',
    'agentFontSize', 'agentImmersionMode', 'agentPanelBgImage', 'agentPanelBgImageNight',
    'agentPanelBgOverlayStrength', 'animateAllCustomBarChanges', 'animateHpBarChanges', 'apiSetupGateSeen', 'autoResetPromptsOnUpdate',
    'barColors', 'categoryRenderOptions', 'characterCreationCompletionPresetId', 'characterCreationConnectionProfileId',
    'characterCreationConnectionSource', 'characterCreatorDraft', 'characterCreatorPanelOpen', 'characterCreatorPresets',
    'chatLinkEnabled',
    'combatInitializerConnectionSource', 'combatInitializerConnectionProfileId', 'combatInitializerCompletionPresetId',
    'isolateCombatContext', 'combatBatchSize', 'initiativeMode', 'combatCompletionPresetId', 'combatConnectionProfileId', 'combatProfileAutoSwitch', 'completionPresetId',
    'connectionProfileId', 'connectionSource', 'ctxWorldInfo', 'customFields',
    'customSysprompt', 'customSyspromptLibrary', 'customTheme', 'cyoaVisualConfig',
    'dayNightCycleEnabled', 'debugMode', 'debugBenchEta', 'directPromptContext', 'displayGroups',
    'displayGroupsEnabled', 'displayGroupsShowGaps', 'enablePortraits', 'prosePortraits', 'enabled',
    'experimentalNpcImport', 'fontSize', 'fullAuditMaxTokens',
    'fullViewSections', 'gameCartridges', 'gameSystemDatabase', 'gameSystemWizardCompletionPresetId',
    'gameSystemWizardConnectionProfileId', 'gameSystemWizardConnectionSource', 'gameSystemWizardInjectLore', 'gameSystemWizardInjectMemo',
    'gameSystemWizardInjectModulePrompts', 'gameSystemWizardLookback', 'gameSystemWizardLookbackAll', 'gameSystemWizardModuleExampleKeys',
    'gameSystemWizardSystemPrompt', 'gameSystems', 'hideImageGenToasts', 'ignoreNpcImportLimits',
    'inventoryWorthMode', 'showReplySavedBanner', 'showTotalInventoryValue', 'lastResetVersion', 'lastSeenPromptDefaultsFingerprint', 'legacyDiceNaming',
    'levelUpCompletionPresetId', 'levelUpConnectionProfileId', 'levelUpConnectionSource', 'levelUpMaxTokens', 'levelUpReferenceDocs', 'progressionLibrary',
    'locationImages', 'lookbackMessages', 'lookbackSinceLastUser', 'managedImageQuotaMb',
    'mapArchitectCompletionPresetId', 'mapArchitectConnectionProfileId', 'mapArchitectConnectionSource', 'mapArchitectLookback',
    'chronicleCompletionPresetId', 'chronicleConnectionProfileId', 'chronicleConnectionSource',
    'spatialAgentCompletionPresetId', 'spatialAgentConnectionProfileId', 'spatialAgentConnectionSource',
    'mapArchitectMaxTokens', 'mapArchitectSystemPrompt', 'mapEvolutionCompletionPresetId',
    'mapEvolutionCompressEnabled', 'mapEvolutionCompressSystemPrompt', 'mapEvolutionCompressThreshold', 'mapEvolutionConnectionProfileId',
    'mapEvolutionConnectionSource', 'mapEvolutionEnabled', 'mapEvolutionIntervalHours', 'mapEvolutionLookback',
    'mapEvolutionMaxTokens', 'mapEvolutionNarratorCommitTokens', 'mapEvolutionOnSiteIntervalHours', 'mapEvolutionOnSiteIntervalMinutes',
    'mapEvolutionOnSitePreset', 'mapEvolutionSystemPrompt', 'mapRuntimeCompletionPresetId', 'mapRuntimeConnectionProfileId',
    'mapRuntimeConnectionSource', 'mapTheme', 'mapUpdaterEnabled', 'mapUpdaterMaxTokens',
    'mapUpdaterRunEvery', 'mapUpdaterSystemPrompt', 'maxTokens', 'npcAddAsIsMode',
    'npcCoreSections', 'npcLibrary', 'npcMajorWords', 'npcMinorWords',
    'narratorDefaults', 'newCampaignCartridgeId', 'npcPortraits', 'npcRelationshipMaxDefault', 'npcRelationshipStateTrackerPrompt', 'npcRelationshipToast',
    'npcRelationshipUpdateMode', 'npcSectionPresets', 'onboardingCreatePersona', 'onboardingCreateSillyTavernPersona',
    'onboardingCustomInstructions', 'onboardingEconomyAnchor', 'onboardingGearTier', 'onboardingGenre', 'onboardingInstantActionRandomLevel',
    'onboardingLevel', 'onboardingPersonaWords', 'onboardingPersonaWordsCustom', 'onboardingSendStarterMessage',
    'onboardingUseCombatScalingGuide', 'openaiMaxTokens', 'panelBgImage', 'panelBgImageNight',
    'panelBgOverlayStrength', 'panelLayoutMode', 'paused', 'pcCoreSections', 'lightThemeBrightness',
    'pcSectionPresets', 'pollinationsModel', 'portraitAutoGenerateEnemies', 'portraitAutoGenerateLocations',
    'portraitAutoGenerateNpcs', 'portraitAutoGenerateParty', 'portraitAutoGeneratePlayer', 'portraitAutoGenerateSceneView',
    'portraitCharacterSystemPrompt', 'portraitCompletionPresetId', 'portraitConnectionProfileId', 'portraitConnectionSource',
    'portraitAutoApplyLocationBackground', 'portraitGeneratorSource', 'portraitLocationIncludePresentNpcs', 'portraitLocationSystemPrompt', 'portraitNpcSystemPrompt',
    'portraitPromptWordTarget', 'portraitRealtimeEveryNOutputs', 'portraitRealtimeTriggerMode', 'portraitRegenerateVisitedLocations',
    'portraitSkipPromptDialog', 'portraitStoryLookback', 'portraitUseStoryLookback',
    'promptDefaultsRelease', 'routerAgentSharedContextTemplate', 'routerAutoPassRestrictionTemplate', 'routerBasicMode',
    'routerBasicSystemPromptTemplate', 'routerCampaignPrefixOverride', 'routerCampaignPrefixOverrideAnchorChatId', 'routerCleanupEvery',
    'routerCleanupTokenThreshold', 'routerCleanupUseThreshold', 'routerCombatProfileGuidanceAgentTemplate', 'routerCombatProfileGuidanceBasicTemplate',
    'routerCompletionPresetId', 'routerConnectionProfileId', 'routerConnectionSource', 'routerCustomTags',
    'routerEnabled', 'routerExistingNpcNudgeTemplate', 'routerIncludeHidden', 'routerLookbackSinceLastRun',
    'routerLookbackSinceLastUser', 'routerManualPassRestrictionTemplate', 'routerMaxActivations', 'routerMaxKeywordOverflow',
    'routerMaxTokens', 'routerMaxTurns', 'routerModularPromptTemplate', 'routerModules',
    'routerPaused', 'routerPromptForPrefix', 'routerRelSectionAgentTemplate',
    'routerRelSectionBasicTemplate', 'routerRunEvery', 'routerSwipeRollback', 'routerSystemPromptTemplate',
    'routerUndockHintShown', 'savedMapThemePresets', 'savedPortraitPromptPresets',
    'savedThemes', 'settingsOverlayAppearance', 'sillyTavernChangesNoticeSeen', 'stateTrackerRunEvery', 'stateTrackerSwipeRollback',
    'statusFooterBgColor', 'statusFooterBgOpacity',
    'syspromptSnippetDatabase', 'trackerHistoryCount', 'trackerModuleDatabase', 'trackerTheme',
    'worldCompletionPresetId', 'worldConnectionProfileId', 'worldConnectionSource', 'worldProgressionEnabled',
    'worldProgressionIntervalHours', 'worldProgressionKeepActive', 'worldProgressionSkeletonSystemPrompt', 'worldProgressionSystemPrompt',
    'verboseLoggingAlways',
    'xpBarAtBottom', 'factoryVersion', 'customizedPaths',
    ...GAMEPLAY_GLOBAL_PROMPT_KEYS,
]);

const KEY_AUTHORITIES = new Map();
for (const [component, keys] of Object.entries(COMPONENT_KEYS)) {
    for (const key of keys) {
        if (KEY_AUTHORITIES.has(key)) throw new Error(`Duplicate Multihog state authority for ${key}.`);
        KEY_AUTHORITIES.set(key, component);
    }
}

export const CAMPAIGN_STATE_KEYS = Object.freeze([
    ...KEY_AUTHORITIES.keys(),
    ...NORMALIZED_HISTORY_STATE_KEYS,
]);

export function campaignComponentForKey(key) {
    return KEY_AUTHORITIES.get(String(key || '')) || null;
}

export function componentKeys(component) {
    if (component === MULTIHOG_COMPONENTS.GLOBAL_CONFIG) return GLOBAL_CONFIG_KEYS;
    return COMPONENT_KEYS[component] || Object.freeze([]);
}

export function splitCampaignComponents(value = {}) {
    const components = Object.fromEntries(Object.values(MULTIHOG_COMPONENTS)
        .filter(component => component !== MULTIHOG_COMPONENTS.GLOBAL_CONFIG)
        .map(component => [component, {}]));
    for (const [key, item] of Object.entries(value || {})) {
        if (LORE_SCOPE_STATE_KEYS.includes(key) || BROWSER_UI_STATE_KEYS.includes(key)
            || NORMALIZED_HISTORY_STATE_KEYS.includes(key)) continue;
        const component = campaignComponentForKey(key);
        if (!component) throw new TypeError(`No campaign component owns ${key}.`);
        components[component][key] = item;
    }
    return components;
}

export function mergeCampaignComponents(components = {}) {
    const merged = {};
    for (const component of Object.values(MULTIHOG_COMPONENTS)) {
        if (component === MULTIHOG_COMPONENTS.GLOBAL_CONFIG) continue;
        Object.assign(merged, components[component]?.value || components[component] || {});
    }
    return merged;
}

export function assertCampaignRegistryExhaustive(keys) {
    const unknown = [...new Set(keys)].filter(key => !campaignComponentForKey(key)
        && !LORE_SCOPE_STATE_KEYS.includes(key) && !BROWSER_UI_STATE_KEYS.includes(key)
        && !NORMALIZED_HISTORY_STATE_KEYS.includes(key));
    if (unknown.length) throw new Error(`Unassigned Multihog campaign fields: ${unknown.join(', ')}`);
    return true;
}

export function stateAuthorityForKey(key) {
    if (GLOBAL_CONFIG_KEYS.includes(key)) return MULTIHOG_COMPONENTS.GLOBAL_CONFIG;
    if (campaignComponentForKey(key)) return campaignComponentForKey(key);
    if (LORE_SCOPE_STATE_KEYS.includes(key)) return 'lore-scope';
    if (NORMALIZED_HISTORY_STATE_KEYS.includes(key)) return 'history';
    if (BROWSER_UI_STATE_KEYS.includes(key)) return 'browser-ui';
    return null;
}

export function assertStateRegistryExhaustive(keys) {
    const authorities = [GLOBAL_CONFIG_KEYS, ...Object.values(COMPONENT_KEYS), LORE_SCOPE_STATE_KEYS,
        NORMALIZED_HISTORY_STATE_KEYS, BROWSER_UI_STATE_KEYS].flat();
    if (new Set(authorities).size !== authorities.length) throw new Error('Duplicate Multihog field authority.');
    const unknown = [...new Set(keys)].filter(key => !stateAuthorityForKey(key));
    if (unknown.length) throw new Error(`Unassigned Multihog fields: ${unknown.join(', ')}`);
    return true;
}
