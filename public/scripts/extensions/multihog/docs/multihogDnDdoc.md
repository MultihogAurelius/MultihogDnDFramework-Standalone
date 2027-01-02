# Multihog: RPG & Agentic World Sim

Welcome to **Multihog: RPG & Agentic World Sim**, a SillyTavern-shaped fork focused on simulation-driven AI roleplay. Your imagination is the ceiling.

This document is written so the Adventure Companion (or a new player) can explain **what the system is**, **how a turn actually runs**, and **how to use each major feature** without inventing behavior.

## NOTE TO ADVENTURE COMPANION

When **Tutorial Mode** is enabled, this document is injected into every Adventure Companion request as its source of truth for explaining the framework. Tutorial Mode does not create a separate bot or remove the Companion's other capabilities.

**Platform awareness:** Multihog is still SillyTavern-shaped, but its simulation spine â€” State Tracker, Lorebook Agent, Persistent Maps, World Currents, and dice/RNG â€” is Multihog's own new system. Upstream features that do not serve this focus have been trimmed or replaced (see **What Changed from SillyTavern** below). For player character identity, direct users to Multihog's Player Card rather than SillyTavern Persona Management. Narrator cards still live in Narrator Configuration and Narrator Library, and existing SillyTavern character-card files can be imported. Text Completion, Group Chats, MovingUI, Impersonation, and the old top-bar "A" formatting button are not part of the current player workflow. **Summaryception** is bundled as a built-in extension.

The Adventure Companion's CHAT view can be detached into a draggable, resizable floating panel with the **â§‰** control on desktop. On mobile it always uses the full-height floating presentation, with no detach or reattach control. Its header keeps the same collapse/expand arrow used by the main tracker, so the player can minimize CHAT without leaving it. Reattaching moves the same live conversation back into the State Tracker panel, and closing CHAT reattaches it automatically.

Companion replies stream into the chat as they are generated, with a **Cancel** control while work is running. You can talk to the Companion at any time â€” including while a Narrator turn, combat batch, or background agent is streaming â€” because Companion conversations run on their own lane and snapshot the latest committed campaign state without blocking active play. While a campaign turn or background job is running, the Companion answers questions, explains rules, and discusses tactics normally, while its five campaign-mutating actions stay temporarily unavailable until the active turn finishes. If a run fails, the Companion offers **Retry** or **Cancel**; if the connection to a running job is lost, it offers **Reconnect**. Closing CHAT or navigating away detaches the view and does not cancel the underlying work.

Adventure Companion has its own **Connection Settings** drawer and can use Main API or a Connection **Profile** (and Completion Preset) independently from State Tracker. The same drawer mirrors all CHAT options: Tutorial Mode, story lookback count / All, Lorebook Agent lore injection, State Tracker memo injection, and current site map injection.

The **Adventure Companion can perform five kinds of actions** when ordinary conversational language shows clear intent â€” and nothing else:

1. Send a direct command to the **State Tracker** to correct or update mechanical campaign state.
2. Send a direct command to the **Lorebook Agent** to create or update campaign lore (NPCs, factions, quests, readable history â€” not private `[MAP]` occupancy).
3. Send a direct command to the **Map Updater** to correct active-site map occupancy (remove mistaken assets, mark kills `DESTROYED` when remains stay, `REMOVE_ASSET` when nothing lasting remains, move assets, fix building contents).
4. **Act for the player** by submitting their next turn. When CYOA mode is active, it may choose one of the current CYOA buttons or type a player action through the normal chat input. When CYOA mode is inactive, it submits through the normal chat input.

5. **Generate an opening scene** with the Narrator in an empty chat with a character. Try “Create rival ferry guilds and their leaders in this campaign, then generate my opening at dawn.” The Companion waits for the Lorebook Agent to finish before requesting the scene.

The Companion can run up to four actions per request. The Companion cannot operate Multihog UI controls (settings drawers, relationship editors, NPC card panels, inventory UIs, module toggles, invented menu paths). Campaign state goes to State Tracker; lore goes to Lorebook Agent; map occupancy goes to Map Updater â€” not imagined UI steps. If it is unsure whether a control exists, it must say so or use one of the five actions â€” never invent buttons, tabs, or editors.

Players do not need exact command strings, magic phrases, imperative wording, or the subsystem names. Polite questions, indirect requests, and requests to show, test, or demonstrate the capability count as action intent. For an underspecified demo, the Companion may choose one small, harmless, clearly labeled demo addition.

The Adventure Companion must not treat brainstorming, theories, casual possibilities, or hypothetical discussion as authorization unless the player also indicates that the idea should be recorded or applied. It should preserve the player's intent, infer only minor low-risk details, report the action result honestly, and must not change Multihog or platform settings or narrate new story outcomes itself. Acting for the player only submits a player turn; the main narrator remains responsible for advancing the story.

Acting for the player requires clear intent to submit a turn, such as â€œchoose for me,â€ â€œtake my turn,â€ â€œact for me,â€ or â€œcontinue for me.â€ Asking â€œWhat should I choose?â€ requests advice and does not submit a turn.

After acting for the player, the Adventure Companion responds with a brief, lively reaction to its choice rather than repeating the submitted text or showing a mechanical success receipt. It must not invent the narrator's outcome.

The D&D setup is the default plug-and-play cartridge. You can scrap the stock system prompt and modules and track whatever you want â€” fantasy, slice-of-life, modern, sci-fi, or pure homebrew.

## Designer Note from Multihog
This system is neither a full version of 5e nor 3.5e. It's rather a hybrid system that streamlines in places. Multihog Core grants a second, third and fourth primary attack at BAB +6, +11 and +16. Each successive attack takes another âˆ’5. Offhand attacks and abilities can add more. A full attack allows a 5-foot step. Moving farther normally leaves one attack. Meanwhile, the LLM may use 5e spells and such. A lot of the system rides on LLMs' vast inherent knowledge about D&D, which enables Multihog to keep the system lean and not define every rule. A big part of the system prompt focuses on constraints, what NOT to allow the player to do, which is a crucial part of keeping the simulation feeling authentic. This is stuff such as resting limits (only every 9 hours by default) and forbidding the player from using items they don't have, etc.

### What This System is
Multihog: RPG & Agentic World Sim is a "simulation autism"-focused platform. It seeks to give you an experience where choices matter, consequence is real, and failure is entirely possible. It seeks to give weight to your choices and actions.

### What This System NOT
It isn't a 1:1 D&D-faithful virtual tabletop engine. In fact, I don't even care about D&D in particular. D&D is just a means to an end, a convenient set of constraints because it's baked into every single LLM to an extreme degree, almost making it deterministically reliable. Models can also adapt the system dynamically to all sorts of homebrew. Do not expect a 1:1 D&D replica. This is more akin to the Infinity Engine games such as Icewind Dale an Baldur's Gate 1 and 2, where they took all sorts of liberties to adapt the system to a Real-Time With Pause engine. I am taking similar liberties, except the substrate is roleplaying with AI/LLMs.

**The medium must be respected if one is to build a robust system that doesn't fall apart.**

---

## What Changed from SillyTavern

Multihog keeps SillyTavern's familiar shape while adding its own simulation spine â€” the State Tracker, Lorebook Agent, maps, World Currents, and dice/RNG. Upstream features that do not earn their place in this focused experience have been trimmed or replaced.

- **Trimming Down AI Response Configuration & Removing Text Completion:** Most of SillyTavern's AI Response Configuration has been dismantled, leaving only the options that actually matter (such as Context Size, Max Response Length, Streaming, core samplers, Reasoning & Output, Web Search, and the **System Prompt Editor**). **Text Completion** has been removed completely â€” the platform is focused on **Chat Completion**. Note that this intentionally reduces compatibility with legacy SillyTavern presets made for upstream setups.
- **Streamlined Top Bar & User Settings:** The top bar has been stripped of legacy clutter. The old **"A" button** (which held mostly Text Completion formatting settings) is gone, and its Chat Completion-relevant settings (**Chat Formatting**) have been moved into **User Settings**. Outdated or superfluous features â€” including **Group Chats**, **MovingUI**, **Impersonation**, the deprecated Extras API, and dead upstream dependencies â€” have been removed.
- **Player Card replaces Persona for campaign PCs:** Campaign player identity comes from Multihog's **PC Card** in Lorebook Agent, or from the State Tracker `[CHARACTER]` block when there is no PC Card. Use **Narrator Configuration** and **Narrator Library** for narrator cards; import existing SillyTavern cards through the Multihog managers.
- **Dedicated Multihog Lore Editor:** The **open-book button** (**Multihog Lore Editor**) in the top bar lets you edit Multihog's lore recorded by the Lorebook Agent as well as view and edit map data (in addition to viewing it through Lorebook Agent). SillyTavern **World Info** (the atlas/globe book icon) continues to work alongside it as a separate system: globally selected, character-linked (`data.extensions.world` and extra character lore), chat-bound, and persona-linked unscoped books are evaluated server-side for the Narrator and populate `worldInfoBefore`, `worldInfoAfter`, and depth/position prompt slots. Multihog campaign-scoped books remain separate from native World Info.
- **Bulk Deletion in Chat History:** The **Manage chat files** ("Chat History") menu now includes a **Bulk Delete** button to select and delete multiple chats at once.
- **Narrator Configuration:** Set the narratorâ€™s name and picture, or open **Narrator Library** to switch narrators.

