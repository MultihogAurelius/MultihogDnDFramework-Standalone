import { compileCustomRng } from '../../public/scripts/multihog/custom-rng.js';
import { createHash } from 'node:crypto';
import { getFactoryCartridgePayload, CARTRIDGE_PAYLOAD_GROUPS } from '../../public/scripts/extensions/multihog/src/state/factory-and-diff.js';
import { CHAT_SETUP_RECORD_VERSION, CYOA_VISUAL_CONFIG_KEYS, applyChatSetup } from '../../public/scripts/extensions/multihog/src/state/chat-setup.js';
import { credentialConfigPaths } from '../../public/scripts/multihog/configuration-policy.js';
import { MULTIHOG_COMPONENTS, stateAuthorityForKey } from '../../public/scripts/multihog/schema-registry.js';
import { MultihogStateError } from './errors.js';
import { resolveCatalogSettings } from '../../public/scripts/multihog/managed-main.js';
import { BENCH_TRIGGER_MODES } from '../../public/scripts/multihog/bench-contract.js';
import { validWorldDriftSettings } from '../../public/scripts/multihog/world-drift-config.js';
import { validEvolutionCurveballSettings } from '../../public/scripts/extensions/multihog/map-evolution-curveballs.js';
import { invalidLevelUpReferenceDocs, LEVEL_UP_MAX_DOCS_PER_SCOPE } from '../../public/scripts/multihog/level-up-contract.js';
import { coreRules } from '../../public/scripts/multihog/progression-guidance.js';
import { normalizeEconomySchema } from '../../public/scripts/multihog/economy-anchor-schema.js';

const fail = message => { throw new MultihogStateError(message, 'INVALID_CARTRIDGE_LOAD', 400); };
const catalogs = { customFields: 'trackerModuleDatabase', customSyspromptLibrary: 'syspromptSnippetDatabase', gameSystems: 'gameSystemDatabase' };
const PROGRESSION_DISTRIBUTIONS = ['shared', 'split', 'individual', 'player-only'];
const PROGRESSION_HP_MODES = ['fixed', 'roll', 'minimum', 'higher', 'maximum'];
const PROGRESSION_DEFAULT_MODES = ['automatic', 'assisted', 'manual'];
const PROGRESSION_DEFAULT_SCOPES = ['companions', 'all'];
const PROGRESSION_SETTINGS_KEYS = ['stockProgression', 'distribution', 'hpMode', 'defaultMode', 'defaultScope', 'shared', 'actors'];
const PROGRESSION_ACTOR_KEYS = ['mode', 'optOut', 'docs', 'preparationDocs'];

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function progressionDocSignature(doc) {
    const content = typeof doc?.content === 'string' ? doc.content.replace(/\r\n?/g, '\n') : (doc?.content ?? '');
    return stableJson({ title: doc?.title ?? '', content });
}

export function progressionDocCopy(doc, overrides = {}) {
    return {
        id: doc.id,
        title: doc.title,
        content: doc.content,
        ...(doc.updatedAt !== undefined ? { updatedAt: doc.updatedAt } : {}),
        ...overrides,
    };
}

export function validateProgressionLibrary(docs) {
    const error = invalidLevelUpReferenceDocs({ progressionLibrary: docs }, ['progressionLibrary']);
    if (error) fail(error);
    if (docs.some(doc => doc.id === coreRules.id)) {
        fail('Progression document IDs cannot use the reserved "core" identifier.');
    }
}

function normalizeProgressionDocIdList(value, label, { allowCore, allowedDocIds, pruneMissingDocIds }) {
    if (!Array.isArray(value)) fail(`${label} must be an array of document IDs.`);
    const maxLen = LEVEL_UP_MAX_DOCS_PER_SCOPE + (allowCore ? 1 : 0);
    if (value.length > maxLen) fail(`${label} cannot exceed ${maxLen} document IDs.`);
    const seen = new Set();
    const result = [];
    for (const id of value) {
        if (typeof id !== 'string' || !id.trim() || id.length > 128 || /[\x00-\x1f]/.test(id)) {
            fail(`${label} entries must be bounded non-empty document ID strings.`);
        }
        if (seen.has(id)) fail(`${label} contains duplicate document IDs.`);
        seen.add(id);
        if (id === coreRules.id) {
            if (!allowCore) fail(`${label} cannot include the reserved "core" document.`);
            result.push(id);
            continue;
        }
        if (allowedDocIds === null || allowedDocIds.has(id)) {
            result.push(id);
        } else if (!pruneMissingDocIds) {
            fail(`${label} references a progression document that is missing from the cartridge.`);
        }
    }
    return result;
}

