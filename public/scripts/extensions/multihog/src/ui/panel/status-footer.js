// Match the entire rendered suffix. Unfamiliar stats and annotations stay in the prose.
export function parseStatusFooter(text) {
    const match = text.trim().match(/^\(Status:\s*([\d,]+)\s*\/\s*([\d,]+)\s*(?:HP)?\)\s*\|\s*\(XP:\s*([\d,]+)\s*\/\s*([\d,]+)\)\s*\|\s*\(Location:\s*(.+)\)\s*\\?\s*Level\s+(\d+)\s*\|\s*((0?[1-9]|1[0-2]):[0-5]\d\s*([AP]M)),\s*(Day\s+\d+)\.?$/i);
    if (!match) return null;
    const [, hp, maxHp, xp, maxXp, place, level, time, hour, period, day] = match;
    const numbers = [hp, maxHp, xp, maxXp].map(value =>
        /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value) ? Number(value.replaceAll(',', '')) : NaN);
    const [health, capacity, experience, target] = numbers;
    const path = place.split(',').map(part => part.trim());
    if (!numbers.every(Number.isSafeInteger) || !capacity || !target || path.includes('') || place.includes('|')) return null;
    const hours = Number(hour) % 12 + (period.toUpperCase() === 'PM' ? 12 : 0);
    return {
        hp, maxHp, xp, maxXp, path, level, time, day,
        daylight: hours >= 6 && hours < 18,
        healthRatio: Math.min(1, health / capacity),
        xpRatio: Math.min(1, experience / target),
    };
}

function buildStrip(status) {
    function span(name, ...children) {
        const el = document.createElement('span');
        el.className = 'rt-status-' + name;
        el.append(...children);
        return el;
    }

    function icon(name) {
        const el = document.createElement('i');
        el.className = 'fa-solid fa-' + name;
        el.setAttribute('aria-hidden', 'true');
        return el;
    }

    function meter(name, symbol, label, ratio) {
        const fill = span('fill');
        fill.style.transform = 'scaleX(' + ratio + ')';
        const track = span('track', fill);
        track.setAttribute('aria-hidden', 'true');
        return span(name, icon(symbol), label, track);
    }

    const location = span('place', icon('location-dot'));
    status.path.forEach((part, index) => {
        const tier = span(index === status.path.length - 1 ? 'current' : 'region', part);
        if (index) tier.prepend(span('separator', '›\u00a0\u00a0'));
        location.append(tier);
    });
    const strip = span('strip',
        span('stats',
            meter('hp', 'heart', status.hp + '/' + status.maxHp + ' HP', status.healthRatio),
            span('level', icon('star'), 'Level ' + status.level),
            meter('xp', 'gem', status.xp + '/' + status.maxXp + ' XP', status.xpRatio)),
        span('scene', location, span('time', icon(status.daylight ? 'sun' : 'moon'), status.time + ' · ' + status.day)),
    );
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Turn status');
    return strip;
}

function animateChange(message, strip) {
    if (!message.matches('#chat .mes:last-child') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let previous = message.previousElementSibling;
    while (previous?.matches('[is_user="true"], [is_system="true"]')) previous = previous.previousElementSibling;
    for (const selector of ['.rt-status-hp .rt-status-fill', '.rt-status-xp .rt-status-fill']) {
        const from = previous?.querySelector(selector)?.style.transform;
        const fill = strip.querySelector(selector);
        if (from && from !== fill.style.transform) {
            fill.animate([{ transform: from }, { transform: fill.style.transform }], { duration: 550, easing: 'ease-out' });
        }
    }
}

export function decorateStatusFooter(message, generationUpdate = false) {
    const root = message.querySelector('.mes_text');
    if (!root || root.querySelector('.rt-status-strip')) return;

    // Showdown can split the two lines into paragraphs or share one with choices.
    // Only consume trailing text and emphasis, never links, code, buttons or media.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let start = walker.lastChild();
    while (start && !/^\s*\(Status:/i.test(start.nodeValue || '')) start = walker.previousNode();
    if (!start) return;
    while (start.parentNode !== root) {
        const parent = start.parentNode;
        if (!parent.matches('p, em, strong, b, i')) return;
        if (start.previousSibling) break;
        start = parent;
    }
    if (start.parentNode !== root && !(start.parentNode.matches('p') && start.parentNode.parentNode === root)) return;
    const range = document.createRange();
    range.setStartBefore(start);
    range.setEnd(root, root.childNodes.length);
    const tail = range.cloneContents();
    if (tail.querySelector(':not(p, em, strong, b, i, br)')) return;
    const status = parseStatusFooter(tail.textContent);
    if (!status) return;
    const strip = buildStrip(status);
    range.deleteContents();
    root.append(strip);
    if (generationUpdate) requestAnimationFrame(() => animateChange(message, strip));
}
