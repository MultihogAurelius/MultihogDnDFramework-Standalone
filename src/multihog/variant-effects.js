/**
 * Derived state owned by one message variant.
 *
 * Post-turn writes record the before/after of each affected component field,
 * lore-scope field, and lore entry. A later variant inherits that picture, and
 * the first time a field changes, every earlier variant of the message is
 * stamped with the value it still represented. Selecting a variant checks the
 * live rows against the outgoing picture, then writes the incoming picture.
 */

import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { isWorldMapsEnabledForScope, locationRows, validateWorld } from '../lorebooks/spatial-world.js';
import { pruneVariantEffectData } from './effect-retention.js';
import { renameBookList, renameEntryBookReferences } from '../lorebooks/book-references.js';
import { readEntrySnapshot, restoreEntrySnapshot } from '../lorebooks/entry-snapshot.js';
import { splitEmbeddedCore } from '../lorebooks/entity-fields.js';
import { orderSnapshotsForRestore } from '../lorebooks/location-tree.js';
import { splitEmbeddedMap, writeStoredMap } from '../lorebooks/map-store.js';
import { normalizeDungeonMapDocument } from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { MANUAL_RELATIONSHIP_LOG_LIMIT } from './npc-relationships.js';

import { LORE_SCOPE_STATE_KEYS } from '../../public/scripts/multihog/schema-registry.js';
import { ChatStateError } from '../chat-state/errors.js';

function checksum(text) {
    return crypto.createHash('sha256').update(text).digest('hex');
}

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

function same(left, right) {
    return canonical(left) === canonical(right);
}

function emptyEffect() {
    return { version: 1, components: {}, lore: null };
}

function textOf(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    return Buffer.from(value).toString('utf8');
}

function leaf(value, path) {
    const parts = String(path || '').split('.').filter(Boolean);
    let cursor = value;
    for (const part of parts) {
        if (!cursor || typeof cursor !== 'object' || !Object.hasOwn(cursor, part)) return { present: false };
        cursor = cursor[part];
    }
    return { present: true, value: clone(cursor) };
}

function sameLeaf(left, right) {
    return Boolean(left?.present) === Boolean(right?.present) && same(left?.value, right?.value);
}

function assignPath(target, path, fieldLeaf) {
    const parts = String(path || '').split('.').filter(Boolean);
    if (!parts.length) return;
    let cursor = target;
    for (const part of parts.slice(0, -1)) {
        if (!cursor[part] || typeof cursor[part] !== 'object' || Array.isArray(cursor[part])) cursor[part] = {};
        cursor = cursor[part];
    }
    if (!fieldLeaf?.present) delete cursor[parts.at(-1)];
    else cursor[parts.at(-1)] = clone(fieldLeaf.value);
}

function readEffectRow(database, variantId) {
    return database.prepare(`SELECT e.variant_id, e.chat_id, e.effect_json, e.checksum, e.selected, e.raw_bytes,
        e.invalidated_at, b.compressed_json FROM multihog_variant_effect_sets e LEFT JOIN multihog_variant_effect_blobs b
        ON b.checksum = e.checksum WHERE e.variant_id = ?`).get(variantId) || null;
}

export function effectHasContent(effect) {
    if (!effect || typeof effect !== 'object') return false;
    if (effect.progression) return true;
    if (Object.values(effect.components || {}).some(component => Object.keys(component?.fields || {}).length > 0)) return true;
    if (Object.keys(effect.lore?.scopeFields || {}).length > 0) return true;
    if (Object.keys(effect.lore?.entries || {}).length > 0) return true;
    return false;
}

export function isEffectEligiblePayload(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (payload.is_user) return false;
    if (payload.extra?.is_tool_intermediary) return false;
    if (payload.is_system && !payload.extra?.multihogLevelUp) return false;
    return true;
}

export function isEffectEligibleSelectedVariant(database, variantId, chatId) {
    const row = database.prepare(`SELECT m.payload_json FROM multihog_message_variants v
        JOIN multihog_variant_selection s ON s.message_id = v.message_id AND s.variant_id = v.id
        JOIN chat_messages m ON m.message_id = v.message_id
        WHERE v.id = ? AND v.chat_id = ?`).get(variantId, chatId);
    if (!row) return false;
    let payload = null;
    try { payload = JSON.parse(row.payload_json); } catch { return false; }
    return isEffectEligiblePayload(payload);
}

export function isSelectedVariantForChat(database, variantId, chatId) {
    return Boolean(database.prepare(`SELECT 1 FROM multihog_message_variants v
        JOIN multihog_variant_selection s ON s.message_id = v.message_id AND s.variant_id = v.id
        WHERE v.id = ? AND v.chat_id = ?`).get(variantId, chatId));
}

function assertSelectedVariant(database, variantId, chatId) {
    if (!isSelectedVariantForChat(database, variantId, chatId)) {
        throw new ChatStateError('The owning swipe is no longer selected for this chat.',
            'VARIANT_TARGET_CONFLICT', 409, { variantId, chatId });
    }
    if (!isEffectEligibleSelectedVariant(database, variantId, chatId)) {
        throw new ChatStateError('This message type cannot own derived campaign state.',
            'VARIANT_TARGET_CONFLICT', 409, { variantId, chatId });
    }
}

