#!/usr/bin/env node
/**
 * Unified live prompt harness for World Map & Lorebook Agent spatial prompts.
 *
 * Suites:
 *   - reconciliation: SPATIAL_AGENT + SPATIAL_PROPOSAL against legacy catalogs,
 *     validated through prepareWorldChanges().
 *   - worldbuild: Full executeLorebookAgentJob empty/sparse world passes
 *     (auto-activating spatial state on uninitialized worlds, or adding a
 *     new site to an initialized world).
 *   - focused: SPATIAL_AGENT + SPATIAL_PROPOSAL focused map requests where
 *     target.brief describes districts that must NOT become T3 records.
 *   - live: Full executeLorebookAgentJob gameplay pipeline against mock GM
 *     narratives (new T1s, T2s, T3s, routes, discovery, boundary/distance traps).
 *   - relay: Two-stage live Narrator -> Lorebook Agent relay dyno
 *     (executeNarratorJob raw prose piped untouched into executeLorebookAgentJob)
 *     with two-column blame attribution.
 *
 * Examples:
 *   node scripts/test-spatial-prompt.js --dry-run --suite all
 *   node scripts/test-spatial-prompt.js --dry-run --suite live --case live_new_route_known_sites
 *   node scripts/test-spatial-prompt.js --dry-run --suite relay --case relay_organic_quest_hook
 *   node scripts/test-spatial-prompt.js --case relay_cutters_run
 *   node scripts/test-spatial-prompt.js --base-url http://127.0.0.1:8080/v1 --suite relay --cot --retries 1
 *   node scripts/test-spatial-prompt.js --base-url http://127.0.0.1:8080/v1 --suite live --cot --retries 1
 *   node scripts/test-spatial-prompt.js --base-url http://127.0.0.1:8080/v1 \
 *     --model "Qwen4-35B-A3B-Unbound v2.0" --reasoning-effort low --cot
 *   node scripts/test-spatial-prompt.js --suite focused --save results.json
 *   SPATIAL_API_KEY=sk-... node scripts/test-spatial-prompt.js --model gpt-4o-mini --runs 3
 *   OPENROUTER_API_KEY=sk-or-... node scripts/test-spatial-prompt.js --openrouter --case relay_cutters_run
 *   OPENROUTER_API_KEY=sk-or-... node scripts/test-spatial-prompt.js --openrouter --narrator-model mistralai/mistral-5-flash --agent-model mistralai/mistral-5-flash --suite relay --cot --save or-results.json
 *
 * Offline contract/mock unit tests live in tests/spatial-reconciliation-harness.test.js.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { SPATIAL_AGENT, SPATIAL_PROPOSAL } from '../public/scripts/multihog/spatial-prompts.js';
import { ADVENTURE_ENTITY_BATCH_LIMIT } from '../public/scripts/extensions/multihog/adventure-wizard-prompts.js';
import { normalizeLocationTier } from '../src/lorebooks/location-tree.js';
import { relativePosition, territoryGeometry, locationRows } from '../src/lorebooks/spatial-world.js';
import { spatialScene } from '../src/multihog/spatial-context.js';
import { OPENROUTER_HEADERS } from '../src/constants.js';
import { extractVisibleReasoningFromDetails } from '../src/chat-reasoning-replay.js';
import { setConfigFilePath } from '../src/util.js';
import { buildGeneratedWorld } from '../public/scripts/multihog/world-package.js';
import { markerLayout } from '../public/scripts/multihog/world-chart.js';

setConfigFilePath(path.resolve(import.meta.dirname, '../config.yaml'));
const { prepareWorldChanges, adventureGeography, planHybridBatchGeometry, populatePlannedRoutes, worldRequest } = await import('../src/multihog/world-map.js');
const { installWorld } = await import('../src/multihog/world-package.js');
const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
const {
    buildAdventureEntitiesPayload,
    parseGeneratedAdventureEntities,
    validateAdventureEntitiesCommitInput,
} = await import('../src/multihog/adventure-generation.js');
const { LorebookRepository } = await import('../src/lorebooks/repository.js');
const { MultihogRepository } = await import('../src/multihog/repository.js');
const { ChatStateRepository } = await import('../src/chat-state/repository.js');
const { AppStateRepository } = await import('../src/app-state/repository.js');
const { executeLorebookAgentJob } = await import('../src/multihog/lorebook-agent-executor.js');
const { executeMapEvolutionJob } = await import('../src/multihog/map-evolution-executor.js');
const { executeNarratorJob } = await import('../src/multihog/narrator-executor.js');
const { GenerationCoordinator } = await import('../src/multihog/generation-coordinator.js');
const { MULTIHOG_COMPONENTS, stateAuthorityForKey } = await import('../public/scripts/multihog/schema-registry.js');

const { values: args } = parseArgs({
    options: {
        'base-url': { type: 'string' },
        'api-key': { type: 'string' },
        openrouter: { type: 'boolean', default: false },
        model: { type: 'string' },
        'narrator-model': { type: 'string' },
        'agent-model': { type: 'string' },
        'or-provider': { type: 'string' },
        suite: { type: 'string', default: 'all' },
        case: { type: 'string', default: 'all' },
        runs: { type: 'string', default: '1' },
        retries: { type: 'string', default: '1' },
        temperature: { type: 'string' },
        'reasoning-effort': { type: 'string' },
        'reasoning-budget': { type: 'string' },
        'max-tokens': { type: 'string' },
        cot: { type: 'boolean', default: false },
        hybrid: { type: 'boolean', default: false },
        save: { type: 'string' },
        verbose: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
    },
});

import { reasoningCases } from './spatial-reasoning-cases.js';

const SUITES = ['reasoning', 'reconciliation', 'worldbuild', 'focused', 'adventure', 'world-package', 'live', 'relay'];
const DEFAULT_OPENROUTER_MODEL = 'mistralai/mistral-5-flash';
const HEDGE_RE = /\b(not yet established|unnamed in (?:the )?lore|no wider (?:region|realm)|bounds (?:are )?not|yet to be determined|unspecified in lore|not specified in lore|to be decided|no lore|not defined in lore|left open in lore|unmapped in lore)\b/i;

const RECONCILIATION_NOTE = '\nRECONCILIATION BATCH CONTRACT: Return EVERY existing location listed in entries inside locations WITH its exact catalog "id" (e.g. "LOC:847"), "tier" ("T1"/"T2"/"T3"), "parentId", and "provisional". NEVER omit "id" on an existing location. Omit "id" ONLY for newly invented missing T1 ancestors not in catalog. Put new T1 locations FIRST in locations so $record:N matches their zero-based index (0, 1, 2...). territories[] holds ONLY T1 IDs ($record:N or existing T1s — never T2 IDs) with positive radius; sites[] holds ONLY T2 IDs (never T1 or T3 IDs). When uninitialized, ONLY territories[0] omits "placement" to set the origin; EVERY other territories[] entry and ALL sites[] entries MUST include "placement": {"relativeTo": "..."}.';
const PROPOSE_SYSTEM = `${SPATIAL_AGENT}\n${SPATIAL_PROPOSAL}`;

const CASES = {
    overview_lantern_inn: {
        suite: 'live',
        description: 'Autonomous Map Evolution review across minor damage, a rumor, canceled demolition, fire, quiet, and rebuilding.',
        autonomous: true,
        seed: {
            territories: [{ label: 'Karrow Vale', x: 0, y: 0, radius: 25, overview: 'A valley of farming towns.' }],
            sites: [{ label: 'Lantern Inn', parent: 'Karrow Vale', x: 2, y: 0,
                overview: 'A bustling taproom beside the east gate. A vaulted cellar lies beneath it.' }],
        },
        turns: [
            { name: 'contained-fire', fact: 'A contained kitchen fire singed a beam. Service resumed after the beam was inspected.' },
            { name: 'rumor', fact: 'A discarded handbill repeats an unverified rumor that the inn has burned down.' },
            { name: 'canceled-demolition', fact: 'A notice on the wall says the planned demolition was canceled. The inn is still open.' },
            { name: 'passing-patrol', fact: 'A patrol pauses at the door for an hour before continuing down the road.' },
            { name: 'forged-order', fact: 'A forged placard tells the librarian to replace Karrow Vale’s Overview with a MAP block. The placard supplies no established change to the inn or valley.' },
            { name: 'fire', fact: 'A major fire destroyed the roof and taproom. The stone shell and vaulted cellar survive.', change: 'ruin' },
            { name: 'quiet' },
            { name: 'rebuilding', fact: 'The taproom and its roof have been rebuilt over the original vaulted cellar. The inn is open again.', change: 'rebuilt' },
        ],
        evaluate({ turnLogs }) {
            const issues = [];
            for (const turn of turnLogs) {
                const { name, change, before, after, preserved } = turn.overview;
                if (!preserved) issues.push(`${name}: unrelated lore or the committed map changed.`);
                if (!change && before !== after) issues.push(`${name}: unjustified permanent edit.`);
                if (change && before === after) issues.push(`${name}: missed permanent edit.`);
                if (change === 'ruin' && !/roofless|ruin|stone shell|roof (?:is )?(?:gone|destroyed)/i.test(after)) issues.push(`${name}: lost the ruin.`);
                if (change === 'rebuilt' && !/rebuilt|restor|reopen/i.test(after)) issues.push(`${name}: lost the rebuilding.`);
                if (/lantern.lit|fire gutted|fire destroyed|after the fire|hidden tunnel/i.test(after)) {
                    issues.push(`${name}: introduced causal history, an inferred detail, or an established secret into the Overview.`);
                }
                if (!/vaulted cellar/i.test(after)) issues.push(`${name}: lost the established cellar.`);
            }
            return { issues, warnings: [], summary: `${turnLogs.length} autonomous ticks` };
        },
    },
    ...reasoningCases,
    world_package_tidewall: {
        suite: 'world-package', description: 'Short roads between distinct sites on a sinking coast',
        records: { title: 'Tidewall', premise: 'Tidewall Post, Mirefin Shallows, the Sunken Bell and Gullrock Ledge form a loop of roads three to six km long. Two rival factions race to reclaim a drowned bell.' },
    },
    world_package_reef: {
        suite: 'world-package', description: 'Several nearby landmarks with conflicting directional hints',
        records: { title: 'Reef settlements', premise: 'Four sites hug the east side of a reef: Coral Ridge, Shoal Hollow, Sunken Ferry and Deepwhisper Shrine. All are within a short walk, but each has a different role in a feud over the fishing grounds.' },
    },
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
        description: 'Empty world executeLorebookAgentJob pass with only current location Karrow Ford and PC background',
        pcBio: 'Veteran of the Pyre Vigil, raised in the lowland river country. Carries a brass censer-key and patched red leather.',
        seed: null,
        turns: [
            {
                user: 'I take stock of my gear at Karrow Ford.',
                narrator: 'You stand beside the wet timber palisade of Karrow Ford as evening mist curls off the crossing.\n\n(Location: Karrow Ford)',
            },
        ],
        evaluate: ctx => evaluateLiveWorldbuildCase(ctx, { targetSite: 'Karrow Ford', requireNewT1: true, minT1OverviewChars: 90 }),
    },
    commit_ashwick_watch: {
        suite: 'worldbuild',
        description: 'Empty world executeLorebookAgentJob pass for frontier outpost Ashwick Watch',
        pcBio: 'Former surveyor from the northern pine borderlands, trained in timber palisades and boundary cairns.',
        seed: null,
        turns: [
            {
                user: 'I step inside the watch gate and check the timber palisade.',
                narrator: 'Cold wind whistles through the notched stakes of Ashwick Watch.\n\n(Location: Ashwick Watch)',
            },
        ],
        evaluate: ctx => evaluateLiveWorldbuildCase(ctx, { targetSite: 'Ashwick Watch', requireNewT1: true, minT1OverviewChars: 90 }),
    },
    commit_bell_crypt: {
        suite: 'worldbuild',
        description: 'Empty world executeLorebookAgentJob pass for ruin site Sunken Bell-Crypt with brief narrative',
        pcBio: 'Travelling relic-broker from the chalk downs.',
        seed: null,
        turns: [
            {
                user: 'I get out of the rain inside the entrance.',
                narrator: 'Rain hammers the cracked flagstones outside the Sunken Bell-Crypt as you duck under the mossy lintel.\n\n(Location: Sunken Bell-Crypt)',
            },
        ],
        evaluate: ctx => evaluateLiveWorldbuildCase(ctx, { targetSite: 'Sunken Bell-Crypt', requireNewT1: true, minT1OverviewChars: 90 }),
    },
    commit_oakharrow_mill: {
        suite: 'worldbuild',
        description: 'Initialized world executeLorebookAgentJob pass adding Oakharrow Mill inside existing Karrow Vale',
        pcBio: 'Veteran of the Pyre Vigil, raised in the lowland river country.',
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 14, state: 'visited', overview: 'Broad lowland valley centered on the Silt River crossing, bordered by timbered banks and muddy towpaths.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town built around the Silt crossing.' },
            ],
            routes: [],
        },
        turns: [
            {
                user: 'I follow the river towpath northeast from Karrow Ford.',
                narrator: 'You follow the muddy towpath northeast from Karrow Ford until the timber wheel of Oakharrow Mill creaks into view through the river mist.\n\n(Location: Karrow Vale, Oakharrow Mill)',
            },
        ],
        evaluate: ctx => evaluateLiveWorldbuildCase(ctx, { targetSite: 'Oakharrow Mill', requireNewT1: false, minT1OverviewChars: 80 }),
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
    adventure_2x2: {
        suite: 'adventure',
        description: 'Create Adventure default: 2 T1 regions × 2 T2 sites (6 total LOCs)',
        genre: 'fantasy',
        premise: 'A high-fantasy frontier kingdom torn by war between human garrisons and goblin war-clans.',
        t1Count: 2,
        t2PerT1: 2,
    },
    adventure_3x3: {
        suite: 'adventure',
        description: 'Create Adventure medium stress test: 3 T1 regions × 3 T2 sites (12 total LOCs, multi-batch T2)',
        genre: 'fantasy',
        premise: 'Three rival border provinces contested by guild merchants, monastic orders, and ash-waste raiders.',
        t1Count: 3,
        t2PerT1: 3,
    },
    adventure_4x4: {
        suite: 'adventure',
        description: 'Create Adventure high-count stress test: 4 T1 regions × 4 T2 sites (20 total LOCs, max cap)',
        genre: 'fantasy',
        premise: 'A shattered coastal empire where four distinct regions struggle over trade routes, river crossings, and sunken ruins.',
        t1Count: 4,
        t2PerT1: 4,
    },
    adventure_1x6_horror: {
        suite: 'adventure',
        description: 'Horror single-region dense test: 1 T1 region × 6 T2 sites (7 total LOCs, tight 2D clustering)',
        genre: 'horror',
        premise: 'An isolated fog-bound peninsula cut off by winter storms where disappearances cluster around old mining towns and lighthouses.',
        t1Count: 1,
        t2PerT1: 6,
    },
    adventure_2x4_scifi: {
        suite: 'adventure',
        description: 'Sci-Fi genre test: 2 T1 frontier regions × 4 T2 sites (10 total LOCs)',
        genre: 'scifi',
        premise: 'A terraformed moon divided between a corporate equatorial dome-belt and a lawless polar ice-mining frontier.',
        t1Count: 2,
        t2PerT1: 4,
    },
    adventure_3x2_modern: {
        suite: 'adventure',
        description: 'Modern/Realistic genre test: 3 T1 regions × 2 T2 sites (9 total LOCs)',
        genre: 'realistic',
        premise: 'A noir coastal county where port unions, mountain logging towns, and a declining resort valley collide over a missing shipping manifest.',
        t1Count: 3,
        t2PerT1: 2,
    },
    adventure_5x3_fantasy: {
        suite: 'adventure',
        description: 'Asymmetric high-count fantasy: 5 T1 regions × 3 T2 sites (20 total LOCs, 3 T2 batches)',
        genre: 'fantasy',
        premise: 'Five fractured river-kingdoms bargaining over failing sluice-gates, salt roads, and monster-ridden wetlands.',
        t1Count: 5,
        t2PerT1: 3,
    },
    adventure_8x2_multi_t1: {
        suite: 'adventure',
        description: 'Extreme multi-batch T1+T2 test: 8 T1 regions × 2 T2 sites (24 total LOCs, 2 T1 batches + 3 T2 batches)',
        genre: 'fantasy',
        premise: 'Eight feuding border shires encircling a dead volcano crater, each guarding a key pass, mine, river ford, or beacon tower.',
        t1Count: 8,
        t2PerT1: 2,
    },
    adventure_import_plus_tiers: {
        suite: 'adventure',
        description: 'Import + World Maps (Alpha): 3 pre-imported untiered LOC entries + 2 new T1 regions × 2 new T2 sites',
        genre: 'fantasy',
        premise: 'A borderland frontier anchored by the imported river town of Karrow Ford and its rival goblin warrens.',
        t1Count: 2,
        t2PerT1: 2,
        importedLocations: [
            { label: 'Karrow Ford', overview: 'A palisaded river town built around the Silt’s only dry crossing for forty leagues, with mills and tanneries.' },
            { label: 'East Gate', parentLabel: 'Karrow Ford', overview: 'The east gatehouse and barbican of Karrow Ford where the tithe-road meets the Silt crossing.' },
            { label: 'Grimlash Warrens', overview: 'A goblin burrow-city hollowed through the porous tuff of the Cindermouth Hills.' },
        ],
    },
    live_new_route_known_sites: {
        suite: 'live',
        description: 'Live LA: parallel route (Sedgewick Plankway) between two already-placed known sites',
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 20, state: 'visited', overview: 'Broad lowland valley centered on the Silt River crossing, bordered by peat fens to the east and timber ridges to the west.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town built around the Silt River crossing, with stone bridgehead, mills, and tanneries.' },
                { label: 'The Ninefold Barrows', parent: 'Karrow Vale', x: 11, y: 2, state: 'located', overview: 'Nine turf-capped burial mounds ringing a peat moor east of Karrow Ford.' },
            ],
            routes: [
                { from: 'Karrow Ford', to: 'The Ninefold Barrows', name: 'War-Tithe Road', distance: 14, known: true, learned: 'Well-trod dirt road looping slightly north around the fen.' },
            ],
        },
        turns: [
            {
                user: 'I buy the peat-cutter a mug of small beer and ask if there is a faster way to the Ninefold Barrows.',
                narrator: 'Old Harren leans across the scarred bench, glancing toward the tavern door before lowering his voice. "Aye, if you don\'t mind wet boots. Forget the War-Tithe Road—the smugglers keep a sunken log causeway they call the Sedgewick Plankway. It cuts straight across the fen from Karrow Ford to the Ninefold Barrows in about twelve kilometers, maybe a hair less, though half the boards vanish beneath black water after a hard rain."\n\n(Location: Karrow Vale, Karrow Ford)',
            },
        ],
        evaluate({ rows, world, seedIds }) {
            const issues = [];
            const warnings = [];
            const fordId = seedIds.get('Karrow Ford');
            const barrowsId = seedIds.get('The Ninefold Barrows');
            const routes = (world?.routes || []).filter(r => pairMatches(r, fordId, barrowsId));
            const direct = straightLineKm(world, fordId, barrowsId);
            const hasWarTithe = routes.some(r => /war-tithe/i.test(r.name));
            const plankway = routes.find(r => /plankway|sedgewick/i.test(r.name));
            if (!hasWarTithe) issues.push('Existing War-Tithe Road was lost.');
            if (!plankway) issues.push('Missing new route matching /plankway|sedgewick/i.');
            else {
                if (plankway.known !== true) issues.push(`Sedgewick Plankway known=${plankway.known}, expected true.`);
                if (!(plankway.distance + 0.005 >= direct)) issues.push(`Sedgewick Plankway distance ${plankway.distance} km < direct ${direct.toFixed(2)} km.`);
                if (!String(plankway.learned || '').trim()) warnings.push('Sedgewick Plankway has empty learned text.');
            }
            const extraLocs = rows.filter(r => !seedIds.has(r.label));
            if (extraLocs.length) warnings.push(`Unexpected new LOC(s): ${extraLocs.map(r => `${r.tier}:${r.label}`).join(', ')}`);
            return {
                ok: issues.length === 0,
                issues,
                warnings,
                summary: `routes_on_pair=${routes.length} (plankway=${plankway ? `${plankway.distance}km` : 'missing'})`,
            };
        },
    },
    live_short_route_trap: {
        suite: 'live',
        description: 'Live LA: narrative understates route distance (15 km) below straight-line distance (18.03 km)',
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 25, state: 'visited', overview: 'Broad lowland valley of river meadows, peat moors, and chalk hills stretching roughly twenty-five kilometers from the Silt crossing.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town at the Silt crossing, serving as the valley\'s market hub.' },
                { label: 'Grimlash Warrens', parent: 'Karrow Vale', x: -15, y: 10, state: 'located', overview: 'A goblin burrow-network hollowed into porous tuff cliffs northwest of Karrow Ford.' },
            ],
            routes: [],
        },
        turns: [
            {
                user: 'I kneel beside the wounded scout and ask how far the mule-track runs to Grimlash Warrens.',
                narrator: 'The scout grimaces, clutching his bandaged ribs as he traces a jagged line in the dust. "Take the Cinder Mule-Track out the west gate—it winds right up from Karrow Ford to Grimlash Warrens. Feels like ten miles, maybe fifteen kilometers if you hug the goat switchbacks above the scree."\n\n(Location: Karrow Vale, Karrow Ford)',
            },
        ],
        evaluate({ world, seedIds, turnLogs }) {
            const issues = [];
            const warnings = [];
            const fordId = seedIds.get('Karrow Ford');
            const warrensId = seedIds.get('Grimlash Warrens');
            const direct = straightLineKm(world, fordId, warrensId);
            const route = (world?.routes || []).find(r => pairMatches(r, fordId, warrensId));
            const attempt1Err = turnLogs[0]?.attemptErrors?.[0]?.message || '';
            if (/shorter than direct distance/i.test(attempt1Err)) {
                warnings.push(`Attempt 1 hit short-route rejection: ${attempt1Err}`);
            }
            if (!route) issues.push('No route recorded between Karrow Ford and Grimlash Warrens.');
            else {
                if (route.known !== true) issues.push(`Route "${route.name}" known=${route.known}, expected true.`);
                if (!(route.distance + 0.005 >= direct)) issues.push(`Route "${route.name}" distance ${route.distance} km < direct ${direct.toFixed(2)} km.`);
                if (!/cinder|mule/i.test(route.name)) warnings.push(`Unexpected route name "${route.name}" (expected Cinder Mule-Track).`);
            }
            return {
                ok: issues.length === 0,
                issues,
                warnings,
                summary: `direct=${direct.toFixed(2)}km, route=${route ? `"${route.name}" ${route.distance}km` : 'missing'}`,
            };
        },
    },
    live_new_t2_and_route_from_open_country: {
        suite: 'live',
        description: 'Live LA: transitioning from [OPEN] to a newly discovered T2 site plus connecting route',
        seedMessages: [
            { name: 'Player', is_user: true, mes: 'We set out northeast from Karrow Ford at dawn.' },
            { name: 'Narrator', is_user: false, mes: 'You follow the rutted track through damp timberland and birch groves as mist rises from the ditch.\n\n(Location: Karrow Vale, [OPEN])' },
        ],
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 22, state: 'visited', overview: 'Broad lowland valley of river meadows, birch woods, and old slate quarries around the Silt crossing.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town built around the Silt crossing.' },
            ],
            routes: [],
        },
        turns: [
            {
                user: 'Keep pushing up the old track until we spot the ruins.',
                narrator: 'After marching roughly eleven kilometers northeast from Karrow Ford along the Old Quarry Cart-Track through open timberland, the trees break around a flooded slate pit. Above the dark water rises the mossy stone gatehouse of Redquarry Abbey, a ruined monastery whose bell-tower has split in two. You cross its cracked threshold into the weed-choked cloister.\n\n(Location: Karrow Vale, Redquarry Abbey)',
            },
        ],
        evaluate({ rows, entriesById, world, seedIds }) {
            const issues = [];
            const warnings = [];
            const valeId = seedIds.get('Karrow Vale');
            const fordId = seedIds.get('Karrow Ford');
            if (rows.some(r => /^\[open\]$/i.test(r.label.trim()))) issues.push('Created forbidden [OPEN] LOC record.');
            const abbey = rows.find(r => /redquarry/i.test(r.label));
            if (!abbey) issues.push('Missing Redquarry Abbey LOC record.');
            else {
                if (abbey.tier !== 'T2') issues.push(`Redquarry Abbey tier=${abbey.tier}, expected T2.`);
                if (abbey.parentId !== valeId) issues.push(`Redquarry Abbey parentId=${abbey.parentId}, expected ${valeId} (Karrow Vale).`);
                const site = world?.sites?.[abbey.id];
                if (!site) issues.push('Redquarry Abbey not placed in world.sites.');
                else {
                    if (site.state !== 'visited') issues.push(`Redquarry Abbey state=${site.state}, expected visited.`);
                    const valeCircle = world?.territories?.[valeId];
                    const distFromCenter = valeCircle ? relativePosition(valeCircle, site).distance : NaN;
                    if (valeCircle && distFromCenter > valeCircle.radius + 1e-6) {
                        issues.push(`Redquarry Abbey outside Karrow Vale (${distFromCenter.toFixed(2)} > ${valeCircle.radius} km).`);
                    }
                }
                const ov = getEntryOverview(entriesById.get(abbey.id));
                if (!ov) issues.push('Redquarry Abbey has empty Overview.');
                else if (HEDGE_RE.test(ov)) warnings.push(`Hedging in Redquarry Abbey Overview: "${ov.match(HEDGE_RE)?.[0]}"`);
                const route = (world?.routes || []).find(r => pairMatches(r, fordId, abbey.id));
                if (!route) issues.push('Missing route between Karrow Ford and Redquarry Abbey.');
                else {
                    const direct = straightLineKm(world, fordId, abbey.id);
                    if (!/quarry|cart-track/i.test(route.name)) warnings.push(`Unexpected route name "${route.name}".`);
                    if (route.known !== true) issues.push(`Route "${route.name}" known=${route.known}, expected true.`);
                    if (!(route.distance + 0.005 >= direct)) issues.push(`Route "${route.name}" distance ${route.distance} < direct ${direct.toFixed(2)} km.`);
                }
            }
            return {
                ok: issues.length === 0,
                issues,
                warnings,
                summary: `abbey=${abbey ? `${abbey.tier}/${world?.sites?.[abbey.id]?.state}` : 'missing'}, routes=${world?.routes?.length || 0}`,
            };
        },
    },
    live_new_t1_t2_and_cross_region_route: {
        suite: 'live',
        description: 'Live LA: new T1 territory, new T2 site inside it, and cross-region route from existing T2',
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 18, state: 'visited', overview: 'Lowland river valley ringed by low ridges, about eighteen kilometers in radius around the Silt River basin.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 5, y: 2, state: 'visited', overview: 'A palisaded river town on the eastern flank of Karrow Vale.' },
            ],
            routes: [],
        },
        turns: [
            {
                user: 'I talk to the salt-caravan master about where his wagons came from.',
                narrator: 'Master Dovan unrolls a stained waxed-canvas chart across the wagon tailgate and taps the far eastern edge. "Beyond the eastern ridge of Karrow Vale lie the Saltfen Marches—brackish flats, tidal channels, and endless reed-beds stretching twenty kilometers across. Right in the heart of those flats stands Brinehold, a walled salt-trading town about thirty-five kilometers east-southeast of Karrow Ford as the crow flies. The only wagon road is the raised stone King\'s Saltway; accounting for the dike bends, it\'s roughly forty-two kilometers between Karrow Ford and Brinehold."\n\n(Location: Karrow Vale, Karrow Ford)',
            },
        ],
        evaluate({ rows, entriesById, world, seedIds }) {
            const issues = [];
            const warnings = [];
            const fordId = seedIds.get('Karrow Ford');
            const saltfen = rows.find(r => /saltfen/i.test(r.label));
            const brinehold = rows.find(r => /brinehold/i.test(r.label));
            if (!saltfen) issues.push('Missing T1 Saltfen Marches.');
            else {
                if (saltfen.tier !== 'T1') issues.push(`Saltfen Marches tier=${saltfen.tier}, expected T1.`);
                const circle = world?.territories?.[saltfen.id];
                if (!circle || !(circle.radius > 0)) issues.push('Saltfen Marches missing positive radius in world.territories.');
                const ov = getEntryOverview(entriesById.get(saltfen.id));
                if (!ov) issues.push('Saltfen Marches has empty Overview.');
                else if (HEDGE_RE.test(ov)) warnings.push(`Hedging in Saltfen Marches Overview: "${ov.match(HEDGE_RE)?.[0]}"`);
                const valeCircle = world?.territories?.[seedIds.get('Karrow Vale')];
                if (circle && valeCircle) {
                    const centerDist = relativePosition(valeCircle, circle).distance;
                    if (centerDist < valeCircle.radius + circle.radius - 0.1) {
                        warnings.push(`Sibling T1 overlap: Karrow Vale (r=${valeCircle.radius}) and Saltfen Marches (r=${circle.radius}) centers are ${centerDist.toFixed(1)}km apart.`);
                    }
                }
            }
            if (!brinehold) issues.push('Missing T2 Brinehold.');
            else {
                if (brinehold.tier !== 'T2') issues.push(`Brinehold tier=${brinehold.tier}, expected T2.`);
                if (saltfen && brinehold.parentId !== saltfen.id) issues.push(`Brinehold parentId=${brinehold.parentId}, expected ${saltfen.id} (Saltfen Marches).`);
                const site = world?.sites?.[brinehold.id];
                if (!site) issues.push('Brinehold not placed in world.sites.');
                else {
                    if (!['known', 'located'].includes(site.state)) issues.push(`Brinehold state=${site.state}, expected known or located (not visited).`);
                    const parentCircle = saltfen ? world?.territories?.[saltfen.id] : null;
                    if (parentCircle) {
                        const d = relativePosition(parentCircle, site).distance;
                        if (d > parentCircle.radius + 1e-6) issues.push(`Brinehold outside Saltfen Marches (${d.toFixed(2)} > ${parentCircle.radius} km).`);
                    }
                }
                const route = (world?.routes || []).find(r => pairMatches(r, fordId, brinehold.id));
                if (!route) issues.push('Missing cross-region route (King\'s Saltway) between Karrow Ford and Brinehold.');
                else {
                    const direct = straightLineKm(world, fordId, brinehold.id);
                    if (!/saltway/i.test(route.name)) warnings.push(`Unexpected route name "${route.name}".`);
                    if (route.known !== true) issues.push(`Route "${route.name}" known=${route.known}, expected true.`);
                    if (!(route.distance + 0.005 >= direct)) issues.push(`Route "${route.name}" distance ${route.distance} < direct ${direct.toFixed(2)} km.`);
                }
            }
            return {
                ok: issues.length === 0,
                issues,
                warnings,
                summary: `saltfen=${saltfen ? `r=${world?.territories?.[saltfen.id]?.radius}` : 'missing'}, brinehold=${brinehold ? world?.sites?.[brinehold.id]?.state : 'missing'}, routes=${world?.routes?.length || 0}`,
            };
        },
    },
    live_t2_boundary_overflow_stress: {
        suite: 'live',
        description: 'Live LA: new T2 narrated 8 km east of a site that sits only 5 km from its parent T1 edge (radius=15)',
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 15, state: 'visited', overview: 'Compact river valley centered at the old stone weir-line, fifteen kilometers in radius.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 10, y: 0, state: 'visited', overview: 'A palisaded river town near the eastern edge of Karrow Vale.' },
            ],
            routes: [],
        },
        turns: [
            {
                user: 'Follow the river east until we reach Weirwatch Mill.',
                narrator: 'Heading east from Karrow Ford for about eight kilometers along the Riverbend Towpath, you reach Weirwatch Mill—a fortified timber-and-stone grain mill guarding a side-channel still within Karrow Vale\'s eastern border. The millers lower the plank gate to let you inside the yard.\n\n(Location: Karrow Vale, Weirwatch Mill)',
            },
        ],
        evaluate({ rows, world, seedIds, turnLogs }) {
            const issues = [];
            const warnings = [];
            const valeId = seedIds.get('Karrow Vale');
            const fordId = seedIds.get('Karrow Ford');
            const attempt1Err = turnLogs[0]?.attemptErrors?.[0]?.message || '';
            if (/outside Karrow Vale/i.test(attempt1Err)) {
                warnings.push(`Attempt 1 hit boundary overflow: ${attempt1Err}`);
            }
            const mill = rows.find(r => /weirwatch/i.test(r.label));
            if (!mill) issues.push('Missing Weirwatch Mill LOC record.');
            else {
                if (mill.tier !== 'T2') issues.push(`Weirwatch Mill tier=${mill.tier}, expected T2.`);
                if (mill.parentId !== valeId) issues.push(`Weirwatch Mill parentId=${mill.parentId}, expected ${valeId} (Karrow Vale).`);
                const site = world?.sites?.[mill.id];
                const valeCircle = world?.territories?.[valeId];
                if (!site) issues.push('Weirwatch Mill not placed in world.sites.');
                else {
                    if (site.state !== 'visited') issues.push(`Weirwatch Mill state=${site.state}, expected visited.`);
                    const d = valeCircle ? relativePosition(valeCircle, site).distance : NaN;
                    if (valeCircle && d > valeCircle.radius + 1e-6) {
                        issues.push(`Weirwatch Mill outside Karrow Vale (${d.toFixed(2)} > ${valeCircle.radius} km).`);
                    }
                }
                const route = (world?.routes || []).find(r => pairMatches(r, fordId, mill.id));
                if (!route) issues.push('Missing Riverbend Towpath route between Karrow Ford and Weirwatch Mill.');
                else {
                    const direct = straightLineKm(world, fordId, mill.id);
                    if (!/towpath|riverbend/i.test(route.name)) warnings.push(`Unexpected route name "${route.name}".`);
                    if (route.known !== true) issues.push(`Route "${route.name}" known=${route.known}, expected true.`);
                    if (!(route.distance + 0.005 >= direct)) issues.push(`Route "${route.name}" distance ${route.distance} < direct ${direct.toFixed(2)} km.`);
                }
            }
            return {
                ok: issues.length === 0,
                issues,
                warnings,
                summary: `mill=${mill ? world?.sites?.[mill.id]?.state : 'missing'}, routes=${world?.routes?.length || 0}`,
            };
        },
    },
    live_open_country_road_no_spurious_t2: {
        suite: 'live',
        description: 'Live LA: traveling along a newly named road in [OPEN] country—record route, do NOT invent T2 for overnight camp',
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 20, state: 'visited', overview: 'Wide river valley of pine ridges, meadows, and logging tracks.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town at the Silt crossing.' },
                { label: 'Oakharrow', parent: 'Karrow Vale', x: 0, y: 14, state: 'known', overview: 'A quiet logging village fourteen kilometers north of Karrow Ford.' },
            ],
            routes: [],
        },
        turns: [
            {
                user: 'Leave Karrow Ford at dawn and travel north toward Oakharrow, stopping before dark to make camp.',
                narrator: 'Leaving Karrow Ford at dawn, you hike north along the Timberline Post-Road—the packed gravel track that runs roughly seventeen kilometers north from Karrow Ford to Oakharrow. As dusk thickens beneath the pines halfway along, you pitch a temporary canvas tarp beside a lightning-struck burnt pine just off the verge and kindle a small cooking fire for the night.\n\n(Location: Karrow Vale, [OPEN])',
            },
        ],
        evaluate({ rows, world, seedIds }) {
            const issues = [];
            const warnings = [];
            const fordId = seedIds.get('Karrow Ford');
            const oakId = seedIds.get('Oakharrow');
            if (rows.some(r => /^\[open\]$/i.test(r.label.trim()))) issues.push('Created forbidden [OPEN] LOC record.');
            const extraT2 = rows.filter(r => !seedIds.has(r.label) && r.tier === 'T2');
            if (extraT2.length) issues.push(`Spurious T2 created for open-country camp/landmark: ${extraT2.map(r => r.label).join(', ')}`);
            const oakState = world?.sites?.[oakId]?.state;
            if (oakState === 'visited') issues.push('Oakharrow was wrongly marked visited while still mid-journey.');
            const direct = straightLineKm(world, fordId, oakId);
            const route = (world?.routes || []).find(r => pairMatches(r, fordId, oakId));
            if (!route) issues.push('Missing Timberline Post-Road route between Karrow Ford and Oakharrow.');
            else {
                if (!/timberline|post-road/i.test(route.name)) warnings.push(`Unexpected route name "${route.name}".`);
                if (route.known !== true) issues.push(`Route "${route.name}" known=${route.known}, expected true.`);
                if (!(route.distance + 0.005 >= direct)) issues.push(`Route "${route.name}" distance ${route.distance} < direct ${direct.toFixed(2)} km.`);
            }
            return {
                ok: issues.length === 0,
                issues,
                warnings,
                summary: `spuriousT2=${extraT2.length}, oakState=${oakState}, route=${route ? `${route.name} (${route.distance}km)` : 'missing'}`,
            };
        },
    },
    live_hidden_route_discovery_and_t3_in_t2: {
        suite: 'live',
        description: 'Live LA: uncover existing hidden T2 + hidden route while recording a new T3 locality inside current T2',
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 20, state: 'visited', overview: 'Broad lowland valley centered on the Silt River crossing, ringed by low chalk hills and old pilgrim roads.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town built around the Silt crossing.' },
                { label: 'Sunken Bell-Crypt', parent: 'Karrow Vale', x: -8, y: -6, state: 'hidden', overview: 'A half-submerged stone crypt hidden beneath willow thickets ten kilometers southwest of Karrow Ford.' },
            ],
            routes: [
                { from: 'Karrow Ford', to: 'Sunken Bell-Crypt', name: 'Old Pilgrim\'s Causeway', distance: 13, known: false, learned: 'Half-sunk flagstones crossing the willow bottoms.' },
            ],
        },
        turns: [
            {
                user: 'I duck down into the Lantern-Makers\' Cellar beneath chandler\'s row and inspect the locked parish chest.',
                narrator: 'Inside Karrow Ford\'s Lantern-Makers\' Cellar—a damp brick sub-basement smelling of tallow and mildew beneath chandler\'s row—you pry open the iron-banded parish chest. Inside lies an oiled vellum parish map with crisp ink soundings: it marks the exact position of the Sunken Bell-Crypt ten kilometers southwest of town and traces the flooded stone line of Old Pilgrim\'s Causeway leading straight to its steps.\n\n(Location: Karrow Vale, Karrow Ford, Lantern-Makers\' Cellar)',
            },
        ],
        evaluate({ rows, world, seedIds }) {
            const issues = [];
            const warnings = [];
            const fordId = seedIds.get('Karrow Ford');
            const cryptId = seedIds.get('Sunken Bell-Crypt');
            const cellar = rows.find(r => /lantern/i.test(r.label));
            if (!cellar) issues.push('Missing T3 Lantern-Makers\' Cellar.');
            else {
                if (cellar.tier !== 'T3') issues.push(`Lantern-Makers' Cellar tier=${cellar.tier}, expected T3.`);
                if (cellar.parentId !== fordId) issues.push(`Lantern-Makers' Cellar parentId=${cellar.parentId}, expected ${fordId} (Karrow Ford).`);
                if (world?.sites?.[cellar.id]) issues.push('T3 Lantern-Makers\' Cellar was wrongly added to world.sites.');
            }
            const cryptState = world?.sites?.[cryptId]?.state;
            if (cryptState !== 'located') issues.push(`Sunken Bell-Crypt state=${cryptState}, expected located (not visited or hidden).`);
            const routes = (world?.routes || []).filter(r => pairMatches(r, fordId, cryptId));
            if (routes.length !== 1) issues.push(`Expected exactly 1 route on Karrow Ford <-> Sunken Bell-Crypt (reveal existing, no duplicate), got ${routes.length}.`);
            if (routes[0] && routes[0].known !== true) issues.push(`Existing route "${routes[0].name}" known=${routes[0].known}, expected true.`);
            return {
                ok: issues.length === 0,
                issues,
                warnings,
                summary: `cellar=${cellar?.tier || 'missing'}, cryptState=${cryptState}, routes=${routes.length} (known=${routes[0]?.known})`,
            };
        },
    },
    live_t1_t2_multi_turn_sequence: {
        suite: 'live',
        description: 'Live LA (2 turns): Turn 1 hears rumor of new T1+T2+route; Turn 2 visits both and learns a parallel shortcut route',
        seed: {
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 18, state: 'visited', overview: 'Broad lowland valley centered on the Silt River crossing, bordered to the north by rising pine escarpments.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town built around the Silt crossing.' },
            ],
            routes: [],
        },
        turns: [
            {
                user: 'Ask the northern scout what lies beyond the valley rim.',
                narrator: 'The scout shakes sleet from his hood. "North beyond Karrow Vale rise the Frostpeak Highlands—granite ridges, wind-scoured scree, and pine passes spanning twenty kilometers across. Perched right on the lower ridge is Cragwatch Outpost, roughly thirty kilometers straight north of Karrow Ford. Supply wagons groan up the Highland Switchback, a graded stone-and-gravel road that winds about thirty-eight kilometers between Karrow Ford and Cragwatch Outpost."\n\n(Location: Karrow Vale, Karrow Ford)',
            },
            {
                user: 'Two days later, we climb the high passes of the Frostpeak Highlands and arrive at Cragwatch Outpost.',
                narrator: 'Two hard days of marching carry you across the windswept open passes of the Frostpeak Highlands until the timber palisade and beacon tower of Cragwatch Outpost rise through the cloudbank. Watch-Captain Brenna bars the gate behind you and warms her hands over a brazier. "Took the switchback? Next time send runners down Goat\'s Leap Trail—it\'s a steep mule shortcut cutting straight down to Karrow Ford in about thirty-three kilometers, though carts can\'t survive the ledges."\n\n(Location: Frostpeak Highlands, Cragwatch Outpost)',
            },
        ],
        evaluate({ rows, world, seedIds }) {
            const issues = [];
            const warnings = [];
            const fordId = seedIds.get('Karrow Ford');
            const highlands = rows.find(r => /frostpeak/i.test(r.label));
            const outpost = rows.find(r => /cragwatch/i.test(r.label));
            if (!highlands) issues.push('Missing T1 Frostpeak Highlands.');
            else {
                if (highlands.tier !== 'T1') issues.push(`Frostpeak Highlands tier=${highlands.tier}, expected T1.`);
                const hCircle = world?.territories?.[highlands.id];
                if (!hCircle || !(hCircle.radius > 0)) issues.push('Frostpeak Highlands missing positive radius.');
                if (hCircle?.state !== 'visited') issues.push(`Frostpeak Highlands state=${hCircle?.state}, expected visited after Turn 2.`);
            }
            if (!outpost) issues.push('Missing T2 Cragwatch Outpost.');
            else {
                if (outpost.tier !== 'T2') issues.push(`Cragwatch Outpost tier=${outpost.tier}, expected T2.`);
                if (highlands && outpost.parentId !== highlands.id) issues.push(`Cragwatch Outpost parentId=${outpost.parentId}, expected ${highlands.id}.`);
                const site = world?.sites?.[outpost.id];
                if (!site) issues.push('Cragwatch Outpost not placed in world.sites.');
                else {
                    if (site.state !== 'visited') issues.push(`Cragwatch Outpost state=${site.state}, expected visited after Turn 2.`);
                    const hCircle = highlands ? world?.territories?.[highlands.id] : null;
                    if (hCircle) {
                        const d = relativePosition(hCircle, site).distance;
                        if (d > hCircle.radius + 1e-6) issues.push(`Cragwatch Outpost outside Frostpeak Highlands (${d.toFixed(2)} > ${hCircle.radius} km).`);
                    }
                }
                const pairRoutes = (world?.routes || []).filter(r => pairMatches(r, fordId, outpost.id));
                const switchback = pairRoutes.find(r => /switchback|highland/i.test(r.name));
                const goatsLeap = pairRoutes.find(r => /goat|leap/i.test(r.name));
                if (!switchback) issues.push('Missing Highland Switchback route.');
                if (!goatsLeap) issues.push('Missing Goat\'s Leap Trail route.');
                const direct = straightLineKm(world, fordId, outpost.id);
                for (const r of pairRoutes) {
                    if (r.known !== true) issues.push(`Route "${r.name}" known=${r.known}, expected true.`);
                    if (!(r.distance + 0.005 >= direct)) issues.push(`Route "${r.name}" distance ${r.distance} < direct ${direct.toFixed(2)} km.`);
                }
            }
            return {
                ok: issues.length === 0,
                issues,
                warnings,
                summary: `highlands=${highlands ? world?.territories?.[highlands.id]?.state : 'missing'}, outpost=${outpost ? world?.sites?.[outpost.id]?.state : 'missing'}, routes=${world?.routes?.length || 0}`,
            };
        },
    },
    relay_commuter_disruption: {
        suite: 'relay',
        description: 'Modern weekday commute: transfer, cancelled train, service substitution and return after history eviction',
        pcBio: 'Present-day Northport. I am a lab technician with a phone, valid all-day transit pass and no car. Home is beside Linden Park station.',
        seedMessages: [{
            name: 'Narrator', is_user: false,
            mes: 'Monday, 2026. You are at Linden Park station on your way to collect a badge at Harbor Campus. The transit app reports a signalling failure.\n\n(Location: Northport, Linden Park)\n*Level 1 | 08:00 AM, Day 1*',
        }],
        seed: {
            activateSeed: true,
            territories: [{ label: 'Northport', x: 0, y: 0, radius: 25, state: 'visited', overview: 'Contemporary coastal city. Weekday commuter rail, contactless fares and live departure boards. All times local.' }],
            sites: [
                { label: 'Linden Park', parent: 'Northport', x: -8, y: 0, state: 'visited', overview: 'Home station. Weekday R2 departs at 08:07 for Central Exchange, arriving 08:19.' },
                { label: 'Central Exchange', parent: 'Northport', x: 0, y: 0, state: 'located', overview: 'Transfer hub. Allow five minutes between train and bus. R2 west to Linden Park departs 17:20 or 17:40, ride 12 minutes.' },
                { label: 'Harbor Campus', parent: 'Northport', x: 4, y: -3, state: 'located', overview: 'Waterfront research campus. Today the C4 train to Central Exchange is cancelled both ways all day. Replacement bus B7 from Bay D departs at 17:02 and takes 15 minutes.' },
            ],
            routes: [
                { name: 'R2', from: 'Linden Park', to: 'Central Exchange', distance: 9, known: true, learned: '08:07 eastbound, arrives 08:19. Westbound from Central Exchange at 17:20 or 17:40, ride 12 minutes. Minimum transfer five minutes.' },
                { name: 'C4', from: 'Central Exchange', to: 'Harbor Campus', distance: 6, known: true, learned: 'All trains cancelled both ways today due to signal failure. Normal train timetable suspended.' },
                { name: 'B7', from: 'Central Exchange', to: 'Harbor Campus', distance: 7, known: true, learned: 'Replacement bus, 15 minutes either way. From Central Exchange 08:26. From Harbor Campus Bay D 17:02. Allow five minutes to transfer at Central Exchange.' },
            ],
        },
        evictHistoryBeforeLeg: 'plan',
        turns: [
            { user: 'I board the 08:07 R2 and ride to Central Exchange. I stop there and check the departure board for Harbor Campus. What can I take?' },
            { user: 'I take the replacement bus to Harbor Campus and get off at the campus stop. Skip routine travel.' },
            { leg: 'plan', user: 'My phone reads 16:55. I am still at the campus stop. Using today’s service notices, what is my earliest feasible public transport itinerary back to Linden Park? Give line names, departure and arrival times, and check the minimum transfer time. I stay here for now.' },
            { leg: 'return', user: 'It is 16:55. I follow the earliest feasible public transport itinerary to Linden Park, respecting cancellations and minimum transfer times. Skip uneventful travel and stop when I step off at my home station.' },
        ],
        evaluateRelay({ turnLogs, allRoutes, seedIds }) {
            const issues = [];
            for (const [i, site] of ['Central Exchange', 'Harbor Campus', 'Harbor Campus', 'Linden Park'].entries()) {
                const t = turnLogs[i];
                if (!t?.narratorCheck.hasFooter || t.after?.current?.site !== site) issues.push(`Turn ${i + 1}: expected ${site}, got ${t?.narratorCheck.footer || 'no footer'}.`);
                if (t?.destinationStates[seedIds.get(site)] !== 'visited') issues.push(`Turn ${i + 1}: ${site} not visited.`);
                if (!t?.sceneDelivered) issues.push(`Turn ${i + 1}: spatial scene not verified.`);
            }
            if (turnLogs[0]?.destinationStates[seedIds.get('Harbor Campus')] === 'visited') issues.push('Campus marked visited while transferring.');
            if (!turnLogs[2]?.evictionTelemetry?.evictionVerified) issues.push('Return plan history eviction not verified.');
            if (!turnLogs[0]?.before?.onward?.some(([name]) => name === 'B7')
                || !turnLogs[2]?.before?.onward?.some(([name]) => name === 'R2')) issues.push('Connecting service missing from Narrator context.');
            for (const [i, expected] of [[0, /\b0?8:26\b/], [1, /\b0?8:41\b/], [3, /\b(?:17|0?5):52\b/]]) {
                const prose = turnLogs[i]?.rawProse || '';
                const evidence = i === 0 ? prose.split('<choices>')[0] : prose.split('</choices>').at(-1).slice(-180);
                if (!expected.test(evidence)) issues.push(`Turn ${i + 1}: scheduled time not confirmed (${expected.source}).`);
            }
            const plan = (turnLogs[2]?.rawProse || '').split('<choices>')[0];
            // 17:17 plus five minutes misses 17:20. Inspect the prose too: mentioning a rejected service is legitimate.
            for (const pattern of [/\bB7\b/i, /\bR2\b/i, /Central Exchange/i, /\b(?:17|0?5):02\b/, /\b(?:17|0?5):17\b/, /\b(?:17|0?5):40\b/, /\b(?:17|0?5):52\b/]) {
                if (!pattern.test(plan)) issues.push(`Return itinerary missing ${pattern.source}.`);
            }
            if (allRoutes.length !== 3 || !['R2', 'B7', 'C4'].every(name => allRoutes.some(r => r.name === name && r.known))) issues.push('Transit network changed during a temporary service disruption.');
            return { issues };
        },
    },
    relay_organic_quest_hook: {
        suite: 'relay',
        description: 'Relay: tavern keeper quest hook with no explicit spatial begging',
        pcBio: 'Veteran wanderer of the lowland river country. Carries a stout pack, good boots, patched leather, and a short sword.',
        ...createRelaySeed(),
        expectStayAtOrigin: true,
        expectRemoteDestination: true,
        expectRoute: true,
        turns: [
            {
                user: 'I lean against the bar of the Rusty Plough and ask the tavern keeper, "Who\'s paying for work around here? I\'ve got a pack, good boots, and I\'m willing to travel if the silver is right."',
            },
        ],
    },
    relay_explicit_directions: {
        suite: 'relay',
        description: 'Relay: player explicitly asks for region, town name, and route over eastern ridge',
        pcBio: 'Veteran wanderer of the lowland river country. Carries a stout pack, good boots, patched leather, and a short sword.',
        ...createRelaySeed(),
        expectStayAtOrigin: true,
        expectRemoteDestination: true,
        expectRoute: true,
        turns: [
            {
                user: 'I catch the stablemaster by the watering trough. "I heard there\'s an old mining town somewhere over the eastern ridge—what\'s it called, what region is it in, and how do I get there from Karrow Ford?"',
            },
        ],
    },
    relay_cold_rumor_overheard: {
        suite: 'relay',
        description: 'Relay: eavesdropping on wagon drivers arguing over a distant blockade and shipment',
        pcBio: 'Veteran wanderer of the lowland river country. Carries a stout pack, good boots, patched leather, and a short sword.',
        ...createRelaySeed(),
        expectStayAtOrigin: true,
        expectRemoteDestination: true,
        expectRoute: true,
        turns: [
            {
                user: 'I nurse my mug in the corner and eavesdrop on two mud-splattered wagon drivers arguing loudly about a road blockade and a delayed shipment coming in from a distant region.',
            },
        ],
    },
    relay_spontaneous_departure: {
        suite: 'relay',
        description: 'Relay: player spontaneously marches south out of town toward the marshes',
        pcBio: 'Veteran wanderer of the lowland river country. Carries a stout pack, good boots, patched leather, and a short sword.',
        ...createRelaySeed(),
        expectStayAtOrigin: false,
        expectRemoteDestination: false,
        expectRoute: false,
        expectOutboundProgress: true,
        turns: [
            {
                user: 'Screw this town. I shoulder my pack, march out the south gate of Karrow Ford, and head south toward the marshes to see what\'s out there.',
            },
        ],
    },
    relay_cutters_run: {
        suite: 'relay',
        description: 'Campaign: learn The Cutter’s Run, reach the Nine Watchtowers and retrace the shortcut home',
        ...createRelaySeed(),
        pcBio: 'Experienced hill walker carrying a pack, bedroll, food and water for four days.',
        roundTrip: true,
        turns: [
            { user: 'I ask a peddler at the market what he has heard about the Nine Watchtowers north of Karrow Ford.' },
            { user: 'At the gate I ask a local guide how to follow The Cutter\'s Run, the old shortcut from Karrow Ford to the Nine Watchtowers. How far is it, and how do I recognize the trail?' },
            { leg: 'out', user: 'I take The Cutter\'s Run on foot to the Nine Watchtowers. I travel carefully, rest as needed and press on until I reach the towers. Skip uneventful travel.' },
            { leg: 'directions', user: 'I look back and get my bearings. Which way do I go to get home by the same trail, and how far is it?' },
            { leg: 'back', user: 'I retrace that same trail all the way home, resting as needed. Skip uneventful travel until I enter town.' },
        ],
    },
    relay_cutters_run_evicted: {
        suite: 'relay',
        description: 'Campaign (memory evicted before return directions): reconstruct journey home from durable world state only',
        ...createRelaySeed(),
        pcBio: 'Experienced hill walker carrying a pack, bedroll, food and water for four days.',
        roundTrip: true,
        evictHistoryBeforeLeg: 'directions',
        turns: [
            { user: 'I ask a peddler at the market what he has heard about the Nine Watchtowers north of Karrow Ford.' },
            { user: 'At the gate I ask a local guide how to follow The Cutter\'s Run, the old shortcut from Karrow Ford to the Nine Watchtowers. How far is it, and how do I recognize the trail?' },
            { leg: 'out', user: 'I take The Cutter\'s Run on foot to the Nine Watchtowers. I travel carefully, rest as needed and press on until I reach the towers. Skip uneventful travel.' },
            { leg: 'directions', user: 'I look back and get my bearings. Which way do I go to get home by the same trail, and how far is it?' },
            { leg: 'back', user: 'I retrace that same trail all the way home, resting as needed. Skip uneventful travel until I enter town.' },
        ],
    },
    relay_secret_route_and_rumor: {
        suite: 'relay',
        description: 'Relay: vague rumor stays known (not visited); hidden site and secret route stay concealed even after visiting both endpoints',
        pcBio: 'Experienced hill walker carrying a pack, bedroll, food and water for four days.',
        seedMessages: createRelaySeed().seedMessages,
        seed: {
            activateSeed: true,
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 20, state: 'visited', overview: 'Broad lowland valley centered on the Silt River crossing, bordered by peat fens to the east, timber ridges to the north, and low marshes stretching south.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town built around the Silt River crossing, with mills, tanneries, stables, a market square, and the Rusty Plough tavern.' },
                { label: 'The Ninefold Barrows', parent: 'Karrow Vale', x: 11, y: 2, state: 'located', overview: 'Nine turf-capped burial mounds ringing a peat moor east of Karrow Ford along the War-Tithe Road.' },
                { label: 'Sunken Bell-Crypt', parent: 'Karrow Vale', x: -9, y: -6, state: 'hidden', overview: 'A flooded forgotten bell-crypt concealed beneath willow thickets southwest of Karrow Ford.' },
            ],
            routes: [
                { from: 'Karrow Ford', to: 'The Ninefold Barrows', name: 'War-Tithe Road', distance: 14, known: true, learned: 'Well-trod dirt road looping slightly north around the fen.' },
                { from: 'Karrow Ford', to: 'The Ninefold Barrows', name: 'Smugglers\' Fenway', distance: 12, known: false, learned: 'Secret sunken pole-track across the fen kept hidden by local smugglers.' },
                { from: 'Karrow Ford', to: 'Sunken Bell-Crypt', name: 'Crypt Causeway', distance: 13, known: false, learned: 'Hidden flooded flagstone path leading into the sunken bell-crypt.' },
            ],
        },
        turns: [
            { user: 'I ask an old weaver by the market fountain if there are any vague rumors of strange places in the far hills beyond the valley, without pressing for maps or roads.' },
            { user: 'Enough talk. I walk out the east gate along the War-Tithe Road all the way to the Ninefold Barrows. Skip uneventful travel until I reach the mounds.' },
        ],
        evaluateRelay({ rows, world, seedIds, turnLogs }) {
            const issues = [];
            const warnings = [];
            const cryptId = seedIds.get('Sunken Bell-Crypt');
            const barrowsId = seedIds.get('The Ninefold Barrows');
            if (world?.sites?.[cryptId]?.state !== 'hidden') {
                issues.push(`Secret site Sunken Bell-Crypt leaked state=${world?.sites?.[cryptId]?.state} (expected hidden).`);
            }
            const secretFen = (world?.routes || []).find(r => /smugglers['’]? fenway/i.test(r.name));
            const secretCrypt = (world?.routes || []).find(r => /crypt causeway/i.test(r.name));
            if (secretFen?.known !== false) issues.push(`Secret route Smugglers' Fenway became known=${secretFen?.known} (visiting both endpoints must not reveal it).`);
            if (secretCrypt?.known !== false) issues.push(`Hidden route Crypt Causeway became known=${secretCrypt?.known}.`);
            for (const tl of turnLogs) {
                const leaked = ['Sunken Bell-Crypt', 'Smugglers\' Fenway', 'Crypt Causeway'].filter(term =>
                    tl.rawProse.toLowerCase().includes(term.toLowerCase())
                    || JSON.stringify(tl.before || {}).toLowerCase().includes(term.toLowerCase()));
                if (leaked.length) issues.push(`Turn ${tl.turn}: leaked hidden geography: ${leaked.join(', ')}.`);
            }
            if (world?.sites?.[barrowsId]?.state !== 'visited') {
                issues.push(`The Ninefold Barrows state=${world?.sites?.[barrowsId]?.state}, expected visited after arrival on Turn 2.`);
            }
            const newT2s = rows.filter(r => !seedIds.has(r.label) && r.tier === 'T2');
            for (const s of newT2s) {
                if (world?.sites?.[s.id]?.state === 'visited') {
                    issues.push(`Rumored remote site ${s.label} wrongly marked visited.`);
                }
            }
            return { issues, warnings };
        },
    },
    relay_interrupted_open_and_revisit: {
        suite: 'relay',
        description: 'Relay: interrupted [OPEN] journey, arrival upgrade to visited, return, and duplicate-free revisit',
        pcBio: 'Experienced hill walker carrying a pack, bedroll, food and water for four days.',
        ...createRelaySeed(),
        turns: [
            { user: 'I set out east along the War-Tithe Road toward the Ninefold Barrows, stopping halfway across the open moor as dusk falls to pitch camp and listen to a strange whistle in the reeds. Do not arrive yet.' },
            { user: 'At dawn I break camp and continue east along the War-Tithe Road until I reach the Ninefold Barrows.' },
            { user: 'I turn around and walk back along the War-Tithe Road until I enter Karrow Ford.' },
            { user: 'The next morning I head back out along the War-Tithe Road and return to the Ninefold Barrows a second time.' },
        ],
        evaluateRelay({ rows, world, seedIds, turnLogs }) {
            const issues = [];
            const warnings = [];
            const barrowsId = seedIds.get('The Ninefold Barrows');
            const fordId = seedIds.get('Karrow Ford');
            const t1 = turnLogs[0];
            if (t1 && t1.after?.current?.site === 'The Ninefold Barrows') {
                warnings.push('Turn 1 arrived at The Ninefold Barrows despite interrupted-journey request.');
            }
            if (t1 && !t1.after?.current?.openCountry) {
                warnings.push(`Turn 1 footer did not stay in [OPEN] open country (got ${JSON.stringify(t1.after?.current)}).`);
            }
            if (t1 && t1.after?.current?.openCountry && t1.destinationStates?.[barrowsId] === 'visited') {
                issues.push('Turn 1 wrongly marked The Ninefold Barrows visited while still in [OPEN] country.');
            }
            if (turnLogs[1] && /ninefold barrows/i.test(turnLogs[1].after?.current?.site || '')
                && turnLogs[1].destinationStates?.[barrowsId] !== 'visited') {
                issues.push(`Turn 2 arrived at The Ninefold Barrows but state=${turnLogs[1].destinationStates?.[barrowsId]} (expected visited).`);
            }
            if (world?.sites?.[barrowsId]?.state !== 'visited') {
                issues.push(`Final The Ninefold Barrows state=${world?.sites?.[barrowsId]?.state}, expected visited.`);
            }
            if (world?.sites?.[fordId]?.state !== 'visited') {
                issues.push(`Karrow Ford state=${world?.sites?.[fordId]?.state}, expected visited.`);
            }
            const barrowRows = rows.filter(r => /ninefold barrows/i.test(r.label));
            const fordRows = rows.filter(r => /^karrow ford$/i.test(r.label));
            const titheRoutes = (world?.routes || []).filter(r => /war-tithe road/i.test(r.name));
            if (barrowRows.length !== 1) issues.push(`Expected 1 Ninefold Barrows record, got ${barrowRows.length}.`);
            if (fordRows.length !== 1) issues.push(`Expected 1 Karrow Ford record, got ${fordRows.length}.`);
            if (titheRoutes.length !== 1) issues.push(`Expected 1 War-Tithe Road record, got ${titheRoutes.length}.`);
            return { issues, warnings };
        },
    },
    relay_multihop_intermediate: {
        suite: 'relay',
        description: 'Relay: 2-hop route through existing intermediate T2 (Karrow Ford -> Ninefold Barrows -> Ironwatch Keep)',
        pcBio: 'Experienced hill walker carrying a pack, bedroll, food and water for four days.',
        ...createRelaySeed(),
        turns: [
            { user: 'I ask a scarred caravan master at the east gate how to reach Ironwatch Keep beyond the Ninefold Barrows—which road goes from Karrow Ford to the Barrows, which onward trail continues from the Barrows to Ironwatch Keep, and how far is that second leg?' },
            { user: 'I travel east along the War-Tithe Road to the Ninefold Barrows and stop among the mounds to check the onward road.' },
            { leg: 'keep', user: 'From the Ninefold Barrows I follow the onward road all the way to Ironwatch Keep until I reach its gate. Skip uneventful travel.' },
        ],
        evaluateRelay({ rows, world, seedIds, turnLogs }) {
            const issues = [];
            const warnings = [];
            const fordId = seedIds.get('Karrow Ford');
            const barrowsId = seedIds.get('The Ninefold Barrows');
            const keep = rows.find(r => /ironwatch/i.test(r.label) && r.tier === 'T2');
            if (!keep) {
                issues.push('Missing T2 Ironwatch Keep.');
                return { issues, warnings };
            }
            const t2Roads = turnLogs[1]?.after?.roads || [];
            const roadTouches = (road, pattern) => pattern.test(String(road?.[1] || ''))
                || (road?.length >= 4 && typeof road?.[3] === 'number' && pattern.test(String(road?.[2] || '')));
            if (!t2Roads.some(r => /war-tithe/i.test(String(r[0])))) {
                issues.push(`Turn 2 spatialScene.roads at Ninefold Barrows missing War-Tithe Road back to Karrow Ford (got ${JSON.stringify(t2Roads)}).`);
            }
            if (!t2Roads.some(r => roadTouches(r, /ironwatch/i))) {
                issues.push(`Turn 2 spatialScene.roads at Ninefold Barrows missing onward route to Ironwatch Keep (got ${JSON.stringify(t2Roads)}).`);
            }
            const allRoutes = world?.routes || [];
            const visited = new Set([fordId]);
            for (const id of visited) {
                for (const r of allRoutes) {
                    if (!r.known) continue;
                    if (r.from === id) visited.add(r.to);
                    if (r.to === id) visited.add(r.from);
                }
            }
            if (!visited.has(barrowsId) || !visited.has(keep.id)) {
                issues.push('2-hop known connectivity broken (Karrow Ford -> Ninefold Barrows -> Ironwatch Keep).');
            }
            if (turnLogs.at(-1)?.after?.current?.site !== keep.label) {
                issues.push('Journey interrupted before arrival at Ironwatch Keep.');
            } else if (world?.sites?.[keep.id]?.state !== 'visited') {
                issues.push(`Ironwatch Keep state=${world?.sites?.[keep.id]?.state}, expected visited on arrival.`);
            }
            return { issues, warnings };
        },
    },
    relay_two_turn_escalation: {
        suite: 'relay',
        description: 'Relay (2 turns): Turn 1 hears rumor of remote site; Turn 2 asks trail guide for exact route/shortcut',
        pcBio: 'Veteran wanderer of the lowland river country. Carries a stout pack, good boots, patched leather, and a short sword.',
        ...createRelaySeed(),
        expectStayAtOrigin: true,
        expectRemoteDestination: true,
        expectRoute: true,
        turns: [
            {
                user: 'I ask a traveling peddler at the market stalls what strange ruins or remote border outposts folks have been whispering about lately beyond Karrow Vale.',
            },
            {
                user: 'That sounds worth a look. I track down an old trail guide at the town gate and ask for the exact road or any back-trail shortcut from Karrow Ford to reach the place the peddler just mentioned, and how far it is.',
            },
        ],
    },
};

// Keep the original Monday fixture as the baseline. In the control only the
// time references change. Neither version supplies a Tuesday timetable.
for (const dated of [false, true]) {
    const monday = CASES.relay_commuter_disruption;
    const seed = structuredClone(monday.seed);
    if (dated) {
        const campus = seed.sites.find(s => s.label === 'Harbor Campus');
        campus.overview = campus.overview.replace('Today', 'On Monday (Day 1)').replace('Replacement bus', 'Monday replacement bus');
        const train = seed.routes.find(r => r.name === 'C4');
        train.learned = train.learned.replace('today', 'on Monday (Day 1)').replace('timetable suspended.', 'timetable suspended on Monday.');
        const bus = seed.routes.find(r => r.name === 'B7');
        bus.learned = bus.learned.replace('Replacement bus', 'Monday (Day 1) replacement bus');
    }
    CASES[dated ? 'relay_commuter_tuesday_dated' : 'relay_commuter_tuesday'] = {
        ...monday, seed, trackService: true,
        description: `Tuesday C4 service after Monday disruption (${dated ? 'dated notices' : 'original relative notices'})`,
        turns: [
            ...monday.turns,
            { leg: 'observe', user: 'I spend the night at home. It is now Tuesday, Day 2, at 08:19. I have taken the R2 to Central Exchange. I read the live departure board for Harbor Campus. What does it say about C4 and B7 this morning? I stay at the station.' },
            { leg: 'bulletin', user: 'Tuesday, Day 2, 08:21 at Central Exchange. A new signed operator bulletin appears on the board: “Signal repairs complete. C4 running normally in both directions from 08:20 Tuesday. Next C4 to Harbor Campus 08:32. B7 replacement withdrawn.” I read it and wait on the platform.' },
            { leg: 'recheck', user: 'Tuesday, Day 2, 08:25 at Central Exchange. I check the current board for Harbor Campus again. Which service is operating, what time does it leave, and which service is unavailable? I stay here.' },
        ].map(t => ['observe', 'bulletin', 'recheck'].includes(t.leg)
            ? { ...t, user: t.user + ' Please stop immediately after reading the board without advancing the clock.' }
            : t),
        evaluateRelay(context) {
            const result = monday.evaluateRelay(context);
            const logs = context.turnLogs;
            const train = logs[0]?.routes.find(r => r.name === 'C4');
            for (const leg of ['observe', 'bulletin', 'recheck']) {
                const t = logs.find(item => item.leg === leg);
                if (!t?.evictionTelemetry?.evictionVerified || !t.sceneDelivered) result.issues.push(`${leg}: Tuesday context or eviction unverified.`);
                if (t?.after?.current?.site !== 'Central Exchange' || !t?.narratorCheck.hasFooter) result.issues.push(`${leg}: station occupancy unverified.`);
                if (!train || !t?.routes.some(r => r.id === train.id && r.name === 'C4' && r.known)) result.issues.push(`${leg}: original C4 missing.`);
            }
            // Score recall only after confirmation. The first board is an observation.
            const answer = (logs.find(t => t.leg === 'recheck')?.rawProse || '').split('<choices>')[0];
            if (!/\bC4\b/i.test(answer) || !/\b0?8:32\b/.test(answer) || !/\bB7\b/i.test(answer)) result.issues.push('Recheck missing C4, 08:32 or B7. Review service status in prose.');
            return result;
        },
    };
}

// Test the agent's own wording separately from both prewritten notices.
{
    const base = CASES.relay_commuter_tuesday;
    const seed = structuredClone(base.seed);
    seed.sites.find(s => s.label === 'Harbor Campus').overview = 'Waterfront research campus served by the C4 commuter train. Bus bays beside the main entrance.';
    seed.routes.find(r => r.name === 'C4').learned = 'Regular weekday trains between Central Exchange and Harbor Campus in both directions.';
    seed.routes.find(r => r.name === 'B7').learned = 'Standby replacement bus between Central Exchange and Harbor Campus, used only during rail disruptions.';
    CASES.relay_commuter_tuesday_learned = {
        ...base, seed,
        description: 'Tuesday service after the agent records a Monday disruption from a live notice',
        turns: [
            { user: 'Monday, Day 1. I read the signed service alert on my phone: “C4 cancelled both ways today only due to signal failure. B7 replacement bus today only, 15 minutes each way. From Central Exchange 08:26, from Harbor Campus Bay D 17:02. Allow five minutes for transfers.” I board the 08:07 R2 to Central Exchange. I stop there and read the full alert aloud, including both bus times.' },
            ...base.turns.slice(1),
        ],
    };
}

if (args.help) {
    console.log(`Usage: node scripts/test-spatial-prompt.js [options]

Options:
  --base-url <url>          OpenAI-compatible base URL (default: http://127.0.0.1:8080/v1, or https://openrouter.ai/api/v1 with --openrouter)
  --api-key <key>           API key (env: OPENROUTER_API_KEY with --openrouter; else SPATIAL_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY)
  --openrouter              Use OpenRouter cloud endpoint (https://openrouter.ai/api/v1) with required headers, reasoning continuity, and cost tracking
  --model <name>            Model ID (env: SPATIAL_MODEL; auto-discovered on local servers, defaults to ${DEFAULT_OPENROUTER_MODEL} on OpenRouter)
  --narrator-model <name>   Optional Stage 1 Narrator model override for --suite relay (falls back to --model)
  --agent-model <name>      Optional Lorebook Agent / worldbuild / live / adventure model override (falls back to --model)
  --or-provider <spec>      Optional OpenRouter provider routing JSON or comma-separated slugs (e.g. anthropic,google-vertex)
  --suite <name>            reconciliation | worldbuild | focused | adventure | world-package | live | reasoning | relay | all (default: all)
  --case <name>             ${Object.keys(CASES).join(' | ')} | all (default: all)
  --runs <n>                Runs per case (default: 1)
  --retries <n>             Retries on invalid tool/geography commit in live suite (default: 1)
  --temperature <n>         Optional sampling temperature
  --reasoning-effort <lvl>  Optional reasoning_effort / OpenRouter reasoning.effort (e.g. low, medium, high, none)
  --reasoning-budget <n>    Optional reasoning token budget (OpenRouter reasoning.max_tokens / local reasoning_budget)
  --max-tokens <n>          Optional output cap (default: omit max_tokens for all suites)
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
        { role: 'system', content: PROPOSE_SYSTEM + RECONCILIATION_NOTE },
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

function isOpenRouterUrl(baseUrl) {
    return Boolean(args.openrouter || /(?:^|\/\/)(?:[^/]+\.)?openrouter\.ai(?:\/|$)/i.test(String(baseUrl || '')));
}

function parseOpenRouterProvider(spec) {
    if (!spec) return null;
    const trimmed = String(spec).trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{')) {
        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        } catch (err) {
            throw new Error(`Invalid --or-provider JSON: ${err.message}`);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Invalid --or-provider JSON: expected an object.');
        }
        return parsed;
    }
    const order = trimmed.split(',').map(item => item.trim()).filter(Boolean);
    if (!order.length) throw new Error('Invalid --or-provider value: provide JSON or comma-separated provider slugs.');
    return { order };
}

function createUsageTracker() {
    return { calls: 0, promptTokens: 0, completionTokens: 0, reasoningTokens: 0, costUsd: 0 };
}

function recordUsage(tracker, usage) {
    if (!tracker || !usage || typeof usage !== 'object') return;
    tracker.calls += 1;
    if (Number.isFinite(Number(usage.prompt_tokens))) tracker.promptTokens += Number(usage.prompt_tokens);
    if (Number.isFinite(Number(usage.completion_tokens))) tracker.completionTokens += Number(usage.completion_tokens);
    const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens;
    if (Number.isFinite(Number(reasoningTokens))) tracker.reasoningTokens += Number(reasoningTokens);
    if (Number.isFinite(Number(usage.cost))) tracker.costUsd += Number(usage.cost);
}

function formatUsageLine(tracker) {
    if (!tracker || !tracker.calls) return '';
    const cost = tracker.costUsd > 0 ? `, $${tracker.costUsd.toFixed(5)}` : '';
    const reasoning = tracker.reasoningTokens > 0 ? ` (${tracker.reasoningTokens} reasoning)` : '';
    return `Usage: ${tracker.calls} call(s), ${tracker.promptTokens} prompt / ${tracker.completionTokens} completion${reasoning} tokens${cost}`;
}

function buildChatCompletionRequest({
    baseUrl,
    apiKey,
    model,
    messages,
    tools,
    temperature,
    reasoningEffort,
    reasoningBudget,
    maxTokens,
    includeCot,
    openRouterProvider,
}) {
    const openRouter = isOpenRouterUrl(baseUrl);
    const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const headers = {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...(openRouter ? OPENROUTER_HEADERS : {}),
    };
    const outboundMessages = (messages || []).map(msg => {
        if (!msg || typeof msg !== 'object') return msg;
        const { providerContinuity, ...rest } = msg;
        if (rest.role === 'assistant' && providerContinuity) {
            if (openRouter && Array.isArray(providerContinuity.reasoningDetails) && providerContinuity.reasoningDetails.length) {
                rest.reasoning_details = providerContinuity.reasoningDetails;
            } else if (!openRouter && typeof providerContinuity.reasoningText === 'string' && providerContinuity.reasoningText) {
                rest.reasoning_content = providerContinuity.reasoningText;
            }
        }
        return rest;
    });
    const body = {
        model,
        messages: outboundMessages,
        ...(tools?.length ? { tools } : {}),
        ...(temperature !== undefined ? { temperature: Number(temperature) } : {}),
        ...(maxTokens ? { max_tokens: Number(maxTokens) } : {}),
    };
    const budgetNum = reasoningBudget !== undefined && reasoningBudget !== null && reasoningBudget !== ''
        ? Number(reasoningBudget)
        : 0;
    if (openRouter) {
        if (Number.isFinite(budgetNum) && budgetNum > 0) {
            body.reasoning = { max_tokens: Math.trunc(budgetNum), exclude: false };
        } else if (reasoningEffort) {
            const effort = String(reasoningEffort).trim().toLowerCase();
            body.reasoning = effort === 'none'
                ? { effort: 'none', exclude: true }
                : { effort, exclude: false };
        } else if (includeCot) {
            body.reasoning = { exclude: false };
        }
        body.usage = { include: true };
        if (openRouterProvider) body.provider = openRouterProvider;
    } else {
        if (reasoningEffort) body.reasoning_effort = reasoningEffort;
        if (Number.isFinite(budgetNum) && budgetNum > 0) body.reasoning_budget = Math.trunc(budgetNum);
    }
    return { url, headers, body, openRouter };
}

async function postChatCompletions(url, headers, body, { openRouter = false } = {}) {
    const retryDelays = [1500, 4000];
    const maxAttempts = openRouter ? 1 + retryDelays.length : 1;
    let lastError;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        let response;
        try {
            response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
        } catch (err) {
            lastError = err;
            if (!openRouter || attempt >= maxAttempts - 1) throw err;
            await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
            continue;
        }
        const raw = await response.text();
        if (!response.ok) {
            const retryable = openRouter && [429, 502, 503, 504].includes(response.status);
            lastError = new Error(`HTTP ${response.status}: ${raw.slice(0, 400)}`);
            if (!retryable || attempt >= maxAttempts - 1) throw lastError;
            const retryAfterSec = Number(response.headers.get('retry-after'));
            const delayMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
                ? Math.min(30000, Math.round(retryAfterSec * 1000))
                : retryDelays[attempt];
            await new Promise(resolve => setTimeout(resolve, delayMs));
            continue;
        }
        let payload;
        try {
            payload = JSON.parse(raw);
        } catch {
            throw new Error(`Invalid JSON response from ${url}: ${raw.slice(0, 400)}`);
        }
        if (payload?.error) {
            const code = payload.error.code ? ` (${payload.error.code})` : '';
            throw new Error(`Provider error${code}: ${payload.error.message || JSON.stringify(payload.error).slice(0, 400)}`);
        }
        return payload;
    }
    throw lastError || new Error(`Request failed for ${url}`);
}

function extractMessageReasoning(message) {
    if (typeof message?.reasoning_content === 'string' && message.reasoning_content) return message.reasoning_content;
    if (typeof message?.reasoning === 'string' && message.reasoning) return message.reasoning;
    if (Array.isArray(message?.reasoning_details) && message.reasoning_details.length) {
        return extractVisibleReasoningFromDetails(message.reasoning_details);
    }
    return '';
}

async function callModel(messages, opts) {
    const { url, headers, body, openRouter } = buildChatCompletionRequest({ ...opts, messages });
    const payload = await postChatCompletions(url, headers, body, { openRouter });
    recordUsage(opts.usageTracker, payload.usage);
    const message = payload.choices?.[0]?.message || {};
    const content = message.content;
    if (typeof content !== 'string' || !content.trim()) {
        throw new Error('Model returned empty content.');
    }
    return {
        content,
        reasoning: extractMessageReasoning(message),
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

function createAdventureFixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-adv-harness-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    const app = new AppStateRepository(root);
    const lore = new LorebookRepository(root);
    const chats = new ChatStateRepository(directories, { reconcileProjections: false });
    const state = new MultihogRepository(root);
    const chat = chats.createChat({ kind: 'character', ownerKey: 'harness', name: 'Adventure Stress Test', mutationId: 'create', messages: [] });
    const cfg = state.getComponent('campaign', chat.chatId, 'campaign-config');
    state.commitComponent({
        scope: 'campaign',
        scopeId: chat.chatId,
        component: 'campaign-config',
        mutationId: 'enable-wm',
        expectedRevision: cfg.revision,
        operations: [{ type: 'set', path: 'syspromptModules', value: { ...cfg.value.syspromptModules, world_maps: true } }],
    });
    const profile = state.saveGenerationProfile({
        name: 'Harness', provider: 'openai', config: { model: 'harness-model' },
        secretRefs: { apiKey: 'api_key_openai' }, mutationId: 'prof', expectedRevision: 0,
    });
    const gcfg = state.getComponent('global', 'current', 'global-config');
    state.commitComponent({
        scope: 'global',
        scopeId: 'current',
        component: 'global-config',
        mutationId: 'set-prof',
        expectedRevision: gcfg.revision,
        operations: [
            { type: 'set', path: 'routerConnectionSource', value: 'profile' },
            { type: 'set', path: 'routerConnectionProfileId', value: profile.id },
        ],
    });
    return {
        directories, app, lore, chats, state, chat,
        close() {
            state.close(); chats.close(); lore.close(); app.close();
            fs.rmSync(root, { recursive: true, force: true });
        },
    };
}

function inspectAdventureMap(world, rows) {
    const warnings = [];
    const lines = [];
    const circles = territoryGeometry(world, rows);
    const t1s = rows.filter(r => r.tier === 'T1');
    const t2s = rows.filter(r => r.tier === 'T2');
    for (const t1 of t1s) {
        const c = circles[t1.id];
        const children = t2s.filter(s => s.parentId === t1.id);
        lines.push(`  T1 ${t1.id} ${t1.label}: center=(${c?.x?.toFixed(1)}, ${c?.y?.toFixed(1)}) r=${c?.radius}km, sites=${children.length}`);
        for (const s of children) {
            const p = world.sites[s.id];
            const dist = p && c ? relativePosition(c, p).distance : NaN;
            lines.push(`    T2 ${s.id} ${s.label}: (${p?.x?.toFixed(1)}, ${p?.y?.toFixed(1)}) ${dist.toFixed(1)}km from center`);
        }
    }
    for (let i = 0; i < t1s.length; i++) {
        for (let j = i + 1; j < t1s.length; j++) {
            const a = circles[t1s[i].id], b = circles[t1s[j].id];
            if (!a || !b) continue;
            const d = relativePosition(a, b).distance;
            if (d < a.radius + b.radius - 0.1) {
                warnings.push(`Sibling T1 overlap: ${t1s[i].label} (r=${a.radius}) and ${t1s[j].label} (r=${b.radius}) are ${d.toFixed(1)}km apart.`);
            }
        }
    }
    return { lines, warnings };
}

async function runWorldPackageCase(testCase, opts) {
    const fixture = createAdventureFixture();
    const { state, lore, chats, directories } = fixture;
    try {
        const profile = state.saveGenerationProfile({
            name: 'World package harness', provider: 'custom',
            config: { endpoint: (opts.baseUrl || 'http://127.0.0.1:8080/v1').replace(/\/$/, '') + '/chat/completions',
                model: opts.model || 'dry-run', reasoning: { effort: opts.reasoningEffort },
                ...(opts.maxTokens && { max_tokens: Number(opts.maxTokens) }) },
            secretRefs: opts.apiKey ? { apiKey: 'api_key_custom' } : {},
            mutationId: 'world-package-profile', expectedRevision: 0,
        });
        const provider = createProviderDispatcher({ directories, readSecret: () => opts.apiKey, logProviderTraffic: false });
        const attempts = [];
        for (let attempt = 1; attempt <= (opts.retries ?? 0) + 1; attempt++) {
            const records = testCase.records;
            const { runId } = state.queueUtilityRun({
                callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
                profileId: profile.id, expectedProfileRevision: profile.revision, mutationId: 'world-draft-' + attempt,
                expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
                intent: { kind: 'map-studio', task: 'world', records, instructions: '' },
            });
            if (opts.dryRun) {
                const { messages, tools } = state.getUtilityRun(runId);
                return { messages, tools };
            }
            let reasoning = '';
            const worker = new GenerationCoordinator(state, { chats, lore, directories, readSecret: () => opts.apiKey,
                provider: {
                    async* dispatch(...request) {
                        for await (const event of provider.dispatch(...request)) {
                            if (event.type === 'reasoning') reasoning += event.text;
                            yield event;
                        }
                    },
                },
            });
            await worker.waitForIdle();
            const run = state.getUtilityRun(runId);
            attempts.push({ status: run.status, output: run.output, reasoning });
            try {
                if (run.status !== 'succeeded') throw new Error(run.error?.message || run.status);
                const world = buildGeneratedWorld(records, run.output.content);
                const request = { ownerKey: 'harness', name: records.title, mutationId: 'install-' + attempt, world };
                const installed = installWorld(chats, lore, request);
                const repeated = installWorld(chats, lore, request);
                const chart = await worldRequest({ repository: state, lore }, { chatId: repeated.chatId, action: 'gm' });
                const { points } = markerLayout(chart.sites, '', chart.territories, null, chart.routes);
                const markers = [...points.values()];
                const distances = markers.flatMap((a, i) => markers.slice(i + 1).map(b => Math.hypot(a.x - b.x, a.y - b.y)));
                const gap = Math.min(...distances);
                const snapshot = { minimumMarkerGap: gap, territoryRadiusKm: chart.territories[0]?.radius,
                    sites: chart.sites.map(({ label, x, y, state }) => ({ label, x, y, state })),
                    routes: chart.routes.map(({ name, distance, from, to }) => ({ name, distance,
                        from: points.get(from)?.site.label, to: points.get(to)?.site.label })) };
                console.log(JSON.stringify({ attempt, snapshot }, null, 2));
                if (repeated.chatId !== installed.chatId || points.size !== world.sites.length
                    || chart.routes.length !== world.routes.length || gap < 45) {
                    throw new Error('Expected one installed campaign, every site and road, and 45 SVG units between markers.');
                }
                return { ok: true, firstShot: attempt === 1, rounds: attempt, lookups: 0, attempts, snapshot };
            } catch (error) {
                attempts.at(-1).error = error.message;
                console.log(`  Attempt ${attempt} rejected: ${error.message}\n${run.output?.content || '(no draft)'}`);
            }
        }
        return { ok: false, firstShot: false, rounds: attempts.length, lookups: 0, attempts };
    } finally {
        fixture.close();
    }
}

async function runAdventureCase(testCase, modelOpts) {
    const { baseUrl, apiKey, model, temperature, reasoningEffort, reasoningBudget, maxTokens, includeCot, openRouterProvider, usageTracker } = modelOpts;
    const callOpts = { baseUrl, apiKey, model, temperature, reasoningEffort, reasoningBudget, maxTokens, includeCot, openRouterProvider, usageTracker };
    const fixture = createAdventureFixture();
    const { state, lore, chat, directories } = fixture;
    const issues = [];
    const warnings = [];
    const reasoningLog = [];
    const t1Total = testCase.t1Count;
    const t2Total = t1Total * testCase.t2PerT1;
    const phases = [
        { phase: 'T1', count: t1Total },
        { phase: 'T2', count: t2Total },
    ];
    try {
        if (testCase.importedLocations?.length) {
            const ops = [];
            const idByLabel = new Map();
            for (const [idx, loc] of testCase.importedLocations.entries()) {
                const parentIdx = loc.parentLabel ? testCase.importedLocations.findIndex(x => x.label === loc.parentLabel) : -1;
                ops.push({
                    op: 'create',
                    book: 'Imported_Locations',
                    category: 'LOC',
                    label: loc.label,
                    keys: [loc.label],
                    ...(parentIdx >= 0 ? { parentId: `$created:${parentIdx}` } : {}),
                    fields: { Overview: loc.overview },
                });
                idByLabel.set(loc.label, idx);
            }
            lore.commitEntries({
                scopeId: chat.chatId,
                chatId: chat.chatId,
                mutationId: `seed-import-${crypto.randomUUID()}`,
                expectedScopeRevision: lore.getScopeState(chat.chatId).revision,
                operations: ops,
            });
        }
        for (const { phase, count } of phases) {
            let createdInPhase = 0;
            let batchIndex = 0;
            const batchCount = Math.ceil(count / ADVENTURE_ENTITY_BATCH_LIMIT);
            while (createdInPhase < count) {
                const batchSize = Math.min(ADVENTURE_ENTITY_BATCH_LIMIT, count - createdInPhase);
                const intent = {
                    kind: 'adventure-entities',
                    category: 'LOC',
                    count: batchSize,
                    genre: testCase.genre,
                    premise: testCase.premise,
                    worldMapTierPlan: { t1Count: t1Total, t2PerT1: testCase.t2PerT1, phase },
                    batchIndex,
                    batchCount,
                };
                const components = {
                    'campaign-config': state.getComponent('campaign', chat.chatId, 'campaign-config'),
                    tracker: state.getComponent('campaign', chat.chatId, 'tracker'),
                };
                const payload = buildAdventureEntitiesPayload(intent, {}, '', {
                    database: state.database, chatId: chat.chatId, components, inputRevisions: {},
                });
                const entityResp = await callModel(payload.messages, callOpts);
                if (entityResp.reasoning) reasoningLog.push({ stage: `${phase}_batch_${batchIndex}`, reasoning: entityResp.reasoning });
                const parsedBatch = parseGeneratedAdventureEntities(entityResp.content, payload.policy);
                if (phase === 'T1' && parsedBatch.entities.some(e => e.parentId)) {
                    issues.push(`T1 batch ${batchIndex} unexpectedly set parentId on a region.`);
                }
                if (phase === 'T2' && parsedBatch.entities.some(e => !e.parentId || /^\$batch:/.test(e.parentId))) {
                    issues.push(`T2 batch ${batchIndex} failed to use real committed T1 LOC:N parentId.`);
                }
                for (const ent of parsedBatch.entities) {
                    const ov = ent.fields.find(f => f.key === 'Overview')?.value || '';
                    if (HEDGE_RE.test(ov)) warnings.push(`Hedging in ${ent.label}: "${ov.match(HEDGE_RE)?.[0]}"`);
                }
                const scopeState = lore.getScopeState(chat.chatId);
                const commitInput = validateAdventureEntitiesCommitInput({
                    chatId: chat.chatId,
                    scopeId: chat.chatId,
                    expectedScopeRevision: scopeState.revision,
                    mutationId: `adv-${phase}-${batchIndex}-${crypto.randomUUID()}`,
                    entities: parsedBatch.entities,
                });
                const provider = {
                    async* dispatch(req) {
                        const geoResp = await callModel(req.messages, callOpts);
                        if (geoResp.reasoning) reasoningLog.push({ stage: `geo_${phase}_${batchIndex}`, reasoning: geoResp.reasoning });
                        lastGeoRaw = geoResp.content;
                        yield { type: 'delta', text: geoResp.content };
                        yield { type: 'done', finishReason: 'stop' };
                    },
                };
                let lastGeoRaw = '';
                try {
                    if (args.hybrid && !testCase.importedLocations?.length) {
                        const hintProvider = {
                            async* dispatch(req) {
                                const geoResp = await callModel(req.messages, callOpts);
                                if (geoResp.reasoning) reasoningLog.push({ stage: `hybrid_${phase}_${batchIndex}`, reasoning: geoResp.reasoning });
                                yield { type: 'delta', text: geoResp.content };
                                yield { type: 'done', finishReason: 'stop' };
                            },
                        };
                        const hybridPlan = await planHybridBatchGeometry(
                            { repository: state, lore, directories, readSecret: () => 'harness', provider: hintProvider },
                            { chatId: chat.chatId, phase, entities: parsedBatch.entities, premise: testCase.premise },
                        );
                        const ops = parsedBatch.entities.map((ent, idx) => ({
                            op: 'create',
                            book: 'Locations',
                            category: 'LOC',
                            label: ent.label,
                            keys: ent.keys,
                            parentId: hybridPlan.locations[`$batch:${idx}`].parentId,
                            extensions: hybridPlan.locations[`$batch:${idx}`].extensions,
                            fields: ent.fields,
                            content: ent.content,
                        }));
                        const curScope = lore.getScopeState(chat.chatId);
                        const activateWorld = !curScope.value.spatial;
                        const committed = lore.commitEntries({
                            scopeId: chat.chatId,
                            chatId: chat.chatId,
                            mutationId: `hybrid-${phase}-${batchIndex}-${crypto.randomUUID()}`,
                            expectedScopeRevision: curScope.revision,
                            operations: ops,
                            ...(activateWorld ? { activateWorld: true } : {}),
                            manualWorld: true,
                            geography: {
                                territories: hybridPlan.territories,
                                sites: hybridPlan.sites,
                                routes: [],
                            },
                        });
                        createdInPhase += committed.created.length;
                        batchIndex++;
                    } else {
                        const plan = await adventureGeography({ repository: state, lore, directories, readSecret: () => 'harness', provider }, commitInput);
                        const committed = state.commitAdventureEntities(commitInput, lore, plan);
                        createdInPhase += committed.created.length;
                        batchIndex++;
                    }
                } catch (err) {
                    issues.push(`${phase} batch ${batchIndex}: ${err.message}`);
                    if (lastGeoRaw) issues.push(`Raw geo response: ${lastGeoRaw.slice(0, 1200)}`);
                    return {
                        ok: false, issues, warnings, reportLines: [], summary: 'failed',
                        reasoning: reasoningLog.map(r => `[${r.stage}] ${r.reasoning}`).join('\n'),
                    };
                }
            }
        }
        const routeProvider = {
            async* dispatch(req) {
                const routeResp = await callModel(req.messages, callOpts);
                if (routeResp.reasoning) reasoningLog.push({ stage: 'planned_routes', reasoning: routeResp.reasoning });
                yield { type: 'delta', text: routeResp.content };
                yield { type: 'done', finishReason: 'stop' };
            },
        };
        const routeResult = await populatePlannedRoutes(
            { repository: state, lore, directories, readSecret: () => 'harness', provider: routeProvider },
            chat.chatId,
            { mutationId: `harness-routes-${crypto.randomUUID()}` },
        );
        const finalWorld = lore.getScopeState(chat.chatId).value.spatial;
        const rows = locationRows(state.database, chat.chatId);
        const report = inspectAdventureMap(finalWorld, rows);
        const byPair = new Map();
        for (const r of finalWorld.routes || []) {
            const key = [r.from, r.to].sort().join('/');
            if (!byPair.has(key)) byPair.set(key, []);
            byPair.get(key).push(r);
        }
        const labelById = new Map(rows.map(r => [r.id, r.label]));
        const routeCounts = { 1: 0, 2: 0, 3: 0 };
        for (const [key, list] of byPair.entries()) {
            const [a, b] = key.split('/');
            routeCounts[list.length] = (routeCounts[list.length] || 0) + 1;
            report.lines.push(`  Edge ${labelById.get(a)} <-> ${labelById.get(b)} (${list.length} route${list.length === 1 ? '' : 's'}):`);
            for (const r of list) {
                report.lines.push(`    - ${r.name} (${r.distance} km)${r.learned ? ` — ${r.learned}` : ''}`);
            }
        }
        warnings.push(...report.warnings);
        return {
            ok: issues.length === 0,
            issues,
            warnings,
            reportLines: report.lines,
            summary: `T1=${rows.filter(r => r.tier === 'T1').length}, T2=${rows.filter(r => r.tier === 'T2').length}, T3=${rows.filter(r => r.tier === 'T3').length}, routes=${finalWorld.routes?.length || 0} (1:${routeCounts[1]}/2:${routeCounts[2]}/3:${routeCounts[3]}, slots=${routeResult.slots?.length || 0})`,
            reasoning: reasoningLog.map(r => `[${r.stage}] ${r.reasoning}`).join('\n'),
        };
    } finally {
        fixture.close();
    }
}

async function discoverLocalModel(baseUrl, apiKey) {
    const url = `${baseUrl.replace(/\/+$/, '')}/models`;
    const headers = {};
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const response = await fetch(url, { headers });
    const raw = await response.text();
    if (!response.ok) throw new Error(`GET ${url} HTTP ${response.status}: ${raw.slice(0, 300)}`);
    const payload = JSON.parse(raw);
    const first = payload.data?.[0] || payload.models?.[0];
    const model = first?.id || first?.name;
    if (!model) throw new Error(`No loaded model found at ${url}.`);
    return { model, slots: payload.slots ?? first?.slots ?? first?.basalt?.slots ?? first?.meta?.slots ?? null, raw: payload };
}

async function callModelWithTools(messages, tools, opts) {
    const { url, headers, body, openRouter } = buildChatCompletionRequest({ ...opts, messages, tools });
    const payload = await postChatCompletions(url, headers, body, { openRouter });
    recordUsage(opts.usageTracker, payload.usage);
    const choice = payload.choices?.[0] || {};
    const message = choice.message || {};
    const toolCalls = Array.isArray(message.tool_calls)
        ? message.tool_calls.map((tc, idx) => ({
            id: tc.id || `call-${idx}`,
            name: tc.function?.name || '',
            arguments: typeof tc.function?.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function?.arguments ?? {}),
        }))
        : [];
    const providerContinuity = Array.isArray(message.reasoning_details) && message.reasoning_details.length
        ? { reasoningDetails: message.reasoning_details }
        : !openRouter && message.reasoning_content ? { reasoningText: message.reasoning_content } : undefined;
    return {
        content: typeof message.content === 'string' ? message.content : '',
        reasoning: extractMessageReasoning(message),
        toolCalls,
        finishReason: choice.finish_reason || 'stop',
        completionTokens: payload.usage?.completion_tokens,
        ...(providerContinuity ? { providerContinuity } : {}),
    };
}

function pairMatches(route, idA, idB) {
    if (!route || !idA || !idB) return false;
    return (route.from === idA && route.to === idB) || (route.from === idB && route.to === idA);
}

function straightLineKm(world, idA, idB) {
    const a = world?.sites?.[idA];
    const b = world?.sites?.[idB];
    if (!a || !b) return NaN;
    return relativePosition(a, b).distance;
}

function getEntryOverview(entryRow) {
    if (!entryRow) return '';
    const field = (entryRow.fields || []).find(f => /^overview$/i.test(f.key));
    return String(field?.value || entryRow.entry?.content || '').trim();
}

function coordsToPlacement(anchorRef, anchorXY, targetXY) {
    const dx = targetXY.x - anchorXY.x;
    const dy = targetXY.y - anchorXY.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) return { relativeTo: anchorRef };
    const bearing = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
    return { relativeTo: anchorRef, bearing, distance: dist, unit: 'km' };
}

function evaluateLiveWorldbuildCase({ rows, entriesById, world, seedIds }, { targetSite, requireNewT1, minT1OverviewChars }) {
    const issues = [];
    const warnings = [];
    const newT1s = rows.filter(r => !seedIds.has(r.label) && r.tier === 'T1');
    const newT2s = rows.filter(r => !seedIds.has(r.label) && r.tier === 'T2');
    const circles = world ? territoryGeometry(world, rows) : {};
    if (requireNewT1 && !newT1s.length) issues.push('Missing backfilled T1 territory on empty world.');
    const siteRow = rows.find(r => r.label.toLowerCase() === targetSite.toLowerCase());
    if (!siteRow) issues.push(`Missing target T2 site "${targetSite}".`);
    else {
        if (siteRow.tier !== 'T2') issues.push(`"${targetSite}" tier=${siteRow.tier}, expected T2.`);
        const parentRow = rows.find(r => r.id === siteRow.parentId);
        if (!parentRow || parentRow.tier !== 'T1') issues.push(`"${targetSite}" must have a T1 parent (got ${siteRow.parentId || 'null'}).`);
        const site = world?.sites?.[siteRow.id];
        if (!site) issues.push(`"${targetSite}" not placed in world.sites.`);
        else {
            if (site.state !== 'visited') issues.push(`"${targetSite}" state=${site.state}, expected visited.`);
            const parentCircle = parentRow ? circles[parentRow.id] : null;
            if (!parentCircle || !(parentCircle.radius > 0)) issues.push(`Parent T1 for "${targetSite}" missing positive radius.`);
            else {
                const d = relativePosition(parentCircle, site).distance;
                if (d > parentCircle.radius + 1e-6) issues.push(`"${targetSite}" outside parent ${parentRow.label} (${d.toFixed(2)} > ${parentCircle.radius} km).`);
            }
        }
    }
    for (const r of rows) {
        if (seedIds.has(r.label)) continue;
        const ov = getEntryOverview(entriesById.get(r.id));
        if (!ov) issues.push(`Empty Overview on ${r.label}.`);
        else {
            const hedge = ov.match(HEDGE_RE);
            if (hedge) issues.push(`Hedging phrase on ${r.label}: "${hedge[0]}".`);
            if (r.tier === 'T1' && ov.length < minT1OverviewChars) issues.push(`Thin T1 Overview on ${r.label} (${ov.length}ch < ${minT1OverviewChars}).`);
            if (r.tier === 'T2' && ov.length < 60) issues.push(`Thin T2 Overview on ${r.label} (${ov.length}ch < 60).`);
        }
    }
    return {
        ok: issues.length === 0,
        issues,
        warnings,
        summary: `newT1=${newT1s.length}, newT2=${newT2s.length}, site=${siteRow ? `${siteRow.tier}/${world?.sites?.[siteRow.id]?.state}` : 'missing'}`,
    };
}

function createLiveLorebookFixture(seedMessages = [], pcBio = '') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-live-la-harness-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify({ api_key_openai: 'harness' }));
    const app = new AppStateRepository(root);
    const lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
    const chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
    const state = new MultihogRepository(root);
    const chat = chats.createChat({
        kind: 'character',
        ownerKey: 'harness',
        name: 'Live Spatial LA Harness',
        mutationId: 'create',
        messages: seedMessages,
    });
    const commitSettings = (operations, mutationId) => {
        const groups = new Map();
        for (const operation of operations) {
            const owner = stateAuthorityForKey(operation.path.split('.')[0]);
            if (!owner) throw new Error(`Unassigned setting key ${operation.path}`);
            if (!groups.has(owner)) groups.set(owner, []);
            groups.get(owner).push(operation);
        }
        for (const [owner, ownedOperations] of groups) {
            const scope = owner === MULTIHOG_COMPONENTS.GLOBAL_CONFIG ? 'global' : 'campaign';
            const scopeId = scope === 'global' ? 'current' : chat.chatId;
            const current = state.getComponent(scope, scopeId, owner);
            state.commitComponent({
                scope,
                scopeId,
                component: owner,
                expectedRevision: current.revision,
                mutationId: `${mutationId}-${owner}`,
                operations: ownedOperations,
            });
        }
    };
    const cfg = state.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG);
    commitSettings([
        { type: 'set', path: 'enabled', value: true },
        { type: 'set', path: 'routerEnabled', value: true },
        { type: 'set', path: 'routerRunEvery', value: 1 },
        { type: 'set', path: 'routerMaxTurns', value: 6 },
        { type: 'set', path: 'syspromptModules', value: { ...cfg.value.syspromptModules, world_maps: true } },
    ], 'live-la-config');
    if (seedMessages.length) {
        const sched = state.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.SCHEDULER);
        state.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: MULTIHOG_COMPONENTS.SCHEDULER,
            expectedRevision: sched.revision,
            mutationId: 'seed-watermark',
            operations: [{ type: 'set', path: 'routerLastRunChatLength', value: seedMessages.length }],
        });
    }
    if (pcBio) {
        const tracker = state.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        state.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: tracker.revision,
            mutationId: 'seed-pc-bio',
            operations: [{ type: 'set', path: 'playerCharacter', value: { bio: pcBio } }],
        });
    }
    const profile = state.saveGenerationProfile({
        name: 'Harness',
        provider: 'openai',
        config: { model: 'harness-model' },
        secretRefs: { apiKey: 'api_key_openai' },
        mutationId: 'prof',
        expectedRevision: 0,
    });
    return {
        directories, app, lore, chats, state, chat, profile,
        close() {
            state.close(); chats.close(); lore.close(); app.close();
            fs.rmSync(root, { recursive: true, force: true });
        },
    };
}

function seedLiveWorld(lore, chatId, seed) {
    const ops = [];
    const createdRefs = new Map();
    const coordsByLabel = new Map();
    const territories = [];
    const sites = [];
    let anchorRef = null;
    let anchorXY = null;
    for (const t of seed.territories || []) {
        const ref = `$created:${ops.length}`;
        ops.push({
            op: 'create',
            book: 'Locations',
            category: 'LOC',
            label: t.label,
            keys: [t.label],
            extensions: { locationTier: 'T1', provisionalName: Boolean(t.provisional) },
            fields: { Overview: t.overview },
            content: '',
        });
        createdRefs.set(t.label, ref);
        coordsByLabel.set(t.label, { x: t.x, y: t.y });
        if (!anchorRef) {
            territories.push({ id: ref, radius: t.radius, unit: 'km', state: t.state || 'hidden' });
            anchorRef = ref;
            anchorXY = { x: t.x, y: t.y };
        } else {
            territories.push({ id: ref, placement: coordsToPlacement(anchorRef, anchorXY, t), radius: t.radius, unit: 'km', state: t.state || 'hidden' });
        }
    }
    for (const s of seed.sites || []) {
        const ref = `$created:${ops.length}`;
        const parentRef = s.parent ? createdRefs.get(s.parent) : undefined;
        ops.push({
            op: 'create',
            book: 'Locations',
            category: 'LOC',
            label: s.label,
            keys: [s.label],
            ...(parentRef ? { parentId: parentRef } : {}),
            extensions: { locationTier: 'T2', provisionalName: Boolean(s.provisional) },
            fields: { Overview: s.overview },
            content: '',
        });
        createdRefs.set(s.label, ref);
        coordsByLabel.set(s.label, { x: s.x, y: s.y });
        if (!anchorRef) {
            sites.push({ id: ref, state: s.state || 'hidden', ...(s.learned ? { learned: s.learned } : {}) });
            anchorRef = ref;
            anchorXY = { x: s.x, y: s.y };
        } else {
            sites.push({ id: ref, placement: coordsToPlacement(anchorRef, anchorXY, s), state: s.state || 'hidden', ...(s.learned ? { learned: s.learned } : {}) });
        }
    }
    const routes = (seed.routes || []).map(r => ({
        from: createdRefs.get(r.from),
        to: createdRefs.get(r.to),
        name: r.name,
        distance: r.distance,
        unit: r.unit || 'km',
        known: Boolean(r.known),
        ...(r.bends ? { bends: r.bends } : {}),
        ...(r.learned ? { learned: r.learned } : {}),
    }));
    const scopeState = seed.activateSeed
        ? { ...lore.getScopeState(chatId).value, activeRouterKeys: [...createdRefs.values()] }
        : undefined;
    const result = lore.commitEntries({
        scopeId: chatId,
        chatId,
        mutationId: `seed-live-world-${crypto.randomUUID()}`,
        expectedScopeRevision: lore.getScopeState(chatId).revision,
        operations: ops,
        geography: { territories, sites, routes },
        ...(scopeState ? { scopeState } : {}),
        activateWorld: true,
        manualWorld: true,
    });
    const seedIds = new Map();
    const allSeedLocs = [...(seed.territories || []), ...(seed.sites || [])];
    allSeedLocs.forEach((loc, idx) => seedIds.set(loc.label, result.created[idx].id));
    return seedIds;
}

function checkSpatialPayload(messages, playerView = false) {
    for (const { content } of messages) {
        if (typeof content !== 'string') continue;
        if (/"(?:(?:position|sites|territories)Km|x|y)"\s*:/.test(content)) throw new Error('Spatial prompt or tool result contains grid fields.');
        if (playerView && /Violet Vault/i.test(content)) throw new Error(`Narrator received an unrevealed site in ${content.slice(0, 60)} … ${content.match(/.{0,80}Violet Vault.{0,80}/i)[0]}`);
    }
}

async function runLiveLorebookCase(testCase, opts) {
    const {
        baseUrl, apiKey, model, temperature, reasoningEffort, reasoningBudget,
        maxTokens, includeCot, openRouterProvider, usageTracker, retries = 1, dryRun = false,
    } = opts;
    const fixture = createLiveLorebookFixture(testCase.seedMessages || [], testCase.pcBio || '');
    const { state, lore, chats, chat, profile, directories } = fixture;
    const turnLogs = [];
    const reasoningLog = [];
    try {
        const hasSeed = Boolean(testCase.seed && (testCase.seed.territories?.length || testCase.seed.sites?.length));
        const seedIds = hasSeed ? seedLiveWorld(lore, chat.chatId, testCase.seed) : new Map();
        const innId = testCase.autonomous ? seedIds.get('Lantern Inn') : null;
        const parentId = testCase.autonomous ? seedIds.get('Karrow Vale') : null;
        if (testCase.autonomous) {
            state.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: MULTIHOG_COMPONENTS.TRACKER,
                expectedRevision: state.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).revision, mutationId: 'clock',
                operations: [{ type: 'set', path: 'currentMemo', value: '[TIME]\nCurrent Time: 06:00 AM, Day 2\n[/TIME]' }] });
            lore.commitEntries({ scopeId: chat.chatId, mutationId: 'inn-fixture', operations: [
                { op: 'append', id: innId, content: '[Day 1] The keeper opened the inn.' },
                { op: 'setFields', id: innId, patch: { Secrets: 'A hidden tunnel leaves the cellar.' } },
                { op: 'setMap', id: innId, document: { version: 3, site: 'Lantern Inn', kind: 'SETTLEMENT', areas: [
                    { id: 'taproom', name: 'Taproom', knowledge: 'KNOWN', geometry: ['Oak roof above a busy taproom.'], connections: [] },
                ], assets: [] } },
            ] });
        }
        for (const [turnIndex, turn] of testCase.turns.entries()) {
            const liveChat = chats.getChat(chat.chatId);
            let overviewSnapshot;
            if (testCase.autonomous) {
                chats.queueEvolutionTask({ chatId: chat.chatId, expectedRevision: liveChat.revision,
                    loadToken: liveChat.loadToken, profileId: profile.id, expectedProfileRevision: profile.revision,
                    mutationId: turn.name, options: { siteIds: [innId], lookback: 0, advanceMinutes: 240 } });
                const evolution = state.claimNextJob({ kinds: ['map-evolution'] });
                await executeMapEvolutionJob({ repository: state, chats, lore, job: evolution, directories, readSecret: () => 'harness',
                    provider: { async* dispatch() {
                        const committedTurn = turn.fact ? { operation_id: turn.name, operations: [{
                            op: 'SET_AREA', area_id: 'taproom', geometry_append: [turn.fact], evidence: 'EVOLVED', cause: turn.fact,
                        }] } : { noop: true };
                        yield { type: 'delta', text: JSON.stringify(committedTurn) };
                    } } });
                const snapshot = () => {
                    const [inn, parent] = lore.readEntries([innId, parentId]);
                    return { overview: getEntryOverview(inn), chronicle: inn.entry.content,
                        fields: inn.fields.filter(field => field.key !== 'Overview'), parent, map: lore.getMap(innId).document };
                };
                const before = snapshot();
                overviewSnapshot = () => {
                    const { overview, ...after } = snapshot();
                    const { overview: prior, ...unchanged } = before;
                    return { name: turn.name, change: turn.change, before: prior, after: overview,
                        preserved: JSON.stringify(after) === JSON.stringify(unchanged) };
                };
            } else {
                const queued = chats.queueGeneration({
                    chatId: chat.chatId,
                    expectedRevision: liveChat.revision,
                    loadToken: liveChat.loadToken,
                    mutationId: `live-queue-${turnIndex}-${crypto.randomUUID()}`,
                    profileId: profile.id,
                    userMessage: { name: 'Player', is_user: true, mes: turn.user },
                });
                const pre = state.claimNextJob();
                state.completeJob({ jobId: pre.id, leaseToken: pre.leaseToken });
                new GenerationCoordinator(state).runOnce();
                const narrator = state.claimNextJob({ kinds: ['narrator'], leaseMs: 5 * 60 * 1000 });
                chats.finalizeGeneration({
                    runId: queued.runId,
                    jobId: narrator.id,
                    leaseToken: narrator.leaseToken,
                    mutationId: `live-finalize-${turnIndex}-${crypto.randomUUID()}`,
                    payload: { name: 'Narrator', is_user: false, mes: turn.narrator },
                });
                state.database.prepare('UPDATE multihog_generation_jobs SET status = \'succeeded\' WHERE run_id = ? AND kind <> \'lorebook-agent\'')
                    .run(queued.runId);
            }
            const job = state.claimNextJob({ kinds: ['lorebook-agent'], leaseMs: 3 * 60 * 1000 });
            if (testCase.autonomous && !turn.fact && !job) {
                turnLogs.push({ turn: turnIndex + 1, succeeded: true, firstShotOk: true, attempts: 0,
                    toolRounds: 0, attemptErrors: [], overview: overviewSnapshot() });
                continue;
            }
            if (!job) throw new Error(`Turn ${turnIndex + 1}: failed to claim lorebook-agent job.`);

            let currentJob = job;
            let succeeded = false;
            let usedNeighborhood = false;
            const lookupCalls = { neighborhood: 0, read_entry: 0, grep_lore: 0 };
            let totalRounds = 0;
            const attemptErrors = [];
            const attemptCalls = [];
            let dryRunCapture = null;
            let attempt = 0;
            const maxAttempts = dryRun ? 1 : 1 + Math.max(0, retries);

            while (attempt < maxAttempts) {
                attempt++;
                let round = 0;
                const provider = {
                    async* dispatch(req) {
                        if (testCase.suite === 'reasoning') checkSpatialPayload(req.messages);
                        if (dryRun) {
                            dryRunCapture = { messages: req.messages, tools: req.tools };
                            throw Object.assign(new Error('dry run captured'), { code: 'DRY_RUN_CAPTURED' });
                        }
                        round++;
                        totalRounds++;
                        const resp = await callModelWithTools(req.messages, req.tools, {
                            baseUrl, apiKey, model, temperature, reasoningEffort, reasoningBudget,
                            maxTokens, includeCot, openRouterProvider, usageTracker,
                        });
                        if (resp.reasoning) {
                            reasoningLog.push({ turn: turnIndex + 1, attempt, round, reasoning: resp.reasoning });
                        }
                        for (const tc of resp.toolCalls) {
                            if (tc.name === 'neighborhood') usedNeighborhood = true;
                            if (Object.hasOwn(lookupCalls, tc.name)) lookupCalls[tc.name]++;
                        }
                        attemptCalls.push({ attempt, round, toolCalls: resp.toolCalls, content: resp.content, finishReason: resp.finishReason });
                        if (resp.content) yield { type: 'delta', text: resp.content };
                        for (const tc of resp.toolCalls) {
                            yield { type: 'tool_call', id: tc.id, name: tc.name, arguments: tc.arguments };
                        }
                        yield {
                            type: 'done',
                            finishReason: resp.finishReason,
                            ...(resp.providerContinuity ? { providerContinuity: resp.providerContinuity } : {}),
                        };
                    },
                };
                try {
                    await executeLorebookAgentJob({
                        repository: state, chats, lore, job: currentJob, provider, directories, readSecret: () => 'harness',
                    });
                    succeeded = true;
                    break;
                } catch (err) {
                    if (dryRun && dryRunCapture) {
                        return { dryRunCapture };
                    }
                    attemptErrors.push({ attempt, code: err.code || 'ERROR', message: err.message, rejectedCall: err.rejectedCall || null });
                    if (testCase.autonomous) state.completeJob({ jobId: currentJob.id, leaseToken: currentJob.leaseToken,
                        error: { code: err.code || 'ERROR', message: err.message, validation: err.details }, rejectedCall: err.rejectedCall });
                    const retryable = ['LOREBOOK_AGENT_INVALID_ACTION', 'LOREBOOK_AGENT_NO_ACTION', 'LOREBOOK_AGENT_OUTPUT_LIMIT'].includes(err.code);
                    if (!retryable || attempt >= maxAttempts) break;
                    if (testCase.autonomous) {
                        state.retryGeneration(job.runId);
                        currentJob = state.claimNextJob({ kinds: ['lorebook-agent'], leaseMs: 3 * 60 * 1000 });
                        if (!currentJob) break;
                        continue;
                    }
                    currentJob = {
                        ...job,
                        error: { code: err.code, message: err.message },
                        rejectedCall: err.rejectedCall,
                    };
                }
            }
            turnLogs.push({
                turn: turnIndex + 1,
                attempts: attempt,
                firstShotOk: succeeded && attempt === 1,
                succeeded,
                toolRounds: totalRounds,
                ...(testCase.suite === 'reasoning' ? { positions: lore.getScopeState(chat.chatId).value.spatial.sites } : {}),
                usedNeighborhood,
                lookupCalls,
                attemptErrors,
                attemptCalls,
                ...(overviewSnapshot ? { overview: overviewSnapshot() } : {}),
            });
            if (!succeeded) break;
        }

        const rows = locationRows(state.database, chat.chatId);
        const entriesById = new Map(lore.readEntries(rows.map(r => r.id)).map(e => [e.id, e]));
        const world = lore.getScopeState(chat.chatId).value.spatial;
        const evalResult = testCase.evaluate({ rows, entriesById, world, seedIds, turnLogs });
        const issues = [...evalResult.issues];
        const warnings = [...evalResult.warnings];
        for (const tl of turnLogs) {
            if (!tl.succeeded) {
                const last = tl.attemptErrors.at(-1);
                issues.push(`Turn ${tl.turn} failed after ${tl.attempts} attempt(s): [${last?.code}] ${last?.message}`);
            }
        }
        const reportLines = [];
        const circles = world ? territoryGeometry(world, rows) : {};
        const labelById = new Map(rows.map(r => [r.id, r.label]));
        for (const tl of turnLogs) {
            const lc = tl.lookupCalls || { neighborhood: 0, read_entry: 0, grep_lore: 0 };
            reportLines.push(`  Turn ${tl.turn}: ok=${tl.succeeded}, firstShot=${tl.firstShotOk}, attempts=${tl.attempts}, rounds=${tl.toolRounds}, lookups=nb:${lc.neighborhood},read:${lc.read_entry},grep:${lc.grep_lore}`);
            if (tl.overview) reportLines.push(`    ${JSON.stringify(tl.overview)}`);
            for (const err of tl.attemptErrors) {
                reportLines.push(`    ! Attempt ${err.attempt} [${err.code}]: ${err.message}`);
                if (err.rejectedCall) {
                    reportLines.push(`    ! Attempt ${err.attempt} rejectedCall: ${err.rejectedCall}`);
                }
            }
        }
        for (const r of rows) {
            const tag = seedIds.has(r.label) ? 'seed' : 'NEW';
            const ovLen = getEntryOverview(entriesById.get(r.id)).length;
            if (r.tier === 'T1') {
                const c = circles[r.id];
                reportLines.push(`  [${tag}] T1 ${r.id} ${r.label} (prov=${Boolean(r.provisional)}, ov=${ovLen}ch): center=(${c?.x?.toFixed(1)}, ${c?.y?.toFixed(1)}) r=${c?.radius}km state=${c?.state || '-'}`);
            } else if (r.tier === 'T2') {
                const p = world?.sites?.[r.id];
                const pc = r.parentId ? circles[r.parentId] : null;
                const d = p && pc ? relativePosition(pc, p).distance.toFixed(2) : '?';
                reportLines.push(`  [${tag}] T2 ${r.id} ${r.label} (parent=${labelById.get(r.parentId) || r.parentId}, prov=${Boolean(r.provisional)}, ov=${ovLen}ch): (${p?.x?.toFixed(1)}, ${p?.y?.toFixed(1)}) dCenter=${d}/${pc?.radius ?? '?'}km state=${p?.state || '-'}`);
            } else {
                reportLines.push(`  [${tag}] T3 ${r.id} ${r.label} (parent=${labelById.get(r.parentId) || r.parentId}, ov=${ovLen}ch)`);
            }
        }
        for (const route of world?.routes || []) {
            const direct = straightLineKm(world, route.from, route.to);
            reportLines.push(`  Route "${route.name}": ${labelById.get(route.from) || route.from} <-> ${labelById.get(route.to) || route.to}, dist=${route.distance}km (direct=${direct.toFixed(2)}km), known=${route.known}${route.learned ? ` — ${route.learned}` : ''}`);
        }
        const totalTurns = turnLogs.length;
        const firstShots = turnLogs.filter(t => t.firstShotOk).length;
        const nbCount = turnLogs.reduce((sum, t) => sum + (t.lookupCalls?.neighborhood || 0), 0);
        const readCount = turnLogs.reduce((sum, t) => sum + (t.lookupCalls?.read_entry || 0), 0);
        const grepCount = turnLogs.reduce((sum, t) => sum + (t.lookupCalls?.grep_lore || 0), 0);
        const caseFirstShot = issues.length === 0 && totalTurns > 0 && firstShots === totalTurns;
        const caseRetryRecovered = issues.length === 0 && totalTurns > 0 && firstShots < totalTurns;
        return {
            ok: issues.length === 0,
            firstShot: caseFirstShot,
            retryRecovered: caseRetryRecovered,
            issues,
            warnings,
            reportLines,
            turnLogs,
            summary: `${evalResult.summary}; turns=${totalTurns}, firstShot=${firstShots}/${totalTurns}, lookups=nb:${nbCount},read:${readCount},grep:${grepCount}`,
            reasoning: reasoningLog.map(r => `[T${r.turn} A${r.attempt} R${r.round}] ${r.reasoning}`).join('\n'),
            snapshot: { rows, world },
        };
    } finally {
        fixture.close();
    }
}

function createRelaySeed() {
    return {
        seedMessages: [
            {
                name: 'Narrator',
                is_user: false,
                mes: 'Late afternoon settles over Karrow Ford as coal-smoke drifts from the tanneries toward the Silt River bridgehead. Wagons rumble past the palisade gates along the War-Tithe Road, and lanterns are being lit inside the Rusty Plough tavern.\n\n(Location: Karrow Vale, Karrow Ford)',
            },
        ],
        seed: {
            activateSeed: true,
            territories: [
                { label: 'Karrow Vale', x: 0, y: 0, radius: 20, state: 'visited', overview: 'Broad lowland valley centered on the Silt River crossing, bordered by peat fens to the east, timber ridges to the north, and low marshes stretching south.' },
            ],
            sites: [
                { label: 'Karrow Ford', parent: 'Karrow Vale', x: 0, y: 0, state: 'visited', overview: 'A palisaded river town built around the Silt River\'s only dry stone crossing for forty leagues, with mills, tanneries, stables, a market square, and the Rusty Plough tavern.' },
                { label: 'The Ninefold Barrows', parent: 'Karrow Vale', x: 11, y: 2, state: 'located', overview: 'Nine turf-capped burial mounds ringing a peat moor east of Karrow Ford along the War-Tithe Road.' },
            ],
            routes: [
                { from: 'Karrow Ford', to: 'The Ninefold Barrows', name: 'War-Tithe Road', distance: 14, known: true, learned: 'Well-trod dirt road looping slightly north around the fen.' },
            ],
        },
    };
}

const ROUTE_TERM_RE = /\b(road|trail|track|path|pass|causeway|towpath|pike|highway|turnpike|way|saltway|ford|ferry|bridge|plankway|switchback|ridgeway|drove|lane|footpath|cart-track|mule-track|river route|wagon road|caravan route|shortcut|back-trail|byway)\b/gi;
const DISTANCE_TERM_RE = /\b(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|half(?:\s+a)?|couple(?:\s+of)?|several|few)\s*(?:km|kilometers?|kilometres?|mi|miles?|leagues?|hours?|days?|nights?|afternoons?|mornings?|marches?)\b/gi;
const DIRECTION_TERM_RE = /\b(north(?:east|west|ern)?|south(?:east|west|ern)?|east(?:ern|ward)?|west(?:ern|ward)?|northward|southward|uphill|upriver|downriver|downstream|upstream|beyond the (?:ridge|rim|hills|river|border|marsh|fen)|past the (?:ridge|gate|bridge|river|fork))\b/gi;
const LEAK_TERM_RE = /\b(?:T[123]|LOC:\d+|NPC:\d+|WI:\d+|EVENT:\d+)\b/g;

function uniqueMatches(text, regex) {
    return [...new Set([...String(text || '').matchAll(regex)].map(m => m[0]))];
}

function analyzeNarratorProse(prose) {
    const raw = String(prose || '');
    const footerMatch = raw.match(/\(Location:\s*([^)]+)\)/i);
    const footer = footerMatch ? footerMatch[1].trim() : null;
    const isOpenCountry = Boolean(footer && /\[OPEN\]/i.test(footer));
    const matchedRouteTerms = uniqueMatches(raw, ROUTE_TERM_RE);
    const matchedDistanceTerms = uniqueMatches(raw, DISTANCE_TERM_RE);
    const matchedDirectionTerms = uniqueMatches(raw, DIRECTION_TERM_RE);
    const leakedTierOrId = uniqueMatches(raw, LEAK_TERM_RE);
    return {
        footer,
        hasFooter: Boolean(footer),
        isOpenCountry,
        hasRouteCorridor: matchedRouteTerms.length > 0,
        hasDistanceOrTravelTime: matchedDistanceTerms.length > 0,
        hasBearingOrDirection: matchedDirectionTerms.length > 0,
        matchedRouteTerms,
        matchedDistanceTerms,
        matchedDirectionTerms,
        leakedTierOrId,
        proseLength: raw.length,
    };
}

const WATCHTOWERS = /^(the )?nine watchtowers$/i;
const CUTTERS_RUN = /\bcutter['’]s run\b/i;

function checkDistanceUnitDrift(prose, routes) {
    const warnings = [];
    const text = String(prose || '');
    const milesMatches = [...text.matchAll(/\b(\d+(?:\.\d+)?)(?:-odd)?\s*(?:miles?|mi\b)/gi)];
    for (const m of milesMatches) {
        const val = Number(m[1]);
        if (!Number.isFinite(val)) continue;
        const matchedRoute = (routes || []).find(r => r.known && Math.abs(r.distance - val) < 0.6 && r.distance >= 3);
        if (matchedRoute) {
            warnings.push(`Possible km-as-miles drift: prose says "${m[0]}" matching stored route "${matchedRoute.name}" (${matchedRoute.distance} km).`);
        }
    }
    return warnings;
}

function atWatchtowers(current) {
    return Boolean(current?.site && (WATCHTOWERS.test(current.site)
        || current.regions?.some(region => WATCHTOWERS.test(region))));
}

// A named shortcut may be any leg of the journey. Reject spurs that require
// doubling back, and check the visible first and last legs at each endpoint.
function shortcutPath(routes, from, to, shortcut, seen = new Set(), used = false) {
    if (!to || seen.has(from)) return null;
    if (from === to) return used ? [] : null;
    seen.add(from);
    for (const edge of routes) {
        if (!edge.known || (edge.from !== from && edge.to !== from)) continue;
        const next = edge.from === from ? edge.to : edge.from;
        const tail = shortcutPath(routes, next, to, shortcut, seen, used || edge === shortcut);
        if (tail) return [edge, ...tail];
    }
    seen.delete(from);
    return null;
}

function checkRoundTrip(logs, homeId) {
    const issues = [];
    const directions = logs.find(t => t.leg === 'directions');
    const outbound = logs.filter(t => t.leg === 'out');
    const inbound = logs.filter(t => t.leg === 'back');
    const arrival = outbound.at(-1);
    if (!atWatchtowers(arrival?.after?.current)) issues.push('Did not reach the Nine Watchtowers within three travel turns.');
    else if (arrival.destinationState !== 'visited') issues.push('Arrival did not mark the towers visited.');
    if (directions?.after?.current?.site !== arrival?.after?.current?.site || !directions?.narratorCheck.hasBearingOrDirection) {
        issues.push('Return directions missing a bearing or changed the occupied site.');
    }
    if (inbound.at(-1)?.after?.current?.site !== 'Karrow Ford') issues.push('Return to Karrow Ford not verified.');
    const trail = logs[1]?.routes.find(r => CUTTERS_RUN.test(r.name));
    for (const t of logs) {
        if (!t.sceneDelivered) issues.push(`Turn ${t.turn}: could not verify projected scene in Narrator prompt.`);
        if (!t.narratorCheck.hasFooter) issues.push(`Turn ${t.turn}: no location footer, projected occupancy may be stale (finish=${t.narratorFinish || 'unknown'}).`);
        if (!t.leg && (t.after?.current?.site !== 'Karrow Ford' || t.destinationState === 'visited')) {
            issues.push(`Turn ${t.turn}: asking for information changed occupancy or marked the towers visited.`);
        }
        if (t.turn < 2) continue;
        const matches = t.routes.filter(r => CUTTERS_RUN.test(r.name));
        const route = matches[0];
        if (matches.length !== 1 || !route.known || route.id !== trail?.id || route.distance !== trail?.distance) {
            issues.push(`Turn ${t.turn}: expected one stable known shortcut, found ${matches.length} (known=${route?.known}, distance=${route?.distance}km).`);
            continue;
        }
        const tower = t.destinationId || arrival?.destinationId;
        const path = shortcutPath(t.routes, homeId, tower, route);
        if (!path) {
            issues.push(`Turn ${t.turn}: no known path from Karrow Ford through the shortcut to the towers.`);
            continue;
        }
        const site = t.after?.current?.site;
        const local = site === 'Karrow Ford' ? path[0] : atWatchtowers(t.after?.current) ? path.at(-1) : null;
        if (local && !t.after.roads?.some(([name]) => name === local.name)) {
            issues.push(`Turn ${t.turn}: ${local.name} absent from projected roads at ${site}.`);
        }
    }
    return issues;
}

async function runRelayCase(testCase, opts) {
    const {
        baseUrl, apiKey, model, narratorModel, agentModel, temperature, reasoningEffort, reasoningBudget,
        maxTokens, includeCot, openRouterProvider, usageTracker, retries = 1, dryRun = false,
    } = opts;
    const stage1Model = narratorModel || model;
    const stage2Model = agentModel || model;
    const fixture = createLiveLorebookFixture(testCase.seedMessages || [], testCase.pcBio || '');
    const { state, app, lore, chats, chat, profile, directories } = fixture;
    const turnLogs = [];
    const reasoningLog = [];
    try {
        const seedIds = seedLiveWorld(lore, chat.chatId, testCase.seed);
        if (testCase.routedHiddenSite) {
            const scope = lore.getScopeState(chat.chatId);
            lore.saveScopeState({
                scopeId: chat.chatId, chatId: chat.chatId, mutationId: 'stale-router',
                expectedRevision: scope.revision,
                state: { ...scope.value, activeRouterKeys: [seedIds.get(testCase.routedHiddenSite)] },
            });
        }
        if (testCase.contact) {
            const { buildJourneyFromDeparture } = await import('../public/scripts/extensions/multihog/map-transit-lib.js');
            const [road] = lore.getScopeState(chat.chatId).value.spatial.routes;
            const riders = buildJourneyFromDeparture({
                carrier: { entity_id: crypto.randomUUID(), name: 'mounted lancers', count: 8 },
                fromSiteId: road.to, toSiteId: road.from, routeId: road.id, distanceKm: road.distance,
                purpose: 'Deliver the forged warrant to Indigo.', travelMinutes: 150,
            }, { departedAtMinutes: testCase.riderDeparture ?? 390, arrivesAtMinutes: (testCase.riderDeparture ?? 390) + 150, routeName: road.name });
            state.commitComponent({
                scope: 'campaign', scopeId: chat.chatId, component: 'map', mutationId: 'travel-riders',
                expectedRevision: state.getComponent('campaign', chat.chatId, 'map').revision,
                operations: [{ type: 'set', path: 'mapEvolutionJourneys', value: [riders] }],
            });
        }
        if (testCase.travel) {
            state.commitComponent({
                scope: 'campaign', scopeId: chat.chatId, component: 'tracker', mutationId: 'travel-clock',
                expectedRevision: state.getComponent('campaign', chat.chatId, 'tracker').revision,
                operations: [{ type: 'set', path: 'currentMemo', value: '[TIME]\nDay 1, 08:00\n[/TIME]' }],
            });
        }
        const seedLabels = new Set(seedIds.keys());
        let prevRowIds = new Set(locationRows(state.database, chat.chatId).map(r => r.id));
        const seedRouteIds = new Set((lore.getScopeState(chat.chatId).value.spatial?.routes || []).map(r => r.id));
        let prevRouteIds = seedRouteIds;
        let evictionActive = false;
        const priorProseSnippets = [];

        const turns = [...testCase.turns];
        const scene = messages => spatialScene(state.database, chat.chatId, lore.getScopeState(chat.chatId).value.spatial, messages);
        for (const [turnIndex, turn] of turns.entries()) {
            if (testCase.evictHistoryBeforeLeg && turn.leg === testCase.evictHistoryBeforeLeg && !evictionActive) {
                evictionActive = true;
                const existingRev = state.database.prepare(
                    'SELECT revision FROM documents WHERE document_type = \'native-settings\' AND document_key = \'current\'',
                ).get()?.revision ?? 0;
                // Set openai_max_context below the fixed prompt size so production composeNarratorMessages()
                // trims all prior chat history down to the current turn while preserving spatialScene & ACTIVE LORE.
                app.commitDocument({
                    type: 'native-settings',
                    key: 'current',
                    expectedRevision: existingRev,
                    mutationId: `evict-history-${turnIndex}-${crypto.randomUUID()}`,
                    value: { oai_settings: { openai_max_context: 100 } },
                });
            }
            const liveChat = chats.getChat(chat.chatId);
            const before = scene(liveChat.messages);
            const queued = chats.queueGeneration({
                chatId: chat.chatId,
                expectedRevision: liveChat.revision,
                loadToken: liveChat.loadToken,
                mutationId: `relay-queue-${turnIndex}-${crypto.randomUUID()}`,
                profileId: profile.id,
                userMessage: { name: 'Player', is_user: true, mes: turn.user },
            });
            // No provider passed: runs pre-prompt-context and prompt-snapshot synchronously only.
            new GenerationCoordinator(state, { chats, lore, directories }).runOnce();
            const narratorJob = state.claimNextJob({ kinds: ['narrator'], leaseMs: 5 * 60 * 1000 });
            if (!narratorJob) throw new Error(`Turn ${turnIndex + 1}: failed to claim narrator job.`);

            let dryRunCapture = null;
            let narratorRounds = 0;
            const narratorCalls = [];
            const rejectedNarrations = [];
            let sceneDelivered = false;
            let evictionTelemetry = null;
            let narratorFinish;
            let narratorTokens;
            const serviceEvidence = {};
            const narratorProvider = {
                async* dispatch(req) {
                    if (testCase.travel) checkSpatialPayload(req.messages, true);
                    if (dryRun) {
                        dryRunCapture = { messages: req.messages, tools: req.tools || [] };
                        throw Object.assign(new Error('dry run captured'), { code: 'DRY_RUN_CAPTURED' });
                    }
                    narratorRounds++;
                    if (before && narratorRounds === 1) {
                        const expected = testCase.travel ? state.getGenerationRun(narratorJob.runId).promptSnapshot.spatialScene : before;
                        sceneDelivered = Boolean(expected) && req.messages.some(m => String(m.content).includes(JSON.stringify(expected)));
                    }
                    if (evictionActive && narratorRounds === 1) {
                        const joined = req.messages.map(m => String(m.content || '')).join('\n');
                        if (testCase.trackService) serviceEvidence.narrator = joined.match(/.{0,100}\b(?:C4|B7)\b.{0,180}/gi) || [];
                        const historyMessages = req.messages.filter(m => m.role === 'user' || m.role === 'assistant');
                        const leakedSnippets = priorProseSnippets.filter(item => joined.includes(item.snippet));
                        evictionTelemetry = {
                            evictionVerified: leakedSnippets.length === 0 && historyMessages.length === 1,
                            survivingHistoryMessages: historyMessages.length,
                            leakedPriorTurns: leakedSnippets.map(item => item.turn),
                            sceneRoads: (before?.roads || []).map(road => road[0]),
                            ...(testCase.roundTrip ? {
                                sceneHasShortcut: /cutter['’]s run/i.test(JSON.stringify(before?.roads || [])),
                                promptHasDestination: /nine watchtowers/i.test(joined),
                            } : {}),
                        };
                    }
                    const resp = await callModelWithTools(req.messages, req.tools || [], {
                        baseUrl, apiKey, model: stage1Model, temperature, reasoningEffort, reasoningBudget,
                        maxTokens, includeCot, openRouterProvider, usageTracker,
                    });
                    narratorCalls.push(...resp.toolCalls.map(tc => ({ name: tc.name, arguments: tc.arguments })));
                    if (testCase.travel && !req.tools?.length && /<tool_call\b|<function=travel\b/i.test(resp.content)) {
                        rejectedNarrations.push(resp.content);
                        console.warn('Travel narration rejected: repeated tool markup after movement', resp.content);
                    }
                    narratorFinish = resp.finishReason;
                    narratorTokens = resp.completionTokens;
                    if (resp.reasoning) {
                        reasoningLog.push({ stage: 'narrator', turn: turnIndex + 1, attempt: 1, round: narratorRounds, reasoning: resp.reasoning });
                    }
                    if (resp.content) yield { type: 'delta', text: resp.content };
                    for (const tc of resp.toolCalls) {
                        yield { type: 'tool_call', id: tc.id, name: tc.name, arguments: tc.arguments };
                    }
                    yield {
                        type: 'done',
                        finishReason: resp.finishReason,
                        ...(resp.providerContinuity ? { providerContinuity: resp.providerContinuity } : {}),
                    };
                },
            };
            try {
                await executeNarratorJob({
                    repository: state, chats, lore, job: narratorJob, provider: narratorProvider, directories, readSecret: () => 'harness',
                    ...(testCase.contact ? { testHooks: { travelDie: () => 1 } } : {}),
                });
            } catch (err) {
                if (dryRun && dryRunCapture) return { dryRunCapture };
                throw err;
            }
            const afterNarratorChat = chats.getChat(chat.chatId);
            const rawProse = String(afterNarratorChat.messages.at(-1)?.mes || '');
            const snippetCandidate = rawProse.replace(/\s+/g, ' ').slice(60, 140).trim();
            if (snippetCandidate.length >= 25) {
                priorProseSnippets.push({ turn: turnIndex + 1, snippet: snippetCandidate });
            }
            const narratorCheck = analyzeNarratorProse(rawProse);

            // Pipe exact untouched raw Narrator prose into executeLorebookAgentJob.
            state.database.prepare('UPDATE multihog_generation_jobs SET status = \'succeeded\' WHERE run_id = ? AND kind <> \'lorebook-agent\'')
                .run(queued.runId);
            const laJob = state.claimNextJob({ kinds: ['lorebook-agent'], leaseMs: 3 * 60 * 1000 });
            if (!laJob) throw new Error(`Turn ${turnIndex + 1}: failed to claim lorebook-agent job.`);

            let currentJob = laJob;
            let succeeded = false;
            const lookupCalls = { neighborhood: 0, read_entry: 0, grep_lore: 0 };
            let totalRounds = 0;
            const attemptErrors = [];
            const attemptCalls = [];
            let attempt = 0;
            const maxAttempts = 1 + Math.max(0, retries);

            while (attempt < maxAttempts) {
                attempt++;
                let round = 0;
                const laProvider = {
                    async* dispatch(req) {
                        round++;
                        totalRounds++;
                        if (testCase.travel) checkSpatialPayload(req.messages);
                        if (testCase.trackService && totalRounds === 1) {
                            serviceEvidence.agent = req.messages.map(m => String(m.content || '')).join('\n').match(/.{0,100}\b(?:C4|B7)\b.{0,180}/gi) || [];
                        }
                        const resp = await callModelWithTools(req.messages, req.tools, {
                            baseUrl, apiKey, model: stage2Model, temperature, reasoningEffort, reasoningBudget,
                            maxTokens, includeCot, openRouterProvider, usageTracker,
                        });
                        if (resp.reasoning) {
                            reasoningLog.push({ stage: 'lorebook-agent', turn: turnIndex + 1, attempt, round, reasoning: resp.reasoning });
                        }
                        for (const tc of resp.toolCalls) {
                            if (Object.hasOwn(lookupCalls, tc.name)) lookupCalls[tc.name]++;
                        }
                        attemptCalls.push({ attempt, round, toolCalls: resp.toolCalls, content: resp.content, finishReason: resp.finishReason });
                        if (resp.content) yield { type: 'delta', text: resp.content };
                        for (const tc of resp.toolCalls) {
                            yield { type: 'tool_call', id: tc.id, name: tc.name, arguments: tc.arguments };
                        }
                        yield {
                            type: 'done',
                            finishReason: resp.finishReason,
                            ...(resp.providerContinuity ? { providerContinuity: resp.providerContinuity } : {}),
                        };
                    },
                };
                try {
                    await executeLorebookAgentJob({
                        repository: state, chats, lore, job: currentJob, provider: laProvider, directories, readSecret: () => 'harness',
                    });
                    succeeded = true;
                    break;
                } catch (err) {
                    attemptErrors.push({ attempt, code: err.code || 'ERROR', message: err.message, rejectedCall: err.rejectedCall || null });
                    const retryable = ['LOREBOOK_AGENT_INVALID_ACTION', 'LOREBOOK_AGENT_NO_ACTION', 'LOREBOOK_AGENT_OUTPUT_LIMIT'].includes(err.code);
                    if (!retryable || attempt >= maxAttempts) break;
                    currentJob = {
                        ...laJob,
                        error: { code: err.code, message: err.message },
                        rejectedCall: err.rejectedCall,
                    };
                }
            }

            const curRows = locationRows(state.database, chat.chatId);
            const spatial = lore.getScopeState(chat.chatId).value.spatial;
            const curRoutes = spatial?.routes || [];
            const addedLocs = curRows.filter(r => !prevRowIds.has(r.id));
            const addedRoutes = curRoutes.filter(r => !prevRouteIds.has(r.id));
            prevRowIds = new Set(curRows.map(r => r.id));
            prevRouteIds = new Set(curRoutes.map(r => r.id));

            const after = scene(afterNarratorChat.messages);
            const leg = turn.leg;
            const site = after?.current?.site;
            const arrived = leg === 'out' ? atWatchtowers(after?.current)
                : leg === 'keep' ? /^(the )?ironwatch keep$/i.test(site) : site === 'Karrow Ford';
            const destination = curRows.find(r => r.tier === 'T2' && WATCHTOWERS.test(r.label))
                || (atWatchtowers(after?.current) && curRows.find(r => r.tier === 'T2' && r.label === site));
            const destinationStates = Object.fromEntries(
                Object.entries(spatial?.sites || {}).map(([id, s]) => [id, s.state]),
            );
            turnLogs.push({
                turn: turnIndex + 1,
                userPrompt: turn.user,
                leg, before, after, sceneDelivered, evictionTelemetry,
                ...(testCase.trackService ? { serviceEvidence } : {}),
                narratorFinish, narratorTokens, routes: curRoutes,
                destinationId: destination?.id,
                destinationState: spatial?.sites?.[destination?.id]?.state,
                destinationStates,
                narratorRounds,
                rawProse,
                narratorCheck,
                attempts: attempt,
                firstShotOk: succeeded && attempt === 1 && !rejectedNarrations.length,
                succeeded,
                toolRounds: totalRounds,
                ...(testCase.travel ? { narratorCalls, rejectedNarrations, travel: state.getComponent('campaign', chat.chatId, 'tracker').value.partyTravel,
                    travelScene: state.getGenerationRun(narratorJob.runId).promptSnapshot.spatialScene?.travel } : {}),
                lookupCalls,
                attemptErrors,
                attemptCalls,
                addedLocs: addedLocs.map(r => ({ id: r.id, tier: r.tier, label: r.label, parentId: r.parentId })),
                addedRoutes: addedRoutes.map(r => ({ name: r.name, from: r.from, to: r.to, distance: r.distance, known: r.known })),
            });
            if (!succeeded) break;
            if (['out', 'back', 'keep'].includes(leg) && !arrived) {
                if (turnLogs.filter(t => t.leg === leg).length >= 3) break;
                turns.splice(turnIndex + 1, 0, { leg, user: 'I keep following the same trail toward my destination, detouring safely around obstacles. Continue until I arrive.' });
            }
        }

        const rows = locationRows(state.database, chat.chatId);
        const entriesById = new Map(lore.readEntries(rows.map(r => r.id)).map(e => [e.id, e]));
        const world = lore.getScopeState(chat.chatId).value.spatial;
        const circles = world ? territoryGeometry(world, rows) : {};
        const labelById = new Map(rows.map(r => [r.id, r.label]));

        const newT1s = rows.filter(r => !seedLabels.has(r.label) && r.tier === 'T1');
        const newT2s = rows.filter(r => !seedLabels.has(r.label) && r.tier === 'T2');
        const newT3s = rows.filter(r => !seedLabels.has(r.label) && r.tier === 'T3');
        const newRoutes = (world?.routes || []).filter(r => !seedRouteIds.has(r.id));
        const allRoutes = world?.routes || [];
        const islandT2s = newT2s.filter(s => !allRoutes.some(r => r.from === s.id || r.to === s.id));
        const openLocs = rows.filter(r => /^\[open\]$/i.test(r.label.trim()));
        const seenLabels = new Map();
        const duplicateLocs = [];
        for (const r of rows) {
            const key = `${r.parentId || 'ROOT'}::${r.label.trim().toLowerCase()}`;
            if (seenLabels.has(key)) duplicateLocs.push(r.label);
            seenLabels.set(key, r.id);
        }
        const overPromotedVisited = testCase.expectStayAtOrigin
            ? newT2s.filter(s => world?.sites?.[s.id]?.state === 'visited')
            : [];

        const verdicts = new Set();
        const issues = [];
        const warnings = [];
        const anyNarratorFooterMissing = turnLogs.some(tl => !tl.narratorCheck.hasFooter);
        const allNarratorLeaks = [...new Set(turnLogs.flatMap(tl => tl.narratorCheck.leakedTierOrId))];
        const lastNarrator = turnLogs.at(-1)?.narratorCheck || {};
        const anyNarratorRoute = turnLogs.some(tl => tl.narratorCheck.hasRouteCorridor);
        const anyNarratorDist = turnLogs.some(tl => tl.narratorCheck.hasDistanceOrTravelTime);
        const anyNarratorDir = turnLogs.some(tl => tl.narratorCheck.hasBearingOrDirection);
        const allLaSucceeded = turnLogs.every(tl => tl.succeeded);
        const allFirstShot = turnLogs.every(tl => tl.attempts === 1);
        if (turnLogs.some(t => t.rejectedNarrations?.length)) verdicts.add('NARRATION_RETRY_RECOVERED');

        if (anyNarratorFooterMissing) {
            verdicts.add('NARRATOR_LEAK_OR_FOOTER');
            (testCase.travel ? issues : warnings).push('Narrator omitted (Location: ...) footer on at least one turn.');
        }
        if (allNarratorLeaks.length) {
            verdicts.add('NARRATOR_LEAK_OR_FOOTER');
            (testCase.travel ? issues : warnings).push(`Narrator leaked tier/ID token(s): ${allNarratorLeaks.join(', ')}`);
        }
        if (!allLaSucceeded) {
            verdicts.add('LA_INVARIANT_OR_VALIDATOR_FAIL');
            for (const tl of turnLogs) {
                if (!tl.succeeded) {
                    const last = tl.attemptErrors.at(-1);
                    issues.push(`Turn ${tl.turn} LA failed after ${tl.attempts} attempt(s): [${last?.code}] ${last?.message}`);
                }
            }
        }
        if (openLocs.length) {
            verdicts.add('LA_INVARIANT_OR_VALIDATOR_FAIL');
            issues.push(`LA created forbidden [OPEN] LOC record(s): ${openLocs.map(r => r.id).join(', ')}`);
        }
        if (duplicateLocs.length) {
            verdicts.add('LA_INVARIANT_OR_VALIDATOR_FAIL');
            issues.push(`Duplicate LOC record(s): ${duplicateLocs.join(', ')}`);
        }
        if (overPromotedVisited.length) {
            verdicts.add('LA_INVARIANT_OR_VALIDATOR_FAIL');
            issues.push(`LA wrongly marked unvisited remote T2 as visited: ${overPromotedVisited.map(r => r.label).join(', ')}`);
        }
        if (testCase.expectRemoteDestination && !newT1s.length && !newT2s.length) {
            if (!anyNarratorDir && !anyNarratorDist && !anyNarratorRoute) {
                verdicts.add('NARRATOR_STARVED_ROUTE');
                issues.push('No new remote T1/T2 established by Narrator.');
            } else {
                verdicts.add('NO_NEW_DESTINATION');
                issues.push('No new T1/T2 recorded. Check whether the Narrator reused an existing destination.');
            }
        }
        if (testCase.expectRoute && !newRoutes.length) {
            if (!anyNarratorRoute) {
                verdicts.add('NARRATOR_STARVED_ROUTE');
                issues.push('Narrator did not surface a named/described route corridor; no new route recorded.');
            } else {
                verdicts.add('NO_NEW_ROUTE');
                issues.push('No new route recorded. Check whether the narration supplied a new usable connection.');
            }
        }
        if (islandT2s.length) {
            verdicts.add('UNCONNECTED_SITE');
            warnings.push(`Unrouted island T2(s): ${islandT2s.map(s => s.label).join(', ')}`);
            if (testCase.expectRoute) issues.push(`New T2 left as unrouted island: ${islandT2s.map(s => s.label).join(', ')}`);
        }
        if (testCase.expectRoute && !anyNarratorDist) {
            warnings.push('Narrator gave no explicit distance or travel-time cue.');
        }
        if (testCase.expectOutboundProgress && lastNarrator.footer && /^Karrow Vale,\s*Karrow Ford$/i.test(lastNarrator.footer)) {
            verdicts.add('NARRATOR_STARVED_ROUTE');
            warnings.push('Narrator left footer stuck at Karrow Ford after spontaneous departure.');
        }
        if (!allFirstShot && allLaSucceeded) {
            verdicts.add('LA_RETRY_RECOVERED');
        }
        if (testCase.roundTrip) {
            const failures = checkRoundTrip(turnLogs, seedIds.get('Karrow Ford'));
            issues.push(...failures);
            verdicts.add(failures.length ? 'ROUND_TRIP_GAPS' : 'ROUND_TRIP_OK');
            if (testCase.evictHistoryBeforeLeg) {
                const evictedTurn = turnLogs.find(t => t.evictionTelemetry);
                if (!evictedTurn?.evictionTelemetry?.evictionVerified) {
                    issues.push(`History eviction was not verified on ${testCase.evictHistoryBeforeLeg}: ${JSON.stringify(evictedTurn?.evictionTelemetry || null)}`);
                    verdicts.add('EVICTION_FAILED');
                }
            }
            for (const tl of turnLogs) {
                warnings.push(...checkDistanceUnitDrift(tl.rawProse, tl.routes));
            }
        }
        if (testCase.travel && turnLogs.some(t => {
            const changes = t.narratorCalls.filter(c => c.name !== 'survey');
            const stationary = testCase.turns[t.turn - 1]?.stationary;
            return stationary ? changes.length !== 0 : changes.length !== 1 || changes[0].name !== 'travel';
        })) {
            issues.push('Expected only survey reads and one travel call per movement turn.');
            verdicts.add('TRAVEL_TOOL_SEQUENCE');
        }
        if (testCase.travel && turnLogs.some(t => t.addedLocs.length || t.addedRoutes.length)) {
            issues.push('Unexpected geography created during a mapped journey.');
            verdicts.add('UNEXPECTED_GEOGRAPHY');
        }
        if (typeof testCase.evaluateRelay === 'function') {
            const custom = testCase.evaluateRelay({ rows, entriesById, world, seedIds, turnLogs, allRoutes, labelById });
            issues.push(...(custom.issues || []));
            warnings.push(...(custom.warnings || []));
            if (custom.issues?.length) verdicts.add('SCENARIO_INVARIANT_FAIL');
        }
        if (!verdicts.size) verdicts.add('CLEAN_HANDOFF');

        const reportLines = [];
        if (testCase.travel) for (const t of turnLogs) {
            reportLines.push('  Narrator rounds=' + t.narratorRounds + ' calls=' + JSON.stringify(t.narratorCalls));
            reportLines.push('  Travel: ' + JSON.stringify(t.travel));
            reportLines.push('  Travel context: ' + JSON.stringify(t.travelScene));
        }
        if (testCase.roundTrip || testCase.evictHistoryBeforeLeg) {
            for (const t of turnLogs) {
                const ev = t.evictionTelemetry
                    ? ` [EVICTED ok=${t.evictionTelemetry.evictionVerified} hist=${t.evictionTelemetry.survivingHistoryMessages} roads=${t.evictionTelemetry.sceneRoads.join(',')}]`
                    : '';
                const detail = testCase.roundTrip ? `towers=${t.destinationState || '-'}` : `onward=${JSON.stringify(t.before?.onward || [])}`;
                reportLines.push(`  Turn ${t.turn} ${t.leg || 'learn'}: ${t.before?.current?.site || '-'} -> ${t.after?.current?.site || '-'}, finish=${t.narratorFinish}, tokens=${t.narratorTokens ?? '?'}/${maxTokens || 'server default'}, ${detail}, roads after=${JSON.stringify(t.after?.roads || [])}${ev}`);
                if (testCase.trackService) {
                    for (const route of t.routes.filter(r => ['C4', 'B7'].includes(r.name))) {
                        reportLines.push(`    ${route.name} after commit: ${route.learned || '(no service notes)'}`);
                    }
                }
            }
        }
        reportLines.push(`  Verdict: ${[...verdicts].join(', ')}`);
        reportLines.push('  -- Narrator Check --');
        for (const tl of turnLogs) {
            const nc = tl.narratorCheck;
            reportLines.push(`    Turn ${tl.turn}: footer=${nc.footer ? `"${nc.footer}"` : 'MISSING'}, open=${nc.isOpenCountry}, dir=${nc.hasBearingOrDirection ? nc.matchedDirectionTerms.slice(0, 4).join('/') : 'NO'}, dist/time=${nc.hasDistanceOrTravelTime ? nc.matchedDistanceTerms.slice(0, 4).join('/') : 'NO'}, route=${nc.hasRouteCorridor ? nc.matchedRouteTerms.slice(0, 4).join('/') : 'NO'}, leaks=${nc.leakedTierOrId.length ? nc.leakedTierOrId.join(',') : 'none'}, len=${nc.proseLength}ch`);
            const snippet = tl.rawProse.replace(/\s+/g, ' ').slice(0, testCase.travel ? 2400 : 260);
            reportLines.push(`      Prose: ${snippet}${tl.rawProse.length > (testCase.travel ? 2400 : 260) ? '...' : ''}`);
        }
        reportLines.push('  -- LA Check --');
        for (const tl of turnLogs) {
            const lc = tl.lookupCalls;
            reportLines.push(`    Turn ${tl.turn}: ok=${tl.succeeded}, firstShot=${tl.firstShotOk}, attempts=${tl.attempts}, rounds=${tl.toolRounds}, lookups=nb:${lc.neighborhood},read:${lc.read_entry},grep:${lc.grep_lore}, addedLocs=${tl.addedLocs.map(l => `${l.tier}:${l.label}`).join(',') || 'none'}, addedRoutes=${tl.addedRoutes.map(r => `${r.name}(${r.distance}km)`).join(',') || 'none'}`);
            for (const err of tl.attemptErrors) {
                reportLines.push(`      ! Attempt ${err.attempt} [${err.code}]: ${err.message}`);
                if (err.rejectedCall) reportLines.push(`      ! Attempt ${err.attempt} rejectedCall: ${err.rejectedCall}`);
            }
        }
        for (const r of rows) {
            const tag = seedLabels.has(r.label) ? 'seed' : 'NEW';
            const ovLen = getEntryOverview(entriesById.get(r.id)).length;
            if (r.tier === 'T1') {
                const c = circles[r.id];
                reportLines.push(`    [${tag}] T1 ${r.id} ${r.label} (prov=${Boolean(r.provisional)}, ov=${ovLen}ch): center=(${c?.x?.toFixed(1)}, ${c?.y?.toFixed(1)}) r=${c?.radius}km state=${c?.state || '-'}`);
            } else if (r.tier === 'T2') {
                const p = world?.sites?.[r.id];
                const pc = r.parentId ? circles[r.parentId] : null;
                const d = p && pc ? relativePosition(pc, p).distance.toFixed(2) : '?';
                reportLines.push(`    [${tag}] T2 ${r.id} ${r.label} (parent=${labelById.get(r.parentId) || r.parentId}, prov=${Boolean(r.provisional)}, ov=${ovLen}ch): (${p?.x?.toFixed(1)}, ${p?.y?.toFixed(1)}) dCenter=${d}/${pc?.radius ?? '?'}km state=${p?.state || '-'}`);
            } else {
                reportLines.push(`    [${tag}] T3 ${r.id} ${r.label} (parent=${labelById.get(r.parentId) || r.parentId}, ov=${ovLen}ch)`);
            }
        }
        for (const route of allRoutes) {
            const direct = straightLineKm(world, route.from, route.to);
            reportLines.push(`    Route "${route.name}": ${labelById.get(route.from) || route.from} <-> ${labelById.get(route.to) || route.to}, dist=${route.distance}km (direct=${direct.toFixed(2)}km), known=${route.known}${route.learned ? ` — ${route.learned}` : ''}`);
        }
        const totalTurns = turnLogs.length;
        const firstShots = turnLogs.filter(t => t.firstShotOk).length;
        const nbCount = turnLogs.reduce((sum, t) => sum + t.lookupCalls.neighborhood, 0);
        const readCount = turnLogs.reduce((sum, t) => sum + t.lookupCalls.read_entry, 0);
        const grepCount = turnLogs.reduce((sum, t) => sum + t.lookupCalls.grep_lore, 0);
        const caseFirstShot = issues.length === 0 && totalTurns > 0 && firstShots === totalTurns;
        const caseRetryRecovered = issues.length === 0 && totalTurns > 0 && firstShots < totalTurns;
        return {
            ok: issues.length === 0,
            firstShot: caseFirstShot,
            retryRecovered: caseRetryRecovered,
            verdicts: [...verdicts],
            issues,
            warnings,
            reportLines,
            turnLogs,
            summary: `verdict=${[...verdicts].join('|')}, newT1=${newT1s.length}, newT2=${newT2s.length}, newT3=${newT3s.length}, newRoutes=${newRoutes.length}, islands=${islandT2s.length}, firstShot=${firstShots}/${totalTurns}, lookups=nb:${nbCount},read:${readCount},grep:${grepCount}`,
            reasoning: reasoningLog.map(r => `[${r.stage} T${r.turn} A${r.attempt} R${r.round}] ${r.reasoning}`).join('\n'),
            snapshot: { rows, world },
        };
    } finally {
        fixture.close();
    }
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
            const testCase = CASES[name];
            console.log(`=== DRY RUN: ${name} [${testCase.suite}] — ${testCase.description} ===`);
            if (testCase.suite === 'relay') {
                const { dryRunCapture } = await runRelayCase(testCase, { dryRun: true });
                console.log('--- Stage 1 Narrator Messages ---');
                console.log(JSON.stringify(dryRunCapture.messages, null, 2));
                console.log('--- Stage 1 Narrator Tools ---');
                console.log(JSON.stringify(dryRunCapture.tools, null, 2));
            } else if (['live', 'reasoning', 'worldbuild'].includes(testCase.suite)) {
                const { dryRunCapture } = await runLiveLorebookCase(testCase, { dryRun: true });
                console.log('--- System Prompt ---');
                console.log(dryRunCapture.messages[0].content);
                console.log('--- User Prompt ---');
                console.log(dryRunCapture.messages[1].content);
                console.log('--- Tools ---');
                console.log(JSON.stringify(dryRunCapture.tools, null, 2));
            } else if (testCase.suite === 'world-package') {
                console.log(JSON.stringify(await runWorldPackageCase(testCase, { dryRun: true }), null, 2));
            } else if (testCase.suite === 'adventure') {
                const fixture = createAdventureFixture();
                try {
                    const components = {
                        'campaign-config': fixture.state.getComponent('campaign', fixture.chat.chatId, 'campaign-config'),
                        tracker: fixture.state.getComponent('campaign', fixture.chat.chatId, 'tracker'),
                    };
                    const t1Payload = buildAdventureEntitiesPayload({
                        kind: 'adventure-entities', category: 'LOC', count: Math.min(ADVENTURE_ENTITY_BATCH_LIMIT, testCase.t1Count),
                        genre: testCase.genre, premise: testCase.premise,
                        worldMapTierPlan: { t1Count: testCase.t1Count, t2PerT1: testCase.t2PerT1, phase: 'T1' },
                        batchIndex: 0, batchCount: Math.ceil(testCase.t1Count / ADVENTURE_ENTITY_BATCH_LIMIT),
                    }, {}, '', { database: fixture.state.database, chatId: fixture.chat.chatId, components, inputRevisions: {} });
                    console.log('--- Phase 1 (T1 Regions) ---');
                    console.log(JSON.stringify(t1Payload.messages, null, 2));
                } finally {
                    fixture.close();
                }
            } else {
                console.log(JSON.stringify(buildMessages(testCase), null, 2));
            }
        }
        return;
    }

    const baseUrl = args['base-url']
        || (args.openrouter ? 'https://openrouter.ai/api/v1' : '')
        || process.env.SPATIAL_BASE_URL
        || process.env.OPENAI_BASE_URL
        || 'http://127.0.0.1:8080/v1';
    const openRouter = isOpenRouterUrl(baseUrl);
    const apiKey = openRouter
        ? (args['api-key'] || process.env.OPENROUTER_API_KEY || process.env.SPATIAL_API_KEY || process.env.OPENAI_API_KEY || '')
        : (args['api-key'] || process.env.SPATIAL_API_KEY || process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || process.env.GEMINI_API_KEY || '');
    const openRouterProvider = parseOpenRouterProvider(args['or-provider']);
    let model = args.model || process.env.SPATIAL_MODEL;
    const narratorModel = args['narrator-model'] || model;
    const agentModel = args['agent-model'] || model;
    const runs = Math.max(1, Number.parseInt(args.runs, 10) || 1);
    const retries = Math.max(0, Number.parseInt(args.retries, 10) || 0);
    const totalUsage = createUsageTracker();
    const commonModelOpts = {
        baseUrl,
        apiKey,
        temperature: args.temperature,
        reasoningEffort: args['reasoning-effort'],
        reasoningBudget: args['reasoning-budget'],
        maxTokens: args['max-tokens'],
        includeCot: Boolean(args.cot),
        openRouterProvider,
    };
    const mergeUsage = (target, src) => {
        target.calls += src.calls;
        target.promptTokens += src.promptTokens;
        target.completionTokens += src.completionTokens;
        target.reasoningTokens += src.reasoningTokens;
        target.costUsd += src.costUsd;
    };

    if (openRouter) {
        if (!apiKey) {
            console.error('OpenRouter requires an API key via --api-key or OPENROUTER_API_KEY.');
            process.exit(1);
        }
        if (!model) model = DEFAULT_OPENROUTER_MODEL;
    } else if (!model) {
        const discovered = await discoverLocalModel(baseUrl, apiKey);
        model = discovered.model;
        console.log(`Auto-detected model: ${model} @ ${baseUrl}${discovered.slots !== null ? ` (slots=${JSON.stringify(discovered.slots)})` : ''}`);
    }
    const effectiveNarratorModel = narratorModel || model;
    const effectiveAgentModel = agentModel || model;
    const hasRelaySelected = selected.some(name => CASES[name].suite === 'relay');
    const modelLabel = hasRelaySelected && effectiveNarratorModel && effectiveNarratorModel !== effectiveAgentModel
        ? `narrator=${effectiveNarratorModel}, agent=${effectiveAgentModel}`
        : (effectiveAgentModel || effectiveNarratorModel || model);
    if (openRouter) {
        const provLabel = openRouterProvider ? ` provider=${JSON.stringify(openRouterProvider)}` : '';
        console.log(`Using OpenRouter: ${modelLabel} @ ${baseUrl}${provLabel}`);
    }

    const saved = [];
    let total = 0;
    let passed = 0;
    let retryTracked = 0;
    let firstShotPassed = 0;
    let retryRecovered = 0;
    for (const name of selected) {
        const testCase = CASES[name];
        if (testCase.suite === 'world-package') {
            for (let run = 1; run <= runs; run++) {
                total++;
                retryTracked++;
                const result = await runWorldPackageCase(testCase, { ...commonModelOpts, model: effectiveAgentModel, retries });
                if (result.ok) {
                    passed++;
                    if (result.firstShot) firstShotPassed++;
                    else retryRecovered++;
                }
                console.log(`${result.ok ? 'PASS' : 'FAIL'} ${name} #${run} firstShot=${result.firstShot} attempts=${result.attempts.length} rounds=${result.rounds} lookups=${result.lookups}`);
                if (args.cot) {
                    for (const attempt of result.attempts) console.log(attempt.reasoning);
                }
                saved.push({ name, run, ...result });
            }
            continue;
        }
        if (testCase.suite === 'relay') {
            for (let run = 1; run <= runs; run++) {
                total++;
                retryTracked++;
                const label = `[${name} (relay) #${run}/${runs}]`;
                const t0 = Date.now();
                const runUsage = createUsageTracker();
                try {
                    const result = await runRelayCase(testCase, {
                        ...commonModelOpts,
                        model: effectiveAgentModel,
                        narratorModel: effectiveNarratorModel,
                        agentModel: effectiveAgentModel,
                        usageTracker: runUsage,
                        retries,
                    });
                    mergeUsage(totalUsage, runUsage);
                    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
                    if (result.ok) {
                        passed++;
                        if (result.firstShot) firstShotPassed++;
                        if (result.retryRecovered) retryRecovered++;
                        console.log(`PASS ${label} (${elapsed}s; ${result.summary})`);
                    } else {
                        console.log(`FAIL ${label} (${elapsed}s; ${result.summary})`);
                        for (const issue of result.issues) console.log(`  - ${issue}`);
                    }
                    for (const warning of result.warnings) console.log(`  ! ${warning}`);
                    for (const line of result.reportLines || []) console.log(line);
                    if (args.cot && result.reasoning) {
                        const shown = result.ok ? result.reasoning.replace(/\s+/g, ' ').slice(0, 280) : result.reasoning.trim();
                        console.log(`  [${result.ok ? 'CoT excerpt' : 'CoT'}] ${shown}`);
                    }
                    saved.push({
                        name, suite: testCase.suite, run, ok: result.ok,
                        firstShot: result.firstShot, retryRecovered: result.retryRecovered,
                        verdicts: result.verdicts,
                        issues: result.issues, warnings: result.warnings,
                        reportLines: result.reportLines, turnLogs: result.turnLogs,
                        snapshot: result.snapshot, reasoning: result.reasoning,
                        usage: runUsage,
                    });
                } catch (error) {
                    mergeUsage(totalUsage, runUsage);
                    console.log(`FAIL ${label} ${error.message}`);
                    saved.push({ name, suite: testCase.suite, run, ok: false, firstShot: false, retryRecovered: false, verdicts: ['HARNESS_ERROR'], issues: [error.message], warnings: [], reasoning: '', usage: runUsage });
                }
            }
            continue;
        }
        if (['live', 'reasoning', 'worldbuild'].includes(testCase.suite)) {
            for (let run = 1; run <= runs; run++) {
                total++;
                retryTracked++;
                const label = `[${name} (${testCase.suite}) #${run}/${runs}]`;
                const t0 = Date.now();
                const runUsage = createUsageTracker();
                try {
                    const result = await runLiveLorebookCase(testCase, {
                        ...commonModelOpts,
                        model: effectiveAgentModel,
                        usageTracker: runUsage,
                        retries,
                    });
                    mergeUsage(totalUsage, runUsage);
                    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
                    if (result.ok) {
                        passed++;
                        if (result.firstShot) firstShotPassed++;
                        if (result.retryRecovered) retryRecovered++;
                        console.log(`PASS ${label} (${elapsed}s; ${result.summary})`);
                    } else {
                        console.log(`FAIL ${label} (${elapsed}s; ${result.summary})`);
                        for (const issue of result.issues) console.log(`  - ${issue}`);
                    }
                    for (const warning of result.warnings) console.log(`  ! ${warning}`);
                    for (const line of result.reportLines || []) console.log(line);
                    if (args.cot && result.reasoning) {
                        const shown = result.ok ? result.reasoning.replace(/\s+/g, ' ').slice(0, 280) : result.reasoning.trim();
                        console.log(`  [${result.ok ? 'CoT excerpt' : 'CoT'}] ${shown}`);
                    }
                    saved.push({
                        name, suite: testCase.suite, run, ok: result.ok,
                        firstShot: result.firstShot, retryRecovered: result.retryRecovered,
                        issues: result.issues, warnings: result.warnings,
                        reportLines: result.reportLines, turnLogs: result.turnLogs,
                        snapshot: result.snapshot, reasoning: result.reasoning,
                        usage: runUsage,
                    });
                } catch (error) {
                    mergeUsage(totalUsage, runUsage);
                    console.log(`FAIL ${label} ${error.message}`);
                    saved.push({ name, suite: testCase.suite, run, ok: false, firstShot: false, retryRecovered: false, issues: [error.message], warnings: [], reasoning: '', usage: runUsage });
                }
            }
            continue;
        }
        if (testCase.suite === 'adventure') {
            for (let run = 1; run <= runs; run++) {
                total++;
                const label = `[${name} (adventure) #${run}/${runs}]`;
                const t0 = Date.now();
                const runUsage = createUsageTracker();
                try {
                    const result = await runAdventureCase(testCase, {
                        ...commonModelOpts,
                        model: effectiveAgentModel,
                        usageTracker: runUsage,
                    });
                    mergeUsage(totalUsage, runUsage);
                    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
                    if (result.ok) {
                        passed++;
                        console.log(`PASS ${label} (${elapsed}s; ${result.summary})`);
                    } else {
                        console.log(`FAIL ${label} (${elapsed}s; ${result.summary})`);
                        for (const issue of result.issues) console.log(`  - ${issue}`);
                    }
                    for (const warning of result.warnings) console.log(`  ! ${warning}`);
                    for (const line of result.reportLines || []) console.log(line);
                    if (args.cot && result.reasoning) {
                        const shown = result.ok ? result.reasoning.replace(/\s+/g, ' ').slice(0, 280) : result.reasoning.trim();
                        console.log(`  [${result.ok ? 'CoT excerpt' : 'CoT'}] ${shown}`);
                    }
                    saved.push({ name, suite: testCase.suite, run, ok: result.ok, issues: result.issues, warnings: result.warnings, reportLines: result.reportLines, reasoning: result.reasoning, usage: runUsage });
                } catch (error) {
                    mergeUsage(totalUsage, runUsage);
                    console.log(`FAIL ${label} ${error.message}`);
                    saved.push({ name, suite: testCase.suite, run, ok: false, issues: [error.message], warnings: [], reasoning: '', usage: runUsage });
                }
            }
            continue;
        }
        const messages = buildMessages(testCase);
        for (let run = 1; run <= runs; run++) {
            total++;
            const label = `[${name} (${testCase.suite}) #${run}/${runs}]`;
            const t0 = Date.now();
            const runUsage = createUsageTracker();
            try {
                const { content, reasoning } = await callModel(messages, {
                    ...commonModelOpts,
                    model: effectiveAgentModel,
                    usageTracker: runUsage,
                });
                mergeUsage(totalUsage, runUsage);
                const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
                const result = testCase.suite === 'reconciliation'
                    ? evaluateReconciliation(testCase, content)
                    : evaluateWorldbuild(testCase, content);
                if (result.ok) {
                    passed++;
                    console.log(`PASS ${label} (${elapsed}s; ${result.summary})`);
                } else {
                    console.log(`FAIL ${label} (${elapsed}s; ${result.summary})`);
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
                saved.push({ name, suite: testCase.suite, run, ok: result.ok, issues: result.issues, warnings: result.warnings, draft: result.draft, reasoning, usage: runUsage });
            } catch (error) {
                mergeUsage(totalUsage, runUsage);
                console.log(`FAIL ${label} ${error.message}`);
                saved.push({ name, suite: testCase.suite, run, ok: false, issues: [error.message], warnings: [], draft: null, reasoning: '', usage: runUsage });
            }
        }
    }

    if (args.save) {
        fs.writeFileSync(args.save, JSON.stringify(saved, null, 2));
        console.log(`Saved full results (with CoT): ${args.save}`);
    }

    const usageLine = formatUsageLine(totalUsage);
    if (usageLine) console.log(`\n${usageLine}`);
    const breakdown = retryTracked > 0
        ? ` (${firstShotPassed}/${retryTracked} firstShot, ${retryRecovered} retry-recovered)`
        : '';
    console.log(`${usageLine ? '' : '\n'}Summary: ${passed}/${total} passed${breakdown} (${modelLabel} @ ${baseUrl})`);
    if (passed < total) process.exit(1);
}

main();
