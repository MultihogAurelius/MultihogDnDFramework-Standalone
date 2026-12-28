import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reasoningCases } from '../scripts/spatial-reasoning-cases.js';
import { expect, test } from '@jest/globals';
import { presentTravelDistances } from '../public/scripts/multihog/spatial-presentation.js';
import { advanceTravel, attachJourney, pinTravelSite, survey, travelSummary } from '../src/multihog/party-travel.js';
import { projectPartyMarker } from '../src/multihog/world-map.js';
import { markerLayout, chartRoad } from '../public/scripts/multihog/world-chart.js';
import { replaceTravelClock } from '../src/multihog/tracker-status-duration.js';
import { previewPosition } from '../src/lorebooks/spatial-world.js';

test('production survey prompt excludes a stale routed hidden site and exposes navigation tools', () => {
    const script = fileURLToPath(new URL('../scripts/test-spatial-prompt.js', import.meta.url));
    const prompt = execFileSync(process.execPath, [script, '--case', 'relay_party_survey', '--dry-run'], {
        encoding: 'utf8', cwd: fileURLToPath(new URL('../', import.meta.url)),
    });
    expect(prompt).toContain('Ash Beacon');
    expect(prompt).not.toContain('Violet Vault');
    expect(prompt).toContain('"name": "survey"');
    expect(prompt).toContain('"name": "travel"');
});

const ctx = {
    scopeId: 'scope', territoryId: 't', territory: 'March', circle: { x: 0, y: 0, radius: 25 },
    destinations: [{ name: 'Beacon', x: -6, y: 8 }],
    siteId: 'a', position: { x: 0, y: 0 }, now: 480, exposure: 0,
    routes: [{ id: 'r', name: 'Road', from: 'a', to: 'b', distance: 20,
        labels: ['Ford', 'Keep'], a: { x: 0, y: 0 }, b: { x: 16, y: 0 } }],
};
const start = { route: 'Road', advance_minutes: 300, speed_kmh: 4 };
const resume = leg => ({ ...ctx, ...leg, siteId: undefined });
const npc = {
    id: 'j', entityId: 'lancers', routeId: 'r', fromSiteId: 'b', toSiteId: 'a',
    departedAtMinutes: 480, arrivesAtMinutes: 680, travelMinutes: 200, payload: { carrier: { name: 'riders', count: 8 } },
    handoff: { observable: 'Hidden cargo', actorIntent: 'Secret orders' },
};

test('survey and a direct approach use the same named anchor without leaking world coordinates', () => {
    const before = structuredClone(ctx);
    const report = survey(ctx, { toward: 'Beacon' });
    expect(presentTravelDistances(report, 'imperial').sites).toEqual([
        { name: 'Beacon', bearing: 'NW', directDistance: { value: 6.21371, unit: 'mi' } },
    ]);
    expect(presentTravelDistances(report, 'metric').sites).toEqual([{ name: 'Beacon', bearing: 'NW', directKm: 10 }]);
    expect(survey(ctx, { toward: 'Unknown' })).toMatch(/located/);
    expect(ctx).toEqual(before);
    const first = advanceTravel(ctx, { toward: 'Beacon', speed_kmh: 5, advance_minutes: 120 });
    expect(first).toMatchObject({ position: { x: -3, y: 4 }, location: '[OPEN]', elapsed: 60 });
    expect(travelSummary(resume(first)).nearby[0].directKm).toBe(5);
    expect(JSON.stringify(travelSummary(resume(first)))).not.toMatch(/"(x|y|positionKm)":/);
    expect(advanceTravel(resume(first), { advance_minutes: 60 })).toMatchObject({ position: { x: -6, y: 8 }, location: 'Beacon' });
    expect(() => advanceTravel(ctx, { toward: 'Unknown', speed_kmh: 5, advance_minutes: 30 })).toThrow(/located/);
});

