import { describe, expect, jest, test } from '@jest/globals';
import { composeLorebookAgentContext, lorebookVisibleContent, scopedActiveLoreIds,
    searchLorebookVisibleBodies, visibleLorebookCatalog } from '../src/multihog/lorebook-agent-context.js';
import { buildKeyringText } from '../public/scripts/extensions/multihog/src/state/lorebook-keyring.js';
import { locationReviewTargets, prepareLocationOverviews } from '../src/multihog/location-overview.js';

const catalog = [
    { id: 'NPC:1', category: 'NPC', label: 'Sera', keys: ['Captain Venn'], book: 'People' },
    { id: 'LOC:2', category: 'LOC', label: 'Old Ward', keys: ['Ward'], book: 'Places' },
    { id: 'NPC:3', category: 'NPC', label: 'Ivo', keys: ['Pilot'], book: 'People' },
    { id: 'WORLD:4', category: 'WORLD', label: 'Hidden seed', keys: ['Secret'], book: 'Renamed seed archive', isSkeleton: true },
];
function repository(content = {}) {
    return { readEntries: jest.fn(ids => ids.map(id => {
        const metadata = catalog.find(row => row.id === id);
        return { ...metadata, entry: { uid: Number(id.split(':')[1]), comment: metadata.label,
            content: content[id] || `Visible body of ${id}` } };
    })) };
}

