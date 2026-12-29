import { describe, expect, it } from 'vitest';
import {
    applyDungeonMapTransaction,
} from '../dungeon-reality.js';
import {
    appendJourneys,
    applyJourneyArrivalToDocument,
    normalizeJourney,
} from '../map-transit-lib.js';
import {
    buildRoadsideDocumentForEncounter,
    computeEncounterChance,
    findEnRouteCrossings,
    parseEnRouteResponse,
    validateAndApplyEnRouteEncounter,
} from '../map-enroute-lib.js';
import { executeResolveClashBatch } from '../map-clash-lib.js';

const ROUTE = {
    id: 'route-north',
    name: 'The North Road',
    from: 'LOC:1',
    to: 'LOC:2',
    distance: 10,
    fromAreaId: 'stronghold-gate',
    toAreaId: 'north-gate-approach',
};

function makeJourney(overrides = {}) {
    return normalizeJourney({
        id: overrides.id || 'j-1',
        status: overrides.status || 'in_transit',
        departureOperationId: overrides.departureOperationId || `op-${overrides.id || 'j-1'}`,
        fromSiteId: overrides.fromSiteId || 'LOC:1',
        toSiteId: overrides.toSiteId || 'LOC:2',
        connectionKind: overrides.connectionKind || 'route',
        routeId: overrides.routeId || 'route-north',
        distanceKm: 10,
        entryAreaId: overrides.entryAreaId || 'north-gate-approach',
        departedAtMinutes: overrides.departedAtMinutes ?? 0,
        departedAtLabel: 'Day 1, 00:00',
        travelMinutes: overrides.travelMinutes ?? 100,
        arrivesAtMinutes: overrides.arrivesAtMinutes ?? 100,
        arrivesAtLabel: 'Day 1, 01:40',
        travelPosture: overrides.travelPosture || 'normal',
        startProgress: overrides.startProgress ?? 0,
        checkedJourneyIds: overrides.checkedJourneyIds || [],
        entityId: overrides.entityId || `ent-${overrides.id || 'j-1'}`,
        payload: overrides.payload === null ? null : (overrides.payload || {
            carrier: {
                id: overrides.carrierId || 'raiders',
                entity_id: overrides.entityId || `ent-${overrides.id || 'j-1'}`,
                kind: 'GROUP',
                name: overrides.name || 'Goblin raiders',
                location: 'stronghold-gate',
                state: 'ACTIVE',
                knowledge: 'UNREVEALED',
                origin: 'MAP_EVOLUTION',
                count: overrides.count ?? 8,
                detail: 'Marching south.',
            },
            cargo: overrides.cargo || [],
        }),
        handoff: overrides.handoff || {
            observable: 'Marching.',
            actorIntent: 'Raid the village.',
            sourceThreadIds: [],
        },
    });
}

describe('map-transit-lib journey model extensions', () => {
    it('supports destroyed status, travelPosture normalization, startProgress clamping, and bounded checkedJourneyIds', () => {
        const destroyed = makeJourney({
            status: 'destroyed',
            travelPosture: 'UNKNOWN',
            startProgress: 1.5,
            checkedJourneyIds: Array.from({ length: 65 }, (_, i) => `j-${i}`),
        });
        expect(destroyed.status).toBe('destroyed');
        expect(destroyed.payload).toBeNull();
        expect(destroyed.travelPosture).toBe('normal');
        expect(destroyed.startProgress).toBe(0.999);
        expect(destroyed.checkedJourneyIds).toHaveLength(50);

        const active = makeJourney({ id: 'active-1' });
        const retired = Array.from({ length: 5 }, (_, i) => makeJourney({
            id: `ret-${i}`,
            status: i % 2 === 0 ? 'arrived' : 'destroyed',
        }));
        const merged = appendJourneys([active], retired, { maxArrived: 3 });
        expect(merged.filter(j => j.status === 'in_transit')).toHaveLength(1);
        expect(merged.filter(j => j.status !== 'in_transit').map(j => j.id)).toEqual(['ret-2', 'ret-3', 'ret-4']);

        const doc = {
            version: 3, site: 'Village', kind: 'SETTLEMENT',
            areas: [{ id: 'north-gate-approach', name: 'Approach', knowledge: 'KNOWN', geometry: [], connections: [] }],
            assets: [],
        };
        const skipped = applyJourneyArrivalToDocument(doc, destroyed);
        expect(skipped.ok).toBe(true);
        expect(skipped.alreadyApplied).toBe(true);
        expect(skipped.document.assets).toHaveLength(0);
    });
});

