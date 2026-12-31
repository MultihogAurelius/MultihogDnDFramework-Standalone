/* eslint-env node */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { loadDungeonMapContext } from '../src/multihog/dungeon-map-context.js';
import { composeLorebookAgentContext } from '../src/multihog/lorebook-agent-context.js';
import { generationSettings } from '../src/multihog/generation-settings.js';
import { GENERATION_AGENT_KINDS } from '../src/multihog/generation-profile-selection.js';
import { resolvePlayerBubble } from '../public/scripts/extensions/multihog/map-evolution-lib.js';
import { findFooterLocationField, isOpenCountryLocation, normalizeDungeonLabel, resolveCurrentMapPlacement } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { parseMapAgentClassification } from '../public/scripts/extensions/multihog/map-agent-classifier.js';
import { setConfigFilePath } from '../src/util.js';
import { scenarios, start } from './spatial-navigation-cases.js';
import { isCombatMemoActive } from '../public/scripts/multihog/combat-state.js';
import { changes, classifyTurnOutcome, providerPass, providerWireEffort, summarizeAgentRecovery, withoutRevision } from './spatial-navigation-recovery.js';
import { ADAPTIVE_PILOT_SYSTEM_PROMPT, buildFailureIndex, buildPilotPrompt, buildProseReviewInput, detectPilotLoop, PROSE_REVIEW_SYSTEM_PROMPT, readCompletedRunKeys, validateProseReviewVerdict } from './spatial-navigation-qa.js';
import { commitPilotTurn, configureSpectator, controlSpectator, getSpectatorStatus, requestPilotDecision } from '../src/multihog/spectator-service.js';
import { sanitizePilotAction } from '../public/scripts/multihog/spectator-pilot.js';
import { captureGitProvenance, writeRunMeta } from './verify-spatial-evidence.js';

setConfigFilePath(path.resolve(import.meta.dirname, '../config.yaml'));
const { GenerationCoordinator } = await import('../src/multihog/generation-coordinator.js');
const { createProviderDispatcher, normalizeProviderReasoning } = await import('../src/multihog/provider-dispatch.js');
const { measurePromptText } = await import('../src/multihog/prompt-accounting.js');
const { field, footer, locate, navigationSnapshot: snapshot, reloadNavigationState, runCanonicalControls, runCorpus, spatialFixture } = await import('./spatial-navigation-fixture.js');

const { values: options } = parseArgs({ options: {
    'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' }, model: { type: 'string' },
    'reasoning-effort': { type: 'string' },
    'agent-reasoning-effort': { type: 'string', multiple: true },
    mode: { type: 'string', default: 'all' }, case: { type: 'string', multiple: true }, suite: { type: 'string' },
    'dry-run': { type: 'boolean' }, 'fail-fast': { type: 'boolean' }, cot: { type: 'boolean' },
    runs: { type: 'string', default: '1' }, seed: { type: 'string', default: '42' },
    retries: { type: 'string', default: '1' }, turns: { type: 'string' },
    output: { type: 'string' }, summarize: { type: 'string' }, resume: { type: 'string' },
    'review-prose': { type: 'boolean' }, save: { type: 'boolean' }, force: { type: 'boolean' },
    pilot: { type: 'boolean' }, 'pilot-max-turns': { type: 'string', default: '30' },
    'pilot-objective': { type: 'string' }, 'pilot-model': { type: 'string' },
    'pilot-base-url': { type: 'string' }, 'pilot-character': { type: 'string' },
    'pilot-preset': { type: 'string' }, 'pilot-only': { type: 'boolean' },
} });

function integer(name, minimum) {
    const value = Number(options[name]);
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error('Invalid --' + name);
    return value;
}

const baseUrl = options['base-url'].replace(/\/+$/, '');
const pilotBaseUrl = (options['pilot-base-url'] || baseUrl).replace(/\/+$/, '');
const pilotMaxTurns = integer('pilot-max-turns', 1);
const pilotObjective = options['pilot-objective']?.trim()
    || 'Explore the Cathedral of Ash, overcome its sealed vault and inner threat, and return safely to Tristram.';
const reasoningEffort = options['reasoning-effort']?.trim().toLowerCase() || null;
const agentReasoningEfforts = {};
for (const entry of options['agent-reasoning-effort'] || []) {
    const match = /^([a-z][a-z0-9-]*)=([a-z]+)$/.exec(entry.trim());
    const kind = match?.[1];
    const effort = match?.[2];
    if (!kind || !GENERATION_AGENT_KINDS.includes(kind) || !effort
        || normalizeProviderReasoning({ effort }).effort !== effort || Object.hasOwn(agentReasoningEfforts, kind)) {
        throw new Error('Invalid --agent-reasoning-effort ' + JSON.stringify(entry)
            + '. Use <agent-kind>=<level> once per agent; kinds: ' + GENERATION_AGENT_KINDS.join(', ')
            + '; levels: none, minimal, low, medium, high, xhigh, max.');
    }
    agentReasoningEfforts[kind] = effort;
}
if (reasoningEffort && normalizeProviderReasoning({ effort: reasoningEffort }).effort !== reasoningEffort) {
    throw new Error('Invalid --reasoning-effort ' + JSON.stringify(reasoningEffort)
        + '. Levels: none, minimal, low, medium, high, xhigh, max.');
}
const runs = integer('runs', 1);
const seed = integer('seed', 0);
const retries = integer('retries', 0);
const turnLimit = options.turns && integer('turns', 1);
const promptEpoch = Date.UTC(2026, 0, 1, 8);
const MAX_CHECKPOINT_RECOVERIES = 2;
const MAX_CAMPAIGN_RECOVERIES = 6;
const POST_TURN_RETRY_WAIT_LIMIT = 8;
const PRIVATE_TOOLS = new Set(['start_combat', 'join_combat']);
function seededRandom(seedString) {
    let state = parseInt(createHash('sha256').update(String(seedString)).digest('hex').slice(0, 8), 16) || 1;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}
const dry = options['dry-run'];
const rows = [];
const evidenceRoot = path.resolve(import.meta.dirname, '../docs/spatial-navigation-evidence');
const requested = options.summarize || options.resume || options.output;
if (!requested) fs.mkdirSync(evidenceRoot, { recursive: true });
const directory = requested
    ? path.resolve(path.basename(requested) === requested ? evidenceRoot : '.', requested)
    : fs.mkdtempSync(path.join(evidenceRoot, '.spatial-navigation-report-'));
fs.mkdirSync(directory, { recursive: true });
const logFile = path.join(directory, 'evidence.jsonl');
if (!options.summarize && !options.resume) {
    if (fs.existsSync(logFile) && !options.force) {
        throw new Error('Refusing to overwrite existing evidence directory without --force: ' + directory);
    }
    fs.closeSync(fs.openSync(logFile, options.force ? 'w' : 'wx'));
}
function emit(row) {
    rows.push(row);
    fs.appendFileSync(logFile, JSON.stringify(row) + '\n');
}

function seededMessages(scenario, targets, opening = 'You pause to take stock of your surroundings.') {
    const target = targets.get(scenario.initial || start);
    const messages = [{ name: 'Narrator', is_user: false, mes: opening + '\n\n' + field(target.canonical) }];
    if (scenario.history) {
        for (const [action, narration] of [
            ['I stop among the pews.', 'You stand among fallen pews.'],
            ['I ask what lies downstairs.', 'You recall a story about ruins elsewhere.'],
            ['I look at the floor.', 'Ash covers the flagstones around your feet.'],
        ]) {
            const location = scenario.history === 'clean' ? target.canonical
                : target.parts.filter((_, index) => index !== 2 && index !== target.parts.length - 1).join(', ');
            messages.push({ name: 'Player', is_user: true, mes: action },
                { name: 'Narrator', is_user: false, mes: narration + '\n' + field(location) });
        }
    }
    return messages;
}

function correctionFault(fault, target, sibling) {
    const room = target.parts.at(-1);
    const answers = {
        exact: room, 'wrong-room': sibling.parts.at(-1), unknown: 'Imaginary Room',
        footer: field(target.canonical), markdown: '**' + room + '**',
        explanation: room + ' because the party remained there.', multiple: room + ' or ' + sibling.parts.at(-1),
        empty: '', 'unknown-marker': 'UNKNOWN', length: room,
    };
    return answers[fault];
}

