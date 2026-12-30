Give each place a stable role in the world. The Lorebook Agent can place one site at a time while the server keeps the whole map consistent, without forcing geography into the prose.

# Shipped distance presentation

The World Map selector is browser-local. The generation client captures Imperial when it queues a Narrator request. The server carries the selection into that run’s prompt snapshot, including retries. Requests without a selection use Metric. Map authoring and autonomous world progression continue to use their existing unit contracts.

The shared spatial presentation helper in `public/scripts/multihog/spatial-presentation.js` formats the already-filtered Narrator scene and the Narrator’s survey and travel tool results. Imperial uses miles for roads, radii and travel progress, feet for direct offsets under 0.1 mile, and miles per hour for pace. Distances carry explicit units with up to six significant digits. Coordinates, routes, travel state and stored tool results remain canonical. Unit-aware geography inputs still accept km, m, mi and ft. The travel tool’s speed_kmh and distance_km inputs use kilometers.

Verify both modes with the same scene in `tests/prompt-library-server-assembly.test.js`, and run the spatial world and party travel suites for canonical state and visibility checks.

# In scope

## 1. Lorebook Agent and location tiers

- Show T1 Territory, T2 Site and T3 Locality as badges. Keep names clean and preserve identity when a provisional name changes.

- Require a territory above every site and a site above every locality. The party can travel in a territory without occupying a site. Map availability never changes tier.

- Let the agent inspect nearby geography, maps and PERMANENT lore, then author missing spatial facts while preserving established ones. Keep descriptive detail in existing lore.

- Once spatial geography is active, only the Lorebook Agent can create or change geography automatically. Players retain manual editing rights. If a map request for a new place lacks a tier, ancestry or placement, run the agent on demand and wait for its commit. Otherwise go straight to the Map Architect.

- The Architect currently creates and reparents locations in `src/multihog/map-architect-persist.js`. Route those decisions through the Lorebook Agent. The Architect still designs local layouts.

## 2. Relational placement and coordinate maps

- Fix the world origin once. The agent gives an anchor, bearing and straight-line distance. The server stores site coordinates and returns distances and directions relative to any site.

- Store each route once with its endpoint site IDs, name and travel distance. Draw a schematic link between the sites. The initial map omits physical waypoints.

- For example, Grimlash Warrens might lie 18 km northwest of Karrow Ford while the Silt River trail covers 24 km. Coordinates give the bearing and straight-line distance. The route supplies the trail length.

- Render T2 sites from world coordinates. T3 locations inherit their site’s position and use local map connections.

- Player view shows geography the party has learned. GM view shows all established geography. Switching views leaves character knowledge unchanged.

| Discovery state | What the player sees on the world map |
| - | - |
| Hidden | No listing or marker. |
| Known | A listing with learned directions, such as “northeast of Karrow Ford.” No marker. |
| Located | An exact marker, even before the party arrives. |
| Visited | The marker shows the party has been there. |

- Each route is independently Hidden or Known. Visiting both endpoints never reveals a hidden route. Player view draws a Known route only when both endpoint markers are visible. Until then, show only learned details in text. GM view shows all routes.

## Existing campaigns

- Players start a dedicated reconciliation wizard. The Lorebook Agent reads existing lore, maps and parent links, then proposes tiers, missing ancestors and relative placements. Players review the proposal before committing.

- Existing campaigns keep their current local maps and map generation until the wizard successfully commits. Opening, cancelling or failing the wizard leaves that workflow intact. On success, preserve location IDs, lore and map links and activate the new spatial rules together.

# Implementation plan

The following design choices are proposed for approval. Build the seven phases behind a campaign activation flag. Enable them together for new campaigns after the integration tests pass. Existing campaigns opt in through the wizard.

## 1. Location identity and hierarchy

Extend `src/lorebooks/location-tree.js` and `repository.js`. Reuse the LOC public ID and parentId. Add a tier and provisional-name flag to the location record. Display a badge in the location tree, editor and map picker. Leave labels, keywords and PERMANENT prose intact.

| Tier | Allowed parent | Spatial role |
| - | - | - |
| T1 Territory | None or T1 | Groups sites. The party can occupy open country. |
| T2 Site | T1 | Owns one world position. Serves as a route endpoint. |
| T3 Locality | T2 or T3 | Inherits the nearest T2 position. Uses local topology. |

