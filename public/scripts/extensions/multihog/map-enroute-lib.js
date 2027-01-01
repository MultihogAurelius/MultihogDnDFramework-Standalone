/**
 * Pure mid-transit overland encounter geometry and resolution helpers shared
 * by server World Evolution execution and Vitest unit tests.
 * No browser or Node-only imports.
 */

import { normalizeDungeonMapDocument } from './dungeon-reality.js';
import {
    MAX_CHECKED_JOURNEY_IDS,
    TRAVEL_POSTURES,
    describeCarrierForObservable,
    normalizeJourney,
    normalizeJourneysList,
} from './map-transit-lib.js';

export const ENROUTE_OUTCOMES = Object.freeze(['pass', 'parley', 'trade', 'clash']);
export const ENROUTE_ACTIONS = Object.freeze(['continue', 'turn_back', 'destroyed']);
export const MAX_ENROUTE_DELAY_MINUTES = 1440;
export const MAX_ENROUTE_CHECKS = 20;

export const POSTURE_VISIBILITY = Object.freeze({
    conspicuous: 0.85,
    normal: 0.60,
    cautious: 0.35,
    evasive: 0.15,
});

const OFF_MAP_STATES = new Set(['LEFT', 'REMOVED', 'DEAD', 'DESTROYED']);
const MAX_SUMMARY_CHARS = 300;
const MAX_INTENT_CHARS = 360;

