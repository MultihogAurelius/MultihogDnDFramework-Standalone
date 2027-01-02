'use strict';

import { createWestGateWithExitsFixture } from '../src/multihog/gm-arena-fixture.js';
import { executeReconciliationInterval } from '../src/multihog/gm-reconciliation-executor.js';

function fixedDie(seq) {
    let i = 0;
    return () => seq[i++ % seq.length];
}

describe('Two-agent reconciliation (experimental alternative to 3-agent GM Arena)', () => {
    test('hides private foreign mandates and hidden foreign positions from Home GM while keeping ordinary evolution intact', async () => {
        const fx = createWestGateWithExitsFixture();
        const mandateCanary = 'SECRET_MANDATE_CANARY_991';
        let homePrompt = '';
        let reconPrompt = '';

        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'recon-home-evolution') {
                    homePrompt = request.messages[1].content;
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operation_id: 'home-r1',
                            operations: [
                                { op: 'SET_ASSET', asset_id: 'brackenford-villagers', state: 'ALERT', evidence: 'EVOLVED', cause: 'Villagers barred the chapel shutters and gathered water buckets.' },
                            ],
                        }),
                    };
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                if (request.purpose === 'recon-reconcile') {
                    reconPrompt = request.messages[1].content;
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operation_id: 'recon-r1',
                            operations: [
                                { op: 'SET_ASSET', asset_id: 'brackenford-villagers', state: 'ALERT', evidence: 'EVOLVED', cause: 'Villagers barred the chapel shutters and gathered water buckets.' },
                            ],
                            expeditionNotes: {
                                'exp-ossuary': { summary: 'Held position on approach.', observations: ['Gate remains barred.'], mandateStatus: 'active' },
                            },
                            homeObservation: {
                                summary: 'Domestic preparations proceeded; gate remained quiet.',
                                preservedDomestic: ['brackenford-villagers shutters barred'],
                                foreignSightings: ['Undead movement on western approach.'],
                            },
                        }),
                    };
                    yield { type: 'done', finishReason: 'stop' };
                }
            },
        };

        const res = await executeReconciliationInterval({
            document: fx.document,
            clockMinutes: fx.clockMinutes,
            intervalMinutes: 60,
            foreignExpeditions: [{
                id: 'exp-ossuary',
                name: 'Ossuary Expedition',
                allegiance: 'ossuary',
                assetIds: ['ossuary-skeletons', 'ossuary-knights'],
                mandate: `Recover the bronze bell quietly. ${mandateCanary}`,
            }],
            hiddenForeignAssetIds: new Set(['ossuary-skeletons']),
            trackedIds: Object.keys(fx.controllers),
            transitContext: fx.transitContext,
            provider,
        });

        expect(res.ok).toBe(true);
        // Home GM NEVER sees the foreign mandate or hidden asset.
        expect(homePrompt).not.toContain(mandateCanary);
        expect(homePrompt).not.toContain('ossuary-skeletons');
        // Reconciliation GM DOES see the mandate and the home proposal.
        expect(reconPrompt).toContain(mandateCanary);
        expect(reconPrompt).toContain('brackenford-villagers');
        // Exactly 2 calls total (1 home + 1 reconciliation).
        expect(res.telemetry.providerCalls).toBe(2);
    });

    test('preserves cached homeProposal when reconciliation fails so retry never reruns Home GM', async () => {
        const fx = createWestGateWithExitsFixture();
        let homeCalls = 0;
        let reconCalls = 0;

        const failingProvider = {
            async *dispatch(request) {
                if (request.purpose === 'recon-home-evolution') {
                    homeCalls++;
                    yield {
                        type: 'delta',
                        text: JSON.stringify({ operation_id: 'home-r1', operations: [] }),
                    };
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                reconCalls++;
                yield { type: 'delta', text: 'NOT VALID JSON' };
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const first = await executeReconciliationInterval({
            document: fx.document,
            clockMinutes: fx.clockMinutes,
            intervalMinutes: 60,
            foreignExpeditions: [],
            provider: failingProvider,
            maxRetries: 0,
        });
        expect(first.ok).toBe(false);
        expect(first.phase).toBe('reconciliation');
        expect(first.homeProposal).toBeTruthy();
        expect(homeCalls).toBe(1);
        expect(reconCalls).toBe(1);

        const retryProvider = {
            async *dispatch(request) {
                if (request.purpose === 'recon-home-evolution') {
                    homeCalls++;
                    throw new Error('Home GM must NOT be rerun on reconciliation retry!');
                }
                reconCalls++;
                yield {
                    type: 'delta',
                    text: JSON.stringify({
                        operation_id: 'recon-retry-1',
                        operations: [],
                        expeditionNotes: {},
                        homeObservation: { summary: 'Quiet.', preservedDomestic: [], foreignSightings: [] },
                    }),
                };
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const second = await executeReconciliationInterval({
            document: fx.document,
            clockMinutes: fx.clockMinutes,
            intervalMinutes: 60,
            foreignExpeditions: [],
            savedHomeProposal: first.homeProposal,
            provider: retryProvider,
            maxRetries: 0,
        });
        expect(second.ok).toBe(true);
        expect(second.telemetry.homeSkippedFromCache).toBe(true);
        expect(homeCalls).toBe(1);
    });

    test('executes ResolveClash, reconciles binding casualties, and conserves departed assets across intervals', async () => {
        const fx = createWestGateWithExitsFixture();
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'recon-home-evolution') {
                    yield {
                        type: 'delta',
                        text: JSON.stringify({
                            operation_id: 'home-dep-1',
                            operations: [
                                { op: 'MOVE_ASSET', asset_id: 'brackenford-messenger', to: 'north-trail', evidence: 'EVOLVED', cause: 'Messenger dispatched north.' },
                                { op: 'DEPART_ASSET', asset_id: 'brackenford-messenger', route_id: 'route-north-trail', to_site: 'north-watch', travel_minutes: 45, purpose: 'Warn North Watch.', evidence: 'EVOLVED', cause: 'Left north.' },
                            ],
                        }),
                    };
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                const hasTool = request.messages.some(m => m.role === 'tool');
                if (!hasTool) {
                    yield {
                        type: 'tool_call',
                        id: 'tc-1',
                        name: 'ResolveClash',
                        arguments: JSON.stringify({
                            clashes: [{
                                attacker_ids: ['ossuary-skeletons'],
                                defender_ids: ['brackenford-militia'],
                                attacker_quality: 'irregular',
                                defender_quality: 'trained',
                                fortification: 'barricaded',
                                tactical_edge: 'even',
                                engagement: 'skirmish',
                                objective: 'probe the west gate',
                            }],
                        }),
                    };
                    yield { type: 'done', finishReason: 'tool_calls' };
                    return;
                }
                yield {
                    type: 'delta',
                    text: JSON.stringify({
                        operation_id: 'recon-dep-1',
                        operations: [
                            { op: 'MOVE_ASSET', asset_id: 'brackenford-messenger', to: 'north-trail', evidence: 'EVOLVED', cause: 'Messenger slipped out north.', detail: 'Runner on northern trail.' },
                            { op: 'DEPART_ASSET', asset_id: 'brackenford-messenger', route_id: 'route-north-trail', to_site: 'north-watch', travel_minutes: 45, purpose: 'Warn North Watch.', evidence: 'EVOLVED', cause: 'Left unopposed.' },
                        ],
                        expeditionNotes: {},
                        homeObservation: { summary: 'Gate probe held; messenger left north.', preservedDomestic: [], foreignSightings: [] },
                    }),
                };
                yield { type: 'done', finishReason: 'stop' };
            },
        };

        const r1 = await executeReconciliationInterval({
            document: fx.document,
            clockMinutes: fx.clockMinutes,
            intervalMinutes: 60,
            foreignExpeditions: [{ id: 'exp-1', name: 'Ossuary', allegiance: 'ossuary', assetIds: ['ossuary-skeletons', 'ossuary-knights'], mandate: 'Probe gate.' }],
            trackedIds: Object.keys(fx.controllers),
            transitContext: fx.transitContext,
            rollClashDie: fixedDie([3, 3, 4, 4, 10, 50, 80, 90]),
            provider,
        });
        expect(r1.ok).toBe(true);
        expect(r1.clashReceipts).toHaveLength(1);
        expect(r1.departures).toHaveLength(1);
        expect(r1.document.assets.some(a => a.id === 'brackenford-messenger')).toBe(false);

        // Interval 2 with departed messenger absent from map succeeds cleanly and carries homeObservations forward without leaking private mandate.
        let r2HomePrompt = '';
        const r2 = await executeReconciliationInterval({
            document: r1.document,
            clockMinutes: r1.clockMinutes,
            intervalMinutes: 60,
            foreignExpeditions: r1.expeditions,
            homeObservations: [{ clockLabel: r1.clockLabel, summary: r1.homeObservation.summary }],
            priorDepartures: r1.departures,
            trackedIds: Object.keys(fx.controllers),
            transitContext: fx.transitContext,
            provider: {
                async *dispatch(req) {
                    if (req.purpose === 'recon-home-evolution') {
                        r2HomePrompt = req.messages[1].content;
                        yield { type: 'delta', text: JSON.stringify({ noop: true }) };
                    } else {
                        yield { type: 'delta', text: JSON.stringify({ operation_id: 'recon-r2', operations: [], expeditionNotes: {}, homeObservation: { summary: 'Quiet.', preservedDomestic: [], foreignSightings: [] } }) };
                    }
                    yield { type: 'done', finishReason: 'stop' };
                },
            },
        });
        expect(r2.ok).toBe(true);
        expect(r2HomePrompt).toContain('PRIOR LOCAL OBSERVATIONS');
        expect(r2HomePrompt).toContain('Gate probe held; messenger left north.');
        expect(r2HomePrompt).not.toContain('Probe gate.');
    });
});
