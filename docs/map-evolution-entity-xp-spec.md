# Map Evolution entity XP, Champions and combat modifiers

Start with [Day-one Champions and critical injuries](map-evolution-champions.md). That standalone proposal defines the first release. The full model below describes how later features fit together.

> **Proposal only.** No phase is implemented or authorized by this document. Each phase needs a separate decision. Examples, field names, probabilities, thresholds and stacking rules are provisional until validated.

**Goal.** Let a world produce recurring allies, rivals and threats through autonomous simulation. Surviving a disastrous expedition can change a creature's competence, relationships and equipment. Its next defeat can create a rescue, a succession crisis or a death. None of this requires a player, chat message or Narrator turn.

See [world simulation and scenario authoring](world-simulation-and-scenario-authoring.md) for the distinction between observable history and character knowledge, and [the transit and siege plan](map-evolution-transit-plan.md) for current clash and travel behavior.

## 1. Scope and current limits

This covers Map Evolution world entities in site and en-route `ResolveClash` battles. Keep player-bubble guards intact. Player and companion XP remains Narrator-judged through `public/scripts/multihog/xp-progression.js` and memo markers. No shared awards, status edits or progression state.

Today, `public/scripts/extensions/multihog/map-clash-lib.js` computes power from total headcount and one quality rating per side. It rolls casualties for the side. `reconcileClashCasualties` enforces a surviving headcount ceiling across map and departure records. A receipt saying three people died doesn't establish whether a named knight was one of them.

`src/multihog/map-evolution-executor.js` runs the tool loop with a per-pass pair cache. `public/scripts/extensions/multihog/map-enroute-lib.js` applies roadside outcomes to journeys. Both paths need the same rules. A cache that protects an in-memory retry doesn't establish durable replay safety.

The current solo table gives a decisive loser up to a 68% chance of death. A long history offers no mechanical protection. Conversely, winning solos have zero base kill chance. Preserve a baseline for both before tuning.

## 2. What an entity carries

| Layer | Who decides | What persists |
| --- | --- | --- |
| Innate capability and prior training | Model, grounded in established facts | Identity and history inform the base quality judgment |
| Combat exposure | Resolver | Lifetime encounter count and difficulty-weighted XP |
| Exceptional resilience | Scenario author or earned promotion | Permanent, allegiance-neutral `CHAMPION` status |
| Equipment, blessings, injuries and other conditions | Model proposes, server validates | Source-bound effects that last as long as their cause |
| Critical wound from a lethal result | Resolver | Enforced penalty and earliest recovery time |
| Tactical circumstances | Model within existing clash rules | Single engagement and its receipt |
| Outcome | Resolver | Binding result and inspectable causes |

Proposed asset fields in `map_assets.extra_json`, shown with defaults for existing entities:

```json
{
  "encounter_count": 0,
  "combat_xp": 0,
  "is_champion": false,
  "critical_wound": null,
  "modifiers": []
}
```

Use nonnegative integer counters. No inferred backfill from prose. Preserve fields through compaction, departure, travel, arrival and reload. Keep one authoritative record per entity or item, with stable identity across maps. Establish identity before the first effect or award that needs it. Never key history by a display name. No duplicate scheduler authority.

A new royal knight may already be a veteran at zero recorded XP. A dragon can be formidable without fighting a single simulated battle. An experienced fighter can lose a sword, suffer a curse and remain experienced.

## 3. Combat exposure and earned competence

Award one encounter per actual participant per finalized clash, win or lose. Count roadside battles, exclude encounters resolved by trade, passage or parley. Record awards for the dead in history without restoring a living asset. Never award again on retry, arrival or disbanding.

Compute XP from the locked receipt. A candidate formula is:

```text
award = base participation × engagement weight × underdog weight × intensity weight
```

- Use `skirmish`, `assault` and `desperate` as the existing engagement bands.
- Interpret `rolls.ratio_mod` from each side's perspective. A negative value favors an attacker XP bonus, a positive value favors a defender bonus. Equal forces get neither bonus.
- Compare absolute margin and casualty intensity as signals of difficulty. Test for double counting and incentives to take needless losses. Victory alone earns no multiplier.
- Keep formula, rounding, caps and thresholds in resolver configuration and out of model prompts. The model still influences framing and quality. Watch for repeated favorable framing, implausible underdog ratings and grinding.

Retain lifetime exposure even when the mechanical benefit saturates. Later, test diminishing returns through minimum quality tiers such as `veteran` and `elite`. Choose thresholds from observed distributions and plausible histories. Allow higher model ratings. Apply each floor only to that entity's base contribution, then apply wounds and modifiers. Never lift the entire militia to elite because one knight is present.