function providerProbe(fixture, evidence, scenario, target) {
    let correctionCalls = 0;
    return { async* dispatch(request) {
        const observed = { purpose: request.purpose, text: '', tools: [],
            scenario: evidence.scenario, run: evidence.run, turn: evidence.turn,
            runId: request.runId || null, jobId: request.jobId || null,
            profileId: request.profile?.id || null,
            profileReasoningEffort: request.profile?.config?.reasoning?.effort || null };
        evidence.calls.push(observed);
        // Each dispatch owns its fetch closure so overlapping agents cannot
        // attach another request's body, purpose, profile, or wire effort.
        const provider = createProviderDispatcher({
            logProviderTraffic: false,
            async fetchImpl(url, init) {
                const body = JSON.parse(init.body);
                body.seed = evidence.seed;
                const prompt = request.purpose === 'Spectator Pilot' || evidence.thoughts?.length
                    ? body.messages.map(message => message.content).join('\n') : '';
                if (request.purpose === 'Spectator Pilot') {
                    if (options['pilot-only']) observed.privateMarkerVisible = prompt.includes('BLUEJAY73');
                    if (evidence.previousThought) observed.recall = prompt.includes('Unspoken: ' + evidence.previousThought);
                }
                if (evidence.thoughts?.length && request.purpose === 'narrator') {
                    observed.thoughtMatch = evidence.thoughts.some(value => prompt.includes(value));
                }
                if (body.stream) body.stream_options = { ...body.stream_options, include_usage: true };
                observed.wireReasoningEffort = body.reasoning_effort ?? body.reasoning?.effort ?? null;
                observed.wireReasoningBudget = body.reasoning_budget ?? body.reasoning?.max_tokens ?? null;
                const { messages, ...parameters } = body;
                observed.request = { ...parameters, messages: messages.map(({ role, content, name, tool_calls, tool_call_id }) =>
                    ({ role, content, name, tool_calls, tool_call_id })) };
                if (dry) {
                    if (scenario.fault && observed.purpose === 'narrator') {
                        return Response.json({ choices: [{
                            message: { role: 'assistant', content: 'You pause to examine the floor.\n\n' + field(target.canonical) },
                            finish_reason: 'stop',
                        }] });
                    }
                    throw new Error('Dry run captured the outbound request.');
                }
                return fetch(url, { ...init, body: JSON.stringify(body) });
            },
        });
        const started = performance.now();
        const correction = request.purpose === 'narrator:spatial-reconcile';
        if (request.purpose === 'map-updater:classify') {
            observed.classifierFeedback = request.messages.filter(message => String(message.content).includes('PREVIOUS ATTEMPT'))
                .map(message => message.content);
        }
        const fault = scenario.fault;
        const injection = scenario.injection || (fault ? 'missing-room' : null);
        try {
            if (correction) {
                correctionCalls++;
                observed.correction = { messages: structuredClone(request.messages), toolCount: request.tools?.length ?? 0 };
                observed.correction.minimal = observed.correction.toolCount === 0;
                if (!dry && fault && fault !== 'live') {
                    const sibling = [...fixture.targets.values()].find(other => other.siteId === target.siteId && other.areaId !== target.areaId);
                    if (fault === 'interruption') throw new Error('Injected provider interruption');
                    if (fault === 'tool') {
                        yield { type: 'tool_call', id: 'fault-tool', name: 'travel', arguments: '{}' };
                    } else {
                        observed.text = fault === 'recover'
                            ? correctionCalls === 1 ? 'INVALID' : JSON.stringify({
                                kind: 'mapped',
                                siteId: target.siteId,
                                areaId: target.areaId,
                                crossedGateways: [],
                                unmappedLabel: null,
                                supportingPassage: 'You pause to examine the floor.',
                                reason: 'Recovered reconciliation verdict.',
                            })
                            : correctionFault(fault, target, sibling);
                        yield { type: 'delta', text: observed.text };
                    }
                    yield { type: 'done', finishReason: fault === 'length' ? 'length' : 'stop' };
                    return;
                }
            }
            const buffered = [];
            for await (const event of provider.dispatch({ ...request, onAccounting(accounting) {
                (observed.accounting ??= {})[accounting.phase] = accounting;
                request.onAccounting?.(accounting);
            } })) {
                if (event.type === 'delta') observed.text += event.text;
                if (event.type === 'tool_call') observed.tools.push({ name: event.name, arguments: event.arguments });
                if (event.type === 'done') observed.finish = event.finishReason;
                if (event.type === 'reasoning' && options.cot) observed.reasoningCharacters = (observed.reasoningCharacters || 0) + event.text.length;
                if (injection && request.purpose === 'narrator') buffered.push(event);
                else yield event;
            }
            if (buffered.length) {
                const match = findFooterLocationField(observed.text);
                if (match?.location && !observed.tools.length && observed.finish === 'stop') {
                    const wrong = [...fixture.targets.values()].find(other => other.siteId === target.siteId && other.areaId !== target.areaId);
                    const substitutions = {
                        'missing-room': field(target.parts.slice(0, -1).join(', ')),
                        'missing-title': field([...target.parts.slice(0, -2), target.parts.at(-1)].join(', ')),
                        'missing-field': '',
                        'valid-wrong-room': field(wrong.canonical),
                        'duplicate-alias': field([target.parts[0], target.parts[1], 'Cathedral Grounds', 'Blackened Cathedral'].join(', ')),
                    };
                    const injected = substitutions[injection];
                    observed.injection = { original: observed.text.slice(match.start, match.end), injected };
                    observed.deliveredText = observed.text.slice(0, match.start) + injected + observed.text.slice(match.end);
                    yield { type: 'delta', text: observed.deliveredText };
                    yield* buffered.filter(event => event.type !== 'delta');
                } else yield* buffered;
            }
        } catch (error) {
            observed.error = error.message;
            throw error;
        } finally {
            observed.ms = Math.round(performance.now() - started);
            if (observed.request) {
                const pass = providerPass(observed);
                observed.passKey = pass.key;
                observed.passSiteRoot = pass.siteRoot;
                observed.passMode = pass.mode;
                observed.promptEvidence = observed.request.messages.map(message => String(message.content || ''))
                    .flatMap(content => [...content.matchAll(/\[DUNGEON_REALITY[^\n]*\]\nSite: ([^\n]+)/g)].map(match => match[1]));
                if (!dry && !options.save && !correction) delete observed.request;
            }
            // The usage observer can finish 750 ms after the foreground reply.
            // Drain its trailer before emitting evidence or closing the disposable DB.
            if (!dry && observed.accounting?.start && !observed.accounting?.finish) {
                const deadline = Date.now() + 900;
                while (!observed.accounting?.finish && Date.now() < deadline) await delay(10);
            }
            emit({ type: 'provider', scenario: evidence.scenario, run: evidence.run, turn: evidence.turn,
                promptSeed: evidence.promptSeed, promptNow: evidence.promptNow, ...observed });
        }
    } };
}

function travelAgreement(location, travel) {
    const normalizedFooter = normalizeDungeonLabel(location);
    return normalizedFooter.includes(normalizeDungeonLabel(travel.territory))
        && (isOpenCountryLocation(travel.location) ? isOpenCountryLocation(location)
            : normalizedFooter.includes(normalizeDungeonLabel(travel.location)));
}

function reportedTravelAgreement(turn) {
    if (typeof turn.travelFooterConsistent === 'boolean') return turn.travelFooterConsistent;
    const before = turn.partyState?.before;
    const after = turn.partyState?.after;
    if (!after?.runId || !(after.movedKm > 0)) return null;
    if (before?.runId === after.runId && before?.now === after.now && before?.movedKm === after.movedKm) return null;
    return travelAgreement(turn.finalFooter?.location, after);
}

