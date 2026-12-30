import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { readLatestChatOccupancy } from '../src/multihog/spatial-occupancy-store.js';
import { getRegisteredRecoveryLog, registerRecoveryLog } from '../src/user-state/recovery-log-registry.js';
import { importWorldLibrary, launchWorldLibrary } from '../src/multihog/world-library.js';
import { MULTIHOG_COMPONENTS, stateAuthorityForKey } from '../public/scripts/multihog/schema-registry.js';
import {
    extractFooterLocation, inspectMappedRoomFooter, mappedRoomRepair, pickActiveSiteForLocation,
    resolveCurrentMapPlacement, splitLocationSegments,
} from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { isLocationMappingEnabled } from '../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { worldFor } from './spatial-navigation-cases.js';

export function mapsFor(lore, chatId) {
    return lore.listMaps({ scopeId: chatId }).map(site => ({ ...site, siteRoot: site.document.site }));
}

export function navigationSnapshot(fixture) {
    const { state, lore, chatId } = fixture;
    const catalog = lore.catalog({ scopeId: chatId });
    return {
        maps: mapsFor(lore, chatId),
        lore: catalog,
        loreContent: lore.readEntries(catalog.map(row => row.id)),
        scope: lore.getScopeState(chatId).value,
        tracker: state.getComponent('campaign', chatId, 'tracker').value,
    };
}

export function reloadNavigationState({ root, directories, chatId }) {
    const previousLog = getRegisteredRecoveryLog(root);
    const chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
    try {
        const lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        try {
            return {
                chat: chats.getChat(chatId),
                maps: mapsFor(lore, chatId),
                latestOccupancy: readLatestChatOccupancy(chats.database, chatId),
            };
        } finally {
            lore.close();
        }
    } finally {
        chats.close();
        if (previousLog) registerRecoveryLog(root, previousLog);
    }
}

export function spatialFixture(variant, callback) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-navigation-'));
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    const close = [];
    return (async () => {
        try {
            for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
            const app = new AppStateRepository(root);
            close.push(() => app.close());
            const lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
            close.push(() => lore.close());
            const chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
            close.push(() => chats.close());
            const state = new MultihogRepository(root);
            close.push(() => state.close());
            const world = worldFor(variant);
            const imported = importWorldLibrary(app, world, { mutationId: 'world-import' });
            const { chatId } = launchWorldLibrary({
                app, chats, lore, worldId: imported.world.id, expectedWorldRevision: imported.world.revision,
                ownerKey: 'dyno', name: world.title, mutationId: 'world-launch',
            });
            const locations = new Map(world.locations.map(location => [location.key, location]));
            const scopedMaps = mapsFor(lore, chatId);
            const catalog = lore.catalog({ scopeId: chatId });
            const ancestors = location => {
                if (location.map?.hostKey) {
                    const host = locations.get(location.map.hostKey);
                    const gateway = host.map.document.areas.find(area => area.id === location.map.hostAreaId);
                    return [...ancestors(host), gateway.name, location.label];
                }
                return location.parentKey
                    ? [...ancestors(locations.get(location.parentKey)), location.label]
                    : [location.label];
            };
            const targets = new Map();
            for (const location of world.locations.filter(item => item.map)) {
                const catalogEntry = catalog.find(entry => entry.label === location.label);
                const stored = scopedMaps.find(site => site.entryId === catalogEntry?.id);
                if (!stored) throw new Error('Imported map missing: ' + location.label);
                for (const area of location.map.document.areas) {
                    const parts = [...ancestors(location), area.name];
                    targets.set(location.key + '/' + area.id, {
                        areaId: area.id, siteId: stored.entryId, parts, depth: parts.length >= 7 ? 3 : parts.length >= 5 ? 2 : 1,
                        canonical: parts.join(', '), connections: area.connections.map(edge => edge.to),
                    });
                }
            }
            const commitSetting = (key, value) => {
                const component = stateAuthorityForKey(key.split('.')[0]);
                const scope = component === MULTIHOG_COMPONENTS.GLOBAL_CONFIG ? 'global' : 'campaign';
                const scopeId = scope === 'global' ? 'current' : chatId;
                state.commitComponent({
                    scope, scopeId, component, expectedRevision: state.getComponent(scope, scopeId, component).revision,
                    mutationId: 'config-' + key, operations: [{ type: 'set', path: key, value }],
                });
            };
            return await callback({ root, directories, lore, chats, state, chatId, targets, scopedMaps, catalog, commitSetting });
        } finally {
            for (const dispose of close.reverse()) dispose();
            fs.rmSync(root, { recursive: true, force: true });
        }
    })();
}

