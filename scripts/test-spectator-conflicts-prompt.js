/* eslint-env node */
// Direct (Spectator) mode conflict/stall torture suite.
//
// Headless CLI harness that drives the REAL production stack against disposable
// SQLite roots: AppStateRepository, ChatStateRepository, MultihogRepository,
// GenerationCoordinator, the spectator-service functions, the real browser client
// (spectator-client.js) through a thin async fetch adapter returning native
// Response objects with production-like error JSON, and the real
// createSpectatorController. No revision check is faked and no validator is
// weakened; every 409 is produced by production code paths.
//
// Default mode is deterministic and offline (scripted provider). --live switches
// model dispatch to a local OpenAI-compatible endpoint discovered via /models.
//
// Usage:
//   node scripts/test-spectator-conflicts-prompt.js [--offline] [--dry-run] [--case <name>]...
//       [--retries <n=1>] [--cot] [--save] [--seed <n>] [--fuzz-turns <n=15>]
//       [--watchdog-ms <n=30000>] [--latency-ms <n>] [--live --base-url http://127.0.0.1:8080/v1 [--model <id>]]
//
// Exit code is nonzero when any scenario ends with violations. Nothing is committed.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(path.resolve(import.meta.dirname, '../config.yaml'));

const {
    createFixture,
    createRecorder,
    neutralizeBrowserGlobals,
} = await import('./spectator-conflicts-harness.js');
const { scenarios, captureRequestContracts } = await import('./spectator-conflicts-scenarios.js');

const { values: options } = parseArgs({
    options: {
        'dry-run': { type: 'boolean' },
        case: { type: 'string', multiple: true },
        retries: { type: 'string', default: '1' },
        cot: { type: 'boolean' },
        save: { type: 'boolean' },
        seed: { type: 'string', default: '42' },
        'fuzz-turns': { type: 'string', default: '15' },
        'watchdog-ms': { type: 'string', default: '30000' },
        'latency-ms': { type: 'string', default: '0' },
        live: { type: 'boolean' },
        offline: { type: 'boolean' },
        'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
        model: { type: 'string' },
    },
});

function integer(name, minimum) {
    const value = Number(options[name]);
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`Invalid --${name}`);
    return value;
}

const retries = integer('retries', 0);
const seed = integer('seed', 0);
const fuzzTurns = integer('fuzz-turns', 1);
const watchdogMs = integer('watchdog-ms', 100);
const latencyMs = integer('latency-ms', 0);
const dry = Boolean(options['dry-run']);
const live = Boolean(options.live) && !options.offline;
const baseUrl = options['base-url'].replace(/\/+$/, '');

function selectScenarios() {
    if (!options.case?.length) return scenarios;
    return options.case.map(name => {
        const found = scenarios.find(scenario => scenario.name === name);
        if (!found) throw new Error(`Unknown --case name: ${name}. Available: ${scenarios.map(s => s.name).join(', ')}`);
        return found;
    });
}

async function discoverLiveModel() {
    let response;
    try {
        response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(10000) });
    } catch (error) {
        throw new Error(`Model discovery at ${baseUrl}/models failed: ${error?.cause?.message || error?.message}. Start a local OpenAI-compatible server or run without --live.`);
    }
    if (!response.ok) throw new Error(`Model discovery failed with HTTP ${response.status}`);
    const discovery = await response.json();
    const models = discovery?.data || discovery?.models || [];
    const first = models[0] || {};
    const model = options.model || models.find(item => item.status?.value === 'loaded')?.id || first.id;
    if (!model) throw new Error('No model discovered at ' + baseUrl + '/models');
    const slots = discovery?.slots ?? first.slots ?? first.basalt?.slots ?? first.meta?.slots ?? null;
    return { model, slots: Number.isSafeInteger(Number(slots)) && Number(slots) > 0 ? Number(slots) : null, raw: discovery };
}