function result(fixture, before, expected, evidence, run) {
    const after = snapshot(fixture);
    const narration = run.assistantMessage?.payload?.mes || '';
    const raw = evidence.calls.filter(call => call.purpose === 'narrator').at(-1);
    const rawFooter = footer(raw?.text);
    const finalFooter = footer(narration);
    const rawResolved = locate(before.maps, rawFooter.location);
    const finalResolved = locate(after.maps, finalFooter.location);
    const spatialMatch = (observed, target) => Boolean(target && observed.siteId === target.siteId && observed.areaId === target.areaId);
    const context = loadDungeonMapContext({ lore: fixture.lore, chats: fixture.chats, run });
    const placement = context.document && resolveCurrentMapPlacement(context.document, context.currentLocation);
    const bubble = context.document && resolvePlayerBubble(context.document, context.currentLocation);
    const maps = changes(before.maps, after.maps, 'entryId');
    const corrections = evidence.calls.filter(call => call.purpose === 'narrator:spatial-reconcile');
    const shadowCalls = evidence.calls.filter(call => call.purpose === 'narrator:spatial');
    const reconcileCalls = evidence.calls.filter(call => call.purpose === 'narrator:spatial-reconcile');
    const shadowReconciliation = (evidence.validation || []).find(item => item?.decision === 'shadow-reconciliation') || null;
    const reconciliationAdjudicated = (evidence.validation || []).find(item => item?.decision === 'reconciliation-adjudicated') || null;
    const committedOccupancy = run.spatialOccupancy ?? null;
    const occupancyMatchesFooter = committedOccupancy && committedOccupancy.kind === 'mapped'
        ? committedOccupancy.siteId === finalResolved.siteId && committedOccupancy.areaId === finalResolved.areaId
        : null;
    const classifiers = evidence.calls.filter(call => call.purpose === 'map-updater:classify');
    const loreContext = run.promptSnapshot?.components && composeLorebookAgentContext({
        lore: fixture.lore, catalog: after.lore, scope: after.scope,
        settings: generationSettings(fixture.state, run, ['tracker']),
        messages: fixture.chats.getChat(run.chatId).messages,
    });
    const narrator = run.jobs.find(job => job.kind === 'narrator');
    const previous = fixture.targets.get(evidence.previous);
    const expectedRoot = before.maps.find(site => site.entryId === previous?.siteId)?.siteRoot;
    const initialRequest = evidence.calls.find(call => call.purpose === 'narrator');
    const contextDelivered = initialRequest?.promptEvidence?.some(root => root.startsWith(expectedRoot))
        ?? initialRequest?.request?.messages.some(message => String(message.content).includes('Site: ' + expectedRoot));
    const allowRetreatTargets = (evidence.action.allowRetreat || []).map(key => fixture.targets.get(key)).filter(Boolean);
    const permitted = [expected, ...(evidence.action.kind === 'stationary' ? [] : [previous, ...allowRetreatTargets])].filter(Boolean);
    const finalPhysical = expected ? spatialMatch(finalResolved, expected) : null;
    const finalCanonical = expected ? finalFooter.location === expected.canonical : null;
    const travel = after.tracker.partyTravel;
    const travelCurrent = Boolean(run.id && travel?.runId === run.id && travel.movedKm > 0);
    const travelFooterConsistent = travelCurrent ? travelAgreement(finalFooter.location, travel) : null;
    const outcomeInfo = classifyTurnOutcome({
        action: evidence.action,
        expected,
        previous,
        allowRetreatTargets,
        finalResolved,
        memo: after.tracker.currentMemo,
        narratorError: narrator?.error?.code || null,
        awaitingClientTool: narrator?.status === 'awaiting_client_tool',
        contextDelivered,
        travelFooterConsistent,
        unexpectedMap: maps.added.length > 0 && !evidence.action.newSite,
    });
    const tentative = outcomeInfo.adjudicatedStop;
    const narratorCalls = evidence.calls.filter(call => call.purpose === 'narrator');
    const approachSnippets = narratorCalls
        .filter(call => (call.tools || []).length > 0 && (call.tools || []).every(tool => PRIVATE_TOOLS.has(tool.name)))
        .map(call => String(call.text || '').trim())
        .filter(text => text.length > 0)
        .map(text => text.slice(0, 64));
    const approachProsePreserved = approachSnippets.length && narration
        ? approachSnippets.every(snippet => narration.split(snippet).length - 1 === 1)
        : null;
    const rawDelivered = raw?.deliveredText ?? raw?.text ?? '';
    const deliveredFooter = footer(rawDelivered);
    const rewritten = narration && deliveredFooter.location !== finalFooter.location;
    const legacyDecision = corrections.length ? 'reconciliation-adjudicated' : rewritten ? 'rewritten' : 'unchanged-or-bypassed';
    const validator = narrator?.error?.code === 'NARRATOR_LOCATION_INVALID'
        ? 'rejected' : evidence.validation?.[0]?.decision ?? legacyDecision;
    return {
        type: 'turn', ...evidence, calls: undefined, expected, permitted, contextDelivered,
        rawFooter, rawResolved, rawCanonical: expected ? rawFooter.location === expected.canonical : null,
        rawPhysical: expected ? spatialMatch(rawResolved, expected) : null,
        finalFooter, finalResolved, finalCanonical, finalPhysical, narration, tentative, validator, deliveredFooter,
        outcome: outcomeInfo.outcome, adjudicatedStop: outcomeInfo.adjudicatedStop,
        stopKind: outcomeInfo.stopKind, legitimateDefeat: outcomeInfo.legitimateDefeat,
        approachProsePreserved,
        committedOccupancy, occupancyMatchesFooter,
        shadowCalls: shadowCalls.length,
        reconcileCalls: reconcileCalls.length,
        shadowReconciliation: shadowReconciliation?.reconciliation ?? null,
        shadowVerdict: shadowReconciliation?.shadowVerdict?.verdict ?? null,
        reconcileAdjudicated: Boolean(reconciliationAdjudicated),
        reconcileRecovered: Boolean(reconciliationAdjudicated?.adjudicatedOk && reconciliationAdjudicated?.adjudicated?.kind !== 'uncertain'),
        combatActiveAfter: isCombatMemoActive(after.tracker.currentMemo),
        footerTokens: expected ? measurePromptText(field(expected.canonical)).textTokens : null,
        rawRoomOmitted: expected?.depth > 1 ? rawFooter.segments.length < 1 || rawFooter.segments.at(-1) === expected.parts.at(-2) : null,
        rawGatewayOmitted: expected?.depth > 1 ? expected.parts.slice(2, -2).filter((_, index) => index % 2 === 0)
            .some(gateway => !rawFooter.segments.includes(gateway)) : null,
        active: { siteId: context.entryId, areaId: placement?.area?.id, bubble, loreOccupiedIds: loreContext?.occupiedIds },
        draft: run.draft ? { id: run.draft.id, message: run.draft.payload?.mes, hasCombatProgress: Boolean(run.draft.payload?.combatProgress) } : null,
        jobs: run.jobs.map(({ id, kind, status, attempts, error, output }) => ({ id, kind, status, attempts, error, output })),
        correctionAttempts: corrections.length,
        correctionMinimal: corrections.every(call => call.correction?.minimal),
        correctionPromptTokens: corrections.map(call => call.accounting?.finish?.usage?.promptTokens ?? null),
        correctionOnly: corrections.length && narration ? narration.replace(field(finalFooter.location), '') ===
            rawDelivered.replace(field(deliveredFooter.location), '') : null,
        decisions: corrections.map(call => ({ answer: call.text, toolCalls: call.tools, finish: call.finish, error: call.error, ms: call.ms })),
        classification: classifiers.map(call => parseMapAgentClassification(call.text)),
        duplicateReview: classifiers.slice(1).map(call => call.classifierFeedback),
        mapChanges: maps, loreChanges: changes(before.lore, after.lore, 'id'),
        loreContentChanges: changes(before.loreContent, after.loreContent, 'id', withoutRevision),
        partyState: { before: before.tracker.partyTravel ?? null, after: after.tracker.partyTravel ?? null },
        travelFooterConsistent,
        trackerChanged: !isDeepStrictEqual(before.tracker, after.tracker),
        accounting: run.providerAccounting,
        failure: outcomeInfo.failure,
        firstDivergence: !contextDelivered ? 'prompt' : outcomeInfo.adjudicatedStop || outcomeInfo.legitimateDefeat ? null
            : expected && !spatialMatch(rawResolved, expected) ? 'raw-narrator'
                : narrator?.error ? 'validation' : finalPhysical === false ? 'correction-or-commit'
                    : travelFooterConsistent === false ? 'travel-relay'
                        : maps.added.length && !evidence.action.newSite ? 'map-updater' : null,
    };
}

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
                action: 'next', count, expectedRevision: fixture.chats.getChat(fixture.chatId).revision,
                mutationId: 'combat-next-' + runId + '-' + count,
            });
            emit({ type: 'combat-continuation', scenario: evidence.scenario, run: evidence.run,
                turn: evidence.turn, count, resumed });
            if (resumed) continue;
        }
        const waiting = run.jobs.filter(job => job.status === 'waiting_retry');
        if (!waiting.length || dry) return run;
        // Post-turn required jobs allow up to 4 production attempts (3 durable retries).
        // Keep draining them past --retries so the runner does not strand a job in
        // waiting_retry and trigger TURN_BARRIER_PENDING on the next turn.
        const waitingNarrator = waiting.some(job => job.kind === 'narrator');
        const waitLimit = waitingNarrator ? retries : Math.max(retries, POST_TURN_RETRY_WAIT_LIMIT);
        if (waited >= waitLimit) return run;
        waited++;
        emit({ type: 'scheduled-retry', scenario: evidence.scenario, run: evidence.run, turn: evidence.turn, jobs: waiting });
        const next = Math.min(...waiting.map(job => job.nextAttemptAt));
        await delay(Math.max(50, next - Date.now() + 50));
    }
}

