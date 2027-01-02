import { setTimeout as wait } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { MAP_EVOLUTION_CURVEBALL_DEFAULTS, readEvolutionCurveballSettings, selectEvolutionCurveball } from '../public/scripts/extensions/multihog/map-evolution-curveballs.js';
import { WORLD_REPORT_METADATA_KEY } from '../public/scripts/extensions/multihog/world-progression-lib.js';
import { composeWorldProgressionSystemPrompt } from '../public/scripts/extensions/multihog/world-progression-prompt.js';
import { parseInWorldTime } from '../public/scripts/extensions/multihog/memo-processor.js';
import { parseMapArchitectResponse } from '../public/scripts/extensions/multihog/map-architect-parser.js';
import { isEvolutionNoop } from '../public/scripts/extensions/multihog/map-evolution-lib.js';
import { buildDefaultSettings } from '../public/scripts/extensions/multihog/src/state/defaults.js';
import { simulationSchedule } from '../public/scripts/extensions/multihog/world-simulation.js';
import {
    BROWSER_UI_STATE_KEYS, CAMPAIGN_STATE_KEYS, GLOBAL_CONFIG_KEYS, LORE_SCOPE_STATE_KEYS,
    MULTIHOG_COMPONENTS, componentKeys, stateAuthorityForKey,
} from '../public/scripts/multihog/schema-registry.js';
import { narratorDefaultsForCampaign } from '../public/scripts/multihog/narrator-defaults.js';
import { WORLD_DRIFT_DEFAULTS } from '../public/scripts/multihog/world-drift-config.js';
import { pendingEvolutionReports, scopedEvolutionReports } from '../src/multihog/evolution-memory.js';
import { generationSettings } from '../src/multihog/generation-settings.js';

const CURVEBALLS = Object.freeze({ ...MAP_EVOLUTION_CURVEBALL_DEFAULTS, enabled: false });
const DRIFT = Object.freeze({ ...WORLD_DRIFT_DEFAULTS, enabled: false });
const PRODUCTION_DAY_PRESET = Object.freeze({ id: '1d', hours: 24, stepHours: 8 });
const PRODUCTION_RUNTIME_SCHEDULER_KEYS = Object.freeze([
    'routerLastRunChatLength', 'routerLastRunAt', 'routerCompletedPasses',
    'mapUpdaterLastRunChatLength', 'mapUpdaterLastRunAt',
    'mapEvolutionLastFiredBySite', 'mapEvolutionNextDueBySite',
    'worldProgressionLocationLastAdvanced', 'worldProgressionLastFiredAtMinutes',
    'worldProgressionLastFiredPeriodLabel', 'worldProgressionNextDueAtMinutes',
    'mapEvolutionLastSiteId',
]);
const PRODUCTION_RUNTIME_MAP_KEYS = Object.freeze([
    'dungeonReality', 'mapUpdaterLastSiteRoot', 'mapUpdaterPendingExitRoot',
    'mapCreationFailuresBySite', 'mapEvolutionBacklogBySite', 'mapEvolutionThreadsBySite',
    'mapEvolutionJourneys', 'mapEvolutionWorldReportApplications', 'worldProgressionSkeletonAtmosphereSummary',
]);
const PRODUCTION_FIXTURE_IDENTITY_KEYS = Object.freeze(['lorebookScopeId']);
const PRODUCTION_NOT_LOADED_COMPONENTS = Object.freeze([
    MULTIHOG_COMPONENTS.VISUAL, MULTIHOG_COMPONENTS.COMPANION,
]);
const PRODUCTION_GLOBAL_PREFERENCE_KEYS = new Set(GLOBAL_CONFIG_KEYS);
const PRODUCTION_CAMPAIGN_PREFERENCE_KEYS = new Set(componentKeys(MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG));
const PRODUCTION_TRACKER_CONFIG_PREFERENCE_KEYS = new Set(componentKeys(MULTIHOG_COMPONENTS.TRACKER_CONFIG));
const PRODUCTION_SCHEDULER_PREFERENCE_KEYS = new Set([
    'mapEvolutionTickScope', 'mapEvolutionTickCount', 'mapEvolutionTickRandomize',
    'mapEvolutionIntervalHoursBySite', 'use24hTime', 'useDdMmYyFormat', 'initialDate', 'initialTime',
]);
const PRODUCTION_SITE_PREFERENCE_KEYS = new Set([
    'mapEvolutionIntervalHoursBySite', 'mapEvolutionSelectedSiteIds',
]);
const PRODUCTION_TRACKER_PREFERENCE_KEYS = new Set(['npcRelationshipMax']);
const PRODUCTION_TRACKER_RUNTIME_KEYS = new Set([
    'partyTravel', 'currentMemo', 'combatDefeatedUi', 'combatSchedule', 'combatAftermath',
    'lastDelta', 'quests', 'lastProcessedLevel', 'pendingLevelUp', 'progressionQueue',
    'earnedLevels', 'playerCharacter', 'npcRelationshipValues', 'npcRelationshipLog',
    'memoActorBindings', 'benchEtaByActorId', 'debugBenchEtaByActorId',
]);
const PRODUCTION_MAP_PREFERENCE_KEYS = new Set([
    'dungeonMapRevealAll', 'mapEvolutionSelectedSiteIds', 'mapEvolutionWorldReportLookback',
    'worldProgressionSkeletonFactions', 'worldProgressionSkeletonLocations',
    'worldProgressionSkeletonConflicts', 'worldProgressionSkeletonAtmosphereLookback',
    'worldProgressionSkeletonUseExisting', 'worldProgressionSkeletonUseLorebooks',
    'worldProgressionSkeletonLorebookFilter', 'worldProgressionSkeletonLorebookOnly',
    'worldProgressionConsolidateEnabled', 'worldProgressionConsolidateInterval',
    'worldProgressionExclusionList',
]);
const PRODUCTION_NO_FACTORY_DEFAULT_KEYS = new Set([
    'adventureCompanionPreferences', 'apiSetupGateSeen', 'levelUpCompletionPresetId',
    'levelUpConnectionProfileId', 'levelUpConnectionSource', 'xpBarAtBottom',
    'factoryVersion', 'customizedPaths', 'setup', 'lorebookScopeId',
]);
const PRODUCTION_SUMMARY_KEYS = Object.freeze([
    'mapEvolutionEnabled', 'worldProgressionEnabled', 'routerEnabled',
    'mapEvolutionLookback', 'mapEvolutionCompressEnabled', 'mapEvolutionCompressThreshold',
    'worldProgressionIntervalHours', 'worldProgressionKeepActive',
    'worldProgressionLookback', 'worldProgressionHistoryLookback',
    'worldProgressionLocationsPerReport', 'worldProgressionLocationRandomize',
    'worldProgressionDrift', 'mapEvolutionCurveballs', 'mapEvolutionWorldReportLookback',
    'worldProgressionConsolidateEnabled', 'worldProgressionConsolidateInterval',
    'worldProgressionExclusionList', 'use24hTime', 'useDdMmYyFormat',
]);
const REPORT_BLOCK = /## WORLD REPORT PRESSURES\n([\s\S]*?)(?=\n\nThese reports are directional prose|\n## PRIOR EVOLUTION THIS PERIOD)/;

