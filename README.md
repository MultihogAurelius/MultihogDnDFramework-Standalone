# Multihog — RPG & Simulation Sandbox

Multihog is a **tabletop RPG platform** and an **agentic simulation sandbox** built on SillyTavern (with heavy debloating and modernization). Play a campaign with an AI game master, or set the starting conditions and watch a world develop on its own. You can step into that world's history as a character and live with the consequences. Or not. Multihog is exactly as direct-controlled as you prefer. A simulation nerd like me can set up an obstacle course for a fun character they created, then just sit back and watch the show. Someone looking for a hands-on RPG can control the character themselves and get a full-fledged RPG experience.

> Early snow closes the only mountain pass. The town has a week's worth of grain. Who gets fed?

**Play the campaign.** Recruit a guide, bargain with the merchants, or lead a caravan over the pass yourself. Describe what you try in your own words. The Narrator judges the attempt, Multihog rolls the dice, and your party's wounds, supplies, spells, and relationships carry forward. Use the default mix of D&D rules or describe your own system in plain language.

**Run the simulation.** Close the pass, advance time, and see how people and factions respond. Follow journeys on the map and read the Chronicle to trace how a delayed shipment might lead to a raid. Try the same world again with the pass open. You can run the whole experiment without creating a character.

**Watch an AI play.** In Spectator Mode, give the AI a goal like “get the grain through at any cost” or ask it to play a character who refuses to steal. Watch its decisions unfold, optionally steer it with instructions.

[Installation](#installation) · [Player guide](public/scripts/extensions/multihog/docs/multihogDnDdoc.md) · [Discord](https://discord.gg/df66uFQYU6) · [Dev blogs](https://github.com/MultihogAurelius/MultihogSimulationSandbox/discussions)

<div align="center">

https://github.com/user-attachments/assets/d60295d1-c54d-44da-9702-b6c27e6232d0

</div>

<details>
<summary>See combat and world simulation screenshots</summary>

![A character uses a speech ability in combat](https://github.com/user-attachments/assets/ffffe35c-c744-4692-931a-37a8245cda44)

![A journey along the Grain Road during a simulation](https://github.com/user-attachments/assets/3938abe1-aed3-4147-9733-d425ce82f094)

</details>

## Installation

1. Install **Git** and **Node.js 24 LTS** (24.19 or later in the 24.x series).
2. Clone the repository in a terminal.

   ~~~sh
   git clone https://github.com/MultihogAurelius/MultihogSimulationSandbox.git
   ~~~

3. Open the cloned folder and run `Start.bat` (Windows) or `bash start.sh` (macOS/Linux).
4. Connect an OpenAI-compatible model endpoint. Other APIs have best-effort support.

## Getting started

On the welcome screen, use the **World** bar to select a saved world, or open **Manage / Create** to pick a starter world, generate one, or import a shared world.

- Choose **Instant Action** for a quick start or **Character Creator** to build your character in detail. Once in play, you can hand the character to the AI in [Spectator Mode](public/scripts/extensions/multihog/docs/multihogDnDdoc.md#spectator-mode-ant-farm).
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
