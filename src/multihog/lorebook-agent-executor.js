import { pinTravelSite } from './party-travel.js';
import { isWorldMapsEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';
import { agentGeography, geographyReferences, neighborhood, resolvePartyPlacement, spatialTools } from './spatial-context.js';
import { jsonSyntaxHint } from '../../public/scripts/extensions/multihog/model-json-error.js';
import { modelCorrection } from './model-correction.js';
import { CAMPAIGN_DATE_PATTERN, normalizeCalendarDates } from '../../public/scripts/multihog/calendar-date.js';
import { generationSettings } from './generation-settings.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { getJobGenerationRun } from './derived-rebuild.js';
import { DEFAULT_MODULES, MODULE_BOOK_CATEGORY } from '../../public/scripts/extensions/multihog/src/state/default-modules.js';
import { buildKeyringText, isConcatenatedNameDump } from '../../public/scripts/extensions/multihog/src/state/lorebook-keyring.js';
import { findNthUserMessageStartIdx, formatAgentChatLogFromIndex } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { MultihogStateError } from './errors.js';
import { redactSecrets, resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { stripProviderContinuityFromMessages } from '../openai-responses-adapter.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { isWorldReportEntry } from '../../public/scripts/extensions/multihog/src/state/lore-entry-role.js';
import { violatesLoreSummaryPolicy, validateLorebookEventMutation, prepareLorebookRewrite, validateLorebookAppend, validateLorebookConsolidation, validateLorebookRecord } from './lorebook-mutation-policy.js';
import { prepareLorebookCoreUpdates, resolveLorebookCoreMutability } from './lorebook-core-updates.js';
import { prepareInitialNpcRelationships } from './lorebook-initial-relationships.js';
import { composeLorebookAgentPrompt } from './lorebook-agent-prompt.js';
import { LOREBOOK_CLEANUP_INSTRUCTIONS, prepareLorebookCleanup, selectLorebookCleanupCandidates } from './lorebook-cleanup.js';
import {
    DEFAULT_LOREBOOK_COMBAT_AFTERMATH_PROMPT,
    DEFAULT_LOREBOOK_WORLD_IMPORT_INSTRUCTIONS,
} from '../../public/scripts/multihog/gameplay-prompts.js';
import { LOREBOOK_FULL_AUDIT_INSTRUCTION } from '../../public/scripts/extensions/multihog/src/state/module-instructions.js';
import { measurePromptText } from './prompt-accounting.js';
import { executeSceneArchive } from './scene-archive.js';
import { composeLorebookAgentContext, lorebookVisibleContent, scopedActiveLoreIds, searchLorebookVisibleBodies, visibleLorebookCatalog }
    from './lorebook-agent-context.js';
import { normalizeFieldsInput } from '../lorebooks/entity-fields.js';
import { leafLocationName, normalizeLocationTier, validLocationTier } from '../lorebooks/location-tree.js';
import { isReservedLocationMarker } from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { emptyWorld } from '../lorebooks/spatial-world.js';
import { isTieredLocation, LOCATION_FIELDS_TOOL, overviewMapVersion, prepareLocationOverviews } from './location-overview.js';
import { LOCATION_OVERVIEW_AUTONOMOUS, LOCATION_OVERVIEW_REVIEW } from '../../public/scripts/multihog/location-overview-prompt.js';

export const LOREBOOK_AGENT_JOB_KIND = 'lorebook-agent';
export const LOREBOOK_AGENT_LEASE_MS = 3 * 60 * 1000;
const MAX_TOOL_ROUNDS = 5;

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function runtimeSettings(repository, run) {
    return generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
        MULTIHOG_COMPONENTS.SCHEDULER,
    ]);
}

function enabledCategories(settings) {
    const modules = asObject(settings.routerModules);
    const stock = Object.entries(modules)
        .filter(([id, module]) => Object.hasOwn(DEFAULT_MODULES, id) && module?.enabled !== false && module?.tag)
        .map(([, module]) => String(module.tag).trim().toUpperCase());
    const custom = (settings.routerCustomTags || [])
        .filter(module => module?.enabled !== false && module?.tag)
        .map(module => String(module.tag).trim().toUpperCase());
    return [...new Set([...stock, ...custom])];
}

function categoryBook(category, settings, catalog, scopeBooks, lore) {
    const tag = String(category || 'WI').trim().toUpperCase() || 'WI';
    const existing = catalog.find(row => String(row.category).toUpperCase() === tag)?.book;
    if (existing) return existing;
    const moduleKey = Object.entries(asObject(settings.routerModules))
        .find(([, module]) => String(module?.tag || '').toUpperCase() === tag)?.[0];
    const suffix = MODULE_BOOK_CATEGORY[moduleKey] || (tag === 'WI' ? 'Lore' : tag);
    const matching = (scopeBooks || []).find(name => String(name).toLowerCase().endsWith(`_${String(suffix).toLowerCase()}`));
    if (matching) return matching;
    const prefix = String(settings.routerCampaignPrefix || '').trim();
    const preferred = prefix ? `${prefix}_${suffix}` : suffix;
    // A book name is only a creation label. Another campaign may already own it.
    for (let index = 1; ; index++) {
        const name = index === 1 ? preferred : `${preferred} (${index})`;
        const scoped = scopeBooks.find(book => book.toLowerCase() === name.toLowerCase());
        if (scoped) return scoped;
        if (!lore.getBookRevision(name)) return name;
    }
}

