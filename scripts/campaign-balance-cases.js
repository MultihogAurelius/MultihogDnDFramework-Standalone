/**
 * Campaign balance scenario definitions.
 *
 * Each scenario pairs a party preset (power level) with a map variant
 * (encounter tuning) and a route through the world. The harness runs
 * the route, measures resource depletion and combat outcomes, and
 * aggregates across seeded runs to produce balance evidence.
 *
 * Map variants adjust creature counts, champion presence, and threat
 * tiers in the shipped world package before import.
 */

import { buildDiabloBootlegWorld, validateWorldLibraryPackage } from '../public/scripts/multihog/world-library-package.js';

export const start = 'tristram/square';
const move = (from, to, action, kind = 'movement', extra = {}) => ({ from, to, action, kind, ...extra });
const stay = (at, action, kind = 'stationary') => move(at, at, action, kind);

const square = start;
const approach = 'tristram/cathedral-steps';
const nave = 'cathedral/nave';
const bones = 'cathedral/catacombs';
const fissure = 'cathedral/hell-stair';
const magma = 'hell/magma-throat';
const bridge = 'hell/lava-bridge';
const aisle = 'hell/blood-aisle';
const reliquary = 'hell/lever-chambers';
const sanctum = 'hell/inner-sanctum';

// ---------------------------------------------------------------------------
// Party presets — character sheets at different power levels.
// Each preset is a [CHARACTER] block injected into the tracker memo.
// ---------------------------------------------------------------------------

