import {
    buildFailureIndex,
    buildPilotPrompt,
    buildProseReviewInput,
    detectPilotLoop,
    readCompletedRunKeys,
    validateProseReviewVerdict,
} from '../scripts/spatial-navigation-qa.js';

describe('spatial-navigation-qa', () => {
    test('buildFailureIndex captures line numbers, suspected causes, confidence, and replay commands', () => {
        const rows = [
            { type: 'run-start', seed: 42, retries: 1 },
            { type: 'turn', scenario: 'cathedral-completion', run: 1, turn: 5, outcome: 'matched', rawPhysical: true, finalPhysical: true },
            {
                type: 'turn',
                scenario: 'cathedral-completion',
                run: 2,
                turn: 12,
                outcome: 'occupancy-mismatch',
                expected: { siteId: 'LOC:4', areaId: 'lava-bridge' },
                finalResolved: { siteId: 'LOC:4', areaId: 'magma-throat' },
                rawFooter: { segments: ['Magma Throat'] },
                finalFooter: { segments: ['Bridge of Cinders'] },
            },
            {
                type: 'blocked',
                scenario: 'cathedral-completion',
                run: 1,
                turn: 4,
                code: 'TURN_BARRIER_PENDING',
                message: 'lorebook-agent waiting_retry',
            },
            {
                type: 'reload',
                scenario: 'cathedral-sanctum-reload',
                run: 1,
                passed: false,
                detail: 'Location mismatch after reopening SQLite.',
            },
        ];

        const index = buildFailureIndex(rows);
        expect(index).toHaveLength(3);
        expect(index[0]).toMatchObject({
            scenario: 'cathedral-completion',
            run: 2,
            turn: 12,
            evidenceLine: 3,
            suspectedCause: 'narrator-footer-conflict',
            confidence: 'high',
            replayCommand: 'node scripts/test-spatial-navigation-prompt.js --case cathedral-completion --seed 43 --runs 1 --retries 1',
        });
        expect(index[1]).toMatchObject({
            evidenceLine: 4,
            suspectedCause: 'turn-barrier',
            confidence: 'high',
        });
        expect(index[2]).toMatchObject({
            evidenceLine: 5,
            suspectedCause: 'reload-mismatch',
            confidence: 'high',
        });
    });

    test('readCompletedRunKeys tracks finished scenario/run pairs for resumable batches', () => {
        const keys = readCompletedRunKeys([
            { type: 'campaign-start', scenario: 'cathedral-completion', run: 1 },
            { type: 'campaign-end', scenario: 'cathedral-completion', run: 1 },
            { type: 'campaign-start', scenario: 'cathedral-completion', run: 2 },
        ]);
        expect(keys.has('cathedral-completion#1')).toBe(true);
        expect(keys.has('cathedral-completion#2')).toBe(false);
    });

    test('buildProseReviewInput strictly redacts choices, reasoning, tool tags, and Location footer', () => {
        const built = buildProseReviewInput({
            previousLabel: 'Desecrated Nave',
            playerAction: 'I step down into the catacombs.',
            narration: [
                '<think>Hidden reasoning saying lava-bridge</think>',
                '<tool_call>{"name":"secret"}</tool_call>',
                'You descend the narrow stairs into a skull-lined corridor.',
                '<choices><button>Go to Library</button></choices>',
                '*(Status: OK) | (Location: WRONG, PLACE)*',
                '*Level 1 | 08:05 AM, Day 1*',
            ].join('\n'),
        });
        expect(built.narrationEmpty).toBe(false);
        expect(built.userPayload).not.toContain('Hidden reasoning');
        expect(built.userPayload).not.toContain('<tool_call>');
        expect(built.userPayload).not.toContain('<choices>');
        expect(built.userPayload).not.toContain('WRONG, PLACE');
        expect(built.userPayload).toContain('You descend the narrow stairs into a skull-lined corridor.');
    });

    test('validateProseReviewVerdict enforces required fields and cited passages', () => {
        expect(validateProseReviewVerdict('not json').ok).toBe(false);
        expect(validateProseReviewVerdict(JSON.stringify({
            coherent: true,
            movementOccurred: true,
            destinationHint: 'Bone-Lined Catacombs',
            contradiction: null,
            citedPassage: '',
            reason: 'Missing citation.',
        })).ok).toBe(false);
        expect(validateProseReviewVerdict(JSON.stringify({
            coherent: false,
            movementOccurred: false,
            destinationHint: null,
            contradiction: null,
            citedPassage: 'You stand in a snowy mountain pass.',
            reason: 'Contradicts dungeon nave.',
        })).ok).toBe(false);

        const ok = validateProseReviewVerdict('```json\n' + JSON.stringify({
            coherent: true,
            movementOccurred: true,
            destinationHint: 'Bone-Lined Catacombs',
            contradiction: null,
            citedPassage: 'You descend the narrow stairs into a skull-lined corridor.',
            reason: 'Narration matches the descent action.',
        }) + '\n```');
        expect(ok.ok).toBe(true);
        expect(ok.verdict.destinationHint).toBe('Bone-Lined Catacombs');
    });

    test('buildPilotPrompt strips hidden tags and detectPilotLoop flags stuck actions', () => {
        const prompt = buildPilotPrompt({
            history: [
                { is_user: false, mes: '<think>secret oracle</think><tool_call>x</tool_call>You stand in Village Square.' },
                { is_user: true, mes: 'I check the well.' },
            ],
        });
        expect(prompt).not.toContain('secret oracle');
        expect(prompt).not.toContain('<tool_call>');
        expect(prompt).toContain('Village Square');

        expect(detectPilotLoop(['I open the door', 'I open the door!'], ['nave', 'nave']).stuck).toBe(true);
        expect(detectPilotLoop(['I look left', 'I look right', 'I look left'], ['nave', 'nave', 'nave', 'nave']).stuck).toBe(true);
        expect(detectPilotLoop(['I inspect the pew', 'I walk to the stairs'], ['nave', 'catacombs']).stuck).toBe(false);
    });
});