async function createAttemptContext(scenario, attempt, liveModel, forceOffline = false) {
    const attemptSeed = seed + attempt * 1000;
    const recorder = createRecorder(scenario.name);
    const providerBehavior = { latencyMs };
    // Scripted and live dispatch both pass through these hooks. Provider
    // start/delta/done activity is simulation progress; HTTP status polling is
    // deliberately excluded by the recorder's watchdog accounting.
    const onDispatch = providerBehavior.onDispatch;
    const onEvent = providerBehavior.onEvent;
    providerBehavior.onDispatch = (request, record) => {
        recorder.lastProgressAt = Date.now();
        return onDispatch?.(request, record);
    };
    providerBehavior.onEvent = (event, entry) => {
        recorder.lastProgressAt = Date.now();
        return onEvent?.(event, entry);
    };
    let provider = null;
    let profileSpec = null;
    if (live && !forceOffline) {
        const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
        const dispatch = createProviderDispatcher({ logProviderTraffic: false, readSecret: () => '' });
        const slots = liveModel?.slots ?? null;
        const sequential = !(Number(slots) > 1);
        let queue = Promise.resolve();
        // Gate/fault injection remains deterministic in live mode. The lock covers
        // the complete stream, so a single local slot never receives parallel bursts.
        provider = {
            calls: [],
            transcript: [],
            behavior: providerBehavior,
            async* dispatch(request) {
                let release = null;
                if (sequential) {
                    const previous = queue;
                    queue = new Promise(resolve => { release = resolve; });
                    await previous;
                }
                const record = { purpose: request.purpose, runId: request.runId || null, jobId: request.jobId || null, at: Date.now() };
                const entry = {
                    purpose: request.purpose,
                    runId: request.runId || null,
                    jobId: request.jobId || null,
                    messages: request.messages || [],
                    tools: request.tools || [],
                    events: [],
                };
                provider.calls.push(record);
                provider.transcript.push(entry);
                recorder.lastProgressAt = Date.now();
                try {
                    providerBehavior.onDispatch?.(request, record);
                    const latency = typeof providerBehavior.latencyMs === 'object' && providerBehavior.latencyMs !== null
                        ? providerBehavior.latencyMs[request.purpose] : providerBehavior.latencyMs;
                    if (Number(latency) > 0) await new Promise(resolve => setTimeout(resolve, Number(latency)));
                    const gate = providerBehavior.holds?.[request.purpose]
                        || (request.purpose === 'Spectator Pilot' ? providerBehavior.holdPilot : null)
                        || (request.purpose === 'narrator' ? providerBehavior.holdNarrator : null);
                    if (gate) await gate.promise;
                    const failure = providerBehavior.failPurposes?.[request.purpose]
                        ?? (request.purpose === 'Spectator Pilot' ? providerBehavior.failPilot : null)
                        ?? (request.purpose === 'narrator' ? providerBehavior.failNarrator : null);
                    if (failure) throw typeof failure === 'function' ? failure(request) : failure;
                    // Forward every event unchanged, including reasoning_content.
                    for await (const event of dispatch.dispatch(request)) {
                        recorder.lastProgressAt = Date.now();
                        entry.events.push(event);
                        providerBehavior.onEvent?.(event, entry);
                        yield event;
                    }
                } finally {
                    release?.();
                }
            },
        };
        profileSpec = {
            name: 'Spectator Conflicts Live',
            provider: 'custom',
            // Deliberately no max_tokens/max_completion_tokens cap by default.
            config: { model: liveModel.model, endpoint: `${baseUrl}/chat/completions` },
            secretRefs: {},
        };
    }
    const fixture = createFixture({
        seed: attemptSeed,
        providerBehavior,
        provider,
        profileSpec,
    });
    return {
        scenario: scenario.name,
        attempt,
        fixture,
        recorder,
        metrics: { firstShotCommits: 0, retryRecoveredCommits: 0 },
        options: {
            seed: attemptSeed, fuzzTurns, watchdogMs, latencyMs, cot: Boolean(options.cot), dry, live: live && !forceOffline, retries,
            liveSlots: forceOffline ? null : liveModel?.slots ?? null,
        },
        finalInspect: null,
        finalSession: null,
    };
}

