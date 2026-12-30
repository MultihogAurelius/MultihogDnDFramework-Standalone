# SillyTavern Native Menu Adversarial QA Report

- **Report date:** 2026-12-30 (UTC)
- **Repository:** Multihog
- **QA branch:** `feature/granular-map-editor`
- **Result:** 12 confirmed defect/risk areas; no product fixes applied
- **Method:** Interactive Playwright QA against a disposable local SillyTavern source tree and data root
- **Authorization:** Interactive UI QA was explicitly requested for this session
- **Documentation-time checkout:** `cbbe39c5ddbb8d26ea0feab23fea4504916b4bd2` (clean when this report was added)

> **Integration boundary:** The QA probes were run against the earlier execution checkouts described below. Adding this report did not rerun them against the documentation-time checkout.

## 1. Executive summary

The SillyTavern-native menu surface is **largely wired correctly**, but adversarial testing confirmed that several asynchronous, keyboard, validation, persistence, and error-handling paths are not safe.

The most important results are:

- All seven native-core drawers passed their stabilized mouse and Enter open/close run.
- Rapid drawer switching can leave two drawers open together.
- Native button Enter handling can double-activate a control.
- Invalid range values, malformed JSON imports, and invalid background uploads are not handled safely.
- Native-settings changes can be lost when reload occurs inside the save-debounce window.
- Several failure paths produce only page/console errors and no user-facing toast.
- Accessibility semantics and 320 px trigger layout have confirmed gaps.

No product-code changes were made during QA. Raw suite totals are not reported as product-defect counts because many failures were corrected harness errors or disposable-fixture artifacts.

## 2. Scope

### 2.1 Native surfaces covered

| Surface | Representative and adversarial coverage |
|---|---|
| AI Response Configuration | Drawer wiring, provider-specific controls, valid and invalid range input |
| API Connections | OpenAI, NovelAI, KoboldHorde, Kobold, and legacy provider fallback |
| World Info (Legacy) | Selection, entries, Open All/Close All, search, import, and export |
| User Settings | Search, sections, language persistence, master import/export, and reload persistence |
| Backgrounds | Tabs, filter, sort, fitting, valid/invalid upload, folders, selection mode, and keyboard activation |
| Extensions | Manage/Install validation, double-click behavior, and extensions-wand Token Counter |
| Narrator Configuration | Search, create/cancel, literal-text round-trip, and delete |
| Composer and welcome screen | Chat options, extensions wand, New Chat, Temporary Chat, Recent Chats, and Continue |

The initial rendered DOM inventory counted **337 buttons, 897 inputs, 223 selects, 10 drawers, and 5 dialogs**. Seven drawers were native-core content drawers; the others were Multihog-specific.

### 2.2 Boundaries

- Coverage included every discovered native top-level menu with representative and adversarial workflows, **not every embedded field**.
- Multihog-specific tracker, settings, and lore-editor surfaces were outside native-core scope except where hosted in a native menu.
- No real external providers, extension installations, or generation calls were intentionally used. Non-local browser requests were blocked and Horde responses were mocked.
- Accessibility checks inspected DOM roles, names, focus, and keyboard behavior; no screen-reader run was performed.
- Existing baseline failures that appeared stale were not fully reclassified as product defects.

## 3. Test environment

| Item | Value |
|---|---|
| Node.js | `v24.22.3` |
| Browser | System Chrome `159.0.8154.113` |
| Playwright | `1.56.1` |
| QA server | Disposable local server on port `18766` |
| QA scripts/results | `C:\Users\jani2\AppData\Local\Temp\multihog-menu-qa-WzJZAV` |
| Disposable fixture | `C:\Users\jani2\AppData\Local\Temp\multihog-native-qa-XsN64t` |

The disposable source copy had no `.git` metadata. Its root `node_modules` was a junction to the repository for dependency resolution, and nested dependency/cache directories were excluded after an unfiltered copy exhausted disk space.

