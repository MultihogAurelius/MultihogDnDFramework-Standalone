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
    'no-boundary': { type: 'boolean' }, dedicated: { type: 'boolean' },
    ticks: { type: 'string' }, 'advance-minutes': { type: 'string' },
    'capture-errors': { type: 'boolean' }, personas: { type: 'boolean' },
} });
const cases = ['baseline_quiet', 'baseline_contested', 'room_quiet', 'room_contested', 'room_reversed', 'room_interrupted', 'room_rollback'];

// Celebrity persona map for --personas flag. Maps site names to character descriptions.
const CELEBRITY_PERSONAS = {
    'Brackenford': 'Michael Jackson, the legendary pop singer. Speak in his signature soft, high-pitched voice with occasional "hee-hee" and "shamone". You are gentle, artistic, and deeply concerned with harmony and making the world a better place. You gesture emotionally and reference music, dance, and healing.',
    'Sunken Barrow': 'Triple H (Hunter Hearst Helmsley), the WWE wrestling superstar known as "The Game". Speak with confident, aggressive wrestling promo energy. Reference "the Game", championship mentality, and dominating opponents. You are calculating, intense, and always positioning for power.',
    'Blackwood Camp': 'Skeletor, the evil warlord from He-Man and the Masters of the Universe. Speak in his theatrical, menacing tone. Reference "the power of Grayskull", your skull face, and your eternal hatred of He-Man. You are dramatic, scheming, and prone to evil laughter. Despite your villainy, you are oddly competent at negotiations.',
    'Dunmail Garrison': 'Gunnery Sergeant Hartman from Full Metal Jacket. You are a brutal, loud, abusive drill sergeant. You scream at recruits, use creative insults, and demand perfection. Your cadences are legendary. You refer to everyone as "maggot", "pile", or "worm". You are somehow in charge of a settlement and treat governing like basic training.'
};
if (args.help) {
    console.log(`Usage: node scripts/test-evolution-forum.js [--dry-run] [--case <${cases.join('|')}>] [--base-url <url>] [--model <id>] [--runs <n>] [--retries <n>] [--cot] [--save <new path>] [--no-boundary] [--dedicated] [--ticks <n>] [--advance-minutes <n>] [--capture-errors] [--personas]`);
} else {
    await main();
}

function fixture(contested, reversed, withFourthSite = false) {
    function site(id, name, geometry, resident, motive, extra = {}) {
        return { id, name, premise: geometry, state: 'known', ...extra,
            map: { version: 3, kind: 'SETTLEMENT', site: name, areas: [
                { id: 'approach', name: `${name} Approach`, geometry: [geometry], knowledge: 'UNREVEALED', connections: [] },
            ], assets: [
                { id: 'resident', kind: 'CREATURE', name: resident, location: 'approach', state: 'ACTIVE',
                    knowledge: 'UNREVEALED', detail: motive },
            ] } };
    }
    const sites = [
        site('brackenford', 'Brackenford', contested
            ? 'The village buried two defeated raiders in the graveyard outside the palisade. The river is rising.'
            : 'A palisaded village with a graveyard outside its walls. Recent rain has raised the river.',
        'Militia sergeant', 'Wants to keep the eastern road open. The watch has little patience for grave robbers.'),
        site('barrow', 'Sunken Barrow', 'A crypt on the low bank. Floodwater is seeping into the lower chambers.',
            'Crypt keeper', 'Needs fresh remains for a rite. Hopes to move the contents upstairs before the next flood.',
            { bearing: 'E', km: 6 }),
        site('blackwood', 'Blackwood Camp', 'A hide camp on high ground with a track down to the road.',
            'Camp captain', contested
                ? 'Promised to recover two missing raiders. Nobody at camp saw what happened to them.'
                : 'Wants to reopen trade along the river and has offered to exchange labor for grain.',
            { bearing: 'N', km: 8 }),
    ];
    if (withFourthSite) {
        sites.push(site('dunmail', 'Dunmail Garrison', 'A grim stone garrison on the western road, its courtyard drilled smooth by endless marching.',
            'Drill instructor', 'Runs the garrison like basic training. Believes discipline solves everything.',
            { bearing: 'W', km: 12 }));
    }
    if (reversed) sites.reverse();
    const routes = [
        { from: 'brackenford', to: 'barrow', fromAreaId: 'approach', toAreaId: 'approach', name: 'Barrow Track', km: 6, known: true },
        { from: 'brackenford', to: 'blackwood', fromAreaId: 'approach', toAreaId: 'approach', name: 'Ridge Road', km: 8, known: true },
    ];
    if (withFourthSite) {
        routes.push({ from: 'brackenford', to: 'dunmail', fromAreaId: 'approach', toAreaId: 'approach', name: 'West Road', km: 16, known: true });
        routes.push({ from: 'blackwood', to: 'dunmail', fromAreaId: 'approach', toAreaId: 'approach', name: 'Garrison Track', km: 18, known: true });
    }
    const world = scenarioPackageToLibraryWorld({
        format: 'multihog-world', version: 1, title: 'The Bracken Ford', time: 'Day 2, 00:00',
        premise: withFourthSite ? 'Four settlements share roads along a rising river. Each has its own interests.' : 'Three settlements share roads along a rising river. Each has its own interests.',
        territory: 'The River Reach', sites, routes,
    }, { id: crypto.randomUUID(), worldId: crypto.randomUUID() });
    world.simulation.campaignConfig.mapEvolutionCurveballs = { ...MAP_EVOLUTION_CURVEBALL_DEFAULTS, enabled: false };
    return world;
}

