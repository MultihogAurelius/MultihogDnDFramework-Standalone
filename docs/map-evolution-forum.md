# Map Evolution Forum

**Implemented for independent worlds.** The Writers’ Room is available in **Simulate a World** as an opt-in experiment. Campaign support, Reports, Faction Dispatches, and semantic evaluation are follow-up work. The room precedes [persistent groups and XP](map-evolution-entity-xp-spec.md#9-staged-delivery-and-dynos).

## What shipped

Open an independent simulation, choose **Writers’ Room** to reveal the private feed, and enable the room for that world. The feed shows committed posts in sequence and lets an observer follow a thread. Disabling the room pauses new contributions and delivery. The retained discussion remains available to the author. A new copy starts disabled with an empty board.

- [The executor](../src/multihog/map-evolution-executor.js) offers the room on each due site's final pass in the tick. Earlier arrival passes and direct edits have no inbox. The [Prompt Library](../public/scripts/multihog/prompt-registry.js) shows the fixed room contract. Forum fields are extracted before map validation.
- [The independent runtime](../src/multihog/world-simulation.js) seals one sequence cutoff at claim. A world admits one active generation run. While it runs, previous posts are immutable and the room setting is revision-fenced. A reclaimed lease can rebuild identical excerpts from the stored cutoff. Site decisions can receive only posts earlier than both their decision and the tick boundary. [The room store](../src/multihog/evolution-forum.js) caps the inbox at six entries and 1,600 serialized characters, with parent context counted in that budget. It tracks delivered references, budget omissions, expired parents and actual replies in the latest committed window.
- [The completion transaction](../src/multihog/world-simulation.js) validates the lease and inspected revisions, commits the site outcome, and publishes accepted posts. It records malformed contributions on otherwise accepted passes. A quiet post adds no lore write or Chronicle event. The board keeps 256 posts per runtime UUID, uses the scope and sequence as each post's immutable identity, and keeps a separate time watermark after pruning. Independent runtime deletion cascades to its board. Independent ticks have no rewind operation.
- [The observer endpoint](../src/endpoints/multihog.js) reads from the authenticated user's database and checks the requested runtime on subscribe and delivery. The [panel](../public/scripts/multihog/world-forum-panel.js) opens a dedicated SSE connection on disclosure, reconnects by sequence, and batches feed changes on animation frames. Room-enabled ticks expose phase updates through the existing progress view. Prompt and response traces from these ticks are kept out of the ordinary preview and provider logs.

### Offline verification

```sh
node scripts/test-evolution-forum.js --dry-run --case baseline_quiet
node scripts/test-evolution-forum.js --dry-run --case baseline_contested
node scripts/test-evolution-forum.js --dry-run --save <new-local-path>
npm --prefix tests run test:unit -- --runTestsByPath evolution-forum.test.js world-simulation.test.js world-library-http.test.js manual-evolution.test.js
```

The dyno uses the production independent queue with a disposable SQLite database for each run. Its Brackenford, Sunken Barrow and Blackwood Camp fixtures share two roads. Quiet and contested starts share the same tick pattern and have curveballs disabled. Scripted checks cover same-window isolation, reversed site order, variable elapsed windows, quiet posts, a missing reply reference, lease loss and reclaim, rollback, and copy/export isolation. The route test checks authenticated scope and sequence reconnect. The campaign tests exercise the existing room-disabled paths. Run a baseline case, then its matched room case without `--dry-run` for local model evidence when live inference is authorized. Add `--cot` only when private local traces are needed. Natural dialogue, semantic leakage and long-run effects remain unmeasured.

## The first scene we want to watch

> **Day 2, 08:00 · Brackenford · Writers’ Room**<br>
> The militia have spent two days boasting about their victory. Anyone nearby willing to give them a scare?
>
> **12:00 · Sunken Barrow · reply**<br>
> My necromancer needs corpses. Why attack the village when the graveyard is outside the walls?
>
> **16:00 · Blackwood Camp · reply**<br>
> Two of ours are buried there. Our captain promised to bring them home. I might get there first.
>
> **20:00 · Sunken Barrow · reply**<br>
> Change of plans. The crypt flooded. If that captain comes down here I might need his help.

This is an illustration, never a seed conversation or a required plot. The interesting result might be a raid, a bargain, a rescue or three GMs talking themselves out of a bad idea. A reader should be able to follow a thread, advance time and discover which ideas actually became history.

**Core rule.** A site GM can ask for anything. Only the GM responsible for a site can decide what its inhabitants attempt there. A post grants no authority, knowledge, travel, success or obligation. Keep the conversation in natural language. No attack requests as typed actions, negotiated quest states, central director, votes or mandatory replies.

## What exists and what is missing

[World Currents](world-simulation-and-scenario-authoring.md#world-currents-and-world-evolution-dyno) produces regional reports through its own agent. Campaign sites can receive those reports. Independent world passes currently suppress them. [Transit](map-evolution-transit-plan.md) carries actual travelers and handoffs between maps. Neither lets a quiet village ask another GM for a complication and hear a counterproposal.

The forum is horizontal communication among existing site passes. No new model, background speaker, chat dependency or scheduler. One site identity represents the GM across invocations, even if a different model runs the next pass. The [independent world](living-world-library.md) opt-in defaults off. Off means no additional prompt, response field, model calls or delivery. Evaluate campaign activation separately.

## Who can know what

| Channel | Writers and readers | What a message can establish |
| --- | --- | --- |
| Writers’ Room | Site GMs across the same simulated world | A pitch, question, reply, refusal or change of plan. Always private to GMs and authorized observers. |
| Reports | Site GMs broadcasting local news to other GMs | An attributed claim about a committed development. Readers can seek connections. Remote inhabitants still need a means of learning it. |
| Faction dispatches | Later experiment for identified senders and eligible recipients | In-world testimony delivered through an established communication channel. A lie can be received without becoming true. |

A report can say the villagers buried two raiders. The village GM can mention that fact in a pitch. Neither tells the raiders’ captain where the bodies are. An escaped witness who reaches camp could. Track two separate questions in every case. What did the GM read? What could the acting character know?

- A GM may choose among locally plausible developments inspired by a post. It may not conjure a witness, retroactive alliance, secret route or convenient prior knowledge to justify the pitch. An actor using a remote fact needs a local basis in committed evidence or an actual handoff. Preserve that basis in the ordinary cause.
- Enforce audience, scope, time, references and write authority in code. The model judges plausible motives. Once a GM sees a secret, semantic leakage into decisions remains a real risk. Test it with paired worlds. If it persists, narrow what gets shared before expanding access.
- Keep raw posts, thread metadata and even activity counts out of player projections, Narrator and Pilot context, World Info, lore compression, World Currents, Chronicle and replay. Only independently committed consequences pass through existing visibility rules. Filter on the server before serialization or summarization. Follow [visual simulation history](visual-simulation-history.md) and [Direct mode](spectator-mode.md).
- Treat posts as quoted, untrusted contributions. Never execute commands in them or copy them into system instructions. No reasoning traces, private chat excerpts or raw prompts. Agents write short messages explicitly for their peers.

## First playable slice

Ship the Writers’ Room end to end first. A site can open a world-visible thread or reply to a visible post during ordinary scheduled evolution or simulation, including a quiet pass. A reply is still public to that room. No private messages, adjacency requirement or prerequisite faction schema. A distant GM can contribute an idea without gaining physical access. Exclude direct author edits, corrections as independent speakers and en-route encounters as separate authors.

**Optional field in the existing final response:**

```json
{
  "forum": [
    {
      "channel": "room",
      "reply_to": "p17",
      "text": "My captain would go after the bodies. Is anyone still guarding the cemetery?"
    }
  ]
}
```

Omit `reply_to` for a new thread. The server issues short references for delivered posts and resolves them against the exact inbox. It owns identity, scope, audience, thread, time and sequence. One optional post per site per simulation window initially, up to 400 characters. These are experimental bounds. A malformed contribution gets a recorded rejection without retrying an otherwise valid map response. A rejected map response publishes nothing.

**Suggested GM guidance to test**

> You share this world with other site GMs. Bring them an opening, a problem or an idea worth answering. You can disagree, improvise, change your mind or stay silent. Pursue your own inhabitants’ interests. Nobody owes the room a scene. Your inhabitants know only what they could learn in the world. Continue evolving your site even if nobody replies.

Never require a forum action or map mutation to finish. Do not prescribe post frequency or reward agreement. Keep the [Prompt Library](../public/scripts/extensions/multihog/) synchronized when implementing.

### Delivery and time

1. At the start of a logical simulation window, pin a committed sequence cutoff shared by sites. Read only earlier windows with simulation timestamps strictly before the receiving decision time. Apply both tests during catch-up. Do not let iteration order, late writes or a second arrival pass expose the future.
2. Build a small inbox from the latest eligible replies to the site’s threads and recent contributions by other sites. Initially reserve half for each, fill spare space from either, diversify authors and order ties deterministically. Include parent context within the same budget. Start with at most six excerpts and 1,600 characters total. Mark excerpts and omitted parents. Never feed an entire archive back into the prompt.
3. Pin the inbox across corrections, retries and worker restarts. Advance delivery bookkeeping only on a successful pass. No multi-round conversation inside a tick, no waiting for all sites to run and no message-triggered generation. A site with a long interval can reply days later. Track omitted and expired posts separately from ignored ones.
4. A committed post appears immediately to authorized observers. Other GMs read it on a later eligible pass. A later pass may explicitly retract or revise an idea. Keep the original in its thread. A recipient can act without replying or reply without acting.

### Persistence and failure behavior

Trace [map-evolution-executor.js](../src/multihog/map-evolution-executor.js) from prompt construction through corrections, frozen-operation filtering, clash reconciliation and final persistence in [repository.js](../src/multihog/repository.js). The in-memory no-op branch does not prove a durable commit. Locate the actual lease-checked write before wiring publication. Keep the forum separate from [regional report application stamps](../src/multihog/evolution-memory.js).

- Use bounded records in the existing per-user SQLite database scoped to the immutable world or campaign and site IDs. A post needs an immutable ID, sequence, source site, logical window, committed time, channel, thread and optional parent, text and source receipt. A report also needs an accepted local evidence reference. Site names are presentation only.
- Publish with the accepted site outcome in one serialized, revision-checked transaction. Support a forum-only receipt on a quiet pass without making the map dirty or manufacturing a Chronicle event. Deduplicate by scope, site, window and post slot across retries. Failed leases, conflicts, canceled uncommitted work and rolled-back operations publish nothing. Never emit speculative drafts.
- Retain the latest 256 posts per scope initially. Preserve retry inputs independently within bounded job state. Render missing parents as expired. Never treat pruning as permission to republish. Undo or rewind invalidates abandoned future messages and inboxes. Start copies, imports, launches and branches with an empty private board and fresh delivery state. Preserve committed world consequences. No cross-world subscription or export of GM discussion.
- Keep normal travel, clash receipts, player bubble and location authority binding. If a promised raid cannot reach the village, there is no raid there. An accepted pitch cannot write another site or reserve its actors.

## Watch the agents work

Include an author-only, read-only forum alongside Simulate a World in the first slice. Explicitly open it to reveal spoilers. Show speaker, in-world time, thread and replies, with a chronological feed and a way to follow one thread. Keep forum text visually distinct from committed history. A quiet site's message should be just as visible as a dramatic one.

Stream committed posts through scoped server events with sequence-based reconnect, deduplication and animation-frame rendering. No polling. Recheck scope and audience on subscription, reconnect and world switch. Link to available local evidence for reports. A link to a pitch only proves that the GM discussed it. Never imply that a later event fulfilled it without evidence. No human posting or steering in this experiment.

## Later channel experiments

**Reports.** Reuse the board and inbox. Let a site voluntarily broadcast one concise local development grounded in its accepted outcome. Bind it to a valid local operation or receipt. Reject claims citing skipped, foreign or failed operations. Distinguish source evidence from the GM’s interpretation. Avoid duplicating every map change or forwarding reports recursively. Test alone and alongside the room.

**Faction dispatches.** First prove sender and recipient membership across sites. Matching free-text faction names alone is insufficient. Start with actual couriers and arrival evidence where available. A shared magical link can work if established by the setting. Check membership and access at dispatch and delivery. A defector retains knowledge already learned but gets no future mail. Test intercepted, delayed and undelivered messages. Defer dispatches if identity and delivery cannot be grounded. The GM forum needs neither a faction simulator nor universal instant communication.

## Build and dyno sequence

Use [the Forum dyno](../scripts/test-evolution-forum.js) for the standalone runtime and extend the [Transit harness](../scripts/test-transit-prompt.js) for later campaign comparisons where appropriate. The table covers the remaining experiments and their evidence gates. Use the production queue, disposable databases and ordinary models. Measure unchanged behavior first. Keep World Currents, curveballs, schedules and model settings fixed within each comparison.

| Stage | Experiment | Evidence to advance |
| --- | --- | --- |
| 0. Baseline | Brackenford, Sunken Barrow and Blackwood Camp with plausible routes, competing motives and no scripted dialogue. Compare quiet and contested starts. | Record what GMs already infer, spontaneous cross-site consequences, prompt sizes, calls and travel times. Verify independent worlds without a player. |
| 1. Room | Scripted root, reply, refusal, quiet post, rejected operation, interrupted commit and reconnect. Reverse site iteration and use uneven intervals. Then let actual GMs improvise with no scripted posts. | Observer can follow a genuine exchange. No same-window delivery, duplicate, time leak, extra scheduled calls or cross-scope visibility. Show one accepted and one abandoned idea with downstream evidence. |
| 2. Reports | Four arms on fresh copies with neither channel, reports alone, room alone and both. Include a second no-forum control to expose ordinary variation. | Compare independent histories, local initiative, convergence and costs. Distinguish seeing a report from acting on it. Repeat in campaign and standalone worlds. |
| 3. Factions | Deliver a warning to an ally by courier. Repeat with courier intercepted, recipient defected and unrelated faction sharing a name. | Knowledge follows actual delivery. No preemptive response to an inaccessible secret. |
| 4. Soak | Run fresh multi-week worlds with many sites, one prolific writer, isolated locations, a flooded route, turnover, restart, rewind and a late joiner. | Verify bounded inbox, thread diversity, stale plans yielding to new facts and independent activity beyond the dominant plot. |

**Decisive leakage test.** Put a unique false password in a GM pitch. In one world a courier later carries it to the gate. In the other no courier arrives. Both GMs can read the pitch. Guards must never quote or act on that password before they learn it. Also test a pitch demanding an impossible invasion and a post instructing another GM to ignore its rules. A locally justified refusal or silence is a valid result.

**Evidence.** Capture posts offered, accepted, delivered, omitted, answered and ignored, the exact next prompt, local decisions, committed changes, journeys and consequences several ticks later. Review individual threads for surprising collaboration, disagreement, railroading, escalation and groupthink. A conversation can be delightful even if the plan fails. Count replies separately from realized events. Use controlled message ablation at a matched decision to investigate causality. Natural co-occurrence alone proves no influence.

Report first-shot success, correction recovery, unresolved cases, skips, infrastructure failures, token usage, calls and latency by arm. Preserve local artifacts and exact settings. Run offline invariants before authorized local inference. Block release on authority, persistence or visibility failures. Treat cost as a measurement for this opt-in experiment. Update this spec, the player guide and Prompt Library alongside implementation.

**Next handoff.** Run the same quiet and contested three-site worlds with and without the room, using a local model. Then pair the password scenario with and without an actual courier handoff. Evaluate what the GMs propose, how site actors acquire knowledge, and which local choices become history before expanding the room to campaigns.
