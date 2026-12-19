# Status durations and tracker-owned expiration

Design handoff for the next extension of [State Tracker PATCH](state-tracker-diff-plan.md). No runtime changes in this plan.

## Ownership

**The harness owns elapsed time. The State Tracker owns every mechanical consequence of a status.** This rule applies equally to Mage Armor, a curse with conditional penalties and an unfamiliar homebrew transformation.

| Event | Harness | State Tracker |
| --- | --- | --- |
| Effect begins | Validate and commit edits | Add the effect and specify all stat changes |
| Time passes | Decrement recognizable remaining durations once | Leave those durations alone |
| Duration reaches zero | Mark the effect for resolution in working context | Remove it and resolve all consequences in the same turn |
| Early dispel, refresh, replacement or stacking | Apply the requested edits once | Decide which effects remain and what changes |
| Unrecognized or ambiguous timer | Leave text intact and report uncertainty | Resolve explicit narrative events without guessing elapsed time |

Never infer stat changes from a sign, a description such as `+3 AC`, or a disappearing status. Never recompute Total AC from Base AC. The server may execute an explicit signed change, but only the tracker decides its amount. There is no list of automatically managed stats and no exception for simple buffs.

## First acceptance scenario

Start with Ignis at Total AC 15 and the following memo lines.

```text
Status: (+) Mage Armor (+3 AC, 8h 0m)
Current Time: 04:20 PM, Day 1
```

At 04:22 PM the tracker need only return the usual TIME block, preserving Last Rest. The harness changes only `8h 0m` to `7h 58m`. Total AC stays 15. No CHARACTER rewrite, status command or extra model call.

At 12:20 AM on Day 2, the harness adds this **temporary instruction** to the tracker input, alongside the exact prior sheet.

```text
EXPIRING THIS TURN
PLAYER | Ignis | (+) Mage Armor (+3 AC, 7h 58m)
```

The tracker removes Mage Armor and specifies the change from 15 to 12 if nothing else changed. The harness never subtracts another three. If another effect still supplies protection, the tracker decides the correct net change. If the effect had no numerical consequence, removal alone is sufficient.

The expiration list exists only in this request. Keep the old row available for exact matching. Never write an EXPIRED placeholder to the live memo or create a separate status database.

## Turn sequence

1. **Bind the input.** Use the exact persisted tracker memo, expected revision, chat UUID and committed narration variant belonging to this job. Read the prior TIME block and the final narrator footer for that variant only. Exclude quoted history, examples and earlier turns.
2. **Verify the clock before generation.** Prove the footer provides one trustworthy current time before relying on it. Reuse the campaign clock and calendar parsers. Require a consistent day or date, handle midnight and both clock formats, and reject ambiguous or backward jumps. Never use wall time, Last Rest or a guessed casting timestamp. Equal timestamps mean zero elapsed time.
3. **Plan edits in memory.** Scan existing CHARACTER and active PARTY sheets only. Identify a unique owner, Status row and effect. For each recognized duration calculate remaining minutes. Keep exact source spans for surviving timers. Put effects reaching or crossing zero on the expiration list once. Do not write anything yet.
4. **Compose one tracker request.** Keep the prior memo unchanged. Supply the verified target time, the expiration list if nonempty, and the short rule below. Require the normal TIME update when time changes. The model can also report new effects, dispels, refreshes or other changes from the narration.
5. **Reconcile against the candidate.** Verify that the returned clock agrees with the planned time. Match each prior effect again after structural edits. Splice only untouched surviving timers. Never age a new or explicitly refreshed effect by time preceding its application. An unchanged prior duration echoed in a complete sheet still needs one decrement. A different duration without a justified replacement must not receive a second decrement.
6. **Commit once.** Validate expiration resolutions and dependent stat edits together before writing TIME, memo, delta and related operations through the existing tracker job completion path. Compute the delta from the final text. Recheck all expected spans and the original revision. No intermediate save, separate scheduler or follow-up narrator message.

### If the clock is unavailable before generation

Do not assume the narrator footer is always parseable. If only the returned TIME block supplies a reliable new time, compute the same plan after generation. Apply surviving timer changes directly. If expirations were not resolved, make at most one focused tracker repair request with the original sheet, candidate and unresolved effects before committing. Use that same single repair budget for a contradictory clock or missed resolution. Never ask the model to replay the turn.

If the time is still ambiguous or a required resolution fails, preserve the prior clock and sheet together, surface a reviewable tracker failure and retain retry capability. Do not advance TIME past a known unresolved expiration. For a campaign with no usable prior clock, establish a baseline without retroactive aging. Leave unsupported free-form timers editable and report skipped edits without blocking unrelated saves.

