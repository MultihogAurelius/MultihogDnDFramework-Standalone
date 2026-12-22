const ACTIVE_CLASS = 'rt-cyoa-active';
const SELECTED_CLASS = 'rt-cyoa-kbd-selected';
const CHOICE_SELECTOR = 'button[data-cyoa-bound="true"], .rt-cyoa-choices button, button[data-levelup-choice="true"]';

/**
 * Keyboard-only CYOA navigation shared by Story Mode and Power User Mode.
 * ArrowDown/ArrowUp move a highlight across the active turn's choices; Space confirms it; Esc clears it.
 * Safe inside an empty composer (#send_textarea) so keyboard-only players never need to leave it.
 */
export function installCyoaKeyboardNav({ doc = document } = {}) {
    const chat = doc.querySelector('#chat');
    if (!chat) return;

    let selectedBtn = null;
    let wasActive = false;

    function isVisible(btn) {
        return btn instanceof HTMLButtonElement && !btn.disabled && btn.getClientRects().length > 0;
    }

    function getActiveChoices() {
        const rootEl = doc.documentElement;
        if (rootEl.classList.contains('rt-cyoa-streaming')) return [];
        let scope = null;
        if (chat.classList.contains('rt-story')) {
            scope = chat.querySelector(':scope > .rt-story-page:not(.rt-story-locked)');
        } else {
            const last = chat.querySelector(':scope > .mes:last-child');
            if (last?.getAttribute('is_user') === 'false'
                && last.getAttribute('is_system') !== 'true'
                && !last.classList.contains('multihog-hidden-tool')) {
                scope = last;
            }
        }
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

    function isSafeTarget(target) {
        if (!(target instanceof Element)) return true;
        const isEmptyComposer = target.id === 'send_textarea'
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
        attributeFilter: ['class', 'data-cyoa-bound', 'data-levelup-choice', 'disabled'],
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
        if (doc.querySelector('dialog[open]')) return;
        const rootEl = doc.documentElement;
        if (rootEl.classList.contains('rt-smooth-streaming') || rootEl.classList.contains('rt-combat-waiting')) return;

        if (event.key === 'Escape' && selectedBtn) {
            clearSelection();
            return;
        }

        if (!isSafeTarget(event.target)) return;

        const choices = getActiveChoices();
        if (!choices.length) return;

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopImmediatePropagation();
            const currentIdx = selectedBtn ? choices.indexOf(selectedBtn) : -1;
            const nextIdx = event.key === 'ArrowDown'
                ? (currentIdx < 0 ? 0 : (currentIdx + 1) % choices.length)
                : (currentIdx < 0 ? choices.length - 1 : (currentIdx - 1 + choices.length) % choices.length);
            selectButton(choices[nextIdx]);
        } else if ((event.code === 'Space' || event.key === ' ') && selectedBtn && choices.includes(selectedBtn)) {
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
