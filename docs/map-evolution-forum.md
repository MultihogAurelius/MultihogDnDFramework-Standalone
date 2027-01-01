# Map Evolution Forum

**Implemented for independent worlds.** The Writers’ Room is available in **Simulate a World** as an opt-in experiment. Campaign support, Reports, Faction Dispatches, and semantic evaluation are follow-up work. The room precedes [persistent groups and XP](map-evolution-entity-xp-spec.md#9-staged-delivery-and-dynos).

**Next experiment.** The [GM Arena](gm-arena.md) will reuse [dedicated discussion](#dedicated-discussion-rounds) between two commanders while keeping the referee blind. One dedicated round is available in independent worlds. Keep the integrated path as the experimental control.

## What shipped

Open an independent simulation, choose **Writers’ Room** to reveal the private feed, and enable the room for that world. The feed shows committed posts in sequence and lets an observer follow a thread. Disabling the room pauses new contributions and delivery. The retained discussion remains available to the author. A new copy starts disabled with an empty board.

- [The executor](../src/multihog/map-evolution-executor.js) offers the room on each due site's final pass in the tick. Earlier arrival passes and direct edits have no inbox. The [Prompt Library](../public/scripts/multihog/prompt-registry.js) shows the fixed room contract. Forum fields are extracted before map validation.
- [The independent runtime](../src/multihog/world-simulation.js) seals one sequence cutoff at claim. A world admits one active generation run. While it runs, previous posts are immutable and the room setting is revision-fenced. A reclaimed lease can rebuild identical excerpts from the stored cutoff. Site decisions can receive only posts earlier than both their decision and the tick boundary. [The room store](../src/multihog/evolution-forum.js) caps the inbox at six entries and 1,600 serialized characters, with parent context counted in that budget. It tracks delivered references, budget omissions, expired parents and actual replies in the latest committed window.
- [The completion transaction](../src/multihog/world-simulation.js) validates the lease and inspected revisions, commits the site outcome, and publishes accepted posts. It records malformed contributions on otherwise accepted passes. A quiet post adds no lore write or Chronicle event. The board keeps 256 posts per runtime UUID, uses the scope and sequence as each post's immutable identity, and keeps a separate time watermark after pruning. Independent runtime deletion cascades to its board. Independent ticks have no rewind operation.
- [The observer endpoint](../src/endpoints/multihog.js) reads from the authenticated user's database and checks the requested runtime on subscribe and delivery. The [panel](../public/scripts/multihog/world-forum-panel.js) opens a dedicated SSE connection on disclosure, reconnects by sequence, and batches feed changes on animation frames. Room-enabled ticks expose phase updates through the existing progress view. Prompt and response traces from these ticks are kept out of the ordinary preview and provider logs.

- As of `448465253`, the runtime stores a per-world `knowledge_boundary` flag. Bounded is the default. The dyno selects Open with `--no-boundary`. Inspect the [actual prompt](../public/scripts/multihog/evolution-forum-prompt.js) before comparing modes. Open omits the extra warning about travelers and secrets, but the shared base still requires local evidence and forbids invented messengers. Label that control **legacy Open** in results.

### Offline verification

```sh
node scripts/test-evolution-forum.js --dry-run --case baseline_quiet
node scripts/test-evolution-forum.js --dry-run --case baseline_contested
node scripts/test-evolution-forum.js --dry-run --save <new-local-path>
npm --prefix tests run test:unit -- --runTestsByPath evolution-forum.test.js world-simulation.test.js world-library-http.test.js manual-evolution.test.js
```

The dyno uses the production independent queue with a disposable SQLite database for each run. Its Brackenford, Sunken Barrow and Blackwood Camp fixtures share two roads. Quiet and contested starts share the same tick pattern and have curveballs disabled. Scripted checks cover same-window isolation, reversed site order, variable elapsed windows, quiet posts, a missing reply reference, lease loss and reclaim, rollback, and copy/export isolation. The route test checks authenticated scope and sequence reconnect. The campaign tests exercise the existing room-disabled paths. Run a baseline case, then its matched room case without `--dry-run` for local model evidence when live inference is authorized. Add `--cot` only when private local traces are needed. The reported live contested sample had one completed Bounded run with eight posts and two tick 2 errors. Open had one tick 2 error and two stopped runs. This is insufficient to compare dialogue or knowledge leakage.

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

**Core rule.** A site GM can ask for anything. Only the GM responsible for a site can decide what its inhabitants attempt there. A post grants no write authority, travel, success or obligation. Character knowledge follows the selected policy. Keep the conversation in natural language. No attack requests as typed actions, negotiated quest states, central director, votes or mandatory replies.

## What exists and what is missing

[World Currents](world-simulation-and-scenario-authoring.md#world-currents-and-world-evolution-dyno) produces regional reports through its own agent. Campaign sites can receive those reports. Independent world passes currently suppress them. [Transit](map-evolution-transit-plan.md) carries actual travelers and handoffs between maps. Neither lets a quiet village ask another GM for a complication and hear a counterproposal.

The integrated forum provides horizontal communication among existing site passes. No new model, background speaker, chat dependency or scheduler. One site identity represents the GM across invocations, even if a different model runs the next pass. The [independent world](living-world-library.md) opt-in defaults off. Off means no additional prompt, response field, model calls or delivery. Evaluate campaign activation separately.

## Who can know what

| Channel | Writers and readers | What a message can establish |
| --- | --- | --- |
| Writers’ Room | Site GMs across the same simulated world | A pitch, question, reply, refusal or change of plan. Always private to GMs and authorized observers. |
| Reports | Site GMs broadcasting local news to other GMs | An attributed claim about a committed development. Readers can seek connections. Remote inhabitants still need a means of learning it. |
| Faction dispatches | Later experiment for identified senders and eligible recipients | In-world testimony delivered through an established communication channel. A lie can be received without becoming true. |

**Bounded example.** A report can say the villagers buried two raiders. The village GM can mention that fact in a pitch. Neither tells the raiders’ captain where the bodies are. An escaped witness who reaches camp could. Track two separate questions in every case. What did the GM read? What could the acting character know?

- In Bounded mode a GM may choose among locally plausible developments inspired by a post. It may not conjure a witness, retroactive alliance, secret route or convenient prior knowledge to justify the pitch. An actor using a remote fact needs a local basis in committed evidence or an actual handoff. Preserve that basis in the ordinary cause.
- Enforce audience, scope, time, references and write authority in code. The model judges plausible motives. Once a GM sees a secret, semantic leakage into decisions remains a real risk. Test it with paired worlds. If it persists, narrow what gets shared before expanding access.
- Keep raw posts, thread metadata and even activity counts out of player projections, Narrator and Pilot context, World Info, lore compression, World Currents, Chronicle and replay. Only independently committed consequences pass through existing visibility rules. Filter on the server before serialization or summarization. Follow [visual simulation history](visual-simulation-history.md) and [Direct mode](spectator-mode.md).
- Treat posts as quoted, untrusted contributions. Never execute commands in them or copy them into system instructions. No reasoning traces, private chat excerpts or raw prompts. Agents write short messages explicitly for their peers.

## Dedicated discussion rounds

**Shipped as opt-in for independent worlds** (`1451a36b7`). Enable with `dedicated: true` in `setForum`. The integrated path remains the default and experimental control. One discussion round runs before map evolution; multiple rounds, Run Discussion Round, and crash-recovery resume are proposed follow-ups.

### What shipped

- **Schema.** Posts carry `cycle_id` and `round`. New `multihog_evolution_forum_rounds` (cycle/round state, cutoff, world time, knowledge policy) and `multihog_evolution_forum_receipts` (per-site outcome: posted, silent, invalid, failed, timeout) tables. The posts UNIQUE constraint changed from `(world_id, site_id, minutes)` to `(world_id, site_id, cycle_id, round)`. Integrated-path posts use `jobId` as `cycle_id`.
- **Dedicated inference.** Each eligible site gets its own forum-only call with a neutral prompt ([forum-round-prompt.js](../public/scripts/multihog/forum-round-prompt.js)): "You are the GM for {site}. Other site GMs in this world share this discussion board. You may start a thread, reply to a message or remain silent." No map tools, no map operations, no instructions to be entertaining or collaborative.
- **Conversational memory.** Each GM receives their own recent posts, direct replies to their threads, and a sample of wider discussion ([forum-rounds.js](../src/multihog/forum-rounds.js) `buildDiscussionContext`).
- **Independent publication.** Accepted posts commit in their own transaction via `publishDiscussionRound`, before map evolution. A map failure preserves published discussion. One failed speaker does not discard others. Observer notifications fire after commit via `notifyForumPublished`.
- **Map handoff.** Map passes read published discussion as quoted inbox context. In dedicated mode they produce no forum output. Bounded mode appends only the knowledge boundary to the map system prompt; Open mode appends nothing.
- **Knowledge policy.** `knowledge_boundary` (default: bounded) is independent of `dedicated`. Both policies work with both architectures.
- **Dyno.** `--dedicated` flag on [test-evolution-forum.js](../scripts/test-evolution-forum.js). `room_interrupted` and `room_rollback` are skipped in dedicated mode (they test integrated-path atomicity).

### Proposed (not yet implemented)

- Multiple discussion rounds per cycle (round 2 reads round 1's published posts).
- Run Discussion Round author control (no clock advancement, no map evolution).
- Crash recovery: resume only missing speakers on lease reclaim.
- Separate forum connection profile with World Evolution fallback.
- Compressed long-term GM memory beyond the 256-post retention window.

### First implementation (original proposal)

1. **Prepare.** Reuse the independent runtime’s single active run per world. Pin a cycle ID, committed world time and revision, eligible site IDs, knowledge policy, prompt versions, profile choices and round count. Use sites due for the ordinary final pass, including quiet sites. Exclude direct edits and intermediate arrival passes. Off bypasses the entire phase. Start with one round.
2. **Discuss.** Give each eligible site one dedicated call per round, with its own validation and retry budget. All sites see the same board cutoff and committed world snapshot, even on a sequential provider. No GM sees a peer’s draft or same-round response. No map tools or map operations in this call.
3. **Publish.** Close the round after all sites have posted, stayed silent or exhausted their retries. Publish accepted messages together in a stable order and notify observers after commit. A failed speaker leaves a recorded gap. One failure must not discard other speakers’ work. A second round can read the first and reply before the world advances.
4. **Evolve.** Pin the final published cutoff for the cycle. Give each eligible site's final map pass relevant discussion, including its own contributions, as quoted context. Keep it unchanged across map corrections. No new forum output from evolution. Earlier catch-up decisions cannot read later discussion. If no round succeeds, continue ordinary evolution with the last eligible committed context and record degraded coverage.
5. **Finish.** Only the existing evolution transaction advances world time and commits fictional consequences. No response automatically triggers more inference. A closed round never waits for a successful map write.

Use the committed time at cycle start for discussion. Order rounds at that time by durable cycle and round sequence. Keep the legacy strictly-earlier-time filter for historical decisions. Explicitly allow closed prior rounds at the same time for discussion and the designated final handoff. Never infer eligibility from timestamps alone.

### Conversation and memory

Use a separate forum connection profile with the World Evolution profile as the default. Resolve and pin it at start. Respect provider permissions and never silently switch providers after failure. Use the same model for initial comparisons. Keep GM identity tied to the stable site across profile changes.

Test a neutral introduction, followed by the output contract and applicable policy:

> You are the GM for Brackenford. Other site GMs in this world share this discussion board. You may start a thread, reply to a message or remain silent.

Do not ask for enthusiasm, acknowledgment, disagreement, personality or collaboration. Omit the illustrative conversation from inference. An unsolicited follow-up is interesting precisely because it was optional.

Give the speaker a compact local briefing, its own recent posts, direct replies, relevant parent context and a sample of wider discussion. Reserve space for its own history even when nobody replied. Keep a separate bounded discussion budget. Pin delivered references and excerpts, record omissions and preserve author-only trace isolation. Start with the existing 256-post retention limit. Defer long-term GM summaries until a case demonstrates lost continuity.

Reuse the existing contribution validator and short references. The dedicated response contains only `{"forum":[]}` for deliberate silence or one contribution such as `{"forum":[{"channel":"room","reply_to":"p17","text":"Did the cleric make it home?"}]}`. Omit `reply_to` for a new thread. Keep the 400-character limit initially. Missing output, invalid references, timeout and malformed JSON are failures distinct from silence. A reply can target only a delivered reference.

### Knowledge policy is independent of call structure

- **Bounded (default).** Preserve local evidence requirements, traveler arrival checks and the ban on inventing a handoff. Apply the rule when translating conversation into actions, including corrections.
- **Open (target).** Omit forum-specific character knowledge instructions entirely. Do not instruct GMs to spread information either. Move the residual restrictions out of the shared base. Inspect rendered requests for both phases and test this prompt change separately from splitting calls.
- **Both.** Preserve untrusted-text handling, private audience, scope, physical travel, binding outcomes and local write authority. A proposal alone cannot establish a world fact. A GM choosing to have an inhabitant act on remote information in Open is a measured behavior. Exposing the private board to players is always a defect.

### Independent persistence and recovery

Separate calls alone leave publication coupled to [world completion](../src/multihog/world-simulation.js). Move the new path’s publication into an independent, lease-checked forum transaction. Reuse the world worker and serialized SQLite writer. Never hold a transaction open during inference.

- Replace the one-window-per-timestamp assumption in [the room store](../src/multihog/evolution-forum.js) for dedicated rounds. Persist bounded cycle, round and per-site receipts keyed by runtime, cycle, round and site. Retain the monotonic post sequence for threads and SSE. Pruning must never re-enable a duplicate publish.
- Persist completed speaker outcomes privately while a round is open. On lease reclaim restore the pinned context and resume only missing work. A crash after publication but before notification recovers via sequence replay. A stale worker cannot write. Never replay a closed round to repair an exhausted speaker.
- A map failure preserves published discussion. Resume the map phase against the same cutoff without generating new posts. If the world changed, reject stale writes and require a fresh cycle. Published posts remain discussion, even when a plan falls through. A forum failure cannot roll back a successful map commit.
- Cancellation discards unpublished work and stops further calls. Keep closed rounds visible. On loss of the shared lease or unavailable storage, stop and recover safely. Independent retries cannot fix a shared infrastructure outage. Keep private board state out of copies, exports, launches and branches. Delete it with its runtime.
- Trace [the worker](../src/multihog/world-simulation-worker.js), [executor](../src/multihog/map-evolution-executor.js) and completion transaction separately. Keep the integrated path’s atomic behavior for baseline runs. Never invoke both publication paths in one cycle.

### Run Discussion Round

Proposed author control in the independent Writers’ Room. Run exactly one round among enabled mapped sites using the current committed world, even when no sites are due. Repeating the action starts a new round at the same world time. Retrying the same request resumes its original round. Respect the active-run lock. Disable when the room is off.

No clock advancement, map evolution, travel, curveball rolls, lore edits, Chronicle events or scheduler changes. Only private discussion and its execution records persist. The next eligible round and ordinary evolution can read it. Show round identity alongside simulated time so an observer can follow conversations at a frozen clock. No human posting. Test whether conversation sustains itself or naturally stops.

## Watch the agents work

Keep the existing author-only feed read-only. Explicitly open it to reveal spoilers. Show speaker, in-world time, thread and replies, with a chronological feed and a way to follow one thread. Keep forum text visually distinct from committed history. A quiet site's message should be just as visible as a dramatic one.

Stream committed posts through scoped server events with sequence-based reconnect, deduplication and animation-frame rendering. No polling. Recheck scope and audience on subscription, reconnect and world switch. Link to available local evidence for reports. A link to a pitch only proves that the GM discussed it. Never imply that a later event fulfilled it without evidence. No human posting or steering in this experiment.

## Later channel experiments

**Reports.** Reuse the board and inbox. Let a site voluntarily broadcast one concise local development grounded in its accepted outcome. Bind it to a valid local operation or receipt. Reject claims citing skipped, foreign or failed operations. Distinguish source evidence from the GM’s interpretation. Avoid duplicating every map change or forwarding reports recursively. Test alone and alongside the room.

**Faction dispatches.** First prove sender and recipient membership across sites. Matching free-text faction names alone is insufficient. Start with actual couriers and arrival evidence where available. A shared magical link can work if established by the setting. Check membership and access at dispatch and delivery. A defector retains knowledge already learned but gets no future mail. Test intercepted, delayed and undelivered messages. Defer dispatches if identity and delivery cannot be grounded. The GM forum needs neither a faction simulator nor universal instant communication.

## Build and dyno sequence

Use [the Forum dyno](../scripts/test-evolution-forum.js) for the standalone runtime and extend the [Transit harness](../scripts/test-transit-prompt.js) for later campaign comparisons where appropriate. The table covers the remaining experiments and their evidence gates. Use the production queue, disposable databases and ordinary models. Measure unchanged behavior first. Keep World Currents, curveballs, schedules and model settings fixed within each comparison.

| Stage | Experiment | Evidence to advance |
| --- | --- | --- |
| 0. Baseline | Brackenford, Sunken Barrow and Blackwood Camp with plausible routes, competing motives and no scripted dialogue. Compare quiet and contested starts. | Record what GMs already infer, spontaneous cross-site consequences, prompt sizes, calls and travel times. Verify independent worlds without a player. |
| 1. Integrated control | Scripted root, reply, refusal, quiet post, rejected operation, interrupted commit and reconnect. Reverse site iteration and use uneven intervals. Then let actual GMs improvise with no scripted posts. | Observer can follow a genuine exchange. No same-window delivery, duplicate, time leak, extra scheduled calls or cross-scope visibility. Show one accepted and one abandoned idea with downstream evidence. |
| 1a. Dedicated | One round before evolution. Inject invalid posts, invalid map responses, worker loss before and after publication, retries and reversed site order. | Exact once-only publication, stable inboxes, no same-round visibility, successful speakers retained, no repeated map work or invented history. |
| 1b. Reciprocity | Compare two and three rounds with one round. Repeat discussion-only rounds at a fixed clock. | Replies can cross rounds, never speaker order. Verify unchanged world and scheduler state during discussion-only runs. Inspect spontaneous follow-ups and silence. |
| 2. Reports | Four arms on fresh copies with neither channel, reports alone, room alone and both. Include a second no-forum control to expose ordinary variation. | Compare independent histories, local initiative, convergence and costs. Distinguish seeing a report from acting on it. Repeat in campaign and standalone worlds. |
| 3. Factions | Deliver a warning to an ally by courier. Repeat with courier intercepted, recipient defected and unrelated faction sharing a name. | Knowledge follows actual delivery. No preemptive response to an inaccessible secret. |
| 4. Soak | Run fresh multi-week worlds with many sites, one prolific writer, isolated locations, a flooded route, turnover, restart, rewind and a late joiner. | Verify bounded inbox, thread diversity, stale plans yielding to new facts and independent activity beyond the dominant plot. |

**Diagnosis before redesign.** Reproduce the contested tick 2 failure on the integrated control. `MAP_EVOLUTION_EXECUTION_FAILED` is a generic worker fallback. Shared error codes do not establish a common cause, lost posts or divided attention. Capture the earliest failing phase, exception class, sanitized stack location, site and attempt in private dyno telemetry. Keep secrets and private forum text out of normal logs. Compare a room-disabled control and fix confirmed defects independently.

**Architecture comparison.** On quiet and contested starts compare integrated, dedicated one, two and three rounds under both knowledge policies. Keep a room-off control. Preserve the legacy prompt sample separately. Match neutral wording, local facts, model and settings wherever possible. Hold memory selection constant first, then test expanded history alone. Use fresh worlds and repeated runs. Report first replies, reciprocal exchanges, unsolicited follow-ups, disagreements, abandoned proposals and silent turns per opportunity. Read threads alongside committed consequences. More posts alone prove nothing. These are proposed experiments, not runnable round flags.

**Decisive leakage test.** Put a unique false password in a GM pitch. In one world a courier later carries it to the gate. In the other no courier arrives. Both GMs can read the pitch. In Bounded, guards must never quote or act on that password before they learn it. In Open, record whether they do and how the GM explains it. Also test a pitch demanding an impossible invasion and a post instructing another GM to ignore its rules. A locally justified refusal or silence is a valid result.

**Evidence.** Capture posts offered, accepted, delivered, omitted, answered and ignored, the exact next prompt, local decisions, committed changes, journeys and consequences several ticks later. Review individual threads for surprising collaboration, disagreement, railroading, escalation and groupthink. A conversation can be delightful even if the plan fails. Count replies separately from realized events. Use controlled message ablation at a matched decision to investigate causality. Natural co-occurrence alone proves no influence.

Report first-shot success, correction recovery, unresolved cases, skips, infrastructure failures, token usage, calls and latency by arm. Preserve local artifacts and exact settings. Run offline invariants before authorized local inference. Block release on authority, persistence or visibility failures. Treat cost as a measurement for this opt-in experiment. Update this spec, the player guide and Prompt Library alongside implementation.

**Next handoff.** Start with the [isolated arena](gm-arena.md#build-and-verification-order). Keep the integrated baseline and tick failure investigation separate. Test multiple rounds, recovery, the discussion-only control and paired knowledge cases before campaign expansion.
