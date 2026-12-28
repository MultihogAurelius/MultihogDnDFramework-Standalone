import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { LorebookRepository } from '../src/lorebooks/repository.js';
import { mapStoreDivergence, readStoredMap, upgradeEmbeddedMaps, writeStoredMap } from '../src/lorebooks/map-store.js';
import { normalizeDungeonMapDocument, applyDungeonMapTransaction, projectDungeonMapForPlayer } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { changeLoreHistory } from './lore-history-intent.js';

const dungeon = (site = 'Abbey Undercroft') => ({
    version: 3,
    site,
    kind: 'DUNGEON',
    threat: 'HIGH',
    areas: [
        { id: 'landing', name: 'Cellar Landing', knowledge: 'VISITED', geometry: ['Narrow stair.', 'Damp walls.'],
            connections: [{ to: 'passage', state: 'OPEN', detail: 'Oak door.' }] },
        { id: 'passage', name: 'Crypt Passage', knowledge: 'UNREVEALED', geometry: ['Barrel vault.'],
            connections: [{ to: 'landing', state: 'OPEN', detail: 'Oak door.' }] },
    ],
    assets: [
        { id: 'ghoul', kind: 'CREATURE', name: 'Crypt Ghoul', location: 'passage', state: 'ACTIVE',
            knowledge: 'UNREVEALED', detail: 'Behind the arch.', origin: 'INITIAL_MAP', behavior: 'Lurks', faction: 'Dead' },
        { id: 'pack', kind: 'GROUP', name: 'Crawling Pack', location: 'passage', state: 'ACTIVE',
            knowledge: 'SUSPECTED', detail: 'Alcove.', origin: 'INITIAL_MAP', count: 6, route: ['passage', 'landing'] },
    ],
});

