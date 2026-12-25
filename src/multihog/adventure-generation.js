import { CAMPAIGN_DATE_PATTERN, DEFAULT_CALENDAR_DATE, normalizeCalendarDate } from '../../public/scripts/multihog/calendar-date.js';
import crypto from 'node:crypto';
import { MultihogStateError } from './errors.js';
import { measurePromptText } from './prompt-accounting.js';
import { DEFAULT_NPC_SECTIONS } from '../../public/scripts/extensions/multihog/src/state/schema-sections.js';
import { MODULE_BOOK_CATEGORY } from '../../public/scripts/extensions/multihog/src/state/default-modules.js';
import {
    ADVENTURE_ENTITY_BATCH_LIMIT,
    ADVENTURE_ENTITY_CATEGORIES,
    DEFAULT_ADVENTURE_ECONOMY_SYSTEM_PROMPT,
    DEFAULT_ADVENTURE_ENTITY_SYSTEM_PROMPT,
    DEFAULT_ADVENTURE_INTEGRATION_SYSTEM_PROMPT,
    DEFAULT_ADVENTURE_SCENARIO_SYSTEM_PROMPT,
} from '../../public/scripts/extensions/multihog/adventure-wizard-prompts.js';
import { formatEntityBody, normalizeFieldsInput, readEntryFields } from '../lorebooks/entity-fields.js';
import { leafLocationName } from '../lorebooks/location-tree.js';
import { resolvePromptSettings } from '../../public/scripts/multihog/managed-main.js';
import {
    ECONOMY_JSON_SCHEMA,
    MAX_ECONOMY_ANCHOR_CHARS,
    formatEconomyAnchorText,
    normalizeEconomySchema,
} from '../../public/scripts/multihog/economy-anchor-schema.js';

const GENRES = Object.freeze({
    fantasy: 'Fantasy',
    realistic: 'Modern / Realistic',
    scifi: 'Sci-Fi',
    horror: 'Horror',
});
const COMPACT_ID_RE = /^[A-Z][A-Z0-9_]{0,31}:[1-9]\d*$/;
const BATCH_PARENT_RE = /^\$batch:(0|[1-9]\d*)$/;
const FORBIDDEN_DELIMITER_NAMES = Object.freeze(['core', 'map']);
const LEADING_TIMESTAMP_RE = new RegExp(String.raw`^\[${CAMPAIGN_DATE_PATTERN}[^\]]*\]`, 'i');
const NPC_INTEGRATION_EDITABLE_FIELDS = Object.freeze(['Brief Background']);
const NON_NPC_EDITABLE_FIELDS = Object.freeze(['Overview']);

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const normalizeName = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase();

function resolveInitialChronicleTimestamp(database, chatId) {
    const row = database.prepare(`SELECT payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'scheduler'`).get(chatId);
    let scheduler = {};
    if (row?.payload) {
        try { scheduler = JSON.parse(row.payload) || {}; } catch { scheduler = {}; }
    }
    const isCalendar = Boolean(scheduler.useDdMmYyFormat);
    const is24h = Boolean(scheduler.use24hTime);
    const date = isCalendar
        ? (normalizeCalendarDate(scheduler.initialDate) ?? DEFAULT_CALENDAR_DATE)
        : 'Day 1';
    const time = String(scheduler.initialTime || (is24h ? '08:00' : '08:00 AM')).trim();
    return `[${date}, ${time}]`;
}

function ensureChronicleTimestamp(content, timestamp) {
    const trimmed = String(content || '').trim();
    if (!trimmed) return '';
    if (LEADING_TIMESTAMP_RE.test(trimmed)) return trimmed;
    const prefix = String(timestamp || '[Day 1, 08:00 AM]').trim();
    return `${prefix} ${trimmed}`;
}

function buildAllowedFieldMap(names) {
    const map = new Map();
    for (const name of names || []) {
        const clean = String(name || '').trim();
        if (clean && clean.toLowerCase() !== 'content') {
            map.set(clean.toLowerCase(), clean);
        }
    }
    return map;
}

function editableIntegrationFieldMap(category) {
    return buildAllowedFieldMap(category === 'NPC' ? NPC_INTEGRATION_EDITABLE_FIELDS : NON_NPC_EDITABLE_FIELDS);
}

function fail(message, code = 'INVALID_ADVENTURE_INTENT', status = 400, details = undefined) {
    throw new MultihogStateError(message, code, status, details);
}

function hasForbiddenLegacyDelimiters(value) {
    const text = String(value || '').toLowerCase();
    for (const token of FORBIDDEN_DELIMITER_NAMES) {
        if (text.includes(`[${token}]`) || text.includes(`[/${token}]`)) return true;
    }
    return false;
}

function parseJsonObjectFromModel(raw, errorCode) {
    const text = String(raw || '').trim();
    if (!text || text.length > 256_000) {
        fail('Model returned empty or oversized output.', errorCode, 422);
    }
    const candidates = [text];
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence?.[1]) candidates.push(fence[1].trim());
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch {
            // Try next candidate
        }
    }
    fail('Model did not return a valid JSON object.', errorCode, 422);
}

function validateGenre(genre, code) {
    if (typeof genre !== 'string' || !Object.hasOwn(GENRES, genre)) {
        fail('Choose a supported campaign genre.', code);
    }
}

function validateOptionalText(value, maxLength, label, code) {
    if (value === undefined) return '';
    if (typeof value !== 'string' || value.length > maxLength) {
        fail(`${label} must be text of at most ${maxLength} characters.`, code);
    }
    return value.trim();
}

function readVisibleScopedCatalog(database, scopeId) {
    const rows = database.prepare(`
        SELECT e.id, e.public_id, e.label, e.category, e.revision, e.parent_id,
               e.search_keywords, e.content, b.id AS book_id, b.name AS book_name, b.revision AS book_revision
        FROM entries e
        JOIN lorebooks b ON b.id = e.lorebook_id
        JOIN scope_books s ON s.lorebook_id = b.id
        WHERE s.scope_id = ?
          AND coalesce(json_type(e.extra_json, '$.extensions.rpgSkeleton'), '') != 'true'
        ORDER BY e.id ASC
    `).all(scopeId);

    const byNumericId = new Map(rows.map(row => [Number(row.id), row]));
    const pathFor = (row, seen = new Set()) => {
        if (String(row.category).toUpperCase() !== 'LOC' || !row.parent_id) return row.label;
        if (seen.has(row.id)) return row.label;
        seen.add(row.id);
        const parent = byNumericId.get(Number(row.parent_id));
        return parent ? `${pathFor(parent, seen)} :: ${row.label}` : row.label;
    };

    return rows.map(row => {
        const fields = readEntryFields(database, row.id);
        const keys = database.prepare('SELECT value FROM entry_keywords WHERE entry_id = ? ORDER BY kind, ordinal')
            .all(row.id).map(item => item.value);
        return {
            numericId: Number(row.id),
            id: row.public_id,
            label: row.label,
            path: pathFor(row),
            category: String(row.category || 'WI').toUpperCase(),
            revision: Number(row.revision),
            parentId: row.parent_id ? byNumericId.get(Number(row.parent_id))?.public_id || null : null,
            bookId: Number(row.book_id),
            book: row.book_name,
            bookRevision: Number(row.book_revision),
            keys,
            fields,
            content: String(row.content || ''),
            body: formatEntityBody(fields, row.content || ''),
        };
    });
}

function compactInventoryLines(catalog, maxBodyChars = 240) {
    if (!catalog.length) return 'None yet.';
    return catalog.map(entry => {
        const overview = entry.fields.find(f => f.key.toLowerCase() === 'overview')?.value
            || entry.fields.slice(0, 2).map(f => `${f.key}: ${f.value}`).join(' | ')
            || entry.content;
        const snippet = String(overview || '').replace(/\s+/g, ' ').trim().slice(0, maxBodyChars);
        const namePart = entry.category === 'LOC' ? entry.path : entry.label;
        return `- [${entry.id}] (${entry.category}) ${namePart}${snippet ? ` — ${snippet}` : ''}`;
    }).join('\n');
}

function npcSectionsFor(settings) {
    const raw = Array.isArray(settings.npcCoreSections) && settings.npcCoreSections.length
        ? settings.npcCoreSections : DEFAULT_NPC_SECTIONS;
    return raw.filter(section => section && !section.hiddenUntilSet && typeof section.name === 'string' && section.name.trim());
}

