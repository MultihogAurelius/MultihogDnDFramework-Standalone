import { expect, test } from '@jest/globals';
import { createBlankWorldLibrary } from '../src/multihog/world-library-create.js';

test('blank world creation preserves counts, flavor, lore, and absolute starting time', () => {
    const world = createBlankWorldLibrary({ title: 'Author world', premise: 'A quiet realm.',
        time: 'Day 4, 06:30', regionCount: 2, sitesPerRegion: 2,
        mapFlavor: 'Salt marshes and bell towers.', lore: 'The tide remembers every oath.' });
    expect(world.locations).toHaveLength(6);
    expect(Object.keys(world.geography.sites)).toHaveLength(4);
    expect(world.simulation.clock).toEqual({ label: 'Day 4, 06:30', minutes: 3 * 1440 + 390 });
    const region = world.locations.find(location => location.key === 'region-1');
    expect(region.fields).toEqual(expect.arrayContaining([
        { key: 'Map flavor', value: 'Salt marshes and bell towers.' },
        { key: 'Author lore', value: 'The tide remembers every oath.' },
    ]));
    expect(world.simulation.campaignConfig.worldInstructions.campaign).toContain('Salt marshes and bell towers.');
    expect(world.simulation.campaignConfig.worldInstructions.campaign).toContain('The tide remembers every oath.');
});

test('blank world creation rejects invalid counts and oversized author notes', () => {
    expect(() => createBlankWorldLibrary({ title: 'Invalid', regionCount: 0 })).toThrow(expect.objectContaining({ code: 'INVALID_WORLD_CREATE' }));
    expect(() => createBlankWorldLibrary({ title: 'Invalid', sitesPerRegion: 9 })).toThrow(expect.objectContaining({ code: 'INVALID_WORLD_CREATE' }));
    expect(() => createBlankWorldLibrary({ title: 'Invalid', mapFlavor: 'x'.repeat(2001) })).toThrow(expect.objectContaining({ code: 'INVALID_WORLD_CREATE' }));
});
