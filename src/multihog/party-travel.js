import { findLatestDungeonLocation, isOpenCountryLocation, splitLocationSegments } from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { randomInt } from 'node:crypto';
import { interpolatePosition, locationRows, previewPosition, relativePosition, routeWaypoints, territoryGeometry } from '../lorebooks/spatial-world.js';
import { roadGeometry } from '../../public/scripts/multihog/road-geometry.js';
import { extractMemoClockTime, replaceTravelClock } from './tracker-status-duration.js';
import { normalizeJourneysList, stripPrivateMarkers, TRAVEL_POSTURES } from '../../public/scripts/extensions/multihog/map-transit-lib.js';
import { findEnRouteCrossings, journeyPositionAt, journeyVelocity } from '../../public/scripts/extensions/multihog/map-enroute-lib.js';
import { SURVEY_DESCRIPTION, TRAVEL_DESCRIPTION } from '../../public/scripts/multihog/spatial-prompts.js';
import { occupiedLocationChain } from './spatial-context.js';
import { formatCampaignTime } from './campaign-time.js';
import { commitNarratorTool, readNarratorToolResults } from './narrator-tool-store.js';
import { MultihogStateError } from './errors.js';

const minutes = { type: 'integer', minimum: 1, maximum: 525600 };
export const TRAVEL_TOOL = {
    type: 'function',
    function: {
        name: 'travel', description: TRAVEL_DESCRIPTION,
        parameters: {
            type: 'object', additionalProperties: false, required: ['advance_minutes'],
            properties: {
                advance_minutes: minutes,
                speed_kmh: { type: 'number', exclusiveMinimum: 0, description: 'Travel pace in kilometres per hour. Use the player’s stated pace when supplied.' },
                toward: { type: 'string', description: 'For a named off-road goal always supply its exact name and speed_kmh. The server follows the exact bearing.' },
                route: { type: 'string', description: 'Exact known road name. At a junction or mid-road use toward for the endpoint you want to face.' },
                rejoin: { type: 'string', enum: ['departure', 'nearest'], description: 'Approach the road at the saved exit or closest point. Supply route and speed_kmh. Stop on reaching it.' },
                bearing: { type: 'string', description: 'Only for a compass heading without a named target. Never substitute a rounded bearing for toward.' },
                distance_km: { type: 'number', exclusiveMinimum: 0, description: 'Off road only. Distance covered in advance_minutes.' },
                posture: { type: 'string', enum: TRAVEL_POSTURES },
                reverse: { type: 'boolean', description: 'Turn back on the current road.' },
            },
        },
    },
};

function clock(memo) {
    const { time, raw } = extractMemoClockTime(memo);
    return time && time.minutes >= 0 ? { now: time.minutes, raw } : null;
}

const xy = ({ x, y }) => ({ x, y });

