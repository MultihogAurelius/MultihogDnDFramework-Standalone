/**
 * Default router module definitions (single source of truth for reset logic).
 * Instructions are deterministic factory text. Customized instructions require
 * an explicit committed context passed to their pure builders.
 */

import { buildNpcInstruction, buildLocInstruction, buildFacInstruction } from './module-instructions.js';

/**
 * Maps each stock module's prompt tag (used in [[TAG: ...]] agent output) to the
 * human-readable lorebook category, e.g. LOC → Locations. Kept alongside
 * DEFAULT_MODULES so the Modular Repertoire UI can show both side by side and
 * never mislead users about what their own lorebooks are actually named.
 */
export const MODULE_BOOK_CATEGORY = {
    npc: 'NPCs',
    loc: 'Locations',
    fac: 'Factions',
    quest: 'Quests',
    event: 'Events',
    lore: 'Lore',
    world: 'World',
};

/**
 * Human-readable display labels for stock modules in UI and prompt headings.
 * Kept separate from MODULE_BOOK_CATEGORY so wire/book names (e.g. `Events`)
 * stay stable without DB migrations while UI displays `Events & Threads (EVENT)`.
 */
export const MODULE_DISPLAY_LABEL = {
    npc: 'NPCs',
    loc: 'Locations',
    fac: 'Factions',
    quest: 'Quests',
    event: 'Events & Threads',
    lore: 'Lore',
    world: 'World',
};

export const DEFAULT_MODULES = {
    npc: {
        enabled: true,
        tag: 'NPC',
        format: 'Name | Description | Keywords',
        instruction: buildNpcInstruction(),
    },
    loc: {
        enabled: true,
        tag: 'LOC',
        format: 'Name | Description | Keywords',
        instruction: buildLocInstruction(),
    },
    fac: {
        enabled: true,
        tag: 'FAC',
        format: 'Name | Status | Description | Keywords',
        instruction: buildFacInstruction(),
    },
    quest: { enabled: true, tag: 'QUEST', format: 'Name | Location | Description | Keywords', instruction: 'ONLY record a quest if the player unambiguously begins to pursue a quest. A quest being mentioned, offered, or entertained by the player is NOT enough.' },
    lore: { enabled: true, tag: 'WI', format: 'Name | Details | Keywords', instruction: 'Enduring setting facts such as laws, customs, agreements, inventions and beliefs. Explain how they work in standalone prose.' },
    event: { enabled: true, tag: 'EVENT', format: 'Name | Details | Keywords', instruction: 'Consequential world developments, multi-day incidents, and unfolding mysteries, threats, or arcs (e.g., floods, blackouts, deaths, raids, active conspiracies, creeping dangers, and their resolutions). Boundary vs. Quests (QUEST): Quests are strictly for objectives the player has unambiguously committed to pursue; Events & Threads (EVENT) tracks world-level incidents, active mysteries, and developing threads whether or not the player has formally taken them on as a quest. Use a short, stable title (e.g., "Muskingum River Flood", "Vann Street Vault Signal") without a date prefix. Write one timestamped line per development, e.g., "[Day 2, 10:42] River crests at 11 ft, flooding Mingo Lane." and append subsequent developments such as "[Day 4, 14:00] Floodwaters recede and county crews reopen the road." Append a new timestamped line ONLY for a material escalation, turning point, reveal, or resolution—never log routine turn-by-turn actions or minor dialogue. When an unfolding thread resolves, append a final timestamped resolution line rather than deleting or rewriting history.' },
    world: { enabled: false, tag: 'WORLD', format: 'Name | Details | Keywords', instruction: 'World Progression reports tracking location-scale conditions and wider currents. Name must be the time period (e.g. "Day 1", "Week 1 (Days 1-7)").' },
};
