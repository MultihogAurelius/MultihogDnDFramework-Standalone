import { afterEach, describe, expect, test, vi } from 'vitest';
import { installCyoaKeyboardNav } from '../src/ui/cyoa-keyboard-nav.js';

function installDomGlobals() {
    class FakeClassList {
        constructor() { this.set = new Set(); }
        add(...names) { names.forEach(n => this.set.add(n)); }
        remove(...names) { names.forEach(n => this.set.delete(n)); }
        contains(name) { return this.set.has(name); }
        toggle(name, force) {
            const on = force === undefined ? !this.set.has(name) : Boolean(force);
            if (on) this.set.add(name);
            else this.set.delete(name);
            return on;
        }
    }

    class FakeElement {
        constructor(tagName, attrs = {}) {
            this.tagName = tagName.toUpperCase();
            this.attrs = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
            this.id = attrs.id || '';
            this.classList = new FakeClassList();
            if (attrs.class) attrs.class.split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
            this.children = [];
            this.parentElement = null;
            this.previousElementSibling = null;
            this.disabled = Object.hasOwn(attrs, 'disabled');
            this.textContent = '';
            this.listeners = new Map();
            this.scrollIntoView = vi.fn();
            this.hidden = false;
        }
        get lastElementChild() { return this.children.at(-1) || null; }
        append(...nodes) {
            for (const node of nodes) {
                node.parentElement = this;
                node.previousElementSibling = this.children.at(-1) || null;
                this.children.push(node);
            }
        }
        getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
        setAttribute(name, value) { this.attrs.set(name, String(value)); }
        getClientRects() { return this.hidden ? [] : [{ width: 100, height: 32 }]; }
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        }
        click() {
            const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
            (this.listeners.get('click') || []).forEach(fn => fn(event));
        }
        matches(selector) {
            return selector.split(',').some(part => matchesSimple(this, part.trim()));
        }
        closest(selector) {
            let cur = this;
            while (cur) {
                if (cur.matches(selector)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
        querySelectorAll(selector) {
            const selectors = selector.split(',').map(s => s.trim());
            const results = [];
            const walk = (node, root) => {
                for (const child of node.children) {
                    if (selectors.some(sel => matchesComplex(child, sel, root))) results.push(child);
                    walk(child, root);
                }
            };
            walk(this, this);
            return results;
        }
    }

    class FakeHTMLButtonElement extends FakeElement {
        constructor(text, attrs = {}) {
            super('button', attrs);
            this.textContent = text;
        }
    }

    class FakeHTMLTextAreaElement extends FakeElement {
        constructor(attrs = {}) {
            super('textarea', attrs);
            this.value = attrs.value || '';
        }
    }

    function matchesSimple(el, sel) {
        if (!sel) return false;
        let rest = sel;
        const notMatches = [];
        rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => {
            notMatches.push(inner);
            return '';
        });
        if (notMatches.some(inner => matchesSimple(el, inner))) return false;
        const attrMatches = [];
        rest = rest.replace(/\[([^=\]]+)(?:="([^"]*)")?\]/g, (_, key, val) => {
            attrMatches.push([key, val]);
            return '';
        });
        for (const [key, val] of attrMatches) {
            const actual = el.getAttribute(key);
            if (val === undefined ? actual === null : actual !== val) return false;
        }
        const classMatches = [];
        rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls) => {
            classMatches.push(cls);
            return '';
        });
        if (classMatches.some(cls => !el.classList.contains(cls))) return false;
        const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
        if (idMatch && el.id !== idMatch[1]) return false;
        rest = rest.replace(/#[a-zA-Z0-9_-]+/g, '').trim();
        if (rest && el.tagName !== rest.toUpperCase()) return false;
        return true;
    }

    function matchesComplex(el, sel, root) {
        if (sel.startsWith(':scope > ')) {
            return el.parentElement === root && matchesSimple(el, sel.slice(':scope > '.length));
        }
        const parts = sel.split(/\s+/);
        if (parts.length === 1) return matchesSimple(el, parts[0]);
        if (!matchesSimple(el, parts.at(-1))) return false;
        let cur = el.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
            while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentElement;
            if (!cur) return false;
            cur = cur.parentElement;
        }
        return true;
    }

    const prev = {
        Element: globalThis.Element,
        HTMLButtonElement: globalThis.HTMLButtonElement,
        HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
        MutationObserver: globalThis.MutationObserver,
        CustomEvent: globalThis.CustomEvent,
    };
    globalThis.Element = FakeElement;
    globalThis.HTMLButtonElement = FakeHTMLButtonElement;
    globalThis.HTMLTextAreaElement = FakeHTMLTextAreaElement;
    globalThis.MutationObserver = class {
        observe() {}
        disconnect() {}
    };
    globalThis.CustomEvent = class {
        constructor(type) { this.type = type; }
    };

    const restore = () => Object.assign(globalThis, prev);
    return { FakeElement, FakeHTMLButtonElement, FakeHTMLTextAreaElement, restore };
}