export function travelContext(database, scopeId, world, messages, tracker, { spatialOccupancy = undefined } = {}) {
    const time = clock(tracker.currentMemo);
    if (!time) return null;
    const rows = locationRows(database, scopeId);
    const chain = occupiedLocationChain(rows, messages.map(m => m.payload || m), { spatialOccupancy });
    const area = chain.find(r => r.tier === 'T1');
    const site = chain.find(r => r.tier === 'T2');
    const circle = area && territoryGeometry(world, rows)[area.id];
    if (!circle) return null;
    const prior = tracker.partyTravel;
    const previous = prior?.territoryId === area.id && prior.scopeId === scopeId ? prior : null;
    const position = site ? world.sites[site.id] : previous?.position;
    if (!position || ![position.x, position.y].every(Number.isFinite)) return null;
    let leg = site ? null : previous?.leg;
    const destinations = rows.filter(r => r.tier === 'T2' && r.parentId === area.id
        && ['visited', 'located'].includes(world.sites[r.id]?.state))
        .map(row => ({ name: row.label, ...xy(world.sites[row.id]) }));
    const byId = new Map(rows.map(row => [row.id, row]));
    const routes = [];
    for (const r of world.routes || []) {
        if (!r.known || (site && ![r.from, r.to].includes(site.id))) continue;
        const ends = [r.from, r.to].map(id => byId.get(id));
        if (ends.some(row => row?.parentId !== area.id || !['known', 'visited', 'located'].includes(world.sites[row.id]?.state))) continue;
        if (!site && leg?.routeId !== r.id && previous?.departure?.routeId !== r.id
            && ends.some(row => world.sites[row.id].state === 'known')) continue;
        routes.push({ id: r.id, name: r.name, from: r.from, to: r.to, distance: r.distance, waypoints: routeWaypoints(world, r),
            labels: ends.map(row => row.label), a: xy(world.sites[r.from]), b: xy(world.sites[r.to]) });
    }
    if (leg?.routeId) {
        const road = routes.find(r => r.id === leg.routeId);
        // A GM correction may move the road. Retain the committed party fix.
        if (!road || relativePosition(position, pathFor(road).pointAt(roadProgress(leg))).distance > 1e-8) leg = null;
    }
    return { scopeId, territoryId: area.id, territory: area.label, circle: { ...xy(circle), radius: circle.radius },
        siteId: site?.id, siteName: site?.label, position: xy(position), destinations, routes, leg, now: time.now,
        departure: site ? null : previous?.departure, exposure: previous?.exposure || 0, contact: leg?.routeId ? previous?.contact : null };
}

// Pin only an unambiguous new visited child named by this movement's committed location.
export function pinTravelSite(write, world, travel, messages, { spatialOccupancy = undefined } = {}) {
    if (!write?.geography || travel?.location !== '[OPEN]') return;
    if (spatialOccupancy !== undefined) {
        if (!spatialOccupancy || spatialOccupancy.isUncertain || spatialOccupancy.isOpenCountry) return;
    }
    const footer = spatialOccupancy !== undefined
        ? String(spatialOccupancy.locationText || '')
        : findLatestDungeonLocation(messages);
    if (!footer || isOpenCountryLocation(footer)) return;
    const path = splitLocationSegments(footer);
    const anchor = world.territories?.[travel.territoryId];
    if (!anchor || path.at(-2) !== travel.territory) return;
    const candidates = write.geography.sites.filter(site => {
        if (site.state !== 'visited' || !/^\$created:\d+$/.test(site.id)) return false;
        const op = write.operations[Number(site.id.split(':')[1])];
        return op?.op === 'create' && op.extensions?.locationTier === 'T2'
            && op.parentId === travel.territoryId && op.label === path.at(-1);
    });
    if (candidates.length !== 1) return;
    const { distance, degrees } = relativePosition(anchor, travel.position);
    candidates[0].placement = { relativeTo: travel.territoryId, ...(distance ? { bearing: degrees, distance, unit: 'km' } : {}) };
}

export const SURVEY_TOOL = {
    type: 'function',
    function: {
        name: 'survey', description: SURVEY_DESCRIPTION,
        parameters: { type: 'object', additionalProperties: false, properties: {
            from: { type: 'string', description: 'Located site name. Omit for current party position.' },
            toward: { type: 'string', description: 'Located site name. Omit for nearby sites.' },
        } },
    },
};

function destination(ctx, name) {
    const matches = (ctx.destinations || []).filter(d => d.name === name);
    return matches.length === 1 ? matches[0] : null;
}

export function survey(ctx, { from, toward } = {}) {
    const source = from === undefined ? ctx.position : destination(ctx, from);
    const target = toward === undefined ? null : destination(ctx, toward);
    if (!source || (toward !== undefined && !target)) return 'Use a uniquely named located site within this territory.';
    const sites = (target ? [target] : ctx.destinations || []).map(site => {
        const { bearing, distance } = relativePosition(source, site);
        return { name: site.name, bearing: distance < 1e-9 ? 'here' : bearing, directKm: +distance.toFixed(3) };
    }).sort((a, b) => a.directKm - b.directKm).slice(0, 12);
    return { from: from || 'party', sites };
}