describe('DEPART_ASSET travel_posture validation', () => {
    const baseDoc = {
        version: 3,
        site: 'Goblin Stronghold',
        kind: 'DUNGEON',
        areas: [{ id: 'stronghold-gate', name: 'Gate', knowledge: 'UNREVEALED', geometry: [], connections: [] }],
        assets: [{
            id: 'raiders', kind: 'GROUP', name: 'Goblin raiders', location: 'stronghold-gate',
            state: 'ACTIVE', knowledge: 'UNREVEALED', origin: 'INITIAL_MAP', count: 6, detail: 'Ready.',
        }],
    };
    const transitContext = {
        siteId: 'LOC:1',
        routes: [ROUTE],
        gateways: [],
        mappedSiteIds: new Set(['LOC:2']),
        activeJourneyEntityIds: new Set(),
    };

    it('accepts valid travel_posture values, defaults omitted to normal, and rejects invalid values', () => {
        const okExplicit = applyDungeonMapTransaction(baseDoc, {
            operation_id: 'dep-evasive',
            operations: [{
                op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'raiders',
                route_id: 'route-north', to_site: 'LOC:2', travel_minutes: 120,
                travel_posture: 'evasive', purpose: 'Scout quietly.', cause: 'Sneaking south.',
                thread_status: 'transformed',
            }],
        }, { transitContext });
        expect(okExplicit.ok).toBe(true);
        expect(okExplicit.departures[0].travelPosture).toBe('evasive');

        const okDefault = applyDungeonMapTransaction(baseDoc, {
            operation_id: 'dep-default',
            operations: [{
                op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'raiders',
                route_id: 'route-north', to_site: 'LOC:2', travel_minutes: 120,
                purpose: 'March south.', cause: 'Standard departure.',
                thread_status: 'transformed',
            }],
        }, { transitContext });
        expect(okDefault.ok).toBe(true);
        expect(okDefault.departures[0].travelPosture).toBe('normal');

        const bad = applyDungeonMapTransaction(baseDoc, {
            operation_id: 'dep-bad',
            operations: [{
                op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'raiders',
                route_id: 'route-north', to_site: 'LOC:2', travel_minutes: 120,
                travel_posture: 'invisible', purpose: 'Try invalid.', cause: 'Bad posture.',
                thread_status: 'transformed',
            }],
        }, { transitContext });
        expect(bad.ok).toBe(false);
        expect(bad.errors.some(e => e.code === 'INVALID_TRAVEL_POSTURE')).toBe(true);
    });
});

