# Campaign Balancing Log — The Cathedral of Ash

Running document for the autonomous campaign-balancing effort. Resumable:
update this file after every experiment, run, or change.

## Target Difficulty

| Party | Target completion | Notes |
| --- | --- | --- |
| L5 solo | 45–60% | Challenging but fair |
| L5 duo | 65–80% | **Primary baseline** |
| L5 trio | 80–90% | Party synergy rewarded |

Lower levels progressively harder, higher levels progressively easier.
No artificial level scaling or party size restrictions.

## Experiment Log

### Experiment 0: Pre-change smoke test (baseline-smoke-1)
**Conditions:** L5 duo (fighter 44 HP + cleric 35 HP), stock map, scripted short route
**Result:** TPK on turn 4. Lost 54 HP in 2 combat turns.
**Root cause:** No tier keywords in creature details → Combat Initializer defaulted
all creatures to "Soldier Tier" (HP 18-30, +5 attack, 1d10+3 damage).
5 Risen Dead at Soldier tier = ~120 HP total, ~25 damage/round incoming.
**Verdict:** Campaign massively overtuned. Tier keywords are the primary lever.

### Experiment 1: Tier keywords added (tier-test-1)
**Changes:** Added Minion/Soldier/Elite/Boss tier keywords to all creature details.
Added behavior fields. Added 4 recruitable companions. Strengthened resting rules.
**Result:** Risen Dead now Minion tier (9 HP, +1 attack, 1d4+1). Much more appropriate.
But scripted run showed "defeat" at full HP — **framework defect** in memo parser.
**Verdict:** Tier keywords work. Need adaptive pilot for realistic assessment.

### Experiment 2: Adaptive pilot added (pilot-smoke-1)
**Changes:** Added `campaign-balance-pilot.js` with 4 personalities.
Added `runPilotScenario()` to main runner. Added archetype-diverse party presets.
**Result:** Pilot successfully recruited Seraphine Vale via `join_party`.
Generated full L5 fighter sheet (49 HP, AC 20). Pilot bought supplies from Ogden.
**Verdict:** Pilot mode works. Recruitment system verified end-to-end.

### Experiment 3: Pilot baseline v1 (stopped)
**Conditions:** pilot-L5-duo-balanced, pilot-L5-solo-melee-balanced,
pilot-L5-trio-balanced. 3 runs each, 30 max turns.
**Result:** Stopped after ~15 turns. Pilot spent 9+ turns on preparation.
Minion-tier Risen Dead couldn't hit AC 22 (need 21+). Combat stalled.
**Verdict:** Minion tier too weak for L5 parties. Need tier adjustment.

### Experiment 4: Tier adjustment + focused objectives (pilot-baseline-v2, stopped)
**Changes:**
- Risen Dead: Minion → Soldier tier, count 5 → 4
- Fallen Ones: count 6 → 4
- Goatmen: count 5 → 4, Skeleton Archers: count 4 → 3
- Viper Priests: count 4 → 3, Blood Knights: count 4 → 3
- Crimson Advocates: count 3 → 2
- Pilot objectives refocused on dungeon progress (2-3 prep turns max)
- Default max turns: 40 → 50
**Result (partial, run 1 stopped at T12):**
- Pilot recruited Brother Aldric via join_party on T4 (successful)
- Pilot negotiated with Seraphine on T2-T3 but Narrator did NOT call join_party
- Narrator narrated Seraphine as part of party on T4 without tool call
- Combat Initializer included Seraphine in combat block (T7-T9) despite no join_party
- Nave combat resolved in 3 turns (vs 7+ with Minion tier)
- Mira took 10 damage (enemies focus lower-AC cleric — realistic)
- Kael (player) took 0 damage across all turns
**Verdict:** Soldier tier is minimum viable threat. Combat resolves faster.

### Framework Defects Found