function resolveCategoryBook(category, settings, catalog, scopeBooks, database) {
    const tag = String(category || 'WI').trim().toUpperCase() || 'WI';
    const existing = catalog.find(row => row.category === tag)?.book;
    if (existing) return existing;
    const moduleKey = Object.entries(settings.routerModules || {})
        .find(([, mod]) => String(mod?.tag || '').toUpperCase() === tag)?.[0];
    const fallbackSuffix = tag === 'LOC' ? 'Locations' : tag === 'FAC' ? 'Factions' : tag === 'NPC' ? 'NPCs' : 'Lore';
    const suffix = MODULE_BOOK_CATEGORY[moduleKey] || fallbackSuffix;
    const matching = (scopeBooks || []).find(name => String(name).toLowerCase().endsWith(`_${String(suffix).toLowerCase()}`)
        || String(name).toLowerCase() === String(suffix).toLowerCase());
    if (matching) return matching;
    const rawPrefix = String(settings.routerCampaignPrefix || '').trim();
    const prefix = rawPrefix && !/[\\/\x00-\x1f]/.test(rawPrefix) ? rawPrefix.slice(0, 180) : '';
    const preferred = prefix ? `${prefix}_${suffix}` : suffix;
    for (let index = 1; ; index++) {
        const candidate = index === 1 ? preferred : `${preferred} (${index})`;
        if ((scopeBooks || []).some(book => book.toLowerCase() === candidate.toLowerCase())) return candidate;
        if (!database.prepare('SELECT 1 FROM lorebooks WHERE name = ? COLLATE NOCASE').get(candidate)) return candidate;
    }
}

/* -------------------------------------------------------------------------- */
/* Stage 3 — Entity Generation                                                */
/* -------------------------------------------------------------------------- */

function buildCharacterThemeSection(value) {
    const theme = (value || '').trim();
    if (!theme) return '';
    return `## PLAYER CHARACTER THEMES
${theme}
Use the character's thematic details to inform suitable parts of the new world. Where they conflict, explicit initial setup takes precedence over the archetype. Preserve the campaign premise and established lore. Keep the setting varied and leave the player character's identity, history, and choices to character creation.`;
}

export function validateAdventureEntitiesIntent(intent) {
    const code = 'INVALID_ADVENTURE_ENTITIES_INTENT';
    const allowed = ['kind', 'category', 'count', 'genre', 'premise', 'extraInstructions', 'characterTheme', 'worldMapTierPlan', 'batchIndex', 'batchCount'];
    if (!intent || typeof intent !== 'object' || Array.isArray(intent) || intent.kind !== 'adventure-entities'
        || Object.keys(intent).some(key => !allowed.includes(key))) {
        fail('An explicit bounded adventure entity generation intent is required.', code);
    }
    if (intent.worldMapTierPlan !== undefined) {
        const plan = intent.worldMapTierPlan;
        if (!plan || typeof plan !== 'object' || Array.isArray(plan)
            || !Number.isSafeInteger(plan.t1Count) || plan.t1Count < 0 || plan.t1Count > 10
            || !Number.isSafeInteger(plan.t2PerT1) || plan.t2PerT1 < 0 || plan.t2PerT1 > 10
            || (plan.phase !== undefined && !['T1', 'T2'].includes(plan.phase))) {
            fail('worldMapTierPlan requires integer t1Count and t2PerT1 between 0 and 10.', code);
        }
    }
    if (!ADVENTURE_ENTITY_CATEGORIES.includes(intent.category)) {
        fail('Entity category must be LOC, FAC, or NPC.', code);
    }
    if (!Number.isSafeInteger(intent.count) || intent.count < 1 || intent.count > ADVENTURE_ENTITY_BATCH_LIMIT) {
        fail(`Entity batch count must be between 1 and ${ADVENTURE_ENTITY_BATCH_LIMIT}.`, code);
    }
    validateGenre(intent.genre, code);
    validateOptionalText(intent.premise, 8000, 'Premise', code);
    validateOptionalText(intent.extraInstructions, 8000, 'Extra instructions', code);
    validateOptionalText(intent.characterTheme, 1200, 'Character theme', code);
    if (intent.batchIndex !== undefined && (!Number.isSafeInteger(intent.batchIndex) || intent.batchIndex < 0 || intent.batchIndex > 20)) {
        fail('Invalid entity batch index.', code);
    }
    if (intent.batchCount !== undefined && (!Number.isSafeInteger(intent.batchCount) || intent.batchCount < 1 || intent.batchCount > 20)) {
        fail('Invalid entity batch count.', code);
    }
}

