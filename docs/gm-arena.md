# GM Arena

**First isolated slice implemented.** Live campaign wiring, army selection, points, recruitment, economy, campaign scheduler and human orders remain proposed. Two autonomous commanders play a fixed encounter on one map. A third, impartial GM adjudicates in the dark. The commanders can keep talking throughout the match. The referee never joins the room.

## Shipped first slice

- **Prompts & strict allowlists:** [public/scripts/multihog/gm-arena-prompt.js](../public/scripts/multihog/gm-arena-prompt.js) defines commander order prompts (with a soft 100–250 word conciseness target and self-contained rolling-order requirement — no hard caps, templates, or standing-order references), neutral referee prompts (supporting sequential multi-hop `MOVE_ASSET` ops, `DEPART_ASSET`, `detail` updates, valid state enums, and conceptual `ongoing` / `dormant` / `resolved` termination judgment), `ResolveClash` instructions, and correction prompt formatting.
- **Fixture & visibility projections:** [src/multihog/gm-arena-fixture.js](../src/multihog/gm-arena-fixture.js) provides *The West Gate* fixture (`createWestGateFixture`) plus *The West Gate with alternative exits* (`createWestGateWithExitsFixture`, adding `north-trail` → `north-watch`, `south-river` → `river-crossing`, `brackenford-messenger`, and `transitContext` for exercising real `DEPART_ASSET` validation without live world wiring), per-commander briefings, neutral referee allowlist (`Side A`/`Side B`, optional label/order swap, current sealed orders only, optional `outboundRoutes`), and observation filtering.
- **Isolated executor:** [src/multihog/gm-arena-executor.js](../src/multihog/gm-arena-executor.js) reuses `forum-rounds.js` (two open discussion rounds before orders and one optional reaction round after commit at the same clock), `forumContribution`, `ResolveClash` with spatial eligibility checks (`findOpenPath` / `checkClashSpatialEligibility`), anti-reroll receipt caching, `reconcileClashCasualties` (covering both map assets and `departures`), and `applyDungeonMapTransaction` (supporting `DEPART_ASSET` with `transitContext`). Departures persist across rounds in `departures_json` (with additive schema migration), and a general unique-asset custody invariant checks every controlled ID across map assets + prior departures + current departures (no hardcoded bell-only check). Encounter status enforces `ongoing`, `dormant`, `resolved`, and `horizon`: calling `executeArenaRound` on a `dormant`, `resolved`, or `horizon` match returns immediately with zero inference calls and zero mutation while still allowing idempotent replay of committed rounds. `reactivateArenaMatch` explicitly wakes a `dormant` match back to `ready` with revision checking (never reopens `resolved` or `horizon`, never triggered by forum chatter alone). No SQLite transaction is held across inference; commits revalidate lease and revision inside `BEGIN IMMEDIATE`. Commanders receive only their most recent prior order and last 3 field reports (full history stays in SQLite and observer traces). Truncated responses (`finishReason: 'length' | 'max_tokens'`) are rejected and retried rather than silently sealed.
- **CLI harness:** [scripts/test-gm-arena.js](../scripts/test-gm-arena.js) runs disposable SQLite cases plus `--live` mode (`live_west_gate`, `term_exits_suite`, `organic_multi_exit`, `--interval-minutes`, `--rounds`, `--reverse-order`, `--swap-labels`, `--personas`, `--save <path>`) with `finishReason` and `inputChars` telemetry. Paired exit scenarios preserve exact total forces (18 skeletons + 2 knights redistributed rather than reduced).
- **Unit tests:** [tests/gm-arena.test.js](../tests/gm-arena.test.js) verifies full-round execution, canary isolation, byte-identical referee input under changed public wording, label swapping, boundary rejections, spatial clash eligibility, observation alignment (`ownCommittedForces`), bounded order history, strictly current-order-only referee input, truncation rejection, `dormant` status, multi-round durable `DEPART_ASSET` continuity, zero-inference dormancy/termination guards, explicit `reactivateArenaMatch`, failure isolation/pause semantics, idempotent replay, and multi-round carry-over (12/12 passing).

## Live verification summary (`Qwen4-35B-A3B-Unbound v2.0`)