function clone(value) {
    return value === undefined ? undefined : structuredClone(value);
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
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

function allocateUniqueId(used, preferredId, fallbackPrefix = 'item') {
    const base = String(preferredId || fallbackPrefix).trim() || fallbackPrefix;
    if (!used.has(base)) {
        used.add(base);
        return base;
    }
    const bCandidate = `${base}-b`;
    if (!used.has(bCandidate)) {
        used.add(bCandidate);
        return bCandidate;
    }
    for (let suffix = 2; suffix < 10000; suffix++) {
        const candidate = `${base}-${suffix}`;
        if (!used.has(candidate)) {
            used.add(candidate);
            return candidate;
        }
    }
    throw new Error(`Unable to allocate unique roadside ID for "${base}".`);
}

function livingCountOf(carrier) {
    if (!carrier) return 0;
    const state = String(carrier.state || '').toUpperCase();
    if (OFF_MAP_STATES.has(state)) return 0;
    if (carrier.kind === 'GROUP') {
        return Number.isInteger(carrier.count) && carrier.count > 0 ? carrier.count : 1;
    }
    return 1;
}

function mergeCheckedIds(existing, otherId) {
    const out = [];
    const seen = new Set();
    for (const id of [...(Array.isArray(existing) ? existing : []), otherId]) {
        const clean = String(id || '').trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
    }
    return out.slice(-MAX_CHECKED_JOURNEY_IDS);
}

/** Canonical unordered pair key so crossing checks are symmetric and deterministic. */
export function enroutePairKey(idA, idB) {
    const a = String(idA || '').trim();
    const b = String(idB || '').trim();
    return a < b ? `${a}::${b}` : `${b}::${a}`;
}

/**
 * Compute bounded meeting probability (10%–90%) from both travelers'
 * `travel_posture` values and whether they meet head-on or overtake.
 */
export function computeEncounterChance(postureA, postureB, mode = 'head_on') {
    const pA = TRAVEL_POSTURES.includes(postureA) ? postureA : 'normal';
    const pB = TRAVEL_POSTURES.includes(postureB) ? postureB : 'normal';
    const visA = POSTURE_VISIBILITY[pA] ?? 0.60;
    const visB = POSTURE_VISIBILITY[pB] ?? 0.60;
    const avg = (visA + visB) / 2;
    const raw = mode === 'overtake' ? avg * 0.8 : avg;
    return Math.round(clamp(raw * 100, 10, 90));
}

/** Normalized route position in `[0, 1]` where `0 = route.from` and `1 = route.to`. */
export function journeyPositionAt(journey, route, minutes) {
    if (!journey || !route || !Number.isFinite(minutes)) return null;
    const duration = journey.arrivesAtMinutes - journey.departedAtMinutes;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    const startProgress = Number.isFinite(journey.startProgress) ? clamp(journey.startProgress, 0, 0.999) : 0;
    const legFrac = startProgress + (1 - startProgress) * ((minutes - journey.departedAtMinutes) / duration);
    if (journey.fromSiteId === route.from && journey.toSiteId === route.to) return legFrac;
    if (journey.fromSiteId === route.to && journey.toSiteId === route.from) return 1 - legFrac;
    return null;
}

/** Normalized velocity (route-fraction per minute) oriented from `route.from` toward `route.to`. */
export function journeyVelocity(journey, route) {
    if (!journey || !route) return null;
    const duration = journey.arrivesAtMinutes - journey.departedAtMinutes;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    const startProgress = Number.isFinite(journey.startProgress) ? clamp(journey.startProgress, 0, 0.999) : 0;
    const speed = (1 - startProgress) / duration;
    if (journey.fromSiteId === route.from && journey.toSiteId === route.to) return speed;
    if (journey.fromSiteId === route.to && journey.toSiteId === route.from) return -speed;
    return null;
}

/**
 * Find all unchecked strictly interior overland crossings on shared routes
 * occurring at or before `currentMinutes`, sorted chronologically.
 */
export function findEnRouteCrossings(journeys, routes, currentMinutes, { allowedSiteIds = null } = {}) {
    if (!Number.isFinite(currentMinutes)) return [];
    const routeList = Array.isArray(routes) ? routes : [];
    const routeById = new Map(routeList.filter(r => r?.id).map(r => [r.id, r]));
    const allowedSet = allowedSiteIds instanceof Set && allowedSiteIds.size > 0
        ? allowedSiteIds
        : (Array.isArray(allowedSiteIds) && allowedSiteIds.length > 0
            ? new Set(allowedSiteIds.map(id => String(id || '').trim()).filter(Boolean))
            : null);

    const active = normalizeJourneysList(journeys).filter(j =>
        j.status === 'in_transit'
        && j.connectionKind === 'route'
        && j.payload?.carrier
        && j.arrivesAtMinutes > j.departedAtMinutes
        && routeById.has(j.routeId));

    const crossings = [];
    for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
            const first = active[i];
            const second = active[j];
            if (first.routeId !== second.routeId) continue;
            const route = routeById.get(first.routeId);
            if (!route) continue;
            if (allowedSet) {
                const touchesAllowed = [first.fromSiteId, first.toSiteId, second.fromSiteId, second.toSiteId]
                    .some(siteId => allowedSet.has(siteId));
                if (!touchesAllowed) continue;
            }
            if (first.checkedJourneyIds.includes(second.id) || second.checkedJourneyIds.includes(first.id)) {
                continue;
            }
            const journeyA = first.id < second.id ? first : second;
            const journeyB = first.id < second.id ? second : first;
            const tRef = Math.max(journeyA.departedAtMinutes, journeyB.departedAtMinutes);
            const tEnd = Math.min(journeyA.arrivesAtMinutes, journeyB.arrivesAtMinutes);
            if (tEnd <= tRef) continue;

            const a0 = journeyPositionAt(journeyA, route, tRef);
            const b0 = journeyPositionAt(journeyB, route, tRef);
            const vA = journeyVelocity(journeyA, route);
            const vB = journeyVelocity(journeyB, route);
            if (a0 === null || b0 === null || vA === null || vB === null) continue;
            if (Math.abs(vA - vB) < 1e-12) continue;

            const tCross = tRef + (b0 - a0) / (vA - vB);
            if (tCross <= tRef + 1e-6 || tCross >= tEnd - 1e-6) continue;
            if (tCross > currentMinutes) continue;

            const atMinutes = (tEnd - tRef) >= 2
                ? Math.max(tRef + 1, Math.min(tEnd - 1, Math.round(tCross)))
                : Math.floor((tRef + tEnd) / 2);
            const posAtCross = journeyPositionAt(journeyA, route, tCross);
            if (posAtCross === null) continue;
            const progressFromStart = clamp(posAtCross, 0, 1);
            const distanceFromStartKm = Number.isFinite(route.distance)
                ? Number((route.distance * progressFromStart).toFixed(1))
                : null;
            const distanceFromEndKm = Number.isFinite(route.distance)
                ? Number((route.distance * (1 - progressFromStart)).toFixed(1))
                : null;
            const mode = (vA * vB) < 0 ? 'head_on' : 'overtake';
            const chancePct = computeEncounterChance(journeyA.travelPosture, journeyB.travelPosture, mode);
            crossings.push({
                pairKey: enroutePairKey(journeyA.id, journeyB.id),
                routeId: route.id,
                route,
                journeyA,
                journeyB,
                atMinutes,
                tCross,
                progressFromStart,
                distanceFromStartKm,
                distanceFromEndKm,
                mode,
                chancePct,
            });
        }
    }
    crossings.sort((a, b) => (a.atMinutes - b.atMinutes) || a.pairKey.localeCompare(b.pairKey));
    return crossings;
}