export function buildAdventureEntitiesPayload(intent, values, _main, { database, chatId, components, inputRevisions }) {
    validateAdventureEntitiesIntent(intent);
    const settings = resolvePromptSettings(values);
    const scopeId = String(components['campaign-config'].value.lorebookScopeId || chatId);
    const scope = database.prepare('SELECT revision FROM scope_state WHERE scope_id = ?').get(scopeId);
    const catalog = readVisibleScopedCatalog(database, scopeId);
    const tracker = components.tracker?.value || {};
    inputRevisions.adventureScope = {
        id: scopeId,
        revision: Number(scope?.revision || 0),
        catalogChecksum: hash(catalog.map(e => [e.id, e.revision])),
    };

    const existingNames = [...new Set([
        ...catalog.map(e => e.label),
        ...catalog.filter(e => e.category === 'LOC').map(e => e.path),
        tracker.playerCharacter?.name,
    ].filter(Boolean))];
    const existingLocIds = catalog.filter(e => e.category === 'LOC').map(e => e.id);
    const npcSections = npcSectionsFor(settings);
    const initialTimestamp = resolveInitialChronicleTimestamp(database, chatId);
    const category = intent.category;
    const baseSystem = String(values.adventureWizardEntitySystemPrompt || '').trim() || DEFAULT_ADVENTURE_ENTITY_SYSTEM_PROMPT;

    const tierPlanNote = (() => {
        if (category !== 'LOC' || !intent.worldMapTierPlan) return '';
        const { t1Count, t2PerT1, phase } = intent.worldMapTierPlan;
        if (phase === 'T1') {
            return `\nWorld map phase: T1 REGIONS ONLY. Generate exactly ${intent.count} broad root T1 region${intent.count === 1 ? '' : 's'} (valleys, provinces, wastes, forests, coasts, hills). Every entry MUST set "parentId": null. Do NOT generate settlements, dungeons, fortresses, or T3 rooms/buildings in this batch.`;
        }
        if (phase === 'T2') {
            const t1Catalog = catalog.filter(e => e.category === 'LOC' && !e.parentId);
            const t1List = t1Catalog.length
                ? t1Catalog.map(e => {
                    const existing = catalog.filter(c => c.parentId === e.id).length;
                    return `"${e.id}" (${e.label}, ${existing}/${t2PerT1} sites so far)`;
                }).join(', ')
                : '(use existing T1 LOC IDs from inventory)';
            return `\nWorld map phase: T2 SITES ONLY. Generate exactly ${intent.count} distinct T2 world-map destination${intent.count === 1 ? '' : 's'} (towns, villages, forts, dungeons, ruins, camps). Every entry MUST set "parentId" to the EXACT compact ID of its enclosing T1 region from the established inventory (${t1List}) — fill regions that have fewer than ${t2PerT1} sites first, never use "$batch:N", and make sure fields.Overview names that exact same parent region. Do NOT generate T1 regions or T3 rooms/buildings in this batch.`;
        }
        return `\nWorld map hierarchy target for this campaign: ${t1Count} broad T1 region${t1Count === 1 ? '' : 's'} with ${t2PerT1} T2 site${t2PerT1 === 1 ? '' : 's'} under each region. Put all ${t1Count} T1 regions at array indices 0..${Math.max(0, t1Count - 1)} with "parentId": null. Put all T2 sites at indices ${t1Count}..${intent.count - 1}, setting each "parentId" to the exact 0-based "$batch:N" index of the T1 region named in its Overview (or an existing T1 LOC ID from inventory). Do not generate T3 rooms/buildings here.`;
    })();
    const categorySpec = category === 'LOC'
        ? `Target category: LOC (Locations).
Generate exactly ${intent.count} distinct location ${intent.count === 1 ? 'entry' : 'entries'}.${tierPlanNote}
For each location:
- "category": "LOC"
- "label": location name (if "parentId" is set, use only the local child name without " :: ")
- "parentId": optional existing LOC ID from the inventory below, or "$batch:N" referencing an earlier LOC in this same response array (omit or null for root locations)
- "keys": 1 to 6 search keywords including the location name and any ancestor names
- "fields": { "Overview": "2-3 concise sentences describing geography, atmosphere, and purpose." } (ONLY "Overview" is allowed inside "fields")
- "content": optional concise starting chronicle note beginning with "${initialTimestamp} " (or empty string; never put "content" inside "fields")`
        : category === 'FAC'
            ? `Target category: FAC (Factions).
Generate exactly ${intent.count} distinct faction ${intent.count === 1 ? 'entry' : 'entries'}.
For each faction:
- "category": "FAC"
- "label": faction name
- "keys": 1 to 6 search keywords including the faction name and short aliases
- "fields": { "Overview": "2-4 concise sentences covering history, ideology, leadership, resources, and territorial or social influence." } (ONLY "Overview" is allowed inside "fields")
- "content": optional concise starting chronicle note beginning with "${initialTimestamp} " (or empty string; never put "content" inside "fields")`
            : `Target category: NPC (Non-Player Characters).
Generate exactly ${intent.count} distinct named NPC ${intent.count === 1 ? 'entry' : 'entries'} who naturally inhabit the established locations and factions.
For each NPC:
- "category": "NPC"
- "label": full character name
- "keys": 1 to 6 search keywords including the full name and useful short names/titles
- "fields": object using ONLY these exact section names as keys (never put "content" inside "fields"):
${npcSections.map(s => `  - "${s.name.trim()}": ${s.description || ''}`).join('\n')}
- "content": optional concise starting chronicle note beginning with "${initialTimestamp} " (or empty string)
Target concise, grounded entries (~${Number(settings.npcMinorWords) || 135} to ${Number(settings.npcMajorWords) || 225} words across fields).`;

    const outputContract = `OUTPUT CONTRACT:
Return ONLY one JSON object of the shape:
{ "entities": [ { "category": "${category}", "label": "...", "keys": ["..."], "fields": { ... }, "content": ""${category === 'LOC' ? ', "parentId": null' : ''} } ] }
Return exactly ${intent.count} ${intent.count === 1 ? 'entity' : 'entities'} in "entities". No Markdown fences, no commentary, no extra keys.`;

    const system = `${baseSystem}\n\n${categorySpec}\n\n${outputContract}`;
    const premise = (intent.premise || '').trim();
    const extra = (intent.extraInstructions || '').trim();
    const batchHeader = intent.batchCount && intent.batchCount > 1
        ? `Batch ${(intent.batchIndex ?? 0) + 1} of ${intent.batchCount}` : 'Single batch';
    const user = [
        `## CAMPAIGN FOUNDATION\nGenre: ${GENRES[intent.genre]}\nPremise: ${premise || '(none specified — build a coherent, grounded setting fitting the genre)'}${extra ? `\nUser Instructions: ${extra}` : ''}`,
        buildCharacterThemeSection(intent.characterTheme),
        `## REQUEST\nGenerate ${intent.count} new ${category} ${intent.count === 1 ? 'entry' : 'entries'} (${batchHeader}).`,
        `## ESTABLISHED WORLD INVENTORY (existing imported and previously generated entries — preserve canon and never duplicate)\n${compactInventoryLines(catalog)}`,
        existingNames.length ? `## EXISTING NAMES (DO NOT DUPLICATE)\n${existingNames.join(', ')}` : '',
    ].filter(Boolean).join('\n\n');

    const jsonSchema = {
        type: 'object',
        properties: {
            entities: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        category: { type: 'string', enum: [category] },
                        label: { type: 'string' },
                        keys: { type: 'array', items: { type: 'string' } },
                        fields: { type: 'object', additionalProperties: { type: 'string' } },
                        content: { type: 'string' },
                        ...(category === 'LOC' ? { parentId: { type: ['string', 'null'] } } : {}),
                    },
                    required: ['category', 'label', 'keys', 'fields'],
                    additionalProperties: false,
                },
            },
        },
        required: ['entities'],
        additionalProperties: false,
    };

    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    const promptAccounting = measurePromptText(`${system}\n${user}`);

    return {
        messages,
        tools: [],
        policy: {
            macroExpansion: 'literal',
            outputCleanup: 'none',
            providerStreaming: true,
            resultContract: 'adventure-entities-v1',
            maxAttempts: 1,
            schemaName: `adventure_entities_${category.toLowerCase()}`,
            strictSchema: false,
            jsonSchema,
            category,
            requestedCount: intent.count,
            existingNames: existingNames.map(normalizeName),
            existingLocIds,
            npcFieldNames: category === 'NPC' ? npcSections.map(s => s.name.trim()) : [],
            initialTimestamp,
            promptTokens: promptAccounting.textTokens,
        },
    };
}

export function parseGeneratedAdventureEntities(rawContent, policy) {
    const errorCode = 'INVALID_ADVENTURE_ENTITIES_OUTPUT';
    const parsed = parseJsonObjectFromModel(rawContent, errorCode);
    const list = Array.isArray(parsed.entities) ? parsed.entities : null;
    if (!list || !list.length) {
        fail('Entity generation returned no entities array.', errorCode, 422);
    }

    const expectedCategory = String(policy.category || '').toUpperCase();
    const requestedCount = Math.max(1, Number(policy.requestedCount) || 1);
    const takenNames = new Set((policy.existingNames || []).map(normalizeName));
    const existingLocIds = new Set(policy.existingLocIds || []);
    const accepted = [];
    const indexMap = new Map();
    const rejectionReasons = [];

    for (const [rawIndex, item] of list.entries()) {
        if (accepted.length >= requestedCount) break;
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            rejectionReasons.push(`Item ${rawIndex} was not an object.`);
            continue;
        }
        const cat = String(item.category || expectedCategory).trim().toUpperCase();
        if (cat !== expectedCategory) {
            rejectionReasons.push(`Item ${rawIndex} had category "${cat}", expected "${expectedCategory}".`);
            continue;
        }
        let label = typeof item.label === 'string' ? item.label.trim() : '';
        if (!label || label.length > 200 || /[\x00-\x1f]/.test(label)) {
            rejectionReasons.push(`Item ${rawIndex} had an invalid label.`);
            continue;
        }

        let parentId = null;
        if (item.parentId !== undefined && item.parentId !== null && item.parentId !== '') {
            if (expectedCategory !== 'LOC') {
                rejectionReasons.push(`Item ${rawIndex} ("${label}") set parentId on non-LOC category.`);
                continue;
            }
            const rawParent = String(item.parentId).trim();
            const batchMatch = rawParent.match(BATCH_PARENT_RE);
            if (batchMatch) {
                const targetRawIndex = Number(batchMatch[1]);
                if (!indexMap.has(targetRawIndex)) {
                    rejectionReasons.push(`Item ${rawIndex} ("${label}") referenced invalid batch parent "${rawParent}".`);
                    continue;
                }
                parentId = `$batch:${indexMap.get(targetRawIndex)}`;
            } else if (existingLocIds.has(rawParent)) {
                parentId = rawParent;
            } else {
                rejectionReasons.push(`Item ${rawIndex} ("${label}") referenced unknown parent LOC "${rawParent}".`);
                continue;
            }
            label = leafLocationName(label);
            if (!label) {
                rejectionReasons.push(`Item ${rawIndex} had an empty local location label.`);
                continue;
            }
        }

        const normLabel = normalizeName(label);
        if (takenNames.has(normLabel)) {
            rejectionReasons.push(`Duplicate entity name "${label}".`);
            continue;
        }

        const allowedFieldMap = buildAllowedFieldMap(
            expectedCategory === 'NPC'
                ? (policy.npcFieldNames?.length ? policy.npcFieldNames : DEFAULT_NPC_SECTIONS.filter(s => !s.hiddenUntilSet).map(s => s.name))
                : NON_NPC_EDITABLE_FIELDS,
        );
        let rescuedContent = '';
        let fields = [];
        if (item.fields && typeof item.fields === 'object' && !Array.isArray(item.fields)) {
            const rawEntries = [];
            for (const [k, v] of Object.entries(item.fields)) {
                if (typeof k !== 'string' || !k.trim() || typeof v !== 'string' || !v.trim()) continue;
                if (hasForbiddenLegacyDelimiters(v)) continue;
                const lower = k.trim().toLowerCase();
                if (lower === 'content') {
                    // "content" is never a legitimate structured field; rescue into top-level chronicle if needed.
                    if (!rescuedContent) rescuedContent = v.trim();
                    continue;
                }
                const canonical = allowedFieldMap.get(lower);
                if (!canonical) continue;
                rawEntries.push({ key: canonical, value: v.trim() });
            }
            try {
                fields = rawEntries.length ? normalizeFieldsInput(rawEntries) : [];
            } catch {
                rejectionReasons.push(`Item ${rawIndex} ("${label}") had malformed fields.`);
                continue;
            }
        }

        let content = typeof item.content === 'string' ? item.content.trim() : '';
        if (!content && rescuedContent) content = rescuedContent;
        if (content.length > 8000 || hasForbiddenLegacyDelimiters(content)) {
            rejectionReasons.push(`Item ${rawIndex} ("${label}") had invalid chronicle content.`);
            continue;
        }

        if (!fields.length && !content) {
            rejectionReasons.push(`Item ${rawIndex} ("${label}") had no identity fields or content.`);
            continue;
        }
        if ((expectedCategory === 'LOC' || expectedCategory === 'FAC') && !fields.length && content) {
            fields = [{ key: 'Overview', value: content }];
            content = '';
        }
        if (fields.length && content === fields[0]?.value && expectedCategory !== 'NPC') {
            content = '';
        }
        content = ensureChronicleTimestamp(content, policy.initialTimestamp);

        const rawKeys = Array.isArray(item.keys) ? item.keys : [];
        const cleanKeys = [...new Set(rawKeys
            .filter(k => typeof k === 'string' && k.trim() && k.length <= 160 && !/[\x00-\x1f]/.test(k))
            .map(k => k.trim()))];
        if (!cleanKeys.some(k => normalizeName(k) === normLabel)) {
            cleanKeys.unshift(label);
        }
        const keys = cleanKeys.slice(0, 6);

        takenNames.add(normLabel);
        indexMap.set(rawIndex, accepted.length);
        accepted.push({
            category: expectedCategory,
            label,
            keys,
            fields,
            content,
            ...(parentId ? { parentId } : {}),
        });
    }

    if (!accepted.length) {
        fail(`Entity generation produced no valid ${expectedCategory} entries. ${rejectionReasons.slice(0, 3).join(' ')}`.trim(),
            errorCode, 422, { rejectionReasons });
    }

    return {
        category: expectedCategory,
        requestedCount,
        entities: accepted,
        missingCount: Math.max(0, requestedCount - accepted.length),
        rejectedCount: rejectionReasons.length,
        rejectionReasons: rejectionReasons.slice(0, 10),
    };
}