1. **Memo parser false defeat** (FIXED in campaign-balance-metrics.js):
   `isDefeated` matched "Dead" in enemy names within debuff descriptions
   (e.g. "Risen Dead Seven" in a Chain Snare description). Fixed to only
   match defeat keywords at the start of the status primary text.

2. **Memo parser party member splitting** (FIXED in campaign-balance-metrics.js):
   Parser split [PARTY] members by blank lines, but State Tracker uses `- ` prefixes
   without blank lines between members. Fixed to split on HP header lines.

3. **Narrator premature join narration** (OPEN — framework issue):
   Narrator narrated Seraphine as part of the party lineup ("You have your line:
   you and Seraphine in front") without calling join_party. Combat Initializer
   then included her in the [COMBAT] block. She fought but had no persistent
   sheet in [PARTY]. The prompt guidance says "Wait for success before confirming
   the join" but the Narrator violated this. Campaign-level mitigation: made
   recruitment conditions explicit ("joins immediately when asked").

4. **Narrator inconsistent join_party usage** (OPEN — model limitation, not framework bug):
   On T2-T3 the pilot clearly expressed intent to recruit Seraphine, but the
   Narrator only roleplayed the conversation without calling join_party. On T4,
   the pilot asked for Aldric and the Narrator immediately called join_party.
   User confirmed this LLM (Qwen4-35B) is notably weaker than production models;
   recruitment reliability is expected to be better with stronger models.

5. **Combat initiative reconciliation failure** (OPEN — framework robustness):
   When the Narrator narrates a companion as present without join_party, the
   Combat Initializer includes them in [COMBAT], but the initiative system
   cannot reconcile them against the memo. Results in `COMBAT_PAUSED: Unable
   to reconcile initiative` (seen in pilot-validate-v3 run 1, T26). The framework
   should either auto-add missing combatants to the memo or exclude them from
   initiative. Root cause is the weak model not calling join_party; production
   models are expected to handle recruitment correctly.

### Experiment 5: Pilot validation v3 (pilot-validate-v3)
**Conditions:** pilot-L5-duo-balanced, 2 runs, 40 max turns, adjusted tiers v2.
**Run 1 result (26 turns, ended in framework error):**
- T1-T5: Preparation (visited Griswold, Cain, Wirt; bought lantern + bone charm)
- T6-T11: First combat at Cathedral Approach — 4 Soldier-tier Risen Dead
  (enemies moved up from nave via Map Evolution). Kael lost 11 HP net (44→33).
  Combat won after 6 turns. Meaningful but winnable.
- T12-T18: Narrator introduced a puzzle (humming bone charm, skull chain,
  anchor wire). Pilot spent 7 turns investigating. Creative content addition.
- T19-T21: Investigated Tomb of the Old King (King Leoric dormant).
- T22: Reached Bone-Lined Catacombs.
- T23-T26: Catacombs combat (4 Goatmen + 3 Skeleton Archers, Soldier-tier).
  Mira took 11 damage. Then `COMBAT_PAUSED: Unable to reconcile initiative`
  because Combat Initializer included Fil (narrated but never recruited).
**Key findings:**
- Soldier-tier Risen Dead provide meaningful first combat (11 HP lost, 6 turns)
- Map Evolution works: enemies moved from nave to Cathedral Approach
- Narrator adds creative content (puzzles) that consumes turns
- Framework error from unrecruited companion in combat block

### Experiment 6: Scripted mode with updated tiers (scripted-test-v2)
**Conditions:** L5-stock-short, scripted route, updated tiers v2.
**Result:** Combat is now dangerous — Kael lost 33 HP in 2 turns (44→35→11).
- Combat Initializer created a "Risen Dead Priest" caster variant (+3 init)
  from the "Soldier-tier undead" keyword — creative interpretation.
- Narrator attempted join_combat for catacombs reinforcements but included
  party members in the call → "No change. Specify each unscheduled party
  member once by exact sheet name."
- Scripted route is maximally aggressive (no retreat, no healing) — not
  representative of smart play. Pilot mode is more realistic.
**Verdict:** Tier keywords produce dangerous combat. Scripted mode too
aggressive for balance assessment. Pilot mode preferred.

### Experiment 7: Solo and trio pilot baseline (IN PROGRESS)
**Conditions:** pilot-L5-solo-melee-balanced + pilot-L5-trio-balanced,
1 run each, 35 max turns.
**Status:** Running in background.
**Evidence:** docs/campaign-balance-evidence/pilot-solo-trio-v1/

### Experiment 8: Solo and trio results + Depth 2 stat inflation discovery
**Conditions:** pilot-L5-solo-melee-balanced + pilot-L5-trio-balanced, 1 run each, 35 max turns.
**Solo result (DEFEATED turn 20):**
- First combat (4 Soldier-tier Risen Dead): lost 29 HP (66% of max), survived at 15/44
- Second combat: Narrator spontaneously generated "Hook-Frame Bulk" (52 HP Elite)
  — solo fighter at 15 HP was TPK'd
- Total: 47 HP lost, net -44, 2 combats
**Trio result (DEFEATED turn 20):**
- Depth 1: 0 HP loss in first combat, 9 HP in catacombs — blazed through
- Reached Depth 2 (Magma Throat) by turn 18 at full HP
- Depth 2 combat: **78 HP lost in 3 turns** — TPK on turn 20 at Bridge of Cinders
**ROOT CAUSE — LLM stat inflation in hellscape context:**
- Combat Initializer generated 44 HP, +9 attack, 2d6+4+1d6 fire for "Soldier-tier"
  Lava Maw (band: 18-30 HP, +3-6 attack) — **two tiers above the label**
- Depth 1 stats were within band (Risen Dead ~24 HP, +5 attack)
- Depth 2 stats were inflated by narrative context ("magma-crusted predators"
  in a "hellscape" reads as more dangerous)
- Also generated Magma Breath (3d6 AoE) and Molten Crust (retaliatory damage)
  — abilities appropriate for Elite+ tier on a Soldier-tier creature
**Fix applied (commit ceb3d6887):**
- Lowered Depth 2 tier keywords: Lava Maw/Viper Priests/Advocates Soldier->Minion,
  Blood Knights Elite->Soldier, Lazarus/Lord of Terror Boss->Elite
- Reduced Risen Dead count 4->3 for solo viability
- Added explicit stat scaling guidance to campaign instructions
**Verdict:** Tier keywords guide but don't strictly control LLM stat generation.
Narrative context overrides tier labels. Compensation via lower tier keywords
and explicit campaign-level stat scaling instructions.

6. **Context window overflow in long combats** (OPEN — infrastructure limitation):
   Trio validation run (pilot-trio-v2-statfix) hit `request exceeds the context
   window: prompt (66092 tokens) leaves no room to answer in the context (65536)`
   on turn 14 during the second combat. Accumulated chat history + memo + combat
   stat blocks exceeded the 65K context window. The run never reached Depth 2,
   so the stat inflation fix remains unvalidated. Long combats with many
   combatants (each with a full stat block) can overflow the context window.

### Experiment 9: Depth 2 stat fix validation (pilot-trio-v2-statfix) — FAILED
**Conditions:** pilot-L5-trio-balanced, 1 run, 30 max turns, v3 tier adjustments.
**Result:** Framework error on turn 14 — context window overflow (66,092 tokens
vs 65,536 limit). Run only reached Desecrated Nave (Depth 1), never made it to
Depth 2. Stat inflation fix is UNVALIDATED.
**Aggregate:** 14 turns, 12 HP lost, 2 combats started, 1 ended, no defeat.
**Verdict:** Need to either reduce context usage (shorter combats, fewer
combatants) or use a larger context window to validate Depth 2 balance.

## Current Tier Assignments (v3 — after stat inflation fix)

| Encounter | Creatures | Tier | Count | Notes |
| --- | --- | --- | --- | --- |
| Desecrated Nave | Risen Dead | Soldier | 3 | First fight, reduced for solo |
| Ruined Vestry | Fallen Ones | Minion | 4 | Weak imps, scatter when one falls |
| Butcher's Chamber | The Butcher | Elite champion | 1 | Mini-boss, locked door |
| Tomb of Old King | King Leoric | Elite champion | 1 | Dormant, optional |
| Bone Catacombs | Goatmen + Skeleton Archers | Soldier | 4+3 | 7 enemies, organized |
| Magma Throat | Lava Maw Pack | **Minion** (was Soldier) | 3 | Compensating for LLM inflation |
| Bridge of Cinders | Viper Priests | **Minion** (was Soldier) | 3 | Compensating for LLM inflation |
| Blood Aisle | Blood Knights | **Soldier** (was Elite) | 3 | Compensating for LLM inflation |
| Archbishop's Reliquary | Lazarus + Advocates | **Elite** (was Boss) + **Minion** (was Soldier) | 1+2 | Compensating for LLM inflation |
| Inner Sanctum | Lord of Terror | **Elite** (was Boss) | 1 | Final boss, dormant until seals broken |

## Recruitable Companions (v2 — simplified recruitment)

| Name | Role | Tier | Location | Recruitment |
| --- | --- | --- | --- | --- |
| Seraphine "Sera" Vale | Frontline warrior | Soldier | Rising Sun Tavern | Joins immediately when offered honest terms + front-line place |
| Filament "Fil" Quickfinger | Ranged scout | Minion | Village Square | Joins immediately for relic share; vanishes if things turn deadly |
| Odessa Blackwood | Arcane caster | Soldier | Pepin's Chapel | Joins immediately when told party heads to Sunken Library |
| Brother Aldric | Healer/cleric | Soldier | Pepin's Chapel | Joins immediately when asked; protects the weakest |

## Resting & Resource Pressure

- Long rest in Tristram costs 2 provisions per party member
- Village starts with 16 provisions (partyReserve)
- Provisions < 6: Ogden doubles prices, Pepin rations healing
- Provisions = 0: survivors flee, recruitment impossible
- Grain Road from Hearthwick is the only resupply line
- Hearthwick has 24 grain sacks, 1 wagon (8 sack capacity)
- Resting in dungeon is dangerous: ambush, exposure, worsening wounds

## Key Balance Insights

1. **Minion tier (+0-2 attack) is useless vs AC 20+ parties** (5-15% hit rate).
   Soldier tier (+3-6) is the minimum viable threat for L5 parties (30-45% hit rate).

2. **Enemies focus lower-AC party members.** In the nave fight, Mira (AC 20) took
   10 damage while Kael (AC 22) took 0. Realistic tactical behavior.

3. **Combat batch system resolves ~1-2 kills per harness turn.** A 4-enemy fight
   takes 3-4 harness turns. With 50 max turns and ~5 prep turns, pilots have
   ~45 turns for ~10-12 combats.

4. **Pilot preparation varies widely.** Some runs spend 9+ turns preparing,
   others go straight to the dungeon. Objectives now say "2-3 turns preparing."

5. **Recruitment conditions matter.** Vague conditions ("proves it can hold a line")
   cause the Narrator to delay join_party. Explicit conditions ("joins immediately
   when asked") produce reliable recruitment.

## Outstanding Questions

1. Are the catacombs (7 Soldier-tier) and blood aisle (3 Elite-tier) balanced for a duo?
2. Does the pilot recruit companions consistently with simplified conditions?
3. Is the resting/provision pressure meaningful or just annoying?
4. Is the Lord of Terror (Boss-tier) beatable by a L5 trio?
5. Do different pilot personalities produce meaningfully different outcomes?

## Rejected Approaches

(none yet)

## Next Steps

1. Run pilot baseline v3 with fixed recruitment conditions and adjusted tiers
2. Analyze completion rates by party size against targets
3. Iterate on remaining overtuned/undertuned encounters
4. Validate on fresh scenarios with different personalities
5. Commit changes and produce final report
