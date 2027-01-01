# World simulation and scenario authoring

**Resume at [Current handoff](#current-handoff).** The entrance slice below is historical. The handoff records smoke-test steps, verification and remaining milestones.

**Create a world. Simulate it. Live in it.**

This is a product direction and development plan. The proposed screens, package format and campaign examples are design sketches. The section on existing tools describes what we can build on today.

## One world, three ways to use it

Someone spends a month of game time clearing a road, returns to the village and finds grain for sale again. From the character's perspective, the Narrator could have improvised that detail. From the simulation perspective, the author can inspect when the road reopened, which caravan arrived and what the provisioner received. Both views should describe the same events.

The welcome screen offers three activities. The two world actions sit above the **Create Adventure** wizard, which opens directly from its heading. The welcome markup lives in `public/scripts/extensions/multihog/renderer.js`, and `tests/quickstart-owner.test.js` in the extension verifies that onboarding binds the wizard on render.

| Entry point | What someone can do |
| --- | --- |
| **Create or Manage Worlds** | Generate a setting, handcraft a location, define how it behaves, share it or switch to a saved world. |
| **Simulate a World** | Advance time, inspect changes, introduce events and compare possible histories. |
| **Create Adventure** | Enter a new or evolved world as a character and act on what they discover. |

A creator can spend an entire session balancing a settlement without creating a character. A spectator can follow a succession crisis for its own sake. Either can enter the world later. A player can manage that same settlement through ordinary language.

The inspiration from Dwarf Fortress is the continuity between generated history, inspecting the past and inhabiting its consequences. Multihog should let an author introduce a religious schism or counterfeit currency through ordinary prose and see how it interacts with existing conditions. The engine's job is to preserve the resulting facts.

### Make the depth visible

The shortest useful demonstration doubles as an acceptance test for the product. Open a bundled world, inspect two settlements, advance a month, close a mountain pass with an early winter and advance again. Follow a disrupted shipment through to its destination's inventory. Enter as a character and try to buy the missing goods.

The demonstration succeeds if someone can explain what happened from the interface and the merchant acts on the same inventory. If the caravan found a way through, that outcome should be equally inspectable. A convincing paragraph alone proves very little.

## Existing tools and gaps

The [player guide](../public/scripts/extensions/multihog/docs/multihogDnDdoc.md) describes the shared map inspector, graph, Reveal All, editable raw JSON, site-specific Map Updater prompt, Evolution history, Run Now and World Evolution Sandbox. Evolution already supports per-site intervals. Build the authoring workflow around these tools.

Saved worlds have replaced the standalone Scenario Library in onboarding. Existing chats retain their opening metadata. A packaged world needs to establish durable starting facts before the first turn and remain usable even if nobody requests an opening.

The campaign World Currents and World Evolution handoff is measured in the [progression dyno](#world-currents-and-world-evolution-dyno). The independent-world runtime remains a separate no-report boundary, and longer unattended [cross-map transit](cross-map-transit-spec.md) histories still require semantic evaluation before promising unattended world simulation.

## Give each location its own instructions

Let authors save a location before its physical map exists. They can specify the parts that matter, then build the graph manually, generate it at campaign creation or defer construction until exploration. An unbuilt site should retain its premise without implying that individual rooms have already been simulated.

Use optional, editable plain text. A blank field preserves existing behavior. Keep the standing instructions separate from one-off commands.

| Scope | Intended audience | Example from the Drowned Abbey |
| --- | --- | --- |
| Campaign instructions | Relevant world and location agents | Coastal villages supply the abbey. Recruitment and trade draw on real local resources. |
| Location premise | Agents working on this site | A drowned monastery surrounds a submerged bell. Its keepers serve an intelligence beneath the seabed. |
| Map Architect | Construction and expansion | Build connected cloisters around a flooded nave with an underwater route into the archive. |
| Map Updater | Active exploration | Sound travels through flooded passages. Consider who can hear a disturbance and reach it. |
| World Evolution | Developments over elapsed time | Surviving keepers try to repair shrines. Recruits must come from the coast. Destruction of the bell breaks coordination. |

Deliver only relevant instructions alongside current state and the immediate task. Keep agent boundaries, validation and knowledge restrictions intact. The premise may describe a cult that has since been eliminated. Its instructions cannot bring it back by themselves. Preserve the author's text independently of generated map edits and keep production prompts in sync with the Prompt Library.

## Map Studio

Extend the inspector into a workspace with a location list, a central graph and a selection inspector. Keep **Map**, **Instructions** and **Simulation** within the same screen so authors can change one paragraph and immediately rerun a case.

- **Construct.** Create, duplicate, arrange and remove rooms or districts. Draw routes, set entrances, edit locks and traversal conditions, and link related sites. Moving a node for readability should leave connectivity unchanged.
- **Populate.** Select a room to edit its description, occupants, objects, hazards, secrets, lore references and starting visibility. Expose properties supported by the production map model.
- **Revise.** Support undo, redo, validation and explicit saves. Explain invalid references at the affected element. Retain raw JSON for advanced editing.
- **Collaborate with AI.** Select a wing and ask for a five-room infirmary that preserves both exits. Highlight additions, removals and changed links for review. Allow rejection without disturbing the rest of the draft. Offer an audit for implausible populations or inaccessible areas.

Use the production map representation and validators throughout. Keep authored starting state, disposable simulation runs and live campaigns distinct. Run experiments on isolated copies. Saving a chosen outcome as a new baseline must be explicit and must leave existing campaigns alone.

### Run and understand evolution

Choose a baseline, scope, elapsed time, tick interval and curveball settings. Run one tick or a sequence, stop between ticks, reset and rerun. Show the effective schedule so an author can distinguish a week simulated in eight-hour steps from one week-long update.

Scrub the timeline to see movement, changed routes, lost assets and population shifts. Select a room to see its history. Provide an overview first, with individual changes, agent diagnostics and raw state available on demand.

Build the report in three layers.

1. **Recorded changes.** Compute before-and-after values from committed state. Distinguish arrivals, departures and deaths where records support that distinction. Keep failed attempts, retries and uneventful ticks visible in diagnostics.
2. **AI account.** Summarize the significant events in plain language. Link claims to ticks and changes. Identify uncertain causes and gaps in retained history. Never present a rejected action as something that happened.
3. **Optional author advice.** Explain possible balance problems and propose edits for review. Keep recommendations separate from the historical record.

For example, a report might read as follows.

> **Abbey, days 1–7.** Three keepers moved from the sacristy to the nave on day 1. Two recruits arrived on day 4, bringing the total from 12 to 14. The bell was repaired on day 7. The record does not establish where the recruits came from.

That last sentence gives the author a concrete question to investigate. Inspect the source village and transit records before deciding whether to revise recruitment instructions or fix missing context.

## World simulation

Make elapsed time a valid input to server orchestration. Offer an hour, day, week, custom duration and continuous running with a stop control. A simulation should work without an occupied site, a character, a synthetic player message or a Narrator response.

**Simulate a World** opens the current campaign's author map alongside tick controls and a dated feed filterable by location, faction and subject. Authors can introduce an event in ordinary language and inspect the resulting changes. Geography edits, including AI drafts, use a validated preview before commit. Simulation ticks and confirmed edits target the current campaign. **Enter Play** closes the author view. The player map and Narrator continue to use character-scoped knowledge.

For cross-site events, establish which stage owns each change and when other stages can see it. A caravan delayed at a pass cannot also deliver goods on its original schedule. Check for double processing when a run stops, resumes or hands control back to play. Preserve the existing rules around the party's frozen area when a party is present.

Later, branch at a recorded point and compare six months with the king alive, assassinated or abdicated. The same mechanism lets authors compare the consequences of protecting or abandoning a supplier. Longer simulated histories are a research goal. Measure inference cost, elapsed time, continuity and the effect of coarser ticks before offering decades of prehistory.

## First bundled world — The Salt Below

Use an original Lovecraftian expedition campaign to develop the tools. The player inherits responsibility for a coastal hamlet sustained by excavations that should have stopped generations ago.

**Prepare in the hamlet → explore until depleted → retreat → recover and invest → return to a changed site.**

Limited camping provisions are the first constraint to test. Leave expedition length to the player's decisions and circumstances. Start with existing inventory, time, rest and map systems.

| Site | What drives change |
| --- | --- |
| The Hamlet | Shipments, shortages, investment, visiting specialists and expedition outcomes |
| The Ossuary | Undisturbed burial grounds and the lasting effects of consecration |
| The Blackwood | Territorial predators moving into abandoned ground |
| The Burrows | Rapid reproduction constrained by food, space and competition |
| The Drowned Abbey | Rising water, vulnerable supply routes and organized ritual activity |
| The Breach | Increasing instability as the buried intelligence awakens |

### Trial instructions for the hamlet

> The provisioner expects 20 camping supplies every seven days, subject to roads and weather. Track actual stock. Returning adventurers do not trigger a refill. Local production requires labor and materials. Trade agreements and village improvements can change future supply.

### Trial instructions for expeditions

> Resting in hostile territory normally requires shelter and consumes camping provisions. Account for what the party carries. Consider whether a secured refuge, local assistance or another improvised solution makes rest possible.

The model judges whether the caravan gets through. Once a sale of eight units from a stock of twelve is accepted, four must remain. Verify that arithmetic and transfers survive retries. Prose alone cannot guarantee exact accounting. If a guarantee is missing, fix the shared operation where the dyno demonstrates the gap.

### Make clearance cumulative

Loot stays taken, unique enemies stay dead and damage persists until something changes it. Survivors may retreat, fortify or negotiate. Reinforcements need a source. A cleared dungeon can stay clear, become a refuge or eventually support a settlement. Test whether the third expedition still benefits from the first two.

Balance by adjusting site instructions and comparing repeated runs from the same starting conditions. Try a month without intervention, then repeat after clearing half the abbey, destroying the bell or cutting the supply road. Watch for spontaneous replenishment, runaway growth, stagnation and loss of earned progress.

## From an authored world to a reusable package

Support a premise alone, a hybrid world with handcrafted anchors and generated surroundings, or a fully authored starting state. A useful first hybrid would ship the hamlet as a complete map and the remaining sites as premises with agent instructions.

A versioned package should carry title, author, version, cover, premise, starting time, relevant settings, lore, relationships, maps, instructions, initial knowledge, quests, optional archetypes and artwork. Allow individual map templates to travel independently. Keep executable code, credentials, machine settings, private histories and database internals out of exports.

Validate references and show imported instructions before activation. Instantiate fresh campaign identities and remap internal references consistently. Keep immutable chat UUIDs and the existing per-user SQLite authority. A package is reusable input. Installing an update must leave ongoing campaigns untouched.

Other bundles could explore succession politics, colony survival or competing trade cities. The test of the tools is whether an author can make those worlds behave differently without adding scenario-specific engine code.

## Development sequence and evidence

Start authoring The Salt Below during the first milestone. Use each obstacle to decide what the next tool needs. Agree on template references and isolation boundaries early.

| Milestone | Evidence to collect |
| --- | --- |
| 1. Persistent location instructions | Two sites receive different guidance. Blank fields preserve existing prompts. Regeneration retains authored text. A destroyed bell stays destroyed. |
| 2. In-editor simulation and reports | Repeat a multi-tick run from the same baseline. Trace the report to committed changes and confirm the original is untouched. |
| 3. Granular map editing | Handcraft the hamlet, save, reopen and traverse its routes using production execution. |
| 4. AI-assisted editing | Expand a selected wing while preserving exits, unrelated rooms and authored instructions. |
| 5. Portable map templates | Round-trip a map and its references into an independent draft. |
| 6. Scenario packages | Start two independent worlds from one package. Verify the opening and subsequent turns use the installed facts. |
| 7. World simulation and bundled release | Run the winter and caravan demonstration without a character, then enter play and verify the consequences. |

Prototype the character-free time advance and cross-site handoff during milestone 2. Discovering a dependency on chat turns there is much cheaper than discovering it at release.

Use the simulation cockpit with disposable databases and production agents. Capture a baseline, repeat variable outcomes, distinguish first attempts from retry recovery and verify downstream gameplay separately from tool acceptance. Reserve hands-on testing for questions such as whether the timeline explains a shortage clearly or a return expedition feels earned.

## Completed slice — arrange rooms in Map Studio

Continue milestone 3 on `feature/granular-map-editor`. At the start of this slice the first slice and this document were uncommitted. Check `git status --short --branch` before editing and preserve the existing work. Read `AGENTS.md` first.

**Goal.** An author can drag the provisioner beside the hamlet square, save, reopen the inspector and find it there. The road still leads to the same rooms, the storehouse is still locked and the party learns nothing from the rearrangement.

### Starting point

Open an existing map, enable **Reveal All** and choose **Edit Map**. The first slice supports room selection, creation, geometry copying, removal, knowledge, two-way routes, passage details, undo, redo, discard and explicit saves to the current campaign. The graph still lays itself out automatically. The controls have had a simulated DOM check. A live browser pass is outstanding.

Start under `public/scripts/extensions/multihog/` with these files.

| File | What to trace |
| --- | --- |
| `map-studio.js` | Draft history, stable room IDs and validation in `createMapStudio`. |
| `src/ui/panel/map-studio-controls.js` | Selection, preview, draft actions and retry after a failed save. |
| `src/ui/panel/dungeon-map-panel.js` | Graph repaint, click selection, pointer panning, Reveal All and asset editing. |
| `dungeon-map-graph.js` | Automatic positions, graph bounds and edge endpoints in `layoutDungeonMapGraph` and `renderDungeonMapGraphSvg`. |
| `dungeon-reality.js` | Map normalization, editable JSON validation and player observations. Normalization reconstructs room records and can silently drop extra fields. |

### Build this slice

1. In **Edit Map**, drag a room to reposition it. Preserve click-to-select and background drag-to-pan. Account for scrolling and SVG scaling. Keep routes attached during the drag, make moved rooms reachable within the scroll bounds and support keyboard movement of the selected room. Leave asset dragging in its existing mode.
2. Record one undo step per completed drag. Cancelled gestures leave the draft unchanged. Add **Reset Layout** to restore automatic placement as one undoable edit. Rooms without saved positions should still get a usable automatic position.
3. Keep positions keyed by stable area ID and scoped to the mapped site. Renaming retains placement, copying starts with a fresh position and removing a room clears its position. Keep layout separate from geometry prose, route semantics, player memory and agent prompts. Preserve the existing knowledge-filtered graph when Reveal All is off, including its bounds and fog stubs.
4. Trace the save round trip through `public/scripts/multihog/manual-map-editor.js` and `src/multihog/evolution-sandbox.js` before choosing storage. Use the existing revision-checked SQLite authority and explicit **Save Map** boundary. Validate coordinates and references on the server. Check that unrelated map updates preserve placement. Discard must leave persisted positions alone. Avoid a second browser-side persistence path.

Keep entrance reassignment, cross-site links and AI-assisted editing for later slices. Update both themes and the player guide with the new controls.

### Acceptance checks

- Extend `tests/manual-map-http.test.js` at the repository root. Its disposable campaign already sends a hound from the square to the provisioner, rejects entry to the locked storehouse and allows the return trip. Move the provisioner, save, reopen, repeat the walk and verify placement survives the movement commits. Compare route states, details and player observations before and after the layout-only save.
- Extend the extension’s `tests/map-studio.test.js` and graph tests for drag history, reset, rename, removal, new rooms, discarded edits and filtered rendering. Exercise invalid positions, stale saves and retry after acknowledgement loss.
- Check the real inspector at narrow and wide widths after a hard refresh. Drag while scrolled, pan the background, select by keyboard, switch to asset management after saving and turn Reveal All off. Verify no hidden room can be inferred from empty space left by the authored layout.
- Follow the validation commands in `AGENTS.md`. At handoff the two targeted Jest suites passed all 18 tests. Six Vitest failures also reproduced on the starting commit `08976a755` in committed lifecycle, lorebook pinning, persistence architecture, system prompt content, tracker view and World Info performance. Compare failures by test name and cause.

### Arrangement results

Room placement now survives **Save Map**, reopening, movement commits and database recovery. The map document carries `roomPositions` by stable area ID. SQLite stores nullable `layout_x` and `layout_y` on each site's `map_areas` rows. The player projection omits positions. Automatic placement fills gaps around positioned rooms. **Reset Layout** clears all positions in one undoable edit.

The disposable HTTP campaign confirmed that the hound can visit the provisioner and return, the iron lock still blocks the storehouse, and a layout-only save leaves observations unchanged. Chrome exercised the inspector at 390 and 1300 pixels with a scrolled, scaled SVG. The browser fixture substituted campaign services. The HTTP tests exercised SQLite separately. A full application pass with a disposable campaign remains useful.

The 44 focused extension tests passed. The full extension run matched the six baseline failures listed above. Of 167 tests across ten Jest suites, the only failure was `lorebooks.test.js` retaining `injectedPrompt` in “accepts only bounded canonical lore scope state”. This also reproduced on `08976a755`.

## Implemented slice — choose the site entrance in Map Studio

Continue milestone 3 on `feature/granular-map-editor`. Read `AGENTS.md` and check `git status --short --branch` first. Both editor slices and this plan were uncommitted when this handoff was written. Preserve the existing work.

**Goal.** The author adds a Gatehouse to the hamlet, connects it to the square and makes it the default entrance. After saving and reopening, a visitor using the default entrance arrives at the Gatehouse. A party already shopping at the provisioner stays there. The change teaches the party nothing about the Gatehouse or the locked storehouse.

### Trace the existing entrance first

- Start with a disposable site and capture what a default arrival, an explicitly targeted arrival and the party's current placement do today. Check which production paths actually resolve arrivals and which only describe the entrance to an agent.
- In the extension, inspect `map-studio.js`, `dungeon-map-graph.js` and `dungeon-reality.js`. The graph marks the first area as the entrance and draft connectivity starts there. Check how observed rows are ordered when projecting a map for players.
- Follow `map_areas.ordinal` through `src/lorebooks/map-store.js`. Check the first-area reads in `src/multihog/spatial-context.js` and `src/multihog/map-agent-hydration.js`. Trace explicit route endpoints through the production transit code and `tests/map-transit.test.js`. A named destination must keep its own identity.
- Prefer the existing first-area convention if it works end to end. Preserve the relative order of the other rooms. Avoid introducing a second entrance authority. If reordering exposes hidden information or changes existing placement, resolve that before shipping.

### Build this slice

1. In **Reveal All → Edit Map**, identify the current entrance on the graph and in the room inspector. Offer **Set Entrance** for a different selected room. Explain that this affects default arrivals. Support keyboard use, both themes and narrow widths.
2. Make reassignment one undoable draft edit. Keep selection stable by room ID. Prevent removal of the current entrance until another room is chosen, with an actionable explanation. Keep the existing occupied-room and asset-reference protections.
3. Preserve room IDs, authored positions, passage states and details, asset locations, explicit transit endpoints and player observations. Validate connectivity from the chosen entrance. A locked passage stays locked. Changing the entrance must never mark a room visited or move an existing occupant.
4. Use the existing revision-checked **Save Map** boundary. Verify discard, retry and stale-save behavior. Update the player guide. Leave cross-site link editing, multiple entrances and AI-assisted editing for later slices.

### Acceptance checks

- Extend the disposable hamlet in `tests/manual-map-http.test.js`. Save the Gatehouse as entrance, inspect again, verify the production default entrance and repeat the hound walk and locked-door rejection. Verify a later movement commit keeps the entrance and layout.
- Exercise a default arrival and a route with an explicit destination through production execution. Check the next agent context separately. If a path only supplies guidance to a model, report that distinction and use the relevant dyno to inspect the handoff.
- Cover undo, redo, discard, duplicate action, removal protection, rename, a one-room site, an unrevealed entrance and a party already inside. Compare player-visible names, fog and observations before and after. Ensure a hidden entrance cannot become visible through a new badge or automatic graph ordering.
- Run the applicable validation in `AGENTS.md`. Hard-refresh the inspector at narrow and wide widths. Confirm the marker survives reopening, keyboard selection works, and switching off **Reveal All** restores the knowledge-filtered view.

## Current handoff

The work is uncommitted on `feature/granular-map-editor`. Preserve the existing worktree, attachments and `tests/.instructions-base/`. Jest excludes that scratch tree. Keep it and local traces out of staging. The user will do browser smoke testing. No commit or push was requested.

### Manual smoke test

Use a disposable Multihog data root. The test instance started at `http://127.0.0.1:8100/` on Node 24.19 using the existing disposable fixture under `node_modules/.mh-node/handoff-ui-*/`. If it has stopped, restart it from the repo root.

```powershell
$env:Path = "$PWD\node_modules\.mh-node\node_modules\node-win-x64\bin;" + $env:Path
$fixture = Get-ChildItem node_modules/.mh-node/handoff-ui-* -Directory | Select-Object -First 1
node server.js --configPath (Join-Path $fixture.FullName 'config.yaml') --dataRoot (Join-Path $fixture.FullName 'data') --port 8100 --autorun false
```

1. Hard-refresh. From the no-chat entry point, open **Simulate a World**, install **The Salt Below** and create a simulation copy. The source should remain at Day 1, 08:00. Earlier browser verification covered the install, copy, spoiler-gated chart, 390 px and 1300 px layouts, and returning to the unchanged source.
2. Use the local model at `http://127.0.0.1:8080/v1`. Run one short, scoped tick on the copy, then a short run with regional reports. Check the clock and committed changes in the timeline. Try **Stop After Tick** during a continuous run, then resume. Run a second copy from the source with a different event, reveal the author view and compare the copies. Confirm the chart and dated feed stay hidden until opt-in. If the model sends a real journey, delay it in the author view and check the new ETA.
3. Export a baseline with two route endpoints selected. Review and reinstall the package as a separate campaign. Check its selected maps, connecting route, current clock and guidance, then return to the source. Try the Map and Instructions workflows in both themes, including a named unmapped location and save/reopen. Live ticks in the browser, comparison, baseline export and both-theme coverage remain open.
4. **Enter Play** hides the author view and returns to the simulation copy. Walk into the Provisioner and ask what a bundle costs before buying any. Compare the Narrator response, player map, merchant inventory and party memo. Treat purchasing as an exploratory check while the issues below are open.

### World Currents and World Evolution dyno

The transit dyno measures the report handoff through the production queue, executors, prompt composer, validators, retry loop, and disposable SQLite repositories. The focused cases live in `scripts/transit-progression.js` and are registered by `scripts/test-transit-prompt.js`; no production prompt or persistence behavior was changed to add the telemetry. The current UI terms are **World Currents** and **World Evolution**; the dyno's compatibility identifiers remain `world-progression` and `map-evolution`.

The evidence ceiling is deliberate: these cases can prove delivery, persistence, validation, retry, and committed state changes. They do not by themselves isolate report content as the sole cause of a decision. The initial A/B treatment is an end-to-end bundle consisting of the WP instruction, provider call, lore/scheduler writes, delivered excerpt, and removal of the no-report placeholder; it is not a report-only counterfactual.

| Execution path | Order and report effect | Evidence boundary |
| --- | --- | --- |
| Automatic campaign turn | World Currents and World Evolution are dependency siblings. The serialized coordinator claims World Currents first, so the mechanical case measures same-turn report delivery. | Scripted post-turn graph with unrelated post-turn agents, including the related recheck, directly marked complete; this is not a full live automatic-graph test. The actual WP job, attempts, output, and report join are asserted. |
| Manual paired campaign simulation | World Evolution commits the advanced clock and map first, then World Currents writes a report for the next tick. A report cannot affect the tick that created it. | Three ticks verify previous-report-only delivery; an injected report rejection verifies that a World Currents retry does not replay World Evolution or advance the clock twice. |
| Independent world runtime | The runtime queues World Evolution only. `worldMode` suppresses report loading, pressures, and application stamps by design. | Static code and documented boundary, not a model-quality score or a claim that independent World Currents works. |

Run from the repository root with Node 24:

```sh
# Five scripted delivery, restraint, retry, automatic-order, and negative-stamp checks.
# --dry-run now executes these scripted assertions rather than substituting a prompt preview.
node scripts/test-transit-prompt.js --suite progression-mechanical --dry-run --save node_modules/.mh-node/progression-mechanical.json

# Capture exact A/B requests without inference
node scripts/test-transit-prompt.js --case progression_effect --dry-run --save node_modules/.mh-node/progression-effect-dry.json

# Full replicated dry schedule: 3 pairs x 3 arms x 5 days x 3 requested sites
node scripts/test-transit-prompt.js --case progression_soak --runs 3 --days 5 --dry-run --save node_modules/.mh-node/progression-soak-dry.json

# Real transit executor with two arrival waves: verifies actual multi-pass attribution
node scripts/test-transit-prompt.js --case progression_soak --runs 1 --days 2 --dry-run --soak-scenario multipass --save node_modules/.mh-node/progression-soak-multipass-dry.json

# Injected immediate failures followed by a durable job retry: verifies attempt-aware attribution
node scripts/test-transit-prompt.js --case progression_soak --runs 1 --days 1 --dry-run --retries 3 --soak-scenario durable-retry --save node_modules/.mh-node/progression-soak-durable-retry-dry.json

# Double-object response: verifies strict/production parser telemetry and outcome-stamp mismatch detection
node scripts/test-transit-prompt.js --case progression_soak --runs 1 --days 1 --dry-run --soak-scenario trailing-outcome --save node_modules/.mh-node/progression-soak-trailing-outcome-dry.json

# Live replicated soak, sequentially on the local one-slot endpoint
node scripts/test-transit-prompt.js --case progression_soak --runs 3 --days 5 --retries 3 --save node_modules/.mh-node/progression-soak-live-v3.json
```

The older three-pair `progression_effect` live command is retained for historical comparison only. Its artifacts predate the current pass-join and strict identity telemetry and must not be pooled with the replicated soak as if they were one harness version.

The mechanical suite intentionally injects an invalid `[MAP]` World Currents response and a missing-asset World Evolution response. Their exact `WORLD_PROGRESSION_INVALID_REPORT` and `ASSET_NOT_FOUND` rejections and rejected outputs are expected in the log. The World Currents retry must recover with one World Evolution call and one tracker-revision increment; the World Evolution correction must retain and stamp the supplied report exactly once. A separate negative case returns `noop` with `report_outcomes: materialized` and proves that a materialized stamp can exist with no map diff; stamps are therefore not independent realization evidence.

The live A/B case starts from matched baseline fixtures with the same map, clock, settings, and stable route ID; treatment then runs the initial WP bundle before World Evolution, so the later request is not a report-only counterfactual. Arm order alternates between repeats. Curveballs, World Drift, history compression, and narrative lookback are disabled. Calls are sequential and have no output-token cap. The harness records:

- exact report IDs, delivered-block hashes, excerpt characters, and strict WP `created` → persisted-report joins;
- the first-ever attempt-1 request at the first site before provider feedback, with complete message/tool bodies, control exact equality, and treatment equality after report-block normalization; final-attempt and later-site requests are retained separately as longitudinal mediators, not mislabeled as baselineInitial;
- call IDs plus run/job IDs, actual executor pass groups joined in order to `job.output.sites` (`entryId`, executor attempts, trigger, and operation ID), and explicit join/coverage failures;
- requested site-days separately from actual executor passes, since arrival processing can create multiple passes for one site; day/site map diffs are labeled as covering all passes and arrival processing rather than attributed to one pass;
- raw map hashes and identity-insensitive canonical hashes/diffs, so random transit `entity_id` values are not misreported as behavioral divergence;
- immediate correction rounds, tool rounds, content responses, clean first passes, and durable job attempts separately, with exact rejected output/tool calls retained per pass;
- strict JSON validity, production parseability, terminal call ID/content hash, and parser warnings when production accepts a prefix that strict JSON rejects; execution success remains separate from parser/outcome-preservation warnings;
- provider latency and prompt/completion tokens when supplied (`null`, not zero, when absent), including sample coverage. Arm totals cover World Evolution site passes only, not WP, Overview Review, enroute, or failed HTTP calls;
- model-supplied `report_outcomes` separately from committed application stamps, before/after map diffs, operation causes, causal threads, pending reports, and same-tick/next-tick delivery.

**Current deterministic evidence.** All five mechanical cases pass, in normal and `--dry-run` execution. Automatic delivery is World Currents → World Evolution → Overview review; manual delivery is World Evolution → World Currents, with only the previous report delivered on the next tick. A bare noop leaves pressure pending, an explicit `considered` outcome consumes it, an unrelated site receives no excerpt, and `noop + materialized` leaves the map unchanged despite receiving a stamp. The dry A/B pair has identical complete initial requests outside the report block, one treatment delivery, and zero control leakage.

The full scripted soak dry run passes all 3 pairs × 3 arms × 5 days × 3 requested site-days: 135 requested site-days and 135 actual passes, 18 strictly joined WP reports, 45/45 matched treatment site-day deliveries, zero same-tick deliveries, exact control prompts, normalized treatment prompts, and identical control maps. The separate two-wave transit dry case produces 6 requested site-days but 7 actual executor passes, all joined successfully. Its intermediate arrival pass correctly receives no report while the final pass receives it; raw control hashes diverge only on random `entity_id` values while identity-insensitive hashes remain equal.

The injected durable-retry dry case makes the first three Village responses invalid in each arm. Every final Map Evolution job then succeeds on durable attempt 2. Attempt 1 remains visible with two pass groups, four content calls, two immediate correction rounds, and the exact `MAP_EVOLUTION_INVALID_RESPONSE` rejection for `not valid json`; attempt 2 joins exactly three final executor result rows with no coverage or join failure. Failed-attempt calls are not counted as extra final arrival passes, final-pass first-shot flags are false at job level, and the committed maps contain one scripted append per site rather than a duplicate from the failed attempt. This is telemetry validation only; it does not make retry recovery evidence of semantic report alignment.

The `trailing-outcome` dry case returns a valid first operation object followed by a second `report_outcomes` object. Production accepts and commits the first object while strict JSON fails. The dyno records `STRICT_JSON_FAILED_PRODUCTION_PREFIX_PARSE_SUCCEEDED`, the terminal call ID/hash, empty parser-visible outcomes, and a committed `considered` stamp despite raw trailing text saying `materialized`. The case passes its execution/baseline contract while preserving the parser warning; it does not bless the production behavior.

Final post-live validation reran syntax checks, harness ESLint, mechanical normal and dry suites (5/5 each), the original A/B dry case, full/multi-pass/durable-retry/trailing-outcome dry cases, and analyzer checks. The targeted Jest selection passed 3 suites and 137/137 tests. `scripts/test-transit-prompt.js` retains only the same seven pre-existing lint errors on untouched lines; `scripts/transit-progression.js` lints clean.

**Historical live evidence (older harness).** Three sequential pairs on `Qwen4-35B-A3B-Unbound v2.0` produced three isolated initial prompt pairs, treatment delivery in 3/3, and control leakage in 0/3. Every World Evolution and Overview Review job ultimately succeeded. World Evolution first-shot rates were 1/3 control and 2/3 treatment; this small, varied, correction-confounded sample does not establish a reliability improvement. Pair 2 also required one durable Overview Review retry in each arm. Raw evidence is in `node_modules/.mh-node/progression-effect-live.json`, with derived files `progression-effect-live-summary.json` and `progression-effect-live-causes.txt`. A later smoke pair passed with every job first-shot and `allJobsSucceeded: true` (`progression-effect-final-smoke.json`); its control independently chose the granary raid again. These artifacts have different schema/harness versions and are not validation of the current pass-join implementation.

All three historical treatment passes stamped their supplied report `materialized` and committed a granary departure plus local rationing, preservation, or defense work; all three raw final maps differed from their controls. The controls also chose a granary departure in pairs 2 and 3 because the baseline map already advertised low provisions and the village granary. Thus the observations falsify any claim that WP is necessary for that raid, but do not estimate a probabilistic effect. Pair 1 was the largest divergence: the control produced an internal clash and scouts, while the treatment produced the raid, grain drying, and spoiled-grain handling. Its report actually favored separate foraging bands rather than one disciplined raid, and validator correction removed the forager band before commit, so the final output is not uniformly report-consistent. Pairs 2 and 3 left raid/split/other options unresolved and both arms raided; they cannot identify WP influence. The later smoke comparison differed only in resident `detail` and `cause` prose, not asset membership, states, or counts. The most plausible supported behavioral hypothesis is detail selection/salience, not reliable decision direction. Token totals are retained but are not a clean cost comparison because correction rounds, tool calls, cache state, and excluded WP/review usage differ.

A `materialized` stamp is the model's account, not proof of causation or even proof of a map diff; the negative mechanical case demonstrates that distinction directly. Semantic effect requires reviewing the retained raw outputs and committed diffs across repeated pairs. Report-book rename/move identity, consolidation `sourceIds`, durable `reportId → operationId → threadId` provenance, and independent-world behavior remain separate checks.

#### Replicated soak design and causal limits

The replicated soak uses three independent matched pairs. Each pair has `control-a`, `control-b`, and `treatment` arms, five in-world days per arm, and three requested sites per day (Stronghold, Village, Undercroft). This gives 15 WP arm-days, 30 no-WP arm-days, 135 requested site-day cells, and 18 expected WP calls (three initial reports plus 15 daily paired reports), before retries. Actual executor passes can exceed 135 when arrivals require intermediate passes; the aggregate reports both counts. Two no-WP controls provide a control–control null baseline, and arm order rotates daily and by pair. Full production Overview reviews remain enabled. An arm stops on its first unresolved execution, join, coverage, identity, or control-leakage divergence; other arms continue. Treatment delivery and semantic effects are reported separately from execution/contract success, and incomplete arms are never counted as five completed days.

Baseline comparison uses the first-ever attempt-1 request at the first site before any provider feedback, including complete message bodies and tool schemas. Final-durable-attempt and later-site requests are retained as longitudinal mediators: earlier same-day evolution, tool results, resolved clashes, and failed-attempt state can change them. `executionAndBaselinePassed` requires matched baselines, a joined map-neutral initial report, clean first-request isolation, and every arm-day's execution contract **and delivery**. `longitudinalPromptComparabilityPassed` is reported separately and is not required for the baseline/execution result. Provider seed, temperature, top-p, cache state, and server RNG are not controlled or fully recorded, so three pairs remain a qualitative null/behavior sample rather than a powered reliability or cost study. Raw and identity-insensitive control–control divergence days are both retained as outcome evidence, not baseline-validity gates.

**Completed live v3.** `node scripts/test-transit-prompt.js --case progression_soak --runs 3 --days 5 --retries 3 --save node_modules/.mh-node/progression-soak-live-v3.json` finished all 135 requested site-days: 45 per arm, 135/135 execution contracts and deliveries, 135/135 complete telemetry, zero coverage or join gaps, and no stopped arms. All generation jobs ultimately succeeded. The raw command exited 1 because the old aggregate gate also required longitudinal prompt equality; a scope recheck separated `allExecutionAndBaselinePassed: true` from `allLongitudinalComparable: false`. The first-ever attempt-1 Stronghold request was exactly equal between controls and normalized-equal to treatment in all three pairs. This supports a qualitative treatment-package audit, not a powered report-only causal estimate. Raw output, log, provenance, parser-aware analysis, retry/token audit, outcome/privacy scans, and blinded departure adjudication remain ignored local evidence under `node_modules/.mh-node/`; post-live harness corrections are validated separately by the dry scenarios above. The v2 run was stopped because durable Map Evolution retries could be miscounted as extra arrival passes, and the earlier stopped preliminary run had invalid pass attribution. Neither stopped run is part of the v3 results.

**Live v3 execution and qualitative findings.** The parser-aware analysis retains 143 attempt groups: 135 final accepted passes plus eight failed-attempt groups. Four Map Evolution jobs recovered on durable attempt 2 and three Overview jobs recovered on attempts 2 or 3. Final-pass first-shot counts were 35/45 control-a, 32/45 control-b, and 29/45 treatment; clean-first-pass counts were 22/45, 19/45, and 13/45. These are descriptive clustered outcomes, not independent binomial samples. There were 334 provider calls in total, including failed attempts, WP, and Overview. Token totals are retained in `progression-soak-live-v3-retry-token-audit.json`, but decoding/cache state and differing retry/review workloads prevent a clean cost comparison.

The treatment is a package, not report-text-only isolation. All three pair-initial WP bundles were map-neutral and left the tracker memo and map component unchanged, but changed the scheduler component. The package also includes the WP instruction/provider call, active-lore writes, delivered excerpt, and removal of the no-report placeholder. The baseline snapshot does not hash Overview or WORLD-lore scope state. Stronghold delivery contained a direct local section plus regional currents (1,237–1,499 characters); Village and Undercroft received regional currents only (648–789 characters). `## Wider Currents` was byte-identical across all three sites in 15/15 treatment arm-days. Thus 45/45 delivery means report-ID delivery, not uniform direct local treatment.

All 45 structural cells were evaluable with the production parser; one retains a parser warning. Controls differed in 45/45 cells and treatment differed from both controls in 45/45, but exact high-dimensional structural uniqueness is weak evidence rather than an effectiveness endpoint. Descriptive counts were: any raider departures 8/7/7, all departures 15/16/10, defense-tagged passes 31/32/37, and clashes 12/11/14 for control-a/control-b/treatment. No pass was a noop. Independent blinded adjudication of the 12 numeric LOC:3 `goblin-raiders` departure flags found clear granary raids in 2 control-a, 3 control-b, and 3 treatment cases; the remaining flags included failed-push reporting, foraging/supply, returns, and ambiguous trips. The numeric departure flags therefore overcount clear raids and still show no simple treatment-driven raid increase.

First-site semantics suggest detail selection/salience rather than reliable decision direction. In pair 1, both controls also departed raiders; treatment uniquely added the sod-banked chimney throat, smoke concealment, and a small fast party. In pair 2, treatment departed immediately while attempt-1 controls did not, but a control durable retry later converged on departure. In pair 3, all arms departed; treatment uniquely echoed lower-gallery grain storage and after-dark ditch-bank movement. Initial request equality therefore does not imply identical first responses: tool calls, clash RNG, corrections, and durable retries shape later operations. Later prompts are mediators and must not be discarded, but they are not fresh baseline comparisons.

One live parser/outcome-preservation anomaly remains a production bug candidate, not a committed-operation failure. At pair 2 treatment day 4 LOC:2 (`pair2-d4-treatment:LOC:2:call-37`, content SHA-256 `e19d7caed9e5210f5a51f12920ee6e4838d54267dd84c9e932caf2ffddd5e975`), strict JSON parsing failed at position 3338 because a second `report_outcomes` object followed the valid first object. Production accepted the first object, committed all six operations with matching IDs, exposed no parser-visible self outcome, and committed `considered` while the raw trailing suffix said `materialized`. Across treatment passes, parser-visible outcomes were 42 materialized, 2 considered, and 1 missing after production parsing; committed stamps were 42 materialized and 3 considered, with exactly one mismatch. A separate production fix should reject non-whitespace trailing content or a second JSON object and trigger correction, with a regression test for this shape; it must not silently merge unvalidated trailing objects.

#### Privacy and preservation boundary

The historical pair-2 WP prompt contains `[PRIVATE: hidden rear chimney]`, and its generated internal report retains the fact without the marker. This proves propagation into persistent/internal WP and World Evolution contexts, not player disclosure. Overview Review rejects bracketed prose and replaces the complete Overview value; marker-free retries can therefore drop an existing private suffix. The stopped preliminary fixtures are historical evidence only and are not pooled with v3.

A dedicated in-memory projection check confirmed the marker mismatch as a real disclosure path. On a `KNOWN` asset in a `VISITED` area, `playerVisibleMapDetail` and `formatDungeonMapForPlayer` strip an exact `[PRIVATE]` suffix but render `[PRIVATE: hidden rear chimney]` verbatim, including the secret. The same extended marker remained hidden when the asset was `UNREVEALED`. Reproduce with `node node_modules/.mh-node/progression-private-projection-check.mjs`; results are in `progression-private-projection-check.json`.

The corrected live v3 scan found nine content/tool trace matches, two initial reports with the rear-chimney fact but no marker, one raw final-map record match, zero matches in 270 saved player renderings, four flagged Overview tool calls, and two initial-report matches. All four flagged Overview calls were **rejected replacement arguments**, not committed disclosures. Pair 1 treatment `call-7` was rejected and independent readback found the original Overview and marker preserved (`RAW:74136`), so it is not a preservation-loss case. Pair 2 control-a day 2 LOC:3 lost `[PRIVATE: buried relic beneath chapel]` after attempt 1 was rejected and attempt 2 committed a marker-free complete-field replacement without the relic (`RAW:102431`). Pair 2 control-b day 2 LOC:2 similarly lost `[PRIVATE: hidden rear chimney]` after two rejected attempts and a marker-free attempt 3 (`RAW:127848`). These are proven Overview private-suffix/fact losses in controls, not WP-specific effects.

Pair 2 treatment day 1 LOC:2 also propagated an unmarked rear-chimney fact into `residents` while both asset and area were `UNREVEALED`; this is internal propagation and future visibility risk, not proven current player disclosure. Pair 1 treatment's `Sod-Banked Chimney Throat` was an `UNREVEALED` semantic paraphrase missed by literal `rear chimney` scans. Initial reports become active WORLD lore, but actual player exposure through WORLD, Overview, Narrator, and Companion channels remains untested. Zero matches in saved map renderings is not privacy proof: it excludes semantic paraphrase, alternate knowledge states, Overview, WORLD reports, and other projections. See `progression-soak-live-v3-privacy-audit.json`. No production privacy behavior was changed by this dyno work; a fix requires a separate visibility-boundary change with regression coverage.

#### Falsification and confirmatory experiments

Blinded departure adjudication **was executed** for the 12 live LOC:3 `goblin-raiders` departure flags; its corrected categories are reported above and in `progression-departure-adjudication-unblinded.json`. The following remain proposals, not completed evidence:

- Use four yoked arms on cloned state: no WP; sham WP with the report suppressed; prerecorded report without a WP call; full WP plus delivery. Add a neutral-empty-block arm to separate placeholder wording from report content, and hash Overview/WORLD-lore scope state in the baseline.
- Swap counterfactual reports on the same baseline (raid-directed, foraging-directed, irrelevant, none), blind reviewers to arm and model-written causes, and code predefined structural outcomes from the exact delivered excerpt.
- Repeat with ResolveClash disabled and separately with deterministic clash-roll hooks; preserve first response, corrected response, tool receipts, and final commit separately.
- Canonicalize and compare every provider request, including all messages/tools/decoding parameters; scan every control channel for delivered report hashes and IDs, including correction and tool-result messages.
- Test active WORLD report exposure directly through Overview, Narrator, Companion, and player-map projections across revealed, visited, known, and unrevealed states, including semantic paraphrases rather than literal marker scans only.
- Increase the number of independent matched pairs and preregister pair-level endpoints before making a powered reliability or causal claim; site-days within an arm are clustered repeated measurements.
- Exercise the unmodified automatic graph, paired manual `worldReport: true`, and independent-world tick separately. Record Git hash, CLI arguments, model/endpoint identity, decoding, cache metadata, and schema version with each artifact.

### Winter dyno evidence

Run from the root with Node 24.19. Run live calls sequentially against the local endpoint. The names, raw model outputs, rejections and state snapshots are in the traces under `node_modules/.mh-node/`.

```powershell
node scripts/test-transit-prompt.js --suite winter --dry-run --save node_modules/.mh-node/winter-handoff-final-dry.json
node scripts/test-transit-prompt.js --case winter_dispatch --save node_modules/.mh-node/winter-dispatch-next.json
node scripts/test-transit-prompt.js --case winter_purchase --save node_modules/.mh-node/winter-purchase-next.json
```

- **Scripted controls** passed for all three cases. Stock stayed at 12 at the original ETA and at landing. The shipment landed in the carrier's custody, and unloading made 32 available. The road case also has two prior live passes with scripted departure and delay. One needed a correction during unloading.
- **Autonomous dispatch repeat 1** dispatched correctly on response one. The original-ETA tick exhausted two immediate corrections. The final rejection identified the exact destination `LOC:3` for the supplied route ID. The dyno waited for the coordinator's durable retry, which committed on job attempt two. This verified recovery at the job level. The shipment remained in transit with 20 bundles, and the Hamlet failed the untouched-stock invariant because the model committed sales of eight bundles, leaving four. See `winter-handoff-dispatch-1.json` and its log.
- **Autonomous dispatch repeat 2** dispatched after two immediate corrections for an asset-ID error and an invalid field. The original-ETA job committed after one immediate correction. The shipment still had 20 in transit, and the model committed a local sale of four, leaving eight. Both runs stopped at the original-ETA assertion. They made no claim about arrival or unloading. The conservation guard covers inbound credit. Investigate how the month-long window distinguishes telemetry for independent depletion from a false delivery before changing that invariant. See `winter-handoff-dispatch-2.json` and its log.
- **Purchase control** scripts departure, delay and unloading, then feeds turns through the production Narrator, State Tracker and Map Updater jobs in one disposable campaign. The committed Narrator context shows 32, 24 and the exhausted asset at the appropriate turns. The scripted inquiry, purchase of eight, refusal of 25, purchase of the last 24 and sold-out refusal ended with zero on the map, 32 in the memo and 68 silver. Replaying the same queued turn left the chat and tracker revisions and stock unchanged. Stale count, overdraw and a transfer from an exhausted stack all received `INVALID_STOCK`. During the stale count correction the party already held eight while the map still held 32. The two jobs commit separately.
- **Live purchase 1** completed the first sale on both sides. It refused the overdraw. The last purchase exhausted the merchant stock and debited the correct silver total, but the Tracker replaced the cumulative eight with the newly purchased 24. The next Narrator saw exhausted stock and refused an additional unit. The original verifier missed the Tracker's wording “Camping Bundle x8”. It now accepts both the map name and that inventory label. See `winter-purchase-live.json`.
- **Live purchase 2** again finished the eight-unit sale on both sides. At the refused overdraw, Map Updater used `SET_ASSET count:16` based on a claimed prior sale and off-screen allocation, bypassing the purchase-specific transfer validator. The next Narrator responded to that reduced stock, refused an order of 24 and later sold one more. The case ended with merchant stock 15, party stock nine and 91 silver. The inquiry also disclosed exact shipment history and storehouse details, and observing stock upgraded it to show the numeric count in the player map without a count being established in play. The trace contains the model outputs and both job results. See `winter-purchase-repeat.json`.
- **Next settlement work.** Use the smallest reproducible sale with a stale revision or rejected map mutation. Make the stock debit and a narrowly targeted memo edit share one revision-fenced commit and receipt, including replay and rejection. Preserve the memo's free-form text and leave ambiguous edits intact. Establish one authoritative sale result for Narrator, Tracker and map updates, so separate model interpretations cannot invent a prior sale or overwrite a cumulative quantity. Verify permitted absolute stock edits separately from party transfers, and separate observing an item from observing its exact count. Keep the existing overdraw, exhaustion and player-knowledge cases.

### Remaining milestone checks

| Milestone | Evidence and next work |
| --- | --- |
| 1. Persistent instructions | Campaign guidance reaches the Narrator in production. Per-site instructions are present in the World Evolution prompt and the package tests check audience separation. Exercise the inspector and an unmapped location, then build or regenerate the map and verify its original guidance and other sites' notes. Test blank fields, branch remapping and destroyed-bell restraint against real executors. |
| 2. Simulation and reports | Offline multi-tick empty-campaign branches, source isolation, replay and stale clocks passed in the manual evolution suite. Verify the browser schedule, one-shot events, stop/resume, scopes, quiet/failed ticks, and branch comparison. Verify account and advice citations against committed changes, including a failed operation that must stay out of an account. |
| 3. Granular map editing | The entrance editor slice has browser and HTTP verification for save/reopen, player fog, default and explicit arrivals, placement, movement, locks and replay. Finish integrated checks for real map roads, endpoint validity, conflicts, deletion and travel, switching locations, room population/lore/visibility, and both themes. |
| 4. AI-assisted editing | Additive proposals have visual review. Run the five-room infirmary on a selected wing through the real utility job. Verify provider settings, constrained IDs and links, unchanged exits and unrelated rooms, stale target, retry, rejection, undo and audit. Controlled revisions and removals still need explicit review and implementation. |
| 5. Portable map templates | Tests cover round-trip, isolated wing edits, remapped containers, patrols, locks and positions, and rejecting references normalization would change. Verify standalone reuse and how instructions accompany templates. |
| 6. World packages | Tests cover independent installs, bad references, rollback, premise-only install, opening audience and selected-map baseline reinstallation. Verify authored preview, native browser import/export and review, artwork, settings, lore, relationships and quests. Preserve existing chats’ opening metadata. |
| 7. World simulation and release | Verify the release entry points in no-chat, empty and existing campaigns. Smoke-test the transition back to play and verify player knowledge. Complete the winter purchase and repeated expedition, bell destruction, clearance and supply-road comparisons. Also verify in-transit encounters, frozen areas, and ordering of regional reports versus local effects across stop/resume. |

### Validation

- Extension Vitest rerun had 2,798 passes and the same six documented baseline failures. The 12-suite Jest selection had 260 passes and the same five Map Architect failures reproduced on the scratch baseline, including the sandboxed Windows junction `EPERM`.
- Additional Jest coverage for branching, chat creation, recovery and utility work had 183 passes and one failure. The branch test **a spatial branch owns a remapped frame and independent discovery** raised “Expected an active world and scope revision” at its discovery write. The worktree does not change the test or its lorebook writer. Its baseline status was not independently rerun. `--listTests` excluded the scratch tree.
- ESLint with the extension configuration reported no issues on the changed extension JS. Root lint still reports existing errors in the wider worktree. The dyno's root config needs module parser options. Logs are under `node_modules/.mh-node/handoff-resume-*`.

