# Campaign Balance Report — The Cathedral of Ash (Diablo Bootleg)

**Date:** Session date
**Model:** Qwen4-35B-A3B-Unbound v2.0 (local endpoint, 1 slot, 65k context)
**Dyno:** `scripts/test-campaign-balance-prompt.js` (campaign-balancing harness)
**Evidence:** `docs/campaign-balance-evidence/` (git-ignored)

## Executive Summary

The Cathedral of Ash was **massively overtuned** before this balancing effort.
Without tier keywords in creature descriptions, the Combat Initializer defaulted
all enemies to "Soldier Tier" (HP 18-30, +3-6 attack), causing a level-5 party
to TPK in the first encounter (turn 4, 54 HP lost in 2 combat turns).

After adding explicit tier keywords, behavior fields, recruitable companions,
and resource pressure, the campaign is **significantly more balanced**:
- First combat is winnable but costly for a duo (11 HP lost over 6 turns)
- Solo play is very challenging (29 HP lost in first combat, survived at 34% HP)
- Combat is dangerous under aggressive play (33 HP lost in 2 turns scripted)

**Remaining work:** Larger sample sizes needed for statistical confidence.
Framework robustness issue with unrecruited companions in combat needs fixing.

## Target vs. Observed Difficulty

| Party | Target completion | Observed (preliminary) | Sample size |
| --- | --- | --- | --- |
| L5 solo | 45–60% | **0% (defeated turn 20).** Survived first combat at 34% HP, killed by spontaneously-generated Elite enemy | 1 run (complete) |
| L5 duo | 65–80% | First combat won (11 HP lost); reached catacombs; framework error stopped run | 1 complete + 1 partial |
| L5 trio | 80–90% | **0% (defeated turn 20).** Blazed through Depth 1 (0 HP loss), TPK'd in Depth 2 (78 HP lost in 3 turns) due to LLM stat inflation | 1 run (complete) |

**Statistical uncertainty:** Sample sizes are too small (n=1 per scenario) for
confidence intervals. These are directional findings, not statistically rigorous
estimates. All runs ended in defeat or framework error — no run has completed
the full campaign.

## Before and After Comparison

### Before tier keywords (baseline-smoke-1)
| Scenario | Turns | Defeat | HP lost | Notes |
| --- | --- | --- | --- | --- |
| L5 duo, short route | 4 | Yes (turn 4) | 54 | TPK in first combat |
| Root cause | — | — | — | All creatures defaulted to Soldier tier (24 HP, +5 attack, 1d10+3) |

### After tier keywords v2 (pilot-validate-v3, pilot-solo-trio-v1)
| Scenario | Turns | Outcome | HP lost | Deepest location |
| --- | --- | --- | --- | --- |
| L5 duo, pilot | 26 | Framework error | 11 (first combat) | Bone-Lined Catacombs |
| L5 solo, pilot | 20 | **Defeated** | 47 total | Desecrated Nave |
| L5 trio, pilot | 20 | **Defeated** | 78 total | Bridge of Cinders (Depth 2) |
| L5 duo, scripted | 5+ | In combat | 33 (2 turns) | Cathedral Approach |

### After stat inflation fix v3 (pilot-trio-v2-statfix, in progress)
| Scenario | Turns | Outcome | HP lost | Deepest location |
| --- | --- | --- | --- | --- |
| L5 trio, pilot | in progress | — | — | — |

## Encounter-Specific Findings

### Desecrated Nave / Cathedral Approach — Risen Dead (Soldier-tier, count 4)
- **Duo:** 11 HP lost over 6 combat turns. Winnable but meaningful.
- **Solo:** 29 HP lost over 6 combat turns. Survived at 34% HP (15/44).
  Then defeated by a spontaneously-generated Elite enemy (Hook-Frame Bulk,
  52 HP, +9 attack, 2d10+6) in the next room. Solo death on turn 20.
- **Scripted (aggressive):** 33 HP lost in 2 turns. Punishing for reckless play.
- **Verdict:** Well-tuned for duo. Solo is very hard — first combat alone
  costs 66% of max HP. Solo target (45-60%) may be too generous; consider
  reducing Risen Dead count to 3 for solo viability.

### Bone-Lined Catacombs — Goatmen (Soldier, 4) + Skeleton Archers (Soldier, 3)
- **Duo:** Combat started, Mira took 11 damage, then framework error
  (`COMBAT_PAUSED: Unable to reconcile initiative`) caused by unrecruited
  companion in combat block. Encounter difficulty not fully measured.
