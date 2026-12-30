# Spatial navigation evidence

- Reasoning effort server default
- Agent reasoning effort overrides {}
- Server default reasoning effort high
- Prompt RNG seeding SHA-256/LCG per <seed>:<turn-index>
- Prompt clock epoch 2026-01-01T08:00:00.000Z
- Deterministic contract cases passing 0/0
- Canonical punctuation controls passing 0/0
- Deterministic false accepts 0/0
- Deterministic false rejects or unnecessary repairs 0/0
- Natural turns recorded 11
- Raw canonical footer accuracy 7/11
- Raw intended occupancy accuracy 9/11
- Raw room omissions 0/11
- Raw gateway omissions 0/11
- Final canonical footer accuracy 7/11
- Final intended occupancy accuracy 7/11
- Final occupancy on planned actions 6/8
- Reassessment turns after a deviation 3
- Previous map context delivered 11/11
- Movement outcomes requiring prose review 4
- Permitted adjudicated stays 4
- Permitted adjudicated retreats 0
- Legitimate defeats 0
- Stalled-in-play campaigns 1/2
- Approach prose preserved exactly once 2/2
- Reload checks passed 1/1
- Committed occupancy agrees with final footer 11/11
- Shadow reconciliation calls 11
- Reconciliation agree-mapped turns 9/11
- Reconciliation conflict-hold turns 2
- Reconciliation shadow-abstain turns 0
- Reconciliation shadow-invalid turns 0
- Reconciliation adjudicator calls 2
- Reconciliation adjudicated recoveries 2/2
- Server active placement matches intended occupancy 7/11
- Committed footer and server active placement agree 11/11
- Committed footer and successful travel result agree 0/0
- Stationary drift 0/3
- Turns with unexpected additional maps 0/11
- New-site turns with a map matching the requested name 0/0
- Actual map-document modifications 5 across 2 turns
- Book-revision-only map rows 10
- Hosted-map identity changes 0
- Lorebook content snapshot coverage 11/11 turns
- Lorebook content additions 6
- Lorebook content modifications 9
- Lorebook content removals 0
- Agent scheduled-retry events 1
- Injected turns recorded 0
- Correction request contract checks 2/2 turns
- Live provider latency in milliseconds (mean 8206.1, p95 19544, n=76)
- Live provider completion tokens (mean 1482.3, p95 3890, n=76)
- Reported reasoning tokens (mean 1014.7, p95 3189, n=76)
- Live correction request input tokens (mean 2300.0, p95 2312, n=2)
- Live correction request reference text tokens (mean 2257.5, p95 2268, n=2)
- Live correction latency in milliseconds (mean 1667.5, p95 1823, n=2)
- Finished scripted runs without a measured failure 1/2
- Full Cathedral route matched scripted occupancy 0/0
- Runs started without an end record 0

Matching the scripted route does not establish that the party resolved the dungeon or that its consequences persisted.

Movement scores compare to the intended destination. Read prose and permitted destinations before judging an adjudicated stop.
Each campaign shares one history. Turn counts are descriptive and cannot establish independent reliability.

## Natural correction

- First-shot intended occupancy 0/2
- Second-shot intended occupancy 0/0
- Exhaustion 0/2
- Committed incorrect occupancy 2/2

## Fault-injected correction

- First-shot intended occupancy 0/0
- Second-shot intended occupancy 0/0
- Exhaustion 0/0
- Committed incorrect occupancy 0/0

## Depth

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 3 | 11 | 9/11 | 7/11 |

## Segments

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 7 | 11 | 9/11 | 7/11 |

## Footer characters

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 137 | 4 | 4/4 | 4/4 |
| 139 | 2 | 1/2 | 1/2 |
| 148 | 5 | 4/5 | 2/5 |

## Footer reference tokens

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 45 | 6 | 5/6 | 5/6 |
| 47 | 5 | 4/5 | 2/5 |

## Action

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| stationary | 3 | 3/3 | 3/3 |
| combat | 6 | 4/6 | 2/6 |
| movement | 2 | 2/2 | 2/2 |

## History

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| normal | 11 | 9/11 | 7/11 |

## Settings

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| sparse | 7 | 6/7 | 6/7 |
| explicit | 4 | 3/4 | 1/4 |

## Provider purposes

