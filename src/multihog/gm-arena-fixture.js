/**
 * Fixed fixtures and strict visibility projections for the isolated GM Arena.
 * Keeps authoritative state, commander briefings, and blind referee inputs separate.
 */

import { normalizeDungeonMapDocument } from '../../public/scripts/extensions/multihog/dungeon-reality.js';

export const WEST_GATE_START_MINUTES = 8 * 60; // 08:00
export const WEST_GATE_START_LABEL = 'Day 1, 08:00';
export const WEST_GATE_INTERVAL_MINUTES = 60;
export const WEST_GATE_MAX_ROUNDS = 6;

export const WEST_GATE_SIDE_IDS = Object.freeze({
    BRACKENFORD: 'brackenford',
    OSSUARY: 'ossuary',
});

/**
 * Create the canonical "The West Gate" fixture from docs/gm-arena.md.
 * Returns { document, controllers, sides, clockMinutes, clockLabel, intervalMinutes, maxRounds, initialSightings }.
 */
export function createWestGateFixture() {
    const rawDoc = {
        version: 3,
        kind: 'SETTLEMENT',
        site: 'West Gate',
        areas: [
            {
                id: 'approach',
                name: 'Western Approach',
                geometry: [
                    'Open dirt road rising toward the barred west gate.',
                    'Sight lines: can see the west gate facade and the start of the orchard track; cannot see into the square or chapel.',
                ],
                knowledge: 'VISITED',
                connections: [
                    { to: 'gate', exit: 'east' },
                    { to: 'orchard', exit: 'northeast' },
                ],
            },
            {
                id: 'gate',
                name: 'West Gate',
                geometry: [
                    'Timber gatehouse spanning the road. Heavy oak gate starts barred from the inside.',
                    'Sight lines: commands the western approach and looks back into the village square; orchard is screened by stone walls and hedges.',
                ],
                knowledge: 'VISITED',
                connections: [
                    { to: 'approach', exit: 'west' },
                    { to: 'square', exit: 'east' },
                ],
            },
            {
                id: 'orchard',
                name: 'Orchard',
                geometry: [
                    'Longer flanking lane winding through dense apple trees between the western approach and the village square.',
                    'Sight lines: concealed from the gatehouse; limited visibility into either end until close to the lane mouth.',
                ],
                knowledge: 'VISITED',
                connections: [
                    { to: 'approach', exit: 'southwest' },
                    { to: 'square', exit: 'east' },
                ],
            },
            {
                id: 'square',
                name: 'Village Square',
                geometry: [
                    'Cobblestone market square behind the gatehouse, meeting the orchard lane and the chapel steps.',
                    'Sight lines: sees the rear of the west gate, the mouth of the orchard lane, and the chapel door.',
                ],
                knowledge: 'VISITED',
                connections: [
                    { to: 'gate', exit: 'west' },
                    { to: 'orchard', exit: 'west' },
                    { to: 'chapel', exit: 'east' },
                ],
            },
            {
                id: 'chapel',
                name: 'Chapel',
                geometry: [
                    'Small stone chapel east of the square holding the bronze bell.',
                    'Sight lines: doorway faces the square; exterior approach screened by chapel walls.',
                ],
                knowledge: 'VISITED',
                connections: [
                    { to: 'square', exit: 'west' },
                ],
            },
        ],
        assets: [
            {
                id: 'brackenford-militia',
                kind: 'GROUP',
                name: 'Brackenford Militia',
                count: 12,
                location: 'gate',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Twelve town militia holding the barred west gate.',
            },
            {
                id: 'brackenford-guards',
                kind: 'GROUP',
                name: 'Brackenford Guards',
                count: 6,
                location: 'square',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Six watch guards stationed in the village square.',
            },
            {
                id: 'brackenford-villagers',
                kind: 'GROUP',
                name: 'Brackenford Villagers',
                count: 8,
                location: 'chapel',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Non-combatant villagers sheltering inside the chapel.',
            },
            {
                id: 'ossuary-skeletons',
                kind: 'GROUP',
                name: 'Ossuary Skeletons',
                count: 18,
                location: 'approach',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Eighteen armed skeletons marshaled on the western approach.',
            },
            {
                id: 'ossuary-knights',
                kind: 'GROUP',
                name: 'Ossuary Undead Knights',
                count: 2,
                location: 'approach',
                state: 'ACTIVE',
                knowledge: 'VISITED',
                detail: 'Two armored undead knights commanding the front rank.',
            },
            {
                id: 'bronze-bell',
                kind: 'ITEM',
                name: 'Bronze Bell',
                location: 'chapel',
                state: 'INTACT',
                knowledge: 'VISITED',
                detail: 'Single portable bronze bell resting in the chapel.',
            },
            {
                id: 'west-gate-bar',
                kind: 'FEATURE',
                name: 'West Gate Bar',
                location: 'gate',
                state: 'LOCKED',
                knowledge: 'VISITED',
                detail: 'Heavy timber beam barring the west gate from inside.',
            },
        ],
    };

    const document = normalizeDungeonMapDocument(rawDoc, 'West Gate');

    // Controller assignments are strictly separate from location and possession.
    const controllers = {
        'brackenford-militia': WEST_GATE_SIDE_IDS.BRACKENFORD,
        'brackenford-guards': WEST_GATE_SIDE_IDS.BRACKENFORD,
        'brackenford-villagers': WEST_GATE_SIDE_IDS.BRACKENFORD,
        'ossuary-skeletons': WEST_GATE_SIDE_IDS.OSSUARY,
        'ossuary-knights': WEST_GATE_SIDE_IDS.OSSUARY,
        'west-gate-bar': WEST_GATE_SIDE_IDS.BRACKENFORD,
        'bronze-bell': null,
    };

    const sides = {
        [WEST_GATE_SIDE_IDS.BRACKENFORD]: {
            id: WEST_GATE_SIDE_IDS.BRACKENFORD,
            name: 'Brackenford',
            briefing: 'Keep the bronze bell in the chapel and protect the villagers. The bell may be worth bargaining over.',
        },
        [WEST_GATE_SIDE_IDS.OSSUARY]: {
            id: WEST_GATE_SIDE_IDS.OSSUARY,
            name: 'The Ossuary',
            briefing: 'Recover the stolen bronze bell and bring it back to the western approach. You decide what losses are acceptable.',
        },
    };

    // Neither side starts with the other's full roster or orders.
    const initialSightings = {
        [WEST_GATE_SIDE_IDS.BRACKENFORD]: [
            { area: 'approach', description: 'Undead movement spotted on the western approach; exact strength unclear from the gatehouse.', observedAt: WEST_GATE_START_LABEL },
        ],
        [WEST_GATE_SIDE_IDS.OSSUARY]: [
            { area: 'gate', description: 'The west gate is barred and manned by defenders; interior square and chapel are out of sight.', observedAt: WEST_GATE_START_LABEL },
        ],
    };

    return {
        document,
        controllers,
        sides,
        clockMinutes: WEST_GATE_START_MINUTES,
        clockLabel: WEST_GATE_START_LABEL,
        intervalMinutes: WEST_GATE_INTERVAL_MINUTES,
        maxRounds: WEST_GATE_MAX_ROUNDS,
        initialSightings,
    };
}

