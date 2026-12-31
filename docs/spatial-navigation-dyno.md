# Spatial navigation dyno

Keep local run evidence under `docs/spatial-navigation-evidence/` (ignored by Git). Run names cited below are relative to that folder. The CLI creates a unique folder there by default. For named runs, use `--output .spatial-navigation-baseline` and later `--summarize .spatial-navigation-baseline`. Bare names resolve inside the evidence folder. Use an absolute path or a path with a directory component for a custom location.

## Architecture and failure inventory

World Library imports the shipped starter package and launches a chat scope. The location tree stores lore ancestry, while the map store keeps hosted map and gateway identities. The latter can insert an area into the map breadcrumb even when that area has no lore entry.

The generation coordinator freezes the queued configuration and runs the Narrator, then eligible downstream jobs. Prompt sources load the scoped maps and history. The Narrator prompt uses the latest footer to choose the active map and deliver private geography. The executor checks recognized room-scale footers before committing the stream draft. A recognized room can be retained during a gateway repair. An unresolved room goes through the constrained correction dispatch. Exhaustion retains the draft and blocks dependent jobs. A missing usable Location field after any mapped previous site, including a settlement, also retains the draft; open-country and unmatched previous locations keep their existing behavior.

The Map Updater selects the active site through server map context, resolves placement within its document, and classifies whether to update or commission a map. Its sibling check can challenge a proposed duplicate before the Architect persists a hosted map. Lorebook Agent context resolves the occupied lore chain, then selects from the active maps it can see. Map Evolution selects from the scoped maps and resolves its own frozen player bubble. The player-facing map uses the shared site and placement helpers with its own map input. These paths can disagree when maps are filtered by scope or activation, the latest footer has incomplete ancestry, the placement helper matches a trailing alias, or the party asset lags behind the footer.

The first baseline separates footer recognition from physical occupancy. Missing fields and unrecognized titles can evade room validation. A valid but wrong room can pass validation or correction. Older location fields can fill a missing latest footer. A parent map can resolve when a deeper map drops several ancestors. A false exterior or child-map association can then affect observations, lore routing and map creation. Correction exhaustion and classifier rejection are measured independently from movement and durable writes.

## Run the dyno

Use Node 24.19 or newer in the 24.x line. Run from the repository root.

```sh
node scripts/test-spatial-navigation-prompt.js --mode deterministic
node scripts/test-spatial-navigation-prompt.js --dry-run
node scripts/test-spatial-navigation-prompt.js --case cathedral --runs 3 --save
node scripts/test-spatial-navigation-prompt.js --case cathedral-completion --case cathedral-final-gate --runs 2 --save
node scripts/test-spatial-navigation-prompt.js --mode component --suite e --runs 2
node scripts/test-spatial-navigation-prompt.js --mode relay --runs 2
node scripts/test-spatial-navigation-prompt.js --case nested-interiors --runs 2
node scripts/test-spatial-navigation-prompt.js --case endurance
node scripts/test-spatial-navigation-prompt.js --case soak
```

