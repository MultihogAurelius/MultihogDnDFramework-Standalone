# Campaign-balancing dyno

A headless CLI harness for evaluating whether shipped campaign content is
appropriately tuned for a given party power level. It runs full campaign
scenarios through the production generation pipeline against disposable
SQLite databases, measuring balance metrics across seeded runs.

This harness is a sibling of the [spatial navigation dyno](spatial-navigation-dyno.md).
It shares the same infrastructure patterns (disposable fixtures, production
coordinator, seeded RNG, provider probe) but scores **balance outcomes**
instead of spatial footer accuracy. The original spatial navigation harness
is untouched.

## Quick start

```sh
# Dry run — capture outbound requests without hitting the endpoint
node scripts/test-campaign-balance-prompt.js --dry-run

# Scripted scenario, 3 seeded runs
node scripts/test-campaign-balance-prompt.js --case L5-stock-full-push --runs 3 --save

# Adaptive pilot scenario (AI-driven player)
node scripts/test-campaign-balance-prompt.js --case pilot-L5-duo-balanced --runs 3 --pilot-max-turns 30 --save

# All pilot scenarios
node scripts/test-campaign-balance-prompt.js --suite pilot --runs 3 --save

# Power curve comparison (same map, different party levels)
node scripts/test-campaign-balance-prompt.js --suite power-curve --runs 3

# Regenerate report from existing evidence
node scripts/test-campaign-balance-prompt.js --summarize .balance-report-xxxx
```

## Modes

### Scripted mode (`mode: 'campaign'`)

Follows a fixed route of player actions through the world. Useful for
controlled comparisons where every run takes the same path. Combat may
stall because scripted actions don't adapt to combat state.

### Adaptive pilot mode (`mode: 'pilot'`)

An AI model plays the character turn-by-turn, seeing only player-visible
information (prior narration, own actions, character sheet). The pilot is
blind to hidden campaign information, map IDs, and evaluation criteria —
the same constraint as a human player.

Pilot personalities (defined in `scripts/campaign-balance-pilot.js`):

| Personality | Behavior |
| --- | --- |
| `cautious` | Retreats early, rests often, avoids unnecessary fights |
| `balanced` | Weighs risk vs reward, uses resources deliberately |
| `aggressive` | Pushes forward, accepts fights, rarely retreats |
| `tactical` | Focuses fire, uses terrain, conserves spell slots |

Pilot CLI options:
- `--pilot-max-turns N` — maximum pilot turns per run (default 40)
- `--pilot-model ID` — model for pilot decisions (defaults to main model)
- `--pilot-base-url URL` — endpoint for pilot (defaults to main endpoint)

## What it measures

At each turn boundary, the harness snapshots the state tracker memo and
extracts:

| Metric | Source | Why it matters |
| --- | --- | --- |
| Player HP current/max | `[CHARACTER]` HP header | Attrition tracking |
| Party HP current/max | `[PARTY]` member sheets | Companion survivability |
| Spell slots available/max | `Spells: Level N (avail/max)` lines | Caster resource depletion |
| Hit dice current/max | `HD: dX (current/max)` | Healing resource depletion |
| Ability counters | `Abilities: Name (effect; N/M per cadence)` | Martial resource depletion |
| Combat state | `[COMBAT]` block presence | Encounter frequency |
| Defeat | HP <= 0 or Status starting with dead/dying/incapacitated/unconscious/defeated/slain | TPK detection |
| Conditions | Status line changes | Debuff accumulation |

Per-turn deltas are aggregated into campaign-level metrics: total HP loss,
total resources spent, combat count, defeat turn, and net HP change.

## Party presets

Defined in `scripts/campaign-balance-cases.js` as `PARTY_PRESETS`. Each
preset is a full `[CHARACTER]` (and optionally `[PARTY]`) memo block
injected into the tracker before the campaign starts.

| Preset | Description |
| --- | --- |
| `level-1` | Solo fighter, 10 HP, basic gear. Expect TPK on full push. |
| `level-3` | Fighter + cleric, 24/18 HP. Mid-tier starting party. |
| `level-5` | Fighter + cleric, 44/35 HP, full spell complement. **Primary test tier.** |
| `level-8` | Fighter + cleric, 68/59 HP, elite gear. Expect easy clear. |
| `solo-melee` | L5 fighter alone, 44 HP, AC 22. No healing except Second Wind/HD. |
| `solo-ranged` | L5 ranger alone, 38 HP, AC 17. Mobile, high ranged damage, fragile. |
| `solo-caster` | L5 mage alone, 27 HP, AC 13. Devastating spells, very fragile. |
| `solo-support` | L5 cleric alone, 35 HP, AC 20. Self-healing, Turn Undead. |
| `duo-fighter-rogue` | L5 fighter + rogue, 44/33 HP. High damage, no healer. |
| `trio-balanced` | L5 fighter + rogue + cleric, 44/33/35 HP. Full party. |