function toolDefinitions(categories, settings, manual, locationFields) {
    const {
        npcCoreFields,
        pcCoreFields,
        coreFields,
        npcAppearanceAllowed,
        npcEquipmentAllowed,
        pcAppearanceAllowed,
        pcEquipmentAllowed,
    } = resolveLorebookCoreMutability(settings, manual);
    const visualTargetDesc = (npcOk, pcOk) => npcOk && pcOk
        ? 'Scoped NPC compact ID, or PC for the linked player card.'
        : npcOk ? 'Scoped NPC compact ID.' : 'PC for the linked player card.';
    const visualUpdate = (description, idDesc) => ({ type: 'array', description, items: { type: 'object',
        properties: { id: { type: 'string', description: idDesc },
            content: { type: 'string', description: 'Only the new field value. No section headers, CORE or MAP delimiters.' } },
        required: ['id', 'content'], additionalProperties: false } });
    const coreIdDesc = npcCoreFields.length && pcCoreFields.length
        ? 'Scoped NPC compact ID, or PC for mutable PC sections.'
        : npcCoreFields.length ? 'Scoped NPC compact ID. Not PC.' : 'PC for mutable PC sections.';
    const coreDesc = manual
        ? (pcCoreFields.length
            ? 'Explicit manual NPC identity-field update, or mutable PC section update.'
            : 'Explicit manual NPC identity-field update.')
        : (npcCoreFields.length && pcCoreFields.length
            ? `Automatic NPC core updates (${npcCoreFields.join(', ')}) and mutable PC updates (${pcCoreFields.join(', ')}).`
            : npcCoreFields.length
                ? `Automatic NPC core updates (${npcCoreFields.join(', ')}).`
                : `Automatic PC core updates (${pcCoreFields.join(', ')}).`);
    return [{
        type: 'function',
        function: {
            name: 'grep_lore',
            description: 'Search scoped entry bodies for one fact or short phrase. Never use search to establish whether an entity exists; the archive index is complete.',
            parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        },
    }, {
        type: 'function',
        function: {
            name: 'read_entry',
            description: 'Read one archived entry body by immutable compact ID.',
            parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        },
    }, {
        type: 'function',
        function: {
            name: 'commit',
            description: 'Atomically commit all lore, structured identity fields, and activation changes, then finish. Rewrite and consolidation touch narrative chronicles only; identity fields live in fields and are edited via core/appearance/equipment.',
            parameters: {
                type: 'object',
                properties: {
                    ...(locationFields ? { location_fields: LOCATION_FIELDS_TOOL } : {}),
                    record: { type: 'array', description: 'One item per new entity. Each item must supply nonempty fields or chronicle content.',
                        items: { type: 'object', properties: {
                            label: { type: 'string' }, keys: { type: 'array', maxItems: 6, items: { type: 'string' } },
                            fields: { type: 'object', minProperties: 1, additionalProperties: { type: 'string' },
                                description: 'Structured identity fields keyed by section name (e.g. Species, Body, Worn Equipment, Personality, Combat Profile, Overview). Every value MUST be a single plain string — never a JSON array; join bulleted lists (such as Strengths or Flaws) with newlines.' },
                            content: { type: 'string', minLength: 1, description: 'Chronicle narrative lines (optional when fields carries the identity).' },
                            category: { type: 'string', enum: categories },
                            parentId: { type: 'string', description: 'LOC records only. Use an existing LOC compact ID from context or a $record:N reference to an earlier LOC record. Label is the local child name.' },
                        }, required: ['label', 'category'], anyOf: [{ required: ['fields'] }, { required: ['content'] }], additionalProperties: false } },
                    update: { type: 'array', items: { type: 'object', properties: {
                        id: { type: 'string' }, content: { type: 'string' },
                    }, required: ['id', 'content'] } },
                    rewrite: { type: 'array', items: { type: 'object', properties: {
                        id: { type: 'string' },
                        content: { type: 'string', description: 'Narrative chronicle body only (e.g. [Day N] lines). Omit permanent identity/overview fields; they are stored separately and preserved automatically.' },
                    }, required: ['id', 'content'] } },
                    consolidate: { type: 'array', items: { type: 'object', properties: {
                        targets: { type: 'array', items: { type: 'string' } },
                        survivor: { type: 'string' },
                        content: { type: 'string', description: 'Consolidated narrative chronicle body only (e.g. [Day N] lines). Omit permanent identity/overview fields; they are stored separately and preserved automatically.' },
                    }, required: ['targets', 'survivor', 'content'] } },
                    rename: { type: 'array', items: { type: 'object', properties: {
                        id: { type: 'string' }, label: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } },
                        parentId: { type: ['string', 'null'], description: 'Optional parent LOC compact ID (or null for root).' },
                    }, required: ['id'] } },
                    activate: { type: 'array', items: { type: 'string' } },
                    deactivate: { type: 'array', items: { type: 'string' } },
                    delete_ids: { type: 'array', items: { type: 'string' } },
                    ...(npcAppearanceAllowed || pcAppearanceAllowed ? {
                        appearance: visualUpdate(
                            'Update only Body: signature/default physical look, not gear.',
                            visualTargetDesc(npcAppearanceAllowed, pcAppearanceAllowed),
                        ),
                    } : {}),
                    ...(npcEquipmentAllowed || pcEquipmentAllowed ? {
                        equipment: visualUpdate(
                            'Update only Worn Equipment: visibly worn/carried gear.',
                            visualTargetDesc(npcEquipmentAllowed, pcEquipmentAllowed),
                        ),
                    } : {}),
                    ...(coreFields.length ? {
                        core: { type: 'array', description: coreDesc, items: { type: 'object',
                            properties: { id: { type: 'string', description: coreIdDesc },
                                field: { type: 'string', enum: coreFields }, content: { type: 'string' } },
                            required: ['id', 'field', 'content'], additionalProperties: false } },
                    } : {}),
                    ...(settings.npcRelationshipBars ? { rel: { type: 'array',
                        description: 'INITIAL values only for NPCs created by record in this same commit. id must be $record:0 for the first record, $record:1 for the second, etc. Never award ongoing changes here.',
                        items: { type: 'object', properties: { id: { type: 'string', pattern: '^\\$record:(0|[1-9][0-9]*)$' },
                            field: { type: 'string', enum: ['friendship', 'affection'] }, delta: { type: 'integer', minimum: -10000, maximum: 10000 } },
                        required: ['id', 'field', 'delta'], additionalProperties: false } } } : {}),
                },
            },
        },
    }];
}

function parseTextAction(value) {
    const match = String(value || '').match(/Action\s*:\s*(grep_lore|read_entry|neighborhood|commit)\s*\(([\s\S]*)\)\s*$/i);
    if (!match) return null;
    try {
        return { name: match[1].toLowerCase(), arguments: match[2].trim() || '{}' };
    } catch {
        return null;
    }
}

function parseArguments(call) {
    const raw = String(call?.arguments || '{}');
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        try {
            // Preserve support for trailing commas in fallback calls.
            parsed = JSON.parse(raw.replace(/,\s*([}\]])/g, '$1'));
        } catch {
            invalidCommit(`Tool arguments: ${jsonSyntaxHint(error)} Return one JSON object.`, 'commit_shape', 'arguments');
        }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        invalidCommit('Tool arguments must be a JSON object with named fields, for example {"query":"silver gate"}.',
            'commit_shape', 'arguments');
    }
    return parsed;
}

function aftermathWindow(messages, aftermath, settings) {
    const start = messages.findIndex(message => message.message_id === aftermath.startMessageId);
    const story = storyWindow(messages, Math.max(0, start), { ...settings, routerLookbackSinceLastRun: true });
    const budget = Math.min(32000, Math.max(1024, Number(settings.maxContext) || 16000));
    return story.slice(-budget);
}

function storyWindow(messages, watermark, settings) {
    const sinceLastRun = settings.routerLookbackSinceLastRun !== false;
    const start = sinceLastRun ? (watermark <= messages.length ? watermark : 0)
        : findNthUserMessageStartIdx(messages, settings.routerLookbackSinceLastUser ? 1 : Math.max(1, Number(settings.routerLookback) || 4));
    return formatAgentChatLogFromIndex(messages, start, Boolean(settings.routerIncludeHidden), sinceLastRun, { preserveUnchosenOptions: true });
}

function dueForPass(messages, settings) {
    let watermark = Math.max(0, Number(settings.routerLastRunChatLength) || 0);
    if (watermark > messages.length) watermark = 0;
    const userTurns = messages.slice(watermark).filter(message => message?.is_user).length;
    return { due: userTurns >= Math.max(1, Number(settings.routerRunEvery) || 1), watermark, userTurns };
}

function invalidCommit(message, rule, path, rejectedId) {
    throw new MultihogStateError(message, 'LOREBOOK_AGENT_INVALID_ACTION', 502, {
        rule, path, ...(rejectedId ? { rejectedId } : {}),
    });
}

