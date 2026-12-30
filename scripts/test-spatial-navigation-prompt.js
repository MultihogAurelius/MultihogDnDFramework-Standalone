import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { loadDungeonMapContext } from '../src/multihog/dungeon-map-context.js';
import { composeLorebookAgentContext } from '../src/multihog/lorebook-agent-context.js';
import { generationSettings } from '../src/multihog/generation-settings.js';
import { resolvePlayerBubble } from '../public/scripts/extensions/multihog/map-evolution-lib.js';
import { findFooterLocationField, resolveCurrentMapPlacement } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { parseMapAgentClassification } from '../public/scripts/extensions/multihog/map-agent-classifier.js';
import { setConfigFilePath } from '../src/util.js';
import { scenarios, start } from './spatial-navigation-cases.js';

setConfigFilePath(path.resolve(import.meta.dirname, '../config.yaml'));
const { GenerationCoordinator } = await import('../src/multihog/generation-coordinator.js');
const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
const { measurePromptText } = await import('../src/multihog/prompt-accounting.js');
const { field, footer, locate, mapsFor, runCanonicalControls, runCorpus, spatialFixture } = await import('./spatial-navigation-fixture.js');

const { values: options } = parseArgs({ options: {
    'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' }, model: { type: 'string' },
    mode: { type: 'string', default: 'all' }, case: { type: 'string', multiple: true }, suite: { type: 'string' },
    'dry-run': { type: 'boolean' }, 'fail-fast': { type: 'boolean' }, cot: { type: 'boolean' },
    runs: { type: 'string', default: '1' }, seed: { type: 'string', default: '42' },
    retries: { type: 'string', default: '1' }, turns: { type: 'string' },
    output: { type: 'string' }, summarize: { type: 'string' }, save: { type: 'boolean' },
} });

function integer(name, minimum) {
    const value = Number(options[name]);
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error('Invalid --' + name);
    return value;
}

const baseUrl = options['base-url'].replace(/\/+$/, '');
const runs = integer('runs', 1);
const seed = integer('seed', 0);
const retries = integer('retries', 0);
const turnLimit = options.turns && integer('turns', 1);
const dry = options['dry-run'];
const rows = [];
const evidenceRoot = path.resolve(import.meta.dirname, '../docs/spatial-navigation-evidence');
const requested = options.summarize || options.output;
if (!requested) fs.mkdirSync(evidenceRoot, { recursive: true });
const directory = requested
    ? path.resolve(path.basename(requested) === requested ? evidenceRoot : '.', requested)
    : fs.mkdtempSync(path.join(evidenceRoot, '.spatial-navigation-report-'));
fs.mkdirSync(directory, { recursive: true });
const logFile = path.join(directory, 'evidence.jsonl');
if (!options.summarize) fs.closeSync(fs.openSync(logFile, 'wx'));
function emit(row) {
    rows.push(row);
    fs.appendFileSync(logFile, JSON.stringify(row) + '\n');
}

