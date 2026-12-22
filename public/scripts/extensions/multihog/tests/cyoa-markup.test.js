import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { decorateCyoaMechanicsInButton, restoreEscapedCyoaChoiceMarkup, splitMixedCyoaChoiceHost } from '../src/ui/panel/cyoa-markup.js';

describe('CYOA icon decoration', () => {
    it('keeps the submitted text intact and styles each mechanic independently', () => {
        const textContent = '1. 🧙🏽‍♀️ [Mage] Aim & fire — [🔋 2/3] [⚔️ Attack (+4) vs AC 15]';
        const btn = { textContent, dataset: {} };
        decorateCyoaMechanicsInButton(btn);
        expect(btn.dataset.cyoaRaw).toBe(textContent);
        expect(btn.innerHTML).toContain('<span class="rt-cyoa-icon">🧙🏽‍♀️</span>');
        expect(btn.innerHTML).toContain('<span class="rt-cyoa-tag">[Mage]</span> Aim &amp; fire');
        expect(btn.innerHTML).toContain('<span class="rt-cyoa-mech">[<span class="rt-cyoa-icon">🔋</span>');
        expect(btn.innerHTML).toContain('<span class="rt-cyoa-icon">⚔️</span> Attack');
        expect(btn.innerHTML).toContain('<span class="rt-cyoa-mod">(+4)</span>');
        expect(btn.innerHTML).toContain('<span class="rt-cyoa-dc">vs AC 15</span>');
    });

    it('decorates standalone actions and short checks without targets', () => {
        const btn = { textContent: '2. 🚪 Leave <quietly>', dataset: {} };
        decorateCyoaMechanicsInButton(btn);
        expect(btn.innerHTML).toBe('2. <span class="rt-cyoa-icon">🚪</span> Leave &lt;quietly&gt;');
        const check = { textContent: '3. Hide — [👣 Stealth]', dataset: {} };
        decorateCyoaMechanicsInButton(check);
        expect(check.innerHTML).toContain('rt-cyoa-mech');
    });
});

function createFakeDoc() {
    class FakeNode {
        constructor(nodeType) {
            this.nodeType = nodeType;
            this.parentNode = null;
        }
        remove() {
            if (!this.parentNode) return;
            const idx = this.parentNode.childNodes.indexOf(this);
            if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
            this.parentNode = null;
        }
        before(...items) {
            if (!this.parentNode) return;
            const parent = this.parentNode;
            for (const item of items) item.remove();
            const idx = parent.childNodes.indexOf(this);
            parent.childNodes.splice(idx, 0, ...items);
            for (const item of items) item.parentNode = parent;
        }
    }

    class FakeText extends FakeNode {
        constructor(text) {
            super(3);
            this.textContent = text;
        }
    }

    class FakeElement extends FakeNode {
        constructor(tag, doc, attrs = {}) {
            super(1);
            this.tagName = tag.toUpperCase();
            this.ownerDocument = doc;
            this.childNodes = [];
            this.className = '';
            this.attrs = { ...attrs };
        }
        get children() {
            return this.childNodes.filter(n => n.nodeType === 1);
        }
        get textContent() {
            return this.childNodes.map(n => n.textContent || '').join('');
        }
        getAttribute(name) {
            return this.attrs[name] ?? null;
        }
        append(...items) {
            for (const item of items) {
                item.remove();
                item.parentNode = this;
                this.childNodes.push(item);
            }
        }
    }

    const doc = {
        createElement: (tag, attrs) => new FakeElement(tag, doc, attrs),
        createTextNode: (text) => new FakeText(text),
    };
    return doc;
}

describe('restoreEscapedCyoaChoiceMarkup', () => {
    it('restores an escaped choices block into extension-owned DOM tags', () => {
        const input = 'Story.&lt;choices&gt;&lt;button&gt;1. Look&lt;/button&gt;&lt;button&gt;2. Leave&lt;/button&gt;&lt;/choices&gt;';

        expect(restoreEscapedCyoaChoiceMarkup(input))
            .toBe('Story.<choices><button>1. Look</button><button>2. Leave</button></choices>');
    });

    it('also restores bare escaped button sequences when XML wrapping is disabled', () => {
        const input = '&lt;button&gt;1. Look&lt;/button&gt;<br>&lt;button&gt;2. Leave&lt;/button&gt;';

        expect(restoreEscapedCyoaChoiceMarkup(input))
            .toBe('<button>1. Look</button><br><button>2. Leave</button>');
    });

    it('does not decode arbitrary markup or a lone literal button mention', () => {
        const input = 'Try &lt;button&gt; in your own template; &lt;script&gt;never&lt;/script&gt;.';

        expect(restoreEscapedCyoaChoiceMarkup(input)).toBe(input);
    });

    it('allows long mechanics text to wrap inside CYOA buttons', () => {
        const styles = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        const dynamicStyles = readFileSync(new URL('../../../multihog/cyoa-style.js', import.meta.url), 'utf8');

        expect(styles).toMatch(/\.rt-cyoa-mech[\s\S]*?white-space:\s*normal;/);
        expect(styles).toMatch(/\.rt-cyoa-mech[\s\S]*?overflow-wrap:\s*anywhere;/);
        expect(dynamicStyles).toMatch(/\.rt-cyoa-mech[\s\S]*?white-space:\s*normal\s*!important;/);
        expect(dynamicStyles).toMatch(/\.rt-cyoa-mech[\s\S]*?overflow-wrap:\s*anywhere\s*!important;/);
    });
});

