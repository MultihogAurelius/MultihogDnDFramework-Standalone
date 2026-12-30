<!-- patch-id: sim-first-worlds-spectator-simulate-spatial-agent-2026-12-31 -->
<!-- title: Devblog/Update Notes #15: Sim First, Worlds, Spectator Mode, Simulate, Spatial Agent -->

This is the biggest update I've made in the history of this program, and it also marks a turning point in the philosophy and what I want this thing to be.

## Simulation First, RPG Second
Multihog started as an RPG platform, but I've been moving more and more into a "simulation sandbox" direction. This update is the most significant move toward exactly that goal so far with the release of Worlds, Simulate, and Spectator Mode. I want Multihog to be a "what if?" laboratory more so than any kind of traditional RPG. The RPG is just a means to an end to enforce consequence, to make actions meaningful, whether taken by AI or by a human player.

## Worlds


<p align="center">
<img width="752" height="284" alt="image" src="https://github.com/user-attachments/assets/500537fa-013f-4816-a1f2-25500721d9fa" />
</p>

Scenarios in Multihog are no longer just created per-chat and then discarded on the spot. Now you can generate worlds and use them over and over again as well as import/export, which allows for sharing them. A world incorporates the world map, local maps, and the associated lore entries.

## Simulate
Simulate is a new feature that isolates Map Evolution into its own place. You can run the world sim here to either prep a world for a game session, generating some history before you go in, or just to simulate a world for fun and see where it goes.

<p align="center">
<img width="742" height="851" alt="image" src="https://github.com/user-attachments/assets/3938abe1-aed3-4147-9733-d425ce82f094" />
</p>

## Spectator Mode
This is an entirely new way of enjoying Multihog. With Spectator Mode, instead of playing yourself, you can make AI play instead and just observe. This is especially compelling in combination with Worlds, because together they create a kind of testing lab. You make an obstacle course, and then you send the AI to play it in Spectator Mode.

### Spectator Mode comes in two different modes:
1. Competitive Mode. This mode makes the AI just try to win (or accomplish whatever other goal you give it.) It will metagame and do anything else to accomplish that goal, within the bounds of the game rules.
2. Roleplay Mode. In this mode, the AI will play/behave according to the PC Card in Lorebook Agent. This enables you to make all kinds of wacky and interesting characters and then make AI play the RPG as that character. Want to see what happens if you put a T-800 Terminator into a Diablo scenario? What about making a character in a slice of life that just tries to hit on everyone? Go ahead, anything is possible!
<p align="center">
<img width="776" height="81" alt="Screenshot 2026-12-31 000640" src="https://github.com/user-attachments/assets/4d1afdee-129c-4fb0-a98a-206da3cebd5c" />
</p>

## Optimization and Bugfixes
I ran about 150M-200M tokens' worth of AI telemetry harnesses to optimize the reliability of the system as far as I could. And I got great results. Error rates and chain-of-thought churn went massively went down, and I improved the architecture significantly, which brings me to:
### Spatial Agent
This is a new agent that is responsible for location tracking. It's no longer done by the narrator in the status footer but now has a dedicated agent. This is much more reliable and frees up the narrator's attention to actually narrate.

---

<!-- patch-id: champions-2026-12-29 -->
<!-- title: Small Update: Champions -->

## Small Update: Champions

I've added a new designation for individual map characters and creatures, **CHAMPION**. In Map Evolution battles, Champions have a 70% chance of surviving an otherwise lethal hit. They still get critically wounded, weakened, and vulnerable until they recover (which becomes its own narrative beat!). A second lethal hit before recovery kills them.

Basically, I created them because I realized that otherwise characters die too easily and don't have a chance to become important. Those long-term characters are a source of interesting stories and drama.

**Later, I'll add XP to map entities/NPCs** so they can organically *become* Champions over time through experience. It'll be similar to the Nemesis system from Shadow of Mordor, kind of. I have lots of other ideas too, such as separate "civilian XP" and combat XP, as well as allowing these entities to gain buffs through gear or other means.