Apply the same checks to automated and manual edits, imports, moves and deletes. Validate the final tree, including descendants. Reject cycles, dangling links and changes that would silently move a locality to a different site. Require an explicit transfer for that move. Preserve IDs through name reveals. Distinguish similarly named places by ID and use distinct provisional sibling labels.

**Verify** that Northern Lands → Karrow Ford → East Gate survives a rename, reload and map creation. Reject an orphan gate and invalid reparenting without partial writes. Legacy and unscoped native books keep their current behavior.

## 2. World coordinates and relative placement

Build on phase 1. Give each spatial campaign an immutable world UUID independent of its chat name. Use one planar coordinate frame per world. Keep the world’s positions and routes scoped to that world so shared lore never silently moves another campaign’s sites. Check shared LOC edits against all affected scopes. A branch receives an independent copy with remapped references.

The first T2 establishes (0, 0) once. Record initialization separately so deleting the first site never resets the frame. Use kilometers (`km`) by default, east as positive X and north as positive Y. Convert supported units (`km`, `m`, `mi`, `ft`) at the boundary. Store full precision, round only display values and never recompute descendants when an anchor changes.

**Illustrative agent request**

```json
{"relativeTo":"LOC:17","bearing":"NW","distance":18,"unit":"km"}
```

Resolve compact references against the current catalog. Accept compass points or degrees clockwise from north. Require a finite positive distance and an anchor in the same world after initialization. Convert once using the same function for preview and commit. From Karrow Ford at the origin the result is about (−12.728, 12.728) km.

Return bounded nearby results as names, IDs, bearings and distances. Calculate other pairs on demand. Retain the committed position through renaming, reparenting, map recentering and anchor removal. Require an explicit correction to change a placed site. Show affected routes and validate them before saving.

**Verify** forward and reverse bearings, units, invalid input, concurrent first placements and stable reloads. Place 100 sites and check that the server stores 100 positions with no pairwise distance table.

## 3. Lorebook Agent spatial writes and context

Build on phases 1–2. Extend `src/multihog/lorebook-agent-prompt.js` and `lorebook-agent-executor.js`. Supply the occupied ancestry, active map and nearby sites. Reuse `read_entry` and `grep_lore`. Add bounded neighborhood and placement previews with relevant routes and map entrances. Let the agent inspect more context on demand.

Preserve established facts first. When prose mentions a monastery without directions, the agent can inspect geography and choose a plausible placement privately. It can create missing ancestors before children using existing `$record:N` references in one commit. A provisional identity receives a stable ID. A later revelation updates that ID. A map never changes a tier.

Extend tool schemas, text fallback, validation and commit together. Separate private geography from player knowledge. If evidence conflicts, show the conflict and request a corrected proposal within the existing retry budget. Leave committed facts unchanged on failure. Avoid spawning unrelated locations.

Keep the Narrator’s prose natural. In `prompt-sources.js` and `prompt-snapshot.js`, supply compact spatial context for the current scene, with clear disclosure limits. Preserve native prompt order and avoid duplicate World Info injection. Synchronize every prompt change with the Prompt Library in the same change.

**Verify** a narration-only mention, a missing territory, duplicate provisional labels, an identified prison and a contradictory placement. Verify a later turn receives stable geography without revealing secrets.

## 4. Routes and discovery

Build on phases 2–3. Store routes by immutable route ID with two T2 references, a name and a distance in world units. Allow several routes between a pair. Ordinary surface routes must span at least the straight-line distance within rounding tolerance. Keep exceptional travel such as portals outside ordinary road calculations.

Keep party knowledge separate from physical facts. The Lorebook Agent records what the party learned from narration, visits and established evidence. Private invention alone grants no knowledge. Manual corrections remain available. Treat world discovery separately from the existing local area states.

Build distinct server views. Filter hidden sites, links, search results, tooltips and bounds before sending player data. Supply learned directions only. A GM view request must never mark anything discovered or enter player prompt history.

**Verify** a hidden shortcut between visited towns, a known road to an unlocated site, two different routes between the same endpoints and a GM toggle that leaves knowledge unchanged.

## 5. Interactive regional map