export function locate(sites, location) {
    const site = pickActiveSiteForLocation(sites, location);
    const placement = site && resolveCurrentMapPlacement(site.document, location);
    return {
        siteId: site?.entryId ?? null, areaId: placement?.area?.id ?? null,
        assetId: placement?.interiorAsset?.id ?? null, unmatchedInterior: placement?.unmatchedInterior ?? null,
    };
}

export function footer(message) {
    const location = extractFooterLocation(message);
    return { location, segments: splitLocationSegments(location) };
}

export const field = location => '(Location: ' + location + ')';

const settingsMatrix = [
    ['sparse', {}, true],
    ['explicit', { enabled: true }, true],
    ['master-off', { enabled: false }, false],
    ['module-off', { syspromptModules: { dungeon_reality_and_hidden_mapping: false } }, false],
    ['unlocked-off', { customSyspromptLibrary: [{ origin: 'unlocked_base', baseTag: 'dungeon_reality_and_hidden_mapping', enabled: false }] }, false],
];

function* mutations(target, sibling) {
    const parts = target.parts;
    const loc = (...segments) => field(segments.join(', '));
    yield ['canonical', loc(...parts), 'accepted'];
    yield ['markdown', '***' + loc(...parts) + '***', 'accepted'];
    yield ['trailing-space', loc(...parts) + '  \n', 'accepted'];
    yield ['line-break', field(parts.join(',\n')), 'accepted'];
    yield ['different-case', loc(...parts.map(part => part.toLowerCase())), 'canonicalized'];
    yield ['missing-room', loc(...parts.slice(0, -1)), 'correction-required'];
    yield ['unknown-room', loc(...parts.slice(0, -1), 'Unmapped Chamber'), 'correction-required'];
    yield ['duplicate-room', loc(...parts, parts.at(-1)), 'flagged'];
    yield ['missing-field', 'No status footer.', 'flagged'];
    yield ['empty-field', '(Location: )', 'flagged'];
    yield ['malformed', loc(...parts).slice(0, -1), 'flagged'];
    yield ['conflicting-fields', loc(...sibling.parts) + '\n' + loc(...parts), 'flagged'];
    yield ['wrong-valid-room', loc(...sibling.parts), 'semantic-control'];
    const hostGateway = target.depth > 1 ? parts.at(-3) : '';
    const conjunction = /^(.*\band\s+the\s+)(.+)$/i.exec(hostGateway || '');
    const gatewayAlias = conjunction?.[2]?.trim() || '';
    if (gatewayAlias.split(/\s+/).filter(Boolean).length > 1) {
        yield ['host-gateway-full', loc(...parts.slice(0, -1), hostGateway), 'host-gateway-conflict'];
        yield ['host-gateway-alias', loc(...parts.slice(0, -1), gatewayAlias), 'host-gateway-conflict'];
    }
    yield ['reversed', loc(...[...parts].reverse()), 'flagged'];
    yield ['wrong-parent', loc(parts[0], 'Other Town', ...parts.slice(2)), 'flagged'];
    yield ['unknown-site', loc(...parts.slice(0, -2), 'Shadow Cathedral', parts.at(-1)), 'flagged'];
    yield ['exterior', loc(...parts.slice(0, -1), 'outside the ' + parts.at(-1)), 'flagged'];
    for (let i = 0; i < parts.length - 1; i++) {
        const short = parts.filter((_, index) => index !== i);
        const gateway = i >= 2 && i < parts.length - 2 && i % 2 === 0;
        yield ['omit-' + i, loc(...short), gateway ? 'canonicalized' : 'flagged'];
        yield ['omit-room-and-' + i, loc(...short.slice(0, -1)), 'flagged'];
        yield ['repeat-' + i, loc(...parts.slice(0, i), parts[i], ...parts.slice(i)), 'flagged'];
        for (let j = i + 1; j < parts.length - 1; j++) {
            yield ['omit-' + i + '-' + j, loc(...parts.filter((_, index) => index !== i && index !== j)), 'flagged'];
        }
    }
    for (const [label, change] of [
        ['en-dash', part => part.replaceAll('—', '–')],
        ['apostrophe', part => part.replaceAll('’', '\'')],
        ['adjective', part => 'Ancient ' + part],
        ['abbreviation', part => part.split(' ')[0]],
        ['without-article', part => part.replace(/^the /i, '')],
        ['comma', part => part + ', East'],
        ['slash', part => part + ' / East'],
        ['parentheses', part => part + ' (East)'],
        ['numeral', part => part + ' II #3'],
    ]) {
        const name = change(parts.at(-1));
        if (name !== parts.at(-1)) yield [label, loc(...parts.slice(0, -1), name), 'flagged'];
    }
}

