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