function parseEffect(row) {
    if (!row) return null;
    let text;
    try {
        text = row.effect_json?.length ? textOf(row.effect_json)
            : zlib.gunzipSync(row.compressed_json, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8');
    } catch {
        throw new ChatStateError('The stored derived-state record cannot be decoded.', 'VARIANT_EFFECT_CHECKSUM', 409, { variantId: row.variant_id });
    }
    if (Buffer.byteLength(text) !== Number(row.raw_bytes)) {
        throw new ChatStateError('The stored derived-state record has an invalid length.', 'VARIANT_EFFECT_CHECKSUM', 409, { variantId: row.variant_id });
    }
    if (checksum(text) !== row.checksum) {
        throw new ChatStateError('The stored derived-state record failed its checksum.', 'VARIANT_EFFECT_CHECKSUM', 409, {
            variantId: row.variant_id,
        });
    }
    const effect = JSON.parse(text);
    effect.components ||= {};
    return effect;
}

export function readVariantEffect(database, variantId) { return parseEffect(readEffectRow(database, variantId)); }

/** Book labels are mutable references inside bounded effect caches, not variant identities. */
export function renameVariantBookReferences(database, oldName, newName, now) {
    for (const row of database.prepare('SELECT variant_id, chat_id, invalidated_at FROM multihog_variant_effect_sets').all()) {
        const effect = readVariantEffect(database, row.variant_id);
        if (!effect?.lore) continue;
        let changed = false;
        for (const field of Object.values(effect.lore.entries || {})) {
            changed = renameEntryBookReferences(field, oldName, newName) || changed;
        }
        for (const leaf of Object.values(effect.lore.scopeFields?.campaignBooks || {})) {
            const next = renameBookList(leaf.value, oldName, newName);
            if (next === leaf.value) continue;
            leaf.value = next;
            changed = true;
        }
        if (!changed) continue;
        writeEffect(database, { variantId: row.variant_id, chatId: row.chat_id, effect, now });
        database.prepare('UPDATE multihog_variant_effect_sets SET invalidated_at = ? WHERE variant_id = ?')
            .run(row.invalidated_at, row.variant_id);
    }
    pruneVariantEffectData(database);
}

/** Branch snapshots already passed source checksum validation and identity remapping. */
export function writeBranchVariantEffect(database, { chatId, variantId, effect, now }) {
    if (!database.isTransaction) throw new TypeError('Branch effects require an owning transaction.');
    if (!database.prepare('SELECT 1 FROM multihog_message_variants WHERE id = ? AND chat_id = ?').get(variantId, chatId)) {
        throw new ChatStateError('The cloned variant belongs to another campaign.', 'BRANCH_VARIANT_MISSING', 409);
    }
    writeEffect(database, { chatId, variantId, effect, now });
}

function writeEffect(database, { variantId, chatId, effect, now }) {
    const text = JSON.stringify(effect);
    if (Buffer.byteLength(text) > 64 * 1024 * 1024) throw new ChatStateError('The derived-state record exceeds its safety limit.', 'VARIANT_EFFECT_TOO_LARGE', 413);
    const hash = checksum(text);
    const prior = database.prepare('SELECT checksum FROM multihog_variant_effect_sets WHERE variant_id = ?').get(variantId)?.checksum;
    database.prepare(`INSERT INTO multihog_variant_effect_blobs(checksum, compressed_json, raw_bytes)
        VALUES (?, ?, ?) ON CONFLICT(checksum) DO NOTHING`).run(hash, zlib.gzipSync(text), Buffer.byteLength(text));
    const selected = database.prepare('SELECT 1 AS ok FROM multihog_variant_selection WHERE variant_id = ?').get(variantId) ? 1 : 0;
    database.prepare(`INSERT INTO multihog_variant_effect_sets(
        variant_id, chat_id, effect_json, checksum, raw_bytes, selected, invalidated_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
    ON CONFLICT(variant_id) DO UPDATE SET effect_json = excluded.effect_json, checksum = excluded.checksum,
        raw_bytes = excluded.raw_bytes, selected = excluded.selected, invalidated_at = NULL, updated_at = excluded.updated_at`)
        .run(variantId, chatId, Buffer.alloc(0), hash, Buffer.byteLength(text), selected, now, now);
    if (prior && prior !== hash) database.prepare(`DELETE FROM multihog_variant_effect_blobs WHERE checksum = ?
        AND NOT EXISTS (SELECT 1 FROM multihog_variant_effect_sets WHERE checksum = ?)`).run(prior, prior);
    if (effectHasContent(effect)) {
        database.prepare('UPDATE multihog_message_variants SET has_effects = 1 WHERE id = ?').run(variantId);
    }
}

export function recordProgression(database, { variantId, chatId, progression, now }) {
    assertSelectedVariant(database, variantId, chatId);
    const effect = ensureEffect(database, variantId, chatId, now);
    effect.progression = progression;
    writeEffect(database, { variantId, chatId, effect, now });
}

function siblingVariantIds(database, variantId) {
    return database.prepare(`SELECT id FROM multihog_message_variants
        WHERE message_id = (SELECT message_id FROM multihog_message_variants WHERE id = ?) AND id <> ?`)
        .all(variantId, variantId).map(row => row.id);
}

function ensureEffect(database, variantId, chatId, now) {
    const row = readEffectRow(database, variantId);
    if (row) return parseEffect(row);
    const effect = emptyEffect();
    writeEffect(database, { variantId, chatId, effect, now });
    return effect;
}

const isSafeKey = key => typeof key === 'string' && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';

function stampField(effect, bucket, key, beforeLeaf) {
    if (!isSafeKey(key)) return false;
    const fields = bucket.fields || (bucket.fields = {});
    if (Object.hasOwn(fields, key) && fields[key]) return false;
    fields[key] = { before: clone(beforeLeaf), after: clone(beforeLeaf) };
    return true;
}

function rememberField(effect, component, path, beforeLeaf, afterLeaf) {
    if (!isSafeKey(component) || !isSafeKey(path)) return false;
    const bucket = Object.hasOwn(effect.components, component)
        ? effect.components[component]
        : (effect.components[component] = { fields: {} });
    const existing = Object.hasOwn(bucket.fields, path) ? bucket.fields[path] : undefined;
    if (!existing) {
        bucket.fields[path] = { before: clone(beforeLeaf), after: clone(afterLeaf) };
        return true;
    }
    existing.after = clone(afterLeaf);
    return false;
}

function rememberLore(effect, scopeId) {
    if (!effect.lore) effect.lore = { scopeId, scopeFields: {}, entries: {} };
    return effect.lore;
}

/**
 * Copy the currently selected variant's derived picture onto a new variant,
 * so a swipe starts from the world the previous swipe left behind.
 */
export function inheritVariantEffect(database, { fromVariantId, toVariantId, chatId, now = Date.now() }) {
    if (!fromVariantId || !toVariantId || fromVariantId === toVariantId) return;
    const targetRow = readEffectRow(database, toVariantId);
    if (targetRow && targetRow.invalidated_at == null && Number(targetRow.raw_bytes) > 0) {
        database.prepare('UPDATE multihog_variant_effect_sets SET selected = CASE WHEN variant_id = ? THEN 1 ELSE 0 END, updated_at = ? WHERE variant_id IN (?, ?)')
            .run(toVariantId, now, fromVariantId, toVariantId);
        return;
    }
    const sourceRow = readEffectRow(database, fromVariantId);
    const source = sourceRow && sourceRow.invalidated_at == null && Number(sourceRow.raw_bytes) > 0
        ? parseEffect(sourceRow) : null;
    if (!source) {
        writeEffect(database, { variantId: fromVariantId, chatId, effect: emptyEffect(), now });
        writeEffect(database, { variantId: toVariantId, chatId, effect: emptyEffect(), now });
    } else {
        const inherited = clone(source);
        // Every swipe of one message shares its original pre-turn baseline.
        // Only the after-picture is inherited for fields the new swipe leaves
        // untouched. Replacing before with the preceding swipe's after would
        // make historical rewind/rebuild apply the same turn twice.
        writeEffect(database, { variantId: toVariantId, chatId, effect: inherited, now });
    }
    database.prepare('UPDATE multihog_variant_effect_sets SET selected = CASE WHEN variant_id = ? THEN 1 ELSE 0 END, updated_at = ? WHERE variant_id IN (?, ?)')
        .run(toVariantId, now, fromVariantId, toVariantId);
    pruneVariantEffectData(database);
}

function stampSiblings(database, { variantId, chatId, now, applyStamp }) {
    for (const siblingId of siblingVariantIds(database, variantId)) {
        if (database.prepare('SELECT invalidated_at FROM multihog_variant_effect_sets WHERE variant_id = ?')
            .get(siblingId)?.invalidated_at != null) continue;
        const effect = ensureEffect(database, siblingId, chatId, now);
        if (!applyStamp(effect)) continue;
        writeEffect(database, { variantId: siblingId, chatId, effect, now });
    }
}

/** The caller has already restored the outgoing timeline inside its transaction. */
export function resetVariantEffectForRebuild(database, { variantId, chatId, now }) {
    writeEffect(database, { variantId, chatId, now, effect: emptyEffect() });
    database.prepare('UPDATE multihog_message_variants SET has_effects = 0 WHERE id = ?').run(variantId);
}

export function variantEffectNeedsRebuild(database, variantId) {
    const row = database.prepare('SELECT invalidated_at FROM multihog_variant_effect_sets WHERE variant_id = ?').get(variantId);
    return !row || row.invalidated_at != null;
}

/** Record component fields a post-turn write changed for the variant that owns the run. */
export function recordComponentEffect(database, { variantId, chatId, component, before, after, paths, now = Date.now() }) {
    if (!variantId || !chatId || !component) return;
    assertSelectedVariant(database, variantId, chatId);
    const effect = parseEffect(readEffectRow(database, variantId)) || emptyEffect();
    const fresh = [];
    let dirty = false;
    for (const path of paths || []) {
        const beforeLeaf = leaf(before, path);
        const afterLeaf = leaf(after, path);
        if (sameLeaf(beforeLeaf, afterLeaf)) continue;
        dirty = true;
        if (rememberField(effect, component, path, beforeLeaf, afterLeaf)) fresh.push({ path, beforeLeaf });
    }
    if (!dirty) return;
    writeEffect(database, { variantId, chatId, effect, now });
    stampSiblings(database, {
        variantId, chatId, now, applyStamp: sibling => {
            let changed = false;
            for (const field of fresh) {
                changed = stampField(sibling, sibling.components[component] || (sibling.components[component] = { fields: {} }), field.path, field.beforeLeaf) || changed;
            }
            return changed;
        },
    });
    pruneVariantEffectData(database);
}

function entryIdentity(snapshot) {
    if (!snapshot) return null;
    return {
        publicId: snapshot.publicId,
        book: snapshot.book,
        category: snapshot.category,
        role: snapshot.role || 'lore',
        label: snapshot.label,
        parentPublicId: snapshot.parentPublicId ?? null,
        content: snapshot.content,
        keywords: (snapshot.keywords || []).map(keyword => [keyword.kind, keyword.ordinal, keyword.value]),
        fields: snapshot.fields || [],
        map: snapshot.map ?? null,
    };
}

/** Older effects stored the map and entity fields in the entry body. */
function upgradeEffectEntry(snapshot) {
    if (!snapshot) return snapshot;
    let updated = snapshot;
    if (!Object.hasOwn(snapshot, 'map') && snapshot.category === 'LOC') {
        const { content, extra, map } = splitEmbeddedMap(snapshot.content, snapshot.label, JSON.parse(snapshot.extraJson || '{}'));
        if (map) {
            updated = { ...updated, content, extraJson: JSON.stringify(extra),
                map: { ...map, hostEntryId: null, hostEntryPublicId: null, hostAreaId: null } };
        }
    }
    if (!Object.hasOwn(snapshot, 'fields')) {
        const { hasCore, content, fields } = splitEmbeddedCore(updated.content);
        if (hasCore) updated = { ...updated, content, fields };
    }
    return updated;
}

/** Record lore scope fields and entry snapshots changed for the owning variant. */
export function recordLoreEffect(database, {
    variantId, chatId, scopeId, scopeBefore = {}, scopeAfter = {}, entriesBefore = {}, entriesAfter = {}, now = Date.now(),
}) {
    if (!variantId || !chatId || !scopeId) return;
    assertSelectedVariant(database, variantId, chatId);
    const effect = parseEffect(readEffectRow(database, variantId)) || emptyEffect();
    const lore = rememberLore(effect, scopeId);
    const freshScope = [];
    const freshEntries = [];
    let dirty = false;
    for (const key of [...LORE_SCOPE_STATE_KEYS, 'spatial']) {
        const beforeLeaf = Object.hasOwn(scopeBefore || {}, key)
            ? { present: true, value: clone(scopeBefore[key]) }
            : { present: false };
        const afterLeaf = Object.hasOwn(scopeAfter || {}, key)
            ? { present: true, value: clone(scopeAfter[key]) }
            : { present: false };
        if (sameLeaf(beforeLeaf, afterLeaf)) continue;
        dirty = true;
        if (!lore.scopeFields[key]) {
            lore.scopeFields[key] = { before: beforeLeaf, after: afterLeaf };
            freshScope.push({ key, beforeLeaf });
        } else lore.scopeFields[key].after = afterLeaf;
    }
    const ids = new Set([...Object.keys(entriesBefore || {}), ...Object.keys(entriesAfter || {})]);
    for (const id of ids) {
        const beforeSnapshot = entriesBefore?.[id] ?? null;
        const afterSnapshot = entriesAfter?.[id] ?? null;
        if (same(entryIdentity(beforeSnapshot), entryIdentity(afterSnapshot))) continue;
        dirty = true;
        if (!lore.entries[id]) {
            lore.entries[id] = { before: clone(beforeSnapshot), after: clone(afterSnapshot) };
            freshEntries.push({ id, before: beforeSnapshot });
        } else lore.entries[id].after = clone(afterSnapshot);
    }
    if (!dirty) return;
    writeEffect(database, { variantId, chatId, effect, now });
    stampSiblings(database, {
        variantId, chatId, now, applyStamp: sibling => {
            const siblingLore = rememberLore(sibling, scopeId);
            let changed = false;
            for (const field of freshScope) {
                if (siblingLore.scopeFields[field.key]) continue;
                siblingLore.scopeFields[field.key] = { before: clone(field.beforeLeaf), after: clone(field.beforeLeaf) };
                changed = true;
            }
            for (const field of freshEntries) {
                if (siblingLore.entries[field.id]) continue;
                siblingLore.entries[field.id] = { before: clone(field.before), after: clone(field.before) };
                changed = true;
            }
            return changed;
        },
    });
    pruneVariantEffectData(database);
}

function readComponent(database, chatId, component) {
    const row = database.prepare(`SELECT revision, payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = ?`).get(chatId, component);
    return { revision: Number(row?.revision || 0), value: row ? JSON.parse(row.payload) : {} };
}

function readScope(database, scopeId) {
    const row = database.prepare('SELECT state_json AS stateJson, revision FROM scope_state WHERE scope_id = ?').get(scopeId);
    return { revision: Number(row?.revision || 0), value: row ? JSON.parse(row.stateJson) : {} };
}

function assertLeaf(actual, expected, details) {
    const actualLeaf = actual;
    if (!sameLeaf(actualLeaf, expected)) {
        throw new ChatStateError('Derived state no longer matches the selected swipe. Reload before switching.',
            'VARIANT_EFFECT_CONFLICT', 409, details);
    }
}

function componentNames(effect) {
    return Object.keys(effect?.components || {});
}

function targetFor(outgoingField, incomingField) {
    if (incomingField) return incomingField.after;
    return outgoingField.before;
}

/** Restore turn effects while retaining later, explicitly logged absolute relationship edits. */
function rewindManualRelationships(current, fields) {
    const valuesPath = 'npcRelationshipValues';
    const logsPath = 'npcRelationshipLog';
    const values = fields[valuesPath];
    const logs = fields[logsPath];
    if (!values || !logs || Object.keys(fields).some(path => path.startsWith(`${valuesPath}.`) || path.startsWith(`${logsPath}.`))) return null;

    const actualValues = leaf(current, valuesPath);
    const actualLogs = leaf(current, logsPath);
    if (sameLeaf(actualValues, values.after) && sameLeaf(actualLogs, logs.after)) return null;
    const records = [actualValues, actualLogs, values.before, values.after, logs.before, logs.after];
    if (!records.every(item => !item.present || (item.value && typeof item.value === 'object' && !Array.isArray(item.value)))) return null;

    const actual = actualValues.value || {};
    const liveLogs = actualLogs.value || {};
    const recorded = values.after.value || {};
    const recordedLogs = logs.after.value || {};
    const next = new Map(Object.entries(values.before.value || {}));
    const nextLogs = new Map(Object.entries(logs.before.value || {}));
    const ids = new Set([actual, liveLogs, recorded, recordedLogs].flatMap(Object.keys));
    for (const id of ids) {
        const sameRecord = (record, present, value) => Object.hasOwn(record, id) === present && same(record[id], value);
        if (sameRecord(actual, Object.hasOwn(recorded, id), recorded[id])
            && sameRecord(liveLogs, Object.hasOwn(recordedLogs, id), recordedLogs[id])) continue;
        if (sameRecord(actual, next.has(id), next.get(id)) && sameRecord(liveLogs, nextLogs.has(id), nextLogs.get(id))) continue;
        const live = liveLogs[id];
        const after = recordedLogs[id] ?? [];
        const before = nextLogs.get(id) ?? [];
        if (!Array.isArray(live) || !Array.isArray(after) || !Array.isArray(before)) return null;
        const count = after.length ? live.findIndex(item => same(item, after[0])) : live.length;
        if (count <= 0 || !same(live, [...live.slice(0, count), ...after].slice(0, MANUAL_RELATIONSHIP_LOG_LIMIT))) return null;
        const manual = live.slice(0, count);
        if (manual.some(item => item?.source !== 'manual' || !['friendship', 'affection'].includes(item.field)
            || !Number.isSafeInteger(item.newValue))) return null;
        const overrides = Object.fromEntries([...manual].reverse().map(item => [item.field, item.newValue]));
        if (!same(actual[id], { ...recorded[id], ...overrides })) return null;
        next.set(id, { ...next.get(id), ...overrides });
        nextLogs.set(id, [...manual, ...before].slice(0, MANUAL_RELATIONSHIP_LOG_LIMIT));
    }
    return {
        [valuesPath]: values.before.present || next.size ? { present: true, value: Object.fromEntries(next) } : { present: false },
        [logsPath]: logs.before.present || nextLogs.size ? { present: true, value: Object.fromEntries(nextLogs) } : { present: false },
    };
}

const ACTIVATION_FIELDS = new Set(['activeRouterKeys', 'activeWorldKeys', 'keywordActivatedKeys']);

const SITE_MAP_FIELDS = {
    scheduler: new Set([
        'mapEvolutionLastFiredBySite',
        'mapEvolutionNextDueBySite',
        'mapEvolutionIntervalHoursBySite',
        'worldProgressionLocationLastAdvanced',
    ]),
    map: new Set([
        'mapEvolutionBacklogBySite',
        'mapEvolutionThreadsBySite',
        'mapEvolutionWorldReportApplications',
        'mapCreationFailuresBySite',
    ]),
};

const EMPTY_DEFAULT_MATCHERS = {
    tracker: {
        quests: value => Array.isArray(value) && value.length === 0,
    },
    scheduler: {
        mapEvolutionLastSiteId: value => value === '',
        worldProgressionLastFiredPeriodLabel: value => value === '',
        worldProgressionLastFiredAtMinutes: value => value === -1,
    },
    map: {
        mapEvolutionSelectedSiteIds: value => Array.isArray(value) && value.length === 0,
        mapUpdaterLastSiteRoot: value => value === '',
        mapUpdaterPendingExitRoot: value => value === '',
        worldProgressionSkeletonAtmosphereSummary: value => value === '',
    },
};

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function entryLeaf(record, key) {
    return Object.hasOwn(record, key) ? { present: true, value: record[key] } : { present: false };
}

/** Rewind a per-site dictionary key-by-key, tolerating absent-vs-empty and independent edits to other keys. */
function rewindSiteMapField(actual, after, target) {
    if (![actual, after, target].every(item => !item?.present || isPlainObject(item.value))) return null;
    const live = actual?.present ? actual.value : {};
    const recorded = after?.present ? after.value : {};
    const desired = target?.present ? target.value : {};
    const merged = new Map();
    for (const key of new Set([...Object.keys(desired), ...Object.keys(recorded), ...Object.keys(live)])) {
        const targetEntry = entryLeaf(desired, key);
        const afterEntry = entryLeaf(recorded, key);
        const liveEntry = entryLeaf(live, key);
        let nextEntry;
        if (sameLeaf(liveEntry, afterEntry) || sameLeaf(liveEntry, targetEntry)) {
            nextEntry = targetEntry;
        } else if (sameLeaf(targetEntry, afterEntry)) {
            nextEntry = liveEntry;
        } else {
            return null;
        }
        if (nextEntry.present) merged.set(key, clone(nextEntry.value));
    }
    return target?.present || merged.size
        ? { present: true, value: Object.fromEntries(merged) }
        : { present: false };
}

function matchesEmptyDefault(component, path, left, right) {
    const isEmpty = EMPTY_DEFAULT_MATCHERS[component]?.[path];
    if (!isEmpty) return false;
    return [left, right].every(item => !item?.present || isEmpty(item.value));
}

/** Undo membership changes while retaining later activations and deactivations of other entries. */
function rewindActivationKeys(actual, after, before, protectedKeys = new Set()) {
    const previous = new Set(before.value || []);
    const recorded = new Set(after.value || []);
    const current = actual.value || [];
    if (sameLeaf(actual, after) && !current.some(key => protectedKeys.has(key) && !previous.has(key))) return before;

    const reverted = new Set(current.filter(key => previous.has(key) || !recorded.has(key) || protectedKeys.has(key)));
    for (const key of previous) {
        if (!recorded.has(key)) reverted.add(key);
    }
    return before.present || reverted.size ? { present: true, value: [...reverted] } : { present: false };
}

// A tracker turn records the whole memo even when it only advances the clock.
// Reverse exact line replacements only. Never guess alignment or resolve an overlap.
function rewindMemoLines(actual, after, before) {
    if (![actual, after, before].every(item => item?.present && typeof item.value === 'string')) return null;
    const [live, recorded, prior] = [actual, after, before].map(item => item.value.split('\n'));
    if (live.length !== recorded.length) return null;
    // The turn itself may have inserted or removed lines. Carry later edits
    // back only through lines that have an unambiguous counterpart.
    const positions = lines => {
        const index = new Map();
        lines.forEach((line, i) => index.set(line, index.has(line) ? -1 : i));
        return index;
    };
    const from = positions(recorded);
    const to = positions(prior);
    let previous = -1;
    for (let i = 0; i < live.length; i++) {
        if (live[i] === recorded[i]) continue;
        const destination = to.get(recorded[i]);
        if (from.get(recorded[i]) !== i || destination === undefined || destination <= previous) return null;
        prior[destination] = live[i];
        previous = destination;
    }
    return { present: true, value: prior.join('\n') };
}

function ensureBook(database, name, now) {
    let book = database.prepare('SELECT id FROM lorebooks WHERE name = ? COLLATE NOCASE').get(name);
    if (!book) {
        const info = database.prepare(`INSERT INTO lorebooks(name, metadata_json, revision, projection_dirty, created_at, updated_at)
            VALUES (?, '{}', 1, 1, ?, ?)`).run(name, now, now);
        book = { id: Number(info.lastInsertRowid) };
    }
    return book;
}

/** Preserve independent asset edits while restoring the turn's prior asset roster. */
function rewindMapAssetEdits(actual, expected, target) {
    if (!actual?.map || !expected?.map || !target?.map) return null;
    const withoutAssets = snapshot => ({ ...entryIdentity(snapshot), map: {
        ...snapshot.map, document: { ...snapshot.map.document, assets: [] },
    } });
    if (!same(withoutAssets(actual), withoutAssets(expected))) return null;

    const [live, after, before] = [actual, expected, target].map(snapshot => snapshot.map.document.assets);
    if (![live, after, before].every(Array.isArray)) return null;
    const ids = assets => assets.map(asset => asset.id);
    if (!same(ids(live), ids(after))) return null;

    const restored = new Map(before.map(asset => [asset.id, asset]));
    for (const [index, asset] of live.entries()) {
        const recorded = after[index];
        if (same(asset, recorded)) continue;
        // A later edit to an asset created by the turn conflicts with removing it.
        const previous = restored.get(asset.id);
        if (!previous) return null;
        const merged = new Map(Object.entries(previous));
        for (const key of new Set([...Object.keys(asset), ...Object.keys(recorded)])) {
            const currentLeaf = { present: Object.hasOwn(asset, key), value: asset[key] };
            const afterLeaf = { present: Object.hasOwn(recorded, key), value: recorded[key] };
            if (sameLeaf(currentLeaf, afterLeaf)) continue;
            const beforeLeaf = { present: Object.hasOwn(previous, key), value: previous[key] };
            if (sameLeaf(currentLeaf, beforeLeaf)) continue;
            if (!sameLeaf(beforeLeaf, afterLeaf)) return null;
            if (currentLeaf.present) merged.set(key, currentLeaf.value);
            else merged.delete(key);
        }
        restored.set(asset.id, Object.fromEntries(merged));
    }
    const document = { ...target.map.document, assets: [...restored.values()] };
    // Normalization must preserve the merged data, including its locations and custom fields.
    if (!same(normalizeDungeonMapDocument(document, document.site), document)) return null;
    return { ...target, map: { ...target.map, document } };
}

function applyEntry(database, scopeId, publicId, snapshot, now) {
    const current = readEntrySnapshot(database, publicId);
    if (same(entryIdentity(current), entryIdentity(snapshot))) return false;
    if (current) {
        database.prepare('UPDATE lorebooks SET projection_dirty = 1, revision = revision + 1, updated_at = ? WHERE name = ? COLLATE NOCASE')
            .run(now, current.book);
        if (current.map && snapshot?.map && same(entryIdentity({ ...current, map: null }), entryIdentity({ ...snapshot, map: null }))
            && current.map.hostEntryPublicId === snapshot.map.hostEntryPublicId && current.map.hostAreaId === snapshot.map.hostAreaId) {
            writeStoredMap(database, current.id, snapshot.map.document, snapshot.map.operationIds, current.map);
            database.prepare('UPDATE entries SET revision = revision + 1, updated_at = ? WHERE id = ?').run(now, current.id);
            return true;
        }
        database.prepare('DELETE FROM entries WHERE public_id = ? COLLATE NOCASE').run(publicId);
    }
    if (!snapshot) return true;
    const book = ensureBook(database, snapshot.book, now);
    restoreEntrySnapshot(database, {
        bookId: book.id,
        snapshot,
        revision: Math.max(1, Number(snapshot.revision) || 1),
        createdAt: snapshot.createdAt || now,
        updatedAt: now,
    });
    if (scopeId) {
        database.prepare(`INSERT INTO scope_books(scope_id, lorebook_id, created_at) VALUES (?, ?, ?)
            ON CONFLICT(scope_id, lorebook_id) DO NOTHING`).run(scopeId, book.id, now);
    }
    database.prepare('UPDATE lorebooks SET projection_dirty = 1, revision = revision + 1, updated_at = ? WHERE id = ?')
        .run(now, book.id);
    return true;
}

function writeComponent(database, chatId, component, value, now) {
    const payload = JSON.stringify(value ?? {});
    const current = database.prepare(`SELECT revision FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = ?`).get(chatId, component);
    const revision = Number(current?.revision || 0) + 1;
    database.prepare(`INSERT INTO multihog_components(
        scope_type, scope_id, component_name, revision, payload, checksum, mutation_id, updated_at
    ) VALUES ('campaign', ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(scope_type, scope_id, component_name) DO UPDATE SET revision = excluded.revision,
        payload = excluded.payload, checksum = excluded.checksum, mutation_id = excluded.mutation_id,
        updated_at = excluded.updated_at`)
        .run(chatId, component, revision, payload, checksum(payload), `variant-effect:${chatId}`, now);
    return revision;
}

function retainPortraitOnRewind(database, chatId, path) {
    const [root, subjectId] = path.split('.');
    if (root === 'customPortraits') return true;
    if (root !== 'visualReferences') return false;
    // Keep references for unavailable subjects too. Rewinding lore or the
    // tracker can temporarily remove the source without removing its image.
    const subject = database.prepare(`SELECT s.source_kind, e.category FROM multihog_visual_subjects s
        LEFT JOIN entries e ON s.source_kind = 'lore' AND e.public_id = s.source_key
        WHERE s.chat_id = ? AND s.id = ?`).get(chatId, subjectId ?? '');
    return subject?.source_kind !== 'scene' && subject?.category !== 'LOC';
}

/** Build an effect object from a pending `multihog_narrator_tools.effects` payload. */
export function buildPendingToolEffect(parsed) {
    const effect = emptyEffect();
    if (!parsed || typeof parsed !== 'object') return effect;
    if (Array.isArray(parsed.componentEffects)) {
        for (const item of parsed.componentEffects) {
            if (!item?.component) continue;
            for (const path of item.paths || []) {
                const beforeLeaf = leaf(item.before, path);
                const afterLeaf = leaf(item.after, path);
                if (sameLeaf(beforeLeaf, afterLeaf)) continue;
                rememberField(effect, item.component, path, beforeLeaf, afterLeaf);
            }
        }
    }
    if (parsed.scopeId) {
        const lore = rememberLore(effect, parsed.scopeId);
        for (const key of [...LORE_SCOPE_STATE_KEYS, 'spatial']) {
            const beforeLeaf = Object.hasOwn(parsed.scopeBefore || {}, key)
                ? { present: true, value: clone(parsed.scopeBefore[key]) }
                : { present: false };
            const afterLeaf = Object.hasOwn(parsed.scopeAfter || {}, key)
                ? { present: true, value: clone(parsed.scopeAfter[key]) }
                : { present: false };
            if (sameLeaf(beforeLeaf, afterLeaf)) continue;
            lore.scopeFields[key] = { before: beforeLeaf, after: afterLeaf };
        }
        const ids = new Set([...Object.keys(parsed.entriesBefore || {}), ...Object.keys(parsed.entriesAfter || {})]);
        for (const id of ids) {
            const beforeSnapshot = parsed.entriesBefore?.[id] ?? null;
            const afterSnapshot = parsed.entriesAfter?.[id] ?? null;
            if (same(entryIdentity(beforeSnapshot), entryIdentity(afterSnapshot))) continue;
            lore.entries[id] = { before: clone(beforeSnapshot), after: clone(afterSnapshot) };
        }
    }
    return effect;
}

/**
 * Check the outgoing effect picture and write the incoming effect picture.
 * Caller supplies the open transaction.
 */
export function applyDerivedEffectState(database, { chatId, outgoing, incoming, allowAlreadyReverted = false, preservePortraits = false, review, now = Date.now() }) {
    const resolvedOutgoing = outgoing || null;
    const resolvedIncoming = incoming || emptyEffect();
    if (!resolvedOutgoing && !incoming) return { componentRevisions: {}, loreChanged: false };
    const componentRevisions = {};
    const names = new Set([...componentNames(resolvedOutgoing), ...componentNames(resolvedIncoming)]);
    const componentTargets = new Map();
    for (const component of names) {
        const current = readComponent(database, chatId, component);
        const outgoingFields = resolvedOutgoing?.components?.[component]?.fields || {};
        const incomingFields = resolvedIncoming.components?.[component]?.fields || {};
        const paths = new Set([...Object.keys(outgoingFields), ...Object.keys(incomingFields)]);
        const next = clone(current.value);
        const relationshipTargets = allowAlreadyReverted && !incoming && component === 'tracker'
            ? rewindManualRelationships(current.value, outgoingFields) : null;
        const memoChange = outgoingFields.currentMemo;
        const memoMatchesTurn = allowAlreadyReverted && !incoming && component === 'tracker' && memoChange
            && [memoChange.before, memoChange.after].some(recorded => sameLeaf(leaf(current.value, 'currentMemo'), recorded));
        const changes = [];
        for (const path of paths) {
            if (preservePortraits && component === 'visual' && retainPortraitOnRewind(database, chatId, path)) continue;
            // Older effects can address both a parent and its individual keys.
            // Protect the entire reviewed field across all older turns.
            const root = path.split('.')[0];
            if (review?.kept({ component, path: root })) continue;
            const outgoingField = outgoingFields[path];
            const incomingField = incomingFields[path];
            const expected = outgoingField ? outgoingField.after : incomingField.before;
            const actual = leaf(current.value, path);
            const relationshipTarget = relationshipTargets && Object.hasOwn(relationshipTargets, path) ? relationshipTargets[path] : null;
            const memoTarget = allowAlreadyReverted && !incoming && component === 'tracker'
                && path === 'currentMemo' && !memoMatchesTurn && rewindMemoLines(actual, expected, outgoingField.before);
            const rawTarget = targetFor(outgoingField, incomingField);
            const siteMapTarget = allowAlreadyReverted && SITE_MAP_FIELDS[component]?.has(path)
                && ![...paths].some(candidate => candidate.startsWith(`${path}.`))
                ? rewindSiteMapField(actual, expected, rawTarget) : null;
            const target = memoTarget || relationshipTarget || siteMapTarget || rawTarget;
            // Older effects distinguish absent fields from empty/sentinel defaults restored by undo, detach, or purge.
            const equivalentDefault = allowAlreadyReverted && !incoming
                && matchesEmptyDefault(component, path, actual, target);
            const matchesTarget = sameLeaf(actual, target) || equivalentDefault;
            // Both Undo and Redo restore a recorded memo while clearing the displayed delta.
            const clearedDelta = memoMatchesTurn && path === 'lastDelta' && actual.value === '';
            if (!memoTarget && !relationshipTarget && !siteMapTarget && !clearedDelta && (!allowAlreadyReverted || !matchesTarget)) {
                if (review && !sameLeaf(actual, expected)) {
                    review.keep({ component, path: root }, leaf(current.value, root));
                    continue;
                }
                assertLeaf(actual, expected, { component, path });
            }
            if (!sameLeaf(actual, target)) changes.push({ root, path, target });
        }
        for (const { root, path, target } of changes) {
            if (review?.kept({ component, path: root })) continue;
            assignPath(next, path, target);
            componentTargets.set(component, next);
        }
    }
    let loreChanged = false;
    const outgoingLore = resolvedOutgoing?.lore;
    const incomingLore = resolvedIncoming.lore;
    if (outgoingLore?.scopeId && incomingLore?.scopeId && outgoingLore.scopeId !== incomingLore.scopeId) {
        throw new ChatStateError('The swipes record different lore scopes.', 'VARIANT_EFFECT_CONFLICT', 409, {
            outgoingScopeId: outgoingLore.scopeId, incomingScopeId: incomingLore.scopeId,
        });
    }
    const scopeId = incomingLore?.scopeId || outgoingLore?.scopeId || '';
    if (scopeId) {
        const currentScope = readScope(database, scopeId);
        const outgoingFields = outgoingLore?.scopeFields || {};
        const incomingFields = incomingLore?.scopeFields || {};
        const keys = new Set([...Object.keys(outgoingFields), ...Object.keys(incomingFields)]);
        const nextScope = clone(currentScope.value);
        const pinsAfterRewind = outgoingFields.pinnedRouterKeys
            ? outgoingFields.pinnedRouterKeys.before.value
            : currentScope.value.pinnedRouterKeys;
        const retainedPins = new Set(Array.isArray(pinsAfterRewind) ? pinsAfterRewind : []);
        let scopeChanged = false;
        for (const key of keys) {
            if (review?.kept({ scopeId, path: key })) continue;
            const outgoingField = outgoingFields[key];
            const incomingField = incomingFields[key];
            const expected = outgoingField ? outgoingField.after : incomingField.before;
            const actual = Object.hasOwn(currentScope.value, key)
                ? { present: true, value: currentScope.value[key] }
                : { present: false };
            let target = targetFor(outgoingField, incomingField);
            if (allowAlreadyReverted && !incoming && ACTIVATION_FIELDS.has(key)
                && [actual, expected, target].every(item => !item.present || (Array.isArray(item.value) && item.value.every(id => typeof id === 'string')))) {
                target = rewindActivationKeys(actual, expected, target, key === 'keywordActivatedKeys' ? undefined : retainedPins);
            } else if (!allowAlreadyReverted || !sameLeaf(actual, target)) {
                if (review && key !== 'pinnedRouterKeys' && !sameLeaf(actual, expected)) {
                    review.keep({ scopeId, path: key }, actual);
                    continue;
                }
                assertLeaf(actual, expected, { scopeId, path: key });
            }
            if (!sameLeaf(actual, target)) {
                if (target.present) nextScope[key] = clone(target.value);
                else delete nextScope[key];
                scopeChanged = true;
            }
        }
        const entryIds = new Set([
            ...Object.keys(outgoingLore?.entries || {}),
            ...Object.keys(incomingLore?.entries || {}),
        ]);
        const entryChanges = [...entryIds].filter(entryId => !review?.kept({ entryId })).map(id => {
            const outgoingField = outgoingLore?.entries?.[id];
            const incomingField = incomingLore?.entries?.[id];
            return { id,
                expected: upgradeEffectEntry(outgoingField ? outgoingField.after : incomingField.before),
                target: upgradeEffectEntry(incomingField ? incomingField.after : outgoingField.before),
            };
        });
        for (const change of entryChanges) {
            const { id, expected, target } = change;
            const actual = readEntrySnapshot(database, id);
            if (allowAlreadyReverted && same(entryIdentity(actual), entryIdentity(target))) continue;
            if (allowAlreadyReverted && !target && retainedPins.has(id)) {
                throw new ChatStateError('This lore entry is pinned.', 'VARIANT_EFFECT_CONFLICT', 409, { entryId: id, pinned: true });
            }
            if (!same(entryIdentity(actual), entryIdentity(expected))) {
                const merged = allowAlreadyReverted && !incoming && rewindMapAssetEdits(actual, expected, target);
                if (merged) {
                    change.target = merged;
                    continue;
                }
                if (review) {
                    review.keep({ entryId: id }, entryIdentity(actual));
                    continue;
                }
                throw new ChatStateError('Derived lore no longer matches the selected swipe. Reload before switching.',
                    'VARIANT_EFFECT_CONFLICT', 409, { entryId: id });
            }
        }
        if (scopeChanged) {
            const stateJson = JSON.stringify(nextScope);
            database.prepare(`INSERT INTO scope_state(scope_id, state_json, revision, updated_at)
                VALUES (?, ?, 1, ?) ON CONFLICT(scope_id) DO UPDATE SET state_json = excluded.state_json,
                revision = scope_state.revision + 1, updated_at = excluded.updated_at`).run(scopeId, stateJson, now);
            loreChanged = true;
        }
        const accepted = entryChanges.filter(item => !review?.kept({ entryId: item.id }));
        const deletes = accepted.filter(item => !item.target);
        const writes = orderSnapshotsForRestore(accepted.filter(item => item.target).map(item => item.target));
        for (const item of deletes) {
            if (applyEntry(database, scopeId, item.id, null, now)) loreChanged = true;
        }
        for (const target of writes) {
            if (applyEntry(database, scopeId, target.publicId, target, now)) loreChanged = true;
        }
        if (nextScope.spatial && isWorldMapsEnabledForScope(database, scopeId)) {
            validateWorld(nextScope.spatial, locationRows(database, scopeId));
        }
    }
    for (const [component, value] of componentTargets) {
        componentRevisions[component] = writeComponent(database, chatId, component, value, now);
    }
    return { componentRevisions, loreChanged };
}

/**
 * Check the outgoing variant's derived rows and write the incoming variant's
 * rows. Caller supplies the open transaction.
 */
export function applyVariantDerivedState(database, { chatId, outgoingVariantId, incomingVariantId, allowAlreadyReverted = false, preservePortraits = false, review, now = Date.now() }) {
    const outgoingRow = outgoingVariantId ? readEffectRow(database, outgoingVariantId) : null;
    if (outgoingVariantId && (!outgoingRow || outgoingRow.invalidated_at != null || Number(outgoingRow.raw_bytes) === 0)) {
        const variant = database.prepare('SELECT has_effects FROM multihog_message_variants WHERE id = ?').get(outgoingVariantId);
        if (Number(variant?.has_effects) === 1) {
            throw new ChatStateError('This turn is missing its derived-state record and cannot be rewound safely.',
                'VARIANT_EFFECTS_MISSING', 409, { variantId: outgoingVariantId });
        }
    }
    const outgoing = parseEffect(outgoingRow);
    const incoming = incomingVariantId ? parseEffect(readEffectRow(database, incomingVariantId)) : null;
    if (!outgoing && !incomingVariantId) return { componentRevisions: {}, loreChanged: false };
    if (!incoming && incomingVariantId) {
        throw new ChatStateError('This swipe has no derived-state record, so it cannot be selected safely.',
            'VARIANT_EFFECTS_MISSING', 409, { variantId: incomingVariantId });
    }
    return applyDerivedEffectState(database, { chatId, outgoing, incoming, allowAlreadyReverted, preservePortraits, review, now });
}
