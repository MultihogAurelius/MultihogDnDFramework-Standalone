# Working on the Multihog fork

## Design philosophy

**Low fucking around, high ROI per input.** Let players make meaningful choices without learning D&D or managing every detail. Offer archetypes for character creation and AI wizards for tasks like spell preparation. Support other systems and improvised homebrew.

**The LLM is the game engine. The code is the plumbing.** Code guarantees durable memory, state integrity, context delivery, execution order, and fair dice rolls. Preserve established facts so the GM cannot move the goalposts. Let the model interpret rules, reason about causes, and adjudicate unexpected solutions.

Before hardcoding a gameplay decision, ask whether a smarter model could handle it better tomorrow without a code change. If so, leave it to the model.

## Where to work

- `public/scripts/extensions/multihog/` contains the extension entry point, feature modules, player docs, and Vitest suite.
- `public/scripts/multihog/` contains browser controllers, API clients, and shared modules. Check server imports before introducing browser-only dependencies here.
- `src/endpoints/multihog.js` handles HTTP requests. `src/multihog/` owns server orchestration, generation jobs, and campaign persistence. Start at `generation-coordinator.js` to trace job execution.

Keep authoritative execution on the server. Have browser controllers submit intents and render results. Reuse shared logic when a preview and server execution need the same calculation.

## Prompts and lore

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
- Run ESLint on every changed JavaScript file. For live testing, restart the server after server changes and hard-refresh the browser after client changes.
- On Windows, sandboxed shells may block temporary NTFS junction creation (`fs.symlinkSync(..., 'junction')` failing with `EPERM`) in `tests/generation-map-architect.test.js` (`character reference catalog rejects a junction rather than reading outside its native directory`) and `tests/reset-user-content.test.js` (`rejects a junction inside an allowlisted deletion tree`). Both pass outside the sandbox. Do not treat that `EPERM` as a code regression or rerun the entire suite; if you didn't touch junction/path-safety code, note it and move on (or rerun only that single test with `-t` outside the sandbox if you did).

### Live prompt harnesses

- Consolidate live LLM prompt harnesses in `scripts/test-*-prompt.js` (extend the existing file for that area, e.g. `scripts/test-spatial-prompt.js`, instead of scattering one-off scripts). Keep offline contract/mock tests in `tests/`.
- Local OpenAI-compatible endpoint: `http://127.0.0.1:8080/v1`. Query `GET /v1/models` to get the loaded model ID (and check `slots`—run sequentially when `slots: 1`).
- Mirror each real call path's exact system prompt, validate structured outputs with the real server validators where applicable, assert concrete failure modes (hedging, missing fields, hallucinated IDs, contract violations), and support `--dry-run`, `--cot`, and `--save` to capture and inspect full `reasoning_content` while iterating.

Before committing, check that intended tests pass, run `git diff --check`, and inspect `git status --short` for accidental databases, backups, projections, user data, or framework exports. Verify that no retired persistence authority or filename-based chat identity has returned.
