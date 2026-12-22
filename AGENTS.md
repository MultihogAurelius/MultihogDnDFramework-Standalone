# Working on the Multihog Fork

## Principal Design Philosophy
**Low fucking around, high ROI per input.** During play, the user is not to fiddle with menus such as manually preparing spells from complete D&D references. Instead, such operations are done through AI wizards. The program must leverage AI where possible instead of putting the user through manual, microscopic knob-tweaking. Similarly, character creation is rough and archetype-based instead of playing Pathfinder: Kingmaker. Inherent model knowledge and intelligence is leveraged to provide ready-made, streamlined options to the user. The assumption is that anyone can use the program without knowing anything about D&D, and the program must be flexible beyond D&D, with the plugged-in model improvising any amount of homebrew.

The program offers deep mechanics but expects very little D&D domain knowledge. AI carries that load for the user.

### The water in the pipes

**The LLM is the game engine. The code is the plumbing.** As models improve, the water in the pipes gets better. A hardcoded adjudication rule stays exactly as clever as the day we wrote it. If we force every interaction through a fixed set of inputs and outcomes, that rule becomes the ceiling on what even a much stronger model can do.

Use deterministic code for guarantees even an ideal GM would need, such as durable memory, state integrity, context delivery, execution order, and fair dice rolls. Give the LLM the established facts and let it reason about causes, interpret rules, and adjudicate unfamiliar interactions. Preserve facts so the GM cannot quietly move the goalposts. Leave room for players to solve problems in ways no developer anticipated.

Before hardcoding a gameplay decision, ask whether a smarter model could handle it better tomorrow without a code change. If it could, keep that decision with the model. Design the plumbing so upgrading the model upgrades the game.

## Repository structure

This repository is a SillyTavern fork with Multihog integrated under:

`public/scripts/extensions/multihog/`

Git remotes have distinct purposes:

- `origin` — the Multihog SillyTavern fork.
- `upstream` — upstream SillyTavern; read-only.
- `framework` — the standalone live Multihog framework; read-only.

The standalone framework has unrelated Git history and stores extension files at its repository root. Do not merge or cherry-pick `framework/main` directly into this repository. Inspect its commits and port relevant changes into `public/scripts/extensions/multihog/`.

The standalone framework still contains the obsolete persistence architecture. Never copy persistence-related changes blindly.

## Framework synchronization

This clone may contain these local Git commands:

- `git framework-fetch` — fetch the live framework.
- `git framework-updates` — list live commits after the synchronization marker.
- `git framework-stat` — summarize pending live changes.
- `git framework-diff` — inspect their aggregate patch.
- `git framework-mark` — mark the entire current live head as incorporated.

The synchronization marker is `refs/framework/synced`.

Never advance it until every intervening commit has been reviewed and either ported or intentionally rejected. To mark a specific commit instead of the current head:

`git update-ref --create-reflog refs/framework/synced <commit>`

If the remote is missing, recreate it as read-only:

`git remote add framework https://github.com/MultihogAurelius/SillyTavern-MultihogDnDFramework.git`

`git config remote.framework.pushurl DISABLED`

Review live commits individually with `git show <commit>`. Port their functional and prompt changes manually, adapting paths and retaining this fork’s SQLite architecture.

## Storage architecture

Multihog uses one authoritative SQLite database per user. Stage 1D component writers take explicit values, targets, and expected revisions. See the [acceptance matrix](docs/stage1d-acceptance-matrix.md) for verification status and [snapshot API retirement](docs/stage1d-snapshot-api-retirement.md) for the current write contracts.

Preserve these rules:

- SQLite is the sole live authority for Multihog state, chats, lorebooks, scopes, and bounded histories.
- Native JSONL chat files and `worlds/*.json` lorebooks are generated compatibility projections, not writable authorities.
- Do not restore full-state persistence through `settings.json`, IndexedDB checkpoints, A/B files, localStorage recovery records, or competing “richest state wins” logic.
- Browser storage may hold approved UI state and unacknowledged chat mutation envelopes, but never acknowledged campaign snapshots.
- Do not reintroduce `chatStates`, `_persistence`, projection ownership stamps, memo timestamps, snapshot histories, or old recovery heuristics.
- Keep receipts, histories, transcripts, WAL growth, and backups bounded.
- Preserve unknown JSON fields and extension metadata when normalizing or projecting records.