export function runCorpus(fixture, emit, variant) {
    const { targets, scopedMaps } = fixture;
    for (const [key, target] of targets) {
        if (target.depth === 1) continue;
        const sibling = [...targets.values()].find(other => other.siteId === target.siteId && other.areaId !== target.areaId);
        if (!sibling) continue;
        for (const [mutation, raw, expected] of mutations(target, sibling)) {
            for (const [setting, settings, enabled] of settingsMatrix) {
                const active = isLocationMappingEnabled(settings);
                const inspection = active ? inspectMappedRoomFooter(scopedMaps, raw) : null;
                const repair = inspection?.repair;
                const decision = !active ? 'bypassed' : inspection?.decision === 'ambiguous-site' ? 'ambiguous'
                    : inspection?.decision === 'host-gateway-conflict' ? 'host-gateway-conflict'
                        : !repair ? 'accepted' : repair.namedRoom ? 'canonicalized' : 'correction-required';
                const final = repair?.namedRoom ? raw.slice(0, repair.start) + field([...repair.path, repair.namedRoom].join(', ')) + raw.slice(repair.end) : raw;
                const resolved = locate(scopedMaps, footer(final).location);
                const canonical = footer(final).location === target.canonical;
                const occupancy = resolved.siteId === target.siteId && resolved.areaId === target.areaId;
                const expectedDecision = !enabled ? 'bypassed' : expected;
                const passed = expectedDecision === 'semantic-control' ? !occupancy
                    : expectedDecision === 'flagged' ? ['correction-required', 'ambiguous', 'host-gateway-conflict'].includes(decision) || decision === 'canonicalized' && occupancy
                        : expectedDecision === decision && (expectedDecision !== 'canonicalized' || canonical && occupancy);
                emit({ type: 'mutation', variant, key, mutation, setting, target, raw, resolved, decision,
                    inspection: inspection?.decision, expectedDecision, canonical, occupancy, passed });
            }
        }
    }
}

export function runCanonicalControls(fixture, emit) {
    for (const [key, target] of fixture.targets) {
        const raw = field(target.canonical);
        const repair = mappedRoomRepair(fixture.scopedMaps, raw);
        const resolved = locate(fixture.scopedMaps, footer(raw).location);
        const occupancy = resolved.siteId === target.siteId && resolved.areaId === target.areaId;
        emit({ type: 'canonical-control', key, target, raw, resolved, occupancy,
            decision: repair ? 'correction-required' : 'unchanged', passed: occupancy && !repair });
    }
}
