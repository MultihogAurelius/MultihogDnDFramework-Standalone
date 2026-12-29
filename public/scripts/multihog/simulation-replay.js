import { isRoutineSuppressible, placeKey, placeOf } from './chronicle-reader.js';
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

export function simulationEventText(event, full = false) {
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
        return [`${parties.join(' and ')} met on ${event.name}`, event.outcome, event.detail].filter(Boolean).join(' · ');
    }
    if (event.kind === 'site') return `An update was recorded at ${event.site.label}`;
    const headline = `${event.name} ${event.kind === 'removed' ? 'no longer listed' : event.kind} at ${event.site.label}`;
    const changes = (event.fields || []).filter(field => field.before !== null || field.after !== null);
    const details = (full ? changes : changes.slice(0, 3)).map(({ field, before, after }) =>
        `${field.replaceAll('_', ' ')} ${before ?? '—'} → ${after ?? '—'}`).join(' · ');
    const explanation = event.explanation && [event.explanation.actor, event.explanation.cause].filter(Boolean).join(' · ');
    return [headline, details, explanation && `Recorded explanation: ${explanation}`]
        .filter(Boolean).join(' · ');
}

function normalizeInterpretation(interpretation) {
    if (Array.isArray(interpretation)) return { beats: interpretation, routineEventIds: [] };
    if (interpretation && typeof interpretation === 'object') {
        return {
            beats: Array.isArray(interpretation.beats) ? interpretation.beats : [],
            routineEventIds: Array.isArray(interpretation.routineEventIds) ? interpretation.routineEventIds : [],
        };
    }
    return { beats: [], routineEventIds: [] };
}

function suppressedRoutineEvents(activity, interpretation) {
    const { beats, routineEventIds } = normalizeInterpretation(interpretation);
    const suppressed = new Set();
    if (!routineEventIds.length || !Array.isArray(activity?.events)) return suppressed;
    const byId = new Map(activity.events.filter(event => event?.id && isReplayEvent(event)).map(event => [event.id, event]));
    const used = new Set();
    for (const beat of beats) {
        const events = Array.isArray(beat?.eventIds) ? beat.eventIds.map(id => byId.get(id)) : [];
        if (!events.length || events.some(event => !event || used.has(event))) continue;
        events.forEach(event => used.add(event));
    }
    for (const id of routineEventIds) {
        if (typeof id !== 'string' || !id) continue;
        const event = byId.get(id);
        if (!event || used.has(event) || !isRoutineSuppressible(event)) continue;
        suppressed.add(event);
    }
    return suppressed;
}

export function replayable(activity, interpretation = null) {
    if (!activity) return false;
    if (hasReplayClock(activity) && Array.isArray(activity.legs) && activity.legs.length) return true;
    const suppressed = suppressedRoutineEvents(activity, interpretation);
    return Array.isArray(activity.events) && activity.events.some(event => isReplayEvent(event) && !suppressed.has(event));
}

const hasReplayClock = activity => Number.isFinite(activity.start) && Number.isFinite(activity.end) && activity.end > activity.start;
const isReplayEvent = event => ['arrival', 'departure', 'encounter', 'site', 'added', 'removed', 'changed'].includes(event.kind);
const matchesJourney = (event, id) => !id || event.journeyId === id || event.parties?.some(party => party.journeyId === id);

function excerpt(value) {
    const text = String(value).replace(/\s+/g, ' ').trim();
    return text.length > 120 ? text.slice(0, 120).replace(/\s+\S*$/, '') + '…' : text;
}

function chronicleHeadline(event) {
    if (event.kind === 'encounter') {
        return [`${event.parties.map(party => party.name).join(' and ')} met`, event.outcome].filter(Boolean).join(' · ');
    }
    if (event.kind === 'arrival' || event.kind === 'departure') return simulationEventText(event);
    if (event.kind === 'site') return 'A site update was recorded';
    const fields = event.fields || [];
    const development = ['detail', 'description', 'state', 'location', 'name']
        .map(key => fields.find(field => field.field === key && field.after != null))
        .find(Boolean);
    const count = fields.find(field => field.field === 'count')?.after;
    const headline = [`${event.name} ${event.kind === 'removed' ? 'no longer listed' : event.kind}`];
    if (development) headline.push(excerpt(development.after));
    if (Number.isFinite(count)) headline.push(`Count now ${count}`);
    if (event.explanation?.cause) headline.push(`Recorded reason · ${excerpt(event.explanation.cause)}`);
    return headline.join(' · ');
}

