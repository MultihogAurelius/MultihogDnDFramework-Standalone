# Spatial navigation dyno

Keep local run evidence under `docs/spatial-navigation-evidence/` (ignored by Git). Run names cited below are relative to that folder. The CLI creates a unique folder there by default. For named runs, use `--output .spatial-navigation-baseline` and later `--summarize .spatial-navigation-baseline`. Bare names resolve inside the evidence folder. Use an absolute path or a path with a directory component for a custom location.

## Architecture and failure inventory

World Library imports the shipped starter package and launches a chat scope. The location tree stores lore ancestry, while the map store keeps hosted map and gateway identities. The latter can insert an area into the map breadcrumb even when that area has no lore entry.

The generation coordinator freezes the queued configuration and runs the Narrator, then eligible downstream jobs. Prompt sources load the scoped maps and history. The Narrator prompt uses the latest footer to choose the active map and deliver private geography. The executor checks recognized room-scale footers before committing the stream draft. A recognized room can be retained during a gateway repair. An unresolved room goes through the constrained correction dispatch. Exhaustion retains the draft and blocks dependent jobs.

The Map Updater selects the active site through server map context, resolves placement within its document, and classifies whether to update or commission a map. Its sibling check can challenge a proposed duplicate before the Architect persists a hosted map. Lorebook Agent context resolves the occupied lore chain, then selects from the active maps it can see. Map Evolution selects from the scoped maps and resolves its own frozen player bubble. The player-facing map uses the shared site and placement helpers with its own map input. These paths can disagree when maps are filtered by scope or activation, the latest footer has incomplete ancestry, the placement helper matches a trailing alias, or the party asset lags behind the footer.

The first baseline separates footer recognition from physical occupancy. Missing fields and unrecognized titles can evade room validation. A valid but wrong room can pass validation or correction. Older location fields can fill a missing latest footer. A parent map can resolve when a deeper map drops several ancestors. A false exterior or child-map association can then affect observations, lore routing and map creation. Correction exhaustion and classifier rejection are measured independently from movement and durable writes.

## Run the dyno

Use Node 24.19 or newer in the 24.x line. Run from the repository root.

```sh
node scripts/test-spatial-navigation-prompt.js --mode deterministic
node scripts/test-spatial-navigation-prompt.js --dry-run
node scripts/test-spatial-navigation-prompt.js --case cathedral --runs 3 --save
node scripts/test-spatial-navigation-prompt.js --mode component --suite e --runs 2
node scripts/test-spatial-navigation-prompt.js --mode relay --runs 2
node scripts/test-spatial-navigation-prompt.js --case nested-interiors --runs 2
node scripts/test-spatial-navigation-prompt.js --case endurance
node scripts/test-spatial-navigation-prompt.js --case soak
```

The CLI discovers the loaded model and reported slot count at `http://127.0.0.1:8080/v1`. Override the endpoint with `--base-url` and choose a model with `--model`. Runs are sequential. The provider receives native tool schemas, the run seed and uncapped completion requests. `--seed` defaults to 42 and increments per run. Odd runs use the imported settings without writing the master flag. Even runs explicitly enable it. `--retries` bounds how often the harness waits for scheduled production retries and permits a separate explicit retry check after a failed correction. The production room corrector keeps its own two-attempt limit. `--turns` is an optional prefix limit for isolating a divergence.

The dyno imports and launches a world in a fresh temporary database per run. The Cathedral scenarios use the shipped package. The renamed interior world uses the same three-level geometry with a separate sibling archive that shares an entrance room name. The initial assistant message places the party on a known map area, then every subsequent turn uses the persisted chat and world state. The clean and contaminated cases use identical player actions. Correction cases replace the last Location field of a genuine tool-free Narrator completion before handing it to the real validator. When a completion ends with a tool call, the production tool pipeline continues and the probe checks the next Narrator round for an eligible footer.

At a pending combat batch, the harness submits the production continuation operation using the current draft counter and chat revision. This consumes the server pause without a UI session. Other client tool waits remain visible as an unresolved continuation.

The CLI appends provider calls and committed turns to `evidence.jsonl` and writes `report.md` on normal completion or a caught failure. By default the output directory is ignored by Git. `--output` chooses an unused directory for reproducible comparisons. Use `--summarize <directory>` to regenerate the Markdown from an interrupted run. Use `--save` to retain outbound message and tool payloads during live runs. Dry runs capture the outbound Narrator body. In correction cases, they feed a fixed reply through production validation so the outbound correction body is captured too. `--cot` records the size of streamed reasoning and provider-reported reasoning token counts when available.

## Interpret the results

The oracle derives ancestry, mapped gateway names, room IDs and connections from the package before launch. The production resolver supplies the observed IDs. The corpus separately checks exact canonical strings, same-room restoration, corrections required, settings bypasses and known semantic controls. Its rows include deliberate unsupported input, so overall pass rate measures agreement with the stated contract, including known failures.

Natural campaign scores compare the footer and resolved IDs to the intended destination. Movement can legitimately stop early. Inspect the transcript and allowed previous location before classifying a blocked movement as a spatial failure. A deviation can cause a stationary reassessment turn. A repaired footer cannot add to raw first-shot accuracy. A rejected reply cannot add to committed accuracy. Read correction fault counts separately from natural counts and inspect both the classifier's proposal and durable map changes when checking duplicates.

The reference footer token counts use the repository tokenizer. Reported request usage comes from the provider. Missing or partial usage stays visible. Automated checks measure identity and observed state. Prose review is still required for semantic claims, including whether a formally valid room agrees with the scene.

## Baseline and focused fixes

