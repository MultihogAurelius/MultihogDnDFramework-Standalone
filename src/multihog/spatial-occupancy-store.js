import crypto from 'node:crypto';
import {
    SPATIAL_OCCUPANCY_VERSION,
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
export function readLatestChatOccupancy(database, chatId, { excludeMessageId = null } = {}) {
    if (!chatId || !hasOccupancyTable(database)) return null;
    const row = excludeMessageId
        ? database.prepare(`SELECT o.message_id, o.variant_id, o.chat_id, o.version, o.kind, o.site_id, o.area_id,
            o.payload_json, o.checksum, o.committed_at
            FROM chat_messages m
            JOIN multihog_variant_selection s ON s.message_id = m.message_id
            JOIN multihog_message_occupancy o
                ON o.message_id = m.message_id AND o.variant_id = s.variant_id
            WHERE m.chat_id = ? AND m.message_id <> ?
            ORDER BY m.ordinal DESC
            LIMIT 1`).get(chatId, excludeMessageId)
        : database.prepare(`SELECT o.message_id, o.variant_id, o.chat_id, o.version, o.kind, o.site_id, o.area_id,
            o.payload_json, o.checksum, o.committed_at
            FROM chat_messages m
            JOIN multihog_variant_selection s ON s.message_id = m.message_id
            JOIN multihog_message_occupancy o
                ON o.message_id = m.message_id AND o.variant_id = s.variant_id
            WHERE m.chat_id = ?
            ORDER BY m.ordinal DESC
            LIMIT 1`).get(chatId);
    return decodeOccupancyRow(row);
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
