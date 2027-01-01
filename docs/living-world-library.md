# Stage 3 — World architecture, storage and use

**Sequence** — Follow [visual travel](visual-travel.md) and [permanent location updates](lorebook-permanent-location-updates.md). This plan covers the world boundary, storage, export, creation, simulation and adventure launch together.

## Status — shipped world library and independent simulation

New Cathedral of Ash worlds built by `buildDiabloBootlegWorld` in [world-library-package.js](../public/scripts/multihog/world-library-package.js) place Hearthwick beside Tristram in Khanduras. The 6 km Grain Road connects East Gate and Stone Bridge. Site instructions give World Evolution a disputed shipment to resolve. Grain consumption and delivery depend on agent decisions, with no automatic transfer or fixed rest charge. Existing saves retain their maps. [World library boundary tests](../tests/world-library-boundary.test.js) check the imported route, launched villagers, initial stocks and dungeon nesting.

The per-user SQLite document store, versioned library package, snapshot capture, strict import validation, identity-remapping installer, revision/mutation receipts, fresh-chat reuse checks, launch rollback/retry handling, and `/api/multihog/worlds/*` routes are implemented. Offline Jest coverage includes full-map round trips, absolute-time journeys, migration/raw-map preservation, HTTP isolation, concurrent retries, rollback recovery, independent runtime isolation, lease recovery, and scheduler recovery.

The saved-world manager, campaign **Export World As…**, saved-only adventure picker, read-only draft selection, and explicit launch are wired. The adventure picker holds only a world UUID and revision until launch; it does not open a chat or change the Narrator while browsing. Launch installs an independent copy and leaves opening narration as a separate explicit step. Export requests carry revision fingerprints, and independent capture requires an explicit world-owned campaign configuration rather than accepting a missing or shared scope owner.

**Audit hardening shipped:** export confirmation pins the chat UUID, revision, load token, and view signal through the popup and import awaits; scope inspection separately pins the lore scope and component/global revisions. Navigation, retargeting, or revision changes at those guarded boundaries reject the export before a request is sent. Launch/export retries reuse the original mutation identity while its receipt is retained, and destructive chat navigation flushes pending saves or refuses to proceed. Canonical lore scope writes preserve forward-compatible unknown fields but never persist the reserved `injectedPrompt` payload.

Independent simulation uses separate world tables and a world-owned scope/clock, never a hidden chat. Manual ticks and durable continuous schedules run through the production World Evolution executor with no chat rows, messages, player bubble, or Narrator turn. The server scheduler resumes durable jobs after restart-style recovery and preserves revision-checked schedule state. Due schedule claims and their job creation commit in one transaction, and schedule rows are included in recovery tracking. Native acknowledged connections can be used without creating a saved generation profile; its reserved fallback ID cannot be shadowed by a saved profile.

The [independent simulation panel](../public/scripts/multihog/world-simulation-panel.js) adds a gap between the event field and action row, and shows activity beside the clock while a tick request is pending, the server reports an active tick, or a continuous schedule is starting or enabled. The indicator stays still with reduced motion enabled. Run the extension's `world-simulation-panel.test.js` to verify the activity state through manual advancement and server status refreshes.

The runtime headline and live preview skip unchanged writes. Continuous Run and Stop share a control slot, and Cancel Tick keeps its space while unavailable. The live preview sits below the controls. See [rendering stability](rendering-stability.md).

