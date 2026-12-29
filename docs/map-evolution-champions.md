# Day-one Champions and critical injuries

**Standalone proposal for the first Map Evolution release in this series.** No implementation yet. This feature can ship before XP, organic promotion or a general modifier system.

A vampire lord who has ruled for six centuries can begin Day 1 as a Champion. If a band of hunters storms his castle, he can die outright. He might instead lose the castle and escape critically wounded. His followers now have a reason to hide him, and the hunters have a reason to pursue him before he recovers. The world can play out those consequences without a player or Narrator turn.

## Who can be a Champion?

Use an independent `is_champion` flag on an individually represented `CREATURE`, defaulting to false. It grants exceptional resilience regardless of species, allegiance or attitude toward the player. It grants no automatic combat strength, victory or extra XP.

- Scenario authors can designate Champions from the start. Map editors can add or remove the designation on existing individuals. Removing it doesn't heal an injury.
- The AI can designate an exceptional individual when creating it. Use this sparingly, grounded in the creature's established nature or history. A name or title alone doesn't qualify. Lock eligibility before the clash.
- Anonymous groups remain ineligible, even down to their last member. Keep player and companion progression separate.

## What happens on defeat?

Resolve the battle normally. Only a lethal result attributed to the Champion triggers this rule.

| Condition | Result |
| --- | --- |
| No active critical wound | Roll once. Start with a proposed 70% chance to survive critically wounded. Otherwise the Champion dies. |
| Active critical wound | A second lethal result kills the Champion without another save. |
| Ordinary wound or nonlethal defeat | Apply the usual result. No Champion roll. |

A save preserves the individual and leaves the battle outcome intact. In a mixed force, establish who took the lethal hit before rolling. If the vampire survives, reduce deaths by one and add one wounded survivor. Never kill a guard in his place. Today's side totals alone cannot identify the victim. Resolve this attribution for participating individuals in the first release without requiring a full party progression system.

## What makes the injury matter?

Persist `critical_wound` on the individual with the source clash, a short description and the earliest recovery day. While active, the resolver reduces that individual's combat contribution. Apply the penalty once, including when fighting alongside allies. Ordinary wounds remain distinct.

Time alone cannot heal a critical wound. Once the minimum duration has elapsed, the evolution agent assesses care and safety from world facts. Record why recovery occurred. A lord sheltered in his crypt may recover while one stranded in hostile territory remains vulnerable to capture or death. The duration and penalty are tuning decisions.

Show Champion status, wound and earliest recovery in map inspection and compact evolution context. Preserve both fields across travel, compaction and reload. Keep undiscovered information out of player knowledge.

## First-release checks

- Cover both site and roadside clashes. Lock the attributed casualty, save and final counts in the authoritative receipt. Replaying a failed pass must never reroll fate or apply an injury twice.
- Test first-hit death, survival, a second lethal hit before recovery, recovery in safety and delayed recovery in danger. Verify that unaffected groups retain their usual casualty rules.
- Check that a saved individual can lose an objective, retreat and carry the wound to another map. In an opt-in simulation run, inspect how allies and enemies respond over time.

Start with the [existing clash and transit flow](map-evolution-transit-plan.md). The [broader entity progression proposal](map-evolution-entity-xp-spec.md) can later add modifiers and let experience confer the same flag. Its long-running XP calibration is independent of this release.
