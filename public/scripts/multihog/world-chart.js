import { formatDistance } from './distance-units.js';

const svgNS = 'http://www.w3.org/2000/svg';

function draw(parent, tag, attrs, content) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (content) node.textContent = content;
    parent.append(node);
    return node;
}

export function markerLayout(sites, territory) {
    const marked = sites.filter(site => Number.isFinite(site.x) && (!territory || site.territories.some(row => row.id === territory)));
    const xs = marked.map(site => site.x), ys = marked.map(site => site.y);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.max(...ys), bottom = Math.min(...ys);
    const scale = Math.min(650 / (right - left || 1), 350 / (top - bottom || 1));
    return { scale, points: new Map(marked.map(site => [site.id, { site,
        x: 420 + (site.x - (left + right) / 2) * scale, y: 230 - (site.y - (top + bottom) / 2) * scale }])) };
}

export function mountWorldChart(root, data, open) {
    root.innerHTML = `<div class="mh-tools"><select aria-label="Territory"><option value="">All territories</option></select>
        <button aria-label="Zoom out">−</button><button aria-label="Zoom in">+</button><button>Recenter</button>
        <label><input type="checkbox"> Measure</label><output aria-live="polite"></output></div>
        <div class="mh-atlas"><svg tabindex="0" role="group" aria-label="World map. Pan with arrow keys. Zoom with plus and minus." viewBox="0 0 840 460">
        <g></g><text x="790" y="38">↑ N</text><path d="M24 426v12m0 -6h80m0 -6v12" stroke="#f9f2d9" stroke-width="2"/><text x="112" y="438" class="scale"></text></svg>
        <section><strong>Sites &amp; directions</strong><div class="places"></div><strong>Routes</strong><div class="roads"></div></section></div>`;
    const svg = root.querySelector('svg'), layer = svg.querySelector('g'), select = root.querySelector('select');
    const measure = root.querySelector('input'), output = root.querySelector('output');
    const places = root.querySelector('.places'), roads = root.querySelector('.roads');
    const territories = new Map(data.sites.flatMap(row => (row.territories || []).map(item => [item.id, item.label])));
    for (const [id, label] of territories) select.add(new Option(label, id));
    let zoom, x, y, scale, points, start, drag;
    function transform() {
        layer.setAttribute('transform', 'translate(' + x + ' ' + y + ') scale(' + zoom + ')');
        svg.querySelector('.scale').textContent = points.size ? formatDistance(80 / scale / zoom, { precision: 3 }) : '';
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
        ({ points, scale } = markerLayout(data.sites, select.value));
        layer.replaceChildren();
        roads.replaceChildren();
        places.replaceChildren();
        output.textContent = points.size ? '' : 'No sites located yet';
        transform();
        const pairs = new Map();
        for (const route of data.routes) {
            const a = points.get(route.from), b = points.get(route.to);
            if (select.value && (!a || !b)) continue;
            const note = document.createElement('p');
            note.textContent = a && b ? [route.name, formatDistance(route.distance), a.site.label + ' → ' + b.site.label, route.learned].filter(Boolean).join(' · ') : route.learned;
            if (note.textContent) roads.append(note);
            if (!a || !b) continue;
            const key = [route.from, route.to].sort().join('/');
            const count = pairs.get(key) || 0;
            pairs.set(key, count + 1);
            const offset = Math.ceil(count / 2) * (count % 2 ? 35 : -35) * (route.from < route.to ? 1 : -1);
            const length = Math.hypot(a.x - b.x, a.y - b.y) || 1;
            const mx = (a.x + b.x) / 2 + offset * (a.y - b.y) / length;
            const my = (a.y + b.y) / 2 + offset * (b.x - a.x) / length;
            draw(layer, 'polyline', { points: [[a.x, a.y], [mx, my], [b.x, b.y]].join(' '), stroke: '#c4a66a', fill: 'none', 'stroke-width': 2 });
            draw(layer, 'text', { x: mx, y: my - 6, 'text-anchor': 'middle', class: 'road' }, route.name + ' · ' + formatDistance(route.distance));
        }
        const used = [];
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
            let baseline = y - 16;
            while (used.some(label => Math.abs(label.x - x) < 128 && Math.abs(label.y - baseline) < 20)) baseline -= 21;
            used.push({ x, y: baseline });
            draw(group, 'text', { x, y: baseline, 'text-anchor': 'middle' }, site.label);
        }
    }
    select.onchange = reset;
    measure.onchange = () => { start = null; output.textContent = ''; };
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
