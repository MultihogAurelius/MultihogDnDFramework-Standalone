import { describe, expect, it, vi } from 'vitest';
import { createServerRunSync } from '../src/features/generation/server-run-sync.js';

function setup() {
    const calls = { tracker: [], agent: [] };
    const deps = {
        getActiveChatId: vi.fn(() => 'chat-1'),
        setTrackerBusy: busy => calls.tracker.push(busy),
        setAgentBusy: busy => calls.agent.push(busy),
        refreshCampaign: vi.fn(),
    };
    return { apply: createServerRunSync(deps), deps, calls };
}
const run = (status, jobs, overrides = {}) => ({ id: 'run-1', chatId: 'chat-1', status, jobs, ...overrides });
const job = (kind, status) => ({ kind, status });

describe('server-owned run status', () => {
    it('keeps the agent busy while required cleanup runs or awaits retry', () => {
        const { apply, calls } = setup();
        apply(run('streaming', [job('lorebook-agent', 'succeeded'), job('lorebook-cleanup', 'running')], { updatedAt: 1 }));
        apply(run('streaming', [job('lorebook-cleanup', 'waiting_retry')], { updatedAt: 2 }));
        expect(calls.agent).toEqual([true]);
        apply(run('finalized', [job('lorebook-cleanup', 'succeeded')], { updatedAt: 3 }));
        expect(calls.agent).toEqual([true, false]);
    });

    it('tracks busy indicators, but never guesses a component commit from job success', () => {
        const { apply, deps, calls } = setup();
        apply(run('streaming', [job('state-tracker', 'running'), job('lorebook-agent', 'queued')]));
        apply(run('streaming', [job('state-tracker', 'succeeded'), job('lorebook-agent', 'waiting_retry')]));
        apply(run('finalized', [job('state-tracker', 'succeeded'), job('lorebook-agent', 'succeeded')]));
        expect(calls.tracker).toEqual([true, false]);
        expect(calls.agent).toEqual([true, false]);
        expect(deps.refreshCampaign).not.toHaveBeenCalled();
    });

    it('ignores a foreign run without clearing the active chat busy indicator', () => {
        const { apply, calls } = setup();
        apply(run('streaming', [job('state-tracker', 'running')]));
        apply(run('finalized', [], { id: 'foreign', chatId: 'chat-2' }));
        expect(calls.tracker).toEqual([true]);
    });

    it('a late terminal snapshot cannot clear activity belonging to a different run in the same chat', () => {
        const { apply, calls } = setup();
        apply(run('streaming', [job('state-tracker', 'running')], { id: 'new-run' }));
        apply(run('finalized', [], { id: 'old-run' }));
        expect(calls.tracker).toEqual([true]);
        apply(run('finalized', [], { id: 'new-run' }));
        expect(calls.tracker).toEqual([true, false]);
    });

    it('resets status on core navigation, even when the next status belongs to the old chat', () => {
        const { apply, deps, calls } = setup();
        apply(run('streaming', [job('state-tracker', 'running')]));
        deps.getActiveChatId.mockReturnValue('chat-2');
        apply(run('finalized', []));
        expect(calls.tracker).toEqual([true, false]);
        apply(run('streaming', [job('lorebook-agent', 'running')], { chatId: 'chat-2' }));
        apply.reset();
        expect(calls.agent).toEqual([true, false]);
    });

    it('ignores stale snapshots but accepts an explicitly retried failed run', () => {
        const { apply, calls } = setup();
        apply(run('barrier_failed', [], { updatedAt: 5 }));
        apply(run('streaming', [job('state-tracker', 'running')], { updatedAt: 4 }));
        expect(calls.tracker).toEqual([]);
        apply(run('streaming', [job('state-tracker', 'running')], { updatedAt: 6 }));
        expect(calls.tracker).toEqual([true]);
        apply(run('finalized', [], { updatedAt: 7 }));
        expect(calls.tracker).toEqual([true, false]);
    });

    it('reports job transitions once by immutable job ID and never reports another chat', () => {
        const onTrackerProgress = vi.fn();
        const apply = createServerRunSync({ getActiveChatId: () => 'chat-1', setTrackerBusy: () => {}, setAgentBusy: () => {}, onTrackerProgress });
        const jobs = [{ id: 'job-1', kind: 'state-tracker', status: 'running', attempts: 1 }];
        apply(run('streaming', jobs, { mode: 'manual', updatedAt: 1 }));
        apply(run('streaming', jobs, { mode: 'manual', updatedAt: 2 }));
        expect(onTrackerProgress).toHaveBeenCalledTimes(1);
        apply(run('finalized', [{ ...jobs[0], status: 'succeeded', output: { changed: true } }], { mode: 'manual', updatedAt: 3 }));
        expect(onTrackerProgress).toHaveBeenLastCalledWith('result', 'State Tracker committed an update.',
            { chatId: 'chat-1', generationId: 'run-1', jobId: 'job-1', variantId: null, serverOwned: true });
        apply(run('streaming', jobs, { chatId: 'chat-2', updatedAt: 4 }));
        expect(onTrackerProgress).toHaveBeenCalledTimes(2);
    });

    it('reports a new retry attempt even when its public status is still waiting_retry', () => {
        const onTrackerProgress = vi.fn();
        const apply = createServerRunSync({ getActiveChatId: () => 'chat-1', setTrackerBusy: () => {}, setAgentBusy: () => {}, onTrackerProgress });
        const retry = { id: 'job-1', kind: 'state-tracker', status: 'waiting_retry', attempts: 1 };
        apply(run('streaming', [retry], { updatedAt: 1 }));
        apply(run('streaming', [retry], { updatedAt: 2 }));
        expect(onTrackerProgress).toHaveBeenCalledTimes(1);
        apply(run('streaming', [{ ...retry, attempts: 2 }], { updatedAt: 3 }));
        expect(onTrackerProgress).toHaveBeenCalledTimes(2);
        expect(onTrackerProgress.mock.calls.every(([type]) => type === 'error')).toBe(true);
    });

    it('shows skipped spell-slot edits once in the Tracker terminal for the active chat', () => {
        const onTrackerProgress = vi.fn();
        const apply = createServerRunSync({ getActiveChatId: () => 'chat-1', setTrackerBusy: () => {}, setAgentBusy: () => {}, onTrackerProgress });
        const notice = 'Lyra · level 1 slot unchanged. There are too few available slots. Review the sheet manually.';
        const result = run('finalized', [{ id: 'tracker-1', kind: 'state-tracker', status: 'succeeded',
            output: { changed: false, statDiffNotices: [notice] } }], { updatedAt: 1 });
        apply({ ...result, chatId: 'other-chat' });
        expect(onTrackerProgress).not.toHaveBeenCalled();
        apply(result);
        apply({ ...result, updatedAt: 2 });
        expect(onTrackerProgress).toHaveBeenCalledTimes(2);
        expect(onTrackerProgress).toHaveBeenLastCalledWith('result', notice, expect.objectContaining({ jobId: 'tracker-1' }));
    });

    it('reports only actively running terminal tabs and clears them on finish or reset', () => {
        const tabs = [];
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            setWorkingTabs: next => tabs.push(next),
        });
        apply(run('streaming', [
            { id: 'n1', kind: 'narrator', status: 'running', attempts: 1 },
            { id: 't1', kind: 'state-tracker', status: 'queued' },
            { id: 'u1', kind: 'map-updater', status: 'running' },
        ], {
            updatedAt: 1,
            activity: [{ sequence: 1, jobId: 'n1', attempt: 1, source: 'map-architect', stage: 'topology' }],
        }));
        expect(tabs).toEqual([['map_architect', 'map_updater']]);
        apply(run('streaming', [
            { id: 'n1', kind: 'narrator', status: 'running', attempts: 1 },
            { id: 't1', kind: 'state-tracker', status: 'running' },
            { id: 'u1', kind: 'map-updater', status: 'succeeded' },
        ], {
            updatedAt: 2,
            activity: [
                { sequence: 1, jobId: 'n1', attempt: 1, source: 'map-architect', stage: 'topology' },
                { sequence: 2, jobId: 'n1', attempt: 1, source: 'map-architect', stage: 'tool-finished' },
            ],
        }));
        expect(tabs).toEqual([['map_architect', 'map_updater'], ['state_tracker']]);
        apply.reset();
        expect(tabs).toEqual([['map_architect', 'map_updater'], ['state_tracker'], []]);
    });

    it('suppresses skipped automatic agent jobs without activity stages', () => {
        const onAgentProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            onAgentProgress,
        });
        apply(run('finalized', [
            { id: 'evo-1', kind: 'map-evolution', status: 'succeeded', attempts: 1, output: { changed: false, skipped: 'not_due' } },
            { id: 'evo-2', kind: 'map-evolution', status: 'succeeded', attempts: 1, output: { changed: false, skipped: 'no_maps' } },
            { id: 'evo-3', kind: 'map-evolution', status: 'succeeded', attempts: 1, output: { changed: false, skipped: 'baseline' } },
            { id: 'evo-4', kind: 'map-evolution', status: 'succeeded', attempts: 1, output: { changed: false, skipped: 'disabled' } },
            { id: 'upd-1', kind: 'map-updater', status: 'succeeded', attempts: 1, output: { changed: false, skipped: 'not_due' } },
            { id: 'upd-2', kind: 'map-updater', status: 'succeeded', attempts: 1, output: { changed: false, skipped: 'no_active_map' } },
            { id: 'lore-1', kind: 'lorebook-agent', status: 'succeeded', attempts: 1, output: { skipped: 'not_due' } },
            { id: 'clean-1', kind: 'lorebook-cleanup', status: 'succeeded', attempts: 1, output: { skipped: 'cleanup_not_due' } },
        ], { updatedAt: 1 }));
        expect(onAgentProgress).not.toHaveBeenCalled();
    });

    it('shows book and per-book chunk progress for an import, including retries', () => {
        const onAgentProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1', setTrackerBusy: () => {}, setAgentBusy: () => {}, onAgentProgress,
        });
        const first = { id: 'chunk-a', kind: 'lorebook-agent', attempts: 1, status: 'running',
            payload: { manualChunk: 0, worldImportProgress: { bookNumber: 1, bookCount: 2, chunkNumber: 1, chunkCount: 3 } } };
        const nextBook = { id: 'chunk-b', kind: 'lorebook-agent', attempts: 1, status: 'running',
            payload: { manualChunk: 3, worldImportProgress: { bookNumber: 2, bookCount: 2, chunkNumber: 1, chunkCount: 1 } } };
        apply(run('streaming', [first], { updatedAt: 1 }));
        apply(run('streaming', [first], { updatedAt: 2 }));
        apply(run('streaming', [nextBook, { ...first, status: 'succeeded', output: { changed: true } }], { updatedAt: 3 }));
        apply(run('streaming', [{ ...nextBook, status: 'waiting_retry', error: { message: 'Temporary provider error.' } }], { updatedAt: 4 }));
        expect(onAgentProgress.mock.calls.map(([type, content, metadata]) => [type, content, metadata.source])).toEqual([
            ['progress', 'World Import · Book 1/2 · Chunk 1/3 is running…', 'lorebook_agent'],
            ['finish', 'World Import · Book 1/2 · Chunk 1/3 saved changes.', 'lorebook_agent'],
            ['progress', 'World Import · Book 2/2 · Chunk 1/1 is running…', 'lorebook_agent'],
            ['error', 'World Import · Book 2/2 · Chunk 1/1 will retry. Temporary provider error.', 'lorebook_agent'],
        ]);
    });

    it('reports real model no-ops, changed runs, staged skips, and manual skipped runs', () => {
        const onAgentProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            onAgentProgress,
        });
        apply(run('finalized', [
            { id: 'evo-noop', kind: 'map-evolution', status: 'succeeded', attempts: 1, output: { changed: false, sites: [{ siteRoot: 'Crypt', changed: false }] } },
            { id: 'upd-noop', kind: 'map-updater', status: 'succeeded', attempts: 1, output: { changed: false, noop: true, skipped: null } },
            { id: 'evo-chg', kind: 'map-evolution', status: 'succeeded', attempts: 1, output: { changed: true } },
            { id: 'upd-exit', kind: 'map-updater', status: 'succeeded', attempts: 1, output: { changed: false, skipped: 'no_active_map' } },
        ], {
            id: 'run-1',
            updatedAt: 1,
            activity: [{ sequence: 1, jobId: 'upd-exit', attempt: 1, source: 'map-updater', stage: 'updater-exit' }],
        }));
        apply(run('finalized', [
            { id: 'clean-man', kind: 'lorebook-cleanup', status: 'succeeded', attempts: 1, output: { skipped: 'no_cleanup_candidates' } },
        ], { id: 'run-2', mode: 'manual', updatedAt: 2 }));

        expect(onAgentProgress.mock.calls.map(([type, content, meta]) => [type, content, meta.source, meta.jobId])).toEqual([
            ['progress', 'Checking the site the party just left…', 'map_updater', 'upd-exit'],
            ['finish', 'World Evolution finished with no changes.', 'map_evolution', 'evo-noop'],
            ['finish', 'Map Updater finished with no changes.', 'map_updater', 'upd-noop'],
            ['finish', 'World Evolution saved changes.', 'map_evolution', 'evo-chg'],
            ['finish', 'Map Updater finished with no changes.', 'map_updater', 'upd-exit'],
            ['finish', 'Lorebook Cleanup finished with no changes.', 'lorebook_agent', 'clean-man'],
        ]);
    });

    it('retires an orphaned non-terminal run when a newer run arrives, even if already aborted', () => {
        const tabs = [];
        const { apply, calls } = (() => {
            const c = { tracker: [], agent: [] };
            return {
                calls: c,
                apply: createServerRunSync({
                    getActiveChatId: () => 'chat-1',
                    setTrackerBusy: busy => c.tracker.push(busy),
                    setAgentBusy: busy => c.agent.push(busy),
                    setWorkingTabs: next => tabs.push(next),
                }),
            };
        })();

        apply(run('streaming', [
            { id: 'upd-old', kind: 'map-updater', status: 'running', attempts: 1 },
        ], { id: 'old-run', createdAt: 100, updatedAt: 105 }));
        expect(calls.agent).toEqual([true]);
        expect(tabs.at(-1)).toEqual(['map_updater']);

        apply(run('aborted', [
            { id: 'nar-new', kind: 'narrator', status: 'cancelled', attempts: 1 },
        ], { id: 'new-run', createdAt: 200, updatedAt: 200 }));
        expect(calls.agent).toEqual([true, false]);
        expect(tabs.at(-1)).toEqual([]);
    });

    it('does not let a late finalized snapshot with an older createdAt clear a newer active run', () => {
        const { apply, calls } = setup();
        apply(run('streaming', [job('state-tracker', 'running')], { id: 'new-run', createdAt: 200, updatedAt: 200 }));
        apply(run('finalized', [], { id: 'old-run', createdAt: 100, updatedAt: 250 }));
        expect(calls.tracker).toEqual([true]);
        apply(run('finalized', [], { id: 'new-run', createdAt: 200, updatedAt: 260 }));
        expect(calls.tracker).toEqual([true, false]);
    });

    it('emits lorebook agent and cleanup tool calls to the lorebook_agent terminal', () => {
        const onAgentProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            onAgentProgress,
        });
        apply(run('streaming', [
            { id: 'lb-1', kind: 'lorebook-agent', status: 'running', attempts: 1 },
        ], {
            id: 'run-lb',
            updatedAt: 1,
            activity: [
                { sequence: 1, jobId: 'lb-1', attempt: 1, source: 'lorebook-agent', stage: 'tool-read-entry', detail: 'Karrow Ford (LOC:3)' },
                { sequence: 2, jobId: 'lb-1', attempt: 1, source: 'lorebook-agent', stage: 'tool-grep-lore', detail: 'bridge toll' },
            ],
        }));
        apply(run('finalized', [
            { id: 'lb-1', kind: 'lorebook-agent', status: 'succeeded', attempts: 1, output: { changed: true } },
        ], {
            id: 'run-lb',
            updatedAt: 2,
            activity: [
                { sequence: 1, jobId: 'lb-1', attempt: 1, source: 'lorebook-agent', stage: 'tool-read-entry', detail: 'Karrow Ford (LOC:3)' },
                { sequence: 2, jobId: 'lb-1', attempt: 1, source: 'lorebook-agent', stage: 'tool-grep-lore', detail: 'bridge toll' },
                { sequence: 3, jobId: 'lb-1', attempt: 1, source: 'lorebook-agent', stage: 'tool-commit', detail: 'update (1)' },
            ],
        }));

        expect(onAgentProgress.mock.calls.map(([type, content, meta]) => [type, content, meta.source, meta.jobId])).toEqual([
            ['tool', 'Reading entry: Karrow Ford (LOC:3)', 'lorebook_agent', 'lb-1'],
            ['tool', 'Searching lore: "bridge toll"', 'lorebook_agent', 'lb-1'],
            ['tool', 'Committing: update (1)', 'lorebook_agent', 'lb-1'],
            ['finish', 'Lorebook Agent saved changes.', 'lorebook_agent', 'lb-1'],
        ]);
    });

    it('emits nested Map Architect completion to the map_architect terminal when map-updater finishes', () => {
        const onAgentProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            onAgentProgress,
        });
        const activity = [
            { sequence: 1, jobId: 'upd-1', attempt: 1, source: 'map-architect', stage: 'placement', detail: 'Batch 1 of 2' },
            { sequence: 2, jobId: 'upd-1', attempt: 1, source: 'map-architect', stage: 'save' },
        ];
        apply(run('streaming', [
            { id: 'upd-1', kind: 'map-updater', status: 'running', attempts: 1 },
        ], { id: 'run-map', updatedAt: 1, activity }));
        apply(run('finalized', [
            { id: 'upd-1', kind: 'map-updater', status: 'succeeded', attempts: 1, output: { changed: true, createdMap: true, siteRoot: 'Oakvale' } },
        ], { id: 'run-map', updatedAt: 2, activity }));

        expect(onAgentProgress.mock.calls.map(([type, content, meta]) => [type, content, meta.source, meta.jobId])).toEqual([
            ['progress', expect.stringContaining('Populating the map (Batch 1 of 2)…'), 'map_architect', 'upd-1'],
            ['progress', 'Saving the map…', 'map_architect', 'upd-1'],
            ['finish', 'Map Updater saved changes.', 'map_updater', 'upd-1'],
            ['finish', 'Map saved: Oakvale.', 'map_architect', 'upd-1'],
        ]);
    });

    it('surfaces updater-failed detail and nested Map Architect failure instead of reporting no changes', () => {
        const onAgentProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            onAgentProgress,
        });
        const activity = [
            { sequence: 1, jobId: 'upd-fail', attempt: 1, source: 'map-architect', stage: 'topology' },
            { sequence: 2, jobId: 'upd-fail', attempt: 1, source: 'map-updater', stage: 'updater-failed',
                detail: 'Oakvale (1/3, will retry): Topology missing entrance.' },
        ];
        apply(run('finalized', [{
            id: 'upd-fail',
            kind: 'map-updater',
            status: 'succeeded',
            attempts: 1,
            output: {
                ok: false,
                changed: false,
                action: 'ERROR',
                siteRoot: 'Oakvale',
                failedAttempts: 1,
                paused: false,
                error: { code: 'MAP_ARCHITECT_TOPOLOGY_INVALID', message: 'Topology missing entrance.' },
            },
        }], { id: 'run-fail', updatedAt: 1, activity }));

        expect(onAgentProgress.mock.calls.map(([type, content, meta]) => [type, content, meta.source, meta.jobId])).toEqual([
            ['progress', 'Designing the map layout…', 'map_architect', 'upd-fail'],
            ['error', 'Map Agent failed: Oakvale (1/3, will retry): Topology missing entrance.', 'map_updater', 'upd-fail'],
            ['error', 'Map Architect failed. Topology missing entrance.', 'map_architect', 'upd-fail'],
        ]);
    });

    it('reports full error when activity detail was truncated and reports paused state clearly', () => {
        const onAgentProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            onAgentProgress,
        });
        const longMessage = 'Save rejected: ' + 'x'.repeat(260);
        const activity = [
            { sequence: 1, jobId: 'upd-pause', attempt: 1, source: 'map-architect', stage: 'save' },
            { sequence: 2, jobId: 'upd-pause', attempt: 1, source: 'map-updater', stage: 'updater-create-paused',
                detail: `Oakvale (3/3): ${longMessage}`.slice(0, 240) },
        ];
        apply(run('finalized', [{
            id: 'upd-pause',
            kind: 'map-updater',
            status: 'succeeded',
            attempts: 1,
            output: {
                ok: false,
                changed: false,
                action: 'ERROR',
                siteRoot: 'Oakvale',
                failedAttempts: 3,
                paused: true,
                error: { code: 'MAP_ARCHITECT_SAVE_FAILED', message: longMessage },
            },
        }], { id: 'run-pause', updatedAt: 1, activity }));

        expect(onAgentProgress.mock.calls.map(([type, content, meta]) => [type, content, meta.source])).toEqual([
            ['progress', 'Saving the map…', 'map_architect'],
            ['error', expect.stringContaining('Map creation paused after repeated failures: Oakvale (3/3):'), 'map_updater'],
            ['error', `Map Updater paused automatic map creation after repeated failures. ${longMessage}`, 'map_updater'],
            ['error', `Map Architect paused after repeated failures. ${longMessage}`, 'map_architect'],
        ]);
    });

    it('suppresses no-change noise when automatic map creation is paused at the retry limit', () => {
        const onAgentProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            onAgentProgress,
        });
        apply(run('finalized', [{
            id: 'upd-skip',
            kind: 'map-updater',
            status: 'succeeded',
            attempts: 1,
            output: { ok: true, changed: false, noop: true, skipped: 'create_map_retry_limit', paused: true },
        }], {
            id: 'run-skip',
            mode: 'reply',
            updatedAt: 1,
            activity: [{ sequence: 1, jobId: 'upd-skip', attempt: 1, source: 'map-updater', stage: 'updater-classify' }],
        }));

        expect(onAgentProgress.mock.calls.map(([type, content, meta]) => [type, content, meta.source])).toEqual([
            ['progress', 'Classifying map changes for this turn…', 'map_updater'],
        ]);
    });

    it('forwards commitSummary on changed finish, nested Map Architect, and State Tracker commits', () => {
        const onAgentProgress = vi.fn();
        const onTrackerProgress = vi.fn();
        const apply = createServerRunSync({
            getActiveChatId: () => 'chat-1',
            setTrackerBusy: () => {},
            setAgentBusy: () => {},
            onAgentProgress,
            onTrackerProgress,
        });
        const mapSummary = { items: [{ label: 'Site: Oakvale · CREATE_MAP' }] };
        const trackerSummary = { items: [{ label: 'Memo updated (900 chars)' }] };
        apply(run('finalized', [
            {
                id: 'upd-1',
                kind: 'map-updater',
                status: 'succeeded',
                attempts: 1,
                output: { changed: true, createdMap: true, siteRoot: 'Oakvale', commitSummary: mapSummary },
            },
            {
                id: 'upd-noop',
                kind: 'map-updater',
                status: 'succeeded',
                attempts: 1,
                output: { changed: false, noop: true, commitSummary: mapSummary },
            },
            {
                id: 'trk-1',
                kind: 'state-tracker',
                status: 'succeeded',
                attempts: 1,
                output: { changed: true, commitSummary: trackerSummary },
            },
        ], {
            id: 'run-summary',
            updatedAt: 1,
            activity: [{ sequence: 1, jobId: 'upd-1', attempt: 1, source: 'map-architect', stage: 'save' }],
        }));

        const updaterFinish = onAgentProgress.mock.calls.find(([type, , meta]) => type === 'finish' && meta.source === 'map_updater' && meta.jobId === 'upd-1');
        const architectFinish = onAgentProgress.mock.calls.find(([type, , meta]) => type === 'finish' && meta.source === 'map_architect' && meta.jobId === 'upd-1');
        const noopFinish = onAgentProgress.mock.calls.find(([type, , meta]) => type === 'finish' && meta.jobId === 'upd-noop');
        expect(updaterFinish[2].commitSummary).toEqual(mapSummary);
        expect(architectFinish[2].commitSummary).toEqual(mapSummary);
        expect(noopFinish[2].commitSummary).toBeUndefined();
        expect(onTrackerProgress.mock.calls[0][2].commitSummary).toEqual(trackerSummary);
    });
});
