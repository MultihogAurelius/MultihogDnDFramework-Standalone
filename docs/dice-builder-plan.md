# Game Cartridge Dice Builder

Proposed implementation plan. The first release covers on-demand Narrator tools. Later stages extend the available random operations and the pre-seeded queue.

## What should change for players?

**Nothing changes in a stock Multihog game.** Keep the existing hand-written d20 and percentage tool definitions, instructions, result text, defaults, and combat switching. No extra tokens, arguments, tool choices, or setup steps. Preserve legacy naming, mixed configurations, and RNG-off behavior. Test this by comparing what the provider actually receives.

For a custom game, the cartridge author describes the rules once. The player loads the cartridge and plays normally. The Narrator sees only the tools and arguments needed for that game. The server generates random values, performs the requested arithmetic, and records the result. The Narrator decides when to roll and interprets consequences, criticals, ties, and unusual rules.

## First complete example

An author asks the wizard for “GURPS-style 3d6 roll-under checks with margins and a separate damage roller.” The wizard proposes two tools and matching instructions for `<rng_system>`. The author can test them before applying the draft.

| Tool | Narrator supplies | Server knows from the cartridge | Result |
|---|---|---|---|
| `SkillCheck` | `who`, `for`, `skill` | Roll 3d6, succeed at or below skill | Dice, total, comparison, signed margin |
| `DamageRoll` | `who`, `formula` | Sum the dice and modifiers | Dice and total |

The entire first call can be `SkillCheck({"who":"Mira","for":"Stealth","skill":14})`. For dice 3, 5, and 3, the result is:

```text
Mira (Stealth) · 3d6 [3, 5, 3] = 11
11 ≤ 14 → SUCCESS (margin +3)
```

The model never has to remember the comparison direction. A damage call needs no dummy target. To resolve an opposed check, the Narrator can request both rolls and interpret their margins under the cartridge rules.

## Author experience

1. In Advanced RNG Settings, offer **Custom RNG Builder** for new and saved cartridges. Keep today's mode controls for built-in games. Opening the builder creates a draft without changing a campaign.
2. Lead with a plain-language wizard and ready-made examples. Also allow starting from an empty tool or duplicating a preset into an editable custom draft. Never edit the built-in definitions in place.
3. Show a short summary per tool, such as “SkillCheck rolls 3d6 against skill, lower wins.” Let authors add, duplicate, rename, reorder, disable, and remove tools. Recommend one tool unless distinct tasks benefit from separate signatures.
4. In advanced settings, choose the operation, tool name and description, argument names and descriptions, fixed values, defaults, required inputs, and result fields. Show only controls relevant to the operation. Keep button labels on one line and wrap button groups on small screens.
5. **Preview** shows the exact model-facing schema, a sample call, returned text, and the proposed prompt changes together. **Test roll** uses the same validation, execution, and formatting as play, isolated from live turns, queues, and receipts. Allow sample dice for reproducible boundary cases.
6. **Apply** saves the reviewed draft through the existing cartridge flow. Explain whether it will affect the active campaign. Preserve unrelated prompt sections and manually authored overrides. Show a diff before replacing any authored RNG text. Cancel leaves the original intact.

The wizard produces the same declarative draft as the GUI. Validate both identically. If a requested mechanic is unsupported, explain which part is missing and offer a raw roll with model adjudication where appropriate. Never quietly substitute a different probability distribution.

## One definition drives both schema and execution

Use a versioned cartridge field, provisionally `customRng`. Missing or null selects the existing built-in path. An explicit custom configuration selects the builder path even if its formula happens to be 1d20. Keep the existing RNG enable switch authoritative. Do not infer the profile from dice notation.

Illustrative entry in `customRng.tools`:

```json
{
  "name": "SkillCheck",
  "description": "Roll 3d6 at or below effective skill. Supply skill after modifiers.",
  "operation": "check",
  "inputs": {
    "who": { "mode": "required", "type": "string" },
    "for": { "mode": "required", "type": "string" },
    "formula": { "mode": "fixed", "value": "3d6" },
    "target": { "mode": "required", "name": "skill", "type": "number" },
    "compare": { "mode": "fixed", "value": "lte" }
  },
  "output": ["dice", "total", "comparison", "outcome", "margin"]
}
```

The shared compiler maps each operation to supported inputs and outputs. It produces a provider function definition and a private execution policy from the same validated data. The GUI controls the backend through this contract. The server recomputes both artifacts and never trusts a client-supplied handler or schema.

| Input mode | Model sees | Server does |
|---|---|---|
| Fixed | No property | Supplies the configured value and rejects overrides |
| Required | Required property | Validates before drawing randomness |
| Optional | Optional property with a clear default if applicable | Uses the default only when omitted |
| Disabled | No property | Rejects the argument and omits the behavior |

Require every operation to have all necessary inputs after binding. For a flexible roller with an optional target, omission returns a raw total. Zero and negative targets are valid numbers. For custom checks, use the configured direction unless the author exposes a comparison override. Never infer percentages from `lte` or die size. Percentage presentation is explicit. Compute margin as `total - target` for `gte` and `target - total` for `lte`. Zero succeeds in both cases. Support configurable outcome labels and selectable result fields.

## Integration and rollout

### 1. Lock down the built-in path

