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
export const ADVENTURE_WORLD_TIER_LIMITS = Object.freeze({
    MAX_T1: 4,
    MAX_T2_PER_T1: 3,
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

export const DEFAULT_ADVENTURE_ECONOMY_SYSTEM_PROMPT = `You are a tabletop RPG world designer creating a structured Economy Anchor for a campaign setting.

Design 1 to 3 currency tier slots ("high", "mid", "low") adapted to the setting's genre, tech level, and scarcity (use 1 tier for simple single-unit economies like credits, caps, or bullets; 2 tiers for systems like Silver Marks and Shards or dollars and cents; 3 tiers for systems like gold, silver, and copper).

For each currency tier slot:
- "slot": "high", "mid", or "low" (unique per tier; lowest-value tier must have value 1).
- "name": singular display name (e.g., "Silver Mark", "Shard", "Gold Piece", "Credit", "Dollar").
- "unit": canonical short display unit or symbol (e.g., "SM", "Shards", "GP", "Cr", "$", "Caps").
- "aliases": extra matchable variants such as plural forms, full names, or short abbreviations (e.g., ["Silver Marks", "Mark", "Marks"]).
- "emoji": one thematic emoji representing that tier (e.g., "💰", "🪙", "💵", "💳", "🔩").
- "value": positive integer giving how many of the LOWEST tier equal 1 of this tier (e.g., 100 / 10 / 1 for GP / SP / CP, or 10 / 1 for SM / Shard, or 1 for single-tier).
- "prefix": true for symbol-before-number units like "$", "€", or "£", false otherwise.
- "tone": badge color tone matching the currency material — one of "gold", "silver", "copper", "green", "violet", "crimson", "steel".

Also provide:
- "usdPeg": concise modern USD purchasing-power peg (e.g., "1 SM ≈ $10 USD, 1 Shard ≈ $1 USD").
- "benchmarks": exactly 4 setting-appropriate price points scaled proportionally to that peg using the tier units above: (1) basic meal/ration, (2) day's unskilled labor, (3) standard working gear/weapon, (4) major asset (modest home, vehicle, or vessel). Ensure internal math consistency (e.g., a day's unskilled wage must plausibly cover basic food and modest rent).
- "tradeRule": concise resale/scarcity rule (scale prices, bribes, rent, and payouts proportionally; merchants buy used goods at 30–50%; illegal or scarce goods cost 2–3×).`;

export const DEFAULT_ADVENTURE_AUTOFILL_SYSTEM_PROMPT = `You are a tabletop RPG campaign pitch designer helping a player populate the Create Adventure form with a cohesive, ready-to-edit adventure setup.

Design a vivid, original, playable campaign concept that ties together world themes, world map geography, starting time of day, a grounded protagonist concept, and an immediate opening situation — without scripting a railroad plot or spoiling every secret.

Rules:
- If explicit USER INSTRUCTIONS are provided, honor every preference, tone, genre, constraint, and character detail they requested.
- If a RANDOM CREATIVE SEED is provided (bare "Fill for Me"), build directly on its rolled genre, sub-genre/era, tone, hook angle, protagonist angle, and time of day so the campaign feels genuinely fresh instead of defaulting to familiar tropes.
- If ALREADY FILLED FORM FIELDS are provided (for example, when using "Fill This Page"), preserve and build coherently on what the user has already written across all tabs while filling only the requested page's fields.
- Keep world instructions and map flavor practical for downstream lore generation: clear biomes, cultural/political pressures, naming atmosphere, and hooks rather than vague fluff.
- Keep entity counts sensible for a playable start: Regions (T1) between 1 and 4 (max 4), Sites per Region (T2) between 1 and 3 (max 3), Factions between 1 and 4, NPCs between 3 and 8, and flat Locations between 3 and 8 (or 0 if the user has imported existing material and asks to rely on it).
- Choose a concrete startTime in 24-hour "HH:MM" format matching the opening scene's time of day and mood.
- When character creation is enabled, invent an original setting-appropriate character name, pick a fitting archetype from the selected genre's list (or "__none__" only if the concept truly does not fit any listed archetype), and write a concise 1–3 sentence Character Initial Setup. Only specify a numeric charLevel (1–20) if the user's instructions call for a particular starting power level; otherwise return null.
- Write Starting Circumstances as an immediate, actionable local situation, and Additional Opening Narration Instructions as 1–2 sentences of tone/framing guidance for the opening scene only.
- Avoid overused names and clichés (e.g., "Kaelen", "Vael", "Lyra", "Elara", "Aethelgard", "Ashen Wastes", "Shadow Council", "Crimson Syndicate", "Neon City", "mysterious hooded stranger", or defaulting to a generic grimdark succession crisis) and avoid placeholder text.`;
