import crypto from 'node:crypto';
import { buildDefaultSettings } from '../../public/scripts/extensions/multihog/src/state/defaults.js';
import {
    validateWorldLibraryPackage,
    remapWorldLibraryReferences,
} from '../../public/scripts/multihog/world-library-package.js';
import { locationRows, routeWaypoints } from '../lorebooks/spatial-world.js';
import { validLocationTier } from '../lorebooks/location-tree.js';
import { roadGeometry } from '../../public/scripts/multihog/road-geometry.js';
import { writeScopeStateWithinTransaction } from '../lorebooks/scope-state.js';
import { writeEntryFieldsVerbatim } from '../lorebooks/entity-fields.js';
import { validateWorldInstructions } from './world-instructions.js';
import { MultihogStateError, MultihogRevisionConflictError } from './errors.js';
import { DOCUMENT_TYPES } from '../app-state/document-types.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalid(message, code = 'INVALID_WORLD_LIBRARY', status = 400, details) {
    return new MultihogStateError(message, code, status, details);
}

function orderedLocations(locations) {
    const byKey = new Map(locations.map(location => [location.key, location]));
    const ordered = [], permanent = new Set(), temporary = new Set();
    const visit = key => {
        if (permanent.has(key)) return;
        if (temporary.has(key)) throw invalid(`Circular location or map-host reference at ${key}.`, 'INVALID_WORLD_REFERENCE');
        const location = byKey.get(key);
        if (!location) throw invalid(`Missing location ${key}.`, 'INVALID_WORLD_REFERENCE');
        temporary.add(key);
        if (location.parentKey) visit(location.parentKey);
        if (location.map?.hostKey) visit(location.map.hostKey);
        temporary.delete(key);
        permanent.add(key);
        ordered.push(location);
    };
    for (const location of locations) visit(location.key);
    return ordered;
}

function entryFor(location) {
    const extra = structuredClone(location.extra || {});
    const extensions = { ...(extra.extensions || {}), rpgCategory: 'LOC' };
    delete extensions.multihogStableId;
    const entry = {
        ...extra,
        comment: location.label,
        key: [...location.keywords.primary],
        keysecondary: [...location.keywords.secondary],
        content: '',
        extensions,
    };
    delete entry.uid;
    delete entry.fields;
    return entry;
}

function mapFor(location, ref) {
    if (!location.map) return undefined;
    const document = structuredClone(location.map.document);
    if (!location.map.hostKey) {
        // A host is a relational reference, never a label lookup during import.
        delete document.hostSite;
        delete document.hostBrief;
    }
    return {
        document,
        operationIds: structuredClone(location.map.operationIds || []),
        hosting: {
            hostEntryId: location.map.hostKey ? ref(location.map.hostKey) : null,
            hostAreaId: location.map.hostAreaId || null,
        },
    };
}

function ancestry(rows, id) {
    const byId = new Map(rows.map(row => [row.id, row]));
    const result = [], seen = new Set();
    let current = id;
    while (current) {
        if (seen.has(current)) throw invalid(`Circular location ancestry at ${current}.`, 'INVALID_WORLD_REFERENCE');
        seen.add(current);
        const row = byId.get(current);
        if (!row) throw invalid(`Missing location ${current}.`, 'INVALID_WORLD_REFERENCE');
        result.push(row);
        current = row.parentId;
    }
    return result;
}

