import {
    buildCompactSpatialGraph,
    buildShadowJudgmentInput,
    compareShadowToFooter,
    redactNarrationDetailed,
    redactNarrationForShadowJudge,
    summarizeShadowReplay,
    validateShadowVerdict,
} from '../src/multihog/shadow-spatial-judgment.js';
import { DEFAULT_CORPORA, loadEvidenceCorpusTurns } from '../scripts/test-shadow-spatial-prompt.js';

function makeFixtureMaps() {
    return [
        {
            entryId: 'LOC:2',
            siteRoot: 'Tristram',
            label: 'Tristram',
            parentId: 'LOC:1',
            hostEntryId: null,
            hostAreaId: null,
            document: {
                kind: 'SETTLEMENT',
                areas: [
                    {
                        id: 'square',
                        name: 'Village Square',
                        geometry: ['HUGE SECRET GEOMETRY ESSAY THAT MUST STAY WITH NARRATOR'],
                        connections: [{ to: 'cathedral-steps', state: 'OPEN' }],
                    },
                    {
                        id: 'cathedral-steps',
                        name: 'Cathedral Approach',
                        geometry: ['Mossy steps.'],
                        connections: [{ to: 'square', state: 'OPEN' }],
                    },
                ],
                assets: [
                    {
                        id: 'cathedral-gateway',
                        kind: 'SUBDUNGEON',
                        name: 'Depth 1 — Cathedral',
                        location: 'cathedral-steps',
                        state: 'ACTIVE',
                        detail: 'PRIVATE DETAIL MUST NOT LEAK INTO COMPACT GRAPH',
                    },
                    {
                        id: 'crypt-gateway',
                        kind: 'SUBDUNGEON',
                        name: 'Blocked Crypt',
                        location: 'cathedral-steps',
                        state: 'LOCKED',
                        detail: 'Sealed crypt.',
                    },
                    {
                        id: 'cain',
                        kind: 'CREATURE',
                        name: 'Deckard Cain',
                        location: 'square',
                        state: 'ACTIVE',
                        detail: 'Long lore essay about Deckard Cain.',
                    },
                ],
            },
        },
        {
            entryId: 'LOC:3',
            siteRoot: 'Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral',
            label: 'Depth 1 — Cathedral',
            parentId: 'LOC:2',
            hostEntryId: 'LOC:2',
            hostAreaId: 'cathedral-steps',
            document: {
                kind: 'DUNGEON',
                entranceAreaId: 'nave',
                areas: [
                    {
                        id: 'nave',
                        name: 'Desecrated Nave',
                        geometry: ['Toppled pews.'],
                        connections: [
                            { to: 'butcher', state: 'LOCKED' },
                            { to: 'hell-stair', state: 'OPEN' },
                        ],
                    },
                    {
                        id: 'butcher',
                        name: 'The Butcher Chamber',
                        geometry: ['Hooks.'],
                        connections: [{ to: 'nave', state: 'LOCKED' }],
                    },
                    {
                        id: 'hell-stair',
                        name: 'Fissure to the Depths',
                        geometry: ['Sulfurous steps.'],
                        connections: [{ to: 'nave', state: 'OPEN' }],
                    },
                ],
                assets: [
                    {
                        id: 'fissure-gateway',
                        kind: 'SUBDUNGEON',
                        name: 'Depth 2 — Hell',
                        location: 'hell-stair',
                        state: 'ACTIVE',
                    },
                ],
            },
        },
        {
            entryId: 'LOC:4',
            siteRoot: 'Khanduras :: Tristram :: Cathedral Approach :: Depth 1 — Cathedral :: Fissure to the Depths :: Depth 2 — Hell',
            label: 'Depth 2 — Hell',
            parentId: 'LOC:3',
            hostEntryId: 'LOC:3',
            hostAreaId: 'hell-stair',
            document: {
                kind: 'DUNGEON',
                entranceAreaId: 'magma-throat',
                areas: [
                    { id: 'magma-throat', name: 'Magma Throat', connections: [] },
                ],
                assets: [],
            },
        },
        {
            entryId: 'LOC:5',
            siteRoot: 'Khanduras :: Tristram :: Cathedral Approach :: Blocked Crypt',
            label: 'Blocked Crypt',
            parentId: 'LOC:2',
            hostEntryId: 'LOC:2',
            hostAreaId: 'cathedral-steps',
            document: {
                kind: 'DUNGEON',
                entranceAreaId: 'crypt-entry',
                areas: [
                    { id: 'crypt-entry', name: 'Crypt Entry', connections: [] },
                ],
                assets: [],
            },
        },
        {
            entryId: 'LOC:6',
            siteRoot: 'Stale Wing',
            label: 'Stale Wing',
            parentId: 'LOC:2',
            hostEntryId: 'LOC:2',
            hostAreaId: 'missing-area',
            document: {
                kind: 'DUNGEON',
                entranceAreaId: 'stale-room',
                areas: [{ id: 'stale-room', name: 'Stale Room', connections: [] }],
                assets: [],
            },
        },
    ];
}

