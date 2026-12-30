/**
 * Relational storage for private site maps.
 *
 * A map is owned by one Location entry (`entries.id`) and is stored as rows, not
 * as an embedded `[MAP]` block inside `entries.content`. The pure document model
 * (normalization, validation, transactions, formatters) stays in
 * `dungeon-reality.js`; this module only persists and restores that normalized
 * v3 document, losslessly.
 *
 * Hosting relationships (`host_entry_id`, `host_area_id`) use relational foreign
 * keys to `map_sites(entry_id)` rather than `::` breadcrumb rewriting. Display
 * paths and `hostSite` are derived dynamically from the parent/host chain.
 *
 * All functions run on the caller's connection and never open transactions, so
 * they participate in the owning unified write transaction.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
    DUNGEON_MAP_FORMAT_VERSION,
    MAP_AREA_KNOWLEDGE,
    MAP_ASSET_KINDS,
    MAP_ASSET_KNOWLEDGE,
    MAP_ASSET_STATES,
    MAP_CONNECTION_STATES,
    MAP_SITE_KINDS,
    MAP_SITE_THREATS,
    normalizeDungeonMapDocument,
    normalizeDungeonLabel,
    preserveMapObservations,
    parseDungeonMapDocument,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { buildLocationPath, joinLocationSegments, leafLocationName, splitLocationSegments } from './location-tree.js';
import { normalizeEntryText } from './entry-snapshot.js';
import { editMapAsset } from './map-asset-edit.js';

const list = values => values.map(value => `'${value}'`).join(', ');
const CORE_ASSET_FIELDS = Object.freeze(['id', 'kind', 'name', 'location', 'state', 'knowledge', 'detail', 'origin']);
const MAP_SECTION_PATTERN = /\[MAP\]([\s\S]*?)\[\/MAP\]/i;

export const MAX_HOSTED_MAP_DEPTH = 3;

const MAP_DOCUMENT_KNOWN_FIELDS = new Set([
    'version', 'site', 'kind', 'threat', 'hostSite', 'hostBrief', 'areas', 'assets', 'roomPositions', 'playerMemory', 'entranceAreaId',
]);
const MAP_AREA_KNOWN_FIELDS = new Set(['id', 'name', 'knowledge', 'geometry', 'connections']);
const MAP_CONNECTION_KNOWN_FIELDS = new Set(['to', 'state', 'detail']);
const MAP_ASSET_KNOWN_FIELDS = new Set([
    'id', 'kind', 'name', 'location', 'state', 'knowledge', 'detail', 'origin', 'partyReserve', 'notEntered',
    'last_location', 'behavior', 'faction', 'owner', 'duration', 'cause', 'actor', 'changed_at', 'entity_id', 'count', 'route',
]);

function verifyBackup(databasePath, stage) {
    let verification;
    try {
        verification = new DatabaseSync(databasePath, { readOnly: true, allowExtension: false });
        const failures = verification.prepare('PRAGMA quick_check').all().filter(row => Object.values(row)[0] !== 'ok');
        if (failures.length) throw new Error('The pre-map-extension backup failed verification.');
        const columns = new Set(verification.prepare('PRAGMA table_info(map_sites)').all().map(row => row.name));
        if (!columns.size) throw new Error('The pre-map-extension backup has no map schema.');
        if (stage === 'map-document-json' && columns.has('document_json')) {
            throw new Error('The map backup is not a pre-document_json snapshot.');
        }
        if (stage === 'map-host' && columns.has('host_entry_id') && columns.has('host_area_id')) {
            throw new Error('The map backup is not a pre-host-column snapshot.');
        }
    } catch (error) {
        throw new Error(`The pre-map-extension backup is invalid: ${error.message}`);
    } finally {
        verification?.close();
    }
}

/** Add the forward-compatible envelope without discarding any existing map rows. */
function ensureRawDocumentColumn(database) {
    const columns = new Set(database.prepare('PRAGMA table_info(map_sites)').all().map(row => row.name));
    const needsRaw = !columns.has('document_json');
    const needsHost = !columns.has('host_entry_id') || !columns.has('host_area_id');
    if (!needsRaw && !needsHost) return;
    const stage = needsRaw ? 'map-document-json' : 'map-host';
    const databasePath = database.location();
    const directory = path.join(path.dirname(databasePath), 'backups', 'user-state');
    fs.mkdirSync(directory, { recursive: true });
    const destination = path.join(directory, `user-state-pre-${stage}.sqlite3`);
    if (fs.existsSync(destination)) {
        verifyBackup(destination, stage);
    } else {
        const temporary = `${destination}.tmp`;
        fs.rmSync(temporary, { force: true });
        fs.rmSync(`${temporary}-wal`, { force: true });
        fs.rmSync(`${temporary}-shm`, { force: true });
        database.exec('PRAGMA wal_checkpoint(FULL)');
        database.prepare('VACUUM INTO ?').run(temporary);
        verifyBackup(temporary, stage);
        fs.renameSync(temporary, destination);
    }
    if (needsRaw) database.exec('ALTER TABLE map_sites ADD COLUMN document_json TEXT');
}

