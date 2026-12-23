#!/usr/bin/env node
/**
 * Live prompt harness for World Map spatial reconciliation.
 * Sends the real SPATIAL_AGENT + SPATIAL_PROPOSAL system prompt to any
 * OpenAI-compatible chat-completions endpoint, normalizes/validates the output
 * through prepareWorldChanges(), and checks real-world tier scale assertions.
 *
 * Examples:
 *   node scripts/test-spatial-prompt.js --dry-run --case karrow
 *   SPATIAL_API_KEY=sk-... node scripts/test-spatial-prompt.js --model gpt-4o-mini --runs 3
 *   SPATIAL_BASE_URL=https://openrouter.ai/api/v1 SPATIAL_API_KEY=... \
 *     node scripts/test-spatial-prompt.js --model google/gemini-2.5-flash --case all --verbose
 *   node scripts/test-spatial-prompt.js --base-url http://127.0.0.1:11434/v1 --model qwen2.5:14b
 */

import path from 'node:path';
import { parseArgs } from 'node:util';
import { SPATIAL_AGENT, SPATIAL_PROPOSAL } from '../public/scripts/multihog/spatial-prompts.js';
import { normalizeLocationTier } from '../src/lorebooks/location-tree.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(path.resolve(import.meta.dirname, '../config.yaml'));
const { prepareWorldChanges } = await import('../src/multihog/world-map.js');

const { values: args } = parseArgs({
    options: {
        'base-url': { type: 'string' },
        'api-key': { type: 'string' },
        model: { type: 'string' },
        case: { type: 'string', default: 'all' },
        runs: { type: 'string', default: '1' },
        temperature: { type: 'string' },
        verbose: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
    },
});

if (args.help) {
    console.log(`Usage: node scripts/test-spatial-prompt.js [options]

Options:
  --base-url <url>     OpenAI-compatible base URL (env: SPATIAL_BASE_URL, OPENAI_BASE_URL)
  --api-key <key>      API key (env: SPATIAL_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY)
  --model <name>       Model ID (env: SPATIAL_MODEL; required unless --dry-run)
  --case <name>        karrow | deep-t3 | mixed-roots | all (default: all)
  --runs <n>           Runs per case (default: 1)
  --temperature <n>    Optional sampling temperature
  --verbose            Print raw parsed JSON for each run
  --dry-run            Print prompts without calling an LLM
  --help               Show this help`);
    process.exit(0);
}

