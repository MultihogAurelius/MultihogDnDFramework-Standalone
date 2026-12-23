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
    const tiers = [['T1', 'T1 Territory'], ['T2', 'T2 Site'], ['T3', 'T3 Locality']];
    root.replaceChildren();
    function refresh() {
        change(draft);
        mountReview(root, draft, catalog, change);
    }
    function group(title) {
        const node = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = title;
        node.append(legend);
        root.append(node);
        return node;
    }
    function field(parent, title, obj, key, choices, update) {
        const label = document.createElement('label');
        const input = document.createElement(Array.isArray(choices) ? 'select' : 'input');
        label.append(title, input);
        parent.append(label);
        if (Array.isArray(choices)) {
            for (const [value, name] of choices) input.add(new Option(name, value));
        } else input.type = choices || 'text';
        if (input.type === 'checkbox') input.checked = !!obj[key];
        else input.value = obj[key] ?? '';
        input.oninput = () => {
            const value = input.value.trim();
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
        obj.unit ||= 'mi';
        field(parent, 'Units', obj, 'unit', ['mi', 'km', 'ft', 'm'].map(unit => [unit, unit]));
    }
    locations.forEach((row, index) => {
        const id = ids[index];
        const node = group(labels[index] + ' · ' + id);
        if (!row.id) field(node, 'Name', row, 'label').onchange = refresh;
        field(node, 'Tier', row, 'tier', [['', 'Choose tier'], ...tiers], value => {
            const siteIndex = sites.findIndex(item => item.id === id);
            if (siteIndex >= 0 && value !== 'T2') sites.splice(siteIndex, 1);
            if (siteIndex < 0 && value === 'T2') sites.push({ id, state: 'hidden' });
            refresh();
        });
        field(node, 'Parent', row, 'parentId', [['', 'None'], ...options.filter(([key]) => key !== id)]);
        field(node, 'Provisional', row, 'provisional', 'checkbox');
        if (row.tier === 'T3') {
            const transfers = draft.transfers ||= [];
            field(node, 'Allow site transfer', { checked: transfers.includes(id) }, 'checked', 'checkbox', yes => {
                draft.transfers = yes ? [...transfers, id] : transfers.filter(key => key !== id);
                change(draft);
            });
        }
        if (row.tier !== 'T2') return;
        const site = sites.find(item => item.id === id);
        if (!site) {
            action(node, 'Add position', () => sites.push({ id, state: 'hidden' }));
            return;
        }
        site.state ||= 'hidden';
        field(node, 'Discovery', site, 'state', ['hidden', 'known', 'located', 'visited'].map(state => [state, state]));
        field(node, 'Learned directions', site, 'learned', 'text', value => { site.learned = value || ''; change(draft); });
        if (site.placement) {
            field(node, 'Anchor', site.placement, 'relativeTo', [['', 'Choose site'], ...anchors.filter(([key]) => key !== id)]);
            field(node, 'Bearing', site.placement, 'bearing');
            length(node, site.placement);
            action(node, 'Clear placement', () => { delete site.placement; delete site.correct; });
        } else if (anchors.length > 1) action(node, 'Set relative position', () => {
            site.placement = { bearing: 'N', unit: 'mi' };
            site.correct = true;
        });
    });
    action(root, 'Add location', () => locations.push({ label: '', tier: 'T1' }));
    routes.forEach((route, index) => {
        const node = group(route.name || 'New route');
        field(node, 'Name', route, 'name');
        for (const key of ['from', 'to']) field(node, key, route, key, [['', 'Choose site'], ...anchors]);
        length(node, route);
        field(node, 'Known', route, 'known', 'checkbox');
        field(node, 'Learned details', route, 'learned', 'text', value => { route.learned = value || ''; change(draft); });
        action(node, route.remove ? 'Restore' : 'Remove route', () => {
            if (route.id) route.remove = !route.remove;
            else routes.splice(index, 1);
        });
    });
    action(root, 'Add route', () => routes.push({ known: false }));
    if (draft.conflicts?.length) action(root, 'Mark conflicts resolved', () => { draft.conflicts = []; });
}