function mergeUnknownFields(raw, normalized, knownFields) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return normalized;
    for (const [key, value] of Object.entries(raw)) {
        if (!knownFields.has(key) && !Object.hasOwn(normalized, key)) normalized[key] = value;
    }
    return normalized;
}

/** Recover extension fields that the normalized relational representation cannot store. */
function mergeRawDocument(raw, document) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return document;
    mergeUnknownFields(raw, document, MAP_DOCUMENT_KNOWN_FIELDS);
    const rawAreaList = Array.isArray(raw.areas) ? raw.areas : [];
    const rawAreaById = new Map(rawAreaList.map(area => [String(area?.id || ''), area]));
    const resolveAreaRef = ref => {
        const value = String(ref || '').trim();
        if (!value) return null;
        const rawIndex = rawAreaList.findIndex(area => String(area?.id || '') === value);
        if (rawIndex >= 0) return document.areas?.[rawIndex]?.id || null;
        const normalized = normalizeDungeonLabel(value);
        const byName = rawAreaList.map((area, index) => ({ area, index }))
            .filter(item => normalizeDungeonLabel(item.area?.name) === normalized);
        if (byName.length === 1) return document.areas?.[byName[0].index]?.id || null;
        const byNormalizedId = document.areas?.find(area => normalizeDungeonLabel(area.id) === normalized
            || normalizeDungeonLabel(area.name) === normalized);
        return byNormalizedId?.id || null;
    };
    const usedConnections = new Set();
    for (const [areaIndex, area] of (document.areas || []).entries()) {
        const rawArea = rawAreaList[areaIndex] || rawAreaById.get(String(area.id || ''));
        if (!rawArea) continue;
        mergeUnknownFields(rawArea, area, MAP_AREA_KNOWN_FIELDS);
        const rawConnections = Array.isArray(rawArea.connections) ? rawArea.connections : [];
        for (const connection of area.connections || []) {
            const candidateIndex = rawConnections.findIndex((candidate, index) => !usedConnections.has(`${areaIndex}:${index}`)
                && resolveAreaRef(typeof candidate === 'string' ? candidate : candidate?.to) === connection.to);
            if (candidateIndex < 0) continue;
            usedConnections.add(`${areaIndex}:${candidateIndex}`);
            mergeUnknownFields(rawConnections[candidateIndex], connection, MAP_CONNECTION_KNOWN_FIELDS);
        }
    }
    const rawAssetList = Array.isArray(raw.assets) ? raw.assets : [];
    const rawAssetById = new Map(rawAssetList.map(asset => [String(asset?.id || ''), asset]));
    for (const [index, asset] of (document.assets || []).entries()) {
        const rawAsset = rawAssetList[index] || rawAssetById.get(String(asset.id || ''));
        if (rawAsset) mergeUnknownFields(rawAsset, asset, MAP_ASSET_KNOWN_FIELDS);
    }
    return document;
}

export function normalizeRawMapDocument(raw, site = '') {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return mergeRawDocument(raw, normalizeDungeonMapDocument(raw, site));
}

export function mapFromLegacyExtension(extension, label = '') {
    if (!extension || typeof extension !== 'object' || Array.isArray(extension)) return null;
    const candidate = extension.document && typeof extension.document === 'object' && !Array.isArray(extension.document)
        ? extension.document : extension;
    if (Array.isArray(candidate.areas) || Array.isArray(candidate.assets)) {
        return normalizeRawMapDocument(candidate, String(candidate.siteRoot || candidate.site || label || ''));
    }
    const prose = typeof candidate.content === 'string' ? candidate.content : extension.content;
    if (typeof prose !== 'string') return null;
    return parseDungeonMapDocument(prose, String(candidate.siteRoot || candidate.site || label || '')).document;
}

/** Every table a recovery session must capture for map changes to be durable. */
export const MAP_TABLES = Object.freeze(['map_sites', 'map_areas', 'map_connections', 'map_assets']);