export function validateAdventureEntitiesCommitInput(input) {
    const code = 'INVALID_ADVENTURE_COMMIT';
    const allowed = ['chatId', 'expectedChatRevision', 'loadToken', 'scopeId', 'expectedScopeRevision',
        'expectedBookRevisions', 'mutationId', 'entities'];
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !allowed.includes(key))) {
        fail('Only a bounded inspected entity commit intent is accepted.', code);
    }
    if (typeof input.chatId !== 'string' || !input.chatId
        || typeof input.scopeId !== 'string' || !input.scopeId
        || !Number.isSafeInteger(input.expectedScopeRevision) || input.expectedScopeRevision < 0
        || typeof input.mutationId !== 'string' || !input.mutationId.trim() || input.mutationId.length > 200) {
        fail('Captured scope revision and mutationId are required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    if (!Array.isArray(input.entities) || !input.entities.length || input.entities.length > ADVENTURE_ENTITY_BATCH_LIMIT) {
        fail(`Commit between 1 and ${ADVENTURE_ENTITY_BATCH_LIMIT} entities per batch.`, code);
    }
    const expectedBookRevisions = {};
    if (input.expectedBookRevisions !== undefined) {
        if (!input.expectedBookRevisions || typeof input.expectedBookRevisions !== 'object' || Array.isArray(input.expectedBookRevisions)) {
            fail('expectedBookRevisions must be an object map.', code);
        }
        for (const [book, rev] of Object.entries(input.expectedBookRevisions)) {
            if (typeof book !== 'string' || !book.trim() || !Number.isSafeInteger(rev) || rev < 0) {
                fail('Invalid expectedBookRevisions entry.', code);
            }
            expectedBookRevisions[book] = rev;
        }
    }
    const cleanEntities = input.entities.map((entity, index) => {
        if (!entity || typeof entity !== 'object' || Array.isArray(entity)) fail(`Entity ${index} is invalid.`, code);
        const category = String(entity.category || '').toUpperCase();
        if (!ADVENTURE_ENTITY_CATEGORIES.includes(category)) fail(`Entity ${index} has unsupported category.`, code);
        const label = typeof entity.label === 'string' ? entity.label.trim() : '';
        if (!label || label.length > 200 || /[\x00-\x1f]/.test(label)) fail(`Entity ${index} requires a valid label.`, code);
        let fields = [];
        if (entity.fields !== undefined) {
            try { fields = normalizeFieldsInput(entity.fields); } catch { fail(`Entity ${index} has invalid fields.`, code); }
        }
        if (fields.some(f => f.key.toLowerCase() === 'content')) {
            fail(`Entity ${index}: "content" is not a valid structured field.`, code);
        }
        const content = typeof entity.content === 'string' ? entity.content.trim() : '';
        if (content.length > 8000 || hasForbiddenLegacyDelimiters(content)
            || fields.some(f => hasForbiddenLegacyDelimiters(f.value))) {
            fail(`Entity ${index} contains invalid content or legacy delimiters.`, code);
        }
        if (!fields.length && !content) fail(`Entity ${index} requires fields or content.`, code);
        const keys = Array.isArray(entity.keys)
            ? [...new Set(entity.keys.filter(k => typeof k === 'string' && k.trim() && k.length <= 160).map(k => k.trim()))].slice(0, 6)
            : [label];
        if (!keys.length) keys.push(label);
        let parentId;
        if (entity.parentId !== undefined && entity.parentId !== null && entity.parentId !== '') {
            if (category !== 'LOC') fail(`Entity ${index}: parentId is only valid for LOC.`, code);
            const rawParent = String(entity.parentId).trim();
            const batchMatch = rawParent.match(BATCH_PARENT_RE);
            if (batchMatch) {
                if (Number(batchMatch[1]) >= index) fail(`Entity ${index}: batch parent must precede child.`, code);
            } else if (!COMPACT_ID_RE.test(rawParent)) {
                fail(`Entity ${index}: invalid parentId.`, code);
            }
            parentId = rawParent;
        }
        return { category, label, keys, fields, content, ...(parentId ? { parentId } : {}) };
    });
    return {
        chatId: input.chatId,
        scopeId: input.scopeId,
        expectedScopeRevision: input.expectedScopeRevision,
        expectedBookRevisions,
        mutationId: input.mutationId.trim(),
        entities: cleanEntities,
    };
}

