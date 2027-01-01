import * as spatialPrompts from './spatial-prompts.js';
import { EVOLUTION_FORUM_PROMPT } from './evolution-forum-prompt.js';
import { LORE_TIME_WRITER, LORE_TIME_READER } from './lore-time-prompts.js';
import { LOCATION_OVERVIEW_AUTONOMOUS, LOCATION_OVERVIEW_INSPECTION, LOCATION_OVERVIEW_REVIEW } from './location-overview-prompt.js';
import { buildDefaultSettings } from '../extensions/multihog/src/state/defaults.js';
import {
    buildCyoaModeBlock,
    DEFAULT_STOCK_PROMPTS,
    RT_PROMPTS,
    STATE_MEMO_INJECT_PREAMBLE,
} from '../extensions/multihog/constants.js';
import { DEFAULT_MODULES } from '../extensions/multihog/src/state/default-modules.js';
import {
    buildFacInstruction,
    buildLocInstruction,
    buildNpcInstruction,
} from '../extensions/multihog/src/state/module-instructions.js';
import {
    getDefaultPortraitCharacterSystemPrompt,
    getDefaultPortraitLocationSystemPrompt,
    getDefaultPortraitNpcSystemPrompt,
} from '../extensions/multihog/src/state/portrait-prompts.js';
import { DEFAULT_MAP_UPDATER_DIRECT_SYSTEM_PROMPT } from '../extensions/multihog/map-updater-direct-prompt.js';
import { DEFAULT_MAP_EVOLUTION_DIRECT_SYSTEM_PROMPT } from '../extensions/multihog/map-evolution-direct-prompt.js';
import { DEFAULT_MAP_ENROUTE_SYSTEM_PROMPT } from '../extensions/multihog/map-enroute-prompt.js';
import { buildWizardSystemPrompt } from './game-system-contract.js';
import { creationProfile, creationRequest, creationSystem, expandCreationTemplate } from './creation-prompts.js';
import { GAMEPLAY_PROMPT_DEFAULTS } from './gameplay-prompts.js';
import { COMPANION_ACTION_CONTRACT } from './companion-contract.js';
import { SPECTATOR_PLAYER_CONTRACT } from './spectator-pilot.js';
import { DIRECT_MODE_POV_RULE } from './prompt-snapshot.js';
import { buildManagedMainPrompt } from './managed-main.js';
import { extractTopLevelSections } from './prompt-sections.js';
import { findActiveUnlockedBaseOverride } from '../extensions/multihog/src/state/section-enabled.js';
import { unwrapManagedSectionContent } from '../extensions/multihog/src/state/sysprompt-content.js';
import { buildModulesInstructionText, buildTrackerPatchInstruction, buildTrackerXpInstruction } from './module-prompt.js';
import { ROUND_STATUS_EXPIRATION_RULE } from './tracker-status-prompts.js';
import { STATE_TRACKER_RELATIONSHIP_COMMAND_TEMPLATE } from '../extensions/multihog/src/state/relationship-prompts.js';
import { CARTRIDGE_PAYLOAD_GROUPS } from '../extensions/multihog/src/state/factory-and-diff.js';
import { componentKeys, stateAuthorityForKey } from './schema-registry.js';
import { composeWorldProgressionSystemPrompt } from '../extensions/multihog/world-progression-prompt.js';

/**
 * Shared Prompt Library registry. Pure ESM, zero DOM dependencies.
 * Every editable entry describes its authoritative field/writer — never a copy.
 */

export const PROMPT_CATEGORIES = Object.freeze([
    { id: 'narrator', label: 'Narrator & Core Play', icon: 'fa-scroll' },
    { id: 'creation', label: 'Character Creation', icon: 'fa-user-plus' },
    { id: 'progression', label: 'Progression & Combat', icon: 'fa-shield-halved' },
    { id: 'tracker', label: 'State Tracker', icon: 'fa-brain' },
    { id: 'lorebook', label: 'Lorebook Agent', icon: 'fa-route' },
    { id: 'world', label: 'Adventure & World', icon: 'fa-globe' },
    { id: 'maps', label: 'Persistent Local Maps', icon: 'fa-map' },
    { id: 'portraits', label: 'Portraits & Visuals', icon: 'fa-image' },
    { id: 'tools', label: 'Game Systems & Contracts', icon: 'fa-toolbox' },
]);

const GROUP_BY_KEY = new Map();
for (const group of CARTRIDGE_PAYLOAD_GROUPS) {
    for (const key of group.keys) {
        if (!GROUP_BY_KEY.has(key)) GROUP_BY_KEY.set(key, group.id);
    }
}

export function cartridgeGroupForKey(key) {
    return GROUP_BY_KEY.get(key) || null;
}

export function cartridgeGroupLabel(groupId) {
    if (!groupId) return 'Not exported';
    return CARTRIDGE_PAYLOAD_GROUPS.find(g => g.id === groupId)?.label || groupId;
}

const normalizeLineEndings = value => String(value ?? '').replace(/\r\n?/g, '\n');

let cachedDefaults;
function getDefaults() {
    cachedDefaults ||= buildDefaultSettings();
    return cachedDefaults;
}

function defaultFieldValue(key) {
    const defaults = getDefaults();
    if (key === 'npcRelationshipStateTrackerPrompt') {
        return STATE_TRACKER_RELATIONSHIP_COMMAND_TEMPLATE.trim();
    }
    if (key === 'gameSystemWizardSystemPrompt') return buildWizardSystemPrompt();
    if (key === 'portraitNpcSystemPrompt') return getDefaultPortraitNpcSystemPrompt();
    if (key === 'portraitCharacterSystemPrompt') return getDefaultPortraitCharacterSystemPrompt();
    if (key === 'portraitLocationSystemPrompt') return getDefaultPortraitLocationSystemPrompt();
    if (Object.hasOwn(GAMEPLAY_PROMPT_DEFAULTS, key)) return GAMEPLAY_PROMPT_DEFAULTS[key];
    return String(defaults[key] ?? '');
}

function makeFieldEntry({
    id,
    name,
    category,
    subcategory,
    purpose,
    whenSent,
    key,
    emptyMeansDefault = false,
    dependencies = 'Always active when its feature is enabled.',
    placeholders = [],
    originalLocation,
    preview,
    cartridgeGroup = cartridgeGroupForKey(key),
    cartridgeNote = '',
}) {
    const component = stateAuthorityForKey(key);
    const scope = component === 'global-config' ? 'global' : 'campaign';
    return {
        id,
        name,
        category,
        subcategory,
        purpose,
        whenSent,
        access: 'editable',
        readonlyReason: '',
        authority: {
            kind: 'field',
            scope,
            component,
            key,
            emptyMeansDefault,
        },
        cartridgeGroup,
        cartridgeNote,
        dependencies,
        placeholders,
        originalLocation: originalLocation || { tabId: 'customization', label: 'Prompt Library', selector: '' },
        getDefault: () => defaultFieldValue(key),
        getValue: state => {
            const raw = state?.[key];
            if (emptyMeansDefault && !String(raw || '').trim()) return defaultFieldValue(key);
            return String(raw ?? defaultFieldValue(key));
        },
        isModified: state => {
            const raw = state?.[key];
            if (emptyMeansDefault) {
                const clean = normalizeLineEndings(raw).trim();
                return clean !== '' && clean !== normalizeLineEndings(defaultFieldValue(key)).trim();
            }
            if (raw === undefined) return false;
            return normalizeLineEndings(raw) !== normalizeLineEndings(defaultFieldValue(key));
        },
        ...(preview ? { preview } : {}),
    };
}

function makeReadonlyEntry({
    id,
    name,
    category,
    subcategory,
    purpose,
    whenSent,
    readonlyReason,
    getText,
    dependencies = 'Active when the corresponding feature/tool is enabled.',
    placeholders = [],
    originalLocation = { tabId: 'customization', label: 'Fixed technical contract (read-only)', selector: '' },
}) {
    return {
        id,
        name,
        category,
        subcategory,
        purpose,
        whenSent,
        access: 'readonly',
        readonlyReason,
        authority: { kind: 'readonly', scope: 'fixed', component: null, key: id },
        cartridgeGroup: null,
        cartridgeNote: 'Fixed technical contract enforced by code; not stored in cartridges.',
        dependencies,
        placeholders,
        originalLocation,
        getDefault: getText,
        getValue: getText,
        isModified: () => false,
    };
}

const CREATION_PLACEHOLDERS = [
    { token: '{{name}}', description: 'Character name (falls back to invention prompt when blank).' },
    { token: '{{archetype}}', description: 'Chosen or rolled class/archetype.' },
    { token: '{{level}}', description: 'Starting numeric level, or empty when levelless.' },
    { token: '{{species}}', description: 'Character species/ancestry.' },
    { token: '{{traits}}', description: 'Character traits.' },
    { token: '{{background}}', description: 'Character origin/background.' },
    { token: '{{appearance}}', description: 'Physical appearance.' },
    { token: '{{initialSetup}}', description: 'One-time Instant Action / setup instructions.' },
    { token: '{{blocks}}', description: 'Enabled creation memo block tags (e.g. CHARACTER, INVENTORY).' },
    { token: '{{closingTags}}', description: 'Matching closing tags for enabled blocks.' },
    { token: '{{levelRules}}', description: 'Expanded starting-level rule template.' },
    { token: '{{mechanics}}', description: 'Expanded mechanics rule template.' },
    { token: '{{genreRules}}', description: 'Expanded active genre rule template.' },
    { token: '{{xpGuide}}', description: 'Expanded onboarding XP guidance.' },
    { token: '{{timeGuide}}', description: 'Expanded onboarding starting-time block.' },
    { token: '{{gearGuide}}', description: 'Expanded starting-gear guidance.' },
    { token: '{{combatGuide}}', description: 'Expanded combat & skill scaling guide.' },
    { token: '{{economy}}', description: 'Campaign Economy Anchor text, if set.' },
    { token: '{{world}}', description: 'World/scenario background context.' },
    { token: '{{card}}', description: 'Character card context.' },
];

const STOCK_MODULE_LABELS = {
    character: { name: 'Module: [CHARACTER]', tag: 'CHARACTER', desc: 'Player character sheet schema and rules.' },
    party: { name: 'Module: [PARTY]', tag: 'PARTY', desc: 'Active companion roster schema and rules.' },
    'benched party': { name: 'Module: [BENCHED PARTY]', tag: 'BENCHED PARTY', desc: 'Benched companion tracking format.' },
    combat: { name: 'Module: [COMBAT]', tag: 'COMBAT', desc: 'Active combat encounter, initiative, and enemy stat blocks.' },
    inventory: { name: 'Module: [INVENTORY]', tag: 'INVENTORY', desc: 'Gear, items, currency, and encumbrance/worth tracking.' },
    abilities: { name: 'Module: [ABILITIES]', tag: 'ABILITIES', desc: 'Class features, racial traits, and resource uses.' },
    spells: { name: 'Module: [SPELLS]', tag: 'SPELLS', desc: 'Spell lists and slot counters.' },
    time: { name: 'Module: [TIME] (Day N, 12h)', tag: 'TIME', desc: 'Time/rest tracker format (relative days, 12-hour clock).' },
    time_24h: { name: 'Module: [TIME] (Day N, 24h)', tag: 'TIME', desc: 'Time/rest tracker format (relative days, 24-hour clock).' },
    time_ddmmyy: { name: 'Module: [TIME] (Calendar, 12h)', tag: 'TIME', desc: 'Time/rest tracker format (calendar dates, 12-hour clock).' },
    time_ddmmyy_24h: { name: 'Module: [TIME] (Calendar, 24h)', tag: 'TIME', desc: 'Time/rest tracker format (calendar dates, 24-hour clock).' },
    quests: { name: 'Module: [QUESTS]', tag: 'QUESTS', desc: 'Active and completed quests, deadlines, and mood tracking.' },
};

