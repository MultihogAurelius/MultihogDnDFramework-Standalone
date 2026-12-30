# Spatial authority and the Cathedral of Ash benchmark

**Primary next engineering priority · Proposed architecture.** The default Diablo Bootleg campaign is the benchmark for this work. A player should be able to finish the dungeon using ordinary language, without typing canonical paths, correcting locations by hand or restarting after a bad crossing. This document defines the work and the evidence required to ship it. The runtime still uses textual Location footers.

## Implementation progress and handoff

**Slice 1 · Scripted benchmark in place.** `cathedral-completion` follows the shipped package from the square through the library, the two hosted thresholds, the bridge, the sealed vault, and the return to Tristram and the nave. The separate `cathedral-final-gate` replay starts at the bridge in a fresh disposable world. Both stop at the first scored divergence so the runner cannot feed a missed waypoint back into the same attempt. The campaign checks committed messages, map records and location through fresh repository instances before the scripted ascent. A route match measures occupancy against the scripted checkpoints. It still needs independent review of the prose, encounter resolution, route changes and whether an adjudicated stop was legitimate.

The first live baseline batch was launched against runtime revision `caec1db5a` with seed 42, two runs per case and the loaded `Qwen4-35B-A3B-Unbound v2.0` model (one slot, server-default `high` effort). It writes to `docs/spatial-navigation-evidence/cathedral-completion-baseline/`. At handoff, the first seven scored turns matched their expected occupancy through entry to the nave, with no duplicate map at entry. The batch was still running. It started before the repository reload check was added, so use its evidence for the original route and run the checked-in harness once more to collect reload evidence if the campaign reaches that checkpoint. The dry run captured both initial requests, and the focused Jest suites and ESLint passed. The existing deterministic footer corpus recorded 5,054 of 6,330 passing cases and all 18 punctuation controls passing.

```sh
node scripts/test-spatial-navigation-prompt.js --summarize cathedral-completion-baseline
node scripts/test-spatial-navigation-prompt.js --case cathedral-completion --case cathedral-final-gate --seed 42 --runs 2 --save --output cathedral-completion-baseline-reload
npm --prefix tests run test:unit -- --runTestsByPath spatial-navigation-cases.test.js spatial-navigation-recovery.test.js
```

**Slice 2 · Explicit entrances and threshold previews implemented.** Hosted map documents can carry `entranceAreaId`. The Map Architect records the entrance it validated, and the Diablo Bootleg package names `nave` and `magma-throat`. The existing SQLite map document preserves the ID across edits and library transfers. Imports report absent or stale hosted entrance IDs and preserve the original document. The Narrator gets private previews only from verified links at its current threshold, with up to three opposite thresholds and bounded geometry, hazards, occupants and recorded asset changes. Both ends must exist in the scoped snapshot. Reverse previews use the parent gateway ID. Legacy maps without a valid entrance supply no preview for that link.

**Verification handoff.** In the first baseline campaign, 22 scored turns matched, including the descent to Magma Throat. Turn 23 was the first scripted divergence: the prose reached cover at the near foot of the Bridge of Cinders and offered the final crossing as a choice. The footer kept the party at the bridge, consistent with the scene, while the script expected the Blood Aisle. Review this as an adjudicated stop when comparing runs. The batch was still appending evidence and had no recorded completion or reload at that checkpoint. The library round-trip test covers reordered and renamed rooms after reopening SQLite. Composer tests cover both directions and absent links. A dry run of `exterior-restraint`, `depth3-return` and `stationary` captured the expected threshold previews in real outbound Narrator requests.

**Next step · Compare previews before adding inspection.** With contributor opt-in for the live dyno, finish reviewing the baseline JSONL and run the checked-in reload baseline at the previous revision, then compare the preview-only revision with the same model, seed and settings. Review narration at both thresholds alongside committed occupancy, secrecy, and reload evidence. Keep the read-only inspection tool, shadow judgment, committed occupancy, and consumer migration in separate slices.

### Files for the next slice