export function applyAdventureEntitiesCommit(repository, lore, input, spatialPlan) {
    return lore.withTransaction(repository.database, view => {
        const database = repository.database;
        const config = repository.getStoredComponent('campaign', input.chatId, 'campaign-config');
        const global = repository.getStoredComponent('global', 'current', 'global-config');
        const settings = { ...global.value, ...config.value };
        const liveScopeId = String(config.value.lorebookScopeId || input.chatId);
        if (liveScopeId !== input.scopeId) {
            fail('The campaign lore scope changed.', 'REVISION_CONFLICT', 409);
        }
        const scope = view.getScopeState(input.scopeId);
        if (scope.revision !== input.expectedScopeRevision) {
            fail('Campaign lore scope changed before entities were committed.', 'REVISION_CONFLICT', 409);
        }
        const scopeBooks = view.listScopeBooks(input.scopeId);
        const currentBookRevisions = Object.fromEntries(scopeBooks.map(name => [name, view.getBookRevision(name)]));
        for (const [book, expectedRev] of Object.entries(input.expectedBookRevisions || {})) {
            if ((currentBookRevisions[book] ?? 0) !== expectedRev) {
                fail(`Lorebook "${book}" changed before entities were committed.`, 'REVISION_CONFLICT', 409);
            }
        }
        const catalog = readVisibleScopedCatalog(database, input.scopeId);
        const initialTimestamp = resolveInitialChronicleTimestamp(database, input.chatId);
        const locIds = new Set(catalog.filter(e => e.category === 'LOC').map(e => e.id));
        const operations = [];
        const createdBooks = new Set(scopeBooks);

        for (const [index, entity] of input.entities.entries()) {
            let resolvedParentId;
            if (entity.parentId) {
                const batchMatch = entity.parentId.match(BATCH_PARENT_RE);
                if (batchMatch) {
                    const parentIdx = Number(batchMatch[1]);
                    if (input.entities[parentIdx]?.category !== 'LOC') {
                        fail(`Entity ${index}: parent must be a LOC entry.`, 'INVALID_ADVENTURE_COMMIT', 400);
                    }
                    resolvedParentId = `$created:${parentIdx}`;
                } else {
                    if (!locIds.has(entity.parentId)) {
                        fail(`Parent location ${entity.parentId} is not in this campaign scope.`, 'ENTRY_SCOPE_CONFLICT', 409);
                    }
                    resolvedParentId = entity.parentId;
                }
            }
            const book = resolveCategoryBook(entity.category, settings, catalog, [...createdBooks], database);
            createdBooks.add(book);
            operations.push({
                op: 'create',
                book,
                category: entity.category,
                label: entity.category === 'LOC' && resolvedParentId ? leafLocationName(entity.label) : entity.label,
                keys: entity.keys,
                ...(resolvedParentId ? { parentId: resolvedParentId } : {}),
                ...(entity.fields.length ? { fields: entity.fields } : {}),
                content: ensureChronicleTimestamp(entity.content, initialTimestamp),
            });
        }

        const activateWorld = Boolean(!scope.value.spatial && spatialPlan?.activateWorld);
        if ((scope.value.spatial || activateWorld) && spatialPlan) {
            const book = operations.find(row => row.category === 'LOC').book;
            for (const [index, op] of operations.entries()) {
                if (op.category === 'LOC') Object.assign(op, spatialPlan.locations['$batch:' + index]);
            }
            operations.unshift(...spatialPlan.ancestors.map(row => ({ ...row, book })));
            if (spatialPlan.existingPatches?.length) operations.push(...spatialPlan.existingPatches);
        }
        const nextScopeState = {
            ...scope.value,
            campaignBooks: [...createdBooks],
        };
        const result = view.commitEntries({
            scopeId: input.scopeId,
            chatId: input.chatId,
            mutationId: `adventure-entities:${input.mutationId}`,
            operations,
            expectedScopeRevision: input.expectedScopeRevision,
            expectedBookRevisions: currentBookRevisions,
            scopeState: nextScopeState, geography: spatialPlan?.geography,
            ...(activateWorld ? { activateWorld: true } : {}),
        });
        const nextBookRevisions = Object.fromEntries(view.listScopeBooks(input.scopeId).map(name => [name, view.getBookRevision(name)]));
        const updatedCatalog = readVisibleScopedCatalog(database, input.scopeId);
        const byId = new Map(updatedCatalog.map(row => [row.id, row]));
        const created = (result.created || []).slice(spatialPlan?.ancestors.length || 0).map(item => {
            const row = byId.get(item.id);
            return {
                id: item.id,
                category: row?.category || item.category,
                label: row?.label || item.label,
                path: row?.path || row?.label || item.label,
                book: row?.book || item.book,
            };
        });
        return {
            ok: true,
            chatId: input.chatId,
            scopeId: input.scopeId,
            created,
            affectedIds: result.affectedIds || created.map(c => c.id),
            scopeRevision: result.scopeState.revision,
            bookRevisions: nextBookRevisions,
        };
    });
}

/* -------------------------------------------------------------------------- */
/* Stage 4 — World Integration                                                */
/* -------------------------------------------------------------------------- */

export function validateAdventureIntegrationIntent(intent) {
    const code = 'INVALID_ADVENTURE_INTEGRATION_INTENT';
    const allowed = ['kind', 'genre', 'premise', 'extraInstructions', 'characterTheme', 'generatedEntryIds'];
    if (!intent || typeof intent !== 'object' || Array.isArray(intent) || intent.kind !== 'adventure-integration'
        || Object.keys(intent).some(key => !allowed.includes(key))) {
        fail('An explicit adventure world integration intent is required.', code);
    }
    validateGenre(intent.genre, code);
    validateOptionalText(intent.premise, 8000, 'Premise', code);
    validateOptionalText(intent.extraInstructions, 8000, 'Extra instructions', code);
    validateOptionalText(intent.characterTheme, 1200, 'Character theme', code);
    if (!Array.isArray(intent.generatedEntryIds) || !intent.generatedEntryIds.length || intent.generatedEntryIds.length > 60
        || intent.generatedEntryIds.some(id => typeof id !== 'string' || !COMPACT_ID_RE.test(id))
        || new Set(intent.generatedEntryIds).size !== intent.generatedEntryIds.length) {
        fail('World integration requires 1 to 60 unique generated entry IDs.', code);
    }
}

export function buildAdventureIntegrationPayload(intent, values, _main, { database, chatId, components, inputRevisions }) {
    validateAdventureIntegrationIntent(intent);
    const scopeId = String(components['campaign-config'].value.lorebookScopeId || chatId);
    const scope = database.prepare('SELECT revision FROM scope_state WHERE scope_id = ?').get(scopeId);
    const catalog = readVisibleScopedCatalog(database, scopeId);
    const catalogById = new Map(catalog.map(row => [row.id, row]));
    for (const id of intent.generatedEntryIds) {
        if (!catalogById.has(id)) {
            fail(`Generated entry ${id} is no longer in this campaign scope.`, 'ADVENTURE_SCOPE_CONFLICT', 409);
        }
    }
    inputRevisions.adventureScope = {
        id: scopeId,
        revision: Number(scope?.revision || 0),
        catalogChecksum: hash(catalog.map(e => [e.id, e.revision])),
    };

    const allowedSet = new Set(intent.generatedEntryIds);
    const importedEntries = catalog.filter(row => !allowedSet.has(row.id));
    const generatedEntries = catalog.filter(row => allowedSet.has(row.id));

    const formatFull = entry => {
        const header = `[${entry.id}] (${entry.category}) ${entry.category === 'LOC' ? entry.path : entry.label}`;
        const fieldText = entry.fields.map(f => `${f.key}: ${f.value}`).join('\n');
        const parts = [header, entry.keys.length ? `Keywords: ${entry.keys.join(', ')}` : '', fieldText, entry.content ? `Chronicle: ${entry.content}` : ''].filter(Boolean);
        return parts.join('\n');
    };

    const baseSystem = String(values.adventureWizardIntegrationSystemPrompt || '').trim() || DEFAULT_ADVENTURE_INTEGRATION_SYSTEM_PROMPT;
    const initialTimestamp = resolveInitialChronicleTimestamp(database, chatId);
    const entryCategories = Object.fromEntries(generatedEntries.map(entry => [entry.id, entry.category]));
    const outputContract = `OUTPUT CONTRACT:
Return ONLY one JSON object:
{
  "updates": [
    {
      "id": "LOC:1",
      "fields": { "Overview": "..." },
      "content": "${initialTimestamp} Concise current situation or cross-entry connection note.",
      "keys": ["optional", "updated", "keywords"]
    }
  ]
}
Every update.id MUST come strictly from EDITABLE GENERATED ENTRIES.
Never include any PROTECTED IMPORTED ENTRY ID in "updates".
FIELD ACCESS RULES (strictly enforced):
- For NPC entries: Species, Body, Worn Equipment, Personality, Habits/Behaviors, Strengths, and Flaws are READ-ONLY. Do NOT include them in "fields". Only "Brief Background" is editable in "fields", plus top-level "content" (Campaign History & Dynamic Lore).
- For LOC and FAC entries: only "Overview" is editable in "fields", plus top-level "content".
- NEVER put a "content" key inside "fields". Chronicle notes go ONLY in top-level "content" and MUST start with "${initialTimestamp} ".
You may omit "keys" if unchanged, and omit "fields" if only updating "content". No Markdown fences, no commentary.`;

    const system = `${baseSystem}\n\n${outputContract}`;
    const premise = (intent.premise || '').trim();
    const extra = (intent.extraInstructions || '').trim();
    const user = [
        `## CAMPAIGN FOUNDATION\nGenre: ${GENRES[intent.genre]}\nPremise: ${premise || '(none specified)'}${extra ? `\nUser Instructions: ${extra}` : ''}`,
        buildCharacterThemeSection(intent.characterTheme),
        importedEntries.length
            ? `## PROTECTED IMPORTED ENTRIES (READ-ONLY SOURCE CANON — NEVER MODIFY OR INCLUDE IN updates)\n${importedEntries.map(formatFull).join('\n\n')}`
            : '## PROTECTED IMPORTED ENTRIES\nNone.',
        `## EDITABLE GENERATED ENTRIES (YOU MAY UPDATE THESE IDs ONLY)\n${generatedEntries.map(formatFull).join('\n\n')}`,
    ].filter(Boolean).join('\n\n');

    const jsonSchema = {
        type: 'object',
        properties: {
            updates: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string', enum: intent.generatedEntryIds },
                        fields: { type: 'object', additionalProperties: { type: 'string' } },
                        content: { type: 'string' },
                        keys: { type: 'array', items: { type: 'string' } },
                    },
                    required: ['id'],
                    additionalProperties: false,
                },
            },
        },
        required: ['updates'],
        additionalProperties: false,
    };

    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    const promptAccounting = measurePromptText(`${system}\n${user}`);

    return {
        messages,
        tools: [],
        policy: {
            macroExpansion: 'literal',
            outputCleanup: 'none',
            providerStreaming: true,
            resultContract: 'adventure-integration-v1',
            maxAttempts: 1,
            schemaName: 'adventure_world_integration',
            strictSchema: false,
            jsonSchema,
            allowedIds: [...intent.generatedEntryIds],
            entryCategories,
            initialTimestamp,
            promptTokens: promptAccounting.textTokens,
        },
    };
}

