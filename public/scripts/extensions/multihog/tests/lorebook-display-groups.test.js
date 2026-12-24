import { describe, expect, it } from 'vitest';
import { groupLorebookManifest, stockLorebookCategory } from '../src/ui/panel/lorebook-display-groups.js';

describe('Lorebook Agent display groups', () => {
    it('groups renamed and branched books by normalized categories without duplicate empty action headers', () => {
        const rows = [{ id: 'NPC:1', category: 'NPC', book: 'Old_NPCs (Branch #2)' },
            { id: 'LOC:2', category: 'LOC', book: 'Completely renamed atlas' }, { id: 'FAC:3', category: 'FAC', book: 'Friends and foes' }];
        const groups = groupLorebookManifest(rows, { ensureNpcs: true, ensureLocations: true });
        expect(groups.map(group => group.displayName)).toEqual(['NPCs', 'Locations', 'Factions']);
        expect(groups[0].items).toEqual([rows[0]]); expect(groups[0].bookName).toBe('Old_NPCs (Branch #2)');
    });
    it('does not infer a category from an immutable prefix or a misleading book label', () => {
        const rows = [{ id: 'NPC:1', category: 'LOC', book: 'Old_NPCs' }, { id: 'NOTE:2', category: 'NOTE', book: 'Notes_NPCs' }];
        const groups = groupLorebookManifest(rows);
        expect(groups.map(group => group.key)).toEqual(['stock:Locations', 'book:Notes_NPCs']);
    });
    it('groups WI and Lore entries under the stock Lore header even with collision suffixes', () => {
        const rows = [
            { id: 'WI:1', category: 'WI', book: 'Lore (8)' },
            { id: 'WI:2', category: 'WI', book: 'Game_Master_2026_Lore (2)' },
            { id: 'WI:3', book: 'Game_Master_2026_Lore' },
        ];
        const groups = groupLorebookManifest(rows, { prefix: 'Game_Master_2026' });
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({ key: 'stock:Lore', displayName: 'Lore' });
        expect(groups[0].items).toEqual(rows);
    });
    it('hides tagged seeds but retains ordinary records in misleadingly named books', () => {
        const ordinary = { id: 'NPC:1', book: 'Ordinary_Skeleton' };
        const groups = groupLorebookManifest([ordinary, { id: 'LOC:2', book: 'Renamed', isSkeleton: true }]);
        expect(groups).toHaveLength(1);
        expect(groups[0].items).toEqual([ordinary]);
    });
    it.each([
        ['Game_Master_2026_09_03_04h13m43s820ms_NPCs', 'NPCs'],
        ['Game_Master_2026_09_03_04h13m43s820ms_Locations', 'Locations'],
        ['anything_Quests', 'Quests'], ['anything_Factions', 'Factions'],
        ['anything_Events', 'Events'], ['anything_World', 'World'],
    ])('maps %s to %s without knowing its prefix', (book, category) => {
        expect(stockLorebookCategory(book)).toBe(category);
    });

    it('absorbs prefixed and unprefixed stock books while preserving real book identity on rows', () => {
        const rows = [
            { id: 'LOC:1', book: 'Game_Master_2026_Locations' },
            { id: 'LOC:2', book: 'Locations' },
            { id: 'EVENT:3', book: 'Game_Master_2026_Events' },
            { id: 'WI:4', book: 'Custom_Archive' },
        ];
        const groups = groupLorebookManifest(rows);
        expect(groups.map(group => group.displayName)).toEqual(['Locations', 'Events & Threads', 'Custom_Archive']);
        expect(groups.find(group => group.key === 'stock:Events')?.items).toEqual([rows[2]]);
        expect(groups[0].items).toEqual(rows.slice(0, 2));
        expect(groups[0].bookName).toBe('Game_Master_2026_Locations');
        expect(groups[0].items.map(item => item.book)).toEqual(['Game_Master_2026_Locations', 'Locations']);
    });

    it('creates empty action headers using the active creation prefix', () => {
        const groups = groupLorebookManifest([], {
            prefix: 'Game_Master_2026', ensureNpcs: true, ensureLocations: true,
        });
        expect(groups).toEqual([
            expect.objectContaining({ bookName: 'Game_Master_2026_NPCs', displayName: 'NPCs', items: [] }),
            expect.objectContaining({ bookName: 'Game_Master_2026_Locations', displayName: 'Locations', items: [] }),
        ]);
    });

    it('does not misclassify custom names that merely contain a category word', () => {
        expect(stockLorebookCategory('Events_Archive')).toBeNull();
        expect(stockLorebookCategory('MyLocationsNotes')).toBeNull();
    });

    it('groups legacy SITUATION entries gracefully without re-enabling stock SITUATION', () => {
        expect(stockLorebookCategory('Campaign_Situations')).toBeNull();
        const rows = [
            { id: 'SITUATION:1', category: 'SITUATION', book: 'Campaign_Situations', label: 'Vault Signal' },
            { id: 'WI:2', book: 'Legacy_Situations', label: 'Old Situation Note' },
            { id: 'EVENT:3', category: 'EVENT', book: 'Campaign_Events', label: 'River Flood' },
        ];
        const groups = groupLorebookManifest(rows);
        const legacy = groups.find(group => group.key === 'legacy:Situations');
        expect(legacy).toMatchObject({
            key: 'legacy:Situations',
            displayName: 'Situations (Legacy)',
            legacy: true,
        });
        expect(legacy.items).toEqual(rows.slice(0, 2));
        expect(groups.find(group => group.key === 'stock:Events')?.displayName).toBe('Events & Threads');
    });
});
