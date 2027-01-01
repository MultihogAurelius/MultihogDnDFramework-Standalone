import { packageChart, validateWorldPackage } from './world-package.js';
import { generateUuid } from './uuid.js';
import { parseInWorldTime } from '../extensions/multihog/memo-processor.js';
import { CALENDAR_DATE_PATTERN } from './calendar-date.js';
import {
    canAssetKindBeContainedBy, MAP_AREA_KNOWLEDGE, MAP_ASSET_KINDS, MAP_ASSET_KNOWLEDGE,
    MAP_ASSET_STATES, MAP_CONNECTION_STATES, MAP_SITE_KINDS, MAP_SITE_THREATS,
    normalizeDungeonMapDocument,
} from '../extensions/multihog/dungeon-reality.js';

export const WORLD_LIBRARY_FORMAT = 'multihog-world-library';
export const WORLD_LIBRARY_VERSION = 1;
export const WORLD_LIBRARY_DOCUMENT_TYPE = 'multihog-world-library';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PACKAGE_CHARS = 8_000_000;
const TEXT_KEYS = new Set([
    'label', 'name', 'title', 'detail', 'geometry', 'content', 'text', 'overview', 'premise',
    'architect', 'updater', 'evolution', 'campaign', 'cause', 'summary', 'observable', 'actorIntent',
    'hostSite', 'hostBrief', 'comment', 'value', 'objective', 'description',
]);

const CLOCK_TIME_SOURCE = String.raw`\d{1,2}:\d{2}(?:\s*(?:AM|PM))?`;
const CLOCK_DAY_SOURCE = String.raw`Day\s*\d+`;
const CLOCK_LABEL_PATTERN = new RegExp(`^(?:${CLOCK_TIME_SOURCE}(?:\\s*,?\\s*(?:${CLOCK_DAY_SOURCE}|${CALENDAR_DATE_PATTERN}))?|(?:${CLOCK_DAY_SOURCE}|${CALENDAR_DATE_PATTERN})(?:\\s*,?\\s*${CLOCK_TIME_SOURCE})?)$`, 'i');

/**
 * Parse only a complete clock value, rather than accepting prose which merely
 * contains a date or time. The library stores both the label and its absolute
 * minute value, so callers also compare the two during validation.
 */
export function parseWorldLibraryClock(value) {
    if (typeof value !== 'string') return null;
    const label = value.trim();
    if (!label || label.length > 80 || /[\r\n[\]]/.test(label) || !CLOCK_LABEL_PATTERN.test(label)) return null;
    const time = label.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
    if (time) {
        const hour = Number(time[1]), minute = Number(time[2]), meridiem = time[3]?.toUpperCase();
        if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return null;
    }
    const day = label.match(/\bDay\s*(\d+)\b/i);
    if (day && Number(day[1]) < 1) return null;
    const minutes = parseInWorldTime(label);
    return Number.isSafeInteger(minutes) && minutes >= 0 ? minutes : null;
}