const CASES = {
    karrow: {
        description: 'Legacy Karrow Ford (root town, root warrens, root barrows, subordinate buildings/mound)',
        rows: [
            { id: 'LOC:847', label: 'Karrow Ford', parentId: null, tier: null, provisional: false },
            { id: 'LOC:848', label: 'The Reaping Yard', parentId: 'LOC:847', tier: null, provisional: false },
            { id: 'LOC:849', label: 'Grimlash Warrens', parentId: null, tier: null, provisional: false },
            { id: 'LOC:850', label: 'The Ninefold Barrows', parentId: null, tier: null, provisional: false },
            { id: 'LOC:861', label: 'Ninth Mound', parentId: 'LOC:850', tier: null, provisional: false },
            { id: 'LOC:864', label: 'East Gate', parentId: 'LOC:847', tier: null, provisional: false },
            { id: 'LOC:995', label: 'Reaping Court Tally-Hall', parentId: 'LOC:847', tier: null, provisional: false },
            { id: 'LOC:997', label: 'North-Gate Chapel', parentId: 'LOC:847', tier: null, provisional: false },
        ],
        entries: [
            { id: 'LOC:847', permanent: 'Karrow Ford is a palisaded river town built around the Silt’s only dry crossing for forty leagues, with a stone bridgehead, busy mills and tanneries, and a war-tithe road feeding the front.' },
            { id: 'LOC:848', permanent: 'A walled yard behind Karrow Ford’s tanneries where the Reaping Court sorts and counts the dead.' },
            { id: 'LOC:849', permanent: 'Grimlash Warrens is a goblin burrow-city hollowed through the porous tuff of the Cindermouth Hills.' },
            { id: 'LOC:850', permanent: 'Nine turf-capped burial mounds ring a peat moor east of the Silt; eight are shut and salted, while the ninth stands open.' },
            { id: 'LOC:861', permanent: 'The ninth and deepest burial mound within the Ninefold Barrows.' },
            { id: 'LOC:864', permanent: 'The east gatehouse and barbican of Karrow Ford where the tithe-road meets the Silt crossing.' },
            { id: 'LOC:995', permanent: 'Corvane Aslh’s west-end tally-hall inside Karrow Ford, stacked with tithe-rolls and ledgers.' },
            { id: 'LOC:997', permanent: 'The lime-washed north-gate chapel inside Karrow Ford with a brazier and corpse cold-stalls.' },
        ],
        history: [
            'The party inspected the Reaping Yard, East Gate, Tally-Hall, and North-Gate Chapel inside Karrow Ford, then traveled east along the tithe-road to visit the Ninefold Barrows and descend into the Ninth Mound.',
        ],
        expect: {
            t1: [],
            t2: ['LOC:847', 'LOC:849', 'LOC:850'],
            t3: ['LOC:848', 'LOC:861', 'LOC:864', 'LOC:995', 'LOC:997'],
            minCreatedT1: 1,
        },
    },
    'deep-t3': {
        description: 'Town -> Ward -> Tavern -> Cellar with no T1 ancestor',
        rows: [
            { id: 'LOC:10', label: 'Alderhaven', parentId: null, tier: null, provisional: false },
            { id: 'LOC:11', label: 'Dock Ward', parentId: 'LOC:10', tier: null, provisional: false },
            { id: 'LOC:12', label: 'The Rusty Anchor', parentId: 'LOC:11', tier: null, provisional: false },
            { id: 'LOC:13', label: 'Smuggler Cellar', parentId: 'LOC:12', tier: null, provisional: false },
        ],
        entries: [
            { id: 'LOC:10', permanent: 'Alderhaven is a walled fishing town on the foggy Alder Coast.' },
            { id: 'LOC:11', permanent: 'The salt-stained waterfront district of Alderhaven.' },
            { id: 'LOC:12', permanent: 'A low-beamed dockside tavern in Dock Ward.' },
            { id: 'LOC:13', permanent: 'A damp hidden cellar beneath The Rusty Anchor.' },
        ],
        history: ['The party drank at The Rusty Anchor in Dock Ward before slipping into the Smuggler Cellar.'],
        expect: {
            t1: [],
            t2: ['LOC:10'],
            t3: ['LOC:11', 'LOC:12', 'LOC:13'],
            minCreatedT1: 1,
        },
    },
    'mixed-roots': {
        description: 'One real T1 region alongside an orphan fortress and an orphan village',
        rows: [
            { id: 'LOC:20', label: 'Ashen March', parentId: null, tier: null, provisional: false },
            { id: 'LOC:21', label: 'Ironwatch Keep', parentId: 'LOC:20', tier: null, provisional: false },
            { id: 'LOC:22', label: 'Watchtower Chapel', parentId: 'LOC:21', tier: null, provisional: false },
            { id: 'LOC:23', label: 'Brambleford', parentId: null, tier: null, provisional: false },
        ],
        entries: [
            { id: 'LOC:20', permanent: 'The Ashen March is a wide border province of volcanic ridges, pine woods, and scattered forts.' },
            { id: 'LOC:21', permanent: 'A stone border fortress standing on a ridge in the Ashen March.' },
            { id: 'LOC:22', permanent: 'A small stone chapel inside Ironwatch Keep.' },
            { id: 'LOC:23', permanent: 'A quiet farming village half a day south of the Ashen March along the river road.' },
        ],
        history: ['The party left Brambleford and reached Ironwatch Keep, praying briefly in the Watchtower Chapel.'],
        expect: {
            t1: ['LOC:20'],
            t2: ['LOC:21', 'LOC:23'],
            t3: ['LOC:22'],
            minCreatedT1: 0,
        },
    },
};

function buildMessages(testCase) {
    const catalog = testCase.rows.map(row => ({
        id: row.id,
        label: row.label,
        parentId: row.parentId,
        tier: row.tier,
        hostId: null,
        position: undefined,
    }));
    return [
        { role: 'system', content: `${SPATIAL_AGENT}\n${SPATIAL_PROPOSAL}` },
        {
            role: 'user',
            content: JSON.stringify({
                target: null,
                pending: null,
                initialized: false,
                catalog,
                entries: testCase.entries,
                history: testCase.history,
                earlier: { locations: [], sites: [] },
            }, null, 2),
        },
    ];
}

