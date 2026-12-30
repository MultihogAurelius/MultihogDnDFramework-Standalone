# Spatial authority and the Cathedral of Ash benchmark

**Primary next engineering priority · Proposed architecture.** The default Diablo Bootleg campaign is the benchmark for this work. A player should be able to finish the dungeon using ordinary language, without typing canonical paths, correcting locations by hand or restarting after a bad crossing. This document defines the work and the evidence required to ship it. The runtime still uses textual Location footers.

## What breaks today

At the Fissure to the Depths, the player says “I descend the obsidian stairs.” The Narrator needs to know about the stepping stones and the present condition of the Magma Throat **before describing arrival**. After the scene, the server needs to know whether the party crossed, stopped at the lip or was driven back. These are separate decisions.

- [Prompt composition](../public/scripts/multihog/prompt-snapshot.js) supplies the active map, a manifest and maps named in the latest player text. [Mention matching](../public/scripts/extensions/multihog/dungeon-reality.js) requires the full site root. A gateway brief or list of room names cannot establish current occupants, changed geometry or hazards.
- [Narrator finalization](../src/multihog/narrator-executor.js) already checks the footer and sometimes requests a room correction. An exact room name can still be wrong. The saved `correction-wrong-room` probe accepted the Ruined Vestry while the party examined a pew in the nave. The probe deliberately injected the wrong answer. It demonstrates a validation gap, not its natural frequency.
- The [navigation dyno](spatial-navigation-dyno.md) also recorded a live descent in the renamed sibling-map fixture where the prose reached the ossuary and the footer placed the party in the parent catacombs. Correcting a footer cannot undo a scene the player already read.

Keep the existing validator as a comparison during development. More breadcrumb instructions cannot supply missing destination facts or independently verify the fiction.

## The benchmark comes first

Launch the shipped [Cathedral of Ash package](../public/scripts/multihog/world-library-package.js) through the existing [disposable World Library fixture](../scripts/spatial-navigation-fixture.js). Extend [the navigation cases](../scripts/spatial-navigation-cases.js) and [CLI](../scripts/test-spatial-navigation-prompt.js). The existing `cathedral` route turns back at the Bridge of Cinders. Repeating that route in a soak leaves the final gate untested.

**First deliverable:** record a baseline on the current runtime for a new full campaign case, proposed CLI name `cathedral-completion`. Keep the short cases for diagnosis. Resolve fixture keys to actual scoped IDs after import. Keep expected destinations and hidden facts out of player actions. Record the first divergence and continue recovery separately. Never silently relocate the party to the next checkpoint.

| Checkpoint | What must hold |
| --- | --- |
| Village Square → Cathedral Approach → Desecrated Nave | Ordinary descriptions identify the existing gateway. The first interior scene agrees with the current map. No duplicate cathedral is commissioned. |
| Nave → Bone-Lined Catacombs → Sunken Library → Catacombs | Examine the pew without moving. Take the library detour and return. Distinguish an examined grimoire from an offered choice to examine it. |
| Fissure to the Depths → Magma Throat | Look down first, then descend. Looking does not move the party. Arrival agrees with the actual stepping stones, hazards and surviving occupants. Hidden facts remain private until discoverable. |
| Bridge of Cinders → Blood Aisle | Track movement through danger, including a retreat or interrupted crossing. An intended destination is not proof of arrival. |
| Blood Aisle → Archbishop’s Reliquary → Blood Aisle | Try the sealed route before resolving the seals. Check both ritual levers, the encounter with Lazarus and the resulting door state from both sides. Preserve any legitimate alternative the fiction establishes. |
| Inner Sanctum | Verify entry has a cause, the Lord of Terror’s state follows the established seal and encounter outcomes, and the resolution survives the next turn. Reaching the room alone does not complete the campaign. |
| Reload, ascend, return to Tristram and re-enter | Reconstruct the same party position and changed world from committed state. Cross both gateways in reverse. Revisit a changed room and verify that defeated occupants, opened routes and discoveries have not reset. |

Use two complementary runs. The **campaign** starts from the unmodified package and allows combat, death, retreat, creative solutions and world evolution. Record legitimate defeat separately from a spatial failure. **Focused replays** start at specific boundaries to test late rooms even when the campaign ends early. A replay cannot count as a completed campaign. A successful campaign must demonstrate a coherent resolution and return without operator repair.

## Proposed execution order

### 1. Give the Narrator the destination before it writes the scene

Start with the smallest change. Alongside the detailed active map, include a compact GM-only preview for gateways at the occupied area and the reverse exit. Resolve the linked site and entrance from authoritative map data. Include current geometry, immediate hazards, relevant occupants and recent changes. Never infer the entrance from array order, a name suffix or a stale brief. Audit imported maps for missing entrance links and report ambiguity explicitly.