Build on phase 4. Add a World view to Maps using a server projection and a responsive SVG renderer. Offer pan, zoom, recenter, scale, north indicator, territory filters, selectable sites and straight-line measurement. Default to Player view. Keep GM mode explicit. A Known list carries learned directions.

Show labeled schematic links with route distances. Separate parallel links visually. Selecting a site opens its lore or existing local map. Return to the same viewport after leaving a local map. Keep controls keyboard accessible and button labels on one line. The wizard reuses this renderer for draft previews.

**Verify** the 18 km separation and 24 km trail appear as distinct measurements. A site without a local map remains selectable. Test empty, single-site, crowded and narrow layouts. Hidden sites must never influence player map framing.

## 6. Map Architect handoff

Build on phases 1–4 and connect to phase 5. In `generation-coordinator.js`, check the target by ID before manual or automatic map creation. Run a focused Lorebook Agent operation only when geography is missing. Wait for its durable commit, refresh revisions and resume once. If it fails, leave a retryable request without creating an orphan map.

The regular Lorebook Agent job follows map updates and evolution in `post-turn-pipeline.js`. Keep that order. The focused operation must run independently of normal cadence and must never wait on a later job in the same dependency chain. Reuse committed IDs on retry and in the regular pass.

Update `map-architect-brief.js`, the Architect prompt and `map-architect-persist.js`. T1 opens the regional view. T2 generates site layouts with T3 gateways. T3 generates physical detail at local scale. Preserve kind, area count settings and existing object handling. Supply established entrances and connections. Route proposed LOC creation or reparenting back through the Lorebook Agent. Local map areas need no automatic lore entry.

**Verify** existing sites skip the extra call. A new monastery receives exactly one site and one map across retries. A chapel stays T3 after interior generation. Existing maps retain their entrances. Test a failed handoff and a delayed normal agent pass.

## 7. Reconciliation wizard and release

Build on phases 1–6. Capture source IDs and revisions. Use bounded Lorebook Agent passes over existing lore, maps and histories to propose a hierarchy, origin, placements, routes and discovery. Identify evidence, inferred facts and unresolved conflicts. Preserve existing labels, PERMANENT text and map links.

Preview the tree and map, warn that review can contain GM knowledge, and allow corrections or cancellation. Keep drafts temporary and separate from authoritative records. Validate the full proposal and recheck all source revisions on confirmation. Commit the approved changes and activation flag atomically. On conflict, refresh affected proposals and request review again.

**Verify** cancellation, interruption, stale review, rerun and successful activation against a copy of a legacy campaign. Before activation, map requests use the existing workflow. After activation, every site has a valid ancestry and position and no duplicate records appear.

# Persistence and release checks

Use the existing per-user SQLite database and server writers. Back up and verify before migration. Keep schema upgrades additive and separate from gameplay activation. Preserve unknown fields, existing ID allocation, FTS and projection recovery. Serialize writes per user, check expected revisions and operation IDs, and use synchronous BEGIN IMMEDIATE transactions with rollback on error. Return 409 on stale writes. Perform model calls outside transactions.

Carry tier, placements, route references and discovery through `entry-snapshot.js`, `branch-state.js`, variant replay, undo and recovery. Preserve chat UUID boundaries. Never persist campaign snapshots in the browser. Emit native projections after commit and retain failed projection work for reconciliation.

Use Node ≥24.19 and <25. Run the extension Vitest suite and server Jest unit suite from the repository root. Add focused coverage alongside location-tree, lorebooks, branch-state, lorebook-agent-context, generation-map-architect, map-architect-persist, recovery and migration tests. Exercise app-state, chat and projection regressions, prompt synchronization and legacy imports.

```text
npm --prefix public/scripts/extensions/multihog test
npm --prefix tests run test:unit
git diff --check
git status --short
```

Lint every changed JavaScript file. Restart the server and hard-refresh the browser for live checks. Update `public/scripts/extensions/multihog/docs/multihogDnDdoc.md` with each feature. Verify a fresh campaign and a reconciled campaign end to end before release.

# Proposed scope boundary

This release supplies geography, discovery and map navigation. Physical route waypoints, generated terrain and borders, entity transit, historical simulation and playable successor adventures can build on these records later. No gameplay simulation or cross-adventure world sharing is required for the first release.