function boundaryKey(key) {
    return String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function boundarySet(values) {
    return new Set([...values].map(boundaryKey));
}

function check(condition, message) {
    if (!condition) throw new TypeError(message);
}

function object(value, message = 'Expected a JSON object.') {
    check(value && typeof value === 'object' && !Array.isArray(value), message);
    return value;
}

function list(value, message = 'Expected a JSON array.', maximum = 4096) {
    check(Array.isArray(value) && value.length <= maximum, message);
    return value;
}

function text(value, message, { empty = false, maximum = 8000 } = {}) {
    check(typeof value === 'string' && (empty || value.trim().length > 0) && value.length <= maximum, message);
    return value;
}

function plainFields(value, message) {
    list(value, message, 256);
    const keys = new Set();
    for (const field of value) {
        object(field, 'Each permanent field must be an object.');
        text(field.key, 'Invalid permanent field key.', { maximum: 128 });
        check(!/[\r\n:]/.test(field.key), 'Permanent field keys cannot contain newlines or colons.');
        check(!keys.has(field.key.toLowerCase()), 'Duplicate permanent field key.');
        keys.add(field.key.toLowerCase());
        check(typeof field.value === 'string', 'Permanent field values must be strings.');
    }
}

function keywords(value, message) {
    object(value, message);
    for (const key of ['primary', 'secondary']) {
        list(value[key] ?? [], 'Invalid entry keywords.');
        for (const keyword of value[key] ?? []) text(keyword, 'Keywords must be strings.', { maximum: 512 });
    }
}

function mapDocument(value) {
    object(value, 'A map document is required.');
    list(value.areas, 'A map needs an areas array.', 4096);
    list(value.assets, 'A map needs an assets array.', 8192);
    if (value.version !== undefined) check(value.version === 3, 'World library maps must use map format version 3.');
    if (value.site !== undefined) text(value.site, 'Invalid map site.', { maximum: 512 });
    if (value.kind !== undefined) check(MAP_SITE_KINDS.includes(value.kind), 'Invalid map site kind.');
    if (value.threat !== undefined) check(MAP_SITE_THREATS.includes(value.threat), 'Invalid map threat.');
    const areas = new Set(), assets = new Set(), assetsById = new Map();
    for (const area of value.areas) {
        object(area, 'Each map area must be an object.');
        text(area.id, 'Each map area needs an ID.', { maximum: 128 });
        check(!areas.has(area.id), 'Duplicate map area ID.');
        areas.add(area.id);
        if (area.knowledge !== undefined) check(MAP_AREA_KNOWLEDGE.includes(area.knowledge), 'Invalid map area knowledge.');
        if (area.geometry !== undefined) {
            list(area.geometry, 'Invalid map area geometry.');
            for (const fact of area.geometry) text(fact, 'Map geometry facts must be strings.', { maximum: 12000 });
        }
        list(area.connections ?? [], 'Invalid map connections.', 1024);
        for (const connection of area.connections ?? []) {
            object(connection, 'Each map connection must be an object.');
            text(connection.to, 'A map connection needs a target.', { maximum: 128 });
            if (connection.state !== undefined) check(MAP_CONNECTION_STATES.includes(connection.state), 'Invalid map connection state.');
            if (connection.detail !== undefined) text(connection.detail, 'Invalid map connection detail.', { empty: true, maximum: 12000 });
        }
    }
    for (const asset of value.assets) {
        object(asset, 'Each map asset must be an object.');
        text(asset.id, 'Each map asset needs an ID.', { maximum: 128 });
        check(!assets.has(asset.id), 'Duplicate map asset ID.');
        assets.add(asset.id);
        assetsById.set(asset.id, asset);
        if (asset.kind !== undefined) check(MAP_ASSET_KINDS.includes(asset.kind), 'Invalid map asset kind.');
        if (asset.state !== undefined) check(MAP_ASSET_STATES.includes(asset.state), 'Invalid map asset state.');
        if (asset.knowledge !== undefined) check(MAP_ASSET_KNOWLEDGE.includes(asset.knowledge), 'Invalid map asset knowledge.');
        if (asset.location != null) text(asset.location, 'Invalid asset location.', { maximum: 128 });
        if (asset.last_location != null) text(asset.last_location, 'Invalid asset last location.', { maximum: 128 });
        if (asset.route !== undefined) {
            list(asset.route, 'Invalid asset route.', 1024);
            for (const ref of asset.route) text(ref, 'Asset route references must be area IDs.', { maximum: 128 });
        }
        if (asset.count !== undefined) check(Number.isInteger(asset.count) && asset.count >= 1 && asset.count <= 99,
            'Invalid map asset count.');
    }
    for (const area of value.areas) {
        for (const connection of area.connections ?? []) {
            check(areas.has(connection.to), `Map connection ${area.id} references missing area ${connection.to}.`);
        }
    }
    for (const asset of value.assets) {
        if (asset.location != null && !areas.has(asset.location)) {
            const container = assetsById.get(asset.location);
            check(container && canAssetKindBeContainedBy(asset.kind || 'OTHER', container.kind || 'OTHER'),
                `Asset ${asset.id} references a missing or incompatible container ${asset.location}.`);
        }
        if (asset.last_location != null) check(areas.has(asset.last_location) || assets.has(asset.last_location),
            `Asset ${asset.id} references missing last location ${asset.last_location}.`);
        for (const ref of asset.route || []) check(areas.has(ref), `Asset ${asset.id} route references missing area ${ref}.`);
    }
    if (value.roomPositions !== undefined) {
        object(value.roomPositions, 'Invalid map room positions.');
        for (const [id, point] of Object.entries(value.roomPositions)) {
            object(point, 'Invalid map room position.');
            check(areas.has(id) && Number.isInteger(point.x) && Number.isInteger(point.y),
                `Map room position ${id} is invalid.`);
        }
    }
    // Normalization is useful for legacy input, but a library restore must not
    // silently rename IDs, drop references, or move an asset to another room.
    const normalized = normalizeDungeonMapDocument(value, value.site);
    if (value.entranceAreaId !== undefined) text(value.entranceAreaId, 'Invalid map entrance area ID.', { maximum: 128 });
    check(normalized.areas.length === value.areas.length && normalized.assets.length === value.assets.length,
        'Map topology changed during validation.');
    for (const [index, area] of value.areas.entries()) {
        const actual = normalized.areas[index];
        check(actual.id === area.id, `Map area ${area.id} has a noncanonical ID.`);
        const connections = area.connections || [];
        check(actual.connections.length === connections.length, `Map area ${area.id} has invalid or duplicate connections.`);
        for (const [connectionIndex, connection] of connections.entries()) {
            const expected = typeof connection === 'string' ? connection : connection.to;
            check(actual.connections[connectionIndex]?.to === expected,
                `Map connection ${area.id} -> ${expected} is not canonical.`);
        }
    }
    for (const [index, asset] of value.assets.entries()) {
        const actual = normalized.assets[index];
        check(actual.id === asset.id, `Map asset ${asset.id} has a noncanonical ID.`);
        check((actual.location ?? null) === (asset.location ?? null),
            `Map asset ${asset.id} has an invalid or noncanonical location.`);
    }
    if (value.roomPositions !== undefined) {
        for (const [id, point] of Object.entries(value.roomPositions)) {
            const actual = normalized.roomPositions?.[id];
            check(actual?.x === point.x && actual?.y === point.y, `Map room position ${id} would be discarded.`);
        }
    }
}

function journey(value) {
    object(value, 'Each journey must be an object.');
    for (const key of ['id', 'fromSiteId', 'toSiteId', 'entityId']) {
        text(value[key], `Journey ${key} is required.`, { maximum: 256 });
    }
    check(value.fromSiteId !== value.toSiteId, 'A journey needs different endpoints.');
    check(value.connectionKind === undefined || ['route', 'gateway'].includes(value.connectionKind),
        'Invalid journey connection kind.');
    for (const key of ['departedAtMinutes', 'travelMinutes', 'arrivesAtMinutes']) {
        check(Number.isSafeInteger(value[key]) && value[key] >= 0, `Journey ${key} must be a non-negative integer.`);
    }
    if (value.connectionKind !== 'gateway') {
        check(value.travelMinutes > 0, 'Journey travel time must be positive.');
    }
    check(value.arrivesAtMinutes === value.departedAtMinutes + value.travelMinutes,
        'Journey arrival must equal departure plus travel time.');
    if (value.delayMinutes !== undefined) check(Number.isSafeInteger(value.delayMinutes) && value.delayMinutes >= 0,
        'Journey delay must be a non-negative integer.');
    check(value.status === undefined || ['in_transit', 'arrived', 'destroyed'].includes(value.status), 'Invalid journey status.');
    if (value.payload != null) {
        object(value.payload, 'Journey payload must be an object or null.');
        if (value.payload.cargo !== undefined) {
            list(value.payload.cargo, 'Journey cargo must be an array.', 1024);
            for (const item of value.payload.cargo) {
                object(item, 'Each journey cargo item must be an object.');
                text(item.id, 'Each journey cargo item needs an ID.', { maximum: 256 });
            }
        }
        if (value.payload.passengers !== undefined) {
            list(value.payload.passengers, 'Journey passengers must be an array.', 1024);
            for (const item of value.payload.passengers) {
                object(item, 'Each journey passenger must be an object.');
                if (item.id !== undefined) text(item.id, 'Each journey passenger ID must be a non-empty string.', { maximum: 256 });
                else text(item.name, 'Each journey passenger needs an ID or name.', { maximum: 256 });
            }
        }
    }
    if (value.status === undefined || value.status === 'in_transit') {
        object(value.payload, 'An in-transit journey requires a payload.');
        object(value.payload.carrier, 'An in-transit journey requires a carrier.');
        text(value.payload.carrier.id, 'Journey carrier needs an ID.', { maximum: 256 });
    }
    const checked = value.checkedJourneyIds ?? [];
    list(checked, 'Invalid checked journey list.', 50);
    for (const id of checked) text(id, 'Invalid checked journey ID.', { maximum: 256 });
}

function geography(value, locationKeys) {
    object(value, 'World geography is required.');
    text(value.worldId, 'Geography needs a world ID.', { maximum: 128 });
    check(typeof value.initialized === 'boolean', 'Geography initialized must be boolean.');
    for (const key of ['territories', 'sites', 'routes']) check(Object.hasOwn(value, key), `World geography requires ${key}.`);
    object(value.territories, 'Territories must be an object.');
    object(value.sites, 'Sites must be an object.');
    list(value.routes, 'Routes must be an array.', 4096);
    for (const key of Object.keys(value.territories)) check(locationKeys.has(key), `Unknown territory ${key}.`);
    for (const key of Object.keys(value.sites)) check(locationKeys.has(key), `Unknown site ${key}.`);
    const routes = new Map();
    for (const route of value.routes) {
        object(route, 'Each route must be an object.');
        text(route.id, 'Each route needs an ID.', { maximum: 256 });
        check(!routes.has(route.id), 'Duplicate route ID.');
        routes.set(route.id, route);
        check(locationKeys.has(route.from) && locationKeys.has(route.to), `Route ${route.id} has an unknown endpoint.`);
        check(value.sites[route.from] && value.sites[route.to] && route.from !== route.to, `Route ${route.id} needs two placed sites.`);
        text(route.name, `Route ${route.id} needs a name.`, { maximum: 1000 });
        check(Number.isFinite(route.distance) && route.distance > 0, `Route ${route.id} needs a positive distance.`);
        list(route.bends ?? [], 'Invalid route bends.', 16);
    }
    const visit = (key, seen = new Set()) => {
        if (!key) return;
        check(locationKeys.has(key), `Unknown placement anchor ${key}.`);
        check(!seen.has(key), 'Circular placement anchor.');
        seen.add(key);
        const record = value.sites[key] || value.territories[key];
        const parent = record?.placement?.relativeTo;
        if (parent) visit(parent, seen);
    };
    for (const key of [...Object.keys(value.territories), ...Object.keys(value.sites)]) visit(key);
    for (const key of Object.keys(value.sites)) {
        const placement = value.sites[key]?.placement;
        if (placement?.routeId !== undefined) check(routes.has(placement.routeId), `Unknown placement route ${placement.routeId}.`);
    }
    return routes;
}

const LIBRARY_SCHEDULER_FIELDS = new Set([
    'mapEvolutionEnabled', 'mapEvolutionIntervalHours', 'mapEvolutionOnSiteIntervalHours',
    'mapEvolutionOnSiteIntervalMinutes', 'mapEvolutionOnSitePreset', 'mapEvolutionTickScope',
    'mapEvolutionTickCount', 'mapEvolutionTickRandomize', 'mapEvolutionLastFiredBySite',
    'mapEvolutionNextDueBySite', 'mapEvolutionIntervalHoursBySite', 'use24hTime',
    'useDdMmYyFormat', 'initialDate', 'initialTime',
]);
const LIBRARY_MAP_FIELDS = new Set(['mapEvolutionJourneys', 'mapEvolutionSelectedSiteIds']);
const LIBRARY_CAMPAIGN_CONFIG_FIELDS = new Set(['worldInstructions', 'mapEvolutionCurveballs', 'syspromptModules']);
const LIBRARY_SYS_PROMPT_MODULES = new Set(['world_maps', 'dungeon_reality_and_hidden_mapping']);

const FORBIDDEN_LIBRARY_KEYS = new Set([
    'party', 'partyId', 'player', 'playerId', 'playerCharacter', 'protagonist', 'chatId', 'ownerChatId', 'escort', 'escorting',
    'playerMemory', 'playerKnowledge', 'learned', 'discovery', 'discoveredAt', 'discoveryProgress',
    'chronicle', 'chronicles', 'chronicleReports', 'playerChronicles', 'worldReportApplications', 'mapEvolutionWorldReportApplications',
    'currentMemo', 'partyTravel', 'quests', 'messages', 'chatMessages', 'narrator', 'model', 'apiKey', 'executionLogs', 'sourceThreadIds',
    'rpgWorldProgression', 'rpgSkeleton', 'multihogStableId',
]);
const FORBIDDEN_LIBRARY_KEYS_BOUNDARY = boundarySet(FORBIDDEN_LIBRARY_KEYS);

function assertCleanLibraryBoundary(value, path = 'world') {
    if (Array.isArray(value)) {
        for (const [index, item] of value.entries()) assertCleanLibraryBoundary(item, `${path}[${index}]`);
        return;
    }
    if (!value || typeof value !== 'object') return;
    if (partyRecord(value)) {
        unsafeReference('World library contains party or player state.', { path });
    }
    for (const [key, item] of Object.entries(value)) {
        if (FORBIDDEN_LIBRARY_KEYS_BOUNDARY.has(boundaryKey(key))) {
            unsafeReference(`World library contains excluded ${key} state.`, { path: `${path}.${key}` });
        }
        assertCleanLibraryBoundary(item, `${path}.${key}`);
    }
}

function locationAreas(location) {
    return new Set((location?.map?.document?.areas || []).map(area => area.id));
}

function locationAssets(location) {
    return new Set((location?.map?.document?.assets || []).map(asset => asset.id));
}

function validateWorldReferences(world, locations) {
    const tiers = new Map();
    for (const location of locations.values()) {
        const tier = location.extra?.extensions?.locationTier;
        check(['T1', 'T2', 'T3'].includes(tier), `Location ${location.key} needs a canonical T1–T3 tier.`);
        tiers.set(location.key, tier);
    }
    for (const location of locations.values()) {
        const tier = tiers.get(location.key);
        const parent = location.parentKey == null ? null : locations.get(location.parentKey);
        if (tier === 'T1') check(!parent || tiers.get(parent.key) === 'T1', `T1 location ${location.key} has an invalid parent.`);
        if (tier === 'T2') check(parent && tiers.get(parent.key) === 'T1', `T2 location ${location.key} needs a T1 parent.`);
        if (tier === 'T3') check(parent && ['T2', 'T3'].includes(tiers.get(parent.key)), `T3 location ${location.key} needs a T2 or T3 parent.`);
    }
    const visiting = new Set(), visited = new Set();
    const visit = key => {
        if (visited.has(key)) return;
        check(!visiting.has(key), `Circular location or map-host reference at ${key}.`);
        const location = locations.get(key);
        check(location, `Missing location ${key}.`);
        visiting.add(key);
        if (location.parentKey) visit(location.parentKey);
        if (location.map?.hostKey) visit(location.map.hostKey);
        visiting.delete(key);
        visited.add(key);
    };
    for (const key of locations.keys()) visit(key);
    for (const location of locations.values()) {
        if (!location.map) continue;
        if (location.map.hostKey) {
            const host = locations.get(location.map.hostKey);
            check(host?.map, `Map host ${location.map.hostKey} has no local map.`);
            if (location.map.hostAreaId) check(locationAreas(host).has(location.map.hostAreaId),
                `Map ${location.key} references missing host area ${location.map.hostAreaId}.`);
        }
        if (location.map.hostAreaId != null) text(location.map.hostAreaId, 'Invalid map host area.', { maximum: 128 });
    }
    for (const route of world.geography.routes || []) {
        for (const side of ['from', 'to']) {
            const areaId = route[`${side}AreaId`];
            if (!areaId) continue;
            const endpoint = locations.get(route[side]);
            check(endpoint?.map && locationAreas(endpoint).has(areaId),
                `Route ${route.id} references missing ${side} area ${areaId}.`);
        }
    }
    for (const item of world.simulation.map.mapEvolutionJourneys || []) {
        const from = locations.get(item.fromSiteId), to = locations.get(item.toSiteId);
        if ((item.status === undefined || item.status === 'in_transit') && !to?.map) {
            check(false, `Journey ${item.id} has an in-transit destination without a local map.`);
        }
        const allowedAreas = new Set();
        const allowedAssets = new Set();
        const addMap = location => {
            for (const id of locationAreas(location)) allowedAreas.add(id);
            for (const id of locationAssets(location)) allowedAssets.add(id);
        };
        addMap(from);
        if (item.connectionKind === 'gateway' || item.status !== 'in_transit') addMap(to);
        const entryAreas = new Set(allowedAreas);
        for (const id of locationAreas(to)) entryAreas.add(id);
        if (item.entryAreaId) check(entryAreas.has(item.entryAreaId),
            `Journey ${item.id} references missing entry area ${item.entryAreaId}.`);
        const payloadAssets = [];
        const payloadIds = new Set();
        const collect = value => {
            if (Array.isArray(value)) { for (const item of value) collect(item); return; }
            if (!value || typeof value !== 'object') return;
            if (value.id) payloadIds.add(value.id);
            if (value.id || value.name || value.kind) payloadAssets.push(value);
            collect(value.cargo);
            collect(value.passengers);
        };
        collect(item.payload?.carrier);
        collect(item.payload?.cargo);
        collect(item.payload?.passengers);
        for (const asset of payloadAssets) {
            if (asset.location == null) continue;
            text(asset.location, `Journey ${item.id} has an invalid payload location.`, { maximum: 128 });
            check(payloadIds.has(asset.location) || allowedAreas.has(asset.location) || allowedAssets.has(asset.location),
                `Journey ${item.id} payload ${asset.id || asset.name || '(unnamed)'} references a missing location.`);
        }
    }
}

/** Older packages may omit links. Preserve stale IDs for diagnosis without guessing a destination. */
export function auditWorldLibraryEntrances(world) {
    return world.locations.flatMap(location => {
        const map = location.map;
        if (!map?.hostKey) return [];
        const id = map.document.entranceAreaId;
        if (!id) return [`Map ${location.key} has no entrance area ID.`];
        if (!locationAreas(location).has(id)) return [`Map ${location.key} references missing entrance area ${id}.`];
        return [];
    });
}

function simulation(value, locations, routes) {
    object(value, 'World simulation state is required.');
    for (const key of Object.keys(value)) check(['clock', 'scheduler', 'map', 'campaignConfig'].includes(key),
        `Unsupported world simulation field ${key}.`);
    for (const component of ['clock', 'scheduler', 'map', 'campaignConfig']) {
        check(Object.hasOwn(value, component), `World simulation requires ${component} state.`);
    }
    object(value.clock, 'World clock is required.');
    text(value.clock.label, 'World clock needs a label.', { maximum: 80 });
    check(Number.isSafeInteger(value.clock.minutes) && value.clock.minutes >= 0, 'World clock minutes must be non-negative.');
    check(parseWorldLibraryClock(value.clock.label) === value.clock.minutes,
        'World clock label and absolute minutes must agree.');
    for (const component of ['scheduler', 'map', 'campaignConfig']) object(value[component], `Invalid ${component} state.`);
    for (const key of Object.keys(value.scheduler)) check(LIBRARY_SCHEDULER_FIELDS.has(key),
        `Unsupported world scheduler field ${key}.`);
    if (value.scheduler.mapEvolutionTickScope === 'active') {
        unsafeReference('An active-site evolution scope depends on a loaded chat.', { field: 'mapEvolutionTickScope' });
    }
    for (const key of Object.keys(value.map)) check(LIBRARY_MAP_FIELDS.has(key), `Unsupported world map state field ${key}.`);
    for (const key of Object.keys(value.campaignConfig)) check(LIBRARY_CAMPAIGN_CONFIG_FIELDS.has(key),
        `Unsupported world campaign configuration field ${key}.`);
    if (value.campaignConfig.syspromptModules != null) {
        object(value.campaignConfig.syspromptModules, 'World prompt modules must be an object.');
        for (const key of Object.keys(value.campaignConfig.syspromptModules)) check(LIBRARY_SYS_PROMPT_MODULES.has(key),
            `Unsupported world prompt module ${key}.`);
    }
    for (const key of ['mapEvolutionJourneys', 'mapEvolutionSelectedSiteIds']) {
        check(Object.hasOwn(value.map, key), `World map state requires ${key}.`);
    }
    list(value.map.mapEvolutionJourneys, 'Invalid journey state.', 512);
    list(value.map.mapEvolutionSelectedSiteIds, 'Invalid selected-site state.', 4096);
    for (const id of value.map.mapEvolutionSelectedSiteIds) {
        text(id, 'Invalid selected site ID.', { maximum: 256 });
        check(locations.has(id), `Selected site ${id} is not a world location.`);
    }
    for (const field of ['mapEvolutionLastFiredBySite', 'mapEvolutionNextDueBySite', 'mapEvolutionIntervalHoursBySite']) {
        const records = value.scheduler[field];
        if (records === undefined) continue;
        object(records, `Invalid ${field} state.`);
        for (const id of Object.keys(records)) check(locations.has(id), `${field} references unknown site ${id}.`);
    }
    const instructions = value.campaignConfig.worldInstructions;
    if (instructions !== undefined) {
        object(instructions, 'World instructions must be an object.');
        if (instructions.sites !== undefined) {
            object(instructions.sites, 'World instruction sites must be an object.');
            for (const id of Object.keys(instructions.sites)) check(locations.has(id), `World instructions reference unknown site ${id}.`);
        }
    }
    const journeyIds = new Set();
    for (const item of value.map.mapEvolutionJourneys) {
        journey(item);
        const normalizedId = item.id.trim();
        check(!journeyIds.has(normalizedId), `Duplicate journey ID ${normalizedId}.`);
        journeyIds.add(normalizedId);
        check(locations.has(item.fromSiteId) && locations.has(item.toSiteId), `Journey ${item.id} has an unknown endpoint.`);
        if (item.connectionKind !== 'gateway') {
            const route = routes.get(item.routeId);
            check(route, `Journey ${item.id} has an unknown route.`);
            const matchesRoute = (route.from === item.fromSiteId && route.to === item.toSiteId)
                || (route.to === item.fromSiteId && route.from === item.toSiteId);
            check(matchesRoute, `Journey ${item.id} route ${item.routeId} does not connect its endpoints.`);
        } else {
            check(typeof item.routeId === 'string' && item.routeId.startsWith('gateway:'),
                `Journey ${item.id} has an invalid gateway.`);
            const childKey = item.routeId.slice('gateway:'.length);
            const child = childKey ? locations.get(childKey) : null;
            const hostKey = child?.map?.hostKey;
            const host = hostKey ? locations.get(hostKey) : null;
            check(Boolean(child?.map && host?.map), `Journey ${item.id} has an unknown gateway.`);
            const matchesGateway = (hostKey === item.fromSiteId && childKey === item.toSiteId)
                || (childKey === item.fromSiteId && hostKey === item.toSiteId);
            check(matchesGateway, `Journey ${item.id} gateway ${item.routeId} does not connect its endpoints.`);
        }
    }
    check(!Object.hasOwn(value, 'tracker') && !Object.hasOwn(value, 'messages') && !Object.hasOwn(value, 'quests'),
        'Campaign, party, message and quest state cannot be stored in a world library.');
}

/** Validate a complete, authoritative world-library transfer without normalizing its contents. */
export function validateWorldLibraryPackage(input) {
    const serialized = JSON.stringify(input);
    check(serialized && serialized.length <= MAX_PACKAGE_CHARS, 'World library packages are limited to 8 million characters.');
    const world = JSON.parse(serialized);
    object(world, 'Expected a world library package.');
    assertCleanLibraryBoundary(world);
    const allowed = ['format', 'version', 'id', 'revision', 'title', 'createdAt', 'updatedAt', 'geography', 'locations', 'simulation'];
    for (const key of Object.keys(world)) check(allowed.includes(key), `Unsupported world library field ${key}.`);
    check(world.format === WORLD_LIBRARY_FORMAT && world.version === WORLD_LIBRARY_VERSION,
        `Expected ${WORLD_LIBRARY_FORMAT} version ${WORLD_LIBRARY_VERSION}.`);
    check(UUID.test(world.id), 'World library ID must be a UUID.');
    check(Number.isSafeInteger(world.revision) && world.revision > 0, 'World library revision must be positive.');
    text(world.title, 'World title is required.', { maximum: 120 });
    for (const key of ['createdAt', 'updatedAt']) check(Number.isSafeInteger(world[key]) && world[key] >= 0, `Invalid ${key}.`);
    list(world.locations, 'World locations must be an array.');
    const locations = new Map();
    for (const location of world.locations) {
        object(location, 'Each location must be an object.');
        const allowedLocation = ['key', 'category', 'role', 'label', 'parentKey', 'keywords', 'fields', 'extra', 'map'];
        for (const key of Object.keys(location)) check(allowedLocation.includes(key), `Unsupported location field ${key}.`);
        text(location.key, 'Each location needs a source key.', { maximum: 128 });
        check(!locations.has(location.key), `Duplicate location key ${location.key}.`);
        check(location.category === 'LOC', 'World library locations must be LOC entries.');
        text(location.label, 'Each location needs a label.', { maximum: 512 });
        check(location.parentKey === undefined || location.parentKey === null || typeof location.parentKey === 'string',
            'Invalid location parent key.');
        keywords(location.keywords ??= { primary: [], secondary: [] }, 'Invalid location keywords.');
        plainFields(location.fields ??= [], 'Invalid permanent fields.');
        object(location.extra ??= {}, 'Invalid location extensions.');
        for (const key of ['uid', 'comment', 'content', 'key', 'keysecondary', 'fields', 'id', 'publicId',
            'idPrefix', 'book', 'role', 'category', 'parentId', 'parent', 'map', 'mapDocument', 'revision']) {
            check(!Object.hasOwn(location.extra, key), `Location extra contains reserved field ${key}.`);
        }
        if (location.map != null) {
            object(location.map, 'Invalid stored map.');
            mapDocument(location.map.document);
            list(location.map.operationIds ??= [], 'Invalid map operation ledger.', 100);
            check(location.map.hostKey === undefined || location.map.hostKey === null || typeof location.map.hostKey === 'string',
                'Invalid map host key.');
        }
        locations.set(location.key, location);
    }
    for (const location of locations.values()) {
        if (location.parentKey != null) check(locations.has(location.parentKey), `Missing parent ${location.parentKey}.`);
        if (location.map?.hostKey != null) check(locations.has(location.map.hostKey), `Missing map host ${location.map.hostKey}.`);
    }
    const routes = geography(world.geography, new Set(locations.keys()));
    simulation(world.simulation, locations, routes);
    validateWorldReferences(world, locations);
    return world;
}

/**
 * Legacy scenario packages remain readable, but never enter the full-fidelity
 * library path implicitly. Callers must choose the compatibility installation explicitly.
 */
export function validateWorldTransfer(input) {
    if (input?.format === WORLD_LIBRARY_FORMAT) return { kind: 'library', world: validateWorldLibraryPackage(input) };
    if (input?.format === 'multihog-world' && input?.version === 1) {
        return { kind: 'scenario-v1', world: validateWorldPackage(input), compatibility: {
            simulationState: 'missing', message: 'Version 1 scenario packages do not contain full World Evolution or journey state.',
        } };
    }
    throw new TypeError('Expected a world library package or a version 1 multihog-world scenario package.');
}

/** Remap structured source keys while leaving prose and permanent field values verbatim. */
export function remapWorldLibraryReferences(value, mapping, { inText = false } = {}) {
    if (typeof value === 'string') {
        if (!inText) {
            if (mapping.has(value)) return mapping.get(value);
            if (value.startsWith('gateway:')) {
                const target = value.slice('gateway:'.length);
                if (mapping.has(target)) return `gateway:${mapping.get(target)}`;
            }
        }
        return value;
    }
    if (Array.isArray(value)) return value.map(item => remapWorldLibraryReferences(item, mapping, { inText }));
    if (!value || typeof value !== 'object') return value;
    const result = {};
    for (const [key, item] of Object.entries(value)) {
        const nextKey = !inText && mapping.has(key) ? mapping.get(key) : key;
        const textContext = inText || TEXT_KEYS.has(key.toLowerCase());
        result[nextKey] = remapWorldLibraryReferences(item, mapping, { inText: textContext });
    }
    return result;
}

const PARTY_KEYS = new Set(['party', 'partyId', 'player', 'playerId', 'playerCharacter', 'protagonist',
    'chatId', 'ownerChatId', 'escort', 'escorting']);
const DISCOVERY_KEYS = new Set(['playerMemory', 'playerKnowledge', 'learned', 'discovery', 'discoveredAt', 'discoveryProgress']);
const CAMPAIGN_KEYS = new Set(['currentMemo', 'partyTravel', 'quests', 'messages', 'chatMessages', 'narrator',
    'model', 'apiKey', 'executionLogs', 'sourceThreadIds']);
const PARTY_KEYS_BOUNDARY = boundarySet(PARTY_KEYS);
const DISCOVERY_KEYS_BOUNDARY = boundarySet(DISCOVERY_KEYS);
const CAMPAIGN_KEYS_BOUNDARY = boundarySet(CAMPAIGN_KEYS);

function boundaryValue(value, key) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    for (const [candidate, item] of Object.entries(value)) if (boundaryKey(candidate) === key) return item;
    return undefined;
}

function partyRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return value.id === 'party' || value.entityId === 'party' || value.entity_id === 'party'
        || String(value.kind || '').toUpperCase() === 'PARTY'
        || boundaryValue(value, 'player') === true || boundaryValue(value, 'isplayer') === true
        || Boolean(boundaryValue(value, 'partyid') || boundaryValue(value, 'playerid')
            || boundaryValue(value, 'playercharacter') || boundaryValue(value, 'protagonist'));
}

function hasPartyReference(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return Object.entries(value).some(([key, item]) => PARTY_KEYS_BOUNDARY.has(boundaryKey(key)) && item !== false && item != null && item !== '')
        || partyRecord(value);
}

function containsPartyState(value) {
    if (partyRecord(value)) return true;
    if (Array.isArray(value)) return value.some(containsPartyState);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, item]) => (PARTY_KEYS_BOUNDARY.has(boundaryKey(key)) && item !== false && item != null && item !== '')
        || containsPartyState(item));
}

function partyLocation(value, sourceChatId, locationIds = new Set(), partyAssetIds = new Set()) {
    const label = String(value ?? '').trim().toLowerCase();
    if (sourceChatId && String(value) === String(sourceChatId)) return true;
    // IDs are identifiers, not display labels. A world-owned area or asset
    // named "player" is valid and must never be treated as the player party.
    if (locationIds.has(value) && !partyAssetIds.has(value)) return false;
    return !label || ['party', '[party]', '[open]', 'player', 'player party'].includes(label);
}