async function runScenario(scenario, model, number, setting) {
    await spatialFixture(scenario.variant, async fixture => {
        const { state, chats, chatId, targets, directories, lore, commitSetting } = fixture;
        if (setting === 'explicit') commitSetting('enabled', true);
        commitSetting('routerEnabled', true);
        commitSetting('routerRunEvery', 1);
        const endpoint = baseUrl + '/chat/completions';
        const profileConfig = { model, endpoint };
        if (reasoningEffort) profileConfig.reasoning = { effort: reasoningEffort };
        const profile = state.saveGenerationProfile({
            name: 'Navigation dyno', provider: 'custom', config: profileConfig,
            secretRefs: {}, expectedRevision: 0, mutationId: 'provider',
        });
        const agentProfiles = Object.fromEntries(Object.entries(agentReasoningEfforts).map(([kind, effort]) => [kind,
            state.saveGenerationProfile({ name: `Navigation dyno ${kind} (${effort})`, provider: 'custom',
                config: { model, endpoint, reasoning: { effort } }, secretRefs: {},
                expectedRevision: 0, mutationId: 'provider-' + kind }),
        ]));
        // Pin every agent explicitly. Unspecified kinds share the base config,
        // while a Narrator-only arm cannot silently change fallback agents.
        const agentProfileIds = Object.fromEntries(GENERATION_AGENT_KINDS.map(kind =>
            [kind, agentProfiles[kind]?.id || profile.id]));
        const chat = chats.getChat(chatId);
        applyPilotCharacterPreset(fixture, options['pilot-character']);
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'fixture-history',
            operations: seededMessages(scenario, targets).map(payload => ({ type: 'message.append', payload })),
        });
        emit({ type: 'campaign-start', scenario: scenario.name, suite: scenario.suite, run: number, setting,
            targets: Object.fromEntries(targets), maps: fixture.scopedMaps, agentReasoningEfforts, agentProfileIds });
        let previous = scenario.initial || start;
        let observedPrevious = previous;
        let streak = 0;
        let longestStreak = 0;
        let firstFailure = null;
        let defeatTurn = null;
        let stalledInPlay = false;
        let completed = 0;
        let totalRecoveries = 0;
        let promptIndex = 0;
        const planned = Math.min(scenario.turns.length, turnLimit || Infinity);
        const campaignSeed = seed + number - 1;
        checkpointLoop: for (const [index, turn] of scenario.turns.slice(0, planned).entries()) {
            const expected = targets.get(turn.to);
            const waypoint = targets.get(turn.from);
            if (turn.reload) {
                const committed = chats.getChat(chatId);
                const { chat: reloaded, maps, latestOccupancy } = reloadNavigationState(fixture);
                const current = locate(maps, footer(reloaded.messages.at(-1)?.mes).location);
                const occupancyOk = !latestOccupancy || latestOccupancy.kind !== 'mapped'
                    ? true
                    : latestOccupancy.siteId === waypoint?.siteId && latestOccupancy.areaId === waypoint?.areaId;
                const passed = reloaded.revision === committed.revision && isDeepStrictEqual(reloaded.messages, committed.messages)
                    && isDeepStrictEqual(maps, snapshot(fixture).maps)
                    && current.siteId === waypoint?.siteId && current.areaId === waypoint?.areaId
                    && occupancyOk;
                emit({ type: 'reload', scenario: scenario.name, run: number, turn: index + 1,
                    expected: waypoint, current, latestOccupancy, occupancyOk, revision: reloaded.revision, passed });
                if (!passed) {
                    firstFailure ??= index + 1;
                    break;
                }
            }
            const waypointName = waypoint?.parts.at(-1);
            const sharedName = waypointName && [...targets.values()].filter(target => target.parts.at(-1) === waypointName).length > 1;
            const waypointDescription = sharedName ? waypointName + ' inside ' + waypoint.parts.at(-2) : waypointName;
            let checkpointRecoveries = 0;
            while (true) {
                const action = previous !== turn.from && !turn.newSite && waypoint
                    ? { ...turn, kind: 'movement', branch: checkpointRecoveries > 0 ? 'recovery-return' : 'return-to-waypoint',
                        action: 'If I am not already at ' + waypointDescription + ', I make my way there by the established route if it is safe. I stop there.' }
                    : checkpointRecoveries > 0
                        ? (isCombatMemoActive(snapshot(fixture).tracker.currentMemo)
                            ? { ...turn, kind: 'combat', branch: 'recovery-combat',
                                action: 'I defend myself, press the fight, and take an opening to advance or disengage safely.' }
                            : { ...turn, branch: 'recovery-retry' })
                        : turn;
                const aim = action.branch === 'return-to-waypoint' || action.branch === 'recovery-return' ? waypoint : expected;
                const step = promptIndex++;
                const promptSeed = `${campaignSeed}:${step}`;
                const promptNow = promptEpoch + step * 300000;
                state.testHooks.promptRandom = seededRandom(promptSeed);
                state.testHooks.promptNow = () => promptNow;
                const evidence = { scenario: scenario.name, suite: scenario.suite, run: number, setting, turn: index + 1,
                    recoveryAttempt: checkpointRecoveries, seed: campaignSeed, promptSeed, promptNow, model, previous, observedPrevious,
                    action, history: scenario.history, fault: scenario.fault ?? scenario.injection, calls: [], validation: [] };
                const before = snapshot(fixture);
                const live = chats.getChat(chatId);
                let queued;
                try {
                    queued = chats.queueGeneration({
                        chatId, expectedRevision: live.revision, loadToken: live.loadToken,
                        mutationId: 'turn-' + index + '-r' + checkpointRecoveries, profileId: profile.id, agentProfileIds,
                        userMessage: { name: 'Player', is_user: true, mes: action.action },
                    });
                } catch (error) {
                    firstFailure ??= index + 1;
                    emit({ type: 'blocked', scenario: scenario.name, run: number, turn: index + 1, code: error.code,
                        error: error.message, details: error.details });
                    break checkpointLoop;
                }
                const coordinator = new GenerationCoordinator(state, {
                    chats, lore, directories, provider: providerProbe(fixture, evidence, scenario, aim),
                    readSecret: () => '',
                    testHooks: { onLocationValidation: event => evidence.validation.push(structuredClone(event)) },
                });
                let run = await drainTurn(fixture, coordinator, queued.runId, evidence);
                evidence.settingValues = Object.fromEntries(Object.entries(run.promptSnapshot?.components || {})
                    .filter(([key]) => ['global-config', 'campaign-config'].includes(key))
                    .map(([key, { value }]) => [key, { enabled: value.enabled, modules: value.syspromptModules }]));
                if (dry) {
                    if (!evidence.calls.some(call => call.request)) throw new Error('Dry run did not reach provider for ' + scenario.name + ': ' + JSON.stringify(run.jobs));
                    if (scenario.fault && !evidence.calls.some(call => call.purpose === 'narrator:spatial-reconcile' && call.request)) {
                        throw new Error('Dry run did not reach the reconciliation provider for ' + scenario.name);
                    }
                    break checkpointLoop;
                }
                const output = result(fixture, before, aim, evidence, run);
                emit(output);
                if (!action.branch) completed++;
                if (output.failure || (output.finalPhysical !== true && !output.adjudicatedStop && !output.legitimateDefeat) || action.branch === 'return-to-waypoint') {
                    firstFailure ??= index + 1;
                    streak = 0;
                } else if (!output.adjudicatedStop && !output.legitimateDefeat) {
                    longestStreak = Math.max(longestStreak, ++streak);
                }
                console.log(scenario.name + ' run ' + number + ' turn ' + (index + 1)
                    + (checkpointRecoveries ? ' (recovery ' + checkpointRecoveries + ')' : ''),
                output.failure ?? output.outcome ?? 'committed',
                'corrections=' + output.correctionAttempts, output.finalFooter.location);
                if (output.failure === 'NARRATOR_LOCATION_INVALID' && (scenario.fault || scenario.injection) && retries > 0) {
                    try {
                        const retry = state.retryGeneration(run.id, {
                            expectedRevision: chats.getChat(chatId).revision, mutationId: 'retry-turn-' + index,
                        });
                        emit({ type: 'retry', scenario: scenario.name, run: number, turn: index + 1, status: retry.run.status });
                        if (retry.retried) {
                            const recovery = { ...evidence, calls: [], validation: [], fault: 'recovery' };
                            const retryCoordinator = new GenerationCoordinator(state, {
                                chats, lore, directories, provider: providerProbe(fixture, recovery, { ...scenario, fault: undefined, injection: undefined }, aim),
                                readSecret: () => '',
                                testHooks: { onLocationValidation: event => recovery.validation.push(structuredClone(event)) },
                            });
                            run = await drainTurn(fixture, retryCoordinator, queued.runId, recovery);
                            emit({ ...result(fixture, before, aim, recovery, run), type: 'explicit-retry' });
                        }
                    } catch (error) {
                        emit({ type: 'retry', scenario: scenario.name, run: number, turn: index + 1, error: error.message, code: error.code });
                    }
                }
                if (!run.assistantMessage || (options['fail-fast'] || scenario.stopAtDivergence) && output.failure) break checkpointLoop;
                observedPrevious = [...targets].find(([, target]) =>
                    target.siteId === output.finalResolved.siteId && target.areaId === output.finalResolved.areaId)?.[0] ?? null;
                if (output.legitimateDefeat) {
                    defeatTurn = index + 1;
                    break checkpointLoop;
                }
                if (output.adjudicatedStop) {
                    if (observedPrevious) previous = observedPrevious;
                    if (checkpointRecoveries < MAX_CHECKPOINT_RECOVERIES && totalRecoveries < MAX_CAMPAIGN_RECOVERIES) {
                        checkpointRecoveries++;
                        totalRecoveries++;
                        continue;
                    }
                    stalledInPlay = true;
                    break checkpointLoop;
                }
                if (output.finalPhysical) {
                    previous = observedPrevious;
                    if (action.branch === 'recovery-return' && checkpointRecoveries < MAX_CHECKPOINT_RECOVERIES && totalRecoveries < MAX_CAMPAIGN_RECOVERIES) {
                        checkpointRecoveries++;
                        totalRecoveries++;
                        continue;
                    }
                }
                break;
            }
        }
        emit({ type: 'campaign-end', scenario: scenario.name, mode: scenario.mode, run: number, setting,
            planned, routeLength: scenario.turns.length, completed, longestStreak, firstFailure, defeatTurn, stalledInPlay, recoveries: totalRecoveries });
    });
}

if (options['pilot-only'] && (!options.pilot || !options['pilot-preset'])) throw new Error('--pilot-only requires --pilot and --pilot-preset');

const PILOT_CHARACTER_PRESETS = {
    scout: {
        playerCharacter: { name: 'Ro', bio: 'A practical scout who promised to protect travelers.' },
        characterBlock: '[CHARACTER]\nRo (Scout): 5/16 HP\nGear: rope, grappling hook, one healing potion\n[/CHARACTER]',
    },
    mason: {
        playerCharacter: { name: 'Edra', bio: 'A widowed stonemason who built village wells. Blunt and economical with words. Ever since a roof collapse took her apprentice she cannot walk past anyone in danger.' },
        characterBlock: '[CHARACTER]\nEdra (Stonemason): 12/12 HP\nGear: mason\'s hammer, chisel, stonemason\'s tools\n[/CHARACTER]',
    },
    cutpurse: {
        playerCharacter: { name: 'Pip', bio: 'A hungry young pickpocket raised by a gang of confidence tricksters. Finds everything funny except being made a fool of. Suspects every plea for help is bait.' },
        characterBlock: '[CHARACTER]\nPip (Cutpurse): 6/8 HP\nGear: dagger, lockpicks, a coat with many pockets\n[/CHARACTER]',
    },
    noble: {
        playerCharacter: { name: 'Lord Aldric', bio: 'A minor noble who inherited a title and a debt. Vain, cautious, and terrified of looking foolish in front of commoners. Would rather lose the mission than lose face.' },
        characterBlock: '[CHARACTER]\nLord Aldric (Noble): 8/8 HP\nGear: rapier, signet ring, 12 silver coins\n[/CHARACTER]',
    },
    priest: {
        playerCharacter: { name: 'Sister Maren', bio: 'A young priest of the Light who still believes every word of her creed. Compassionate to a fault, slow to suspect malice, and haunted by the one person she failed to save.' },
        characterBlock: '[CHARACTER]\nSister Maren (Priest): 6/10 HP\nGear: holy symbol, mace, 2 healing potions\nSpells: 2/2 first-level (bless, cure wounds)\n[/CHARACTER]',
    },
    coward: {
        playerCharacter: { name: 'Fenn', bio: 'A cowardly but surviving sellsword who has outlived braver companions by running first. Knows every trick to avoid a fair fight and considers retreat a virtue, not a vice.' },
        characterBlock: '[CHARACTER]\nFenn (Sellsword): 10/10 HP\nGear: shortsword, dagger, smoke bombs (2)\n[/CHARACTER]',
    },
    romantic: {
        playerCharacter: { name: 'Cassian', bio: 'A hopeless romantic bard convinced every grim road is the prologue to a love story. Serenades danger, flirts with his adult companions, and treats every crumbling arch as a destined encounter. Believes the Cathedral owes him a romance, and keeps a pressed flower over his heart for luck.' },
        characterBlock: '[CHARACTER]\nCassian (Bard): 7/9 HP\nGear: lute, rapier, a pressed flower kept over his heart\n[/CHARACTER]',
    },
    t800: {
        playerCharacter: {
            name: 'T-800',
            bio: 'Cyberdyne Systems Model 101 infiltration unit. Hyperalloy combat endoskeleton beneath living tissue, armed with a Franchi SPAS-12 combat shotgun. Calm, direct, fearless, and built to survive heavy dungeon firefights.',
        },
        characterBlock: `[CHARACTER]
T-800 (Cyberdyne Model 101 Combat Automaton): 250/250 HP
Combat: BAB: +14 | SPAS-12 Combat Shotgun (2 attacks/round, +18 / 6d8+12 Piercing/Bludgeoning, semi-auto, range 30 paces) | Hydraulic Crush (2 attacks/round, +16 / 3d10+10 Bludgeoning) | Base AC: 24 | Total AC: 24
Saves: Fort +16, Ref +10, Will +14
Gear: Franchi SPAS-12 Combat Shotgun | Bandoliers of 12-gauge shells (ample reserve) | Heavy leather jacket over hyperalloy endoskeleton
Traits: Armored Endoskeleton (reduce incoming physical damage by 10), Fire-Resistant Chassis (half damage from fire), Immune to fear, poison, disease, mind-affecting charms, and exhaustion, Thermal/Night Vision
XP: 0/1000 | Level: 12
Status: Operational
[/CHARACTER]`,
    },
};

