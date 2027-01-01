import { expect, it } from 'vitest';
import { normalizeCalendarDate } from '../../../multihog/calendar-date.js';
import { formatInWorldTime } from '../../../multihog/time-format.js';
import { extractCurrentTimeStr, parseInWorldTime, reconcileTrackerMemo } from '../memo-processor.js';
import { describeEvolutionTimeWindow } from '../map-evolution-lib.js';
import { currentTimeFrom } from '../../../../../src/multihog/map-updater-executor.js';

it.each(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((month, index) => [month, index + 1]))(
    'formats %s and pads single-digit days',
    (month, index) => {
        for (let day = 1; day <= 9; day++) {
            const iso = '2026-' + String(index).padStart(2, '0') + '-0' + day;
            expect(normalizeCalendarDate(iso)).toBe('0' + day + ' ' + month + ' 2026');
        }
    },
);

it.each([
    ['01 Jan 2026', '01 Jan 2026'],
    ['4 Jul 2026', '04 Jul 2026'],
    ['4 July 2026', '04 Jul 2026'],
    ['4 jULy 2026', '04 Jul 2026'],
    ['04/07/2026', '04 Jul 2026'],
    ['2026-07-04', '04 Jul 2026'],
    ['29 Feb 2026', null],
    ['31 April 2026', null],
    ['04/13/2026', null],
    ['2026-02-30', null],
])('normalizes %s to %s', (input, expected) => {
    expect(normalizeCalendarDate(input)).toBe(expected);
});

it.each([
    ['31 Jan 2026', '01 Feb 2026'],
    ['28 Feb 2028', '29 Feb 2028'],
    ['29 Feb 2028', '01 Mar 2028'],
    ['31 Dec 2026', '01 Jan 2027'],
])('advances %s across midnight to %s', (start, end) => {
    const nextMinute = parseInWorldTime(start + ', 23:59') + 1;
    expect(formatInWorldTime(nextMinute, { useDdMmYyFormat: true, use24hTime: true })).toBe(end + ', 00:00');
});

it('normalizes Tracker dates and calculates elapsed time across mixed-format records', () => {
    const time = 'Last Rest: 10:00 PM, 03/07/2026\nCurrent Time: 08:00 AM, 04 Jul 2026';
    const result = reconcileTrackerMemo('[TIME]\n' + time + '\n[/TIME]\n[QUESTS]\nQUEST: Find the road\n  ACCEPTED: 07:00 AM, 4 July 2026\n  DEADLINE: 04/07/2026, 12:00\n[/QUESTS]');
    expect(result.memo).toContain('Last Rest: 10:00 PM, 03 Jul 2026');
    expect(result.quests[0]).toMatchObject({
        accepted_time: '07:00 AM, 04 Jul 2026',
        deadline_time: '04 Jul 2026, 12:00',
    });
    const current = parseInWorldTime(extractCurrentTimeStr(time));
    expect(current - parseInWorldTime('10:00 PM, 03/07/2026')).toBe(600);
    expect(current - parseInWorldTime(result.quests[0].accepted_time)).toBe(60);
    expect(current - parseInWorldTime('07:00 AM, 04/07/2026')).toBe(60);
    expect(parseInWorldTime('08:00, 31 Apr 2026')).toBeNull();
});

it.each(['04 Jul 2026', '4 July 2026', '04/07/2026', '2026-07-04'])(
    'reads the Narrator footer with %s and canonicalizes its timestamp for the map',
    date => {
        const story = 'Narrator: The rain clears.\n*(Status: 9 HP) | (Location: Marsh, Old Road)*\n*Level 1 | 11:27 AM, ' + date + '*';
        expect(currentTimeFrom({}, story)).toBe('11:27 AM, 04 Jul 2026');
    },
);

it('uses canonical World Evolution labels while preserving elapsed minutes from legacy watermarks', () => {
    expect(describeEvolutionTimeWindow('03/07/2026, 22:00', '04 Jul 2026, 08:00')).toMatchObject({
        lastEvolved: '03 Jul 2026, 22:00',
        currentTime: '04 Jul 2026, 08:00',
        elapsedMinutes: 600,
    });
});
