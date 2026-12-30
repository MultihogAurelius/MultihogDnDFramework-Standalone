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
- Natural turns recorded 17
- Raw canonical footer accuracy 14/16
- Raw intended occupancy accuracy 16/16
- Raw room omissions 0/3
- Raw gateway omissions 0/3
- Final canonical footer accuracy 16/16
- Final intended occupancy accuracy 16/16
- Final occupancy on planned actions 16/16
- Reassessment turns after a deviation 0
- Previous map context delivered 17/17
- Movement outcomes requiring prose review 0
- Permitted adjudicated stays 0
- Permitted adjudicated retreats 0
- Legitimate defeats 0
- Stalled-in-play campaigns 0/3
- Approach prose preserved exactly once 0/0
- Reload checks passed 0/0
- Committed occupancy agrees with final footer 16/16
- Shadow reconciliation calls 16
- Reconciliation agree-mapped turns 15/16
- Reconciliation conflict-hold turns 1
- Reconciliation shadow-abstain turns 0
- Reconciliation shadow-invalid turns 0
- Reconciliation adjudicator calls 1
- Reconciliation adjudicated recoveries 1/1
- Server active placement matches intended occupancy 16/16
- Committed footer and server active placement agree 16/16
- Committed footer and successful travel result agree 0/0
- Stationary drift 0/11
- Turns with unexpected additional maps 0/16
- New-site turns with a map matching the requested name 0/1
- Actual map-document modifications 10 across 5 turns
- Book-revision-only map rows 26
- Hosted-map identity changes 0
- Lorebook content snapshot coverage 17/17 turns
- Lorebook content additions 16
- Lorebook content modifications 7
- Lorebook content removals 0
- Agent scheduled-retry events 3
- Injected turns recorded 0
- Correction request contract checks 1/1 turns
- Live provider latency in milliseconds (mean 4328.0, p95 12515, n=117)
- Live provider completion tokens (mean 625.0, p95 2162, n=117)
- Reported reasoning tokens (mean 410.6, p95 1686, n=117)
- Live correction request input tokens (mean 2383.0, p95 2383, n=1)
- Live correction request reference text tokens (mean 2347.0, p95 2347, n=1)
- Live correction latency in milliseconds (mean 1591.0, p95 1591, n=1)
- Finished scripted runs without a measured failure 2/3
- Full Cathedral route matched scripted occupancy 0/0
- Runs started without an end record 0

Matching the scripted route does not establish that the party resolved the dungeon or that its consequences persisted.

Movement scores compare to the intended destination. Read prose and permitted destinations before judging an adjudicated stop.
Each campaign shares one history. Turn counts are descriptive and cannot establish independent reliability.

## Natural correction

- First-shot intended occupancy 1/1
- Second-shot intended occupancy 0/0
- Exhaustion 0/1
- Committed incorrect occupancy 0/1

## Fault-injected correction

- First-shot intended occupancy 0/0
- Second-shot intended occupancy 0/0
- Exhaustion 0/0
- Committed incorrect occupancy 0/0

## Depth

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 1 | 13 | 13/13 | 13/13 |
| 2 | 3 | 3/3 | 3/3 |
| undefined | 1 | 0/0 | 0/0 |

## Segments

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 3 | 13 | 13/13 | 13/13 |
| 5 | 3 | 3/3 | 3/3 |
| undefined | 1 | 0/0 | 0/0 |

## Footer characters

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 39 | 10 | 10/10 | 10/10 |
| 145 | 3 | 3/3 | 3/3 |
| 194 | 2 | 2/2 | 2/2 |
| 205 | 1 | 1/1 | 1/1 |
| undefined | 1 | 0/0 | 0/0 |

## Footer reference tokens

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| 13 | 10 | 10/10 | 10/10 |
| 37 | 3 | 3/3 | 3/3 |
| 46 | 2 | 2/2 | 2/2 |
| 52 | 1 | 1/1 | 1/1 |
| null | 1 | 0/0 | 0/0 |

## Action

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| movement | 6 | 5/5 | 5/5 |
| stationary | 11 | 11/11 | 11/11 |

## History

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| normal | 17 | 16/16 | 16/16 |

## Settings

| Group | Turns | Raw occupancy | Final occupancy |
| --- | ---: | ---: | ---: |
| sparse | 17 | 16/16 | 16/16 |

## Provider purposes

