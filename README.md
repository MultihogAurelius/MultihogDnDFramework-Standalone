[![Join the Multihog Discord](https://img.shields.io/badge/Join%20the%20Multihog%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/df66uFQYU6)

Check out the most recent developments in the devblogs in [Discussions](https://github.com/MultihogAurelius/MultihogDnDFramework-Standalone/discussions).

# Multihog Simulation Sandbox

*A Systemic Multi-Agent RPG Engine and World Simulator*

Multihog Simulation Sandbox is back better than ever and this time on its own fork, with a large refactor to use SQLite as the storage layer.

This is a systemic multi-agent RPG engine built for systems nerds, not writers. It's focused on mechanical integrity and anti-sycophancy, meaning consequences are real and death is a possibility. It also contains world simulation features akin to something like The Sims 3, Dwarf Fortress, or the A-Life system from S.T.A.L.K.E.R. You act in that world, but you don't have to be the one who initiates activity necessarily. Towns and dungeons evolve independent of your actions (or partially dependent as your own actions also figure in), which means that the RP remains interesting even if you never leave that one town. This is also great for "slice of life" type of scenarios.

More recently, I've also given entities the ability to travel, meaning they're not confined to any single map or location. This allows for incredible emergent narratives through organic causality.

But I am also conscious of **efficiency**, which means that this is not some bloated monstrosity where the author slaps on "cool features" without any sense of constraint. This philosophy also inspired me to cut a lot of features I consider obsolete in SillyTavern, making it smoother to use (AI Response Configuration shown in the final screenshot.)

The D&D game part is based on a "Frankenstein" version of D&D where I pull from multiple versions, taking whatever I think works best for an LLM implementation (at least the way I am doing it.) The system adapts to any kind of scenario; you don't have to play fantasy D&D with dragons.

---

<div align="center">

https://github.com/user-attachments/assets/d60295d1-c54d-44da-9702-b6c27e6232d0

</div>

---

<p align="center">
  <img src="https://github.com/user-attachments/assets/9876e90e-ccc4-467e-8d71-0793e3fd15c9" width="60%" alt="A basic character sheet" />
  <br>
  <em>The main UI. Player character and one party member.</em>
</p>

---

## Components

The primary components are:

- 🖥️ **State Tracker:** manages your state (and your party's state) autonomously. HP, inventory, stats, ability uses, spells, etc, as well as any custom modules.
- 🤖 **Lorebook Agent**: Records, activates/deactivates, and compresses memories over time.
- 🧠 **[Summaryception](https://github.com/Lodactio/Extension-Summaryception):** a great summarizer integrated into the framework to keep token budgets under control (thanks to the author Lodactio for the great work.) Works together with Lorebook Agent as a rough narrative spine for Lorebook Agent's granular entries.
- 🧭 **Map Architect/Map Updater:** creates maps as JSON objects as well as updates them.
- 🗺️ **Map Evolution**: A settlement/dungeon level story generator that moves entities and creates causal threads that evolve over time. Map Evolution uses a LoD (level of detail) system that allows you to configure tick-rates separately for the currently occupied and any # of background maps. The most crucial component of the bunch that makes it so that you can have a "slice of life" scenario where even staying within a single village remains interesting. Alerting enemies in a dungeon will also cause the whole dungeon to adapt and so on. Infinite possibilities.
- 🌍 **World Progression**: A macroscopic story generator that works in conjunction with Map Evolution, creating "gravity" for maps which functions as macro pressure. Optional, but makes the world feel more alive as a whole. Allows creating a world skeleton which consists of factions, locations, etc. This creates "offscreen" activity that causes narratives to form autonomously.
- 🪄 **Game Systems Wizard**: allows effortless creation of any number of custom systems/game mechanics by leveraging AI.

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
   git clone https://github.com/MultihogAurelius/MultihogDnDFramework-Standalone.git
   ```

3. Open the folder and run `Start.bat` (Windows) or `bash start.sh` (macOS/Linux).

### API support

Multihog is committed only to OpenAI-compatible endpoints. Support for other APIs depends on me having the time and inclination to keep up with them (though with all likelihood I'll end up keeping up with them anyway because I'm obsessed.)

### Updates

The app automatically prompts you about updates when it launches.

Use the in-app update prompt, or stop Multihog and run `git pull --ff-only origin` before restarting. On Windows, `UpdateAndStart.bat` also pulls and starts the app.

## Usage Guide

1. **Initial Setup:** Use Character Creator to build a player character, use Instant Action to start quickly, or paste an existing sheet into Raw View. Choose or create a narrator in Narrator Configuration. For example, name it Game Master. In Lorebook Agent, click **Create/Import World** to automatically create a world or import an existing one from SillyTavern.
2. **Auto-Tracking:** As you roleplay, the extension intelligently parses assistant responses. It detects losses of HP, new loot, or combat triggers, stitching together multi-part tool-call responses and running background passes to update the state.
3. **Prompt Injection & Execution:** The State Memo and RNG Queue are injected seamlessly into your outgoing prompt to act as the "source of truth." For narrative actions, the framework dynamically catches and resolves the AI's `RollTheDice` tool calls.
4. **World Progression Skeleton & Settings:** Optionally create a macro-only world skeleton of locations, factions, and conflicts. Locations become simulation subjects while factions and conflicts provide wider context; named NPCs are established through play and ordinary lore instead.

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