function unsafeReference(message, details) {
    const error = new TypeError(message);
    error.code = 'UNSAFE_WORLD_REFERENCE';
    error.details = details;
    throw error;
}

function stripParty(value, { campaign = false } = {}) {
    if (Array.isArray(value)) return value.map(item => stripParty(item, { campaign }));
    if (!value || typeof value !== 'object') return value;
    const result = {};
    for (const [key, item] of Object.entries(value)) {
        const normalized = boundaryKey(key);
        if (PARTY_KEYS_BOUNDARY.has(normalized) || DISCOVERY_KEYS_BOUNDARY.has(normalized)
            || (campaign && CAMPAIGN_KEYS_BOUNDARY.has(normalized))) continue;
        result[key] = stripParty(item, { campaign });
    }
    return result;
}

function resetKnowledge(value) {
    if (Array.isArray(value)) {
        for (const item of value) resetKnowledge(item);
        return value;
    }
    if (!value || typeof value !== 'object') return value;
    if (typeof value.knowledge === 'string' && (value.kind || value.id || value.name)) value.knowledge = 'UNREVEALED';
    for (const item of Object.values(value)) resetKnowledge(item);
    return value;
}

function sanitizeMap(document, sourceChatId, { preserveKnowledge = false } = {}) {
    const original = structuredClone(document);
    const result = stripParty(structuredClone(document), { campaign: true });
    delete result.playerMemory;
    const areaIds = new Set((result.areas || []).map(area => area.id));
    const originalAssets = new Map((original.assets || []).map(asset => [asset.id, asset]));
    const partyAssetIds = new Set((original.assets || []).filter(partyRecord).map(asset => asset.id));
    const locationIds = new Set([...areaIds, ...(original.assets || []).map(asset => asset.id)]);
    for (const area of result.areas || []) area.knowledge = 'UNREVEALED';
    for (const asset of result.assets || []) {
        const source = originalAssets.get(asset.id) || asset;
        if (partyRecord(source)) continue;
        const escorted = hasPartyReference(source);
        const partyPosition = partyLocation(source.location, sourceChatId, locationIds, partyAssetIds);
        if ((escorted || partyPosition) && source.location != null) {
            const currentIsWorldLocation = !partyPosition && locationIds.has(source.location) && !partyAssetIds.has(source.location);
            const fallback = currentIsWorldLocation ? source.location : source.last_location;
            if (!locationIds.has(fallback) || partyAssetIds.has(fallback)) {
                unsafeReference(`Cannot detach world asset ${asset.id || asset.name || '(unnamed)'} without a world-owned location.`,
                    { assetId: asset.id || null, location: source.location });
            }
            asset.location = fallback;
        } else if (escorted && source.location == null && !['REMOVED', 'LEFT'].includes(String(source.state || '').toUpperCase())) {
            unsafeReference(`Cannot detach world asset ${asset.id || asset.name || '(unnamed)'} without a world-owned location.`,
                { assetId: asset.id || null, location: source.location });
        }
        asset.knowledge = 'UNREVEALED';
    }
    result.assets = (result.assets || []).filter(asset => !partyAssetIds.has(asset.id));
    const remainingIds = new Set([...areaIds, ...result.assets.map(asset => asset.id)]);
    for (const asset of result.assets) {
        if (asset.location != null && (!remainingIds.has(asset.location) || partyAssetIds.has(asset.location))) {
            unsafeReference(`World asset ${asset.id} references a party or missing location.`,
                { assetId: asset.id, location: asset.location });
        }
    }
    return preserveKnowledge ? result : resetKnowledge(result);
}

function sanitizeGeography(geography, { preserveKnowledge = false } = {}) {
    const result = stripParty(structuredClone(geography));
    for (const record of [...Object.values(result.territories || {}), ...Object.values(result.sites || {})]) {
        if (partyRecord(record)) unsafeReference('A party record cannot be a world geography record.', { record: record.id || null });
        if (!preserveKnowledge && record && typeof record === 'object') record.state = 'hidden';
    }
    if (!preserveKnowledge) {
        for (const route of result.routes || []) {
            route.known = false;
            delete route.learned;
        }
    }
    return result;
}

function sanitizeSimulation(simulation, { preserveKnowledge = false } = {}) {
    const original = structuredClone(simulation);
    const result = stripParty(structuredClone(simulation), { campaign: true });
    const journeys = [];
    const originalJourneys = original.map?.mapEvolutionJourneys || [];
    for (const [index, journey] of (result.map?.mapEvolutionJourneys || []).entries()) {
        const source = originalJourneys[index] || journey;
        if (containsPartyState(source.payload) || partyRecord(source)) {
            if (source.status === 'in_transit' || source.payload?.carrier || source.payload?.cargo) {
                unsafeReference(`Journey ${source.id || index} depends on party or player state.`, { journeyId: source.id || null });
            }
            continue;
        }
        if (!preserveKnowledge) resetKnowledge(journey.payload);
        journeys.push(journey);
    }
    if (result.map) result.map.mapEvolutionJourneys = journeys;
    if (result.campaignConfig) {
        delete result.campaignConfig.lorebookScopeId;
        if (result.campaignConfig.syspromptModules) {
            result.campaignConfig.syspromptModules = Object.fromEntries(
                ['world_maps', 'dungeon_reality_and_hidden_mapping']
                    .filter(key => result.campaignConfig.syspromptModules[key] !== undefined)
                    .map(key => [key, result.campaignConfig.syspromptModules[key]]),
            );
        }
    }
    return result;
}

/** Apply the library boundary's player/party exclusion policy to an exported or imported package. */
export function sanitizeWorldLibraryPackage(input, { sourceChatId = '', preserveKnowledge = false } = {}) {
    const world = structuredClone(input);
    world.geography = sanitizeGeography(world.geography, { preserveKnowledge });
    world.simulation = sanitizeSimulation(world.simulation, { preserveKnowledge });
    for (const location of world.locations || []) {
        location.extra = stripParty(location.extra || {});
        if (location.extra.extensions) delete location.extra.extensions.multihogStableId;
        if (location.map) location.map.document = sanitizeMap(location.map.document, sourceChatId, { preserveKnowledge });
    }
    return world;
}

export function worldLibrarySummary(world) {
    return {
        id: world.id,
        title: world.title,
        revision: world.revision,
        locations: world.locations.length,
        maps: world.locations.filter(location => location.map).length,
        routes: world.geography.routes.length,
        journeys: world.simulation.map.mapEvolutionJourneys.length,
        clock: world.simulation.clock.label,
    };
}

/**
 * Convert a multihog-world-library v1 package into chart data consumable by mountWorldChart.
 */
export function worldLibraryChart(pkg) {
    const locations = new Map((pkg?.locations || []).map(location => [location.key, location]));
    const territories = Object.entries(pkg?.geography?.territories || {}).map(([id, row]) => {
        const location = locations.get(id);
        return {
            id,
            label: location?.label || id,
            x: Number(row?.x) || 0,
            y: Number(row?.y) || 0,
            radius: Number(row?.radius) || 30,
            state: row?.state || 'known',
        };
    });
    const territoriesById = new Map(territories.map(territory => [territory.id, territory]));
    const sites = Object.entries(pkg?.geography?.sites || {}).map(([id, row]) => {
        const location = locations.get(id);
        const parentKey = location?.parentKey || null;
        const parentTerritory = parentKey ? territoriesById.get(parentKey) : null;
        return {
            id,
            label: location?.label || id,
            x: Number(row?.x) || 0,
            y: Number(row?.y) || 0,
            state: row?.state || 'known',
            hasMap: Boolean(location?.map),
            territories: parentTerritory ? [parentTerritory] : [],
        };
    });
    const routes = (pkg?.geography?.routes || []).map(route => ({ ...route }));
    return { territories, sites, routes };
}

function clampInstructionText(value, limit = 8000) {
    const textValue = String(value ?? '').trim();
    return textValue.length > limit ? textValue.slice(0, limit).trimEnd() : textValue;
}