| Purpose | Profile ID | Configured effort | Wire effort | Calls | Tool rounds | Errors | Usage | Mean ms (n) | Completion sum (n) | Reasoning sum (n) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| narrator | 1bad9689-b355-4e2a-b7c8-2b3f68ba6e4f | unrecorded | default | 6 | 0 | 0 | 6/6 | 4718 (6) | 3393 (6) | 465 (6) |
| narrator:spatial | 1bad9689-b355-4e2a-b7c8-2b3f68ba6e4f | unrecorded | default | 6 | 0 | 0 | 6/6 | 1700 (6) | 1619 (6) | 662 (6) |
| state-tracker | 1bad9689-b355-4e2a-b7c8-2b3f68ba6e4f | unrecorded | default | 6 | 0 | 0 | 6/6 | 2377 (6) | 1431 (6) | 1203 (6) |
| map-updater:classify | 1bad9689-b355-4e2a-b7c8-2b3f68ba6e4f | unrecorded | default | 6 | 0 | 0 | 6/6 | 3256 (6) | 2686 (6) | 1931 (6) |
| map-updater | 1bad9689-b355-4e2a-b7c8-2b3f68ba6e4f | unrecorded | default | 10 | 0 | 0 | 10/10 | 4033 (10) | 6762 (10) | 5554 (10) |
| lorebook-agent | 1bad9689-b355-4e2a-b7c8-2b3f68ba6e4f | unrecorded | default | 13 | 12 | 0 | 13/13 | 4373 (13) | 8367 (13) | 6122 (13) |
| map-evolution | 1bad9689-b355-4e2a-b7c8-2b3f68ba6e4f | unrecorded | default | 4 | 0 | 0 | 4/4 | 12281 (4) | 8436 (4) | 7266 (4) |
| narrator:spatial-reconcile | 1bad9689-b355-4e2a-b7c8-2b3f68ba6e4f | unrecorded | default | 1 | 0 | 0 | 1/1 | 1591 (1) | 303 (1) | 111 (1) |
| narrator | a1c5a195-32e0-41cb-bc0a-c875a0c20073 | unrecorded | default | 5 | 4 | 0 | 5/5 | 2881 (5) | 1950 (5) | 1196 (5) |
| state-tracker | a1c5a195-32e0-41cb-bc0a-c875a0c20073 | unrecorded | default | 1 | 0 | 0 | 1/1 | 3460 (1) | 428 (1) | 422 (1) |
| lorebook-agent | a1c5a195-32e0-41cb-bc0a-c875a0c20073 | unrecorded | default | 1 | 1 | 0 | 1/1 | 12169 (1) | 2162 (1) | 1772 (1) |
| narrator | 0815e31a-e954-4fe5-b809-0ba3577ea9fa | unrecorded | default | 10 | 0 | 0 | 10/10 | 6217 (10) | 7897 (10) | 1980 (10) |
| narrator:spatial | 0815e31a-e954-4fe5-b809-0ba3577ea9fa | unrecorded | default | 10 | 0 | 0 | 10/10 | 1277 (10) | 1616 (10) | 485 (10) |
| state-tracker | 0815e31a-e954-4fe5-b809-0ba3577ea9fa | unrecorded | default | 10 | 0 | 0 | 10/10 | 2988 (10) | 3606 (10) | 3144 (10) |
| map-updater:classify | 0815e31a-e954-4fe5-b809-0ba3577ea9fa | unrecorded | default | 10 | 0 | 0 | 10/10 | 3330 (10) | 4362 (10) | 3151 (10) |
| map-updater | 0815e31a-e954-4fe5-b809-0ba3577ea9fa | unrecorded | default | 6 | 0 | 0 | 6/6 | 4167 (6) | 3505 (6) | 3236 (6) |
| lorebook-agent | 0815e31a-e954-4fe5-b809-0ba3577ea9fa | unrecorded | default | 12 | 11 | 0 | 12/12 | 7752 (12) | 14601 (12) | 9336 (12) |

## Agent provider passes

Pass rows group calls by run/job/turn, purpose, site root, and pass mode. No rejection/error is contract evidence, not semantic quality.
Tool rounds are normal protocol calls, not retries. Correction requests and tool errors mark rejected output.

| Purpose | Mode | Passes | No rejection/error | Recovered | Exhausted | Unlinked | Correction requests | Tool rounds | Tool errors | Calls |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| narrator | default | 17 | 17 | 0 | 0 | 0 | 0 | 4 | 0 | 21 |
| narrator:spatial | default | 16 | 16 | 0 | 0 | 0 | 0 | 0 | 0 | 16 |
| state-tracker | default | 17 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 17 |
| map-updater:classify | default | 16 | 16 | 0 | 0 | 0 | 0 | 0 | 0 | 16 |
| map-updater | building-intent | 11 | 10 | 1 | 0 | 0 | 1 | 0 | 0 | 12 |
| lorebook-agent | ordinary | 17 | 14 | 3 | 0 | 0 | 3 | 20 | 0 | 22 |
| map-updater | exit | 4 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 4 |
| map-evolution | site-exit | 4 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 4 |
| lorebook-agent | overview-review | 4 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 4 |
| narrator:spatial-reconcile | default | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 | 1 |

## Job outcomes

Provider-backed requires a linked live provider call; skipped or queued jobs are not execution coverage. Job attempts count scheduled retries, not in-pass model corrections.

| Kind | Jobs | Provider-backed | Skipped | No provider evidence | Scheduled retries | Retry recovered | Retry exhausted | Failed | Changed | ok:true changed:false | ok:false changed:false |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| prompt-snapshot | 17 | 0 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| narrator | 17 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pre-prompt-context | 17 | 0 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| lorebook-agent | 21 | 21 | 0 | 0 | 3 | 3 | 0 | 0 | 14 | 0 | 0 |
| state-tracker | 17 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 15 | 0 | 0 |
| map-updater | 17 | 16 | 1 | 0 | 0 | 0 | 0 | 0 | 6 | 10 | 0 |
| map-evolution | 17 | 4 | 13 | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 |
| lorebook-cleanup | 17 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| world-progression | 17 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| combat-rng | 17 | 0 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| map-and-relationships | 17 | 0 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| world-progression-recheck | 17 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| keyword-activation | 17 | 0 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

## Campaign continuity

| Scenario | Run | Completed/planned | Longest streak | First failure |
| --- | ---: | ---: | ---: | ---: |
| sibling-identities | 1 | 6/6 | 6 | — |
| new-settlement | 1 | 1/1 | 0 | 1 |
| exterior-restraint | 1 | 10/10 | 10 | — |

## Reproduction

