import { defaultDistanceUnit, distanceUnitChoices } from './distance-units.js';

export function createGeographyDraft({ locations, territories = [], sites = [], routes = [] }) {
    return {
        locations: locations.map(({ id, label, parentId, tier, provisional }) => ({ id, label, parentId, tier, provisional: Boolean(provisional) })),
        territories: territories.map(({ id, radius, state }) => ({ id, radius, unit: 'km', ...(state && { state }) })),
        sites: sites.map(({ id, state, learned }) => ({ id, state, learned })),
        routes: structuredClone(routes),
        transfers: [],
    };
}

export function parseGeographyDraft(answer, chart) {
    const text = answer?.trim();
    const draft = JSON.parse(text?.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? text);
    if (!draft || !['locations', 'territories', 'sites', 'routes'].every(key => Array.isArray(draft[key]))
        || (draft.conflicts !== undefined && !Array.isArray(draft.conflicts))) {
        throw new Error('AI did not return a complete geography draft.');
    }
    // The author confirms this draft through the same preview and commit flow as manual edits.
    const territories = new Map((chart.territories || []).map(row => [row.id, row]));
    const sites = new Set((chart.sites || []).map(row => row.id));
    for (const row of draft.territories) {
        const current = territories.get(row?.id);
        if (current && (row.placement || row.radius !== current.radius || (row.unit && row.unit !== 'km'))) row.correct = true;
    }
    for (const row of draft.sites) {
        if (row?.placement && sites.has(row.id)) row.correct = true;
    }
    return draft;
}