export function ensureMapSchema(database) {
    const existingMapTable = database.prepare('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=\'map_sites\'').get();
    if (existingMapTable) ensureRawDocumentColumn(database);
    database.exec(`
        CREATE TABLE IF NOT EXISTS map_sites (
            entry_id INTEGER PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
            version INTEGER NOT NULL CHECK (version > 0),
            site TEXT NOT NULL CHECK (length(site) > 0),
            kind TEXT NOT NULL CHECK (kind IN (${list(MAP_SITE_KINDS)})),
            threat TEXT CHECK (threat IS NULL OR threat IN (${list(MAP_SITE_THREATS)})),
            host_site TEXT,
            host_brief TEXT,
            host_entry_id INTEGER REFERENCES map_sites(entry_id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
            host_area_id TEXT,
            operation_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(operation_ids_json)),
            player_memory_json TEXT CHECK (player_memory_json IS NULL OR json_valid(player_memory_json)),
            document_json TEXT,
            CHECK ((host_site IS NULL) = (host_brief IS NULL)),
            CHECK (host_site IS NULL OR kind <> 'SETTLEMENT'),
            CHECK (host_entry_id IS NULL OR kind <> 'SETTLEMENT')
        ) STRICT;
    `);
    const columns = new Set(database.prepare('PRAGMA table_info(map_sites)').all().map(column => column.name));
    if (!columns.has('host_entry_id')) {
        database.exec('ALTER TABLE map_sites ADD COLUMN host_entry_id INTEGER REFERENCES map_sites(entry_id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED');
    }
    if (!columns.has('host_area_id')) {
        database.exec('ALTER TABLE map_sites ADD COLUMN host_area_id TEXT');
    }
    database.exec(`
        CREATE INDEX IF NOT EXISTS map_sites_host ON map_sites(host_entry_id);
        CREATE TRIGGER IF NOT EXISTS map_sites_host_validate_insert BEFORE INSERT ON map_sites
        WHEN new.host_entry_id IS NOT NULL BEGIN
            SELECT RAISE(ABORT, 'SETTLEMENT maps cannot be hosted.') WHERE new.kind = 'SETTLEMENT';
            SELECT RAISE(ABORT, 'A map cannot host itself.') WHERE new.host_entry_id = new.entry_id;
            SELECT RAISE(ABORT, 'Map hosting cycle detected.') WHERE EXISTS (
                WITH RECURSIVE anc(id, depth) AS (
                    SELECT new.host_entry_id, 2
                    UNION ALL
                    SELECT m.host_entry_id, anc.depth + 1 FROM map_sites m JOIN anc ON m.entry_id = anc.id
                    WHERE m.host_entry_id IS NOT NULL AND anc.depth <= 6 AND m.entry_id <> new.entry_id
                )
                SELECT 1 FROM anc WHERE anc.id = new.entry_id
            );
            SELECT RAISE(ABORT, 'Nested maps are limited to 3 mapped levels.') WHERE EXISTS (
                WITH RECURSIVE anc(id, depth) AS (
                    SELECT new.host_entry_id, 2
                    UNION ALL
                    SELECT m.host_entry_id, anc.depth + 1 FROM map_sites m JOIN anc ON m.entry_id = anc.id
                    WHERE m.host_entry_id IS NOT NULL AND anc.depth <= 6 AND m.entry_id <> new.entry_id
                )
                SELECT 1 FROM anc WHERE anc.depth > ${MAX_HOSTED_MAP_DEPTH}
            );
        END;
        CREATE TRIGGER IF NOT EXISTS map_sites_host_validate_update BEFORE UPDATE OF host_entry_id, kind ON map_sites
        WHEN new.host_entry_id IS NOT NULL BEGIN
            SELECT RAISE(ABORT, 'SETTLEMENT maps cannot be hosted.') WHERE new.kind = 'SETTLEMENT';
            SELECT RAISE(ABORT, 'A map cannot host itself.') WHERE new.host_entry_id = new.entry_id;
            SELECT RAISE(ABORT, 'Map hosting cycle detected.') WHERE EXISTS (
                WITH RECURSIVE anc(id, depth) AS (
                    SELECT new.host_entry_id, 2
                    UNION ALL
                    SELECT m.host_entry_id, anc.depth + 1 FROM map_sites m JOIN anc ON m.entry_id = anc.id
                    WHERE m.host_entry_id IS NOT NULL AND anc.depth <= 6 AND m.entry_id <> new.entry_id
                )
                SELECT 1 FROM anc WHERE anc.id = new.entry_id
            );
            SELECT RAISE(ABORT, 'Nested maps are limited to 3 mapped levels.') WHERE EXISTS (
                WITH RECURSIVE anc(id, depth) AS (
                    SELECT new.host_entry_id, 2
                    UNION ALL
                    SELECT m.host_entry_id, anc.depth + 1 FROM map_sites m JOIN anc ON m.entry_id = anc.id
                    WHERE m.host_entry_id IS NOT NULL AND anc.depth <= 6 AND m.entry_id <> new.entry_id
                )
                SELECT 1 FROM anc WHERE anc.depth > ${MAX_HOSTED_MAP_DEPTH}
            );
        END;
        CREATE TABLE IF NOT EXISTS map_areas (
            entry_id INTEGER NOT NULL REFERENCES map_sites(entry_id) ON DELETE CASCADE,
            area_id TEXT NOT NULL CHECK (length(area_id) > 0),
            ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
            name TEXT NOT NULL,
            knowledge TEXT NOT NULL CHECK (knowledge IN (${list(MAP_AREA_KNOWLEDGE)})),
            geometry_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(geometry_json)),
            layout_x INTEGER,
            layout_y INTEGER,
            PRIMARY KEY (entry_id, area_id),
            UNIQUE (entry_id, ordinal)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS map_connections (
            entry_id INTEGER NOT NULL,
            from_area TEXT NOT NULL,
            ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
            to_area TEXT NOT NULL,
            state TEXT NOT NULL CHECK (state IN (${list(MAP_CONNECTION_STATES)})),
            detail TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (entry_id, from_area, ordinal),
            UNIQUE (entry_id, from_area, to_area),
            CHECK (from_area <> to_area),
            FOREIGN KEY (entry_id, from_area) REFERENCES map_areas(entry_id, area_id) ON DELETE CASCADE,
            FOREIGN KEY (entry_id, to_area) REFERENCES map_areas(entry_id, area_id) ON DELETE CASCADE
        ) STRICT;
        CREATE INDEX IF NOT EXISTS map_connections_target ON map_connections(entry_id, to_area);
        CREATE TABLE IF NOT EXISTS map_assets (
            entry_id INTEGER NOT NULL REFERENCES map_sites(entry_id) ON DELETE CASCADE,
            asset_id TEXT NOT NULL CHECK (length(asset_id) > 0),
            ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
            kind TEXT NOT NULL CHECK (kind IN (${list(MAP_ASSET_KINDS)})),
            name TEXT NOT NULL,
            location TEXT,
            state TEXT NOT NULL CHECK (state IN (${list(MAP_ASSET_STATES)})),
            knowledge TEXT NOT NULL CHECK (knowledge IN (${list(MAP_ASSET_KNOWLEDGE)})),
            detail TEXT NOT NULL DEFAULT '',
            origin TEXT NOT NULL DEFAULT 'INITIAL_MAP',
            extra_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_json)),
            PRIMARY KEY (entry_id, asset_id),
            UNIQUE (entry_id, ordinal)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS map_assets_location ON map_assets(entry_id, location);
    `);
}

