const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// Keep variation selectors, skin tones and joined emoji in the same filtered span.
function decorateLeadingIcon(text) {
    const icon = graphemes.segment(text).containing(0)?.segment;
    if (!icon || !/[\p{Extended_Pictographic}\p{Emoji_Presentation}\u20E3]/u.test(icon)) return text;
    return '<span class="rt-cyoa-icon">' + icon + '</span>' + text.slice(icon.length);
}

function isCyoaMechanicalBracket(inner) {
    return /\bDC(?:\b|\d)|vs\s*AC|AC\s*\d+|\(\s*[+\-]?\d|GP\b|per\s+(short|long)\s+rest|untrained|timeskip|hour|\d+\s*\/\s*\d+/i.test(inner);
}

/** @param {HTMLButtonElement} btn */
export function decorateCyoaMechanicsInButton(btn) {
    const raw = (btn.textContent || '').trim();
    if (!raw || (btn.dataset.cyoaDecorated === 'true' && btn.dataset.cyoaRaw === raw
        && btn.querySelector('.rt-cyoa-mech, .rt-cyoa-tag, .rt-cyoa-icon'))) return;
    btn.dataset.cyoaRaw = raw;

    // Escape the entire label before adding our own markup, including action-only choices.
    const escaped = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const brackets = escaped.replace(/\[([^\]]+)\]/g, (match, inner, offset) => {
        const body = inner.replace(/^(\s*)(.*)$/u, (_, gap, text) => gap + decorateLeadingIcon(text));
        if (body === inner && offset < 24 && inner.length <= 40 && !isCyoaMechanicalBracket(inner)) {
            return '<span class="rt-cyoa-tag">' + match + '</span>';
        }
        const formatted = body
            .replace(/\b(vs\s*AC\s*\d+|DC\s*\d+)/gi, '<span class="rt-cyoa-dc">$1</span>')
            .replace(/(\(\s*[+\-]?\d[^)]*\))/g, '<span class="rt-cyoa-mod">$1</span>');
        return '<span class="rt-cyoa-mech">[' + formatted + ']</span>';
    });
    const html = brackets.replace(/^(\d+[.)]\s*)?(.*)$/u, (_, number = '', text) => number + decorateLeadingIcon(text));
    if (html !== escaped) {
        btn.innerHTML = html;
        btn.dataset.cyoaDecorated = 'true';
    }
}

/**
 * Restores the CYOA tags when a chat formatter has rendered them as literal text.
 *
 * Only the two extension-owned tag names are restored, and only when there are at
 * least two complete choices. That keeps normal prose (including an incidental
 * mention of a single `<button>` tag) untouched.
 */
export function restoreEscapedCyoaChoiceMarkup(html) {
    if (typeof html !== 'string' || !html.includes('&lt;')) return html;

    const escapedButton = /&lt;\s*button\s*&gt;[\s\S]*?&lt;\s*\/\s*button\s*&gt;/gi;
    const completeButtons = html.match(escapedButton) || [];
    if (completeButtons.length < 2) return html;

    // Do not decode arbitrary HTML supplied by a model. These two harmless,
    // extension-owned wrapper tags are all we need to turn into DOM buttons.
    return html.replace(/&lt;\s*(\/?)\s*(choices|button)\s*&gt;/gi, '<$1$2>');
}

/** Flatten choice hosts even when the message is still detached during its first render. */
export function replaceCyoaChoiceHosts(hosts, buttons) {
    const first = hosts[0];
    if (!first?.parentNode) return;
    const wrap = first.ownerDocument.createElement('div');
    wrap.className = 'rt-cyoa-choices';
    first.before(wrap);
    wrap.append(...buttons);
    for (const host of hosts) {
        if (host.parentNode !== wrap) host.remove();
    }
}

function isEmptyGapNode(node) {
    if (node.nodeType === 3) return !String(node.textContent || '').trim();
    return node.nodeType === 1 && node.tagName === 'BR';
}

function trimEdgeGapNodes(nodes) {
    let start = 0;
    let end = nodes.length;
    while (start < end && isEmptyGapNode(nodes[start])) start++;
    while (end > start && isEmptyGapNode(nodes[end - 1])) end--;
    return nodes.slice(start, end);
}

/**
 * Extract a contiguous run of 2+ choice buttons from a `<p>`/`<div>` that also
 * contains surrounding prose or a trailing status footer (e.g. when Showdown
 * keeps `</choices>` and the footer in the same `<p>` after DOMPurify strips
 * the `<choices>` tag).
 */
export function splitMixedCyoaChoiceHost(host, isChromeButton = () => false) {
    if (!host?.parentNode) return false;
    const nodes = Array.from(host.childNodes);
    let runStart = -1;
    let runEnd = -1;
    let buttons = [];

    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const isChoiceButton = node.nodeType === 1
            && node.tagName === 'BUTTON'
            && !isChromeButton(node);
        if (isChoiceButton) {
            if (runStart === -1) runStart = i;
            runEnd = i + 1;
            buttons.push(node);
            continue;
        }
        if (runStart !== -1 && isEmptyGapNode(node)) continue;
        if (buttons.length >= 2) break;
        runStart = -1;
        runEnd = -1;
        buttons = [];
    }

    if (buttons.length < 2) return false;

    const before = trimEdgeGapNodes(nodes.slice(0, runStart));
    const after = trimEdgeGapNodes(nodes.slice(runEnd));
    if (!before.length && !after.length) {
        replaceCyoaChoiceHosts([host], buttons);
        return true;
    }

    const doc = host.ownerDocument;
    const wrap = doc.createElement('div');
    wrap.className = 'rt-cyoa-choices';

    if (host.tagName === 'P') {
        wrap.append(...buttons);
        const parts = [];
        if (before.length) {
            const p = doc.createElement('p');
            p.append(...before);
            parts.push(p);
        }
        parts.push(wrap);
        if (after.length) {
            const p = doc.createElement('p');
            p.append(...after);
            parts.push(p);
        }
        host.before(...parts);
        host.remove();
        return true;
    }

    nodes[runStart].before(wrap);
    wrap.append(...buttons);
    for (let i = runStart; i < runEnd; i++) {
        if (nodes[i].parentNode !== wrap) nodes[i].remove();
    }
    return true;
}