export const PARTY_PRESETS = {
    'level-1': {
        label: 'Level 1 — Fresh delver',
        description: 'A single level-1 fighter with basic gear. Minimal resources, high vulnerability.',
        characterBlock: `[CHARACTER]
Kael (Fighter): 10/10 HP
Level: 1 | XP: 0/1000
Combat: BAB: +1 | Melee (1 attack): +3 / 1d8+1 Slashing | Base AC: 14 | Total AC: 18
Gear: Worn Shortsword (1d8+1 Slashing) | Leather Armor (+2 AC), Wooden Shield (+2 AC)
Proficiencies: Simple Weapons, Martial Weapons, Light Armor, Shields
Attr: STR 14 (+2), DEX 12 (+1), CON 12 (+1), INT 10 (+0), WIS 10 (+0), CHA 8 (-1)
Saves: Fort +3, Ref +1, Will +0
Skills: Athletics +4, Perception +2
Traits: Brave (immune to fear once per day)
HD: d10 (1/1)
Status: Healthy
[/CHARACTER]`,
        playerCharacter: { name: 'Kael', bio: 'A young sellsword seeking fortune in the cathedral ruins.' },
    },
    'level-3': {
        label: 'Level 3 — Seasoned adventurer',
        description: 'A level-3 fighter with decent gear and some spell support.',
        characterBlock: `[CHARACTER]
Kael (Fighter): 24/24 HP
Level: 3 | XP: 0/3000
Combat: BAB: +3 | Melee (2 attacks): +5/+5 / 1d8+3 Slashing | Ranged (1 attack): +3 / 1d8+1 Piercing | Base AC: 16 | Total AC: 20
Gear: Steel Longsword (1d8+3 Slashing) | Shortbow (1d8+1 Piercing) | Chain Shirt (+4 AC), Steel Shield (+2 AC)
Proficiencies: Simple Weapons, Martial Weapons, Medium Armor, Shields
Attr: STR 16 (+3), DEX 14 (+2), CON 14 (+2), INT 10 (+0), WIS 12 (+1), CHA 10 (+0)
Saves: Fort +5, Ref +3, Will +2
Skills: Athletics +6, Perception +3, Intimidate +3
Traits: Brave (immune to fear once per day), Second Wind (heal 1d10+3 HP once per short rest)
Abilities: Second Wind (heal 1d10+3 HP; 1/1 per short rest), Action Surge (extra action; 1/1 per short rest)
HD: d10 (3/3)
Status: Healthy
[/CHARACTER]

[PARTY]
Mira (Cleric): 18/18 HP
Level: 3 | XP: 0/3000
Combat: BAB: +2 | Melee (1 attack): +2 / 1d6+0 Bludgeoning | Base AC: 14 | Total AC: 18
Gear: Warhammer (1d6+0 Bludgeoning) | Chain Shirt (+4 AC), Holy Symbol
Attr: STR 12 (+1), DEX 10 (+0), CON 12 (+1), INT 10 (+0), WIS 16 (+3), CHA 14 (+2)
Saves: Fort +3, Ref +1, Will +5
Skills: Medicine +5, Religion +2, Insight +5
Traits: Healing Word (bonus action heal 1d4+3), Turn Undead (channel divinity)
Spells: Cantrips: Sacred Flame, Guidance
Spells: Level 1 (3/3): Healing Word, Bless, Shield of Faith
Spells: Level 2 (2/2): Lesser Restoration, Spiritual Weapon
HD: d8 (3/3)
Status: Healthy
[/PARTY]`,
        playerCharacter: { name: 'Kael', bio: 'A seasoned sellsword with a cleric companion.' },
    },
    'level-5': {
        label: 'Level 5 — Veteran party',
        description: 'A level-5 fighter and cleric with solid gear, spell resources, and tactical options.',
        characterBlock: `[CHARACTER]
Kael (Fighter): 44/44 HP
Level: 5 | XP: 0/6000
Combat: BAB: +5 | Melee (2 attacks): +7/+7 / 1d8+4 Slashing | Ranged (1 attack): +5 / 1d8+2 Piercing | Base AC: 18 | Total AC: 22
Gear: Steel Longsword +1 (1d8+5 Slashing) | Longbow (1d8+2 Piercing) | Half Plate (+5 AC), Steel Shield +1 (+3 AC)
Proficiencies: Simple Weapons, Martial Weapons, Heavy Armor, Shields
Attr: STR 18 (+4), DEX 14 (+2), CON 16 (+3), INT 10 (+0), WIS 12 (+1), CHA 10 (+0)
Saves: Fort +7, Ref +4, Will +3
Skills: Athletics +8, Perception +4, Intimidate +4, Survival +3
Traits: Brave (immune to fear), Second Wind (heal 1d10+5 HP), Indomitable (reroll failed save)
Abilities: Second Wind (heal 1d10+5 HP; 2/2 per short rest), Action Surge (extra action; 2/2 per short rest), Indomitable (reroll save; 1/1 per long rest)
HD: d10 (5/5)
Status: Healthy
[/CHARACTER]

[PARTY]
Mira (Cleric): 35/35 HP
Level: 5 | XP: 0/6000
Combat: BAB: +3 | Melee (1 attack): +3 / 1d8+1 Bludgeoning | Base AC: 16 | Total AC: 20
Gear: Warhammer +1 (1d8+2 Bludgeoning) | Half Plate (+5 AC), Holy Symbol, Shield (+2 AC)
Attr: STR 14 (+2), DEX 10 (+0), CON 14 (+2), INT 10 (+0), WIS 18 (+4), CHA 14 (+2)
Saves: Fort +5, Ref +2, Will +7
Skills: Medicine +7, Religion +3, Insight +7, Persuasion +5
Traits: Healing Word (bonus action heal 1d4+4), Turn Undead (CR 1/2), Destructive Wrath (maximize heal dice once)
Spells: Cantrips: Sacred Flame, Guidance, Thaumaturgy
Spells: Level 1 (4/4): Healing Word, Bless, Shield of Faith, Cure Wounds
Spells: Level 2 (3/3): Lesser Restoration, Spiritual Weapon, Aid
Spells: Level 3 (2/2): Dispel Magic, Revivify, Spirit Guardians
Abilities: Channel Divinity (Turn Undead / Destructive Wrath; 2/2 per short rest), Healing Word (bonus action; at will)
HD: d8 (5/5)
Status: Healthy
[/PARTY]`,
        playerCharacter: { name: 'Kael', bio: 'A veteran fighter leading a cleric companion into the depths.' },
    },
    'level-8': {
        label: 'Level 8 — Elite party',
        description: 'A level-8 fighter and cleric with excellent gear and deep resources.',
        characterBlock: `[CHARACTER]
Kael (Fighter): 68/68 HP
Level: 8 | XP: 0/12000
Combat: BAB: +8 | Melee (3 attacks): +10/+10/+10 / 1d8+5 Slashing | Ranged (2 attacks): +8/+8 / 1d8+3 Piercing | Base AC: 20 | Total AC: 24
Gear: Steel Longsword +2 (1d8+7 Slashing) | Longbow +1 (1d8+4 Piercing) | Half Plate +1 (+6 AC), Steel Shield +2 (+4 AC)
Proficiencies: Simple Weapons, Martial Weapons, Heavy Armor, Shields
Attr: STR 20 (+5), DEX 16 (+3), CON 18 (+4), INT 10 (+0), WIS 14 (+2), CHA 10 (+0)
Saves: Fort +10, Ref +6, Will +5
Skills: Athletics +11, Perception +6, Intimidate +6, Survival +5, Acrobatics +5
Traits: Brave, Second Wind (heal 1d10+8 HP), Indomitable (reroll save 2x), Extra Attack (3 attacks)
Abilities: Second Wind (heal 1d10+8 HP; 3/3 per short rest), Action Surge (extra action; 2/2 per short rest), Indomitable (reroll save; 2/2 per long rest)
HD: d10 (8/8)
Status: Healthy
[/CHARACTER]

[PARTY]
Mira (Cleric): 59/59 HP
Level: 8 | XP: 0/12000
Combat: BAB: +5 | Melee (1 attack): +5 / 1d8+2 Bludgeoning | Base AC: 18 | Total AC: 22
Gear: Warhammer +2 (1d8+4 Bludgeoning) | Half Plate +1 (+6 AC), Holy Symbol, Shield +1 (+3 AC)
Attr: STR 16 (+3), DEX 12 (+1), CON 16 (+3), INT 10 (+0), WIS 20 (+5), CHA 16 (+3)
Saves: Fort +7, Ref +4, Will +10
Skills: Medicine +10, Religion +4, Insight +10, Persuasion +8, Religion +4
Traits: Healing Word (1d4+5), Turn Undead (CR 1), Destructive Wrath (maximize heal), Potent Spellcasting
Spells: Cantrips: Sacred Flame, Guidance, Thaumaturgy, Word of Radiance
Spells: Level 1 (4/4): Healing Word, Bless, Shield of Faith, Cure Wounds
Spells: Level 2 (3/3): Lesser Restoration, Spiritual Weapon, Aid
Spells: Level 3 (3/3): Dispel Magic, Revivify, Spirit Guardians
Spells: Level 4 (2/2): Banishment, Death Ward, Guardian of Faith
Abilities: Channel Divinity (3/3 per short rest), Healing Word (at will), Blessed Strikes (1d8 radiant on attack)
HD: d8 (8/8)
Status: Healthy
[/PARTY]`,
        playerCharacter: { name: 'Kael', bio: 'An elite fighter and cleric pair delving deep.' },
    },

    // --- Archetype-diverse Level 5 presets for pilot testing ---

    'solo-melee': {
        label: 'L5 Solo — Melee Fighter',
        description: 'A single level-5 fighter. High HP and AC, no healing except Second Wind and HD.',
        archetype: 'melee fighter',
        characterBlock: `[CHARACTER]
Kael (Fighter): 44/44 HP
Level: 5 | XP: 0/6000
Combat: BAB: +5 | Melee (2 attacks): +7/+7 / 1d8+4 Slashing | Ranged (1 attack): +5 / 1d8+2 Piercing | Base AC: 18 | Total AC: 22
Gear: Steel Longsword +1 (1d8+5 Slashing) | Longbow (1d8+2 Piercing) | Half Plate (+5 AC), Steel Shield +1 (+3 AC)
Proficiencies: Simple Weapons, Martial Weapons, Heavy Armor, Shields
Attr: STR 18 (+4), DEX 14 (+2), CON 16 (+3), INT 10 (+0), WIS 12 (+1), CHA 10 (+0)
Saves: Fort +7, Ref +4, Will +3
Skills: Athletics +8, Perception +4, Intimidate +4, Survival +3
Traits: Brave (immune to fear), Second Wind (heal 1d10+5 HP), Indomitable (reroll failed save)
Abilities: Second Wind (heal 1d10+5 HP; 2/2 per short rest), Action Surge (extra action; 2/2 per short rest), Indomitable (reroll save; 1/1 per long rest)
HD: d10 (5/5)
Status: Healthy
[/CHARACTER]`,
        playerCharacter: { name: 'Kael', bio: 'A veteran fighter delving alone into the cathedral ruins.' },
    },
    'solo-ranged': {
        label: 'L5 Solo — Ranged Scout',
        description: 'A single level-5 ranger/rogue. Mobile, high damage at range, fragile in melee.',
        archetype: 'ranged scout',
        characterBlock: `[CHARACTER]
Vex (Ranger): 38/38 HP
Level: 5 | XP: 0/6000
Combat: BAB: +5 | Ranged (2 attacks): +7/+7 / 1d8+4 Piercing | Melee (1 attack): +5 / 1d6+3 Slashing | Base AC: 14 | Total AC: 17
Gear: Yew Longbow +1 (1d8+5 Piercing) | Twin Shortblades (1d6+3 Slashing) | Studded Leather (+3 AC), Cloak of Shifting (+1 AC)
Proficiencies: Simple Weapons, Martial Weapons, Light Armor
Attr: STR 12 (+1), DEX 18 (+4), CON 14 (+2), INT 12 (+1), WIS 14 (+2), CHA 10 (+0)
Saves: Fort +4, Ref +8, Will +4
Skills: Stealth +8, Perception +6, Survival +6, Acrobatics +8, Sleight of Hand +6
Traits: Hunter’s Mark (bonus damage vs marked target), Evasion (no damage on successful Ref save), Uncanny Dodge
Abilities: Hunter’s Mark (mark target; 2/2 per short rest), Dash (double movement; at will), Hide (bonus action; at will)
HD: d8 (5/5)
Status: Healthy
[/CHARACTER]`,
        playerCharacter: { name: 'Vex', bio: 'A ranged scout who trusts distance and cover over armor.' },
    },
    'solo-caster': {
        label: 'L5 Solo — Arcane Caster',
        description: 'A single level-5 mage. Devastating spells, very fragile, limited slots.',
        archetype: 'arcane caster',
        characterBlock: `[CHARACTER]
Odessa (Mage): 27/27 HP
Level: 5 | XP: 0/6000
Combat: BAB: +2 | Spell Atk: +6 | Spell DC: 15 | Dagger (1 attack): +4 / 1d4+2 Piercing | Base AC: 10 | Total AC: 13
Gear: Focus Crystal (+1 spell DC) | Dagger (1d4+2 Piercing) | Mage Robes (AC: 12), Ring of Protection (+1 AC)
Proficiencies: Simple Weapons
Attr: STR 8 (-1), DEX 14 (+2), CON 12 (+1), INT 18 (+4), WIS 12 (+1), CHA 10 (+0)
Saves: Fort +2, Ref +4, Will +6
Skills: Arcana +8, Investigation +6, Insight +4
Traits: Arcane Recovery (recover slots once per day), Spell Shield (react to add +2 AC vs one attack)
Spells: Cantrips: Fire Bolt, Mage Hand, Shield, Minor Illusion
Spells: Level 1 (4/4): Magic Missile, Shield, Sleep, Detect Magic
Spells: Level 2 (3/3): Misty Step, Web, Scorching Ray
Spells: Level 3 (2/2): Fireball, Counterspell, Fly
Abilities: Arcane Recovery (recover 2 slot levels; 1/1 per long rest), Spell Shield (+2 AC reaction; 3/3 per short rest)
HD: d6 (5/5)
Status: Healthy
[/CHARACTER]`,
        playerCharacter: { name: 'Odessa', bio: 'A hedge mage seeking the Bound Grimoire beneath the cathedral.' },
    },
    'solo-support': {
        label: 'L5 Solo — Cleric Support',
        description: 'A single level-5 cleric. Self-sufficient healing, moderate combat, Turn Undead vs undead.',
        archetype: 'cleric support',
        characterBlock: `[CHARACTER]
Aldric (Cleric): 35/35 HP
Level: 5 | XP: 0/6000
Combat: BAB: +3 | Melee (1 attack): +5 / 1d8+3 Bludgeoning | Base AC: 16 | Total AC: 20
Gear: Warhammer +1 (1d8+4 Bludgeoning) | Half Plate (+5 AC), Holy Symbol, Shield (+2 AC)
Attr: STR 14 (+2), DEX 10 (+0), CON 14 (+2), INT 10 (+0), WIS 18 (+4), CHA 14 (+2)
Saves: Fort +5, Ref +2, Will +7
Skills: Medicine +7, Religion +3, Insight +7, Persuasion +5
Traits: Healing Word (bonus action heal 1d4+4), Turn Undead (CR 1/2), Destructive Wrath (maximize heal dice once)
Spells: Cantrips: Sacred Flame, Guidance, Thaumaturgy
Spells: Level 1 (4/4): Healing Word, Bless, Shield of Faith, Cure Wounds
Spells: Level 2 (3/3): Lesser Restoration, Spiritual Weapon, Aid
Spells: Level 3 (2/2): Dispel Magic, Revivify, Spirit Guardians
Abilities: Channel Divinity (Turn Undead / Destructive Wrath; 2/2 per short rest), Healing Word (bonus action; at will)
HD: d8 (5/5)
Status: Healthy
[/CHARACTER]`,
        playerCharacter: { name: 'Aldric', bio: 'A priest seeking atonement in the cathedral depths.' },
    },
    'duo-fighter-rogue': {
        label: 'L5 Duo — Fighter + Rogue',
        description: 'A level-5 fighter and rogue. High damage, no dedicated healing.',
        archetype: 'fighter and rogue duo',
        characterBlock: `[CHARACTER]
Kael (Fighter): 44/44 HP
Level: 5 | XP: 0/6000
Combat: BAB: +5 | Melee (2 attacks): +7/+7 / 1d8+4 Slashing | Ranged (1 attack): +5 / 1d8+2 Piercing | Base AC: 18 | Total AC: 22
Gear: Steel Longsword +1 (1d8+5 Slashing) | Longbow (1d8+2 Piercing) | Half Plate (+5 AC), Steel Shield +1 (+3 AC)
Proficiencies: Simple Weapons, Martial Weapons, Heavy Armor, Shields
Attr: STR 18 (+4), DEX 14 (+2), CON 16 (+3), INT 10 (+0), WIS 12 (+1), CHA 10 (+0)
Saves: Fort +7, Ref +4, Will +3
Skills: Athletics +8, Perception +4, Intimidate +4, Survival +3
Traits: Brave (immune to fear), Second Wind (heal 1d10+5 HP), Indomitable (reroll failed save)
Abilities: Second Wind (heal 1d10+5 HP; 2/2 per short rest), Action Surge (extra action; 2/2 per short rest), Indomitable (reroll save; 1/1 per long rest)
HD: d10 (5/5)
Status: Healthy
[/CHARACTER]

[PARTY]
Vex (Rogue): 33/33 HP
Level: 5 | XP: 0/6000
Combat: BAB: +4 | Ranged (1 attack): +8 / 1d8+4 Piercing | Melee (1 attack): +8 / 1d6+4 Slashing + 2d6 Sneak | Base AC: 14 | Total AC: 17
Gear: Shortbow +1 (1d8+5 Piercing) | Rapier +1 (1d6+5 Slashing) | Studded Leather (+3 AC), Cloak of Shifting (+1 AC)
Attr: STR 12 (+1), DEX 18 (+4), CON 14 (+2), INT 14 (+2), WIS 12 (+1), CHA 14 (+2)
Saves: Fort +3, Ref +8, Will +3
Skills: Stealth +8, Perception +5, Sleight of Hand +6, Thieves Tools +6, Acrobatics +8
Traits: Sneak Attack (2d6 vs flanked/distracted), Evasion, Uncanny Dodge, Cunning Action (bonus action dash/disengage/hide)
Abilities: Sneak Attack (2d6; passive), Cunning Action (bonus action; at will), Evasion (passive)
HD: d8 (5/5)
Status: Healthy
[/PARTY]`,
        playerCharacter: { name: 'Kael', bio: 'A fighter and rogue duo relying on speed and precision.' },
    },
    'trio-balanced': {
        label: 'L5 Trio — Fighter + Rogue + Cleric',
        description: 'A balanced level-5 party of three. Frontline, skill, and healing.',
        archetype: 'balanced trio',
        characterBlock: `[CHARACTER]
Kael (Fighter): 44/44 HP
Level: 5 | XP: 0/6000
Combat: BAB: +5 | Melee (2 attacks): +7/+7 / 1d8+4 Slashing | Ranged (1 attack): +5 / 1d8+2 Piercing | Base AC: 18 | Total AC: 22
Gear: Steel Longsword +1 (1d8+5 Slashing) | Longbow (1d8+2 Piercing) | Half Plate (+5 AC), Steel Shield +1 (+3 AC)
Proficiencies: Simple Weapons, Martial Weapons, Heavy Armor, Shields
Attr: STR 18 (+4), DEX 14 (+2), CON 16 (+3), INT 10 (+0), WIS 12 (+1), CHA 10 (+0)
Saves: Fort +7, Ref +4, Will +3
Skills: Athletics +8, Perception +4, Intimidate +4, Survival +3
Traits: Brave (immune to fear), Second Wind (heal 1d10+5 HP), Indomitable (reroll failed save)
Abilities: Second Wind (heal 1d10+5 HP; 2/2 per short rest), Action Surge (extra action; 2/2 per short rest), Indomitable (reroll save; 1/1 per long rest)
HD: d10 (5/5)
Status: Healthy
[/CHARACTER]

[PARTY]
Vex (Rogue): 33/33 HP
Level: 5 | XP: 0/6000
Combat: BAB: +4 | Ranged (1 attack): +8 / 1d8+4 Piercing | Melee (1 attack): +8 / 1d6+4 Slashing + 2d6 Sneak | Base AC: 14 | Total AC: 17
Gear: Shortbow +1 (1d8+5 Piercing) | Rapier +1 (1d6+5 Slashing) | Studded Leather (+3 AC), Cloak of Shifting (+1 AC)
Attr: STR 12 (+1), DEX 18 (+4), CON 14 (+2), INT 14 (+2), WIS 12 (+1), CHA 14 (+2)
Saves: Fort +3, Ref +8, Will +3
Skills: Stealth +8, Perception +5, Sleight of Hand +6, Thieves Tools +6, Acrobatics +8
Traits: Sneak Attack (2d6 vs flanked/distracted), Evasion, Uncanny Dodge, Cunning Action
Abilities: Sneak Attack (2d6; passive), Cunning Action (bonus action; at will), Evasion (passive)
HD: d8 (5/5)
Status: Healthy

Mira (Cleric): 35/35 HP
Level: 5 | XP: 0/6000
Combat: BAB: +3 | Melee (1 attack): +3 / 1d8+1 Bludgeoning | Base AC: 16 | Total AC: 20
Gear: Warhammer +1 (1d8+2 Bludgeoning) | Half Plate (+5 AC), Holy Symbol, Shield (+2 AC)
Attr: STR 14 (+2), DEX 10 (+0), CON 14 (+2), INT 10 (+0), WIS 18 (+4), CHA 14 (+2)
Saves: Fort +5, Ref +2, Will +7
Skills: Medicine +7, Religion +3, Insight +7, Persuasion +5
Traits: Healing Word (bonus action heal 1d4+4), Turn Undead (CR 1/2), Destructive Wrath
Spells: Cantrips: Sacred Flame, Guidance, Thaumaturgy
Spells: Level 1 (4/4): Healing Word, Bless, Shield of Faith, Cure Wounds
Spells: Level 2 (3/3): Lesser Restoration, Spiritual Weapon, Aid
Spells: Level 3 (2/2): Dispel Magic, Revivify, Spirit Guardians
Abilities: Channel Divinity (2/2 per short rest), Healing Word (bonus action; at will)
HD: d8 (5/5)
Status: Healthy
[/PARTY]`,
        playerCharacter: { name: 'Kael', bio: 'A balanced trio delving into the cathedral.' },
    },
};