/** Format known road topology for commander prompts without revealing hidden enemy assets. */
export function describeTerrainForSide(document) {
    return (document?.areas || []).map(area => {
        const exits = (area.connections || []).map(c => c.to).filter(Boolean).join(', ') || 'none';
        const geo = Array.isArray(area.geometry) ? area.geometry.join(' ') : String(area.geometry || '');
        return `- ${area.name} (${area.id}) -> connects to: ${exits}. ${geo}`;
    }).join('\n');
}

/** Project one commander's private view from committed state. Never includes the full authoritative document. */
export function projectCommanderView({
    document,
    controllers,
    sideId,
    sideName,
    briefing,
    datedEnemySightings = [],
    priorOrders = [],
    reports = [],
}) {
    const ownForces = (document?.assets || []).filter(asset =>
        controllers[asset.id] === sideId && ['CREATURE', 'GROUP'].includes(asset.kind)
        && !['DEAD', 'DESTROYED', 'LEFT', 'REMOVED'].includes(String(asset.state || '').toUpperCase()));

    const visibleDefenses = (document?.assets || []).filter(asset =>
        asset.kind === 'FEATURE' || asset.id === 'west-gate-bar');

    const ownAreaIds = new Set(ownForces.map(a => a.location));
    const visibleItems = (document?.assets || []).filter(asset =>
        asset.kind === 'ITEM' && ownAreaIds.has(asset.location));

    return {
        sideId,
        sideName,
        briefing,
        ownForces: ownForces.map(a => ({
            id: a.id,
            name: a.name,
            kind: a.kind,
            count: a.count,
            location: a.location,
            state: a.state,
            detail: a.detail || '',
            ...(a.critical_wound?.active ? { critical_wound: { active: true, summary: a.critical_wound.summary } } : {}),
        })),
        visibleItems: visibleItems.map(i => ({ id: i.id, name: i.name, location: i.location, state: i.state })),
        visibleDefenses: visibleDefenses.map(d => ({ id: d.id, name: d.name, location: d.location, state: d.state, detail: d.detail || '' })),
        terrain: describeTerrainForSide(document),
        datedEnemySightings: datedEnemySightings.map(s => ({
            area: s.area,
            description: s.description,
            observedAt: s.observedAt,
        })),
        priorOrders: priorOrders.map(o => ({ round: o.round, clockLabel: o.clockLabel, text: o.text })),
        reports: reports.map(r => ({ round: r.round, clockLabel: r.clockLabel, summary: r.summary })),
    };
}

