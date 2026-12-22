import { lookupCombatPortraitSrc } from '../extensions/multihog/portrait-storage.js';
import { parseParticipantBlocks } from './combat-tool-contract.js';
import { readVisualState } from './visual-state.js';

export function decorateCombatTurns(root, message) {
    if (!root || message?.is_user || message?.is_system || !root.textContent.includes('⚔')) return;
    let state, player;
    for (const heading of root.querySelectorAll('p > strong:only-child')) {
        const match = /^⚔\uFE0F?\s+(.+)$/u.exec(heading.textContent.trim());
        if (!match || heading.childElementCount || heading.parentElement.textContent.trim() !== heading.textContent.trim()
            || heading.closest('blockquote, choices, button, pre, code, .mh-combat-turn')) continue;
        const name = match[1].trim();
        if (!state) {
            try {
                state = readVisualState();
            } catch (error) {
                if (error.code === 'CAMPAIGN_NOT_LOADED') return;
                throw error;
            }
            const sheet = state.currentMemo?.split('[CHARACTER]')[1]?.split('[/CHARACTER]')[0];
            player = parseParticipantBlocks(sheet || '')[0]?.name || state.playerCharacter?.name;
        }
        heading.classList.add('mh-combat-turn');
        const src = state.enablePortraits !== false && lookupCombatPortraitSrc(state, name, player);
        if (!src) continue;
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.addEventListener('error', () => heading.replaceChildren('⚔ ' + name), { once: true });
        image.src = src;
        heading.replaceChildren(image, name);
    }
}
