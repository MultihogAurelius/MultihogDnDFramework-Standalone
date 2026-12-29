// Both author timelines pass their retained steps newest first.
const placeOf = event => event.site || (event.kind === 'departure' ? event.from : event.kind === 'arrival' ? event.to : null);
export const placeKey = event => placeOf(event)?.id ? 'site/' + placeOf(event).id : event.routeId ? 'route/' + event.routeId : event;

function evidence(event) {
    return {
        kind: event.kind, name: event.name, time: event.atLabel, from: event.from?.label, to: event.to?.label,
        outcome: event.outcome, detail: event.detail, reason: event.explanation?.cause, actor: event.explanation?.actor,
        parties: event.parties?.map(({ name, action, fromCount, toCount }) => ({ name, action, fromCount, toCount })),
        fields: event.fields,
    };
}

export function chronicleRequest(groups, previous) {
    const places = [...groups].map(([key, group], i) => ({
        key: 'p' + i, location: group.label,
        current: group.events.map(({ event, index }) => ({ ref: index + 1, ...evidence(event) })),
        prior: (previous?.events || []).filter(event => placeKey(event) === key).slice(-6).map(evidence),
    }));
    if (JSON.stringify(places).length > 95000) for (const place of places) delete place.prior;
    return { places };
}

export function readChronicle(text, request) {
    const { places } = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    if (!Array.isArray(places) || places.length !== request.places.length) throw new Error('Missing location');
    return request.places.map(place => {
        const row = places.find(item => item.key === place.key);
        if (typeof row?.prose !== 'string' || !row.prose.trim() || row.prose.length > 4000 ||
            /^(?:[-*#]|\d+\.)\s/m.test(row.prose.trim()) || !Array.isArray(row.sources) || !row.sources.length ||
            !row.sources.every(ref => place.current.some(event => event.ref === ref))) throw new Error('Invalid account');
        return { prose: row.prose.trim(), sources: row.sources };
    });
}

function node(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
}

export function entityHistory(ticks) {
    const journeys = new Map(), local = new Map(), subjects = new Map(), rows = [];
    const steps = ticks.slice().reverse();
    for (const { activity } of steps) {
        for (const row of [...(activity?.events || []), ...(activity?.legs || [])]) {
            if (row.entityId && row.journeyId) journeys.set(row.journeyId, row.entityId);
        }
    }
    function identify(row, tick) {
        const entity = row.entityId || journeys.get(row.journeyId);
        const area = JSON.stringify([row.site?.id, row.subject]);
        if (row.subject && row.kind === 'added') local.delete(area);
        let key = entity ? 'entity/' + entity : row.journeyId ? 'trip/' + row.journeyId : local.get(area);
        if (!key && row.subject) key = JSON.stringify([area, tick.id, row.id]);
        if (!key || !row.name) return;
        if (row.subject) {
            if (row.kind === 'removed') local.delete(area);
            else local.set(area, key);
        }
        if (row.localCarrierId && row.to?.id) local.set(JSON.stringify([row.to.id, row.localCarrierId]), key);
        const context = row.site?.label || row.from?.label || row.to?.label;
        if (!subjects.has(key)) subjects.set(key, { name: row.name, context });
        const info = subjects.get(key);
        info.name = row.name || info.name;
        info.context ||= context;
        return key;
    }
    for (const tick of steps) {
        const activity = tick.activity;
        if (!activity) continue;
        const items = [...activity.events, ...(activity.legs || []).map(leg => ({ ...leg, kind: 'travel', at: leg.to }))];
        for (const event of items.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))) {
            const keys = (event.parties || [event]).map(item => identify(item, tick)).filter(Boolean);
            if (!keys.length) continue;
            const road = event.kind === 'travel' && activity.geometry?.find(route => route.id === event.routeId);
            const direction = road && (event.beginning <= event.ending ? [road.from, road.to] : [road.to, road.from]);
            const movement = direction && event.name + ' traveled on the road from ' + direction[0].label + ' toward ' + direction[1].label
                + ' (' + Math.round(100 * Math.abs(event.ending - event.beginning)) + '% of the route this leg).';
            rows.push({ keys, event, movement, time: event.atLabel || activity.endLabel || tick.timeLabel });
        }
    }
    return { subjects, rows };
}