## Plain-text memo

**Strict in what we instruct, tolerant in what we accept, precise in what we modify.**

The memo is the character sheet. Keep it readable and freely editable as plain text. Players can add custom fields, rules, and annotations without registering them or editing JSON.

- Never require memo contents to match a schema or pass a parser before players can edit or save them. Keep SQLite as the sole storage authority and preserve all revision checks.
- Automated edits may use recognizable patterns. Change only the intended value and preserve all other text and formatting. For example, spending a spell slot changes only the available count in the intended caster’s spell level line.
- If an automated edit cannot identify a unique target, leave the text intact, report the skipped edit, and keep manual editing available.

## Chat identity and safety

A chat’s immutable UUID is its identity. Its display name is mutable metadata.

- Never use filenames, display names, timestamps, array indexes, or slugs as chat identity.
- Renaming a chat must not rekey campaign state, lore scopes, vectors, maps, portraits, prompts, branches, or Companion state.
- Copies and branches receive new chat and message UUIDs.
- Existing chat writes require a chat ID, expected revision, mutation ID, and valid load token.
- Revision conflicts fail closed with `409`; never introduce last-write-wins behavior.
- A failed chat load must never become an empty loaded chat.
- Never create or save a greeting after a load failure.
- Emptying or permanently deleting a chat requires an explicit operation.
- Preserve pending mutations until acknowledged or explicitly reviewed.

The central safety invariant is: an older, delayed, failed, or misdirected save must never overwrite a newer chat.

## Startup ordering

Native settings and Multihog state finish bootstrapping at different times. Defer startup writes until the required state is ready. Keep pending writes available for retry after a genuine failure. Avoid waiting inside extension initialization when that would block native settings from becoming ready. Controllers own debounce and retry for their component writes.


## SQLite and projection rules

- Use `node:sqlite`; do not add `better-sqlite3`.
- Use foreign keys, WAL, defensive mode, a busy timeout, bounded journals, and the configured durability level.
- Serialize writes per user and use explicit `BEGIN IMMEDIATE`, `COMMIT`, and `ROLLBACK`.
- Do not place asynchronous yield points inside database transactions.
- Keep immutable IDs immutable and never reuse allocated numeric lore IDs.
- Maintain FTS through database triggers and provide integrity verification/rebuild paths.
- Write projections atomically after authoritative commits.
- Retain dirty flags and deletion tombstones until projection reconciliation succeeds.
- Projection failure may degrade compatibility output but must not replace or roll back authoritative SQLite data.

## Working practices

- Preserve unrelated user changes in a dirty worktree.
- Do not run the destructive user reset unless the user explicitly requests it with the required confirmation.
- Back up and verify databases before migrations.
- Do not silently discard malformed or ambiguous legacy data; record it as a migration issue or recovery artifact.
- Prefer focused commits with clear messages.
- Do not push unless explicitly requested.
- Server-side changes require a server restart for live testing. Client-only changes normally require a hard browser refresh.
- Keep button labels on one horizontal line at every supported width. Size each button to fit its label, and let button groups wrap or stack on narrow screens.
- Document every new Multihog feature in `public/scripts/extensions/multihog/docs/multihogDnDdoc.md`. When changing or removing an existing feature, update that document to reflect its current behavior in the same change.
- Wire every added prompt into the Prompt Library in the same change. Keep the Prompt Library in 1:1 sync with the actual prompts, including additions, changes, and removals.

## Validation

For Multihog extension changes, run:

`cd public/scripts/extensions/multihog`

`npm test`

Run ESLint on every changed JavaScript file. For storage changes, also run the relevant app-state, lorebook, chat repository, projection, migration, and recovery tests.

Before committing, verify:

- `git diff --check`
- The intended tests pass.
- The working tree contains no accidental database, backup, projection, user-data, or framework-export files.
- No retired persistence authority or filename-based chat identity has been reintroduced.