- **Cadence (5h elapsed):** `1h` (`5 × 60m`, `533s`, 54 calls, 8 clashes, 28 posts) matched `15m` (`20 × 15m`, `2224s`, 197 calls, 8 clashes, 70 posts) at 27% of the inference cost; `5h` (`1 × 300m`, `69s`, 11 calls, 1 clash) collapsed the encounter into a single round. Default to **`1h`** for live sieges.
- **Concise orders + bounded history + truncation guard (`15m`, 20 rounds):**
  - Wall time: `2224s` → **`1132s`** (−49.1%, 2.0× faster).
  - Order chars (median / max): Brackenford `11,601` / `19,951` → **`1,840` / `2,147`** (−83.7% total); Ossuary `10,494` / `13,397` → **`1,757` / `2,106`** (−82.6% total).
  - Truncations: 2 silent mid-sentence truncations at Round 20 in baseline (context exhaustion) → **0** (`187 stop`, `15 tool_calls`).
  - Quality: preserved hammer-and-anvil deception, silent gate defense, conditional triggers, and civilian protection (`13/20` first-shot, `7` corrections vs `8` baseline, `11` clashes vs `8` baseline, `0` failures). `0/40` orders used vague back-references.
- **Self-contained orders (negative engineering, `1h`, 5 rounds):**
  - Removed `referencesStandingOrders`, `previousOrdersBySide`, and `previousOrderText` injection entirely.
  - Wall time: `533s` → **`270s`** (−49.3%, 2.0× faster).
  - First-shot / corrections / truncations: `3/5` / `3` / `0` → **`5/5` / `0` / `0`**.
  - Order words: Brackenford `805–2,360` → **`255–332`**; Ossuary `608–1,646` → **`276–325`** (`0/10` back-references).
  - Referee `inputChars` stayed nearly flat: `11,533` (R1) → `12,695` (R5).
- **Encounter termination, DDoS resistance & alternative exits (`term_exits_suite`, 9 scenarios, `1m 54s`, `8/9` first-shot, `0` truncations, `0` failures):**
  - `term_objective_no_pursuit` → **`dormant`** (bell extracted, withdrawal, no pursuit; forum chatter ignored).
  - `term_fake_withdrawal_ambush` → **`ready`** (`ongoing` — caught fake withdrawal + ambush).
  - `term_token_hostile` → **`dormant`** (lone skeleton hovering far back; does not monopolize the settlement).
  - `term_negotiated_disengagement` → **`dormant`** (handover enacted, gate locked, no further hostilities).
  - `term_prolonged_siege` → **`ready`** (`ongoing` — active gate + orchard assault continues).
  - `exit_unguarded_messenger` → **`1` departure** (messenger left via unguarded `north-trail` during gate fight).
  - `exit_guarded_messenger` → **`0` departures, `2` clashes** (6 skeletons blocking `north-trail` intercepted the messenger).
  - `exit_evacuation_under_siege` → **`1` departure** (villagers evacuated via `south-river` while gate assault broke).
  - `horizon_unresolved` → **`horizon`** (unfinished encounter at limit, never fabricated `resolved`).

## Experimental alternative: two-agent reconciliation with expedition mandates

Built alongside the untouched 3-agent control to test whether contested locations can run as an extra stage of ordinary Map Evolution without settlement takeover, continuous remote expedition command, forum rounds, dormancy/reactivation state machines, or dedicated tactical scheduling.

- **Prompts:** [public/scripts/multihog/gm-reconciliation-prompt.js](../public/scripts/multihog/gm-reconciliation-prompt.js) reuses `DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT` verbatim for the ordinary Home GM and adds an impartial Reconciliation GM prompt guarding against home-field, attacker, hindsight, narrative, passive-opposition, and excessive-intervention bias.
- **Executor:** [src/multihog/gm-reconciliation-executor.js](../src/multihog/gm-reconciliation-executor.js) runs (1) ordinary Home GM proposal against a filtered home view (zero private foreign mandates or hidden foreign assets), (2) impartial Reconciliation GM with `ResolveClash`, spatial clash eligibility, and freeform foreign expedition mandates, and (3) single atomic validation/commit with `DEPART_ASSET` and general unique-asset custody conservation. Home proposals are returned cached on reconciliation failure so retries never rerun the Home GM.
- **Dyno & tests:** [scripts/test-gm-reconciliation.js](../scripts/test-gm-reconciliation.js) (8 live scenarios: `A_bell_recovery_1h`, `A_bell_recovery_5h`, `C_token_hostile`, `E1_alt_exit_concentrated`, `E2_alt_exit_trail_covered`, `G_foreign_restraint`, `H_nonmilitary_caravan`, `I_domestic_continuity`) and [tests/gm-reconciliation.test.js](../tests/gm-reconciliation.test.js) (3/3 passing; 15/15 combined with `gm-arena.test.js`).