Counters summarize exposure. They cannot encode who betrayed whom, whether a survivor is traumatized or why two factions are enemies. Preserve significant events, opponents, debts and grudges through ordinary world history and lore. A high XP-to-encounter ratio is a clue about adversity, never proof of personality.

## 4. Individuals, groups and casualty attribution

Distinguish a tracked individual from a depleted anonymous group with one survivor. A named party of world NPCs needs stable underlying member records. Award each participating member once, preserve progress after separation and exclude absent members. Never count the party container and the same members twice. Until membership is represented reliably, keep tracked individuals separate.

Anonymous groups may carry aggregate exposure for inspection. Keep it separate from individual inheritance, quality floors and Champion rolls pending decisions on recruitment, splits and merges. Preserve ordinary group casualty behavior by default.

**Example.** Garran, Elara and eight militia take three lethal and four nonlethal casualties. Before any rescue roll, the resolver must establish which named individuals and how many militia took each result. If Garran was lethal and survives critically wounded, the final result is two dead, five wounded and eight alive. Nobody dies in his place. The objective remains lost if it was lost before his save.

Require explicit attribution in the receipt, disjoint killed and wounded sets, and totals consistent with headcount. Bind both individual outcomes and aggregate counts in model instructions, correction feedback and reconciliation. A ceiling alone cannot protect a specified survivor. Preserve existing handling of deaths, dropped cargo and blocked departures.

The allocation algorithm remains open. Test unbiased sampling without replacement as a baseline, then evaluate justified differences in exposure. Prevent roster order, model discretion after the roll or disposable escorts from automatically shielding named individuals.

## 5. Champions and critical wounds

A Champion is an exceptional individual. The designation implies no morality, faction, attitude, plot role or automatic quality tier. Authors can seed a veteran delver, dungeon lord, gifted rookie or dangerous animal. An ordinary named individual can earn the same status through survival. No automatic protection for narrative importance.

**Promotion.** When a surviving eligible individual first reaches `CHAMPION_PROMOTION_XP`, record the promotion and its cause. Recommended timing is after the current outcome, so a fatal clash cannot retroactively grant its own saving roll. Calibrate independently of quality floors. Keep survival probability fixed as XP grows.

**Lethal result.** For a healthy Champion, start testing one 70% save (explore 65–75%). Failure means permanent death. Success converts that individual's death into a critical wound. For an already critically wounded Champion, start at 0% rescue from another lethal result (explore up to 15%). Re-engagement alone doesn't cause automatic death. An ordinary wound doesn't consume the Champion save.

| Decisive solo loss without fortification or other effects | Ordinary death | Healthy Champion death at 70% save | Critically wounded death at 0% save |
| --- | ---: | ---: | ---: |
| Skirmish | 20% | 6% | 20% |
| Assault | 48% | 14.4% | 48% |
| Desperate | 68% | 20.4% | 68% |

These are conditional probabilities given the stated loss. Three independent desperate decisive losses with full recovery between them imply about a 50% cumulative chance of death. A wound penalty can also make losing more likely.

Example `critical_wound` value:

```json
{
  "active": true,
  "until_day": 6,
  "source_clash_id": "clash_014",
  "summary": "Grievously wounded at Sunken Barrow"
}
```

**Recovery.** Enforce a combat penalty while active, exactly once. Day 6 is the earliest recovery opportunity. Reaching it alone never clears the wound. Use world time across travel and independent simulation. The model judges whether care, shelter, retreat or other circumstances support recovery. Validate the transition against recorded facts and retain its cause. A stranded fighter can remain wounded, be rescued, captured or bleed out through subsequent events. Never silently expire a wound or rewrite the original clash.

Evaluate the consequences beyond survival. Who assumes command, who pursues, who offers shelter, what territory changes hands, and does the survivor later repay a debt? Leave those decisions to the model.

## 6. Model-authored buffs and debuffs

Give the model a way to register a mechanical consequence of a world event before resolution. It can propose adding, changing, suspending or removing an effect. The server validates the source, target, magnitude, timing and lifetime. It owns arithmetic, consumption and the final outcome. No direct edits to XP, survival rolls, casualty counts or past results.

### Small vocabulary, open-ended causes

