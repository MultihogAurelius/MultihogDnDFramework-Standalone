import { withWorldInstructions } from './world-instructions.js';
import { GAMEPLAY_GLOBAL_PROMPT_DEFAULTS } from '../../public/scripts/multihog/gameplay-prompts.js';
import { buildDicePayload, validateDiceIntent } from './dice-builder.js';
import { MultihogStateError } from './errors.js';
import { validatePreparationIntent, buildPreparationPayload } from './spell-preparation.js';
import { buildThemeGenerationPayload, validateThemeIntent } from './theme-generation.js';
import { buildCustomFieldGenerationPayload, validateCustomFieldIntent } from './custom-field-generation.js';
import { buildModuleEditPayload, validateModuleEditIntent } from './module-generation.js';
import { buildBiographyPayload, buildSillyTavernImportPayload, validateBiographyIntent, validateSillyTavernImportIntent } from './biography-generation.js';
import { buildNpcEditPayload, validateNpcEditIntent } from './npc-edit-generation.js';
import { buildNpcGenerationPayload, validateNpcGenerationIntent } from './npc-generation.js';
import { buildPortraitPayload, validatePortraitIntent } from './portrait-generation.js';
import { buildGameSystemPayload, validateGameSystemIntent } from './game-system-generation.js';
import { buildCompanionPayload, validateCompanionIntent } from './companion-context.js';
import { buildSpectatorPilotPayload, validateSpectatorPilotIntent } from './spectator-context.js';
import { buildLevelUpPayload, validateLevelUpIntent } from './level-up-generation.js';
import {
    buildAdventureAutofillPayload,
    buildAdventureEconomyPayload,
    buildAdventureEntitiesPayload,
    buildAdventureIntegrationPayload,
    buildAdventureScenarioPayload,
    validateAdventureAutofillIntent,
    validateAdventureEconomyIntent,
    validateAdventureEntitiesIntent,
    validateAdventureIntegrationIntent,
    validateAdventureScenarioIntent,
} from './adventure-generation.js';

