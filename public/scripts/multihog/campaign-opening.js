import { DEFAULT_ADVENTURE_OPENING_INSTRUCTION_PROMPT, expandPromptTemplate } from './gameplay-prompts.js';
import { existingCharacter } from '../extensions/multihog/src/state/player-identity.js';
import { stripDungeonMapSection } from '../extensions/multihog/dungeon-reality.js';

const MAX_OPENING_INSTRUCTION_BYTES = 24 * 1024;
const encoder = new TextEncoder();

/** Build bounded one-time narrator instruction for Stage 8 Opening Narration. */
export function buildWizardOpeningInstruction({
    scenario = null,
    characterName = '',
    characterMemo = '',
    playerBio = '',
    openingLoreEntries = [],
    openingInstructions = '',
    connectToWorld = false,
    economyAnchor = '',
    openingDirectionsTemplate,
    economyPricingRule,
} = {}) {
    const directions = expandPromptTemplate(
        openingDirectionsTemplate ?? DEFAULT_ADVENTURE_OPENING_INSTRUCTION_PROMPT,
        { connectToWorld: Boolean(connectToWorld) },
    ).trim();

    const sections = [
        'Begin the adventure by writing the opening scene directly in natural, immersive narration.',
        ...(directions ? [`NARRATOR DIRECTION:\n${directions}`] : []),
    ];

    if (scenario?.scenario) {
        sections.push(`OPENING SCENARIO${scenario.title ? ` — ${scenario.title}` : ''}:\n${String(scenario.scenario).trim()}`);
    }

    const charLines = [];
    if (characterName) charLines.push(`Name: ${characterName}`);
    if (playerBio) charLines.push(`Player Card:\n${String(playerBio).trim().slice(0, 2800)}`);
    else if (characterMemo) charLines.push(`Character Sheet:\n${String(characterMemo).trim().slice(0, 2800)}`);
    if (charLines.length) {
        sections.push(`PLAYER CHARACTER:\n${charLines.join('\n\n')}`);
    }

    if (Array.isArray(openingLoreEntries) && openingLoreEntries.length) {
        const loreBlocks = openingLoreEntries.slice(0, 10).map(entry => {
            const label = entry.category === 'LOC' ? (entry.path || entry.label) : entry.label;
            const body = String(entry.body || entry.renderedCore || entry.content || '').trim().slice(0, 900);
            return `• [${entry.id}] (${entry.category}) ${label}\n${body}`;
        });
        sections.push(`OPENING LORE (narrator reference):\n${loreBlocks.join('\n\n')}`);
    }

    const extra = String(openingInstructions || '').trim();
    if (extra) {
        sections.push(`USER OPENING INSTRUCTIONS:\n${extra.slice(0, 3000)}`);
    }

    const cleanEconomyAnchor = String(economyAnchor || '').trim();
    if (cleanEconomyAnchor) {
        const rule = economyPricingRule === undefined
            ? 'Override generic RPG/D&D prices with these benchmarks for all item worths, bribes, wages, and payouts.'
            : String(economyPricingRule || '').trim();
        sections.push(`ECONOMY ANCHOR (AUTHORITATIVE PRICING):\n${cleanEconomyAnchor.slice(0, 1600)}${rule ? `\n${rule}` : ''}`);
    }

    let result = sections.join('\n\n');
    while (encoder.encode(result).length > MAX_OPENING_INSTRUCTION_BYTES && result.length > 256) {
        result = result.slice(0, Math.floor(result.length * 0.9));
    }
    return result;
}

// Include new lore even before the first turn has activated any keywords.
export function openingEntries(entries) {
    return entries.filter(entry => !entry.isSkeleton && !entry.isReferenceOnly && entry.category !== 'PC').slice(-10);
}

export function campaignOpeningInstruction({ tracker, config, entries, instructions, scenario, openingDirectionsTemplate }) {
    const character = existingCharacter(tracker);
    if (!character) throw Object.assign(new Error('Create a character before generating the opening scene.'), { code: 'CHARACTER_REQUIRED' });
    return buildWizardOpeningInstruction({
        characterName: character.charName, characterMemo: character.memo, playerBio: character.bio,
        connectToWorld: true, economyAnchor: config.economyAnchor, openingInstructions: instructions,
        scenario, openingDirectionsTemplate, openingLoreEntries: entries.map(entry => ({
            ...entry, body: stripDungeonMapSection(entry.body || entry.content || ''),
        })),
    });
}
