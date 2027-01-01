import { setTimeout as wait } from 'node:timers/promises';
import { createHash } from 'node:crypto';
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
        options: { siteIds: Array.isArray(siteId) ? siteId : [siteId], advanceMinutes, lookback: 0,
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

function jobMetrics(run, kind) {
    const jobs = Array.isArray(run?.jobs) ? run.jobs : [];
    const job = kind === 'world-progression'
        ? jobs.find(row => row.kind === 'world-progression' && Number(row.attempts) > 0)
            || jobs.find(row => row.kind === 'world-progression')
            || jobs.find(row => row.kind === 'world-progression-recheck' && Number(row.attempts) > 0)
            || jobs.find(row => row.kind === 'world-progression-recheck')
        : jobs.find(row => row.kind === kind);
    return {
        id: job?.id || null, kind: job?.kind || null, status: job?.status || 'missing', attempts: job?.attempts ?? null,
        error: job?.error || null, output: job?.output || null,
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

function worldTelemetry({ fx, stage, run, trace }, { strict = false } = {}) {
    const job = jobMetrics(run, 'world-progression');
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

function baselineSnapshot(fx, siteIds) {
    return {
        maps: Object.fromEntries(siteIds.map(siteId => {
            const document = fx.lore.getMap(siteId).document;
            return [siteId, { sha256: hashJson(document),
                identityInsensitiveSha256: hashJson(canonicalMapDocument(document)), document }];
        })),
        trackerMemo: fx.state.getComponent('campaign', fx.chat.chatId, 'tracker').value.currentMemo,
        mapComponent: structuredClone(fx.state.getComponent('campaign', fx.chat.chatId, 'map')),
        schedulerComponent: structuredClone(fx.state.getComponent('campaign', fx.chat.chatId, 'scheduler')),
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

function soakPass({ group, result, job, resolve, passIndex, stage }) {
    const initialRequest = group.prompts[0];
    const entries = group.trace;
    const metrics = metricsForEntries(entries);
    const transaction = transactionForEntries(entries);
    const operations = Array.isArray(transaction.operations) ? transaction.operations : [];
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
        deliveredReportBlockSha256: hashText(reportBlock(initialRequest)),
        reportExcerptChars: reportExcerptChars(initialRequest),
        selfReportedOutcomes: Array.isArray(transaction.report_outcomes) ? transaction.report_outcomes : [],
        operationCounts,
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

function soakSiteDay({ fx, site, beforeMap, passes, expectedReportId, world, reportExpected = false }) {
    const afterMap = fx.lore.getMap(site.entryId).document;
    const memory = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
    const ownPasses = passes.filter(pass => pass.siteId === site.entryId);
    ownPasses.forEach((pass, index) => { pass.sitePassIndex = index; });
    const deliveredReportIds = [...new Set(ownPasses.flatMap(pass => pass.deliveredReportIds))];
    const deliveryPassIndices = expectedReportId
        ? ownPasses.filter(pass => pass.deliveredReportIds.includes(expectedReportId)).map(pass => pass.passIndex)
        : [];
    const deliveryMatched = reportExpected
        ? Boolean(expectedReportId && deliveryPassIndices.length)
        : ownPasses.every(pass => pass.deliveredReportIds.length === 0);
    return {
        siteId: site.entryId, siteRoot: site.siteRoot, passCount: ownPasses.length, passes: ownPasses,
        mapDiffScope: 'day-site-all-executor-passes-and-arrival-processing',
        mapDiff: mapDiff(beforeMap, afterMap),
        identityInsensitiveMapDiff: mapDiff(canonicalMapDocument(beforeMap), canonicalMapDocument(afterMap)),
        finalMap: afterMap,
        deliveredReportIds, deliveryMatched, deliveryPassIndices,
        allPassDeliveryMatched: reportExpected
            ? Boolean(expectedReportId && ownPasses.length > 0
                && ownPasses.every(pass => pass.deliveredReportIds.includes(expectedReportId)))
            : deliveryMatched,
        deliveryEvaluable: Boolean(reportExpected && expectedReportId && ownPasses.length),
        sameTickDelivery: ownPasses.some(pass => Boolean(world?.reportId
            && pass.deliveredReportIds.includes(world.reportId))),
        expectedReportStamp: expectedReportId
            ? applicationStamps(fx, site.entryId)[expectedReportId] || null : null,
        reportApplications: applicationStamps(fx, site.entryId),
        pendingReportIds: pendingReportIds(fx, site.entryId),
        threads: structuredClone(memory.mapEvolutionThreadsBySite?.[site.entryId] || []),
        backlog: structuredClone((memory.mapEvolutionBacklogBySite?.[site.entryId] || []).slice(-3)),
    };
}

function scriptedSoak(request, stage, scenario = '', scenarioState = {}) {
    if (request.purpose === 'world-progression') {
        return reportText(Number(stage.match(/-d(\d+)-/)?.[1] || 0));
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

function aggregateSoak(pairs, daysPerArm) {
    const sumNullable = (rows, key) => {
        const values = rows.map(row => row[key]).filter(value => Number.isFinite(value));
        return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
    };
    const siteCellsForDay = day => {
        const ids = day.requestedSiteIds || (day.sites || []).map(site => site.siteId);
        return ids.map(siteId => (day.sites || []).find(site => site.siteId === siteId) || {
            siteId, siteRoot: null, passCount: 0, passes: [], deliveredReportIds: [],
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
            daysAttempted: days.length,
            daysCompleted: days.filter(day => day.contractPassed).length,
            siteDays: siteDays.length,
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

async function runSoak({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt }, endpoint) {
    const pairCount = Number(args.runs || 1), daysPerArm = Number(args.days || 5);
    if (!Number.isSafeInteger(pairCount) || pairCount < 1 || pairCount > 20
        || !Number.isSafeInteger(daysPerArm) || daysPerArm < 1 || daysPerArm > 365) {
        throw new Error('Expected --runs 1..20 and --days 1..365 for progression_soak.');
    }
    const armNames = ['control-a', 'control-b', 'treatment'];
    const rotate = offset => armNames.map((_, index) => armNames[(index + offset) % armNames.length]);
    const pairs = [];
    for (let pairIndex = 1; pairIndex <= pairCount; pairIndex++) {
        const states = {};
        const siteIds = [];
        const initialize = async name => {
            const fx = createFixture({ observer: true });
            configureFixture(fx, `soak-${pairIndex}-${name}`);
            const ids = [fx.strongholdId, fx.villageId, fx.undercroftId];
            if (!siteIds.length) siteIds.push(...ids);
            const trace = [], prompts = [], stageRef = { current: '' };
            const arm = { fx, trace, prompts, stageRef, baseline: baselineSnapshot(fx, ids),
                days: [], initialWorld: null, initialPostWorld: null, initialStateDelta: null,
                initialRejections: [], initialReportMapNeutral: null, stopped: null };
            const scenarioState = {};
            arm.provider = makeProvider({ args, endpoint, trace, prompts, stageRef, makeLiveProvider,
                extractCorrectionExcerpt,
                scripted: (request, stage) => scriptedSoak(request, stage, args['soak-scenario'] || '', scenarioState),
                stageForRequest: siteStageFor(fx) });
            states[name] = arm;
            if (name !== 'treatment') return;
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
            const baselineEquivalence = {
                allEqual: siteIds.every(siteId => new Set(Object.values(states).map(arm =>
                    arm.baseline.maps[siteId].sha256)).size === 1)
                    && siteIds.every(siteId => new Set(Object.values(states).map(arm =>
                        arm.baseline.maps[siteId].identityInsensitiveSha256)).size === 1)
                    && new Set(Object.values(states).map(arm => arm.baseline.trackerMemo)).size === 1
                    && new Set(Object.values(states).map(arm => hashJson(arm.baseline.mapComponent.value))).size === 1
                    && new Set(Object.values(states).map(arm => hashJson(arm.baseline.schedulerComponent.value))).size === 1,
                siteIds: [...siteIds],
                trackerMemosEqual: new Set(Object.values(states).map(arm => arm.baseline.trackerMemo)).size === 1,
                mapComponentsEqual: new Set(Object.values(states).map(arm =>
                    hashJson(arm.baseline.mapComponent.value))).size === 1,
                schedulerComponentsEqual: new Set(Object.values(states).map(arm =>
                    hashJson(arm.baseline.schedulerComponent.value))).size === 1,
            };
            for (let day = 1; day <= daysPerArm; day++) {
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
                    const previousWorld = arm.days.at(-1)?.world || arm.initialWorld;
                    const expectedReportId = name === 'treatment' ? previousWorld?.reportId || null : null;
                    try {
                        const queued = queueSimulation(fx, siteIds, stage, { worldReport: name === 'treatment' });
                        const { run, rejections } = await executeRun(fx, queued, arm.provider,
                            { args, trace, stage, prompts });
                        const world = name === 'treatment'
                            ? worldTelemetry({ fx, stage, run, trace }, { strict: true }) : null;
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
                            passIndex: index, stage }));
                        const passJoinPassed = Boolean(mapJob.id) && groups.length === executorResults.length
                            && passes.every(pass => pass.joinValid && pass.telemetryComplete
                                && !pass.startedWithCorrection && pass.operationIdMatch !== false);
                        const sites = siteIds.map(siteId => soakSiteDay({ fx,
                            site: siteContext(fx, siteId).site, beforeMap: beforeMaps[siteId], passes,
                            expectedReportId, world, reportExpected: name === 'treatment' }));
                        const coveragePassed = sites.every(site => site.passCount > 0);
                        const trackerRevisionDelta = fx.state.getComponent('campaign', fx.chat.chatId, 'tracker').revision - trackerRevision;
                        const jobStatus = run.jobs.map(job => ({ id: job.id, kind: job.kind,
                            status: job.status, attempts: job.attempts }));
                        const executionPassed = run.status === 'finalized' && trackerRevisionDelta === 1
                            && mapJob.status === 'succeeded' && jobStatus.length > 0
                            && jobStatus.every(job => job.status === 'succeeded');
                        const worldJoinPassed = name !== 'treatment' || world?.reportJoinValid === true;
                        const controlLeakagePassed = name === 'treatment'
                            || sites.every(site => site.deliveredReportIds.length === 0);
                        const contractPassed = executionPassed && passJoinPassed && coveragePassed
                            && worldJoinPassed && controlLeakagePassed;
                        const deliveryPassed = name === 'treatment'
                            ? sites.every(site => site.deliveryMatched) : controlLeakagePassed;
                        const row = { day, stage, order, runStatus: run.status, jobStatus, trackerRevisionDelta,
                            requestedSiteIds: [...siteIds], expectedReportId, world, mapEvolutionJob: mapJob,
                            enrouteCallIds: enroute.map(request => request.callId),
                            finalDurableAttempt, durableAttemptSummaries,
                            executionPassed, passJoinPassed, coveragePassed, worldJoinPassed,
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
                    } catch (error) {
                        arm.days.push({ day, stage, order, runStatus: 'queue-error', jobStatus: [],
                            trackerRevisionDelta: null, requestedSiteIds: [...siteIds],
                            expectedReportId, world: null, sites: [], passes: [],
                            rejections: [], executionPassed: false, passJoinPassed: false,
                            finalDurableAttempt: null, durableAttemptSummaries: [],
                            coveragePassed: false, worldJoinPassed: false,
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
            for (let day = 1; day <= daysPerArm; day++) {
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
            const finalComparisonValid = finalLeft?.day === daysPerArm && finalRight?.day === daysPerArm;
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
                    days: arm.days, stopped: arm.stopped, finalMapHashes: mapHashes(arm.fx, siteIds),
                    finalIdentityInsensitiveMapHashes: identityInsensitiveMapHashes(arm.fx, siteIds),
                    trace: arm.trace, prompts: arm.prompts }];
            }));
            const longitudinalPromptComparabilityPassed = passPromptComparisons.every(row => !row.comparable
                || (row.controlExact && row.treatmentNormalized && row.systemPromptsEqual && row.toolsEqual));
            const executionAndBaselinePassed = baselineEquivalence.allEqual
                && states.treatment.initialReportMapNeutral !== false
                && states.treatment.initialWorld?.reportJoinValid === true
                && initialPromptComparison.comparable && initialPromptComparison.controlExact
                && initialPromptComparison.treatmentNormalized && initialPromptComparison.systemPromptsEqual
                && initialPromptComparison.toolsEqual
                && armNames.every(name => !states[name].stopped && states[name].days.length === daysPerArm
                    && states[name].days.every(day => day.contractPassed && day.deliveryPassed));
            const passed = executionAndBaselinePassed;
            pairs.push({ pair: pairIndex, initialOrder, baselineEquivalence,
                initialPromptComparison, longitudinalPromptComparabilityPassed,
                executionAndBaselinePassed, evidenceScope: 'initial treatment-package baseline plus longitudinal mediators; not report-only identification',
                promptIsolation, passPromptComparisons, controlNull, passed, arms });
        } finally {
            for (const arm of Object.values(states)) arm.fx.cleanup();
        }
    }
    const aggregate = aggregateSoak(pairs, daysPerArm);
    const passed = pairs.every(pair => pair.passed);
    return { name: 'progression_soak', suite: 'progression', dryRun: Boolean(args['dry-run']),
        model: endpoint?.model || null, passed, pairs, aggregate,
        consoleSummary: { name: 'progression_soak', dryRun: Boolean(args['dry-run']),
            model: endpoint?.model || null, passed, aggregate,
            pairs: pairs.map(pair => ({ pair: pair.pair, passed: pair.passed,
                baselineEquivalent: pair.baselineEquivalence.allEqual,
                initialPromptComparison: pair.initialPromptComparison,
                longitudinalPromptComparabilityPassed: pair.longitudinalPromptComparabilityPassed,
                executionAndBaselinePassed: pair.executionAndBaselinePassed,
                promptIsolation: pair.promptIsolation,
                controlNull: pair.controlNull,
                days: Object.fromEntries(armNames.map(name => [name, pair.arms[name].days.length])),
                stopped: Object.fromEntries(armNames.filter(name => pair.arms[name].stopped)
                    .map(name => [name, pair.arms[name].stopped])) })) } };
}

export function progressionCases(dependencies) {
    return [
        { name: 'progression_automatic', suite: 'progression-mechanical', run: () => runAutomatic(dependencies) },
        { name: 'progression_delivery', suite: 'progression-mechanical', run: () => runDelivery(dependencies) },
        { name: 'progression_noop_retention', suite: 'progression-mechanical', run: () => runNoopRetention(dependencies) },
        { name: 'progression_noop_materialized', suite: 'progression-mechanical', run: () => runNoopMaterialized(dependencies) },
        { name: 'progression_restraint', suite: 'progression-mechanical', run: () => runRestraint(dependencies) },
        { name: 'progression_effect', suite: 'progression', run: endpoint => runEffect(dependencies, endpoint) },
        { name: 'progression_soak', suite: 'progression', run: endpoint => runSoak(dependencies, endpoint) },
    ];
}
