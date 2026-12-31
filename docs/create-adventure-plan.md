# Create Adventure — World and Scenario Generation Wizard

## Shipped welcome screen

[Campaign play modes](spectator-mode.md#play-and-direct) apply to both creation paths. The empty chat offers direct play and a paused AI briefing. For saved worlds, the setup launch passes the briefing to the new campaign before opening its chat. Verify with `campaign-play-mode.test.js` and `adventure-world-launch.test.js`.

The shared **World** bar owns selection, creation and simulation. With no saved world selected, **Manage / Create → Fresh campaign settings** edits the next custom launch. [The library manager](../public/scripts/multihog/world-library-manager.js) temporarily hosts the existing bound controls and returns them when the dialog closes. This preserves imports and draft edits without adding a second configuration source. Creating reusable library entries remains a separate action.

[Instant Action](../public/scripts/extensions/multihog/quickstart.js) opens in Simple mode by default. The existing onboarding draft remembers the mode. Simple and Advanced share a single set of genre, name, setup, level and Player Card controls. [Starting level resolution](../public/scripts/extensions/multihog/src/state/instant-action-instructions.js) handles levels 1–20, a 1–10 roll and level-free systems. Verify the values sent to generation with [quickstart-owner.test.js](../public/scripts/extensions/multihog/tests/quickstart-owner.test.js).

**Advanced** replaces Other Ways to Begin. It combines character and opening fields, section autofill and inline review. Its Character only option reuses the short-description path in [card-events.js](../public/scripts/extensions/multihog/src/ui/panel/card-events.js). The coordinator still runs the stages below, using configured connections without per-run model selectors. Verify the welcome markup with [onboarding-persona-options.test.js](../public/scripts/extensions/multihog/tests/onboarding-persona-options.test.js) and the library handoff with the saved-world tests below.

**Custom stages** in Advanced lets the [coordinator](../public/scripts/extensions/multihog/src/state/adventure-wizard-coordinator.js) run campaign lore, character and narration independently. Blank lore instructions retain the fresh settings or the saved-world lock. An explicit request uses the manual Lorebook Agent on the launched chat instead of structured generation. Retrying downstream stages reuses acknowledged lore.

The empty-chat **Generate Opening Scene** and Companion's final `generate_opening` action share [the briefing builder](../public/scripts/multihog/campaign-opening.js). They use the existing character and up to ten recent campaign entries. Companion reads committed lore after earlier actions succeed. Verify stage selection in `adventure-wizard.test.js` and chat ownership, the scoped prompt and absence of a player message in `tests/companion-executor.test.js`.

## Original design

The separate panel and tab navigation described in this proposal have been retired.

Offer **Create Adventure** alongside the existing lightweight **Instant Action** path. Create Adventure is a configurable campaign creation wizard that can generate a connected world, incorporate existing SillyTavern material, create a player character against that backdrop, and begin the adventure with a narrated opening.

The central design decision is **entities first, connecting prose second, player character third, narration last**.

The generated scenario establishes the initial narrative relevance of the world. Once gameplay begins, ordinary conversation, lore activation and campaign memory sustain those connections.

## 1. Generation pipeline

Each enabled stage completes successfully before the next begins. Skipped stages issue no model calls.

| Inputs | Stages before Scenario → Character → Opening |
|---|---|
| Generated world only | Generate entities → Integrate |
| Import with additions | Import → Generate entities → Integrate |
| Import only | Import |
| No import and zero counts | None |

A generation failure stops the pipeline for retry. Never interpret a failed batch as an intentionally empty world.

| Order | Stage | Result |
|---|---|---|
| 1 | Configuration | Genre, premise, user instructions and generation preferences |
| 2 | Import | Existing material converted into campaign lore |
| 3 | Entity generation | Requested locations, factions and NPCs |
| 4 | World integration | Relationships, conflicts and interconnected lore |
| 5 | Scenario generation | A coherent starting situation |
| 6 | Character creation | Character sheet and Player Card |
| 7 | Opening narration | First assistant message |
| 8 | Normal gameplay | Existing agents take over |

### Stage 1 — Establish creative constraints

Use the selected genre and optional user-provided premise as the creative foundation.

For example, the user might enter:

> A low-fantasy frontier kingdom suffering from a succession crisis. Magic is rare, dangerous and religiously persecuted.

This provides sufficient direction for entity generation. Avoid generating a comprehensive setting document at this point, since it could introduce entities that conflict with the subsequent generation counts.

### Stage 2 — Import existing material

Integrate the existing **Create or Import World** functionality into the wizard.

Support its existing inputs:

- SillyTavern character cards.
- SillyTavern World Info books.
- Pasted world descriptions and setting material.
- Optional import instructions and existing artwork handling.

Imported lore becomes the foundation for subsequent generation. Requested entity counts represent **additional entities** and default to zero when importing.

Preserve imported facts and identities. Generated material should complement existing canon, with explicit user instructions taking precedence.

### Stage 3 — Generate entities

Skip Stage 3 when all requested counts are zero. The wizard exposes three independent numeric controls.

| Entity | Default | Range |
|---|---:|---:|
| Locations | 4 | 0–20 |
| Factions | 2 | 0–20 |
| NPCs | 6 | 0–20 |

These are proposed initial defaults and limits.

Generate in the following internal order:

1. **Locations** establish geography and environments.
2. **Factions** establish institutions, interests and territorial influence.
3. **NPCs** populate those locations and organizations.

Each generation receives a compact inventory of previously established entities, including imported material.

Generate ordinary `LOC`, `FAC` and `NPC` campaign lore entries using their existing field formats, keyword conventions and location hierarchy rules. Do not generate World Skeleton entries, since those are intentionally inaccessible to the Lorebook Agent.

Use bounded generation batches for larger counts. Validate the requested counts, names, categories and references before accepting each batch. Retry missing or invalid entities without duplicating successful ones.

### Stage 4 — Connect the world

Skip Stage 4 whenever `generatedEntityCount === 0`. Count only successfully created entities from Stage 3. Otherwise run the integration pass over the established roster, limiting writes to those new entities.

Its purpose is to create a world whose individual entries naturally lead to other entries through their descriptions, relationships and current circumstances.

The prompt should establish:

- NPC relationships, loyalties, occupations and personal interests.
- Connections between NPCs and appropriate locations.
- Faction membership, rivalries and competing objectives.
- Economic, political, social and geographical dependencies.
- Ongoing situations that can develop independently of the player.
- Opportunities for discovering other parts of the world.

For example:

| Entry | Generated connection |
|---|---|
| Blackwater | A mining settlement suffering from interrupted shipments |
| Elara | Merchant whose shipments have disappeared |
| Iron Brotherhood | Mercenaries responsible for protecting the trade route |
| Captain Voss | Brotherhood officer secretly diverting supplies |
| Old Kingsroad | Trade route where the disappearances occur |

Write these connections into the relevant generated entries themselves. Treat imported entries as protected source material and establish new connections through generated entries and scenario prose without rewriting imported content.

Avoid requiring every entity to participate in the same conflict. Allow independent groups, unrelated settlements and distant characters to remain undiscovered.

Conflicts emerge through the prose. They have no separate generation count.

### Stage 5 — Generate the initial scenario

Generate a single coherent scenario using available lore, including imported material. When no entries exist, use genre, premise and user instructions alone and return an empty reference list.

The scenario should describe the **present state of affairs**, including:

- The immediate surroundings.
- A starting location and its current circumstances.
- A small selection of relevant NPCs and factions.
- Local tensions, developments and opportunities.
- A plausible reason for an adventure to begin.

The scenario should remain independent of the player character at this stage. It must leave room for different character backgrounds and motivations.

The generation returns scenario prose and references to the existing lore entries relevant to the opening scene. Validate those references against the campaign's actual lore catalog.

Keep this scenario as temporary wizard data. Do not save it as the chat's persistent `multihogScenario`, create a permanent system prompt, or automatically add it to the Scenario Library.

## 2. Character creation and opening narration

### Character creation

Reuse the existing Instant Action character generation pipeline, including its name, level, gear, archetype and Player Card preferences.

Add a **Connect character to world** option, enabled by default.

When enabled, provide the character generator with the generated scenario and relevant world information. Encourage plausible connections such as:

- A local occupation.
- Membership in an existing faction.
- Personal relationships with established NPCs.
- A reason for visiting the starting location.
- A personal interest in ongoing events.

When disabled, generate the character independently and allow the narrator to introduce them naturally into the scenario.

Provide world context through a separate input to both character sheet and Player Card generation. Keep it separate from Initial Setup instructions, which currently contain character-level parsing and user overrides.

### Opening narration

Reuse the existing empty-chat **Start** generation path.

Supply a one-time narrator instruction containing:

- The generated scenario.
- The completed player character.
- Relevant opening lore drawn from the validated references.
- Any applicable user-provided opening instructions.

Instruct the narrator to establish the immediate situation through natural narration, introduce relevant names organically, respect player knowledge, preserve secrets and leave the player's decisions open.

The resulting chat begins with an assistant message. No artificial `Begin the adventure` user message is inserted.

After successful generation, discard the temporary scenario input. Subsequent narrator requests receive normal campaign context without repeated scenario injection.

The Lorebook Agent continues operating under its existing relevance rules. Do not permanently pin generated entries, activate the entire world or introduce a special recurring routing mode.

## 3. Wizard interface

Expand the existing onboarding interface while preserving the original lightweight Instant Action path.

The proposed wizard consists of four sections:

| Section | Controls |
|---|---|
| **World** | Genre, premise, import source, additional entity counts |
| **Character** | Existing character preferences, world connection toggle |
| **Adventure** | Starting circumstances, optional additional instructions |
| **Review** | Generated world, scenario and character inspection |

Provide a prominent **Generate & Play** button that runs the entire pipeline automatically.

An optional **Review before continuing** mode introduces two checkpoints:

- After world integration and scenario generation, before character creation.
- After character creation, before opening narration.

Allow editing or regenerating the scenario independently. Changes to upstream generation inputs invalidate dependent unfinished stages. Never silently delete or regenerate already committed campaign records.

### Generation Models

Add a collapsible **Generation Models** panel shared across the wizard. Resolve the following connections for the current run only, leaving saved agent preferences unchanged.

| Stage | Default connection |
|---|---|
| 2 — Import | Lorebook Agent |
| 3 — Locations, factions and NPCs | Lorebook Agent |
| 4 — World integration | Lorebook Agent |
| 5 — Scenario | Same as World Generation |
| 6 — Character sheet and Player Card | Character Creation |
| 7 — Opening narration | Narrator |

- **World Generation** controls Stages 3–4. Offer Lorebook Agent, State Tracker, Narrator and saved connection profiles.
- **Scenario Generation** controls Stage 5. Offer Same as World Generation, Narrator and saved connection profiles.
- Preview the resolved profile and model for enabled stages before launch. Flag shared use of the Narrator model across stages. If a selected profile is unavailable, identify it and let the user change it. Never silently substitute the Narrator.

### Time and cost controls

Show an estimated model call count before launch. The default full run expects eight calls before retries, assuming one batch each for locations, factions and NPCs. Include import chunks and additional batches where known, exclude skipped stages and label uncertain estimates.

Show elapsed time, the current operation and entity progress. Allow cancellation between operations. Permit at most one automatic retry per failed generation batch, retaining successful work. After that, stop for manual retry. Reconcile uncertain writes before retrying and never automatically replay an opening message.

Saved worlds now provide reusable starting settings. The empty chat in [public/script.js](../public/script.js) offers **Start**, **Generate Opening Scene**, and **Guided Opener** (expandable one-time opening instructions passed to `campaignOpeningInstruction`) after character creation. The standalone Scenario Library picker and narrator shortcut have been retired. Existing chat metadata remains readable.

Keep button labels on one line and allow control groups to wrap on narrow screens.

### Saved-world mode (shipped)

When a saved world is selected in the shared **World** bar, the world already embeds its premise, calendar, economy, and entities in its maps and Location entries, so the library hides fresh campaign settings instead of letting them contradict the world's canon:

- World-creation blocks in Fresh campaign settings (Time & Date, Premise, Import Existing Material, Additional Entities counts, World Instructions, Generate Economy Anchor) carry a `data-world-creation` attribute in [renderer.js](../public/scripts/extensions/multihog/renderer.js). `applyWorldCreationLock` in [world-creation-lock.js](../public/scripts/extensions/multihog/src/state/world-creation-lock.js) hides those hosts and disables their controls while a world is selected, mirroring the existing `[data-genre-picker]` treatment; `updateButtons` re-applies the lock last on every render because its loops re-enable controls.
- `neutralizeWorldCreationInputs` (same module) zeroes the entity counts, import source, economy flag, premise, and world instructions in `readWizardConfig` and `refreshMeta` ([adventure-wizard.js](../public/scripts/extensions/multihog/adventure-wizard.js)) while a world is selected, so stages 2–5 skip and a restored draft cannot silently feed them. Typed values stay in the draft and return when the world is cleared.
- The run then launches the world, generates the scenario grounded in the campaign lore catalog on the server ([adventure-generation.js](../src/multihog/adventure-generation.js), which also falls back to the campaign's existing economy anchor), creates the character, and defers the opening. Character and opening fields remain editable. Fill Section switches away from a fresh-world target automatically.
- Verify with [world-creation-lock.test.js](../public/scripts/extensions/multihog/tests/world-creation-lock.test.js) and [adventure-wizard-saved-world.test.js](../public/scripts/extensions/multihog/tests/adventure-wizard-saved-world.test.js).

## 4. Implementation and persistence

- Extend [quickstart.js](../public/scripts/extensions/multihog/quickstart.js) with a sequential wizard coordinator while retaining the existing quick-start behavior.
- Extract reusable import controls and execution from [world-import-dialog.js](../public/scripts/multihog/world-import-dialog.js).
- Add dedicated server-side generation operations for entity creation, world integration and scenario generation, using the existing agent execution, connection management and prompt accounting infrastructure.
- Use separate editable prompt templates for entity generation, world integration and scenario generation, with shipped defaults and reset controls.
- Extend character generation with optional bounded world context.
- Extract the opening generation behavior from [public/script.js](../public/script.js) into a reusable operation accepting one-time scenario instructions.

Keep all acknowledged campaign data in the existing SQLite authorities. Use existing scoped lore writers, expected revisions, immutable identities and mutation contracts. No new campaign snapshot storage or database migration is planned.

Maintain temporary wizard state in memory. A failed stage retains acknowledged work and permits retry of the unfinished stage. A page reload may discard temporary drafts, but committed lore remains available through the existing campaign tools.

Capture the target chat and lore scope throughout the pipeline. Abort on chat changes, failed loads, scope changes or revision conflicts. Never generate an opening in a different campaign or overwrite an existing conversation.

## 5. Validation and scope

### Acceptance tests

- A default one-click run generates the requested entity counts, a connected world, a character and exactly one opening assistant message.
- Imported SillyTavern material survives generation, with additional counts respected.
- Verify all four pipeline paths and assert zero calls for skipped stages. Confirm imported entries stay unchanged during integration.
- Verify default routing, run-only overrides, Scenario inheritance, shared Narrator warnings and unavailable profiles.
- Check call estimates, elapsed time, cancellation and the one-retry limit. Failed batches must block downstream stages.
- Generated connections reference valid entities and create discoverable relationships.
- Character world integration can be enabled or disabled.
- Generated world text cannot accidentally override character levels or explicit user instructions.
- The opening includes the scenario once, with subsequent generations free of wizard-specific prompt injection.
- Lorebook Agent activation works through ordinary narrative references without permanent pins.
- Review, cancellation, partial import failure, retries, duplicate clicks, chat switching and revision conflicts behave safely.
- Verify Instant Action, saved-world launch and ordinary world import.
- Run the extension test suite, relevant server-side generation and storage tests, ESLint on changed JavaScript files, and `git diff --check`. Restart the server for integration testing.

### Deferred features

- Custom module generation.
- Automatic map creation.
- Automatic World Progression execution during onboarding.
- Game system generation.
- A dedicated cartridge authoring and export workflow.
- Cartridge and game system navigation shortcuts, which can be handled independently.

The initial world integration and scenario passes provide the starting circumstances that an initial World Progression run would otherwise be expected to establish. Normal World Progression can begin under its existing rules once gameplay starts.

**The guiding principle is to generate a world that already has things happening in it, introduce the player into that world, and let the existing simulation take over.**