/** True when a Location entry owns a stored map. */
export function hasStoredMap(database, entryId) {
    return Boolean(database.prepare('SELECT 1 FROM map_sites WHERE entry_id = ?').get(entryId));
}

/** Entry row IDs (not public IDs) that own a stored map, for the given entry row IDs. */
export function mappedEntryRowIds(database, entryRowIds) {
    const ids = [...new Set((entryRowIds || []).map(Number).filter(Number.isSafeInteger))];
    if (!ids.length) return new Set();
    const marks = ids.map(() => '?').join(',');
    return new Set(database.prepare(`SELECT entry_id FROM map_sites WHERE entry_id IN (${marks})`)
        .all(...ids).map(row => Number(row.entry_id)));
}

/**
 * Rebuild the normalized v3 document from rows. When `host_entry_id` is linked,
 * `site` and `hostSite` are derived dynamically from the parent/host FK chain.
 * @returns {{ document: object, operationIds: Array<string|object>, hostEntryId: number|null, hostEntryPublicId: string|null, hostAreaId: string|null } | null}
 */
export function readStoredMap(database, entryId, { includeRaw = true } = {}) {
    const site = database.prepare('SELECT * FROM map_sites WHERE entry_id = ?').get(entryId);
    if (!site) return null;
    const connections = new Map();
    for (const row of database.prepare(`SELECT from_area, to_area, state, detail FROM map_connections
        WHERE entry_id = ? ORDER BY from_area, ordinal`).all(entryId)) {
        if (!connections.has(row.from_area)) connections.set(row.from_area, []);
        connections.get(row.from_area).push({ to: row.to_area, state: row.state, detail: row.detail });
    }
    const rows = database.prepare(`SELECT area_id, name, knowledge, geometry_json, layout_x, layout_y FROM map_areas
        WHERE entry_id = ? ORDER BY ordinal`).all(entryId);
    const areas = rows.map(row => ({
        id: row.area_id,
        name: row.name,
        knowledge: row.knowledge,
        geometry: JSON.parse(row.geometry_json),
        connections: connections.get(row.area_id) || [],
    }));
    const assets = database.prepare(`SELECT asset_id, kind, name, location, state, knowledge, detail, origin, extra_json
        FROM map_assets WHERE entry_id = ? ORDER BY ordinal`).all(entryId).map(row => ({
        id: row.asset_id,
        kind: row.kind,
        name: row.name,
        location: row.location,
        state: row.state,
        knowledge: row.knowledge,
        detail: row.detail,
        origin: row.origin,
        ...JSON.parse(row.extra_json),
    }));
    const hostEntryId = site.host_entry_id == null ? null : Number(site.host_entry_id);
    const hostAreaId = site.host_area_id || null;
    let hostEntryPublicId = null;
    let resolvedSite = site.site;
    let resolvedHostSite = site.host_site;
    if (hostEntryId != null) {
        const hostEntry = database.prepare('SELECT id, public_id, category, label, parent_id FROM entries WHERE id = ?').get(hostEntryId);
        if (hostEntry) {
            hostEntryPublicId = hostEntry.public_id;
            const hostPath = buildLocationPath(database, hostEntry) || site.host_site;
            resolvedHostSite = hostPath;
            const areaName = hostAreaId
                ? String(database.prepare('SELECT name FROM map_areas WHERE entry_id = ? AND area_id = ?').get(hostEntryId, hostAreaId)?.name || '').trim()
                : '';
            resolvedSite = joinLocationSegments([hostPath, areaName, leafLocationName(site.site)]);
        }
    }
    const document = { version: Number(site.version), site: resolvedSite, kind: site.kind, areas, assets };
    const positions = rows.filter(row => row.layout_x != null && row.layout_y != null);
    if (positions.length) document.roomPositions = Object.fromEntries(positions.map(row =>
        [row.area_id, { x: row.layout_x, y: row.layout_y }]));
    if (site.threat) document.threat = site.threat;
    if (site.player_memory_json) document.playerMemory = JSON.parse(site.player_memory_json);
    if (resolvedHostSite !== null) {
        document.hostSite = resolvedHostSite;
        document.hostBrief = site.host_brief;
    }
    const rawDocument = site.document_json ? JSON.parse(site.document_json) : null;
    if (typeof rawDocument?.entranceAreaId === 'string' && rawDocument.entranceAreaId) {
        document.entranceAreaId = rawDocument.entranceAreaId;
    }
    return { document: includeRaw ? mergeRawDocument(rawDocument, document) : document,
        operationIds: JSON.parse(site.operation_ids_json), hostEntryId, hostEntryPublicId, hostAreaId };
}

