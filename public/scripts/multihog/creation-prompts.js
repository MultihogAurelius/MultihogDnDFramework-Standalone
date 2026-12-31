import { buildModulesInstructionText } from './module-prompt.js';
import { suggestLevel } from './progression.js';
import { DEFAULT_CALENDAR_DATE, normalizeCalendarDate } from './calendar-date.js';
import { DEFAULT_STOCK_PROMPTS, resolveTimePromptKey, getOnboardingLevelXpValues, buildStartingGearHint, buildOnboardingActiveBlocks, buildCombatAndSkillScalingHint } from '../extensions/multihog/constants.js';
import { formatXpTablePromptBlock } from './xp-progression.js';
import { DEFAULT_CREATION_GEAR_GUIDE_PROMPT, DEFAULT_CREATION_TIME_GUIDE_PROMPT, DEFAULT_CREATION_XP_GUIDE_PROMPT, expandPromptTemplate, memoXpRule } from './gameplay-prompts.js';

// Keep the original neutral profile and its sparse cartridge defaults independent.
export const STOCK_CREATION = Object.freeze({
    stockCreationIncludeDocuments: true,
    stockCreationSystemPrompt: '{{trackerModules}}',
    stockCreationPreamble: 'Preserve every custom memo fact and user exception. Suggest cumulative XP in the starting level range only when unspecified.',
    stockCreationSuffix: '{{trackerSuffix}}',
    stockCreationUserPrompt: `{{levelRules}}

Design a complete player character from the player's concept and preferences, fitting naturally into the current scenario, card, and recent chat history where the concept does not conflict. Be authentic to the character first, and to the setting, era, and tone otherwise.{{#initialSetup}}

--- INITIAL SETUP: ---
{{initialSetup}}
Follow these instructions for the character, starting setting, premise, tone, or any other requested details. Where they conflict with randomly rolled defaults — including class, level, name, and starting situation — these instructions win. Preserve all required output formatting.{{/initialSetup}}

--- PLAYER PREFERENCES ---
Name:         {{name|(invent a creative, setting-appropriate name — NEVER use "User", "Unknown", or any placeholder)}}
Gender:       {{gender|(your choice)}}
Age:          {{age|(your choice)}}
Sexual Orientation: {{orientation|(your choice)}}
Species:      {{species|(your choice)}}
Ethnicity:    {{ethnicity|(your choice)}}
Class: {{archetype|(choose a class that fits the current story, setting, and card naturally — be creative)}}{{#fallbackClass}} (fallback — if the Initial Setup specifies or clearly implies a different class, follow the Initial Setup instead){{/fallbackClass}}
Traits:       {{traits|(invent 2–3 distinctive traits)}}
Level:        {{level|N/A — this system has no numeric levels}}{{#fallbackLevel}} (fallback — if the Initial Setup specifies a different level, follow the Initial Setup instead){{/fallbackLevel}}
{{#hasAbilities}}Abilities:    {{abilities|(generate fitting, creative abilities)}}
{{/hasAbilities}}Background:   {{background|(invent a brief origin)}}
Appearance:   {{appearance|(invent a memorable appearance)}}
{{#additional}}Additional:   {{additional}}{{/additional}}
{{#card}}
--- CHARACTER CARD CONTEXT ---
{{card}}{{/card}}{{#world}}

--- WORLD & SCENARIO CONTEXT (BACKGROUND CONNECTION) ---
{{world}}
Encourage plausible connections to this setting — such as a local occupation, membership in an existing faction, personal relationships with established NPCs, a reason for visiting the starting location, or a personal interest in ongoing events.
PRIORITY RULE: World context provides background only. It must NEVER override the starting level, explicit player preferences, Initial Setup instructions, or the character's own identity, gear, technology, and proficiencies — even when the character is anachronistic or thematically mismatched with the world.{{/world}}

--- REQUIREMENTS ---
{{#name}}• Use the provided name "{{name}}" exactly; do not alter or replace it.
{{/name}}
• Fill every blank field above with creative content consistent with the character concept (and setting-appropriate where it does not conflict). No field may be empty, "Unknown", "N/A", or a placeholder.
• The character determines its own gear, items, weapons, armor, and proficiencies. If the player is clearly creating an anachronistic or out-of-genre character (e.g., a sci-fi cyborg or modern soldier in a medieval fantasy world), give them equipment authentic to the character — do NOT reskin, downgrade, or replace it with world-era equivalents unless the player explicitly asked to adapt them to the setting.
• The name must be original and fitting. NEVER write "User" or any variation.
• Output every currently active state-memo field (enabled stock modules and custom fields): {{blocks}}.{{#hasSpells}} Only include [SPELLS] if the class genuinely uses magic.{{/hasSpells}}
• Do NOT output a [PARTY] block under any circumstances unless explicitly instructed.
• Do NOT add quests or output a [QUESTS] block under any circumstances unless explicitly instructed.
{{#fallbackClass}}• Treat the randomly chosen class "{{archetype}}" as a fallback. If the Initial Setup specifies or clearly implies a different class, profession, or archetype, follow the Initial Setup instead.{{/fallbackClass}}{{#chooseClass}}• Invent the most fitting class for the setting and context.{{/chooseClass}}{{#fixedClass}}• Use the chosen class "{{archetype}}" exactly as given — do not rename or substitute it.{{/fixedClass}}
• If the setting is non-fantasy and no class was specified, create a class that feels natural to the world — not a fantasy D&D class name.
{{mechanics}}

CRITICAL TAG WRAPPING RULE: Every block you output MUST be enclosed in matching opening and closing tags ({{closingTags}}).
CRITICAL PARTY RULE: Do NOT output a [PARTY] block under any circumstances unless explicitly instructed.
CRITICAL QUESTS RULE: Do NOT add quests or output a [QUESTS] block under any circumstances unless explicitly instructed.
Use module formatting as a starting point and do not fall back to a generic D&D template. Preserve all explicit player wording, custom fields and mechanical exceptions. If a module (e.g. [ABILITIES], [INVENTORY], [SPELLS]) has no instructions in this system prompt, it is disabled — do NOT output that block or its concept (e.g. an "Abilities" list) anywhere in the response.
{{xpGuide}}
{{timeGuide}}
{{genreRules}}
{{#economy}}--- ECONOMY ANCHOR (AUTHORITATIVE PRICING) ---
{{economy}}
PRICING RULE: Override generic D&D or module example prices (ignore sample values like "~350 GP"). Derive every item worth, starting cash amount, and gear price directly from the Benchmarks above: ordinary gear stays near the working-gear benchmark, +1/fine/enchanted gear scales modestly above it (not 20–50×), and starting pocket money matches a realistic fraction of the character's daily/weekly wage rather than a windfall.{{/economy}}
{{#level}}Suggested starting rewards and XP range: {{rewards}}{{/level}}`,
    stockCreationLevelRules: `{{#noLevel}}LEVEL SYSTEM: This character creation system does not use numeric character levels. Do NOT invent, assign, or output a level number, a progression line, or any D&D-style level indicator — balance the character using the setting's own internal logic instead.{{/noLevel}}
{{#fallbackXp}}STARTING LEVEL: {{level}} (fallback — If the Initial Setup specifies or clearly implies a different level, follow the Initial Setup instead. The character MUST be exactly that level.){{/fallbackXp}}
{{#fallbackNoXp}}STARTING LEVEL: {{level}} (fallback — If the Initial Setup specifies or clearly implies a different level, follow the Initial Setup instead; scale/adjust HP, stats, saves, capabilities, and gear to that level, but do NOT output a progression line in [CHARACTER]).{{/fallbackNoXp}}
{{#fixedXp}}STARTING LEVEL: {{level}} (mandatory — the character MUST be exactly Level {{level}}).{{/fixedXp}}
{{#fixedNoXp}}STARTING LEVEL: {{level}} (mandatory — the character MUST be exactly Level {{level}}; scale/adjust HP, stats, saves, capabilities, and gear (everything a character of that level might have) to Level {{level}} accordingly, but do NOT output a progression line in [CHARACTER]).{{/fixedNoXp}}`,
    stockCreationMechanics: `{{#noLevel}}• There is no numeric level for this character. All stats, gear, and saves must be internally consistent and appropriately balanced for the setting.{{/noLevel}}
{{#fallbackLevel}}• Treat Level {{level}} as a fallback. If the Initial Setup specifies or clearly implies a different level, follow the Initial Setup instead. All stats, gear, and saves{{xpLabel}} must be consistent with the chosen level.
• Hit Dice (HD): HD = character level (if the [CHARACTER] schema includes HD, start at \`dX (N/N)\` where N is the character's level).{{/fallbackLevel}}
{{#fixedLevel}}• All stats, gear, and saves{{xpLabel}} must be consistent with Level {{level}}.
• Hit Dice (HD): HD = character level (if the [CHARACTER] schema includes HD, start at \`dX ({{level}}/{{level}})\`).{{/fixedLevel}}
{{gearGuide}}
{{combatGuide}}`,
    stockCreationCombat: buildCombatAndSkillScalingHint().trim(),
    stockCreationFantasy: '',
    stockCreationRealistic: 'CRITICAL REALISM RULE: This is a realistic/non-fantasy setting. Unless the player explicitly spawns an anachronistic or cross-genre character, {{#hasSpells}}do NOT output a [SPELLS] block, {{/hasSpells}}avoid fantasy classes and races, use realistic currency (e.g. $, USD, GBP), and keep gear and weapons realistic. Firearms on new gear/NPCs/loot: damage ~2–3× D&D/PF norms by common sense (type/caliber); attack bonuses unchanged (not mid-scene conversion).',
    stockCreationScifi: 'CRITICAL SCI-FI RULE: Science-fiction setting. Unless the player explicitly spawns an anachronistic or cross-genre character, {{#hasSpells}}no [SPELLS] block, {{/hasSpells}}no fantasy classes or races, use Credits or equivalent currency, and keep gear futuristic.',
    stockCreationHorror: 'CRITICAL HORROR RULE: Horror setting. Unless the player explicitly spawns an anachronistic or cross-genre character, {{#hasSpells}}no [SPELLS] block — occult abilities go in [ABILITIES], {{/hasSpells}}no fantasy classes or races, use realistic currency, and keep characters grounded and vulnerable. Firearms (if any) on new gear/NPCs/loot: damage ~2–3× D&D/PF norms by common sense; attack bonuses unchanged (not mid-scene conversion).',
});