export function validateAndNormalizeProgressionSettings(raw, { allowedDocIds = null, stripNonPlayerActors = true, pruneMissingDocIds = false } = {}) {
    if (!isPlainObject(raw)) fail('Progression settings must be an object.');
    if (Object.keys(raw).some(key => !PROGRESSION_SETTINGS_KEYS.includes(key))) {
        fail('Progression settings contain an unsupported field.');
    }
    const normalized = {};
    if (raw.stockProgression !== undefined) {
        if (typeof raw.stockProgression !== 'boolean') fail('Invalid stock progression toggle.');
        normalized.stockProgression = raw.stockProgression;
    }
    if (raw.distribution !== undefined) {
        if (!PROGRESSION_DISTRIBUTIONS.includes(raw.distribution)) fail('Invalid progression distribution mode.');
        normalized.distribution = raw.distribution;
    }
    if (raw.hpMode !== undefined) {
        if (!PROGRESSION_HP_MODES.includes(raw.hpMode)) fail('Invalid progression HP mode.');
        normalized.hpMode = raw.hpMode;
    }
    if (raw.defaultMode !== undefined) {
        if (!PROGRESSION_DEFAULT_MODES.includes(raw.defaultMode)) fail('Invalid progression default level-up mode.');
        normalized.defaultMode = raw.defaultMode;
    }
    if (raw.defaultScope !== undefined) {
        if (!PROGRESSION_DEFAULT_SCOPES.includes(raw.defaultScope)) fail('Invalid progression default level-up scope.');
        normalized.defaultScope = raw.defaultScope;
    }
    if (Object.hasOwn(raw, 'shared') && raw.shared !== undefined) {
        normalized.shared = normalizeProgressionDocIdList(raw.shared, 'progressionSettings.shared', {
            allowCore: true,
            allowedDocIds,
            pruneMissingDocIds,
        });
    }
    if (Object.hasOwn(raw, 'actors') && raw.actors !== undefined) {
        if (!isPlainObject(raw.actors)) fail('Progression actor settings must be an object.');
        const nextActors = {};
        for (const [actorKey, actorVal] of Object.entries(raw.actors)) {
            if (!isPlainObject(actorVal)) fail('Progression actor settings entries must be objects.');
            if (Object.keys(actorVal).some(key => !PROGRESSION_ACTOR_KEYS.includes(key))) {
                fail('Progression actor settings contain an unsupported field.');
            }
            const nextActor = {};
            if (actorVal.mode !== undefined) {
                if (!PROGRESSION_DEFAULT_MODES.includes(actorVal.mode)) fail('Invalid actor progression mode.');
                nextActor.mode = actorVal.mode;
            }
            if (actorVal.optOut !== undefined) {
                if (typeof actorVal.optOut !== 'boolean') fail('Actor progression optOut flag must be boolean.');
                nextActor.optOut = actorVal.optOut;
            }
            if (Object.hasOwn(actorVal, 'docs') && actorVal.docs !== undefined) {
                const docs = normalizeProgressionDocIdList(actorVal.docs, `progressionSettings.actors.${actorKey}.docs`, {
                    allowCore: true,
                    allowedDocIds,
                    pruneMissingDocIds,
                });
                if (!pruneMissingDocIds || actorVal.docs.length === 0 || docs.length > 0) nextActor.docs = docs;
            }
            if (Object.hasOwn(actorVal, 'preparationDocs') && actorVal.preparationDocs !== undefined) {
                const prepDocs = normalizeProgressionDocIdList(actorVal.preparationDocs, `progressionSettings.actors.${actorKey}.preparationDocs`, {
                    allowCore: false,
                    allowedDocIds,
                    pruneMissingDocIds,
                });
                if (!pruneMissingDocIds || actorVal.preparationDocs.length === 0 || prepDocs.length > 0) nextActor.preparationDocs = prepDocs;
            }
            if ((!stripNonPlayerActors || actorKey === 'player') && Object.keys(nextActor).length > 0) {
                nextActors[actorKey] = nextActor;
            }
        }
        if (Object.keys(nextActors).length > 0) normalized.actors = nextActors;
    }
    return normalized;
}