test('a long trip yields, follows travelled length and resumes to the correct endpoint', () => {
    const first = advanceTravel(ctx, start);
    expect(advanceTravel(ctx, { ...start, toward: 'Keep' })).toEqual(first);
    expect(() => advanceTravel(ctx, { ...start, toward: 'Ford' })).toThrow(/road endpoint/);
    expect(first).toMatchObject({ now: 630, location: '[OPEN]', position: { x: 8 }, leg: { remaining: 150 } });
    expect(advanceTravel(resume(first), { advance_minutes: 200 })).toMatchObject({ location: 'Keep', now: 780, position: { x: 16 }, leg: null });
    expect(advanceTravel(resume(first), { advance_minutes: 60, reverse: true, speed_kmh: 10 })).toMatchObject({ location: 'Ford', position: { x: 0 } });
});

test('contact telemetry distinguishes the road behind from riders behind', () => {
    const score = rawProse => reasoningCases.relay_party_contact.evaluateRelay({ turnLogs: [{
        travel: { now: 520, contact: { mode: 'head_on' } }, after: { current: { openCountry: true } }, rawProse,
    }] }).issues;
    expect(score('Roughly 2.7 km behind you; Highwatch still 17.3 km ahead. Eight riders arrive from the east.')).toEqual([]);
    expect(score('The wind is at your back. Eight lancers coming west. Millbrook is behind you, barely visible.')).toEqual([]);
    expect(score('Eight riders are coming straight at you.')).toEqual([]);
    expect(score('Chimneys shrinking behind you. Eight lancers ahead.')).toEqual([]);
    expect(score('Hoofbeats behind you. Eight lancers overtake the party.')).toHaveLength(1);
    expect(score('The road ahead is clear. Eight riders arrive from behind.')).toHaveLength(1);
    expect(score('Millbrook is behind you. Eight riders arrive.')).toHaveLength(1);
});

test('head-on contact interrupts the leg once without exposing private state', () => {
    const hit = advanceTravel(ctx, start, [npc], true, () => 1);
    expect(hit).toMatchObject({ elapsed: 120, now: 600, exposure: 120, contact: { journeyId: 'j', mode: 'head_on', observable: '8 riders' } });
    expect(hit.contact.approach).toContain('travel W from Keep');
    const chain = [{ id: 't', tier: 'T1' }];
    const view = { territories: chain, sites: [], routes: ctx.routes };
    const marker = projectPartyMarker(view, chain, 'scope', hit);
    expect(marker).toEqual({ ...hit.position, territoryIds: ['t'], routeId: 'r', progress: 0.4 });
    expect(projectPartyMarker({ ...view, routes: [] }, chain, 'scope', hit))
        .toEqual({ ...hit.position, territoryIds: ['t'] });
    expect(projectPartyMarker(view, chain, 'other', hit)).toBeNull();
    expect(projectPartyMarker(view, chain, 'scope', { ...hit, territoryId: 'other' })).toBeNull();
    expect(markerLayout([], 'other', [], marker).partyPoint).toBeNull();
    expect(markerLayout([], 't', [], marker).partyPoint).toEqual({ x: 420, y: 230 });
    expect(JSON.stringify(hit)).not.toMatch(/Hidden|Secret/);
    const next = advanceTravel(resume(hit), { advance_minutes: 100 }, [npc], true, sides => {
        expect(sides).toBe(20);
        return 12;
    });
    expect(next).toMatchObject({ event: 'favorable', exposure: 0, elapsed: 60 });
    expect(next.contact).toBeUndefined();
});

test('party follows the selected road through a mapped bend', () => {
    const a = { x: 100, y: 200 }, b = { x: 500, y: 200 };
    const curve = chartRoad(a, b, [{ x: 300, y: 145 }]);
    expect(curve.pointAt(0)).toEqual(a);
    expect(curve.pointAt(1)).toEqual(b);
    expect(curve.pointAt(0.5)).toEqual({ x: curve.mx, y: curve.my });
    expect(curve.my).not.toBe(a.y);
});

