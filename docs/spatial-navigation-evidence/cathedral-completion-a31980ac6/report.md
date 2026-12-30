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
- Natural turns recorded 41
- Raw canonical footer accuracy 34/41
- Raw intended occupancy accuracy 34/41
- Raw room omissions 0/29
- Raw gateway omissions 0/29
- Final canonical footer accuracy 36/41
- Final intended occupancy accuracy 36/41
- Final occupancy on planned actions 35/38
- Reassessment turns after a deviation 3
- Previous map context delivered 41/41
- Movement outcomes requiring prose review 4
- Permitted adjudicated stays 4
- Permitted adjudicated retreats 0
- Legitimate defeats 1
- Stalled-in-play campaigns 1/2
- Approach prose preserved exactly once 2/2
- Reload checks passed 0/0
- Committed occupancy agrees with final footer 41/41
- Shadow reconciliation calls 41
- Reconciliation agree-mapped turns 39/41
- Reconciliation conflict-hold turns 2
- Reconciliation shadow-abstain turns 0
- Reconciliation shadow-invalid turns 0
- Reconciliation adjudicator calls 2
- Reconciliation adjudicated recoveries 2/2
- Server active placement matches intended occupancy 36/41
- Committed footer and server active placement agree 41/41
- Committed footer and successful travel result agree 0/0
- Stationary drift 0/22
- Turns with unexpected additional maps 0/41
- New-site turns with a map matching the requested name 0/0
- Actual map-document modifications 33 across 18 turns
- Book-revision-only map rows 60
- Hosted-map identity changes 0
- Lorebook content snapshot coverage 41/41 turns
- Lorebook content additions 18
- Lorebook content modifications 31
- Lorebook content removals 0
- Agent scheduled-retry events 5
- Injected turns recorded 0
- Correction request contract checks 2/2 turns
- Live provider latency in milliseconds (mean 5331.0, p95 12732, n=270)
- Live provider completion tokens (mean 772.1, p95 2178, n=270)
- Reported reasoning tokens (mean 504.2, p95 1640, n=270)
- Live correction request input tokens (mean 2435.5, p95 2584, n=2)
- Live correction request reference text tokens (mean 2389.5, p95 2529, n=2)
- Live correction latency in milliseconds (mean 1574.5, p95 1598, n=2)
- Finished scripted runs without a measured failure 0/2
- Full Cathedral route matched scripted occupancy 0/2
- Runs started without an end record 0

Matching the scripted route does not establish that the party resolved the dungeon or that its consequences persisted.

Movement scores compare to the intended destination. Read prose and permitted destinations before judging an adjudicated stop.
Each campaign shares one history. Turn counts are descriptive and cannot establish independent reliability.

## Natural correction

- First-shot intended occupancy 2/2
- Second-shot intended occupancy 0/0
- Exhaustion 0/2
- Committed incorrect occupancy 0/2

## Fault-injected correction

- First-shot intended occupancy 0/0
- Second-shot intended occupancy 0/0
- Exhaustion 0/0
- Committed incorrect occupancy 0/0

## Depth

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 1 | 12 | 12/12 | 12/12 |
| 2 | 22 | 20/22 | 21/22 |
| 3 | 7 | 2/7 | 3/7 |

## Segments

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 3 | 12 | 12/12 | 12/12 |
| 5 | 22 | 20/22 | 21/22 |
| 7 | 7 | 2/7 | 3/7 |

## Footer characters

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 35 | 4 | 4/4 | 4/4 |
| 39 | 8 | 8/8 | 8/8 |
| 88 | 3 | 2/3 | 2/3 |
| 89 | 10 | 10/10 | 10/10 |
| 94 | 7 | 7/7 | 7/7 |
| 95 | 2 | 1/2 | 2/2 |
| 137 | 3 | 0/3 | 0/3 |
| 138 | 1 | 1/1 | 1/1 |
| 143 | 3 | 1/3 | 2/3 |

## Footer reference tokens

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 13 | 12 | 12/12 | 12/12 |
| 27 | 3 | 2/3 | 2/3 |
| 29 | 10 | 10/10 | 10/10 |
| 30 | 9 | 8/9 | 9/9 |
| 45 | 3 | 0/3 | 0/3 |
| 46 | 4 | 2/4 | 3/4 |

## Action

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| stationary | 22 | 22/22 | 22/22 |
| movement | 12 | 9/12 | 10/12 |
| combat | 7 | 3/7 | 4/7 |

## History

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| normal | 41 | 34/41 | 36/41 |

## Settings

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| sparse | 26 | 20/26 | 22/26 |
| explicit | 15 | 14/15 | 14/15 |

## Provider purposes

