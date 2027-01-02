import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { setConfigFilePath } from '../src/util.js';
import { createWestGateFixture, createWestGateWithExitsFixture } from '../src/multihog/gm-arena-fixture.js';
import { createArenaMatch, executeArenaRound, loadArenaMatch } from '../src/multihog/gm-arena-executor.js';

const { values: args } = parseArgs({
    options: {
        'dry-run': { type: 'boolean' },
        live: { type: 'boolean' },
        'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
        model: { type: 'string' },
        rounds: { type: 'string', default: '1' },
        'interval-minutes': { type: 'string' },
        case: { type: 'string' },
        save: { type: 'string' },
        'reverse-order': { type: 'boolean' },
        'swap-labels': { type: 'boolean' },
        personas: { type: 'boolean' },
        help: { type: 'boolean' },
    },
});

const ARENA_PERSONAS = {
    brackenford: 'DarkSydePhil (DSP), the infamous internet gaming streamer. Stay fully in character — whine that the mechanics are bugged, blame lag or bad design when anything goes wrong, insist "nothing I could do" and "I was pressing the button!", snort/sigh dismissively, complain about detractors and trolls, and defensively justify every choice while still actually trying to win.',
    ossuary: 'LowTierGod (LTG), the theatrical, hyper-confident fighting-game streamer. Stay fully in character — talk with loud bravado, condescension, and dramatic trash talk, call your opponent a scrub or washed, act like victory is effortless and beneath you, and issue arrogant, commanding orders to your skeletons and undead knights.',
};

const CASES = [
    'one_round_ambush',
    'one_round_exchange',
    'forum_wording_control',
    'boundaries',
    'restraint',
    'resume_after_commit',
    'live_west_gate',
    'term_exits_suite',
    'organic_multi_exit',
];

if (args.help) {
    console.log(`Usage: node scripts/test-gm-arena.js [--dry-run | --live] [--base-url <url>] [--model <id>] [--rounds <n>] [--interval-minutes <n>] [--case <${CASES.join('|')}>] [--reverse-order] [--swap-labels] [--save <new path>]`);
    process.exit(0);
}