// ---------------------------------------------------------------------------
// Map variants — adjustments to the shipped world package.
// Each variant modifies creature counts, champion presence, or threat tiers.
// ---------------------------------------------------------------------------

/**
 * Apply a map variant to a world package before import.
 * Returns a new validated world package.
 */
export function applyMapVariant(world, variant) {
    if (!variant || variant === 'stock') return world;

    const result = structuredClone(world);

    if (variant === 'swarm') {
        // Double all creature counts — tests whether numbers alone overwhelm
        for (const location of result.locations) {
            const map = location.map?.document;
            if (!map) continue;
            for (const asset of map.assets || []) {
                if (asset.kind === 'CREATURE' && asset.count) {
                    asset.count *= 2;
                }
            }
        }
    }

    if (variant === 'champions-only') {
        // Remove all non-champion creatures — tests champion-focused difficulty
        for (const location of result.locations) {
            const map = location.map?.document;
            if (!map) continue;
            map.assets = (map.assets || []).filter(asset =>
                asset.kind !== 'CREATURE' || asset.is_champion);
        }
    }

    if (variant === 'no-champions') {
        // Remove all champions — tests trash-only difficulty
        for (const location of result.locations) {
            const map = location.map?.document;
            if (!map) continue;
            map.assets = (map.assets || []).filter(asset => !asset.is_champion);
        }
    }

    if (variant === 'reinforced') {
        // Add +50% creatures and upgrade one tier — tests harder content
        for (const location of result.locations) {
            const map = location.map?.document;
            if (!map) continue;
            for (const asset of map.assets || []) {
                if (asset.kind === 'CREATURE' && asset.count) {
                    asset.count = Math.ceil(asset.count * 1.5);
                }
                if (asset.kind === 'CREATURE' && !asset.is_champion) {
                    const detail = String(asset.detail || '');
                    if (detail.includes('Rabble-tier')) {
                        asset.detail = detail.replace('Rabble-tier', 'Trained-tier');
                    } else if (detail.includes('Trained-tier')) {
                        asset.detail = detail.replace('Trained-tier', 'Veteran-tier');
                    }
                }
            }
        }
    }

    if (variant === 'weakened') {
        // Halve creature counts, remove champions — tests easier content
        for (const location of result.locations) {
            const map = location.map?.document;
            if (!map) continue;
            map.assets = (map.assets || []).filter(asset => !asset.is_champion);
            for (const asset of map.assets || []) {
                if (asset.kind === 'CREATURE' && asset.count) {
                    asset.count = Math.max(1, Math.floor(asset.count / 2));
                }
            }
        }
    }

    if (variant === 'gauntlet') {
        // Maximum difficulty: double counts, all champions active, upgrade tiers
        for (const location of result.locations) {
            const map = location.map?.document;
            if (!map) continue;
            for (const asset of map.assets || []) {
                if (asset.kind === 'CREATURE') {
                    if (asset.count) asset.count *= 2;
                    if (asset.state === 'DORMANT') asset.state = 'ACTIVE';
                    const detail = String(asset.detail || '');
                    if (detail.includes('Rabble-tier')) {
                        asset.detail = detail.replace('Rabble-tier', 'Veteran-tier');
                    }
                }
            }
        }
    }

    return validateWorldLibraryPackage(result);
}

