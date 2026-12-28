# Stage 3 — World architecture, storage and use

**Sequence** — Follow [visual travel](visual-travel.md) and [permanent location updates](lorebook-permanent-location-updates.md). This plan covers the world boundary, storage, export, creation, simulation and adventure launch together.

## The contract

A saved world is a deliberately named, reusable copy of the world map, its local maps, associated permanent location lore and the Map Evolution state required to continue from that moment. It has its own immutable world UUID and revision. A campaign can supply the data without becoming the world's identity.

**Exporting from a chat is optional and individual.** A chat contributes a world to the library only when the user opens that chat's World Map, chooses **Export World As…**, names the world and confirms the export. Canceling leaves the library unchanged. The user can keep playing indefinitely without exporting.

The world picker lists saved library entries only. Never scan chats to populate it or automatically migrate mapped campaigns. Creating, opening, editing or evolving a map in any chat adds nothing to the picker. Creating a world directly in the library and importing a world file remain separate ways to add entries.

| Include | Preserve |
| --- | --- |
| World map | All territories, overlaps, coordinates, radii, sites, roads, bends, distances, gateways and spatial references, including unplaced or unmapped locations belonging to the world |
| Location lore | Associated T1–T3 LOC entries, permanent fields verbatim, hierarchy and world-owned links. Follow authoritative relationships, including parents and sublocations without local maps |
| Local maps | Complete current documents, including rooms, connections, inhabitants, assets, changes, author edits, extensions and unknown fields |
| Map Evolution | World-owned instructions, cadence, timing, pending effects, active journeys and encounter state needed for the next step. Include the campaign clock needed to interpret them |

Exclude chronicle bodies, including condensed or undated summaries of Day X history. Read structured permanent fields directly. Exclude messages, protagonist, party state, player knowledge and discovery progress, quests, memo, Narrator, unrelated lore, scenario instructions, model settings and execution logs. Preserve world secrets and inherent visibility rules without transferring what the previous party discovered.

**Example.** A ruined tavern survives export with its damaged rooms and current permanent description. The dated account of who burned it down stays behind. Never silently rewrite permanent prose to remove names. Authors can review the source if its permanent text already mentions a protagonist.

## Implementation

1. Inventory authoritative records and references with the world-map reader, location repository, map store and `src/multihog/map-evolution-executor.js`. Document ownership per field. Pay particular attention to travelers absent from both endpoint maps. Resolve mixed party/world references explicitly. If a necessary reference cannot be separated safely, identify the affected record and stop the export without altering the source.
2. Define a versioned world format and a shared validator. Existing `createWorldBaseline` in `public/scripts/multihog/world-package.js` produces a template from chart data. It cannot establish full fidelity. Read authoritative components at one consistent committed revision, including hidden state. Never reconstruct geography from display markers or strip local maps into templates.
3. Store library records in the existing per-user SQLite database. Back up and verify before migration. Use serialized, revision-checked component writes and synchronous transactions. A named export creates an independent world. Import and export files are interchange copies. Keep version 1 scenario packages readable through a separate compatibility path, clearly identifying missing simulation state. Never infer missing travelers or import campaign content as location lore.
4. Validate and allocate identities before installing into a fresh scope. Preserve logical relationships, generating fresh destination IDs where required and remapping every reference consistently. Never reuse allocated lore IDs or match by label. Use existing repository writers, FTS triggers and post-commit projection reconciliation. Reject malformed or dangling references atomically. Retries must not duplicate entities or installations.
5. Restore the world clock and active simulation state together. Preserve journey payloads, cargo, passengers, routes, progress, delays, arrival times and pending consequences. Preserve the fact that a crossing already resolved where needed to prevent replay. Recreate scheduling from durable state without copying running jobs, locks or chat tokens.

## Decisive round-trip test

Seed two overlapping territories, a T3 interior, a burned inn, a hidden road and a loaded caravan halfway along a bent route. Include a second delayed traveler, duplicate place names, a player-specific chronicle and an unrelated campaign. Export, import into a fresh scope, close and reopen the database.

- Compare the world graph before and after modulo deliberate ID remapping. Check full documents and permanent lore, including unknown fields. Verify no campaign history or unrelated data crossed the boundary.
- Advance both the source and restored copies under equivalent controlled inputs. Check the same remaining travel time, exactly one arrival, intact cargo and no repeated encounter. Retry the last step and verify counts again.
- Exercise a concurrent tick, revision conflict, failed installation, interrupted projection and repeated import request. Confirm consistent reads, rollback before commit and reconciliation after commit. Confirm edits to one copy leave the other unchanged.
- Extend `tests/world-package.test.js` and `tests/map-transit.test.js` alongside repository, migration, projection and recovery coverage. Use disposable databases. A successful JSON parse alone establishes no simulation continuity.

## Decisions to confirm before implementation

Preserving absolute world time is the proposed default. Resetting to Day 1 would require rebasing every time-dependent record. Also settle how to detach an ordinary world inhabitant currently escorting the previous party. Preserve the inhabitant without importing the old party or fabricating a new destination.