describe('buildCompactSpatialGraph', () => {
    test('captures parent/child links, entranceAreaId, blocked and stale routes, and disambiguates sibling gateways', () => {
        const maps = makeFixtureMaps();
        const snapshotBefore = JSON.stringify(maps);

        const graph = buildCompactSpatialGraph(maps);
        expect(graph.stats.siteCount).toBe(5);
        expect(graph.stats.gatewayCount).toBe(4);
        expect(graph.stats.blockedGatewayCount).toBe(1);
        expect(graph.stats.staleGatewayCount).toBe(1);

        const openGw = graph.findGateway('LOC:2', 'cathedral-steps', 'LOC:3', 'nave');
        expect(openGw).toBeTruthy();
        expect(openGw.state).toBe('OPEN');

        const blockedGw = graph.findGateway('LOC:2', 'cathedral-steps', 'LOC:5', 'crypt-entry');
        expect(blockedGw).toBeTruthy();
        expect(blockedGw.state).toBe('LOCKED');

        const staleGw = graph.findGateway('LOC:2', 'missing-area', 'LOC:6', 'stale-room');
        expect(staleGw).toBeTruthy();
        expect(staleGw.state).toBe('STALE');
        expect(staleGw.staleReason).toMatch(/missing host gateway area/i);

        // Compactness: excludes non-transition geometry essays and non-gateway lore essays.
        const serialized = JSON.stringify({ sites: graph.sites, gateways: graph.gateways });
        expect(serialized).not.toContain('HUGE SECRET GEOMETRY ESSAY');
        expect(serialized).not.toContain('PRIVATE DETAIL MUST NOT LEAK');
        expect(serialized).not.toContain('Deckard Cain');

        // Transition areas (entranceAreaId & child hostAreaId) keep compact geometry cues.
        expect(graph.getNode('LOC:2', 'cathedral-steps').geometry).toBe('Mossy steps.');
        expect(graph.getNode('LOC:3', 'nave').geometry).toBe('Toppled pews.');
        expect(graph.getNode('LOC:3', 'hell-stair').geometry).toBe('Sulfurous steps.');
        expect(graph.getNode('LOC:2', 'square').geometry).toBeUndefined();
        expect(graph.getNode('LOC:3', 'butcher').geometry).toBeUndefined();

        // Zero mutation.
        expect(JSON.stringify(maps)).toBe(snapshotBefore);
    });

    test('truncates long transition geometry hints at a word boundary', () => {
        const longGeom = 'A '.repeat(80) + 'basalt ledge overlooking glowing molten slag cracks.';
        const graph = buildCompactSpatialGraph([
            {
                entryId: 'LOC:10',
                siteRoot: 'Test Dungeon',
                label: 'Test Dungeon',
                hostEntryId: null,
                hostAreaId: null,
                document: {
                    kind: 'DUNGEON',
                    entranceAreaId: 'entry',
                    areas: [
                        { id: 'entry', name: 'Entry', geometry: [longGeom], connections: [] },
                    ],
                },
            },
        ]);
        const hint = graph.getNode('LOC:10', 'entry').geometry;
        expect(hint.length).toBeLessThanOrEqual(120);
        expect(hint.endsWith('…')).toBe(true);
    });
});

