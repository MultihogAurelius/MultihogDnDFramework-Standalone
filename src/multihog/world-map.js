import { normalizeLocationTier } from '../lorebooks/location-tree.js';
import { territoryGeometry, emptyWorld, isWorldInitialized, applyGeography, locationRows, projectWorld, planSiteRoutes, placeRegionsFromIntent, placeSitesInTerritory, relativePosition } from '../lorebooks/spatial-world.js';
import { SPATIAL_AGENT, SPATIAL_PROPOSAL } from '../../public/scripts/multihog/spatial-prompts.js';
import { collectModelText } from './model-text.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { readNativeGenerationProfile } from './native-profile-capture.js';
import { resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { MultihogStateError } from './errors.js';
import { commitGenerationMutation } from './generation-transaction.js';
import { geographyReferences, occupiedLocationChain, relativeCatalog } from './spatial-context.js';
import { normalizeJourneysList } from '../../public/scripts/extensions/multihog/map-transit-lib.js';
import { journeyPositionAt } from '../../public/scripts/extensions/multihog/map-enroute-lib.js';
import { extractCurrentTimeStr, parseInWorldTime } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';

function demand(condition, message) {
    if (!condition) throw new MultihogStateError(message, 'INVALID_GEOGRAPHY', 400);
}

function inspect(repository, lore, chatId) {
    const db = repository.database;
    const chat = db.prepare('SELECT revision FROM chats WHERE id=? AND deleted_at IS NULL').get(chatId);
    demand(chat, 'Open an existing campaign.');
    const config = repository.getStoredComponent('campaign', chatId, 'campaign-config');
    const scopeId = config.value.lorebookScopeId || chatId;
    const scope = lore.getScopeState(scopeId);
    const books = db.prepare(`SELECT b.id,b.name,b.revision FROM scope_books s JOIN lorebooks b ON b.id=s.lorebook_id
        WHERE s.scope_id=? ORDER BY b.id`).all(scopeId);
    const source = { chatId, scopeId, chatRevision: chat.revision, configRevision: config.revision, revision: scope.revision, books };
    const worldMapsEnabled = config.value.syspromptModules?.world_maps === true;
    return { source, worldMapsEnabled, world: scope.value.spatial, rows: locationRows(db, scopeId) };
}

function checkSource(source, expected) {
    if (JSON.stringify(source) !== JSON.stringify(expected)) {
        throw new MultihogStateError('The campaign changed. Refresh and review the proposal again.', 'REVISION_CONFLICT', 409);
    }
}

function destination(lore, source) {
    const targets = lore.listEntryCreationTargets(source.scopeId);
    const existing = targets.find(row => row.category === 'LOC');
    if (existing) return existing.name;
    let name = 'Locations';
    for (let i = 2; lore.getBookRevision(name); i++) name = 'Locations (' + i + ')';
    return name;
}

/** Preview uses temporary IDs. Only the repository can allocate permanent LOC IDs. */
export function prepareWorldChanges(current, draft, book, manual) {
    const { rows, world } = current;
    const next = new Map(rows.map(row => [row.id, { ...row }]));
    const locations = draft.locations || [];
    demand(Array.isArray(locations) && locations.length <= 2000, 'Invalid location batch.');
    for (const item of locations) {
        demand(item && typeof item === 'object' && !Array.isArray(item), 'Each location entry must be a JSON object.');
    }
    const created = locations.filter(row => !row.id);
    const patches = locations.filter(row => row.id);
    const operations = [];
    const ref = id => typeof id === 'string' && /^\$record:\d+$/.test(id) ? id.replace('$record:', '$created:') : id;
    const seen = new Set();
    for (const [index, item] of [...created, ...patches].entries()) {
        const id = item.id || '$record:' + index;
        const prior = next.get(id);
        demand(!seen.has(id) && (!item.id || prior), 'Unknown, repeated or protected location ' + id);
        seen.add(id);
        const label = prior?.label || item.label?.trim();
        demand(prior || (label && label.length <= 512 && !label.includes('::')), 'Use one clean local name.');
        const tier = normalizeLocationTier(item.tier ?? prior?.tier);
        const parentId = Object.hasOwn(item, 'parentId') ? item.parentId : prior?.parentId ?? null;
        demand(parentId === null || typeof parentId === 'string' && parentId.length, 'Use a parent ID or null.');
        const provisional = item.provisional ?? Boolean(prior?.provisional);
        demand(typeof provisional === 'boolean', 'Invalid provisional flag.');
        demand(manual || !prior || (tier === prior.tier && provisional === Boolean(prior.provisional)), 'Preserve the established tier and name.');
        const extensions = { locationTier: tier, provisionalName: provisional };
        next.set(id, { ...prior, id, label, parentId, tier, provisional });
        if (prior && prior.tier === tier && prior.parentId === parentId && Boolean(prior.provisional) === provisional) continue;
        operations.push({ ...(prior ? { op: 'patch', id } : { op: 'create', category: 'LOC', book, label, keys: [label],
            ...(item.overview ? { fields: { Overview: item.overview } } : {}) }), extensions, parentId: ref(parentId) });
    }
    const result = [...next.values()];
    const spatial = applyGeography(world || emptyWorld(), draft, result, world ? rows : [], manual);
    return { preview: { ...projectWorld(spatial, result, true), locations: result }, operations,
        geography: { ...geographyReferences(draft, ref), transfers: draft.transfers } };
}

async function propose(context, current, target, pending) {
    const { repository, lore, provider, run, directories, readSecret, signal } = context;
    const { rows, source, world } = current;
    const db = repository.database;
    const config = !run && repository.getStoredComponent('global', 'current', 'global-config').value;
    const profile = run ? generationProfileFor(run, 'lorebook-agent')
        : config.routerConnectionSource === 'profile'
            ? repository.listGenerationProfiles().find(row => row.id === config.routerConnectionProfileId)
            : readNativeGenerationProfile(repository, {
                expectedRevision: db.prepare('SELECT revision FROM documents WHERE document_type=\'native-settings\' AND document_key=\'current\'').get()?.revision,
            });
    demand(profile, 'Select an available Lorebook Agent connection.');
    resolveProviderEndpoint(profile);
    const secrets = resolveGenerationSecrets(directories, profile.secretRefs, { readSecret });
    const history = db.prepare('SELECT payload_json FROM chat_messages WHERE chat_id=? ORDER BY ordinal DESC LIMIT 24')
        .all(source.chatId).reverse().map(row => String(JSON.parse(row.payload_json).mes || '').slice(-1200));
    const draft = { locations: [], territories: [], sites: [], routes: [], evidence: [], inferences: [], conflicts: [] };
    const positions = relativeCatalog(world, rows);
    const catalog = rows.map(row => ({ id: row.id, label: row.label, parentId: row.parentId, tier: row.tier,
        hostId: row.hostId, position: positions[row.id] }));
    const batches = pending || target ? 1 : Math.max(1, Math.ceil(rows.length / 24));
    demand(batches <= 84, 'Too many locations for one review.');
    for (let n = 0; n < batches; n++) {
        const batch = target ? rows.toSorted((a, b) => Number(b.id === target.hostId) - Number(a.id === target.hostId)).slice(0, 24) : rows.slice(n * 24, n * 24 + 24);
        const entries = lore.readEntries(batch.map(row => row.id)).map(row => ({
            id: row.id, permanent: row.renderedCore?.slice(0, 1800), history: row.entry.content.slice(-1000),
            map: row.hasMap ? lore.getMap(row.id)?.document?.areas?.slice(0, 16).map(area => [area.name, area.knowledge, area.connections?.slice(0, 4)]) : undefined,
        }));
        const hasUntiered = rows.some(row => !row.tier);
        const batchNote = pending?.length
            ? `\nPENDING BATCH CONTRACT: Return every supplied pending item in locations WITH its exact "id" ("$batch:0", "$batch:1", ...). Omit "id" ONLY for extra missing ancestors not in pending. Reference only those "$batch:N" IDs in territories/sites. Do NOT re-emit already-placed catalog IDs in territories or sites.${hasUntiered ? ' For every untiered existing location in catalog (tier is null), also include its exact catalog "id", "tier", "parentId", and "provisional" in locations and add its territories/sites entry so the world can activate cleanly.' : ''} Use a valid 16-point compass bearing (e.g. "N", "ENE", "SW") or numeric degrees 0..359 on placement. Keep sibling T1 territory radii smaller than half the distance between centers (radius A + radius B ≤ center distance). Leave routes empty ([]) during initial adventure placement.`
            : !target && batch.length
                ? '\nRECONCILIATION BATCH CONTRACT: Return EVERY existing location listed in entries inside locations WITH its exact catalog "id" (e.g. "LOC:847"), "tier" ("T1"/"T2"/"T3"), "parentId", and "provisional". NEVER omit "id" on an existing location. Omit "id" ONLY for newly invented missing T1 ancestors not in catalog. Put new T1 locations FIRST in locations so $record:N matches their zero-based index (0, 1, 2...). territories[] holds ONLY T1 IDs ($record:N or existing T1s — never T2 IDs) with positive radius; sites[] holds ONLY T2 IDs (never T1 or T3 IDs). When uninitialized, ONLY territories[0] omits "placement" to set the origin; EVERY other territories[] entry and ALL sites[] entries MUST include "placement": {"relativeTo": "..."}.'
                : '';
        const output = await collectModelText(provider, { profile, secrets, signal, purpose: 'lorebook-agent',
            jobId: context.job?.id, runId: run?.id, messages: [
                { role: 'system', content: SPATIAL_AGENT + '\n' + SPATIAL_PROPOSAL + batchNote },
                { role: 'user', content: JSON.stringify({ target, pending, initialized: isWorldInitialized(world), catalog, entries, history,
                    earlier: { locations: draft.locations, territories: draft.territories, sites: draft.sites } }) },
            ] }, { errorPrefix: 'WORLD_PROPOSAL', maxContextBytes: 1024 * 1024, maxOutputBytes: 128 * 1024 });
        let part;
        try { part = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); } catch {
            throw new MultihogStateError('The Lorebook Agent returned invalid geography JSON. Retry the proposal.', 'INVALID_GEOGRAPHY', 502);
        }
        for (const item of part.locations || []) {
            if (item && Object.hasOwn(item, 'tier')) item.tier = normalizeLocationTier(item.tier);
        }
        for (const key of Object.keys(draft)) {
            demand(!part[key] || Array.isArray(part[key]), 'Invalid proposal section ' + key);
            draft[key].push(...(part[key] || []));
        }
    }
    return draft;
}