export function parseGeneratedAdventureIntegration(rawContent, policy) {
    const errorCode = 'INVALID_ADVENTURE_INTEGRATION_OUTPUT';
    const parsed = parseJsonObjectFromModel(rawContent, errorCode);
    if (!Array.isArray(parsed.updates)) {
        fail('World integration did not return an updates array.', errorCode, 422);
    }
    const allowed = new Set(policy.allowedIds || []);
    const entryCategories = policy.entryCategories || {};
    const seen = new Set();
    const updates = [];

    for (const [index, item] of parsed.updates.entries()) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            fail(`Integration update ${index} is malformed.`, errorCode, 422);
        }
        const id = String(item.id || '').trim();
        if (!allowed.has(id)) {
            fail(`World integration attempted to modify protected or unknown entry "${id}".`, 'ADVENTURE_PROTECTED_IMPORT_VIOLATION', 422);
        }
        if (seen.has(id)) {
            fail(`Duplicate integration update for entry "${id}".`, errorCode, 422);
        }
        seen.add(id);

        const category = String(entryCategories[id] || id.split(':')[0] || '').toUpperCase();
        const editableMap = editableIntegrationFieldMap(category);

        let rescuedContent = '';
        let fields;
        if (item.fields !== undefined) {
            if (!item.fields || typeof item.fields !== 'object' || Array.isArray(item.fields)) {
                fail(`Integration update for ${id} has invalid fields.`, errorCode, 422);
            }
            const pairs = [];
            for (const [k, v] of Object.entries(item.fields)) {
                if (typeof k !== 'string' || !k.trim() || typeof v !== 'string' || !v.trim()) continue;
                if (hasForbiddenLegacyDelimiters(v)) {
                    fail(`Integration update for ${id} contains forbidden legacy delimiters.`, errorCode, 422);
                }
                const lower = k.trim().toLowerCase();
                if (lower === 'content') {
                    // Never allow "content" as a structured field; rescue into top-level chronicle if absent.
                    if (!rescuedContent) rescuedContent = v.trim();
                    continue;
                }
                // Enforce read-only fields: only allowed editable fields (Brief Background for NPC; Overview for LOC/FAC) pass through.
                const canonical = editableMap.get(lower);
                if (!canonical) continue;
                pairs.push({ key: canonical, value: v.trim() });
            }
            if (pairs.length) {
                try { fields = normalizeFieldsInput(pairs); } catch { fail(`Integration update for ${id} has invalid fields.`, errorCode, 422); }
            }
        }

        let content;
        if (item.content !== undefined) {
            if (typeof item.content !== 'string' || item.content.length > 16_000 || hasForbiddenLegacyDelimiters(item.content)) {
                fail(`Integration update for ${id} has invalid content.`, errorCode, 422);
            }
            content = item.content.trim();
        }
        if (!content && rescuedContent) content = rescuedContent;
        if (content !== undefined) {
            content = ensureChronicleTimestamp(content, policy.initialTimestamp);
        }

        let keys;
        if (item.keys !== undefined) {
            if (!Array.isArray(item.keys)) fail(`Integration update for ${id} has invalid keywords.`, errorCode, 422);
            const clean = [...new Set(item.keys
                .filter(k => typeof k === 'string' && k.trim() && k.length <= 160 && !/[\x00-\x1f]/.test(k))
                .map(k => k.trim()))].slice(0, 6);
            if (clean.length) keys = clean;
        }

        if (fields === undefined && content === undefined && keys === undefined) continue;
        updates.push({
            id,
            ...(fields !== undefined ? { fields } : {}),
            ...(content !== undefined ? { content } : {}),
            ...(keys !== undefined ? { keys } : {}),
        });
    }

    if (!updates.length) {
        fail('World integration returned no usable updates for generated entries.', errorCode, 422);
    }
    return { updates };
}

export function validateAdventureIntegrationCommitInput(input) {
    const code = 'INVALID_ADVENTURE_INTEGRATION_COMMIT';
    const allowed = ['chatId', 'expectedChatRevision', 'loadToken', 'scopeId', 'expectedScopeRevision',
        'expectedBookRevisions', 'allowedEntryIds', 'updates', 'mutationId'];
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !allowed.includes(key))) {
        fail('Only an inspected world integration commit intent is accepted.', code);
    }
    if (typeof input.chatId !== 'string' || !input.chatId
        || typeof input.scopeId !== 'string' || !input.scopeId
        || !Number.isSafeInteger(input.expectedScopeRevision) || input.expectedScopeRevision < 0
        || typeof input.mutationId !== 'string' || !input.mutationId.trim() || input.mutationId.length > 200) {
        fail('Captured scope revision and mutationId are required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    if (!Array.isArray(input.allowedEntryIds) || !input.allowedEntryIds.length || input.allowedEntryIds.length > 60
        || input.allowedEntryIds.some(id => typeof id !== 'string' || !COMPACT_ID_RE.test(id))) {
        fail('A valid allowedEntryIds list is required.', code);
    }
    const allowedSet = new Set(input.allowedEntryIds);
    if (!Array.isArray(input.updates) || !input.updates.length || input.updates.length > 60) {
        fail('At least one generated entry update is required.', code);
    }
    const cleanUpdates = input.updates.map((update, index) => {
        if (!update || typeof update !== 'object' || Array.isArray(update)) fail(`Update ${index} is invalid.`, code);
        const id = String(update.id || '').trim();
        if (!allowedSet.has(id)) {
            fail(`Update targets protected or disallowed entry ${id}.`, 'ADVENTURE_PROTECTED_IMPORT_VIOLATION', 403);
        }
        let fields;
        if (update.fields !== undefined) {
            try { fields = normalizeFieldsInput(update.fields); } catch { fail(`Update ${id} has invalid fields.`, code); }
            if (fields.some(f => f.key.toLowerCase() === 'content')) {
                fail(`Update ${id}: "content" is not a valid structured field.`, code);
            }
            if (fields.some(f => hasForbiddenLegacyDelimiters(f.value))) fail(`Update ${id} has forbidden delimiters.`, code);
        }
        let content;
        if (update.content !== undefined) {
            if (typeof update.content !== 'string' || update.content.length > 16_000 || hasForbiddenLegacyDelimiters(update.content)) {
                fail(`Update ${id} has invalid content.`, code);
            }
            content = update.content.trim();
        }
        let keys;
        if (update.keys !== undefined) {
            if (!Array.isArray(update.keys) || update.keys.length > 6
                || update.keys.some(k => typeof k !== 'string' || !k.trim() || k.length > 160)) {
                fail(`Update ${id} has invalid keywords.`, code);
            }
            keys = [...new Set(update.keys.map(k => k.trim()))];
        }
        if (fields === undefined && content === undefined && keys === undefined) {
            fail(`Update ${id} has no changes.`, code);
        }
        return { id, ...(fields !== undefined ? { fields } : {}), ...(content !== undefined ? { content } : {}), ...(keys !== undefined ? { keys } : {}) };
    });
    return {
        chatId: input.chatId,
        scopeId: input.scopeId,
        expectedScopeRevision: input.expectedScopeRevision,
        expectedBookRevisions: input.expectedBookRevisions || {},
        allowedEntryIds: [...allowedSet],
        updates: cleanUpdates,
        mutationId: input.mutationId.trim(),
    };
}