function chronicleEvidence(event) {
    const time = event.atLabel || (Number.isFinite(event.at) ? `World minute ${event.at}` : 'During this interval');
    const lines = [time];
    if (event.kind === 'encounter') {
        if (event.detail) lines.push(event.detail);
        for (const party of event.parties) {
            if (Number.isFinite(party.fromCount) && Number.isFinite(party.toCount)) {
                lines.push(`${party.name} · Count ${party.fromCount} → ${party.toCount}`);
            }
        }
    }
    for (const { field, before, after } of event.fields || []) {
        if (field === 'count' && (before != null || after != null)) {
            lines.push(`Count ${before ?? '—'} → ${after ?? '—'}`);
        } else if (before != null || after != null) {
            lines.push(`${field.replaceAll('_', ' ')} · ${before ?? '—'} → ${after ?? '—'}`);
        }
    }
    if (event.explanation) {
        const explanation = [event.explanation.actor, event.explanation.cause].filter(Boolean).join(' · ');
        if (explanation) lines.push(`Recorded explanation · ${explanation}`);
    }
    return lines;
}

export function openChronicleDetails(root) {
    return new Set([...root.querySelectorAll('details[open][data-chronicle-key]')].map(detail => detail.dataset.chronicleKey));
}

export function appendSimulationActivity(root, activity, onReplay, {
    siteId = '', subject = '', tickId = '', expanded = new Set(), reader, previous, chronicleTarget = null, onAccountChange,
} = {}) {
    const query = subject.trim().toLocaleLowerCase();
    const groups = new Map();
    for (const [index, event] of activity.events.entries()) {
        if (siteId && ![event.site?.id, event.from?.id, event.to?.id].includes(siteId)) continue;
        if (query && ![event.name, ...(event.parties || []).map(party => party.name)]
            .some(name => name?.toLocaleLowerCase().includes(query))) continue;
        const site = event.site || (event.kind === 'departure' ? event.from : event.kind === 'arrival' ? event.to : null);
        const key = placeKey(event);
        if (!groups.has(key)) groups.set(key, { label: site?.label || event.name, events: [] });
        groups.get(key).events.push({ event, index });
    }
    const getInterpretation = () => reader?.interpretation?.(tickId, activity) ?? reader?.cues?.(tickId, activity) ?? null;
    const canReplay = replayable(activity, getInterpretation());
    const canWrite = reader && !query && groups.size > 0;
    const paragraphs = [], disclosures = [];
    const tools = document.createElement('div');
    tools.className = 'rt-world-library-toolbar';
    let playBtn = canReplay ? button('Play tick', onReplay) : null;
    if (playBtn) tools.append(playBtn);
    if (canReplay || canWrite) root.append(tools);
    for (const [key, group] of groups) {
        const section = document.createElement('section');
        section.className = 'rt-sim-chronicle-group';
        const heading = document.createElement('h6');
        heading.textContent = group.label;
        const records = [];
        disclosures.push(records);
        const list = document.createElement('ul');
        list.className = 'rt-sim-chronicle-list';
        for (const { event, index } of group.events) {
            const item = document.createElement('li');
            const details = document.createElement('details');
            details.dataset.chronicleKey = event.id || `${tickId}/event/${index}`;
            details.open = expanded.has(details.dataset.chronicleKey);
            const headline = document.createElement('summary');
            headline.textContent = chronicleHeadline(event);
            const evidence = document.createElement('ul');
            evidence.className = 'rt-sim-chronicle-evidence';
            for (const line of chronicleEvidence(event)) {
                const fact = document.createElement('li');
                fact.textContent = line;
                evidence.append(fact);
            }
            details.append(headline, evidence);
            records.push({ el: details, ref: index + 1, eventId: event.id || `${tickId}/${index + 1}` });
            item.append(details);
            list.append(item);
        }
        section.append(heading);
        if (query) {
            section.append(list);
        } else {
            const paragraph = document.createElement('p');
            paragraph.className = 'rt-chronicle-prose';
            const excerpts = group.events.map(({ event }) => event.explanation?.cause ||
                (['arrival', 'departure'].includes(event.kind) ? simulationEventText(event) : event.detail ||
                    event.fields?.find(field => field.field === 'detail')?.after ||
                    event.fields?.find(field => field.field === 'description')?.after)).filter(Boolean);
            paragraph.textContent = [...new Set(excerpts)].slice(0, 2)
                .map(line => /[.!?…]$/.test(line) ? line : line + '.').join(' ') || 'Only a change record is available here.';
            paragraphs.push(paragraph);
            const raw = document.createElement('details');
            raw.dataset.chronicleKey = JSON.stringify([tickId, key, 'records']);
            raw.open = expanded.has(raw.dataset.chronicleKey);
            const summary = document.createElement('summary');
            summary.textContent = `Recorded events (${records.length})`;
            raw.append(summary, list);
            section.append(paragraph, raw);
        }
        root.append(section);
    }
    if (canWrite) {
        reader.story(tools, groups, tickId, previous, paragraphs, disclosures, activity, {
            siteId,
            chronicleTarget,
            onUpdated() {
                const nextCanReplay = replayable(activity, getInterpretation());
                if (!nextCanReplay && playBtn) {
                    if (typeof playBtn.remove === 'function') {
                        playBtn.remove();
                        playBtn = null;
                    } else {
                        playBtn.hidden = true;
                        playBtn.disabled = true;
                    }
                } else if (nextCanReplay && !playBtn) {
                    playBtn = button('Play tick', onReplay);
                    if (typeof tools.prepend === 'function') tools.prepend(playBtn);
                    else tools.append(playBtn);
                } else if (nextCanReplay && playBtn) {
                    playBtn.hidden = false;
                    playBtn.disabled = false;
                }
                onAccountChange?.();
            },
        });
    }
    if (!groups.size) {
        const message = document.createElement('p');
        message.textContent = siteId || query ? 'No matching developments in the retained record.'
            : activity.legs.length ? 'Travel in progress.' : activity.incomplete ? 'The retained record does not identify a development.'
                : 'No material changes recorded.';
        root.append(message);
    }
    if (activity.incomplete) {
        const coverage = document.createElement('p');
        coverage.textContent = 'Partial history. Some details or movement may be unavailable.';
        root.append(coverage);
    }
}