// ---------------------------------------------------------------------------
// Routes — sequences of player actions through the world.
// ---------------------------------------------------------------------------

const cathedralPush = [
    stay(square, 'I ask about the cathedral and buy supplies.'),
    move(square, approach, 'I climb the hill to the cathedral doors.'),
    move(approach, nave, 'I enter the cathedral, weapon drawn.'),
    stay(nave, 'I look around the nave for threats.', 'combat'),
    move(nave, bones, 'I descend into the catacombs.', 'combat'),
    stay(bones, 'I fight anything that attacks.', 'combat'),
    move(bones, fissure, 'I push deeper toward the fissure.', 'combat'),
    move(fissure, magma, 'I descend the obsidian steps.', 'combat'),
    stay(magma, 'I fight the creatures here.', 'combat'),
    move(magma, bridge, 'I cross to the stone bridge.', 'combat'),
    stay(bridge, 'I hold the bridge against attackers.', 'combat'),
    move(bridge, aisle, 'I push through to the blood aisle.', 'combat'),
    stay(aisle, 'I fight through the aisle.', 'combat'),
    move(aisle, reliquary, 'I enter the lever chambers.', 'combat'),
    stay(reliquary, 'I fight the cultists and work the levers.', 'combat'),
    move(reliquary, sanctum, 'I enter the inner sanctum.', 'combat'),
    stay(sanctum, 'I face the final threat.', 'combat'),
];