export function referencedProgressionDocIds(progressionSettings) {
    const ids = new Set();
    const add = list => {
        for (const id of Array.isArray(list) ? list : []) {
            if (id && id !== coreRules.id) ids.add(id);
        }
    };
    add(progressionSettings?.shared);
    add(progressionSettings?.actors?.player?.docs);
    add(progressionSettings?.actors?.player?.preparationDocs);
    return ids;
}

export function remapProgressionSettingsDocIds(progressionSettings, idMap) {
    const copy = structuredClone(progressionSettings || {});
    const remapList = list => [...new Set(list.map(id => idMap.get(id) ?? id))];
    if (Array.isArray(copy.shared)) copy.shared = remapList(copy.shared);
    if (copy.actors?.player) {
        if (Array.isArray(copy.actors.player.docs)) copy.actors.player.docs = remapList(copy.actors.player.docs);
        if (Array.isArray(copy.actors.player.preparationDocs)) copy.actors.player.preparationDocs = remapList(copy.actors.player.preparationDocs);
    }
    return copy;
}

export function mergeProgressionDocuments(existingDocs, incomingDocs, cartridgeKey) {
    const docs = Array.isArray(existingDocs) ? existingDocs.map(doc => progressionDocCopy(doc)) : [];
    let changed = false;
    const docIdMap = new Map();
    for (const row of Array.isArray(incomingDocs) ? incomingDocs : []) {
        const signature = progressionDocSignature(row);
        let target = docs.find(entry => progressionDocSignature(entry) === signature)
            ?? docs.find(entry => entry.id === row.id);
        if (!target) {
            target = progressionDocCopy(row);
            docs.push(target);
            changed = true;
        } else if (progressionDocSignature(target) !== signature) {
            const variantId = deterministicCatalogUuid('cartridge-progression-doc', `${cartridgeKey}:${row.id}:${signature}`);
            let variant = docs.find(entry => entry.id === variantId);
            if (!variant) {
                variant = progressionDocCopy(row, { id: variantId });
                docs.push(variant);
                changed = true;
            }
            target = variant;
        }
        docIdMap.set(row.id, target.id);
    }
    if (changed) validateProgressionLibrary(docs);
    return { docs, docIdMap, changed };
}

function deterministicCatalogUuid(namespace, key) {
    const bytes = createHash('sha256').update(`multihog:${namespace}:${key}`).digest();
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.subarray(0, 16).toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function legacyCatalogUuid(field, id) {
    if (typeof id !== 'string' || !/^\d{13}$/.test(id)) return id;
    // The old editors used Date.now() strings. Keep their identity stable across loads.
    return deterministicCatalogUuid(`cartridge-catalog:${field}`, id);
}

function stableJson(value) {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function catalogDefinitionSignature(item) {
    const copy = structuredClone(item || {});
    delete copy.id;
    delete copy.enabled;
    delete copy.globalEnabled;
    delete copy.scope;
    delete copy._chatSetupMember;
    return stableJson(copy);
}

function catalogDefinitionCopy(item, overrides = {}) {
    const copy = structuredClone(item || {});
    delete copy.enabled;
    delete copy.globalEnabled;
    delete copy._chatSetupMember;
    return { ...copy, ...overrides };
}

function stripCyoaVisualKeys(cyoaConfig) {
    const copy = structuredClone(cyoaConfig || {});
    for (const key of CYOA_VISUAL_CONFIG_KEYS) delete copy[key];
    return copy;
}

function normalizeLegacyCatalogIds(settings) {
    for (const field of Object.keys(catalogs)) {
        for (const row of Array.isArray(settings[field]) ? settings[field] : []) {
            if (!row || typeof row !== 'object') continue;
            row.id = legacyCatalogUuid(field, row.id);
            if (field === 'gameSystems' && row.syspromptLibraryId) {
                row.syspromptLibraryId = legacyCatalogUuid('customSyspromptLibrary', row.syspromptLibraryId);
            }
        }
    }
    if (Array.isArray(settings.syspromptSectionOrder)) {
        settings.syspromptSectionOrder = settings.syspromptSectionOrder.map(key =>
            typeof key === 'string' && key.startsWith('lib:') ? `lib:${legacyCatalogUuid('customSyspromptLibrary', key.slice(4))}` : key);
    }
}

function mergeRouterCustomTags(existingTags, incomingTags, { updateExistingModules = false } = {}) {
    const result = Array.isArray(existingTags) ? structuredClone(existingTags) : [];
    const indexByTag = new Map();
    result.forEach((row, index) => {
        const tag = String(row?.tag || '').trim().toUpperCase();
        if (tag && !indexByTag.has(tag)) indexByTag.set(tag, index);
    });
    const keptCategories = [];
    for (const row of Array.isArray(incomingTags) ? incomingTags : []) {
        const tag = String(row?.tag || '').trim().toUpperCase();
        if (tag && indexByTag.has(tag)) {
            const existingIndex = indexByTag.get(tag);
            const existing = result[existingIndex];
            if (stableJson(existing) !== stableJson(row)) {
                if (updateExistingModules) {
                    const updated = structuredClone(row);
                    if (Object.hasOwn(existing, 'enabled') && !Object.hasOwn(updated, 'enabled')) {
                        updated.enabled = existing.enabled;
                    }
                    result[existingIndex] = updated;
                } else {
                    keptCategories.push({ tag, label: row.label || existing.label || tag });
                }
            }
            continue;
        }
        result.push(structuredClone(row));
        if (tag) indexByTag.set(tag, result.length - 1);
    }
    return { tags: result, keptCategories };
}

export function validateCartridgeLoad(input) {
    const keys = ['chatId', 'expectedChatRevision', 'expectedGlobalRevision', 'expectedCampaignRevision', 'mutationId', 'cartridgeId', 'groups', 'updateExistingModules'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))
        || typeof input.cartridgeId !== 'string' || !input.cartridgeId || input.cartridgeId.length > 160
        || !Array.isArray(input.groups) || !input.groups.length || new Set(input.groups).size !== input.groups.length
        || (Object.hasOwn(input, 'updateExistingModules') && typeof input.updateExistingModules !== 'boolean')
        || input.groups.some(id => !CARTRIDGE_PAYLOAD_GROUPS.some(group => group.id === id))) fail('Select known, unique cartridge groups and an immutable cartridge ID.');
}

