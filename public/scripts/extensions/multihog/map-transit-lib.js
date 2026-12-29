/**
 * Pure cross-map transit helpers shared by server execution, validators, and tests.
 * No browser or Node-only imports so Vitest and Node share one contract.
 */

import {
    assetOccupiesMap,
    normalizeDungeonMapDocument,
} from './dungeon-reality.js';
import { generateUuid } from '../../multihog/uuid.js';

export const MAX_STORED_ARRIVED_JOURNEYS = 50;
export const MAX_CHECKED_JOURNEY_IDS = 50;
export const MAX_OVERLAND_TRAVEL_MINUTES = 525600;
export const TRAVEL_POSTURES = Object.freeze(['conspicuous', 'normal', 'cautious', 'evasive']);
const COMPASS_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

function clone(value) {
    return value === undefined ? undefined : structuredClone(value);
}

function defaultUuid() {
    return generateUuid();
}

function bearingAndDistance(fromPoint, toPoint) {
    if (!fromPoint || !toPoint) return null;
    if (![fromPoint.x, fromPoint.y, toPoint.x, toPoint.y].every(Number.isFinite)) return null;
    const dx = toPoint.x - fromPoint.x;
    const dy = toPoint.y - fromPoint.y;
    const degrees = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
    return {
        distance: Math.hypot(dx, dy),
        bearing: COMPASS_16[Math.round(degrees / 22.5) % 16],
    };
}

/**
 * Strip `[PRIVATE: ...]` inline blocks and everything from `[PRIVATE]` onward
 * so baseline regional overviews never leak GM secrets.
 */
export function stripPrivateMarkers(text) {
    let source = String(text || '');
    if (!source) return '';
    // Remove bracketed inline [PRIVATE: ...] tags first (non-greedy).
    source = source.replace(/\[PRIVATE\s*:[^\]]*\]/gi, '');
    // Then truncate at a bare [PRIVATE] section marker if present.
    const bareIdx = source.search(/\[PRIVATE\]/i);
    if (bareIdx >= 0) source = source.slice(0, bareIdx);
    return source.replace(/\s+/g, ' ').trim();
}

export function normalizeJourney(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const id = String(raw.id || '').trim();
    const fromSiteId = String(raw.fromSiteId || '').trim();
    const toSiteId = String(raw.toSiteId || '').trim();
    const entityId = String(raw.entityId || '').trim();
    const status = raw.status === 'arrived' || raw.status === 'destroyed' ? raw.status : 'in_transit';
    if (!id || !fromSiteId || !toSiteId || !entityId) return null;
    const departedAtMinutes = Number.isFinite(raw.departedAtMinutes) ? Math.floor(raw.departedAtMinutes) : null;
    const travelMinutes = Number.isFinite(raw.travelMinutes) ? Math.floor(raw.travelMinutes) : null;
    const arrivesAtMinutes = Number.isFinite(raw.arrivesAtMinutes) ? Math.floor(raw.arrivesAtMinutes) : null;
    if (departedAtMinutes === null || travelMinutes === null || arrivesAtMinutes === null) return null;
    const entryAreaId = raw.entryAreaId ? String(raw.entryAreaId).trim() : null;
    const rawPosture = String(raw.travelPosture || '').trim().toLowerCase();
    const travelPosture = TRAVEL_POSTURES.includes(rawPosture) ? rawPosture : 'normal';
    const startProgress = Number.isFinite(raw.startProgress)
        ? Math.max(0, Math.min(0.999, Number(raw.startProgress)))
        : 0;
    const checkedJourneyIds = [];
    if (Array.isArray(raw.checkedJourneyIds)) {
        const seenChecked = new Set();
        for (const item of raw.checkedJourneyIds) {
            const checkedId = String(item || '').trim();
            if (!checkedId || seenChecked.has(checkedId)) continue;
            seenChecked.add(checkedId);
            checkedJourneyIds.push(checkedId);
        }
    }
    const handoffRaw = raw.handoff && typeof raw.handoff === 'object' ? raw.handoff : {};
    const sourceThreadIds = Array.isArray(handoffRaw.sourceThreadIds)
        ? handoffRaw.sourceThreadIds.map(item => String(item || '').trim()).filter(Boolean).slice(0, 12)
        : [];
    const payload = status === 'in_transit' && raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
        && raw.payload.carrier && typeof raw.payload.carrier === 'object' && !Array.isArray(raw.payload.carrier)
        ? clone(raw.payload)
        : null;
    const stockManifest = countedJourneyStock(payload?.cargo || raw.stockManifest);
    return {
        id,
        status,
        departureOperationId: String(raw.departureOperationId || '').trim(),
        arrivalOperationId: String(raw.arrivalOperationId || '').trim(),
        fromSiteId,
        toSiteId,
        connectionKind: raw.connectionKind === 'gateway' ? 'gateway' : 'route',
        routeId: String(raw.routeId || '').trim(),
        distanceKm: Number.isFinite(raw.distanceKm) ? raw.distanceKm : null,
        entryAreaId: entryAreaId || null,
        departedAtMinutes,
        departedAtLabel: String(raw.departedAtLabel || '').trim(),
        travelMinutes,
        arrivesAtMinutes,
        arrivesAtLabel: String(raw.arrivesAtLabel || '').trim(),
        travelPosture,
        startProgress,
        checkedJourneyIds: checkedJourneyIds.slice(-MAX_CHECKED_JOURNEY_IDS),
        entityId,
        payload,
        ...(Object.hasOwn(raw, 'delayMinutes') ? { delayMinutes: clone(raw.delayMinutes) } : {}),
        ...(Object.hasOwn(raw, 'pending') ? { pending: clone(raw.pending) } : {}),
        ...(stockManifest.length ? { stockManifest } : {}),
        handoff: {
            observable: String(handoffRaw.observable || '').trim(),
            actorIntent: String(handoffRaw.actorIntent || '').trim(),
            sourceThreadIds,
        },
    };
}

