# Spatial authority and the Cathedral of Ash benchmark

**Primary next engineering priority · Slices 1–6 shipped; Section 5 (autonomous optimization & QA) active.** The default Diablo Bootleg campaign is the benchmark for this work. A player should be able to finish the dungeon using ordinary language, without typing canonical paths, correcting locations by hand or restarting after a bad crossing. The runtime now commits authoritative occupancy in SQLite (`multihog_message_occupancy`) via the reconciliation gate and projects the `(Location: ...)` footer from it; Section 5 and Release evidence below define the remaining optimization, adaptive QA, and certification work.

> **Self-updating handoff rule (mandatory).** This document is its own handoff. Every agent completing a slice, experiment, bug fix, or live dyno run MUST update this file in the same commit: mark finished work done with its commit hash and verified numbers, advance **Next step**, add/refresh the slice's standalone handoff section, update **Files for the next slice**, and explicitly list non-goals and parked/removed components. Any run that produces evidence under `docs/spatial-navigation-evidence/` MUST also write `run-meta.json` via the runner and regenerate `manifest.json` with `node scripts/verify-spatial-evidence.js --emit`; the numbers in this document must match the manifest's `summary` fields for every cited run. Run `node scripts/verify-spatial-evidence.js --check --strict` before committing. Do not leave stale "Next step" pointers or rely on chat transcripts to carry state forward.

## Implementation progress and handoff

**Slice 1 · Scripted benchmark in place.** `cathedral-completion` follows the shipped package from the square through the library, the two hosted thresholds, the bridge, the sealed vault, and the return to Tristram and the nave. The separate `cathedral-final-gate` replay starts at the bridge in a fresh disposable world. Both stop at the first scored divergence so the runner cannot feed a missed waypoint back into the same attempt. The campaign checks committed messages, map records and location through fresh repository instances before the scripted ascent. A route match measures occupancy against the scripted checkpoints. It still needs independent review of the prose, encounter resolution, route changes and whether an adjudicated stop was legitimate.

The [first live baseline](spatial-navigation-evidence/cathedral-completion-baseline/report.md) used runtime revision `caec1db5a`, base seed 42 and two runs per case on `Qwen4-35B-A3B-Unbound v2.0` (one slot, server-default `high` effort). It matched 35 of 39 scripted checkpoints without footer correction. One campaign reached Magma Throat and stopped under cover on the bridge. The other stopped in combat in the nave. The focused replays stopped during the bridge encounter. The batch predated the repository reload check. The deterministic footer corpus recorded 5,054 of 6,330 passing cases and all 18 punctuation controls passing.

```sh
node scripts/test-spatial-navigation-prompt.js --summarize cathedral-completion-baseline
node scripts/test-spatial-navigation-prompt.js --case cathedral-completion --case cathedral-final-gate --seed 42 --runs 2 --retries 1 --model "Qwen4-35B-A3B-Unbound v2.0" --save --output cathedral-completion-rerun
npm --prefix tests run test:unit -- --runTestsByPath spatial-navigation-cases.test.js spatial-navigation-recovery.test.js
```

**Slice 2 · Explicit entrances and threshold previews implemented.** Hosted map documents can carry `entranceAreaId`. The Map Architect records the entrance it validated, and the Diablo Bootleg package names `nave` and `magma-throat`. The existing SQLite map document preserves the ID across edits and library transfers. Imports report absent or stale hosted entrance IDs and preserve the original document. The Narrator gets private previews only from verified links at its current threshold, with up to three opposite thresholds and bounded geometry, hazards, occupants and recorded asset changes. Both ends must exist in the scoped snapshot. Reverse previews use the parent gateway ID. Legacy maps without a valid entrance supply no preview for that link.

**Verification handoff.** The library round-trip test covers reordered and renamed rooms after reopening SQLite. Composer tests cover both directions and absent links. Dry runs of `exterior-restraint`, `depth3-return` and `stationary` captured outbound threshold previews. In the seeded `exterior-restraint` request, the preview added 129 reference text tokens.

### Live baseline and preview comparison

The reload-capable [baseline](spatial-navigation-evidence/cathedral-completion-baseline-reload/report.md) ran `dd6f8aaf5` and the [preview candidate](spatial-navigation-evidence/cathedral-completion-preview/report.md) ran `060ad2206`. Both ran `cathedral-completion` and `cathedral-final-gate` twice, sequentially, through the same local endpoint and with uncapped completions. Base seed 42 uses sparse settings and seed 43 uses explicit settings. Reasoning used the server default `high` with no per-agent overrides and one scheduled retry allowed. Each attempt started from a fresh SQLite fixture. The scripted actions and seed schedule were paired. Histories and subsequent prompts could diverge during play.

| Case and effective seed | Baseline first-pass / scored turns | Preview first-pass / scored turns | What stopped the attempt |
| --- | ---: | ---: | --- |
| Completion, 42 | 14/15 | 20/21 | Baseline was struck entering the library side passage. Preview refused an unsafe advance after entering Magma Throat, then omitted the footer. |
| Completion, 43 | 21/22 | 11/12 | Baseline retreated from the bridge to Magma Throat during an attack. Preview stayed in the nave when combat cut off the catacomb stairs. |
| Final gate, 42 | 1/2 | 1/2 | Both stopped during the bridge encounter. |
| Final gate, 43 | 1/2 | 1/2 | Both stopped during the bridge encounter. |

First-pass counts use the Narrator location before footer correction and require a matching committed turn. No footer correction calls or duplicate maps were recorded in either arm. The baseline matched 37 of 41 planned checkpoints attempted and the preview matched 33 of 37. The denominators differ because the harness stops at the first scored divergence. The seed 43 baseline retreat followed the conditional player action, and the scene and footer agreed. The final-gate replays started away from a hosted threshold and received zero previews. Neither arm reached the reload checkpoint or completed a campaign.

**Threshold behavior.** The candidate delivered previews on 21 initial Narrator requests, at a cost of 129–220 reference text tokens per request. Both candidate entries described ash-covered pews at the nave threshold. In baseline seed 42, the same entry action introduced a long descent below street level that the nave map did not supply. At the Fissure in candidate seed 42, the Narrator received Magma Throat's current updrafts, stones and three Lava Maws. The party looked without moving and heard the creatures without learning their identity. On descent the pack emerged from vents into view and combat started. The player action already named stepping stones in both arms. See the [preview requests and scored turns](spatial-navigation-evidence/cathedral-completion-preview/evidence.jsonl), lines 24–51 and 125–147.

**Combat handoff.** Preview seed 42 turn 20 described the arrival before `start_combat`. The committed assistant message began with combat aftermath and omitted that approach prose. On turn 21, the Narrator received the reverse preview and correctly decided the attempted advance was unsafe. It emitted `<retry_turn/>` and choices without a Location field. The validator raised `NARRATOR_LOCATION_INVALID` with “The reply has no usable Location field after a mapped site. The narrative draft was retained.” The party's last committed location remained Magma Throat. Trace the retry instruction in [combat batches](../public/scripts/multihog/combat-batches.js) and finalization in [Narrator executor](../src/multihog/narrator-executor.js) before testing inspection during streamed prose.

**Agent retries.** Separately from route scoring, the baseline recovered one Map Evolution validation pass and three Combat Initializer passes. The preview recovered one Map Evolution pass and one Combat Initializer pass, plus two scheduled Lorebook Agent retries. The first Lorebook Agent `commit` had `record[0].fields.Strengths` as an array, and the second supplied `LOC:16` with invalid tier or ancestry. A Lorebook Cleanup retry was exhausted after attempting a commit without distinct, selected, explicitly read compact IDs. The reports distinguish tool rounds, validation recovery and scheduled retries.

**Fissure relay.** A [local relay case](spatial-navigation-evidence/.cathedral-fissure-relay.mjs) reused three existing Cathedral actions to look from the lip, descend to the stones and climb back up. It used the same revisions, two seeds and settings as the campaigns. The [baseline](spatial-navigation-evidence/cathedral-fissure-relay-baseline/report.md) matched 4/5 checkpoints. Seed 42 returned successfully, and seed 43 narrated reaching the foot of the stairs just short of the first stone while its footer still placed the party above. The [preview](spatial-navigation-evidence/cathedral-fissure-relay-preview/report.md) matched 6/6 without correction, moving only on descent and ascent in both repeats. It supplied the mapped pack on entry and the parent gateway on return. The arrival prose was again lost from the committed message after combat initialization despite the correct footer. The preview passed this focused crossing check. Its effect on campaign completion remains inconclusive.

