# Stage 2 — Lorebook Agent updates to permanent location fields

**Implemented on `feature/granular-map-editor`** after the [Stage 1 travel port](visual-travel.md). The [Stage 3 world architecture](living-world-library.md) will reuse these permanent fields.

## What should survive a fire?

The Lantern Inn burns down. Its local map shows a roofless shell. The permanent Overview still describes a bustling taproom. A future visitor, or a new adventure using the exported town, should find the ruin.

| Record | After the fire |
| --- | --- |
| Permanent Overview | “The Lantern Inn is a roofless stone shell beside the east gate. Its vaulted cellar remains intact.” |
| Campaign chronicle | The dated account of the fire, the protagonist's involvement and the rescue |
| Local map | The actual rooms, damage, occupants, inventory and surviving connections maintained by the map systems |

Only assert details supported by the committed outcome. Preserve the inn's identity. If the inn is rebuilt, the Overview can change again.

## Decision rule for the Lorebook Agent

Ask whether the existing permanent description would materially mislead someone encountering the place in its current form. Let the model judge significance and scope. A destroyed bridge, a flooded district or a fortress converted into a monastery can qualify. A brief closure, passing patrol, rumor, planned demolition or failed attempt normally leaves the Overview alone.

Consider each affected T1–T3 location separately. Losing one building may invalidate the building's description while leaving the town and territory descriptions accurate. Retain unaffected facts, author detail and established secrets. Keep dates, player exploits and causal storytelling in the campaign chronicle. A dated line alone never authorizes a change.

## Shipped behavior

- T1 Territory, T2 Site and T3 Locality all support edits to an existing structured `Overview`. Campaigns can store arbitrary additional fields, which are outside this operation's permissions. NPC and PC field tools keep their existing permissions. Append, rewrite and consolidation retain their chronicle contracts.
- [The executor](../src/multihog/lorebook-agent-executor.js) offers `commit.location_fields` on narrative passes with evidence. Read the scoped location with `read_entry` before proposing an edit. Each item takes the exact compact ID, field `Overview`, replacement prose and a reason tied to the outcome. The [shared prompt](../public/scripts/multihog/location-overview-prompt.js) appears in the Prompt Library.
- [Generation job completion](../src/multihog/repository.js) durably queues one Lorebook Agent review alongside a successful Map Evolution write with material map differences. The job starts after the source commit. It receives the changed map owners, related locations and ancestry, their latest Overviews and chronicles, and bounded differences from the committed map. It can run without narration or a player character. Quiet ticks with no map changes produce no review.
- [Overview validation](../src/multihog/location-overview.js) and the existing scoped field writer enforce scope, identity, tier, text boundaries and the inspected entry, book and scope revisions. Identical proposals coalesce. A conflicting proposal fails the whole write. The writer patches only the existing field and preserves its casing and position. Review cannot change the map, hierarchy, other fields or player discovery.
- The bounded lore change set retains the before and after fields with the reason and source job. Manual Evolution undo and redo also carry the affected Overview. A failed review is visible in the generation run and leaves the map commit intact. The job retries with current lore. A changed source map requires inspection of the current outcome before applying any stale evidence.

## Acceptance

- Test a confirmed fire, partial damage, an unconfirmed rumor, a transient event and later rebuilding. Verify exact preservation outside the intended field, including the dated account.
- Cover parent restraint, duplicate delivery, wrong scope, stale revision, manual edits and protected-field injection. Confirm existing rewrite and consolidation protections still hold.
- Exercise the production prompt and writer with disposable SQLite state. Reload the location and verify the next agent context uses the updated Overview. Repeat with an autonomous change and no player character.
- Add offline coverage alongside `tests/lorebook-agent-prompt.test.js` and `tests/lorebook-agent-context.test.js`. Run applicable automated suites and lint before handoff.

## Verification

Run `node scripts/test-spatial-prompt.js --dry-run --case overview_lantern_inn` to print the production prompt and tool schema. Run `node scripts/test-spatial-prompt.js --case overview_lantern_inn --runs 2` for repeated live reviews over the same committed Map Evolution sequence. The case uses disposable SQLite state and reports the exact Overview before and after each tick, first-shot acceptance, rejected actions and observable preservation. Quiet ticks have zero model attempts.

Run `npm --prefix tests run test:unit -- --runTestsByPath lorebook-agent-prompt.test.js lorebook-agent-context.test.js generation-modeled-agents.test.js manual-evolution.test.js lorebook-mutation-policy.test.js lorebook-cleanup.test.js` for the offline executor, writer, and prompt checks.

## Follow-up

The [Stage 3 world export](living-world-library.md) is separate. Its export contract calls for copying committed permanent fields verbatim.