test('a dogleg shortcut resumes at the nearest milepost with correct onward directions in both senses', () => {
    const road = { ...ctx.routes[0], b: { x: 4, y: 6 }, waypoints: [{ x: 4, y: 0 }], distance: 10 };
    const base = { ...ctx, routes: [road] };
    const first = advanceTravel(base, { ...start, advance_minutes: 30 });
    const onRoad = { ...base, ...first, siteId: undefined };
    expect(travelSummary(onRoad).roadAhead).toEqual([{ bearing: 'E', km: 2 }, { bearing: 'N', km: 6 }]);
    const off = { ...onRoad, ...advanceTravel(onRoad, { advance_minutes: 45, bearing: 'N', distance_km: 3 }) };
    const join = { ...start, rejoin: 'nearest', advance_minutes: 45 };
    const back = advanceTravel(off, join);
    expect(back).toMatchObject({ elapsed: 30, location: '[OPEN]', position: { x: 4, y: 3 } });
    const state = { ...off, ...back };
    expect(travelSummary(state)).toMatchObject({ coveredKm: 7, roadAhead: [{ bearing: 'N', km: 3 }] });
    expect(travelSummary(state).bendsKmFromOrigin).toEqual([4]);
    const snapshot = structuredClone(state);
    const continued = advanceTravel(state, { ...start, advance_minutes: 15 });
    expect(state).toEqual(snapshot);
    expect(continued.position.y).toBeCloseTo(4);
    const reverse = advanceTravel(off, { ...join, toward: 'Ford' });
    expect(travelSummary({ ...off, ...reverse }).bendsKmFromOrigin).toEqual([6]);
    expect(travelSummary({ ...off, ...reverse }).roadAhead).toEqual([{ bearing: 'S', km: 3 }, { bearing: 'W', km: 4 }]);
    const passing = travelSummary(off, [{ ...npc, departedAtMinutes: 545, arrivesAtMinutes: 645 }]);
    expect(passing.nearbyTraffic[0]).toMatchObject({ closestKm: 2, closestInMinutes: 20 });
});

test('overtaking, missed contacts and unrelated routes', () => {
    const rider = { ...npc, fromSiteId: 'a', toSiteId: 'b', departedAtMinutes: 510, arrivesAtMinutes: 610, travelMinutes: 100 };
    expect(advanceTravel(ctx, start, [rider], false, () => 1).contact.mode).toBe('overtake');
    expect(advanceTravel(ctx, start, [rider], false, () => 100).contact).toBeUndefined();
    expect(advanceTravel(ctx, start, [{ ...npc, routeId: 'else' }]).contact).toBeUndefined();
});

test('a change in reply count does not change exposure or event rolls', () => {
    const run = advances => {
        let current = ctx;
        const rolls = [17, 7];
        for (const [index, advance] of advances.entries()) {
            const args = { ...(index ? {} : start), advance_minutes: advance };
            current = resume(advanceTravel(current, args, [], true, () => rolls.shift()));
        }
        expect(rolls).toEqual([]);
        expect(current.now).toBe(660);
        expect(current.event).toBe('negative');
        expect(current.exposure).toBe(0);
        return current.position.x;
    };
    expect(run([90, 90])).toBeCloseTo(run([30, 60, 30, 60]));
});

test('off-road displacement is per leg, independent of old road ETA; bounds fail closed', () => {
    const first = advanceTravel(ctx, { ...start, advance_minutes: 60 });
    const leg = advanceTravel(resume(first), { bearing: 'N', distance_km: 2, advance_minutes: 30, speed_kmh: 4 });
    expect(leg.position).toEqual({ x: 3.2, y: 2 });
    expect(leg.leg).toBeNull();
    expect(() => advanceTravel(ctx, { bearing: 'NE', distance_km: 26, advance_minutes: 30 })).toThrow(/territory/);
    expect(() => advanceTravel(ctx, { ...start, route: 'Hidden' })).toThrow(/known/);
    expect(() => advanceTravel(ctx, { ...start, advance_minutes: -2 })).toThrow();
});

