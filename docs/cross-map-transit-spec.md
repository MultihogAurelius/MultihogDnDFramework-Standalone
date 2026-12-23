# Cross-Map Entity Transit & ReAct Map Evolution — Preliminary Spec

**Status:** Preliminary Design  
**Related:** [dungeon-reality-mapping-design.md](../public/scripts/extensions/multihog/docs/dungeon-reality-mapping-design.md), `src/multihog/map-evolution-executor.js`, `src/multihog/lorebook-agent-executor.js`, `src/multihog/post-turn-pipeline.js`

---

## 1. Problem & Design Philosophy

The current map system assumes a sparse world where not all locations are mapped, and runs Map Evolution as an isolated, single-shot pass per mapped site. Cross-map movement is forbidden (`Never MOVE_ASSET across maps`): departures become `SET_ASSET(state: "LEFT")` with destination prose in `detail`, and arrivals on another map become unrelated `ADD_ASSET` records. As a result:

- Entity identity, inventory, and causal history split whenever an asset leaves a map.
- Map Evolution has no macroscopic spatial awareness (no sense of what neighbors exist, how far apart they are, or what is happening across a border).
- Unmapped locations cannot participate cleanly in transit without either forcing a hard world-size ceiling or dissolving assets into prose.

**Guiding principle:** *The LLM is the game engine. The code is the plumbing.*  
Code enforces only **uniform buckets, links, conservation, inspection-before-write, atomic commits, and fair dice rolls**. There are no hardcoded `Raid`, `Caravan`, `Envoy`, or `Siege` state machines in the backend. A demon incursion from an undercroft, a militia counter-attack, a fleeing courier, and a detouring merchant all use the exact same primitives.

---

## 2. Core Data Model

### 2.1 Uniform Location Buckets (Decoupling Occupancy from Topology)

Every Location entry in the campaign's Locations lorebook can hold `assets[]`:

- **Mapped Location (`[MAP]`):** Full v3 document (`areas[]`, `connections[]`, `assets[]`). Assets occupy specific `area.id`s or containers.
- **Unmapped Location (Flat Bucket):** No `areas[]` or `connections[]`—just a lightweight staged `assets[]` roster using the same asset schema (with area placement omitted or set to a sentinel such as `site`).

**Seamless Promotion:**  
When `CreateAreaMap` is later invoked for an unmapped Location that holds staged `assets[]`, Map Architect Pass 2 (content placement) receives those staged assets as a **locked inclusion manifest**—identical in spirit to how `include[]` locks `SUBDUNGEON`/`SUBINTERIOR` gateways today. Pass 2 assigns each canonical asset to an area in the newly locked topology, preserving its ID, count, state, detail, contained items, and causal history.

### 2.2 Macroscopic Spatial Links (`Routes` Field)

Containment (`Within`), scale, and terrain are already represented by the map/submap hierarchy and each Location's `PERMANENT` (`[CORE]`) field and are **not** duplicated.

Locations gain one optional, minimal structured field—**`Routes`**—stored alongside `PERMANENT` in the entry's structured `fields` and maintained by the **Lorebook Agent**:

```text
Routes:
- Millbrook | NE | ~3 hours on foot | main road
- Sunken Causeway | S | ~45 min | flooded at high tide [PRIVATE: passable via low-tide ledge]
```

Rules:
- **Self-building spatial web (controlled write authority):** Whenever Lorebook Agent records a new Location, it **must** anchor it with at least one `Routes` link to an existing Location (unless it is the very first Location in the campaign or already hosted inside a parent map via `SUB*`). When the Narrator establishes a distance, bearing, or access condition, Lorebook Agent records it faithfully. When the Narrator leaves the relation unspecified, Lorebook Agent is explicitly authorized to **infer and place** a plausible relation from context—shifting Lorebook Agent from purely reactive recording to lightweight spatial authoring for unstated geography.
- **Narrator feedback loop:** Exposing non-`[PRIVATE]` `Routes` in Location context lets the Narrator see the distances Lorebook Agent anchored, preventing contradictions on later turns. If established play later contradicts an inferred route, play wins and Lorebook Agent reconciles the line.
- **Travel time over raw distance:** Travel time maps directly onto Evolution's `[TIME]` window and `elapsedMinutes`.
- **Optional access/condition:** Only recorded when non-obvious (barred, hidden, seasonal, one-way). Secrets stay behind `[PRIVATE]`.
- **Derived symmetry:** When hydrating neighbor lists, code derives reverse links automatically (if A lists B, B sees A) unless a route is explicitly marked one-way.
- **Vertical hosting stays authoritative:** `SUBDUNGEON` / `SUBINTERIOR` gateways and `hostSite` remain the source of truth for nested maps; `Routes` covers horizontal/overland adjacency.

---

## 3. ReAct Map Evolution

Map Evolution transitions from a one-shot JSON pass to a **bounded ReAct loop**, mirroring `src/multihog/lorebook-agent-executor.js` (`MAX_TOOL_ROUNDS = 5`, read-only inspection tools + atomic terminal `commit` / `noop`).