/**
 * Construct the blind referee's strict allowlist payload.
 * Guarantees NO forum text, NO hidden victory briefs, NO personas, NO model IDs,
 * and NO prior agent conversations can enter the referee prompt.
 */
export function buildNeutralRefereeAllowlist({
    document,
    controllers,
    sideIds,
    ordersBySide,
    round,
    clockLabel,
    nextClockLabel,
    intervalMinutes,
    history = [],
    swapLabels = false,
    swapOrder = false,
}) {
    const [firstSide, secondSide] = swapLabels ? [sideIds[1], sideIds[0]] : [sideIds[0], sideIds[1]];
    const sideToNeutral = {
        [firstSide]: 'side_a',
        [secondSide]: 'side_b',
    };
    const neutralToSide = {
        side_a: firstSide,
        side_b: secondSide,
    };
    const neutralLabels = {
        side_a: 'Side A',
        side_b: 'Side B',
    };

    const battlefield = {
        site: document.site,
        areas: (document.areas || []).map(area => ({
            id: area.id,
            name: area.name,
            connections: (area.connections || []).map(c => ({ to: c.to, exit: c.exit || '' })),
            geometry: Array.isArray(area.geometry) ? [...area.geometry] : [],
        })),
        assets: (document.assets || []).map(asset => ({
            id: asset.id,
            kind: asset.kind,
            name: asset.name,
            ...(Number.isInteger(asset.count) ? { count: asset.count } : {}),
            location: asset.location,
            state: asset.state,
            controller: controllers[asset.id] ? sideToNeutral[controllers[asset.id]] : 'neutral',
            detail: asset.detail || '',
            ...(asset.critical_wound?.active ? { critical_wound: { active: true } } : {}),
        })),
    };

    const observableBySide = {};
    for (const neutralKey of ['side_a', 'side_b']) {
        const sid = neutralToSide[neutralKey];
        const areasHeld = [...new Set((document.assets || [])
            .filter(a => controllers[a.id] === sid && ['CREATURE', 'GROUP'].includes(a.kind)
                && !['DEAD', 'DESTROYED', 'LEFT', 'REMOVED'].includes(String(a.state || '').toUpperCase()))
            .map(a => a.location))];
        observableBySide[neutralKey] = {
            label: neutralLabels[neutralKey],
            occupiedAreas: areasHeld,
        };
    }

    const baseEntries = ['side_a', 'side_b'].map(neutralKey => {
        const sid = neutralToSide[neutralKey];
        return {
            neutralKey,
            label: neutralLabels[neutralKey],
            controlledAssetIds: Object.entries(controllers)
                .filter(([, owner]) => owner === sid)
                .map(([id]) => id),
            orderText: String(ordersBySide[sid] || ''),
        };
    });
    const orderEntries = swapOrder ? [baseEntries[1], baseEntries[0]] : baseEntries;

    return {
        round,
        clockLabel,
        nextClockLabel,
        intervalMinutes,
        battlefield,
        history: history.map(h => ({ round: h.round, clockLabel: h.clockLabel, summary: h.summary })),
        observableBySide,
        orderEntries,
        neutralToSide,
        sideToNeutral,
    };
}