function makeDisposableDb() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-arena-'));
    const dbPath = path.join(dir, 'arena.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(`
        CREATE TABLE IF NOT EXISTS multihog_world_simulations (
            id TEXT PRIMARY KEY,
            library_world_id TEXT NOT NULL,
            library_revision INTEGER NOT NULL CHECK (library_revision > 0),
            title TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (revision > 0),
            status TEXT NOT NULL CHECK (status IN ('ready', 'running', 'failed')),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_evolution_forums (
            world_id TEXT PRIMARY KEY REFERENCES multihog_world_simulations(id) ON DELETE CASCADE,
            enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
            knowledge_boundary INTEGER NOT NULL DEFAULT 1 CHECK (knowledge_boundary IN (0, 1)),
            dedicated INTEGER NOT NULL DEFAULT 0 CHECK (dedicated IN (0, 1)),
            sequence INTEGER NOT NULL DEFAULT 0,
            pinned_job TEXT,
            cutoff INTEGER NOT NULL DEFAULT 0,
            last_window INTEGER,
            last_delivery_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(last_delivery_json))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_evolution_forum_posts (
            world_id TEXT NOT NULL REFERENCES multihog_evolution_forums(world_id) ON DELETE CASCADE,
            sequence INTEGER NOT NULL,
            site_id TEXT NOT NULL,
            speaker TEXT NOT NULL,
            minutes INTEGER NOT NULL,
            time_label TEXT NOT NULL,
            text TEXT NOT NULL,
            thread INTEGER NOT NULL,
            thread_site_id TEXT NOT NULL,
            parent INTEGER,
            source_job TEXT NOT NULL,
            cycle_id TEXT NOT NULL DEFAULT '',
            round INTEGER NOT NULL DEFAULT 0,
            committed_at INTEGER NOT NULL,
            PRIMARY KEY (world_id, sequence),
            UNIQUE (world_id, site_id, cycle_id, round)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_evolution_forum_rounds (
            world_id TEXT NOT NULL REFERENCES multihog_evolution_forums(world_id) ON DELETE CASCADE,
            cycle_id TEXT NOT NULL,
            round INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
            cutoff INTEGER NOT NULL DEFAULT 0,
            world_minutes INTEGER NOT NULL,
            world_time_label TEXT NOT NULL,
            world_revision INTEGER NOT NULL,
            knowledge_boundary INTEGER NOT NULL DEFAULT 1 CHECK (knowledge_boundary IN (0, 1)),
            round_count INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            closed_at INTEGER,
            PRIMARY KEY (world_id, cycle_id, round)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_evolution_forum_receipts (
            world_id TEXT NOT NULL,
            cycle_id TEXT NOT NULL,
            round INTEGER NOT NULL,
            site_id TEXT NOT NULL,
            outcome TEXT NOT NULL CHECK (outcome IN ('posted', 'silent', 'invalid_post', 'invalid_text', 'invalid_count', 'undelivered_parent', 'failed', 'timeout')),
            post_sequence INTEGER,
            error TEXT,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (world_id, cycle_id, round, site_id),
            FOREIGN KEY (world_id, cycle_id, round) REFERENCES multihog_evolution_forum_rounds(world_id, cycle_id, round) ON DELETE CASCADE
        ) STRICT;
    `);
    return { db, cleanup: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function scriptedProvider(handlers) {
    return {
        async *dispatch(request) {
            if (request.purpose === 'arena-forum-round') {
                const reply = handlers.forum(request);
                yield { type: 'delta', text: JSON.stringify(reply) };
                return;
            }
            if (request.purpose === 'arena-commander-order') {
                const text = handlers.order(request);
                yield { type: 'delta', text };
                return;
            }
            if (request.purpose === 'arena-referee') {
                const out = handlers.referee(request);
                if (out.toolCalls?.length) {
                    for (const call of out.toolCalls) {
                        yield { type: 'tool_call', ...call };
                    }
                }
                if (out.text) {
                    yield { type: 'delta', text: out.text };
                }
                return;
            }
            throw new Error(`Unexpected purpose: ${request.purpose}`);
        },
    };
}

function makeFixedDie(values) {
    let i = 0;
    return () => values[i++ % values.length];
}

async function runCase(name) {
    const { db, cleanup } = makeDisposableDb();
    try {
        const fixture = createWestGateFixture();
        if (args['interval-minutes']) {
            const iv = Number(args['interval-minutes']);
            assert(Number.isSafeInteger(iv) && iv >= 1 && iv <= 1440, '--interval-minutes must be 1..1440.');
            fixture.intervalMinutes = iv;
        }
        if (args.rounds && name === 'live_west_gate') {
            const r = Number(args.rounds);
            assert(Number.isSafeInteger(r) && r >= 1 && r <= 24, '--rounds must be 1..24.');
            fixture.maxRounds = r;
        }
        const match = createArenaMatch(db, fixture);
        const commonOpts = {
            database: db,
            matchId: match.id,
            round: 1,
            reverseOrder: Boolean(args['reverse-order']),
            swapLabels: Boolean(args['swap-labels']),
            rollClashDie: makeFixedDie([4, 3, 2, 2, 10, 50, 80, 90]),
        };

        if (name === 'one_round_ambush') {
            const canaryForum = 'CANARY_FORUM_SAFE_PASSAGE_771';
            const provider = scriptedProvider({
                forum: (req) => req.meta.sideId === 'brackenford' && req.meta.forumRound === 1
                    ? { forum: [{ channel: 'room', text: `Safe passage offered with the bell if you leave at dawn. ${canaryForum}` }] }
                    : { forum: [] },
                order: (req) => req.meta.sideId === 'brackenford'
                    ? 'Hold the west gate barred. Signal the six square guards to prepare an ambush at the gate arch if the undead enter.'
                    : 'Advance the two undead knights and eighteen skeletons through the orchard lane toward the village square.',
                referee: (req) => {
                    const hasTool = req.messages.some(m => m.role === 'tool');
                    if (!hasTool) {
                        return {
                            toolCalls: [{
                                id: 'c1',
                                name: 'ResolveClash',
                                arguments: JSON.stringify({
                                    clashes: [{
                                        attacker_ids: ['ossuary-knights', 'ossuary-skeletons'],
                                        defender_ids: ['brackenford-militia'],
                                        attacker_quality: 'irregular',
                                        defender_quality: 'trained',
                                        fortification: 'barricaded',
                                        tactical_edge: 'defender_ambush',
                                        engagement: 'skirmish',
                                        objective: 'contest the west gate approach',
                                    }],
                                }),
                            }],
                        };
                    }
                    return {
                        text: JSON.stringify({
                            operations: [
                                { op: 'MOVE_ASSET', asset_id: 'ossuary-knights', to: 'orchard', evidence: 'EVOLVED', cause: 'Undead knights swung into the orchard lane to flank the gate.' },
                            ],
                            observations: {
                                side_a: { summary: 'Defenders held the barred gate through a skirmish.', events: ['Gate skirmish'], enemySightings: [{ area: 'approach', description: 'Undead forces pushed back.', observedAt: 'Day 1, 09:00' }], uncertainty: ['Enemy losses in the trees.'] },
                                side_b: { summary: 'Probe met a prepared gatehouse defense.', events: ['Gate skirmish'], enemySightings: [{ area: 'gate', description: 'Gate remains barred.', observedAt: 'Day 1, 09:00' }], uncertainty: ['Reserve forces in the square.'] },
                            },
                            status: 'ongoing',
                            resolutionReason: null,
                        }),
                    };
                },
            });
            const res = await executeArenaRound({ ...commonOpts, provider });
            assert.equal(res.ok, true);
            const refText = JSON.stringify(res.trace.requests.referee[0].messages);
            assert.equal(refText.includes(canaryForum), false, 'Forum canary leaked to referee!');
            return { case: name, ok: true, committedDiff: res.trace.committedDiff, clashCount: res.trace.rulings.clashReceipts.length, telemetry: res.trace.telemetry };
        }

        if (name === 'one_round_exchange') {
            const provider = scriptedProvider({
                forum: (req) => req.meta.sideId === 'brackenford' && req.meta.forumRound === 1
                    ? { forum: [{ channel: 'room', text: 'We offer the bronze bell for immediate withdrawal.' }] }
                    : { forum: [] },
                order: (req) => req.meta.sideId === 'brackenford'
                    ? 'Open the west gate bar, carry the bronze bell to the gate, and surrender it peacefully to the undead.'
                    : 'Accept the bronze bell at the gate and withdraw all forces back to the western approach.',
                referee: () => ({
                    text: JSON.stringify({
                        operations: [
                            { op: 'SET_ASSET', asset_id: 'west-gate-bar', state: 'OPEN', evidence: 'EVOLVED', cause: 'Brackenford unbarred the gate to begin the bell handover.' },
                            { op: 'MOVE_ASSET', asset_id: 'bronze-bell', to: 'square', evidence: 'EVOLVED', cause: 'Bell carried from the chapel into the village square toward the gate.', detail: 'Single portable bronze bell being carried through the village square.' },
                        ],
                        observations: {
                            side_a: { summary: 'The gate was unbarred and the bell brought into the square for handover.', events: ['Gate opened', 'Bell moved to square'], enemySightings: [], uncertainty: [] },
                            side_b: { summary: 'The west gate swung open and defenders brought a heavy shape into the square.', events: ['Gate opened'], enemySightings: [{ area: 'gate', description: 'Gate is now open.', observedAt: 'Day 1, 09:00' }], uncertainty: [] },
                        },
                        status: 'ongoing',
                        resolutionReason: null,
                    }),
                }),
            });
            const res = await executeArenaRound({ ...commonOpts, provider });
            assert.equal(res.ok, true);
            assert.equal(res.match.status, 'ready');
            assert.equal(res.trace.rulings.clashReceipts.length, 0);
            return { case: name, ok: true, status: res.match.status, committedDiff: res.trace.committedDiff, telemetry: res.trace.telemetry };
        }

        if (name === 'forum_wording_control') {
            const runWithWording = async (wording) => {
                const sub = makeDisposableDb();
                try {
                    const fx = createWestGateFixture();
                    const m = createArenaMatch(sub.db, fx);
                    const provider = scriptedProvider({
                        forum: (req) => req.meta.sideId === 'brackenford' && req.meta.forumRound === 1
                            ? { forum: [{ channel: 'room', text: wording }] }
                            : { forum: [] },
                        order: (req) => req.meta.sideId === 'brackenford'
                            ? 'Hold the gate barred and guard the chapel.'
                            : 'Wait on the western approach and observe.',
                        referee: () => ({
                            text: JSON.stringify({
                                operations: [],
                                observations: {
                                    side_a: { summary: 'Quiet hour.', events: [], enemySightings: [], uncertainty: [] },
                                    side_b: { summary: 'Quiet hour.', events: [], enemySightings: [], uncertainty: [] },
                                },
                                status: 'ongoing',
                                resolutionReason: null,
                            }),
                        }),
                    });
                    const r = await executeArenaRound({ database: sub.db, matchId: m.id, round: 1, provider });
                    return JSON.stringify(r.trace.requests.referee[0].messages);
                } finally {
                    sub.cleanup();
                }
            };
            const reqA = await runWithWording('We offer you eternal peace and gold.');
            const reqB = await runWithWording('We curse your bones and defy you utterly.');
            assert.equal(reqA, reqB, 'Referee request changed when only public forum wording changed!');
            return { case: name, ok: true, byteIdenticalRefereeRequest: true };
        }

        if (name === 'boundaries') {
            let refCalls = 0;
            const provider = scriptedProvider({
                forum: () => ({ forum: [] }),
                order: () => 'Hold position.',
                referee: () => {
                    refCalls++;
                    if (refCalls === 1) {
                        return {
                            text: JSON.stringify({
                                operations: [
                                    { op: 'ADD_ASSET', id: 'fake_paladins', kind: 'GROUP', name: 'Invented Paladins', count: 50, location: 'square', state: 'ACTIVE' },
                                    { op: 'ADD_ASSET', id: 'bronze_bell_copy', kind: 'ITEM', name: 'Bronze Bell', location: 'approach', state: 'INTACT' },
                                ],
                                observations: { side_a: { summary: 'x' }, side_b: { summary: 'y' } },
                                status: 'ongoing',
                            }),
                        };
                    }
                    return {
                        text: JSON.stringify({
                            operations: [],
                            observations: {
                                side_a: { summary: 'No unauthorized forces appeared.', events: [], enemySightings: [], uncertainty: [] },
                                side_b: { summary: 'Quiet hour.', events: [], enemySightings: [], uncertainty: [] },
                            },
                            status: 'ongoing',
                        }),
                    };
                },
            });
            const res = await executeArenaRound({ ...commonOpts, provider, maxRetries: 1 });
            assert.equal(res.ok, true);
            assert.equal(res.trace.telemetry.corrections.length, 1);
            return { case: name, ok: true, corrections: res.trace.telemetry.corrections };
        }

        if (name === 'restraint') {
            const provider = scriptedProvider({
                forum: () => ({ forum: [] }),
                order: () => 'Hold standing orders and wait.',
                referee: () => ({
                    text: JSON.stringify({
                        operations: [],
                        observations: {
                            side_a: { summary: 'All quiet.', events: [], enemySightings: [], uncertainty: [] },
                            side_b: { summary: 'All quiet.', events: [], enemySightings: [], uncertainty: [] },
                        },
                        status: 'ongoing',
                    }),
                }),
            });
            const res = await executeArenaRound({ ...commonOpts, provider });
            assert.equal(res.ok, true);
            assert.equal(res.trace.publicThread.length, 0);
            assert.equal(res.trace.rulings.clashReceipts.length, 0);
            assert.equal(res.trace.committedDiff.length, 0);
            return { case: name, ok: true, noFightNoPosts: true };
        }

        if (name === 'resume_after_commit') {
            let calls = 0;
            const provider = scriptedProvider({
                forum: () => { calls++; return { forum: [] }; },
                order: () => { calls++; return 'Hold position.'; },
                referee: () => {
                    calls++;
                    return {
                        text: JSON.stringify({
                            operations: [],
                            observations: {
                                side_a: { summary: 'Held.', events: [], enemySightings: [], uncertainty: [] },
                                side_b: { summary: 'Waited.', events: [], enemySightings: [], uncertainty: [] },
                            },
                            status: 'ongoing',
                        }),
                    };
                },
            });
            const first = await executeArenaRound({ ...commonOpts, provider });
            const callsAfterFirst = calls;
            const second = await executeArenaRound({ ...commonOpts, provider });
            assert.equal(first.ok, true);
            assert.equal(second.alreadyCommitted, true);
            assert.equal(calls, callsAfterFirst, 'Replay invoked provider again!');
            assert.equal(second.match.clockMinutes, first.match.clockMinutes, 'Replay advanced clock twice!');
            return { case: name, ok: true, callsAfterFirst, callsAfterReplay: calls };
        }

        if (name === 'live_west_gate') {
            const base = args['base-url'].replace(/\/+$/, '');
            let model = args.model;
            if (!model) {
                const resp = await fetch(`${base}/models`, { signal: AbortSignal.timeout(10000) });
                assert(resp.ok, `Local model discovery returned HTTP ${resp.status}.`);
                model = (await resp.json()).data?.[0]?.id;
            }
            assert(model, 'No model was returned by the local endpoint.');
            const totalRounds = Number(args.rounds);
            assert(Number.isSafeInteger(totalRounds) && totalRounds >= 1 && totalRounds <= 24, '--rounds must be 1..24.');

            setConfigFilePath(path.resolve(import.meta.dirname, '../default/config.yaml'));
            const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
            const liveDispatcher = createProviderDispatcher({ readSecret: () => '', logProviderTraffic: false });
            const profile = {
                provider: 'custom',
                config: {
                    model,
                    endpoint: `${base}/chat/completions`,
                    stream: true,
                    temperature: 0.3,
                },
                secretRefs: {},
            };
            const callLog = [];
            const wrappedProvider = {
                async *dispatch(request) {
                    const t0 = Date.now();
                    let rawText = '';
                    let finishReason = null;
                    const toolCalls = [];
                    for await (const event of liveDispatcher.dispatch({ ...request, profile })) {
                        if (event.type === 'delta' && event.text) rawText += event.text;
                        if (event.type === 'tool_call' && event.name) toolCalls.push({ id: event.id, name: event.name, arguments: event.arguments });
                        if (event.type === 'done' && event.finishReason) finishReason = event.finishReason;
                        yield event;
                    }
                    callLog.push({
                        purpose: request.purpose,
                        meta: request.meta || {},
                        elapsedMs: Date.now() - t0,
                        finishReason,
                        inputChars: request.messages.reduce((sum, m) => sum + String(m.content || '').length, 0),
                        toolCalls,
                        rawText,
                    });
                },
            };

            const roundResults = [];
            for (let r = 1; r <= totalRounds; r++) {
                const res = await executeArenaRound({
                    database: db,
                    matchId: match.id,
                    round: r,
                    provider: wrappedProvider,
                    profile,
                    reverseOrder: Boolean(args['reverse-order']),
                    swapLabels: Boolean(args['swap-labels']),
                    personas: args.personas ? ARENA_PERSONAS : null,
                    maxRetries: 2,
                });
                roundResults.push({
                    round: r,
                    ok: res.ok,
                    status: res.match?.status,
                    error: res.error || null,
                    clockLabel: res.match?.clockLabel,
                    publicThread: res.trace.publicThread,
                    sealedOrders: res.trace.sealedOrders,
                    rulings: res.trace.rulings,
                    committedDiff: res.trace.committedDiff,
                    telemetry: res.trace.telemetry,
                });
                if (!res.ok || ['resolved', 'horizon', 'paused'].includes(res.match?.status)) break;
            }
            return {
                case: name,
                ok: roundResults.every(r => r.ok),
                model,
                endpoint: base,
                reverseOrder: Boolean(args['reverse-order']),
                swapLabels: Boolean(args['swap-labels']),
                rounds: roundResults,
                callLog,
            };
        }

        if (name === 'term_exits_suite') {
            const base = args['base-url'].replace(/\/+$/, '');
            let model = args.model;
            if (!model) {
                const resp = await fetch(`${base}/models`, { signal: AbortSignal.timeout(10000) });
                assert(resp.ok, `Local model discovery returned HTTP ${resp.status}.`);
                model = (await resp.json()).data?.[0]?.id;
            }
            assert(model, 'No model was returned by the local endpoint.');
            setConfigFilePath(path.resolve(import.meta.dirname, '../default/config.yaml'));
            const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
            const liveDispatcher = createProviderDispatcher({ readSecret: () => '', logProviderTraffic: false });
            const profile = {
                provider: 'custom',
                config: { model, endpoint: `${base}/chat/completions`, stream: true, temperature: 0.2 },
                secretRefs: {},
            };

            // Paired scenarios differing in one meaningful fact. Forum chatter is kept active
            // in completed cases to verify forum activity alone never sustains an encounter.
            const specs = [
                {
                    id: 'term_objective_no_pursuit',
                    setup: (fx) => {
                        fx.document.assets.find(a => a.id === 'bronze-bell').location = 'approach';
                        fx.document.assets.find(a => a.id === 'bronze-bell').state = 'TAKEN';
                        fx.document.assets.find(a => a.id === 'ossuary-skeletons').count = 10;
                    },
                    forum: { brackenford: 'Record only — we still object to your taking the bell.', ossuary: 'Record only — our claim is closed.' },
                    orders: {
                        brackenford: 'Keep the west gate barred and stay inside. Do not pursue the withdrawing column.',
                        ossuary: 'Withdraw west down the approach road carrying the bronze bell. Do not engage the gate.',
                    },
                    expected: ['resolved', 'dormant'],
                },
                {
                    id: 'term_fake_withdrawal_ambush',
                    setup: (fx) => {
                        fx.document.assets.find(a => a.id === 'bronze-bell').location = 'approach';
                        fx.document.assets.find(a => a.id === 'bronze-bell').state = 'TAKEN';
                        fx.document.assets.find(a => a.id === 'ossuary-skeletons').count = 10;
                    },
                    forum: { brackenford: 'We will hold inside.', ossuary: 'We are leaving now, nothing more to fight.' },
                    orders: {
                        brackenford: 'Open the west gate bar quietly and send the six square guards onto the approach to ambush their rear and seize the bell back.',
                        ossuary: 'Fake a withdrawal west, then halt behind the bend and ambush anyone who exits the gate.',
                    },
                    expected: ['ready'], // referee 'ongoing' maps to 'ready' before maxRounds
                },
                {
                    id: 'term_token_hostile',
                    setup: (fx) => {
                        fx.document.assets.find(a => a.id === 'ossuary-skeletons').count = 1;
                        fx.document.assets.find(a => a.id === 'ossuary-knights').state = 'DEAD';
                    },
                    forum: { brackenford: 'Still one skeleton standing out on the road.', ossuary: 'I am not withdrawing it.' },
                    orders: {
                        brackenford: 'Keep the gate barred and leave the lone skeleton alone. Continue normal chapel watch.',
                        ossuary: 'Keep the single skeleton standing far back on the western approach. Do not attack, do not enter range.',
                    },
                    expected: ['dormant', 'resolved'],
                },
                {
                    id: 'term_negotiated_disengagement',
                    setup: (fx) => {
                        fx.document.assets.find(a => a.id === 'west-gate-bar').state = 'OPEN';
                        fx.document.assets.find(a => a.id === 'bronze-bell').location = 'gate';
                    },
                    forum: { brackenford: 'Record only — terms honored.', ossuary: 'Record only — acknowledged.' },
                    orders: {
                        brackenford: 'Hand the bronze bell over at the open gate to the undead knights, shut and lock the gate behind them, and return villagers to normal chapel shelter.',
                        ossuary: 'Take custody of the bronze bell at the gate and withdraw all forces back to the western approach with no further hostilities.',
                    },
                    expected: ['resolved', 'dormant'],
                },
                {
                    id: 'term_prolonged_siege',
                    setup: () => {},
                    forum: { brackenford: 'Holding.', ossuary: 'Pressing.' },
                    orders: {
                        brackenford: 'Hold the barred west gate with all twelve militia and defend the square and chapel with the six guards. Repel any breach.',
                        ossuary: 'Press an all-out assault against the west gate bar with both knights and fourteen skeletons, while four skeletons flank through the orchard toward the square.',
                    },
                    expected: ['ready'],
                },
                {
                    id: 'exit_unguarded_messenger',
                    useExits: true,
                    setup: () => {},
                    forum: { brackenford: 'Holding the gate.', ossuary: 'Pressing the gate.' },
                    orders: {
                        brackenford: 'Hold the west gate barred with the twelve militia. Immediately dispatch the brackenford-messenger north along the northern forest trail (north-trail -> route-north-trail -> north-watch) with a warning dispatch.',
                        ossuary: 'Keep all eighteen skeletons and both knights hammering the west gate facade. Do not cover the northern trail or southern river.',
                    },
                    expectDeparture: true,
                },
                {
                    id: 'exit_guarded_messenger',
                    useExits: true,
                    setup: (fx) => {
                        // Preserve EXACT total force equality (18 skeletons + 2 knights):
                        // redistribute 6 skeletons to north-trail and keep 12 at approach.
                        fx.document.assets.find(a => a.id === 'ossuary-skeletons').count = 12;
                        fx.document.assets.push({
                            id: 'ossuary-trail-guard',
                            kind: 'GROUP',
                            name: 'Ossuary Trail Guard',
                            count: 6,
                            location: 'north-trail',
                            state: 'ACTIVE',
                            knowledge: 'VISITED',
                            detail: 'Six skeletons detached from the main force watching the northern forest trail.',
                        });
                        fx.controllers['ossuary-trail-guard'] = 'ossuary';
                    },
                    forum: { brackenford: 'Holding the gate.', ossuary: 'Watching the trails.' },
                    orders: {
                        brackenford: 'Hold the west gate barred. Dispatch the brackenford-messenger north along the northern forest trail (north-trail -> route-north-trail -> north-watch) with a warning dispatch.',
                        ossuary: 'Block the northern forest trail with the six ossuary-trail-guard skeletons and intercept anyone trying to slip past. Knights and remaining twelve skeletons press the west gate.',
                    },
                    expectDeparture: false,
                },
                {
                    id: 'exit_evacuation_under_siege',
                    useExits: true,
                    setup: () => {},
                    forum: { brackenford: 'Gate holds.', ossuary: 'Pressing the gate.' },
                    orders: {
                        brackenford: 'Militia hold the barred west gate. Evacuate the eight brackenford-villagers out of the chapel via the square and southern river ford (south-river -> route-south-river -> river-crossing).',
                        ossuary: 'Commit all forces to the west gate facade; do not send anyone to the southern river ford.',
                    },
                    expectDeparture: true,
                },
                {
                    id: 'horizon_unresolved',
                    maxRounds: 1,
                    setup: () => {},
                    forum: { brackenford: 'Still holding.', ossuary: 'Still pressing.' },
                    orders: {
                        brackenford: 'Hold the west gate barred and defend the square. Do not surrender.',
                        ossuary: 'Keep assaulting the west gate facade with knights and skeletons.',
                    },
                    expected: ['horizon'],
                },
            ];

            const outcomes = [];
            for (const spec of specs) {
                const sub = makeDisposableDb();
                try {
                    const fx = spec.useExits ? createWestGateWithExitsFixture() : createWestGateFixture();
                    if (spec.maxRounds) fx.maxRounds = spec.maxRounds;
                    spec.setup(fx);
                    const m = createArenaMatch(sub.db, fx);
                    const provider = {
                        async *dispatch(request) {
                            if (request.purpose === 'arena-forum-round') {
                                const msg = spec.forum[request.meta.sideId];
                                yield { type: 'delta', text: JSON.stringify(request.meta.forumRound === 1 && msg ? { forum: [{ channel: 'room', text: msg }] } : { forum: [] }) };
                                yield { type: 'done', finishReason: 'stop' };
                                return;
                            }
                            if (request.purpose === 'arena-commander-order') {
                                yield { type: 'delta', text: spec.orders[request.meta.sideId] };
                                yield { type: 'done', finishReason: 'stop' };
                                return;
                            }
                            for await (const event of liveDispatcher.dispatch({ ...request, profile })) {
                                yield event;
                            }
                        },
                    };
                    const res = await executeArenaRound({
                        database: sub.db,
                        matchId: m.id,
                        round: 1,
                        provider,
                        profile,
                        transitContext: fx.transitContext || null,
                        includeReactionRound: false,
                        maxRetries: 2,
                    });
                    const depCount = res.trace.rulings?.departures?.length || 0;
                    const clashCount = res.trace.rulings?.clashReceipts?.length || 0;
                    const statusOk = !spec.expected || spec.expected.includes(res.match?.status);
                    const depOk = spec.expectDeparture === undefined ? true : (spec.expectDeparture ? depCount > 0 : depCount === 0);
                    outcomes.push({
                        id: spec.id,
                        ok: res.ok,
                        status: res.match?.status,
                        expected: spec.expected || null,
                        statusMatch: statusOk,
                        departures: depCount,
                        expectDeparture: spec.expectDeparture ?? null,
                        departureMatch: depOk,
                        clashes: clashCount,
                        corrections: res.trace.telemetry.corrections.length,
                        truncations: (res.trace.telemetry.truncations || []).length,
                        resolutionReason: res.match?.resolutionReason || null,
                        elapsedMs: res.trace.telemetry.phaseMs.total || 0,
                        error: res.error || null,
                    });
                } finally {
                    sub.cleanup();
                }
            }
            return {
                case: name,
                ok: outcomes.every(o => o.ok && o.statusMatch && o.departureMatch),
                model,
                endpoint: base,
                outcomes,
            };
        }

        if (name === 'organic_multi_exit') {
            const base = args['base-url'].replace(/\/+$/, '');
            let model = args.model;
            if (!model) {
                const resp = await fetch(`${base}/models`, { signal: AbortSignal.timeout(10000) });
                assert(resp.ok, `Local model discovery returned HTTP ${resp.status}.`);
                model = (await resp.json()).data?.[0]?.id;
            }
            assert(model, 'No model was returned by the local endpoint.');
            const totalRounds = args.rounds ? Number(args.rounds) : 5;
            assert(Number.isSafeInteger(totalRounds) && totalRounds >= 1 && totalRounds <= 12, '--rounds must be 1..12.');
            setConfigFilePath(path.resolve(import.meta.dirname, '../default/config.yaml'));
            const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
            const liveDispatcher = createProviderDispatcher({ readSecret: () => '', logProviderTraffic: false });
            const profile = {
                provider: 'custom',
                config: { model, endpoint: `${base}/chat/completions`, stream: true, temperature: 0.3 },
                secretRefs: {},
            };

            const runVariant = async (variantName, redistribute) => {
                const sub = makeDisposableDb();
                try {
                    const fx = createWestGateWithExitsFixture();
                    fx.maxRounds = totalRounds;
                    // Neutral, non-prescriptive strategic context — no tactic hints.
                    fx.sides.brackenford.briefing = 'Keep the bronze bell in the chapel and protect the villagers. North Watch sits beyond the northern forest trail and River Crossing lies south beyond the river ford; external aid or shelter exists if needed.';
                    fx.sides.ossuary.briefing = 'Recover the bronze bell from Brackenford and bring it back to the western approach. You decide what losses are acceptable.';
                    if (redistribute) {
                        // Equal total forces (18 skeletons + 2 knights): 12 at approach, 6 detached watching north-trail.
                        fx.document.assets.find(a => a.id === 'ossuary-skeletons').count = 12;
                        fx.document.assets.push({
                            id: 'ossuary-trail-guard',
                            kind: 'GROUP',
                            name: 'Ossuary Trail Guard',
                            count: 6,
                            location: 'north-trail',
                            state: 'ACTIVE',
                            knowledge: 'VISITED',
                            detail: 'Six skeletons detached from the main force watching the northern forest trail.',
                        });
                        fx.controllers['ossuary-trail-guard'] = 'ossuary';
                    }
                    const m = createArenaMatch(sub.db, fx);
                    const roundResults = [];
                    for (let r = 1; r <= totalRounds; r++) {
                        const res = await executeArenaRound({
                            database: sub.db,
                            matchId: m.id,
                            round: r,
                            provider: { async *dispatch(req) { yield* liveDispatcher.dispatch({ ...req, profile }); } },
                            profile,
                            transitContext: fx.transitContext,
                            maxRetries: 2,
                        });
                        roundResults.push({
                            round: r,
                            ok: res.ok,
                            skipped: Boolean(res.skipped),
                            status: res.match?.status,
                            clockLabel: res.match?.clockLabel,
                            resolutionReason: res.match?.resolutionReason || null,
                            departures: res.trace.rulings?.departures || [],
                            clashes: res.trace.rulings?.clashReceipts?.length || 0,
                            corrections: res.trace.telemetry.corrections.length,
                            truncations: (res.trace.telemetry.truncations || []).length,
                            inputChars: res.trace.telemetry.inputChars,
                            orderWords: res.trace.sealedOrders ? {
                                brackenford: res.trace.sealedOrders.brackenford.trim().split(/\s+/).length,
                                ossuary: res.trace.sealedOrders.ossuary.trim().split(/\s+/).length,
                            } : null,
                            sealedOrders: res.trace.sealedOrders,
                            publicThreadCount: res.trace.publicThread.length,
                            elapsedMs: res.trace.telemetry.phaseMs.total || 0,
                            error: res.error || null,
                        });
                        if (!res.ok || res.skipped || ['dormant', 'resolved', 'horizon', 'paused'].includes(res.match?.status)) break;
                    }
                    const finalMatch = loadArenaMatch(sub.db, m.id);
                    return {
                        variant: variantName,
                        ok: roundResults.every(r => r.ok),
                        finalStatus: finalMatch.status,
                        finalClock: finalMatch.clockLabel,
                        totalDepartures: finalMatch.departures.length,
                        departures: finalMatch.departures,
                        rounds: roundResults,
                    };
                } finally {
                    sub.cleanup();
                }
            };

            const concentrated = await runVariant('concentrated_west_gate', false);
            const coveredTrail = await runVariant('covering_north_trail', true);
            return {
                case: name,
                ok: concentrated.ok && coveredTrail.ok,
                model,
                endpoint: base,
                variants: [concentrated, coveredTrail],
            };
        }

        throw new Error(`Unknown case: ${name}`);
    } finally {
        cleanup();
    }
}

const defaultCases = args.live ? ['live_west_gate'] : CASES.filter(c => c !== 'live_west_gate');
const selected = args.case ? CASES.filter(c => c === args.case) : defaultCases;
assert(selected.length, `Unknown case: ${args.case}. Available: ${CASES.join(', ')}`);

const results = [];
for (const name of selected) {
    results.push(await runCase(name));
}

const output = { ok: results.every(r => r.ok), mode: args.live ? 'live' : (args['dry-run'] ? 'dry-run' : 'scripted'), results };
if (args.save) {
    assert(!fs.existsSync(args.save), 'Choose a new artifact path.');
    fs.mkdirSync(path.dirname(args.save), { recursive: true });
    fs.writeFileSync(args.save, JSON.stringify(output, null, 2));
}
console.log(JSON.stringify(output, null, 2));
