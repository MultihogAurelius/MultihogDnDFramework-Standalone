import crypto from 'node:crypto';
import { DOCUMENT_TYPES } from '../app-state/document-types.js';
import { locationRows } from '../lorebooks/spatial-world.js';
import { snapshotEntryRow } from '../lorebooks/entry-snapshot.js';
import { mapStoreDivergence } from '../lorebooks/map-store.js';
import { extractCurrentTimeStr } from '../../public/scripts/extensions/multihog/memo-processor.js';
import {
    WORLD_LIBRARY_FORMAT,
    WORLD_LIBRARY_VERSION,
    validateWorldLibraryPackage,
    validateWorldTransfer,
    sanitizeWorldLibraryPackage,
    parseWorldLibraryClock,
    worldLibrarySummary,
    auditWorldLibraryEntrances,
} from '../../public/scripts/multihog/world-library-package.js';
import { MultihogStateError, MultihogRevisionConflictError } from './errors.js';
import { installLibraryWorld } from './world-library-install.js';
import { createBlankWorldLibrary } from './world-library-create.js';

const TYPE = DOCUMENT_TYPES.WORLD_LIBRARY;
const WORLD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCHEDULER_FIELDS = [
    'mapEvolutionTickScope', 'mapEvolutionTickCount', 'mapEvolutionTickRandomize',
    'mapEvolutionLastFiredBySite', 'mapEvolutionNextDueBySite', 'mapEvolutionIntervalHoursBySite',
    'use24hTime', 'useDdMmYyFormat', 'initialDate', 'initialTime',
];
const GLOBAL_WORLD_FIELDS = [
    'mapEvolutionEnabled', 'mapEvolutionIntervalHours', 'mapEvolutionOnSiteIntervalHours',
    'mapEvolutionOnSiteIntervalMinutes', 'mapEvolutionOnSitePreset',
];
const MAP_FIELDS = ['mapEvolutionJourneys', 'mapEvolutionSelectedSiteIds'];

function pick(source, fields) {
    return Object.fromEntries(fields.filter(field => Object.hasOwn(source || {}, field)).map(field => [field, structuredClone(source[field])]));
}

function failure(message, code = 'WORLD_LIBRARY_ERROR', status = 400, details) {
    return new MultihogStateError(message, code, status, details);
}

function invalidLibrary(error) {
    if (error instanceof MultihogStateError) return error;
    const code = error?.code || 'INVALID_WORLD_LIBRARY';
    return failure(error?.message || 'Invalid world library package.', code,
        code === 'UNSAFE_WORLD_REFERENCE' ? 409 : 400, { cause: error?.code });
}

function requiredMutationId(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 256) {
        throw failure('A bounded mutation ID is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    return value;
}

function requiredTitle(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 120) {
        throw failure('Choose a world name between 1 and 120 characters.', 'INVALID_WORLD_NAME', 400);
    }
    return value.trim();
}

function requiredWorldId(value) {
    const id = String(value || '');
    if (!WORLD_ID_PATTERN.test(id)) throw failure('A valid saved-world UUID is required.', 'INVALID_WORLD_ID', 400);
    return id;
}

function readTransaction(database, callback) {
    const own = !database.isTransaction;
    if (own) database.exec('BEGIN');
    try {
        const result = callback();
        if (own) database.exec('COMMIT');
        return result;
    } catch (error) {
        if (own && database.isTransaction) database.exec('ROLLBACK');
        throw error;
    }
}

function checkRevision(expected, actual, label) {
    if (expected !== undefined && Number(expected) !== Number(actual)) {
        throw new MultihogRevisionConflictError(Number(expected), Number(actual), `${label} changed during the world export.`);
    }
}

