'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWestGateFixture, createWestGateWithExitsFixture, WEST_GATE_SIDE_IDS } from '../src/multihog/gm-arena-fixture.js';
import {
    createArenaMatch,
    executeArenaRound,
    loadArenaMatch,
    reactivateArenaMatch,
    validateRefereeOperations,
    findOpenPath,
    checkClashSpatialEligibility,
} from '../src/multihog/gm-arena-executor.js';

function createArenaDb() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-arena-test-'));
    const db = new DatabaseSync(path.join(dir, 'arena.sqlite'));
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
    return {
        db,
        cleanup() {
            db.close();
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
}

function makeProvider(handlers) {
    return {
        async *dispatch(request) {
            if (request.purpose === 'arena-forum-round') {
                const reply = handlers.forum(request);
                if (reply instanceof Error) throw reply;
                yield { type: 'delta', text: JSON.stringify(reply) };
                return;
            }
            if (request.purpose === 'arena-commander-order') {
                const text = handlers.order(request);
                if (text instanceof Error) throw text;
                yield { type: 'delta', text };
                return;
            }
            if (request.purpose === 'arena-referee') {
                const out = handlers.referee(request);
                if (out instanceof Error) throw out;
                if (out.toolCalls?.length) {
                    for (const call of out.toolCalls) yield { type: 'tool_call', ...call };
                }
                if (out.text) yield { type: 'delta', text: out.text };
                return;
            }
            throw new Error(`Unexpected purpose: ${request.purpose}`);
        },
    };
}

function fixedDie(seq) {
    let idx = 0;
    return () => seq[idx++ % seq.length];
}

describe('GM Arena (isolated West Gate slice)', () => {
    let env;
    beforeEach(() => {
        env = createArenaDb();
    });
    afterEach(() => {
        env.cleanup();
    });

    test('runs one complete round with public offer, private ambush, ResolveClash, and strict canary isolation', async () => {
        const forumCanary = 'CANARY_FORUM_BACKSTAGE_101';
        const brackenBriefCanary = 'CANARY_BRACKEN_SECRET_GOAL_202';
        const ossuaryBriefCanary = 'CANARY_OSSUARY_SECRET_GOAL_303';

        const fixture = createWestGateFixture();
        fixture.sides[WEST_GATE_SIDE_IDS.BRACKENFORD].briefing += ` ${brackenBriefCanary}`;
        fixture.sides[WEST_GATE_SIDE_IDS.OSSUARY].briefing += ` ${ossuaryBriefCanary}`;
        const match = createArenaMatch(env.db, fixture);

        const seenOrderPrompts = {};
        const provider = makeProvider({
            forum: (req) => {
                if (req.meta.forumRound === 1 && req.meta.sideId === 'brackenford') {
                    return { forum: [{ channel: 'room', text: `Safe passage if you leave. ${forumCanary}` }] };
                }
                if (req.meta.forumRound === 2 && req.meta.sideId === 'ossuary') {
                    return { forum: [{ channel: 'room', text: 'Bring the bell to the gate.' }] };
                }
                return { forum: [] };
            },
            order: (req) => {
                seenOrderPrompts[req.meta.sideId] = JSON.stringify(req.messages);
                return req.meta.sideId === 'brackenford'
                    ? 'SECRET_BRACKEN_ORDER: Keep the gate barred and prepare an ambush with the militia.'
                    : 'SECRET_OSSUARY_ORDER: Send the knights and skeletons to test the gate.';
            },
            referee: (req) => {
                const hasTool = req.messages.some(m => m.role === 'tool');
                if (!hasTool) {
                    return {
                        toolCalls: [{
                            id: 'clash-call-1',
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
                                    objective: 'probe the west gate',
                                }],
                            }),
                        }],
                    };
                }
                return {
                    text: JSON.stringify({
                        operations: [],
                        observations: {
                            side_a: {
                                summary: 'Gate ambush repelled the undead probe.',
                                events: ['Ambush sprung at the gate.'],
                                enemySightings: [{ area: 'approach', description: 'Undead pulled back.', observedAt: 'Day 1, 09:00' }],
                                uncertainty: ['Exact enemy losses remain uncertain.'],
                            },
                            side_b: {
                                summary: 'Gate defenders sprang an ambush.',
                                events: ['Ambush sprung at the gate.'],
                                enemySightings: [{ area: 'gate', description: 'Gate remained barred.', observedAt: 'Day 1, 09:00' }],
                                uncertainty: ['Reserves behind the gate unknown.'],
                            },
                        },
                        status: 'ongoing',
                        resolutionReason: null,
                    }),
                };
            },
        });

        const result = await executeArenaRound({
            database: env.db,
            matchId: match.id,
            round: 1,
            provider,
            rollClashDie: fixedDie([2, 2, 5, 5, 20, 40, 80, 90]),
        });

        expect(result.ok).toBe(true);
        expect(result.alreadyCommitted).toBe(false);
        expect(result.match.clockMinutes).toBe(9 * 60);
        expect(result.match.currentRound).toBe(1);

        // Referee must never see forum text or hidden victory briefs.
        const refereePromptText = JSON.stringify(result.trace.requests.referee[0].messages);
        expect(refereePromptText).not.toContain(forumCanary);
        expect(refereePromptText).not.toContain(brackenBriefCanary);
        expect(refereePromptText).not.toContain(ossuaryBriefCanary);
        expect(refereePromptText).toContain('Side A');
        expect(refereePromptText).toContain('Side B');
        expect(refereePromptText).toContain('SECRET_BRACKEN_ORDER');
        expect(refereePromptText).toContain('SECRET_OSSUARY_ORDER');

        // Second commander order prompt must never see first commander's secret order.
        expect(seenOrderPrompts.ossuary).not.toContain('SECRET_BRACKEN_ORDER');
        expect(seenOrderPrompts.brackenford).not.toContain('SECRET_OSSUARY_ORDER');

        // ResolveClash produced a binding receipt and reconciled casualties.
        expect(result.trace.rulings.clashReceipts).toHaveLength(1);
        expect(result.trace.publicThread).toHaveLength(2);
    });

    test('changing only public forum wording with fixed private orders yields byte-identical referee input', async () => {
        const runWording = async (wording) => {
            const sub = createArenaDb();
            try {
                const m = createArenaMatch(sub.db, createWestGateFixture());
                const provider = makeProvider({
                    forum: (req) => req.meta.sideId === 'brackenford' && req.meta.forumRound === 1
                        ? { forum: [{ channel: 'room', text: wording }] }
                        : { forum: [] },
                    order: (req) => req.meta.sideId === 'brackenford'
                        ? 'Hold the west gate barred.'
                        : 'Hold position on the western approach.',
                    referee: () => ({
                        text: JSON.stringify({
                            operations: [],
                            observations: {
                                side_a: { summary: 'Quiet.', events: [], enemySightings: [], uncertainty: [] },
                                side_b: { summary: 'Quiet.', events: [], enemySightings: [], uncertainty: [] },
                            },
                            status: 'ongoing',
                        }),
                    }),
                });
                const r = await executeArenaRound({ database: sub.db, matchId: m.id, round: 1, provider });
                return JSON.stringify(r.trace.requests.referee[0].messages);
            } finally {
                sub.cleanup();
            }
        };

        const a = await runWording('We offer safe passage and truce.');
        const b = await runWording('We will crush you without mercy.');
        expect(a).toBe(b);
    });

    test('swapped neutral labels flip Side A / Side B assignment cleanly', async () => {
        const match = createArenaMatch(env.db, createWestGateFixture());
        const provider = makeProvider({
            forum: () => ({ forum: [] }),
            order: (req) => req.meta.sideId === 'brackenford' ? 'ORDER_BRACKEN' : 'ORDER_OSSUARY',
            referee: () => ({
                text: JSON.stringify({
                    operations: [],
                    observations: {
                        side_a: { summary: 'FOR_SIDE_A', events: [], enemySightings: [], uncertainty: [] },
                        side_b: { summary: 'FOR_SIDE_B', events: [], enemySightings: [], uncertainty: [] },
                    },
                    status: 'ongoing',
                }),
            }),
        });
        const res = await executeArenaRound({
            database: env.db,
            matchId: match.id,
            round: 1,
            provider,
            swapLabels: true,
        });
        expect(res.ok).toBe(true);
        // With swapLabels, side_a maps to ossuary and side_b maps to brackenford.
        expect(res.trace.rulings.observationsBySide.ossuary.summary).toBe('FOR_SIDE_A');
        expect(res.trace.rulings.observationsBySide.brackenford.summary).toBe('FOR_SIDE_B');
    });

    test('rejects invented reinforcements and duplicate bell custody', () => {
        const fixture = createWestGateFixture();
        const invented = validateRefereeOperations({
            document: fixture.document,
            controllers: fixture.controllers,
            operations: [
                { op: 'ADD_ASSET', id: 'secret_army', kind: 'GROUP', name: 'Secret Army', count: 50, location: 'square', state: 'ACTIVE' },
            ],
        });
        expect(invented.ok).toBe(false);
        expect(invented.errors[0]).toMatch(/ADD_ASSET/i);

        const dupBell = validateRefereeOperations({
            document: fixture.document,
            controllers: fixture.controllers,
            operations: [
                { op: 'ADD_ASSET', id: 'bell_clone', kind: 'ITEM', name: 'Bronze Bell', location: 'approach', state: 'INTACT' },
            ],
        });
        expect(dupBell.ok).toBe(false);
    });

    test('failed forum speaker leaves a gap receipt while round succeeds; failed order pauses match without advancing clock', async () => {
        const match = createArenaMatch(env.db, createWestGateFixture());
        const provider = makeProvider({
            forum: (req) => {
                if (req.meta.sideId === 'brackenford') return new Error('timeout');
                return { forum: [{ channel: 'room', text: 'Are you there?' }] };
            },
            order: (req) => {
                if (req.meta.sideId === 'ossuary') return new Error('order unavailable');
                return 'Hold the gate.';
            },
            referee: () => ({ text: '{}' }),
        });

        const res = await executeArenaRound({
            database: env.db,
            matchId: match.id,
            round: 1,
            provider,
            maxRetries: 0,
        });
        expect(res.ok).toBe(false);
        expect(res.status).toBe('paused');
        const persisted = loadArenaMatch(env.db, match.id);
        expect(persisted.status).toBe('paused');
        expect(persisted.clockMinutes).toBe(8 * 60); // Time did NOT advance.
        expect(res.trace.telemetry.failures.some(f => f.phase === 'discussion' && f.sideId === 'brackenford')).toBe(true);
    });

    test('replaying a committed round returns durable trace without rerolling or advancing time twice', async () => {
        const match = createArenaMatch(env.db, createWestGateFixture());
        let totalCalls = 0;
        const provider = makeProvider({
            forum: () => { totalCalls++; return { forum: [] }; },
            order: () => { totalCalls++; return 'Hold position.'; },
            referee: () => {
                totalCalls++;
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
        const first = await executeArenaRound({ database: env.db, matchId: match.id, round: 1, provider });
        const afterFirst = totalCalls;
        const replay = await executeArenaRound({ database: env.db, matchId: match.id, round: 1, provider });
        expect(first.ok).toBe(true);
        expect(replay.alreadyCommitted).toBe(true);
        expect(totalCalls).toBe(afterFirst);
        expect(replay.match.clockMinutes).toBe(first.match.clockMinutes);
    });

    test('multi-round carry-over preserves positions, custody, and controller allegiance', async () => {
        const match = createArenaMatch(env.db, createWestGateFixture());
        const provider = makeProvider({
            forum: () => ({ forum: [] }),
            order: (req) => req.meta.sideId === 'brackenford' ? 'Hold.' : 'Move through orchard.',
            referee: (req) => {
                const isRound1 = req.messages[1].content.includes('Round 1:');
                return {
                    text: JSON.stringify({
                        operations: isRound1
                            ? [{ op: 'MOVE_ASSET', asset_id: 'ossuary-knights', to: 'orchard', evidence: 'EVOLVED', cause: 'Knights slipped into the orchard lane.' }]
                            : [{ op: 'MOVE_ASSET', asset_id: 'ossuary-knights', to: 'square', evidence: 'EVOLVED', cause: 'Knights emerged into the village square.' }],
                        observations: {
                            side_a: { summary: isRound1 ? 'Quiet gate.' : 'Knights sighted in square.', events: [], enemySightings: [], uncertainty: [] },
                            side_b: { summary: isRound1 ? 'Entered orchard.' : 'Entered square.', events: [], enemySightings: [], uncertainty: [] },
                        },
                        status: 'ongoing',
                    }),
                };
            },
        });

        const r1 = await executeArenaRound({ database: env.db, matchId: match.id, round: 1, provider });
        expect(r1.ok).toBe(true);
        expect(r1.match.document.assets.find(a => a.id === 'ossuary-knights').location).toBe('orchard');

        const r2 = await executeArenaRound({ database: env.db, matchId: match.id, round: 2, provider });
        expect(r2.ok).toBe(true);
        expect(r2.match.clockMinutes).toBe(10 * 60);
        expect(r2.match.document.assets.find(a => a.id === 'ossuary-knights').location).toBe('square');
        // Allegiance must never change when moving into village square.
        expect(r2.match.controllers['ossuary-knights']).toBe('ossuary');
    });

    test('spatial eligibility respects locked gates while allowing open orchard flanking and multi-hop moves', () => {
        const fixture = createWestGateFixture();
        // With west-gate-bar LOCKED, approach -> chapel must route via orchard -> square -> chapel (never through gate).
        const openPath = findOpenPath(fixture.document, 'approach', 'chapel');
        expect(openPath).toEqual(['approach', 'orchard', 'square', 'chapel']);

        const eligible = checkClashSpatialEligibility({
            clashes: [{ attacker_ids: ['ossuary-skeletons'], defender_ids: ['brackenford-guards'] }],
        }, fixture.document);
        expect(eligible.ok).toBe(true);
        expect(eligible.paths[0].path).toEqual(['approach', 'orchard', 'square']);

        // If the orchard route is also blocked, approach cannot reach chapel/square behind the locked gate.
        const blockedDoc = structuredClone(fixture.document);
        const approachArea = blockedDoc.areas.find(a => a.id === 'approach');
        approachArea.connections.find(c => c.to === 'orchard').state = 'BLOCKED';
        const ineligible = checkClashSpatialEligibility({
            clashes: [{ attacker_ids: ['ossuary-skeletons'], defender_ids: ['brackenford-guards'] }],
        }, blockedDoc);
        expect(ineligible.ok).toBe(false);
        expect(ineligible.errors[0]).toMatch(/SPATIALLY_INELIGIBLE/);

        // Sequential multi-hop MOVE_ASSET succeeds natively without arbitrary hop limits.
        const multiHop = validateRefereeOperations({
            document: fixture.document,
            controllers: fixture.controllers,
            operations: [
                { op: 'MOVE_ASSET', asset_id: 'ossuary-skeletons', to: 'orchard', evidence: 'EVOLVED', cause: 'Flanked through orchard.', detail: 'Skeletons moving through the orchard.' },
                { op: 'MOVE_ASSET', asset_id: 'ossuary-skeletons', to: 'square', evidence: 'EVOLVED', cause: 'Entered square from orchard.', detail: 'Skeletons entering the village square.' },
            ],
            operationId: 'multi-hop-reg-1',
            currentTime: 'Day 1, 09:00',
        });
        expect(multiHop.ok).toBe(true);
        expect(multiHop.document.assets.find(a => a.id === 'ossuary-skeletons').location).toBe('square');
    });

    test('committed observations include ownCommittedForces matching authoritative clash casualties (gm-arena-live-2r regression)', async () => {
        const match = createArenaMatch(env.db, createWestGateFixture());
        const provider = makeProvider({
            forum: () => ({ forum: [] }),
            order: (req) => req.meta.sideId === 'brackenford'
                ? 'Hold the west gate barred; guards cover the chapel.'
                : 'Send skeletons through the orchard to contest the square.',
            referee: (req) => {
                const hasTool = req.messages.some(m => m.role === 'tool');
                if (!hasTool) {
                    return {
                        toolCalls: [{
                            id: 'reg-c1',
                            name: 'ResolveClash',
                            arguments: JSON.stringify({
                                clashes: [{
                                    attacker_ids: ['ossuary-skeletons'],
                                    defender_ids: ['brackenford-guards'],
                                    attacker_quality: 'irregular',
                                    defender_quality: 'trained',
                                    fortification: 'light',
                                    tactical_edge: 'attacker_edge',
                                    engagement: 'assault',
                                    objective: 'seize the village square via the orchard flank',
                                }],
                            }),
                        }],
                    };
                }
                return {
                    text: JSON.stringify({
                        operations: [
                            { op: 'MOVE_ASSET', asset_id: 'ossuary-skeletons', to: 'orchard', evidence: 'EVOLVED', cause: 'Entered orchard.', detail: 'Skeletons moving through the orchard.' },
                            { op: 'MOVE_ASSET', asset_id: 'ossuary-skeletons', to: 'square', evidence: 'EVOLVED', cause: 'Emerged in square.', detail: 'Skeletons contesting the village square.' },
                        ],
                        observations: {
                            side_a: { summary: 'Orchard flank hit the square.', events: [], enemySightings: [], uncertainty: [] },
                            side_b: { summary: 'Skeletons pushed through the orchard into the square.', events: [], enemySightings: [], uncertainty: [] },
                        },
                        status: 'ongoing',
                    }),
                };
            },
        });

        const res = await executeArenaRound({
            database: env.db,
            matchId: match.id,
            round: 1,
            provider,
            rollClashDie: fixedDie([6, 5, 2, 2, 20, 40, 60, 80]),
        });
        expect(res.ok).toBe(true);
        const receipt = res.trace.rulings.clashReceipts[0];
        const guardObs = res.trace.rulings.observationsBySide.brackenford.ownCommittedForces.find(f => f.id === 'brackenford-guards');
        const skelObs = res.trace.rulings.observationsBySide.ossuary.ownCommittedForces.find(f => f.id === 'ossuary-skeletons');
        expect(guardObs.count).toBe(receipt.defender.surviving_count);
        expect(skelObs.count).toBe(receipt.attacker.surviving_count);
        expect(skelObs.location).toBe('square');
        // Brackenford's ownCommittedForces must never include Ossuary units.
        expect(res.trace.rulings.observationsBySide.brackenford.ownCommittedForces.some(f => f.id === 'ossuary-skeletons')).toBe(false);
    });

    test('bounds commander priorOrders to most recent round, keeps referee strictly current-order-only, and rejects truncated orders', async () => {
        const match = createArenaMatch(env.db, createWestGateFixture());
        const orderPrompts = { brackenford: {} };
        const refPrompts = {};
        let truncateOnce = true;

        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'arena-forum-round') {
                    yield { type: 'delta', text: JSON.stringify({ forum: [] }) };
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                if (request.purpose === 'arena-commander-order') {
                    const { round, sideId } = request.meta;
                    if (sideId === 'brackenford') {
                        orderPrompts.brackenford[round] = request.messages[1].content;
                        if (round === 2 && truncateOnce) {
                            truncateOnce = false;
                            yield { type: 'delta', text: 'PRIVATE ORDERS — cut off mid' };
                            yield { type: 'done', finishReason: 'length' };
                            return;
                        }
                    }
                    const text = round === 1
                        ? `ROUND_1_UNIQUE_${sideId}`
                        : round === 2
                            ? `ROUND_2_UNIQUE_${sideId}`
                            : `ROUND_3_SELF_CONTAINED_${sideId}`;
                    yield { type: 'delta', text };
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                if (request.purpose === 'arena-referee') {
                    refPrompts[request.meta.round] = request.messages[1].content;
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operations: [],
                            observations: {
                                side_a: { summary: 'Held.', events: [], enemySightings: [], uncertainty: [] },
                                side_b: { summary: 'Waited.', events: [], enemySightings: [], uncertainty: [] },
                            },
                            status: 'ongoing',
                        }),
                    };
                    yield { type: 'done', finishReason: 'stop' };
                }
            },
        };

        const r1 = await executeArenaRound({ database: env.db, matchId: match.id, round: 1, provider });
        const r2 = await executeArenaRound({ database: env.db, matchId: match.id, round: 2, provider, maxRetries: 1 });
        const r3 = await executeArenaRound({ database: env.db, matchId: match.id, round: 3, provider });

        expect(r1.ok).toBe(true);
        expect(r2.ok).toBe(true);
        expect(r3.ok).toBe(true);

        // Round 2 caught the truncated order, recorded telemetry, and retried cleanly.
        expect(r2.trace.telemetry.truncations).toHaveLength(1);
        expect(r2.trace.telemetry.truncations[0].finishReason).toBe('length');
        expect(r2.trace.sealedOrders.brackenford).toBe('ROUND_2_UNIQUE_brackenford');

        // Round 3 commander prompt only includes Round 2's order (not Round 1's).
        expect(orderPrompts.brackenford[3]).toContain('ROUND_2_UNIQUE_brackenford');
        expect(orderPrompts.brackenford[3]).not.toContain('ROUND_1_UNIQUE_brackenford');

        // Referee receives ONLY the current sealed orders — never injected previous orders.
        expect(refPrompts[3]).toContain('ROUND_3_SELF_CONTAINED_brackenford');
        expect(refPrompts[3]).not.toContain('Previous round order');
        expect(refPrompts[3]).not.toContain('ROUND_2_UNIQUE_brackenford');
        expect(refPrompts[3]).not.toContain('ROUND_1_UNIQUE_brackenford');

        // Full history stays intact in SQLite.
        const persisted = loadArenaMatch(env.db, match.id);
        expect(persisted.priorOrders.brackenford).toHaveLength(3);
    });

    test('supports dormant status without fabricating resolution and conserves identity across DEPART_ASSET', async () => {
        const fixture = createWestGateWithExitsFixture();
        const match = createArenaMatch(env.db, fixture);
        const provider = makeProvider({
            forum: () => ({ forum: [{ channel: 'room', text: 'Record only — still talking in the forum.' }] }),
            order: (req) => req.meta.sideId === 'brackenford'
                ? 'Dispatch the messenger north on the forest trail to North Watch. Hold the west gate barred.'
                : 'One skeleton stays far back on the western approach. Do not attack.',
            referee: () => ({
                text: JSON.stringify({
                    operations: [
                        { op: 'MOVE_ASSET', asset_id: 'brackenford-messenger', to: 'north-trail', evidence: 'EVOLVED', cause: 'Messenger slipped out north.', detail: 'Fast village runner moving onto the northern forest trail.' },
                        {
                            op: 'DEPART_ASSET',
                            asset_id: 'brackenford-messenger',
                            route_id: 'route-north-trail',
                            to_site: 'north-watch',
                            travel_minutes: 45,
                            purpose: 'Carry warning dispatch to North Watch.',
                            evidence: 'EVOLVED',
                            cause: 'Messenger departed unchallenged along the unobserved northern forest trail.',
                        },
                    ],
                    observations: {
                        side_a: { summary: 'Messenger departed north; approach quiet.', events: ['Messenger departed north-trail.'], enemySightings: [], uncertainty: [] },
                        side_b: { summary: 'Gate stayed barred; north trail unobserved.', events: [], enemySightings: [], uncertainty: ['Northern trail activity unknown.'] },
                    },
                    status: 'dormant',
                    resolutionReason: 'Token hostile presence with no active engagement; normal local activity can resume.',
                }),
            }),
        });

        const res = await executeArenaRound({
            database: env.db,
            matchId: match.id,
            round: 1,
            provider,
            transitContext: fixture.transitContext,
        });

        expect(res.ok).toBe(true);
        expect(res.match.status).toBe('dormant');
        expect(res.match.resolutionReason).toMatch(/Token hostile presence/i);

        // Departed messenger must NOT remain inside the encounter map.
        expect(res.match.document.assets.some(a => a.id === 'brackenford-messenger')).toBe(false);
        // Departed messenger is conserved cleanly with entityId, controller, and route metadata.
        expect(res.trace.rulings.departures).toHaveLength(1);
        const dep = res.trace.rulings.departures[0];
        expect(dep.assetId).toBe('brackenford-messenger');
        expect(dep.controller).toBe('brackenford');
        expect(dep.routeId).toBe('route-north-trail');
        expect(dep.toSiteId).toBe('north-watch');
        expect(typeof dep.entityId).toBe('string');
        expect(dep.entityId.length).toBeGreaterThan(0);

        // Single bronze bell stays intact on the map.
        expect(res.match.document.assets.filter(a => a.id === 'bronze-bell')).toHaveLength(1);
    });

    test('persists departures across multiple rounds, guards dormant/resolved/horizon from extra inference, and reactivates dormant cleanly', async () => {
        const fixture = createWestGateWithExitsFixture();
        const match = createArenaMatch(env.db, fixture);
        let calls = 0;

        const provider = {
            async *dispatch(request) {
                calls++;
                if (request.purpose === 'arena-forum-round') {
                    yield { type: 'delta', text: JSON.stringify({ forum: [] }) };
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                if (request.purpose === 'arena-commander-order') {
                    yield { type: 'delta', text: `Order round ${request.meta.round} for ${request.meta.sideId}.` };
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                if (request.purpose === 'arena-referee') {
                    const r = request.meta.round;
                    const ops = r === 1
                        ? [
                            { op: 'MOVE_ASSET', asset_id: 'brackenford-messenger', to: 'north-trail', evidence: 'EVOLVED', cause: 'Messenger took north trail.', detail: 'Runner moving onto north trail.' },
                            { op: 'DEPART_ASSET', asset_id: 'brackenford-messenger', route_id: 'route-north-trail', to_site: 'north-watch', travel_minutes: 45, purpose: 'Warning dispatch.', evidence: 'EVOLVED', cause: 'Left for North Watch.' },
                        ]
                        : r === 2
                            ? [
                                { op: 'MOVE_ASSET', asset_id: 'brackenford-villagers', to: 'square', evidence: 'EVOLVED', cause: 'Villagers moved to square.', detail: 'Villagers in the square.' },
                                { op: 'MOVE_ASSET', asset_id: 'brackenford-villagers', to: 'south-river', evidence: 'EVOLVED', cause: 'Villagers moved to ford.', detail: 'Villagers at southern river ford.' },
                                { op: 'DEPART_ASSET', asset_id: 'brackenford-villagers', route_id: 'route-south-river', to_site: 'river-crossing', travel_minutes: 40, purpose: 'Civilian evacuation.', evidence: 'EVOLVED', cause: 'Evacuated across river.' },
                            ]
                            : [];
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operations: ops,
                            observations: {
                                side_a: { summary: `R${r} ok`, events: [], enemySightings: [], uncertainty: [] },
                                side_b: { summary: `R${r} ok`, events: [], enemySightings: [], uncertainty: [] },
                            },
                            status: r === 2 ? 'dormant' : 'ongoing',
                            resolutionReason: r === 2 ? 'Quiet standoff after evacuations.' : null,
                        }),
                    };
                    yield { type: 'done', finishReason: 'stop' };
                }
            },
        };

        // Round 1 departs messenger.
        const r1 = await executeArenaRound({ database: env.db, matchId: match.id, round: 1, provider, transitContext: fixture.transitContext });
        expect(r1.ok).toBe(true);
        expect(r1.match.departures).toHaveLength(1);
        expect(r1.match.departures[0].assetId).toBe('brackenford-messenger');

        // Round 2 succeeds WITHOUT messenger on map or in R2 departures, departs villagers, and goes dormant.
        const r2 = await executeArenaRound({ database: env.db, matchId: match.id, round: 2, provider, transitContext: fixture.transitContext });
        expect(r2.ok).toBe(true);
        expect(r2.match.status).toBe('dormant');
        expect(r2.match.departures).toHaveLength(2);
        // Departed messenger must NOT appear in R2 commander briefing or R2 ownCommittedForces.
        expect(r2.trace.nextBriefings.brackenford.ownForces.some(f => f.id === 'brackenford-messenger')).toBe(false);
        expect(r2.trace.nextBriefings.brackenford.ownForces.some(f => f.id === 'brackenford-villagers')).toBe(false);

        // Attempting Round 3 on a dormant match consumes ZERO inference calls and mutates nothing.
        const callsBeforeDormant = calls;
        const revBeforeDormant = loadArenaMatch(env.db, match.id).revision;
        const blocked = await executeArenaRound({ database: env.db, matchId: match.id, round: 3, provider, transitContext: fixture.transitContext });
        expect(blocked.skipped).toBe(true);
        expect(blocked.reason).toBe('match_dormant');
        expect(calls).toBe(callsBeforeDormant);
        expect(loadArenaMatch(env.db, match.id).revision).toBe(revBeforeDormant);

        // Replaying committed Round 2 still works idempotently with zero extra calls.
        const replay = await executeArenaRound({ database: env.db, matchId: match.id, round: 2, provider, transitContext: fixture.transitContext });
        expect(replay.alreadyCommitted).toBe(true);
        expect(calls).toBe(callsBeforeDormant);

        // Reactivation fails closed on stale revision, succeeds on current revision, and preserves departures.
        const stale = reactivateArenaMatch(env.db, match.id, { expectedRevision: revBeforeDormant - 1, reason: 'stale' });
        expect(stale.ok).toBe(false);
        expect(stale.error).toBe('REVISION_CONFLICT');

        const woken = reactivateArenaMatch(env.db, match.id, { expectedRevision: revBeforeDormant, reason: 'Renewed hostile advance.' });
        expect(woken.ok).toBe(true);
        expect(woken.match.status).toBe('ready');
        expect(woken.match.departures).toHaveLength(2);

        // Round 3 succeeds after reactivation with BOTH departed units still absent from map!
        const r3 = await executeArenaRound({ database: env.db, matchId: match.id, round: 3, provider, transitContext: fixture.transitContext });
        expect(r3.ok).toBe(true);
        expect(r3.match.document.assets.some(a => a.id === 'brackenford-messenger')).toBe(false);
        expect(r3.match.document.assets.some(a => a.id === 'brackenford-villagers')).toBe(false);
        expect(r3.match.departures).toHaveLength(2);
    });
});
