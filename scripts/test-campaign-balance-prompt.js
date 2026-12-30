#!/usr/bin/env node
/**
 * Campaign-balancing harness for Multihog.
 *
 * Runs full campaign scenarios through the production generation pipeline
 * against disposable SQLite databases, measuring balance metrics (HP loss,
 * resource depletion, combat outcomes, defeat rates) across seeded runs.
 *
 * Use this to evaluate whether shipped campaign content is appropriately
 * tuned for a given party power level, and to test map adjustments
 * (creature counts, champion presence, threat tiers) before shipping.
 *
 * Examples:
 *   node scripts/test-campaign-balance-prompt.js --dry-run
 *   node scripts/test-campaign-balance-prompt.js --case L5-stock-full-push --runs 3 --save
 *   node scripts/test-campaign-balance-prompt.js --suite variants --runs 5
 *   node scripts/test-campaign-balance-prompt.js --suite power-curve --runs 3 --cot
 *
 * OpenRouter (cloud endpoint):
 *   OPENROUTER_API_KEY=sk-or-... node scripts/test-campaign-balance-prompt.js \
 *     --openrouter --model deepseek/deepseek-v4.1-flash --or-provider Morph \
 *     --case L5-stock-full-push --runs 3 --save
 *
 * The original spatial navigation dyno (scripts/test-spatial-navigation-prompt.js)
 * is untouched. This harness shares its infrastructure patterns but scores
 * balance outcomes instead of spatial footer accuracy.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { setConfigFilePath } from '../src/util.js';
import { scenarios } from './campaign-balance-cases.js';
import { parseMemo, memoDelta, aggregateCampaign, isCombatActive } from './campaign-balance-metrics.js';
import { pilotSystemPrompt, buildPilotPrompt, detectPilotLoop, memoSummaryForPilot, PILOT_PERSONALITIES } from './campaign-balance-pilot.js';
import { GENERATION_AGENT_KINDS } from '../src/multihog/generation-profile-selection.js';

setConfigFilePath(path.resolve(import.meta.dirname, '../config.yaml'));
const { GenerationCoordinator } = await import('../src/multihog/generation-coordinator.js');
const { createProviderDispatcher, normalizeProviderReasoning } = await import('../src/multihog/provider-dispatch.js');
const { balanceFixture, balanceSnapshot, seededMessages, field } = await import('./campaign-balance-fixture.js');

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

const { values: options } = parseArgs({ options: {
    'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
    model: { type: 'string' },
    'reasoning-effort': { type: 'string' },
    'agent-reasoning-effort': { type: 'string', multiple: true },
    case: { type: 'string', multiple: true },
    suite: { type: 'string' },
    'dry-run': { type: 'boolean' },
    cot: { type: 'boolean' },
    runs: { type: 'string', default: '1' },
    seed: { type: 'string', default: '42' },
    retries: { type: 'string', default: '1' },
    turns: { type: 'string' },
    output: { type: 'string' },
    summarize: { type: 'string' },
    save: { type: 'boolean' },
    force: { type: 'boolean' },
    'fail-fast': { type: 'boolean' },
    openrouter: { type: 'boolean', default: false },
    'api-key': { type: 'string' },
    'or-provider': { type: 'string' },
    'pilot-max-turns': { type: 'string', default: '50' },
    'pilot-model': { type: 'string' },
    'pilot-base-url': { type: 'string' },
} });

function integer(name, minimum) {
    const value = Number(options[name]);
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error('Invalid --' + name);
    return value;
}

const openRouter = Boolean(options.openrouter
    || /(?:^|\/\/)(?:[^/]+\.)?openrouter\.ai(?:\/|$)/i.test(String(options['base-url'] || '')));
const apiKey = options['api-key'] || process.env.OPENROUTER_API_KEY || (options['dry-run'] ? 'dry-run-placeholder' : '');
const orProvider = options['or-provider']?.trim() || null;

function parseOrProvider(spec) {
    if (!spec) return null;
    const trimmed = String(spec).trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{')) {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Invalid --or-provider JSON: expected an object.');
        }
        return parsed;
    }
    const order = trimmed.split(',').map(item => item.trim()).filter(Boolean);
    if (!order.length) throw new Error('Invalid --or-provider value.');
    return { order };
}

const openRouterProvider = parseOrProvider(orProvider);

const baseUrl = (openRouter ? 'https://openrouter.ai/api/v1' : options['base-url']).replace(/\/+$/, '');
const reasoningEffort = options['reasoning-effort']?.trim().toLowerCase() || null;
const agentReasoningEfforts = {};
for (const entry of options['agent-reasoning-effort'] || []) {
    const match = /^([a-z][a-z0-9-]*)=([a-z]+)$/.exec(entry.trim());
    const kind = match?.[1];
    const effort = match?.[2];
    if (!kind || !GENERATION_AGENT_KINDS.includes(kind) || !effort
        || normalizeProviderReasoning({ effort }).effort !== effort
        || Object.hasOwn(agentReasoningEfforts, kind)) {
        throw new Error('Invalid --agent-reasoning-effort ' + JSON.stringify(entry)
            + '. Kinds: ' + GENERATION_AGENT_KINDS.join(', ')
            + '; levels: none, minimal, low, medium, high, xhigh, max.');
    }
    agentReasoningEfforts[kind] = effort;
}
if (reasoningEffort && normalizeProviderReasoning({ effort: reasoningEffort }).effort !== reasoningEffort) {
    throw new Error('Invalid --reasoning-effort ' + JSON.stringify(reasoningEffort));
}

const runs = integer('runs', 1);
const seed = integer('seed', 0);
const retries = integer('retries', 0);
const turnLimit = options.turns && integer('turns', 1);
const dry = options['dry-run'];
const promptEpoch = Date.UTC(2026, 0, 1, 8);
const POST_TURN_RETRY_WAIT_LIMIT = 8;

if (openRouter && !apiKey && !dry) {
    throw new Error('OpenRouter requires an API key via --api-key or OPENROUTER_API_KEY.');
}

// ---------------------------------------------------------------------------
// Evidence directory
// ---------------------------------------------------------------------------

const rows = [];
const evidenceRoot = path.resolve(import.meta.dirname, '../docs/campaign-balance-evidence');
const requested = options.summarize || options.output;
if (!requested) fs.mkdirSync(evidenceRoot, { recursive: true });
const directory = requested
    ? path.resolve(path.basename(requested) === requested ? evidenceRoot : '.', requested)
    : fs.mkdtempSync(path.join(evidenceRoot, '.balance-report-'));
fs.mkdirSync(directory, { recursive: true });
const logFile = path.join(directory, 'evidence.jsonl');
if (!options.summarize) {
    if (fs.existsSync(logFile) && !options.force) {
        throw new Error('Refusing to overwrite existing evidence directory without --force: ' + directory);
    }
    fs.closeSync(fs.openSync(logFile, options.force ? 'w' : 'wx'));
}
function emit(row) {
    rows.push(row);
    fs.appendFileSync(logFile, JSON.stringify(row) + '\n');
}

// ---------------------------------------------------------------------------
// Seeded RNG (same pattern as spatial navigation harness)
// ---------------------------------------------------------------------------

function seededRandom(seedString) {
    let state = parseInt(createHash('sha256').update(String(seedString)).digest('hex').slice(0, 8), 16) || 1;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

// ---------------------------------------------------------------------------
// Provider probe — captures outbound requests, injects seed
// ---------------------------------------------------------------------------

function providerProbe(fixture, evidence) {
    return { async* dispatch(request) {
        const observed = {
            purpose: request.purpose, text: '', tools: [],
            scenario: evidence.scenario, run: evidence.run, turn: evidence.turn,
            runId: request.runId || null, jobId: request.jobId || null,
            profileId: request.profile?.id || null,
            profileReasoningEffort: request.profile?.config?.reasoning?.effort || null,
        };
        evidence.calls.push(observed);
        const provider = createProviderDispatcher({
            logProviderTraffic: false,
            async fetchImpl(url, init) {
                const body = JSON.parse(init.body);
                body.seed = evidence.seed;
                if (body.stream) body.stream_options = { ...body.stream_options, include_usage: true };
                observed.wireReasoningEffort = body.reasoning_effort ?? body.reasoning?.effort ?? null;
                const { messages, ...parameters } = body;
                observed.request = { ...parameters, messages: messages.map(({ role, content, name, tool_calls, tool_call_id }) =>
                    ({ role, content, name, tool_calls, tool_call_id })) };
                if (dry) throw new Error('Dry run captured the outbound request.');
                return fetch(url, { ...init, body: JSON.stringify(body) });
            },
        });
        const started = performance.now();
        try {
            for await (const event of provider.dispatch({ ...request, onAccounting(accounting) {
                (observed.accounting ??= {})[accounting.phase] = accounting;
                request.onAccounting?.(accounting);
            } })) {
                if (event.type === 'delta') observed.text += event.text;
                if (event.type === 'tool_call') observed.tools.push({ name: event.name, arguments: event.arguments });
                if (event.type === 'done') observed.finish = event.finishReason;
                if (event.type === 'reasoning' && options.cot) {
                    observed.reasoningCharacters = (observed.reasoningCharacters || 0) + event.text.length;
                }
                yield event;
            }
        } catch (error) {
            observed.error = error.message;
            throw error;
        } finally {
            observed.ms = Math.round(performance.now() - started);
            if (observed.request && !dry && !options.save) delete observed.request;
            if (!dry && observed.accounting?.start && !observed.accounting?.finish) {
                const deadline = Date.now() + 900;
                while (!observed.accounting?.finish && Date.now() < deadline) await delay(10);
            }
            emit({ type: 'provider', scenario: evidence.scenario, run: evidence.run,
                turn: evidence.turn, promptSeed: evidence.promptSeed, ...observed });
        }
    } };
}

// ---------------------------------------------------------------------------
// Turn draining (combat continuation + scheduled retries)
// ---------------------------------------------------------------------------

async function drainTurn(fixture, coordinator, runId, evidence) {
    let waited = 0;
    let lastGranted;
    while (true) {
        await coordinator.waitForIdle();
        const run = fixture.state.getGenerationRun(runId);
        const narrator = run.jobs.find(job => job.kind === 'narrator');
        const count = run.draft?.payload?.combatProgress?.count;
        if (!dry && narrator?.status === 'awaiting_client_tool' && narrator.payload.combatWaiting
            && Number.isSafeInteger(count) && count !== lastGranted) {
            lastGranted = count;
            const { resumed } = fixture.state.setCombatBatchMode(runId, {
                action: 'next', count,
                expectedRevision: fixture.chats.getChat(fixture.chatId).revision,
                mutationId: 'combat-next-' + runId + '-' + count,
            });
            emit({ type: 'combat-continuation', scenario: evidence.scenario,
                run: evidence.run, turn: evidence.turn, count, resumed });
            if (resumed) continue;
        }
        const waiting = run.jobs.filter(job => job.status === 'waiting_retry');
        if (!waiting.length || dry) return run;
        const waitingNarrator = waiting.some(job => job.kind === 'narrator');
        const waitLimit = waitingNarrator ? retries : Math.max(retries, POST_TURN_RETRY_WAIT_LIMIT);
        if (waited >= waitLimit) return run;
        waited++;
        emit({ type: 'scheduled-retry', scenario: evidence.scenario,
            run: evidence.run, turn: evidence.turn, jobs: waiting });
        const next = Math.min(...waiting.map(job => job.nextAttemptAt));
        await delay(Math.max(50, next - Date.now() + 50));
    }
}

// ---------------------------------------------------------------------------
// Per-turn balance result extraction
// ---------------------------------------------------------------------------

function balanceResult(fixture, before, evidence, run) {
    const after = balanceSnapshot(fixture);
    const narration = run.assistantMessage?.payload?.mes || '';
    const delta = memoDelta(before.memo, after.memo);
    const narrator = run.jobs.find(job => job.kind === 'narrator');
    const narratorError = narrator?.error?.code || null;
    const awaitingClientTool = narrator?.status === 'awaiting_client_tool';

    // Determine turn outcome for balance purposes
    let outcome = 'committed';
    if (narratorError) outcome = 'error';
    else if (awaitingClientTool && !run.assistantMessage) outcome = 'awaiting-continuation';
    else if (delta.playerDefeated) outcome = 'defeat';
    else if (!run.assistantMessage) outcome = 'no-commit';

    return {
        type: 'turn', ...evidence, calls: undefined,
        narration,
        outcome,
        narratorError,
        delta,
        memoBefore: before.parsedMemo,
        memoAfter: after.parsedMemo,
        combatActiveBefore: before.combatActive,
        combatActiveAfter: after.combatActive,
        playerHpBefore: before.parsedMemo?.player?.hpCurrent ?? null,
        playerHpAfter: after.parsedMemo?.player?.hpCurrent ?? null,
        playerHpMax: after.parsedMemo?.player?.hpMax ?? null,
        partyHpBefore: before.parsedMemo?.party?.map(m => ({ name: m.name, hp: m.hpCurrent })) ?? [],
        partyHpAfter: after.parsedMemo?.party?.map(m => ({ name: m.name, hp: m.hpCurrent })) ?? [],
        jobs: run.jobs.map(({ id, kind, status, attempts, error, output }) =>
            ({ id, kind, status, attempts, error, output })),
        finalFooter: narration.match(/\(Location:\s*([^)]+)\)/)?.[1] || null,
        accounting: run.providerAccounting,
    };
}

// ---------------------------------------------------------------------------
// Adaptive pilot scenario runner
// ---------------------------------------------------------------------------

const pilotBaseUrl = (options['pilot-base-url'] || baseUrl).replace(/\/+$/, '');
const pilotMaxTurns = integer('pilot-max-turns', 1);

async function runPilotScenario(scenario, model, number) {
    await balanceFixture(scenario, async fixture => {
        const { state, chats, chatId, targets, directories, lore, commitSetting,
            threatAssessments, partyPreset, worldVariant } = fixture;

        commitSetting('routerEnabled', true);
        commitSetting('routerRunEvery', 1);

        const endpoint = baseUrl + '/chat/completions';
        const providerType = openRouter ? 'openrouter' : 'custom';
        const secretRefs = openRouter && apiKey
            ? { apiKey: { key: 'api_key_openrouter' } }
            : {};
        const readSecret = openRouter && apiKey
            ? () => apiKey
            : () => '';

        const profileConfig = { model, endpoint };
        if (reasoningEffort) profileConfig.reasoning = { effort: reasoningEffort };
        if (openRouterProvider) profileConfig.provider = openRouterProvider;
        const profile = state.saveGenerationProfile({
            name: 'Balance dyno', provider: providerType, config: profileConfig,
            secretRefs, expectedRevision: 0, mutationId: 'provider',
        });
        const agentProfiles = Object.fromEntries(Object.entries(agentReasoningEfforts).map(([kind, effort]) => [kind,
            state.saveGenerationProfile({
                name: `Balance dyno ${kind} (${effort})`, provider: providerType,
                config: { model, endpoint, reasoning: { effort }, ...(openRouterProvider ? { provider: openRouterProvider } : {}) },
                secretRefs,
                expectedRevision: 0, mutationId: 'provider-' + kind,
            }),
        ]));
        const agentProfileIds = Object.fromEntries(GENERATION_AGENT_KINDS.map(kind =>
            [kind, agentProfiles[kind]?.id || profile.id]));

        // Seed initial chat history
        const chat = chats.getChat(chatId);
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'fixture-history',
            operations: seededMessages(scenario, targets).map(payload => ({ type: 'message.append', payload })),
        });

        const personality = scenario.personality || 'balanced';
        const pilotModel = options['pilot-model'] || model;
        const archetype = partyPreset.archetype || '';
        const systemPrompt = pilotSystemPrompt(personality, archetype);
        const objective = scenario.objective || 'Survive the Cathedral of Ash and return to Tristram alive.';

        emit({ type: 'campaign-start', scenario: scenario.name, suite: scenario.suite,
            mode: 'pilot', run: number, party: scenario.party, variant: worldVariant,
            partyLabel: partyPreset.label, description: scenario.description,
            personality, pilotModel, pilotMaxTurns, objective,
            threatAssessments, targets: Object.fromEntries(targets),
            agentReasoningEfforts, agentProfileIds });

        const campaignSeed = seed + number - 1;
        const planned = Math.min(pilotMaxTurns, turnLimit || Infinity);
        const deltas = [];
        const actionHistory = [];
        const locationHistory = [];
        let completed = 0;
        let defeatTurn = null;
        let firstError = null;
        let stalledInPlay = false;
        let pilotStopReason = 'turn-limit';

        for (let index = 0; index < planned; index++) {
            // Build pilot prompt from visible chat history + memo summary
            const visibleMessages = chats.getChat(chatId).messages.map(msg => ({
                is_user: Boolean(msg.is_user), name: msg.name || 'Narrator', mes: msg.mes || '',
            }));
            const snapshot = balanceSnapshot(fixture);
            const memoSummary = memoSummaryForPilot(snapshot.parsedMemo);
            const pilotUserPrompt = buildPilotPrompt({
                history: visibleMessages, objective, memoSummary,
            });

            if (dry) {
                emit({ type: 'pilot-prompt', scenario: scenario.name, run: number, turn: index + 1,
                    system: systemPrompt, user: pilotUserPrompt });
                pilotStopReason = 'dry-run';
                break;
            }

            // Ask the pilot model for the next action
            const pilotStarted = performance.now();
            let pilotAction = '';
            try {
                const pilotResponse = await fetch(pilotBaseUrl + '/chat/completions', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        model: pilotModel,
                        messages: [
                            { role: 'system', content: systemPrompt },
                            { role: 'user', content: pilotUserPrompt },
                        ],
                        stream: false,
                        seed: campaignSeed + index,
                    }),
                    signal: AbortSignal.timeout(120000),
                });
                const pilotData = await pilotResponse.json();
                pilotAction = String(pilotData?.choices?.[0]?.message?.content || '')
                    .replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi, '')
                    .trim();
            } catch (error) {
                emit({ type: 'pilot-error', scenario: scenario.name, run: number, turn: index + 1,
                    error: error.message });
                pilotStopReason = 'pilot-error';
                stalledInPlay = true;
                break;
            }
            const pilotMs = Math.round(performance.now() - pilotStarted);
            emit({ type: 'pilot-action', scenario: scenario.name, run: number, turn: index + 1,
                pilotModel, personality, action: pilotAction, ms: pilotMs });

            if (!pilotAction) {
                pilotStopReason = 'empty-pilot-action';
                stalledInPlay = true;
                break;
            }

            actionHistory.push(pilotAction);
            const loop = detectPilotLoop(actionHistory, locationHistory);
            if (loop.stuck) {
                emit({ type: 'pilot-loop', scenario: scenario.name, run: number, turn: index + 1, ...loop });
                pilotStopReason = loop.reason;
                stalledInPlay = true;
                break;
            }

            const promptSeed = `${campaignSeed}:${index}`;
            const promptNow = promptEpoch + index * 300000;
            state.testHooks.promptRandom = seededRandom(promptSeed);
            state.testHooks.promptNow = () => promptNow;

            const evidence = {
                scenario: scenario.name, suite: scenario.suite, mode: 'pilot', run: number,
                turn: index + 1, seed: campaignSeed, promptSeed, promptNow,
                model, action: pilotAction, party: scenario.party, variant: worldVariant,
                personality, calls: [],
            };

            const before = balanceSnapshot(fixture);
            const live = chats.getChat(chatId);
            let queued;
            try {
                queued = chats.queueGeneration({
                    chatId, expectedRevision: live.revision, loadToken: live.loadToken,
                    mutationId: 'pilot-turn-' + index, profileId: profile.id, agentProfileIds,
                    userMessage: { name: 'Player', is_user: true, mes: pilotAction },
                });
            } catch (error) {
                firstError ??= { turn: index + 1, code: error.code, message: error.message };
                emit({ type: 'blocked', scenario: scenario.name, run: number,
                    turn: index + 1, code: error.code, error: error.message });
                pilotStopReason = error.code || 'blocked';
                break;
            }

            const coordinator = new GenerationCoordinator(state, {
                chats, lore, directories,
                provider: providerProbe(fixture, evidence),
                readSecret,
            });

            const run = await drainTurn(fixture, coordinator, queued.runId, evidence);

            if (dry) break;

            const output = balanceResult(fixture, before, evidence, run);
            emit(output);
            deltas.push(output.delta);
            completed++;

            // Track location for loop detection
            if (output.finalFooter) locationHistory.push(output.finalFooter);

            console.log(scenario.name + ' run ' + number + ' turn ' + (index + 1)
                + ' [' + scenario.party + '/' + worldVariant + '/' + personality + ']',
                output.outcome,
                'hp=' + output.playerHpBefore + '->' + output.playerHpAfter,
                'hpLoss=' + output.delta.playerHpLoss,
                'slots=' + output.delta.spellSlotsSpent,
                output.combatActiveAfter ? 'IN-COMBAT' : '',
                'action="' + pilotAction.slice(0, 60) + '"');

            if (output.outcome === 'defeat') {
                defeatTurn = index + 1;
                pilotStopReason = 'defeat';
                break;
            }
            if (output.outcome === 'error' && options['fail-fast']) {
                firstError ??= { turn: index + 1, code: output.narratorError };
                pilotStopReason = 'error';
                break;
            }
            if (!run.assistantMessage) {
                stalledInPlay = true;
                pilotStopReason = 'no-commit';
                break;
            }
        }

        const aggregate = aggregateCampaign(deltas, completed);
        emit({ type: 'campaign-end', scenario: scenario.name, suite: scenario.suite,
            mode: 'pilot', run: number, party: scenario.party, variant: worldVariant,
            personality, planned, completed, defeatTurn, firstError, stalledInPlay,
            pilotStopReason, aggregate,
            finalMemo: balanceSnapshot(fixture).parsedMemo });
    });
}

// ---------------------------------------------------------------------------
// Scenario runner
// ---------------------------------------------------------------------------

async function runScenario(scenario, model, number) {
    await balanceFixture(scenario, async fixture => {
        const { state, chats, chatId, targets, directories, lore, commitSetting,
            threatAssessments, partyPreset, worldVariant } = fixture;

        commitSetting('routerEnabled', true);
        commitSetting('routerRunEvery', 1);

        const endpoint = baseUrl + '/chat/completions';
        const providerType = openRouter ? 'openrouter' : 'custom';
        const secretRefs = openRouter && apiKey
            ? { apiKey: { key: 'api_key_openrouter' } }
            : {};
        const readSecret = openRouter && apiKey
            ? () => apiKey
            : () => '';

        const profileConfig = { model, endpoint };
        if (reasoningEffort) profileConfig.reasoning = { effort: reasoningEffort };
        if (openRouterProvider) profileConfig.provider = openRouterProvider;
        const profile = state.saveGenerationProfile({
            name: 'Balance dyno', provider: providerType, config: profileConfig,
            secretRefs, expectedRevision: 0, mutationId: 'provider',
        });
        const agentProfiles = Object.fromEntries(Object.entries(agentReasoningEfforts).map(([kind, effort]) => [kind,
            state.saveGenerationProfile({
                name: `Balance dyno ${kind} (${effort})`, provider: providerType,
                config: { model, endpoint, reasoning: { effort }, ...(openRouterProvider ? { provider: openRouterProvider } : {}) },
                secretRefs,
                expectedRevision: 0, mutationId: 'provider-' + kind,
            }),
        ]));
        const agentProfileIds = Object.fromEntries(GENERATION_AGENT_KINDS.map(kind =>
            [kind, agentProfiles[kind]?.id || profile.id]));

        // Seed initial chat history
        const chat = chats.getChat(chatId);
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'fixture-history',
            operations: seededMessages(scenario, targets).map(payload => ({ type: 'message.append', payload })),
        });

        emit({ type: 'campaign-start', scenario: scenario.name, suite: scenario.suite,
            run: number, party: scenario.party, variant: worldVariant,
            partyLabel: partyPreset.label, description: scenario.description,
            threatAssessments, targets: Object.fromEntries(targets),
            agentReasoningEfforts, agentProfileIds });

        const campaignSeed = seed + number - 1;
        const planned = Math.min(scenario.turns.length, turnLimit || Infinity);
        const deltas = [];
        let completed = 0;
        let defeatTurn = null;
        let firstError = null;
        let stalledInPlay = false;

        for (const [index, turn] of scenario.turns.slice(0, planned).entries()) {
            const step = index;
            const promptSeed = `${campaignSeed}:${step}`;
            const promptNow = promptEpoch + step * 300000;
            state.testHooks.promptRandom = seededRandom(promptSeed);
            state.testHooks.promptNow = () => promptNow;

            const evidence = {
                scenario: scenario.name, suite: scenario.suite, run: number,
                turn: index + 1, seed: campaignSeed, promptSeed, promptNow,
                model, action: turn, party: scenario.party, variant: worldVariant,
                calls: [],
            };

            const before = balanceSnapshot(fixture);
            const live = chats.getChat(chatId);
            let queued;
            try {
                queued = chats.queueGeneration({
                    chatId, expectedRevision: live.revision, loadToken: live.loadToken,
                    mutationId: 'turn-' + index, profileId: profile.id, agentProfileIds,
                    userMessage: { name: 'Player', is_user: true, mes: turn.action },
                });
            } catch (error) {
                firstError ??= { turn: index + 1, code: error.code, message: error.message };
                emit({ type: 'blocked', scenario: scenario.name, run: number,
                    turn: index + 1, code: error.code, error: error.message });
                break;
            }

            const coordinator = new GenerationCoordinator(state, {
                chats, lore, directories,
                provider: providerProbe(fixture, evidence),
                readSecret,
            });

            const run = await drainTurn(fixture, coordinator, queued.runId, evidence);

            if (dry) {
                if (!evidence.calls.some(call => call.request)) {
                    throw new Error('Dry run did not reach provider for ' + scenario.name);
                }
                break;
            }

            const output = balanceResult(fixture, before, evidence, run);
            emit(output);
            deltas.push(output.delta);
            completed++;

            console.log(scenario.name + ' run ' + number + ' turn ' + (index + 1)
                + ' [' + scenario.party + '/' + worldVariant + ']',
                output.outcome,
                'hp=' + output.playerHpBefore + '->' + output.playerHpAfter,
                'hpLoss=' + output.delta.playerHpLoss,
                'slots=' + output.delta.spellSlotsSpent,
                output.combatActiveAfter ? 'IN-COMBAT' : '');

            if (output.outcome === 'defeat') {
                defeatTurn = index + 1;
                break;
            }
            if (output.outcome === 'error' && options['fail-fast']) {
                firstError ??= { turn: index + 1, code: output.narratorError };
                break;
            }
            if (!run.assistantMessage) {
                stalledInPlay = true;
                break;
            }
        }

        const aggregate = aggregateCampaign(deltas, completed);
        emit({ type: 'campaign-end', scenario: scenario.name, suite: scenario.suite,
            mode: scenario.mode, run: number, party: scenario.party, variant: worldVariant,
            planned, completed, defeatTurn, firstError, stalledInPlay,
            aggregate,
            finalMemo: balanceSnapshot(fixture).parsedMemo });
    });
}

// ---------------------------------------------------------------------------
// Report generation
// ---------------------------------------------------------------------------

function report() {
    const turns = rows.filter(row => row.type === 'turn');
    const campaigns = rows.filter(row => row.type === 'campaign-end');
    const starts = rows.filter(row => row.type === 'campaign-start');
    const providerCalls = rows.filter(row => row.type === 'provider' && row.accounting?.start
        && !row.error?.includes('Dry run captured'));

    const lines = [
        '# Campaign balance evidence', '',
        '- Scenarios run: ' + starts.length,
        '- Campaigns completed: ' + campaigns.length,
        '- Total turns recorded: ' + turns.length,
        '- Provider calls: ' + providerCalls.length,
        '',
    ];

    // Group campaigns by scenario
    const byScenario = Object.groupBy(campaigns, c => c.scenario);

    lines.push('## Balance summary by scenario', '');
    lines.push('| Scenario | Party | Variant | Runs | Avg turns | Defeat rate | Avg HP loss | Avg slots spent | Avg net HP |');
    lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |');

    for (const [name, runs] of Object.entries(byScenario)) {
        const first = runs[0];
        const defeatCount = runs.filter(r => r.defeatTurn !== null).length;
        const avgTurns = runs.reduce((s, r) => s + r.completed, 0) / runs.length;
        const avgHpLoss = runs.reduce((s, r) => s + (r.aggregate?.totalHpLoss || 0), 0) / runs.length;
        const avgSlots = runs.reduce((s, r) => s + (r.aggregate?.totalSpellSlotsSpent || 0), 0) / runs.length;
        const avgNetHp = runs.reduce((s, r) => s + (r.aggregate?.netHpChange || 0), 0) / runs.length;
        lines.push('| ' + name
            + ' | ' + first.party
            + ' | ' + first.variant
            + ' | ' + runs.length
            + ' | ' + avgTurns.toFixed(1)
            + ' | ' + (defeatCount / runs.length * 100).toFixed(0) + '%'
            + ' | ' + avgHpLoss.toFixed(1)
            + ' | ' + avgSlots.toFixed(1)
            + ' | ' + (avgNetHp >= 0 ? '+' : '') + avgNetHp.toFixed(1)
            + ' |');
    }

    // Power curve comparison
    const powerCurve = campaigns.filter(c => c.suite === 'power-curve');
    if (powerCurve.length) {
        lines.push('', '## Power curve (stock map, full push)', '');
        lines.push('| Party | Runs | Defeat rate | Avg turns survived | Avg HP loss | Avg slots spent |');
        lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
        const byParty = Object.groupBy(powerCurve, c => c.party);
        for (const [party, runs] of Object.entries(byParty)) {
            const defeatCount = runs.filter(r => r.defeatTurn !== null).length;
            const avgTurns = runs.reduce((s, r) => s + r.completed, 0) / runs.length;
            const avgHpLoss = runs.reduce((s, r) => s + (r.aggregate?.totalHpLoss || 0), 0) / runs.length;
            const avgSlots = runs.reduce((s, r) => s + (r.aggregate?.totalSpellSlotsSpent || 0), 0) / runs.length;
            lines.push('| ' + party
                + ' | ' + runs.length
                + ' | ' + (defeatCount / runs.length * 100).toFixed(0) + '%'
                + ' | ' + avgTurns.toFixed(1)
                + ' | ' + avgHpLoss.toFixed(1)
                + ' | ' + avgSlots.toFixed(1)
                + ' |');
        }
    }

    // Map variant comparison (level 5)
    const variants = campaigns.filter(c => c.suite === 'variants');
    if (variants.length) {
        lines.push('', '## Map variant comparison (Level 5 party)', '');
        lines.push('| Variant | Runs | Defeat rate | Avg turns | Avg HP loss | Avg slots | Verdict |');
        lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
        const byVariant = Object.groupBy(variants, c => c.variant);
        for (const [variant, runs] of Object.entries(byVariant)) {
            const defeatRate = runs.filter(r => r.defeatTurn !== null).length / runs.length;
            const avgTurns = runs.reduce((s, r) => s + r.completed, 0) / runs.length;
            const avgHpLoss = runs.reduce((s, r) => s + (r.aggregate?.totalHpLoss || 0), 0) / runs.length;
            const avgSlots = runs.reduce((s, r) => s + (r.aggregate?.totalSpellSlotsSpent || 0), 0) / runs.length;
            let verdict = 'unknown';
            if (defeatRate === 0 && avgHpLoss < 20) verdict = 'too easy';
            else if (defeatRate === 0 && avgHpLoss >= 20 && avgHpLoss < 60) verdict = 'reasonable';
            else if (defeatRate > 0 && defeatRate <= 0.3) verdict = 'challenging';
            else if (defeatRate > 0.3 && defeatRate <= 0.7) verdict = 'hard';
            else if (defeatRate > 0.7) verdict = 'brutal';
            lines.push('| ' + variant
                + ' | ' + runs.length
                + ' | ' + (defeatRate * 100).toFixed(0) + '%'
                + ' | ' + avgTurns.toFixed(1)
                + ' | ' + avgHpLoss.toFixed(1)
                + ' | ' + avgSlots.toFixed(1)
                + ' | ' + verdict
                + ' |');
        }
    }

    // Per-turn detail
    if (turns.length) {
        lines.push('', '## Per-turn detail', '');
        lines.push('| Scenario | Run | Turn | Outcome | HP before | HP after | HP loss | Slots spent | Combat |');
        lines.push('| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- |');
        for (const turn of turns) {
            lines.push('| ' + turn.scenario
                + ' | ' + turn.run
                + ' | ' + turn.turn
                + ' | ' + turn.outcome
                + ' | ' + (turn.playerHpBefore ?? '—')
                + ' | ' + (turn.playerHpAfter ?? '—')
                + ' | ' + turn.delta.playerHpLoss
                + ' | ' + turn.delta.spellSlotsSpent
                + ' | ' + (turn.combatActiveAfter ? 'yes' : 'no')
                + ' |');
        }
    }

    // Threat assessment from campaign starts
    const firstStart = starts[0];
    if (firstStart?.threatAssessments) {
        lines.push('', '## Map threat assessment (stock)', '');
        for (const [locationKey, assessments] of Object.entries(firstStart.threatAssessments)) {
            lines.push('### ' + locationKey, '');
            lines.push('| Area | Threat | Score | Creatures |');
            lines.push('| --- | --- | ---: | --- |');
            for (const a of assessments) {
                const creatureList = a.threats.map(t =>
                    t.name + (t.count > 1 ? ' x' + t.count : '') + (t.isChampion ? ' (champion)' : '')
                ).join(', ') || '—';
                lines.push('| ' + a.areaName + ' | ' + a.threatLevel + ' | ' + a.threatScore + ' | ' + creatureList + ' |');
            }
            lines.push('');
        }
    }

    lines.push('', '## Caveats', '');
    lines.push('- The Narrator is an LLM making judgment calls. Balance metrics reflect model behavior, not deterministic game mechanics.');
    lines.push('- HP loss depends on Narrator adjudication of damage, which may vary between runs with identical seeds.');
    lines.push('- Spell slot and ability tracking depends on the State Tracker agent correctly updating the memo.');
    lines.push('- A clean run does not prove the content is balanced — it may indicate the Narrator is too lenient.');
    lines.push('- Use multiple seeded runs and compare distributions, not single samples.');

    fs.writeFileSync(path.join(directory, 'report.md'), lines.join('\n') + '\n');
    console.log('Report written to', path.join(directory, 'report.md'));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function loadExistingRows() {
    if (!fs.existsSync(logFile)) return [];
    const text = fs.readFileSync(logFile, 'utf8').trimEnd();
    if (!text) return [];
    return text.split('\n').filter(Boolean).map(line => {
        try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
}

async function main() {
    if (options.summarize) {
        rows.push(...loadExistingRows());
        report();
        return;
    }

    const ordered = options.case
        ? options.case.map(name => scenarios.find(s => s.name === name))
        : scenarios;
    if (ordered.some(s => !s)) throw new Error('Unknown --case name. Available: '
        + scenarios.map(s => s.name).join(', '));

    const selected = ordered.filter(s => !options.suite || options.suite === s.suite);
    if (!selected.length) throw new Error('No matching scenarios');

    console.log('Evidence directory:', directory);
    console.log('Scenarios:', selected.map(s => s.name).join(', '));
    console.log('Runs per scenario:', runs);

    emit({ type: 'run-start', node: process.version,
        runStarted: new Date().toISOString(),
        cases: selected.map(s => s.name), seed, retries, runs, turnLimit, dry,
        reasoningEffort, agentReasoningEfforts, promptEpoch });

    let capturedModel = null;
    if (!dry) {
        let model = options.model;
        if (openRouter) {
            if (!model) throw new Error('OpenRouter requires --model (e.g., deepseek/deepseek-v4.1-flash). Auto-discovery is not available.');
        } else {
            const discovery = await fetch(baseUrl + '/models', { signal: AbortSignal.timeout(10000) })
                .then(r => r.json());
            const models = discovery?.data || discovery?.models || [];
            model = model || models.find(m => m.status?.value === 'loaded')?.id || models[0]?.id;
            if (!model) throw new Error('No loaded model discovered');
        }
        capturedModel = model;
        emit({ type: 'configuration', model, baseUrl, runs, seed, retries, dry,
            reasoningEffort, agentReasoningEfforts, promptEpoch,
            openRouter, orProvider: openRouterProvider,
            slots: null, context: null, defaultReasoningEffort: null });

        for (const scenario of selected) {
            for (let number = 1; number <= runs; number++) {
                if (scenario.mode === 'pilot') {
                    await runPilotScenario(scenario, model, number);
                } else {
                    await runScenario(scenario, model, number);
                }
            }
        }
    } else {
        // Dry run: capture outbound requests without hitting the endpoint
        for (const scenario of selected) {
            if (scenario.mode === 'pilot') {
                await runPilotScenario(scenario, 'dry-run', 1);
            } else {
                await runScenario(scenario, 'dry-run', 1);
            }
        }
    }
}

try {
    await main();
} finally {
    if (!options.summarize) report();
}
