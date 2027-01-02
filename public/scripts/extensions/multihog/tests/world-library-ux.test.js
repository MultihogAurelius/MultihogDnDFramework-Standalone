import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../popup.js', () => ({
    POPUP_TYPE: { TEXT: 1, CONFIRM: 2 },
    POPUP_RESULT: { AFFIRMATIVE: 1, CANCELLED: 0 },
    Popup: class {
        show() { return Promise.resolve(0); }
    },
}));

vi.mock('../src/ui/settings-popup.js', () => ({ applySettingsThemeToPopup: () => {} }));
vi.mock('../../../multihog/studio-assistant.js', () => ({ askStudio: vi.fn() }));

import {
    buildDiabloBootlegWorld,
    buildStarshipBootlegWorld,
    DIABLO_BOOTLEG_TITLE,
    scenarioPackageToLibraryWorld,
    STARSHIP_BOOTLEG_TITLE,
    validateWorldLibraryPackage,
    worldLibraryChart,
} from '../../../multihog/world-library-package.js';
import { buildGeneratedWorld, packageChart, SALT_BELOW } from '../../../multihog/world-package.js';
import { mountWorldChart } from '../../../multihog/world-chart.js';
import { appendSimulationActivity, openChronicleDetails } from '../../../multihog/simulation-replay.js';
import { readFileSync } from 'node:fs';
import {
    formatFriendlyWorldLabel,
    formatHumanChange,
    formatIndependentTickSummary,
} from '../../../multihog/world-simulation-ui.js';
import {
    clearSelectedSavedWorld,
    getSelectedSavedWorld,
    setSelectedSavedWorld,
} from '../../../multihog/selected-world-state.js';
import { nextUniqueStarterTitle } from '../../../multihog/world-library-manager.js';