const definitions = {
    'map-studio': {
        purpose: 'Map Studio', scopes: ['global', 'campaign'], kind: 'map-studio', error: 'INVALID_STUDIO_INTENT',
        validate(intent, scope) {
            if (!['expansion', 'audit', 'history', 'chronicle', 'world', 'geography'].includes(intent.task)
                || typeof intent.instructions !== 'string' || intent.instructions.length > 8000) {
                throw new MultihogStateError('Choose a smaller selection or report.', 'INVALID_STUDIO_INTENT', 400);
            }
            if (intent.task === 'chronicle') {
                if (intent.records !== undefined) {
                    throw new MultihogStateError('Chronicle requests must reference a committed simulation tick on the server.', 'INVALID_STUDIO_INTENT', 400);
                }
                const target = intent.target;
                const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                if (!target || typeof target !== 'object' || Array.isArray(target)
                    || !['world', 'campaign'].includes(target.ownerKind)
                    || typeof target.ownerId !== 'string' || !uuid.test(target.ownerId)
                    || typeof target.tickId !== 'string' || !target.tickId.trim() || target.tickId.length > 256
                    || (target.jobId !== undefined && (typeof target.jobId !== 'string' || target.jobId.length > 256))
                    || (target.scopeId !== undefined && (typeof target.scopeId !== 'string' || target.scopeId.length > 256))
                    || (target.audience !== undefined && target.audience !== 'author')
                    || (target.siteId !== undefined && (typeof target.siteId !== 'string' || target.siteId.length > 256))
                    || (target.regenerate !== undefined && typeof target.regenerate !== 'boolean')
                    || (target.expectedAccountRevision !== undefined && (!Number.isSafeInteger(target.expectedAccountRevision) || target.expectedAccountRevision < 0))
                    || (target.inputTokenBudget !== undefined && (!Number.isSafeInteger(target.inputTokenBudget) || target.inputTokenBudget < 1 || target.inputTokenBudget > 20_000))) {
                    throw new MultihogStateError('Supply a valid committed Chronicle tick target.', 'INVALID_STUDIO_INTENT', 400);
                }
                if ((target.ownerKind === 'world' && scope !== 'global')
                    || (target.ownerKind === 'campaign' && scope !== 'campaign')) {
                    throw new MultihogStateError('Chronicle target scope does not match the request.', 'INVALID_STUDIO_INTENT', 400);
                }
                return;
            }
            if (!intent.records || typeof intent.records !== 'object' || JSON.stringify(intent.records).length > 100000) {
                throw new MultihogStateError('Choose a smaller selection or report.', 'INVALID_STUDIO_INTENT', 400);
            }
        },
        build({ task, instructions, records }, settings) {
            const contract = task === 'geography' ? {
                output: 'Return only a JSON object in the same format as records.draft. Preserve all unrelated entries and fields.',
                placement: 'Use placement with relativeTo (an existing site or territory ID), bearing (degrees clockwise from north), distance, and unit ("km"). Use radius and unit for territory size. Preserve site and territory discovery unless requested.',
                identity: 'Keep existing IDs. For a new location omit its ID and use $record:N in geography and parent references, where N is the zero-based index among new locations. Use T1 for territories, T2 for sites, and T3 for localities.',
                routes: 'Use from and to site IDs. Keep existing route IDs. Use remove:true on a route to remove it. Omit IDs for new routes.',
            } : undefined;
            const request = JSON.stringify({ task, instructions, records, contract });
            const key = task === 'chronicle' ? 'chronicleSystemPrompt' : task === 'world' ? 'worldDraftSystemPrompt' : 'mapStudioSystemPrompt';
            return { messages: [
                { role: 'system', content: settings[key]?.trim() || GAMEPLAY_GLOBAL_PROMPT_DEFAULTS[key] },
                { role: 'user', content: ['history', 'world', 'chronicle'].includes(task) ? request : withWorldInstructions(request, settings, records.siteId, 'architect') },
            ], tools: [], policy: { macroExpansion: 'literal', outputCleanup: 'none', providerStreaming: true,
                ...(task === 'chronicle' ? { resultContract: 'chronicle-v1' } : {}) } };
        },
    },
    'dice-builder': { purpose: 'Dice Builder', scopes: ['global'], kind: 'dice-builder', error: 'INVALID_DICE_INTENT', validate: validateDiceIntent, build: buildDicePayload },
    'companion-turn': { purpose: 'Adventure Companion', scopes: ['global', 'campaign'], kind: 'companion-turn', tracker: 'campaign', companion: 'campaign',
        error: 'INVALID_COMPANION_INTENT', validate: validateCompanionIntent, build: buildCompanionPayload },
    'spectator-pilot': { purpose: 'Spectator Pilot', scopes: ['campaign'], kind: 'spectator-pilot', tracker: true,
        error: 'INVALID_SPECTATOR_INTENT', validate: validateSpectatorPilotIntent, build: buildSpectatorPilotPayload },
    'game-system-preview': { purpose: 'Game Systems Wizard', scopes: ['global', 'campaign'], kind: 'game-system', tracker: 'campaign',
        error: 'INVALID_GAME_SYSTEM_INTENT', validate: validateGameSystemIntent, build: buildGameSystemPayload },
    'portrait-subject': { purpose: 'Visual Prompt', scopes: ['campaign'], kind: 'visual-prompt', tracker: true, visual: true,
        error: 'INVALID_PORTRAIT_INTENT', validate: validatePortraitIntent, build: buildPortraitPayload },
    ...Object.fromEntries(['minimal-review', 'adapt', 'freeform', 'archetype'].map(mode => [`panel-npc-${mode}`, {
        purpose: 'NPC Creator', scopes: ['campaign'], kind: `npc-${mode}`, tracker: true,
        error: 'INVALID_NPC_GENERATION_INTENT', validate: validateNpcGenerationIntent, build: buildNpcGenerationPayload,
    }])),
    'panel-npc-ai-edit': { purpose: 'NPC Entry Editor', scopes: ['campaign'], kind: 'npc-entry-edit', error: 'INVALID_NPC_EDIT_INTENT', validate: validateNpcEditIntent, build: buildNpcEditPayload },
    'panel-pc-ai-edit': { purpose: 'Player Card Editor', scopes: ['campaign'], kind: 'player-card-edit', error: 'INVALID_BIOGRAPHY_INTENT', tracker: true, validate: validateBiographyIntent, build: buildBiographyPayload },
    'sillytavern-card-import': { purpose: 'SillyTavern Import', scopes: ['global'], kind: 'sillytavern-card-import',
        error: 'INVALID_BIOGRAPHY_INTENT', validate: validateSillyTavernImportIntent, build: buildSillyTavernImportPayload },
    'theme-wizard': { purpose: 'Theme Wizard', scopes: ['global'], kind: 'tracker-theme', error: 'INVALID_THEME_INTENT', validate: validateThemeIntent, build: buildThemeGenerationPayload },
    'custom-field-ai': { purpose: 'Custom Field Creator', scopes: ['global', 'campaign'], kind: 'custom-field', error: 'INVALID_CUSTOM_FIELD_INTENT', validate: validateCustomFieldIntent, build: buildCustomFieldGenerationPayload },
    'ui-custom-module-ai': { purpose: 'Custom Module Editor', scopes: ['global', 'campaign'], kind: 'custom-module-edit', error: 'INVALID_MODULE_EDIT_INTENT', validate: validateModuleEditIntent, build: buildModuleEditPayload },
    'ui-stock-module-ai': { purpose: 'Stock Module Editor', scopes: ['campaign'], kind: 'stock-module-edit', error: 'INVALID_MODULE_EDIT_INTENT', validate: validateModuleEditIntent, build: buildModuleEditPayload },
    'character-creator-persona-bio': { purpose: 'Character Biography', scopes: ['campaign'], kind: 'persona-biography', error: 'INVALID_BIOGRAPHY_INTENT', tracker: true, validate: validateBiographyIntent, build: buildBiographyPayload },
    'character-creator-pc-import-minimal': { purpose: 'Character Biography', scopes: ['campaign'], kind: 'pc-import-minimal', error: 'INVALID_BIOGRAPHY_INTENT', tracker: true, validate: validateBiographyIntent, build: buildBiographyPayload },
    'character-creator-pc-import-full': { purpose: 'Character Biography', scopes: ['campaign'], kind: 'pc-import-full', error: 'INVALID_BIOGRAPHY_INTENT', tracker: true, validate: validateBiographyIntent, build: buildBiographyPayload },
    'adventure-wizard-entities': { purpose: 'Adventure World Entities', scopes: ['campaign'], kind: 'adventure-entities', error: 'INVALID_ADVENTURE_ENTITIES_INTENT', tracker: true, validate: validateAdventureEntitiesIntent, build: buildAdventureEntitiesPayload },
    'adventure-wizard-integration': { purpose: 'Adventure World Integration', scopes: ['campaign'], kind: 'adventure-integration', error: 'INVALID_ADVENTURE_INTEGRATION_INTENT', validate: validateAdventureIntegrationIntent, build: buildAdventureIntegrationPayload },
    'adventure-wizard-economy': { purpose: 'Adventure Economy Anchor', scopes: ['campaign'], kind: 'adventure-economy', error: 'INVALID_ADVENTURE_ECONOMY_INTENT', validate: validateAdventureEconomyIntent, build: buildAdventureEconomyPayload },
    'adventure-wizard-scenario': { purpose: 'Adventure Initial Scenario', scopes: ['campaign'], kind: 'adventure-scenario', error: 'INVALID_ADVENTURE_SCENARIO_INTENT', validate: validateAdventureScenarioIntent, build: buildAdventureScenarioPayload },
    'adventure-wizard-autofill': { purpose: 'Adventure Wizard Auto-Fill', scopes: ['global', 'campaign'], kind: 'adventure-autofill', error: 'INVALID_ADVENTURE_AUTOFILL_INTENT', validate: validateAdventureAutofillIntent, build: buildAdventureAutofillPayload },
    'spell-preparation': { purpose: 'Spell Preparation', scopes: ['campaign'], kinds: ['rest-eligibility', 'spell-advice'], tracker: true, error: 'INVALID_PREPARATION_INTENT', validate: validatePreparationIntent, build: buildPreparationPayload },
    'level-up-agent': { purpose: 'Level-Up Agent', scopes: ['campaign'], kinds: ['level-up', 'level-up-resolve'], tracker: true, error: 'INVALID_LEVEL_UP_INTENT', validate: validateLevelUpIntent, build: buildLevelUpPayload },
};