/** Validate the restored graph at the import boundary, allowing explicitly unplaced locations. */
function validateRestoredGeography(database, chatId, geography) {
    const rows = locationRows(database, chatId);
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const row of rows) {
        const chain = ancestry(rows, row.id);
        const parentTier = chain[1]?.tier || null;
        if (!validLocationTier(row.tier, parentTier)) throw invalid(`Invalid location tier at ${row.id}.`, 'INVALID_WORLD_REFERENCE');
    }
    for (const [id, circle] of Object.entries(geography.territories || {})) {
        if (byId.get(id)?.tier !== 'T1' || ![circle.x, circle.y, circle.radius].every(Number.isFinite) || circle.radius <= 0) {
            throw invalid(`Invalid territory circle ${id}.`, 'INVALID_WORLD_REFERENCE');
        }
    }
    for (const [id, site] of Object.entries(geography.sites || {})) {
        if (byId.get(id)?.tier !== 'T2' || ![site.x, site.y].every(Number.isFinite)) throw invalid(`Invalid site placement ${id}.`, 'INVALID_WORLD_REFERENCE');
        for (const ancestor of ancestry(rows, id).slice(1)) {
            if (ancestor.tier !== 'T1') continue;
            const circle = geography.territories[ancestor.id];
            if (!circle) throw invalid(`Missing territory circle for ${ancestor.id}.`, 'INVALID_WORLD_REFERENCE');
            const distance = Math.hypot(site.x - circle.x, site.y - circle.y);
            if (distance > circle.radius + 1e-9) throw invalid(`Site ${id} is outside ${ancestor.id}.`, 'INVALID_WORLD_REFERENCE');
        }
    }
    const routeIds = new Set();
    for (const route of geography.routes || []) {
        if (routeIds.has(route.id)) throw invalid(`Duplicate route ${route.id}.`, 'INVALID_WORLD_REFERENCE');
        routeIds.add(route.id);
        const a = geography.sites[route.from], b = geography.sites[route.to];
        if (!a || !b || route.from === route.to || !Number.isFinite(route.distance) || route.distance <= 0) {
            throw invalid(`Invalid route ${route.id}.`, 'INVALID_WORLD_REFERENCE');
        }
        if (typeof route.name !== 'string' || !route.name.trim()) throw invalid(`Route ${route.id} needs a name.`, 'INVALID_WORLD_REFERENCE');
        const path = roadGeometry(a, b, routeWaypoints(geography, route));
        if (route.distance + 0.005 < path.length) throw invalid(`Route ${route.id} is shorter than its mapped distance.`, 'INVALID_WORLD_REFERENCE');
        for (const key of ['fromAreaId', 'toAreaId']) {
            if (route[key] !== undefined && typeof route[key] !== 'string') throw invalid(`Invalid route ${key}.`, 'INVALID_WORLD_REFERENCE');
        }
    }
    const visit = (id, seen = new Set()) => {
        if (!id) return;
        if (!byId.has(id) || seen.has(id)) throw invalid(`Invalid placement anchor ${id}.`, 'INVALID_WORLD_REFERENCE');
        seen.add(id);
        const record = geography.sites[id] || geography.territories[id];
        if (record?.placement?.relativeTo) visit(record.placement.relativeTo, seen);
        if (record?.placement?.routeId && !routeIds.has(record.placement.routeId)) {
            throw invalid(`Unknown placement route ${record.placement.routeId}.`, 'INVALID_WORLD_REFERENCE');
        }
    };
    for (const id of [...Object.keys(geography.territories || {}), ...Object.keys(geography.sites || {})]) visit(id);
}

function restoreGeography(database, chatId, world, mapping) {
    const geography = remapWorldLibraryReferences(world.geography, mapping);
    geography.worldId = crypto.randomUUID();
    validateRestoredGeography(database, chatId, geography);
    return geography;
}

function restoreComponents(database, chatId, preferences, world, mapping) {
    const config = preferences['campaign-config'] ||= {};
    const incoming = world.simulation.campaignConfig || {};
    config.lorebookScopeId = chatId;
    config.worldInstructions = remapWorldLibraryReferences(incoming.worldInstructions || { campaign: '', sites: {} }, mapping);
    if (incoming.mapEvolutionCurveballs !== undefined) config.mapEvolutionCurveballs = structuredClone(incoming.mapEvolutionCurveballs);
    config.syspromptModules = {
        ...buildDefaultSettings().syspromptModules,
        ...(config.syspromptModules || {}),
        ...(incoming.syspromptModules || {}),
        world_maps: true,
        dungeon_reality_and_hidden_mapping: true,
    };
    validateWorldInstructions(database, chatId, config.worldInstructions, {});
    preferences.scheduler = {
        ...(preferences.scheduler || {}),
        ...remapWorldLibraryReferences(world.simulation.scheduler || {}, mapping),
    };
    preferences.map = {
        ...(preferences.map || {}),
        ...remapWorldLibraryReferences(world.simulation.map || {}, mapping),
    };
    // The new adventure starts with a clock, not the previous party's memo or quests.
    preferences.tracker = { currentMemo: `[TIME]\nCurrent Time: ${world.simulation.clock.label}\n[/TIME]` };
}

