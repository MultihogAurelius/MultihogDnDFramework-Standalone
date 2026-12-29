import { mountWorldChart } from './world-chart.js';

const button = (text, action) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'rt-sim-preset-btn';
    element.textContent = text;
    element.onclick = action;
    return element;
};

export function activeJourneyLabel(journey, labels, minutes) {
    const name = journey.payload?.carrier?.name || 'Unknown traveler';
    const from = labels.get(journey.fromSiteId) || 'Location unavailable';
    const to = labels.get(journey.toSiteId) || 'Location unavailable';
    const duration = journey.arrivesAtMinutes - journey.departedAtMinutes;
    const start = journey.startProgress || 0;
    const fraction = start + (1 - start) * (minutes - journey.departedAtMinutes) / duration;
    const progress = Number.isFinite(minutes) && duration > 0 && fraction >= 0 && fraction <= 1
        ? `${Math.round(fraction * 100)}% along the route` : '';
    return [name, `${from} → ${to}`, progress, journey.arrivesAtLabel && `Expected ${journey.arrivesAtLabel}`].filter(Boolean).join(' · ');
}

export function simulationEventText(event, { brief = false } = {}) {
    if (event.kind === 'arrival' || event.kind === 'departure') {
        return event.kind === 'arrival' ? `${event.name} arrived at ${event.to.label} from ${event.from.label}`
            : `${event.name} left ${event.from.label} for ${event.to.label}`;
    }
    if (event.kind === 'encounter') {
        const parties = event.parties.map(party => {
            const count = Number.isFinite(party.fromCount) && Number.isFinite(party.toCount) && party.fromCount !== party.toCount
                ? ` (${party.fromCount} → ${party.toCount})` : '';
            return party.name + count;
        });
        return [`${parties.join(' and ')} met on ${event.name}`, event.outcome, !brief && event.detail].filter(Boolean).join(' · ');
    }
    if (event.kind === 'site') return `An update was recorded at ${event.site.label}`;
    const headline = `${event.name} ${event.kind} at ${event.site.label}`;
    if (brief) return headline;
    const changes = (event.fields || []).filter(field => field.before !== null || field.after !== null);
    const details = changes.slice(0, 3).map(({ field, before, after }) =>
        `${field.replaceAll('_', ' ')} ${before ?? '—'} → ${after ?? '—'}`).join(' · ');
    const explanation = event.explanation && [event.explanation.actor, event.explanation.cause].filter(Boolean).join(' · ');
    return [headline, details, explanation && `Recorded explanation: ${explanation}`]
        .filter(Boolean).join(' · ');
}

export function replayable(activity) {
    return Number.isFinite(activity?.start) && activity.end > activity.start
        && (activity.legs.length > 0 || activity.events.some(event =>
            event.at >= activity.start && event.at <= activity.end && (event.from?.point || event.to?.point)));
}

export function appendSimulationActivity(root, activity, onReplay, { siteId = '', subject = '' } = {}) {
    if (!activity) return;
    const query = subject.trim().toLocaleLowerCase();
    const events = activity.events.filter(event => (!siteId || [event.site?.id, event.from?.id, event.to?.id].includes(siteId))
        && (!query || [event.name, ...(event.parties || []).map(party => party.name)]
            .some(name => name?.toLocaleLowerCase().includes(query))));
    if (events.length) {
        const list = document.createElement('ul');
        list.className = 'rt-sim-chronicle-list';
        for (const event of events) {
            const item = document.createElement('li');
            item.textContent = [event.atLabel || (event.at == null ? 'During this interval' : ''), simulationEventText(event)].filter(Boolean).join(' · ');
            list.append(item);
        }
        root.append(list);
    } else {
        const message = document.createElement('p');
        message.textContent = activity.incomplete ? 'The retained record does not identify a development.'
            : siteId || query ? 'No matching developments.' : 'No material changes recorded.';
        root.append(message);
    }
    if (activity.incomplete) {
        const coverage = document.createElement('p');
        coverage.textContent = 'Partial history. Some details or movement may be unavailable.';
        root.append(coverage);
    }
    if (replayable(activity)) root.append(button('Play tick', onReplay));
}

