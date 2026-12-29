import { roadGeometry } from './road-geometry.js';
import { formatDistance } from './distance-units.js';

const svgNS = 'http://www.w3.org/2000/svg';

function draw(parent, tag, attrs, content) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (content) node.textContent = content;
    parent.append(node);
    return node;
}

function makeZoomFixed(parent, ax, ay, attrs = {}) {
    const group = draw(parent, 'g', {
        ...attrs,
        class: ['mh-zoom-fixed', attrs.class].filter(Boolean).join(' '),
        'data-ax': ax,
        'data-ay': ay,
        transform: `translate(${ax} ${ay})`,
    });
    return group;
}

export function markerLayout(sites, territory, territories = [], party, routes = []) {
    const marked = sites.filter(site => Number.isFinite(site.x) && (!territory || site.territories.some(row => row.id === territory)));
    const visible = territories.filter(row => !territory || row.id === territory || row.ancestors?.includes(territory));
    const xs = marked.map(site => site.x), ys = marked.map(site => site.y);
    const ids = new Set(marked.map(site => site.id));
    for (const route of routes) {
        if (!ids.has(route.from) || !ids.has(route.to)) continue;
        for (const bend of route.waypoints || []) {
            xs.push(bend.x);
            ys.push(bend.y);
        }
    }
    const showParty = party && (!territory || party.territoryIds.includes(territory));
    if (showParty) {
        xs.push(party.x);
        ys.push(party.y);
    }
    for (const { x, y, radius } of visible) {
        xs.push(x - radius, x + radius);
        ys.push(y - radius, y + radius);
    }
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.max(...ys), bottom = Math.min(...ys);
    // ~15% breathing margin around all T1 circles and outer labels inside the 840x460 viewBox.
    const scale = xs.length ? Math.min(580 / (right - left || 1), 305 / (top - bottom || 1)) : 1;
    const project = point => ({ x: 420 + (point.x - (left + right) / 2) * scale, y: 230 - (point.y - (top + bottom) / 2) * scale });
    return { scale, project, partyPoint: showParty ? project(party) : null,
        points: new Map(marked.map(site => [site.id, { site, ...project(site) }])),
        circles: visible.map(row => ({ ...row, ...project(row), r: row.radius * scale })) };
}

function labelBox(x, y, width, size) {
    const half = Math.max(16, width / 2) + 4;
    return { left: x - half, right: x + half, top: y - size * 0.85 - 2, bottom: y + size * 0.25 + 2 };
}

function overlaps(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function placeLabel(placed, candidates, width, size, allowOverlap = true) {
    let best = null, bestScore = Infinity;
    for (const [cx, cy] of candidates) {
        const box = labelBox(cx, cy, width, size);
        if (!allowOverlap && (box.left < 0 || box.right > 840 || box.top < 0 || box.bottom > 460)) continue;
        let area = 0;
        for (const other of placed) {
            if (overlaps(box, other)) {
                area += (Math.min(box.right, other.right) - Math.max(box.left, other.left))
                    * (Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top));
            }
        }
        if (!area) {
            placed.push(box);
            return { x: cx, y: cy };
        }
        if (area < bestScore) {
            bestScore = area;
            best = { x: cx, y: cy, box };
        }
    }
    if (!allowOverlap) return null;
    placed.push(best.box);
    return { x: best.x, y: best.y };
}

export function chartRoad(a, b, waypoints = []) {
    const path = roadGeometry(a, b, waypoints);
    const mid = path.pointAt(0.5);
    const next = path.pointAt(0.501);
    const span = Math.hypot(next.x - mid.x, next.y - mid.y) || 1;
    return { ...path, mx: mid.x, my: mid.y, nx: (mid.y - next.y) / span, ny: (next.x - mid.x) / span };
}

function drawParty(layer, placed, { x, y }) {
    const label = 'You are here';
    placed.push({ left: x - 11, right: x + 11, top: y - 18, bottom: y + 11 });
    const pos = placeLabel(placed, [[x, y - 24], [x, y + 26], [x + 56, y + 4], [x - 56, y + 4]], label.length * 6.5, 12);
    const group = makeZoomFixed(layer, x, y, { class: 'mh-party', role: 'img', 'aria-label': label });
    draw(group, 'circle', { cx: 0, cy: 0, r: 9.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2 });
    draw(group, 'path', { d: 'M0 -10 l-6 -8 h12 Z', fill: 'currentColor' });
    draw(group, 'text', { x: pos.x - x, y: pos.y - y, 'text-anchor': 'middle' }, label);
}