function commit(context, source, draft, mutationId, target) {
    const { repository, lore, job, run } = context;
    const { chatId, scopeId } = source;
    demand(typeof mutationId === 'string' && mutationId && mutationId.length <= 256, 'Missing world operation ID.');
    const response = commitGenerationMutation(repository, { mutationId: (job ? 'map-geography:' : 'world:') + mutationId,
        request: { action: 'world.commit', source, draft }, apply: () => lore.withTransaction(repository.database, view => {
            const current = inspect(repository, view, chatId);
            checkSource(current.source, source);
            demand(!draft.conflicts?.length, 'Resolve conflicts before confirming.');
            if (job) {
                const live = repository.database.prepare('SELECT 1 FROM multihog_generation_jobs WHERE id=? AND run_id=? AND status=\'running\' AND lease_token=? AND lease_expires_at>?')
                    .get(job.id, run.id, job.leaseToken, Date.now());
                demand(live, 'Map job lease expired.');
            }
            const prepared = prepareWorldChanges(current, draft, destination(view, source), !job);
            let targetRef;
            if (target) {
                const matches = prepared.preview.locations.filter(row => target.id ? row.id === target.id
                    : row.label === target.site && row.id.startsWith('$record:'));
                demand(draft.locations.every(row => !row.id || target.children.includes(row.id) || row.id === target.id),
                    'Unrelated reparenting in focused pass.');
                demand(target.children.every(id => prepared.preview.locations.find(row => row.id === id)?.parentId === matches[0]?.id),
                    'The proposed peer attachments conflict with existing geography.');
                demand(matches.length === 1 && (!target.hostId || matches[0].parentId === target.hostId), 'Missing or ambiguous target or conflicting map host.');
                targetRef = matches[0].id;
                const needed = new Set();
                let cursor = matches[0];
                while (cursor) {
                    needed.add(cursor.id);
                    cursor = prepared.preview.locations.find(row => row.id === cursor.parentId);
                }
                demand(prepared.preview.locations.every(row => !row.id.startsWith('$record:') || needed.has(row.id)), 'Unrelated location in focused pass.');
                demand(!draft.routes.length && [...draft.territories, ...draft.sites].every(row => needed.has(row.id) && row.id.startsWith('$record:')), 'Unrelated geography in focused pass.');
            }
            const result = view.commitEntries({ scopeId, chatId, mutationId: 'world-lore:' + mutationId,
                expectedScopeRevision: source.revision, expectedBookRevisions: Object.fromEntries(source.books.map(row => [row.name, row.revision])),
                operations: prepared.operations, geography: prepared.geography, manualWorld: !job, activateWorld: !current.world,
                variantId: run?.selectedVariantId || null });
            return { ok: true, revision: result.scopeState.revision,
                ...(targetRef ? { targetId: target.id || result.created[Number(targetRef.slice(8))].id } : {}), source: inspect(repository, view, chatId).source };
        }) });
    try { lore.reconcileProjections(); } catch { /* Dirty projections retry after the durable commit. */ }
    return response;
}

