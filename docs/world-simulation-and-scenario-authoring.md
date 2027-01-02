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

The transit dyno measures the report handoff through the production queue, executors, prompt composer, validators, retry loop, and disposable SQLite repositories. The focused cases live in `scripts/transit-progression.js` and are registered by `scripts/test-transit-prompt.js`; no production prompt or persistence behavior was changed to add the telemetry. The current UI terms are **World Currents** and **World Evolution**; the compatibility identifiers remain `world-progression` and `map-evolution`.

The evidence ceiling is deliberate: these cases can prove configuration, delivery, persistence, validation, retry, provider accounting, and committed state changes. They do not by themselves isolate report content as the sole cause of a decision. The treatment is an end-to-end package: the World Currents call, World Drift, location selection, WORLD-lore/scheduler writes, delivered excerpts, and downstream workload.

| Execution path | Order and report effect | Evidence boundary |
| --- | --- | --- |
| Automatic campaign turn | World Currents and World Evolution are dependency siblings. The serialized coordinator claims World Currents first, so the mechanical case measures same-turn report delivery. | Scripted post-turn graph with unrelated post-turn agents directly marked complete; this is not a full live automatic-graph test. |
| Manual paired campaign simulation | World Evolution commits the advanced clock and map first, then World Currents writes a report for the next tick. A report cannot affect the tick that created it. | The production soak uses the factory-default manual **Simulate a World** path, all mapped sites, and the shipped `+1 Day` preset: 24 hours as three 8-hour ticks. |
| Independent world runtime | The runtime queues World Evolution only. `worldMode` suppresses report loading, pressures, and application stamps by design. | Static code and documented boundary, not a claim that independent World Currents works. |

Run from the repository root with Node 24:

```sh
# Five scripted delivery, restraint, retry, automatic-order, and negative-stamp checks.
node scripts/test-transit-prompt.js --suite progression-mechanical --dry-run --save node_modules/.mh-node/progression-mechanical.json

# Full factory-production dry contract: 3 pairs x 3 arms x 5 days x 3 ticks.
node scripts/test-transit-prompt.js --case progression_soak_production --runs 3 --days 5 --dry-run --retries 3 --save node_modules/.mh-node/production-soak-full-dry-final.json

# Real transit executor with arrival waves and multiple passes.
node scripts/test-transit-prompt.js --case progression_soak_production --runs 1 --days 2 --dry-run --retries 3 --soak-scenario multipass --save node_modules/.mh-node/production-soak-multipass-dry-final.json

# Full live production soak, sequentially on the local one-slot endpoint.
node scripts/test-transit-prompt.js --case progression_soak_production --runs 3 --days 5 --retries 3 --save node_modules/.mh-node/production-soak-live-v1.json
```

The production design has three matched pairs with `control-a`, `control-b`, and `treatment` arms. Each arm receives five simulated days split into three 8-hour ticks: 45 execution steps and normally 135 site passes per arm, 405 total. Regional Reports are off in both controls and on in treatment; World Drift, curveballs, compression configuration, lookbacks, Overview reviews, and other load-bearing behavior remain at factory defaults. Random draws are normal production draws and are **not yoked**. The two controls therefore provide a stochastic control–control null, not identical-prompt counterfactuals. Site passes within an arm are clustered repeated measurements, not independent binomial samples.

The production certificate checks 469 static, effective, stored, and queued configuration keys with zero unclassified keys or source-authority mismatches. Semantic baseline sections cover campaign/tracker/scheduler/map/visual/companion/lore/spatial/provider state; known fixture IDs are projected explicitly and frozen provider profiles are compared semantically. Telemetry retains:

- exact production routing, report IDs and all-channel delivered-block hashes, including correction and tool-result messages, with whole-pair control-leak scans;
- sealed World Drift rolls joined to committed output, the exact authoritative prompt, selected locations, and the persisted report, with missing seal/output/prompt/join states kept explicit;
- independent curveball-selector replay joined to authoritative backlog rolls, unique site-window denominators, prompt direction and executor category checks, and quiet streaks keyed by pair/run/site;
- actual executor pass groups joined to `job.output.sites`, failed durable attempts separately, arrival/multipass evidence, identity-insensitive map diffs, strict/production parser warnings, and terminal content hashes;
- real `createProviderDispatcher` completions, finish reasons, usage, latency, errors, and durable coordinator accounting. No synthetic completion is manufactured for the production case;
- an exposure matrix distinguishing exercised features from configured-but-unexercised features. Arrival output records alone do not count as exercised arrival processing.