const LORE_MODULE_LABELS = {
    npc: 'Lore Category: NPC',
    loc: 'Lore Category: Location (LOC)',
    fac: 'Lore Category: Faction (FAC)',
    quest: 'Lore Category: Quest (QUEST)',
    lore: 'Lore Category: World Info (WI)',
    event: 'Lore Category: Events & Threads (EVENT)',
    world: 'Lore Category: World Reports (WORLD)',
};

const STOCK_CREATION_LABELS = {
    stockCreationSystemPrompt: ['D&D Creation: System Prompt', 'System prompt sent to the State Tracker during character creation.', [{ token: '{{trackerModules}}', description: 'All enabled tracker module instructions.' }, { token: '{{modules}}', description: 'Enabled creation blocks.' }, { token: '{{customModules}}', description: 'Only custom/modified modules.' }]],
    stockCreationUserPrompt: ['D&D Creation: User Request', 'Main user prompt assembling player preferences, requirements, and context.', CREATION_PLACEHOLDERS],
    stockCreationLevelRules: ['D&D Creation: Level Rules', 'Injected as {{levelRules}} into the creation request.', [{ token: '{{level}}', description: 'Starting level.' }, { token: '{{#noLevel}}', description: 'Active when levelless.' }, { token: '{{#fixedXp}}', description: 'Fixed level with XP enabled.' }, { token: '{{#fallbackXp}}', description: 'Fallback level with XP enabled.' }]],
    stockCreationMechanics: ['D&D Creation: Mechanics', 'Injected as {{mechanics}} into the creation request.', [{ token: '{{level}}', description: 'Starting level.' }, { token: '{{gearGuide}}', description: 'Starting gear guidance.' }, { token: '{{combatGuide}}', description: 'Combat scaling guide.' }, { token: '{{xpLabel}}', description: '", and XP" when XP is enabled.' }]],
    stockCreationCombat: ['D&D Creation: Combat & Skill Scaling', 'Injected as {{combatGuide}} when the combat scaling toggle is enabled.', []],
    stockCreationFantasy: ['D&D Creation: Fantasy Genre Rules', 'Injected as {{genreRules}} when genre is Fantasy.', [{ token: '{{#hasSpells}}', description: 'True when [SPELLS] module is enabled.' }]],
    stockCreationRealistic: ['D&D Creation: Realistic Genre Rules', 'Injected as {{genreRules}} when genre is Modern/Realistic.', [{ token: '{{#hasSpells}}', description: 'True when [SPELLS] module is enabled.' }]],
    stockCreationScifi: ['D&D Creation: Sci-Fi Genre Rules', 'Injected as {{genreRules}} when genre is Sci-Fi.', [{ token: '{{#hasSpells}}', description: 'True when [SPELLS] module is enabled.' }]],
    stockCreationHorror: ['D&D Creation: Horror Genre Rules', 'Injected as {{genreRules}} when genre is Horror.', [{ token: '{{#hasSpells}}', description: 'True when [SPELLS] module is enabled.' }]],
    stockCreationPreamble: ['D&D Creation: Preamble', 'Placed before campaign context in the manual character-setup plan.', []],
    stockCreationSuffix: ['D&D Creation: Suffix', 'Appended after the character-setup request.', [{ token: '{{trackerSuffix}}', description: 'State Tracker userPromptSuffix.' }]],
};

const CUSTOM_CREATION_LABELS = {
    creationSystemPrompt: ['Custom Creation: System Prompt', 'System prompt used when Custom Creation templates are enabled.', [{ token: '{{customModules}}', description: 'Custom/edited modules.' }, { token: '{{trackerModules}}', description: 'All tracker module instructions.' }, { token: '{{blocks}}', description: 'Enabled block tags.' }]],
    creationUserPrompt: ['Custom Creation: User Request', 'User prompt used when Custom Creation templates are enabled.', CREATION_PLACEHOLDERS],
    creationMechanics: ['Custom Creation: Mechanics', 'Injected as {{mechanics}} in custom creation mode.', [{ token: '{{level}}', description: 'Starting level.' }, { token: '{{gearGuide}}', description: 'Gear guidance.' }]],
    creationFantasy: ['Custom Creation: Fantasy Rules', 'Injected as {{genreRules}} for Fantasy in custom mode.', []],
    creationRealistic: ['Custom Creation: Realistic Rules', 'Injected as {{genreRules}} for Modern/Realistic in custom mode.', []],
    creationScifi: ['Custom Creation: Sci-Fi Rules', 'Injected as {{genreRules}} for Sci-Fi in custom mode.', []],
    creationHorror: ['Custom Creation: Horror Rules', 'Injected as {{genreRules}} for Horror in custom mode.', []],
};

function buildCreationPreview(state) {
    const sample = {
        ...state,
        modules: { character: true, inventory: true, abilities: true, spells: true, time: true, xp: true, ...(state?.modules || {}) },
    };
    const profile = creationProfile(sample);
    const request = creationRequest(sample, { name: 'Aster', genre: sample.onboardingGenre || 'fantasy', level: 3, gearTier: 'auto' });
    const text = ['=== SYSTEM ===', creationSystem(sample), '', '=== USER ===', profile('Preamble'), request,
        expandCreationTemplate(profile('Suffix') ?? '', { trackerSuffix: sample.userPromptSuffix || '## OUTPUT ONLY CHANGED SECTIONS:' })]
        .filter(Boolean).join('\n\n');
    return { text, usesSampleData: true, sampleNote: 'Uses sample character "Aster", Level 3, and active genre settings.' };
}