async function runScenario(scenario, liveModel) {
    const attempts = [];
    let passed = true;
    for (let attempt = 0; attempt <= retries; attempt++) {
        const ctx = await createAttemptContext(scenario, attempt, liveModel);
        const started = performance.now();
        let watchdogFired = false;
        const watchdog = setInterval(() => {
            if (watchdogFired || Date.now() - ctx.recorder.lastProgressAt < watchdogMs) return;
            watchdogFired = true;
            ctx.recorder.violation(`watchdog: no Pilot, commit, Narrator, or clean pause progress for ${watchdogMs}ms`);
            try { ctx.fixture.coordinator.stop(); } catch { /* best effort */ }
            const behavior = ctx.fixture.provider?.behavior || {};
            behavior.holdPilot?.release?.();
            behavior.holdNarrator?.release?.();
            for (const gate of Object.values(behavior.holds || {})) gate?.release?.();
        }, Math.min(1000, Math.max(50, Math.floor(watchdogMs / 4))));
        watchdog.unref?.();
        try {
            await scenario.run(ctx);
        } catch (error) {
            ctx.recorder.violation(`scenario threw: ${error?.code || error?.message}`, {
                stack: String(error?.stack || '').split('\n').slice(0, 4).join(' | '),
            });
        } finally {
            clearInterval(watchdog);
            const behavior = ctx.fixture.provider?.behavior || {};
            behavior.holdPilot?.release?.();
            behavior.holdNarrator?.release?.();
            for (const gate of Object.values(behavior.holds || {})) gate?.release?.();
            try { ctx.fixture.close(); } catch { /* best effort */ }
        }
        // A green scenario has already asserted its required recovery or
        // fail-closed cleanup. Label otherwise-unattributed expected rejections
        // honestly; failing attempts retain "unresolved" for investigation.
        if (!ctx.recorder.violations.length) {
            for (const conflict of ctx.recorder.conflicts) {
                if (!conflict.recovery) conflict.recovery = 'expected rejection; scenario recovery/cleanup assertions passed';
            }
        }
        attempts.push({
            attempt: attempt + 1,
            ms: Math.round(performance.now() - started),
            violations: ctx.recorder.violations,
            conflicts: ctx.recorder.conflicts,
            counters: ctx.recorder.counters,
            metrics: ctx.metrics,
            transcript: ctx.fixture.provider?.transcript || [],
            ops: ctx.recorder.ops.length,
            notes: ctx.recorder.notes,
            finalInspect: ctx.finalInspect,
            detachedInspect: ctx.detachedInspect || null,
            detachedManualInspect: ctx.detachedManualInspect || null,
            finalSession: ctx.finalSession ? {
                status: ctx.finalSession.status,
                revision: ctx.finalSession.revision,
                turnsCompleted: ctx.finalSession.turnsCompleted,
                authorityEpoch: ctx.finalSession.authorityEpoch,
            } : null,
        });
        if (ctx.recorder.violations.length) passed = false;
        else if (passed) break;
    }
    const firstShot = Boolean(attempts[0] && attempts[0].violations.length === 0);
    return {
        name: scenario.name,
        description: scenario.description,
        passed,
        firstShot,
        retryRecovered: !firstShot && Boolean(attempts.at(-1) && attempts.at(-1).violations.length === 0),
        attempts,
    };
}

function summarizeConflicts(results) {
    const all = results.flatMap(result => result.attempts.flatMap(attempt => attempt.conflicts));
    const groups = new Map();
    for (const conflict of all) {
        const key = `${conflict.code || 'UNKNOWN'}|${conflict.reason || '-'}`;
        if (!groups.has(key)) groups.set(key, { code: conflict.code, reason: conflict.reason, count: 0, ops: new Set() });
        const group = groups.get(key);
        group.count++;
        group.ops.add(conflict.op);
    }
    return { total: all.length, groups: [...groups.values()].map(group => ({ ...group, ops: [...group.ops] })), all };
}