describe('world library package chart and scenario conversion', () => {
    it('converts SALT_BELOW into a valid multihog-world-library package and chart', () => {
        const pkg = scenarioPackageToLibraryWorld(SALT_BELOW, {
            id: '11111111-1111-4111-8111-111111111111',
            worldId: '22222222-2222-4222-8222-222222222222',
            now: 1700000000000,
        });
        expect(() => validateWorldLibraryPackage(pkg)).not.toThrow();
        expect(pkg.title).toBe('The Salt Below (Darkest Dungeon Bootleg)');
        expect(pkg.locations.some(loc => loc.key === 'hamlet' && loc.map)).toBe(true);
        expect(pkg.locations.some(loc => loc.key === 'supply-port' && loc.map)).toBe(true);
        expect(pkg.geography.routes).toHaveLength(SALT_BELOW.routes.length);
        expect(pkg.simulation.campaignConfig.worldInstructions.sites.hamlet.evolution).toContain('party reserve');

        const chart = worldLibraryChart(pkg);
        expect(chart.territories).toHaveLength(2);
        expect(chart.sites.length).toBe(SALT_BELOW.sites.length);
        expect(SALT_BELOW.sites.filter(site => (site.region || 0) === 0)).toHaveLength(5);
        expect(SALT_BELOW.sites.filter(site => site.region === 1).map(site => site.id)).toEqual(['breach']);
        expect(chart.routes).toHaveLength(SALT_BELOW.routes.length);
        expect(packageChart(SALT_BELOW).territories[0].radius).toBe(20);
        expect(SALT_BELOW.routes.filter(route => route.from !== 'breach' && route.to !== 'breach').every(route => route.km <= 20)).toBe(true);
    });

    it('builds the Diablo bootleg starter world with two nested T3 dungeon sublevels (max 3 mapped levels)', () => {
        const pkg = buildDiabloBootlegWorld({
            id: '33333333-3333-4333-8333-333333333333',
            worldId: '44444444-4444-4444-8444-444444444444',
            now: 1700000000000,
        });
        expect(() => validateWorldLibraryPackage(pkg)).not.toThrow();
        expect(pkg.title).toBe(DIABLO_BOOTLEG_TITLE);
        const byKey = new Map(pkg.locations.map(loc => [loc.key, loc]));
        expect(byKey.get('khanduras').extra.extensions.locationTier).toBe('T1');
        expect(byKey.get('tristram').extra.extensions.locationTier).toBe('T2');
        expect(byKey.get('cathedral').map).toMatchObject({ hostKey: 'tristram', hostAreaId: 'cathedral-steps' });
        expect(byKey.get('hell').map).toMatchObject({ hostKey: 'cathedral', hostAreaId: 'hell-stair' });
        expect(pkg.locations.filter(loc => loc.extra.extensions.locationTier === 'T3')).toHaveLength(2);
    });

    it('builds the Starship Troopers bootleg starter world with classic characters and bug swarms', () => {
        const pkg = buildStarshipBootlegWorld({
            id: '55555555-5555-4555-8555-555555555555',
            worldId: '66666666-6666-4666-8666-666666666666',
            now: 1700000000000,
        });
        expect(() => validateWorldLibraryPackage(pkg)).not.toThrow();
        expect(pkg.title).toBe(STARSHIP_BOOTLEG_TITLE);
        const outpost = pkg.locations.find(loc => loc.key === 'dropzone-bravo');
        const names = outpost.map.document.assets.map(asset => asset.name);
        expect(names).toEqual(expect.arrayContaining(['Doomguy', 'Duke Nukem', 'JC Denton', 'Max Payne', 'Super Mario', 'Whiterun Guard']));
        const enemyCounts = pkg.locations
            .filter(loc => ['crash-ridge', 'relay-tower', 'hive-crater'].includes(loc.key))
            .flatMap(loc => loc.map.document.assets)
            .filter(asset => asset.kind === 'CREATURE')
            .map(asset => ({ id: asset.id, count: asset.count ?? 1 }));
        for (const enemy of enemyCounts) {
            expect(enemy.count).toBeLessThanOrEqual(6);
        }
        const chart = worldLibraryChart(pkg);
        expect(chart.sites).toHaveLength(4);
        expect(chart.routes).toHaveLength(4);
    });

    it('converts AI-generated world drafts into valid multihog-world-library packages', () => {
        const generated = buildGeneratedWorld(
            { title: 'Ash Vale', premise: 'Volcanic trade basin.', time: 'Day 1, 08:00', regionCount: 2, sitesPerRegion: 1 },
            JSON.stringify({
                regions: ['North Rim', 'South Basin'],
                campaign: 'Ash falls every tenth day.',
                sites: [
                    { id: 'ash-gate', name: 'Ash Gate', premise: 'Pass fort.', evolution: 'Holds grain.', bearingHint: 'N',
                        rooms: [{ name: 'Gate', detail: 'Iron portcullis.' }, { name: 'Store', detail: 'Salted oats.' }] },
                    { id: 'ember-port', name: 'Ember Port', premise: 'River dock.', evolution: 'Runs barges.', bearingHint: 'S',
                        rooms: [{ name: 'Wharf', detail: 'Charcoal cranes.' }, { name: 'Inn', detail: 'Warm hearth.' }] },
                ],
                roads: [{ name: 'Cinder Road', from: 'ash-gate', to: 'ember-port', km: 12 }],
                factions: [{ name: 'Ash Wardens', text: 'Patrol the rim.' }],
                lore: [{ name: 'The Red Fog', text: 'Slows caravans.' }],
            }),
        );
        const pkg = scenarioPackageToLibraryWorld(generated, {
            id: '33333333-3333-4333-8333-333333333333',
            worldId: '44444444-4444-4444-8444-444444444444',
            now: 1700000000000,
        });
        expect(() => validateWorldLibraryPackage(pkg)).not.toThrow();
        expect(pkg.geography.routes).toHaveLength(1);
        expect(pkg.simulation.campaignConfig.worldInstructions.campaign).toContain('Ash Wardens');
    });
});

