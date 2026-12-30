import { exportMapTemplate, importMapTemplate } from '../extensions/multihog/map-studio.js';
import { parseInWorldTime } from '../extensions/multihog/memo-processor.js';
import { bearingToRadians, placeSitesInTerritory } from './site-placement.js';

const room = (id, name, geometry, edges, knowledge = 'UNREVEALED') => ({
    id, name, geometry: [geometry], knowledge,
    connections: edges.map(to => typeof to === 'string' ? { to, state: 'OPEN', detail: '' } : to),
});
const lock = to => ({ to, state: 'LOCKED', detail: 'The provisioner carries the iron key.' });
const supplies = (id, location, count) => ({ id, location, count, kind: 'OBJECT', name: 'Camping supplies',
    state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Each bundle contains lamp oil, dry fuel, a meal and clean bandages.' });

export const SALT_BELOW = {
    format: 'multihog-world', version: 1, title: 'The Salt Below (Darkest Dungeon Bootleg)', author: 'Multihog', release: '1.0',
    premise: 'You inherit the stewardship of a failing coastal hamlet. Every house pays its rent in salt cut from under the dead. Last night a drowned bell rang beneath the square.',
    territory: 'The Brine Coast', regions: ['The Brine Coast', 'The Crimson Seat'], time: 'Day 1, 08:00',
    campaign: 'Resting in hostile territory usually takes shelter and camping supplies. Count what the party actually carries. The provisioner reserves camping supplies for the party. A stock inquiry alone reveals neither shipment history nor private rooms. Give exact balances only when counted or explicitly quoted. Allow earned refuges, help or improvised alternatives. Keep cleared rooms, damage, deaths and looting consequential. Trace reinforcements and trade goods to a real source.',
    settings: { intervalHours: 8 },
    sites: [
        { id: 'hamlet', name: 'The Hamlet', region: 0, state: 'visited',
            premise: 'A raised causeway links the salt works to a cluster of slate roofs. The provisioner sells expedition gear beside the square.',
            updater: 'Record purchases against actual stock. Returning expeditions do not trigger a refill.',
            evolution: 'Leave the provisioner’s party reserve untouched by background demand. Expect 20 camping supplies every seven days from Salt Port, subject to road and weather. Only credit actual delivered cargo. Local production requires labor and materials. Trade agreements and repairs can change supply.',
            map: { version: 3, kind: 'SETTLEMENT', site: 'The Hamlet', areas: [
                room('gatehouse', 'Gatehouse', 'A chain winch spans the mountain road.', ['square'], 'DISCOVERED'),
                room('square', 'Salt Square', 'A dry well hums faintly at low tide.', ['gatehouse', 'provisioner', 'quay'], 'VISITED'),
                room('provisioner', 'Provisioner', 'Twelve hooks line the wall behind a brass scale.', ['square', lock('storehouse')], 'DISCOVERED'),
                room('storehouse', 'Storehouse', 'The oldest barrels stand in a pool of black brine.', [lock('provisioner')]),
                room('quay', 'Low Quay', 'A slipway disappears beneath the surf.', ['square'], 'DISCOVERED'),
            ], assets: [
                { ...supplies('camping-supplies', 'provisioner', 12), partyReserve: true },
                { id: 'mara', kind: 'CREATURE', name: 'Mara Venn', location: 'provisioner', state: 'ACTIVE', knowledge: 'KNOWN', behavior: 'Runs the shop and keeps the key. Sells only what she has.' },
                { id: 'hound', kind: 'CREATURE', name: 'Hound', location: 'square', state: 'ACTIVE', knowledge: 'KNOWN', behavior: 'Follows the smell of fish.' },
                { id: 'recruit-grave-robber', kind: 'CREATURE', name: 'Sable Vey', location: 'quay', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Rabble-tier recruit (Grave Robber template): nimble, light-armored tomb-delver armed with throwing daggers, blight-tipped darts, and a miner’s pick.', behavior: 'Disarms traps, darts in and out of the fray, and signs on whenever gold gleams beneath the salt.' },
                { id: 'recruit-vestal', kind: 'CREATURE', name: 'Sister Junia', location: 'provisioner', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Irregular-tier recruit (Vestal template): pious battle-sister carrying a steel mace and reliquary lantern.', behavior: 'Hangs back to mend wounds, blind foes with dazzling light, and keep night watch over camp.' },
                { id: 'recruit-highwayman', kind: 'CREATURE', name: 'Dismas Cole', location: 'square', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Trained-tier recruit (Highwayman template): elusive rogue with a flintlock pistol and wicked knife, deadly from any rank.', behavior: 'Favors riposte, grapeshot, and point-blank bursts; trades durability for ruthless flexibility.' },
                { id: 'recruit-houndmaster', kind: 'CREATURE', name: 'Garrick Fell', location: 'gatehouse', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Veteran-tier recruit (Houndmaster template): seasoned lawman paired with a loyal war-hound and spare rations.', behavior: 'Marks armored targets, inflicts bleed, guards allies, and steadies shaken nerves with a whistle.' },
                { id: 'recruit-plague-doctor', kind: 'CREATURE', name: 'Dr. Helena Vane', location: 'quay', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Elite-tier recruit (Plague Doctor template): battlefield alchemist carrying blight flasks, blinding gas, incision blade, and antitoxins.', behavior: 'Cripples back-line foes with blight and stuns while purging bleed, blight, and disease from allies.' },
                { id: 'champion-crusader', kind: 'CREATURE', name: 'Reynold Ward', location: 'gatehouse', state: 'ACTIVE', knowledge: 'KNOWN', is_champion: true, detail: 'Champion (Crusader template, veteran/elite): heavily armored warrior of faith wielding a greatsword and iron bulwark.', behavior: 'Holds the front line, smites the unholy, rallies shaken companions at camp, and has a kleptomaniac habit of pocketing loose valuables.' },
                { id: 'champion-flagellant', kind: 'CREATURE', name: 'Brother Malakor', location: 'square', state: 'ACTIVE', knowledge: 'KNOWN', is_champion: true, detail: 'Champion (Flagellant template, elite): scourged zealot bound in bloody wraps who wields a flail and worships pain.', behavior: 'Bleeds enemies, shoulders allies’ afflictions and wounds onto himself, and grows fiercer the closer he comes to death.' },
            ] } },
        { id: 'supply-port', name: 'Salt Port', region: 0, state: 'located', bearing: 'N', km: 16,
            premise: 'A harbor on the far side of the mountain supplies the hamlet.',
            evolution: 'Dispatch the loaded caravan toward The Hamlet every seventh day if possible. Check snow, road access and available cargo before departure. A stranded shipment stays with its carrier. Replenishment requires an actual ship and workers.',
            map: { version: 3, kind: 'SETTLEMENT', site: 'Salt Port', areas: [
                room('docks', 'Packet Docks', 'The weekly packet lies alongside a low crane.', ['pass']),
                room('pass', 'Mountain Pass', 'A narrow road traverses an avalanche chute.', ['docks']),
            ], assets: [
                { id: 'caravan', kind: 'CREATURE', name: 'The salt carter', location: 'pass', state: 'ACTIVE', knowledge: 'UNREVEALED', behavior: 'Drives the provision wagon to the hamlet when the pass is safe.' },
                supplies('shipment', 'caravan', 20),
            ] } },
        { id: 'ossuary', name: 'The Ossuary', region: 0, bearing: 'NE', km: 4, state: 'located',
            premise: 'Ruins template: crumbling castle vaults above the salt works, overrun by cultists, necromancers, and restless undead. Rich in old gold, reliquaries, and sealed treasure chests.',
            architect: 'Connect collapsed gatehouses and bone-lined cloisters to necromancer sanctums and treasure-heavy crypts.',
            updater: 'Track looted chests, disturbed graves, and necromancer rituals performed in cleared halls.',
            evolution: 'Respect lasting consecration and leave undisturbed graves quiet. Cultists and necromancers replace losses only from recruited wanderers or raised remains.' },
        { id: 'blackwood', name: 'The Warrens', region: 0, bearing: 'NW', km: 5, state: 'located',
            premise: 'Warrens template: a foul maze of flooded aqueducts and stone cellars beneath the coastal pines, inhabited by feral beasts and brutal swine-folk. Packed with salted stores, crates, and scavenged food.',
            architect: 'Loop narrow aqueduct tunnels, slaughter pens, and cellar storerooms with multiple flanking routes.',
            updater: 'Track raided larders, butchered packs, and blocked sluice gates.',
            evolution: 'Beasts and swine-folk scavenge, hoard food, and multiply only where shelter and rations remain.' },
        { id: 'cove', name: 'The Sunken Cove', region: 0, bearing: 'SE', km: 9, state: 'located',
            premise: 'Cove template: waterlogged sea-caverns echoing with tide-locked surf, inhabited by pelagic fishmen, monstrous sea creatures, and drowned undead. Brine-soaked curios here grant uncanny buffs, inflict curses, or reshape a delver’s quirks.',
            architect: 'Link tidal grottoes, coral chambers, and flooded shrines around alternating high- and low-water passages.',
            updater: 'Record shifting tides, triggered brine curios, and lasting quirks or afflictions earned inside.',
            evolution: 'Tidal surges alter access between grottoes; fishmen raiders salvage wrecks and protect their shrines.' },
        { id: 'breach', name: 'The Breach', region: 1,
            premise: 'Vampire-themed endgame dungeon: a distant, blood-stained chateau fractured down into salt-crusted crypts where undying vampire nobles, crimson-masked courtiers, and starved thralls hold eternal court. Only hardened, well-supplied expeditions survive.',
            architect: 'Build a multi-wing vampire estate descending from candlelit banquet halls and locked wine cellars through flooded ossuaries to the crimson sanctum.',
            updater: 'Track dwindling light, fed or starved thralls, broken seals, and which blood-nobles learned of the intruders.',
            evolution: 'Instability grows as the elder bloodline wakes. Surviving keepers and vampires reinforce breached seals, hunt for fresh blood along the coast, and rising water threatens the long approach road.' },
    ],
    routes: [
        { from: 'supply-port', fromAreaId: 'pass', to: 'hamlet', toAreaId: 'gatehouse', name: 'Winter Road', km: 20, known: true },
        { from: 'hamlet', to: 'ossuary', name: 'Salt Works Causeway', km: 5, known: true },
        { from: 'hamlet', to: 'blackwood', name: 'Old Aqueduct Track', km: 6, known: true },
        { from: 'hamlet', to: 'cove', name: 'Low-Tide Causeway', km: 11, known: false },
        { from: 'supply-port', to: 'blackwood', name: 'Highland Pass', km: 15, known: false },
        { from: 'hamlet', to: 'breach', name: 'Sunken Road', km: 55, known: false },
    ],
    lore: [{ id: 'guild', name: 'The Salt Cutters', category: 'FACTION', text: 'The cutters are owed three months of wages.' }],
    relationships: [{ from: 'guild', to: 'hamlet', text: 'Maintains the chain winch in exchange for dry sleeping quarters.' }],
    quests: [{ title: 'The missing shift', site: 'hamlet', objective: 'Find the last crew to descend into the Ossuary.' }],
    archetypes: [{ name: 'Wreck diver', text: 'A cold-water diver who knows the shoals and carries a weighted rope.' }],
};

function check(ok, message) {
    if (!ok) throw new Error(message);
}
function fields(value, allowed) {
    check(value && typeof value === 'object' && !Array.isArray(value), 'Expected a package record.');
    for (const key of Object.keys(value)) check(allowed.includes(key), 'Unsupported package field ' + key);
}
function text(value, limit = 8000, optional = false) {
    check(optional && value === undefined || typeof value === 'string' && (optional || value.trim()) && value.length <= limit,
        'Expected plain text up to ' + limit + ' characters.');
}
function list(value, limit = 64) {
    check(Array.isArray(value) && value.length <= limit, 'Expected a list of up to ' + limit + ' records.');
    return value;
}

/** The same declarative package boundary is used for preview, export and server installation. */
export function validateWorldPackage(input) {
    const json = JSON.stringify(input);
    check(json && json.length <= 1500000, 'World packages are limited to 1.5 million characters.');
    const world = JSON.parse(json);
    fields(world, ['format', 'version', 'title', 'author', 'release', 'premise', 'regions', 'territory', 'territoryRadiusKm', 'time', 'campaign', 'settings',
        'sites', 'routes', 'lore', 'relationships', 'quests', 'archetypes', 'cover', 'artwork']);
    check(world.format === 'multihog-world' && world.version === 1, 'Expected multihog-world version 1.');
    text(world.title, 120);
    text(world.premise);
    for (const key of ['author', 'release', 'territory']) text(world[key], 120, true);
    check(world.territoryRadiusKm === undefined || (Number.isFinite(world.territoryRadiusKm)
        && world.territoryRadiusKm > 0 && world.territoryRadiusKm <= 12000), 'Use a territory radius greater than zero and at most 12,000 km.');
    world.time ??= 'Day 1, 08:00';
    text(world.time, 80);
    check(!/[\r\n[\]]/.test(world.time) && Number.isSafeInteger(parseInWorldTime(world.time)) && parseInWorldTime(world.time) >= 0, 'Invalid starting time.');
    text(world.campaign, 8000, true);
    fields(world.settings ??= {}, ['intervalHours']);
    const hours = world.settings.intervalHours ??= 8;
    check(Number.isInteger(hours) && hours >= 1 && hours <= 720, 'Choose an interval of 1–720 hours.');
    if (world.regions !== undefined) {
        const names = list(world.regions, 4);
        check(names.length && new Set(names).size === names.length, 'Give each region a distinct name.');
        for (const name of names) text(name, 120);
    }
    const ids = new Set(), sites = new Map();
    function entity(row) {
        text(row.name, 120);
        check(typeof row.id === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(row.id) && !ids.has(row.id), 'Use unique local IDs.');
        ids.add(row.id);
    }
    for (const site of list(world.sites ??= [])) {
        fields(site, ['id', 'name', 'region', 'state', 'bearing', 'km', 'premise', 'architect', 'updater', 'evolution', 'map']);
        entity(site);
        check(site.region === undefined || (Number.isInteger(site.region) && site.region >= 0 && site.region < (world.regions?.length || 1)),
            'Unknown site region.');
        sites.set(site.id, site);
        for (const field of ['premise', 'architect', 'updater', 'evolution']) text(site[field], 8000, true);
        check(['visited', 'located', 'known', 'hidden'].includes(site.state ??= 'hidden'), 'Invalid site knowledge.');
        if (site.km !== undefined || site.bearing !== undefined) {
            const bearing = site.bearing;
            check(Number.isFinite(site.km) && site.km > 0 && site.km <= 10000
                && ((typeof bearing === 'string' && /^(N|NE|E|SE|S|SW|W|NW)$/.test(bearing))
                    || (Number.isFinite(bearing) && bearing >= 0 && bearing < 360)), 'Use a bearing and positive km distance.');
            check(world.territoryRadiusKm === undefined || site.km <= world.territoryRadiusKm,
                'Site outside the package territory: ' + site.name);
        }
        if (site.map) {
            check(site.name === site.map.site, 'Map must match site ' + site.name);
            site.map = importMapTemplate({ format: 'multihog-map', version: 1, document: site.map });
        }
    }
    for (const route of list(world.routes ??= [], 256)) {
        fields(route, ['from', 'to', 'name', 'km', 'known', 'fromAreaId', 'toAreaId', 'bends']);
        text(route.name, 120);
        check(route.from !== route.to && Number.isFinite(route.km) && route.km > 0 && typeof (route.known ??= false) === 'boolean', 'Invalid route.');
        for (const side of ['from', 'to']) {
            const site = sites.get(route[side]), room = route[side + 'AreaId'];
            check(site && (room === undefined || site.map?.areas.some(row => row.id === room)), 'Missing endpoint on ' + route.name);
        }
        if (route.bends !== undefined) for (const bend of list(route.bends, 16)) {
            fields(bend, ['bearing', 'distance', 'unit']);
            check(Number.isFinite(bend.distance) && bend.distance > 0 && [undefined, 'km', 'mi', 'm', 'ft'].includes(bend.unit),
                'Use a positive road bend distance.');
            check((typeof bend.bearing === 'string' && /^(N|NNE|NE|ENE|E|ESE|SE|SSE|S|SSW|SW|WSW|W|WNW|NW|NNW)$/i.test(bend.bearing))
                || (Number.isFinite(bend.bearing) && bend.bearing >= 0 && bend.bearing < 360), 'Use a valid road bend bearing.');
        }
    }
    for (const row of list(world.lore ??= [], 256)) {
        fields(row, ['id', 'name', 'category', 'text']);
        entity(row);
        check(['NPC', 'FACTION', 'EVENT', 'WI', 'QUEST'].includes(row.category), 'Invalid lore category.');
        text(row.text);
    }
    for (const row of list(world.relationships ??= [], 256)) {
        fields(row, ['from', 'to', 'text']);
        check(ids.has(row.from) && ids.has(row.to), 'Missing relationship endpoint.');
        text(row.text);
    }
    for (const row of list(world.quests ??= [])) {
        fields(row, ['title', 'site', 'objective']);
        check(sites.has(row.site), 'Missing quest site.');
        text(row.title, 160);
        text(row.objective);
    }
    for (const row of list(world.archetypes ??= [])) {
        fields(row, ['name', 'text']);
        text(row.name, 120);
        text(row.text);
    }
    fields(world.artwork ??= {}, Object.keys(world.artwork || {}));
    for (const [id, data] of Object.entries(world.artwork)) {
        check((ids.has(id) || id === 'cover') && typeof data === 'string' && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(data),
            'Use embedded PNG, JPEG or WebP artwork for a known record or cover.');
    }
    if (world.cover !== undefined) check(typeof world.cover === 'string' && Object.hasOwn(world.artwork, world.cover), 'Missing cover artwork.');
    return world;
}

/** Snapshot selected current maps as a new package. Journey and player records stay in the campaign. */
export function createWorldBaseline({ title, premise, time, maps, chart, instructions, intervalHours }) {
    const ids = new Map(maps.map(({ entryId }, index) => [entryId, 'site-' + (index + 1)]));
    const markers = new Map((chart?.sites || []).map(site => [site.id, site]));
    const territory = chart?.territories?.find(row => maps.every(map =>
        markers.get(map.entryId)?.territories?.some(parent => parent.id === row.id)));
    const anchor = territory || markers.get(maps[0]?.entryId) || { x: 0, y: 0 };
    const sites = maps.map(({ entryId, siteRoot, document }) => {
        const marker = markers.get(entryId);
        const x = marker?.x - anchor.x;
        const y = marker?.y - anchor.y;
        const km = Math.hypot(x, y);
        const guidance = instructions?.sites?.[entryId] || {};
        return { id: ids.get(entryId), name: siteRoot, state: marker?.state || 'hidden',
            ...(km > 0 && { km, bearing: (Math.atan2(x, y) * 180 / Math.PI + 360) % 360 }),
            ...Object.fromEntries(['premise', 'architect', 'updater', 'evolution'].filter(key => guidance[key]).map(key => [key, guidance[key]])),
            map: exportMapTemplate(document).document };
    });
    const routes = (chart?.routes || []).filter(route => ids.has(route.from) && ids.has(route.to))
        .map(({ from, to, name, distance, known, fromAreaId, toAreaId, bends }) => ({
            from: ids.get(from), to: ids.get(to), name, km: distance, known,
            ...(fromAreaId && { fromAreaId }), ...(toAreaId && { toAreaId }), ...(bends?.length && { bends }),
        }));
    return validateWorldPackage({ format: 'multihog-world', version: 1, title, premise, time,
        ...(territory && { territory: territory.label }),
        campaign: instructions?.campaign || '', settings: { intervalHours }, sites, routes });
}

/** Convert compact AI descriptions into the same validated package used by imports. */
export function buildGeneratedWorld({ title, premise, time, regionCount, sitesPerRegion }, response) {
    const draft = JSON.parse(response.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    if (regionCount) {
        check(list(draft.regions, 4).length === regionCount && list(draft.sites).length === regionCount * sitesPerRegion,
            'The draft does not match your region and site counts. Try generating again.');
    }
    const single = regionCount === 1 && sitesPerRegion === 1;
    check(list(draft.sites).length >= (single ? 1 : 2) && (list(draft.roads).length || single) && list(draft.factions).length && list(draft.lore).length,
        'The draft needs connected sites, roads, factions and lore. Try generating again.');
    const sites = draft.sites.map(({ id, name, premise, evolution, rooms }, index) => {
        check(list(rooms, 24).length >= 2, 'Each site needs at least two rooms.');
        const assets = [];
        const areas = rooms.map(({ name, detail, resident, faction }, i) => {
            text(name, 120);
            text(detail);
            const location = 'room-' + (i + 1);
            if (resident) {
                text(resident, 120);
                if (faction) text(faction, 120);
                assets.push({ id: 'resident-' + (i + 1), name: resident, location, kind: 'CREATURE',
                    state: 'ACTIVE', knowledge: 'UNREVEALED', ...(faction && { faction }) });
            }
            const exits = [];
            if (i) exits.push('room-' + i);
            if (i + 1 < rooms.length) exits.push('room-' + (i + 2));
            return room(location, name, [detail], exits, !index && !i ? 'VISITED' : 'UNREVEALED');
        });
        return { id, name, premise, evolution, ...(regionCount ? { region: Math.floor(index / sitesPerRegion) } : {}), state: index ? 'located' : 'visited',
            map: { version: 3, kind: 'SETTLEMENT', site: name, areas, assets } };
    });
    const routes = draft.roads.map(({ name, from, to, km }) => ({
        name, from, to, km, known: true, fromAreaId: 'room-1', toAreaId: 'room-1',
    }));
    const entries = (rows, category) => rows.map(({ name, text }, i) => ({
        id: 'entry-' + category.toLowerCase() + '-' + i, name, text, category,
    }));
    const world = validateWorldPackage({ format: 'multihog-world', version: 1, title, premise, time, campaign: draft.campaign, regions: regionCount ? draft.regions : undefined,
        sites, routes, lore: [...entries(draft.factions, 'FACTION'), ...entries(draft.lore, 'WI')] });
    const reached = new Set([sites[0].id]);
    for (const id of reached) {
        for (const road of routes) {
            if (road.from === id) reached.add(road.to);
            if (road.to === id) reached.add(road.from);
        }
    }
    check(sites.every(site => reached.has(site.id)), 'The generated roads leave a site disconnected. Try generating again.');
    const specs = draft.sites.map(({ id, bearingHint }) => ({ id, bearingHint }));
    const circle = { x: 0, y: 0, radius: 20 };
    let positions = placeSitesInTerritory(specs, circle);
    if (new Set(Object.values(positions).map(({ x, y }) => x + ',' + y)).size < specs.length) {
        positions = Object.fromEntries(specs.map(({ id }, index) => {
            const angle = index * 2 * Math.PI / specs.length;
            return [id, { x: Math.sin(angle), y: Math.cos(angle) }];
        }));
    }

    // Fit the whole region to the tightest road, leaving room for detours.
    const outermost = Math.max(...Object.values(positions).map(({ x, y }) => Math.hypot(x, y)));
    // Region centers and site offsets must shrink together for short inter-region roads.
    const spacing = outermost * 3;
    const offsets = new Map(sites.map(site => [site.id, (site.region || 0) * spacing]));
    const scale = Math.min(10000 / outermost, ...(single ? [1] : []), ...routes.map(({ from, to, km }) => {
        const a = positions[from], b = positions[to];
        return 0.8 * (km / Math.hypot(a.x + offsets.get(from) - b.x - offsets.get(to), a.y - b.y));
    }));
    check(scale > 0, 'Generated road distances are too small to place the sites.');
    world.territoryRadiusKm = Math.min(12000, outermost * scale * 1.2);
    for (const site of world.sites) {
        const { x, y } = positions[site.id];
        site.km = Math.min(10000, Math.hypot(x, y) * scale);
        site.bearing = (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
    }
    return world;
}

export function packageChart(world) {
    const outermost = Math.max(0, ...world.sites.map(s => s.km || 0));
    const radius = world.territoryRadiusKm ?? Math.max(10, Math.ceil(outermost * 1.25));
    const territories = (world.regions || [world.territory || world.title]).map((label, index) => ({
        id: 'region-' + index, label, radius, x: index * radius * 2.5, y: 0,
    }));
    const sites = world.sites.map(site => {
        const region = territories[site.region || 0];
        const angle = bearingToRadians(site.bearing, 0);
        return { id: site.id, label: site.name, state: site.state, territories: [region],
            x: region.x + (site.km || 0) * Math.sin(angle), y: (site.km || 0) * Math.cos(angle) };
    });
    return { territories, sites, routes: world.routes.map(route => ({ ...route, distance: route.km })) };
}