describe('splitMixedCyoaChoiceHost', () => {
    it('extracts choice buttons from a <p> so a trailing status footer is not hidden by font-size:0', () => {
        const doc = createFakeDoc();
        const mesText = doc.createElement('div');
        const host = doc.createElement('p');
        const b1 = doc.createElement('button'); b1.append(doc.createTextNode('1. Look'));
        const b2 = doc.createElement('button'); b2.append(doc.createTextNode('2. Leave'));
        const status = doc.createElement('em'); status.append(doc.createTextNode('(Status: 32/32 HP) | (XP: 6,500/14,000) | (Location: Karrow Ford, Reaping Yard)'));
        const level = doc.createElement('em'); level.append(doc.createTextNode('Level 5 | 06:00 AM, Day 0'));
        host.append(b1, doc.createElement('br'), b2, doc.createElement('br'), status, doc.createElement('br'), level);
        mesText.append(host);

        expect(splitMixedCyoaChoiceHost(host)).toBe(true);
        expect(mesText.children).toHaveLength(2);
        expect(mesText.children[0].tagName).toBe('DIV');
        expect(mesText.children[0].className).toBe('rt-cyoa-choices');
        expect(mesText.children[0].children).toEqual([b1, b2]);
        expect(mesText.children[1].tagName).toBe('P');
        expect(mesText.children[1].children.map(el => el.tagName)).toEqual(['EM', 'BR', 'EM']);
        expect(mesText.children[1].textContent)
            .toBe('(Status: 32/32 HP) | (XP: 6,500/14,000) | (Location: Karrow Ford, Reaping Yard)Level 5 | 06:00 AM, Day 0');
    });

    it('preserves prose before and footer after a choice button run inside a <p>', () => {
        const doc = createFakeDoc();
        const mesText = doc.createElement('div');
        const host = doc.createElement('p');
        const b1 = doc.createElement('button'); b1.append(doc.createTextNode('1. Look'));
        const b2 = doc.createElement('button'); b2.append(doc.createTextNode('2. Leave'));
        const footer = doc.createElement('em'); footer.append(doc.createTextNode('Level 5 | 06:00 AM, Day 0'));
        host.append(doc.createTextNode('The soldier twitches.'), doc.createElement('br'), b1, doc.createTextNode('\n'), b2, doc.createElement('br'), footer);
        mesText.append(host);

        expect(splitMixedCyoaChoiceHost(host)).toBe(true);
        expect(mesText.children.map(el => el.tagName)).toEqual(['P', 'DIV', 'P']);
        expect(mesText.children[0].textContent).toBe('The soldier twitches.');
        expect(mesText.children[1].className).toBe('rt-cyoa-choices');
        expect(mesText.children[1].children).toEqual([b1, b2]);
        expect(mesText.children[2].textContent).toBe('Level 5 | 06:00 AM, Day 0');
    });

    it('replaces a choice button run in place inside a <div> host without dropping attributes', () => {
        const doc = createFakeDoc();
        const host = doc.createElement('div', { 'data-keep': '1' });
        const b1 = doc.createElement('button'); b1.append(doc.createTextNode('1. Look'));
        const b2 = doc.createElement('button'); b2.append(doc.createTextNode('2. Leave'));
        const footer = doc.createElement('em'); footer.append(doc.createTextNode('Footer'));
        host.append(doc.createTextNode('Intro.'), doc.createElement('br'), b1, doc.createElement('br'), b2, doc.createElement('br'), footer);
        const outer = doc.createElement('div');
        outer.append(host);

        expect(splitMixedCyoaChoiceHost(host)).toBe(true);
        expect(host.getAttribute('data-keep')).toBe('1');
        expect(host.children.map(el => el.tagName)).toEqual(['BR', 'DIV', 'BR', 'EM']);
        expect(host.children[1].className).toBe('rt-cyoa-choices');
        expect(host.children[1].children).toEqual([b1, b2]);
        expect(host.children[3].textContent).toBe('Footer');
    });

    it('returns false when choice buttons are not contiguous', () => {
        const doc = createFakeDoc();
        const host = doc.createElement('p');
        const b1 = doc.createElement('button');
        const note = doc.createElement('em');
        const b2 = doc.createElement('button');
        host.append(b1, note, b2);
        const outer = doc.createElement('div');
        outer.append(host);

        expect(splitMixedCyoaChoiceHost(host)).toBe(false);
        expect(host.children).toEqual([b1, note, b2]);
    });
});
