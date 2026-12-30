[![Join the Multihog Discord](https://img.shields.io/badge/Join%20the%20Multihog%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/df66uFQYU6)

Check out the most recent developments in the devblogs in [Discussions](https://github.com/MultihogAurelius/MultihogSimulationSandbox/discussions).

# Multihog Simulation Sandbox

*Simulation First, RPG Second — A Multi-Agent World Simulator and "What If?" Laboratory*

Multihog started as an RPG platform, and has evolved into a **simulation sandbox** built for systems nerds, not writers. It's a "what if?" laboratory powered by SQLite and a multi-agent architecture. The RPG is just a means to an end to enforce consequence and make actions meaningful, whether taken by an AI or by a human player.

Towns, dungeons, and factions evolve independently of your actions—like a mix of The Sims 3, Dwarf Fortress, and the A-Life system from S.T.A.L.K.E.R. Entities have stable IDs, motives, and causal histories, and they can travel between maps and clash along the way. You can build and reuse persistent **Worlds**, run **Simulate** with no player character at all, jump in and play yourself, or turn on **Spectator Mode** and watch an AI play the scenario for you.

But I am also conscious of **efficiency**, which means this is not some bloated monstrosity where cool features get slapped on without constraint. That philosophy also inspired cutting a lot of features I consider obsolete in SillyTavern, making it smoother and more focused to use.

The default RPG ruleset is a "Frankenstein" version of D&D pulling from multiple editions—whatever works best for an LLM implementation. The system adapts to any genre or scenario; you don't have to play fantasy with dragons.

---

<div align="center">

https://github.com/user-attachments/assets/d60295d1-c54d-44da-9702-b6c27e6232d0

</div>

---

## Core Pillars

### 🌍 Worlds
Scenarios are no longer created per-chat and discarded on the spot. Generate persistent worlds once and reuse them across campaigns or simulations, or import and export them to share. A world bundles its world map, local maps, and associated lore entries.

<p align="center">
<img width="752" height="284" alt="Worlds" src="https://github.com/user-attachments/assets/500537fa-013f-4816-a1f2-25500721d9fa" />
</p>

### ⏩ Simulate
**Simulate** isolates Map Evolution into its own dedicated workspace. Advance time independently to generate history before you start a campaign, or just run a world simulation for fun and see where it goes—no chat, player character, or Narrator turn required.

<p align="center">
<img width="742" height="851" alt="Simulate" src="https://github.com/user-attachments/assets/3938abe1-aed3-4147-9733-d425ce82f094" />
</p>

### 👁️ Spectator Mode
Instead of playing yourself, let an AI take the player seat and observe what happens. Paired with **Worlds**, this turns Multihog into a testing lab: build an obstacle course and send an AI through it.

- **Competitive Mode:** The AI tries to win (or hit whatever goal you give it), metagaming within the bounds of the game rules.
- **Roleplay Mode:** The AI plays strictly according to the PC Card in Lorebook Agent. Drop a T-800 Terminator into a Diablo-style dungeon, or put a slice-of-life character into a town and watch what unfolds.

<p align="center">
<img width="776" height="81" alt="Spectator Mode" src="https://github.com/user-attachments/assets/4d1afdee-129c-4fb0-a98a-206da3cebd5c" />
</p>

---

<p align="center">
  <img src="https://github.com/user-attachments/assets/9876e90e-ccc4-467e-8d71-0793e3fd15c9" width="60%" alt="A basic character sheet" />
  <br>
  <em>The main UI. Player character and one party member.</em>
</p>

---

## Components

The primary components are:

- **🌍 Worlds:** Persistent, reusable scenarios bundling world maps, local maps, and scoped lore, with import/export support for sharing.
- **⏩ Simulate:** Standalone world-simulation workspace to advance ticks, run schedules, write Chronicle accounts, and watch history unfold without a player character.
- **👁️ Spectator Mode:** AI-delegated player seat with **Competitive** and **Roleplay** modes.
- **🗺️ Map Evolution:** A settlement/dungeon-level simulation that moves entities across maps and creates causal threads over time, using a LoD (level of detail) system to configure tick rates separately for active and background maps.
- **🧭 Map Architect / Map Updater:** Creates and updates granular asset-level maps as structured JSON.
- **📍 Spatial Agent:** Dedicated agent responsible for tracking location instead of overloading the Narrator's status footer—more reliable location state while freeing the Narrator to narrate.
- **🌐 World Progression:** Optional macroscopic story generator working alongside Map Evolution to create macro pressure across factions, locations, and conflicts.
- **🖥️ State Tracker:** Manages player and party state autonomously—HP, inventory, stats, ability uses, spells, and any custom modules.
- **🤖 Lorebook Agent:** Records, activates/deactivates, and compresses campaign lore in its own scope, separate from SillyTavern World Info.
- **🧠 [Summaryception](https://github.com/Lodactio/Extension-Summaryception):** Integrated summarizer (thanks to Lodactio) that keeps token budgets under control alongside Lorebook Agent's granular entries.
- **🪄 Game Systems Wizard:** Create custom systems and game mechanics from plain-language prompts.

---

<p align="center">
  <img src="https://github.com/user-attachments/assets/54876e76-99f8-498a-8e17-e107bfe6e347" width="100%" alt="Combat in progress" />
  <br>
  <em>Non-combat scene.</em>
</p>

<p align="center">
<img width="1919" height="982" alt="image" src="https://github.com/user-attachments/assets/06fab024-0773-4210-9058-7c44016cc94a" />
  <br>
  <em>Like a minimal UI? Just minimize the Multihog UI and forget about it entirely.</em>
</p>

---

## Highlights

- **Full Mobile support**: Continue on your phone where you left off on desktop.
- **AI-powered effortless creation**: generate entire game systems effortlessly from plain language prompts. AI handles it all.
- **Automatic spell slot tracking**: via 🔵 pips in the UI; never worry about remembering how many you have left.
- **Buff/debuff temporal decay**: via [TIME] delta tracking; statuses expire automatically over time based on time elapsed.
- **CYOA Mode**: Offers you clickable choices for frictionless gameplay. Completely optional, of course.
- **Auto model-switching**: The best models for the task.
- **Party-benching system**: Send companions on timed off-screen tasks. A due return is resolved by a server-side roll; a critical failure can leave them away and overdue until they reunite with the party.
- **Custom fields, AI theme wizard, reorderable sections**; track whatever you want beyond the stock fields and customize the visuals to your liking.
- **Robust character creation options**: Specify detailed character information, a simple description, or just roll a completely random character.
- **Effortlessly import SillyTavern data**, including World Info and Character Cards.
- **Save your RPGs as Game Cartridges**: A complete snapshot of your RPG configuration. Importing and exporting is supported for easy backups or even sharing.
- **Homebrew-friendliness** and flexibility in general, supporting any genre.
- **Autonomous Lorebook Agent** maintains Multihog campaign lore in its own scope; view and edit it through the Multihog Lore Editor, separately from SillyTavern World Info.
- **Send one-off agent instructions** in the relevant Terminal/Direct Prompt tab. The 💬 Direct Prompt remains available in the State Tracker.
- **AI Portrait Generation and Real-Time Visualization Mode**: Portraits for everything, and a visualizer viewport.
- **Life/dating sim-style friendship/affection component**: Build friendships and romance.
- **d100 support** for percentage-based systems/calculations.
- **Adventure Companion**: Learn the framework with an optional Tutorial Mode, discuss your adventure, update campaign state or lore, and even ask it to take your next turn.
- **Efficient Dual-Engine RNG**: Deterministic queue for instant combat; tool calls for narrative skill checks.
- **Detailed Maps**: Granular asset-level maps that constantly evolve and develop their own micro-narratives even when you're not around.

---

<p align="center">
<img width="773" height="796" alt="combat" src="https://github.com/user-attachments/assets/ffffe35c-c744-4692-931a-37a8245cda44" />
  <br>
  <em>Combat situation. Combat is not a rigid series of Attack™ but LLM-driven and flexible. Here is an example of a speech ability being used in combat.</em>
</p>

---

<p align="center">
  <img src="https://github.com/user-attachments/assets/ea7d9ff2-9c32-4a81-9c28-d4f11a7e26f7" width="60%" alt="Map Evolution in progress" />
  <br>
  <em>What is even Map Evolution? Well, this screenshot illustrates it quite well!</em>
</p>

---

## Installation

1. Install **Git** and **Node.js 24 LTS** (any `24.x` works).
2. Open a terminal (PowerShell/CMD on Windows, Terminal on macOS/Linux) in the folder where you want it and run:

   ```sh
   git clone https://github.com/MultihogAurelius/MultihogSimulationSandbox.git
   ```

3. Open the folder and run `Start.bat` (Windows) or `bash start.sh` (macOS/Linux).

### API support

Multihog is committed only to OpenAI-compatible endpoints. Support for other APIs depends on me having the time and inclination to keep up with them (though with all likelihood I'll end up keeping up with them anyway because I'm obsessed.)

### Updates

The app automatically prompts you about updates when it launches.

Use the in-app update prompt, or stop Multihog and run `git pull --ff-only origin` before restarting. On Windows, `UpdateAndStart.bat` also pulls and starts the app.

## Usage Guide

1. **Create or Simulate a World:** Open **Worlds** to generate, import, or pick a persistent world. Launch **Simulate** to advance ticks and generate history with no player character, or click to enter the world as a campaign.
2. **Play or Spectate:** Build a character (with Character Creator, Instant Action, or Raw View), pick or create a narrator in Narrator Configuration, and either play yourself or enable **Spectator Mode** (Competitive or Roleplay) to watch an AI play it.
3. **Auto-Tracking & Location:** As turns run, the **State Tracker** updates HP, loot, combat, and custom modules; the **Spatial Agent** tracks location; and the **Lorebook Agent** maintains campaign-scoped memory.
4. **Prompt Injection & Execution:** The State Memo and RNG Queue act as the source of truth in outgoing prompts. Narrative actions resolve through tool-call dice rolls (`RollTheDice`).
5. **World Progression & Settings:** Optionally enable a macro world skeleton of locations, factions, and conflicts so off-screen pressures drive Map Evolution autonomously.

---

<p align="center">
  <img src="https://github.com/user-attachments/assets/368d05be-009b-4f0d-b753-5c3cf8ae7dad" width="60%" alt="Combat in progress" />
  <br>
  <em>Area maps are detailed and dynamic</em>
</p>

---

<p align="center">
  <img src="https://github.com/user-attachments/assets/e3c50006-da61-4243-a631-ee4b88fd7dfb" width="60%" alt="Combat in progress" />
  <br>
  <em>All the various agents</em>
</p>

---

## Contributing

Read the [10-second rule for pull requests and boons](CONTRIBUTING.md) before submitting a change.

## License

Copyright (c) 2026 MultihogAurelius for the Multihog contributions. SillyTavern and third-party components retain their existing copyright and license notices.

The combined application is distributed under the [GNU Affero General Public License v3.0](LICENSE). The incorporated [Multihog D&D Framework](https://github.com/MultihogAurelius/SillyTavern-MultihogDnDFramework) retains its [GNU GPL notice and license](public/scripts/extensions/multihog/README.md#license). Section 13 of the AGPL permits combining code under these licenses.

This repository also bundles **[Summaryception](https://github.com/Lodactio/Extension-Summaryception)** (`Lodactio/Extension-Summaryception`) under the [GNU Affero General Public License v3.0](public/scripts/extensions/summaryception/LICENSE); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and modification details.

The app links to this repository from **Source code**. If you run a modified build for remote users, make the complete Corresponding Source for the version they use available to them at no charge and link to it from the app. The source includes the scripts needed to build, install, and run that version.