const pathFor = r => roadGeometry(r.a, r.b, r.waypoints);
const roadProgress = leg => leg.forward ? leg.progress : 1 - leg.progress;
const km = n => +n.toFixed(3);
const headings = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' };

function offset(from, to) {
    const { distance, bearing } = relativePosition(from, to);
    return { bearing: distance < 1e-9 ? 'here' : bearing, directKm: km(distance) };
}

function roadReport(road, leg) {
    const report = { onRoad: road.name, from: road.labels[leg.forward ? 0 : 1], coveredKm: km(leg.distance * leg.progress),
        headingTo: road.labels[leg.forward ? 1 : 0] };
    if (!road.waypoints?.length) return report;
    const { points, length } = pathFor(road);
    if (!leg.forward) points.reverse();
    const roadAhead = [];
    const bendsKmFromOrigin = [];
    let covered = leg.distance * leg.progress;
    let milestone = 0;
    for (let i = 1; i < points.length; i++) {
        const { bearing, distance } = relativePosition(points[i - 1], points[i]);
        const segment = distance * leg.distance / length;
        milestone += segment;
        if (i < points.length - 1) bendsKmFromOrigin.push(km(milestone));
        if (segment - covered > 1e-8) roadAhead.push({ bearing, km: km(segment - covered) });
        covered = Math.max(0, covered - segment);
    }
    return { ...report, bendsKmFromOrigin, roadAhead };
}

function roadAccess(ctx) {
    return ctx.routes.map(r => {
        const path = pathFor(r);
        const near = path.nearest(ctx.position);
        const exit = ctx.departure?.routeId === r.id
            && relativePosition(path.pointAt(ctx.departure.progress), ctx.departure.position).distance < 1e-8 ? ctx.departure : null;
        return { road: r.name, ...offset(ctx.position, near.position), from: r.labels[0], alongKm: km(near.progress * r.distance),
            ...(exit && { departure: { ...offset(ctx.position, exit.position), alongKm: km(exit.progress * r.distance),
                headingTo: r.labels[exit.forward ? 1 : 0] } }) };
    }).sort((a, b) => Number(!!b.departure) - Number(!!a.departure) || a.directKm - b.directKm).slice(0, 8);
}

// Private context only. A geometric pass is neither detection nor a forced encounter.
function nearbyTraffic(ctx, journeys) {
    const routes = new Map(ctx.routes.map(r => [r.id, r]));
    const traffic = [];
    for (const j of normalizeJourneysList(journeys)) {
        const r = routes.get(j.routeId);
        if (!r || j.connectionKind !== 'route' || !j.payload?.carrier || ctx.now < j.departedAtMinutes || ctx.now >= j.arrivesAtMinutes) continue;
        const progress = journeyPositionAt(j, r, ctx.now);
        const velocity = journeyVelocity(j, r);
        if (!Number.isFinite(progress) || !velocity) continue;
        const path = pathFor(r);
        const closest = path.nearest(ctx.position, velocity > 0 ? progress : 0, velocity > 0 ? 1 : progress);
        const current = path.pointAt(progress);
        const minutes = Math.max(0, Math.round((closest.progress - progress) / velocity));
        const { name, count } = j.payload.carrier;
        traffic.push({ road: r.name, group: [count > 1 ? count : '', stripPrivateMarkers(name) || 'travelers'].filter(Boolean).join(' '),
            ...offset(ctx.position, current), headingTo: r.labels[velocity > 0 ? 1 : 0],
            closestInMinutes: minutes, closestKm: km(closest.distance) });
    }
    return traffic.sort((a, b) => a.directKm - b.directKm).slice(0, 4);
}