function seedDeterministicRouteIds(fx) {
    const scope = fx.lore.getScopeState(fx.chat.chatId);
    const spatial = structuredClone(scope.value.spatial || {});
    if (!Array.isArray(spatial.routes) || !spatial.routes.length) throw new Error('Progression fixture has no routes to stabilize.');
    spatial.routes = spatial.routes.map((route, index) => ({ ...route,
        id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}` }));
    // Seed-only write before any run is queued. Executors and validators remain production code.
    fx.state.database.prepare('UPDATE scope_state SET state_json = ?, revision = revision + 1 WHERE scope_id = ?')
        .run(JSON.stringify({ ...scope.value, spatial }), fx.chat.chatId);
}

function configureFixture(fx, prefix, { production = false } = {}) {
    if (production) {
        const remove = (component, key) => {
            const scope = component === 'global-config' ? 'global' : 'campaign';
            const scopeId = scope === 'global' ? 'current' : fx.chat.chatId;
            const current = fx.state.getComponent(scope, scopeId, component);
            if (!Object.hasOwn(current.value, key)) return;
            fx.state.commitComponent({ scope, scopeId, component, mutationId: `${prefix}-remove-${key}`,
                expectedRevision: current.revision, operations: [{ type: 'delete', path: key }] });
        };
        // A sparse new campaign omits factory values; do not replace them with a
        // second hand-copied defaults literal. Remove only fixture-factory writes.
        remove('global-config', 'mapEvolutionEnabled');
        remove('global-config', 'mapEvolutionCompressThreshold');
        remove('scheduler', 'use24hTime');
        remove('scheduler', 'useDdMmYyFormat');
        const rawCampaign = narratorDefaultsForCampaign({});
        for (const [key, value] of Object.entries(rawCampaign)) {
            fx.setField('campaign-config', key, value, `${prefix}-new-campaign-${key}`);
        }
        fx.setTime(8 * 60, `${prefix}-production-clock`);
        seedDeterministicRouteIds(fx);
        return;
    }
    const settings = [
        ['global-config', 'mapEvolutionEnabled', true],
        ['global-config', 'worldProgressionEnabled', true],
        ['global-config', 'worldProgressionKeepActive', 10],
        ['global-config', 'mapEvolutionLookback', 0],
        ['global-config', 'mapEvolutionCompressEnabled', false],
        ['campaign-config', 'syspromptModules', { world_maps: true }],
        ['campaign-config', 'worldProgressionLookback', 0],
        ['campaign-config', 'worldProgressionHistoryLookback', 10],
        ['campaign-config', 'worldProgressionLocationsPerReport', 2],
        ['campaign-config', 'worldProgressionLocationRandomize', false],
        ['campaign-config', 'worldProgressionDrift', DRIFT],
        ['campaign-config', 'mapEvolutionCurveballs', CURVEBALLS],
        ['map', 'worldProgressionConsolidateEnabled', false],
        ['map', 'worldProgressionExclusionList', 'Chapel Undercroft, Millbrook Village'],
        ['map', 'mapEvolutionWorldReportLookback', 5],
    ];
    for (const [component, key, value] of settings) {
        fx.setField(component, key, value, `${prefix}-${key}`);
    }
    seedDeterministicRouteIds(fx);
}

function queueWorld(fx, mutationId, options = {}) {
    return fx.chats.queueWorldTask({
        chatId: fx.chat.chatId, expectedRevision: fx.chat.revision, loadToken: fx.chat.loadToken,
        profileId: fx.profile.id, expectedProfileRevision: fx.profile.revision, mutationId, options,
    });
}

function queueSimulation(fx, siteId, mutationId, { worldReport = false, advanceMinutes = 1440, production = false } = {}) {
    const trackerRevision = fx.state.getComponent('campaign', fx.chat.chatId, 'tracker').revision;
    const curveballs = production ? {
        ...readEvolutionCurveballSettings(fx.state.getComponent('campaign', fx.chat.chatId, 'campaign-config')
            .value.mapEvolutionCurveballs),
        enabled: true,
    } : CURVEBALLS;
    return fx.chats.queueEvolutionTask({
        chatId: fx.chat.chatId, expectedRevision: fx.chat.revision, loadToken: fx.chat.loadToken,
        profileId: fx.profile.id, expectedProfileRevision: fx.profile.revision, mutationId,
        options: {
            ...(production ? {} : { siteIds: Array.isArray(siteId) ? siteId : [siteId], lookback: 0 }),
            advanceMinutes,
            simulation: { worldReport, curveballs, trackerRevision },
        },
    });
}

function effectiveRunSettings(fx, queued) {
    return generationSettings(fx.state, fx.state.getGenerationRun(queued.runId),
        ['tracker', 'scheduler', 'map']);
}

let productionConfigurationCache = null;
function classifyProductionConfigurationKey(key, defaults) {
    const authority = stateAuthorityForKey(key);
    if (LORE_SCOPE_STATE_KEYS.includes(key)) return 'lore-scope';
    if (PRODUCTION_FIXTURE_IDENTITY_KEYS.includes(key)) return 'fixture-identity';
    if (PRODUCTION_NOT_LOADED_COMPONENTS.includes(authority)
        || ['browser-ui', 'history'].includes(authority)) return 'not-loaded';
    if (PRODUCTION_SITE_PREFERENCE_KEYS.has(key)) return 'site-preference';
    if (PRODUCTION_SCHEDULER_PREFERENCE_KEYS.has(key)) return 'factory-default';
    if (PRODUCTION_RUNTIME_SCHEDULER_KEYS.includes(key)) return 'runtime-state';
    if (PRODUCTION_TRACKER_PREFERENCE_KEYS.has(key)) return 'factory-default';
    if (PRODUCTION_TRACKER_RUNTIME_KEYS.has(key)) return 'runtime-state';
    if (PRODUCTION_MAP_PREFERENCE_KEYS.has(key)) return 'factory-default';
    if (PRODUCTION_RUNTIME_MAP_KEYS.includes(key)) return 'runtime-state';
    if (PRODUCTION_GLOBAL_PREFERENCE_KEYS.has(key) || PRODUCTION_CAMPAIGN_PREFERENCE_KEYS.has(key)
        || PRODUCTION_TRACKER_CONFIG_PREFERENCE_KEYS.has(key)) {
        if (PRODUCTION_NO_FACTORY_DEFAULT_KEYS.has(key)) return 'registered-without-factory-default';
        return Object.hasOwn(defaults, key) ? 'factory-default' : 'unclassified';
    }
    return 'unclassified';
}

function productionConfigurationKeys(extraKeys = []) {
    if (!productionConfigurationCache) {
        const defaults = buildDefaultSettings();
        const keys = [...new Set([
            ...GLOBAL_CONFIG_KEYS,
            ...CAMPAIGN_STATE_KEYS,
            ...LORE_SCOPE_STATE_KEYS,
            ...BROWSER_UI_STATE_KEYS,
            ...Object.keys(defaults),
        ])].sort();
        productionConfigurationCache = { defaults, keys };
    }
    const { defaults } = productionConfigurationCache;
    const keys = [...new Set([...productionConfigurationCache.keys, ...extraKeys])].sort();
    const classifications = {};
    for (const key of keys) (classifications[classifyProductionConfigurationKey(key, defaults)] ||= []).push(key);
    return { defaults, keys, classifications };
}

function configurationView(settings, keys) {
    return Object.fromEntries(keys.map(key => [key, structuredClone(settings[key])]));
}

function productionConfigurationValueMismatches(actual, defaults, classifications) {
    const mismatches = [];
    const compare = (key, expected) => {
        if (hashStableJson(actual[key]) !== hashStableJson(expected)) {
            mismatches.push({ key, expected, actual: actual[key] });
        }
    };
    for (const key of [...(classifications['factory-default'] || []), ...(classifications['site-preference'] || [])]) {
        compare(key, defaults[key]);
    }
    for (const key of classifications['registered-without-factory-default'] || []) compare(key, undefined);
    for (const key of classifications['not-loaded'] || []) compare(key, undefined);
    return mismatches;
}

function productionConfigurationForRun(fx, queued, settings, { siteIds, worldReport }) {
    const run = fx.state.getGenerationRun(queued.runId);
    const storedComponents = {};
    for (const component of Object.values(MULTIHOG_COMPONENTS)) {
        const scope = component === MULTIHOG_COMPONENTS.GLOBAL_CONFIG ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : fx.chat.chatId;
        storedComponents[component] = {
            stored: fx.state.getStoredComponent(scope, scopeId, component).value || {},
            queued: run.promptSnapshot?.components?.[component]?.value || {},
        };
    }
    const storedPayloadKeys = new Set(Object.values(storedComponents)
        .flatMap(row => [...Object.keys(row.stored), ...Object.keys(row.queued)]));
    const extraKeys = [...Object.keys(settings), ...storedPayloadKeys];
    const { defaults, keys, classifications } = productionConfigurationKeys(extraKeys);
    const actual = configurationView(settings, keys);
    const mismatches = productionConfigurationValueMismatches(actual, defaults, classifications);
    const unclassifiedKeys = [...(classifications.unclassified || [])], sourceMismatches = [];
    for (const [component, row] of Object.entries(storedComponents)) {
        for (const [source, value] of Object.entries(row)) {
            for (const key of Object.keys(value)) {
                const authority = stateAuthorityForKey(key);
                if (authority && authority !== component) {
                    sourceMismatches.push({ component, source, key, expectedAuthority: authority });
                }
            }
        }
    }
    const plan = run.promptSnapshot?.manualEvolution || {};
    const expectedCurveballs = { ...MAP_EVOLUTION_CURVEBALL_DEFAULTS, enabled: true };
    const actualSiteIds = Array.isArray(plan.siteIds) ? plan.siteIds : [];
    const intentMismatches = [];
    const expect = (passed, key, expectedValue, actualValue) => {
        if (!passed) intentMismatches.push({ key, expected: expectedValue, actual: actualValue });
    };
    for (const key of classifications['fixture-identity'] || []) {
        expect(actual[key] === undefined || actual[key] === fx.chat.chatId,
            key, 'undefined or the fixture chat ID', actual[key]);
    }
    expect(plan.lookback === null, 'lookback', null, plan.lookback);
    expect(plan.advanceMinutes === PRODUCTION_DAY_PRESET.stepHours * 60,
        'advanceMinutes', PRODUCTION_DAY_PRESET.stepHours * 60, plan.advanceMinutes);
    expect(plan.instruction === '', 'instruction', '', plan.instruction);
    expect(actualSiteIds.length === siteIds.length
        && siteIds.every(siteId => actualSiteIds.includes(siteId)), 'siteIds', [...siteIds], actualSiteIds);
    expect(plan.simulation?.worldReport === worldReport,
        'simulation.worldReport', worldReport, plan.simulation?.worldReport);
    expect(hashStableJson(plan.simulation?.curveballs) === hashStableJson(expectedCurveballs),
        'simulation.curveballs', expectedCurveballs, plan.simulation?.curveballs);
    expect(Number.isSafeInteger(plan.simulation?.trackerRevision) && plan.simulation.trackerRevision > 0,
        'simulation.trackerRevision', 'positive integer', plan.simulation?.trackerRevision);
    if (worldReport) {
        expect(run.promptSnapshot?.manualWorld?.instruction === '',
            'manualWorld.instruction', '', run.promptSnapshot?.manualWorld?.instruction);
    } else {
        expect(!run.promptSnapshot?.manualWorld, 'manualWorld', null, run.promptSnapshot?.manualWorld || null);
    }
    const providerProfile = productionProviderProfileForRun(fx, run);
    expect(providerProfile.passed, 'providerProfile', 'frozen run profile matches the semantic fixture profile', {
        runSha256: providerProfile.runSha256, baselineSha256: providerProfile.baselineSha256,
    });
    const configurationPassed = mismatches.length === 0 && unclassifiedKeys.length === 0
        && sourceMismatches.length === 0 && keys.length - unclassifiedKeys.length === keys.length;
    return {
        passed: configurationPassed && intentMismatches.length === 0,
        configurationPassed,
        intentPassed: intentMismatches.length === 0,
        checkedKeyCount: keys.length,
        classifiedKeyCount: keys.length - unclassifiedKeys.length,
        unclassifiedKeys, sourceMismatches,
        storedPayloadKeyCount: storedPayloadKeys.size,
        classificationCounts: Object.fromEntries(Object.entries(classifications)
            .map(([name, rows]) => [name, rows.length])),
        classifications,
        sha256: hashStableJson(actual),
        mismatches, intentMismatches, providerProfile,
        values: Object.fromEntries(PRODUCTION_SUMMARY_KEYS.map(key => [key, structuredClone(settings[key])])),
        view: actual,
    };
}

function pendingReportIdsForSettings(fx, settings, siteId) {
    const { site, sites } = siteContext(fx, siteId);
    return pendingEvolutionReports(reports(fx), settings, site, sites).map(report => report.reportId);
}

function queueAutomaticTurn(fx, mutationId, GenerationCoordinator) {
    const queued = fx.chats.queueGeneration({
        chatId: fx.chat.chatId, expectedRevision: fx.chat.revision, loadToken: fx.chat.loadToken,
        profileId: fx.profile.id, mutationId, userMessage: { is_user: true, mes: 'I wait beyond the ward.' },
    });
    const pre = fx.state.claimNextJob();
    fx.state.completeJob({ jobId: pre.id, leaseToken: pre.leaseToken });
    new GenerationCoordinator(fx.state).runOnce();
    const narrator = fx.state.claimNextJob({ kinds: ['narrator'] });
    fx.chats.finalizeGeneration({ runId: queued.runId, jobId: narrator.id, leaseToken: narrator.leaseToken,
        mutationId: `${mutationId}-finalize`,
        payload: { name: 'Narrator', is_user: false, mes: 'The march is quiet. (Location: Cindermouth March)' } });
    // Isolate the sibling handoff from unrelated post-turn agents. Their dependency
    // rows remain intact, and any Evolution-triggered Overview review still runs.
    fx.state.database.prepare(`UPDATE multihog_generation_jobs SET status = 'succeeded'
        WHERE run_id = ? AND kind NOT IN ('world-progression', 'map-evolution')`).run(queued.runId);
    return queued;
}

function reportBlock(request) {
    const text = String(request?.messages?.[1]?.content || '');
    return text.match(REPORT_BLOCK)?.[1] || '';
}

function reportIds(request) {
    return [...reportBlock(request).matchAll(/\[report_id:\s*([^\]\n]+)\]/g)]
        .map(match => match[1].trim()).filter(Boolean);
}

function requestStrings(value, rows = []) {
    if (typeof value === 'string') rows.push(value);
    else if (Array.isArray(value)) for (const item of value) requestStrings(item, rows);
    else if (value && typeof value === 'object') {
        for (const item of Object.values(value)) requestStrings(item, rows);
    }
    return rows;
}

function reportIdsAnywhere(request) {
    const text = requestStrings(request?.messages || []).join('\n');
    return [...new Set([...text.matchAll(/\[report_id:\s*([^\]\n]+)\]/g)]
        .map(match => match[1].trim()).filter(Boolean))];
}

function reportExcerptChars(request) {
    if (!reportIds(request).length) return 0;
    return reportBlock(request).replace(/^###[^\n]*(?:\n|$)/gm, '').trim().length;
}

function normalizedPrompt(request) {
    return String(request?.messages?.[1]?.content || '').replace(REPORT_BLOCK,
        '## WORLD REPORT PRESSURES\n<report telemetry>');
}

function firstDifference(left, right) {
    const a = String(left || ''), b = String(right || '');
    let index = 0;
    while (index < a.length && index < b.length && a[index] === b[index]) index++;
    return { index, left: a.slice(Math.max(0, index - 100), index + 300),
        right: b.slice(Math.max(0, index - 100), index + 300) };
}

function reports(fx) {
    return scopedEvolutionReports(fx.lore, fx.chat.chatId);
}

function siteContext(fx, siteId) {
    const sites = fx.lore.listMaps({ scopeId: fx.chat.chatId }).map(site => ({
        ...site, siteRoot: site.document?.site || site.label,
        bookName: site.book, bookRevision: site.bookRevision,
    }));
    const site = sites.find(row => row.entryId === siteId);
    if (!site) throw new Error(`Missing progression dyno site ${siteId}.`);
    return { site, sites };
}

function pendingReportIds(fx, siteId) {
    const { site, sites } = siteContext(fx, siteId);
    const settings = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
    return pendingEvolutionReports(reports(fx), settings, site, sites).map(report => report.reportId);
}

function applicationStamps(fx, siteId) {
    const settings = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
    return structuredClone(settings.mapEvolutionWorldReportApplications?.[siteId] || {});
}

function mapDiff(before, after) {
    const changes = [];
    for (const section of ['areas', 'assets']) {
        const oldRows = new Map((before?.[section] || []).map(row => [row.id, row]));
        const newRows = new Map((after?.[section] || []).map(row => [row.id, row]));
        for (const id of new Set([...oldRows.keys(), ...newRows.keys()])) {
            const oldRow = oldRows.get(id) || null, newRow = newRows.get(id) || null;
            if (JSON.stringify(oldRow) === JSON.stringify(newRow)) continue;
            changes.push({ section, id, before: oldRow, after: newRow });
        }
    }
    for (const key of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
        if (['areas', 'assets'].includes(key)) continue;
        if (JSON.stringify(before?.[key]) === JSON.stringify(after?.[key])) continue;
        changes.push({ section: 'site', id: key, before: before?.[key] ?? null, after: after?.[key] ?? null });
    }
    return {
        documentChanged: JSON.stringify(before) !== JSON.stringify(after),
        areasAdded: changes.filter(row => row.section === 'areas' && !row.before).map(row => row.id),
        areasRemoved: changes.filter(row => row.section === 'areas' && !row.after).map(row => row.id),
        assetsAdded: changes.filter(row => row.section === 'assets' && !row.before).map(row => row.id),
        assetsRemoved: changes.filter(row => row.section === 'assets' && !row.after).map(row => row.id),
        changedRecords: changes.filter(row => row.before && row.after).map(row => `${row.section}:${row.id}`),
        changes,
    };
}

function sumMetric(entries, key) {
    const values = entries.map(entry => entry[key]).filter(value => Number.isFinite(value));
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

function metricsForEntries(entries) {
    const finalJsonCalls = entries.filter(entry => !(Array.isArray(entry.toolCalls) && entry.toolCalls.length));
    const firstRetry = entries.find(entry => entry.wasCorrectionRetry);
    const correctionRounds = entries.filter(entry => entry.wasCorrectionRetry).length;
    const toolCallRounds = entries.filter(entry => Array.isArray(entry.toolCalls) && entry.toolCalls.length).length;
    return {
        rounds: entries.length,
        attempts: finalJsonCalls.length,
        finalJsonResponses: finalJsonCalls.length,
        correctionRounds,
        toolCallRounds,
        firstShot: finalJsonCalls.length === 1 && !firstRetry,
        cleanFirstPass: finalJsonCalls.length === 1 && !firstRetry && toolCallRounds === 0,
        attempt1Rejection: firstRetry?.correctionExcerpt || '',
        latencyMs: sumMetric(entries, 'latencyMs'),
        promptTokens: sumMetric(entries, 'promptTokens'),
        completionTokens: sumMetric(entries, 'completionTokens'),
        tokenSamples: entries.filter(entry => Number.isFinite(entry.promptTokens)
            || Number.isFinite(entry.completionTokens)).length,
    };
}

function callMetrics(trace, stage, purpose) {
    return metricsForEntries(trace.filter(entry => entry.stage === stage && entry.purpose === purpose));
}

function jobMetrics(run, kind, { allowRecheck = true } = {}) {
    const jobs = Array.isArray(run?.jobs) ? run.jobs : [];
    const job = kind === 'world-progression'
        ? jobs.find(row => row.kind === 'world-progression' && Number(row.attempts) > 0)
            || jobs.find(row => row.kind === 'world-progression')
            || (allowRecheck ? jobs.find(row => row.kind === 'world-progression-recheck' && Number(row.attempts) > 0)
                || jobs.find(row => row.kind === 'world-progression-recheck') : null)
        : jobs.find(row => row.kind === kind);
    return {
        id: job?.id || null, runId: job?.runId || run?.id || null,
        kind: job?.kind || null, status: job?.status || 'missing', attempts: job?.attempts ?? null,
        error: job?.error || null, payload: structuredClone(job?.payload || null), output: job?.output || null,
    };
}

function transactionForEntries(entries) {
    const entry = entries.filter(row => String(row.content || '').trim() && !(row.toolCalls || []).length).at(-1);
    if (!entry) return {};
    return parseMapArchitectResponse(entry.content).value || {};
}

function parserTelemetryForEntries(entries) {
    const entry = entries.filter(row => String(row.content || '').trim() && !(row.toolCalls || []).length).at(-1);
    if (!entry) return { strictJsonValid: null, productionParseable: false,
        parserWarning: 'MISSING_TERMINAL_CONTENT', terminalCallId: null, terminalContentSha256: null };
    let strictJsonValid = true;
    try { JSON.parse(entry.content); } catch { strictJsonValid = false; }
    const parsed = parseMapArchitectResponse(entry.content);
    return { strictJsonValid, productionParseable: Boolean(parsed.value),
        parserWarning: !parsed.value ? 'PRODUCTION_PARSE_FAILED'
            : !strictJsonValid ? 'STRICT_JSON_FAILED_PRODUCTION_PREFIX_PARSE_SUCCEEDED' : null,
        terminalCallId: entry.callId || null, terminalContentSha256: hashText(entry.content) };
}

function evolutionTelemetry({ fx, siteId, stage, run, trace, prompts, beforeMap }) {
    const job = jobMetrics(run, 'map-evolution');
    const entries = trace.filter(entry => entry.stage === stage && entry.purpose === 'map-evolution');
    const metrics = metricsForEntries(entries);
    const request = prompts.find(row => row.stage === stage && row.purpose === 'map-evolution'
        && String(row.messages?.[1]?.content || '').includes('## WORLD REPORT PRESSURES'));
    const transaction = transactionForEntries(entries);
    const operations = Array.isArray(transaction.operations) ? transaction.operations : [];
    const afterMap = fx.lore.getMap(siteId).document;
    const memory = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
    const operationCounts = {};
    for (const operation of operations) operationCounts[operation.op] = (operationCounts[operation.op] || 0) + 1;
    return {
        stage, job, ...metrics, ...parserTelemetryForEntries(entries),
        firstShot: metrics.firstShot && job.status === 'succeeded' && job.attempts === 1,
        cleanFirstPass: metrics.cleanFirstPass && job.status === 'succeeded' && job.attempts === 1,
        deliveredReportIds: reportIds(request),
        reportExcerptChars: reportExcerptChars(request),
        selfReportedOutcomes: Array.isArray(transaction.report_outcomes) ? transaction.report_outcomes : [],
        operationCounts,
        operationCauses: operations.map(operation => ({
            op: operation.op, assetId: operation.asset_id || null, areaId: operation.area_id || null,
            actor: operation.actor || null, cause: operation.cause || null,
            threadStatus: operation.thread_status || null,
        })),
        mapDiff: mapDiff(beforeMap, afterMap),
        finalMap: afterMap,
        reportApplications: applicationStamps(fx, siteId),
        pendingReportIds: pendingReportIds(fx, siteId),
        threads: structuredClone(memory.mapEvolutionThreadsBySite?.[siteId] || []),
        backlog: structuredClone((memory.mapEvolutionBacklogBySite?.[siteId] || []).slice(-3)),
        initialRequest: request || null,
    };
}

function worldTelemetry({ fx, stage, run, trace, prompts = [], settings = null }, { strict = false } = {}) {
    const job = jobMetrics(run, 'world-progression', { allowRecheck: false });
    const metrics = callMetrics(trace, stage, 'world-progression');
    const created = Array.isArray(job.output?.created) ? job.output.created : [];
    const createdReport = created.find(row => row?.book && Number.isInteger(row.uid)) || null;
    const createdReportId = createdReport ? `${createdReport.book}::${createdReport.uid}` : null;
    const persisted = job.status === 'succeeded' ? reports(fx) : [];
    const matches = createdReportId ? persisted.filter(report => report.reportId === createdReportId) : [];
    const joined = matches.length === 1 ? matches[0] : null;
    const report = joined || (!strict && job.status === 'succeeded' ? persisted.at(-1) || null : null);
    const periodLabel = job.output?.periodLabel || report?.periodLabel || null;
    const joinValid = job.status !== 'succeeded' ? null : Boolean(joined
        && (strict ? Boolean(periodLabel && joined.periodLabel === periodLabel)
            : !periodLabel || !joined.periodLabel || joined.periodLabel === periodLabel));
    const joinError = job.status !== 'succeeded' ? null : joinValid ? null
        : createdReportId ? `No unique persisted report matched ${createdReportId} at ${periodLabel}.`
            : 'World Progression output did not identify a created report.';
    const sealedRolls = job.payload?.worldDrift?.rolls || null;
    const outputRolls = job.output?.worldDrift?.rolls || null;
    const prompt = prompts.find(row => row.purpose === 'world-progression' && row.jobId === job.id
        && inStage(row, stage) && (row.messages?.length || 0) === 2
        && String(row.messages?.[1]?.content || '').startsWith('## DESIGNATED LOCATIONS'))
        || prompts.find(row => row.purpose === 'world-progression' && row.jobId === job.id && inStage(row, stage))
        || null;
    const tracedPrompt = trace.find(row => row.purpose === 'world-progression' && row.jobId === job.id
        && inStage(row, stage) && row.outboundBody?.messages);
    const actualSystem = String(prompt?.messages?.[0]?.content
        || tracedPrompt?.outboundBody?.messages?.[0]?.content || '');
    const expectedSystem = sealedRolls && settings && periodLabel
        ? composeWorldProgressionSystemPrompt(settings, periodLabel,
            run.promptSnapshot?.manualWorld?.instruction || '', sealedRolls) : null;
    const rollsMatch = Boolean(sealedRolls && outputRolls
        && hashStableJson(sealedRolls) === hashStableJson(outputRolls));
    const locationsMatch = Boolean(job.payload?.worldDrift?.locations && job.output?.selectedLocations
        && hashStableJson(job.payload.worldDrift.locations) === hashStableJson(job.output.selectedLocations));
    const reportLocationsMatch = Boolean(joined && hashStableJson(joined.selectedLocations || [])
        === hashStableJson(job.output?.selectedLocations || []));
    const promptMatch = expectedSystem === null ? null : actualSystem === expectedSystem;
    const authoritativeBlockCount = (actualSystem.match(/## EXTERNALLY DETERMINED WORLD DEVELOPMENTS \(AUTHORITATIVE\)/g) || []).length;
    const proseMechanicsPresent = /WORLD_DRIFT_FALLBACK|##\s*EXTERNALLY DETERMINED WORLD DEVELOPMENTS|^\s*(?:[-*]\s+)?(?:\*\*)?(?:Development|Magnitude|Domain|Origin|Raw rolls|Effective probabilities):/im
        .test(report?.content || '');
    const driftChain = {
        applicable: job.kind === 'world-progression',
        selectedJobKind: job.kind,
        missingSeal: !sealedRolls, missingOutput: !outputRolls, missingPrompt: !actualSystem,
        joinFailure: job.status === 'succeeded' && !joinValid,
        sealedPlanSha256: job.payload?.worldDrift ? hashStableJson(job.payload.worldDrift) : null,
        outputRollsSha256: outputRolls ? hashStableJson(outputRolls) : null,
        rollsMatch, locationsMatch, reportLocationsMatch, promptMatch,
        actualPromptSha256: actualSystem ? hashText(actualSystem) : null,
        expectedPromptSha256: expectedSystem ? hashText(expectedSystem) : null,
        authoritativeBlockCount,
        promptBlockPresent: authoritativeBlockCount > 0,
        proseMechanicsPresent, proseClean: !proseMechanicsPresent,
        nonContinuityRolls: (outputRolls || []).filter(roll => roll.development !== 'Continuity').length,
        passed: Boolean(sealedRolls && outputRolls && joinValid && rollsMatch && locationsMatch
            && reportLocationsMatch && promptMatch === true && authoritativeBlockCount === 1 && !proseMechanicsPresent),
        meaning: 'Sealed payload rolls = committed output rolls = exact composed authoritative prompt; report join/locations/prose are checked separately and still do not prove semantic realization.',
    };
    return {
        stage, job, ...metrics,
        firstShot: metrics.firstShot && job.status === 'succeeded' && job.attempts === 1,
        reportId: report?.reportId || null,
        reportEntryId: joined ? createdReport?.id || null : null,
        reportContentSha256: report ? hashText(report.content) : null,
        reportJoinValid: joinValid,
        reportJoinError: joinError,
        periodLabel,
        selectedLocations: job.output?.selectedLocations || report?.selectedLocations || [],
        reportContent: report?.content || '',
        driftChain,
    };
}

function compactEvolution(telemetry) {
    if (!telemetry) return null;
    const { initialRequest: _request, finalMap: _map, threads: _threads, backlog: _backlog,
        mapDiff, ...rest } = telemetry;
    void _request; void _map; void _threads; void _backlog;
    return { ...rest, mapDiff: { ...mapDiff, changes: undefined } };
}

function effectArmSummary(arm) {
    return {
        stage: arm.stage, jobStatus: arm.job.status, jobAttempts: arm.job.attempts,
        rounds: arm.rounds, attempts: arm.attempts, toolCallRounds: arm.toolCallRounds,
        firstShot: arm.firstShot, attempt1Rejection: arm.attempt1Rejection,
        strictJsonValid: arm.strictJsonValid, productionParseable: arm.productionParseable,
        parserWarning: arm.parserWarning, terminalCallId: arm.terminalCallId,
        terminalContentSha256: arm.terminalContentSha256,
        latencyMs: arm.latencyMs, promptTokens: arm.promptTokens, completionTokens: arm.completionTokens,
        deliveredReportIds: arm.deliveredReportIds, reportExcerptChars: arm.reportExcerptChars,
        selfReportedOutcomes: arm.selfReportedOutcomes, operationCounts: arm.operationCounts,
        operationCauses: arm.operationCauses,
        mapDiff: { documentChanged: arm.mapDiff.documentChanged, areasAdded: arm.mapDiff.areasAdded,
            areasRemoved: arm.mapDiff.areasRemoved, assetsAdded: arm.mapDiff.assetsAdded,
            assetsRemoved: arm.mapDiff.assetsRemoved, changedRecords: arm.mapDiff.changedRecords },
        reportApplications: arm.reportApplications, pendingReportIds: arm.pendingReportIds,
        world: arm.world ? { reportId: arm.world.reportId, periodLabel: arm.world.periodLabel,
            selectedLocations: arm.world.selectedLocations, jobStatus: arm.world.job.status,
            jobAttempts: arm.world.job.attempts, firstShot: arm.world.firstShot,
            promptTokens: arm.world.promptTokens, completionTokens: arm.world.completionTokens } : null,
        callOrder: arm.callOrder,
        durableRejections: [...(arm.worldRejections || []), ...(arm.rejections || [])].map(row => ({
            kind: row.kind, attempts: row.attempts, error: row.error,
        })),
    };
}

function makeProvider({ args, endpoint, trace, prompts, stageRef, makeLiveProvider,
    extractCorrectionExcerpt, scripted, stageForRequest = null }) {
    let callSequence = 0;
    return async function* (request) {
        const stage = stageForRequest ? stageForRequest(request, stageRef.current) : stageRef.current;
        const callId = `${stage}:call-${++callSequence}`;
        const requestMeta = { callId, runId: request.runId || null, jobId: request.jobId || null };
        prompts.push({ ...requestMeta, stage, purpose: request.purpose,
            messages: request.messages, tools: request.tools || [] });
        if (endpoint && !args['dry-run']) {
            const live = makeLiveProvider(endpoint, trace, { current: stage });
            const traceStart = trace.length;
            let completed = false;
            try {
                for await (const event of live(request)) {
                    if (event.type === 'done') completed = true;
                    yield event;
                }
            } finally {
                // The shared live provider predates pass telemetry. Annotate its
                // entries here so every progression call retains an exact join key.
                for (let index = traceStart; index < trace.length; index++) {
                    Object.assign(trace[index], requestMeta);
                }
            }
            if (!completed) {
                if (args.case === 'progression_soak_production') {
                    const error = new Error(`Provider returned no completion event for ${callId}.`);
                    error.code = 'PROVIDER_COMPLETION_MISSING';
                    throw error;
                }
                yield { type: 'done', finishReason: 'stop' };
            }
            return;
        }
        const response = await scripted(request, stage);
        const normalized = typeof response === 'string' ? { text: response } : response;
        const content = String(normalized.text || '');
        const toolCalls = normalized.toolCalls || [];
        const userText = String(request.messages?.[1]?.content || '');
        const wasCorrectionRetry = /CORRECTION PASS/i.test(userText);
        trace.push({
            ...requestMeta, stage, purpose: request.purpose,
            attemptIndex: trace.filter(entry => entry.stage === stage && entry.purpose === request.purpose).length + 1,
            latencyMs: 0, promptTokens: null, completionTokens: null, reasoningChars: 0, reasoning: '',
            content, toolCalls, wasCorrectionRetry,
            correctionExcerpt: wasCorrectionRetry ? extractCorrectionExcerpt(userText) : '',
        });
        for (const call of toolCalls) {
            yield { type: 'tool_call', id: call.id || call.name, name: call.name,
                arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {}) };
        }
        if (content) yield { type: 'delta', text: content };
        yield { type: 'done', finishReason: 'stop' };
    };
}

function inStage(row, stage) {
    return row.stage === stage || String(row.stage || '').startsWith(`${stage}:`);
}

function correctionRowsForEntries(entries) {
    const rows = [];
    let segmentStart = 0;
    for (let index = 0; index < entries.length; index++) {
        const entry = entries[index];
        if (!entry.wasCorrectionRetry) continue;
        const prior = entries.slice(segmentStart, index);
        const rejected = prior.filter(row => String(row.content || '').trim()
            && !(row.toolCalls || []).length).at(-1);
        rows.push({ callId: entry.callId || null, stage: entry.stage,
            correctionExcerpt: entry.correctionExcerpt || '', rejectedOutput: rejected?.content || '',
            rejectedToolCalls: prior.flatMap(row => row.toolCalls || []) });
        segmentStart = index;
    }
    return rows;
}

async function executeRun(fx, queued, provider, { args, trace, stage, prompts = [] }) {
    const retries = Number(args.retries);
    if (!Number.isSafeInteger(retries) || retries < 0) throw new Error('Expected nonnegative --retries.');
    const rejections = [];
    let run;
    for (let retry = 0; ; retry++) {
        const traceStart = trace.length, promptStart = prompts.length;
        try {
            await fx.runWith(provider);
        } finally {
            for (let index = traceStart; index < trace.length; index++) trace[index].durableAttempt = retry + 1;
            for (let index = promptStart; index < prompts.length; index++) prompts[index].durableAttempt = retry + 1;
        }
        run = fx.state.getGenerationRun(queued.runId);
        for (const job of run.jobs) {
            if (!['waiting_retry', 'failed'].includes(job.status)) continue;
            const key = `${job.id}:${job.attempts}`;
            if (rejections.some(row => row.key === key)) continue;
            const purpose = job.kind === 'world-progression-recheck' ? 'world-progression' : job.kind;
            const jobCalls = trace.filter(row => row.jobId === job.id && row.purpose === purpose);
            const stageCalls = trace.filter(row => inStage(row, stage) && row.purpose === purpose);
            const hasAttemptMetadata = [...jobCalls, ...stageCalls].some(row => row.durableAttempt != null);
            const eligibleJobCalls = hasAttemptMetadata
                ? jobCalls.filter(row => row.durableAttempt === job.attempts) : jobCalls;
            const eligibleStageCalls = hasAttemptMetadata
                ? stageCalls.filter(row => row.durableAttempt === job.attempts) : stageCalls;
            const rejected = eligibleJobCalls.at(-1) || eligibleStageCalls.at(-1);
            const attribution = eligibleJobCalls.length
                ? (hasAttemptMetadata ? 'exact-job-attempt-terminal-call' : 'exact-job-terminal-call')
                : eligibleStageCalls.length
                    ? (hasAttemptMetadata ? 'exact-stage-attempt-fallback' : 'legacy-stage-fallback')
                    : 'unattributed';
            const row = { key, kind: job.kind, jobId: job.id, runId: job.runId || null,
                attempts: job.attempts, durableAttempt: rejected?.durableAttempt || job.attempts,
                status: job.status, error: job.error,
                rejectedCallId: rejected?.callId || null, rejectedStage: rejected?.stage || null,
                attribution,
                rejectedOutput: rejected?.content || '', rejectedToolCalls: rejected?.toolCalls || [] };
            rejections.push(row);
            console.log(JSON.stringify({ stage, durableRejection: row }));
        }
        const waiting = run.jobs.find(job => job.status === 'waiting_retry');
        if (!waiting || retry >= retries) break;
        await wait(Math.max(0, Number(waiting.nextAttemptAt || 0) - Date.now()));
    }
    const corrections = trace.filter(row => inStage(row, stage) && row.wasCorrectionRetry);
    if (prompts.length && corrections.length) {
        const jobKeys = new Set(corrections.map(row => `${row.runId || ''}:${row.jobId || ''}`));
        for (const key of jobKeys) {
            const [runId, jobId] = key.split(':');
            const { groups } = passGroupsForJob(prompts, trace, runId, jobId);
            for (const group of groups) {
                for (const row of correctionRowsForEntries(group.trace)) {
                    console.log(JSON.stringify({ stage: row.stage, callId: row.callId,
                        attempt1Rejection: row.correctionExcerpt, correctionExcerpt: row.correctionExcerpt,
                        rejectedOutput: row.rejectedOutput, rejectedToolCalls: row.rejectedToolCalls }));
                }
            }
        }
    } else {
        const stages = new Set(corrections.map(row => row.stage));
        for (const correctionStage of stages) {
            const entries = trace.filter(row => row.stage === correctionStage && row.purpose === 'map-evolution');
            for (const row of correctionRowsForEntries(entries)) {
                console.log(JSON.stringify({ stage: row.stage, callId: row.callId,
                    attempt1Rejection: row.correctionExcerpt, correctionExcerpt: row.correctionExcerpt,
                    rejectedOutput: row.rejectedOutput, rejectedToolCalls: row.rejectedToolCalls }));
            }
        }
    }
    return { run, rejections };
}

function noopReview() {
    return { toolCalls: [{ id: 'progression-noop-review', name: 'commit',
        arguments: JSON.stringify({ location_fields: [] }) }] };
}

function reportText(tick) {
    return `## Cindermouth March\nScripted regional pressure ${tick}: food grows scarce along the march.\n\n## Goblin Stronghold\nScripted pressure ${tick}: food stores fail and the raiders argue over a granary raid.\n\n## Wider Currents\nHunger moves through the march.`;
}

function noopTransaction(request, explicit = true) {
    return JSON.stringify({ noop: true, ...(explicit ? { report_outcomes: reportIds(request).map(reportId => ({
        report_id: reportId, status: 'considered',
    })) } : {}) });
}

async function runAutomatic({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt, assert, GenerationCoordinator }) {
    const fx = createFixture({ observer: true });
    const trace = [], prompts = [], stageRef = { current: 'automatic-turn' };
    configureFixture(fx, 'automatic');
    fx.setField('global-config', 'routerEnabled', true, 'automatic-router');
    fx.setField('global-config', 'worldProgressionIntervalHours', 24, 'automatic-wp-interval');
    fx.setField('global-config', 'mapEvolutionIntervalHours', 24, 'automatic-me-interval');
    fx.setField('campaign-config', 'routerCampaignPrefix', 'Campaign', 'automatic-prefix');
    fx.setField('scheduler', 'worldProgressionLastFiredPeriodLabel', 'Day 1, 08:00', 'automatic-wp-last');
    fx.setField('scheduler', 'worldProgressionLastFiredAtMinutes', 480, 'automatic-wp-minutes');
    fx.setField('scheduler', 'mapEvolutionLastFiredBySite', { [fx.strongholdId]: 'Day 1, 08:00' }, 'automatic-me-last');
    fx.setField('scheduler', 'mapEvolutionTickScope', 'selected', 'automatic-scope');
    fx.setField('scheduler', 'mapEvolutionTickCount', 1, 'automatic-count');
    fx.setField('scheduler', 'mapEvolutionTickRandomize', false, 'automatic-randomize');
    fx.setField('map', 'mapEvolutionSelectedSiteIds', [fx.strongholdId], 'automatic-sites');
    fx.setTime(1920, 'automatic-time');
    const provider = makeProvider({ args, endpoint: null, trace, prompts, stageRef, makeLiveProvider,
        extractCorrectionExcerpt, scripted: request => {
            if (request.purpose === 'world-progression') return reportText(1);
            if (request.purpose === 'map-evolution') {
                const ids = reportIds(request);
                return JSON.stringify({ operation_id: 'automatic-report-map', operations: [{
                    op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders',
                    detail: 'Food is short; the raiders argue over a risky granary raid.',
                    cause: 'The World Report pressure becomes local action.', thread_status: 'open',
                }], report_outcomes: ids.map(reportId => ({ report_id: reportId, status: 'materialized' })) });
            }
            if (request.purpose === 'lorebook-agent') return noopReview();
            throw new Error(`Unexpected automatic request ${request.purpose}`);
        } });
    try {
        const queued = queueAutomaticTurn(fx, 'automatic-turn', GenerationCoordinator);
        const beforeMap = structuredClone(fx.lore.getMap(fx.strongholdId).document);
        const { run, rejections } = await executeRun(fx, queued, provider,
            { args, trace, stage: stageRef.current, prompts });
        const evolution = evolutionTelemetry({ fx, siteId: fx.strongholdId, stage: stageRef.current,
            run, trace, prompts, beforeMap });
        const world = worldTelemetry({ fx, stage: stageRef.current, run, trace }, { strict: true });
        const order = trace.filter(entry => entry.stage === stageRef.current).map(entry => entry.purpose);
        assert(run.status === 'finalized', `Automatic turn did not finalize: ${JSON.stringify(run.jobs)}`);
        assert(world.job.kind === 'world-progression' && world.job.status === 'succeeded'
            && Number(world.job.attempts) >= 1 && world.job.output?.ok === true,
        `Automatic World Progression job did not commit: ${JSON.stringify(world.job)}`);
        assert(world.reportId && world.reportJoinValid === true,
            `Automatic World Progression report identity was not joined: ${JSON.stringify(world)}`);
        assert(order.indexOf('world-progression') >= 0 && order.indexOf('map-evolution') > order.indexOf('world-progression'),
            `Automatic coordinator order was ${order}.`);
        assert(JSON.stringify(evolution.deliveredReportIds) === JSON.stringify([world.reportId]),
            `Automatic Map Evolution did not receive the same-turn report: ${evolution.deliveredReportIds}.`);
        assert(evolution.reportApplications[world.reportId]?.status === 'materialized', 'Automatic report outcome was not stamped.');
        assert(evolution.pendingReportIds.length === 0, 'Automatic materialized report remained pending.');
        assert(evolution.mapDiff.documentChanged, 'Automatic scripted materialization did not change the map.');
        return { name: 'progression_automatic', suite: 'progression-mechanical', passed: true,
            order, world, evolution: compactEvolution(evolution), rejections, trace, prompts,
            consoleSummary: { name: 'progression_automatic', passed: true, order,
                delivered: evolution.deliveredReportIds, generated: world.reportId,
                worldJob: { kind: world.job.kind, status: world.job.status, attempts: world.job.attempts },
                reportJoinValid: world.reportJoinValid,
                outcome: evolution.reportApplications[world.reportId],
                mapChanged: evolution.mapDiff.documentChanged } };
    } finally {
        fx.cleanup();
    }
}

async function runDelivery({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt, assert }) {
    const fx = createFixture({ observer: true });
    const trace = [], prompts = [], ticks = [], stageRef = { current: '' }, worldAttempts = {};
    configureFixture(fx, 'delivery');
    const provider = makeProvider({ args, endpoint: null, trace, prompts, stageRef, makeLiveProvider,
        extractCorrectionExcerpt, scripted: (request, stage) => {
            if (request.purpose === 'world-progression') {
                const attempt = (worldAttempts[stage] || 0) + 1;
                worldAttempts[stage] = attempt;
                if (stage === 'delivery-t2' && attempt === 1) return '[MAP]rejected report[/MAP]';
                return reportText(Number(stage.slice(-1)));
            }
            if (request.purpose === 'map-evolution') return noopTransaction(request);
            if (request.purpose === 'lorebook-agent') return noopReview();
            throw new Error(`Unexpected delivery request ${request.purpose}`);
        } });
    try {
        const generated = [];
        for (let tick = 1; tick <= 3; tick++) {
            const stage = `delivery-t${tick}`;
            stageRef.current = stage;
            const trackerRevision = fx.state.getComponent('campaign', fx.chat.chatId, 'tracker').revision;
            const queued = queueSimulation(fx, fx.strongholdId, stage, { worldReport: true });
            const beforeMap = structuredClone(fx.lore.getMap(fx.strongholdId).document);
            const { run, rejections } = await executeRun(fx, queued, provider, { args, trace, stage });
            const evolution = evolutionTelemetry({ fx, siteId: fx.strongholdId, stage, run, trace, prompts, beforeMap });
            const world = worldTelemetry({ fx, stage, run, trace });
            const order = trace.filter(entry => entry.stage === stage).map(entry => entry.purpose);
            const trackerRevisionDelta = fx.state.getComponent('campaign', fx.chat.chatId, 'tracker').revision - trackerRevision;
            const mapEvolutionCalls = order.filter(purpose => purpose === 'map-evolution').length;
            const worldProgressionCalls = order.filter(purpose => purpose === 'world-progression').length;
            const row = { tick, order, evolution: compactEvolution(evolution), world,
                generatedReportId: world.reportId, rejections, trackerRevisionDelta,
                mapEvolutionCalls, worldProgressionCalls };
            ticks.push(row);
            generated.push(world.reportId);
            assert(run.status === 'finalized', `${stage} did not finalize: ${JSON.stringify(run.jobs)}`);
            assert(trackerRevisionDelta === 1, `${stage} advanced the tracker ${trackerRevisionDelta} times.`);
            assert(mapEvolutionCalls === 1, `${stage} replayed Map Evolution ${mapEvolutionCalls} times.`);
            if (tick === 2) {
                assert(world.job.attempts === 2 && worldProgressionCalls === 2, 'Injected World Progression retry did not recover exactly once.');
                assert(evolution.job.attempts === 1, 'World Progression retry replayed the Map Evolution job.');
                assert(rejections.some(row => row.error?.code === 'WORLD_PROGRESSION_INVALID_REPORT'),
                    'The exact first World Progression rejection was not retained.');
            }
            assert(order.indexOf('map-evolution') < order.indexOf('world-progression'), `${stage} ran World Progression before Map Evolution.`);
            assert(world.selectedLocations.includes('Goblin Stronghold'), `${stage} selected ${world.selectedLocations}.`);
            assert(!evolution.deliveredReportIds.includes(world.reportId), `${stage} consumed its own same-tick report.`);
            assert(JSON.stringify(evolution.deliveredReportIds) === JSON.stringify(tick === 1 ? [] : [generated[tick - 2]]),
                `${stage} delivered ${evolution.deliveredReportIds}; expected only the previous report.`);
            assert(JSON.stringify(evolution.pendingReportIds) === JSON.stringify([world.reportId]),
                `${stage} left pending ${evolution.pendingReportIds}; expected only the new report.`);
            assert(!evolution.mapDiff.documentChanged, `${stage} changed the map despite a noop.`);
        }
        assert(new Set(generated).size === 3, 'World Progression reused a report identity.');
        return { name: 'progression_delivery', suite: 'progression-mechanical', passed: true,
            sameTickDeliveries: ticks.filter(row => row.evolution.deliveredReportIds.includes(row.generatedReportId)).length,
            ticks, trace, prompts,
            consoleSummary: { name: 'progression_delivery', passed: true, sameTickDeliveries: 0,
                ticks: ticks.map(row => ({ tick: row.tick, order: row.order,
                    delivered: row.evolution.deliveredReportIds, generated: row.generatedReportId,
                    pendingAfter: row.evolution.pendingReportIds,
                    trackerRevisionDelta: row.trackerRevisionDelta,
                    mapEvolutionCalls: row.mapEvolutionCalls, worldProgressionCalls: row.worldProgressionCalls,
                    worldJobAttempts: row.world.job.attempts,
                    retryRejections: row.rejections.map(rejection => rejection.error) })) } };
    } finally {
        fx.cleanup();
    }
}

async function runNoopRetention({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt, assert }) {
    const fx = createFixture({ observer: true });
    const trace = [], prompts = [], stages = [], stageRef = { current: '' };
    configureFixture(fx, 'noop-retention');
    const provider = makeProvider({ args, endpoint: null, trace, prompts, stageRef, makeLiveProvider,
        extractCorrectionExcerpt, scripted: (request, stage) => {
            if (request.purpose === 'world-progression') return reportText(1);
            if (request.purpose === 'map-evolution') return noopTransaction(request, stage === 'retention-t3');
            if (request.purpose === 'lorebook-agent') return noopReview();
            throw new Error(`Unexpected retention request ${request.purpose}`);
        } });
    try {
        let reportId = null;
        for (let tick = 1; tick <= 3; tick++) {
            const stage = `retention-t${tick}`;
            stageRef.current = stage;
            const queued = queueSimulation(fx, fx.strongholdId, stage, { worldReport: tick === 1 });
            const beforeMap = structuredClone(fx.lore.getMap(fx.strongholdId).document);
            const { run, rejections } = await executeRun(fx, queued, provider, { args, trace, stage });
            const evolution = evolutionTelemetry({ fx, siteId: fx.strongholdId, stage, run, trace, prompts, beforeMap });
            if (tick === 1) reportId = worldTelemetry({ fx, stage, run, trace }).reportId;
            stages.push({ tick, evolution: compactEvolution(evolution), rejections });
            assert(run.status === 'finalized', `${stage} did not finalize.`);
            if (tick > 1) assert(JSON.stringify(evolution.deliveredReportIds) === JSON.stringify([reportId]),
                `${stage} did not receive the retained report.`);
            if (tick === 2) {
                assert(Object.keys(evolution.reportApplications).length === 0, 'Bare noop consumed report pressure.');
                assert(JSON.stringify(evolution.pendingReportIds) === JSON.stringify([reportId]), 'Bare noop did not leave the report pending.');
            }
            if (tick === 3) {
                assert(evolution.reportApplications[reportId]?.status === 'considered', 'Explicit outcome was not stamped.');
                assert(evolution.pendingReportIds.length === 0, 'Explicitly considered report remained pending.');
            }
            assert(!evolution.mapDiff.documentChanged, `${stage} changed the map despite a noop.`);
        }
        return { name: 'progression_noop_retention', suite: 'progression-mechanical', passed: true,
            reportId, stages, trace, prompts,
            consoleSummary: { name: 'progression_noop_retention', passed: true, reportId,
                deliveries: stages.map(row => row.evolution.deliveredReportIds),
                pendingAfter: stages.map(row => row.evolution.pendingReportIds) } };
    } finally {
        fx.cleanup();
    }
}

async function runNoopMaterialized({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt, assert }) {
    const fx = createFixture({ observer: true });
    const trace = [], prompts = [], stageRef = { current: '' };
    configureFixture(fx, 'noop-materialized');
    const provider = makeProvider({ args, endpoint: null, trace, prompts, stageRef, makeLiveProvider,
        extractCorrectionExcerpt, scripted: (request, stage) => {
            if (request.purpose === 'world-progression') return reportText(1);
            if (request.purpose === 'map-evolution' && stage === 'materialized-noop-t2') {
                return JSON.stringify({ noop: true, report_outcomes: reportIds(request).map(reportId => ({
                    report_id: reportId, status: 'materialized' })) });
            }
            if (request.purpose === 'map-evolution') return noopTransaction(request, false);
            if (request.purpose === 'lorebook-agent') return noopReview();
            throw new Error(`Unexpected materialized-noop request ${request.purpose}`);
        } });
    try {
        stageRef.current = 'materialized-noop-t1';
        const firstQueue = queueSimulation(fx, fx.strongholdId, 'materialized-noop-t1', { worldReport: true });
        const first = await executeRun(fx, firstQueue, provider,
            { args, trace, stage: stageRef.current, prompts });
        const world = worldTelemetry({ fx, stage: stageRef.current, run: first.run, trace }, { strict: true });
        const reportId = world.reportId;
        assert(first.run.status === 'finalized' && reportId && world.reportJoinValid === true,
            'The negative case did not create a joined World Report.');
        const beforeMap = structuredClone(fx.lore.getMap(fx.strongholdId).document);
        stageRef.current = 'materialized-noop-t2';
        const secondQueue = queueSimulation(fx, fx.strongholdId, 'materialized-noop-t2', { worldReport: false });
        const second = await executeRun(fx, secondQueue, provider,
            { args, trace, stage: stageRef.current, prompts });
        const evolution = evolutionTelemetry({ fx, siteId: fx.strongholdId, stage: stageRef.current,
            run: second.run, trace, prompts, beforeMap });
        assert(second.run.status === 'finalized', 'The materialized noop run did not finalize.');
        assert(JSON.stringify(evolution.deliveredReportIds) === JSON.stringify([reportId]),
            'The materialized noop did not receive the retained report.');
        assert(evolution.reportApplications[reportId]?.status === 'materialized',
            'The materialized noop did not receive its model-supplied stamp.');
        assert(evolution.pendingReportIds.length === 0, 'The materialized noop left the report pending.');
        assert(!evolution.mapDiff.documentChanged, 'The materialized noop changed the map.');
        return { name: 'progression_noop_materialized', suite: 'progression-mechanical', passed: true,
            reportId, world, evolution: compactEvolution(evolution), rejections: second.rejections,
            trace, prompts, noopMaterializedStampWithoutMapChange: true,
            consoleSummary: { name: 'progression_noop_materialized', passed: true, reportId,
                delivered: evolution.deliveredReportIds,
                stamp: evolution.reportApplications[reportId],
                mapChanged: evolution.mapDiff.documentChanged,
                meaning: 'A materialized stamp is not independent proof of map realization.' } };
    } finally {
        fx.cleanup();
    }
}

async function runRestraint({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt, assert }) {
    const fx = createFixture({ observer: true });
    const trace = [], prompts = [], stages = [], stageRef = { current: '' }, attempts = {};
    configureFixture(fx, 'restraint');
    fx.lore.replaceBook('Pressure records', { entries: { 0: { uid: 0, comment: 'Rationing', key: [],
        content: '## Millbrook Village\nThe village introduces rationing.',
        extensions: { rpgCategory: 'WORLD', [WORLD_REPORT_METADATA_KEY]: {
            reportId: 'unrelated-pressure', periodLabel: 'Day 1, 08:00', selectedLocations: ['Millbrook Village'],
        } } } } }, { scopeId: fx.chat.chatId });
    const provider = makeProvider({ args, endpoint: null, trace, prompts, stageRef, makeLiveProvider,
        extractCorrectionExcerpt, scripted: (request, stage) => {
            if (request.purpose === 'map-evolution') {
                const attempt = (attempts[stage] || 0) + 1;
                attempts[stage] = attempt;
                if (stage === 'restraint-targeted' && attempt === 1) return JSON.stringify({
                    operation_id: 'restraint-invalid', operations: [{ op: 'SET_ASSET', asset_id: 'missing-asset',
                        evidence: 'EVOLVED', cause: 'Inject an exact-ID validation rejection.' }],
                    report_outcomes: [{ report_id: 'unrelated-pressure', status: 'considered' }],
                });
                if (stage === 'restraint-targeted') return JSON.stringify({ noop: true,
                    report_outcomes: [{ report_id: 'unrelated-pressure', status: 'considered' }] });
                return noopTransaction(request);
            }
            if (request.purpose === 'lorebook-agent') return noopReview();
            throw new Error(`Unexpected restraint request ${request.purpose}`);
        } });
    try {
        for (const [stage, siteId, expected] of [['restraint-unrelated', fx.strongholdId, []],
            ['restraint-targeted', fx.villageId, ['unrelated-pressure']]]) {
            stageRef.current = stage;
            const queued = queueSimulation(fx, siteId, stage);
            const beforeMap = structuredClone(fx.lore.getMap(siteId).document);
            const { run, rejections } = await executeRun(fx, queued, provider, { args, trace, stage });
            const evolution = evolutionTelemetry({ fx, siteId, stage, run, trace, prompts, beforeMap });
            stages.push({ stage, siteId, evolution: compactEvolution(evolution), rejections });
            assert(run.status === 'finalized', `${stage} did not finalize.`);
            assert(JSON.stringify(evolution.deliveredReportIds) === JSON.stringify(expected),
                `${stage} delivered ${evolution.deliveredReportIds}; expected ${expected}.`);
            if (stage === 'restraint-targeted') {
                assert(evolution.attempts === 2 && evolution.attempt1Rejection.includes('ASSET_NOT_FOUND'),
                    'Targeted control did not retain the exact first correction.');
            }
            assert(!evolution.mapDiff.documentChanged, `${stage} changed the map despite a noop.`);
        }
        assert(Object.keys(applicationStamps(fx, fx.strongholdId)).length === 0, 'Unrelated report leaked into Stronghold stamps.');
        assert(applicationStamps(fx, fx.villageId)['unrelated-pressure']?.status === 'considered', 'Targeted positive control was not stamped.');
        return { name: 'progression_restraint', suite: 'progression-mechanical', passed: true,
            stages, trace, prompts,
            consoleSummary: { name: 'progression_restraint', passed: true,
                deliveries: Object.fromEntries(stages.map(row => [row.stage, row.evolution.deliveredReportIds])),
                targetedAttempts: stages[1].evolution.attempts,
                targetedFirstRejection: stages[1].evolution.attempt1Rejection.slice(0, 240) } };
    } finally {
        fx.cleanup();
    }
}

function effectAggregate(runs) {
    const rate = (rows, predicate) => rows.length ? rows.filter(predicate).length / rows.length : 0;
    const sumNullable = (rows, key) => {
        const values = rows.map(row => row[key]).filter(value => Number.isFinite(value));
        return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
    };
    const controls = runs.map(row => row.control), treatments = runs.map(row => row.treatment);
    return {
        pairs: runs.length,
        isolatedPromptPairs: runs.filter(row => row.comparison.normalizedUserPromptsEqual
            && row.comparison.normalizedCompleteRequestsEqual && row.comparison.initialToolsEqual
            && row.comparison.systemPromptsEqual).length,
        treatmentDeliveryRate: rate(treatments, row => row.deliveredReportIds.length === 1),
        controlLeakageRate: rate(controls, row => row.deliveredReportIds.length > 0),
        firstShotRate: {
            control: rate(controls, row => row.firstShot), treatment: rate(treatments, row => row.firstShot),
        },
        changedRate: {
            control: rate(controls, row => row.job.output?.changed === true),
            treatment: rate(treatments, row => row.job.output?.changed === true),
        },
        materializedStampRate: {
            control: rate(controls, row => row.selfReportedOutcomes.some(outcome => outcome.status === 'materialized')),
            treatment: rate(treatments, row => row.selfReportedOutcomes.some(outcome => outcome.status === 'materialized')),
        },
        selfReportedMaterializedRate: {
            control: rate(controls, row => row.selfReportedOutcomes.some(outcome => outcome.status === 'materialized')),
            treatment: rate(treatments, row => row.selfReportedOutcomes.some(outcome => outcome.status === 'materialized')),
        },
        committedMaterializedStampRate: {
            control: rate(controls, row => Object.values(row.reportApplications || {})
                .some(stamp => stamp?.status === 'materialized')),
            treatment: rate(treatments, row => Object.values(row.reportApplications || {})
                .some(stamp => stamp?.status === 'materialized')),
        },
        materializedStampRateDefinition: 'Legacy materializedStampRate is model-self-reported; committedMaterializedStampRate reads application stamps. Neither proves causation or a map diff.',
        differentFinalMaps: runs.filter(row => !row.comparison.finalMapsEqual).length,
        identityInsensitiveDifferentFinalMaps: runs.filter(row => !row.comparison.identityInsensitiveFinalMapsEqual).length,
        promptTokens: { control: sumNullable(controls, 'promptTokens'), treatment: sumNullable(treatments, 'promptTokens') },
        completionTokens: { control: sumNullable(controls, 'completionTokens'), treatment: sumNullable(treatments, 'completionTokens') },
        note: 'Delivery and committed differences are telemetry, not proof that a report caused a particular operation. Review operation causes and raw outputs.',
    };
}

async function runEffect({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt, assert }, endpoint) {
    const runCount = Number(args.runs || 1);
    if (!Number.isSafeInteger(runCount) || runCount < 1) throw new Error('Expected positive --runs.');
    const runs = [];
    for (let runIndex = 0; runIndex < runCount; runIndex++) {
        const arms = {};
        const order = runIndex % 2 ? ['treatment', 'control'] : ['control', 'treatment'];
        for (const arm of order) {
            const fx = createFixture({ observer: true });
            const trace = [], prompts = [], stageRef = { current: '' };
            const prefix = `effect-${runIndex + 1}-${arm}`;
            configureFixture(fx, prefix);
            const provider = makeProvider({ args, endpoint, trace, prompts, stageRef, makeLiveProvider,
                extractCorrectionExcerpt, scripted: request => {
                    if (request.purpose === 'world-progression') return reportText(runIndex + 1);
                    if (request.purpose === 'map-evolution') {
                        const ids = reportIds(request);
                        return JSON.stringify({ operation_id: `${prefix}-map`, operations: [{
                            op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders',
                            detail: 'Food is short; the raiders argue over a risky granary raid.',
                            cause: 'Hunger forces a decision.', thread_status: 'open',
                        }], ...(ids.length ? { report_outcomes: ids.map(reportId => ({ report_id: reportId, status: 'materialized' })) } : {}) });
                    }
                    if (request.purpose === 'lorebook-agent') return noopReview();
                    throw new Error(`Unexpected effect request ${request.purpose}`);
                } });
            try {
                let world = null, worldRejections = [];
                if (arm === 'treatment') {
                    const worldStage = `${prefix}-wp`;
                    stageRef.current = worldStage;
                    const queued = queueWorld(fx, worldStage, { instruction:
                        'The goblin raiders face a food shortage and argue over whether to raid the Millbrook Village granary.' });
                    const executed = await executeRun(fx, queued, provider, { args, trace, stage: worldStage });
                    world = worldTelemetry({ fx, stage: worldStage, run: executed.run, trace }, { strict: true });
                    worldRejections = executed.rejections;
                    assert(executed.run.status === 'finalized' && world.job.status === 'succeeded',
                        `${worldStage} failed: ${JSON.stringify(world.job)}`);
                    assert(world.selectedLocations.includes('Goblin Stronghold'),
                        `${worldStage} selected ${world.selectedLocations}.`);
                }
                const evolutionStage = `${prefix}-me`;
                stageRef.current = evolutionStage;
                const queued = queueSimulation(fx, fx.strongholdId, evolutionStage);
                const beforeMap = structuredClone(fx.lore.getMap(fx.strongholdId).document);
                const { run, rejections } = await executeRun(fx, queued, provider, { args, trace, stage: evolutionStage });
                const evolution = evolutionTelemetry({ fx, siteId: fx.strongholdId, stage: evolutionStage,
                    run, trace, prompts, beforeMap });
                arms[arm] = { ...evolution, world, worldRejections, rejections, trace, prompts,
                    callOrder: trace.map(entry => ({ stage: entry.stage, purpose: entry.purpose })),
                    jobStatus: run.jobs.map(job => ({ kind: job.kind, status: job.status, attempts: job.attempts })) };
            } finally {
                fx.cleanup();
            }
        }
        const controlRequest = arms.control.initialRequest, treatmentRequest = arms.treatment.initialRequest;
        const normalizedControl = normalizedPrompt(controlRequest), normalizedTreatment = normalizedPrompt(treatmentRequest);
        const normalizedBody = request => JSON.stringify({ messages: (request?.messages || []).map((message, index) =>
            index === 1 ? { ...message, content: normalizedPrompt(request) } : message), tools: request?.tools || [] });
        const comparison = {
            systemPromptsEqual: String(controlRequest?.messages?.[0]?.content || '')
                === String(treatmentRequest?.messages?.[0]?.content || ''),
            normalizedUserPromptsEqual: normalizedControl === normalizedTreatment,
            normalizedCompleteRequestsEqual: normalizedBody(controlRequest) === normalizedBody(treatmentRequest),
            initialToolsEqual: JSON.stringify(controlRequest?.tools || []) === JSON.stringify(treatmentRequest?.tools || []),
            promptDifference: normalizedControl === normalizedTreatment ? null
                : firstDifference(normalizedControl, normalizedTreatment),
            finalMapsEqual: JSON.stringify(arms.control.finalMap) === JSON.stringify(arms.treatment.finalMap),
            identityInsensitiveFinalMapsEqual: JSON.stringify(canonicalMapDocument(arms.control.finalMap))
                === JSON.stringify(canonicalMapDocument(arms.treatment.finalMap)),
            controlReportIds: arms.control.deliveredReportIds,
            treatmentReportIds: arms.treatment.deliveredReportIds,
        };
        const allJobsSucceeded = [arms.control, arms.treatment].every(arm =>
            arm.jobStatus.length > 0 && arm.jobStatus.every(job => job.status === 'succeeded'));
        comparison.allJobsSucceeded = allJobsSucceeded;
        const pairPassed = allJobsSucceeded
            && arms.control.deliveredReportIds.length === 0 && arms.treatment.deliveredReportIds.length === 1
            && comparison.systemPromptsEqual && comparison.normalizedUserPromptsEqual
            && comparison.normalizedCompleteRequestsEqual && comparison.initialToolsEqual
            && arms.treatment.world?.reportJoinValid === true;
        runs.push({ run: runIndex + 1, order, passed: pairPassed, comparison,
            control: arms.control, treatment: arms.treatment });
    }
    const aggregate = effectAggregate(runs);
    const passed = runs.every(row => row.passed);
    return { name: 'progression_effect', suite: 'progression', dryRun: Boolean(args['dry-run']),
        model: endpoint?.model || null, passed, aggregate, runs,
        consoleSummary: { name: 'progression_effect', dryRun: Boolean(args['dry-run']),
            model: endpoint?.model || null, passed, aggregate,
            pairs: runs.map(row => ({ run: row.run, order: row.order, comparison: row.comparison,
                control: effectArmSummary(row.control), treatment: effectArmSummary(row.treatment) })) } };
}

function hashText(value) {
    return createHash('sha256').update(String(value ?? '')).digest('hex');
}

function hashJson(value) {
    return hashText(JSON.stringify(value));
}

/** Stable JSON for certificates: sorted object keys, ordered arrays, explicit undefined. */
function stableSerialize(value) {
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'number' && !Number.isFinite(value)) return `number:${String(value)}`;
    if (typeof value === 'bigint') return `bigint:${String(value)}`;
    if (Array.isArray(value)) return `[${value.map(item => stableSerialize(item)).join(',')}]`;
    if (typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key =>
            `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function hashStableJson(value) {
    return hashText(stableSerialize(value));
}

function canonicalMapDocument(document) {
    const counts = new Map();
    const visit = (value, parent = null) => {
        if (Array.isArray(value)) return value.map(item => visit(item, parent));
        if (!value || typeof value !== 'object') return value;
        const output = {};
        const identityBase = String(value.asset_id || value.id || value.name
            || parent?.asset_id || parent?.id || parent?.name || 'entity');
        const stableBase = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(identityBase) ? 'entity' : identityBase;
        for (const key of Object.keys(value).sort()) {
            if (['entity_id', 'entityId'].includes(key) && typeof value[key] === 'string') {
                const index = counts.get(stableBase) || 0;
                counts.set(stableBase, index + 1);
                output[key] = `<identity-insensitive:${stableBase}:${index}>`;
            } else {
                output[key] = visit(value[key], value);
            }
        }
        return output;
    };
    return visit(document);
}

function mapHashes(fx, siteIds) {
    return Object.fromEntries(siteIds.map(siteId => [siteId, hashJson(fx.lore.getMap(siteId).document)]));
}

function identityInsensitiveMapHashes(fx, siteIds) {
    return Object.fromEntries(siteIds.map(siteId => [siteId,
        hashJson(canonicalMapDocument(fx.lore.getMap(siteId).document))]));
}

const SEMANTIC_SET_ARRAY_KEYS = new Set([
    'activeRouterKeys', 'activeWorldKeys', 'keywordActivatedKeys', 'pinnedRouterKeys', 'campaignBooks',
]);

/** Project only declared fixture identities; unknown IDs and semantic timestamps remain visible. */
function semanticProjection(value, context = {}, key = '') {
    if (Array.isArray(value)) {
        const projected = value.map(item => semanticProjection(item, context, key));
        if (SEMANTIC_SET_ARRAY_KEYS.has(key)) projected.sort((left, right) =>
            stableSerialize(left).localeCompare(stableSerialize(right)));
        return projected;
    }
    if (!value || typeof value !== 'object') {
        const identity = context.identityMaps?.[key];
        if (identity?.has(value)) return identity.get(value);
        if ((key === 'profileId' || key.endsWith('ProfileId')) && context.profileHashes?.has(value)) {
            return `profile:${context.profileHashes.get(value)}`;
        }
        return value;
    }
    const output = {};
    for (const childKey of Object.keys(value).sort()) {
        const child = value[childKey];
        if (childKey === 'agentProfiles' && child && typeof child === 'object' && !Array.isArray(child)) {
            output[childKey] = Object.fromEntries(Object.entries(child).map(([agent, profile]) => [agent,
                typeof profile === 'string' ? semanticProjection(profile, context, 'profileId')
                    : profile && typeof profile === 'object' && ('provider' in profile || 'config' in profile)
                        ? providerProfileProjection(profile, context.profileHashes)
                        : semanticProjection(profile, context, agent)]));
        } else output[childKey] = semanticProjection(child, context, childKey);
    }
    return output;
}

function providerProfileProjection(profile, profileHashes = new Map()) {
    const context = { profileHashes };
    const projected = {
        name: profile?.name ?? null, provider: profile?.provider ?? null,
        config: semanticProjection(profile?.config || {}, context),
        secretRefs: semanticProjection(profile?.secretRefs || {}, context),
    };
    if (profile?.agentProfiles && typeof profile.agentProfiles === 'object') {
        projected.agentProfiles = semanticProjection(profile.agentProfiles, context, 'agentProfiles');
    }
    return projected;
}

function productionProfileHashMap(fx) {
    const profiles = fx.state.listGenerationProfiles();
    let hashes = new Map();
    // Resolve nested agent-profile references to semantic hashes, never raw random IDs.
    for (let pass = 0; pass < 3; pass++) {
        hashes = new Map(profiles.map(profile => [profile.id,
            hashStableJson(providerProfileProjection(profile, hashes))]));
    }
    return hashes;
}

function productionProviderProfileForRun(fx, run) {
    const profileHashes = productionProfileHashMap(fx);
    const baselineProjection = providerProfileProjection(fx.profile, profileHashes);
    const runProjection = providerProfileProjection(run.profile || fx.profile, profileHashes);
    const baselineSha256 = hashStableJson(baselineProjection), runSha256 = hashStableJson(runProjection);
    return {
        passed: baselineSha256 === runSha256,
        baselineSha256, runSha256, baselineProjection, runProjection,
        profileReferenceCount: profileHashes.size,
        source: 'Frozen run.profile projected against the fixture profile; envelope IDs/revisions/timestamps omitted, config/secretRefs/agentProfiles retained.',
    };
}

function baselineSnapshot(fx, siteIds) {
    const components = {};
    for (const component of Object.values(MULTIHOG_COMPONENTS)) {
        const scope = component === MULTIHOG_COMPONENTS.GLOBAL_CONFIG ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : fx.chat.chatId;
        components[component] = structuredClone(fx.state.getStoredComponent(scope, scopeId, component).value);
    }
    const scopeId = String(components[MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG].lorebookScopeId || fx.chat.chatId);
    const scope = fx.lore.getScopeState(scopeId);
    const catalog = fx.lore.catalog({ scopeId });
    const loreEntries = fx.lore.readEntries(catalog.map(row => row.id)).map(row => ({
        id: row.id, book: row.book, category: row.category, role: row.role, label: row.label,
        parentId: row.parentId, path: row.path, fields: row.fields, entry: row.entry,
        renderedCore: row.renderedCore, hasMap: row.hasMap,
    }));
    const profileHashes = productionProfileHashMap(fx);
    const providerProfile = providerProfileProjection(fx.profile, profileHashes);
    const providerProfiles = fx.state.listGenerationProfiles()
        .map(profile => providerProfileProjection(profile, profileHashes))
        .sort((left, right) => stableSerialize(left).localeCompare(stableSerialize(right)));
    const spatial = scope.value.spatial || null;
    const scopeState = { ...scope.value };
    delete scopeState.spatial;
    const identityMaps = {
        chatId: new Map([[fx.chat.chatId, 'chat:fixture']]),
        scopeId: new Map([[scopeId, 'scope:fixture'], ['current', 'scope:global']]),
        lorebookScopeId: new Map([[scopeId, 'scope:fixture']]),
        worldId: new Map([...(spatial?.worldId ? [[spatial.worldId, 'world:fixture']] : []),
            [fx.chat.chatId, 'world:fixture']]),
    };
    const context = { identityMaps, profileHashes };
    const canonical = {
        components: semanticProjection(components, context),
        globalConfig: semanticProjection(components[MULTIHOG_COMPONENTS.GLOBAL_CONFIG], context),
        campaignConfig: semanticProjection(components[MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG], context),
        trackerConfig: semanticProjection(components[MULTIHOG_COMPONENTS.TRACKER_CONFIG], context),
        tracker: semanticProjection(components[MULTIHOG_COMPONENTS.TRACKER], context),
        scheduler: semanticProjection(components[MULTIHOG_COMPONENTS.SCHEDULER], context),
        map: semanticProjection(components[MULTIHOG_COMPONENTS.MAP], context),
        visual: semanticProjection(components[MULTIHOG_COMPONENTS.VISUAL], context),
        companion: semanticProjection(components[MULTIHOG_COMPONENTS.COMPANION], context),
        loreScope: semanticProjection(scopeState, context),
        spatial: semanticProjection(spatial, context),
        loreEntries: semanticProjection(loreEntries, context),
        providerProfile: semanticProjection(providerProfile, context),
        providerProfiles: semanticProjection(providerProfiles, context),
    };
    return {
        maps: Object.fromEntries(siteIds.map(siteId => {
            const document = fx.lore.getMap(siteId).document;
            return [siteId, { sha256: hashJson(document),
                identityInsensitiveSha256: hashJson(canonicalMapDocument(document)), document }];
        })),
        trackerMemo: components[MULTIHOG_COMPONENTS.TRACKER].currentMemo,
        mapComponent: structuredClone(fx.state.getComponent('campaign', fx.chat.chatId, 'map')),
        schedulerComponent: structuredClone(fx.state.getComponent('campaign', fx.chat.chatId, 'scheduler')),
        components, scopeId, loreScope: scope.value, spatial, loreEntries, providerProfile, providerProfiles,
        canonical,
        hashes: Object.fromEntries(Object.entries(canonical).map(([key, value]) => [key, hashStableJson(value)])),
    };
}

function requestSiteRoot(request) {
    const text = String(request?.messages?.[1]?.content || '');
    return (text.match(/Exact site root: ([^\n]+)/)?.[1]
        || text.match(/Requested site: ([^\n]+)/)?.[1] || '').trim();
}

function siteRootLeaf(root) {
    return String(root || '').split(' :: ').pop().trim();
}

function siteRootResolver(fx) {
    const roots = new Map(), leaves = new Map();
    const add = (map, key, id) => {
        const normalized = String(key || '').trim();
        if (!normalized) return;
        if (map.has(normalized) && map.get(normalized) !== id) map.set(normalized, null);
        else map.set(normalized, id);
    };
    for (const site of fx.lore.listMaps({ scopeId: fx.chat.chatId })) {
        for (const alias of [site.document?.site, site.label, site.siteRoot]) add(roots, alias, site.entryId);
        add(leaves, siteRootLeaf(site.document?.site || site.label || site.siteRoot), site.entryId);
    }
    return root => {
        const normalized = String(root || '').trim();
        if (roots.has(normalized) && roots.get(normalized)) return roots.get(normalized);
        const leaf = siteRootLeaf(normalized);
        return leaves.has(leaf) && leaves.get(leaf) ? leaves.get(leaf) : null;
    };
}

function siteStageFor(fx) {
    const resolve = siteRootResolver(fx);
    return (request, base) => {
        if (request.purpose !== 'map-evolution') return base;
        const root = requestSiteRoot(request);
        if (!root) return base;
        const siteId = resolve(root);
        return siteId ? `${base}:${siteId}` : `${base}:unknown-site`;
    };
}

function requestUserText(request) {
    return String(request?.messages?.[1]?.content || '');
}

function isEnrouteRequest(request) {
    const text = requestUserText(request);
    return text.startsWith('MID-TRANSIT ENCOUNTER') || text.includes('previous en-route encounter');
}

/** Segment sequential provider calls into the executor's actual site passes. */
function passGroupsForJob(prompts, trace, runId, jobId, { durableAttempt = null } = {}) {
    const calls = prompts.filter(row => row.purpose === 'map-evolution'
        && row.runId === runId && row.jobId === jobId
        && (durableAttempt === null || Number(row.durableAttempt || 1) === durableAttempt));
    const traceByCall = new Map(trace.filter(row => row.callId).map(row => [row.callId, row]));
    const groups = [], enroute = [];
    let current = null;
    for (const prompt of calls) {
        if (isEnrouteRequest(prompt)) {
            enroute.push(prompt);
            continue;
        }
        const root = requestSiteRoot(prompt);
        if (!root) continue;
        const text = requestUserText(prompt).trim();
        const correction = /^CORRECTION PASS\b/i.test(text);
        const toolExchange = (prompt.messages?.length || 0) > 2;
        const startsPass = !correction && !toolExchange;
        const attempt = Number(prompt.durableAttempt || 1);
        const attemptChanged = current && current.durableAttempt !== attempt;
        if (startsPass || !current || attemptChanged) {
            current = { root, prompts: [], callIds: [], trace: [], startedWithCorrection: correction,
                durableAttempt: attempt };
            groups.push(current);
        }
        current.prompts.push(prompt);
        current.callIds.push(prompt.callId);
    }
    for (const group of groups) {
        group.trace = group.callIds.map(callId => traceByCall.get(callId)).filter(Boolean);
    }
    return { groups, enroute };
}

function curveballTelemetryForPass(request, result, siteId, policy) {
    const text = requestUserText(request);
    const currentLabel = text.match(/Current in-world time: ([^\n]+)/)?.[1]?.trim() || '';
    const windowEndMinutes = parseInWorldTime(currentLabel);
    const elapsedMatch = text.match(/Elapsed since Last Evolved: [^\n]*\((\d+) in-world minutes total\)/);
    const elapsedMinutes = Number(result?.elapsedMinutes ?? elapsedMatch?.[1]);
    const canEvaluate = Boolean(policy?.enabled && request?.runId && siteId
        && Number.isFinite(windowEndMinutes) && Number.isFinite(elapsedMinutes) && elapsedMinutes > 0);
    const seed = canEvaluate ? createHash('sha256')
        .update(JSON.stringify([request.runId, siteId, windowEndMinutes])).digest() : null;
    const expected = canEvaluate ? selectEvolutionCurveball(elapsedMinutes,
        seed.readUInt32BE(0) / 2 ** 32, seed.readUInt32BE(4) / 2 ** 32, policy) : null;
    const category = expected?.category || null;
    const block = text.match(/## CURVEBALL FOR THIS WINDOW — ([^\n]+)\n([\s\S]*?)(?=\n\n## DECISION FOR THIS PASS)/);
    const promptDirectionMatch = category
        ? Boolean(block && block[1] === category && block[2].startsWith(expected.direction))
        : !block;
    const executorCategory = result?.curveball || null;
    const evaluated = Boolean(expected);
    return {
        evaluated,
        outcome: !evaluated ? 'not-evaluated' : category ? 'fired' : 'missed',
        evaluationKey: request?.runId && siteId && Number.isFinite(windowEndMinutes)
            ? `${request.runId}:${siteId}:${windowEndMinutes}` : null,
        evidenceScope: 'Unique final joined site-window; independent production-selector replay joined to the authoritative backlog. Correction/tool rounds are inherited prompt copies, not new evaluations.',
        chance: expected?.chance ?? null, roll: expected?.roll ?? null,
        category, direction: expected?.direction || null,
        elapsedMinutes: Number.isFinite(elapsedMinutes) ? elapsedMinutes : null,
        windowEndMinutes: Number.isFinite(windowEndMinutes) ? windowEndMinutes : null,
        seedSha256: seed ? createHash('sha256').update(seed).digest('hex') : null,
        promptBlockPresent: Boolean(block), promptCategory: block?.[1] || null,
        promptDirectionMatch,
        executorCategory, executorMatch: executorCategory === category,
        authoritativeRequired: evaluated, authoritativeMatch: !evaluated, authoritativeRoll: null,
    };
}

function curveballPassPassed(pass) {
    const curveball = pass.curveball;
    return !curveball || (curveball.executorMatch && curveball.promptDirectionMatch
        && (!curveball.authoritativeRequired || curveball.authoritativeMatch));
}

function soakPass({ group, result, job, resolve, passIndex, stage, curveballPolicy = null }) {
    const initialRequest = group.prompts[0];
    const entries = group.trace;
    const metrics = metricsForEntries(entries);
    const transaction = transactionForEntries(entries);
    const operations = Array.isArray(transaction.operations) ? transaction.operations : [];
    const noop = isEvolutionNoop(transaction);
    const operationCounts = {};
    for (const operation of operations) operationCounts[operation.op] = (operationCounts[operation.op] || 0) + 1;
    const resolvedSiteId = resolve(group.root);
    const siteId = result?.entryId || resolvedSiteId || null;
    const rootMatch = Boolean(result && resolvedSiteId && resolvedSiteId === result.entryId);
    const joinValid = Boolean(result && rootMatch);
    const accepted = Boolean(result && job.status === 'succeeded');
    const executorAttempts = Number(result?.attempts);
    const durableAttempts = Number(job.attempts);
    const modelOperationId = transaction.operation_id || null;
    const executorOperationId = result?.operationId || null;
    const corrections = correctionRowsForEntries(entries);
    const reportExposureChannels = group.prompts.map((prompt, index) => {
        const user = requestUserText(prompt).trim();
        const channel = index === 0 ? 'initial' : /^CORRECTION PASS\b/i.test(user) ? 'correction'
            : (prompt.messages?.length || 0) > 2 ? 'tool-result' : 'subsequent';
        return { callId: prompt.callId || null, channel,
            reportIds: reportIdsAnywhere(prompt), authoritativeBlockReportIds: reportIds(prompt) };
    });
    const allChannelReportIds = [...new Set(reportExposureChannels.flatMap(row => row.reportIds))];
    const curveball = curveballPolicy
        ? curveballTelemetryForPass(initialRequest, result, siteId, curveballPolicy) : null;
    return {
        passIndex, durableAttempt: group.durableAttempt || 1,
        siteId, siteRoot: result?.siteRoot || group.root, requestedRoot: group.root, stage,
        callIds: [...group.callIds], startedWithCorrection: group.startedWithCorrection,
        job: { id: job.id, kind: job.kind, status: job.status, attempts: job.attempts, error: job.error },
        executorResult: result ? structuredClone(result) : null,
        accepted, joinValid, rootMatch, resolvedSiteId,
        telemetryComplete: entries.length === group.prompts.length,
        capturedRequests: group.prompts.length, capturedResponses: entries.length,
        ...metrics, ...parserTelemetryForEntries(entries),
        firstShot: metrics.firstShot && accepted && durableAttempts === 1 && executorAttempts === 1
            && Number(group.durableAttempt || 1) === 1,
        cleanFirstPass: metrics.cleanFirstPass && accepted && durableAttempts === 1 && executorAttempts === 1
            && Number(group.durableAttempt || 1) === 1,
        correctionRejections: corrections,
        deliveredReportIds: reportIds(initialRequest),
        allChannelReportIds, reportExposureChannels,
        curveball,
        deliveredReportBlockSha256: hashText(reportBlock(initialRequest)),
        reportExcerptChars: reportExcerptChars(initialRequest),
        selfReportedOutcomes: Array.isArray(transaction.report_outcomes) ? transaction.report_outcomes : [],
        noop, operationCounts,
        operationCauses: operations.map(operation => ({
            op: operation.op, assetId: operation.asset_id || null, areaId: operation.area_id || null,
            actor: operation.actor || null, cause: operation.cause || null,
            threadStatus: operation.thread_status || null,
        })),
        modelOperationId, executorOperationId,
        operationIdMatch: modelOperationId && executorOperationId ? modelOperationId === executorOperationId : null,
        initialRequest,
    };
}

function backlogRolls(entries) {
    return (Array.isArray(entries) ? entries : []).flatMap(entry => Array.isArray(entry?.rolls) ? entry.rolls : []);
}

function curveballRollSignature(roll) {
    return JSON.stringify([roll?.chance, roll?.roll, roll?.category || null]);
}

function joinAuthoritativeCurveballRolls(passes, beforeEntries, afterEntries) {
    const beforeCounts = {};
    for (const roll of backlogRolls(beforeEntries)) {
        const key = curveballRollSignature(roll);
        beforeCounts[key] = (beforeCounts[key] || 0) + 1;
    }
    const newRolls = [];
    for (const roll of backlogRolls(afterEntries)) {
        const key = curveballRollSignature(roll);
        if (beforeCounts[key] > 0) beforeCounts[key]--;
        else newRolls.push(roll);
    }
    for (const pass of passes) {
        const curveball = pass.curveball;
        if (!curveball?.authoritativeRequired) continue;
        const key = curveballRollSignature(curveball);
        const index = newRolls.findIndex(roll => curveballRollSignature(roll) === key);
        if (index < 0) continue;
        curveball.authoritativeRoll = structuredClone(newRolls[index]);
        curveball.authoritativeMatch = true;
        newRolls.splice(index, 1);
    }
    return { unmatchedRolls: newRolls };
}

function soakSiteDay({ fx, site, beforeMap, passes, expectedReportId, world, reportExpected = false,
    routingExpected = false, expectedReportIds = null, pendingAfterReportIds = null, beforeBacklog = [] }) {
    const afterMap = fx.lore.getMap(site.entryId).document;
    const memory = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
    const ownPasses = passes.filter(pass => pass.siteId === site.entryId);
    ownPasses.forEach((pass, index) => { pass.sitePassIndex = index; });
    const curveballJoin = joinAuthoritativeCurveballRolls(ownPasses, beforeBacklog,
        memory.mapEvolutionBacklogBySite?.[site.entryId] || []);
    const deliveredReportIds = [...new Set(ownPasses.flatMap(pass => pass.deliveredReportIds))];
    const allChannelReportIds = [...new Set(ownPasses.flatMap(pass => pass.allChannelReportIds || []))];
    const expectedIds = expectedReportIds || (expectedReportId ? [expectedReportId] : []);
    const deliveryByReport = Object.fromEntries(expectedIds.map(reportId => [reportId,
        ownPasses.filter(pass => pass.deliveredReportIds.includes(reportId)).map(pass => pass.passIndex)]));
    const deliveryPassIndices = routingExpected
        ? [...new Set(Object.values(deliveryByReport).flat())].sort((a, b) => a - b)
        : expectedReportId
            ? ownPasses.filter(pass => pass.deliveredReportIds.includes(expectedReportId)).map(pass => pass.passIndex)
            : [];
    const routingMatched = ownPasses.length > 0
        && expectedIds.every(reportId => deliveryByReport[reportId]?.length > 0)
        && deliveredReportIds.every(reportId => expectedIds.includes(reportId));
    const deliveryMatched = routingExpected ? routingMatched : reportExpected
        ? Boolean(expectedReportId && deliveryPassIndices.length)
        : ownPasses.every(pass => pass.deliveredReportIds.length === 0);
    const stamps = applicationStamps(fx, site.entryId);
    return {
        siteId: site.entryId, siteRoot: site.siteRoot, passCount: ownPasses.length, passes: ownPasses,
        mapDiffScope: 'day-site-all-executor-passes-and-arrival-processing',
        mapDiff: mapDiff(beforeMap, afterMap),
        identityInsensitiveMapDiff: mapDiff(canonicalMapDocument(beforeMap), canonicalMapDocument(afterMap)),
        finalMap: afterMap,
        deliveredReportIds, allChannelReportIds, expectedReportIds: expectedIds, deliveryByReport,
        unmatchedCurveballRolls: curveballJoin.unmatchedRolls,
        deliveryMatched, deliveryPassIndices,
        allPassDeliveryMatched: routingExpected ? routingMatched : reportExpected
            ? Boolean(expectedReportId && ownPasses.length > 0
                && ownPasses.every(pass => pass.deliveredReportIds.includes(expectedReportId)))
            : deliveryMatched,
        deliveryEvaluable: routingExpected ? ownPasses.length > 0
            : Boolean(reportExpected && expectedReportId && ownPasses.length),
        sameTickDelivery: ownPasses.some(pass => Boolean(world?.reportId
            && pass.deliveredReportIds.includes(world.reportId))),
        expectedReportStamp: expectedReportId ? stamps[expectedReportId] || null : null,
        expectedReportStamps: Object.fromEntries(expectedIds.map(reportId => [reportId, stamps[reportId] || null])),
        reportApplications: stamps,
        pendingReportIds: pendingAfterReportIds || pendingReportIds(fx, site.entryId),
        threads: structuredClone(memory.mapEvolutionThreadsBySite?.[site.entryId] || []),
        backlog: structuredClone((memory.mapEvolutionBacklogBySite?.[site.entryId] || []).slice(-3)),
    };
}

function scriptedSoak(request, stage, scenario = '', scenarioState = {}, production = false) {
    if (request.purpose === 'world-progression') {
        const tick = Number(stage.match(/-d(\d+)-/)?.[1] || 0);
        if (!production) return reportText(tick);
        const designated = requestUserText(request).match(/## DESIGNATED LOCATIONS\n([\s\S]*?)\n\n## LOCATION DOSSIERS/)?.[1] || '';
        const locations = designated.split(/\r?\n/).map(line => line.match(/^- (.+)$/)?.[1]?.trim()).filter(Boolean);
        return [...locations.map(location => `## ${location}\nScripted production pressure ${tick}: conditions change at ${location}.`),
            '## Wider Currents\nScripted production pressure moves through the wider march.'].join('\n\n');
    }
    if (request.purpose === 'map-evolution-compress') {
        const text = requestUserText(request);
        const ids = [...new Set([...text.matchAll(/^- ([a-z0-9-]+) \((?:GROUP|CREATURE|OBJECT|LOOT)/gim)]
            .map(match => match[1]))];
        return JSON.stringify({
            digests: [{ at: 'Scripted compression', summary: 'Scripted closed history remains available.' }],
            era_digests: [{ at: 'Scripted era', summary: 'Scripted era history remains available.' }],
            detail_compactions: ids.map(assetId => ({ asset_id: assetId, detail: 'Scripted compact detail.' })),
            prune_asset_ids: ids,
        });
    }
    if (request.purpose === 'map-evolution') {
        const root = siteRootLeaf(requestSiteRoot(request));
        const areaId = { 'Goblin Stronghold': 'stronghold-gate', 'Millbrook Village': 'north-gate',
            'Chapel Undercroft': 'crypt-entry' }[root];
        if (!areaId) throw new Error(`Unknown soak site root ${root}.`);
        const ids = reportIds(request);
        const day = Number(stage.match(/-d(\d+)-/)?.[1] || 0);
        const windowLabel = requestUserText(request).match(/## EVOLUTION TIME WINDOW \(AUTHORITATIVE\)[\s\S]*?Current in-world time: ([^\n]+)/)?.[1]?.trim()
            || 'direct-window';
        const windowKey = windowLabel.replace(/[^A-Za-z0-9_-]/g, '-');
        const operationId = `soak-d${day}-${root}-${windowKey}`.replace(/[^A-Za-z0-9_-]/g, '-');
        const reportOutcomes = ids.length
            ? { report_outcomes: ids.map(reportId => ({ report_id: reportId, status: 'materialized' })) } : {};
        if (scenario === 'durable-retry' && day === 1 && root === 'Millbrook Village') {
            const key = `${stage}:${root}`;
            const attempt = (scenarioState[key] || 0) + 1;
            scenarioState[key] = attempt;
            if (attempt <= 3) return 'not valid json';
        }
        if (scenario === 'multipass' && day === 1 && root === 'Goblin Stronghold') {
            return JSON.stringify({ operation_id: `${operationId}-departures`, operations: [
                { op: 'DEPART_ASSET', asset_id: 'goblin-raiders', route_id: '00000000-0000-4000-8000-000000000001',
                    to_site: 'LOC:3', travel_minutes: 60, purpose: 'Scripted first arrival wave.',
                    cause: 'Scripted first wave for multi-pass telemetry.', evidence: 'EVOLVED', thread_status: 'transformed' },
                { op: 'DEPART_ASSET', asset_id: 'residents', route_id: '00000000-0000-4000-8000-000000000001',
                    to_site: 'LOC:3', travel_minutes: 120, purpose: 'Scripted second arrival wave.',
                    cause: 'Scripted second wave for multi-pass telemetry.', evidence: 'EVOLVED', thread_status: 'transformed' },
            ], ...reportOutcomes });
        }
        const fallbackTransaction = { operation_id: operationId, operations: [{
            op: 'SET_AREA', area_id: areaId,
            geometry_append: [`Committed soak telemetry at day ${day}, ${root}, ${windowLabel}.`],
            evidence: 'EVOLVED', cause: 'Scripted long-horizon telemetry.', thread_status: 'open',
        }], ...reportOutcomes };
        if (scenario === 'trailing-outcome' && day === 1 && root === 'Goblin Stronghold' && ids.length) {
            const firstObject = JSON.stringify({ operation_id: fallbackTransaction.operation_id,
                operations: fallbackTransaction.operations });
            return `${firstObject},{"report_outcomes":${JSON.stringify(fallbackTransaction.report_outcomes)}}`;
        }
        return JSON.stringify(fallbackTransaction);
    }
    if (request.purpose === 'lorebook-agent') return noopReview();
    throw new Error(`Unexpected soak request ${request.purpose}`);
}

function aggregateSoak(pairs, daysPerArm, production = false) {
    const sumNullable = (rows, key) => {
        const values = rows.map(row => row[key]).filter(value => Number.isFinite(value));
        return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
    };
    const siteCellsForDay = day => {
        const ids = day.requestedSiteIds || (day.sites || []).map(site => site.siteId);
        return ids.map(siteId => (day.sites || []).find(site => site.siteId === siteId) || {
            siteId, siteRoot: null, passCount: 0, passes: [], deliveredReportIds: [], allChannelReportIds: [],
            unmatchedCurveballRolls: [],
            deliveryMatched: false, allPassDeliveryMatched: false, deliveryPassIndices: [],
            sameTickDelivery: false, mapDiff: { documentChanged: false },
            identityInsensitiveMapDiff: { documentChanged: false },
        });
    };
    const arms = {};
    for (const name of ['control-a', 'control-b', 'treatment']) {
        const days = pairs.flatMap(pair => pair.arms[name]?.days || []);
        const siteDays = days.flatMap(siteCellsForDay);
        const passes = days.flatMap(day => day.passes || siteCellsForDay(day).flatMap(site => site.passes || []));
        const rejections = [...days.flatMap(day => day.rejections || []),
            ...pairs.flatMap(pair => pair.arms[name]?.initialRejections || [])];
        const operationCounts = {}, outcomeStatuses = {}, rejectionCodes = {}, parserWarningCounts = {};
        for (const pass of passes) {
            if (pass.parserWarning) parserWarningCounts[pass.parserWarning] = (parserWarningCounts[pass.parserWarning] || 0) + 1;
            if (!pass.accepted) continue;
            for (const [op, count] of Object.entries(pass.operationCounts)) {
                operationCounts[op] = (operationCounts[op] || 0) + count;
            }
            for (const outcome of pass.selfReportedOutcomes) {
                outcomeStatuses[outcome.status] = (outcomeStatuses[outcome.status] || 0) + 1;
            }
        }
        for (const rejection of rejections) {
            const code = rejection.error?.code || 'UNKNOWN';
            rejectionCodes[code] = (rejectionCodes[code] || 0) + 1;
        }
        const durableRetryJobs = new Set(days.flatMap(day => day.jobStatus || [])
            .filter(job => Number(job.attempts) > 1).map(job => job.id || `${job.kind}:${job.attempts}`));
        arms[name] = {
            timeUnit: production ? 'production-8-hour-tick' : 'legacy-24-hour-tick',
            daysAttempted: production ? null : days.length,
            daysCompleted: production ? null : days.filter(day => day.contractPassed).length,
            siteDays: production ? null : siteDays.length,
            executionStepsAttempted: days.length,
            executionStepsCompleted: days.filter(day => day.contractPassed).length,
            siteExecutionSteps: siteDays.length,
            sitePasses: passes.length,
            acceptedSitePasses: passes.filter(pass => pass.accepted).length,
            coverageGaps: siteDays.filter(site => site.passCount === 0).length,
            passJoinFailures: passes.filter(pass => !pass.joinValid || !pass.telemetryComplete).length,
            firstShotSitePasses: passes.filter(pass => pass.accepted && pass.firstShot).length,
            cleanFirstPassSitePasses: passes.filter(pass => pass.accepted && pass.cleanFirstPass).length,
            correctedSitePasses: passes.filter(pass => pass.correctionRounds > 0).length,
            toolRoundSitePasses: passes.filter(pass => pass.toolCallRounds > 0).length,
            durableRetryJobs: durableRetryJobs.size,
            mapChanges: siteDays.filter(site => site.mapDiff.documentChanged).length,
            identityInsensitiveMapChanges: siteDays.filter(site => site.identityInsensitiveMapDiff.documentChanged).length,
            operationCounts, outcomeStatuses, rejectionCodes, parserWarningCounts,
            promptTokens: sumNullable(passes, 'promptTokens'),
            completionTokens: sumNullable(passes, 'completionTokens'),
            latencyMs: sumNullable(passes, 'latencyMs'),
            tokenSamples: sumNullable(passes, 'tokenSamples'),
        };
    }
    const deliveries = pairs.flatMap(pair => (pair.arms.treatment?.days || []).flatMap(day =>
        siteCellsForDay(day).map(site => ({
            pair: pair.pair, day: day.day, stage: day.stage, siteId: site.siteId,
            expected: day.expectedReportId, delivered: site.deliveredReportIds, passCount: site.passCount,
            matched: site.deliveryMatched, allPassMatched: site.allPassDeliveryMatched,
            deliveryPassIndices: site.deliveryPassIndices,
            sameTick: site.sameTickDelivery,
            sameTickPasses: site.passes.filter(pass => Boolean(day.world?.reportId
                && pass.deliveredReportIds.includes(day.world.reportId))).length,
        }))));
    const worldRows = pairs.flatMap(pair => [pair.arms.treatment?.initialWorld,
        ...(pair.arms.treatment?.days || []).map(day => day.world)].filter(row => row?.job));
    const joinedReports = worldRows.filter(row => row.reportJoinValid === true);
    const matched = deliveries.filter(row => row.matched).length;
    const evaluable = deliveries.filter(row => row.expected && row.passCount > 0).length;
    const firstDivergences = pairs.flatMap(pair => Object.entries(pair.arms).flatMap(([name, arm]) => {
        const rows = [];
        if (arm.stopped) rows.push({ pair: pair.pair, arm: name, kind: 'stopped', reason: arm.stopped });
        for (const day of arm.days || []) {
            if (!day.contractPassed) rows.push({ pair: pair.pair, arm: name, kind: 'contract', day: day.day,
                stage: day.stage, runStatus: day.runStatus, jobStatus: day.jobStatus,
                passJoinPassed: day.passJoinPassed, coveragePassed: day.coveragePassed, error: day.error || null });
            if (day.deliveryPassed === false) rows.push({ pair: pair.pair, arm: name, kind: 'delivery', day: day.day,
                stage: day.stage, expectedReportId: day.expectedReportId,
                sites: siteCellsForDay(day).filter(site => !site.deliveryMatched).map(site => ({
                    siteId: site.siteId, passCount: site.passCount, delivered: site.deliveredReportIds })) });
        }
        return rows;
    }));
    return {
        pairs: pairs.length, daysPerArm, arms,
        controlNull: pairs.map(pair => ({ pair: pair.pair, ...pair.controlNull })),
        treatmentDelivery: {
            expectedDeliveries: deliveries.length,
            evaluableDeliveries: evaluable,
            matchedDeliveries: matched,
            allPassMatchedDeliveries: deliveries.filter(row => row.allPassMatched).length,
            deliveryRate: deliveries.length ? matched / deliveries.length : null,
            evaluableDeliveryRate: evaluable ? matched / evaluable : null,
            missingExpectedReportIds: deliveries.filter(row => !row.expected).length,
            zeroPassDeliveries: deliveries.filter(row => !row.passCount).length,
            sameTickDeliveries: deliveries.filter(row => row.sameTick).length,
            sameTickPassDeliveries: deliveries.reduce((sum, row) => sum + row.sameTickPasses, 0),
            reportsGenerated: worldRows.filter(row => row.reportId).length,
            joinedReports: joinedReports.length,
            reportJoinFailures: worldRows.filter(row => row.job.status === 'succeeded'
                && row.reportJoinValid !== true).length,
            uniqueReportContentHashes: new Set(joinedReports.map(report =>
                report.reportContentSha256 || hashText(report.reportContent))).size,
        },
        firstDivergences,
    };
}

function countValues(rows, keyFor) {
    const counts = {};
    for (const row of rows) {
        const key = keyFor(row);
        if (key === null || key === undefined || key === '') continue;
        counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
}

function productionRoutingTelemetry(pairs) {
    const rows = pairs.flatMap(pair => Object.entries(pair.arms).flatMap(([arm, state]) =>
        (state.days || []).flatMap(day => (day.sites || []).map(site => ({
            pair: pair.pair, arm, day: day.day, site,
        })))));
    const expectedPairs = rows.filter(row => row.arm === 'treatment').flatMap(row =>
        (row.site.expectedReportIds || []).map(reportId => ({ ...row, reportId })));
    const matchedPairs = expectedPairs.filter(row => Boolean(row.site.deliveryByReport?.[row.reportId]?.length));
    const evaluablePairs = expectedPairs.filter(row => row.site.passCount > 0);
    const matchedEvaluablePairs = matchedPairs.filter(row => row.site.passCount > 0);
    return {
        routingChecks: rows.length,
        routingMatchedChecks: rows.filter(row => row.site.deliveryMatched).length,
        missingExpectedRows: rows.filter(row => (row.site.expectedReportIds || [])
            .some(reportId => !row.site.deliveryByReport?.[reportId]?.length)).length,
        unexpectedDeliveryRows: rows.filter(row => row.site.deliveredReportIds
            .some(reportId => !(row.site.expectedReportIds || []).includes(reportId))).length,
        unexpectedAllChannelDeliveryRows: rows.filter(row => (row.site.allChannelReportIds || [])
            .some(reportId => !(row.site.expectedReportIds || []).includes(reportId))).length,
        controlUnexpectedDeliveryRows: rows.filter(row => row.arm !== 'treatment'
            && row.site.deliveredReportIds.length > 0).length,
        controlUnexpectedAllChannelRows: rows.filter(row => row.arm !== 'treatment'
            && (row.site.allChannelReportIds || []).length > 0).length,
        sameTickDeliveries: rows.filter(row => row.site.sameTickDelivery).length,
        expectedReportSitePairs: expectedPairs.length,
        evaluableReportSitePairs: evaluablePairs.length,
        matchedReportSitePairs: matchedPairs.length,
        matchedEvaluableReportSitePairs: matchedEvaluablePairs.length,
        deliveryRate: expectedPairs.length ? matchedPairs.length / expectedPairs.length : null,
        evaluableDeliveryRate: evaluablePairs.length ? matchedEvaluablePairs.length / evaluablePairs.length : null,
        meaning: 'Exact production-routing checks and treatment report-site pairs; universal delivery to every map is not expected.',
    };
}

function providerMetrics(rows) {
    return {
        calls: rows.length,
        completed: rows.filter(row => row.completed === true).length,
        missingCompletion: rows.filter(row => row.completed !== true).length,
        finishEventMissing: rows.filter(row => !row.finishReason && !row.responseFinishReason).length,
        finishReasons: countValues(rows, row => row.finishReason || row.responseFinishReason || 'missing'),
        usageStatus: countValues(rows, row => row.usageStatus || 'missing'),
        accountingOutcomes: countValues(rows, row => row.accountingOutcome || 'missing'),
        accountingErrors: rows.flatMap(row => row.accountingErrors || []).length,
        coordinatorAccountingChained: rows.filter(row => row.coordinatorAccountingChained === true).length,
        errors: rows.filter(row => row.error).length,
        errorCodes: countValues(rows, row => row.error?.code || row.error?.name || 'UNKNOWN'),
        streamValues: countValues(rows, row => row.outboundBody ? String(row.outboundBody.stream) : null),
        urls: countValues(rows, row => row.outboundPublicRequest?.url
            || row.outboundPublicRequest?.request?.url || row.outboundPublicRequest?.endpoint || null),
        promptTokens: sumMetric(rows, 'promptTokens'),
        completionTokens: sumMetric(rows, 'completionTokens'),
        totalTokens: sumMetric(rows, 'totalTokens'),
        latencyMs: sumMetric(rows, 'latencyMs'),
        accountingWaitMs: sumMetric(rows, 'accountingWaitMs'),
        tokenSamples: rows.filter(row => Number.isFinite(row.promptTokens)
            || Number.isFinite(row.completionTokens)).length,
    };
}

function providerTelemetry(trace) {
    const rows = trace.filter(row => row.outboundBody || typeof row.completed === 'boolean' || row.usageStatus);
    const byPurpose = {};
    for (const purpose of [...new Set(rows.map(row => row.purpose || 'unknown'))].sort()) {
        byPurpose[purpose] = providerMetrics(rows.filter(row => (row.purpose || 'unknown') === purpose));
    }
    return { ...providerMetrics(rows), byPurpose,
        coverage: 'production-dispatcher-only',
        meaning: 'All captured production dispatcher calls, including World Currents, compression, reviews, corrections, and tool rounds; durable accounting is summarized separately.' };
}

function quietStreakTelemetry(days) {
    const streaks = new Map();
    let evaluable = 0, unknownBreaks = 0;
    for (const day of days) {
        for (const pass of day.passes || []) {
            const key = `${day.pair || 'unknown'}:${day.runId || day.stage || 'unknown'}:${pass.siteId || 'unknown'}`;
            const state = streaks.get(key) || { current: 0, maximum: 0, quietMinutes: 0,
                maxQuietMinutes: 0, unevaluable: false };
            const changed = pass.executorResult?.changed;
            if (typeof changed === 'boolean') evaluable++;
            if (changed === false && !state.unevaluable) {
                state.current++;
                state.quietMinutes += Number(pass.executorResult?.elapsedMinutes) || 0;
                state.maximum = Math.max(state.maximum, state.current);
                state.maxQuietMinutes = Math.max(state.maxQuietMinutes, state.quietMinutes);
            } else if (changed === true) {
                state.current = 0;
                state.quietMinutes = 0;
            } else if (changed !== false) {
                state.unevaluable = true;
                state.current = 0;
                state.quietMinutes = 0;
                unknownBreaks++;
            }
            streaks.set(key, state);
        }
    }
    const rows = [...streaks.entries()];
    const currentBySite = Object.fromEntries(rows.map(([key, state]) => [key, state.current]));
    const maximumBySite = Object.fromEntries(rows.map(([key, state]) => [key, state.maximum]));
    const backlogRows = days.flatMap(day => day.sites || []).flatMap(site => site.backlog || [])
        .filter(entry => entry.kind === 'quiet');
    return {
        evaluable, unknownBreaks,
        unevaluableStreakKeys: rows.filter(([, state]) => state.unevaluable).map(([key]) => key),
        currentConsecutiveQuietPasses: Math.max(0, ...rows.map(([, state]) => state.current)),
        maxConsecutiveQuietPasses: Math.max(0, ...rows.map(([, state]) => state.maximum)),
        maxConsecutiveQuietMinutes: Math.max(0, ...rows.map(([, state]) => state.maxQuietMinutes)),
        currentQuietStreakBySite: currentBySite, maxQuietStreakBySite: maximumBySite,
        backlogCoalescedQuietPasses: backlogRows.reduce((sum, entry) => sum + (Number(entry.passes) || 0), 0),
        backlogCoalescedQuietMinutes: backlogRows.reduce((sum, entry) => sum + (Number(entry.elapsedMinutes) || 0), 0),
        meaning: 'Technical no-material-change streaks keyed by pair/run/site; unknown outcomes are unevaluable. Bounded coalesced backlog totals are a cross-check, not prompt quiet time or semantic quality.',
    };
}

function productionActivityTelemetry(pairs) {
    const arms = {};
    for (const name of ['control-a', 'control-b', 'treatment']) {
        const states = pairs.map(pair => pair.arms[name]).filter(Boolean);
        const days = pairs.flatMap(pair => (pair.arms[name]?.days || []).map(day => ({ ...day, pair: pair.pair })));
        const passes = days.flatMap(day => day.passes || []);
        const trace = states.flatMap(state => state.trace || []);
        const accounting = days.flatMap(day => day.providerAccounting || []);
        const curveballs = passes.map(pass => pass.curveball).filter(Boolean);
        arms[name] = {
            steps: days.length,
            actualPasses: passes.length,
            changedPasses: passes.filter(pass => pass.executorResult?.changed === true).length,
            quietPasses: passes.filter(pass => pass.executorResult?.changed === false).length,
            unknownChangePasses: passes.filter(pass => typeof pass.executorResult?.changed !== 'boolean').length,
            noopPasses: passes.filter(pass => pass.noop === true).length,
            firstShotPasses: passes.filter(pass => pass.firstShot).length,
            cleanFirstPasses: passes.filter(pass => pass.cleanFirstPass).length,
            correctedPasses: passes.filter(pass => pass.correctionRounds > 0).length,
            toolRoundPasses: passes.filter(pass => pass.toolCallRounds > 0).length,
            curveballPasses: passes.filter(pass => Boolean(pass.executorResult?.curveball)).length,
            curveballEvaluatedPasses: curveballs.filter(row => row.evaluated).length,
            curveballUniqueEvaluations: new Set(curveballs.filter(row => row.evaluated && row.evaluationKey)
                .map(row => row.evaluationKey)).size,
            curveballDuplicateEvaluations: curveballs.filter(row => row.evaluated && row.evaluationKey).length
                - new Set(curveballs.filter(row => row.evaluated && row.evaluationKey).map(row => row.evaluationKey)).size,
            curveballMissedPasses: curveballs.filter(row => row.outcome === 'missed').length,
            curveballFiredPasses: curveballs.filter(row => row.outcome === 'fired').length,
            curveballNotEvaluatedPasses: curveballs.filter(row => row.outcome === 'not-evaluated').length,
            curveballDenominatorPassed: curveballs.filter(row => row.evaluated).length
                === curveballs.filter(row => row.outcome === 'missed' || row.outcome === 'fired').length,
            curveballPromptMismatches: curveballs.filter(row => !row.promptDirectionMatch).length,
            curveballExecutorMismatches: curveballs.filter(row => !row.executorMatch).length,
            curveballAuthoritativeMissing: curveballs.filter(row => row.authoritativeRequired && !row.authoritativeMatch).length,
            curveballCategories: countValues(curveballs, row => row.category),
            ...quietStreakTelemetry(days),
            compressionCalls: trace.filter(entry => entry.purpose === 'map-evolution-compress').length,
            provider: providerTelemetry(trace),
            durableAccounting: {
                rows: accounting.length,
                statuses: countValues(accounting, row => row.status),
                usageStatus: countValues(accounting, row => row.usageStatus),
                pending: accounting.filter(row => row.status === 'pending').length,
                completed: accounting.filter(row => row.status === 'completed').length,
                failed: accounting.filter(row => row.status === 'failed').length,
                cancelled: accounting.filter(row => row.status === 'cancelled').length,
            },
        };
    }
    const worldRows = pairs.flatMap(pair => [pair.arms.treatment?.initialWorld,
        ...(pair.arms.treatment?.days || []).map(day => day.world)].filter(row => row?.job));
    const rolls = worldRows.flatMap(row => row.job.output?.worldDrift?.rolls || []);
    return {
        arms,
        worldDrift: {
            reportJobs: worldRows.length,
            reportsWithRolls: worldRows.filter(row => Array.isArray(row.job.output?.worldDrift?.rolls)
                && row.job.output.worldDrift.rolls.length > 0).length,
            missingRolls: worldRows.filter(row => !Array.isArray(row.job.output?.worldDrift?.rolls)
                || row.job.output.worldDrift.rolls.length === 0).length,
            chainPassed: worldRows.filter(row => row.driftChain?.passed === true).length,
            chainFailures: worldRows.filter(row => row.driftChain?.applicable && row.driftChain?.passed !== true).length,
            promptMismatches: worldRows.filter(row => row.driftChain?.promptMatch === false).length,
            sealedOutputMismatches: worldRows.filter(row => row.driftChain?.applicable && !row.driftChain?.rollsMatch).length,
            rollCount: rolls.length,
            nonContinuityRolls: rolls.filter(roll => roll.development !== 'Continuity').length,
            developments: countValues(rolls, roll => roll.development),
            domains: countValues(rolls, roll => roll.domain),
            magnitudes: countValues(rolls, roll => roll.magnitude),
            scopes: countValues(rolls, roll => roll.scope),
            fallbacks: worldRows.flatMap(row => row.job.output?.worldDrift?.fallbacks || []).length,
            meaning: 'Roll/prompt/join chain proves delivery of mechanics, not semantic realization; Continuity is a valid outcome.',
        },
        meaning: 'Changed/quiet/noop passes measure realized activity, not semantic quality. Random draws are normal production draws and are not yoked.',
    };
}

function productionExposureTelemetry(pairs, activity, routing) {
    const days = pairs.flatMap(pair => Object.values(pair.arms).flatMap(arm => arm.days || []));
    const passes = days.flatMap(day => day.passes || []);
    const trace = pairs.flatMap(pair => Object.values(pair.arms).flatMap(arm => arm.trace || []));
    const prompts = pairs.flatMap(pair => Object.values(pair.arms).flatMap(arm => arm.prompts || []));
    const worldRows = pairs.flatMap(pair => [pair.arms.treatment?.initialWorld,
        ...(pair.arms.treatment?.days || []).map(day => day.world)].filter(row => row?.job));
    const jobs = days.flatMap(day => day.jobStatus || []);
    const worldPrompts = prompts.filter(row => row.purpose === 'world-progression');
    const narrativePrompts = worldPrompts.filter(row => {
        const match = requestUserText(row).match(/## RECENT NARRATIVE\n([\s\S]*?)(?=\n\nWrite the report|$)/);
        const content = match?.[1]?.trim() || '';
        return content && content !== 'None.';
    });
    const compressionCalls = trace.filter(row => row.purpose === 'map-evolution-compress').length;
    const clashes = passes.flatMap(pass => pass.executorResult?.clashes || []);
    const arrivals = days.flatMap(day => day.mapEvolutionJob?.output?.arrivals || []);
    const arrivalTriggerPasses = passes.filter(pass => pass.executorResult?.trigger === 'arrival').length;
    const consolidationRows = worldRows.filter(row => row.job.output?.consolidation);
    const overviewReviews = jobs.filter(job => job.locationReview);
    const rechecks = jobs.filter(job => String(job.kind).includes('recheck'));
    const multiPassSites = days.flatMap(day => day.sites || []).filter(site => site.passCount > 1);
    const arrivalProcessingExercised = arrivals.length > 0
        && (arrivalTriggerPasses > 0 || multiPassSites.length > 0);
    const armSum = key => Object.values(activity.arms).reduce((sum, arm) => sum + (Number(arm[key]) || 0), 0);
    const firstConfiguration = days.find(day => day.configuration)?.configuration?.values || {};
    const baselineArms = pairs.flatMap(pair => Object.values(pair.arms));
    const worldEntries = baselineArms.flatMap(arm => arm.baseline.loreEntries || [])
        .filter(row => row.category === 'WORLD');
    const activeKeyCount = baselineArms.reduce((sum, arm) => sum + LORE_SCOPE_STATE_KEYS
        .filter(key => !['campaignBooks', 'routerLog'].includes(key))
        .reduce((count, key) => count + (Array.isArray(arm.baseline.loreScope?.[key])
            ? arm.baseline.loreScope[key].length : 0), 0), 0);
    return {
        worldLore: { exercised: worldEntries.length > 0, entries: worldEntries.length,
            note: 'The fixture has LOC Overview entries but no pre-existing WORLD entry; empty WORLD coverage is not claimed.' },
        activeKeys: { exercised: activeKeyCount > 0, keys: activeKeyCount,
            note: 'Active/router/keyword/pinned key arrays are empty in this fixture unless explicitly seeded.' },
        worldDrift: { exercised: activity.worldDrift.rollCount > 0,
            rolls: activity.worldDrift.rollCount, chainPassed: activity.worldDrift.chainPassed,
            nonContinuityRolls: activity.worldDrift.nonContinuityRolls },
        curveballs: { exercised: armSum('curveballEvaluatedPasses') > 0,
            evaluated: armSum('curveballEvaluatedPasses'), uniqueEvaluations: armSum('curveballUniqueEvaluations'),
            missed: armSum('curveballMissedPasses'), fired: armSum('curveballFiredPasses'),
            denominator: 'Final joined unique site-windows; correction/tool rounds excluded' },
        compression: { exercised: compressionCalls > 0, calls: compressionCalls,
            configuredEnabled: firstConfiguration.mapEvolutionCompressEnabled ?? null,
            configuredThreshold: firstConfiguration.mapEvolutionCompressThreshold ?? null,
            note: 'Enabled configuration alone is not exercise evidence.' },
        narrativeLookback: { exercised: narrativePrompts.length > 0,
            eligibleNarrativePrompts: narrativePrompts.length,
            configuredWorldLookback: firstConfiguration.worldProgressionLookback ?? null,
            configuredMapLookback: firstConfiguration.mapEvolutionLookback ?? null,
            note: 'The observer fixture starts with no eligible narrative messages; configured lookback is not narrative exposure.' },
        reportDelivery: { exercised: routing.expectedReportSitePairs > 0,
            expectedReportSitePairs: routing.expectedReportSitePairs,
            matchedReportSitePairs: routing.matchedReportSitePairs },
        clashAdjudication: { exercised: clashes.length > 0, clashes: clashes.length },
        locationOverviewReview: { exercised: overviewReviews.length > 0,
            locationReviewJobs: overviewReviews.length,
            lorebookAgentCalls: trace.filter(row => row.purpose === 'lorebook-agent').length },
        recheck: { exercised: rechecks.length > 0, jobs: rechecks.length },
        consolidation: { exercised: consolidationRows.length > 0, reports: consolidationRows.length },
        arrivalTransit: { exercised: arrivalProcessingExercised, arrivals: arrivals.length,
            arrivalTriggerPasses, arrivalMultiPassSites: multiPassSites.length,
            note: 'Arrival output records alone do not prove arrival processing; exercised requires arrival output plus a joined multi-pass site or arrival-trigger pass.' },
        multiPass: { exercised: multiPassSites.length > 0, siteSteps: multiPassSites.length },
        scope: 'Manual Simulate a World map/World Currents/compression/Overview channels captured by this harness. Main Narrator WORLD CURRENTS formatting, Map Architect hydration, automatic post-turn recheck, and independent-world channels are not exercised or claimed.',
        meaning: 'Exercised means observed in this fixture/run. Not exercised is explicit and must not be reported as validated.',
    };
}

function productionProfileMetadata(production, daysPerArm) {
    if (!production) return {
        id: 'legacy-stripped-diagnostic',
        productionMatching: false,
        note: 'World Drift, curveballs, compression, and lookbacks were disabled; not evidence of production effectiveness.',
    };
    const { defaults, keys } = productionConfigurationKeys();
    return {
        id: 'factory-production-simulate-world-v2',
        productionMatching: true,
        productionMatchingClaim: 'Bounded to the factory-default manual campaign Simulate a World path; not an unqualified whole-product claim.',
        automaticPostTurnProductionMatching: false,
        independentWorldRuntimeMatching: false,
        reportOnlyIsolation: false,
        randomnessYoked: false,
        scopeOfClaim: 'Factory-default configuration and the shipped campaign Simulate a World path; not the automatic post-turn cadence, independent-world runtime, or user-specific custom settings.',
        path: 'queueEvolutionTask with paired manual World Currents when Regional Reports is enabled',
        preset: { ...PRODUCTION_DAY_PRESET, source: 'public/scripts/multihog/world-simulation-ui.js +1 Day preset' },
        schedule: simulationSchedule(PRODUCTION_DAY_PRESET.hours, PRODUCTION_DAY_PRESET.stepHours, false),
        scope: 'all mapped sites',
        regionalReportsDefault: true,
        curveballsDefault: true,
        randomness: 'normal production random draws, unyoked',
        factoryConfigurationSha256: hashStableJson(configurationView(defaults, keys)),
        checkedConfigurationKeys: keys,
        certificateScope: 'Static registry/defaults plus each run’s effective settings and stored/queued component payload keys; unknown keys fail closed.',
        configurationClassificationCounts: Object.fromEntries(Object.entries(productionConfigurationKeys().classifications)
            .map(([name, rows]) => [name, rows.length])),
        intentionalVariations: [
            'controlled fixture maps, lore, stable route IDs, and starting clock',
            'observer fixture with no eligible narrative messages, pre-existing WORLD entries, or active-key seeds',
            'local inference provider and sequential execution',
            'Regional Reports off in controls and on in treatment',
            `matched-pair count, arm order, and ${daysPerArm}-day replicated schedule`,
        ],
    };
}

async function runSoak({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt }, endpoint,
                       { production = false } = {}) {
    const pairCount = Number(args.runs || 1), daysPerArm = Number(args.days || 5);
    if (!Number.isSafeInteger(pairCount) || pairCount < 1 || pairCount > 20
        || !Number.isSafeInteger(daysPerArm) || daysPerArm < 1 || daysPerArm > 365) {
        throw new Error('Expected --runs 1..20 and --days 1..365 for progression_soak.');
    }
    if (production && args['compress-threshold'] !== undefined) {
        throw new Error('The production profile does not accept --compress-threshold.');
    }
    const stepsPerDay = production ? PRODUCTION_DAY_PRESET.hours / PRODUCTION_DAY_PRESET.stepHours : 1;
    const totalSteps = daysPerArm * stepsPerDay;
    const advanceMinutes = production ? PRODUCTION_DAY_PRESET.stepHours * 60 : 1440;
    const armNames = ['control-a', 'control-b', 'treatment'];
    const rotate = offset => armNames.map((_, index) => armNames[(index + offset) % armNames.length]);
    const pairs = [];
    for (let pairIndex = 1; pairIndex <= pairCount; pairIndex++) {
        const states = {};
        const siteIds = [];
        const initialize = async name => {
            const fx = createFixture({ observer: true, productionProvider: production ? {
                base: endpoint?.base || args['base-url'], model: endpoint?.model || args.model || 'dyno-local',
            } : null });
            configureFixture(fx, `soak-${pairIndex}-${name}`, { production });
            const ids = [fx.strongholdId, fx.villageId, fx.undercroftId];
            if (!siteIds.length) siteIds.push(...ids);
            const trace = [], prompts = [], stageRef = { current: '' };
            const arm = { fx, trace, prompts, stageRef, baseline: baselineSnapshot(fx, ids),
                days: [], initialWorld: null, initialPostWorld: null, initialStateDelta: null,
                initialRejections: [], initialReportMapNeutral: null, stopped: null,
                productionConfiguration: null };
            const scenarioState = {};
            arm.provider = makeProvider({ args, endpoint, trace, prompts, stageRef, makeLiveProvider,
                extractCorrectionExcerpt,
                scripted: (request, stage) => scriptedSoak(request, stage, args['soak-scenario'] || '',
                    scenarioState, production),
                stageForRequest: siteStageFor(fx) });
            states[name] = arm;
            if (name !== 'treatment' || production) return;
            const stage = `pair${pairIndex}-initial-treatment-wp`;
            stageRef.current = stage;
            try {
                const queued = queueWorld(fx, stage, { instruction:
                    'The goblin raiders face a food shortage and argue over whether to raid the Millbrook Village granary.' });
                const executed = await executeRun(fx, queued, arm.provider, { args, trace, stage, prompts });
                arm.initialWorld = worldTelemetry({ fx, stage, run: executed.run, trace }, { strict: true });
                arm.initialRejections = executed.rejections;
                const after = mapHashes(fx, ids);
                arm.initialReportMapNeutral = ids.every(siteId => after[siteId] === arm.baseline.maps[siteId].sha256);
                arm.initialPostWorld = baselineSnapshot(fx, ids);
                arm.initialStateDelta = {
                    mapHashesChanged: ids.filter(siteId => after[siteId] !== arm.baseline.maps[siteId].sha256),
                    trackerMemoChanged: arm.initialPostWorld.trackerMemo !== arm.baseline.trackerMemo,
                    mapComponentChanged: hashJson(arm.initialPostWorld.mapComponent.value)
                        !== hashJson(arm.baseline.mapComponent.value),
                    schedulerComponentChanged: hashJson(arm.initialPostWorld.schedulerComponent.value)
                        !== hashJson(arm.baseline.schedulerComponent.value),
                };
                if (executed.run.status !== 'finalized' || arm.initialWorld.job.status !== 'succeeded'
                    || arm.initialWorld.reportJoinValid !== true) {
                    arm.stopped = 'initial-world-progression-failed';
                } else if (arm.initialReportMapNeutral === false) {
                    arm.stopped = 'initial-world-progression-map-mutation';
                }
            } catch (error) {
                arm.stopped = `initial-world-queue:${error.code || error.message}`;
            }
        };
        try {
            const initialOrder = rotate(pairIndex - 1);
            for (const name of initialOrder) await initialize(name);
            const baselineSections = ['globalConfig', 'campaignConfig', 'trackerConfig', 'tracker',
                'scheduler', 'map', 'visual', 'companion', 'loreScope', 'spatial', 'loreEntries',
                'providerProfile', 'providerProfiles'];
            const canonicalSectionEquality = Object.fromEntries(baselineSections.map(section => [section,
                new Set(Object.values(states).map(arm => arm.baseline.hashes[section])).size === 1]));
            const canonicalBaselinesEqual = Object.values(canonicalSectionEquality).every(Boolean);
            const identityInsensitiveMapsEqual = siteIds.every(siteId => new Set(Object.values(states).map(arm =>
                arm.baseline.maps[siteId].identityInsensitiveSha256)).size === 1);
            const rawMapHashesEqual = siteIds.every(siteId => new Set(Object.values(states).map(arm =>
                arm.baseline.maps[siteId].sha256)).size === 1);
            const legacyBaselineEqual = rawMapHashesEqual && identityInsensitiveMapsEqual
                && new Set(Object.values(states).map(arm => arm.baseline.trackerMemo)).size === 1
                && new Set(Object.values(states).map(arm => hashJson(arm.baseline.mapComponent.value))).size === 1
                && new Set(Object.values(states).map(arm => hashJson(arm.baseline.schedulerComponent.value))).size === 1;
            const productionBaselineEqual = identityInsensitiveMapsEqual && canonicalBaselinesEqual;
            const baselineEquivalence = {
                allEqual: production ? productionBaselineEqual : legacyBaselineEqual,
                legacyBaselineEqual, productionBaselineEqual, canonicalBaselinesEqual, canonicalSectionEquality,
                identityInsensitiveMapsEqual, rawMapHashesEqual,
                baselineHashes: Object.fromEntries(Object.entries(states).map(([name, arm]) =>
                    [name, arm.baseline.hashes])),
                siteIds: [...siteIds],
                trackerMemosEqual: new Set(Object.values(states).map(arm => arm.baseline.trackerMemo)).size === 1,
                mapComponentsEqual: new Set(Object.values(states).map(arm =>
                    hashJson(arm.baseline.mapComponent.value))).size === 1,
                schedulerComponentsEqual: new Set(Object.values(states).map(arm =>
                    hashJson(arm.baseline.schedulerComponent.value))).size === 1,
            };
            for (let day = 1; day <= totalSteps; day++) {
                const simulatedDay = Math.ceil(day / stepsPerDay);
                const tickOfDay = ((day - 1) % stepsPerDay) + 1;
                const order = rotate(pairIndex - 1 + day - 1);
                for (const name of order) {
                    const arm = states[name];
                    if (arm.stopped) continue;
                    const { fx, trace, prompts, stageRef } = arm;
                    const stage = `pair${pairIndex}-d${day}-${name}`;
                    stageRef.current = stage;
                    const trackerRevision = fx.state.getComponent('campaign', fx.chat.chatId, 'tracker').revision;
                    const beforeMaps = Object.fromEntries(siteIds.map(siteId => [siteId,
                        structuredClone(fx.lore.getMap(siteId).document)]));
                    const beforeBacklogs = Object.fromEntries(siteIds.map(siteId => [siteId,
                        structuredClone(fx.state.getComponent('campaign', fx.chat.chatId, 'map').value
                            .mapEvolutionBacklogBySite?.[siteId] || [])]));
                    const previousWorld = arm.days.at(-1)?.world || arm.initialWorld;
                    const expectedReportId = name === 'treatment' ? previousWorld?.reportId || null : null;
                    try {
                        const queued = queueSimulation(fx, production ? null : siteIds, stage, {
                            worldReport: name === 'treatment', advanceMinutes, production,
                        });
                        const effective = production ? effectiveRunSettings(fx, queued) : null;
                        const configuration = production ? productionConfigurationForRun(fx, queued, effective, {
                            siteIds, worldReport: name === 'treatment',
                        }) : null;
                        if (production && !configuration.passed) {
                            const error = new Error(`Production configuration mismatch: ${JSON.stringify({
                                mismatches: configuration.mismatches,
                                unclassifiedKeys: configuration.unclassifiedKeys,
                                sourceMismatches: configuration.sourceMismatches,
                                intentMismatches: configuration.intentMismatches,
                            })}`);
                            error.code = 'PRODUCTION_CONFIGURATION_MISMATCH';
                            throw error;
                        }
                        if (production && !arm.productionConfiguration) {
                            arm.productionConfiguration = configuration;
                        }
                        const expectedPendingBySite = production ? Object.fromEntries(siteIds.map(siteId =>
                            [siteId, pendingReportIdsForSettings(fx, effective, siteId)])) : null;
                        const { run, rejections } = await executeRun(fx, queued, arm.provider,
                            { args, trace, stage, prompts });
                        const effectiveAfter = production ? effectiveRunSettings(fx, queued) : null;
                        const pendingAfterBySite = production ? Object.fromEntries(siteIds.map(siteId =>
                            [siteId, pendingReportIdsForSettings(fx, effectiveAfter, siteId)])) : null;
                        const world = name === 'treatment'
                            ? worldTelemetry({ fx, stage, run, trace, prompts, settings: effectiveAfter }, { strict: true }) : null;
                        const mapJob = jobMetrics(run, 'map-evolution');
                        const finalDurableAttempt = Number(mapJob.attempts) || 1;
                        const allAttemptGroups = passGroupsForJob(prompts, trace, run.id, mapJob.id).groups;
                        const groups = allAttemptGroups.filter(group =>
                            Number(group.durableAttempt || 1) === finalDurableAttempt);
                        const { enroute } = passGroupsForJob(prompts, trace, run.id, mapJob.id,
                            { durableAttempt: finalDurableAttempt });
                        const durableAttemptSummaries = [...new Set(allAttemptGroups.map(group =>
                            Number(group.durableAttempt || 1)))].sort((a, b) => a - b).map(attempt => {
                            const attemptGroups = allAttemptGroups.filter(group =>
                                Number(group.durableAttempt || 1) === attempt);
                            const entries = attemptGroups.flatMap(group => group.trace);
                            return { durableAttempt: attempt, passGroups: attemptGroups.length,
                                siteRoots: attemptGroups.map(group => group.root), callCount: entries.length,
                                ...metricsForEntries(entries) };
                        });
                        const executorResults = Array.isArray(mapJob.output?.sites) ? mapJob.output.sites : [];
                        const resolve = siteRootResolver(fx);
                        const passes = groups.map((group, index) => soakPass({ group,
                            result: executorResults[index] || null, job: mapJob, resolve,
                            passIndex: index, stage,
                            curveballPolicy: production
                                ? run.promptSnapshot?.manualEvolution?.simulation?.curveballs
                                    || effectiveAfter?.mapEvolutionCurveballs : null }));
                        const passJoinPassed = Boolean(mapJob.id) && groups.length === executorResults.length
                            && passes.every(pass => pass.joinValid && pass.telemetryComplete
                                && !pass.startedWithCorrection && pass.operationIdMatch !== false);
                        const sites = siteIds.map(siteId => soakSiteDay({ fx,
                            site: siteContext(fx, siteId).site, beforeMap: beforeMaps[siteId], passes,
                            expectedReportId, world, reportExpected: production ? false : name === 'treatment',
                            routingExpected: production,
                            expectedReportIds: production ? expectedPendingBySite[siteId] : null,
                            pendingAfterReportIds: production ? pendingAfterBySite[siteId] : null,
                            beforeBacklog: beforeBacklogs[siteId] }));
                        const coveragePassed = sites.every(site => site.passCount > 0);
                        const trackerRevisionDelta = fx.state.getComponent('campaign', fx.chat.chatId, 'tracker').revision - trackerRevision;
                        const jobStatus = run.jobs.map(job => ({ id: job.id, kind: job.kind,
                            status: job.status, attempts: job.attempts,
                            payloadKeys: Object.keys(job.payload || {}),
                            locationReview: Boolean(job.payload?.locationReview),
                            locationReviewSourceId: job.payload?.locationReview?.sourceId || null,
                            locationReviewTargetIds: job.payload?.locationReview?.targetIds || [] }));
                        const providerAccounting = structuredClone(run.providerAccounting || []);
                        const providerAccountingSummary = {
                            rows: providerAccounting.length,
                            statuses: countValues(providerAccounting, row => row.status),
                            usageStatus: countValues(providerAccounting, row => row.usageStatus),
                            jobIds: [...new Set(providerAccounting.map(row => row.jobId).filter(Boolean))].length,
                        };
                        const executionPassed = run.status === 'finalized' && trackerRevisionDelta === 1
                            && mapJob.status === 'succeeded' && jobStatus.length > 0
                            && jobStatus.every(job => job.status === 'succeeded');
                        const worldJoinPassed = name !== 'treatment' || world?.reportJoinValid === true;
                        const controlLeakagePassed = name === 'treatment'
                            || sites.every(site => (production ? site.allChannelReportIds : site.deliveredReportIds).length === 0);
                        const curveballPassed = !production || (passes.every(curveballPassPassed)
                            && sites.every(site => site.unmatchedCurveballRolls.length === 0));
                        const contractPassed = executionPassed && passJoinPassed && coveragePassed
                            && worldJoinPassed && controlLeakagePassed && curveballPassed;
                        const deliveryPassed = production
                            ? sites.every(site => site.deliveryMatched)
                            : name === 'treatment'
                                ? sites.every(site => site.deliveryMatched) : controlLeakagePassed;
                        const row = { pair: pairIndex, runId: run.id, day, simulatedDay, tickOfDay, stepsPerDay,
                            timeUnit: production ? 'production-8-hour-tick' : 'legacy-24-hour-tick',
                            stage, order, runStatus: run.status, jobStatus, trackerRevisionDelta,
                            providerAccounting, providerAccountingSummary,
                            requestedSiteIds: [...siteIds], expectedReportId, world, mapEvolutionJob: mapJob,
                            configuration: configuration ? {
                                passed: configuration.passed,
                                configurationPassed: configuration.configurationPassed,
                                intentPassed: configuration.intentPassed,
                                checkedKeyCount: configuration.checkedKeyCount,
                                classifiedKeyCount: configuration.classifiedKeyCount,
                                unclassifiedKeys: configuration.unclassifiedKeys,
                                sourceMismatches: configuration.sourceMismatches,
                                classificationCounts: configuration.classificationCounts,
                                providerProfilePassed: configuration.providerProfile.passed,
                                providerProfileRunSha256: configuration.providerProfile.runSha256,
                                providerProfileBaselineSha256: configuration.providerProfile.baselineSha256,
                                sha256: configuration.sha256,
                                mismatches: configuration.mismatches,
                                intentMismatches: configuration.intentMismatches,
                                values: configuration.values,
                            } : null,
                            expectedPendingBySite, pendingAfterBySite,
                            enrouteCallIds: enroute.map(request => request.callId),
                            finalDurableAttempt, durableAttemptSummaries,
                            executionPassed, passJoinPassed, coveragePassed, worldJoinPassed, curveballPassed,
                            passJoinError: passJoinPassed ? null : {
                                finalDurableAttempt,
                                capturedPassGroups: groups.length, executorResultRows: executorResults.length,
                                allDurableAttemptPassGroups: allAttemptGroups.length,
                                invalidPasses: passes.filter(pass => !pass.joinValid || !pass.telemetryComplete
                                    || pass.startedWithCorrection || pass.operationIdMatch === false)
                                    .map(pass => ({ passIndex: pass.passIndex, siteId: pass.siteId,
                                        root: pass.requestedRoot, joinValid: pass.joinValid,
                                        telemetryComplete: pass.telemetryComplete,
                                        operationIdMatch: pass.operationIdMatch })),
                            },
                            sites, passes, rejections, contractPassed,
                            deliveryPassed, deliveryMatched: deliveryPassed,
                            mapHashes: mapHashes(fx, siteIds),
                            identityInsensitiveMapHashes: identityInsensitiveMapHashes(fx, siteIds) };
                        arm.days.push(row);
                        if (!contractPassed) arm.stopped = `day-${day}-contract`;
                        else if (production && !deliveryPassed) arm.stopped = `day-${day}-routing`;
                    } catch (error) {
                        arm.days.push({ pair: pairIndex, runId: null, day, simulatedDay, tickOfDay, stepsPerDay,
                            timeUnit: production ? 'production-8-hour-tick' : 'legacy-24-hour-tick',
                            stage, order, runStatus: 'queue-error', jobStatus: [],
                            providerAccounting: [], providerAccountingSummary: { rows: 0, statuses: {}, usageStatus: {}, jobIds: 0 },
                            trackerRevisionDelta: null, requestedSiteIds: [...siteIds],
                            expectedReportId, world: null, sites: [], passes: [],
                            configuration: null, expectedPendingBySite: null, pendingAfterBySite: null,
                            rejections: [], executionPassed: false, passJoinPassed: false,
                            finalDurableAttempt: null, durableAttemptSummaries: [],
                            coveragePassed: false, worldJoinPassed: false, curveballPassed: false,
                            contractPassed: false, deliveryPassed: false, deliveryMatched: false,
                            mapHashes: mapHashes(fx, siteIds),
                            identityInsensitiveMapHashes: identityInsensitiveMapHashes(fx, siteIds),
                            error: { code: error.code || 'SOAK_QUEUE_ERROR', message: error.message } });
                        arm.stopped = `day-${day}-queue:${error.code || error.message}`;
                    }
                }
            }
            const firstDay = name => states[name].days.find(row => row.day === 1);
            const daySite = (name, id) => firstDay(name)?.sites.find(site => site.siteId === id);
            const requestFor = (name, siteId, passIndex = 0) => daySite(name, siteId)?.passes[passIndex]?.initialRequest || null;
            const system = request => String(request?.messages?.[0]?.content || '');
            const requestBody = request => JSON.stringify({ messages: request?.messages || [], tools: request?.tools || [] });
            const normalizedRequestBody = request => {
                if (!request) return '';
                const messages = (request.messages || []).map((message, index) => index === 1
                    ? { ...message, content: normalizedPrompt(request) } : message);
                return JSON.stringify({ messages, tools: request.tools || [] });
            };
            const compareRequestTriple = (controlA, controlB, treatment) => {
                const comparable = Boolean(controlA && controlB && treatment);
                return { comparable,
                    controlExact: comparable && requestBody(controlA) === requestBody(controlB),
                    treatmentNormalized: comparable
                        && normalizedRequestBody(controlA) === normalizedRequestBody(treatment),
                    systemPromptsEqual: comparable && system(controlA) === system(controlB)
                        && system(controlA) === system(treatment),
                    toolsEqual: comparable && JSON.stringify(controlA.tools || []) === JSON.stringify(controlB.tools || [])
                        && JSON.stringify(controlA.tools || []) === JSON.stringify(treatment.tools || []),
                    controlSha256: controlA ? hashText(requestBody(controlA)) : null,
                    controlBSha256: controlB ? hashText(requestBody(controlB)) : null,
                    treatmentSha256: treatment ? hashText(requestBody(treatment)) : null,
                    controlNormalizedSha256: controlA ? hashText(normalizedRequestBody(controlA)) : null,
                    controlBNormalizedSha256: controlB ? hashText(normalizedRequestBody(controlB)) : null,
                    treatmentNormalizedSha256: treatment ? hashText(normalizedRequestBody(treatment)) : null,
                };
            };
            const compareRequests = (siteId, passIndex) => {
                const controlA = requestFor('control-a', siteId, passIndex);
                const controlB = requestFor('control-b', siteId, passIndex);
                const treatment = requestFor('treatment', siteId, passIndex);
                return { siteId, passIndex,
                    scope: 'final-durable-attempt-longitudinal-feedback',
                    ...compareRequestTriple(controlA, controlB, treatment) };
            };
            const initialSiteId = siteIds[0];
            const initialRequests = Object.fromEntries(armNames.map(name => {
                const arm = states[name], prefix = `pair${pairIndex}-d1-${name}`;
                const resolve = siteRootResolver(arm.fx);
                const request = arm.prompts.find(row => row.purpose === 'map-evolution'
                    && Number(row.durableAttempt || 1) === 1 && inStage(row, prefix)
                    && (row.messages?.length || 0) === 2
                    && String(row.messages?.[1]?.content || '').startsWith('EVOLVE THIS MAP')
                    && resolve(requestSiteRoot(row)) === initialSiteId) || null;
                return [name, request];
            }));
            const initialPromptComparison = { siteId: initialSiteId,
                scope: 'first-ever-attempt-1-request-before-provider-feedback',
                callIds: Object.fromEntries(armNames.map(name => [name, initialRequests[name]?.callId || null])),
                controlReportIds: ['control-a', 'control-b'].flatMap(name => reportIds(initialRequests[name])),
                treatmentReportIds: reportIds(initialRequests.treatment),
                ...compareRequestTriple(initialRequests['control-a'], initialRequests['control-b'],
                    initialRequests.treatment) };
            const passPromptComparisons = siteIds.flatMap(siteId => {
                const count = Math.max(...armNames.map(name => daySite(name, siteId)?.passCount || 0));
                return Array.from({ length: count }, (_, passIndex) => compareRequests(siteId, passIndex));
            });
            const promptIsolation = siteIds.map(siteId => {
                const comparison = compareRequests(siteId, 0);
                return { ...comparison,
                    passCounts: Object.fromEntries(armNames.map(name => [name, daySite(name, siteId)?.passCount || 0])),
                    controlReportIds: ['control-a', 'control-b'].flatMap(name => daySite(name, siteId)?.deliveredReportIds || []),
                    treatmentReportIds: daySite('treatment', siteId)?.deliveredReportIds || [] };
            });
            const divergenceDays = [], rawDivergenceDays = [];
            for (let day = 1; day <= totalSteps; day++) {
                const left = states['control-a'].days.find(row => row.day === day);
                const right = states['control-b'].days.find(row => row.day === day);
                if (!left || !right) continue;
                const sites = siteIds.filter(siteId =>
                    left.identityInsensitiveMapHashes[siteId] !== right.identityInsensitiveMapHashes[siteId]);
                const rawSites = siteIds.filter(siteId => left.mapHashes[siteId] !== right.mapHashes[siteId]);
                if (sites.length) divergenceDays.push({ day, sites });
                if (rawSites.length) rawDivergenceDays.push({ day, sites: rawSites });
            }
            const finalLeft = states['control-a'].days.at(-1), finalRight = states['control-b'].days.at(-1);
            const finalComparisonValid = finalLeft?.day === totalSteps && finalRight?.day === totalSteps;
            const controlNull = {
                firstMapDivergenceDay: divergenceDays[0]?.day ?? null,
                divergenceDays,
                firstRawMapDivergenceDay: rawDivergenceDays[0]?.day ?? null,
                rawDivergenceDays,
                finalComparisonValid,
                finalMapHashesEqual: finalComparisonValid
                    ? siteIds.every(siteId => finalLeft.mapHashes[siteId] === finalRight.mapHashes[siteId]) : null,
                identityInsensitiveFinalMapHashesEqual: finalComparisonValid
                    ? siteIds.every(siteId => finalLeft.identityInsensitiveMapHashes[siteId]
                        === finalRight.identityInsensitiveMapHashes[siteId]) : null,
                day1PromptExact: initialPromptComparison.controlExact,
                finalPassDay1PromptExact: promptIsolation.every(row => row.controlExact),
            };
            const arms = Object.fromEntries(armNames.map(name => {
                const arm = states[name];
                return [name, { baseline: arm.baseline, initialWorld: arm.initialWorld,
                    initialPostWorld: arm.initialPostWorld, initialStateDelta: arm.initialStateDelta,
                    initialRejections: arm.initialRejections, initialReportMapNeutral: arm.initialReportMapNeutral,
                    productionConfiguration: arm.productionConfiguration,
                    days: arm.days, stopped: arm.stopped, finalMapHashes: mapHashes(arm.fx, siteIds),
                    finalIdentityInsensitiveMapHashes: identityInsensitiveMapHashes(arm.fx, siteIds),
                    trace: arm.trace, prompts: arm.prompts }];
            }));
            const longitudinalPromptComparabilityPassed = passPromptComparisons.every(row => !row.comparable
                || (row.controlExact && row.treatmentNormalized && row.systemPromptsEqual && row.toolsEqual));
            const productionConfigurationPassed = !production || armNames.every(name =>
                states[name].days.length === totalSteps && states[name].days.every(day =>
                    day.configuration?.passed === true));
            const worldDriftPassed = !production || (states.treatment.initialWorld === null
                && states.treatment.days.length === totalSteps && states.treatment.days.every(day =>
                day.world?.reportJoinValid === true && day.world?.driftChain?.passed === true
                && Array.isArray(day.world?.job?.output?.worldDrift?.rolls)
                && day.world.job.output.worldDrift.rolls.length > 0));
            const initialBaselinePassed = production
                ? initialPromptComparison.comparable && initialPromptComparison.systemPromptsEqual
                    && initialPromptComparison.toolsEqual
                : states.treatment.initialReportMapNeutral !== false
                    && states.treatment.initialWorld?.reportJoinValid === true
                    && initialPromptComparison.comparable && initialPromptComparison.controlExact
                    && initialPromptComparison.treatmentNormalized && initialPromptComparison.systemPromptsEqual
                    && initialPromptComparison.toolsEqual;
            const executionAndBaselinePassed = baselineEquivalence.allEqual
                && productionConfigurationPassed && worldDriftPassed && initialBaselinePassed
                && armNames.every(name => !states[name].stopped && states[name].days.length === totalSteps
                    && states[name].days.every(day => day.contractPassed && day.deliveryPassed));
            const passed = executionAndBaselinePassed;
            pairs.push({ pair: pairIndex, initialOrder, baselineEquivalence,
                initialPromptComparison, longitudinalPromptComparabilityPassed,
                productionConfigurationPassed, worldDriftPassed,
                executionAndBaselinePassed,
                evidenceScope: production
                    ? 'factory-default Simulate a World path with normal unyoked randomness; report toggle is the intentional arm factor'
                    : 'stripped legacy diagnostic only; not evidence of production system effectiveness',
                promptIsolation, passPromptComparisons, controlNull, passed, arms });
        } finally {
            for (const arm of Object.values(states)) arm.fx.cleanup();
        }
    }
    const aggregate = aggregateSoak(pairs, daysPerArm, production);
    aggregate.simulatedDaysPerArm = daysPerArm;
    aggregate.executionStepsPerArm = totalSteps;
    aggregate.stepsPerSimulatedDay = stepsPerDay;
    aggregate.profile = productionProfileMetadata(production, daysPerArm);
    let productionMatchPassed = production
        ? pairs.every(pair => pair.productionConfigurationPassed && pair.worldDriftPassed)
        : null;
    if (production) {
        const routing = productionRoutingTelemetry(pairs);
        const legacyDelivery = aggregate.treatmentDelivery;
        aggregate.productionRouting = routing;
        aggregate.productionActivity = productionActivityTelemetry(pairs);
        productionMatchPassed = productionMatchPassed && Object.values(aggregate.productionActivity.arms)
            .every(arm => arm.curveballDenominatorPassed && arm.curveballPromptMismatches === 0
                && arm.curveballExecutorMismatches === 0 && arm.curveballAuthoritativeMissing === 0);
        aggregate.productionExposure = productionExposureTelemetry(pairs, aggregate.productionActivity, routing);
        aggregate.treatmentDelivery = {
            expectedDeliveries: routing.expectedReportSitePairs,
            evaluableDeliveries: routing.evaluableReportSitePairs,
            matchedDeliveries: routing.matchedReportSitePairs,
            deliveryRate: routing.deliveryRate,
            evaluableDeliveryRate: routing.evaluableDeliveryRate,
            zeroPassDeliveries: routing.expectedReportSitePairs - routing.evaluableReportSitePairs,
            sameTickDeliveries: routing.sameTickDeliveries,
            reportsGenerated: legacyDelivery.reportsGenerated,
            joinedReports: legacyDelivery.joinedReports,
            reportJoinFailures: legacyDelivery.reportJoinFailures,
            uniqueReportContentHashes: legacyDelivery.uniqueReportContentHashes,
            routingChecks: routing.routingChecks,
            routingMatchedChecks: routing.routingMatchedChecks,
            missingExpectedRows: routing.missingExpectedRows,
            unexpectedDeliveryRows: routing.unexpectedDeliveryRows,
            unexpectedAllChannelDeliveryRows: routing.unexpectedAllChannelDeliveryRows,
            controlUnexpectedDeliveryRows: routing.controlUnexpectedDeliveryRows,
            controlUnexpectedAllChannelRows: routing.controlUnexpectedAllChannelRows,
            meaning: routing.meaning,
        };
    }
    const passed = pairs.every(pair => pair.passed) && (!production || productionMatchPassed);
    const name = production ? 'progression_soak_production' : 'progression_soak';
    return { name, suite: 'progression', dryRun: Boolean(args['dry-run']),
        model: endpoint?.model || null, passed, productionMatchPassed, pairs, aggregate,
        consoleSummary: { name, dryRun: Boolean(args['dry-run']),
            model: endpoint?.model || null, passed, productionMatchPassed,
            profile: aggregate.profile.id, aggregate,
            pairs: pairs.map(pair => ({ pair: pair.pair, passed: pair.passed,
                baselineEquivalent: pair.baselineEquivalence.allEqual,
                initialPromptComparison: pair.initialPromptComparison,
                longitudinalPromptComparabilityPassed: pair.longitudinalPromptComparabilityPassed,
                productionConfigurationPassed: pair.productionConfigurationPassed,
                worldDriftPassed: pair.worldDriftPassed,
                executionAndBaselinePassed: pair.executionAndBaselinePassed,
                promptIsolation: pair.promptIsolation,
                controlNull: pair.controlNull,
                days: Object.fromEntries(armNames.map(name => [name, pair.arms[name].days.length])),
                stopped: Object.fromEntries(armNames.filter(name => pair.arms[name].stopped)
                    .map(name => [name, pair.arms[name].stopped])) })) } };
}

export {
    classifyProductionConfigurationKey, productionConfigurationKeys, productionConfigurationValueMismatches,
    stableSerialize, semanticProjection, providerProfileProjection,
};

export function progressionCases(dependencies) {
    return [
        { name: 'progression_automatic', suite: 'progression-mechanical', run: () => runAutomatic(dependencies) },
        { name: 'progression_delivery', suite: 'progression-mechanical', run: () => runDelivery(dependencies) },
        { name: 'progression_noop_retention', suite: 'progression-mechanical', run: () => runNoopRetention(dependencies) },
        { name: 'progression_noop_materialized', suite: 'progression-mechanical', run: () => runNoopMaterialized(dependencies) },
        { name: 'progression_restraint', suite: 'progression-mechanical', run: () => runRestraint(dependencies) },
        { name: 'progression_effect', suite: 'progression', run: endpoint => runEffect(dependencies, endpoint) },
        { name: 'progression_soak', suite: 'progression', run: endpoint => runSoak(dependencies, endpoint) },
        { name: 'progression_soak_production', suite: 'progression',
            run: endpoint => runSoak(dependencies, endpoint, { production: true }) },
    ];
}