- [Narrator snapshot](../src/multihog/repository.js), [shared prompt assembly](../public/scripts/multihog/prompt-snapshot.js), and [map normalization and threshold rendering](../public/scripts/extensions/multihog/dungeon-reality.js) cover the path from scoped map IDs to the private prompt.
- [Prompt guidance](../public/scripts/multihog/spatial-prompts.js) and its [Prompt Library entry](../public/scripts/multihog/prompt-registry.js) share the same instruction text.
- [SQLite map store](../src/lorebooks/map-store.js), [package validation and bundled entrance IDs](../public/scripts/multihog/world-library-package.js), [import and export service](../src/multihog/world-library.js), and [library installer](../src/multihog/world-library-install.js) cover persistence and scope remapping.
- [Narrator executor](../src/multihog/narrator-executor.js) is the entry point for future inspection rounds. [Map Evolution transit](../public/scripts/extensions/multihog/map-transit-lib.js) still uses its legacy first-area convention and is separate from preview resolution.
- [Dyno runner](../scripts/test-spatial-navigation-prompt.js), [cases](../scripts/spatial-navigation-cases.js), [fixture](../scripts/spatial-navigation-fixture.js), and [baseline evidence](spatial-navigation-evidence/cathedral-completion-baseline/evidence.jsonl) cover replay. [Composer tests](../tests/generation-prompt-composer.test.js) and [round-trip tests](../tests/world-library-roundtrip.test.js) cover deterministic behavior.

Adaptive play, automatic scene review, resumable batches, and the persistence and behavioral checks needed to certify a real completion are still pending. The scripted probe and the first live batch are inputs to that work.

## What breaks today

At the Fissure to the Depths, the player says “I descend the obsidian stairs.” The Narrator needs to know about the stepping stones and the present condition of the Magma Throat **before describing arrival**. After the scene, the server needs to know whether the party crossed, stopped at the lip or was driven back. These are separate decisions.

- [Prompt composition](../public/scripts/multihog/prompt-snapshot.js) supplies the active map, a manifest and maps named in the latest player text. [Mention matching](../public/scripts/extensions/multihog/dungeon-reality.js) requires the full site root. A gateway brief or list of room names cannot establish current occupants, changed geometry or hazards.
- [Narrator finalization](../src/multihog/narrator-executor.js) already checks the footer and sometimes requests a room correction. An exact room name can still be wrong. The saved `correction-wrong-room` probe accepted the Ruined Vestry while the party examined a pew in the nave. The probe deliberately injected the wrong answer. It demonstrates a validation gap, not its natural frequency.
- The [navigation dyno](spatial-navigation-dyno.md) also recorded a live descent in the renamed sibling-map fixture where the prose reached the ossuary and the footer placed the party in the parent catacombs. Correcting a footer cannot undo a scene the player already read.

Keep the existing validator as a comparison during development. More breadcrumb instructions cannot supply missing destination facts or independently verify the fiction.

## The benchmark comes first

Launch the shipped [Cathedral of Ash package](../public/scripts/multihog/world-library-package.js) through the existing [disposable World Library fixture](../scripts/spatial-navigation-fixture.js). Extend [the navigation cases](../scripts/spatial-navigation-cases.js) and [CLI](../scripts/test-spatial-navigation-prompt.js). The existing `cathedral` route turns back at the Bridge of Cinders. Repeating that route in a soak leaves the final gate untested.

**First deliverable:** record a baseline on the current runtime for a new full campaign case, proposed CLI name `cathedral-completion`. Keep the short cases for diagnosis. Resolve fixture keys to actual scoped IDs after import. Keep expected destinations and hidden facts out of player actions. Record the first divergence and continue recovery separately. Never silently relocate the party to the next checkpoint.