describe('map-enroute-lib geometry & probability', () => {
    it('computes bounded posture probabilities for head-on and overtaking', () => {
        expect(computeEncounterChance('conspicuous', 'conspicuous', 'head_on')).toBe(85);
        expect(computeEncounterChance('normal', 'normal', 'head_on')).toBe(60);
        expect(computeEncounterChance('evasive', 'evasive', 'head_on')).toBe(15);
        expect(computeEncounterChance('evasive', 'evasive', 'overtake')).toBe(12);
        expect(computeEncounterChance('conspicuous', 'normal', 'overtake')).toBe(58);
    });

    it('finds exact head-on and overtaking crossings and skips disjoint/non-catching/checked/future pairs', () => {
        const jA = makeJourney({ id: 'j-a', fromSiteId: 'LOC:1', toSiteId: 'LOC:2', departedAtMinutes: 0, arrivesAtMinutes: 100, travelMinutes: 100 });
        const jB = makeJourney({ id: 'j-b', fromSiteId: 'LOC:2', toSiteId: 'LOC:1', departedAtMinutes: 0, arrivesAtMinutes: 100, travelMinutes: 100 });
        const headOn = findEnRouteCrossings([jA, jB], [ROUTE], 100);
        expect(headOn).toHaveLength(1);
        expect(headOn[0].mode).toBe('head_on');
        expect(headOn[0].atMinutes).toBe(50);
        expect(headOn[0].distanceFromStartKm).toBe(5);
        expect(headOn[0].distanceFromEndKm).toBe(5);

        // Future crossing deferred
        expect(findEnRouteCrossings([jA, jB], [ROUTE], 40)).toHaveLength(0);

        // Already-checked pair skipped
        const jAChecked = { ...jA, checkedJourneyIds: ['j-b'] };
        expect(findEnRouteCrossings([jAChecked, jB], [ROUTE], 100)).toHaveLength(0);

        // Same-direction overtaking: slow left at 0 (ETA 200), fast left at 50 (ETA 150) => cross at t=100, p=0.5
        const slow = makeJourney({ id: 'j-slow', fromSiteId: 'LOC:1', toSiteId: 'LOC:2', departedAtMinutes: 0, arrivesAtMinutes: 200, travelMinutes: 200 });
        const fast = makeJourney({ id: 'j-fast', fromSiteId: 'LOC:1', toSiteId: 'LOC:2', departedAtMinutes: 50, arrivesAtMinutes: 150, travelMinutes: 100 });
        const overtake = findEnRouteCrossings([slow, fast], [ROUTE], 200);
        expect(overtake).toHaveLength(1);
        expect(overtake[0].mode).toBe('overtake');
        expect(overtake[0].atMinutes).toBe(100);
        expect(overtake[0].distanceFromStartKm).toBe(5);

        // Same-tick departure from same site: no false crossing at t0
        const sameA = makeJourney({ id: 'j-sa', fromSiteId: 'LOC:1', toSiteId: 'LOC:2', departedAtMinutes: 0, arrivesAtMinutes: 100, travelMinutes: 100 });
        const sameB = makeJourney({ id: 'j-sb', fromSiteId: 'LOC:1', toSiteId: 'LOC:2', departedAtMinutes: 0, arrivesAtMinutes: 200, travelMinutes: 200 });
        expect(findEnRouteCrossings([sameA, sameB], [ROUTE], 200)).toHaveLength(0);

        // Non-catching-up same-direction
        const behindSlow = makeJourney({ id: 'j-bs', fromSiteId: 'LOC:1', toSiteId: 'LOC:2', departedAtMinutes: 20, arrivesAtMinutes: 220, travelMinutes: 200 });
        expect(findEnRouteCrossings([sameA, behindSlow], [ROUTE], 250)).toHaveLength(0);

        // Disjoint time windows
        const late = makeJourney({ id: 'j-late', fromSiteId: 'LOC:2', toSiteId: 'LOC:1', departedAtMinutes: 120, arrivesAtMinutes: 220, travelMinutes: 100 });
        expect(findEnRouteCrossings([jA, late], [ROUTE], 300)).toHaveLength(0);
    });
});

