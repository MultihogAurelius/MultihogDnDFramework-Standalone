# Ruleset Customization Architecture Audit

- **Report date:** 2026-12-30 (UTC)
- **Repository:** Multihog
- **Source:** Contributor-supplied source trace and read-only Node function probes
- **Audit-reported checkout:** `134d5ba7e`
- **Documentation-time checkout:** `cbbe39c5ddbb8d26ea0feab23fea4504916b4bd2` (clean when this report was added)
- **Verification method:** Source tracing and read-only probes; no Jest/Vitest suites, browser/UI automation, or CLI dyno

> **Integration boundary:** The conclusions, probes, and line anchors below belong to the supplied audit at `134d5ba7e`. Adding this document did not rerun those probes against the documentation-time checkout. Links were converted from absolute local-file URLs to repository-relative links. One supplied citation used the nonexistent `public/scripts/extensions/multihog/module-prompt.js` path; it was corrected to the audited tree’s actual `public/scripts/multihog/module-prompt.js`. Other technical content was preserved.

## Conclusion

Multihog has a substantial customization layer, but **not a unified ruleset engine**. The main remaining blockers are executable stock policies that run alongside `customRng`, rather than D&D wording in prompts alone.

A genuinely different ruleset can be approximated today by disabling or manually rewriting several subsystems. A cartridge alone does not reliably reproduce that ruleset in a fresh campaign.

The highest-priority decoupling targets are:

1. Managed combat and initiative.
2. HP-shaped actor, roster, status, and clock parsing.
3. Fixed level-up output schemas.
4. Independent bench, travel, and Map Evolution resolvers.
5. Cartridge portability for mechanics settings.

## What already works

