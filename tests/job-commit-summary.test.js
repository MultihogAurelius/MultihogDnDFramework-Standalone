import { buildJobCommitSummary } from '../src/multihog/job-commit-summary.js';

describe('buildJobCommitSummary', () => {
    test('returns null when nothing was committed', () => {
        expect(buildJobCommitSummary({
            jobKind: 'map-updater',
            output: { ok: true, changed: false, noop: true },
        })).toBeNull();
    });

    test('summarizes lore operations with resolved created IDs and previews', () => {
        const summary = buildJobCommitSummary({
            jobKind: 'lorebook-agent',
            output: { changed: true, affectedCoreIds: ['NPC:1'], initializedRelationshipCount: 1 },
            loreWrite: {
                operations: [
                    { op: 'create', book: 'Characters', label: 'Kira', content: 'A sharp-eyed scout.' },
                    { op: 'append', id: 'LOC:3', content: 'Toll increased to 5 copper.' },
                    { op: 'patch', id: 'NPC:1', label: 'Old Mara', keys: ['Mara', 'Innkeeper'] },
                    { op: 'delete', id: 'ITM:9' },
                    { op: 'consolidate', survivorId: 'NPC:2', targetIds: ['NPC:7', 'NPC:8'] },
                ],
            },
            loreResult: {
                affectedIds: ['NPC:14', 'LOC:3', 'NPC:1', 'ITM:9', 'NPC:2'],
                created: [{ operationIndex: 0, id: 'NPC:14' }],
            },
        });

        expect(summary).not.toBeNull();
        expect(summary.items).toEqual(expect.arrayContaining([
            { label: 'Initial relationships added: 1' },
            { label: 'Core entries synced: 1', detail: 'NPC:1' },
            { label: 'Created [NPC:14] Kira (Characters)', detail: 'A sharp-eyed scout.' },
            { label: 'Appended [LOC:3]', detail: 'Toll increased to 5 copper.' },
            { label: 'Patched [NPC:1] Old Mara', detail: 'label="Old Mara", keys=[Mara, Innkeeper]' },
            { label: 'Deleted [ITM:9]' },
            { label: 'Consolidated [NPC:2] ← NPC:7, NPC:8' },
        ]));
    });

    test('avoids dumping large raw JSON map documents into commit details', () => {
        const bigJson = JSON.stringify({ site: 'Oakvale', rooms: Array(40).fill({ name: 'Room' }) });
        const summary = buildJobCommitSummary({
            jobKind: 'map-updater',
            output: { ok: true, changed: true, action: 'UPDATE_EXISTING', siteRoot: 'Oakvale' },
            loreWrite: { operations: [{ op: 'replace', id: 'LOC:5', content: bigJson }] },
            loreResult: { affectedIds: ['LOC:5'], created: [] },
        });

        expect(summary.items).toEqual([
            { label: 'Site: Oakvale · UPDATE_EXISTING' },
            { label: 'Updated [LOC:5]', detail: `(${bigJson.length} chars)` },
        ]);
    });

    test('diffs setMap documents entity-wise with causes and suppresses internal map/scheduler stamps', () => {
        const beforeDoc = {
            site: 'Bodega 9 Cold Storage',
            kind: 'INTERIOR',
            areas: [
                {
                    id: 'dock',
                    name: 'Loading Dock',
                    knowledge: 'VISITED',
                    geometry: ['Steel bay door'],
                    connections: [{ to: 'freezer', state: 'LOCKED', detail: 'Chained' }],
                },
                {
                    id: 'freezer',
                    name: 'Cold Storage',
                    knowledge: 'UNREVEALED',
                    geometry: [],
                    connections: [{ to: 'dock', state: 'LOCKED', detail: 'Chained' }],
                },
            ],
            assets: [
                { id: 'guard', kind: 'CREATURE', name: 'Marcus Vance', location: 'dock', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'On watch' },
                { id: 'crew', kind: 'GROUP', name: 'Night Shift', location: 'dock', state: 'ACTIVE', knowledge: 'KNOWN', count: 4 },
                { id: 'lock', kind: 'OBJECT', name: 'Padlock', location: 'dock', state: 'ACTIVE', knowledge: 'KNOWN' },
                { id: 'office', kind: 'BUILDING', name: 'Foreman Office', location: 'dock', state: 'ACTIVE', knowledge: 'KNOWN', notEntered: true },
            ],
        };
        const afterDoc = {
            site: 'Bodega 9 Cold Storage',
            kind: 'INTERIOR',
            areas: [
                {
                    id: 'dock',
                    name: 'Loading Dock',
                    knowledge: 'VISITED',
                    geometry: ['Steel bay door'],
                    connections: [{ to: 'freezer', state: 'OPEN', detail: 'Chain cut' }],
                },
                {
                    id: 'freezer',
                    name: 'Cold Storage',
                    knowledge: 'VISITED',
                    geometry: ['Frost coats the shelving'],
                    connections: [
                        { to: 'dock', state: 'OPEN', detail: 'Chain cut' },
                        { to: 'meat-locker', state: 'OPEN', detail: '' },
                    ],
                },
                {
                    id: 'meat-locker',
                    name: 'Meat Locker',
                    knowledge: 'DISCOVERED',
                    geometry: ['Hanging hooks'],
                    connections: [{ to: 'freezer', state: 'OPEN', detail: '' }],
                },
            ],
            assets: [
                {
                    id: 'guard',
                    kind: 'CREATURE',
                    name: 'Marcus Vance',
                    location: 'freezer',
                    state: 'ALERTED',
                    knowledge: 'KNOWN',
                    detail: 'Holding a wrench',
                    cause: 'Heard the chain snap',
                    actor: 'Marcus Vance',
                },
                {
                    id: 'crew',
                    kind: 'GROUP',
                    name: 'Night Shift',
                    location: 'dock',
                    state: 'ACTIVE',
                    knowledge: 'KNOWN',
                    count: 2,
                    cause: 'Two fled out back',
                },
                {
                    id: 'office',
                    kind: 'BUILDING',
                    name: 'Foreman Office',
                    location: 'dock',
                    state: 'ACTIVE',
                    knowledge: 'KNOWN',
                    notEntered: false,
                },
                {
                    id: 'keycard',
                    kind: 'LOOT',
                    name: 'Override Keycard',
                    location: 'meat-locker',
                    state: 'ACTIVE',
                    knowledge: 'UNREVEALED',
                    detail: 'Lies under a crate',
                    cause: 'Hidden by foreman',
                },
            ],
        };

        const summary = buildJobCommitSummary({
            jobKind: 'map-updater',
            output: { ok: true, changed: true, action: 'UPDATE_EXISTING', siteRoot: 'Bodega 9 Cold Storage' },
            loreWrite: { operations: [{ op: 'setMap', id: 'LOC:1135', document: afterDoc }] },
            loreResult: { affectedIds: ['LOC:1135'], created: [] },
            componentWrites: [
                {
                    component: 'scheduler',
                    operations: [
                        { type: 'set', path: 'mapUpdaterLastRunChatLength' },
                        { type: 'set', path: 'mapUpdaterLastRunAt' },
                    ],
                },
                {
                    component: 'map',
                    operations: [
                        { type: 'set', path: 'mapUpdaterLastSiteRoot' },
                        { type: 'set', path: 'mapEvolutionThreadsBySite' },
                    ],
                },
            ],
            componentRevisions: { scheduler: 4, map: 6 },
            beforeMaps: new Map([['loc:1135', { label: 'Bodega 9 Cold Storage', document: beforeDoc }]]),
            afterMaps: new Map([['loc:1135', { label: 'Bodega 9 Cold Storage', document: afterDoc }]]),
            beforeThreadsBySite: { 'LOC:1135': [] },
            afterThreadsBySite: {
                'LOC:1135': [
                    { id: 'op1:0', op: 'SET_AREA', subjectId: 'freezer', cause: 'Party forced the door' },
                    { id: 'op1:1', op: 'SET_CONNECTION', subjectId: 'dock->freezer', cause: 'Cut with bolt cutters', actor: 'party' },
                    { id: 'op1:2', op: 'REMOVE_ASSET', subjectId: 'lock', cause: 'Discarded on floor', actor: 'party' },
                ],
            },
        });

        expect(summary.items).toEqual([
            { label: 'Site: Bodega 9 Cold Storage · UPDATE_EXISTING' },
            { label: 'Map updated [LOC:1135] Bodega 9 Cold Storage' },
            { label: 'Added area: Meat Locker [DISCOVERED]', detail: 'geometry: "Hanging hooks" · connected to Cold Storage [OPEN]' },
            { label: 'Updated area: Cold Storage', detail: 'knowledge: UNREVEALED → VISITED · +geometry: "Frost coats the shelving" · cause: Party forced the door' },
            { label: 'Route updated: Loading Dock ↔ Cold Storage', detail: 'state: LOCKED → OPEN · detail: "Chained" → "Chain cut" · cause: Cut with bolt cutters (by party)' },
            { label: 'Added LOOT: Override Keycard', detail: 'in Meat Locker · ACTIVE · UNREVEALED · Lies under a crate · cause: Hidden by foreman' },
            { label: 'Moved CREATURE: Marcus Vance', detail: 'location: Loading Dock → Cold Storage · state: ACTIVE → ALERTED · detail: "On watch" → "Holding a wrench" · cause: Heard the chain snap (by Marcus Vance)' },
            { label: 'Updated GROUP: Night Shift', detail: 'count: 4 → 2 · cause: Two fled out back' },
            { label: 'Updated BUILDING: Foreman Office', detail: 'entered' },
            { label: 'Removed OBJECT: Padlock', detail: 'was in Loading Dock · last state: ACTIVE · cause: Discarded on floor (by party)' },
        ]);
    });

    test('summarizes observation-only playerMemory shifts without duplicating live diffs', () => {
        const baseDoc = {
            site: 'Cistern',
            kind: 'DUNGEON',
            areas: [{ id: 'hall', name: 'Main Hall', knowledge: 'VISITED', geometry: [], connections: [] }],
            assets: [
                { id: 'trap', kind: 'TRAP', name: 'Floor Spike', location: 'hall', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Armed' },
                { id: 'hidden', kind: 'TRAP', name: 'Secret Dart', location: 'hall', state: 'ACTIVE', knowledge: 'UNREVEALED' },
            ],
        };
        const beforeDoc = {
            ...baseDoc,
            playerMemory: {
                assets: [
                    { id: 'trap', record: { id: 'trap', kind: 'TRAP', name: 'Floor Spike', location: 'hall', state: 'ACTIVE', knowledge: 'UNREVEALED', detail: '' } },
                ],
            },
        };
        const afterDoc = { ...baseDoc };

        const summary = buildJobCommitSummary({
            jobKind: 'map-updater',
            output: { ok: true, changed: true, action: 'UPDATE_EXISTING', siteRoot: 'Cistern' },
            loreWrite: { operations: [{ op: 'setMap', id: 'LOC:9', document: afterDoc }] },
            loreResult: { affectedIds: ['LOC:9'], created: [] },
            beforeMaps: new Map([['loc:9', { label: 'Cistern', document: beforeDoc }]]),
            afterMaps: new Map([['loc:9', { label: 'Cistern', document: afterDoc }]]),
        });

        expect(summary.items).toEqual([
            { label: 'Site: Cistern · UPDATE_EXISTING' },
            { label: 'Map observed [LOC:9] Cistern' },
            { label: 'Observed TRAP: Floor Spike', detail: 'knowledge: UNREVEALED → KNOWN · detail: "Armed"' },
        ]);
    });

    test('resolves entry labels from entries.label and handles create map, removeMap, and setFields', () => {
        const sqlSeen = [];
        const database = {
            prepare(sql) {
                sqlSeen.push(sql);
                return { get: () => ({ label: 'Watchtower' }) };
            },
        };
        const summary = buildJobCommitSummary({
            jobKind: 'map-architect',
            output: { ok: true, changed: true, createdMap: true, siteRoot: 'Watchtower' },
            database,
            scopeId: 'chat-1',
            loreWrite: {
                operations: [
                    {
                        op: 'create',
                        book: 'Locations',
                        entry: { comment: 'Watchtower' },
                        map: { document: { kind: 'INTERIOR', areas: [{ id: 'a' }, { id: 'b' }], assets: [{ id: 'x' }] } },
                    },
                    { op: 'setFields', id: 'LOC:7', patch: { Owner: 'City Guard', Status: 'Active' } },
                    { op: 'removeMap', id: 'LOC:4' },
                ],
            },
            loreResult: { affectedIds: ['LOC:12', 'LOC:7', 'LOC:4'], created: [{ operationIndex: 0, id: 'LOC:12' }] },
            beforeMaps: new Map([['loc:4', { label: 'Old Tower', document: { kind: 'DUNGEON', areas: [{ id: 'r1' }], assets: [] } }]]),
        });

        expect(sqlSeen.some(sql => sql.includes('e.label') && !sql.includes('e.title'))).toBe(true);
        expect(summary.items).toEqual([
            { label: 'Site: Watchtower · CREATE_MAP' },
            { label: 'Created [LOC:12] Watchtower (Locations)', detail: 'INTERIOR · 2 areas · 1 asset' },
            { label: 'Updated fields [LOC:7] Watchtower', detail: 'Owner, Status' },
            { label: 'Removed map [LOC:4] Old Tower', detail: 'DUNGEON · 1 area · 0 assets' },
        ]);
    });

    test('summarizes map evolution sites and time advancement', () => {
        const summary = buildJobCommitSummary({
            jobKind: 'map-evolution',
            output: {
                changed: true,
                timeLabel: 'Day 3, 14:00',
                sites: [
                    { siteRoot: 'Crypt', entryId: 'LOC:5', trigger: 'manual', changed: true },
                    { siteRoot: 'Town', entryId: 'LOC:2', trigger: 'timer', changed: false },
                ],
            },
            componentWrites: [
                { component: 'map', operations: [{ type: 'set', path: 'mapEvolutionBacklogBySite' }] },
            ],
            componentRevisions: { map: 4 },
        });

        expect(summary.items).toEqual([
            { label: 'Evolved: Crypt [LOC:5] (manual)' },
            { label: 'Time: Day 3, 14:00' },
            { label: 'Component: map (rev 4)', detail: 'mapEvolutionBacklogBySite' },
        ]);
    });

    test('summarizes state tracker commits and XP awards without duplicating tracker component line', () => {
        const summary = buildJobCommitSummary({
            jobKind: 'state-tracker',
            output: {
                changed: true,
                memoLength: 1420,
                statDiffApplied: 2,
                statusDurationApplied: 1,
                relationshipApplied: 1,
                relationshipCommands: 1,
                longRest: true,
            },
            componentWrites: [{ component: 'tracker', operations: [{ type: 'set', path: 'currentMemo' }] }],
            componentRevisions: { tracker: 12 },
            trackerXp: { awards: [{ name: 'Lyra' }] },
        });

        expect(summary.items).toEqual([
            { label: 'Memo updated (1420 chars)' },
            { label: 'Stat/slot edits applied: 2' },
            { label: 'Status durations applied: 1' },
            { label: 'Relationships updated: 1/1' },
            { label: 'Long rest recorded' },
            { label: 'XP awards committed: 1', detail: 'Lyra' },
        ]);
    });

    test('truncates summaries exceeding 32 items', () => {
        const operations = Array.from({ length: 40 }, (_, i) => ({ op: 'delete', id: `ITM:${i + 1}` }));
        const summary = buildJobCommitSummary({
            jobKind: 'lorebook-cleanup',
            output: { changed: true },
            loreWrite: { operations },
            loreResult: { affectedIds: operations.map(op => op.id), created: [] },
        });

        expect(summary.items).toHaveLength(32);
        expect(summary.truncated).toBe(true);
        expect(summary.totalCount).toBe(40);
    });
});