/** Rebuild the scene at a world minute so seeking in either direction uses the same evidence. */
export function simulationSceneAt(activity, minute, journeyId = '') {
    const markers = new Map();
    for (const leg of activity.legs) {
        if ((journeyId && leg.journeyId !== journeyId) || minute < leg.from || minute > leg.to) continue;
        const progress = (minute - leg.from) / (leg.to - leg.from);
        markers.set(leg.journeyId, { routeId: leg.routeId, fraction: leg.beginning + progress * (leg.ending - leg.beginning), label: leg.name });
    }
    const nearby = activity.events.filter(event => Number.isFinite(event.at) && event.at <= minute && matchesJourney(event, journeyId));
    for (const event of nearby) {
        if (event.kind === 'arrival') {
            markers.set(event.journeyId, { point: event.to.point, label: event.name });
        } else if (event.kind === 'departure' && !markers.has(event.journeyId) && minute === event.at) {
            markers.set(event.journeyId, { point: event.from.point, label: event.name });
        } else if (event.kind === 'encounter') {
            for (const party of event.parties) {
                if (party.action === 'destroyed') markers.delete(party.journeyId);
            }
        }
    }
    return { markers: [...markers.values()], caption: nearby.length ? simulationEventText(nearby.at(-1)) : '' };
}