World creation in the library UI offers three tabs: **Generate with AI** (reusing `askStudio('world', ...)` → `buildGeneratedWorld(...)` → `scenarioPackageToLibraryWorld(...)` with live map preview), **Starter World** (**The Salt Below** converted via `scenarioPackageToLibraryWorld`), and **Blank Scaffold** (deterministic region/site counts plus optional map-flavor and lore notes). The dialog validates inline without closing or losing user input. Campaign **World Map** now exposes **Export World As…** directly alongside **Simulate a World**, sharing the audited revision-fenced helper in `public/scripts/extensions/multihog/src/ui/panel/world-export.js`. Both **Simulate a World** UIs share a persisted UI-only **Simple | Advanced** mode toggle (`multihog.worldSimulationMode`, defaulting to `'simple'`), quick duration presets, optional event injection, and readable Chronicle summaries, and the independent panel preserves expanded `<details>` entries across polling refreshes. Evolved worlds can be exported and explicitly launched as adventures. The welcome screen uses a single shared **World** bar (`#rt-world-bar` backed by memory-only `public/scripts/multihog/selected-world-state.js`) driving **Manage / Create**, 1-click **Simulate** (falling back to the simulation-first library manager when no world is selected), **Character Creator** and both **Instant Action** modes — defaulting to fresh worlds and echoing the selected target on each flow before launch. With no saved world selected, **Manage / Create → Fresh campaign settings** configures the next **Instant Action → Advanced** campaign launch as described in [campaign setup](create-adventure-plan.md#shipped-welcome-screen). World pickers display clean titles and append short IDs only to disambiguate duplicate titles. The old chat-based scenario editor remains only as an explicitly named legacy compatibility path; the public picker functions use saved library entries exclusively.

## The contract

A saved world is a deliberately named, reusable copy of the world map, its local maps, associated permanent location lore and the World Evolution state required to continue from that moment. It has its own immutable world UUID and revision. A campaign can supply the data without becoming the world's identity.

**Exporting from a chat is optional and individual.** A chat contributes a world to the library only when the user opens that chat's World Map, chooses **Export World As…**, names the world and confirms the export. Canceling leaves the library unchanged. The user can keep playing indefinitely without exporting.

The world picker lists saved library entries only. Never scan chats to populate it or automatically migrate mapped campaigns. Creating, opening, editing or evolving a map in any chat adds nothing to the picker. Creating a world directly in the library and importing a world file remain separate ways to add entries.

| Include | Preserve |
| --- | --- |
| World map | All territories, overlaps, coordinates, radii, sites, roads, bends, distances, gateways and spatial references, including unplaced or unmapped locations belonging to the world |
| Location lore | Associated T1–T3 LOC entries, permanent fields verbatim, hierarchy and world-owned links. Follow authoritative relationships, including parents and sublocations without local maps |
| Local maps | Complete current documents, including rooms, connections, inhabitants, assets, changes, author edits, extensions and unknown fields |
| World Evolution | World-owned instructions, cadence, timing, pending effects, active journeys and encounter state needed for the next step. Include the campaign clock needed to interpret them |

Hosted maps preserve their optional `document.entranceAreaId` through export, import and launch. The import response reports missing or stale hosted entrances as warnings while keeping the original document available. See the [spatial implementation handoff](spatial-authority-and-dungeon-benchmark.md#implementation-progress-and-handoff) for how the Narrator uses valid links.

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

## Confirmed decisions

These decisions are implemented in the storage/API foundation and must not be reopened implicitly:

1. **Preserve absolute world time.** Exported worlds keep their clock, journey timestamps, delays, and evolution cadence; they are not reset to Day 1 or rebased.
2. **Detach escorting inhabitants safely.** An ordinary inhabitant stays at its last authoritative world-owned location, with only party/escort references removed. If no safe world location exists, export stops and identifies the affected record; the old party is never imported and no destination is invented.
3. **Reuse only an eligible untouched fresh chat.** Eligibility is verified by the server, including pre-existing campaign state, and rechecked at commit. Zero messages alone is insufficient; otherwise launch allocates a new chat.
4. **Storage/API first, interaction review second.** Do not wire the new manager, picker, adventure wizard, themes, or simulation controls until the interaction design has been reviewed.

## Workflows

The public `listAdventureWorlds()` and `openWorldPackages()` functions in `public/scripts/multihog/world-packages.js` now use only saved library records and the library manager. The old chat-based scenario editor remains available only as `listLegacyAdventureWorlds()` / `openLegacyWorldPackages()` for explicit v1 compatibility; it is not used by the adventure picker or welcome-screen entry points.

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

### Launch decision — implemented policy

Launch reuses an eligible untouched fresh chat when one is explicitly supplied. The server checks owner, revision, load token, server-created progression provenance, and the absence of messages, drafts, jobs, lore, scope, campaign state, and non-default components at commit. A populated or otherwise ineligible target fails with `CHAT_NOT_UNTOUCHED`; launch then requires an explicit new-chat allocation rather than silently overwriting it. Exact retries replay the original installation receipt, including after the library entry is deleted.

## Verification

Run the focused offline suites from the repository root:

```bash
npm --prefix tests run test:unit -- --runTestsByPath world-library.test.js world-library-roundtrip.test.js world-library-http.test.js world-library-create.test.js world-library-fuzz.test.js world-library-boundary.test.js world-package.test.js map-store.test.js app-state.test.js chat-state.test.js world-simulation.test.js chat-navigation-lifecycle.test.js deferred-chat-save.test.js world-simulation-controller.test.js lorebooks.test.js --runInBand
npm --prefix public/scripts/extensions/multihog test -- --run
```

The round-trip suite seeds overlapping territories, a T3 interior, a burned inn, a hidden road, duplicate place names, an unrelated campaign, and two timed journeys. It closes and reopens the databases, compares complete restored geography, map documents, permanent fields and simulation state modulo deliberate ID remapping, advances both copies to arrival, retries the arrival, and checks independent edits. The HTTP suite covers library routes, per-user isolation, cache headers, malformed requests, exact/changed retries, fresh-chat reuse, deletion, concurrent identical requests, creation, schedule start/stop, and chat-free simulation ticks.

The independent-runtime suite additionally covers zero chat rows/messages, mapped author-only ticks, player-chronicle rejection, expired leases, independent copies, mid-journey arrival/export, explicit world-scope ownership (including a missing campaign configuration), native profile fallback, and continuous schedule recovery with a fresh scheduler instance. The navigation lifecycle tests cover late chat responses, stale failure cleanup, and abort-before-clear. The Vitest suite covers the saved-library client, launcher retries and cancellation, adventure checkpoints/reset, and the saved-only public picker.

### Remaining validation and scope

- **Receipt retention needs a policy decision.** App-state receipts are bounded to seven days or 500 entries, chat receipts to seven days or 1,000 entries, and generation receipts use the same bounded policy. Exact retry replay is guaranteed only while the original receipt remains; replay after pruning can instead allocate a new identity or return not-found.
- **Unmapped active journeys need a product decision.** The current validator deliberately rejects an active in-transit journey whose destination has no local map. That fail-closed behavior is stricter than the contract's allowance for unplaced or unmapped world locations and travelers absent from endpoint maps; supporting such journeys requires an explicit ownership/reference policy.
- **Scheduler recovery remains a follow-up.** Registry initialization can fall back without a scheduler after transient lore initialization failure, worlds are claimed sequentially, persistent queue errors lack durable backoff, and scheduler stop does not await its running loop before repository close.
- **Metadata-only queued writes and deletion refresh remain review items.** Full message snapshots are pinned against stale identities, but metadata-only writes retain their existing successive-revision behavior. Library deletion refresh can also leave stale panel state until the next explicit refresh.
- No production CLI dyno or browser/UI validation has been run; these offline suites do not claim live interaction or live-model behavior. Use the dyno only with the required simulation opt-in.
- Blank-world creation is a deterministic seed with optional map-flavor and lore notes, not an AI world-generation wizard.
- Independent mode intentionally suppresses player chronicles, World Report stamping, and player/party operations. It evolves world-owned World Evolution state only.
- HTTP timelines return bounded metadata/output by default. Full before/after payloads are opt-in and capped; direct runtime inspection remains available to authors and tests.
- Opening narration after installation remains a separate explicit step. Closing the independent simulation panel does not stop a continuous server schedule; **Stop continuous** preserves the current world.
