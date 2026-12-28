# Stage 2 — Lorebook Agent updates to permanent location fields

**Branch** — Develop on `feature/granular-map-editor` after the [Stage 1 travel port](visual-travel.md). The [Stage 3 world architecture](living-world-library.md) will reuse these permanent fields.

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

## Implementation

1. Trace the existing record, append and core paths in `src/multihog/lorebook-agent-{prompt,executor}.js` and `lorebook-core-updates.js`. Inventory the permanent fields actually supported for each LOC tier. Start with `Overview`. Document any other location fields before allowing edits. Leave NPC and PC permissions unchanged.
2. Provide the agent with the scoped location ID, current permanent text, relevant established facts and committed changes. For autonomous Map Evolution, pass the affected locations and concrete outcomes to the same decision path after commit, even without a chat message or Narrator turn. Reuse existing scheduling and deduplicate by source event and target. Avoid a full-world review on every tick.
3. Give the agent an explicit, optional field edit with target, field, proposed text and reason tied to the source outcome. Bind it server-side to the revision read. Keep append, rewrite and consolidation unable to change permanent fields. Update the tool schema, instructions and Prompt Library together.
4. Validate scope, identity, tier, field, revision and text boundaries on the server. Reject unknown or ambiguous targets, conflicting duplicate edits and embedded map or section delimiters. Preserve other fields, chronicle, hierarchy, links, map JSON and unknown metadata. Use the existing component writer. Never let a late response overwrite an author's newer edit.
5. Record the before/after text and cause in bounded author history. Keep it separate from player knowledge. If review fails, preserve the committed map change, surface the outstanding review and retry against fresh state. Do not have the lore writer repair geometry or invent a resolution to conflicting evidence.

## Acceptance

- Test a confirmed fire, partial damage, an unconfirmed rumor, a transient event and later rebuilding. Verify exact preservation outside the intended field, including the dated account.
- Cover parent restraint, duplicate delivery, wrong scope, stale revision, manual edits and protected-field injection. Confirm existing rewrite and consolidation protections still hold.
- Exercise the production prompt and writer with disposable SQLite state. Reload the location and verify the next agent context uses the updated Overview. Repeat with an autonomous change and no player character.
- Add offline coverage alongside `tests/lorebook-agent-prompt.test.js` and `tests/lorebook-agent-context.test.js`. Run applicable automated suites and lint before handoff.

## Required handoff to a new chat

After implementation and offline checks, stop and explicitly prompt the user to open a **new Codex chat** for the Stage 2 simulation dyno. Do not run the dyno in the implementation chat. Give the user the branch, revision, scenario names, test results and this plan. Suggested handoff message follows.

> Please open a new Codex chat and ask it to run the Stage 2 Lorebook Agent dyno on `feature/granular-map-editor` using `docs/lorebook-permanent-location-updates.md`. Check both significant transformations and cases where permanent lore should stay untouched.

In that new chat, use the production simulation path and disposable databases. Capture a baseline before tuning. Repeat comparable cases with the same model and settings. Pair a burned-down inn with a contained kitchen fire, an unverified report and a canceled demolition. Carry the ruin through later quiet ticks and rebuilding. Inspect the exact permanent text, unchanged surrounding fields, dated history and next agent context at each step.

Report unjustified edits and missed changes separately from tool acceptance, first-shot outcomes and retry recovery. A perfectly valid write can still be the wrong decision. If inference is unavailable, record dry-run and offline results and leave judgment verification pending.

The [world export](living-world-library.md) copies committed permanent fields verbatim. It never runs a second summarizer over campaign history.