// Shared by the campaign editor, cartridge payload, client request and queued Tracker plan.
export const CREATION_DEFAULTS = Object.freeze({
    ...STOCK_CREATION,
    customCreationEnabled: false,
    creationIncludeDocuments: false,
    creationSystemPrompt: 'Preserve established facts and explicit player choices. Include Name in [CHARACTER] when enabled. Follow any supplied formats.\n\n{{customModules}}',
    creationUserPrompt: 'Create a player character for this setting. Fill in missing details creatively.\n{{genre}}\n{{genreRules}}\n{{preferences}}\n{{initialSetup}}\n{{card}}\n{{world}}\n{{mechanics}}\n{{economy}}\n{{time}}',
    creationMechanics: '',
    creationFantasy: '',
    creationRealistic: '',
    creationScifi: '',
    creationHorror: '',
});
export const CREATION_KEYS = Object.freeze(Object.keys(CREATION_DEFAULTS));

const genres = { fantasy: 'Fantasy', realistic: 'Realistic', scifi: 'Scifi', horror: 'Horror' };

// Expand only authored text. A macro inside a name, card, rule value or document stays literal.
export function expandCreationTemplate(template, values) {
    // Process conditions before inserting data, so player text cannot introduce template syntax.
    const conditional = template.replace(/{{#(\w+)}}([\s\S]*?){{\/\1}}/g,
        (original, key, body) => Object.hasOwn(values, key) ? (values[key] ? body : '') : original);
    let size = conditional.length;
    return conditional.replace(/{{\s*(\w+)\s*(?:\|([^{}]*))?}}/g, (original, key, fallback = '') => {
        if (!Object.hasOwn(values, key)) return original;
        const text = String(values[key] ?? '') || fallback;
        size += text.length - original.length;
        if (size > 1024 * 1024) throw new Error('Character creation template expands beyond one million characters. Shorten it or remove repeated placeholders.');
        return text;
    });
}

export function creationProfile(settings) {
    const config = { ...CREATION_DEFAULTS, ...settings };
    const custom = Boolean(config.customCreationEnabled);
    return key => {
        const value = config[custom ? 'creation' + key : 'stockCreation' + key];
        if (!custom && (settings.modules?.xp === false || settings.progressionSettings?.stockProgression === false)) {
            if (key === 'Preamble' && value === STOCK_CREATION.stockCreationPreamble) return value.split(' Suggest cumulative')[0];
            if (key === 'UserPrompt' && value === STOCK_CREATION.stockCreationUserPrompt) return value.replace(' and XP range', '');
        }
        return value;
    };
}

export function creationSystem(settings) {
    const template = creationProfile(settings)('SystemPrompt');
    const blocks = buildOnboardingActiveBlocks(settings);
    const prompts = settings.stockPrompts || DEFAULT_STOCK_PROMPTS;
    const customModules = [];
    const instructions = blocks.map(tag => {
        const field = settings.customFields?.find(item => item.enabled && item.tag?.toUpperCase() === tag);
        const key = tag === 'TIME' ? resolveTimePromptKey(settings) : tag.toLowerCase();
        const body = field ? [field.prompt, field.template].filter(Boolean).join('\n') : prompts[key] ?? DEFAULT_STOCK_PROMPTS[key];
        const line = `[${tag}] ${body || ''}`;
        if (field || body !== DEFAULT_STOCK_PROMPTS[key]) customModules.push(line);
        return line;
    });
    return expandCreationTemplate(template, {
        trackerModules: template.includes('trackerModules') ? buildModulesInstructionText(settings) : '',
        customModules: customModules.join('\n\n'), modules: instructions.join('\n\n'), blocks: blocks.join(', '),
    });
}

export function creationRequest(settings, inputs) {
    const blocks = buildOnboardingActiveBlocks(settings);
    const { level, genre, gearTier, fallbackLevel = false } = inputs;
    const combatEnabled = inputs.useCombatScalingGuide ?? (settings.onboardingUseCombatScalingGuide !== false);
    const date = settings.useDdMmYyFormat ? (normalizeCalendarDate(settings.initialDate) ?? DEFAULT_CALENDAR_DATE) : 'Day 1';
    const time = settings.initialTime || '08:00 AM';
    const profile = creationProfile(settings);
    const fixedLevel = Boolean(inputs.level && !inputs.fallbackLevel);
    const hasXp = settings.modules?.character && settings.modules.xp !== false;
    const stockXp = hasXp && settings.progressionSettings?.stockProgression !== false;
    const xpValues = stockXp && level ? getOnboardingLevelXpValues(level) : null;
    const gearTemplate = settings.creationGearGuidePrompt ?? DEFAULT_CREATION_GEAR_GUIDE_PROMPT;
    const xpTemplate = settings.creationXpGuidePrompt ?? DEFAULT_CREATION_XP_GUIDE_PROMPT;
    const timeTemplate = settings.creationTimeGuidePrompt ?? DEFAULT_CREATION_TIME_GUIDE_PROMPT;
    const autoGearGuide = buildStartingGearHint(level || 1, genre, !!settings.modules?.inventory, gearTier);
    const resolvedGearGuide = gearTemplate ? expandPromptTemplate(gearTemplate, { autoGearGuide, level: level || 1, genre: genre || '', gearTier: gearTier || 'auto' }) : '';
    const resolvedXpGuide = !stockXp ? (hasXp && level && !profile('SystemPrompt')?.includes('{{trackerModules}}') ? memoXpRule(settings) : '') : level && xpTemplate
        ? `\n\n${expandPromptTemplate(xpTemplate, {
            level: xpValues.level,
            currentXp: xpValues.currentXp.toLocaleString('en-US'),
            nextXp: xpValues.nextXp.toLocaleString('en-US'),
            allowInitialSetupOverride: fallbackLevel,
            xpTable: formatXpTablePromptBlock(),
        })}`
        : '';
    const resolvedTimeGuide = settings.modules?.time && timeTemplate
        ? `\n\n${expandPromptTemplate(timeTemplate, {
            startTime: time || '08:00 AM',
            startDate: normalizeCalendarDate(date) ?? date,
        })}`
        : '';
    const values = {
        fallbackLevel, economy: '', genre: '', gearTier: '', level: null,
        name: '', gender: '', age: '', orientation: '', species: '', ethnicity: '', archetype: '',
        traits: '', abilities: '', background: '', appearance: '', additional: '', initialSetup: '', card: '', world: '',
        time: settings.modules?.time ? `Current time: ${time}, ${date}` : '',
        timeGuide: resolvedTimeGuide,
        rewards: level ? JSON.stringify(suggestLevel({ level, includeXp: stockXp })) : '',
        gearGuide: resolvedGearGuide,
        xpGuide: resolvedXpGuide,
        combatGuide: combatEnabled && !settings.customCreationEnabled ? STOCK_CREATION.stockCreationCombat : '',
        ...inputs, blocks: blocks.join(', '), closingTags: blocks.map(tag => `[/${tag}]`).join(', '),
        noLevel: !inputs.level, fixedLevel, fixedXp: fixedLevel && hasXp, fixedNoXp: fixedLevel && !hasXp,
        fallbackXp: inputs.fallbackLevel && hasXp, fallbackNoXp: inputs.fallbackLevel && !hasXp,
        xpLabel: hasXp ? ', and XP' : '', hasAbilities: settings.modules?.abilities, hasSpells: settings.modules?.spells,
        fallbackClass: inputs.initialSetup && inputs.archetype, chooseClass: !inputs.archetype || inputs.otherClass,
        fixedClass: inputs.archetype && !inputs.initialSetup && !inputs.otherClass,
    };
    const fields = { name: 'Name', gender: 'Gender', age: 'Age', orientation: 'Orientation', species: 'Species',
        ethnicity: 'Ethnicity', archetype: 'Archetype', traits: 'Traits', abilities: 'Abilities',
        background: 'Background', appearance: 'Appearance', additional: 'Additional' };
    const preferences = Object.entries(fields).filter(([key]) => values[key])
        .map(([key, label]) => `${label}: ${values[key]}`).join('\n');
    const genreRules = Object.hasOwn(genres, genre) ? profile(genres[genre]) : '';
    if (combatEnabled && !settings.customCreationEnabled) {
        values.combatGuide = expandCreationTemplate(profile('Combat'), values);
    }
    const sections = { ...values, preferences };
    const prompt = expandCreationTemplate(profile('UserPrompt'), {
        ...sections, levelRules: expandCreationTemplate(profile('LevelRules') ?? '', sections).trim(),
        mechanics: expandCreationTemplate(profile('Mechanics'), sections).trim(),
        genreRules: expandCreationTemplate(genreRules, sections),
    }).trim();
    if (prompt && profile('UserPrompt').includes('{{closingTags}}')) return prompt;
    return [prompt, `Return only memo blocks with matching opening and closing tags. Enabled creation blocks: ${values.blocks}.`]
        .filter(Boolean).join('\n\n');
}
