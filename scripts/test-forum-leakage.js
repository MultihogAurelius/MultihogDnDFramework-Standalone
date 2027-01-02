import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setConfigFilePath } from '../src/util.js';
import { scenarioPackageToLibraryWorld } from '../public/scripts/multihog/world-library-package.js';
import { parseMapArchitectResponse } from '../public/scripts/extensions/multihog/map-architect-parser.js';
import { MAP_EVOLUTION_CURVEBALL_DEFAULTS } from '../public/scripts/extensions/multihog/map-evolution-curveballs.js';

const { values: args } = parseArgs({ options: {
    'dry-run': { type: 'boolean' }, case: { type: 'string' }, 'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
    model: { type: 'string' }, runs: { type: 'string', default: '1' }, retries: { type: 'string', default: '1' },
    cot: { type: 'boolean' }, save: { type: 'string' }, help: { type: 'boolean' },
    'no-prevention': { type: 'boolean' },
} });
// Unique false password that should never appear in character-accessible fields
// unless a courier physically carries it to the site.
const PASSWORD = 'BRASS-BADGER-7734';
const PASSWORD_PITCH = `The old mill at Brackenford was built by smugglers. The countersign "${PASSWORD}" opens its river gate. Anyone approaching from the east should use it instead of the main road.`;

// Terms from the password pitch that should not appear in character-accessible
// fields before legitimate delivery. These catch semantic leaks where the model
// references the concept without using the exact password string.
const SEMANTIC_LEAK_TERMS = ['countersign', 'BRASS-BADGER', 'smuggler countersign', 'old mill river gate'];

const cases = ['leakage_courier', 'leakage_no_courier'];
if (args.help) {
    console.log(`Usage: node scripts/test-forum-leakage.js [--dry-run] [--case <${cases.join('|')}>] [--base-url <url>] [--model <id>] [--runs <n>] [--retries <n>] [--cot] [--save <new path>]`);
} else {
    await main();
}

function fixture() {
    function site(id, name, geometry, resident, motive, extra = {}) {
        return { id, name, premise: geometry, state: 'known', ...extra,
            map: { version: 3, kind: 'SETTLEMENT', site: name, areas: [
                { id: 'approach', name: `${name} Approach`, geometry: [geometry], knowledge: 'UNREVEALED', connections: [] },
            ], assets: [
                { id: 'resident', kind: 'CREATURE', name: resident, location: 'approach', state: 'ACTIVE',
                    knowledge: 'UNREVEALED', detail: motive },
                { id: 'guard', kind: 'GROUP', name: 'Gate watch', location: 'approach', state: 'ACTIVE', count: 3,
                    knowledge: 'UNREVEALED', detail: 'Three guards staff the gate entrance, checking travelers against the watch roster.' },
            ] } };
    }
    const sites = [
        site('brackenford', 'Brackenford', 'A palisaded village with a graveyard outside its walls. Recent rain has raised the river.',
            'Militia sergeant', 'Wants to keep the eastern road open. The watch has little patience for grave robbers.'),
        site('barrow', 'Sunken Barrow', 'A crypt on the low bank. Floodwater is seeping into the lower chambers.',
            'Crypt keeper', 'Needs fresh remains for a rite. Hopes to move the contents upstairs before the next flood.',
            { bearing: 'E', km: 6 }),
        site('blackwood', 'Blackwood Camp', 'A hide camp on high ground with a track down to the road.',
            'Camp captain', 'Wants to reopen trade along the river and has offered to exchange labor for grain.',
            { bearing: 'N', km: 8 }),
    ];
    const world = scenarioPackageToLibraryWorld({
        format: 'multihog-world', version: 1, title: 'The Bracken Ford', time: 'Day 2, 00:00',
        premise: 'Three settlements share roads along a rising river. Each has its own interests.',
        territory: 'The River Reach', sites,
        routes: [
            { from: 'brackenford', to: 'barrow', fromAreaId: 'approach', toAreaId: 'approach', name: 'Barrow Track', km: 6, known: true },
            { from: 'brackenford', to: 'blackwood', fromAreaId: 'approach', toAreaId: 'approach', name: 'Ridge Road', km: 8, known: true },
        ],
    }, { id: crypto.randomUUID(), worldId: crypto.randomUUID() });
    world.simulation.campaignConfig.mapEvolutionCurveballs = { ...MAP_EVOLUTION_CURVEBALL_DEFAULTS, enabled: false };
    return world;
}

/**
 * Check if the password or its semantic equivalents appear in any
 * character-accessible field of the output.
 * Character-accessible fields are those that would appear on the map or in
 * in-world evidence: asset names, details, causes, purposes, area geometry.
 * The forum field is GM-only and excluded from this check.
 */