| Purpose | Profile ID | Configured effort | Wire effort | Calls | Tool rounds | Errors | Usage | Mean ms (n) | Completion sum (n) | Reasoning sum (n) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| narrator | 97fd9f00-8d32-471e-bd02-c2ef432efd52 | unrecorded | default | 10 | 3 | 0 | 10/10 | 13717 (10) | 21746 (10) | 14661 (10) |
| narrator:spatial | 97fd9f00-8d32-471e-bd02-c2ef432efd52 | unrecorded | default | 7 | 0 | 0 | 7/7 | 1817 (7) | 1943 (7) | 1039 (7) |
| state-tracker | 97fd9f00-8d32-471e-bd02-c2ef432efd52 | unrecorded | default | 7 | 0 | 0 | 7/7 | 8878 (7) | 14353 (7) | 7161 (7) |
| map-updater:classify | 97fd9f00-8d32-471e-bd02-c2ef432efd52 | unrecorded | default | 7 | 0 | 0 | 7/7 | 3049 (7) | 2617 (7) | 1446 (7) |
| map-updater | 97fd9f00-8d32-471e-bd02-c2ef432efd52 | unrecorded | default | 12 | 0 | 0 | 12/12 | 14847 (12) | 35866 (12) | 28475 (12) |
| lorebook-agent | 97fd9f00-8d32-471e-bd02-c2ef432efd52 | unrecorded | default | 3 | 3 | 0 | 3/3 | 6451 (3) | 3291 (3) | 1645 (3) |
| combat-initializer | 97fd9f00-8d32-471e-bd02-c2ef432efd52 | unrecorded | default | 4 | 0 | 0 | 4/4 | 9909 (4) | 7958 (4) | 5151 (4) |
| narrator | 34bacba2-c39e-4da8-8010-ab7c134baca5 | unrecorded | default | 4 | 0 | 0 | 4/4 | 7801 (4) | 4199 (4) | 1477 (4) |
| narrator:spatial | 34bacba2-c39e-4da8-8010-ab7c134baca5 | unrecorded | default | 4 | 0 | 0 | 4/4 | 1780 (4) | 1112 (4) | 590 (4) |
| state-tracker | 34bacba2-c39e-4da8-8010-ab7c134baca5 | unrecorded | default | 4 | 0 | 0 | 4/4 | 2766 (4) | 1088 (4) | 996 (4) |
| map-updater:classify | 34bacba2-c39e-4da8-8010-ab7c134baca5 | unrecorded | default | 4 | 0 | 0 | 4/4 | 3220 (4) | 1748 (4) | 1004 (4) |
| map-updater | 34bacba2-c39e-4da8-8010-ab7c134baca5 | unrecorded | default | 4 | 0 | 0 | 4/4 | 14460 (4) | 11900 (4) | 10909 (4) |
| lorebook-agent | 34bacba2-c39e-4da8-8010-ab7c134baca5 | unrecorded | default | 4 | 4 | 0 | 4/4 | 7424 (4) | 4265 (4) | 2280 (4) |
| narrator:spatial-reconcile | 34bacba2-c39e-4da8-8010-ab7c134baca5 | unrecorded | default | 2 | 0 | 0 | 2/2 | 1668 (2) | 565 (2) | 280 (2) |

## Agent provider passes

Pass rows group calls by run/job/turn, purpose, site root, and pass mode. No rejection/error is contract evidence, not semantic quality.
Tool rounds are normal protocol calls, not retries. Correction requests and tool errors mark rejected output.

| Purpose | Mode | Passes | No rejection/error | Recovered | Exhausted | Unlinked | Correction requests | Tool rounds | Tool errors | Calls |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| narrator | default | 11 | 11 | 0 | 0 | 0 | 0 | 3 | 0 | 14 |
| narrator:spatial | default | 11 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 11 |
| state-tracker | default | 11 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 11 |
| map-updater:classify | default | 11 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 11 |
| map-updater | building-intent | 11 | 6 | 0 | 5 | 0 | 5 | 0 | 0 | 16 |
| lorebook-agent | ordinary | 6 | 5 | 1 | 0 | 0 | 1 | 7 | 0 | 7 |
| combat-initializer | default | 2 | 1 | 1 | 0 | 0 | 1 | 0 | 0 | 4 |
| narrator:spatial-reconcile | default | 2 | 0 | 2 | 0 | 0 | 2 | 0 | 0 | 2 |

## Job outcomes

Provider-backed requires a linked live provider call; skipped or queued jobs are not execution coverage. Job attempts count scheduled retries, not in-pass model corrections.

| Kind | Jobs | Provider-backed | Skipped | No provider evidence | Scheduled retries | Retry recovered | Retry exhausted | Failed | Changed | ok:true changed:false | ok:false changed:false |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| narrator | 11 | 8 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pre-prompt-context | 11 | 0 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| prompt-snapshot | 11 | 0 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| map-and-relationships | 11 | 0 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| state-tracker | 11 | 8 | 0 | 3 | 0 | 0 | 0 | 0 | 11 | 0 | 0 |
| lorebook-agent | 11 | 4 | 5 | 2 | 1 | 1 | 0 | 0 | 6 | 0 | 0 |
| world-progression-recheck | 11 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| map-updater | 11 | 8 | 0 | 3 | 0 | 0 | 0 | 5 | 5 | 1 | 5 |
| combat-rng | 11 | 0 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| world-progression | 11 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| lorebook-cleanup | 11 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| map-evolution | 11 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| keyword-activation | 11 | 0 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

## Campaign continuity

| Scenario | Run | Completed/planned | Longest streak | First failure |
| --- | ---: | ---: | ---: | ---: |
| cathedral-sanctum-reload | 1 | 6/6 | 6 | — |
| cathedral-sanctum-reload | 2 | 2/6 | 1 | stalled |

## Reproduction