export function countedJourneyStock(cargo) {
    if (!Array.isArray(cargo)) return [];
    return cargo.filter(item => ['OBJECT', 'LOOT'].includes(item?.kind) && typeof item.name === 'string'
        && Number.isSafeInteger(item.count) && item.count > 0)
        .map(({ kind, name, count }) => ({ kind, name, count }));
}

export function normalizeJourneysList(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
        const normalized = normalizeJourney(item);
        if (!normalized || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        out.push(normalized);
    }
    return out;
}

function truncateAtWord(text, maxLen) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (maxLen <= 0) return '';
    if (clean.length <= maxLen) return clean;
    if (maxLen <= 1) return '…'.slice(0, maxLen);
    const slice = clean.slice(0, maxLen - 1);
    const lastSpace = slice.lastIndexOf(' ');
    const cut = lastSpace >= Math.floor((maxLen - 1) * 0.5) ? slice.slice(0, lastSpace) : slice;
    return `${cut.replace(/[\s,;:.—-]+$/, '')}…`;
}

export function describeCarrierForObservable(carrier, cargo, { fromSiteLabel = '', routeName = '', connectionKind = 'route' } = {}) {
    const count = Number.isInteger(carrier?.count) && carrier.count > 1 ? carrier.count : 0;
    const head = count ? `${count} ${carrier.name}` : String(carrier?.name || 'An arriving group').trim();
    const cargoNames = (Array.isArray(cargo) ? cargo : [])
        .map(item => String(item?.name || '').trim())
        .filter(Boolean);
    const carrying = cargoNames.length ? ` carrying ${cargoNames.join(', ')}` : '';
    if (connectionKind === 'gateway') {
        const via = routeName ? ` through ${routeName}` : ' through the hosted gateway';
        const from = fromSiteLabel ? ` from ${fromSiteLabel}` : '';
        return `${head}${carrying} emerged${via}${from}.`;
    }
    const road = routeName ? ` via ${routeName}` : (fromSiteLabel ? ` from ${fromSiteLabel}` : '');
    return `${head}${carrying} arrived${road}.`;
}

