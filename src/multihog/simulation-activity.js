import { routeWaypoints } from '../lorebooks/spatial-world.js';
import { journeyPositionAt } from '../../public/scripts/extensions/multihog/map-enroute-lib.js';

const MAX_ITEMS = 100;
const MAX_BYTES = 64 * 1024;
const label = (value, fallback = '') => typeof value === 'string' && value.trim()
    ? value.trim().slice(0, 240) : fallback;
const position = point => Number.isFinite(point?.x) && Number.isFinite(point?.y) ? { x: point.x, y: point.y } : null;

/** Collect transit at the point where identity and timing are still available. */
export function collectSimulationTransit({ start, end, startLabel, endLabel, world, labels, journeys }) {
    const events = [], legs = [], reasons = [];
    const active = new Map(journeys.filter(row => row.status === 'in_transit').map(row => [row.id, row]));
    const routes = new Map((world?.routes || []).map(route => [route.id, route]));
    const geometry = new Map();
    const site = id => ({ id, label: label(labels.get(id), 'Location unavailable'), point: position(world?.sites?.[id]) });
    const carrier = journey => ({
        journeyId: journey.id,
        entityId: journey.entityId || null,
        name: label(journey.payload?.carrier?.name, 'Unknown traveler'),
    });
    let incomplete = false;
    function push(items, item) {
        if (items.length < MAX_ITEMS) items.push(item);
        else incomplete = true;
    }
    function road(id) {
        if (geometry.has(id)) return geometry.get(id);
        const route = routes.get(id);
        if (!route) return null;
        const from = site(route.from), to = site(route.to);
        if (!from.point || !to.point) return null;
        let bends;
        try {
            bends = route.bends?.length ? routeWaypoints(world, route) : [];
        } catch {
            return null;
        }
        if (bends.length > 32 || bends.some(point => !position(point))) return null;
        const entry = { id, from, to, bends: bends.map(position), name: label(route.name, 'Road'),
            distance: Number.isFinite(route.distance) ? route.distance : null };
        geometry.set(id, entry);
        return entry;
    }
    function leg(journey, until) {
        const from = Math.max(start, journey.departedAtMinutes);
        const to = Math.min(end, until, journey.arrivesAtMinutes);
        if (!Number.isFinite(start) || !(to > from) || journey.connectionKind !== 'route') return;
        const route = routes.get(journey.routeId);
        const beginning = journeyPositionAt(journey, route, from);
        const ending = journeyPositionAt(journey, route, to);
        if (!road(journey.routeId) || beginning === null || ending === null) {
            incomplete = true;
            return;
        }
        push(legs, { ...carrier(journey), routeId: route.id, from, to, beginning, ending });
    }
    return {
        hold(journey, at) {
            leg(journey, at);
            active.delete(journey.id);
            incomplete = true;
        },
        depart(journey) {
            active.set(journey.id, journey);
            push(events, { kind: 'departure', ...carrier(journey), at: journey.departedAtMinutes,
                atLabel: label(journey.departedAtLabel), from: site(journey.fromSiteId), to: site(journey.toSiteId) });
        },
        arrive(journey, arrival) {
            leg(journey, journey.arrivesAtMinutes);
            active.delete(journey.id);
            push(events, { kind: 'arrival', ...carrier(journey), at: journey.arrivesAtMinutes,
                atLabel: label(journey.arrivesAtLabel), from: site(journey.fromSiteId), to: site(journey.toSiteId),
                localCarrierId: arrival.localCarrierId, entryAreaId: arrival.resolvedAreaId,
                cargoCount: journey.payload?.cargo?.length || 0, passengerCount: journey.payload?.passengers?.length || 0 });
        },
        meet(crossing, applied, atLabel) {
            for (const [prior, next] of [[crossing.journeyA, applied.journeyA], [crossing.journeyB, applied.journeyB]]) {
                leg(prior, crossing.atMinutes);
                active.delete(prior.id);
                if (next.status === 'in_transit') active.set(next.id, next);
            }
            road(crossing.routeId);
            const parties = [applied.partyASummary, applied.partyBSummary].map(party => ({
                journeyId: party.journeyId, name: label(party.name, 'Unknown traveler'),
                action: label(party.action), fromCount: party.fromCount, toCount: party.toCount,
            }));
            push(events, { kind: 'encounter', at: crossing.atMinutes, atLabel: label(atLabel),
                routeId: crossing.routeId, fraction: crossing.progressFromStart, name: label(crossing.route.name, 'Road'),
                from: site(crossing.route.from), to: site(crossing.route.to),
                outcome: label(applied.outcome), detail: label(applied.summary), parties });
        },
        explain(siteId, threads, document) {
            for (const thread of threads) {
                if (!thread.subjectId) continue;
                const actor = document.assets.find(asset => asset.id === thread.actor)?.name || thread.actor;
                push(reasons, { siteId, subject: thread.subjectId, operation: label(thread.id),
                    actor: label(actor), cause: label(thread.cause) });
            }
        },
        finish(touchedSites) {
            for (const journey of active.values()) leg(journey, end);
            const sitePoints = [...touchedSites].map(site).filter(row => row.point);
            return { start, end, startLabel, endLabel, events, legs, geometry: [...geometry.values()], incomplete, reasons, sitePoints };
        },
    };
}