function drawTraffic(layer, placed, roads, traffic, curves) {
    const heading = document.createElement('p');
    heading.textContent = traffic.time ? 'Road traffic · ' + traffic.time : 'Road traffic unavailable · Check campaign time';
    roads.prepend(heading);
    let tail = heading;
    const lines = draw(layer, 'g', { class: 'mh-traveler-lines' });
    layer.insertBefore(lines, layer.querySelector('.mh-party, g[role=button]'));
    for (const traveler of traffic.travelers) {
        const road = curves.get(traveler.routeId);
        if (!road) continue;
        const { curve, a, b, route } = road;
        const { forward, progress, name, count, held } = traveler;
        const { x, y } = curve.pointAt(progress);
        const next = curve.pointAt(progress + (forward ? 0.001 : -0.001));
        const angle = Math.atan2(next.y - y, next.x - x) * 180 / Math.PI;
        const span = Math.hypot(next.x - x, next.y - y) || 1;
        const nx = (y - next.y) / span, ny = (next.x - x) / span;
        const label = count > 1 ? name + ' ×' + count : name;
        const detail = document.createElement('p');
        detail.textContent = label + ' · ' + route.name + ' → ' + (forward ? b : a).site.label
            + ' · ' + Math.round(100 * (forward ? progress : 1 - progress)) + '%' + (held ? ' · Stopped with party' : '');
        tail.after(detail);
        tail = detail;
        const group = makeZoomFixed(layer, x, y, { class: 'mh-traveler', role: 'img', 'aria-label': detail.textContent });
        const candidates = [];
        const text = draw(group, 'text', { 'text-anchor': 'middle' }, label);
        const width = Math.max(44, text.getComputedTextLength() + 18);
        for (const sign of [-1, 1]) {
            for (const d of [24, 42, 62, 84]) {
                const cx = x + sign * nx * (d + width / 2);
                candidates.push([Math.min(834 - width / 2, Math.max(6 + width / 2, cx)), y + sign * ny * d + 4]);
            }
        }
        const pos = placeLabel(placed, candidates, width, 12);
        draw(lines, 'line', { x1: x, y1: y, x2: pos.x, y2: pos.y - 4, stroke: 'currentColor', opacity: 0.7, 'vector-effect': 'non-scaling-stroke' });
        draw(group, 'circle', { cx: 0, cy: 0, r: 4, fill: 'currentColor', stroke: '#17282e', 'stroke-width': 1.5 });
        draw(group, 'path', { transform: `translate(${pos.x - x - width / 2 + 8} ${pos.y - y - 4}) rotate(${angle})`, d: 'M8 0 L-6 -5 L-3 0 L-6 5 Z',
            fill: 'currentColor', stroke: '#17282e', 'stroke-width': 1.5 });
        text.setAttribute('x', pos.x - x + 9);
        text.setAttribute('y', pos.y - y);
    }
    if (traffic.time && tail === heading) heading.textContent += ' · No travelers in view';
}

