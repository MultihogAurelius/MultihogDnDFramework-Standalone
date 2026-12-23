import { describe, expect, it, vi } from 'vitest';
vi.mock('../memo-processor.js', () => ({ decodeHtml: value => value }));
vi.mock('../../../multihog/visual-reference-clear.js', () => ({}));
vi.mock('../../../multihog/visual-state.js', () => ({ readVisualState: () => ({ customPortraits: { 'Mara Vell': 'mara', 'Éva Stone': 'eva' } }) }));
vi.mock('../../../multihog/combat-tool-contract.js', () => ({ combatRoster: () => [] }));
import { prosePortraitMatcher } from '../../../multihog/combat-turns.js';

describe('prose portraits', () => {
    const state = { customPortraits: { 'Mara Vell': 'mara', 'Éva Stone': 'eva' } };
    it.each(['Mara', 'VELL', 'Mara Vell'])('recognizes %s at each mention', mention => {
        const match = prosePortraitMatcher(state);
        expect(match('Marathon Vellum éMara')).toEqual([]);
        expect(match(mention + '’s letter to Éva.').map(p => p.src)).toEqual(['mara', 'eva']);
        expect(match('Stone and Mara Vell').map(p => p.src)).toEqual(['eva', 'mara']);
    });

    it('requires a distinguishing name when first or last names collide', () => {
        const match = prosePortraitMatcher({ customPortraits: { ...state.customPortraits, 'Mara Stone': 'other' } });
        expect(match('Mara and Stone')).toEqual([]);
        expect(match('Mara Stone')).toMatchObject([{ name: 'Mara Stone', src: 'other' }]);
    });
    it('preserves offsets, case and spacing when wrapping repeated names', () => {
        const match = prosePortraitMatcher(state);
        const text = '“MARA  Vell,” said Mara.';
        expect(match(text).map(({ index, text }) => [index, text])).toEqual([[1, 'MARA  Vell'], [19, 'Mara']]);
    });
});
