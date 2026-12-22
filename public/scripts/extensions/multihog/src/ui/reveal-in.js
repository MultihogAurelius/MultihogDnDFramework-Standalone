const REVEAL_WINDOW_MS = 2500;

/**
 * Fade in elements that were just added to a message. Streaming re-renders replace the DOM many times per second,
 * so the first appearance is timestamped on the message and each rebuilt element resumes the animation mid-way
 * (negative animation-delay) instead of restarting it.
 * @param {HTMLElement} message Message element that owns the elements.
 * @param {string} key Stable name for this kind of element ("choices", "status").
 * @param {HTMLElement[]} elements Freshly rendered elements to animate.
 * @param {{ baseDelayMs?: number, staggerSelector?: string, staggerMs?: number }} [options]
 */
export function applyRevealIn(message, key, elements, { baseDelayMs = 0, staggerSelector = '', staggerMs = 70 } = {}) {
    const flag = 'rtReveal' + key;
    if (!elements.length) {
        delete message.dataset[flag];
        return;
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    let started = Number(message.dataset[flag]);
    if (!started) {
        started = Date.now();
        message.dataset[flag] = String(started);
    }
    const elapsed = Date.now() - started;
    if (elapsed > REVEAL_WINDOW_MS) return;
    for (const element of elements) {
        element.classList.add('rt-reveal-in');
        element.style.setProperty('--rt-reveal-delay', baseDelayMs + 'ms');
        element.style.setProperty('--rt-reveal-elapsed', elapsed + 'ms');
        if (staggerSelector) {
            element.querySelectorAll(staggerSelector).forEach((child, index) => {
                child.style.setProperty('--rt-reveal-stagger', index * staggerMs + 'ms');
            });
        }
    }
}