/** Rebuild the scene at a world minute so seeking in either direction uses the same evidence. */
export function simulationSceneAt(activity, minute, journeyId = '') {
    const markers = new Map();
    for (const leg of activity.legs) {
        if ((journeyId && leg.journeyId !== journeyId) || minute < leg.from || minute > leg.to) continue;
        const progress = (minute - leg.from) / (leg.to - leg.from);
        markers.set(leg.journeyId, { routeId: leg.routeId, fraction: leg.beginning + progress * (leg.ending - leg.beginning), label: leg.name });
    }
    const nearby = activity.events.filter(event => Number.isFinite(event.at) && event.at <= minute
        && (!journeyId || event.journeyId === journeyId || event.parties?.some(party => party.journeyId === journeyId)));
    for (const event of nearby) {
        if (event.kind === 'arrival') {
            markers.set(event.journeyId, { point: event.to.point, label: event.name });
        } else if (event.kind === 'departure' && !markers.has(event.journeyId) && minute === event.at) {
            markers.set(event.journeyId, { point: event.from.point, label: event.name });
        } else if (event.kind === 'encounter') {
            for (const party of event.parties) {
                if (party.action === 'destroyed') markers.delete(party.journeyId);
            }
            if (minute === event.at) markers.set(event, { routeId: event.routeId, fraction: event.fraction, label: simulationEventText(event) });
        }
    }
    return { markers: [...markers.values()], caption: nearby.length ? simulationEventText(nearby.at(-1)) : '' };
}

// Keep the full atlas for context. Recorded positions and bends win for the tick.
export function replayGeography(next, world = { sites: [], routes: [] }) {
    const sites = new Map(world.sites.map(site => [site.id, site]));
    function addSite(site) {
        if (!site?.point) return;
        sites.set(site.id, { state: 'recorded', territories: [], ...sites.get(site.id),
            id: site.id, label: site.label, ...site.point });
    }
    const routes = new Map(world.routes.map(route => [route.id, route]));
    for (const route of next.geometry) {
        addSite(route.from);
        addSite(route.to);
        routes.set(route.id, { id: route.id, from: route.from.id, to: route.to.id, name: route.name, distance: route.distance, waypoints: route.bends });
    }
    for (const event of next.events) {
        addSite(event.from);
        addSite(event.to);
    }
    return { sites: [...sites.values()], routes: [...routes.values()], territories: world.territories };
}