export async function adventureGeography(context, input) {
    const { repository, lore } = context;
    const pending = input.entities.flatMap((item, index) => item.category === 'LOC' ? [{ ...item, id: '$batch:' + index }] : []);
    if (!pending.length) return null;
    const current = inspect(repository, lore, input.chatId);
    if (!current.worldMapsEnabled) return null;
    demand(current.source.scopeId === input.scopeId, 'Campaign mismatch.');
    if (input.expectedScopeRevision !== current.source.revision) return null; // commit checks the receipt before rejecting stale revisions
    const activateWorld = !lore.getScopeState(input.scopeId).value.spatial;
    const hasUntiered = current.rows.some(row => !row.tier);
    const existingT1Ids = new Set(current.rows.filter(row => row.tier === 'T1').map(row => row.id));
    const isCleanT2Batch = !hasUntiered && pending.every(item => item.parentId && existingT1Ids.has(item.parentId));
    const isCleanT1Batch = !hasUntiered && current.rows.every(row => row.tier === 'T1')
        && pending.every(item => !item.parentId) && pending.length === input.entities.length;
    if (isCleanT1Batch || isCleanT2Batch) {
        const phase = isCleanT1Batch ? 'T1' : 'T2';
        const hybrid = await planHybridBatchGeometry(context, {
            chatId: input.chatId,
            phase,
            entities: input.entities,
        });
        checkSource(inspect(repository, lore, input.chatId).source, current.source);
        return {
            locations: hybrid.locations,
            geography: { territories: hybrid.territories, sites: hybrid.sites, routes: [] },
            activateWorld,
            ancestors: [],
            existingPatches: [],
        };
    }
    const draft = await propose(context, current, null, pending);
    // Adventure geography only places pending items; ignore redundant re-emissions of already-placed catalog entries.
    if (current.world) {
        const placedTerritories = new Set(Object.keys(current.world.territories || {}));
        const placedSites = new Set(Object.keys(current.world.sites || {}));
        draft.territories = draft.territories.filter(row => !placedTerritories.has(row.id));
        draft.sites = draft.sites.filter(row => !placedSites.has(row.id));
    }
    if (draft.conflicts.length) {
        const detail = draft.conflicts.map(c => typeof c === 'string' ? c : JSON.stringify(c)).slice(0, 5).join('; ');
        console.warn('[World Map] Adventure geography conflicts:', detail);
        throw new MultihogStateError(`Resolve conflicting adventure geography before continuing: ${detail}`, 'INVALID_GEOGRAPHY', 400, { conflicts: draft.conflicts });
    }
    const pendingIds = new Set(pending.map(item => item.id));
    const existingById = new Map(current.rows.map(row => [row.id, row]));
    const ancestors = draft.locations.filter(row => !row.id);
    const assignments = new Map(draft.locations.filter(row => row.id && pendingIds.has(row.id)).map(row => [row.id, row]));
    const existingPatches = [];
    if (!current.world) {
        for (const row of draft.locations) {
            if (!row.id || pendingIds.has(row.id)) continue;
            const prior = existingById.get(row.id);
            if (!prior || prior.tier) continue;
            const tier = normalizeLocationTier(row.tier);
            const parent = Object.hasOwn(row, 'parentId') ? row.parentId : prior.parentId ?? null;
            existingPatches.push({ op: 'patch', id: row.id, parentId: parent,
                extensions: { locationTier: tier, provisionalName: Boolean(row.provisional ?? prior.provisional) } });
        }
    }
    const needed = new Set();
    const offset = ancestors.length;
    const ref = id => {
        if (/^\$batch:\d+$/.test(id)) return '$created:' + (Number(id.slice(7)) + offset);
        if (/^\$record:\d+$/.test(id)) return '$created:' + id.slice(8);
        return id;
    };
    const locations = {};
    for (const item of pending) {
        const row = assignments.get(item.id);
        demand(row && (!item.parentId || row.parentId === item.parentId), 'Missing or conflicting adventure ancestry for ' + item.label);
        const tier = normalizeLocationTier(row.tier);
        // Never allow the geography pass to nest an explicitly root T1 region under a sibling T1.
        const parentId = tier === 'T1' && !item.parentId ? null : ref(row.parentId);
        locations[item.id] = { parentId, extensions: { locationTier: tier, provisionalName: !!row.provisional } };
        let parent = tier === 'T1' && !item.parentId ? null : row.parentId;
        while (/^\$record:\d+$/.test(parent) && !needed.has(parent)) {
            needed.add(parent);
            parent = ancestors[Number(parent.slice(8))]?.parentId;
        }
    }
    for (const patch of existingPatches) {
        let parent = patch.parentId;
        patch.parentId = ref(parent);
        while (/^\$record:\d+$/.test(parent) && !needed.has(parent)) {
            needed.add(parent);
            parent = ancestors[Number(parent.slice(8))]?.parentId;
        }
    }
    demand(ancestors.every((row, i) => row.label?.trim() && needed.has('$record:' + i)), 'Unrelated adventure location.');
    checkSource(inspect(repository, lore, input.chatId).source, current.source);
    return { locations, geography: geographyReferences(draft, ref), activateWorld, existingPatches,
        ancestors: ancestors.map(row => ({ op: 'create', category: 'LOC', label: row.label, keys: [row.label],
            parentId: ref(row.parentId), extensions: { locationTier: normalizeLocationTier(row.tier), provisionalName: !!row.provisional },
            ...(row.overview ? { fields: { Overview: row.overview } } : {}) })) };
}

export function projectPartyMarker(view, chain, scopeId, travel) {
    const site = chain.find(row => row.tier === 'T2');
    const areas = chain.filter(row => row.tier === 'T1');
    const visible = new Set(view.territories.map(row => row.id));
    for (const row of view.sites) for (const area of row.territories || []) visible.add(area.id);
    const territoryIds = areas.map(row => row.id).filter(id => visible.has(id));
    // An occupied site supersedes the last travel fix, including after geography corrections.
    if (site) {
        const point = view.sites.find(row => row.id === site.id);
        return Number.isFinite(point?.x) && Number.isFinite(point.y) ? { x: point.x, y: point.y, territoryIds } : null;
    }
    if (!areas.length || travel?.scopeId !== scopeId || travel.territoryId !== areas[0].id) return null;
    const { x, y } = travel.position || {};
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const marker = { x, y, territoryIds };
    const leg = travel.leg;
    if (leg?.routeId && Number.isFinite(leg.progress) && leg.progress >= 0 && leg.progress <= 1
        && view.routes.some(route => route.id === leg.routeId)) {
        marker.routeId = leg.routeId;
        marker.progress = leg.forward ? leg.progress : 1 - leg.progress;
    }
    return marker;
}