Purely local ticks remain a **single-round fast path**: 0 inspection calls → immediate `commit` or `noop`.

### 3.1 Stage 1 — Description-Level Hydration (Initial Prompt)

In addition to the current site's `[MAP]` JSON, time window, backlog, causal threads, World Reports, and `RECENT STORY`, Evolution receives a compact **Known Locations Index**:

- Compact Location ID & canonical name
- `[MAPPED]` or `[UNMAPPED]` badge (plus hosted parent/child markers)
- `Routes` lines (including derived reverse edges)
- `PERMANENT` blurb (shortened/capped if needed)

This gives Evolution enough geographic and narrative context to decide *whether* any entity would plausibly leave, reinforce, raid, flee, or react across a border—without loading every `[MAP]` document in the campaign.

### 3.2 Stage 2 — On-Demand Granular Hydration (`inspect_location`)

One unified read-only tool lets Evolution inspect any Location before committing:

```json
{
  "name": "inspect_location",
  "parameters": {
    "id": "string (compact Location ID from the Known Locations Index)"
  }
}
```

Returns:
- **If mapped:** The target's full `[MAP]` JSON, its current open causal threads summary, and its **frozen player-bubble status** (which area IDs, if any, are currently locked by the party's presence).
- **If unmapped:** `{ mapped: false, permanent, routes, recent_chronicles, assets }` (its flat asset roster plus recent `[Day N]` chronicles so Evolution can see live border conditions such as barred gates or active alarms).

**Read budget:** Bounded (e.g., max 3 `inspect_location` calls per pass, `MAX_TOOL_ROUNDS = 5`) so Evolution remains local-plus-neighbors rather than crawling the whole world.

---

## 4. Cross-Bucket Transfer (`TRANSFER_ASSET`) & Causal Baggage

Inside the atomic `commit` tool, Evolution retains all existing local operations (`ADD_ASSET`, `SET_ASSET`, `MOVE_ASSET`, `REMOVE_ASSET`, `SET_CONNECTION`, `SET_AREA`) and gains one cross-bucket operation:

```json
{
  "op": "TRANSFER_ASSET",
  "evidence": "EVOLVED",
  "asset_id": "court-clerk",
  "from_site": "loc-karrow-ford",
  "to_site": "loc-reaping-court",
  "to_area": "outer-courtyard",
  "cause": "Slipped past the barred east gate through the side wicket with the sealed moor-roll.",
  "baggage": "Fled Karrow Ford after the bridge captain detained Nimue Mortis under road security; carrying the sealed moor-roll to warn the Reaping Court and demand authority over the ford.",
  "encounter_likelihood": 20,
  "trace": "A rain-hooded clerk was glimpsed hurrying through the east wicket toward the river road."
}
```

### 4.1 Fields & Invariants

