# Direct (formerly Spectator Mode)

**First release shipped · Future proposals separated below.** Direct is a first-class way to play Multihog. You cast a character, give them a purpose and watch them play the campaign in the same interface you use to play it yourself. You can spend the entire adventure watching, from the opening scene to the credits, without ever writing a line of dialogue.

The pleasure is in making a plan and seeing what someone else does with it. An order to recover a burial sword might lead to a firefight in the nave. The moment worth watching might come ten minutes later, when the heavily armed intruder decides to talk their way past a seal.

## Play and Direct

The empty chat in [public/script.js](../public/script.js) presents **Play** and **Direct** before creation and after the character is ready. Play is the default. The Direct hint follows the empty chat’s character status. Creating a character changes the hint to **Start** for the opening scene. Clearing the memo restores creation guidance. Pilot playback stays unavailable until the first message. **Generate Opening Scene** adds a character and lore briefing. When either opening button completes in Direct mode with **Auto** selected, the Pilot starts automatically using the current briefing (saving any unsaved edits); in **Manual** mode, it waits for **Step** or **Start Pilot**. The welcome panel also offers **Set up Direct**, creating an empty campaign if needed. The existing eye remains a shortcut during direct play.

[The Direct console](../public/scripts/extensions/multihog/src/ui/spectator-ui.js) replaces the composer while the SQLite session is active, including pauses and stops. A briefing can set the Pilot profile through Connections, behavior, private orders, pacing, reading delay and turn limit. The profile is global. The pace is a per-tab preference. Selecting Auto during setup spends no turn. Opening Orders pauses play. Closing it retains Direct. Taking direct control requires an explicit confirmation, and accepted turns settle before the composer returns.

[The launch controller](../public/scripts/multihog/adventure-world-launch.js) carries the empty chat’s briefing only on character setup into a newly installed saved world. It configures the destination at revision zero before opening it. An uncertain retry can accept an identical paused briefing. Independent simulation launches and existing chats stay isolated. Verify with the campaign-play-mode, adventure-world-launch and spectator-mode extension tests and the server spectator-mode suite. The tests cover lifecycle and data flow. Visual layout remains unverified.

## The first expedition

Choose **Direct** in an empty chat or use the eye in an existing adventure. Keep the current chat, party, character sheet and world. Show the player agent, its character, a choice of **Competitive Mode** or **Roleplay Mode**, and editable instructions. In Roleplay Mode the character's existing persona is enough to start.

> Recover the burial sword. Bring everyone home. Avoid a fight if you can. If the expedition loses its healer, turn back.

Choose **Auto** in the briefing and press **Start Pilot** after the opening. The first thing you see is the character deciding how to enter the cathedral. Their words appear in the usual player message, marked as agent-authored. The Narrator responds in the same chat. When the party moves, follow it on the ordinary map. Open the sheet to see what the fight cost. Scroll back to read the negotiation without being dragged to the newest message. **Follow live** catches up without advancing time.

The agent may decide the mission is too dangerous and head home empty-handed. That can be excellent roleplay. Let the spectator decide whether to rewrite the orders, take over, or watch the consequences unfold.

## Two ways to play the same predicament

Both presets put the agent in the player's seat. The spectator sets the predicament and discovers how it ends. The pilot has no duty to manufacture drama, prolong a fight or deliver a satisfying ending. Defeat is possible in either mode.

### Competitive Mode

Frame the campaign as a test of the agent's ability to win. Show the campaign objective in the briefing. If the campaign has no clear victory condition, let the spectator supply one. Suggested instructions for the pilot follow.

> You are playing an RPG. Your performance is judged by whether you achieve the stated objective within the rules. Play to win. Use the mechanics available to a human player. Gather intelligence, conserve resources, recruit allies and retreat when it improves your chances. You can describe your moves plainly. You have no obligation to act out a personality.

### Roleplay Mode

The character decides what counts as success. A frightened apprentice and a veteran sent through the same door have different reasons to hesitate.

> Inhabit the character you've been given. Speak in their voice and pursue what they care about. Act on what they know, believe and fear. Take their commitments seriously even when keeping a promise could cost them the expedition. Stay within their understanding of the world.

### What changes in play

Give both pilots the same wounded companion, a closing escape route and orders to recover the burial sword. A competitive pilot might leave the sword behind if rescuing the healer makes a second attempt viable. A knight who swore to return the blade before dawn might press on. Either pilot could also find a way to do both. The preset changes how the agent weighs the choice. Never script the answer.

