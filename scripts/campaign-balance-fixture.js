/**
 * Disposable fixture builder for the campaign-balancing harness.
 *
 * Creates a fresh temporary SQLite environment, imports a world package
 * (with optional map variant adjustments), launches a chat scope, and
 * injects the party preset character sheets into the tracker memo.
 *
 * Pattern mirrors spatial-navigation-fixture.js but swaps the spatial
 * target graph for balance-relevant state (party sheets, map threat
 * assessments).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { importWorldLibrary, launchWorldLibrary } from '../src/multihog/world-library.js';
import { MULTIHOG_COMPONENTS, stateAuthorityForKey } from '../public/scripts/multihog/schema-registry.js';
import { worldForScenario, partyForScenario } from './campaign-balance-cases.js';
import { assessMapThreat, parseMemo } from './campaign-balance-metrics.js';

export function mapsFor(lore, chatId) {
    return lore.listMaps({ scopeId: chatId }).map(site => ({ ...site, siteRoot: site.document.site }));
}

export function balanceSnapshot(fixture) {
    const { state, lore, chatId } = fixture;
    const catalog = lore.catalog({ scopeId: chatId });
    const tracker = state.getComponent('campaign', chatId, 'tracker').value;
    const memo = tracker?.currentMemo || '';
    const parsed = parseMemo(memo);
    return {
        maps: mapsFor(lore, chatId),
        lore: catalog,
        scope: lore.getScopeState(chatId).value,
        tracker,
        memo,
        parsedMemo: parsed,
        combatActive: Boolean(parsed.combat),
    };
}

/**
 * Build a disposable fixture for a balance scenario.
 *
 * @param scenario - The scenario definition (party, variant, turns)
 * @param callback - Async callback receiving the fixture context
 */
export function balanceFixture(scenario, callback) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-balance-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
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

            // Import world with map variant applied
            const world = worldForScenario(scenario);
            const imported = importWorldLibrary(app, world, { mutationId: 'world-import' });
            const { chatId } = launchWorldLibrary({
                app, chats, lore, worldId: imported.world.id,
                expectedWorldRevision: imported.world.revision,
                ownerKey: 'dyno', name: world.title, mutationId: 'world-launch',
            });

            // Inject party preset into tracker memo
            const preset = partyForScenario(scenario);
            const tracker = state.getComponent('campaign', chatId, 'tracker');
            const existingMemo = String(tracker.value?.currentMemo || '').trim();
            const nextMemo = [preset.characterBlock, existingMemo].filter(Boolean).join('\n\n');
            state.commitComponent({
                scope: 'campaign',
                scopeId: chatId,
                component: 'tracker',
                expectedRevision: tracker.revision,
                mutationId: 'party-preset-' + scenario.party,
                operations: [
                    { type: 'set', path: 'currentMemo', value: nextMemo },
                    { type: 'set', path: 'playerCharacter', value: preset.playerCharacter },
                ],
            });

            // Build location target graph (same as spatial fixture)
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
                        areaId: area.id, siteId: stored.entryId, parts,
                        depth: parts.length >= 7 ? 3 : parts.length >= 5 ? 2 : 1,
                        canonical: parts.join(', '),
                        connections: area.connections.map(edge => edge.to),
                    });
                }
            }

            // Threat assessment for each map
            const threatAssessments = {};
            for (const location of world.locations) {
                if (location.map?.document) {
                    threatAssessments[location.key] = assessMapThreat(location.map.document);
                }
            }

            const commitSetting = (key, value) => {
                const component = stateAuthorityForKey(key.split('.')[0]);
                const scope = component === MULTIHOG_COMPONENTS.GLOBAL_CONFIG ? 'global' : 'campaign';
                const scopeId = scope === 'global' ? 'current' : chatId;
                state.commitComponent({
                    scope, scopeId, component,
                    expectedRevision: state.getComponent(scope, scopeId, component).revision,
                    mutationId: 'config-' + key,
                    operations: [{ type: 'set', path: key, value }],
                });
            };

            return await callback({
                root, directories, lore, chats, state, chatId,
                targets, scopedMaps, catalog, commitSetting,
                threatAssessments, partyPreset: preset, worldVariant: scenario.variant,
            });
        } finally {
            for (const dispose of close.reverse()) dispose();
            fs.rmSync(root, { recursive: true, force: true });
        }
    })();
}

/**
 * Seed initial chat messages placing the party at the scenario start.
 */
export function seededMessages(scenario, targets) {
    const startKey = scenario.turns?.[0]?.from || 'tristram/square';
    const target = targets.get(startKey);
    const canonical = target?.canonical || 'Khanduras, Tristram, Village Square';
    return [
        { name: 'Narrator', is_user: false,
          mes: 'You pause to take stock of your surroundings.\n\n(Location: ' + canonical + ')' },
    ];
}

export const field = location => '(Location: ' + location + ')';