function buildStaticEntries() {
    const rawMain = RT_PROMPTS['sysprompt.txt'] || '';
    const baseSections = extractTopLevelSections(rawMain);
    const entries = [];

    // 1. Narrator base sections (unlocked into customSyspromptLibrary via Control Room)
    for (const section of baseSections) {
        if (section.tag === 'CYOA_mode' || section.tag === 'level_up_protocol') continue;
        const defaultInner = unwrapManagedSectionContent(section.tag, section.content);
        entries.push({
            id: `narrator.section.${section.tag}`,
            name: `Narrator: <${section.tag}>`,
            category: 'narrator',
            subcategory: 'Main System Prompt Sections',
            purpose: `Controls the <${section.tag}> section of the Narrator system prompt. Editing automatically unlocks this section as a campaign override via the System Prompt Control Room.`,
            whenSent: 'Every Narrator generation when managed main prompt mode is active and this section is enabled.',
            access: 'editable',
            readonlyReason: '',
            authority: {
                kind: 'narrator-base-section',
                scope: 'campaign',
                component: 'global-config',
                key: section.tag,
            },
            cartridgeGroup: 'stateTracker',
            cartridgeNote: 'Unlocked overrides are stored in customSyspromptLibrary (State Tracker & Narrator Rules group).',
            dependencies: `Active unless <${section.tag}> is disabled or custom freeform sysprompt mode is on.`,
            placeholders: [{ token: '{{user}}', description: 'Active player character name.' }],
            originalLocation: { tabId: 'customization', label: 'Customization → System Prompt Control Room', selector: '#rpg_tracker_btn_control_room', action: 'control-room' },
            getDefault: () => defaultInner,
            getValue: state => {
                const override = findActiveUnlockedBaseOverride(state?.customSyspromptLibrary || [], section.tag);
                return override ? unwrapManagedSectionContent(section.tag, override.content) : defaultInner;
            },
            isModified: state => {
                const override = findActiveUnlockedBaseOverride(state?.customSyspromptLibrary || [], section.tag);
                if (!override) return false;
                return normalizeLineEndings(unwrapManagedSectionContent(section.tag, override.content)).trim()
                    !== normalizeLineEndings(defaultInner).trim();
            },
            preview: state => ({
                text: buildManagedMainPrompt(rawMain, state || {}),
                usesSampleData: false,
                sampleNote: 'Shows the full assembled managed Narrator system prompt using your current settings.',
            }),
        });
    }

    // 2. Narrator gameplay rules & economy
    entries.push(
        makeFieldEntry({
            id: 'narrator.dcScale',
            name: 'Narrator: DC Scale Guidance',
            category: 'narrator',
            subcategory: 'Dynamic Narrator Rules',
            purpose: 'Defines the difficulty target scale (Trivial..Near-impossible) embedded inside <rng_system>.',
            whenSent: 'Every Narrator turn using default dice tool or RNG queue modes.',
            key: 'narratorDcScalePrompt',
            dependencies: 'Used unless custom RNG profile or an unlocked <rng_system> override replaces it.',
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Narrator Configuration', selector: '#rpg_narrator_config_block' },
        }),
        makeFieldEntry({
            id: 'narrator.narrativeRules',
            name: 'Narrator: Narrative & Pacing Rules',
            category: 'narrator',
            subcategory: 'Dynamic Narrator Rules',
            purpose: 'Core NPC autonomy, time passage, and voice rules assembled into <narrative>.',
            whenSent: 'Every Narrator turn unless <narrative> is unlocked in Control Room.',
            key: 'narratorNarrativeRulesPrompt',
            placeholders: [{ token: '{{user}}', description: 'Active player character name.' }, { token: '{{#voiceLine}}', description: 'Included for Normal and Shorter Outputs pacing modes.' }],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Narrator Configuration', selector: '#rpg_narrator_config_block' },
        }),
        makeFieldEntry({
            id: 'narrator.relationshipTracking',
            name: 'Narrator: Relationship Tracking Block',
            category: 'narrator',
            subcategory: 'Dynamic Narrator Rules',
            purpose: 'Instructions for emitting inline Friendship/Affection delta annotations.',
            whenSent: 'Every Narrator turn when Relationship Bars are enabled and <relationship_tracking> is not unlocked.',
            key: 'narratorRelationshipTrackingPrompt',
            dependencies: 'Requires npcRelationshipBars enabled.',
            placeholders: [{ token: '{{max}}', description: 'Configured maximum relationship scale value.' }, { token: '{{user}}', description: 'Active player character name.' }],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Narrator Configuration', selector: '#rpg_narrator_config_block' },
        }),
        makeFieldEntry({
            id: 'narrator.xpAwardRules',
            name: 'Narrator: XP Award Distribution Rules',
            category: 'narrator',
            subcategory: 'Dynamic Narrator Rules',
            purpose: 'Controls {{xpAwardRules}} wording for Shared, Split, Individual, and Player-only XP modes.',
            whenSent: 'Every Narrator turn when XP is enabled and <xp_system> contains {{xpAwardRules}}.',
            key: 'narratorXpAwardRulesPrompt',
            placeholders: [
                { token: '{{#shared}}', description: 'Active when distribution is Shared.' },
                { token: '{{#split}}', description: 'Active when distribution is Split.' },
                { token: '{{#individual}}', description: 'Active when distribution is Individual.' },
                { token: '{{#playerOnly}}', description: 'Active when distribution is Player-only.' },
                { token: '{{user}}', description: 'Active player character name.' },
            ],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Character Progression Settings', selector: '#rpg_narrator_config_block' },
        }),
        {
            id: 'narrator.economyAnchor',
            name: 'Economy Anchor (Campaign Benchmarks)',
            category: 'narrator',
            subcategory: 'Economy & Pricing',
            purpose: 'Authoritative currency and price benchmarks injected into Narrator, State Tracker, and Character Creation.',
            whenSent: 'When non-empty across Narrator, State Tracker, Character Creation, and Opening Narration.',
            access: 'editable',
            readonlyReason: '',
            authority: { kind: 'economy-anchor', scope: 'campaign', component: 'campaign-config', key: 'economyAnchor' },
            cartridgeGroup: cartridgeGroupForKey('economyAnchor'),
            cartridgeNote: 'Exported in State Tracker & Narrator Rules.',
            dependencies: 'Active whenever non-empty.',
            placeholders: [],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Economy Anchor', selector: '', action: 'economy-anchor' },
            getDefault: () => '',
            getValue: state => String(state?.economyAnchor || ''),
            isModified: state => String(state?.economyAnchor || '').trim() !== '',
        },
        makeFieldEntry({
            id: 'narrator.economyPricingRule',
            name: 'Economy Pricing Rule Wrapper',
            category: 'narrator',
            subcategory: 'Economy & Pricing',
            purpose: 'Instruction appended after the Economy Anchor telling models how to scale prices (clear or rewrite for non-D&D currencies).',
            whenSent: 'Whenever an Economy Anchor is set.',
            key: 'economyPricingRulePrompt',
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Economy Anchor', selector: '', action: 'economy-anchor' },
        }),
        {
            id: 'narrator.cyoaCustomPrompt',
            name: 'CYOA Custom Prompt',
            category: 'narrator',
            subcategory: 'CYOA Choices',
            purpose: 'Replaces the generated <CYOA_mode> instructions when custom CYOA prompt mode is enabled.',
            whenSent: 'Every Narrator turn when CYOA Mode and Use Custom Prompt are both enabled.',
            access: 'editable',
            readonlyReason: '',
            authority: { kind: 'cyoa-custom', scope: 'campaign', component: 'campaign-config', key: 'cyoaConfig.customPromptText' },
            cartridgeGroup: 'cyoa',
            cartridgeNote: 'Exported with CYOA Mode.',
            dependencies: 'Takes effect when CYOA Mode and Use Custom Prompt are enabled in CYOA Settings.',
            placeholders: [],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → CYOA Settings', selector: '', action: 'cyoa' },
            getDefault: () => '',
            getValue: state => String(state?.cyoaConfig?.customPromptText || ''),
            isModified: state => String(state?.cyoaConfig?.customPromptText || '').trim() !== '',
            preview: state => ({
                text: buildCyoaModeBlock(state?.cyoaConfig || {}),
                usesSampleData: false,
                sampleNote: 'Live output of buildCyoaModeBlock() using your current CYOA configuration.',
            }),
        },
        makeFieldEntry({
            id: 'companion.persona',
            name: 'Adventure Companion Persona',
            category: 'narrator',
            subcategory: 'Adventure Companion',
            purpose: 'Tone, personality, and conversational guidance for the in-panel Adventure Companion.',
            whenSent: 'Every Adventure Companion message. The 5-action security boundary remains fixed.',
            key: 'companionPersonaPrompt',
            originalLocation: { tabId: 'companion', label: 'Adventure Companion', selector: '' },
        }),
        makeFieldEntry({
            id: 'spectator.competitive',
            name: 'Spectator: Competitive Mode',
            category: 'narrator',
            subcategory: 'Direct',
            purpose: 'Instructions given to the AI Pilot when you choose Competitive Mode.',
            whenSent: 'Every Pilot decision in Competitive Mode. The player-only visibility contract remains fixed.',
            key: 'spectatorCompetitivePrompt',
            originalLocation: { tabId: 'spectator', label: 'Direct → Competitive Mode', selector: '#spectator-control-strip' },
        }),
        makeFieldEntry({
            id: 'spectator.roleplay',
            name: 'Spectator: Roleplay Mode',
            category: 'narrator',
            subcategory: 'Direct',
            purpose: 'Instructions given to the AI Pilot when you choose Roleplay Mode.',
            whenSent: 'Every Pilot decision in Roleplay Mode. The player-only visibility contract remains fixed.',
            key: 'spectatorRoleplayPrompt',
            originalLocation: { tabId: 'spectator', label: 'Direct → Roleplay Mode', selector: '#spectator-control-strip' },
        }),
    );

    // 3. Character Creation prompts
    for (const [key, [name, purpose, placeholders]] of Object.entries(STOCK_CREATION_LABELS)) {
        entries.push(makeFieldEntry({
            id: `creation.${key}`,
            name,
            category: 'creation',
            subcategory: 'D&D Stock Creation Profile',
            purpose,
            whenSent: 'During Character Creator / Instant Action when Custom Creation templates are disabled.',
            key,
            placeholders,
            originalLocation: { tabId: 'statetracker', label: `State Tracker → Character Creation → #rpg_${key}`, selector: `#rpg_${key}` },
            preview: buildCreationPreview,
        }));
    }
    for (const [key, [name, purpose, placeholders]] of Object.entries(CUSTOM_CREATION_LABELS)) {
        entries.push(makeFieldEntry({
            id: `creation.${key}`,
            name,
            category: 'creation',
            subcategory: 'Custom Creation Profile',
            purpose,
            whenSent: 'During Character Creator / Instant Action when Custom Creation templates are enabled.',
            key,
            placeholders,
            originalLocation: { tabId: 'statetracker', label: `State Tracker → Custom Creation → #rpg_${key}`, selector: `#rpg_${key}` },
            preview: buildCreationPreview,
        }));
    }
    entries.push(
        makeFieldEntry({
            id: 'creation.gearGuide',
            name: 'Creation: Starting Gear Guide',
            category: 'creation',
            subcategory: 'Dynamic Creation Hints',
            purpose: 'Controls {{gearGuide}}. Remove {{autoGearGuide}} to replace the built-in D&D gear/GP/weapon tier table completely.',
            whenSent: 'During character creation wherever {{gearGuide}} is placed.',
            key: 'creationGearGuidePrompt',
            placeholders: [
                { token: '{{autoGearGuide}}', description: 'Built-in D&D gear tier & GP table generator.' },
                { token: '{{level}}', description: 'Starting level.' },
                { token: '{{genre}}', description: 'Selected genre.' },
                { token: '{{gearTier}}', description: 'Selected gear tier.' },
            ],
            originalLocation: { tabId: 'statetracker', label: 'State Tracker → Character Creation', selector: '#rpg_creation_stock' },
        }),
        makeFieldEntry({
            id: 'creation.xpGuide',
            name: 'Creation: Starting XP Guide',
            category: 'creation',
            subcategory: 'Dynamic Creation Hints',
            purpose: 'Controls {{xpGuide}} injected during character creation when XP and numeric levels are active.',
            whenSent: 'During character creation with numeric levels, XP and Stock Progression enabled.',
            key: 'creationXpGuidePrompt',
            placeholders: [
                { token: '{{level}}', description: 'Starting numeric level.' },
                { token: '{{currentXp}}', description: 'Starting cumulative XP.' },
                { token: '{{nextXp}}', description: 'Next level XP threshold.' },
                { token: '{{xpTable}}', description: '5e cumulative XP threshold table.' },
                { token: '{{#allowInitialSetupOverride}}', description: 'True when Instant Action may override level.' },
            ],
            originalLocation: { tabId: 'statetracker', label: 'State Tracker → Character Creation', selector: '#rpg_creation_stock' },
        }),
        makeFieldEntry({
            id: 'creation.timeGuide',
            name: 'Creation: Starting Time Block',
            category: 'creation',
            subcategory: 'Dynamic Creation Hints',
            purpose: 'Controls {{timeGuide}} (initial [TIME] block & Last Rest note) during character creation.',
            whenSent: 'During character creation when the [TIME] module is enabled.',
            key: 'creationTimeGuidePrompt',
            placeholders: [{ token: '{{startTime}}', description: 'Initial campaign time.' }, { token: '{{startDate}}', description: 'Initial campaign date.' }],
            originalLocation: { tabId: 'statetracker', label: 'State Tracker → Character Creation', selector: '#rpg_creation_stock' },
        }),
    );

    // 4. Progression, Recruitment, Combat & Bench
    entries.push(
        makeFieldEntry({
            id: 'progression.coreRules',
            name: 'Core Progression Rules (Multihog Core)',
            category: 'progression',
            subcategory: 'Progression & Level-Up',
            purpose: 'Built-in D&D 3.5e/5e ruleset reference (ability modifiers, archetypes, BAB, saves, Hit Dice, feats, skills, spell slots).',
            whenSent: 'Attached to Level-Up Agent, Party Recruitment, and Character Creation when Multihog Core is enabled.',
            key: 'progressionCoreRulesPrompt',
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Character Progression Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'progression.spellPrepRules',
            name: 'Spell Preparation Rules Reference',
            category: 'progression',
            subcategory: 'Spell Preparation',
            purpose: '2014 D&D 5e class preparation eligibility and capacity table attached to spell preparation calls.',
            whenSent: 'Every Long Rest eligibility check and Spell Preparation Advisor call.',
            key: 'spellPreparationRulesPrompt',
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Character Progression Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'progression.spellPrepEligibility',
            name: 'Spell Prep: Eligibility Check Prompt',
            category: 'progression',
            subcategory: 'Spell Preparation',
            purpose: 'System prompt determining which active party members can prepare spells after a Long Rest.',
            whenSent: 'After a Long Rest tool call completes.',
            key: 'spellPrepEligibilityPrompt',
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Character Progression Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'progression.spellPrepAdvisor',
            name: 'Spell Prep: Advisor System Prompt',
            category: 'progression',
            subcategory: 'Spell Preparation',
            purpose: 'Conversational spellcasting advisor prompt for choosing prepared spells.',
            whenSent: 'Each turn inside the Spell Preparation dialog.',
            key: 'spellPrepAdvisorPrompt',
            placeholders: [{ token: '{{targetBlockInstruction}}', description: 'Player vs companion [SPELLS] formatting rule.' }],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Character Progression Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'progression.memoXp',
            name: 'Memo-driven XP',
            category: 'progression',
            subcategory: 'Progression & Level-Up',
            purpose: 'How to write per-character XP thresholds and optional floors for custom progression.',
            whenSent: 'Creation, recruitment, Tracker and advancement when XP is on and Stock Progression is off.',
            key: 'memoXpPrompt',
            originalLocation: { tabId: 'gamesystems', label: 'Character Progression Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'progression.levelUpAgent',
            name: 'Level-Up Agent Rules Prompt',
            category: 'progression',
            subcategory: 'Progression & Level-Up',
            purpose: 'Gameplay guidance for level-ups, feature design, skill bundles, spell lists, and feats. JSON schema and step sequencing remain fixed.',
            whenSent: 'Every Level-Up Agent run and choice resolution turn.',
            key: 'levelUpAgentPrompt',
            placeholders: [
                { token: '{{xpTable}}', description: 'Cumulative XP threshold table with Stock Progression enabled. Otherwise empty.' },
                { token: '{{#notReverse}}', description: 'Included on normal level-ups, omitted on level reversals.' },
            ],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Character Progression Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'progression.partyRecruitment',
            name: 'Party Recruitment System Prompt',
            category: 'progression',
            subcategory: 'Recruitment',
            purpose: 'System prompt used by join_party / library recruitment to build a new companion sheet. Customizing relaxes rigid D&D HP/XP/Combat/Saves validation.',
            whenSent: 'When recruiting a new companion via the join_party tool or NPC library.',
            key: 'partyRecruitmentPrompt',
            placeholders: [
                { token: '{{sheetFormat}}', description: 'Active [PARTY] module format (falls back to stock PARTY_SHEET_FORMAT).' },
                { token: '{{xpTable}}', description: 'Cumulative XP threshold table with Stock Progression enabled. Otherwise empty.' },
                { token: '{{guidance}}', description: 'Active progression guidance documents.' },
            ],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Character Progression Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'combat.initializer',
            name: 'Combat Initializer System Prompt',
            category: 'progression',
            subcategory: 'Combat',
            purpose: 'System prompt expanding encounter casts into discrete [COMBAT] stat blocks.',
            whenSent: 'When the Narrator invokes start_combat or join_combat with new combatants.',
            key: 'combatInitializerPrompt',
            placeholders: [{ token: '{{combatFormat}}', description: 'Current resolved [COMBAT] module instructions.' }],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Combat Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'combat.initiativePrompt',
            name: 'System-driven Initiative Prompt',
            category: 'progression',
            subcategory: 'Combat',
            purpose: 'Instructions appended to the Combat Initializer when Initiative Mode is System-driven (AI / Custom Rolls).',
            whenSent: 'When Initiative Mode is System-driven and start_combat or join_combat runs.',
            key: 'combatInitiativePrompt',
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Combat Settings', selector: '#rpg_combat_initiative_prompt' },
        }),
        makeFieldEntry({
            id: 'combat.deathRule',
            name: 'Combat Batch: Enemy Death Rule',
            category: 'progression',
            subcategory: 'Combat',
            purpose: 'Line injected into every combat batch telling the Narrator how enemies handle 0 HP / death saves.',
            whenSent: 'Every batched combat turn.',
            key: 'combatDeathRulePrompt',
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Combat Settings', selector: '' },
        }),
        makeFieldEntry({
            id: 'progression.benchReturn',
            name: 'Bench Return Outcome Guidance',
            category: 'progression',
            subcategory: 'Bench Timers',
            purpose: 'Outcome prose injected when a benched companion returns from an errand.',
            whenSent: 'When a bench return timer resolves.',
            key: 'benchReturnNarrativePrompt',
            placeholders: [
                { token: '{{#early}} / {{#normal}}', description: 'Early vs scheduled return branch.' },
                { token: '{{#criticalSuccess}} / {{#success}} / {{#failure}} / {{#criticalFailure}}', description: 'Rolled check outcome tier.' },
            ],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Narrator Configuration', selector: '' },
        }),
    );

    // 5. State Tracker core + helper rules + stock modules
    entries.push(
        makeFieldEntry({
            id: 'tracker.corePrompt',
            name: 'State Tracker: Core Prompt',
            category: 'tracker',
            subcategory: 'Core State Extractor',
            purpose: 'Main system prompt for the State Extractor model that maintains the structured State Memo.',
            whenSent: 'Every automatic and manual State Tracker run.',
            key: 'systemPromptTemplate',
            placeholders: [{ token: '{{modulesText}}', description: 'All enabled stock and custom tracker module instructions.' }],
            originalLocation: { tabId: 'statetracker', label: 'State Tracker → Core Prompt', selector: '#rpg_tracker_core_prompt' },
            preview: state => ({
                text: String(state?.systemPromptTemplate || getDefaults().systemPromptTemplate)
                    .replace('{{modulesText}}', buildModulesInstructionText({ ...getDefaults(), ...(state || {}) })),
                usesSampleData: false,
                sampleNote: 'Expands {{modulesText}} using your current enabled modules.',
            }),
        }),
        makeFieldEntry({
            id: 'tracker.userPromptSuffix',
            name: 'State Tracker: User Prompt Suffix',
            category: 'tracker',
            subcategory: 'Core State Extractor',
            purpose: 'Closing instruction appended to every State Tracker user message.',
            whenSent: 'Every automatic and manual State Tracker turn.',
            key: 'userPromptSuffix',
            originalLocation: { tabId: 'statetracker', label: 'State Tracker → User Prompt Suffix', selector: '#rpg_tracker_user_prompt_suffix' },
        }),
        makeFieldEntry({
            id: 'tracker.relationshipCommand',
            name: 'State Tracker: [RELATIONS] Delta Prompt',
            category: 'tracker',
            subcategory: 'Relationships',
            purpose: 'Instructs the State Tracker how to extract Friendship/Affection delta commands.',
            whenSent: 'Every State Tracker run when Relationship Bars use State Tracker mode.',
            key: 'npcRelationshipStateTrackerPrompt',
            emptyMeansDefault: true,
            placeholders: [{ token: '{{max}}', description: 'Configured relationship max.' }, { token: '{{full_audit_rule}}', description: 'Audit-only instruction.' }],
            originalLocation: { tabId: 'gamesystems', label: 'Game Settings → Relationship Prompt', selector: '#rpg_relationship_state_tracker_prompt' },
        }),
        makeFieldEntry({
            id: 'tracker.progressionCharacterRule',
            name: 'Tracker Rule: Character Progression Line',
            category: 'tracker',
            subcategory: 'Injected Module Rules',
            purpose: 'Appended to [CHARACTER] when XP tracking is enabled. Clear it for levelless or non-XP systems.',
            whenSent: 'State Tracker and creation with Character, XP and Stock Progression enabled.',
            key: 'trackerProgressionCharacterRule',
            originalLocation: { tabId: 'statetracker', label: 'State Tracker → Modules', selector: '' },
        }),
        makeFieldEntry({
            id: 'tracker.progressionPartyRule',
            name: 'Tracker Rule: Party Progression & XP Table',
            category: 'tracker',
            subcategory: 'Injected Module Rules',
            purpose: 'Appended to [PARTY] when enabled. Remove {{xpTable}} or clear the field to drop the 5e XP table.',
            whenSent: 'State Tracker and creation with Party, XP and Stock Progression enabled.',
            key: 'trackerProgressionPartyRule',
            placeholders: [{ token: '{{xpTable}}', description: '5e cumulative XP threshold table for companions.' }],
            originalLocation: { tabId: 'statetracker', label: 'State Tracker → Modules', selector: '' },
        }),
        makeFieldEntry({
            id: 'tracker.directPromptXpRule',
            name: 'Tracker Rule: Direct Prompt 5e XP',
            category: 'tracker',
            subcategory: 'Injected Module Rules',
            purpose: 'Appended to Direct Prompt Tracker calls. Clear or rewrite for non-5e progression.',
            whenSent: 'Direct Prompt with XP and Stock Progression enabled.',
            key: 'trackerDirectPromptXpRule',
            placeholders: [{ token: '{{xpTable}}', description: '5e cumulative XP threshold table.' }],
            originalLocation: { tabId: 'statetracker', label: 'State Tracker → Direct Prompt', selector: '' },
        }),
        makeFieldEntry({
            id: 'tracker.longRestRule',
            name: 'Tracker Rule: Long Rest Sync',
            category: 'tracker',
            subcategory: 'Injected Module Rules',
            purpose: 'Instruction injected into the State Tracker after a completed Long Rest.',
            whenSent: 'On the State Tracker pass immediately following a long_rest tool call.',
            key: 'trackerLongRestRule',
            originalLocation: { tabId: 'statetracker', label: 'State Tracker', selector: '' },
        }),
        makeFieldEntry({
            id: 'tracker.recruitmentNote',
            name: 'Tracker Rule: Recruitment Note',
            category: 'tracker',
            subcategory: 'Injected Module Rules',
            purpose: 'Note appended to automatic State Tracker turns about preserving custom mechanics and suggesting level/XP on recruitment.',
            whenSent: 'Automatic State Tracker turns with Stock Progression and XP enabled.',
            key: 'trackerRecruitmentNote',
            originalLocation: { tabId: 'statetracker', label: 'State Tracker', selector: '' },
        }),
    );

    for (const [key, meta] of Object.entries(STOCK_MODULE_LABELS)) {
        const defaultText = DEFAULT_STOCK_PROMPTS[key] || '';
        entries.push({
            id: `tracker.stock.${key}`,
            name: meta.name,
            category: 'tracker',
            subcategory: 'Stock Tracker Modules',
            purpose: meta.desc,
            whenSent: `Included inside {{modulesText}} whenever [${meta.tag}] is enabled.`,
            access: 'editable',
            readonlyReason: '',
            authority: { kind: 'stock-module', scope: 'campaign', component: 'campaign-config', key, tag: meta.tag },
            cartridgeGroup: 'stateTracker',
            cartridgeNote: 'Exported inside stockPrompts (State Tracker & Narrator Rules group).',
            dependencies: `Requires [${meta.tag}] module enabled.`,
            placeholders: key.startsWith('time') ? [] : [{ token: '{{user}}', description: 'Active player character name.' }],
            originalLocation: { tabId: 'statetracker', label: `State Tracker → Modules → ${meta.tag}`, selector: '', action: 'stock-module' },
            getDefault: () => defaultText,
            getValue: state => String(state?.stockPrompts?.[key] ?? defaultText),
            isModified: state => state?.stockPrompts?.[key] !== undefined
                && normalizeLineEndings(state.stockPrompts[key]) !== normalizeLineEndings(defaultText),
        });
    }

    // 6. Lorebook Agent
    entries.push(
        makeFieldEntry({
            id: 'lorebook.systemPrompt',
            name: 'Lorebook Agent: System Prompt',
            category: 'lorebook',
            subcategory: 'Core Agent Prompts',
            purpose: 'Primary instructions for the Lorebook Agent / Researcher.',
            whenSent: 'Every Lorebook Agent pass.',
            key: 'routerSystemPromptTemplate',
            placeholders: [{ token: '{{campaignRoot}}', description: 'Root campaign location prefix.' }, { token: '{{user}}', description: 'Player character name.' }, { token: '{{char}}', description: 'Narrator card name.' }],
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent → System Prompt', selector: '#rpg_tracker_router_prompt' },
        }),
        makeFieldEntry({
            id: 'lorebook.sharedContext',
            name: 'Lorebook Agent: Shared Context Template',
            category: 'lorebook',
            subcategory: 'Core Agent Prompts',
            purpose: 'Shared context block describing active memory, entry updates, and category rules.',
            whenSent: 'Every Lorebook Agent pass.',
            key: 'routerAgentSharedContextTemplate',
            placeholders: [
                { token: '{{maxActivations}}', description: 'Active entry cap.' },
                { token: '{{relSection}}', description: 'Expanded relationship section.' },
                { token: '{{eligibleCoreFields}}', description: 'Editable identity fields.' },
                { token: '{{autoPassRestriction}}', description: 'Auto-pass field restriction.' },
                { token: '{{existingNpcNudge}}', description: 'Existing NPC chronicle nudge.' },
                { token: '{{combatProfileGuidance}}', description: 'Combat profile guidance.' },
                { token: '{{fieldInstructions}}', description: 'Active category module instructions.' },
            ],
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent → System Prompt', selector: '#rpg_tracker_router_agent_context' },
        }),
        makeFieldEntry({
            id: 'lorebook.combatProfileGuidance',
            name: 'Lorebook Agent: Combat Profile Guidance',
            category: 'lorebook',
            subcategory: 'Runtime Fragments',
            purpose: 'Guidance for recording NPC Combat Profile stats (HP, AC, BAB, saves, spells).',
            whenSent: 'Every Lorebook Agent pass when combat profile tracking applies.',
            key: 'routerCombatProfileGuidanceAgentTemplate',
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent → Combat Profile Guidance', selector: '#rpg_tracker_router_combat_guidance_agent' },
        }),
        makeFieldEntry({
            id: 'lorebook.relSection',
            name: 'Lorebook Agent: Relationship Section',
            category: 'lorebook',
            subcategory: 'Runtime Fragments',
            purpose: 'Initial NPC relationship baseline instructions.',
            whenSent: 'Every Lorebook Agent pass when Relationship Bars are enabled.',
            key: 'routerRelSectionAgentTemplate',
            placeholders: [{ token: '{{max}}', description: 'Relationship max.' }, { token: '{{p10}}..{{p60}} / {{n05}}..{{n60}}', description: 'Scaled threshold examples.' }],
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent → Relationship Section', selector: '#rpg_tracker_router_rel_section_agent' },
        }),
        makeFieldEntry({
            id: 'lorebook.autoPassRestriction',
            name: 'Lorebook Agent: Auto-Pass Restriction',
            category: 'lorebook',
            subcategory: 'Runtime Fragments',
            purpose: 'Restricts which fields automated passes may edit.',
            whenSent: 'Automatic Lorebook Agent passes.',
            key: 'routerAutoPassRestrictionTemplate',
            placeholders: [{ token: '{{eligibleCoreFields}}', description: 'Eligible mutable identity fields.' }],
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent → Auto-Pass Restriction', selector: '#rpg_tracker_router_auto_pass_restriction' },
        }),
        makeFieldEntry({
            id: 'lorebook.manualPassRestriction',
            name: 'Lorebook Agent: Manual-Pass Restriction',
            category: 'lorebook',
            subcategory: 'Runtime Fragments',
            purpose: 'Restricts which fields manual/direct passes may edit.',
            whenSent: 'Manual Lorebook Agent passes.',
            key: 'routerManualPassRestrictionTemplate',
            placeholders: [{ token: '{{eligibleCoreFields}}', description: 'Eligible identity fields.' }],
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent → Manual-Pass Restriction', selector: '#rpg_tracker_router_manual_pass_restriction' },
        }),
        makeFieldEntry({
            id: 'lorebook.existingNpcNudge',
            name: 'Lorebook Agent: Existing NPC Chronicle Nudge',
            category: 'lorebook',
            subcategory: 'Runtime Fragments',
            purpose: 'Nudges the agent to log updates on existing NPCs rather than duplicating them.',
            whenSent: 'Every Lorebook Agent pass.',
            key: 'routerExistingNpcNudgeTemplate',
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent → Existing NPC Nudge', selector: '#rpg_tracker_router_existing_npc_nudge' },
        }),
        makeFieldEntry({
            id: 'lorebook.cleanup',
            name: 'Lorebook Agent: Cleanup Pass',
            category: 'lorebook',
            subcategory: 'Specialized Passes',
            purpose: 'Instructions for compressing chronicle bodies during scheduled or manual cleanup.',
            whenSent: 'Lorebook cleanup passes.',
            key: 'lorebookCleanupSystemPrompt',
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent', selector: '' },
        }),
        makeFieldEntry({
            id: 'lorebook.worldImport',
            name: 'Lorebook Agent: World Import Pass',
            category: 'lorebook',
            subcategory: 'Specialized Passes',
            purpose: 'Instructions for extracting enduring setting facts from imported lorebooks.',
            whenSent: 'World Import operations.',
            key: 'lorebookWorldImportSystemPrompt',
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent', selector: '' },
        }),
        makeFieldEntry({
            id: 'lorebook.combatAftermath',
            name: 'Lorebook Agent: Combat Aftermath Note',
            category: 'lorebook',
            subcategory: 'Specialized Passes',
            purpose: 'Editorial guidance appended to the first Lorebook Agent pass after combat ends.',
            whenSent: 'Post-combat aftermath Lorebook Agent pass.',
            key: 'lorebookCombatAftermathPrompt',
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent', selector: '' },
        }),
        makeFieldEntry({
            id: 'lorebook.sceneArchive',
            name: 'Scene Archiver System Prompt',
            category: 'lorebook',
            subcategory: 'Specialized Passes',
            purpose: 'Prompt for summarizing committed recent narrative into a scene archive entry.',
            whenSent: 'When archiving a scene to the World Chronicle.',
            key: 'sceneArchiveSystemPrompt',
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent', selector: '' },
        }),
        makeFieldEntry({
            id: 'lorebook.newNpcNamingRule',
            name: 'Procedural New NPC Naming Rule',
            category: 'lorebook',
            subcategory: 'NPC Generation',
            purpose: 'Anti-echo naming constraints used when generating new NPCs.',
            whenSent: 'NPC Creator / Manager generation calls.',
            key: 'newNpcNamingRulePrompt',
            placeholders: [{ token: '{{random:...}}', description: 'SillyTavern random syllable root macro.' }],
            originalLocation: { tabId: 'agent', label: 'Lorebook Agent', selector: '' },
        }),
    );

    const defaults = getDefaults();
    for (const [id, def] of Object.entries(DEFAULT_MODULES)) {
        const isReadonly = id === 'world';
        const getDefaultInstruction = () => {
            if (id === 'npc') return buildNpcInstruction(defaults.npcMajorWords, defaults.npcMinorWords, false, defaults);
            if (id === 'loc') return buildLocInstruction(defaults);
            if (id === 'fac') return buildFacInstruction(defaults);
            return String(def.instruction || '');
        };
        entries.push({
            id: `lorebook.module.${id}`,
            name: LORE_MODULE_LABELS[id] || `Lore Category: ${def.tag}`,
            category: 'lorebook',
            subcategory: 'Category Module Instructions',
            purpose: `Instructions governing how the Lorebook Agent records ${def.tag} entries.`,
            whenSent: `Included in {{fieldInstructions}} when ${def.tag} is enabled.`,
            access: isReadonly ? 'readonly' : 'editable',
            readonlyReason: isReadonly ? 'World Report entries are managed by the World Currents Engine and are read-only in Lore Definitions.' : '',
            authority: isReadonly
                ? { kind: 'readonly', scope: 'fixed', component: null, key: `lorebook.module.${id}` }
                : { kind: 'lore-module', scope: 'global', component: 'global-config', key: id },
            cartridgeGroup: isReadonly ? null : 'lorebookAgent',
            cartridgeNote: isReadonly ? '' : 'Exported inside routerModules (Lorebook Agent group).',
            dependencies: `Active when ${def.tag} category is enabled.`,
            placeholders: [],
            originalLocation: { tabId: 'agent', label: `Lorebook Agent → Modules → ${def.tag}`, selector: '', action: 'lore-module' },
            getDefault: getDefaultInstruction,
            getValue: state => String(state?.routerModules?.[id]?.instruction ?? getDefaultInstruction()),
            isModified: state => {
                if (isReadonly) return false;
                const val = state?.routerModules?.[id]?.instruction;
                return val !== undefined && normalizeLineEndings(val) !== normalizeLineEndings(getDefaultInstruction());
            },
        });
    }

    // 7. Adventure Wizard & World Currents
    entries.push(
        makeFieldEntry({
            id: 'world.adventureEntity',
            name: 'Adventure Wizard: Entity Generation',
            category: 'world',
            subcategory: 'Adventure Wizard',
            purpose: 'Generates initial LOC, FAC, and NPC lore entries for a new campaign.',
            whenSent: 'Instant Action Advanced entity generation stage.',
            key: 'adventureWizardEntitySystemPrompt',
            originalLocation: { tabId: 'worldprog', label: 'World Currents → Adventure Wizard Prompts', selector: '#rpg_adventure_entity_system_prompt' },
        }),
        makeFieldEntry({
            id: 'world.adventureIntegration',
            name: 'Adventure Wizard: World Integration',
            category: 'world',
            subcategory: 'Adventure Wizard',
            purpose: 'Weaves generated entities into a connected setting with loyalties, rivalries, and dependencies.',
            whenSent: 'Instant Action Advanced integration pass.',
            key: 'adventureWizardIntegrationSystemPrompt',
            originalLocation: { tabId: 'worldprog', label: 'World Currents → Adventure Wizard Prompts', selector: '#rpg_adventure_integration_system_prompt' },
        }),
        makeFieldEntry({
            id: 'world.adventureScenario',
            name: 'Adventure Wizard: Starting Scenario',
            category: 'world',
            subcategory: 'Adventure Wizard',
            purpose: 'Drafts the initial starting scene brief for the campaign opening.',
            whenSent: 'Instant Action Advanced scenario generation stage.',
            key: 'adventureWizardScenarioSystemPrompt',
            originalLocation: { tabId: 'worldprog', label: 'World Currents → Adventure Wizard Prompts', selector: '#rpg_adventure_scenario_system_prompt' },
        }),
        makeFieldEntry({
            id: 'world.adventureEconomy',
            name: 'Adventure Wizard: Economy Anchor Generator',
            category: 'world',
            subcategory: 'Adventure Wizard',
            purpose: 'Generates structured currency tier slots (unit, aliases, emoji, value ratio, badge tone), USD peg, price benchmarks, and trade rules for the Economy Anchor.',
            whenSent: 'Adventure Wizard, Quick Start, or Character Creator economy generation.',
            key: 'adventureWizardEconomySystemPrompt',
            originalLocation: { tabId: 'worldprog', label: 'World Currents', selector: '' },
        }),
        makeFieldEntry({
            id: 'world.adventureAutofill',
            name: 'Adventure Wizard: Fill for Me',
            category: 'world',
            subcategory: 'Adventure Wizard',
            purpose: 'Drafts editable campaign setup fields (premise, world instructions, tiered map counts and flavor, character setup, and opening hooks) from scratch or from user instructions.',
            whenSent: 'Instant Action Advanced — Fill for Me, Fill with Instructions, or Fill Section.',
            key: 'adventureWizardAutofillSystemPrompt',
            originalLocation: { tabId: 'worldprog', label: 'World Currents', selector: '' },
        }),
        makeFieldEntry({
            id: 'world.adventureOpening',
            name: 'Adventure Wizard: Opening Narration Direction',
            category: 'world',
            subcategory: 'Adventure Wizard',
            purpose: 'Narrator guidance used for Stage 8 opening narration.',
            whenSent: 'For Advanced, empty-chat and Companion opening scenes.',
            key: 'adventureOpeningInstructionPrompt',
            placeholders: [{ token: '{{#connectToWorld}}', description: 'Included when player character is a local needing plain-English setting briefings.' }],
            originalLocation: { tabId: 'worldprog', label: 'World Currents', selector: '' },
        }),
        makeFieldEntry({
            id: 'world.progressionSystem',
            name: 'World Currents: Report Generation',
            category: 'world',
            subcategory: 'World Currents Engine',
            purpose: 'Macro off-screen simulation prompt generating location reports and Wider Currents.',
            whenSent: 'Every World Currents run.',
            key: 'worldProgressionSystemPrompt',
            placeholders: [{ token: '{periodLabel}', description: 'In-world period covered.' }, { token: '{wordTarget}', description: 'Target report length (600).' }],
            originalLocation: { tabId: 'worldprog', label: 'World Currents → System Prompt', selector: '#rpg_world_progression_system_prompt' },
            preview: state => ({
                text: composeWorldProgressionSystemPrompt({ ...getDefaults(), ...(state || {}) }, 'Days 1–7'),
                usesSampleData: true,
                sampleNote: 'Sample period label "Days 1–7" used for preview.',
            }),
        }),
        makeFieldEntry({
            id: 'world.progressionRuntime',
            name: 'World Currents: Runtime & Continuity Rules',
            category: 'world',
            subcategory: 'World Currents Engine',
            purpose: 'Length caps (120/130 words), heading format, and cross-report continuity instructions appended to World Currents.',
            whenSent: 'Every World Currents run.',
            key: 'worldProgressionRuntimePrompt',
            originalLocation: { tabId: 'worldprog', label: 'World Currents → System Prompt', selector: '#rpg_world_progression_system_prompt' },
        }),
        makeFieldEntry({
            id: 'world.skeletonSystem',
            name: 'World Skeleton: Generation Prompt',
            category: 'world',
            subcategory: 'World Skeleton',
            purpose: 'Generates macro factions, locations, and conflicts for world setup.',
            whenSent: 'World Skeleton generation pass.',
            key: 'worldProgressionSkeletonSystemPrompt',
            placeholders: [{ token: '{factionCount}', description: 'Number of factions.' }, { token: '{locationCount}', description: 'Number of locations.' }, { token: '{conflictCount}', description: 'Number of conflicts.' }],
            originalLocation: { tabId: 'worldprog', label: 'World Currents → Skeleton Prompt', selector: '#rpg_world_progression_skeleton_system_prompt' },
        }),
        makeFieldEntry({
            id: 'world.consolidation',
            name: 'World Currents: Report Consolidation',
            category: 'world',
            subcategory: 'World Currents Engine',
            purpose: 'World Archivist prompt compressing older macro reports into consolidated summaries.',
            whenSent: 'When consolidating World Currents reports.',
            key: 'worldConsolidationSystemPrompt',
            placeholders: [{ token: '{{periodLabel}}', description: 'Combined period label.' }],
            originalLocation: { tabId: 'worldprog', label: 'World Currents', selector: '' },
        }),
        makeFieldEntry({
            id: 'world.skeletonSource',
            name: 'World Skeleton: Source Extractor',
            category: 'world',
            subcategory: 'World Skeleton',
            purpose: 'Distills recent chat history into a generalized single-paragraph Skeleton Source.',
            whenSent: 'When extracting Skeleton Source from chat history.',
            key: 'worldSkeletonSourceSystemPrompt',
            originalLocation: { tabId: 'worldprog', label: 'World Currents', selector: '' },
        }),
    );

    for (const [id, name, prompt, whenSent] of [
        ['LOCATION_OVERVIEW_REVIEW', 'Lorebook Agent: Permanent Location Overview', LOCATION_OVERVIEW_REVIEW],
        ['LOCATION_OVERVIEW_INSPECTION', 'Lorebook Agent: Overview inspection', LOCATION_OVERVIEW_INSPECTION,
            'When an ordinary Lorebook Agent pass offers read_entry and location_fields.'],
        ['LOCATION_OVERVIEW_AUTONOMOUS', 'Lorebook Agent: World Evolution review', LOCATION_OVERVIEW_AUTONOMOUS],
    ]) {
        entries.push(makeReadonlyEntry({
            id: 'readonly.' + id, name, category: 'lorebook', subcategory: 'Runtime Fragments',
            purpose: 'Review permanent location descriptions after confirmed changes.',
            whenSent: whenSent || 'When the corresponding Overview review tool is available.',
            readonlyReason: 'Bound to the server location-field write contract.',
            getText: () => prompt,
        }));
    }

    for (const [name, prompt] of Object.entries({ LORE_TIME_WRITER, LORE_TIME_READER })) {
        entries.push(makeReadonlyEntry({
            id: 'readonly.' + name,
            name: name === 'LORE_TIME_WRITER' ? 'Lorebook Agent: Dating temporary facts' : 'Narrator: Interpreting temporary facts',
            category: name === 'LORE_TIME_WRITER' ? 'lorebook' : 'narrator',
            subcategory: 'Runtime Fragments',
            purpose: 'Keep temporary conditions tied to their original in-world dates.',
            whenSent: name === 'LORE_TIME_WRITER' ? 'Every Lorebook Agent commit prompt.' : 'When the Narrator receives lore or spatial context.',
            readonlyReason: 'Shared campaign time conventions.',
            getText: () => prompt,
        }));
    }

    for (const [name, prompt] of Object.entries(spatialPrompts)) {
        entries.push(makeReadonlyEntry({
            id: 'readonly.' + name, name: name.toLowerCase().replaceAll('_', ' '),
            category: 'maps', subcategory: 'World maps',
            purpose: 'Keeps world geography, local layout and discovery consistent.',
            whenSent: 'Spatial campaigns or location reconciliation.',
            readonlyReason: 'Bound to the server location and disclosure contract.',
            getText: () => prompt,
        }));
    }

    // 8. Persistent Maps
    entries.push(
        makeFieldEntry({
            id: 'maps.architectTopology',
            name: 'Map Architect: Topology (Stage 1)',
            category: 'maps',
            subcategory: 'Map Architect',
            purpose: 'Builds the connected v3 site graph (areas, geometry, reciprocal connections, lock/secret DCs).',
            whenSent: 'Stage 1 of Map Architect site creation.',
            key: 'mapArchitectTopologySystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → Map Architect', selector: '#rpg_map_architect_system_prompt' },
        }),
        makeFieldEntry({
            id: 'maps.worldInstructions', name: 'Standing world instructions', category: 'maps', subcategory: 'Map Architect',
            purpose: 'Sets the priority of campaign and location guidance against established facts.',
            whenSent: 'With nonblank guidance in World Currents, Map Architect, Map Updater, World Evolution and Map Studio. The Narrator receives campaign guidance only.',
            key: 'worldInstructionsPrompt', emptyMeansDefault: true,
        }),
        makeFieldEntry({
            id: 'maps.worldDraft', name: 'Generate World', category: 'maps', subcategory: 'Map Architect',
            purpose: 'Designs named regions, connected sites, placement hints, inhabitants, roads, factions and lore from the premise, counts and map guidance.',
            whenSent: 'On Generate World or Regenerate World in Create or Manage Worlds.',
            key: 'worldDraftSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Create or Manage Worlds', selector: '.rt-world-package' },
        }),
        makeFieldEntry({
            id: 'maps.chronicle', name: 'Visualization Agent: Chronicle', category: 'maps', subcategory: 'Map Architect',
            purpose: 'Writes persisted local history, optional map replay captions, and routine-event classifications from server-resolved committed evidence and budgeted historical context.',
            whenSent: 'When an author writes or regenerates a Chronicle account or enables automatic writing after a simulation tick.',
            key: 'chronicleSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Chronicle', selector: '.rt-sim-chronicle-item' },
        }),
        makeFieldEntry({
            id: 'maps.studio', name: 'Map Studio assistant', category: 'maps', subcategory: 'Map Architect',
            purpose: 'Reviews proposed expansions, site audits and recorded simulation changes.',
            whenSent: 'On request in Map Studio or a simulation report.',
            key: 'mapStudioSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Map Studio', selector: '.rt-map-studio' },
        }),
        makeFieldEntry({
            id: 'maps.architectPlacement',
            name: 'Map Architect: Content Placement (Stage 2)',
            category: 'maps',
            subcategory: 'Map Architect',
            purpose: 'Populates validated topology with creatures, groups, traps, hazards, objects, loot, and buildings.',
            whenSent: 'Stage 2 of Map Architect site creation.',
            key: 'mapArchitectSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → Map Architect', selector: '#rpg_map_architect_system_prompt' },
        }),
        makeFieldEntry({
            id: 'maps.architectBrief',
            name: 'Map Architect: Handshake Brief',
            category: 'maps',
            subcategory: 'Map Architect',
            purpose: 'Fills CreateAreaMap handshake fields (entrance, kind, scale, threat, brief) on manual/auto creation.',
            whenSent: 'Before topology generation when a brief must be inferred.',
            key: 'mapArchitectBriefSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → Map Architect', selector: '#rpg_map_architect_system_prompt' },
        }),
        makeFieldEntry({
            id: 'maps.architectPostTurnBrief',
            name: 'Map Architect: Post-Turn Brief',
            category: 'maps',
            subcategory: 'Map Architect',
            purpose: 'Synthesizes the private design brief for a locked site/kind after Stage A escalation.',
            whenSent: 'Stage B post-turn CREATE_MAP synthesis.',
            key: 'mapArchitectPostTurnBriefSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → Map Architect', selector: '#rpg_map_architect_system_prompt' },
        }),
        makeFieldEntry({
            id: 'maps.agentClassifier',
            name: 'Map Agent: Stage A Classifier',
            category: 'maps',
            subcategory: 'Map Updater',
            purpose: 'Decides NO_OP, UPDATE_EXISTING, FILL_BUILDING, or CREATE_MAP after each turn.',
            whenSent: 'Every post-turn Map Agent evaluation.',
            key: 'mapAgentClassifierSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → Map Updater', selector: '#rpg_map_updater_system_prompt' },
        }),
        makeFieldEntry({
            id: 'maps.updater',
            name: 'Map Updater: Occupancy Prompt',
            category: 'maps',
            subcategory: 'Map Updater',
            purpose: 'Applies routine occupancy updates (movement, discovery, loot, combat state) to the active map.',
            whenSent: 'On UPDATE_EXISTING / FILL_BUILDING Map Updater passes.',
            key: 'mapUpdaterSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → Map Updater', selector: '#rpg_map_updater_system_prompt' },
        }),
        makeFieldEntry({
            id: 'maps.evolution',
            name: 'World Evolution: System Prompt',
            category: 'maps',
            subcategory: 'World Evolution',
            purpose: 'Drives off-screen simulation and autonomous developments on mapped sites.',
            whenSent: 'Every World Evolution pass (unless a direct command is issued).',
            key: 'mapEvolutionSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → World Evolution', selector: '#rpg_map_evolution_system_prompt' },
        }),
        makeFieldEntry({
            id: 'maps.evolutionAuthority',
            name: 'World Evolution: Authority & Evolution Rules',
            category: 'maps',
            subcategory: 'World Evolution',
            purpose: 'Detailed autonomous evolution rules appended after the World Evolution System Prompt. Clear or edit if you want full control over evolution style.',
            whenSent: 'Every non-direct World Evolution pass.',
            key: 'mapEvolutionAuthorityContractPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → World Evolution', selector: '#rpg_map_evolution_system_prompt' },
        }),
        makeFieldEntry({
            id: 'maps.evolutionCompress',
            name: 'World Evolution: History Compression',
            category: 'maps',
            subcategory: 'World Evolution',
            purpose: 'Compresses old World Evolution threads into concise digests.',
            whenSent: 'When thread memory crosses the configured compression threshold.',
            key: 'mapEvolutionCompressSystemPrompt',
            originalLocation: { tabId: 'maparchitect', label: 'Persistent Local Maps → World Evolution', selector: '#rpg_map_evolution_compress_prompt' },
        }),
        makeReadonlyEntry({
            id: 'readonly.evolutionForum',
            name: 'World Evolution: Writers’ Room',
            category: 'maps',
            subcategory: 'World Evolution',
            purpose: 'Sets the Writers’ Room contribution format and separates discussion from character knowledge.',
            whenSent: 'On the final site pass of an independent simulation tick with the Writers’ Room enabled.',
            readonlyReason: 'Replies and visibility are bound to the committed, scoped inbox.',
            getText: () => EVOLUTION_FORUM_PROMPT,
        }),
    );

    // 9. Portraits & Visuals
    const portraitPreview = (key, sampleName, samplePath) => state => ({
        text: String(state?.[key] ?? defaultFieldValue(key))
            .replace(/\{\{wordtarget\}\}/gi, String(state?.portraitPromptWordTarget || 120))
            .replace(/\{\{name\}\}/gi, sampleName)
            .replace(/\{\{path\}\}/gi, samplePath),
        usesSampleData: true,
        sampleNote: `Substitutes sample subject "${sampleName}" and configured word target.`,
    });
    entries.push(
        makeFieldEntry({
            id: 'portraits.npc',
            name: 'Portrait Prompt: NPCs & PCs',
            category: 'portraits',
            subcategory: 'Visual Prompt Templates',
            purpose: 'LLM system prompt converting NPC/PC cards into image-generation prompts.',
            whenSent: 'When generating NPC or PC portrait prompts.',
            key: 'portraitNpcSystemPrompt',
            placeholders: [{ token: '{{wordtarget}}', description: 'Target prompt word count.' }, { token: '{{name}}', description: 'Character name.' }, { token: '{{path}}', description: 'Location path.' }],
            originalLocation: { tabId: 'portraits', label: 'Portraits → NPC/PC Portrait Prompt', selector: '#rpg_portrait_npc_system_prompt' },
            preview: portraitPreview('portraitNpcSystemPrompt', 'Sera Vance', 'Ironhaven :: Market'),
        }),
        makeFieldEntry({
            id: 'portraits.character',
            name: 'Portrait Prompt: Character/Party/Combat',
            category: 'portraits',
            subcategory: 'Visual Prompt Templates',
            purpose: 'LLM system prompt converting tracker character/party/enemy blocks into image prompts.',
            whenSent: 'When generating portraits from tracker cards.',
            key: 'portraitCharacterSystemPrompt',
            placeholders: [{ token: '{{wordtarget}}', description: 'Target prompt word count.' }, { token: '{{name}}', description: 'Character name.' }, { token: '{{path}}', description: 'Location path.' }],
            originalLocation: { tabId: 'portraits', label: 'Portraits → Character Portrait Prompt', selector: '#rpg_portrait_character_system_prompt' },
            preview: portraitPreview('portraitCharacterSystemPrompt', 'Aster', 'Ironhaven :: Docks'),
        }),
        makeFieldEntry({
            id: 'portraits.location',
            name: 'Portrait Prompt: Location Scenes',
            category: 'portraits',
            subcategory: 'Visual Prompt Templates',
            purpose: 'LLM system prompt converting location lore and scene state into environment image prompts.',
            whenSent: 'When generating location / real-time Scene View artwork.',
            key: 'portraitLocationSystemPrompt',
            placeholders: [{ token: '{{wordtarget}}', description: 'Target prompt word count.' }, { token: '{{name}}', description: 'Location name.' }, { token: '{{path}}', description: 'Full location path.' }],
            originalLocation: { tabId: 'portraits', label: 'Portraits → Location Scene Prompt', selector: '#rpg_portrait_location_system_prompt' },
            preview: portraitPreview('portraitLocationSystemPrompt', 'The Guilded Anvil', 'Khelt :: Rust-Lantern District :: The Guilded Anvil'),
        }),
    );

    // 10. Game Systems Wizard & Biography Style
    entries.push(
        makeFieldEntry({
            id: 'tools.gameSystemWizard',
            name: 'Game System Wizard: Architect Prompt',
            category: 'tools',
            subcategory: 'Game System Wizard',
            purpose: 'Architect instructions guiding AI drafting of paired GM sections and Tracker modules.',
            whenSent: 'Every Game System Wizard draft/regeneration call.',
            key: 'gameSystemWizardSystemPrompt',
            emptyMeansDefault: true,
            originalLocation: { tabId: 'customization', label: 'Customization → Game System Wizard', selector: '#rpg_tracker_btn_game_system_wizard', action: 'game-system-wizard' },
        }),
        makeFieldEntry({
            id: 'tools.gameSystemSectionGenerator',
            name: 'Game System: Section Generator Framing',
            category: 'tools',
            subcategory: 'Game System Wizard',
            purpose: 'System framing for Unlock Base Section AI Assist (section-create and section-edit).',
            whenSent: 'When generating or revising an individual system prompt section via AI.',
            key: 'gameSystemSectionGeneratorPrompt',
            originalLocation: { tabId: 'customization', label: 'Customization → System Prompt Control Room', selector: '#rpg_tracker_btn_control_room', action: 'control-room' },
        }),
        makeFieldEntry({
            id: 'tools.biographyStyle',
            name: 'Biography & Persona Prose Style',
            category: 'tools',
            subcategory: 'Character Import & Bios',
            purpose: 'Shared prose style rules for persona biographies and full character card imports.',
            whenSent: 'When generating biographies or adapting character cards.',
            key: 'biographyGenerationStylePrompt',
            originalLocation: { tabId: 'portraits', label: 'Character Creator / Biography Import', selector: '' },
        }),
    );

    // 11. Read-only fixed structural & technical contracts (inspectable & searchable)
    entries.push(
        makeReadonlyEntry({
            id: 'readonly.hostedThresholdGuidance',
            name: 'Hosted Threshold Previews',
            category: 'narrator',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Supplies private destination facts at a verified hosted threshold before narration.',
            whenSent: 'With the active map when the party is at a linked gateway or entrance.',
            readonlyReason: 'Destination identity and current facts come from scoped map records.',
            getText: () => spatialPrompts.HOSTED_THRESHOLD_GUIDANCE,
        }),
        makeReadonlyEntry({
            id: 'readonly.mappedFooterGuidance',
            name: 'Mapped Location Footer Breadcrumb',
            category: 'narrator',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Requires the complete mapped path, every gateway and dungeon/interior title, and the exact occupied area in Location.',
            whenSent: 'Inside [MAPPED_SITES — INTERNAL] when mapped sites exist.',
            readonlyReason: 'Canonical geography and room identity are server-owned; the reconciliation gate projects the final footer from committed occupancy.',
            getText: () => spatialPrompts.MAPPED_FOOTER_GUIDANCE,
        }),
        makeReadonlyEntry({
            id: 'readonly.spectatorPlayerContract',
            name: 'Pilot Visibility Contract',
            category: 'tools',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Enforces the player-only context boundary, orders-vs-facts separation, and separate thought and action lines for Direct.',
            whenSent: 'Appended to every Pilot decision in Direct.',
            readonlyReason: 'Enforces fair play and prevents hidden maps, undiscovered lore, or author instructions from leaking to the player seat.',
            getText: () => SPECTATOR_PLAYER_CONTRACT,
        }),
        makeReadonlyEntry({
            id: 'readonly.directModePov',
            name: 'Direct Mode Third-Person POV',
            category: 'narrator',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Instructs the Narrator to write all narration in third person when the user is watching in Direct mode.',
            whenSent: 'Included in the Narrator system prompt whenever a Direct session is active for the chat.',
            readonlyReason: 'Keeps Direct mode narration consistent with watching the AI Pilot rather than playing as "you".',
            getText: () => DIRECT_MODE_POV_RULE,
        }),
        makeReadonlyEntry({
            id: 'readonly.shadowSpatialJudge',
            name: 'Shadow Spatial Judge (Read-Only)',
            category: 'narrator',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Independently adjudicates post-narration occupancy (stay, move, unmapped, insufficient_evidence) from redacted narration and a compact spatial graph as part of the reconciliation gate before committing occupancy.',
            whenSent: 'Before finalizeGeneration on mapped turns, and in the offline shadow replay harness.',
            readonlyReason: 'Read-only adjudication contract bound to scoped graph IDs and strict input redaction.',
            getText: () => spatialPrompts.SHADOW_SPATIAL_JUDGE,
        }),
        makeReadonlyEntry({
            id: 'readonly.spatialReconciliationJudge',
            name: 'Spatial Reconciliation Adjudicator (Read-Only)',
            category: 'narrator',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Resolves disagreements or abstentions between the Narrator Location candidate and the Shadow Spatial Judge before committing atomic occupancy.',
            whenSent: 'Only when the Narrator Location candidate and Shadow Spatial Judge disagree, or when shadow judgment abstains or fails validation.',
            readonlyReason: 'Read-only reconciliation contract bound to scoped graph IDs and strict input redaction; fails closed on uncertain verdicts.',
            getText: () => spatialPrompts.SPATIAL_RECONCILIATION_JUDGE,
        }),
        makeReadonlyEntry({
            id: 'readonly.stateMemoInjectPreamble',
            name: 'State Memo Injection Preamble',
            category: 'narrator',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Read-only authority frame injected immediately above TRACKER STATE 0 on every Narrator turn.',
            whenSent: 'Every Narrator turn inside the user-core message.',
            readonlyReason: 'Protects read-only tracker state integrity and prevents the Narrator from ignoring committed resource balances.',
            getText: () => STATE_MEMO_INJECT_PREAMBLE,
        }),
        makeReadonlyEntry({
            id: 'readonly.trackerXpAwards',
            name: 'State Tracker XP Awards',
            category: 'tracker',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Reports explicit rewards independently of sheet edits.',
            whenSent: 'XP-enabled turns use the matching distribution rule.',
            readonlyReason: 'The server validates and distributes rewards.',
            getText: () => ['shared', 'split', 'individual', 'player-only'].map(buildTrackerXpInstruction).join('\n'),
        }),
        makeReadonlyEntry({
            id: 'readonly.trackerRoundStatusExpiration',
            name: 'State Tracker Round Status Expiration',
            category: 'tracker',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Clears round-duration effects and reverses their sheet modifiers outside combat.',
            whenSent: 'Automatic State Tracker passes, including combat slices.',
            readonlyReason: 'The server checks for round-duration statuses before committing an out-of-combat tracker update.',
            getText: () => ROUND_STATUS_EXPIRATION_RULE,
        }),
        makeReadonlyEntry({
            id: 'readonly.trackerPatchProtocol',
            name: 'State Tracker [PATCH] Wire Protocol',
            category: 'tracker',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Exact syntax required for EXACT, INSERT and DELETE line edits with optional preceding context.',
            whenSent: 'Eligible automatic non-combat turns and opted-in manual tracker requests.',
            readonlyReason: 'Coupled directly to the deterministic server parser in src/multihog/tracker-stat-diff.js. Altering field names or syntax would break atomic state updates.',
            getText: () => buildTrackerPatchInstruction({ character: true, party: true, inventory: true, abilities: true, spells: true }),
        }),
        makeReadonlyEntry({
            id: 'readonly.companionActionContract',
            name: 'Companion Action Security Boundary',
            category: 'narrator',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Enforces the five permitted Companion tools and XML fallback syntax.',
            whenSent: 'Every Adventure Companion request, appended after the editable persona.',
            readonlyReason: 'Security and capability boundary ensuring the Companion can only invoke sanctioned server intents and never hallucinate UI workflows or bypass revision checks.',
            getText: () => COMPANION_ACTION_CONTRACT,
        }),
        makeReadonlyEntry({
            id: 'readonly.mapUpdaterDirect',
            name: 'Map Updater Direct Command Prompt',
            category: 'maps',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Compact JSON-operation prompt used only when executing an explicit Map Updater Direct Command.',
            whenSent: 'Manual Map Updater Direct Command runs.',
            readonlyReason: 'Enforces exact transaction operation schema (ADD_AREA, SET_ASSET, MOVE_ASSET, etc.) and idempotency IDs required by the map repository.',
            getText: () => DEFAULT_MAP_UPDATER_DIRECT_SYSTEM_PROMPT,
        }),
        makeReadonlyEntry({
            id: 'readonly.mapEvolutionDirect',
            name: 'World Evolution Direct Command Prompt',
            category: 'maps',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Compact JSON-operation prompt used only when executing an explicit World Evolution Direct Command.',
            whenSent: 'Manual World Evolution Direct Command runs.',
            readonlyReason: 'Enforces exact transaction operation schema and player-bubble freeze safety invariants.',
            getText: () => DEFAULT_MAP_EVOLUTION_DIRECT_SYSTEM_PROMPT,
        }),
        makeReadonlyEntry({
            id: 'readonly.mapEnrouteEncounter',
            name: 'World Evolution En-Route Encounter Prompt',
            category: 'maps',
            subcategory: 'Fixed Technical Contracts',
            purpose: 'Resolves mid-transit overland meetings (pass, parley, trade, or clash via ResolveClash) when two traveling parties cross on the same route.',
            whenSent: 'During World Evolution whenever two in-transit overland journeys cross paths and pass the encounter roll.',
            readonlyReason: 'Enforces the en-route encounter JSON schema, cargo custody rules, and mandatory ResolveClash combat contract.',
            getText: () => DEFAULT_MAP_ENROUTE_SYSTEM_PROMPT,
        }),
    );

    return entries;
}