- **`asset_id`:** Exact existing asset ID in `from_site` (must not be inside `from_site`'s frozen player bubble).
- **`to_site`:** Exact Location ID.
- **`to_area`:** Required if `to_site` is mapped (must be a valid area ID on `to_site` and **not** inside `to_site`'s frozen player bubble). Omitted if `to_site` is unmapped.
- **`inspect_location` prerequisite:** Code rejects `TRANSFER_ASSET` into any **mapped** `to_site` unless `inspect_location(to_site)` was called in the same ReAct run. (Prevents hallucinated area IDs and guarantees Evolution saw the target's player bubble and gateway states.)
- **Physical containment:** Any `OBJECT` / `LOOT` children contained by the transferred `CREATURE` or `GROUP` move automatically with their parent container, preserving associations.
- **Atomic persistence:** All `[MAP]` documents and unmapped asset rosters live in the campaign's Locations lorebook. Source removal and destination insertion persist in **one atomic Locations-book save** under expected book revision—no split identity or half-committed transfers.

### 4.2 Causal Baggage Handoff

Because `mapEvolutionThreadsBySite` is per-site, `baggage` prevents transferred entities from arriving as blank slates:

- **Source site:** Open causal threads for `asset_id` are closed/handed off with a transfer note (`transferred to <to_site>`).
- **Destination site:** Code automatically seeds a new **open causal thread** in the destination's `mapEvolutionThreadsBySite` keyed to `asset_id`, recording `from_site`, authoritative `[TIME]`, and the `baggage` summary.
- **Multi-hop continuity:** If the asset transfers again later (`A → B → C`), site B's Evolution pass already has the seeded thread from A plus anything that happened at B, and rolls only the still-relevant history forward into its next `baggage` string.
- **Narrator continuity:** When the party encounters the asset at `to_site`, the existing Narrator activity briefing surfaces open causal threads automatically.

---

## 5. Context-Gated Fair Contact (`encounter_likelihood`)

To prevent LLM spotlight bias (where any NPC injected into the Narrator prompt is immediately forced into an encounter), co-located `UNREVEALED` / newly arrived assets are gated by a **fair server-side roll** before Narrator prompt assembly.

### 5.1 Model-Supplied Probability

Rather than hardcoding stealth/crowd/terrain formulas in code, Map Evolution uses `RECENT STORY`, time of day, map geometry, alarms/lockdowns, and the asset's motive to attach:

- **`encounter_likelihood` (`0–100` integer, optional):** How likely the party is to cross paths with this asset given current narrative conditions (e.g., `15` for a covert clerk at market noon, `90` for a goblin horn-blower at a locked bridgehead, `95` for a courier actively searching for the party, `0` for someone hidden in a sealed vault).
- **`trace` (optional short string):** A peripheral indirect cue for near-misses (footprints, a glimpsed cloak, rumor from a watchman).

### 5.2 Server-Side Roll & Injection Gate

- **Roll once per presence window:** Code rolls `1–100` once when the asset enters the party's area/bucket (or when the party enters the asset's area/bucket), and caches the outcome on that presence window. It does **not** re-roll every turn—otherwise low probabilities compound into guaranteed encounters. Re-rolls happen only when the party changes area/activity or a new Evolution pass updates the asset's state or `encounter_likelihood`.
- **Three outcomes:**
  1. **Hit (`roll <= encounter_likelihood`):** Asset is injected normally into the Narrator's Dungeon Reality block.
  2. **Near-miss (e.g., `roll <= encounter_likelihood + 15` and `trace` is present):** The asset itself stays withheld; only the one-line `trace` cue is injected, letting the player decide whether to investigate.
  3. **Miss:** Withheld from the Narrator completely. The asset remains `UNREVEALED` in `[MAP]` and can move on undisturbed on the next Evolution tick.
- **Active player scouting:** When play establishes that the party is explicitly staking out a chokepoint, keeping watch, or searching, the gate can bypass or apply a favorable modifier.

---

## 6. Pipeline & Storage Considerations

- **Post-turn pipeline (`src/multihog/post-turn-pipeline.js`):** `map-evolution` currently runs before `lorebook-agent`. A brand-new Location created on turn `N` will therefore receive its `Routes` field from Lorebook Agent after turn `N`'s Evolution pass (a benign 1-turn lag for off-screen travel).
- **Storage authority:** All Location `[MAP]` documents, unmapped staged `assets[]`, and `Routes` fields stay in the authoritative per-user SQLite lorebook store; thread ledgers stay in the campaign `MAP` / `SCHEDULER` component writes under expected revisions. No browser-storage snapshot authorities are introduced.
- **Prompt Library & Player Guide:** Any changes to Map Evolution and Lorebook Agent prompts must stay 1:1 with the Multihog Prompt Library, and `public/scripts/extensions/multihog/docs/multihogDnDdoc.md` must be updated in the same change.

---

## 7. Reference Showcase & Testing Ground Scenario

To validate emergence and give players an immediate demonstration, a pre-baked **3-map sandbox** (quasi-Tristram + external threat) exercises every path in this spec:

1. **Village (`SETTLEMENT`):** Town square, gatehouse, chapel yard, inn (`BUILDING`s), militia patrols, and a `SUBDUNGEON` gateway under the chapel.
2. **Cathedral Undercroft (`SUBDUNGEON` hosted inside the Village):** Exercises **vertical, zero-distance transit**—hostiles emerging into the chapel yard via `inspect_location` + `TRANSFER_ASSET`, pushing the militia to barricade doors or fall back.
3. **External Hostile Stronghold (`DUNGEON`, ~2 hours up the road via `Routes`):** Exercises **horizontal, route-based transit**—raiding parties checking the village's live state, colliding with or exploiting chaos from the undercroft, and stopping organically if the party clears the source.

Loading this scenario into the **Testing Ground** (`map-evolution-debug.js`) and simulating `N` ticks provides an immediate regression and tuning benchmark for `inspect_location` discipline, identity conservation, causal baggage continuity, and encounter gating.

---

## 8. Open Questions to Resolve Before Implementation

1. **Multi-tick travel time:** If a route takes 2 days and the current Evolution window is 8 hours, should we:
   - *(a)* Require Evolution to transfer only when `elapsedMinutes + backlog` covers the trip (or hop via an intermediate Location bucket), or
   - *(b)* Allow an optional `arrives_at` timestamp on the transferred asset in the destination bucket (reusing the existing absolute temporal-boundary pattern so the asset stays `IN_TRANSIT` until `[TIME] >= arrives_at`)?
2. **Unmapped bucket autonomy:** Should unmapped Locations remain passive staging buckets (mutated only when a mapped neighbor transfers assets to/from them or when promoted by `CreateAreaMap`), or also be eligible for lightweight Evolution ticks?
3. **Unmapped bucket storage format:** Store flat staged `assets[]` in a minimal `[ASSETS]` / partial `[MAP]` block on the Location entry, or as a structured column/field in the SQLite lorebook record?
4. **Near-miss band & caching:** Confirm the exact near-miss width (e.g., `+15`) and where the per-presence-window roll cache lives (campaign `MAP` component vs. derived per-turn state).
