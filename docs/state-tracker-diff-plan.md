# State Tracker PATCH contract and rollout

The opt-in spell-slot editor from `7a3e644d8` now accepts a shared PATCH envelope. The State Tracker identifies a confirmed event. The server locates the target in the saved plain-text memo, checks the proposed edit, and commits the resulting text through the existing revision-checked tracker writer. Players can keep editing arbitrary plain text. No sheet migration or parallel representation is required.

## Enable and scope

PATCH is enabled by default. To switch back to complete affected sections, clear **Use State Tracker PATCH updates** under **State Tracker & Modules**. The setting applies to newly queued turns and covers all supported actions, including removals. The old STAT_DIFF spell expenditure syntax is still accepted. Emit PATCH for new requests.

Only eligible automatic append/reply turns outside combat advertise commands. Manual updates, audits, Direct Prompt, combat slices and character setup retain their existing paths. A custom PATCH or STAT_DIFF tag disables commands to protect existing content. Long Rest uses complete affected sections. A changed Last Rest marker suppresses patches in the same response.

| Category | Scope | DIFF | ADD, REMOVE, REPLACE |
| --- | --- | --- | --- |
| Spells | PLAYER or PARTY | Negative slot expenditure at the level actually spent | Use complete sections for selection or learning |
| Abilities | PLAYER or PARTY | Signed change to final current/max per cadence | One named ability row |
| Inventory | PLAYER | Signed change to an explicit xN stack, minimum x1 | One unequipped item or entire stack within Gear or Other Items |

Use ordinary affected-section rewrites for equipment changes, adding a new sheet or missing group, character progression, renamed entries and changes that must succeed together. Leave XP, relationships, time, quests, combat and bench operations under their existing owners.

## Examples

These are independent responses. Use the exact name from the HP header without its class suffix. PLAYER checks CHARACTER before touching a standalone module. PARTY checks only that active member's rows. Scope and name select a location within the current memo revision.

```text
[PATCH]
Action: DIFF
Scope: PLAYER
Entity: Ignis
Category: Spells
Item: Level 1 Slot
Change: -1
[/PATCH]
```

For Bardic Inspiration use Category: Abilities, Item: Bardic Inspiration and Change: -1. Only the numerator changes. A depleted resource remains at 0/max. Use one combined signed integer per target and never spend a cantrip.

```text
[PATCH]
Action: ADD
Scope: PLAYER
Entity: Ignis
Category: Inventory
Group: Other Items
Entry: - 🧪 [Uncommon] Healing Potion x3 (Restores 2d4+2 HP) (~50 GP)
[/PATCH]
```

For a stack already present, use DIFF with the same Group, Item: Healing Potion and Change: +3. Do not include rarity, count, stats or worth in Item. For the last unit use REMOVE with the exact current row.

```text
[PATCH]
Action: REMOVE
Scope: PLAYER
Entity: Ignis
Category: Inventory
Group: Other Items
Old: - 🧪 [Uncommon] Healing Potion x1 (Restores 2d4+2 HP) (~50 GP)
[/PATCH]
```

```text
[PATCH]
Action: REPLACE
Scope: PARTY
Entity: Lyra
Category: Abilities
Old: Bardic Inspiration (Grant 1d6 inspiration; 2/3 per long rest)
New: Bardic Inspiration (Grant 1d8 inspiration; 2/3 per long rest)
[/PATCH]
```

Omit the member's Abilities: prefix in Old, New and Entry. The editor supplies it. REPLACE requires the same name and replaces the whole entry, so keep unaffected mechanics verbatim. REMOVE and REPLACE compare the complete old entry excluding outer whitespace. For new inventory entries use the stock bullet, symbol, rarity, item name and worth. Avoid embedded tags, nested parentheses and ambiguous counters.

## Failure and retry rules

- Use standalone paired blocks in the shown order, outside section bodies. At most 16 commands per response, 512 characters per entry field and 160 per other field. Unknown actions, malformed fields, duplicate targets and mixing commands with NO_CHANGES_DETECTED reject the response before writing.
- An exact `NO_CHANGES_DETECTED` response is a quiet successful no-op through both browser memo processing and server coordinator merging. Blank, malformed and other untagged output still produces the no-TAG warning; the sentinel must not be erased before parsing or used to suppress unrelated warnings.
- Resolve against the persisted original, the displayed memo and the merged candidate. Verify original spans, then apply edits right to left. Preserve unrelated bytes on patch-only turns. A normal section may accompany a patch if it leaves the target unchanged. A conflicting rewrite is withheld along with affected patches.
- Missing, stale, ambiguous, disabled or out-of-range edits produce tracker notices. Independent valid edits can still apply. Review skipped changes manually. Never retry by silently rewriting the sheet.
- Use the existing sealed tracker input, source message and variant checks, job lease and expected revision. Reuse job completion receipts on replay. A stale revision must fail closed. Never refresh the revision and replay arithmetic.

## Verification and next steps

The shared parser, resolvers and merge live in `src/multihog/tracker-stat-diff.js`. Prompt assembly is in `public/scripts/multihog/module-prompt.js`. The executor in `src/multihog/state-tracker-executor.js` owns eligibility and commit. Run the two Jest suites from `tests` with `npm run test:unit -- --runInBand tracker-stat-diff.test.js generation-state-tracker.test.js`, then run extension `npm test` and ESLint on changed JS.

Before enabling by default, compare actual model responses, skipped edits, prompt cost and output tokens against full sections on identical turns. Test manual correction, lost acknowledgement, chat switch and custom field collisions. Evaluate HP and hit dice only once temporary HP, mitigation and defeat handling have explicit owners. Keep spell preparation separate as described in [the spell preparation plan](spell-preparation-plan.md).
