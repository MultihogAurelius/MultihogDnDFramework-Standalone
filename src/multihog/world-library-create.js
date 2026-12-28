import crypto from 'node:crypto';
import { parseInWorldTime } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { validateWorldLibraryPackage } from '../../public/scripts/multihog/world-library-package.js';
import { MultihogStateError } from './errors.js';

function requiredText(value, label, maximum) {
    const text = String(value ?? '').trim();
    if (!text || text.length > maximum) {
        throw new MultihogStateError(`${label} is required and must be at most ${maximum} characters.`, 'INVALID_WORLD_NAME', 400);
    }
    return text;
}

function optionalText(value, label, maximum) {
    const text = String(value ?? '').trim();
    if (text.length > maximum) {
        throw new MultihogStateError(`${label} must be at most ${maximum} characters.`, 'INVALID_WORLD_CREATE', 400);
    }
    return text;
}

function count(value, fallback, maximum) {
    if (value === undefined) return fallback;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > maximum) {
        throw new MultihogStateError(`Choose a whole number from 1 to ${maximum}.`, 'INVALID_WORLD_CREATE', 400);
    }
    return number;
}

/**
 * Create a small, fully valid author world without a chat. The entry can be
 * reviewed, imported, exported, simulated, or launched like any other library world.
 */
export function createBlankWorldLibrary({ title, premise = '', time = 'Day 1, 08:00', regionCount = 1, sitesPerRegion = 1,
    mapFlavor = '', lore = '' } = {}) {
    const name = requiredText(title, 'World name', 120);
    const description = String(premise ?? '').trim();
    if (description.length > 8000) throw new MultihogStateError('Premise must be at most 8,000 characters.', 'INVALID_WORLD_CREATE', 400);
    const flavor = optionalText(mapFlavor, 'Map flavor', 2000);
    const loreNotes = optionalText(lore, 'Lore', 8000);
    const authorContext = [description, flavor && `Map flavor: ${flavor}`, loreNotes && `Author lore: ${loreNotes}`]
        .filter(Boolean).join('\n\n');
    const clockLabel = requiredText(time, 'Starting time', 80);
    const clockMinutes = parseInWorldTime(clockLabel);
    if (!Number.isSafeInteger(clockMinutes) || clockMinutes < 0 || /[\r\n[\]]/.test(clockLabel)) {
        throw new MultihogStateError('Choose a valid starting time.', 'INVALID_WORLD_CREATE', 400);
    }
    const regions = count(regionCount, 1, 4), sites = count(sitesPerRegion, 1, 8);
    const now = Date.now(), locations = [], territories = {}, placedSites = {}, instructions = {};
    for (let regionIndex = 0; regionIndex < regions; regionIndex++) {
        const regionKey = `region-${regionIndex + 1}`;
        const regionLabel = `Region ${regionIndex + 1}`;
        const x = regionIndex * 300;
        locations.push({
            key: regionKey, category: 'LOC', role: 'lore', label: regionLabel, parentKey: null,
            keywords: { primary: [regionLabel], secondary: [] },
            fields: [{ key: 'Overview', value: description || regionLabel },
                ...(flavor ? [{ key: 'Map flavor', value: flavor }] : []),
                ...(loreNotes ? [{ key: 'Author lore', value: loreNotes }] : [])],
            extra: { extensions: { locationTier: 'T1' } }, map: null,
        });
        territories[regionKey] = { x, y: 0, radius: 100, unit: 'km', state: regionIndex ? 'known' : 'visited' };
        for (let siteIndex = 0; siteIndex < sites; siteIndex++) {
            const siteKey = `site-${regionIndex + 1}-${siteIndex + 1}`;
            const siteLabel = `${regionLabel} · Site ${siteIndex + 1}`;
            const distance = 10 * (siteIndex + 1);
            locations.push({
                key: siteKey, category: 'LOC', role: 'lore', label: siteLabel, parentKey: regionKey,
                keywords: { primary: [siteLabel], secondary: [] },
                fields: [{ key: 'Overview', value: description || siteLabel }],
                extra: { extensions: { locationTier: 'T2' } }, map: null,
            });
            placedSites[siteKey] = {
                x: x + distance, y: 0, state: siteIndex ? 'known' : 'visited',
                placement: { relativeTo: regionKey, distance, bearing: 90, unit: 'km' },
            };
            instructions[siteKey] = { premise: description || siteLabel };
        }
    }
    const world = {
        format: 'multihog-world-library', version: 1, id: crypto.randomUUID(), revision: 1,
        title: name, createdAt: now, updatedAt: now,
        geography: { worldId: crypto.randomUUID(), initialized: true, territories, sites: placedSites, routes: [] },
        locations,
        simulation: {
            clock: { label: clockLabel, minutes: clockMinutes },
            scheduler: { mapEvolutionEnabled: true, mapEvolutionIntervalHours: 8, mapEvolutionTickScope: 'all', mapEvolutionTickCount: 1 },
            map: { mapEvolutionJourneys: [], mapEvolutionSelectedSiteIds: [] },
            campaignConfig: {
                worldInstructions: { campaign: authorContext, sites: instructions },
                syspromptModules: { world_maps: true, dungeon_reality_and_hidden_mapping: true },
            },
        },
    };
    return validateWorldLibraryPackage(world);
}