## Workflows

Today `listAdventureWorlds()` in `public/scripts/multihog/world-packages.js` calls `/api/chats/list` across owners. The picker in `public/scripts/extensions/multihog/adventure-wizard.js` uses chat UUIDs and calls `openWorldChat()` on change. Choosing a world can therefore replace both the active chat and Narrator before the user has started anything.

**Selecting a world changes only the draft selection.** It must be safe to browse, switch worlds, cancel and return to the same chat with the same Narrator, messages and unsaved character choices.

### Create or Manage Worlds

- List explicitly saved worlds by name and world UUID. If the library is empty, explain how to create, import or export one. Never fill the space with chat names.
- Allow creating a world independently of any chat, Narrator or player. Keep region count, sites per region, map flavor and lore available during generation. Review the result and save it under a deliberate name. Saving must not launch play.
- From a campaign's World Map, **Export World As…** captures the committed world using the library contract. Show what carries over and what stays behind. A later campaign tick cannot silently change the saved copy.
- Support opening for review, renaming, duplicating, file import/export and explicit deletion. An existing adventure or simulation keeps its independent data after a library entry changes or disappears.

### Create Adventure

1. Offer a saved world or an adventure without a saved world. An empty library must not block starting an adventure. Keep the existing no-chat screen's single **Start New Chat** action.
2. Hold the selected world UUID and revision in the wizard draft. Fetch a read-only preview. Ignore late responses after another selection or cancellation. Returning from world management refreshes library choices without navigating to a chat.
3. Use the selected world's geography and permitted location context for character setup, starting location, opener and review. Keep player previews spoiler-safe. Revalidate world-dependent choices when the selection changes. Preserve unrelated inputs. Never silently use the currently open campaign's lore as fallback.
4. Only explicit launch installs an independent copy into the adventure. Respect the chosen Narrator. Never overwrite an existing populated campaign. Resolve the fresh-chat policy below before implementation. If the selected revision changed or disappeared, return to review without writing anything.
5. Build the first Narrator context from the installed world and new adventure. Verify that locations, map references and ongoing journeys resolve before generating the opening. A failed launch must be recoverable without a second installation, duplicate greeting or emptying an existing chat.

### Simulate a World

Use the same library selection and version checks. Start an independent simulation with its own persistent scope and clock. It must advance without a player, chat message, Narrator turn or active character chat. Keep changes inspectable through the existing author timeline. Explicit export saves an evolved world for reuse. Entering play uses that evolved state through the same adventure installation path.

Keep the source world, a running simulation and an adventure distinguishable by identity and ownership. Advancing any one must never advance the others.

### Integration sequence

1. Separate library list/read/save operations from chat navigation in `world-packages.js`. Audit all callers of `listAdventureWorlds`, `openWorldChat` and `installWorld`. Retain explicit chat navigation only where opening a chat is the user's intent.
2. Replace the wizard's chat-switch handler and trace every server-side generation step that currently derives context from the active chat. Pass an explicit, authorized world reference through preview and launch. Keep prompt changes synchronized with the Prompt Library.
3. Separate library creation from `src/multihog/world-package.js`'s current create-chat operation. Reuse server installation and validation for independent destinations. Enforce revision checks, idempotent launch and normal chat mutation protections. Keep saved world data out of browser storage.
4. Trace chat dependencies in `src/ui/panel/world-simulation.js`, evolution submission, clock reads and timeline queries. Give autonomous simulation an explicit world scope. Test that execution works with no loaded chat before exposing the new launch path.
5. Update the player guide and both themes with the implemented controls. Keep the existing welcome screen entry points. Review any new interaction design separately before building it.

### Workflow acceptance

- A user with 100 chats, all with world maps, and zero saved worlds sees an empty picker. Open and evolve several maps, then cancel an export. The picker remains empty after reload. Confirm **Export World As…** in one chat. Only that named world appears. Further play in the source chat neither updates that saved copy nor adds another entry.
- Two deliberately saved worlds with identical labels still resolve independently.
- Select A, select B, cancel. Assert zero chat opens, Narrator changes, campaign writes or lost draft inputs. Repeat with responses arriving out of order.
- Launch two adventures from the same world with different Narrators. Destroy a bridge in one. Verify the bridge remains intact in the other and in the library.
- Simulate without a chat, export mid-journey, then start an adventure. The caravan continues on schedule. No old protagonist or Day X account enters the new prompt.
- Cover deletion during review, stale revisions, duplicate launch requests and failed opening generation with offline Vitest and Jest tests. Use the CLI dyno only for simulation behavior with user opt-in.

### Launch decision

The no-chat entry point can already create a fresh chat. Decide whether launch should reuse that untouched chat or allocate a new one. Reusing an eligible empty chat avoids leaving an extra blank chat. Define eligibility server-side, including pre-existing campaign state, and recheck it at commit. A message count of zero alone is insufficient.