export function travelSummary(ctx, journeys) {
    const { leg, routes, contact } = ctx;
    const road = routes.find(r => r.id === leg?.routeId);
    const access = !ctx.siteId && !road ? roadAccess(ctx) : [];
    const traffic = access.length ? nearbyTraffic(ctx, journeys) : [];
    const listed = ctx.siteId ? routes : road ? [road] : routes.filter(r => access.some(a => a.road === r.name));
    return { nearby: survey(ctx).sites, roads: listed.map(r => [r.name, ...r.labels, r.distance]),
        ...(access.length && { roadAccess: access }), ...(traffic.length && { nearbyTraffic: traffic }),
        ...(road && roadReport(road, leg)),
        ...(leg && { destination: leg.destination, speedKmh: leg.speed, remainingMinutes: leg.remaining, remainingKm: +(leg.distance * (1 - leg.progress)).toFixed(3) }),
        ...(contact && { encounter: contact.observable, approach: contact.approach }) };
}

function requireTravel(condition, message) {
    if (!condition) throw new RangeError(message);
}

function planRoadLeg(ctx, { route, rejoin, toward, speed_kmh: speed, distance_km: distance }, posture) {
    const { routes, position, departure, leg } = ctx;
    const matches = routes.filter(r => r.name === route && (!ctx.siteId || [r.from, r.to].includes(ctx.siteId))
        && (rejoin !== 'departure' || r.id === departure?.routeId)
        && (!toward || (ctx.siteId ? r.labels[r.from === ctx.siteId ? 1 : 0] === toward : r.labels.includes(toward))));
    requireTravel(matches.length === 1 && distance === undefined, 'Choose one known road endpoint or rejoin a known road by name.');
    const road = matches[0];
    const path = pathFor(road);
    const saved = departure?.routeId === road.id ? departure : null;
    const prior = leg?.routeId === road.id ? leg : saved;
    const target = rejoin === 'departure' ? saved
        : ctx.siteId ? { progress: road.from === ctx.siteId ? 0 : 1 }
            : leg?.routeId === road.id ? { progress: roadProgress(leg) } : path.nearest(position);
    const end = path.pointAt(target.progress);
    const gap = relativePosition(position, end).distance;
    requireTravel(rejoin !== 'departure' || relativePosition(end, saved.position).distance < 1e-8, 'Road moved. Use nearest.');
    requireTravel(gap < 1e-8 || rejoin, 'Off road. Use rejoin with departure or nearest and speed_kmh.');
    const forward = ctx.siteId ? road.from === ctx.siteId : toward ? road.labels[1] === toward : prior?.forward;
    requireTravel(typeof forward === 'boolean', 'Name the endpoint to face with toward.');
    const progress = forward ? target.progress : 1 - target.progress;
    const joined = { routeId: road.id, forward, progress, distance: road.distance, speed: speed ?? leg?.speed,
        destination: road.labels[forward ? 1 : 0], posture, checked: prior?.checked };
    if (gap < 1e-8) {
        requireTravel(!rejoin, 'Already on the road. Omit rejoin to follow it.');
        requireTravel(progress < 1, 'Already at this endpoint.');
        return leg?.routeId === road.id && leg.forward === forward ? structuredClone(leg) : joined;
    }
    return { start: position, end, distance: gap, progress: 0, destination: road.name, direct: true, join: joined };
}