/**
 * Build a synthetic 1-area roadside map document containing both traveling
 * carriers and their cargo so `executeResolveClashBatch` runs verbatim.
 */
export function buildRoadsideDocumentForEncounter(crossing, { siteLabels = {} } = {}) {
    const route = crossing.route || {};
    const fromLabel = siteLabels[route.from] || route.from || 'origin';
    const toLabel = siteLabels[route.to] || route.to || 'destination';
    const usedIds = new Set();
    const assets = [];
    const cargoEntries = [];

    const addSide = (journey, sideKey) => {
        const carrierRaw = clone(journey.payload?.carrier || {});
        const partyId = allocateUniqueId(usedIds, carrierRaw.id, sideKey);
        const carrierState = OFF_MAP_STATES.has(String(carrierRaw.state || '').toUpperCase())
            ? 'ACTIVE'
            : (carrierRaw.state || 'ACTIVE');
        const carrierAsset = {
            ...carrierRaw,
            id: partyId,
            location: 'roadside',
            state: carrierState,
            knowledge: 'UNREVEALED',
            origin: carrierRaw.origin || 'MAP_EVOLUTION',
        };
        delete carrierAsset.last_location;
        assets.push(carrierAsset);

        const cargoList = Array.isArray(journey.payload?.cargo) ? journey.payload.cargo : [];
        const localCargoIdMap = new Map();
        const drafts = [];
        for (const rawItem of cargoList) {
            const item = clone(rawItem);
            const roadsideId = allocateUniqueId(usedIds, item.id, 'cargo');
            localCargoIdMap.set(item.id, roadsideId);
            drafts.push({ item, roadsideId });
            cargoEntries.push({
                roadsideId,
                originalId: item.id,
                entityId: item.entity_id || '',
                side: sideKey,
                item,
            });
        }
        for (const { item, roadsideId } of drafts) {
            const mappedLoc = localCargoIdMap.get(item.location) || partyId;
            const cargoAsset = {
                ...item,
                id: roadsideId,
                location: mappedLoc,
                knowledge: 'UNREVEALED',
                origin: item.origin || 'MAP_EVOLUTION',
            };
            delete cargoAsset.last_location;
            assets.push(cargoAsset);
        }
        return partyId;
    };

    const partyAId = addSide(crossing.journeyA, 'party_a');
    const partyBId = addSide(crossing.journeyB, 'party_b');

    const distDesc = Number.isFinite(crossing.distanceFromStartKm) && Number.isFinite(crossing.distanceFromEndKm)
        ? `Approximately ${crossing.distanceFromStartKm} km from ${fromLabel} and ${crossing.distanceFromEndKm} km from ${toLabel}.`
        : `Midway between ${fromLabel} and ${toLabel}.`;
    const document = normalizeDungeonMapDocument({
        version: 3,
        site: route.name || 'Overland Road',
        kind: 'DUNGEON',
        threat: 'MODERATE',
        areas: [{
            id: 'roadside',
            name: route.name || 'Overland Road',
            knowledge: 'UNREVEALED',
            geometry: [
                `Open overland stretch along ${route.name || 'the road'}. ${distDesc}`,
            ],
            connections: [],
        }],
        assets,
    }, route.name || 'Overland Road');

    return { document, partyAId, partyBId, cargoEntries };
}