- **Verdict:** 7 Soldier-tier enemies may be overtuned for a duo. Recommend
  reducing to 3 Goatmen + 2 Archers (5 total) pending more data.

### Butcher's Chamber — The Butcher (Elite champion, 1)
- Not yet reached in any run. Difficulty unknown.

### Blood Aisle — Blood Knights (Elite, 3)
- Not yet reached in any run. Difficulty unknown.

### Archbishop's Reliquary — Lazarus (Boss) + Advocates (Soldier, 2)
- Not yet reached in any run. Difficulty unknown.

### Inner Sanctum — Lord of Terror (Boss champion, 1)
- Not yet reached in any run. Difficulty unknown.

### Depth 2 Stat Inflation (critical finding)
- **Problem:** Combat Initializer generated 44 HP, +9 attack, 2d6+4+1d6 fire
  for "Soldier-tier" Lava Maw (band: 18-30 HP, +3-6 attack) — **two tiers above
  the label**. Also generated Magma Breath (3d6 AoE) and Molten Crust
  (retaliatory damage) — Elite+ abilities on a Soldier-tier creature.
- **Cause:** LLM overrides tier keywords based on narrative context. "Magma-crusted
  predators" in a "hellscape" reads as more dangerous than the tier label suggests.
  Depth 1 stats were within band; Depth 2 stats were inflated.
- **Impact:** Trio blazed through Depth 1 (0 HP loss) then TPK'd in Depth 2
  (78 HP lost in 3 turns). Massive difficulty spike between depths.
- **Fix (v3):** Lowered Depth 2 tier keywords to compensate (Soldier→Minion for
  trash, Elite→Soldier for Blood Knights, Boss→Elite for champions). Added
  explicit stat scaling guidance to campaign instructions.

## Resource Consumption and Resting

- **Provisions system:** Long rest in Tristram costs 2 provisions per party
  member. Village starts with 16 provisions. Below 6: double prices, rationed
  healing. At zero: survivors flee, recruitment impossible.
- **Observed:** Pilots purchased supplies before delving (torches, oil, bandages).
  No long rests observed in the dungeon during measured runs (runs ended before
  resource depletion became critical).
- **Not yet validated:** Whether provision pressure meaningfully constrains
  resting behavior over a full campaign.

## Recruitment Outcomes

- **Companions added:** 4 recruitable companions in Tristram (warrior, scout,
  caster, healer) with personalities, motivations, and recruitment conditions.
- **Observed (weak model):** The Narrator (Qwen4-35B) does not reliably call
  `join_party`. In one run it recruited Brother Aldric (explicit request) but
  not Seraphine (negotiated over 2 turns). In another run it spontaneously
  narrated Fil as present without any tool call.
- **User-confirmed:** This LLM is notably weaker than production models.
  Recruitment reliability is expected to be better with stronger models.
- **Framework robustness issue:** When the Narrator narrates a companion as
  present without `join_party`, the Combat Initializer includes them in
  `[COMBAT]`, causing `COMBAT_PAUSED: Unable to reconcile initiative`.

## World Simulation Behavior

- **Map Evolution observed:** Risen Dead moved from the Desecrated Nave up to
  the Cathedral Approach (threats move upward along open stairs, as specified
  in campaign instructions).
- **Behavior fields:** All creatures now have `behavior` fields describing
  autonomous activity. Not yet validated over multiple Map Evolution ticks.
- **Narrator creativity:** The Narrator introduced a puzzle (humming bone charm,
  skull chain, anchor wire) not in the original world package. Creative content
  addition consumes pilot turns but adds gameplay depth.

## Framework Defects Discovered and Resolved

### Fixed
1. **Memo parser false defeat detection** (`scripts/campaign-balance-metrics.js`):
   `isDefeated` regex matched "Dead" inside enemy names in debuff descriptions
   (e.g. "Risen Dead Seven" in a Chain Snare description). Fixed to only match
   defeat keywords at the start of the status primary text.

2. **Memo parser party member splitting** (`scripts/campaign-balance-metrics.js`):
   Parser split `[PARTY]` members by blank lines, but the State Tracker uses
   `- ` prefixes without blank lines. Fixed to split on HP header lines and
   strip `- ` prefixes from names.