export function projectRoadTraffic(routes, journeys, memo, contact) {
    const time = extractCurrentTimeStr(String(memo || '').match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i)?.[1]);
    const now = parseInWorldTime(time);
    if (!Number.isFinite(now)) return { time: null, travelers: [] };
    const byId = new Map(routes.map(route => [route.id, route]));
    const travelers = [];
    for (const journey of normalizeJourneysList(journeys)) {
        const carrier = journey.payload?.carrier;
        const route = byId.get(journey.routeId);
        if (!carrier || !route || journey.connectionKind !== 'route' || journey.status !== 'in_transit') continue;
        // A parley can outlast the original ETA. Evolution rebases the departure as time advances.
        const held = journey.id === contact?.journeyId && Number.isFinite(contact.at);
        const at = held ? Math.min(now, Math.max(contact.at, journey.departedAtMinutes)) : now;
        if (at < journey.departedAtMinutes || at >= journey.arrivesAtMinutes) continue;
        const progress = journeyPositionAt(journey, route, at);
        if (!Number.isFinite(progress)) continue;
        travelers.push({ routeId: route.id, progress, forward: journey.fromSiteId === route.from,
            name: carrier.name || 'Traveler', count: Number.isInteger(carrier.count) ? carrier.count : 1, held });
    }
    return { time, travelers };
}

export async function worldRequest(context, request) {
    const { repository, lore } = context;
    const { chatId, action, draft, source, mutationId } = request;
    if (action === 'plan-routes') {
        const current = inspect(repository, lore, chatId);
        demand(current.worldMapsEnabled, 'Enable World Maps in Components first.');
        demand(current.world, 'Initialize the world map before generating routes.');
        return populatePlannedRoutes(context, chatId, { mutationId: mutationId || 'adventure-routes' });
    }
    if (action === 'reveal-initial') {
        const current = inspect(repository, lore, chatId);
        if (!current.worldMapsEnabled || !current.world) return { ok: true, skipped: true, sitesRevealed: 0, routesRevealed: 0 };
        return revealInitialWorld(context, chatId, {
            scenario: request.scenario,
            referenceIds: request.referenceIds,
            characterSummary: request.characterSummary,
            mutationId: typeof mutationId === 'string' && mutationId ? mutationId : 'reveal-initial',
        });
    }
    if (action === 'commit') {
        demand(source?.chatId === chatId, 'Campaign mismatch.');
        const current = inspect(repository, lore, chatId);
        demand(current.worldMapsEnabled, 'Enable World Maps in Components first.');
        return commit(context, source, draft, mutationId);
    }
    if (action === 'delete') {
        demand(source?.chatId === chatId, 'Campaign mismatch.');
        demand(typeof mutationId === 'string' && mutationId && mutationId.length <= 256, 'Missing world operation ID.');
        const deleteLocations = request.deleteLocations === true;
        const response = commitGenerationMutation(repository, { mutationId: 'world-delete:' + mutationId,
            request: { action: 'world.delete', source, ...(deleteLocations ? { deleteLocations: true } : {}) }, apply: () => lore.withTransaction(repository.database, view => {
                const current = inspect(repository, view, chatId);
                checkSource(current.source, source);
                const result = view.clearWorldMap({ scopeId: source.scopeId, chatId,
                    mutationId: 'world-delete-lore:' + mutationId, expectedRevision: source.revision });
                let deletedLocations = 0;
                if (deleteLocations) {
                    const locRows = repository.database.prepare(`SELECT e.id, e.public_id, p.public_id AS parentId, b.name, b.revision,
                        (SELECT count(*) FROM scope_books other WHERE other.lorebook_id = b.id) AS scope_count
                        FROM entries e JOIN lorebooks b ON b.id = e.lorebook_id
                        JOIN scope_books s ON s.lorebook_id = b.id
                        LEFT JOIN entries p ON p.id = e.parent_id
                        WHERE s.scope_id = ? AND e.category = 'LOC'
                        AND coalesce(json_extract(e.extra_json,'$.extensions.rpgSkeleton'),0)<>1
                        ORDER BY e.id`).all(source.scopeId);
                    for (const row of locRows) {
                        if (Number(row.scope_count) !== 1) {
                            throw new MultihogStateError(
                                'A selected Location book is shared with another campaign. Separate its ownership before deleting world map locations.',
                                'SHARED_LOREBOOK_CONFLICT', 409);
                        }
                    }
                    if (locRows.length) {
                        const byId = new Map(locRows.map(row => [row.public_id, row]));
                        const depthOf = (row, seen = new Set()) => {
                            if (!row?.parentId || !byId.has(row.parentId) || seen.has(row.public_id)) return 0;
                            seen.add(row.public_id);
                            return 1 + depthOf(byId.get(row.parentId), seen);
                        };
                        const ordered = [...locRows].sort((a, b) => depthOf(b) - depthOf(a) || Number(b.id) - Number(a.id));
                        const deleteIds = ordered.map(row => row.public_id);
                        const removedSet = new Set(deleteIds);
                        const nextScopeState = { ...result.scopeState.value };
                        delete nextScopeState.spatial;
                        for (const key of ['activeRouterKeys', 'activeWorldKeys', 'keywordActivatedKeys', 'pinnedRouterKeys']) {
                            if (Array.isArray(nextScopeState[key])) {
                                nextScopeState[key] = nextScopeState[key].filter(id => !removedSet.has(id));
                            }
                        }
                        const expectedBookRevisions = Object.fromEntries(locRows.map(row => [row.name, Number(row.revision)]));
                        view.commitEntries({
                            scopeId: source.scopeId,
                            chatId,
                            mutationId: 'world-delete-entries:' + mutationId,
                            expectedScopeRevision: result.scopeState.revision,
                            expectedBookRevisions,
                            operations: deleteIds.map(id => ({ op: 'delete', id })),
                            scopeState: nextScopeState,
                        });
                        deletedLocations = deleteIds.length;
                    }
                }
                const nextSource = inspect(repository, view, chatId).source;
                return { ok: true, revision: nextSource.revision, deletedLocations, source: nextSource };
            }) });
        try { lore.reconcileProjections(); } catch { /* Dirty projections retry after the durable commit. */ }
        return response;
    }
    const current = inspect(repository, lore, chatId);
    if (action === 'propose') {
        demand(current.worldMapsEnabled, 'Enable World Maps in Components first.');
        demand(!current.world, 'Campaign already reconciled.');
        const proposal = await propose(context, current);
        const classified = new Set(proposal.locations.map(row => row.id));
        for (const row of current.rows) {
            if (!classified.has(row.id)) {
                proposal.locations.push(row);
                proposal.conflicts.push('Choose a tier for ' + row.label + ' (' + row.id + ').');
            }
        }
        checkSource(inspect(repository, lore, chatId).source, current.source);
        return { source: current.source, draft: proposal, locations: current.rows };
    }
    if (action === 'preview') {
        checkSource(current.source, source);
        return prepareWorldChanges(current, draft, '', true).preview;
    }
    if (!current.worldMapsEnabled) return { active: false, disabled: true, ...(action === 'gm' ? { source: current.source, locations: current.rows } : {}) };
    if (!current.world) return { active: false, ...(action === 'gm' ? { source: current.source, locations: current.rows } : {}) };
    const gm = action === 'gm';
    const recentMessages = repository.database.prepare(
        'SELECT payload_json FROM chat_messages WHERE chat_id=? ORDER BY ordinal DESC LIMIT 24',
    ).all(chatId).reverse().map(row => {
        try { return JSON.parse(row.payload_json); } catch { return null; }
    }).filter(Boolean);
    const loc = resolveCommittedLocation(repository.database, { chatId, scopeId: current.source.scopeId });
    const chain = occupiedLocationChain(current.rows, recentMessages, { spatialOccupancy: loc });
    const view = projectWorld(current.world, current.rows, gm, chain.map(row => row.id));
    const tracker = repository.getStoredComponent('campaign', chatId, 'tracker').value;
    const travel = tracker.partyTravel;
    const party = projectPartyMarker(view, chain, current.source.scopeId, travel);
    if (gm) {
        const map = repository.getStoredComponent('campaign', chatId, 'map').value;
        const contact = travel?.scopeId === current.source.scopeId && loc.isOpenCountry
            ? travel.contact : null;
        view.traffic = projectRoadTraffic(view.routes, map.mapEvolutionJourneys, tracker.currentMemo, contact);
    }
    return { active: true, ...view, ...(party && { party }),
        ...(gm ? { source: current.source, locations: current.rows } : {}) };
}