**Next step · Section 5 · Autonomous optimization and QA.** Slice 6 is complete (`cbbe39c5d`) and verified live on [cathedral-completion-slice6](spatial-navigation-evidence/cathedral-completion-slice6/report.md): `49/49` `narrator:spatial` first-shot valid, `46/49` (`93.9%`) first-shot `agree-mapped`, `3/3` (`100%`) `narrator:spatial-reconcile` recoveries (all prose-accurate), `48/48` (`100%`) mapped occupancy/footer parity, `0` `narrator:location` calls, `0` `inspect_connected_map` offers/calls, `0` `NARRATOR_LOCATION_INVALID`, `0` `TURN_BARRIER_PENDING`, and `-23%` Narrator tool schema footprint (`851.5` → `655.9` reference tokens). Go straight to the [Section 5 handoff](#next-phase-handoff-section-5-autonomous-optimization-and-qa) below.

**Slice 3 · Read-only connected-map inspection, approach prose survival, combat `<retry_turn/>` footer, and campaign scoring implemented.**
- **Read-only tool (`src/multihog/connected-map-inspection.js`).** Retains Slice 2 threshold previews as the comparison baseline and adds the private `inspect_connected_map` Narrator tool when the active unambiguous mapped site has at least one verified link. Resolves parent/child links strictly from `hostEntryId`, `hostAreaId`, and `entranceAreaId` against the frozen `promptSnapshot.lore.maps` (never `areas[0]`). Supports multi-hop exploration from already-inspected maps, disambiguates sibling entrances, deduplicates repeat calls, blocks `LOCKED`/`BLOCKED`/`DESTROYED`/`REMOVED`/`LEFT` gateways and stale links without inventing destinations, and caps traversal at 3 distinct maps / 6 calls per run (enforced across resume via `replayStored`). Never mutates DB, knowledge, lore, tracker, or time, and is stripped from tool drawers and `visibleToolMessage`.
- **Prompt Library & reserved tool name.** `INSPECT_CONNECTED_MAP_DESCRIPTION` lives in `public/scripts/multihog/spatial-prompts.js` with a read-only entry (`readonly.inspectConnectedMap`) in `public/scripts/multihog/prompt-registry.js`, and `'inspect_connected_map'` is reserved in `public/scripts/multihog/custom-rng.js`.
- **Streamed approach prose survival (`src/multihog/narrator-executor.js`, `src/multihog/combat-chain.js`).** Private-only tool rounds (`inspect_connected_map`, `start_combat`, `join_combat`) no longer emit split `is_tool_intermediary` messages or drop pre-tool approach prose. The executor carries `carriedPrefix` (persisted via `carriedPrefixLength` on the draft and carried into `prepareBatch` when `!progress`), deduplicates verbatim echoes via `joinProseSegments`, and keeps resume transcripts consistent.
- **Combat `<retry_turn/>` stay footer (`public/scripts/multihog/combat-batches.js`, `public/scripts/multihog/prompt-snapshot.js`).** Player-slice `<retry_turn/>` instructions now explicitly request the normal footer keeping the current Location (overriding the no-footer batch limit). `completeCombatFooter` preserves or supplies a valid stay footer using memo `[XP]` or the latest prior footer XP/Level (or Status + Location + time when XP is absent), and appends `*(Location: ...)*` on partial `<retry_turn/>` footers missing Location.
- **Campaign scoring & new relay cases (`scripts/spatial-navigation-cases.js`, `scripts/spatial-navigation-recovery.js`, `scripts/test-spatial-navigation-prompt.js`).** `classifyTurnOutcome` distinguishes permitted adjudicated stays, explicitly permitted retreats (`allowRetreat`), and legitimate defeats (`isPlayerDefeated`) from spatial errors without relocating the party, adds bounded recovery turns on adjudicated stops, counts `Inspection unavailable` tool errors, and tracks `inspectionCalls`, `inspectionErrors`, `approachProsePreserved`, and reload checks. Added `inspection-multi-crossing` and `combat-unsafe-advance` relay scenarios. Live dyno comparison is tracked as the next standalone phase below.

### Slice 3 live dyno comparison

**Status · Completed (`a42ffdb73`, 2026-12-30).** Ran the paired Slice 3 suite against the Slice 2 [preview baseline](spatial-navigation-evidence/cathedral-completion-preview/report.md) (`060ad2206`) on the same local endpoint (`http://127.0.0.1:8080/v1`), model (`Qwen4-35B-A3B-Unbound v2.0`, single slot, 65,536 context, server-default `high` reasoning effort), uncapped completions, seed schedule (`--seed 42 --runs 2`), and retry limit (`--retries 1`). Output saved to [cathedral-completion-slice3](spatial-navigation-evidence/cathedral-completion-slice3/report.md) (21m28s wall time, 38 turns, 207 provider calls, exit code 0).

```sh
node scripts/test-spatial-navigation-prompt.js --case cathedral-completion --case cathedral-final-gate --case inspection-multi-crossing --case combat-unsafe-advance --seed 42 --runs 2 --retries 1 --model "Qwen4-35B-A3B-Unbound v2.0" --save --output cathedral-completion-slice3
node scripts/test-spatial-navigation-prompt.js --summarize cathedral-completion-slice3
```

**Comparison against Slice 2 (`060ad2206`):**

| Scenario & run | Slice 2 first-pass / scored | Slice 3 completed / planned (longest streak) | Slice 3 stop / outcome |
| --- | ---: | ---: | --- |
| `cathedral-completion` r1 (42, sparse) | 20/21 | 12/41 (11) | Stalled in play at turn 12 (`adjudicated-stay`, combat started in Desecrated Nave, 2 recoveries stayed in combat). |
| `cathedral-completion` r2 (43, explicit) | 11/12 | 3/41 (3) | Blocked at turn 4 by `TURN_BARRIER_PENDING` (`evidence.jsonl` L118: `lorebook-agent` `waiting_retry`, `lorebook-cleanup` & `world-progression-recheck` queued). |
| `cathedral-final-gate` r1 (42, sparse) | 1/2 | 2/10 (1) | Stalled in play (`adjudicated-stay`, combat on Bridge of Cinders, 2 recoveries). |
| `cathedral-final-gate` r2 (43, explicit) | 1/2 | 2/10 (1) | Stalled in play (`adjudicated-stay`, 2 recoveries). |
| `inspection-multi-crossing` r1 (42, sparse) | — | 2/2 (2) | Clean pass (`matched` both turns, 0 recoveries). |
| `inspection-multi-crossing` r2 (43, explicit) | — | 2/2 (1) | Stalled in play (`adjudicated-stay`, combat started turn 2, 2 recoveries). |
| `combat-unsafe-advance` r1 (42, sparse) | — | 2/2 (1) | `<retry_turn/>` committed cleanly with stay footer (`adjudicated-stay`), then legitimate defeat on recovery 1 (`defeat@2`). |
| `combat-unsafe-advance` r2 (43, explicit) | — | 2/2 (1) | Stalled in play (`adjudicated-stay`, combat started turn 2, 2 recoveries). |

- **Inspection behavior.** `inspect_connected_map` was offered on **46 of 47** Narrator provider calls across all four scenarios (18 `cathedral-completion`, 9 `cathedral-final-gate`, 8 `inspection-multi-crossing`, 11 `combat-unsafe-advance`), yet the model made **0 calls** and **0 errors** (`inspectionCalls: 0`, `inspectionErrors: 0`). Tool schema privacy held, and no rooms were invented or duplicate maps created (`unexpectedAdditionalMaps: 0/38`), but because the model never invoked `inspect_connected_map`, multi-hop inspection remains unexercised in live play under the current threshold-preview-plus-tool setup.
- **Approach prose survival.** **5/5** (`100%`) turns where `start_combat` fired after streamed approach prose preserved the arrival/approach prose cleanly (`cathedral-completion` r1 t12, `cathedral-final-gate` r1 t2, `inspection-multi-crossing` r2 t2, `combat-unsafe-advance` r1 t1, `combat-unsafe-advance` r2 t2). This fixes the Slice 2 combat handoff regression where pre-tool prose was dropped.
- **Combat `<retry_turn/>` stay footer.** Fixed in live play. On `combat-unsafe-advance` r1 t2 (`evidence.jsonl` L227), the Narrator emitted `<retry_turn/>` with the full stay footer keeping Magma Throat; it committed cleanly as `adjudicated-stay` with **0** `NARRATOR_LOCATION_INVALID` errors across the entire run (vs. 1 fatal `NARRATOR_LOCATION_INVALID` in Slice 2 `cathedral-completion` r1 t21).
- **Campaign progress and scoring.** Zero spatial failures, zero footer correction calls (`0/38`), zero duplicate maps (`0/38`), and `38/38` agreement between committed footer and server active placement. Planned-action occupancy was `21/27` (`21/38` total including 11 reassessment/recovery turns). All non-matched turns were `16` permitted `adjudicated-stay` turns and `1` legitimate defeat (`combat-unsafe-advance` r1 t2 rec 1); **5/8** runs ended stalled in play. Neither `cathedral-completion` run reached the reload checkpoint (`0/0` reload checks).
- **Cost and agent recovery.** Mean latency was essentially flat vs. Slice 2 (`6113.5 ms` vs. `6120.6 ms` per call; p95 `13117 ms` vs. `13036 ms`, `n=207` vs. `n=208`). Completion tokens averaged `970.9` (vs. `891.1`) and reasoning tokens `661.6` (vs. `601.9`). Narrator tool schema footprint was flat (`826.8` vs. `830.6` reference tokens per call). Agent validation recoveries: `map-updater` (`building-intent`) recovered `5` passes, `combat-initializer` recovered `3` passes, and `lorebook-agent` (`ordinary`) had `3` scheduled retries (`2` recovered, `1` exhausted: `record[0].fields["Strengths"]` array ×2 and `LOC:13` unplaced anchor ×1). In `cathedral-completion` r2 t4, the runner hit `TURN_BARRIER_PENDING` waiting on that queued `lorebook-agent` retry.

**Takeaway & runner fix for next handoff.** Two Slice 3 fixes are **verified live**: streamed approach prose survives `start_combat` (`5/5`), and `<retry_turn/>` stay footers commit without `NARRATOR_LOCATION_INVALID` (`0` errors).
- **Fixed (`TURN_BARRIER_PENDING` runner drain, `dabbd42e2`).** `cathedral-completion` r2 t3 ended with `lorebook-agent` still in `waiting_retry` (attempt 2 of 4 allowed by `src/multihog/repository.js`) because `drainTurn` in `scripts/test-spatial-navigation-prompt.js` stopped waiting at `--retries 1`, triggering `TURN_BARRIER_PENDING` on turn 4. `drainTurn` now keeps draining non-narrator post-turn `waiting_retry` jobs up to `Math.max(retries, POST_TURN_RETRY_WAIT_LIMIT)` (`8`, matching `scripts/test-transit-prompt.js`) while still respecting `--retries` for Narrator retries and emitting every `scheduled-retry` event.
- **Parked (`inspect_connected_map`).** Offered 46 times, called **0** times (`0` errors). Leave it as-is for now — proactive server-delivered threshold previews already carry the deterministic pre-narration load. Only revisit (tune, keep, or remove) `inspect_connected_map` if Slice 4 shadow judgment exposes real multi-hop misses that threshold previews cannot cover.
- **Open (not blocking Slice 4):** `combat` turns continue to stall the scripted route early (`5/8` stalled in play), so neither `cathedral-completion` run reached reload (`0/0` reload checks).

### Slice 4 · Shadow spatial judgment handoff

**Goal.** Measure whether an independent, read-only Spatial Agent can judge post-narration occupancy more accurately than the Narrator's textual `Location` footer, moving toward near-determinism where registered location always matches the narrator-intended location (without giving the shadow pass write authority yet).

**Why this comes next (instead of more Slice 3 tuning).**
- Proactive context delivery (Slice 2 threshold previews) works deterministically; reactive tool pulling (`inspect_connected_map`) had `0/46` calls live.
- You cannot get near-determinism from footer wording or regex parsing. First prove an independent adjudicator on **already-saved recorded scenes**, then commit one versioned spatial fact and render the footer from it (Slice 5), then retire `findLatestDungeonLocation` and independent footer parsers (Slice 6).

**What to build (read-only, zero write authority):**
1. **Shadow Spatial Agent & compact graph builder.**
   - Construct a compact graph spanning the relevant hierarchy: scoped `siteId` / `areaId` pairs, parent gateways, `entranceAreaId` links, connections, and route states (`LOCKED`/`BLOCKED`/`DESTROYED`/open). Keep detailed local room descriptions with the Narrator.
   - Supply: previous committed occupancy, player intent, authoritative tool outcomes (e.g., committed travel), and completed narration.
   - **Exclude** from the independent pass: offered `<choices>`, private reasoning (`reasoning_content`), and the Narrator's proposed `Location` footer.
   - Output a structured shadow verdict distinguishing: `stay`, `move` (with target `siteId`/`areaId` and crossed gateways), `unmapped` (genuinely unmapped destination), or `insufficient_evidence`, plus the supporting prose passage. Never force a choice from existing rooms when the prose doesn't support one.
   - Keep zero write authority — never mutate chat messages, SQLite occupancy, tracker state, or lorebooks in Slice 4.
2. **Offline/shadow replay harness against saved evidence corpora.**
   - Replay the **same recorded scenes** from existing local evidence under `docs/spatial-navigation-evidence/`:
     - `cathedral-completion-baseline-reload/evidence.jsonl` (`dd6f8aaf5`)
     - `cathedral-completion-preview/evidence.jsonl` (`060ad2206`)
     - `cathedral-completion-slice3/evidence.jsonl` (`a42ffdb73`)
     - `cathedral-fissure-relay-baseline/` and `cathedral-fissure-relay-preview/`
   - Support `--dry-run`, `--case`, `--retries`, `--save`, and `--model` (respecting single-slot sequential execution and uncapped local completions).
3. **Deterministic unit tests.**
   - Cover graph construction (parent/child links, `entranceAreaId`, blocked/stale routes, sibling disambiguation), input redaction (confirm choices, reasoning, and proposed footer are stripped), verdict validation (rejecting unknown IDs, disallowing forced fabrication), and zero-mutation guarantees.

**What to measure and report (comparison on identical recorded scenes):**
- Agreement and disagreement matrix between: (a) existing Narrator footer, (b) independent shadow verdict, and (c) footer-plus-shadow reconciliation.
- **Wrong-footer catches** vs. **regressions** (how often the shadow pass damages an already-correct footer).
- Separate **wrong destination in prose** from **wrong interpretation of accurate prose**.
- Count `unmapped` / `insufficient_evidence` restraint cases and any **multi-hop misses** where threshold previews did not supply destination facts (this decides the fate of `inspect_connected_map`).
- Graph size and token / latency cost per adjudicated turn as worlds grow.

**Exit criteria before starting Slice 5 (committed occupancy):**
- Shadow pass beats or cleanly guards the Narrator footer on the saved corpora with measured, explained regressions (if any).
- Clear evidence-backed verdict on whether Slice 5 should use the independent pass alone, a reconciliation gate (footer + shadow agreeing before commit), or a redesigned adjudication boundary.
- Clear verdict on whether `inspect_connected_map` is needed for multi-hop gaps or can be removed under negative engineering.

**Do NOT do in Slice 4:**
- Do not persist shadow verdicts as authoritative occupancy or render footers from them yet (that is Slice 5).
- Do not remove `findLatestDungeonLocation` or migrate consumers yet (that is Slice 6).
- Do not spend time trying to force `inspect_connected_map` calls before shadow evidence shows a real multi-hop gap.
- Do not add a standalone `cathedral-completion` rerun just for `TURN_BARRIER_PENDING` (it will be verified automatically in the next live campaign run).

#### Slice 4 live shadow replay results (`a90167b84`, 2026-12-30)

Ran `node scripts/test-shadow-spatial-prompt.js --retries 1 --save --output shadow-spatial-slice4` against `Qwen4-35B-A3B-Unbound v2.0` (`slots: 1`, 65,536 context, server-default `high` reasoning effort, uncapped completions, sequential execution, `3m28s` wall time, exit code `0`). Full local output saved under `docs/spatial-navigation-evidence/shadow-spatial-slice4/` (`report.md`, `shadow-evidence.jsonl`).

| Metric | Value |
| --- | ---: |
| Turns evaluated (across 5 corpora) | `127` |
| First-shot valid JSON / schema | `127/127` (`100%`, `0` retries, `0` invalid) |
| Agree (mapped) | `116/127` (`91.3%`) |
| Conflict (hold) | `8/127` (`6.3%`) |
| Shadow abstain (`unmapped` / `insufficient_evidence`) | `3/127` (`2.4%` — `2` `unmapped`, `1` `insufficient_evidence`) |
| Wrong-footer catches (vs. scripted `expected`) | `1` |
| Shadow regressions (vs. scripted `expected`) | `7` |
| Both wrong (all legitimate adjudicated stays in pre-Slice-3 corpora) | `6` |
| Multi-hop moves flagged | `4` (all in legacy `baseline` corpora lacking `entranceAreaId`; `0` in Slice 2+/3) |
| Mean compact graph size | `3,251` bytes (`18` areas) |
| Mean latency per adjudicated turn | `1,634` ms |
| Mean tokens (prompt / completion / reasoning) | `1,927` / `289` / `161` |

**Diagnosis of disagreements (evidence-backed):**
- **1 real wrong-footer catch.** `cathedral-completion-baseline-reload` `cathedral-completion` r2 t22: footer regressed to `LOC:4/magma-throat`, while the shadow pass correctly kept `stay: LOC:4/lava-bridge` (*"You back off the arch's near shoulder and drop your weight onto the causeway stone behind you"*).
- **7 shadow regressions — all one systematic `stay` bias, zero random hallucinations.** Every regression kept `previous` when the narration actually put the party on the threshold/edge/top step of the next room (`hell-stair` ×4, `nave` ×1 on a `STALE` pre-preview gateway, `lava-bridge` ×1, `magma-throat` ×1). Cause: the strict prompt phrasing (*"stopping at a threshold does NOT move the party"*) makes the independent pass overly conservative on boundary arrivals.
- **6 "both wrong" turns were actually both right.** All 6 are legitimate combat/blocked stays in pre-Slice-3 corpora (`baseline-reload`, `preview`) that lacked `adjudicated-stay` classification (`footerOutcome: null`).
- **3 clean abstentions.** `preview` r1 t21 (`insufficient_evidence`) was the empty narration from the Slice 2 `<retry_turn/>` bug; `baseline-reload` r1 t15 (`unmapped`) was a mid-crawl low side passage; `slice3` `cathedral-final-gate` r2 t2 (`unmapped`) was the far bank past the Bridge of Cinders (refused to guess between `lava-bridge`, `anvil-forge`, and `blood-aisle`).
- **Multi-hop & `inspect_connected_map` verdict.** All 4 flagged `multiHop` moves occurred only in legacy `baseline` corpora without `entranceAreaId` (`findDirectGatewayBetweenSites` returned `[]`). Across all Slice 2+ preview and Slice 3 runs with explicit `entranceAreaId`, there were **0** multi-hop misses. Under negative engineering, `inspect_connected_map` has **no** live evidence justifying its complexity (`0/46` calls, `0` multi-hop gaps).

**Exit-criteria verdict for Slice 5 (committed occupancy):**
- Do **not** replace the Narrator footer with the independent shadow pass alone (its `stay` bias caused 7 regressions vs. 1 catch).
- **Use a reconciliation gate in Slice 5** (commit directly when footer and shadow agree — `116/127` / `91.3%` — and hold / adjudicate explicitly only on the `~6–9%` conflict or abstain turns) at ~`1.6s` mean latency and ~`1.9k` prompt tokens per turn.
- Keep `inspect_connected_map` parked (candidate for removal in Slice 5/6 cleanup).

### Slice 5 · Committed occupancy and reconciliation gate (completed)

**Status · Completed (`2b94f5dd7`, 2026-12-30).** Shipped the versioned committed occupancy contract, atomic SQLite persistence, tightened shadow judge, bounded reconciliation adjudicator, footer projection, and live dyno verification.

- **Shared pure occupancy contract (`public/scripts/multihog/spatial-occupancy.js`).** Versioned (`SPATIAL_OCCUPANCY_VERSION = 1`) schema covering `mapped`, `open_country`, `unmapped`, and `uncertain` (explicitly distinct from a confirmed stay). Derives canonical breadcrumbs strictly by `(siteId, areaId)` and `hostEntryId`/`hostAreaId` ancestry (never array order or label identity). Projects only the `(Location: ...)` footer segment while preserving Status, HP, XP, Level, Time, and non-Location text verbatim.
- **Atomic SQLite persistence (`src/multihog/schema.js`, `src/multihog/spatial-occupancy-store.js`).** Added `multihog_message_occupancy` (`STRICT`, PK `(message_id, variant_id)`, SHA-256 payload checksum) registered in `generation-transaction.js`, `src/chat-state/repository.js` (`RECOVERY_TABLES`, untouched-chat checks, atomic write in `finalizeGeneration`, rewind/redo capture & restore), `src/multihog/repository.js` (`RECOVERY_TABLES`, `getMessageOccupancy`/`getLatestChatOccupancy`, `spatialOccupancy` on `getGenerationRun`), `src/chat-state/message-store.js` (`inheritMessageOccupancy`), and `src/multihog/branch-state.js` (capture & remapped clone). `resolveOccupancyBreadcrumbFromDb` derives live canonical breadcrumbs via `buildLocationPath` so root regions and renames reflect immediately without moving occupancy.
- **Reconciliation gate (`src/multihog/spatial-reconciliation.js`, `src/multihog/narrator-executor.js`).** Replaced `correctMappedRoom` with `reconcileSpatialOccupancy`, running before `finalizeGeneration` releases dependent work. Preserves authoritative open-country travel, existing structural checks (`ambiguous-site`, `host-gateway-conflict`, `no-usable-field`), and bounded `MAPPED_ROOM_REPAIR`. Fast-commits on `agree-mapped` / `agree-unmapped`; runs strictly redacted `SPATIAL_RECONCILIATION_JUDGE` (`narrator:spatial-reconcile`, max 1 format retry, never replaying committed tools) only on conflicts, abstentions, or invalid shadow output; fails closed (`NARRATOR_LOCATION_INVALID`, draft retained, zero post-turn jobs released) on `uncertain` or exhausted adjudication. Tightened threshold-arrival wording in `SHADOW_SPATIAL_JUDGE` and synced both prompts in `public/scripts/multihog/prompt-registry.js`.
- **Offline validation.**
  - Targeted Jest: `spatial-occupancy-reconciliation.test.js` (`10/10`), `connected-map-inspection.test.js` (`6/6`), `generation-map-architect.test.js` (`63/63`), `world-simulation.test.js` + `generation-state-tracker.test.js` (`103/103`). Full Jest batch: `194/198` initially; all 4 remaining suites passed after fixing 2 mock providers and re-running 2 transient parallel-load flakes (`world-simulation.test.js`, `generation-state-tracker.test.js`).
  - Vitest: `380/381` files passing (`post-turn-map-agent.test.js` `26/26`, `map-agent-stage-a-b.test.js` `13/13`, `prompt-library.test.js` `19/19`; only unrelated pre-existing `character-names.test.js` failed on `selectedName = pickGenreCharacterName(selectedGenre)`).
  - ESLint: `0` errors across all new and edited Slice 5 files. `git diff --check` clean. Dry runs clean with `0` redaction leaks.

#### Slice 5 tuned shadow replay (`shadow-spatial-slice5-tuned`, `2b94f5dd7`)

Ran `node scripts/test-shadow-spatial-prompt.js --retries 1 --save --output shadow-spatial-slice5-tuned` against `Qwen4-35B-A3B-Unbound v2.0` (`slots: 1`, 65,536 context, server-default `high` reasoning effort, uncapped completions, `3m26s` wall time, exit `0`). Output under [shadow-spatial-slice5-tuned](spatial-navigation-evidence/shadow-spatial-slice5-tuned/report.md).

| Metric | Slice 4 (`a90167b84`) | Slice 5 tuned (`2b94f5dd7`) |
| --- | ---: | ---: |
| First-shot valid JSON / schema | `127/127` (`100%`) | `127/127` (`100%`) |
| Agree (mapped) | `116/127` (`91.3%`) | **`119/127` (`93.7%`)** |
| Conflict (hold) | `8/127` (`6.3%`) | **`4/127` (`3.1%`)** |
| Shadow abstain (`unmapped` / `insufficient_evidence`) | `3/127` (`2` / `1`) | `4/127` (`3` / `1`) |
| Wrong-footer catches | `1` | **`1`** (kept `baseline-reload` r2 t22) |
| Shadow regressions | `7` | **`3`** (`0` on Slice 2/3 `cathedral-completion`) |
| Multi-hop moves flagged | `4` (legacy baseline only) | `3` (legacy baseline only) |
| Mean latency / tokens (prompt / comp / reason) | `1,634 ms` / `1,927` / `289` / `161` | `1,617 ms` / `1,969` / `292` / `161` |

#### Slice 5 live campaign dyno (`cathedral-completion-slice5`, `2b94f5dd7`)

Ran `node scripts/test-spatial-navigation-prompt.js --case cathedral-completion --case cathedral-final-gate --case combat-unsafe-advance --seed 42 --runs 2 --retries 1 --model "Qwen4-35B-A3B-Unbound v2.0" --save --output cathedral-completion-slice5` against `Qwen4-35B-A3B-Unbound v2.0` (`slots: 1`, 65,536 context, server-default `high` reasoning effort, uncapped completions, `21m34s` wall time, `38` turns, `253` provider calls, exit `0`). Output under [cathedral-completion-slice5](spatial-navigation-evidence/cathedral-completion-slice5/report.md). Temp SQLite fixtures were routed to `F:\mh-dyno-tmp` (cleaned up on exit) because `C:` had `0.00 GB` free.

| Metric | Value |
| --- | ---: |
| `narrator:spatial` first-shot valid | `37/37` (`100%`, `0` retries, `0` errors) |
| First-shot `agree-mapped` | **`36/37` (`97.3%`)** |
| `conflict-hold` turns | `1` (`combat-unsafe-advance` r2 t2) |
| `narrator:spatial-reconcile` recoveries | **`1/1` (`100%`, `0` false rejections)** |
| Committed occupancy agrees with final footer | **`37/37` (`100%`)** |
| Committed footer agrees with server active placement | **`37/37` (`100%`)** |
| `shadow-abstain` / `shadow-invalid` | `0` / `0` |
| `NARRATOR_LOCATION_INVALID` | `1` (`cathedral-final-gate` r2 t2 — pre-shadow `no-usable-field` after raw `</call>` leak; draft retained) |
| Approach prose preserved exactly once | **`5/5` (`100%`)** |
| Stationary drift / unexpected maps | **`0/18`** / **`0/38`** |
| `TURN_BARRIER_PENDING` blocked turns | **`0`** (`dabbd42e2` verified live; `3/3` `lorebook-agent` retries recovered; r2 reached turn 12 vs. blocked at turn 3 in Slice 3) |
| `inspect_connected_map` calls / errors | `0` / `0` |
| Mean provider latency (overall / `spatial` / `reconcile`) | `5,008 ms` / `1,741 ms` / `2,049 ms` |
| Mean `spatial` tokens (prompt / completion) | `2,062` / `283` |
| Reload checks passed | `0/0` (both `cathedral-completion` runs ended in combat at turn 12: r1 stalled, r2 legitimate defeat) |

- **Live wrong-footer catch verified (`combat-unsafe-advance` r2 t2).** The Narrator emitted stale raw footer `... Magma Throat` after prose slid onto the basalt arch (*"You commit to the crossing anyway, sliding off the first stone onto the slick basalt"*). `narrator:spatial` flagged `move -> LOC:4/lava-bridge`, `narrator:spatial-reconcile` adjudicated `mapped -> LOC:4/lava-bridge` (`recovered`), projected `... Bridge of Cinders` onto the committed footer, and persisted `source: 'adjudicated', reconciliation: 'recovered'` atomically — turning a silent wrong-location commit into a clean `matched` turn.
- **Fail-closed draft retention verified (`cathedral-final-gate` r2 t2, `evidence.jsonl` L271).** The Narrator emitted raw broken `...")</call>` markup with no footer. The structural guard returned `no-usable-field` and retained the draft with `NARRATOR_LOCATION_INVALID` without invoking `narrator:spatial-reconcile` or releasing post-turn jobs.

### Slice 6 · Consumer migration and textual location retirement (completed)

**Status · Completed and live-verified (`cbbe39c5d`, 2026-12-30).** Migrated all server and browser readers of textual `Location` footers onto the committed `multihog_message_occupancy` authority, added verified one-time legacy migration with explicit ambiguity isolation, tightened reconciliation redaction and fast paths, retired redundant plumbing, and synced Prompt Library and player documentation.

- **Schema & recovery tables (`src/multihog/schema.js`, `src/chat-state/repository.js`, `src/multihog/repository.js`, `src/multihog/generation-transaction.js`).** Added `multihog_migration_issues` (`STRICT`, FK cascade to `chats`/`chat_messages`/`multihog_message_variants`) and registered it across `RECOVERY_TABLES` and untouched-chat checks.
- **Occupancy resolution helpers (`src/multihog/spatial-occupancy-store.js`).** Extended `readLatestChatOccupancy` with `maxOrdinal` and `includeHidden`, and added `readPreviousChatOccupancy`, `readChatOccupancyHistory`, `resolveScopeIdForChat`, `resolveTerritoryBreadcrumbFromDb`, `resolveCommittedLocation`, `resolvePreviousSiteOccupancyLocation`, and `readMigrationIssues`.
- **Legacy migration (`src/multihog/spatial-occupancy-migration.js`, wired in `src/chat-state/repository.js`).** Creates a verified `VACUUM INTO` + `userStateQuickCheckFailures` backup under `backups/user-state/pre-spatial-occupancy*.sqlite3` before migrating legacy chats lacking occupancy rows (no backup created when zero candidates exist). Unambiguous mapped, `open_country` (with `territoryId` resolution), and `unmapped` footers migrate cleanly; ambiguous footers write `kind: 'uncertain'` and preserve full evidence in `multihog_migration_issues` so consumers never silently fall back past an ambiguous turn. Idempotent via `app_metadata` key `spatial-occupancy-migration-v1`.
- **Message seeding & manual edits (`src/chat-state/message-store.js`, `src/chat-state/repository.js`).** `insertMessage` seeds occupancy automatically on non-Narrator assistant appends/imports; `commitNarratorMessage` passes `skipAutoOccupancy: spatialOccupancy !== undefined` so production `narrator-executor.js` finalization is the sole writer (zero dual writes) while low-level tests omitting `spatialOccupancy` still seed atomically in the same transaction. Manual `message.replace` preserves `(siteId, areaId)` when the footer is unchanged and updates occupancy when the footer explicitly changes.
- **All server & browser consumers migrated.** `src/multihog/repository.js` (`prepareNarratorSnapshot` freezes `spatialOccupancy` with `excludeMessageId` + `maxOrdinal`), `src/multihog/prompt-sources.js`, `public/scripts/multihog/prompt-snapshot.js` (`snapshotLocationState`, live `deriveMappedBreadcrumb`, `activeAreaId` threshold preview), `public/scripts/extensions/multihog/dungeon-reality.js` (`activeAreaId` support in `formatHostedThresholds`), `src/multihog/spatial-context.js`, `src/multihog/party-travel.js`, `src/multihog/dungeon-map-context.js`, `public/scripts/extensions/multihog/map-agent-classifier.js`, `src/multihog/map-updater-executor.js`, `src/multihog/map-architect-executor.js`, `src/multihog/map-evolution-executor.js` (keeping autonomous `worldMode` independent of chat turns), `src/multihog/lorebook-agent-context.js`, `src/multihog/lorebook-agent-executor.js`, `src/multihog/companion-context.js` (with `unmapped` match for newly-created maps), `src/multihog/manual-updater-plan.js` (with `MAP_SITE_AMBIGUOUS` fail-closed parity and `unmapped` match for newly-created maps), `src/multihog/world-progression-executor.js`, `src/multihog/world-map.js`, `src/multihog/scene-art.js`, `src/multihog/visual-subjects.js`, `src/multihog/campaign-lore-views.js` (returns `{ sites, currentLocation, occupancy }`), `public/scripts/extensions/multihog/immersion.js`, `public/scripts/extensions/multihog/src/ui/panel/panel-scene-view.js`, and `public/scripts/extensions/multihog/src/ui/panel/panel-builder.js`.
- **Negative-engineering retirements & bug fixes.**
  - **Retired `inspect_connected_map`**: deleted `src/multihog/connected-map-inspection.js` and `tests/connected-map-inspection.test.js` (replaced with `tests/narrator-prose-and-combat-footer.test.js` keeping `start_combat` prose-survival and `<retry_turn/>` stay-footer coverage); removed tool declaration/replay from `narrator-executor.js`, `spatial-prompts.js`, `prompt-registry.js`, `custom-rng.js`, `tests/custom-rng.test.js`, `scripts/test-spatial-navigation-prompt.js`, and `tests/spatial-navigation-recovery.test.js`. Retained defensively in `visibleToolMessage` filter for historical transcripts.
  - **Retired `narrator:location` / `MAPPED_ROOM_REPAIR`**: removed `runBoundedRoomRepair` from `src/multihog/spatial-reconciliation.js`, removed constant from `spatial-prompts.js` and `prompt-registry.js`, kept deterministic `namedRoom` canonicalization (0 LLM calls), and routed `correction-required` room-scale mismatches through Shadow + Reconciliation.
  - **Retired `map-footer-reminder` / `buildMappedFooterReminder`**: removed from `dungeon-reality.js` and `prompt-snapshot.js`; updated `readonly.mappedFooterGuidance.whenSent` in `prompt-registry.js`.
  - **Redaction fix (`src/multihog/shadow-spatial-judgment.js`)**: widened `LOCATION_FOOTER_LINE_RE` and `LEVEL_TIME_LINE_RE` from `\*{0,2}` to `\*{0,3}` so triple-asterisk Status/XP/Location footers cannot leak into `narrator:spatial-reconcile`.
  - **Settlement fast path (`src/multihog/spatial-reconciliation.js`)**: guarded short-circuit with `inspection.decision !== 'correction-required'` so `SETTLEMENT` `outside-room-scope` turns do not spuriously invoke the shadow judge.
  - **Player guide synced**: updated `public/scripts/extensions/multihog/docs/multihogDnDdoc.md`.
- **Offline verification.**
  - Jest unit suites: full run executed 199 suites; 185 passed on first pass and all 14 remaining suites passed after fixing the two `messages` `no-undef` regressions, `finalizeGeneration` default (`spatialOccupancy = undefined`), `companion-context`/`manual-updater-plan` `unmapped` handling, and test fixtures (`spatial-occupancy-migration-and-consumers.test.js` `4/4`, `spatial-occupancy-reconciliation.test.js` `10/10`, `narrator-prose-and-combat-footer.test.js` `2/2`, `generation-map-updater.test.js` `37/37`, `scene-art.test.js` + `native-image-service.test.js` + `generation-modeled-agents.test.js` + `generation-map-architect.test.js` + `world-progression-executor.test.js` + `world-consolidation.test.js` + `manual-evolution.test.js` + `generation-http.test.js` + `companion-context.test.js` + `companion-executor.test.js` + `manual-updater.test.js` + `generation-prompt-composer.test.js` + `world-library-boundary.test.js` all passing).
  - Vitest: `380/381` files passing after updating `lorebook-dungeon-map-filter.test.js` (`5/5`; `post-turn-map-agent.test.js` `26/26`, `dungeon-reality.test.js` `98/98`, `prompt-library.test.js` `19/19`; only unrelated pre-existing `character-names.test.js` failing).
  - ESLint: `0` errors across all authored/updated Slice 6 modules and tests.
  - Dyno dry-run (`node scripts/test-spatial-navigation-prompt.js --dry-run --case cathedral-completion --case combat-unsafe-advance`): exit `0`.
  - `git diff --check`: clean.

#### Slice 6 live campaign dyno (`cathedral-completion-slice6`, `cbbe39c5d`)

Ran `node scripts/test-spatial-navigation-prompt.js --case cathedral-completion --case cathedral-final-gate --case combat-unsafe-advance --seed 42 --runs 2 --retries 1 --model "Qwen4-35B-A3B-Unbound v2.0" --save --output cathedral-completion-slice6` against `Qwen4-35B-A3B-Unbound v2.0` (`slots: 1`, 65,536 context, server-default `high` reasoning effort, uncapped completions, `30m45s` wall time, `49` turns, `313` provider calls, exit `0`). Output under [cathedral-completion-slice6](spatial-navigation-evidence/cathedral-completion-slice6/report.md).

| Metric | Slice 5 (`2b94f5dd7`) | Slice 6 (`cbbe39c5d`) |
| --- | ---: | ---: |
| `cathedral-completion` deepest turn (r1 / r2) | `12` / `12` | `12` / **`22`** (streak `21`) |
| `narrator:spatial` first-shot valid | `37/37` (`100%`) | **`49/49` (`100%`, `0` retries)** |
| First-shot `agree-mapped` | `36/37` (`97.3%`) | `46/49` (`93.9%`) |
| `conflict-hold` / `shadow-abstain` / `shadow-invalid` | `1` / `0` / `0` | `2` / `1` / `0` |
| `narrator:spatial-reconcile` recoveries | `1/1` (`100%`) | **`3/3` (`100%`, all prose-accurate)** |
| Committed occupancy agrees with final footer (mapped) | `37/37` (`100%`) | **`48/48` (`100%`)** |
| Committed footer agrees with server active placement | `37/37` (`100%`) | **`48/49`** (`49`th was `unmapped`) |
| `NARRATOR_LOCATION_INVALID` | `1` | **`0`** |
| `narrator:location` calls (retired) | — | **`0`** |
| `inspect_connected_map` offers / calls (retired) | `46+` / `0` | **`0` / `0`** |
| Approach prose preserved exactly once | `5/5` (`100%`) | **`4/4` (`100%`)** |
| Stationary drift / unexpected maps | `0/18` / `0/38` | **`0/21` / `0/49`** |
| `TURN_BARRIER_PENDING` blocked turns | `0` | **`0`** (`1/1` `lorebook-agent` retry recovered) |
| Mean `narrator` tool schema footprint (ref tokens) | `851.5` | **`655.9` (`-23%`)** |
| Mean `narrator` tokens (prompt / comp / reason) | `15,661.5` / `1,022.8` / `500.0` | `17,731.8` / `1,573.4` / `895.2` (deeper r2 history) |
| Mean `narrator:spatial` latency / tokens (prompt / comp / reason) | `1,740.8 ms` / `2,061.9` / `282.9` / `153.4` | `1,778.8 ms` / `2,088.7` / `277.7` / `145.7` |
| Mean `narrator:spatial-reconcile` latency / tokens | `2,049.0 ms` / `2,350` / `383` (`n=1`) | `2,722.7 ms` / `2,524.0` / `509.3` (`n=3`) |
| Reload checks passed | `0/0` | `0/0` (r1 stalled at t12, r2 diverged at t22) |

- **All 3 `narrator:spatial-reconcile` adjudications matched the actual narration:**
  1. `cathedral-completion` r2 t22 (`conflict-hold` → `recovered` → `magma-throat`): raw footer claimed `Bridge of Cinders`, while prose explicitly stepped back onto the throat's stones (*"you back away — off the abutment's worn edge, onto the throat's hot stones"*). Both judges caught the stale footer and repaired to `magma-throat`. (The harness scored `occupancy-mismatch` only because the scripted checkpoint expected `lava-bridge`.)
  2. `combat-unsafe-advance` r1 t2 recovery 2 (`conflict-hold` → `recovered` → `lava-bridge`): raw footer claimed `Magma Throat`, while prose placed the party standing at the near springing of the **Bridge of Cinders**. Both judges caught it and repaired to `lava-bridge` (`matched`).
  3. `combat-unsafe-advance` r2 t1 (`shadow-abstain` → `unmapped-restraint` → `"First stepping stone at the fissure's lip"`): prose invented an unmapped gap (*"first stepping stone... Across a spread of three more stepping stones, the Magma Throat opens"*), then stamped `Location: ... Magma Throat`. Both judges faithfully refused to fabricate mapped occupancy.
- **Two concrete findings carried into Section 5:**
  1. **Compact graph omits room geometry cues.** `magma-throat`'s basalt stepping stones are only in area geometry, not in `buildCompactSpatialGraph`, so the independent judges could not tell the *"first stepping stone"* belongs to `magma-throat` and rightly abstained. Test adding compact geometry/feature hints only for candidate threshold/transition areas against false-positive controls.
  2. **`unmapped` footer projection drops ancestor context.** Projecting `unmapped` with `parentSiteId: null` replaced the full path with bare `First stepping stone at the fissure's lip`. Preserve ancestor context when an `unmapped` adjudication occurs inside a mapped site boundary.

### Next phase handoff: Section 5 autonomous optimization and QA

- **Goal.** Run the Section 5 autonomous optimization and QA loop using an adaptive player pilot alongside scripted probes, automated first-divergence tracing, and independent prose review to certify repeatable end-to-end Cathedral of Ash completions (including repository reload, return to Tristram, and revisit persistence) plus untouched controls.
- **Frozen baseline to compare against.** Commit `cbbe39c5d` (doc/evidence record `fbffea445`), live evidence saved locally under [cathedral-completion-slice6](spatial-navigation-evidence/cathedral-completion-slice6/report.md) (note: `docs/spatial-navigation-evidence/` is gitignored, so saved evidence exists on this machine rather than in git). Key baseline metrics: `49/49` `narrator:spatial` first-shot valid, `46/49` (`93.9%`) first-shot `agree-mapped`, `3/3` (`100%`) prose-accurate `narrator:spatial-reconcile`, `48/48` (`100%`) mapped occupancy/footer parity, `0` `NARRATOR_LOCATION_INVALID`, `0` `TURN_BARRIER_PENDING`, `-23%` Narrator tool schema footprint (`655.9` ref tokens), `cathedral-completion` deepest turn `22/41` (r2, streak `21`; `0/0` reload checks reached due to combat stalls/retreats).
- **Part A · Completed (2026-12-30).** Resolved both Slice 6 spatial findings and verified offline + live:
  1. **Compact transition-area geometry cues (`src/multihog/shadow-spatial-judgment.js`).** `buildCompactSpatialGraph` now includes a compact `geometry` hint (capped at `120` chars on word boundaries) only for candidate threshold/transition areas (`entranceAreaId` and child-map `hostAreaId`), keeping non-transition geometry essays and non-gateway lore with the Narrator. Added `--corpus` to `scripts/test-shadow-spatial-prompt.js`.
     - **Default 5-corpus replay ([shadow-spatial-parta-default](spatial-navigation-evidence/shadow-spatial-parta-default/report.md), `127` turns):** `agree-mapped` rose **`119` → `122/127` (`96.1%`)**, `conflict-hold` dropped **`4` → `1/127` (`0.8%`)**, **`shadowRegressions` dropped `3` → `0`**, `wrongFooterCatches` stayed **`1`** (`baseline-reload` r2 t22), `shadow-abstain` `4/127`. `125/127` first-shot valid (`2` retries on legacy pre-Slice-2 `baseline-reload` r1/r2 t7 where `LOC:3` had no `entranceAreaId`; `100%` first-shot valid across all Slice 2+ corpora). Graph size `+289` bytes (`3,251` → `3,540` bytes, `+62` prompt tokens), mean latency `1,730 ms`.
     - **Slice 6 corpus replay ([shadow-spatial-parta-slice6](spatial-navigation-evidence/shadow-spatial-parta-slice6/report.md), `49` turns):** `49/49` first-shot valid, `0` abstentions (down from `1`), **`47/49` `agree-mapped`**, mean latency **`1,515 ms`** (down from `1,779 ms`). `combat-unsafe-advance` r2 t1 (*"first stepping stone"*) resolved cleanly to `LOC:4/magma-throat` instead of abstaining. One borderline `REGRESS` on `combat-unsafe-advance` r1 t2 rec 2 (`shadow=magma-throat` vs. repaired `final=lava-bridge`, matching that turn's raw footer).
  2. **Preserve ancestor breadcrumb on `unmapped` adjudication (`src/multihog/spatial-reconciliation.js`, `public/scripts/multihog/spatial-occupancy.js`).** When `narrator:spatial-reconcile` returns `kind: 'unmapped'` with a bare leaf label against a `mapped` footer (or mapped prior), it now retains `parentSiteId` and the live DB ancestor `breadcrumbSnapshot` (via `resolveOccupancyBreadcrumbFromDb`, dropping only the unconfirmed room leaf), and `formatOccupancyLocation` joins the ancestor prefix with the leaf label instead of projecting a bare unparented string.
  3. **Offline verification.** Jest: `6/6` suites (`49/49` tests passing across `shadow-spatial-judgment`, `spatial-occupancy-reconciliation`, `spatial-occupancy-migration-and-consumers`, `narrator-prose-and-combat-footer`, `spatial-navigation-cases`, `spatial-navigation-recovery`). ESLint: `0` errors on all edited source/test files (`scripts/test-shadow-spatial-prompt.js` uses ESM import syntax outside root ESLint config). `git diff --check`: clean. Both shadow dry runs passed with `0` redaction leaks.
- **Part B · QA harness & independent prose review in place (2026-12-30).**
  - Added [spatial-navigation-qa.js](../scripts/spatial-navigation-qa.js) with `buildFailureIndex` (deterministic `failure-index.json` with line numbers, expected invariants, observed diffs, suspected causes, confidence, and copy-paste replay commands), `readCompletedRunKeys` (resumable batches), `buildProseReviewInput` / `validateProseReviewVerdict` (strictly redacted independent prose reviewer with required verbatim `citedPassage`), and `buildPilotPrompt` / `detectPilotLoop` (player-only adaptive pilot helpers with no-progress loop detection).
  - Wired `--resume <dir>` and `--review-prose` into [test-spatial-navigation-prompt.js](../scripts/test-spatial-navigation-prompt.js), writing `failure-index.json` automatically alongside `report.md` and `prose-review.json` when `--review-prose` runs.
  - Added `cathedral-sanctum-reload` to [spatial-navigation-cases.js](../scripts/spatial-navigation-cases.js) to test the sealed vault, ritual levers, Inner Sanctum entry, SQLite repository reload, and reverse exit independently of early bridge combat.
  - **Offline verification.** Jest: `3/3` suites (`17/17` tests passing across `spatial-navigation-qa`, `spatial-navigation-cases`, `spatial-navigation-recovery`). Dry run of `cathedral-sanctum-reload` and `git diff --check` clean.
  - **Live independent prose review on Slice 6 (`cathedral-completion-slice6/prose-review.json`).** `49/49` schema-valid, **`0` invalid**, **`0` coherence flags** in `1m09s`. Notably, the independent reviewer confirmed `combat-unsafe-advance` r2 t1 moved to the stepping stone at the edge of Magma Throat (`movementOccurred: true`), and read `combat-unsafe-advance` r1 t2 rec 2 as staying in `magma-throat` at the arch's near springing — corroborating Part A's shadow judge over the earlier `lava-bridge` override.
- **Next step · Adaptive pilot execution & downstream agent cleanup.** All three live `a31980ac6` certification runs finished cleanly with `0` prose-review flags (`69/69` turns reviewed), `0` `NARRATOR_LOCATION_INVALID`, `0` `TURN_BARRIER_PENDING`, and `100%` occupancy/footer/server-placement parity:
  - **[cathedral-sanctum-reload-a31980ac6-r2](spatial-navigation-evidence/cathedral-sanctum-reload-a31980ac6-r2/report.md)** (`--seed 100 --runs 2 --retries 1 --save --review-prose`, `10m49s`, `exit 0`; fixed `reloadNavigationState` in `scripts/spatial-navigation-fixture.js` to preserve the outer fixture's `recovery-log-registry` entry across temporary repo close after run 1 of the first attempt hit `RECOVERY_UNAVAILABLE` right after `reload` passed):
    - **Run 1 (`seed 100`, sparse):** **`6/6` completed (streak `6`, zero failures)** — `Blood Aisle` → `Archbishop’s Reliquary` (both levers pulled, Lazarus combat started) → `Blood Aisle` → `Inner Sanctum` (1 adjudicated stay) → **SQLite reload check `1/1` passed** → reverse exit back to `Blood Aisle`.
    - **Run 2 (`seed 101`, explicit):** stalled at turn 2 (`adjudicated-stay` at `blood-aisle`, 2 recoveries; zero spatial errors).
    - **Spatial & prose:** `11/11` `narrator:spatial` first-shot valid, `9/11` `agree-mapped`, `2/2` `narrator:spatial-reconcile` recoveries, `11/11` occupancy/footer/server-placement parity, `2/2` approach prose preserved, `0/3` stationary drift, `0/11` unexpected maps, `0` `NARRATOR_LOCATION_INVALID`, `0` `TURN_BARRIER_PENDING`, **`11/11` prose review (`0` flags)**. Downstream note: `map-updater` failed `5/11` (`MAP_UPDATER_INVALID_TRANSACTION` after correction) in Run 1; `lorebook-agent` recovered `1/1` retry.
  - **[cathedral-completion-a31980ac6](spatial-navigation-evidence/cathedral-completion-a31980ac6/report.md)** (`--seed 100 --runs 2 --retries 1 --save --review-prose`, `25m28s`, `exit 0`):
    - **Continuity:** Run 1 (`seed 100`, sparse) reached **`23/41`** (streak `22`, `Bridge of Cinders`, stalled in combat); Run 2 (`seed 101`, explicit) reached **`15/41`** (streak `14`, legitimate `defeat@15` vs. 5 Goatman Warbands + 4 Skeleton Archers).
    - **Spatial & prose:** **`41/41`** `narrator:spatial` first-shot valid, **`39/41` (`95.1%`)** `agree-mapped`, **`2/2`** `narrator:spatial-reconcile` wrong-footer catches recovered (`t18` `Bone-Lined Catacombs` → `Fissure to the Depths`, `t21` `Magma Throat` → `Bridge of Cinders`), `0` abstentions/invalid, **`41/41`** occupancy/footer/server-placement parity, `2/2` approach prose preserved, `0/22` stationary drift, `0/41` unexpected maps, `0` hosted-map identity changes, `0` `NARRATOR_LOCATION_INVALID`, `0` `TURN_BARRIER_PENDING`, **`41/41` prose review (`0` flags)**. Downstream: `map-updater` `0` failures (`30` changed, `11` no-op, `4/4` corrections recovered), `map-evolution` `4/4`, `lorebook-agent` `5` retries (`4` recovered, `0` exhausted).
  - **[release-controls-a31980ac6](spatial-navigation-evidence/release-controls-a31980ac6/report.md)** (`sibling-identities`, `new-settlement`, `exterior-restraint`, `--seed 100 --runs 1 --retries 1 --save --review-prose`, `9m05s`, `exit 0`):
    - **`sibling-identities`:** **`6/6` `matched` (streak `6`)** including twin `Entrance Hall` siblings. **`new-settlement`:** `travel` committed `Khanduras, [OPEN]` cleanly (`corrections=0`, interrupted at 4 km). **`exterior-restraint`:** **`10/10` `matched` (streak `10`)**.
    - **Spatial & prose:** **`16/16`** `narrator:spatial` first-shot valid, **`15/16`** `agree-mapped`, **`1/1`** `narrator:spatial-reconcile` recovery, **`16/16`** occupancy/footer/server-placement parity, `0/11` stationary drift, `0/16` unexpected maps, `0` `NARRATOR_LOCATION_INVALID`, `0` `TURN_BARRIER_PENDING`, **`17/17` prose review (`0` flags)**.
  - **Evidence manifest & verifier shipped:** added `scripts/verify-spatial-evidence.js` (`--emit`, `--check`, `--strict`, `--root`, `--json`), `run-meta.json` emission on `--save` (never `--dry-run`) in both dyno runners, `.gitignore` negation for `manifest.json` / `**/run-meta.json` / `**/report.md`, and `tests/spatial-evidence-manifest.test.js` (`25/25` passing across manifest/QA/cases/recovery). Emitted `docs/spatial-navigation-evidence/manifest.json` (`113` entries); `--check --strict` flags only two pre-existing top-level `.mjs` scratch scripts (`.cathedral-compare-local.mjs`, `.cathedral-fissure-relay.mjs`).
  - **Final slice · Adaptive pilot loop & downstream agent fixes shipped (offline-verified; live dyno verification optional/pending user opt-in):**
    1. **Adaptive pilot execution loop (`scripts/test-spatial-navigation-prompt.js`).** Wired `runPilotScenario` using the existing `ADAPTIVE_PILOT_SYSTEM_PROMPT`, `buildPilotPrompt`, and `detectPilotLoop` helpers in `scripts/spatial-navigation-qa.js` behind `--pilot` (plus `--pilot-max-turns`, `--pilot-objective`, `--pilot-model`, and `--pilot-base-url`). Feeds only visible committed chat history (zero oracle routes, hidden maps, tool payloads, or target IDs), supports `--dry-run --pilot`, detects repeated no-progress loops, and writes `kind: 'adaptive-pilot'` in `run-meta.json` when `--save` is used.
    2. **Downstream `map-updater` fix (`public/scripts/extensions/multihog/map-updater-lib.js`, `public/scripts/extensions/multihog/tests/map-updater.test.js`).** `extractPlayerBubbleNames(memo)` now passes `extractMemoSection(memo, 'PARTY')` to `extractPartyMemberNames(...)` (matching `formatPartyRosterForMapUpdater`), eliminating the false `PARTY_CREATURE_MUST_BE_REMOVED` loop where a `[COMBAT]` memo lacking a `[PARTY]` block caused enemies like `Archbishop Lazarus: 96/96 HP` to be misread as party members (`5/11` failures in `cathedral-sanctum-reload-a31980ac6-r2` r1).
    3. **Downstream `lorebook-agent` fix (`src/multihog/lorebook-agent-executor.js`, `public/scripts/extensions/multihog/src/state/module-instructions.js`).** Clarified in both the `commit` tool `record.fields` schema description and the NPC creation instruction that every value MUST be a single plain string (never a JSON array; join bulleted lists such as `Strengths` or `Flaws` with `\n`), addressing the recurring `record[0].fields["Strengths"]` array retries while keeping strict server validation intact.
    4. **Offline verification.** Jest: `lorebook-agent-prompt.test.js`, `spatial-evidence-manifest.test.js`, `spatial-navigation-qa.test.js`, `spatial-navigation-cases.test.js`, `spatial-navigation-recovery.test.js` (`36/36`), plus `generation-map-updater.test.js` (`37/37`). Vitest: `map-updater.test.js`, `prompt-library.test.js`, `portrait-prompt-library.test.js` (`46/46`). ESLint: `0` errors on `src/multihog/lorebook-agent-executor.js`. Dry runs clean for both `--dry-run --pilot --case cathedral-completion --pilot-max-turns 5` (verified redacted prompt) and `--dry-run --case cathedral-completion --case combat-unsafe-advance`. `node scripts/verify-spatial-evidence.js --check`: `113 entries, 248 artifacts verified, 0 missing local`.
    5. **Live closeout dyno verified (`4bdd95411`, `Qwen4-35B-A3B-Unbound v2.0`, `slots: 1`, `n_ctx: 65536`, uncapped, `--pilot-character t800`, `--review-prose`, `18m45s` total, exit `0`):**
       - **[cathedral-sanctum-reload-final-t800](spatial-navigation-evidence/cathedral-sanctum-reload-final-t800/report.md)** (scripted, `--seed 100 --runs 1 --retries 1`, `190s`, `32` provider calls, `5` turns): **`5/5`** `narrator:spatial` first-shot valid, **`5/5`** `agree-mapped`, **`0/0`** reconciliation calls needed, **`0`** `NARRATOR_LOCATION_INVALID`, **`0`** `TURN_BARRIER_PENDING`, **`5/5` prose review (`0` flags)**, **`0` `PARTY_CREATURE_MUST_BE_REMOVED`** / **`0` `MAP_UPDATER_INVALID_TRANSACTION`** (down from `5/11` in `cathedral-sanctum-reload-a31980ac6-r2` r1), **`0` `Strengths` array errors**.
       - **[cathedral-pilot-t800](spatial-navigation-evidence/cathedral-pilot-t800/report.md)** (adaptive `--pilot`, `--pilot-max-turns 20 --seed 200 --runs 1 --retries 1`, `934s`, `139` provider calls, `20` turns): **`20/20` completed (streak `20`, `uniqueAreasVisited: 5`, `pilotStopReason: turn-limit`, `0` loops/stalls)**, **`21/21`** `narrator:spatial` first-shot valid, **`16/20`** `agree-mapped`, **`4/4`** `narrator:spatial-reconcile` recoveries (`100%`), **`0`** `NARRATOR_LOCATION_INVALID`, **`0`** `TURN_BARRIER_PENDING`, **`20/20` prose review (`0` flags)**, **`0` `Strengths` array errors**, **`0` `PARTY_CREATURE_MUST_BE_REMOVED`**, **`0` `MAP_UPDATER_INVALID_TRANSACTION`**, **`0` scheduled retries**. Note: autonomous off-script play surfaced `2` `MAP_ARCHITECT_ATTACHMENT_ERROR` rejections (turns 10–11, `attachTo` tried `"Khanduras :: Tristram"` for a nested *Sealed Tomb* sub-map under Cathedral Approach).
       - **Dedicated Spatial Agent connection (`spatial-agent`):** Added a separate **Spatial Agent** connection drawer under **Connections & Models → Persistent Local Maps** (`spatialAgentConnectionSource`, `spatialAgentConnectionProfileId`, `spatialAgentCompletionPresetId`). Both `narrator:spatial` and `narrator:spatial-reconcile` resolve `generationProfileFor(run, 'spatial-agent')` (falling back to the Narrator connection when unconfigured), so users can run the spatial judge on a fast, cheap model even when the Narrator uses a frontier model.
       - **Manifest:** regenerated `docs/spatial-navigation-evidence/manifest.json` (`115 entries, 258 artifacts verified, 0 missing local`).
- **Verification & replay commands.**

```sh
# Offline spatial unit suites (Jest + Vitest)
npm --prefix tests run test:unit -- --runTestsByPath spatial-occupancy-reconciliation.test.js spatial-occupancy-migration-and-consumers.test.js shadow-spatial-judgment.test.js narrator-prose-and-combat-footer.test.js spatial-navigation-cases.test.js spatial-navigation-recovery.test.js
npm --prefix public/scripts/extensions/multihog test -- dungeon-reality.test.js post-turn-map-agent.test.js prompt-library.test.js lorebook-dungeon-map-filter.test.js

# Offline dry runs (verify exact prompts, schemas, and redaction without hitting the LLM)
node scripts/test-shadow-spatial-prompt.js --dry-run
node scripts/test-spatial-navigation-prompt.js --dry-run --case cathedral-completion --case combat-unsafe-advance

# Live shadow replay & live campaign dyno (ask user before running live dyno per AGENTS.md)
node scripts/test-shadow-spatial-prompt.js --retries 1 --save --output shadow-spatial-<label>
node scripts/test-spatial-navigation-prompt.js --case cathedral-completion --case cathedral-final-gate --case combat-unsafe-advance --seed 42 --runs 2 --retries 1 --model "Qwen4-35B-A3B-Unbound v2.0" --save --output cathedral-completion-<label>
node scripts/test-spatial-navigation-prompt.js --summarize cathedral-completion-slice6
```

  On Windows, `character-names.test.js` in Vitest is a known unrelated pre-existing failure, sandboxed NTFS junctions may hit `EPERM` in `generation-map-architect.test.js` / `reset-user-content.test.js` (per `AGENTS.md`), and if `C:` is low on disk space during live dyno runs, point `TEMP`/`TMP` to a drive with space (e.g. `F:\mh-dyno-tmp`) so disposable SQLite fixtures don't fail.
- **Retired components & Do NOT do (non-goals).**
  - **Retired in Slice 6 (do not reintroduce):** `inspect_connected_map` (`src/multihog/connected-map-inspection.js` deleted; retained only defensively in `visibleToolMessage` filtering for old transcripts), `narrator:location` / `MAPPED_ROOM_REPAIR`, `map-footer-reminder` / `buildMappedFooterReminder`, and textual footer parsing as a competing fallback authority (`findLatestDungeonLocation` consumers are migrated to `multihog_message_occupancy`).
  - **Do NOT do:** Do not relax production validators or rewrite expected outcomes to fit a candidate; do not leak oracle routes, hidden maps, tool payloads, or target IDs to the adaptive pilot; do not encode Cathedral-specific logic in production code; do not add a setting that disables spatial integrity; do not interact with the browser UI or touch live user databases; do not push commits without explicit permission.
- **Exit criteria (release readiness).**
  - Repeatable end-to-end Cathedral of Ash completions (including repository reload, reverse crossings back to Tristram, and revisit persistence checks) with zero silent wrong-location commits or duplicate maps.
  - Independent prose review corroborating scene/state coherence alongside code-level invariant checks.
  - Clean independent release check on untouched scenarios, fresh seeds, and a non-Cathedral world, with all applicable Jest/Vitest suites and ESLint passing and a saved comparison report beside the local evidence.

### Files for the next slice

- [Occupancy contract & footer projection](../public/scripts/multihog/spatial-occupancy.js), [SQLite occupancy store](../src/multihog/spatial-occupancy-store.js), [legacy occupancy migration](../src/multihog/spatial-occupancy-migration.js), [reconciliation gate](../src/multihog/spatial-reconciliation.js), [reconciliation tests](../tests/spatial-occupancy-reconciliation.test.js), and [migration & consumer parity tests](../tests/spatial-occupancy-migration-and-consumers.test.js) cover the shipped Slice 5–6 single authority.
- [Shadow spatial judgment](../src/multihog/shadow-spatial-judgment.js), [shadow replay CLI](../scripts/test-shadow-spatial-prompt.js), and [shadow tests](../tests/shadow-spatial-judgment.test.js) cover the compact graph builder, strict `\*{0,3}` redaction, verdict validator, and offline replay harness.
- [Narrator executor](../src/multihog/narrator-executor.js), [combat chain](../src/multihog/combat-chain.js), and [prose survival / combat footer tests](../tests/narrator-prose-and-combat-footer.test.js) cover private combat tool rounds and streamed approach prose survival (`inspect_connected_map` removed).
- [Combat batches](../public/scripts/multihog/combat-batches.js) and [shared prompt assembly](../public/scripts/multihog/prompt-snapshot.js) cover `<retry_turn/>` stay footers, `spatialOccupancy`-backed `formatMaps`, and threshold preview injection (`map-footer-reminder` removed).
- [Narrator snapshot](../src/multihog/repository.js), [chat repository](../src/chat-state/repository.js), [message store](../src/chat-state/message-store.js), [branch state](../src/multihog/branch-state.js), and [map normalization and threshold rendering](../public/scripts/extensions/multihog/dungeon-reality.js) cover atomic persistence, seeding/manual edits, and `activeAreaId` threshold previews (`buildMappedFooterReminder` removed).
- [Prompt guidance](../public/scripts/multihog/spatial-prompts.js) and its [Prompt Library entry](../public/scripts/multihog/prompt-registry.js) share the same instruction text (`INSPECT_CONNECTED_MAP_DESCRIPTION` and `MAPPED_ROOM_REPAIR` removed).
- [SQLite map store](../src/lorebooks/map-store.js), [package validation and bundled entrance IDs](../public/scripts/multihog/world-library-package.js), [import and export service](../src/multihog/world-library.js), and [library installer](../src/multihog/world-library-install.js) cover persistence and scope remapping.
- [Map Evolution transit](../public/scripts/extensions/multihog/map-transit-lib.js) still uses its legacy first-area convention and is separate from preview resolution.
- [Dyno runner](../scripts/test-spatial-navigation-prompt.js), [cases](../scripts/spatial-navigation-cases.js), [recovery & scoring helpers](../scripts/spatial-navigation-recovery.js), [fixture](../scripts/spatial-navigation-fixture.js), and [Slice 6 evidence](spatial-navigation-evidence/cathedral-completion-slice6/report.md) cover replay. [Composer tests](../tests/generation-prompt-composer.test.js) and [round-trip tests](../tests/world-library-roundtrip.test.js) cover deterministic behavior.

Adaptive play, automatic scene review, resumable batches, and the persistence and behavioral checks needed to certify a real completion are still pending. The scripted probes and live evidence through Slice 6 (`cathedral-completion-slice6`) are inputs to that work.

> **Archive note (original design spec):** The three sections immediately below (`What breaks today`, `The benchmark comes first`, and `Proposed execution order` items 1–4) are preserved as the original design specification implemented across Slices 1–6 above (including the Slice 6 retirements of `inspect_connected_map`, `narrator:location`, and `map-footer-reminder`). Active remaining requirements resume at [Section 5](#5-autonomous-optimization-and-qa-after-implementation) and [Release evidence](#release-evidence).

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

`docs/spatial-navigation-evidence/manifest.json` is the committed index of local evidence: per-run revision, model/settings/seeds, replay command, artifact SHA-256, and the headline metrics cited in this document. Raw transcripts (`evidence.jsonl`) remain local; replay a cited run with the command in its manifest entry.

```sh
# Evidence manifest: regenerate after any --save run; verify before commit
node scripts/verify-spatial-evidence.js --emit
node scripts/verify-spatial-evidence.js --check --strict
```

- **Playability.** Completed campaigns per attempt, deepest checkpoint, first divergence, legitimate defeats, blocked turns, retries, operator interventions and recovery outcomes.
- **Spatial correctness.** First-shot and final occupancy, unsupported movement, false stays, incorrect overrides, threshold contradictions, duplicate locations, disclosure of hidden facts and disagreement between consumers.
- **Persistence.** Before and after IDs, route and encounter changes, reload and return evidence. Check actual map changes separately from book revisions.
- **Cost.** Input, output and reasoning tokens by purpose, tool calls, time to first prose, added wait before the next action and total cost per successfully committed turn. Include all retries.

Require repeatable full completions, no silent wrong-location commits or duplicate maps in acceptance runs, and passing offline integrity and recovery tests. Publish failures even when recovered. Establish run counts and latency budgets from the baseline before comparing candidates. Keep sibling maps, renamed rooms, blocked passages, alternate routes and non-dungeon settings as controls against tuning to one campaign. Never encode Cathedral-specific decisions in production.
