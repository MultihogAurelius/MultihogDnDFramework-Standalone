const compass = 'N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW'.split(' ');

export function bearingToRadians(hint, fallbackRad) {
    if (typeof hint === 'number' && Number.isFinite(hint)) {
        return (((hint % 360) + 360) % 360) * Math.PI / 180;
    }
    if (typeof hint === 'string') {
        const idx = compass.indexOf(hint.trim().toUpperCase());
        if (idx >= 0) return idx * 22.5 * Math.PI / 180;
    }
    return fallbackRad;
}

const SITE_DISTANCE_FRACTION = Object.freeze({ inner: 0.30, mid: 0.55, outer: 0.78 });

/**
 * Compute T2 site positions guaranteed strictly inside `territoryCircle`
 * (`<= 0.85 * radius`) with spacing from sibling sites.
 */
export function placeSitesInTerritory(siteSpecs, territoryCircle, existingSites = []) {
    const occupied = [...existingSites];
    const minSpacing = Math.max(2, territoryCircle.radius * 0.22);
    const total = Math.max(1, occupied.length + siteSpecs.length);
    const result = {};

    siteSpecs.forEach(spec => {
        const frac = SITE_DISTANCE_FRACTION[spec.relativeDistance] ?? SITE_DISTANCE_FRACTION.mid;
        const maxDist = Math.max(1, territoryCircle.radius * 0.85);
        const baseDist = Math.min(maxDist, Math.max(1, territoryCircle.radius * frac));
        const fallbackAngle = ((occupied.length) / total) * Math.PI * 2 + 0.37;
        const baseAngle = bearingToRadians(spec.bearingHint, fallbackAngle);

        let chosen = null;
        for (let attempt = 0; attempt < 24 && !chosen; attempt++) {
            const angle = baseAngle + attempt * (Math.PI / 12);
            const dist = attempt > 12 ? Math.min(maxDist, baseDist * (attempt % 2 ? 0.75 : 1.15)) : baseDist;
            const x = Math.round((territoryCircle.x + dist * Math.sin(angle)) * 10) / 10;
            const y = Math.round((territoryCircle.y + dist * Math.cos(angle)) * 10) / 10;
            const tooClose = occupied.some(p => Math.hypot(x - p.x, y - p.y) < minSpacing);
            if (!tooClose) chosen = { x, y };
        }
        if (!chosen) {
            chosen = {
                x: Math.round((territoryCircle.x + baseDist * Math.sin(baseAngle)) * 10) / 10,
                y: Math.round((territoryCircle.y + baseDist * Math.cos(baseAngle)) * 10) / 10,
            };
        }
        result[spec.id] = { x: chosen.x, y: chosen.y, state: 'hidden', learned: '' };
        occupied.push(chosen);
    });
    return result;
}