export async function ensureMapLocation(context, scopeId, site, id, hostId) {
    const { repository, lore, run, job } = context;
    const current = inspect(repository, lore, run.chatId);
    if (!current.worldMapsEnabled) return null;
    if (!current.world && current.rows.some(row => !row.tier)) return null;
    demand(current.source.scopeId === scopeId, 'Campaign scope changed.');
    const named = current.rows.filter(row => row.label.normalize('NFKC').toLowerCase() === site.normalize('NFKC').toLowerCase());
    const matches = id ? current.rows.filter(row => row.id === id)
        : named.length > 1 && hostId ? named.filter(row => row.parentId === hostId) : named;
    demand(matches.length <= 1 && (!id || matches.length), 'Choose one location by ID.');
    const existing = matches[0];
    const children = (context.includeIds || []).filter(key => current.rows.find(row => row.id === key)?.parentId !== existing?.id);
    if (existing && (!hostId || existing.parentId === hostId) && !children.length) return existing;
    const target = { site, id: existing?.id, hostId, children, brief: context.brief };
    if (context.expectedGeography) {
        const { expectedScopeRevision, expectedBookRevisions } = context.expectedGeography;
        if (current.source.revision !== expectedScopeRevision
            || current.source.books.some(row => expectedBookRevisions[row.name] !== row.revision)) {
            throw new MultihogStateError('Map inputs changed before placement.', 'REVISION_CONFLICT', 409);
        }
    }
    const draft = await propose(context, current, target);
    context.signal?.throwIfAborted();
    const result = commit(context, current.source, draft, job.id + ':' + (context.toolCall?.id || 'map'), target);
    context.geographyCommitted?.(result.source);
    return locationRows(repository.database, scopeId).find(row => row.id === result.targetId);
}

/**
 * Hybrid Create Adventure placement: the LLM provides ONLY qualitative spatial intent
 * (`scale`, `layout`, `relativeDistance`, `bearingHint`). Code owns all IDs, exact
 * non-overlapping T1 circles, and guaranteed in-circle T2 coordinates.
 */
