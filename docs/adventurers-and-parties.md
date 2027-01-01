# Adventurers and parties in a persistent world

Design proposal for [world simulation and scenario authoring](world-simulation-and-scenario-authoring.md). The entity kinds, membership operations and recruitment scheduler below are proposed features.

For implementation order and verification, follow the [staged Map Evolution plan](map-evolution-entity-xp-spec.md#9-staged-delivery-and-dynos). It extends the anonymous GROUP below with stable individual identities behind the collective presentation. Group continuity can ship independently of adventurer roles or recruitment scheduling.

## Why adventurers belong in the world

A player hears that the Ashen Company has gone after the same reliquary. By the time the player reaches the abbey, the company might have cleared the entrance, lost its cleric or fled with the prize. The author can inspect the expedition history. The player learns what happened through witnesses, tracks and encounters.

This should work even if nobody has created a player character. Someone watching the world could later take control of a survivor and inherit that adventurer’s possessions, relationships and limited knowledge.

## Three representations

| Kind | Identity | How Evolution uses it |
| --- | --- | --- |
| GROUP | One asset with an anonymous headcount | Move a patrol or resolve losses when individual identities do not matter. |
| ADVENTURER | One persistent individual | Pursue opportunities, seek companions, prepare expeditions and respond to danger. |
| PARTY | A persistent association with individually identified members | Move and plan together while retaining individual consequences. |

Make ADVENTURER available to ordinary Evolution. Scenario authors decide whether adventurers belong in a setting and who can create them. The kind supplies behavioral context. A detail such as “Edric owes a gambling debt” gives the model a reason to favor a risky job without prescribing a decision.

## Move together, keep individual histories

The Ashen Company has a party ID, a location at the Old Abbey and a shared objective. Its members are Edric the highwayman, Helena the cleric, Oswald the man-at-arms and Mira the occultist. Each keeps their original ID.

- **Form and join** link co-located individuals to the party. Each individual belongs to at most one active party.
- **Travel** gives the members the party’s effective location and transit status. A member cannot simultaneously act at the departure site. Reuse existing carrier and transit logic where it fits.
- **Leave and disband** release members at the actual location. Retain the former membership in history.
- **Split and merge** move membership links in one server transaction. Record which parties continued, formed or ended. Reject duplicate membership, stale revisions and impossible locations.
- **Casualties** affect named members. If Helena dies, preserve her history and record what happened to her belongings. The other three continue without a cleric.

Show Evolution the party and a compact roster. Expand individual records when decisions require them. Derive headcount from membership. Never count the party itself as another adventurer or automatically share every member’s private knowledge.

## Author control can change during play

Campaign and skirmish describe degrees of author control. A scripted Hamlet can border a wilderness where Evolution creates rival expeditions freely. Authors can add instructions or tools mid-campaign. Record when changes take effect and preserve earlier history.

Build a library of independently configurable map tools as scenarios demonstrate a need. Use server rules for guarantees and instructions for interpretation. Give Evolution the active rules and committed events so it can respond without repeating them.

### Example stagecoach

Every seven days, offer up to four recruits at the Hamlet. Allow eight waiting recruits locally and 24 living, eligible adventurers across the campaign. At each due time, admit the smallest of the batch size and the two remaining capacities, with a floor of zero.

With 22 eligible adventurers and seven waiting, one recruit arrives. At either cap the batch is skipped. Advance the schedule even when full. Vacancies wait for the next arrival. Never bank missed recruits.

Count distinct individual IDs, including party members and travellers. Let the scenario define whether dismissed, missing or retired adventurers qualify. Check capacity and record arrivals once per scheduled period in the same transaction. The clock can supply recruits without farms, food ledgers or a successful model call.

Suggested Evolution instructions for this scenario

> The stagecoach brings recruits automatically. Use the arrivals recorded for this period. Let recruits meet, compete for work and organize expeditions. Leave recruitment and arrival timing to the stagecoach.

If the cap must hold across the world, enforce it on every creation path covered by that rule. A limit on one spawner alone cannot guarantee a global ceiling.

## Who decides

Evolution controls ordinary adventurers by default. Later, a dedicated agent or a human could take over the same individual. Assign one decision maker at a time. Give it only the knowledge available to that character. The server validates and commits actions, including conflicts over the same bounty or supplies.

## First checks in the simulation cockpit

1. Form the company, cross a site boundary, split and rejoin. Verify four unique individuals throughout, including in transit.
2. Lose Helena, replay the tick and inspect both histories. Verify one death and one vacancy.
3. Hold the stagecoach at capacity for a month. Free one place and verify exactly one recruit at the next due time, including after a retry.
4. Run without a player, then enter play. Verify that the player can discover the expedition’s consequences without receiving its private history.