export function advanceTravel(ctx, args, journeys, events, die = sides => randomInt(1, sides + 1)) {
    const { position, territoryId, scopeId, now, routes } = ctx;
    requireTravel(args && typeof args === 'object' && Object.keys(args).every(k => Object.hasOwn(TRAVEL_TOOL.function.parameters.properties, k)), 'Use only declared travel fields.');
    const { advance_minutes: advance, speed_kmh: speed, route, toward, bearing, distance_km: distance, reverse, rejoin } = args;
    const valid = n => Number.isInteger(n) && n > 0 && n <= minutes.maximum;
    requireTravel(valid(advance) && [route || toward, bearing, reverse].filter(Boolean).length <= 1, 'Choose one movement and a positive integer advance.');
    let leg = ctx.leg;
    let departure = ctx.departure;
    if (leg?.routeId && (bearing || (toward && !route))) {
        departure = { routeId: leg.routeId, position: xy(position), progress: roadProgress(leg), forward: leg.forward, checked: leg.checked };
    }
    requireTravel(rejoin === undefined || (route && ['departure', 'nearest'].includes(rejoin) && !ctx.siteId && !leg?.routeId),
        'Use rejoin with a known route from open country off road.');
    requireTravel(reverse === undefined || typeof reverse === 'boolean', 'Use a boolean for reverse.');
    const posture = args.posture ?? leg?.posture ?? 'normal';
    requireTravel(TRAVEL_POSTURES.includes(posture), 'Invalid travel posture.');
    if (route) {
        leg = planRoadLeg(ctx, args, posture);
    } else if (toward) {
        const end = destination(ctx, toward);
        requireTravel(end && distance === undefined, 'Use one located site name and speed_kmh without distance_km.');
        const direct = relativePosition(position, end);
        requireTravel(direct.distance > 1e-9, 'Already at this site.');
        leg = { start: position, end: xy(end), distance: direct.distance, progress: 0, destination: end.name, direct: true };
    } else if (bearing) {
        requireTravel(typeof bearing === 'string' && Number.isFinite(distance) && distance > 0, 'Specify a compass bearing and positive distance_km.');
        const end = previewPosition({ sites: { here: position } }, { relativeTo: 'here', bearing, distance });
        requireTravel(relativePosition(ctx.circle, end).distance <= ctx.circle.radius + 1e-8, 'Choose a destination inside this territory.');
        leg = { start: position, end, distance, progress: 0, destination: bearing };
    } else {
        requireTravel(leg && distance === undefined, 'Start on a known route or give a bearing and distance_km.');
        leg = structuredClone(leg);
        if (reverse) {
            requireTravel(leg.routeId, 'Give a new bearing off road.');
            leg.forward = !leg.forward;
            leg.progress = 1 - leg.progress;
            delete leg.remaining;
            delete leg.checked;
        }
    }
    const road = routes.find(r => r.id === leg.routeId);
    requireTravel(!leg.routeId || road && road.distance === leg.distance, 'Road changed. Check the map before moving.');
    const path = road && pathFor(road);
    requireTravel(!path || relativePosition(position, path.pointAt(roadProgress(leg))).distance < 1e-8,
        'The mapped road moved. Check your bearings before continuing.');
    if (road || leg.direct) {
        if (road) leg.destination = road.labels[leg.forward ? 1 : 0];
        leg.speed = speed ?? leg.speed;
        requireTravel(Number.isFinite(leg.speed) && leg.speed > 0, 'Specify a positive speed_kmh.');
    }
    const remaining = (road || leg.direct) && (!leg.remaining || speed !== undefined)
        ? Math.max(1, Math.round(60 * leg.distance * (1 - leg.progress) / leg.speed))
        : bearing ? advance : leg.remaining;
    requireTravel(valid(remaining), 'Choose a travel duration within one year.');
    leg.posture = posture;
    // Keep an opportunity for input even when a model asks for the whole long trip.
    let elapsed = Math.min(advance, remaining, !leg.remaining && remaining >= 120 ? Math.ceil(remaining / 2) : remaining);
    const untilCheck = Math.max(1, 180 - ctx.exposure);
    if (events) elapsed = Math.min(elapsed, untilCheck);
    let contact;
    if (road) {
        const party = { id: 'party', entityId: 'party', payload: { carrier: {} }, travelPosture: posture,
            routeId: road.id, fromSiteId: leg.forward ? road.from : road.to, toSiteId: leg.forward ? road.to : road.from,
            departedAtMinutes: now, arrivesAtMinutes: now + remaining, travelMinutes: remaining,
            startProgress: leg.progress, checkedJourneyIds: leg.checked || [] };
        const crossings = normalizeJourneysList(journeys).filter(j => j.routeId === road.id)
            .flatMap(j => findEnRouteCrossings([party, j], [road], now + elapsed).map(c => ({ c, j })))
            .sort((a, b) => a.c.tCross - b.c.tCross);
        for (const { c, j } of crossings) {
            leg.checked = [...(leg.checked || []), j.id].slice(-50);
            if (die(100) > c.chancePct) continue;
            elapsed = Math.max(1, c.atMinutes - now);
            // Arrival handoffs can enumerate concealed cargo. Reveal only the approaching carrier.
            const { name, count } = j.payload.carrier;
            const observable = [count > 1 ? count : '', name || 'Travellers on the road'].filter(Boolean).join(' ');
            const at = c.progressFromStart;
            const direction = relativePosition(path.pointAt(at + (leg.forward ? 0.0001 : -0.0001)), path.pointAt(at)).bearing;
            const approach = c.mode === 'head_on' ? 'Head-on, directly ahead of you. They travel ' + direction + ' from ' + leg.destination
                : Math.abs((j.arrivesAtMinutes - j.departedAtMinutes) / (1 - j.startProgress)) < remaining / (1 - leg.progress)
                    ? 'Behind, catching up to the party' : 'Ahead, the party catches up to them';
            contact = { journeyId: j.id, mode: c.mode, approach, observable, at: now + elapsed };
            break;
        }
    }
    let exposure = ctx.exposure + (events ? elapsed : 0);
    let event;
    if (exposure >= 180 && !contact) {
        exposure -= 180;
        if (die(20) >= 10) {
            const roll = die(20);
            event = roll <= 8 ? 'negative' : roll <= 11 ? 'ambiguous' : 'favorable';
        }
    }
    const fraction = (1 - leg.progress) * elapsed / remaining;
    const movedKm = leg.distance * fraction;
    leg.progress += fraction;
    leg.remaining = remaining - elapsed;
    const point = road ? path.pointAt(roadProgress(leg))
        : interpolatePosition(leg.start, leg.end, leg.progress);
    let next = leg.remaining ? leg : null;
    let location = !next && (road || leg.direct) ? leg.destination : '[OPEN]';
    if (!next && leg.join) {
        const target = routes.find(r => r.id === leg.join.routeId);
        requireTravel(target && target.distance === leg.join.distance && relativePosition(pathFor(target).pointAt(roadProgress(leg.join)), point).distance < 1e-8,
            'Road changed. Check the map before rejoining.');
        const fraction = roadProgress(leg.join);
        location = fraction === 0 ? target.labels[0] : fraction === 1 ? target.labels[1] : '[OPEN]';
        if (location === '[OPEN]') {
            next = { ...leg.join, speed: leg.speed, posture };
            next.remaining = Math.max(1, Math.round(60 * next.distance * (1 - next.progress) / next.speed));
        }
    }
    return { scopeId, territoryId, territory: ctx.territory, position: point, leg: next, exposure, contact,
        ...(departure && !next?.routeId && location === '[OPEN]' && { departure }),
        distanceOnRoad: road && { id: road.id, endKm: roadProgress(leg) * road.distance },
        elapsed, movedKm, event, now: now + elapsed, location };
}