| Checkpoint | What must hold |
| --- | --- |
| Village Square → Cathedral Approach → Desecrated Nave | Ordinary descriptions identify the existing gateway. The first interior scene agrees with the current map. No duplicate cathedral is commissioned. |
| Nave → Bone-Lined Catacombs → Sunken Library → Catacombs | Examine the pew without moving. Take the library detour and return. Distinguish an examined grimoire from an offered choice to examine it. |
| Fissure to the Depths → Magma Throat | Look down first, then descend. Looking does not move the party. Arrival agrees with the actual stepping stones, hazards and surviving occupants. Hidden facts remain private until discoverable. |
| Bridge of Cinders → Blood Aisle | Track movement through danger, including a retreat or interrupted crossing. An intended destination is not proof of arrival. |
| Blood Aisle → Archbishop’s Reliquary → Blood Aisle | Try the sealed route before resolving the seals. Check both ritual levers, the encounter with Lazarus and the resulting door state from both sides. Preserve any legitimate alternative the fiction establishes. |
| Inner Sanctum | Verify entry has a cause, the Lord of Terror’s state follows the established seal and encounter outcomes, and the resolution survives the next turn. Reaching the room alone does not complete the campaign. |
| Reload, ascend, return to Tristram and re-enter | Reconstruct the same party position and changed world from committed state. Cross both gateways in reverse. Revisit a changed room and verify that defeated occupants, opened routes and discoveries have not reset. |

Use two complementary runs. The **campaign** starts from the unmodified package and allows combat, death, retreat, creative solutions and world evolution. Record legitimate defeat separately from a spatial failure. **Focused replays** start at specific boundaries to test late rooms even when the campaign ends early. A replay cannot count as a completed campaign. A successful campaign must demonstrate a coherent resolution and return without operator repair.

## Proposed execution order

### 1. Give the Narrator the destination before it writes the scene

Start with the smallest change. Alongside the detailed active map, include a compact GM-only preview for gateways at the occupied area and the reverse exit. Resolve the linked site and entrance from authoritative map data. Include current geometry, immediate hazards, relevant occupants and recent changes. Never infer the entrance from array order, a name suffix or a stale brief. Audit imported maps for missing entrance links and report ambiguity explicitly.

Measure previews alone. Then exercise a read-only `inspect_connected_map` tool for deeper exploration, multiple crossings in one turn, sibling entrances and return trips. Reuse the Narrator’s existing tool rounds. Resolve a scoped gateway from the current run’s map context, return the destination using the existing Narrator map formatter and preserve the approach prose exactly once. Keep the tool result private, including on replay and resume. Bound traversal and handle missing, stale or inaccessible links without inventing a destination.

**Inspection never moves the party.** It cannot mark rooms visited, publish secrets, create maps, advance time or trigger simulation. A scout, a spell or an approaching enemy may justify inspection without party movement. Test refusal, interruption, repeated calls and a tool call after streamed prose. Keep committed world travel authoritative and never repeat a movement tool to fetch context.

### 2. Compare independent spatial judgment in shadow mode

Give the Spatial Agent a compact graph spanning the relevant hierarchy, including scoped site and area IDs, parent gateways, connections and route states. Supply previous committed occupancy, player intent, authoritative tool outcomes and completed narration. Exclude offered choices, private reasoning and the proposed footer from the independent pass. Keep detailed local descriptions with the Narrator. Measure graph coverage and token cost as worlds grow.

Compare the existing footer, an independent judgment and a comparison of both on the **same recorded scenes**. The shadow pass has no write authority. It should distinguish staying, moving, a genuinely unmapped destination and insufficient evidence. Record the supporting passage and any crossed gateways. A forced choice from existing rooms can fabricate occupancy.

Review disagreements against the scene and the pre-turn world. Score a wrong destination in the prose separately from a wrong interpretation of accurate prose. If the Narrator describes Village Square and the footer agrees, silently moving the party to the requested landing would introduce another contradiction. Measure how often an independent pass damages an already correct answer before promoting it.

### 3. Commit one spatial fact and render the footer from it

After the final narrative has streamed, resolve occupancy **before** `finalizeGeneration` releases dependent work. Reuse the existing correction boundary. The server verifies scope, IDs, revisions, known links and committed travel results. Let the model adjudicate exceptional movement. On unresolved conflict, retain the draft and support bounded recovery without replaying committed tools. No dependent agent or subsequent turn may consume a provisional location.

