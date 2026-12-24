import { describe, expect, it, vi } from 'vitest';
vi.mock('../memo-processor.js', () => ({ decodeHtml: value => value }));
vi.mock('../../../multihog/visual-reference-clear.js', () => ({}));
vi.mock('../../../multihog/visual-state.js', () => ({ readVisualState: () => ({ customPortraits: { 'Mara Vell': 'mara', 'Éva Stone': 'eva' } }) }));
vi.mock('../../../multihog/combat-tool-contract.js', () => ({ combatRoster: () => [] }));
import { decorateMessagePortraits, prosePortraitMatcher } from '../../../multihog/combat-turns.js';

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

    it('never turns articles or short stop words into standalone hoverable names', () => {
        const match = prosePortraitMatcher({
            customPortraits: {
                'The Tithe-Widow': 'widow',
                'King of Blades': 'king',
                'the': 'bad',
            },
        });
        expect(match('The lane past the stalls with the ground.')).toEqual([]);
        expect(match('The Tithe-Widow met Tithe-Widow.')
            .map(({ text, src }) => [text, src]))
            .toEqual([['The Tithe-Widow', 'widow'], ['Tithe-Widow', 'widow']]);
        expect(match('One of many blades of Blades.')
            .map(({ text, src }) => [text, src]))
            .toEqual([['blades', 'king'], ['Blades', 'king']]);
    });

    it('reuses the active preview element across streaming DOM replacements', () => {
        vi.useFakeTimers();
        const showPopover = vi.fn();
        const createdImages = [];
        const makeEl = (tag) => {
            const listeners = new Map();
            const children = [];
            const el = {
                tagName: tag.toUpperCase(),
                children,
                parentElement: null,
                isConnected: true,
                className: '',
                textContent: '',
                style: {},
                offsetWidth: 100,
                offsetHeight: 100,
                dataset: {},
                addEventListener: (type, fn) => {
                    const list = listeners.get(type) || [];
                    list.push(fn);
                    listeners.set(type, list);
                },
                dispatchEvent: (event) => {
                    for (const fn of listeners.get(event.type) || []) fn(event);
                },
                append: (...nodes) => {
                    for (const n of nodes) {
                        if (n && typeof n === 'object') {
                            n.parentElement = el;
                            n.isConnected = true;
                            children.push(n);
                        }
                    }
                },
                remove: () => {
                    el.isConnected = false;
                    if (el.parentElement) {
                        const idx = el.parentElement.children.indexOf(el);
                        if (idx >= 0) el.parentElement.children.splice(idx, 1);
                        el.parentElement = null;
                    }
                },
                getBoundingClientRect: () => ({ left: 40, top: 120, width: 50, height: 20, bottom: 140 }),
                showPopover,
                matches: () => true,
            };
            if (tag === 'img') createdImages.push(el);
            return el;
        };
        const body = makeEl('body');
        vi.stubGlobal('window', { innerWidth: 1024, innerHeight: 768 });
        vi.stubGlobal('document', {
            body,
            createElement: makeEl,
            createDocumentFragment: () => {
                const nodes = [];
                return {
                    nodes,
                    append: (...items) => nodes.push(...items),
                };
            },
            createTreeWalker: (paragraph) => {
                let done = false;
                return {
                    currentNode: null,
                    nextNode() {
                        if (done) return false;
                        done = true;
                        this.currentNode = paragraph._textNode;
                        return Boolean(this.currentNode);
                    },
                };
            },
        });
        vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
        try {
            const makeRoot = (text) => {
                let replaced;
                const textNode = {
                    data: text,
                    parentElement: { closest: () => null },
                    replaceWith: (fragment) => {
                        replaced = fragment.nodes.find(n => n && typeof n === 'object' && n.className === 'mh-portrait-name');
                        if (replaced) {
                            replaced.parentElement = paragraph;
                            replaced.isConnected = true;
                        }
                    },
                };
                const paragraph = { _textNode: textNode };
                return {
                    textContent: text,
                    querySelector: () => null,
                    querySelectorAll: (sel) => (sel === ':scope > p' ? [paragraph] : []),
                    getLabel: () => replaced,
                };
            };
            const message = { message_id: 'm1', is_user: false, is_system: false };
            const firstRoot = makeRoot('Mara stopped.');
            decorateMessagePortraits(firstRoot, message, true);
            const firstLabel = firstRoot.getLabel();
            firstLabel.dispatchEvent({ type: 'pointerenter' });
            expect(createdImages).toHaveLength(1);
            expect(showPopover).toHaveBeenCalledTimes(1);
            expect(body.children).toContain(createdImages[0]);

            // Simulate streaming frame replacing the paragraph under the pointer.
            firstLabel.dispatchEvent({ type: 'pointerleave' });
            firstLabel.isConnected = false;
            const secondRoot = makeRoot('Mara stopped them.');
            decorateMessagePortraits(secondRoot, message, true);
            const secondLabel = secondRoot.getLabel();
            secondLabel.dispatchEvent({ type: 'pointerenter' });
            vi.advanceTimersByTime(100);

            expect(createdImages).toHaveLength(1);
            expect(showPopover).toHaveBeenCalledTimes(1);
            expect(body.children).toContain(createdImages[0]);

            secondLabel.dispatchEvent({ type: 'pointerleave' });
            vi.advanceTimersByTime(100);
            expect(body.children).not.toContain(createdImages[0]);
        } finally {
            vi.unstubAllGlobals();
            vi.useRealTimers();
        }
    });
});