const cleanups = [];
afterEach(() => {
    while (cleanups.length) cleanups.pop()();
});

function makeMessage(dom, attrs, wrapClass, buttons) {
    const mes = new dom.FakeElement('div', { ...attrs, class: `mes ${attrs.class || ''}`.trim() });
    const text = new dom.FakeElement('div', { class: 'mes_text' });
    if (buttons) {
        const wrap = new dom.FakeElement('div', { class: wrapClass });
        wrap.append(...buttons);
        text.append(wrap);
    }
    mes.append(text);
    return mes;
}

function createFixture({ story = false, build = () => [] } = {}) {
    const dom = installDomGlobals();
    cleanups.push(dom.restore);
    const { FakeElement, FakeHTMLTextAreaElement } = dom;

    const rootEl = new FakeElement('html');
    const body = new FakeElement('body');
    const chat = new FakeElement('div', { id: 'chat', class: story ? 'rt-story' : '' });
    const textarea = new FakeHTMLTextAreaElement({ id: 'send_textarea' });
    body.append(chat, textarea);
    rootEl.append(body);
    chat.append(...build(dom));

    const listeners = new Map();
    const syncEvents = [];
    const doc = {
        documentElement: rootEl,
        body,
        querySelector: sel => sel === '#chat' ? chat : sel === 'dialog[open]' ? null : body.querySelector(sel),
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        dispatchEvent(event) {
            if (event.type === 'rt_composer_placeholder_sync') {
                syncEvents.push(rootEl.classList.contains('rt-cyoa-active'));
            }
            (listeners.get(event.type) || []).forEach(fn => fn(event));
        },
    };

    installCyoaKeyboardNav({ doc });

    function keydown(target, key, opts = {}) {
        const event = {
            type: 'keydown',
            key,
            code: opts.code ?? (key === ' ' ? 'Space' : key),
            target,
            defaultPrevented: false,
            isComposing: false,
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            shiftKey: false,
            preventDefault() { this.defaultPrevented = true; },
            stopImmediatePropagation() {},
            ...opts,
        };
        doc.dispatchEvent(event);
        return event;
    }

    return { dom, doc, rootEl, body, chat, textarea, syncEvents, keydown };
}

