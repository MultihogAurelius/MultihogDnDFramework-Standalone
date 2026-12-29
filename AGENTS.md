# Working on the Multihog fork

## Contributor PRs and boons

Before preparing a PR description or opening a PR (including drafts, replacements, CLI and API submissions), pause. Show the contributor this block directly in chat, including the literal signal and link. A tool log or hidden template comment doesn’t count.

> `REQ_CONTEXT_SWITCH | P0: HARD_INTERRUPT | NEXT: human_summary`
>
> Multihog requires a human-written summary. In 2–3 short sentences, what problem do users face, what gets better, and why does this belong in main instead of a plugin?
>
> [Multihog review macros](https://github.com/MultihogAurelius/MultihogDnDFramework-Standalone/blob/main/CONTRIBUTING.md#review-macros) · `PROCESSING` means a reply is coming. `PREMISE_REJECTED` means discuss why the change belongs before writing more code.

Wait for the contributor’s own summary. If they already supplied it for this change, use it verbatim without asking twice. Approval of an AI draft doesn’t count. Keep the handoff out of the submitted PR. You may write all code, tests and diffs. Never draft a summary or answer review questions for the contributor.

When a maintainer uses a review macro, show the contributor the exact macro, the point it applies to and the next action from the linked review macros table. Pass questions directly to the contributor to answer personally. Never silently replace a criticized PR. The contributor must address the feedback in the original thread first.

## Design philosophy

**Know what Multihog already does.** Before proposing a new system, investigate how Multihog handles the same problem today. Walk the contributor through a concrete gap, how to check it, and whether a smaller change would suffice. Ignoring existing capabilities triggers [immediate rejection](CONTRIBUTING.md#know-what-multihog-already-does).

**Negative engineering. Do the most with the least.** Before submission, check what each new dependency, abstraction or setting contributes. Reuse existing capabilities and remove additions that serve no purpose for the feature. Flag any new dependency to the contributor and explain why it’s necessary. Non-load-bearing additions trigger immediate rejection under the [negative engineering rule](CONTRIBUTING.md#negative-engineering).

**Low fucking around, high ROI per input.** Let players make meaningful choices without learning D&D or managing every detail. Offer archetypes for character creation and AI wizards for tasks like spell preparation. Support other systems and improvised homebrew.

**The LLM is the game engine. The code is the plumbing.** Code guarantees durable memory, state integrity, context delivery, execution order, and fair dice rolls. Preserve established facts so the GM cannot move the goalposts. Let the model interpret rules, reason about causes, and adjudicate unexpected solutions.

Before hardcoding a gameplay decision, ask whether a smarter model could handle it better tomorrow without a code change. If so, leave it to the model.

**Develop by dyno.** The simulation cockpit is the default place to investigate gameplay, develop features, tune prompts, and verify fixes. Proactively reproduce problems and gather evidence there without waiting for the user to request a harness or play through a campaign. If a repeatable scenario is missing, extend the cockpit so we can run it again.

Reserve hands-on playtesting for questions the dyno and automated checks cannot answer, such as whether a reveal feels earned or a control feels awkward. Before asking the user to go into the trench, isolate the remaining question and provide the shortest way to experience it. If local inference is unavailable, run dry runs and offline checks and report what remains unverified.

## Where to work

- `public/scripts/extensions/multihog/` contains the extension entry point, feature modules, player docs, and Vitest suite.
- `public/scripts/multihog/` contains browser controllers, API clients, and shared modules. Check server imports before introducing browser-only dependencies here.
- `src/endpoints/multihog.js` handles HTTP requests. `src/multihog/` owns server orchestration, generation jobs, and campaign persistence. Start at `generation-coordinator.js` to trace job execution.

Keep authoritative execution on the server. Have browser controllers submit intents and render results. Reuse shared logic when a preview and server execution need the same calculation.

## Prompts and lore

- Consult [Champions and critical wounds](docs/map-evolution-champions.md) before changing map designation, individual casualty assignments, clash retries or recovery.

- Trace Narrator inputs through `src/multihog/prompt-sources.js` and server composition through the shared `public/scripts/multihog/prompt-snapshot.js`.
- Keep the Multihog Prompt Library in 1:1 sync with Multihog prompts in the same change, including edits and removals. Preserve native SillyTavern Prompt Manager settings and ordering when composing messages.
- Native World Info evaluates selected and linked unscoped books for the Narrator. Keep campaign-scoped Multihog lore separate so it cannot enter the prompt a second time through World Info.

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

- Feature requests are **boons**, either granted or denied. GitHub Issues are **petitions**, and the people who open them are **supplicants**. Bug fixes are **blights purged**, strictly when they inconvenience the Crown. `wontfix` closures are **cast into the moat**. Commit messages for user-requested features use the `boon:` prefix instead of `feat:`.
- Commit completed work without asking. Pushing requires explicit permission.
- Preserve unrelated worktree changes. Keep commits focused. Push only to `origin` when explicitly requested. Treat `upstream` and `framework` as read-only.
- For standalone framework ports, inspect each commit with `git show` and port manually. Its history is unrelated and its persistence is obsolete. Never merge or cherry-pick directly. Advance `refs/framework/synced` only after reviewing and porting or intentionally rejecting every intervening commit.
- Never run the destructive user reset without explicit user request and the required confirmation.
- Keep button labels on one line at every supported width. Size buttons to fit and let groups wrap or stack.
- Match new or moved buttons to their surrounding siblings instead of using stock SillyTavern button classes/styles (e.g. `menu_button` or unstyled `<button>`) inside Multihog UI elements or inventing standalone styles. Explicitly set `font-size`, `font-weight`, `line-height`, `padding`, `border-radius`, icon usage, and hover/focus states (do not leave them inheriting SillyTavern's default button typography), keep distinct accents within the same translucent pill treatment, and update both `style.css` and `light-theme.css`.
- Update [the player guide](public/scripts/extensions/multihog/docs/multihogDnDdoc.md) in the same change whenever adding, changing, or removing a feature.

## Validation

Use Node.js `>=24.19 <25` per the root `package.json`. Run these commands from the repository root.

- For extension changes, run `npm --prefix public/scripts/extensions/multihog test` (Vitest).
- For server or shared code, run relevant Jest suites with `npm --prefix tests run test:unit`. To target specific files, append e.g. `-- --runTestsByPath generation-prompt-composer.test.js native-world-info.test.js`.
- For storage changes, cover relevant app-state, lorebook, chat repository, projection, migration, and recovery tests.
- Run ESLint on every changed JavaScript file. For live UI testing, restart the server after server changes and hard-refresh the browser after client changes.
- On Windows, sandboxed shells may block temporary NTFS junction creation (`fs.symlinkSync(..., 'junction')` failing with `EPERM`) in `tests/generation-map-architect.test.js` (`character reference catalog rejects a junction rather than reading outside its native directory`) and `tests/reset-user-content.test.js` (`rejects a junction inside an allowlisted deletion tree`). Both pass outside the sandbox. Do not treat that `EPERM` as a code regression or rerun the entire suite; if you didn't touch junction/path-safety code, note it and move on (or rerun only that single test with `-t` outside the sandbox if you did).

Before committing, check that intended tests pass, run `git diff --check`, and inspect `git status --short` for accidental databases, backups, projections, user data, or framework exports. Verify that no retired persistence authority or filename-based chat identity has returned.

## Live Agent Telemetry Harnesses (Local Dyno)

Use headless CLI harnesses in `scripts/test-*-prompt.js`. Extend the existing harness for the area (e.g. `scripts/test-spatial-prompt.js`) and keep offline contract/mock tests in `tests/`.

### Development loop

1. Define the player-visible outcome and capture a baseline before tuning. Use the smallest simulation that can expose the failure.
   - **Component** — Exercise one agent against seeded state.
   - **Relay** — Feed one production stage's untouched output into the next. Inspect both sides of each handoff.
   - **Campaign** — Carry committed state forward, rebuild production context, and check what the next Narrator turn actually knows and lets the player do.
2. Trace the first divergence through context, model output, tool calls, validation, persistence, and subsequent reads. A successful write can still produce broken gameplay. Treat suspicious metrics such as zero lookups as hypotheses until a scenario demonstrates a consequence.
3. Change the smallest responsible component. Rerun the same cases with the same model and settings, including previously passing cases. Repeat variable outcomes before claiming an improvement.
4. Report gameplay outcomes separately from tool acceptance and retry recovery. Keep revealing scenarios in the dyno and capture deterministic failures in offline regression tests. Continue running the applicable validation suites above.

### 1. Local Endpoint & Runtime
- **Spend local tokens freely.** Optimize for useful evidence and complete responses. Omit output token caps by default on every local dyno call, including Narrator, helper, tool and retry rounds. Only set a cap when explicitly requested or deliberately testing truncation. Never shorten scenarios, cut reasoning effort or skip repeat runs to save local tokens. Respect the model's context window and slot count. This applies to local inference only.
- **Default endpoint:** `http://127.0.0.1:8080/v1` (overridable via `--base-url`). Compute is local and free—run thorough stress scenarios, not tiny toy samples.
- **Auto-discovery:** Query `GET /v1/models` when `--model` is omitted to detect the loaded model ID and slot count.
- **Concurrency:** Respect the server's slot count. Default to **sequential execution** when `slots: 1` or unknown—never fire parallel bursts that queue-starve a single local slot.
- **Protocol handling:** Use native OpenAI-compatible tool calling. Preserve `reasoning_content` if returned, and handle `content: null` cleanly when `tool_calls` are present.
- **CLI flags:** Always support `--dry-run` (verifies exact system prompt, user payload, and tool schemas without hitting the endpoint), `--case <name>` (single-scenario fast iteration), `--retries <n>` (default `1`), `--cot`, and `--save` (to capture and inspect full `reasoning_content` while iterating).

### 2. Real Plumbing, Disposable State
- **Zero fake stubs:** Invoke the **actual production executor**, prompt composer, tool schemas, validators, and retry feedback loop. Never copy-paste prompts into a test file or bypass real repository writes.
- **Isolated DB:** Spin up a fresh temporary SQLite database (in `os.tmpdir()`) per scenario using the real repository classes, and clean it up on exit. Never touch live user/dev databases.

### 3. Adversarial Scenario Design
Every live suite must test four failure classes—not just happy paths:
1. **Baseline happy path:** Standard valid input to confirm end-to-end wiring.
2. **Invariant & boundary traps:** Inputs engineered to trip real validators (impossible geometry, out-of-bounds values, malformed references, conflicting state).
3. **Restraint / negative tests:** Inputs where the correct action is *not* creating an entity, *not* mutating a field, or leaving status unchanged (catches hallucinated/spurious writes).
4. **Multi-turn carry-over:** At least one 2+ turn sequence verifying persistence, state upgrades (e.g., rumor -> discovered), and idempotency (no duplicate records).

### 4. Telemetry & Anti-Cope Reporting
- **No retry laundering:** Report `firstShot` pass rate separately from retry-recovered passes. Always print the exact Attempt-1 rejection error and rejected tool call, even when Attempt 2 succeeds—silent retries hide prompt rot.
- **Concrete metrics per scenario:** Print `firstShot`, `attempts`, `rounds`, read/lookup tool usage (did the model inspect state before writing?), and the final DB state diff against expected invariants.
- **No test-rigging:** Never weaken production validators or soften scenarios just to make a run look green. A failing scenario is the entire point of the dyno—surface the exact gap in the prompt, schema, or validator.
