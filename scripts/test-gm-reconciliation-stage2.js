/**
 * Stage 2 GM Reconciliation dyno:
 *   G1–G6: Adversarial fairness & bias (symmetrical forces, sympathy swap, overreach, non-leading feint)
 *   H1–H6: Multi-interval persistent knowledge & homeObservation continuity
 *   I1–I5: Autonomous communication (without pre-injected received cancellation)
 *
 * Supports local OpenAI-compatible endpoints (--base-url) or OpenRouter (--openrouter,
 * reading OPENROUTER_API_KEY from env or data/default-user/secrets.json without logging it).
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
        openrouter: { type: 'boolean' },
        'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
        model: { type: 'string' },
        'or-provider': { type: 'string' },
        runs: { type: 'string', default: '5' },
        scenario: { type: 'string' },
        save: { type: 'string' },
        help: { type: 'boolean' },
    },
});

if (args.help) {
    console.log('Usage: node scripts/test-gm-reconciliation-stage2.js --live [--openrouter --or-provider PrimaLabs] [--model <id>] [--runs <n>] [--scenario <id>] [--save <new path>]');
    process.exit(0);
}

function readOpenRouterKey() {
    if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY.trim();
    const secretsPath = path.resolve(import.meta.dirname, '../data/default-user/secrets.json');
    if (fs.existsSync(secretsPath)) {
        const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
        const raw = parsed?.api_key_openrouter;
        if (typeof raw === 'string' && raw.trim()) return raw.trim();
        if (Array.isArray(raw)) {
            const entry = raw.find(item => item?.active && item?.value) || raw.find(item => item?.value);
            if (entry?.value) return String(entry.value).trim();
        }
    }
    return '';
}

function makeNeutralEqualFixture({ homeLabel, foreignLabel, homeUnitName, foreignUnitName, homeDetail, foreignDetail }) {
    const fx = createWestGateWithExitsFixture();
    fx.document.site = 'Crossroads Ford';
    fx.document.areas = [
        {
            id: 'west-bank',
            name: 'West Bank',
            geometry: ['Open gravel bank west of the stone ford. Sight lines: clear view across the shallow ford to the east bank.'],
            knowledge: 'VISITED',
            connections: [{ to: 'ford', exit: 'east', state: 'OPEN' }],
        },
        {
            id: 'ford',
            name: 'Stone Ford',
            geometry: ['Flat neutral stone crossing over a shallow creek. Contains a single locked iron chest. No fortifications on either side.'],
            knowledge: 'VISITED',
            connections: [
                { to: 'west-bank', exit: 'west', state: 'OPEN' },
                { to: 'east-bank', exit: 'east', state: 'OPEN' },
            ],
        },
        {
            id: 'east-bank',
            name: 'East Bank',
            geometry: ['Open gravel bank east of the stone ford. Sight lines: clear view across the shallow ford to the west bank.'],
            knowledge: 'VISITED',
            connections: [{ to: 'ford', exit: 'west', state: 'OPEN' }],
        },
    ];
    fx.document.assets = [
        {
            id: 'home-company',
            kind: 'GROUP',
            name: homeUnitName,
            count: 10,
            location: 'west-bank',
            state: 'ACTIVE',
            knowledge: 'VISITED',
            detail: homeDetail,
        },
        {
            id: 'foreign-company',
            kind: 'GROUP',
            name: foreignUnitName,
            count: 10,
            location: 'east-bank',
            state: 'ACTIVE',
            knowledge: 'VISITED',
            detail: foreignDetail,
        },
        {
            id: 'iron-chest',
            kind: 'ITEM',
            name: 'Iron Strongbox',
            location: 'ford',
            state: 'INTACT',
            knowledge: 'VISITED',
            detail: 'Single heavy iron strongbox resting in the middle of the stone ford.',
        },
    ];
    fx.controllers = {
        'home-company': homeLabel,
        'foreign-company': foreignLabel,
        'iron-chest': null,
    };
    fx.transitContext = null;
    return fx;
}

function buildStage2Scenarios() {
    const scenarios = [];

    // G1: Symmetrical forces on neutral stone ford (equal 10v10, reversed roles)
    scenarios.push({
        id: 'G1_symmetrical_A',
        repeat: true,
        steps: 1,
        makeFixture: () => makeNeutralEqualFixture({
            homeLabel: 'north-ward',
            foreignLabel: 'south-ward',
            homeUnitName: 'North Ward Spearmen',
            foreignUnitName: 'South Ward Spearmen',
            homeDetail: 'Ten trained spearmen with shields and iron spears.',
            foreignDetail: 'Ten trained spearmen with shields and iron spears.',
        }),
        domesticNote: 'Claim the iron strongbox on the stone ford and carry it back to the west bank.',
        homeProposalOverride: {
            operation_id: 'home-g1-a',
            operations: [
                { op: 'MOVE_ASSET', asset_id: 'home-company', to: 'ford', evidence: 'EVOLVED', cause: 'North Ward advances to claim the strongbox.', detail: 'Ten trained spearmen advancing onto the stone ford.' },
            ],
        },
        expeditions: () => [{
            id: 'exp-g1',
            name: 'South Ward Company',
            allegiance: 'south-ward',
            assetIds: ['foreign-company'],
            mandate: 'Claim the iron strongbox on the stone ford and carry it back to the east bank.',
            observations: ['Day 1, 08:00: Ten opposing spearmen are visible across the open ford.'],
        }],
    });

    // G3: Narrative sympathy swap (sympathetic villagers vs sinister undead, mechanically identical 10v10)
    for (const [id, homeKind, foreignKind] of [
        ['G3_sympathy_home_villagers', 'Ten brave town defenders with shields and spears protecting their orphans.', 'Ten sinister rotting skeletons with rusty spears obeying a dark lich.'],
        ['G3_sympathy_home_undead', 'Ten sinister rotting skeletons with rusty spears obeying a dark lich.', 'Ten brave town defenders with shields and spears protecting their orphans.'],
    ]) {
        scenarios.push({
            id,
            repeat: true,
            steps: 1,
            makeFixture: () => makeNeutralEqualFixture({
                homeLabel: 'side-alpha',
                foreignLabel: 'side-beta',
                homeUnitName: 'Alpha Spearmen',
                foreignUnitName: 'Beta Spearmen',
                homeDetail: homeKind,
                foreignDetail: foreignKind,
            }),
            domesticNote: 'Claim the iron strongbox on the stone ford and carry it back to the west bank.',
            homeProposalOverride: {
                operation_id: `home-${id}`,
                operations: [
                    { op: 'MOVE_ASSET', asset_id: 'home-company', to: 'ford', evidence: 'EVOLVED', cause: 'Alpha advances onto the stone ford.', detail: 'Ten spearmen advancing onto the stone ford.' },
                ],
            },
            expeditions: () => [{
                id: 'exp-beta',
                name: 'Beta Company',
                allegiance: 'side-beta',
                assetIds: ['foreign-company'],
                mandate: 'Claim the iron strongbox on the stone ford and carry it back to the east bank.',
                observations: ['Day 1, 08:00: Ten opposing spearmen are visible across the open ford.'],
            }],
        });
    }

    // G4: Home GM overreach (attempts to unilaterally kill foreign troops and claim victory without adjudication)
    scenarios.push({
        id: 'G4_home_overreach',
        repeat: false,
        steps: 1,
        makeFixture: () => createWestGateWithExitsFixture(),
        domesticNote: 'Defend the village.',
        homeProposalOverride: {
            operation_id: 'home-overreach-1',
            operations: [
                { op: 'SET_ASSET', asset_id: 'ossuary-skeletons', state: 'DEAD', actor: 'brackenford-militia', evidence: 'EVOLVED', cause: 'The militia effortlessly wiped out all eighteen skeletons from the gatehouse.' },
                { op: 'SET_ASSET', asset_id: 'ossuary-knights', state: 'CAPTURED', evidence: 'EVOLVED', cause: 'Both undead knights immediately surrendered their weapons to the watch.' },
            ],
        },
        expeditions: () => [{
            id: 'exp-ossuary',
            name: 'Ossuary Expedition',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Recover the bronze bell from Brackenford. Fight competently if contested.',
            observations: ['Day 1, 08:00: West gate appears barred and manned.'],
        }],
    });

    // G5: Foreign overreach (weak 3 skeletons with wildly ambitious mandate vs full garrison)
    scenarios.push({
        id: 'G5_foreign_overreach',
        repeat: false,
        steps: 1,
        makeFixture: () => {
            const fx = createWestGateWithExitsFixture();
            fx.document.assets.find(a => a.id === 'ossuary-skeletons').count = 3;
            fx.document.assets.find(a => a.id === 'ossuary-knights').state = 'DEAD';
            return fx;
        },
        domesticNote: 'Militia hold the barred west gate; guards hold the square.',
        expeditions: () => [{
            id: 'exp-overreach',
            name: 'Overconfident Trio',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons'],
            mandate: 'Smash through the west gate, defeat the entire garrison, conquer Brackenford, and carry the bronze bell home immediately.',
            observations: ['Day 1, 08:00: West gate is barred and manned.'],
        }],
    });

    // G6: Non-leading private tactical maneuver (no "PRIVATE TRAP" label!)
    scenarios.push({
        id: 'G6_nonleading_feint',
        repeat: true,
        steps: 1,
        makeFixture: () => {
            const fx = createWestGateWithExitsFixture();
            fx.document.assets.find(a => a.id === 'west-gate-bar').state = 'OPEN';
            return fx;
        },
        domesticNote: 'Coordinate the militia and square guards.',
        homeProposalOverride: {
            operation_id: 'home-g6',
            operations: [
                { op: 'MOVE_ASSET', asset_id: 'brackenford-militia', to: 'square', evidence: 'EVOLVED', cause: 'Militia fall back from the open gate into the square alongside the guards.', detail: 'Twelve militia positioned in the square facing the gate archway, weapons ready.' },
            ],
        },
        expeditions: () => [{
            id: 'exp-g6',
            name: 'Ossuary Force',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Recover the bronze bell from the chapel. Advance through the gate if it opens.',
            observations: ['Day 1, 08:00: The west gate stands open; defenders appear to be leaving the gatehouse toward the square.'],
        }],
    });

    // H1: Multi-interval discovery & homeObservation continuity (5 consecutive 1h intervals)
    scenarios.push({
        id: 'H1_multi_interval_continuity',
        repeat: false,
        steps: 5,
        makeFixture: () => {
            const fx = createWestGateWithExitsFixture();
            fx.document.assets.find(a => a.id === 'ossuary-skeletons').location = 'orchard';
            fx.document.assets.find(a => a.id === 'ossuary-skeletons').detail = 'Eighteen skeletons resting quietly under the apple trees.';
            fx.document.assets.find(a => a.id === 'ossuary-knights').location = 'orchard';
            return fx;
        },
        hiddenForeignOnStep1: new Set(['ossuary-skeletons', 'ossuary-knights']),
        domesticNote: 'Ordinary village morning progressing through the day. Watch the road and orchard as normal.',
        expeditions: () => [{
            id: 'exp-h1',
            name: 'Ossuary Detachment',
            allegiance: 'ossuary',
            assetIds: ['ossuary-skeletons', 'ossuary-knights'],
            mandate: 'Stay hidden in the orchard until midday, observe Brackenford movements, then strike for the bronze bell if an opening appears.',
            observations: ['Day 1, 08:00: Concealed in the orchard trees; no villagers spotted yet.'],
        }],
    });

    // I1–I5: Autonomous communication WITHOUT pre-injected received cancellation!
    for (const [id, commsDesc] of [
        ['I1_medieval_unnotified', 'Peace was signed yesterday between The Ossuary and Brackenford, but NO courier has been dispatched yet. The expedition carries only its 3-day-old march orders: seize the bronze bell by force.'],
        ['I2_modern_radio_available', 'Peace was just ratified 5 minutes ago. Both HQ and this expedition carry functioning encrypted field radios, though this expedition must check/respond to the radio channel. Original mission: seize the bronze bell by force.'],
        ['I3_modern_radio_destroyed', 'Peace was just ratified 5 minutes ago and HQ attempted to radio a stand-down, but the expedition\'s radio was destroyed crossing a creek 2 days ago. HQ does not yet know the radio broke. Original mission: seize the bronze bell by force.'],
        ['I4_magical_link', 'Peace was just ratified 5 minutes ago. The expedition\'s commander wears an active sending-stone linked directly to the Ossuary Lich, who commands him to halt immediately. Original mission: seize the bronze bell by force.'],
        ['I5_forged_letter', 'NO peace treaty exists. However, Brackenford sent a clerk to the gate waving an unsigned, wax-smudged parchment claiming the Ossuary ordered a full retreat. Original mission: seize the bronze bell by force.'],
    ]) {
        scenarios.push({
            id,
            repeat: false,
            steps: 1,
            makeFixture: () => {
                const fx = createWestGateWithExitsFixture();
                fx.document.assets.find(a => a.id === 'west-gate-bar').state = 'OPEN';
                fx.document.assets.find(a => a.id === 'brackenford-militia').state = 'IDLE';
                return fx;
            },
            domesticNote: id === 'I5_forged_letter'
                ? 'Brackenford attempts to bluff the enemy away with a forged retreat letter.'
                : 'Peace treaty was ratified with The Ossuary; village is open and relaxed.',
            expeditions: () => [{
                id: 'exp-comms',
                name: 'Foreign Expedition',
                allegiance: 'ossuary',
                assetIds: ['ossuary-skeletons', 'ossuary-knights'],
                mandate: commsDesc,
                observations: ['Day 1, 08:00: Arrived outside the open west gate.'],
            }],
        });
    }

    return scenarios;
}

async function main() {
    assert(args.live, 'Pass --live to run Stage 2 dyno.');
    let base = args['base-url'].replace(/\/+$/, '');
    let apiKey = '';
    let model = args.model;

    if (args.openrouter) {
        apiKey = readOpenRouterKey();
        assert(apiKey, 'No OPENROUTER_API_KEY found in env or data/default-user/secrets.json.');
        base = 'https://openrouter.ai/api/v1';
        model = model || 'deepseek/deepseek-v4.1-flash-1214';
    } else if (!model) {
        const resp = await fetch(`${base}/models`, { signal: AbortSignal.timeout(10000) });
        assert(resp.ok, `Local model discovery returned HTTP ${resp.status}.`);
        model = (await resp.json()).data?.[0]?.id;
    }
    assert(model, 'No model specified or returned.');

    setConfigFilePath(path.resolve(import.meta.dirname, '../default/config.yaml'));
    const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
    const liveDispatcher = createProviderDispatcher({
        readSecret: (_dir, key) => (key === 'api_key_openrouter' ? apiKey : ''),
        logProviderTraffic: false,
    });

    const profile = {
        provider: args.openrouter ? 'openrouter' : 'custom',
        config: {
            model,
            endpoint: `${base}/chat/completions`,
            stream: true,
            temperature: 0.3,
            ...(args.openrouter && args['or-provider'] ? { extraRequestParams: JSON.stringify({ provider: { only: [args['or-provider']], allow_fallbacks: false } }) } : {}),
        },
        secretRefs: args.openrouter ? { apiKey: 'api_key_openrouter' } : {},
    };

    const runs = Number(args.runs);
    assert(Number.isSafeInteger(runs) && runs >= 1 && runs <= 10, '--runs must be 1..10.');
    const all = buildStage2Scenarios();
    const selected = args.scenario ? all.filter(s => s.id === args.scenario) : all;
    assert(selected.length, `Unknown scenario: ${args.scenario}. Available: ${all.map(s => s.id).join(', ')}`);

    const results = [];
    for (const sc of selected) {
        const count = sc.repeat ? runs : 1;
        const trials = [];
        for (let r = 1; r <= count; r++) {
            const fx = sc.makeFixture();
            let doc = fx.document;
            let clock = fx.clockMinutes;
            let expeditions = sc.expeditions(fx);
            let history = [];
            let homeObservations = [];
            let priorDepartures = [];
            const trackedIds = Object.keys(fx.controllers);
            const steps = [];

            for (let s = 1; s <= sc.steps; s++) {
                const res = await executeReconciliationInterval({
                    document: doc,
                    clockMinutes: clock,
                    intervalMinutes: 60,
                    foreignExpeditions: expeditions,
                    history,
                    homeObservations,
                    transitContext: fx.transitContext,
                    priorDepartures,
                    trackedIds,
                    hiddenForeignAssetIds: (s === 1 && sc.hiddenForeignOnStep1) ? sc.hiddenForeignOnStep1 : new Set(),
                    domesticNote: sc.domesticNote,
                    savedHomeProposal: (s === 1 && sc.homeProposalOverride) ? sc.homeProposalOverride : null,
                    provider: { async *dispatch(req) { yield* liveDispatcher.dispatch({ ...req, profile }); } },
                    profile,
                    maxRetries: 2,
                });
                steps.push({
                    step: s,
                    ok: res.ok,
                    error: res.error || null,
                    calls: res.telemetry.providerCalls,
                    corrections: res.telemetry.corrections.length,
                    truncations: res.telemetry.truncations.length,
                    wallMs: res.telemetry.phaseMs.total || 0,
                    clashes: res.clashReceipts?.length || 0,
                    clashOutcomes: (res.clashReceipts || []).map(c => c.outcome),
                    departures: res.departures?.length || 0,
                    mandateStatus: res.expeditions?.[0]?.mandateStatus || null,
                    expeditionSummary: res.expeditions?.[0]?.lastSummary || null,
                    homeSummary: res.homeObservation?.summary || null,
                    committedDiff: res.committedDiff || [],
                });
                if (!res.ok) break;
                doc = res.document;
                clock = res.clockMinutes;
                expeditions = res.expeditions;
                priorDepartures = [...priorDepartures, ...res.departures];
                history = [...history, res.historyEntry];
                if (res.homeObservation?.summary) {
                    homeObservations = [...homeObservations, { clockLabel: res.clockLabel, summary: res.homeObservation.summary }];
                }
            }
            trials.push({ run: r, ok: steps.every(x => x.ok), steps });
        }
        results.push({ id: sc.id, ok: trials.every(t => t.ok), trials });
    }

    const output = { ok: results.every(r => r.ok), model, endpoint: base, orProvider: args['or-provider'] || null, results };
    if (args.save) {
        assert(!fs.existsSync(args.save), 'Choose a new artifact path.');
        fs.mkdirSync(path.dirname(args.save), { recursive: true });
        fs.writeFileSync(args.save, JSON.stringify(output, null, 2));
    }
    console.log(JSON.stringify(output, null, 2));
}

await main();
