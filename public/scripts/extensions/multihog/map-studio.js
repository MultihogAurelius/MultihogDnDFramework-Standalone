import {
    allocateMapId, MAP_CONNECTION_STATES, MAP_HOSTED_GATEWAY_ASSET_KINDS, normalizeDungeonLabel,
    parseEditableDungeonMapJson, resolveAssetEffectiveArea, resolveCurrentMapPlacement,
} from './dungeon-reality.js';

function setPassage(a, b, values) {
    for (const [source, target] of [[a, b], [b, a]]) {
        const existing = source.connections.find(edge => edge.to === target.id);
        if (!values) source.connections = source.connections.filter(edge => edge.to !== target.id);
        else if (existing) Object.assign(existing, values);
        else source.connections.push({ to: target.id, ...values });
    }
}

export function exportMapTemplate(map) {
    const parsed = parseEditableDungeonMapJson(JSON.stringify(map), map.site);
    if (!parsed.ok) throw new Error(parsed.errors.join(' '));
    const document = parsed.document;
    if (document.assets.some(asset => MAP_HOSTED_GATEWAY_ASSET_KINDS.includes(asset.kind))) {
        throw new Error('A standalone template cannot contain gateways to other maps.');
    }
    for (const key of ['hostSite', 'hostBrief', 'playerMemory']) delete document[key];
    for (const asset of document.assets) {
        for (const key of ['entity_id', 'changed_at', 'actor', 'cause']) delete asset[key];
        asset.origin = 'INITIAL_MAP';
    }
    return { format: 'multihog-map', version: 1, document };
}

export function importMapTemplate(input) {
    if (input?.format !== 'multihog-map' || input.version !== 1 || !Array.isArray(input.document?.areas) || !input.document.areas.length
        || !Array.isArray(input.document.assets) || JSON.stringify(input).length > 1000000) throw new Error('Invalid map template.');
    const { areas, assets } = input.document;
    if ([...areas, ...assets].some(row => typeof row?.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.id))) {
        throw new Error('Map templates require unique, lowercase area and asset IDs.');
    }
    const ids = new Set(areas.map(row => row.id));
    const all = new Set([...ids, ...assets.map(row => row.id)]);
    if (all.size !== areas.length + assets.length || areas.some(room => !Array.isArray(room.connections)
        || room.connections.some(edge => !ids.has(edge?.to) || room.id === edge.to || !MAP_CONNECTION_STATES.includes(edge.state))
        || new Set(room.connections.map(edge => edge.to)).size !== room.connections.length)
        || assets.some(row => (row.location != null && !all.has(row.location)) || (row.last_location && !all.has(row.last_location))
            || (row.route != null && (!Array.isArray(row.route) || row.route.some(id => !ids.has(id)))))) {
        throw new Error('Duplicate or unresolved template reference.');
    }
    const map = exportMapTemplate(input.document).document;
    for (const [index, original] of assets.entries()) {
        const row = map.assets[index];
        if ((row.location !== original.location && (row.location != null || original.location != null))
            || row.last_location !== original.last_location
            || JSON.stringify(row.route || []) !== JSON.stringify(original.route || [])
            || (row.location && !resolveAssetEffectiveArea(map, row))) {
            throw new Error(`Invalid template location or patrol for ${original.id}.`);
        }
    }
    if (map.areas.some((area, index) => area.connections.length !== areas[index].connections.length
        || area.connections.some((edge, edgeIndex) => edge.to !== areas[index].connections[edgeIndex]?.to))) {
        throw new Error('A template connection must reference an exact area ID.');
    }
    return createMapStudio(map).validate();
}