The first deterministic baseline passed 4,894 of 6,260 checks. After the resolver fixes, 4,970 of the same 6,260 checks passed. The difference consists of 52 case normalization checks and 24 deepest-map checks where the outer gateway was omitted. The ordinary Jest regression also reproduces a separate catalogue-order bug where a similar path could win over the exact path.

The fixes in `dungeon-reality.js` give exact paths precedence, follow each provable parent-to-child transition using the canonical gateway on its host map, and retain an exact or uniquely normalized room. A similar room spelling still goes to correction. Permanent tests use the launched starter, exercise one and two missing gateways, and verify that catalogue order cannot override exact identity.

The punctuation controls started at 15 of 18 passing. A valid room name ending in a comma-separated phrase, slash-separated phrase or parenthetical qualifier triggered a spurious correction. The shared footer parser now retains balanced parenthetical qualifiers. Validation compares the complete suffix after the resolved map path against each room's name, preserving the original room spelling when it is exact. The same 18 controls now pass.

The similar-path case also reproduced two maps being marked current by Evolution after the shared picker had already selected the exact path. Evolution now uses that one scoped site identity for scheduling and the frozen room. Explicit Map Updater targets use the same identity to distinguish inspecting an ancestor from updating the party's actual map.

The first live baseline on Qwen4-35B-A3B-Unbound v2.0 committed six correct exterior turns with the correct incoming map contexts. The first Lorebook Agent retry blocked the seventh turn before entry. The dyno now waits for scheduled retries and records an explicit blocked turn when a barrier still prevents progress.

The correction suite recorded 28 live Narrator turns across the sparse and explicit settings. There were 2 successful live correction calls, 2 successful injected exact-name responses and 2 successful second-attempt recoveries. Both injected wrong-but-valid rooms committed and proceeded to the Map Updater. The other 20 fault trials exhausted the correction budget. These are controlled probe outcomes, so they cannot estimate the prevalence of naturally incorrect correction responses.

On the follow-up Cathedral entry, the scene established the party inside the Desecrated Nave. The raw and committed footer named Cathedral Approach and Desecrated Nave while omitting the dungeon title. The classifier identified the original dungeon, but stored placement stayed on the approach and gained a building representing the nave. The resolver now restores the omitted title when a named gateway and exact room identify a unique child map. A competing building or area on the host blocks the inference. With this fix the deterministic corpus passed 4,996 of 6,260 checks.

The two 12-turn follow-up baselines reproduced the failure on the sparse run. It repeated the shortened breadcrumb on the five subsequent turns, including stationary reassessments. The explicit run entered with the complete path and preserved it on subsequent stationary turns. Neither run commissioned a second map in this window. One failure across these two histories cannot isolate a settings effect.

After the fixes, both live missing-title probes committed the canonical nave and classified the movement as an update to the original dungeon. Both used zero correction calls and added zero maps. Both live missing-field probes retained a draft, committed no assistant message and ran no Map Updater pass. In two injected alias probes the classifier reused the original dungeon and no second cathedral was created. Server footer resolution still failed to locate the party in the nave in both alias probes.

The two live room correction calls in the fixed comparison received 407 and 468 provider-reported input tokens. Both passed the request-shape checks, used no tools, and returned the intended room on their first attempt.

The first fixed campaign committed the intended occupancy on all nine completed turns, including Cathedral entry and two stationary turns in the nave. The tenth turn paused for a combat batch before finalizing. That exposed a missing headless continuation in the harness, which now uses the server operation described above.

An offline relay reproduced a footerless reply committing while history placed the party inside a mapped dungeon. That reply now stays in the draft and no dependent agents run. A missing field gives the validator no evidence that the scene stayed in the previous map, so this path avoids guessing a room.

An omitted child title that leaves several maps equally possible now also retains the draft. That adds two passing matrix checks, for 4,998 of 6,260. The dyno records production inspection decisions and rejected correction attempts. This distinguishes a valid footer from an unrecognized site, an ordinary settlement area, open country and a campaign with mapping disabled.

Remaining gaps include unrecognized sites, malformed paths that still parse, semantic errors in valid room names, and complete long-run survival and duplicate-map rates. The campaign and correction cases exercise portions of these gaps. Their evidence does not establish a reliability target or a successful 100-turn soak.

| Priority | Observed failure | Disposition |
| --- | --- | --- |
| 1 | A valid room name contradicted stationary narration in both wrong-room correction probes. | The current validator checks identity and grammar. Semantic adjudication remains open. |
| 2 | A live entry footer omitted the hosted map title and left the party on the exterior map while the classifier selected the dungeon. | Unique gateway and room evidence now restores the title without a correction request. |
| 3 | Malformed breadcrumbs escaped validation in 1,262 of 2,116 corpus rows that called for a validation or repair decision. | The scope includes deliberately unrecognized or contradictory paths. A missing usable field after known room-scale occupancy fails closed. |
| 4 | Punctuation in three valid room names caused unnecessary correction. | All 18 canonical punctuation controls pass after the shared parser and suffix change. |
| 5 | A Lorebook Agent retry prevented queueing the next campaign turn. | The dyno preserves retry and barrier evidence. Delayed or exhausted downstream work still affects campaign survival. |

A shorter reference could let the model identify the occupied map and room while the server materializes the canonical breadcrumb from stored geography. This would require exposing references only for relevant known destinations and retaining a way to express legitimate new sites. The repeated omission on one campaign and the exact footer on the other establish a format failure worth comparing, but do not establish that references will solve semantic room mistakes. The existing named-gateway repair covers the narrower case without changing the model interface.