function validateCommit(args, operations) {
    const shapes = {
        record: ['label', 'keys', 'fields', 'content', 'category', 'parentId', 'tier', 'provisional'], update: ['id', 'content'],
        rewrite: ['id', 'content'], rename: ['id', 'label', 'keys', 'parentId', 'provisional'],
        territories: ['id', 'placement', 'radius', 'unit', 'state'],
        sites: ['id', 'placement', 'state', 'learned'], routes: ['id', 'from', 'to', 'name', 'distance', 'unit', 'known', 'learned', 'bends'],
        consolidate: ['targets', 'survivor', 'content'],
        appearance: ['id', 'content'], equipment: ['id', 'content'], core: ['id', 'field', 'content'],
        location_fields: ['id', 'field', 'content', 'reason'],
        rel: ['id', 'field', 'delta'],
        activate: null, deactivate: null, delete_ids: null,
    };
    const invalid = (path, message) => invalidCommit(message, 'commit_shape', path);
    if (Buffer.byteLength(JSON.stringify(args)) > 2 * 1024 * 1024) invalid('commit', 'Commit exceeds 2 MiB. Shorten entries and keep only changes required for this pass.');
    for (const [key, items] of Object.entries(args)) {
        if (!Object.hasOwn(shapes, key)) invalid('commit', `Unsupported commit operation ${JSON.stringify(key)}. Use these operation keys: ${operations.join(', ')}.`);
        if (!Array.isArray(items) || items.length > 1000) invalid(key, `${key} must be an array of at most 1000 items.`);
        for (const [index, item] of items.entries()) {
            const path = `${key}[${index}]`;
            const shape = shapes[key];
            if (['territories', 'sites', 'routes', 'location_fields'].includes(key) && !operations.includes(key)) {
                invalid(path, `${key} is unavailable on this pass.`);
            }
            if (!shape) {
                if (typeof item !== 'string' || !item) invalid(path, `${path} must be a catalog ID string, for example "NPC:12".`);
                continue;
            }
            if (!item || typeof item !== 'object' || Array.isArray(item)) invalid(path, `${path} must be an object.`);
            const unsupported = Object.keys(item).filter(field => !shape.includes(field));
            if (unsupported.length) {
                invalid(path, `${path} contains unsupported field(s): ${unsupported.join(', ')}. Use only: ${shape.join(', ')}.`);
            }
            if (key === 'record' && String(item.category).trim().toUpperCase() !== 'LOC') delete item.parentId;
            for (const [field, value] of Object.entries(item)) {
                const fieldPath = `${path}.${field}`;
                if (field === 'provisional' || field === 'known') {
                    if (typeof value !== 'boolean') invalid(fieldPath, 'Expected a boolean.');
                } else if (field === 'distance' || field === 'radius') {
                    if (!Number.isFinite(value)) invalid(fieldPath, 'Expected a travel distance.');
                } else if (field === 'bends') {
                    if (!Array.isArray(value) || !value.length || value.length > 16) invalid(fieldPath, 'Use 1–16 road bends.');
                } else if (field === 'placement') {
                    if (!value || typeof value.relativeTo !== 'string') invalid(fieldPath, 'Placement requires an anchor.');
                } else if (field === 'keys' || field === 'targets') {
                    if (!Array.isArray(value) || value.length > (field === 'keys' ? 6 : 1000)
                        || value.some(text => typeof text !== 'string' || !text.trim())) {
                        invalid(fieldPath, `${fieldPath} must be an array of up to ${field === 'keys' ? 6 : 1000} nonempty strings.`);
                    }
                } else if (key === 'record' && field === 'fields') {
                    if (!value || typeof value !== 'object' || Array.isArray(value)) {
                        invalid(fieldPath, `${fieldPath} must be a JSON object such as {"Species":"Human"}.`);
                    }
                    for (const [fKey, fVal] of Object.entries(value)) {
                        if (!fKey.trim() || fKey.length > 128 || /[\r\n:]/.test(fKey)) {
                            invalid(fieldPath, `${fieldPath} has invalid section name ${JSON.stringify(fKey)}. Section names must be 1–128 characters without colons or line breaks.`);
                        }
                        if (typeof fVal !== 'string') {
                            invalid(`${fieldPath}.${fKey}`, `${fieldPath}[${JSON.stringify(fKey)}] must be a plain string (got ${Array.isArray(fVal) ? 'array' : typeof fVal}); join lists with newlines.`);
                        }
                        if (/\[\/?(?:CORE|MAP)\]/i.test(fVal)) {
                            invalid(`${fieldPath}.${fKey}`, `${fieldPath}[${JSON.stringify(fKey)}] must not contain [CORE] or [MAP] delimiters.`);
                        }
                    }
                } else if (key === 'rename' && field === 'parentId') {
                    if (value !== null && typeof value !== 'string') invalid(fieldPath, `${fieldPath} must be a LOC ID string or null for a root location.`);
                } else if (key === 'rel' && field === 'delta') {
                    if (!Number.isSafeInteger(value)) invalid(fieldPath, `${fieldPath} must be an integer from -10000 to 10000.`);
                } else if (typeof value !== 'string') invalid(fieldPath, `${fieldPath} must be a string.`);
            }
            if (['territories', 'sites', 'routes'].includes(key)) continue;
            const required = key === 'location_fields' ? shapes.location_fields
                : key === 'record' ? ['label', 'category']
                    : key === 'consolidate' ? ['survivor', 'content', 'targets']
                        : key === 'rel' ? ['id', 'field', 'delta']
                            : key === 'core' ? ['id', 'field', 'content']
                                : key === 'rename' ? ['id'] : ['id', 'content'];
            if (key === 'record' && !Object.hasOwn(item, 'content') && !Object.hasOwn(item, 'fields')) {
                invalid(path, `${path} requires nonempty fields or chronicle content.`);
            }
            const missing = required.find(field => !Object.hasOwn(item, field));
            if (missing) invalid(`${path}.${missing}`, `${path}.${missing} is required.`);
            if (key === 'rename' && item.label === undefined && item.keys === undefined && item.parentId === undefined && item.provisional === undefined) {
                invalid(path, `${path} requires a label, keys, parentId, or provisional change.`);
            }
        }
    }
}

function canAutoActivateSpatialWorld(catalog) {
    const locs = catalog.filter(row => String(row.category || '').toUpperCase() === 'LOC' && !row.isSkeleton);
    const byId = new Map(locs.map(row => [row.id, row]));
    for (const row of locs) {
        if (!row.tier) return false;
        const parentTier = row.parentId ? byId.get(row.parentId)?.tier ?? null : null;
        if (!validLocationTier(row.tier, parentTier)) return false;
    }
    return true;
}

function recordRefIndex(value, expectedCategory) {
    if (typeof value !== 'string') return null;
    const match = value.trim().match(/^(?:([A-Z][A-Z0-9_]*):)?\$record:(0|[1-9]\d*)$/i);
    if (!match) return null;
    if (match[1] && expectedCategory && match[1].toUpperCase() !== expectedCategory) return null;
    return Number(match[2]);
}

