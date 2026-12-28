import { expect, test } from 'vitest';
import { journeyLines, journeyOpen } from '../journey-card.js';

test('a repeated delivery preserves dismissal and history stays collapsed', () => {
    expect(journeyOpen('history', false)).toBe(false);
    expect(journeyOpen('history', true)).toBe(false);
    expect(journeyOpen('next', true)).toBe(true);
});

test('the encounter marks the stop before the remaining distance', () => {
    const leg = { start: 'Ford', stop: 'Road', km: 2, minutes: 20, encounter: 'Riders', remainingKm: 4, toward: 'Keep' };
    expect(journeyLines(leg).map(row => row[1])).toEqual([
        'Journey · 2 km · 20 min', 'From Ford', 'Stopped at Road', 'Encounter here · Riders', '4 km remaining toward Keep',
    ]);
    expect(journeyLines({ ...leg, remainingKm: 0, stop: 'Keep' })[2][1]).toBe('Arrived at Keep');
});