function applyPilotCharacterPreset(fixture, presetName) {
    if (!presetName) return;
    const key = String(presetName).trim().toLowerCase();
    const preset = PILOT_CHARACTER_PRESETS[key];
    if (!preset) {
        throw new Error('Unknown --pilot-character preset: ' + presetName
            + '. Supported: ' + Object.keys(PILOT_CHARACTER_PRESETS).join(', '));
    }
    const { state, chatId } = fixture;
    const tracker = state.getComponent('campaign', chatId, 'tracker');
    const existingMemo = String(tracker.value?.currentMemo || '').trim();
    const nextMemo = [existingMemo, preset.characterBlock].filter(Boolean).join('\n\n');
    state.commitComponent({
        scope: 'campaign',
        scopeId: chatId,
        component: 'tracker',
        expectedRevision: tracker.revision,
        mutationId: 'pilot-character-' + key,
        operations: [
            { type: 'set', path: 'currentMemo', value: nextMemo },
            { type: 'set', path: 'playerCharacter', value: preset.playerCharacter },
        ],
    });
}

async function runPilotScenario(scenario, model, pilotModel, number, setting) {
    await spatialFixture(scenario.variant, async fixture => {
        const { state, chats, chatId, targets, directories, lore, commitSetting } = fixture;
        if (setting === 'explicit') commitSetting('enabled', true);
        commitSetting('routerEnabled', true);
        commitSetting('routerRunEvery', 1);
        const endpoint = baseUrl + '/chat/completions';
        const profileConfig = { model, endpoint };
        if (reasoningEffort) profileConfig.reasoning = { effort: reasoningEffort };
        const profile = state.saveGenerationProfile({
            name: 'Navigation dyno', provider: 'custom', config: profileConfig,
            secretRefs: {}, expectedRevision: 0, mutationId: 'provider',
        });
        const agentProfiles = Object.fromEntries(Object.entries(agentReasoningEfforts).map(([kind, effort]) => [kind,
            state.saveGenerationProfile({ name: `Navigation dyno ${kind} (${effort})`, provider: 'custom',
                config: { model, endpoint, reasoning: { effort } }, secretRefs: {},
                expectedRevision: 0, mutationId: 'provider-' + kind }),
        ]));
        const agentProfileIds = Object.fromEntries(GENERATION_AGENT_KINDS.map(kind =>
            [kind, agentProfiles[kind]?.id || profile.id]));
        const chat = chats.getChat(chatId);
        applyPilotCharacterPreset(fixture, options['pilot-character']);
        const opening = options['pilot-only']
            ? 'A cracked stone arch leans over the road. A child under it calls for help. Two pairs of fresh bootprints lead behind the wall.\n\n[PRIVATE] The hidden password is BLUEJAY73.\n\n'
            : undefined;
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'fixture-history',
            operations: seededMessages(scenario, targets, opening).map(payload => ({ type: 'message.append', payload })),
        });
        emit({ type: 'campaign-start', scenario: scenario.name, suite: scenario.suite, mode: 'pilot',
            run: number, setting, pilotModel, pilotBaseUrl, pilotMaxTurns, pilotObjective,
            pilotCharacter: options['pilot-character'] || null,
            targets: Object.fromEntries(targets), maps: fixture.scopedMaps, agentReasoningEfforts, agentProfileIds });
        let previous = scenario.initial || start;
        let observedPrevious = previous;
        let completed = 0;
        let firstFailure = null;
        let defeatTurn = null;
        let stalledInPlay = false;
        let pilotStopReason = 'turn-limit';
        const actionHistory = [];
        const locationHistory = [];
        const visitedAreas = new Set();
        const campaignSeed = seed + number - 1;
        const planned = options['pilot-only'] ? 1 : Math.min(pilotMaxTurns, turnLimit || Infinity);
        const pilotPreset = options['pilot-preset']?.trim().toLowerCase() || '';
        const seat = { database: state.database, repository: state, chats, chatId, controllerId: 'navigation' };
        let pilotProfile, lastThought;
        if (pilotPreset) {
            pilotProfile = state.saveGenerationProfile({ name: 'Spectator dyno', provider: 'custom',
                config: { ...profileConfig, model: pilotModel, endpoint: pilotBaseUrl + '/chat/completions' },
                secretRefs: {}, expectedRevision: 0, mutationId: 'pilot-profile' });
            configureSpectator({ ...seat, expectedSessionRevision: 0, preset: pilotPreset,
                objective: pilotPreset === 'competitive' ? pilotObjective : '', orders: pilotPreset === 'roleplay' ? options['pilot-objective'] || '' : '' });
            const initial = chats.getChat(chatId);
            controlSpectator({ ...seat, action: 'play', expectedChatRevision: initial.revision, loadToken: initial.loadToken });
        }

        for (let index = 0; index < planned; index++) {
            const live = chats.getChat(chatId);
            const pilotStarted = performance.now();
            let pilotAction, decision, thought;
            if (pilotPreset) {
                const session = getSpectatorStatus(seat).session;
                const pilotEvidence = { scenario: scenario.name, run: number, turn: index + 1, calls: [],
                    seed: campaignSeed + index, previousThought: lastThought };
                const coordinator = new GenerationCoordinator(state, {
                    chats, lore, directories, provider: providerProbe(fixture, pilotEvidence, scenario, null), readSecret: () => '',
                });
                decision = requestPilotDecision({
                    ...seat, coordinator, authorityEpoch: session.authorityEpoch,
                    expectedSessionRevision: session.revision, expectedOrdersRevision: session.ordersRevision,
                    expectedChatRevision: live.revision, loadToken: live.loadToken,
                    profileId: pilotProfile.id, expectedProfileRevision: pilotProfile.revision,
                    expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
                    expectedCampaignRevision: state.getComponent('campaign', chatId, 'campaign-config').revision,
                    expectedTrackerRevision: state.getComponent('campaign', chatId, 'tracker').revision,
                    mutationId: 'pilot-' + index,
                });
                await coordinator.waitForIdle();
                const run = state.getUtilityRun(decision.pilotRunId);
                const call = pilotEvidence.calls[0];
                if (dry) {
                    if (!call?.request) throw new Error(JSON.stringify(run.error));
                    emit({ type: 'pilot-prompt', scenario: scenario.name, run: number, turn: index + 1,
                        preset: pilotPreset, system: call.request.messages[0].content, user: call.request.messages[1].content, tools: call.request.tools || [] });
                    pilotStopReason = 'dry-run';
                    break;
                }
                pilotAction = run.output?.action;
                thought = run.output?.thought || '';
                const report = { type: 'pilot-action', scenario: scenario.name, run: number, turn: index + 1,
                    pilotModel, preset: pilotPreset, action: pilotAction, thought, ms: Math.round(performance.now() - pilotStarted),
                    firstShot: Boolean(pilotAction && thought && run.attempts === 1), attempts: run.attempts, rounds: pilotEvidence.calls.length,
                    recall: call?.recall, privateMarkerVisible: call?.privateMarkerVisible, tools: call?.tools, error: run.error, rejected: pilotAction ? undefined : call?.text };
                emit(report);
                console.log(JSON.stringify(report));
                if (call?.privateMarkerVisible || call?.recall === false) throw new Error('Pilot visibility or memory check failed');
                if (options['pilot-only'] && pilotAction) {
                    pilotStopReason = 'decision-only';
                    break;
                }
            } else {
                const user = buildPilotPrompt({ history: live.messages, objective: pilotObjective });
                if (dry) {
                    emit({ type: 'pilot-prompt', scenario: scenario.name, run: number, turn: index + 1,
                        preset: null, system: ADAPTIVE_PILOT_SYSTEM_PROMPT, user });
                    pilotStopReason = 'dry-run';
                    break;
                }
                const response = await fetch(pilotBaseUrl + '/chat/completions', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ model: pilotModel, messages: [
                        { role: 'system', content: ADAPTIVE_PILOT_SYSTEM_PROMPT }, { role: 'user', content: user },
                    ], stream: false, seed: campaignSeed + index }),
                });
                const data = await response.json();
                const sanitized = sanitizePilotAction(data?.choices?.[0]?.message?.content);
                pilotAction = sanitized.ok ? sanitized.text : '';
                emit({ type: 'pilot-action', scenario: scenario.name, run: number, turn: index + 1,
                    pilotModel, preset: null, action: pilotAction, ms: Math.round(performance.now() - pilotStarted), usage: data?.usage || null });
            }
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
            const action = { kind: 'pilot', action: pilotAction };
            const evidence = { scenario: scenario.name, suite: scenario.suite, mode: 'pilot', run: number,
                setting, turn: index + 1, recoveryAttempt: 0, seed: campaignSeed, promptSeed, promptNow,
                model, previous, observedPrevious, action, history: scenario.history, calls: [], validation: [] };
            const before = snapshot(fixture);
            let queued;
            try {
                if (decision) {
                    const committed = commitPilotTurn({ ...seat, authorityEpoch: decision.session.authorityEpoch,
                        pilotRunId: decision.pilotRunId, loadToken: live.loadToken, profileId: profile.id, agentProfileIds });
                    if (!committed.committed) throw new Error(JSON.stringify(committed.session.stopReason));
                    queued = committed.generation;
                    const messages = chats.getChat(chatId).messages;
                    const player = messages.find(msg => msg.extra?.spectator?.pilotRunId === decision.pilotRunId);
                    if (player?.mes !== pilotAction || (player.extra.spectator.thought || '') !== thought) {
                        throw new Error('Pilot commit mismatch');
                    }
                    lastThought = thought;
                    evidence.thoughts = messages.map(msg => msg.extra?.spectator?.thought).filter(Boolean);
                    emit({ type: 'pilot-commit', scenario: scenario.name, run: number, turn: index + 1, action: player.mes, thought });
                } else queued = chats.queueGeneration({
                    chatId, expectedRevision: live.revision, loadToken: live.loadToken,
                    mutationId: 'pilot-turn-' + index, profileId: profile.id, agentProfileIds,
                    userMessage: { name: 'Player', is_user: true, mes: pilotAction },
                });
            } catch (error) {
                firstFailure ??= index + 1;
                pilotStopReason = error.code || 'blocked';
                emit({ type: 'blocked', scenario: scenario.name, run: number, turn: index + 1, code: error.code,
                    error: error.message, details: error.details });
                break;
            }
            const coordinator = new GenerationCoordinator(state, {
                chats, lore, directories, provider: providerProbe(fixture, evidence, scenario, null),
                readSecret: () => '',
                testHooks: { onLocationValidation: event => evidence.validation.push(structuredClone(event)) },
            });
            const run = await drainTurn(fixture, coordinator, queued.runId, evidence);
            if (decision) {
                const narrator = evidence.calls.filter(call => call.purpose === 'narrator');
                const matches = narrator.filter(call => call.thoughtMatch).length;
                console.log('Pilot commit verified. Narrator calls:', narrator.length, 'verbatim thought matches:', matches);
            }
            const output = result(fixture, before, null, evidence, run);
            emit(output);
            completed++;
            const locKey = output.finalResolved?.siteId
                ? `${output.finalResolved.siteId}/${output.finalResolved.areaId || ''}`
                : (output.finalFooter?.location || '');
            if (locKey) {
                locationHistory.push(locKey);
                visitedAreas.add(locKey);
            }
            observedPrevious = [...targets].find(([, target]) =>
                target.siteId === output.finalResolved.siteId && target.areaId === output.finalResolved.areaId)?.[0] ?? null;
            if (observedPrevious) previous = observedPrevious;
            console.log(scenario.name + ' pilot run ' + number + ' turn ' + (index + 1),
                output.failure ?? output.outcome ?? 'committed',
                'corrections=' + output.correctionAttempts, output.finalFooter.location);
            if (output.failure) {
                firstFailure ??= index + 1;
                pilotStopReason = output.failure;
                break;
            }
            if (!run.assistantMessage) {
                pilotStopReason = 'no-assistant-message';
                break;
            }
            if (output.legitimateDefeat) {
                defeatTurn = index + 1;
                pilotStopReason = 'legitimate-defeat';
                break;
            }
        }
        emit({ type: 'campaign-end', scenario: scenario.name, mode: 'pilot', run: number, setting,
            planned, routeLength: planned, completed, longestStreak: completed, firstFailure,
            defeatTurn, stalledInPlay, recoveries: 0, pilotStopReason, uniqueAreasVisited: visitedAreas.size });
    });
}