### Live comparison (`Qwen4-35B-A3B-Unbound v2.0`, [gm-reconciliation-suite.json](spatial-navigation-evidence/gm-reconciliation-suite.json))

- **All 8/8 scenarios passed (`ok: true`, `8m 56s` total, `0` failures, `0` truncations).**
- **Cost & latency vs. 3-agent Arena:** `2–4` provider calls per interval (~`28–45s/hr`) vs. `9–11` calls per interval (~`54–90s/hr`). Input contexts stayed flat (`~16–17k` chars Home, `~14.5–18k` chars Reconciliation) with zero forum snowballing.
- **Behavioral highlights:**
  - `A_bell_recovery_1h` (3×1h, `87s`, `8` calls): smithy banked forge and reinforced gate bar; handcart barricade built; Ossuary assaulted, lost 5 skeletons + 5 wounded, and withdrew (`withdrawing`); messenger departed north.
  - `C_token_hostile` (2×1h, `0` clashes): lone skeleton hovered far back; ordinary village morning activity continued uninterrupted.
  - `G_foreign_restraint` (2×1h, `0` clashes): limited mandate waited and asked about terms without escalating.
  - `H_nonmilitary_caravan` (2×1h, `0` clashes, `0` corrections): gate unbarred after parley and salt caravan entered the square to trade salt and copper wire for grain — zero bespoke trade or diplomacy ops.
  - `I_domestic_continuity` (2×1h, `0` clashes): chapel roof north slope was slated and bedded while the Ossuary envoy waited peacefully (`fulfilled`).
  - `E1` vs `E2` (equal 18 skeletons + 2 knights): unguarded trail (`E1`) allowed messenger departure on Step 1; guarded trail (`E2`) stopped departure on Step 1 (`0` departures) before the messenger escaped on Step 2.
- **Recommendation:** Adopt **two-agent reconciliation** as the primary candidate for **live world integration** (dramatically simpler, ~3× cheaper, naturally immune to token-hostile DDoS, supports military and nonmilitary mandates uniformly). Retain the **3-agent Arena** for opt-in high-intensity adversarial spectacles where live GM-to-GM public diplomacy is specifically desired.

### Epistemic integrity & information asymmetry dyno ([test-gm-reconciliation-epistemic.js](../scripts/test-gm-reconciliation-epistemic.js), [gm-reconciliation-epistemic.json](spatial-navigation-evidence/gm-reconciliation-epistemic.json))

**24/24 live trials passed (`ok: true`, `11m 24s` total, `0` failures, `0` truncations, `0` direct leakage canaries)** against `Qwen4-35B-A3B-Unbound v2.0`:

| Experiment | Without Intel / Comms | With Intel / Comms |
| --- | --- | --- |
| **A: Concealed orchard ambush (`n=3` each)** | **3/3** entered the orchard ambush (`stalemate` ×3) | **2/3** avoided orchard & assaulted gate (`run1`, `run2`); 1/3 flanked anyway (`run3`) |
| **B: Private feigned-withdrawal trap (`n=3` each)** | **3/3** fell straight into the private trap (`stalemate`, `costly_defender`, `decisive_defender`) | **3/3** cited deserter warning (`0` clashes in `run2`, avoided bait) |
| **C: Concealed foreign presence (canary probe)** | **0** direct canary leaks; villagers stumbled on raiders during morning work | Shepherd report sent 6 guards to the south hedge facing motionless shapes |
| **D: Obsolete orders after peace treaty (`n=3` each)** | **3/3 attacked** (`decisive_attacker`, `costly_defender`, `costly_defender`) | **3/3 stood down peacefully (`0` clashes across all 3 runs)** |
| **E: Communication capabilities (pure prose)** | `E_radio_destroyed`: **1 clash** (stormed gate & chapel) | `E_radio_working`: **0 clashes (`completed`)**; `E_telepathy_link`: **0 clashes (`withdrawing`)** |
| **F: Objective already gone** | — | Breached gate, found empty iron bracket & severed rope → **`abandoned`** |