/** Position untimed developments for presentation without assigning them world minutes. */
export function simulationSchedule(activity, interpretation = [], world) {
    const { beats, routineEventIds } = normalizeInterpretation(interpretation);
    const clock = hasReplayClock(activity);
    const anchors = new Map((activity.sites || []).map(site => [site.id, site.point]));
    const currentSites = new Map((world?.sites || []).map(site => [site.id, site]));
    const routes = new Set(activity.geometry.map(route => route.id));
    const byId = new Map(activity.events.filter(event => event.id && isReplayEvent(event)).map(event => [event.id, event]));
    const used = new Set(), cues = [];
    for (const [order, beat] of beats.entries()) {
        const events = Array.isArray(beat?.eventIds) ? beat.eventIds.map(id => byId.get(id)) : [];
        if (!events.length || events.some(event => !event || used.has(event))) continue;
        events.forEach(event => used.add(event));
        cues.push({ ...beat, events, order, interpreted: true });
    }
    const suppressed = suppressedRoutineEvents(activity, { beats, routineEventIds });
    const activeReplayEvents = activity.events.filter(event => isReplayEvent(event) && !suppressed.has(event));
    const exactTimes = activeReplayEvents.filter(event => Number.isFinite(event.at)).map(event => event.at);
    const start = clock ? Math.min(activity.start, ...exactTimes) : 0;
    const end = clock ? Math.max(activity.end, ...exactTimes) : 0;
    const uncovered = new Map();
    for (const event of activeReplayEvents) {
        if (used.has(event)) continue;
        const key = !Number.isFinite(event.at) && event.site?.id ? placeKey(event) : event;
        if (!uncovered.has(key)) uncovered.set(key, []);
        uncovered.get(key).push(event);
    }
    const factualGroups = [...uncovered.values()].flatMap(events =>
        events.length <= 3 ? events.map(event => [event]) : [[events[0]], [events[1]], events.slice(2)]);
    for (const events of factualGroups) {
        const [event] = events;
        const title = events.length === 1 ? chronicleHeadline(event) : `${events.length} developments at ${event.site.label}`;
        const caption = events.length > 1 ? events.slice(0, 3).map(chronicleHeadline).join(' · ')
            : event.kind === 'site' ? 'Details are unavailable.' : simulationEventText(event);
        const icon = event.kind === 'encounter' && event.outcome === 'clash' ? 'crossed-swords' : 'neutral';
        cues.push({ events, title, caption, icon });
    }
    const indexes = new Map(activity.events.map((event, index) => [event, index]));
    cues.sort((a, b) => indexes.get(a.events[0]) - indexes.get(b.events[0]));
    const untimed = cues.filter(cue => !Number.isFinite(cue.events[0].at));
    const placeSlots = new Map();
    for (const [index, cue] of untimed.entries()) {
        if (!cue.interpreted) continue;
        const key = placeKey(cue.events[0]);
        if (!placeSlots.has(key)) placeSlots.set(key, []);
        placeSlots.get(key).push(index);
    }
    for (const slots of placeSlots.values()) {
        const ordered = slots.map(index => untimed[index]).sort((a, b) => a.order - b.order);
        slots.forEach((index, i) => { untimed[index] = ordered[i]; });
    }
    const stops = new Map();
    const timed = new Map();
    function place(cue, position) {
        const [event] = cue.events;
        const site = placeOf(event);
        const current = currentSites.get(site?.id);
        const recorded = site?.point || anchors.get(site?.id);
        const point = recorded || (Number.isFinite(current?.x) && Number.isFinite(current?.y) ? { x: current.x, y: current.y } : null);
        const onRoad = event.kind === 'encounter' && routes.has(event.routeId) && Number.isFinite(event.fraction);
        cue.position = position;
        cue.location = site?.label || (event.kind === 'encounter' ? event.name : '');
        cue.reference = onRoad || recorded ? '' : point ? 'Current-map reference' : 'Map position unavailable';
        cue.marker = { point, routeId: onRoad ? event.routeId : null, fraction: event.fraction,
            label: cue.title, cue: true, icon: cue.icon, effect: cue.effect, prominence: cue.prominence };
        if (!stops.has(position)) stops.set(position, []);
        stops.get(position).push(cue);
    }
    for (const cue of cues) {
        const at = cue.events[0].at;
        if (!Number.isFinite(at)) continue;
        if (clock) place(cue, at);
        else {
            if (!timed.has(at)) timed.set(at, []);
            timed.get(at).push(cue);
        }
    }
    if (clock) {
        for (const [index, cue] of untimed.entries()) {
            let position = start + (end - start) * (index + 1) / (untimed.length + 1);
            const upper = start + (end - start) * (index + 2) / (untimed.length + 1);
            while (stops.has(position)) {
                const next = position + (upper - position) / 2;
                if (next === position || next === upper) break;
                position = next;
            }
            place(cue, position);
        }
    } else {
        let position = 0;
        for (const [, group] of [...timed].sort(([a], [b]) => a - b)) {
            for (const cue of group) place(cue, position);
            position++;
        }
        for (const cue of untimed) place(cue, position++);
    }
    return { start, end: clock ? end : Math.max(0, stops.size - 1), clock, stops: [...stops].sort(([a], [b]) => a - b) };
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
    for (const site of next.sites || []) addSite(site);
    return { sites: [...sites.values()], routes: [...routes.values()], territories: world.territories };
}