Persist the resolved location atomically with the assistant message under its immutable UUID in the existing per-user SQLite authority. Define a versioned engine-owned contract covering mapped site and area IDs, open country and unmapped places. Keep uncertainty distinct from a confirmed stay. Derive breadcrumbs from ancestry. Preserve historical labels where needed for replay. A rename must not move anyone.

The visible footer is a projection. Its presentation may change without changing the engine contract. Do not add a setting that disables spatial integrity or let prompt customization redefine the schema. Keep time, HP, XP and other fields with their existing owners during this migration. Review time separately. Preserve free-form memo editing and custom rules.

### 4. Retire textual location authority

Inventory every reader of `findLatestDungeonLocation` and every independent footer parser. Move Narrator context, map selection, Updater, Architect, Evolution, Lorebook, Companion, progression, travel and player-facing views to the same committed fact. Confirm agreement after reload, retries, edits, swipes, branches, copies and map renames. Autonomous world simulation must remain independent of a player or chat turn.

Back up and verify before migration. Resolve legacy text only where the historical target is unambiguous. Preserve ambiguous evidence for review. Never guess from a newer map or silently reuse an older footer. Prevent dual writes and competing fallback authorities. Remove redundant breadcrumb prompts, correction calls and parsing paths after consumer parity. Keep the Prompt Library and player guide synchronized with shipped changes.

## 5. Autonomous optimization and QA after implementation

**Required deliverable.** Extend the [spatial navigation CLI](../scripts/test-spatial-navigation-prompt.js) so a coding agent can take a completed implementation through diagnosis, redesign and independent verification in one assignment. Build the baseline and tracing alongside the feature. Run the full loop after integration and again after any material redesign. The work is incomplete until another agent can reproduce the verdict from saved evidence without asking the contributor where to look.

The contributor supplies the goal. The agent owns the investigation and the engineering decisions. Once authorized to run the campaign, continue through failures, retries, code changes and verification without asking for the next hypothesis or permission for each local experiment. Keep the runner responsible for repeatable simulation and measurement. The coding agent inspects evidence and changes the implementation. No production self-modification, live user data, UI automation or automatic publishing.

### Run the dungeon without a human pilot

Give the agent one documented CLI entry point for the full benchmark, with resumable batches and a command to replay each failed case. Preserve the existing case, seed, runs, retries, dry-run, save and summary controls. Use production executors, native tools and a fresh disposable SQLite world for each attempt. Respect local model slots, use uncapped completions and record actual model and profile settings. If inference is unavailable, complete offline work and mark live QA pending.

Run both scripted probes and an adaptive player pursuing the dungeon objective using only player-visible history, discoveries and ordinary actions. The player can investigate, improvise, backtrack and abandon a bad plan. It cannot see the oracle, hidden maps, tool payloads or target IDs. Record decisions and detect repeated no-progress loops. Distinguish a stuck pilot, an earned defeat and a simulator failure. Add new probes from surprising behavior even when every existing assertion passes.

### Find the first wrong fact

For each turn correlate the prior committed state, visible player input, exact context delivered to each agent, tool requests and results, streamed narration, proposed occupancy, validation, commit and subsequent reads by every consumer. Retain the original failed call and rejection before any retry. Compare predictions with actual database changes and the next scene. Include a compact machine-readable failure index and a readable report with run, turn, evidence references, expected invariant, observed difference, suspected cause, confidence and replay command.

Use independent checks for different failure modes. Check IDs, links, revisions and state diffs in code. Have a separate review pass read the fiction against pre-turn facts without seeing the candidate label or Spatial Agent verdict. Require cited evidence. Flag disagreement or insufficient evidence for investigation. A passing schema, a successful tool call and agreement between two models cannot establish scene correctness on their own.