export function buildJourneyFromDeparture(departure, {
    operationId,
    departedAtMinutes,
    departedAtLabel = '',
    arrivesAtMinutes,
    arrivesAtLabel = '',
    fromSiteLabel = '',
    routeName = '',
    sourceThreadIds = [],
    idGenerator = defaultUuid,
} = {}) {
    const carrier = clone(departure.carrier);
    const cargo = Array.isArray(departure.cargo) ? departure.cargo.map(clone) : [];
    const connectionKind = departure.connectionKind === 'gateway' ? 'gateway' : 'route';
    const resolvedRouteName = String(routeName || departure.routeName || '').trim();
    const observable = describeCarrierForObservable(carrier, cargo, {
        fromSiteLabel: String(fromSiteLabel || '').trim(),
        routeName: resolvedRouteName,
        connectionKind,
    });
    const purpose = String(departure.purpose || '').trim();
    const cause = String(departure.cause || '').trim();
    let actorIntent = purpose || cause;
    if (purpose && cause) {
        const pLow = purpose.toLowerCase();
        const cLow = cause.toLowerCase();
        if (pLow.includes(cLow)) actorIntent = purpose;
        else if (cLow.includes(pLow)) actorIntent = cause;
        else actorIntent = `${purpose} — ${cause}`;
    }
    return normalizeJourney({
        id: idGenerator(),
        status: 'in_transit',
        departureOperationId: String(operationId || '').trim(),
        arrivalOperationId: '',
        fromSiteId: departure.fromSiteId,
        toSiteId: departure.toSiteId,
        connectionKind: departure.connectionKind === 'gateway' ? 'gateway' : 'route',
        routeId: departure.routeId || '',
        distanceKm: Number.isFinite(departure.distanceKm) ? departure.distanceKm : null,
        entryAreaId: departure.entryAreaId || null,
        departedAtMinutes,
        departedAtLabel,
        travelMinutes: departure.travelMinutes,
        arrivesAtMinutes,
        arrivesAtLabel,
        travelPosture: departure.travelPosture || 'normal',
        startProgress: 0,
        checkedJourneyIds: [],
        entityId: departure.entityId || carrier.entity_id,
        payload: { carrier, cargo },
        handoff: {
            observable,
            actorIntent,
            sourceThreadIds,
        },
    });
}

/**
 * Append incoming journeys idempotently by `(departureOperationId, entityId)`.
 * Keeps all `in_transit` records intact and bounds `arrived` audit records.
 */
export function appendJourneys(existing, incoming, { maxArrived = MAX_STORED_ARRIVED_JOURNEYS } = {}) {
    const current = normalizeJourneysList(existing);
    const keys = new Set(current.map(j => `${j.departureOperationId}\0${j.entityId}`));
    const merged = [...current];
    for (const raw of (Array.isArray(incoming) ? incoming : [])) {
        const next = normalizeJourney(raw);
        if (!next) continue;
        const key = `${next.departureOperationId}\0${next.entityId}`;
        if (next.departureOperationId && keys.has(key)) continue;
        if (merged.some(j => j.id === next.id)) continue;
        keys.add(key);
        merged.push(next);
    }
    const active = merged.filter(j => j.status === 'in_transit');
    const retired = merged.filter(j => j.status !== 'in_transit');
    const boundedLimit = Math.max(0, Math.floor(Number(maxArrived) || 0));
    const keptRetired = boundedLimit === 0 ? [] : retired.slice(-boundedLimit);
    return [...active, ...keptRetired];
}

/**
 * Select `in_transit` journeys due at or before `currentMinutes`,
 * sorted deterministically by `(arrivesAtMinutes ASC, id ASC)`.
 */
export function dueJourneysAt(journeys, currentMinutes, { siteIds = null } = {}) {
    if (!Number.isFinite(currentMinutes)) return [];
    const allowedSites = Array.isArray(siteIds) ? new Set(siteIds.map(id => String(id || '').trim()).filter(Boolean)) : null;
    return normalizeJourneysList(journeys)
        .filter(j => j.status === 'in_transit'
            && j.arrivesAtMinutes <= currentMinutes
            && (!allowedSites || allowedSites.has(j.toSiteId)))
        .sort((a, b) => (a.arrivesAtMinutes - b.arrivesAtMinutes) || a.id.localeCompare(b.id));
}