async function main() {
    const selected = args.case ? cases.filter(name => args.case === name) : cases;
    assert(selected.length, `Unknown case: ${args.case}`);
    // room_interrupted and room_rollback test integrated-path atomicity (forum publication
    // coupled to map evolution commit). In dedicated mode, discussion publishes independently
    // before map evolution, so these semantics don't apply. Skip them.
    const dedicatedSkip = new Set(['room_interrupted', 'room_rollback']);
    const effectiveSelected = args.dedicated ? selected.filter(n => !dedicatedSkip.has(n)) : selected;
    const runs = Number(args.runs), retries = Number(args.retries);
    assert(Number.isSafeInteger(runs) && runs >= 1 && Number.isSafeInteger(retries) && retries >= 0);
    const tickCount = args.ticks ? Number(args.ticks) : 3;
    const baseAdvanceMinutes = args['advance-minutes'] ? Number(args['advance-minutes']) : null;
    assert(Number.isSafeInteger(tickCount) && tickCount >= 1 && tickCount <= 100);
    if (baseAdvanceMinutes !== null) assert(Number.isSafeInteger(baseAdvanceMinutes) && baseAdvanceMinutes >= 1);
    if (args.save) assert(!fs.existsSync(args.save), 'Choose a new artifact path.');
    const base = args['base-url'].replace(/\/+$/, '');
    const allScripted = args['dry-run'] || selected.every(name => ['room_interrupted', 'room_rollback'].includes(name));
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
    const { importWorldLibrary, exportIndependentWorld } = await import('../src/multihog/world-library.js');
    const { WorldSimulationRuntime } = await import('../src/multihog/world-simulation.js');
    const { runWorldSimulationTick } = await import('../src/multihog/world-simulation-worker.js');
    const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
    const results = [];
    for (const name of effectiveSelected) {
        for (let run = 1; run <= runs; run++) {
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evolution-forum-'));
            const trace = { name, run, ticks: [], profile: { model, ...(args['dry-run'] ? {} : { endpoint: base }) } };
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
                let runtime = new WorldSimulationRuntime(runtimeOptions);
                const world = fixture(name !== 'baseline_quiet' && name !== 'room_quiet', name === 'room_reversed', Boolean(args.personas));
                const saved = importWorldLibrary(app, world, { mutationId: 'forum-fixture' });
                const launch = suffix => runtime.create({ libraryWorldId: saved.world.id,
                    expectedLibraryRevision: saved.world.revision, mutationId: `start-${suffix}` });
                const simulation = launch('main');
                const { worldId } = simulation;
                const profile = repository.saveGenerationProfile({ name: 'Forum dyno', provider: 'custom', config: {
                    model, endpoint: `${base}/chat/completions`, stream: true,
                }, secretRefs: {}, expectedRevision: 0, mutationId: 'forum-profile' });
                const room = name.startsWith('room_');
                const scripted = args['dry-run'] || ['room_interrupted', 'room_rollback'].includes(name);
                const live = createProviderDispatcher({ readSecret: () => '', logProviderTraffic: false });
                trace.fixture = world;
                trace.mode = scripted ? 'scripted' : 'live';
                trace.boundary = args['no-boundary'] ? 'open' : 'bounded';
                trace.architecture = args.dedicated ? 'dedicated' : 'integrated';
                if (room) runtime.setForum({ worldId, expectedRevision: simulation.revision, mutationId: 'enable', enabled: true,
                    knowledgeBoundary: !args['no-boundary'], dedicated: Boolean(args.dedicated) });
                const notifications = [];
                const unsubscribe = runtime.subscribeForum(worldId, () => notifications.push(runtime.readForum(worldId).sequence));
                const rootText = 'Could the old graveyard become neutral ground for the winter?';
                let rolledBack = false;
                if (name === 'room_rollback') {
                    testHooks.beforeRedo = () => {
                        if (!rolledBack && runtime.readForum(worldId).sequence === 2) {
                            rolledBack = true;
                            throw new Error('Fixture interruption before commit.');
                        }
                    };
                }
                for (let step = 0; step < tickCount; step++) {
                    const tick = { step, calls: [] };
                    trace.ticks.push(tick);
                    const advanceMinutes = baseAdvanceMinutes ?? (step === 1 ? 240 : 480);
                    const queued = runtime.queueTick({ worldId, expectedRevision: runtime.get(worldId).revision, mutationId: `tick-${step}`,
                        profileId: profile.id, expectedProfileRevision: profile.revision, options: { advanceMinutes } });
                    let interrupted = false;
                    const provider = { async* dispatch(request) {
                        const started = Date.now();
                        const user = request.messages.find(message => message.role === 'user')?.content || '';
                        // Forum-round requests have a different user message format
                        const isForumRound = request.purpose === 'forum-round';
                        const site = isForumRound
                            ? user.match(/## YOUR SITE\n(.+?)(?:\n|$)/)?.[1]?.split(' (')[0]
                            : user.match(/Exact site root: (.+)/)?.[1];
                        const call = { site, purpose: request.purpose, messages: request.messages, tools: request.tools || [], output: '', reasoning: '', accounting: [], offered: 0 };
                        tick.calls.push(call);
                        try {
                            if (!scripted) {
                                for await (const event of live.dispatch({ ...request, onAccounting: entry => call.accounting.push(entry) })) {
                                    if (event.type === 'delta') call.output += event.text;
                                    if (args.cot && event.type === 'reasoning') call.reasoning += event.text;
                                    yield event;
                                }
                                return;
                            }
                            // Scripted forum-round response
                            if (isForumRound) {
                                let forumPost = null;
                                if (room && step === 0 && site === 'Brackenford') forumPost = { channel: 'room', text: rootText };
                                if (room && step === 1 && site === 'Sunken Barrow') forumPost = { channel: 'room', reply_to: 'p1', text: 'I would trade labor for dry ground nearby.' };
                                if (room && step === 2 && site === 'Blackwood Camp') forumPost = { channel: 'room', reply_to: 'p2', text: 'We will keep to the ridge until the river falls.' };
                                call.output = JSON.stringify({ forum: forumPost ? [forumPost] : [] });
                                call.offered = forumPost ? 1 : 0;
                                yield { type: 'delta', text: call.output };
                                yield { type: 'done' };
                                return;
                            }
                            const output = { noop: true };
                            let post;
                            // In dedicated mode, map passes produce no forum output.
                            if (room && !args.dedicated && step === 0 && site === 'Brackenford') post = { text: rootText };
                            if (room && !args.dedicated && step === 1 && site === 'Sunken Barrow') post = { reply_to: 'p1', text: 'I would trade labor for dry ground nearby.' };
                            if (room && !args.dedicated && step === 2 && site === 'Blackwood Camp') post = { reply_to: 'p2', text: 'We will keep to the ridge until the river falls.' };
                            if (room && !args.dedicated && step === 2 && site === 'Brackenford') post = { reply_to: 'p999', text: 'Unavailable parent.' };
                            if (post) output.forum = [{ channel: 'room', ...post }];
                            call.output = JSON.stringify(output);
                            assert(!JSON.stringify(runtime.readForum(worldId)).includes('Unavailable parent.'));
                            yield { type: 'reasoning', text: 'Private fixture reasoning.' };
                            yield { type: 'delta', text: call.output };
                            if (room && !args.dedicated) {
                                assert.equal(runtime.getLiveProgress(worldId)?.reasoning, '');
                                assert.equal(runtime.getLiveProgress(worldId)?.output, '');
                                // Scripted posts only occur on steps 0-2; sequence caps at 3.
                                assert.equal(runtime.readForum(worldId).sequence, Math.min(step, 3));
                            }
                            if (name === 'room_interrupted' && step === 1 && !interrupted) {
                                interrupted = true;
                                database.prepare('UPDATE multihog_world_generation_jobs SET lease_expires_at = 0 WHERE id = ?').run(queued.jobId);
                            }
                            yield { type: 'done' };
                        } finally {
                            call.durationMs = Date.now() - started;
                            if (!isForumRound) {
                                const raw = parseMapArchitectResponse(call.output).value;
                                call.offered = Array.isArray(raw?.forum) ? raw.forum.length : 0;
                            }
                        }
                    } };
                    const execute = () => runWorldSimulationTick({ runtime, worldId, ...queued,
                        coordinator: { provider, readSecret: () => '',
                            testHooks: args.personas ? { personas: CELEBRITY_PERSONAS } : {}, },
                        captureOriginalError: Boolean(args['capture-errors']) });
                    let result = await execute();
                    if (interrupted) {
                        assert.equal(result.run.status, 'streaming');
                        assert.equal(runtime.readForum(worldId).sequence, 1);
                        runtime = new WorldSimulationRuntime(runtimeOptions);
                        result = await execute();
                        assert.deepEqual(tick.calls[0].messages, tick.calls[1].messages);
                    } else if (!scripted) {
                        for (let retry = 0; result.run.status === 'streaming' && retry < retries; retry++) result = await execute();
                    }
                    tick.run = result.run;
                    tick.board = runtime.readForum(worldId);
                    tick.delivery = JSON.parse(database.prepare('SELECT last_delivery_json FROM multihog_evolution_forums WHERE world_id = ?')
                        .get(worldId)?.last_delivery_json || '[]');
                    if (rolledBack) {
                        assert.equal(result.run.status, 'failed');
                        assert.equal(tick.board.sequence, 1);
                        assert.deepEqual(notifications, [1]);
                        break;
                    }
                    assert.equal(result.run.status, 'finalized', JSON.stringify(result.run.error || result.run.jobs[0]?.error));
                    assert(!JSON.stringify(result.run).includes(rootText));
                    if (scripted) {
                        const mapCalls = tick.calls.filter(c => c.purpose !== 'forum-round');
                        const forumCalls = tick.calls.filter(c => c.purpose === 'forum-round');
                        if (args.dedicated) {
                            // Dedicated mode: forum-round calls + map-evolution calls
                            assert.equal(forumCalls.length, room ? 3 : 0);
                            assert.equal(mapCalls.length, interrupted ? 4 : 3);
                        } else {
                            assert.equal(tick.calls.length, interrupted ? 4 : 3);
                        }
                        for (const call of mapCalls) {
                            assert.equal(call.messages[0].content.includes('WRITERS’ ROOM'), room && !args.dedicated);
                            const inbox = call.messages[1].content.split('WRITERS’ ROOM INBOX (quoted JSON)\n')[1];
                            if (room && inbox) {
                                const refs = JSON.parse(inbox).map(post => post.ref);
                                assert(!refs.includes(`p${step + 1}`));
                                assert.equal(refs.includes('p1'), step > 0 && call.site !== 'Brackenford');
                            }
                        }
                    }
                }
                unsubscribe();
                const final = runtime.readForum(worldId);
                trace.notifications = notifications;
                trace.timeline = runtime.timeline(worldId);
                trace.deliveries = JSON.parse(database.prepare('SELECT last_delivery_json FROM multihog_evolution_forums WHERE world_id = ?')
                    .get(worldId)?.last_delivery_json || '[]');
                assert.equal(database.prepare('SELECT count(*) AS total FROM chats').get().total, 0);
                assert(!JSON.stringify(trace.timeline).includes(rootText));
                if (name === 'room_rollback') assert(rolledBack, 'The fixture never attempted a transactional post.');
                if (scripted && room && !rolledBack) {
                    assert.deepEqual(final.posts.map(({ speaker, parent, thread }) => [speaker, parent, thread]),
                        [['Brackenford', null, 1], ['Sunken Barrow', 1, 1], ['Blackwood Camp', 2, 1]]);
                    assert.deepEqual(runtime.readForum(worldId, 1).posts.map(post => post.sequence), [2, 3]);
                    assert.deepEqual(notifications, [1, 2, 3]);
                    if (args.dedicated) {
                        // Dedicated mode: verify receipts are persisted and map passes produced no forum output
                        const receipts = database.prepare('SELECT outcome, COUNT(*) AS n FROM multihog_evolution_forum_receipts WHERE world_id = ? GROUP BY outcome').all(worldId);
                        assert(receipts.some(r => r.outcome === 'posted'), 'Dedicated mode should have posted receipts');
                        const mapCalls = trace.ticks.flatMap(t => t.calls).filter(c => c.purpose !== 'forum-round');
                        for (const call of mapCalls) {
                            const raw = parseMapArchitectResponse(call.output).value;
                            assert(!raw?.forum?.length, 'Dedicated map passes must not produce forum output');
                        }
                    } else {
                        const allDeliveries = trace.ticks.flatMap(t => t.delivery || []);
                        assert(allDeliveries.some(pass => pass.outcome === 'undelivered_parent'));
                    }
                }
                if (scripted && name === 'room_reversed') {
                    const mapCalls = trace.ticks[0].calls.filter(c => c.purpose !== 'forum-round');
                    assert.deepEqual(mapCalls.map(call => call.site), ['Blackwood Camp', 'Sunken Barrow', 'Brackenford']);
                }
                const evolved = exportIndependentWorld({ app, repository, worldId, title: 'Forum dyno export',
                    expected: { worldRevision: runtime.get(worldId).revision }, mutationId: 'export' });
                assert(!JSON.stringify(evolved).includes(rootText));
                assert.deepEqual(runtime.readForum(launch('other').worldId).posts, []);
                trace.passed = true;
            } catch (error) {
                trace.error = String(error.stack || error);
                trace.passed = false;
            } finally {
                for (const repository of repositories.reverse()) repository.close();
                fs.rmSync(root, { recursive: true, force: true });
            }
            results.push(trace);
            console.log(JSON.stringify({ case: name, run, mode: trace.mode, boundary: trace.boundary,
                architecture: trace.architecture, passed: trace.passed,
                calls: trace.ticks.map(tick => tick.calls.length),
                offered: trace.ticks.map(tick => tick.calls.reduce((sum, call) => sum + call.offered, 0)),
                tickStatuses: trace.ticks.map(tick => tick.run?.status),
                committedPosts: trace.ticks.at(-1)?.board?.posts.length ?? 0, error: trace.error }));
        }
    }
    if (args.save) fs.writeFileSync(args.save, JSON.stringify(results, null, 2), { flag: 'wx' });
    if (results.some(result => !result.passed)) process.exitCode = 1;
}