| Proposed effect | Mechanical scope | Examples |
| --- | --- | --- |
| `combat_power` | Adjust the holder's contribution before computing the force ratio | Enchanted weapon, exhaustion, daylight vulnerability |
| `casualty_resistance` | Adjust the holder's casualty risk, with individual attribution | Plate armor, regeneration, disease |
| `lethal_survival` | Provide or modify a bounded chance to survive a lethal result | Blessing, one-use amulet |
| `recovery_rate` (deferred) | Change earliest recovery time | Medicine, curse |
| `movement_speed` (deferred) | Change travel time | Mount, injury, heavy cargo |

Recommend qualitative proposals with a direction and effect-specific lookup tables. Illustrative combat power changes are minor ±10%, moderate ±25%, major ±50% and exceptional +100%. Reserve legendary effects for explicitly bounded exceptional rules. Don't reuse power percentages as probability points. Keep exact mappings and limits configurable.

Example proposed records, with illustrative IDs. The server supplies stable modifier identity and links accepted changes to the causing event.

```json
[
  {
    "name": "Blackened Plate",
    "source_id": "item_018",
    "cause": "Looted from the Ashen Warden and equipped",
    "effect": "combat_power",
    "direction": "buff",
    "magnitude": "moderate",
    "duration": "while_equipped"
  },
  {
    "name": "Grave Fever",
    "source_id": "event_052",
    "cause": "Infected during the Sunken Barrow expedition",
    "effect": "combat_power",
    "direction": "debuff",
    "magnitude": "moderate",
    "until_day": 9
  },
  {
    "name": "Amulet of the Last Breath",
    "source_id": "item_021",
    "cause": "Recovered from the drowned temple",
    "effect": "lethal_survival",
    "direction": "buff",
    "magnitude": "major",
    "duration": "while_equipped",
    "charges": 1
  }
]
```

### Lifetime and safeguards

- Require an identifiable source, recorded cause, affected entity, supported effect, bounded magnitude and explicit expiry, removal condition or charge rule. Reject unsupported or ambiguous proposals with actionable feedback. A purely fictional detail can still exist without a mechanical effect.
- Bind equipment effects to the actual item identity. Keep charges on the unique source. Derive active benefits from verified ownership and equipment state. Unequipping suspends them, theft removes them from the former holder, equipping activates them for the new holder, and destruction ends them. Never duplicate a benefit or replenish a charge during transfer. If reliable ownership is missing, defer that item hook.
- Support timed conditions, source-dependent effects, one-use protections and clash-local circumstances. Enforce known conditions in code. Have the model establish contextual facts such as exposure to sunlight before the roll. Distinguish expiry at a deadline from a wound's earliest recovery date.
- Allow a source to affect distinct channels, for example armor can change both power and resistance. Deduplicate by source, target and effect. Refresh or replace a continuing effect explicitly. Never count the same benefit again in base quality, tactical edge or wound penalties.
- Recommended first experiment for power is to sum signed adjustments, clamp the combined multiplier to a positive bounded range, then sum individual contributions. Preserve existing ratio and net modifier limits. Test that meaningful equipment can change actual outcomes despite rounding.
- Apply personal resistance only to the intended participant. Avoid transferring a prevented injury to an unprotected ally. Decide how resistance affects death versus nonlethal injury before enabling it.
- For lethal protection, prefer one bounded effective survival roll per lethal result. Allow an artifact to protect an ordinary individual without granting Champion status. Define stacking with Champion resilience, wounded escalation, the consequence of an item save and exactly when a charge is spent before enabling this channel. Never permit unlimited retries or guaranteed immortality from stacking.

**Transfer scenario.** A delver recovers a legendary axe, wins territory and is later killed. A rival takes the axe. The delver's XP and history remain theirs. The axe's power and remaining charges follow the item. Future clashes should reflect the new holder, even after travel and compaction.

## 7. Resolution order and replay safety

1. Validate participants, world time and source facts. Freeze applicable effects and eligibility before rolling. Initially prefer already committed changes. If same-pass registration is supported, lock validated pre-clash changes with the input. Loot gained from a battle can influence later battles only.
2. Establish base quality, apply any earned floor per participant, then apply active power changes and the critical wound penalty. Resolve side strength, tactical context and objective with normal dice.
3. Establish casualty attribution, apply scoped resistance and resolve lethal saves. Record original and final casualties, individual outcomes, survival rolls, wounds and charge use. Generate binding instructions from final results.
4. Calculate exposure once and record awards and any subsequent promotions. Reconcile against final outcomes across site assets, departures and roadside journeys. Commit changes with the authoritative receipt in the same revision-checked operation. A rejected operation must leave no partial awards, spent charges or wounds.
5. Pin pending results across model corrections. A retry or resumed pass must reuse the locked inputs and result, including charge consumption and promotion decisions. Replaying a committed operation must be a no-op. Use a durable operation and clash identity scoped to the particular occurrence. The same opponents can legitimately fight again. Specify how pending rolls survive interruption before claiming restart safety.

