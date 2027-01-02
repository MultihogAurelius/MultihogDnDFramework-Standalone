const presentations = new Map();
const entranceMs = 1625;

// Keep the original deadline when a committed message is rendered again.
export function journeyTiming(id, live, reducedMotion, now = Date.now()) {
    if (!presentations.has(id)) {
        if (!live) return null;
        if (presentations.size >= 256) presentations.delete(presentations.keys().next().value);
        presentations.set(id, { start: now, duration: reducedMotion ? 0 : entranceMs });
    }
    const entry = presentations.get(id);
    if (!live) return null;
    const elapsed = now - entry.start;
    const remaining = entry.duration + 3000 - elapsed;
    return remaining > 0 ? { elapsed, remaining, duration: entry.duration } : null;
}

export function presentJourney(card, choices, reveal) {
    const timing = card && journeyTiming(card.dataset.runId, true, window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    if (!timing) return reveal();
    const { elapsed, duration, remaining } = timing;
    const owner = card.closest('.mes');
    if (owner) owner.dataset.journeyPresentation = card.dataset.runId;
    if (elapsed < duration) {
        card.animate?.([
            { opacity: 0, transform: 'translateY(-10px)', clipPath: 'inset(0 0 90% round .8em)' },
            { opacity: 1, transform: 'translateY(0)', clipPath: 'inset(0 0 0 round .8em)' },
        ], { duration, delay: -elapsed, easing: 'ease-in-out', fill: 'backwards' });
    }
    choices.forEach(node => node.classList.add('mh-journey-wait'));
    setTimeout(() => {
        if (!card.isConnected) return;
        if (owner) delete owner.dataset.journeyPresentation;
        const chat = card.closest('.rt-story-page, #chat');
        const pinned = chat && chat.scrollHeight - chat.clientHeight - chat.scrollTop < 10;
        choices.forEach(node => node.classList.remove('mh-journey-wait'));
        reveal();
        if (pinned) chat.scrollTop = chat.scrollHeight;
    }, remaining);
}

const distance = km => km < 0.001 ? '<1 m' : Number(km.toFixed(3)) + ' km';

export function journeyLines(leg) {
    const status = leg.remainingKm > 0 ? 'Stopped' : 'Arrived';
    return [
        ['header', ['Journey', leg.route, distance(leg.km), leg.bearing, leg.minutes + ' min'].filter(Boolean).join(' · ')],
        ['div', 'From ' + leg.start],
        ['strong', status + ' at ' + leg.stop],
        ...(leg.encounter ? [['p', 'Encounter here · ' + [leg.encounter, leg.approach].filter(Boolean).join(' — ')]] : []),
        ...(leg.event ? [['p', 'Travel event here · See the narration above.']] : []),
        ...(leg.remainingKm > 0 ? [['small', distance(leg.remainingKm) + ' remaining toward ' + leg.toward]] : []),
    ];
}

export function renderJourney(root, message, live, streaming) {
    root?.querySelector?.('.mh-journey')?.remove();
    const leg = message?.extra?.journey;
    // Smooth Stream replay reuses the saved leg, including its original run ID.
    if (streaming && live && leg?.runId) presentations.delete(String(leg.runId));
    if (streaming || message?.is_user || message?.is_system || !leg?.runId || !(leg.km > 0)
        || !Number.isFinite(leg.km) || !Number.isInteger(leg.minutes)) return;
    const text = root?.querySelector?.('.mes_text');
    if (!text) return;
    const card = document.createElement('section');
    card.className = 'mh-journey';
    card.dataset.runId = leg.runId;
    for (const [tag, label] of journeyLines(leg)) {
        const node = document.createElement(tag);
        node.textContent = label;
        card.append(node);
    }
    const anchor = text.querySelector('.rt-cyoa-choices, choices, button[data-cyoa-bound], .rt-status-raw, .rt-status-strip');
    if (anchor) anchor.before(card);
    else text.append(card);
    return card;
}