describe('validateAndApplyEnRouteEncounter', () => {
    const siteLabels = { 'LOC:1': 'Goblin Stronghold', 'LOC:2': 'Oakhaven Town' };

    it('carries a saved Champion home and rejects an attempt to destroy that survivor', () => {
        const a = makeJourney({ id: 'a', carrierId: 'captain', count: 1 });
        Object.assign(a.payload.carrier, { kind: 'CREATURE', is_champion: true });
        const b = makeJourney({ id: 'b', carrierId: 'patrol', fromSiteId: 'LOC:2', toSiteId: 'LOC:1' });
        const [crossing] = findEnRouteCrossings([a, b], [ROUTE], 100);
        const roadside = buildRoadsideDocumentForEncounter(crossing, { siteLabels });
        const batch = executeResolveClashBatch({
            attacker_ids: [roadside.partyAId], defender_ids: [roadside.partyBId],
            attacker_quality: 'rabble', defender_quality: 'elite',
            fortification: 'fortified', engagement: 'assault', objective: 'break through',
        }, roadside.document, { rollDie: () => 1 });
        const apply = action => validateAndApplyEnRouteEncounter({
            crossing, roadside, siteLabels, clashReceipts: batch.newReceipts,
            rawDecision: { outcome: 'clash', summary: 'The captain fled wounded.',
                party_a: { action }, party_b: { action: 'continue' } },
        });
        expect(apply('destroyed').ok).toBe(false);
        const result = apply('turn_back');
        expect(result.journeyA.payload.carrier.critical_wound).toMatchObject({ active: true, until_day: 4 });
        expect(result.journeyA.toSiteId).toBe('LOC:1');
    });

    it('handles pass, parley turn_back continuity (crossing a 3rd journey), and trade cargo custody', () => {
        const jA = makeJourney({
            id: 'j-a', carrierId: 'raiders', name: 'Goblin raiders', fromSiteId: 'LOC:1', toSiteId: 'LOC:2',
            departedAtMinutes: 0, arrivesAtMinutes: 100, travelMinutes: 100, count: 6,
            cargo: [{ id: 'satchel', entity_id: 'ent-satchel', kind: 'OBJECT', name: 'Sealed satchel', location: 'raiders', state: 'INTACT', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION', detail: 'Maps.' }],
        });
        const jB = makeJourney({
            id: 'j-b', carrierId: 'outriders', name: 'Mounted outriders', fromSiteId: 'LOC:2', toSiteId: 'LOC:1',
            departedAtMinutes: 0, arrivesAtMinutes: 100, travelMinutes: 100, count: 4,
            entryAreaId: 'stronghold-gate',
        });
        const [crossing] = findEnRouteCrossings([jA, jB], [ROUTE], 100);
        const roadside = buildRoadsideDocumentForEncounter(crossing, { siteLabels });

        const pass = validateAndApplyEnRouteEncounter({
            crossing, roadside, siteLabels, atLabel: 'Day 1, 00:50',
            rawDecision: {
                outcome: 'pass',
                summary: 'Both groups skirted past one another in the mist.',
                party_a: { action: 'continue', delay_minutes: 0 },
                party_b: { action: 'continue', delay_minutes: 10 },
            },
        });
        expect(pass.ok).toBe(true);
        expect(pass.journeyA.checkedJourneyIds).toContain('j-b');
        expect(pass.journeyB.checkedJourneyIds).toContain('j-a');
        expect(pass.journeyB.arrivesAtMinutes).toBe(110);

        // Trade + turn_back on Party A
        const trade = validateAndApplyEnRouteEncounter({
            crossing, roadside, siteLabels, atLabel: 'Day 1, 00:50',
            rawDecision: {
                outcome: 'trade',
                summary: 'Exchanged the sealed satchel for safe passage; raiders turned back.',
                party_a: { action: 'turn_back', delay_minutes: 0, intent_update: 'Returning home empty-handed.' },
                party_b: { action: 'continue', delay_minutes: 0 },
                cargo_transfers: [{ cargo_id: 'satchel', to: 'party_b' }],
            },
        });
        expect(trade.ok).toBe(true);
        expect(trade.journeyA.fromSiteId).toBe('LOC:2');
        expect(trade.journeyA.toSiteId).toBe('LOC:1');
        expect(trade.journeyA.startProgress).toBeCloseTo(0.5, 5);
        expect(trade.journeyA.arrivesAtMinutes).toBe(100);
        expect(trade.journeyA.payload.cargo).toHaveLength(0);
        expect(trade.journeyB.payload.cargo).toHaveLength(1);
        expect(trade.journeyB.payload.cargo[0].location).toBe('outriders');
        expect(trade.journeyA.handoff.actorIntent).toContain('Returning home empty-handed.');

        // Turned-back Party A (at p=0.5 heading to LOC:1 at t=50->100, v=-0.01) intersects jC (at p=0->1 at t=50->100, v=+0.02) at t=66.67 (p=0.333)
        const jC = makeJourney({
            id: 'j-c', carrierId: 'patrol', name: 'Stronghold patrol', fromSiteId: 'LOC:1', toSiteId: 'LOC:2',
            departedAtMinutes: 50, arrivesAtMinutes: 100, travelMinutes: 50, count: 4,
        });
        const third = findEnRouteCrossings([trade.journeyA, jC], [ROUTE], 100);
        expect(third).toHaveLength(1);
        expect(third[0].atMinutes).toBe(67);
        expect(third[0].distanceFromStartKm).toBeCloseTo(3.3, 1);

        // Dropped cargo removes it from both sides
        const dropped = validateAndApplyEnRouteEncounter({
            crossing, roadside, siteLabels, atLabel: 'Day 1, 00:50',
            rawDecision: {
                outcome: 'parley',
                summary: 'Satchel fell into a ravine during the standoff.',
                party_a: { action: 'continue', delay_minutes: 0 },
                party_b: { action: 'continue', delay_minutes: 0 },
                cargo_transfers: [{ cargo_id: 'satchel', to: 'dropped' }],
            },
        });
        expect(dropped.ok).toBe(true);
        expect(dropped.journeyA.payload.cargo).toHaveLength(0);
        expect(dropped.journeyB.payload.cargo).toHaveLength(0);
    });

    it('rejects combat/destruction invariants and enforces Option 2 casualty ceilings from ResolveClash', () => {
        const jA = makeJourney({
            id: 'j-a', carrierId: 'raiders', name: 'Goblin raiders', fromSiteId: 'LOC:1', toSiteId: 'LOC:2',
            departedAtMinutes: 0, arrivesAtMinutes: 100, travelMinutes: 100, count: 4,
            cargo: [{ id: 'gold', entity_id: 'ent-gold', kind: 'LOOT', name: 'Stolen purse', location: 'raiders', state: 'AVAILABLE', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION', detail: 'Silver.' }],
        });
        const jB = makeJourney({
            id: 'j-b', carrierId: 'outriders', name: 'Mounted outriders', fromSiteId: 'LOC:2', toSiteId: 'LOC:1',
            departedAtMinutes: 0, arrivesAtMinutes: 100, travelMinutes: 100, count: 4,
        });
        const [crossing] = findEnRouteCrossings([jA, jB], [ROUTE], 100);
        const roadside = buildRoadsideDocumentForEncounter(crossing, { siteLabels });

        const missingClash = validateAndApplyEnRouteEncounter({
            crossing, roadside, siteLabels,
            rawDecision: {
                outcome: 'clash', summary: 'They fought.',
                party_a: { action: 'continue' }, party_b: { action: 'continue' },
            },
        });
        expect(missingClash.ok).toBe(false);
        expect(missingClash.errors[0].code).toBe('CLASH_REQUIRES_RESOLVE_CLASH');

        const missingClashDestroy = validateAndApplyEnRouteEncounter({
            crossing, roadside, siteLabels,
            rawDecision: {
                outcome: 'parley', summary: 'Someone died.',
                party_a: { action: 'destroyed' }, party_b: { action: 'continue' },
            },
        });
        expect(missingClashDestroy.ok).toBe(false);
        expect(missingClashDestroy.errors[0].code).toBe('DESTROYED_REQUIRES_CLASH');

        const batch = executeResolveClashBatch({
            clashes: [{
                attacker_ids: [roadside.partyAId],
                defender_ids: [roadside.partyBId],
                attacker_quality: 'irregular',
                defender_quality: 'trained',
                fortification: 'none',
                engagement: 'desperate',
                objective: 'hold the road',
            }],
        }, roadside.document, { rollDie: () => 1 });
        expect(batch.ok).toBe(true);

        const wrongOutcome = validateAndApplyEnRouteEncounter({
            crossing, roadside, siteLabels, clashReceipts: batch.newReceipts,
            rawDecision: {
                outcome: 'parley', summary: 'Talked instead.',
                party_a: { action: 'continue' }, party_b: { action: 'continue' },
            },
        });
        expect(wrongOutcome.ok).toBe(false);
        expect(wrongOutcome.errors[0].code).toBe('CLASH_OUTCOME_MISMATCH');

        // Synthetic receipt with 0 survivors on party_a and 2 on party_b to test both Option 2 branches deterministically.
        const syntheticReceipt = {
            ...batch.newReceipts[0],
            attacker: { ...batch.newReceipts[0].attacker, asset_ids: [roadside.partyAId], surviving_count: 0, killed: 4 },
            defender: { ...batch.newReceipts[0].defender, asset_ids: [roadside.partyBId], surviving_count: 2, killed: 2 },
        };
        const reconciled = validateAndApplyEnRouteEncounter({
            crossing, roadside, siteLabels, atLabel: 'Day 1, 00:50', clashReceipts: [syntheticReceipt],
            rawDecision: {
                outcome: 'clash',
                summary: 'The outriders wiped out the raiders and claimed the purse.',
                party_a: { action: 'continue', count: 4 },
                party_b: { action: 'continue', count: 4 },
                cargo_transfers: [{ cargo_id: 'gold', to: 'party_b' }],
            },
        });
        expect(reconciled.ok).toBe(true);
        expect(reconciled.journeyA.status).toBe('destroyed');
        expect(reconciled.journeyA.payload).toBeNull();
        expect(reconciled.journeyB.payload.carrier.count).toBe(2);
        expect(reconciled.journeyB.payload.cargo).toHaveLength(1);
        expect(reconciled.journeyB.payload.cargo[0].location).toBe('outriders');
        expect(reconciled.clashAdjustments).toHaveLength(2);
        expect(reconciled.clashAdjustments.map(a => a.action).sort()).toEqual(['clamped_count', 'forced_destroyed']);
    });

    it('parses fenced JSON responses', () => {
        const parsed = parseEnRouteResponse('```json\n{"outcome":"pass","summary":"Quiet."}\n```');
        expect(parsed.ok).toBe(true);
        expect(parsed.value.outcome).toBe('pass');
    });
});