describe('world simulation UI formatting helpers', () => {
    it('shows committed outcomes up front and keeps filtered evidence expandable across refreshes', () => {
        function element(tag) {
            return {
                tag, textContent: '', dataset: {}, children: [],
                append(...children) { this.children.push(...children); },
                querySelectorAll() {
                    return this.children.flatMap(child => [
                        ...(child.tag === 'details' && child.open ? [child] : []),
                        ...child.querySelectorAll(),
                    ]);
                },
            };
        }
        const saltPort = { id: 'salt-port', label: 'Salt Port', point: { x: 1, y: 1 } };
        const pass = { id: 'pass', label: 'The Pass' };
        const activity = {
            start: 0, end: 480, legs: [{}], incomplete: true,
            events: [
                { id: 'tick/1', kind: 'departure', name: 'Ferry crew', from: saltPort,
                    to: { label: 'The Hamlet' }, at: 0 },
                { id: 'tick/2', kind: 'changed', name: 'Sluice gate', site: saltPort,
                    fields: [{ field: 'detail', before: 'Old gate leaked into the harbor.', after: 'The crew repaired the sluice gate.' }] },
                { id: 'tick/3', kind: 'changed', name: 'Ferry crew', site: saltPort,
                    fields: [{ field: 'state', before: 'Working', after: 'Stopped work again' }],
                    explanation: { cause: 'Two months of wages remained unpaid.' } },
                { id: 'tick/4', kind: 'changed', name: 'Ferry crew', site: pass,
                    fields: [{ field: 'detail', after: 'Pedestrians can pass. Wagons cannot.' }] },
            ],
        };
        vi.stubGlobal('document', { createElement: element });
        try {
            const replay = vi.fn();
            const root = element('article');
            appendSimulationActivity(root, activity, replay);
            const [tools, portGroup, passGroup, gap] = root.children;
            const [play] = tools.children;
            expect(play.textContent).toBe('Play tick');
            play.onclick();
            expect(replay).toHaveBeenCalledOnce();
            expect(gap.textContent).toContain('Partial history');
            expect(portGroup.children[0].textContent).toBe('Salt Port');
            expect(passGroup.children[0].textContent).toBe('The Pass');
            expect(portGroup.children[1].textContent).toContain('The crew repaired the sluice gate.');
            expect(portGroup.children[2].open).toBe(false);
            expect(portGroup.children[2].children[0].textContent).toBe('Recorded events (3)');
            const portRecords = portGroup.children[2].children[1].children.map(item => item.children[0]);
            expect(portRecords.map(record => record.children[0].textContent)).toEqual([
                'Ferry crew left Salt Port for The Hamlet',
                'Sluice gate changed · The crew repaired the sluice gate.',
                'Ferry crew changed · Stopped work again · Recorded reason · Two months of wages remained unpaid.',
            ]);
            expect(portRecords[0].children[1].children[0].textContent).toBe('World minute 0');
            expect(portRecords[2].children[1].children[0].textContent).toBe('During this interval');
            expect(passGroup.children[1].textContent).toContain('Pedestrians can pass. Wagons cannot.');

            portRecords[2].open = true;
            const refreshed = element('article');
            appendSimulationActivity(refreshed, activity, replay, {
                siteId: saltPort.id, subject: 'ferry crew', expanded: openChronicleDetails(root),
            });
            expect(refreshed.children.filter(child => child.tag === 'section')).toHaveLength(1);
            const records = refreshed.children[1].children[1].children.map(item => item.children[0]);
            expect(records.map(record => record.open)).toEqual([false, true]);
            expect(records.map(record => record.dataset.chronicleKey)).toEqual(['tick/1', 'tick/3']);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('hides Play tick only for explicitly routine Harbor Watch events while keeping Recorded events readable', async () => {
        const { createChronicleReader } = await import('../../../multihog/chronicle-reader.js');
        const { replayable } = await import('../../../multihog/simulation-replay.js');
        function element(tag) {
            return {
                tagName: tag, children: [], dataset: {}, hidden: false, disabled: false,
                classList: { toggle(cls, on) { this[cls] = on; } },
                setAttribute() {},
                append(...nodes) { this.children.push(...nodes); },
                prepend(...nodes) { this.children.unshift(...nodes); },
                remove() { this.removed = true; },
            };
        }
        const port = { id: 'salt-port', label: 'Salt Port', point: { x: 1, y: 1 } };
        const watch = {
            id: 'watch', kind: 'changed', name: 'Harbor Watch', site: port,
            detail: 'Routine quay rounds completed. All gates secure. No incidents or changes.',
        };
        const watchActivity = { start: 0, end: 480, legs: [], geometry: [], events: [watch] };
        const hasVisiblePlay = root => {
            const toolbar = root.children.find(child => child.className === 'rt-world-library-toolbar');
            return Boolean(toolbar?.children.some(child => child.textContent === 'Play tick' && !child.hidden && !child.removed));
        };
        vi.stubGlobal('document', { createElement: element });
        try {
            // No account -> Play tick visible.
            const bareRoot = element('article');
            appendSimulationActivity(bareRoot, watchActivity, () => {}, { tickId: 't1' });
            expect(hasVisiblePlay(bareRoot)).toBe(true);

            // Legacy v1 account without routineEventIds -> Play tick visible.
            const legacyReader = createChronicleReader();
            legacyReader.history(element('div'), [{
                id: 't1', activity: watchActivity,
                chronicles: [{ id: 'a1', tickId: 't1', selectionKey: '', isComplete: true, revision: 1,
                    payload: { places: [{ key: 'p0', placeKey: 'site/salt-port', prose: 'Quiet.', sources: [1], sourceEventIds: ['t1/1'] }], cues: [] } }],
            }], () => {}, () => '');
            const legacyRoot = element('article');
            appendSimulationActivity(legacyRoot, watchActivity, () => {}, { tickId: 't1', reader: legacyReader });
            expect(hasVisiblePlay(legacyRoot)).toBe(true);

            // Bad reference -> Play tick visible.
            const badReader = createChronicleReader();
            badReader.history(element('div'), [{
                id: 't1', activity: watchActivity,
                chronicles: [{ id: 'a2', tickId: 't1', selectionKey: '', isComplete: true, revision: 1,
                    payload: { places: [{ key: 'p0', placeKey: 'site/salt-port', prose: 'Quiet.', sources: [1], sourceEventIds: ['watch'], routineEventIds: ['foreign'] }],
                        cues: [], routineEventIds: ['foreign'] } }],
            }], () => {}, () => '');
            const badRoot = element('article');
            appendSimulationActivity(badRoot, watchActivity, () => {}, { tickId: 't1', reader: badReader });
            expect(hasVisiblePlay(badRoot)).toBe(true);

            // Explicit routine decision -> Play tick hidden/absent while Recorded events remain readable.
            const quietReader = createChronicleReader();
            quietReader.history(element('div'), [{
                id: 't1', activity: watchActivity,
                chronicles: [{ id: 'a3', tickId: 't1', selectionKey: '', isComplete: true, revision: 1,
                    payload: { places: [{ key: 'p0', placeKey: 'site/salt-port', prose: 'All gates remained secure.', sources: [1], sourceEventIds: ['watch'], routineEventIds: ['watch'] }],
                        cues: [], routineEventIds: ['watch'] } }],
            }], () => {}, () => '');
            const quietRoot = element('article');
            appendSimulationActivity(quietRoot, watchActivity, () => {}, {
                tickId: 't1', reader: quietReader,
                chronicleTarget: { ownerKind: 'world', ownerId: '00000000-0000-0000-0000-000000000001', tickId: 't1' },
            });
            expect(hasVisiblePlay(quietRoot)).toBe(false);
            expect(replayable(watchActivity, quietReader.interpretation('t1', watchActivity))).toBe(false);
            const section = quietRoot.children.find(child => child.tagName === 'section');
            expect(section.children[1].textContent).toBe('All gates remained secure.');
            expect(section.children[2].children[0].textContent).toBe('Recorded events (1)');

            // Mixed tick (routine watch + gate repair) -> Play tick remains visible.
            const mixedActivity = {
                start: 0, end: 480, legs: [], geometry: [],
                events: [watch, { id: 'repair', kind: 'changed', name: 'Sluice Gate', site: port, detail: 'Hinge replaced.' }],
            };
            const mixedReader = createChronicleReader();
            mixedReader.history(element('div'), [{
                id: 't2', activity: mixedActivity,
                chronicles: [{ id: 'a4', tickId: 't2', selectionKey: '', isComplete: true, revision: 1,
                    payload: { places: [{ key: 'p0', placeKey: 'site/salt-port', prose: 'Watch was quiet; hinge replaced.', sources: [1, 2], sourceEventIds: ['watch', 'repair'], routineEventIds: ['watch'] }],
                        cues: [], routineEventIds: ['watch'] } }],
            }], () => {}, () => '');
            const mixedRoot = element('article');
            appendSimulationActivity(mixedRoot, mixedActivity, () => {}, { tickId: 't2', reader: mixedReader });
            expect(hasVisiblePlay(mixedRoot)).toBe(true);
            expect(replayable(mixedActivity, mixedReader.interpretation('t2', mixedActivity))).toBe(true);

            // Async write transitioning a tick from playable to quiet removes Play tick and notifies caller.
            const { askStudio } = await import('../../../multihog/studio-assistant.js');
            askStudio.mockReset();
            askStudio.mockResolvedValueOnce(JSON.stringify({
                places: [{ key: 'p0', prose: 'Watch round was quiet.', sources: [1], beats: [], routineSources: [1] }],
            }));
            const onAccountChange = vi.fn();
            const liveReader = createChronicleReader();
            const liveRoot = element('article');
            appendSimulationActivity(liveRoot, watchActivity, () => {}, { tickId: 't3', reader: liveReader, onAccountChange });
            expect(hasVisiblePlay(liveRoot)).toBe(true);
            const liveToolbar = liveRoot.children.find(child => child.className === 'rt-world-library-toolbar');
            liveToolbar.children.find(child => child.textContent === 'Write Chronicle').onclick();
            await vi.waitFor(() => expect(onAccountChange).toHaveBeenCalledOnce());
            expect(hasVisiblePlay(liveRoot)).toBe(false);
            expect(askStudio).toHaveBeenCalledOnce();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('omits short UUIDs for unique titles and disambiguates duplicate titles', () => {
        const worlds = [
            { id: 'aaaaaaaa-1111-4111-8111-111111111111', title: 'Salt Coast', revision: 1 },
            { id: 'bbbbbbbb-2222-4222-8222-222222222222', title: 'Iron Reach', revision: 2 },
            { id: 'cccccccc-3333-4333-8333-333333333333', title: 'Iron Reach', revision: 3 },
        ];
        expect(formatFriendlyWorldLabel(worlds[0], worlds)).toBe('Salt Coast');
        expect(formatFriendlyWorldLabel(worlds[1], worlds)).toBe('Iron Reach · bbbbbbbb');
        expect(formatFriendlyWorldLabel(worlds[2], worlds)).toBe('Iron Reach · cccccccc');
    });

    it('formats changes and independent ticks with clean UTF-8 punctuation and zero mojibake', () => {
        const line = formatHumanChange({
            name: 'Camping supplies',
            kind: 'updated',
            site: 'The Hamlet',
            fields: ['count'],
            before: { count: 12 },
            after: { count: 4 },
        });
        expect(line).toBe('Camping supplies at The Hamlet — count: 12 → 4');
        expect(line).not.toMatch(/â€”|Â·|â†’/);

        expect(formatIndependentTickSummary({
            timeLabel: 'Day 2, 08:00', status: 'finalized', output: { changed: false },
        })).toBe('Day 2, 08:00 · Quiet tick (no changes)');
        expect(formatIndependentTickSummary({
            timeLabel: 'Day 2, 16:00', status: 'finalized', output: { changed: true, affectedIds: ['LOC:1', 'LOC:2'] },
        })).toBe('Day 2, 16:00 · Updated 2 records');
        expect(formatIndependentTickSummary({
            timeLabel: 'Day 3, 00:00', status: 'finalized', output: { skipped: 'busy' },
        })).toBe('Day 3, 00:00 · Skipped (busy)');
    });
});

describe('shared welcome World bar', () => {
    it('tracks and clears the shared saved-world draft selection cleanly', () => {
        clearSelectedSavedWorld();
        expect(getSelectedSavedWorld()).toBeNull();
        expect(setSelectedSavedWorld({ worldId: 'w-1', revision: 2, title: 'The Salt Below' }))
            .toEqual({ worldId: 'w-1', revision: 2, title: 'The Salt Below' });
        expect(getSelectedSavedWorld()).toEqual({ worldId: 'w-1', revision: 2, title: 'The Salt Below' });
        expect(setSelectedSavedWorld({ worldId: 'w-1', revision: 0, title: 'Invalid' })).toBeNull();
        clearSelectedSavedWorld();
        expect(getSelectedSavedWorld()).toBeNull();
    });

    it('renders one shared #rt-world-bar with single #rt-aw-world and #rt-aw-create-world controls', () => {
        const renderer = readFileSync(new URL('../renderer.js', import.meta.url), 'utf8');
        expect(renderer).toContain('id="rt-world-bar"');
        expect(renderer.match(/id="rt-aw-world"/g)).toHaveLength(1);
        expect(renderer.match(/id="rt-aw-create-world"/g)).toHaveLength(1);
        expect(renderer).toContain('data-world="simulate"');
        expect(renderer).toContain('data-world="clear"');
        expect(renderer).toContain('data-world-target-echo="adventure"');
        expect(renderer).toContain('data-world-target-echo="instant"');
        expect(renderer).not.toContain('data-world-target-echo="other"');
        expect(renderer).not.toContain('rt-world-doors');
    });

    it('ignores bubbling file-picker cancel events inside Popup dialogs', () => {
        const popupJs = readFileSync(new URL('../../../popup.js', import.meta.url), 'utf8');
        expect(popupJs).toContain('if (evt.target !== this.dlg) return;');
        const managerJs = readFileSync(new URL('../../../multihog/world-library-manager.js', import.meta.url), 'utf8');
        expect(managerJs).toContain('file.addEventListener(\'cancel\', event => event.stopPropagation());');
    });

    it('renders a label for every route on SALT_BELOW instead of dropping overlapping ones', () => {
        class MockNode {
            constructor(tag) {
                this.tag = tag;
                this.attrs = new Map();
                this.children = [];
                this.textContent = '';
                this.style = {};
                this.checked = false;
                this.value = '';
                this.className = '';
            }
            setAttribute(k, v) {
                this.attrs.set(k, String(v));
                if (k === 'class') this.className = String(v);
            }
            getAttribute(k) { return this.attrs.get(k) ?? null; }
            append(...nodes) { this.children.push(...nodes); }
            replaceChildren(...nodes) { this.children = [...nodes]; }
            remove() {}
            add() {}
            addEventListener() {}
            getComputedTextLength() { return this.textContent.length * 6; }
            querySelectorAll(sel) {
                const results = [];
                const walk = node => {
                    for (const child of node.children) {
                        if (sel === 'text.road' && child.tag === 'text' && child.className === 'road') results.push(child);
                        else if (sel === 'button' && child.tag === 'button') results.push(child);
                        else if (sel === '[data-ax]' && child.attrs.has('data-ax')) results.push(child);
                        walk(child);
                    }
                };
                walk(this);
                return results;
            }
            querySelector(sel) {
                if (sel === 'svg') return this._svg;
                if (sel === 'g') return this._layer;
                if (sel === 'select') return this._select;
                if (sel === '.mh-measure' || sel === 'input') return this._measure;
                if (sel === '.mh-road-labels') return this._roadLabels;
                if (sel === '.mh-color-routes') return this._colorRoutes;
                if (sel === '.mh-traffic') return null;
                if (sel === 'output') return this._output;
                if (sel === '.places') return this._places;
                if (sel === '.roads') return this._roads;
                if (sel === '.scale') return this._scale;
                return null;
            }
        }
        const layer = new MockNode('g');
        const svg = new MockNode('svg');
        svg._layer = layer;
        svg._scale = new MockNode('text');
        const root = new MockNode('div');
        root._svg = svg;
        root._select = new MockNode('select');
        root._measure = new MockNode('input');
        root._roadLabels = new MockNode('input');
        root._colorRoutes = new MockNode('input');
        root._output = new MockNode('output');
        root._places = new MockNode('div');
        root._roads = new MockNode('div');
        const zoomButtons = [new MockNode('button'), new MockNode('button'), new MockNode('button')];
        root.querySelectorAll = sel => sel === 'button' ? zoomButtons : [];

        const prevDocument = globalThis.document;
        const prevGetComputedStyle = globalThis.getComputedStyle;
        const prevOption = globalThis.Option;
        globalThis.document = {
            createElement: tag => new MockNode(tag),
            createElementNS: (_ns, tag) => new MockNode(tag),
        };
        globalThis.getComputedStyle = () => ({ fontSize: '11px' });
        globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
        try {
            mountWorldChart(root, packageChart(SALT_BELOW), () => {});
            const roadTexts = layer.querySelectorAll('text.road');
            expect(roadTexts).toHaveLength(SALT_BELOW.routes.length);
            expect(roadTexts.every(node => node.style.display === 'none')).toBe(true);
            root._roadLabels.checked = true;
            root._roadLabels.onchange();
            expect(roadTexts.every(node => node.style.display === '')).toBe(true);

            zoomButtons[1].onclick();
            const zoomedTransform = layer.getAttribute('transform');
            expect(zoomedTransform).toContain('scale(1.25)');
            root._colorRoutes.checked = true;
            root._colorRoutes.onchange();
            expect(layer.getAttribute('transform')).toBe(zoomedTransform);
        } finally {
            globalThis.document = prevDocument;
            globalThis.getComputedStyle = prevGetComputedStyle;
            globalThis.Option = prevOption;
        }
    });
});

describe('nextUniqueStarterTitle', () => {
    it('keeps the base title when unused and appends #2, #3, etc. for duplicates', () => {
        expect(nextUniqueStarterTitle(DIABLO_BOOTLEG_TITLE, [])).toBe(DIABLO_BOOTLEG_TITLE);
        expect(nextUniqueStarterTitle(DIABLO_BOOTLEG_TITLE, [{ title: 'Other World' }])).toBe(DIABLO_BOOTLEG_TITLE);
        expect(nextUniqueStarterTitle(DIABLO_BOOTLEG_TITLE, [{ title: DIABLO_BOOTLEG_TITLE }]))
            .toBe(`${DIABLO_BOOTLEG_TITLE} #2`);
        expect(nextUniqueStarterTitle(DIABLO_BOOTLEG_TITLE, [
            { title: DIABLO_BOOTLEG_TITLE.toLowerCase() },
            { title: `${DIABLO_BOOTLEG_TITLE} #2` },
        ])).toBe(`${DIABLO_BOOTLEG_TITLE} #3`);
        expect(nextUniqueStarterTitle(DIABLO_BOOTLEG_TITLE, [
            { title: DIABLO_BOOTLEG_TITLE },
            { title: `${DIABLO_BOOTLEG_TITLE} #3` },
        ])).toBe(`${DIABLO_BOOTLEG_TITLE} #2`);
    });

    it('keeps suffixed titles within the 120-character limit', () => {
        const longTitle = 'A'.repeat(120);
        const next = nextUniqueStarterTitle(longTitle, [{ title: longTitle }]);
        expect(next.length).toBeLessThanOrEqual(120);
        expect(next.endsWith(' #2')).toBe(true);
    });
});