function allocateUniqueAssetId(usedIds, preferredId) {
    const base = String(preferredId || 'asset').trim() || 'asset';
    if (!usedIds.has(base)) {
        usedIds.add(base);
        return base;
    }
    for (let suffix = 2; suffix < 10000; suffix++) {
        const candidate = `${base}-${suffix}`;
        if (!usedIds.has(candidate)) {
            usedIds.add(candidate);
            return candidate;
        }
    }
    const fallback = `${base}-${defaultUuid().slice(0, 8)}`;
    usedIds.add(fallback);
    return fallback;
}

/**
 * Deterministically land an `in_transit` journey into a destination map document.
 * Enforces idempotency, `entity_id` deduplication, collision-safe local IDs,
 * and recursive cargo location remapping.
 */
export function applyJourneyArrivalToDocument(document, journeyRaw, { currentTime = '' } = {}) {
    const journey = normalizeJourney(journeyRaw);
    const working = normalizeDungeonMapDocument(clone(document), document?.site);
    if (!journey) {
        return { ok: false, error: 'Invalid journey record.' };
    }
    const arrivalOperationId = `arrive:${journey.id}`;
    if (journey.status !== 'in_transit' || !journey.payload?.carrier) {
        return {
            ok: true,
            alreadyApplied: true,
            document: working,
            arrivalOperationId,
            localCarrierId: '',
            localCargoIds: [],
            thread: null,
        };
    }
    const existingByEntity = working.assets.find(asset =>
        asset.entity_id && asset.entity_id === journey.entityId && assetOccupiesMap(asset));
    if (existingByEntity) {
        return {
            ok: true,
            alreadyApplied: true,
            document: working,
            arrivalOperationId,
            localCarrierId: existingByEntity.id,
            localCargoIds: [],
            thread: null,
        };
    }

    const areaExists = working.areas.some(area => area.id === journey.entryAreaId);
    const resolvedAreaId = areaExists ? journey.entryAreaId : working.areas[0]?.id;
    if (!resolvedAreaId) {
        return { ok: false, error: 'Destination map has no areas.' };
    }

    const usedIds = new Set(working.assets.map(asset => asset.id));
    const oldToNew = new Map();
    const carrierRaw = clone(journey.payload.carrier);
    if (!carrierRaw || typeof carrierRaw !== 'object' || Array.isArray(carrierRaw)) {
        return { ok: false, error: 'Journey payload carrier is invalid.' };
    }
    if (journey.payload.cargo !== undefined && !Array.isArray(journey.payload.cargo)) {
        return { ok: false, error: 'Journey payload cargo must be an array.' };
    }
    const rawCargoItems = journey.payload.cargo || [];
    for (const item of rawCargoItems) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id.trim()) {
            return { ok: false, error: 'Journey payload cargo contains an invalid item.' };
        }
    }
    if (journey.payload.passengers !== undefined && !Array.isArray(journey.payload.passengers)) {
        return { ok: false, error: 'Journey payload passengers must be an array.' };
    }
    const rawPassengerItems = journey.payload.passengers || [];
    for (const item of rawPassengerItems) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { ok: false, error: 'Journey payload passengers contains an invalid item.' };
        }
    }
    const oldCarrierId = carrierRaw.id;
    const localCarrierId = allocateUniqueAssetId(usedIds, oldCarrierId);
    oldToNew.set(oldCarrierId, localCarrierId);

    const offMapStates = new Set(['LEFT', 'REMOVED', 'DEAD', 'DESTROYED']);
    const carrierState = offMapStates.has(String(carrierRaw.state || '').toUpperCase())
        ? 'ACTIVE'
        : (carrierRaw.state || 'ACTIVE');

    const arrivedCarrier = {
        ...carrierRaw,
        id: localCarrierId,
        entity_id: journey.entityId,
        location: resolvedAreaId,
        state: carrierState,
        knowledge: 'UNREVEALED',
        origin: 'MAP_EVOLUTION',
    };
    delete arrivedCarrier.last_location;

    const cargoRawList = rawCargoItems.map(clone);
    const localCargoIds = [];
    const cargoDrafts = [];
    for (const item of cargoRawList) {
        const oldId = item.id;
        // Deduplicate carried items if somehow already occupying this map by entity_id.
        if (item.entity_id) {
            const existingCargo = working.assets.find(asset => asset.entity_id === item.entity_id && assetOccupiesMap(asset));
            if (existingCargo) {
                oldToNew.set(oldId, existingCargo.id);
                continue;
            }
        }
        const nextId = allocateUniqueAssetId(usedIds, oldId);
        oldToNew.set(oldId, nextId);
        localCargoIds.push(nextId);
        cargoDrafts.push({ item, nextId });
    }
    const arrivedCargo = cargoDrafts.map(({ item, nextId }) => {
        const nextLocation = oldToNew.get(item.location) || localCarrierId;
        const nextItem = {
            ...item,
            id: nextId,
            location: nextLocation,
            knowledge: 'UNREVEALED',
            origin: 'MAP_EVOLUTION',
        };
        delete nextItem.last_location;
        return nextItem;
    });

    const passengerRawList = rawPassengerItems.map(clone);
    const localPassengerIds = [], arrivedPassengers = [];
    for (const item of passengerRawList) {
        const oldId = item.id || item.name || 'passenger';
        if (item.entity_id) {
            const existingPassenger = working.assets.find(asset => asset.entity_id === item.entity_id && assetOccupiesMap(asset));
            if (existingPassenger) {
                oldToNew.set(oldId, existingPassenger.id);
                continue;
            }
        }
        const nextId = allocateUniqueAssetId(usedIds, oldId);
        oldToNew.set(oldId, nextId);
        localPassengerIds.push(nextId);
        const arrivedPassenger = {
            ...item,
            id: nextId,
            location: resolvedAreaId,
            knowledge: 'UNREVEALED',
            origin: 'MAP_EVOLUTION',
        };
        delete arrivedPassenger.last_location;
        arrivedPassengers.push(arrivedPassenger);
    }
    working.assets.push(arrivedCarrier, ...arrivedCargo, ...arrivedPassengers);
    const nextDocument = normalizeDungeonMapDocument(working, working.site);
    const at = journey.arrivesAtLabel || currentTime || '';
    const MAX_THREAD_CAUSE = 240;
    const INTENT_PREFIX = ' [PRIVATE INTENT: ';
    const INTENT_SUFFIX = ']';
    let cause;
    if (journey.handoff.actorIntent) {
        const obs = truncateAtWord(journey.handoff.observable, 110);
        const remaining = MAX_THREAD_CAUSE - obs.length - INTENT_PREFIX.length - INTENT_SUFFIX.length;
        const intent = remaining > 0 ? truncateAtWord(journey.handoff.actorIntent, remaining) : '';
        cause = intent ? `${obs}${INTENT_PREFIX}${intent}${INTENT_SUFFIX}` : truncateAtWord(journey.handoff.observable, MAX_THREAD_CAUSE);
    } else {
        cause = truncateAtWord(journey.handoff.observable, MAX_THREAD_CAUSE);
    }
    const thread = {
        id: arrivalOperationId,
        at,
        status: 'open',
        op: 'ARRIVE_ASSET',
        subjectId: localCarrierId,
        actor: journey.fromSiteId,
        cause,
        summary: `ARRIVE_ASSET ${localCarrierId} at ${resolvedAreaId}: ${journey.handoff.observable}`,
    };
    return {
        ok: true,
        alreadyApplied: false,
        document: nextDocument,
        arrivalOperationId,
        localCarrierId,
        localCargoIds,
        localPassengerIds,
        resolvedAreaId,
        thread,
    };
}