/** Extract a single JSON object from an en-route encounter model reply. */
export function parseEnRouteResponse(raw) {
    let text = String(raw ?? '').trim();
    if (!text) return { ok: false, value: null, error: 'Empty response.' };
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) text = fence[1].trim();
    if (!text.startsWith('{')) {
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start >= 0 && end > start) text = text.slice(start, end + 1);
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        return { ok: false, value: null, error: `Invalid JSON: ${error?.message || error}` };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, value: null, error: 'Response must be a single JSON object.' };
    }
    return { ok: true, value: parsed, error: null };
}

function enrouteError(code, path, hint) {
    return { code, path, hint };
}

function appendRoadAftermath(existingIntent, routeName, summary, intentUpdate) {
    const base = String(existingIntent || '').trim();
    const roadLabel = String(routeName || 'the road').trim();
    const noteParts = [`On ${roadLabel}: ${summary}`];
    if (intentUpdate) noteParts.push(`Next: ${intentUpdate}`);
    const note = noteParts.join(' ');
    const combined = base ? `${base} | ${note}` : note;
    if (combined.length <= MAX_INTENT_CHARS) return combined;
    // Favor preserving the latest road aftermath while retaining leading context if room allows.
    const trimmedNote = truncateAtWord(note, Math.min(note.length, MAX_INTENT_CHARS - 1));
    const roomForBase = MAX_INTENT_CHARS - trimmedNote.length - 3;
    if (base && roomForBase >= 40) {
        return `${truncateAtWord(base, roomForBase)} | ${trimmedNote}`;
    }
    return truncateAtWord(note, MAX_INTENT_CHARS);
}

/**
 * Validate the encounter agent's JSON decision against `ResolveClash` receipts
 * and Option 2 casualty ceilings, transfer cargo cleanly, and update both
 * journey records (including `checkedJourneyIds`, `turn_back` reversals, delays,
 * and `destroyed` status).
 */