describe('redactNarrationForShadowJudge', () => {
    test('strips <think>, <choices>, and trailing Location + Level/Time footers while keeping prose', () => {
        const raw = [
            '<think>Internal reasoning about moving to the nave.</think>',
            'You step down into the Desecrated Nave. Ash coats the toppled pews.',
            '',
            '<choices>',
            '<button>1. Walk into The Butcher Chamber</button>',
            '<button>2. Return to Tristram</button>',
            '</choices>',
            '',
            '*(Status: [HP]) | (XP: [current]/[next level]) | (Location: Khanduras, Tristram, Village Square)*',
            '*Level 1 | 08:05 AM, Day 1*',
        ].join('\n');

        const detailed = redactNarrationDetailed(raw);
        expect(detailed.stripped).toEqual({ reasoning: 1, choices: 1, footer: 1 });
        expect(detailed.text).toBe('You step down into the Desecrated Nave. Ash coats the toppled pews.');
        expect(detailed.text).not.toContain('<think>');
        expect(detailed.text).not.toContain('<choices>');
        expect(detailed.text).not.toContain('Location:');
        expect(detailed.text).not.toContain('Level 1');
    });

    test('handles unclosed <choices> and standalone Location footer lines', () => {
        const raw = 'You pause at the lip of the fissure.\n\n<choices>\n<button>1. Jump</button>\n*(Location: Khanduras, Tristram)*';
        const cleaned = redactNarrationForShadowJudge(raw);
        expect(cleaned).toBe('You pause at the lip of the fissure.');
    });

    test('buildShadowJudgmentInput excludes reasoning_content, choices, and footer', () => {
        const graph = buildCompactSpatialGraph(makeFixtureMaps());
        const built = buildShadowJudgmentInput({
            graph,
            previous: { siteId: 'LOC:2', areaId: 'square', canonical: 'Khanduras, Tristram, Village Square' },
            playerIntent: 'I walk to the cathedral steps.',
            toolOutcomes: [],
            narration: 'You climb the mossy steps.\n<choices><button>Go in</button></choices>\n*(Location: WRONG, ROOM)*',
            reasoningContent: 'Secret model chain of thought naming nave',
        });

        expect(built.redaction.reasoningExcluded).toBe(true);
        expect(built.redaction.choices).toBe(1);
        expect(built.redaction.footer).toBe(1);
        expect(built.userPayload).not.toContain('Secret model chain of thought');
        expect(built.userPayload).not.toContain('<choices>');
        expect(built.userPayload).not.toContain('WRONG, ROOM');
        expect(built.userPayload).toContain('You climb the mossy steps.');
    });
});

