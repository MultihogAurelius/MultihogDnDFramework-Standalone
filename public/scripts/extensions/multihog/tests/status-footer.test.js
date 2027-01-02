import { describe, expect, it } from 'vitest';
import { parseFlexibleFooter, validFooterPreview } from '../src/ui/panel/footer-layout.js';
import { buildFlexibleStrip, parseStatusFooter } from '../src/ui/panel/status-footer.js';

const sample = '(Status: 34/34) | (XP: 3,025/6,500) | (Location: Ashenvale, Whispering Woods, Hollowed Trunk)\nLevel 4 | 11:40 AM, Day 1';

describe('GM status footer', () => {
    it('preserves displayed numbers and every location tier', () => {
        expect(parseStatusFooter(sample)).toEqual({
            hp: '34', maxHp: '34', xp: '3,025', maxXp: '6,500', level: '4',
            path: ['Ashenvale', 'Whispering Woods', 'Hollowed Trunk'],
            time: '11:40 AM', day: 'Day 1', daylight: true, healthRatio: 1, xpRatio: (3025 - 2700) / (6500 - 2700),
        });
    });

    it('handles adjacent emphasis, HP units, and progress beyond the threshold', () => {
        expect(parseStatusFooter(sample.replace('\n', '').replace('34/34', '0/34 HP').replace('3,025', '7,000') + '.'))
            .toMatchObject({ healthRatio: 0, xpRatio: 1, xp: '7,000' });
    });

    it.each([['12:00 AM', false], ['12:00 PM', true], ['06:00 PM', false], ['6:00 AM', true]])('selects the time icon for %s', (time, daylight) => {
        expect(parseStatusFooter(sample.replace('11:40 AM', time)).daylight).toBe(daylight);
    });

    it('scales the XP bar within the current D&D level segment and supports non-stock progression', () => {
        expect(parseStatusFooter(sample.replace('3,025/6,500', '2,700/6,500')).xpRatio).toBe(0);
        expect(parseStatusFooter(sample.replace('3,025/6,500', '4,600/6,500')).xpRatio).toBe(0.5);
        expect(parseStatusFooter(sample.replace('3,025/6,500', '2,000/6,500')).xpRatio).toBe(0);
        expect(parseStatusFooter(sample.replace('3,025/6,500', '150/300').replace('Level 4', 'Level 1')).xpRatio).toBe(0.5);
        expect(parseStatusFooter(sample.replace('3,025/6,500', '360,000/355,000').replace('Level 4', 'Level 20')).xpRatio).toBe(1);
        expect(parseStatusFooter(sample.replace('3,025/6,500', '500/1,000')).xpRatio).toBe(0.5);
        expect(parseStatusFooter(sample.replace('3,025/6,500', '2,700/6,500'), { stockProgression: false }).xpRatio).toBe(2700 / 6500);
    });

    it.each([sample.split('\n')[0], sample + '\nMore prose', sample.replace('34/34', 'Wounded'),
        sample.replace('6,500', '0'), sample.replace('3,025', '3,25'), sample.replace('11:40', '13:65')])('leaves incomplete or unfamiliar text alone (%s)', text => {
        expect(parseStatusFooter(text)).toBeNull();
    });
});

describe('flexible footer', () => {
    it('retains custom stats, unknown text and scene details', () => {
        const items = parseFlexibleFooter('(HP: 12/15) | (FP: 8/12) | (Character Points: 125)\n(Location: London, Dock) | 11:40 PM, Day 7');
        expect(items.map(i => i.value)).toEqual(['12/15', '8/12', '125', 'London, Dock', '11:40 PM, Day 7']);
        expect(items[1]).toMatchObject({ ratio: 8 / 12, icon: 'bolt' });
        expect(items[3].path).toBe(true);
    });
    it('handles grouped stats and trailing units without losing points', () => {
        const items = parseFlexibleFooter('(Status: HP 12/15 | 8/12 FP | Character Points 125 | Unspent CP 4)');
        expect(items.map(i => i.label)).toEqual(['HP', 'FP', 'Character Points', 'Unspent CP']);
        expect(items.map(i => i.ratio)).toEqual([0.8, 8 / 12, null, null]);
    });
    it('accepts explicit blocks and leaves malformed values readable', () => {
        const items = parseFlexibleFooter('[status]\nPower 45% | Will: 3/0 | Curse: Waning | ???\n[/status]');
        expect(items.map(i => i.ratio)).toEqual([0.45, null, null, null]);
        expect(items.map(i => i.value)).toEqual(['45%', '3/0', 'Waning', '???']);
    });
    it.each(['(XP: PARTY +100 | Found the Ruined Vestry)\n(Status: 68/68 HP) | (XP: 36,100/48,000)',
        'She said nothing.\nHP: 2/8 | CP: 9', 'They spent 2/3 of the day.', 'Name: Ben | Role: Hero',
        '[status]HP: 8/10 | FP: 8', 'HP: 3/8 | FP: 7\nA new scene.'])('leaves prose intact: %s', text => {
        expect(parseFlexibleFooter(text)).toBeNull();
    });
    it('previews custom delimiters, checks field names and rejects unsafe styles', () => {
        const field = { label: 'Drive', color: 'blue', icon: 'bolt', type: 'badge', row: 3 };
        const layout = { separator: '•', fields: [field] };
        const sample = 'Drive 4/6 • Supplies: Low';
        expect(validFooterPreview({ layout, sample })).toBe(true);
        expect(parseFlexibleFooter(sample, layout)[0]).toMatchObject({ ratio: null, color: 'blue', row: 3 });
        expect(validFooterPreview({ layout, sample: 'Fuel 4/6 • Supplies: Low' })).toBe(false);
        field.icon = 'bolt other';
        expect(validFooterPreview({ layout, sample })).toBe(false);
    });

    it('scales XP ratios in flexible footers using the level segment unless non-stock progression is active', () => {
        const footer = '(Status: 31/31 HP) | (XP: 2,700/6,500) | (Location: Klendathu Rim, Crash Ridge)\nLevel 4 | 09:39 AM, Day 1';
        expect(parseFlexibleFooter(footer).find(i => i.label === 'XP').ratio).toBe(0);
        expect(parseFlexibleFooter(footer.replace('2,700', '4,600')).find(i => i.label === 'XP').ratio).toBe(0.5);
        expect(parseFlexibleFooter(footer, null, { stockProgression: false }).find(i => i.label === 'XP').ratio).toBe(2700 / 6500);
    });

    it('keeps [OPEN] raw in parsed footer data while rendering Open Country in flexible strips', () => {
        const parsed = parseStatusFooter('(Status: 9/9) | (XP: 0/300) | (Location: Saltmir Coast, [OPEN])\nLevel 1 | 02:00 AM, Day 1');
        expect(parsed.path).toEqual(['Saltmir Coast', '[OPEN]']);

        const origDoc = globalThis.document;
        const makeEl = tag => {
            const el = {
                tag,
                className: '',
                dataset: {},
                children: [],
                style: {},
                setAttribute() {},
                append(...nodes) { this.children.push(...nodes); },
                get textContent() {
                    return this.children.map(c => typeof c === 'string' ? c : c.textContent).join('');
                },
            };
            return el;
        };
        globalThis.document = { createElement: makeEl };
        try {
            const strip = buildFlexibleStrip([{ row: 1, path: true, value: 'Saltmir Coast, [OPEN]', label: '', icon: 'location-dot', color: 'slate', ratio: null }]);
            expect(strip.textContent).toBe('Saltmir Coast › Open Country');
        } finally {
            globalThis.document = origDoc;
        }
    });
});
