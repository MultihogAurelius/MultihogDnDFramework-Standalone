#!/usr/bin/env node
/**
 * Unified live prompt harness for World Map & Lorebook Agent spatial prompts.
 *
 * Suites:
 *   - reconciliation: SPATIAL_AGENT + SPATIAL_PROPOSAL against legacy catalogs,
 *     validated through prepareWorldChanges().
 *   - worldbuild: SPATIAL_AGENT commit pass on empty/sparse worlds (and adding
 *     a new site to an initialized world).
 *   - focused: SPATIAL_AGENT + SPATIAL_PROPOSAL focused map requests where
 *     target.brief describes districts that must NOT become T3 records.
 *
 * Examples:
 *   node scripts/test-spatial-prompt.js --dry-run --suite all
 *   node scripts/test-spatial-prompt.js --base-url http://127.0.0.1:8080/v1 \
 *     --model "Qwen4-35B-A3B-Unbound v2.0" --reasoning-effort low --cot
 *   node scripts/test-spatial-prompt.js --suite focused --save results.json
 *   SPATIAL_API_KEY=sk-... node scripts/test-spatial-prompt.js --model gpt-4o-mini --runs 3
 *
 * Offline contract/mock unit tests live in tests/spatial-reconciliation-harness.test.js.
 */

import fs from 'node:fs';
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
        suite: { type: 'string', default: 'all' },
        case: { type: 'string', default: 'all' },
        runs: { type: 'string', default: '1' },
        temperature: { type: 'string' },
        'reasoning-effort': { type: 'string' },
        'max-tokens': { type: 'string' },
        cot: { type: 'boolean', default: false },
        save: { type: 'string' },
        verbose: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
    },
});

const SUITES = ['reconciliation', 'worldbuild', 'focused'];
const HEDGE_RE = /\b(not yet established|unnamed in (?:the )?lore|no wider (?:region|realm)|bounds (?:are )?not|yet to be determined|unspecified in lore|not specified in lore|to be decided|no lore|not defined in lore|left open in lore|unmapped in lore)\b/i;

const COMMIT_SYSTEM = `${SPATIAL_AGENT}
You are the Lorebook Agent. Maintain durable campaign geography and lore.
## FIRST-PARTY TOOL CONTRACT
ACTIVE MEMORY and ARCHIVE INDEX together are the complete entity catalog.
When a LOC record sets parentId, use only its local name in label.
Only LOC records can set parentId. Every LOC record requires tier ("T1", "T2", or "T3"). Omit parentId only for root T1 territories. Never leave a T2 site or T3 locality without a parent: if no T1 territory exists yet, create the missing T1 territory first (provisional: true if unnamed in lore) and point the T2 site's parentId to it via $record:N.
For new records, put lasting identity in record.fields.Overview.
Return JSON only in this exact shape representing your commit call arguments (no markdown, no prose):
{"locations":[{"category":"LOC","label":"...","tier":"T1","provisional":true,"keys":["..."],"fields":{"Overview":"..."}}],"territories":[{"id":"$record:0","radius":12,"unit":"km"}],"sites":[{"id":"$record:1","state":"visited","placement":{"relativeTo":"$record:0","bearing":"E","distance":2,"unit":"km"}}],"routes":[]}`;

const PROPOSE_SYSTEM = `${SPATIAL_AGENT}\n${SPATIAL_PROPOSAL}`;