describe('relational map storage', () => {
    let root;
    let repository;
    const commit = (operations, extra = {}) => repository.commitEntries({
        scopeId: 'campaign-a', mutationId: crypto.randomUUID(), operations, ...extra,
    });
    const createLocation = (label = 'Abbey Undercroft', map = dungeon(label)) => commit([{
        op: 'create', book: 'Campaign_Locations', category: 'LOC', label, keys: [label],
        fields: { Overview: 'A mapped site.' }, content: '', ...(map ? { map: { document: map } } : {}),
    }]).created[0].id;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-maps-'));
        repository = new LorebookRepository(root, { importExisting: false });
    });

    afterEach(() => {
        repository?.close();
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('round-trips the normalized document losslessly, including unknown asset fields', () => {
        const id = createLocation();
        const stored = repository.getMap(id);
        expect(stored.document).toEqual(normalizeDungeonMapDocument(dungeon(), 'Abbey Undercroft'));
        expect(stored.document.assets[0]).toMatchObject({ behavior: 'Lurks', faction: 'Dead' });
        expect(stored.document.assets[1]).toMatchObject({ count: 6, route: ['passage', 'landing'] });
        expect(stored).toMatchObject({ id, label: 'Abbey Undercroft', category: 'LOC' });
    });

    test('backs up an existing map before adding nullable layout coordinates', () => {
        const id = createLocation();
        const before = repository.getMap(id).document;
        repository.database.exec('ALTER TABLE map_areas DROP COLUMN layout_y; ALTER TABLE map_areas DROP COLUMN layout_x');
        repository.close();
        repository = new LorebookRepository(root);
        const copy = new DatabaseSync(path.join(root, 'backups', 'user-state', 'pre-map-layout.sqlite3'), { readOnly: true });
        try {
            expect(copy.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
            expect(copy.prepare('PRAGMA table_info(map_areas)').all().map(row => row.name)).not.toContain('layout_x');
            expect(copy.prepare('SELECT count(*) AS n FROM map_areas').get().n).toBe(before.areas.length);
        } finally {
            copy.close();
        }
        expect(repository.getMap(id).document).toEqual(before);
    });

    test('backs up a pre-memory database before upgrading and keeps the original player view', () => {
        const id = createLocation();
        const before = repository.getMap(id).document;
        repository.database.exec('ALTER TABLE map_sites DROP COLUMN player_memory_json');
        repository.close();
        repository = new LorebookRepository(root);
        const copy = new DatabaseSync(path.join(root, 'backups', 'user-state', 'pre-map-memory.sqlite3'), { readOnly: true });
        try {
            expect(copy.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
            expect(copy.prepare('PRAGMA table_info(map_sites)').all().map(row => row.name)).not.toContain('player_memory_json');
            expect(copy.prepare('SELECT site FROM map_sites').get().site).toBe(before.site);
        } finally {
            copy.close();
        }
        expect(repository.database.prepare('SELECT player_memory_json FROM map_sites').get().player_memory_json).toBeNull();
        expect(projectDungeonMapForPlayer(repository.getMap(id).document)).toEqual(normalizeDungeonMapDocument(before));
    });

    test('persists differing player observations atomically with live map state', () => {
        const id = createLocation();
        const before = repository.getMap(id).document;
        const changed = applyDungeonMapTransaction(before, {
            operation_id: 'hidden-shift',
            operations: [{ op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'pack', count: 3, cause: 'Some left duty.' }],
        });
        expect(changed.ok).toBe(true);
        commit([{ op: 'setMap', id, document: changed.document }]);
        repository.close();
        repository = new LorebookRepository(root);
        const after = repository.getMap(id).document;
        expect(after.assets.find(asset => asset.id === 'pack').count).toBe(3);
        expect(projectDungeonMapForPlayer(after).assets.find(asset => asset.id === 'pack').count).toBe(6);
        changeLoreHistory(repository, 'undo', 'campaign-a');
        expect(repository.getMap(id).document).toEqual(before);
        changeLoreHistory(repository, 'redo', 'campaign-a');
        expect(repository.getMap(id).document).toEqual(after);
    });

    test('map data never appears in entry text, catalog roles or search excerpts', () => {
        const id = createLocation();
        const [row] = repository.readEntries([id]);
        expect(row.hasMap).toBe(true);
        expect(row.entry.content).not.toMatch(/\[\/?MAP\]|areas|assets|ghoul/i);
        expect(repository.catalog({ scopeId: 'campaign-a' })[0]).toMatchObject({ id, hasMap: true });
        expect(repository.searchEntries('ghoul', { scopeId: 'campaign-a' })).toEqual([]);
        expect(repository.getBook('Campaign_Locations').entries[0].content).not.toMatch(/MAP|ghoul/);
    });

    test('database constraints reject impossible maps', () => {
        const id = createLocation();
        const rowId = repository.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(id).id;
        const hostedSettlement = { ...dungeon('Hostile Town'), kind: 'SETTLEMENT', hostSite: 'Elsewhere', hostBrief: 'Inside.' };
        expect(() => writeStoredMap(repository.database, rowId, hostedSettlement)).toThrow(/CHECK/);
        // A failed write inside the caller's transaction leaves the old map readable after rollback.
        repository.database.exec('BEGIN');
        try { writeStoredMap(repository.database, rowId, hostedSettlement); } catch { /* expected */ }
        repository.database.exec('ROLLBACK');
        expect(readStoredMap(repository.database, rowId).document.site).toBe('Abbey Undercroft');
        expect(() => repository.database.prepare(`INSERT INTO map_connections(entry_id, from_area, ordinal, to_area, state)
            VALUES (?, 'landing', 5, 'missing-area', 'OPEN')`).run(rowId)).toThrow(/FOREIGN KEY/);
    });

    test('only Location entries own maps', () => {
        const npc = commit([{ op: 'create', book: 'Campaign_NPCs', category: 'NPC', label: 'Sera', content: 'A guard.' }]).created[0].id;
        expect(() => commit([{ op: 'setMap', id: npc, document: dungeon() }])).toThrow(/Location/);
        expect(repository.getMap(npc)).toBeNull();
    });

    test('setMap and removeMap bump revisions, keep the ledger, and undo/redo restore rows exactly', () => {
        const id = createLocation();
        const before = repository.getMap(id);
        const changed = structuredClone(before.document);
        changed.assets[0].state = 'DESTROYED';
        commit([{ op: 'setMap', id, document: changed, operationIds: [{ id: 'op-1', signature: 'abc' }] }]);
        const after = repository.getMap(id);
        expect(after.document.assets[0].state).toBe('DESTROYED');
        expect(after.operationIds).toEqual([{ id: 'op-1', signature: 'abc' }]);
        expect(after.entryRevision).toBeGreaterThan(before.entryRevision);

        // Omitting the ledger keeps it.
        commit([{ op: 'setMap', id, document: changed }]);
        expect(repository.getMap(id).operationIds).toEqual([{ id: 'op-1', signature: 'abc' }]);

        changeLoreHistory(repository, 'undo', 'campaign-a');
        expect(repository.getMap(id).document.assets[0].state).toBe('DESTROYED');
        changeLoreHistory(repository, 'undo', 'campaign-a');
        expect(repository.getMap(id).document).toEqual(before.document);
        expect(repository.getMap(id).operationIds).toEqual([]);
        changeLoreHistory(repository, 'redo', 'campaign-a');
        expect(repository.getMap(id).document.assets[0].state).toBe('DESTROYED');

        commit([{ op: 'removeMap', id }]);
        expect(repository.getMap(id)).toBeNull();
        expect(repository.catalog({ scopeId: 'campaign-a' })[0].hasMap).toBe(false);
        changeLoreHistory(repository, 'undo', 'campaign-a');
        expect(repository.getMap(id).document.assets[0].state).toBe('DESTROYED');
    });

    test('undoing creation and redoing it removes and restores the whole map', () => {
        const id = createLocation();
        changeLoreHistory(repository, 'undo', 'campaign-a');
        expect(repository.database.prepare('SELECT count(*) n FROM map_sites').get().n).toBe(0);
        expect(repository.database.prepare('SELECT count(*) n FROM map_assets').get().n).toBe(0);
        changeLoreHistory(repository, 'redo', 'campaign-a');
        expect(repository.getMap(id).document.areas).toHaveLength(2);
    });

    test('deleting an entry cascades its map and never leaves orphan rows', () => {
        const id = createLocation();
        commit([{ op: 'delete', id }]);
        for (const table of ['map_sites', 'map_areas', 'map_connections', 'map_assets']) {
            expect(repository.database.prepare(`SELECT count(*) n FROM ${table}`).get().n).toBe(0);
        }
    });

    test('maps are scoped: each scope lists only its own books', () => {
        const a = createLocation('Abbey Undercroft');
        repository.commitEntries({ scopeId: 'campaign-b', mutationId: crypto.randomUUID(), operations: [{
            op: 'create', book: 'Other_Locations', category: 'LOC', label: 'Sunken Vault', content: 'x',
            map: { document: dungeon('Sunken Vault') } }] });
        expect(repository.listMaps({ scopeId: 'campaign-a' }).map(map => map.id)).toEqual([a]);
        expect(repository.listMaps({ scopeId: 'campaign-b' })).toHaveLength(1);
        expect(repository.listMaps({ scopeId: 'campaign-b' })[0].document.site).toBe('Sunken Vault');
        expect(repository.listMaps({ scopeId: 'nobody' })).toEqual([]);
    });

    test('a copied entry does not duplicate its map', () => {
        const id = createLocation();
        const copied = repository.moveEntry({ id, targetBook: 'Copies', copy: true });
        expect(repository.getMap(copied.id)).toBeNull();
        expect(repository.getMap(id)).not.toBeNull();
    });

    test('startup upgrade moves embedded [MAP] text into rows and reports unparsable maps', () => {
        const embedded = JSON.stringify(dungeon('Old Crypt'), null, 2);
        const book = repository.replaceBook('Legacy_Locations', { entries: {
            0: { comment: 'Old Crypt', content: `Old crypt chronicle.\n\n[MAP]\n${embedded}\n[/MAP]`,
                extensions: { rpgCategory: 'LOC', multihogDungeonMapOperationIds: ['legacy-op'] } },
            1: { comment: 'Lore note', content: 'The [MAP] tag is just text here.', extensions: { rpgCategory: 'WORLD' } },
            2: { comment: 'Plain location', content: 'No map at all.', extensions: { rpgCategory: 'LOC' } },
        } }, { scopeId: 'legacy' });
        const [mapped, note] = [0, 1].map(uid => book.data.entries[uid].extensions.multihogStableId);
        // replaceBook stored literal text; reopening runs the one-time upgrade.
        repository.close();
        repository = new LorebookRepository(root, { importExisting: false });
        expect(repository.getMap(mapped).document.site).toBe('Old Crypt');
        expect(repository.getMap(mapped).operationIds).toEqual(['legacy-op']);
        const [row] = repository.readEntries([mapped]);
        expect(row.entry.content).toBe('Old crypt chronicle.');
        expect(row.entry.extensions.multihogDungeonMapOperationIds).toBeUndefined();
        expect(repository.readEntries([note])[0].entry.content).toBe('The [MAP] tag is just text here.');
        expect(repository.getMap(note)).toBeNull();
        expect(repository.database.prepare('SELECT count(*) n FROM map_sites').get().n).toBe(1);
        // Running it again changes nothing.
        expect(upgradeEmbeddedMaps(repository.database)).toEqual({ upgraded: 0, issues: [] });
    });

    test('raw map envelopes retain unknown fields for generated, noncanonical and colliding IDs', () => {
        const id = createLocation('Raw envelope', null);
        const raw = {
            version: 3, site: 'Raw envelope', kind: 'DUNGEON', extensionDocument: { keep: true },
            areas: [
                { name: 'North Room', features: ['north'], extensionArea: 'generated',
                    connections: [{ to: 'missing', extensionConnection: 'discard-invalid' },
                        { to: 'South Room', extensionConnection: 'keep-valid' }] },
                { id: 'South Room', name: 'South Room', connections: [] },
                { id: 'same id', name: 'First', extensionArea: 'first-collision' },
                { id: 'same id', name: 'Second', extensionArea: 'second-collision' },
            ],
            assets: [
                { id: 'child', name: 'Child', kind: 'OBJECT', location: 'House.ID', extensionAsset: 'child' },
                { id: 'House.ID', name: 'House', kind: 'BUILDING', location: 'north-room', extensionAsset: 'house' },
            ],
        };
        commit([{ op: 'setMap', id, document: raw }]);
        const stored = repository.getMap(id).document;
        expect(stored.extensionDocument).toEqual({ keep: true });
        expect(stored.areas[0].extensionArea).toBe('generated');
        expect(stored.areas[0].features).toEqual(['north']);
        expect(stored.areas[0].connections).toHaveLength(1);
        expect(stored.areas[0].connections[0]).toMatchObject({ to: 'south-room', extensionConnection: 'keep-valid' });
        expect(stored.areas[2].extensionArea).toBe('first-collision');
        expect(stored.areas[3].extensionArea).toBe('second-collision');
        expect(stored.assets[0].location).toBe('house-id');
        expect(stored.assets[0].extensionAsset).toBe('child');
        expect(stored.assets[1].extensionAsset).toBe('house');
        expect(mapStoreDivergence(repository.database, repository.database.prepare('SELECT id FROM entries WHERE public_id=?').get(id).id)).toEqual([]);
    });

    test('explicit unplaced asset locations remain null through storage round trips', () => {
        const id = createLocation('Unplaced assets', null);
        const document = {
            version: 3, site: 'Unplaced assets', kind: 'DUNGEON',
            areas: [{ id: 'room', name: 'Room', knowledge: 'UNREVEALED', geometry: [], connections: [] }],
            assets: [
                { id: 'departed', name: 'Departed', kind: 'CREATURE', location: null, state: 'LEFT', knowledge: 'UNREVEALED', detail: '' },
                { id: 'removed', name: 'Removed', kind: 'OBJECT', location: null, state: 'REMOVED', knowledge: 'UNREVEALED', detail: '' },
            ],
        };
        commit([{ op: 'setMap', id, document }]);
        const stored = repository.getMap(id).document;
        expect(stored.assets.map(asset => asset.location)).toEqual([null, null]);
        expect(mapStoreDivergence(repository.database, repository.database.prepare('SELECT id FROM entries WHERE public_id=?').get(id).id)).toEqual([]);
    });

    test('forward asset references and canonical normalized IDs resolve without reordering records', () => {
        const id = createLocation('Forward references', null);
        const document = {
            version: 3, site: 'Forward references', kind: 'DUNGEON',
            areas: [{ id: 'room', name: 'Room', knowledge: 'KNOWN', geometry: [], connections: [] }],
            assets: [
                { id: 'child', name: 'Child', kind: 'OBJECT', location: 'House.ID', state: 'ACTIVE', knowledge: 'KNOWN', detail: '' },
                { id: 'House.ID', name: 'House', kind: 'BUILDING', location: 'room', state: 'ACTIVE', knowledge: 'KNOWN', detail: '' },
                { id: 'canonical-child', name: 'Canonical child', kind: 'OBJECT', location: 'house-id', state: 'ACTIVE', knowledge: 'KNOWN', detail: '' },
            ],
        };
        commit([{ op: 'setMap', id, document }]);
        const stored = repository.getMap(id).document;
        expect(stored.assets.map(asset => asset.id)).toEqual(['child', 'house-id', 'canonical-child']);
        expect(stored.assets[0].location).toBe('house-id');
        expect(stored.assets[2].location).toBe('house-id');
    });

    test('startup upgrade handles extension-only legacy maps and leaves malformed embedded maps untouched', () => {
        repository.replaceBook('Legacy_Locations', { entries: {} });
        const bookId = repository.database.prepare("SELECT id FROM lorebooks WHERE name='Legacy_Locations'").get().id;
        const insert = repository.database.prepare(`INSERT INTO entries(public_id, id_prefix, lorebook_id, uid, category, role,
            label, normalized_label, content, search_keywords, search_fields, extra_json, revision, created_at, updated_at)
            VALUES (?, 'LOC', ?, ?, 'LOC', 'lore', ?, ?, ?, '', '', ?, 1, 0, 0)`);
        const extensionMap = {
            site: 'Legacy Extension', kind: 'DUNGEON', extensionDocument: 'keep-extension',
            areas: [{ id: 'reliquary', name: 'Reliquary', knowledge: 'UNREVEALED', geometry: ['Cold stairs.'], extensionArea: 'keep-area', connections: [] }],
            assets: [],
        };
        insert.run('legacy-extension', bookId, 0, 'Legacy Extension', 'legacy extension', 'A chronicle.',
            JSON.stringify({ extensions: { multihogDungeonMap: extensionMap,
                multihogDungeonMapOperationIds: ['legacy-op'], otherExtension: 'keep' } }));
        insert.run('legacy-malformed', bookId, 1, 'Legacy Malformed', 'legacy malformed',
            'Before\n[MAP]\n{ not valid JSON }\n[/MAP]\nAfter', JSON.stringify({ extensions: { rpgCategory: 'LOC' } }));
        repository.close();
        repository = new LorebookRepository(root, { importExisting: false });
        const mapped = repository.getMap('legacy-extension');
        expect(mapped.document.site).toBe('Legacy Extension');
        expect(mapped.document.extensionDocument).toBe('keep-extension');
        expect(mapped.document.areas[0].extensionArea).toBe('keep-area');
        expect(mapped.operationIds).toEqual(['legacy-op']);
        const [entry] = repository.readEntries(['legacy-extension']);
        expect(entry.entry.content).toBe('A chronicle.');
        expect(entry.entry.extensions.multihogDungeonMap).toBeUndefined();
        expect(entry.entry.extensions.multihogDungeonMapOperationIds).toBeUndefined();
        expect(entry.entry.extensions.otherExtension).toBe('keep');
        expect(repository.getMap('legacy-malformed')).toBeNull();
        expect(repository.readEntries(['legacy-malformed'])[0].entry.content).toContain('{ not valid JSON }');
        const issues = JSON.parse(repository.database.prepare("SELECT value FROM lorebook_metadata WHERE key='map-upgrade-issues'").get().value);
        expect(issues).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'legacy-malformed' })]));
    });

    test.each(['layout_x', 'layout_y'])('backs up and restores a database missing only %s', column => {
        const id = createLocation(`Missing ${column}`);
        const before = repository.getMap(id).document;
        repository.database.exec(`ALTER TABLE map_areas DROP COLUMN ${column}`);
        repository.close();
        repository = new LorebookRepository(root);
        const columns = repository.database.prepare('PRAGMA table_info(map_areas)').all().map(row => row.name);
        expect(columns).toContain('layout_x');
        expect(columns).toContain('layout_y');
        expect(repository.getMap(id).document).toEqual(before);
        const copy = new DatabaseSync(path.join(root, 'backups', 'user-state', 'pre-map-layout.sqlite3'), { readOnly: true });
        try { expect(copy.prepare('PRAGMA quick_check').get().quick_check).toBe('ok'); }
        finally { copy.close(); }
    });

    test('setMap without explicit hosting preserves existing host_entry_id and host_area_id', () => {
        const parentId = createLocation('Oakhaven Hamlet');
        const parentDoc = {
            version: 3, site: 'Oakhaven Hamlet', kind: 'SETTLEMENT',
            areas: [
                { id: 'square', name: 'Square', knowledge: 'KNOWN', geometry: ['Cobbles.'], connections: [{ to: 'chapel', state: 'OPEN', detail: '' }] },
                { id: 'chapel', name: 'Chapel', knowledge: 'KNOWN', geometry: ['Stone chapel.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
            ],
            assets: [
                { id: 'trapdoor', kind: 'SUBDUNGEON', name: 'Old Altar Hatch', location: 'chapel', state: 'INTACT', knowledge: 'KNOWN', detail: 'Leads down.' },
            ],
        };
        commit([{ op: 'setMap', id: parentId, document: parentDoc }]);

        const childDoc = {
            version: 3, site: 'Cathedral Undercroft', kind: 'DUNGEON',
            hostSite: 'Oakhaven Hamlet', hostBrief: 'Old altar hatch.',
            areas: [{ id: 'crypt-landing', name: 'Crypt Landing', knowledge: 'UNREVEALED', geometry: ['Cold stairs.'], connections: [] }],
            assets: [],
        };
        const childId = commit([{
            op: 'create', book: 'Campaign_Locations', category: 'LOC', label: 'Cathedral Undercroft', content: 'A crypt.',
            map: { document: childDoc, hosting: { hostEntryId: parentId, hostAreaId: 'chapel' } },
        }]).created[0].id;
        expect(repository.getMap(childId)).toMatchObject({ hostEntryId: parentId, hostAreaId: 'chapel' });

        // Rewriting the child map without passing hosting must preserve both FK columns
        // even though the parent's SUBDUNGEON asset is named "Old Altar Hatch", not "Cathedral Undercroft".
        const updatedChild = structuredClone(repository.getMap(childId).document);
        updatedChild.areas[0].geometry.push('Damp moss clings to the treads.');
        commit([{ op: 'setMap', id: childId, document: updatedChild }]);
        expect(repository.getMap(childId)).toMatchObject({ hostEntryId: parentId, hostAreaId: 'chapel' });
    });
});