function sameJson(left, right) {
    return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function compareKnownFields(source, expected, actual, fields, path, differences, skip = new Set()) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    for (const field of fields) {
        if (skip.has(field) || !Object.hasOwn(source, field)) continue;
        if (!sameJson(expected?.[field], actual?.[field])) differences.push(`${path}.${field}`);
    }
}

function compareUnknownFields(source, actual, knownFields, path, differences) {
    if (!source || typeof source !== 'object' || Array.isArray(source) || !actual) return;
    for (const [key, value] of Object.entries(source)) {
        if (knownFields.has(key) || !Object.hasOwn(actual, key)) continue;
        if (!sameJson(value, actual[key])) differences.push(`${path}.${key}`);
    }
}

/** Return raw-envelope/relational conflicts without choosing either representation. */
export function mapStoreDivergence(database, entryId) {
    const site = database.prepare('SELECT document_json FROM map_sites WHERE entry_id=?').get(entryId);
    if (!site?.document_json) return [];
    let raw, expected, relational;
    try {
        raw = JSON.parse(site.document_json);
        expected = normalizeDungeonMapDocument(raw, raw?.site);
        relational = readStoredMap(database, entryId, { includeRaw: false }).document;
    } catch {
        return ['document'];
    }
    const differences = [];
    compareKnownFields(raw, expected, relational, ['version', 'kind', 'threat', 'roomPositions'], 'document', differences);
    compareUnknownFields(raw, relational, MAP_DOCUMENT_KNOWN_FIELDS, 'document', differences);
    if (raw && Array.isArray(raw.areas)) {
        const expectedAreas = expected.areas || [], actualAreas = relational.areas || [];
        if (expectedAreas.length !== actualAreas.length) differences.push('document.areas');
        for (const [index, area] of expectedAreas.entries()) {
            const source = raw.areas[index] || {}, actual = actualAreas[index];
            if (!actual) { differences.push(`document.areas[${index}]`); continue; }
            compareKnownFields(source, area, actual, MAP_AREA_KNOWN_FIELDS, `document.areas[${index}]`, differences);
            compareUnknownFields(source, actual, MAP_AREA_KNOWN_FIELDS, `document.areas[${index}]`, differences);
            const expectedConnections = area.connections || [], actualConnections = actual.connections || [];
            if (expectedConnections.length !== actualConnections.length) differences.push(`document.areas[${index}].connections`);
            for (const [connectionIndex, connection] of expectedConnections.entries()) {
                const sourceConnection = source.connections?.[connectionIndex], actualConnection = actualConnections[connectionIndex];
                if (!actualConnection) { differences.push(`document.areas[${index}].connections[${connectionIndex}]`); continue; }
                compareKnownFields(typeof sourceConnection === 'string' ? { to: sourceConnection } : sourceConnection,
                    connection, actualConnection, MAP_CONNECTION_KNOWN_FIELDS,
                    `document.areas[${index}].connections[${connectionIndex}]`, differences);
                compareUnknownFields(sourceConnection, actualConnection, MAP_CONNECTION_KNOWN_FIELDS,
                    `document.areas[${index}].connections[${connectionIndex}]`, differences);
            }
        }
    }
    if (raw && Array.isArray(raw.assets)) {
        const expectedAssets = expected.assets || [], actualAssets = relational.assets || [];
        if (expectedAssets.length !== actualAssets.length) differences.push('document.assets');
        for (const [index, asset] of expectedAssets.entries()) {
            const source = raw.assets[index] || {}, actual = actualAssets[index];
            if (!actual) { differences.push(`document.assets[${index}]`); continue; }
            compareKnownFields(source, asset, actual, [...MAP_ASSET_KNOWN_FIELDS].filter(field => field !== 'location'),
                `document.assets[${index}]`, differences);
            if (Object.hasOwn(source, 'location')) {
                if (actual.location !== source.location && actual.location !== asset.location) {
                    differences.push(`document.assets[${index}].location`);
                }
            } else if (!sameJson(asset.location, actual.location)) differences.push(`document.assets[${index}].location`);
            compareUnknownFields(source, actual, MAP_ASSET_KNOWN_FIELDS, `document.assets[${index}]`, differences);
        }
    }
    return differences.slice(0, 50);
}