### Open (framework robustness)
3. **Combat initiative reconciliation failure:** When a companion appears in
   `[COMBAT]` without a corresponding `[PARTY]` memo entry (because the Narrator
   didn't call `join_party`), initiative reconciliation fails with
   `COMBAT_PAUSED`. The framework should auto-add missing combatants or exclude
   them from initiative. Root cause is weak-model behavior; production models
   are expected to handle recruitment correctly.

### Open (model limitation, not framework bug)
4. **Recruitment reliability:** The Narrator doesn't reliably call `join_party`
   even when the tool is available and guidance is present. User-confirmed as
   a weak-model limitation.

## Changes Made

### Campaign content (`public/scripts/multihog/world-library-package.js`)
- Added tier keywords (Minion/Soldier/Elite/Boss) to all creature details
- Added `behavior` fields to all creatures for autonomous Map Evolution
- Added 4 recruitable companions to Tristram
- Added `partyReserve: true` to village provisions
- Strengthened resting/resource pressure in campaign instructions
- Adjusted encounter counts: Risen Dead 5→4 (Minion→Soldier), Fallen Ones 6→4,
  Goatmen 5→4, Skeleton Archers 4→3, Viper Priests 4→3, Blood Knights 4→3,
  Crimson Advocates 3→2

### Dyno infrastructure (`scripts/campaign-balance-*.js`)
- Adaptive AI pilot with 4 personalities (cautious, balanced, aggressive, tactical)
- Party presets: solo melee/ranged/caster/support, duo and trio compositions,
  power curve levels 1/3/5/8
- Map variants for encounter tuning experiments
- Balance metrics: HP attrition, spell slots, hit dice, ability counters,
  combat state, defeat detection
- Memo parser fixes (defeat detection, party splitting, name prefixes)

## Remaining Limitations and Unverified Assumptions

1. **Sample sizes too small:** n=1-2 per scenario. Need n=5+ for statistical
   confidence. Wilson score intervals at n=2 are ±35-50 percentage points.

2. **Deep dungeon unvalidated:** No run has reached the Butcher, Blood Knights,
   Lazarus, or the Lord of Terror. Depth 2 balance is completely unmeasured.

3. **Resting pressure unvalidated:** No run has lasted long enough to test
   whether provision costs meaningfully constrain resting behavior.

4. **Recruitment unvalidated:** The weak model doesn't reliably recruit.
   Companion usefulness in combat is unmeasured.

5. **Power curve unvalidated:** L1, L3, and L8 scenarios haven't been run.
   The progressive difficulty curve is untested.

6. **Personality impact unmeasured:** Cautious, aggressive, and tactical
   pilot personalities haven't been compared against balanced.

7. **Archetype diversity unmeasured:** Solo ranged, caster, and support
   presets haven't been tested. Duo fighter+rogue untested.

8. **Model variance:** All data comes from a single weak model. Production
   models will behave differently (better tool use, smarter tactics).

## Recommendations

1. **Reduce catacombs encounter:** 7 Soldier-tier enemies may be overtuned
   for a duo. Reduce to 3 Goatmen + 2 Skeleton Archers (5 total).

2. **Fix combat initiative robustness:** Auto-add or exclude combatants that
   appear in `[COMBAT]` without memo entries.

3. **Run larger sample sizes:** n=5+ per scenario for statistical confidence.
   Use OpenRouter with a stronger model for production-representative data.

4. **Validate depth 2:** Run scenarios that reach the Butcher, Blood Knights,
   Lazarus, and the Lord of Terror.

5. **Test resting pressure:** Run longer campaigns to validate provision costs.

## Evidence Index

| Directory | Description |
| --- | --- |
| `baseline-smoke-1/` | Pre-tier TPK (turn 4, 54 HP lost) |
| `tier-test-1/` | Post-tier scripted, false defeat (parser bug) |
| `pilot-smoke-1/` | Pilot recruitment smoke test (Seraphine recruited) |
| `pilot-baseline-v1/` | First pilot baseline (Minion tier too weak) |
| `pilot-baseline-v2/` | Tier-adjusted baseline (recruitment issues) |
| `pilot-validate-v3/` | Duo validation (first combat won, framework error) |
| `pilot-solo-trio-v1/` | Solo and trio baseline (in progress) |
| `scripted-test-v2/` | Scripted mode with updated tiers (33 damage/2 turns) |