- Capture fixtures for stock d20, percentage, legacy, mixed flags, disabled RNG, managed combat, custom prompt overrides, and queue-only play. Include prompt sections, provider tools, required fields, fallback behavior, and exact result strings.
- Keep `public/scripts/multihog/dice-tool-contract.js` and the existing server renderer as the built-in path. Branch before adding any custom instructions. Leave the stock d100 comparison heuristic in `dice-compare.js` alone.

### 2. Ship a working custom roller from editor to Narrator

- Start with raw totals and target checks, including multiple named tools. Reuse `public/scripts/multihog/dice-engine.js` for bounded parsing and secure rolls. Reject malformed custom formulas before rolling. Return a correctable tool error instead of falling back to a d20.
- Add the field to extension defaults, chat setup, `CARTRIDGE_PAYLOAD_KEYS`, the State Tracker group in `CARTRIDGE_PAYLOAD_GROUPS`, and the corresponding campaign schema and server validators. Cover factory reset, import, export, selective load, and copying. Loading an old cartridge's RNG group clears a previous custom profile. Skipping that group preserves it.
- Use existing revision-checked SQLite component writers. Preserve unknown metadata. Reject unsupported policy versions on activation with a useful error and retain the original cartridge for editing or recovery. No new browser persistence.
- Integrate the shared compiler with the editor and server. In `src/multihog/repository.js`, freeze the definitions and private versioned policies together with the Narrator prompt. Send only provider definitions to the model. Old snapshots without custom policies continue through the existing implementation.
- In `src/multihog/dice-tools.js` and `narrator-executor.js`, resolve custom names exclusively from the frozen registry. Replace static-name assumptions in registration, removal, call classification, progress, and recovery. Update `tool-invocation-format.js` and verify provider adapters preserve optional inputs. Keep existing batch limits and parallel call support.
- Execute through `commitNarratorTool`. A resumed call returns the recorded answer even if the cartridge was edited or removed. A missing or mismatched custom policy must fail before any roll.

### 3. Align prompts, combat, and the wizard

- Audit `prompt-sections.js`, `managed-main.js`, `prompt-snapshot.js`, CYOA guidance, and `src/multihog/combat-chain.js` for stock names, d20 examples, and queue injection. Generate custom guidance from enabled tools and respect the existing ownership of authored prompt sections. Flag stale tool references in preview.
- Proposed initial custom mode uses on-demand tools in and out of combat. Keep the stock hybrid switch isolated. Never feed stock queue numbers into an incompatible custom system. Show this difference before activation, including the potential extra combat round trips. Warn when the selected provider lacks tool support or a choice workflow requires a queue.
- Deliver the natural-language wizard, preview, test rolls, and review flow before public release. Verify a player can load the example cartridge and enter combat without configuring individual rolls.

### 4. Extend the operation library

Add individually tested operations behind the same compiler. Each needs an input contract, bounded evaluator, result formatter, example, and deterministic test vectors.

| Operation | Author controls | Important boundary |
|---|---|---|
| Integer or coin flip | Inclusive range, face labels | Equal bounds and valid labels |
| Random choice | Fixed or supplied options, optional weights | Empty sets, invalid weights, zero total weight |
| Custom faces | Values or symbols and multiplicities | Repeated faces retain their probability |
| Dice pool | Die, count, per-die test, count output | Distinguish matching dice from summed values |
| Exploding dice | Trigger and extra draws | Explicit cap and visible limit result |

Keep cartridge definitions data-only. No executable scripts, arbitrary expressions, or generic access to server functions. Bound names, descriptions, tool count, draw count, schema size, and result size. Reject duplicate names, reserved keys, collisions with other Narrator tools, and inconsistent output options. Escape user-controlled text in previews and logs.

### 5. Add custom pre-seeded queues separately

Start with fixed independent rolls whose distribution is known before the turn. Define queue consumption order, visibility, exhaustion, and recovery for normal turns, CYOA, and combat chains. Preserve precommitted choice targets. Operations requiring model-supplied ranges or weights stay on demand until their randomness can be represented faithfully. Make hybrid use an explicit author choice.

## Release checks

- **Stock isolation** — Compare provider payloads and tool results to the baseline. No custom tokens or changes in default tool behavior. Verify both regular d20 checks and d100 existence checks in the same game.
- **Mechanics** — Test 3d6 under, d20 under, 2d6 over, percentile checks, damage without targets, equality, negative targets, signed margins, optional overrides, and hidden input rejection. Invalid calls consume no randomness.
- **Lifecycle** — Exercise stock → custom → stock, selective loads, old imports, revision conflicts, edits during generation, retries, parallel calls, cancellation, and restart recovery. Verify one recorded answer per committed call.
- **Authoring** — Check wizard and manual drafts yield identical schemas, preview matches dispatch, test rolls have no campaign effects, and narrow layouts keep labels readable.
- **Validation** — Run the extension's `npm test`, ESLint on changed JavaScript, and `git diff --check`. Extend `tests/narrator-dice.test.js`, cartridge load/library and HTTP suites, provider and recovery coverage, and `tests/game-cartridges.e2e.js`. Include relevant storage suites for changed persistence paths. Restart the server for live checks.

The first release is complete when the example cartridge works through normal play and recovery, its author can build it without writing JSON, and a stock campaign sends exactly the same dice instructions and schemas as before.