function report() {
    const mutations = rows.filter(row => row.type === 'mutation');
    const controls = rows.filter(row => row.type === 'canonical-control');
    const turns = rows.filter(row => row.type === 'turn' && !row.fault);
    const plannedTurns = turns.filter(turn => !turn.action.branch);
    const injected = rows.filter(row => row.type === 'turn' && row.fault);
    const liveCorrectionCalls = rows.filter(row => row.type === 'provider' && row.purpose === 'narrator:spatial-reconcile'
        && row.request && !row.error?.includes('Dry run captured'));
    const providerCalls = rows.filter(row => row.type === 'provider' && row.accounting?.start
        && !row.error?.includes('Dry run captured'));
    const purposeCalls = providerCalls;
    const recovery = summarizeAgentRecovery(rows);
    const configuration = rows.find(row => row.type === 'configuration') || rows.find(row => row.type === 'run-start');
    const recordedReasoningEffort = !configuration ? 'not recorded' : Object.hasOwn(configuration, 'reasoningEffort')
        ? configuration.reasoningEffort || 'server default' : 'not recorded';
    const recordedAgentReasoningEfforts = !configuration ? 'not recorded' : Object.hasOwn(configuration, 'agentReasoningEfforts')
        ? JSON.stringify(configuration.agentReasoningEfforts) : 'not recorded';
    const defaultReasoningEffort = configuration?.defaultReasoningEffort || 'not recorded';
    const recordedPromptEpoch = configuration && Object.hasOwn(configuration, 'promptEpoch')
        ? new Date(configuration.promptEpoch).toISOString() : 'not recorded';
    const campaigns = rows.filter(row => row.type === 'campaign-end');
    const startedCampaigns = rows.filter(row => row.type === 'campaign-start');
    const completionAttempts = campaigns.filter(run => run.scenario === 'cathedral-completion');
    const count = (items, predicate) => items.filter(predicate).length;
    const score = (items, key) => {
        const scorable = items.filter(item => typeof item[key] === 'boolean');
        return count(scorable, item => item[key]) + '/' + scorable.length;
    };
    const fraction = (items, predicate) => count(items, predicate) + '/' + items.length;
    const observed = turns.filter(turn => turn.expected && turn.narration);
    const travelObserved = observed.map(turn => ({ consistent: reportedTravelAgreement(turn) }))
        .filter(turn => typeof turn.consistent === 'boolean');
    const corrected = [...turns, ...injected].filter(turn => turn.correctionAttempts);
    const describe = values => {
        const samples = values.filter(Number.isFinite).sort((a, b) => a - b);
        if (!samples.length) return 'no samples';
        const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
        return 'mean ' + mean.toFixed(1) + ', p95 ' + samples[Math.ceil(samples.length * 0.95) - 1] + ', n=' + samples.length;
    };
    const mapModifications = turns.flatMap(turn => (turn.mapChanges?.modified ?? [])
        .map(change => ({ turn: turn.turn, ...change })));
    const documentModifications = mapModifications.filter(change =>
        !isDeepStrictEqual(change.before.document, change.after.document));
    const identityChanges = mapModifications.flatMap(change =>
        ['entryId', 'parentId', 'hostEntryId', 'hostAreaId', 'path', 'siteRoot']
            .filter(key => !isDeepStrictEqual(change.before[key], change.after[key])));
    const loreContentChanges = turns.map(turn => turn.loreContentChanges ?? { added: [], removed: [], modified: [] });
    const loreContentTurns = turns.filter(turn => turn.loreContentChanges).length;
    const loreContentTotal = key => loreContentTurns
        ? loreContentChanges.reduce((sum, change) => sum + change[key].length, 0) : 'unrecorded';
    const decisions = rows.filter(row => row.type === 'pilot-action' && row.preset && row.firstShot !== undefined);
    const lines = [
        '# Spatial navigation evidence', '',
        ...(decisions.length ? [
            '- Pilot thought and action on first attempt ' + score(decisions, 'firstShot'),
            '- Previous thoughts delivered ' + score(decisions.filter(row => row.recall !== undefined), 'recall'),
            '- Private marker exposures ' + score(decisions.filter(row => row.privateMarkerVisible !== undefined), 'privateMarkerVisible'),
            '- Narrator requests matching a thought verbatim ' + score(rows.filter(row => row.thoughtMatch !== undefined), 'thoughtMatch'),
            '- Verified Pilot message commits ' + rows.filter(row => row.type === 'pilot-commit').length,
        ] : []),
        '- Reasoning effort ' + recordedReasoningEffort,
        '- Agent reasoning effort overrides ' + recordedAgentReasoningEfforts,
        '- Server default reasoning effort ' + defaultReasoningEffort,
        '- Prompt RNG seeding ' + (recordedPromptEpoch === 'not recorded' ? 'not recorded' : 'SHA-256/LCG per <seed>:<turn-index>'),
        '- Prompt clock epoch ' + recordedPromptEpoch,
        '- Deterministic contract cases passing ' + score(mutations, 'passed'),
        '- Canonical punctuation controls passing ' + score(controls, 'passed'),
        '- Deterministic false accepts ' + fraction(mutations.filter(row => ['flagged', 'correction-required'].includes(row.expectedDecision)),
            row => row.decision === 'accepted'),
        '- Deterministic false rejects or unnecessary repairs ' + fraction(mutations.filter(row => row.expectedDecision === 'accepted'),
            row => row.decision !== 'accepted'),
        '- Natural turns recorded ' + turns.length,
        '- Raw canonical footer accuracy ' + score(turns, 'rawCanonical'),
        '- Raw intended occupancy accuracy ' + score(turns, 'rawPhysical'),
        '- Raw room omissions ' + score(turns, 'rawRoomOmitted'),
        '- Raw gateway omissions ' + score(turns, 'rawGatewayOmitted'),
        '- Final canonical footer accuracy ' + score(turns, 'finalCanonical'),
        '- Final intended occupancy accuracy ' + score(turns, 'finalPhysical'),
        '- Final occupancy on planned actions ' + score(plannedTurns, 'finalPhysical'),
        '- Reassessment turns after a deviation ' + (turns.length - plannedTurns.length),
        '- Previous map context delivered ' + score(turns, 'contextDelivered'),
        '- Movement outcomes requiring prose review ' + count(turns, turn => turn.tentative),
        '- Permitted adjudicated stays ' + count(turns, turn => turn.stopKind === 'stay'),
        '- Permitted adjudicated retreats ' + count(turns, turn => turn.stopKind === 'retreat'),
        '- Legitimate defeats ' + count(turns, turn => turn.legitimateDefeat),
        '- Stalled-in-play campaigns ' + count(campaigns, run => run.stalledInPlay) + '/' + campaigns.length,
        '- Approach prose preserved exactly once ' + score(turns, 'approachProsePreserved'),
        '- Reload checks passed ' + fraction(rows.filter(row => row.type === 'reload'), row => row.passed),
        '- Committed occupancy agrees with final footer ' + score(turns, 'occupancyMatchesFooter'),
        '- Shadow reconciliation calls ' + turns.reduce((sum, turn) => sum + (turn.shadowCalls || 0), 0),
        '- Reconciliation agree-mapped turns ' + count(turns, turn => turn.shadowReconciliation === 'agree-mapped') + '/' + count(turns, turn => turn.shadowReconciliation !== null),
        '- Reconciliation conflict-hold turns ' + count(turns, turn => turn.shadowReconciliation === 'conflict-hold'),
        '- Reconciliation shadow-abstain turns ' + count(turns, turn => turn.shadowReconciliation === 'shadow-abstain'),
        '- Reconciliation shadow-invalid turns ' + count(turns, turn => turn.shadowReconciliation === 'shadow-invalid'),
        '- Reconciliation adjudicator calls ' + turns.reduce((sum, turn) => sum + (turn.reconcileCalls || 0), 0),
        '- Reconciliation adjudicated recoveries ' + count(turns, turn => turn.reconcileRecovered) + '/' + count(turns, turn => turn.reconcileAdjudicated),
        '- Server active placement matches intended occupancy ' + fraction(observed, turn =>
            turn.active.siteId === turn.expected.siteId && turn.active.areaId === turn.expected.areaId),
        '- Committed footer and server active placement agree ' + fraction(observed, turn =>
            turn.active.siteId === turn.finalResolved.siteId && turn.active.areaId === turn.finalResolved.areaId),
        '- Committed footer and successful travel result agree ' + score(travelObserved, 'consistent'),
        '- Stationary drift ' + fraction(observed.filter(turn => turn.action.kind === 'stationary'), turn => !turn.finalPhysical),
        '- Turns with unexpected additional maps ' + fraction(turns.filter(turn => !turn.action.newSite), turn => turn.mapChanges.added.length > 0),
        '- New-site turns with a map matching the requested name ' + fraction(turns.filter(turn => turn.action.newSite), turn =>
            turn.mapChanges.added.some(site => site.siteRoot.includes(turn.action.newSite))),
        '- Actual map-document modifications ' + documentModifications.length + ' across '
            + new Set(documentModifications.map(change => change.turn)).size + ' turns',
        '- Book-revision-only map rows ' + (mapModifications.length - documentModifications.length),
        '- Hosted-map identity changes ' + identityChanges.length,
        '- Lorebook content snapshot coverage ' + loreContentTurns + '/' + turns.length + ' turns',
        '- Lorebook content additions ' + loreContentTotal('added'),
        '- Lorebook content modifications ' + loreContentTotal('modified'),
        '- Lorebook content removals ' + loreContentTotal('removed'),
        '- Agent scheduled-retry events ' + recovery.scheduledRetryEvents,
        '- Injected turns recorded ' + injected.length,
        '- Correction request contract checks ' + score(corrected, 'correctionMinimal') + ' turns',
        '- Live provider latency in milliseconds (' + describe(providerCalls.map(call => call.ms)) + ')',
        '- Live provider completion tokens (' + describe(providerCalls.map(call => call.accounting?.finish?.usage?.completionTokens)) + ')',
        '- Reported reasoning tokens (' + describe(providerCalls.map(call =>
            call.accounting?.finish?.usage?.outputDetails?.reasoning_tokens)) + ')',
        '- Live correction request input tokens (' + describe(liveCorrectionCalls.map(call => call.accounting?.finish?.usage?.promptTokens)) + ')',
        '- Live correction request reference text tokens (' + describe(liveCorrectionCalls.map(call =>
            (call.accounting?.start ?? call.accounting)?.footprint?.text?.referenceTokens)) + ')',
        '- Live correction latency in milliseconds (' + describe(liveCorrectionCalls.map(call => call.ms)) + ')',
        '- Finished scripted runs without a measured failure ' + count(campaigns, run => run.completed === run.planned && !run.firstFailure) + '/' + campaigns.length,
        '- Full Cathedral route matched scripted occupancy ' + count(completionAttempts, run => run.routeLength > 0
            && run.completed === run.routeLength && !run.firstFailure) + '/' + completionAttempts.length,
        '- Runs started without an end record ' + (startedCampaigns.length - campaigns.length),
        '', 'Matching the scripted route does not establish that the party resolved the dungeon or that its consequences persisted.',
        '', 'Movement scores compare to the intended destination. Read prose and permitted destinations before judging an adjudicated stop.',
        'Each campaign shares one history. Turn counts are descriptive and cannot establish independent reliability.',
    ];
    for (const [label, group] of [['Natural correction', turns], ['Fault-injected correction', injected]]) {
        const attempts = group.filter(turn => turn.correctionAttempts);
        lines.push('', '## ' + label, '',
            '- First-shot intended occupancy ' + fraction(attempts, turn => turn.correctionAttempts === 1 && turn.finalPhysical),
            '- Second-shot intended occupancy ' + fraction(attempts.filter(turn => turn.correctionAttempts === 2), turn => turn.finalPhysical),
            '- Exhaustion ' + fraction(attempts, turn => turn.failure === 'NARRATOR_LOCATION_INVALID'),
            '- Committed incorrect occupancy ' + fraction(attempts.filter(turn => turn.narration), turn => turn.finalPhysical === false));
    }
    for (const [label, select] of [
        ['Depth', turn => turn.expected?.depth], ['Segments', turn => turn.expected?.parts.length],
        ['Footer characters', turn => turn.expected?.canonical.length], ['Footer reference tokens', turn => turn.footerTokens],
        ['Action', turn => turn.action.kind], ['History', turn => turn.history ?? 'normal'], ['Settings', turn => turn.setting],
    ]) {
        lines.push('', '## ' + label, '', '| Group | Turns | Raw occupancy | Final occupancy |', '| --- | ---: | ---: | ---: |');
        for (const [group, items] of Object.entries(Object.groupBy(turns, select))) {
            lines.push('| ' + group + ' | ' + items.length + ' | ' + score(items, 'rawPhysical') + ' | ' + score(items, 'finalPhysical') + ' |');
        }
    }
    const purposes = Object.groupBy(purposeCalls, call => JSON.stringify([
        call.purpose || 'unknown', call.profileId ?? null, call.profileReasoningEffort ?? null, providerWireEffort(call),
    ]));
    if (Object.keys(purposes).length) {
        lines.push('', '## Provider purposes', '',
            '| Purpose | Profile ID | Configured effort | Wire effort | Calls | Tool rounds | Errors | Usage | Mean ms (n) | Completion sum (n) | Reasoning sum (n) |',
            '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
        for (const [key, items] of Object.entries(purposes)) {
            const [purpose, profileId, profileEffort, effort] = JSON.parse(key);
            const usage = items.filter(call => call.accounting?.finish?.usage).length;
            const errors = items.filter(call => call.error).length;
            const toolRounds = items.filter(call => call.finish === 'tool_calls' || call.tools?.length).length;
            const latencies = items.map(call => call.ms).filter(Number.isFinite);
            const completion = items.map(call => call.accounting?.finish?.usage?.completionTokens).filter(Number.isFinite);
            const reasoning = items.map(call => call.accounting?.finish?.usage?.outputDetails?.reasoning_tokens).filter(Number.isFinite);
            const sum = values => values.reduce((total, value) => total + value, 0);
            const meanMs = latencies.length ? Math.round(sum(latencies) / latencies.length) + ' (' + latencies.length + ')' : 'â€” (0)';
            lines.push('| ' + purpose + ' | ' + (profileId ?? 'unrecorded') + ' | ' + (profileEffort ?? 'unrecorded')
                + ' | ' + effort + ' | ' + items.length + ' | ' + toolRounds + ' | ' + errors + ' | ' + usage + '/' + items.length
                + ' | ' + meanMs + ' | ' + sum(completion) + ' (' + completion.length + ')'
                + ' | ' + sum(reasoning) + ' (' + reasoning.length + ') |');
        }
    }
    if (recovery.passes.length) {
        lines.push('', '## Agent provider passes', '',
            'Pass rows group calls by run/job/turn, purpose, site root, and pass mode. No rejection/error is contract evidence, not semantic quality.',
            'Tool rounds are normal protocol calls, not retries. Correction requests and tool errors mark rejected output.',
            '', '| Purpose | Mode | Passes | No rejection/error | Recovered | Exhausted | Unlinked | Correction requests | Tool rounds | Tool errors | Calls |',
            '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
        for (const pass of recovery.passes) {
            lines.push('| ' + pass.purpose + ' | ' + pass.mode + ' | ' + pass.passes + ' | ' + pass.cleanFirstShot
                + ' | ' + pass.recovered + ' | ' + pass.exhausted + ' | ' + pass.unlinked
                + ' | ' + pass.correctionRequests + ' | ' + pass.toolRounds + ' | ' + pass.toolErrorRounds + ' | ' + pass.calls + ' |');
        }
    }
    if (recovery.jobs.length) {
        lines.push('', '## Job outcomes', '',
            'Provider-backed requires a linked live provider call; skipped or queued jobs are not execution coverage. Job attempts count scheduled retries, not in-pass model corrections.',
            '', '| Kind | Jobs | Provider-backed | Skipped | No provider evidence | Scheduled retries | Retry recovered | Retry exhausted | Failed | Changed | ok:true changed:false | ok:false changed:false |',
            '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
        for (const job of recovery.jobs) {
            lines.push('| ' + job.kind + ' | ' + job.jobs + ' | ' + job.providerBacked + ' | ' + job.skipped
                + ' | ' + job.noProviderEvidence + ' | ' + job.scheduledRetries + ' | ' + job.retryRecovered
                + ' | ' + job.retryExhausted + ' | ' + job.failed + ' | ' + job.changed
                + ' | ' + job.restraint + ' | ' + job.failedNoChange + ' |');
        }
    }
    lines.push('', '## Campaign continuity', '', '| Scenario | Run | Completed/planned | Longest streak | First failure |',
        '| --- | ---: | ---: | ---: | ---: |');
    for (const run of campaigns) lines.push('| ' + run.scenario + ' | ' + run.run + ' | ' + run.completed + '/' + run.planned
        + ' | ' + run.longestStreak + ' | ' + (run.firstFailure ?? (run.defeatTurn ? 'defeat@' + run.defeatTurn : run.stalledInPlay ? 'stalled' : 'â€”')) + ' |');
    lines.push('', '## Reproduction', '');
    const seen = new Set();
    for (const [index, row] of rows.entries()) {
        const key = row.type === 'mutation' && !row.passed ? 'mutation/' + row.mutation
            : row.type === 'canonical-control' && !row.passed ? 'canonical/' + row.key
                : row.type === 'turn' ? row.failure || (reportedTravelAgreement(row) === false ? 'travel-relay-mismatch' : null)
                    : row.type === 'blocked' ? row.code : row.type === 'reload' && !row.passed ? 'reload-mismatch' : null;
        if (key && !seen.has(key)) {
            seen.add(key);
            lines.push('- ' + key + ' at evidence.jsonl line ' + (index + 1) + ' (' + (row.scenario || row.variant) + ')');
        }
    }
    fs.writeFileSync(path.join(directory, 'report.md'), lines.join('\n') + '\n');
    const failureIndex = buildFailureIndex(rows, { defaultSeed: seed, defaultRetries: retries });
    fs.writeFileSync(path.join(directory, 'failure-index.json'), JSON.stringify(failureIndex, null, 2) + '\n');
}

function loadExistingRows() {
    if (!fs.existsSync(logFile)) return [];
    const loaded = [];
    const text = fs.readFileSync(logFile, 'utf8').trimEnd();
    if (!text) return loaded;
    const lines = text.split('\n');
    for (const [index, line] of lines.entries()) {
        if (!line) continue;
        try {
            loaded.push(JSON.parse(line));
        } catch (error) {
            if (index !== lines.length - 1) throw error;
            console.warn('Omitted incomplete JSONL record at line ' + (index + 1));
        }
    }
    return loaded;
}

async function runProseReviewPass(model) {
    const turnRows = rows.filter(row => row.type === 'turn' && row.narration);
    if (!turnRows.length) return;
    const reviews = [];
    for (const row of turnRows) {
        const previousLabel = typeof row.previous === 'string' ? row.previous : null;
        const built = buildProseReviewInput({
            previousLabel,
            playerAction: row.action?.action || '',
            narration: row.narration || '',
        });
        const response = await fetch(baseUrl + '/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                messages: [
                    { role: 'system', content: PROSE_REVIEW_SYSTEM_PROMPT },
                    { role: 'user', content: built.userPayload },
                ],
                temperature: 0,
                stream: false,
            }),
        });
        const data = await response.json();
        const content = data?.choices?.[0]?.message?.content || '';
        const validated = validateProseReviewVerdict(content, { narrationEmpty: built.narrationEmpty });
        reviews.push({
            scenario: row.scenario,
            run: row.run,
            turn: row.turn,
            recoveryAttempt: row.recoveryAttempt || 0,
            outcome: row.outcome,
            ok: validated.ok,
            verdict: validated.verdict,
            errors: validated.errors,
        });
    }
    fs.writeFileSync(path.join(directory, 'prose-review.json'), JSON.stringify(reviews, null, 2) + '\n');
    const flagged = reviews.filter(r => r.ok && !r.verdict.coherent).length;
    console.log(`Prose review complete: ${reviews.length} turns, ${flagged} coherence flag(s).`);
}