test('road exit survives multiple legs and a partial approach, with time charged before continuing', () => {
    const first = advanceTravel(ctx, { ...start, advance_minutes: 60 });
    const north = advanceTravel(resume(first), { bearing: 'N', distance_km: 3, advance_minutes: 45 });
    const east = advanceTravel(resume(north), { bearing: 'E', distance_km: 4, advance_minutes: 60 });
    expect(travelSummary(resume(east)).roadAccess[0]).toMatchObject({
        road: 'Road', directKm: 3, alongKm: 9, departure: { directKm: 5, alongKm: 4, headingTo: 'Keep' },
    });
    const back = { route: 'Road', speed_kmh: 5, advance_minutes: 30, rejoin: 'departure' };
    const partial = advanceTravel(resume(east), back);
    expect(partial.leg.join.routeId).toBe('r');
    expect(partial.position.x).toBeCloseTo(5.2);
    const joined = advanceTravel(resume(partial), { advance_minutes: 60 });
    expect(joined).toMatchObject({ location: '[OPEN]', elapsed: 30, leg: { routeId: 'r', progress: 0.2, remaining: 192 } });
    expect(joined.position.x).toBeCloseTo(3.2);
    expect(joined.departure).toBeUndefined();
    const next = advanceTravel(resume(joined), { advance_minutes: 12 });
    expect(next.position.x).toBeCloseTo(4);
    const nearest = advanceTravel(resume(east), { ...back, rejoin: 'nearest', toward: 'Ford', advance_minutes: 45 });
    expect(nearest.elapsed).toBe(36);
    expect(nearest.position.x).toBeCloseTo(7.2);
    expect(nearest.leg.forward).toBe(false);
    expect(() => advanceTravel(resume(east), { ...start, toward: 'Keep' })).toThrow(/rejoin/);
    expect(() => advanceTravel({ ...resume(partial), routes: [] }, { advance_minutes: 60 })).toThrow(/changed/);
    expect(() => advanceTravel(resume(east), { ...back, rejoin: 'invalid' })).toThrow(/rejoin/);
});

test('a different road requires explicit direction, and a compass return can resume at the exact exit', () => {
    const first = advanceTravel(ctx, { ...start, advance_minutes: 60 });
    const off = advanceTravel(resume(first), { bearing: 'N', distance_km: 2, advance_minutes: 30 });
    const state = resume(off);
    state.routes = [...state.routes, { ...ctx.routes[0], id: 's', name: 'South', a: { x: 0, y: 1 }, b: { x: 16, y: 1 } }];
    const step = { route: 'South', rejoin: 'nearest', speed_kmh: 4, advance_minutes: 15 };
    expect(() => advanceTravel(state, step)).toThrow(/endpoint/);
    expect(() => advanceTravel(state, { ...step, rejoin: 'departure', toward: 'Keep' })).toThrow(/known/);
    expect(advanceTravel(state, { ...step, toward: 'Keep' }).leg.routeId).toBe('s');
    const back = advanceTravel(state, { bearing: 'S', distance_km: 2, advance_minutes: 30 });
    const continued = advanceTravel(resume(back), { ...start, advance_minutes: 15 });
    expect(continued.position.x).toBeCloseTo(4);
});