export function mountWorldChart(root, data, open, { activity = false } = {}) {
    const liveData = data;
    let replaySite, replayCaption;
    root.innerHTML = `<div class="mh-tools"><select aria-label="Territory"><option value="">All territories</option></select>
        <button aria-label="Zoom out">−</button><button aria-label="Zoom in">+</button><button>Recenter</button>
        <span class="mh-tools-toggles">
            <label><input type="checkbox" class="mh-measure"> Measure</label>
            <label><input type="checkbox" class="mh-road-labels"> Route labels</label>
            <label><input type="checkbox" class="mh-color-routes"> Color routes</label>
            ${data.traffic ? '<label><input type="checkbox" class="mh-traffic"> Road traffic (debug)</label>' : ''}
        </span>
        <output aria-live="polite"></output></div>
        <div class="mh-atlas"><svg tabindex="0" role="group" aria-label="World map. Pan with arrow keys. Zoom with plus and minus." viewBox="0 0 840 460">
        <g></g><text x="790" y="38">↑ N</text><path d="M24 426v12m0 -6h80m0 -6v12" stroke="#f9f2d9" stroke-width="2"/><text x="112" y="438" class="scale"></text></svg>
        <section><strong>Sites &amp; directions</strong><div class="places"></div><strong>Routes</strong><div class="roads"></div></section></div>`;
    const svg = root.querySelector('svg'), layer = svg.querySelector('g'), select = root.querySelector('select');
    const measure = root.querySelector('.mh-measure') || root.querySelector('input');
    const roadLabelsToggle = root.querySelector('.mh-road-labels');
    const colorRoutesToggle = root.querySelector('.mh-color-routes');
    const trafficToggle = root.querySelector('.mh-traffic');
    const COLOR_ROUTES_KEY = 'multihog.worldColorRoutes';
    try { if (colorRoutesToggle) colorRoutesToggle.checked = globalThis.localStorage?.getItem(COLOR_ROUTES_KEY) === 'true'; } catch { /* ignore */ }
    const output = root.querySelector('output');
    const places = root.querySelector('.places'), roads = root.querySelector('.roads');
    const scaleEl = svg.querySelector('.scale');
    const territories = new Map(data.sites.flatMap(row => (row.territories || []).map(item => [item.id, item.label])));
    for (const row of data.territories || []) territories.set(row.id, row.label);
    for (const [id, label] of territories) select.add(new Option(label, id));
    let zoom, x, y, scale, points, circles, start, drag, rafId = 0, lastZoom = null;
    let zoomFixedNodes = [], roadLabelNodes = [];
    let activityLayer, activityProject, activityCurves, activityMarkers = [];
    function renderActivity() {
        if (!activityLayer) return;
        activityLayer.replaceChildren();
        const offsets = new Map();
        for (const marker of activityMarkers) {
            const point = marker.point ? activityProject(marker.point) : activityCurves.get(marker.routeId)?.pointAt(marker.fraction);
            if (!point) continue;
            if (marker.cue) {
                const key = `${point.x}/${point.y}`;
                const index = offsets.get(key) || 0;
                offsets.set(key, index + 1);
                if (index >= 3) continue;
                const x = point.x + (14 + index * 19) / zoom;
                const y = point.y + 14 / zoom;
                const badge = draw(activityLayer, 'g', { class: 'mh-replay-cue', 'data-prominence': marker.prominence || 'normal' });
                if (marker.effect === 'pulse') draw(badge, 'circle', { class: 'mh-replay-cue-ring',
                    cx: point.x, cy: point.y, r: 12 / zoom, 'vector-effect': 'non-scaling-stroke' });
                draw(badge, 'circle', { class: 'mh-replay-cue-dot', cx: x, cy: y, r: 9 / zoom, 'vector-effect': 'non-scaling-stroke' });
                const glyph = { hammer: '⚒', 'raised-hand': '✋', 'crossed-swords': '⚔' }[marker.icon] || '◆';
                draw(badge, 'text', { x, y, 'font-size': 11 / zoom, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, glyph);
                draw(badge, 'title', {}, marker.label);
                continue;
            }
            const dot = draw(activityLayer, 'circle', { cx: point.x, cy: point.y, r: 6 / zoom, fill: '#fff3b0',
                stroke: '#784a20', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' });
            draw(dot, 'title', {}, marker.label);
        }
    }
    function cancelPanFrame() {
        if (rafId) {
            globalThis.cancelAnimationFrame?.(rafId);
            rafId = 0;
        }
    }
    function syncRoadLabelVisibility() {
        const show = Boolean(roadLabelsToggle?.checked);
        for (const el of roadLabelNodes) {
            el.style.display = show ? '' : 'none';
        }
    }
    function applyPan() {
        layer.setAttribute('transform', 'translate(' + x + ' ' + y + ') scale(' + zoom + ')');
    }
    function schedulePan() {
        if (typeof globalThis.requestAnimationFrame !== 'function') {
            applyPan();
            return;
        }
        if (rafId) return;
        rafId = globalThis.requestAnimationFrame(() => {
            rafId = 0;
            applyPan();
        });
    }
    function transform({ forceZoom = false } = {}) {
        applyPan();
        if (forceZoom || zoom !== lastZoom) {
            lastZoom = zoom;
            const inv = zoom >= 1 ? 1 / zoom : Math.min(1.25, 1 / zoom);
            for (const entry of zoomFixedNodes) {
                entry.el.setAttribute('transform', `translate(${entry.ax} ${entry.ay}) scale(${inv})`);
            }
            if (activityLayer) renderActivity();
            if (scaleEl) {
                scaleEl.textContent = points.size || circles.length ? formatDistance(80 / scale / zoom, { precision: 3 }) : '';
            }
        }
    }
    function magnify(step) {
        const next = Math.min(32, Math.max(0.35, zoom * step));
        x = 420 + (x - 420) * next / zoom;
        y = 230 + (y - 230) * next / zoom;
        zoom = next;
        transform();
    }
    function choose(site) {
        if (!measure.checked) return (replaySite || open)(site);
        if (!points.has(site.id)) return;
        if (!start) {
            start = site;
            output.textContent = 'From ' + site.label + ' · choose another marker';
        } else {
            const distance = Math.hypot(site.x - start.x, site.y - start.y);
            output.textContent = start.label + ' → ' + site.label + ' · ' + formatDistance(distance, { decimals: 2 }) + ' direct';
            start = null;
        }
    }
    function reset() {
        cancelPanFrame();
        zoom = 1;
        x = y = 0;
        render();
    }
    function render() {
        cancelPanFrame();
        start = null;
        let partyPoint, project;
        ({ points, scale, circles, partyPoint, project } = markerLayout(data.sites, select.value, data.territories, data.party, data.routes));
        layer.replaceChildren();
        roads.replaceChildren();
        places.replaceChildren();
        output.textContent = points.size ? '' : (circles.length ? 'Open country — no sites located yet' : 'No sites located yet');
        zoomFixedNodes = [];
        roadLabelNodes = [];
        transform({ forceZoom: true });
        const placed = [];
        for (const point of points.values()) {
            placed.push({ left: point.x - 8, right: point.x + 8, top: point.y - 8, bottom: point.y + 8 });
        }
        for (const { id, label, x, y, r, radius, estimated } of circles) {
            const hue = 155 + (Array.from(id).reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) % 127, 0) * 47 % 127);
            const color = `hsl(${hue} 57% 72%)`;
            const ring = draw(layer, 'circle', { cx: x, cy: y, r, stroke: color, fill: color,
                'fill-opacity': 0.1, 'stroke-opacity': 0.8, 'stroke-width': 1.5,
                'stroke-dasharray': estimated ? '6 4' : 'none', 'vector-effect': 'non-scaling-stroke' });
            draw(ring, 'title', {}, label + ' · ' + (estimated ? 'estimated ' : '') + 'radius ' + formatDistance(radius));
        }
        const pairs = new Map();
        const trafficCurves = new Map();
        if (activity) activityCurves = new Map();
        const roadLabels = [];
        const useColors = colorRoutesToggle?.checked === true;
        let routeColorIndex = 0;
        for (const route of data.routes) {
            const a = points.get(route.from), b = points.get(route.to);
            if (select.value && (!a || !b)) continue;
            // Golden-angle hue spacing keeps neighboring and parallel routes visually distinct.
            const routeColor = useColors
                ? `hsl(${Math.round((routeColorIndex * 137.508) % 360)} 72% 68%)`
                : '#c4a66a';
            routeColorIndex++;
            const note = document.createElement('p');
            const distance = Number.isFinite(route.distance) ? formatDistance(route.distance) : '';
            note.textContent = a && b ? [route.name, distance, a.site.label + ' → ' + b.site.label, route.learned].filter(Boolean).join(' · ') : route.learned;
            if (useColors) {
                note.style.borderLeft = `3px solid ${routeColor}`;
                note.style.paddingLeft = '8px';
            }
            if (note.textContent) roads.append(note);
            if (!a || !b) continue;
            const key = [route.from, route.to].sort().join('/');
            const count = pairs.get(key) || 0;
            pairs.set(key, count + 1);
            const curve = chartRoad(a, b, (route.waypoints || []).map(project));
            if (activity) activityCurves.set(route.id, curve);
            if (trafficToggle?.checked) trafficCurves.set(route.id, { curve, a, b, route });
            const d = 'M ' + curve.points.map(p => p.x + ' ' + p.y).join(' L ');
            const pathEl = draw(layer, 'path', { d, stroke: routeColor, fill: 'none', 'stroke-width': count === 0 ? 2 : 1.5,
                ...(count && !route.waypoints?.length ? { 'stroke-dasharray': '6 6' } : {}),
                'stroke-linecap': 'round', 'stroke-opacity': count === 0 ? 0.92 : 0.82,
                'vector-effect': 'non-scaling-stroke', class: 'mh-route-path' });
            draw(pathEl, 'title', {}, [route.name, distance, a.site.label + ' → ' + b.site.label].filter(Boolean).join(' · '));
            if (curve.length) {
                const { mx, my, nx, ny, length } = curve;
                roadLabels.push({ text: [route.name, distance].filter(Boolean).join(' · '), mx, my, nx, ny, length });
            }
        }
        if (partyPoint) drawParty(layer, placed, partyPoint);
        for (const site of data.sites) {
            const point = points.get(site.id);
            if (select.value && !point) continue;
            const button = document.createElement('button');
            button.textContent = site.label + ' · ' + site.state;
            button.onclick = () => choose(site);
            places.append(button);
            if (site.learned) {
                const note = document.createElement('p');
                note.textContent = site.learned;
                places.append(note);
            }
            if (!point) continue;
            const { x, y } = point;
            const group = makeZoomFixed(layer, x, y, { role: 'button', tabindex: 0, 'aria-label': button.textContent });
            group.onclick = button.onclick;
            group.onkeydown = event => {
                if (['Enter', ' '].includes(event.key)) { event.preventDefault(); choose(site); }
            };
            draw(group, 'circle', { cx: 0, cy: 0, r: 5.5, stroke: '#96ead7', 'stroke-width': 2, fill: site.state === 'visited' ? '#96ead7' : '#17282e' });
            const candidates = [];
            for (const dy of [-13, 21, -24, 32, -38, 46]) candidates.push([x, y + dy]);
            for (const dx of [18, -18, 32, -32]) candidates.push([x + dx, y - 6], [x + dx, y + 14]);
            const label = draw(group, 'text', { 'text-anchor': 'middle', class: 'mh-site-label' }, site.label);
            const size = Number.parseFloat(getComputedStyle(label).fontSize) || 12.5;
            const pos = placeLabel(placed, candidates, label.getComputedTextLength() || site.label.length * size * 0.58, size);
            label.setAttribute('x', pos.x - x);
            label.setAttribute('y', pos.y - y);
        }
        if (data.traffic && trafficToggle?.checked) drawTraffic(layer, placed, roads, data.traffic, trafficCurves);
        for (const { label, x, y, r } of circles) {
            const candidates = [
                [x, y - r - 8], [x, y - r - 24], [x, y - r + 16],
                [x, y + r + 16], [x, y + r + 32], [x, y + r - 8],
                [x, y - r - 40], [x, y + r + 48],
            ];
            const pos = placeLabel(placed, candidates, label.length * 7.8, 13.5);
            const tGroup = makeZoomFixed(layer, pos.x, pos.y);
            draw(tGroup, 'text', { x: 0, y: 0, class: 'territory', 'text-anchor': 'middle' }, label);
        }
        roadLabels.sort((a, b) => a.length - b.length);
        for (const { text, mx, my, nx, ny, length } of roadLabels) {
            const tx = ny, ty = -nx;
            const rGroup = makeZoomFixed(layer, mx, my);
            const label = draw(rGroup, 'text', { 'text-anchor': 'middle', class: 'road' }, text);
            const size = Number.parseFloat(getComputedStyle(label).fontSize) || 11;
            const width = label.getComputedTextLength() || text.length * size * 0.56;
            const half = Math.max(16, width / 2) + 4;
            const clampX = cx => Math.min(834 - half, Math.max(6 + half, cx));
            const clampY = cy => Math.min(454, Math.max(size + 4, cy));
            // Search symmetrically on both sides and along the road so every route keeps a visible label.
            const candidates = [];
            for (const frac of [0, -0.2, 0.2, -0.34, 0.34]) {
                const bx = mx + tx * (frac * length);
                const by = my + ty * (frac * length);
                for (const d of [12, 22, 34, 48, 64]) {
                    candidates.push([clampX(bx + nx * d), clampY(by + ny * d + 3)]);
                    candidates.push([clampX(bx - nx * d), clampY(by - ny * d + 3)]);
                }
            }
            const pos = placeLabel(placed, candidates, width, size, true);
            rGroup.setAttribute('data-ax', pos.x);
            rGroup.setAttribute('data-ay', pos.y);
            rGroup.setAttribute('transform', `translate(${pos.x} ${pos.y})`);
            label.setAttribute('x', 0);
            label.setAttribute('y', 0);
        }
        zoomFixedNodes = [...(layer.querySelectorAll?.('[data-ax]') || [])].map(el => ({
            el,
            ax: el.getAttribute('data-ax'),
            ay: el.getAttribute('data-ay'),
        }));
        roadLabelNodes = [...(layer.querySelectorAll?.('text.road') || [])];
        transform({ forceZoom: true });
        syncRoadLabelVisibility();
        if (activity) {
            activityProject = project;
            activityLayer = draw(layer, 'g', { class: 'mh-replay-markers', 'aria-hidden': 'true' });
            renderActivity();
        }
    }
    select.onchange = reset;
    if (trafficToggle) trafficToggle.onchange = render;
    measure.onchange = () => { start = null; output.textContent = ''; };
    if (roadLabelsToggle) roadLabelsToggle.onchange = syncRoadLabelVisibility;
    if (colorRoutesToggle) {
        colorRoutesToggle.onchange = () => {
            try { globalThis.localStorage?.setItem(COLOR_ROUTES_KEY, String(colorRoutesToggle.checked)); } catch { /* ignore */ }
            render();
        };
    }
    const [minus, plus, center] = root.querySelectorAll('button');
    minus.onclick = () => magnify(0.8);
    plus.onclick = () => magnify(1.25);
    center.onclick = reset;
    svg.onkeydown = event => {
        if (event.key === '+' || event.key === '=') magnify(1.25);
        else if (event.key === '-') magnify(0.8);
        else if (event.key.startsWith('Arrow')) {
            event.preventDefault();
            x += ({ ArrowLeft: 35, ArrowRight: -35 })[event.key] || 0;
            y += ({ ArrowUp: 35, ArrowDown: -35 })[event.key] || 0;
            applyPan();
        }
    };
    svg.onpointerdown = event => {
        if (event.target.closest('[role=button]')) return;
        const ctm = svg.getScreenCTM?.();
        const ratio = ctm?.a ? 1 / ctm.a : 1;
        drag = { startX: event.clientX, startY: event.clientY, x0: x, y0: y, ratio };
        svg.classList?.toggle?.('is-dragging', true);
        svg.setPointerCapture(event.pointerId);
    };
    svg.onpointermove = event => {
        if (!drag) return;
        x = drag.x0 + (event.clientX - drag.startX) * drag.ratio;
        y = drag.y0 + (event.clientY - drag.startY) * drag.ratio;
        schedulePan();
    };
    svg.onlostpointercapture = () => {
        drag = null;
        svg.classList?.toggle?.('is-dragging', false);
        cancelPanFrame();
        applyPan();
    };
    svg.addEventListener?.('wheel', event => {
        event.preventDefault();
        const ctm = svg.getScreenCTM?.();
        const step = event.deltaY < 0 ? 1.18 : 1 / 1.18;
        const next = Math.min(32, Math.max(0.35, zoom * step));
        if (ctm && ctm.a) {
            const px = (event.clientX - ctm.e) / ctm.a;
            const py = (event.clientY - ctm.f) / ctm.d;
            x = px + (x - px) * next / zoom;
            y = py + (y - py) * next / zoom;
        } else {
            x = 420 + (x - 420) * next / zoom;
            y = 230 + (y - 230) * next / zoom;
        }
        zoom = next;
        transform();
    }, { passive: false });
    reset();
    function setReplayCaption(caption) {
        replayCaption?.remove();
        replayCaption = caption;
        if (caption) root.insertBefore(caption, root.querySelector('.mh-atlas'));
    }
    return {
        data: liveData,
        setReplay(geography, onSite, caption) {
            setReplayCaption(caption);
            data = geography || liveData;
            replaySite = onSite;
            activity = Boolean(geography);
            activityMarkers = [];
            activityLayer = null;
            if (trafficToggle) trafficToggle.disabled = activity;
            render();
        },
        setReplayCaption,
        setActivity(markers) { activityMarkers = markers; renderActivity(); },
        dispose() { cancelPanFrame(); root.replaceChildren(); },
    };
}