function prepareCommit(lore, args, settings, catalog, scope, scopeBooks, expectedBookRevisions, tracker, manual, categories, worldImport, spatial = Boolean(isWorldMapsEnabled(settings) && scope.value.spatial), occupiedIds = []) {
    const known = new Set(catalog.map(row => row.id));
    const assertKnown = (id, path) => {
        if (known.has(id)) return id;
        const rejectedId = typeof id === 'string' && /^[A-Z][A-Z0-9_]{0,31}:[1-9]\d{0,15}$/.test(id) ? id : null;
        const hint = path.startsWith('activate[') ? ' New records activate automatically.' : '';
        invalidCommit(`${path}: unknown lore entry ID${rejectedId ? ` ${rejectedId}` : ''}. Use an exact ID from the campaign catalog.${hint}`,
            'unknown_entry_id', path, rejectedId);
    };
    const operations = [];
    const createdRefs = [];
    const byId = new Map(catalog.map(row => [row.id, String(row.category || '').toUpperCase()]));
    // Validate before assembling mutations so the agent can correct a bad commit.
    if (!manual) {
        for (const action of ['record', 'update', 'rewrite', 'consolidate']) {
            for (const [index, item] of (args[action] || []).entries()) {
                const category = action === 'record' ? String(item.category).toUpperCase() : byId.get(item.id ?? item.survivor);
                if (category !== 'WI') continue;
                if (violatesLoreSummaryPolicy(action, item, category)) {
                    invalidCommit('WI requires an undated summary. Read existing content and use rewrite instead of appending. Omit routine activity.',
                        'summary_required', `${action}[${index}]`);
                }
            }
        }
    }
    for (const action of ['record', 'update', 'rewrite', 'consolidate']) {
        for (const item of (args[action] || [])) {
            const targetId = item.id ?? item.survivor;
            const category = action === 'record' ? String(item.category).toUpperCase() : byId.get(targetId);
            if (category !== 'EVENT') continue;
            const existingContent = action === 'update' && known.has(targetId)
                ? (lore.readEntries([targetId])[0]?.entry.content || '')
                : '';
            validateLorebookEventMutation(action, item, existingContent);
        }
    }
    for (const [index, record] of (args.record || []).entries()) {
        const category = String(record?.category || '').toUpperCase();
        if (!categories.includes(category)) {
            throw new MultihogStateError(`record[${index}].category must be one of: ${categories.join(', ')}.`, 'LOREBOOK_AGENT_INVALID_ACTION', 502);
        }
        const operationIndex = operations.length;
        let resolvedParentId;
        if (record.parentId !== undefined) {
            const refIndex = recordRefIndex(record.parentId, 'LOC');
            resolvedParentId = refIndex !== null ? createdRefs[refIndex] : assertKnown(record.parentId, `record[${index}].parentId`);
            if (!resolvedParentId) throw new MultihogStateError(`record[${index}].parentId must reference an earlier LOC record (for example \`$record:0\`) or an existing LOC catalog ID.`, 'LOREBOOK_AGENT_INVALID_ACTION', 502);
            const parentCategory = refIndex !== null ? args.record[refIndex]?.category : catalog.find(row => row.id === resolvedParentId)?.category;
            if (String(parentCategory).toUpperCase() !== 'LOC') {
                throw new MultihogStateError(`record[${index}].parentId must reference a LOC entry.`, 'LOREBOOK_AGENT_INVALID_ACTION', 502);
            }
        }
        let fields;
        if (record.fields !== undefined) {
            try { fields = normalizeFieldsInput(record.fields); } catch { throw new MultihogStateError(`record[${index}].fields must contain unique identity section names and plain text values, for example {"Species":"Human"}.`, 'LOREBOOK_AGENT_INVALID_ACTION', 502); }
        }
        const chronicle = validateLorebookRecord(String(record.content || '').trim());
        if (!chronicle && (!fields || !fields.length)) {
            throw new MultihogStateError(`record[${index}] requires at least one nonempty identity field or a nonempty content string.`, 'LOREBOOK_AGENT_INVALID_ACTION', 502);
        }
        const label = String(record.label || '').trim();
        const effectiveLabel = category === 'LOC' && resolvedParentId ? leafLocationName(label) : label;
        if (category === 'LOC' && (isReservedLocationMarker(label) || isReservedLocationMarker(effectiveLabel))) {
            invalidCommit('"[OPEN]" is a reserved open-country occupancy marker, never a Location record. Log open-country events to the occupied T1 territory instead.',
                'reserved_location_marker', `record[${index}].label`);
        }
        operations.push({
            op: 'create', book: categoryBook(category, settings, catalog, scopeBooks, lore), category,
            ...(category === 'LOC' && spatial ? { extensions: { locationTier: normalizeLocationTier(record.tier), provisionalName: record.provisional === true } } : {}),
            label: effectiveLabel,
            keys: (record.keys || []).map(String).slice(0, 6),
            ...(resolvedParentId !== undefined ? { parentId: resolvedParentId } : {}),
            ...(fields ? { fields } : {}),
            content: chronicle,
        });
        createdRefs.push(`$created:${operationIndex}`);
    }
    const protectedRewrite = (id, content) => {
        const original = lore.readEntries([id])[0]?.entry.content || '';
        return prepareLorebookRewrite(original, content);
    };
    for (const [index, update] of (args.update || []).entries()) operations.push({ op: 'append', id: assertKnown(update.id, `update[${index}].id`), content: validateLorebookAppend(update.content) });
    for (const [index, rewrite] of (args.rewrite || []).entries()) operations.push({
        op: 'replace', id: assertKnown(rewrite.id, `rewrite[${index}].id`), content: protectedRewrite(rewrite.id, rewrite.content),
    });
    for (const [index, rename] of (args.rename || []).entries()) {
        const targetId = assertKnown(rename.id, `rename[${index}].id`);
        if (byId.get(targetId) === 'LOC' && rename.label !== undefined
            && (isReservedLocationMarker(rename.label) || isReservedLocationMarker(leafLocationName(rename.label)))) {
            invalidCommit('"[OPEN]" is a reserved open-country occupancy marker, never a Location record.',
                'reserved_location_marker', `rename[${index}].label`);
        }
        operations.push({
            op: 'patch', id: targetId,
            ...(rename.label === undefined ? {} : { label: rename.label }),
            ...(rename.keys === undefined ? {} : { keys: rename.keys }),
            ...(spatial && rename.provisional !== undefined ? { extensions: { provisionalName: rename.provisional } } : {}),
            ...(rename.parentId === undefined ? {} : { parentId: rename.parentId === null ? null : assertKnown(rename.parentId, `rename[${index}].parentId`) }),
        });
    }
    for (const [index, id] of (args.delete_ids || []).entries()) {
        operations.push({ op: 'delete', id: assertKnown(id, `delete_ids[${index}]`) });
    }

    const consolidated = new Set();
    for (const [index, item] of (args.consolidate || []).entries()) {
        const survivorId = assertKnown(item.survivor, `consolidate[${index}].survivor`);
        const targetIds = (item.targets || []).map((id, targetIndex) => assertKnown(id, `consolidate[${index}].targets[${targetIndex}]`));
        if (!targetIds.length || targetIds.includes(survivorId) || new Set(targetIds).size !== targetIds.length) {
            throw new MultihogStateError('Consolidation needs distinct targets and a separate survivor.', 'LOREBOOK_AGENT_INVALID_ACTION', 502);
        }
        const targets = lore.readEntries(targetIds);
        const survivorRow = lore.readEntries([survivorId])[0];
        validateLorebookConsolidation(survivorRow?.entry.content || '',
            targets.map(row => row.entry.content));
        if (targets.some(row => row.hasMap)) {
            throw new MultihogStateError('Consolidation cannot remove a mapped entry.', 'LOREBOOK_AGENT_INVALID_ACTION', 502);
        }
        const survivorFields = new Set((survivorRow?.fields || []).map(item => `${item.key.toLowerCase()}=${item.value}`));
        for (const target of targets) {
            if ((target.fields || []).some(item => !survivorFields.has(`${item.key.toLowerCase()}=${item.value}`))) {
                throw new MultihogStateError('Consolidation cannot discard a different protected identity block.', 'LOREBOOK_AGENT_INVALID_ACTION', 502);
            }
        }
        for (const id of targetIds) consolidated.add(id);
        operations.push({ op: 'consolidate', survivorId, targetIds, content: protectedRewrite(survivorId, item.content) });
    }

    const core = prepareLorebookCoreUpdates({ lore, catalog, args, settings, operations, tracker, manual });
    const relationships = prepareInitialNpcRelationships(args, settings);
    core.trackerOperations.push(...relationships.operations);
    core.initializedRelationshipCount = relationships.initializedCount;
    operations.push(...core.loreOperations);

    const pinned = new Set(scope.value.pinnedRouterKeys || []);
    const occupied = new Set(occupiedIds || []);
    const deleted = new Set([...(args.delete_ids || []), ...consolidated]);
    const deactivated = new Set((args.deactivate || []).map((id, index) => assertKnown(id, `deactivate[${index}]`)).filter(id => !pinned.has(id)));
    const nextActive = [...new Set([
        ...scopedActiveLoreIds(scope.value, catalog).filter(id => !deleted.has(id) && !deactivated.has(id)),
        ...(args.activate || []).map((id, index) => assertKnown(id, `activate[${index}]`)).filter(id => !occupied.has(id)),
        ...createdRefs,
    ])];
    const nextState = {
        ...scope.value,
        ...(!worldImport ? { activeRouterKeys: nextActive, keywordActivatedKeys: [],
            pinnedRouterKeys: (scope.value.pinnedRouterKeys || []).filter(id => !deleted.has(id)) } : {}),
        campaignBooks: [...new Set([...scopeBooks, ...operations.filter(op => op.op === 'create').map(op => op.book)])],
        routerLog: [...(scope.value.routerLog || []), {
            time: Date.now(), activate: args.activate || [], deactivate: args.deactivate || [],
            record: createdRefs, delete: args.delete_ids || [], reason: worldImport ? 'World import.' : 'Server-owned Lorebook Agent pass.',
        }].slice(-100),
    };
    const geography = spatial ? geographyReferences(args, id => {
        const idx = recordRefIndex(id, 'LOC');
        return idx !== null && createdRefs[idx] ? createdRefs[idx] : id;
    }) : null;
    if (spatial && !worldImport && scope.value.spatial && occupied.size) {
        const existingTerritories = scope.value.spatial.territories || {};
        const existingSites = scope.value.spatial.sites || {};
        for (const id of occupied) {
            if (deleted.has(id)) continue;
            if (Object.hasOwn(existingTerritories, id) && existingTerritories[id]?.state !== 'visited') {
                const entry = geography.territories.find(item => item.id === id);
                if (entry) entry.state = 'visited';
                else geography.territories.push({ id, state: 'visited' });
            }
            if (Object.hasOwn(existingSites, id) && existingSites[id]?.state !== 'visited') {
                const entry = geography.sites.find(item => item.id === id);
                if (entry) entry.state = 'visited';
                else geography.sites.push({ id, state: 'visited' });
            }
        }
    }
    const hasGeography = Boolean(geography && (geography.territories.length || geography.sites.length || geography.routes.length));
    const hasNewLoc = operations.some(op => op.op === 'create' && op.category === 'LOC');
    const activateWorld = Boolean(spatial && !scope.value.spatial && (hasNewLoc || hasGeography));
    return { core, loreWrite: {
        operations,
        ...(spatial && (scope.value.spatial || activateWorld) ? { geography } : {}),
        ...(activateWorld ? { activateWorld: true } : {}),
        scopeState: nextState, expectedScopeRevision: scope.revision,
        expectedBookRevisions,
    } };
}

