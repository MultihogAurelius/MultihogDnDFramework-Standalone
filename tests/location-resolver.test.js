import { describe, expect, test } from '@jest/globals';
import { normalizeLocationPath } from '../public/scripts/multihog/location-path.js';
import { resolveCurrentLocationPath, formatLocationBreadcrumb } from '../public/scripts/extensions/multihog/location-resolver.js';
import {
    formatLocationFooterForDisplay,
    isOpenCountryLocation,
    isReservedLocationMarker,
    splitLocationSegments,
} from '../public/scripts/extensions/multihog/dungeon-reality.js';

describe('shared server/browser breadcrumb resolver', () => {
    test('imports and resolves without a browser, portrait runtime, or settings authority', () => {
        expect(typeof globalThis.SillyTavern).toBe('undefined');
        expect(normalizeLocationPath(' City:: Ward :: ')).toBe('City :: Ward');
        expect(normalizeLocationPath('')).toBe('');
        expect(normalizeLocationPath(null)).toBe('');
        expect(formatLocationBreadcrumb('City::Ward')).toBe('City › Ward');
    });
    test('retains exact, deepest suffix, and active leaf resolution without changing breadcrumbs', () => {
        const paths = ['City', 'City :: Ward', 'City :: Ward :: Court', 'Harbor :: Court'];
        expect(resolveCurrentLocationPath('City :: Ward :: Court', paths)).toBe('City :: Ward :: Court');
        expect(resolveCurrentLocationPath('City Ward Court', paths)).toBe('City :: Ward :: Court');
        expect(resolveCurrentLocationPath('Court', paths, { activeLocPaths: ['Harbor :: Court'] })).toBe('Harbor :: Court');
        expect(resolveCurrentLocationPath('Unknown Marsh', paths)).toBeNull();
        expect(resolveCurrentLocationPath('', paths)).toBeNull();
    });
    test('treats [OPEN] as a T1 open-country marker during resolution and renders it as Open Country', () => {
        const paths = ['Northern Lands', 'Northern Lands :: Karrow Ford'];
        expect(isOpenCountryLocation('Northern Lands, [OPEN]')).toBe(true);
        expect(isOpenCountryLocation('Northern Lands, [open]')).toBe(true);
        expect(isOpenCountryLocation('Northern Lands, Karrow Ford')).toBe(false);
        expect(isReservedLocationMarker('[OPEN]')).toBe(true);
        expect(isReservedLocationMarker('Karrow Ford')).toBe(false);
        expect(splitLocationSegments('Northern Lands, [OPEN]')).toEqual(['Northern Lands']);
        expect(resolveCurrentLocationPath('Northern Lands, [OPEN]', paths)).toBe('Northern Lands');
        expect(formatLocationFooterForDisplay('Northern Lands, [OPEN]')).toBe('Northern Lands › Open Country');
        expect(formatLocationBreadcrumb('Northern Lands', { openCountry: true })).toBe('Northern Lands › Open Country');
    });
});