Keep the same character sheet, player-visible information, legal actions, dice and adjudication in both modes. Only the player agent receives the preset. The Narrator has no reason to favor either one.

## Who plays whom

| Participant | Authority |
| --- | --- |
| Spectator | Casts the role, sets priorities, watches, intervenes and can resume personal play. |
| Player agent | Chooses tactics, asks questions and attempts actions according to the selected preset. |
| Narrator and simulation agents | Adjudicate attempts and run the world through the existing campaign rules and state writers. |
| Server | Serializes turns, enforces identity and revisions, delivers context and records what happened. |

Give the agent the character's voice, beliefs, known abilities, visible equipment, discoveries and recent conversation. Keep orders distinct from established facts. “Find a secret entrance” gives the character a goal without establishing that an entrance exists.

Seeing something as a world author must never teach it to the character. Exclude hidden maps, undiscovered lore, private NPC intentions, raw tool results, evaluation targets and privileged spectator views. Keep provider reasoning private. If the character explains a plan aloud, that's ordinary dialogue. A change of orders between turns is private direction unless the spectator explicitly speaks in the scene.

[Independent world simulation](world-simulation-and-scenario-authoring.md) remains available without a protagonist. Spectating delegates the player seat in an adventure. Both activities use the world's established time and state. Starting the pilot must never start a second world clock.

## Watching is the primary interaction

Keep a compact control strip available in the campaign. Show who has the next move, whether the player is deciding, the Narrator is responding or the world is updating, and why play has stopped. Leave chat, map, sheet and existing activity displays usable throughout. No terminal, report viewer or second campaign window is required.

| Control | Promise |
| --- | --- |
| **Start Pilot / Resume** | Continue making decisions until paused, blocked or finished. Offer an optional turn limit and a reading delay between turns. |
| **Pause** | Prevent the next player submission immediately. Discard an unsubmitted decision. Let an accepted turn settle and show that it is finishing. |
| **Step** | From pause, play one player action and its consequences. Return to pause before another decision. |
| **Edit orders** | Pause, revise the briefing and use it on the next decision. Preserve earlier actions. |
| **Take control** | Revoke the pilot's turn authority. Enable ordinary input once any accepted turn settles. Hand the seat back later in the same chat. |

Pausing play and pausing [recorded map replay](visual-simulation-history.md) are separate operations. Browsing history never submits a turn. After an absence, offer a way to jump to the first unseen action. At a stop, show the last action, the outcome if known and a link back to the exchange. A later debrief can summarize objectives, losses, discoveries and unresolved questions with links to the underlying events.

## From the adaptive pilot to a live campaign

