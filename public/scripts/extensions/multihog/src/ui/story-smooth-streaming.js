const HINT_KEY = 'rpg_tracker_story_streaming_hint';

/**
 * A popover that edits the native Smooth Streaming controls, so there is one source of truth.
 * It only recommends; it never changes the setting unless the player does.
 */
export function installSmoothStreamingMenu({ anchor, storage = globalThis.localStorage, doc = document }) {
    const native = {
        enabled: doc.querySelector('#smooth_streaming'),
        speed: doc.querySelector('#smooth_streaming_speed'),
    };
    if (!native.enabled || !native.speed) return { open() {}, close() {}, hintOnce() {}, popover: null };

    const popover = doc.createElement('div');
    popover.id = 'rt-story-streaming';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Smooth Streaming');
    popover.hidden = true;
    popover.innerHTML = `
        <p class="rt-story-streaming-hint" hidden>Story Mode reads best when text is revealed smoothly instead of in bursts.</p>
        <label class="checkbox_label"><input type="checkbox"><span>Smooth Streaming <em>(recommended)</em></span></label>
        <div class="rt-story-streaming-speed">
            <input type="range" min="0" max="100" step="10" aria-label="Smooth Streaming speed">
            <div><span>Slow</span><span>Fast</span></div>
        </div>`;
    doc.body.append(popover);
    const hint = popover.querySelector('.rt-story-streaming-hint');
    const box = popover.querySelector('input[type="checkbox"]');
    const slider = popover.querySelector('input[type="range"]');

    function sync() {
        box.checked = native.enabled.checked;
        slider.min = native.speed.min;
        slider.max = native.speed.max;
        slider.step = native.speed.step;
        slider.value = native.speed.value;
        slider.disabled = !box.checked;
    }
    function push(target, update) {
        update(target);
        target.dispatchEvent(new Event('input', { bubbles: true }));
        sync();
    }
    box.onchange = () => push(native.enabled, el => { el.checked = box.checked; });
    slider.oninput = () => push(native.speed, el => { el.value = slider.value; });

    function place() {
        const rect = anchor.getBoundingClientRect();
        const width = popover.offsetWidth || 280;
        popover.style.top = `${Math.round(rect.bottom + 6)}px`;
        popover.style.left = `${Math.round(Math.max(8, Math.min(rect.left, innerWidth - width - 8)))}px`;
    }
    function close() {
        popover.hidden = true;
        hint.hidden = true;
        anchor.setAttribute('aria-expanded', 'false');
    }
    function open({ withHint = false } = {}) {
        sync();
        hint.hidden = !withHint;
        popover.hidden = false;
        anchor.setAttribute('aria-expanded', 'true');
        place();
        box.focus({ preventScroll: true });
    }
    /** Shows the recommendation once, and only while Smooth Streaming is still off. */
    function hintOnce() {
        if (native.enabled.checked) return;
        try {
            if (storage.getItem(HINT_KEY)) return;
            storage.setItem(HINT_KEY, 'true');
        } catch { /* Without browser storage the hint would repeat, so skip it. */ return; }
        open({ withHint: true });
    }

    anchor.addEventListener('click', event => {
        event.stopPropagation();
        if (popover.hidden) open(); else close();
    });
    doc.addEventListener('pointerdown', event => {
        if (!popover.hidden && !popover.contains(event.target) && !anchor.contains(event.target)) close();
    });
    doc.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !popover.hidden) {
            close();
            anchor.focus();
        }
    });
    addEventListener('resize', () => { if (!popover.hidden) place(); });
    return { open, close, hintOnce, popover };
}
