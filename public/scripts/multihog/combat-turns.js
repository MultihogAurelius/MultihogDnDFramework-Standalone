import { lookupCombatPortraitSrc, normalizeEntityName } from '../extensions/multihog/portrait-storage.js';
import { combatRoster } from './combat-tool-contract.js';
import { actorName } from './memo-actor-identity.js';
import { readVisualState } from './visual-state.js';

// Match only within this message. Never use a short name as a stored actor identity.
export function prosePortraitMatcher(state, player) {
    const aliases = new Map();
    const labels = [...Object.keys(state.customPortraits || {}), player,
        ...Object.values(state.memoActorBindings || {}).map(record => record?.label)];
    for (const label of labels) {
        const name = normalizeEntityName(label);
        if (!name) continue;
        const full = actorName(name);
        const parts = full.split(' ');
        for (const key of [full, parts[0], parts.at(-1)]) {
            if (!aliases.has(key)) aliases.set(key, name);
            else if (actorName(aliases.get(key)) !== full) aliases.set(key, null);
        }
    }
    const keys = [...aliases.keys()].sort((a, b) => b.length - a.length);
    if (!keys.length) return () => [];
    const alternatives = keys.map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', '\\s+')).join('|');
    const pattern = new RegExp('(?<![\\p{L}\\p{M}\\p{N}_-])(?:' + alternatives + ')(?![\\p{L}\\p{M}\\p{N}_-])', 'giu');
    const sources = new Map();
    return text => {
        const portraits = [];
        for (const match of text.matchAll(pattern)) {
            const name = aliases.get(actorName(match[0]));
            if (!name) continue;
            if (!sources.has(name)) sources.set(name, lookupCombatPortraitSrc(state, name, player));
            const src = sources.get(name);
            if (src) portraits.push({ name, src, index: match.index, text: match[0] });
        }
        return portraits;
    };
}

// Markdown replaces every paragraph on each draft frame. Reattach the same
// image so its load and Web Animation continue through the final render.
const drafts = new WeakMap();

function portraitImage(images, key, src, name) {
    const previous = images.get(key);
    if (previous?.getAttribute('src') === src) return previous;
    const image = document.createElement('img');
    images.set(key, image);
    image.alt = '';
    image.title = name;
    image.loading = 'lazy';
    image.addEventListener('load', () => {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        image.animate([
            { opacity: 0, transform: 'translateX(-6px) scale(.94)' },
            { opacity: 1, transform: 'translateX(0) scale(1)' },
        ], { duration: 440, easing: 'ease-out', fill: 'backwards' });
    }, { once: true });
    image.addEventListener('error', () => {
        if (image.parentElement?.classList.contains('mh-combat-turn')) image.parentElement.replaceChildren('⚔ ' + name);
        else image.remove();
        images.delete(key);
    }, { once: true });
    image.src = src;
    return image;
}

export function decorateMessagePortraits(root, message, streaming = false) {
    if (!root || message?.is_user || message?.is_system || root.querySelector('.mh-portrait-name, .mh-combat-turn')) return;
    const previous = drafts.get(root);
    const draft = previous && previous.id === message?.message_id ? previous : { id: message?.message_id, images: new Map() };
    if (streaming) drafts.set(root, draft);
    else drafts.delete(root);
    const paragraphs = root.querySelectorAll(':scope > p');
    if (!paragraphs.length && !root.textContent.includes('⚔')) return;
    let state;
    try {
        state = streaming && draft.state ? draft.state : readVisualState();
    } catch (error) {
        if (error.code === 'CAMPAIGN_NOT_LOADED') return;
        throw error;
    }
    if (state !== draft.state) {
        draft.state = state;
        draft.player = combatRoster(state.currentMemo).find(card => card.role === 'player')?.name || state.playerCharacter?.name;
        draft.match = null;
    }
    const player = draft.player;

    let combat = false;
    let turn = 0;
    for (const heading of root.querySelectorAll('p > strong:only-child')) {
        const match = /^⚔\uFE0F?\s+(.+)$/u.exec(heading.textContent.trim());
        if (!match || heading.childElementCount || heading.parentElement.textContent.trim() !== heading.textContent.trim()
            || heading.closest('blockquote, choices, button, pre, code, .rt-cyoa-choices')) continue;
        combat = true;
        const name = match[1].trim();
        heading.classList.add('mh-combat-turn');
        const src = state.enablePortraits !== false && lookupCombatPortraitSrc(state, name, player);
        if (!src) continue;
        const image = portraitImage(draft.images, 'turn:' + turn++ + ':' + name, src, name);
        heading.replaceChildren(image, name);
    }
    if (!combat) decorateProse(paragraphs, state, player, draft);
}

export function refreshProsePortraits() {
    const state = readVisualState();
    const player = combatRoster(state.currentMemo).find(card => card.role === 'player')?.name || state.playerCharacter?.name;
    for (const root of document.querySelectorAll('#chat .mes[is_user="false"]:not([is_system="true"]) .mes_text')) {
        drafts.delete(root);
        root.querySelectorAll('.mh-portrait-name').forEach(label => label.replaceWith(label.textContent));
        root.querySelectorAll(':scope > p').forEach(paragraph => paragraph.normalize());
        if (!root.querySelector('.mh-combat-turn')) decorateProse(root.querySelectorAll(':scope > p'), state, player);
    }
}

function decorateProse(paragraphs, state, player, draft = {}) {
    if (state.enablePortraits === false || state.prosePortraits === false) return;
    const match = draft.match ??= prosePortraitMatcher(state, player);
    for (const paragraph of paragraphs) {
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.parentElement.closest('a, button, choices, .rt-cyoa-choices, code, pre, .mh-skill-roll, .mh-xp-award')) nodes.push(node);
        }
        for (const node of nodes) {
            const matches = match(node.data);
            if (!matches.length) continue;
            const fragment = document.createDocumentFragment();
            let offset = 0;
            for (const mention of matches) {
                fragment.append(node.data.slice(offset, mention.index), portraitName(mention));
                offset = mention.index + mention.text.length;
            }
            fragment.append(node.data.slice(offset));
            node.replaceWith(fragment);
        }
    }
}

function portraitName({ name, text, src }) {
    const label = document.createElement('span');
    label.className = 'mh-portrait-name';
    label.textContent = text;
    label.tabIndex = 0;
    let preview;
    function hide() {
        preview?.remove();
        preview = null;
    }
    function show() {
        if (preview || !label.isConnected) return;
        const image = document.createElement('img');
        preview = image;
        image.className = 'mh-portrait-preview';
        image.popover = 'auto';
        image.alt = name;
        image.addEventListener('error', () => image.remove(), { once: true });
        image.addEventListener('toggle', () => {
            if (!image.matches(':popover-open') && preview === image) hide();
        });
        image.src = src;
        label.append(image);
        image.showPopover();
        const rect = label.getBoundingClientRect();
        const left = rect.left + (rect.width - image.offsetWidth) / 2;
        const top = rect.top - image.offsetHeight - 8;
        image.style.left = Math.max(8, Math.min(left, window.innerWidth - image.offsetWidth - 8)) + 'px';
        image.style.top = Math.max(8, Math.min(top >= 8 ? top : rect.bottom + 8, window.innerHeight - image.offsetHeight - 8)) + 'px';
    }
    label.addEventListener('pointerenter', show);
    label.addEventListener('pointerleave', hide);
    label.addEventListener('focus', show);
    label.addEventListener('blur', hide);
    return label;
}