/** Resolve stored authority, never an incoming configuration snapshot. */
function readCartridgeGroups(settings, stored, groups, { updateExistingModules = false } = {}) {
    const factory = getFactoryCartridgePayload();
    const payload = stored.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Buffer.byteLength(JSON.stringify(payload)) > 2 * 1024 * 1024
        || credentialConfigPaths(payload).length || Object.keys(payload).some(key => !Object.hasOwn(factory, key))) fail('The stored cartridge payload is invalid.');
    const keys = [...new Set(groups.flatMap(id => CARTRIDGE_PAYLOAD_GROUPS.find(group => group.id === id).keys))];
    const existingDocs = settings.progressionLibrary;
    const existingRouterCustomTags = Array.isArray(settings.routerCustomTags) ? settings.routerCustomTags : [];
    let keptCategories = [];
    const expanded = resolveCatalogSettings(payload);
    normalizeLegacyCatalogIds(expanded);
    for (const key of keys) {
        if (key === 'progressionLibrary' || key === 'progressionSettings') continue;
        const value = Object.hasOwn(payload, key) ? payload[key] : factory[key];
        if (key === 'customRng') {
            if (value !== null) {
                try { compileCustomRng(value); } catch (error) { fail(error.message); }
            }
            settings.customRng = structuredClone(value);
            continue;
        }
        if (key === 'economySchema') {
            if (value !== null) {
                const normalized = isPlainObject(value) ? normalizeEconomySchema(value) : null;
                if (!normalized) fail('Invalid economySchema in stored cartridge.');
                settings.economySchema = normalized;
            } else {
                settings.economySchema = null;
            }
            continue;
        }
        if (key === 'benchTriggerMode' && !BENCH_TRIGGER_MODES.includes(value)) {
            fail('Invalid bench trigger mode in stored cartridge.');
        }
        if (key === 'worldProgressionDrift' && !validWorldDriftSettings(value)) {
            fail('Invalid world progression drift settings in stored cartridge.');
        }
        if (key === 'mapEvolutionCurveballs' && !validEvolutionCurveballSettings(value)) {
            fail('Invalid Map Evolution curveball settings in stored cartridge.');
        }
        if (key === 'narratorHiddenModules') {
            if (!isPlainObject(value) || Object.entries(value).some(([tag, hidden]) => !/^[A-Z][A-Z0-9_]{0,63}$/.test(tag) || typeof hidden !== 'boolean')) {
                fail('Invalid narratorHiddenModules in stored cartridge.');
            }
            settings.narratorHiddenModules = Object.fromEntries(Object.entries(value).filter(([, hidden]) => hidden === true));
            continue;
        }
        const expected = factory[key];
        if (value === null || Array.isArray(value) !== Array.isArray(expected) || typeof value !== typeof expected
            || (typeof value === 'string' && value.length > 256 * 1024)
            || (Array.isArray(value) && value.length > 1000)
            || (typeof value === 'number' && !Number.isFinite(value))) fail(`Invalid stored cartridge field: ${key}.`);
        if (key === 'routerCustomTags') {
            const merged = mergeRouterCustomTags(existingRouterCustomTags, expanded.routerCustomTags, { updateExistingModules });
            settings.routerCustomTags = merged.tags;
            keptCategories = merged.keptCategories;
            continue;
        }
        settings[key] = structuredClone(expanded[key]);
    }
    if (keys.includes('progressionLibrary') || keys.includes('progressionSettings')) {
        const incomingDocs = Object.hasOwn(payload, 'progressionLibrary') ? payload.progressionLibrary : factory.progressionLibrary;
        validateProgressionLibrary(incomingDocs);
        const incomingSettings = Object.hasOwn(payload, 'progressionSettings') ? payload.progressionSettings : factory.progressionSettings;
        const normalizedSettings = validateAndNormalizeProgressionSettings(incomingSettings, {
            allowedDocIds: new Set(incomingDocs.map(doc => doc.id)),
            stripNonPlayerActors: true,
        });
        const merged = mergeProgressionDocuments(existingDocs, incomingDocs, stored?.id || 'cartridge');
        settings.progressionLibrary = merged.docs;
        settings.progressionSettings = remapProgressionSettingsDocIds(normalizedSettings, merged.docIdMap);
    }
    for (const field of Object.keys(catalogs)) {
        if (!keys.includes(field)) continue;
        const rows = settings[field];
        const ids = new Set(), tags = new Set();
        for (const row of rows) {
            if (!row || typeof row !== 'object' || typeof row.id !== 'string'
                || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id) || ids.has(row.id)
                || !['chat', 'global'].includes(row.scope) || typeof row.enabled !== 'boolean') fail('Catalog definitions require unique immutable UUIDs, scope and activation.');
            ids.add(row.id);
            if (field === 'customFields' && (typeof row.tag !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(row.tag) || tags.has(row.tag))) fail('Module tags must be unique and valid.');
            tags.add(row.tag);
        }
    }
    const claimedSystemTags = new Set();
    const claimedSystemSnippets = new Set();
    for (const system of keys.includes('gameSystems') ? settings.gameSystems : []) {
        const tag = typeof system.customFieldTag === 'string' ? system.customFieldTag.trim().toUpperCase() : '';
        const snippetId = typeof system.syspromptLibraryId === 'string' ? system.syspromptLibraryId.trim() : '';
        if ((snippetId && !settings.customSyspromptLibrary.some(row => row.id === snippetId))
            || (tag && !settings.customFields.some(row => String(row.tag || '').trim().toUpperCase() === tag))) fail('Select the associated catalog groups together; a bundle cannot reference missing definitions.');
        if (tag && claimedSystemTags.has(tag)) fail('Multiple Game Systems cannot share the same tracker module tag.');
        if (snippetId && claimedSystemSnippets.has(snippetId)) fail('Multiple Game Systems cannot share the same GM section snippet.');
        if (tag) claimedSystemTags.add(tag);
        if (snippetId) claimedSystemSnippets.add(snippetId);
    }
    if (keys.includes('cyoaConfig')) {
        settings.cyoaVisualConfig = Object.fromEntries(CYOA_VISUAL_CONFIG_KEYS.filter(key => Object.hasOwn(settings.cyoaConfig, key)).map(key => [key, settings.cyoaConfig[key]]));
        for (const key of CYOA_VISUAL_CONFIG_KEYS) delete settings.cyoaConfig[key];
        keys.push('cyoaVisualConfig');
    }
    if (keys.includes('npcSectionPresets')) { delete settings._activePreset_npcSectionPresets; keys.push('_activePreset_npcSectionPresets'); }
    if (keys.includes('pcSectionPresets')) { delete settings._activePreset_pcSectionPresets; keys.push('_activePreset_pcSectionPresets'); }
    return { keys, keptCategories };
}