async function main() {
    const restoreGlobals = neutralizeBrowserGlobals();
    const selected = selectScenarios();
    let liveModel = null;
    if (live && !dry) {
        try {
            liveModel = await discoverLiveModel();
        } catch (error) {
            restoreGlobals();
            console.error(error.message);
            process.exitCode = 2;
            return;
        }
        console.log(`Live mode: model ${liveModel.model} via ${baseUrl} (slots=${liveModel.slots ?? 'unknown; sequential'})`);
    }
    console.log(`Spectator conflicts torture suite: ${selected.length} scenario(s), seed ${seed}, retries ${retries}, fuzz-turns ${fuzzTurns}, latency-ms ${latencyMs}, ${dry ? 'dry-run (request contracts only)' : live ? 'LIVE' : 'offline deterministic'}`);
    if (dry) console.log('Dry run: no torture scenarios and no LLM endpoint calls; captures real system/user payloads and tool schemas.');

    const results = [];
    if (dry) {
        const ctx = await createAttemptContext(selected[0], 0, null, true);
        const started = performance.now();
        try {
            await captureRequestContracts(ctx);
            console.log('Dry run request contracts:');
            console.log(JSON.stringify(ctx.dryRunContracts || [], null, 2));
        } catch (error) {
            ctx.recorder.violation(`dry-run threw: ${error?.code || error?.message}`);
        } finally {
            try { ctx.fixture.close(); } catch { /* best effort */ }
        }
        const attempt = {
            attempt: 1,
            ms: Math.round(performance.now() - started),
            violations: ctx.recorder.violations,
            conflicts: ctx.recorder.conflicts,
            counters: ctx.recorder.counters,
            metrics: ctx.metrics,
            transcript: ctx.fixture.provider?.transcript || [],
            ops: ctx.recorder.ops.length,
            notes: ctx.recorder.notes,
            finalInspect: ctx.finalInspect,
            finalSession: ctx.finalSession,
        };
        results.push({
            name: 'request-contracts',
            description: `Real request contracts for: ${selected.map(scenario => scenario.name).join(', ')}`,
            passed: ctx.recorder.violations.length === 0,
            firstShot: ctx.recorder.violations.length === 0,
            attempts: [attempt],
            attemptLimit: 1,
            dryRunContracts: ctx.dryRunContracts || [],
        });
    } else {
        for (const scenario of selected) {
            if (live && scenario.liveSupport === 'skip') {
                console.log(`- ${scenario.name}: skipped in live mode`);
                results.push({ name: scenario.name, description: scenario.description, passed: true, firstShot: true, skipped: true, attempts: [] });
                continue;
            }
            process.stdout.write(`- ${scenario.name} ... `);
            const result = await runScenario(scenario, liveModel);
            results.push(result);
            const last = result.attempts.at(-1);
            console.log(`${result.passed ? 'PASS' : 'FAIL'}${result.firstShot ? ' (first shot)' : ` (after ${result.attempts.length} attempts)`} ${last?.ms ?? 0}ms, ${last?.ops ?? 0} ops, ${last?.conflicts?.length ?? 0} conflicts, ${last?.violations?.length ?? 0} violations`);
            for (const violation of last?.violations || []) console.log(`    violation: ${violation.message}`);
            if (options.cot) for (const note of last?.notes || []) console.log(`    note: ${note}`);
        }
    }

    // ---- Report ----
    const conflictSummary = summarizeConflicts(results);
    const totals = {
        zombieRunningCount: 0, staleCommitCount: 0, duplicateTurnCount: 0, pauseConflictCount: 0,
        maxRecoveryMs: 0, conflicts409: 0, ops: 0, firstShotOps: 0, retriedOps: 0,
        firstShotCommits: 0, retryRecoveredCommits: 0,
    };
    for (const result of results) {
        for (const attempt of result.attempts) {
            for (const key of Object.keys(totals)) {
                if (key === 'maxRecoveryMs') totals[key] = Math.max(totals[key], attempt.counters[key] || 0);
                else if (key === 'firstShotCommits' || key === 'retryRecoveredCommits') totals[key] += attempt.metrics?.[key] || 0;
                else totals[key] += attempt.counters[key] || 0;
            }
        }
    }

    console.log('\n==== Spectator conflicts report ====');
    console.log('Scenario results (firstShot vs retries):');
    for (const result of results) {
        console.log(`  ${result.passed ? 'PASS' : 'FAIL'} ${result.name}: firstShot=${result.firstShot} retryRecovered=${Boolean(result.retryRecovered)} attempts=${result.attempts.length}/${result.attemptLimit ?? retries + 1}${result.skipped ? ' (skipped live)' : ''}`);
    }
    console.log(`\nOperations: ${totals.ops} total, ${totals.firstShotOps} first-shot, ${totals.retriedOps} retried`);
    console.log(`Conflicts: ${conflictSummary.total} total 409s`);
    for (const group of conflictSummary.groups) {
        console.log(`  ${group.count}x ${group.code} reason=${group.reason} ops=${group.ops.join(',')}`);
    }
    console.log('\nAll 409s with endpoint/status/code/details.reason/seam/recovery:');
    for (const conflict of conflictSummary.all) {
        console.log(`  [${conflict.scenario}] ${conflict.endpoint || conflict.op} HTTP ${conflict.status || conflict.httpStatus} ${conflict.code} reason=${JSON.stringify(conflict.reason)} seam=${JSON.stringify(conflict.injectionSeam || null)} recovery=${JSON.stringify(conflict.recovery || 'unresolved')} details=${JSON.stringify(conflict.details)}`);
    }
    console.log('\nMetrics:');
    console.log(`  zombieRunningCount=${totals.zombieRunningCount} staleCommitCount=${totals.staleCommitCount} duplicateTurnCount=${totals.duplicateTurnCount} pauseConflictCount=${totals.pauseConflictCount} maxRecoveryMs=${totals.maxRecoveryMs}`);
    console.log(`  commits: firstShot=${totals.firstShotCommits} retryRecovered=${totals.retryRecoveredCommits}`);
    console.log('\nFinal DB state per scenario (last attempt):');
    for (const result of results) {
        const inspect = result.attempts.at(-1)?.finalInspect;
        if (!inspect) continue;
        console.log(`  ${result.name}:`);
        console.log(`    session: ${JSON.stringify(inspect.session)}`);
        console.log(`    chat: ${JSON.stringify(inspect.chat)} messages=${inspect.messageCount} spectator=${inspect.spectatorMessageCount}`);
        console.log(`    generationRuns: ${inspect.generationRuns.map(run => run.status).join(',') || '(none)'}`);
        console.log(`    utilityRuns: ${inspect.utilityRuns.map(run => run.status).join(',') || '(none)'}`);
        console.log(`    jobs: ready=${inspect.jobs.generationReady} failed=${JSON.stringify(inspect.jobs.failed)} pending=${inspect.jobs.requiredPending}`);
        console.log(`    zombies=${JSON.stringify(inspect.zombies)} duplicates=${JSON.stringify(inspect.duplicates)}`);
        const detached = result.attempts.at(-1)?.detachedInspect;
        if (detached) {
            console.log(`    detached-job fixture: session=${JSON.stringify(detached.session)} utilityRuns=${detached.utilityRuns.map(run => run.status).join(',')}`);
        }
        const detachedManual = result.attempts.at(-1)?.detachedManualInspect;
        if (detachedManual) {
            console.log(`    detached-manual fixture: session=${JSON.stringify(detachedManual.session)} generationRuns=${detachedManual.generationRuns.map(run => `${run.id}:${run.status}`).join(',')}`);
        }
    }

    const failed = results.filter(result => !result.passed);
    console.log(`\n${failed.length ? `FAILED: ${failed.map(result => result.name).join(', ')}` : 'All scenarios passed.'}`);

    if (options.save) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const evidencePath = path.resolve(import.meta.dirname, `spectator-conflicts-evidence-${stamp}.json`);
        fs.writeFileSync(evidencePath, JSON.stringify({
            createdAt: new Date().toISOString(),
            node: process.version,
            mode: live ? 'live' : 'offline',
            baseUrl: live ? baseUrl : null,
            model: liveModel?.model || null,
            slots: liveModel?.slots ?? null,
            seed, retries, fuzzTurns, watchdogMs, latencyMs, dry,
            results,
            dryRunContracts: results.flatMap(result => result.dryRunContracts || []),
            conflictSummary: { total: conflictSummary.total, groups: conflictSummary.groups },
            totals,
        }, null, 2) + '\n');
        console.log(`Evidence written to ${evidencePath}`);
    }

    restoreGlobals();
    if (failed.length) process.exitCode = 1;
}

await main();