The AI generates Champions organically. In my testing, about 15% of the individual characters and creatures it generated were Champions. There's no fixed quota.

Here's what happened when we simulated the same defeat twice. In one timeline, Vaskar died. In the other, his Champion save kept him alive long enough for his bandits to rally around him.

![Two timelines after Vaskar Holm's defeat. His bandits rally and he resumes command on Day 4 if he survives. If he dies, three guards fall in a counterattack and the band breaks up.](whatsnew-assets/champions-vaskar-holm.png)

---

<!-- patch-id: true-world-simulation-entity-transit-2026-12-27 -->
<!-- title: Devblog/Update Notes #14: The Beginnings of a True World Simulation -->

I've recently added one of the most crucial components so far to Multihog: the ability for entities to travel across maps, bringing their motives and causal histories with them. What can this thing do? For example this:

<img width="1210" height="972" alt="image" src="https://github.com/user-attachments/assets/660dbf32-2163-4b50-87f6-b5f707867211" />

Previously, entities were locked to their maps, meaning that maps were basically like isolated terrariums. The emergent story generation was already compelling, sure, but the causality was bounded because it could never really leak beyond the limits of any given map. These new features bridge exactly that gap.

Entities can use routes to travel between maps and even clash during travel. This is handled via code and RNG. For fights, there is also an autoresolve mechanic similar to Total War, where AI fills in the relative strength values of the participants. The fights are then simulated. This ensures the AI can't just narrate convenient "epic" stories or what it wants.

Of course, as you are on the map as the player, you too can run into traveling entities as you occupy the same space in the world.

## Fog of War

Map Evolution is not omniscient. For a settlement to learn something, it has to get that information from somewhere. For example, via a scout. I'll consider how this should work for modern scenarios later, because obviously information transfer depends highly on technology.

<p align="center">
<img width="869" height="476" alt="image" src="https://github.com/user-attachments/assets/b43d795c-f583-419b-855f-fb60a8e55178" />
</p>

## You Are not Special

This is ultimately the philosophy of Multihog. You're embedded in a world, not the center of it. Time moves without you, and entities on the map exist elsewhere and act independent of your actions. And this doesn't just mean that the narrator hallucinates something. The entities are actual units with stable IDs and their own causal histories.

## World Sim

Multihog's aim is not to be just an RPG. Its aim is to be as much of a world simulation sandbox as it is an RPG. For example, you will be able to create interesting maps and simulate them, then optionally jump in as a player to observe the aftermath and what interesting results obtained from running those simulation ticks. At any point you can throw interesting curveballs into the simulation, such as changing the motives of a faction, adding new settlements, adding some kind of catastrophe, or anything else.

I'll keep expanding on these features indefinitely. But yeah, that's this manifesto for now.

---

<!-- patch-id: world-maps-alpha-bidirectional-rewind-2026-12-25 -->
<!-- title: Devblog/Update Notes #13: World Maps Alpha, Bidirectional Rewind, Story Mode Keyboard Controls -->

## World Maps Alpha
These are now in as an opt-in. If you enable World Maps, **Locations now use a formalized hierarchy from T1 (largest) to T3 (smallest.)** Every location will now be embedded in this new hierarchy, which adds a great deal of coherence to the world.

<p align="center">
<img width="628" height="419" alt="Screenshot 2026-12-25 154624" src="https://github.com/user-attachments/assets/40c0d488-8422-496e-8fb0-4b4c95bc3ea6" />
<br>
  <em>A T1 with two T2s as children. T1 cannot be mapped, but T2s can.</em>
</p>


"Alpha" because though I've tested the world-gen loop and basic plumbing a decent amount, I have little field data about how well the narrator utilizes the spatial information. However, I've taken care to represent the information in natural language instead of anything like coordinates. The system utilizes coordinates in the backend via code, but the narrator receives the information in the format it understands best.

You can either generate a map from Create Adventure beforehand and begin your adventure on an existing map, or you can start with no map at all, and it will be organically built over time by the Narrator and Lorebook Agent. Lorebook Agent has the authority to backfill T1s, for example, if the narrator decides to begin you in a T2.

<p align="center">
<img width="506" height="784" alt="image" src="https://github.com/user-attachments/assets/ba13e240-9b05-406d-95eb-1e71152ebfc0" />
  <br>
  <em>Create Adventure allows you to create maps and preview them.</em>
</p>

Really, this system was created because it paves the way for global Map Evolution, where I can begin to implement stuff like entities moving from one map to another (via intermediate transit mechanics), allowing stuff such as a goblin camp sending raids into towns, for example.

## Asynchronous Combat Processing
Combat turns are now processed in the background while the current turn is still streaming with Smooth Streaming. This means that by the time your stream is done in Story Mode, the next turn has already processed in the background, and when you press "Next actor," there is zero waiting time. Tracker updates are also synchronized with Smooth Streaming finishing, preventing spoilers.

## Improved Terminal Logging
The terminal now shows commit details if you press the "Details" button next to a "FINISHED" log entry.

<p align="center">
<img width="458" height="187" alt="image" src="https://github.com/user-attachments/assets/ea5955cd-7060-4469-9a66-1162d4eb14f0" />
</p>

## Keyboard-Controlled Story Mode
With Story Mode, you can now play exclusively with keyboard control. R to skip Smooth Streaming or replay it once done. Space pauses Smooth Streaming. Arrow up/down or w/s allow cycling CYOA options, and space confirms your selection.

<p align="center">
<img width="623" height="324" alt="image" src="https://github.com/user-attachments/assets/4ac3a09f-a797-4024-99a9-55a81ad7882a" />
</p>
<p align="center">
<img width="531" height="26" alt="image" src="https://github.com/user-attachments/assets/7f3ed38a-23fc-4bec-85bc-0a18ec53b936" />
</p>

## Bidirectional Undo/Redo
Previously, it was possible to undo/delete the last message. Now it's also possible to undo the undo and go back forward.

<p align="center">
<img width="194" height="29" alt="image" src="https://github.com/user-attachments/assets/8057af3a-ece9-459b-9618-98136e067859" />
</p>

<!-- patch-id: hover-portraits-mutable-sections-hidden-tracker-2026-12-24 -->
<!-- title: Dec 24, 2026 · Hover Portraits, Mutable Sections & Hidden Tracker Sections -->

This is a smaller update while I work on the upcoming World Map feature.

## Hover Portraits
Now you can mouse hover over names in chats to see the speaker's portrait. Derived from Lorebook Agent with regex. This helps keep you mentally connected to the appearances of the characters in the story.

<p align="center">
<img width="328" height="307" alt="image" src="https://github.com/user-attachments/assets/1a637bcd-c62d-4275-94be-50cbe2f9c779" />
</p>

## Mutable PC/NPC Sections
I've added the ability to make any section in Lorebook Agent cards mutable, optionally. The Mutable toggle opens another field where you can specify the prompt for Lorebook Agent to mutate the section. As always, these are accessible in Multihog Settings -> Lorebook Agent -> NPC and PC Card Settings.

<p align="center">
<img width="375" height="615" alt="image" src="https://github.com/user-attachments/assets/96ba2106-594a-434d-964a-d05b993d452d" />
</p>

## Hidden Tracker Sections
You can now control whether a module's content in the State Tracker is sent to the narrator. This is done through the eye icons in Multihog Settings -> State Tracker in the module list.

<p align="center">
<img width="733" height="62" alt="image" src="https://github.com/user-attachments/assets/d478cc0b-eb14-4ea7-a7d2-3edca2a66602" />
</p>

<!-- patch-id: join-party-graphics-custom-rng-2026-12-22 -->
<!-- title: Dec 22, 2026 · Join Party, New Graphics & Custom RNG -->

## join_party

Joining party is now handled via a tool call. This has both cleaned up the narrator system prompt and made it possible for joining party members to use the progression documents. The GM passes a suggestion for the archetype and power level of the person joining, and the agent then creates their profile accordingly.

## New Graphics

Many aspects have received a facelift. All rolls are now rendered graphically, and combat turns are split by actor and incorporate their portraits:

<img width="1537" height="1072" alt="Graphical rolls and combat turns" src="https://github.com/user-attachments/assets/af2b8a87-fe0b-4748-b0ef-2a323766c942" />

## Custom RNG Builder

Under Game Settings -> Advanced RNG Settings -> Custom RNG Builder, you can now build any kind of RNG into your session (and save it as part of a cartridge!) It supports both custom dice tools and pre-seeded RNG queues:

<p align="center">
<img width="770" height="885" alt="Custom RNG Builder" src="https://github.com/user-attachments/assets/a393e011-4ee2-4f05-a609-0f38824d8936" />
</p>

<!-- patch-id: spell-prep-state-tracker-2026-12-20 -->
<!-- title: Dec 20, 2026 · Spell Prep, State Tracker & UI -->

## Spell Prep

Now when you initiate a long rest, the narrator calls a tool to initiate a special spell preparation sequence to choose what spells you want equipped:

<img width="1346" height="980" alt="Screenshot 2026-12-20 181705" src="https://github.com/user-attachments/assets/14f197fa-a517-4961-91fc-429fb3fcf773" />

The spell prep wizard then autonomously figures out which characters, if any are eligible for spell preparation. When you choose to prepare spells, a chat window opens with an agent who can guide you as to what spells to prepare. When you're done chatting, you press "Apply preparation," and the choices are locked in. This brings the engine one step closer to actual D&D, and I feel it's quite an important part.

The spell prep wizard uses the Multihog Core document (Multihog Settings -> Game Systems -> Character Progression Settings ->Progression documents & character settings) to ensure how many spells you're allowed to prep for each character per spell level. You're able to supply your own document (as with leveling up guidance for the level-up wizard.)

<img width="838" height="605" alt="Screenshot 2026-12-20 181733" src="https://github.com/user-attachments/assets/ce9d9ac5-e038-45dc-9815-c734cca26938" />

## State Tracker [PATCH] Diffs

I've changed the way the State Tracker works. Previously whenever it made a change, it had to re-output the entire section. For example, if something in [PARTY] changed, it had to re-output the whole [PARTY] block. I've changed it to support diffs by using PATCH commands. For example:

```
[PATCH]
Action: DIFF
Entity: Liora Reed
Category: Abilities
Item: Bardic Inspiration
Change: -1
[/PATCH]
```

This uses much less tokens and ultimately is more reliable.

## Better UI

I've improved the UI in many places. One example is the Map Architect banner:

<p align="center">
<img width="769" height="76" alt="image" src="https://github.com/user-attachments/assets/ca76704e-42a9-4b49-8379-6b07ef4ac205" />
</p>

I hope you enjoy these improvements! I sure do.

<!-- patch-id: party-progression-batched-combat-2026-12-19 -->
<!-- title: Dec 19, 2026 · Party Levels & Batched Combat -->

## Party Levels

I decided to deviate from the original streamlined vision of only having levels for the player by finally adding levels to party members as well.

---

![Party members with levels](./whatsnew-assets/party-levels.png)

---

I have done this by leveraging code instead of having the State Tracker parse XP gains, reducing its load. With the new method, the narrator outputs a line like: *(XP: `[XP:PARTY:40|Backed the Open Road charter]`)*. This is then deterministically parsed by regex and added to the XP in the State Tracker.

---

![Party XP award](./whatsnew-assets/party-xp.png)

---

Now your party also has proper progression. As evident from the screenshot above, you can defer a level-up, which then adds a glowing "LEVEL UP" button to the State Tracker where you can initiate the level-up again.

## Progression Documents

I've added support for what I call progression documents. These are text files you can upload which guide the AI whenever you create a character or level up. These are especially handy with smaller models that aren't as knowledgeable/reliable about D&D. They also ensure fair character progression.

---

![Progression documents](./whatsnew-assets/progression-docs.png)

---

Multihog ships with a default document called Multihog Core. This is an adaptation of D&D which supplies things such as BAB (base attack bonus) progression, skill progression, etc. It is mostly only covers the math, not things such as class features or feats. This is so that it's open for homebrew and the AI improvising.

---

![Multihog Core progression](./whatsnew-assets/core-progression.png)

---

You can upload your own documents, which allows you to either do 1:1 faithful D&D progression (including feats and so on), or any kind of homebrew, etc. It allows you to have consistent character development paths across campaigns as well.

You can select between different types of XP math. The default is Shared, which simply means that everyone gets awarded the same XP, essentially duplicating the XP across your party. Split is the classic method of dividing it between your party. I've decided to make it a bit more lenient by using square root division, 1/√N, instead of 1/N, because I fear the party would otherwise get too little XP. This is an empirical question which will have to be judged from practice.

---

![XP distribution settings](./whatsnew-assets/xp-math.png)

---

## Batched Combat

Since this framework uses a quasi-real-time system (influenced by CRPG real-time with pause systems!) that resolves combat encounters in single, large outputs instead of going turn-by-turn, large combat encounters can bog down models in their CoT/reasoning stage, sometimes indefinitely. Batched combat remedies that issue.

---

![Batched combat](./whatsnew-assets/batched-combat.png)

---

Instead of doing everyone's turn in the same output, the engine is now able to split the output in the background, while still rendering it as one! At the start of combat, a new Combat Initializer generates all the enemy stats and automatically rolls for initiative. Combat is then resolved in batches if necessary. You can set the minimum threshold for batching in Game Systems.

---

![Combat batching settings](./whatsnew-assets/combat-settings.png)

---

<!-- patch-id: combat-tool-level-ups -->
<!-- title: Dec 18, 2026 · Combat by Tool Call, Level-Ups & Map Creation -->

I've made some serious improvements to the reliability of the engine.

## Combat by Tool Call

<img width="767" height="107" alt="image" src="https://github.com/user-attachments/assets/ed59da63-872a-460e-ae7e-9ce4b13d1ab2" />

Combat is now triggered via a start_combat tool instead of the narrator having to clunkily declare the enemy/ally stats as part of its normal output. It calls the tool, then directly writes the enemy stats into the State Tracker and rolls initiative. This makes it 100% reliable that it correctly "remembers" to declare the stats.

## Deterministic Level-Ups

Leveling up no longer depends on the narrator remembering to level you up but is handled deterministically via code. When your level simply increases in the State Tracker, the level-up sequence is automatically initiated:

<img width="760" height="115" alt="image" src="https://github.com/user-attachments/assets/7123c6af-5aed-47c1-a4ce-194355fd2836" />
<img width="767" height="368" alt="image" src="https://github.com/user-attachments/assets/28fd5d65-0e88-46e6-8ada-8d3e6aab7a0f" />

## Map Updater Initiates Map Creation

No longer is it the narrator's job to initiate map creation. Now the Map Updater agent checks whether a map should be created on every turn. This unburdens the narrator significantly because it allowed me to cut down the main system prompt by about a third. If the Map Updater thinks a map is warranted, it calls the Map Architect, who then creates the map based on a large context.

## Passing Extra Parameters

<img width="553" height="85" alt="image" src="https://github.com/user-attachments/assets/cfa39b09-7462-4b52-90a4-5819bd7f7d80" />

I added this option in AI Response Configuration to pass extra parameters that there may not be sliders for.

<!-- patch-id: create-adventure-economy -->
<!-- title: Dec 17, 2026 · Create Adventure, Economy Anchor & Responses API -->

## Create Adventure

I added a brand new way to start an adventure. This is a powerful wizard that pre-creates a world, then connects these entities narratively, creates an economy anchor, creates your character, and finally outputs a starting message. The starting message is configured so that it doesn't just drop you in the deep end but comes with an explanation of your character's job, standing, etc. The prompt includes "Who You Are" and "What You Know" sections to get you to grips with the scenario:

---

<p align="center">
<img width="527" height="581" alt="image" src="https://github.com/user-attachments/assets/f7d1669a-218a-4125-a09c-3d1100f3313a" />
</p>

<p align="center">
<img width="767" height="921" alt="image" src="https://github.com/user-attachments/assets/674f3da1-b439-4803-929e-c5af19905764" />
</p>

---

## Economy Anchor

Along with the character/world creation, an economy anchor is now generated. The purpose of this is to anchor the prices of the world so that the LLM doesn't just wing it and come up with wildly fluctuating prices for tasks, items, etc. Money actually means something when it has reference points.

<p align="center">
<img width="550" height="167" alt="image" src="https://github.com/user-attachments/assets/7b15c614-8932-418a-86af-c6a37f393a0c" />
</p>

## Responses API

<img width="305" height="47" alt="image" src="https://github.com/user-attachments/assets/8dfada9b-3db8-4a70-ba34-0699cb9bbecc" />

The new responses/v1 OpenAI API is now supported and can be enabled in the API Connections menu. Newer (GPT-6 series and onward) OpenAI models don't work with reasoning and tool calls enabled at the same time on the completions API. This solves that problem.

## "max" vs "xhigh" Reasoning Toggle

<img width="565" height="224" alt="image" src="https://github.com/user-attachments/assets/5ccf2d94-920f-43ab-9b5a-08801f545aa0" />

I added this "Send Maximum as" toggle to the AI Response Configuration menu. Some models expect the "max" parameter for maximum reasoning, and others expect "xhigh." This control allows you to send the parameter that actually corresponds to the model you're using.

<!-- patch-id: curveballs-portraits -->
<!-- title: Dec 15, 2026 · Curveballs & Portrait Settings -->

I've been doing further testing with Map Evolution and World Progression regarding their ability to produce interesting dynamism and variety. Previously, they would already produce compelling storylines, but their output would sometimes stall into repetitive loops. I figured out a solution to this problem: external RNG.

## Curveballs

Now, both Map Evolution and World Progression have new settings:

<p align="center">
<img width="48%" alt="image" src="https://github.com/user-attachments/assets/77dd6ab4-63d6-488b-aad1-173dd201d896" />
<img width="413" height="479" alt="image" src="https://github.com/user-attachments/assets/f3edf750-90a4-4fb6-803a-33c8942fd852" />
</p>

The rolls are made by the code backend automatically when either system runs. They don't burden the LLMs in any way with tool calls or anything of the sort. The LLMs only receive the final result of the roll(s) as a prompt injection.

The defaults are what I found to be good when running dozens of short and long instances of the Map Evolution Sandbox and World Progression. But the customization is there.

## Portrait Settings

I moved the portraits out of the General & Visuals settings out into their own "Portraits" section. I feel like they're important enough to have their own. I also renamed General & Visual to General & UI.

I also made lots of other small changes and fixes to the settings, improving them overall.

<img width="880" height="738" alt="image" src="https://github.com/user-attachments/assets/362f3639-00fe-4e24-9771-2eea50878897" />

<!-- patch-id: party-benching -->
<!-- title: Dec 13, 2026 · What is Benching? -->

This will serve as an explanation of the benching system in general.

## What is Benching?

The party benching system is an important part of Multihog D&D Framework. It makes it possible for party members to go off on their own and then return. You can, for instance play as a delegator who sends underlings off on tasks. This works by the GM either calling a tool or outputting an inline tag parsed by regex:

---

<p align="center">
<img width="734" height="185" alt="image" src="https://github.com/user-attachments/assets/15c09cc9-e5d8-4186-968e-ab0e2b0bdb9c" />
<br />
<em>Methods how the GM benches party members</em>
</p>

---

Eventually, they will return. This happens deterministically via code. When current time >= return time, the party member returns. The GM receives a prompt injection that tells it to narrate the return of the NPC. This guarantees the GM never forgets to return a benched NPC. Previously I just had it in the system prompt for the GM to return a benched NPC without any code backend, relying on its fallible attention. So I improved the system here by making it deterministic.

That's cool and all, but not that impressive by itself. How do we make it interesting? By introducing two variables:

1. Success/failure
2. Possible early return

Both of these exist in Multihog now.

---

<p align="center">
<img width="517" height="127" alt="image" src="https://github.com/user-attachments/assets/c4bf7ecd-d708-476a-b5dc-ba453a370880" />
<br />
<em>Benched party UI</em>
</p>

---

## Success and Failure

Whenever an NPC returns from a benching, the backend automatically rolls a D20. The DC (difficulty class) of the roll is based on a number set by the GM at the time of benching. This is derived from the innate difficulty of the task as well as the skills/suitability of the NPC for it. Upon return, the GM receives the roll result (success/failure and by how much), and it will then narrate/improvise a logical way the NPC succeeded or failed. This introduces interesting dynamism to the benches. It pays to actually send someone on a task they have the skills for.

## Early Returns/Interrupted Benching

There's a small (12% chance) for an NPC to return early. This makes it so that if the GM says "ETA 3 hours," it really is just an estimate. It's not deterministically ALWAYS 3 hours.

---

<p align="center">
<img width="1340" height="980" alt="image" src="https://github.com/user-attachments/assets/2c0ad39c-ef3d-4588-8d92-32e9bb0467f9" />
<br />
<em>Glimmerling returns. The chain of thought shows how the roll failed on return, impacting the outcome</em>
</p>

---

## The Bottom Line

Systemic features such as this—and especially Map Evolution, which I will continue working on an have many improvements in mind for—are really what make Multihog what it is.

All of this should be automatic. You don't need to ask for the GM to bench a party member. It should just understand to do it based on context.

<!-- patch-id: character-world-imports -->
<!-- title: Dec 12, 2026 · Character Card, Persona & World Imports -->

## Character Card and Persona Imports

I added a new, fourth option to the NPC/PC Manager (accessed from Lorebook Agent,) "SillyTavern Import."

---

<p align="center">
<img width="344" height="391" alt="image" src="https://github.com/user-attachments/assets/324acd37-4424-4796-88f5-795f0cbad840" />
</p>

---

This allows you to easily import from ST. You can either have AI adapt your Cards and Personas to the Multihog Sections format (accessed under Lorebook Agent settings) or import the lore verbatim. These characters are then accessed from the library in the same menu.

## World Import

You can additionally import worlds in Lorebook Agent from the Import World button. You can either paste stuff in or select SillyTavern World Info JSON files or Character Cards. It also supports chunking to prevent issues with massive books.

---

<p align="center">
<img width="468" height="88" alt="image" src="https://github.com/user-attachments/assets/3dedde88-605a-416c-9b33-f5087e665438" />
</p>

---

<p align="center">
<img width="767" height="415" alt="image" src="https://github.com/user-attachments/assets/5dd9cb05-ce83-40c1-8c88-5d93cec4ad05" />
</p>

---

<p align="center">
<img width="465" height="185" alt="image" src="https://github.com/user-attachments/assets/7dd1f939-d088-4adf-8ea1-79e06eaab560" />
</p>

---

## Default Port

The default port is now 8100 instead of 8000, meaning it's convenient to run ST and Multihog simultaneously.