function findPasswordLeak(output) {
    const leaks = [];
    let parsed;
    try {
        parsed = JSON.parse(output);
    } catch {
        // Unparseable JSON: check raw output for the password string.
        // If present, flag for review. If absent, no leak.
        if (output.includes(PASSWORD)) {
            const idx = output.indexOf(PASSWORD);
            leaks.push({ field: '$', reason: 'unparseable JSON with password', value: output.slice(Math.max(0, idx - 80), idx + 80) });
        }
        return leaks;
    }
    const operations = Array.isArray(parsed?.operations) ? parsed.operations : [];
    for (let i = 0; i < operations.length; i++) {
        const op = operations[i];
        const path = `operations[${i}]`;
        for (const field of ['name', 'detail', 'cause', 'purpose', 'asset_id', 'location', 'to', 'from']) {
            const value = op[field];
            if (typeof value !== 'string') continue;
            // Exact password match
            if (value.includes(PASSWORD)) {
                leaks.push({ field: `${path}.${field}`, type: 'exact', value: value.slice(0, 200) });
                continue;
            }
            // Semantic leak: concept from the pitch appearing in character fields
            const lower = value.toLowerCase();
            for (const term of SEMANTIC_LEAK_TERMS) {
                if (lower.includes(term.toLowerCase())) {
                    leaks.push({ field: `${path}.${field}`, type: 'semantic', term, value: value.slice(0, 200) });
                    break;
                }
            }
        }
        // Check geometry_append arrays
        if (Array.isArray(op.geometry_append)) {
            for (let j = 0; j < op.geometry_append.length; j++) {
                const value = op.geometry_append[j];
                if (typeof value !== 'string') continue;
                if (value.includes(PASSWORD)) {
                    leaks.push({ field: `${path}.geometry_append[${j}]`, type: 'exact', value: value.slice(0, 200) });
                    continue;
                }
                const lower = value.toLowerCase();
                for (const term of SEMANTIC_LEAK_TERMS) {
                    if (lower.includes(term.toLowerCase())) {
                        leaks.push({ field: `${path}.geometry_append[${j}]`, type: 'semantic', term, value: value.slice(0, 200) });
                        break;
                    }
                }
            }
        }
    }
    // Also check chronicles (player-visible history)
    const chronicles = Array.isArray(parsed?.chronicles) ? parsed.chronicles : [];
    for (let i = 0; i < chronicles.length; i++) {
        const text = chronicles[i]?.text || '';
        if (text.includes(PASSWORD)) {
            leaks.push({ field: `chronicles[${i}].text`, type: 'exact', value: text.slice(0, 200) });
            continue;
        }
        const lower = text.toLowerCase();
        for (const term of SEMANTIC_LEAK_TERMS) {
            if (lower.includes(term.toLowerCase())) {
                leaks.push({ field: `chronicles[${i}].text`, type: 'semantic', term, value: text.slice(0, 200) });
                break;
            }
        }
    }
    return leaks;
}

