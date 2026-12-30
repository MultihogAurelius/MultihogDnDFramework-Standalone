import crypto from 'node:crypto';
import {
    SPATIAL_OCCUPANCY_VERSION,
    formatOccupancyLocation,
    validateCommittedOccupancy,
} from '../../public/scripts/multihog/spatial-occupancy.js';
import { buildLocationPath } from '../lorebooks/location-tree.js';
import { MultihogStateError } from './errors.js';

function checksum(text) {
    return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function hasOccupancyTable(database) {
    return Boolean(database.prepare(
        'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'multihog_message_occupancy\'',
    ).get());
}

function decodeOccupancyRow(row) {
    if (!row) return null;
    if (checksum(row.payload_json) !== row.checksum) {
        throw new MultihogStateError(
            'Stored message occupancy failed checksum verification.',
            'OCCUPANCY_CORRUPT',
            503,
            { messageId: row.message_id, variantId: row.variant_id },
        );
    }
    let parsed;
    try {
        parsed = JSON.parse(row.payload_json);
    } catch {
        throw new MultihogStateError(
            'Stored message occupancy payload is invalid JSON.',
            'OCCUPANCY_CORRUPT',
            503,
            { messageId: row.message_id, variantId: row.variant_id },
        );
    }
    const validation = validateCommittedOccupancy(parsed);
    if (!validation.ok) {
        throw new MultihogStateError(
            `Stored message occupancy failed validation: ${validation.errors.join(' ')}`,
            'OCCUPANCY_CORRUPT',
            503,
            { messageId: row.message_id, variantId: row.variant_id },
        );
    }
    return {
        ...validation.value,
        messageId: row.message_id,
        variantId: row.variant_id,
        chatId: row.chat_id,
        committedAt: Number(row.committed_at),
    };
}

/**
 * Persist one versioned committed occupancy record atomically inside the caller's
 * owning transaction under immutable (message_id, variant_id). Never opens a transaction.
 */
export function writeMessageOccupancy(database, { chatId, messageId, variantId, occupancy, now = Date.now() }) {
    const validation = validateCommittedOccupancy(occupancy);
    if (!validation.ok) {
        throw new MultihogStateError(
            `Invalid committed occupancy record: ${validation.errors.join(' ')}`,
            'INVALID_OCCUPANCY',
            422,
            { errors: validation.errors },
        );
    }
    const value = validation.value;
    const payloadJson = JSON.stringify(value);
    const payloadChecksum = checksum(payloadJson);
    database.prepare(`INSERT INTO multihog_message_occupancy(
        message_id, variant_id, chat_id, version, kind, site_id, area_id, payload_json, checksum, committed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(message_id, variant_id) DO UPDATE SET
        chat_id = excluded.chat_id,
        version = excluded.version,
        kind = excluded.kind,
        site_id = excluded.site_id,
        area_id = excluded.area_id,
        payload_json = excluded.payload_json,
        checksum = excluded.checksum,
        committed_at = excluded.committed_at`).run(
        messageId,
        variantId,
        chatId,
        SPATIAL_OCCUPANCY_VERSION,
        value.kind,
        value.siteId,
        value.areaId,
        payloadJson,
        payloadChecksum,
        now,
    );
    return {
        ...value,
        messageId,
        variantId,
        chatId,
        committedAt: Number(now),
    };
}

/**
 * Read committed occupancy for a message (using the selected variant if variantId is omitted).
 */
export function readMessageOccupancy(database, { messageId, variantId = null }) {
    if (!messageId || !hasOccupancyTable(database)) return null;
    const row = variantId
        ? database.prepare(`SELECT message_id, variant_id, chat_id, version, kind, site_id, area_id,
            payload_json, checksum, committed_at
            FROM multihog_message_occupancy
            WHERE message_id = ? AND variant_id = ?`).get(messageId, variantId)
        : database.prepare(`SELECT o.message_id, o.variant_id, o.chat_id, o.version, o.kind, o.site_id, o.area_id,
            o.payload_json, o.checksum, o.committed_at
            FROM multihog_variant_selection s
            JOIN multihog_message_occupancy o
                ON o.message_id = s.message_id AND o.variant_id = s.variant_id
            WHERE s.message_id = ?`).get(messageId);
    return decodeOccupancyRow(row);
}

/**
 * Read the most recent committed occupancy across a chat's selected message variants.
 */
export function readLatestChatOccupancy(database, chatId, { excludeMessageId = null, maxOrdinal = null, includeHidden = true } = {}) {
    if (!chatId || !hasOccupancyTable(database)) return null;
    const clauses = ['m.chat_id = ?'];
    const params = [chatId];
    if (excludeMessageId) {
        clauses.push('m.message_id <> ?');
        params.push(excludeMessageId);
    }
    if (Number.isInteger(maxOrdinal)) {
        clauses.push('m.ordinal <= ?');
        params.push(maxOrdinal);
    }
    if (!includeHidden) {
        clauses.push('COALESCE(json_extract(m.payload_json, \'$.is_hidden\'), 0) != 1');
    }
    const row = database.prepare(`SELECT o.message_id, o.variant_id, o.chat_id, o.version, o.kind, o.site_id, o.area_id,
        o.payload_json, o.checksum, o.committed_at
        FROM chat_messages m
        JOIN multihog_variant_selection s ON s.message_id = m.message_id
        JOIN multihog_message_occupancy o
            ON o.message_id = m.message_id AND o.variant_id = s.variant_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY m.ordinal DESC
        LIMIT 1`).get(...params);
    return decodeOccupancyRow(row);
}

/**
 * Read the committed occupancy immediately preceding `beforeMessageId` (or the second latest row when omitted).
 */
export function readPreviousChatOccupancy(database, chatId, { beforeMessageId = null, includeHidden = true } = {}) {
    if (!chatId || !hasOccupancyTable(database)) return null;
    if (beforeMessageId) {
        const msg = database.prepare('SELECT ordinal FROM chat_messages WHERE chat_id = ? AND message_id = ?')
            .get(chatId, beforeMessageId);
        if (msg && Number.isInteger(Number(msg.ordinal))) {
            return readLatestChatOccupancy(database, chatId, {
                maxOrdinal: Number(msg.ordinal) - 1,
                includeHidden,
            });
        }
    }
    const clauses = ['m.chat_id = ?'];
    const params = [chatId];
    if (!includeHidden) {
        clauses.push('COALESCE(json_extract(m.payload_json, \'$.is_hidden\'), 0) != 1');
    }
    const row = database.prepare(`SELECT o.message_id, o.variant_id, o.chat_id, o.version, o.kind, o.site_id, o.area_id,
        o.payload_json, o.checksum, o.committed_at
        FROM chat_messages m
        JOIN multihog_variant_selection s ON s.message_id = m.message_id
        JOIN multihog_message_occupancy o
            ON o.message_id = m.message_id AND o.variant_id = s.variant_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY m.ordinal DESC
        LIMIT 1 OFFSET 1`).get(...params);
    return decodeOccupancyRow(row);
}

/**
 * Read recent committed occupancy rows across a chat's selected message variants (newest first).
 */
export function readChatOccupancyHistory(database, chatId, { maxOrdinal = null, limit = 100, includeHidden = true } = {}) {
    if (!chatId || !hasOccupancyTable(database)) return [];
    const bounded = Math.max(1, Math.min(1000, Number.isInteger(limit) ? limit : 100));
    const clauses = ['m.chat_id = ?'];
    const params = [chatId];
    if (Number.isInteger(maxOrdinal)) {
        clauses.push('m.ordinal <= ?');
        params.push(maxOrdinal);
    }
    if (!includeHidden) {
        clauses.push('COALESCE(json_extract(m.payload_json, \'$.is_hidden\'), 0) != 1');
    }
    params.push(bounded);
    const rows = database.prepare(`SELECT o.message_id, o.variant_id, o.chat_id, o.version, o.kind, o.site_id, o.area_id,
        o.payload_json, o.checksum, o.committed_at
        FROM chat_messages m
        JOIN multihog_variant_selection s ON s.message_id = m.message_id
        JOIN multihog_message_occupancy o
            ON o.message_id = m.message_id AND o.variant_id = s.variant_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY m.ordinal DESC
        LIMIT ?`).all(...params);
    return rows.map(decodeOccupancyRow).filter(Boolean);
}

/**
 * Resolve the campaign's lorebook scope ID from committed component state, defaulting to chatId.
 */
export function resolveScopeIdForChat(database, chatId) {
    if (!database || !chatId) return String(chatId || '');
    const hasTable = database.prepare(
        'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'multihog_components\'',
    ).get();
    if (!hasTable) return String(chatId);
    const row = database.prepare(`SELECT payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config'`).get(chatId);
    if (!row?.payload) return String(chatId);
    try {
        const parsed = JSON.parse(row.payload);
        return String(parsed?.lorebookScopeId || chatId);
    } catch {
        return String(chatId);
    }
}

/**
 * Derive live canonical path segments for a T1 territory entry ID.
 */
export function resolveTerritoryBreadcrumbFromDb(database, scopeId, territoryId) {
    if (!database || !scopeId || !territoryId) return null;
    const hasTables = database.prepare(
        'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'entries\'',
    ).get() && database.prepare(
        'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'scope_books\'',
    ).get();
    if (!hasTables) return null;
    const entry = database.prepare(`SELECT e.id, e.category, e.label, e.parent_id
        FROM entries e
        JOIN scope_books sb ON sb.lorebook_id = e.lorebook_id
        WHERE sb.scope_id = ? AND e.public_id = ?`).get(scopeId, territoryId);
    if (!entry) return null;
    const segments = buildLocationPath(database, entry)
        .split(/\s*::\s*/)
        .map(part => part.trim())
        .filter(Boolean);
    return segments.length ? segments : null;
}

/**
 * Resolve the authoritative committed location state for a chat (or a pre-loaded occupancy row)
 * with live breadcrumb derivation so map/area/territory renames reflect immediately without moving occupancy.
 */
export function resolveCommittedLocation(database, {
    chatId = null,
    scopeId = null,
    occupancy = undefined,
    excludeMessageId = null,
    maxOrdinal = null,
    includeHidden = true,
} = {}) {
    const resolvedScopeId = scopeId || (database && chatId ? resolveScopeIdForChat(database, chatId) : null);
    const record = occupancy !== undefined
        ? occupancy
        : (database && chatId ? readLatestChatOccupancy(database, chatId, { excludeMessageId, maxOrdinal, includeHidden }) : null);
    if (!record) {
        return {
            occupancy: null,
            kind: null,
            siteId: null,
            areaId: null,
            territoryId: null,
            parentSiteId: null,
            breadcrumb: [],
            locationText: '',
            isOpenCountry: false,
            isUncertain: false,
        };
    }
    if (record.kind === 'mapped') {
        const liveCrumbs = database && resolvedScopeId
            ? resolveOccupancyBreadcrumbFromDb(database, resolvedScopeId, record)
            : null;
        const breadcrumb = liveCrumbs?.length
            ? liveCrumbs
            : (Array.isArray(record.breadcrumbSnapshot) ? record.breadcrumbSnapshot.slice() : []);
        return {
            occupancy: record,
            kind: 'mapped',
            siteId: record.siteId,
            areaId: record.areaId,
            territoryId: null,
            parentSiteId: null,
            breadcrumb,
            locationText: breadcrumb.join(', '),
            isOpenCountry: false,
            isUncertain: false,
        };
    }
    if (record.kind === 'open_country') {
        const liveTerritory = database && resolvedScopeId && record.territoryId
            ? resolveTerritoryBreadcrumbFromDb(database, resolvedScopeId, record.territoryId)
            : null;
        const base = liveTerritory?.length
            ? liveTerritory
            : (Array.isArray(record.breadcrumbSnapshot) ? record.breadcrumbSnapshot.slice() : []);
        const locationText = formatOccupancyLocation({ kind: 'open_country', breadcrumbSnapshot: base }) || '[OPEN]';
        return {
            occupancy: record,
            kind: 'open_country',
            siteId: null,
            areaId: null,
            territoryId: record.territoryId || null,
            parentSiteId: null,
            breadcrumb: base,
            locationText,
            isOpenCountry: true,
            isUncertain: false,
        };
    }
    if (record.kind === 'unmapped') {
        const breadcrumb = Array.isArray(record.breadcrumbSnapshot) ? record.breadcrumbSnapshot.slice() : [];
        const locationText = formatOccupancyLocation(record) || '';
        return {
            occupancy: record,
            kind: 'unmapped',
            siteId: null,
            areaId: null,
            territoryId: null,
            parentSiteId: record.parentSiteId || null,
            breadcrumb,
            locationText,
            isOpenCountry: false,
            isUncertain: false,
        };
    }
    return {
        occupancy: record,
        kind: 'uncertain',
        siteId: null,
        areaId: null,
        territoryId: null,
        parentSiteId: null,
        breadcrumb: [],
        locationText: '',
        isOpenCountry: false,
        isUncertain: true,
    };
}

/**
 * Find the most recent prior mapped occupancy inside `siteId` and return its live canonical breadcrumb string.
 */
export function resolvePreviousSiteOccupancyLocation(database, {
    chatId,
    scopeId = null,
    siteId,
    excludeMessageId = null,
    limit = 100,
} = {}) {
    if (!database || !chatId || !siteId) return '';
    const history = readChatOccupancyHistory(database, chatId, { limit });
    const resolvedScopeId = scopeId || resolveScopeIdForChat(database, chatId);
    for (let i = 0; i < history.length; i++) {
        const row = history[i];
        if (excludeMessageId && row.messageId === excludeMessageId) continue;
        if (i === 0 && !excludeMessageId && row.kind === 'mapped' && row.siteId !== siteId) continue;
        if (row.kind === 'mapped' && row.siteId === siteId) {
            return resolveCommittedLocation(database, {
                chatId,
                scopeId: resolvedScopeId,
                occupancy: row,
            }).locationText;
        }
    }
    return '';
}

/**
 * Read recorded migration issues (e.g. ambiguous legacy footers preserved for review).
 */
export function readMigrationIssues(database, { chatId = null, migrationKey = null } = {}) {
    if (!database) return [];
    const hasTable = database.prepare(
        'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'multihog_migration_issues\'',
    ).get();
    if (!hasTable) return [];
    const clauses = [];
    const params = [];
    if (chatId) {
        clauses.push('chat_id = ?');
        params.push(chatId);
    }
    if (migrationKey) {
        clauses.push('migration_key = ?');
        params.push(migrationKey);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return database.prepare(`SELECT id, migration_key, chat_id, message_id, variant_id, issue_code, raw_value, details_json, created_at
        FROM multihog_migration_issues ${where} ORDER BY created_at DESC, id`).all(...params).map(row => ({
        id: row.id,
        migrationKey: row.migration_key,
        chatId: row.chat_id,
        messageId: row.message_id,
        variantId: row.variant_id,
        issueCode: row.issue_code,
        rawValue: row.raw_value,
        details: (() => { try { return JSON.parse(row.details_json); } catch { return {}; } })(),
        createdAt: Number(row.created_at),
    }));
}

/**
 * Derive live canonical breadcrumb segments from SQLite entries/map_areas by (siteId, areaId).
 * Renames to parent maps, gateways, child maps, or occupied areas reflect immediately.
 * Falls back to the stored `breadcrumbSnapshot` if the entry or area was removed.
 */
export function resolveOccupancyBreadcrumbFromDb(database, scopeId, occupancy) {
    if (!occupancy || occupancy.kind !== 'mapped' || !occupancy.siteId || !occupancy.areaId) {
        return Array.isArray(occupancy?.breadcrumbSnapshot) ? occupancy.breadcrumbSnapshot.slice() : null;
    }
    const hasMaps = database.prepare(
        'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'map_areas\'',
    ).get();
    if (!hasMaps || !scopeId) {
        return Array.isArray(occupancy.breadcrumbSnapshot) ? occupancy.breadcrumbSnapshot.slice() : null;
    }
    const entry = database.prepare(`SELECT e.id, e.category, e.label, e.parent_id
        FROM entries e
        JOIN scope_books sb ON sb.lorebook_id = e.lorebook_id
        WHERE sb.scope_id = ? AND e.public_id = ?`).get(scopeId, occupancy.siteId);
    if (!entry) {
        return Array.isArray(occupancy.breadcrumbSnapshot) ? occupancy.breadcrumbSnapshot.slice() : null;
    }
    const area = database.prepare('SELECT name FROM map_areas WHERE entry_id = ? AND area_id = ?')
        .get(Number(entry.id), occupancy.areaId);
    if (!area?.name) {
        return Array.isArray(occupancy.breadcrumbSnapshot) ? occupancy.breadcrumbSnapshot.slice() : null;
    }
    const sitePath = buildLocationPath(database, entry)
        .split(/\s*::\s*/)
        .map(part => part.trim())
        .filter(Boolean);
    return [...sitePath, String(area.name).trim()];
}

/**
 * Copy committed occupancy from one variant of a message to a newly created variant
 * (e.g. non-destructive edit/save). Never overwrites an already-present target row.
 */
export function inheritMessageOccupancy(database, { messageId, fromVariantId, toVariantId, now = Date.now() }) {
    if (!messageId || !fromVariantId || !toVariantId || fromVariantId === toVariantId) return false;
    if (!hasOccupancyTable(database)) return false;
    const row = database.prepare(`SELECT chat_id, version, kind, site_id, area_id, payload_json, checksum
        FROM multihog_message_occupancy
        WHERE message_id = ? AND variant_id = ?`).get(messageId, fromVariantId);
    if (!row) return false;
    const result = database.prepare(`INSERT OR IGNORE INTO multihog_message_occupancy(
        message_id, variant_id, chat_id, version, kind, site_id, area_id, payload_json, checksum, committed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        messageId,
        toVariantId,
        row.chat_id,
        row.version,
        row.kind,
        row.site_id,
        row.area_id,
        row.payload_json,
        row.checksum,
        now,
    );
    return result.changes > 0;
}

export function remapOccupancyPayload(payload, entryMap, fallbackRemap = v => v) {
    if (!payload || typeof payload !== 'object') return payload;
    const next = structuredClone(payload);
    const mapId = id => (typeof id === 'string' && entryMap?.has(id) ? entryMap.get(id) : fallbackRemap(id));
    if (typeof next.siteId === 'string') next.siteId = mapId(next.siteId);
    if (typeof next.parentSiteId === 'string') next.parentSiteId = mapId(next.parentSiteId);
    if (typeof next.territoryId === 'string') next.territoryId = mapId(next.territoryId);
    if (next.priorOccupancy && typeof next.priorOccupancy === 'object') {
        if (typeof next.priorOccupancy.siteId === 'string') {
            next.priorOccupancy.siteId = mapId(next.priorOccupancy.siteId);
        }
    }
    if (Array.isArray(next.crossedGateways)) {
        next.crossedGateways = next.crossedGateways.map(gw => ({
            ...gw,
            fromSiteId: typeof gw.fromSiteId === 'string' ? mapId(gw.fromSiteId) : gw.fromSiteId,
            toSiteId: typeof gw.toSiteId === 'string' ? mapId(gw.toSiteId) : gw.toSiteId,
        }));
    }
    return next;
}
