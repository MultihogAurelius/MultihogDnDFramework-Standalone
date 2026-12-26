import { DEFAULT_CALENDAR_DATE, normalizeCalendarDate } from './calendar-date.js';
import { generateUuid } from './uuid.js';
import { multihogFetch } from './api-fetch.js';
import { getChatIdentity } from '../chat-state-client.js';
import { getRequestHeaders, main_api } from '../../script.js';
import { getChatCompletionModel, oai_settings } from '../openai.js';
import { buildGenerationProfileDraft } from '../generation-client.js';
import { resolveNativeUtilityProfile } from '../native-generation-profile.js';
import { runUtilityGeneration } from './utility-generation-client.js';
import { captureUtilityEditorContext, assertUtilityEditorContext } from './utility-editor-context.js';
import { listGenerationProfiles, selectableGenerationProfiles } from './generation-profile-client.js';
import { readCampaignLoreCatalog, readCampaignLoreContext } from './lore-catalog.js';
import { estimateWorldImportChunks } from './world-import-client.js';
import { ADVENTURE_ENTITY_BATCH_LIMIT } from '../extensions/multihog/adventure-wizard-prompts.js';
import { DEFAULT_ADVENTURE_OPENING_INSTRUCTION_PROMPT, expandPromptTemplate } from './gameplay-prompts.js';

export const WIZARD_CONNECTION_GLOBAL_FIELDS = Object.freeze([
    'connectionSource', 'connectionProfileId', 'completionPresetId',
    'routerConnectionSource', 'routerConnectionProfileId', 'routerCompletionPresetId',
    'characterCreationConnectionSource', 'characterCreationConnectionProfileId', 'characterCreationCompletionPresetId',
    'maxTokens', 'debugMode',
    'adventureWizardEntitySystemPrompt', 'adventureWizardIntegrationSystemPrompt', 'adventureWizardScenarioSystemPrompt',
]);

const MAX_WORLD_CONTEXT_CHARS = 7_500;
const MAX_OPENING_INSTRUCTION_BYTES = 24 * 1024;
const encoder = new TextEncoder();

export function readLiveNarratorConnectionInfo() {
    try {
        const draft = buildGenerationProfileDraft({
            mainApi: main_api,
            chatCompletionSettings: oai_settings,
            model: main_api === 'openai' ? getChatCompletionModel() : '',
        });
        if (!draft) {
            return { available: false, provider: '', model: '', label: 'Narrator (unsupported or unconfigured)' };
        }
        const model = String(draft.config?.model || '').trim();
        return {
            available: Boolean(model),
            provider: String(draft.provider || ''),
            model,
            label: model ? `Narrator (${model})` : 'Narrator (no model selected)',
        };
    } catch {
        return { available: false, provider: '', model: '', label: 'Narrator (unavailable)' };
    }
}

export async function loadAdventureWizardProfiles({ headers = getRequestHeaders(), fetchImpl } = {}) {
    const all = await listGenerationProfiles({ headers, fetchImpl });
    return {
        all,
        selectable: selectableGenerationProfiles(all),
    };
}

function readAgentConnection(savedSettings, agentKey) {
    if (agentKey === 'lorebook') {
        return {
            sourceLabel: 'Lorebook Agent',
            connectionSource: savedSettings.routerConnectionSource || 'default',
            connectionProfileId: savedSettings.routerConnectionProfileId || '',
            completionPresetId: savedSettings.routerCompletionPresetId || '',
        };
    }
    if (agentKey === 'tracker') {
        return {
            sourceLabel: 'State Tracker',
            connectionSource: savedSettings.connectionSource || 'default',
            connectionProfileId: savedSettings.connectionProfileId || '',
            completionPresetId: savedSettings.completionPresetId || '',
        };
    }
    if (agentKey === 'character') {
        return {
            sourceLabel: 'Character Creation',
            connectionSource: savedSettings.characterCreationConnectionSource || 'default',
            connectionProfileId: savedSettings.characterCreationConnectionProfileId || '',
            completionPresetId: savedSettings.characterCreationCompletionPresetId || '',
        };
    }
    return {
        sourceLabel: 'Narrator',
        connectionSource: 'default',
        connectionProfileId: '',
        completionPresetId: '',
    };
}