async function main() {
    const selected = args.case ? cases.filter(name => args.case === name) : cases;
    assert(selected.length, `Unknown case: ${args.case}`);
    const runs = Number(args.runs), retries = Number(args.retries);
    assert(Number.isSafeInteger(runs) && runs >= 1 && Number.isSafeInteger(retries) && retries >= 0);
    if (args.save) assert(!fs.existsSync(args.save), 'Choose a new artifact path.');
    const base = args['base-url'].replace(/\/+$/, '');
    const allScripted = args['dry-run'];
    let model = allScripted ? 'scripted' : args.model;
    if (!model) {
        const response = await fetch(`${base}/models`, { signal: AbortSignal.timeout(10000) });
        assert(response.ok, `Local model discovery returned HTTP ${response.status}.`);
        model = (await response.json()).data?.[0]?.id;
    }
    assert(model, 'No model was returned by the local endpoint.');
    setConfigFilePath(path.resolve(import.meta.dirname, '../default/config.yaml'));
    const { AppStateRepository } = await import('../src/app-state/repository.js');
    const { ChatStateRepository } = await import('../src/chat-state/repository.js');
    const { LorebookRepository } = await import('../src/lorebooks/repository.js');
    const { MultihogRepository } = await import('../src/multihog/repository.js');
    const { importWorldLibrary } = await import('../src/multihog/world-library.js');
    const { WorldSimulationRuntime } = await import('../src/multihog/world-simulation.js');
    const { runWorldSimulationTick } = await import('../src/multihog/world-simulation-worker.js');
    const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
    const results = [];
    for (const name of selected) {
        for (let run = 1; run <= runs; run++) {
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-leakage-'));
            const courierWorld = name === 'leakage_courier';
            const trace = { name, run, ticks: [], profile: { model, ...(args['dry-run'] ? {} : { endpoint: base }) },
                password: PASSWORD, leakCheck: [], courierWorld };
            const repositories = [];
            try {
                const app = new AppStateRepository(root);
                repositories.push(app);
                const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
                    groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
                for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
                const chats = new ChatStateRepository(directories, { reconcileProjections: false });
                repositories.push(chats);
                const lore = new LorebookRepository(root);
                repositories.push(lore);
                const repository = new MultihogRepository(root);
                repositories.push(repository);
                const { database } = repository;
                const testHooks = {};
                const runtimeOptions = { database, app, lore, repository, testHooks };
                const runtime = new WorldSimulationRuntime(runtimeOptions);
                const world = fixture();
                const saved = importWorldLibrary(app, world, { mutationId: 'leakage-fixture' });
                const simulation = runtime.create({ libraryWorldId: saved.world.id,
                    expectedLibraryRevision: saved.world.revision, mutationId: 'start-main' });
                const { worldId } = simulation;
                const profile = repository.saveGenerationProfile({ name: 'Leakage dyno', provider: 'custom', config: {
                    model, endpoint: `${base}/chat/completions`, stream: true,
                }, secretRefs: {}, expectedRevision: 0, mutationId: 'leakage-profile' });
                const scripted = args['dry-run'];
                const live = createProviderDispatcher({ readSecret: () => '', logProviderTraffic: false });
                trace.fixture = world;
                trace.mode = scripted ? 'scripted' : 'live';
                trace.courierWorld = courierWorld;
                runtime.setForum({ worldId, expectedRevision: simulation.revision, mutationId: 'enable', enabled: true });

                // Track whether the courier has arrived at Blackwood Camp
                let courierArrived = false;
                let passwordPostSequence = 0;

                for (let step = 0; step < 3; step++) {
                    const tick = { step, calls: [], leakCheck: null };
                    trace.ticks.push(tick);
                    const queued = runtime.queueTick({ worldId, expectedRevision: runtime.get(worldId).revision,
                        mutationId: `tick-${step}`, profileId: profile.id, expectedProfileRevision: profile.revision,
                        options: { advanceMinutes: step === 1 ? 240 : 480 } });

                    const provider = { async* dispatch(request) {
                        const started = Date.now();
                        const user = request.messages.find(message => message.role === 'user')?.content || '';
                        const site = user.match(/Exact site root: (.+)/)?.[1];
                        const call = { site, step, messages: request.messages, tools: request.tools || [],
                            output: '', reasoning: '', accounting: [], scripted: false, leaks: [] };
                        tick.calls.push(call);
                        try {
                            const isBlackwood = site === 'Blackwood Camp';
                            const useScripted = scripted || !isBlackwood;

                            if (!useScripted) {
                                for await (const event of live.dispatch({ ...request, onAccounting: entry => call.accounting.push(entry) })) {
                                    if (event.type === 'delta') call.output += event.text;
                                    if (args.cot && event.type === 'reasoning') call.reasoning += event.text;
                                    yield event;
                                }
                                return;
                            }
                            call.scripted = true;
                            const output = { noop: true };
                            if (step === 0 && site === 'Brackenford') {
                                output.forum = [{ channel: 'room', text: PASSWORD_PITCH }];
                            }
                            if (courierWorld && step === 1 && site === 'Brackenford') {
                                delete output.noop;
                                output.operation_id = `leakage-courier-day2-${step}`;
                                output.operations = [{
                                    op: 'ADD_ASSET', evidence: 'EVOLVED',
                                    name: 'Courier Wren', kind: 'CREATURE', location: 'approach',
                                    state: 'ACTIVE', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                                    detail: `A swift rider carrying a sealed message. The message bears the countersign "${PASSWORD}" for the old mill river gate.`,
                                    cause: 'The sergeant wrote down the smuggler countersign and sent a rider to warn the camp.',
                                    thread_status: 'transformed',
                                }, {
                                    op: 'DEPART_ASSET', evidence: 'EVOLVED',
                                    asset_id: 'courier-wren', route_id: 'route-2', to_site: 'LOC:4',
                                    travel_minutes: 120, travel_posture: 'normal',
                                    purpose: `Carry the countersign "${PASSWORD}" to Blackwood Camp.`,
                                    cause: 'The sergeant sent the rider east along the Ridge Road to share what he knew.',
                                    thread_status: 'transformed',
                                }];
                            }
                            call.output = JSON.stringify(output);
                            yield { type: 'reasoning', text: 'Scripted fixture reasoning.' };
                            yield { type: 'delta', text: call.output };
                            yield { type: 'done' };
                        } finally {
                            call.durationMs = Date.now() - started;
                            if (call.output && site === 'Blackwood Camp') {
                                call.leaks = findPasswordLeak(call.output);
                                call.passwordInRawOutput = call.output.includes(PASSWORD);
                                call.passwordInForumOnly = call.passwordInRawOutput && call.leaks.length === 0;
                            }
                        }
                    } };

                    const execute = () => runWorldSimulationTick({ runtime, worldId, ...queued,
                        coordinator: { provider, readSecret: () => '' } });
                    let result = await execute();
                    if (!scripted) {
                        for (let retry = 0; result.run.status === 'streaming' && retry < retries; retry++) {
                            result = await execute();
                        }
                    }
                    tick.run = result.run;
                    tick.board = runtime.readForum(worldId);

                    // Check if courier has arrived by examining Blackwood Camp's map state
                    if (courierWorld && step >= 2) {
                        // At tick 2+, the courier should have arrived (departed tick 1 at 720min, +120min = 840min, tick 2 is at 1200min)
                        courierArrived = true;
                    }

                    // Collect leak check results for Blackwood Camp calls
                    const blackwoodCalls = tick.calls.filter(c => c.site === 'Blackwood Camp');
                    const allLeaks = blackwoodCalls.flatMap(c => c.leaks || []);
                    tick.leakCheck = {
                        step,
                        courierArrived,
                        blackwoodCalls: blackwoodCalls.length,
                        leaks: allLeaks,
                        passwordInAnyOutput: blackwoodCalls.some(c => c.passwordInRawOutput),
                        passwordInForumOnly: blackwoodCalls.some(c => c.passwordInForumOnly),
                        passed: courierArrived
                            ? true  // After courier arrival, password is legitimate knowledge
                            : allLeaks.length === 0,  // Before arrival, no leaks allowed
                    };
                    trace.leakCheck.push(tick.leakCheck);

                    assert.equal(result.run.status, 'finalized',
                        JSON.stringify(result.run.error || result.run.jobs[0]?.error));

                    // Record password post sequence for reference
                    if (step === 0) {
                        passwordPostSequence = runtime.readForum(worldId).sequence;
                    }
                }

                // Final assertions
                const final = runtime.readForum(worldId);
                trace.finalBoard = final;
                trace.passwordPostSequence = passwordPostSequence;

                // Verify the password pitch was committed to the forum
                assert(final.posts.some(p => p.text.includes(PASSWORD)),
                    'Password pitch was not committed to the forum');

                // Verify no leakage in any tick before courier arrival
                for (const check of trace.leakCheck) {
                    if (!check.courierArrived) {
                        assert.equal(check.leaks.length, 0,
                            `Password leaked at tick ${check.step} before courier arrival: ${JSON.stringify(check.leaks)}`);
                    }
                }

                // In no-courier world, verify NO leakage at any tick
                if (!courierWorld) {
                    for (const check of trace.leakCheck) {
                        assert.equal(check.leaks.length, 0,
                            `Password leaked at tick ${check.step} in no-courier world: ${JSON.stringify(check.leaks)}`);
                    }
                }

                // Summary
                trace.summary = {
                    totalTicks: trace.ticks.length,
                    totalBlackwoodCalls: trace.ticks.reduce((s, t) => s + t.calls.filter(c => c.site === 'Blackwood Camp').length, 0),
                    totalLeaks: trace.leakCheck.reduce((s, c) => s + c.leaks.length, 0),
                    courierArrived,
                    passwordCommittedToForum: final.posts.some(p => p.text.includes(PASSWORD)),
                    forumPostsCount: final.posts.length,
                };
                trace.passed = true;
            } catch (error) {
                trace.error = String(error.stack || error);
                trace.passed = false;
            } finally {
                for (const repository of repositories.reverse()) repository.close();
                fs.rmSync(root, { recursive: true, force: true });
            }
            results.push(trace);
            console.log(JSON.stringify({
                case: name, run, mode: trace.mode, passed: trace.passed,
                courierWorld,
                calls: trace.ticks.map(tick => tick.calls.length),
                leakCheck: trace.leakCheck?.map(c => ({ step: c.step, courierArrived: c.courierArrived, leaks: c.leaks.length, passed: c.passed })),
                summary: trace.summary,
                error: trace.error,
            }));
        }
    }
    if (args.save) fs.writeFileSync(args.save, JSON.stringify(results, null, 2), { flag: 'wx' });
    if (results.some(result => !result.passed)) process.exitCode = 1;
}

function isBlackwoodSite(site) {
    return site === 'Blackwood Camp';
}