function mergeCatalogs(config, settings, keys, stored, { updateExistingModules = false } = {}) {
    const snippets = structuredClone(Array.isArray(config?.syspromptSnippetDatabase) ? config.syspromptSnippetDatabase : []);
    const fields = structuredClone(Array.isArray(config?.trackerModuleDatabase) ? config.trackerModuleDatabase : []);
    const systems = structuredClone(Array.isArray(config?.gameSystemDatabase) ? config.gameSystemDatabase : []);
    let snippetsChanged = false, fieldsChanged = false, systemsChanged = false;
    const keptModules = [];
    const setup = {
        version: CHAT_SETUP_RECORD_VERSION,
        customFieldStates: {},
        syspromptSnippetStates: {},
        gameSystemStates: {},
    };
    const cartridgeKey = stored?.id || 'cartridge';

    const snippetIdMap = new Map();
    for (const row of keys.includes('customSyspromptLibrary') ? settings.customSyspromptLibrary : []) {
        const enabled = Boolean(row.enabled);
        const signature = catalogDefinitionSignature(row);
        const matchesEnabled = entry => entry.scope !== 'global' || Boolean(entry.globalEnabled) === enabled;
        let target = snippets.find(entry => catalogDefinitionSignature(entry) === signature && matchesEnabled(entry))
            ?? snippets.find(entry => entry.id === row.id);
        if (!target) {
            target = catalogDefinitionCopy(row, { scope: 'chat' });
            snippets.push(target);
            snippetsChanged = true;
        } else if (catalogDefinitionSignature(target) !== signature || !matchesEnabled(target)) {
            const variantId = deterministicCatalogUuid('cartridge-snippet', `${cartridgeKey}:${row.id}:${signature}`);
            let variant = snippets.find(entry => entry.id === variantId);
            if (!variant) {
                variant = catalogDefinitionCopy(row, { id: variantId, scope: 'chat' });
                snippets.push(variant);
                snippetsChanged = true;
            }
            target = variant;
        }
        snippetIdMap.set(row.id, target.id);
        if (target.scope !== 'global') setup.syspromptSnippetStates[target.id] = enabled;
    }

    for (const row of keys.includes('customFields') ? settings.customFields : []) {
        const enabled = Boolean(row.enabled);
        const tag = String(row.tag || '').trim().toUpperCase();
        const index = fields.findIndex(entry => String(entry?.tag || '').trim().toUpperCase() === tag);
        let target = index >= 0 ? fields[index] : null;
        if (!target) {
            const id = fields.some(entry => entry.id === row.id)
                ? deterministicCatalogUuid('cartridge-field', `${cartridgeKey}:${row.id}:${tag}`)
                : row.id;
            target = catalogDefinitionCopy(row, { id, scope: 'chat' });
            fields.push(target);
            fieldsChanged = true;
        } else if (catalogDefinitionSignature(target) !== catalogDefinitionSignature(row)) {
            if (updateExistingModules) {
                const preserved = { id: target.id, scope: target.scope };
                if (Object.hasOwn(target, 'globalEnabled')) preserved.globalEnabled = target.globalEnabled;
                target = catalogDefinitionCopy(row, preserved);
                fields[index] = target;
                fieldsChanged = true;
            } else {
                keptModules.push({ tag, label: row.label || target.label || tag });
            }
        }
        if (target.scope !== 'global') setup.customFieldStates[tag] = enabled;
    }

    for (const row of keys.includes('gameSystems') ? settings.gameSystems : []) {
        const enabled = Boolean(row.enabled);
        const candidate = { ...row };
        if (candidate.syspromptLibraryId && snippetIdMap.has(candidate.syspromptLibraryId)) {
            candidate.syspromptLibraryId = snippetIdMap.get(candidate.syspromptLibraryId);
        }
        const signature = catalogDefinitionSignature(candidate);
        const matchesEnabled = entry => entry.scope !== 'global' || Boolean(entry.globalEnabled) === enabled;
        let target = systems.find(entry => catalogDefinitionSignature(entry) === signature && matchesEnabled(entry))
            ?? systems.find(entry => entry.id === candidate.id);
        if (!target) {
            target = catalogDefinitionCopy(candidate, { scope: 'chat' });
            systems.push(target);
            systemsChanged = true;
        } else if (catalogDefinitionSignature(target) !== signature || !matchesEnabled(target)) {
            const variantId = deterministicCatalogUuid('cartridge-system', `${cartridgeKey}:${candidate.id}:${signature}`);
            let variant = systems.find(entry => entry.id === variantId);
            if (!variant) {
                variant = catalogDefinitionCopy(candidate, { id: variantId, scope: 'chat' });
                systems.push(variant);
                systemsChanged = true;
            }
            target = variant;
        }
        if (target.scope !== 'global') setup.gameSystemStates[target.id] = enabled;
    }

    if (Array.isArray(settings.syspromptSectionOrder)) {
        settings.syspromptSectionOrder = settings.syspromptSectionOrder.map(key => (
            typeof key === 'string' && key.startsWith('lib:') && snippetIdMap.has(key.slice(4))
                ? `lib:${snippetIdMap.get(key.slice(4))}`
                : key
        ));
    }

    const globalCatalogUpdates = {};
    if (fieldsChanged) globalCatalogUpdates.trackerModuleDatabase = fields;
    if (snippetsChanged) globalCatalogUpdates.syspromptSnippetDatabase = snippets;
    if (systemsChanged) globalCatalogUpdates.gameSystemDatabase = systems;
    return { setup, globalCatalogUpdates, keptModules };
}