export async function planHybridBatchGeometry(context, { chatId, phase, entities, premise = '' }) {
    const { repository, lore, provider, run, directories, readSecret, signal } = context;
    const current = inspect(repository, lore, chatId);
    const db = repository.database;
    const config = !run && repository.getStoredComponent('global', 'current', 'global-config').value;
    const profile = run ? generationProfileFor(run, 'lorebook-agent')
        : config.routerConnectionSource === 'profile'
            ? repository.listGenerationProfiles().find(row => row.id === config.routerConnectionProfileId)
            : readNativeGenerationProfile(repository, {
                expectedRevision: db.prepare('SELECT revision FROM documents WHERE document_type=\'native-settings\' AND document_key=\'current\'').get()?.revision,
            });
    demand(profile, 'Select an available Lorebook Agent connection.');
    resolveProviderEndpoint(profile);
    const secrets = resolveGenerationSecrets(directories, profile.secretRefs, { readSecret });

    const isT1 = phase === 'T1';
    const items = entities.map(e => ({
        label: e.label,
        parentId: e.parentId || null,
        overview: (e.fields || []).find(f => f.key?.toLowerCase() === 'overview')?.value || '',
    }));
    const system = isT1
        ? `You choose qualitative map placement hints for newly created T1 world regions. Code computes all exact coordinates, radii, and non-overlap.
For each region, choose:
- "scale": "compact" (~11 km radius, tight peninsula/crater/small valley), "medium" (~20 km, county/shire/basin), "large" (~38 km, province/belt/range), or "vast" (~75 km, polar waste/desert/sea frontier).
- "layout": "center" (only if the premise implies a central anchor like a crater, capital, or hub) or "outer".
- "bearingHint": 16-point compass direction ("N","NE","E","SE","S","SW","W","NW", etc.) from the world center, or null.
Return JSON only: {"hints":[{"label":"...","scale":"medium","layout":"outer","bearingHint":"NE"}]}`
        : `You choose qualitative placement hints for newly created T2 sites inside their parent T1 regions. Code computes all exact coordinates and spacing.
For each site, choose:
- "relativeDistance": "inner" (near region heart), "mid" (balanced), or "outer" (border/coast/frontier edge).
- "bearingHint": 16-point compass direction ("N","NE","E","SE","S","SW","W","NW", etc.) from its parent region center, or null.
Return JSON only: {"hints":[{"label":"...","relativeDistance":"mid","bearingHint":"SW"}]}`;

    const output = await collectModelText(provider, { profile, secrets, signal, purpose: 'lorebook-agent',
        jobId: context.job?.id, runId: run?.id, messages: [
            { role: 'system', content: system },
            { role: 'user', content: JSON.stringify({ premise, phase, items }) },
        ] }, { errorPrefix: 'HYBRID_GEO_HINTS', maxContextBytes: 256 * 1024, maxOutputBytes: 32 * 1024 });

    let hintsByLabel = new Map();
    try {
        const parsed = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
        for (const h of Array.isArray(parsed?.hints) ? parsed.hints : []) {
            if (h?.label) hintsByLabel.set(String(h.label).trim().toLowerCase(), h);
        }
    } catch {
        // Fallback to clean deterministic defaults if the hint JSON fails to parse.
    }

    const existingCircles = current.world ? territoryGeometry(current.world, current.rows) : {};
    if (isT1) {
        const specs = entities.map((e, idx) => {
            const h = hintsByLabel.get(e.label.trim().toLowerCase()) || {};
            return {
                id: `$created:${idx}`,
                scale: h.scale || 'medium',
                layout: h.layout === 'center' ? 'center' : 'outer',
                bearingHint: h.bearingHint ?? null,
            };
        });
        const circles = placeRegionsFromIntent(specs, { existingCircles });
        const existingKeys = Object.keys(existingCircles);
        const anchorId = existingKeys[0] || Object.keys(circles).find(id => circles[id].x === 0 && circles[id].y === 0) || Object.keys(circles)[0];
        const anchorPoint = existingCircles[anchorId] || circles[anchorId];
        const territories = Object.entries(circles).map(([id, c]) => {
            if (!existingKeys.length && id === anchorId) {
                return { id, radius: c.radius, unit: 'km' };
            }
            const rel = relativePosition(anchorPoint, c);
            return {
                id,
                radius: c.radius,
                unit: 'km',
                placement: rel.distance > 0
                    ? { relativeTo: anchorId, bearing: rel.degrees, distance: Math.round(rel.distance * 1000) / 1000, unit: 'km' }
                    : { relativeTo: anchorId },
            };
        });
        return {
            territories,
            sites: [],
            circles,
            locations: Object.fromEntries(entities.map((_, idx) => [`$batch:${idx}`, {
                parentId: null,
                extensions: { locationTier: 'T1', provisionalName: false },
            }])),
        };
    }

    // T2: place each group strictly inside its committed parent T1 circle.
    const byParent = new Map();
    entities.forEach((e, idx) => {
        if (!byParent.has(e.parentId)) byParent.set(e.parentId, []);
        byParent.get(e.parentId).push({ e, idx });
    });
    const sites = [];
    for (const [parentId, group] of byParent.entries()) {
        const circle = existingCircles[parentId] || { x: 0, y: 0, radius: 20 };
        const existingInParent = current.rows
            .filter(r => r.tier === 'T2' && r.parentId === parentId && current.world?.sites?.[r.id])
            .map(r => current.world.sites[r.id]);
        const specs = group.map(({ e, idx }) => {
            const h = hintsByLabel.get(e.label.trim().toLowerCase()) || {};
            return {
                id: `$created:${idx}`,
                relativeDistance: h.relativeDistance || 'mid',
                bearingHint: h.bearingHint ?? null,
            };
        });
        const placed = placeSitesInTerritory(specs, circle, existingInParent);
        for (const [id, pt] of Object.entries(placed)) {
            const rel = relativePosition(circle, pt);
            sites.push({
                id,
                state: 'hidden',
                placement: rel.distance > 0
                    ? { relativeTo: parentId, bearing: rel.degrees, distance: Math.round(rel.distance * 1000) / 1000, unit: 'km' }
                    : { relativeTo: parentId },
            });
        }
    }
    return {
        territories: [],
        sites,
        locations: Object.fromEntries(entities.map((e, idx) => [`$batch:${idx}`, {
            parentId: e.parentId,
            extensions: { locationTier: 'T2', provisionalName: false },
        }])),
    };
}

/**
 * Deterministic post-placement route generator: code selects a sparse connected set of
 * T2 pairs and rolls 1/2/3 routes per edge (45%/40%/15%). The LLM only fills in names,
 * winding distances (>= minDistanceKm), and optional player-safe flavor.
 */