/**
 * Convert a validated v1 scenario package (e.g. SALT_BELOW or buildGeneratedWorld output)
 * into a full multihog-world-library v1 package suitable for import, preview, and simulation.
 */
export function scenarioPackageToLibraryWorld(scenarioPackage, { id, worldId, now = Date.now() } = {}) {
    const world = validateWorldPackage(scenarioPackage);
    const chart = packageChart(world);
    const locations = [];
    const territories = {};
    const placedSites = {};
    const siteInstructions = {};

    const regionKeys = chart.territories.map((region, index) => {
        const key = `region-${index + 1}`;
        locations.push({
            key,
            category: 'LOC',
            role: 'lore',
            label: region.label,
            parentKey: null,
            keywords: { primary: [region.label], secondary: [] },
            fields: [{ key: 'Overview', value: clampInstructionText(world.premise || region.label) }],
            extra: { extensions: { locationTier: 'T1' } },
            map: null,
        });
        territories[key] = {
            x: region.x,
            y: region.y,
            radius: region.radius,
            unit: 'km',
            state: index === 0 ? 'visited' : 'known',
        };
        return key;
    });

    const chartSitesById = new Map(chart.sites.map(site => [site.id, site]));
    for (const site of world.sites) {
        const regionIndex = Number.isInteger(site.region) ? site.region : 0;
        const parentKey = regionKeys[regionIndex] || regionKeys[0];
        const point = chartSitesById.get(site.id);
        const overview = clampInstructionText(site.premise || site.name);
        const mapDoc = site.map ? normalizeDungeonMapDocument(site.map, site.name) : null;
        locations.push({
            key: site.id,
            category: 'LOC',
            role: 'lore',
            label: site.name,
            parentKey,
            keywords: { primary: [site.name], secondary: [] },
            fields: [{ key: 'Overview', value: overview }],
            extra: { extensions: { locationTier: 'T2' } },
            map: mapDoc ? { document: mapDoc, operationIds: [], hostKey: null, hostAreaId: null } : null,
        });
        placedSites[site.id] = {
            x: Number(point?.x) || 0,
            y: Number(point?.y) || 0,
            state: site.state || 'hidden',
        };
        const guidance = {};
        for (const field of ['premise', 'architect', 'updater', 'evolution']) {
            if (typeof site[field] === 'string' && site[field].trim()) {
                guidance[field] = clampInstructionText(site[field]);
            }
        }
        if (Object.keys(guidance).length) siteInstructions[site.id] = guidance;
    }

    const routes = world.routes.map((route, index) => ({
        id: `route-${index + 1}`,
        from: route.from,
        to: route.to,
        name: route.name,
        distance: route.km,
        known: Boolean(route.known),
        bends: Array.isArray(route.bends) ? structuredClone(route.bends) : [],
        ...(route.fromAreaId ? { fromAreaId: route.fromAreaId } : {}),
        ...(route.toAreaId ? { toAreaId: route.toAreaId } : {}),
    }));

    const nameById = new Map([
        ...world.sites.map(site => [site.id, site.name]),
        ...world.lore.map(entry => [entry.id, entry.name]),
    ]);
    const loreLines = world.lore.map(entry => `- ${entry.category}: ${entry.name} — ${entry.text}`);
    const relationLines = world.relationships.map(rel =>
        `- ${nameById.get(rel.from) || rel.from} → ${nameById.get(rel.to) || rel.to}: ${rel.text}`);
    const campaign = clampInstructionText([
        world.premise,
        world.campaign,
        loreLines.length ? `Lore:\n${loreLines.join('\n')}` : '',
        relationLines.length ? `Relationships:\n${relationLines.join('\n')}` : '',
    ].filter(Boolean).join('\n\n'));

    const clockLabel = world.time || 'Day 1, 08:00';
    const clockMinutes = parseWorldLibraryClock(clockLabel);
    check(clockMinutes !== null, 'Invalid starting time.');

    return validateWorldLibraryPackage({
        format: WORLD_LIBRARY_FORMAT,
        version: WORLD_LIBRARY_VERSION,
        id: id || generateUuid(),
        revision: 1,
        title: world.title,
        createdAt: now,
        updatedAt: now,
        geography: {
            worldId: worldId || generateUuid(),
            initialized: true,
            territories,
            sites: placedSites,
            routes,
        },
        locations,
        simulation: {
            clock: { label: clockLabel, minutes: clockMinutes },
            scheduler: {
                mapEvolutionEnabled: true,
                mapEvolutionIntervalHours: world.settings?.intervalHours || 8,
                mapEvolutionTickScope: 'all',
                mapEvolutionTickCount: 1,
            },
            map: {
                mapEvolutionJourneys: [],
                mapEvolutionSelectedSiteIds: [],
            },
            campaignConfig: {
                worldInstructions: { campaign, sites: siteInstructions },
                syspromptModules: { world_maps: true, dungeon_reality_and_hidden_mapping: true },
            },
        },
    });
}

export const DIABLO_BOOTLEG_TITLE = 'The Cathedral of Ash (Diablo Bootleg)';

/**
 * Build a validated multihog-world-library package inspired by Diablo:
 * two villages with two nested dungeon sublevels below Tristram (3 mapped levels deep,
 * matching the server's MAX_HOSTED_MAP_DEPTH limit).
 */