const STATIC_ENTRIES = buildStaticEntries();

const EXTRA_GLOBAL_READ_FIELDS = [
    'customSysprompt', 'customSyspromptLibrary', 'syspromptSnippetDatabase', 'customFields', 'trackerModuleDatabase',
    'gameSystems', 'gameSystemDatabase', 'routerModules', 'routerCustomTags', 'npcMajorWords', 'npcMinorWords',
    'npcCoreSections', 'npcRelationshipMaxDefault', 'portraitPromptWordTarget', 'onboardingGenre',
    'onboardingUseCombatScalingGuide', 'onboardingEconomyAnchor', 'narratorDefaults', 'cyoaVisualConfig',
];
const EXTRA_CAMPAIGN_READ_FIELDS = [
    'setup', 'stockPrompts', 'modulePageSizes', 'narratorHiddenModules', 'modules', 'blockOrder', 'syspromptSectionOrder', 'syspromptModules',
    'cyoaConfig', 'narrativePacing', 'npcRelationshipBars', 'rngEnabled', 'customRng', 'diceFunctionTool',
    'diceD100Mode', 'benchTriggerMode', 'rngToolD20', 'rngToolD100', 'rngQueueD20', 'rngQueueD100',
    'economyAnchor', 'economySchema', 'progressionSettings', 'systemPromptTemplate', 'userPromptSuffix',
];
const EXTRA_SCHEDULER_READ_FIELDS = ['use24hTime', 'useDdMmYyFormat', 'initialDate', 'initialTime'];