describe('validateShadowVerdict', () => {
    const graph = buildCompactSpatialGraph(makeFixtureMaps());
    const prevSquare = { siteId: 'LOC:2', areaId: 'square' };

    test('accepts valid stay, move, unmapped, and insufficient_evidence verdicts', () => {
        const stay = validateShadowVerdict(JSON.stringify({
            verdict: 'stay',
            siteId: 'LOC:2',
            areaId: 'square',
            crossedGateways: [],
            unmappedLabel: null,
            supportingPassage: 'You stand beside the dry stone well.',
            reason: 'Party did not leave the square.',
        }), graph, { previous: prevSquare });
        expect(stay.ok).toBe(true);
        expect(stay.multiHop).toBe(false);

        const move = validateShadowVerdict('```json\n' + JSON.stringify({
            verdict: 'move',
            siteId: 'LOC:3',
            areaId: 'nave',
            crossedGateways: [{
                fromSiteId: 'LOC:2',
                fromAreaId: 'cathedral-steps',
                toSiteId: 'LOC:3',
                toAreaId: 'nave',
            }],
            unmappedLabel: null,
            supportingPassage: 'You step through the gaping doorway into the nave.',
            reason: 'Crossed into Cathedral.',
        }) + '\n```', graph, { previous: { siteId: 'LOC:2', areaId: 'cathedral-steps' } });
        expect(move.ok).toBe(true);
        expect(move.warnings).toEqual([]);
        expect(move.multiHop).toBe(false);

        const unmapped = validateShadowVerdict({
            verdict: 'unmapped',
            siteId: null,
            areaId: null,
            crossedGateways: [],
            unmappedLabel: 'Road to Caldeum',
            supportingPassage: 'You ride out along the dusty southern highway.',
            reason: 'Destination is outside the mapped sites.',
        }, graph, { previous: prevSquare });
        expect(unmapped.ok).toBe(true);

        const insufficient = validateShadowVerdict({
            verdict: 'insufficient_evidence',
            siteId: null,
            areaId: null,
            crossedGateways: [],
            unmappedLabel: null,
            supportingPassage: '',
            reason: 'Prose cut off mid-sentence.',
        }, graph, { previous: prevSquare });
        expect(insufficient.ok).toBe(true);
    });

    test('rejects unknown IDs, forced room IDs on unmapped/insufficient, stay mismatches, and bad JSON', () => {
        expect(validateShadowVerdict('not json', graph).ok).toBe(false);

        const unknownRoom = validateShadowVerdict({
            verdict: 'move',
            siteId: 'LOC:3',
            areaId: 'invented-room',
            supportingPassage: 'You enter a secret attic.',
        }, graph, { previous: prevSquare });
        expect(unknownRoom.ok).toBe(false);
        expect(unknownRoom.errors.join(' ')).toMatch(/Unknown destination/i);

        const forcedUnmapped = validateShadowVerdict({
            verdict: 'unmapped',
            siteId: 'LOC:2',
            areaId: 'square',
            supportingPassage: 'You left the map.',
        }, graph, { previous: prevSquare });
        expect(forcedUnmapped.ok).toBe(false);
        expect(forcedUnmapped.errors.join(' ')).toMatch(/must not force/i);

        const stayMismatch = validateShadowVerdict({
            verdict: 'stay',
            siteId: 'LOC:2',
            areaId: 'cathedral-steps',
            supportingPassage: 'You stand still.',
        }, graph, { previous: prevSquare });
        expect(stayMismatch.ok).toBe(false);
        expect(stayMismatch.errors.join(' ')).toMatch(/does not match previous/i);
    });

    test('flags multi-hop cross-site moves and warns on locked gateway crossings', () => {
        const multiHop = validateShadowVerdict({
            verdict: 'move',
            siteId: 'LOC:4',
            areaId: 'magma-throat',
            crossedGateways: [
                { fromSiteId: 'LOC:2', fromAreaId: 'cathedral-steps', toSiteId: 'LOC:3', toAreaId: 'nave' },
                { fromSiteId: 'LOC:3', fromAreaId: 'hell-stair', toSiteId: 'LOC:4', toAreaId: 'magma-throat' },
            ],
            supportingPassage: 'You descend both staircases into the Magma Throat.',
        }, graph, { previous: { siteId: 'LOC:2', areaId: 'cathedral-steps' } });
        expect(multiHop.ok).toBe(true);
        expect(multiHop.multiHop).toBe(true);

        const lockedCross = validateShadowVerdict({
            verdict: 'move',
            siteId: 'LOC:5',
            areaId: 'crypt-entry',
            crossedGateways: [
                { fromSiteId: 'LOC:2', fromAreaId: 'cathedral-steps', toSiteId: 'LOC:5', toAreaId: 'crypt-entry' },
            ],
            supportingPassage: 'You force open the sealed crypt door.',
        }, graph, { previous: { siteId: 'LOC:2', areaId: 'cathedral-steps' } });
        expect(lockedCross.ok).toBe(true);
        expect(lockedCross.warnings.join(' ')).toMatch(/LOCKED/);
    });
});