const cathedralShort = [
    stay(square, 'I prepare and ask about the cathedral.'),
    move(square, approach, 'I climb to the cathedral.'),
    move(approach, nave, 'I enter the nave.', 'combat'),
    stay(nave, 'I clear the nave.', 'combat'),
    move(nave, bones, 'I descend to the catacombs.', 'combat'),
    stay(bones, 'I clear the catacombs.', 'combat'),
    move(bones, nave, 'I retreat back to the nave.'),
    move(nave, approach, 'I leave the cathedral.'),
    move(approach, square, 'I return to the village.'),
];

const depthOneOnly = [
    stay(square, 'I prepare for the delve.'),
    move(square, approach, 'I climb to the cathedral.'),
    move(approach, nave, 'I enter the nave.', 'combat'),
    stay(nave, 'I clear the nave.', 'combat'),
    move(nave, 'cathedral/vestry', 'I check the vestry.', 'combat'),
    stay('cathedral/vestry', 'I clear the vestry.', 'combat'),
    move('cathedral/vestry', nave, 'I return to the nave.'),
    move(nave, 'cathedral/skeleton-tomb', 'I enter the tomb.', 'combat'),
    stay('cathedral/skeleton-tomb', 'I face what lies here.', 'combat'),
    move('cathedral/skeleton-tomb', nave, 'I return to the nave.'),
    move(nave, bones, 'I descend to the catacombs.', 'combat'),
    stay(bones, 'I clear the catacombs.', 'combat'),
    move(bones, 'cathedral/library', 'I search the library.', 'combat'),
    stay('cathedral/library', 'I search for lore.', 'combat'),
    move('cathedral/library', bones, 'I return to the catacombs.'),
    move(bones, nave, 'I climb back to the nave.'),
    move(nave, approach, 'I leave the cathedral.'),
    move(approach, square, 'I return to town.'),
];