**Current deterministic evidence.** All five mechanical cases pass in `--dry-run`. The old non-dry mechanical roundtrip currently stops at a `409 GENERATION_IN_PROGRESS` Location Review write; a temporary runner made from committed HEAD reproduced the same failure, so this is a pre-existing baseline limitation rather than a regression from the telemetry edits. The final production dry contract passes all 405 site passes, 405/405 routing checks, 126/126 expected treatment report-site pairs, 45/45 persisted-report joins and drift chains, 180 drift rolls, and 405 unique curveball evaluations with zero prompt/executor/authoritative-roll mismatches and zero literal control-report exposures. The separate production multipass dry case passes with six arrival records and three joined multipass sites. These scripted results prove plumbing and attribution only; scripted `SET_AREA`/`materialized` responses are not semantic effectiveness evidence.

The injected durable-retry and trailing-outcome dry cases also pass their execution contracts while preserving their warnings. In particular, production acceptance of a valid first JSON object followed by a second object can commit a different outcome stamp from the raw trailing text; that remains a production parser bug candidate, not behavior blessed by the dyno. Final targeted validation passed four Jest suites and 142/142 tests. `scripts/transit-progression.js` and `tests/progression-production-certificate.test.js` lint clean; `scripts/test-transit-prompt.js` retains only its seven pre-existing lint errors on untouched lines.

**Accepted production provider smoke; not pooled with the full run.** `production-soak-provider-smoke-live-v5.json` completed one pair for one simulated day: 27/27 accepted and joined passes, 27/27 routing checks, 6/6 expected report-site pairs, 3/3 report/drift chains, and zero control-report exposures. All 51 real dispatcher calls completed with usage and 51 durable `completed` accounting rows; there were zero provider errors, missing completions, or accounting errors. This smoke verifies the live plumbing and accounting path only.

**Production live v1 results.** PENDING_FULL_LIVE_V1_RESULTS

#### Retracted stripped diagnostic and historical bug candidates

The older `progression_soak` / live-v3 experiment disabled World Drift, curveballs, compression, and narrative lookback. It is retained only as `legacy-stripped-diagnostic`. Its former **3/10** effectiveness rating and keep/ditch recommendation are **retracted and invalid for production effectiveness**: removing load-bearing world activity changed the system being measured. Its artifacts must not be pooled with `progression_soak_production` or used to estimate the production treatment effect.

Two historical observations remain separate bug candidates requiring reproduction in the new run, not new production-live findings: the trailing-JSON outcome-stamp mismatch described above, and private-marker handling. The historical fixtures contained `[PRIVATE: ...]` facts that could propagate without the marker into internal reports/maps; an injected projection check also showed that an extended marker can render verbatim in a player map, and marker-free Overview replacements could drop an existing private suffix. Zero literal matches in a new scan would not prove privacy because semantic paraphrase, WORLD lore, Overview, Narrator, and Companion channels need separate visibility tests. No production parser, privacy, prompt, or persistence behavior was changed by this dyno work.

#### Causal limits and confirmatory experiments

The current fixture does not exercise pre-existing WORLD entries, active-key behavior, compression calls, eligible narrative lookback, automatic recheck, consolidation, or independent-world channels. The normal full schedule may also leave arrival processing, multipass, or clash adjudication unexercised; the run's exposure matrix, not configuration alone, determines what can be claimed. Main Narrator WORLD CURRENTS formatting and Map Architect hydration are outside this manual-path capture.

The following remain proposals, not completed evidence:

- Use cloned state and yoked arms to separate no WP, sham WP with suppressed delivery, prerecorded report delivery, and the full WP package; add a neutral-empty-block arm for placeholder wording.
- Swap counterfactual reports on the same baseline and blind reviewers to arm and model-written causes; preregister pair-level structural endpoints before making a powered causal or reliability claim.
- Exercise the unmodified automatic graph and independent-world tick separately, and test active WORLD exposure through Overview, Narrator, Companion, and player-map projections across knowledge states, including semantic paraphrases.
- Record Git/script hashes, CLI arguments, model/endpoint identity, decoding/cache metadata, and schema version with every artifact. Raw evidence and local analyzers remain under ignored `node_modules/.mh-node/` paths.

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

