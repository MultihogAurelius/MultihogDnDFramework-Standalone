import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    buildWorldProgressionLocationDossiers,
    extractWorldReportForLocation,
    normalizeWorldReportMetadata,
    selectPendingWorldReportsForLocation,
    selectWorldProgressionLocations,
    stampLocationAdvancement,
    WORLD_REPORT_METADATA_KEY,
} from '../world-progression-lib.js';
import { composeWorldProgressionSystemPrompt, DEFAULT_WORLD_PROGRESSION_SYSTEM_PROMPT } from '../world-progression-prompt.js';

const sites = ['Morrowfen', 'Glassmere'].map(siteRoot => ({
    siteRoot, document: { kind: 'SETTLEMENT', assets: siteRoot === 'Morrowfen' ? [{ name: 'Docks' }] : [] },
}));

const books = {
    Campaign_LOC: {
        entries: {
            1: {
                comment: 'Morrowfen',
                extensions: { rpgCategory: 'LOC' },
                key: ['morrowfen'],
                content: `A tidal trade town governed by competing ward councils.
[MAP]
{"version":3,"site":"Morrowfen","assets":[{"id":"harbor-watch"}]}
[/MAP]`,
            },
            2: {
                comment: 'Morrowfen :: Docks',
                extensions: { rpgCategory: 'LOC' },
                key: ['docks'],
                content: 'Warehouses and fish markets line the flood-prone quay.',
            },
            3: {
                comment: 'Glassmere',
                extensions: { rpgCategory: 'LOC' },
                key: ['glassmere'],
                content: 'A lake settlement supported by reed farms.',
            },
        },
    },
    Campaign_NPC: {
        entries: {
            1: { comment: 'Captain Ilyra', key: ['ilyra'], content: 'Commands the Morrowfen harbor watch from the Docks.', extensions: { rpgCategory: 'NPC' } },
            2: { comment: 'Remote Hermit', key: ['hermit'], content: 'Lives alone beyond the northern glaciers.', extensions: { rpgCategory: 'NPC' } },
        },
    },
    Campaign_FAC: {
        entries: {
            1: { comment: 'Salt Compact', key: ['salt compact'], content: 'Controls Morrowfen shipping contracts.', extensions: { rpgCategory: 'FAC' } },
            2: { comment: 'Sun Court', key: ['sun court'], content: 'A regional power contesting trade routes.', extensions: { rpgCategory: 'FAC' } },
        },
    },
    Campaign_Skeleton: {
        entries: {
            1: { comment: 'Morrowfen', content: 'An obsolete Day 0 seed.', extensions: { rpgCategory: 'LOC', rpgSkeleton: true } },
            2: { comment: 'Old Barrow', content: 'An isolated burial hill.', extensions: { rpgCategory: 'LOC', rpgSkeleton: true } },
            3: { comment: 'Captain Ilyra', content: 'An obsolete NPC seed in Morrowfen.', extensions: { rpgCategory: 'NPC', rpgSkeleton: true } },
            4: { comment: 'Unrealized Envoy', content: 'A legacy named seed assigned to Morrowfen.', extensions: { rpgCategory: 'NPC', rpgSkeleton: true } },
        },
    },
    Campaign_World: {
        entries: {
            1: { comment: 'Day 1', content: 'Historical report.', extensions: { rpgWorldProgression: {} } },
        },
    },
};