export function createSimulationReplay(root, getChart, onReturn) {
    let frame = null, activity, chart, cursor, selection, startFrame, startCursor;
    let eventTimes = [], holdUntil = null;
    let following = false, queue = [], seen = new Set(), latest;
    const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const controls = document.createElement('div');
    controls.className = 'rt-sim-replay-controls';
    const clock = document.createElement('p');
    const caption = document.createElement('p');
    const backlog = document.createElement('output');
    const stage = document.createElement('div');
    stage.className = 'mh-world';
    stage.hidden = true;
    const range = document.createElement('input');
    range.type = 'range';
    range.setAttribute('aria-label', 'Replay time');
    const traveler = document.createElement('select');
    traveler.setAttribute('aria-label', 'Follow traveler');
    const speed = document.createElement('select');
    speed.setAttribute('aria-label', 'Replay speed');
    speed.append(...[0.5, 1, 2, 4].map(rate => new Option(`${rate}×`, rate)));
    speed.value = '1';
    const toggle = button('Play', () => frame === null ? start() : pause());
    const jump = button('Jump to latest', () => {
        queue = [];
        if (latest) play(latest);
        updateBacklog();
    });
    const skip = direction => {
        pause();
        const times = activity.events.map(event => event.at).filter(Number.isFinite);
        const next = direction > 0 ? times.find(time => time > cursor && time <= activity.end)
            : times.findLast(time => time < cursor && time >= activity.start);
        if (direction > 0 && cursor === activity.end && queue.length) play(queue.shift());
        else seek(next ?? (direction > 0 ? activity.end : activity.start));
        updateBacklog();
    };
    controls.append(toggle, button('Previous event', () => skip(-1)), button('Next event', () => skip(1)),
        speed, traveler, jump, backlog, button('Return to live', () => { clear(); onReturn?.(); }));
    root.append(controls, range, clock, caption, stage);
    root.hidden = true;

    function seek(minute) {
        cursor = minute;
        range.value = String(Math.floor(minute));
        const elapsed = Math.floor(minute - activity.start);
        clock.textContent = `Replay · ${activity.startLabel} → ${activity.endLabel} · +${elapsed} min`;
        const scene = simulationSceneAt(activity, minute, selection);
        caption.textContent = scene.caption;
        chart.setActivity(scene.markers);
    }
    function pause() {
        if (frame !== null) globalThis.cancelAnimationFrame(frame);
        frame = null;
        toggle.textContent = 'Play';
    }
    function start() {
        if (reduced() || !globalThis.requestAnimationFrame) {
            skip(1);
            return;
        }
        startCursor = cursor >= activity.end ? activity.start : cursor;
        startFrame = null;
        holdUntil = null;
        seek(startCursor);
        toggle.textContent = 'Pause';
        frame = globalThis.requestAnimationFrame(animate);
    }
    function animate(now) {
        if (holdUntil !== null && now < holdUntil) {
            frame = globalThis.requestAnimationFrame(animate);
            return;
        }
        holdUntil = null;
        startFrame ??= now;
        const minute = startCursor + (now - startFrame) / 12000 * (activity.end - activity.start) * Number(speed.value);
        const eventTime = eventTimes.find(time => time > cursor && time <= minute);
        if (eventTime !== undefined) {
            seek(eventTime);
            holdUntil = now + 380;
            startFrame = holdUntil;
            startCursor = eventTime;
            frame = globalThis.requestAnimationFrame(animate);
            return;
        }
        seek(Math.min(activity.end, minute));
        if (minute < activity.end) frame = globalThis.requestAnimationFrame(animate);
        else {
            pause();
            if (queue.length) play(queue.shift());
            updateBacklog();
        }
    }
    function reset(continuing = false) {
        pause();
        activity = null;
        if (chart) {
            if (!stage.hidden) chart.dispose();
            else if (!continuing) chart.setReplay(null);
            stage.hidden = true;
        }
        chart = null;
        root.hidden = true;
    }
    function clear() {
        reset();
        following = false;
        selection = '';
        queue = [];
        seen.clear();
        latest = null;
    }
    function updateBacklog() {
        jump.hidden = !following;
        backlog.textContent = following ? `${queue.length} queued` : '';
    }
    range.oninput = () => { pause(); seek(Number(range.value)); };
    speed.onchange = () => { if (frame !== null) { pause(); start(); } };
    traveler.onchange = () => { selection = traveler.value; seek(cursor); };
    function play(next) {
        if (!replayable(next)) return;
        reset(true);
        activity = next;
        eventTimes = next.events.map(event => event.at).filter(at => Number.isFinite(at) && at >= next.start && at <= next.end);
        const people = new Map(next.legs.map(leg => [leg.journeyId, leg.name]));
        for (const event of next.events) {
            if (event.journeyId) people.set(event.journeyId, event.name);
        }
        traveler.replaceChildren(new Option('All travelers', ''), ...[...people].map(([id, name]) => new Option(name, id)));
        if (!people.has(selection)) selection = '';
        traveler.value = selection;
        const atlas = getChart();
        const focusSite = site => {
            const event = next.events.find(item => (item.from?.id === site.id || item.to?.id === site.id)
                    && item.at >= next.start && item.at <= next.end);
            if (event) { pause(); seek(event.at); }
        };
        if (atlas) {
            chart = atlas;
            chart.setReplay(replayGeography(next, atlas.data), focusSite);
        } else {
            // Historical evidence can outlive the world chart.
            stage.hidden = false;
            chart = mountWorldChart(stage, replayGeography(next), focusSite, { activity: true });
        }
        range.min = String(next.start);
        range.max = String(next.end);
        root.hidden = false;
        seek(next.start);
        if (!reduced() && globalThis.requestAnimationFrame) start();
    }
    return {
        clear,
        play(next) {
            clear();
            play(next);
            updateBacklog();
            root.scrollIntoView?.({ block: 'start' });
        },
        follow(timeline) {
            clear();
            following = true;
            seen = new Set(timeline.map(tick => tick.id));
            latest = timeline.find(tick => replayable(tick.activity))?.activity;
            if (latest) play(latest);
            updateBacklog();
            root.scrollIntoView?.({ block: 'start' });
        },
        update(timeline) {
            if (!following) return;
            latest = timeline.find(tick => replayable(tick.activity))?.activity || latest;
            for (const tick of timeline.slice().reverse()) {
                if (!seen.has(tick.id) && replayable(tick.activity)) queue.push(tick.activity);
            }
            if (queue.length > 50) queue = queue.slice(-50);
            seen = new Set(timeline.map(tick => tick.id));
            if (frame === null && cursor === activity?.end && queue.length && !reduced()) play(queue.shift());
            updateBacklog();
        },
    };
}