function leafSiteName(siteRoot) {
    const parts = String(siteRoot || '').split(',').map(part => part.trim()).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(siteRoot || '').trim();
}

/**
 * Summarize ONLY the physical entrance / obstruction state at a hosted gateway area.
 * Excludes living actors, loot, buildings, and every other area on the map.
 */
export function summarizeGatewayBoundary(document, areaId, gatewayAsset = null, { maxChars = 320 } = {}) {
    const area = (Array.isArray(document?.areas) ? document.areas : []).find(item => item?.id === areaId);
    if (!area) return '';
    const assets = Array.isArray(document?.assets) ? document.assets : [];
    const gw = gatewayAsset || assets.find(asset =>
        asset?.location === areaId
        && ['SUBDUNGEON', 'SUBINTERIOR'].includes(String(asset.kind || '').toUpperCase())
        && assetOccupiesMap(asset)) || null;
    const parts = [];
    if (gw) {
        const cleaned = stripPrivateMarkers(gw.detail || '');
        parts.push(`${gw.name} [${gw.state}]${cleaned ? `: ${cleaned}` : ''}`);
    }
    const obstructions = assets
        .filter(asset => asset?.location === areaId
            && ['OBJECT', 'TRAP', 'HAZARD'].includes(String(asset.kind || '').toUpperCase())
            && assetOccupiesMap(asset))
        .slice(0, 5);
    for (const item of obstructions) {
        const cleaned = stripPrivateMarkers(item.detail || '');
        parts.push(`${item.name} [${item.kind}/${item.state}]${cleaned ? `: ${cleaned}` : ''}`);
    }
    const geometry = (Array.isArray(area.geometry) ? area.geometry : [])
        .map(line => stripPrivateMarkers(line))
        .filter(Boolean);
    if (geometry.length) {
        const joinedExisting = parts.join(' ').toLowerCase();
        const extra = geometry.filter(line => !joinedExisting.includes(line.toLowerCase()));
        if (extra.length) parts.push(extra.join(' '));
    }
    const header = `${area.name} [${area.id}]`;
    const summary = parts.length ? `${header} — ${parts.join('; ')}` : header;
    return truncateAtWord(summary, maxChars);
}

