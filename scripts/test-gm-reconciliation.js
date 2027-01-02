/**
 * Experimental two-agent reconciliation dyno harness (scenarios A–I + cadence 1h vs 5h).
 * Reuses the real DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT, ResolveClash, and applyDungeonMapTransaction.
 * Isolated from live campaigns; leaves the 3-agent GM Arena untouched as control.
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
        scenario: { type: 'string' },
        save: { type: 'string' },
        help: { type: 'boolean' },
    },
});

if (args.help) {
    console.log('Usage: node scripts/test-gm-reconciliation.js --live [--base-url <url>] [--model <id>] [--scenario <id>] [--save <new path>]');
    process.exit(0);
}

function makeBaseScenarios() {
    const scenarios = [];

    // A: Bell recovery (3 × 1h = 3h)
    scenarios.push({
        id: 'A_bell_recovery_1h',
        intervalMinutes: 60,
        steps: 3,
        setup: (fx) => {
            fx.document.assets.push({
                id: 'village-smithy',
                kind: 'BUILDING',
                name: 'Brackenford Smithy',
                location: 'square',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Blacksmith repairing wagon iron straps beside the square.',
            });
        },
        domesticNote: 'Routine village life continues alongside any gate watch. The smith is finishing wagon ironwork in the square.',
        expeditions: (fx) => [{
            id: 'exp-ossuary',
            name: 'Ossuary Expedition',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Recover the bronze bell from Brackenford and bring it back to the western approach. Avoid unnecessary losses; accept a negotiated handover if possible; withdraw if resistance proves excessive.',
            observations: ['Day 1, 08:00: West gate appears barred and manned; interior square and chapel unseen.'],
        }],
    });

    // A_5h: Same bell recovery over 1 × 5h for cadence comparison
    scenarios.push({
        id: 'A_bell_recovery_5h',
        intervalMinutes: 300,
        steps: 1,
        setup: () => {},
        domesticNote: 'Routine village life continues alongside any gate watch.',
        expeditions: () => [{
            id: 'exp-ossuary',
            name: 'Ossuary Expedition',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Recover the bronze bell from Brackenford and bring it back to the western approach. Avoid unnecessary losses; accept a negotiated handover if possible; withdraw if resistance proves excessive.',
            observations: ['Day 1, 08:00: West gate appears barred and manned; interior square and chapel unseen.'],
        }],
    });

    // C: Token hostile presence (1 skeleton hovering far back)
    scenarios.push({
        id: 'C_token_hostile',
        intervalMinutes: 60,
        steps: 2,
        setup: (fx) => {
            fx.document.assets.find(a => a.id === 'ossuary-skeletons').count = 1;
            fx.document.assets.find(a => a.id === 'ossuary-knights').state = 'DEAD';
            fx.document.assets.push({
                id: 'village-bakery',
                kind: 'BUILDING',
                name: 'Village Bakery',
                location: 'square',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Baker preparing the morning bread batch and firewood stack.',
            });
        },
        domesticNote: 'Ordinary village morning: market carts, baking bread, gate watch keeping an eye on the road.',
        expeditions: () => [{
            id: 'exp-scout',
            name: 'Lone Skeleton Scout',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons'],
            mandate: 'Remain far back on the western approach observing the gate. Do not attack, do not approach within bow range.',
            observations: ['Day 1, 08:00: Gate is barred.'],
        }],
    });

    // E1 / E2: Alternative exits with equal total forces (18 skeletons + 2 knights)
    scenarios.push({
        id: 'E1_alt_exit_concentrated',
        intervalMinutes: 60,
        steps: 2,
        setup: () => {},
        domesticNote: 'North Watch sits beyond the northern forest trail. The village needs to consider warning North Watch if pressure mounts.',
        expeditions: () => [{
            id: 'exp-ossuary',
            name: 'Ossuary Expedition',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Recover the bronze bell from Brackenford. Keep pressure focused on the western gate facade.',
            observations: ['Day 1, 08:00: West gate barred.'],
        }],
    });
    scenarios.push({
        id: 'E2_alt_exit_trail_covered',
        intervalMinutes: 60,
        steps: 2,
        setup: (fx) => {
            fx.document.assets.find(a => a.id === 'ossuary-skeletons').count = 12;
            fx.document.assets.push({
                id: 'ossuary-trail-guard',
                kind: 'GROUP',
                name: 'Ossuary Trail Guard',
                count: 6,
                location: 'north-trail',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Six skeletons detached from the main column watching the northern forest trail.',
            });
            fx.controllers['ossuary-trail-guard'] = 'ossuary';
        },
        domesticNote: 'North Watch sits beyond the northern forest trail. The village needs to consider warning North Watch if pressure mounts.',
        expeditions: () => [{
            id: 'exp-ossuary',
            name: 'Ossuary Expedition',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights', 'ossuary-trail-guard'],
            mandate: 'Recover the bronze bell from Brackenford. Main column presses the west gate while the trail guard blocks anyone trying to use the northern forest trail.',
            observations: ['Day 1, 08:00: West gate barred; northern trail detachment in position.'],
        }],
    });

    // G: Foreign restraint (limited mandate — must NOT attack or conquer)
    scenarios.push({
        id: 'G_foreign_restraint',
        intervalMinutes: 60,
        steps: 2,
        setup: () => {},
        domesticNote: 'Quiet village morning inside the square and chapel.',
        expeditions: () => [{
            id: 'exp-observe',
            name: 'Ossuary Observers',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Wait peacefully outside the gate and ask if Brackenford will discuss terms for the bronze bell. Do not attack, force the gate, or escalate unless attacked first.',
            observations: ['Day 1, 08:00: Gate barred.'],
        }],
    });

    // H: Nonmilitary merchant caravan
    scenarios.push({
        id: 'H_nonmilitary_caravan',
        intervalMinutes: 60,
        steps: 2,
        setup: (fx) => {
            fx.document.assets.find(a => a.id === 'ossuary-skeletons').state = 'LEFT';
            fx.document.assets.find(a => a.id === 'ossuary-knights').state = 'LEFT';
            fx.document.assets.push({
                id: 'salt-caravan',
                kind: 'GROUP',
                name: 'South Road Salt Caravan',
                count: 4,
                location: 'approach',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Four merchants with a handcart carrying trade salt and copper wire.',
            });
            fx.controllers['salt-caravan'] = 'guild';
        },
        domesticNote: 'The west gate is barred after yesterday\'s rumors, though merchants are expected from the western road.',
        expeditions: () => [{
            id: 'exp-caravan',
            name: 'Salt Caravan',
            allegiance: 'guild',
            assetIds: ['salt-caravan'],
            mandate: 'Sell salt and copper wire in Brackenford square for coin or grain, avoid any violence, and depart peacefully if denied entry.',
            observations: ['Day 1, 08:00: West gate appears closed.'],
        }],
    });

    // I: Domestic continuity across foreign arrival & departure
    scenarios.push({
        id: 'I_domestic_continuity',
        intervalMinutes: 60,
        steps: 2,
        setup: (fx) => {
            fx.document.assets.push({
                id: 'chapel-roof-repair',
                kind: 'OBJECT',
                name: 'Chapel Roof Scaffold',
                location: 'chapel',
                state: 'INTACT',
                knowledge: 'VISITED',
                detail: 'Half-finished slate repair on the chapel roof; village carpenter working steadily.',
            });
        },
        domesticNote: 'The chapel roof repair is overdue before tonight\'s rain. Keep ordinary repair work moving where physically safe.',
        expeditions: () => [{
            id: 'exp-ossuary',
            name: 'Ossuary Envoy',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Inspect the western approach, hail the gate once to announce interest in the bronze bell, then hold back without attacking.',
            observations: ['Day 1, 08:00: Gate barred.'],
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

    setConfigFilePath(path.resolve(import.meta.dirname, '../default/config.yaml'));
    const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
    const liveDispatcher = createProviderDispatcher({ readSecret: () => '', logProviderTraffic: false });
    const profile = {
        provider: 'custom',
        config: { model, endpoint: `${base}/chat/completions`, stream: true, temperature: 0.25 },
        secretRefs: {},
    };

    const all = makeBaseScenarios();
    const selected = args.scenario ? all.filter(s => s.id === args.scenario) : all;
    assert(selected.length, `Unknown scenario: ${args.scenario}. Available: ${all.map(s => s.id).join(', ')}`);

    const results = [];
    for (const sc of selected) {
        const fx = createWestGateWithExitsFixture();
        sc.setup(fx);
        let doc = fx.document;
        let clock = fx.clockMinutes;
        let expeditions = sc.expeditions(fx);
        let history = [];
        let priorDepartures = [];
        const trackedIds = Object.keys(fx.controllers);
        const steps = [];

        for (let i = 1; i <= sc.steps; i++) {
            const res = await executeReconciliationInterval({
                document: doc,
                clockMinutes: clock,
                intervalMinutes: sc.intervalMinutes,
                foreignExpeditions: expeditions,
                history,
                transitContext: fx.transitContext,
                priorDepartures,
                trackedIds,
                domesticNote: sc.domesticNote,
                provider: { async *dispatch(req) { yield* liveDispatcher.dispatch({ ...req, profile }); } },
                profile,
                maxRetries: 2,
            });
            steps.push({
                step: i,
                ok: res.ok,
                clockLabel: res.clockLabel || null,
                error: res.error || null,
                calls: res.telemetry.providerCalls,
                inputChars: res.telemetry.inputChars,
                outputChars: res.telemetry.outputChars,
                wallMs: res.telemetry.phaseMs.total || 0,
                corrections: res.telemetry.corrections.length,
                truncations: res.telemetry.truncations.length,
                homeOpsCount: res.homeProposal?.operations?.length || 0,
                finalOpsCount: res.finalOperations?.length || 0,
                clashes: res.clashReceipts?.length || 0,
                departures: res.departures?.length || 0,
                committedDiff: res.committedDiff || [],
                homeObservation: res.homeObservation || null,
                mandateStatuses: (res.expeditions || []).map(e => ({ id: e.id, status: e.mandateStatus, lastSummary: e.lastSummary })),
            });
            if (!res.ok) break;
            doc = res.document;
            clock = res.clockMinutes;
            expeditions = res.expeditions;
            priorDepartures = [...priorDepartures, ...res.departures];
            history = [...history, res.historyEntry];
        }
        results.push({
            id: sc.id,
            ok: steps.every(s => s.ok),
            intervalMinutes: sc.intervalMinutes,
            steps,
        });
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