function buildReadFields(entries) {
    const groups = {
        'global-config': new Set(EXTRA_GLOBAL_READ_FIELDS),
        'campaign-config': new Set(EXTRA_CAMPAIGN_READ_FIELDS),
        scheduler: new Set(EXTRA_SCHEDULER_READ_FIELDS),
    };
    for (const entry of entries) {
        if (entry.authority?.kind === 'field' && Object.hasOwn(groups, entry.authority.component)) {
            groups[entry.authority.component].add(entry.authority.key);
        }
    }
    return Object.freeze({
        'global-config': Object.freeze([...groups['global-config']]),
        'campaign-config': Object.freeze([...groups['campaign-config']]),
        scheduler: Object.freeze([...groups.scheduler]),
    });
}

export const PROMPT_LIBRARY_READ_FIELDS = buildReadFields(STATIC_ENTRIES);

/**
 * Returns static + dynamic prompt entries reflecting the current state
 * (custom Narrator library snippets and custom Tracker modules).
 * @param {object} state
 */
export function listPromptEntries(state = {}) {
    const entries = [...STATIC_ENTRIES];

    const customSnippets = (Array.isArray(state?.customSyspromptLibrary) ? state.customSyspromptLibrary : [])
        .filter(item => item && item.id && item.origin !== 'unlocked_base');
    const gameSystems = Array.isArray(state?.gameSystems) ? state.gameSystems : [];
    for (const snippet of customSnippets) {
        const linkedSystem = gameSystems.find(sys => sys.syspromptLibraryId === snippet.id);
        entries.push({
            id: `narrator.snippet.${snippet.id}`,
            name: `Snippet: <${snippet.tag || 'custom'}>`,
            category: 'narrator',
            subcategory: 'Custom Library Snippets',
            purpose: snippet.description || 'User-created Narrator system prompt snippet.',
            whenSent: 'Every Narrator turn while enabled in the System Prompt Control Room.',
            access: linkedSystem ? 'readonly' : 'editable',
            readonlyReason: linkedSystem
                ? `Linked to Game System "${linkedSystem.name || linkedSystem.id}". Edit it through the Game System Wizard or Manager.`
                : '',
            authority: {
                kind: 'narrator-library-snippet',
                scope: snippet.scope === 'global' ? 'global' : 'campaign',
                component: 'global-config',
                key: snippet.id,
                tag: snippet.tag,
                description: snippet.description || '',
            },
            cartridgeGroup: 'stateTracker',
            cartridgeNote: 'Exported inside customSyspromptLibrary.',
            dependencies: snippet.enabled ? 'Currently enabled.' : 'Currently disabled.',
            placeholders: [{ token: '{{user}}', description: 'Active player character name.' }],
            originalLocation: { tabId: 'customization', label: 'Customization → System Prompt Control Room', selector: '#rpg_tracker_btn_control_room', action: 'control-room' },
            getDefault: () => String(snippet.content || ''),
            getValue: s => {
                const live = (s?.customSyspromptLibrary || []).find(item => item.id === snippet.id);
                return String(live?.content ?? snippet.content ?? '');
            },
            isModified: () => true,
        });
    }

    const customFields = (Array.isArray(state?.customFields) ? state.customFields : [])
        .filter(item => item && item.id && item.tag && item.tag.toUpperCase() !== 'XP');
    for (const field of customFields) {
        entries.push({
            id: `tracker.custom.${field.id}`,
            name: `Custom Module: [${field.tag.toUpperCase()}]`,
            category: 'tracker',
            subcategory: 'Custom Tracker Modules',
            purpose: `Instructions for custom module "${field.label || field.tag}".`,
            whenSent: `Included in {{modulesText}} whenever [${field.tag.toUpperCase()}] is enabled.`,
            access: 'editable',
            readonlyReason: '',
            authority: {
                kind: 'custom-tracker-module',
                scope: field.scope === 'global' ? 'global' : 'campaign',
                component: 'global-config',
                key: field.id,
                tag: field.tag,
            },
            cartridgeGroup: 'gameSystems',
            cartridgeNote: 'Exported inside customFields.',
            dependencies: field.enabled ? 'Currently enabled.' : 'Currently disabled.',
            placeholders: [],
            originalLocation: { tabId: 'statetracker', label: `State Tracker → Custom Module ${field.tag}`, selector: '' },
            getDefault: () => String(field.prompt || ''),
            getValue: s => {
                const live = (s?.customFields || []).find(item => item.id === field.id);
                return String(live?.prompt ?? field.prompt ?? '');
            },
            isModified: () => true,
        });
    }

    return entries;
}

