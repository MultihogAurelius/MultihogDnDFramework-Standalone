import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';
import { buildJourneyFromDeparture } from '../public/scripts/extensions/multihog/map-transit-lib.js';

setConfigFilePath(fileURLToPath(new URL('../config.yaml', import.meta.url)));
const { ChatStateRepository } = await import('../src/chat-state/repository.js');
const { LorebookRepository } = await import('../src/lorebooks/repository.js');
const { MultihogRepository } = await import('../src/multihog/repository.js');
const { advanceTravel, attachJourney, travelContext, travelSummary } = await import('../src/multihog/party-travel.js');
const { spatialScene } = await import('../src/multihog/spatial-context.js');
const { installWorld } = await import('../src/multihog/world-package.js');

const ownerKey = 'Game Master';
const title = 'Visual Travel Stage 1 - Coppergrass March';
const time = 'Day 1, 08:00';
const territory = 'Coppergrass March';
const premise = 'Coppergrass March is a district of open sheep pasture and chalk roads. Rowan Vale, a foot courier based in Alderford, has a bundle of ordinary delivery receipts for the miller at Brackenwick. The roads are dry after three clear days.';
const privateIntent = 'Deliver the sealed Ashglass ledger to the reeve without announcing the errand.';
const hiddenSite = 'Tallowglass Cellar';
const world = {
    format: 'multihog-world', version: 1, title, premise, territory, time, territoryRadiusKm: 12,
    campaign: 'Rowan knows the public roads and open pasture. The land south of Alderford is walkable short grass and chalk. Treat the server travel tool as authoritative for movement, clock, and contact. Narrate only what Rowan could perceive. For explicit travel instructions honor the named road, pace, distance, and duration. Stop at any reported encounter and let Rowan decide how to proceed.',
    sites: [
        { id: 'alderford', name: 'Alderford', state: 'visited', premise: 'A market settlement with white milestone posts and a public water trough. A foot courier can depart directly from the market verge.' },
        { id: 'brackenwick', name: 'Brackenwick', state: 'located', km: 6, bearing: 'E', premise: 'A mill village with willow-lined ditches. Iona Fen keeps the mill and receives delivery receipts.' },
        { id: 'willowbridge', name: 'Willowbridge', state: 'located', km: 4, bearing: 'W', premise: 'A quiet hamlet beside a stone bridge, with a drovers’ shelter and a working hand pump.' },
        { id: 'cellar', name: hiddenSite, state: 'hidden', km: 5, bearing: 'SE', premise: 'An old sealed smuggler cellar under a collapsed limekiln.' },
    ],
    routes: [
        { from: 'alderford', to: 'brackenwick', name: 'Mill Road', km: 6, known: true },
        { from: 'alderford', to: 'willowbridge', name: 'Willow Road', km: 4, known: true },
    ],
};

const memo = `[CHARACTER]
Name: Rowan Vale
Human foot courier, level 1
HP: 10/10
AC: 12
Gear: Ash walking staff, leather coat, water flask, satchel of mill receipts
Skills: Local roads, navigation, reading and writing
[/CHARACTER]

[TIME]
Current Time: ${time}
[/TIME]`;

const greeting = `Alderford’s market bell has just struck eight. You tighten the strap on the satchel of receipts for Iona Fen. A white milestone points east along Mill Road to Brackenwick, six kilometres away. Willow Road runs four kilometres west to Willowbridge. South of the market verge, cropped sheep pasture rolls away under a clear sky.

(Location: ${territory}, Alderford)`;

function verifySeed(chats, lore, state, chatId) {
    const read = component => state.getComponent('campaign', chatId, component).value;
    const spatial = lore.getScopeState(chatId).value.spatial;
    const { messages } = chats.getChat(chatId);
    const journeys = read('map').mapEvolutionJourneys;
    const context = travelContext(state.database, chatId, spatial, messages, read('tracker'));
    assert.equal(context.siteName, 'Alderford');
    assert.equal(context.now, 480);
    assert.equal(journeys.length, 1);
    assert.equal(journeys[0].handoff.actorIntent, privateIntent);
    assert.equal(journeys[0].payload.cargo[0].name, 'Ashglass ledger');
    const scene = spatialScene(state.database, chatId, spatial, messages);
    const look = JSON.stringify([scene, travelSummary(context, journeys)]);
    assert.doesNotMatch(look, /riders|Tallowglass|Ashglass/);

    const mill = { route: 'Mill Road', toward: 'Brackenwick', speed_kmh: 6, advance_minutes: 60, posture: 'conspicuous' };
    const hit = advanceTravel(context, mill, journeys, true, sides => {
        assert.equal(sides, 100);
        return 85;
    });
    assert.equal(hit.elapsed, 20);
    assert.equal(hit.now, 500);
    assert.equal(hit.location, '[OPEN]');
    assert.equal(hit.contact.observable, '6 riders');
    assert.ok(Math.abs(hit.movedKm - 2) < 1e-8);
    assert.equal(hit.leg.remaining, 40);
    const openMessages = [...messages, { is_user: false, mes: '(Location: Coppergrass March, [OPEN])' }];
    const resumed = travelContext(state.database, chatId, spatial, openMessages, { ...read('tracker'), partyTravel: hit,
        currentMemo: memo.replace('08:00', '08:20') });
    const onward = advanceTravel(resumed, { advance_minutes: 40 }, journeys, true);
    assert.equal(onward.elapsed, 40);
    assert.equal(onward.now, 540);
    assert.equal(onward.location, 'Brackenwick');
    assert.equal(onward.contact, undefined);
    const miss = advanceTravel(context, mill, journeys, true, () => 86);
    assert.equal(miss.location, 'Brackenwick');
    assert.equal(miss.contact, undefined);
    const clear = advanceTravel(context, { route: 'Willow Road', toward: 'Willowbridge', speed_kmh: 6, advance_minutes: 40 }, journeys, true);
    assert.equal(clear.location, 'Willowbridge');
    assert.equal(clear.elapsed, 40);
    assert.equal(clear.contact, undefined);
    const field = advanceTravel(context, { bearing: 'S', distance_km: 2, advance_minutes: 20 }, journeys, true);
    assert.equal(field.location, '[OPEN]');
    assert.equal(field.elapsed, 20);
    assert.equal(field.leg, null);

    // Project the same player-facing card data the finalizer uses, without saving a synthetic turn.
    const payload = { extra: {} };
    attachJourney({ getComponent: () => ({ value: { partyTravel: { ...hit, runId: 'verify' } } }) },
        { id: 'verify', promptSnapshot: { travel: context } }, payload);
    const card = payload.extra.journey;
    assert.equal(card.stop, 'Mill Road · 2 km from Alderford');
    assert.equal(card.minutes, 20);
    assert.equal(card.encounter, '6 riders');
    assert.doesNotMatch(JSON.stringify(card), /Ashglass|Tallowglass|journeyId|entityId|position/);
}

