# Map Evolution plan for persistent groups, experience and optional agent tools

[Champions and critical injuries](map-evolution-champions.md) shipped. The [staged delivery plan](#9-staged-delivery-and-dynos) below governs proposed work. Start with the unchanged baseline. Each stage needs its own evidence before enabling the next. Earlier formulas, fields and examples below are design candidates only.

**Design rule.** Preserve natural language as the GM’s open-ended action space. Code maintains identity, memory, transactions, travel, combat and fair rolls. The GM judges causes, competence and consequences. A future model should be able to invent a new activity without a new action, skill registry or subsystem. Before adding a tool, demonstrate a case that compact context and existing text operations cannot handle.

**Goal.** Let a world produce recurring allies, rivals and threats through autonomous simulation. Surviving a disastrous expedition can change a creature's competence, relationships and equipment. Its next defeat can create a rescue, a succession crisis or a death. None of this requires a player, chat message or Narrator turn.

See [world simulation and scenario authoring](world-simulation-and-scenario-authoring.md) for the distinction between observable history and character knowledge, and [the transit and siege plan](map-evolution-transit-plan.md) for current clash and travel behavior.

## 1. Scope and current limits

This covers Map Evolution world entities in site and en-route `ResolveClash` battles. Keep player-bubble guards intact. Player and companion XP remains Narrator-judged through `public/scripts/multihog/xp-progression.js` and memo markers. No shared awards, status edits or progression state.

Today, `map-clash-lib.js` resolves forces with side quality and individual wound penalties. `map-champions.js` assigns casualties on mixed sides and protects eligible Champions. Group losses still reduce counts without identifying anonymous survivors. `dungeon-reality.js` can allocate entity IDs on departure. A group of forty has no forty durable careers to carry through a split.

`src/multihog/map-evolution-executor.js` and `repository.js` already seal clash results across job retries. Ordinary site evolution allows one successful clash batch. Manual instructions and independent world site passes currently omit that tool. Check roadside handling separately in `map-enroute-lib.js`. Measure each path independently. A site result in a campaign proves nothing about tool availability in a standalone world.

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

Keep anonymous records lean. Prototype stable ID, membership, encounter count and combat XP in the authoritative user database. Share descriptions, materialize individual details only when needed and reuse existing Champion and wound fields. Decide storage layout from measured write volume, export fidelity and reload cost. Never key history by name, array position or current map. Preserve unknown metadata. No competing scheduler or second writable copy of an individual.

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

Extend the [party proposal](adventurers-and-parties.md) to anonymous members. A discrete group presents one headcount and carries stable individual identities underneath. Associations may also contain distinguished creatures and homogeneous contingents. Derive headcount from disjoint living members. A person belongs to one active traveling formation at a time. Faction affiliation is separate. A group depleted to one remains a group until explicitly individualized.

Distinguishing someone exposes their existing identity. A name, personal equipment, a relationship or an independent role may warrant this without Champion status. Preserve that identity on rejoining. Abstract populations and indeterminate swarms remain aggregate until a discrete roster is established.

**Example.** Garran, Elara and eight militia take three lethal and four nonlethal casualties. Before any rescue roll, the resolver must establish which named individuals and how many militia took each result. If Garran was lethal and survives critically wounded, the final result is two dead, five wounded and eight alive. Nobody dies in his place. The objective remains lost if it was lost before his save.

Require explicit attribution in the receipt, disjoint killed and wounded sets, and totals consistent with headcount. Bind both individual outcomes and aggregate counts in model instructions, correction feedback and reconciliation. A ceiling alone cannot protect a specified survivor. Preserve existing handling of deaths, dropped cargo and blocked departures.

Keep the shipped sampling without replacement. Resolve anonymous losses to actual members without changing the existing casualty distribution, consuming extra combat dice or displacing a saved casualty.

## 5. Champions and critical wounds

A Champion is an exceptional individual. The designation implies no morality, faction, attitude, plot role or automatic quality tier. Authors can seed a veteran delver, dungeon lord, gifted rookie or dangerous animal. An ordinary named individual can earn the same status through survival. No automatic protection for narrative importance.

**Promotion proposal.** Evaluate surviving participants after the binding outcome. Compare a fixed XP threshold with accumulating individual promotion chances at milestones only if the simpler approach fails. No group pool, retroactive saves or repeat attempts on replay. A successful promotion distinguishes the existing survivor and lets the GM supply identity details in ordinary evolution.

**Shipped protection.** A healthy Champion saves on 70 or less on d100. Another lethal result while critically wounded gets no save. Re-engagement alone does not kill. The existing resolver applies the wound penalty once.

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

**Recovery.** Day D + 3 is the earliest opportunity. Time alone never clears a wound. The server checks timing and a recorded reason. The GM judges care and safety. Preserve this across travel and independent simulation.

Evaluate the consequences beyond survival. Who assumes command, who pursues, who offers shelter, what territory changes hands, and does the survivor later repay a debt? Leave those decisions to the model.

## 6. Deferred research on model-authored buffs and debuffs

Outside the delivery sequence. Require a demonstrated gap before pursuing this design. Give the model a way to register a mechanical consequence of a world event before resolution. It can propose adding, changing, suspending or removing an effect. The server validates the source, target, magnitude, timing and lifetime. It owns arithmetic, consumption and the final outcome. No direct edits to XP, survival rolls, casualty counts or past results.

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

## 7. Candidate resolution order if modifiers are ever enabled

1. Validate participants, world time and source facts. Freeze applicable effects and eligibility before rolling. Initially prefer already committed changes. If same-pass registration is supported, lock validated pre-clash changes with the input. Loot gained from a battle can influence later battles only.
2. Establish base quality, apply any earned floor per participant, then apply active power changes and the critical wound penalty. Resolve side strength, tactical context and objective with normal dice.
3. Establish casualty attribution, apply scoped resistance and resolve lethal saves. Record original and final casualties, individual outcomes, survival rolls, wounds and charge use. Generate binding instructions from final results.
4. Calculate exposure once and record awards and any subsequent promotions. Reconcile against final outcomes across site assets, departures and roadside journeys. Commit changes with the authoritative receipt in the same revision-checked operation. A rejected operation must leave no partial awards, spent charges or wounds.
5. Pin pending results across model corrections. A retry or resumed pass must reuse the locked inputs and result, including charge consumption and promotion decisions. Replaying a committed operation must be a no-op. Use a durable operation and clash identity scoped to the particular occurrence. The same opponents can legitimately fight again. Specify how pending rolls survive interruption before claiming restart safety.

Keep receipts and history bounded under existing storage rules. Preserve enough evidence to inspect why an effect applied, changed or ended, who survived and what was committed. Do not rely on reconstructing decisions from prose.

## 8. Standard and Agentic

Keep **Standard** the default. Preserve its inference workflow, including current clash rounds where available. Shared bookkeeping adds zero model calls. Introduce compact group intents through existing final operations. Measure their schema and correction costs too. Keep the current workflow available if the expanded prompt makes quiet sites materially more expensive.

**Agentic** is opt-in. Test one extra capability at a time. Both modes use the same persistent world and can alternate between passes. Standard retains facts earned in Agentic. Never require a tool call to finish a quiet tick. Defer per-site overrides, a third mode and extra settings until measurements justify them.

Default presentation for a group after exposure has been calibrated:

```text
Royal Spearmen × 40 — Experience: Moderate
  Edric the Unbroken [CHAMPION, critically wounded]
```

Edric is included in forty. Aggregate recorded experience deterministically from the living members. Start by comparing the mean with a compact distribution on mixed veteran and recruit cases. Show a distinction only if it changes a consequential decision. Omit empty fields. No roster dump, internal IDs for anonymous members, XP tables or compulsory lookup. Keep private history out of player knowledge. A dragon with zero recorded fights can still be formidable.

## 9. Staged delivery and dynos

**Current handoff.** Build the [Map Evolution Forum](map-evolution-forum.md) first. Resume this plan at stage 0 with the forum off. Stages 1–8 and their scenarios are proposed. Extend [Transit](../scripts/test-transit-prompt.js) through its production executor and disposable repositories. Its existing progression cases concern world progression and do not certify individual XP. Register new cases and flags in [AGENTS.md](../AGENTS.md) as they become runnable. Do not combine feature changes in one experiment.

### 0. Establish the baseline

Existing entry points from the repository root with Node 24.12 or later within 24.x:

```sh
node scripts/test-transit-prompt.js --suite mechanical
node scripts/test-transit-prompt.js --suite champions --dry-run
node scripts/test-transit-prompt.js --case combined_two_threats_arc --dry-run
```

For authorized local inference, remove `--dry-run` from the last two commands and append `--save <fresh-path>` separately. Inspect actual coverage. A preview proves prompt construction only. Record missing observations before changing production behavior.

**Dyno.** Measure a quiet site, a crowded garrison, a mixed Champion defeat, hostile roadside contact versus friendly parley, and the 104-hour Brackenford–Sunken Barrow arc. Repeat with no player in an independent world. Record omitted tools and skipped stages explicitly. Set a Standard token and latency tolerance from repeated baseline variation before tuning. Stop if the harness cannot distinguish successful inference from a skipped pass.

### 1. Give anonymous members continuity

Atomize discrete groups on creation in the backend. Cover existing groups once, preserving known IDs and inventing no past careers. Audit every count writer, including edits, imports and non-clash losses. Preserve surviving IDs on ordinary count changes. Require an explicit transfer when people move between groups. Prevent ambiguous edits from silently deleting distinguished members. Keep mechanics and prompt unchanged.

**Dyno.** Create 40 spearmen and a separate named guard. Compare with 2 and 99 spearmen. Advance a quiet tick, reload, compact, export and import. Retry creation and reject a stale edit. Pass when the roster has exactly one ID per living body, no duplicates or drift within a world, consistent references in copies, unchanged prompt for the same fixture and no new inference. Measure database growth and writes per tick.

### 2. Form, split, merge and disband

Use one atomic membership change for co-located participants. Support joining, leaving, splitting by count or explicit member, merging and disbanding at the actual location. Retain the identity and belongings of each distinguished member. Separate genuine recruitment from transfer. Keep anonymous remnants compact. Preserve the existing travel pipeline and a single effective location per member.

**Dyno.** Split 10 of 40 including a named captain. Send the ten away, lose two on the road, recruit three and rejoin the thirty. Expect 41 living, exactly 38 original survivors and three newcomers. Disband and reform after reload. Repeat without losses. Reject duplicate membership, distant joins, frozen-area changes and acting at home during transit. Interrupt a transfer and replay it. Pass only with exact membership, cargo and location continuity, including the next site’s view.

### 3. Record combat exposure without changing odds

Bind casualty slots to actual participants at sites and on roads. Start with encounter counts. Compare candidate XP weights from section 3 offline on the same receipts before persisting a formula. Use the job, pass and occurrence together for replay safety. A display clash ID alone can repeat. Commit awards with the outcome. Keep fatal participation in bounded history.

**Dyno.** Under identical combat rolls compare pre-stage and new casualty totals, saves and objectives. Include a group alone, mixed forces, detached members, parley, a corrected defeat, restart and a later rematch. Require one award per participant per committed clash, none for absent members or passage, and no changed odds. Inspect survival and XP distributions including the dead. If standalone sites cannot produce receipts, test enabling existing clash resolution there as a separate opt-in change and measure its cost before claiming parity.

### 4. Compress experience and surface exceptional individuals

Test the compact presentation independently of promotion. Transfer the most experienced ten when requested and recompute both aggregates. Then evaluate organic Champion emergence using section 5. Preserve ordinary individualization independently. No automatic quality floors or additional naming call.

**Dyno.** Compare a uniform forty with an equally rated mixed forty. Check the selected ten, the remaining thirty and the merged survivors after casualties. Compare compact context with a full-roster diagnostic control. Record lost distinctions and tokens. Then run zero-seeded worlds at 24, 48 and 104 hours, Day 10 and multiple weeks. Inspect deaths, repeated farming, turnover and recurring rivals. Require no retroactive save, duplicated person or invented history. Defer promotion if there is insufficient exposure to calibrate it.

### 5. Introduce optional Agentic passes

First compare identical inputs with existing capabilities only. Reuse the executor’s correction and sealed-result handling. Keep intermediate operations provisional until one revision-checked commit. Bound tool rounds, preserve binding results across restarts and fail safely on exhaustion. No silent fallback or partial writes.

**Dyno.** Alternate Standard → Agentic → Standard on the same world, both in campaign and standalone simulation. Exercise an immediate finish, a correction, a worker restart and exhausted rounds. Require unchanged identity, experience and wounds, no duplicate consequences, no extra Standard calls and explicit reporting of incomplete passes.

### 6. Let the GM award freeform experience

Trial an Agentic final operation with target, label, amount and cause. Create a pool on first use and accumulate subsequent awards. Normalize whitespace and case, reserve combat for the resolver and preserve genuinely different labels. Avoid a skill taxonomy or automatic synonym merging. Start with individuals. Test group awards separately against a frozen participant list. Keep categories sparse and measure long-run growth.

**Dyno.** A smith learns from a cracked blade, later teaches an apprentice and changes towns. Pair with routine work and an unrelated bystander. Introduce a novel discipline without code changes. Replay a corrected award and attempt a forged combat award. Verify exact totals, meaningful restraint, later use of the established skill and no leak to nonparticipants. Track duplicate labels, inflation and prompt growth.

### 7. Offer discretionary binding checks

Reuse [server dice](../src/multihog/dice-tools.js) and the shared dice engine without importing Narrator or party state. The GM chooses stakes, formula, modifier and DC before rolling. Return the binding result and leave consequences to the GM. Keep experience advisory. No mandatory check, automatic XP conversion or crafting subsystem.

**Dyno.** Pair routine horseshoe repair with forging a demon-killing blade. Force success and failure separately, then retry after interruption. Check the original stakes and DC, one sealed outcome and a later consequence consistent with it. Repeat with an unfamiliar activity. Reject rerolls of the same event while allowing a genuinely new attempt. Measure unnecessary calls and whether failures actually change the world.

### 8. Add inspection only for demonstrated gaps

Find the first consequential mistake caused by missing information. Try a better aggregate first. If it still fails, compare one scoped read tool with the same case and no tool. Respect local visibility and return only relevant established evidence.

**Dyno.** Two otherwise identical formations differ in which survivor previously served alongside a rival. Check whether that fact is available and influences a plausible later decision without dictating the reaction. Include an unrelated quiet site and private information the actor cannot know. Keep inspection only if repeated runs improve continuity enough to justify total inference cost. Zero lookups alone is no failure.

## 10. Decision after every stage

- Run dry preflight, deterministic controls and authorized local inference in that order. Use the [dyno playbook](../AGENTS.md#simulation-telemetry-harnesses-local-dyno). Each stage needs an ordinary case, invalid boundary, restraint case and multi-step carry-over. Reuse passing cases as regressions. Confirm improvements on fresh worlds.
- Compare the previous accepted stage and unchanged Standard with the same fixtures, model, settings, elapsed world time and seeds where supported. Separate independent repetitions from retries. Preserve exact commands, revision, working changes and fresh local artifact paths. Never commit raw traces.
- Report calls, rounds, corrections, prompt and generated tokens, repeated context, tool schemas, latency and storage per site tick and simulated day. Report quiet and busy sites separately. Mark missing usage unmeasured. Use observed token counts for hosted cost estimates only with stated rates. Hosted calls need explicit authorization.
- For each case record first-shot passes, exact initial rejections, recovered attempts, unresolved failures, skips and infrastructure errors. Inspect the committed diff and next agent’s actual input. Score world consequences separately from accepted operations. A valid write alone cannot demonstrate continuity.
- Stop on any identity, visibility, replay or binding-result violation. Diagnose the first divergence and retest one change at a time. Keep optional complexity out when the smaller design performs as well. Record ship, revise or defer with evidence in this document before advancing.
- For each implementation update the player guide, affected plans and Prompt Library together, run relevant Jest, Vitest and lint checks, and protect existing player and companion XP. Quality floors, general modifiers, item transfer effects and per-site budgets remain separate proposals.