/**
 * Build authoritative bidirectional hosted gateway links from mapped sites'
 * `hostEntryId` / `hostAreaId` foreign keys.
 */
export function buildHostedGatewaysForSites(sites, { pendingDocsBySite = null } = {}) {
    if (!Array.isArray(sites) || !sites.length) return [];
    const byId = new Map(sites.filter(site => site?.entryId).map(site => [site.entryId, site]));
    const gateways = [];
    for (const child of sites) {
        if (!child?.entryId || !child.hostEntryId) continue;
        const parent = byId.get(child.hostEntryId);
        if (!parent) continue;
        const parentDoc = pendingDocsBySite?.get(parent.entryId) || parent.document;
        const childDoc = pendingDocsBySite?.get(child.entryId) || child.document;
        const parentAreas = Array.isArray(parentDoc?.areas) ? parentDoc.areas : [];
        const childAreas = Array.isArray(childDoc?.areas) ? childDoc.areas : [];
        const parentAreaId = child.hostAreaId && parentAreas.some(a => a.id === child.hostAreaId)
            ? child.hostAreaId
            : (parentAreas[0]?.id || null);
        const childAreaId = childAreas[0]?.id || null;
        const childLeaf = leafSiteName(child.siteRoot || child.label || child.entryId);
        const candidateAssets = (Array.isArray(parentDoc?.assets) ? parentDoc.assets : [])
            .filter(asset => asset?.location === parentAreaId
                && ['SUBDUNGEON', 'SUBINTERIOR'].includes(String(asset.kind || '').toUpperCase())
                && assetOccupiesMap(asset));
        const gatewayAsset = candidateAssets.find(asset =>
            String(asset.name || '').trim().toLowerCase() === childLeaf.toLowerCase())
            || candidateAssets[0]
            || null;
        gateways.push({
            id: `gateway:${child.entryId}`,
            connectionKind: 'gateway',
            name: gatewayAsset?.name || `${childLeaf} gateway`,
            from: parent.entryId,
            to: child.entryId,
            fromLabel: parent.siteRoot || parent.entryId,
            toLabel: child.siteRoot || child.entryId,
            fromAreaId: parentAreaId,
            toAreaId: childAreaId,
            distance: 0,
            parentBoundarySummary: summarizeGatewayBoundary(parentDoc, parentAreaId, gatewayAsset),
            childBoundarySummary: summarizeGatewayBoundary(childDoc, childAreaId, null),
        });
    }
    return gateways;
}

/**
 * Format objective outgoing routes and hosted gateways for a site's Evolution prompt.
 * Never gates on player discovery (`route.known` / `site.state`) and never
 * outputs player-side `route.learned` / `site.learned` or live destination interiors.
 */
