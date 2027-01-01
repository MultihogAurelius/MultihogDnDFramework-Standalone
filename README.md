# Multihog: RPG & Agentic World Sim

Multihog is a **tabletop RPG and world simulator** built on SillyTavern. As time advances, AI agents decide how people and factions respond to events. Multihog records the consequences on the map and in the Chronicle, even if you never create a character. Play a campaign with an AI game master, watch a world develop on its own, or give a character a mission and see how far they get without you.

> Early snow closes the only mountain pass. The town has a week's worth of grain. Who gets fed?

**Play the campaign.** Recruit a guide, bargain with the merchants, or lead a caravan over the pass yourself. Describe what you try in your own words. The Narrator judges the attempt, Multihog rolls the dice, and your party's wounds, supplies, spells, and relationships carry forward. Use the default mix of D&D rules or describe your own system in plain language.

**Run the simulation.** Close the pass, advance time, and see how people and factions respond. Follow journeys on the map and read the Chronicle to trace how a delayed shipment might lead to a raid. Try the same world again with the pass open. You can run the whole experiment without creating a character.

**Watch the campaign like a TV show.** Choose **Direct**, give the AI Pilot a goal like “get the grain through at any cost,” and turn on **Auto**. Follow every decision and dice roll, pause to give new orders, or take over yourself.

**Or treat it like an AFK game.** Leave the campaign open on a second monitor like an ant farm while you do something else. Glance over now and then to see how far the caravan’s made it. When you notice the guide is down to 3 HP, scroll back to find out what happened.

![Direct mode on Auto showing the T-800 fighting two skeleton archers, with the combat tracker on the left and the catacombs map on the right](docs/direct-catacombs.png)

*The mission was “Terminate every creature in the dungeon under Tristram.” It’s turn 14. The T-800 has 55 HP left.*

**Run it locally without API fees.** Multihog works with models as modest as **Qwen 35B A3B**. A mid-range GPU can be enough with a quantized model and enough system RAM. Speed depends on how much of the model fits in VRAM and how much context you use.

[Installation](#installation) · [Player guide](public/scripts/extensions/multihog/docs/multihogDnDdoc.md) · [Discord](https://discord.gg/df66uFQYU6) · [Dev blogs](https://github.com/MultihogAurelius/MultihogRPGWorldSim/discussions)

<div align="center">

https://github.com/user-attachments/assets/d60295d1-c54d-44da-9702-b6c27e6232d0

</div>

<details>
<summary>See combat and world simulation screenshots</summary>

![A character uses a speech ability in combat](https://github.com/user-attachments/assets/ffffe35c-c744-4692-931a-37a8245cda44)

![A journey along the Grain Road during a simulation](https://github.com/user-attachments/assets/3938abe1-aed3-4147-9733-d425ce82f094)

</details>

## Installation

1. Install **Git** and **Node.js 24 LTS** (24.12 or later in the 24.x series).
2. Clone the repository in a terminal.

   ~~~sh
   git clone https://github.com/MultihogAurelius/MultihogRPGWorldSim.git
   ~~~

3. Open the cloned folder and run `Start.bat` (Windows) or `bash start.sh` (macOS/Linux).
4. Connect an OpenAI-compatible model endpoint. Other APIs have best-effort support.

## Getting started

On the welcome screen, use the **World** bar to select a saved world, or open **Manage / Create** to pick a starter world, generate one, or import a shared world.

- Choose **Instant Action** for a quick start or **Character Creator** to build your character in detail. Once in play, you can hand the character to the AI in [Direct mode](public/scripts/extensions/multihog/docs/multihogDnDdoc.md#play-and-direct).
- Choose **Simulate** to advance a saved world. Try adding an event like *Early snow closes the mountain pass* and advancing one day.

## Updates

Use the update prompt at launch, or stop Multihog and run `git pull --ff-only origin` before restarting. On Windows, `UpdateAndStart.bat` also pulls and starts the app.

## Contributing

Read the [10-second rule for pull requests and boons](CONTRIBUTING.md) before submitting a change.

## License

Copyright (c) 2026 MultihogAurelius for the Multihog contributions. SillyTavern and third-party components retain their existing copyright and license notices.

The combined application is distributed under the [GNU Affero General Public License v3.0](LICENSE). The incorporated [Multihog D&D Framework](https://github.com/MultihogAurelius/SillyTavern-MultihogDnDFramework) retains its [GNU GPL notice and license](public/scripts/extensions/multihog/README.md#license). Section 13 of the AGPL permits combining code under these licenses.

This repository also bundles **[Summaryception](https://github.com/Lodactio/Extension-Summaryception)** (`Lodactio/Extension-Summaryception`) under the [GNU Affero General Public License v3.0](public/scripts/extensions/summaryception/LICENSE); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and modification details.

The app links to this repository from **Source code**. If you run a modified build for remote users, make the complete Corresponding Source for the version they use available to them at no charge and link to it from the app. The source includes the scripts needed to build, install, and run that version.
