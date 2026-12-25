import { formatDistance } from './distance-units.js';

const svgNS = 'http://www.w3.org/2000/svg';

function draw(parent, tag, attrs, content) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (content) node.textContent = content;
    parent.append(node);
    return node;
}

export function markerLayout(sites, territory, territories = []) {
    const marked = sites.filter(site => Number.isFinite(site.x) && (!territory || site.territories.some(row => row.id === territory)));
    const visible = territories.filter(row => !territory || row.id === territory || row.ancestors?.includes(territory));
    const xs = marked.map(site => site.x), ys = marked.map(site => site.y);
    for (const { x, y, radius } of visible) {
        xs.push(x - radius, x + radius);
        ys.push(y - radius, y + radius);
    }
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.max(...ys), bottom = Math.min(...ys);
    // ~15% breathing margin around all T1 circles and outer labels inside the 840x460 viewBox.
    const scale = xs.length ? Math.min(580 / (right - left || 1), 305 / (top - bottom || 1)) : 1;
    const project = point => ({ x: 420 + (point.x - (left + right) / 2) * scale, y: 230 - (point.y - (top + bottom) / 2) * scale });
    return { scale, points: new Map(marked.map(site => [site.id, { site, ...project(site) }])),
        circles: visible.map(row => ({ ...row, ...project(row), r: row.radius * scale })) };
}

function labelBox(x, y, text, size, charWidth) {
    const half = Math.max(16, text.length * charWidth / 2) + 4;
    return { left: x - half, right: x + half, top: y - size * 0.85 - 2, bottom: y + size * 0.25 + 2 };
}