export function buildDiabloBootlegWorld({ id, worldId, title = DIABLO_BOOTLEG_TITLE, now = Date.now() } = {}) {
    const cleanTitle = String(title || DIABLO_BOOTLEG_TITLE).trim();
    const room = (roomId, name, geometry, edges, knowledge = 'UNREVEALED') => ({
        id: roomId,
        name,
        geometry: [geometry],
        knowledge,
        connections: edges.map(to => typeof to === 'string' ? { to, state: 'OPEN', detail: '' } : to),
    });
    const lock = (to, detail) => ({ to, state: 'LOCKED', detail });
    const makeLocation = ({ key, label, parentKey, tier, overview, mapDoc, hostKey = null, hostAreaId = null }) => ({
        key,
        category: 'LOC',
        role: 'lore',
        label,
        parentKey,
        keywords: { primary: [label], secondary: [] },
        fields: [{ key: 'Overview', value: clampInstructionText(overview) }],
        extra: { extensions: { locationTier: tier } },
        map: mapDoc
            ? { document: normalizeDungeonMapDocument(mapDoc, label), operationIds: [], hostKey, hostAreaId }
            : null,
    });

    const locations = [
        makeLocation({
            key: 'khanduras',
            label: 'Khanduras',
            parentKey: null,
            tier: 'T1',
            overview: 'The Grain Road runs east from Hearthwick to starving Tristram beneath a blackened cathedral. Beneath its nave, two nested depths descend toward fire and ruin.',
        }),
        makeLocation({
            key: 'tristram',
            label: 'Tristram',
            parentKey: 'khanduras',
            tier: 'T2',
            overview: 'A weathered village huddled around a dry square and stone bridge beneath the cathedral hill. Townsfolk shelter survivors, mend iron, sell supplies, and refuse to enter the cellar stairs after dusk.',
            mapDoc: {
                version: 3,
                kind: 'SETTLEMENT',
                site: 'Tristram',
                areas: [
                    room('square', 'Village Square', 'A notice by the dry well offers coin for escorts to bring grain from Hearthwick.', ['smith', 'chapel', 'inn', 'cathedral-steps', 'stone-bridge'], 'VISITED'),
                    room('stone-bridge', 'Stone Bridge', 'The Grain Road crosses this narrow span west to Hearthwick. An empty tollhouse overlooks the fordless gorge.', ['square'], 'DISCOVERED'),
                    room('smith', 'Griswold’s Smithy', 'Open hearth smoke drifts over anvil, tongs, and racks of iron blades.', ['square'], 'DISCOVERED'),
                    room('chapel', 'Pepin’s Chapel', 'Herbal drying racks and splinted pallets line a small whitewashed hall.', ['square'], 'DISCOVERED'),
                    room('inn', 'Rising Sun Tavern', 'A warm common room with shuttered windows and sturdy oak tables.', ['square'], 'DISCOVERED'),
                    room('cathedral-steps', 'Cathedral Approach', 'Mossy stone steps climb past iron gates to the gaping doorway descending below.', ['square'], 'DISCOVERED'),
                ],
                assets: [
                    { id: 'cain', kind: 'CREATURE', name: 'Deckard Cain', location: 'square', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: aging scholar who reads cursed relics and remembers the old monastery’s seals.', behavior: 'Studies relics brought back from the depths and shares lore about the cathedral’s history. Never fights.' },
                    { id: 'griswold', kind: 'CREATURE', name: 'Griswold', location: 'smith', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: broad-shouldered blacksmith who repairs iron gear and sells honest weapons.', behavior: 'Repairs and sells gear. Refuses to venture below the cathedral steps.' },
                    { id: 'pepin', kind: 'CREATURE', name: 'Pepin', location: 'chapel', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: kindly healer brewing bitter tonics and tending wounds from the depths.', behavior: 'Tends the wounded and sells healing tonics. Will not abandon his chapel.' },
                    { id: 'ogden', kind: 'CREATURE', name: 'Ogden', location: 'inn', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: tavernkeeper hoarding dry grain, tallow candles, and rumors from frightened travelers.', behavior: 'Sells provisions and rumors. Tracks village food stores anxiously.' },
                    { id: 'cathedral-gateway', kind: 'SUBDUNGEON', name: 'Depth 1 — Cathedral & Catacombs', location: 'cathedral-steps', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'The cathedral doors open into the Desecrated Nave.' },
                    { id: 'wirt', kind: 'CREATURE', name: 'Wirt', location: 'cathedral-steps', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: peg-legged young smuggler hawking questionable curios beside the broken fence.', behavior: 'Hawks curios and gossip. Runs errands between Tristram and Hearthwick for coin.' },
                    { id: 'supplies', kind: 'OBJECT', name: 'Village provisions', location: 'inn', state: 'INTACT', knowledge: 'KNOWN', count: 16, partyReserve: true, detail: 'Torches, lamp oil, clean bandages, and dry rations kept for delvers. Ogden reserves these for expeditions; resting parties and survivors draw from the same stock.' },
                    { id: 'recruit-warrior', kind: 'CREATURE', name: 'Seraphine "Sera" Vale', location: 'inn', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Soldier-tier recruit (frontline warrior): scarred sellsword in dented half-plate carrying a notched longsword and kite shield. Former cathedral guard who fled when the doors opened.', behavior: 'Drinks at the Rising Sun, drilling alone with her sword. Joins immediately when offered honest terms and a place in the front line — respects courage, despises recklessness, and will leave if the party retreats from every fight. Pursues her own patrols of the Grain Road when unrecruited.' },
                    { id: 'recruit-rogue', kind: 'CREATURE', name: 'Filament "Fil" Quickfinger', location: 'square', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier recruit (ranged skirmisher): wiry young cutpurse with a shortbow, throwing knives, and lockpicks sewn into a patched cloak. Grew up in Tristram’s gutters.', behavior: 'Pickpockets tourists and runs messages for coin. Joins immediately when offered a share of relics — knows every crawlspace in the village but vanishes if things turn truly deadly. Secretly feeds his younger siblings.' },
                    { id: 'recruit-caster', kind: 'CREATURE', name: 'Odessa Blackwood', location: 'chapel', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Soldier-tier recruit (arcane spellcaster): sharp-eyed hedge witch in travel-stained robes with a focus crystal and a grimoire chained to her wrist. Studied under Deckard Cain before the cathedral fell.', behavior: 'Argues with Cain about old texts and experiments with cantrips in the chapel yard. Joins immediately when told the party is heading to the Sunken Library — she seeks the Bound Grimoire to finish her master’s work.' },
                    { id: 'recruit-healer', kind: 'CREATURE', name: 'Brother Aldric', location: 'chapel', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Soldier-tier recruit (healer/cleric): broad, gentle priest in dusty vestments carrying a steel holy symbol and a healer’s kit. Pepin’s former apprentice.', behavior: 'Assists Pepin with the wounded and says quiet prayers for the dead. Joins immediately when asked — tormented by guilt over survivors he could not save, he places himself between danger and the weakest member of any party.' },
                ],
            },
        }),
        makeLocation({
            key: 'cathedral',
            label: 'Depth 1 — Cathedral & Catacombs',
            parentKey: 'tristram',
            tier: 'T3',
            hostKey: 'tristram',
            hostAreaId: 'cathedral-steps',
            overview: 'Upper dungeon sublevel beneath Tristram: desecrated nave, butcher’s chamber, royal tomb, and bone-lined catacombs leading down toward molten rock.',
            mapDoc: {
                version: 3,
                kind: 'DUNGEON',
                site: 'Depth 1 — Cathedral & Catacombs',
                entranceAreaId: 'nave',
                areas: [
                    room('nave', 'Desecrated Nave', 'Ash and wax coat toppled oak pews beneath cracked stained glass.', ['vestry', lock('butcher-lair', 'Heavy oak door smeared with dried blood and hung with butcher hooks.'), 'skeleton-tomb', 'catacombs']),
                    room('vestry', 'Ruined Vestry', 'Torn vestments and overturned reliquaries litter the dust.', ['nave']),
                    room('butcher-lair', 'The Butcher’s Chamber', 'Iron hooks rattle over a stone slab slick with fresh gore.', [lock('nave', 'Heavy oak door barred from within.')]),
                    room('skeleton-tomb', 'Tomb of the Old King', 'A crownless sarcophagus stands ringed by toppled braziers.', ['nave']),
                    room('catacombs', 'Bone-Lined Catacombs', 'Low brick arches packed with yellowed skulls wind past blind alcoves.', ['nave', 'library', 'hell-stair']),
                    room('library', 'Sunken Library', 'Rotting grimoires and brass astrolabes circle a cracked lectern.', ['catacombs']),
                    room('hell-stair', 'Fissure to the Depths', 'Warm sulfurous air rises up obsidian-ribbed steps descending into volcanic dark.', ['catacombs']),
                ],
                assets: [
                    { id: 'butcher', kind: 'CREATURE', name: 'The Butcher', location: 'butcher-lair', state: 'ACTIVE', knowledge: 'UNREVEALED', is_champion: true, detail: 'Elite-tier champion: hulking aproned demon wielding a blood-caked cleaver. A mini-boss that guards the butcher’s chamber.', behavior: 'Hunts intruders once his door opens. Drags bodies to his slab. Will pursue fleeing delvers into the nave if the door stays open.' },
                    { id: 'skeleton-king', kind: 'CREATURE', name: 'King Leoric', location: 'skeleton-tomb', state: 'DORMANT', knowledge: 'UNREVEALED', is_champion: true, detail: 'Elite-tier champion: towering skeletal monarch crowned in rusted iron. Wakes only if his tomb is disturbed.', behavior: 'Remains dormant until his sarcophagus is opened or desecrated. Commands any undead in the cathedral once awakened.' },
                    { id: 'fallen-pack', kind: 'CREATURE', name: 'Fallen Ones', location: 'vestry', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 4, detail: 'Minion-tier vermin: small crimson-skinned scavengers that shriek and scatter when one falls. Dangerous only in numbers.', behavior: 'Scavenge for scraps in the vestry. Flee toward the catacombs when threatened. Reproduce slowly if left uncontested.' },
                    { id: 'fissure-gateway', kind: 'SUBDUNGEON', name: 'Depth 2 — Caves & Hellscape', location: 'hell-stair', state: 'ACTIVE', knowledge: 'UNREVEALED', detail: 'The fissure descends to the Magma Throat.' },
                    { id: 'risen-dead', kind: 'CREATURE', name: 'Risen Dead', location: 'nave', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 3, detail: 'Soldier-tier undead: shambling corpses raised from the cathedral graveyard, clothed in rotted parish vestments. Slow but relentless.', behavior: 'Shamble toward the nearest warmth or sound. Claw at doors. Reinforce from the graveyard only if the nave stays contested.' },
                    { id: 'goatmen', kind: 'CREATURE', name: 'Goatmen Warband', location: 'catacombs', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 4, detail: 'Soldier-tier raiders: horned warriors armed with crude halberds and round shields. Organized and aggressive.', behavior: 'Patrol the catacombs in formation. Reinforce contested halls using only surviving fighters. Will pursue intruders toward the nave.' },
                    { id: 'bone-archers', kind: 'CREATURE', name: 'Skeleton Archers', location: 'catacombs', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 3, detail: 'Soldier-tier undead: disciplined dead archers firing from behind bone pillars. Fragile in melee.', behavior: 'Hold positions behind cover and fire at range. Fall back toward the hell-stair if overwhelmed.' },
                    { id: 'grimoire', kind: 'OBJECT', name: 'Bound Grimoire', location: 'library', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'An ash-edged volume describing seals holding back the deeper dark.' },
                ],
            },
        }),
        makeLocation({
            key: 'hell',
            label: 'Depth 2 — Caves & Hellscape',
            parentKey: 'cathedral',
            tier: 'T3',
            hostKey: 'cathedral',
            hostAreaId: 'hell-stair',
            overview: 'Deepest dungeon sublevel: molten basalt bridges, cursed anvil forge, blood aisles, ritual levers, and the inner sanctum of the Lord of Terror.',
            mapDoc: {
                version: 3,
                kind: 'DUNGEON',
                site: 'Depth 2 — Caves & Hellscape',
                entranceAreaId: 'magma-throat',
                areas: [
                    room('magma-throat', 'Magma Throat', 'Blistering updrafts wash across stepping stones above glowing cracks.', ['lava-bridge']),
                    room('lava-bridge', 'Bridge of Cinders', 'A narrow stone arch spans a slow river of molten slag.', ['magma-throat', 'anvil-forge', 'blood-aisle']),
                    room('anvil-forge', 'Anvil of Fury', 'A blackened iron anvil rests intact amid cold slag and hammered chains.', ['lava-bridge']),
                    room('blood-aisle', 'Blood Aisle', 'Chained braziers burn crimson along a causeway toward the seal chambers.', ['lava-bridge', 'lever-chambers', lock('inner-sanctum', 'Iron vault doors locked by two ritual levers in the flanking chambers.')]),
                    room('lever-chambers', 'Archbishop’s Reliquary', 'Shattered altars and crimson banners surround the seal levers.', ['blood-aisle']),
                    room('inner-sanctum', 'Inner Sanctum', 'A cavernous pentagram of molten glass anchors the Lord of Terror’s throne.', [lock('blood-aisle', 'Iron vault doors controlled from the reliquary levers.')]),
                ],
                assets: [
                    { id: 'viper-priests', kind: 'CREATURE', name: 'Viper Priests', location: 'lava-bridge', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 3, detail: 'Minion-tier casters: scaled cultists wielding jagged spears and fire-warding charms. Fragile if caught in melee.', behavior: 'Guard the bridge in rotation. Cast fire wards on allies and hurl spears from range. Retreat toward the blood aisle if the bridge is lost.' },
                    { id: 'lava-maw', kind: 'CREATURE', name: 'Lava Maw Pack', location: 'magma-throat', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 3, detail: 'Minion-tier beasts: magma-crusted predators emerging from glowing vents. Hunt in packs.', behavior: 'Ambush from vents and hunt across the stepping stones. Drawn to heat and movement. Will pursue across the bridge if pressed.' },
                    { id: 'anvil', kind: 'OBJECT', name: 'Anvil of Fury', location: 'anvil-forge', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Cursed forge-block capable of tempering demonic iron.' },
                    { id: 'lazarus', kind: 'CREATURE', name: 'Archbishop Lazarus', location: 'lever-chambers', state: 'ACTIVE', knowledge: 'UNREVEALED', is_champion: true, detail: 'Elite-tier champion: fallen prelate in tattered scarlet robes channeling hellfire. A major boss guarding the seal levers.', behavior: 'Channels hellfire from behind the altar. Commands the Crimson Advocates. Will not leave the reliquary unless the seals are broken.' },
                    { id: 'lord-of-terror', kind: 'CREATURE', name: 'The Lord of Terror', location: 'inner-sanctum', state: 'DORMANT', knowledge: 'UNREVEALED', is_champion: true, detail: 'Elite-tier champion: towering horned sovereign of fear bound until the sanctum seals break. The final boss of the campaign.', behavior: 'Remains bound until both reliquary levers are pulled. Then hunts the party across the entire hellscape. Commands all surviving demons.' },
                    { id: 'blood-knights', kind: 'CREATURE', name: 'Blood Knights', location: 'blood-aisle', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 3, detail: 'Soldier-tier sentinels: armored demonic warriors guarding the inner vault. Disciplined and relentless.', behavior: 'Hold the blood aisle in formation. Never retreat unless ordered. Reinforce from the inner sanctum if the vault is breached.' },
                    { id: 'advocates', kind: 'CREATURE', name: 'Crimson Advocates', location: 'lever-chambers', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 2, detail: 'Minion-tier casters: robed spellcasters tending the dark ritual seals. Fragile without Lazarus’s protection.', behavior: 'Tend the ritual seals and buff Lazarus. Flee or surrender if their archbishop falls.' },
                ],
            },
        }),
        makeLocation({
            key: 'hearthwick',
            label: 'Hearthwick',
            parentKey: 'khanduras',
            tier: 'T2',
            overview: 'Hearthwick grows the grain that feeds Tristram. The next wagon stands ready, but a bloodied teamster has begged the council to shut the road.',
            mapDoc: {
                version: 3,
                kind: 'SETTLEMENT',
                site: 'Hearthwick',
                areas: [
                    room('east-gate', 'East Gate', 'The Grain Road leaves the timber palisade for the Stone Bridge at Tristram.', ['market'], 'DISCOVERED'),
                    room('market', 'Market Green', 'The council meets under a bell beside the wagon scales.', ['east-gate', 'granary', 'shrine'], 'DISCOVERED'),
                    room('granary', 'Tithe Barn', 'Raised grain bins overlook the threshing floor and barley fields.', ['market']),
                    room('shrine', 'Harvest Shrine', 'Refugees sleep between bundles of dry rushes.', ['market']),
                ],
                assets: [
                    { id: 'mara', kind: 'CREATURE', name: 'Elder Mara', location: 'market', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: village elder who wants a quarantine. She promised Pepin she would take in the children first.', behavior: 'Argues for closing the Grain Road. Takes in refugee children. Will withhold council approval for wagon trips she considers too risky.' },
                    { id: 'osric', kind: 'CREATURE', name: 'Osric the Factor', location: 'granary', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: trade factor. Ogden owes him for two deliveries. He wants double payment or a share of recovered relics to risk another.', behavior: 'Drives a hard bargain for grain shipments. Records every debt. May refuse to release grain without payment or escort guarantees.' },
                    { id: 'bren', kind: 'CREATURE', name: 'Captain Bren', location: 'east-gate', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Soldier-tier militia captain: wants an armed expedition to the cathedral. His militia must also guard the gate and escort grain.', behavior: 'Drills militia at the gate. Will spare guards as escorts only if the cathedral threat is reduced. Respects proven delvers.' },
                    { id: 'ysel', kind: 'CREATURE', name: 'Sister Ysel', location: 'shrine', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: tends refugees yet urges burning Tristram before the corruption follows them home.', behavior: 'Tends refugees at the shrine. Preaches fire and quarantine. May sabotage grain shipments she believes spread corruption.' },
                    { id: 'tomas', kind: 'CREATURE', name: 'Tomas the Miller', location: 'granary', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Minion-tier noncombatant: his daughter shelters with Pepin. He will drive the wagon himself to bring her home, even under quarantine.', behavior: 'Works the grain bins. Will drive the wagon himself if no one else will, prioritizing his daughter’s rescue over council politics.' },
                    { id: 'grain', kind: 'OBJECT', name: 'Grain reserves', location: 'granary', state: 'INTACT', knowledge: 'KNOWN', count: 24, detail: 'Sacks of meal for local families and trade. Each sack supplies one unit of village provisions.' },
                    { id: 'wagon', kind: 'OBJECT', name: 'Grain wagon', location: 'east-gate', state: 'INTACT', knowledge: 'KNOWN', count: 1, detail: 'Empty, hitched and ready for up to eight sacks. Needs a driver and an escort to reach Tristram.' },
                ],
            },
        }),
    ];

    const clockLabel = 'Day 1, 08:00';
    const clockMinutes = parseWorldLibraryClock(clockLabel);
    check(clockMinutes !== null, 'Invalid starting time.');

    return validateWorldLibraryPackage({
        format: WORLD_LIBRARY_FORMAT,
        version: WORLD_LIBRARY_VERSION,
        id: id || generateUuid(),
        revision: 1,
        title: cleanTitle,
        createdAt: now,
        updatedAt: now,
        geography: {
            worldId: worldId || generateUuid(),
            initialized: true,
            territories: {
                khanduras: { x: 0, y: 0, radius: 10, unit: 'km', state: 'visited' },
            },
            sites: {
                tristram: { x: 0, y: 0, state: 'visited' },
                hearthwick: { x: -6, y: 0, state: 'known' },
            },
            routes: [{ id: 'grain-road', name: 'Grain Road', from: 'hearthwick', fromAreaId: 'east-gate', to: 'tristram', toAreaId: 'stone-bridge', distance: 6, unit: 'km', known: true }],
        },
        locations,
        simulation: {
            clock: { label: clockLabel, minutes: clockMinutes },
            scheduler: {
                mapEvolutionEnabled: true,
                mapEvolutionIntervalHours: 8,
                mapEvolutionTickScope: 'all',
                mapEvolutionTickCount: 1,
            },
            map: {
                mapEvolutionJourneys: [],
                mapEvolutionSelectedSiteIds: [],
            },
            campaignConfig: {
                worldInstructions: {
                    campaign: 'Only Tristram is safe for rest and resupply. Two nested dungeon sublevels descend beneath the cathedral steps: Cathedral & Catacombs, and Caves & Hellscape (3 mapped levels total, the maximum nesting depth). Keep cleared doors, broken seals, deaths, and looted relics permanent. Threats move upward only along open stairs and gates. Resting in the dungeon is dangerous: without shelter and supplies, a long rest risks ambush, exposure, or worsening wounds. Each long rest in Tristram consumes village provisions — when stocks run low, Ogden raises prices, Pepin rations healing, and survivors grow desperate. The Grain Road from Hearthwick is the only reliable resupply line, and it requires drivers, escorts, and safe passage. CRITICAL — STAT SCALING: Tier keywords in creature descriptions are authoritative stat bands. Do NOT inflate stats beyond the labeled tier because a creature sounds dangerous or the environment is hostile. A Minion-tier creature in the hellscape uses Minion-tier stats (HP 8-15, attack +0-2), not Elite-tier stats. The hellscape is dangerous because of environmental hazards, enemy numbers, and champion presence — not because individual trash creatures have inflated stats.',
                    sites: {
                        tristram: { premise: 'Last safe refuge above the burning dark. Ogden awaits grain from Hearthwick. Four companions — Sera the warrior (Rising Sun Tavern), Fil the scout (Village Square), Odessa the caster (Pepin’s Chapel), and Brother Aldric the healer (Pepin’s Chapel) — join immediately when asked.', evolution: 'Track provisions spent feeding survivors and resting parties. Each long rest in Tristram consumes 2 provisions per party member. Count deliveries only on arrival. When provisions fall below 6, Ogden doubles prices and Pepin can no longer spare healing tonics. At zero, survivors begin fleeing across the Stone Bridge and recruitment becomes impossible. Townsfolk refuse to descend without armed escorts. Recruited companions pursue their own goals when benched; unrecruited companions go about their own business and may leave town if the situation deteriorates.' },
                        hearthwick: { premise: 'The council must decide whether to risk the next grain delivery or quarantine Tristram.', evolution: 'Let residents act on their loyalties and reports even without the party. Weigh escorts, refugees and local needs. Track grain taken from the barn, carried along the Grain Road and delivered or lost. Respect actual crossings and surviving people. Captain Bren will spare militia escorts only if the cathedral threat has been reduced. Osric demands payment or relic shares before releasing grain. Sister Ysel may interfere with shipments she believes spread corruption.' },
                        cathedral: { premise: 'Upper dungeon sublevel beneath Tristram: cathedral and catacombs.', evolution: 'The Butcher hunts intruders once his door opens and may pursue into the nave. King Leoric wakes only if his tomb is disturbed, then commands all undead in the cathedral. Goatmen and skeleton archers reinforce contested halls using only surviving fighters. Risen dead claw at doors and shamble toward sound. Cleared areas stay cleared unless reinforced from a real source.' },
                        hell: { premise: 'Deepest dungeon sublevel: molten caves and seat of the Lord of Terror.', evolution: 'Viper priests guard the bridge in rotation and retreat toward the blood aisle if overwhelmed. Blood knights hold the aisle and never retreat. The inner sanctum stays locked until both reliquary levers break its seals. Only then may the Lord of Terror stir, and he commands all surviving demons across the hellscape.' },
                    },
                },
                syspromptModules: { world_maps: true, dungeon_reality_and_hidden_mapping: true },
            },
        },
    });
}

export const STARSHIP_BOOTLEG_TITLE = 'Dropzone Bravo (Starship Troopers with Popular Game Characters)';

/**
 * Build a validated multihog-world-library package in Starship Troopers style:
 * a fortified outpost staffed by classic/meme video-game characters facing swarms
 * of mostly weak bugs plus a few tough heavy specimens.
 */
export function buildStarshipBootlegWorld({ id, worldId, title = STARSHIP_BOOTLEG_TITLE, now = Date.now() } = {}) {
    const cleanTitle = String(title || STARSHIP_BOOTLEG_TITLE).trim();
    const room = (roomId, name, geometry, edges, knowledge = 'UNREVEALED') => ({
        id: roomId,
        name,
        geometry: [geometry],
        knowledge,
        connections: edges.map(to => typeof to === 'string' ? { to, state: 'OPEN', detail: '' } : to),
    });
    const makeLocation = ({ key, label, parentKey, tier, overview, mapDoc, hostKey = null, hostAreaId = null }) => ({
        key,
        category: 'LOC',
        role: 'lore',
        label,
        parentKey,
        keywords: { primary: [label], secondary: [] },
        fields: [{ key: 'Overview', value: clampInstructionText(overview) }],
        extra: { extensions: { locationTier: tier } },
        map: mapDoc
            ? { document: normalizeDungeonMapDocument(mapDoc, label), operationIds: [], hostKey, hostAreaId }
            : null,
    });

    const locations = [
        makeLocation({
            key: 'klendathu-rim',
            label: 'Klendathu Rim',
            parentKey: null,
            tier: 'T1',
            overview: 'A sun-bleached red-dust basin cratered by drop-pods and buzzing with endless insectoid swarms. Colonial troopers hold Dropzone Bravo while fighting to reach the Hive Crater.',
        }),
        makeLocation({
            key: 'dropzone-bravo',
            label: 'Dropzone Bravo',
            parentKey: 'klendathu-rim',
            tier: 'T2',
            overview: 'A sandbagged landing outpost with a steel perimeter fence, armory, medbay, mess hall, and generator shack. Defended by an absurdly mismatched squad of legendary and memey video game veterans.',
            mapDoc: {
                version: 3,
                kind: 'SETTLEMENT',
                site: 'Dropzone Bravo',
                areas: [
                    room('gate', 'Main Gate', 'Razor wire, sandbags, and twin floodlights guard the red-dust road.', ['courtyard'], 'VISITED'),
                    room('courtyard', 'Landing Courtyard', 'Scorched steel pads surrounded by stacked ammo crates and parked buggies.', ['gate', 'armory', 'medbay', 'command'], 'VISITED'),
                    room('armory', 'The Armory', 'Shotguns, dual pistols, oversized wrenches, and suspicious crates of gum.', ['courtyard'], 'DISCOVERED'),
                    room('medbay', 'Medbay & Mess', 'Stims, bandages, painkillers, and mystery coffee brewing under fluorescent buzz.', ['courtyard'], 'DISCOVERED'),
                    room('command', 'Command Bunker', 'Flickering radar maps track bug tunnels beneath the crater.', ['courtyard'], 'DISCOVERED'),
                ],
                assets: [
                    { id: 'ammo-supplies', kind: 'OBJECT', name: 'Outpost ammo & stims', location: 'armory', state: 'INTACT', knowledge: 'KNOWN', count: 24, detail: 'Shells, magazines, grenades, painkillers, and emergency rations.' },
                    { id: 'doomguy', kind: 'CREATURE', name: 'Doomguy', location: 'courtyard', state: 'ACTIVE', knowledge: 'KNOWN', is_champion: true, detail: 'Champion (elite): silent green-armored marine clutching a double-barreled shotgun. Never complains; just rips and tears bugs.' },
                    { id: 'duke', kind: 'CREATURE', name: 'Duke Nukem', location: 'armory', state: 'ACTIVE', knowledge: 'KNOWN', is_champion: true, detail: 'Champion (elite): aviator shades, flat-top, cigar, golden pistol, and zero bubblegum left.' },
                    { id: 'jc-denton', kind: 'CREATURE', name: 'JC Denton', location: 'command', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Veteran-tier recruit: black trenchcoat, night-shaded sunglasses, nano-augmented reflexes, and relentlessly deadpan commentary (“My vision is augmented.”).' },
                    { id: 'max-payne', kind: 'CREATURE', name: 'Max Payne', location: 'medbay', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Veteran-tier recruit: rumpled leather jacket, dual pistols, grim noir monologues, dives sideways through firefights, and hoards painkillers.' },
                    { id: 'mario', kind: 'CREATURE', name: 'Super Mario', location: 'courtyard', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Trained-tier recruit: red cap, denim overalls, impossible vertical leap, heavy pipe wrench, and suspiciously cheerful war cries.' },
                    { id: 'skyrim-guard', kind: 'CREATURE', name: 'Whiterun Guard', location: 'gate', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Rabble-tier recruit: iron helmet, battered shield, and bad knee. “I used to be a drop-trooper like you, then I took an arrow in the knee.”' },
                    { id: 'gordon', kind: 'CREATURE', name: 'Gordon Freeman', location: 'command', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Trained-tier recruit: orange hazard suit, thick glasses, trusty crowbar. Speaks zero words and fixes the radar anyway.' },
                    { id: 'lara', kind: 'CREATURE', name: 'Lara Croft', location: 'gate', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Veteran-tier recruit: agile scout with dual pistols and climbing rig who maps subterranean bug chambers.' },
                ],
            },
        }),
        makeLocation({
            key: 'crash-ridge',
            label: 'Crash Ridge',
            parentKey: 'klendathu-rim',
            tier: 'T2',
            overview: 'A jagged gully littered with wrecked drop-pods and buzzing with huge packs of flimsy Warrior Drones.',
            mapDoc: {
                version: 3,
                kind: 'DUNGEON',
                site: 'Crash Ridge',
                areas: [
                    room('pod-field', 'Drop-Pod Field', 'Twisted metal hulls jut out of red sand crawling with skittering silhouettes.', ['choke-pass', 'canyon-nest']),
                    room('choke-pass', 'Boulder Choke', 'A narrow rock slot ideal for laying down shotgun fire.', ['pod-field']),
                    room('canyon-nest', 'Shallow Nest', 'Warm dirt tunnels packed with clicking, brittle drones.', ['pod-field']),
                ],
                assets: [
                    { id: 'ridge-drones', kind: 'CREATURE', name: 'Warrior Drone Swarm', location: 'pod-field', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 18, detail: 'Rabble-tier bugs: abundant, loud, fragile, and die easily to concentrated fire—dangerous only in huge waves.' },
                    { id: 'ridge-hoppers', kind: 'CREATURE', name: 'Hopper Skirmishers', location: 'canyon-nest', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, detail: 'Irregular-tier bugs: winged ambushers that leap over cover but shatter quickly.' },
                    { id: 'salvage-crate', kind: 'OBJECT', name: 'Drop-Pod Supply Crate', location: 'choke-pass', state: 'INTACT', knowledge: 'UNREVEALED', count: 10, detail: 'Unopened ammo tins and flare packs from the wrecked transport.' },
                ],
            },
        }),
        makeLocation({
            key: 'relay-tower',
            label: 'Outpost Whiskey',
            parentKey: 'klendathu-rim',
            tier: 'T2',
            overview: 'A breached radar relay overrun by swarms of tunnel skitterers, acid spitters, and a heavy artillery Plasma Bug.',
            mapDoc: {
                version: 3,
                kind: 'DUNGEON',
                site: 'Outpost Whiskey',
                areas: [
                    room('breached-wall', 'Breached Perimeter', 'Punched-in concrete slabs surround empty shell casings.', ['generator-shed', 'tower-roof']),
                    room('generator-shed', 'Generator Shed', 'Sparking cables dangle over a quiet diesel unit.', ['breached-wall']),
                    room('tower-roof', 'Relay Roof', 'Bent dish panels overlook the crater floor.', ['breached-wall']),
                ],
                assets: [
                    { id: 'whiskey-skitterers', kind: 'CREATURE', name: 'Tunnel Skitterers', location: 'breached-wall', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 14, detail: 'Rabble-tier bugs: weak swarming pests rushing through every gap.' },
                    { id: 'acid-spitters', kind: 'CREATURE', name: 'Acid Spitters', location: 'generator-shed', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 5, detail: 'Trained-tier bugs: tougher ranged arachnids lobbing corrosive bile.' },
                    { id: 'plasma-bug', kind: 'CREATURE', name: 'Plasma Bug', location: 'tower-roof', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 1, detail: 'Veteran-tier heavy bug: bloated armored artillery beetle glowing with superheated plasma.' },
                ],
            },
        }),
        makeLocation({
            key: 'hive-crater',
            label: 'The Hive Crater',
            parentKey: 'klendathu-rim',
            tier: 'T2',
            overview: 'The colossal brood-pit at the edge of Klendathu Rim, choked with endless swarmlings, armored royal beetles, a Tanker Bug, and the Brain Bug deep below.',
            mapDoc: {
                version: 3,
                kind: 'DUNGEON',
                site: 'The Hive Crater',
                areas: [
                    room('crater-rim', 'Crater Rim', 'Steam and clicking mandibles rise from a mile-wide pit.', ['brood-tunnel']),
                    room('brood-tunnel', 'Brood Tunnels', 'Sticky chitin corridors branching toward the deep chamber.', ['crater-rim', 'brain-chamber']),
                    room('brain-chamber', 'Deep Brain Chamber', 'A glistening cavern pulsing with pheromone lamps and royal guards.', ['brood-tunnel']),
                ],
                assets: [
                    { id: 'hive-swarmlings', kind: 'CREATURE', name: 'Brood Swarmlings', location: 'crater-rim', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 24, detail: 'Rabble-tier bugs: enormous waves of weak, squishy hatchlings.' },
                    { id: 'royal-beetles', kind: 'CREATURE', name: 'Royal Guard Beetles', location: 'brood-tunnel', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 4, detail: 'Veteran-tier tough bugs: thick chitin plates that shrug off glancing shots.' },
                    { id: 'tanker-bug', kind: 'CREATURE', name: 'Tanker Bug', location: 'brood-tunnel', state: 'ACTIVE', knowledge: 'UNREVEALED', is_champion: true, detail: 'Champion (elite): colossal armored beetle belching fiery corrosive spray.' },
                    { id: 'brain-bug', kind: 'CREATURE', name: 'The Brain Bug', location: 'brain-chamber', state: 'DORMANT', knowledge: 'UNREVEALED', is_champion: true, detail: 'Champion (elite): bloated, telepathic hive commander coordinating the entire swarm. Physically soft if cornered.' },
                ],
            },
        }),
    ];

    const clockLabel = 'Day 1, 08:00';
    const clockMinutes = parseWorldLibraryClock(clockLabel);
    check(clockMinutes !== null, 'Invalid starting time.');

    return validateWorldLibraryPackage({
        format: WORLD_LIBRARY_FORMAT,
        version: WORLD_LIBRARY_VERSION,
        id: id || generateUuid(),
        revision: 1,
        title: cleanTitle,
        createdAt: now,
        updatedAt: now,
        geography: {
            worldId: worldId || generateUuid(),
            initialized: true,
            territories: {
                'klendathu-rim': { x: 0, y: 0, radius: 22, unit: 'km', state: 'visited' },
            },
            sites: {
                'dropzone-bravo': { x: 0, y: 0, state: 'visited' },
                'crash-ridge': { x: 4.24, y: 4.24, state: 'located' },
                'relay-tower': { x: -5.66, y: 5.66, state: 'located' },
                'hive-crater': { x: 0, y: 15, state: 'located' },
            },
            routes: [
                { id: 'route-ridge', from: 'dropzone-bravo', to: 'crash-ridge', name: 'Pod Convoy Track', distance: 8, unit: 'km', known: true },
                { id: 'route-whiskey', from: 'dropzone-bravo', to: 'relay-tower', name: 'Relay Service Road', distance: 10, unit: 'km', known: true },
                { id: 'route-hive', from: 'crash-ridge', to: 'hive-crater', name: 'Canyon Assault Trail', distance: 14, unit: 'km', known: false },
                { id: 'route-whiskey-hive', from: 'relay-tower', to: 'hive-crater', name: 'Crater Ridge Path', distance: 13, unit: 'km', known: false },
            ],
        },
        locations,
        simulation: {
            clock: { label: clockLabel, minutes: clockMinutes },
            scheduler: {
                mapEvolutionEnabled: true,
                mapEvolutionIntervalHours: 8,
                mapEvolutionTickScope: 'all',
                mapEvolutionTickCount: 1,
            },
            map: {
                mapEvolutionJourneys: [],
                mapEvolutionSelectedSiteIds: [],
            },
            campaignConfig: {
                worldInstructions: {
                    campaign: 'Starship Troopers tone with classic/meme video game heroes: punchy action, cheesy one-liners, and deadpan contrasts. Most bugs are abundant, fragile rabble swarms; only Acid Spitters, Plasma Bugs, Royal Guard Beetles, the Tanker Bug, and the Brain Bug are genuinely tough. Track ammo, stims, and casualties honestly. If the Brain Bug falls, bug coordination breaks down.',
                    sites: {
                        'dropzone-bravo': { premise: 'Fortified outpost staffed by an absurd squad of video game icons.', evolution: 'Keep the squad in character. Bugs probe the gate in weak waves unless driven back or reinforced from the Crater.' },
                        'crash-ridge': { premise: 'Wrecked drop-pod gully swarming with weak Warrior Drones.', evolution: 'Drones reproduce rapidly only if left uncontested; clear nests hold until reinforced from the Crater.' },
                        'relay-tower': { premise: 'Breached radar outpost held by skitterers, spitters, and a Plasma Bug.', evolution: 'Restoring the relay improves intel on Hive Crater movements.' },
                        'hive-crater': { premise: 'Deep brood-pit housing the Tanker Bug and Brain Bug.', evolution: 'The Brain Bug directs surviving bug groups across the basin. If killed or captured, swarms turn disorganized.' },
                    },
                },
                syspromptModules: { world_maps: true, dungeon_reality_and_hidden_mapping: true },
            },
        },
    });
}
