# Champions and critical injuries

Implemented for Map Evolution at sites and on the road. XP, automatic promotion and general modifiers remain separate proposals.

A vampire lord who has ruled for six centuries can begin Day 1 as a Champion. If a band of hunters storms his castle, he can die outright. He might instead lose the castle and escape critically wounded. His followers now have a reason to hide him, and the hunters have a reason to pursue him before he recovers. The world can play out those consequences without a player or Narrator turn.

## Designation and inspection

The Map Architect placement prompt and Map Evolution ADD_ASSET allow an optional boolean `is_champion` for an individual CREATURE. Accomplished mortals qualify. A title or species alone is insufficient. There is no quota. Missing means false. Groups remain ineligible at count one. The asset editor and `src/lorebooks/map-asset-edit.js` let authors change this flag independently of injury. Reveal All shows it in Map Details. Normal player inspection omits the private metadata.

## Resolution and recovery

- `map-clash-lib.js` uses the starting roster and normal battle rules. The tool schema and authoritative server both enforce batches of 1–6 clashes; schema guidance never replaces server rejection. An active injury lowers just that combatant's contribution by one quality tier, floored at rabble. The designation adds no strength.
- `map-champions.js` distributes pre-save casualties without replacement on sides containing individuals. Group-only sides retain their usual arithmetic. A lethal hit on a healthy Champion gets one d100 roll. At 70 or below the death becomes a critical wound, leaving the objective and other casualties intact. An active wound blocks another roll. The receipt binds per-asset counts and records the save.
- `src/multihog/map-evolution-executor.js` and `repository.js` seal rolls and receipts under the job lease before the model writes the aftermath. Correction passes and restarts of that job reuse them. Site reconciliation includes departures. `map-enroute-lib.js` rejects destruction of a saved carrier.
- `dungeon-reality.js` preserves `critical_wound` in the map and transit payload with source clash, summary and earliest day. Day D + 3 is the first opportunity. The agent judges care and safety from local facts. A dated EVOLVED SET_ASSET with `recover_critical:true` and a cause records the recovery. The server checks eligibility, time and the presence of a reason. The model judges the reason. Time alone never clears the wound.

## Verification

Run the extension tests for map-clash-lib and map-enroute-lib and the Jest map-transit suite. These cover mixed forces, the lethal boundary, road survival, a corrected site defeat, escape, reload and recovery. Run `node scripts/test-transit-prompt.js --suite champions --dry-run` for the nine opening prompts. The dry run deliberately stops dispatch before inference. For an opted-in live run omit the dry-run flag. Inspect decisions, leadership, pursuit, shelter and later setbacks independently of operation acceptance. Advance destination maps as well as origins when evaluating [cross-map consequences](map-evolution-transit-plan.md).