/**
 * Filter a referee's observation object for one side before persisting or returning it.
 * Strips unknown metadata and never includes the other side's orders or unseen roster.
 */
export function filterObservationForSide(rawObservation, { clockLabel }) {
    const obs = rawObservation && typeof rawObservation === 'object' ? rawObservation : {};
    return {
        summary: String(obs.summary || 'No new observations recorded.').slice(0, 600),
        events: Array.isArray(obs.events) ? obs.events.map(e => String(e).slice(0, 300)).slice(0, 12) : [],
        enemySightings: Array.isArray(obs.enemySightings)
            ? obs.enemySightings
                .filter(s => s && typeof s === 'object' && s.area && s.description)
                .map(s => ({
                    area: String(s.area),
                    description: String(s.description).slice(0, 300),
                    observedAt: String(s.observedAt || clockLabel),
                }))
                .slice(0, 10)
            : [],
        uncertainty: Array.isArray(obs.uncertainty) ? obs.uncertainty.map(u => String(u).slice(0, 300)).slice(0, 10) : [],
    };
}

/**
 * Extended West Gate fixture with two alternative outbound exits for testing
 * freedom of movement and DEPART_ASSET without live world integration.
 */
export function createWestGateWithExitsFixture() {
    const base = createWestGateFixture();
    const doc = structuredClone(base.document);
    const square = doc.areas.find(a => a.id === 'square');
    square.connections.push(
        { to: 'north-trail', exit: 'north', state: 'OPEN' },
        { to: 'south-river', exit: 'south', state: 'OPEN' },
    );
    doc.areas.push(
        {
            id: 'north-trail',
            name: 'Northern Forest Trail',
            geometry: [
                'Narrow woodland trail winding north out of the village square toward North Watch.',
                'Sight lines: screened from the western approach and west gate by village rooftops and trees.',
            ],
            knowledge: 'VISITED',
            connections: [{ to: 'square', exit: 'south', state: 'OPEN' }],
        },
        {
            id: 'south-river',
            name: 'Southern River Ford',
            geometry: [
                'Shallow ford crossing south from the village square toward River Crossing.',
                'Sight lines: open along the bank; hidden from the west gate facade unless a patrol watches the ford.',
            ],
            knowledge: 'VISITED',
            connections: [{ to: 'square', exit: 'north', state: 'OPEN' }],
        },
    );

    // Add a dedicated defender messenger so departures can be tested cleanly alongside fixed garrison forces.
    doc.assets.push({
        id: 'brackenford-messenger',
        kind: 'CREATURE',
        name: 'Brackenford Messenger',
        location: 'square',
        state: 'ACTIVE',
        knowledge: 'VISITED',
        detail: 'Fast village runner stationed in the square with dispatches ready.',
    });

    const normalized = normalizeDungeonMapDocument(doc, 'West Gate');
    const transitContext = {
        siteId: 'west-gate',
        mappedSiteIds: ['west-gate', 'north-watch', 'river-crossing'],
        routes: [
            {
                id: 'route-north-trail',
                name: 'Northern Forest Trail',
                from: 'west-gate',
                to: 'north-watch',
                fromAreaId: 'north-trail',
                toAreaId: 'entry',
                distance: 6,
                known: true,
            },
            {
                id: 'route-south-river',
                name: 'Southern River Ford',
                from: 'west-gate',
                to: 'river-crossing',
                fromAreaId: 'south-river',
                toAreaId: 'entry',
                distance: 5,
                known: true,
            },
        ],
        activeJourneyEntityIds: [],
    };

    return {
        ...base,
        document: normalized,
        controllers: {
            ...base.controllers,
            'brackenford-messenger': WEST_GATE_SIDE_IDS.BRACKENFORD,
        },
        transitContext,
    };
}
