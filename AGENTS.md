# Working on the Multihog fork

## Contributor PRs and boons

Before preparing a PR description or opening a PR (including drafts, replacements, CLI and API submissions), pause. Ask the contributor directly in chat for a human-written summary. A tool log or hidden template comment doesn’t count.

> Multihog requires a human-written summary. In 2–3 short sentences, what problem do users face, what gets better, and why does this belong in main instead of a plugin?

Wait for the contributor’s own summary. If they already supplied it for this change, use it verbatim without asking twice. Approval of an AI draft doesn’t count. Keep the handoff out of the submitted PR. You may write all code, tests and diffs. Never draft a summary or answer review questions for the contributor.

Pass questions directly to the contributor to answer personally. Never silently replace a criticized PR. The contributor must address the feedback in the original thread first.

## Design philosophy

**Next simulation priority.** Build the [GM Arena](docs/gm-arena.md) first. Consult it for contested locations, command authority and blind adjudication. Start with one isolated round, fixed forces, two commander GMs, an open forum and an impartial referee. Keep live world integration and army drafting out of the first slice.

Consult the [Map Evolution Forum](docs/map-evolution-forum.md) before changing cross-site GM communication, faction dispatches or forum visibility. Preserve the three-site baseline and paired knowledge-leakage tests. The Writers’ Room is implemented for independent simulations. Campaign activation and other channels remain proposals independent of World Currents.

**Spatial work.** Consult [Spatial authority and the Cathedral of Ash benchmark](docs/spatial-authority-and-dungeon-benchmark.md) before changing Narrator map access, occupancy, footer authority or spatial evaluation. The default Diablo Bootleg campaign is the end-to-end benchmark. The plan distinguishes proposed work from shipped behavior.

