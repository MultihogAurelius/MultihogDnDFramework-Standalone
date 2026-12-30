import { describe, expect, it } from 'vitest';
import {
    applyDungeonMapTransaction,
    normalizeDungeonMapDocument,
} from '../dungeon-reality.js';
import {
    appendJourneys,
    applyJourneyArrivalToDocument,
    buildHostedGatewaysForSites,
    buildJourneyFromDeparture,
    dueJourneysAt,
    formatOutgoingRoutesForEvolution,
    normalizeJourney,
    stripPrivateMarkers,
    summarizeGatewayBoundary,
} from '../map-transit-lib.js';

function strongholdDoc() {
    return normalizeDungeonMapDocument({
        version: 3,
        site: 'Goblin Stronghold',
        kind: 'DUNGEON',
        areas: [
            { id: 'stronghold-gate', name: 'Stronghold Gate', knowledge: 'UNREVEALED', geometry: ['A timber gate.'], connections: [{ to: 'caves', state: 'OPEN', detail: '' }] },
            { id: 'caves', name: 'Living Caves', knowledge: 'UNREVEALED', geometry: ['Smoky tunnels.'], connections: [{ to: 'stronghold-gate', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'residents', kind: 'GROUP', name: 'Stronghold goblins', location: 'caves', state: 'IDLE', knowledge: 'UNREVEALED', count: 16, detail: 'Families and scavengers.' },
            { id: 'goblin-raiders', kind: 'GROUP', name: 'Goblin raiders', location: 'stronghold-gate', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, detail: 'Provisions running low; know the village granary.' },
            { id: 'marked-satchel', kind: 'OBJECT', name: 'Marked leather satchel', location: 'goblin-raiders', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Branded with a jagged tooth.' },
        ],
    });
}

function villageDoc() {
    return normalizeDungeonMapDocument({
        version: 3,
        site: 'Millbrook Village',
        kind: 'SETTLEMENT',
        areas: [
            { id: 'square', name: 'Village Square', knowledge: 'KNOWN', geometry: ['Cobblestone square.'], connections: [{ to: 'north-gate-approach', state: 'OPEN', detail: '' }] },
            { id: 'north-gate-approach', name: 'North Gate Approach', knowledge: 'KNOWN', geometry: ['Dirt road outside the north gate.'], connections: [{ to: 'square', state: 'BLOCKED', detail: 'Barricaded north gate.' }] },
        ],
        assets: [
            { id: 'militia', kind: 'GROUP', name: 'Village militia', location: 'square', state: 'ALERT', knowledge: 'KNOWN', count: 6, detail: 'Holding behind the barricade.' },
        ],
    });
}

const ROUTE = {
    id: 'route-north-road',
    from: 'LOC:1',
    to: 'LOC:2',
    name: 'The North Road',
    distance: 18,
    known: false,
    learned: 'Player-only rumor that must not leak.',
    fromAreaId: 'stronghold-gate',
    toAreaId: 'north-gate-approach',
};

function baseTransit(overrides = {}) {
    let seq = 0;
    return {
        siteId: 'LOC:1',
        routes: [ROUTE],
        mappedSiteIds: new Set(['LOC:1', 'LOC:2']),
        activeJourneyEntityIds: new Set(),
        idGenerator: () => `ent-${++seq}`,
        ...overrides,
    };
}

describe('map-transit-lib & DEPART_ASSET', () => {
    it('preserves entity_id during normalization', () => {
        const doc = normalizeDungeonMapDocument({
            version: 3,
            site: 'Test',
            kind: 'DUNGEON',
            areas: [{ id: 'a', name: 'A', knowledge: 'KNOWN', geometry: [], connections: [] }],
            assets: [{ id: 'raiders', kind: 'GROUP', name: 'Raiders', location: 'a', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, entity_id: 'ent-fixed-1' }],
        });
        expect(doc.assets[0].entity_id).toBe('ent-fixed-1');
    });

    it('preserves journey passengers, delays, pending metadata, and exactly-once passenger arrival', () => {
        const raw = {
            id: 'journey-passengers', status: 'in_transit', fromSiteId: 'LOC:1', toSiteId: 'LOC:2', entityId: 'carrier-entity',
            departedAtMinutes: 0, travelMinutes: 60, arrivesAtMinutes: 60, entryAreaId: 'square',
            payload: {
                carrier: { id: 'carrier', entity_id: 'carrier-entity', kind: 'GROUP', name: 'Caravan', location: 'stronghold-gate' },
                cargo: [],
                passengers: [{ id: 'passenger', entity_id: 'passenger-entity', kind: 'CREATURE', name: 'Passenger', location: 'carrier' }],
                customManifest: { preserved: true },
            },
            delayMinutes: 45,
            pending: { customField: { keep: 'verbatim' } },
        };
        const normalized = normalizeJourney(raw);
        expect(normalized.payload.passengers).toEqual(raw.payload.passengers);
        expect(normalized.payload.customManifest).toEqual({ preserved: true });
        expect(normalized.delayMinutes).toBe(45);
        expect(normalized.pending).toEqual(raw.pending);
        const landed = applyJourneyArrivalToDocument(villageDoc(), normalized, { currentTime: 'Day 1, 09:00' });
        expect(landed.ok).toBe(true);
        expect(landed.document.assets.filter(asset => asset.entity_id === 'passenger-entity')).toHaveLength(1);
        expect(landed.document.assets.find(asset => asset.entity_id === 'passenger-entity').location).toBe('square');
        const retry = applyJourneyArrivalToDocument(landed.document, normalized, { currentTime: 'Day 1, 09:00' });
        expect(retry.alreadyApplied).toBe(true);
        expect(retry.document.assets.filter(asset => asset.entity_id === 'passenger-entity')).toHaveLength(1);
    });

    it('departs a GROUP with recursively contained cargo and assigns entity_id', () => {
        const res = applyDungeonMapTransaction(strongholdDoc(), {
            operation_id: 'evo-depart-1',
            operations: [{
                op: 'DEPART_ASSET',
                evidence: 'EVOLVED',
                asset_id: 'goblin-raiders',
                route_id: ROUTE.id,
                to_site: 'LOC:2',
                travel_minutes: 360,
                cause: 'Provisions ran low.',
                purpose: 'Raid the village granary.',
                thread_status: 'transformed',
            }],
        }, { transitContext: baseTransit(), frozenAreaIds: [] });
        expect(res.ok).toBe(true);
        expect(res.departures).toHaveLength(1);
        expect(res.document.assets.map(a => a.id)).toEqual(['residents']);
        const dep = res.departures[0];
        expect(dep.carrier.id).toBe('goblin-raiders');
        expect(dep.carrier.entity_id).toBe('ent-1');
        expect(dep.cargo.map(c => c.id)).toEqual(['marked-satchel']);
        expect(dep.cargo[0].entity_id).toBe('ent-2');
        expect(dep.entryAreaId).toBe('north-gate-approach');
    });

    it('rejects invalid route, unmapped destination, bad travel_minutes, frozen bubble, and duplicate in-transit entity', () => {
        const doc = strongholdDoc();
        const makeTx = (overrides = {}) => ({
            operation_id: 'evo-bad',
            operations: [{
                op: 'DEPART_ASSET',
                evidence: 'EVOLVED',
                asset_id: 'goblin-raiders',
                route_id: ROUTE.id,
                to_site: 'LOC:2',
                travel_minutes: 360,
                cause: 'Testing rejection.',
                purpose: 'Test.',
                ...overrides,
            }],
        });

        expect(applyDungeonMapTransaction(doc, makeTx({ route_id: 'missing-route' }), { transitContext: baseTransit() }).errors[0].code)
            .toBe('INVALID_ROUTE');
        expect(applyDungeonMapTransaction(doc, makeTx({ to_site: 'Village' }), { transitContext: baseTransit() }).errors[0])
            .toMatchObject({ code: 'INVALID_ROUTE_DESTINATION', path: 'map.operations[0].to_site', hint: expect.stringContaining('"LOC:2"') });
        expect(applyDungeonMapTransaction(doc, makeTx(), { transitContext: baseTransit({ mappedSiteIds: new Set(['LOC:1']) }) }).errors[0].code)
            .toBe('UNSUPPORTED_TRANSIT_DESTINATION');
        expect(applyDungeonMapTransaction(doc, makeTx({ travel_minutes: 0 }), { transitContext: baseTransit() }).errors[0].code)
            .toBe('INVALID_TRAVEL_MINUTES');
        expect(applyDungeonMapTransaction(doc, makeTx({ travel_minutes: 12.5 }), { transitContext: baseTransit() }).errors[0].code)
            .toBe('INVALID_TRAVEL_MINUTES');
        expect(applyDungeonMapTransaction(doc, makeTx(), { transitContext: baseTransit(), frozenAreaIds: ['stronghold-gate'] }).errors[0].code)
            .toBe('PLAYER_BUBBLE_FROZEN');

        const taggedDoc = strongholdDoc();
        taggedDoc.assets.find(a => a.id === 'goblin-raiders').entity_id = 'ent-active';
        expect(applyDungeonMapTransaction(taggedDoc, makeTx(), {
            transitContext: baseTransit({ activeJourneyEntityIds: new Set(['ent-active']) }),
        }).errors[0].code).toBe('ENTITY_ALREADY_IN_TRANSIT');
    });

    it('lands idempotently, disambiguates colliding local IDs, remaps cargo location, and falls back to areas[0]', () => {
        const departed = applyDungeonMapTransaction(strongholdDoc(), {
            operation_id: 'evo-dep-collision',
            operations: [{
                op: 'DEPART_ASSET',
                evidence: 'EVOLVED',
                asset_id: 'goblin-raiders',
                route_id: ROUTE.id,
                to_site: 'LOC:2',
                travel_minutes: 360,
                cause: 'Low food.',
                purpose: 'Raid the granary.',
            }],
        }, { transitContext: baseTransit() });
        const journey = buildJourneyFromDeparture(departed.departures[0], {
            operationId: 'evo-dep-collision',
            departedAtMinutes: 480,
            departedAtLabel: 'Day 1, 08:00 AM',
            arrivesAtMinutes: 840,
            arrivesAtLabel: 'Day 1, 02:00 PM',
            fromSiteLabel: 'Goblin Stronghold',
            idGenerator: () => 'jrn-1',
        });

        const dest = villageDoc();
        // Inject colliding local asset IDs belonging to unrelated entities.
        dest.assets.push(
            { id: 'goblin-raiders', kind: 'OBJECT', name: 'Wooden decoy', location: 'square', state: 'INTACT', knowledge: 'KNOWN', detail: 'Unrelated prop.' },
            { id: 'marked-satchel', kind: 'OBJECT', name: 'Local satchel', location: 'square', state: 'INTACT', knowledge: 'KNOWN', detail: 'Unrelated satchel.' },
        );
        const landed = applyJourneyArrivalToDocument(dest, journey, { currentTime: 'Day 1, 02:00 PM' });
        expect(landed.ok).toBe(true);
        expect(landed.alreadyApplied).toBe(false);
        expect(landed.localCarrierId).toBe('goblin-raiders-2');
        expect(landed.localCargoIds).toEqual(['marked-satchel-2']);
        expect(landed.resolvedAreaId).toBe('north-gate-approach');
        const arrivedCarrier = landed.document.assets.find(a => a.id === 'goblin-raiders-2');
        const arrivedCargo = landed.document.assets.find(a => a.id === 'marked-satchel-2');
        expect(arrivedCarrier.entity_id).toBe('ent-1');
        expect(arrivedCarrier.knowledge).toBe('UNREVEALED');
        expect(arrivedCargo.location).toBe('goblin-raiders-2');
        expect(arrivedCargo.entity_id).toBe('ent-2');
        expect(landed.thread.cause).toContain('[PRIVATE INTENT:');
        expect(landed.thread.cause.endsWith(']')).toBe(true);
        expect(landed.thread.cause.length).toBeLessThanOrEqual(240);

        // Verbose observable + long purpose/cause stays <= 240 chars with balanced brackets and clean word boundaries.
        const verboseJourney = buildJourneyFromDeparture({
            ...departed.departures[0],
            routeName: 'The Long Winding Muddy Northern Causeway Past the Old Quarry',
            cause: 'Provisions at the stronghold are down to moldy turnip skins and stagnant cistern water after three days of cold sleet.',
            purpose: 'Raid the fortified Millbrook stone granary for winter grain sacks and haul whatever can be carried back before dawn.',
            carrier: { ...departed.departures[0].carrier, name: 'Starving goblin warband raiders' },
            cargo: [
                { ...departed.departures[0].cargo[0], name: 'Branded yellow-tooth leather satchel' },
                { id: 'rope', kind: 'OBJECT', name: 'Coiled hemp climbing rope and grappling hooks', location: 'goblin-raiders', state: 'INTACT', knowledge: 'UNREVEALED', detail: '' },
            ],
        }, {
            operationId: 'evo-dep-verbose',
            departedAtMinutes: 480,
            departedAtLabel: 'Day 1, 08:00 AM',
            arrivesAtMinutes: 840,
            arrivesAtLabel: 'Day 1, 02:00 PM',
            fromSiteLabel: 'Goblin Stronghold',
            idGenerator: () => 'jrn-verbose',
        });
        const verboseLanded = applyJourneyArrivalToDocument(villageDoc(), verboseJourney, { currentTime: 'Day 1, 02:00 PM' });
        expect(verboseLanded.thread.cause.length).toBeLessThanOrEqual(240);
        expect(verboseLanded.thread.cause).toContain('[PRIVATE INTENT:');
        expect(verboseLanded.thread.cause.endsWith(']')).toBe(true);
        expect(verboseLanded.thread.cause).toContain('…]');

        // Replaying arrival onto the same document deduplicates by entity_id.
        const replay = applyJourneyArrivalToDocument(landed.document, journey);
        expect(replay.alreadyApplied).toBe(true);
        expect(replay.document.assets.filter(a => a.entity_id === 'ent-1')).toHaveLength(1);

        // Missing entryAreaId falls back to areas[0].id.
        const fallback = applyJourneyArrivalToDocument(villageDoc(), { ...journey, entryAreaId: 'no-such-area' });
        expect(fallback.resolvedAreaId).toBe('square');
    });

    it('appends journeys idempotently, bounds arrived entries, and sorts due arrivals', () => {
        const j1 = buildJourneyFromDeparture({
            fromSiteId: 'LOC:1', toSiteId: 'LOC:2', routeId: 'r1', travelMinutes: 120,
            entityId: 'e1', carrier: { id: 'a', entity_id: 'e1', name: 'Scout A', count: 2 }, cargo: [],
        }, { operationId: 'op-1', departedAtMinutes: 0, arrivesAtMinutes: 120, idGenerator: () => 'j-b' });
        const j2 = buildJourneyFromDeparture({
            fromSiteId: 'LOC:1', toSiteId: 'LOC:2', routeId: 'r1', travelMinutes: 60,
            entityId: 'e2', carrier: { id: 'b', entity_id: 'e2', name: 'Scout B', count: 2 }, cargo: [],
        }, { operationId: 'op-2', departedAtMinutes: 0, arrivesAtMinutes: 60, idGenerator: () => 'j-a' });
        const list = appendJourneys([], [j1, j1, j2]);
        expect(list).toHaveLength(2);
        expect(dueJourneysAt(list, 120).map(j => j.id)).toEqual(['j-a', 'j-b']);
        expect(dueJourneysAt(list, 90).map(j => j.id)).toEqual(['j-a']);
    });

    it('formats outgoing routes from objective geography and core overview stripped of PRIVATE and player discovery', () => {
        expect(stripPrivateMarkers('A farming village with a granary. [PRIVATE: secret tunnel]')).toBe('A farming village with a granary.');
        expect(stripPrivateMarkers('Public overview.\n[PRIVATE]\nSecret vault below.')).toBe('Public overview.');
        const text = formatOutgoingRoutesForEvolution({
            siteId: 'LOC:1',
            routes: [ROUTE],
            rows: [
                { id: 'LOC:1', label: 'Goblin Stronghold', hasMap: true },
                { id: 'LOC:2', label: 'Millbrook Village', hasMap: true },
            ],
            worldSites: { 'LOC:1': { x: 0, y: 0 }, 'LOC:2': { x: 0, y: -18 } },
            readEntryCore: id => id === 'LOC:2'
                ? 'A small farming village with a granary and chapel. [PRIVATE: hidden relic in crypt]'
                : '',
        });
        expect(text).toContain('route_id: route-north-road');
        expect(text).toContain('(leaving Goblin Stronghold) -> Millbrook Village (to_site: LOC:2, 18 km, S)');
        expect(text).toContain('MAPPED (DEPART_ASSET supported)');
        expect(text).toContain('A small farming village with a granary and chapel.');
        expect(text).not.toContain('hidden relic');
        expect(text).not.toContain('Player-only rumor');
    });

    it('allows Evolution to reactivate its own unrevealed non-kill props while keeping DEAD/DESTROYED/KNOWN locked', () => {
        const doc = normalizeDungeonMapDocument({
            version: 3,
            site: 'Goblin Stronghold',
            kind: 'DUNGEON',
            areas: [{ id: 'gate', name: 'Gate', knowledge: 'UNREVEALED', geometry: [], connections: [] }],
            assets: [
                { id: 'bramble-plug', kind: 'OBJECT', name: 'Bramble Plug', location: 'gate', state: 'DEACTIVATED', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION', detail: 'Hauled aside.' },
                { id: 'known-trap', kind: 'TRAP', name: 'Known Trap', location: 'gate', state: 'DEACTIVATED', knowledge: 'KNOWN', origin: 'MAP_EVOLUTION', detail: 'Disarmed by party.' },
                { id: 'dead-scout', kind: 'CREATURE', name: 'Dead Scout', location: 'gate', state: 'DEAD', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION', detail: 'Killed.' },
                { id: 'smashed-door', kind: 'BARRIER', name: 'Smashed Door', location: 'gate', state: 'DESTROYED', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION', detail: 'Broken.' },
            ],
        });
        expect(applyDungeonMapTransaction(doc, {
            operation_id: 'evo-reset-plug',
            operations: [{ op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'bramble-plug', state: 'INTACT', cause: 'Hauled back across the passage.' }],
        }).ok).toBe(true);
        for (const [id, nextState] of [['known-trap', 'ARMED'], ['dead-scout', 'ACTIVE'], ['smashed-door', 'INTACT']]) {
            const res = applyDungeonMapTransaction(doc, {
                operation_id: `evo-block-${id}`,
                operations: [{ op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: id, state: nextState, cause: 'Should stay locked.' }],
            });
            expect(res.ok).toBe(false);
            expect(res.errors[0].code).toBe('PLAY_CANON_LOCKED');
        }
    });

    it('builds hosted gateway boundaries without leaking living actors, loot, or other areas', () => {
        const parentDoc = normalizeDungeonMapDocument({
            version: 3,
            site: 'Oakhaven Hamlet',
            kind: 'SETTLEMENT',
            areas: [
                { id: 'square', name: 'Square', knowledge: 'KNOWN', geometry: ['Cobbles.'], connections: [{ to: 'chapel', state: 'OPEN', detail: '' }] },
                { id: 'chapel', name: 'Chapel', knowledge: 'KNOWN', geometry: ['Old stone chapel.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
            ],
            assets: [
                { id: 'gw-crypt', kind: 'SUBDUNGEON', name: 'Cathedral Undercroft', location: 'chapel', state: 'INTACT', knowledge: 'KNOWN', detail: 'Trapdoor barred with iron chains. [PRIVATE: DC 16 Athletics]' },
                { id: 'pew-barricade', kind: 'OBJECT', name: 'Pew Barricade', location: 'chapel', state: 'INTACT', knowledge: 'KNOWN', detail: 'Oak pews wedged over the hatch.' },
                { id: 'priest', kind: 'CREATURE', name: 'Brother Aldric', location: 'chapel', state: 'ALERT', knowledge: 'KNOWN', detail: 'Watching the hatch.' },
                { id: 'watch', kind: 'GROUP', name: 'Hamlet Watch', location: 'square', state: 'ALERT', knowledge: 'KNOWN', count: 6, detail: 'Holding the square.' },
                { id: 'chalice', kind: 'LOOT', name: 'Silver Chalice', location: 'chapel', state: 'AVAILABLE', knowledge: 'KNOWN', detail: 'Valuable.' },
            ],
        });
        const childDoc = normalizeDungeonMapDocument({
            version: 3,
            site: 'Cathedral Undercroft',
            kind: 'DUNGEON',
            hostSite: 'Oakhaven Hamlet',
            hostBrief: 'Trapdoor in the chapel.',
            areas: [
                { id: 'crypt-landing', name: 'Crypt Landing', knowledge: 'UNREVEALED', geometry: ['Cold stone stairs.'], connections: [] },
            ],
            assets: [
                { id: 'raiders', kind: 'GROUP', name: 'Bone raiders', location: 'crypt-landing', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 5, detail: 'Climbing.' },
            ],
        });
        const parentBoundary = summarizeGatewayBoundary(parentDoc, 'chapel');
        expect(parentBoundary).toContain('Cathedral Undercroft');
        expect(parentBoundary).toContain('Trapdoor barred with iron chains.');
        expect(parentBoundary).toContain('Pew Barricade');
        expect(parentBoundary).not.toContain('DC 16');
        expect(parentBoundary).not.toContain('Brother Aldric');
        expect(parentBoundary).not.toContain('Hamlet Watch');
        expect(parentBoundary).not.toContain('Silver Chalice');

        const gateways = buildHostedGatewaysForSites([
            { entryId: 'LOC:1', siteRoot: 'Oakhaven Hamlet', hostEntryId: null, hostAreaId: null, document: parentDoc },
            { entryId: 'LOC:2', siteRoot: 'Cathedral Undercroft', hostEntryId: 'LOC:1', hostAreaId: 'chapel', document: childDoc },
        ]);
        expect(gateways).toHaveLength(1);
        expect(gateways[0]).toMatchObject({
            id: 'gateway:LOC:2',
            connectionKind: 'gateway',
            from: 'LOC:1',
            to: 'LOC:2',
            fromAreaId: 'chapel',
            toAreaId: 'crypt-landing',
            distance: 0,
        });

        const upText = formatOutgoingRoutesForEvolution({
            siteId: 'LOC:2',
            routes: [],
            gateways,
            mappedSiteIds: new Set(['LOC:1', 'LOC:2']),
        });
        expect(upText).toContain('HOSTED GATEWAY');
        expect(upText).toContain('(up into host map, leaving Cathedral Undercroft)');
        expect(upText).toContain('route_id: gateway:LOC:2');
        expect(upText).toContain('travel_minutes: 0');
        expect(upText).toContain('lands at area: chapel');
        expect(upText).toContain('Pew Barricade');

        const downText = formatOutgoingRoutesForEvolution({
            siteId: 'LOC:1',
            routes: [],
            gateways,
            mappedSiteIds: new Set(['LOC:1', 'LOC:2']),
        });
        expect(downText).toContain('(down into hosted sub-map, leaving Oakhaven Hamlet)');
        expect(downText).toContain('lands at area: crypt-landing');
        expect(downText).toContain('Crypt Landing');
        expect(downText).not.toContain('Bone raiders');

        // DEPART_ASSET allows travel_minutes: 0 on gateway, still rejects 0 on overland route.
        const asc = applyDungeonMapTransaction(childDoc, {
            operation_id: 'evo-ascend-0',
            operations: [{
                op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'raiders',
                route_id: 'gateway:LOC:2', to_site: 'LOC:1', travel_minutes: 0,
                cause: 'Bursting up the stairs.', purpose: 'Attack the chapel.',
            }],
        }, {
            transitContext: {
                siteId: 'LOC:2',
                routes: [],
                gateways,
                mappedSiteIds: new Set(['LOC:1', 'LOC:2']),
                activeJourneyEntityIds: new Set(),
                idGenerator: () => 'ent-gw-1',
            },
        });
        expect(asc.ok).toBe(true);
        expect(asc.departures[0]).toMatchObject({ connectionKind: 'gateway', entryAreaId: 'chapel', travelMinutes: 0 });
        const gwJourney = buildJourneyFromDeparture(asc.departures[0], {
            operationId: 'evo-ascend-0', departedAtMinutes: 480, arrivesAtMinutes: 480,
            fromSiteLabel: 'Cathedral Undercroft', idGenerator: () => 'jrn-gw-1',
        });
        expect(gwJourney.connectionKind).toBe('gateway');
        expect(gwJourney.handoff.observable).toContain('emerged through Cathedral Undercroft');

        // Overland route still rejects travel_minutes: 0.
        expect(applyDungeonMapTransaction(strongholdDoc(), {
            operation_id: 'evo-overland-0',
            operations: [{
                op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders',
                route_id: ROUTE.id, to_site: 'LOC:2', travel_minutes: 0,
                cause: 'Too fast.', purpose: 'Test.',
            }],
        }, { transitContext: baseTransit() }).errors[0].code).toBe('INVALID_TRAVEL_MINUTES');
    });

    it('fails cleanly without throwing or dropping cargo when journey payload cargo or passengers are malformed', () => {
        const dest = villageDoc();
        const base = payload => ({
            id: 'j-malformed', status: 'in_transit', fromSiteId: 'LOC:1', toSiteId: 'LOC:2',
            connectionKind: 'route', routeId: ROUTE.id, departedAtMinutes: 480, travelMinutes: 60, arrivesAtMinutes: 540,
            entityId: 'ent-malformed',
            payload: {
                carrier: { id: 'caravan', entity_id: 'ent-malformed', kind: 'GROUP', name: 'Caravan', location: 'square', state: 'ACTIVE', count: 2 },
                ...payload,
            },
        });
        for (const payload of [
            { cargo: [null] },
            { cargo: { id: 'crate', kind: 'OBJECT', name: 'Crate' } },
            { passengers: [null] },
            { passengers: { id: 'p1', name: 'Guest' } },
        ]) {
            const result = applyJourneyArrivalToDocument(dest, base(payload), { currentTime: 'Day 1, 09:00' });
            expect(result.ok).toBe(false);
            expect(result.error).toBeTruthy();
        }
    });
});