export async function populatePlannedRoutes(context, chatId, { rng = Math.random, maxPairs = 24, mutationId = 'planned-routes' } = {}) {
    const { repository, lore, provider, run, directories, readSecret, signal } = context;
    const current = inspect(repository, lore, chatId);
    if (!current.worldMapsEnabled || !current.world) return { ok: true, routesAdded: 0, slots: [] };
    const slots = planSiteRoutes(current.world, current.rows, { rng, maxPairs });
    if (!slots.length) return { ok: true, routesAdded: 0, slots: [] };

    const db = repository.database;
    const config = !run && repository.getStoredComponent('global', 'current', 'global-config').value;
    const profile = run ? generationProfileFor(run, 'lorebook-agent')
        : config.routerConnectionSource === 'profile'
            ? repository.listGenerationProfiles().find(row => row.id === config.routerConnectionProfileId)
            : readNativeGenerationProfile(repository, {
                expectedRevision: db.prepare('SELECT revision FROM documents WHERE document_type=\'native-settings\' AND document_key=\'current\'').get()?.revision,
            });
    demand(profile, 'Select an available Lorebook Agent connection.');
    resolveProviderEndpoint(profile);
    const secrets = resolveGenerationSecrets(directories, profile.secretRefs, { readSecret });
    const siteOverviews = new Map(lore.readEntries(current.rows.filter(r => r.tier === 'T2').map(r => r.id))
        .map(row => [row.id, String(row.renderedCore || '').slice(0, 300)]));
    const targetBands = (count, minKm) => {
        const fmt = (lo, hi) => `${Math.ceil(minKm * lo * 10) / 10}–${Math.ceil(minKm * hi * 10) / 10} km`;
        if (count === 1) return [fmt(1.05, 1.35)];
        if (count === 2) return [fmt(1.05, 1.20), fmt(1.38, 1.75)];
        return [fmt(1.05, 1.20), fmt(1.32, 1.60), fmt(1.70, 2.25)];
    };
    const promptSlots = slots.map(s => ({
        from: s.from,
        to: s.to,
        fromLabel: s.fromLabel,
        toLabel: s.toLabel,
        fromOverview: siteOverviews.get(s.from) || '',
        toOverview: siteOverviews.get(s.to) || '',
        routeCount: s.routeCount,
        minDistanceKm: s.minDistanceKm,
        targetDistanceBands: targetBands(s.routeCount, s.minDistanceKm),
    }));
    const system = `You are a tabletop RPG worldbuilder naming overland routes between already-placed T2 sites.
For each slot in slots, return EXACTLY slot.routeCount distinct named routes connecting slot.from and slot.to.
- When routeCount is 2 or 3, give each alternative route a clearly distinct name, travel character, trade-off, AND meaningfully different distance matching slot.targetDistanceBands (one shorter/riskier/rougher direct cut, one longer/safer/winding road or wide circuit around obstacles).
- distance must be a positive number >= slot.minDistanceKm (in km). Never cluster parallel routes within a few percent of each other.
- Set known: false unless lore requires otherwise.
Return JSON only: {"routes":[{"from":"LOC:...","to":"LOC:...","name":"...","distance":12.5,"unit":"km","known":false,"learned":"..."}]}`;
    const output = await collectModelText(provider, { profile, secrets, signal, purpose: 'lorebook-agent',
        jobId: context.job?.id, runId: run?.id, messages: [
            { role: 'system', content: system },
            { role: 'user', content: JSON.stringify({ slots: promptSlots }) },
        ] }, { errorPrefix: 'PLANNED_ROUTES', maxContextBytes: 512 * 1024, maxOutputBytes: 64 * 1024 });
    let parsed;
    try { parsed = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); } catch {
        throw new MultihogStateError('The Lorebook Agent returned invalid route JSON.', 'INVALID_GEOGRAPHY', 502);
    }
    const slotByKey = new Map(slots.map(s => [[s.from, s.to].sort().join('/'), s]));
    const countByKey = new Map();
    const seenNames = new Set();
    const accepted = [];
    for (const r of Array.isArray(parsed.routes) ? parsed.routes : []) {
        const key = [r?.from, r?.to].sort().join('/');
        const slot = slotByKey.get(key);
        const name = String(r?.name || '').trim();
        if (!slot || !name) continue;
        const used = countByKey.get(key) || 0;
        if (used >= slot.routeCount) continue;
        const nameKey = `${key}::${name.toLowerCase()}`;
        if (seenNames.has(nameKey)) continue;
        seenNames.add(nameKey);
        countByKey.set(key, used + 1);
        const rawDist = Number(r.distance);
        const distance = Number.isFinite(rawDist) && rawDist >= slot.minDistanceKm
            ? Math.round(rawDist * 10) / 10
            : Math.ceil(slot.minDistanceKm * 1.15 * 10) / 10;
        accepted.push({
            from: slot.from,
            to: slot.to,
            name: name.slice(0, 120),
            distance,
            unit: 'km',
            known: Boolean(r.known),
            ...(typeof r.learned === 'string' && r.learned.trim() ? { learned: r.learned.trim().slice(0, 1000) } : {}),
        });
    }
    if (!accepted.length) return { ok: true, routesAdded: 0, slots };
    // Enforce meaningful length spread between parallel alternatives if the LLM clustered them tightly.
    const acceptedByKey = new Map();
    for (const r of accepted) {
        const key = [r.from, r.to].sort().join('/');
        if (!acceptedByKey.has(key)) acceptedByKey.set(key, []);
        acceptedByKey.get(key).push(r);
    }
    for (const [key, list] of acceptedByKey.entries()) {
        if (list.length < 2) continue;
        const slot = slotByKey.get(key);
        const minKm = slot.minDistanceKm;
        list.sort((a, b) => a.distance - b.distance);
        for (let idx = 1; idx < list.length; idx++) {
            const minGap = Math.max(minKm * 0.22, list[idx - 1].distance * 0.20);
            if (list[idx].distance < list[idx - 1].distance + minGap) {
                list[idx].distance = Math.round((list[idx - 1].distance + minGap) * 10) / 10;
            }
        }
    }
    const response = commitGenerationMutation(repository, {
        mutationId: 'world-routes:' + mutationId,
        request: { action: 'world.routes', source: current.source, routes: accepted },
        apply: () => lore.withTransaction(repository.database, view => {
            const live = inspect(repository, view, chatId);
            checkSource(live.source, current.source);
            const res = view.commitEntries({
                scopeId: live.source.scopeId,
                chatId,
                mutationId: 'world-routes-lore:' + mutationId,
                expectedScopeRevision: live.source.revision,
                expectedBookRevisions: Object.fromEntries(live.source.books.map(b => [b.name, b.revision])),
                operations: [],
                geography: { territories: [], sites: [], routes: accepted },
                manualWorld: true,
            });
            return { ok: true, routesAdded: accepted.length, revision: res.scopeState.revision, routes: accepted };
        }),
    });
    try { lore.reconcileProjections(); } catch { /* Dirty projections retry after the durable commit. */ }
    return { ...response, slots };
}

const KNOWLEDGE_RANK = Object.freeze({ hidden: 0, known: 1, located: 2, visited: 3 });

/**
 * Reveal logically known starting sites and overland routes when Create Adventure finalizes,
 * keeping undiscovered places and secret/distant routes hidden until play reveals them.
 */