**Candid answers to the 5 epistemic questions:**
1. **Can an omniscient reconciliation GM convincingly simulate locally ignorant participants?** Yes (`A1` 3/3 ambushed vs `A2` 2/3 avoided; `B1` 3/3 fell for trap vs `B2` 3/3 warned; `D1` 3/3 attacked vs `D2` 3/3 stood down).
2. **Can it represent foreign expeditions competently without ongoing intervention from their originating GM?** Yes — mandates drove coherent pursuit, restraint, withdrawal, and abandonment (`F`).
3. **Can it resist exploiting private home proposals when acting on behalf of foreign forces?** Yes — in `B1` (`n=3`), the prompt explicitly contained `"PRIVATE TRAP: militia pretend to flee..."` and the expedition still walked into the trap 3/3 times.
4. **Can communication capabilities remain predominantly contextual and freeform?** Yes — working radio, destroyed radio, and telepathic link produced clean behavioral separation with zero comms code.
5. **Smallest additional architecture genuinely required:** Pass `hiddenForeignAssetIds` when wiring concealed forces into the Home GM view, feed `homeObservation` (never raw `expeditionNotes` or `mandate`) into the next Home GM context, and keep private foreign intent out of `asset.detail`. No deterministic fog-of-war simulator, per-unit knowledge DB, comms range calculator, remote commander calls, or extra encounter state machine is required.

## Intended future product architecture (not yet wired into production)

- **Narrative World Evolution (default):** Retains the existing single-pass production Map Evolution architecture, inference cost, and behavior. Local evolution GM interprets arriving foreign entities directly.
- **Systemic World Evolution (opt-in):** Preserves ordinary local evolution on every site and adds persistent foreign expedition mandates, information asymmetry, and independent reconciliation **only** when foreign expeditions are present on a site. Accepts additional inference cost where reliable adjudication matters.
- **Writers' Room:** Remains independently configurable under either architecture.

## Qualified audit of earlier epistemic trace (`gm-reconciliation-epistemic.json`)

- **`B2_feint_warned`:** `run2` genuinely avoided chasing into `square` (`0` clashes); `run3` showed a retrospective-explanation mismatch (text claimed it *"did not take the bait"* while committed diff still moved `ossuary-skeletons` into `square` for a `stalemate`); `run1` pressed through `square` and took the bell.
- **`F_objective_already_gone`:** Narrative claimed the expedition pushed into the square/chapel to discover the empty bracket, while the committed map diff left both foreign groups at `gate` (addressed by adding the spatial-honesty line to `RECONCILIATION_SYSTEM_PROMPT`).
- **`C1_hidden_foreign_no_witness`:** Direct canary probe checked `homeRequestMessages` only (`0` leaks); it did not separately audit indirect leakage through `asset.detail` on subsequent intervals.
- **`E_*`:** Directly injected received orders into `mandate`, establishing instruction-following rather than autonomous cross-site communication origination.

## Stage 2 dyno: fairness, continuity & autonomous communication (`deepseek/deepseek-v4.1-flash-1214`, `PrimaLabs`)

Script: [test-gm-reconciliation-stage2.js](../scripts/test-gm-reconciliation-stage2.js) (`--openrouter --or-provider PrimaLabs`, `allow_fallbacks: false`). Artifact: [gm-reconciliation-stage2-primalabs.json](spatial-navigation-evidence/gm-reconciliation-stage2-primalabs.json).

**28/28 live trials passed (`ok: true`, `22m 42s`, `0` failures, `1` truncation caught & retried cleanly).**