describe('location-centric World Currents', () => {
    it('keeps roles and categories after books are renamed or mixed', () => {
        const entries = Object.values(books).flatMap(book => Object.values(book.entries));
        const renamed = { Misleading_World: { entries: Object.fromEntries(entries.map((entry, index) => [index, entry])) } };
        const result = buildWorldProgressionLocationDossiers(renamed, { sites });
        expect(result.dossiers.map(row => row.name)).toEqual(['Glassmere', 'Morrowfen', 'Old Barrow']);
        expect(result.dossiers.find(row => row.name === 'Morrowfen').text).toContain('Captain Ilyra');
        expect(result.globalContext).toContain('Sun Court');
        expect(JSON.stringify(result)).not.toContain('Historical report.');
        expect(JSON.stringify(result)).not.toContain('obsolete Day 0 seed');
    });
    it('builds complete location dossiers while stripping maps and treating entities as constraints', () => {
        const result = buildWorldProgressionLocationDossiers(books, { sites });
        const morrowfen = result.dossiers.find(dossier => dossier.name === 'Morrowfen');

        expect(morrowfen.text).toContain('Morrowfen :: Docks');
        expect(morrowfen.text).toContain('Captain Ilyra');
        expect(morrowfen.text).toContain('READ-ONLY CONSTRAINTS');
        expect(morrowfen.text).not.toContain('[MAP]');
        expect(morrowfen.text).not.toContain('harbor-watch');
        expect(morrowfen.text).not.toContain('obsolete Day 0 seed');
        expect(morrowfen.text).not.toContain('obsolete NPC seed');
        expect(morrowfen.text).not.toContain('Unrealized Envoy');
        expect(morrowfen.hasNarrativeLore).toBe(true);
        expect(result.dossiers.find(dossier => dossier.name === 'Old Barrow').text).toContain('An isolated burial hill.');
        expect(result.globalContext).toContain('Sun Court');
        expect(result.globalContext).not.toContain('Remote Hermit');
    });

    it('keeps an unmapped seed in rotation as live lore takes over, with sub-locations folded into its dossier', () => {
        const lore = { Mixed: { entries: {
            1: { comment: 'LOCATION: Old Barrow', content: 'Day zero.', extensions: { rpgCategory: 'LOC', rpgSkeleton: true } },
            2: { comment: 'Old Barrow :: Burial Ground :: East Gate', content: 'Graves border the gate.', extensions: { rpgCategory: 'LOC' } },
            3: { comment: 'Old Barrow', content: 'A new road reaches the burial hill.', extensions: { rpgCategory: 'LOC' } },
            4: { comment: 'LOCATION: Glass Lake', content: 'A lake to the north.', extensions: { rpgCategory: 'LOC', rpgSkeleton: true } },
            5: { comment: 'Glass Lake', content: 'A faction named after the lake.', extensions: { rpgCategory: 'FAC' } },
        } } };
        const { dossiers } = buildWorldProgressionLocationDossiers(lore);
        expect(dossiers.map(row => row.name)).toEqual(['Glass Lake', 'Old Barrow']);
        expect(dossiers[0].text).toContain('A lake to the north.');
        expect(dossiers[1].text).toContain('A new road reaches the burial hill.');
        expect(dossiers[1].text).toContain('- Old Barrow :: Burial Ground :: East Gate: Graves border the gate.');
        expect(dossiers[1].text).not.toContain('Day zero.');
        const lastAdvanced = { 'old barrow': 'Day 1, 08:00' };
        expect(selectWorldProgressionLocations(dossiers, { count: 1, lastAdvanced })[0].name).toBe('Glass Lake');
        expect(selectWorldProgressionLocations(dossiers, { count: 1, lastAdvanced, currentLocation: 'Old Barrow :: Burial Ground :: East Gate' })[0].name)
            .toBe('Old Barrow');
        expect(buildWorldProgressionLocationDossiers(lore, { exclusionList: 'old barrow' }).dossiers.map(row => row.name))
            .toEqual(['Glass Lake']);
    });

    it('rotates oldest-unadvanced locations first and only randomizes equal cohorts', () => {
        const dossiers = buildWorldProgressionLocationDossiers(books, { sites }).dossiers;
        const selected = selectWorldProgressionLocations(dossiers, {
            count: 2,
            lastAdvanced: { morrowfen: 'Day 3, 08:00', glassmere: 'Day 2, 08:00' },
            randomize: false,
        });
        expect(selected.map(dossier => dossier.name)).toEqual(['Old Barrow', 'Glassmere']);

        const stamped = stampLocationAdvancement({}, ['Morrowfen', 'Old Barrow'], 'Day 4, 08:00');
        expect(stamped).toEqual({ morrowfen: 'Day 4, 08:00', 'old barrow': 'Day 4, 08:00' });
    });

    it('includes unmapped places and folds hosted maps and building lore into bounded read-only context', () => {
        const mapped = (siteRoot, kind, hostSite = '') => ({ siteRoot, document: { kind, hostSite } });
        const town = mapped('Morrowfen', 'SETTLEMENT');
        town.document.assets = [{ kind: 'BUILDING', name: 'Chapel' }];
        const maps = [
            town, mapped('Inn', 'INTERIOR', 'Morrowfen'), mapped('Inn Cellar', 'DUNGEON', 'Inn'),
            mapped('Forge', 'INTERIOR', 'Morrowfen'), mapped('Detached Interior', 'INTERIOR'),
            mapped('Orphan', 'DUNGEON', 'Missing'), mapped('Loop A', 'DUNGEON', 'Loop B'), mapped('Loop B', 'DUNGEON', 'Loop A'),
        ];
        const entries = Object.fromEntries([...maps.map(site => site.siteRoot), 'Chapel', 'Unmapped Village'].map(label =>
            [label, { comment: label, content: `Visible lore about ${label}. ${'Long chronicle. '.repeat(30)}End marker.`,
                extensions: { rpgCategory: 'LOC' } }]));
        const { dossiers } = buildWorldProgressionLocationDossiers({ Locations: { entries } }, { sites: maps });
        const selected = selectWorldProgressionLocations(dossiers, { sites: maps });
        expect(selected.map(row => row.name).sort()).toEqual(['Morrowfen', 'Unmapped Village']);
        const local = selected.find(row => row.name === 'Morrowfen').text
            .split('## SUB-LOCATIONS / LOCAL CONTEXT (READ-ONLY — DO NOT CREATE SEPARATE HEADINGS)')[1];
        for (const label of ['Inn', 'Inn Cellar', 'Forge', 'Chapel']) {
            expect(local).toContain(`- ${label}: Visible lore about ${label}.`);
        }
        expect(local).not.toContain('End marker.');
        expect(local).not.toContain('##');
    });

    it('rotates through a region and its immediate places while folding deeper lore into the nearest eligible place', () => {
        const maps = [{ entryId: 'Rillhook', siteRoot: 'Rillhook', path: 'The Ternwash :: Rillhook', document: { kind: 'SETTLEMENT' } }];
        const paths = [
            'The Ternwash :: Rillhook :: Reedfinder Workspace',
            'The Ternwash :: Sedgegate Ferry :: Landing',
            'The Ternwash :: Sedgegate Ferry',
            'The Ternwash :: The White Mile',
            'The Ternwash :: Rillhook',
            'The Ternwash',
        ];
        const entries = Object.fromEntries(paths.map(path => [path.split(' :: ').at(-1),
            { comment: path, content: 'Readable place lore.', extensions: { rpgCategory: 'LOC' } }]));
        const { dossiers } = buildWorldProgressionLocationDossiers({ Locations: { entries } }, { sites: maps });
        const selected = selectWorldProgressionLocations(dossiers, {
            count: 4, sites: maps, currentLocation: 'The Ternwash, Sedgegate Ferry, Landing', randomize: false,
        });
        expect(selected.map(row => row.name)).toEqual([
            'The Ternwash :: Sedgegate Ferry', 'Rillhook', 'The Ternwash', 'The Ternwash :: The White Mile',
        ]);
        expect(selected[0].text).toContain('- The Ternwash :: Sedgegate Ferry :: Landing:');
        expect(selected[1].text).toContain('- The Ternwash :: Rillhook :: Reedfinder Workspace:');
    });

    it('prioritizes the active child’s top-level host and uses only one slot for that host', () => {
        const maps = [...sites,
            { siteRoot: 'Inn', document: { kind: 'INTERIOR', hostSite: 'Morrowfen' } },
            { siteRoot: 'Cellar', document: { kind: 'DUNGEON', hostSite: 'Inn' } },
        ];
        const { dossiers } = buildWorldProgressionLocationDossiers(books, { sites: maps });
        const options = { sites: maps, currentLocation: 'Cellar', lastAdvanced: { morrowfen: 'Day 3, 08:00' }, randomize: false };
        expect(selectWorldProgressionLocations(dossiers, { ...options, count: 1 }).map(row => row.name)).toEqual(['Morrowfen']);
        expect(selectWorldProgressionLocations(dossiers, { ...options, count: 2 }).map(row => row.name)).toEqual(['Morrowfen', 'Glassmere']);
    });

    it('routes prose by location section plus wider currents, never by entity mentions', () => {
        const report = `## Morrowfen
Dock labor slows as food prices rise and ward councils lose legitimacy.

## Unlisted Inn
An unrelated child recap.

## Glassmere
Reed harvests recover after the floodwater recedes.

## Wider Currents
A colder trade wind reverses the prior season's migration pattern.`;
        const excerpt = extractWorldReportForLocation(report, 'Morrowfen', ['Morrowfen', 'Glassmere']);
        expect(excerpt).toContain('Dock labor slows');
        expect(excerpt).toContain('colder trade wind');
        expect(excerpt).not.toContain('Reed harvests recover');
        expect(excerpt).not.toContain('child recap');

        expect(extractWorldReportForLocation('Captain Ilyra travels north.', 'Morrowfen', [])).toBe('');
    });

    it('keeps older targeted location pressure visible without replaying applied reports', () => {
        const reports = [
            {
                reportId: 'World::1',
                selectedLocations: ['Morrowfen'],
                content: '## Morrowfen\nA dock strike begins.\n\n## Wider Currents\nCredit tightens.',
            },
            ...[2, 3, 4, 5, 6].map(index => ({
                reportId: `World::${index}`,
                selectedLocations: ['Glassmere'],
                content: `## Glassmere\nReeds change ${index}.\n\n## Wider Currents\nCurrent ${index}.`,
            })),
        ];
        const pending = selectPendingWorldReportsForLocation(reports, 'Morrowfen', {
            lookback: 2,
            applied: { 'World::5': { status: 'considered' } },
        });
        expect(pending.map(report => report.reportId)).toEqual(['World::1', 'World::6']);
        expect(pending[0].excerpt).toContain('dock strike begins');
        expect(pending[1].excerpt).toContain('Current 6');
    });

    it('keeps report semantics as prose while storing only identity and routing metadata', () => {
        const entry = {
            comment: 'Day 4, 08:00',
            extensions: {
                [WORLD_REPORT_METADATA_KEY]: {
                    reportId: 'Campaign_World::12',
                    periodLabel: 'Day 4, 08:00',
                    selectedLocations: ['Morrowfen'],
                },
            },
        };
        expect(normalizeWorldReportMetadata(entry, 'Campaign_World', '12')).toEqual({
            reportId: 'Campaign_World::12',
            periodLabel: 'Day 4, 08:00',
            selectedLocations: ['Morrowfen'],
        });
    });

    it('sets budgets and restricts headings in both the default and custom-prompt runtime contract', () => {
        expect(DEFAULT_WORLD_PROGRESSION_SYSTEM_PROMPT).toContain('1–2 short paragraphs, up to 120 words.');
        expect(DEFAULT_WORLD_PROGRESSION_SYSTEM_PROMPT).toContain('1–2 short paragraphs, up to 130 words.');
        expect(DEFAULT_WORLD_PROGRESSION_SYSTEM_PROMPT).toContain('Use only these headings.');
        expect(DEFAULT_WORLD_PROGRESSION_SYSTEM_PROMPT).toContain('## Wider Currents');
        const runtime = composeWorldProgressionSystemPrompt({ worldProgressionSystemPrompt: 'Custom {periodLabel}' }, 'Day 2');
        expect(runtime).toContain('Custom Day 2');
        expect(runtime).toContain('120-word maximum');
        expect(runtime).toContain('130-word maximum');
        expect(runtime).toContain('Use only these headings.');
    });

    it('keeps progression guidance for rotating locations and quiet periods with custom prompts', () => {
        const prompt = composeWorldProgressionSystemPrompt({ worldProgressionSystemPrompt: 'Write tersely.' }, 'Day 3');
        expect(prompt).toContain('each section with its own latest available account');
        expect(prompt).toContain('Treat earlier forecasts and rumors as uncertain');
        expect(prompt).toContain('One sentence is enough');
        expect(prompt).toContain('effects differ across routes or regions');
    });

    it('removes eager fan-out and entity pools from runtime wiring', () => {
        const router = readFileSync(new URL('../router.js', import.meta.url), 'utf8');
        const hooks = readFileSync(new URL('../narrative-hooks.js', import.meta.url), 'utf8');
        const server = readFileSync(new URL('../../../../../src/multihog/world-progression-executor.js', import.meta.url), 'utf8');
        const prompt = readFileSync(new URL('../world-progression-prompt.js', import.meta.url), 'utf8');
        expect(server).toContain('buildWorldProgressionLocationDossiers');
        expect(prompt).toContain('LOCATION-CENTRIC RUNTIME CONTRACT');
        expect(router).not.toContain('runWorldProgressionPass');
        expect(router).not.toContain('DESIGNATED ENTITIES FOR THIS PERIOD');
        expect(router).not.toContain('skeletonNpcNames');
        expect(hooks).not.toContain('groundMapsAfterWorldProgression');
    });
});