function validateExpectedRevisions(expected) {
    if (!expected || typeof expected !== 'object' || Array.isArray(expected)) {
        throw failure('Expected world revisions must be an object.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    for (const key of ['chatRevision', 'scopeRevision', 'globalRevision']) {
        if (expected[key] !== undefined && (!Number.isInteger(expected[key]) || expected[key] < 0)) {
            throw failure(`Invalid expected ${key}.`, 'REVISION_CONTRACT_REQUIRED', 428);
        }
    }
    const components = expected.componentRevisions;
    if (components !== undefined) {
        if (!components || typeof components !== 'object' || Array.isArray(components)) {
            throw failure('Expected component revisions must be an object.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        for (const [name, revision] of Object.entries(components)) {
            if (!['global-config', 'campaign-config', 'scheduler', 'map', 'tracker'].includes(name)
                || !Number.isInteger(revision) || revision < 0) {
                throw failure(`Invalid expected revision for ${name}.`, 'REVISION_CONTRACT_REQUIRED', 428);
            }
        }
    }
    const books = expected.bookRevisions;
    if (books !== undefined) {
        if (!books || typeof books !== 'object' || Array.isArray(books)) {
            throw failure('Expected book revisions must be an object.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        for (const [name, revision] of Object.entries(books)) {
            if (!name || !Number.isInteger(revision) || revision < 0) {
                throw failure(`Invalid expected revision for lorebook ${name}.`, 'REVISION_CONTRACT_REQUIRED', 428);
            }
        }
    }
}

function fullRows(database, scopeId) {
    return locationRows(database, scopeId).filter(row => ['T1', 'T2', 'T3'].includes(String(row.tier || '').toUpperCase())).map(row => {
        const full = database.prepare(`SELECT e.*, b.name AS book,
            (SELECT count(*) FROM scope_books other WHERE other.lorebook_id=e.lorebook_id) AS book_scope_count,
            parent.id AS parent_row_id, parent.public_id AS parent_public_id,
            map.host_entry_id AS host_entry_id, host.id AS host_row_id, host.public_id AS host_public_id
            FROM entries e JOIN lorebooks b ON b.id=e.lorebook_id
            LEFT JOIN entries parent ON parent.id=e.parent_id
            LEFT JOIN map_sites map ON map.entry_id=e.id
            LEFT JOIN entries host ON host.id=map.host_entry_id
            WHERE e.public_id=? COLLATE NOCASE`).get(row.id);
        if (!full) throw failure(`Location ${row.id} disappeared while reading the world.`, 'WORLD_SNAPSHOT_CONFLICT', 409);
        if (full.parent_id != null && full.parent_row_id == null) {
            throw failure(`Location ${row.id} has a dangling parent foreign key.`, 'UNSAFE_WORLD_REFERENCE', 409, { locationId: row.id });
        }
        if (full.host_entry_id != null && full.host_row_id == null) {
            throw failure(`Location ${row.id} has a dangling map-host foreign key.`, 'UNSAFE_WORLD_REFERENCE', 409, { locationId: row.id });
        }
        const divergence = mapStoreDivergence(database, Number(full.id));
        if (divergence.length) {
            throw failure(`Location ${row.id} has conflicting raw and relational map state.`, 'UNSAFE_WORLD_REFERENCE', 409,
                { locationId: row.id, fields: divergence });
        }
        const snapshot = snapshotEntryRow(database, full, full.book);
        return snapshot.role === 'lore' ? { row, snapshot, shared: Number(full.book_scope_count) !== 1 } : null;
    }).filter(Boolean);
}

function selectWorldLocations(entries, spatial, instructions, journeys, selectedSiteIds = [], scheduler = {}) {
    const byId = new Map(entries.map(entry => [entry.snapshot.publicId, entry]));
    const selected = new Set(), visiting = new Set();
    const add = id => {
        if (id == null) return;
        const entry = byId.get(id);
        if (!entry) throw failure(`World reference ${id} is outside the authoritative location scope.`, 'UNSAFE_WORLD_REFERENCE', 409, { locationId: id });
        if (selected.has(id)) return;
        if (visiting.has(id)) throw failure(`Circular location or map-host reference at ${id}.`, 'UNSAFE_WORLD_REFERENCE', 409, { locationId: id });
        visiting.add(id);
        add(entry.snapshot.parentPublicId);
        add(entry.snapshot.map?.hostEntryPublicId);
        visiting.delete(id);
        selected.add(id);
    };
    // A campaign's own location books are the world catalog, including roots
    // and children that have not been placed or given a local map yet.
    for (const entry of entries) if (!entry.shared) add(entry.snapshot.publicId);
    for (const id of [...Object.keys(spatial.territories || {}), ...Object.keys(spatial.sites || {})]) add(id);
    for (const route of spatial.routes || []) {
        add(route.from);
        add(route.to);
    }
    for (const id of Object.keys(instructions?.sites || {})) add(id);
    for (const id of selectedSiteIds || []) add(id);
    for (const field of ['mapEvolutionLastFiredBySite', 'mapEvolutionNextDueBySite', 'mapEvolutionIntervalHoursBySite']) {
        for (const id of Object.keys(scheduler[field] || {})) add(id);
    }
    for (const journey of journeys || []) {
        add(journey.fromSiteId);
        add(journey.toSiteId);
    }
    // Shared books contribute only records related to the world graph. Owned
    // books have already contributed their complete catalog above.
    let changed = true;
    while (changed) {
        changed = false;
        for (const entry of entries) {
            const id = entry.snapshot.publicId;
            if (selected.has(id)) continue;
            const related = selected.has(entry.snapshot.parentPublicId)
                || (entry.snapshot.map?.hostEntryPublicId && selected.has(entry.snapshot.map.hostEntryPublicId));
            if (related) {
                add(id);
                changed = true;
            }
        }
    }
    return entries.filter(entry => selected.has(entry.snapshot.publicId)).map(entry => {
        const snapshot = entry.snapshot;
        const primary = snapshot.keywords.filter(keyword => Number(keyword.kind) === 0)
            .sort((a, b) => Number(a.ordinal) - Number(b.ordinal)).map(keyword => keyword.value);
        const secondary = snapshot.keywords.filter(keyword => Number(keyword.kind) === 1)
            .sort((a, b) => Number(a.ordinal) - Number(b.ordinal)).map(keyword => keyword.value);
        return {
            key: snapshot.publicId,
            category: 'LOC',
            role: snapshot.role,
            label: snapshot.label,
            parentKey: snapshot.parentPublicId,
            keywords: { primary, secondary },
            fields: snapshot.fields,
            extra: JSON.parse(snapshot.extraJson || '{}'),
            map: snapshot.map ? {
                document: snapshot.map.document,
                operationIds: snapshot.map.operationIds,
                ...(snapshot.map.hostEntryPublicId ? { hostKey: snapshot.map.hostEntryPublicId } : {}),
                ...(snapshot.map.hostAreaId ? { hostAreaId: snapshot.map.hostAreaId } : {}),
            } : null,
        };
    }).sort((a, b) => {
        const depth = key => {
            let result = 0, current = key, seen = new Set();
            while (current && !seen.has(current)) {
                seen.add(current);
                result++;
                current = byId.get(current)?.snapshot.parentPublicId;
            }
            return result;
        };
        return depth(a.key) - depth(b.key) || a.key.localeCompare(b.key);
    });
}

function assertWorldScopeOwnership(database, chatId, scopeId, { worldScope = false } = {}) {
    const configs = database.prepare(`SELECT scope_id, payload FROM multihog_components
        WHERE scope_type='campaign' AND component_name='campaign-config'`).all();
    const owners = configs.filter(row => {
        try {
            return String(JSON.parse(row.payload || '{}').lorebookScopeId || row.scope_id) === scopeId;
        } catch {
            return false;
        }
    }).map(row => row.scope_id);
    const otherOwner = owners.find(owner => owner !== chatId);
    const otherChatScope = scopeId !== chatId && database.prepare('SELECT 1 FROM chats WHERE id=?').get(scopeId);
    if (otherOwner || otherChatScope || (worldScope && !owners.includes(chatId))
        || (scopeId !== chatId && !owners.includes(chatId))) {
        throw failure('The campaign world scope is not exclusively owned by the loaded chat.',
            'WORLD_SCOPE_OWNERSHIP_REQUIRED', 409, { scopeId });
    }
}

function assertSafeSimulationState({ database, scopeId, scheduler, map, tracker }) {
    const travel = tracker.value.partyTravel;
    if (travel?.scopeId === scopeId && travel.contact) {
        throw failure('The active party contact cannot be separated from the world journey.', 'UNSAFE_WORLD_REFERENCE', 409,
            { journeyId: travel.contact.journeyId || null });
    }
    if (scheduler.value.mapEvolutionTickScope === 'active') {
        throw failure('The active-site evolution scope depends on a loaded chat.', 'WORLD_CHAT_DEPENDENT_STATE', 409,
            { field: 'mapEvolutionTickScope' });
    }
    const applications = map.value.mapEvolutionWorldReportApplications || {};
    if (Object.keys(applications).length) {
        throw failure('World report application markers require their chronicle reports.', 'WORLD_REPORT_STATE_UNSUPPORTED', 409,
            { sites: Object.keys(applications) });
    }
    for (const [siteId, threads] of Object.entries(map.value.mapEvolutionThreadsBySite || {})) {
        const open = (Array.isArray(threads) ? threads : []).find(thread => String(thread?.status || 'open').toLowerCase() === 'open');
        if (open) {
            throw failure('An open evolution thread needs author review before export.', 'UNSAFE_WORLD_REFERENCE', 409,
                { siteId, threadId: open.id || null });
        }
    }
    const reports = database.prepare(`SELECT e.public_id, e.extra_json FROM entries e
        JOIN scope_books s ON s.lorebook_id=e.lorebook_id
        WHERE s.scope_id=? AND json_type(e.extra_json, '$.extensions.rpgWorldProgression')='object'`).all(scopeId);
    const pending = reports.filter(row => {
        try {
            const metadata = JSON.parse(row.extra_json || '{}').extensions?.rpgWorldProgression;
            return metadata?.consolidated !== true;
        } catch {
            return true;
        }
    });
    if (pending.length) {
        throw failure('Pending WORLD reports contain chronicle prose and cannot be exported as world state.',
            'WORLD_REPORT_STATE_UNSUPPORTED', 409, { reportIds: pending.map(row => row.public_id) });
    }
    const progression = scheduler.value;
    const nonDefault = (progression.worldProgressionLocationLastAdvanced && Object.keys(progression.worldProgressionLocationLastAdvanced).length)
        || (progression.worldProgressionLastFiredAtMinutes != null && Number.isFinite(Number(progression.worldProgressionLastFiredAtMinutes))
            && Number(progression.worldProgressionLastFiredAtMinutes) >= 0)
        || (progression.worldProgressionNextDueAtMinutes != null && Number.isFinite(Number(progression.worldProgressionNextDueAtMinutes))
            && Number(progression.worldProgressionNextDueAtMinutes) >= 0);
    if (nonDefault) {
        throw failure('World-progression scheduling depends on excluded report history.', 'WORLD_REPORT_STATE_UNSUPPORTED', 409);
    }
}

function component(repository, chatId, name, database) {
    return repository.getStoredComponent('campaign', chatId, name, database ? { database } : {});
}

/** Capture all authoritative components in one SQLite read snapshot. */
export function captureCampaignWorld({ repository, chatId = null, scopeId: requestedScopeId = null, worldScope = false,
    expected = {}, database = repository.database }) {
    return readTransaction(database, () => {
        const scopeKey = worldScope ? requestedScopeId : chatId;
        let chat = null;
        if (worldScope) {
            const world = database.prepare('SELECT id FROM multihog_world_simulations WHERE id=?').get(scopeKey);
            if (!world) throw failure('Independent world simulation not found.', 'WORLD_SIMULATION_NOT_FOUND', 404);
        } else {
            chat = database.prepare('SELECT id, revision, display_name FROM chats WHERE id=? AND deleted_at IS NULL').get(chatId);
            if (!chat) throw failure('Open an existing campaign before exporting its world.', 'CHAT_NOT_FOUND', 404);
            checkRevision(expected.chatRevision, chat.revision, 'Campaign');
        }
        const global = repository.getStoredComponent('global', 'current', 'global-config', { database });
        const config = component(repository, scopeKey, 'campaign-config', database);
        const scheduler = component(repository, scopeKey, 'scheduler', database);
        const map = component(repository, scopeKey, 'map', database);
        const tracker = component(repository, scopeKey, 'tracker', database);
        const scopeId = config.value.lorebookScopeId || scopeKey;
        if (worldScope && scopeId !== scopeKey) {
            throw failure('The independent world scope was retargeted.', 'WORLD_SCOPE_OWNERSHIP_REQUIRED', 409, { scopeId });
        }
        assertWorldScopeOwnership(database, worldScope ? scopeKey : chatId, scopeId, { worldScope });
        const scopeRow = database.prepare('SELECT state_json, revision FROM scope_state WHERE scope_id=?').get(scopeId);
        const scope = scopeRow ? { value: JSON.parse(scopeRow.state_json), revision: Number(scopeRow.revision) } : { value: {}, revision: 0 };
        checkRevision(expected.scopeRevision, scope.revision, 'World scope');
        checkRevision(expected.globalRevision, global.revision, 'Global configuration');
        for (const [name, value] of Object.entries(expected.componentRevisions || {})) {
            const actual = { 'global-config': global, 'campaign-config': config, scheduler, map, tracker }[name]?.revision;
            checkRevision(value, actual, name);
        }
        const spatial = scope.value.spatial;
        if (!spatial || typeof spatial !== 'object') throw failure('This campaign has no active world map to export.', 'WORLD_MAP_REQUIRED', 409);
        const currentMemo = String(tracker.value.currentMemo || '');
        const timeBlock = currentMemo.match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i)?.[1] || '';
        const timeLines = timeBlock.split('\n').map(line => line.trim()).filter(Boolean);
        const clockLines = timeLines.filter(line => !/^last\s+rest:/i.test(line));
        const clockLabel = clockLines.length === 1 ? extractCurrentTimeStr(timeBlock) : '';
        const clockMinutes = parseWorldLibraryClock(clockLabel);
        if (clockMinutes === null) throw failure('Set a valid campaign clock before exporting the world.', 'WORLD_CLOCK_REQUIRED', 409);
        const journeys = Array.isArray(map.value.mapEvolutionJourneys) ? map.value.mapEvolutionJourneys : [];
        const capturedMap = pick(map.value, MAP_FIELDS);
        // These two collections have explicit empty defaults in state hydration.
        // Materialize them at the capture boundary so the saved package is
        // complete without inventing any non-default simulation state.
        for (const field of MAP_FIELDS) if (!Object.hasOwn(capturedMap, field)) capturedMap[field] = [];
        assertSafeSimulationState({ database, scopeId, scheduler, map, tracker });
        const entries = fullRows(database, scopeId);
        const locations = selectWorldLocations(entries, spatial, config.value.worldInstructions, journeys,
            map.value.mapEvolutionSelectedSiteIds, scheduler.value);
        const books = database.prepare(`SELECT b.name, b.revision FROM scope_books s JOIN lorebooks b ON b.id=s.lorebook_id
            WHERE s.scope_id=? ORDER BY b.id`).all(scopeId);
        const actualBookRevisions = Object.fromEntries(books.map(book => [book.name, Number(book.revision)]));
        if (expected.bookRevisions !== undefined) {
            const names = new Set([...Object.keys(expected.bookRevisions), ...Object.keys(actualBookRevisions)]);
            for (const name of names) {
                const expectedHas = Object.hasOwn(expected.bookRevisions, name), actualHas = Object.hasOwn(actualBookRevisions, name);
                if (!expectedHas || !actualHas || Number(expected.bookRevisions[name]) !== Number(actualBookRevisions[name])) {
                    throw new MultihogRevisionConflictError(expectedHas ? Number(expected.bookRevisions[name]) : 0,
                        actualHas ? Number(actualBookRevisions[name]) : 0, `Lorebook ${name} changed during the world export.`);
                }
            }
        }
        return {
            chatId: worldScope ? null : chatId,
            scopeId,
            source: {
                ...(chat ? { chatRevision: Number(chat.revision) } : {}), scopeRevision: scope.revision,
                componentRevisions: Object.fromEntries([global, config, scheduler, map, tracker].map(item => [item.component, item.revision])),
                bookRevisions: Object.fromEntries(books.map(book => [book.name, Number(book.revision)])),
            },
            geography: {
                worldId: spatial.worldId || crypto.randomUUID(), initialized: Boolean(spatial.initialized),
                territories: structuredClone(spatial.territories || {}), sites: structuredClone(spatial.sites || {}),
                routes: structuredClone(spatial.routes || []),
            },
            locations,
            simulation: {
                clock: { label: clockLabel, minutes: clockMinutes },
                scheduler: { ...pick(global.value, GLOBAL_WORLD_FIELDS), ...pick(scheduler.value, SCHEDULER_FIELDS) },
                map: capturedMap,
                campaignConfig: {
                    ...(config.value.worldInstructions ? { worldInstructions: structuredClone(config.value.worldInstructions) } : {}),
                    ...(config.value.mapEvolutionCurveballs !== undefined ? { mapEvolutionCurveballs: structuredClone(config.value.mapEvolutionCurveballs) } : {}),
                    ...(config.value.syspromptModules ? { syspromptModules: structuredClone(config.value.syspromptModules) } : {}),
                },
            },
        };
    });
}

function storedWorld(document) {
    if (!document) throw failure('Saved world not found.', 'WORLD_NOT_FOUND', 404);
    const world = validateWorldLibraryPackage(document.value);
    return { document, world: { ...world, revision: Number(document.revision) } };
}

export function listWorldLibrary(app) {
    return app.listDocuments(TYPE).map(document => {
        const { world } = storedWorld(document);
        return { ...worldLibrarySummary(world), revision: Number(document.revision), updatedAt: Number(document.updatedAt) };
    });
}

export function getWorldLibrary(app, worldId, { expectedRevision } = {}) {
    const id = requiredWorldId(worldId);
    if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || expectedRevision < 1)) {
        throw failure('A saved-world revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    const { document, world } = storedWorld(app.getDocument(TYPE, id));
    if (expectedRevision !== undefined && Number(expectedRevision) !== Number(document.revision)) {
        throw new MultihogRevisionConflictError(Number(expectedRevision), Number(document.revision), 'The saved world changed.');
    }
    return { world, revision: Number(document.revision), checksum: document.checksum, updatedAt: Number(document.updatedAt) };
}

function newWorldRecord({ title, source, worldId = crypto.randomUUID(), now = Date.now() }) {
    return {
        format: WORLD_LIBRARY_FORMAT,
        version: WORLD_LIBRARY_VERSION,
        id: worldId,
        revision: 1,
        title: requiredTitle(title),
        createdAt: now,
        updatedAt: now,
        geography: source.geography,
        locations: source.locations,
        simulation: source.simulation,
    };
}

function saveWorldOperation(app, { mutationId, request, prepare }) {
    requiredMutationId(mutationId);
    return app.commitDocumentPrepared({ type: TYPE, mutationId, request, expectedRevision: 0, prepare: () => {
        const plan = prepare();
        const now = Date.now();
        const source = { ...plan.source, geography: { ...plan.source.geography, worldId: crypto.randomUUID() } };
        const record = newWorldRecord({ title: plan.title, source, worldId: crypto.randomUUID(), now });
        const world = validateWorldLibraryPackage(plan.sanitize === false ? record
            : sanitizeWorldLibraryPackage(record, {
                sourceChatId: plan.sourceChatId || '',
                preserveKnowledge: Boolean(plan.preserveKnowledge),
            }));
        return { key: world.id, value: world, expectedRevision: 0, response: base => ({
            ...base, world: { ...world, revision: base.revision },
            summary: worldLibrarySummary({ ...world, revision: base.revision }), ...(plan.responseExtra || {}),
        }) };
    } });
}

export function exportCampaignWorld({ app, repository, chatId, title, mutationId, expected = {}, validateSource = null }) {
    validateExpectedRevisions(expected);
    requiredMutationId(mutationId);
    const nextTitle = requiredTitle(title);
    return saveWorldOperation(app, {
        mutationId,
        request: { action: 'world.export', chatId, title: nextTitle, expected },
        prepare: () => {
            // The document receipt is checked before this callback. Validate
            // only new exports, so an exact retry remains replayable after the
            // source chat has advanced or been renamed.
            validateSource?.();
            const captured = captureCampaignWorld({ repository, chatId, expected, database: app.database });
            return { title: nextTitle, source: captured, sourceChatId: chatId,
                responseExtra: { source: captured.source } };
        },
    });
}

export function captureIndependentWorld({ repository, worldId, expected = {}, database = repository.database }) {
    return captureCampaignWorld({ repository, worldScope: true, scopeId: worldId, expected, database });
}

export function exportIndependentWorld({ app, repository, worldId, title, mutationId, expected = {} }) {
    validateExpectedRevisions(expected);
    requiredMutationId(mutationId);
    const nextTitle = requiredTitle(title);
    const id = requiredWorldId(worldId);
    const expectedWorldRevision = expected.worldRevision;
    if (expectedWorldRevision !== undefined && (!Number.isInteger(expectedWorldRevision) || expectedWorldRevision < 1)) {
        throw failure('A runtime world revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    return saveWorldOperation(app, {
        mutationId,
        request: { action: 'world.simulation.export', worldId: id, title: nextTitle, expected },
        prepare: () => {
            const row = app.database.prepare('SELECT revision FROM multihog_world_simulations WHERE id=?').get(id);
            if (!row) throw failure('Independent world simulation not found.', 'WORLD_SIMULATION_NOT_FOUND', 404);
            const active = app.database.prepare(`SELECT id FROM multihog_world_generation_runs
                WHERE world_id=? AND status IN ('queued', 'streaming') LIMIT 1`).get(id);
            if (active) throw failure('Wait for the independent world tick to finish before exporting.', 'WORLD_SIMULATION_IN_PROGRESS', 409,
                { runId: active.id });
            if (expectedWorldRevision !== undefined && Number(row.revision) !== Number(expectedWorldRevision)) {
                throw new MultihogRevisionConflictError(Number(expectedWorldRevision), Number(row.revision),
                    'The independent world changed before export.');
            }
            const captured = captureIndependentWorld({ repository, worldId: id, expected, database: app.database });
            // Independent simulations carry no player/party discovery; sanitize excluded metadata while keeping authored visibility.
            return { title: nextTitle, source: captured, sourceChatId: '', preserveKnowledge: true, responseExtra: { source: captured.source } };
        },
    });
}

export function createWorldLibrary(app, {
    title, mutationId, premise = '', time = 'Day 1, 08:00', regionCount = 1, sitesPerRegion = 1, mapFlavor = '', lore = '',
} = {}) {
    requiredMutationId(mutationId);
    const nextTitle = requiredTitle(title);
    const options = { premise, time, regionCount, sitesPerRegion, mapFlavor, lore };
    return saveWorldOperation(app, {
        mutationId,
        request: { action: 'world.create', title: nextTitle, options },
        prepare: () => {
            // Generate identities only after the stable mutation receipt has
            // had its chance to replay a previously committed creation.
            const world = createBlankWorldLibrary({ title: nextTitle, ...options });
            return { title: nextTitle, source: world, sanitize: false };
        },
    });
}

export function importWorldLibrary(app, input, { title, mutationId } = {}) {
    requiredMutationId(mutationId);
    const nextTitle = title === undefined ? null : requiredTitle(title);
    return saveWorldOperation(app, {
        mutationId,
        request: { action: 'world.import', input, title: nextTitle },
        prepare: () => {
            let transfer;
            try {
                transfer = input?.format === WORLD_LIBRARY_FORMAT
                    ? { kind: 'library', world: validateWorldLibraryPackage(input) }
                    : validateWorldTransfer(input);
            } catch (error) {
                throw invalidLibrary(error);
            }
            if (transfer.kind !== 'library') {
                throw failure(transfer.compatibility.message, 'SCENARIO_V1_COMPATIBILITY_REQUIRED', 400, transfer.compatibility);
            }
            const warnings = auditWorldLibraryEntrances(transfer.world);
            return { title: nextTitle || transfer.world.title, source: transfer.world, sanitize: false,
                ...(warnings.length ? { responseExtra: { warnings } } : {}) };
        },
    });
}

export function renameWorldLibrary(app, worldId, { title, expectedRevision, mutationId }) {
    const id = requiredWorldId(worldId);
    requiredMutationId(mutationId);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw failure('A saved-world revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    const nextTitle = requiredTitle(title);
    return app.commitDocumentPrepared({
        type: TYPE, mutationId, expectedRevision,
        request: { action: 'world.rename', worldId: id, title: nextTitle, expectedRevision },
        prepare: () => {
            const { document, world } = storedWorld(app.getDocument(TYPE, id));
            if (Number(expectedRevision) !== Number(document.revision)) {
                throw new MultihogRevisionConflictError(Number(expectedRevision), Number(document.revision));
            }
            if (nextTitle === world.title) return { noop: true, key: world.id, revision: Number(document.revision),
                checksum: document.checksum, response: { world } };
            const value = { ...world, title: nextTitle, revision: Number(document.revision) + 1, updatedAt: Date.now() };
            validateWorldLibraryPackage(value);
            return { key: world.id, value, expectedRevision: Number(document.revision),
                response: base => ({ ...base, world: { ...value, revision: base.revision } }) };
        },
    });
}

export function duplicateWorldLibrary(app, worldId, { title, expectedRevision, mutationId } = {}) {
    const id = requiredWorldId(worldId);
    requiredMutationId(mutationId);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw failure('A saved-world revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    const nextTitle = title === undefined ? null : requiredTitle(title);
    return saveWorldOperation(app, {
        mutationId,
        request: { action: 'world.duplicate', worldId: id, title: nextTitle, expectedRevision },
        prepare: () => {
            const { world } = getWorldLibrary(app, id, { expectedRevision });
            return { title: nextTitle || `${world.title} copy`, source: world, sanitize: false };
        },
    });
}

export function deleteWorldLibrary(app, worldId, { expectedRevision, mutationId }) {
    const id = requiredWorldId(worldId);
    requiredMutationId(mutationId);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw failure('A saved-world revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    try {
        return app.deleteDocument({ type: TYPE, key: id, expectedRevision, mutationId });
    } catch (error) {
        // The receipt path has already had its chance to replay a prior delete.
        // A missing document with no such receipt is a 404, not a stale write.
        if (error?.code === 'REVISION_CONFLICT' && Number(error.details?.actualRevision) === 0 && !app.getDocument(TYPE, id)) {
            throw failure('Saved world not found.', 'WORLD_NOT_FOUND', 404);
        }
        throw error;
    }
}

export function previewWorldLibrary(app, worldId, { expectedRevision } = {}) {
    const id = requiredWorldId(worldId);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
        throw failure('A saved-world revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    const { world, revision, updatedAt } = getWorldLibrary(app, id, { expectedRevision });
    return { world: worldLibrarySummary(world), revision, updatedAt, package: world };
}

function loadWorldAtRevision(database, worldId, expectedRevision) {
    const id = requiredWorldId(worldId);
    const row = database.prepare(`SELECT payload, revision FROM documents
        WHERE document_type=? AND document_key=?`).get(TYPE, id);
    if (!row) throw failure('Saved world not found.', 'WORLD_NOT_FOUND', 404);
    const { world } = storedWorld({ value: JSON.parse(row.payload), revision: Number(row.revision) });
    if (Number(row.revision) !== Number(expectedRevision)) {
        throw new MultihogRevisionConflictError(Number(expectedRevision), Number(row.revision), 'The saved world changed before launch.');
    }
    return world;
}

export function launchWorldLibrary({ app, chats, lore, worldId, expectedWorldRevision, ...target }) {
    const id = requiredWorldId(worldId);
    if (!app?.database) throw failure('App state repository is required.', 'WORLD_LIBRARY_ERROR', 500);
    if (!Number.isInteger(expectedWorldRevision) || expectedWorldRevision < 1) {
        throw failure('A saved-world revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    requiredMutationId(target.mutationId);
    if (typeof target.name !== 'string' || !target.name.trim() || target.name.length > 200) {
        throw failure('Choose a campaign name between 1 and 200 characters.', 'INVALID_WORLD_TARGET', 400);
    }
    // Keep the request checksum stable and defer the package read until the
    // chat mutation's transaction. An exact retry can then return its receipt
    // even if the library entry was deleted after the first successful launch.
    return installLibraryWorld(chats, lore, { ...target, worldId: id,
        worldLoader: database => loadWorldAtRevision(database, id, expectedWorldRevision),
        expectedWorldRevision });
}