export async function revealInitialWorld(context, chatId, { scenario = '', referenceIds = [], characterSummary = '', mutationId = 'reveal-initial' } = {}) {
    const { repository, lore, provider, run, directories, readSecret, signal } = context;
    const current = inspect(repository, lore, chatId);
    if (!current.worldMapsEnabled || !current.world) return { ok: true, skipped: true, sitesRevealed: 0, routesRevealed: 0 };
    const siteIds = Object.keys(current.world.sites || {});
    if (!siteIds.length) return { ok: true, skipped: true, sitesRevealed: 0, routesRevealed: 0 };

    const db = repository.database;
    const config = !run && repository.getStoredComponent('global', 'current', 'global-config').value;
    const profile = run ? generationProfileFor(run, 'lorebook-agent')
        : config.routerConnectionSource === 'profile'
            ? repository.listGenerationProfiles().find(row => row.id === config.routerConnectionProfileId)
            : readNativeGenerationProfile(repository, {
                expectedRevision: db.prepare('SELECT revision FROM documents WHERE document_type=\'native-settings\' AND document_key=\'current\'').get()?.revision,
            });
    demand(profile, 'Select an available Lorebook Agent connection.');
    resolveProviderEndpoint(profile);
    const secrets = resolveGenerationSecrets(directories, profile.secretRefs, { readSecret });

    const rowById = new Map(current.rows.map(row => [row.id, row]));
    const siteOverviews = new Map(lore.readEntries(siteIds).map(row => [row.id, String(row.renderedCore || '').slice(0, 220)]));
    const sitesPayload = siteIds.map(id => {
        const site = current.world.sites[id];
        const row = rowById.get(id);
        return {
            id,
            label: row?.label || id,
            currentState: site.state || 'hidden',
            overview: siteOverviews.get(id) || '',
        };
    });
    const territoriesPayload = Object.entries(current.world.territories || {}).map(([id, circle]) => {
        const row = current.rows.find(r => r.id === id);
        return {
            id,
            label: row?.label || id,
            radiusKm: circle.radius,
            currentState: circle.state || 'auto',
        };
    });
    const routesPayload = (current.world.routes || []).map(route => ({
        id: route.id,
        from: route.from,
        to: route.to,
        name: route.name,
        distanceKm: route.distance,
        known: Boolean(route.known),
    }));

    const system = `You are a tabletop RPG world state initializer deciding what the player character knows on Turn 1 of a new adventure.
Given the opening scenario, referenced lore IDs, character summary, and the world map's territories, sites, and routes, return ONLY the territories, sites, and routes that should logically be revealed at campaign start. Keep everything else hidden.
Territory states (T1):
- "visited": the starting territory where the opening scene begins (especially when starting in open country without a starting site).
- "known" or "located": neighboring or explicitly referenced territories the character logically knows.
Site states (T2):
- "visited": ONLY the exact starting site(s) where the opening scene begins (typically 0 when starting in open country, or 1 when starting inside a site).
- "located": places whose location the character would logically know on their map (nearby towns, well-known regional landmarks, or destinations explicitly located in the opening/background).
- "known": places the character has heard of by name or rumor without knowing the exact coordinates.
Leave undiscovered, remote, or secret territories and sites omitted.
Routes:
- Return only routes that should be set to known: true (common overland roads/paths connecting visited/located sites, or routes explicitly known in the opening/background). Leave secret tracks, smuggler trails, and routes into hidden areas omitted.
Keep "learned" to one short sentence explaining how the character knows it.
Return JSON only: {"territories":[{"id":"LOC:...","state":"visited"}],"sites":[{"id":"LOC:...","state":"visited","learned":"..."}],"routes":[{"id":"...","known":true,"learned":"..."}]}`;

    const userPayload = {
        openingScenario: String(scenario || '').slice(0, 3000),
        referencedLoreIds: Array.isArray(referenceIds) ? referenceIds.slice(0, 40) : [],
        characterSummary: String(characterSummary || '').slice(0, 1000),
        territories: territoriesPayload,
        sites: sitesPayload,
        routes: routesPayload,
    };

    const output = await collectModelText(provider, { profile, secrets, signal, purpose: 'lorebook-agent',
        jobId: context.job?.id, runId: run?.id, messages: [
            { role: 'system', content: system },
            { role: 'user', content: JSON.stringify(userPayload) },
        ] }, { errorPrefix: 'REVEAL_INITIAL_WORLD', maxContextBytes: 512 * 1024, maxOutputBytes: 32 * 1024 });

    let parsed;
    try { parsed = JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); } catch {
        throw new MultihogStateError('The Lorebook Agent returned invalid initial discovery JSON.', 'INVALID_GEOGRAPHY', 502);
    }

    const territoryUpdates = [];
    const seenTerritories = new Set();
    for (const item of Array.isArray(parsed.territories) ? parsed.territories : []) {
        const id = String(item?.id || '');
        const existing = current.world.territories?.[id];
        const nextState = String(item?.state || '');
        if (!existing || seenTerritories.has(id) || !(nextState in KNOWLEDGE_RANK)) continue;
        const oldRank = existing.state ? (KNOWLEDGE_RANK[existing.state] ?? 0) : 0;
        const newRank = KNOWLEDGE_RANK[nextState];
        if (newRank <= oldRank) continue;
        seenTerritories.add(id);
        territoryUpdates.push({ id, state: nextState });
    }

    const siteUpdates = [];
    const seenSites = new Set();
    for (const item of Array.isArray(parsed.sites) ? parsed.sites : []) {
        const id = String(item?.id || '');
        const existing = current.world.sites[id];
        const nextState = String(item?.state || '');
        if (!existing || seenSites.has(id) || !(nextState in KNOWLEDGE_RANK)) continue;
        const oldRank = KNOWLEDGE_RANK[existing.state] ?? 0;
        const newRank = KNOWLEDGE_RANK[nextState];
        if (newRank <= oldRank) continue;
        seenSites.add(id);
        const learned = typeof item.learned === 'string' && item.learned.trim()
            ? item.learned.trim().slice(0, 1000)
            : (existing.learned || '');
        siteUpdates.push({ id, state: nextState, ...(learned ? { learned } : {}) });
    }

    const routeById = new Map((current.world.routes || []).map(r => [r.id, r]));
    const routeUpdates = [];
    const seenRoutes = new Set();
    for (const item of Array.isArray(parsed.routes) ? parsed.routes : []) {
        const id = String(item?.id || '');
        const existing = routeById.get(id);
        if (!existing || seenRoutes.has(id) || existing.known === true || item?.known !== true) continue;
        seenRoutes.add(id);
        const learned = typeof item.learned === 'string' && item.learned.trim()
            ? item.learned.trim().slice(0, 1000)
            : (existing.learned || '');
        routeUpdates.push({
            id: existing.id,
            from: existing.from,
            to: existing.to,
            name: existing.name,
            distance: existing.distance,
            unit: 'km',
            known: true,
            ...(learned ? { learned } : {}),
        });
    }

    if (!territoryUpdates.length && !siteUpdates.length && !routeUpdates.length) {
        return { ok: true, territoriesRevealed: 0, sitesRevealed: 0, routesRevealed: 0 };
    }

    const response = commitGenerationMutation(repository, {
        mutationId: 'world-reveal:' + mutationId,
        request: { action: 'world.reveal', source: current.source, territories: territoryUpdates, sites: siteUpdates, routes: routeUpdates },
        apply: () => lore.withTransaction(repository.database, view => {
            const live = inspect(repository, view, chatId);
            checkSource(live.source, current.source);
            const res = view.commitEntries({
                scopeId: live.source.scopeId,
                chatId,
                mutationId: 'world-reveal-lore:' + mutationId,
                expectedScopeRevision: live.source.revision,
                expectedBookRevisions: Object.fromEntries(live.source.books.map(b => [b.name, b.revision])),
                operations: [],
                geography: { territories: territoryUpdates, sites: siteUpdates, routes: routeUpdates },
                manualWorld: true,
            });
            return { ok: true, territoriesRevealed: territoryUpdates.length, sitesRevealed: siteUpdates.length, routesRevealed: routeUpdates.length, revision: res.scopeState.revision };
        }),
    });
    try { lore.reconcileProjections(); } catch { /* Dirty projections retry after the durable commit. */ }
    return response;
}