/** Seed a fresh chat/scope from a validated full-fidelity library package. */
export function seedLibraryWorld(database, lore, chatId, input, preferences) {
    const world = validateWorldLibraryPackage(input);
    const book = `World ${chatId}`;
    if (lore.getBookRevision(book) || lore.getScopeState(chatId).revision || lore.listScopeBooks(chatId).length) {
        throw invalid('This world identity is already in use.', 'WORLD_SCOPE_CONFLICT', 409);
    }
    const locations = orderedLocations(world.locations);
    const refByKey = new Map(locations.map((location, index) => [location.key, `$created:${index}`]));
    const ref = key => {
        const value = refByKey.get(key);
        if (!value) throw invalid(`Unknown location reference ${key}.`, 'INVALID_WORLD_REFERENCE');
        return value;
    };
    const operations = locations.map(location => ({
        op: 'create',
        book,
        category: 'LOC',
        label: location.label,
        keys: location.keywords.primary,
        secondaryKeys: location.keywords.secondary,
        entry: entryFor(location),
        fields: location.fields,
        role: location.role,
        parentId: location.parentKey ? ref(location.parentKey) : null,
        ...(location.map ? { map: mapFor(location, ref) } : {}),
    }));
    const activeRouterKeys = locations
        .filter(location => world.geography?.territories?.[location.key]?.state === 'visited'
            || world.geography?.sites?.[location.key]?.state === 'visited')
        .map(location => ref(location.key));
    const result = lore.commitEntries({
        scopeId: chatId,
        chatId,
        mutationId: `seed-library:${chatId}`,
        expectedScopeRevision: 0,
        expectedBookRevisions: { [book]: 0 },
        allowDuplicateLabels: true,
        allowIndependentWorld: true,
        operations,
        scopeState: { campaignBooks: [book], ...(activeRouterKeys.length ? { activeRouterKeys } : {}) },
    });
    const mapping = new Map();
    for (const [index, location] of locations.entries()) {
        const created = result.created.find(item => item.operationIndex === index);
        if (!created) throw invalid(`Could not allocate ${location.key}.`, 'WORLD_INSTALL_FAILED', 500);
        mapping.set(location.key, created.id);
        const row = database.prepare('SELECT id FROM entries WHERE public_id=?').get(created.id);
        writeEntryFieldsVerbatim(database, row.id, location.fields);
    }
    const geography = restoreGeography(database, chatId, world, mapping);
    const scope = lore.getScopeState(chatId).value;
    writeScopeStateWithinTransaction(database, chatId, { ...scope, spatial: geography }, Date.now());
    restoreComponents(database, chatId, preferences, world, mapping);
    return {
        ...Object.fromEntries(mapping),
        worldId: geography.worldId,
        libraryWorldId: world.id,
        libraryRevision: world.revision,
    };
}

function assertLibraryRevision(database, world, expectedRevision) {
    if (expectedRevision == null) return;
    const row = database.prepare('SELECT revision FROM documents WHERE document_type=? AND document_key=?')
        .get(DOCUMENT_TYPES.WORLD_LIBRARY, world.id);
    if (!row) throw invalid('The selected saved world no longer exists.', 'WORLD_NOT_FOUND', 409);
    if (Number(row.revision) !== Number(expectedRevision)) {
        throw new MultihogRevisionConflictError(Number(expectedRevision), Number(row.revision), 'The saved world changed before launch.');
    }
}

