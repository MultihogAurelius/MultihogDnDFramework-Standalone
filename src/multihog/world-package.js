import { ChatStateError } from '../chat-state/errors.js';
import { buildDefaultSettings } from '../../public/scripts/extensions/multihog/src/state/defaults.js';
import { serializeQuestsToText } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { packageChart, validateWorldPackage } from '../../public/scripts/multihog/world-package.js';
import { WORLD_LIBRARY_FORMAT } from '../../public/scripts/multihog/world-library-package.js';
import { installLibraryWorld } from './world-library-install.js';

function seedWorld(view, chatId, world, preferences) {
    const book = 'World ' + chatId;
    if (view.getBookRevision(book) || view.getScopeState(chatId).revision || view.listScopeBooks(chatId).length) {
        throw new ChatStateError('This world identity is already in use.', 'WORLD_SCOPE_CONFLICT', 409);
    }
    const { territories } = packageChart(world);
    const records = [...world.sites, ...world.lore];
    const lookup = new Map(records.map((row, i) => [row.id, { row, ref: '$created:' + (i + territories.length) }]));
    const ref = id => lookup.get(id).ref;
    const operations = territories.map(({ label }) => ({ op: 'create', category: 'LOC', book, label, keys: [label],
        extensions: { locationTier: 'T1' }, fields: { Overview: world.premise } }));
    for (const record of records) {
        const links = world.relationships.filter(edge => edge.from === record.id)
            .map(edge => lookup.get(edge.to).row.name + ' — ' + edge.text);
        const description = record.text || record.premise || record.name;
        operations.push({ op: 'create', category: record.category || 'LOC', book, label: record.name, keys: [record.name],
            fields: { Overview: description, ...(links.length ? { Relationships: links.join('\n') } : {}) },
            ...(!record.category ? { parentId: '$created:' + (record.region || 0), extensions: { locationTier: 'T2' } } : {}),
            ...(record.map ? { map: { document: record.map, operationIds: [] } } : {}) });
    }
    const geography = {
        territories: territories.map(({ radius, x }, index) => ({ id: '$created:' + index, radius, unit: 'km',
            state: index ? 'located' : 'visited',
            ...(index ? { placement: { relativeTo: '$created:0', distance: x, bearing: 90, unit: 'km' } } : {}) })),
        sites: world.sites.map(site => ({ id: ref(site.id), state: site.state, placement: { relativeTo: '$created:' + (site.region || 0),
            ...(site.km ? { distance: site.km, unit: 'km', bearing: site.bearing } : {}) } })),
        routes: world.routes.map(({ from, to, km, ...route }) => ({ ...route, from: ref(from), to: ref(to), distance: km, unit: 'km' })),
    };
    const installed = view.commitEntries({ scopeId: chatId, chatId, mutationId: 'seed:' + chatId,
        expectedScopeRevision: 0, expectedBookRevisions: { [book]: 0 }, operations, geography, activateWorld: true, manualWorld: true,
        scopeState: { campaignBooks: [book], activeRouterKeys: ['$created:0', ...world.sites.filter(site => site.state === 'visited').map(site => ref(site.id))] } });
    const ids = Object.fromEntries(records.map((row, index) => [row.id, installed.created[index + territories.length].id]));
    const config = preferences['campaign-config'] ||= {};
    config.syspromptModules = { ...buildDefaultSettings().syspromptModules, ...config.syspromptModules,
        world_maps: true, dungeon_reality_and_hidden_mapping: true };
    config.worldInstructions = { campaign: world.campaign || '', sites: Object.fromEntries(world.sites.map(site => [
        ids[site.id], Object.fromEntries(['premise', 'architect', 'updater', 'evolution'].map(key => [key, site[key] || ''])),
    ])) };
    const quests = world.quests.map((quest, index) => ({ id: 'Q' + (index + 1), title: quest.title, status: 'active', type: 'emergent',
        giver_name: 'Emergent', giver_location: lookup.get(quest.site).row.name, accepted_time: world.time,
        objectives: [{ text: quest.objective, status: 'active', required: true }] }));
    const currentMemo = '[TIME]\nCurrent Time: ' + world.time + '\n[/TIME]' +
        (quests.length ? '\n\n[QUESTS]\n' + serializeQuestsToText(quests) + '\n[/QUESTS]' : '');
    preferences.tracker = { ...preferences.tracker, currentMemo, quests };
    const mapped = world.sites.filter(site => site.map).map(site => ids[site.id]);
    preferences.scheduler = { ...preferences.scheduler, mapEvolutionTickScope: 'all', worldProgressionLastFiredPeriodLabel: world.time,
        mapEvolutionIntervalHoursBySite: Object.fromEntries(mapped.map(id => [id, world.settings.intervalHours])),
        mapEvolutionLastFiredBySite: Object.fromEntries(mapped.map(id => [id, world.time])) };
    return ids;
}

/** All writes share chat.create's receipt, rollback, recovery sessions and fresh UUID. */
function installScenarioWorld(chats, lore, { kind = 'character', ownerKey, name, mutationId, chatId, world: input }) {
    let world;
    try {
        world = validateWorldPackage(input);
    } catch (error) {
        throw new ChatStateError(error.message, 'INVALID_WORLD_PACKAGE', 400);
    }
    if (kind !== 'character' || !ownerKey || !name?.trim() || name.length > 200) {
        throw new ChatStateError('Choose a narrator and a campaign name.', 'INVALID_WORLD_TARGET', 400);
    }
    const { title, premise, author, release, archetypes, cover, artwork } = world;
    const metadata = { multihogScenario: { title, context: premise }, multihogWorld: { title, author, release, archetypes, cover, artwork } };
    const created = chats.createChat({ kind, ownerKey, name, mutationId, chatId, metadata }, {
        world, install: (database, id, preferences) => lore.withTransaction(database, view => seedWorld(view, id, world, preferences)),
    });
    try { lore.reconcileProjections(); } catch { /* The committed world remains authoritative. Dirty flags trigger reconciliation. */ }
    return created;
}

/** Full library worlds use the independent installer; legacy scenario packages keep their existing path. */
export function installWorld(chats, lore, options) {
    if (options?.world?.format === WORLD_LIBRARY_FORMAT) return installLibraryWorld(chats, lore, options);
    return installScenarioWorld(chats, lore, options);
}