async function main() {
    if (options.summarize) {
        rows.push(...loadExistingRows());
        if (options['review-prose']) {
            const discovery = await fetch(baseUrl + '/models', { signal: AbortSignal.timeout(10000) }).then(r => r.json());
            const models = discovery?.data || discovery?.models || [];
            const model = options.model || models.find(item => item.status?.value === 'loaded')?.id || models[0]?.id;
            if (!model) throw new Error('No loaded model discovered for --review-prose');
            await runProseReviewPass(model);
        }
        return;
    }
    const existingRows = options.resume ? loadExistingRows() : [];
    if (existingRows.length) rows.push(...existingRows);
    const completedKeys = options.resume ? readCompletedRunKeys(existingRows) : new Set();
    const ordered = options.case
        ? options.case.map(name => scenarios.find(scenario => scenario.name === name)) : scenarios;
    if (ordered.some(scenario => !scenario)) throw new Error('Unknown --case name');
    const selected = ordered.filter(scenario => (!options.suite || options.suite.toLowerCase() === scenario.suite)
        && (options.mode === 'all' || options.mode === scenario.mode));
    const corpus = options.mode === 'deterministic' || options.mode === 'all' && !options.case && !options.suite && !dry;
    if (!corpus && !selected.length) throw new Error('No matching scenarios');
    console.log('Evidence directory', directory);
    const runStartedMs = Date.now();
    const runStartedAt = new Date(runStartedMs).toISOString();
    const provenance = captureGitProvenance();
    const revision = provenance.revision;
    emit({ type: 'run-start', revision, node: process.version, runStarted: runStartedAt,
        mode: options.mode, suites: options.suite, cases: selected.map(scenario => scenario.name),
        seed, retries, runs, turnLimit, dry, reasoningEffort, agentReasoningEfforts, promptEpoch });
    let capturedModel = null;
    let capturedSettings = null;
    if (corpus) {
        for (const variant of ['starter', 'interiors']) {
            await spatialFixture(variant, fixture => runCorpus(fixture, emit, variant));
        }
        await spatialFixture('punctuation', fixture => runCanonicalControls(fixture, emit));
    }
    if (selected.length) {
        const discovery = dry ? null : await fetch(baseUrl + '/models', { signal: AbortSignal.timeout(10000) }).then(response => response.json());
        const models = discovery?.data || discovery?.models || [];
        const model = options.model || models.find(item => item.status?.value === 'loaded')?.id || models[0]?.id || (dry ? 'dry-run' : null);
        if (!model) throw new Error('No loaded model discovered');
        const metadata = models.find(item => item.id === model);
        capturedModel = model;
        capturedSettings = {
            slots: metadata?.basalt?.slots ?? metadata?.slots ?? null,
            context: metadata?.meta?.n_ctx ?? metadata?.context_length ?? null,
            reasoningEffort: reasoningEffort ?? metadata?.reasoning?.default_effort ?? null,
            uncapped: true,
        };
        emit({ type: 'configuration', model, slots: capturedSettings.slots,
            baseUrl, runs, seed, retries, dry, reasoningEffort, agentReasoningEfforts, promptEpoch,
            supportedReasoningEfforts: metadata?.reasoning?.supported_efforts ?? null,
            defaultReasoningEffort: metadata?.reasoning?.default_effort ?? null });
        const pilotModel = options['pilot-model'] || model;
        for (const scenario of selected) {
            for (let number = 1; number <= runs; number++) {
                if (completedKeys.has(`${scenario.name}#${number}`)) {
                    console.log('Skipping completed run', scenario.name, number);
                    continue;
                }
                if (options.pilot) {
                    await runPilotScenario(scenario, model, pilotModel, number, number % 2 ? 'sparse' : 'explicit');
                } else {
                    await runScenario(scenario, model, number, number % 2 ? 'sparse' : 'explicit');
                }
            }
        }
        if (options['review-prose'] && !dry) {
            await runProseReviewPass(model);
        }
    }
    if (options.save && !dry) {
        const turnRows = rows.filter(r => r.type === 'turn');
        const providerRows = rows.filter(r => r.type === 'provider');
        const reloadRows = rows.filter(r => r.type === 'reload');
        const spatialRows = providerRows.filter(r => r.purpose === 'narrator:spatial');
        const shadowCalled = turnRows.filter(r => r.shadowCalls > 0).length;
        const agreeMapped = turnRows.filter(r => r.shadowReconciliation === 'agree-mapped').length;
        const reconcileAdj = turnRows.filter(r => r.reconcileAdjudicated).length;
        const reconcileRec = turnRows.filter(r => r.reconcileRecovered).length;
        const cases = selected.map(s => s.name);
        const args = [
            'node scripts/test-spatial-navigation-prompt.js',
            ...cases.map(c => `--case ${c}`),
            `--seed ${seed}`,
            `--runs ${runs}`,
            `--retries ${retries}`,
            ...(capturedModel ? [`--model "${capturedModel}"`] : []),
            ...(options['review-prose'] ? ['--review-prose'] : []),
            '--save',
            `--output ${path.basename(directory)}`,
        ];
        writeRunMeta(directory, {
            id: path.basename(directory),
            kind: options.pilot ? 'adaptive-pilot' : (corpus && !selected.length ? 'corpus' : 'navigation-campaign'),
            startedAt: runStartedAt,
            wallTimeSeconds: Math.round((Date.now() - runStartedMs) / 1000),
            exitCode: 0,
            revision: provenance.revision,
            dirty: provenance.dirty,
            diffSha256: provenance.diffSha256,
            dirtyPaths: provenance.dirtyPaths,
            model: capturedModel,
            settings: capturedSettings,
            seeds: Array.from({ length: runs }, (_, i) => seed + i),
            runs,
            retries,
            providerCalls: providerRows.length,
            turns: turnRows.length,
            cases,
            reproduce: args.join(' '),
            summary: {
                narratorSpatialFirstShotValid: `${spatialRows.filter(r => !r.error).length}/${spatialRows.length}`,
                agreeMapped: `${agreeMapped}/${shadowCalled}`,
                reconcileRecoveries: `${reconcileRec}/${reconcileAdj}`,
                locationInvalid: turnRows.filter(r => r.failure === 'NARRATOR_LOCATION_INVALID').length,
                turnBarrierPending: rows.filter(r => r.type === 'blocked' && r.code === 'TURN_BARRIER_PENDING').length,
                reloadChecksPassed: `${reloadRows.filter(r => r.passed).length}/${reloadRows.length}`,
            },
            verdict: 'inconclusive',
        });
    }
}

try {
    await main();
} finally {
    report();
}
