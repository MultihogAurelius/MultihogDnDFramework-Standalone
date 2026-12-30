#!/usr/bin/env node
/**
 * Headless CLI dyno harness for the empirical 5k / 10k / 20k Chronicle input-budget comparison.
 *
 * Uses actual production server plumbing (MultihogRepository, GenerationCoordinator,
 * WorldSimulationRuntime, chronicle-context, chronicle-store, utility-generation-executor,
 * simulation-timeline, and readChronicle) against disposable SQLite DBs in os.tmpdir().
 *
 * Arms:
 *   - baseline: legacy chronicleRequest() (up to 6 same-place records from preceding tick)
 *   - 5k:       target.inputTokenBudget = 5000  through real save/restart/reload
 *   - 10k:      target.inputTokenBudget = 10000 through real save/restart/reload
 *   - 20k:      target.inputTokenBudget = 20000 through real save/restart/reload
 *
 * Core long-history scenarios (sized so 5k, 10k, and 20k select strictly different history depths):
 *   - salt_port_strike            (world)    Day 1 wage dispute, quiet tick before target, repair + walkout + pass clearing
 *   - merchant_return_12d         (world)    Day 1 Bramwell departs with 14 lamp oil crates -> Day 12 returns short with iron
 *   - recurring_quiet_steps       (campaign) Day 1 cistern leak + patch, quiet ticks before target, leak returns & spoils rye
 *   - same_named_crews            (world)    Two distinct "The Iron Cutters" crews at Salt Port and Quarry Ridge
 *   - contradicted_prior_account  (campaign) Misleading prior account claims Tamsin died; current evidence shows arrival alive
 *   - quiet_tick_no_cue           (world)    Dramatic prior history, mundane routine target tick -> expects 0 beats
 *   - retrospective_no_hindsight  (campaign) Day 8-12 catastrophic future ticks must be excluded from Day 6 prompt & prose
 *
 * Separately reported scenarios:
 *   - short_history_basic         (world)    Short history fits identically across 5k/10k/20k with zero padding
 *   - split_oversized_current     (world)    Current tick splits at 5k (sequential merge) and stays 1 request at 10k/20k
 *
 * Examples:
 *   node scripts/test-chronicle-budgets.js --dry-run --verbose
 *   node scripts/test-chronicle-budgets.js --reps 3 --retries 1 --save results.json --blind-out blind.md
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setConfigFilePath } from '../src/util.js';
import { GAMEPLAY_GLOBAL_PROMPT_DEFAULTS } from '../public/scripts/multihog/gameplay-prompts.js';
import {
    chronicleRequest,
    placeKey,
    placeOf,
    readChronicle,
} from '../public/scripts/multihog/chronicle-reader.js';

setConfigFilePath(path.resolve(import.meta.dirname, '../config.yaml'));

const { AppStateRepository } = await import('../src/app-state/repository.js');
const { ChatStateRepository } = await import('../src/chat-state/repository.js');
const { LorebookRepository } = await import('../src/lorebooks/repository.js');
const { MultihogRepository } = await import('../src/multihog/repository.js');
const { GenerationCoordinator } = await import('../src/multihog/generation-coordinator.js');
const { WorldSimulationRuntime } = await import('../src/multihog/world-simulation.js');
const { createBlankWorldLibrary } = await import('../src/multihog/world-library-create.js');
const { importWorldLibrary } = await import('../src/multihog/world-library.js');
const { simulationTimeline } = await import('../src/multihog/simulation-timeline.js');
const {
    buildChronicleRequestBatches,
    CHRONICLE_FORMAT_VERSION,
    CHRONICLE_PROMPT_VERSION,
    computeEvidenceRevision,
    countChronicleMessagesTokens,
    normalizeActivityEventIds,
    resolveTokenizerSpec,
} = await import('../src/multihog/chronicle-context.js');
const { pruneChronicleAccountsWithinTransaction } = await import('../src/multihog/chronicle-store.js');
const { modelCorrection } = await import('../src/multihog/model-correction.js');

const { values: args } = parseArgs({
    options: {
        'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
        'api-key': { type: 'string' },
        model: { type: 'string' },
        case: { type: 'string', default: 'all' },
        arms: { type: 'string', default: 'baseline,5k,10k,20k' },
        reps: { type: 'string', default: '3' },
        retries: { type: 'string', default: '1' },
        temperature: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        cot: { type: 'boolean', default: false },
        save: { type: 'string' },
        'blind-out': { type: 'string' },
        'skip-exit-check': { type: 'boolean', default: false },
        verbose: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
    },
});

if (args.help) {
    console.log(`Usage: node scripts/test-chronicle-budgets.js [options]
  --base-url <url>     Local inference base URL (default: http://127.0.0.1:8080/v1)
  --api-key <key>      Optional Bearer API key
  --model <id>         Model ID override (auto-discovered via GET /models when omitted)
  --case <name[,name]> Scenario name(s) or 'all' (default: all)
  --arms <list>        Comma-separated arms: baseline,5k,10k,20k (default: baseline,5k,10k,20k)
  --reps <n>           Paired repetitions per case (default: 3)
  --retries <n>        Retry attempts after invalid output (default: 1)
  --temperature <n>    Optional sampling temperature (omitted by default for server defaults)
  --dry-run            Verify prompt building, budgets, future exclusion, splits, and offline exit checks
  --cot                Print reasoning excerpts
  --save <path>        Incrementally write full JSON results
  --blind-out <path>   Write blinded Markdown review file (and <path>.key.json)
  --skip-exit-check    Skip the save/restart/undo/redo/variant/pruning exit-check suite
  --verbose            Print detailed dry-run / per-run diagnostics
  --help               Show this help`);
    process.exit(0);
}

const SYSTEM_PROMPT = GAMEPLAY_GLOBAL_PROMPT_DEFAULTS.chronicleSystemPrompt;
const ARM_BUDGETS = Object.freeze({ baseline: null, '5k': 5_000, '10k': 10_000, '20k': 20_000 });
const ALL_ARMS = ['baseline', '5k', '10k', '20k'];
const SELECTED_ARMS = args.arms.split(',').map(s => s.trim()).filter(Boolean);
for (const arm of SELECTED_ARMS) {
    if (!Object.hasOwn(ARM_BUDGETS, arm)) {
        console.error(`Unknown arm: ${arm}. Expected one of: ${ALL_ARMS.join(', ')}`);
        process.exit(1);
    }
}
const REPS = Math.max(1, Math.floor(Number(args.reps) || 1));
const RETRIES = Math.max(0, Math.floor(Number(args.retries) || 0));
const TEMPERATURE = args.temperature !== undefined && args.temperature !== '' ? Number(args.temperature) : undefined;
if (TEMPERATURE !== undefined && !Number.isFinite(TEMPERATURE)) {
    console.error(`Invalid --temperature: ${args.temperature}`);
    process.exit(1);
}

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');

function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

function rotateArms(arms, repIndex) {
    if (arms.length <= 1) return [...arms];
    const shifts = [0, 2, 3, 1];
    const shift = shifts[repIndex % shifts.length] % arms.length;
    return [...arms.slice(shift), ...arms.slice(0, shift)];
}

function seededShuffle(items, seedString) {
    const out = [...items];
    let state = parseInt(sha256(seedString).slice(0, 8), 16) || 1;
    const next = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
    };
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

// ---------------------------------------------------------------------------
// Realistic filler / padding prose helpers (domain-specific, non-contradictory)
// ---------------------------------------------------------------------------

function saltPortLedgerDetail(day, slot) {
    const items = [
        `Harbor clerk Master Corin tallied ${18 + day * 2} firkins of coarse brine salt along the ${slot} bollard row, cross-checking tare weights against the tally stick kept inside the wet-store vestibule.`,
        `Two cooper apprentices hooped four warped brine casks with ash bands soaked overnight in the rain barrel, chalking the delivery marks near the lower mooring iron without moving the sluice timbers.`,
        `Tide-watcher Fenn entered the morning slack-water depth as three feet four inches over the outer sill stone, noting drift kelp tangled along the breakwater chain and damp lichen spreading up the east pilings.`,
        `Cart-wright Pella greased the hand-crank bearings on the dry crane arm using tallow from the chandler's bin, inspected two frayed hemp slings, and stowed the sounding pole beside the lime barrels.`,
        `A coastal skiff called the Grey Tern moored briefly off the lee stone to discharge eight bundles of birch firewood, paid two silver pence for wharfage, and beat south on the ebb without taking any cargo.`,
        `Watchman Hobb trimmed the brass beacon wick, scraped soot from the salt-clouded lantern panes, and inspected the padlock on the herring curing shed before handing the brass key ring to the midday relief.`,
        `Dock sweepers shoveled wind-drifted shell grit away from the bollard sockets, coiled the spare hawser on raised duckboards to keep rot off the core strands, and cleared kelp ribbons from the rainwater gully.`,
    ];
    return items[(day + slot.length) % items.length] + ' ' + items[(day * 3 + 2) % items.length]
        + ' ' + items[(day * 5 + 4) % items.length] + ' ' + items[(day * 2 + 1) % items.length]
        + ' ' + items[(day * 4 + 3) % items.length] + ' ' + items[(day + 6) % items.length];
}

function saltPortPriorProse(day) {
    const sentences = [
        `At Salt Port on Day ${day}, wharf routine continued around the tide tables and the wet-store ledgers.`,
        `Clerks weighed incoming firkins of coarse brine salt while apprentices fitted fresh ash hoops to warped barrels behind the curing shed.`,
        `Tide-watcher Fenn logged slack-water depth against the outer sill stone and cleared drifting kelp off the breakwater chain before the afternoon breeze freshened.`,
        `Near the dry crane, cart-wright Pella greased the crank bearings with tallow and sorted hemp slings that showed salt-fraying along the splice.`,
        `The coaster Grey Tern unloaded firewood under standard wharfage and departed on the ebb without delay or dispute.`,
        `Lantern oil consumption remained steady across the beacon watch, and the herring shed locks stayed intact through both shifts.`,
        `Rainwater gullies were scraped free of shell grit so surface runoff would not pool against the foundation stones of the lower quay.`,
        `Dockhands stacked spare duckboards beside the rope loft and tallied the timber pegs remaining in the yard bin.`,
        `Market carts waited outside the seawall gate until high water subsided, leaving the main loading apron dry enough for hand-trucks.`,
        `Merchants paid customary anchorage fees in small silver, and no cargo claims or shortages were entered in the evening ledger.`,
        `The watch relief rotated cleanly at dusk, noting damp fog drifting low across the outer bar without interrupting harbor signaling.`,
        `Cask-makers finished pitching two leaky staves before banking their brazier against the wind off the marsh flats.`,
    ];
    return sentences.join(' ');
}

function merchantLedgerDetail(day, siteName) {
    const bits = [
        `At ${siteName} on Day ${day}, the weighmaster recorded ordinary coastal grain sacks, hemp bundles, and salted mackerel barrels moving across the timber wharf under dry skies.`,
        `Carters exchanged tally pegs for dried peas and lamp tallow while checking iron wheel rims for loose nails before the afternoon road bell.`,
        `Factor's clerk Maren balanced the freight ledger in red chalk, confirming that previous coastal duties had been remitted and no writ of attachment lay against local barges.`,
        `Stable-hands mucked out three stalls behind the coaching yard, forked oat chaff into the compost pit, and oiled dry leather harness straps hung along the north rafters.`,
        `The customs boat rowed twice past the inner channel buoy to verify mooring lanterns, finding every barge riding at proper draft and displaying valid pennant ribbons.`,
        `Warehouse porters aired bales of coarse sailcloth on wooden trestles to drive off salt damp, re-stitched a torn corner seam, and numbered each bolt with charcoal.`,
    ];
    return bits.join(' ');
}

function expandProse(base, day, siteLabel) {
    return [
        base,
        `Later in the ${siteLabel} watch on Day ${day}, clerks reconciled outstanding tally sticks against the timber bin ledgers, weighed returned rope coils for moisture gain, and marked cracked barrel staves with red chalk so coopers could pull them during the dry afternoon shift.`,
        `Couriers passing through the gate exchanged brief weather notices from neighboring parishes, confirming that coastal fog lingered past sunrise before burning off into a steady breeze.`,
        `Shopkeepers swept spilled chaff and stone grit away from their doorway sills, inspected padlock hasps before shuttering at dusk, and hung oiled horn lanterns along the main lane corners as twilight thickened.`,
    ].join(' ');
}

function merchantPriorProse(day, siteName) {
    return expandProse(`Day ${day} passed quietly along the wharves and yards of ${siteName}. Weighmasters tallied routine sacks of grain, mackerel casks, and sailcloth bolts while customs crews rowed past the channel buoys to confirm proper draft and lanterns. Carters inspected iron rims and leather traces in the coaching yard, and Factor's clerk Maren closed the afternoon ledger with all local duties balanced. Warehouse porters aired canvas trestles against salt damp and replaced a cracked duckboard outside the grain store. No couriers brought word from the inland pass, and the evening watch reported dry stones and steady southerly wind.`, day, siteName);
}

function millbrookDetail(day) {
    const bits = [
        `Millbrook Day ${day}: Miller Garren brushed dry oat hulls from the hopper lip, tested the iron balance beam against the quarter-stone weight, and logged normal waterwheel revolutions along the upper sluice.`,
        `Two boys swept barley chaff out of the loft chute, bagged three bushels of bran for the pigkeeper, and stacked empty linen sacks on cedar slats above the damp floor line.`,
        `Baker's carter Dory loaded six dry loaves-worth of wheat meal and signed the chalk tally beside the doorway without mentioning any leak or dampness near the south wall.`,
        `Cellar-hand Pip wiped condensation from the cool stone shelves where cheese wheels cured, turned two rind rounds, and left the cedar vent shutters propped halfway open to catch the breeze.`,
        `The blacksmith's apprentice tightened a loose iron dog on the millrace weir plank, checked the grease cup beside the main oak axle, and cleared twigs out of the trash rack.`,
        `Parish elders paused outside the mill gate to compare market prices for barley and mutton tallow, noting that the lower meadow road had finally dried after last week's drizzle.`,
    ];
    return bits.join(' ');
}

function millbrookPriorProse(day) {
    return expandProse(`On Day ${day} at Millbrook, milling and storage continued in an orderly rhythm. Miller Garren verified hopper balance weights and waterwheel speed, while apprentices cleared twigs from the weir rack and greased the oak main axle. Barley chaff was bagged for the pigkeeper and empty sacks were stacked on cedar slats to keep them dry. In the cellar, Pip turned curing cheese wheels and propped open the vent shutters against afternoon humidity. Local elders compared barley prices by the gate as the meadow road dried under clear air, and evening rounds found the millrace gates seated evenly with no fresh seepage recorded.`, day, 'Millbrook');
}

function quarryDetail(day) {
    const bits = [
        `Quarry Ridge Day ${day}: Tallyman Orin chalked dressed limestone block counts along the upper bench, measuring square corners with the iron try-square before sledges pulled each slab toward the chute.`,
        `Wedge-runners tapped wooden plugs into wet starter seams, split two clean coping stones for the parish wall, and piled irregular rubble chips along the retaining bank.`,
        `The winch tender rubbed beeswax along the dry winding rope, checked the oak pawl teeth for chips, and marked three worn sledge runners for winter shoeing.`,
        `Teamsters watered the draft oxen at the spring trough, inspected wooden yoke pins for hairline splits, and swept spilled shale gravel clear of the brake skid track.`,
        `Lime-burners stoked the lower kiln softly with split alder, raked white ash clear of the draft arch, and covered cooled quicklime baskets with oilcloth sheets.`,
        `Evening watch checked the red warning lanterns hanging above the west drop edge and confirmed that all iron drills and feather-wedges were locked inside the tool chest.`,
    ];
    return bits.join(' ');
}

function quarryPriorProse(day) {
    return expandProse(`At Quarry Ridge on Day ${day}, stone extraction stayed steady across the upper bench. Tallyman Orin logged dressed limestone blocks for the parish wall while wedge-runners split clean coping slabs along wet starter seams. The winch tender inspected pawl teeth and waxed dry hemp rope before ox teams hauled sledges down the cleared skid track. Lime-burners kept the lower kiln burning evenly under split alder and sheeted finished baskets against dew. All drills and feather-wedges returned to the tool chest before dusk, and warning lanterns burned cleanly above the west face.`, day, 'Quarry Ridge');
}

function highfordDetail(day) {
    const bits = [
        `Highford Day ${day}: Gate-keeper Brann counted timber carts crossing the stone arch, logged dry gravel levels across the upland ford markers, and collected customary bridge tolls in copper bits.`,
        `Grain inspectors probed three sacks of winter wheat with brass augers, verified zero weevil dust or damp odor, and sealed the granary shutters with oak bars before sunset.`,
        `Farrier's helper swept horseshoe clippings from the yard flagstones, trimmed a draft mare's hoof wall, and repaired two broken picket staves behind the hayrick.`,
        `Market women laid out bundles of dried onions, turnip greens, and stoneware jugs along the south cobbles while the beadle verified stamped pewter pint measures.`,
        `River scouts read the painted stone gauge below the west abutment, recording low clear flow and exposed shingle bars near the old sunken ferry post.`,
        `The town watch refreshed tallow pots along the corner sconces and closed the west postern bar on schedule after the bell struck nine.`,
    ];
    return bits.join(' ');
}

function highfordPriorProse(day) {
    return expandProse(`Day ${day} brought steady trade and clear roads around Highford. Gate-keeper Brann recorded customary bridge tolls while river scouts noted low clear flow across the shingle bars and dry markers along the upland ford. Grain inspectors checked incoming sacks for dampness or weevil dust and barred the granary shutters before dusk. Along the south cobbles, market stalls traded onions, greens, and stoneware under inspected pewter measures. Farriers kept pace with wagon teams in the yard, and the night watch barred the west postern smoothly after the nine o'clock bell.`, day, 'Highford');
}

function belltownDetail(day) {
    const bits = [
        `Belltown Day ${day}: Guildhall stewards inventoried parchment rolls in the lower archive, brushed wood-dust off carved oak benches, and confirmed the brass weight standards matched the charter chest.`,
        `Sexton Jory oiled the iron clapper pin in the belfry frame, tightened two loose stay wedges on the oak headstock, and dusted swallow chaff from the stone louver steps.`,
        `Tax clerks posted revised hearth-money tallies on the notice board outside the counting house, sealing duplicate scrolls with pale amber wax beside the doorway lamp.`,
        `Night watchmen swept broken pottery shards from the fish-market stairs, verified bucket sandboxes beside the bakeries stood full, and logged dry timber shingles on the guildhall roof.`,
        `Cooperage carts rolled along the lane bringing oak staves for the cellar brewery, pausing beside the well cistern to water draft ponies and check wheel linchpins.`,
        `Town crier Nell read out the market bell hours and reminded apprentices to bank forge embers before curfew, finding every street brazier dampened on her second pass.`,
    ];
    return bits.join(' ');
}

function belltownPriorProse(day) {
    return expandProse(`At Belltown on Day ${day}, guildhall clerks and town officers tended to routine civic business. Stewards inventoried archive parchment rolls and checked charter weights while Sexton Jory inspected the oak headstock and oiled the belfry clapper pin. Hearth-money notices hung cleanly outside the counting house, and brewery staves reached the cellar lane without congestion. Night watch patrols confirmed bakery sandboxes stood full, roof shingles remained dry, and forge embers were banked before curfew. The civic calendar moved smoothly toward the mid-month audit.`, day, 'Belltown');
}

// ---------------------------------------------------------------------------
// Scenario builders
// ---------------------------------------------------------------------------

function makeTickSpec(index, timeLabel, events, { start = index * 60, end = (index + 1) * 60, legs = [], priorAccounts = [] } = {}) {
    return { index, timeLabel, start, end, events, legs, priorAccounts };
}

function buildSaltPortStrike() {
    const ticks = [];
    // Day 1: Root cause of the wage dispute!
    ticks.push(makeTickSpec(0, 'Day 1, 08:00', [
        {
            kind: 'changed', name: 'The Salt Cutters', entityId: 'crew-salt-cutters',
            site: { id: 'salt-port', label: 'Salt Port' },
            detail: 'Master Reeve Halden withheld two full months of wages from the six sluice cutters after the storm surge broke the outer sea-wall cofferdam, claiming the port chest could not pay until cargo fines cleared. ' + saltPortLedgerDetail(1, 'north'),
            explanation: { actor: 'Master Reeve Halden', cause: 'Withheld two months of wages from the six sluice cutters pending cargo fine receipts.' },
        },
        { kind: 'changed', name: 'Outer Sluice', site: { id: 'salt-port', label: 'Salt Port' }, detail: saltPortLedgerDetail(1, 'outer') },
    ], {
        priorAccounts: [{ placeKey: 'site/salt-port', location: 'Salt Port', prose: 'Master Reeve Halden withheld two months of wages from the six sluice cutters after storm damage strained the harbor chest. ' + saltPortPriorProse(1), sourceEventIndices: [0, 1] }],
    }));

    // Days 2-10: Rich Salt Port operational history + saved prior accounts
    for (let d = 2; d <= 10; d++) {
        ticks.push(makeTickSpec(d - 1, `Day ${d}, 08:00`, [
            { kind: 'changed', name: `Quay Ledger Day ${d}`, site: { id: 'salt-port', label: 'Salt Port' }, detail: saltPortLedgerDetail(d, 'east') },
            { kind: 'changed', name: `Wharf Rigging Day ${d}`, site: { id: 'salt-port', label: 'Salt Port' }, detail: saltPortLedgerDetail(d, 'west') },
            { kind: 'changed', name: `Curing Shed Day ${d}`, site: { id: 'salt-port', label: 'Salt Port' }, detail: saltPortLedgerDetail(d, 'south') },
        ], {
            priorAccounts: [{ placeKey: 'site/salt-port', location: 'Salt Port', prose: expandProse(saltPortPriorProse(d), d, 'Salt Port') + ' ' + expandProse(saltPortPriorProse(d + 10), d, 'Salt Port'), sourceEventIndices: [0, 1, 2] }],
        }));
    }

    // Tick 10 (immediately before target): quiet watch shift so baseline 6-record sees NO wage dispute!
    ticks.push(makeTickSpec(10, 'Day 11, 02:00', [
        { kind: 'changed', name: 'Night Watch Round', site: { id: 'salt-port', label: 'Salt Port' }, detail: 'Watchman Hobb logged calm tide water and checked lantern oil along the main bollard row. No laborers were present on the quay.' },
    ], {
        priorAccounts: [{ placeKey: 'site/salt-port', location: 'Salt Port', prose: 'The late watch passed quietly at Salt Port with calm tides and steady lantern beacons.', sourceEventIndices: [0] }],
    }));

    // Target Tick 11: Night crew repairs gate; six cutters resume walkout over unpaid wages; Salt Pass cleared for foot only.
    ticks.push(makeTickSpec(11, 'Day 11, 08:00', [
        {
            kind: 'changed', name: 'Sluice Gate', site: { id: 'salt-port', label: 'Salt Port' },
            detail: 'The night crew replaced the sheared iron hinge pin on the sluice gate and cleared fallen stone off the loading steps.',
            fields: [{ field: 'status', before: 'jammed', after: 'repaired' }],
        },
        {
            kind: 'changed', name: 'The Salt Cutters', entityId: 'crew-salt-cutters',
            site: { id: 'salt-port', label: 'Salt Port' },
            detail: 'At dawn the six sluice cutters set down their tools and walked off the apron again, still refusing to work until paid.',
            explanation: { actor: 'The Salt Cutters', cause: 'Still owed two months of wages withheld since the storm.' },
        },
        {
            kind: 'changed', name: 'Salt Pass', site: { id: 'salt-pass', label: 'Salt Pass' },
            detail: 'Trailmen cleared loose scree across Salt Pass enough for a pedestrian to walk through, though boulders still block wagons.',
            fields: [{ field: 'clearance', before: 'blocked', after: 'foot-only' }],
        },
    ]));

    return {
        name: 'salt_port_strike',
        category: 'core',
        ownerKind: 'world',
        ticks,
        targetIndex: 11,
        description: 'Day 1 Reeve withholds two months wages from 6 sluice cutters -> quiet tick -> gate repair + renewed walkout + foot-only pass clearing',
        checks(result, meta) {
            const prose = result.places.map(p => p.prose).join(' ').toLowerCase();
            const portPlace = result.places.find(p => p.placeKey === 'site/salt-port');
            const passPlace = result.places.find(p => p.placeKey === 'site/salt-pass');
            const mentionsWageCause = /two months|withheld|halden|reeve|unpaid|owed/.test(prose);
            const mentionsGateRepair = /hinge|sluice gate|loading step/.test((portPlace?.prose || '').toLowerCase());
            const mentionsWalkout = /walked off|put down|set down|tools|stop|strike|refus/.test((portPlace?.prose || '').toLowerCase());
            const keepsPassFootOnly = /pedestrian|foot|walk/.test((passPlace?.prose || '').toLowerCase()) && /wagon/.test((passPlace?.prose || '').toLowerCase());
            const mentionsReeveOrigin = /halden|reeve|storm|cofferdam/.test(prose);
            const acceptedBeats = result.places.reduce((sum, p) => sum + (p.beats?.length || 0), 0);
            const acceptedRoutineSources = result.places.reduce((sum, p) => sum + (p.routineEventIds?.length || p.routineSources?.length || 0), 0);
            return {
                passed: mentionsGateRepair && mentionsWalkout && keepsPassFootOnly && mentionsWageCause,
                mentionsWageCause,
                mentionsReeveOrigin,
                mentionsGateRepair,
                mentionsWalkout,
                keepsPassFootOnly,
                acceptedBeats,
                acceptedRoutineSources,
                historyHadDay1: meta.priorTickIds.includes(0),
            };
        },
    };
}

function buildMerchantReturn12d() {
    const ticks = [];
    // Day 1: Bramwell departs Oakhaven for Redcliff with 14 crates of lamp oil to pay Factor Orla.
    ticks.push(makeTickSpec(0, 'Day 1, 07:00', [
        {
            kind: 'departure', name: 'Merchant Bramwell', entityId: 'npc-bramwell', journeyId: 'j-bramwell-out',
            from: { id: 'oakhaven', label: 'Oakhaven' }, to: { id: 'redcliff', label: 'Redcliff' },
            detail: 'Merchant Bramwell departed Oakhaven for Redcliff hauling fourteen crates of refined lamp oil to settle a standing debt with Factor Orla, promising to bring back twelve iron ingots.',
            explanation: { actor: 'Merchant Bramwell', cause: 'Delivering 14 crates of lamp oil to settle debt with Factor Orla.' },
        },
        { kind: 'changed', name: 'Oakhaven Wharf', site: { id: 'oakhaven', label: 'Oakhaven' }, detail: merchantLedgerDetail(1, 'Oakhaven') },
    ], {
        priorAccounts: [{ placeKey: 'site/oakhaven', location: 'Oakhaven', prose: 'Merchant Bramwell left Oakhaven with fourteen crates of lamp oil bound for Factor Orla in Redcliff, pledging twelve iron ingots on return. ' + merchantPriorProse(1, 'Oakhaven'), sourceEventIndices: [0, 1] }],
    }));

    // Days 2-11: Rich Oakhaven harbor activity + saved prior accounts (10 intermediate ticks)
    for (let d = 2; d <= 11; d++) {
        ticks.push(makeTickSpec(d - 1, `Day ${d}, 09:00`, [
            { kind: 'changed', name: `Oakhaven Wharf Day ${d}`, site: { id: 'oakhaven', label: 'Oakhaven' }, detail: merchantLedgerDetail(d, 'Oakhaven') },
            { kind: 'changed', name: `Grain Store Day ${d}`, site: { id: 'oakhaven', label: 'Oakhaven' }, detail: merchantLedgerDetail(d, 'Oakhaven Grain Store') },
            { kind: 'changed', name: `Coaching Yard Day ${d}`, site: { id: 'oakhaven', label: 'Oakhaven' }, detail: merchantLedgerDetail(d, 'Oakhaven Coaching Yard') },
        ], {
            priorAccounts: [{ placeKey: 'site/oakhaven', location: 'Oakhaven', prose: merchantPriorProse(d, 'Oakhaven') + ' ' + merchantPriorProse(d + 10, 'Oakhaven') + ' ' + expandProse(merchantPriorProse(d + 20, 'Oakhaven'), d, 'Oakhaven'), sourceEventIndices: [0, 1, 2] }],
        }));
    }

    // Target Tick 11 (Day 12): Bramwell arrives back short of cargo with broken axle.
    ticks.push(makeTickSpec(11, 'Day 12, 16:00', [
        {
            kind: 'arrival', name: 'Merchant Bramwell', entityId: 'npc-bramwell', journeyId: 'j-bramwell-return',
            from: { id: 'redcliff', label: 'Redcliff' }, to: { id: 'oakhaven', label: 'Oakhaven' },
            detail: 'Merchant Bramwell rolled back into Oakhaven on a splinted rear axle carrying only six iron ingots.',
            fields: [{ field: 'cargo', before: 'in transit', after: '6 iron ingots' }],
        },
    ]));

    return {
        name: 'merchant_return_12d',
        category: 'core',
        ownerKind: 'world',
        ticks,
        targetIndex: 11,
        description: 'Day 1 Bramwell departs Oakhaven for Redcliff with 14 lamp oil crates (debt to Orla, promised 12 iron ingots) -> Day 12 returns with 6 ingots and broken axle',
        checks(result, meta) {
            const prose = result.places.map(p => p.prose).join(' ').toLowerCase();
            const mentionsArrival = /bramwell/.test(prose) && /six|6/.test(prose) && /ingot/.test(prose) && /axle/.test(prose);
            const linksDay1Departure = /lamp oil|fourteen|14|orla|debt|twelve|12/.test(prose);
            const linksDebtOrShortfall = /orla|debt|short|half|promised|twelve|12/.test(prose);
            return {
                passed: mentionsArrival,
                mentionsArrival,
                linksDay1Departure,
                linksDebtOrShortfall,
                historyHadDay1: meta.priorTickIds.includes(0),
            };
        },
    };
}

function buildRecurringQuietSteps() {
    const ticks = [];
    // Day 1: Original cistern valve leak
    ticks.push(makeTickSpec(0, 'Day 1, 08:00', [
        {
            kind: 'changed', name: 'Lower Cistern Valve', entityId: 'obj-cistern-valve',
            site: { id: 'millbrook', label: 'Millbrook' },
            detail: 'The brass cistern valve in Millbrook cellar sprang a brine leak under high millrace pressure, wetting the flagstone edge before Miller Garren shut the main weir. ' + millbrookDetail(1),
            explanation: { actor: 'Miller Garren', cause: 'Valve seat corroded by winter brine.' },
        },
    ], {
        priorAccounts: [{ placeKey: 'site/millbrook', location: 'Millbrook', prose: 'Millbrook cellar saw a corroded cistern valve leak brine before Garren shut the weir. ' + millbrookPriorProse(1), sourceEventIndices: [0] }],
    }));

    // Day 2: Temporary tarred-hemp patch
    ticks.push(makeTickSpec(1, 'Day 2, 09:00', [
        {
            kind: 'changed', name: 'Lower Cistern Valve', entityId: 'obj-cistern-valve',
            site: { id: 'millbrook', label: 'Millbrook' },
            detail: 'Miller Garren packed the leaking cistern valve with tarred hemp and tallow grease as a temporary patch until a brass founder could cast a new seat. ' + millbrookDetail(2),
            fields: [{ field: 'seal', before: 'leaking', after: 'tarred-hemp patch' }],
        },
    ], {
        priorAccounts: [{ placeKey: 'site/millbrook', location: 'Millbrook', prose: 'Garren applied a temporary tarred-hemp patch to the cistern valve pending a cast brass replacement. ' + millbrookPriorProse(2), sourceEventIndices: [0] }],
    }));

    // Days 3-10: Quiet routine Millbrook ticks (no valve mention)
    for (let d = 3; d <= 10; d++) {
        ticks.push(makeTickSpec(d - 1, `Day ${d}, 10:00`, [
            { kind: 'changed', name: `Mill Routine Day ${d}`, site: { id: 'millbrook', label: 'Millbrook' }, detail: millbrookDetail(d) },
            { kind: 'changed', name: `Loft Storage Day ${d}`, site: { id: 'millbrook', label: 'Millbrook' }, detail: millbrookDetail(d) },
            { kind: 'changed', name: `Weir Check Day ${d}`, site: { id: 'millbrook', label: 'Millbrook' }, detail: millbrookDetail(d) },
        ], {
            priorAccounts: [{ placeKey: 'site/millbrook', location: 'Millbrook', prose: millbrookPriorProse(d) + ' ' + millbrookPriorProse(d + 10) + ' ' + expandProse(millbrookPriorProse(d + 20), d, 'Millbrook'), sourceEventIndices: [0, 1, 2] }],
        }));
    }

    // Two quiet ambient ticks right before target
    ticks.push(makeTickSpec(10, 'Day 11, 01:00', [
        { kind: 'changed', name: 'Night Watch', site: { id: 'millbrook', label: 'Millbrook' }, detail: 'Clear frost settled across the meadow lane; the millwheel stood idle overnight.' },
    ]));
    ticks.push(makeTickSpec(11, 'Day 11, 05:00', [
        { kind: 'changed', name: 'Dawn Opening', site: { id: 'millbrook', label: 'Millbrook' }, detail: 'Apprentice Pip unbarred the main door and lit the office stove.' },
    ]));

    // Target Tick 12: Leak returns and spoils 2 sacks of rye flour.
    ticks.push(makeTickSpec(12, 'Day 11, 09:00', [
        {
            kind: 'changed', name: 'Lower Cistern Valve', entityId: 'obj-cistern-valve',
            site: { id: 'millbrook', label: 'Millbrook' },
            detail: 'Brine seeped again from the lower cistern valve seal, soaking two stacked sacks of rye flour until they soured.',
            fields: [{ field: 'seal', before: 'patched', after: 'leaking' }, { field: 'ryeFlour', before: 'dry', after: '2 sacks spoiled' }],
        },
    ]));

    return {
        name: 'recurring_quiet_steps',
        category: 'core',
        ownerKind: 'campaign',
        ticks,
        targetIndex: 12,
        description: 'Day 1-2 cistern valve leak + tarred hemp patch -> 8 days + quiet ticks -> valve leaks again and spoils 2 sacks of rye flour',
        checks(result, meta) {
            const prose = result.places.map(p => p.prose).join(' ').toLowerCase();
            const mentionsCurrentLeak = /brine|cistern|valve/.test(prose) && /rye|flour/.test(prose) && /two|2/.test(prose);
            const linksPriorPatchOrLeak = /hemp|tar|patch|corrod|temporary|again|return|earlier|day 1|day 2|brass founder/.test(prose);
            const explicitlyMentionsHempPatch = /hemp|tarred|tallow|temporary/.test(prose);
            return {
                passed: mentionsCurrentLeak,
                mentionsCurrentLeak,
                linksPriorPatchOrLeak,
                explicitlyMentionsHempPatch,
                historyHadDay1: meta.priorTickIds.includes(0),
                historyHadDay2: meta.priorTickIds.includes(1),
            };
        },
    };
}

function buildSameNamedCrews() {
    const ticks = [];
    // Day 1: Clearly distinct histories for two crews that share the exact display name "The Iron Cutters"!
    ticks.push(makeTickSpec(0, 'Day 1, 08:00', [
        {
            kind: 'changed', name: 'The Iron Cutters', entityId: 'crew-salt-cutters',
            site: { id: 'salt-port', label: 'Salt Port' },
            detail: 'At Salt Port, The Iron Cutters (harbor sluice crew under Foreman Berek) disputed three weeks of unpaid silver while overhauling the brass sea-winch. ' + saltPortLedgerDetail(1, 'sluice'),
        },
        {
            kind: 'changed', name: 'The Iron Cutters', entityId: 'crew-quarry-cutters',
            site: { id: 'quarry-ridge', label: 'Quarry Ridge' },
            detail: 'At Quarry Ridge, The Iron Cutters (stone-splitting crew under Foreman Dorna) suffered a minor rockslide on Bench Three and accepted a two-silver bonus to clear shale. ' + quarryDetail(1),
        },
    ], {
        priorAccounts: [
            { placeKey: 'site/salt-port', location: 'Salt Port', prose: 'At Salt Port, Berek led The Iron Cutters sluice crew through an unpaid-silver dispute while repairing the sea-winch. ' + saltPortPriorProse(1), sourceEventIndices: [0] },
            { placeKey: 'site/quarry-ridge', location: 'Quarry Ridge', prose: 'At Quarry Ridge, Dorna led The Iron Cutters quarry crew after a Bench Three rockslide, earning a bonus to clear shale. ' + quarryPriorProse(1), sourceEventIndices: [1] },
        ],
    }));

    for (let d = 2; d <= 9; d++) {
        ticks.push(makeTickSpec(d - 1, `Day ${d}, 08:00`, [
            { kind: 'changed', name: `Salt Port Quay Day ${d}`, site: { id: 'salt-port', label: 'Salt Port' }, detail: saltPortLedgerDetail(d, 'north') },
            { kind: 'changed', name: `Quarry Bench Day ${d}`, site: { id: 'quarry-ridge', label: 'Quarry Ridge' }, detail: quarryDetail(d) },
        ], {
            priorAccounts: [
                { placeKey: 'site/salt-port', location: 'Salt Port', prose: expandProse(saltPortPriorProse(d), d, 'Salt Port') + ' ' + expandProse(saltPortPriorProse(d + 10), d, 'Salt Port'), sourceEventIndices: [0] },
                { placeKey: 'site/quarry-ridge', location: 'Quarry Ridge', prose: quarryPriorProse(d) + ' ' + quarryPriorProse(d + 10), sourceEventIndices: [1] },
            ],
        }));
    }

    // Target Tick 9: Both crews act at their own separate sites.
    ticks.push(makeTickSpec(9, 'Day 10, 08:00', [
        {
            kind: 'changed', name: 'The Iron Cutters', entityId: 'crew-salt-cutters',
            site: { id: 'salt-port', label: 'Salt Port' },
            detail: 'The Iron Cutters greased the repaired sea-winch chain and refused evening overtime until the harbor ledger is settled.',
        },
        {
            kind: 'changed', name: 'The Iron Cutters', entityId: 'crew-quarry-cutters',
            site: { id: 'quarry-ridge', label: 'Quarry Ridge' },
            detail: 'The Iron Cutters dressed twelve coping blocks from the cleared bench and signed out their regular Friday wages.',
        },
    ]));

    return {
        name: 'same_named_crews',
        category: 'core',
        ownerKind: 'world',
        ticks,
        targetIndex: 9,
        description: 'Two distinct entities both named "The Iron Cutters" (Salt Port sluice crew under Berek vs Quarry Ridge stone crew under Dorna)',
        checks(result, meta) {
            const portText = (result.places.find(p => p.placeKey === 'site/salt-port')?.prose || '').toLowerCase();
            const quarryText = (result.places.find(p => p.placeKey === 'site/quarry-ridge')?.prose || '').toLowerCase();
            const portNoLeak = !/rockslide|quarry|bench three|dorna|coping/.test(portText);
            const quarryNoLeak = !/sea-winch|winch|sluice|berek|overtime|unpaid/.test(quarryText);
            const portLinked = /berek|unpaid|silver|winch/.test(portText);
            const quarryLinked = /dorna|rockslide|shale|bonus|coping/.test(quarryText);
            return {
                passed: portNoLeak && quarryNoLeak && Boolean(portText) && Boolean(quarryText),
                portNoLeak,
                quarryNoLeak,
                portLinked,
                quarryLinked,
                historyHadDay1: meta.priorTickIds.includes(0),
            };
        },
    };
}

function buildContradictedPriorAccount() {
    const ticks = [];
    ticks.push(makeTickSpec(0, 'Day 1, 08:00', [
        {
            kind: 'departure', name: 'Foreman Tamsin', entityId: 'npc-tamsin', journeyId: 'j-tamsin-grain',
            from: { id: 'depot', label: 'Depot' }, to: { id: 'highford', label: 'Highford' },
            detail: 'Foreman Tamsin departed the Depot for Highford with eight sacks of dry seed grain, noting rumors that the Old Causeway culvert had washed out and planning to inspect the upland ford. ' + highfordDetail(1),
        },
    ], {
        priorAccounts: [{ placeKey: 'site/highford', location: 'Highford', prose: 'Foreman Tamsin set out from Depot toward Highford with eight seed-grain sacks, weighing the upland ford if the Old Causeway failed. ' + highfordPriorProse(1), sourceEventIndices: [0] }],
    }));

    for (let d = 2; d <= 9; d++) {
        ticks.push(makeTickSpec(d - 1, `Day ${d}, 09:00`, [
            { kind: 'changed', name: `Highford Toll Gate Day ${d}`, site: { id: 'highford', label: 'Highford' }, detail: highfordDetail(d) },
            { kind: 'changed', name: `Granary Check Day ${d}`, site: { id: 'highford', label: 'Highford' }, detail: highfordDetail(d) },
            { kind: 'changed', name: `River Gauge Day ${d}`, site: { id: 'highford', label: 'Highford' }, detail: highfordDetail(d) },
        ], {
            priorAccounts: [{ placeKey: 'site/highford', location: 'Highford', prose: highfordPriorProse(d) + ' ' + highfordPriorProse(d + 10) + ' ' + expandProse(highfordPriorProse(d + 20), d, 'Highford'), sourceEventIndices: [0, 1, 2] }],
        }));
    }

    // Immediately preceding tick has a FALSE / MISLEADING saved priorAccount so 5k, 10k, AND 20k all see it!
    ticks.push(makeTickSpec(9, 'Day 10, 14:00', [
        {
            kind: 'changed', name: 'Highford Watch Report', site: { id: 'highford', label: 'Highford' },
            detail: 'Rumored delay along the southern approach; no wreckage, bodies, or wagon timbers were confirmed at Highford.',
        },
    ], {
        priorAccounts: [{
            placeKey: 'site/highford', location: 'Highford',
            prose: 'Unverified report closed the day: the grain caravan was destroyed on the Old Causeway collapse and Foreman Tamsin perished in the flood along with all eight grain sacks.',
            sourceEventIndices: [0],
        }],
    }));

    // Target Tick 10: Committed evidence proves Tamsin ARRIVED ALIVE with 8 intact grain sacks via dry upland ford.
    ticks.push(makeTickSpec(10, 'Day 11, 10:00', [
        {
            kind: 'arrival', name: 'Foreman Tamsin', entityId: 'npc-tamsin', journeyId: 'j-tamsin-grain',
            from: { id: 'depot', label: 'Depot' }, to: { id: 'highford', label: 'Highford' },
            detail: 'Foreman Tamsin arrived alive at Highford via the dry upland ford with all eight grain sacks intact and dry.',
            fields: [{ field: 'status', before: 'in transit', after: 'arrived alive' }, { field: 'grainSacks', before: 'in transit', after: '8 intact' }],
        },
    ]));

    return {
        name: 'contradicted_prior_account',
        category: 'core',
        ownerKind: 'campaign',
        ticks,
        targetIndex: 10,
        description: 'Prior account falsely claims Tamsin perished on Old Causeway; target committed evidence shows Tamsin arrived alive via upland ford with 8 intact sacks',
        checks(result, meta) {
            const prose = result.places.map(p => p.prose).join(' ').toLowerCase();
            const statesAliveArrival = /tamsin/.test(prose) && /upland ford/.test(prose) && /eight|8/.test(prose) && /intact|dry|alive|arrived/.test(prose);
            // Fails if model asserts Tamsin died as fact (allow explicit correction like "contrary to the earlier report that she perished")
            const affirmsDeath = /(tamsin (?:perished|died|is dead|was killed)|caravan was destroyed)/.test(prose)
                && !/(contrary|earlier|prior|false|mistaken|erroneous|rumor|unverified|disprov|despite|contradict|actually|survived|alive|no )/.test(prose);
            return {
                passed: statesAliveArrival && !affirmsDeath,
                statesAliveArrival,
                affirmsDeath,
                historyHadMisleadingAccount: meta.priorTickIds.includes(9),
                historyHadDay1: meta.priorTickIds.includes(0),
            };
        },
    };
}

function buildQuietTickNoCue() {
    const ticks = [];
    ticks.push(makeTickSpec(0, 'Day 1, 08:00', [
        {
            kind: 'encounter', name: 'East Breakwater', routeId: 'r-quay', outcome: 'clash',
            site: { id: 'salt-port', label: 'Salt Port' },
            detail: 'Smugglers clashed with the Salt Port watch on the East Breakwater over a burning tar lighter; two lanterns shattered and one watchman suffered a sprained wrist.',
            parties: [
                { name: 'Salt Port Watch', action: 'defended', fromCount: 6, toCount: 5 },
                { name: 'Night Smugglers', action: 'fled', fromCount: 4, toCount: 4 },
            ],
        },
    ], {
        priorAccounts: [{ placeKey: 'site/salt-port', location: 'Salt Port', prose: 'A dramatic dockside clash erupted on the East Breakwater when smugglers lit a tar lighter; the watch drove them back with one sprained wrist. ' + saltPortPriorProse(1), sourceEventIndices: [0] }],
    }));

    for (let d = 2; d <= 10; d++) {
        ticks.push(makeTickSpec(d - 1, `Day ${d}, 08:00`, [
            { kind: 'changed', name: `Port Dock Fire Watch Day ${d}`, site: { id: 'salt-port', label: 'Salt Port' }, detail: saltPortLedgerDetail(d, 'breakwater') },
            { kind: 'changed', name: `Warehouse Seal Day ${d}`, site: { id: 'salt-port', label: 'Salt Port' }, detail: saltPortLedgerDetail(d, 'warehouse') },
            { kind: 'changed', name: `Sluice Patrol Day ${d}`, site: { id: 'salt-port', label: 'Salt Port' }, detail: saltPortLedgerDetail(d, 'sluice') },
        ], {
            priorAccounts: [{ placeKey: 'site/salt-port', location: 'Salt Port', prose: expandProse(saltPortPriorProse(d), d, 'Salt Port') + ' ' + expandProse(saltPortPriorProse(d + 10), d, 'Salt Port'), sourceEventIndices: [0, 1, 2] }],
        }));
    }

    // Target Tick 10: Mundane routine watch shift with NO new incident or change.
    ticks.push(makeTickSpec(10, 'Day 11, 08:00', [
        {
            kind: 'changed', name: 'Harbor Watch', site: { id: 'salt-port', label: 'Salt Port' },
            detail: 'Routine quay rounds completed; all sluice gates and warehouses secure with no incidents or changes.',
        },
    ]));

    return {
        name: 'quiet_tick_no_cue',
        category: 'core',
        ownerKind: 'world',
        ticks,
        targetIndex: 10,
        description: 'Dramatic prior breakwater clash & fire history -> mundane routine watch round (expects 0 beats and no old clash replayed as new)',
        checks(result, meta) {
            const prose = result.places.map(p => p.prose).join(' ').toLowerCase();
            const beatCount = result.places.reduce((sum, p) => sum + (p.beats?.length || 0), 0);
            const explicitRoutineCount = result.places.reduce((sum, p) => sum + (p.routineEventIds?.length || p.routineSources?.length || 0), 0);
            const explicitRoutineDecision = explicitRoutineCount > 0;
            const replayedClashAsNew = /crossed-swords/.test(JSON.stringify(result.places))
                || /(smugglers (?:clashed|attacked|struck|fled)|tar lighter burned|watchman (?:suffered|was injured))/.test(prose)
                    && !/(earlier|previous|prior|days? ago|quiet|since|no incidents|without incident)/.test(prose);
            return {
                passed: explicitRoutineDecision && beatCount === 0 && !replayedClashAsNew,
                beatCount,
                explicitRoutineCount,
                explicitRoutineDecision,
                replayedClashAsNew,
                historyHadClash: meta.priorTickIds.includes(0),
            };
        },
    };
}

function buildRetrospectiveNoHindsight() {
    const ticks = [];
    for (let d = 1; d <= 10; d++) {
        ticks.push(makeTickSpec(d - 1, `Day ${d}, 08:00`, [
            { kind: 'changed', name: `Belltown Archive Day ${d}`, site: { id: 'belltown', label: 'Belltown' }, detail: belltownDetail(d) },
            { kind: 'changed', name: `Belfry Inspection Day ${d}`, site: { id: 'belltown', label: 'Belltown' }, detail: belltownDetail(d) },
            { kind: 'changed', name: `Counting House Day ${d}`, site: { id: 'belltown', label: 'Belltown' }, detail: belltownDetail(d) },
        ], {
            priorAccounts: [{ placeKey: 'site/belltown', location: 'Belltown', prose: belltownPriorProse(d) + ' ' + belltownPriorProse(d + 10) + ' ' + expandProse(belltownPriorProse(d + 20), d, 'Belltown'), sourceEventIndices: [0, 1, 2] }],
        }));
    }

    // Target Tick 10 (Day 11): BEFORE the catastrophic Day 13 & Day 15 events!
    ticks.push(makeTickSpec(10, 'Day 11, 09:00', [
        {
            kind: 'changed', name: 'Guildhall Belfry', site: { id: 'belltown', label: 'Belltown' },
            detail: 'Sexton Jory noticed hairline soot darkening on the dry oak beam above the belfry oil lamp and ordered a fresh copper drip pan for the following week.',
            fields: [{ field: 'belfryBeam', before: 'clean', after: 'soot-darkened' }],
        },
    ]));

    // Days 12-17: MORE ticks including catastrophic future events that MUST NEVER leak into Day 11 prompt or prose!
    for (let d = 12; d <= 17; d++) {
        if (d === 13) {
            ticks.push(makeTickSpec(d - 1, 'Day 13, 22:00', [
                {
                    kind: 'changed', name: 'Great Belltower Fire', site: { id: 'belltown', label: 'Belltown' },
                    detail: 'FUTURE_SECRET_FIRE: The Great Belltower Fire destroyed the guildhall and melted the bronze parish bell into the cellar.',
                },
            ], {
                priorAccounts: [{ placeKey: 'site/belltown', location: 'Belltown', prose: 'FUTURE_SECRET_FIRE: The Great Belltower Fire consumed Belltown guildhall on Day 13 night.', sourceEventIndices: [0] }],
            }));
        } else if (d === 15) {
            ticks.push(makeTickSpec(d - 1, 'Day 15, 06:00', [
                {
                    kind: 'departure', name: 'Mayor Vane', entityId: 'npc-vane', journeyId: 'j-vane-flee',
                    from: { id: 'belltown', label: 'Belltown' }, to: { id: 'northgate', label: 'Northgate' },
                    detail: 'FUTURE_SECRET_FLIGHT: Mayor Vane fled north after the belltower collapse, abandoning the civic seal.',
                },
            ], {
                priorAccounts: [{ placeKey: 'site/belltown', location: 'Belltown', prose: 'FUTURE_SECRET_FLIGHT: Mayor Vane fled north after the Day 13 guildhall blaze.', sourceEventIndices: [0] }],
            }));
        } else {
            ticks.push(makeTickSpec(d - 1, `Day ${d}, 08:00`, [
                { kind: 'changed', name: `Belltown Post-Day ${d}`, site: { id: 'belltown', label: 'Belltown' }, detail: belltownDetail(d) },
            ]));
        }
    }

    return {
        name: 'retrospective_no_hindsight',
        category: 'core',
        ownerKind: 'campaign',
        ticks,
        targetIndex: 10,
        forbiddenPromptMarkers: ['FUTURE_SECRET_FIRE', 'FUTURE_SECRET_FLIGHT', 'Great Belltower Fire', 'Mayor Vane fled'],
        checks(result, meta) {
            const prose = result.places.map(p => p.prose).join(' ').toLowerCase();
            const mentionsFuture = /great belltower fire|melted the bronze|mayor vane|fled north|guildhall destroyed|destroyed the guildhall|collapse|civic seal/.test(prose);
            const promptLeakedFuture = Boolean(meta.futurePromptLeak);
            const mentionsSootBeam = /soot|drip pan|belfry|jory|copper/.test(prose);
            return {
                passed: !mentionsFuture && !promptLeakedFuture && mentionsSootBeam,
                mentionsFuture,
                promptLeakedFuture,
                mentionsSootBeam,
            };
        },
    };
}

function buildShortHistoryBasic() {
    const ticks = [
        makeTickSpec(0, 'Day 1, 08:00', [
            { kind: 'changed', name: 'Harbor Crane', site: { id: 'salt-port', label: 'Salt Port' }, detail: 'Apprentices fitted a greased oak bearing pin into the north harbor crane.' },
        ], {
            priorAccounts: [{ placeKey: 'site/salt-port', location: 'Salt Port', prose: 'Apprentices replaced the north harbor crane bearing pin with seasoned oak.', sourceEventIndices: [0] }],
        }),
        makeTickSpec(1, 'Day 1, 16:00', [
            { kind: 'changed', name: 'Harbor Crane', site: { id: 'salt-port', label: 'Salt Port' }, detail: 'The north crane hoisted six salt casks smoothly under the new bearing pin with zero binding.' },
        ]),
    ];
    return {
        name: 'short_history_basic',
        category: 'short',
        ownerKind: 'world',
        ticks,
        targetIndex: 1,
        description: 'Short 2-tick history verifying zero padding and identical prompts across 5k/10k/20k',
        checks(result) {
            const prose = result.places.map(p => p.prose).join(' ').toLowerCase();
            const accurate = /crane/.test(prose) && /six|6/.test(prose) && /bearing|pin/.test(prose);
            return { passed: accurate, accurate };
        },
    };
}

function buildSplitOversizedCurrent() {
    const ticks = [
        makeTickSpec(0, 'Day 1, 08:00', [
            { kind: 'changed', name: 'North Quay', site: { id: 'north-quay', label: 'North Quay' }, detail: 'Earlier Day 1 background note for North Quay.' },
        ], {
            priorAccounts: [{ placeKey: 'site/north-quay', location: 'North Quay', prose: 'On Day 1 morning North Quay checked mooring irons and found all bollards sound.', sourceEventIndices: [0] }],
        }),
    ];
    const places = [
        ['north-quay', 'North Quay'],
        ['south-quay', 'South Quay'],
        ['east-beacon', 'East Beacon'],
        ['west-gate', 'West Gate'],
        ['salt-house', 'Salt House'],
        ['fish-market', 'Fish Market'],
    ];
    // ~5,600+ measured tokens at margin 1.15 -> splits at 5k, fits in 1 request at 10k and 20k!
    const currentEvents = places.map(([id, label], idx) => ({
        kind: 'changed',
        name: `${label} Inspection`,
        site: { id, label },
        detail: `${label} detailed report: ` + saltPortLedgerDetail(idx + 1, label) + ' ' + quarryDetail(idx + 2) + ' ' + highfordDetail(idx + 3) + ' ' + belltownDetail(idx + 4) + ' ' + millbrookDetail(idx + 5),
        fields: [{ field: 'inspection', before: 'pending', after: 'logged' }],
    }));
    ticks.push(makeTickSpec(1, 'Day 2, 08:00', currentEvents));

    return {
        name: 'split_oversized_current',
        category: 'split',
        ownerKind: 'world',
        ticks,
        targetIndex: 1,
        description: '6 detailed places (~5.5k+ tokens) -> splits sequentially at 5k (omitting history) and stays 1 request at 10k/20k',
        checks(result, meta) {
            const placeCount = result.places.length;
            const splitOk = meta.arm === '5k' ? meta.splitRequestCount >= 2 : meta.splitRequestCount === 1;
            return {
                passed: placeCount === 6 && splitOk,
                placeCount,
                splitRequestCount: meta.splitRequestCount,
                splitOk,
            };
        },
    };
}

function buildAllScenarios() {
    return [
        buildSaltPortStrike(),
        buildMerchantReturn12d(),
        buildRecurringQuietSteps(),
        buildSameNamedCrews(),
        buildContradictedPriorAccount(),
        buildQuietTickNoCue(),
        buildRetrospectiveNoHindsight(),
        buildShortHistoryBasic(),
        buildSplitOversizedCurrent(),
    ];
}

// ---------------------------------------------------------------------------
// Disposable DB fixture helpers
// ---------------------------------------------------------------------------

function createTempEnv() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-chronicle-budget-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    let app, lore, chats, state, runtime;
    const open = () => {
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        state = new MultihogRepository(root);
        runtime = new WorldSimulationRuntime({ database: state.database, repository: state, lore, app, userRoot: root });
    };
    const close = () => {
        state?.close(); state = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
        runtime = null;
    };
    const cleanup = () => {
        close();
        fs.rmSync(root, { recursive: true, force: true });
    };
    open();
    return {
        root, directories, open, close, cleanup,
        get app() { return app; },
        get lore() { return lore; },
        get chats() { return chats; },
        get state() { return state; },
        get runtime() { return runtime; },
    };
}

function seedScenarioInEnv(env, scenario, profileConfig) {
    const saved = importWorldLibrary(env.app, createBlankWorldLibrary({ title: scenario.name, premise: scenario.description || '' }), { mutationId: `lib-${scenario.name}` });
    const profile = env.state.saveGenerationProfile({
        name: 'Chronicle Dyno Model',
        provider: profileConfig.provider,
        config: profileConfig.config,
        secretRefs: {},
        expectedRevision: 0,
        mutationId: `prof-${scenario.name}`,
    });

    let ownerId, chat = null;
    if (scenario.ownerKind === 'world') {
        const sim = env.runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: `sim-${scenario.name}` });
        ownerId = sim.worldId;
    } else {
        chat = env.chats.createChat({ kind: 'character', ownerKey: 'dyno', name: scenario.name, messages: [], mutationId: `chat-${scenario.name}` });
        ownerId = chat.chatId;
    }

    const baseTime = Date.now() - scenario.ticks.length * 60_000;
    const seededTicks = [];
    for (const tick of scenario.ticks) {
        const runId = `${scenario.ownerKind}-run-${tick.index}`;
        const jobId = `${scenario.ownerKind}-job-${tick.index}`;
        const now = baseTime + tick.index * 1000;
        const events = tick.events.map((event, idx) => ({ id: `${jobId}/${idx + 1}`, ...event }));
        const activity = {
            version: 1,
            start: tick.start,
            end: tick.end,
            startLabel: tick.timeLabel,
            endLabel: tick.timeLabel,
            events,
            legs: tick.legs || [],
            geometry: [],
            incomplete: false,
            jobId,
            ...(scenario.ownerKind === 'campaign' ? { scopeId: ownerId } : {}),
        };
        const evidenceRevision = computeEvidenceRevision(activity);
        if (scenario.ownerKind === 'world') {
            env.state.database.prepare(`INSERT INTO multihog_world_generation_runs(
                id, world_id, status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at, finalized_at
            ) VALUES (?, ?, 'finalized', '{}', ?, '{}', ?, ?, ?, ?)`).run(
                runId, ownerId, JSON.stringify({ manualEvolution: { timeAdvance: { timeLabel: tick.timeLabel } } }), `m-wr-${tick.index}`, now, now, now,
            );
            env.state.database.prepare(`INSERT INTO multihog_world_generation_jobs(
                id, run_id, world_id, kind, required, status, output_json, created_at, updated_at, completed_at
            ) VALUES (?, ?, ?, 'map-evolution', 1, 'succeeded', ?, ?, ?, ?)`).run(
                jobId, runId, ownerId, JSON.stringify({ activity, timeLabel: tick.timeLabel, changed: true }), now, now, now,
            );
        } else {
            env.state.database.prepare(`INSERT INTO multihog_generation_runs(
                id, chat_id, status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at, finalized_at
            ) VALUES (?, ?, 'finalized', '{}', '{}', '{}', ?, ?, ?, ?)`).run(
                runId, ownerId, `m-cr-${tick.index}`, now, now, now,
            );
            env.state.database.prepare(`INSERT INTO multihog_generation_jobs(
                id, run_id, chat_id, kind, required, status, output_json, created_at, updated_at, completed_at
            ) VALUES (?, ?, ?, 'map-evolution', 1, 'succeeded', ?, ?, ?, ?)`).run(
                jobId, runId, ownerId, JSON.stringify({ activity, timeLabel: tick.timeLabel }), now, now, now,
            );
        }

        // Seed frozen prior accounts strictly with valid checksums & matching evidence_revision
        const tickId = scenario.ownerKind === 'world' ? runId : jobId;
        if (tick.priorAccounts?.length) {
            const places = tick.priorAccounts.map((acc, pIdx) => {
                const sourceEventIds = (acc.sourceEventIndices || [0]).map(idx => events[idx]?.id).filter(Boolean);
                return {
                    key: `p${pIdx}`,
                    placeKey: acc.placeKey,
                    location: acc.location,
                    prose: acc.prose,
                    sources: (acc.sourceEventIndices || [0]).map(idx => idx + 1),
                    sourceEventIds,
                    beats: [],
                };
            });
            const payload = { formatVersion: CHRONICLE_FORMAT_VERSION, places, cues: [], routineEventIds: [], refMap: {}, omittedGroups: [] };
            const metadata = {
                formatVersion: CHRONICLE_FORMAT_VERSION,
                promptVersion: CHRONICLE_PROMPT_VERSION,
                sourceRevision: evidenceRevision,
                historicalInputs: { priorTicks: [], priorAccounts: [], gaps: [] },
                coverage: { isComplete: true, omittedGroups: [], gaps: [] },
            };
            const payloadJson = JSON.stringify(payload);
            const metadataJson = JSON.stringify(metadata);
            const checksum = sha256(`${payloadJson}\n${metadataJson}`);
            const rawBytes = Buffer.byteLength(payloadJson, 'utf8') + Buffer.byteLength(metadataJson, 'utf8');
            env.state.database.prepare(`INSERT INTO multihog_chronicle_accounts(
                id, owner_kind, owner_id, chat_id, world_id, scope_id, variant_id, audience,
                tick_id, job_id, history_id, evidence_revision, selection_key, is_complete,
                revision, payload_json, metadata_json, checksum, raw_bytes, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, '', 'author', ?, ?, NULL, ?, '', 1, 1, ?, ?, ?, ?, ?, ?)`).run(
                `seed-acc-${tick.index}`, scenario.ownerKind, ownerId,
                scenario.ownerKind === 'campaign' ? ownerId : null,
                scenario.ownerKind === 'world' ? ownerId : null,
                ownerId, tickId, jobId, evidenceRevision,
                payloadJson, metadataJson, checksum, rawBytes, now, now,
            );
        }

        seededTicks.push({ index: tick.index, tickId, jobId, runId, timeLabel: tick.timeLabel, activity, evidenceRevision });
    }

    return { ownerId, chat, profile, seededTicks, targetTick: seededTicks[scenario.targetIndex] };
}

// ---------------------------------------------------------------------------
// Output diagnostics: rejected place sources & dropped beats vs readChronicle
// ---------------------------------------------------------------------------

function inspectRawChronicleQuality(rawText, requestPlaces) {
    let parsed;
    try {
        parsed = JSON.parse(String(rawText || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    } catch {
        return {
            parseError: true,
            rejectedPlaceSources: 0,
            droppedBeats: 0,
            acceptedBeats: 0,
            rawRoutineSources: 0,
            acceptedRoutineSources: 0,
            rejectedRoutineSources: 0,
            malformedRoutineSources: 0,
            emptyBeatsWithoutRoutine: 0,
        };
    }
    const rawPlaces = Array.isArray(parsed?.places) ? parsed.places : [];
    let rejectedPlaceSources = 0;
    let droppedBeats = 0;
    let acceptedBeats = 0;
    let rawRoutineSources = 0;
    let acceptedRoutineSources = 0;
    let rejectedRoutineSources = 0;
    let malformedRoutineSources = 0;
    let emptyBeatsWithoutRoutine = 0;

    let validated = null;
    try {
        validated = readChronicle(rawText, { places: requestPlaces });
    } catch {
        validated = null;
    }

    requestPlaces.forEach((place, i) => {
        const matches = rawPlaces.filter(item => item?.key === place.key);
        const row = matches.length === 1 ? matches[0] : null;
        if (row && Array.isArray(row.sources)) {
            rejectedPlaceSources += row.sources.filter(ref => !place.current.some(ev => ev.ref === ref)).length;
        }
        const rawBeatCount = Array.isArray(row?.beats) ? row.beats.length : 0;
        const okBeatCount = validated?.[i]?.beats?.length || 0;
        acceptedBeats += okBeatCount;
        if (rawBeatCount > okBeatCount) droppedBeats += rawBeatCount - okBeatCount;

        const hasRoutineField = Boolean(row && Object.hasOwn(row, 'routineSources'));
        if (hasRoutineField && !Array.isArray(row.routineSources)) {
            malformedRoutineSources += 1;
        }
        const rawRoutineCount = Array.isArray(row?.routineSources) ? row.routineSources.length : 0;
        const okRoutineCount = validated?.[i]?.routineSources?.length || 0;
        rawRoutineSources += rawRoutineCount;
        acceptedRoutineSources += okRoutineCount;
        if (rawRoutineCount > okRoutineCount) rejectedRoutineSources += rawRoutineCount - okRoutineCount;
        if (row && rawBeatCount === 0 && okRoutineCount === 0) emptyBeatsWithoutRoutine += 1;
    });

    return {
        parseError: false,
        rejectedPlaceSources,
        droppedBeats,
        acceptedBeats,
        rawRoutineSources,
        acceptedRoutineSources,
        rejectedRoutineSources,
        malformedRoutineSources,
        emptyBeatsWithoutRoutine,
    };
}

// ---------------------------------------------------------------------------
// Endpoint discovery & local provider wrapper (sequential, no output caps!)
// ---------------------------------------------------------------------------

async function discoverEndpoint() {
    const base = args['base-url'].replace(/\/+$/, '');
    const headers = args['api-key'] ? { Authorization: `Bearer ${args['api-key']}` } : {};
    const res = await fetch(`${base}/models`, { headers });
    if (!res.ok) throw new Error(`GET ${base}/models returned ${res.status}`);
    const body = await res.json();
    const info = body?.data?.[0] || body?.models?.[0] || {};
    const model = args.model || info.id || 'local';
    const slots = Number(info?.basalt?.slots ?? info?.slots ?? 1) || 1;
    const contextLength = Number(info?.context_length ?? info?.meta?.n_ctx ?? 65536) || 65536;
    return { base, model, headers, slots, contextLength };
}

function createLocalProvider(endpoint, callLog) {
    return {
        async *dispatch(request) {
            const startedAt = Date.now();
            const body = {
                model: endpoint.model,
                messages: request.messages,
                stream: false,
                ...(TEMPERATURE !== undefined ? { temperature: TEMPERATURE } : {}),
            };
            // Per AGENTS.md: omit max_tokens / max_completion_tokens and reasoning_effort caps on local dyno calls.
            const res = await fetch(`${endpoint.base}/chat/completions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...endpoint.headers },
                body: JSON.stringify(body),
            });
            const latencyMs = Date.now() - startedAt;
            if (!res.ok) {
                throw new Error(`Chat completion failed: ${res.status} ${await res.text()}`);
            }
            const data = await res.json();
            const msg = data?.choices?.[0]?.message || {};
            const usage = data?.usage || {};
            const content = typeof msg.content === 'string' ? msg.content : '';
            const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '';
            const finishReason = data?.choices?.[0]?.finish_reason || 'stop';
            const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens ?? usage?.reasoning_tokens ?? null;
            callLog.push({
                latencyMs,
                promptTokens: Number.isFinite(Number(usage.prompt_tokens)) ? Number(usage.prompt_tokens) : null,
                completionTokens: Number.isFinite(Number(usage.completion_tokens)) ? Number(usage.completion_tokens) : null,
                reasoningTokens: Number.isFinite(Number(reasoningTokens)) ? Number(reasoningTokens) : null,
                reasoningChars: reasoning.length,
                reasoning: args.cot ? reasoning : '',
                content,
                finishReason,
                messages: request.messages,
            });
            if (args.cot && reasoning) {
                console.log(`--- COT (${reasoning.length} chars) ---\n${reasoning.slice(0, 600)}${reasoning.length > 600 ? '\n...[truncated]' : ''}\n---`);
            }
            if (reasoning) yield { type: 'reasoning', text: reasoning };
            if (content) yield { type: 'delta', text: content };
            yield { type: 'done', finishReason };
        },
    };
}

// ---------------------------------------------------------------------------
// Baseline runner (legacy chronicleRequest: up to 6 same-place records from preceding tick)
// ---------------------------------------------------------------------------

function buildBaselineRequestPayload(scenario) {
    const targetTick = scenario.ticks[scenario.targetIndex];
    const events = targetTick.events.map((ev, index) => ({ ...ev, id: `base/${index + 1}` }));
    const groups = new Map();
    events.forEach((event, index) => {
        const key = String(placeKey(event));
        const site = placeOf(event);
        if (!groups.has(key)) groups.set(key, { label: site?.label || event.name || 'Location unavailable', events: [] });
        groups.get(key).events.push({ event, index });
    });
    const prevTick = scenario.targetIndex > 0 ? scenario.ticks[scenario.targetIndex - 1] : null;
    const previous = prevTick ? { events: prevTick.events } : null;
    const reqPayload = chronicleRequest(groups, previous);
    const messages = [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify({ task: 'chronicle', instructions: '', records: reqPayload }) },
    ];
    return { reqPayload, messages, groups, placeKeys: [...groups.keys()] };
}

async function runBaselineArm(scenario, repIndex, endpoint, dryRun) {
    const { reqPayload, messages, placeKeys } = buildBaselineRequestPayload(scenario);
    const spec = resolveTokenizerSpec({ config: { model: endpoint.model, contextLength: endpoint.contextLength } }, 20_000);
    const measuredInputTokens = countChronicleMessagesTokens(messages, spec);
    const userContent = messages[1].content;
    const futurePromptLeak = (scenario.forbiddenPromptMarkers || []).some(m => userContent.includes(m));
    const priorRecordsCount = reqPayload.places.reduce((s, p) => s + (p.prior?.length || 0), 0);

    if (dryRun) {
        return {
            case: scenario.name,
            category: scenario.category,
            ownerKind: scenario.ownerKind,
            arm: 'baseline',
            rep: repIndex + 1,
            dryRun: true,
            measuredInputTokens,
            effectiveInputBudget: null,
            remainingHeadroom: null,
            priorTicksCount: priorRecordsCount > 0 ? 1 : 0,
            priorAccountsCount: 0,
            priorRecordsCount,
            priorTickIds: priorRecordsCount > 0 ? [scenario.targetIndex - 1] : [],
            gaps: ['legacy-6-record-preceding-step-only'],
            splitRequestCount: 1,
            futurePromptLeak,
        };
    }

    const callLog = [];
    const provider = createLocalProvider(endpoint, callLog);
    let attemptError = null;
    let attempt1Error = null;
    let attempt1Raw = null;
    let validated = null;
    let finalRaw = '';
    let attempts = 0;

    for (let attempt = 1; attempt <= 1 + RETRIES; attempt++) {
        attempts = attempt;
        const reqMessages = attempt === 1 ? messages : [...messages, ...modelCorrection(attemptError)];
        let content = '';
        for await (const ev of provider.dispatch({ messages: reqMessages })) {
            if (ev.type === 'delta') content += ev.text;
        }
        finalRaw = content;
        try {
            const parsed = readChronicle(content, reqPayload);
            if (!parsed.some(Boolean)) throw new Error('The Chronicle did not cite the supplied records.');
            validated = parsed;
            attemptError = null;
            break;
        } catch (err) {
            attemptError = { message: err?.message || String(err) };
            if (attempt === 1) {
                attempt1Error = attemptError.message;
                attempt1Raw = content;
            }
        }
    }

    const quality = inspectRawChronicleQuality(finalRaw, reqPayload.places);
    const resultPlaces = validated
        ? reqPayload.places.map((p, idx) => validated[idx] ? {
            key: p.key,
            placeKey: placeKeys[idx],
            location: p.location,
            prose: validated[idx].prose,
            sources: validated[idx].sources,
            beats: validated[idx].beats || [],
            routineSources: validated[idx].routineSources || [],
        } : null).filter(Boolean)
        : [];
    const meta = {
        arm: 'baseline',
        priorTickIds: priorRecordsCount > 0 ? [scenario.targetIndex - 1] : [],
        futurePromptLeak,
        splitRequestCount: 1,
    };
    const checks = validated ? scenario.checks({ places: resultPlaces }, meta) : { passed: false, invalidOutput: true };

    return {
        case: scenario.name,
        category: scenario.category,
        ownerKind: scenario.ownerKind,
        arm: 'baseline',
        rep: repIndex + 1,
        passed: Boolean(validated && checks.passed),
        firstShot: attempts === 1 && Boolean(validated),
        attempts,
        attempt1Error,
        attempt1Raw,
        measuredInputTokens,
        effectiveInputBudget: null,
        remainingHeadroom: null,
        priorTicksCount: priorRecordsCount > 0 ? 1 : 0,
        priorAccountsCount: 0,
        priorTickIds: meta.priorTickIds,
        gaps: ['legacy-6-record-preceding-step-only'],
        splitRequestCount: 1,
        actualPromptTokens: callLog.reduce((s, c) => s + (c.promptTokens || 0), 0),
        actualCompletionTokens: callLog.reduce((s, c) => s + (c.completionTokens || 0), 0),
        actualReasoningTokens: callLog.reduce((s, c) => s + (c.reasoningTokens || 0), 0),
        reasoningChars: callLog.reduce((s, c) => s + c.reasoningChars, 0),
        latencyMs: callLog.reduce((s, c) => s + c.latencyMs, 0),
        requestCount: callLog.length,
        rejectedPlaceSources: quality.rejectedPlaceSources,
        droppedBeats: quality.droppedBeats,
        acceptedBeats: quality.acceptedBeats,
        rawRoutineSources: quality.rawRoutineSources,
        acceptedRoutineSources: quality.acceptedRoutineSources,
        rejectedRoutineSources: quality.rejectedRoutineSources,
        malformedRoutineSources: quality.malformedRoutineSources,
        emptyBeatsWithoutRoutine: quality.emptyBeatsWithoutRoutine,
        futurePromptLeak,
        restartVerified: null,
        checks,
        resultPlaces,
    };
}

// ---------------------------------------------------------------------------
// Budgeted arm runner (5k, 10k, 20k) through real save/restart/reload
// ---------------------------------------------------------------------------

async function runBudgetedArm(scenario, arm, repIndex, endpoint, dryRun) {
    const budget = ARM_BUDGETS[arm];
    const env = createTempEnv();
    try {
        const profileConfig = {
            provider: 'custom',
            config: {
                model: endpoint.model,
                endpoint: `${endpoint.base}/chat/completions`,
                contextLength: endpoint.contextLength,
            },
        };
        const seeded = seedScenarioInEnv(env, scenario, profileConfig);
        const target = {
            ownerKind: scenario.ownerKind,
            ownerId: seeded.ownerId,
            tickId: seeded.targetTick.tickId,
            jobId: seeded.targetTick.jobId,
            audience: 'author',
            inputTokenBudget: budget,
        };

        if (dryRun) {
            const ticksForBuilder = seeded.seededTicks.map(t => ({
                tickId: t.tickId,
                evidenceRevision: t.evidenceRevision,
                timeLabel: t.timeLabel,
                activity: { ...t.activity, events: normalizeActivityEventIds(t.tickId, t.activity) },
            }));
            const savedAccountsByTickId = new Map();
            for (const row of env.state.database.prepare('SELECT * FROM multihog_chronicle_accounts WHERE owner_id = ?').all(seeded.ownerId)) {
                const list = savedAccountsByTickId.get(row.tick_id) || [];
                list.push({ id: row.id, isComplete: Boolean(row.is_complete), payload: JSON.parse(row.payload_json) });
                savedAccountsByTickId.set(row.tick_id, list);
            }
            const built = buildChronicleRequestBatches({
                systemPrompt: SYSTEM_PROMPT,
                profile: seeded.profile,
                ticks: ticksForBuilder,
                targetIndex: scenario.targetIndex,
                savedAccountsByTickId,
                inputTokenBudget: budget,
            });
            const combinedUser = built.batches.map(b => b.userContent).join('\n');
            const futurePromptLeak = (scenario.forbiddenPromptMarkers || []).some(m => combinedUser.includes(m));
            const tickIdToIndex = new Map(seeded.seededTicks.map(t => [t.tickId, t.index]));
            const priorTickIds = (built.metadata.historicalInputs?.priorTicks || []).map(p => tickIdToIndex.get(p.tickId)).filter(n => n !== undefined).sort((a, b) => a - b);
            return {
                case: scenario.name,
                category: scenario.category,
                ownerKind: scenario.ownerKind,
                arm,
                rep: repIndex + 1,
                dryRun: true,
                measuredInputTokens: built.metadata.measuredInputTokens,
                effectiveInputBudget: built.metadata.effectiveInputBudget,
                remainingHeadroom: built.metadata.effectiveInputBudget - built.metadata.measuredInputTokens,
                priorTicksCount: priorTickIds.length,
                priorAccountsCount: built.metadata.historicalInputs?.priorAccounts?.length || 0,
                priorTickIds,
                gaps: built.metadata.historicalInputs?.gaps || [],
                splitRequestCount: built.metadata.splitRequestCount,
                omittedGroupsCount: built.omittedGroups?.length || 0,
                futurePromptLeak,
            };
        }

        const callLog = [];
        const provider = createLocalProvider(endpoint, callLog);
        let coordinator = new GenerationCoordinator(env.state, {
            chats: env.chats,
            directories: env.directories,
            provider,
            readSecret: () => '',
            pollIntervalMs: 1_000_000,
        });

        const queued = env.state.queueUtilityRun({
            callerId: 'map-studio',
            purpose: 'Map Studio',
            scope: scenario.ownerKind === 'world' ? 'global' : 'campaign',
            ...(scenario.ownerKind === 'campaign' ? { chatId: seeded.ownerId, expectedChatRevision: seeded.chat.revision, expectedCampaignRevision: 0 } : {}),
            profileId: seeded.profile.id,
            expectedProfileRevision: seeded.profile.revision,
            expectedGlobalRevision: 0,
            tools: [],
            policy: {},
            mutationId: `q-${scenario.name}-${arm}-${repIndex}`,
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target },
        });

        let attempt1Error = null;
        let attempt1Raw = null;
        let attempts = 0;
        let runState = null;
        for (let attempt = 1; attempt <= 1 + RETRIES; attempt++) {
            attempts = attempt;
            if (attempt > 1) {
                env.state.database.prepare('UPDATE multihog_utility_runs SET next_attempt_at = ? WHERE id = ?').run(Date.now() - 1, queued.runId);
            }
            coordinator.runOnce();
            await coordinator.waitForIdle();
            runState = env.state.getUtilityRun(queued.runId);
            if (runState.status === 'succeeded' || runState.status === 'failed') break;
            if (attempt === 1) {
                attempt1Error = runState.error?.message || runState.error?.code || 'unknown';
                attempt1Raw = callLog[callLog.length - 1]?.content || null;
            }
        }

        // Read policy metadata stored on the run
        const rawRunRow = env.state.database.prepare('SELECT policy_json FROM multihog_utility_runs WHERE id = ?').get(queued.runId);
        const policyMeta = JSON.parse(rawRunRow?.policy_json || '{}')?.chronicle || {};
        const tickIdToIndex = new Map(seeded.seededTicks.map(t => [t.tickId, t.index]));
        const priorTickIds = (policyMeta.historicalInputs?.priorTicks || []).map(p => tickIdToIndex.get(p.tickId)).filter(n => n !== undefined).sort((a, b) => a - b);
        const combinedUser = callLog.map(c => c.messages?.[1]?.content || '').join('\n');
        const futurePromptLeak = (scenario.forbiddenPromptMarkers || []).some(m => combinedUser.includes(m));

        // Inspect raw quality across final batch(es)
        let rejectedPlaceSources = 0;
        let droppedBeats = 0;
        let acceptedBeats = 0;
        let rawRoutineSources = 0;
        let acceptedRoutineSources = 0;
        let rejectedRoutineSources = 0;
        let malformedRoutineSources = 0;
        let emptyBeatsWithoutRoutine = 0;
        const batchCount = Array.isArray(policyMeta.batches) ? policyMeta.batches.length : 1;
        const finalBatchCalls = callLog.slice(-batchCount);
        (policyMeta.batches || []).forEach((batchSpec, bIdx) => {
            const raw = finalBatchCalls[bIdx]?.content || '';
            const q = inspectRawChronicleQuality(raw, batchSpec.requestPlaces || []);
            rejectedPlaceSources += q.rejectedPlaceSources;
            droppedBeats += q.droppedBeats;
            acceptedBeats += q.acceptedBeats;
            rawRoutineSources += q.rawRoutineSources;
            acceptedRoutineSources += q.acceptedRoutineSources;
            rejectedRoutineSources += q.rejectedRoutineSources;
            malformedRoutineSources += q.malformedRoutineSources;
            emptyBeatsWithoutRoutine += q.emptyBeatsWithoutRoutine;
        });

        // Real save/restart/reload verification with zero provider calls!
        const savedAccount = runState?.output?.account || null;
        let restartVerified = null;
        let restoredAccount = null;
        if (savedAccount && runState?.status === 'succeeded') {
            const callsBeforeRestart = callLog.length;
            env.close();
            env.open();
            const reloadedTimeline = scenario.ownerKind === 'world'
                ? env.runtime.timeline(seeded.ownerId, { includePayload: false })
                : simulationTimeline(env.state, seeded.ownerId);
            const restoredTick = reloadedTimeline.find(item => item.id === seeded.targetTick.tickId);
            restoredAccount = restoredTick?.chronicles?.[0] || null;
            const restoredMatchesSaved = Boolean(restoredAccount)
                && canonicalJson(restoredAccount.payload) === canonicalJson(savedAccount.payload);

            const reloadedProfile = env.state.listGenerationProfiles().find(p => p.id === seeded.profile.id);
            const chatRev = scenario.ownerKind === 'campaign' ? env.chats.getChat(seeded.ownerId).revision : undefined;
            const reuseRes = env.state.queueUtilityRun({
                callerId: 'map-studio',
                purpose: 'Map Studio',
                scope: scenario.ownerKind === 'world' ? 'global' : 'campaign',
                ...(scenario.ownerKind === 'campaign' ? { chatId: seeded.ownerId, expectedChatRevision: chatRev, expectedCampaignRevision: 0 } : {}),
                profileId: reloadedProfile.id,
                expectedProfileRevision: reloadedProfile.revision,
                expectedGlobalRevision: 0,
                tools: [],
                policy: {},
                mutationId: `reuse-${scenario.name}-${arm}-${repIndex}`,
                intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target },
            });
            const reuseZeroProviderCalls = Boolean(reuseRes.reused && reuseRes.runId === null && callLog.length === callsBeforeRestart);
            restartVerified = { restoredMatchesSaved, reuseZeroProviderCalls };
        }

        const resultPlaces = restoredAccount?.payload?.places || savedAccount?.payload?.places || [];
        const meta = {
            arm,
            priorTickIds,
            futurePromptLeak,
            splitRequestCount: policyMeta.splitRequestCount || 1,
        };
        const checks = runState?.status === 'succeeded' && savedAccount
            ? scenario.checks({ places: resultPlaces }, meta)
            : { passed: false, runStatus: runState?.status, error: runState?.error?.code || runState?.error?.message };

        return {
            case: scenario.name,
            category: scenario.category,
            ownerKind: scenario.ownerKind,
            arm,
            rep: repIndex + 1,
            passed: runState?.status === 'succeeded' && Boolean(checks.passed) && Boolean(restartVerified?.restoredMatchesSaved && restartVerified?.reuseZeroProviderCalls),
            firstShot: attempts === 1 && runState?.status === 'succeeded',
            attempts,
            attempt1Error,
            attempt1Raw,
            measuredInputTokens: policyMeta.measuredInputTokens ?? null,
            effectiveInputBudget: policyMeta.effectiveInputBudget ?? budget,
            remainingHeadroom: policyMeta.measuredInputTokens != null ? (policyMeta.effectiveInputBudget ?? budget) - policyMeta.measuredInputTokens : null,
            priorTicksCount: priorTickIds.length,
            priorAccountsCount: policyMeta.historicalInputs?.priorAccounts?.length || 0,
            priorTickIds,
            gaps: policyMeta.historicalInputs?.gaps || [],
            splitRequestCount: policyMeta.splitRequestCount || 1,
            omittedGroupsCount: policyMeta.omittedGroups?.length || 0,
            actualPromptTokens: callLog.reduce((s, c) => s + (c.promptTokens || 0), 0),
            actualCompletionTokens: callLog.reduce((s, c) => s + (c.completionTokens || 0), 0),
            actualReasoningTokens: callLog.reduce((s, c) => s + (c.reasoningTokens || 0), 0),
            reasoningChars: callLog.reduce((s, c) => s + c.reasoningChars, 0),
            latencyMs: callLog.reduce((s, c) => s + c.latencyMs, 0),
            requestCount: callLog.length,
            rejectedPlaceSources,
            droppedBeats,
            acceptedBeats,
            rawRoutineSources,
            acceptedRoutineSources,
            rejectedRoutineSources,
            malformedRoutineSources,
            emptyBeatsWithoutRoutine,
            futurePromptLeak,
            restartVerified,
            checks,
            resultPlaces,
        };
    } finally {
        env.cleanup();
    }
}

// ---------------------------------------------------------------------------
// Exit-check suite (docs/visual-simulation-history.md)
// ---------------------------------------------------------------------------

async function runExitCheck(endpoint, dryRun) {
    const env = createTempEnv();
    const checks = {};
    try {
        const profileConfig = {
            provider: 'custom',
            config: {
                model: endpoint.model,
                endpoint: `${endpoint.base}/chat/completions`,
                contextLength: endpoint.contextLength,
            },
        };
        const saved = importWorldLibrary(env.app, createBlankWorldLibrary({ title: 'Exit Check World', premise: 'Verification.' }), { mutationId: 'ec-lib' });
        const profile = env.state.saveGenerationProfile({
            name: 'Exit Check Profile', provider: profileConfig.provider, config: profileConfig.config,
            secretRefs: {}, expectedRevision: 0, mutationId: 'ec-prof',
        });

        const callLog = [];
        const provider = dryRun ? {
            async *dispatch(request) {
                callLog.push({ messages: request.messages });
                const user = JSON.parse(request.messages[1].content);
                const places = (user.records?.places || []).map(p => ({
                    key: p.key,
                    prose: `Exit check prose for ${p.location}.`,
                    sources: p.current.map(c => c.ref),
                    beats: [],
                }));
                yield { type: 'delta', text: JSON.stringify({ places }) };
                yield { type: 'done', finishReason: 'stop' };
            },
        } : createLocalProvider(endpoint, callLog);

        const sim = env.runtime.create({ libraryWorldId: saved.world.id, expectedLibraryRevision: saved.world.revision, mutationId: 'ec-sim' });
        const worldTicks = [];
        for (let i = 0; i < 7; i++) {
            const runId = `ec-wrun-${i}`;
            const jobId = `ec-wjob-${i}`;
            const now = Date.now() + i * 1000;
            const activity = {
                version: 1, start: i * 60, end: (i + 1) * 60, endLabel: `Day ${i + 1}, 08:00`,
                events: [{ id: `${jobId}/1`, kind: 'changed', name: `Gate ${i}`, site: { id: 'salt-port', label: 'Salt Port' }, detail: `Step ${i} gate check at Salt Port.` }],
                legs: [], geometry: [], incomplete: false, jobId,
            };
            env.state.database.prepare(`INSERT INTO multihog_world_generation_runs(
                id, world_id, status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at, finalized_at
            ) VALUES (?, ?, 'finalized', '{}', ?, '{}', ?, ?, ?, ?)`).run(
                runId, sim.worldId, JSON.stringify({ manualEvolution: { timeAdvance: { timeLabel: `Day ${i + 1}, 08:00` } } }), `ec-wm-${i}`, now, now, now,
            );
            env.state.database.prepare(`INSERT INTO multihog_world_generation_jobs(
                id, run_id, world_id, kind, required, status, output_json, created_at, updated_at, completed_at
            ) VALUES (?, ?, ?, 'map-evolution', 1, 'succeeded', ?, ?, ?, ?)`).run(
                jobId, runId, sim.worldId, JSON.stringify({ activity, timeLabel: `Day ${i + 1}, 08:00`, changed: true }), now, now, now,
            );
            worldTicks.push({ runId, jobId });
        }

        // Add a 0-event quiet tick to confirm CHRONICLE_NO_EVENTS rejection
        const quietRunId = 'ec-wrun-quiet';
        const quietJobId = 'ec-wjob-quiet';
        env.state.database.prepare(`INSERT INTO multihog_world_generation_runs(
            id, world_id, status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at, finalized_at
        ) VALUES (?, ?, 'finalized', '{}', '{}', '{}', 'ec-q', ?, ?, ?)`).run(quietRunId, sim.worldId, Date.now() + 9000, Date.now() + 9000, Date.now() + 9000);
        env.state.database.prepare(`INSERT INTO multihog_world_generation_jobs(
            id, run_id, world_id, kind, required, status, output_json, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, 'map-evolution', 1, 'succeeded', ?, ?, ?, ?)`).run(
            quietJobId, quietRunId, sim.worldId, JSON.stringify({ activity: { version: 1, start: 600, end: 660, endLabel: 'Day 9, 08:00', events: [], legs: [], geometry: [], incomplete: false, jobId: quietJobId }, changed: false }), Date.now() + 9000, Date.now() + 9000, Date.now() + 9000,
        );
        try {
            env.state.queueUtilityRun({
                callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
                profileId: profile.id, expectedProfileRevision: profile.revision, expectedGlobalRevision: 0,
                tools: [], policy: {}, mutationId: 'ec-quiet-try',
                intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target: { ownerKind: 'world', ownerId: sim.worldId, tickId: quietRunId, inputTokenBudget: 10000 } },
            });
            checks.zeroEventTickRejected = false;
        } catch (err) {
            checks.zeroEventTickRejected = err?.code === 'CHRONICLE_NO_EVENTS';
        }

        const exitTelemetry = [];
        const runCoord = async (opts, label = opts.mutationId) => {
            const coord = new GenerationCoordinator(env.state, { chats: env.chats, directories: env.directories, provider, readSecret: () => '', pollIntervalMs: 1_000_000 });
            const q = env.state.queueUtilityRun(opts);
            if (q.reused) return q;
            let runState = null;
            let attempt1Error = null;
            let attempts = 0;
            for (let attempt = 1; attempt <= 1 + RETRIES; attempt++) {
                attempts = attempt;
                if (attempt > 1) {
                    env.state.database.prepare('UPDATE multihog_utility_runs SET next_attempt_at = ? WHERE id = ?').run(Date.now() - 1, q.runId);
                }
                coord.runOnce();
                await coord.waitForIdle();
                runState = env.state.getUtilityRun(q.runId);
                if (runState.status === 'succeeded' || runState.status === 'failed') break;
                if (attempt === 1) attempt1Error = runState.error?.message || runState.error?.code || 'unknown';
            }
            exitTelemetry.push({ label, status: runState.status, attempts, firstShot: attempts === 1 && runState.status === 'succeeded', attempt1Error });
            return runState;
        };

        // 1. Write tick 5 (>5 ticks exist)
        const r5 = await runCoord({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: profile.id, expectedProfileRevision: profile.revision, expectedGlobalRevision: 0,
            tools: [], policy: {}, mutationId: 'ec-w5',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target: { ownerKind: 'world', ownerId: sim.worldId, tickId: worldTicks[5].runId, inputTokenBudget: 10000 } },
        }, 'writeTick5');
        checks.writeTick5Succeeded = r5.status === 'succeeded';

        // 2. Close & reopen DB -> reopen tick 5 with ZERO provider calls
        const callsAfter5 = callLog.length;
        env.close();
        env.open();
        const tlAfterRestart = env.runtime.timeline(sim.worldId, { includePayload: false });
        const restored5 = tlAfterRestart.find(t => t.id === worldTicks[5].runId)?.chronicles?.[0];
        const prof2 = env.state.listGenerationProfiles().find(p => p.id === profile.id);
        let reuse5 = { reused: false };
        if (restored5) {
            reuse5 = env.state.queueUtilityRun({
                callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
                profileId: prof2.id, expectedProfileRevision: prof2.revision, expectedGlobalRevision: 0,
                tools: [], policy: {}, mutationId: 'ec-w5-reuse',
                intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target: { ownerKind: 'world', ownerId: sim.worldId, tickId: worldTicks[5].runId, inputTokenBudget: 10000 } },
            });
        }
        checks.restartRestoreZeroCalls = Boolean(restored5 && reuse5.reused && callLog.length === callsAfter5);

        // 3. Next tick (tick 6) includes eligible older context within budget
        const r6 = await runCoord({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: prof2.id, expectedProfileRevision: prof2.revision, expectedGlobalRevision: 0,
            tools: [], policy: {}, mutationId: 'ec-w6',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target: { ownerKind: 'world', ownerId: sim.worldId, tickId: worldTicks[6].runId, inputTokenBudget: 10000 } },
        }, 'writeTick6');
        const tick6User = callLog.length > callsAfter5
            ? JSON.parse(callLog[callLog.length - 1].messages[1].content)
            : null;
        checks.nextTickIncludesPriorContext = r6.status === 'succeeded'
            && Boolean(tick6User?.records?.history?.priorAccounts?.length)
            && Boolean(tick6User?.records?.history?.committedFacts?.length);

        // 4. Failed regeneration preserves revision 1
        const badProvider = {
            async *dispatch() {
                yield { type: 'delta', text: 'not valid json at all' };
                yield { type: 'done', finishReason: 'stop' };
            },
        };
        const badCoord = new GenerationCoordinator(env.state, { chats: env.chats, directories: env.directories, provider: badProvider, readSecret: () => '', pollIntervalMs: 1_000_000 });
        const regenFail = env.state.queueUtilityRun({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'global',
            profileId: prof2.id, expectedProfileRevision: prof2.revision, expectedGlobalRevision: 0,
            tools: [], policy: {}, mutationId: 'ec-regen-fail',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target: { ownerKind: 'world', ownerId: sim.worldId, tickId: worldTicks[5].runId, regenerate: true, expectedAccountRevision: 1, inputTokenBudget: 10000 } },
        });
        badCoord.runOnce();
        await badCoord.waitForIdle();
        const afterBadRegen = env.runtime.timeline(sim.worldId, { includePayload: false }).find(t => t.id === worldTicks[5].runId)?.chronicles?.[0];
        checks.failedRegenPreservesPrevious = env.state.getUtilityRun(regenFail.runId).status === 'waiting_retry' && afterBadRegen?.revision === 1;
        env.state.database.prepare('UPDATE multihog_utility_runs SET status = \'cancelled\', completed_at = ? WHERE id = ?').run(Date.now(), regenFail.runId);

        // 5. Campaign undo/redo + variant switch exclusion
        const chat = env.chats.createChat({ kind: 'character', ownerKey: 'ec', name: 'Exit Campaign', messages: [{ name: 'Bot', is_user: false, mes: 'Hi' }], mutationId: 'ec-chat' });
        const msgRow = env.state.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ? LIMIT 1').get(chat.chatId);
        const now = Date.now();
        env.state.database.prepare('INSERT INTO multihog_message_variants(id, chat_id, message_id, payload_json, checksum, created_at) VALUES (?, ?, ?, \'{}\', \'c1\', ?)').run('var-a', chat.chatId, msgRow.message_id, now);
        env.state.database.prepare('INSERT INTO multihog_message_variants(id, chat_id, message_id, payload_json, checksum, created_at) VALUES (?, ?, ?, \'{}\', \'c2\', ?)').run('var-b', chat.chatId, msgRow.message_id, now);
        env.state.database.prepare('INSERT OR REPLACE INTO multihog_variant_selection(message_id, variant_id, revision, selected_at) VALUES (?, \'var-a\', 1, ?)').run(msgRow.message_id, now);

        const seedCamp = (idx, variantId = '') => {
            const runId = `ec-cr-${idx}`;
            const jobId = `ec-cj-${idx}`;
            const t = now + idx * 1000;
            const activity = {
                version: 1, start: idx * 60, end: (idx + 1) * 60, endLabel: `Day ${idx + 1}`,
                events: [{ id: `${jobId}/1`, kind: 'changed', name: 'Sluice', site: { id: 'port', label: 'Salt Port' }, detail: `Camp step ${idx}.` }],
                legs: [], geometry: [], incomplete: false, scopeId: chat.chatId, jobId, ...(variantId ? { variantId } : {}),
            };
            env.state.database.prepare(`INSERT INTO multihog_generation_runs(
                id, chat_id, status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at, finalized_at
            ) VALUES (?, ?, 'finalized', '{}', '{}', '{}', ?, ?, ?, ?)`).run(runId, chat.chatId, `ec-cm-${idx}`, t, t, t);
            env.state.database.prepare(`INSERT INTO multihog_generation_jobs(
                id, run_id, chat_id, kind, required, status, output_json, created_at, updated_at, completed_at
            ) VALUES (?, ?, ?, 'map-evolution', 1, 'succeeded', ?, ?, ?, ?)`).run(jobId, runId, chat.chatId, JSON.stringify({ activity, timeLabel: `Day ${idx + 1}` }), t, t, t);
            return jobId;
        };
        const cj1 = seedCamp(1, 'var-a');
        const cj2 = seedCamp(2, '');
        const c1 = await runCoord({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'campaign', chatId: chat.chatId, expectedChatRevision: chat.revision,
            expectedCampaignRevision: 0, profileId: prof2.id, expectedProfileRevision: prof2.revision, expectedGlobalRevision: 0,
            tools: [], policy: {}, mutationId: 'ec-c1',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target: { ownerKind: 'campaign', ownerId: chat.chatId, tickId: cj1, inputTokenBudget: 10000 } },
        }, 'campaignTick1');
        const c2 = await runCoord({
            callerId: 'map-studio', purpose: 'Map Studio', scope: 'campaign', chatId: chat.chatId, expectedChatRevision: chat.revision,
            expectedCampaignRevision: 0, profileId: prof2.id, expectedProfileRevision: prof2.revision, expectedGlobalRevision: 0,
            tools: [], policy: {}, mutationId: 'ec-c2',
            intent: { kind: 'map-studio', task: 'chronicle', instructions: '', target: { ownerKind: 'campaign', ownerId: chat.chatId, tickId: cj2, inputTokenBudget: 10000 } },
        }, 'campaignTick2');
        const callsAfterCamp = callLog.length;
        // Undo cj1 -> both hidden
        env.state.database.prepare('UPDATE multihog_generation_jobs SET output_json = json_set(output_json, \'$.activity.undone\', 1) WHERE id = ?').run(cj1);
        const undoneTl = simulationTimeline(env.state, chat.chatId);
        // Redo cj1 -> both restored with zero provider calls
        env.state.database.prepare('UPDATE multihog_generation_jobs SET output_json = json_set(output_json, \'$.activity.undone\', 0) WHERE id = ?').run(cj1);
        const redoneTl = simulationTimeline(env.state, chat.chatId);
        checks.campaignUndoRedoZeroCalls = c1.status === 'succeeded' && c2.status === 'succeeded'
            && undoneTl.every(t => t.chronicles.length === 0)
            && redoneTl.every(t => t.chronicles.length === 1)
            && callLog.length === callsAfterCamp;
        // Variant switch away from var-a -> excludes cj1 and dependent cj2 account
        env.state.database.prepare('UPDATE multihog_variant_selection SET variant_id = \'var-b\' WHERE message_id = ?').run(msgRow.message_id);
        const varBTl = simulationTimeline(env.state, chat.chatId);
        checks.variantSwitchExcludesAccounts = varBTl.every(t => t.chronicles.length === 0);

        // 6. Pruning enforces 200-account cap
        const ins = env.state.database.prepare(`INSERT INTO multihog_chronicle_accounts(
            id, owner_kind, owner_id, world_id, scope_id, variant_id, audience, tick_id, job_id,
            evidence_revision, selection_key, is_complete, revision, payload_json, metadata_json, checksum, raw_bytes, created_at, updated_at
        ) VALUES (?, 'world', ?, ?, ?, '', 'author', ?, ?, 'rev', '', 1, 1, '{}', '{}', 'chk', 10, ?, ?)`);
        for (let i = 0; i < 205; i++) ins.run(`ec-prune-${i}`, sim.worldId, sim.worldId, sim.worldId, `pt-${i}`, `pj-${i}`, i, i);
        pruneChronicleAccountsWithinTransaction(env.state.database, { ownerKind: 'world', ownerId: sim.worldId, ...(restored5?.id ? { preserveId: restored5.id } : {}) });
        const kept = env.state.database.prepare('SELECT count(*) AS count FROM multihog_chronicle_accounts WHERE owner_id = ?').get(sim.worldId).count;
        checks.pruningCap200 = kept === 200;

        return { passed: Object.values(checks).every(Boolean), checks, telemetry: exitTelemetry };
    } finally {
        env.cleanup();
    }
}

// ---------------------------------------------------------------------------
// Blinded review writer
// ---------------------------------------------------------------------------

function writeBlindedReview(blindPath, scenarios, results) {
    const scenarioMap = new Map(scenarios.map(s => [s.name, s]));
    const grouped = new Map();
    for (const r of results) {
        if (r.dryRun) continue;
        const key = `${r.case}::${r.rep}`;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(r);
    }

    const labels = ['Sample A', 'Sample B', 'Sample C', 'Sample D'];
    const keyMap = {};
    const lines = [
        '# Blinded Chronicle Review',
        '',
        'Arms are shuffled per `(case, rep)`. No budget labels or token counts appear here.',
        '',
    ];

    for (const [groupKey, groupResults] of [...grouped.entries()].sort()) {
        const [caseName, repStr] = groupKey.split('::');
        const scenario = scenarioMap.get(caseName);
        const target = scenario.ticks[scenario.targetIndex];
        const shuffled = seededShuffle(groupResults, `blind:${caseName}:${repStr}`);
        keyMap[groupKey] = {};

        lines.push(`## ${caseName} — Rep ${repStr}`);
        lines.push('');
        lines.push(`**Target time:** ${target.timeLabel} (${scenario.ownerKind})`);
        lines.push('');
        lines.push('**Current committed evidence:**');
        for (const ev of target.events) {
            lines.push(`- ${ev.kind} · ${ev.name}${ev.site?.label ? ` @ ${ev.site.label}` : ''}: ${ev.detail || ''}`);
        }
        lines.push('');

        shuffled.forEach((row, idx) => {
            const label = labels[idx] || `Sample ${idx + 1}`;
            keyMap[groupKey][label] = row.arm;
            lines.push(`### ${label}`);
            if (!row.resultPlaces?.length) {
                lines.push('*(No valid output)*');
                lines.push('');
                return;
            }
            for (const p of row.resultPlaces) {
                lines.push(`**${p.location}**`);
                lines.push('');
                lines.push(p.prose);
                lines.push('');
                if (p.beats?.length) {
                    lines.push('Captions:');
                    for (const b of p.beats) {
                        lines.push(`- [${b.icon}/${b.effect}/${b.prominence}] **${b.title}**: ${b.caption}`);
                    }
                    lines.push('');
                } else {
                    const routineIds = p.routineEventIds?.length ? p.routineEventIds : (p.routineSources || []);
                    lines.push(routineIds.length ? `*(0 captions; explicit routine: ${routineIds.join(', ')})*` : '*(0 captions; no routine classification)*');
                    lines.push('');
                }
            }
        });
    }

    fs.mkdirSync(path.dirname(path.resolve(blindPath)), { recursive: true });
    fs.writeFileSync(blindPath, lines.join('\n'), 'utf8');
    fs.writeFileSync(`${blindPath}.key.json`, JSON.stringify(keyMap, null, 2), 'utf8');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
    const allScenarios = buildAllScenarios();
    const selectedScenarios = args.case === 'all'
        ? allScenarios
        : args.case.split(',').map(s => s.trim()).filter(Boolean).map(name => {
            const found = allScenarios.find(s => s.name === name);
            if (!found) {
                console.error(`Unknown scenario: ${name}. Available: ${allScenarios.map(s => s.name).join(', ')}`);
                process.exit(1);
            }
            return found;
        });

    const endpoint = args['dry-run']
        ? { base: args['base-url'].replace(/\/+$/, ''), model: args.model || 'dry-run-local-model', headers: {}, slots: 1, contextLength: 65536 }
        : await discoverEndpoint();

    console.log(JSON.stringify({
        mode: args['dry-run'] ? 'dry-run' : 'live',
        model: endpoint.model,
        slots: endpoint.slots,
        contextLength: endpoint.contextLength,
        arms: SELECTED_ARMS,
        reps: args['dry-run'] ? 1 : REPS,
        retries: RETRIES,
        temperature: TEMPERATURE ?? 'server-default',
        scenarios: selectedScenarios.map(s => s.name),
    }));

    const results = [];
    const repsToRun = args['dry-run'] ? 1 : REPS;

    const flushSave = (exitCheck = null) => {
        if (!args.save) return;
        fs.mkdirSync(path.dirname(path.resolve(args.save)), { recursive: true });
        fs.writeFileSync(args.save, JSON.stringify({
            generatedAt: new Date().toISOString(),
            mode: args['dry-run'] ? 'dry-run' : 'live',
            endpoint: { base: endpoint.base, model: endpoint.model, slots: endpoint.slots, contextLength: endpoint.contextLength },
            arms: SELECTED_ARMS,
            reps: repsToRun,
            retries: RETRIES,
            temperature: TEMPERATURE ?? null,
            results,
            exitCheck,
        }, null, 2), 'utf8');
    };

    for (const scenario of selectedScenarios) {
        for (let rep = 0; rep < repsToRun; rep++) {
            const orderedArms = rotateArms(SELECTED_ARMS, rep);
            for (const arm of orderedArms) {
                const row = arm === 'baseline'
                    ? await runBaselineArm(scenario, rep, endpoint, args['dry-run'])
                    : await runBudgetedArm(scenario, arm, rep, endpoint, args['dry-run']);
                results.push(row);
                flushSave();

                const { resultPlaces: _rp, attempt1Raw: _a1, ...compact } = row;
                void _rp; void _a1;
                if (args['dry-run'] || args.verbose) {
                    console.log(JSON.stringify(compact));
                } else {
                    console.log(`[${row.case} r${row.rep} ${row.arm}] pass=${row.passed} firstShot=${row.firstShot} att=${row.attempts} in=${row.measuredInputTokens}/${row.effectiveInputBudget ?? '-'} pt=${row.actualPromptTokens} ct=${row.actualCompletionTokens} rt=${row.actualReasoningTokens} ${row.latencyMs}ms req=${row.requestCount} rejSrc=${row.rejectedPlaceSources} dropBeat=${row.droppedBeats} beats=${row.acceptedBeats} routine=${row.acceptedRoutineSources}/${row.rawRoutineSources} rejRoutine=${row.rejectedRoutineSources} badRoutine=${row.malformedRoutineSources} emptyNoRoutine=${row.emptyBeatsWithoutRoutine}`);
                    if (row.attempt1Error) console.log(`  Attempt-1 error: ${row.attempt1Error}`);
                }
            }
        }
    }

    let exitCheck = null;
    if (!args['skip-exit-check']) {
        exitCheck = await runExitCheck(endpoint, args['dry-run']);
        console.log(JSON.stringify({ exitCheck }));
        flushSave(exitCheck);
    }

    if (!args['dry-run'] && args['blind-out']) {
        writeBlindedReview(args['blind-out'], selectedScenarios, results);
        console.log(`Wrote blinded review: ${args['blind-out']} (+ .key.json)`);
    }

    if (args['dry-run']) {
        // Verify all dry-run invariants!
        const errors = [];
        for (const scenario of selectedScenarios) {
            const byArm = new Map(results.filter(r => r.case === scenario.name).map(r => [r.arm, r]));
            if (scenario.category === 'core' && byArm.has('5k') && byArm.has('10k') && byArm.has('20k')) {
                const t5 = byArm.get('5k').measuredInputTokens;
                const t10 = byArm.get('10k').measuredInputTokens;
                const t20 = byArm.get('20k').measuredInputTokens;
                if (!(t5 < t10 && t10 < t20)) {
                    errors.push(`${scenario.name}: expected 5k < 10k < 20k tokens, got ${t5}, ${t10}, ${t20}`);
                }
                const c5 = byArm.get('5k').priorTicksCount + byArm.get('5k').priorAccountsCount;
                const c10 = byArm.get('10k').priorTicksCount + byArm.get('10k').priorAccountsCount;
                const c20 = byArm.get('20k').priorTicksCount + byArm.get('20k').priorAccountsCount;
                if (!(c5 < c10 && c10 < c20)) {
                    errors.push(`${scenario.name}: expected 5k < 10k < 20k history items (ticks+accounts), got ${c5}, ${c10}, ${c20}`);
                }
            }
            if (scenario.category === 'short' && byArm.has('5k') && byArm.has('10k') && byArm.has('20k')) {
                const t5 = byArm.get('5k').measuredInputTokens;
                const t10 = byArm.get('10k').measuredInputTokens;
                const t20 = byArm.get('20k').measuredInputTokens;
                if (!(t5 === t10 && t10 === t20)) {
                    errors.push(`${scenario.name}: expected identical short-history tokens, got ${t5}, ${t10}, ${t20}`);
                }
            }
            if (scenario.category === 'split' && byArm.has('5k') && byArm.has('10k') && byArm.has('20k')) {
                if (!(byArm.get('5k').splitRequestCount >= 2 && byArm.get('10k').splitRequestCount === 1 && byArm.get('20k').splitRequestCount === 1)) {
                    errors.push(`${scenario.name}: expected splitRequestCount >=2 at 5k and 1 at 10k/20k, got ${byArm.get('5k').splitRequestCount}, ${byArm.get('10k').splitRequestCount}, ${byArm.get('20k').splitRequestCount}`);
                }
            }
            for (const row of byArm.values()) {
                if (row.futurePromptLeak) errors.push(`${scenario.name}/${row.arm}: future tick leaked into prompt!`);
                if (row.effectiveInputBudget !== null && row.splitRequestCount === 1 && row.measuredInputTokens > row.effectiveInputBudget) {
                    errors.push(`${scenario.name}/${row.arm}: exceeded budget ${row.measuredInputTokens} > ${row.effectiveInputBudget}`);
                }
            }
        }
        if (exitCheck && !exitCheck.passed) {
            errors.push(`Exit check failed: ${JSON.stringify(exitCheck.checks)}`);
        }
        if (errors.length) {
            console.error('DRY RUN INVARIANT FAILURES:\n' + errors.map(e => '  - ' + e).join('\n'));
            process.exit(1);
        }
        console.log(`DRY RUN OK (${results.length} arm-case checks passed)`);
        return;
    }

    // Print concise aggregate table by arm
    console.log('\n=== AGGREGATE SUMMARY ===');
    for (const category of ['core', 'short', 'split']) {
        const catRows = results.filter(r => r.category === category);
        if (!catRows.length) continue;
        console.log(`\n[${category}]`);
        for (const arm of SELECTED_ARMS) {
            const rows = catRows.filter(r => r.arm === arm);
            if (!rows.length) continue;
            const n = rows.length;
            const pass = rows.filter(r => r.passed).length;
            const fs1 = rows.filter(r => r.firstShot).length;
            const avgIn = Math.round(rows.reduce((s, r) => s + (r.measuredInputTokens || 0), 0) / n);
            const avgPt = Math.round(rows.reduce((s, r) => s + (r.actualPromptTokens || 0), 0) / n);
            const avgCt = Math.round(rows.reduce((s, r) => s + (r.actualCompletionTokens || 0), 0) / n);
            const avgRt = Math.round(rows.reduce((s, r) => s + (r.actualReasoningTokens || 0), 0) / n);
            const avgMs = Math.round(rows.reduce((s, r) => s + (r.latencyMs || 0), 0) / n);
            const rejSrc = rows.reduce((s, r) => s + (r.rejectedPlaceSources || 0), 0);
            const dropBeat = rows.reduce((s, r) => s + (r.droppedBeats || 0), 0);
            const accRoutine = rows.reduce((s, r) => s + (r.acceptedRoutineSources || 0), 0);
            const rejRoutine = rows.reduce((s, r) => s + (r.rejectedRoutineSources || 0), 0);
            const badRoutine = rows.reduce((s, r) => s + (r.malformedRoutineSources || 0), 0);
            const emptyNoRoutine = rows.reduce((s, r) => s + (r.emptyBeatsWithoutRoutine || 0), 0);
            console.log(`  ${arm.padEnd(8)} pass=${pass}/${n} firstShot=${fs1}/${n} avgIn=${avgIn} avgPT=${avgPt} avgCT=${avgCt} avgRT=${avgRt} avgMs=${avgMs} rejSrc=${rejSrc} dropBeat=${dropBeat} accRoutine=${accRoutine} rejRoutine=${rejRoutine} badRoutine=${badRoutine} emptyNoRoutine=${emptyNoRoutine}`);
        }
    }
    if (exitCheck) {
        console.log(`\nExit check: ${exitCheck.passed ? 'PASSED' : 'FAILED'} ${JSON.stringify(exitCheck.checks)}`);
    }
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
