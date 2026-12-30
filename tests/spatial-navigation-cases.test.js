import { expect, test } from '@jest/globals';

import { scenarios, worldFor } from '../scripts/spatial-navigation-cases.js';

test('sibling-identities executes six turns with valid targets and a final shared-landing return', () => {
    const scenario = scenarios.find(item => item.name === 'sibling-identities');
    expect(scenario.turns).toHaveLength(6);
    expect(scenario.turns.at(-1)).toMatchObject({
        from: 'annex/nave', to: 'tristram/cathedral-steps', kind: 'movement',
    });
    const keys = new Set(worldFor('interiors').locations.flatMap(location =>
        (location.map?.document.areas ?? []).map(area => `${location.key}/${area.id}`)));
    const requested = scenario.turns.flatMap(turn => [turn.from, turn.to]).filter(Boolean);
    expect(requested.filter(key => !keys.has(key))).toEqual([]);
});

test('the Cathedral completion route reaches the sealed gate and reloads before returning through both gateways', () => {
    const campaign = scenarios.find(item => item.name === 'cathedral-completion');
    const replay = scenarios.find(item => item.name === 'cathedral-final-gate');
    const areas = new Set(worldFor().locations.flatMap(location =>
        (location.map?.document.areas ?? []).map(area => `${location.key}/${area.id}`)));
    expect(campaign.mode).toBe('campaign');
    expect(replay.mode).toBe('relay');
    expect(campaign.stopAtDivergence).toBe(true);
    for (const [index, turn] of campaign.turns.entries()) {
        expect(areas.has(turn.to)).toBe(true);
        expect(turn.from).toBe(index ? campaign.turns[index - 1].to : 'tristram/square');
    }
    expect(replay.turns).toEqual(campaign.turns.filter(turn => replay.turns.includes(turn)));
    const reload = campaign.turns.findIndex(turn => turn.reload);
    expect(campaign.turns[reload]).toMatchObject({ from: 'hell/inner-sanctum', to: 'hell/blood-aisle' });
    expect(campaign.turns.slice(reload).map(turn => turn.to)).toEqual([
        'hell/blood-aisle', 'hell/lava-bridge', 'hell/magma-throat', 'cathedral/hell-stair', 'cathedral/catacombs',
        'cathedral/nave', 'tristram/cathedral-steps', 'tristram/square', 'tristram/cathedral-steps', 'cathedral/nave',
    ]);
});

test('Slice 3 inspection and unsafe-advance relays reference valid targets and retreat stops', () => {
    const areas = new Set(worldFor().locations.flatMap(location =>
        (location.map?.document.areas ?? []).map(area => `${location.key}/${area.id}`)));
    for (const name of ['inspection-multi-crossing', 'combat-unsafe-advance', 'cathedral-final-gate']) {
        const scenario = scenarios.find(item => item.name === name);
        expect(scenario).toBeDefined();
        for (const turn of scenario.turns) {
            expect(areas.has(turn.from)).toBe(true);
            expect(areas.has(turn.to)).toBe(true);
            for (const retreat of turn.allowRetreat || []) expect(areas.has(retreat)).toBe(true);
        }
    }
    const bridgeAdvance = scenarios.find(item => item.name === 'cathedral-final-gate').turns[1];
    expect(bridgeAdvance.allowRetreat).toContain('hell/magma-throat');
});
