// Both author timelines pass their retained steps newest first.
export const placeOf = event => event.site || (event.kind === 'departure' ? event.from : event.kind === 'arrival' ? event.to : null);
export const placeKey = event => placeOf(event)?.id ? 'site/' + placeOf(event).id : event.routeId ? 'route/' + event.routeId : event;
export const isRoutineSuppressible = event => Boolean(
    event && typeof event === 'object' && !event.journeyId
    && (event.kind === undefined || ['site', 'added', 'removed', 'changed'].includes(event.kind)),
);

function evidence(event) {
    return {
        kind: event.kind, name: event.name, time: event.atLabel, minute: Number.isFinite(event.at) ? event.at : undefined,
        from: event.from?.label, to: event.to?.label,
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
    if (!Array.isArray(places)) throw new Error('Missing location');
    let remaining = 24;
    const accounts = request.places.map(place => {
        const matches = places.filter(item => item?.key === place.key);
        const row = matches.length === 1 ? matches[0] : null;
        if (typeof row?.prose !== 'string' || !row.prose.trim() || row.prose.length > 4000 ||
            /^(?:[-*#]|\d+\.)\s/m.test(row.prose.trim()) || !Array.isArray(row.sources) || !row.sources.length ||
            !row.sources.every(ref => Number.isSafeInteger(ref) && place.current.some(event => event.ref === ref))) return null;
        const rawBeatRefs = new Set();
        for (const beat of Array.isArray(row.beats) ? row.beats : []) {
            if (!Array.isArray(beat?.sources)) continue;
            for (const ref of beat.sources) {
                if (Number.isSafeInteger(ref)) rawBeatRefs.add(ref);
            }
        }
        const beats = [], used = new Set();
        for (const beat of Array.isArray(row.beats) ? row.beats : []) {
            if (beats.length === 3 || remaining === 0) break;
            if (!Array.isArray(beat?.sources) || !beat.sources.length ||
                !beat.sources.every(ref => Number.isSafeInteger(ref) && !used.has(ref) && place.current.some(event => event.ref === ref))) continue;
            const sources = [...new Set(beat.sources)];
            const records = sources.map(ref => place.current.find(event => event.ref === ref));
            if (new Set(records.map(event => event.minute)).size !== 1 ||
                (records.length > 1 && records.some(event => ['arrival', 'departure', 'encounter'].includes(event.kind)))) continue;
            const title = cueText(beat.title, 60), caption = cueText(beat.caption, 180);
            if (!title || !caption) continue;
            const clash = records.some(event => event.kind === 'encounter' && event.outcome === 'clash');
            const icons = clash ? ['hammer', 'raised-hand', 'crossed-swords'] : ['hammer', 'raised-hand'];
            beats.push({
                sources, title, caption,
                icon: icons.includes(beat.icon) ? beat.icon : 'neutral',
                effect: beat.effect === 'pulse' ? 'pulse' : 'badge',
                prominence: beat.prominence === 'high' ? 'high' : 'normal',
            });
            sources.forEach(ref => used.add(ref));
            remaining--;
        }
        const routineSources = [], routineSeen = new Set();
        if (Array.isArray(row.routineSources)) {
            for (const ref of row.routineSources) {
                if (!Number.isSafeInteger(ref) || routineSeen.has(ref) || used.has(ref) || rawBeatRefs.has(ref)) continue;
                const matched = place.current.filter(event => event.ref === ref);
                if (matched.length !== 1 || !isRoutineSuppressible(matched[0])) continue;
                routineSeen.add(ref);
                routineSources.push(ref);
            }
        }
        return { key: place.key, prose: row.prose.trim(), sources: [...new Set(row.sources)], beats, routineSources };
    });
    if (!accounts.some(Boolean)) throw new Error('The Chronicle must return valid prose and non-empty current numeric refs in places[].sources (including routineSources refs).');
    return accounts;
}

function cueText(value, limit) {
    if (typeof value !== 'string' || value.length > limit || /[<>\r\n]/.test(value)) return '';
    return value.trim();
}

function node(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
}

export function resolveTimelineIdentities(ticksChronological) {
    const journeys = new Map(), local = new Map(), subjects = new Map(), eventKeys = new Map();
    for (const tick of ticksChronological) {
        const activity = tick?.activity;
        if (!activity) continue;
        for (const row of [...(activity.events || []), ...(activity.legs || [])]) {
            if (row.entityId && row.journeyId) journeys.set(row.journeyId, row.entityId);
        }
    }
    function identify(row, tick) {
        const entity = row.entityId || journeys.get(row.journeyId);
        const area = JSON.stringify([row.site?.id, row.subject]);
        if (row.subject && row.kind === 'added') local.delete(area);
        let key = entity ? 'entity/' + entity : row.journeyId ? 'trip/' + row.journeyId : local.get(area);
        if (!key && row.subject) key = JSON.stringify([area, tick.id ?? tick.tickId, row.id]);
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
    for (const tick of ticksChronological) {
        const activity = tick?.activity;
        if (!activity) continue;
        const items = [
            ...(activity.events || []).map(event => ({ event, target: event, at: event.at })),
            ...(activity.legs || []).map(leg => ({ event: leg, target: { ...leg, kind: 'travel', at: leg.to }, at: leg.to })),
        ];
        for (const { event, target } of items.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))) {
            const keys = (target.parties || [target]).map(item => identify(item, tick)).filter(Boolean);
            if (!keys.length) continue;
            eventKeys.set(event, keys);
            if (event.id) eventKeys.set(event.id, keys);
        }
    }
    return { subjects, eventKeys };
}

export function entityHistory(ticks) {
    const steps = ticks.slice().reverse();
    const { subjects, eventKeys } = resolveTimelineIdentities(steps);
    const rows = [];
    for (const tick of steps) {
        const activity = tick.activity;
        if (!activity) continue;
        const items = [
            ...(activity.events || []).map(raw => ({ raw, event: raw })),
            ...(activity.legs || []).map(raw => ({ raw, event: { ...raw, kind: 'travel', at: raw.to } })),
        ];
        for (const { raw, event } of items.sort((a, b) => (a.event.at ?? Infinity) - (b.event.at ?? Infinity))) {
            const keys = eventKeys.get(raw) || (raw.id ? eventKeys.get(raw.id) : null);
            if (!keys?.length) continue;
            const road = event.kind === 'travel' && activity.geometry?.find(route => route.id === event.routeId);
            const direction = road && (event.beginning <= event.ending ? [road.from, road.to] : [road.to, road.from]);
            const movement = direction && event.name + ' traveled on the road from ' + direction[0].label + ' toward ' + direction[1].label
                + ' (' + Math.round(100 * Math.abs(event.ending - event.beginning)) + '% of the route this leg).';
            rows.push({ keys, event, movement, time: event.atLabel || activity.endLabel || tick.timeLabel });
        }
    }
    return { subjects, rows };
}

function parseSavedAccount(saved, tickId, signature) {
    const payload = saved?.payload || {};
    const places = Array.isArray(payload.places) ? payload.places : [];
    const cues = Array.isArray(payload.cues)
        ? payload.cues
        : places.flatMap(row => (row?.beats || []).filter(beat => Array.isArray(beat?.eventIds) && beat.eventIds.length));
    const rawRoutineIds = Array.isArray(payload.routineEventIds)
        ? payload.routineEventIds
        : places.flatMap(row => (Array.isArray(row?.routineEventIds) ? row.routineEventIds : []));
    const routineEventIds = [...new Set(rawRoutineIds.filter(id => typeof id === 'string' && id.trim()))];
    return {
        tickId,
        signature,
        accountId: saved.id || null,
        revision: Number(saved.revision || 1),
        selectionKey: saved.selectionKey || '',
        isComplete: saved.isComplete !== undefined ? Boolean(saved.isComplete) : (saved.selectionKey || '') === '',
        coverage: places.reduce((sum, place) => sum + (place.sourceEventIds?.length || place.sources?.length || 0), 0),
        result: places,
        cues,
        routineEventIds,
        omittedGroups: Array.isArray(payload.omittedGroups) ? payload.omittedGroups : [],
        hydrated: true,
        pending: Promise.resolve(payload),
    };
}

export function createChronicleReader() {
    const accounts = new Map();
    const selected = new Set();
    let automatic = false, newest = '', writeNext = '', pickerOpen = false, searchQuery = '', choicesScrollTop = 0;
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
    function matchingEntries(tickId, signature) {
        return [...accounts.values()]
            .filter(entry => entry.tickId === tickId && entry.signature === signature)
            .sort((a, b) => Number(Boolean(b.isComplete)) - Number(Boolean(a.isComplete)) || (b.coverage || 0) - (a.coverage || 0));
    }
    function applyAccount(result, omittedGroups, groupKeys, paragraphs, disclosures) {
        groupKeys.forEach((groupKey, i) => {
            const row = result.find(item => item?.placeKey && item.placeKey === groupKey)
                ?? (result[i] && !result[i].placeKey ? result[i] : null);
            if (!row) return;
            if (paragraphs[i]) paragraphs[i].textContent = row.prose;
            for (const record of disclosures[i] || []) {
                const cited = (Array.isArray(row.sourceEventIds) && record.eventId && row.sourceEventIds.includes(record.eventId))
                    || (Array.isArray(row.sources) && row.sources.includes(record.ref));
                record.el.classList?.toggle?.('is-cited', Boolean(cited));
            }
        });
        const suffix = omittedGroups?.length ? ' · Some oversized event groups remain in Recorded events.' : '';
        return `AI account · Supporting records are marked below.${suffix}`;
    }
    function resolveInterpretation(tickId, activity) {
        const signature = JSON.stringify(activity);
        const beats = [], routineEventIds = [], decided = new Set();
        const entries = matchingEntries(tickId, signature);
        for (const entry of entries) {
            if (!entry.result) continue;
            for (const cue of entry.cues || []) {
                if (beats.length === 24) break;
                if (!Array.isArray(cue?.eventIds) || !cue.eventIds.length || cue.eventIds.some(id => decided.has(id))) continue;
                beats.push(cue);
                cue.eventIds.forEach(id => decided.add(id));
            }
            for (const id of entry.routineEventIds || []) {
                if (typeof id !== 'string' || !id || decided.has(id)) continue;
                routineEventIds.push(id);
                decided.add(id);
            }
            for (const place of entry.result) {
                for (const id of place?.sourceEventIds || []) {
                    if (typeof id === 'string' && id) decided.add(id);
                }
            }
        }
        return { beats, routineEventIds };
    }
    return {
        reset() {
            accounts.clear();
            selected.clear();
            automatic = false;
            newest = writeNext = '';
            pickerOpen = false;
            searchQuery = '';
            choicesScrollTop = 0;
        },
        interpretation(tickId, activity) {
            return resolveInterpretation(tickId, activity);
        },
        cues(tickId, activity) {
            return resolveInterpretation(tickId, activity).beats;
        },
        story(root, groups, tickId, previous, paragraphs, disclosures, activity, options = {}) {
            const siteId = typeof options?.siteId === 'string' ? options.siteId.trim() : '';
            const selectionKey = siteId ? `site:${siteId}` : '';
            const chronicleTarget = options?.chronicleTarget || null;
            const request = chronicleTarget ? null : chronicleRequest(groups, previous);
            const signature = JSON.stringify(activity);
            const cacheKey = chronicleTarget
                ? JSON.stringify([tickId, selectionKey, signature])
                : JSON.stringify([tickId, request, signature]);
            const groupKeys = [...groups.keys()];

            const existing = chronicleTarget
                ? (matchingEntries(tickId, signature).find(entry => entry.selectionKey === '' || entry.selectionKey === selectionKey) || null)
                : (accounts.get(cacheKey) || null);

            const action = node('button', existing?.result ? 'Regenerate' : 'Write Chronicle');
            action.type = 'button';
            action.className = 'rt-sim-preset-btn';
            const status = node('span', '');
            status.className = 'rt-world-library-help rt-sim-writing';
            status.setAttribute('role', 'status');
            root.append(action, status);

            if (existing?.result) {
                status.textContent = applyAccount(existing.result, existing.omittedGroups, groupKeys, paragraphs, disclosures);
                if (!chronicleTarget || (selectionKey && existing.selectionKey === '')) action.hidden = true;
            }

            async function write({ regenerate = false } = {}) {
                const prior = chronicleTarget
                    ? (matchingEntries(tickId, signature).find(entry => entry.selectionKey === selectionKey) || existing)
                    : accounts.get(cacheKey);
                action.disabled = true;
                status.setAttribute('data-working', 'true');
                status.textContent = regenerate ? 'Regenerating local history…' : 'Writing local history…';
                let entry = !regenerate ? accounts.get(cacheKey) : null;
                if (!entry && !regenerate && chronicleTarget) {
                    entry = matchingEntries(tickId, signature).find(item => item.selectionKey === '' || item.selectionKey === selectionKey) || null;
                }
                if (!entry) {
                    const pending = chronicleTarget
                        ? import('./studio-assistant.js').then(({ askStudio }) => askStudio('chronicle', {
                            ...chronicleTarget,
                            audience: 'author',
                            ...(siteId ? { siteId } : {}),
                            ...(regenerate ? { regenerate: true, expectedAccountRevision: prior?.selectionKey === selectionKey ? (prior?.revision || 0) : 0 } : {}),
                        })).then(text => {
                            const parsed = JSON.parse(text);
                            if (!Array.isArray(parsed?.places)) throw new Error('Invalid account');
                            return parsed;
                        })
                        : import('./studio-assistant.js').then(({ askStudio }) => askStudio('chronicle', request))
                            .then(text => ({ places: readChronicle(text, request), isLegacy: true }));
                    entry = {
                        pending,
                        tickId,
                        signature,
                        selectionKey,
                        isComplete: selectionKey === '',
                        coverage: [...groups.values()].reduce((sum, group) => sum + group.events.length, 0),
                    };
                    if (!regenerate) {
                        accounts.set(cacheKey, entry);
                        if (accounts.size > 100) accounts.delete(accounts.keys().next().value);
                    }
                }
                try {
                    const parsed = await entry.pending;
                    if (!regenerate && accounts.get(cacheKey) !== entry) return;
                    const places = Array.isArray(parsed?.places) ? parsed.places : [];
                    const cues = Array.isArray(parsed?.cues)
                        ? parsed.cues
                        : places.flatMap(row => (row?.beats || []).map(beat => ({
                            ...beat,
                            eventIds: Array.isArray(beat.eventIds)
                                ? beat.eventIds
                                : (beat.sources || []).map(ref => activity?.events[ref - 1]?.id),
                        })).filter(beat => beat.eventIds.length && beat.eventIds.every(Boolean)));
                    const cueEventIds = new Set(cues.flatMap(cue => cue.eventIds || []));
                    const rawRoutineIds = Array.isArray(parsed?.routineEventIds)
                        ? parsed.routineEventIds
                        : places.flatMap(row => Array.isArray(row?.routineEventIds)
                            ? row.routineEventIds
                            : (row?.routineSources || []).map(ref => {
                                const event = activity?.events?.[ref - 1];
                                return event?.id && isRoutineSuppressible(event) ? event.id : null;
                            }));
                    const routineEventIds = [...new Set(rawRoutineIds.filter(id => typeof id === 'string' && id.trim() && !cueEventIds.has(id)))];
                    const resolved = {
                        tickId,
                        signature,
                        accountId: parsed?.accountId || entry.accountId || null,
                        revision: Number(parsed?.revision || entry.revision || 1),
                        selectionKey: parsed?.selectionKey !== undefined ? parsed.selectionKey : selectionKey,
                        isComplete: parsed?.isComplete !== undefined ? Boolean(parsed.isComplete) : selectionKey === '',
                        coverage: entry.coverage,
                        result: places,
                        cues,
                        routineEventIds,
                        omittedGroups: Array.isArray(parsed?.omittedGroups) ? parsed.omittedGroups : [],
                    };
                    // Mutate entry in place so concurrent subscribers sharing entry.pending all see the result.
                    Object.assign(entry, resolved);
                    const storeKey = chronicleTarget
                        ? JSON.stringify([tickId, resolved.selectionKey, signature])
                        : cacheKey;
                    accounts.set(storeKey, entry);
                    if (accounts.size > 100) accounts.delete(accounts.keys().next().value);
                    status.textContent = applyAccount(resolved.result, resolved.omittedGroups, groupKeys, paragraphs, disclosures);
                    if (chronicleTarget && !(selectionKey && resolved.selectionKey === '')) {
                        action.textContent = 'Regenerate';
                        action.hidden = false;
                        action.disabled = false;
                    } else {
                        action.hidden = true;
                    }
                    options?.onUpdated?.(resolved);
                } catch {
                    if (!regenerate && accounts.get(cacheKey) === entry) accounts.delete(cacheKey);
                    status.textContent = regenerate && prior?.result
                        ? 'Regeneration unavailable. Previous account preserved.'
                        : 'Account unavailable. Recorded events remain available.';
                    action.disabled = false;
                } finally {
                    status.setAttribute('data-working', 'false');
                }
            }
            action.onclick = () => {
                const hasSaved = chronicleTarget
                    ? Boolean(matchingEntries(tickId, signature).find(entry => entry.selectionKey === selectionKey)?.result)
                    : Boolean(existing?.result);
                void write({ regenerate: hasSaved });
            };
            const hasPendingOrSaved = Boolean(existing && !existing.hydrated);
            if (!existing?.result && (hasPendingOrSaved || (automatic && tickId === writeNext))) void write();
            if (tickId === writeNext) writeNext = '';
        },
        history(root, ticks, redraw, describe) {
            const retained = new Map(ticks.map(tick => [tick.id, JSON.stringify(tick.activity)]));
            for (const [key, entry] of accounts) {
                if (!retained.has(entry.tickId) || (entry.signature && entry.signature !== retained.get(entry.tickId))) {
                    accounts.delete(key);
                }
            }
            // Hydrate saved server accounts without triggering any model requests.
            for (const tick of ticks) {
                const signature = retained.get(tick.id);
                if (!tick.chronicles?.length || !signature) continue;
                for (const saved of tick.chronicles) {
                    const key = JSON.stringify([tick.id, saved.selectionKey || '', signature]);
                    const current = accounts.get(key);
                    if (!current || (current.hydrated && Number(saved.revision || 0) > Number(current.revision || 0))) {
                        accounts.set(key, parseSavedAccount(saved, tick.id, signature));
                    }
                }
            }
            const latest = ticks.find(tick => tick.activity?.events?.length)?.id;
            if (latest !== newest) {
                newest = latest;
                const latestSig = retained.get(latest);
                const alreadySaved = latest && [...accounts.values()].some(entry => entry.tickId === latest && entry.signature === latestSig && entry.result && entry.isComplete);
                writeNext = automatic && !alreadySaved ? latest : '';
            }
            const { subjects, rows } = entityHistory(ticks);
            for (const key of selected) if (!subjects.has(key)) selected.delete(key);
            if (!subjects.size) {
                if (latest) toggleAutomatic(root, redraw);
                return false;
            }
            const picker = node('details', '');
            picker.open = pickerOpen;
            picker.ontoggle = () => {
                if (picker.isConnected !== false) pickerOpen = Boolean(picker.open);
            };
            picker.append(node('summary', 'Entity history' + (selected.size ? ' (' + selected.size + ')' : '')));
            const choices = node('div', '');
            choices.className = 'rt-entity-choices';
            choices.onscroll = () => { choicesScrollTop = choices.scrollTop; };
            const search = node('input', '');
            search.type = 'search';
            search.placeholder = 'Find a person, group or object';
            search.setAttribute('aria-label', search.placeholder);
            search.value = searchQuery;
            const applySearch = () => {
                const query = search.value.trim().toLocaleLowerCase();
                for (const label of choices.children) label.hidden = !label.textContent.toLocaleLowerCase().includes(query);
            };
            search.oninput = () => {
                searchQuery = search.value;
                applySearch();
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
                    if (check.checked) {
                        selected.add(key);
                        pickerOpen = true;
                    } else {
                        selected.delete(key);
                    }
                    redraw();
                };
                label.append(check, node('span', name + (index > 1 ? ' (' + index + ')' : '')));
                choices.append(label);
            }
            if (searchQuery) applySearch();
            picker.append(search, choices);
            root.append(picker);
            if (choicesScrollTop) choices.scrollTop = choicesScrollTop;
            if (!selected.size && !pickerOpen) {
                if (latest) toggleAutomatic(root, redraw);
                return false;
            }
            const clear = node('button', 'Back to Chronicle');
            clear.type = 'button';
            clear.className = 'rt-sim-preset-btn';
            clear.onclick = () => { selected.clear(); pickerOpen = false; redraw(); };
            const list = node('ol', '');
            list.className = 'rt-sim-chronicle-list rt-entity-history-list';
            if (!selected.size) {
                list.append(node('li', 'No entities selected.'));
            } else {
                for (const { keys, event, movement, time } of rows) {
                    if (!keys.some(key => selected.has(key))) continue;
                    list.append(node('li', [time, movement || (event.kind === 'travel' ? event.name + ' traveled.' : describe(event, true))].filter(Boolean).join(' · ')));
                }
            }
            root.append(clear, node('p', 'Oldest first · All sites across ' + ticks.length + ' retained steps. Times without an exact event time refer to the end of the step. Older or partial records may be missing.'), list);
            return true;
        },
    };
}