export function formatOutgoingRoutesForEvolution({
    siteId,
    siteLabel = '',
    routes = [],
    gateways = [],
    rows = [],
    worldSites = {},
    mappedSiteIds = null,
    readEntryCore = null,
    maxOverviewChars = 240,
} = {}) {
    const routeList = Array.isArray(routes) ? routes : [];
    const gatewayList = Array.isArray(gateways) ? gateways : [];
    if (!siteId || (!routeList.length && !gatewayList.length)) return '';
    const rowsById = new Map((Array.isArray(rows) ? rows : []).map(row => [row.id, row]));
    const mappedSet = mappedSiteIds instanceof Set
        ? mappedSiteIds
        : new Set((Array.isArray(rows) ? rows : []).filter(row => row.hasMap).map(row => row.id));
    const readOverview = (destId) => {
        if (typeof readEntryCore !== 'function') return '';
        const rawCore = readEntryCore(destId);
        const cleaned = stripPrivateMarkers(rawCore);
        if (!cleaned) return '';
        return cleaned.length > maxOverviewChars
            ? `${cleaned.slice(0, maxOverviewChars - 1).trimEnd()}…`
            : cleaned;
    };
    const defaultFromLabel = rowsById.get(siteId)?.label || siteLabel || siteId;
    const lines = [];
    for (const route of routeList) {
        if (!route || (route.from !== siteId && route.to !== siteId)) continue;
        const toSiteId = route.from === siteId ? route.to : route.from;
        const destRow = rowsById.get(toSiteId);
        const destLabel = destRow?.label || toSiteId;
        const km = Number.isFinite(route.distance) ? `${Number(route.distance.toFixed(2))} km` : 'unknown km';
        const geo = bearingAndDistance(worldSites?.[siteId], worldSites?.[toSiteId]);
        const bearing = geo ? `, ${geo.bearing}` : '';
        const isMapped = mappedSet.has(toSiteId);
        const status = isMapped
            ? 'MAPPED (DEPART_ASSET supported)'
            : 'UNMAPPED (DEPART_ASSET unsupported; use SET_ASSET state LEFT only if leaving off-map)';
        const overview = readOverview(toSiteId);
        const entry = `- route_id: ${route.id} | "${route.name}" (leaving ${defaultFromLabel}) -> ${destLabel} (to_site: ${toSiteId}, ${km}${bearing}) [${status}]`;
        lines.push(overview ? `${entry}\n  Regional overview: ${overview}` : entry);
    }
    for (const gw of gatewayList) {
        if (!gw || (gw.from !== siteId && gw.to !== siteId)) continue;
        const descending = gw.from === siteId;
        const toSiteId = descending ? gw.to : gw.from;
        const fromLabel = rowsById.get(siteId)?.label || siteLabel || (descending ? gw.fromLabel : gw.toLabel) || siteId;
        const direction = descending ? 'down into hosted sub-map' : 'up into host map';
        const landsAtArea = descending ? gw.toAreaId : gw.fromAreaId;
        const oppositeBoundary = descending ? gw.childBoundarySummary : gw.parentBoundarySummary;
        const destLabel = rowsById.get(toSiteId)?.label || (descending ? gw.toLabel : gw.fromLabel) || toSiteId;
        const isMapped = mappedSet.has(toSiteId);
        const status = isMapped
            ? 'MAPPED (DEPART_ASSET supported)'
            : 'UNMAPPED (DEPART_ASSET unsupported)';
        const areaNote = landsAtArea ? `, lands at area: ${landsAtArea}` : '';
        const block = [
            `- route_id: ${gw.id} | HOSTED GATEWAY "${gw.name}" (${direction}, leaving ${fromLabel}) -> ${destLabel} (to_site: ${toSiteId}, immediate crossing: travel_minutes: 0${areaNote}) [${status}]`,
        ];
        if (oppositeBoundary) block.push(`  Opposite-side gateway boundary: ${oppositeBoundary}`);
        const overview = readOverview(toSiteId);
        if (overview) block.push(`  Regional overview: ${overview}`);
        lines.push(block.join('\n'));
    }
    return lines.join('\n');
}