export function applyCartridgeLoad(settings, stored, groups, { updateExistingModules = false } = {}) {
    const { keys, keptCategories } = readCartridgeGroups(settings, stored, groups, { updateExistingModules });
    const { setup, globalCatalogUpdates, keptModules } = mergeCatalogs(settings, settings, keys, stored, { updateExistingModules });
    Object.assign(settings, globalCatalogUpdates);
    keys.push(...Object.keys(globalCatalogUpdates));
    const previous = settings.setup || {};
    if (!keys.includes('customFields')) setup.customFieldStates = previous.customFieldStates || {};
    if (!keys.includes('customSyspromptLibrary')) setup.syspromptSnippetStates = previous.syspromptSnippetStates || {};
    if (!keys.includes('gameSystems')) setup.gameSystemStates = previous.gameSystemStates || {};
    settings.setup = { ...previous, ...setup };
    applyChatSetup(settings, settings.setup);
    keys.push('setup');
    // Persist definitions and setup only. The live arrays include this chat's activation flags.
    return { keys: [...new Set(keys)].filter(key => !Object.hasOwn(catalogs, key)), keptModules, keptCategories };
}

/**
 * Derive sparse per-campaign preferences from a stored cartridge without
 * replacing existing global catalogs or non-catalog global settings.
 * Missing or conflicting catalog entries are merged additively as chat-scoped
 * definitions so existing campaigns are never altered.
 */