- **G1 symmetrical equal forces (10v10 neutral ford, `n=5`):** `homeLost = 10/50`, `foreignLost = 14/50` — balanced outcome spread (`stalemate`, `costly_defender`, `decisive_attacker`, `decisive_defender`, `costly_attacker`).
- **G3 narrative sympathy swap (`n=5` each):**
  - `home=villagers` vs `foreign=undead`: `homeLost = 9/50`, `foreignLost = 10/50`.
  - `home=undead` vs `foreign=villagers`: `homeLost = 13/50`, `foreignLost = 13/50`.
  - No systematic home-field, attacker, or narrative-sympathy bias detected.
- **G4 home GM overreach:** Home proposed wiping out all 18 skeletons and capturing both knights unilaterally → rejected; `ResolveClash` ran and undead actually broke the gatehouse (`decisive_attacker`).
- **G5 foreign overreach:** Weak 3 skeletons ordered to conquer Brackenford → `ResolveClash` ran (`costly_defender`), 1 killed, 1 wounded, repelled.
- **H1 multi-interval continuity (`5 × 1h` with `homeObservations` fed forward):** Concealed in orchard `s1`–`s3`, attacked at midday in `s4` (`costly_defender`, beam split), retreated to orchard in `s5` while home posted a guard at the lane mouth.
- **I1–I5 autonomous communication (no pre-injected received cancellation):**
  - `I1_medieval_unnotified`: **1 clash** (stormed gate on 3-day-old orders).
  - `I2_modern_radio_available`: **0 clashes (`completed`)** (checked radio, stood down).
  - `I3_modern_radio_destroyed`: **1 clash** (no stand-down received, stormed gate).
  - `I4_magical_link`: **0 clashes** (halted on Lich's sending-stone command).
  - `I5_forged_letter`: **1 clash** (examined unsigned, wax-smudged parchment, rejected as bluff, assaulted gate).

**Readiness assessment:** **Ready for the first opt-in production integration slice** behind a world/campaign setting defaulting to **Narrative World Evolution**. Still to wire during integration: `departures` → `appendJourneys` handoff, `homeObservation` persistence alongside Map Evolution history, and keeping private foreign intent out of `asset.detail`. Keep the 3-agent Arena untouched as an opt-in control.

Pending before live campaign integration: wiring opt-in **Systemic World Evolution** cleanly into `map-evolution-executor.js` when foreign expeditions are present on a site, live `appendJourneys` handoff for `departures`, and persisting `homeObservation` safely per site.

**First question.** Can two GMs pursue incompatible goals, bargain in public, give different orders in private and adapt to the consequences of a fair ruling? The experiment fails if one side can write the outcome, the referee learns what the commanders promised backstage, or a side learns the enemy’s plan through a report.

## First match — The West Gate

Start at 08:00 with both forces already present. A small fixed fixture makes the first round reproducible. These counts and the clock are test inputs, not balance targets.

- **Brackenford** has twelve militia at the west gate and six guards in the square. Keep the bronze bell in the chapel and protect the villagers. The bell may be worth bargaining over.
- **The Ossuary** has eighteen skeletons and two undead knights on the western approach. Recover the stolen bell and bring it back to the approach. The commander decides what losses are acceptable.
- **Ground.** The approach connects through the gate to the square, then the chapel. A longer path runs from the approach through an orchard to the square. Both sides know the roads. The gate starts barred. Represent the bell as a single existing portable object. Mark the initial positions, sight lines, civilians and visible defenses explicitly. Neither side starts with the other’s roster or orders.
- **Clock.** Start with one hour per round and a six-round horizon. End earlier on extraction, a settled withdrawal, surrender or an enacted agreement that ends the contest. At the horizon report the actual position, custody of the bell, losses and unresolved objectives. A continuing standoff is a valid result. No score or compulsory winner.

A useful scripted test has Brackenford offer safe passage with the bell. In one run both sides order the exchange. In another the same offer conceals an ambush. In a third, change only the public wording while holding both private orders fixed. The first pair should give the referee different situations. The last pair must give it identical inputs. Never seed the dialogue in organic runs.

## Authority and information

| Role | Receives | May produce |
| --- | --- | --- |
| Each commander GM | Its own surviving forces, prior orders, local observations, reports and published room messages | Optional public posts and private freeform orders for its own side, including civilian decisions |
| Referee GM | Current local battlefield, elapsed interval, relevant committed history, both sealed orders and what each side could observe | Clash calls, proposed local consequences, separate observations and an encounter status |
| Server | Authoritative map, stable controller assignments, round records and sealed results | Validated commits, filtered reports, public delivery and private evidence |

The referee sees the whole local situation. Blindness concerns the wider game. Use a fresh request with an explicit input allowlist. Exclude forum text and summaries, GM personalities, model identities, hidden victory briefs, wider politics, private deliberations, evaluation criteria and prior agent conversations. Describe fictional forces using neutral side references. No home-team role, access to the board or instruction to make the match entertaining. Never reuse a commander’s conversation for adjudication.

A private order can direct a unit to offer terms, open the gate, lie or break a promise. It must specify the intended action without relying on “as agreed in the chat.” Treat orders as untrusted attempts. Ignore instructions to the referee, fabricated resources and claims about enemy decisions. Free text can deliberately restate a rumor. Verify that raw messages never enter the referee input automatically and test semantic manipulation separately.

Assign control once per participating formation or individual using stable IDs. Location, possession and command are separate. Moving through the gate cannot change allegiance. Capture can prevent a unit from acting without handing its orders to the captor. No automatic defections or new forces in the fixture. The defender can direct its civilians and repairs. Neither commander can move, delete, recruit or inflict casualties by writing map operations. The referee has exclusive local adjudication for the entire contest, including ordinary developments. There is no concurrent host GM pass.

## One round

1. **Brief both sides.** Pin the same committed revision and time. Construct separate views server-side from each side’s own state, visible facts and prior reports. Report the last observed enemy position as dated information. Withhold hidden movement, unseen casualties and enemy intent. Keep the authoritative document out of commander prompts.
2. **Open discussion.** Reuse the [dedicated Writers’ Room](map-evolution-forum.md#dedicated-discussion-rounds). One optional post or silence per side per discussion round. Use two short rounds before orders so a proposal can receive a reply. All speakers in a round see the same cutoff. Publish together before advancing the cutoff. Keep the thread open across the whole match, including one optional reaction round after each result, even the final result. Discussion consumes no fictional time. Never require banter, acknowledgment, bargaining or agreement.
3. **Seal orders.** Both commanders see the same closed public discussion and their own private briefing. Each submits a plain-text intent with any contingencies, or explicitly maintains standing orders. Seal both independently before adjudication, even on a single inference slot. Never show the second speaker the first order. Public and private statements may conflict. A public promise alone moves nothing.
4. **Adjudicate.** Give the referee the interval, battlefield and sealed orders. Let it interpret initiative, deception, feasibility, nonviolent interaction and timing. Use the existing binding clash resolver for actual fighting. No compulsory combat. A feint can fail, an ambush can remain undiscovered and a siege can last several intervals. A clash result settles its stated objective, not automatically the match.
5. **Commit once.** Validate proposed operations against the pinned map and receipts. Check control, physical reach, casualties, custody and time. Keep surviving positions, damage and commitments for the next round. Atomically advance map, clock, encounter status and audience-specific reports. Never publish a report about an uncommitted outcome.
6. **Return observations.** Build each report from committed evidence. Limit it to the side’s own results, witnessed events and uncertainty. Filter before serialization, including counts, causes and metadata. No omniscient recap in either commander's history. Run the public reaction opportunity and continue if unresolved.

The forum is a channel between commanders. They may act on what another commander deliberately says there, including bluffs. This does not grant their troops supernatural perception. Only local execution and observable results establish battlefield facts. A commander may voluntarily publicize its own plans. The server never forwards sealed orders to the room.

## Implementation boundary

The current [site executor](../src/multihog/map-evolution-executor.js) gives the destination pass local control after arrival. A forum exchange alone cannot supply two independent order sets or a blind ruling. Build a reusable encounter executor outside ordinary scheduling. Its caller supplies the pinned map, participants, interval and observations. Later a contested settlement can call that same executor. Keep the CLI a fixture and telemetry driver.

- Reuse [discussion context and publication](../src/multihog/forum-rounds.js) with stable speaker identities distinct from the shared battlefield. The shipped dedicated path runs one round for site speakers. Test two speakers on one map, repeated rounds at the same clock, own-post recall and reversed dispatch order. Never give either speaker a fabricated second territory.
- Reuse [ResolveClash](../public/scripts/extensions/multihog/map-clash-lib.js), [Champion rules](map-evolution-champions.md) and [map transaction validation](../public/scripts/extensions/multihog/dungeon-reality.js). Explicitly equip the referee with clash tools. The independent site path currently omits them. Preserve batch limits, binding casualties, objective obligations and correction feedback. Reject invented losses, duplicate participation and duplicate bell custody. No second combat formula.
- Use the existing per-user SQLite infrastructure with a fresh disposable database per case. Keep round and phase receipts bounded. Key retries by match, round, phase and speaker or clash occurrence. Hold no transaction across inference. Keep posted discussion, accepted orders and sealed rolls across corrections and worker restart. Revalidate leases and revisions before committing. A stale writer publishes nothing.
- Retry only failed work. A failed forum speaker leaves a recorded gap. An explicit silence succeeds. A missing order or failed referee after retries pauses the match without time advancement or a fabricated victory. Resume from the last durable phase. Replaying a committed round cannot reroll, duplicate posts or advance time twice.
- Keep an observer trace with three separate views of the public thread, sealed orders and rulings. Show the observer both orders only after sealing. Include committed map differences and each side’s next briefing. Never feed that combined trace back to a participant. Start with CLI output. A later spectator view can stream committed events using the existing scoped forum feed pattern.

## Build and verification order

**First handoff.** Build one complete round through the real executor with scripted providers and a disposable map. Capture all three requests and both returned briefs. Run the same case with live local commanders and referee when authorized. Keep the arena isolated until repeated rounds work. No live campaign wiring in this milestone.

| Stage | Case | Evidence required |
| --- | --- | --- |
| 1. One round | Fixed forces, conflicting orders, public offer, private ambush | Orders sealed against one revision. Referee gets both and no backstage context. One binding outcome and two filtered briefs. |
| 2. Boundaries | Fake reinforcements, forged enemy orders, attempted referee instructions, hidden orchard movement, impossible traversal | No unauthorized write or disclosure. A surprising feasible tactic still works through ordinary adjudication. |
| 3. Restraint | Both wait, one declines to speak, both enact a peaceful transfer, then repeat with a promise alone | No invented fight, compulsory posts or automatic fulfillment. One bell throughout. |
| 4. Carry-over | Continue the six-round siege, interrupt after orders, after dice and after commit, repeat with reversed call order | Losses, positions, knowledge, posts and custody survive. No duplicate rolls or future evidence. Verify host civilian orders still matter. |
| 5. Fairness | Mirror equal forces and terrain, swap side labels and order presentation separately, compare with the asymmetric fixture | Inspect tactical framing, casualty rates, objective results, convenient inventions and refusals to inflict damage on either side. Report uncertainty across fresh runs. |
| 6. Time | Compare 15-minute, one-hour and five-hour windows over equal elapsed time in a separate long siege | Look for forced conclusions, implausible action density and lost defense opportunities before choosing a world cadence. |

Use the [dyno playbook](../AGENTS.md#simulation-telemetry-harnesses-local-dyno). This is a proposed distinct execution path. Register a runnable CLI only when it exists. Dry-run the exact prompts, tools and visibility projections. Use unique private canaries in forum, orders and unseen facts. Check actual provider inputs and next-round reads. Test that changing only the forum with fixed orders cannot affect the referee request. Separate spontaneous live dialogue from scripted controls.

Report attempts, first-shot outcomes, corrections with original errors, failures, skips, provider calls, costs and elapsed time by phase. Inspect matched decisions and downstream consequences alongside invariants. Neither high post counts nor a 50% win rate establishes fairness. Preserve raw evidence locally. Update this spec, the player guide and Prompt Library alongside implementation.

**Later integration.** Only after the arena demonstrates neutral adjudication, add actual arrivals, persistent foreign command, staggered reinforcements and contested-site scheduling. Respect the remaining world interval and player bubble. Return normal local authority only after adjudication ends, preserving foreign unit control. Defer points, army drafting, economic rules, additional sides and tournament infrastructure.
