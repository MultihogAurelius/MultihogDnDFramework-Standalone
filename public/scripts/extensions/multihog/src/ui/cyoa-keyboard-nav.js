const ACTIVE_CLASS = 'rt-cyoa-active';
const SELECTED_CLASS = 'rt-cyoa-kbd-selected';
const CHOICE_SELECTOR = 'button[data-cyoa-bound="true"], .rt-cyoa-choices button, .rt-levelup-choices button, button[data-levelup-choice="true"]';

/**
 * Keyboard-only CYOA navigation shared by Story Mode and Power User Mode.
 * ArrowDown/ArrowUp (and W/S outside text fields) move a highlight across the active turn's choices;
 * Space confirms it; Esc clears it. Arrow keys and Space stay safe inside an empty composer (#send_textarea).
 */
export function installCyoaKeyboardNav({ doc = document } = {}) {
    const chat = doc.querySelector('#chat');
    if (!chat) return;

    let selectedBtn = null;
    let wasActive = false;

    function isVisible(btn) {
        return btn instanceof HTMLButtonElement && !btn.disabled && btn.getClientRects().length > 0;
    }

    function getLatestNavigableMessage() {
        let el = chat.lastElementChild;
        while (el) {
            if (el.classList?.contains('mes')
                && !el.classList.contains('multihog-hidden-tool')
                && !el.classList.contains('rt-levelup-intermediate')) {
                if (el.getAttribute('is_user') === 'false'
                    && (el.getAttribute('is_system') !== 'true' || el.getAttribute('type') === 'level_up')) {
                    return el;
                }
                return null;
            }
            el = el.previousElementSibling;
        }
        return null;
    }

    function getActiveChoices() {
        const rootEl = doc.documentElement;
        if (rootEl.classList.contains('rt-cyoa-streaming')) return [];
        const scope = chat.classList.contains('rt-story')
            ? chat.querySelector(':scope > .rt-story-page:not(.rt-story-locked)')
            : getLatestNavigableMessage();
        if (!scope) return [];
        return Array.from(scope.querySelectorAll(CHOICE_SELECTOR)).filter(isVisible);
    }

    function clearSelection() {
        if (!selectedBtn) return;
        selectedBtn.classList.remove(SELECTED_CLASS);
        selectedBtn = null;
    }

    function selectButton(btn) {
        clearSelection();
        selectedBtn = btn;
        btn.classList.add(SELECTED_CLASS);
        btn.scrollIntoView?.({ block: 'nearest' });
    }

    function sync() {
        const choices = getActiveChoices();
        const active = choices.length > 0;
        if (selectedBtn && !choices.includes(selectedBtn)) {
            clearSelection();
        }
        if (active !== wasActive) {
            wasActive = active;
            doc.documentElement.classList.toggle(ACTIVE_CLASS, active);
            if (typeof globalThis.CustomEvent === 'function') {
                doc.dispatchEvent(new globalThis.CustomEvent('rt_composer_placeholder_sync'));
            }
        }
    }

    function isSafeTarget(target, { allowEmptyComposer = false } = {}) {
        if (!(target instanceof Element)) return true;
        const isEmptyComposer = allowEmptyComposer
            && target.id === 'send_textarea'
            && target instanceof HTMLTextAreaElement
            && target.value === '';
        if (!isEmptyComposer && target.closest('input, textarea, select, [contenteditable]')) return false;
        if (target.closest('.drawer-content, .rpg-tracker-panel')) return false;
        return true;
    }

    const observer = new MutationObserver(sync);
    observer.observe(chat, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'type', 'data-cyoa-bound', 'data-levelup-choice', 'disabled'],
    });
    observer.observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
    });

    doc.addEventListener('input', event => {
        if (event.target instanceof Element && event.target.id === 'send_textarea' && selectedBtn) {
            clearSelection();
        }
    });

    doc.addEventListener('click', event => {
        if (selectedBtn && event.target instanceof Element && event.target.closest(CHOICE_SELECTOR)) {
            clearSelection();
        }
    }, true);

    doc.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        if (doc.querySelector('dialog[open]') || chat.classList.contains('rt-spectator-locked')) return;
        const rootEl = doc.documentElement;
        if (rootEl.classList.contains('rt-smooth-streaming') || rootEl.classList.contains('rt-combat-waiting')) return;

        if (event.key === 'Escape' && selectedBtn) {
            clearSelection();
            return;
        }

        const lowerKey = typeof event.key === 'string' ? event.key.toLowerCase() : '';
        const isArrowMove = event.key === 'ArrowDown' || event.key === 'ArrowUp';
        const isWasdMove = lowerKey === 'w' || lowerKey === 's';
        const isConfirm = event.code === 'Space' || event.key === ' ';
        if (!isArrowMove && !isWasdMove && !isConfirm) return;

        if (!isSafeTarget(event.target, { allowEmptyComposer: !isWasdMove })) return;

        const choices = getActiveChoices();
        if (!choices.length) return;

        if (isArrowMove || isWasdMove) {
            event.preventDefault();
            event.stopImmediatePropagation();
            const moveDown = event.key === 'ArrowDown' || lowerKey === 's';
            const currentIdx = selectedBtn ? choices.indexOf(selectedBtn) : -1;
            const nextIdx = moveDown
                ? (currentIdx < 0 ? 0 : (currentIdx + 1) % choices.length)
                : (currentIdx < 0 ? choices.length - 1 : (currentIdx - 1 + choices.length) % choices.length);
            selectButton(choices[nextIdx]);
        } else if (isConfirm && selectedBtn && choices.includes(selectedBtn)) {
            const btn = selectedBtn;
            if (event.target instanceof Element && event.target.closest('button, a, summary, [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="slider"]')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            clearSelection();
            btn.click();
        }
    }, true);

    sync();
}