const CASES = {
    karrow: {
        suite: 'reconciliation',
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
        suite: 'reconciliation',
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
        suite: 'reconciliation',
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
    commit_karrow_ford: {
        suite: 'worldbuild',
        description: 'Empty world commit pass with only current location Karrow Ford and PC background',
        initialized: false,
        catalogIds: [],
        expectNoT3: false,
        minT1OverviewChars: 90,
        system: COMMIT_SYSTEM,
        user: `Current location: Karrow Ford
PC background: Veteran of the Pyre Vigil, raised in the lowland river country. Carries a brass censer-key and patched red leather.
No narrative since last pass.

Private geography:
{"initialized":false,"catalog":[],"territories":[],"sites":[],"routes":[]}

Initialize the missing geography for the party's current location.`,
    },
    commit_ashwick_watch: {
        suite: 'worldbuild',
        description: 'Empty world commit pass for frontier outpost Ashwick Watch',
        initialized: false,
        catalogIds: [],
        expectNoT3: false,
        minT1OverviewChars: 90,
        system: COMMIT_SYSTEM,
        user: `Current location: Ashwick Watch
PC background: Former surveyor from the northern pine borderlands, trained in timber palisades and boundary cairns.
No narrative since last pass.

Private geography:
{"initialized":false,"catalog":[],"territories":[],"sites":[],"routes":[]}

Initialize the missing geography for the party's current location.`,
    },
    commit_bell_crypt: {
        suite: 'worldbuild',
        description: 'Empty world commit pass for ruin site Sunken Bell-Crypt with brief narrative',
        initialized: false,
        catalogIds: [],
        expectNoT3: false,
        minT1OverviewChars: 90,
        system: COMMIT_SYSTEM,
        user: `Current location: Sunken Bell-Crypt
PC background: Travelling relic-broker from the chalk downs.
Recent narrative: Rain hammers the cracked flagstones outside the Sunken Bell-Crypt as you duck under the mossy lintel.

Private geography:
{"initialized":false,"catalog":[],"territories":[],"sites":[],"routes":[]}

Initialize the missing geography for the party's current location.`,
    },
    commit_oakharrow_mill: {
        suite: 'worldbuild',
        description: 'Initialized world commit pass adding Oakharrow Mill inside existing Karrow Vale',
        initialized: true,
        catalogIds: ['LOC:1', 'LOC:2'],
        expectNoT3: false,
        minT1OverviewChars: 80,
        system: COMMIT_SYSTEM,
        user: `Current location: Oakharrow Mill
PC background: Veteran of the Pyre Vigil, raised in the lowland river country.
Recent narrative: You follow the muddy towpath northeast from Karrow Ford until the timber wheel of Oakharrow Mill creaks into view through the river mist.

Private geography:
{"initialized":true,"catalog":[{"id":"LOC:1","label":"Karrow Vale","parentId":null,"tier":"T1","position":{"x":0,"y":0,"radius":14}},{"id":"LOC:2","label":"Karrow Ford","parentId":"LOC:1","tier":"T2","position":{"x":0,"y":0}}],"territories":[{"id":"LOC:1","radius":14,"unit":"km"}],"sites":[{"id":"LOC:2","state":"visited"}],"routes":[]}

Update the missing geography for the party's current location.`,
    },
    propose_karrow_ford_focused: {
        suite: 'focused',
        description: 'Focused map pass for Karrow Ford where target.brief lists eight districts (must not emit T3s)',
        initialized: false,
        catalogIds: [],
        expectNoT3: true,
        minT1OverviewChars: 90,
        system: PROPOSE_SYSTEM,
        user: JSON.stringify({
            target: {
                site: 'Karrow Ford',
                children: [],
                brief: 'Karrow Ford is a palisaded river-crossing and war-tithe town on the Silt road, where Silt Marks are silver-struck, clipped, and weighed by the Reaping Court’s assayers. Establish roughly eight districts or meaningful areas around the crossing: the ford approaches, market and chandler’s row, Reaping Court, Reaping Yard, residential lanes, palisade and road gate, and the road toward the local graves and barrow-row. Keep this geography adaptable rather than fixing a room-by-room plan.\n\nIt is 03:18 PM on Day 1. The traveller wears red field leather and carries no fancy robes. A respectable robe costs about 10–30 SM in chandler’s row. Leave unexplored interiors, outlying graves, and Tier-Nine trade links open.',
            },
            initialized: false,
            catalog: [],
            entries: [],
            history: [
                'You check your pack in Karrow Ford. No robes—only red field leather, a sling, a bone-handled dagger, trail bread, half a cord, and the Third Marshal’s writ. Chandler’s row lies back toward the river.',
            ],
            earlier: { locations: [], territories: [], sites: [] },
        }),
    },
    propose_saltmire_focused: {
        suite: 'focused',
        description: 'Focused map pass for Saltmire Landing where target.brief lists six districts (must not emit T3s)',
        initialized: false,
        catalogIds: [],
        expectNoT3: true,
        minT1OverviewChars: 90,
        system: PROPOSE_SYSTEM,
        user: JSON.stringify({
            target: {
                site: 'Saltmire Landing',
                children: [],
                brief: 'Saltmire Landing is a foggy coastal smuggling village tucked into a grey shingle cove. Build roughly six districts: the tidal wharf, customs shed, salt-boilers’ lane, cliffside stairs, fishermen’s cottages, and the low sea caves exposed at ebb tide. Keep interiors flexible and leave the smuggler leader’s identity unrevealed.',
            },
            initialized: false,
            catalog: [],
            entries: [],
            history: [
                'Salt spray coats your cloak as you step onto the wet cobbles of Saltmire Landing.',
            ],
            earlier: { locations: [], territories: [], sites: [] },
        }),
    },
};

if (args.help) {
    console.log(`Usage: node scripts/test-spatial-prompt.js [options]

Options:
  --base-url <url>          OpenAI-compatible base URL (env: SPATIAL_BASE_URL, OPENAI_BASE_URL)
  --api-key <key>           API key (env: SPATIAL_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY)
  --model <name>            Model ID (env: SPATIAL_MODEL; required unless --dry-run)
  --suite <name>            reconciliation | worldbuild | focused | all (default: all)
  --case <name>             ${Object.keys(CASES).join(' | ')} | all (default: all)
  --runs <n>                Runs per case (default: 1)
  --temperature <n>         Optional sampling temperature
  --reasoning-effort <lvl>  Optional reasoning_effort (e.g. low, medium, high, none)
  --max-tokens <n>          Optional max_tokens (default: 4096 for worldbuild/focused)
  --cot                     Print CoT excerpt on pass and full CoT on failure
  --save <path>             Write full JSON results including reasoning_content
  --verbose                 Print raw parsed JSON for each run
  --dry-run                 Print prompts without calling an LLM
  --help                    Show this help`);
    process.exit(0);
}

function buildMessages(testCase) {
    if (testCase.suite !== 'reconciliation') {
        return [
            { role: 'system', content: testCase.system },
            { role: 'user', content: testCase.user },
        ];
    }
    const catalog = testCase.rows.map(row => ({
        id: row.id,
        label: row.label,
        parentId: row.parentId,
        tier: row.tier,
        hostId: null,
        position: undefined,
    }));
    return [
        { role: 'system', content: PROPOSE_SYSTEM },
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

function extractJson(rawText) {
    const trimmed = String(rawText || '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
    try {
        return JSON.parse(trimmed);
    } catch {
        const start = trimmed.indexOf('{');
        const end = trimmed.lastIndexOf('}');
        if (start === -1 || end === -1 || end < start) return null;
        try {
            return JSON.parse(trimmed.slice(start, end + 1));
        } catch {
            return null;
        }
    }
}

function getOverview(loc) {
    return String(loc?.overview ?? loc?.fields?.Overview ?? '').trim();
}

async function callModel(messages, { baseUrl, apiKey, model, temperature, reasoningEffort, maxTokens }) {
    const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const headers = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const body = {
        model,
        messages,
        ...(temperature !== undefined ? { temperature: Number(temperature) } : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        ...(maxTokens ? { max_tokens: Number(maxTokens) } : {}),
    };
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const raw = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${raw.slice(0, 400)}`);
    const payload = JSON.parse(raw);
    const message = payload.choices?.[0]?.message || {};
    const content = message.content;
    if (typeof content !== 'string' || !content.trim()) {
        throw new Error('Model returned empty content.');
    }
    return {
        content,
        reasoning: typeof message.reasoning_content === 'string' ? message.reasoning_content : '',
    };
}

function evaluateReconciliation(testCase, rawText) {
    const issues = [];
    const warnings = [];
    const draft = extractJson(rawText);
    if (!draft) {
        return { ok: false, issues: ['Invalid JSON.'], warnings, draft: null };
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

    return {
        ok: issues.length === 0,
        issues,
        warnings,
        draft: normalized,
        summary: `createdT1=${createdT1.length}, sites=${prepared.preview.sites.length}, routes=${prepared.preview.routes.length}`,
    };
}

function evaluateWorldbuild(testCase, rawText) {
    const issues = [];
    const warnings = [];
    const parsed = extractJson(rawText);
    if (!parsed || typeof parsed !== 'object') {
        return { ok: false, issues: ['Invalid JSON.'], warnings, draft: null };
    }

    const locations = Array.isArray(parsed.locations) ? parsed.locations : [];
    const territories = Array.isArray(parsed.territories) ? parsed.territories : [];
    const sites = Array.isArray(parsed.sites) ? parsed.sites : [];
    if (!locations.length) issues.push('No locations emitted.');

    const newT1s = locations.filter(l => !l.id && l.tier === 'T1');
    const newT2s = locations.filter(l => !l.id && l.tier === 'T2');
    const newT3s = locations.filter(l => !l.id && l.tier === 'T3');

    if (testCase.expectNoT3 && newT3s.length) {
        issues.push(`Unexpected T3 in focused pass: ${newT3s.map(l => l.label).join(', ')}`);
    }
    if (!testCase.initialized && !newT1s.length) issues.push('Missing T1 territory.');
    if (!newT2s.length) issues.push('Missing T2 site.');

    const allowedCatalog = new Set(testCase.catalogIds || []);
    const isValidRef = ref => typeof ref === 'string' && (/^\$record:\d+$/.test(ref) || allowedCatalog.has(ref));

    for (const loc of locations) {
        if (loc.id) {
            if (!allowedCatalog.has(loc.id)) issues.push(`Hallucinated ID "${loc.id}".`);
            continue;
        }
        if (!String(loc.label || '').trim()) issues.push('Missing label on new location.');
        if (loc.parentId && !isValidRef(loc.parentId)) issues.push(`Invalid parentId "${loc.parentId}" on ${loc.label}.`);
        const ov = getOverview(loc);
        if (!ov) issues.push(`Empty overview on ${loc.label}.`);
        const hedge = ov.match(HEDGE_RE);
        if (hedge) issues.push(`Hedging phrase on ${loc.label}: "${hedge[0]}".`);
        if (loc.tier === 'T1' && ov.length < testCase.minT1OverviewChars) {
            issues.push(`Thin T1 overview on ${loc.label} (${ov.length}ch).`);
        }
        if (loc.tier === 'T2' && ov.length < 60) {
            issues.push(`Thin T2 overview on ${loc.label} (${ov.length}ch).`);
        }
    }

    if (!testCase.initialized) {
        const origins = [...territories, ...sites].filter(item => !item.placement);
        if (origins.length !== 1) issues.push(`Expected exactly 1 origin without placement, got ${origins.length}.`);
    }

    for (const t of newT1s) {
        const idx = locations.indexOf(t);
        const match = territories.find(x => x.id === `$record:${idx}`);
        if (!match || !(Number(match.radius) > 0)) {
            issues.push(`Missing positive territory radius for ${t.label} ($record:${idx}).`);
        }
    }

    const validStates = new Set(['hidden', 'known', 'located', 'visited']);
    for (const s of sites) {
        if (!validStates.has(s.state)) issues.push(`Invalid site state "${s.state}" on ${s.id}.`);
    }

    return {
        ok: issues.length === 0,
        issues,
        warnings,
        draft: parsed,
        summary: `T1=${newT1s.length}, T2=${newT2s.length}, T3=${newT3s.length}, sites=${sites.length}`,
    };
}

async function main() {
    if (args.suite !== 'all' && !SUITES.includes(args.suite)) {
        console.error(`Unknown suite "${args.suite}". Available: ${SUITES.join(', ')}, all`);
        process.exit(1);
    }
    let selected;
    if (args.case !== 'all') {
        if (!CASES[args.case]) {
            console.error(`Unknown case "${args.case}". Available: ${Object.keys(CASES).join(', ')}, all`);
            process.exit(1);
        }
        selected = [args.case];
    } else {
        selected = Object.keys(CASES).filter(name => args.suite === 'all' || CASES[name].suite === args.suite);
    }

    if (args['dry-run']) {
        for (const name of selected) {
            console.log(`=== DRY RUN: ${name} [${CASES[name].suite}] — ${CASES[name].description} ===`);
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

    const saved = [];
    let total = 0;
    let passed = 0;
    for (const name of selected) {
        const testCase = CASES[name];
        const messages = buildMessages(testCase);
        const maxTokens = args['max-tokens'] || (testCase.suite === 'reconciliation' ? undefined : '4096');
        for (let run = 1; run <= runs; run++) {
            total++;
            const label = `[${name} (${testCase.suite}) #${run}/${runs}]`;
            const t0 = Date.now();
            try {
                const { content, reasoning } = await callModel(messages, {
                    baseUrl,
                    apiKey,
                    model,
                    temperature: args.temperature,
                    reasoningEffort: args['reasoning-effort'],
                    maxTokens,
                });
                const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
                const result = testCase.suite === 'reconciliation'
                    ? evaluateReconciliation(testCase, content)
                    : evaluateWorldbuild(testCase, content);
                if (result.ok) {
                    passed++;
                    console.log(`PASS ${label} (${elapsed}s; ${result.summary})`);
                } else {
                    console.log(`FAIL ${label} (${elapsed}s)`);
                    for (const issue of result.issues) console.log(`  - ${issue}`);
                }
                for (const warning of result.warnings) console.log(`  ! ${warning}`);
                if (testCase.suite !== 'reconciliation' && result.draft?.locations) {
                    for (const loc of result.draft.locations) {
                        if (loc.id) continue;
                        const ov = getOverview(loc);
                        console.log(`  ${loc.tier} ${loc.label} (prov=${loc.provisional}, ${ov.length}ch): ${ov}`);
                    }
                }
                if (args.cot && reasoning) {
                    const shown = result.ok ? reasoning.replace(/\s+/g, ' ').slice(0, 280) : reasoning.trim();
                    console.log(`  [${result.ok ? 'CoT excerpt' : 'CoT'}] ${shown}`);
                }
                if (args.verbose && result.draft) console.log(JSON.stringify(result.draft, null, 2));
                saved.push({ name, suite: testCase.suite, run, ok: result.ok, issues: result.issues, warnings: result.warnings, draft: result.draft, reasoning });
            } catch (error) {
                console.log(`FAIL ${label} ${error.message}`);
                saved.push({ name, suite: testCase.suite, run, ok: false, issues: [error.message], warnings: [], draft: null, reasoning: '' });
            }
        }
    }

    if (args.save) {
        fs.writeFileSync(args.save, JSON.stringify(saved, null, 2));
        console.log(`Saved full results (with CoT): ${args.save}`);
    }

    console.log(`\nSummary: ${passed}/${total} passed (${model} @ ${baseUrl})`);
    if (passed < total) process.exit(1);
}

main();