describe('compareShadowToFooter & summarizeShadowReplay', () => {
    test('separates wrong-footer catches, regressions, abstentions, and multi-hop moves', () => {
        const expected = { siteId: 'LOC:3', areaId: 'nave' };
        const catchRec = {
            firstShotOk: true,
            graphStats: { serializedBytes: 500, areaCount: 10 },
            shadowResult: { ok: true, multiHop: false, verdict: { verdict: 'move', siteId: 'LOC:3', areaId: 'nave' } },
            comparison: compareShadowToFooter({
                expected,
                footerResolved: { siteId: 'LOC:2', areaId: 'cathedral-steps' },
                shadowResult: { ok: true, multiHop: false, verdict: { verdict: 'move', siteId: 'LOC:3', areaId: 'nave' } },
                footerOutcome: 'mismatch',
            }),
        };
        const regressRec = {
            firstShotOk: false,
            graphStats: { serializedBytes: 500, areaCount: 10 },
            shadowResult: { ok: true, multiHop: true, verdict: { verdict: 'move', siteId: 'LOC:4', areaId: 'magma-throat' } },
            comparison: compareShadowToFooter({
                expected,
                footerResolved: expected,
                shadowResult: { ok: true, multiHop: true, verdict: { verdict: 'move', siteId: 'LOC:4', areaId: 'magma-throat' } },
                footerOutcome: 'matched',
            }),
        };
        const abstainRec = {
            firstShotOk: true,
            graphStats: { serializedBytes: 500, areaCount: 10 },
            shadowResult: { ok: true, multiHop: false, verdict: { verdict: 'insufficient_evidence', siteId: null, areaId: null } },
            comparison: compareShadowToFooter({
                expected,
                footerResolved: expected,
                shadowResult: { ok: true, multiHop: false, verdict: { verdict: 'insufficient_evidence', siteId: null, areaId: null } },
                footerOutcome: 'matched',
            }),
        };

        const summary = summarizeShadowReplay([catchRec, regressRec, abstainRec]);
        expect(summary.totalTurns).toBe(3);
        expect(summary.firstShotValid).toBe(2);
        expect(summary.recoveredValid).toBe(1);
        expect(summary.wrongFooterCatches).toBe(1);
        expect(summary.shadowRegressions).toBe(1);
        expect(summary.reconciliation['conflict-hold']).toBe(2);
        expect(summary.reconciliation['shadow-abstain']).toBe(1);
        expect(summary.multiHopCount).toBe(1);
    });
});

describe('saved evidence corpora integration', () => {
    test('loads all 5 default Slice 4 corpora cleanly with zero redaction leaks', () => {
        let totalTurns = 0;
        for (const corpus of DEFAULT_CORPORA) {
            const turns = loadEvidenceCorpusTurns(corpus);
            expect(turns.length).toBeGreaterThan(0);
            totalTurns += turns.length;

            for (const turn of turns) {
                const graph = buildCompactSpatialGraph(turn.preTurnMaps);
                expect(graph.stats.siteCount).toBeGreaterThan(0);
                const built = buildShadowJudgmentInput({
                    graph,
                    previous: turn.previous,
                    playerIntent: turn.playerIntent,
                    toolOutcomes: turn.toolOutcomes,
                    narration: turn.narration,
                    reasoningContent: turn.reasoningContent,
                });
                expect(built.userPayload).not.toMatch(/<choices\b/i);
                expect(built.userPayload).not.toMatch(/<think\b/i);
                const [, narrationSection = ''] = built.userPayload.split('## COMPLETED NARRATION');
                expect(narrationSection).not.toMatch(/\(\s*Location\s*:/i);
            }
        }
        expect(totalTurns).toBe(127);
    });
});
