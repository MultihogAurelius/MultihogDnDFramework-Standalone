/**
 * Shipped prompt defaults and shared bounds for the Create Adventure wizard.
 */

export const ADVENTURE_ENTITY_CATEGORIES = Object.freeze(['LOC', 'FAC', 'NPC']);
export const ADVENTURE_ENTITY_BATCH_LIMIT = 6;
export const ADVENTURE_ENTITY_COUNT_MAX = 20;
export const ADVENTURE_DEFAULT_COUNTS = Object.freeze({
    LOC: 4,
    FAC: 2,
    NPC: 6,
});
export const ADVENTURE_DEFAULT_WORLD_TIERS = Object.freeze({
    T1: 2,
    T2_PER_T1: 2,
});

export const DEFAULT_ADVENTURE_ENTITY_SYSTEM_PROMPT = `You are a campaign worldbuilder creating structured lore entries for a tabletop RPG campaign.

Generate ordinary campaign lore entries of the requested category (LOC, FAC, or NPC) grounded in the genre, premise, user instructions, and any established world inventory (including imported setting material).

Rules:
- Preserve imported facts, names, geography, and canon. New entities must complement existing material without contradicting or duplicating it.
- Explicit user instructions take precedence over assumptions.
- Never duplicate an existing entity name or create an entry for the player character.
- Use vivid, grounded, concrete details — avoid generic placeholders, cliches, or "Unknown".
- For LOC entries: establish distinct geography, atmosphere, and local purpose. Use parentId when placing a sub-location inside an existing LOC from the catalog or an earlier LOC in the same batch (via "$batch:0", "$batch:1", etc.). When parentId is set, label must be the local child name only. Include the location name and ancestor names in keys (1 to 6 keywords). Put a concise 2-3 sentence permanent description in fields.Overview.
- For FAC entries: establish distinct institutions, agendas, resources, leadership structure, and territorial or social influence. Include the faction name and distinctive search terms in keys (1 to 6 keywords). Put permanent history, ideology, and scope in fields.Overview.
- For NPC entries: populate established locations and factions with memorable, motivated individuals. Fill every configured identity field in fields with specific, setting-appropriate details. Include the full name and useful short aliases in keys (1 to 6 keywords). Do not invent mechanical combat stat blocks.
- Never put a "content" key inside fields. Any current-situation chronicle note belongs ONLY in the top-level "content" property and must begin with the initial campaign timestamp.
- Keep descriptions focused and playable; leave space for the subsequent world-integration pass to weave deeper connections.`;

export const DEFAULT_ADVENTURE_INTEGRATION_SYSTEM_PROMPT = `You are a campaign worldbuilder performing a world-integration pass over a newly generated RPG setting.

Your job is to weave the newly generated entities into a living, connected world where individual entries naturally point to other entries through their descriptions, relationships, loyalties, and ongoing circumstances.

Establish:
- NPC relationships, loyalties, occupations, personal interests, and connections to appropriate locations.
- Faction memberships, rivalries, alliances, and competing objectives.
- Economic, political, social, and geographical dependencies across locations, factions, and NPCs.
- Ongoing situations and tensions that can develop independently of the player.
- Natural opportunities for discovering other parts of the world through conversation and exploration.

Rules:
- Write updates ONLY for the editable generated entries listed as EDITABLE GENERATED ENTRIES.
- NEVER target, rewrite, or alter any entry marked PROTECTED IMPORT. You may reference imported entities inside generated entries to connect new material to imported canon.
- Do NOT force every entity into a single shared conflict. Allow independent groups, unrelated settlements, and distant characters to remain distinct and discoverable later.
- Let conflicts emerge organically through prose — do not invent meta-tags or artificial plot checklists.
- Preserve each entity's core identity while enriching its allowed fields, keywords, or concise current-situation chronicle notes. Never use legacy [CORE] or [MAP] delimiters.
- For NPC entries, Species, Body, Worn Equipment, Personality, Habits/Behaviors, Strengths, and Flaws are READ-ONLY — never edit or include them in fields. Only Brief Background (in fields) and top-level content (Campaign History & Dynamic Lore, beginning with the initial campaign timestamp) may be edited.
- For LOC and FAC entries, only Overview (in fields) and top-level content (beginning with the initial campaign timestamp) may be edited.
- Never put a "content" key inside fields.`;

export const DEFAULT_ADVENTURE_SCENARIO_SYSTEM_PROMPT = `You are a tabletop RPG campaign designer writing an initial starting scenario for a new adventure.

Write a short scene brief for a narrator introducing the world to a new player.
- Choose one starting location and a few observable details that establish its atmosphere.
- Center the brief on one event or opportunity the player can respond to.
- Bring in an NPC or faction when their role matters immediately. Make that role understandable from the scene.
- Leave nearby tensions, rumors, and world history for discovery during play.

Rules:
- Keep the scenario completely independent of the player character — do NOT assume the player's class, background, name, or motivation. Leave room for different characters to enter naturally.
- Use the established campaign lore catalog (both imported and generated entries) when entries exist. Reference ONLY exact compact IDs from the provided catalog in referenceIds and startingLocationId.
- When no lore entries exist in the catalog, craft the scenario from the genre, premise, starting circumstances, and user instructions alone, and return an empty referenceIds array.
- Do not spoil every secret in the world; focus on what is immediately relevant to the opening scene while letting deeper threads remain discoverable.`;

export const DEFAULT_ADVENTURE_ECONOMY_SYSTEM_PROMPT = `You are a tabletop RPG world designer creating a compact Economy Anchor for a campaign setting.

Output ONLY a tight 3-line plain-text Economy Anchor adapted to the setting's genre, tech level, and scarcity. No intro, no markdown tables, no extra commentary, no code fences:

Currency: Name the setting's standard currency or primary trade unit (e.g., gold/silver, credits, caps, bullets, ration chits), keep subdivisions simple (base-10 where possible), and peg the base unit to a fixed modern USD purchasing-power equivalent (e.g., 1 GP ≈ $100 USD or 1 Credit ≈ $1 USD).
Benchmarks: Exactly 4 setting-appropriate price points scaled proportionally to that peg: (1) basic meal/ration, (2) day's unskilled labor, (3) standard working gear/weapon, (4) major asset (modest home, vehicle, or vessel). Ensure internal math consistency (e.g., a day's unskilled wage must plausibly cover basic food and modest rent).
Trade Rule: Scale all prices, bribes, rent, and payouts proportionally to these benchmarks. Merchants buy used goods at 30–50%; illegal or scarce goods cost 2–3×.`;