/** Remove a stored map; child rows cascade. Returns whether a map existed. */
export function deleteStoredMap(database, entryId) {
    return Number(database.prepare('DELETE FROM map_sites WHERE entry_id = ?').run(entryId).changes) > 0;
}

function resolveHostingFromDb(database, entryId, document, hosting) {
    if (hosting && hosting.hostEntryId != null) {
        return {
            hostEntryId: Number(hosting.hostEntryId),
            hostAreaId: hosting.hostAreaId ? String(hosting.hostAreaId) : null,
        };
    }
    if (!document.hostSite) return { hostEntryId: null, hostAreaId: null };
    const existing = database.prepare('SELECT host_entry_id, host_area_id FROM map_sites WHERE entry_id = ?').get(entryId);
    let hostEntryId = null;
    let hostAreaId = hosting?.hostAreaId ? String(hosting.hostAreaId) : null;
    if (existing?.host_entry_id != null && hasStoredMap(database, Number(existing.host_entry_id))) {
        hostEntryId = Number(existing.host_entry_id);
        if (!hostAreaId && existing.host_area_id) hostAreaId = String(existing.host_area_id);
        if (hostAreaId) return { hostEntryId, hostAreaId };
    }
    const entry = database.prepare('SELECT id, lorebook_id, parent_id FROM entries WHERE id = ?').get(entryId);
    if (hostEntryId == null) {
        hostEntryId = entry?.parent_id == null ? null : Number(entry.parent_id);
        if (hostEntryId != null && !hasStoredMap(database, hostEntryId)) hostEntryId = null;
    }
    if (hostEntryId == null && entry) {
        const wanted = normalizeEntryText(document.hostSite);
        const candidates = database.prepare(`SELECT DISTINCT e.id, e.category, e.label, e.parent_id FROM map_sites m
            JOIN entries e ON e.id = m.entry_id
            LEFT JOIN scope_books sb_self ON sb_self.lorebook_id = ?
            LEFT JOIN scope_books sb_cand ON sb_cand.lorebook_id = e.lorebook_id
            WHERE e.id <> ? AND (e.lorebook_id = ? OR (sb_self.scope_id IS NOT NULL AND sb_self.scope_id = sb_cand.scope_id))`)
            .all(entry.lorebook_id, entryId, entry.lorebook_id);
        const matched = candidates.filter(candidate => normalizeEntryText(buildLocationPath(database, candidate)) === wanted
            || normalizeEntryText(candidate.label) === wanted);
        if (matched.length === 1) hostEntryId = Number(matched[0].id);
    }
    if (hostEntryId == null) return { hostEntryId: null, hostAreaId };
    if (!hostAreaId) {
        const leaf = leafLocationName(document.site);
        const asset = database.prepare(`SELECT location FROM map_assets WHERE entry_id = ?
            AND kind IN ('SUBDUNGEON', 'SUBINTERIOR', 'BUILDING', 'OBJECT')
            AND state NOT IN ('REMOVED', 'LEFT') AND lower(name) = lower(?) LIMIT 1`).get(hostEntryId, leaf);
        if (asset?.location) hostAreaId = String(asset.location);
    }
    if (!hostAreaId) {
        const segments = splitLocationSegments(document.site);
        const hostSegments = splitLocationSegments(document.hostSite);
        if (segments.length >= hostSegments.length + 2) {
            const guessedArea = segments[hostSegments.length];
            const area = database.prepare('SELECT area_id FROM map_areas WHERE entry_id = ? AND lower(name) = lower(?) LIMIT 1')
                .get(hostEntryId, guessedArea);
            if (area?.area_id) hostAreaId = String(area.area_id);
        }
    }
    return { hostEntryId, hostAreaId };
}

function assertValidHostingChain(database, entryId, kind, hostEntryId) {
    if (hostEntryId == null) return;
    if (kind === 'SETTLEMENT') throw new TypeError('SETTLEMENT maps cannot be hosted.');
    if (Number(hostEntryId) === Number(entryId)) throw new TypeError('A map cannot host itself.');
    let cursor = Number(hostEntryId);
    const seen = new Set([Number(entryId)]);
    let depth = 1;
    const readHost = database.prepare('SELECT entry_id, host_entry_id FROM map_sites WHERE entry_id = ?');
    while (cursor != null) {
        if (seen.has(cursor)) throw new TypeError('Map hosting cycle detected.');
        seen.add(cursor);
        const row = readHost.get(cursor);
        if (!row) throw new TypeError('Referenced host map does not exist.');
        depth++;
        if (depth > MAX_HOSTED_MAP_DEPTH) {
            throw new TypeError(`Nested maps are limited to ${MAX_HOSTED_MAP_DEPTH} mapped levels.`);
        }
        cursor = row.host_entry_id == null ? null : Number(row.host_entry_id);
    }
}

/**
 * Replace the stored map with a normalized document. Must be called inside the
 * caller's transaction.
 */