const matchesKind = (spec, kind) => Array.isArray(spec?.kinds) ? spec.kinds.includes(kind) : spec?.kind === kind;

export function validateUtilityIntentRequest(request) {
    if (request.callerId === 'game-systems-wizard') throw new MultihogStateError('Browser-built Wizard prompts are no longer supported. Reload the first-party client.', 'INVALID_GAME_SYSTEM_INTENT', 400);
    if (['portrait-character', 'portrait-npc', 'portrait-location'].includes(request.callerId)) {
        throw new MultihogStateError('Browser-built portrait prompts are no longer supported. Reload the first-party client.', 'INVALID_PORTRAIT_INTENT', 400);
    }
    const registered = Object.hasOwn(definitions, request.callerId) ? definitions[request.callerId] : null;
    const spec = registered || Object.values(definitions).find(item => matchesKind(item, request.intent?.kind));
    if (!spec && request.intent === undefined) return null;
    const fail = () => { throw new MultihogStateError('Intent jobs require matching identity, inspected revisions and server-owned prompt policy.', spec?.error || 'INVALID_UTILITY_INTENT', 400); };
    const liveCompanionSnapshot = spec?.companion === 'campaign' && request.scope === 'campaign';
    if (!spec || !request.intent || registered !== spec || request.purpose !== spec.purpose
        || !spec.scopes.includes(request.scope) || !matchesKind(spec, request.intent.kind)
        || !Number.isSafeInteger(request.expectedGlobalRevision) || request.expectedGlobalRevision < 0
        || (request.scope === 'campaign' && (liveCompanionSnapshot
            ? (request.expectedCampaignRevision != null && (!Number.isSafeInteger(request.expectedCampaignRevision) || request.expectedCampaignRevision < 0))
            : (!Number.isSafeInteger(request.expectedCampaignRevision) || request.expectedCampaignRevision < 0)))
        || (spec?.tracker && (spec.tracker !== 'campaign' || request.scope === 'campaign') && (liveCompanionSnapshot
            ? (request.expectedTrackerRevision != null && (!Number.isSafeInteger(request.expectedTrackerRevision) || request.expectedTrackerRevision < 0))
            : (!Number.isSafeInteger(request.expectedTrackerRevision) || request.expectedTrackerRevision < 0)))
        || (spec?.visual && (!Number.isSafeInteger(request.expectedVisualRevision) || request.expectedVisualRevision < 0))
        || (spec?.companion && (spec.companion !== 'campaign' || request.scope === 'campaign') && (!Number.isSafeInteger(request.expectedCompanionRevision) || request.expectedCompanionRevision < 0))
        || (request.scope === 'global' && spec?.companion && (request.chatId != null || request.expectedChatRevision != null
            || request.expectedCampaignRevision !== undefined || request.expectedTrackerRevision !== undefined
            || request.expectedCompanionRevision !== undefined))
        || request.messages !== undefined || !Array.isArray(request.tools) || request.tools.length
        || !request.policy || typeof request.policy !== 'object' || Array.isArray(request.policy) || Object.keys(request.policy).length) fail();
    spec.validate(request.intent, request.scope);
    return spec;
}