function uniqueLibraryChatName(database, { kind, ownerKey, name, mutationId }) {
    const base = String(name || '').trim();
    if (!database || !base) return base;
    const hasReceipt = database.prepare('SELECT 1 FROM chat_mutation_receipts WHERE mutation_id = ? LIMIT 1').get(mutationId);
    if (hasReceipt) return base;
    const owner = database.prepare('SELECT id FROM chat_owners WHERE kind = ? AND external_key = ?').get(kind, ownerKey);
    if (!owner) return base;
    const exists = candidate => Boolean(database.prepare(
        'SELECT 1 FROM chats WHERE owner_id = ? AND normalized_name = ? AND deleted_at IS NULL LIMIT 1',
    ).get(owner.id, candidate.trim().toLowerCase()));
    if (!exists(base)) return base;
    for (let n = 2; n < 1000; n++) {
        const suffix = ` (${n})`;
        const candidate = `${base.slice(0, Math.max(1, 200 - suffix.length)).trimEnd()}${suffix}`;
        if (!exists(candidate)) return candidate;
    }
    return base;
}

/** Install through chat.create so recovery, receipts, rollback and projections stay unified. */
export function installLibraryWorld(chats, lore, {
    kind = 'character', ownerKey, name, mutationId, chatId, world: input = null,
    worldId = null, worldLoader = null, reuseChatId = null, expectedChatRevision, loadToken,
    expectedWorldRevision = null,
}) {
    let world = null;
    if (!worldLoader) {
        try {
            world = validateWorldLibraryPackage(input);
        } catch (error) {
            throw invalid(error.message, 'INVALID_WORLD_LIBRARY', 400);
        }
    }
    const libraryId = worldLoader ? String(worldId || '') : world.id;
    const libraryRevision = worldLoader ? expectedWorldRevision : world.revision;
    if (!UUID_PATTERN.test(libraryId) || !Number.isInteger(libraryRevision) || libraryRevision < 1) {
        throw invalid('A saved-world UUID and revision are required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    if (typeof mutationId !== 'string' || !mutationId.trim() || mutationId.length > 256) {
        throw invalid('A bounded mutation ID is required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    if (kind !== 'character' || typeof ownerKey !== 'string' || !ownerKey.trim()
        || typeof name !== 'string' || !name.trim() || name.length > 200) {
        throw invalid('Choose a narrator and a campaign name.', 'INVALID_WORLD_TARGET', 400);
    }
    if (!reuseChatId && (expectedChatRevision !== undefined || loadToken !== undefined)) {
        throw invalid('A fresh-chat reuse target and load token are required together.', 'INVALID_WORLD_TARGET', 400);
    }
    const targetChatId = reuseChatId || chatId;
    if (targetChatId && !UUID_PATTERN.test(targetChatId)) {
        throw invalid('The destination chat UUID is invalid.', 'INVALID_WORLD_TARGET', 400);
    }
    const library = { id: libraryId, revision: libraryRevision };
    const chatName = reuseChatId ? name : uniqueLibraryChatName(chats.database, { kind, ownerKey, name, mutationId });
    const created = chats.createChat({
        kind,
        ownerKey,
        name: chatName,
        mutationId,
        chatId: targetChatId,
        messages: [],
        metadata: { multihogWorldLibrary: {
            id: libraryId, revision: libraryRevision, ...(world?.title ? { title: world.title } : {}),
        } },
    }, {
        ...(worldLoader ? { request: { library }, load: worldLoader } : { world }),
        reuseChatId,
        expectedChatRevision,
        loadToken,
        install: (database, id, preferences) => lore.withTransaction(database, view => {
            const installed = worldLoader ? worldLoader(database) : world;
            const validated = validateWorldLibraryPackage(installed);
            assertLibraryRevision(database, validated, expectedWorldRevision);
            return seedLibraryWorld(database, view, id, validated, preferences);
        }),
    });
    try { lore.reconcileProjections(); } catch { /* Committed state remains authoritative; dirty projections retry. */ }
    return created;
}
