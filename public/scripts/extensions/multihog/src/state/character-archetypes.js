/**
 * Pure shared archetype lists per campaign genre (no browser dependencies).
 * Used by Character Creator, Quick Start, Create Adventure UI, and server autofill.
 */

export const CHARACTER_ARCHETYPE_LISTS = Object.freeze({
    fantasy: Object.freeze([
        ['⚔️ Fighter', 'Fighter'], ['🗡️ Rogue', 'Rogue'], ['🧙 Wizard', 'Wizard'],
        ['🔥 Sorcerer', 'Sorcerer'], ['🌑 Warlock', 'Warlock'], ['🙏 Paladin', 'Paladin'],
        ['🏹 Ranger', 'Ranger'], ['🐻 Druid', 'Druid'], ['🎵 Bard', 'Bard'],
        ['☯️ Monk', 'Monk'], ['🛡️ Barbarian', 'Barbarian'], ['🧝 Cleric', 'Cleric'],
        ['🔮 Artificer', 'Artificer'], ['🩸 Blood Hunter', 'Blood Hunter'],
        ['🐉 Draconic Bloodline', 'Draconic Bloodline'], ['🌿 Nature Shaman', 'Nature Shaman'],
        ['🔱 Death Knight', 'Death Knight'], ['🎯 Arcane Archer', 'Arcane Archer'],
        ['🌟 Celestial Chosen', 'Celestial Chosen'], ['💀 Necromancer', 'Necromancer'],
    ]),
    realistic: Object.freeze([
        ['💼 Detective', 'Detective'], ['🩺 Doctor', 'Doctor'], ['💊 Medic', 'Medic'],
        ['🔬 Scientist', 'Scientist'], ['🔫 Soldier', 'Soldier'], ['🕵️ Agent', 'Agent'],
        ['🚑 Paramedic', 'Paramedic'], ['⚖️ Lawyer', 'Lawyer'], ['🔧 Mechanic', 'Mechanic'],
        ['💻 Hacker', 'Hacker'], ['🎤 Journalist', 'Journalist'], ['🏋️ Athlete', 'Athlete'],
        ['👮 Officer', 'Officer'], ['🎭 Con Artist', 'Con Artist'], ['📦 Smuggler', 'Smuggler'],
        ['🧑‍🍳 Chef', 'Chef'], ['💰 Entrepreneur', 'Entrepreneur'],
        ['📡 Tech Specialist', 'Tech Specialist'], ['🪖 Contractor', 'Contractor'],
        ['🧠 Psychologist', 'Psychologist'],
    ]),
    scifi: Object.freeze([
        ['🚀 Starship Pilot', 'Starship Pilot'], ['🔫 Space Marine', 'Space Marine'],
        ['🤖 Cyberneticist', 'Cyberneticist'], ['🌌 Navigator', 'Navigator'],
        ['🧬 Xenobiologist', 'Xenobiologist'], ['💻 Netrunner', 'Netrunner'],
        ['⚡ Power Armor Trooper', 'Power Armor Trooper'], ['🛰️ Recon Scout', 'Recon Scout'],
        ['☢️ Reactor Tech', 'Reactor Tech'], ['🩺 Combat Medic', 'Combat Medic'],
        ['💀 Bounty Hunter', 'Bounty Hunter'], ['📡 Comms Officer', 'Comms Officer'],
        ['🔬 Research Scientist', 'Research Scientist'], ['🛠️ Ship Engineer', 'Ship Engineer'],
        ['🌍 Terraformer', 'Terraformer'], ['🔮 Psyker', 'Psyker'],
        ['🕵️ Intel Operative', 'Intel Operative'], ['🏴‍☠️ Space Pirate', 'Space Pirate'],
        ['🧙 Biopunk Shaman', 'Biopunk Shaman'], ['⚖️ Colonial Administrator', 'Colonial Administrator'],
    ]),
    horror: Object.freeze([
        ['🕵️ Paranormal Investigator', 'Paranormal Investigator'], ['📖 Occultist', 'Occultist'],
        ['🔪 Survivor', 'Survivor'], ['🏥 Traumatized Doctor', 'Traumatized Doctor'],
        ['👮 Sheriff', 'Sheriff'], ['🎤 Journalist', 'Journalist'], ['🧠 Psychologist', 'Psychologist'],
        ['🕯️ Cult Escapee', 'Cult Escapee'], ['🔫 Vigilante', 'Vigilante'],
        ['🧛 Reluctant Monster', 'Reluctant Monster'], ['🌙 Cursed Bloodline', 'Cursed Bloodline'],
        ['📜 Forbidden Scholar', 'Forbidden Scholar'], ['⛪ Fallen Priest', 'Fallen Priest'],
        ['🎲 Desperate Gambler', 'Desperate Gambler'], ['🔧 Doomsday Prepper', 'Doomsday Prepper'],
        ['💀 Ghost Whisperer', 'Ghost Whisperer'], ['🩹 Haunted Soldier', 'Haunted Soldier'],
        ['🏚️ Urban Explorer', 'Urban Explorer'], ['🔍 Cold Case Detective', 'Cold Case Detective'],
        ['🌊 Sea-Cursed Sailor', 'Sea-Cursed Sailor'],
    ]),
});

/**
 * Archetype class names for a genre (excludes Other / AI decides).
 * @param {string} genre
 * @returns {string[]}
 */
export function getArchetypesForGenre(genre) {
    const list = CHARACTER_ARCHETYPE_LISTS[genre] || CHARACTER_ARCHETYPE_LISTS.fantasy;
    return list.map(([, value]) => value).filter(Boolean);
}