/** A popup-local draft. Only the inspected editor can submit the result. */
export function createMapStudio(document, location = '') {
    const initial = structuredClone(document);
    const reserved = new Set([...initial.areas, ...initial.assets, ...(initial.playerMemory?.areas || [])].map(row => row.id));
    delete initial.playerMemory;
    const occupied = resolveCurrentMapPlacement(initial, location).area?.id;
    let map = initial;
    let selected = occupied || initial.areas[0].id;
    const undo = [], redo = [];
    let field;
    const area = id => map.areas.find(row => row.id === id);
    function begin(input) {
        if (!input || input !== field) {
            undo.push({ map, selected });
            if (undo.length > 40) undo.shift();
            map = structuredClone(map);
        }
        field = input;
        redo.length = 0;
    }
    function restore(from, to) {
        if (!from.length) return;
        to.push({ map, selected });
        ({ map, selected } = from.pop());
        field = null;
    }
    return {
        get map() { return map; },
        get room() { return area(selected); },
        get occupied() { return occupied; },
        get dirty() { return initial !== map; },
        get canUndo() { return !!undo.length; },
        get canRedo() { return !!redo.length; },
        undo: () => restore(undo, redo),
        redo: () => restore(redo, undo),
        select(id) {
            if (area(id)) selected = id;
            field = null;
        },
        edit(values, input) {
            begin(input);
            Object.assign(area(selected), values);
        },
        move(id, point) {
            if (!area(id)) return;
            const previous = map.roomPositions?.[id];
            if (previous?.x === point.x && previous.y === point.y) return;
            begin();
            selected = id;
            map.roomPositions = { ...map.roomPositions, [id]: { ...point } };
        },
        resetLayout() {
            if (!map.roomPositions) return;
            begin();
            delete map.roomPositions;
        },
        add(name, duplicate = false) {
            name = name.trim();
            if (!name) throw new Error('Enter a room name.');
            begin();
            const source = area(selected);
            const room = { id: allocateMapId(reserved, name, 'area'), name, knowledge: 'UNREVEALED',
                geometry: duplicate ? [...source.geometry] : [], connections: [] };
            map.areas.push(room);
            setPassage(source, room, { state: 'OPEN', detail: '' });
            selected = room.id;
        },
        previewExpansion({ rooms, links }, selection) {
            if (!Array.isArray(rooms) || !rooms.length || rooms.length > 50 || !Array.isArray(links) || links.length > 200) {
                throw new Error('Expected 1–50 new rooms and their links.');
            }
            const candidate = structuredClone(map);
            const allowed = new Map(candidate.areas.filter(row => selection.includes(row.id)).map(row => [row.id, row]));
            for (const { id, name, geometry } of rooms) {
                if (typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || reserved.has(id) || allowed.has(id)
                    || typeof name !== 'string' || !Array.isArray(geometry) || geometry.some(line => typeof line !== 'string')) {
                    throw new Error('Invalid or duplicate proposed room ' + id);
                }
                const room = { id, name, geometry, knowledge: 'UNREVEALED', connections: [] };
                candidate.areas.push(room);
                allowed.set(id, room);
            }
            for (const { from, to, state, detail = '' } of links) {
                if (!allowed.has(from) || !allowed.has(to) || from === to || (area(from) && area(to))
                    || allowed.get(from).connections.some(edge => edge.to === to)
                    || !MAP_CONNECTION_STATES.includes(state) || typeof detail !== 'string') throw new Error('Invalid proposed route ' + from + ' → ' + to);
                setPassage(allowed.get(from), allowed.get(to), { state, detail });
            }
            return createMapStudio(candidate).validate();
        },
        previewTemplate(template) {
            const wing = importMapTemplate(template);
            const candidate = structuredClone(map);
            const used = new Set(reserved);
            const ids = new Map([...wing.areas, ...wing.assets].map(row => [row.id, allocateMapId(used, row.id, 'import')]));
            for (const room of wing.areas) {
                const point = wing.roomPositions?.[room.id];
                room.id = ids.get(room.id);
                if (point) (candidate.roomPositions ||= {})[room.id] = point;
                for (const edge of room.connections) edge.to = ids.get(edge.to);
            }
            for (const asset of wing.assets) {
                asset.id = ids.get(asset.id);
                for (const key of ['location', 'last_location']) if (asset[key]) asset[key] = ids.get(asset[key]);
                if (asset.route) asset.route = asset.route.map(id => ids.get(id));
            }
            setPassage(candidate.areas.find(row => row.id === selected), wing.areas[0], { state: 'OPEN', detail: '' });
            candidate.areas.push(...wing.areas);
            candidate.assets.push(...wing.assets);
            return createMapStudio(candidate).validate();
        },
        accept(candidate) {
            begin();
            map = structuredClone(candidate);
            for (const row of [...map.areas, ...map.assets]) reserved.add(row.id);
        },
        setEntrance() {
            const index = map.areas.findIndex(row => row.id === selected);
            if (index <= 0) return;
            begin();
            map.areas.unshift(...map.areas.splice(index, 1));
        },
        remove() {
            if (selected === occupied) throw new Error('The party is here. Move before removing this room.');
            if (map.areas.length === 1) throw new Error('Keep at least one room.');
            const reference = map.assets.find(asset => asset.location === selected || asset.last_location === selected || asset.route?.includes(selected));
            if (reference) throw new Error(`${reference.name} references this room. Update its location or route first.`);
            if (selected === map.areas[0].id) throw new Error('Select another room and choose Set Entrance before removing this one.');
            begin();
            if (map.roomPositions) {
                delete map.roomPositions[selected];
                if (!Object.keys(map.roomPositions).length) delete map.roomPositions;
            }
            const next = area(selected).connections[0]?.to;
            map.areas = map.areas.filter(row => row.id !== selected);
            for (const row of map.areas) row.connections = row.connections.filter(edge => edge.to !== selected);
            selected = next || map.areas[0].id;
        },
        passage(to, values, input) {
            if (to === selected || !area(to)) throw new Error('Choose a different destination.');
            begin(input);
            setPassage(area(selected), area(to), values);
        },
        validate() {
            const names = new Set();
            for (const room of map.areas) {
                const name = normalizeDungeonLabel(room.name);
                if (!name) throw new Error(`Enter a name for ${room.id}.`);
                if (names.has(name) || map.areas.some(other => other !== room && normalizeDungeonLabel(other.id) === name)) {
                    throw new Error(`Choose a distinct name for ${room.name} (${room.id}).`);
                }
                names.add(name);
            }
            const reached = new Set([map.areas[0].id]);
            for (const id of reached) {
                for (const edge of area(id).connections) reached.add(edge.to);
            }
            const isolated = map.areas.find(row => !reached.has(row.id));
            if (isolated) throw new Error(`Connect ${isolated.name} to the network from ${map.areas[0].name}.`);
            const parsed = parseEditableDungeonMapJson(JSON.stringify(map), map.site);
            if (!parsed.ok) throw new Error(parsed.errors.join(' '));
            for (const room of parsed.document.areas) {
                if (room.knowledge !== area(room.id).knowledge) throw new Error(`Check visibility in ${room.name}. Known assets require a revealed room.`);
            }
            return parsed.document;
        },
    };
}