/** Draft only. All calculations, validation and ID allocation happen on the server. */
export function mountReview(root, draft, catalog, change) {
    const locations = draft.locations ||= [];
    const territories = draft.territories ||= [];
    const established = new Map(catalog.filter(row => row.position).map(row => [row.id, { ...row.position, tier: row.tier }]));
    const sites = draft.sites ||= [];
    const routes = draft.routes ||= [];
    const names = new Map(catalog.map(row => [row.id, row.label]));
    let created = 0;
    const ids = locations.map(row => row.id || '$record:' + created++);
    const labels = locations.map((row, i) => names.get(ids[i]) || row.label || ids[i]);
    const options = ids.map((id, i) => [id, labels[i] + ' · ' + id]);
    const anchors = options.filter((option, i) => locations[i].tier === 'T2');
    const positions = options.filter((option, i) => ['T1', 'T2'].includes(locations[i].tier));
    const originId = [...established].find(([, point]) => point.x === 0 && point.y === 0)?.[0]
        || [...sites, ...territories].find(item => !item.placement && !established.has(item.id))?.id || established.keys().next().value;
    const tiers = [['T1', 'T1 Territory'], ['T2', 'T2 Site'], ['T3', 'T3 Locality']];
    root.replaceChildren();
    const hint = document.createElement('p');
    hint.className = 'mh-world-hint';
    hint.textContent = 'T1 circles may overlap. Keep each T2 inside all its territories. Anchor to a site or territory center. Leave both bearing and distance blank to use the exact anchor position.';
    root.append(hint);
    function refresh() {
        mountReview(root, draft, catalog, change);
        change(draft);
    }
    function group(title, parent = root, tierTag = null, subtitle = '', tierClass = '') {
        const card = document.createElement('div');
        card.className = 'mh-world-card' + (tierClass ? ' ' + tierClass : '');
        const head = document.createElement('header');
        head.className = 'mh-world-card-head';
        if (tierTag) {
            const tag = document.createElement('span');
            tag.className = `mh-world-tier-tag mh-tier-${tierTag === '?' ? 'unknown' : tierTag.toLowerCase()}`;
            tag.textContent = tierTag;
            head.append(tag);
        }
        const name = document.createElement('strong');
        name.textContent = title;
        head.append(name);
        if (subtitle) {
            const code = document.createElement('code');
            code.textContent = subtitle;
            head.append(code);
        }
        const fields = document.createElement('div');
        fields.className = 'mh-world-fields';
        card.append(head, fields);
        parent.append(card);
        return fields;
    }
    const widen = (input, cls = 'is-wide') => { input.parentElement.classList.add(cls); return input; };
    function subhead(parent, title) {
        const node = document.createElement('div');
        node.className = 'mh-world-subhead';
        node.textContent = title;
        parent.append(node);
    }
    function field(parent, title, obj, key, choices, update) {
        const label = document.createElement('label');
        const input = document.createElement(Array.isArray(choices) ? 'select' : 'input');
        label.append(title, input);
        parent.append(label);
        if (Array.isArray(choices)) {
            for (const [value, name] of choices) input.add(new Option(name, value));
            const current = obj[key] ?? '';
            if (current && !choices.some(([value]) => value === current)) {
                input.add(new Option(`Invalid (${current}) — choose one`, current));
                input.classList.add('mh-field-invalid');
                input.setAttribute('aria-invalid', 'true');
            } else if (key === 'relativeTo' && !current) {
                input.classList.add('mh-field-invalid');
                input.setAttribute('aria-invalid', 'true');
            }
        } else input.type = choices || 'text';
        if (input.type === 'checkbox') {
            input.checked = !!obj[key];
            label.classList.add('mh-world-check');
        } else input.value = obj[key] ?? '';
        input.oninput = () => {
            const value = input.value.trim();
            if (input.tagName === 'SELECT') {
                const invalid = (key === 'relativeTo' && !value)
                    || (value && Array.isArray(choices) && !choices.some(([choice]) => choice === value));
                input.classList.toggle('mh-field-invalid', Boolean(invalid));
                if (invalid) input.setAttribute('aria-invalid', 'true');
                else input.removeAttribute('aria-invalid');
            }
            obj[key] = input.type === 'checkbox' ? input.checked : (key === 'bearing' || key === 'distance' || key === 'radius') && value && Number.isFinite(+value)
                ? Number(value) : value || null;
            if (update) update(obj[key]);
            else change(draft);
        };
        return input;
    }
    function action(parent, label, callback) {
        const button = document.createElement('button');
        button.textContent = label;
        button.onclick = () => { callback(); refresh(); };
        parent.append(button);
    }
    function length(parent, obj) {
        field(parent, 'Distance', obj, 'distance', 'number', value => {
            if (value === null) delete obj.distance;
            change(draft);
        }).step = 'any';
        obj.unit ||= obj.distance === undefined ? defaultDistanceUnit() : 'km';
        field(parent, 'Units', obj, 'unit', distanceUnitChoices().map(unit => [unit, unit]));
    }
    const indexById = new Map(ids.map((id, i) => [id, i]));
    const childrenByIndex = new Map();
    const roots = [];
    locations.forEach((row, index) => {
        const parentIndex = row.parentId && row.parentId !== ids[index] ? indexById.get(row.parentId) : undefined;
        if (parentIndex !== undefined) {
            if (!childrenByIndex.has(parentIndex)) childrenByIndex.set(parentIndex, []);
            childrenByIndex.get(parentIndex).push(index);
        } else {
            roots.push(index);
        }
    });
    const rendered = new Set();
    function renderLocation(index, container, isRoot) {
        if (rendered.has(index)) return;
        rendered.add(index);
        const row = locations[index];
        const id = ids[index];
        const tierCode = row.tier === 'T1' || row.tier === 'T2' || row.tier === 'T3' ? row.tier : '?';
        const wrapper = document.createElement('div');
        wrapper.className = `mh-world-node mh-tier-${tierCode === '?' ? 'unknown' : tierCode.toLowerCase()}${isRoot ? ' is-root' : ''}`;
        container.append(wrapper);
        const node = group(labels[index], wrapper, tierCode, id, `mh-tier-${tierCode === '?' ? 'unknown' : tierCode.toLowerCase()}`);
        if (!row.id) widen(field(node, 'Name', row, 'label'), 'is-span2').onchange = refresh;
        field(node, 'Tier', row, 'tier', [['', 'Choose tier'], ...tiers], value => {
            const circleIndex = territories.findIndex(item => item.id === id);
            if (circleIndex >= 0 && value !== 'T1') territories.splice(circleIndex, 1);
            const siteIndex = sites.findIndex(item => item.id === id);
            if (siteIndex >= 0 && value !== 'T2') sites.splice(siteIndex, 1);
            refresh();
        });
        widen(field(node, 'Parent', row, 'parentId', [['', 'None'], ...options.filter(([key]) => key !== id)], refresh), 'is-span2');
        const provisionalInput = field(node, 'Provisional', row, 'provisional', 'checkbox');
        provisionalInput.parentElement.title = 'Placeholder name for a place that has not been formally named in lore yet. Must be distinct from sibling names; uncheck it when the real name is revealed.';
        if (row.tier === 'T3') {
            const transfers = draft.transfers ||= [];
            field(node, 'Allow site transfer', { checked: transfers.includes(id) }, 'checked', 'checkbox', yes => {
                draft.transfers = yes ? [...transfers, id] : transfers.filter(key => key !== id);
                change(draft);
            });
        }
        if (row.tier === 'T1' || row.tier === 'T2') {
            const territory = row.tier === 'T1';
            const list = territory ? territories : sites;
            const old = established.get(id)?.tier === row.tier && established.get(id);
            const choices = positions.filter(([key]) => key !== id);
            let item = list.find(entry => entry.id === id);
            if (!item) {
                item = { id, ...(territory ? { radius: old?.radius ?? 10, unit: 'km' } : { state: 'hidden' }) };
                const anchor = row.parentId || (originId !== id && originId) || [...sites, ...territories].find(entry => !entry.placement)?.id;
                if (!old && anchor && anchor !== id) item.placement = { relativeTo: anchor };
                list.push(item);
            }
            subhead(node, territory ? 'Territory circle' : 'Map position');
            if (territory) {
                item.unit ||= 'km';
                let confirmation;
                const correct = () => {
                    item.correct = true;
                    if (confirmation) confirmation.checked = true;
                    change(draft);
                };
                field(node, 'Radius', item, 'radius', 'number', correct).step = 'any';
                field(node, 'Units', item, 'unit', distanceUnitChoices().map(unit => [unit, unit]), correct);
                field(node, 'Discovery', item, 'state', [['', 'auto (from sites)'], ...['hidden', 'known', 'located', 'visited'].map(state => [state, state])], value => {
                    if (value) item.state = value;
                    else delete item.state;
                    change(draft);
                });
                if (old?.estimated) confirmation = field(node, 'Confirm estimated circle', item, 'correct', 'checkbox');
            } else {
                item.state ||= 'hidden';
                field(node, 'Discovery', item, 'state', ['hidden', 'known', 'located', 'visited'].map(state => [state, state]));
                widen(field(node, 'Learned directions', item, 'learned', 'text', value => { item.learned = value || ''; change(draft); }), 'is-span2');
            }
            if (item.placement) {
                widen(field(node, 'Anchor', item.placement, 'relativeTo', [['', 'Choose anchor'], ...choices]), 'is-span2');
                field(node, 'Bearing', item.placement, 'bearing', 'text', value => {
                    if (value === null) delete item.placement.bearing;
                    change(draft);
                });
                length(node, item.placement);
                action(node, 'Clear placement', () => { delete item.placement; });
            } else {
                const badge = document.createElement('span');
                badge.className = 'mh-world-badge';
                badge.textContent = old ? `E ${old.x.toFixed(2)} · N ${old.y.toFixed(2)} km` : 'Origin (0, 0)';
                node.append(badge);
                if (choices.length) action(node, 'Set anchor', () => {
                    item.placement = { relativeTo: row.parentId || choices[0][0] };
                    item.correct = true;
                });
            }
        }
        const children = (childrenByIndex.get(index) || []).filter(childIndex => !rendered.has(childIndex));
        if (children.length) {
            const branch = document.createElement('div');
            branch.className = 'mh-world-children';
            wrapper.append(branch);
            for (const childIndex of children) renderLocation(childIndex, branch, false);
        }
    }
    for (const rootIndex of roots) renderLocation(rootIndex, root, true);
    for (let i = 0; i < locations.length; i++) if (!rendered.has(i)) renderLocation(i, root, true);
    action(root, 'Add location', () => locations.push({ label: '', tier: 'T1' }));
    routes.forEach((route, index) => {
        const node = group(route.name || 'New route');
        field(node, 'Name', route, 'name');
        for (const key of ['from', 'to']) field(node, key, route, key, [['', 'Choose site'], ...anchors]);
        length(node, route);
        for (const [i, bend] of (route.bends || []).entries()) {
            subhead(node, 'Bend ' + (i + 1) + (i ? ' from previous bend' : ' from start'));
            field(node, 'Bearing', bend, 'bearing');
            length(node, bend);
            action(node, 'Remove bend', () => route.bends.splice(i, 1));
        }
        if ((route.bends?.length || 0) < 16) action(node, 'Add bend', () => (route.bends ||= []).push({}));
        field(node, 'Known', route, 'known', 'checkbox');
        widen(field(node, 'Learned details', route, 'learned', 'text', value => { route.learned = value || ''; change(draft); }));
        action(node, route.remove ? 'Restore' : 'Remove route', () => {
            if (route.id) route.remove = !route.remove;
            else routes.splice(index, 1);
        });
    });
    action(root, 'Add route', () => routes.push({ known: false }));
    if (draft.conflicts?.length) action(root, 'Mark conflicts resolved', () => { draft.conflicts = []; });
}
