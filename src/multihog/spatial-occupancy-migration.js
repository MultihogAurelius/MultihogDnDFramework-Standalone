import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
    SPATIAL_OCCUPANCY_VERSION,
    deriveMappedBreadcrumb,
    resolveFooterLocationToCandidate,
} from '../../public/scripts/multihog/spatial-occupancy.js';
import {
    extractFooterLocation,
    inspectMappedRoomFooter,
    isOpenCountryLocation,
    normalizeDungeonLabel,
    splitLocationSegments,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { readStoredMap } from '../lorebooks/map-store.js';
import { locationRows } from '../lorebooks/spatial-world.js';
import { userStateQuickCheckFailures } from '../user-state/quick-check.js';
import {
    resolveOccupancyBreadcrumbFromDb,
    resolveScopeIdForChat,
    writeMessageOccupancy,
} from './spatial-occupancy-store.js';

export const OCCUPANCY_MIGRATION_KEY = 'spatial-occupancy-migration-v1';

function hasTable(database, name) {
    return Boolean(database.prepare(
        'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = ?',
    ).get(name));
}

function parseJson(raw, fallback = null) {
    try { return JSON.parse(raw); } catch { return fallback; }
}

/**
 * Load scoped mapped sites for legacy footer resolution.
 * Returns [] cleanly when lorebook/map tables are not yet initialized.
 */
export function loadScopedMapsForMigration(database, scopeId) {
    if (!database || !scopeId || !hasTable(database, 'map_sites') || !hasTable(database, 'entries') || !hasTable(database, 'scope_books')) {
        return [];
    }
    const rows = database.prepare(`SELECT e.id AS row_id, e.public_id, e.label
        FROM map_sites m
        JOIN entries e ON e.id = m.entry_id
        JOIN scope_books sb ON sb.lorebook_id = e.lorebook_id
        WHERE sb.scope_id = ? AND e.category = 'LOC'
        AND COALESCE(json_type(e.extra_json, '$.extensions.rpgSkeleton'), '') <> 'true'
        ORDER BY e.id`).all(scopeId);
    const sites = [];
    for (const row of rows) {
        const stored = readStoredMap(database, row.row_id);
        if (!stored?.document) continue;
        sites.push({
            entryId: row.public_id,
            hostEntryId: stored.hostEntryPublicId,
            hostAreaId: stored.hostAreaId,
            siteRoot: stored.document.site || row.label,
            document: stored.document,
        });
    }
    return sites;
}

function loadLocRowsSafe(database, scopeId) {
    if (!database || !scopeId || !hasTable(database, 'entries') || !hasTable(database, 'scope_books')) return [];
    try {
        return locationRows(database, scopeId);
    } catch {
        return [];
    }
}

export function resolveOpenCountryTerritoryId(footerText, locRows = []) {
    const baseSegments = splitLocationSegments(footerText).filter(part => part && !/^\[open\]$/i.test(part));
    if (!baseSegments.length || !Array.isArray(locRows) || !locRows.length) return null;
    for (let i = baseSegments.length - 1; i >= 0; i--) {
        const targetNorm = normalizeDungeonLabel(baseSegments[i]);
        const matches = locRows.filter(row => row.tier === 'T1' && normalizeDungeonLabel(row.label) === targetNorm);
        if (matches.length === 1) return matches[0].id;
    }
    return null;
}

/**
 * Resolve a legacy or seeded/edited textual Location footer without guessing.
 * Returns:
 * - `{ status: 'none' }` when empty
 * - `{ status: 'resolved', occupancy }` when unambiguous
 * - `{ status: 'ambiguous', issueCode, details }` when ambiguous/conflicting
 */
export function resolveLegacyFooterToOccupancy(database, {
    scopeId,
    footerText,
    mapsList = null,
    locRows = null,
    source = 'legacy_migration',
    reconciliation = 'legacy-migrated',
} = {}) {
    const rawLocation = String(footerText || '').trim();
    if (!rawLocation) return { status: 'none' };

    const loadedLocs = locRows ?? loadLocRowsSafe(database, scopeId);
    if (isOpenCountryLocation(rawLocation)) {
        const breadcrumbSnapshot = splitLocationSegments(rawLocation)
            .filter(part => part && !/^\[open\]$/i.test(part));
        const territoryId = resolveOpenCountryTerritoryId(rawLocation, loadedLocs);
        return {
            status: 'resolved',
            occupancy: {
                version: SPATIAL_OCCUPANCY_VERSION,
                kind: 'open_country',
                siteId: null,
                areaId: null,
                territoryId,
                breadcrumbSnapshot,
                source,
                reconciliation,
            },
        };
    }

    const maps = mapsList ?? loadScopedMapsForMigration(database, scopeId);
    if (maps.length) {
        const mapsRecord = Object.fromEntries(maps.map(site => [site.entryId, site]));
        const inspection = inspectMappedRoomFooter(mapsRecord, `(Location: ${rawLocation})`);
        if (inspection.decision === 'ambiguous-site'
            || inspection.decision === 'host-gateway-conflict'
            || (inspection.decision === 'correction-required' && !inspection.repair?.namedRoom)) {
            return {
                status: 'ambiguous',
                issueCode: inspection.decision === 'correction-required' ? 'ambiguous-mapped-room' : inspection.decision,
                details: {
                    rawLocation,
                    siteId: inspection.siteId || null,
                    rooms: inspection.repair?.rooms || [],
                },
            };
        }
    }

    const candidate = resolveFooterLocationToCandidate(maps, rawLocation);
    if (!candidate) return { status: 'none' };

    if (candidate.kind === 'mapped') {
        const dbCrumbs = database && scopeId
            ? resolveOccupancyBreadcrumbFromDb(database, scopeId, {
                kind: 'mapped',
                siteId: candidate.siteId,
                areaId: candidate.areaId,
            })
            : null;
        const breadcrumbSnapshot = dbCrumbs?.length
            ? dbCrumbs
            : (deriveMappedBreadcrumb(maps, candidate.siteId, candidate.areaId) || [candidate.siteId, candidate.areaId]);
        return {
            status: 'resolved',
            occupancy: {
                version: SPATIAL_OCCUPANCY_VERSION,
                kind: 'mapped',
                siteId: candidate.siteId,
                areaId: candidate.areaId,
                breadcrumbSnapshot,
                source,
                reconciliation,
            },
        };
    }

    return {
        status: 'resolved',
        occupancy: {
            version: SPATIAL_OCCUPANCY_VERSION,
            kind: 'unmapped',
            siteId: null,
            areaId: null,
            label: candidate.label || rawLocation,
            parentSiteId: candidate.parentSiteId || null,
            breadcrumbSnapshot: candidate.breadcrumbSnapshot?.length
                ? candidate.breadcrumbSnapshot
                : splitLocationSegments(rawLocation),
            source,
            reconciliation,
        },
    };
}

function createVerifiedBackup(database, userRoot) {
    const directory = path.join(userRoot, 'backups', 'user-state');
    fs.mkdirSync(directory, { recursive: true });
    const suffix = database.location()?.endsWith('.recovering') ? '-recovery' : '';
    const backup = path.join(directory, `pre-spatial-occupancy${suffix}.sqlite3`);
    const temporary = `${backup}.tmp`;
    fs.rmSync(temporary, { force: true });
    database.prepare('VACUUM INTO ?').run(temporary);
    const copy = new DatabaseSync(temporary, { readOnly: true, allowExtension: false });
    try {
        const failures = userStateQuickCheckFailures(copy);
        if (failures.length) {
            throw new Error(`Spatial occupancy backup failed verification: ${JSON.stringify(failures)}`);
        }
    } finally {
        copy.close();
    }
    fs.renameSync(temporary, backup);
    return backup;
}

/**
 * One-time, verified migration for legacy chats lacking `multihog_message_occupancy` rows.
 * - Unambiguous footers migrate into versioned occupancy facts.
 * - Ambiguous footers write `kind: 'uncertain'` AND preserve evidence in `multihog_migration_issues`
 *   so consumers never silently fall back past an ambiguous message to an older footer.
 */
export function migrateLegacySpatialOccupancy(database, userRoot) {
    if (!database || !hasTable(database, 'app_metadata')) {
        return { skipped: 'missing_metadata', migrated: 0, ambiguous: 0, backedUp: false };
    }
    if (database.prepare('SELECT 1 FROM app_metadata WHERE key = ?').get(OCCUPANCY_MIGRATION_KEY)) {
        return { skipped: 'already_done', migrated: 0, ambiguous: 0, backedUp: false };
    }
    if (!hasTable(database, 'chat_messages')
        || !hasTable(database, 'multihog_message_variants')
        || !hasTable(database, 'multihog_message_occupancy')) {
        return { skipped: 'missing_tables', migrated: 0, ambiguous: 0, backedUp: false };
    }

    const rows = database.prepare(`SELECT v.chat_id, v.message_id, v.id AS variant_id, v.payload_json
        FROM multihog_message_variants v
        JOIN chat_messages m ON m.message_id = v.message_id
        LEFT JOIN multihog_message_occupancy o
            ON o.message_id = v.message_id AND o.variant_id = v.id
        WHERE o.message_id IS NULL
        ORDER BY v.chat_id, m.ordinal, v.created_at`).all();

    const candidates = [];
    for (const row of rows) {
        const payload = parseJson(row.payload_json, null);
        if (!payload || payload.is_user || payload.is_system) continue;
        const footerText = extractFooterLocation(payload.mes || payload.content || '');
        if (!footerText) continue;
        candidates.push({
            chatId: row.chat_id,
            messageId: row.message_id,
            variantId: row.variant_id,
            footerText,
        });
    }

    if (!candidates.length) {
        database.exec('BEGIN IMMEDIATE');
        try {
            database.prepare(`INSERT INTO app_metadata(key, value) VALUES (?, 'done')
                ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(OCCUPANCY_MIGRATION_KEY);
            database.exec('COMMIT');
        } catch (error) {
            database.exec('ROLLBACK');
            throw error;
        }
        return { migrated: 0, ambiguous: 0, backedUp: false };
    }

    const backupPath = createVerifiedBackup(database, userRoot);
    const hasIssuesTable = hasTable(database, 'multihog_migration_issues');
    const byChat = new Map();
    for (const item of candidates) {
        if (!byChat.has(item.chatId)) byChat.set(item.chatId, []);
        byChat.get(item.chatId).push(item);
    }

    let migrated = 0;
    let ambiguous = 0;
    const now = Date.now();
    database.exec('BEGIN IMMEDIATE');
    try {
        const insertIssue = hasIssuesTable
            ? database.prepare(`INSERT INTO multihog_migration_issues(
                id, migration_key, chat_id, message_id, variant_id, issue_code, raw_value, details_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            : null;
        for (const [chatId, items] of byChat.entries()) {
            const scopeId = resolveScopeIdForChat(database, chatId);
            const mapsList = loadScopedMapsForMigration(database, scopeId);
            const locRows = loadLocRowsSafe(database, scopeId);
            for (const item of items) {
                const resolved = resolveLegacyFooterToOccupancy(database, {
                    scopeId,
                    footerText: item.footerText,
                    mapsList,
                    locRows,
                    source: 'legacy_migration',
                    reconciliation: 'legacy-migrated',
                });
                if (resolved.status === 'resolved') {
                    writeMessageOccupancy(database, {
                        chatId,
                        messageId: item.messageId,
                        variantId: item.variantId,
                        occupancy: resolved.occupancy,
                        now,
                    });
                    migrated++;
                } else if (resolved.status === 'ambiguous') {
                    writeMessageOccupancy(database, {
                        chatId,
                        messageId: item.messageId,
                        variantId: item.variantId,
                        occupancy: {
                            version: SPATIAL_OCCUPANCY_VERSION,
                            kind: 'uncertain',
                            siteId: null,
                            areaId: null,
                            reason: `legacy-ambiguous:${resolved.issueCode}`,
                            priorOccupancy: null,
                            source: 'legacy_migration',
                            reconciliation: 'legacy-ambiguous',
                        },
                        now,
                    });
                    insertIssue?.run(
                        crypto.randomUUID(),
                        OCCUPANCY_MIGRATION_KEY,
                        chatId,
                        item.messageId,
                        item.variantId,
                        resolved.issueCode,
                        item.footerText,
                        JSON.stringify(resolved.details || {}),
                        now,
                    );
                    ambiguous++;
                }
            }
        }
        database.prepare(`INSERT INTO app_metadata(key, value) VALUES (?, 'done')
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(OCCUPANCY_MIGRATION_KEY);
        database.exec('COMMIT');
    } catch (error) {
        database.exec('ROLLBACK');
        throw error;
    }

    return { migrated, ambiguous, backedUp: true, backupPath };
}