export function writeStoredMap(database, entryId, rawDocument, operationIds = [], hosting = null) {
    const document = normalizeDungeonMapDocument(rawDocument, rawDocument?.site);
    const resolvedHosting = document.hostSite
        ? resolveHostingFromDb(database, entryId, document, hosting)
        : { hostEntryId: hosting?.hostEntryId ?? null, hostAreaId: hosting?.hostAreaId ?? null };
    if (resolvedHosting.hostEntryId != null && document.kind !== 'SETTLEMENT') {
        assertValidHostingChain(database, entryId, document.kind, resolvedHosting.hostEntryId);
    }
    // A failed insert must never cost the existing map, with or without a caller transaction.
    database.exec('SAVEPOINT map_write');
    try {
        replaceMapRows(database, entryId, document, operationIds, resolvedHosting, rawDocument);
        database.exec('RELEASE map_write');
    } catch (error) {
        database.exec('ROLLBACK TO map_write');
        database.exec('RELEASE map_write');
        throw error;
    }
    return document;
}

function replaceMapRows(database, entryId, document, operationIds, hosting = {}, rawDocument = document) {
    const hostEntryId = hosting.hostEntryId ?? null;
    const hostAreaId = hostEntryId == null ? null : (hosting.hostAreaId || null);
    const storedSite = hostEntryId != null ? leafLocationName(document.site) : document.site;
    const storedHostSite = document.hostSite == null
        ? null
        : (hostEntryId != null ? leafLocationName(document.hostSite) : document.hostSite);
    database.prepare(`INSERT INTO map_sites(entry_id, version, site, kind, threat, host_site, host_brief,
        host_entry_id, host_area_id, operation_ids_json, player_memory_json, document_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(entry_id) DO UPDATE SET
            version = excluded.version,
            site = excluded.site,
            kind = excluded.kind,
            threat = excluded.threat,
            host_site = excluded.host_site,
            host_brief = excluded.host_brief,
            host_entry_id = excluded.host_entry_id,
            host_area_id = excluded.host_area_id,
            operation_ids_json = excluded.operation_ids_json,
            player_memory_json = excluded.player_memory_json,
            document_json = excluded.document_json`).run(
        entryId,
        Number(document.version) || DUNGEON_MAP_FORMAT_VERSION,
        storedSite,
        document.kind,
        document.threat || null,
        storedHostSite,
        storedHostSite === null ? null : document.hostBrief,
        hostEntryId,
        hostAreaId,
        JSON.stringify(operationIds || []),
        document.playerMemory ? JSON.stringify(document.playerMemory) : null,
        JSON.stringify(rawDocument ?? document),
    );
    database.prepare('DELETE FROM map_connections WHERE entry_id = ?').run(entryId);
    database.prepare('DELETE FROM map_assets WHERE entry_id = ?').run(entryId);
    database.prepare('DELETE FROM map_areas WHERE entry_id = ?').run(entryId);
    const insertArea = database.prepare(`INSERT INTO map_areas(entry_id, area_id, ordinal, name, knowledge, geometry_json, layout_x, layout_y)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    document.areas.forEach((area, ordinal) => insertArea.run(entryId, area.id, ordinal, area.name, area.knowledge,
        JSON.stringify(area.geometry || []), document.roomPositions?.[area.id]?.x ?? null, document.roomPositions?.[area.id]?.y ?? null));
    const insertConnection = database.prepare(`INSERT INTO map_connections(entry_id, from_area, ordinal, to_area, state, detail)
        VALUES (?, ?, ?, ?, ?, ?)`);
    for (const area of document.areas) {
        (area.connections || []).forEach((connection, ordinal) => insertConnection.run(entryId, area.id, ordinal,
            connection.to, connection.state, connection.detail || ''));
    }
    insertMapAssets(database, entryId, document.assets);
}

function insertMapAssets(database, entryId, assets) {
    const insertAsset = database.prepare(`INSERT INTO map_assets(entry_id, asset_id, ordinal, kind, name, location, state,
        knowledge, detail, origin, extra_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    assets.forEach((asset, ordinal) => {
        const extra = Object.fromEntries(Object.entries(asset).filter(([key]) => !CORE_ASSET_FIELDS.includes(key)));
        insertAsset.run(entryId, asset.id, ordinal, asset.kind, asset.name, asset.location ?? null, asset.state,
            asset.knowledge, asset.detail || '', asset.origin || 'INITIAL_MAP', JSON.stringify(extra));
    });
}

/** Manual edits participate in the lore commit without rewriting topology or hosting rows. */
export function editStoredMapAsset(database, entryId, edit) {
    const current = readStoredMap(database, entryId)?.document;
    if (!current) throw new TypeError('The selected entry no longer has a map.');
    const updated = preserveMapObservations(current, editMapAsset(current, edit));
    database.prepare('UPDATE map_sites SET player_memory_json = ?, document_json = ? WHERE entry_id = ?')
        .run(updated.playerMemory ? JSON.stringify(updated.playerMemory) : null, JSON.stringify(updated), entryId);
    database.prepare('DELETE FROM map_assets WHERE entry_id = ?').run(entryId);
    insertMapAssets(database, entryId, updated.assets);
    const discover = database.prepare(`UPDATE map_areas SET knowledge = 'DISCOVERED'
        WHERE entry_id = ? AND area_id = ? AND knowledge = 'UNREVEALED'`);
    for (const [index, area] of updated.areas.entries()) {
        if (area.knowledge !== current.areas[index].knowledge) discover.run(entryId, area.id);
    }
}

/** Operation-ID ledger only; does not touch the map payload. */
export function writeMapOperationIds(database, entryId, operationIds) {
    return Number(database.prepare('UPDATE map_sites SET operation_ids_json = ? WHERE entry_id = ?')
        .run(JSON.stringify(operationIds || []), entryId).changes) > 0;
}

/**
 * Import boundary: split an embedded `[MAP]…[/MAP]` section out of Location text.
 * Used for imported/legacy lorebook JSON and the startup upgrade, so stored text
 * never carries map data. The text is returned unchanged when there is no
 * complete section.
 */
export function splitEmbeddedMap(content, label, extra = {}) {
    const match = String(content ?? '').match(MAP_SECTION_PATTERN);
    if (!match) return { content, extra, map: null };
    const source = match[1].trim();
    const structuredSource = source.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    let document = null;
    if (structuredSource.startsWith('{')) {
        let raw;
        try { raw = JSON.parse(structuredSource); } catch { return { content, extra, map: null }; }
        document = normalizeRawMapDocument(raw, String(label || '').trim());
    } else {
        document = parseDungeonMapDocument(source, String(label || '').trim()).document;
    }
    if (!document) return { content, extra, map: null };
    const nextExtra = structuredClone(extra || {});
    let operationIds = [];
    if (Array.isArray(nextExtra.extensions?.multihogDungeonMapOperationIds)) {
        operationIds = nextExtra.extensions.multihogDungeonMapOperationIds;
    }
    if (nextExtra.extensions) {
        delete nextExtra.extensions.multihogDungeonMapOperationIds;
        delete nextExtra.extensions.multihogDungeonMap;
    }
    return {
        content: String(content).replace(MAP_SECTION_PATTERN, '').replace(/\n{3,}/g, '\n\n').trim(),
        extra: nextExtra,
        map: { document, operationIds },
    };
}

function splitLegacyEntryMap(row, extra) {
    if (MAP_SECTION_PATTERN.test(String(row.content || ''))) {
        return splitEmbeddedMap(row.content, row.label, extra);
    }
    if (!Object.hasOwn(extra?.extensions || {}, 'multihogDungeonMap')) return { content: row.content, extra, map: null };
    const document = mapFromLegacyExtension(extra.extensions.multihogDungeonMap, row.label);
    if (!document) return { content: row.content, extra, map: null };
    const nextExtra = structuredClone(extra);
    const operationIds = Array.isArray(nextExtra.extensions.multihogDungeonMapOperationIds)
        ? nextExtra.extensions.multihogDungeonMapOperationIds : [];
    delete nextExtra.extensions.multihogDungeonMap;
    delete nextExtra.extensions.multihogDungeonMapOperationIds;
    return { content: row.content, extra: nextExtra, map: { document, operationIds } };
}

/**
 * One-time lossless upgrade for entries that still embed `[MAP]…[/MAP]` in their
 * text or carry the earlier private map extension. Parsable maps move into
 * tables; anything unparsable is left untouched and reported, never discarded.
 */
export function upgradeEmbeddedMaps(database, now = Date.now()) {
    const issues = [];
    let upgraded = 0;
    const rows = database.prepare(`SELECT id, public_id, label, content, extra_json FROM entries
        WHERE category = 'LOC' AND (content LIKE '%[MAP]%[/MAP]%'
            OR extra_json LIKE '%multihogDungeonMap%')`).all();
    for (const row of rows) {
        let extra = {};
        let extraValid = true;
        try { extra = JSON.parse(row.extra_json || '{}'); } catch { extra = {}; extraValid = false; }
        const hasLegacyExtension = String(row.extra_json || '').includes('multihogDungeonMap');
        if (!extraValid && hasLegacyExtension && !MAP_SECTION_PATTERN.test(String(row.content || ''))) {
            issues.push({ id: row.public_id, reason: 'The legacy map extension could not be parsed.' });
            continue;
        }
        let split;
        try {
            split = splitLegacyEntryMap(row, extra);
        } catch (error) {
            issues.push({ id: row.public_id, reason: String(error?.message || error) });
            continue;
        }
        if (!split.map) {
            issues.push({ id: row.public_id, reason: 'The embedded map could not be parsed.' });
            continue;
        }
        writeStoredMap(database, row.id, split.map.document, split.map.operationIds);
        database.prepare('UPDATE entries SET content = ?, extra_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
            .run(split.content, JSON.stringify(split.extra), now, row.id);
        database.prepare(`UPDATE lorebooks SET revision = revision + 1, projection_dirty = 1, updated_at = ?
            WHERE id = (SELECT lorebook_id FROM entries WHERE id = ?)`).run(now, row.id);
        upgraded++;
    }
    if (issues.length) {
        database.prepare(`INSERT INTO lorebook_metadata(key, value) VALUES ('map-upgrade-issues', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(issues));
    }
    return { upgraded, issues };
}