function resolveOneConnection({ choice, sourceLabel, savedSettings, profilesById, narrator, maxTokens = 0 }) {
    let conn;
    if (choice === 'narrator') {
        conn = { sourceLabel: sourceLabel || 'Narrator', connectionSource: 'default', connectionProfileId: '', completionPresetId: '' };
    } else if (choice === 'agent:lorebook') {
        conn = readAgentConnection(savedSettings, 'lorebook');
    } else if (choice === 'agent:tracker') {
        conn = readAgentConnection(savedSettings, 'tracker');
    } else if (choice === 'agent:character') {
        conn = readAgentConnection(savedSettings, 'character');
    } else if (typeof choice === 'string' && choice.startsWith('profile:')) {
        const id = choice.slice('profile:'.length);
        conn = { sourceLabel: 'Saved profile', connectionSource: 'profile', connectionProfileId: id, completionPresetId: '' };
    } else {
        conn = readAgentConnection(savedSettings, 'lorebook');
    }

    if (conn.connectionSource === 'profile') {
        const profile = conn.connectionProfileId ? profilesById.get(conn.connectionProfileId) : null;
        if (!profile) {
            const missingId = conn.connectionProfileId || '(none selected)';
            return {
                sourceLabel: conn.sourceLabel,
                profileName: `Unavailable (${missingId})`,
                model: '',
                provider: '',
                available: false,
                error: `${conn.sourceLabel} references unavailable saved profile "${missingId}". Choose another profile before launching.`,
                usesNarratorModel: false,
                connectionSettings: null,
            };
        }
        const model = String(profile.config?.model || '').trim();
        const provider = String(profile.provider || '');
        const matchesNarrator = Boolean(narrator?.available && model && narrator.model === model
            && (!provider || !narrator.provider || provider === narrator.provider));
        return {
            sourceLabel: conn.sourceLabel,
            profileName: profile.name || profile.id,
            model: model || '(default)',
            provider,
            available: true,
            error: '',
            usesNarratorModel: matchesNarrator,
            connectionSettings: {
                connectionSource: 'profile',
                connectionProfileId: profile.id,
                completionPresetId: conn.completionPresetId || '',
                ...(maxTokens ? { maxTokens } : {}),
            },
        };
    }

    if (conn.connectionSource !== 'default') {
        return {
            sourceLabel: conn.sourceLabel,
            profileName: `Unsupported (${conn.connectionSource})`,
            model: '',
            provider: '',
            available: false,
            error: `${conn.sourceLabel} uses unsupported connection source "${conn.connectionSource}".`,
            usesNarratorModel: false,
            connectionSettings: null,
        };
    }

    if (!narrator?.available) {
        return {
            sourceLabel: conn.sourceLabel,
            profileName: 'Narrator (unavailable)',
            model: '',
            provider: '',
            available: false,
            error: `${conn.sourceLabel} relies on the active Narrator connection, which is currently unavailable.`,
            usesNarratorModel: true,
            connectionSettings: null,
        };
    }

    return {
        sourceLabel: conn.sourceLabel,
        profileName: 'Narrator (Main API)',
        model: narrator.model,
        provider: narrator.provider,
        available: true,
        error: '',
        usesNarratorModel: true,
        connectionSettings: {
            connectionSource: 'default',
            connectionProfileId: '',
            completionPresetId: conn.completionPresetId || '',
            ...(maxTokens ? { maxTokens } : {}),
        },
    };
}

/**
 * Resolve run-only model connections for all wizard stages without changing saved preferences.
 * Never silently substitutes Narrator when a selected profile is unavailable.
 */
