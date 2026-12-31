import { substituteParams } from '../../script.js';
import { lookupCombatPortraitSrc, normalizeEntityName } from '../extensions/multihog/portrait-storage.js';
import { resolveCampaignPlayer } from '../extensions/multihog/src/state/player-identity.js';
import { combatRoster } from './combat-tool-contract.js';
import { actorName } from './memo-actor-identity.js';
import { readVisualState } from './visual-state.js';

const NON_ALIAS_WORDS = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'by', 'for', 'with', 'from', 'and', 'or', 'but']);

function playerPortraitNames(state) {
    const player = resolveCampaignPlayer(state).name;
    const label = combatRoster(state.currentMemo).find(card => card.role === 'player')?.name;
    if (!/^\{\{\s*user\s*\}\}$/i.test(label || '')) return [player, label];
    // The tracker and Narrator display the expanded player name for a macro-based sheet.
    return [player || substituteParams('{{user}}')];
}

// Match only within this message. Never use a short name as a stored actor identity.
export function prosePortraitMatcher(state, playerNames = []) {
    const aliases = new Map();
    const labels = [...Object.keys(state.customPortraits || {}), ...playerNames,
        ...Object.values(state.memoActorBindings || {}).map(record => record?.label)];
    for (const label of labels) {
        const name = normalizeEntityName(label);
        if (!name) continue;
        const full = actorName(name);
        const parts = full.split(' ');
        const keysForLabel = parts.length > 1
            ? [full, parts[0], parts.at(-1)].filter(key => key === full || !NON_ALIAS_WORDS.has(key))
            : [full].filter(key => !NON_ALIAS_WORDS.has(key));
        for (const key of keysForLabel) {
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
            if (!sources.has(name)) sources.set(name, lookupCombatPortraitSrc(state, name, playerNames));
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
        if (image.parentElement?.classList.contains('rt-reveal-in')) return;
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
        draft.playerNames = playerPortraitNames(state);
        draft.match = null;
    }
    const playerNames = draft.playerNames;

    let combat = false;
    let turn = 0;
    for (const heading of root.querySelectorAll('p > strong:only-child')) {
        const match = /^⚔\uFE0F?\s+(.+)$/u.exec(heading.textContent.trim());
        if (!match || heading.childElementCount || heading.parentElement.textContent.trim() !== heading.textContent.trim()
            || heading.closest('blockquote, choices, button, pre, code, .rt-cyoa-choices')) continue;
        combat = true;
        const name = match[1].trim();
        heading.classList.add('mh-combat-turn');
        const src = state.enablePortraits !== false && lookupCombatPortraitSrc(state, name, playerNames);
        if (!src) continue;
        const image = portraitImage(draft.images, 'turn:' + turn++ + ':' + name, src, name);
        heading.replaceChildren(image, name);
    }
    if (!combat) decorateProse(paragraphs, state, playerNames, draft);
    if (activePreview && !activePreview.anchor.isConnected) scheduleHidePreview(activePreview.anchor);
}

const paragraphPortraits = new WeakMap();

export function refreshProsePortraits() {
    const state = readVisualState();
    const playerNames = playerPortraitNames(state);
    const match = state.enablePortraits === false || state.prosePortraits === false
        ? () => [] : prosePortraitMatcher(state, playerNames);
    for (const root of document.querySelectorAll('#chat .mes[is_user="false"]:not([is_system="true"]) .mes_text')) {
        const draft = drafts.get(root);
        if (draft) Object.assign(draft, { state, playerNames, match });
        if (!root.querySelector('.mh-combat-turn')) paintProsePortraits(root.querySelectorAll(':scope > p'), match);
    }
    if (activePreview && !activePreview.anchor.isConnected) hidePreviewNow();
}

function decorateProse(paragraphs, state, playerNames, draft = {}) {
    if (state.enablePortraits === false || state.prosePortraits === false) return;
    paintProsePortraits(paragraphs, draft.match ??= prosePortraitMatcher(state, playerNames));
}

function paintProsePortraits(paragraphs, match) {
    for (const paragraph of paragraphs) {
        const signature = JSON.stringify(match(paragraph.textContent || ''));
        if ((paragraphPortraits.get(paragraph) || '[]') === signature) continue;
        paragraphPortraits.set(paragraph, signature);
        const oldLabels = paragraph.querySelectorAll('.mh-portrait-name');
        if (oldLabels.length) {
            oldLabels.forEach(label => label.replaceWith(label.textContent));
            paragraph.normalize();
        }
        if (signature === '[]') continue;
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

let activePreview = null;

function positionPreview(image, label) {
    const rect = label.getBoundingClientRect();
    const left = rect.left + (rect.width - image.offsetWidth) / 2;
    const top = rect.top - image.offsetHeight - 8;
    image.style.left = Math.max(8, Math.min(left, window.innerWidth - image.offsetWidth - 8)) + 'px';
    image.style.top = Math.max(8, Math.min(top >= 8 ? top : rect.bottom + 8, window.innerHeight - image.offsetHeight - 8)) + 'px';
}

function hidePreviewNow() {
    if (!activePreview) return;
    clearTimeout(activePreview.hideTimer);
    const { image } = activePreview;
    activePreview = null;
    image.remove();
}

function scheduleHidePreview(label) {
    if (!activePreview || activePreview.anchor !== label) return;
    clearTimeout(activePreview.hideTimer);
    activePreview.hideTimer = setTimeout(() => {
        if (!activePreview || activePreview.anchor !== label) return;
        hidePreviewNow();
    }, 80);
}

function showPreview(label, name, src) {
    if (!label.isConnected) return;
    if (activePreview && activePreview.src === src && activePreview.image.isConnected) {
        clearTimeout(activePreview.hideTimer);
        activePreview.hideTimer = undefined;
        activePreview.anchor = label;
        activePreview.image.alt = name;
        positionPreview(activePreview.image, label);
        return;
    }
    hidePreviewNow();
    const image = document.createElement('img');
    image.className = 'mh-portrait-preview';
    image.popover = 'auto';
    image.alt = name;
    const entry = { image, src, hideTimer: undefined, anchor: label };
    activePreview = entry;
    image.addEventListener('error', () => {
        if (activePreview === entry) hidePreviewNow();
        else image.remove();
    }, { once: true });
    image.addEventListener('toggle', () => {
        if (!image.matches(':popover-open') && activePreview === entry) hidePreviewNow();
    });
    image.src = src;
    document.body.append(image);
    image.showPopover();
    positionPreview(image, label);
}

function portraitName({ name, text, src }) {
    const label = document.createElement('span');
    label.className = 'mh-portrait-name';
    label.textContent = text;
    label.tabIndex = 0;
    const show = () => showPreview(label, name, src);
    const hide = () => scheduleHidePreview(label);
    label.addEventListener('pointerenter', show);
    label.addEventListener('pointerleave', hide);
    label.addEventListener('focus', show);
    label.addEventListener('blur', hide);
    return label;
}