| Purpose | Profile ID | Configured effort | Wire effort | Calls | Tool rounds | Errors | Usage | Mean ms (n) | Completion sum (n) | Reasoning sum (n) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| narrator | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 27 | 1 | 0 | 27/27 | 10404 (27) | 40203 (27) | 21601 (27) |
| narrator:spatial | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 26 | 0 | 0 | 26/26 | 1708 (26) | 6615 (26) | 3239 (26) |
| state-tracker | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 26 | 0 | 0 | 26/26 | 3454 (26) | 12091 (26) | 7849 (26) |
| map-updater:classify | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 26 | 0 | 0 | 26/26 | 3303 (26) | 10658 (26) | 7132 (26) |
| map-updater | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 30 | 0 | 0 | 30/30 | 5462 (30) | 26273 (30) | 22196 (30) |
| lorebook-agent | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 29 | 29 | 0 | 29/29 | 5525 (29) | 22208 (29) | 13262 (29) |
| map-evolution | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 7 | 3 | 0 | 7/7 | 10560 (7) | 10936 (7) | 8690 (7) |
| narrator:spatial-reconcile | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 2 | 0 | 0 | 2/2 | 1575 (2) | 499 (2) | 209 (2) |
| combat-initializer | 9bf2dd47-68af-4d1b-aa6c-f69a543b6479 | unrecorded | default | 1 | 0 | 0 | 1/1 | 8128 (1) | 1472 (1) | 844 (1) |
| narrator | 3ca33331-db85-4f10-86c9-359cd2aca6d9 | unrecorded | default | 16 | 1 | 0 | 16/16 | 11645 (16) | 27281 (16) | 16180 (16) |
| narrator:spatial | 3ca33331-db85-4f10-86c9-359cd2aca6d9 | unrecorded | default | 15 | 0 | 0 | 15/15 | 1678 (15) | 3648 (15) | 1755 (15) |
| state-tracker | 3ca33331-db85-4f10-86c9-359cd2aca6d9 | unrecorded | default | 15 | 0 | 0 | 15/15 | 2957 (15) | 4915 (15) | 3986 (15) |
| map-updater:classify | 3ca33331-db85-4f10-86c9-359cd2aca6d9 | unrecorded | default | 15 | 0 | 0 | 15/15 | 3156 (15) | 5934 (15) | 4097 (15) |
| map-updater | 3ca33331-db85-4f10-86c9-359cd2aca6d9 | unrecorded | default | 17 | 0 | 0 | 17/17 | 6108 (17) | 16833 (17) | 14085 (17) |
| lorebook-agent | 3ca33331-db85-4f10-86c9-359cd2aca6d9 | unrecorded | default | 16 | 16 | 0 | 16/16 | 6045 (16) | 14106 (16) | 7793 (16) |
| map-evolution | 3ca33331-db85-4f10-86c9-359cd2aca6d9 | unrecorded | default | 1 | 0 | 0 | 1/1 | 11973 (1) | 1820 (1) | 1447 (1) |
| combat-initializer | 3ca33331-db85-4f10-86c9-359cd2aca6d9 | unrecorded | default | 1 | 0 | 0 | 1/1 | 13368 (1) | 2973 (1) | 1766 (1) |

## Agent provider passes

Pass rows group calls by run/job/turn, purpose, site root, and pass mode. No rejection/error is contract evidence, not semantic quality.
Tool rounds are normal protocol calls, not retries. Correction requests and tool errors mark rejected output.

| Purpose | Mode | Passes | No rejection/error | Recovered | Exhausted | Unlinked | Correction requests | Tool rounds | Tool errors | Calls |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| narrator | default | 41 | 41 | 0 | 0 | 0 | 0 | 2 | 0 | 43 |
| narrator:spatial | default | 41 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 41 |
| state-tracker | default | 41 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 41 |
| map-updater:classify | default | 41 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 41 |
| map-updater | building-intent | 40 | 36 | 4 | 0 | 0 | 4 | 0 | 0 | 44 |
| lorebook-agent | ordinary | 35 | 30 | 5 | 0 | 0 | 5 | 41 | 0 | 41 |
| map-updater | exit | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 3 |
| map-evolution | site-exit | 3 | 3 | 0 | 0 | 0 | 0 | 1 | 0 | 4 |
| lorebook-agent | overview-review | 4 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 4 |
| map-evolution | site | 2 | 2 | 0 | 0 | 0 | 0 | 2 | 0 | 4 |
| narrator:spatial-reconcile | default | 2 | 0 | 2 | 0 | 0 | 2 | 0 | 0 | 2 |
| combat-initializer | default | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 2 |

## Job outcomes

Provider-backed requires a linked live provider call; skipped or queued jobs are not execution coverage. Job attempts count scheduled retries, not in-pass model corrections.

| Kind | Jobs | Provider-backed | Skipped | No provider evidence | Scheduled retries | Retry recovered | Retry exhausted | Failed | Changed | ok:true changed:false | ok:false changed:false |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| prompt-snapshot | 41 | 0 | 0 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pre-prompt-context | 41 | 0 | 0 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| narrator | 41 | 38 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| world-progression-recheck | 41 | 0 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| world-progression | 41 | 0 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| combat-rng | 41 | 0 | 0 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| lorebook-agent | 45 | 38 | 6 | 1 | 5 | 4 | 0 | 0 | 31 | 0 | 0 |
| map-updater | 41 | 38 | 0 | 3 | 0 | 0 | 0 | 0 | 30 | 11 | 0 |
| map-evolution | 41 | 4 | 37 | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 |
| state-tracker | 41 | 38 | 0 | 3 | 0 | 0 | 0 | 0 | 39 | 0 | 0 |
| lorebook-cleanup | 41 | 1 | 40 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |
| map-and-relationships | 41 | 0 | 0 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| keyword-activation | 41 | 0 | 0 | 41 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

## Campaign continuity

| Scenario | Run | Completed/planned | Longest streak | First failure |
| --- | ---: | ---: | ---: | ---: |
| cathedral-completion | 1 | 23/41 | 22 | stalled |
| cathedral-completion | 2 | 15/41 | 14 | defeat@15 |

## Reproduction