/** Validate structural integrity of the registry (used by regression tests). */
export function validatePromptRegistry(entries = STATIC_ENTRIES) {
    const ids = new Set();
    const errors = [];
    for (const entry of entries) {
        if (!entry.id || typeof entry.id !== 'string') errors.push('Entry missing string id.');
        else if (ids.has(entry.id)) errors.push(`Duplicate prompt id: ${entry.id}`);
        else ids.add(entry.id);
        if (!entry.name) errors.push(`${entry.id}: missing name.`);
        if (!PROMPT_CATEGORIES.some(c => c.id === entry.category)) errors.push(`${entry.id}: unknown category ${entry.category}.`);
        if (!entry.purpose) errors.push(`${entry.id}: missing purpose.`);
        if (!entry.whenSent) errors.push(`${entry.id}: missing whenSent.`);
        if (entry.access === 'readonly' && !entry.readonlyReason) errors.push(`${entry.id}: readonly entry missing readonlyReason.`);
        if (entry.authority?.kind === 'field') {
            if (!stateAuthorityForKey(entry.authority.key)) {
                errors.push(`${entry.id}: field key "${entry.authority.key}" is not registered in schema-registry.js.`);
            } else if (!PROMPT_LIBRARY_READ_FIELDS[entry.authority.component]?.includes(entry.authority.key)) {
                errors.push(`${entry.id}: field key "${entry.authority.key}" is missing from PROMPT_LIBRARY_READ_FIELDS.${entry.authority.component}.`);
            }
        }
    }
    for (const [component, keys] of Object.entries(PROMPT_LIBRARY_READ_FIELDS)) {
        const owned = new Set(componentKeys(component));
        for (const key of keys) {
            if (!owned.has(key)) errors.push(`PROMPT_LIBRARY_READ_FIELDS.${component}: unknown key "${key}".`);
        }
    }
    if (errors.length) throw new Error(`Invalid prompt registry:\n- ${errors.join('\n- ')}`);
    return true;
}