export function resolveAdventureStageConnections({
    worldChoice = 'agent:lorebook',
    scenarioChoice = 'same:world',
    savedSettings = {},
    profiles = [],
    narrator = null,
    enabledStages = {},
} = {}) {
    const profilesById = new Map((profiles || []).map(p => [p.id, p]));
    const maxTokens = Number(savedSettings.maxTokens) || 0;
    const effectiveScenarioChoice = scenarioChoice === 'same:world' ? worldChoice : scenarioChoice;

    const stageDefs = [
        { key: 'import', label: 'Stage 2 — Import', enabled: Boolean(enabledStages.import), choice: 'agent:lorebook' },
        { key: 'world', label: 'Stages 3–5 — World & Economy', enabled: enabledStages.world !== false, choice: worldChoice },
        {
            key: 'scenario',
            label: 'Stage 6 — Scenario',
            enabled: enabledStages.scenario !== false,
            choice: effectiveScenarioChoice,
            inheritedFromWorld: scenarioChoice === 'same:world',
        },
        { key: 'character', label: 'Stage 7 — Character & Player Card', enabled: enabledStages.character !== false, choice: 'agent:character' },
        { key: 'opening', label: 'Stage 8 — Opening Narration', enabled: enabledStages.opening !== false, choice: 'narrator' },
    ];

    const stages = {};
    const list = [];
    for (const def of stageDefs) {
        const resolved = resolveOneConnection({
            choice: def.choice,
            savedSettings,
            profilesById,
            narrator,
            maxTokens,
        });
        const entry = {
            ...def,
            ...resolved,
            sourceLabel: def.inheritedFromWorld ? `Same as World (${resolved.sourceLabel})` : resolved.sourceLabel,
        };
        stages[def.key] = entry;
        list.push(entry);
    }

    const enabledList = list.filter(s => s.enabled);
    const unavailableStages = enabledList.filter(s => !s.available);
    const sharedNarratorStages = enabledList.filter(s => s.key !== 'opening' && s.available && s.usesNarratorModel);

    return {
        stages,
        list,
        enabledList,
        unavailableStages,
        sharedNarratorStages,
        canLaunch: unavailableStages.length === 0,
    };
}

/**
 * Build the initial [TIME] seed block matching the campaign scheduler settings.
 * @param {object} [scheduler]
 * @returns {string}
 */
export function buildInitialTimeBlock(scheduler = {}) {
    const isCalendar = Boolean(scheduler?.useDdMmYyFormat);
    const is24h = Boolean(scheduler?.use24hTime);
    const startDateVal = isCalendar
        ? (normalizeCalendarDate(scheduler?.initialDate) ?? DEFAULT_CALENDAR_DATE)
        : 'Day 1';
    const startTimeVal = String(scheduler?.initialTime || (is24h ? '08:00' : '08:00 AM')).trim();
    return `[TIME]\nLast Rest: N/A\nCurrent Time: ${startTimeVal}, ${startDateVal}\n[/TIME]`;
}

/**
 * Ensure the campaign tracker memo contains an initial [TIME] block.
 * Refreshes a [TIME]-only onboarding seed to match updated scheduler settings,
 * prepends [TIME] if missing from a non-empty memo, and preserves existing [TIME]
 * blocks on active campaigns.
 * @param {string} currentMemo
 * @param {object} [scheduler]
 * @returns {string}
 */
export function injectInitialTimeBlock(currentMemo, scheduler = {}) {
    const timeBlock = buildInitialTimeBlock(scheduler);
    const raw = String(currentMemo || '');
    const trimmed = raw.trim();
    if (!trimmed) return timeBlock;
    if (trimmed.replace(/\[TIME\][\s\S]*?\[\/TIME\]/gi, '').trim().length === 0) {
        return timeBlock;
    }
    if (/\[TIME\][\s\S]*?\[\/TIME\]/i.test(trimmed)) return raw;
    return `${timeBlock}\n\n${trimmed}`;
}

/**
 * Estimate model calls before launch, excluding skipped stages and flagging uncertain import estimates.
 * Default full run (no import, 4 LOC, 2 FAC, 6 NPC) = 9 calls (includes Economy Anchor).
 */