async function callModel(messages, { baseUrl, apiKey, model, temperature }) {
    const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const headers = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const body = {
        model,
        messages,
        ...(temperature !== undefined ? { temperature: Number(temperature) } : {}),
    };
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const raw = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${raw.slice(0, 400)}`);
    const payload = JSON.parse(raw);
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
        throw new Error('Model returned empty content.');
    }
    return content;
}

function evaluateDraft(testCase, rawText) {
    const issues = [];
    const warnings = [];
    let draft;
    try {
        draft = JSON.parse(rawText.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
    } catch (error) {
        return { ok: false, issues: [`Invalid JSON: ${error.message}`], warnings, draft: null };
    }

    const numericTiers = (draft.locations || []).filter(row => typeof row?.tier === 'number');
    if (numericTiers.length) {
        warnings.push(`Model used numeric tier on ${numericTiers.length} location(s) (normalized to string T1-T3).`);
    }
    for (const key of ['locations', 'sites', 'routes', 'evidence', 'inferences', 'conflicts']) {
        if (draft[key] !== undefined && !Array.isArray(draft[key])) {
            issues.push(`Expected array for "${key}".`);
        }
    }
    if (issues.length) return { ok: false, issues, warnings, draft };

    const normalized = structuredClone(draft);
    for (const item of normalized.locations || []) {
        if (item && Object.hasOwn(item, 'tier')) item.tier = normalizeLocationTier(item.tier);
    }

    let prepared;
    try {
        prepared = prepareWorldChanges({ rows: testCase.rows, world: null }, normalized, 'Campaign Lore', true);
    } catch (error) {
        issues.push(`prepareWorldChanges failed: ${error.message}`);
        return { ok: false, issues, warnings, draft: normalized };
    }

    const byId = new Map(prepared.preview.locations.map(row => [row.id, row]));
    for (const id of testCase.expect.t1) {
        if (byId.get(id)?.tier !== 'T1') issues.push(`${id} expected T1, got ${byId.get(id)?.tier}.`);
    }
    for (const id of testCase.expect.t2) {
        if (byId.get(id)?.tier !== 'T2') issues.push(`${id} expected T2, got ${byId.get(id)?.tier}.`);
    }
    for (const id of testCase.expect.t3) {
        if (byId.get(id)?.tier !== 'T3') issues.push(`${id} expected T3, got ${byId.get(id)?.tier}.`);
    }
    const createdT1 = prepared.operations.filter(op => op.op === 'create' && op.extensions?.locationTier === 'T1');
    if (createdT1.length < testCase.expect.minCreatedT1) {
        issues.push(`Expected at least ${testCase.expect.minCreatedT1} backfilled T1 territory(ies), got ${createdT1.length}.`);
    }

    return { ok: issues.length === 0, issues, warnings, draft: normalized, createdT1Count: createdT1.length, siteCount: prepared.preview.sites.length, routeCount: prepared.preview.routes.length };
}

async function main() {
    const selected = args.case === 'all' ? Object.keys(CASES) : [args.case];
    for (const name of selected) {
        if (!CASES[name]) {
            console.error(`Unknown case "${name}". Available: ${Object.keys(CASES).join(', ')}, all`);
            process.exit(1);
        }
    }

    if (args['dry-run']) {
        for (const name of selected) {
            console.log(`=== DRY RUN: ${name} — ${CASES[name].description} ===`);
            console.log(JSON.stringify(buildMessages(CASES[name]), null, 2));
        }
        return;
    }

    const baseUrl = args['base-url'] || process.env.SPATIAL_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
    const apiKey = args['api-key'] || process.env.SPATIAL_API_KEY || process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || process.env.GEMINI_API_KEY || '';
    const model = args.model || process.env.SPATIAL_MODEL;
    const runs = Math.max(1, Number.parseInt(args.runs, 10) || 1);

    if (!model) {
        console.error('Missing --model (or SPATIAL_MODEL). Use --dry-run to inspect prompts without calling an LLM.');
        process.exit(1);
    }

    let total = 0;
    let passed = 0;
    for (const name of selected) {
        const testCase = CASES[name];
        const messages = buildMessages(testCase);
        for (let run = 1; run <= runs; run++) {
            total++;
            const label = `[${name} #${run}/${runs}]`;
            try {
                const raw = await callModel(messages, { baseUrl, apiKey, model, temperature: args.temperature });
                const result = evaluateDraft(testCase, raw);
                if (result.ok) {
                    passed++;
                    console.log(`PASS ${label} (createdT1=${result.createdT1Count}, sites=${result.siteCount}, routes=${result.routeCount})`);
                } else {
                    console.log(`FAIL ${label}`);
                    for (const issue of result.issues) console.log(`  - ${issue}`);
                }
                for (const warning of result.warnings) console.log(`  ! ${warning}`);
                if (args.verbose && result.draft) console.log(JSON.stringify(result.draft, null, 2));
            } catch (error) {
                console.log(`FAIL ${label} ${error.message}`);
            }
        }
    }

    console.log(`\nSummary: ${passed}/${total} passed (${model} @ ${baseUrl})`);
    if (passed < total) process.exit(1);
}

main();