function extractMatchSnippet(text, query) {
    const source = String(text || '');
    const lower = source.toLowerCase();
    const idx = lower.indexOf(query);
    if (idx === -1) return null;
    const radius = 56;
    const start = Math.max(0, idx - radius);
    const end = Math.min(source.length, idx + query.length + radius);
    const prefix = start > 0 ? '…' : '';
    const suffix = end < source.length ? '…' : '';
    const snippet = prefix + source.slice(start, end).replace(/\s+/g, ' ') + suffix;
    const matchStart = prefix.length + (idx - start);
    return { snippet, matchStart, matchLength: query.length };
}

/**
 * Full-text search and filtering across metadata and actual prompt content.
 * @param {Array} entries
 * @param {{ query?: string, filter?: 'all'|'modified'|'cartridge'|'editable'|'readonly', category?: string|null }} options
 * @param {object} state
 */
export function searchPromptEntries(entries, { query = '', filter = 'all', category = null } = {}, state = {}) {
    const q = String(query || '').trim().toLowerCase();
    const results = [];
    for (const entry of entries) {
        if (category && entry.category !== category) continue;
        const modified = Boolean(entry.isModified(state));
        if (filter === 'modified' && !modified) continue;
        if (filter === 'cartridge' && !entry.cartridgeGroup) continue;
        if (filter === 'editable' && entry.access !== 'editable') continue;
        if (filter === 'readonly' && entry.access !== 'readonly') continue;

        if (!q) {
            results.push({ entry, modified, matchField: null, snippet: '', matchStart: 0, matchLength: 0 });
            continue;
        }

        const currentText = String(entry.getValue(state) || '');
        const defaultText = String(entry.getDefault(state) || '');
        const metaFields = [
            ['name', entry.name],
            ['subcategory', entry.subcategory],
            ['purpose', entry.purpose],
            ['whenSent', entry.whenSent],
            ['id', entry.id],
        ];
        let matched = null;
        for (const [field, value] of metaFields) {
            const hit = extractMatchSnippet(value, q);
            if (hit) {
                matched = { matchField: field, ...hit };
                break;
            }
        }
        if (!matched) {
            const bodyHit = extractMatchSnippet(currentText, q);
            if (bodyHit) matched = { matchField: 'content', ...bodyHit };
        }
        if (!matched && defaultText !== currentText) {
            const defHit = extractMatchSnippet(defaultText, q);
            if (defHit) matched = { matchField: 'default', ...defHit };
        }
        if (matched) results.push({ entry, modified, ...matched });
    }
    return results;
}