export function estimateAdventureModelCalls({
    importInput = null,
    counts = { LOC: 4, FAC: 2, NPC: 6 },
    batchLimit = ADVENTURE_ENTITY_BATCH_LIMIT,
    includeEconomy = true,
    includeCharacter = true,
    includeOpening = true,
} = {}) {
    const limit = Math.max(1, Number(batchLimit) || ADVENTURE_ENTITY_BATCH_LIMIT);
    const loc = Math.max(0, Math.min(20, Math.floor(Number(counts?.LOC) || 0)));
    const fac = Math.max(0, Math.min(20, Math.floor(Number(counts?.FAC) || 0)));
    const npc = Math.max(0, Math.min(20, Math.floor(Number(counts?.NPC) || 0)));

    const importEst = importInput ? estimateWorldImportChunks(importInput) : { chunks: 0, uncertain: false };
    const locBatches = loc > 0 ? Math.ceil(loc / limit) : 0;
    const facBatches = fac > 0 ? Math.ceil(fac / limit) : 0;
    const npcBatches = npc > 0 ? Math.ceil(npc / limit) : 0;
    const entities = locBatches + facBatches + npcBatches;
    const integration = (loc + fac + npc) > 0 ? 1 : 0;
    const economy = includeEconomy ? 1 : 0;
    const scenario = includeCharacter ? 1 : 0;
    const character = includeCharacter ? 2 : 0; // Character Sheet + Player Card
    const opening = (includeCharacter && includeOpening) ? 1 : 0;
    const total = importEst.chunks + entities + integration + economy + scenario + character + opening;

    return {
        total,
        uncertain: Boolean(importEst.uncertain),
        breakdown: {
            import: importEst.chunks,
            locBatches,
            facBatches,
            npcBatches,
            entities,
            integration,
            economy,
            scenario,
            character,
            opening,
        },
    };
}

/** Build bounded world/scenario context for Character Creation (kept separate from Initial Setup). */
export function buildCharacterWorldContext({ scenario = null, openingLoreEntries = [] } = {}) {
    const parts = [];
    if (scenario?.title || scenario?.scenario) {
        parts.push(`Starting Scenario${scenario.title ? ` (${scenario.title})` : ''}:\n${String(scenario.scenario || '').trim()}`);
    }
    if (Array.isArray(openingLoreEntries) && openingLoreEntries.length) {
        const loreLines = openingLoreEntries.map(entry => {
            const label = entry.category === 'LOC' ? (entry.path || entry.label) : entry.label;
            const body = String(entry.body || entry.renderedCore || entry.content || '').replace(/\s+/g, ' ').trim().slice(0, 400);
            return `- [${entry.id}] (${entry.category}) ${label}${body ? `: ${body}` : ''}`;
        }).join('\n');
        parts.push(`Relevant World Lore:\n${loreLines}`);
    }
    const text = parts.join('\n\n').trim();
    return text.length > MAX_WORLD_CONTEXT_CHARS ? `${text.slice(0, MAX_WORLD_CONTEXT_CHARS - 1)}…` : text;
}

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
        `Begin the adventure by writing the opening scene directly in natural, immersive narration.`,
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