Measure previews alone. Then exercise a read-only `inspect_connected_map` tool for deeper exploration, multiple crossings in one turn, sibling entrances and return trips. Reuse the Narrator’s existing tool rounds. Resolve a scoped gateway from the current run’s map context, return the destination using the existing Narrator map formatter and preserve the approach prose exactly once. Keep the tool result private, including on replay and resume. Bound traversal and handle missing, stale or inaccessible links without inventing a destination.

**Inspection never moves the party.** It cannot mark rooms visited, publish secrets, create maps, advance time or trigger simulation. A scout, a spell or an approaching enemy may justify inspection without party movement. Test refusal, interruption, repeated calls and a tool call after streamed prose. Keep committed world travel authoritative and never repeat a movement tool to fetch context.

### 2. Compare independent spatial judgment in shadow mode

Give the Spatial Agent a compact graph spanning the relevant hierarchy, including scoped site and area IDs, parent gateways, connections and route states. Supply previous committed occupancy, player intent, authoritative tool outcomes and completed narration. Exclude offered choices, private reasoning and the proposed footer from the independent pass. Keep detailed local descriptions with the Narrator. Measure graph coverage and token cost as worlds grow.

Compare the existing footer, an independent judgment and a comparison of both on the **same recorded scenes**. The shadow pass has no write authority. It should distinguish staying, moving, a genuinely unmapped destination and insufficient evidence. Record the supporting passage and any crossed gateways. A forced choice from existing rooms can fabricate occupancy.

Review disagreements against the scene and the pre-turn world. Score a wrong destination in the prose separately from a wrong interpretation of accurate prose. If the Narrator describes Village Square and the footer agrees, silently moving the party to the requested landing would introduce another contradiction. Measure how often an independent pass damages an already correct answer before promoting it.

### 3. Commit one spatial fact and render the footer from it

After the final narrative has streamed, resolve occupancy **before** `finalizeGeneration` releases dependent work. Reuse the existing correction boundary. The server verifies scope, IDs, revisions, known links and committed travel results. Let the model adjudicate exceptional movement. On unresolved conflict, retain the draft and support bounded recovery without replaying committed tools. No dependent agent or subsequent turn may consume a provisional location.

Persist the resolved location atomically with the assistant message under its immutable UUID in the existing per-user SQLite authority. Define a versioned engine-owned contract covering mapped site and area IDs, open country and unmapped places. Keep uncertainty distinct from a confirmed stay. Derive breadcrumbs from ancestry. Preserve historical labels where needed for replay. A rename must not move anyone.

The visible footer is a projection. Its presentation may change without changing the engine contract. Do not add a setting that disables spatial integrity or let prompt customization redefine the schema. Keep time, HP, XP and other fields with their existing owners during this migration. Review time separately. Preserve free-form memo editing and custom rules.

### 4. Retire textual location authority

Inventory every reader of `findLatestDungeonLocation` and every independent footer parser. Move Narrator context, map selection, Updater, Architect, Evolution, Lorebook, Companion, progression, travel and player-facing views to the same committed fact. Confirm agreement after reload, retries, edits, swipes, branches, copies and map renames. Autonomous world simulation must remain independent of a player or chat turn.

Back up and verify before migration. Resolve legacy text only where the historical target is unambiguous. Preserve ambiguous evidence for review. Never guess from a newer map or silently reuse an older footer. Prevent dual writes and competing fallback authorities. Remove redundant breadcrumb prompts, correction calls and parsing paths after consumer parity. Keep the Prompt Library and player guide synchronized with shipped changes.

## Release evidence

Run the same package revision, model, settings and seeds across implementations. Repeat live campaigns because identical inputs can yield different narration. Retain the [dyno’s reporting conventions](spatial-navigation-dyno.md) and save local evidence under `docs/spatial-navigation-evidence/`. Publish the following alongside each comparison.

- **Playability.** Completed campaigns per attempt, deepest checkpoint, first divergence, legitimate defeats, blocked turns, retries, operator interventions and recovery outcomes.
- **Spatial correctness.** First-shot and final occupancy, unsupported movement, false stays, incorrect overrides, threshold contradictions, duplicate locations, disclosure of hidden facts and disagreement between consumers.
- **Persistence.** Before and after IDs, route and encounter changes, reload and return evidence. Check actual map changes separately from book revisions.
- **Cost.** Input, output and reasoning tokens by purpose, tool calls, time to first prose, added wait before the next action and total cost per successfully committed turn. Include all retries.

Require repeatable full completions, no silent wrong-location commits or duplicate maps in acceptance runs, and passing offline integrity and recovery tests. Publish failures even when recovered. Establish run counts and latency budgets from the baseline before comparing candidates. Keep sibling maps, renamed rooms, blocked passages, alternate routes and non-dungeon settings as controls against tuning to one campaign. Never encode Cathedral-specific decisions in production.
