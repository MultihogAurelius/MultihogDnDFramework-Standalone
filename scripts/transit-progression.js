import { setTimeout as wait } from 'node:timers/promises';
import { MAP_EVOLUTION_CURVEBALL_DEFAULTS } from '../public/scripts/extensions/multihog/map-evolution-curveballs.js';
import { WORLD_REPORT_METADATA_KEY } from '../public/scripts/extensions/multihog/world-progression-lib.js';
import { parseMapArchitectResponse } from '../public/scripts/extensions/multihog/map-architect-parser.js';
import { WORLD_DRIFT_DEFAULTS } from '../public/scripts/multihog/world-drift-config.js';
import { pendingEvolutionReports, scopedEvolutionReports } from '../src/multihog/evolution-memory.js';

const CURVEBALLS = Object.freeze({ ...MAP_EVOLUTION_CURVEBALL_DEFAULTS, enabled: false });
const DRIFT = Object.freeze({ ...WORLD_DRIFT_DEFAULTS, enabled: false });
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

function configureFixture(fx, prefix) {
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

function queueSimulation(fx, siteId, mutationId, { worldReport = false, advanceMinutes = 1440 } = {}) {
    const trackerRevision = fx.state.getComponent('campaign', fx.chat.chatId, 'tracker').revision;
    return fx.chats.queueEvolutionTask({
        chatId: fx.chat.chatId, expectedRevision: fx.chat.revision, loadToken: fx.chat.loadToken,
        profileId: fx.profile.id, expectedProfileRevision: fx.profile.revision, mutationId,
        options: { siteIds: [siteId], advanceMinutes, lookback: 0,
            simulation: { worldReport, curveballs: CURVEBALLS, trackerRevision } },
    });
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

function callMetrics(trace, stage, purpose) {
    const entries = trace.filter(entry => entry.stage === stage && entry.purpose === purpose);
    const finalJsonCalls = entries.filter(entry => !(Array.isArray(entry.toolCalls) && entry.toolCalls.length));
    const firstRetry = entries.find(entry => entry.wasCorrectionRetry);
    return {
        rounds: entries.length,
        attempts: finalJsonCalls.length,
        toolCallRounds: entries.length - finalJsonCalls.length,
        firstShot: finalJsonCalls.length === 1 && !firstRetry,
        attempt1Rejection: firstRetry?.correctionExcerpt || '',
        latencyMs: sumMetric(entries, 'latencyMs'),
        promptTokens: sumMetric(entries, 'promptTokens'),
        completionTokens: sumMetric(entries, 'completionTokens'),
        tokenSamples: entries.filter(entry => Number.isFinite(entry.promptTokens)
            || Number.isFinite(entry.completionTokens)).length,
    };
}

function jobMetrics(run, kind) {
    const job = run?.jobs?.find(row => row.kind === kind || (kind === 'world-progression'
        && row.kind === 'world-progression-recheck'));
    return {
        id: job?.id || null, status: job?.status || 'missing', attempts: job?.attempts ?? null,
        error: job?.error || null, output: job?.output || null,
    };
}

function finalTransaction(trace, stage) {
    const entry = trace.filter(row => row.stage === stage && row.purpose === 'map-evolution'
        && String(row.content || '').trim() && !(row.toolCalls || []).length).at(-1);
    if (!entry) return {};
    return parseMapArchitectResponse(entry.content).value || {};
}

function evolutionTelemetry({ fx, siteId, stage, run, trace, prompts, beforeMap }) {
    const job = jobMetrics(run, 'map-evolution');
    const metrics = callMetrics(trace, stage, 'map-evolution');
    const request = prompts.find(row => row.stage === stage && row.purpose === 'map-evolution'
        && String(row.messages?.[1]?.content || '').includes('## WORLD REPORT PRESSURES'));
    const transaction = finalTransaction(trace, stage);
    const operations = Array.isArray(transaction.operations) ? transaction.operations : [];
    const afterMap = fx.lore.getMap(siteId).document;
    const memory = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
    const operationCounts = {};
    for (const operation of operations) operationCounts[operation.op] = (operationCounts[operation.op] || 0) + 1;
    return {
        stage, job, ...metrics,
        firstShot: metrics.firstShot && job.status === 'succeeded' && job.attempts === 1,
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

function worldTelemetry({ fx, stage, run, trace }) {
    const job = jobMetrics(run, 'world-progression');
    const metrics = callMetrics(trace, stage, 'world-progression');
    const report = reports(fx).at(-1) || null;
    return {
        stage, job, ...metrics,
        firstShot: metrics.firstShot && job.status === 'succeeded' && job.attempts === 1,
        reportId: report?.reportId || null,
        periodLabel: job.output?.periodLabel || report?.periodLabel || null,
        selectedLocations: job.output?.selectedLocations || report?.selectedLocations || [],
        reportContent: report?.content || '',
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
    extractCorrectionExcerpt, scripted }) {
    const live = endpoint && !args['dry-run'] ? makeLiveProvider(endpoint, trace, stageRef) : null;
    return async function* (request) {
        const stage = stageRef.current;
        prompts.push({ stage, purpose: request.purpose, messages: request.messages, tools: request.tools || [] });
        if (live) {
            let completed = false;
            for await (const event of live(request)) {
                if (event.type === 'done') completed = true;
                yield event;
            }
            if (!completed) yield { type: 'done', finishReason: 'stop' };
            return;
        }
        const response = await scripted(request, stage);
        const normalized = typeof response === 'string' ? { text: response } : response;
        const content = String(normalized.text || '');
        const toolCalls = normalized.toolCalls || [];
        const userText = String(request.messages?.[1]?.content || '');
        const wasCorrectionRetry = /CORRECTION PASS/i.test(userText);
        trace.push({
            stage, purpose: request.purpose,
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

async function executeRun(fx, queued, provider, { args, trace, stage }) {
    const retries = Number(args.retries);
    if (!Number.isSafeInteger(retries) || retries < 0) throw new Error('Expected nonnegative --retries.');
    const rejections = [];
    let run;
    for (let retry = 0; ; retry++) {
        await fx.runWith(provider);
        run = fx.state.getGenerationRun(queued.runId);
        for (const job of run.jobs) {
            if (!['waiting_retry', 'failed'].includes(job.status)) continue;
            const key = `${job.id}:${job.attempts}`;
            if (rejections.some(row => row.key === key)) continue;
            const purpose = job.kind === 'world-progression-recheck' ? 'world-progression' : job.kind;
            const rejected = trace.filter(row => row.stage === stage && row.purpose === purpose).at(-1);
            const row = { key, kind: job.kind, attempts: job.attempts, status: job.status,
                error: job.error, rejectedOutput: rejected?.content || '',
                rejectedToolCalls: rejected?.toolCalls || [] };
            rejections.push(row);
            console.log(JSON.stringify({ stage, durableRejection: row }));
        }
        const waiting = run.jobs.find(job => job.status === 'waiting_retry');
        if (!waiting || retry >= retries) break;
        await wait(Math.max(0, Number(waiting.nextAttemptAt || 0) - Date.now()));
    }
    const correction = trace.find(row => row.stage === stage && row.wasCorrectionRetry);
    if (correction) {
        const correctionIndex = trace.indexOf(correction);
        const firstRound = trace.slice(0, correctionIndex).filter(row => row.stage === stage
            && row.purpose === correction.purpose);
        const rejected = firstRound.find(row => !(row.toolCalls || []).length);
        console.log(JSON.stringify({ stage, attempt1Rejection: correction.correctionExcerpt,
            rejectedOutput: rejected?.content || '',
            rejectedToolCalls: firstRound.flatMap(row => row.toolCalls || []) }));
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
        const { run, rejections } = await executeRun(fx, queued, provider, { args, trace, stage: stageRef.current });
        const evolution = evolutionTelemetry({ fx, siteId: fx.strongholdId, stage: stageRef.current,
            run, trace, prompts, beforeMap });
        const world = worldTelemetry({ fx, stage: stageRef.current, run, trace });
        const order = trace.filter(entry => entry.stage === stageRef.current).map(entry => entry.purpose);
        assert(run.status === 'finalized', `Automatic turn did not finalize: ${JSON.stringify(run.jobs)}`);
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
        differentFinalMaps: runs.filter(row => !row.comparison.finalMapsEqual).length,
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
                    world = worldTelemetry({ fx, stage: worldStage, run: executed.run, trace });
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
        const comparison = {
            systemPromptsEqual: String(controlRequest?.messages?.[0]?.content || '')
                === String(treatmentRequest?.messages?.[0]?.content || ''),
            normalizedUserPromptsEqual: normalizedControl === normalizedTreatment,
            promptDifference: normalizedControl === normalizedTreatment ? null
                : firstDifference(normalizedControl, normalizedTreatment),
            finalMapsEqual: JSON.stringify(arms.control.finalMap) === JSON.stringify(arms.treatment.finalMap),
            controlReportIds: arms.control.deliveredReportIds,
            treatmentReportIds: arms.treatment.deliveredReportIds,
        };
        const allJobsSucceeded = [arms.control, arms.treatment].every(arm =>
            arm.jobStatus.length > 0 && arm.jobStatus.every(job => job.status === 'succeeded'));
        comparison.allJobsSucceeded = allJobsSucceeded;
        const pairPassed = allJobsSucceeded
            && arms.control.deliveredReportIds.length === 0 && arms.treatment.deliveredReportIds.length === 1
            && comparison.systemPromptsEqual && comparison.normalizedUserPromptsEqual;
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

export function progressionCases(dependencies) {
    return [
        { name: 'progression_automatic', suite: 'progression-mechanical', run: () => runAutomatic(dependencies) },
        { name: 'progression_delivery', suite: 'progression-mechanical', run: () => runDelivery(dependencies) },
        { name: 'progression_noop_retention', suite: 'progression-mechanical', run: () => runNoopRetention(dependencies) },
        { name: 'progression_restraint', suite: 'progression-mechanical', run: () => runRestraint(dependencies) },
        { name: 'progression_effect', suite: 'progression', run: endpoint => runEffect(dependencies, endpoint) },
    ];
}