function overlaps(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function placeLabel(placed, candidates, text, size, charWidth) {
    let best = null, bestScore = Infinity;
    for (const [cx, cy] of candidates) {
        const box = labelBox(cx, cy, text, size, charWidth);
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
    placed.push(best.box);
    return { x: best.x, y: best.y };
}

export function mountWorldChart(root, data, open) {
    root.innerHTML = `<div class="mh-tools"><select aria-label="Territory"><option value="">All territories</option></select>
        <button aria-label="Zoom out">−</button><button aria-label="Zoom in">+</button><button>Recenter</button>
        <span class="mh-tools-toggles">
            <label><input type="checkbox" class="mh-measure"> Measure</label>
            <label><input type="checkbox" class="mh-road-labels"> Route labels</label>
            <label><input type="checkbox" class="mh-color-routes"> Color routes</label>
        </span>
        <output aria-live="polite"></output></div>
        <div class="mh-atlas"><svg tabindex="0" role="group" aria-label="World map. Pan with arrow keys. Zoom with plus and minus." viewBox="0 0 840 460">
        <g></g><text x="790" y="38">↑ N</text><path d="M24 426v12m0 -6h80m0 -6v12" stroke="#f9f2d9" stroke-width="2"/><text x="112" y="438" class="scale"></text></svg>
        <section><strong>Sites &amp; directions</strong><div class="places"></div><strong>Routes</strong><div class="roads"></div></section></div>`;
    const svg = root.querySelector('svg'), layer = svg.querySelector('g'), select = root.querySelector('select');
    const measure = root.querySelector('.mh-measure') || root.querySelector('input');
    const roadLabelsToggle = root.querySelector('.mh-road-labels');
    const colorRoutesToggle = root.querySelector('.mh-color-routes');
    const COLOR_ROUTES_KEY = 'multihog.worldColorRoutes';
    try { if (colorRoutesToggle) colorRoutesToggle.checked = globalThis.localStorage?.getItem(COLOR_ROUTES_KEY) === 'true'; } catch { /* ignore */ }
    const output = root.querySelector('output');
    const places = root.querySelector('.places'), roads = root.querySelector('.roads');
    const territories = new Map(data.sites.flatMap(row => (row.territories || []).map(item => [item.id, item.label])));
    for (const row of data.territories || []) territories.set(row.id, row.label);
    for (const [id, label] of territories) select.add(new Option(label, id));
    let zoom, x, y, scale, points, circles, start, drag;
    function syncRoadLabelVisibility() {
        const show = Boolean(roadLabelsToggle?.checked);
        for (const el of layer.querySelectorAll('text.road')) {
            el.style.display = show ? '' : 'none';
        }
    }
    function transform() {
        layer.setAttribute('transform', 'translate(' + x + ' ' + y + ') scale(' + zoom + ')');
        svg.querySelector('.scale').textContent = points.size || circles.length ? formatDistance(80 / scale / zoom, { precision: 3 }) : '';
        syncRoadLabelVisibility();
    }
    function magnify(step) {
        const next = Math.min(32, Math.max(0.35, zoom * step));
        x = 420 + (x - 420) * next / zoom;
        y = 230 + (y - 230) * next / zoom;
        zoom = next;
        transform();
    }
    function choose(site) {
        if (!measure.checked) return open(site);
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
        zoom = 1;
        start = null;
        x = y = 0;
        ({ points, scale, circles } = markerLayout(data.sites, select.value, data.territories));
        layer.replaceChildren();
        roads.replaceChildren();
        places.replaceChildren();
        output.textContent = points.size ? '' : 'No sites located yet';
        transform();
        const placed = [];
        for (const point of points.values()) {
            placed.push({ left: point.x - 11, right: point.x + 11, top: point.y - 11, bottom: point.y + 11 });
        }
        for (const { id, label, x, y, r, radius, estimated } of circles) {
            const hue = 155 + (Array.from(id).reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) % 127, 0) * 47 % 127);
            const color = `hsl(${hue} 57% 72%)`;
            const ring = draw(layer, 'circle', { cx: x, cy: y, r, stroke: color, fill: color,
                'fill-opacity': 0.1, 'stroke-opacity': 0.8, 'stroke-width': 1.5, 'stroke-dasharray': estimated ? '6 4' : 'none' });
            draw(ring, 'title', {}, label + ' · ' + (estimated ? 'estimated ' : '') + 'radius ' + formatDistance(radius));
        }
        const pairs = new Map();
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
            note.textContent = a && b ? [route.name, formatDistance(route.distance), a.site.label + ' → ' + b.site.label, route.learned].filter(Boolean).join(' · ') : route.learned;
            if (useColors) {
                note.style.borderLeft = `3px solid ${routeColor}`;
                note.style.paddingLeft = '8px';
            }
            if (note.textContent) roads.append(note);
            if (!a || !b) continue;
            const key = [route.from, route.to].sort().join('/');
            const count = pairs.get(key) || 0;
            pairs.set(key, count + 1);
            const length = Math.hypot(a.x - b.x, a.y - b.y) || 1;
            const nx = (a.y - b.y) / length, ny = (b.x - a.x) / length;
            const tx = (b.x - a.x) / length, ty = (b.y - a.y) / length;
            // Deterministic per-route hash so curves stay identical across pans, zooms, and refreshes.
            const seedStr = String(route.id || route.name || key) + ':' + count;
            let h = 2166136261;
            for (let i = 0; i < seedStr.length; i++) h = Math.imul(h ^ seedStr.charCodeAt(i), 16777619);
            const rand1 = ((h >>> 0) % 1000) / 1000;
            const rand2 = (((h >>> 10) ^ h) >>> 0) % 1000 / 1000;
            const side = route.from < route.to ? 1 : -1;
            const spanScale = Math.min(1, length / 140);
            const baseBow = (rand1 - 0.5) * 2 * (14 + 18 * spanScale);
            const fanOffset = count === 0 ? baseBow : Math.ceil(count / 2) * (count % 2 ? 48 : -48) * side * Math.max(0.55, spanScale);
            const skew = (rand2 - 0.5) * 0.22 * length;
            const c1x = a.x + (b.x - a.x) * 0.30 + tx * skew * 0.5 + nx * fanOffset * (0.85 + rand1 * 0.45);
            const c1y = a.y + (b.y - a.y) * 0.30 + ty * skew * 0.5 + ny * fanOffset * (0.85 + rand1 * 0.45);
            const c2x = a.x + (b.x - a.x) * 0.70 - tx * skew * 0.5 + nx * fanOffset * (0.85 + rand2 * 0.45);
            const c2y = a.y + (b.y - a.y) * 0.70 - ty * skew * 0.5 + ny * fanOffset * (0.85 + rand2 * 0.45);
            const d = `M ${a.x} ${a.y} C ${c1x} ${c1y} ${c2x} ${c2y} ${b.x} ${b.y}`;
            const pathEl = draw(layer, 'path', { d, stroke: routeColor, fill: 'none', 'stroke-width': count === 0 ? 2.2 : 1.7,
                'stroke-linecap': 'round', 'stroke-opacity': count === 0 ? 0.95 : 0.85, class: 'mh-route-path' });
            draw(pathEl, 'title', {}, [route.name, formatDistance(route.distance), a.site.label + ' → ' + b.site.label].filter(Boolean).join(' · '));
            // Exact cubic Bézier midpoint at t = 0.5 for label placement.
            const mx = 0.125 * a.x + 0.375 * c1x + 0.375 * c2x + 0.125 * b.x;
            const my = 0.125 * a.y + 0.375 * c1y + 0.375 * c2y + 0.125 * b.y;
            roadLabels.push({ text: route.name + ' · ' + formatDistance(route.distance), mx, my, nx, ny, a, b, length });
        }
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
            const group = draw(layer, 'g', { role: 'button', tabindex: 0, 'aria-label': button.textContent });
            group.onclick = button.onclick;
            group.onkeydown = event => {
                if (['Enter', ' '].includes(event.key)) { event.preventDefault(); choose(site); }
            };
            const { x, y } = point;
            draw(group, 'circle', { cx: x, cy: y, r: 8, stroke: '#96ead7', 'stroke-width': 3, fill: site.state === 'visited' ? '#96ead7' : '#17282e' });
            const candidates = [];
            for (const dy of [-20, 30, -34, 44, -52, 62]) candidates.push([x, y + dy]);
            for (const dx of [26, -26, 44, -44]) candidates.push([x + dx, y - 10], [x + dx, y + 18]);
            const pos = placeLabel(placed, candidates, site.label, 14, 8.2);
            draw(group, 'text', { x: pos.x, y: pos.y, 'text-anchor': 'middle', class: 'mh-site-label' }, site.label);
        }
        for (const { text, mx, my, nx, ny, a, b, length } of roadLabels) {
            const tx = (b.x - a.x) / length, ty = (b.y - a.y) / length;
            // Nudge away from the midpoint along the normal vector instead of stamping dead-center.
            const candidates = [[mx + nx * 14, my + ny * 14], [mx - nx * 14, my - ny * 14]];
            for (const d of [26, -26, 42, -42, 60, -60]) candidates.push([mx + nx * d, my + ny * d + 4]);
            for (const frac of [-0.22, 0.22]) {
                const shift = frac * length;
                candidates.push([mx + tx * shift + nx * 14, my + ty * shift + ny * 14]);
            }
            const pos = placeLabel(placed, candidates, text, 10, 5.6);
            draw(layer, 'text', { x: pos.x, y: pos.y, 'text-anchor': 'middle', class: 'road' }, text);
        }
        syncRoadLabelVisibility();
        for (const { label, x, y, r } of circles) {
            const candidates = [
                [x, y - r - 9], [x, y - r - 29], [x, y - r + 20],
                [x, y + r + 19], [x, y + r + 39], [x, y + r - 10],
                [x, y - r - 49], [x, y + r + 59],
            ];
            const pos = placeLabel(placed, candidates, label, 16, 9.6);
            draw(layer, 'text', { x: pos.x, y: pos.y, class: 'territory', 'text-anchor': 'middle' }, label);
        }
    }
    select.onchange = reset;
    measure.onchange = () => { start = null; output.textContent = ''; };
    if (roadLabelsToggle) roadLabelsToggle.onchange = syncRoadLabelVisibility;
    if (colorRoutesToggle) {
        colorRoutesToggle.onchange = () => {
            try { globalThis.localStorage?.setItem(COLOR_ROUTES_KEY, String(colorRoutesToggle.checked)); } catch { /* ignore */ }
            reset();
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
            transform();
        }
    };
    svg.onpointerdown = event => {
        if (event.target.closest('[role=button]')) return;
        drag = [event.clientX, event.clientY, x, y];
        svg.setPointerCapture(event.pointerId);
    };
    svg.onpointermove = event => {
        if (!drag) return;
        const ratio = 1 / svg.getScreenCTM().a;
        x = drag[2] + (event.clientX - drag[0]) * ratio;
        y = drag[3] + (event.clientY - drag[1]) * ratio;
        transform();
    };
    svg.onlostpointercapture = () => { drag = null; };
    reset();
}