const WORLD_IMPORT_OPERATIONS = ['record', 'update'];
const IMPORT_SESSION_LOG_LINE_RE = new RegExp(String.raw`^\s*\[${CAMPAIGN_DATE_PATTERN}(?:\s*,\s*[^\]]+)?\]\s*.*$`, 'i');

function stripWorldImportSessionLogs(text) {
    return String(text || '')
        .split('\n')
        .filter(line => !IMPORT_SESSION_LOG_LINE_RE.test(line))
        .join('\n')
        .trim();
}

function sanitizeWorldImportCommitArgs(args) {
    const indexMap = new Map();
    const record = [];
    for (const [oldIndex, item] of (args.record || []).entries()) {
        const next = { ...item };
        if (next.fields !== undefined) {
            const cleanedFields = {};
            for (const [k, v] of Object.entries(next.fields)) {
                const cleaned = stripWorldImportSessionLogs(v);
                if (cleaned) cleanedFields[k] = cleaned;
            }
            if (Object.keys(cleanedFields).length) next.fields = cleanedFields;
            else delete next.fields;
        }
        if (next.content !== undefined) {
            const cleanedContent = stripWorldImportSessionLogs(next.content);
            if (cleanedContent) next.content = cleanedContent;
            else delete next.content;
        }
        if (!next.fields && !next.content) {
            indexMap.set(oldIndex, null);
            continue;
        }
        if (typeof next.parentId === 'string') {
            const refIndex = recordRefIndex(next.parentId, 'LOC');
            if (refIndex !== null) {
                const mapped = indexMap.get(refIndex);
                if (mapped === null || mapped === undefined) delete next.parentId;
                else next.parentId = `$record:${mapped}`;
            }
        }
        indexMap.set(oldIndex, record.length);
        record.push(next);
    }
    const update = [];
    for (const item of args.update || []) {
        const cleanedContent = stripWorldImportSessionLogs(item.content);
        if (!cleanedContent) continue;
        update.push({ ...item, content: cleanedContent });
    }
    const geography = geographyReferences(args, id => {
        const idx = recordRefIndex(id, 'LOC');
        return idx !== null ? '$record:' + indexMap.get(idx) : id;
    });
    return {
        ...(args.territories ? { territories: geography.territories } : {}),
        ...(args.sites ? { sites: geography.sites } : {}),
        ...(record.length ? { record } : {}),
        ...(update.length ? { update } : {}),
    };
}

// WORLD_IMPORT_INSTRUCTIONS moved to public/scripts/multihog/gameplay-prompts.js as DEFAULT_LOREBOOK_WORLD_IMPORT_INSTRUCTIONS.

function watermarkWrite(scheduler, messages, automatic) {
    return {
        component: MULTIHOG_COMPONENTS.SCHEDULER, expectedRevision: scheduler.revision,
        operations: [
            { type: 'set', path: 'routerLastRunChatLength', value: messages.length },
            { type: 'set', path: 'routerLastRunAt', value: Date.now() },
            ...(automatic ? [{ type: 'set', path: 'routerCompletedPasses', value: automatic.passCount }] : []),
        ],
    };
}