| Capability | Evidence | Important boundary |
|---|---|---|
| Custom RNG / Dice Builder | Seven declarative operations are defined in [`custom-rng.js:3-10`](../../public/scripts/multihog/custom-rng.js#L3-L10). The server freezes the policy and compiled tools into the prompt snapshot in [`repository.js:3320-3328`](../../src/multihog/repository.js#L3320-L3328), and executes them through [`dice-tools.js:46-67`](../../src/multihog/dice-tools.js#L46-L67). | Covers Narrator tools and combat batches, not every server-side mechanic. [`docs/dice-builder.md:35`](../../docs/dice-builder.md#L35) explicitly says the separate combat initializer still handles initiative. |
| Prompt and module overrides | Active unlocked base-section overrides bypass stock transforms in [`managed-main.js:57-63`](../../public/scripts/multihog/managed-main.js#L57-L63). Custom fields can participate in `EXACT`/`INSERT`/`DELETE` patches through [`module-prompt.js:10-33`](../../public/scripts/multihog/module-prompt.js#L10-L33). | This is prompt/memo customization, not an executable combat or progression adapter. |
| Game Systems and cartridges | Game System approval creates linked GM content and tracker fields in [`game-system-approval.js:96-164`](../../src/multihog/game-system-approval.js#L96-L164). Cartridges can carry `customRng` and other configuration. | A Game System is currently a prompt/tracker bundle, not a general rules engine. |
| Progression opt-outs | `modules.xp === false` bypasses progression processing at [`src/multihog/progression.js:335`](../../src/multihog/progression.js#L335). `stockProgression === false` selects memo-XP handling at [`src/multihog/progression.js:140-146`](../../src/multihog/progression.js#L140-L146). | Memo XP still requires numeric level/XP/threshold fields. Non-XP advancement needs XP disabled or manual/custom handling. |
| LLM initiative | Only `stock` and `llm` modes exist in [`combat-settings.js:3-11`](../../public/scripts/multihog/combat-settings.js#L3-L11). LLM mode relaxes Ref validation and accepts model-authored order in [`combat-initializer.js:296-300,488-497`](../../src/multihog/combat-initializer.js#L296-L300). | It does not remove the HP/`Att/def:`/`Status:` combatant contract, and it uses generic `RollDiceBatch`, not the custom RNG profile. |
| Flexible UI footers and generic memo text | Flexible FP/CP/custom footer parsing exists in [`footer-layout.js:31-53`](../../public/scripts/extensions/multihog/src/ui/panel/footer-layout.js#L31-L53). | The server has separate, narrower footer and status parsers; UI flexibility does not imply server automation support. |

World Drift is also **not** in the fixed-resolver category: its weights are policy-driven through [`world-drift-config.js:46`](../../public/scripts/multihog/world-drift-config.js#L46).

---

## Prioritized findings

### 1. Critical — managed combat is still a stock HP/d20 rules engine

**Executable evidence**

- [`validateInitializedCombatBlock`](../../public/scripts/multihog/combat-tool-contract.js#L217-L280) requires:
  - numeric current/max HP;
  - an `Att/def:` line;
  - a `Status:` line;
  - numeric `Ref` when `requireRef` is true;
  - structured `Spells:` lines when supplied.
- [`rollCombatInitiative`](../../public/scripts/multihog/combat-tool-contract.js#L320-L360) calls `rollDie(20)` and calculates `d20 + modifier`. Combat arrivals use the same stock path in [`combat-arrivals.js:39`](../../src/multihog/combat-arrivals.js#L39).
- Custom RNG does not suppress managed combat: [`repository.js:3320-3328`](../../src/multihog/repository.js#L3320-L3328) compiles custom dice and independently adds `start_combat`/`join_combat`.
- Turn scheduling reads HP, `Status: dying`, incapacitation terms, `COMBAT ROUND`, and player participation in [`combat-batches.js:51-113`](../../public/scripts/multihog/combat-batches.js#L51-L113).
- Ordinary zero-HP enemies are archived with `Status: Dead` in [`combat-persistence.js:74-97`](../../public/scripts/extensions/multihog/src/state/combat-persistence.js#L74-L97). The configurable death-rule prompt changes narrative direction, not that executable archive behavior; see [`combat-chain.js:42-57`](../../src/multihog/combat-chain.js#L42-L57).
- Disabling the combat module removes the tool, but an existing `[COMBAT]` block still goes through `partitionResolvedCombatants` during memo merging at [`memo-processor.js:442`](../../public/scripts/extensions/multihog/memo-processor.js#L442).

**Direct probe at the audited code**

```text
No-HP combatant:
  ok: false
  error: "No valid combatant stat blocks were found inside [COMBAT]."

HP combatant without Att/def:
  ok: false
  error: "Combatant \"Bandit\" is missing an Att/def: line."

Stock initiative with an injected roller:
  requested die sides: [20, 20]
  order: "Initiative/Turn Order: Hero (10) -> Bandit (9)"
```

**Existing workaround**

`initiativeMode: 'llm'` can use fixed order or raw formulas, but [`combat-initializer.js:233-274`](../../src/multihog/combat-initializer.js#L233-L274) exposes only `RollDiceBatch`; [`dice-tool-contract.js:37-63`](../../public/scripts/multihog/dice-tool-contract.js#L37-L63) is a generic formula roller, not `compileCustomRng`/`renderCustomRoll`. HP, `Att/def:`, and `Status:` remain required.

**Recommended seam**

Add a ruleset-owned combat adapter covering:

```text
parseCombatant → validateInitializedBlock → initiative/order
→ action eligibility → defeat/status semantics → round advancement → archive
```

Keep the current implementation as the default `stock` adapter. An incompatible custom policy should explicitly disable or reject stock combat tools rather than silently applying D&D mechanics.

Ordinary Narrator attack/damage adjudication is a separate path; I did not find a general server-side ordinary attack resolver equivalent to this managed-combat pipeline.

---

### 2. Critical — actor identity, roster, status, and clock automation assume HP/Level syntax

**Executable evidence**

- [`memoActors`](../../public/scripts/multihog/memo-actor-identity.js#L19-L45) has a generic first-line path for `CHARACTER`, but `PARTY`/`BENCHED PARTY` discovery relies on HP headers or `Name:`/`Level`/`Benched` patterns. `COMBAT` has no equivalent generic primary-name path.
- Those actors feed UUID binding in [`memo-actors.js:24-35`](../../src/multihog/memo-actors.js#L24-L35), combat rosters in [`combat-tool-contract.js:159-183`](../../public/scripts/multihog/combat-tool-contract.js#L159-L183), and progression/preparation rosters.
- [`scanMemoStatuses`](../../src/multihog/tracker-status-duration.js#L330-L432) requires an HP-shaped owner header before scanning `Status:` timers.
- Server footer-clock extraction accepts only lines beginning `Level N |` in [`tracker-status-duration.js:136-173`](../../src/multihog/tracker-status-duration.js#L136-L173), despite the flexible UI footer parser.
- Round-status expiration is appended and scanned independently of ordinary timed-duration eligibility in [`state-tracker-executor.js:154-158,530-533`](../../src/multihog/state-tracker-executor.js#L154-L158). Thus an HP-shaped custom sheet can still receive stock round-expiration handling.

**Direct probe**

```text
[PARTY]
Kit Rooke
FP: 10/10
Skills: Stealth 12
[/PARTY]

→ actors: []
→ UUID bindings: {}
→ combat roster: []

Adding "Name: Kit Rooke":
→ actor discovered
→ UUID binding created
→ combat roster discovered
```

A custom `Name:`/`FP:` sheet with `Status: Blessed (2h)` produced no status entries and no notices. The HP control using `Kit Rooke: 10/10 HP` produced a timer and advanced `2h` to `1h 30m` after 30 minutes.

This is not a universal bare-name failure—`CHARACTER` has a limited generic path—but it is a real roster and automation boundary for custom party sheets.

**Impact**

Custom sheets can miss durable UUID identity, combat/progression rosters, timed statuses, round cleanup, bench/relocation handling, and some portrait/vitals rendering. Some cases are silent; other recognized malformed headers do produce notices.

**Recommended seam**

Use one ruleset-supplied actor/resource/clock adapter shared by server automation and browser rendering. Preserve the plain-text memo contract: ambiguous custom text should remain untouched and manually editable, not be forced through a new mandatory schema.

---

### 3. High — automatic level-up cannot represent arbitrary custom advancement

**Executable evidence**

- [`level-up-contract.js:13-14`](../../public/scripts/multihog/level-up-contract.js#L13-L14) fixes:

```text
SECTION_TAGS = CHARACTER, PARTY, BENCHED PARTY, ABILITIES, SPELLS
CHOICE_STEPS = attribute, feature, bab, skills, spells, other
```

- [`level-up-generation.js:17-60`](../../src/multihog/level-up-generation.js#L17-L60) uses `additionalProperties: false` and requires D&D-named gain fields including `hpGainSummary`, `babAndAprSummary`, and `skillPointsSummary`.
- Normalization and application only process the fixed section list in [`level-up-generation.js:279-288`](../../src/multihog/level-up-generation.js#L279-L288) and [`level-up-contract.js:161-190`](../../public/scripts/multihog/level-up-contract.js#L161-L190).

Therefore advancement stored in `[WOUNDS]`, `[SANITY]`, `[SONGS]`, inventory, or another custom module cannot be returned through this agent’s `updatedMemoSections`, even if the prompt is customized.

**Important mitigations**

- XP-off is a real bypass.
- Custom memo-XP supports custom thresholds.
- The level-20 limit applies to the **stock** progression branch at [`src/multihog/progression.js:149-150`](../../src/multihog/progression.js#L149-L150), not universally to memo XP. The existing test exercises level 22 → 23 in [`progression.test.js:34-53`](../../public/scripts/extensions/multihog/tests/progression.test.js#L34-L53).
- `suggestLevel` advice can still be sent for custom memo-XP at [`src/multihog/progression.js:100-146`](../../src/multihog/progression.js#L100-L146), but that is advisory model input, not proof that D&D gains are forcibly applied.

**Recommended seam**

Separate advancement policy from the stock XP calculator. Make enabled memo sections, output schema, normalization, choice steps, and advice ruleset-supplied; retain the current fixed schema as the stock adapter.

---

### 4. High — bench, travel, and world simulation bypass the custom RNG policy

#### Bench returns

[`bench-timers.js:17-64,303-312`](../../src/multihog/bench-timers.js#L17-L64) contains:

- keyword mapping to `Survival`, `Perception`, `Investigation`, `Stealth`, `Persuasion`, and `Medicine`;
- ETA clamping to 1–720 hours and DC clamping to 5–30;
- fixed early-return probability/ratio settings;
- `secureRollDie(20) + timer.modifier`;
- natural-20/natural-1 and ±10 critical tiers.

Bench XP also uses fixed reward weights and outcome multipliers in [`public/scripts/multihog/progression.js:28-33`](../../public/scripts/multihog/progression.js#L28-L33) and [`src/multihog/progression.js:368-373`](../../src/multihog/progression.js#L368-L373).

There is a real opt-out: [`bench-contract.js:4-7`](../../public/scripts/multihog/bench-contract.js#L4-L7) disables bench triggering when the relevant modules are disabled.

#### Travel

[`party-travel.js:296-330`](../../src/multihog/party-travel.js#L296-L330) performs:

- road-crossing checks with `die(100) > chancePct`;
- 180-minute exposure intervals;
- `die(20) >= 10` for event occurrence;
- a second d20 for negative/ambiguous/favorable outcomes.

[`repository.js:3301-3302`](../../src/multihog/repository.js#L3301-L3302) sets `travelEvents` false when `customRng` is active. That **disables** the built-in random-event branch; it does not delegate it to the custom profile. The separate road-crossing d100 path remains.

#### Map Evolution and en-route combat

- Encounter chance is calculated from fixed posture visibility and clamped to 10–90% in [`map-enroute-lib.js:105-116`](../../public/scripts/extensions/multihog/map-enroute-lib.js#L105-L116).
- The executor seals a d100 and compares it to that chance in [`map-evolution-executor.js:630-681`](../../src/multihog/map-evolution-executor.js#L630-L681).
- `ResolveClash` uses fixed quality/fortification/casualty rules, a logarithmic power ratio, two d6 per side, margin bands, and d100 casualty tables in [`map-clash-lib.js:180-243,380-448`](../../public/scripts/extensions/multihog/map-clash-lib.js#L180-L243).
- Champions receive a fixed d100 critical-wound save in [`map-champions.js:21-38`](../../public/scripts/extensions/multihog/map-champions.js#L21-L38).
- En-route validation explicitly rejects `clash` or `destroyed` without `ResolveClash` receipts in [`map-enroute-lib.js:424-432`](../../public/scripts/extensions/multihog/map-enroute-lib.js#L424-L432).

**Site-level nuance:** ordinary Map Evolution’s default prompt mandates `ResolveClash` in [`map-evolution-prompt.js:19`](../../public/scripts/extensions/multihog/map-evolution-prompt.js#L19), but the executor merely offers the tool at [`map-evolution-executor.js:897-904`](../../src/multihog/map-evolution-executor.js#L897-L904). The transaction validator requires an actor for `DEAD`/`DESTROYED`, not a universal clash receipt ([`dungeon-reality.js:185`](../../public/scripts/extensions/multihog/dungeon-reality.js#L185)). A fully replaced site prompt can therefore omit the stock resolver; the en-route path cannot.

**Recommended seam**

Inject a frozen world-rules adapter with separate `encounterChance`, `rollEncounter`, and `resolveClash` operations. Preserve the existing sealed-roll, retry, receipt, and idempotency behavior.

---

### 5. High — cartridges do not round-trip a complete ruleset configuration

A direct payload probe found:

```text
payload fields: 134
fields covered by selective groups: 129
ungrouped:
  worldInstructionsPrompt
  worldDraftSystemPrompt
  chronicleSystemPrompt
  mapStudioSystemPrompt
  combatInitiativePrompt

initiativeMode present in payload: false
combatInitiativePrompt present in payload: true
```

The loader applies only the union of selected group keys in [`cartridge-load.js:309-328`](../../src/multihog/cartridge-load.js#L309-L328); new-campaign preparation uses the same groups at [`cartridge-load.js:545-578`](../../src/multihog/cartridge-load.js#L545-L578).

Specific consequences:

- `initiativeMode` is global configuration in [`schema-registry.js:106`](../../public/scripts/multihog/schema-registry.js#L106) and is absent from [`CARTRIDGE_PAYLOAD_KEYS`](../../public/scripts/extensions/multihog/src/state/factory-and-diff.js#L531-L602).
- `combatInitiativePrompt` exists in [`gameplay-prompts.js:321`](../../public/scripts/multihog/gameplay-prompts.js#L321), but the `progressionAndCombat` group includes only `combatInitializerPrompt` and `combatDeathRulePrompt` in [`factory-and-diff.js:651-662`](../../public/scripts/extensions/multihog/src/state/factory-and-diff.js#L651-L662).
- Missing or invalid mode falls back to `stock` through [`combat-settings.js:10-11`](../../public/scripts/multihog/combat-settings.js#L10-L11).

The four world/chronicle/map-studio omissions may be intentional global-authority exclusions; I would not label all five as defects without checking the intended load contract. The initiative omission is directly ruleset-relevant.

A related portability gap exists for independent worlds: world creation seeds empty preferences in [`world-simulation.js:201-212`](../../src/multihog/world-simulation.js#L201-L212), and the world-library campaign allowlist contains only `worldInstructions`, `mapEvolutionCurveballs`, and `syspromptModules` in [`world-library-package.js:287-288`](../../public/scripts/multihog/world-library-package.js#L287-L288). If independent worlds are expected to inherit a campaign ruleset, that needs an explicit design decision.

**Recommended seam**

Carry a campaign-scoped, frozen ruleset policy in the cartridge, with explicit campaign-versus-global authority and stock-campaign isolation tests. Do not silently change shared global settings during a load.

---

### 6. Medium — custom activation can leave contradictory stock instructions

These are mostly **editable defaults or settings-hydration issues**, not independent proof that customization is impossible.

- The shipped Narrator prompt is extensively D&D-specific: [`sysprompt.txt:2-74`](../../public/scripts/extensions/multihog/sysprompt.txt#L2-L74), [`sysprompt.txt:106-143`](../../public/scripts/extensions/multihog/sysprompt.txt#L106-L143), and [`sysprompt.txt:193-258`](../../public/scripts/extensions/multihog/sysprompt.txt#L193-L258).
- Custom RNG replaces `<rng_system>` and applies only a small set of exact regex replacements to `combat`, `loot`, `random_events`, and `resting` in [`prompt-sections.js:43-53`](../../public/scripts/multihog/prompt-sections.js#L43-L53). Most other stock text remains unless an authored override is active.
- NPC instructions still mention `max HP`, `BAB/APR`, `AC`, saves, attributes, and HD in [`module-instructions.js:153-164`](../../public/scripts/extensions/multihog/src/state/module-instructions.js#L153-L164).
- Combat module rules such as `DEFEATED COMBATANTS` and `ONE ENTRY PER COMBATANT` are appended even to customized combat prompts in [`module-prompt.js:132-141`](../../public/scripts/multihog/module-prompt.js#L132-L141).
- The Character Creator state reader requests `CREATION_KEYS` but not `progressionSettings` in [`character-creator-state.js:18-27`](../../public/scripts/multihog/character-creator-state.js#L18-L27). The creation prompt can consequently take the stock-XP branch and still call `suggestLevel` at [`creation-prompts.js:160-191`](../../public/scripts/multihog/creation-prompts.js#L160-L191). `customCreationEnabled` suppresses the stock combat guide, but not every residual advice path.

**Recommended seam**

Activate a complete ruleset prompt/module profile atomically, and hydrate creation UI from the same effective progression policy used by the server.

---

## Smaller and conditional findings

| Area | Classification | Finding |
|---|---|---|
| Manual `/roll` | Executable default + presentation | [`narrative-policy.js:5-13`](../../public/scripts/multihog/narrative-policy.js#L5-L13) reads only legacy/d100 settings; [`manual-dice.js:12-38`](../../public/scripts/multihog/manual-dice.js#L12-L38) defaults to d20/d100, and [`narrative-hooks.js:60-62`](../../public/scripts/extensions/multihog/narrative-hooks.js#L60-L62) can default to legacy d6. Explicit formulas still work. |
| Roll badges | Presentation | [`script.js:3826-3837`](../../public/script.js#L3826-L3837) can enable stock check verdict decoration when RNG is off or no custom RNG is active. This is not server-side adjudication. |
| Dice expressiveness | Design boundary | [`dice-engine.js:2-61`](../../public/scripts/multihog/dice-engine.js#L2-L61) supports bounded dice/constants, `+`/`-`, and keep/drop, but not general parentheses, opposed rolls, or arbitrary reroll expressions. Custom `pool` reports matches/total but not a required-success-count outcome. [`docs/dice-builder.md:23`](../../docs/dice-builder.md#L23) recommends raw dice plus model adjudication for unsupported mechanics. |
| Recruitment | Executable roster policy | [`party-recruitment.js:48`](../../src/multihog/party-recruitment.js#L48) hard-codes a five-member party cap. Custom prompts relax strict D&D field validation at `:82-118`, but do not remove the cap or the exact `[PARTY]` wrapper requirement. |
| Instant Action onboarding | UI/default limitation | [`instant-action-instructions.js:17-67`](../../public/scripts/extensions/multihog/src/state/instant-action-instructions.js#L17-L67) recognizes levels 1–20, randomizes 1–10, and defaults to level 1. `noLevel` is an existing levelless workaround. |
| Combat footer/rendering | Presentation unless separately traced | [`completeCombatFooter`](../../public/scripts/multihog/prompt-snapshot.js#L430-L451) can append stock HP/XP/Level text, and renderer vitals/entity anchors retain HP assumptions. Flexible custom rendering exists, so these should not be confused with server mechanics. |

## Test coverage gap

Existing tests cover useful slices:

- custom RNG operations and Narrator execution: [`custom-rng.test.js:14-83`](../../tests/custom-rng.test.js#L14-L83) and [`narrator-dice.test.js:156-219`](../../tests/narrator-dice.test.js#L156-L219);
- generic `EXACT` patching of nonstandard FP text: [`tracker-stat-diff.test.js:6-33`](../../tests/tracker-stat-diff.test.js#L6-L33);
- memo XP beyond level 20: [`progression.test.js:34-53`](../../public/scripts/extensions/multihog/tests/progression.test.js#L34-L53);
- flexible footer UI parsing: [`status-footer.test.js:32-41`](../../public/scripts/extensions/multihog/tests/status-footer.test.js#L32-L41).

I did **not** find one test covering the complete chain:

```text
custom cartridge load
→ custom 3d6 roll-under
→ non-HP combat or explicit incompatible-policy rejection
→ custom tracker/status ownership
→ custom or disabled advancement
→ bench/travel/off-screen combat
→ retry/restart without duplicate rolls or awards
```

The existing stock combat/XP fixtures are appropriate for a stock adapter; they are not evidence that every custom ruleset is impossible.

## Recommended implementation order

1. **Define a data-only, campaign-scoped `RulesetPolicy`**, frozen into the same prompt snapshot as `customRng` and included in cartridges. Default it to the current stock behavior.
2. **Introduce shared actor/resource/clock adapters** for memo identity, combat rosters, status timers, progression, bench handling, and rendering. Preserve ambiguous plain text rather than rejecting the whole memo.
3. **Add a combat adapter** for validation, initiative, turn planning, defeat, and archiving. Route stock initiative and LLM initiative through the same frozen policy.
4. **Route bench, travel, en-route encounters, and clash resolution through that policy**, preserving sealed rolls and receipts.
5. **Make level-up schemas and creation settings ruleset-aware**, then fix cartridge authority/portability for initiative and other mechanics.
6. **Add one non-D&D end-to-end fixture before further refactoring.**

A concrete acceptance scenario would be a GURPS-style ruleset with fixed `3d6` roll-under checks, a levelless `Name:`/`FP:` party sheet, custom initiative, advancement stored in custom modules, and bench/travel/off-screen combat—followed by cartridge export, fresh-campaign load, play, retry, and restart. The test should assert both that no stock d20/HP/`Att/def:`/Ref requirements leak in and that a stock campaign remains unchanged.

## Supplied audit boundary

- Audit-reported final checkout: `134d5ba7e`, with a clean `git status --short` at that time.
- The checkout advanced externally during the audit; the supplied report states that cited code and direct probes were rechecked against its final code state.
- The audit edited no files, created no commits, and used no browser/UI automation or CLI dyno.
- Verification consisted of source tracing and read-only Node function probes. **No Jest or Vitest suites were run.**
- This documentation change was made later at `cbbe39c5ddbb8d26ea0feab23fea4504916b4bd2`; it did not independently repeat the audit.