Use the [spatial implementation handoff](docs/spatial-authority-and-dungeon-benchmark.md#implementation-progress-and-handoff) to resume the next slice with the current evidence and pending checks. Its [file map](docs/spatial-authority-and-dungeon-benchmark.md#files-for-the-next-slice) points to committed occupancy, reconciliation, shadow judgment, Narrator previews, prompt guidance, and benchmark coverage.

After spatial integration, follow the [autonomous optimization and QA loop](docs/spatial-authority-and-dungeon-benchmark.md#5-autonomous-optimization-and-qa-after-implementation). Diagnose the first divergence, test structural changes independently and verify the winning design on fresh campaigns.

**Multihog is a world simulator. Playing an RPG is one way to use it.** Treat creating a world, observing and shaping its history, and living in it as a character as equally important ways to use the same persistent world. Design new simulation features so time can advance without a player character, player action, chat message, or Narrator turn. Make changes and their causes easy to inspect while preserving what characters can discover in play. See [World simulation and scenario authoring](docs/world-simulation-and-scenario-authoring.md).

> **Could you generate a world on Friday evening, leave it running over the weekend, and be genuinely excited on Monday morning to find out what happened?**

**Know what Multihog already does.** Before proposing a new system, investigate how Multihog handles the same problem today. Walk the contributor through a concrete gap, how to check it, and whether a smaller change would suffice. Ignoring existing capabilities triggers [immediate rejection](CONTRIBUTING.md#know-what-multihog-already-does).

**Negative engineering. Do the most with the least.** Before submission, check what each new dependency, abstraction or setting contributes. Reuse existing capabilities and remove additions that serve no purpose for the feature. Flag any new dependency to the contributor and explain why it’s necessary. Non-load-bearing additions trigger immediate rejection under the [negative engineering rule](CONTRIBUTING.md#negative-engineering).

**Keep the architecture understandable to the maintainer.** The maintainer should be able to mentally walk through the system end to end without reading code. Before making a major architectural change, explain the design directly in chat in plain, high-level language. Describe what happens today, where it breaks down, what you propose, and why the added complexity is worth it. Surface the simplest viable alternative and its trade-offs.

Walk through one concrete example from start to finish. Explain who makes each decision, what each participant knows, what gets remembered, and what happens if a step fails or is retried. For example, follow a raiding party from departure through battle and return, including what happens if the simulation stops just after the dice are rolled. After implementation, explain what actually changed and any remaining limitations. The explanation must stand on its own without code snippets, function names, file links or test results. If the design is hard to explain, look for a simpler one.

**Prioritize reliable architecture over fewer API calls.** Never combine independent tasks solely to save an inference call. When tasks need separate validation, retries or recovery, give them independent execution paths even if that costs more. For example, a failed Writers’ Room post should be retryable without rerunning a successful map evolution. Verify failure isolation, then optimize cost and latency without sacrificing it. Respect explicit budgets and provider permissions.

**Low fucking around, high ROI per input.** Let players make meaningful choices without learning D&D or managing every detail. Offer archetypes for character creation and AI wizards for tasks like spell preparation. Support other systems and improvised homebrew.

**The LLM is the game engine. The code is the plumbing.** Code guarantees durable memory, state integrity, context delivery, execution order, and fair dice rolls. Preserve established facts so the GM cannot move the goalposts. Let the model interpret rules, reason about causes, and adjudicate unexpected solutions.

Before hardcoding a gameplay decision, ask whether a smarter model could handle it better tomorrow without a code change. If so, leave it to the model.

**Keep the GM's action space open.** Never turn Multihog into a fixed set of video game mechanics with the LLM supplying flavor text. The GM must be able to establish a development no developer anticipated, preserve it in ordinary text and reason from it on later turns. An absent tool, enum value or registered skill must never by itself make a fictional action impossible.

- **Don't mistake mechanical complexity for simulation depth.** A village facing famine does not justify a universal food economy. Mandatory production, consumption and supply ticks force every world to spend attention on logistics and require coded exceptions for undead villagers or a spring that cures hunger. Let the GM decide when food matters and what follows. Preserve the facts it establishes.
- **Don't build one backend function per fictional action.** Poisoning a well, teaching a craft or brokering a truce should work through ordinary world updates. Prefer general capabilities such as recalling evidence, transferring membership or rolling against a GM-chosen DC. Keep established combat results, travel constraints and identity guarantees binding.
- **Offload bookkeeping without taking over judgment.** Code can remember which forty spearmen survived and summarize their experience. The GM decides why they desert and what their experience means here. Prefer compact summaries when they reliably supply the context the GM needs.
- **Before proposing a new deterministic rule**, show a concrete failure, explain why better context or a general operation cannot fix it, and identify which future choices the rule would foreclose. Test an unexpected but plausible solution. If it needs a new action handler just to become possible, reconsider the design.

**Use the CLI dyno only for simulation-layer runtime verification.** Use it to examine world state evolution, simulation depth, causal behavior, and agent behavior over time. Do not use dynos to test UI elements, workflows, layout, or interaction feel. The only permitted browser check is to load the page and read the console for startup errors. This check is optional. Never interact with the UI, manually or through automation. Do not click buttons, type, scroll, navigate through workflows, take screenshots, or inspect layouts. A clean console establishes only that no startup errors were observed.

Follow the [dyno playbook](#simulation-telemetry-harnesses-local-dyno). A direct request to run a dyno, gather simulation telemetry or perform adversarial simulation QA already authorizes local runs for that task. For ordinary feature work, ask case by case before adding live dyno testing. Keep running the automated validation suites below.

## Where to work

Consult [Direct mode](docs/spectator-mode.md) before changing [Play and Direct setup](docs/spectator-mode.md#play-and-direct), delegated player turns, [Pilot thoughts and memory](docs/spectator-mode.md#pilot-thoughts), live spectator controls, visibility boundaries, or handoff between a human and an AI player. First-release single-seat Direct mode is shipped; multiplayer seats, unattended background play, automated batch playtesting, and dedicated debrief remain proposals.

- `public/scripts/extensions/multihog/` contains the extension entry point, feature modules, player docs, and Vitest suite.
- `public/scripts/multihog/` contains browser controllers, API clients, and shared modules. Check server imports before introducing browser-only dependencies here.
- `src/endpoints/multihog.js` handles HTTP requests. `src/multihog/` owns server orchestration, generation jobs, and campaign persistence. Start at `generation-coordinator.js` to trace job execution.
- For world-library export, import, launch, saved-world selection, and independent simulation, consult [living world library](docs/living-world-library.md). It records the shipped workflows, simulation activity indicator, recovery contracts, and remaining validation scope.
- For Instant Action Simple and Advanced modes, fresh campaign settings and the saved-world launch pipeline, consult [create-adventure plan](docs/create-adventure-plan.md). It covers independent campaign lore, character creation, Companion openings, inline review, and the shipped saved-world lock that takes world-creation fields away when a saved world is loaded.
- Consult [visual simulation history and map replay](docs/visual-simulation-history.md) before changing Chronicle controls or prose, entity history, recorded evidence, map replay, or player-visible activity. See [map events and synchronized captions](docs/visual-simulation-history.md#map-events-and-synchronized-captions) for replay timing, recorded map anchors, and how the Visualization Agent's captions cite tick evidence.

- Consult [rendering stability during background work](docs/rendering-stability.md) before changing generation presentation, terminal rendering, or committed lifecycle refresh routing.

Keep authoritative execution on the server. Have browser controllers submit intents and render results. Reuse shared logic when a preview and server execution need the same calculation.

## Prompts and lore

- Consult [location tiers and World Map distance presentation](docs/Multihog%20location%20tiers%20and%20world%20maps.md#shipped-distance-presentation) when changing map units, Narrator geography, or travel result presentation.
- Consult [Champions and critical wounds](docs/map-evolution-champions.md) before changing map designation, individual casualty assignments, clash retries or recovery.

- Trace Narrator inputs through `src/multihog/prompt-sources.js` and server composition through the shared `public/scripts/multihog/prompt-snapshot.js`.
- Keep the Multihog Prompt Library in 1:1 sync with Multihog prompts in the same change, including edits and removals. Preserve native SillyTavern Prompt Manager settings and ordering when composing messages.
- Native World Info evaluates selected and linked unscoped books for the Narrator. Keep campaign-scoped Multihog lore separate so it cannot enter the prompt a second time through World Info.
- Consult [permanent Location Overview updates](docs/lorebook-permanent-location-updates.md) when changing Lorebook Agent field permissions, Map Evolution reviews, or the Lantern Inn dyno.
- Consult the [staged Map Evolution plan and dynos](docs/map-evolution-entity-xp-spec.md#9-staged-delivery-and-dynos) before changing group identity, travel membership, autoresolve, entity XP or optional Agentic tools. Measure Standard cost and simulation consequences at every stage. These proposals are separate from shipped Champions and Narrator-judged party XP.

## Storage and writes

Use one authoritative `node:sqlite` database per user for Multihog state, chats, lorebooks, scopes, and histories.

- Component writers take explicit values, targets, and expected revisions. Never restore whole-state saves, competing recovery sources, or “richest state wins” logic. See [retired snapshot APIs](docs/stage1d-snapshot-api-retirement.md).
- Browser storage may hold approved UI state and unacknowledged chat mutation envelopes only. Never persist acknowledged campaign snapshots there or in `settings.json`.
- Enable foreign keys, WAL, defensive mode, a busy timeout, and configured durability. Bound journals, receipts, histories, transcripts, and backups.
- Serialize writes per user. Use explicit `BEGIN IMMEDIATE`, `COMMIT`, and `ROLLBACK` without asynchronous yields inside transactions.
- Preserve immutable IDs, unknown JSON fields, and extension metadata. Never reuse allocated numeric lore IDs. Maintain FTS through triggers with integrity checks and rebuild paths.
- Generate native chat JSONL and `worlds/*.json` atomically after commit. Never treat projections as writable authorities. On failure, retain dirty flags and deletion tombstones until reconciliation succeeds. Never roll back or replace committed data.
- Back up and verify databases before migrations. Record malformed or ambiguous legacy data as migration issues or recovery artifacts.

Native settings and Multihog state become ready separately. Defer writes until their dependencies are ready without blocking native startup inside extension initialization. Controllers own debounce and retry. Retain failed writes for retry.

## Plain-text memo

**Strict in what we instruct, tolerant in what we accept, precise in what we modify.**

The memo is the character sheet. Keep it readable and freely editable as plain text. Players can add custom fields, rules, and annotations without registering them or editing JSON.

- Never require memo contents to match a schema or pass a parser before players can edit or save them. Preserve revision checks.
- Automated edits may use recognizable patterns. Change only the intended value and preserve all other text and formatting. For example, spending a spell slot changes only the available count in the intended caster’s spell level line.
- If an automated edit cannot identify a unique target, leave the text intact, report the skipped edit, and keep manual editing available.

## Chat identity and safety

A chat’s immutable UUID is its identity. Its display name is mutable metadata.

- Never use filenames, display names, timestamps, array indexes, or slugs as chat identity.
- Renaming a chat must not rekey campaign state, lore scopes, vectors, maps, portraits, prompts, branches, or Companion state.
- Copies and branches receive new chat and message UUIDs.
- Existing chat writes require a chat ID, expected revision, mutation ID, and valid load token.
- Revision conflicts fail closed with `409`. Never introduce last-write-wins behavior.
- A failed chat load must never become an empty loaded chat.
- Never create or save a greeting after a load failure.
- Emptying or permanently deleting a chat requires an explicit operation.
- Preserve pending mutations until acknowledged or explicitly reviewed.

An older, delayed, failed, or misdirected save must never overwrite a newer chat.

## Working practices

- When presenting options or asking the user to choose, always give a clear recommendation and briefly explain why.
- Feature requests are **boons**, either granted or denied. GitHub Issues are **petitions**, and the people who open them are **supplicants**. Bug fixes are **blights purged**, strictly when they inconvenience the Crown. `wontfix` closures are **cast into the moat**. Commit messages for user-requested features use the `boon:` prefix instead of `feat:`.
- Commit completed work without asking. Pushing requires explicit permission.
- Preserve unrelated worktree changes. Keep commits focused. Push only to `origin` when explicitly requested. Treat `upstream` and `framework` as read-only.
- For standalone framework ports, inspect each commit with `git show` and port manually. Its history is unrelated and its persistence is obsolete. Never merge or cherry-pick directly. Advance `refs/framework/synced` only after reviewing and porting or intentionally rejecting every intervening commit.
- Never run the destructive user reset without explicit user request and the required confirmation.
- Keep button labels on one line at every supported width. Size buttons to fit and let groups wrap or stack.
- Whenever adding a visible live stream (e.g., chain of thought, model output, or activity feed), push updates in real time (e.g., Server-Sent Events) and render them via `requestAnimationFrame` (~60Hz)—never poll SQLite/HTTP on multi-second intervals for streaming text.
- Match new or moved buttons to their surrounding siblings instead of using stock SillyTavern button classes/styles (e.g. `menu_button` or unstyled `<button>`) inside Multihog UI elements or inventing standalone styles. Explicitly set `font-size`, `font-weight`, `line-height`, `padding`, `border-radius`, icon usage, and hover/focus states (do not leave them inheriting SillyTavern's default button typography), keep distinct accents within the same translucent pill treatment, and update both `style.css` and `light-theme.css`.
- Update [the player guide](public/scripts/extensions/multihog/docs/multihogDnDdoc.md) in the same change whenever adding, changing, or removing a feature.

## Agent documentation

- Before changing a feature, read its linked documentation and check `docs/` for relevant plans.
- When implementing a plan, update its original file in `docs/` in the same change. Describe the behavior that shipped, where the code lives, which constraints matter and how to verify it. Clearly separate unfinished proposals from implemented behavior.
- Add a descriptive relative Markdown link to that document in the relevant section of this `AGENTS.md`, with a short note explaining when to consult it. Keep the link and document current as the feature changes. Leave completed plans in place so existing references keep working.

## Validation

Use Node.js `>=24.12 <25` per the root `package.json`. Run these commands from the repository root.

- For extension changes, run `npm --prefix public/scripts/extensions/multihog test` (Vitest).
- For server or shared code, run relevant Jest suites with `npm --prefix tests run test:unit`. To target specific files, append e.g. `-- --runTestsByPath generation-prompt-composer.test.js native-world-info.test.js`.
- For storage changes, cover relevant app-state, lorebook, chat repository, projection, migration, and recovery tests.
- Run ESLint on every changed JavaScript file.
- On Windows, sandboxed shells may block temporary NTFS junction creation (`fs.symlinkSync(..., 'junction')` failing with `EPERM`) in `tests/generation-map-architect.test.js` (`character reference catalog rejects a junction rather than reading outside its native directory`) and `tests/reset-user-content.test.js` (`rejects a junction inside an allowlisted deletion tree`). Both pass outside the sandbox. Do not treat that `EPERM` as a code regression or rerun the entire suite; if you didn't touch junction/path-safety code, note it and move on (or rerun only that single test with `-t` outside the sandbox if you did).

Before committing, check that intended tests pass, run `git diff --check`, and inspect `git status --short` for accidental databases, backups, projections, user data, or framework exports. Verify that no retired persistence authority or filename-based chat identity has returned.

## Simulation Telemetry Harnesses (Local Dyno)

### Start from the request

Infer the target from the request, current change and feature docs. State the behavior under test and what observation would disprove it. Choose the harness, fixtures and metrics yourself.

- **Make a dyno.** Extend the closest production path below with named, repeatable cases. Add a script only for a distinct execution path. Verify case selection, dry output, failure reporting and cleanup. Document a runnable example and register it here. A build-only request stops at offline verification unless live evaluation was also requested.
- **Gather telemetry.** Measure the unchanged baseline first. Capture what the model received, what it did, what committed and what the next step saw. Add missing observations at the narrowest boundary. Leave production behavior unchanged for measurement-only requests.
- **Do adversarial QA.** Exercise all four scenario classes below. Pair cases differing in one meaningful fact. For example, burn the Lantern Inn in one world and leave it intact in another. Check the Overview after a quiet tick and what a later visitor can learn. Allow plausible variation while enforcing established facts. Reduce failures to replayable cases.
- **Fix or optimize.** Follow the development loop below. Compare one change at a time and confirm improvements on fresh scenarios. For diagnosis alone, report the smallest supported fix and stop before tuning.

### Choose the entry point

**Keep this inventory current.** Whenever you add, rename, move, retire or change how a simulation harness is used, update this table, affected examples and linked docs in the same commit. Before committing, compare the table with the runnable simulation scripts in [scripts/](scripts/), including entry points outside the `test-*-prompt.js` naming pattern. Verify each affected link, flag and default against the script. Keep proposed harnesses separate until they run.

Run from the root with Node 24.12 or later within 24.x. Inspect the script's argument parser and case registry for defaults, fixture requirements, provider and output location. Some defaults run entire suites.

| Simulation question | Script | Save syntax |
| --- | --- | --- |
| World Map, Lorebook Agent, permanent Overview or Narrator relay | [Spatial](scripts/test-spatial-prompt.js) | `--save <path>` |
| Hosted occupancy, Pilot decisions or Cathedral campaigns | [Navigation](scripts/test-spatial-navigation-prompt.js) | `--save` |
| Shadow judgments compared with recorded footers | [Shadow replay](scripts/test-shadow-spatial-prompt.js) | `--save` |
| Map Evolution transit, sieges, champions or progression | [Transit](scripts/test-transit-prompt.js) | `--save <path>` |
| Independent Writers’ Room delivery, retention and scope | [Forum](scripts/test-evolution-forum.js) | `--save <path>` |
| Map Evolution history compression and detail retention | [Compression](scripts/test-compress-prompt.js) | `--save <path>` |
| Chronicle context budgets and future evidence exclusion | [Chronicle budgets](scripts/test-chronicle-budgets.js) | `--save <path>` |
| Character creation under active world constraints | [Character creation](scripts/test-character-creation-prompt.js) | `--save <path>` |
| Expiring combat effects and surviving conditions | [Tracker status](scripts/test-tracker-status-prompt.js) | `--save <path>` |
| Direct mode conflicts, stalls or handoff recovery | [Spectator conflicts](scripts/test-spectator-conflicts-prompt.js) | `--save` |
| Party strength, attrition and campaign completion | [Campaign balance](scripts/test-campaign-balance-prompt.js) | `--save` |
| Isolated two-commander arena, blind referee and forum isolation | [GM Arena](scripts/test-gm-arena.js) | `--save <path>` |
| Experimental two-agent Map Evolution reconciliation with foreign mandates | [GM Reconciliation](scripts/test-gm-reconciliation.js) | `--save <path>` |

Consult [the spatial navigation dyno](docs/spatial-navigation-dyno.md) when [comparing Pilot decisions](docs/spatial-navigation-dyno.md#spectator-pilot-decisions) or testing hosted-map occupancy, Narrator Location repair, relay consistency, or duplicate-map prevention.

Consult the [Direct conflict torture harness](docs/spectator-mode.md#spectator-conflict-torture-harness) when changing Spectator revision checks, authority transitions, Pilot/Narrator attachment recovery, or browser stall handling. It exercises the real server and browser controller stack against disposable databases.

Consult [the campaign-balancing dyno](docs/campaign-balance-dyno.md) when evaluating whether shipped campaign content is appropriately tuned for a given party power level — completion rates, HP attrition, resource depletion, recruitment outcomes, and resting pressure across party sizes and archetypes. The running [campaign balancing log](docs/campaign-balance-log.md) records experimental conditions, results, identified problems, changes, and rejected approaches for the Cathedral of Ash balance effort.

Consult the [causal divergence dyno assignment](docs/causal-divergence-dyno.md) when building the independent Diablo Bootleg world-history benchmark or comparing local and OpenRouter simulation cohorts.

Consult [Forum verification](docs/map-evolution-forum.md#offline-verification) for quiet and contested baseline cases and scripted room cases. Run `node scripts/test-evolution-forum.js --dry-run` for the offline suite.

### Run and verify

Pick the relevant command. These examples show prompt inspection, a deterministic state check and repeated local evaluation respectively.

```sh
node scripts/test-spatial-prompt.js --dry-run --case overview_lantern_inn
node scripts/test-transit-prompt.js --suite mechanical
node scripts/test-spatial-prompt.js --case overview_lantern_inn --runs 2
```

1. **Preflight.** Inspect the dry request or replay contract for fixture facts, visibility, tools and stage selection. A dry run establishes only the checks it executes.
2. **Offline.** Run applicable deterministic controls and regression tests. Spectator conflicts defaults to a scripted provider with real controller and server logic. Use `--live` for inference. Keep controller checks headless. Never drive the UI.
3. **Live.** Default to local inference within the authorized scope. Hosted calls require explicit authorization. If local inference is unavailable, report the error, complete dry and offline checks and identify untested claims. Never silently switch providers.
4. **Inspect.** Read per-case evidence even on exit code zero. Check for empty selections, skipped stages, fallback providers, partial runs and unexpected retries. Replay suspicious cases in isolation before explaining their cause.

### Development loop

1. Define the simulation behavior to evaluate and capture a baseline before tuning. Use the smallest simulation that can expose the failure.
   - **Component** — Exercise one simulation agent against seeded world state and inspect its decisions and resulting state changes.
   - **Relay** — Feed one production simulation stage's untouched output into the next. Inspect whether causes and state survive each handoff.
   - **World / campaign** — Advance committed world state across multiple steps, rebuild production context, and check whether events, relationships, and consequences persist and shape later behavior. This must not depend on UI interaction or a player action when the behavior under test is autonomous simulation.
2. Trace the first divergence through simulation context, model output, tool calls, validation, persistence, and subsequent state reads. A successful write can still produce shallow, incoherent, or non-durable world behavior. Treat suspicious metrics such as zero lookups as hypotheses until a scenario demonstrates a simulation consequence.
3. Change the smallest responsible component. Rerun the same cases with the same model and settings, including previously passing cases. Repeat variable outcomes before claiming an improvement.
4. Report world and agent behavior separately from tool acceptance and retry recovery. Keep simulation-revealing scenarios in the dyno and capture deterministic failures in offline regression tests. Continue running the applicable validation suites above.

### Standards for new and extended harnesses

Existing scripts vary. Compression has no `--retries` option. Check the table for save syntax and inspect the actual artifact before assuming which fields it contains.

#### Local endpoint and runtime
- **Spend local tokens freely.** Optimize for useful evidence and complete responses. Omit output token caps by default on every local dyno call, including Narrator, helper, tool and retry rounds. Only set a cap when explicitly requested or deliberately testing truncation. Never shorten scenarios, cut reasoning effort or skip repeat runs to save local tokens. Respect the model's context window and slot count. This applies to local inference only.
- **Default endpoint:** `http://127.0.0.1:8080/v1` (overridable via `--base-url`). Compute is local and free—run thorough stress scenarios, not tiny toy samples.
- **Auto-discovery:** Query `GET /v1/models` when `--model` is omitted to detect the loaded model ID and slot count.
- **Concurrency:** Respect the server's slot count. Default to **sequential execution** when `slots: 1` or unknown—never fire parallel bursts that queue-starve a single local slot.
- **Protocol handling:** Use native OpenAI-compatible tool calling. Preserve `reasoning_content` if returned, and handle `content: null` cleanly when `tool_calls` are present.
- **CLI flags:** Always support `--dry-run` (verifies exact system prompt, user payload, and tool schemas without hitting the endpoint), `--case <name>` (single-scenario fast iteration), `--retries <n>` (default `1`), `--cot`, and `--save` (to capture and inspect full `reasoning_content` while iterating).

#### Production execution and disposable state
- **Live execution.** Invoke the **actual production executor**, prompt composer, tool schemas, validators, and retry feedback loop. Never copy-paste prompts into a test file or bypass real repository writes.
- **Isolated DB:** Spin up a fresh temporary SQLite database (in `os.tmpdir()`) per scenario using the real repository classes, and clean it up on exit. Never touch live user/dev databases.

#### Adversarial scenario design
Every live simulation suite must test four failure classes—not just happy paths:
1. **Baseline happy path:** Standard valid input to confirm end-to-end wiring.
2. **Invariant & boundary traps:** Simulation conditions engineered to trip real validators or expose broken dynamics (impossible geometry, out-of-bounds values, malformed references, conflicting state).
3. **Restraint / negative tests:** Conditions where the correct simulation outcome is *not* creating an entity, *not* mutating a field, or leaving status unchanged (catches hallucinated or spurious world changes).
4. **Multi-step carry-over:** At least one 2+ step sequence verifying world-state persistence, meaningful state progression (e.g., rumor -> discovered), and idempotency (no duplicate records).

#### Telemetry and reporting
- **No retry laundering:** Report `firstShot` pass rate separately from retry-recovered passes. Always print the exact Attempt-1 rejection error and rejected tool call, even when Attempt 2 succeeds—silent retries hide prompt rot.
- **Concrete metrics per scenario:** Print `firstShot`, `attempts`, `rounds`, relevant state-read/lookup usage, and the final DB state diff against expected simulation behavior and invariants. Include observations of behavior quality or depth that the state diff alone cannot establish.
- **No test-rigging:** Never weaken production validators or soften simulation scenarios just to make a run look green. A failing scenario is the point of the dyno—surface the exact gap in simulation context, behavior, persistence, prompt, schema, or validator.

### What to deliver

- **Reproduction.** Record revision and relevant working changes, exact commands without credentials, mode, model and settings, fixture, seed where supported, repetitions and artifact paths. Use fresh output paths. Keep raw traces local and out of commits. Preserve pre-existing evidence.
- **Results.** Give counts and denominators by case and mode. Separate first-attempt success, retry recovery, unresolved failures, skips and infrastructure errors. Count independent runs separately from retries. A quiet tick can pass restraint while contributing zero model attempts. Report campaign outcomes per run separately from individual tool calls.
- **Diagnosis.** Show expected and observed behavior, the earliest divergence, concrete before/after state and downstream consequences. Distinguish observations from hypotheses. Include counterexamples and uncertainty. Mark missing metrics unmeasured.
- **Verification.** List checks run, what remains unverified and the next discriminating experiment if needed. For code changes include applicable suites and lint from [Validation](#validation). Preserve deterministic regressions in automated tests and simulation scenarios in the dyno.