`cathedral-completion` adds the sealed-vault route and return, including a repository reload check before ascent. `cathedral-final-gate` is a focused run from the bridge in a separate disposable world. Both stop on a scored divergence. See the [benchmark handoff](spatial-authority-and-dungeon-benchmark.md#implementation-progress-and-handoff) for the recorded baseline and the remaining acceptance checks.

The CLI discovers the loaded model and reported slot count at `http://127.0.0.1:8080/v1`. Override the endpoint with `--base-url` and choose a model with `--model`. Runs are sequential. The provider receives native tool schemas, the run seed and uncapped completion requests. `--seed` defaults to 42 and increments per run. Odd runs use the imported settings without writing the master flag. Even runs explicitly enable it. `--retries` bounds how often the harness waits for scheduled production retries and permits a separate explicit retry check after a failed correction. The production room corrector keeps its own two-attempt limit. `--turns` is an optional prefix limit for isolating a divergence.

`--reasoning-effort <level>` stores the effort in the base Narrator generation profile. Repeat `--agent-reasoning-effort <kind=level>` to create and bind independent profiles for specific agents, for example `--agent-reasoning-effort lorebook-agent=low --agent-reasoning-effort state-tracker=low`. All eight agent kinds are bound explicitly; unspecified kinds share the base config, so omitting the global flag keeps them on the endpoint's default effort and a Narrator-only arm cannot silently change fallback agents. This exercises the same immutable `agentProfileIds` path as production rather than rewriting outbound requests in the probe. Each dispatch owns its fetch closure so overlapping agents cannot cross-attribute evidence. Provider rows retain the selected profile ID, configured effort, and compact actual wire effort/budget even without `--save`; the report separates each purpose by actual wire effort and shows finite latency/token sample counts. Dry runs stop at the Narrator request; use a live `--save` probe to verify downstream agents' complete outbound bodies.

The dyno also seeds the real server RNG queue through the repository's prompt-composition test hooks. A SHA-256/LCG random stream is selected per `<campaign-seed>:<turn-index>`, and a fixed prompt clock advances five minutes per turn; both values are recorded in the evidence. This is separate from the provider's own `seed` field. Same-seed dry runs in `.spatial-navigation-rng-seeded-dry-a` and `-b` produced byte-identical complete Narrator requests, including dice and `turn_id` (SHA-256 `e9939efeb006d9814228a8cd68877437496443b5119f47eee54166153abf3c8d`). Older evidence created before this hook was configuration-matched but not RNG-matched, so it cannot support a strict determinism claim. The integration regression is in `tests/prompt-release.test.js`; production composition is unchanged when the hooks are absent.

The dyno imports and launches a world in a fresh temporary database per run. The Cathedral scenarios use the shipped package. The renamed interior world uses the same three-level geometry with a separate sibling archive that shares an entrance room name. The initial assistant message places the party on a known map area, then every subsequent turn uses the persisted chat and world state. The clean and contaminated cases use identical player actions. Correction cases replace the last Location field of a genuine tool-free Narrator completion before handing it to the real validator. When a completion ends with a tool call, the production tool pipeline continues and the probe checks the next Narrator round for an eligible footer.

At a pending combat batch, the harness submits the production continuation operation using the current draft counter and chat revision. This consumes the server pause without a UI session. Other client tool waits remain visible as an unresolved continuation.

The CLI appends provider calls and committed turns to `evidence.jsonl` and writes `report.md` on normal completion or a caught failure. By default the output directory is ignored by Git. `--output` chooses an unused directory for reproducible comparisons. Use `--summarize <directory>` to regenerate the Markdown from an interrupted run. Use `--save` to retain outbound message and tool payloads during live runs. Dry runs capture the outbound Narrator body. In correction cases, they feed a fixed reply through production validation so the outbound correction body is captured too. `--cot` records the size of streamed reasoning and provider-reported reasoning token counts when available.

Recovery evidence distinguishes provider passes from final job outcomes. Each row can retain scenario, run, turn, run/job/pass IDs, site and pass mode, profile ID, configured effort and actual wire effort. Correction and tool-error detection inspect only the latest outbound message; pass-mode detection uses user messages rather than system-prompt mentions. Reports separate first-shot success, correction recovery, scheduled retries and normal tool rounds. They also separate actual map-document modifications from book-revision-only rows and record hosted-identity changes. Before/after Lorebook snapshots capture real repository content and fields, with additions, modifications and removals; older evidence without snapshots reports `unrecorded`, not zero. These measurements do not treat `ok:true, changed:false` restraint as a failure, or a final successful job as proof that its first pass was valid.

## Spectator Pilot decisions

Use [the existing runner](../scripts/test-spatial-navigation-prompt.js) with `--pilot --pilot-preset roleplay` or `competitive` to queue a real Spectator utility decision. Without a preset, the original adaptive benchmark still uses its own action-only instructions. Each run starts in an isolated campaign. The preset path uses the stored player, memo, visible map and history. An explicit `--pilot-objective` is a private order in Roleplay and a victory condition in Competitive.

```sh
node scripts/test-spatial-navigation-prompt.js --case cathedral --pilot --pilot-preset roleplay --pilot-character mason --pilot-only --seed 91 --runs 2 --save
node scripts/test-spatial-navigation-prompt.js --case cathedral --pilot --pilot-preset competitive --pilot-character scout --pilot-only --pilot-objective "Rescue the child without losing HP." --seed 91 --runs 2 --save
node scripts/test-spatial-navigation-prompt.js --case cathedral --pilot --pilot-preset roleplay --pilot-character cutpurse --pilot-max-turns 4 --save
```

With `--pilot-only`, the opening scene includes a child under a damaged arch, tracks and a private marker. The run stops after the utility decision, before chat submission. Compare the mason and cutpurse at the same seed. For the injured scout, change only the goal and compare rescue, pursuit and avoiding combat. Inspect the thought and action for character voice, relevant tradeoffs and invented clues. A successful parse alone says nothing about these. Available `--pilot-character` presets: `scout`, `mason`, `cutpurse`, `noble`, `priest`, `coward`, `romantic`, `t800`.

Omit `--pilot-only` for the campaign. Each turn goes through the production commit and Narrator barrier. The runner checks the stored action and thought against the utility output. Inspect `pilot-action` and `pilot-commit` rows in `evidence.jsonl` and the totals in `report.md`. Recall checks delivery of the preceding aside. A verbatim Narrator match is a review flag, since dialogue might independently repeat a phrase. The Pilot has one production attempt. Narrator retries remain separate. Use `--dry-run` to capture the request without local inference.

## Interpret the results

The oracle derives ancestry, mapped gateway names, room IDs and connections from the package before launch. The production resolver supplies the observed IDs. The corpus separately checks exact canonical strings, same-room restoration, corrections required, settings bypasses and known semantic controls. Its rows include deliberate unsupported input, so overall pass rate measures agreement with the stated contract, including known failures.

Natural campaign scores compare the footer and resolved IDs to the intended destination. Movement can legitimately stop early. Inspect the transcript and allowed previous location before classifying a blocked movement as a spatial failure. A deviation can cause a stationary reassessment turn. A repaired footer cannot add to raw first-shot accuracy. A rejected reply cannot add to committed accuracy. Read correction fault counts separately from natural counts and inspect both the classifier's proposal and durable map changes when checking duplicates.

The reference footer token counts use the repository tokenizer. Reported request usage comes from the provider. Missing or partial usage stays visible. Automated checks measure identity and observed state. Prose review is still required for semantic claims, including whether a formally valid room agrees with the scene.

## Seeded repeats and provider variability

The seeded explicit-high sibling pair in `.spatial-navigation-matrix-seeded-explicit-high-sibling-seed42-a` and `-b` began with byte-identical complete turn-1 Narrator requests (SHA-256 `3d1cd72a7835e6614635a96dbd6c01052db7c9cabcf5ebf44902ac1de22c390e`). Their raw Narrator texts nevertheless differed from character zero. A direct probe in `.spatial-navigation-provider-repeat-1` sent that exact body to the endpoint twice sequentially with no output cap and also received different text and reasoning usage; the second call reported 11,052 cached prompt tokens versus zero on the first. Provider seed and identical input therefore do not establish exact output determinism, and cache state is another variable to tolerate.

| Measure | Seeded A | Seeded B |
| --- | ---: | ---: |
| Raw canonical footers | 3/5 | 5/5 |
| Final canonical footers | 5/5 | 5/5 |
| Raw intended occupancy | 5/5 | 5/5 |
| Final intended occupancy | 5/5 | 5/5 |
| Provider calls | 34 | 38 |
| Completion / reasoning tokens | 22,490 / 15,664 | 26,310 / 18,988 |
| Scheduled retries | 0 | 1 Lorebook |
| Map Evolution changed turns | 2 | 3 |
| Added lore records | 2 | 0 |

Both campaigns completed all five turns with correct final occupancy and canonical footers, but raw punctuation, narration, agent paths, retries, cost, and world writes varied. Treat reliability as repeated distributions with first-shot and recovery reported separately, not as identical transcripts. Older unseeded evidence is configuration-matched only.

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

An offline relay reproduced a footerless reply committing while history placed the party inside a mapped dungeon. That reply now stays in the draft and no dependent agents run. A missing field gives the validator no evidence that the scene stayed in the previous map, so this path avoids guessing a room. Live settlement evidence then showed the same commit path after a mapped SETTLEMENT. The no-field guard now fails closed after any mapped previous site rather than only DUNGEON/INTERIOR; it does not append the previous footer or infer movement. The parameterized integration regression in `post-turn-map-agent.test.js` failed for SETTLEMENT before the change and now passes for DUNGEON, INTERIOR, and SETTLEMENT with no assistant commit, no dependent provider calls, and unchanged map documents, lore content, and tracker value. Open-country and unmatched previous locations are unchanged.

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

## Post-action footer reminder

The mapped-site manifest and `DUNGEON_REALITY` block retain their existing guidance. A frozen `map-footer-reminder` contribution repeats the same breadcrumb rule immediately after `CURRENT USER INPUT` on active room-scale turns and when the current footer ends at a mapped child's complete host-and-gateway path under the matcher’s normalized equality. It supplies the canonical comma-separated path and eligible mapped area names beside the action. Open-country and ambiguous active footers receive no reminder. Entry paths require a canonical `host :: area :: child` identity; exact siblings sharing a real gateway remain separate conditional lines rather than asserting a destination. Legacy entry leaves without that provable identity are excluded, while legacy active leaves retain their current host breadcrumb.

A live breadcrumb is reused only when every canonical segment matches the footer segment-for-segment. Partial, fuzzy, case, or punctuation-drifted matches fall back to the stored canonical path, preventing the reminder from feeding drift into later turns. Explicit Narrator instructions use `instruction → map reminder → established output footer`, and whitespace-only instructions count as absent. No reminder is added elsewhere, and the validator is unchanged. The shared sentence also backs the read-only `readonly.mappedFooterGuidance` Prompt Library contract; no editable duplicate or new setting was added.

A fresh dry baseline at revision `98eceb640` showed that `Desecrated Nave` was already present twice in the pre-entry request, but its first occurrence was 13,885 characters before the action; the stationary capture put the first occurrence 19,941 characters before the action. This supported a salience/placement failure rather than literal absence. The after-change captures in `.spatial-navigation-footer-after-dry` contain the guidance twice, place the reminder immediately after the action, and put the full path and room list beside it. The before/after requests are retained in `.spatial-navigation-footer-before-dry` and `.spatial-navigation-footer-after-dry` for direct comparison.

The 24-turn Cathedral comparison in `.spatial-navigation-footer-doubled-cathedral` then passed 24/24 raw canonical footers and 24/24 raw intended occupancy, with 24/24 final canonical footers and occupancy, zero correction calls, zero unexpected maps, and zero stationary drift across 18 stationary turns. Both 12-turn settings campaigns completed without a measured navigation failure; the earlier comparison in `.spatial-navigation-live-followup` was 18/24 raw canonical and 23/24 raw occupancy. This run loaded the version before the final edge hardening, although the final dry requests for ordinary entry and stationary cases were verified identical. It is a focused comparison, not a long-run reliability claim.

Navigation scores above are first-shot Narrator results, not downstream agent reliability. Map Updater recorded 34 update calls across the 24 turns and recovered from internal correction failures; Lorebook Agent had five scheduled retries. All final jobs succeeded and no turn was blocked. These downstream counts remain separate from the footer accuracy evidence.

## Hosted-map identity preservation

The renamed-subdungeon relay exposed a storage failure independent of footer salience. Imported hosted maps can expose a derived `document.hostSite` with `hostBrief: null`. Transaction normalization retains `hostSite` only when both host fields are nonempty. If the following `setMap` omits relational hosting after that normalization, `writeStoredMap` clears `host_entry_id` and `host_area_id`; derived breadcrumbs then lose gateway ancestry on the child and its descendants.

Two production writers reproduced the loss. In `.spatial-navigation-footer-canonical-subdungeons`, the turn-2 Map Updater changed `LOC:3` from `LOC:2 / cathedral-steps` to null hosting. In the diagnostic `.spatial-navigation-hosting-fixed-subdungeons-1`, turn 5 first produced the complete canonical footer and correct raw occupancy, then Map Evolution cleared the same hosting and final resolution fell back to `LOC:3 / hell-stair`. That stopped diagnostic run predates the Map Evolution fix and is not final reliability evidence.

`prepareDungeonMapTransaction` now carries the freshly read hosting IDs on its prepared `setMap`, and Map Evolution's reconstructed `buildLoreWrite` emits the hosting IDs already present on its mapped-site records. The regressions `occupancy updates preserve hosted identity when the stored host brief is null` and `Map Evolution preserves null-brief hosting through its reconstructed setMap write` both failed with the exact identity loss before their fixes and now verify the child, grandchild, parent links, canonical paths and intended area edit. The related nine Jest suites pass 231/231. Neither change relaxes footer validation or permits a model-directed hosting change.

## Map Updater room and asset contract

The same diagnostic turn exposed a separate downstream modeling failure. The first Map Updater attempt used `SET_ASSET` with room IDs and received `ASSET_NOT_FOUND`. Its correction switched to `SET_AREA` but used `SUSPECTED` for two rooms; an offline replay of that exact output reproduced `INVALID_ENUM` because area knowledge allows only `UNREVEALED`, `DISCOVERED` and `VISITED`.

The default occupancy prompt now states that rooms are areas rather than assets, requires `SET_AREA` with the exact `area_id`, defines `DISCOVERED` as seen or reliably reported but not entered and `VISITED` as entered, and reserves `SUSPECTED` and `KNOWN` for asset knowledge. The Prompt Library's `maps.updater` entry reads this same default through settings, so there is no duplicated prompt text. Its regression failed before the sentence was added; the focused Map Updater, Map Evolution and Prompt Library Vitest run now passes 97/97. Production validation is unchanged.

### Operation, time, and correction contracts

A seeded repeat then exposed three distinct Updater contract failures. `ADD_AREA.connections` could contain objects that stringified as `[object Object]`, while non-array and blank values could reach semantic validation with misleading errors. A rejected operation's `detail` was removed by correction, but the normal correction excerpt could omit the complete rejected JSON. The same repeat also gave the Updater `08:10 AM, Day 1` although the latest narrative and State Tracker time was `08:15 AM, Day 1`.

The normal and direct prompts now share one operation contract. `ADD_AREA` accepts `name`, `knowledge`, `geometry` as a string array, and `connections` as a string array of exact existing area IDs; common evidence, observed, cause, actor and thread-status fields remain allowed. The extension generates the area ID. Model output must not supply `id`, `kind`, `detail` or connection objects. Valid connections create reciprocal `OPEN` routes with empty detail. A flat `SET_CONNECTION` with required `from`, `to`, `state` and `cause` handles non-OPEN state or detail. The strict schema describes the same shapes. Preflight rejects non-array, non-string and blank connection entries at their exact operation path before ID allocation or area insertion, preserving the original `received` value. Valid string-array reciprocal-route behavior remains covered by a positive control.

When correction feedback exceeds 1,000 characters and names `map.operations[n]` errors, the server appends complete JSON for only those rejected operations under `COMPLETE REJECTED OPERATIONS (untruncated)`. This applies to normal and direct prompts. The one-correction limit and atomic rollback are unchanged. `currentTimeFrom` now selects the last recognized narrative timestamp and retains the memo fallback, so an earlier time elsewhere in the recent story cannot override the latest scene time.

The new controls failed before implementation: object entries produced unhelpful `AREA_NOT_FOUND`, invalid container shapes could be accepted, prompt/schema checks failed, and the complete-rejected-operations heading was absent. After the fix, the focused extension run passed 147/147 across Map Updater, dungeon reality and Prompt Library; the focused correction Jest test passed; and the combined State Tracker/Map Updater Jest run passed 105/105. Production ESLint is clean on the changed executor and prompt modules. These tests establish contract handling, not semantic occupancy coherence or live first-shot reliability.

### Quiet no-op tracking

An exact `NO_CHANGES_DETECTED` sentinel is a successful no-op, not malformed tracker output. The browser memo processor suppresses the no-TAG warning only when the entire trimmed response matches that sentinel; other untagged output still warns. The server executor also preserves the sentinel through coordinator merging instead of replacing it with an empty string before parsing. The coordinator regression failed before that second fix with an empty warning argument and now passes. Blank or deliberately malformed negative-path output still warns. The focused memo/policy run passed 20/20, and the combined State Tracker/Map Updater server run passed 105/105.

## Hosted gateway integrity

A fresh post-contract repeat exposed a cross-map cascade that schema-valid Updater output did not catch. The Updater copied the direct host landing into the child Archives as `Pilgrims' Landing`; the next exit narration then retained the Archives path and appended that alias as a child room. The intended destination was the host's `cathedral-steps` gateway. This is a hosting and footer-identity failure, not evidence that a broader alias matcher is safe.

The gateway controls are deliberately narrow:

- `dungeonLabelConflictMatch` recognizes only the complete direct-gateway label through segment-aware identity comparison. It is a conflict predicate, never an alias-acceptance rule; arbitrary suffixes and extensions do not collide.
- Automatic Map Updater passes opt into `protectHostGateway`. A conflicting `ADD_AREA` is rejected as `HOST_GATEWAY_AREA_CONFLICT` at `map.operations[n].name` before any map mutation. Shared Evolution, evolution-sandbox, and authoritative manual callers retain the default `false`, so their write authority is unchanged. Existing same-map catch-up remains allowed.
- Operation-ID idempotency is checked before the new guard. Replaying a legacy committed gateway copy with protection disabled still returns `alreadyApplied`; a new conflicting operation is rejected. The guard does not retroactively rewrite existing maps.
- Narrator prompt projections filter only verified direct-host gateway collisions from mapped-site summaries. This keeps an exact duplicate out of later reminders and manifests without silently cleaning the underlying map.
- A hosted footer reminder now supplies the canonical host exit path and says to end there, drop the child title, and never append the gateway as a child room. Standalone maps receive no exit line.
- A footer whose entire child suffix collides with its canonical direct gateway receives `host-gateway-conflict`. The Narrator executor explicitly fails closed with `NARRATOR_LOCATION_INVALID`, retains the draft, and blocks dependent provider calls rather than treating it as accepted no-repair output.
- Normal and correction Updater prompts share `MAP_UPDATER_STORY_SCOPE`: direct-host, gateway, exterior, and pre-entry geometry belongs to the host, while earlier story may still establish catch-up facts inside the same child map.

The original experiment also blocked shortened English names. The current guard requires the full gateway label because a shorter name may belong to a real interior room. The Updater receives its story rules once beside recent history, including on correction. The option scanner now collects labels while validating nesting in a single traversal after private payload removal.

Historical results before this simplification follow. Failing-first controls reproduced the exact and alias gateway writes, the accepted conflicting footer, the missing exit reminder, and the missing story-scope rule before implementation. Afterward, the focused world-library controls passed 3/3; automatic Updater integration rejected a mixed transaction and correction committed only its valid room update; the real coordinator retained the draft with exactly one Narrator request and no dependent dispatch; and replay/standalone controls passed. The affected Jest run passed 117/117 across six suites, and the affected Vitest run passed 173/173 across five files. The fresh deterministic corpus passed **5,068/6,330** contract cases and **18/18** punctuation controls, with **1,262/2,116** false accepts and **0/208** false rejects or unnecessary repairs. All 70 newly added gateway cases pass; the previous numerator is unchanged. These are contract results, not proof of live semantic coherence or near-deterministic navigation.

### Fresh post-gateway seeded A/B

Two fresh six-turn `sibling-identities` campaigns used seed 42 and explicit `high` effort on the Narrator and all eight agents, sequentially:

| Metric | A | B |
| --- | ---: | ---: |
| Raw canonical footer | 5/6 | 4/6 |
| Final canonical footer | 6/6 | 5/6 |
| Raw / final intended occupancy | 6/6 / 6/6 | 5/6 / 5/6 |
| Final occupancy on planned actions | 6/6 | 1/2 |
| Reassessment / `return-to-waypoint` turns | 0 | 4 |
| Actual map-document modifications | 9 across 5 turns | 7 across 5 turns |
| Book-revision-only rows | 11 | 17 |
| Hosted identity changes / unexpected maps | 0 / 0 | 0 / 0 |
| Scheduled retries | 0 | 2, both recovered |
| Provider calls | 43 | 47 |
| Completion / reasoning tokens | 27,462 / 18,705 | 37,690 / 28,957 |
| Mean provider latency | 4,265.0 ms | 4,922.9 ms |

Evidence: `.spatial-navigation-post-gateway-guard-seeded-high-sibling-seed42-a` and `-b`. Their turn-1 Narrator requests were byte-identical (SHA-256 `247f38027406b643a95db083717edf2b04201eb38198eec1348137b027a37f21`, seed 42, `high`, no output cap), but responses differed. A used a straight apostrophe and received deterministic canonical repair without another model call; B chose Village Square and then spent four turns recovering. Neither campaign created a child gateway alias or changed hosting identity.

The new live guard was **not** exercised: neither evidence file contains `HOST_GATEWAY_AREA_CONFLICT` or `host-gateway-conflict`. A's two Updater corrections were the existing `RUNTIME_OWNED_GATEWAY` and `UNKNOWN_FIELD` contracts. B recovered two scheduled Lorebook retries and two in-pass Evolution corrections. Therefore these runs do not prove that the new gateway write guard caused the improvement, and identical requests still do not produce identical provider output.

### Evolution thread and recovery contracts

A reproduced Evolution pass initially used `SET_ASSET` with room ID `nave`, received `ASSET_NOT_FOUND`, then made one correction call containing `ResolveClash({"clashes":[]})`. The authoritative server returned the 1–6 batch error; the next inner round returned `SET_AREA nave` with `geometry_append:[]` plus `ADD_ASSET` for Custodian Aldric and committed atomically with job `attempts:1`.

Three small gaps are now closed without changing that executor loop:

- `formatEvolutionThreadLine` renders both operation and subject, such as `OPEN SET_AREA nave`, while preserving legacy subject-only rows and compressed digests. Narrator, memory, and compression assertions were updated deliberately, including negative controls.
- The default Evolution prompt now includes a real `SET_AREA ... geometry_append:[]` area-closure example beside the asset-closure example. The Prompt Library reads this same default through settings.
- `RESOLVE_CLASH_TOOL` now advertises `minItems:1` and `maxItems:MAX_CLASH_BATCH_SIZE`; authoritative server rejection remains unchanged and has explicit empty/oversized controls.

The new formatter, prompt-example, and schema tests failed before the fixes with the exact missing behavior. The exact three-dispatch regression passed before and after, proving one outer correction, one tool error, unchanged map/component snapshots through rejection, no second correction or scheduled retry, unchanged nave geometry, one Custodian Aldric, one operation-ID record, and `nextAttemptAt:null`. Focused Evolution/clash Vitest passed 68/68; the broader Evolution/clash/en-route/dungeon-reality/Prompt Library run passed 200/200; manual Evolution and transit Jest passed 51/51. `manual-evolution.test.js` lint is back to HEAD's existing 18 errors and 25 warnings after moving one earlier added assertion out of a conditional; no unrelated debt was cleaned.

### Offered options are not completed evidence

Raw Narrator replies contain `<choices><button>…` blocks, but the shared agent-history cleaner reduced them to anonymous numbered prose. A reproduced Updater pass treated the unselected “Ring the old pilgrim bell” option as a CONFIRMED, KNOWN, observed asset with an open thread. Fresh semantic review then proved that Lorebook Agent also converted offered options into durable LOC and EVENT records, so the opt-in covers Map Updater, Map Evolution, and automatic/aftermath/manual-direct/full-audit Lorebook history. Scene Archive and the shared default cleaner remain unchanged:

- Neutral `OFFERED OPTION TEXT` / `END OFFERED OPTION TEXT` boundaries avoid falsely calling historically selected options “unchosen”; a later explicit Narrator outcome controls. A separate opt-in scanner handles complete, escaped, bare-button, and nested CYOA-div offers, quoted `>`, exact class tokens, and encoded angle-bracket literals. Any unbalanced, crossed, or ambiguous option-like markup fails closed and withholds the opted-in message; balanced ordinary `<div>` narrative and encoded literals inside balanced option labels remain supported. Legacy `stripCyoaChoiceBlocks` regexes and Present Now stripping are untouched.
- `formatAgentChatLogFromIndex` detects tool payloads before marking and drops them for opted-in callers at both full-history settings; default output is pinned byte-for-byte. Only non-user messages are option-marked. New and legacy source sentinel lines are neutralized case-insensitively with a visible `[source literal]` prefix in every opted-in path, and a message beginning with options puts the trusted header on its own line.
- The strict shared `OFFERED_OPTIONS_EVIDENCE_RULE` has no blanket exemptions: chat-history options, intents, attempts, and conditional plans cannot alone justify `ADD_ASSET`, `KNOWN`, `observed:true`, a thread, or new/updated lore, EVENT, or QUEST records. Story-derived updates require explicit play and a Narrator-established outcome; completed earlier facts remain valid for catch-up.
- Map-specific authority is narrow. Updater’s pre-narration bundle permits only its target’s hidden `UNREVEALED` contents, never `KNOWN`, `observed:true`, a chronicle, EVENT, or QUEST outcome. Direct Updater/Evolution instructions authorize only their actual top-level request. Evolution’s rule is beside RECENT STORY, not in `EVOLUTION_AUTHORITY_CONTRACT`; independent simulation is limited to `EVOLVED` causes from map, time, and established state, never an offered option or player intent as cause or player knowledge.
- Lorebook’s first-party contract explicitly takes precedence over spatial, template, and category instructions, and the evidence rule overrides spatial gap-filling/world-building. FILL_BUILDING alone opts into hydrated hidden/summary filtering and per-message marking; oversized marked entries are omitted atomically rather than sliced through a boundary, and truncation counts eligible messages only. Other hydration callers retain legacy behavior.

The final adversarial regression set failed 12 of 84 tests before implementation and passes 84/84 afterward. Five real executor Jest suites pass 228/228, and the broader extension run passes 277/277 across 10 files. ESLint comparison against HEAD shows zero new errors or warnings in all 14 changed files. The fresh deterministic corpus remains 5,068/6,330 with 18/18 punctuation controls, 1,262/2,116 false accepts, and 0/208 false rejects or unnecessary repairs. These results establish evidence labeling and regression behavior, not durable-record restraint in live output. Fresh semantic campaigns must still cover automatic, manual direct, full audit, and aftermath with spatial instructions enabled, plus positive controls for an independently Narrator-established outcome and a specifically authorized direct instruction.

### Fresh semantic findings still open

An independent semantic review of both post-gateway campaigns confirmed the navigation counts but found contract-clean writes that were not supported by play. These are separate open work items, not effects attributed to the option marker without a fresh live run:

- Several automatic Updater operations omitted `observed` and/or `thread_status`, including a `SET_AREA` omission; later Evolution requests inherited them as open threads. Scope review is complete: an opt-in, replay-aware Updater policy will cover all eight observation-eligible operation types, with independent thread-status requirements where automatic Updater threads are produced. Direct/inspector exclusions, hidden catch-up, legacy replay, and Evolution defaults must remain valid; implementation is pending.
- Option-derived details reached Lorebook interiors and an EVENT as well as map geometry, which is why the marker was expanded to Lorebook history. Live obedience and publication rules still need measurement. New `hasMap:false` identities duplicated existing mapped areas, and hidden or unvisited facts reached public Overviews.
- Evolution rewrote an already observed lamp and dry well's cause/time, backdated a custodian against established prose, and diverged from later Anselm narration. These require window, provenance, and reconciliation work; legitimate autonomous developments are not blanket-invalid.
- One automatic Evolution `ADD_ASSET` placed a child side door using exterior host geometry and party entry/exit as its cause. The Updater-only `ADD_AREA` gateway guard does not cover this path; any asset-scope guard needs its own review and must preserve manual/shared Evolution authority.
- A choir-rail stair was assigned to `catacombs` while prose and Lorebook placed the destination beneath the choir rail. The intended chain is `nave -> catacombs -> hell-stair -> LOC:4`; cross-map route coherence remains under investigation.

### Sanity pass on the local model

Run the CLI with `--case cathedral --turns 2 --save` to repeat the stationary opening. In `sanity-before` and `sanity-after`, both first replies and both follow-ups kept the party in Village Square without footer corrections. Both runs recovered one scheduled Lorebook retry. The earlier run rejected an array in Strengths and the later run rejected a non-string tier. The Updater received the scope rule twice before and once after. Its request text measured 6,787 and 6,660 reference tokens before, then 6,583 and 6,449 after. Narrative and world writes differed, so the counts do not isolate the effect of removing the duplicate.

The later run carried Cain into the second turn but emitted literal status placeholders and added a Cathedral lore location beneath a mapped cathedral. Check that location for duplication before drawing conclusions about durable lore accuracy. Neither run exercised hosted exits. Use the world-library boundary and post-turn map agent tests for the full-label conflict and distinct shorter-name controls.