describe('installCyoaKeyboardNav', () => {
    test('supports ArrowDown/ArrowUp and W/S navigation with wrapping and Space confirm', () => {
        let buttons = [];
        const clicks = [];
        const fixture = createFixture({
            build: (dom) => {
                buttons = [
                    new dom.FakeHTMLButtonElement('One', { 'data-cyoa-bound': 'true' }),
                    new dom.FakeHTMLButtonElement('Two', { 'data-cyoa-bound': 'true' }),
                    new dom.FakeHTMLButtonElement('Three', { 'data-cyoa-bound': 'true' }),
                ];
                buttons.forEach(btn => btn.addEventListener('click', () => clicks.push(btn.textContent)));
                return [makeMessage(dom, { is_user: 'false', is_system: 'false' }, 'rt-cyoa-choices', buttons)];
            },
        });

        expect(fixture.rootEl.classList.contains('rt-cyoa-active')).toBe(true);
        expect(fixture.syncEvents).toEqual([true]);

        // S moves down (0 -> 1 -> 2 -> 0)
        expect(fixture.keydown(fixture.body, 's', { code: 'KeyS' }).defaultPrevented).toBe(true);
        expect(buttons[0].classList.contains('rt-cyoa-kbd-selected')).toBe(true);

        expect(fixture.keydown(fixture.body, 'S', { code: 'KeyS' }).defaultPrevented).toBe(true);
        expect(buttons[1].classList.contains('rt-cyoa-kbd-selected')).toBe(true);

        expect(fixture.keydown(fixture.body, 'ArrowDown').defaultPrevented).toBe(true);
        expect(buttons[2].classList.contains('rt-cyoa-kbd-selected')).toBe(true);

        // W moves up (2 -> 1 -> 0 -> 2)
        expect(fixture.keydown(fixture.body, 'w', { code: 'KeyW' }).defaultPrevented).toBe(true);
        expect(buttons[1].classList.contains('rt-cyoa-kbd-selected')).toBe(true);

        expect(fixture.keydown(fixture.body, 'W', { code: 'KeyW' }).defaultPrevented).toBe(true);
        expect(buttons[0].classList.contains('rt-cyoa-kbd-selected')).toBe(true);

        expect(fixture.keydown(fixture.body, 'ArrowUp').defaultPrevented).toBe(true);
        expect(buttons[2].classList.contains('rt-cyoa-kbd-selected')).toBe(true);

        // Space confirms and clears selection
        expect(fixture.keydown(fixture.body, ' ', { code: 'Space' }).defaultPrevented).toBe(true);
        expect(clicks).toEqual(['Three']);
        expect(buttons.some(btn => btn.classList.contains('rt-cyoa-kbd-selected'))).toBe(false);
    });

    test('allows Arrow keys and Space in empty composer, but never intercepts W/S in text fields', () => {
        let buttons = [];
        const clickSpy = vi.fn();
        const fixture = createFixture({
            build: (dom) => {
                buttons = [
                    new dom.FakeHTMLButtonElement('Search the room', { 'data-cyoa-bound': 'true' }),
                    new dom.FakeHTMLButtonElement('Wait quietly', { 'data-cyoa-bound': 'true' }),
                ];
                buttons[0].addEventListener('click', clickSpy);
                return [makeMessage(dom, { is_user: 'false', is_system: 'false' }, 'rt-cyoa-choices', buttons)];
            },
        });

        // W and S must pass through even when #send_textarea is empty
        expect(fixture.keydown(fixture.textarea, 'w', { code: 'KeyW' }).defaultPrevented).toBe(false);
        expect(fixture.keydown(fixture.textarea, 's', { code: 'KeyS' }).defaultPrevented).toBe(false);
        expect(buttons.some(btn => btn.classList.contains('rt-cyoa-kbd-selected'))).toBe(false);

        // ArrowDown and Space work inside the empty composer
        expect(fixture.keydown(fixture.textarea, 'ArrowDown').defaultPrevented).toBe(true);
        expect(buttons[0].classList.contains('rt-cyoa-kbd-selected')).toBe(true);
        expect(fixture.keydown(fixture.textarea, ' ', { code: 'Space' }).defaultPrevented).toBe(true);
        expect(clickSpy).toHaveBeenCalledTimes(1);

        // Non-empty composer blocks arrows as well
        fixture.textarea.value = 'hello';
        expect(fixture.keydown(fixture.textarea, 'ArrowDown').defaultPrevented).toBe(false);
    });

    test('navigates pending level-up choices in Power User Mode and skips trailing hidden/intermediate messages', () => {
        let levelUpButtons = [];
        const picked = [];
        const fixture = createFixture({
            build: (dom) => {
                levelUpButtons = [
                    new dom.FakeHTMLButtonElement('Feat A', { 'data-cyoa-bound': 'true', 'data-levelup-choice': 'true' }),
                    new dom.FakeHTMLButtonElement('Feat B', { 'data-cyoa-bound': 'true', 'data-levelup-choice': 'true' }),
                ];
                levelUpButtons.forEach(btn => btn.addEventListener('click', () => picked.push(btn.textContent)));
                return [
                    makeMessage(dom, { is_user: 'false', is_system: 'false' }, 'rt-cyoa-choices', [
                        new dom.FakeHTMLButtonElement('Old choice', { 'data-cyoa-bound': 'true' }),
                    ]),
                    makeMessage(dom, { is_user: 'false', is_system: 'true', type: 'level_up' }, 'rt-cyoa-choices rt-levelup-choices', levelUpButtons),
                    makeMessage(dom, { is_user: 'false', is_system: 'true', class: 'multihog-hidden-tool' }),
                    makeMessage(dom, { is_user: 'false', is_system: 'true', type: 'level_up', class: 'rt-levelup-intermediate' }),
                ];
            },
        });

        expect(fixture.rootEl.classList.contains('rt-cyoa-active')).toBe(true);
        expect(fixture.keydown(fixture.body, 's', { code: 'KeyS' }).defaultPrevented).toBe(true);
        expect(levelUpButtons[0].classList.contains('rt-cyoa-kbd-selected')).toBe(true);
        expect(fixture.keydown(fixture.body, 'w', { code: 'KeyW' }).defaultPrevented).toBe(true);
        expect(levelUpButtons[1].classList.contains('rt-cyoa-kbd-selected')).toBe(true);
        expect(fixture.keydown(fixture.body, ' ', { code: 'Space' }).defaultPrevented).toBe(true);
        expect(picked).toEqual(['Feat B']);
    });

    test('ignores non-level-up system messages and disabled level-up choices', () => {
        const resolved = createFixture({
            build: dom => [
                makeMessage(dom, { is_user: 'false', is_system: 'true', type: 'level_up' }, 'rt-cyoa-choices rt-levelup-choices is-resolved', [
                    new dom.FakeHTMLButtonElement('Done A', { 'data-cyoa-bound': 'true', 'data-levelup-choice': 'true', disabled: '' }),
                ]),
            ],
        });
        expect(resolved.rootEl.classList.contains('rt-cyoa-active')).toBe(false);
        expect(resolved.keydown(resolved.body, 's', { code: 'KeyS' }).defaultPrevented).toBe(false);

        const sys = createFixture({
            build: dom => [
                makeMessage(dom, { is_user: 'false', is_system: 'true' }, 'rt-cyoa-choices', [
                    new dom.FakeHTMLButtonElement('System Button', { 'data-cyoa-bound': 'true' }),
                ]),
            ],
        });
        expect(sys.rootEl.classList.contains('rt-cyoa-active')).toBe(false);
        expect(sys.keydown(sys.body, 's', { code: 'KeyS' }).defaultPrevented).toBe(false);
    });

    test('handles Story Mode active level-up page and ignores locked Story Mode page', () => {
        let buttons = [];
        const active = createFixture({
            story: true,
            build: (dom) => {
                buttons = [
                    new dom.FakeHTMLButtonElement('Level Choice 1', { 'data-levelup-choice': 'true' }),
                    new dom.FakeHTMLButtonElement('Level Choice 2', { 'data-levelup-choice': 'true' }),
                ];
                return [
                    makeMessage(dom, { is_user: 'false', is_system: 'true', type: 'level_up', class: 'rt-story-page' }, 'rt-levelup-choices', buttons),
                ];
            },
        });
        expect(active.rootEl.classList.contains('rt-cyoa-active')).toBe(true);
        expect(active.keydown(active.body, 's', { code: 'KeyS' }).defaultPrevented).toBe(true);
        expect(buttons[0].classList.contains('rt-cyoa-kbd-selected')).toBe(true);

        const locked = createFixture({
            story: true,
            build: dom => [
                makeMessage(dom, { is_user: 'false', is_system: 'false', class: 'rt-story-page rt-story-locked' }, 'rt-cyoa-choices', [
                    new dom.FakeHTMLButtonElement('Locked', { 'data-cyoa-bound': 'true' }),
                ]),
            ],
        });
        expect(locked.rootEl.classList.contains('rt-cyoa-active')).toBe(false);
        expect(locked.keydown(locked.body, 's', { code: 'KeyS' }).defaultPrevented).toBe(false);
    });

    test('Escape clears active selection', () => {
        let button = null;
        const fixture = createFixture({
            build: (dom) => {
                button = new dom.FakeHTMLButtonElement('Only choice', { 'data-cyoa-bound': 'true' });
                return [makeMessage(dom, { is_user: 'false', is_system: 'false' }, 'rt-cyoa-choices', [button])];
            },
        });

        fixture.keydown(fixture.body, 's', { code: 'KeyS' });
        expect(button.classList.contains('rt-cyoa-kbd-selected')).toBe(true);
        fixture.keydown(fixture.body, 'Escape');
        expect(button.classList.contains('rt-cyoa-kbd-selected')).toBe(false);
    });
});