export function applyAdventureIntegrationCommit(repository, lore, input) {
    return lore.withTransaction(repository.database, view => {
        const database = repository.database;
        const config = repository.getStoredComponent('campaign', input.chatId, 'campaign-config');
        const liveScopeId = String(config.value.lorebookScopeId || input.chatId);
        if (liveScopeId !== input.scopeId) {
            fail('The campaign lore scope changed.', 'REVISION_CONFLICT', 409);
        }
        const scope = view.getScopeState(input.scopeId);
        if (scope.revision !== input.expectedScopeRevision) {
            fail('Campaign lore scope changed before world integration was committed.', 'REVISION_CONFLICT', 409);
        }
        const scopeBooks = view.listScopeBooks(input.scopeId);
        const currentBookRevisions = Object.fromEntries(scopeBooks.map(name => [name, view.getBookRevision(name)]));
        for (const [book, expectedRev] of Object.entries(input.expectedBookRevisions || {})) {
            if ((currentBookRevisions[book] ?? 0) !== expectedRev) {
                fail(`Lorebook "${book}" changed before world integration was committed.`, 'REVISION_CONFLICT', 409);
            }
        }
        const catalog = readVisibleScopedCatalog(database, input.scopeId);
        const initialTimestamp = resolveInitialChronicleTimestamp(database, input.chatId);
        const catalogById = new Map(catalog.map(row => [row.id, row]));
        const operations = [];
        for (const update of input.updates) {
            const row = catalogById.get(update.id);
            if (!row) fail(`Entry ${update.id} is no longer in this campaign scope.`, 'ENTRY_SCOPE_CONFLICT', 409);
            if (database.prepare('SELECT count(*) AS n FROM scope_books WHERE lorebook_id = ?').get(row.bookId).n !== 1) {
                fail(`Shared lorebook entry ${update.id} cannot be rewritten.`, 'ENTRY_BOOK_SHARED', 409);
            }
            if (update.fields !== undefined) {
                const editableMap = editableIntegrationFieldMap(row.category);
                const patch = {};
                for (const field of update.fields) {
                    const canonical = editableMap.get(field.key.toLowerCase());
                    if (!canonical) {
                        fail(`Field "${field.key}" on ${row.category} entry ${update.id} is read-only during world integration.`,
                            'ADVENTURE_READONLY_FIELD_VIOLATION', 400);
                    }
                    patch[canonical] = field.value;
                }
                if (Object.keys(patch).length) {
                    operations.push({ op: 'setFields', id: update.id, patch });
                }
            }
            if (update.content !== undefined) {
                operations.push({ op: 'replace', id: update.id, content: ensureChronicleTimestamp(update.content, initialTimestamp) });
            }
            if (update.keys !== undefined) {
                operations.push({ op: 'patch', id: update.id, keys: update.keys });
            }
        }
        const result = view.commitEntries({
            scopeId: input.scopeId,
            chatId: input.chatId,
            mutationId: `adventure-integration:${input.mutationId}`,
            operations,
            expectedScopeRevision: input.expectedScopeRevision,
            expectedBookRevisions: currentBookRevisions,
        });
        const nextBookRevisions = Object.fromEntries(view.listScopeBooks(input.scopeId).map(name => [name, view.getBookRevision(name)]));
        return {
            ok: true,
            chatId: input.chatId,
            scopeId: input.scopeId,
            updatedIds: input.updates.map(u => u.id),
            scopeRevision: result.scopeState.revision,
            bookRevisions: nextBookRevisions,
        };
    });
}

/* -------------------------------------------------------------------------- */
/* Stage 5 — Initial Scenario Generation                                      */
/* -------------------------------------------------------------------------- */

export function validateAdventureScenarioIntent(intent) {
    const code = 'INVALID_ADVENTURE_SCENARIO_INTENT';
    const allowed = ['kind', 'genre', 'premise', 'startingCircumstances', 'extraInstructions', 'economyAnchor'];
    if (!intent || typeof intent !== 'object' || Array.isArray(intent) || intent.kind !== 'adventure-scenario'
        || Object.keys(intent).some(key => !allowed.includes(key))) {
        fail('An explicit adventure scenario generation intent is required.', code);
    }
    validateGenre(intent.genre, code);
    validateOptionalText(intent.premise, 8000, 'Premise', code);
    validateOptionalText(intent.startingCircumstances, 8000, 'Starting circumstances', code);
    validateOptionalText(intent.extraInstructions, 8000, 'Extra instructions', code);
    validateOptionalText(intent.economyAnchor, 2000, 'Economy anchor', code);
}

export function buildAdventureScenarioPayload(intent, values, _main, { database, chatId, components, inputRevisions }) {
    validateAdventureScenarioIntent(intent);
    const scopeId = String(components['campaign-config'].value.lorebookScopeId || chatId);
    const scope = database.prepare('SELECT revision FROM scope_state WHERE scope_id = ?').get(scopeId);
    const catalog = readVisibleScopedCatalog(database, scopeId);
    inputRevisions.adventureScope = {
        id: scopeId,
        revision: Number(scope?.revision || 0),
        catalogChecksum: hash(catalog.map(e => [e.id, e.revision])),
    };

    const baseSystem = String(values.adventureWizardScenarioSystemPrompt || '').trim() || DEFAULT_ADVENTURE_SCENARIO_SYSTEM_PROMPT;
    const outputContract = `OUTPUT CONTRACT:
Return ONLY one JSON object:
{
  "title": "Short evocative scenario title",
  "scenario": "One or two short paragraphs for the narrator: one starting location, a few observable details, and one immediate, open-ended hook. Include only the people and world details needed to understand that hook. Assume the player is new to the world and leave their character unspecified.",
  "startingLocationId": ${catalog.some(e => e.category === 'LOC') ? '"LOC:1" or null' : 'null'},
  "referenceIds": ${catalog.length ? '["LOC:1", "NPC:2", "FAC:3"]' : '[]'}
}
${catalog.length
        ? 'referenceIds MUST contain ONLY exact compact IDs from the campaign lore catalog below (the small subset relevant to the opening scene, at most 10 IDs). Do NOT invent IDs.'
        : 'Because the campaign lore catalog is empty, startingLocationId MUST be null and referenceIds MUST be an empty array [].'}
No Markdown fences, no commentary, no player character assumptions.`;

    const system = `${baseSystem}\n\n${outputContract}`;
    const premise = (intent.premise || '').trim();
    const circumstances = (intent.startingCircumstances || '').trim();
    const extra = (intent.extraInstructions || '').trim();

    const catalogSection = catalog.length
        ? catalog.map(entry => {
            const label = entry.category === 'LOC' ? entry.path : entry.label;
            const summary = entry.body.replace(/\s+/g, ' ').trim().slice(0, 420);
            return `- [${entry.id}] (${entry.category}) ${label}\n  ${summary}`;
        }).join('\n')
        : '(none — generate from genre, premise, starting circumstances, and instructions alone, and return referenceIds: [])';

    const economyAnchor = String(intent.economyAnchor ?? components?.['campaign-config']?.value?.economyAnchor ?? '').trim();
    const userSections = [
        `## CAMPAIGN FOUNDATION\nGenre: ${GENRES[intent.genre]}\nPremise: ${premise || '(none specified)'}${circumstances ? `\nStarting Circumstances: ${circumstances}` : ''}${extra ? `\nAdditional Instructions: ${extra}` : ''}`,
    ];
    if (economyAnchor) {
        userSections.push(`## ECONOMY ANCHOR\n${economyAnchor}\nKeep any bounties, debts, bribes, fees, or monetary stakes consistent with this economy anchor.`);
    }
    userSections.push(`## AVAILABLE CAMPAIGN LORE CATALOG\n${catalogSection}`);
    const user = userSections.join('\n\n');

    const jsonSchema = {
        type: 'object',
        properties: {
            title: { type: 'string' },
            scenario: { type: 'string' },
            startingLocationId: { type: ['string', 'null'] },
            referenceIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'scenario', 'referenceIds'],
        additionalProperties: false,
    };

    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    const promptAccounting = measurePromptText(`${system}\n${user}`);

    return {
        messages,
        tools: [],
        policy: {
            macroExpansion: 'literal',
            outputCleanup: 'none',
            providerStreaming: true,
            resultContract: 'adventure-scenario-v1',
            maxAttempts: 1,
            schemaName: 'adventure_initial_scenario',
            strictSchema: false,
            jsonSchema,
            catalogEntries: catalog.map(row => ({
                id: row.id,
                label: row.label,
                path: row.path,
                category: row.category,
            })),
            promptTokens: promptAccounting.textTokens,
        },
    };
}