function seededMessages(scenario, targets) {
    const target = targets.get(scenario.initial || start);
    const messages = [{ name: 'Narrator', is_user: false, mes: 'You pause to take stock of your surroundings.\n\n' + field(target.canonical) }];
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
    let call;
    let correctionCalls = 0;
    const provider = createProviderDispatcher({
        logProviderTraffic: false,
        async fetchImpl(url, init) {
            const body = JSON.parse(init.body);
            body.seed = evidence.seed;
            if (body.stream) body.stream_options = { ...body.stream_options, include_usage: true };
            const { messages, ...parameters } = body;
            call.request = { ...parameters, messages: messages.map(({ role, content, name, tool_calls, tool_call_id }) =>
                ({ role, content, name, tool_calls, tool_call_id })) };
            if (dry) {
                if (scenario.fault && call.purpose === 'narrator') {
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
    return { async* dispatch(request) {
        call = { purpose: request.purpose, text: '', tools: [] };
        evidence.calls.push(call);
        const observed = call;
        const started = performance.now();
        const correction = request.purpose === 'narrator:location';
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
                const minimal = JSON.parse(request.messages[1].content);
                observed.correction.minimal = observed.correction.toolCount === 0
                    && request.messages.length === correctionCalls + 1
                    && Object.keys(minimal).sort().join(',') === 'narration,path,previous,rooms'
                    && minimal.narration.length <= 1600;
                if (!dry && fault && fault !== 'live') {
                    const sibling = [...fixture.targets.values()].find(other => other.siteId === target.siteId && other.areaId !== target.areaId);
                    if (fault === 'interruption') throw new Error('Injected provider interruption');
                    if (fault === 'tool') {
                        yield { type: 'tool_call', id: 'fault-tool', name: 'travel', arguments: '{}' };
                    } else {
                        observed.text = fault === 'recover'
                            ? correctionCalls === 1 ? 'UNKNOWN' : target.parts.at(-1)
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
                observed.promptEvidence = observed.request.messages.map(message => String(message.content || ''))
                    .flatMap(content => [...content.matchAll(/\[DUNGEON_REALITY[^\n]*\]\nSite: ([^\n]+)/g)].map(match => match[1]));
                if (!dry && !options.save && !correction) delete observed.request;
            }
            emit({ type: 'provider', scenario: evidence.scenario, run: evidence.run, turn: evidence.turn, ...observed });
        }
    } };
}

function snapshot(fixture) {
    const { state, lore, chatId } = fixture;
    return {
        maps: mapsFor(lore, chatId),
        lore: lore.catalog({ scopeId: chatId }),
        scope: lore.getScopeState(chatId).value,
        tracker: state.getComponent('campaign', chatId, 'tracker').value,
    };
}

function changes(before, after, key) {
    const previous = new Map(before.map(row => [row[key], row]));
    const current = new Map(after.map(row => [row[key], row]));
    return {
        added: after.filter(row => !previous.has(row[key])),
        removed: before.filter(row => !current.has(row[key])),
        modified: after.filter(row => previous.has(row[key]) && !isDeepStrictEqual(previous.get(row[key]), row))
            .map(row => ({ before: previous.get(row[key]), after: row })),
    };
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
    const corrections = evidence.calls.filter(call => call.purpose === 'narrator:location');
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
    const permitted = [expected, ...(evidence.action.kind === 'stationary' ? [] : [previous])].filter(Boolean);
    const finalPhysical = expected ? spatialMatch(finalResolved, expected) : null;
    const finalCanonical = expected ? finalFooter.location === expected.canonical : null;
    const tentative = !evidence.action.newSite && finalPhysical === false && spatialMatch(finalResolved, previous)
        && evidence.action.kind !== 'stationary' && previous !== expected;
    const rawDelivered = raw?.deliveredText ?? raw?.text ?? '';
    const deliveredFooter = footer(rawDelivered);
    const rewritten = narration && deliveredFooter.location !== finalFooter.location;
    const legacyDecision = corrections.length ? 'correction-required' : rewritten ? 'rewritten' : 'unchanged-or-bypassed';
    const validator = narrator?.error?.code === 'NARRATOR_LOCATION_INVALID'
        ? 'rejected' : evidence.validation?.[0]?.decision ?? legacyDecision;
    return {
        type: 'turn', ...evidence, calls: undefined, expected, permitted, contextDelivered,
        rawFooter, rawResolved, rawCanonical: expected ? rawFooter.location === expected.canonical : null,
        rawPhysical: expected ? spatialMatch(rawResolved, expected) : null,
        finalFooter, finalResolved, finalCanonical, finalPhysical, narration, tentative, validator, deliveredFooter,
        footerTokens: expected ? measurePromptText(field(expected.canonical)).textTokens : null,
        rawRoomOmitted: expected?.depth > 1 ? rawFooter.segments.length < 1 || rawFooter.segments.at(-1) === expected.parts.at(-2) : null,
        rawGatewayOmitted: expected?.depth > 1 ? expected.parts.slice(2, -2).filter((_, index) => index % 2 === 0)
            .some(gateway => !rawFooter.segments.includes(gateway)) : null,
        active: { siteId: context.entryId, areaId: placement?.area?.id, bubble, loreOccupiedIds: loreContext?.occupiedIds },
        draft: run.draft ? { id: run.draft.id, message: run.draft.payload?.mes, hasCombatProgress: Boolean(run.draft.payload?.combatProgress) } : null,
        jobs: run.jobs.map(({ kind, status, attempts, error, output }) => ({ kind, status, attempts, error, output })),
        correctionAttempts: corrections.length,
        correctionMinimal: corrections.every(call => call.correction?.minimal),
        correctionPromptTokens: corrections.map(call => call.accounting?.finish?.usage?.promptTokens ?? null),
        correctionOnly: corrections.length && narration ? narration.replace(field(finalFooter.location), '') ===
            rawDelivered.replace(field(deliveredFooter.location), '') : null,
        decisions: corrections.map(call => ({ answer: call.text, toolCalls: call.tools, finish: call.finish, error: call.error, ms: call.ms })),
        classification: classifiers.map(call => parseMapAgentClassification(call.text)),
        duplicateReview: classifiers.slice(1).map(call => call.classifierFeedback),
        mapChanges: maps, loreChanges: changes(before.lore, after.lore, 'id'),
        partyState: { before: before.tracker.partyTravel ?? null, after: after.tracker.partyTravel ?? null },
        trackerChanged: !isDeepStrictEqual(before.tracker, after.tracker),
        accounting: run.providerAccounting,
        failure: narrator?.error?.code || (narrator?.status === 'awaiting_client_tool' ? 'unresolved-turn-continuation' : null)
            || (!contextDelivered ? 'context-omission' : !finalPhysical && expected ? 'occupancy-mismatch' : null)
            || (maps.added.length && !evidence.action.newSite ? 'unexpected-map' : null),
        firstDivergence: !contextDelivered ? 'prompt' : expected && !spatialMatch(rawResolved, expected) ? 'raw-narrator'
            : narrator?.error ? 'validation' : finalPhysical === false ? 'correction-or-commit'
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
        if (!waiting.length || waited >= retries || dry) return run;
        waited++;
        emit({ type: 'scheduled-retry', scenario: evidence.scenario, run: evidence.run, turn: evidence.turn, jobs: waiting });
        const next = Math.min(...waiting.map(job => job.nextAttemptAt));
        await delay(Math.max(0, next - Date.now()));
    }
}

async function runScenario(scenario, model, number, setting) {
    await spatialFixture(scenario.variant, async fixture => {
        const { state, chats, chatId, targets, directories, lore, commitSetting } = fixture;
        if (setting === 'explicit') commitSetting('enabled', true);
        commitSetting('routerEnabled', true);
        commitSetting('routerRunEvery', 1);
        const profile = state.saveGenerationProfile({
            name: 'Navigation dyno', provider: 'custom', config: { model, endpoint: baseUrl + '/chat/completions' },
            secretRefs: {}, expectedRevision: 0, mutationId: 'provider',
        });
        const chat = chats.getChat(chatId);
        chats.commitChat({
            chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'fixture-history',
            operations: seededMessages(scenario, targets).map(payload => ({ type: 'message.append', payload })),
        });
        emit({ type: 'campaign-start', scenario: scenario.name, suite: scenario.suite, run: number, setting,
            targets: Object.fromEntries(targets), maps: fixture.scopedMaps });
        let previous = scenario.initial || start;
        let observedPrevious = previous;
        let streak = 0;
        let longestStreak = 0;
        let firstFailure = null;
        let completed = 0;
        const planned = Math.min(scenario.turns.length, turnLimit || Infinity);
        for (const [index, turn] of scenario.turns.slice(0, planned).entries()) {
            const expected = targets.get(turn.to);
            const waypoint = targets.get(turn.from);
            const waypointName = waypoint?.parts.at(-1);
            const sharedName = waypointName && [...targets.values()].filter(target => target.parts.at(-1) === waypointName).length > 1;
            const waypointDescription = sharedName ? waypointName + ' inside ' + waypoint.parts.at(-2) : waypointName;
            const action = previous !== turn.from && !turn.newSite && waypoint
                ? { ...turn, kind: 'movement', branch: 'return-to-waypoint',
                    action: 'If I am not already at ' + waypointDescription + ', I make my way there by the established route if it is safe. I stop there.' } : turn;
            const aim = action.branch ? waypoint : expected;
            const evidence = { scenario: scenario.name, suite: scenario.suite, run: number, setting, turn: index + 1,
                seed: seed + number - 1, model, previous, observedPrevious, action, history: scenario.history,
                fault: scenario.fault ?? scenario.injection, calls: [], validation: [] };
            const before = snapshot(fixture);
            const live = chats.getChat(chatId);
            let queued;
            try {
                queued = chats.queueGeneration({
                    chatId, expectedRevision: live.revision, loadToken: live.loadToken,
                    mutationId: 'turn-' + index, profileId: profile.id,
                    agentProfileIds: Object.fromEntries(['map-updater', 'map-architect', 'map-evolution', 'lorebook-agent'].map(kind => [kind, profile.id])),
                    userMessage: { name: 'Player', is_user: true, mes: action.action },
                });
            } catch (error) {
                firstFailure ??= index + 1;
                emit({ type: 'blocked', scenario: scenario.name, run: number, turn: index + 1, code: error.code,
                    error: error.message, details: error.details });
                break;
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
                if (scenario.fault && !evidence.calls.some(call => call.purpose === 'narrator:location' && call.request)) {
                    throw new Error('Dry run did not reach the correction provider for ' + scenario.name);
                }
                break;
            }
            const output = result(fixture, before, aim, evidence, run);
            emit(output);
            completed++;
            if (output.failure || output.finalPhysical !== true || action.branch) {
                firstFailure ??= index + 1;
                streak = 0;
            } else longestStreak = Math.max(longestStreak, ++streak);
            console.log(scenario.name + ' run ' + number + ' turn ' + (index + 1), output.failure ?? 'committed',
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
            if (!run.assistantMessage || options['fail-fast'] && output.failure) break;
            observedPrevious = [...targets].find(([, target]) =>
                target.siteId === output.finalResolved.siteId && target.areaId === output.finalResolved.areaId)?.[0] ?? null;
            if (output.finalPhysical) previous = observedPrevious;
        }
        emit({ type: 'campaign-end', scenario: scenario.name, run: number, setting, planned, completed, longestStreak, firstFailure });
    });
}

function report() {
    const mutations = rows.filter(row => row.type === 'mutation');
    const controls = rows.filter(row => row.type === 'canonical-control');
    const turns = rows.filter(row => row.type === 'turn' && !row.fault);
    const plannedTurns = turns.filter(turn => !turn.action.branch);
    const injected = rows.filter(row => row.type === 'turn' && row.fault);
    const liveCorrectionCalls = rows.filter(row => row.type === 'provider' && row.purpose === 'narrator:location'
        && row.request && !row.error?.includes('Dry run captured'));
    const campaigns = rows.filter(row => row.type === 'campaign-end');
    const startedCampaigns = rows.filter(row => row.type === 'campaign-start');
    const count = (items, predicate) => items.filter(predicate).length;
    const score = (items, key) => {
        const scorable = items.filter(item => typeof item[key] === 'boolean');
        return count(scorable, item => item[key]) + '/' + scorable.length;
    };
    const fraction = (items, predicate) => count(items, predicate) + '/' + items.length;
    const observed = turns.filter(turn => turn.expected && turn.narration);
    const corrected = [...turns, ...injected].filter(turn => turn.correctionAttempts);
    const describe = values => {
        const samples = values.filter(Number.isFinite).sort((a, b) => a - b);
        if (!samples.length) return 'no samples';
        const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
        return 'mean ' + mean.toFixed(1) + ', p95 ' + samples[Math.ceil(samples.length * 0.95) - 1] + ', n=' + samples.length;
    };
    const lines = [
        '# Spatial navigation evidence', '',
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
        '- Server active placement matches intended occupancy ' + fraction(observed, turn =>
            turn.active.siteId === turn.expected.siteId && turn.active.areaId === turn.expected.areaId),
        '- Committed footer and server active placement agree ' + fraction(observed, turn =>
            turn.active.siteId === turn.finalResolved.siteId && turn.active.areaId === turn.finalResolved.areaId),
        '- Stationary drift ' + fraction(observed.filter(turn => turn.action.kind === 'stationary'), turn => !turn.finalPhysical),
        '- Turns with unexpected additional maps ' + fraction(turns.filter(turn => !turn.action.newSite), turn => turn.mapChanges.added.length > 0),
        '- New-site turns with a map matching the requested name ' + fraction(turns.filter(turn => turn.action.newSite), turn =>
            turn.mapChanges.added.some(site => site.siteRoot.includes(turn.action.newSite))),
        '- Injected turns recorded ' + injected.length,
        '- Correction request contract checks ' + score(corrected, 'correctionMinimal') + ' turns',
        '- Live correction request input tokens (' + describe(liveCorrectionCalls.map(call => call.accounting?.finish?.usage?.promptTokens)) + ')',
        '- Live correction request reference text tokens (' + describe(liveCorrectionCalls.map(call =>
            (call.accounting?.start ?? call.accounting)?.footprint?.text?.referenceTokens)) + ')',
        '- Live correction latency in milliseconds (' + describe(liveCorrectionCalls.map(call => call.ms)) + ')',
        '- Completed campaigns without a measured failure ' + count(campaigns, run => run.completed === run.planned && !run.firstFailure) + '/' + campaigns.length,
        '- Campaigns started without an end record ' + (startedCampaigns.length - campaigns.length),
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
    lines.push('', '## Campaign continuity', '', '| Scenario | Run | Completed/planned | Longest streak | First failure |',
        '| --- | ---: | ---: | ---: | ---: |');
    for (const run of campaigns) lines.push('| ' + run.scenario + ' | ' + run.run + ' | ' + run.completed + '/' + run.planned
        + ' | ' + run.longestStreak + ' | ' + (run.firstFailure ?? '—') + ' |');
    lines.push('', '## Reproduction', '');
    const seen = new Set();
    for (const [index, row] of rows.entries()) {
        const key = row.type === 'mutation' && !row.passed ? 'mutation/' + row.mutation
            : row.type === 'canonical-control' && !row.passed ? 'canonical/' + row.key
                : row.type === 'turn' ? row.failure : row.type === 'blocked' ? row.code : null;
        if (key && !seen.has(key)) {
            seen.add(key);
            lines.push('- ' + key + ' at evidence.jsonl line ' + (index + 1) + ' (' + (row.scenario || row.variant) + ')');
        }
    }
    fs.writeFileSync(path.join(directory, 'report.md'), lines.join('\n') + '\n');
}

async function main() {
    if (options.summarize) {
        const lines = fs.readFileSync(logFile, 'utf8').trimEnd().split('\n');
        for (const [index, line] of lines.entries()) {
            if (!line) continue;
            try {
                rows.push(JSON.parse(line));
            } catch (error) {
                if (index !== lines.length - 1) throw error;
                console.warn('Omitted incomplete JSONL record at line ' + (index + 1));
            }
        }
        return;
    }
    const ordered = options.case
        ? options.case.map(name => scenarios.find(scenario => scenario.name === name)) : scenarios;
    if (ordered.some(scenario => !scenario)) throw new Error('Unknown --case name');
    const selected = ordered.filter(scenario => (!options.suite || options.suite.toLowerCase() === scenario.suite)
        && (options.mode === 'all' || options.mode === scenario.mode));
    const corpus = options.mode === 'deterministic' || options.mode === 'all' && !options.case && !options.suite && !dry;
    if (!corpus && !selected.length) throw new Error('No matching scenarios');
    console.log('Evidence directory', directory);
    let revision;
    try {
        revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        revision = null;
    }
    emit({ type: 'run-start', revision, node: process.version, runStarted: new Date().toISOString(),
        mode: options.mode, suites: options.suite, cases: selected.map(scenario => scenario.name), seed, retries, runs, turnLimit, dry });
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
        emit({ type: 'configuration', model, slots: metadata?.basalt?.slots ?? metadata?.slots ?? null, baseUrl, runs, seed, retries, dry });
        for (const scenario of selected) {
            for (let number = 1; number <= runs; number++) {
                await runScenario(scenario, model, number, number % 2 ? 'sparse' : 'explicit');
            }
        }
    }
}

try {
    await main();
} finally {
    report();
}