## Map variants

Defined in `scripts/campaign-balance-cases.js` as `applyMapVariant()`.
Each variant modifies the shipped world package before import:

| Variant | Adjustment | Purpose |
| --- | --- | --- |
| `stock` | No changes | Baseline |
| `swarm` | Double all creature counts | Test whether numbers alone overwhelm |
| `champions-only` | Remove all non-champion creatures | Test champion-focused difficulty |
| `no-champions` | Remove all champions | Test trash-only difficulty |
| `reinforced` | +50% counts, upgrade one threat tier | Test harder content |
| `weakened` | Halve counts, remove champions | Test easier content |
| `gauntlet` | Double counts, activate dormant, upgrade tiers | Maximum difficulty |

## Scenario suites

| Suite | Purpose |
| --- | --- |
| `baseline` | Level 5 party on stock map, three route lengths (scripted) |
| `variants` | Level 5 party across all map variants (scripted) |
| `power-curve` | Same map and route across party levels 1/3/5/8 (scripted) |
| `pilot` | Adaptive AI pilot across party sizes, archetypes, and personalities |

## Campaign content: The Cathedral of Ash

The Diablo Bootleg world package (`buildDiabloBootlegWorld` in
`public/scripts/multihog/world-library-package.js`) uses explicit tier
keywords in creature `detail` fields to guide the Combat Initializer:

| Tier | HP | AC | Attack | Usage in campaign |
| --- | --- | --- | --- | --- |
| Minion-tier | 8–15 | 10–12 | +0–2 | Risen Dead, Fallen Ones, townsfolk |
| Soldier-tier | 18–30 | 13–15 | +3–6 | Goatmen, Skeleton Archers, Lava Maw, Viper Priests, recruits |
| Elite-tier | 35–60 | 15–17 | +7–10 | Blood Knights, The Butcher, King Leoric |
| Boss-tier | 60–120 | 17–19 | +11–15 | Archbishop Lazarus, Lord of Terror |

Four recruitable companions are available in Tristram:
- **Seraphine "Sera" Vale** (warrior, inn) — former cathedral guard, frontline tank
- **Filament "Fil" Quickfinger** (scout, square) — gutter-born ranged skirmisher
- **Odessa Blackwood** (caster, chapel) — hedge witch seeking the Bound Grimoire
- **Brother Aldric** (healer, chapel) — guilt-ridden priest, Pepin's former apprentice

Resting in Tristram consumes village provisions (2 per party member per
long rest). When provisions fall below 6, prices double and healing is
rationed. At zero, survivors flee and recruitment becomes impossible.
The Grain Road from Hearthwick is the only resupply line.

## Report output

The report (`report.md` in the evidence directory) includes:

- **Balance summary by scenario** — defeat rate, avg HP loss, avg slots spent, avg net HP
- **Power curve** — how different party levels fare against the same content
- **Map variant comparison** — with automated verdicts (too easy / reasonable / challenging / hard / brutal)
- **Per-turn detail** — HP before/after, slots spent, combat state for every turn
- **Map threat assessment** — creature counts and threat scores per area

Evidence is written to `docs/campaign-balance-evidence/` (ignored by Git).

## Files

| File | Role |
| --- | --- |
| `scripts/test-campaign-balance-prompt.js` | Main runner — CLI, scenario loop, pilot loop, provider probe, report |
| `scripts/campaign-balance-cases.js` | Party presets, map variants, routes, scenario definitions |
| `scripts/campaign-balance-fixture.js` | Disposable DB fixture, world import, party injection |
| `scripts/campaign-balance-metrics.js` | Memo parsing, delta computation, threat assessment |
| `scripts/campaign-balance-pilot.js` | Adaptive pilot — personalities, prompt builder, loop detector |

## Caveats

- The Narrator is an LLM making judgment calls. Balance metrics reflect
  model behavior, not deterministic game mechanics.
- HP loss depends on Narrator adjudication of damage, which varies between
  runs even with identical seeds.
- Spell slot and ability tracking depends on the State Tracker agent
  correctly updating the memo.
- A clean run does not prove content is balanced — it may indicate the
  Narrator is too lenient. Use multiple seeded runs and compare
  distributions.
- Threat scores in the map assessment are rough heuristics based on
  creature counts, champion flags, and detail-text tier keywords. They are
  a starting point for review, not a substitute for live runs.
- The adaptive pilot adds its own LLM variance on top of Narrator variance.
  Pilot personality significantly affects outcomes — compare like-for-like.
- Scripted mode combat can stall when fixed actions don't adapt to combat
  state. Use pilot mode for realistic balance assessment.