export function validateAndApplyEnRouteEncounter({
    crossing,
    rawDecision,
    clashReceipts = [],
    roadside,
    siteLabels = {},
    atLabel = '',
    formatTime = null,
} = {}) {
    const errors = [];
    if (!rawDecision || typeof rawDecision !== 'object' || Array.isArray(rawDecision)) {
        return { ok: false, errors: [enrouteError('INVALID_ENROUTE_DECISION', '$', 'Return a single JSON object.')] };
    }
    const outcome = String(rawDecision.outcome || '').trim().toLowerCase();
    if (!ENROUTE_OUTCOMES.includes(outcome)) {
        errors.push(enrouteError('INVALID_OUTCOME', 'outcome', `outcome must be one of: ${ENROUTE_OUTCOMES.join(', ')}.`));
    }
    const summary = String(rawDecision.summary || '').trim();
    if (!summary || summary.length > MAX_SUMMARY_CHARS) {
        errors.push(enrouteError('INVALID_SUMMARY', 'summary', `summary must be a non-empty string up to ${MAX_SUMMARY_CHARS} characters.`));
    }

    const validateParty = (rawParty, key) => {
        if (!rawParty || typeof rawParty !== 'object' || Array.isArray(rawParty)) {
            errors.push(enrouteError('INVALID_PARTY', key, `${key} must be an object with action.`));
            return null;
        }
        const action = String(rawParty.action || '').trim().toLowerCase();
        if (!ENROUTE_ACTIONS.includes(action)) {
            errors.push(enrouteError('INVALID_PARTY_ACTION', `${key}.action`, `${key}.action must be one of: ${ENROUTE_ACTIONS.join(', ')}.`));
        }
        let delayMinutes = 0;
        if (rawParty.delay_minutes !== undefined && rawParty.delay_minutes !== null) {
            if (!Number.isSafeInteger(rawParty.delay_minutes) || rawParty.delay_minutes < 0 || rawParty.delay_minutes > MAX_ENROUTE_DELAY_MINUTES) {
                errors.push(enrouteError('INVALID_DELAY_MINUTES', `${key}.delay_minutes`, `delay_minutes must be an integer between 0 and ${MAX_ENROUTE_DELAY_MINUTES}.`));
            } else {
                delayMinutes = rawParty.delay_minutes;
            }
        }
        let count = null;
        if (rawParty.count !== undefined && rawParty.count !== null) {
            if (!Number.isSafeInteger(rawParty.count) || rawParty.count < 0 || rawParty.count > 99) {
                errors.push(enrouteError('INVALID_PARTY_COUNT', `${key}.count`, 'count must be an integer between 0 and 99 (0 only when destroyed).'));
            } else if (rawParty.count === 0 && action !== 'destroyed') {
                errors.push(enrouteError('INVALID_PARTY_COUNT', `${key}.count`, 'Use action "destroyed" instead of count 0.'));
            } else {
                count = rawParty.count;
            }
        }
        const detail = rawParty.detail === undefined || rawParty.detail === null
            ? null
            : String(rawParty.detail).trim();
        const intentUpdate = rawParty.intent_update === undefined || rawParty.intent_update === null
            ? null
            : String(rawParty.intent_update).trim();
        return { action, delayMinutes, count, detail, intentUpdate };
    };

    const partyA = validateParty(rawDecision.party_a, 'party_a');
    const partyB = validateParty(rawDecision.party_b, 'party_b');

    const receipts = Array.isArray(clashReceipts) ? clashReceipts.filter(Boolean) : [];
    if (outcome === 'clash' && !receipts.length) {
        errors.push(enrouteError('CLASH_REQUIRES_RESOLVE_CLASH', 'outcome', 'Combat encounters require calling ResolveClash before emitting final JSON.'));
    }
    if (receipts.length > 0 && outcome !== 'clash') {
        errors.push(enrouteError('CLASH_OUTCOME_MISMATCH', 'outcome', 'ResolveClash was called; outcome must be "clash".'));
    }
    if (!receipts.length && (partyA?.action === 'destroyed' || partyB?.action === 'destroyed')) {
        errors.push(enrouteError('DESTROYED_REQUIRES_CLASH', 'party_a/party_b', 'A traveling party cannot be destroyed without calling ResolveClash.'));
    }

    const cargoEntries = Array.isArray(roadside?.cargoEntries) ? roadside.cargoEntries : [];
    const cargoTransfers = [];
    if (rawDecision.cargo_transfers !== undefined && rawDecision.cargo_transfers !== null) {
        if (!Array.isArray(rawDecision.cargo_transfers)) {
            errors.push(enrouteError('INVALID_CARGO_TRANSFERS', 'cargo_transfers', 'cargo_transfers must be an array.'));
        } else {
            const seenCargo = new Set();
            for (let i = 0; i < rawDecision.cargo_transfers.length; i++) {
                const entry = rawDecision.cargo_transfers[i];
                const cargoId = String(entry?.cargo_id || '').trim();
                const to = String(entry?.to || '').trim().toLowerCase();
                if (!cargoId || !['party_a', 'party_b', 'dropped'].includes(to)) {
                    errors.push(enrouteError('INVALID_CARGO_TRANSFER', `cargo_transfers[${i}]`, 'Each transfer needs cargo_id and to ("party_a", "party_b", or "dropped").'));
                    continue;
                }
                const match = cargoEntries.find(item => item.roadsideId === cargoId)
                    || cargoEntries.find(item => item.originalId === cargoId);
                if (!match) {
                    errors.push(enrouteError('CARGO_NOT_FOUND', `cargo_transfers[${i}].cargo_id`, `Cargo "${cargoId}" is not carried by either party.`));
                    continue;
                }
                if (seenCargo.has(match.roadsideId)) {
                    errors.push(enrouteError('DUPLICATE_CARGO_TRANSFER', `cargo_transfers[${i}].cargo_id`, `Cargo "${cargoId}" appears more than once in cargo_transfers.`));
                    continue;
                }
                seenCargo.add(match.roadsideId);
                cargoTransfers.push({ entry: match, to });
            }
        }
    }

    if (errors.length) {
        return { ok: false, errors };
    }

    const clashAdjustments = [];
    const ceilingForRoadsideId = (roadsideId) => {
        let minSurviving = null;
        for (const receipt of receipts) {
            for (const side of [receipt.attacker, receipt.defender]) {
                if (Array.isArray(side?.asset_ids) && side.asset_ids.includes(roadsideId)) {
                    const surv = Math.max(0, Number.isFinite(side.surviving_count) ? Math.floor(side.surviving_count) : 0);
                    minSurviving = minSurviving === null ? surv : Math.min(minSurviving, surv);
                }
            }
        }
        return minSurviving;
    };

    const reconcileSide = (sideKey, journey, roadsidePartyId, decided) => {
        const startingCount = livingCountOf(journey.payload?.carrier);
        const ceiling = ceilingForRoadsideId(roadsidePartyId);
        let action = decided.action;
        const proposedCount = action === 'destroyed'
            ? 0
            : (decided.count !== null ? decided.count : startingCount);
        const maxAllowed = ceiling !== null ? Math.min(startingCount, ceiling) : startingCount;
        const assignment = receipts.flatMap(r => [r.attacker, r.defender])
            .flatMap(side => side?.assignments || []).find(row => row.asset_id === roadsidePartyId);
        const finalCount = assignment?.surviving_count ?? clamp(proposedCount, 0, maxAllowed);
        if (assignment && finalCount && action === 'destroyed') {
            errors.push(enrouteError('CLASH_SURVIVOR', sideKey, 'This traveler survived. Choose continue or turn_back.'));
        }
        if (ceiling === 0 || (finalCount === 0 && action !== 'destroyed')) {
            clashAdjustments.push({
                party: sideKey,
                assetId: journey.payload?.carrier?.id || roadsidePartyId,
                action: 'forced_destroyed',
                fromCount: proposedCount,
                toCount: 0,
            });
            action = 'destroyed';
        } else if (ceiling !== null && proposedCount > ceiling) {
            clashAdjustments.push({
                party: sideKey,
                assetId: journey.payload?.carrier?.id || roadsidePartyId,
                action: 'clamped_count',
                fromCount: proposedCount,
                toCount: finalCount,
            });
        }
        return { ...decided, action, finalCount, startingCount, assignment };
    };

    const resolvedA = reconcileSide('party_a', crossing.journeyA, roadside?.partyAId, partyA);
    const resolvedB = reconcileSide('party_b', crossing.journeyB, roadside?.partyBId, partyB);

    if (errors.length) return { ok: false, errors };

    // Apply cargo transfers with strict single-owner custody.
    const cargoA = [];
    const cargoB = [];
    const transferMap = new Map(cargoTransfers.map(t => [t.entry.roadsideId, t.to]));
    const carrierAId = crossing.journeyA.payload.carrier.id;
    const carrierBId = crossing.journeyB.payload.carrier.id;

    for (const cargoEntry of cargoEntries) {
        const item = clone(cargoEntry.item);
        const target = transferMap.has(cargoEntry.roadsideId)
            ? transferMap.get(cargoEntry.roadsideId)
            : cargoEntry.side;
        if (target === 'dropped') continue;
        if (target === 'party_a') {
            if (resolvedA.action === 'destroyed') continue;
            if (cargoEntry.side !== 'party_a') item.location = carrierAId;
            cargoA.push(item);
        } else if (target === 'party_b') {
            if (resolvedB.action === 'destroyed') continue;
            if (cargoEntry.side !== 'party_b') item.location = carrierBId;
            cargoB.push(item);
        }
    }

    const reparentOrphans = (cargoList, carrierId) => {
        const validIds = new Set([carrierId, ...cargoList.map(item => item.id)]);
        for (const item of cargoList) {
            if (!validIds.has(item.location)) item.location = carrierId;
        }
    };
    reparentOrphans(cargoA, carrierAId);
    reparentOrphans(cargoB, carrierBId);

    const route = crossing.route || {};
    const routeName = route.name || '';
    const applyToJourney = (journey, otherJourney, resolved, nextCargo) => {
        const checkedJourneyIds = mergeCheckedIds(journey.checkedJourneyIds, otherJourney.id);
        const progressCovered = journey.fromSiteId === route.from
            ? crossing.progressFromStart
            : (1 - crossing.progressFromStart);
        const updatedIntent = appendRoadAftermath(journey.handoff?.actorIntent, routeName, summary, resolved.intentUpdate);
        const carrierName = journey.payload?.carrier?.name || journey.entityId;

        if (resolved.action === 'destroyed') {
            const next = normalizeJourney({
                ...journey,
                status: 'destroyed',
                arrivesAtMinutes: crossing.atMinutes,
                arrivesAtLabel: atLabel || journey.arrivesAtLabel,
                checkedJourneyIds,
                payload: null,
                handoff: {
                    ...journey.handoff,
                    actorIntent: updatedIntent,
                },
            });
            return {
                journey: next,
                summary: {
                    journeyId: next.id,
                    name: carrierName,
                    action: 'destroyed',
                    fromCount: resolved.startingCount,
                    toCount: 0,
                    cargoCount: 0,
                },
            };
        }

        const nextCarrier = clone(journey.payload.carrier);
        if (resolved.assignment?.critical_wound) nextCarrier.critical_wound = { ...resolved.assignment.critical_wound };
        if (resolved.detail) nextCarrier.detail = resolved.detail;
        if (nextCarrier.kind === 'GROUP') {
            nextCarrier.count = resolved.finalCount;
        }

        if (resolved.action === 'turn_back') {
            const origDuration = Math.max(1, journey.arrivesAtMinutes - journey.departedAtMinutes);
            const origSpan = Math.max(0.001, 1 - (Number.isFinite(journey.startProgress) ? journey.startProgress : 0));
            const fullRoadMinutes = origDuration / origSpan;
            const returnMinutes = Math.max(15, Math.round(fullRoadMinutes * progressCovered)) + resolved.delayMinutes;
            const nextArrivesAt = crossing.atMinutes + returnMinutes;
            const nextArrivesLabel = formatTime ? formatTime(nextArrivesAt) : journey.arrivesAtLabel;
            const origDestLabel = siteLabels[journey.toSiteId] || journey.toSiteId;
            const nextFrom = journey.toSiteId;
            const nextTo = journey.fromSiteId;
            const nextEntryAreaId = route.from === nextTo ? (route.fromAreaId || null) : (route.toAreaId || null);
            const nextStartProgress = clamp(1 - progressCovered, 0, 0.999);

            const countPrefix = Number.isInteger(nextCarrier.count) && nextCarrier.count > 1 ? `${nextCarrier.count} ` : '';
            const cargoNames = nextCargo.map(item => String(item?.name || '').trim()).filter(Boolean);
            const carrying = cargoNames.length ? ` carrying ${cargoNames.join(', ')}` : '';
            const via = routeName ? ` via ${routeName}` : '';
            const observable = `${countPrefix}${nextCarrier.name}${carrying} returned${via} after turning back en route to ${origDestLabel}.`;

            const next = normalizeJourney({
                ...journey,
                status: 'in_transit',
                fromSiteId: nextFrom,
                toSiteId: nextTo,
                entryAreaId: nextEntryAreaId,
                departedAtMinutes: crossing.atMinutes,
                departedAtLabel: atLabel || journey.departedAtLabel,
                travelMinutes: returnMinutes,
                arrivesAtMinutes: nextArrivesAt,
                arrivesAtLabel: nextArrivesLabel,
                startProgress: nextStartProgress,
                checkedJourneyIds,
                payload: { carrier: nextCarrier, cargo: nextCargo },
                handoff: {
                    ...journey.handoff,
                    observable,
                    actorIntent: updatedIntent,
                },
            });
            return {
                journey: next,
                summary: {
                    journeyId: next.id,
                    name: nextCarrier.name,
                    action: 'turn_back',
                    fromCount: resolved.startingCount,
                    toCount: resolved.finalCount,
                    delayMinutes: resolved.delayMinutes,
                    arrivesAtMinutes: nextArrivesAt,
                    arrivesAtLabel: nextArrivesLabel,
                    toSiteId: nextTo,
                    cargoCount: nextCargo.length,
                },
            };
        }

        // continue
        const remainingMinutes = Math.max(1, journey.arrivesAtMinutes - crossing.atMinutes) + resolved.delayMinutes;
        const nextArrivesAt = crossing.atMinutes + remainingMinutes;
        const nextArrivesLabel = formatTime ? formatTime(nextArrivesAt) : journey.arrivesAtLabel;
        const fromSiteLabel = siteLabels[journey.fromSiteId] || journey.fromSiteId;
        const observable = describeCarrierForObservable(nextCarrier, nextCargo, {
            fromSiteLabel,
            routeName,
            connectionKind: 'route',
        });
        const nextStartProgress = clamp(progressCovered, 0, 0.999);
        const next = normalizeJourney({
            ...journey,
            status: 'in_transit',
            departedAtMinutes: crossing.atMinutes,
            departedAtLabel: atLabel || journey.departedAtLabel,
            travelMinutes: remainingMinutes,
            arrivesAtMinutes: nextArrivesAt,
            arrivesAtLabel: nextArrivesLabel,
            startProgress: nextStartProgress,
            checkedJourneyIds,
            payload: { carrier: nextCarrier, cargo: nextCargo },
            handoff: {
                ...journey.handoff,
                observable,
                actorIntent: updatedIntent,
            },
        });
        return {
            journey: next,
            summary: {
                journeyId: next.id,
                name: nextCarrier.name,
                action: 'continue',
                fromCount: resolved.startingCount,
                toCount: resolved.finalCount,
                delayMinutes: resolved.delayMinutes,
                arrivesAtMinutes: nextArrivesAt,
                arrivesAtLabel: nextArrivesLabel,
                toSiteId: journey.toSiteId,
                cargoCount: nextCargo.length,
            },
        };
    };

    const appliedA = applyToJourney(crossing.journeyA, crossing.journeyB, resolvedA, cargoA);
    const appliedB = applyToJourney(crossing.journeyB, crossing.journeyA, resolvedB, cargoB);

    return {
        ok: true,
        outcome,
        summary,
        journeyA: appliedA.journey,
        journeyB: appliedB.journey,
        partyASummary: appliedA.summary,
        partyBSummary: appliedB.summary,
        cargoTransfers: cargoTransfers.map(t => ({
            cargoId: t.entry.originalId,
            name: t.entry.item.name,
            to: t.to,
        })),
        clashAdjustments,
    };
}