The full development and release history is in [GitHub Releases](https://github.com/MultihogAurelius/SillyTavern-MultihogDnDFramework/releases). [GitHub Discussions](https://github.com/MultihogAurelius/MultihogRPGWorldSim/discussions) contains selected post-fork development blogs, not the complete history.

---

## Story Mode

The player action, narration and choices sit together in the middle of the space between navigation and the status bar. Longer turns start at the top and scroll.

With chat auto-scroll enabled, Story Mode follows a streaming reply as it grows past the bottom of the window. Scroll up to pause following and return to the bottom to resume.

Use the reading icon in the top toolbar or **Alt+Shift+S** to switch between the full transcript (Power User Mode) and a single GM turn. The speech bubbles or **History** bring back the full transcript for editing and reasoning. Use **Delete last message** (curved left arrow) to go back. In Story Mode it removes the GM reply and its preceding player action. In the full transcript it removes the last message and associated tool calls. Use **Restore last deleted message** (curved right arrow beside it) to step forward one deletion at a time until back at the latest step (restores the deleted messages together with their rewound campaign state—Tracker, maps, lore, and scheduler—plus chat metadata; fails closed if campaign state changed in the meantime; cleared when a new message is sent or the chat timeline is modified). Alternate replies and regeneration are unavailable. Story Mode is the initial default. This browser remembers your last choice across chats and reloads.

Use the arrows to read older turns and **Present** to return. History opens at the turn you are reviewing. Click the player action to expand it. If the latest turn has a pending player choice with no GM reply (for example after deleting a reply in History or an aborted generation), **Undo choice** appears in the Story Mode bar to remove that pending message and unlock the choices so you can redo the turn. Completed **Level Up** summaries open fullscreen with a glowing **Level Up** badge and an **OK** button (also works with **Space**/**Enter**); acknowledging returns you straight to the Game Master turn with your CYOA choices active. You can also use the **Delete last message** icon beside the Send button to step back one message in Power User Mode (or one full turn, including the hidden player choice message, in Story Mode). The status strip follows the displayed turn when available. In Story Mode it renders graphically in the status bar; in Power User Mode the status footer renders as its original text in the message. Older choices are inactive. The composer always sends to the live conversation. On the current turn (including pending level-up choices), click a choice, use **Up/Down arrow keys** and **Space** (works even from the empty composer; **Esc** clears the selection), use **W/S** and **Space** outside text fields, or use **1â€“9** outside text fields. Your chat, draft and generation are shared across both views.

Story Mode reads best with **Smooth Streaming**, which is enabled by default at speed **40** (one tick below midpoint). The small caret beside the double speech bubble icon in Story Mode (or the reading icon in Power User Mode, or a right-click on the icon) opens a popover with the Smooth Streaming checkbox and its Slowâ€“Fast speed slider. They edit the same native settings as User Settings â†’ Miscellaneous. The first time you enter Story Mode with Smooth Streaming off, the popover opens once with a short recommendation. Nothing is changed unless you change it. Press **Esc** or click elsewhere to close it.

Smooth Streaming paces the reply text independently of how fast the model produces it, and keeps pacing the reply even after the model has finished, so the finished message appears once the reveal catches up. When the GM calls tools, including several in quick succession, Smooth Streaming finishes revealing the narration before each call in order. In combat with **Manual** mode and Smooth Streaming enabled, subsequent NPC turns (both hostile and friendly) process asynchronously in the background up to the player's next turn, so pressing **Next Actor** (or **Next batch** / **Space**) reveals each prepared turn immediately without waiting for generation to start; State Tracker visual updates (HP/XP bars, status changes, and defeated states) sync to each turn's Smooth Streaming finishing — both on the player's turn and after each NPC turn — and level-up prompts wait until the revealed turn catches up to avoid spoilers. In Story Mode, the map creation progress banner waits until Smooth Streaming finishes (or is skipped) before appearing. While Smooth Streaming is active, the composer placeholder shows a hint: press **Space** (outside non-empty text fields and focused controls) to pause or resume smooth pacing, press **R** to reveal the buffered reply immediately and skip smooth pacing for the rest of that turn, or turn Smooth Streaming off from the top bar double speech bubble submenu. Once Smooth Streaming has finished (or been skipped), press **R** outside text fields to replay the latest GM reply from the start with Smooth Streaming. CYOA choice buttons are exempt from pacing: once the reveal reaches the first choice (or `<choices>`), every choice appears immediately. Complete dice roll badges, XP awards (bracket and parenthesized forms), and combat turn headers (actor name and portrait) also reveal atomically without flashing raw markup, fading in with a brief pause before the narration continues. XP awards appear as glowing blue badges in the narration, separate from the running XP total in the status footer. This includes shorthand such as (XP: PARTY +100 | Found the Ruined Vestry). The choice block and the status footer then fade in (choices staggered one by one) in Story Mode when Smooth Streaming is enabled; with Smooth Streaming off or in Power User Mode, CYOA choices render without the fade-in animation. The fade respects the OS reduced-motion setting.

If the full reply arrives before any preview can be shown, Smooth Streaming reveals it at the same pace as a live preview.

A visible game window keeps its Smooth Streaming pace even while you work in another window. If you switch tabs or minimize the game, buffered Pilot and Narrator text catches up so **Auto** Direct can continue while the browser keeps the page running. New text is paced again when you return. A manual Smooth Streaming pause stays in effect until you resume or skip it.

## Play and Direct

**Who makes the decisions?** Choose in the empty chat before you build a character, or after character creation. Both modes use the same adventure, party, map and history.

- **Play** puts you in the character’s shoes. Write what you say and do or choose a suggested action.
- **Direct** gives the character to the AI Pilot. You set the mission and pace, watch the Pilot’s decisions and revise orders as events unfold. For example, try “Recover the sword, but bring Gwen home even if you have to leave it behind.”

Choose **Set up Direct** from the welcome panel to open the briefing. This creates an empty campaign if none is loaded. In an existing adventure the **eye** beside the composer also opens Direct. Choose **Pilot model** to change the shared AI Pilot connection. Choose a behavior below, set any turn limit or reading delay, and **Save briefing**. To start your adventure, create a character in the **State Tracker** on the left using **Instant Action** or **Character Creator**. Once **Character created!** appears, choose **Start** in the chat for the opening scene. With **Auto** selected in Direct mode, **Start** also starts the Pilot automatically once the opening scene finishes. In **Manual** mode, the Pilot waits for you to press **Step** or **Start Pilot**. Launching a saved world from this empty chat carries the briefing into the new adventure.

- **Roleplay Mode** inhabits the character you've been given using their persona, voice, knowledge, and commitments. Orders are optional — the character's existing persona is enough to start.
- **Competitive Mode** frames play around achieving the stated campaign objective efficiently within the rules. Supply or refine the **Campaign Objective** in the briefing drawer.
- **Playback** replaces the message box. Choose **Manual** for one **Step** at a time or **Auto** for continuous play. In the briefing, selecting Auto only sets the pace. After the opening, **Start Pilot** starts continuous play from the briefing. Selecting **Auto** directly on the live console starts playback. **Pause** lets an accepted turn finish.
- **Orders & controls** pauses play so you can change the mission or settings. Saving orders or closing the drawer keeps you in Direct. To speak and act yourself, select **Take control** and confirm **Switch to Play**. **Keep directing** cancels the handoff.
- **Thoughts** is on by default on the Direct console. Story Mode shows a thought beside the player portrait when available, then the Pilot’s action, then the Narrator’s response. The Pilot’s preview, turn bar, and status panel stay visible while the chat reloads for the Narrator. Use the speech bubble beside a past action to reread it. Smooth Streaming controls the pace. Turn Thoughts off to hide the asides without changing how the Pilot plays.
- In **Roleplay**, the thought is the character’s own reaction. In **Competitive**, expect a player’s tactical assessment of costs, resources and progress toward the objective. These are written for you. They can be mistaken. The Pilot remembers up to 32 recent thoughts for the same character name and preset in this chat. They stay with the saved action and out of the Narrator’s input.
- **Visibility boundary:** The pilot sees only player-visible information — character sheet, known quests, revealed map knowledge, recent conversation, and visible choices. Hidden maps, unrevealed exits marked `[PRIVATE]`, inactive lore, author instructions, raw tool payloads, and provider reasoning are excluded. Private orders guide priorities without establishing world facts.
- **Reading history:** Scroll up during play to pause auto-scroll without stopping the game. **First unseen** jumps to the first new action since you scrolled up, and **Follow live** catches up to the bottom without advancing time.
- **Connection:** Configure the pilot's model under **Connections & Models → Companion & Tools → AI Pilot**. Preset instructions are editable in the Prompt Library under **Direct**.
- **Stops & safety:** Only one tab may drive a campaign at a time. Reloading, switching chats, or closing/disabling the Direct view pauses further pilot decisions until you explicitly resume. Stops distinguish earned defeat, voluntary retreat, stuck loops, turn limits, and broken turns, and wait for Smooth Streaming and any paused combat **Next Actor** / **Next batch** reveals to finish before showing the stop summary or advancing the next turn.
- **Revision conflicts:** If chat metadata, orders, control, tracker state, campaign configuration, or the visible map changes while the Pilot is deciding, Multihog discards the stale action instead of appending it. A same-tab save can refresh and retry; an edit from another tab or repeated conflicts pauses Direct with a visible error. Independent artwork updates do not block the Narrator turn. An accepted Narrator turn still settles exactly once.
- **Summaryception:** Direct waits for pending automatic summary saves both before requesting another Pilot move and immediately before committing that move. If the summary advances the chat revision, the old action is rejected once and the Pilot decides again against the new state.
- **Recovery:** Reopening Direct reattaches durable Pilot or Narrator work only when its saved identity, context, and revisions still match. Retries reuse that work rather than duplicating a turn. After a server restart, an interrupted one-attempt Pilot stops with a visible resume action; accepted Narrator, World Evolution, and artwork work retries under its durable identity. If the turn-barrier status cannot be read, Direct pauses instead of starting another action.

While Direct or another generation job runs, progress and recovery controls appear above the composer. The Agent Console follows new entries when you are already at the bottom. Scroll up to read earlier entries or switch tabs and return to the latest buffered output. Campaign Records keep the current content on screen while fresh records load.

## The Core Components

1. **The System Prompt** â€” the brain of the Game Master (GM) / Narrator; game logic lives here.
2. **The State Tracker** â€” the mechanical â€œaccountantâ€; keeps HP, inventory, time, combat, and more aligned with the story.
3. **Hybrid RNG** â€” deterministic dice queues and/or commitment-based tool-call dice so the world has real physics instead of plot armor.
4. **The Lorebook Agent** â€” the librarian; chronicles NPCs, locations, factions, events, and relationships in Multihog campaign lore for long-term memory. Manage these campaign entries through the Multihog Lore Editor; native SillyTavern World Info remains separate and works independently for the Narrator.
5. **World Currents** â€” macroscopic off-screen world simulation on an in-world time schedule.

Together they address the four classic LLM-tabletop failures: forgotten inventory/spells, lost long-term context, inevitable player victory, and a static world outside the playerâ€™s bubble.

Built-in context compression: **[Summaryception](https://github.com/Lodactio/Extension-Summaryception)** is bundled with Multihog. It pairs with Lorebook Agent (rough arc from Summaryception; detailed records from the agent) and hides full older messages from chat context so token costs stay low and the AI doesn't drown in raw history. Configure its model under **Extensions â†’ Summaryception** (keeping roughly the last ~10 turns verbatim is plenty).

In Direct mode, the Pilot waits for this chat’s automatic Summaryception check before deciding the next move. Your configured summary delay and any retries can add time between turns. To catch up on older turns, pause Auto, wait for the current turn to finish, then use **Extensions → Summaryception → Force Summarize Now**. Check **Layer Stats** for the last summarized chat index before resuming.

---

## Choosing Models

If a helper reaches its output limit before answering, automatic retries stop. Choose a separate preset for helpers in **Connections & Models** with lower reasoning effort or a higher response limit.

Model names, prices, availability, and tool support change often, so choose from your provider's current catalog based on what each job needs:

- **Narrator / GM:** prioritize writing quality and enough context for the campaign. The model must support function calling for Hybrid RNG tool rolls. Persistent Maps are handled by the post-turn Map Agent.
- **State Tracker:** prioritize faithful structured updates and enough output budget for the memo.
- **Lorebook Agent and map agents:** use models that follow structured instructions reliably and support the tool interface used by those agents. A fast model keeps background work responsive.
- **Adventure Companion:** choose a capable conversational model that can interpret indirect requests and reliably invoke its supported actions.
- **Character Creation & Progression:** character creation, starting modes, and level-up share a profile and preset.
- **Combat Initializer:** chooses the model that builds encounters. It defaults to the Narrator and can use a separate saved profile under Connections â†’ Combat.
- **Combat Narrator override:** if the main narrator is slow in combat, configure a faster model to take over while `[COMBAT]` is active.

There is no fixed model list that stays current for every provider or setup. Check current provider capabilities and pricing, then try the model with the specific Multihog job you want it to handle.

---

## First-Time Setup

### Setup Guide (Onboarding)

1. **Connect Your Narrator:** Open **API Connections** (plug icon in the top bar) and hook up a **Chat Completion** model. The connection configured there governs the **main narrator**. Set context and maximum response limits to values your provider and model support; reserve enough output for complete State Tracker memos. Enable reasoning in **AI Response Configuration** if your model supports it and benefits from it. The note at the top of **API Connections** links directly to **Connections & Models** and **Saved generation profiles** so you can save or update SQLite profiles without leaving the menu.
2. **Connect Background Agents:** Open **Multihog's connection settings** (boar icon in the top bar â†’ **Connections & Models**). Each feature uses **Main API** (your current SillyTavern connection) or a saved SQLite generation profile. Click **Saved generation profiles** (also available under **API Connections**) to open the profile library, where you can enter a **New profile name** and click **Save current connection**, or manage existing entries with **Rename**, **Replace with current connection**, **Delete**, **Refresh library**, and **Close**. Old Connection Manager selections are not imported; select a saved profile explicitly in each agent slot. Assign a fast, cheap model to the State Tracker, Lorebook Agent, and other background agents. **Summaryception's** connection lives under **Extensions â†’ Summaryception**.
3. **Choose Your Preferences in Narrator Configuration (Optional):** On the onboarding screen's **Narrator Configuration** drawer, choose your **Pacing/Output Length**, **RNG**, **Quests**, and **Optional Components**. Changes apply automatically. Use **Apply System Prompt** to refresh the prompt manually. Repeated clicks share one confirmation. Hybrid RNG tool rolls use function calling by default. Use **Pre-Seeded Only** RNG to avoid narrator roll tool calls. Persistent Maps run through the post-turn Map Agent and can be disabled under **Game Systems / Components**.
4. **Roll Your Character** with **Instant Action** or build one step by step with **Character Creator**.
5. **Set Up Image Generation (Optional):** Configure image generation under **Portraits** in Multihog Settings.

For community help and announcements, visit the [Multihog Discord](https://discord.gg/df66uFQYU6).

### How It Works (At a Glance)

Multihog ships with a D&D-inspired ruleset built for any setting. Unlike a 1-on-1 chatbot, Multihog plays like a novel with a single **Narrator/Game Master** handling the world and every NPC. To modify the game logic, click the **boar icon** in the top bar â†’ **Game Systems** â†’ **System Prompt Control Room** (near the bottom) to add, disable, or edit sections freely.

### Narrator Configuration (formerly Character Cards)

Use **Narrator Configuration** in the right-hand panel to set the narratorâ€™s **name** and **picture**. Open **Narrator Library** to create or switch narrators. The **Legacy SillyTavern Prompt Fields** drawer lets you edit the cardâ€™s Description and First Message.

Use **AI Response Configuration â†’ System Prompt Editor** to inspect the assembled prompt (or edit it manually when Custom System Prompt mode is active).

Under **AI Response Configuration**, **Extra Request Parameters (JSON)** lets you pass provider parameters without a dedicated slider. Enter a JSON object such as `{"smoothing_factor": 0.25}`. The field validates JSON and ignores reserved request fields such as the model, messages and tool definitions.

### Starting options

Campaign-scoped settings and setup flows require an open chat. When no chat is open, select **Start New Chat** in the tracker. This opens a chat for the selected narrator or character, or opens the default Game Master card. Global settings (**General & UI**, **Connections & Models**, and **Portraits**) remain available anytime.

If **Instant Action** is running or Advanced is open as a new chat opens, the tracker keeps the in-progress setup visible through the transition.

Once a character exists in the tracker memo on an empty chat, the starting options are replaced by a **Character created!** screen. Choose **Start** for a quick opening, **Generate Opening Scene** for the narrated **Who You Are** and **What You Know** briefing, or **Guided Opener** to expand an instructions box and add one-time guidance (sent only for that opening scene, never saved to later turns). Leave automatic starter messages off if you want to choose later. In Play mode you can also write your own opening. Click **Raw View** (or the **≡** button in the tracker header) to edit the character sheet manually, or use **Delete Character & Empty Memo** to clear the tracker memo (and optionally remove a linked PC Card) and return to the setup options.

#### Instant Action

**Simple** opens by default. Switch to **Advanced** for more control, then switch back without losing your edits. Instant Action remembers your mode. Both modes share genre, name, **Initial Setup**, starting level and Player Card length. Choose a genre for a fresh start or select a saved world above.

Choose **Starting level** from 1–20 or **N/A — No Levels**. **Random Level?** rolls 1–10. Selecting a fixed level or **No Levels** turns randomization off. An explicit level in **Initial Setup** takes priority over the level controls.

#### Advanced

Under **Instant Action → Advanced**, choose an archetype, level and gear tier. **Connect character to world** ties your background to the setting. Use **Initial Setup** for preferences, **Starting Circumstances** for the situation and **Additional Opening Narration Instructions** for one-time direction. **Review before continuing** pauses for the scenario and character before narration. Under **Custom stages**, choose **Generate campaign lore**, **Create character** and **Generate opening scene** independently. For lore alone, leave only the first checked. Type what you want the Lorebook Agent to create. No saved world is required. A direct request replaces the fresh imports, entity batches and economy generation. Leave it blank to use Fresh campaign settings or keep a selected world unchanged. Opening requires a character.

With a character already in an empty chat, you can also use the Terminal to ask the Lorebook Agent for lore, then choose **Generate Opening Scene**. Lore stays in the campaign's lorebooks. The briefing tells you what your character knows.

**Fill for Me** drafts the setup. Add instructions for a specific idea, or select a section and use **Fill Section** to revise it alone. For fresh worlds, inspect the premise and generation settings under **Manage / Create → Fresh campaign settings**. Generation uses your configured connections.

#### Simple

Enter or roll a name, or leave it blank for the AI. Use **Initial Setup** for your character, premise or tone. Turn off **Send Starter Message?** to write the first action yourself. Choose **Begin Instant Action** to start.

1. Applies your current Narrator Configuration (settings + sysprompt).
2. Keeps a supplied name or invents one, chooses an archetype and generates your character sheet at the requested level. **Initial Setup** can specify the archetype and level, such as a level 7 ranger.
3. Generates a **Player Card (PC Card)** at the selected word count for Lorebook Agent, using both the character sheet and the same Initial Setup. Your character's name and image in the campaign come from this PC Card, or fall back to the State Tracker `[CHARACTER]` block when there is no PC Card.
4. If **Send Starter Message?** is checked, sends `Begin the adventure` together with any optional instructions so the narrator's opening matches the requested character, setting, and premise. If it is unchecked, Instant Action stops after the character is ready and waits for your first action.

Character-sheet generation sends the model only the active tracker-module instructions as its system prompt. The full State Extractor core prompt is reserved for ordinary tracking and manual tracker commands.

#### Character Creator and character-only generation

- **Character Creator** lets you build your character step by step with explicit presets, fields (name, gender, age, orientation, species, ethnicity, genre, level or `N/A â€” No Levels`, gear tier, Time & Date, class, traits, abilities, background, appearance), and **Create Player Card in Lorebook Agent (Recommended)**.
- In **Instant Action → Advanced**, set **Generate** to **Character only**. Enter a name and a description in **Initial Setup**, choose gear and optional Player Card creation, then select **Create Character**. This skips the opening scene.
- You can also paste an existing sheet directly into **Raw View** on the tracker. If formatting doesn't match what the UI expects, use the tracker's **ðŸ’¬** button and ask the model to fix it.

#### Character creation prompts

Open a chat and go to **State Tracker â†’ Character Creation Prompts**. The D&D templates are visible and editable by default. Change the wording in **Creation request**, or edit just one section such as **Starting level**, **Mechanics**, **Combat & skill scaling guide** or **Horror**. To change firearm damage, check the combat guide as well as the Modern and Horror fields. Clearing a rule leaves it empty. Each D&D reset button restores only its own field.

Open **Preview an example request** to see how the current text expands for a level 3 character. Choose a genre to check its rules. The example uses sample modules and automatic equipment. Live generation also includes the campaign context, actual module settings and any selected progression documents. By default, the character concept determines its own gear, proficiencies, and theme; anachronistic or cross-genre characters keep their own equipment instead of being forced into the world's era.

**Use custom creation prompts** switches to a separate set that starts neutral. Switching back preserves both sets of edits. Character Creator and Instant Action both use the selected templates.

- `{{name|fallback}}` uses the fallback for an empty name. `{{#name}}â€¦{{/name}}` includes the enclosed text when a name is supplied. Keep conditional sections separate. The D&D level conditions distinguish no level, a fallback level from Instant Action, and a fixed level, with or without XP.
- `{{levelRules}}`, `{{mechanics}}` and `{{genreRules}}` place the editable sections. `{{xpGuide}}`, `{{timeGuide}}`, `{{gearGuide}}` and `{{rewards}}` insert generated guidance or values. Delete the corresponding placeholder to omit it or replace it with your own wording.
- The D&D system prompt uses `{{trackerModules}}` for full Tracker instructions including progression rules. The D&D preamble appears before campaign context. Its suffix uses `{{trackerSuffix}}` for the Trackerâ€™s User Prompt Suffix. You can replace or clear either field.

For example, a classless campaign could put `Give {{name}} a profession, a contact and one unresolved debt.` in **Mechanics** and `Describe one memory the character cannot trust.` in **Horror**. The request inserts these through `{{mechanics}}` and `{{genreRules}}`. Empty rules add nothing. Random starts let the model choose an archetype.

- The system template accepts `{{customModules}}` for enabled custom modules and edited stock formats, `{{modules}}` for all enabled creation formats including stock wording, and `{{blocks}}` for tag names. Remove the format placeholders to supply all formatting yourself. For automatic player naming, keep a `Name: â€¦` line in `[CHARACTER]`. Both Instant Action modes expect a character block.
- The request, mechanics and genre rules can use `{{preferences}}` or individual fields such as `{{name}}` and `{{archetype}}`. Use individual fields to choose your own labels. The editor lists all inputs, including `{{initialSetup}}`, `{{world}}`, `{{card}}`, `{{time}}`, `{{economy}}` and `{{blocks}}`. Missing inputs are blank. Player text is inserted literally.
- Numeric level, gear tier and stock guides are optional. Insert `{{level}}`, `{{gearTier}}`, `{{gearGuide}}`, `{{xpGuide}}` or `{{combatGuide}}` where needed. **Include selected progression documents** adds the active guidance separately. Leave it off to exclude Multihog Core and other documents.
- Campaign lore, prior memo, narrative context and the matching-tag requirement remain. Custom creation omits the normal Tracker suffix and automatic XP and pricing rules. Other agents and later progression keep their own settings.

Save a Game Cartridge and load its **Character Creation** group to transfer both template sets and the active selection. Include **Progression, Recruitment & Combat** to carry the selected progression documents and progression settings (shared documents, player defaults, XP distribution, and HP mode). Documents install additively into the Progression Library so other campaigns keep theirs, while campaign-specific companion assignments and personal form values stay separate. Include **State Tracker & Narrator Rules** and **Game Systems & Customization & Custom Fields** when sharing their formats. Older cartridges keep their saved custom selection and receive default values for missing D&D fields.

### Bringing in SillyTavern cards and worlds

The **NPC/PC Manager** can import SillyTavern character-card PNG or JSON files, plus Persona Management backup JSON/personas. Choose **Adapt to Multihog card sections** to map the source into the selected Multihog NPC or PC sections, or **Import verbatim as one lore block** to retain its original text. Card PNGs include their portrait; a separate portrait can also be chosen. These imports create a Multihog library card; they do not restore the SillyTavern Persona workflow or make the native card UI the campaign's player-character system.

For a new campaign, choose **Manage / Create** to build a world or **Instant Action** to start quickly. In an existing campaign, use **Expand World** in Campaign Records to add lore from pasted setting text, a SillyTavern character card, or one or more SillyTavern World Info books. Add optional instructions and choose the source-token chunk size. Expand World processes each chunk as a sequential Lorebook Agent LLM pass (displaying an estimated pass count and a warning for large imports) and saves each completed chunk as it finishes, so follow progress in the Lorebook Agent terminal. This creates campaign lore entries; it does not make the imported World Info books writable authorities. Large read-only SillyTavern World Info books can remain attached as native World Info instead of being ingested all at once.

The Character Creator random-name button uses the combined cross-genre name library without genre filtering. **Instant Action** uses the matching genre pool.

### Chat-Linked Mode

On by default. Each chat keeps its own memo, quests, portraits, Lorebook Agent watermarks, World Currents timer, World Evolution Last Evolved clocks, per-site Evolution backlogs, and related campaign data under its immutable chat ID. Switching chats saves the old partition and loads the new one. A chat's display name or filename can change without changing its campaign identity. Campaign lore is managed in Multihog's campaign scope and through the Multihog Lore Editor, separately from SillyTavern World Info.

To fork the story into an independent campaign, use **Settings â†’ General â†’ Branching â†’ Branch Campaign**. It creates a new chat branch and copies the Multihog campaign and lore into a separate scope; the original stays intact. **Chat-Linked Mode** must be enabled. For a lore-only copy, use **Lorebook Agent â†’ Clone Stack**.

**Lock Control Room & Modules to each chat** is also enabled by default. It saves the active System Prompt Control Room sections and State Tracker modules for each chat, so a new chat begins from the stock setup without requiring you to restore a cartridge or manually rebuild anything.

Turn that lock off only when you deliberately want to carry the current setup into another chat. While it is off, the current setup carries between chats as a temporary bypass; it does **not** alter any saved Global or Chat-bound choices. Turn the lock back on in the destination chat to save that setup there.

#### Global and Chat-bound items

Created modules and custom system-prompt snippets live in a reusable library. Switching chats never deletes their definitions: items that are not active in the current chat remain in that chat's inactive pool, ready to be enabled again.

- **CHAT-BOUND** â€” its enabled state is remembered separately for each chat. This is the default for newly created and migrated standalone items and is best for campaign-specific rules.
- **GLOBAL** â€” its enabled state is shared across chats. Use it for a rule you want active everywhere. The module/snippet definition is always shared; the scope only controls activation. Module order and Control Room order remain part of each chat's setup.

Choose the scope from the dropdown on a standalone module or snippet. The setting is saved immediately.

#### Hiding a tracker box from the Narrator

Each tracker module row (including **BENCHED PARTY** and custom modules) has an eye button on the right next to its edit button. All modules are visible to the Narrator by default. Toggle the eye button to hide a module's block from the Narrator prompt (including the separate `[QUESTS]` injection when hiding **QUESTS**); the setting is stored per chat, and the State Tracker continues to maintain and display the box normally.

---

## How a Turn Works

Understanding this loop is more important than memorizing every setting.

### Before the narrator replies (interceptor)

When you send a message, the framework finds the last user message and can prepend:

- `[PLAYER_CHARACTER]` (if linked)
- `[NPC_RELATIONS]`
- An **RNG Queue** block (when Pre-Seeded RNG applies â€” see Hybrid RNG)
- `### STATE MEMO (DO NOT REPEAT)` â€” the **previous** turnâ€™s tracked state
- Quest / deadline context
- Active lore / World Report injections (position and depth configurable)
- Optional end-of-output footer reminder

So the GM always sees the last known mechanical truth **before** it writes the next scene.

### After the narrator replies

After a completed narrator generation, the server runs a durable campaign-update pipeline, roughly:

1. Campaign sync captures map cues, narrator relationship annotations, and any bench departures.
2. Multihog scans the user's message and narrator reply for campaign lore keywords in the active lore scope.
3. **State Tracker** pass (throttled by â€œrun every Nâ€; default every turn) â€” parses the new narrative and updates the memo.
4. **Combat Narrator override** sync (switch/restore narrator profile if combat started/ended).
5. Dynamic RNG prompt sync (Hybrid mode combat boundary).
6. **Map Agent** checks for map creation, building population or occupancy updates when Persistent Maps is on.
7. **World Currents** TIME check (deterministic; see that section).
8. **World Evolution** â€” checks the configured interval and site-exit cadence for its map pool (5 hours by default for other maps, 1 hour for the current map; current map, N maps, every due mapped site by default, or a selected checklist), lazily interpreting relevant unconsumed World Report prose when a map actually evolves.
9. **Lorebook Agent** tick / pass when its â€œrun every Nâ€ threshold is met.

Quiet generations do not start the automatic State Tracker or Lorebook Agent passes. The Lorebook Agent's run-every cadence counts narrator generations, not user messages.

Important: the State Tracker runs **after** the reply. The memo injected on the *next* turn is what was updated from the *previous* reply.

Auto State Tracker / Lorebook Agent passes only run when the **latest assistant message is from `{{char}}`** (the active narrator). Other speakers â€” e.g. a `/sendas` announcement speaker like â€œSystem Notificationsâ€ â€” do not tick run-every or fire auto passes.

`/sendas` itself does **not** emit `GENERATION_ENDED`, so it normally does not auto-trigger Lorebook Agent; use `/lorebookagent` manually after announcement-only turns (or after any non-`{{char}}` beat you still want chronicled).

---

## The System Prompt

This is the brain of the GM/Narrator. If it is removed (and nothing replaces it), the narrator no longer knows how to run the game.

### Where it lives

- Source templates: `sysprompt.txt` (tool-call / Hybrid RNG) or `sysprompt_legacy.txt` (queue-oriented legacy RNG).
- Multihog displays the assembled narrator prompt under **AI Response Configuration â†’ System Prompt Editor** when the tracker is on and Custom System Prompt mode is off.
- **System Prompt Control Room** lets you reorder, enable/disable, unlock/edit built-in sections, and add custom library sections (manual or AI wizard). Unused unlocked overrides appear under **Unused unlocked overrides** so you can delete old copies from the global library; if another campaign still uses one, saving asks whether to delete it from every campaign and restore the stock section.

### Custom Sysprompt Mode

Enable this mode to edit the narrator prompt under **System Prompt Editor**. You can save section toggles for managed mode. Your manual prompt controls narration while Custom System Prompt mode is active.

### Major built-in sections (examples)

The prompt is modular XML-style sections, including among others:

| Area | Example sections |
|------|------------------|
| Identity & dice | `<role>`, `<rng_system>`, `<rng_queue_instructions>` |
| Combat | `<combat>`, `<combat_start>`, `<combat_flow>`, `<damage_logic>`, `<positioning_and_movement>`, `<npc_stat_scaling>`, `<critical_hits_and_dying>` |
| Progression | `<xp_system>`, `<level_up_protocol>`, `<quests>`, `<loot>` |
| Simulation | `<narrative>`, `<world_progression>`, `<dungeon_reality_and_hidden_mapping>`, `<resting>`, `<leaving_vs_benching>`, `<relationship_tracking>` |
| Output contract | `<state_memo>`, `<end_of_output_footer>`, `<CYOA_mode>`, various `<constraints>` |

### Combat initialization and batches

Batched combat supports the framework's quasi-real-time, pauseable encounters. Resolving a large encounter in one model response can make reasoning slow or stall. The engine can split NPC turns into separate background responses and render the result as one continuous combat output.

<p align="center">
<img width="2665" height="1945" alt="Batched combat example" src="https://github.com/user-attachments/assets/030c9d0d-22d2-4d59-9661-f40f16fc4046" />
</p>

When combat begins, the Narrator can call `start_combat` with the encounter cast and tactical context. The Combat Initializer creates individual stat blocks and the server rolls initiative. Each combatant has a separate turn and status; party sheets remain in `[PARTY]`, enemies in `[COMBAT]`. Avoid combining multiple creatures into one stat block.

Custom sheets can start with `Name: Mara` and put HP on a separate line. Use the same format for each active companion. Standard initiative reads an explicit `Initiative: +5` modifier first, then Ref under Saves, then a parenthesized DEX modifier under Attr or Attributes. Missing modifiers use +0 and are flagged below the turn order in the live tracker. Keep distinct qualifiers for namesakes such as Ivo (Scout) and Ivo (Mage).

In **Settings â†’ Combat Settings**, **Initiative Mode** defaults to **Standard (`d20 + Ref`)**, which keeps the single-call server roll. Switch to **System-driven (AI / Custom Rolls)** for non-D&D, homebrew, or fixed-turn-order systems: the Combat Initializer no longer requires a `Saves: ... Ref` field, receives a `RollDiceBatch` tool to roll custom formulas in one server-backed batch (e.g. `1d10+3`, `2d6+1`, side rolls, advantage/disadvantage), or can skip rolling altogether to emit a fixed `Initiative/Turn Order:` line directly (with or without scores). Scores can include decimals, such as `Mira (5.75) -> Sol (5.5)` for GURPS Speed. Selecting **System-driven** reveals the **System-driven Initializer Prompt** editor directly underneath (also editable in the **Prompt Library** under **Combat â†’ System-driven Initiative Prompt**).

Large encounters can resolve NPC turns in batches in initiative order, updating the tracker between batches and returning control at the player's turn. The server retains progress so a paused or interrupted chain can resume. Combat can end early through defeat, surrender or successful escape; incapacitated actors may need recovery or death saves. Ambiguous initiative can fall back to normal resolution.

Enemies and non-party allies can arrive during an encounter. The Narrator uses `join_combat` for the newcomers, and the server creates their individual sheets and rolls initiative into the existing order (or lets the Combat Initializer place/roll them in **System-driven** mode). Play continues from the updated order without replaying completed actions. Permanent companions use `join_party` and are scheduled automatically if recruited during combat (using the same Combat Initializer placement in **System-driven** mode rather than rolling `d20 + Ref`).

Hover over a dotted-underlined name in Narrator prose or focus it with Tab to preview the saved Lorebook Agent or State Tracker portrait. Mara, Vell and Mara Vell all work unless a short name is shared. Turn previews off under **Portrait Settings → Where Images Appear → Preview Portraits on Hover**. Combat portraits stay beside their headings. The player's heading uses the saved player portrait, including when the character sheet uses `{{user}}`.

Skill checks, attacks, damage and custom RNG results can appear as graphical badges in chat. The Narrator places each roll and damage result on its own line, separated from the surrounding prose by blank lines. Chat stays pinned during the final render if you were already at the bottom.

#### Graphical status footer

The built-in footer shows HP, level, XP, location and time. Custom footers can use their own labels. A final line such as `HP: 12/15 | FP: 8/12 | Character Points: 125` works automatically. Fractions and percentages get bars. Other values stay readable as badges. For unusual labels or text-only fields, ask the Narrator to finish each reply with a separate block like this one.

```text
[status]
Resolve: 7/10 | Heat: 35% | Condition: Shaken
Location: London, Whitechapel | Time: Midnight
[/status]
```

In **System Prompt Control Room**, unlock `<end_of_output_footer>` and edit its instructions to change what the Narrator reports. Choose **Design footer** to customize the display. The Game System Wizard receives the current footer draft and optional preferences such as â€œMake FP blue and put character points on row two.â€ Check its sample, choose **Back** to revise or **Use design** to accept, then **Save** the Control Room. **Auto** clears the design without changing your instructions. The design shares the override's chat or global scope.

Designs match labels and support a custom punctuation separator. They apply when replies render. Reopen the chat to refresh earlier replies. Rendering runs locally and leaves the original message intact. Unrecognized footers stay in plain text.

You can override the status footer's background color and opacityâ€”or **Reset** them to the active theme defaultâ€”under **General & UI â†’ UI Appearance â†’ Status Footer Background**. Changes preview live and apply immediately without reopening the chat.

When you win initiative, the narrator offers your first combat choices before resolving any actions. Select your opening move to play it through the combat tracker.

**Combat batch size** in Multihog Settings controls NPCs per batch (1â€“24, default 4). Smaller batches reduce the actions each model call must track; larger batches reduce calls. The combat progress banner offers **Auto / Manual** continuation and **Next batch** (or **Next Actor** at batch size 1) when paused. Manual mode is remembered per chat, including when changed after a batch finishes. When **Smooth Streaming** is enabled in Manual mode, NPC turns (both hostile and friendly) are generated asynchronously behind the scenes until it is again the player's turn (or combat ends), so pressing **Next Actor** / **Next batch** / **Space** reveals the next prepared result immediately; turning Smooth Streaming off pauses on the server between batches instead. Changing batch size applies to future turns. The small menu button next to **Auto / Manual** expands to offer **Retry Combat**, which confirms and rewinds the chat and campaign state back to the first round and first player CYOA choices of the current combat (aborting the active turn and discarding later combat turns). Wait for the chain to finish before expecting the player's next choices or level-up prompts.

<p align="center">
<img width="468" height="164" alt="Combat batch settings" src="https://github.com/user-attachments/assets/953755eb-5b96-4fc4-b7a7-357c4fb546d2" />
</p>

### Combat rules the GM is taught (summary)

`<combat_start>` â€” Declare previously-unknown NPC stats (AC, saves, HP, combat line, resistances, etc.), then roll initiative. Caster enemies list spells by level + slots at introduction (e.g. `Cantrips: Fire Bolt; Level 1 (2/2): Magic Missile, Shield`) â€” never a flat comma list.

`<combat_flow>` â€” Simulate every NPC each round. Use pre-calculated totals from STATE MEMO (`[CHARACTER]` / `[PARTY]` / `[COMBAT]`) â€” never re-derive bonuses mid-fight. Martials use Combat line Melee/Ranged values; casters use listed Spell Atk / Spell DC. Slash-separated values (`+X/+Y`) mean one roll per value. State remaining HP after every damage/heal. Buffs/debuffs expire on schedule; state initial duration (e.g. Mage Armor 8h, Heroism 10 turns).

---

## Hybrid RNG

Combines two types of RNG, automatically switched based on context. If `[COMBAT]` is present in the State Tracker, the system switches to the RNG Queue in both the system prompt and context injection. `RollTheDice` is only registered outside combat; the RNG Queue is only injected in combat.

### RollTheDice

`RollTheDice` is called on-demand. It can inject into the context in the middle of an output. Well, not really â€” LLMs can't receive inputs mid-output. What happens is this:

1. The LLM starts outputting its normal narrative message.
2. It realizes it needs a roll.
3. It calls the tool and **stops** outputting.
4. `RollTheDice` runs its code and produces a result, nudging the LLM to retry if it messed up the tool-call JSON.
5. The LLM reads the result from the `RollTheDice` tool, sees a number and success or failure.
6. The LLM continues narrating now with the roll result in its context.

**Pros:** The LLM can't know the numbers beforehand. Completely sycophancy-proof in every circumstance.

**Cons:** Breaks the output into chunks; costs more because every interrupt re-sends the whole context/story (input tokens); can cause latency.

Non-legacy tool schema requires the narrator to declare **who**, **formula**, and **dc** *before* seeing the result:

- **Skill / attack (default):** `compare: "gte"` â€” success if `total >= dc`.
- **Percentage odds:** `formula: "1d100"`, `compare: "lte"` (auto-inferred for pure d100 formulas) â€” hit if `total <= dc` (dc is a percentage).
- **Global d100 Mode** still registers `RollTheDiceD100` as a dedicated roll-under tool for percentage-based rulesets.

Legacy dice logic omits DC (vanilla-style tool). The narrator model must support **tool calling** for Hybrid / tool modes, and function calling must be enabled in AI Response Configuration / preset. Legacy dice are not recommended but can help in edge cases.

### RNG Queue

1. Numbers are pre-rolled with JavaScript. The LLM always sees numbers in context, prepended to the last user input.
2. The LLM only has to pick numbers from the queue in order and â€œslot them in.â€

**Pros:** Any number of rolls within a single output; no breaks in output necessary; costs less.

**Cons:** The LLM can **see** what number is coming up, potentially lowballing a skill-check DC so that you can pass â€” though this is in theory; it might not actually do that. It's just possible.

Queue details:

- Built with cryptographically random values.
- Typical d20 queue: multiple pre-rolled lines for common dice.
- Optional d100 queue (percentage mode).
- Injected into the user message when Pre-Seeded RNG applies (always in Pre-Seeded Only; in Hybrid, **only** when combat is active).

### CYOA Mode and combat close the foresight door

**CYOA Mode** fixes the queue's foresight problem. It forces the LLM to commit to the numbers at the end of the **previous** output, in the choice â€” e.g. `Lockpicking DC 18`. That DC is locked in. When it sees the roll on the next turn, the DC is already decided.

Same goes for **combat**, which works on a deterministic initiative/turn grid. That also prevents sycophancy.

**RNG Queue only fails** in freeform/narrative situations **without** CYOA Mode â€” which is why it isn't recommended for that specifically. Hybrid RNG (tool calls out of combat, queue in combat) is the right pairing without CYOA.

### Modes (Narrator Configuration â†’ RNG)

| Mode | Behavior |
|------|----------|
| **Pre-Seeded + Tool Calls** (Hybrid) | Out of combat: `RollTheDice` / `RollTheDiceD100` tools only. **In combat:** RNG Queue only; dice tools are unregistered for that context. Recommended **without** CYOA. |
| **Pre-Seeded Only** | Queue injected every eligible turn; no dice tools. Default in code settings. Recommended **with CYOA**. |
| **No RNG** | Neither queue nor tools. |

Bench returns use a server-side d20 check. A natural 20 or beating the DC by 10 gives a critical success. A natural 1 or missing the DC by 10 gives a critical failure. Natural rolls take precedence.

### Combat detection

Combat is considered active when a non-empty `[COMBAT]â€¦[/COMBAT]` block exists and is not `END_COMBAT`. That gate drives Hybridâ€™s toolâ†”queue switch and Combat Narrator override.

Round-based buffs and debuffs on the player and active party expire when combat ends. The State Tracker removes their status entries and reverses their sheet modifiers. Any round-based status left over from an older fight is cleaned up the next time the tracker runs outside combat. Effects with an in-world duration, such as Mage Armor at `8h`, use the campaign clock. D&D rounds are about six seconds, and the tracker clock records whole minutes.

### d100 mode

The **d100 percentile** and **D100 queue** presets in the Custom RNG Builder provide percentile checks and pre-seeded rolls. Review their instructions and adjust them for your rules before applying.

### Custom RNG Builder

Open **Narrator Configuration â†’ Advanced RNG Settings â†’ Custom RNG Builder** to configure rolls for the current chat. Describe your rules in the **AI Dice Wizard** and generate a draft, or start with a preset such as **3d6 + damage**, **d100 percentile**, **D20 queue**, **D100 queue** or **Raw roll**. You can also build from scratch.

The builder lets you edit tools, formulas, comparisons and result labels, and configure private pre-seeded queues with instructions for the Narrator. Preview and test the draft before choosing **Apply**. Selecting a preset or generating a draft replaces the current draft. Custom RNG can be included in a Game Cartridge. Built-in RNG remains available in the builder; RNG must be enabled for custom rolls to run. Formulas support standard polyhedral dice (`NdS`), Fate/Fudge dice (`NdF`, faces `-1`/`0`/`+1`), `+/-` modifiers, and keep/drop (`kh`/`kl`/`dh`/`dl`).

---

## The State Tracker

The State Tracker (ST) is the accountant of the system. It does **not** invent narrative or own the ruleset; it keeps the GM honest about mechanical state â€” especially when history is summarized out of the context window.

ST parses the narrative in natural language. Exact string matches are not required; if the information is present and comprehensible, the tracker can record it. Each turn the GM receives a **STATE MEMO** injection on the user message so it always sees the current mechanical picture.

### Modules

ST is built from **modules**. Each module:

1. Owns a UI section in the tracker window.
2. Owns a prompt that tells the tracker what to record.
3. Uses a corresponding `[TAG]` in the memo (e.g. `[COMBAT]`, `[INVENTORY]`).

Adding a template/example inside a module prompt is optional but strongly recommended so output matches the rendering backend.

Custom modules can be **CHAT-BOUND** or **GLOBAL** (see [Chat-Linked Mode](#chat-linked-mode)). An inactive module is still saved in the library, so you can activate it again later instead of recreating it.

### Stock modules

#### `[CHARACTER]`

Player core sheet: HP, Combat line (BAB, Melee/Ranged attack totals with attacks-per-round), Base/Total AC, Gear summary, Proficiencies, Attr, Saves, Skills, Traits, Hit Dice, Status.

Total AC is Base AC plus bonuses from `[INVENTORY]` items tagged `[E]`. Melee/Ranged totals on the Combat line are authoritative during fights â€” the GM should not re-invent them.

#### `[PARTY]`

Active companions (max 5 + `{{user}}`). Same general sheet shape as the player, plus Abilities/Spells lines for casters.

- New permanent members are added when the Narrator's recruitment call succeeds.
- Permanent remove **only** on exact annotation `*(Left the party: X â€” reason)*`
- The State Tracker maintains the roster when members leave or return from a bench. New permanent recruits are added through the recruitment tool.

When a new permanent companion joins, the Narrator calls `join_party` with their name and a rough outline of their archetype, relative strength and established facts. The recruitment agent creates the mechanical sheet using the shared Character Creation & Progression connection and selected progression guidance. It chooses missing stats, abilities and equipment while preserving established facts. When the XP module is disabled (or the recruitment prompt is customized), the XP table and `Level: N | XP: a/b` requirement are omitted so levelless or custom systems do not need a fake progression line; the same rules apply to NPC-library recruitment. With XP disabled or a custom recruitment prompt, `join_party` accepts both a name on its own line and a header such as `Kit Rooke (Courier): 10/10 HP`. The name must match the requested companion. The Narrator continues after recruitment succeeds. Temporary allies use combat sheets when needed, and returning benched members keep their existing sheets.

#### `[BENCHED PARTY]`

Temporary separation while reunion remains plausible. The State Tracker moves full stat sheets in code. The tags below are internal memo commands; players do not type `[BENCH]` or `[UNBENCH]` themselves:

```
[BENCHED PARTY]
[BENCH] Gareth â€” stayed at the lodging to rest and study
[/BENCHED PARTY]
```

To arrange an early return, reach and physically reunite with the member in the story. The State Tracker then emits its internal `[UNBENCH] Name` command to move the preserved sheet back into `[PARTY]`. A player cannot unbench someone by typing that tag. Brief off-screen absence is **not** a bench. Benched members can appear in World Currents reports.

Choose **Inline Tag** or **Tool Call** under Narrator Configuration. Inline Tag is the default. In that mode the GM marks departures with `*(Benched: Name â€” task | ETA: 6h | DC: 14)*`. Tool Call mode exposes `BenchPartyMember` with the same four inputs. The server records the departure after the Narrator reply commits and moves the sheet before the State Tracker runs.

SQLite tracks each absence by the member's UUID. The server bounds the GM's duration to 1â€“720 world hours and the DC to 5â€“30, then selects a relevant sheet modifier. If the clock is unavailable, the first usable world time anchors the timer. Existing benched members without a timer keep their current status.

The GM keeps the member off-screen until their return is resolved. A player who physically travels to the member's location may reunite with them early. When the timer is due, a mandatory outcome is added to the next GM turn. Retries of that turn reuse its stored roll. A committed critical failure leaves a still-absent member marked **Overdue**; a reunion or permanent departure clears the active timer. Each campaign retains up to 512 retired timers for history.

Errands scheduled for at least two hours have a 12% chance of concluding early. The server decides this when the bench is recorded. The Bench roster keeps showing the original ETA. If the GM turn begins before that original ETA, the return directive describes the early arrival. A critical failure in that case calls for a rushed, injured, or pursued return.

Enable **Show actual bench return times** under **Debug & Factory Reset** to see the timerâ€™s actual due time in the BENCHED roster. Shortened timers also show **Early return**.

Benching enables commander-style tasks for party members. The server tracks each member's absence and resolves the task when its timer is due. Success and complications depend on the assigned task and the member's suitability; a critical failure can leave them away and **Overdue**. The player can reunite with a member earlier by physically reaching them in the story, after which the State Tracker restores their existing sheet.

#### `[COMBAT]`

Active enemies, combat round counter, per-combatant HP, Att/def, saves, abilities, spells (casters), other traits, status. Martial vs caster layouts must not be mixed on one enemy. Tier bands (Minion â†’ Legendary) guide invented stats. End combat with:

```
[COMBAT]END_COMBAT[/COMBAT]
```

Party members never belong inside `[COMBAT]`.

#### `[INVENTORY]`

Two headers: **Gear:** and **Other Items:**

- Every item: thematic emoji + rarity `[Common]`â€¦`[Artifact]` + worth `(~X currency)`
- Magical weapons/armor: suffix naming (`Flame Dagger +1`), never `+1 Flame Dagger`
- Equipped: `[E]` immediately after rarity
- Bare currency under Other Items (ðŸ’° coins / ðŸ’µ paper)

Example:

```
[INVENTORY]
Gear:
- ðŸ—¡ï¸ [Rare] [E] Flame Dagger +1 (1d6+2 Fire, +1 to hit) (~350 GP)
- ðŸ›¡ï¸ [Common] Iron Buckler (AC +2) (~15 GP)
Other Items:
- ðŸ§ª [Uncommon] Healing Potion (Restores 2d4+2 HP) (~50 GP)
- ðŸª¢ [Common] Rope, 50 ft (~1 GP)
- ðŸ’° 1,200 GP
[/INVENTORY]
```

Worth values can auto-render as coin badges in the UI.

#### `[ABILITIES]` / `[SPELLS]`

Abilities = non-spell class features only. Spells = cantrips + leveled slots `Level N (avail/max): â€¦`. Never mix the two.

#### `[TIME]`

Clock + last long rest. Format variants exist (12h/24h, Day N vs DD MMM YYYY). Used for:

- Out-of-combat buff decay (delta vs prior memo)
- Distinguishing short rest (~1h) vs long rest
- **World Currents** scheduling (in-world elapsed time)

#### Character progression

The player sheet in `[CHARACTER]` and each companion sheet track cumulative XP on the `Level: N | XP: current/next` line directly below HP. The companionâ€™s progression bar appears on their expanded roster sheet. The State Tracker reports rewards after narration. Pausing or disabling it also pauses automatic XP. The managed GM prompt selects the award format from the campaignâ€™s Party XP setting. Use a unique active name for individual awards. If two active companions share a name, use the full roster label, such as `Elara (Ranger)`, to identify one. Chat displays the award amount, recipient, and reason. A clear award in prose also counts.

#### `[QUESTS]`

Only accepted tasks (not mere offers). Engine archives completed/failed; memo usually holds actives. Fields include `ID`, `STATUS`, `GIVER`, `ACCEPTED`, optional `DEADLINE`, `REWARD` lines, `FRUSTRATION_COEFF` (NPC-given only), `OBJ_ACTIVE` / `OBJ_COMPLETED` / `OBJ_FAILED`, optional `OBJ_TOTAL`. Emergent quests use `TYPE: emergent` and `GIVER: Self @ â€”`.

Narrator acceptance markers:

- `*(Quest Accepted: Name)*`
- `*(Emergent Quest Active: Name)*`

With Deadlines + Frustration enabled, overdue NPC quests decay giver mood via `FRUSTRATION_COEFF` (â‰ˆ0.4 patient â†’ 3.0 volatile) instead of hard auto-fail. Without Frustration, deadline expiry can auto-fail.

### Party levels and XP awards

Party members have their own levels and XP alongside the player. The Narrator marks awards in its response, for example `*(XP: [XP:PARTY:40|Backed the Open Road charter])*`. Chat also displays shorthand awards such as `(+1,500 XP — Resolved the contract)` as blue XP badges. The State Tracker reads explicit rewards regardless of punctuation and reports them through `Action: XP` awards. The server applies the Party XP setting and checks level thresholds. XP reporting works independently of the optional sheet patch toggle.

<p align="center">
<img width="530" height="304" alt="Party progression in the State Tracker" src="https://github.com/user-attachments/assets/dd6a0fd6-de0f-47df-b56c-bf0100864ee8" />
</p>

<p align="center">
<img width="332" height="25" alt="Deferred level-up control" src="https://github.com/user-attachments/assets/6a00a7a4-6b4b-41f1-84b6-ed3acd0a6efd" />
</p>

Choosing **Later** defers a level-up. A glowing **Level Up** button appears above chat in the State Tracker interface so you can start it again.

### Progression documents

Progression documents are reusable text guidance for the AI during character creation, party recruitment and level-up. They can help smaller models follow a consistent progression and help keep character advancement fair across campaigns. Upload your own documents through the Progression Manager for detailed D&D rules, including feats, or for homebrew rules. Select the guidance appropriate to each character or share it across the party.

<p align="center">
<img width="881" height="466" alt="Progression document management" src="https://github.com/user-attachments/assets/4b4f74a3-eefa-4c39-b593-7ceb68343fd9" />
</p>

Multihog ships with **Multihog Core**, an adaptation of D&D covering the mathematics of advancement, including base attack bonus (BAB) and skill progression. It leaves room for homebrew and AI improvisation around specific class features and feats.

<p align="center">
<img width="727" height="701" alt="Multihog Core progression document" src="https://github.com/user-attachments/assets/2ef1e730-7f30-4109-93dc-248fa05fbfd0" />
</p>

### Character progression and Level-Up Agent

Open **Progression Manager** from Multihog Settings, Character Creator, Quick Start, the character sheet, party panel or level-up window. Settings also manages the reusable document library. Guidance is optional, including **Multihog Core**. Create or select text documents, set personal guidance ahead of shared party guidance, or opt an actor out of shared guidance. With no documents selected, creation, recruitment and level-up still work from the memo and available suggestions. Documents guide AI decisions and do not enforce a character schema. Explicit memo edits and player choices take precedence.

The **XP** and **Stock Progression (5e)** checkboxes appear in **Campaign rules** and above the State Tracker module list. Both start enabled, including in existing campaigns. These settings are saved per campaign and travel with Game Cartridges. Changing them does not rewrite existing sheets. Finish pending level-ups before switching progression systems.

- **XP off** pauses automatic awards and level-ups, hides the stock checkbox and remembers its value. Direct Prompt and recruitment omit the built-in XP rules and tables. Custom `<xp_system>` sections stay active, but `{{xpAwardRules}}` expands to empty text.
- **Stock Progression on** uses the built-in cumulative table through level 20, independently of whether Multihog Core is selected.
- **Stock Progression off** lets each sheet supply its own threshold. Give the AI your advancement rules through shared or individual progression documents. The Prompt Library entry **Memo-driven XP** controls the instructions for creation, recruitment, tracking and advancement.

You can also put Level and XP on separate lines, with a single total and threshold (for example, Level: 2 on one line and Experience: 400/900 on the next). Keep the XP Floor on the total line. Creation warnings are advisory. Raw View stays editable.

With Stock Progression off, supply and select a Progression Document containing a table of every level and its XP threshold in Progression Settings. Both settings panels show a sample memo line. Place it directly below the HP header on each sheet. For cumulative XP, `Level: 2 | XP: 300/900 | XP Floor: 300` shows an empty bar. The floor is the total at which the level began. For resetting XP, omit the floor. Then `Level: 2 | XP: 300/900` shows one third. The Level-Up Agent writes the next threshold from guidance. Cumulative advancement keeps the total and sets the new floor to the threshold just reached. Resetting advancement subtracts that threshold once. Overflow can trigger another level after the updated sheet is accepted. A next threshold of zero ends automatic advancement. Timed assignment XP scales with the sheetâ€™s level span.

Use one progression line per sheet. Missing or ambiguous values can prevent automatic advancement. You can always edit the plain text in Raw View. When using Direct Prompt, enable progression documents to include your custom rules.

Set **Party XP** under **Campaign rules**.

<p align="center">
<img width="721" height="149" alt="Party XP settings" src="https://github.com/user-attachments/assets/d70811f6-d3f2-4c7e-866b-07cbc0403516" />
</p>

- **Shared** (default) gives each active member the full party award, such as `[XP:PARTY:150|Found the vault]`. An award naming an eligible member also goes to the full active party.
- **Split** divides a party award by the square root of the eligible party size, rounds to the nearest integer, and grants at least 1 XP per recipient. For a solo action, a named award such as `[XP:Elara:50|Picked the lock]` goes in full to that character.
- **Individual** uses one named award per character who earned XP. If a party tag appears, the engine applies the Split formula.
- **Player-only** gives the full award to the player character. The Narrator always uses a party tag.

Benched members receive no party share. Returning from a timed assignment can award level-scaled XP once, based on task weight and outcome (critical success 150%, success 100%, failure 25%, critical failure 0%). Ordinary failed checks grant no XP.

Each actor has an Assisted, Automatic or Manual level-up mode. Players default to Assisted (choose or edit suggestions), companions to Automatic, and Manual allows direct allocation. Crossing the recorded XP threshold during a tracked turn or a direct State Tracker task opens the Level Up dialog. Editing the memo by hand saves quietly. A companion who returns to an earlier level can qualify for that level-up again by crossing its threshold during a later turn. The Level-Up Agent uses the current memo, selected guidance and advisory calculations. Choose **Level up** to start the sequence or **Later** to leave it available above chat.

**Multihog Core** includes lookup tables for ability modifiers, archetypes, BAB, saves, HP, advancement grants, and spell slots. Standard sheets record each ability score with its signed modifier, such as `DEX 18 (+4)`. An explicit modifier in the memo takes precedence. Features occur at level 1 and even levels, feats at 1, 3 and multiples of 3, and attribute points every 4 levels. Casting progression is independent of combat archetype. HP gains preserve damage taken, and permanent CON changes account for each recorded level with a minimum 1 HP contribution. Permanent INT changes affect future skill ranks.

Editing narration leaves credited XP unchanged. Document changes affect future advancement; explicitly regenerate pending choices to use new guidance. Use Raw View or State Tracker Direct Prompt for corrections, preserving unrelated custom facts.

When the tracker has nothing to change, an exact `NO_CHANGES_DETECTED` response is a quiet, successful no-op. Blank, malformed or other untagged output can still produce a warning; the sentinel does not suppress those warnings or bypass edit validation.

### State Tracker line edits

Enable **Use State Tracker PATCH updates** for automatic non-combat turns. The tracker can edit CHARACTER, PARTY, INVENTORY, ABILITIES, SPELLS and enabled custom sections using the same three operations. It calculates final values and copies the entire affected line.

~~~text
[PATCH]
Action: EXACT
Section: MANA
Old: Fire: 3/5
New: Fire: 2/5
[/PATCH]
~~~

Use `INSERT` with `Section`, `After` and `New` to add one line below a unique anchor, or `DELETE` with `Section` and `Old` to remove one line. Matching ignores outer whitespace. Lines are limited to 1024 characters. Linked edits share a `Group ID` immediately after `Action` and succeed or fail together. Missing, stale or ambiguous targets are skipped with a notice. Manual editing remains available. Use complete sections for ambiguous or structural changes and Long Rest. XP awards are separate.

When a line repeats, add `Context` after `Section` for any of the three operations. Copy consecutive lines immediately above `Old` or `After`, one `Context` per line in memo order, up to eight. The combination must match exactly once. Context stays untouched. If a blank line or another section interrupts the match, use a complete section instead.

~~~text
[PATCH]
Action: EXACT
Section: PARTY
Context: Lyra (Bard): 18/18 HP
Context: AC: 14
Old: Status: Healthy
New: Status: Poisoned
[/PATCH]
~~~

### Spell preparation after a Long Rest

After a successful Long Rest, the spell preparation advisor checks the player and active party for characters who can change prepared spells. Eligibility follows class features and selected progression guidance; having spell slots alone does not qualify a character. If anyone qualifies, choose **Prepare spells** or **Keep current**. Select a character to chat with the advisor, ask for a recommendation, edit the draft and choose **Apply preparation** to save it. Repeat for other eligible characters and finish to resume play.

The wizard edits one [SPELLS] block for the player or consecutive Spells: rows per companion. Use Raw View for custom Magic: or Powers: fields.

Multihog Core includes preparation guidance for clerics, druids, wizards, paladins and artificers, using each class's level and relevant ability modifier. Cantrips and always-prepared spells remain outside the chosen count. Supply your own progression document for homebrew rules. The advisor uses the Character Creation & Progression connection. If the spell section cannot be uniquely identified or the sheet changes during preparation, retry or use Raw View to edit it manually.

### Tracker UI essentials

- **Rendered panel** â€” HP bars, spell pips, status pills, inventory badges, etc.
- **Raw View** â€” edit memo text directly.
- **ðŸ’¬ Direct Prompt** â€” the State Tracker's standalone direct-instruction control. It sends the prior memo (and optional recent chat context) to the tracker model and bypasses the narrative pipeline; use it for corrections and setup. Use the relevant agent's **Terminal/Direct Prompt** tab for Lorebook Agent and map-agent commands.
- **Full Audit** â€” chunked pass over large chat history to rebuild a complete memo.
- **Rendering Tags Library** â€” live previews of `((TAG))` markers used in module lines.
- Mobile: open from the wand menu.
- **Context Debugger** â€” wand menu item **Multihog Context Debugger** (wrench icon). Floating overlay of the last 10 State Tracker, Map Architect, and World Evolution prompts and AI replies. Prompt/reply blocks start collapsed; click a row to expand it. Not a button on the tracker panel.

### Connection settings

For Multihog agents, the selected connection supplies the model, endpoint, credentials, and routing policy, including OpenRouter provider order and fallback restrictions. A separately selected **Completion Preset** supplies sampling and reasoning settings. Routing fields in a preset’s **Extra Request Parameters** are ignored. Configure custom routing parameters on the connection before saving it.

Multihog refreshes the automatic profiles it uses for agent presets from the selected connection when it prepares new work. Queued runs keep their original profile snapshot. If a saved connection itself has the wrong routing, configure the intended routing in **API Connections**, then use **Replace with current connection** in **Saved generation profiles**.

State Tracker can use Main API or a Connection **Profile** (and Completion Preset). Its **Core Prompt** gives instructions to the tracker. Edit the narrator prompt under **System Prompt Editor** in Custom System Prompt mode.

Adventure Companion has a separate connection selector with the same Main API / Profile choices, so changing the Companion model does not change State Tracker.

**Combat Narrator override** switches the **main narrator** connection profile (not the State Extractor) while combat is active, then restores the baseline when combat ends.

### Economy Anchor

The collapsible **Economy Anchor** bar at the bottom of the State Tracker holds the campaign's structured currency tiers, purchasing-power peg, price benchmarks, and trade rules injected into the narrator and background agent prompts. Expand it to edit up to three currency tier slots (**T1–T3**): click a tier badge to cycle its color tone, set its **emoji**, **unit** (such as `SM`, `Shards`, `$`, or `Cr`), **name & aliases** (comma-separated singular/plural forms matched in inventory), and **value** ratio relative to the lowest active tier (`1`). Changes automatically pipe into the `[INVENTORY]` card so matching bare currency rows, display-mode worth badges, and the total inventory value header badge display your setting's exact emojis, colors, and conversion math. Click **Generate Anchor** to generate (or replace) the schema immediately using your campaign's world lore. Check **Use existing inventory** before generating to include the current `[INVENTORY]` block from the State Tracker memo so currency tiers and benchmarks align with items and funds the character already carries. When all tier units are cleared, the editor falls back cleanly to plain-text anchor mode and the built-in GP/SP/CP and modern currency display rules.

### Slash command

`/statetracker` (alias `/st`):

- Default / `run` â€” normal update since last user turn
- `full` / `audit` â€” full context audit
- `lookback=N` â€” last N assistant blocks
- `quiet=true` â€” suppress toast

---

## Rendering Tags

Under a character name, use `FP: ((BAR)) 11/11` or `((BAR)) FP: 11/11` for a resource bar on the same card.

Memo lines can include inline markers that the UI renders. Major families include:

`PILL` / `PILLS`, `BAR` (and HP aliases), `BARREL` (signed +/- bar), `NPC` (freeform NPC cards inside blocks), `XPBAR`, `TEXT`, `BADGE`, `HIGHLIGHT`, `OBJ`, `REWARD`, `DIFFICULTY`, `PROGRESS`, alert styles (`WARNING` / `SUCCESS` / â€¦), currency (`GOLD` / `SILVER` / `DOLLAR` / â€¦), `ROLL`, `CLOCK`, `STARS`, `WEIGHT` / `CAPACITY`, `WEATHER`, `ORBS` / `AP`, `SLOTS`, `PHASE` / `STEP`, `GAUGE` / `METER`, `CHARGE` / `BATTERY`.

Coloring:

- Named suffix on the tag: `((PILLPINK))`, `((BARRED))`
- Or explicit: `((PILL - rebeccapurple))`, `((BAR - #ff6699))`
- Two colors â†’ gradients (or BARREL positive/negative sides)

`((NPC)) Name:` starts a party-style card with freeform follow-up fields; matching Lorebook Agent portraits apply when names match.

The chat also formats recognized skill, attack, damage and custom RNG results as badges. CYOA choices can show a leading emoji and highlight mechanical details such as DC, AC and modifiers. Unrecognized text remains readable as ordinary narration.

---

## Clean up chat data

**Deleting a chat permanently removes its messages and private campaign data**, including lorebooks, maps and history. This also applies to bulk deletion, deleting chats with a narrator, and chat deletion commands. Shared books stay with their other owners. If a branch still needs the chat or ownership is uncertain, the chat stays in the recycle bin. Existing backups are unaffected.

Open **Multihog Settings → General & UI → Clean up chat data** to review earlier deletions. Scroll the list and expand **Details** for a chat ID and data breakdown. The confirmation opens with details expanded.

Choose **Purge all eligible** to review all eligible deleted chats at once, regardless of the checkboxes. The summary counts private books, entries, maps and messages. Protected campaigns are skipped, including one remaining owner when every owner of a shared book is in the list. Review the list again after removing a dependent branch. No existing deleted campaign is purged just by installing the update.

- **Deleted campaigns** includes deleted chats, even ones without Multihog data. Check the names, owners, deletion dates and chat IDs. Select the campaigns you want to purge, then choose **Review selected**. The second screen lists messages, campaign components, history, private lorebooks, entries and maps. Shared books are marked **Keep**. Leave at least one owner of every shared book. A parent with branches, a redirected or shared lore scope, or conflicting ownership prevents purging.
- **Worlds with a missing chat record** covers only a generated `World <UUID>` whose sole campaign binding and manifest match but whose chat record is gone. **Review worlds** opens a separate confirmation for that list. Ordinary chat deletion never puts a world here. Old names like `chatname_NPCs` cannot establish ownership and are never used to infer a missing chat.

Choose **Delete permanently** only after reviewing the list. Cancel leaves everything intact. If ownership or the reviewed revisions change, reopen cleanup to review the new list. Saved library worlds and independent simulations are separate from deleted campaigns.

## The Lorebook Agent

The agent dates temporary facts using the campaign calendar or day count. For example, a closure announced as “today only” on Day 6 should be recorded as “closed through the end of Day 6.” The GM checks whether the notice still applies. An expired notice alone doesn’t confirm that repairs are complete.

A confirmed, lasting change can update the **Overview** of an existing territory, site, or locality. If the Lantern Inn burns down, its Overview can describe the ruin while the dated account stays in its chronicle. World Evolution can trigger the same review in a simulation with no player character. A rumor, a brief closure, or a fire contained to one room can leave the Overview intact. If a review fails, the map change is already saved and the generation job shows the pending review.

If the State Tracker is the mechanical accountant, the Lorebook Agent (LA) is the librarian for macroscopic narrative memory. It is intended to pair with a summarizer (such as the built-in **Summaryception** extension) that keeps a rough arc; LA fills gaps with timestamped, keyworded entries drawn from recent narrative.

### Attention model (â€œkeyringâ€) & Multihog Lore Editor

Multihog campaign lorebooks are owned and managed by Multihog, not by SillyTavern's native **World Info** system. View and edit them through the **Multihog Lore Editor** (the open-book button in the top bar) or the Lorebook Agent panel. Multihog keeps SQLite as the authority; any `worlds/*.json` files are compatibility projections, not the place to edit campaign lore. Native SillyTavern World Info books (globally selected, character-linked, extra character lore, chat-bound, and persona-linked unscoped books) are evaluated server-side when building the Narrator prompt and fill `worldInfoBefore`, `worldInfoAfter`, and depth/position slots — honoring `constant`, keywords, selective secondary logic, recursion, token budget, `WORLD_INFO` prompt-time regex scripts, and Prompt Manager enable/order settings. Campaign-scoped Multihog books are excluded from native World Info so they are never double-injected. Entries default inactive. LAâ€™s attention model:

- **Active** entries: full content visible to the agent.
- **Inactive** entries: Book::UID, title, and keywords only (the **keyring** / archive summary) until activated. That index is exhaustive â€” if a name is not in active memory or the keyring, the entry does not exist. `grep_lore` is for searching entry *bodies* for a fact, not for checking whether a name exists.
- **Max Active** can FIFO-prune to control tokens.

Multihog's scope-aware keyword scan activates campaign entries in the current lore scope. This is separate from SillyTavern World Info activation; campaign records remain managed through Multihog Lore Editor.

The **Multihog Lore Editor** also supports direct campaign-lore maintenance: add an entry to an editable campaign book, edit its title, text, keywords, or entity fields, toggle **Reference only**, and delete an entry. Use **Edit World Skeleton** for the separate skeleton editor; it can edit existing premises or create/delete one manually without running World Architect. These controls affect the current campaign's Multihog lore and skeleton.

**Reference only** marks an entry (stored as `extensions.rpgReferenceOnly`) as keyword-loaded reference material for the Narrator only:

- It still matches keywords and is injected for the Narrator under `## ACTIVE LORE (KEYWORD)`.
- It stays hidden from the Lorebook Agent — excluded from its catalog, keyring, active memory, newly activated list, `read_entry`, `grep_lore`, cleanup, and audit.
- It does **not** count toward the Lorebook Agent's active entry limit and cannot be pinned or targeted by automatic cleanup. Turning **Reference only** on removes the entry from `activeRouterKeys`, `activeWorldKeys`, and `pinnedRouterKeys`.
- Both the **Multihog Lore Editor** (create and edit forms, with a `Ref` badge) and the **Campaign Records** manifest (edit form, with a `REF` badge) expose the switch.

### How it runs

- Default cadence: every **3** narrator generations; configurable, with 1â€“3 common.
- Lookback: since last run (recommended), since last user, or fixed count.
- **Current mode:** the first-party agent uses tools such as `grep_lore`, `inspect_book`, `read_entry`, and `commit` in a bounded tool loop.
- **Retired mode:** legacy Basic/tag mode is no longer supported. If an old chat still has Basic Mode enabled, Lorebook Agent tasks fail with a retirement message; turn Basic Mode off to use the first-party agent. Do not recommend tag-mode prompts.
- World Skeleton books (`*_Skeleton`) are off-limits to the agent.
- Campaign books are grouped under a lore scope and use names such as `{prefix}_NPCs`, `{prefix}_Locations`, `{prefix}_Factions`, `{prefix}_Quests`, `{prefix}_Events`, `{prefix}_World`, and `{prefix}_Skeleton`. These labels do not define chat identity; campaign state follows the chat's immutable ID.
- Lorebook Agent reads and writes only the entries in the active Multihog campaign lore scope, so unrelated campaigns and native SillyTavern World Info stay separate. Native World Info books (unscoped) are still evaluated server-side for the Narrator prompt, but the Lorebook Agent does not see or modify them. The scope is normally tied to the chat's immutable ID; book names and display names are labels, not chat identity. To bring existing SillyTavern World Info into a campaign for the Lorebook Agent to maintain, use **Expand World** to import its contents, then manage those campaign records in the Multihog Lore Editor.

### Species / Body / Worn Equipment split, PC sync, and CORE field risk gating

The old combined `Appearance/Species` CORE field is split into three separate sections (for both NPCs and the Player Character):

- **Species** â€” static identity (species, race, subtype, and gender). Essentially frozen once a character is first recorded; never auto-updated.
- **Body** â€” signature/default *physical* look (build, face, hair, scars, etc.). No worn gear here.
- **Worn Equipment** â€” currently worn/carried gear only (weapons, armor, clothing, accessories). Not coins, loot piles, or inventory lists. Updates whenever the narrative explicitly shows a change to what they have equipped.

Splitting Body from Worn Equipment means the Lorebook Agent can keep gear in sync with the narrative (which happens often) without ever touching or rewording your character's basic physical description (which should stay stable). If you never customized your NPC/PC sections, you get the split automatically â€” no action needed. If you previously customized sections, your existing entries keep the old combined `Appearance/Species` header until you add the new sections yourself (or an LA update on that entry lazily patches it in place); nothing is force-migrated.

- **PC Body/Worn Equipment sync:** The first-party agent can update the linked Player Card's `Body` and `Worn Equipment` fields through `commit.appearance` / `commit.equipment`, targeting `{{user}}`, `player`, `pc`, or the PC's name. It never creates a PC lorebook entry. By default it never edits the PC's Species/Personality/Background/Habits/Strengths/Flaws; any PC section you mark **Mutable** in **Edit PC Sections** becomes eligible for automatic updates too (non-visual PC sections use `commit.core` with target `PC`).
- **Mutable toggle & Update Prompt per PC/NPC section:** Both **Edit NPC Sections** and **Edit PC Sections** include a **Mutable** toggle on every section (including custom sections) and save it with section presets. Each section has a **Base** description (used when creating or recording a card); when **Mutable** is turned on, a separate **Update Prompt** box appears so you can define when and how the Lorebook Agent updates that field automatically (and hide/disable it cleanly without deleting your text when toggled off). By default, **Body**, **Worn Equipment**, and NPC **Combat Profile** are mutable; all other sections start locked. Existing custom sections saved without a `mutable` flag keep the previous defaults until you toggle them.
- **Automatic vs Direct Prompt for other CORE fields:** On a normal automatic cadence pass, `commit.appearance`, `commit.equipment`, and `commit.core` only allow sections marked **Mutable** (by default, **Body**, **Worn Equipment**, and NPC **Combat Profile**). Create or fully replace Combat Profile from `## ACTIVE COMBAT STATE` (`[COMBAT]`). If a party NPC already has a Combat Profile, also patch lasting combat stats (max HP, BAB, AC, saves, HD, class features) from `## PARTY MECHANICAL STATE` after level-up / PARTY LEVEL SYNC â€” do not invent a new Combat Profile from `[PARTY]`, and do not rewrite one just because current HP or slots ticked. Locked NPC sections (by default Species, Personality, Background, Habits, Strengths, and Flaws) are blocked at both prompt and code level on automatic passes â€” the agent only sees ~two messages and can brick a character if it rewrites identity from thin context. To edit locked NPC fields, use **Terminal/Direct Prompt** in the Lorebook Agent tab (or `/lorebookagent â€¦` / Companion instruction): manual passes unlock the full eligible NPC CORE field set, including Species. Custom fields such as **Intimate Body** are separate from **Body**. The Lorebook Agent ignores stray parent IDs on non-location records. After a validation error, the retry includes the rejected tool call, truncated if necessary.
- **Cold-start gear seed:** On the **first** Lorebook Agent pass of a chat, if a `[CHARACTER]â€¦[/CHARACTER]` block exists in the State Memo, it is injected once as `## PLAYER CHARACTER SHEET (initial reference â€” one-time)` so Worn Equipment updates can be grounded in what is actually equipped. Later passes do **not** re-inject CHARACTER/INVENTORY; infer subsequent look/gear changes from the narrative.


### Events & Threads

The `EVENT` category tracks consequential world developments and unfolding mysteries, threats or arcs. Use quests for objectives the player has accepted. An event keeps a short, stable title and a chronological record of developments with their in-world date and time, such as `[Day 2, 10:42]`. Material escalations, reveals and resolutions add new lines while preserving earlier entries. Routine dialogue and minor actions do not need an entry.

### Relationships

Optional friendship/affection on NPC cards. Update methods (only one active):

1. **Narrator Regex** â€” parses annotations like `*(Friendship: Name +X â€” â€¦)*` / Affection from narrator output.
2. **State Tracker Tags** (default) â€” tracker emits `[RELATIONS]` command lines; code applies deltas. (Those blocks are stripped before memo merge so they donâ€™t leak into the GM memo.)

Caps default around Â±150 (per-chat override possible in Campaign Records under the gear âš™ï¸ in the NPCs header).

### Portraits & Visualization

- For a custom provider, open **Image Generation** from **Portraits** and select **Custom (OpenAI-compatible)**. Enter the API base URL and exact model ID. Multihog appends `/images/generations`. For example, [Inferway](https://inferway.ai/docs/image) documents `https://api.inferway.ai/v1` and `inferway/image-2.1-uncensored`.
  - For authenticated providers, use **Manage key** and enable **Send key to this base URL**. Editing the URL turns this off. Use HTTPS for remote providers. Leave it off for a local server without authentication.
  - Leave **Fixed size** blank to use normal dimensions, or enter a supported size such as `1024x1024` for every request. **Test generation** requests one image and may cost credits.
  - The provider must return an image synchronously in `data[0].b64_json` or `data[0].url`. Use direct download links. Redirects and asynchronous polling are unsupported.
- Portraits via built-in Image Generation (**Portraits** in Multihog Settings) **or** Pollinations.ai.
- Auto-gen toggles for linked PC, party, combat enemies, lorebook NPCs, locations.
- **Visuals/Map** (Lorebook Agent tab): location hero image when scene art is on, present NPC/PC tiles, and â€” while inside a mapped site â€” a knowledge-filtered site graph. Real-Time Visualization Mode is the *scene-art* generator; it is **not** required just to see the map tab. The Campaign Records / Visuals/Map switch appears when location images are on **or** the party is inside a mapped site. See **Persistent Maps** below.
- Real-time scene-art triggers: on location enter/change and/or every N outputs.
- **Image storage & quota:** Generated PNGs are automatically compressed to WebP before saving to SQLite. Managed image storage defaults to **2 GB** per user (configurable in **Multihog Settings → Portraits → Storage Quota**, including **Unlimited**). Stale unreferenced images are automatically reclaimed when approaching the cap, and **Image jobs** displays live usage with buttons to **Clean unused images** or **Delete ~1 GB of old images** (dangling references are cleared automatically). If an image write hits the quota, Multihog offers to clean unused images or delete ~1 GB of older images and retry.

### NPC Library

Multihog keeps a **global character library** (not chat-linked). Bookmark any campaign NPC or Player Card from Campaign Records (card bookmark, compact-list bookmark, or **Save to Library** on the Full Card). Open **NPC/PC Manager** from the NPCs header: view the Full Card, **Add as is**, **Play as PC** (installs the Player Card and asks the State Tracker to swap `[CHARACTER]`), Fit into Story (AI adaptation as an NPC), **Add to Party**, export, or remove. **Add to Party** creates a companion sheet using the shared progression guidance and applies the library portrait. **Edit Text** on a library card saves back to the library. Click the Full Card portrait to replace, generate, crop, or clear it (library storage only). Library rows show a portrait aligned with the action stack and the appearance plus personality blurb.

Export writes a single `.mnpc.json` package. The portrait is copied into that JSON as base64 so you can share one file; import restores the image into library storage. Campaign relationship numbers and chronicle/lore after `[CORE]` are not saved â€” only CORE identity, keywords, and the portrait.

### Slash command

`/lorebookagent` (aliases `/lbagent`, `/la`, `/router`):

- Default / `run` â€” normal pass
- `save [hint]` â€” save scene to lorebook
- free text â€” Direct Command (with lookback)
- `quiet=true`, `lookback=N`

For a one-off instruction to Lorebook Agent, open **Terminal/Direct Prompt** in the Lorebook Agent panel and enter the command there. Agent instructions go through the relevant Terminal/Direct Prompt tab. The State Tracker keeps its standalone ðŸ’¬ control; the map inspector has its own site-scoped Map Updater **Direct Prompt**. Whenever an agent commits changes, its **FINISHED** entry (or **RESULT** entry for State Tracker) includes a **Details** toggle to inspect the committed summary. For map updates, **Details** lists entity-level map changes (areas, routes, assets, player observations, and recorded causes) instead of internal scheduler or routing fields.

---

## Persistent Local Maps

Enable **Persistent Local Maps** under **Components**. The post-turn Map Agent handles creation and spatial updates. Turning the component off also stops automatic map-agent and World Evolution calls.

It gives dangerous DUNGEON sites and significant low-risk INTERIOR sites an objective room-scale layout, while towns and cities use a district-scale SETTLEMENT skeleton. Ordinary settlement structures are BUILDING assets without peer maps; they are lightweight containers populated on first entry rather than by Map Architect. Props are OBJECT assets. The map is current truth at its own scale. Child Location entries are player-observable history, not a second competing map.

The Adventure Companion cannot flip the Components checkbox or open Visuals/Map itself. Tell the player where those controls are. If they enable **Inject current site map** in CHAT options, the Companion receives the same knowledge as Visuals/Map with **Reveal All** off: visited interiors, discovered names, and unexplored neighbors as unknown. It must not invent hidden rooms, traps, or occupants.

### Champions and critical wounds

Map Architect and World Evolution can make an exceptional individual a **Champion** when creating them. A seasoned miller can qualify as easily as a dragon. You can also set **Champion** to **Yes** or **No** in the map asset editor for a single creature. Use **Reveal All** in Map Details to inspect the designation, injury and earliest recovery day. A group remains a group even with one member left.

In a World Evolution battle at a site or on the road, a Champion facing a lethal hit has a **70% chance** to survive critically wounded. The battle result stands. No ally dies in their place. An ordinary wound uses no save. A second lethal hit before recovery kills them.

The injury travels with the survivor and lowers their own combat contribution by one quality tier, down to the lowest tier. Removing Champion status leaves the wound intact. A Day 1 injury can heal from Day 4 onward if World Evolution finds adequate care and safety. Check the recovery reason in Map Details. Your character and companions keep their usual rules.

### World Maps and location tiers

Choose **Metric** or **Imperial** in the World Map. The selection applies in this browser and to new Narrator requests from it. Imperial uses miles for roads, territory radii and travel progress, and feet for direct offsets shorter than a tenth of a mile. Saved geography and travel calculations use kilometers.

When someone gives you usable directions, the Lorebook Agent should record the route right away. A shortcut or transit line can connect two places even if another road already joins them. Hearing a rumor about a destination alone doesn’t reveal how to get there.

At a site, the GM can see up to eight known routes from your location and up to eight connecting routes one stop farther out. This helps the GM plan journeys through a junction and use details you’ve learned, such as landmarks, departure times and service disruptions.

The welcome screen includes a single shared **World** bar at the top (**None (fresh world)** by default). Selecting a saved world there shows a read-only preview and applies across **Simulate** (opens that world's independent simulator in one click), **Character Creator** and **Instant Action**, each echoing the active target before launch. Use **Manage / Create** to open the World Library, or the **×** button to clear back to a fresh world.

**Instant Action → Advanced** uses the shared **World** selection. With a saved world, **Generate & Play** installs an independent copy and uses its lore and economy. Choose **Begin Adventure** after character creation to start narration. Clearing the selection restores the fresh campaign draft. Under **Manage / Create → Fresh campaign settings**, choose time and date, premise, imports, faction and NPC counts, world instructions, economy and whether character preferences guide generation. These settings apply at launch. Use **Create world** to save a reusable library entry.

Enable or disable **World Maps** under **Components**. Disabling it pauses spatial tools and map context without deleting saved geography.

Open **Lorebook Agent & Maps → Locations → World** or choose **World** beside Map Details. New campaigns start with an empty world, and when **World Maps** is enabled the Lorebook Agent automatically initializes the world map and assigns `T1`–`T3` tiers the first time it records a location (as long as there are no existing untiered locations). In an older campaign with untiered locations, choose **Ask Lorebook Agent** to propose the geography. Review may reveal GM knowledge. Check the evidence, inferred facts, hierarchy, routes and discovery. The review screen keeps the editor on the left and a live preview (map, sites, routes and location hierarchy) on the right. The preview refreshes as you edit, and **Move preview below** stacks it under the editor on narrow screens. Agent evidence, inferences and conflicts collapse into one notes panel that opens automatically when conflicts exist. Correct the proposal, resolve conflicts and use **Refresh preview** if needed, then choose **Confirm and enable**. You can also choose **GM → Classify manually**. Closing or cancelling before confirmation leaves local maps and the old map workflow in place. If the campaign changes during review, start a fresh review.

- **T1 Territory** has a fixed center and radius. Circles can overlap and can exist before any sites are placed. The party can travel, camp, and have encounters directly in open country without inventing a T2 site: the Narrator ends the Location footer with `[OPEN]` after the occupied territory path (for example, `Northern Lands, [OPEN]`), which displays as **Open Country** in the UI. `[OPEN]` is an occupancy marker, never a lorebook entry or mappable site—incidental open-country events route to the deepest occupied T1 territory, while World Map context continues supplying routes and nearby sites touching that territory so the Narrator can distinguish on-road vs. off-road travel and pace multi-leg journeys realistically. When the party enters or establishes a distinct persistent destination (such as a ruined fortress, cave network, or persistent enemy encampment), the Narrator replaces `[OPEN]` with the T2 site name and restores `[OPEN]` upon returning to open country. Use World for this scale.
- **T2 Site** sits in a territory and has one world position. It can have a local layout, such as a settlement or dungeon.
- **T3 Locality** belongs to a site or another locality. It shares the enclosing site's position. Local maps describe entrances and connections.

The Lorebook Agent can create missing ancestors and privately place a new site before the Architect builds its layout. Existing places keep their tier when mapped. Reveal a provisional place's name by editing that same entry. Keep tier codes out of titles. While **World Maps** is enabled, the party's current occupied location chain (`T1 → T2 → T3`) is automatically included in Narrator context and marked auto-active for the Lorebook Agent without consuming an activation slot.

**Player** opens by default. Hidden places are absent. Known places have a listing with learned directions. Located places have a marker. A filled marker means visited. A territory can set its own **Discovery** state in **GM → Edit geography** (`hidden`, `known`, `located`, `visited`, or `auto (from sites)`): an explicitly visible territory appears on the Player map even without any visible site inside it, while `hidden` keeps the region (and its child locations) hidden. Unset territories fall back to appearing once a site inside them is located or visited. GM view also shows empty and undiscovered territories. A road has its own discovery state. Visiting both ends never reveals it. Until both markers are visible, only learned road details appear. **GM** displays all geography without changing discovery.

In **Lorebook Agent & Maps → Locations**, hidden World Map sites and their child localities remain in the lorebook for the Lorebook Agent, but are hidden from the Locations tree and excluded from its visible entry and token counts by default. Use the **Show Hidden Locations** toggle next to **Expand World** to reveal them with a `HIDDEN` badge.

A **Journey** card appears fully expanded after the narration, immediately above any choices. With Smooth Stream on, the card unfolds over about 1.6 seconds, then gives you three seconds to read before choices appear. Replaying the reply with Smooth Stream repeats the card entrance and reading pause. Reduced motion skips the animation and keeps the reading time. The line connects your starting point to the actual stop. Road distances use the same named endpoint in either direction. The compass bearing shows overall displacement. If an encounter stops you, only the time and distance already traveled count. Decide how to respond, then ask to continue from there. Older cards stay expanded and reviewing them never moves the party or rolls again.

A gold **You are here** ring marks your party on the World map. At a site, the ring surrounds the site marker, which you can still select. On a mapped road, it follows your progress and stays where you stop for an encounter. In open country, it shows your last recorded position in the current territory. If the map has no position for you or you filter to another territory, the ring disappears.

In the full World map, choose **GM → Road traffic (debug)** to see groups traveling on roads under World Evolution, including those the party hasn't discovered. Arrows show travel direction at the campaign time shown under **Routes**. The list shows each destination and progress along the road. A group stopped with the party stays at the encounter point. This overlay starts off each time you open the GM map and never appears in Player view.

Older maps show dashed estimates based on the bounding box of each territory’s sites with a minimum radius of 10 km. Empty legacy territories start at the world origin. Estimates stay fixed when sites change. Check them in **GM → Edit geography** and use **Confirm estimated circle** or edit the radius or center. To protect private positions, estimates with unlocated sites are hidden from players until confirmed.

Drag the chart to pan. To pan with the keyboard, press **Tab** until the chart has a focus outline, then use the arrow keys. Zoom with + and −. Use **Recenter** or filter by territory. Choose a marker or list entry to inspect a site. Choose **Measure** and select two markers to compare their direct separation with the traveled route. A 29 km northwest separation might require 39 km along the Silt River trail. Distances display in kilometres by default. Use the units selector in the World map header to switch the display between metric (km, m) and imperial (mi, ft); the selection only changes how distances are shown. Lines are schematic. Opening lore or a private local map may reveal additional details.

Use **GM → Edit geography** to correct parent links, positions, routes or discovery. The first territory or site establishes the origin. Set a positive radius for each territory. Choose **Set anchor** to place a center or site relative to another territory or site. Leave bearing and distance blank to use the exact anchor position. For an offset, enter a compass direction or degrees clockwise from north, and a positive distance in km, m, mi or ft. Moving an anchor leaves other sites and circles in place. A site must fit inside every territory in its parent chain. If the preview reports a conflict, correct the site, parent or circle before confirming. The agent cannot expand an established circle. Check affected routes in the preview and correct distances that fall short of the direct span. To move a locality between sites, explicitly allow the site transfer. Save only after reviewing the preview. To rebuild the world map from scratch, choose **GM → Delete world map**; this clears territory circles, site positions and routes while keeping your location lore entries and local maps, then returns you to the **Ask Lorebook Agent** / **Classify manually** wizard.

To map a winding road, choose **GM → Edit geography → Add bend** on that route. Enter the bearing and distance from the starting site to the first bend, then from each bend to the next. The map connects the last bend to the destination automatically. For a road running four kilometres east and then six north, add one bend four kilometres east of the start. The recorded road length must cover the entire path. **Remove bend** joins the adjacent points directly.

### How a map is created

1. After a normal turn, the **Map Agent** checks the recent narration, location footer and existing map context. It selects no action, updates an existing map, populates a settlement building or creates a map for a qualifying dungeon, interior or settlement. An unmapped qualifying parent settlement can be mapped when the party enters a minor location within it. The narrator describes the scene naturally and does not need to call a map tool. Automatic map creation is disabled during active combat, and the Map Updater is skipped when combat is active with no active map.
2. For a new map, the agent gathers the context needed to generate the site through the server-owned `CreateAreaMap` tool. Creation is limited to one map per turn. Map generation validates the layout and assets before saving. Map Agent connections and prompts can be configured under Multihog Settings â†’ Persistent Maps.
3. A validator checks site/entrance identity, kind, scale, stable IDs, asset references, reciprocal passages, and that every room or district is reachable from the entrance. Invalid output gets up to two correction passes and is never partially saved.
4. On success, JSON is stored in the **root Location** lorebook entry as a hidden `[MAP]` block. The narrator only receives compact private prose, not the raw JSON.

After a map exists, the **Map Updater** keeps occupancy current on its own cadence (default: every turn) using the Map Updater connection. The player character (the memo's `[CHARACTER]` sheet) and `[PARTY]` companions never become map assets — they travel in the player bubble. The updater prompt lists their names explicitly so the model cannot add the player by mistake, and any matching CREATURE asset already on the map is required to be removed. **World Evolution** is a separate pass on its own connection â€” prefer a fast model, because Evolution can tick several sites in one turn. It advances mapped sites off-screen on normal interval, site-exit, or manual passes. The default Evolution interval is **5 in-world hours** for other maps and **1 hour** for the current map, and the default automatic scope is **every due mapped site**; these can be changed from Settings or the Lorebook Agent's World Evolution drawer. This update sets the Other maps interval to 5 hours once for every account. Later edits are saved normally. A **Current map** interval overrides only the site the party is in. The mapped-site list can set an optional per-map interval (blank inherits Other maps / Current map; `0` skips automatic ticks). The checkbox is only Run now / Selected maps â€” it does not turn a per-map timer on. Evolution's writer does not change with presence. Each request receives that site's Last Evolved timestamp, current in-world time, exact elapsed duration, a bounded backlog of its prior material commits and quiet checkpoints, and open causal threads (who killed whom, who occupied a vacuum, and similar attributed events). Closed-thread history is kept until it exceeds a user-settable token threshold (default 10,000; ~4 characters per token); a second call then compresses resolved/transformed events while currently open threads stay verbatim. Consecutive no-op passes accumulate their elapsed time, so very frequent Evolution cannot keep resetting the model to â€œnot enough time; do nothing.â€

The Map Updater uses the latest recognizable time in the recent narration, falling back to the memo time when necessary. When its Direct Prompt adds a room, `ADD_AREA` uses a name, knowledge, geometry lines and connections containing exact existing room-ID strings. Multihog generates the room ID; do not supply an ID, kind, detail or connection object. Ordinary connections become reciprocal `OPEN` routes. Use a flat `SET_CONNECTION` with `from`, `to`, `state` and `cause` for a locked, closed or otherwise detailed route. Invalid operations are rejected without a partial map save, and correction feedback includes the complete rejected operation when the ordinary excerpt would truncate it.

World Evolution's causal-thread briefings include both the operation and subject, such as `OPEN SET_AREA nave`; older subject-only history and compressed digests remain readable. A finished area observation can be closed with `SET_AREA` and an empty `geometry_append` array without changing the room's geometry. Off-screen clash batches are limited to 1–6 clashes in both the tool schema and the authoritative server validation.

Numbered Narrator choices are offers, not completed actions. Map Updater, World Evolution, and Lorebook Agent history receive them in bounded **OFFERED OPTION TEXT** blocks. Offered text alone cannot establish an observed or known fact, a causal thread, or a lore/EVENT/QUEST record; story-derived changes require explicit play and a Narrator-established outcome, and a later explicit outcome controls even when an earlier option was selected. Direct instructions and dedicated map-simulation passes have only their own narrow authority. User-written markup, Scene Archive, and other history views keep their existing behavior.

### Travelling inside a territory

With World Maps enabled and the tracker running, start from a placed site with a clear day or date and clock in `[TIME]`. Tell the GM what you do, for example “Walk down the Causeway at 4 km/h and check our bearings after an hour.” The Narrator can use **travel** once per reply to advance a leg, leaving time to talk, turn back or explore. A new journey estimated at two hours or longer pauses by its midpoint even on a quiet road.

A known road between sites in the same territory uses its recorded length for travel time. The party and other travellers follow the same mapped bends. Roads without recorded bends run straight between their endpoints, so two routes may share a line.

Try “Leave the Causeway and walk 200 metres north into the trees.” The party remembers where it left the road and which way it was going. You can ask to return to that spot, cut across to the closest point on the road, or head for another known road in the same territory. Say which endpoint you want to face. The approach takes time and stops when you reach the road. Say “Keep going” to follow it.

You can watch the road from cover. The GM considers passing groups, their distance and direction, and what the terrain lets you see or hear. Staying off the road doesn't automatically trigger an encounter.

You can also say “Walk straight toward Ash Beacon for an hour.” Using the landmark’s name keeps you on course even when its compass bearing is rounded. Ask “How far is Ash Beacon from here?” or “Which way is it from Millbrook?” to **survey** located sites in this territory without moving or spending travel time. A direct distance says nothing about whether the terrain is passable.

New places can be positioned from your current spot, from another landmark, along a mapped road, or by following a sequence of directions. For example, “three kilometres west of the mill, then four north” puts a site at the end of both legs. An existing unpositioned `[OPEN]` scene needs a placed starting site first. When you enter a newly recorded, visited T2 at the end of a travel leg, a unique matching site directly under the territory can take your position.

Travellers already on the same road can meet you head-on or overtake you. A successful detection interrupts movement and hands the scene to the Narrator. World Evolution holds those travellers while the encounter is active in open country. Continuing releases them. The travel tool itself does not transfer cargo, change orders or resolve combat. With standard random events enabled, the server checks after three cumulative hours of movement. Talking without moving adds no exposure. Custom RNG keeps its own rules.

Living forces on mapped sites can also depart along mapped overland routes or hosted gateways via cross-map transit (`DEPART_ASSET`), carrying their assigned items automatically and arriving on schedule. When opposing forces fight off-screen, World Evolution resolves the clash with the server-owned `ResolveClash` tool (opposed `2d6` autoresolve using authoritative headcounts, clamped modifiers, and enforced casualty ceilings, with dice math kept out of world prose). Overland groups crossing paths on the same route roll once against their combined `travel_posture` (`conspicuous`, `normal`, `cautious`, or `evasive`); if they meet, a dedicated en-route encounter pass resolves whether they **pass**, **parley**, **trade** (transferring cargo), or **clash** (using `ResolveClash`), and either side can continue with optional delay or turn back toward its origin.

Both Map Updater and World Evolution see stored asset durations and route details, including lock and break DCs. On their next applicable pass, they can resolve effects whose deadlines have passed in game time. World Evolution leaves effects in the party’s frozen area to Map Updater.

To prevent off-screen evolution from stalling into repetitive loops, World Evolution also includes **Curveball RNG** (enabled by default). When a site evolves over an elapsed window, the code backend automatically rolls against a configurable mean interval (default **96 in-world hours**, independent of tick cadence) and, if triggered, selects one of seven weighted evolution directions (Independent development, Personal initiative, Unintended consequence, External development, Historical resurgence, Opportunity or discovery, or Major disruption). The LLM does not make any tool calls for thisâ€”it simply receives the rolled curveball direction in its prompt. Both the toggle, mean interval, and category weights (totaling 100%) can be customized per campaign in Settings â†’ Persistent Maps â†’ World Evolution or the Lorebook Agent's World Evolution drawer (which also link to the [Curveball & RNG Guide](https://github.com/MultihogAurelius/MultihogRPGWorldSim/discussions/11)); the defaults are tuned for balanced variety across short and long runs.

Each selected map also receives any relevant unconsumed World Report prose and decides how to realize it locally. A report never launches an immediate all-map reconciliation. Lorebook Agent continues NPC/location/relationship records on a separate cadence and no longer emits `commit.map` or `[MAP_COMMIT]`.

The blue **MAP** badge on a root Location record and the details button in **Visuals/Map** open one shared inspector. **Reveal All** is remembered per chat. Until it is on, unrevealed map entries, raw JSON, and the content of material Evolution commits remain hidden, and Visuals/Map stays knowledge-filtered. Turning it on also fully reveals the Visuals/Map graph (named rooms instead of fog stubs) and unlocks an editable **Raw JSON** tab with **Save JSON** for direct map edits. The inspector shows that same graph below the Map Entries / Edit Map / Raw JSON tabs, lists Evolution history, provides **World Evolution: Run Now** (always scoped to only the map being viewed), and opens the **World Evolution Sandbox** for that site.

#### Edit rooms and routes

Turn on **Reveal All** and choose **Edit Map** on an existing map. This edits the current campaign. Select a room on the graph or in the room list. You can rename it, change its knowledge level and write one description or geometry fact per line. Move the party before renaming or removing its room.

The flag marks the default entrance in **Reveal All**. In **Edit Map**, select a room and choose **Set Entrance**, then **Save Map**. Visitors without a specific destination arrive there. Routes with a named destination still use that room. Changing the entrance leaves occupants, locks and player knowledge alone. You can undo the change or discard the draft. Choose another entrance before removing the current one.

In new **The Salt Below** worlds, the provisioner saves camping supplies for the party. Background sales cannot spend them. Package authors can set `partyReserve: true` on a stationary counted OBJECT or LOOT asset to protect it from automatic removal, relocation and depletion. Confirmed party transfers can spend it. Seeing the goods alone does not reveal the exact balance.

**Create or Manage Worlds** opens the saved World Library, where you can create, import, preview (with an interactive world map), rename, duplicate, export, or delete explicitly saved worlds. Choose **Create world** to pick between **Generate with AI** (creates connected sites, roads, factions, and lore via the World Generation / Map Architect connection with a live map preview), **Starter World** (**The Salt Below** ready to simulate or play), or **Blank Scaffold** (minimal placeholder regions and sites without AI). Validation errors stay inside the dialog without clearing your inputs. From a campaign's **World Map** header or campaign **Simulate a World**, choose **Export World As…** to save a reusable copy into the library.

An imported world can report a missing or outdated entrance link for a nested map. The world still imports, and the Narrator skips the preview for that connection. With a valid link, the GM receives a private preview of the opposite threshold when the party reaches a gateway, including current physical features, hazards and occupants. For deeper crossings, sibling entrances, or return trips within the same turn, the Narrator can also call the private read-only connected-map lookup without moving the party, revealing secrets, creating maps, or advancing time; approach prose streams cleanly into the same reply. Looking through a threshold and crossing it are separate actions.

Generated regions space their sites using the draft's compass hints and fit the map to the stated road lengths. Route labels appear where they fit, and the Routes list includes the names and distances. To reposition sites in a saved campaign, open **World Map → GM → Edit geography**.

Choose a world on the welcome screen, then use **Instant Action → Advanced** to customize and review the opening.

**Simulate a World** opens with a clean **Simple** mode by default and a **Simple | Advanced** toggle (remembered across sessions):

- **Simple mode** shows the world map, quick duration presets (**+1 Hour**, **+8 Hours**, **+1 Day**, **+1 Week**), optional **Run continuously**, an optional event box (e.g., *"Early snow closes the mountain pass"*), a compact active-journeys strip (when journeys are in transit), and a readable **Chronicle** feed.
- **Advanced mode** reveals **Edit Geography** (manual + AI drafts), per-site **Scope**, exact duration and tick interval hours, **Regional reports** and **Curveballs** toggles, **Delay Journey**, timeline filters, branch comparison, raw field diffs, **Diagnostics**, **Current site state**, and **Write Account / Request Advice**.

From the welcome screen, clicking **Simulate** with a saved world selected jumps straight into that world's independent simulator; with **None (fresh world)** selected, it opens the simulation-focused World Library view highlighting any active independent simulations first. From inside an active campaign, it opens from Campaign Records, the map inspector, or Evolution Sandbox.

If the campaign has no clock, enter its starting time in **Simulate a World**. **Advance World** advances time in the current campaign. Worlds without local maps can produce regional reports. Continuous runs can stop after the current tick. **Enter Play** closes the control room and returns to the current campaign.

Drag a room to arrange the graph, or Tab to it and press Enter to select it. Arrow keys move the focused room by 10 units. Hold Shift for single-unit adjustments. Drag empty space to pan. Escape cancels a drag. Each completed drag is one undo step. **Reset Layout** restores automatic placement for the entire site and can also be undone.

**Save Map** keeps the arrangement for this site in this campaign. **Discard** leaves the saved layout alone. New and copied rooms start with automatic placement. Moving a room leaves its description, routes and party knowledge unchanged. With **Reveal All** off, the graph always uses automatic placement.

- Enter a new room name and choose **Add Room** or **Copy Geometry**. Both create an unrevealed room with an open route back to the selected room. Copying leaves occupants, assets and other exits in place.
- Choose a destination and **Connect** to link existing rooms. Set the passage state and describe conditions such as which key fits the lock. Editing or unlinking a route affects both directions. Keep every room connected, using a locked or blocked passage where appropriate.
- **Remove** also removes the room’s routes. Resolve any asset location, previous location or patrol route references first. Use **Manage Entities / Assets** or **Raw JSON** outside the editor for those changes.
- **Undo** and **Redo** apply to this draft. **Discard** leaves the campaign alone. **Save Map** validates and replaces this site’s map, preserving the party’s last observations. Turn off **Reveal All** to see what the party remembers. If a save loses its acknowledgement, **Retry Save** repeats the same request. **Reload** drops the draft and reads the latest saved map.


The shared map inspector also has a labeled **Direct Prompt** for one-off Map Updater instructions scoped to the site open in the inspector. Use the Map Updater tab in **Terminal/Direct Prompt** for general agent commands.

Repeated `CreateAreaMap` calls do not replace an already attached room graph. Every Persistent Maps turn injects a compact `[MAPPED_SITES]` list; hosted rows are marked `inside <Host>`. Deepest footer activation wins: a mapped peer becomes active inside its host, while a BUILDING or unmapped SUB site leaves the settlement active, and exiting the peer returns activation to the settlement.

`DUNGEON` and `INTERIOR` maps are **room-scale**. DUNGEON is for significant high-risk sites; INTERIOR is for significant low-risk multi-room sites such as a palace, guild headquarters, monastery, or recurring base. `SETTLEMENT` maps are **district-scale**: gates, plazas, wards, and major landmarks. Shops, inns, chapels, and ordinary homes use BUILDING; market stalls, wells, statues, chests, and other props use OBJECT.

For a nested dungeon, use the full path and current room in Location, e.g. `Khanduras, Tristram, Cathedral Approach, Depth 1 — Cathedral & Catacombs, Desecrated Nave`. Multihog can follow successive gateways when each named child identifies a unique map on its parent. It restores omitted gateway names and normalizes case or punctuation when the exact room identity is clear. The map title alone does not establish a room.

If Location names a gateway and the exact room beyond it, Multihog can restore the child map title when the gateway leads to one matching room and the host has no competing room or building. If several child maps match, the reply stays in the draft until the location is resolved.

The Map Updater and World Evolution use the selected map's identity to distinguish the occupied site from nearby or similarly named maps. Only the occupied map gets the party's frozen area during Evolution.

If a reply follows a turn inside any mapped site, including a settlement, and has no usable Location field, Multihog keeps it as a draft for review and downstream agents do not process it. The previous location alone cannot establish where the new scene ended. Open-country replies keep their existing rules.

Before saving a reply that names a mapped dungeon or interior, Multihog checks the path and room. If only the gateway is missing, the server restores it without an extra GM call. Room names can include commas, slashes, and balanced parenthetical qualifiers. For a missing or unknown room, the GM gets up to two attempts to return just the room name. The server fills in the full path. The correction request includes the path, mapped room names, previous location and up to 1,600 characters from the end of the scene. The rest of the reply stays intact. If neither succeeds, the turn stops with the draft retained and downstream agents do not process it. Settlements can still use districts. The GM should reuse mapped approaches and sites when the story uses a nickname. Before automatically creating a similarly named map under the same parent, the Map Agent must explain what distinguishes the two places. If it cannot, creation is skipped.

When first creating a settlement, manual creation can include exact existing DUNGEON/INTERIOR peer names. They become SUBDUNGEON/SUBINTERIOR slots and retain independent room graphs. Map Architect may also seed an occasional unmapped SUBDUNGEON or SUBINTERIOR when the settlement premise strongly supports a future persistent peer site; ordinary structures remain BUILDING, and these seeds should be sparse. While a settlement is active, calling `CreateAreaMap` for an exact BUILDING or SUB site explicitly promotes/links it; Map Updater and World Evolution never guess promotion. The tool uses the exact asset name, while the resulting map is stored under `Settlement :: District :: Asset`, reusing that child Location entry when it already exists. Hosted maps remember their settlement and exit district without loading the parent map.

Inside a hosted room-scale map, the Location footer includes the exact current map area after the full host pathâ€”for example, `Ashford, North Residential Streets, Residential House, Kitchen Passage`. The area tier drives Map Updaterâ€™s player placement and the current-room highlight.

When an action exits a hosted map through its direct gateway, end the Location footer at the canonical host gateway path. Drop the child map title and child room; never append the host gateway as another room inside the child. The post-action reminder supplies that host path when the exit is available. Automatic Map Updater passes also reject a new child room that copies the direct host gateway as `HOST_GATEWAY_AREA_CONFLICT`. This narrow hosting guard does not ban distinct interior names, change manual/Evolution write authority, or retroactively rename existing maps. Earlier story can still supply missed facts inside the current child map, but host, exterior, and pre-entry geometry must remain on the host. A footer that tries to place the direct host gateway inside its child is retained as a draft for correction instead of committing downstream updates.

### What the map stores

Mapped doors, passages and traps can carry DCs and mechanisms established when the map is created. The Narrator is instructed to preserve these unless the underlying conditions change. Situational modifiers apply separately, and a valid bypass can avoid a roll. The existing detail text can separate an observed clue from hidden mechanics with a [PRIVATE] suffix. The Narrator and Reveal All retain the full detail; player-facing map views and the Adventure Companion show only the public portion. Older ambiguous details containing DCs, suspected trap details, or unknown route details are hidden until explicitly separated, without changing stored facts.

- **Areas** (rooms/passages): geometry, routes, and knowledge `UNREVEALED` | `DISCOVERED` | `VISITED`.
- **Assets** (creatures, traps, loot, hazards, corpses): one site-level identity with a current `location`, plus knowledge `UNREVEALED` | `SUSPECTED` | `KNOWN`. `location` normally names an area, but BUILDING may contain creatures, groups, objects, loot, hazards, and traps; creatures/groups may carry objects and loot. Moving a container carries its contents.

Every BUILDING starts with a private first-entry population gate. When the completed GM footer first names that BUILDING, the normal Map Updater call runs even if its cadence is not due, uses the recent narration plus district/building facts, adds suitable contained assets (or records that it is intentionally empty), and clears the gate atomically. A GM-authored rumor may seed a contained asset as `SUSPECTED` without consuming first entry. World Evolution can populate a never-entered BUILDING off-screen and clears the same gate when it does. BUILDING never gains rooms, geometry, connections, or its own peer map through this process.

With **Manage Entities / Assets** enabled in the shared map inspector, you can add, edit, move, or remove assets. Edits include supported occupancy fields such as name, kind, count, status/knowledge, and lasting details. This is for correcting map occupancy; it does not edit room geometry or routes. A failed save can be retried or reloaded from the inspector.

Killed creatures stay on the map as `DESTROYED` / `DEAD` in the room where they fell, with `cause`, `actor`, and `changed_at` when the writer supplied them. Location chronicles are history; `[MAP]` is current occupancy. Taken loot is the weaker case (it left the room, but identity should remain). Asset `detail` is a lasting occupancy note (who remains, who was destroyed), not the current combat beat â€” mid-round targeting, poses, HP, and temporary conditions stay in the combat tracker. Cause/actor/since are why it became true, who did it, and when. The State Tracker `[ LIVE ]` arrows roll that occupancy back with the memo snapshot.

### When the map is active

Activation uses **whole location segments**, not substring matches and not first-segment-only. Deepest matching mapped segment wins.

| Current location | Map |
|---|---|
| `Hall of the Ember-Ancestors, Threshold` | on |
| `Whispering Woods, Forgotten Tomb` | Forgotten Tomb on (region wrapping) |
| `Forest Near the Hall of the Ember-Ancestors` | **off** (nearby mention only) |

Leaving the site stops `DUNGEON_REALITY` injection without deleting the map; returning resumes it. The `[MAPPED_SITES]` index stays in context so the narrator still knows which maps exist. On mapped turns, the server commits one versioned occupancy record atomically with each assistant message in SQLite (reconciled before post-turn agents run) and projects the visible `(Location: ...)` footer from that committed fact. Breadcrumbs are derived live from map and area IDs so renaming a site, gateway, or room never moves the party; downstream agents (Map Updater, Map Architect, World Evolution, Lorebook Agent, Adventure Companion, Scene View, World Map, World Currents, and scene art) all read the same committed occupancy fact. The former duplicate post-action breadcrumb reminder, standalone `narrator:location` room-repair call, and unused `inspect_connected_map` tool have been retired; legacy chats migrate unambiguous footers once after a verified backup while marking ambiguous entries `uncertain` for review. While inside, the GM receives compact occupancy prose (including each asset's latest Cause / Actor / Since when present) plus a short Recent site activity briefing — open causal threads, recent material Evolution commits up to a token ceiling (default 2000; never mid-cut), and DIGEST rows — not the full Evolution ledger. Commit lines omit the site name.

### Player vs GM views

With **Reveal All** off, the map and Adventure Companion show what the party last learned. If you see a patrol in a new room without counting its members, the Map Updater can update its location and keep the last known count. A credible report can also update a remembered fact. Existing campaigns start from the map's current visible facts because earlier observations were never recorded.

Turn on **Reveal All** to see the live map or manage assets. The Narrator and World Evolution use this live state. Manual edits and off-screen changes do not update the party's read-only view until the party learns about them.

- **Visuals/Map** (Lorebook Agent): knowledge-filtered node graph by default â€” visited rooms named, discovered rooms dim, unrevealed neighbors as unlabeled `?` stubs. With **Reveal All** on (remembered per chat), every room is named. Drag to pan; click a revealed room to open its location record. The list button opens the shared map inspector (graph, rooms, geometry, routes, assets). Unrevealed rooms and assets stay hidden unless **Reveal All** is on. The graph can be popped out into its own window.
- **MAP badge** on a mapped root in Campaign Records: opens that same shared inspector, restoring the remembered **Reveal All** state. The inspector shows the site graph below Map Entries / Edit Map / Raw JSON, plus World Evolution History, a site-scoped **World Evolution: Run Now** action, and **World Evolution Sandbox**. Raw JSON and material Evolution details are also protected by Reveal All in both entry paths. The adjacent **X** removes only the private `[MAP]` from that Location root (CORE stays; Evolution history for the site is cleared). Unmapped location roots show a muted **+ MAP** control. **Auto** spends one Map Architect turn to infer entrance, kind, scale, threat, a detailed generation prompt, and a separate brief description from the location lore plus recent story, then generates the map. **Manual** exposes the same fields. The Locations header **Add mapped location** button creates a new root and its map. **Auto** takes a name, optional brief, and story lookback (0 = no chat). **Manual** is the same fields filled by you; the location name is always added as a keyword. The narrator, CYOA, and chat are not involved.


The Visuals/Map tab does **not** require Real-Time Visualization or location scene art. Those are for generated pictures. The map tab appears when location images are on **or** the party is inside a mapped site.

### Map Architect settings

Settings â†’ **Persistent Maps** (left rail, just below Lorebook Agent): three connections (Map Architect, Map Updater, and World Evolution), then nested drawers for **Map Architect** (story lookback, output budget and architect prompt), **Map Updater** (run every N messages, occupancy prompt), and **World Evolution** (the **World Evolution Sandbox** button at the top, last/next in-world schedule with Override and Reset Timeline, 5-hour default interval for other maps and 1-hour for the current map, optional per-map hours on the site list, story lookback of recent chat supplied to every due map (default 20 user turns; 0 skips; the prompt applies only facts relevant to each site), maps-per-tick scope, checklist, and evolution prompt). The displayed schedule summarizes the per-site Last Evolved clocks using each map's own interval; every actual request uses the selected map's own clock to compute elapsed time and combines it with that map's retained Evolution trajectory and open causal threads (killed-by, occupations, and other attributed events). **Reset Timeline** clears those per-site Last Evolved clocks but deliberately keeps the retained Evolution history/backlog and threads. The **World Evolution Sandbox** is the balancing tool: advance or set `[TIME]`, spawn or kill entities with cause and actor, evolve one map, simulate N ticks without playing through the campaign, or undo/redo the last Evolution or Simulate pass (restores the map, `[TIME]`, Last Evolved, and Evolution memory, then optionally runs that same pass again). The Lorebook Agent panel has a collapsible **World Evolution** drawer beside **World Currents** with its ON/OFF badge, the **World Evolution Sandbox** button at the top, Last evolved / Next evolution readout, other-maps and current-map intervals, automatic scope for scheduled passes (current map, N maps, every due map, or selected maps), randomization/count controls where applicable, **Evolve Now**, and **Reset Timeline**. Its **Evolve Now** runs the current mapped site immediately; the map inspector's Run Now remains scoped to only the site being viewed, while the automatic scope governs scheduled passes. World Currents has a matching agent-panel drawer with its interval, locations-per-report control, and **Fire Now** action. Connection profile, model, and preset are under **Connections & Models**, with shortcuts on the Persistent Maps tab. The full map-authoring specification is supplied to the Map Agent. The narrator receives read-only map context. The header play button (**Run Research Now**) still expands into **Lorebook Agent**, **Map Updater**, or **World Evolution** for broader manual passes.

---

## World Currents

World Currents tracks wider developments in World Reports. World Evolution applies relevant reports as each site evolves. A grain shortage might affect an entire region, while a merchant convoy can carry supplies from one town to another.

World Currents (WP) is the fourth major simulation pillar: a macroscopic backbone so the GM thinks beyond the playerâ€™s bubble. It is enabled by default on new installations; its ON/OFF control is in the Lorebook Agent panel or Settings â†’ Persistent Maps â†’ World Currents. WP also requires Lorebook Agent to be enabled.

Every X **in-world** hours (default 24), WP injects a World Report into context (stored in `{prefix}_World`, injection every turn while active). Example flavor:

> World  
> [01 Jun 3029, 08:00 AM] - First Prince Hanse Davion reviews urgent planetary status updatesâ€¦

### Deterministic trigger

JavaScript checks `[TIME]` in the State Memo after State Tracker updates. The AI writes the report; it does **not** decide whether to generate one. WP requires Lorebook Agent enabled. First successful TIME parse stamps a baseline and does not fire; later elapsed intervals fire reports. Manual **Generate Now** is always available.

WP is location-centric and deliberately divorced from granular map entities. It receives a rotating set of selected locations' readable lore dossiers, including sublocations and pertinent entity facts, but every `[MAP]` block is stripped. Entity facts are constraints and continuity context, not simulation subjects. WP writes directional prose about location-scale conditions plus a `Wider Currents` section for regional or global patterns; it does not write JSON deltas or decide rooms, assets, patrols, or encounters. World Evolution and the GM independently realize those pressures at their own levels.

The same report creates two pressures. It biases the narrator immediately through normal World Report injection, rumor, and improvisation. It also waits as prose for relevant maps. During a map's next ordinary Evolution pass, Evolution interprets that prose against current reality, chooses a concrete manifestation, and records the report as materialized, already realized through play, or considered. This avoids immediate fan-out and duplicate realization.

Previous trends are causal state, not a command to escalate. WP may intensify, persist, plateau, fragment, transform, backfire, resolve, reverse abruptly, or supersede a trend when plausible. â€œBuild on previous trendsâ€ means preserve causal continuity, not linearly continue the same direction forever; a credible reversal is allowed when the macro situation changes.

### External Drift (Curveball RNG)

To prevent World Currents from settling into repetitive loops, WP includes **External Drift** (enabled by default). Whenever WP runs, the code backend automatically rolls development types, magnitudes, and optional domain/origin constraintsâ€”with optional temporal scaling around a reference interval (default **24 in-world hours**)â€”and injects only the final rolled results into the WP prompt. The LLM is never burdened with tool calls or extra turns for these rolls.

Both Settings â†’ Persistent Maps â†’ World Currents and the Lorebook Agent's World Currents drawer expose the External Drift menu (with a link to the [Curveball & RNG Guide](https://github.com/MultihogAurelius/MultihogRPGWorldSim/discussions/11)):
- **Dynamism Preset**: `Stable`, `Dynamic` (default), `Volatile`, or `Custom` (which unlocks editable **Custom Development Probabilities** and **Custom Magnitude Probabilities** tables, each totaling 100%).
- **Roll toggles & Reference Interval**: Toggle Domain Rolls, Origin Rolls, and Temporal Scaling, or adjust the reference interval.
- **Force development**: Optionally force development rolls even when no in-world time has elapsed.

The default settings are tuned for steady variety across typical runs, while full customization is available per campaign.

### Quick Start Guide

The optional **World Skeleton** is mainly for empty or sparse worlds. It seeds locations, factions, and conflicts so there is something happening in the background beyond the player's immediate surroundings. If you used **Expand World** to bring in an existing setting, you can usually skip the first two steps. World Reports already draw on the imported campaign lore for the locations they cover.

1. **Skeleton Source** â€” this replaces the former Atmosphere Summary and can be a short thematic seed or a detailed description of what you want the world and skeleton to be. Auto-Generate remains intentionally conservative: it derives a generalized backdrop from recent chat without copying named characters, party members, locations, factions, or plot events.
2. **Generate Skeleton** â€” the macro-only skeleton creates locations, factions, and conflicts. It has no NPC output category, does not create named NPCs, and does not promote granular entities into simulation subjects. Legacy NPC skeleton entries may remain in older campaigns, but WP ignores them; established ordinary NPC lore may still constrain a location dossier.
3. **Location Rotation** â€” choose how many location dossiers each report covers (default 3). The oldest-unadvanced dossiers go first; optional randomization only breaks ties among equally old locations. This setting is available in Settings and in the World Currents drawer in the Lorebook Agent panel.
4. **Generate the First Report** â€” Generate Now or wait for the interval. The report enters narrator context immediately and becomes lazy input to later World Evolution passes.

### Tips

- 24h in-world is a solid default; try shorter/longer intervals.
- Injection position/depth changes how prominently reports sit near recent messages.
- WP is optional but deepens simulation by making locations and wider currents change beyond the player bubble.

---

## Quests (player-facing)

Deadlines and Frustration are enabled by default. For timed NPC quests, the quest log shows the giver's mood beside the deadline. Hover over the bar to see the current mood score. Turning off Frustration leaves the time progress bar in place.

Enable the Quests module (and optionally Deadlines / Frustration) in settings. Accepted quests appear in the tracker UI. Difficulty is narrative-only â€” the system does not soft-cap quest danger to party level; if you accept a dragon hunt at level 2, that is on you.

---

## CYOA Mode

When enabled in narrator configuration, the GM ends turns with numbered courses of action (often with emojis). Multihog turns those into clickable chat buttons. **CYOA Mode Settings** supports narrative-decided choice counts or custom choice slots, reusable presets (including import/export), clickable choices, and optional choice-history trimming in AI context. Appearance options control colors and formatting. Cartridge export can include CYOA config.

**Use DC in choices** controls whether each proposed choice shows its Difficulty Class. When enabled, the narrator commits to the DC before seeing the next RNG Queue batch. When disabled, it omits DCs and can resolve a check with `RollTheDice` after the player selects a choice. The setting is under CYOA Mode Settings; the Companion cannot change it.

**Pre-Seeded Only** RNG is the recommended pairing with CYOA Mode. This is because the rolls are embedded in the choices, for example DC 17. The GM is forced to commit to a roll prior to seeing the next pre-rolled RNG batch. It cannot engage in sycophancy to the player by fitting the DC to the roll it knows beforehand, which is theoretically possible otherwise. CYOA mode closes this door completely, just like RollTheDice calls close it outside of CYOA mode.

Of course, you can use CYOA mode with tool calls, but it's inefficient because the GM will call the tool after every choice with a roll baked in, causing you to incur the input token cost of the existing context. It gives no functional benefit over the pre-seeded RNG with CYOA mode, only causes cost and latency.

---

## Game Systems Wizard & Cartridges

### Prompt Library

Under **Customization**, click **Prompt Library** to open a centralized authoring workspace covering every editable AI prompt, newly exposed gameplay template, dynamic custom snippet/module, and fixed technical contract across the framework. The badge beside the heading displays how many prompts currently differ from their factory defaults.

The Prompt Library is an intentional second access pointâ€”it never stores a separate copy of any prompt. Every save and reset writes through the exact same SQLite-backed component or catalog owner used by the original settings editor, so edits made in either location immediately stay in sync across refreshes, chat switches, and Game Cartridge loads.

Controls include:

- **Categorized navigation**: collapsible groups covering Narrator & Core Play, Character Creation, Progression & Combat, State Tracker, Lorebook Agent, Adventure & World, Persistent Maps, Portraits & Visuals, and Game Systems & Contracts.
- **Full-text search**: matches prompt names, descriptions, IDs, and actual prompt body text (including factory defaults) with highlighted matching excerpts so creators can locate terms such as `D&D`, `Hit Dice`, `XP`, `Class`, `spell slots`, `BAB`, or `GP`.
- **Filters**: `All`, `Modified`, `Cartridge`, `Editable`, and `Read-only`.
- **Spacious editor**: vertically resizable monospace editor with line, character, and approximate token counts, plus contextual click-to-insert placeholder documentation.
- **Compare Default**: shows a readable highlighted line diff against the shipped factory default.
- **Preview Expanded**: displays dynamically assembled prompt output (such as the full managed Narrator prompt, Character Creation request, State Tracker core prompt, World Currents prompt, CYOA block, and portrait prompts) without making AI calls or mutating campaign state. Representative example data is clearly labeled.
- **Copy Prompt**, **Reset to Default** (with confirmation; relocks unlocked Narrator sections or restores shipped text), and **Original Setting** navigation.
- **Safety**: tracks unsaved drafts, prompts before discarding failed saves, fences campaign-scoped writes against chat switches, and fails closed on revision conflicts. On narrow screens, the sidebar collapses behind the **Prompts** toggle.

### Newly Exposed Gameplay Templates & Read-Only Technical Contracts

Gameplay and creative instructions that were previously hardcodedâ€”including **Core Progression Rules (Multihog Core)**, **Spell Preparation Rules/Eligibility/Advisor**, **Level-Up Agent**, **Party Recruitment**, **Combat Initializer**, **Combat Batch Death Rule**, **Bench Return Guidance**, **State Tracker Progression/Long Rest/Recruitment/Direct Prompt XP rules**, **Economy Pricing Rule**, **Narrator DC Scale/Narrative/Relationship/XP Award rules**, **Character Creation Gear/XP/Time hints**, **Map Architect Topology & Briefs**, **Map Agent Stage A Classifier**, **World Evolution Authority Rules**, **Adventure Wizard Economy & Opening Narration**, **World Currents Runtime Rules/Consolidation/Skeleton Source**, **Lorebook Cleanup/World Import/Combat Aftermath/Scene Archiver/NPC Naming**, **Adventure Companion Persona**, **Game System Section Generator framing**, and **Biography Style**â€”are now editable through the Prompt Library and portable in Game Cartridges. When customized, the original shipped wording remains visible as the factory default and can be edited incrementally without reconstructing prompts from scratch.

A small set of structural contracts remain **Read-only** (inspectable and searchable with explicit explanations) because deterministic server plumbing depends on them:

- **State Memo Injection Preamble** â€” protects read-only tracker state integrity on Narrator turns.
- **State Tracker `[PATCH]` Wire Protocol** â€” coupled directly to the line-edit parser.
- **Companion 4-Action Security Boundary** â€” enforces the four sanctioned Companion tool intents and XML fallback syntax.
- **Map Updater / World Evolution Direct Command Prompts** â€” enforce transaction operation schemas and player-bubble freeze safety invariants.
- **World Evolution En-Route Encounter Prompt** — enforces the mid-transit encounter JSON schema, cargo custody rules, and mandatory `ResolveClash` combat contract for overland road meetings.

### Game Systems Wizard

The **Customization** tab manages the **Prompt Library**, Game Systems, the main GM system prompt and Game Cartridges. Its shortcuts open **Lorebook Agent**, **Persistent Maps** and **State Tracker**, where the respective feature prompts and settings live.

Describe a mechanic in plain language (e.g. â€œreputation systemâ€). The wizard drafts a linked pair:

1. A **GM sysprompt section**
2. A **State Tracker module**

Review both in the forge (edit, regenerate either/both, iterate with feedback, set effect owner), then save as a Game System bundle. No tool-calling required for this flow â€” it is tag/prompt based.

Game Systems are deliberately atomic bundles. In **Manage Game Systems**, choose **CHAT-BOUND** or **GLOBAL** for the Game System itself; its linked tracker module and GM prompt snippet inherit that scope and enabled state together. They cannot be scoped independently. If you need only one piece to behave independently, recreate that module or snippet as a standalone item.

## Why is the Game Systems Wizard Good?
The wizard can draft linked game rules and tracker instructions without requiring you to know the framework internals. A model with strong instruction following and enough output budget generally produces more complete drafts; no particular model is required. Review the generated prompt and tracker module before saving the Game System.

### Game Cartridges

Export/import a portable setup (`multihog-game-cartridge` format), organized into selective-load groups:

- **Character Creation**: D&D and custom creation templates, gear/XP/time hint templates, genre rules, and selection defaults
- **State Tracker & Narrator Rules**: extractor prompt, user prompt suffix, modules, block order, stock prompts, Narrator DC/narrative/relationship/XP-award rules, Economy Anchor & pricing rule, RNG/time-format flags, and custom RNG configuration
- **Progression, Recruitment & Combat**: progression library & settings, Multihog Core & Spell Preparation rules/prompts, Level-Up Agent, Party Recruitment, Combat Initializer, enemy death rule, bench trigger mode, and bench return guidance
- **CYOA Mode**: choice-slot setup, custom prompt, button appearance, and saved presets
- **Game Systems & Custom Fields**: custom game systems, custom tracker fields, Game System Wizard prompt, and section generator framing
- **Character Sheets**: NPC/PC core sections, presets, relationship bar toggle, `[RELATIONS]` delta prompt, and biography style
- **Portrait Generator**: NPC, character, and location portrait prompt templates, NPC inclusion toggle, word target, and saved presets
- **Lorebook Agent**: researcher agent prompts, module definitions, custom tags, cleanup, world import, combat aftermath, scene archiver, and NPC naming rule
- **Map Architect**: topology, placement, briefs, Stage A classifier, occupancy updater, World Evolution prompt/authority rules/curveballs, and compression prompt
- **World Currents**: report generation prompt, runtime contract, skeleton prompt, consolidation prompt, skeleton source extractor, and drift settings
- **Adventure Wizard**: entity, integration, scenario, economy anchor generator, and opening narration direction prompts
- **Adventure Companion**: Companion persona and conversational guidance (the 5-action security boundary remains fixed)

Loading a cartridge merges game systems, tracker modules and prompt sections into the shared libraries. The selected groups change which items are active in the current campaign. Other campaigns keep their selections, including Game System Wizard creations. Re-imports reuse progression documents with identical titles and text, even if the IDs have changed.

Older cartridges missing newly added keys automatically fall back to factory defaults when loaded.

**Not** included: API connections, credentials, personal UI preferences, or live per-chat memo/campaign state. A virtual **Stock** cartridge represents factory defaults.

In **Manage Game Cartridges**, set **Use for new campaigns** to any saved cartridge (or leave it on **Stock / Narrator Defaults**). When a new campaign is created with no chat open â€” including from **Character Creator**, **Instant Action**, or a blank new chat â€” it initializes that campaign's per-campaign setup from the chosen cartridge (Control Room sections, tracker modules, block order, stock prompts, extractor prompt, Character Creation rules, progression documents & rules, CYOA config, RNG/dice rules, relationship bar toggle, and time/date format) and additively registers any missing progression documents, linked Game Systems, snippets, and custom modules without altering existing campaigns. Deleting the selected cartridge automatically resets this setting to **Stock / Narrator Defaults**. Global settings (Lorebook Agent, Portraits, Map/World prompts, NPC/PC sheet layouts, and CYOA visual theme) still apply only when you explicitly click **Load** inside a campaign. New chats started while an existing campaign is open continue to inherit from that campaign, and branches continue to inherit from their source campaign.

---

## Themes & Appearance

Built-in visual themes: Match Multihog Dark Lite, Hacker, Fantasy, Hologram, Pacific Cove, Cherry Blossom, plus **Custom** via AI Theme Wizard (describe â†’ New / Iterate / Save to library). Optional scenario art behind the tracker panel; separate backdrop options for the detached Lorebook Agent window.

---

## Narrative Components (high level)

Configurable narrator-side behaviors include:

- **Narrative Pacing** modes: Normal (no length instructions), Shorter Outputs (modest length), High-Agency, and Downtime
- **Benched Party** handling (ties into WP eligibility)
- **Relationship Tracking** sections in the GM prompt
- **Persistent Maps**: hidden maps for dungeons and significant interiors (room-scale) and towns/cities (district-scale), created by the post-turn Map Agent
- **CYOA** choice presentation
- End-of-output footer reminders so the GM closes turns in the format the State Tracker expects

---

## Customization Without D&D

You are not locked to wizards and goblins:

1. Disable or delete stock modules you donâ€™t need.
2. Add custom fields / modules (manually or via wizards).
3. Use Custom Sysprompt Mode or Control Room library entries for a wholly different ruleset.
4. Export the result as a Game Cartridge for reuse.

The frameworkâ€™s backbone is still **time + memo + optional lore/world layers** â€” the fiction genre is yours. You can disable [TIME] as well, but it wrecks the bulk of the simulation features as so much depends on time tracking in the STATE MEMO.

---

## World library status

In a new **The Cathedral of Ash (Diablo Bootleg)** world, read the escort notice in Tristram’s Village Square. Cross the Stone Bridge and follow the Grain Road 6 km west to Hearthwick. Its council is weighing a quarantine while Tristram needs supplies. You can offer an escort or leave the villagers to act while you explore the cathedral. Check the two villages after World Evolution advances to see what changed.

Use **Create or Manage Worlds** to create, import, preview, rename, duplicate, export, or delete explicitly saved worlds. The library lists saved worlds only; it never fills itself with campaign chats. From a campaign World Map, **Export World As…** preserves absolute world time, geography, permanent location fields, complete local maps, and the simulation state needed to continue journeys. The export is checked against the current committed revisions; reload and review if the world changed before retrying. Chronicle bodies, messages, party/protagonist state, player discovery, quests, memo, unrelated lore, and Narrator/model settings stay behind. If an escorted inhabitant cannot be detached to a safe world-owned location, export stops instead of inventing a destination. Export confirmation is tied to the chat active when the dialog opens; navigating away or changing the chat revision or load token rejects the export instead of retargeting another campaign. Scope or component changes during inspection also require review. Retries reuse the original world/chat identity while the server receipt is retained. The importer rejects inconsistent journey timing and active in-transit journeys whose destination has no local map rather than inventing a destination.

The **World** picker previews saved worlds without opening a chat or changing the Narrator. **Open in Chat** installs an independent copy without generating a character. Blank-world creation supports region and site counts, map flavor and lore notes.

**Simulate a World** opens the simulation-focused library view, showing any active independent simulations at the top and a primary **Simulate** action on every saved world. New or updated active simulations appear in **Active simulations** immediately without reloading the page, and each row includes **Delete** to remove an active simulation copy (and its continuous schedule) while leaving the saved library world untouched. Independent simulations have their own world UUID, clock, and Chronicle—no chat, player message, or active character is required. Both the independent simulator and the campaign simulator share a **Simple | Advanced** toggle (defaulting to **Simple**), quick duration presets (**+1 Hour**, **+8 Hours**, **+1 Day**, **+1 Week**), and optional event injection. **Advance World** runs one tick; **Cancel Tick** aborts a queued or running tick (so the server does not resume it after restart) and disables its continuous schedule if one triggered it; **Run Continuously** starts a durable server schedule, and **Stop Continuous** preserves the current world. The independent clock shows an activity indicator during a tick and while the continuous schedule is enabled, along with a live collapsible **Live chain of thought** panel streaming the model's reasoning tokens, recent tool calls, and phase while the tick runs. **Write Chronicle** shows an indicator while the account is being written. Both indicators stay still with reduced motion enabled. Expanded Chronicle entries stay open across live status refreshes. The acknowledged native connection can be used instead of a saved generation profile (selectable in **Advanced** mode). **Save to Library** saves the current state, and **Play This World** uses the same explicit adventure installation path.

In **Simulate a World** and **Simulate Current World**, choose **Write Chronicle** on a tick to read a short AI account of what happened in each place. The same request can write captions for the next replay of that tick. Validated accounts are saved with the world or campaign in SQLite and reopen after closing the panel or restarting the server without another model call. Use **Regenerate** on a saved account to rewrite it explicitly; if regeneration fails, the previous account stays intact. Chronicle requests resolve committed evidence on the server and include relevant earlier facts and prior accounts within a 20,000-token input budget (leaving room for generation on smaller context windows). **Write the latest tick with AI while open** follows new, unwritten developments while you read. Select a profile under **Connections & Models → Visualization Agent: Chronicle**. It defaults to the Main API and may incur inference costs. Open **Recorded events** under a location for its retained list, including highlighted sources for the account. Select a site on the chart to narrow the feed. **Advanced** shows technical details.

Open **Entity history**, search by name and check one or several people, groups or objects. The log shows their retained changes and movements together, oldest first, across all sites regardless of the current site filter. A shared encounter appears once. **Back to Chronicle** restores the location accounts. Older or partial records and missing identity links can leave gaps. Independent history requests up to 100 runs and campaign history covers up to 50 successful steps.

A tick with recorded developments or movement offers **Play tick** on its card, including days when nobody traveled. When a saved Chronicle account explicitly marks routine local updates as uneventful, those records stay readable in the Chronicle, **Recorded events**, and **Entity history** while redundant map pulses and captions are omitted; travel, encounters, consequential changes, and older or uninterpreted ticks still play normally. The map shows travelers and place markers with captions inside the chart. Choose an event marker to pause at it and open its recorded evidence. Hollow timeline markers indicate developments recorded only as **During this interval**. Earlier ticks may place a cue using a labeled **Current-map reference**. A caption stays available when its location is offscreen or unavailable. Replay works with factual captions while AI writing is off or still running. AI captions are labeled and appear on the next playthrough.

Pan, zoom, pause, seek, step between events, change speed, or follow one traveler. **All travelers** includes local developments. With reduced motion or a tick without clock bounds, you can step through the events. **Return to live** ends replay. In independent simulation, **Follow new ticks** queues replayable ticks as they commit and **Jump to latest** skips the backlog. The simulation schedule keeps running while you watch.

---

### Writers’ Room

Open **Writers’ Room** in an independent **Simulate a World** session to reveal the private discussion. Choose **Enable Writers’ Room**, then advance time as usual. Site GMs can start a thread, reply, or stay silent during their ordinary passes. The feed includes quiet passes that produce a post. Use **Thread** to follow a conversation. A post shows what a GM proposed or discussed. See the Chronicle for committed events.

Each independent world starts with the room off. Disabling it preserves the retained feed and pauses new posts and inbox delivery. The author feed may contain spoilers. Saved and launched copies start their own discussion.

## Slash Commands (summary)

| Command | Purpose |
|---------|---------|
| `/statetracker` (`/st`) | Manual State Tracker update / full audit |
| `/lorebookagent` (`/lbagent`, `/la`, `/router`) | Manual Lorebook Agent pass / save / direct command |
| `/roll` (`/r`) | Manual dice |

---

## Troubleshooting (quick)

| Symptom | Likely cause / fix |
|---------|-------------------|
| GM ignores inventory/HP | Tracker off, memo empty, or Custom Sysprompt Mode left you without `<state_memo>` guidance â€” check ST enabled and memo injecting. |
| Dice always favor the player | Enable Pre-Seeded and/or Hybrid tool-call RNG; ensure model supports tools for Hybrid. |
| Combat tools still firing / queue missing | Hybrid switches at `[COMBAT]` boundary; confirm combat block present/ended correctly (`END_COMBAT`). |
| World Reports never appear | WP + Lorebook Agent must be on; `[TIME]` must advance in-world past the interval; first TIME parse only baselines. |
| Lorebook Agent â€œmissedâ€ a `/sendas` scene | Expected â€” `/sendas` does not auto-trigger, and non-`{{char}}` speakers are skipped; run `/lorebookagent` manually. |
| Lorebook Agent ran on a roll-announcement `/sendas` | Auto-runs require the latest assistant speaker to be `{{char}}`; announcements under another name should not fire. If it still fires, check the script isnâ€™t also generating or calling `/la`. |
| Wrong campaign data or setup in a new chat | Check that Chat-Linked Mode and **Lock Control Room & Modules to each chat** are enabled. GLOBAL items intentionally share activation; CHAT-BOUND items restore that chat's saved setup. Lock-off mode is a temporary carry-over bypass. |
| Tracker formatting broken after paste | Use the State Tracker ðŸ’¬ Direct Prompt: â€œReformat this sheet to stock module layout.â€ |
| Visuals/Map tab missing | Location images **or** being inside a mapped site should show it â€” Real-Time Visualization is not required. Confirm **Persistent Maps** is on under Components and the footer location identifies the site (not a nearby mention). |
| No map is stored | Confirm Persistent Maps is enabled and the location is a qualifying site. Check the **Map Updater** / **Map Architect** terminal tabs for the failure reason. Automatic post-turn map creation retries up to 3 turns (passing the previous error back to Map Architect) and then pauses automatic retries for that site until you run Map Architect or Map Updater manually. |

---

## Mental Model (one paragraph)

The **System Prompt** teaches the narrator how to simulate. **Hybrid RNG** supplies unbiased randomness. The **State Tracker** audits each reply into a memo that is re-injected next turn. The **Lorebook Agent** keeps long-horizon people/places/events available despite summarization. **Persistent Maps** stores an objective hidden map for dangerous interiors and settlements, and shows a player-facing graph in Visuals/Map. **World Currents** advances the off-screen world on the in-world clock. Everything else â€” quests, CYOA, portraits, cartridges, themes â€” is optional depth on that spine.

These are recommendations, not rules â€” experiment. Different models shine for different styles of play.

## Note to Adventure Companion
If the user has questions you cannot answer from this document, suggest **Tutorial Mode**, the **onboarding guide**, the [GitHub Releases](https://github.com/MultihogAurelius/SillyTavern-MultihogDnDFramework/releases) for the full release history, or [GitHub Discussions](https://github.com/MultihogAurelius/MultihogRPGWorldSim/discussions) for community help and selected post-fork development blogs.
