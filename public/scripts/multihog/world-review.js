import { defaultDistanceUnit, distanceUnitChoices } from './distance-units.js';

/** Draft only. All calculations, validation and ID allocation happen on the server. */
export function mountReview(root, draft, catalog, change) {
    const locations = draft.locations ||= [];
    const sites = draft.sites ||= [];
    const routes = draft.routes ||= [];
    const names = new Map(catalog.map(row => [row.id, row.label]));
    let created = 0;
    const ids = locations.map(row => row.id || '$record:' + created++);
    const labels = locations.map((row, i) => names.get(ids[i]) || row.label || ids[i]);
    const options = ids.map((id, i) => [id, labels[i] + ' · ' + id]);
    const anchors = options.filter((option, i) => locations[i].tier === 'T2');
    const originId = sites.find(item => !item.placement)?.id ?? null;
    const tiers = [['T1', 'T1 Territory'], ['T2', 'T2 Site'], ['T3', 'T3 Locality']];
    root.replaceChildren();
    const hint = document.createElement('p');
    hint.className = 'mh-world-hint';
    hint.textContent = 'Only T2 Sites have map positions. The first one without a placement is the origin; every other site is placed from an earlier site by Bearing + Distance.';
    root.append(hint);
    function refresh() {
        change(draft);
        mountReview(root, draft, catalog, change);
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
            obj[key] = input.type === 'checkbox' ? input.checked : (key === 'bearing' || key === 'distance') && value && Number.isFinite(+value)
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
        field(parent, 'Distance', obj, 'distance', 'number').step = 'any';
        obj.unit ||= defaultDistanceUnit();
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
            const siteIndex = sites.findIndex(item => item.id === id);
            if (siteIndex >= 0 && value !== 'T2') sites.splice(siteIndex, 1);
            if (siteIndex < 0 && value === 'T2') sites.push({
                id,
                state: 'hidden',
                ...(originId ? { placement: { relativeTo: originId, bearing: 'N', unit: defaultDistanceUnit() }, correct: true } : {}),
            });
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
        if (row.tier === 'T2') {
            const site = sites.find(item => item.id === id);
            if (!site) {
                if (!originId) action(node, 'Set as origin (0, 0)', () => sites.push({ id, state: 'hidden' }));
                else action(node, 'Anchor to site', () => sites.push({
                    id,
                    state: 'hidden',
                    placement: { relativeTo: originId, bearing: 'N', unit: defaultDistanceUnit() },
                    correct: true,
                }));
            } else {
                subhead(node, 'Map position');
                site.state ||= 'hidden';
                field(node, 'Discovery', site, 'state', ['hidden', 'known', 'located', 'visited'].map(state => [state, state]));
                widen(field(node, 'Learned directions', site, 'learned', 'text', value => { site.learned = value || ''; change(draft); }), 'is-span2');
                const siteIndex = sites.indexOf(site);
                const anchorChoices = anchors
                    .filter(([key]) => key !== id && sites.some((item, idx) => item.id === key && idx < siteIndex))
                    .map(([key, name]) => [key, key === originId ? `${name} (origin)` : name]);
                if (site.placement) {
                    if (!anchorChoices.length) {
                        const note = document.createElement('span');
                        note.className = 'mh-world-badge';
                        note.textContent = 'No earlier placed T2 Site to anchor to — clear placement to make this the origin.';
                        node.append(note);
                    } else {
                        widen(field(node, 'Anchor', site.placement, 'relativeTo', [['', 'Choose placed site'], ...anchorChoices]), 'is-span2');
                    }
                    field(node, 'Bearing', site.placement, 'bearing');
                    length(node, site.placement);
                    action(node, 'Clear placement', () => { delete site.placement; delete site.correct; });
                } else {
                    if (id === originId) {
                        const badge = document.createElement('span');
                        badge.className = 'mh-world-badge';
                        badge.textContent = 'Origin (0, 0)';
                        node.append(badge);
                    }
                    if (anchorChoices.length) action(node, 'Anchor to site', () => {
                        site.placement = { relativeTo: anchorChoices[0][0], bearing: 'N', unit: defaultDistanceUnit() };
                        site.correct = true;
                    });
                }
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