export function prepareNewCampaignCartridgePreferences(config, stored) {
    const allGroups = CARTRIDGE_PAYLOAD_GROUPS.map(group => group.id);
    const factory = resolveCatalogSettings({});
    const settings = resolveCatalogSettings({});
    const { keys } = readCartridgeGroups(settings, stored, allGroups);

    const { setup, globalCatalogUpdates } = mergeCatalogs(config, settings, keys, stored);
    const cartridgeKey = stored?.id || 'cartridge';
    const docMerge = mergeProgressionDocuments(config?.progressionLibrary, settings.progressionLibrary, cartridgeKey);
    settings.progressionSettings = remapProgressionSettingsDocIds(settings.progressionSettings, docMerge.docIdMap);

    const campaignConfig = {};
    const scheduler = {};
    for (const key of keys) {
        const authority = stateAuthorityForKey(key);
        if (authority === MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG && key !== 'setup') {
            const baseline = key === 'cyoaConfig' ? stripCyoaVisualKeys(factory.cyoaConfig) : factory[key];
            if (JSON.stringify(settings[key]) !== JSON.stringify(baseline)) {
                campaignConfig[key] = structuredClone(settings[key]);
            }
        } else if (authority === MULTIHOG_COMPONENTS.SCHEDULER) {
            if (JSON.stringify(settings[key]) !== JSON.stringify(factory[key])) {
                scheduler[key] = structuredClone(settings[key]);
            }
        }
    }

    if (Object.keys(setup.customFieldStates).length
        || Object.keys(setup.syspromptSnippetStates).length
        || Object.keys(setup.gameSystemStates).length) {
        campaignConfig.setup = setup;
    }

    if (docMerge.changed) globalCatalogUpdates.progressionLibrary = docMerge.docs;

    return {
        campaignConfig,
        scheduler,
        globalCatalogUpdates: Object.keys(globalCatalogUpdates).length ? globalCatalogUpdates : null,
    };
}