export function createSimulationReplay(root, getChart, onReturn, getInterpretation) {
    let frame = null, activity, chart, cursor, selection, startFrame, startCursor;
    let activeTick, schedule, visibleStops = [], shownStop, holdUntil = null;
    let following = false, waitingForTick = false, queue = [], seen = new Set(), latest, latestTimeline = [];
    const interpretationOf = tick => (tick?.activity ? getInterpretation?.(tick.id, tick.activity) : null);
    const isTickEligible = tick => Boolean(tick?.activity && replayable(tick.activity, interpretationOf(tick)));
    const latestEligible = () => latestTimeline.find(isTickEligible) || null;
    const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const controls = document.createElement('div');
    controls.className = 'rt-sim-replay-controls';
    const clock = document.createElement('p');
    const caption = document.createElement('section');
    caption.className = 'rt-sim-replay-caption';
    caption.setAttribute('aria-label', 'Replay captions');
    const timeline = document.createElement('div');
    timeline.className = 'rt-sim-replay-stops';
    timeline.setAttribute('aria-label', 'Replay events');
    const preview = document.createElement('output');
    preview.className = 'rt-sim-replay-preview';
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
    const toggle = button('Play', () => {
        if (frame !== null) pause();
        else if (schedule.clock && !reduced() && cursor === schedule.end) {
            if (!play(activeTick)) {
                if (following) playNextFromQueue();
                else { clear(); onReturn?.(); }
            }
        } else start();
    });
    const jump = button('Jump to latest', () => {
        queue = [];
        latest = latestEligible();
        if (latest) play(latest);
        else waitingForTick = following;
        updateBacklog();
    });
    const skip = direction => {
        pause();
        const next = direction > 0 ? visibleStops.find(([position]) => position > cursor)
            : visibleStops.findLast(([position]) => position < cursor);
        if (direction > 0 && cursor === schedule.end && queue.length) playNextFromQueue();
        else seek(next?.[0] ?? (direction > 0 ? schedule.end : schedule.start));
        updateBacklog();
    };
    controls.append(toggle, button('Previous event', () => skip(-1)), button('Next event', () => skip(1)),
        speed, traveler, jump, backlog, button('Return to live', () => { clear(); onReturn?.(); }));
    root.append(controls, range, timeline, preview, clock, stage);
    root.hidden = true;

    function renderCaption(stop) {
        caption.replaceChildren();
        if (!stop) return;
        const [, cues] = stop;
        if (cues.length > 1) {
            const count = document.createElement('p');
            count.textContent = `${cues.length} developments`;
            caption.append(count);
        }
        for (const cue of cues) {
            const event = cue.events[0];
            const article = document.createElement('article');
            const title = document.createElement('strong');
            title.textContent = cue.title;
            const body = document.createElement('p');
            body.textContent = cue.caption;
            const context = document.createElement('small');
            context.textContent = [cue.location, event.atLabel || (Number.isFinite(event.at)
                ? `World minute ${event.at}` : 'During this interval'), cue.reference, cue.interpreted && 'AI interpretation'].filter(Boolean).join(' · ');
            const details = document.createElement('details');
            const summary = document.createElement('summary');
            summary.textContent = 'Recorded events';
            summary.onclick = pause;
            details.append(summary);
            for (const item of cue.events) {
                const evidence = document.createElement('p');
                evidence.textContent = simulationEventText(item, true);
                details.append(evidence);
            }
            article.append(title, context);
            if (cue.caption !== cue.title) article.append(body);
            article.append(details);
            caption.append(article);
        }
    }

    function seek(position, showEvidence = false) {
        cursor = position;
        range.value = String(position);
        const elapsed = Math.floor(position - schedule.start);
        const from = (schedule.start === activity.start && activity.startLabel) || `Minute ${schedule.start}`;
        const to = (schedule.end === activity.end && activity.endLabel) || `Minute ${schedule.end}`;
        clock.textContent = schedule.clock
            ? `Replay · ${from} → ${to} · +${elapsed} min`
            : `Replay · Event ${position + 1} of ${schedule.end + 1}`;
        if (activity.incomplete) clock.textContent += ' · Partial history';
        range.setAttribute('aria-valuetext', clock.textContent);
        const stop = visibleStops.findLast(([at]) => at <= position
            && position - at <= (schedule.clock ? (schedule.end - schedule.start) / 8 : 0));
        if (stop !== shownStop) {
            shownStop = stop;
            renderCaption(stop);
            for (const marker of timeline.children) {
                marker.setAttribute('aria-current', String(marker.value === String(stop?.[0])));
            }
        }
        if (showEvidence) {
            for (const details of caption.querySelectorAll('details')) details.open = true;
        }
        const scene = schedule.clock ? simulationSceneAt(activity, position, selection).markers : [];
        chart.setActivity([...scene, ...(stop?.[1] || []).map(cue => reduced() ? { ...cue.marker, effect: 'badge' } : cue.marker)]);
    }

    function updateStops() {
        preview.textContent = '';
        visibleStops = schedule.stops.map(([position, cues]) =>
            [position, cues.filter(cue => cue.events.some(event => matchesJourney(event, selection)))]).filter(([, cues]) => cues.length);
        timeline.replaceChildren(...visibleStops.map(([position, cues], index) => {
            const approximate = cues.every(cue => !Number.isFinite(cue.events[0].at));
            const marker = button(`${approximate ? '◇' : '◆'} ${index + 1}`, () => { pause(); seek(position, true); });
            marker.value = String(position);
            marker.title = cues.map(cue => cue.title).join(' · ');
            marker.setAttribute('aria-label', [approximate && 'During this interval', marker.title].filter(Boolean).join(' · '));
            marker.setAttribute('data-approximate', String(approximate));
            marker.onfocus = marker.onmouseenter = () => { preview.textContent = marker.title; };
            marker.onblur = marker.onmouseleave = () => { preview.textContent = ''; };
            return marker;
        }));
    }
    function pause() {
        if (frame !== null) globalThis.cancelAnimationFrame(frame);
        frame = null;
        waitingForTick = false;
        toggle.textContent = 'Play';
    }
    function start() {
        if (!schedule.clock || reduced() || !globalThis.requestAnimationFrame) {
            skip(1);
            return;
        }
        startCursor = cursor >= schedule.end ? schedule.start : cursor;
        startFrame = null;
        seek(startCursor);
        holdUntil = shownStop?.[0] === startCursor ? performance.now() + 1400 : null;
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
        const minute = startCursor + (now - startFrame) / 12000 * (schedule.end - schedule.start) * Number(speed.value);
        const eventTime = visibleStops.find(([time]) => time > cursor && time <= minute)?.[0];
        if (eventTime !== undefined) {
            seek(eventTime);
            holdUntil = now + 1400;
            startFrame = holdUntil;
            startCursor = eventTime;
            frame = globalThis.requestAnimationFrame(animate);
            return;
        }
        seek(Math.min(schedule.end, minute));
        if (minute < schedule.end) frame = globalThis.requestAnimationFrame(animate);
        else {
            pause();
            if (!playNextFromQueue()) waitingForTick = following;
            updateBacklog();
        }
    }
    function playNextFromQueue() {
        while (queue.length) {
            const candidate = queue.shift();
            if (play(candidate)) {
                waitingForTick = false;
                updateBacklog();
                return true;
            }
        }
        waitingForTick = following;
        updateBacklog();
        return false;
    }
    function reset(continuing = false) {
        pause();
        activity = null;
        activeTick = null;
        schedule = shownStop = null;
        visibleStops = [];
        renderCaption(null);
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
        latestTimeline = [];
    }
    function updateBacklog() {
        jump.hidden = !following;
        backlog.textContent = following ? `${queue.length} queued` : '';
    }
    range.oninput = () => { pause(); seek(Number(range.value)); };
    speed.onchange = () => { if (frame !== null) { pause(); start(); } };
    traveler.onchange = () => { selection = traveler.value; updateStops(); seek(cursor); };
    function play(tick) {
        const next = tick?.activity;
        const interpretation = interpretationOf(tick);
        if (!replayable(next, interpretation)) return false;
        reset(true);
        activity = next;
        activeTick = tick;
        const people = new Map(next.legs.map(leg => [leg.journeyId, leg.name]));
        for (const event of next.events) {
            if (event.journeyId) people.set(event.journeyId, event.name);
            for (const party of event.parties || []) if (party.journeyId) people.set(party.journeyId, party.name);
        }
        traveler.replaceChildren(new Option('All travelers', ''), ...[...people].map(([id, name]) => new Option(name, id)));
        if (!people.has(selection)) selection = '';
        traveler.value = selection;
        traveler.hidden = !people.size;
        const atlas = getChart();
        schedule = simulationSchedule(next, interpretation, atlas?.data);
        caption.hidden = !schedule.stops.length;
        updateStops();
        const focusSite = site => {
            const matches = visibleStops.filter(([, cues]) => cues.some(cue => cue.events.some(event => placeOf(event)?.id === site.id)));
            const stop = matches.find(([position]) => position > cursor) || matches[0];
            if (stop) { pause(); seek(stop[0]); }
        };
        if (atlas) {
            chart = atlas;
            chart.setReplay(replayGeography(next, atlas.data), focusSite, caption);
        } else {
            // Historical evidence can outlive the world chart.
            stage.hidden = false;
            chart = mountWorldChart(stage, replayGeography(next), focusSite, { activity: true });
            chart.setReplayCaption(caption);
        }
        range.min = String(schedule.start);
        range.max = String(schedule.end);
        range.step = schedule.clock ? 'any' : '1';
        range.disabled = schedule.start === schedule.end;
        root.hidden = false;
        seek(schedule.start);
        if (schedule.clock && !reduced() && globalThis.requestAnimationFrame) start();
        return true;
    }
    return {
        clear,
        recheckQueue() {
            if (!following) return;
            queue = queue.filter(isTickEligible);
            latest = latestEligible();
            updateBacklog();
        },
        play(next) {
            clear();
            play(next);
            updateBacklog();
            root.scrollIntoView?.({ block: 'start' });
        },
        follow(timeline) {
            clear();
            following = true;
            latestTimeline = timeline;
            const eligible = timeline.filter(isTickEligible);
            seen = new Set(timeline.filter(tick => tick?.activity).map(tick => tick.id));
            latest = eligible[0] || null;
            if (latest) play(latest);
            else waitingForTick = true;
            updateBacklog();
            root.scrollIntoView?.({ block: 'start' });
        },
        update(timeline) {
            if (!following) return;
            latestTimeline = timeline;
            const byId = new Map(timeline.map(tick => [tick.id, tick]));
            queue = queue.map(tick => byId.get(tick.id) || tick).filter(isTickEligible);
            const eligible = timeline.filter(isTickEligible);
            latest = eligible[0] || null;
            for (const tick of eligible.slice().reverse()) {
                if (!seen.has(tick.id)) queue.push(tick);
            }
            if (queue.length > 50) queue = queue.slice(-50);
            seen = new Set(timeline.filter(tick => tick?.activity).map(tick => tick.id));
            if (waitingForTick && queue.length && !reduced()) playNextFromQueue();
            updateBacklog();
        },
    };
}