// Only project the movement committed by this reply. The GM summary includes private traffic.
export function attachJourney(repository, run, payload) {
    const ctx = run.promptSnapshot?.travel;
    if (!ctx) return;
    const travel = repository.getComponent('campaign', run.chatId, 'tracker').value.partyTravel;
    if (travel?.runId !== run.id || !(travel.movedKm > 0)) return;
    const road = ctx.routes.find(r => r.id === travel.distanceOnRoad?.id);
    const previous = ctx.routes.find(r => r.id === ctx.leg?.routeId);
    const open = 'Open country · ' + ctx.territory;
    const marker = (route, distance) => route.name + ' · ' + km(distance) + ' km from ' + route.labels[0];
    const start = ctx.siteName || (previous ? marker(previous, roadProgress(ctx.leg) * previous.distance) : open);
    const joined = ctx.routes.find(r => r.id === travel.leg?.routeId);
    const stop = travel.location !== '[OPEN]' ? travel.location
        : road ? marker(road, travel.distanceOnRoad.endKm)
            : joined ? marker(joined, roadProgress(travel.leg) * joined.distance) : open;
    const displacement = relativePosition(ctx.position, travel.position);
    payload.extra.journey = {
        runId: run.id, start, stop, minutes: travel.elapsed, km: travel.movedKm,
        route: road?.name, bearing: displacement.distance > 1e-9 ? displacement.bearing : undefined,
        remainingKm: travel.leg ? travel.leg.distance * (1 - travel.leg.progress) : 0,
        toward: travel.leg?.destination,
        encounter: travel.contact && (stripPrivateMarkers(travel.contact.observable) || 'Travellers'),
        approach: travel.contact && stripPrivateMarkers(travel.contact.approach),
        event: Boolean(travel.event),
    };
}

