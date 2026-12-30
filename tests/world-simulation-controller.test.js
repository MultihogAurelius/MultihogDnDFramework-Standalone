import { readFileSync } from 'node:fs';
import { expect, jest, test } from '@jest/globals';

const source = readFileSync(new URL('../public/scripts/extensions/multihog/src/ui/panel/world-simulation.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function afterTickFixture() {
    const start = source.indexOf('afterTick: async (count, output) => {');
    const bodyStart = source.indexOf('{', start) + 1;
    const end = source.indexOf('\n            } });', bodyStart);
    if (start < 0 || end < 0) throw new Error('Could not extract the simulation afterTick callback.');
    const body = source.slice(bodyStart, end);
    const fields = new Map([
        ['event', { value: 'A world event' }],
        ['reveal', null],
    ]);
    const refreshAuthor = jest.fn(async () => {});
    const report = jest.fn();
    const sync = jest.fn();
    const afterTick = new Function('field', 'sync', 'report', 'refreshAuthor', `return async (count, output) => {${body}};`)(
        key => fields.get(key) || null, sync, report, refreshAuthor,
    );
    return { afterTick, fields, refreshAuthor, report, sync };
}

test('a committed tick refreshes the always-visible author view without a removed reveal control', async () => {
    const f = afterTickFixture();
    await expect(f.afterTick(1, { timeLabel: 'Day 1, 09:00' })).resolves.toBeUndefined();
    expect(f.fields.get('event').value).toBe('');
    expect(f.sync).toHaveBeenCalledTimes(1);
    expect(f.refreshAuthor).toHaveBeenCalledTimes(1);
    expect(f.report).toHaveBeenCalledWith(expect.stringContaining('Tick 1 committed'));
});