Keep receipts and history bounded under existing storage rules. Preserve enough evidence to inspect why an effect applied, changed or ended, who survived and what was committed. Do not rely on reconstructing decisions from prose.

## 8. Inspection and prompt surface

Example compact, read-only view for the evolution agent:

```text
Garran Flint [CHAMPION | encounters: 7 | combat_xp: 240 | CRITICALLY WOUNDED | recovery possible Day 6]
Blackened Plate: moderate combat power buff while equipped
Grave Fever: moderate combat power debuff until Day 9
```

Omit inactive defaults. Show material active effects and remaining charges. Keep XP math, thresholds, dice and internal roll details out of prompts and world prose. Explain the modifier proposal vocabulary and constraints in relevant prompts. Keep the Prompt Library in 1:1 sync when implemented, including site and en-route contexts.

World inspection should expose effective values, sources, durations, promotion, injuries and receipt history. Preserve discovery boundaries for characters in play. Measure actual prompt cost, especially for crowded maps.

## 9. Proposed delivery and validation

Each phase is independently gated. Compare against a baseline before enabling the next mechanical change. Use deterministic offline tests for invariants and opt-in CLI dynos for world behavior. Never depend on player action.

| Phase | Deliverable | Evidence to collect |
| --- | --- | --- |
| 1. Day-one Champions | Designation, individual casualty attribution, survival, critical wounds and recovery | First-loss deaths, rescue, retreat, escalation, no displaced casualties or ordering bias |
| 2. Modifiers | Source lifecycle and power changes first, then resistance and lethal protection as their rules are settled | Equip, steal, transfer, expire, consume, replay and reject retroactive effects. Verify neutral baseline with no effects |
| 3. Exposure | Counters, member identity, receipt awards, read-only telemetry and inspection | Fight frequency, XP distributions, no duplicate awards, transport and replay integrity with unchanged combat odds |
| 4. Organic promotion | Earned status without quality floors | Multi-week simulation with zero seeded Champions. Measure emergence, longevity, turnover and recurring rivalries |
| 5. Quality floors | Bounded mechanical benefit from accumulated experience | Compare with phase 4 for veteran dominance, newcomer viability and vulnerability under debuffs |

**Calibration.** Use the 104-hour Brackenford–Sunken Barrow `combined_two_threats_arc` in `scripts/test-transit-prompt.js` as a baseline. Extend runs to Day 10 and multiple weeks for long-tail claims. Sample at 24, 48 and 104 hours and Day 10+. Include dead participants to reveal survivor bias. Inspect top histories, zero counts, cap spikes, repeated farming, Champion population share and concentration of victories. Choose thresholds from distributions and actual histories together.

**Regression cases.** Cover solos, groups, mixed rosters, frozen areas, no-clash encounters, party formation and separation, travel, interrupted retries, same opponents in later fights, transfer of a spent item, duplicate effects and forged post-loss changes. Compare protected and unprotected outcomes under controlled rolls. Test a wounded survivor in shelter versus one abandoned in hostile territory. Verify that compaction and reload preserve the effects and that subsequent agents act on them.

**Reporting.** Separate first-shot acceptance from retry recovery and from simulation quality. Capture attempt-one rejection details, rounds, state reads and final committed differences. Repeat variable outcomes with the same model and settings. Track survival conditional on lethal results separately from overall mortality. Check for lasting consequences such as lost territory, changed command or a debt influencing a later expedition.

## 10. Deferred work and decisions

- **Civilian XP.** Only revisit if compaction demonstrably loses specialist competence. A possible signal-only `civilian_xp` track uses model-proposed awards for meaningful work such as smithing, negotiation, scouting or leadership. Validate in `prepareDungeonMapTransaction` with provisional 0–10 per operation and a per-tick cap. Never feed civilian XP into combat floors, promotion or survival.
- **Exceptional individuals at creation.** Explicitly seeded Champions are supported by the proposal. Whether world generation should assign latent potential independently of history remains open.
- **Group continuity.** Decide how anonymous unit experience persists through casualties, replacements, mergers and splits before giving it mechanical weight.
- **Balance and authority.** Settle attribution, effect bounds, stacking, charge timing, wound recovery evidence and durable pending receipt handling before their respective phases. Keep new mechanical channels contingent on demonstrated simulation needs.