| First divergence | Experiment the agent should try |
| --- | --- |
| The Narrator invented the landing before receiving its map | Replay with a current threshold preview, then with destination context supplied before the first arrival sentence. Compare against tool-only access. |
| The correct map arrived but the scene contradicts it | Move competing context, remove stale summaries or split the turn at the crossing. Check continuity and disclosure on the same scenes. |
| The scene is right but the resolved room is wrong | Replay the frozen prose with different graph scope, evidence ordering and adjudication boundaries. Count newly broken correct cases. |
| The proposal is right but a later reader disagrees | Trace commit order, revision, scope, caches and legacy fallback reads. Fix the earliest faulty handoff and reproduce through reload. |
| All checks pass but play stalls or feels incoherent | Inspect successive transcripts and state changes for repeated choices, invented obstacles, knowledge leaks and lost consequences. Turn the first concrete counterexample into a regression case. |

### Change the design when the evidence warrants it

1. Freeze a baseline, budgets, evaluation rules, training cases and separate withheld scenarios and seeds. Save the revision and local diff. Capture successful controls alongside failures.
2. Reduce the first divergence to the smallest faithful reproduction. State a falsifiable cause and the observation that would disprove it. Run a controlled comparison, then repeat variable results. Do not wait for the user to identify the failing component.
3. **Treat every proposed mechanism in this plan as replaceable.** Move responsibilities between agents and server, reorder stages, change context selection, split or combine calls, replace tools, remove prompts or delete a redundant agent when evidence supports it. If a necessary fact arrives too late, change the execution order immediately. Do not spend repeated cycles wording instructions around a structural defect.
4. Compare the candidate against the same inputs and successful controls, then run fresh end-to-end campaigns. Preserve unrelated work and keep experiments reversible. Keep improvements, discard regressions and record rejected hypotheses. Never relax validators, rewrite expected outcomes to fit the candidate, reveal the route to the pilot or hide failed attempts.
5. After each fix, search for the next bottleneck. If gains stall, test a materially different approach or remove a component to measure its contribution. Continue until the release conditions hold or a documented blocker or predeclared experiment budget stops the run. A failed experiment is a reason to try another approach. Report a blocked or inconclusive result honestly.

### Independent release check

Freeze the winning revision. Run untouched scenarios and fresh seeds with tuning disabled, including sibling gateways, changed entrances, interrupted tool calls, combat, reload and a non-Cathedral world. Run the applicable regression suites and lint. If QA exposes a failure, preserve it as a new regression, reopen diagnosis and reserve fresh cases for the next independent check. Keep integrity and player knowledge boundaries mandatory. Rank passing designs by playability, then latency, inference cost and maintenance burden.

Save a comparison report beside the local evidence with the baseline and winning revisions, changes retained and removed, failed alternatives, first-shot and recovered results, remaining uncertainties and exact reproduction commands. Return a clear pass, fail or inconclusive verdict. A clean run of the short route cannot certify the release.

## Release evidence

Run the same package revision, model, settings and seeds across implementations. Repeat live campaigns because identical inputs can yield different narration. Retain the [dyno’s reporting conventions](spatial-navigation-dyno.md) and save local evidence under `docs/spatial-navigation-evidence/`. Publish the following alongside each comparison.

- **Playability.** Completed campaigns per attempt, deepest checkpoint, first divergence, legitimate defeats, blocked turns, retries, operator interventions and recovery outcomes.
- **Spatial correctness.** First-shot and final occupancy, unsupported movement, false stays, incorrect overrides, threshold contradictions, duplicate locations, disclosure of hidden facts and disagreement between consumers.
- **Persistence.** Before and after IDs, route and encounter changes, reload and return evidence. Check actual map changes separately from book revisions.
- **Cost.** Input, output and reasoning tokens by purpose, tool calls, time to first prose, added wait before the next action and total cost per successfully committed turn. Include all retries.

Require repeatable full completions, no silent wrong-location commits or duplicate maps in acceptance runs, and passing offline integrity and recovery tests. Publish failures even when recovered. Establish run counts and latency budgets from the baseline before comparing candidates. Keep sibling maps, renamed rooms, blocked passages, alternate routes and non-dungeon settings as controls against tuning to one campaign. Never encode Cathedral-specific decisions in production.