export async function inspectAdventureScopeState({ headers = getRequestHeaders(), fetchImpl } = {}) {
    const context = readCampaignLoreContext();
    if (!context) throw Object.assign(new Error('Load a campaign before inspecting lore.'), { code: 'LOAD_TOKEN_REQUIRED' });
    const response = await multihogFetch('/api/worldinfo/catalog', {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({ scopeId: context.scopeId, includeScopeState: true, includeBookTargets: true }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || `Catalog read failed (HTTP ${response.status}).`), { code: data.code, status: response.status });
    const bookRevisions = Object.fromEntries((data.bookTargets || []).map(b => [b.name, b.bookRevision]));
    return {
        chatId: context.chatId,
        scopeId: context.scopeId,
        scopeRevision: Number(data.scopeState?.revision ?? data.scopeRevision ?? 0),
        bookRevisions,
        entries: Array.isArray(data.entries) ? data.entries : [],
    };
}

export async function readAdventureLoreEntries(ids, { headers = getRequestHeaders(), fetchImpl } = {}) {
    const cleanIds = [...new Set((ids || []).filter(Boolean))];
    if (!cleanIds.length) return [];
    const response = await multihogFetch('/api/worldinfo/entries/read', {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({ ids: cleanIds }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || `Lore entry read failed (HTTP ${response.status}).`), { code: data.code, status: response.status });
    return (data.entries || []).map(row => ({
        id: row.id,
        category: row.category,
        label: row.entry?.comment || row.id,
        path: row.path || row.entry?.comment || row.id,
        fields: row.fields || [],
        renderedCore: row.renderedCore || '',
        content: row.entry?.content || '',
        body: [row.renderedCore, row.entry?.content].filter(Boolean).join('\n').trim(),
    }));
}

async function runAdventureUtilityIntent({ callerId, purpose, intent, connectionSettings, signal, headers = getRequestHeaders(), tracker = false }) {
    const context = captureUtilityEditorContext({ globalFields: WIZARD_CONNECTION_GLOBAL_FIELDS, tracker });
    if (!context.chat) throw Object.assign(new Error('Load a campaign before running Create Adventure.'), { code: 'LOAD_TOKEN_REQUIRED' });
    const profile = await resolveNativeUtilityProfile({
        settings: connectionSettings,
        headers,
        profileKey: callerId,
    });
    assertUtilityEditorContext(context, { ignoreGlobalRevision: true });
    const latestGlobalRevision = captureUtilityEditorContext({ globalFields: [], tracker: false }).globalView.revision;
    const run = await runUtilityGeneration({
        callerId,
        purpose,
        scope: 'campaign',
        chatId: context.chat.chatId,
        expectedChatRevision: context.chat.revision,
        expectedGlobalRevision: latestGlobalRevision,
        expectedCampaignRevision: context.campaignView.revision,
        ...(tracker ? { expectedTrackerRevision: context.trackerView.revision } : {}),
        profileId: profile.id,
        expectedProfileRevision: profile.revision,
        intent,
        headers,
        signal,
    });
    assertUtilityEditorContext(context, { ignoreGlobalRevision: true });
    return run;
}

export async function generateAdventureEntityBatch({
    category,
    count,
    genre,
    premise = '',
    extraInstructions = '',
    characterTheme = '',
    batchIndex = 0,
    batchCount = 1,
    worldMapTierPlan,
    connectionSettings,
    signal,
} = {}) {
    const run = await runAdventureUtilityIntent({
        callerId: 'adventure-wizard-entities',
        purpose: 'Adventure World Entities',
        tracker: true,
        connectionSettings,
        signal,
        intent: {
            kind: 'adventure-entities',
            category,
            count,
            genre,
            ...(premise ? { premise } : {}),
            ...(extraInstructions ? { extraInstructions } : {}),
            ...(characterTheme ? { characterTheme } : {}),
            ...(worldMapTierPlan ? { worldMapTierPlan } : {}),
            batchIndex,
            batchCount,
        },
    });
    if (!run.output?.batch) throw Object.assign(new Error('Server returned no validated entity batch.'), { code: 'INVALID_ADVENTURE_ENTITIES_OUTPUT' });
    return run.output.batch;
}

export async function readAdventureWorldMap({
    chatId,
    headers = getRequestHeaders(),
    fetchImpl,
} = {}) {
    if (!chatId) throw Object.assign(new Error('Load a campaign before viewing the world map.'), { code: 'LOAD_TOKEN_REQUIRED' });
    const response = await multihogFetch('/api/multihog/maps/world', {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({ action: 'gm', chatId }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || `Failed to load world map (HTTP ${response.status}).`);
        error.code = data.code || 'WORLD_MAP_READ_FAILED';
        error.status = response.status;
        throw error;
    }
    return data;
}

export async function deleteAdventureWorldMap({
    chatId,
    source,
    deleteLocations = false,
    mutationId = generateUuid(),
    headers = getRequestHeaders(),
    fetchImpl,
} = {}) {
    if (!chatId || !source) throw Object.assign(new Error('Load a world map before deleting it.'), { code: 'LOAD_TOKEN_REQUIRED' });
    const response = await multihogFetch('/api/multihog/maps/world', {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({
            action: 'delete',
            chatId,
            source,
            mutationId,
            ...(deleteLocations ? { deleteLocations: true } : {}),
        }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || `Failed to delete world map (HTTP ${response.status}).`);
        error.code = data.code || 'WORLD_MAP_DELETE_FAILED';
        error.status = response.status;
        throw error;
    }
    return data;
}

export async function planAdventureWorldRoutes({
    chatId,
    mutationId = generateUuid(),
    headers = getRequestHeaders(),
    fetchImpl,
} = {}) {
    if (!chatId) throw Object.assign(new Error('Load a campaign before planning world routes.'), { code: 'LOAD_TOKEN_REQUIRED' });
    const response = await multihogFetch('/api/multihog/maps/world', {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({ action: 'plan-routes', chatId, mutationId }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || `Failed to generate world routes (HTTP ${response.status}).`);
        error.code = data.code || 'WORLD_ROUTES_FAILED';
        error.status = response.status;
        throw error;
    }
    return data;
}

export async function revealAdventureInitialWorld({
    chatId,
    scenario = '',
    referenceIds = [],
    characterSummary = '',
    mutationId = generateUuid(),
    headers = getRequestHeaders(),
    fetchImpl,
} = {}) {
    if (!chatId) return { ok: true, skipped: true, sitesRevealed: 0, routesRevealed: 0 };
    const response = await multihogFetch('/api/multihog/maps/world', {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({
            action: 'reveal-initial',
            chatId,
            scenario,
            referenceIds,
            characterSummary,
            mutationId,
        }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || `Failed to reveal starting world map knowledge (HTTP ${response.status}).`);
        error.code = data.code || 'WORLD_REVEAL_FAILED';
        error.status = response.status;
        throw error;
    }
    return data;
}

export async function commitAdventureEntityBatch({
    scopeId,
    expectedScopeRevision,
    expectedBookRevisions,
    entities,
    mutationId = generateUuid(),
    headers = getRequestHeaders(),
    fetchImpl,
} = {}) {
    const identity = getChatIdentity();
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken) {
        throw Object.assign(new Error('A loaded SQLite chat is required to commit entities.'), { code: 'LOAD_TOKEN_REQUIRED' });
    }
    const response = await multihogFetch('/api/multihog/adventure/entities/commit', {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({
            chatId: identity.chatId,
            expectedChatRevision: identity.revision,
            loadToken: identity.loadToken,
            scopeId,
            expectedScopeRevision,
            expectedBookRevisions,
            entities,
            mutationId,
        }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || `Entity commit failed (HTTP ${response.status}).`);
        error.code = data.code || 'ADVENTURE_COMMIT_FAILED';
        error.status = response.status;
        throw error;
    }
    return data;
}

export async function generateAdventureIntegration({
    genre,
    premise = '',
    extraInstructions = '',
    characterTheme = '',
    generatedEntryIds = [],
    connectionSettings,
    signal,
} = {}) {
    const run = await runAdventureUtilityIntent({
        callerId: 'adventure-wizard-integration',
        purpose: 'Adventure World Integration',
        tracker: false,
        connectionSettings,
        signal,
        intent: {
            kind: 'adventure-integration',
            genre,
            ...(premise ? { premise } : {}),
            ...(extraInstructions ? { extraInstructions } : {}),
            ...(characterTheme ? { characterTheme } : {}),
            generatedEntryIds,
        },
    });
    if (!run.output?.integration) throw Object.assign(new Error('Server returned no validated world integration.'), { code: 'INVALID_ADVENTURE_INTEGRATION_OUTPUT' });
    return run.output.integration;
}

export async function commitAdventureIntegrationBatch({
    scopeId,
    expectedScopeRevision,
    expectedBookRevisions,
    allowedEntryIds,
    updates,
    mutationId = generateUuid(),
    headers = getRequestHeaders(),
    fetchImpl,
} = {}) {
    const identity = getChatIdentity();
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken) {
        throw Object.assign(new Error('A loaded SQLite chat is required to commit world integration.'), { code: 'LOAD_TOKEN_REQUIRED' });
    }
    const response = await multihogFetch('/api/multihog/adventure/integration/commit', {
        method: 'POST',
        headers,
        fetchImpl,
        body: JSON.stringify({
            chatId: identity.chatId,
            expectedChatRevision: identity.revision,
            loadToken: identity.loadToken,
            scopeId,
            expectedScopeRevision,
            expectedBookRevisions,
            allowedEntryIds,
            updates,
            mutationId,
        }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || `World integration commit failed (HTTP ${response.status}).`);
        error.code = data.code || 'ADVENTURE_INTEGRATION_COMMIT_FAILED';
        error.status = response.status;
        throw error;
    }
    return data;
}

export async function generateAdventureEconomyAnchor({
    genre,
    premise = '',
    extraInstructions = '',
    characterTheme = '',
    existingInventory = '',
    connectionSettings,
    signal,
} = {}) {
    const cleanInventory = String(existingInventory || '').trim().slice(0, 4000);
    const run = await runAdventureUtilityIntent({
        callerId: 'adventure-wizard-economy',
        purpose: 'Adventure Economy Anchor',
        tracker: false,
        connectionSettings,
        signal,
        intent: {
            kind: 'adventure-economy',
            genre,
            ...(premise ? { premise } : {}),
            ...(extraInstructions ? { extraInstructions } : {}),
            ...(characterTheme ? { characterTheme } : {}),
            ...(cleanInventory ? { existingInventory: cleanInventory } : {}),
        },
    });
    const economyAnchor = String(run.output?.economyAnchor ?? run.output?.content ?? '').trim();
    const economySchema = run.output?.economySchema ?? null;
    if (!economyAnchor) throw Object.assign(new Error('Server returned no validated economy anchor.'), { code: 'INVALID_ADVENTURE_ECONOMY_OUTPUT' });
    return { economyAnchor, economySchema };
}

export async function generateAdventureScenario({
    genre,
    premise = '',
    startingCircumstances = '',
    extraInstructions = '',
    economyAnchor = '',
    connectionSettings,
    signal,
} = {}) {
    const cleanEconomy = String(economyAnchor || '').trim();
    const run = await runAdventureUtilityIntent({
        callerId: 'adventure-wizard-scenario',
        purpose: 'Adventure Initial Scenario',
        tracker: false,
        connectionSettings,
        signal,
        intent: {
            kind: 'adventure-scenario',
            genre,
            ...(premise ? { premise } : {}),
            ...(startingCircumstances ? { startingCircumstances } : {}),
            ...(extraInstructions ? { extraInstructions } : {}),
            ...(cleanEconomy ? { economyAnchor: cleanEconomy } : {}),
        },
    });
    if (!run.output?.scenario) throw Object.assign(new Error('Server returned no validated initial scenario.'), { code: 'INVALID_ADVENTURE_SCENARIO_OUTPUT' });
    return run.output.scenario;
}

export async function generateAdventureAutofill({
    genre = 'fantasy',
    instructions = '',
    page = 'all',
    currentFields = null,
    worldMapsEnabled = true,
    createCharacter = true,
    hasImport = false,
    connectionSettings,
    signal,
    headers = getRequestHeaders(),
} = {}) {
    const context = captureUtilityEditorContext({ globalFields: WIZARD_CONNECTION_GLOBAL_FIELDS, tracker: false });
    const profile = await resolveNativeUtilityProfile({
        settings: connectionSettings,
        headers,
        profileKey: 'adventure-wizard-autofill',
    });
    assertUtilityEditorContext(context, { ignoreGlobalRevision: true });
    const latestGlobalRevision = captureUtilityEditorContext({ globalFields: [], tracker: false }).globalView.revision;
    const cleanInstructions = String(instructions || '').trim();
    const run = await runUtilityGeneration({
        callerId: 'adventure-wizard-autofill',
        purpose: 'Adventure Wizard Auto-Fill',
        scope: context.chat ? 'campaign' : 'global',
        ...(context.chat ? {
            chatId: context.chat.chatId,
            expectedChatRevision: context.chat.revision,
            expectedCampaignRevision: context.campaignView.revision,
        } : {}),
        expectedGlobalRevision: latestGlobalRevision,
        profileId: profile.id,
        expectedProfileRevision: profile.revision,
        intent: {
            kind: 'adventure-autofill',
            genre,
            ...(page && page !== 'all' ? { page } : {}),
            ...(currentFields && typeof currentFields === 'object' ? { currentFields } : {}),
            ...(cleanInstructions ? { instructions: cleanInstructions } : {}),
            worldMapsEnabled: Boolean(worldMapsEnabled),
            createCharacter: Boolean(createCharacter),
            hasImport: Boolean(hasImport),
        },
        headers,
        signal,
    });
    assertUtilityEditorContext(context, { ignoreGlobalRevision: true });
    if (!run.output?.autofill) {
        throw Object.assign(new Error('Server returned no validated auto-fill draft.'), { code: 'INVALID_ADVENTURE_AUTOFILL_OUTPUT' });
    }
    return run.output.autofill;
}

export { readCampaignLoreCatalog };