test('off-road traffic reports only current carriers and future closest approach without forcing detection', () => {
    const off = { ...ctx, siteId: undefined, position: { x: 8, y: 0.2 }, now: 570 };
    const summary = travelSummary(off, [npc, { ...npc, id: 'other', routeId: 'hidden' },
        { ...npc, id: 'early', departedAtMinutes: 571 }, { ...npc, id: 'late', arrivesAtMinutes: 570 },
        { ...npc, id: 'dead', status: 'destroyed' }, { ...npc, id: 'portal', connectionKind: 'gateway' }]);
    expect(summary.nearbyTraffic).toEqual([{ road: 'Road', group: '8 riders', bearing: 'ESE',
        directKm: 0.825, headingTo: 'Ford', closestInMinutes: 10, closestKm: 0.2 }]);
    expect(JSON.stringify(summary)).not.toMatch(/cargo|orders|entityId|journeyId|"x"|"y"/);
    expect(travelSummary({ ...off, now: 590 }, [npc]).nearbyTraffic[0].closestInMinutes).toBe(0);
    expect(advanceTravel(off, { bearing: 'E', distance_km: 1, advance_minutes: 20 }, [npc], false, () => 1).contact).toBeUndefined();
});

test('new T2 at the current footer gets the exact party point, other claims are untouched', () => {
    const travel = advanceTravel(ctx, { bearing: 'NW', distance_km: 3, advance_minutes: 45 });
    const world = { sites: {}, territories: { t: ctx.circle } };
    const site = { id: '$created:0', state: 'visited' };
    const write = { operations: [{ op: 'create', extensions: { locationTier: 'T2' }, parentId: 't', label: 'Tower' }], geography: { sites: [site] } };
    const scene = name => [{ is_user: false, mes: '(Location: March, ' + name + ')' }];
    pinTravelSite(write, world, travel, scene('[OPEN]'));
    pinTravelSite(write, world, travel, scene('Elsewhere'));
    expect(site.placement).toBeUndefined();
    pinTravelSite(write, world, travel, scene('Tower'));
    expect(previewPosition(world, site.placement).x).toBeCloseTo(travel.position.x, 10);
    expect(previewPosition(world, site.placement).y).toBeCloseTo(travel.position.y, 10);
});

test('clock edits preserve rest, annotations and line endings, reject ambiguous time', () => {
    const memo = '[TIME]\r\nLast Rest: Day 1, 08:00\r\n  Time: Day 1, 08:00 (winter)\r\n[/TIME]';
    expect(replaceTravelClock(memo, 'Day 2, 09:00 AM')).toBe(memo.replace('Time: Day 1, 08:00', 'Time: Day 2, 09:00 AM'));
    expect(() => replaceTravelClock(memo + '\n' + memo, 'Day 2, 09:00 AM')).toThrow();
});

test('reply cards follow committed stops, ignore missed crossings and never project GM data', () => {
    const project = (context, travel, id = 'run') => {
        const payload = { extra: {} };
        const repository = { getComponent: () => ({ value: { partyTravel: { ...travel, runId: id } } }) };
        attachJourney(repository, { id: 'run', promptSnapshot: { travel: context } }, payload);
        return JSON.parse(JSON.stringify(payload.extra)).journey;
    };
    const from = { ...ctx, siteName: 'Ford' };
    const hit = advanceTravel(from, start, [npc], true, () => 1);
    const card = project(from, hit);
    expect(card).toMatchObject({ start: 'Ford', stop: 'Road · 8 km from Ford', encounter: '8 riders', minutes: 120, remainingKm: 12 });
    expect(JSON.stringify(card)).not.toMatch(/lancers|Hidden|Secret|journeyId|position|checked/);
    expect(project(from, hit, 'stale')).toBeUndefined();
    const onward = resume(hit);
    const arrival = advanceTravel(onward, { advance_minutes: 300 }, [npc], false);
    expect(project(onward, arrival)).toMatchObject({ start: card.stop, stop: 'Keep', remainingKm: 0, minutes: 180 });
    expect(project(from, advanceTravel(from, start, [npc], false, () => 100)).encounter).toBeUndefined();
    const wild = advanceTravel({ ...from, exposure: 170 }, { bearing: 'NW', distance_km: 3, advance_minutes: 30 }, [], true, () => 20);
    const view = project(from, wild);
    expect(view).toMatchObject({ stop: 'Open country · March', bearing: 'NW', minutes: 10, event: true });
    expect(view.route).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain('favorable');
});