/** Keep committed state differences small and independent of the undo payload. */
export function committedSimulationActivity(transit, maps, jobId = null) {
    if (!transit) return null;
    const { events, reasons = [], sitePoints = [], ...rest } = transit;
    const activity = { version: 1, ...rest, events: events.slice() };
    for (const { id, before, after } of maps) {
        const site = { id, label: label(after?.site || before?.site, 'Location unavailable') };
        for (const key of ['areas', 'assets']) {
            const oldRows = new Map((before?.[key] || []).map(row => [row.id, row]));
            const newRows = new Map((after?.[key] || []).map(row => [row.id, row]));
            for (const subject of new Set([...oldRows.keys(), ...newRows.keys()])) {
                const old = oldRows.get(subject), next = newRows.get(subject);
                if (JSON.stringify(old) === JSON.stringify(next)) continue;
                if (!old && key === 'assets' && events.some(event =>
                    event.kind === 'arrival' && event.to.id === id && event.localCarrierId === subject)) continue;
                if (activity.events.length >= MAX_ITEMS) {
                    activity.incomplete = true;
                    break;
                }
                const row = next || old;
                const fields = [];
                for (const field of ['name', 'count', 'state', 'description', 'detail', 'faction', 'location', 'critical_wound', 'geometry']) {
                    if (JSON.stringify(old?.[field]) === JSON.stringify(next?.[field])) continue;
                    const display = (value, document) => field === 'location'
                        ? label(document?.areas?.find(area => area.id === value)?.name
                            || document?.assets?.find(asset => asset.id === value)?.name) || null
                        : field === 'critical_wound' ? Boolean(value)
                            : typeof value === 'number' ? value : label(Array.isArray(value) ? value.join(' · ') : value) || null;
                    fields.push({ field, before: display(old?.[field], before), after: display(next?.[field], after) });
                }
                const explanations = reasons.filter(reason => reason.siteId === id && reason.subject === subject);
                const reason = explanations.length === 1 ? explanations[0] : null;
                activity.events.push({ kind: !old ? 'added' : !next ? 'removed' : 'changed',
                    site, subject, entityId: row.entity_id || null, name: label(row.name, 'Unnamed record'), fields,
                    ...(reason ? { explanation: { operation: reason.operation, actor: reason.actor, cause: reason.cause } } : {}) });
            }
        }
    }
    activity.events.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
    if (jobId) {
        activity.jobId = jobId;
        activity.events = activity.events.map((event, index) => ({ ...event, id: `${jobId}/${index + 1}` }));
    }
    if (Buffer.byteLength(JSON.stringify(activity)) > MAX_BYTES) {
        activity.incomplete = true;
        activity.legs = [];
        activity.geometry = [];
        while (activity.events.length && Buffer.byteLength(JSON.stringify(activity)) > MAX_BYTES) activity.events.pop();
    }
    const affectedSites = new Set(activity.events.map(event => event.site?.id));
    const anchors = sitePoints.filter(site => affectedSites.has(site.id));
    if (anchors.length) {
        activity.sites = anchors;
        if (Buffer.byteLength(JSON.stringify(activity)) > MAX_BYTES) {
            delete activity.sites;
            activity.incomplete = true;
        }
    }
    return activity;
}

/** Project retained historical facts without filling gaps with the live world. */
export function legacySimulationActivity(output, payload = null) {
    if (!output || output.skipped) return null;
    const before = payload?.before, after = payload?.after;
    const documents = new Map((before?.maps || []).map(map => [map.id, map.document]));
    const afterward = new Map((after?.maps || []).map(map => [map.id, map.document]));
    const sites = new Map((output.sites || []).map(site => [site.entryId, site.siteRoot]));
    const site = id => ({ id, label: label(sites.get(id) || afterward.get(id)?.site || documents.get(id)?.site, 'Location unavailable') });
    const journeys = new Map();
    for (const snapshot of [before, after]) {
        const rows = snapshot?.components?.find(component => component.path === 'mapEvolutionJourneys')?.leaf.value || [];
        for (const journey of rows) if (journey.payload?.carrier) journeys.set(journey.id, journey.payload.carrier);
    }
    const events = (output.arrivals || []).slice(0, MAX_ITEMS).map(arrival => ({
        kind: 'arrival', journeyId: arrival.journeyId, at: arrival.arrivesAtMinutes,
        name: label(journeys.get(arrival.journeyId)?.name
            || afterward.get(arrival.toSiteId)?.assets?.find(row => row.id === arrival.localCarrierId)?.name, 'Unknown traveler'),
        from: site(arrival.fromSiteId), to: site(arrival.toSiteId),
    }));
    for (const meeting of output.encounters || []) {
        if (events.length === MAX_ITEMS) break;
        if (meeting.status !== 'met') continue;
        events.push({ kind: 'encounter', at: meeting.atMinutes, atLabel: label(meeting.atLabel),
            name: label(meeting.routeName, 'Road'), detail: label(meeting.summary), outcome: label(meeting.outcome),
            parties: [meeting.partyA, meeting.partyB].map(party => ({
                name: label(party?.name, 'Unknown traveler'), fromCount: party?.fromCount, toCount: party?.toCount,
            })) });
    }
    for (const update of output.sites || []) {
        if (events.length === MAX_ITEMS) break;
        if (update.changed) events.push({ kind: 'site', site: site(update.entryId) });
    }
    return committedSimulationActivity({ events, legs: [], geometry: [], incomplete: true },
        [...documents].map(([id, document]) => ({ id, before: document, after: afterward.get(id) })));
}