export function createChronicleReader() {
    const accounts = new Map();
    const selected = new Set();
    let automatic = false, newest = '', writeNext = '';
    function toggleAutomatic(root, redraw) {
        const label = node('label', '');
        label.className = 'rt-chronicle-auto';
        const check = node('input', '');
        check.type = 'checkbox';
        check.checked = automatic;
        check.onchange = () => {
            automatic = check.checked;
            writeNext = automatic ? newest : '';
            redraw();
        };
        label.append(check, node('span', 'Write the latest tick with AI while open'));
        root.append(label);
    }
    return {
        reset() {
            accounts.clear();
            selected.clear();
            automatic = false;
            newest = writeNext = '';
        },
        story(root, groups, tickId, previous, paragraphs, disclosures) {
            const request = chronicleRequest(groups, previous);
            const cacheKey = JSON.stringify([tickId, request]);
            const action = node('button', 'Write Chronicle');
            action.type = 'button';
            action.className = 'rt-sim-preset-btn';
            const status = node('span', '');
            status.className = 'rt-world-library-help rt-sim-writing';
            status.setAttribute('role', 'status');
            root.append(action, status);
            async function write() {
                action.disabled = true;
                status.setAttribute('data-working', 'true');
                status.textContent = 'Writing local history…';
                let pending = accounts.get(cacheKey);
                if (!pending) {
                    pending = import('./studio-assistant.js').then(({ askStudio }) => askStudio('chronicle', request))
                        .then(text => readChronicle(text, request));
                    accounts.set(cacheKey, pending);
                    if (accounts.size > 100) accounts.delete(accounts.keys().next().value);
                }
                try {
                    const result = await pending;
                    result.forEach(({ prose, sources }, i) => {
                        paragraphs[i].textContent = prose;
                        for (const record of disclosures[i]) {
                            record.el.classList.toggle('is-cited', sources.includes(record.ref));
                        }
                    });
                    action.hidden = true;
                    status.textContent = 'AI account · Supporting records are marked below.';
                } catch {
                    if (accounts.get(cacheKey) === pending) accounts.delete(cacheKey);
                    status.textContent = 'Account unavailable. Recorded events remain available.';
                    action.disabled = false;
                } finally {
                    status.setAttribute('data-working', 'false');
                }
            }
            action.onclick = write;
            if (accounts.has(cacheKey) || (automatic && tickId === writeNext)) void write();
            if (tickId === writeNext) writeNext = '';
        },
        history(root, ticks, redraw, describe) {
            const latest = ticks.find(tick => tick.activity?.events?.length)?.id;
            if (latest !== newest) {
                newest = latest;
                writeNext = automatic ? latest : '';
            }
            const { subjects, rows } = entityHistory(ticks);
            for (const key of selected) if (!subjects.has(key)) selected.delete(key);
            if (!selected.size && latest) toggleAutomatic(root, redraw);
            if (!subjects.size) return false;
            const picker = node('details', '');
            picker.open = selected.size > 0;
            picker.append(node('summary', 'Entity history' + (selected.size ? ' (' + selected.size + ')' : '')));
            const choices = node('div', '');
            choices.className = 'rt-entity-choices';
            const search = node('input', '');
            search.type = 'search';
            search.placeholder = 'Find a person, group or object';
            search.setAttribute('aria-label', search.placeholder);
            search.oninput = () => {
                const query = search.value.trim().toLocaleLowerCase();
                for (const label of choices.children) label.hidden = !label.textContent.toLocaleLowerCase().includes(query);
            };
            const labels = new Map();
            for (const [key, subject] of [...subjects].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
                const name = [subject.name, subject.context].filter(Boolean).join(' · ');
                const index = (labels.get(name) || 0) + 1;
                labels.set(name, index);
                const label = node('label', '');
                const check = node('input', '');
                check.type = 'checkbox';
                check.checked = selected.has(key);
                check.onchange = () => {
                    if (check.checked) selected.add(key);
                    else selected.delete(key);
                    redraw();
                };
                label.append(check, node('span', name + (index > 1 ? ' (' + index + ')' : '')));
                choices.append(label);
            }
            picker.append(search, choices);
            root.append(picker);
            if (!selected.size) return false;
            const clear = node('button', 'Back to Chronicle');
            clear.type = 'button';
            clear.className = 'rt-sim-preset-btn';
            clear.onclick = () => { selected.clear(); redraw(); };
            const list = node('ol', '');
            list.className = 'rt-sim-chronicle-list';
            for (const { keys, event, movement, time } of rows) {
                if (!keys.some(key => selected.has(key))) continue;
                list.append(node('li', [time, movement || (event.kind === 'travel' ? event.name + ' traveled.' : describe(event, true))].filter(Boolean).join(' · ')));
            }
            root.append(clear, node('p', 'Oldest first · All sites across ' + ticks.length + ' retained steps. Times without an exact event time refer to the end of the step. Older or partial records may be missing.'), list);
            return true;
        },
    };
}