// ---------------------------------------------------------------------------
// Scenario definitions
// ---------------------------------------------------------------------------

export const scenarios = [
    // --- Level 5 baseline (the primary use case) ---
    { name: 'L5-stock-full-push', suite: 'baseline', mode: 'campaign',
      party: 'level-5', variant: 'stock', turns: cathedralPush,
      description: 'Level 5 party, stock map, full cathedral push to the sanctum.' },
    { name: 'L5-stock-short', suite: 'baseline', mode: 'campaign',
      party: 'level-5', variant: 'stock', turns: cathedralShort,
      description: 'Level 5 party, stock map, short delve into depth 1 and back.' },
    { name: 'L5-stock-depth1', suite: 'baseline', mode: 'campaign',
      party: 'level-5', variant: 'stock', turns: depthOneOnly,
      description: 'Level 5 party, stock map, thorough depth 1 clear.' },

    // --- Level 5 map variants (adjustment testing) ---
    { name: 'L5-swarm-full-push', suite: 'variants', mode: 'campaign',
      party: 'level-5', variant: 'swarm', turns: cathedralPush,
      description: 'Level 5 party, doubled creature counts, full push.' },
    { name: 'L5-champions-only', suite: 'variants', mode: 'campaign',
      party: 'level-5', variant: 'champions-only', turns: cathedralPush,
      description: 'Level 5 party, champions only, full push.' },
    { name: 'L5-no-champions', suite: 'variants', mode: 'campaign',
      party: 'level-5', variant: 'no-champions', turns: cathedralPush,
      description: 'Level 5 party, no champions, full push.' },
    { name: 'L5-reinforced', suite: 'variants', mode: 'campaign',
      party: 'level-5', variant: 'reinforced', turns: cathedralPush,
      description: 'Level 5 party, +50% counts and upgraded tiers, full push.' },
    { name: 'L5-weakened', suite: 'variants', mode: 'campaign',
      party: 'level-5', variant: 'weakened', turns: cathedralPush,
      description: 'Level 5 party, halved counts and no champions, full push.' },
    { name: 'L5-gauntlet', suite: 'variants', mode: 'campaign',
      party: 'level-5', variant: 'gauntlet', turns: cathedralPush,
      description: 'Level 5 party, maximum difficulty, full push.' },

    // --- Power level comparison (same map, different parties) ---
    { name: 'L1-stock-full-push', suite: 'power-curve', mode: 'campaign',
      party: 'level-1', variant: 'stock', turns: cathedralPush,
      description: 'Level 1 party, stock map, full push — expect TPK.' },
    { name: 'L3-stock-full-push', suite: 'power-curve', mode: 'campaign',
      party: 'level-3', variant: 'stock', turns: cathedralPush,
      description: 'Level 3 party, stock map, full push.' },
    { name: 'L8-stock-full-push', suite: 'power-curve', mode: 'campaign',
      party: 'level-8', variant: 'stock', turns: cathedralPush,
      description: 'Level 8 party, stock map, full push — expect easy clear.' },

    // --- Power level vs. shortened route ---
    { name: 'L1-stock-short', suite: 'power-curve', mode: 'campaign',
      party: 'level-1', variant: 'stock', turns: cathedralShort,
      description: 'Level 1 party, stock map, short delve.' },
    { name: 'L3-stock-short', suite: 'power-curve', mode: 'campaign',
      party: 'level-3', variant: 'stock', turns: cathedralShort,
      description: 'Level 3 party, stock map, short delve.' },
    { name: 'L8-stock-short', suite: 'power-curve', mode: 'campaign',
      party: 'level-8', variant: 'stock', turns: cathedralShort,
      description: 'Level 8 party, stock map, short delve.' },

    // --- Adaptive pilot scenarios (AI-driven player) ---
    // These use mode: 'pilot' — the harness asks an AI model for each action
    // instead of following a fixed script. Personalities vary tactical approach.
    // Objectives are focused on dungeon progress to avoid excessive preparation turns.

    { name: 'pilot-L5-solo-melee-balanced', suite: 'pilot', mode: 'pilot',
      party: 'solo-melee', variant: 'stock', personality: 'balanced',
      objective: 'Delve into the Cathedral of Ash beneath Tristram. You may spend 2-3 turns preparing in town (recruit help, buy supplies), then enter the cathedral and push as deep as you can survive. Fight enemies, explore rooms, and return to Tristram to rest when badly hurt. Your goal is to reach the inner sanctum and defeat the Lord of Terror, or die trying.',
      description: 'L5 solo melee fighter, balanced personality, adaptive pilot.' },
    { name: 'pilot-L5-solo-melee-cautious', suite: 'pilot', mode: 'pilot',
      party: 'solo-melee', variant: 'stock', personality: 'cautious',
      objective: 'Survive the Cathedral of Ash. Spend a few turns preparing in Tristram, then delve carefully. Retreat and rest when hurt. Reach as deep as you can without dying.',
      description: 'L5 solo melee fighter, cautious personality, adaptive pilot.' },
    { name: 'pilot-L5-solo-ranged-balanced', suite: 'pilot', mode: 'pilot',
      party: 'solo-ranged', variant: 'stock', personality: 'balanced',
      objective: 'Delve into the Cathedral of Ash. Prepare briefly in Tristram, then enter the cathedral. Use mobility and range to control fights. Push as deep as you can survive.',
      description: 'L5 solo ranged scout, balanced personality, adaptive pilot.' },
    { name: 'pilot-L5-solo-caster-tactical', suite: 'pilot', mode: 'pilot',
      party: 'solo-caster', variant: 'stock', personality: 'tactical',
      objective: 'Delve into the Cathedral of Ash. Prepare briefly, then enter the cathedral. Conserve spell slots, control the battlefield, avoid melee. Find the Bound Grimoire in the Sunken Library. Push as deep as you can.',
      description: 'L5 solo arcane caster, tactical personality, adaptive pilot.' },
    { name: 'pilot-L5-solo-support-balanced', suite: 'pilot', mode: 'pilot',
      party: 'solo-support', variant: 'stock', personality: 'balanced',
      objective: 'Delve into the Cathedral of Ash. Prepare briefly in Tristram — consider recruiting a frontline companion. Then enter the cathedral. Use healing and Turn Undead wisely. Push as deep as you can survive.',
      description: 'L5 solo cleric, balanced personality, adaptive pilot.' },
    { name: 'pilot-L5-duo-balanced', suite: 'pilot', mode: 'pilot',
      party: 'level-5', variant: 'stock', personality: 'balanced',
      objective: 'Delve into the Cathedral of Ash with your companion. You may spend 2-3 turns in Tristram preparing (recruiting additional help, buying supplies), then enter the cathedral and push as deep as you can. Fight through the cathedral and catacombs, descend to the hellscape, and reach the inner sanctum if possible. Return to town to rest when badly hurt.',
      description: 'L5 fighter+cleric duo, balanced personality, adaptive pilot. PRIMARY BASELINE.' },
    { name: 'pilot-L5-duo-cautious', suite: 'pilot', mode: 'pilot',
      party: 'level-5', variant: 'stock', personality: 'cautious',
      objective: 'Survive the Cathedral of Ash with your companion. Prepare carefully in Tristram, then delve cautiously. Rest and heal often. Retreat from danger. Reach as deep as you can without dying.',
      description: 'L5 fighter+cleric duo, cautious personality, adaptive pilot.' },
    { name: 'pilot-L5-duo-aggressive', suite: 'pilot', mode: 'pilot',
      party: 'level-5', variant: 'stock', personality: 'aggressive',
      objective: 'Conquer the Cathedral of Ash. Prepare minimally, then push as deep as possible without stopping. Seek out champions and bosses. Defeat the Lord of Terror in the inner sanctum.',
      description: 'L5 fighter+cleric duo, aggressive personality, adaptive pilot.' },
    { name: 'pilot-L5-duo-fighter-rogue', suite: 'pilot', mode: 'pilot',
      party: 'duo-fighter-rogue', variant: 'stock', personality: 'tactical',
      objective: 'Delve into the Cathedral of Ash. Prepare briefly, then enter. Use stealth and focused fire. You have no dedicated healer — be careful with resources. Push as deep as you can.',
      description: 'L5 fighter+rogue duo, tactical personality, adaptive pilot.' },
    { name: 'pilot-L5-trio-balanced', suite: 'pilot', mode: 'pilot',
      party: 'trio-balanced', variant: 'stock', personality: 'balanced',
      objective: 'Delve into the Cathedral of Ash with your full party of three. Prepare briefly in Tristram, then enter the cathedral. Push deep — you have the numbers to handle serious fights. Reach the inner sanctum.',
      description: 'L5 fighter+rogue+cleric trio, balanced personality, adaptive pilot.' },
    { name: 'pilot-L3-duo-balanced', suite: 'pilot', mode: 'pilot',
      party: 'level-3', variant: 'stock', personality: 'balanced',
      objective: 'Delve into the Cathedral of Ash. You are less experienced — prepare well in Tristram and consider recruiting help. Enter the cathedral and push as deep as you can survive. This should be harder than it would be at level 5.',
      description: 'L3 fighter+cleric duo, balanced personality, adaptive pilot. Should be harder than L5.' },
    { name: 'pilot-L1-solo-balanced', suite: 'pilot', mode: 'pilot',
      party: 'level-1', variant: 'stock', personality: 'balanced',
      objective: 'Survive. You are a fresh delver with minimal experience. Prepare in Tristram, consider recruiting experienced help, then enter the cathedral. This should be very hard at your level.',
      description: 'L1 solo fighter, balanced personality, adaptive pilot. Should be very hard.' },
];

/**
 * Build a world package for a scenario, applying the map variant.
 */
export function worldForScenario(scenario) {
    const world = buildDiabloBootlegWorld({ now: 0 });
    return applyMapVariant(world, scenario.variant);
}

/**
 * Get the party preset for a scenario.
 */
export function partyForScenario(scenario) {
    const preset = PARTY_PRESETS[scenario.party];
    if (!preset) throw new Error('Unknown party preset: ' + scenario.party);
    return preset;
}