describe('committed Lorebook Agent context', () => {
    test('a changed building can target a nested locality without guessing among duplicate names', () => {
        const locations = [
            { id: 'LOC:1', tier: 'T1', label: 'Karrow Vale' },
            { id: 'LOC:2', tier: 'T2', label: 'Karrow Ford', parentId: 'LOC:1', hasMap: true },
            { id: 'LOC:3', tier: 'T3', label: 'East District', parentId: 'LOC:2' },
            { id: 'LOC:4', tier: 'T3', label: 'Lantern Inn', parentId: 'LOC:3' },
            { id: 'LOC:5', tier: 'T3', label: 'Gatehouse', parentId: 'LOC:3' },
            { id: 'LOC:6', tier: 'T3', label: 'Gatehouse', parentId: 'LOC:2' },
        ].map(row => ({ ...row, category: 'LOC' }));
        const change = { id: 'LOC:2', areas: [{ id: 'gatehouse', name: 'Gatehouse' }], buildings: ['Lantern Inn'] };
        expect(locationReviewTargets(locations, [change], [])).toEqual(['LOC:2', 'LOC:1', 'LOC:4', 'LOC:3']);
        expect(locationReviewTargets(locations, [change], [{ id: 'LOC:6', hostEntryId: 'LOC:2', hostAreaId: 'gatehouse' }]))
            .toEqual(['LOC:2', 'LOC:1', 'LOC:6', 'LOC:4', 'LOC:3']);
    });
    test('permanent location edits require an inspected, revision-bound Overview and reject conflicting or protected text', () => {
        const row = { id: 'LOC:2', category: 'LOC', tier: 'T3', revision: 5,
            fields: [{ key: 'overview', value: 'A busy taproom.' }, { key: 'Secrets', value: 'Hidden cellar.' }] };
        const inspected = new Map([[row.id, row]]);
        const source = { kind: 'lorebook-pass', jobId: 'fire' };
        const item = { id: row.id, field: 'Overview', content: 'A roofless stone shell.', reason: 'The fire destroyed the roof.' };
        const prepare = (items, args = {}) => prepareLocationOverviews({ items, inspected, source, args });
        expect(prepare([item, item])).toEqual([{ op: 'setFields', id: row.id, patch: { overview: item.content },
            overviewReview: { expectedRevision: 5, reason: item.reason, source } }]);
        expect(prepare([{ ...item, content: 'A busy taproom.' }])).toEqual([]);
        expect(prepare([{ ...item, content: 'A ruined inn: only the cellar is intact.' }])).toHaveLength(1);
        for (const edit of [{ ...item, id: 'LOC:99' }, { ...item, field: 'Secrets' }, { ...item, content: '[MAP]{}[/MAP]' },
            { ...item, content: 'A ruin. Secrets: new treasure' }, { ...item, content: '[Day 2] A ruin.' }]) {
            expect(() => prepare([edit])).toThrow(expect.objectContaining({ code: 'LOREBOOK_AGENT_INVALID_ACTION' }));
        }
        expect(() => prepare([item, { ...item, content: 'A rebuilt inn.' }])).toThrow(/Conflicting Overview/);
        expect(() => prepare([item], { delete_ids: [row.id] })).toThrow(/cannot share a target/);
    });
    test('mixed books and misleading suffixes never hide ordinary canon or reveal seeds', () => {
        const ordinary = { id: 'NPC:5', book: 'World_Skeleton', label: 'Real captain', category: 'NPC', keys: ['Captain'] };
        const visible = visibleLorebookCatalog([...catalog, ordinary]);
        expect(visible.map(row => row.id)).toContain('NPC:5');
        expect(visible.map(row => row.id)).not.toContain('WORLD:4');
        expect(buildKeyringText([...catalog, ordinary])).toContain('NPC:5 | Real captain | Captain');
        expect(buildKeyringText([...catalog, ordinary])).not.toContain('Hidden seed');
    });
    test('active, keyword and pinned IDs form one scoped pool; every inactive entry stays in the catalog', () => {
        const visible = visibleLorebookCatalog(catalog);
        const scope = { activeRouterKeys: ['NPC:1', 'NPC:1', 'NPC:999'], keywordActivatedKeys: ['NPC:1'],
            pinnedRouterKeys: ['LOC:2', 'WORLD:4'] };
        const lore = repository();
        const before = structuredClone(scope);
        const result = composeLorebookAgentContext({ lore, catalog: visible, scope, settings: {}, messages: [] });
        expect(scopedActiveLoreIds(scope, visible)).toEqual(['NPC:1', 'LOC:2']);
        expect(lore.readEntries).toHaveBeenCalledTimes(1);
        expect(lore.readEntries).toHaveBeenCalledWith(['NPC:1', 'LOC:2']);
        expect(result.activeMemory).toContain('LOC:2');
        expect(result.activeMemory).not.toContain('NPC:1');
        expect(result.newlyActivated).toContain('NPC:1');
        expect(result.unpinnedCount).toBe(1);
        expect(buildKeyringText(catalog, result.activeIds)).toBe('[NPC]\nNPC:3 | Ivo | Pilot');
        expect(scope).toEqual(before);
    });

    test('structured entity fields format into visible active memory without private map leakage', () => {
        const result = composeLorebookAgentContext({
            lore: {
                readEntries: jest.fn(ids => ids.map(id => ({
                    id,
                    category: 'NPC',
                    entry: { uid: 1, comment: 'Sera', content: 'Chronicle entry.' },
                    fields: [{ key: 'Species', value: 'Human' }, { key: 'Personality', value: 'Guarded' }],
                }))),
            },
            catalog,
            scope: { activeRouterKeys: ['NPC:1'] },
            settings: {},
            messages: [],
        });
        expect(result.activeMemory).toContain('Species: Human');
        expect(result.activeMemory).toContain('Chronicle entry.');
        expect(lorebookVisibleContent('Chronicle entry.', [{ key: 'Species', value: 'Human' }]))
            .toBe('Species: Human\n\nChronicle entry.');
    });

    test('current PC mechanics, quests and time are read every pass without persistence seed stamps', () => {
        const settings = { currentMemo: '[TIME]Noon, Day 3[/TIME]\n[QUESTS]Find Sera.[/QUESTS]\n[CHARACTER]Equipped: new boots[/CHARACTER]' };
        const before = structuredClone(settings);
        const args = { lore: repository(), catalog: [], scope: {}, settings, messages: [] };
        expect(composeLorebookAgentContext(args).context).toContain('Equipped: new boots');
        settings.currentMemo = settings.currentMemo.replace('new boots', 'steel boots');
        const context = composeLorebookAgentContext(args).context;
        expect(context).toContain('steel boots');
        expect(context).toContain('Noon, Day 3');
        expect(context).toContain('Find Sera.');
        expect(Object.keys(settings)).toEqual(Object.keys(before));
    });

    test.each([false, true])('only an enabled current mapped root is excluded from the cap (enabled: %s)', enabled => {
        const map = { version: 3, site: 'Old Ward', kind: 'SETTLEMENT',
            areas: [{ id: 'square', name: 'Square', knowledge: 'KNOWN', geometry: ['Quiet.'], connections: [] }], assets: [] };
        const lore = {
            ...repository({ 'LOC:2': 'Public ward.' }),
            getMap: jest.fn(id => (id === 'LOC:2' ? { document: map } : null)),
        };
        const result = composeLorebookAgentContext({ lore, catalog,
            scope: { activeRouterKeys: ['NPC:1', 'LOC:2'] }, settings: { enabled },
            messages: [{ is_user: false, mes: 'The party enters.\n\n(Location: Malarkey :: Old Ward :: Square)' }] });
        expect(result.unpinnedCount).toBe(enabled ? 1 : 2);
        expect(result.context).toContain('Malarkey :: Old Ward :: Square');
        expect(result.context.includes('## MAPPED SITE')).toBe(enabled);
        expect(result.activeMemory).not.toContain('geometry');
        expect(result.activeMemory).toContain('Public ward.');
    });

    test('explicit body searches include structured fields and exclude out-of-scope rows and relational maps', () => {
        const lore = {
            readEntries: jest.fn(ids => ids.map(id => ({
                id,
                fields: [{ key: 'Overview', value: 'Historic river crossing.' }],
                entry: { uid: 2, comment: 'Old Ward', content: 'A café beside the river.' },
            }))),
            searchEntries: jest.fn(() => [{ id: 'LOC:2' }, { id: 'NPC:999' }]),
        };
        const visible = visibleLorebookCatalog(catalog);
        expect(searchLorebookVisibleBodies(lore, visible, 'hidden-coordinate')).toEqual([]);
        expect(searchLorebookVisibleBodies(lore, visible, 'caf')).toEqual([
            { id: 'LOC:2', label: 'Old Ward', excerpt: 'Historic river crossing.\n\nA café beside the river.' },
        ]);
        expect(lore.searchEntries).toHaveBeenLastCalledWith('caf', { bookNames: ['People', 'Places'], limit: 100 });
        expect(lore.readEntries).toHaveBeenLastCalledWith(['LOC:2']);
        expect(searchLorebookVisibleBodies(lore, visible, 'café')).toHaveLength(1);
        expect(searchLorebookVisibleBodies(lore, visible, 'crossing')).toHaveLength(1);
    });

    test('reference-only entries stay hidden from the Lorebook Agent catalog, keyring, active pool, count, and body search', () => {
        const refEntry = { id: 'WI:6', category: 'WI', label: 'Weapon Tables', keys: ['sunblade'], book: 'Reference', isReferenceOnly: true };
        const fullCatalog = [...catalog, refEntry];
        const visible = visibleLorebookCatalog(fullCatalog);
        expect(visible.map(row => row.id)).not.toContain('WI:6');
        expect(buildKeyringText(fullCatalog)).not.toContain('Weapon Tables');
        const lore = {
            readEntries: jest.fn(ids => ids.map(id => {
                const metadata = fullCatalog.find(row => row.id === id);
                return { ...metadata, entry: { uid: Number(id.split(':')[1]), comment: metadata.label, content: `Body of ${id}` } };
            })),
            searchEntries: jest.fn(() => [{ id: 'WI:6' }, { id: 'NPC:1' }]),
        };
        const scope = { activeRouterKeys: ['NPC:1', 'WI:6'], keywordActivatedKeys: ['WI:6'], pinnedRouterKeys: ['WI:6'] };
        const result = composeLorebookAgentContext({ lore, catalog: visible, scope, settings: {}, messages: [] });
        expect(result.activeIds).toEqual(['NPC:1']);
        expect(result.unpinnedCount).toBe(1);
        expect(result.activeMemory).not.toContain('WI:6');
        expect(result.newlyActivated).not.toContain('WI:6');
        expect(searchLorebookVisibleBodies(lore, visible, 'Body').map(hit => hit.id)).toEqual(['NPC:1']);
    });

    const runAncestryCase = worldMaps => {
        const treeCatalog = [
            { id: 'NPC:1', category: 'NPC', label: 'Sera', keys: ['Captain'], book: 'People' },
            { id: 'LOC:10', category: 'LOC', label: 'Ashvale', parentId: null, keys: ['Ashvale'], book: 'Places' },
            { id: 'LOC:11', category: 'LOC', label: 'Millbrook', parentId: 'LOC:10', keys: ['Millbrook'], book: 'Places' },
            { id: 'LOC:12', category: 'LOC', label: 'Old Inn', parentId: 'LOC:11', keys: ['Old Inn'], book: 'Places' },
            { id: 'LOC:13', category: 'LOC', label: 'Far Ridge', parentId: 'LOC:10', keys: ['Far Ridge'], book: 'Places' },
        ];
        const lore = {
            readEntries: jest.fn(ids => ids.map(id => {
                const metadata = treeCatalog.find(row => row.id === id);
                return { ...metadata, entry: { uid: Number(id.split(':')[1]), comment: metadata.label, content: `Body of ${id}` } };
            })),
        };
        const scope = { activeRouterKeys: ['NPC:1', 'LOC:11'], keywordActivatedKeys: ['LOC:12'] };
        const settings = { enabled: true, syspromptModules: { world_maps: worldMaps } };
        const messages = [{ is_user: false, mes: 'You enter the inn.\n\n(Location: Ashvale, Millbrook, Old Inn)' }];
        return { lore, treeCatalog, result: composeLorebookAgentContext({ lore, catalog: treeCatalog, scope, settings, messages }) };
    };

    test('current spatial ancestry is auto-active and exempt from the slot cap when World Maps is enabled', () => {
        const { lore, treeCatalog, result } = runAncestryCase(true);
        expect(lore.readEntries).toHaveBeenCalledTimes(1);
        expect(lore.readEntries).toHaveBeenCalledWith(['NPC:1', 'LOC:11', 'LOC:12', 'LOC:10']);
        expect(result.occupiedIds).toEqual(['LOC:12', 'LOC:11', 'LOC:10']);
        expect(result.activeIds).toEqual(['NPC:1', 'LOC:11', 'LOC:12', 'LOC:10']);
        expect(result.unpinnedCount).toBe(1);
        expect(result.activeMemory).toContain('LOC:10');
        expect(result.activeMemory).toContain('LOC:11');
        expect(result.activeMemory).toContain('LOC:12');
        expect(result.activeMemory).toContain('[CURRENT LOCATION — AUTO-ACTIVE]');
        expect(result.newlyActivated).not.toContain('LOC:12');
        expect(result.context).toContain('## CURRENT LOCATION ANCHORS');
        expect(buildKeyringText(treeCatalog, result.activeIds)).not.toContain('LOC:10');
        expect(buildKeyringText(treeCatalog, result.activeIds)).toContain('LOC:13');
    });

    test('current spatial ancestry is not auto-active when World Maps is disabled', () => {
        const { result } = runAncestryCase(false);
        expect(result.occupiedIds).toEqual([]);
        expect(result.activeIds).toEqual(['NPC:1', 'LOC:11', 'LOC:12']);
        expect(result.unpinnedCount).toBe(3);
        expect(result.activeMemory).not.toContain('LOC:10');
        expect(result.context).not.toContain('## CURRENT LOCATION ANCHORS');
    });

    test('[OPEN] footer activates the occupied T1 territory and injects open-country write-routing guidance', () => {
        const treeCatalog = [
            { id: 'LOC:10', category: 'LOC', label: 'Northern Lands', parentId: null, keys: ['Northern Lands'], book: 'Places' },
            { id: 'LOC:11', category: 'LOC', label: 'Karrow Ford', parentId: 'LOC:10', keys: ['Karrow Ford'], book: 'Places' },
        ];
        const lore = {
            readEntries: jest.fn(ids => ids.map(id => {
                const metadata = treeCatalog.find(row => row.id === id);
                return { ...metadata, entry: { uid: Number(id.split(':')[1]), comment: metadata.label, content: `Body of ${id}` } };
            })),
        };
        const scope = { activeRouterKeys: [], keywordActivatedKeys: [] };
        const settings = { enabled: true, syspromptModules: { world_maps: true } };
        const messages = [{ is_user: false, mes: 'You camp beside the road.\n\n*(Location: Northern Lands, [OPEN])*' }];
        const result = composeLorebookAgentContext({ lore, catalog: treeCatalog, scope, settings, messages });
        expect(result.occupiedIds).toEqual(['LOC:10']);
        expect(result.context).toContain('## CURRENT LOCATION ANCHORS');
        expect(result.context).toContain('open country ([OPEN])');
        expect(result.context).toContain('Never create a LOC record named "[OPEN]"');
    });
});
