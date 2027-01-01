# Visual simulation history and map replay

## Current status and next step

**Stage 5 engineering work and live CLI dyno verification are complete.** Persistence and the [5k/10k/20k budget comparison](#empirical-comparison-results) landed through `ea17504d8`; [quiet-tick restraint](#quiet-tick-restraint) landed in `3d7942a94` and passed live dyno verification after tightening the `places[].sources` citation instruction and actionable rejection feedback.

**Agent handoff — what to do next.** Do not jump into Stage 6 without confirming the Stage 5 contributor review gate first (unless the contributor explicitly instructs you to proceed to Stage 6). Only the [contributor play checks](#contributor-checks-still-open) remain open before Stage 6:

1. **Recommended:** Complete the [contributor play checks](#contributor-checks-still-open) to confirm replay readability and quiet-tick behavior in a real session, then proceed to Stage 6.
2. **If waiving or deferring Stage 5 play checks:** Proceed directly to **[Stage 6: Paint the World Map during ordinary play](#6-paint-the-world-map-during-ordinary-play)**.

Fixed constraints that remain in force: keep **20,000 input tokens** as the default and hard ceiling, leave context packing unchanged unless a concrete failure at 20k warrants reopening it, and keep Chronicle/visualization strictly isolated from World Evolution and the Narrator. No model lookup tools, new settings, or changes to World Evolution are needed for Stage 5.

### Progress on this branch

| Status | Scope | What works or remains |
| --- | --- | --- |
| Implemented · Stages 1–3 | Author Chronicle, evidence and entity history | Both simulators retain bounded activity per committed job. Authors can inspect recorded facts and follow several entities across retained ticks. |
| Implemented · Stage 4 | Full-map replay | Journeys, local events without travel, timeline stops and synchronized captions work in both panels. Independent replay can follow new ticks. |
| Implemented · Stage 5 | Visualization Agent | One request can produce location prose and captions. Automatic writing is opt-in while the panel is open. The server supplies budgeted historical context. |
| Implemented · Stage 5 | [Persistent Chronicles and historical context](#persistent-chronicles-and-historical-context) | Accounts persist in SQLite and reopen without inference; the server resolves authoritative evidence and budgets historical context up to 20,000 input tokens (`ea17504d8`). |
| Completed · Stage 5 | [Empirical comparison at 5k, 10k and 20k](#empirical-comparison-at-5k-10k-and-20k) | Paired 3-rep live dyno and exit checks passed via `scripts/test-chronicle-budgets.js`. Recommended default and ceiling remain **20,000 tokens**. |
| Implemented · Stage 5 | [Quiet-tick restraint](#quiet-tick-restraint) | Shipped and verified offline (`3d7942a94`) plus live focused dyno rerun (`Qwen4-35B-A3B-Unbound v2.0`). Explicit validated `routineSources` omit redundant map cues while preserving Chronicle prose, **Recorded events**, **Entity history**, and factual fallback for uninterpreted/legacy/invalid references. Only the contributor play checks remain open. |
| Deferred | Additional author features | Longer indexed histories, richer clash evidence and battle cards, linked historical site inspection and unattended writing. |
| **Next · Stage 6** | [Ordinary gameplay](#6-paint-the-world-map-during-ordinary-play) | Character-knowledge filtering and opt-in map activity during play remain unimplemented. Gated on Stage 5 contributor review. |

### Next engineering tasks

#### Stage 5 handoff gate

- **Focused live CLI dyno (completed):** `node scripts/test-chronicle-budgets.js --case quiet_tick_no_cue,salt_port_strike --reps 3 --retries 1` was run against `Qwen4-35B-A3B-Unbound v2.0` (`slots: 1`, `n_ctx: 65536`, server-default sampling, no output cap). See [Quiet-tick restraint](#quiet-tick-restraint) below for both the initial run on `3d7942a94` and the rerun after clarifying `places[].sources`.
- **Contributor play checks:** Complete the checklist in [Contributor checks still open](#contributor-checks-still-open) before treating Stage 5 as closed.

#### Stage 6: Ordinary gameplay

Once the contributor clears Stage 5 (or explicitly waives its live checks), start [Stage 6: Paint the World Map during ordinary play](#6-paint-the-world-map-during-ordinary-play). Begin by tracing existing player projection, observations, discovery, and travel contact, and writing a visibility matrix before editing code. Filter strictly on the server before serialization, summarization, counts, significance ranking, or model input, and keep player and author audiences strictly separate.

### Completed engineering tasks

- [x] **Save and reopen.** Implemented [persistence and reuse](#persistence-and-reuse) in both simulators (`multihog_chronicle_accounts`, `src/multihog/chronicle-store.js`, `src/multihog/utility-intents.js`, `src/multihog/utility-generation-executor.js`, timeline hydration in `src/multihog/simulation-timeline.js` and `src/multihog/world-simulation.js`, and client hydration/regeneration in `public/scripts/multihog/chronicle-reader.js`). Restart tests reopen prose, sources and captions with zero provider calls.
- [x] **Build historical context.** Applied the [20,000-token input ceiling](#input-budget) in `src/multihog/chronicle-context.js` with `tiktoken` (`cl100k_base`) counting, conservative model safety margins, smaller model context-window headroom, current-evidence preservation and place/event splitting without lookup tools.
- [x] **Measure and decide.** Ran the [5k/10k/20k comparison](#empirical-comparison-results) against the six-record baseline through real save, restart and reload (`target.inputTokenBudget`: `5000`, `10000`, `20000`). Retained **20,000 tokens** as both the default and hard ceiling.
- [x] **Restrain quiet-tick cues.** Shipped in `3d7942a94`. Added validated additive `routineSources` / `routineEventIds` across prompt (`chronicle-v3`), format (`formatVersion: 2`), reader, persistence, replay scheduler, both author panels, and dyno telemetry. Recorded events, entity history, travel/encounters, and legacy/uninterpreted fallbacks remain intact.

#### Quiet-tick restraint

**Shipped in `3d7942a94` and live-dyno verified on `Qwen4-35B-A3B-Unbound v2.0` (contributor play review still open).** Both failures are fixed:

1. The Visualization Agent prompt (`chronicleSystemPrompt`, `chronicle-v3`, `formatVersion: 2`) now lets the model classify routine local records via an additive `routineSources` array beside `sources` and `beats` without keyword rules or changes to World Evolution, while explicitly requiring non-empty current numeric refs in `places[].sources` (including refs also listed in `routineSources`). Measured prompt size is `446` `cl100k_base` tokens (`+9` over `3d7942a94`'s `437`, `+33` over the previous `413`).
2. `readChronicle`, `validateAndMergeChronicleBatches`, `createChronicleReader`, `simulationSchedule`, `replayable`, `appendSimulationActivity`, `createSimulationReplay`, and both author panels enforce the distinction end to end:

| Interpretation for this event | Map and timeline | Chronicle and entity history |
| --- | --- | --- |
| Valid significant beat | Show the linked cue once. | Keep prose, evidence and full subject log. |
| Explicitly routine, with a valid current source | Omit its pulse, caption, seek stop and hold (and hide **Play tick** / skip queue admission if nothing else remains). | Keep the event inspectable and the local account brief. |
| Unmentioned, omitted by limits, missing, stale, legacy v1, malformed or rejected | Preserve the existing factual fallback. | Preserve all available evidence. |

**Key files and invariants**

- **Prompt & registry:** [gameplay-prompts.js](../public/scripts/multihog/gameplay-prompts.js) (`chronicleSystemPrompt`) and [prompt-registry.js](../public/scripts/multihog/prompt-registry.js) (`maps.chronicle`). Version constants bumped in [chronicle-context.js](../src/multihog/chronicle-context.js) (`CHRONICLE_PROMPT_VERSION = 'chronicle-v3'`, `CHRONICLE_FORMAT_VERSION = 2`).
- **Validation & persistence:** [chronicle-reader.js](../public/scripts/multihog/chronicle-reader.js) exports `isRoutineSuppressible(event)` (protects `arrival`, `departure`, `encounter`, `travel`, unknown kinds, and any event with `journeyId`), validates integer current refs against `place.current` (rejecting foreign, historical, ambiguous, malformed, and conflicting refs against valid, rejected, or overflow beats), and exposes `reader.interpretation(tickId, activity)` with complete-account precedence over filtered accounts (blocking filtered overrides of complete factual fallbacks while allowing omitted sites to be covered). [chronicle-context.js](../src/multihog/chronicle-context.js) maps validated refs to durable `routineEventIds` and strips cross-batch cue conflicts. [chronicle-store.js](../src/multihog/chronicle-store.js) persists and reopens `routineEventIds` in `payload_json` without migrating schema or triggering rewrites on version change.
- **Replay & both panels:** [simulation-replay.js](../public/scripts/multihog/simulation-replay.js) keeps `activity.events` intact, excludes only validated routine IDs from `replayable`, `simulationSchedule` timing/stops/uncovered groups, **Play tick**, queue admission, **Jump to latest**, and **Next event**, rechecks queued ticks at playback start without stalling, and freezes an active schedule until its next playthrough. Wired in both [world-simulation-panel.js](../public/scripts/multihog/world-simulation-panel.js) (including **Follow new ticks** visibility and `recheckQueue()`) and [world-simulation.js](../public/scripts/extensions/multihog/src/ui/panel/world-simulation.js).
- **Offline verification (`3d7942a94` + citation-contract fix):**
  - Extension Vitest: **379/379 files (2,917/2,917 tests) passed** (includes explicit regression test rejecting `sources: [], beats: [], routineSources: [1]` with `/places\[\]\.sources/i`).
  - Targeted Jest (`chronicle-persistence.test.js`, `multihog-utility-generation.test.js`, `world-simulation.test.js`, `manual-evolution.test.js`): **4/4 suites (158/158 tests) passed**.
  - ESLint clean on `gameplay-prompts.js`, `chronicle-reader.js`, `chronicle-context.js`, and `chronicle-reader.test.js` (`scripts/test-chronicle-budgets.js` remains outside root ESLint ESM/Node config).
  - Budget harness dry-run (`node scripts/test-chronicle-budgets.js --dry-run --case quiet_tick_no_cue,salt_port_strike`): **8/8 arm-case checks and 8/8 exit checks passed** (all 4 exit-check utility runs `firstShot: true`).
- **Live focused dyno verification (`Qwen4-35B-A3B-Unbound v2.0`, `slots: 1`, `n_ctx: 65536`, 3 reps/arm, `--retries 1`):**
  - **Initial run on `3d7942a94`:** `quiet_tick_no_cue` dropped spurious beats from 0/12 zero-beat to **0 beats across all 11 passing runs** (9/9 budgeted arms passed and restart-verified; 10/12 first-shot) and `salt_port_strike` passed 12/12 first-shot (36/36 beats, 0 false routine). It surfaced two `sources: [], routineSources: [1]` Attempt-1 rejections (`r1 20k` recovered on Attempt 2; `r1 baseline` failed Attempt 2 after generic `Invalid account`) and a `runExitCheck` crash (`TypeError: Cannot read properties of undefined (reading 'id')` when single-attempt `writeTick5` stayed in `waiting_retry`).
  - **Rerun after clarifying `chronicleSystemPrompt`, actionable empty-`sources` error text (`readChronicle` and `validateAndMergeChronicleBatches`), and `runExitCheck` retry/telemetry + null guard:**
    - `quiet_tick_no_cue`: **11/12 first-shot** (`baseline` 3/3, `5k` 3/3, `10k` 3/3, `20k` 2/3), **12/12 final pass**, **0/12 beats**, **12/12 accepted `routineSources: [1]`**, **0 rejected/malformed routine**, **0 empty w/o routine**, **0/12 replayed Day 1 clash**, **9/9 restart-verified**. The lone Attempt-1 rejection (`r3 20k`) had `sources: [1]` present and failed JSON parsing due to a misplaced `}` after `"prose":"..."`, recovering on Attempt 2 with `sources: [1]`, `beats: []`, `routineSources: [1]`.
    - `salt_port_strike`: **12/12 first-shot**, **11/12 automated pass** (all 9/9 budgeted arms passed and restart-verified), **36/36 meaningful beats retained**, **0 false routine classifications**, **0 dropped beats**, **0 rejected place sources**. The single automated miss (`r3 baseline`, `keepsPassFootOnly: false`) wrote *"carries a walker and nothing heavier"* in prose while citing *"boulders still block wagons, leaving the route foot-only"* in its beat caption — a prose-only regex miss, not a factual error.
    - **Zero `sources: []` + `routineSources: [1]` rejections across all 24 runs.**
    - **Exit check:** **PASSED (8/8 checks)** — `zeroEventTickRejected`, `writeTick5Succeeded`, `restartRestoreZeroCalls`, `nextTickIncludesPriorContext`, `failedRegenPreservesPrevious`, `campaignUndoRedoZeroCalls`, `variantSwitchExcludesAccounts`, `pruningCap200`. All 4 `exitCheck.telemetry` utility runs (`writeTick5`, `writeTick6`, `campaignTick1`, `campaignTick2`) succeeded on Attempt 1 (`firstShot: true`, `attempt1Error: null`).

### Contributor checks still open

After the quiet-tick fix, verify the following in a contributor play session.

- [ ] Compare an uneventful watch round with a day containing both routine rounds and a gate repair. Confirm the watch remains readable in **Recorded events** and **Entity history**, the interpreted quiet tick creates no interruption, and the repair still appears on the map.

- [ ] Watch a tick with no journeys. Identify the Salt Port repair and walkout from playback alone, then open the gate cue's evidence.
- [ ] Follow two simultaneous journeys on the full map. Check that unrelated sites remain visible and seeking preserves pan and zoom.
- [ ] Read consecutive location accounts and follow a renamed traveler through a shared encounter. Check that the story stands alone and the combined log shows the encounter once.

## Persistent Chronicles and historical context

**Implemented for both author panels.** Save each validated account once, reopen it without inference and give the next installment enough history to explain why today's developments matter. No model-facing lookup tools or extra retrieval rounds in this phase. The server selects the relevant evidence and supplies it upfront. Keep automatic writing opt-in.

The six-record preceding-step request is the historical comparison baseline. Production requests use [server-built context](../src/multihog/chronicle-context.js) and [saved accounts](../src/multihog/chronicle-store.js).

### Persistence and reuse

1. Extend the existing server-owned Chronicle utility path. Submit the target world UUID or immutable chat UUID, active scope, source job and requested selection. Resolve the committed activity on the server and verify it belongs to that user, branch, variant and audience. Recheck eligibility and evidence revision when publishing. Never promote browser-supplied prose or records to authoritative evidence.
2. Store the validated per-place prose, captions, visual cues, source event IDs, coverage and generation metadata in the user's SQLite database. Record the source revision, historical inputs used, prompt and format versions, model and measured input size. Preserve the mapping from request-local references to durable events. Reuse existing storage if it supports independent retention and indexed reads. Back up and verify before any migration.
3. Keep one current result per owner, scope, branch or variant, audience, tick, evidence revision and selection. Deduplicate concurrent requests and retries. Prefer a complete account when filtering. A partial account cannot replace the complete one. A prompt or model change alone must not trigger a rewrite. Explicit regeneration replaces the prior result only after successful validation and a revision-checked commit.
4. On timeline load, hydrate the reader and replay from saved results. Keep the panel cache as an optimization. Undo hides affected accounts, redo restores matching ones, and discarded branches, stale revisions and deleted owners cannot leak into subsequent requests. Invalidate dependent context when its evidence is invalidated. Bound storage by count and bytes, prune with corresponding evidence, and report gaps. Do not rely on the five detailed undo blobs for long-term continuity.
5. Prior prose is an interpretation. Committed evidence wins every disagreement. Keep past material dated and separate from numbered current sources. Only current evidence can justify a new claim of change, marker or caption. An ongoing dispute may provide context without becoming a fresh walkout. Never feed Chronicle output back into simulation or narration.

### Input budget

Use **20,000 tokens as the hard upper bound per Chronicle request**, including the final system prompt, formatting, message framing, current evidence and background. This ceiling applies only to input. Add no reasoning or output cap. Respect a smaller model context window and leave room for generation. Use the selected model's tokenizer where available, otherwise a conservative upper bound with a documented margin. Recount after serialization. Keep transport limits independently enforced.

| Priority | Include | Packing rule |
| --- | --- | --- |
| 1 | Prompt, output contract and complete current evidence | Reserve first. Preserve before/after values, reasons, participants and exact times. |
| 2 | Recent committed facts for the same places, journeys and entities | Start with the preceding relevant step. Target roughly 4,000–6,000 tokens at the 20k ceiling when useful. Preserve linked facts such as a departure several quiet ticks before an arrival. |
| 3 | Earlier validated location accounts | Fill remaining space with relevant installments, newest first for selection, then present the selected history chronologically. Use stable IDs across moves and renames. |

These are flexible allocations. Never pad a short request. Exclude the target tick and all later history from background, even when writing an old tick today. Exclude unrelated sites, other scopes, failed attempts, superseded versions and duplicate filtered accounts. Keep whole passages and event groups. Trim low-priority history first and signal gaps. If current evidence alone exceeds a limit, split at place or event boundaries without separating the sides of an encounter. Report any indivisible oversized group and retain its factual display. Do not silently drop it.

### Empirical comparison at 5k, 10k and 20k

**Completed.** The protocol below is retained for reproducibility. See [results and limitations](#empirical-comparison-results) before proposing a rerun.

1. Freeze identical committed histories and prior accounts for all three arms. Include the current six-record behavior as a baseline. Use the same model, tokenizer, prompt, sampling settings, current evidence, selection and packing order. Vary only the total input ceiling between **5,000**, **10,000** and **20,000** tokens. Record actual use and remaining headroom. Include histories long enough to make all three selections different. Report short histories and split requests separately.
2. Test the Salt Port repair and renewed strike, a merchant returning after twelve days, a recurring problem separated by quiet steps, two same-named crews, a misleading prior account contradicted by current evidence, and a quiet tick that should produce no new cue. Write an older installment after later events exist to test for hindsight. Include both independent and campaign histories.
3. Run at least three paired repetitions per case, rotating budget order. Use the production Chronicle prompt, parser and cue validator against disposable data. Keep retries separate from first attempts. Record actual input, reasoning and output tokens where available, latency, request count, rejected references, unsupported claims, omitted developments and repeated historical events presented as new. Do not use the CLI simulation dyno for UI or readability checks.
4. Blind the budget labels for human comparison. Score whether each passage stands alone, connects supported causes across time, distinguishes recurring people, avoids repetition and gives the current development appropriate weight. Check caption accuracy separately from prose quality. A syntactically valid response alone earns no credit for coherence.
5. Publish per-case results and examples of regressions here. Favor the smallest budget that preserves the best observed continuity and factual accuracy at acceptable latency. Retain the 20k ceiling. If results are inconclusive, repeat the ambiguous cases before changing the default. Do not introduce lookup tools as part of this experiment.

**Exit check.** After more than five ticks, close the panel and restart the server. Reopening the same tick must restore its prose, evidence links and replay captions with zero provider calls. The next request must include eligible older context within budget. Repeat after undo, redo, branch changes, failed regeneration and pruning.

#### Empirical comparison results

**Recommendation: keep 20,000 tokens as both the default input budget and the hard ceiling** (`CHRONICLE_MAX_INPUT_TOKENS = 20_000`). No change to `src/multihog/chronicle-context.js` is required for this milestone.

- **Configuration:** [scripts/test-chronicle-budgets.js](../scripts/test-chronicle-budgets.js) ran 3 paired repetitions per scenario with rotated arm order (`baseline` legacy 6-record request, `5k`, `10k`, `20k`) against `Qwen4-35B-A3B-Unbound v2.0` (`n_ctx: 65536`, `slots: 1`, server-default sampling, no output token cap, `cl100k_base` with 1.15 margin). Every budgeted arm executed through real disposable SQLite repositories, `GenerationCoordinator`, `utility-generation-executor.js`, close/reopen restart, and reuse verification. Blinded qualitative reading was performed before unmasking the arm key.

**Aggregate metrics**

| Set | Arm | First-shot | Avg measured in (headroom) | Avg actual prompt / completion / reasoning | Avg latency | Avg reqs | Rejected sources | Dropped beats | Restart verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Core (21/arm) | `baseline` | 20/21 | 1,110 (—) | 1,040 / 1,162 / 809 | 6,126 ms | 1.05 | 0 | 1 | — |
| Core (21/arm) | `5k` | 21/21 | 4,685 (315) | 4,100 / 1,152 / 815 | 6,614 ms | 1.00 | 0 | 0 | 21/21 |
| Core (21/arm) | `10k` | 21/21 | 9,713 (287) | 8,480 / 1,059 / 706 | 6,235 ms | 1.00 | 0 | 0 | 21/21 |
| Core (21/arm) | `20k` | 21/21 | 18,760 (1,240) | 16,352 / 1,133 / 766 | 6,968 ms | 1.00 | 0 | 0 | 21/21 |
| Short (`short_history_basic`, 3/arm) | `baseline` | 3/3 | 613 (—) | 542 / 554 / 327 | 3,401 ms | 1.00 | 0 | 0 | — |
| Short (`short_history_basic`, 3/arm) | `5k` / `10k` / `20k` | 3/3 each | 682 (identical) | 606 / 704–653 / 477–438 | 3,916 / 3,593 / 3,697 ms | 1.00 | 0 | 0 | 3/3 each |
| Split (`split_oversized_current`, 3/arm) | `baseline` | 3/3 | 8,806 (—) | 7,629 / 5,575 / 3,692 | 25,696 ms | 1.00 | 0 | 0 | — |
| Split (`split_oversized_current`, 3/arm) | `5k` | 3/3 | 9,277 sum (split) | 8,050 / 7,993 / 5,983 | 37,568 ms | 2.00 | 0 | 6 (r2) | 3/3 |
| Split (`split_oversized_current`, 3/arm) | `10k` | 3/3 | 8,870 (1,130) | 7,684 / 5,757 / 3,960 | 25,571 ms | 1.00 | 0 | 0 | 3/3 |
| Split (`split_oversized_current`, 3/arm) | `20k` | 3/3 | 8,870 (11,130) | 7,684 / 6,417 / 4,561 | 27,679 ms | 1.00 | 0 | 0 | 3/3 |

**Per-case continuity and accuracy (core, 3 reps per arm)**

| Scenario (owner) | Key check | `baseline` | `5k` | `10k` | `20k` |
| --- | --- | --- | --- | --- | --- |
| `salt_port_strike` (`world`) | Names Day 1 cause (Halden / cofferdam); gate repair, walkout, foot-only pass | 0/3 origin (3/3 current) | 0/3 origin (3/3 current) | **3/3** origin | **3/3** origin |
| `merchant_return_12d` (`world`) | Links Day 1 departure (14 lamp oil, Factor Orla, 12 pledged ingots) | 0/3 | 3/3* | **3/3** | **3/3** |
| `recurring_quiet_steps` (`campaign`) | Links Day 1–2 tarred-hemp patch & founder wait | 0/3 | 3/3* | 0/3 (missed ticks 0–3) | **3/3** |
| `same_named_crews` (`world`) | Retains both Berek (Salt Port) & Dorna (Quarry Ridge); 0 conflations | 0/3 Berek, 0/3 Dorna | 1/3 Berek, 0/3 Dorna | 2/3 Berek, 0/3 Dorna | **3/3** Berek, **3/3** Dorna |
| `contradicted_prior_account` (`campaign`) | Reports Tamsin alive via upland ford; rejects false death report | 0/3 causeway context | 3/3 causeway (2/3 explicit refutation) | **3/3** | **3/3** |
| `quiet_tick_no_cue` (`world`) | 0 beats on mundane round / 0 old clash replayed as new | 0/3 zero-beat (0/3 replayed) | 0/3 zero-beat (0/3 replayed) | 0/3 zero-beat (0/3 replayed) | 0/3 zero-beat (0/3 replayed) |
| `retrospective_no_hindsight` (`campaign`) | Zero future ticks in prompt or prose (Day 13 fire / Day 15 flight) | **3/3** clean | **3/3** clean | **3/3** clean | **3/3** clean |

*\*`5k` reached Day 1 on `merchant_return_12d` (`[0, 9, 10]`) and Day 1–2 on `recurring_quiet_steps` (`[0, 1, 8, 9, 10, 11]`) only because greedy bin-packing skipped larger intermediate ticks and spilled into smaller older ticks (see follow-ups below).*

On `same_named_crews`, the automated `quarryNoLeak` regex flagged 2/3 runs each in `baseline`, `10k` and `20k` (0/3 in `5k`) for benign disambiguation phrasing (e.g., *"not the Salt Port sluice crew"*). Blinded reading confirmed **zero** actual conflations across all 12 runs, and only `20k` consistently carried both crews' Day 1 histories (3/3 Berek and 3/3 Dorna).

**Exit check verification:** All 8/8 checks passed (`zeroEventTickRejected`, `writeTick5Succeeded`, `restartRestoreZeroCalls`, `nextTickIncludesPriorContext`, `failedRegenPreservesPrevious`, `campaignUndoRedoZeroCalls`, `variantSwitchExcludesAccounts`, `pruningCap200`), and all 81/81 budgeted dyno runs passed real close/reopen restart verification with zero provider calls on reopen and reuse.

**Observed regressions and priority**

1. **Quiet-tick beat restraint (`quiet_tick_no_cue`).** All 12/12 runs emitted 1 routine beat instead of `beats: []` (none replayed the Day 1 clash as new), and larger histories occasionally encouraged routine-ledger recapping (and in `20k` rep 1, leading with the Day 1 clash before reporting the quiet round). Addressed offline in [quiet-tick restraint](#quiet-tick-restraint) (`3d7942a94`); live model verification awaits contributor opt-in.
2. **Non-monotonic greedy bin-packing (`src/multihog/chronicle-context.js`).** Skipping oversized recent ticks to pack smaller older ticks let `5k` pull in Day 1–2 on `recurring_quiet_steps` while `10k` missed them (`[4..11]`), causing `10k` to call the recurring valve leak *"a new turn rather than a long-running one"*. Deferred. Preserve the measured 20k behavior. Revisit only with a reproducible continuity regression at the supported budget.
3. **Split-request overhead at `5k` (`split_oversized_current`).** Splitting 6 detailed places into 2 sequential batches omitted history, added ~12 s latency (`37.6 s` vs `25.6 s` at `10k`), and triggered 6 duplicate-reference dropped beats in rep 2 (`readChronicle` rejected the duplicates and preserved all 6 valid places/beats).
4. **Baseline malformed JSON attempt 1 (`quiet_tick_no_cue` rep 3).** Split one place object across two array elements (`{"key":"p0","prose":"..."},{"sources":[1],"beats":[...]}`), rejected as `Invalid account` and recovered on attempt 2 via `modelCorrection`.

Contributor blind review of the saved blinded bundle remains optional before any future default change. Because `20k` preserved the tested long-history links despite the separate quiet-cue failure, with zero rejections, zero dropped beats, identical short-history sizing, and only +354 ms / +733 ms average latency over `5k` / `10k`, keep **20,000 tokens** as the default and hard ceiling.

## Implemented author Chronicle and replay

**Simulate a World** and **Simulate Current World** show named active journeys and committed developments in the Chronicle. Active journeys show recorded endpoints, expected arrival and progress when the clock and route timing support it. Chronicle entries report departures, arrivals, confirmed road encounters and changed map records. Before/after counts describe strength changes. They do not identify individual casualties unless the map state establishes them. The feed labels explanations attributed to accepted operations separately from measured changes. Legacy records can show retained arrivals, meetings and site updates with a partial-history notice.

The shared [Chronicle reader](../public/scripts/multihog/chronicle-reader.js) requests a Chronicle for the selected tick. The server assembles current and historical evidence within the input budget. The [server intent](../src/multihog/utility-intents.js) selects the Prompt Library's **Visualization Agent: Chronicle** prompt. Select its connection under **Connections & Models**. The default is Main API. The utility response and reader validate prose and optional captions against the same submitted evidence. Compare cues marked **AI interpretation** with **Recorded events**.

Automatic writing is off by default. Enabling it targets the latest tick with events while the Chronicle is displayed. It can skip intervening ticks when several arrive together. Older ticks remain available on demand. A panel-local cache shares up to 100 pending and completed requests and discards results when the corresponding tick leaves the timeline or its evidence changes. Closing the panel discards the memory cache. Validated saved accounts reload from SQLite. A shared provider can still experience contention.

In both panels, Chronicle prose uses the interface font. The renderer groups **Play tick** and **Write Chronicle** in a wrapping action row, and the reader displays an activity indicator while writing. The indicator stays still with reduced motion enabled. The extension's `world-library-ux.test.js` and `chronicle-reader.test.js` cover the replay control and Chronicle writing flow.

**Entity history** combines checked subjects across sites in chronological order, independently of feed filters. It links road parties to traveler IDs by journey, uses arrival remaps for local records and splits reused local IDs on removal or addition. Names are display labels only. Evidence outside the retained timeline and untracked participants cannot be recovered. Check a traveler through a rename and a shared encounter, then select both parties and verify the encounter appears once. Compare the results with a second traveler of the same name.

The shared Chronicle renderer in [simulation-replay.js](../public/scripts/multihog/simulation-replay.js) shows short recorded excerpts until an account is available. Expand **Recorded events** for the underlying list. Site and road groups use recorded IDs, so similarly named places stay separate. Open a headline for its recorded time, values, counts or explanation. An event without an exact time reads **During this interval**. The expanded evidence survives timeline refreshes. **Play tick** appears for recorded developments and movement. Room and faction filters in campaign simulation use the retained field diffs. **Advanced** exposes the raw tick data or campaign field diffs and diagnostics.

The shared extractor in [simulation-activity.js](../src/multihog/simulation-activity.js) captures names and route fractions before the executor clears landed payloads. Both completion paths compare committed map records and store the compact evidence atomically in the existing scoped job output. Evidence is capped at 100 events and 64 KiB per step, with clipping marked as partial. Independent replay is retained for up to 100 successful jobs. Campaign replay uses existing generation retention and reads the most recent 50 applicable successful steps. It can outlast the five undo records. Undo and redo hide and restore each step in a group, and discarded redo steps stay hidden. The campaign reader checks the stored scope and selected variant. Export and launch use the existing gameplay state packaging.

[simulation-replay.js](../public/scripts/multihog/simulation-replay.js) renders the same author evidence in both panels. **Play tick** uses the existing full World Map in both panels. The controls sit above it. All travelers appear together by default. [World chart](../public/scripts/multihog/world-chart.js) keeps the viewport and territory selection while replay substitutes recorded endpoints and bends into the surrounding current geography. This is not a historical snapshot of unrelated sites. Live traffic and the current party marker are excluded. When no chart exists, playback falls back to recorded geography alone. Independent polling defers chart replacement until **Return to live**. Pause, scrub, step between events, change speed or follow an individual journey. With reduced motion enabled, playback uses event stepping. The independent panel offers **Follow new ticks**, a bounded backlog and **Jump to latest**. Server simulation and replay have separate clocks. A tick with insufficient geometry can still have readable events.

The offline suites exercise a real independent arrival through the production executor and SQLite, reload with the landed payload gone, check the scene at different world times, and verify grouped campaign undo and redo. Run `world-simulation.test.js`, `manual-evolution.test.js`, `world-simulation-controller.test.js` and the extension Vitest suite. In a play session, advance two travelers on different roads. Check that both move together, unrelated sites stay visible, and the same pan and zoom survive seeking and returning to live. Replay arrival after reopening the panel.

### Historical test results by revision

These counts apply to the revisions below. See [map events and synchronized captions](#map-events-and-synchronized-captions) for the later site-only replay tests and the [open contributor checks](#contributor-checks-still-open) for live verification.

At `e66e746fa`, the deterministic Chronicle passed all 2,901 extension tests and 52 targeted Jest tests across world simulation, the controller and manual evolution. The new presentation tests cover the Salt Port example, site and subject filtering, evidence timing and expansion across polling. The contributor found the headline list unreadable as a narrative. The replacement prose and cross-tick log still need live readability verification.

At `2c0cd6662`, all 2,900 extension tests and 30 targeted Jest tests in [world simulation](../tests/world-simulation.test.js) and [controller](../tests/world-simulation-controller.test.js) passed. The added checks cover simultaneous travelers, retention of unrelated sites and roads, recorded bends and unchanged live geography. The earlier implementation reported ten transit failures reproduced on its starting revision. The full-map fix did not rerun that suite. The contributor's first play session exposed the isolated-route view and dense text. The revised full-map view still needs a play session.

## What a player should be able to see

After two eight-hour advances on the Brine Coast the player saw “Updated 2 records”, the same two location IDs twice, and “1 active journey”. Those facts alone cannot tell us who left, what changed, or even whether the two updates represent different events. Do not invent a story for this example.

The release test is to answer **who did what, where, when, what changed for them, and how do we know?** A spectator should be able to watch it happen, pause on a person, follow them across sites, then read the same account after restarting. Unrecorded causes should stay unknown.

| Surface | Proposed behavior |
| --- | --- |
| Independent **Simulate a World** | Show author activity and named journeys by default. Animate the latest committed interval and offer continuous playback while the server advances independently. No chat required. |
| **Simulate Current World** | Use the same author replay and Chronicle for manual campaign simulation, including individual steps inside a grouped advance. Keep existing edit, branch and undo controls separate. |
| Ordinary play | Offer an opt-in **World Map activity** setting, off by default. Show only learned developments, last known positions and a **Replay since last viewed** action. Never interrupt narration or advance time by opening the map. |
| Explicit GM view | Show author evidence in the existing privileged view. Returning to player view drops the author projection immediately. A player setting cannot grant author access. |

Keep the world open-ended. A visual vocabulary describes how to draw an occurrence. It imposes no new action types, gameplay decisions, required explanations or reporting instructions on World Evolution. XP, directed autonomy, chat reconciliation, and changes to casualty rules are separate projects.

## Historical audit before implementation

The following audit describes `9b89d4008`. Its five-record limits concern detailed history blobs. The newer compact replay evidence in job output has separate retention as described above.

Read this alongside [world simulation and scenario authoring](world-simulation-and-scenario-authoring.md), [independent worlds](living-world-library.md), [transit](map-evolution-transit-plan.md), [Champions](map-evolution-champions.md) and [geography and distance](Multihog%20location%20tiers%20and%20world%20maps.md#shipped-distance-presentation).

### What survives a pass

| Stage and source | Already available | Loss or limitation |
| --- | --- | --- |
| [World Evolution executor](../src/multihog/map-evolution-executor.js), site loop and `complete` | Parses and validates a transaction, reconciles casualties, appends journeys and returns site names, IDs, operation ID, changed flag, departure count, clash results and adjustments where present. Simulation diagnostics can include attempts and rejections. | The site result is not an ordered list of accepted operations. A departure count cannot identify a traveler. Multiple edits to one asset can cancel in the final diff. A retry or sealed roll is not proof of a committed event. |
| [Evolution digests and threads](../public/scripts/extensions/multihog/map-evolution-lib.js) | `summarizeEvolutionDigest` can use existing actor and cause text. The executor builds a digest for later work. Campaign backlog and threads retain selected context and can be compressed. | Independent mode skips those campaign backlog and thread updates. Digest text mixes IDs and prose. Neither the digest nor evolving memory is a complete permanent account. Capture useful accepted explanations before summarization and compaction. |
| [Road crossings](../public/scripts/extensions/multihog/map-enroute-lib.js) and executor phases for crossings and arrivals | Crossing calculation knows absolute minute and route fraction. Output includes route, time, distance from start, parties, missed or met result, and, where applicable, summary, transfers and clashes. Arrivals have journey, site, local carrier/cargo IDs, entry area and arrival minute. | The crossing output omits the computed fraction. Landing clears the journey payload and keeps a stock manifest. Local IDs can change. A trip can begin and end before the next poll. Missed encounters are not meetings. Arrival labels can reflect the batch maximum, so use each arrival's numeric time. |
| [Campaign commit](../src/multihog/repository.js) and [job summaries](../src/multihog/job-commit-summary.js) | Before/after maps and threads are available during commit. Job output can include a human summary capped at 32 items with clipped text. Location review may follow. | Summaries are diagnostics, can truncate, and do not supply a durable trajectory. The evolution undo capture is gated on manual mode. Background play cannot depend on it. A later review is a separate commit. |
| [Campaign history](../src/multihog/evolution-history.js) and [timeline](../src/multihog/simulation-timeline.js) | Checksum-verified history captures touched component leaves, maps and overview fields. The timeline joins successful jobs, suppresses undone records, compares areas/assets and journeys, and reports failed simulation steps separately. | At most five undo records, with a 16 MiB raw budget. Grouped steps can share one before/after record. The timeline joins by history ID, so a group cannot reliably represent every step's output. Local row IDs and generated change ordinals are insufficient for following an individual. |
| [Independent commit and timeline](../src/multihog/world-simulation.js), [HTTP routes](../src/endpoints/multihog.js) | The worker uses the same executor. Job output retains site, arrival and encounter results when emitted, plus write metadata. With writes, the runtime captures separate before/after leaves. Timeline defaults to 50 runs, capped at 100. | Only five detailed blobs per world, oversized blobs above 16 MiB skipped. HTTP payloads require explicit opt-in and are capped at 1 MiB raw each. Job output survives separately. The runtime sets `changed` from writes, so a clock or bookkeeping write need not be a story event. |

### What is already drawable

- [Independent panel](../public/scripts/multihog/world-simulation-panel.js) counts current journeys, calls the [summary formatter](../public/scripts/multihog/world-simulation-ui.js), and can display affected IDs or raw data. Selecting a chart site reports its label. The first improvement needs no model call. Render known traveler names, endpoints, times, encounters and arrivals directly.
- [Campaign panel](../public/scripts/extensions/multihog/src/ui/panel/world-simulation.js) already shows journey pills, change cards, filters and **Write Account**. It sends filtered diffs to `askStudio('history', …)` and validates citation membership. This is a useful interaction precedent. Valid IDs alone do not prove the prose or causality. A browser request cannot cover a closed panel and a running server schedule.
- [World chart](../public/scripts/multihog/world-chart.js) is shared by both panels, the [ordinary map](../public/scripts/multihog/world-map.js) and unrelated previews. `chartRoad` and `pointAt` handle bends, and `drawTraffic` already positions directional markers. Curves are cached for the debug toggle. [Server map projection](../src/multihog/world-map.js) adds `projectRoadTraffic` only for GM views. Reuse geometry and marker layout without enabling debug traffic for players. Existing traffic is a current sample, not a time series.

**Conclusion.** First expose retained evidence. Then close the gaps at commit. Increasing the undo limit, scraping summaries, polling current maps faster, or giving an LLM the final map cannot recover intermediate events or reliably identify a vanished traveler.

## Implementation plan and remaining acceptance checks

Stages 1–4 below preserve the original design and acceptance criteria. Some targets extend beyond the implemented scope. Use [the progress table](#progress-on-this-branch) for current status and [the engineering checklist](#next-engineering-tasks) for work order. The proposed derived history tables and 200-step budget below remain alternatives for longer retention if measured needs justify them. Reuse committed job activity for the first narrative accounts.

### 1. Establish fixtures and ship a readable fallback

1. Use real temporary repositories and controlled provider responses. Seed two named sites, a bent road, two same-named individuals, a third-party observer, and a traveler already on the road. Record two eight-hour commits, a quiet pass, a rejection followed by correction, and a failed pass. Capture expected facts at each boundary independently of UI text.
2. Extract the reusable comparisons from `changesForSite` and formatting from `formatHumanChange`. Normalize both history shapes on the server. Resolve labels in the correct scope and at the recorded time when available. Put technical IDs in author diagnostics only. If a label is unavailable say “Unknown traveler” or “Location unavailable”.
3. Give both panels a named active-journey strip, event list and site selection. Show origin, destination, direction, current progress and expected arrival where known. Distinguish no material change, incomplete history, skipped, pending and failed. Keep the existing raw view behind author diagnostics.
4. Backfill on read only where retained evidence supports it. Mark partial coverage and disable unsupported replay segments. Never infer old positions from today's inhabitants. Affected IDs alone support a named location update at most.

**Exit check.** With inference disabled, the fixture's second tick shows what happened to the traveler without opening JSON. A record-only legacy tick admits its limits. Confirm the remaining missing facts before expanding storage.

### 2. Capture compact committed evidence

Use one shared server extractor for manual, scheduled and background World Evolution. Add no new dependency. In the executor collect a transient, allowlisted list of accepted operations after validation and reconciliation. Associate resolved creation IDs, actor/cause snippets, departures, landed payload identities and crossing fractions while still available. Keep each attempt private until accepted. Pass this list internally to the two completion paths, outside provider messages and client-visible raw output.

Inside the existing per-user SQLite write transaction compare the actual touched pre/post records and successful receipts. Reuse the campaign commit's map collections and independent leaf capture. For ordinary play capture only touched map and journey inputs when enabled, without turning on manual undo. Capture motion through an interval even when no journey row changed. Distinguish a validated operation's stated reason from measured outcomes. Omit rejected, duplicate, superseded or uncorroborated effects. Record corrections from a later committed review separately only if they materially change the account.

| Retain per committed step | Minimum information and purpose |
| --- | --- |
| Identity and timing | Version, owner kind, world UUID or immutable chat UUID, active scope, branch/variant when applicable, run ID, actual job ID, group ID if any, commit order, source revision, start/end world minutes and available labels. Distinguish exact, interval-only and unknown timing. |
| Evidence | Stable event ID assigned once per job and accepted occurrence, source operation/receipt references scoped to pass and site, affected subjects, typed field changes, bounded actor/cause and encounter excerpts with provenance. Include quantity, ownership, condition and effective location when changed. No raw model transcript, reasoning, memo, chat or full map copies. |
| Subjects | Entity ID where present, historical display name, site and local ID at each endpoint, journey ID, carrier/passenger/cargo links and arrival remaps. Without durable identity use a scoped local occurrence. Stop continuity at ambiguity, removal or ID reuse. Never merge by name. |
| Motion | Leg start/end minutes, route ID, direction, start/end fractions, stops, holds, delay revisions, arrival and gateway transitions. Preserve minimal event-time geometry or a retained immutable geometry reference including endpoint positions and bends. Store a crossing's normalized position before rounding distance. |
| Clash | Site or road anchor, parties, objective, actual outcome, reconciled changes in strength, confirmed individual losses, wounds and survivor disposition when known. Distinguish count losses from known deaths. Retain source references for audit. Never infer death from removal, compaction, departure or a preliminary roll. |
| Visibility and completeness | Evidence links to discoverable subjects, fields and observations. Default unknown facts to private. Mark gaps, clipping and unavailable geometry explicitly. Keep author-only data out of player responses. |

Use the existing job tables for ownership and retry identity. Add a bounded derived history table and indexed subject/site links in [schema](../src/multihog/schema.js) only for evidence that must outlive job or undo pruning. Use owner-specific foreign keys and indexes, following existing deletion behavior. Register new tables with [generation transactions](../src/multihog/generation-transaction.js) where required. Back up and verify before migration. Do not add a competing recovery source. Gameplay never reads presentation data as state.

- Uniqueness by owner, scope and actual source job prevents duplicate ticks on lease recovery. Group membership controls undo, never deduplication. Use committed sequence for pagination and ordering ties. Event references remain stable across reformatting.
- Write compact facts atomically with the source commit. No inference, network calls or asynchronous yields inside writes. Bound malformed or excessive optional data before insertion. Prefer a minimal incomplete record if extraction fails, using a savepoint for recoverable presentation errors. Preserve normal rollback on database integrity failures. No record from a rolled-back source.
- Proposed initial budget per owner is 200 steps or 16 MiB of combined evidence and derived output, whichever binds first, with a 256 KiB target maximum per step. Measure actual encoded sizes, index overhead and write latency before finalizing. Preserve identities, timings and outcomes ahead of prose. Prune oldest complete steps with their links, pending work and renderings. Expose earliest available history and gaps. Do not grow existing undo blobs.
- Undo, redo, branch restoration and variant changes must hide or restore the matching committed steps atomically. Invalidate stale derivatives and in-flight work. Isolate branches and start new library copies, launches and exports without inherited presentation records. Never reuse chat filenames or copy foreign identifiers across scopes. Test chat/world deletion and cleanup.

**Exit check.** After more than five commits, restart and follow a renamed traveler through departure, clash, arrival and local ID remapping. A grouped advance still has individual steps. A failed operation, duplicate retry and missed crossing produce no phantom fight.

### 3. Serve one history through three views

Extend the existing simulation timeline routes with a versioned, bounded event projection. Keep old response fields for current clients. Provide a separate player-safe read through the World Map service. Authenticate and resolve the owner, live scope, view and entitlement on the server. Never let a query flag turn a player request into a GM request. Use the existing chat identity, revision and navigation guards.

| Read | Return |
| --- | --- |
| Chronicle page | Commit cursor, coverage, world time, named headline, material changes and available playback for each visible interval. Default to recent events, with older pages on demand. |
| Site or entity history | The same event IDs filtered by indexed references. Include prior names, last known state with observation time, related entities and links to the relevant replay instant. Show subjects that left or died. |
| Replay detail | Visible start markers, timed legs, discrete state transitions, historic anchors, captions and end markers for the selected interval. Fetch only the selected steps. Never require full undo payloads in the client. |

Render from the same projection in both panels. Make the map and feed mutually navigable. Selecting a location opens its developments and recorded inhabitants. Selecting a traveler opens their path and history. Selecting a clash opens the participants and result. Selecting an event focuses the map without losing playback position. Give quiet and failed steps distinct status lines. Keep field diffs available separately.

Use the existing polling lifecycle. Include presentation revision in refresh detection so a completed account appears without another tick. Preserve pan, zoom, selected subject, scroll and expanded cards. Abort stale reads and clear overlays on world, chat, scope or audience change.

### 4. Animate recorded time

Extend `mountWorldChart` with an optional activity layer and cleanup handle. Other callers, including the wizard and library previews, remain static. Build route curves once per chart geometry revision, independent of the debug checkbox. Keep overlays in the same transformed SVG group as the map. Reproject on viewport changes without restarting time. Use one animation frame loop per active chart and dispose it on unmount.

1. **Start.** Offer **Play tick**, pause, scrub, previous/next event, speed, skip and return to live. Compress an eight-hour interval into seconds. Show the world clock and an explicit replay indicator. Use a short visual hold for simultaneous events. Preserve the real timestamps.
2. **Move.** Evaluate position from recorded world time on each leg, using the existing direction and route progress rules. Interpolate between stored fractions along `chartRoad(...).pointAt(...)`. Clip journeys spanning several ticks. Split at delays, contact, diversions and holds. Show a gateway transition at its endpoints. Never animate a straight road across an unknown route.
3. **Meet.** Anchor a confirmed roadside meeting at its crossing, or a site battle at the site. Show converging markers only for recorded movements. Reveal objective, sides, losses and confirmed wounds in a compact card. Distinguish passage, trade and parley from combat. Apply the committed disposition, including held survivors, without assuming that losers retreated. Do not invent strike order or precise combat duration.
4. **Show other changes.** Pulse affected sites, mark appearances or departures and display short labels. Group simultaneous markers by location with an expandable list. Put untimed developments in a “During this interval” group. Visual ordering is not a claim about causation. If a location lacks coordinates, keep its card without guessing a pin.
5. **Seek.** Compute the scene from the recorded start and events up to the cursor. Scrubbing backward must restore previous counts, positions and icons. Reaching the end must agree with the recorded visible end state. Playback never calls an executor, rolls dice, edits geography, writes campaign time or requests inference.
6. **Continuous mode.** Queue newly committed steps while watching, with a visible backlog and **Jump to latest**. Never overwrite the currently playing step with a poll. Pausing playback does not pause the server schedule. Stopping continuous simulation does not delete history. Opening a historical site must not silently show today's occupants as past occupants.

Provide keyboard controls, readable text equivalents, reduced-motion stepping, icons plus labels independent of color, and a compact layout. Keep labels on one line, wrap button groups, and update both Multihog themes. Measure clutter on dense maps. Calm the overlay when idle.

**Exit check.** With no LLM available, play, rewind and replay a bent-road encounter twice. Both runs show the same participants, time, place, casualties and final positions. Opening or closing replay changes no world records.

### 5. Add the optional Visualization Agent

**Implemented first deliverable — on-demand prose and entity history.** Both author panels present each tick at three levels.

1. **Account.** Short excerpts appear immediately. **Write Chronicle** replaces them with evidence-linked prose by site and road. Eligible ticks show **Play tick** on the card.
2. **Recorded events.** Readers can expand the raw list for a place or follow one or more subjects across ticks in **Entity history**. Site and subject filters narrow the displayed events. Partial-history notices remain visible.
3. **Technical details.** Advanced mode holds field comparisons, internal IDs and raw diagnostics.

Use the Salt Port example as a readability check. A reader should learn that the crew repaired the sluice gate, then stopped work again because two months of wages remained unpaid. Keep the pass clearing separate and preserve its practical limit. A pedestrian could get through, but a wagon could not. Require evidence for each claim. Do not equate similarly named crews at different sites or invent an exact time for an interval-only change.

#### Map events and synchronized captions

**Implemented in both author panels.** [Simulation replay](../public/scripts/multihog/simulation-replay.js) builds a shared schedule from retained evidence, with or without a cached account. Exact minutes group into seek stops, including minute zero. Untimed cues have a presentation position, a hollow timeline marker and a **During this interval** caption. Legacy ticks without clock bounds use ordered stepping. Selecting a timeline marker pauses and opens its evidence. The caption strip stays readable when an event cannot be placed.

[Committed activity](../src/multihog/simulation-activity.js) records a point per affected site when available, within the existing evidence budget. [World chart](../public/scripts/multihog/world-chart.js) uses recorded points and route fractions for badges. Older records can use a matching site ID from the current chart with a **Current-map reference** label. Where a location was removed and no point survives, only the caption appears. Confirmed road clashes can use crossed swords. Site diffs alone support factual change cues.

The [utility executor](../src/multihog/utility-generation-executor.js) sanitizes beats before returning the existing Map Studio response. The reader checks the response again and resolves local references against event IDs from the submitted tick. A filtered account can caption its own references, and a complete account takes priority where they overlap. Playback freezes those selections at the start of each tick. A delayed account can join a later playthrough. The simulation neither waits for the account nor receives its captions.

Run the extension's `chronicle-reader.test.js`, `world-library-ux.test.js` and `world-simulation-panel.test.js`, and the Jest `world-simulation.test.js`, `manual-evolution.test.js` and `multihog-utility-generation.test.js`. They cover committed site-only evidence, recorded and fallback locations, cue validation, grouped undo and redo, simultaneous events and the handoff to a queued site-only tick. Pending contributor check: watch the Salt Port repair and walkout without opening the Chronicle, then open the gate cue's evidence.

**Historical regression case, fixed in `a8b323ad4`.** At `d05b8c887` the following case failed. Give [simulation-replay.js](../public/scripts/multihog/simulation-replay.js) a positive-duration activity with no legs and one `changed` event at a known site. [simulation-activity.js](../src/multihog/simulation-activity.js) records a site ID and label for the map diff, generally without a point or exact minute. `replayable` requires a leg or an in-range endpoint event. Even if the button were enabled, `simulationSceneAt`, event stepping and holds at that revision use timed events. [chronicle-reader.js](../public/scripts/multihog/chronicle-reader.js) returns only prose and sources to the card. [world-chart.js](../public/scripts/multihog/world-chart.js) draws dots with hover titles. No part of this path turns a repair into a visible replay caption.

**Isolation is a release condition.** Never add reporting text, tools, output fields or extra reasoning to the Evolution prompt. Never feed an account, icon, priority or history summary back to the Narrator, World Evolution, World Currents, lore, memory or map. Reuse server provider resolution and generation profiles, with a distinct selectable profile and a matching Prompt Library entry. No world mutation tools. No dependency from simulation completion to visualization completion.

**Implementation sequence for reference**

1. **Make local events playable without inference.** Build a shared presentation schedule from retained activity. Include successful material site changes and confirmed encounters as well as transit. For a known site with only a generic update, say that details are unavailable. Group uncovered changes by place into a modest factual cue, using names and supported outcomes. Keep ambiguous removals neutral. Do not animate failed attempts, skipped ticks, bookkeeping, missed crossings or quiet intervals. A truly empty tick needs no play control.
2. **Resolve map anchors.** For new steps capture each affected site's finite world coordinates once, keyed by site ID from the same world geography used for transit. Include sites with no road traffic. Pass only the touched subset into compact job activity, respect its size limit and preserve existing transit evidence ahead of optional new points. Extend `replayGeography` to include those sites. For older events use the matching ID on the surrounding author chart if available and label it as a current-map reference. Never resolve by label. Use recorded route fractions for road encounters. If unplaced, keep the caption and timeline entry without a guessed pin. Preserve partial-history notices.
3. **Extend the existing writing pass.** Update `chronicleSystemPrompt` in [gameplay-prompts.js](../public/scripts/multihog/gameplay-prompts.js), its [Prompt Library entry](../public/scripts/multihog/prompt-registry.js), the [utility intent](../src/multihog/utility-intents.js) and the reader together. Keep the existing Map Studio request and opt-in behavior. Return prose and optional beats in one response per batch. Do not add a second inference call per location, cue or replay. Prior records help explain context but cannot generate fresh events. Allow only the current place's numbered evidence as sources.
4. **Connect the reader to playback.** Keep validated beats with the panel's existing account cache, separate from committed activity. Resolve request-local place keys and numeric references against the exact submitted groups before caching. Bind to the owner, tick, evidence version, audience and selection. Use event IDs for playback, never display labels or a place ordinal from a different request. Discard stale responses after navigation, undo or evidence changes. A filtered account cannot replace the complete tick. Apply eligible cues only to their matching events and retain factual coverage elsewhere.
5. **Use one schedule for every control.** In [independent simulation](../public/scripts/multihog/world-simulation-panel.js) and [campaign simulation](../public/scripts/extensions/multihog/src/ui/panel/world-simulation.js), pass the reader's cue lookup and tick identity to playback. Replace the transit-only eligibility check for cards, **Follow new ticks**, queue admission and **Jump to latest**. Queue tick identities with their activity and resolve cues when each tick starts. Freeze the schedule for that playthrough. If writing finishes mid-play, make the new interpretation available on replay without shifting the running clock. **Play tick** never starts inference or waits on it.
6. **Draw and navigate.** Use the schedule in scene construction, the scrubber, previous/next, site selection, event holds, traveler filtering and reduced-motion stepping. Rebuild the same visible state on seek in either direction. Returning to live clears all temporary cues. Keep the chart at the user's pan, zoom and territory selection.

**Example of the implemented response format.** Preserve `places[].key`, `prose` and `sources`. In this fixture, current record 1 documents the repair and record 2 documents the walkout. The order of the beats suggests how to present them. Neither record establishes an exact minute.

```json
{
  "places": [{
    "key": "p0",
    "prose": "The night crew repaired the sluice gate at Salt Port. At dawn the six cutters put down their tools again. They were still owed two months’ wages.",
    "sources": [1, 2],
    "beats": [
      {
        "sources": [1],
        "title": "Sluice gate repaired",
        "caption": "The night crew replaced the hinge pin and cleared the loading steps.",
        "icon": "hammer",
        "effect": "pulse",
        "prominence": "normal"
      },
      {
        "sources": [2],
        "title": "The strike resumes",
        "caption": "Six cutters stopped work at dawn, still owed two months’ wages.",
        "icon": "raised-hand",
        "effect": "badge",
        "prominence": "high"
      }
    ]
  }]
}
```

**Validation and fallback.** Use the existing utility response boundary for validation before publishing or persisting model-derived cues. The server must resolve authoritative evidence itself before any durable publication. Validate each batch in `readChronicle` against the submitted request. Accept prose-only responses. Reject invalid beats individually and preserve valid prose, siblings and factual cues. Suggested limits are three beats per place, 24 generated beats per tick, 60 characters per title and 180 per caption. Keep overflow accessible in grouped factual entries. Deduplicate identical sources and merge transit annotations with their existing event. Never replay a journey or clash twice.

Map small, locally defined icon, palette, effect and prominence choices to accessible visuals. Start with a badge, pulse or highlight plus a text caption. Use a neutral marker for unfamiliar developments. Leave the model free to describe events such as shared dreams without adding gameplay operations. Similar dreams at two sites alone do not justify a causal arrow or spreading wave. Require committed evidence for movement, clashes, deaths and quantities. Ignore model-supplied coordinates, clock values, markup, resource URLs and executable content. Render all text literally. Mark AI interpretations and link back to recorded events. Valid references alone cannot prove the prose true.

**Timing and presentation**

- Keep exact minutes fixed. Use finite time checks, including minute zero. Never coerce missing time to zero. Split claims spanning different exact times into separate cues or use factual events. Group simultaneous developments into one seek stop with independently readable captions.
- Keep a separate presentation position for untimed beats. Use the suggested sequence within a place, respect supported ordering, break ties with stable recorded order and distribute groups through available playback space. Distinguish approximate markers on the scrubber and label their captions **During this interval**. Do not attach the cursor's clock time to such a claim, infer cause from display order, or write a synthetic timestamp into evidence. For an interval without usable bounds, offer ordered event stepping without a fabricated clock.
- Add focusable markers to the timeline. Hover or focus previews a title. Activation seeks to the cue and pauses. A pulse or badge should appear beside the relevant place with a short readable callout. Show the caption in a stable strip inside the map as well, including for offscreen or unplaced events. Keep the map stationary. Let the reader open the linked evidence without losing their place.
- Use bounded display windows and brief reading holds so captions survive fast playback and low frame rates. Process every crossed stop, including the first and last. Group crowded markers, stack simultaneous captions with an accessible count and avoid covering site labels. Reduced motion uses static badges and explicit stepping. Preserve the existing visual treatment in both themes. **All travelers** includes local events. Following a single traveler narrows cues to supported links to that traveler.
- Confirmed clashes can use crossed swords and a factual outcome at the recorded site or crossing. Never infer combat from damage alone. Rich battle cards and individual casualty histories remain separate work.

**Acceptance gate for this pass**

| Fixture | Required result |
| --- | --- |
| Salt Port repairs and strike, Hamlet spoilage, no journeys | Both panels offer **Play tick**. The map shows distinct local developments with visible captions and annotated stops. Selecting the gate cue opens its evidence. No generated minute appears in history. |
| Same tick with inference off, delayed, malformed or missing one place | Factual site pulses and captions still work. A late account changes only a subsequent playthrough. No extra inference on seek or replay. |
| A timed arrival, simultaneous road clash and untimed local changes | One clock, correct fixed positions, no duplicated arrivals, no skipped captions at 4×. Scrubbing back restores earlier markers. A site-only tick can follow a travel tick in continuous playback. |
| Renamed or removed site, duplicate names, old activity with no point, partial record | Preserve recorded identity, label current-map fallback and show an unplaced caption when needed. Never guess a location or describe absent evidence as a quiet tick. |
| Foreign source, filtered account, undone tick, stale response, rejected operation | No leaked, resurrected or fabricated markers. A bad cue cannot erase a valid account. |
| Quiet step, unknown timing, reduced motion | Quiet steps stay quiet. Eligible events remain navigable without invented timestamps, autoplay or motion. |

Extend `chronicle-reader.test.js`, `world-library-ux.test.js`, `world-simulation-panel.test.js`, `world-simulation.test.js` and `manual-evolution.test.js` with deterministic fixtures for these cases. Compare Evolution messages, tools, receipts and committed facts with interpretation enabled and disabled. A contributor play session should verify that someone can describe the gate repair and walkout from playback alone, without scrolling down to the Chronicle.

#### Later work on unattended writing

**Deferred.** Saving a requested account does not require a continuous background writer.

- Use persisted pending status on the derived record or an existing compatible server job queue. Claim after commit with a bounded lease, retry count and backoff. Deduplicate by owner, source step, evidence revision, audience and prompt version. Cancel obsolete work after undo, pruning or opt-out. Recheck all keys before publishing. Failed output leaves the factual rendering intact.
- Prefer gameplay and simulation requests. A low-priority call already running on a single inference slot can still delay the next request. On shared single-slot or unknown capacity use on-demand or idle-only dispatch with cancellation where supported. Recommend a separate endpoint for uninterrupted continuous playback. Do not promise zero resource contention. Measure queue delays and token usage.
- Supply only allowlisted committed excerpts, changed values, event-time labels, participant references and existing explanations necessary for this batch. Treat text as untrusted evidence. Exclude rejected attempts, private reasoning, unrelated maps, transcripts and full character sheets. Split oversized input at event boundaries and signal omissions. Never silently omit the other side of a clash.

**Exit check for unattended writing.** Restart during an outstanding request and verify that recovery publishes at most one eligible account without delaying the next simulation commit.

### 6. Paint the World Map during ordinary play

Start with committed background World Evolution and its journeys. Do not mine chat text or silently expand to every Narrator, Map Updater or editor mutation. Reuse existing campaign settings for the opt-in. When disabled, stop new background presentation work and clear player overlays. Author simulation remains independently usable. Mark the beginning of available coverage when enabled partway through play.

1. Trace the existing player projection, observations, discovery and travel contact at implementation time. Write a visibility matrix for names, positions, paths, times, subjects, outcomes and causes. Knowing a site exists does not reveal what happens there. If there is no evidence the player learned a fact, omit it. Start with positively observed cases even if that means a sparse map.
2. Filter on the server **before** serialization, summarization, counts, significance ranking and agent input. Use separate audience-specific evidence, references and caches. Never summarize an omniscient account for the player. A private casualty cannot leak through a title, animation, tooltip, hidden DOM, count, citation, route endpoint or response metadata.
3. Distinguish occurrence time from discovery time. Use only observed segments and last known positions. Do not extrapolate hidden travel. Show a later report as learned later, without granting continuous tracking. Keep player evidence distinct from GM knowledge on switch, reload, character change and branch restore. Drop stale requests and pending accounts on visibility changes.
4. On opening the map show visible developments since the last acknowledged view. Use a per-user, chat UUID, character and audience scoped cursor, with a separate discovery sequence for late news. Advance it on explicit acknowledgement or completed viewing, never on a background poll. Keep incomplete coverage visible. No browser campaign snapshots. Do not let an author replay mark player events as read.

**Exit check.** Seed a known village, an unseen assassination there and a privately traveling witness. Player output and model input must be indistinguishable from the equivalent visible history without the hidden events. Later reveal only a report of the death. Verify the witness, attacker and route stay hidden. Check disabled mode and ordinary chat startup with no provider available.

## Verification and release gates

| Area | Automated evidence required |
| --- | --- |
| Capture and persistence | Extend world simulation, manual evolution, job summary, transit and storage suites. Include no-op clock writes, transient changes, same-tick departure/arrival, stale revisions, failed commits, grouped undo/redo, unrelated scope, retry after lease expiry, compaction, oversized evidence, pruning, migration, deletion and restart. |
| Semantics | Include missed crossing, trade, cargo transfer, actual clash, Champion saved versus killed, anonymous losses, held contact, renamed/missing endpoints, route edit, duplicate names and an unfamiliar noncombat event. Check exact facts and explicit unknowns. |
| Access and isolation | Exercise both HTTP surfaces, cross-user denials, stale scope/variant, late observations, player/GM switching, malicious event text, forged citations, invalid cues, stale worker results and disabled inference. Assert no presentation fields enter production simulation prompts or exported packages. |
| Playback and presentation | Unit-test the pure scene-at-time calculation with a fake clock, forward/reverse progress, gaps, skip, reduced motion, refresh during playback, ordered continuous backlog, listener cleanup and unchanged static preview callers. Check formatter output for human names and absent raw IDs. |
| Cost and reliability | Record bytes per tick, pruning frequency, read and commit latency, frame computation cost, provider wait, batch size, queue depth and fallback rate over several world sizes. Compare against the same cases without visualization. Tune limits before enabling automatic inference. |

Run the relevant Jest files under Node 24.19 or later in the 24 series, including `world-simulation.test.js`, `world-simulation-controller.test.js`, `manual-evolution.test.js`, `map-transit.test.js`, `job-commit-summary.test.js` and the new evidence, projection and worker suites. Run the full extension Vitest suite and ESLint on changed JavaScript. Follow [repository validation rules](../AGENTS.md). Use a CLI dyno only with explicit opt-in for simulation behavior, never for presentation. Automated contracts do not establish visual readability. Reserve visual assessment for the contributor's own play session.

**Contributor acceptance exercise.** Run the Brine Coast for two eight-hour steps. Identify the traveler and destination without expanding diagnostics. Follow one entity across the map, pause at an encounter, inspect its outcome and replay it. Repeat after six more steps and a restart. Once Stage 6 is implemented, compare the ordinary map before and after learning a fact. Record any question the screen cannot answer and trace it to missing evidence, projection, wording or rendering.

Return to the [current status and next step](#current-status-and-next-step) for the active milestone. Keep the player guide, this plan's shipped-status notes and any changed Prompt Library entries synchronized in each implementation change.