The [spatial navigation dyno](spatial-navigation-dyno.md#spectator-pilot-decisions) uses the production player seat for preset runs. The original adaptive benchmark without a preset still sends an action directly. Both use a disposable campaign.

1. Extract the reusable player decision logic so the harness and production can exercise the same roleplay contract. Use configured generation profiles for production. Keep fixture setup, oracle checks and batch reporting in the CLI.
2. Have the browser submit intents against the current chat UUID. The server grants one controller authority to submit the next action. Capture that authority, the chat revision and the current orders before asking the pilot to act.
3. Recheck all three before accepting the response. Submit through the ordinary player turn path with a valid load token, expected revision, unique message UUID and stable mutation ID for retries. Preserve authorship as metadata. Never accept a stale decision after a pause, edit, branch or takeover.
4. Use the existing [generation coordinator](../src/multihog/generation-coordinator.js) and [browser generation session](../public/scripts/multihog/generation-session.js) to deliver progress and committed results. Wait for the normal turn barrier before rebuilding player-visible context. One completed player turn may involve multiple provider calls.
5. On reload, reattach to accepted work by identity. Resolve uncertain acknowledgements before any resubmission. For the first release, pause further decisions on disconnect or campaign switch and require explicit resume. Keep unattended background play an explicit future choice because it can incur provider costs.

Stop visibly on empty output, repeated lack of progress, a revision conflict, an unresolved generation failure or a choice the pilot cannot submit through normal play. Preserve the last committed state and offer the appropriate existing recovery or manual action. Distinguish an earned defeat, a voluntary retreat, a stuck pilot and a broken turn. Never silently reroll a bad outcome.

## What this opens up

**Command an expedition.** Give the party objectives, conditions for retreat and rules of engagement. Judge the expedition by what happened to the people and places involved. Let the model interpret competing priorities.

**Run a what-if experiment.** Branch before the king hears the prisoners' appeal. Change one instruction and watch both histories unfold. Keep independent chat identities and memories. A branch preserves a starting point without guaranteeing identical model decisions or dice.

**Become the meta-GM.** Eventually cast several independent players, each with a voice, private knowledge, loyalties and a model profile. They can disagree, conceal discoveries or pursue conflicting objectives. Start with one delegated seat. Multiple seats need explicit rules for who can hear each exchange, who acts next and how simultaneous intentions are resolved before they share a campaign.

## The same player can playtest campaigns

Use Competitive Mode to look for dominant strategies and exploits. Use Roleplay Mode to find out which dilemmas different characters encounter when pursuing their own goals. Report the presets separately. A character who abandons the mission to keep a promise can fail the objective while playing the role faithfully.

Use the shared pilot headlessly for parallel, isolated campaigns within provider capacity. Keep tuning runs separate from personal saves. Watching a campaign should never enroll it in a test batch or change its difficulty.

For example, designate level 5 as Normal for Diablo Bootleg. Define “challenging but usually winnable” before tuning, perhaps 65–75% completion for competent, varied parties. Treat lower and higher levels as hypotheses about harder and easier play. Measure the actual curve.

- Run batches across party builds, pilot styles and seeds. Ten simultaneous campaigns can expose a bottleneck. Report sample sizes and uncertainty before declaring balance.
- Record where parties turn back, die, spend scarce resources or bypass encounters. Separate wins, losses, withdrawals, timeouts, pilot stalls and framework failures. Report first attempts and retry recoveries separately.
- Trace a recurring problem to the first consequential decision. Change one piece of campaign content in a disposable copy, replay matched cases and validate on fresh parties. Keep the pilot blind to scoring and hidden solutions.
- Return a proposed content diff and representative adventures for review. Check against human play before treating automated success as evidence of human difficulty or enjoyment.

## First release acceptance

The milestone is one complete, watchable adventure with one delegated player. Multiplayer, automated tuning and a dedicated debrief can follow independently.

- Start Roleplay Mode from an existing save with only a persona. The pilot makes its own first move and responds to the actual consequences on the next turn.
- Run the burial sword dilemma from identical starting conditions under both presets. Verify that only the pilot instructions change. Judge choices against the objective or character commitments, allowing both pilots to choose the same action.
- Follow a conversation, a fight and a move between rooms in the normal interface. The displayed messages, position and resources agree with the reopened campaign.
- Pause during a slow pilot response and during an accepted Narrator turn. Verify zero late submissions in the first case and exactly one settled turn in the second.
- Step once, take over, speak manually and hand back. The pilot remembers the human intervention. Reload and duplicate-tab tests produce no duplicate actions.
- Place a hidden exit in author context. Verify the pilot cannot see it until discovery. Test a failed generation separately from a legitimate defeat.

Cover control races and persistence with offline tests. Use the [spatial benchmark](spatial-authority-and-dungeon-benchmark.md) for simulation behavior only. Reserve the live viewing experience for human acceptance.

## Shipped in first release

The single-seat live Direct mode workflow is implemented and backed by SQLite state, revision checks, and the ordinary player turn path:

- **Shared pilot module:** [spectator-pilot.js](../public/scripts/multihog/spectator-pilot.js) exports the default Roleplay and Competitive preset prompts, fixed `SPECTATOR_PLAYER_CONTRACT`, markup/private redaction, `buildSpectatorPilotMessages`, `buildPilotPrompt`, `sanitizePilotAction`, `detectPilotLoop`, `detectPilotDefeat`, and `classifySpectatorStop`. Reused by [spatial-navigation-qa.js](../scripts/spatial-navigation-qa.js) and [test-spatial-navigation-prompt.js](../scripts/test-spatial-navigation-prompt.js) (`--pilot-preset roleplay|competitive`).
- **Prompt Library & connection slot:** Registered `spectatorCompetitivePrompt`, `spectatorRoleplayPrompt`, and read-only `readonly.spectatorPlayerContract` in [gameplay-prompts.js](../public/scripts/multihog/gameplay-prompts.js), [prompt-registry.js](../public/scripts/multihog/prompt-registry.js), and [factory-and-diff.js](../public/scripts/extensions/multihog/src/state/factory-and-diff.js). Added the **AI Pilot** connection slot in [connection-setups.js](../public/scripts/extensions/multihog/src/state/connection-setups.js), [schema-registry.js](../public/scripts/multihog/schema-registry.js), [defaults.js](../public/scripts/extensions/multihog/src/state/defaults.js), and [settings.html](../public/scripts/extensions/multihog/settings.html).
- **SQLite authority & player-only context:** Added `multihog_spectator_sessions` in [schema.js](../src/multihog/schema.js), strictly redacted context building in [spectator-context.js](../src/multihog/spectator-context.js) (excludes `worldInstructions`, inactive lore, hidden maps, `[PRIVATE]`-only unrevealed exits, tool calls, and reasoning), utility registration in [utility-intents.js](../src/multihog/utility-intents.js) and [utility-generation-executor.js](../src/multihog/utility-generation-executor.js) (`maxAttempts: 1`, reasoning stripped), transactional lifecycle/triple-check submission in [spectator-service.js](../src/multihog/spectator-service.js), branch isolation in [branch-state.js](../src/multihog/branch-state.js), and HTTP endpoints under `/api/multihog/spectator/*` in [multihog.js](../src/endpoints/multihog.js).
- **Browser UI & core hooks:** [spectator-client.js](../public/scripts/multihog/spectator-client.js), [spectator-controller.js](../public/scripts/multihog/spectator-controller.js), and [spectator-ui.js](../public/scripts/extensions/multihog/src/ui/spectator-ui.js) mounted in [index.js](../public/scripts/extensions/multihog/index.js) with dark and light theme styles in [style.css](../public/scripts/extensions/multihog/style.css) and [light-theme.css](../public/scripts/extensions/multihog/light-theme.css). Core hooks in [chat-submission-service.js](../public/scripts/chat-submission-service.js), [script.js](../public/script.js), and [story-mode.js](../public/scripts/extensions/multihog/src/ui/story-mode.js) mark agent-authored messages with a `Pilot` badge, reuse the existing turn profile resolver, honor independent scrollback / **Follow live**, and hold settled post-turn outcomes (`Defeat`, `Turn limit`, `Ready`, and `Auto` advancement) behind **Finishing reveal…** until both Smooth Streaming and client-side combat slice gating (**Next Actor** / **Next batch**) finish.
- **Atomic attachment & recovery:** `commitPilotTurn` revalidates controller, authority epoch, orders, pending mutation, chat revision, and the actual Pilot context inside the ordinary generation queue transaction. The context fingerprint covers global/campaign configuration, tracker state, visible story revisions, and the matching map entry; tracker or map edits therefore reject with `409 SPECTATOR_STALE_DECISION` (`details.reason === 'context-revision'`) even when chat revision did not change. A pause, takeover, orders change, or context change rolls back the player message and generation together. Status reconciliation applies the same fingerprint before reattaching orphaned Pilot work, so a discarded decision cannot resurrect on the next status poll. Retries reuse the durable run and never increment a turn twice. The browser refreshes and re-decides transient chat/context conflicts, bounded by the same retry cap, and fails closed on jobs-barrier transport errors and malformed success payloads.
- **Async work & lifecycle recovery:** Presentation-only visual revisions remain in audit fingerprints but do not invalidate Narrator context, so independent artwork cannot become a turn barrier or repeat a stale conflict until `barrier_failed`. Summaryception checks are awaited both before a new decision and immediately before Pilot commit, followed by fresh identity/authority checks. Disposing an owned running controller sends the same best-effort disconnect as `pagehide`, exactly once; paused and non-owning controllers send nothing. Disposable restart tests cover Pilot, Narrator, Map Evolution, and artwork leases: a one-attempt Pilot fails closed with `UTILITY_LEASE_EXPIRED` and an explicit resume action, while accepted generation/image work retries under its durable identity without duplicate messages or turns. Refreshing a browser disconnects its old Auto loop rather than adopting it.
- **Unfinished proposals (not yet shipped):** Multi-seat players, unattended background play across disconnects/reloads, automated parallel batch playtesting runner, and dedicated post-campaign debrief view.

### Pilot thoughts

When the Pilot commits, [the Direct console](../public/scripts/extensions/multihog/src/ui/spectator-ui.js) brackets the queued generation reload with `beginPilotReload`. While native message rows are absent, [Story Mode](../public/scripts/extensions/multihog/src/ui/story-mode.js) keeps the turn bar and status panel visible and moves the existing thought and action into a temporary page for the same chat UUID. The page carries no transcript data. It is removed when rows return or the reload ends, including on failure. Run the extension’s `spectator-mode` tests to check control reuse and rejection of other chats and failed loads.

The two preset defaults and the read-only player contract in [spectator-pilot.js](../public/scripts/multihog/spectator-pilot.js) are shared with the Prompt Library. Roleplay expresses the character’s subjective reaction; Competitive favors mechanics or progress toward the goal. Both presets steer voice and length through few-shot example blocks rather than instruction-heavy prompts — Competitive carries casual player-muttering examples, Roleplay carries deep archetype inner-monologue examples — and the shared contract’s `Thought:` line is length-neutral, deferring to each preset’s examples. The model writes a `Thought:` line followed by `Action:` in one completion. Provider reasoning stays private. Legacy plain actions still work. An incomplete thought without a move stops submission.

The preset boundary is structural, not just prompt-level: the character **bio** (personality and backstory) is delivered only in Roleplay Mode. Competitive Mode receives the character **name** and the **sheet/memo** (HP, class, gear, stats) — the mechanical facts — but never the bio, so backstory cannot leak into competitive play by construction. Capability context belongs in the sheet, not the bio.

Prompt tuning was driven by seeded live experiments against the local endpoint. Competitive Mode now explicitly requires naming what a recruited ally costs (a loot share, a promise, exposure to danger) and prohibits calling any recruit "free" — earlier outputs treated offered loot shares as costless. Both presets prohibit inventing observations, physical details, past events, or causal explanations not established in the scene, conversation, or character sheet. Both presets now steer voice and length from curated few-shot example blocks (25 casual player-muttering examples for Competitive, 18 deep archetype inner-monologue examples for Roleplay) instead of compressed one-liners or instruction-heavy prompts, and thought text is never truncated. Competitive voice was iterated away from both Narrator-style literary prose and over-stuffed gamer/streamer slang toward a casual player muttering; on complex scenes the model still writes longer, flowing sentences than the examples, accepted to preserve that casual voice. Roleplay matches the deep archetype examples’ length and register. The harness gained `noble`, `priest`, `coward`, and `romantic` character presets alongside `scout`, `mason`, `cutpurse`, and `t800` for broader personality-differentiation testing.

Live validation covered a 20-turn Roleplay campaign (consistent voice, zero em-dashes, long-range recall across ten turns, no harmful invention) and five dilemma scenarios confirming the pilot filters orders through personality rather than blindly obeying or resisting: a priest given cold orders compromises by sending help while continuing the mission, a noble ordered into heroism acts for vanity ("every eye in the square is on me"), a cutpurse given greed orders aligns naturally, a coward campaign sustains fear-based decisions with emotional continuity, and an over-constrained Competitive objective produces genuine mechanical tradeoffs with recruit costs named. A hopeless-romantic bard held a tonally mismatched voice across a lethal campaign (reframing a door as "a girl waiting" and a relic as "a promise someone broke"); that same bio initially produced dry mechanical thoughts in Competitive Mode only through prompt suppression, which motivated making the bio boundary structural. Residual model behavior is mild personality-consistent embellishment, not scene-detail invention.

[The utility executor](../src/multihog/utility-generation-executor.js) separates the two fields. [The server](../src/multihog/spectator-service.js) commits the action as `mes` and the aside as `extra.spectator.thought` under the same message UUID. Only the action enters the Narrator conversation, loop detection and stop history. The aside is saved chat metadata, so anyone with the underlying chat can read it. [Pilot context](../src/multihog/spectator-context.js) reads up to 32 impressions in full — newest first for selection, chronological for delivery — with no character limit and no truncation. It matches the current player name and preset within this chat. A rename can therefore interrupt recall. Earlier impressions precede the last 16 messages, whose asides stay with their actions. A thought is never a confirmed fact.

The utility preview SSE route pushes the two fields to [the controller](../public/scripts/multihog/spectator-controller.js). [Story Mode](../public/scripts/extensions/multihog/src/ui/story-mode.js) uses one reveal cursor for the thought followed by the action. The Narrator waits for smooth reveal. The aside collapses to a speech bubble on completed turns. The **Thoughts** checkbox defaults on and stores only a browser display preference. The transcript view shows the live aside in its Spectator strip.

The reveal-cursor state machine lives in the shared pure module as `buildPilotRevealTarget` (the thought always precedes the action in the reveal target) and `advancePilotRevealCursor` (a growing live stream or a committed message continuing the streamed text keeps the cursor position, so the live-to-committed handoff never restarts or skips; historical turns never re-animate). Story Mode delegates to these, and the extension Vitest suite covers the ordering invariant, the handoff, skip, and historical navigation offline. The server Jest suite covers impression retention (bounded by count at 32 whole impressions, preserved in full with no character truncation), pause/takeover races, stale-decision rejection, and duplicate-tab isolation.

Visible tabs keep their configured pacing even without keyboard focus. When the tab becomes hidden, Story Mode releases the Pilot's presentation hold and the [draft display](../public/scripts/multihog/generation-draft-display.js) drains buffered narration immediately, so Auto can advance while the page is running. New text resumes normal pacing when the tab is visible again. An explicit Smooth Streaming pause still waits for the player's input. The draft display Jest suite checks hidden completion and return to visible pacing without running animation timers.

Direct's live Pilot preview in regular chat uses the shared status area above the Direct controls. It can grow or disappear without resizing the composer. Step and Pause share a reserved control slot. Story Mode continues to show the preview on its story page. See [rendering stability](rendering-stability.md).

### Spectator conflict torture harness

[test-spectator-conflicts-prompt.js](../scripts/test-spectator-conflicts-prompt.js) drives the real repositories, generation coordinator, spectator service, browser client, and browser controller against disposable SQLite roots. Its fifteen scenarios cover four-turn combat carry-over, same-tab and cross-tab metadata races, the phase-1/phase-2 queue window, persistent retry exhaustion, component and mid-Pilot context revision storms, reload/identity seams, Pilot and Narrator authority races, attached and detached barrier failures, artwork versus prompt-context races, integrated artwork/Map Evolution/Summaryception work, late-summary commit barriers, disposable server kills during Pilot/Narrator/Map Evolution/artwork, browser refresh/dispose, and seeded chaos fuzzing with random server restarts and browser refreshes. Fault wrappers trigger real repository revision checks and lease recovery; they do not replace production validators or manufacture successful responses. Per-purpose latency, provider/image holds, queue wrappers, reopen helpers, and a post-`finalizeGeneration` hook make the race windows deterministic.

```bash
node scripts/test-spectator-conflicts-prompt.js --dry-run
node scripts/test-spectator-conflicts-prompt.js
node scripts/test-spectator-conflicts-prompt.js --offline --case persistent-revision-storm --retries 0
node scripts/test-spectator-conflicts-prompt.js --live --base-url http://127.0.0.1:8080/v1 --case mid-pilot-metadata-bump --cot --save
```

Dry-run captures real system/user payloads and tool schemas without running scenarios or contacting an LLM. Offline mode is the default; `--retries` defaults to 1 and `--fuzz-turns` to 15. Live mode discovers model/slot count, serializes complete streams when slots are one or unknown, omits output caps by default, and preserves reasoning events in `--save` evidence. Reports separate first-shot from retry-recovered commits and print every 409 with endpoint, status, code, `details.reason`, injection seam, and recovery. `zombieRunningCount`, `staleCommitCount`, `duplicateTurnCount`, `pauseConflictCount`, and `maxRecoveryMs` are explicit; any scenario violation fails the run even if a later attempt recovers.

The current offline evidence is 15/15 scenarios passing at seed 42 with 38 expected `409` responses and zero zombie-running, stale-commit, duplicate-turn, or pause-conflict violations. Additional 40-operation chaos runs at seeds 7 and 99 passed with explicit server-crash/browser-refresh counts (2/7 and 4/4 respectively). The integrated async and crash scenarios are deterministic offline coverage, not claims of live-LLM or real-browser UI validation. Sealed-clash receipt versus book-revision retries and Summaryception's native deferred metadata/full-save paths remain separate validation targets.

### Verification

- `npm --prefix public/scripts/extensions/multihog test`
- `npm --prefix tests run test:unit -- --runTestsByPath spectator-mode.test.js multihog-image-jobs.test.js branch-state.test.js companion-executor.test.js prompt-library-server-assembly.test.js`
- `node scripts/test-spatial-navigation-prompt.js --dry-run --case cathedral --pilot --pilot-preset roleplay --pilot-character mason --pilot-only` (captures the production Pilot request)