export function executeTravel(args, { repository, job, run, toolCall, lore, travelDie }) {
    const snapshot = run.promptSnapshot;
    const ctx = snapshot.travel;
    const tracker = repository.getComponent('campaign', run.chatId, 'tracker');
    if (readNarratorToolResults(repository.database, run.id).some(t => t.call.name === 'travel' && t.result?.moved)) {
        return 'Already travelled. Narrate this leg and yield to the player.';
    }
    const time = clock(tracker.value.currentMemo);
    if (time?.now !== ctx.now || tracker.revision !== snapshot.components.tracker.revision
        || repository.getComponent('campaign', run.chatId, 'map').revision !== (snapshot.components.map?.revision || 0)
        || lore.getScopeState(ctx.scopeId).revision !== snapshot.lore.revision) {
        throw new MultihogStateError('Travel inputs changed during narration.', 'REVISION_CONFLICT', 409);
    }
    let travel;
    try {
        travel = advanceTravel(ctx, args, snapshot.components.map?.value.mapEvolutionJourneys, snapshot.travelEvents, travelDie);
    } catch (error) {
        if (error instanceof RangeError || error.code === 'INVALID_GEOGRAPHY') return 'No movement. ' + error.message;
        throw error;
    }
    travel.runId = run.id;
    travel.previousTime = time.raw;
    const label = formatCampaignTime(repository.database, run.chatId, travel.now);
    const displacement = relativePosition(ctx.position, travel.position);
    const report = travel.leg?.routeId && roadReport(ctx.routes.find(r => r.id === travel.leg.routeId), travel.leg);
    const rejoined = report && (args.rejoin || (!args.route && ctx.leg?.join));
    const lastSegment = report?.roadAhead?.length === 1 ? report.roadAhead[0] : null;
    return commitNarratorTool(repository, {
        job, call: toolCall,
        trackerWrite(prior, revision) {
            if (revision !== tracker.revision) throw new MultihogStateError('Travel revision changed.', 'REVISION_CONFLICT', 409);
            const currentMemo = replaceTravelClock(prior.currentMemo, label);
            return { next: { ...prior, currentMemo, partyTravel: travel }, paths: ['currentMemo', 'partyTravel'] };
        },
        renderResult: () => ({ moved: true, elapsedMinutes: travel.elapsed, time: label,
            ...(displacement.distance > 1e-9 && { displacementBearing: displacement.bearing }),
            distanceCoveredKm: +travel.movedKm.toFixed(3),
            remainingKm: travel.leg ? +(travel.leg.distance * (1 - travel.leg.progress)).toFixed(3) : 0,
            location: ctx.territory + ', ' + travel.location, remainingMinutes: travel.leg?.remaining || 0,
            interrupted: travel.elapsed < args.advance_minutes,
            ...report,
            ...(lastSegment && { finalStretch: `All bends are behind you. The road runs straight ${headings[lastSegment.bearing] || lastSegment.bearing} for ${lastSegment.km} km to ${report.headingTo}.` }),
            ...(rejoined && { completedApproach: `Traveled ${km(travel.movedKm)} km ${headings[displacement.bearing] || displacement.bearing} across country to ${report.onRoad}. Stopped at road kilometre ${report.coveredKm} from ${report.from}. No distance along the road this turn.` }),
            encounter: travel.contact?.observable, approach: travel.contact?.approach, randomEvent: travel.event }),
    });
}
