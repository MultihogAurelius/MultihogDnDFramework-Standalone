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
