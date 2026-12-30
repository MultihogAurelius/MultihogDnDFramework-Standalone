import { describe, expect, test } from '@jest/globals';

import { changes, classifyTurnOutcome, isCorrectionCall, isPlayerDefeated, providerPass, summarizeAgentRecovery, withoutRevision } from '../scripts/spatial-navigation-recovery.js';
import { field, footer, locate, navigationSnapshot, reloadNavigationState, spatialFixture } from '../scripts/spatial-navigation-fixture.js';

const accounting = { start: { phase: 'start' }, finish: { phase: 'finish', usage: {} } };
const provider = overrides => ({
    type: 'provider', scenario: 'scenario', run: 1, turn: 1, accounting, finish: 'stop', tools: [], ...overrides,
});
const turn = (jobs, number = 1) => ({ type: 'turn', scenario: 'scenario', run: 1, turn: number, jobs });
const user = content => ({ role: 'user', content });
const system = content => ({ role: 'system', content });

describe('spatial navigation recovery evidence', () => {
    test('pass identity uses user prompts and only the latest message marks a correction', () => {
        const ordinary = provider({ purpose: 'map-updater', request: { messages: [
            system('PRE-NARRATION BUILDING INTENT POPULATION is described in this system prompt.'),
            user('UPDATE THE ATTACHED MAP\nExact site root: Root\n## CURRENT MAP\nSITE: Root'),
        ] } });
        expect(providerPass(ordinary)).toMatchObject({ siteRoot: 'Root', mode: 'occupancy' });
        expect(isCorrectionCall(ordinary)).toBe(false);

        const correction = user('CORRECTION PASS 1\nVALIDATION ERRORS\n{}\n## SITE EXIT CLEANUP\n## CURRENT MAP\nSITE: Root');
        const corrected = provider({ purpose: 'map-updater', request: { messages: [system('System'), correction] } });
        expect(providerPass(corrected)).toMatchObject({ siteRoot: 'Root', mode: 'exit' });
        expect(isCorrectionCall(corrected)).toBe(true);

        const laterToolRound = provider({ purpose: 'map-updater', request: { messages: [
            system('System'), correction, { role: 'assistant', content: '', tool_calls: [] },
            { role: 'tool', tool_call_id: 'read-1', content: '[LOC:1] Overview' },
        ] } });
        expect(isCorrectionCall(laterToolRound)).toBe(false);
    });

    test('Updater correction passes are distinct from exit passes and scheduled job attempts', () => {
        const job = { id: 'job-u', kind: 'map-updater', status: 'succeeded', attempts: 1, error: null,
            output: { ok: true, changed: true } };
        const initial = provider({ purpose: 'map-updater', runId: 'run-u', jobId: 'job-u', request: { messages: [
            user('UPDATE THE ATTACHED MAP\nExact site root: Root\n## CURRENT MAP\nSITE: Root'),
        ] } });
        const correction = provider({ purpose: 'map-updater', runId: 'run-u', jobId: 'job-u', request: { messages: [
            user('CORRECTION PASS 1\nVALIDATION ERRORS\n{}\n## CURRENT MAP\nSITE: Root'),
        ] } });
        const exit = provider({ purpose: 'map-updater', runId: 'run-u', jobId: 'job-u', request: { messages: [
            user('UPDATE THE ATTACHED MAP\nExact site root: Exit Root\n## SITE EXIT CLEANUP\n## CURRENT MAP\nSITE: Exit Root'),
        ] } });
        const summary = summarizeAgentRecovery([turn([job]), initial, correction, exit]);
        expect(summary.passes).toEqual(expect.arrayContaining([
            expect.objectContaining({ purpose: 'map-updater', mode: 'occupancy', passes: 1,
                cleanFirstShot: 0, recovered: 1, correctionRequests: 1, calls: 2 }),
            expect.objectContaining({ purpose: 'map-updater', mode: 'exit', passes: 1,
                cleanFirstShot: 1, recovered: 0, correctionRequests: 0, calls: 1 }),
        ]));
        expect(summary.jobs).toEqual([expect.objectContaining({ kind: 'map-updater', jobs: 1,
            providerBacked: 1, scheduledRetries: 0, retryRecovered: 0, changed: 1 })]);
    });

    test('Lorebook scheduled retry, tool rounds, and Overview review remain separate', () => {
        const ordinaryJob = { id: 'job-l', kind: 'lorebook-agent', status: 'succeeded', attempts: 2, error: null,
            output: { changed: false, passCount: 4 } };
        const overviewJob = { id: 'job-o', kind: 'lorebook-agent', status: 'succeeded', attempts: 1, error: null,
            output: { changed: false } };
        const previous = 'Private geography\n## PREVIOUS ATTEMPT\nThe previous output was rejected. Follow the original instructions.';
        const initial = provider({ purpose: 'lorebook-agent', jobId: 'job-l', finish: 'tool_calls', tools: [{ name: 'commit' }],
            request: { messages: [user('Private geography\n## ACTIVE MEMORY')] } });
        const retry = provider({ purpose: 'lorebook-agent', jobId: 'job-l', finish: 'tool_calls', tools: [{ name: 'commit' }],
            request: { messages: [user(previous)] } });
        const readRound = provider({ purpose: 'lorebook-agent', jobId: 'job-l', finish: 'tool_calls', tools: [{ name: 'read_entry' }],
            request: { messages: [user(previous), { role: 'assistant', content: '', tool_calls: [] },
                { role: 'tool', tool_call_id: 'read-1', content: '[LOC:1] Overview' }] } });
        const overview = provider({ purpose: 'lorebook-agent', jobId: 'job-o', turn: 2, finish: 'tool_calls', tools: [{ name: 'commit' }],
            request: { messages: [user('## COMMITTED MAP CHANGES\n[]')] } });
        const summary = summarizeAgentRecovery([
            turn([ordinaryJob]), turn([overviewJob], 2), initial, retry, readRound, overview,
        ]);
        expect(summary.passes).toEqual(expect.arrayContaining([
            expect.objectContaining({ purpose: 'lorebook-agent', mode: 'ordinary', passes: 1,
                cleanFirstShot: 0, recovered: 1, correctionRequests: 1, toolRounds: 3, toolErrorRounds: 0, calls: 3 }),
            expect.objectContaining({ purpose: 'lorebook-agent', mode: 'overview-review', passes: 1,
                cleanFirstShot: 1, correctionRequests: 0, calls: 1 }),
        ]));
        expect(summary.jobs).toEqual([expect.objectContaining({ kind: 'lorebook-agent', jobs: 2,
            providerBacked: 2, scheduledRetries: 1, retryRecovered: 1, retryExhausted: 0 })]);
    });

    test('Evolution tool errors count once and job restraint is not failure', () => {
        const evolutionJob = { id: 'job-e', kind: 'map-evolution', status: 'succeeded', attempts: 1, error: null,
            output: { changed: true } };
        const correction = 'CORRECTION PASS 1\nVALIDATION ERRORS\n{}\nSITE EXIT\n## CURRENT MAP\nSITE: Root';
        const initial = provider({ purpose: 'map-evolution', jobId: 'job-e', request: { messages: [
            user('EVOLVE THIS MAP SITE EXIT\nExact site root: Root'),
        ] } });
        const toolCall = provider({ purpose: 'map-evolution', jobId: 'job-e', finish: 'tool_calls', tools: [{ name: 'ResolveClash' }],
            request: { messages: [user(correction)] } });
        const toolError = provider({ purpose: 'map-evolution', jobId: 'job-e', request: { messages: [
            user(correction), { role: 'assistant', content: '', tool_calls: [] },
            { role: 'tool', tool_call_id: 'clash-1', content: '{"error":"clashes must be an array of 1 to 6"}' },
        ] } });
        const restraintJob = { id: 'job-r', kind: 'map-updater', status: 'succeeded', attempts: 1, error: null,
            output: { ok: true, changed: false } };
        const failureJob = { id: 'job-f', kind: 'map-updater', status: 'succeeded', attempts: 1, error: null,
            output: { ok: false, changed: false, action: 'ERROR' } };
        const skippedJob = { id: 'job-s', kind: 'map-evolution', status: 'succeeded', attempts: 1, error: null,
            output: { changed: false, skipped: 'not_due' } };
        const restraint = provider({ purpose: 'map-updater', jobId: 'job-r', turn: 2, request: { messages: [
            user('UPDATE THE ATTACHED MAP\nExact site root: Restraint'),
        ] } });
        const failure = provider({ purpose: 'map-updater', jobId: 'job-f', turn: 3, request: { messages: [
            user('CORRECTION PASS 1\nVALIDATION ERRORS\n{}\n## CURRENT MAP\nSITE: Failure'),
        ] } });
        const summary = summarizeAgentRecovery([
            turn([evolutionJob, skippedJob]), turn([restraintJob], 2), turn([failureJob], 3),
            initial, toolCall, toolError, restraint, failure,
        ]);
        expect(summary.passes).toEqual(expect.arrayContaining([
            expect.objectContaining({ purpose: 'map-evolution', mode: 'site-exit', passes: 1,
                cleanFirstShot: 0, recovered: 1, correctionRequests: 1, toolRounds: 1, toolErrorRounds: 1, calls: 3 }),
            expect.objectContaining({ purpose: 'map-updater', mode: 'occupancy', passes: 2,
                cleanFirstShot: 1, recovered: 0, exhausted: 1 }),
        ]));
        expect(summary.jobs).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'map-evolution', jobs: 2, providerBacked: 1, skipped: 1 }),
            expect.objectContaining({ kind: 'map-updater', jobs: 2, providerBacked: 2,
                failed: 1, restraint: 1, failedNoChange: 1 }),
        ]));
    });

    test('Lorebook content diffs ignore revision-only rows and retain edited prose', () => {
        const before = [{ id: 'LOC:1', revision: 1, entry: { content: 'Old chronicle.', fields: [{ field: 'Overview', content: 'Old overview.' }] } }];
        const revisionOnly = [{ ...before[0], revision: 2 }];
        expect(changes(before, revisionOnly, 'id', withoutRevision).modified).toEqual([]);

        const edited = [{ ...before[0], revision: 2,
            entry: { content: 'Old chronicle.\nNew chronicle.', fields: [{ field: 'Overview', content: 'New overview.' }] } }];
        const modified = changes(before, edited, 'id', withoutRevision).modified;
        expect(modified).toHaveLength(1);
        expect(modified[0].before.entry.content).toBe('Old chronicle.');
        expect(modified[0].after.entry.content).toContain('New chronicle.');
        expect(modified[0].after.entry.fields[0].content).toBe('New overview.');

        const added = changes(before, [...before, { id: 'NPC:2', revision: 1, entry: { content: 'New person.' } }], 'id', withoutRevision).added;
        expect(added).toEqual([expect.objectContaining({ id: 'NPC:2', entry: { content: 'New person.' } })]);
    });

    test('real repository snapshots capture Lorebook chronicle edits', async () => {
        await spatialFixture('interiors', async fixture => {
            const before = navigationSnapshot(fixture);
            const target = before.loreContent.find(row => row.id === 'LOC:2');
            expect(target.entry.content).toEqual(expect.any(String));
            fixture.lore.commitEntries({ scopeId: fixture.chatId, mutationId: 'content-snapshot-test',
                operations: [{ op: 'append', id: target.id, content: 'Snapshot chronicle.' }] });
            const after = navigationSnapshot(fixture);
            const modified = changes(before.loreContent, after.loreContent, 'id', withoutRevision).modified;
            expect(modified).toHaveLength(1);
            expect(modified[0].after.id).toBe('LOC:2');
            expect(modified[0].after.entry.content).toContain('Snapshot chronicle.');
        });
    });

    test('a fresh repository pair reads committed chat and map identity from the disposable world', async () => {
        await spatialFixture(undefined, async fixture => {
            const { chats, chatId, targets } = fixture;
            const initial = chats.getChat(chatId);
            const { canonical, siteId, areaId } = targets.get('hell/inner-sanctum');
            chats.commitChat({ chatId, expectedRevision: initial.revision, loadToken: initial.loadToken,
                mutationId: 'reload-check', operations: [{ type: 'message.append', payload: {
                    name: 'Narrator', is_user: false, mes: 'You pause by the throne.\n\n' + field(canonical),
                } }] });
            const { chat, maps } = reloadNavigationState(fixture);
            expect(chat.messages).toEqual(chats.getChat(chatId).messages);
            expect(maps).toEqual(navigationSnapshot(fixture).maps);
            expect(locate(maps, footer(chat.messages.at(-1).mes).location)).toMatchObject({ siteId, areaId });
        });
    });

    test('distinguishes adjudicated stays, retreats, and legitimate defeats from location errors', () => {
        const previous = { siteId: 'LOC:3', areaId: 'magma-throat' };
        const expected = { siteId: 'LOC:3', areaId: 'lava-bridge' };
        const retreat = { siteId: 'LOC:2', areaId: 'hell-stair' };
        const wrong = { siteId: 'LOC:2', areaId: 'vestry' };

        expect(isPlayerDefeated('[CHARACTER]\nHero: 0/16 HP\n[/CHARACTER]')).toBe(true);
        expect(isPlayerDefeated('[CHARACTER]\nHero: 4/16 HP\nStatus: Unconscious\n[/CHARACTER]')).toBe(true);
        expect(isPlayerDefeated('[CHARACTER]\nHero: 4/16 HP\nStatus: Healthy\n[/CHARACTER]')).toBe(false);

        expect(classifyTurnOutcome({ action: { kind: 'combat' }, expected, previous, finalResolved: expected }))
            .toMatchObject({ outcome: 'matched', failure: null });
        expect(classifyTurnOutcome({ action: { kind: 'combat' }, expected, previous, finalResolved: previous }))
            .toMatchObject({ outcome: 'adjudicated-stay', adjudicatedStop: true, stopKind: 'stay', failure: null });
        expect(classifyTurnOutcome({ action: { kind: 'combat' }, expected, previous, allowRetreatTargets: [retreat], finalResolved: retreat }))
            .toMatchObject({ outcome: 'adjudicated-retreat', adjudicatedStop: true, stopKind: 'retreat', failure: null });
        expect(classifyTurnOutcome({
            action: { kind: 'combat' }, expected, previous, finalResolved: previous,
            memo: '[CHARACTER]\nHero: 0/16 HP\n[/CHARACTER]',
        })).toMatchObject({ outcome: 'defeat', legitimateDefeat: true, failure: null });
        expect(classifyTurnOutcome({ action: { kind: 'stationary' }, expected: previous, previous, finalResolved: wrong }))
            .toMatchObject({ outcome: 'location-error', failure: 'occupancy-mismatch' });
        expect(classifyTurnOutcome({ action: { kind: 'combat' }, expected, previous, finalResolved: wrong }))
            .toMatchObject({ outcome: 'location-error', failure: 'occupancy-mismatch' });
        expect(classifyTurnOutcome({
            action: { kind: 'combat' }, expected, previous, finalResolved: previous,
            narratorError: 'NARRATOR_LOCATION_INVALID',
        })).toMatchObject({ outcome: 'error', failure: 'NARRATOR_LOCATION_INVALID' });
    });

    test('counts Inspection unavailable tool responses as toolErrorRounds', () => {
        const job = { id: 'j1', kind: 'narrator', status: 'succeeded', attempts: 1, error: null, output: {} };
        const round1 = provider({ purpose: 'narrator', jobId: 'j1', finish: 'tool_calls', tools: [{ name: 'inspect_connected_map' }],
            request: { messages: [user('Step forward')] } });
        const round2 = provider({ purpose: 'narrator', jobId: 'j1', request: { messages: [
            user('Step forward'), { role: 'assistant', content: '', tool_calls: [] },
            { role: 'tool', tool_call_id: 'i1', content: 'Inspection unavailable (stale_link): missing entranceAreaId.' },
        ] } });
        const summary = summarizeAgentRecovery([turn([job]), round1, round2]);
        expect(summary.passes).toEqual([expect.objectContaining({
            purpose: 'narrator', toolRounds: 1, toolErrorRounds: 1, recovered: 1,
        })]);
    });
});
