import { describe, expect, it } from 'vitest';
import { parseStatusFooter } from '../src/ui/panel/status-footer.js';

const sample = '(Status: 34/34) | (XP: 3,025/6,500) | (Location: Ashenvale, Whispering Woods, Hollowed Trunk)\nLevel 4 | 11:40 AM, Day 1';

describe('GM status footer', () => {
    it('preserves displayed numbers and every location tier', () => {
        expect(parseStatusFooter(sample)).toEqual({
            hp: '34', maxHp: '34', xp: '3,025', maxXp: '6,500', level: '4',
            path: ['Ashenvale', 'Whispering Woods', 'Hollowed Trunk'],
            time: '11:40 AM', day: 'Day 1', daylight: true, healthRatio: 1, xpRatio: 3025 / 6500,
        });
    });

    it('handles adjacent emphasis, HP units, and progress beyond the threshold', () => {
        expect(parseStatusFooter(sample.replace('\n', '').replace('34/34', '0/34 HP').replace('3,025', '7,000') + '.'))
            .toMatchObject({ healthRatio: 0, xpRatio: 1, xp: '7,000' });
    });

    it.each([['12:00 AM', false], ['12:00 PM', true], ['06:00 PM', false], ['6:00 AM', true]])('selects the time icon for %s', (time, daylight) => {
        expect(parseStatusFooter(sample.replace('11:40 AM', time)).daylight).toBe(daylight);
    });

    it.each([sample.split('\n')[0], sample + '\nMore prose', sample.replace('34/34', 'Wounded'),
        sample.replace('6,500', '0'), sample.replace('3,025', '3,25'), sample.replace('11:40', '13:65')])
    ('leaves incomplete or unfamiliar text alone (%s)', text => {
        expect(parseStatusFooter(text)).toBeNull();
    });
});
