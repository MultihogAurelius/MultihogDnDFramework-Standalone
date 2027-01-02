import { parseFlexibleFooter } from './footer-layout.js';
import { applyRevealIn } from '../reveal-in.js';
import { formatLocationFooterForDisplay, isReservedLocationMarker } from '../../../dungeon-reality.js';
import { computeXpBarPercentage } from '../../../../../multihog/xp-progression.js';

// Match the entire rendered suffix. Unfamiliar stats and annotations stay in the prose.
export function parseStatusFooter(text, { stockProgression = true } = {}) {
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
        xpRatio: computeXpBarPercentage(experience, target, level, stockProgression ? undefined : 0) / 100,
    };
}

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

function buildStrip(status) {
    const location = span('place', icon('location-dot'));
    status.path.forEach((part, index) => {
        const displayPart = isReservedLocationMarker(part) ? 'Open Country' : part;
        const tier = span(index === status.path.length - 1 ? 'current' : 'region', displayPart);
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

export function buildFlexibleStrip(items) {
    const strip = span('strip');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Turn status');
    for (const row of [...new Set(items.map(item => item.row))].sort((a, b) => a - b)) {
        const group = span('stats');
        for (const item of items.filter(i => i.row === row)) {
            const value = item.path ? formatLocationFooterForDisplay(item.value) : item.value;
            const label = item.label ? item.label + ': ' + value : value;
            const badge = item.ratio === null ? span('badge', icon(item.icon), label) : meter('resource', item.icon, label, item.ratio);
            badge.dataset.color = item.color;
            group.append(badge);
        }
        strip.append(group);
    }
    return strip;
}

function readTail(range) {
    const tail = range.cloneContents();
    if (tail.querySelector(':not(p, em, strong, b, i, br)')) return '';
    for (const node of tail.querySelectorAll('p, br')) node.after('\n');
    return tail.textContent.trim();
}

export function decorateStatusFooter(message, generationUpdate = false, layout = null, options = {}) {
    const root = message.querySelector('.mes_text');
    if (!root || root.querySelector('.rt-status-strip')) return;
    // Consider only trailing lines. Never consume a link, choice button, code or media.
    const candidates = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let remaining = 4096;
    for (let node = walker.lastChild(); node && remaining > 0 && candidates.length < 10; node = walker.previousNode()) {
        const text = node.nodeValue;
        remaining -= text.length;
        if (!text.trim()) continue;
        let start = node;
        while (start.parentNode !== root && start.parentNode.matches('em, strong, b, i') && !start.previousSibling) start = start.parentNode;
        if (start.parentNode !== root && !(start.parentNode.matches('p') && start.parentNode.parentNode === root)) continue;
        if (!start.previousSibling && start.parentNode !== root) start = start.parentNode;
        if (start.parentNode !== root && start.previousSibling && !start.previousSibling.matches?.('br, p') && !/^\s*(?:\(Status:|\[status\])/i.test(text)) continue;
        const range = document.createRange();
        range.setStartBefore(start);
        range.setEnd(root, root.childNodes.length);
        const source = readTail(range);
        if (!source || source.length > 4096) break;
        candidates.push({ range, source });
    }
    for (const { range, source } of candidates.reverse()) {
        const legacy = parseStatusFooter(source, options);
        const items = (!legacy || layout) && parseFlexibleFooter(source, layout, options);
        if (!legacy && !items) continue;
        const strip = items ? buildFlexibleStrip(items) : buildStrip(legacy);
        const raw = document.createElement('div');
        raw.className = 'rt-status-raw';
        raw.append(range.extractContents());
        root.append(raw, strip);
        if (generationUpdate) {
            requestAnimationFrame(() => animateChange(message, strip));
            applyRevealIn(message, 'status', [strip], { baseDelayMs: 220 });
        }
        return;
    }
}