export function parseGeneratedAdventureScenario(rawContent, policy) {
    const errorCode = 'INVALID_ADVENTURE_SCENARIO_OUTPUT';
    const parsed = parseJsonObjectFromModel(rawContent, errorCode);
    const scenario = typeof parsed.scenario === 'string' ? parsed.scenario.trim() : '';
    if (!scenario || scenario.length > 16_000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(scenario)) {
        fail('Scenario generation returned empty or invalid scenario prose.', errorCode, 422);
    }
    const title = typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim().slice(0, 160) : 'Opening Scenario';
    const catalogEntries = Array.isArray(policy.catalogEntries) ? policy.catalogEntries : [];
    const byId = new Map(catalogEntries.map(row => [row.id, row]));

    let startingLocationId = null;
    if (catalogEntries.length && typeof parsed.startingLocationId === 'string') {
        const candidate = parsed.startingLocationId.trim();
        if (byId.get(candidate)?.category === 'LOC') {
            startingLocationId = candidate;
        }
    }

    const rawRefs = Array.isArray(parsed.referenceIds) ? parsed.referenceIds : [];
    const validIds = [];
    const seen = new Set();
    if (catalogEntries.length) {
        if (startingLocationId && !seen.has(startingLocationId)) {
            seen.add(startingLocationId);
            validIds.push(startingLocationId);
        }
        for (const rawId of rawRefs) {
            if (typeof rawId !== 'string') continue;
            const id = rawId.trim();
            if (!byId.has(id) || seen.has(id)) continue;
            seen.add(id);
            validIds.push(id);
            if (validIds.length >= 12) break;
        }
    }

    const references = validIds.map(id => byId.get(id));
    return {
        title,
        scenario,
        startingLocationId,
        referenceIds: validIds,
        references,
    };
}

/* -------------------------------------------------------------------------- */
/* Stage 5 — Economy Anchor Generation                                        */
/* -------------------------------------------------------------------------- */

export function validateAdventureEconomyIntent(intent) {
    const code = 'INVALID_ADVENTURE_ECONOMY_INTENT';
    const allowed = ['kind', 'genre', 'premise', 'extraInstructions', 'characterTheme', 'existingInventory'];
    if (!intent || typeof intent !== 'object' || Array.isArray(intent) || intent.kind !== 'adventure-economy'
        || Object.keys(intent).some(key => !allowed.includes(key))) {
        fail('An explicit adventure economy generation intent is required.', code);
    }
    if (intent.genre !== '' && intent.genre !== undefined) {
        validateGenre(intent.genre, code);
    }
    validateOptionalText(intent.premise, 8000, 'Premise', code);
    validateOptionalText(intent.extraInstructions, 8000, 'Extra instructions', code);
    validateOptionalText(intent.characterTheme, 1200, 'Character theme', code);
    validateOptionalText(intent.existingInventory, 4000, 'Existing inventory', code);
}

export function buildAdventureEconomyPayload(intent, _values, _main, { database, chatId, components, inputRevisions }) {
    validateAdventureEconomyIntent(intent);
    const scopeId = String(components['campaign-config'].value.lorebookScopeId || chatId);
    const scope = database.prepare('SELECT revision FROM scope_state WHERE scope_id = ?').get(scopeId);
    const catalog = readVisibleScopedCatalog(database, scopeId);
    const locFacEntries = catalog.filter(entry => entry.category === 'LOC' || entry.category === 'FAC');
    inputRevisions.adventureScope = {
        id: scopeId,
        revision: Number(scope?.revision || 0),
        catalogChecksum: hash(locFacEntries.map(e => [e.id, e.revision])),
    };

    const baseSystem = String(components['global-config']?.value?.adventureWizardEconomySystemPrompt || '').trim()
        || DEFAULT_ADVENTURE_ECONOMY_SYSTEM_PROMPT;
    const outputContract = `OUTPUT CONTRACT:
Return ONLY one JSON object of the shape:
{
  "tiers": [
    {
      "slot": "high",
      "name": "Silver Mark",
      "unit": "SM",
      "aliases": ["Silver Marks", "Mark", "Marks"],
      "emoji": "💰",
      "value": 10,
      "prefix": false,
      "tone": "silver"
    },
    {
      "slot": "low",
      "name": "Shard",
      "unit": "Shards",
      "aliases": ["Shard"],
      "emoji": "🪙",
      "value": 1,
      "prefix": false,
      "tone": "copper"
    }
  ],
  "usdPeg": "1 SM ≈ $10 USD, 1 Shard ≈ $1 USD",
  "benchmarks": "(1) Basic meal: ...; (2) Day's unskilled labor: ...; (3) Standard working gear: ...; (4) Major asset: ...",
  "tradeRule": "Scale all prices, bribes, rent, and payouts proportionally to these benchmarks. Merchants buy used goods at 30–50%; illegal or scarce goods cost 2–3×."
}
Rules:
- Include 1 to 3 unique currency tiers using slot values from "high", "mid", "low".
- The lowest-value tier MUST have "value": 1. Upper tiers must be positive integers expressed in the lowest tier's unit.
- Include useful aliases (singular/plural names, abbreviations) so inventory text matches reliably.
- Use one fitting emoji per tier and one tone from "gold", "silver", "copper", "green", "violet", "crimson", "steel".
- Set "prefix": true only for symbol-before-number units like "$", "€", or "£".
- No Markdown fences, no commentary, no extra keys.`;
    const system = `${baseSystem}\n\n${outputContract}`;
    const premise = (intent.premise || '').trim();
    const extra = (intent.extraInstructions || '').trim();

    const manifestSection = locFacEntries.length
        ? locFacEntries.slice(0, 24).map(entry => {
            const label = entry.category === 'LOC' ? entry.path : entry.label;
            const summary = entry.body.replace(/\s+/g, ' ').trim().slice(0, 160);
            return `- (${entry.category}) ${label}${summary ? `: ${summary}` : ''}`;
        }).join('\n')
        : '(none — derive from genre and premise alone)';

    const existingInventory = String(intent.existingInventory || '').trim().slice(0, 4000);
    const inventorySection = existingInventory
        ? `## EXISTING INVENTORY\nAlign the currency tiers, units, emojis, and price benchmarks with the items and funds already carried here:\n${existingInventory}`
        : '';

    const genreLabel = GENRES[intent.genre] || 'Unspecified (derive from premise, background, and world lore)';
    const user = [
        `## SETTING CONTEXT\nGenre: ${genreLabel}\nPremise: ${premise || '(none specified)'}${extra ? `\nWorld Notes: ${extra.slice(0, 1200)}` : ''}`,
        buildCharacterThemeSection(intent.characterTheme),
        inventorySection,
        `## WORLD LOCATIONS & FACTIONS\n${manifestSection}`,
    ].filter(Boolean).join('\n\n');

    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    const promptAccounting = measurePromptText(`${system}\n${user}`);

    return {
        messages,
        tools: [],
        policy: {
            macroExpansion: 'literal',
            outputCleanup: 'none',
            providerStreaming: true,
            resultContract: 'adventure-economy-v1',
            maxAttempts: 1,
            temperature: 0.3,
            schemaName: 'adventure_economy_anchor',
            strictSchema: false,
            jsonSchema: ECONOMY_JSON_SCHEMA,
            promptTokens: promptAccounting.textTokens,
        },
    };
}

export function parseGeneratedAdventureEconomy(rawContent) {
    const errorCode = 'INVALID_ADVENTURE_ECONOMY_OUTPUT';
    const parsed = parseJsonObjectFromModel(rawContent, errorCode);
    const schema = normalizeEconomySchema(parsed);
    if (!schema || !schema.tiers.length || !schema.benchmarks || !schema.tradeRule) {
        fail('Economy anchor generation returned an incomplete schema (requires at least 1 currency tier, benchmarks, and tradeRule).', errorCode, 422);
    }
    const economyAnchor = formatEconomyAnchorText(schema);
    if (!economyAnchor || economyAnchor.length > MAX_ECONOMY_ANCHOR_CHARS) {
        fail('Economy anchor generation returned empty or oversized text.', errorCode, 422);
    }
    return {
        economySchema: schema,
        economyAnchor,
    };
}
