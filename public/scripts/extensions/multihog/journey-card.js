const openings = new Map();

export function journeyOpen(id, live) {
    if (!openings.has(id)) {
        if (openings.size >= 256) openings.delete(openings.keys().next().value);
        openings.set(id, Boolean(live));
    }
    return openings.get(id);
}

const distance = km => km < 0.001 ? '<1 m' : Number(km.toFixed(3)) + ' km';

export function journeyLines(leg) {
    const status = leg.remainingKm > 0 ? 'Stopped' : 'Arrived';
    return [
        ['summary', ['Journey', leg.route, distance(leg.km), leg.bearing, leg.minutes + ' min'].filter(Boolean).join(' · ')],
        ['div', 'From ' + leg.start],
        ['strong', status + ' at ' + leg.stop],
        ...(leg.encounter ? [['p', 'Encounter here · ' + [leg.encounter, leg.approach].filter(Boolean).join(' — ')]] : []),
        ...(leg.event ? [['p', 'Travel event here · See the narration below.']] : []),
        ...(leg.remainingKm > 0 ? [['small', distance(leg.remainingKm) + ' remaining toward ' + leg.toward]] : []),
    ];
}

export function renderJourney(root, message, live, streaming) {
    root?.querySelector?.('.mh-journey')?.remove();
    const leg = message?.extra?.journey;
    if (streaming || message?.is_user || message?.is_system || !leg?.runId || !(leg.km > 0)
        || !Number.isFinite(leg.km) || !Number.isInteger(leg.minutes)) return;
    const text = root?.querySelector?.('.mes_text');
    if (!text) return;
    const card = document.createElement('details');
    card.className = 'mh-journey';
    card.open = journeyOpen(leg.runId, live);
    card.addEventListener('toggle', () => {
        if (card.isConnected) openings.set(leg.runId, card.open);
    });
    for (const [tag, label] of journeyLines(leg)) {
        const node = document.createElement(tag);
        node.textContent = label;
        card.append(node);
    }
    text.before(card);
}
