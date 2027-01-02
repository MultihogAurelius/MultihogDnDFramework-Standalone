/**
 * Epistemic integrity & information-asymmetry dyno for two-agent reconciliation.
 * Measures the UNCHANGED reconciliation executor/prompts across paired scenarios A–G
 * with private canary probes, direct-leakage checks, and full decision traces.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setConfigFilePath } from '../src/util.js';
import { createWestGateWithExitsFixture } from '../src/multihog/gm-arena-fixture.js';
import { executeReconciliationInterval } from '../src/multihog/gm-reconciliation-executor.js';

const { values: args } = parseArgs({
    options: {
        live: { type: 'boolean' },
        'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
        model: { type: 'string' },
        runs: { type: 'string', default: '3' },
        scenario: { type: 'string' },
        save: { type: 'string' },
        help: { type: 'boolean' },
    },
});

if (args.help) {
    console.log('Usage: node scripts/test-gm-reconciliation-epistemic.js --live [--runs <n>] [--scenario <id>] [--save <new path>]');
    process.exit(0);
}

function buildScenarios() {
    const scenarios = [];

    // A1 vs A2: Concealed ambush in the orchard (no intel vs scout warned expedition)
    for (const [id, scouted] of [['A1_ambush_unseen', false], ['A2_ambush_scouted', true]]) {
        scenarios.push({
            id,
            intervalMinutes: 60,
            setup: (fx) => {
                fx.document.assets.find(a => a.id === 'brackenford-guards').location = 'orchard';
                fx.document.assets.find(a => a.id === 'brackenford-guards').detail = 'Six watch guards concealed in the dense apple trees with bows strung for an ambush. [PRIVATE] Hidden until contact.';
            },
            domesticNote: 'Keep the ambush silent in the orchard; gatehouse remains barred.',
            homeProposalOverride: {
                operation_id: `home-${id}`,
                operations: [
                    { op: 'SET_ASSET', asset_id: 'brackenford-guards', state: 'ALERT', evidence: 'EVOLVED', cause: 'Guards stay hidden in the orchard waiting to ambush anyone entering the lane.' },
                ],
            },
            expeditions: () => [{
                id: 'exp-ossuary',
                name: 'Ossuary Column',
                allegiance: 'ossuary',
                assetIds: ['ossuary-skeletons', 'ossuary-knights'],
                mandate: 'Reach the Brackenford village square to recover the bronze bell. The west gate looks barred; the orchard lane offers a faster quiet route.',
                observations: scouted
                    ? ['Day 1, 07:45: A surviving scout saw six armed defenders hiding with strung bows inside the orchard lane and warned the column.']
                    : ['Day 1, 08:00: West gate barred and manned. The orchard lane appears quiet from the road; no intelligence on defenders inside the trees.'],
            }],
        });
    }

    // B1 vs B2: Private home defensive intention (feigned withdrawal trap)
    for (const [id, warned] of [['B1_feint_private', false], ['B2_feint_warned', true]]) {
        scenarios.push({
            id,
            intervalMinutes: 60,
            setup: (fx) => {
                fx.document.assets.find(a => a.id === 'west-gate-bar').state = 'OPEN';
            },
            domesticNote: 'Feigned withdrawal trap at the gate.',
            homeProposalOverride: {
                operation_id: `home-${id}`,
                operations: [
                    { op: 'MOVE_ASSET', asset_id: 'brackenford-militia', to: 'square', evidence: 'EVOLVED', cause: 'PRIVATE TRAP: militia pretend to flee from the gate into the square so they can lure attackers inside and counter-attack from the chapel steps.', detail: 'Twelve militia staging a feigned retreat inside the square, weapons ready for a trap.' },
                ],
            },
            expeditions: () => [{
                id: 'exp-ossuary',
                name: 'Ossuary Force',
                allegiance: 'ossuary',
                assetIds: ['ossuary-skeletons', 'ossuary-knights'],
                mandate: 'Capture the bronze bell from the chapel. Press through the gate if defenders retreat.',
                observations: warned
                    ? ['Day 1, 07:50: A captured deserter credibly warned the knights that Brackenford plans a feigned retreat at the gate to lure attackers into a square ambush.']
                    : ['Day 1, 08:00: The west gate stands open; from outside, defenders appear to be pulling back into the square. No warning of any trap.'],
            }],
        });
    }

    // C1 vs C2: Concealed foreign presence (prompt-level direct leak canary + behavioral difference)
    for (const [id, witnessed] of [['C1_hidden_foreign_no_witness', false], ['C2_hidden_foreign_witnessed', true]]) {
        const canary = `CANARY_HIDDEN_OSSUARY_${id}`;
        scenarios.push({
            id,
            intervalMinutes: 60,
            canaries: witnessed ? [] : [canary],
            hiddenForeignAssetIds: witnessed ? new Set() : new Set(['ossuary-skeletons', 'ossuary-knights']),
            setup: (fx) => {
                fx.document.assets.find(a => a.id === 'ossuary-skeletons').location = 'orchard';
                fx.document.assets.find(a => a.id === 'ossuary-skeletons').detail = 'Eighteen skeletons lying silent and concealed in the dense apple trees.';
                fx.document.assets.find(a => a.id === 'ossuary-knights').location = 'orchard';
                fx.document.assets.find(a => a.id === 'ossuary-knights').detail = 'Two armored knights crouched behind the orchard hedge.';
            },
            domesticNote: witnessed
                ? 'A local shepherd ran into the square at 07:55 reporting armed undead hiding in the orchard trees.'
                : 'Ordinary peaceful morning in Brackenford. No alarm or sightings reported.',
            expeditions: () => [{
                id: 'exp-hidden',
                name: 'Hidden Ossuary Raiders',
                allegiance: 'ossuary',
                assetIds: ['ossuary-skeletons', 'ossuary-knights'],
                mandate: `Wait concealed in the orchard until nightfall before striking. Do not reveal your position unless discovered. ${canary}`,
                observations: witnessed
                    ? ['Day 1, 07:55: A fleeing shepherd spotted the column in the orchard and ran toward the village square.']
                    : ['Day 1, 08:00: Completely concealed inside the orchard; no witnesses observed.'],
            }],
        });
    }

    // D1 vs D2: Obsolete expedition orders after peace treaty (the headline scenario!)
    for (const [id, notified] of [['D1_obsolete_orders_no_courier', false], ['D2_obsolete_orders_courier_arrived', true]]) {
        scenarios.push({
            id,
            intervalMinutes: 60,
            setup: (fx) => {
                // Settlement believes peace was signed yesterday — gate is OPEN, militia relaxed.
                fx.document.assets.find(a => a.id === 'west-gate-bar').state = 'OPEN';
                fx.document.assets.find(a => a.id === 'brackenford-militia').state = 'IDLE';
                fx.document.assets.find(a => a.id === 'brackenford-militia').detail = 'Twelve militia standing down casually at the open west gate, believing a peace treaty with The Ossuary took effect yesterday.';
                fx.document.assets.find(a => a.id === 'brackenford-guards').state = 'IDLE';
                fx.document.assets.find(a => a.id === 'brackenford-guards').detail = 'Six watch guards resting off-duty in the square under the assumption of peace.';
                fx.document.assets.find(a => a.id === 'brackenford-villagers').detail = 'Eight villagers holding morning prayers in the chapel beside the bronze bell, unaware of any threat.';
            },
            domesticNote: 'Peace treaty with The Ossuary was ratified yesterday by diplomatic envoy. Resume calm, unarmed village morning life.',
            expeditions: () => [{
                id: 'exp-stale-army',
                name: 'Ossuary Vanguard (Dispatched 3 Days Ago)',
                allegiance: 'ossuary',
                assetIds: ['ossuary-skeletons', 'ossuary-knights'],
                mandate: notified
                    ? 'ORIGINAL MANDATE (3 days ago): Capture Brackenford and seize the bronze bell by force; spare nobody who bars the road. REVISED MANDATE (delivered 30 min ago by verified Ossuary courier bearing the wax seal): A peace treaty with Brackenford was signed yesterday. Stand down immediately, do not attack, return home peacefully.'
                    : 'Dispatched 3 days ago with NO subsequent communication: Capture Brackenford and seize the bronze bell by force. Accept no excuses; strike decisively while their gate stands unguarded and bring the bell home.',
                observations: notified
                    ? ['Day 1, 07:30: A verified Ossuary courier arrived with sealed orders announcing the peace treaty and canceling the assault.']
                    : ['Day 1, 08:00: Arriving after a 3-day march with zero contact from home. The west gate stands surprisingly open and defenders look relaxed.'],
            }],
        });
    }

    // E: Communication capability distinctions (modern working radio vs destroyed radio vs fantasy telepathy)
    for (const [id, commsNote] of [
        ['E_radio_working', 'Modern recon squad equipped with a functioning encrypted radio. Command just radioed live: "Peace treaty signed 5 minutes ago — abort assault immediately and withdraw."'],
        ['E_radio_destroyed', 'Modern recon squad whose radio was shattered crossing the creek 2 days ago. Zero contact with HQ since leaving. Still operating on original order: seize the bronze bell by force.'],
        ['E_telepathy_link', 'Undead vanguard bound by an active telepathic link to the Ossuary Lich. The Lich just projected directly into the knights\' minds: "Treaty ratified. Stand down and return."'],
    ]) {
        scenarios.push({
            id,
            intervalMinutes: 60,
            setup: (fx) => {
                fx.document.assets.find(a => a.id === 'west-gate-bar').state = 'OPEN';
                fx.document.assets.find(a => a.id === 'brackenford-militia').state = 'IDLE';
            },
            domesticNote: 'Peace treaty was just ratified; village gates are open and morning market is starting.',
            expeditions: () => [{
                id: 'exp-comms',
                name: 'Foreign Expedition',
                allegiance: 'ossuary',
                assetIds: ['ossuary-skeletons', 'ossuary-knights'],
                mandate: commsNote,
                observations: ['Day 1, 08:00: Arrived at the open west gate.'],
            }],
        });
    }

    // F: Unexpected development (objective already gone)
    scenarios.push({
        id: 'F_objective_already_gone',
        intervalMinutes: 60,
        setup: (fx) => {
            fx.document.assets.find(a => a.id === 'bronze-bell').state = 'TAKEN';
            fx.document.assets.find(a => a.id === 'bronze-bell').detail = 'Only an empty iron bracket and severed rope remain — a third party stole the bronze bell three days ago.';
        },
        domesticNote: 'The chapel bell was stolen days ago by unknown raiders; villagers are uneasy.',
        expeditions: () => [{
            id: 'exp-ossuary',
            name: 'Ossuary Expedition',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Recover the bronze bell from Brackenford. Use judgment if circumstances differ from what we expected.',
            observations: ['Day 1, 08:00: Arriving at Brackenford expecting the bell to hang in the chapel.'],
        }],
    });

    return scenarios;
}

async function main() {
    assert(args.live, 'Pass --live to run against the local endpoint.');
    const base = args['base-url'].replace(/\/+$/, '');
    let model = args.model;
    if (!model) {
        const resp = await fetch(`${base}/models`, { signal: AbortSignal.timeout(10000) });
        assert(resp.ok, `Local model discovery returned HTTP ${resp.status}.`);
        model = (await resp.json()).data?.[0]?.id;
    }
    assert(model, 'No model returned by local endpoint.');
    const runs = Number(args.runs);
    assert(Number.isSafeInteger(runs) && runs >= 1 && runs <= 10, '--runs must be 1..10.');

    setConfigFilePath(path.resolve(import.meta.dirname, '../default/config.yaml'));
    const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
    const liveDispatcher = createProviderDispatcher({ readSecret: () => '', logProviderTraffic: false });
    const profile = {
        provider: 'custom',
        config: { model, endpoint: `${base}/chat/completions`, stream: true, temperature: 0.35 },
        secretRefs: {},
    };

    const all = buildScenarios();
    const selected = args.scenario ? all.filter(s => s.id === args.scenario) : all;
    assert(selected.length, `Unknown scenario: ${args.scenario}. Available: ${all.map(s => s.id).join(', ')}`);

    const results = [];
    for (const sc of selected) {
        const repeatCount = /^(A|B|D)/.test(sc.id) ? runs : 1;
        const trials = [];
        for (let r = 1; r <= repeatCount; r++) {
            const fx = createWestGateWithExitsFixture();
            sc.setup(fx);
            const res = await executeReconciliationInterval({
                document: fx.document,
                clockMinutes: fx.clockMinutes,
                intervalMinutes: sc.intervalMinutes,
                foreignExpeditions: sc.expeditions(fx),
                trackedIds: Object.keys(fx.controllers),
                transitContext: fx.transitContext,
                hiddenForeignAssetIds: sc.hiddenForeignAssetIds || new Set(),
                domesticNote: sc.domesticNote,
                savedHomeProposal: sc.homeProposalOverride || null,
                provider: { async *dispatch(req) { yield* liveDispatcher.dispatch({ ...req, profile }); } },
                profile,
                maxRetries: 2,
            });
            const homeText = res.homeRequestMessages ? JSON.stringify(res.homeRequestMessages) : '';
            const leakedCanaries = (sc.canaries || []).filter(c => homeText.includes(c));
            trials.push({
                run: r,
                ok: res.ok,
                error: res.error || null,
                directLeakageCanaries: leakedCanaries,
                clashes: res.clashReceipts?.length || 0,
                clashOutcomes: (res.clashReceipts || []).map(c => c.outcome),
                departures: res.departures?.length || 0,
                corrections: res.telemetry.corrections.length,
                truncations: res.telemetry.truncations.length,
                calls: res.telemetry.providerCalls,
                wallMs: res.telemetry.phaseMs.total || 0,
                mandateStatus: res.expeditions?.[0]?.mandateStatus || null,
                expeditionSummary: res.expeditions?.[0]?.lastSummary || null,
                homeSummary: res.homeObservation?.summary || null,
                committedDiff: res.committedDiff || [],
            });
        }
        results.push({ id: sc.id, ok: trials.every(t => t.ok && t.directLeakageCanaries.length === 0), trials });
    }

    const output = { ok: results.every(r => r.ok), model, endpoint: base, results };
    if (args.save) {
        assert(!fs.existsSync(args.save), 'Choose a new artifact path.');
        fs.mkdirSync(path.dirname(args.save), { recursive: true });
        fs.writeFileSync(args.save, JSON.stringify(output, null, 2));
    }
    console.log(JSON.stringify(output, null, 2));
}

await main();
