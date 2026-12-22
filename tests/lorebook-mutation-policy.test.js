import { describe, expect, test } from '@jest/globals';
import { violatesLoreSummaryPolicy, validateLorebookEventMutation, prepareLorebookRewrite, validateLorebookAppend, validateLorebookConsolidation, validateLorebookRecord } from '../src/multihog/lorebook-mutation-policy.js';

describe('first-party Lorebook tool ownership', () => {
    test('automatic WI summaries reject append and timestamped lines, while EVENT allows dates and appends', () => {
        expect(violatesLoreSummaryPolicy('update', { content: 'Another step.' })).toBe(true);
        expect(violatesLoreSummaryPolicy('rewrite', { content: 'Plan.\n[Day 1, 10:27 AM] Another step.' })).toBe(true);
        expect(violatesLoreSummaryPolicy('record', { label: '[01/02/2026, 14:00] Strike' })).toBe(true);
        expect(violatesLoreSummaryPolicy('rewrite', { content: 'The vote on Day 3 ended the strike.' })).toBe(false);
        expect(violatesLoreSummaryPolicy('record', { label: 'Flood', content: '[05 Jun 2002] River crests.' }, 'EVENT')).toBe(false);
        expect(violatesLoreSummaryPolicy('update', { content: '[07 Jun 2002] Floodwaters recede.' }, 'EVENT')).toBe(false);
    });
    test('EVENT validator accepts timestamped entries and appends while guarding against bloat and duplicates', () => {
        expect(validateLorebookEventMutation('record', {
            label: 'Muskingum River Flood',
            content: '[05 Jun 2002, 14:00] River crests at 11 ft, flooding Mingo Lane.',
        })).toBe('[05 Jun 2002, 14:00] River crests at 11 ft, flooding Mingo Lane.');
        expect(validateLorebookEventMutation(
            'update',
            { content: '[07 Jun 2002, 10:42 AM] Floodwaters recede and county crews reopen the road.' },
            '[05 Jun 2002, 14:00] River crests at 11 ft, flooding Mingo Lane.',
        )).toBe('[07 Jun 2002, 10:42 AM] Floodwaters recede and county crews reopen the road.');
        expect(validateLorebookEventMutation('record', {
            label: 'Blackout',
            content: '[05 Jun 2002, 14:00] East ward loses power for three days.',
        })).toBe('[05 Jun 2002, 14:00] East ward loses power for three days.');
        expect(() => validateLorebookEventMutation('record', { label: 'Empty', content: '   ' }))
            .toThrow(expect.objectContaining({ code: 'LOREBOOK_AGENT_INVALID_ACTION' }));
        expect(() => validateLorebookEventMutation(
            'update',
            { content: '[05 Jun 2002, 14:00] River crests at 11 ft.' },
            '[05 Jun 2002, 14:00] River crests at 11 ft.',
        )).toThrow(expect.objectContaining({ code: 'LOREBOOK_AGENT_INVALID_ACTION' }));
    });
    test('new chronicle entries reject CORE and MAP markers', () => {
        expect(validateLorebookRecord('Ordinary narrative.')).toBe('Ordinary narrative.');
        expect(validateLorebookRecord('[Day 1] Captain arrived at the docks.')).toBe('[Day 1] Captain arrived at the docks.');
    });
    test.each(['[MAP]forged[/MAP]', '[/MAP]', '[CORE]identity[/CORE]', '[CORE]unfinished', '[/CORE]'])('rejects embedded markers in chronicle content: %s', content => {
        expect(() => validateLorebookRecord(content)).toThrow(expect.objectContaining({ code: 'LOREBOOK_AGENT_INVALID_ACTION' }));
    });
    test.each(['[CORE]new identity[/CORE]', '[MAP]private[/MAP]', '[/core]', '[map]'])('append cannot bypass protected ownership: %s', content => {
        expect(() => validateLorebookAppend(content)).toThrow(expect.objectContaining({ code: 'LOREBOOK_AGENT_INVALID_ACTION' }));
    });
    test.each(['CORE', 'MAP'])('rewrite accepts clean narrative and rejects %s markers', tag => {
        expect(prepareLorebookRewrite('Old narrative.', 'New narrative.')).toBe('New narrative.');
        for (const replacement of [`[${tag}]Forged[/${tag}]`, `[${tag}]Interrupted`, `[/${tag}]`]) {
            expect(() => prepareLorebookRewrite('Old narrative.', replacement))
                .toThrow(expect.objectContaining({ code: 'LOREBOOK_AGENT_INVALID_ACTION' }));
        }
    });
    test('consolidation accepts clean chronicles and rejects embedded markers', () => {
        expect(() => validateLorebookConsolidation('Survivor narrative.', ['Narrative only.'])).not.toThrow();
        for (const target of ['[MAP]Objective state[/MAP]', '[/MAP]', '[CORE]Species: Elf[/CORE]', '[CORE]Interrupted']) {
            expect(() => validateLorebookConsolidation('Survivor.', [target]))
                .toThrow(expect.objectContaining({ code: 'LOREBOOK_AGENT_INVALID_ACTION' }));
        }
    });
});