function seed(root) {
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    assert.ok(fs.existsSync(path.join(root, 'user-state.sqlite3')), 'Use the data directory of an initialized Multihog user.');
    assert.ok(fs.existsSync(path.join(root, 'characters', ownerKey + '.png')), 'Game Master.png is required in this user directory.');

    const repos = [];
    try {
        const chats = new ChatStateRepository(directories, { reconcileProjections: false });
        repos.push(chats);
        const lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        repos.push(lore);
        const state = new MultihogRepository(root);
        repos.push(state);
        const names = new Set(chats.listChats({ kind: 'character', ownerKey, includeDeleted: true }).map(chat => chat.name.toLowerCase()));
        let name = title;
        for (let copy = 2; names.has(name.toLowerCase()); copy++) name = title + ' (' + copy + ')';
        const created = installWorld(chats, lore, { ownerKey, name, mutationId: randomUUID(), world });
        const { chatId, ids, revision, loadToken } = created;
        const road = lore.getScopeState(chatId).value.spatial.routes.find(route => route.name === 'Mill Road');
        const riders = buildJourneyFromDeparture({
            carrier: { id: 'road-riders', entity_id: randomUUID(), kind: 'GROUP', state: 'ACTIVE', name: 'riders', count: 6 },
            cargo: [{ id: 'sealed-ledger', entity_id: randomUUID(), kind: 'OBJECT', name: 'Ashglass ledger',
                location: 'road-riders', state: 'INTACT', knowledge: 'UNREVEALED' }],
            fromSiteId: ids.brackenwick, toSiteId: ids.alderford, routeId: road.id, distanceKm: road.distance,
            purpose: privateIntent, travelMinutes: 24, travelPosture: 'conspicuous',
        }, { operationId: randomUUID(), departedAtMinutes: 484, arrivesAtMinutes: 508, departedAtLabel: 'Day 1, 08:04',
            arrivesAtLabel: 'Day 1, 08:28', fromSiteLabel: 'Brackenwick', routeName: road.name, idGenerator: randomUUID });

        const commit = (component, fields) => {
            const scope = 'campaign';
            const expectedRevision = state.getComponent(scope, chatId, component).revision;
            state.commitComponent({ scope, scopeId: chatId, component, expectedRevision, mutationId: randomUUID(),
                operations: Object.entries(fields).map(([field, value]) => ({ type: 'set', path: field, value })) });
        };
        commit('tracker', { currentMemo: memo, playerCharacter: { bio: 'Rowan Vale is a human foot courier from Alderford. Rowan knows the two public roads and the sheep pasture immediately south of the settlement.' } });
        commit('scheduler', { use24hTime: true, worldProgressionLastFiredAtMinutes: 480 });
        commit('campaign-config', { rngEnabled: true, customRng: null });
        commit('map', { mapEvolutionJourneys: [riders], dungeonMapRevealAll: false });
        chats.commitChat({ chatId, expectedRevision: revision, loadToken, mutationId: randomUUID(), operations: [{
            type: 'message.append',
            payload: { name: ownerKey, is_user: false, is_system: false, send_date: new Date().toISOString(), mes: greeting, extra: {} },
        }] });
        verifySeed(chats, lore, state, chatId);
        console.log('Created and verified ' + name + ' under ' + ownerKey + ' (' + chatId + ').');
    } finally {
        for (const repo of repos.reverse()) repo.close();
    }
}

if (process.argv.length > 3) throw new Error('Usage: node scripts/seed-visual-travel-stage1.js [user directory]');
seed(path.resolve(process.argv[2] || 'data/default-user'));