## Status text and matching

```text
Status: (+) Mage Armor (+3 AC, 7h 58m), (-) Poisoned (Disadvantage on attacks, 30m)
```

- Split effects only at top-level commas outside balanced parentheses. Treat descriptions as opaque text. Preserve signs, punctuation, whitespace, line endings, annotations and neighboring effects.
- Initially recognize only a complete terminal duration such as `8h 0m`, `2h` or `30m`. Use bounded nonnegative integer arithmetic. Never match dice, ranges, recurring rates or incidental time references inside descriptions.
- Skip and report duplicate owners, duplicate effect names, ambiguous boundaries and malformed timers. Never use the first matching name. Do not require canonical syntax for manual saves.
- Keep turn and round counters, event anchors such as `until Long Rest`, benched members and combat slices out of the first release. Their triggers differ from elapsed campaign minutes. The tracker still owns all stat changes in those paths.

## Proposed tracker instruction

> The framework counts down timed effects. Do not decrement their durations. You apply and reverse all mechanical consequences of statuses. Resolve every effect listed as expiring this turn. Remove it unless the narrative explicitly renews or replaces it. Account for other active effects and equipment. Do not reapply a bonus on refresh. Preserve unrelated fields.

Replace conflicting countdown directives in both tracker templates and stock module prompts for eligible turns. Check saved prompt overrides. Do not instruct the model to decide which stat changes the framework will handle.

## Implementation order

1. **Prove the clock and text editor.** Trace `src/multihog/state-tracker-executor.js`, the narrator footer extraction used by `src/multihog/map-updater-executor.js`, and `extractCurrentTimeStr` / `parseInWorldTime` in the extension's `memo-processor.js`. Test the pure planner before enabling writes.
2. **Ship countdown with complete-section resolution first.** On eligible automatic noncombat turns use the existing complete affected sheet for application, refresh, dispel and expiration. Ordinary elapsed time alone should never require a sheet rewrite. Verify the same behavior with PATCH enabled and disabled. Respect the queued turn's settings. Keep Long Rest on its complete-section path and reconcile elapsed time once.
3. **Add grouped status patches.** Extend `public/scripts/multihog/module-prompt.js` and `src/multihog/tracker-stat-diff.js` with Status ADD, REMOVE and REPLACE targeting one effect within a row. Handle Healthy when the first effect appears or the last disappears. Support explicit tracker-requested Combat DIFF for Total AC as the first stat target. Use full sections for unsupported or complex changes.
4. **Make dependent edits atomic.** The current PATCH path allows independent successes. A status operation and its associated stat edits must succeed together. Until grouping is implemented and tested, keep them in a complete sheet. A failed stat edit must never leave the status removed. A failed removal must never leave the stat reversed. Multiple simultaneous effects may require one net adjustment.
5. **Expand only after live verification.** Evaluate combat rounds separately using authoritative round boundaries, never message counts. Manual edits, historical audits and retries must never count the same interval again.

### Proposed PATCH example for phase 3

These two commands form one resolution. The group field and categories below are proposed protocol extensions.

```text
[PATCH]
Action: REMOVE
Group ID: 1
Scope: PLAYER
Entity: Ignis
Category: Status
Old: (+) Mage Armor (+3 AC, 7h 58m)
[/PATCH]

[PATCH]
Action: DIFF
Group ID: 1
Scope: PLAYER
Entity: Ignis
Category: Combat
Item: Total AC
Change: -3
[/PATCH]
```

The group ID is local to one response. It conveys no write authority. On application the tracker supplies ADD and the corresponding positive adjustment. On refresh it normally supplies REPLACE alone.

## Acceptance gates

- Verify exact text after two minutes, zero elapsed time, midnight, a date change, an exact expiry and a jump past multiple expirations. Include CRLF, unusual names, nested parentheses and two owners with the same effect.
- Exercise initial application, refresh with the same duration, early dispel, overlapping bonuses, an equipment change, a purely descriptive effect and a transformation. Verify exactly one model-directed stat adjustment where applicable.
- Simulate missing, contradictory and malformed footers, a missed expiry, failed repair, rejected grouped edit, disabled PATCH, manual correction during generation, revision conflict, chat switch, lost acknowledgement and job retry. Read back SQLite and verify no partial or duplicate changes.
- Run extension `npm test`, the tracker Jest suites, ESLint on changed JavaScript and `git diff --check`. Restart the server for live testing. Compare tracker output tokens and model calls on a long sequence of TIME-only turns and inspect the expiration turn separately.