The shared QA branch advanced during testing, including from `507ae6a9540fe21a730045319710c37abdeb4399` to `9cf2b1ab400447617749fef6a621e52fae88dbca`. Concurrent work was preserved. The documentation-time checkout was later advanced externally to `cbbe39c5ddbb8d26ea0feab23fea4504916b4bd2`.

## 4. Confirmed findings

### QA-01 — Rapid drawer switching race

- **Area:** Functional/state synchronization
- **Reproduction:** Switch AI Response Configuration → API Connections → User Settings with 40 ms gaps.
- **Observed:** Three clean runs each reproduced the issue in 5/5 trials. Every trial ended with both `rm_api_block` and `user-settings-block` open instead of only `user-settings-block`.
- **Cause boundary:** `doNavbarIconClick` awaits the drawer animation delay and then opens its captured target without rechecking whether a newer navigation action occurred.
- **Source:** [`public/script.js:10335`](../../public/script.js#L10335), with the await around [`public/script.js:10351`](../../public/script.js#L10351) and default delay at [`public/script.js:728`](../../public/script.js#L728).
- **Scope note:** Intentionally pinned drawers and `animation_duration = 0` are separate cases; the defect is the unguarded post-await mutation.

### QA-02 — Native buttons can double-activate on Enter

- **Area:** Keyboard/event wiring
- **Reproduction:** Focus `#bg_selection_mode_button` in Backgrounds and press Enter once.
- **Observed:** Two click events fired: one synthetic (`isTrusted: false`) and one native (`isTrusted: true`). Selection mode toggled on and immediately off, leaving the before/after state unchanged.
- **Cause boundary:** The global Enter handler calls `.click()` without preventing the native button's own Enter activation.
- **Source:** [`public/scripts/keyboard.js:213`](../../public/scripts/keyboard.js#L213), especially [`public/scripts/keyboard.js:229`](../../public/scripts/keyboard.js#L229).
- **Scope note:** This is not universal. `#bg_add_folder_button`, `.startNewChat`, and `.openTemporaryChat` each produced one click and one intended result because their disabled/focus/DOM behavior suppressed the second activation.

### QA-03 — Install Extension double-click duplication

- **Area:** Async initialization guard
- **Reproduction:** Double-click Install Extension.
- **Observed:** `{recentChatsSettings:1, manageExtensions:1, installExtension:2}`. Only Install Extension duplicated initialization.
- **Source:** [`public/scripts/extensions.js:2050`](../../public/scripts/extensions.js#L2050) and [`public/scripts/extensions.js:2139`](../../public/scripts/extensions.js#L2139).

### QA-04 — Composer dropdown keyboard gaps

- **Area:** Keyboard/accessibility
- **Reproduction:** Exercise chat options and the extensions wand with Escape, Space, Enter, and outside click.
- **Observed:** Both returned `{escapeClosed:false, spaceOpened:false}`. Enter and outside-click dismissal worked.
- **Cause boundary:** The custom-div keyboard path is Enter-only, and disclosure state is not synchronized with `aria-expanded`.
- **Source:** [`public/script.js:10961`](../../public/script.js#L10961), [`public/scripts/extensions.js:578`](../../public/scripts/extensions.js#L578), and [`public/scripts/keyboard.js:213`](../../public/scripts/keyboard.js#L213).

### QA-05 — Invalid manual range values remain desynchronized

- **Area:** Validation/state synchronization
- **Reproduction:** Enter a valid value, then an out-of-range value, in a populated number counter linked to a slider.
- **Observed:** Valid input updated both controls. Invalid high input remained in the number counter while the slider retained the previous value, despite a warning:

| Control | Valid check | Invalid input | Result |
|---|---|---|---|
| `temp_counter_openai` | `1.5` produced counter/slider `1.5` | `1002` | Counter `1002`, slider `1`; warning `Invalid value. Must be between 0 and 2.0` |
| `openai_max_context_counter` | Original `100000` restored successfully | `2001000` | Counter `2001000`, slider `100000`; warning `Invalid value. Must be between 512 and 2000000` |

- **Cause boundary:** `keyup`/`change` updates `valueBeforeManualInput` to the invalid value before blur, so the reset path can restore the invalid value itself.
- **Source:** [`public/script.js:11725`](../../public/script.js#L11725).
- **Scope note:** An empty optional NovelAI counter produced a probe-restore artifact and is not included as product evidence.

### QA-06 — Malformed JSON imports fail silently

- **Area:** Import/error handling
- **Reproduction:** Import malformed JSON through User Settings master import and World Info import.
- **Observed:** Both produced `Expected property name or '}' in JSON at position 1 (line 1 column 2)`, no user-facing toast, an uncaught asynchronous exception, and a promise that remained pending.
- **Cause boundary:** `JSON.parse` throws inside `FileReader.onload` before the promise resolves; the exception is not converted into a rejection.
- **Source:** [`public/scripts/utils.js:500`](../../public/scripts/utils.js#L500). Direct call sites include [`public/scripts/preset-manager.js:1122`](../../public/scripts/preset-manager.js#L1122) and [`public/scripts/preset-manager.js:1234`](../../public/scripts/preset-manager.js#L1234).
- **Control:** Master export worked, and `{}` correctly reported that no valid sections were present.

### QA-07 — Invalid background uploads are accepted

- **Area:** Upload validation/error handling
- **Reproduction:** Upload `qa-invalid-1798640551874.txt` as `text/plain` through Backgrounds.
- **Observed:** The server returned HTTP 200, the file existed, toast count was zero, and the client logged `TypeError: Cannot read properties of undefined (reading 'top')` at `highlightNewBackground`.
- **Source:** Client validation at [`public/scripts/backgrounds.js:1478`](../../public/scripts/backgrounds.js#L1478), highlighting at [`public/scripts/backgrounds.js:1621`](../../public/scripts/backgrounds.js#L1621), server upload at [`src/endpoints/backgrounds.js:135`](../../src/endpoints/backgrounds.js#L135), and multer setup at [`src/server-main.js:282`](../../src/server-main.js#L282).
- **Impact:** Invalid files can be persisted while image-only listing and highlighting fail; the user receives no actionable error.
- **Cleanup:** The probe deleted its uploaded file.

### QA-08 — Native-settings reload persistence race

- **Area:** Persistence/durability
- **Reproduction:** Change a native setting and reload after controlled delays.

| Delay before reload | Observed result | Beforeunload warning |
|---|---|---|
| 0 ms | Change lost | None |
| 500 ms | Change lost | None |
| 2000 ms | Change persisted | None |

- **Additional evidence:** Recent Chats settings changed to `{maxDisplayed:15, collapsedDisplayed:3}` reverted on immediate reload to the previous `{maxDisplayed:1000, collapsedDisplayed:7}`.
- **Cause boundary:** The native-settings scheduler has a 1000 ms delay. The app-state client warns for its own pending writes, not this scheduler, and no beforeunload flush protects it.
- **Source:** [`public/scripts/constants.js:14`](../../public/scripts/constants.js#L14), [`public/scripts/native-settings-source.js:20`](../../public/scripts/native-settings-source.js#L20), and [`public/scripts/app-state-client.js:36`](../../public/scripts/app-state-client.js#L36).

### QA-09 — Continue without a loaded chat lacks user-facing handling

- **Area:** Error handling
- **Reproduction:** Invoke Continue without a loaded chat.
- **Observed:** Page error `Load a chat before generating.` with no error toast.
- **Robustness:** Reproduced both with network-failure injection and without it, so this was not merely a blocked-network artifact.
- **Source area:** [`public/script.js`](../../public/script.js).

### QA-10 — Recent Chats refresh network failure lacks user-facing handling

- **Area:** Network/error handling
- **Reproduction:** Abort requests matching `**/api/chats/recent` and refresh Recent Chats.
- **Observed:** Page error `Failed to fetch`, no error toast; the welcome screen remained visible.
- **Cause boundary:** `getRecentChats` awaits `fetch` without a surrounding network-error catch.
- **Source:** [`public/scripts/welcome-screen.js`](../../public/scripts/welcome-screen.js).

### QA-11 — Accessibility wiring gaps

- **Area:** Accessibility semantics and focus
- **Confirmed examples:**
  - `#backgrounds-drawer-toggle .drawer-icon`: `role="button"`, `tabIndex:0`, accessible name `""`.
  - `#options_button`: no role, `tabIndex:0`, accessible name `""`.
  - `#extensionsMenuButton`: no role, accessible name `Extensions`.
  - `.recentChatsSettings`, `.hideRecentChats`, and `.showRecentChats`: `role="button"` but `tabIndex:-1`.
  - Recent-chat header divs and `.recentChat` rows have a definite focus/activation gap.
- **Source:** [`public/index.html:6327`](../../public/index.html#L6327), [`public/scripts/templates/wandButton.html:1`](../../public/scripts/templates/wandButton.html#L1), [`public/scripts/templates/welcomePanel.html:5`](../../public/scripts/templates/welcomePanel.html#L5), [`public/scripts/keyboard.js`](../../public/scripts/keyboard.js), and [`public/scripts/a11y.js`](../../public/scripts/a11y.js).
- **Scope note:** Enter worked on the first three custom-div controls. Their defects are role/name/disclosure semantics, not total keyboard inaccessibility.

### QA-12 — Triggers clip at 320 px

- **Area:** Responsive layout
- **Reproduction:** Render the native navigation at a 320 px viewport and measure trigger bounding boxes.

| Trigger | Measured geometry |
|---|---|
| AI Response Configuration | `x=-14.484375`, `y=2.03125`, `width=32.90625`, `height=28.328125` |
| Narrator Configuration | `x=301.59375`, same dimensions; right edge exceeds 320 px |
| `#options_button` | `x=-12`, `y=661.484375`, `width=34.5`, `height=34.5` |

- **Observed:** Playwright could sometimes scroll to click the triggers, but they were visibly clipped.
- **Source area:** [`public/index.html`](../../public/index.html) and its responsive CSS. The report records the rendered defect; it does not claim a single isolated CSS cause.

## 5. Verified passing coverage

| Area | Verified behavior |
|---|---|
| Native drawers | Latest stabilized run passed **7/7** mouse and Enter open/close checks with empty captured HTTP, console, and page-error lists |
| Composer | Chat options and extensions wand passed mouse, Enter, and outside-click dismissal, subject to QA-02/QA-04 limitations |
| User Settings | Matching/empty/markup-like search, four reachable sections, language persistence/restoration, and invalid-saved-language recovery passed; markup did not execute |
| API Connections | `openai`, `novel`, `koboldhorde`, `kobold`, and legacy fallback passed with mocked Horde status/model responses |
| Extensions | Manage/Install validation rejected malformed URLs without external access; Token Counter returned `2` for `hello world` |
| Backgrounds | Tabs, filter, sort, fitting, valid image upload/thumbnails, and fitting persistence after allowing scheduler time passed |
| World Info | Selection, entries, Open All/Close All, search, and export passed (`book:"0"`, `openCount:4`, `closedCount:0`, `exportBytes:7855`) |
| Narrator | Search, create/cancel, create, literal-text round-trip, and delete passed; `<img src=x onerror=...>` remained text |
| New/Temporary Chat | New Chat resisted double-click, validated narrator selection, managed chat files, and closed; Temporary Chat did not duplicate initialization |
| Chat-options negatives | Author's Note guard, delete-mode cancel, and welcome-screen Manage Chat Files passed |
| Recent Chats | Value clamping itself worked: low produced `1/1`; high produced `1000/7`. Reload persistence is separately covered by QA-08 |
| Range controls | Valid populated-counter input and restoration worked; invalid behavior is separately covered by QA-05 |
| Startup/upload | The initial startup-network probe was clean, and the valid-upload probe returned upload/thumbnail HTTP 200 with no errors |

## 6. Failures not counted as product defects

### 6.1 Corrected harness mistakes

The following were test-harness issues and were corrected or excluded:

- Async `visibleDialogs` caused `.count is not a function`.
- Dynamic `<details>` locators moved to the next section after opening.
- Language restoration needed the drawer reopened and a 60000 ms navigation timeout.
- Master export is hidden under default `openai` by [`public/css/toggle-dependent.css:414`](../../public/css/toggle-dependent.css#L414); the test selected `novel` and restored the provider.
- The extension URL test initially filled the optional branch input instead of `.popup-input:visible`.
- The valid background gallery displays basename `qa-tiny`, not `qa-tiny.png`.
- Narrator search requires `#rm_button_search`; legacy fields require opening `.narrator-legacy-fields`.
- Recent Chats uses server-backed `AccountStorage`, not `localStorage`.
- Intentionally aborted Horde requests caused expected network errors; normal provider wiring was retested with mocks.
- Empty optional range counters produced invalid restore assertions and were not generalized into product findings.

### 6.2 Raw suite totals

- `qa-core-results-v3.json`: **38 total, 19 passed, 19 failed**.
- `qa-core-results-v4.json`: **19 total, 5 passed, 14 failed**.

These totals include harness mistakes and shared-state timing artifacts. They are **not** product-defect counts.

### 6.3 Disposable-fixture artifacts

- The first fixture on port 18765 returned HTTP 500 because temporary default-user settings/preset directories disappeared, including `default-user/NovelAI Settings`. `qa-core-results-invalid-fixture.json` was excluded.
- The second fixture placed `dataRoot` outside the server directory, causing `Requested file path is outside of the server directory.` Thumbnail/upload failures in `qa-core-results-v2.json` were excluded.
- An unfiltered source copy initially encountered ENOSPC because `public/scripts/extensions/multihog/node_modules/.vitest-cache` was about 1.7 GB. Retrying with nested dependencies/caches excluded succeeded.
- A later 404 requested `/backgrounds/qa-invalid-1798640551874.txt` after the invalid-upload probe deleted the file while the disposable server retained its URL in memory. This was a fixture artifact, not an additional product finding.

### 6.4 Existing baseline tests

The existing `sample.e2e.js` and `menu-cleanup.e2e.js` baseline finished **1 passed, 3 failed**. Failures involved exact whitespace/action-list expectations, an expected removed `Regenerate`, and missing `Attach media`. They appeared stale rather than proven product defects. That baseline configuration targeted the old port 18765 and was not reused unchanged against the stabilized server.

## 7. Recommended fix order

1. **Protect data and reject invalid state:** QA-08 persistence, QA-07 upload validation, and QA-05 range synchronization.
2. **Repair async/event wiring:** QA-01 drawer race, QA-02 native Enter activation, QA-03 Install Extension duplication, and QA-06 JSON import rejection.
3. **Complete user-facing failure handling:** QA-09 and QA-10.
4. **Finish keyboard, accessibility, and responsive behavior:** QA-04, QA-11, and QA-12.
5. **Convert each reproduced probe into a focused regression test** before refactoring the shared handlers.

These are recommendations only; no fixes were implemented as part of this report.

## 8. Cleanup and evidence

- The disposable QA server was stopped and port 18766 was confirmed closed.
- No QA-owned background server, browser, or probe process remained.
- QA-named upload files were removed from the disposable data root.
- The redundant inventory child agent was cancelled; the setup and finding-review agents completed.
- No product files were edited during QA, and concurrent worktree changes were preserved.
- Probe scripts and JSON results remain at the temporary evidence path listed in section 3 for inspection at the time of this report.

Key focused probes included `range-probe.mjs`, `invalid-upload.mjs`, `enter-probe.mjs`, `enter-toggle-probe.mjs`, `persistence-probe.mjs`, `startup-network.mjs`, and `upload-probe.mjs`. Important clean results included `qa-core-results-v5.json` and `qa-core-results-v6.json`.