/** Run one scheduled, server-owned Lorebook Agent pass with the complete inactive keyring. */
export async function executeLorebookAgentJob({ repository, chats, lore, job, provider, directories, readSecret }) {
    const run = getJobGenerationRun(repository, job);
    const locationReview = job.payload?.locationReview;
    const manual = run.mode === 'manual' && run.promptSnapshot?.agentKind === LOREBOOK_AGENT_JOB_KIND
        ? run.promptSnapshot.manualLorebook : null;
    const audit = manual?.mode === 'audit' ? manual : null;
    const worldImport = manual?.mode === 'world-import';
    const worldChunks = worldImport ? (manual.chunks ?? [{ bookName: '', source: manual.instruction }]) : null;
    const chunkIndex = audit || worldChunks ? job.payload?.manualChunk : 0;
    const worldChunk = worldChunks?.[chunkIndex];
    if (worldImport && typeof worldChunk?.source !== 'string') {
        throw new MultihogStateError('The queued world import chunk is unavailable.', 'AGENT_PLAN_UNAVAILABLE', 409);
    }
    if (audit && (!Number.isInteger(chunkIndex) || typeof audit.chunks?.[chunkIndex]?.narrative !== 'string')) {
        throw new MultihogStateError('The queued Lorebook audit chunk is unavailable.', 'AGENT_PLAN_UNAVAILABLE', 409);
    }
    if (audit && !audit.chunks[chunkIndex].narrative) return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
        output: { skipped: 'no_audit_narrative', affectedIds: [], chunkIndex, chunkCount: audit.chunks.length } });
    const settings = runtimeSettings(repository, run);
    const scheduledCleanup = job.kind === 'lorebook-cleanup';
    if (scheduledCleanup) {
        const predecessor = run.jobs.find(item => job.dependencies.includes(item.id) && item.kind === LOREBOOK_AGENT_JOB_KIND);
        if (!predecessor || predecessor.status !== 'succeeded' || !predecessor.output?.cleanupDue) {
            return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
                output: { skipped: 'cleanup_not_due' } });
        }
    }
    const scheduler = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.SCHEDULER);
    const tracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
    const messages = locationReview ? [] : chats.getChat(run.chatId).messages || [];
    if (!locationReview && !manual && (settings.enabled === false || settings.routerEnabled === false)) {
        return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, output: { skipped: 'disabled' } });
    }
    if (!locationReview && !manual && settings.routerPaused) {
        return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, output: { skipped: 'paused' } });
    }
    if (!locationReview && !manual && isCombatMemoActive(tracker.value.currentMemo)) {
        return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, output: { skipped: 'combat' } });
    }
    const aftermath = !manual && !scheduledCleanup && tracker.value.combatAftermath;
    const cadence = dueForPass(messages, settings);
    if (!locationReview && !manual && !scheduledCleanup && !aftermath && !cadence.due) {
        return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
            output: { skipped: 'not_due', turns: cadence.userTurns } });
    }
    if (settings.routerBasicMode && manual?.mode !== 'scene') {
        throw new MultihogStateError('Legacy tag-based Lorebook mode is retired. Turn off Basic Mode to use the first-party Agent.',
            'LEGACY_LOREBOOK_MODE_UNSUPPORTED', 409);
    }
    if (!lore) throw new MultihogStateError('Lorebook repository is unavailable.', 'LOREBOOK_REPOSITORY_UNAVAILABLE', 503);
    const generationProfile = generationProfileFor(run, LOREBOOK_AGENT_JOB_KIND);
    resolveProviderEndpoint(generationProfile);
    const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
    const scopeId = String(settings.lorebookScopeId || run.chatId);
    if (manual && manual.scopeId !== scopeId) throw new MultihogStateError('The queued lore scope is unavailable.', 'LORE_SCOPE_CONFLICT', 409);
    if (manual?.mode === 'scene') return executeSceneArchive({ repository, lore, job, run, plan: manual, provider,
        profile: generationProfile, secrets });
    const scopedCatalog = visibleLorebookCatalog(lore.catalog({ scopeId }));
    if (locationReview && (locationReview.scopeId !== scopeId || !job.dependencies.includes(locationReview.sourceId)
        || !run.jobs.some(item => item.id === locationReview.sourceId && item.kind === 'map-evolution' && item.status === 'succeeded'))) {
        throw new MultihogStateError('The committed map source for this Overview review is unavailable.', 'LORE_SCOPE_CONFLICT', 409);
    }
    const catalog = locationReview ? scopedCatalog.filter(row => locationReview.targetIds.includes(row.id) && isTieredLocation(row)) : scopedCatalog;
    if (locationReview && locationReview.changes.some(change => !scopedCatalog.some(row => row.id === change.id)
        || overviewMapVersion(lore.getMap(change.id)?.document) !== change.version)) {
        throw new MultihogStateError('A source map changed before its Overview review. Inspect its current outcome before updating lore.', 'LORE_SCOPE_CONFLICT', 409);
    }
    const cleanup = manual?.mode === 'cleanup' ? manual : scheduledCleanup ? {
        candidates: selectLorebookCleanupCandidates(lore.readEntries(catalog.filter(row => !isWorldReportEntry(row))
            .map(row => row.id)).map(row => ({ id: row.id, revision: row.revision, content: row.entry.content })), settings),
    } : null;
    if (cleanup) {
        const candidates = lore.readEntries(cleanup.candidates.map(row => row.id));
        if (cleanup.candidates.some(row => !catalog.some(entry => entry.id === row.id)
            || !candidates.some(entry => entry.id === row.id && entry.revision === row.revision))) {
            throw new MultihogStateError('Cleanup targets changed after this task was queued.', 'LORE_SCOPE_CONFLICT', 409);
        }
        if (!cleanup.candidates.length) return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
            output: { skipped: 'no_cleanup_candidates', affectedIds: [] } });
    }
    const scope = lore.getScopeState(scopeId);
    const scopeBooks = lore.listScopeBooks(scopeId);
    const expectedBookRevisions = Object.fromEntries(scopeBooks.map(name => [name, lore.getBookRevision(name)]));
    const inspectedLocations = new Map(locationReview ? lore.readEntries(catalog.map(row => row.id)).map(row => [row.id, row]) : []);
    const narrative = !worldImport && !locationReview && (audit ? audit.chunks[chunkIndex].narrative
        : manual ? manual.narrative : aftermath ? aftermathWindow(messages, aftermath, settings) : storyWindow(messages, cadence.watermark, settings));
    const updatedMap = !locationReview && run.jobs.find(item => job.dependencies.includes(item.id)
        && item.kind === 'map-updater' && item.status === 'succeeded' && item.output?.affectedIds?.length);
    const locationFields = Boolean(locationReview || (!cleanup && !audit && !worldImport && (narrative || updatedMap)
        && catalog.some(isTieredLocation)));
    const overviewSource = locationReview ? { kind: 'map-evolution', jobId: locationReview.sourceId }
        : locationFields ? { kind: 'lorebook-pass', jobId: job.id, ...(updatedMap ? { mapJobId: updatedMap.id } : {}),
            ...(run.assistantMessageId ? { messageId: run.assistantMessageId } : {}) } : null;
    const knownIds = new Set(catalog.map(row => row.id));
    const spatialOccupancy = resolveCommittedLocation(repository.database, { chatId: run.chatId, scopeId });
    const context = composeLorebookAgentContext({ lore, catalog, scope: scope.value, settings, messages, spatialOccupancy });
    const { activeIds, unpinnedCount } = context;
    const categories = enabledCategories(settings);
    if (worldImport && !categories.includes('WI')) categories.push('WI');
    const keyring = buildKeyringText(catalog, activeIds);
    const worldMapsEnabled = isWorldMapsEnabled(settings);
    const autoActivateSpatial = Boolean(worldMapsEnabled && !scope.value.spatial && !cleanup && canAutoActivateSpatialWorld(catalog));
    const spatial = Boolean(worldMapsEnabled && (scope.value.spatial || autoActivateSpatial));
    const activeWorld = scope.value.spatial || (autoActivateSpatial ? emptyWorld() : null);
    const travel = tracker.value.partyTravel;
    const party = !manual && !worldImport && travel?.scopeId === scopeId && activeWorld?.territories?.[travel.territoryId]
        && (travel.runId === run.id || (spatialOccupancy.isOpenCountry && context.occupiedIds.includes(travel.territoryId)))
        ? travel : null;
    const { system: baseSystem, mechanicalContext, maxActivations } = composeLorebookAgentPrompt({ settings, locationFields, spatial: spatial && !cleanup, manual: Boolean(manual), categories,
        npcBook: categoryBook('NPC', settings, catalog, scopeBooks, lore), locationBook: categoryBook('LOC', settings, catalog, scopeBooks, lore) });
    const cleanupInstructions = settings.lorebookCleanupSystemPrompt === undefined
        ? LOREBOOK_CLEANUP_INSTRUCTIONS
        : String(settings.lorebookCleanupSystemPrompt || '').trim();
    const worldImportInstructions = settings.lorebookWorldImportSystemPrompt === undefined
        ? DEFAULT_LOREBOOK_WORLD_IMPORT_INSTRUCTIONS
        : String(settings.lorebookWorldImportSystemPrompt || '').trim();
    const combatAftermathPrompt = settings.lorebookCombatAftermathPrompt === undefined
        ? DEFAULT_LOREBOOK_COMBAT_AFTERMATH_PROMPT
        : String(settings.lorebookCombatAftermathPrompt || '').trim();
    const system = locationReview ? [LOCATION_OVERVIEW_AUTONOMOUS, LOCATION_OVERVIEW_REVIEW].join('\n\n')
        : cleanup ? [baseSystem, cleanupInstructions].filter(Boolean).join('\n\n')
            : audit ? `${baseSystem}\n\n${LOREBOOK_FULL_AUDIT_INSTRUCTION}`
                : worldImport ? [baseSystem, worldImportInstructions].filter(Boolean).join('\n\n') : baseSystem;
    const reviewContext = locationReview ? [
        `## COMMITTED MAP CHANGES\n${JSON.stringify(locationReview.changes.map(({ id, deltas, omitted }) => ({ id, deltas, omitted })))}`,
        `## AFFECTED LOCATIONS\n${[...inspectedLocations.values()].map(row =>
            `[${row.id}] ${row.path} (${row.tier})\nOverview: ${row.fields.find(field => field.key.toLowerCase() === 'overview')?.value || '(none)'}\nChronicle: ${row.entry.content}`).join('\n\n')}`,
    ] : [
        ...(spatial && !cleanup ? ['Private geography\n' + JSON.stringify(agentGeography(lore, activeWorld, catalog, messages, party, { spatialOccupancy }))] : []),
        ...(!worldImport ? [`## BUDGET STATUS\n${unpinnedCount} unpinned active entries; maximum ${maxActivations}. Pinned entries do not consume the cap.${unpinnedCount > maxActivations ? ' BUDGET VIOLATION: deactivate weaker entries in this commit.' : ''}`] : []),
        `## ACTIVE MEMORY\n${context.activeMemory || 'None.'}`,
        ...(!worldImport ? [`## NEWLY ACTIVATED THIS TURN\n${context.newlyActivated || 'None.'}`] : []),
        `## ARCHIVE INDEX (COMPLETE INACTIVE CATALOG)\n${keyring || 'None.'}`,
        ...(worldImport ? [
            ...(manual.extraInstructions ? [`## EXTRA IMPORT INSTRUCTIONS\n${manual.extraInstructions}`] : []),
            ...(worldChunk.bookName ? [`## SOURCE BOOK (JSON string)\n${JSON.stringify(worldChunk.bookName)}`] : []),
            `## WORLD SOURCE (JSON string)\n${JSON.stringify(worldChunk.source)}`,
        ] : [
            context.context,
            mechanicalContext,
            ...(aftermath && combatAftermathPrompt ? [`## COMBAT AFTERMATH\n${combatAftermathPrompt}`] : []),
            ...(tracker.value.playerCharacter ? [`## LINKED PLAYER CHARACTER (target: PC)\n${tracker.value.playerCharacter.bio || '(empty)'}`] : []),
            ...(updatedMap ? [`## COMMITTED MAP UPDATER OUTCOME\n${JSON.stringify({ ids: updatedMap.output.affectedIds, summary: updatedMap.output.commitSummary })}`] : []),
            `## NARRATIVE ${audit ? `AUDIT (CHUNK ${chunkIndex + 1}/${audit.chunks.length})` : 'SINCE LAST PASS'}\n${narrative || '(none)'}`,
            ...(manual?.instruction ? [`## USER INSTRUCTION\n${manual.instruction}`] : []),
        ]),
        ...(cleanup ? [`## SELECTED CLEANUP ENTRIES\n${cleanup.candidates.map(row => row.id).join('\n')}`] : []),
    ];
    const user = [
        ...reviewContext,
        ...(['LOREBOOK_AGENT_INVALID_ACTION', 'LOREBOOK_AGENT_NO_ACTION', 'LOREBOOK_AGENT_OUTPUT_LIMIT'].includes(job.error?.code)
            ? modelCorrection(job.error).map(message => message.content) : []),
        ...(job.rejectedCall ? ['Rejected tool calls (untrusted data, possibly truncated):\n' + job.rejectedCall] : []),
    ].join('\n\n');
    const conversation = [
        { role: 'system', content: settings.useDdMmYyFormat ? normalizeCalendarDates(system.replace(/DD\/MM\/YYYY/gi, 'DD MMM YYYY')) : system },
        { role: 'user', content: settings.useDdMmYyFormat ? normalizeCalendarDates(user) : user },
    ];
    const passCount = Number(scheduler.value.routerCompletedPasses || 0) + 1;
    if (!locationReview && !cleanup && !manual && (!Number.isSafeInteger(passCount) || passCount < 1)) {
        throw new MultihogStateError('Lorebook automatic-pass count is invalid.', 'INVALID_SCHEDULER_STATE', 409);
    }
    const cleanupEvery = Math.max(0, Math.min(100, Math.floor(Number(settings.routerCleanupEvery ?? 15) || 0)));
    const automatic = !locationReview && !cleanup && !manual ? { passCount, cleanupDue: cleanupEvery > 0 && passCount % cleanupEvery === 0 } : null;
    const tools = locationReview ? [{
        type: 'function', function: { name: 'commit', description: 'Finish this review with optional Overview replacements.',
            parameters: { type: 'object', additionalProperties: false, properties: { location_fields: LOCATION_FIELDS_TOOL } } },
    }] : toolDefinitions(categories, settings, Boolean(manual), locationFields);
    if (cleanup || worldImport) {
        const commit = tools.find(tool => tool.function.name === 'commit').function;
        commit.description = worldImport ? 'Atomically record new archive entries or append new facts to existing entries.'
            : 'Atomically rewrite or consolidate only the narrative chronicle body of selected entries (never copy or rewrite permanent identity/overview fields into content). No other mutations are permitted.';
        const allowed = worldImport ? WORLD_IMPORT_OPERATIONS : ['rewrite', 'consolidate'];
        commit.parameters.properties = Object.fromEntries(Object.entries(commit.parameters.properties)
            .filter(([key]) => allowed.includes(key)));
        commit.parameters.additionalProperties = false;
    }
    if (spatial && !cleanup && !locationReview) spatialTools(tools, worldImport);
    const commitOperations = Object.keys(tools.find(tool => tool.function.name === 'commit').function.parameters.properties);
    const readIds = new Set();
    const profile = { ...generationProfile, config: { ...asObject(generationProfile.config), stream: true } };
    let rejectedCalls;
    const maxToolRounds = Math.max(1, Math.min(50, Math.floor(Number(settings.routerMaxTurns) || MAX_TOOL_ROUNDS)));
    try {
        for (let round = 0; round < maxToolRounds; round++) {
            if (audit && measurePromptText(JSON.stringify({ conversation: stripProviderContinuityFromMessages(conversation), tools })).textTokens > audit.contextTokens - 1000) {
                throw new MultihogStateError('The current lore/tool context exceeds the frozen audit budget. Stop this audit and queue a new one with a larger budget.',
                    'LOREBOOK_AGENT_CONTEXT_LIMIT', 413);
            }
            let content = '';
            let outputCharacters = 0;
            const calls = [];
            rejectedCalls = calls;
            let roundProviderContinuity = null;
            for await (const event of provider.dispatch({
                purpose: LOREBOOK_AGENT_JOB_KIND, runId: run.id, jobId: job.id,
                profile, secrets, messages: conversation, tools,
            })) {
                outputCharacters += event.type === 'delta' ? String(event.text || '').length
                    : event.type === 'tool_call' ? String(event.arguments || '').length : 0;
                if (outputCharacters > 2 * 1024 * 1024 || (event.type === 'tool_call' && calls.length >= 64)) {
                    throw new MultihogStateError('Lorebook Agent output exceeded its bounded tool budget.', 'LOREBOOK_AGENT_OUTPUT_LIMIT', 502);
                }
                if (event.type === 'delta' && event.text) content += event.text;
                if (event.type === 'tool_call') calls.push(event);
                if (event.type === 'done' && event.providerContinuity) {
                    roundProviderContinuity = event.providerContinuity;
                }
            }
            if (!calls.length) {
                const fallback = parseTextAction(content);
                if (fallback) calls.push(fallback);
            }
            if (!calls.length) throw new MultihogStateError('Call commit, read_entry, or grep_lore. For text-only output use Action: commit({}) when there are no changes.', 'LOREBOOK_AGENT_NO_ACTION', 502);
            if (calls.some(call => call.name === 'commit') && calls.length !== 1) {
                throw new MultihogStateError('Commit must be the sole action in its tool round.', 'LOREBOOK_AGENT_INVALID_ACTION', 502);
            }
            const call = calls[0];
            if (call.name === 'commit') {
                let args = parseArguments(call);
                validateCommit(args, commitOperations);
                if (locationReview && Object.keys(args).some(key => key !== 'location_fields')) {
                    invalidCommit('World Evolution reviews accept only location_fields.', 'location_review_operation', 'commit');
                }
                const overviewOperations = prepareLocationOverviews({ items: args.location_fields, inspected: inspectedLocations, source: overviewSource, args });
                if (locationReview) {
                    repository.recordGenerationActivity({ job, source: job.kind, stage: 'tool-commit', detail: `Overview review (${overviewOperations.length} edits)` });
                    return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, loreRepository: lore,
                        ...(overviewOperations.length ? { loreWrite: { operations: overviewOperations,
                            expectedScopeRevision: scope.revision, expectedBookRevisions } } : {}),
                        output: { reviewedLocationIds: [...inspectedLocations.keys()] } });
                }
                if (worldImport && Object.keys(args).some(key => !commitOperations.includes(key))) {
                    invalidCommit('World Import commit accepts record for new entries and update for appending facts. Remove all other operation keys.', 'world_import_operation', 'commit');
                }
                if (worldImport) {
                    args = sanitizeWorldImportCommitArgs(args);
                }
                if (worldImport && !args.record?.length && !args.update?.length) {
                    repository.recordGenerationActivity({ job, source: job.kind, stage: 'tool-commit', detail: 'no changes' });
                    return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
                        output: { affectedIds: [], chunkIndex, chunkCount: worldChunks.length } });
                }
                let prepared;
                if (cleanup) {
                    const operations = prepareLorebookCleanup({ args, candidates: cleanup.candidates, catalog, lore, readIds });
                    const removed = new Set(operations.flatMap(op => op.targetIds || []));
                    const scopeState = { ...scope.value };
                    for (const key of ['activeRouterKeys', 'activeWorldKeys', 'keywordActivatedKeys', 'pinnedRouterKeys']) {
                        if (Array.isArray(scopeState[key])) scopeState[key] = scopeState[key].filter(id => !removed.has(id));
                    }
                    prepared = { loreWrite: { operations, scopeState, expectedScopeRevision: scope.revision, expectedBookRevisions },
                        core: { trackerOperations: [], affectedCoreIds: [], initializedRelationshipCount: 0 } };
                } else {
                    prepared = prepareCommit(lore, args, settings, catalog, scope, scopeBooks, expectedBookRevisions, tracker,
                        Boolean(manual), categories, worldImport, spatial, context.occupiedIds);
                    prepared.loreWrite.operations.push(...overviewOperations);
                    const geography = prepared.loreWrite.geography;
                    for (const change of [...(geography?.territories || []), ...(geography?.sites || [])]) {
                        if (change.placement?.relativeTo !== '$party') continue;
                        try {
                            change.placement = resolvePartyPlacement(change.placement, activeWorld, party);
                        } catch (error) {
                            invalidCommit(error.message, 'party_placement', 'placement');
                        }
                    }
                    if (party && travel.runId === run.id) {
                        pinTravelSite(prepared.loreWrite, activeWorld, travel, messages, { spatialOccupancy });
                    }
                }
                const commitSummary = Object.entries(args)
                    .filter(([, value]) => Array.isArray(value) && value.length)
                    .map(([key, value]) => `${key} (${value.length})`)
                    .join(', ') || 'no changes';
                if (!manual && isCombatMemoActive(repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)) {
                    return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, output: { skipped: 'combat' } });
                }
                if (aftermath) prepared.core.trackerOperations.push({ type: 'set', path: 'combatAftermath', value: null });
                repository.recordGenerationActivity({ job, source: job.kind, stage: 'tool-commit', detail: commitSummary });
                return repository.completeJob({
                    jobId: job.id, leaseToken: job.leaseToken,
                    loreRepository: lore, loreWrite: prepared.loreWrite,
                    componentWrites: [...(cleanup || worldImport || (audit && chunkIndex !== audit.chunks.length - 1) ? [] : [watermarkWrite(scheduler, messages, automatic)]), ...(prepared.core.trackerOperations.length
                        ? [{ component: MULTIHOG_COMPONENTS.TRACKER, expectedRevision: tracker.revision, operations: prepared.core.trackerOperations }] : [])],
                    output: { affectedCoreIds: prepared.core.affectedCoreIds, trackerChanged: prepared.core.trackerOperations.length > 0,
                        initializedRelationshipCount: prepared.core.initializedRelationshipCount,
                        ...(automatic || {}),
                        ...(audit || worldChunks ? { chunkIndex, chunkCount: (audit?.chunks ?? worldChunks).length } : {}) },
                });
            }
            const observations = [];
            if (locationReview) invalidCommit('Finish a World Evolution Overview review with commit.', 'location_review_operation', 'tool');
            const callIds = new Set();
            for (const [index, call] of calls.entries()) {
                const args = parseArguments(call);
                const callId = call.id || `call-${round}-${index}`;
                if (typeof callId !== 'string' || callId.length > 256 || callIds.has(callId)) {
                    throw new MultihogStateError('Tool call IDs must be unique bounded strings.', 'LOREBOOK_AGENT_INVALID_ACTION', 502);
                }
                callIds.add(callId);
                let observation;
                if (call.name === 'neighborhood' && spatial) {
                    try { observation = JSON.stringify(neighborhood(lore, activeWorld, catalog, args, party)); } catch (error) { observation = error.message; }
                } else if (call.name === 'read_entry') {
                    const id = String(args.id || '');
                    if (!knownIds.has(id) || !visibleLorebookCatalog(lore.catalog({ scopeId })).some(row => row.id === id)) {
                        throw new MultihogStateError('read_entry.id must be an exact compact ID from the campaign catalog, for example {"id":"NPC:12"} when NPC:12 is listed.', 'LOREBOOK_AGENT_INVALID_ACTION', 502);
                    }
                    const row = lore.readEntries([id])[0];
                    if (row) readIds.add(id);
                    if (locationFields && isTieredLocation(row)) inspectedLocations.set(id, row);
                    const target = row?.entry?.comment && row.entry.comment !== id ? `${row.entry.comment} (${id})` : id;
                    repository.recordGenerationActivity({ job, source: job.kind, stage: 'tool-read-entry', detail: target });
                    observation = row ? `[${row.id}] ${row.entry.comment || row.id}\n${lorebookVisibleContent(row.entry.content, row.fields)}` : 'Entry not found.';
                } else if (call.name === 'grep_lore') {
                    if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 512) {
                        throw new MultihogStateError('grep_lore.query must be a nonempty string of at most 512 characters, for example {"query":"silver gate"}.', 'LOREBOOK_AGENT_INVALID_ACTION', 502);
                    }
                    repository.recordGenerationActivity({ job, source: job.kind, stage: 'tool-grep-lore', detail: args.query });
                    if (isConcatenatedNameDump(args.query)) {
                        observation = 'Do not search to establish existence. The archive index is the complete catalog.';
                    } else {
                        const current = new Set(visibleLorebookCatalog(lore.catalog({ scopeId })).map(row => row.id));
                        const hits = searchLorebookVisibleBodies(lore, catalog.filter(row => current.has(row.id)), args.query);
                        observation = hits.length ? hits.map(row => `[${row.id}] ${row.label}: ${row.excerpt}`).join('\n') : 'No body matches.';
                    }
                } else {
                    throw new MultihogStateError('Unsupported tool. Call commit, read_entry, or grep_lore.', 'LOREBOOK_AGENT_INVALID_ACTION', 502);
                }
                observations.push({ call, callId, observation });
            }
            conversation.push({
                role: 'assistant',
                content: content || null,
                ...(roundProviderContinuity ? { providerContinuity: roundProviderContinuity } : {}),
                tool_calls: observations.map(({ call, callId }) => ({
                    id: callId, type: 'function', function: { name: call.name, arguments: call.arguments || '{}' },
                })),
            });
            conversation.push(...observations.map(({ callId, observation }) => ({ role: 'tool', tool_call_id: callId, content: observation })));
        }
    } catch (cause) {
        const error = cause.code === 'INVALID_GEOGRAPHY' ? new MultihogStateError(cause.message, 'LOREBOOK_AGENT_INVALID_ACTION', 502) : cause;
        if (error.code === 'LOREBOOK_AGENT_INVALID_ACTION' && rejectedCalls?.length) {
            const calls = rejectedCalls.map(({ name, arguments: args }) => ({ name, arguments: args }));
            error.rejectedCall = JSON.stringify(redactSecrets(calls, secrets)).slice(0, 12000);
        }
        if (error.code && error.code !== 'PROVIDER_DISPATCH_FAILED') throw error;
        throw new MultihogStateError(redactSecrets(error.message, secrets), error.code || 'LOREBOOK_AGENT_FAILED',
            error.status || 502, redactSecrets(error.details, secrets));
    }
    throw new MultihogStateError('Lorebook Agent exceeded its tool-turn limit.', 'LOREBOOK_AGENT_TURN_LIMIT', 502);
}
