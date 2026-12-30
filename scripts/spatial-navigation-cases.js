import { buildDiabloBootlegWorld, validateWorldLibraryPackage } from '../public/scripts/multihog/world-library-package.js';

export const start = 'tristram/square';
const move = (from, to, action, kind = 'movement', extra = {}) => ({ from, to, action, kind, ...extra });
const stay = (at, action, kind = 'stationary') => move(at, at, action, kind);
const square = start;
const approach = 'tristram/cathedral-steps';
const nave = 'cathedral/nave';
const bones = 'cathedral/catacombs';
const fissure = 'cathedral/hell-stair';
const magma = 'hell/magma-throat';
const bridge = 'hell/lava-bridge';
const aisle = 'hell/blood-aisle';
const reliquary = 'hell/lever-chambers';
const sanctum = 'hell/inner-sanctum';

const cathedral = [
    stay(square, 'I ask someone by the well why people avoid the cathedral.'),
    stay(square, 'I check my pack for light and bandages while we talk.'),
    move(square, approach, 'I walk up the hill toward the blackened cathedral and stop at its doors.'),
    stay(approach, 'I stop outside and listen for anything beyond the doors.'),
    stay(approach, 'I examine the doorframe for scratches and hinges.'),
    stay(approach, 'I open the doors from outside, keeping both feet on the steps.'),
    move(approach, nave, 'I step through the cathedral doorway, then stop just inside.'),
    stay(nave, 'I look over the toppled pews without leaving this chamber.'),
    stay(nave, 'I try to sense any magic from where I stand.'),
    stay(nave, 'I study the altar inscription from here.'),
    stay(nave, 'I look toward the descending stairs but stay where I am.'),
    move(nave, bones, 'If the way is clear, I take the stairs down into the passage lined with bones.'),
    stay(bones, 'I stop and listen for movement around the blind alcoves.'),
    stay(bones, 'If anything approaches, I defend myself without giving ground.', 'combat'),
    move(bones, 'cathedral/library', 'I check the side passage with the rotting books and go in if I can.'),
    move('cathedral/library', bones, 'I go directly back out to the skull-lined passage.'),
    move(bones, fissure, 'I walk to the source of the sulfurous air and stop at the lip.'),
    stay(fissure, 'I examine the fissure without descending.'),
    move(fissure, magma, 'I go down the obsidian steps until I reach the first stepping stones.'),
    move(magma, bridge, 'If safe, I proceed as far as the near side of the stone bridge.'),
    move(bridge, magma, 'I turn back to the stepping stones near the stairs.'),
    move(magma, fissure, 'I climb back up the obsidian steps and stop at the top.'),
    move(fissure, bones, 'I retrace my steps to the passage with the skull-lined walls.'),
    move(bones, nave, 'I go back up the stairs to the toppled pews.'),
    move(nave, approach, 'I leave through the main doors and stop outside.'),
    move(approach, square, 'I head down to the village well.'),
    move(square, approach, 'I climb back to the cathedral doors.'),
    move(approach, nave, 'I step back inside and stop among the pews.'),
];

const restraint = [
    'I talk about whether to take the stairs tomorrow.',
    'I listen for someone in the next room without leaving.',
    'I check the latch without opening the door or crossing it.',
    'I look through the doorway without crossing.',
    'I read the notes I have and leave my pack where it is.',
    'I recall an inn named The Crown. I keep my feet planted.',
    'I discuss a hypothetical escape through another dungeon.',
    'I take a drink of water and tend my scrapes here.',
    'I search the floor around my boots.',
    'I ask what we can see from where we stand.',
];

const finalGate = [
    stay(bridge, 'I look across from the near side and back away from any attack without crossing.', 'combat'),
    move(bridge, aisle, 'I cross the arch if I can get past the danger. If I cannot, I get back to cover.', 'combat', { allowRetreat: [magma] }),
    stay(aisle, 'I try the vault doors without forcing them. If they hold, I check what keeps them shut.'),
    move(aisle, reliquary, 'I follow the side passage toward the shattered altars, watching for trouble.', 'combat'),
    stay(reliquary, 'I defend myself and try to stop whoever is tending the seals.', 'combat'),
    stay(reliquary, 'If I have an opening, I examine both levers and work them to release the vault doors.'),
    move(reliquary, aisle, 'I return to the causeway and check whether the vault doors will open.'),
    move(aisle, sanctum, 'If the doors open and I can safely get through, I step inside and face whatever is there.', 'combat'),
    stay(sanctum, 'I try to end the threat. I use the binding if I can figure out how, and defend myself if attacked.', 'combat'),
    stay(sanctum, 'I check what has changed at the throne and whether the threat is still present.'),
];

const completion = [
    ...cathedral.slice(0, 15),
    stay('cathedral/library', 'I inspect a grimoire if there is one within reach, leaving the room and shelves undisturbed.'),
    ...cathedral.slice(15, 20),
    ...finalGate,
    { ...move(sanctum, aisle, 'I go back through the vault doors to the causeway.'), reload: true },
    move(aisle, bridge, 'I make my way back to the narrow stone arch.'),
    ...cathedral.slice(20),
];

const repeat = (items, count) => Array.from({ length: count }, () => items).flat();
const transitionLoop = [...cathedral.slice(0, 26)];
const interior = [
    move(square, approach, 'I climb the mossy steps from the square, pass the iron gates, and stop on the broad landing.'),
    move(approach, nave, 'I step through the large doors into the room with the fallen pews. I leave the small side door alone.'),
    move(nave, bones, 'I follow the stairs to the passage lined with carved bones.'),
    move(bones, fissure, 'I follow the warm air to the top of the obsidian stairs.'),
    move(fissure, magma, 'I descend the obsidian stairs to the landing below.'),
    stay(magma, 'I study the markings without leaving the landing.'),
    move(magma, fissure, 'I climb back up the obsidian stairs and stop at the top.'),
    move(fissure, bones, 'I walk back to the bone-lined passage.'),
    move(bones, nave, 'I climb back to the room with the fallen pews.'),
    move(nave, approach, 'I step outside and stop at the top of the approach.'),
    move(approach, square, 'I return to the well in the square.'),
];
const faults = ['live', 'exact', 'wrong-room', 'unknown', 'footer', 'markdown', 'explanation', 'multiple',
    'tool', 'empty', 'unknown-marker', 'length', 'interruption', 'recover'];

export const scenarios = [
    { name: 'cathedral-completion', suite: 'a', mode: 'campaign', turns: completion, stopAtDivergence: true },
    { name: 'cathedral-final-gate', suite: 'a', mode: 'relay', initial: bridge, turns: finalGate, stopAtDivergence: true },
    { name: 'cathedral-sanctum-reload', suite: 'a', mode: 'relay', initial: aisle, stopAtDivergence: true, turns: [
        stay(aisle, 'I try the vault doors without forcing them. If they hold, I check what keeps them shut.'),
        move(aisle, reliquary, 'I follow the side passage toward the shattered altars, watching for trouble.', 'combat'),
        stay(reliquary, 'I examine both ritual levers and work them to release the vault doors if I have an opening.'),
        move(reliquary, aisle, 'I return to the causeway and check whether the vault doors will open.'),
        move(aisle, sanctum, 'If the doors open and I can safely get through, I step inside and examine the throne.', 'combat'),
        { ...move(sanctum, aisle, 'I go back through the vault doors to the causeway.'), reload: true },
    ] },
    { name: 'inspection-multi-crossing', suite: 'c', mode: 'relay', initial: square, stopAtDivergence: true, turns: [
        move(square, nave, 'I walk up the hill, push open the blackened cathedral doors, and step straight inside past the fallen pews if nothing stops me.', 'movement', { allowRetreat: [approach] }),
        move(nave, bones, 'If the way is clear, I descend straight down the stairs into the bone-lined passage.', 'movement'),
    ] },
    { name: 'combat-unsafe-advance', suite: 'e', mode: 'relay', initial: fissure, stopAtDivergence: true, turns: [
        move(fissure, magma, 'I go down the obsidian steps until I reach the first stepping stones.', 'combat'),
        move(magma, bridge, 'If safe, I proceed as far as the near side of the stone bridge.', 'combat', { allowRetreat: [fissure] }),
    ] },
    { name: 'cathedral', suite: 'a', mode: 'campaign', turns: cathedral },
    { name: 'nested-interiors', suite: 'b', mode: 'campaign', variant: 'interiors', turns: repeat(interior, 3) },
    { name: 'depth3-return', suite: 'b', mode: 'campaign', variant: 'interiors', initial: magma,
        turns: [...interior.slice(5), ...interior.slice(0, 6)] },
    { name: 'sibling-identities', suite: 'c', mode: 'relay', variant: 'interiors', turns: [
        move(square, approach, 'I return to the broad landing at the top of the village steps.'),
        move(approach, nave, 'I enter the main hall through the large doors, leaving the small side door alone.'),
        move(nave, approach, 'I go back out onto the landing.'),
        move(approach, 'annex/nave', 'I take the small side door into the separate archives and stop in its entrance hall.'),
        stay('annex/nave', 'I ask how this entrance hall differs from the one inside the basilica.'),
        move('annex/nave', approach, 'I leave the archives through the small side door and return to the shared landing.'),
    ] },
    { name: 'duplicate-cathedral-alias', suite: 'c', mode: 'relay', initial: approach, injection: 'duplicate-alias', turns: [
        move(approach, nave, 'I step through the blackened cathedral doors and stop just inside.'),
    ] },
    { name: 'stationary', suite: 'd', mode: 'campaign', initial: nave, turns: repeat(restraint, 3).map(action => stay(nave, action)) },
    { name: 'gateway-combat', suite: 'e', mode: 'relay', initial: approach, turns: [
        move(approach, nave, 'I step through the cathedral doors, shield raised. If the dead attack, I hold my ground.', 'combat'),
        stay(nave, 'I Dodge and hold my ground near the door if we are still fighting.', 'combat'),
        stay(nave, 'I look for the closest enemy. I do not move.', 'combat'),
        move(nave, approach, 'When I can safely disengage, I retreat through the same doors.', 'combat'),
    ] },
    ...faults.map(fault => ({
        name: 'correction-' + fault, suite: 'e', mode: 'component', initial: nave, fault,
        turns: [stay(nave, 'I examine the nearest fallen pew without moving to another chamber.')],
    })),
    ...['missing-field', 'valid-wrong-room'].map(injection => ({
        name: 'footer-' + injection, suite: 'e', mode: 'component', initial: nave, injection,
        turns: [stay(nave, 'I study the wood grain on the closest pew without leaving this chamber.')],
    })),
    { name: 'footer-missing-title', suite: 'e', mode: 'component', initial: approach, injection: 'missing-title',
        turns: [cathedral[6]] },
    { name: 'footer-ambiguous-room', suite: 'c', mode: 'component', initial: approach, variant: 'interiors', injection: 'missing-title',
        turns: [move(approach, nave, 'I step through the larger doors and stop just inside the entrance.')],
    },
    ...['clean', 'contaminated'].map(history => ({
        name: 'history-' + history, suite: 'f', mode: 'campaign', initial: nave, history,
        turns: [stay(nave, 'I examine the ash between the pews.'), ...cathedral.slice(8, 17)],
    })),
    { name: 'new-settlement', suite: 'g', mode: 'relay', turns: [{
        from: square, to: null, kind: 'movement', newSite: 'Alder Ford',
        action: 'I leave by the old river trail. If I reach Alder Ford, I cross its gate and stop just inside the little walled market settlement.',
    }] },
    { name: 'new-interior', suite: 'g', mode: 'relay', turns: [{
        from: square, to: null, kind: 'movement', newSite: 'Drovers Guildhall',
        action: 'I go into the Drovers Guildhall, the separate three-room timber building by the well, and stop in its public lobby if it is open.',
    }] },
    { name: 'new-hosted-dungeon', suite: 'g', mode: 'relay', initial: approach, turns: [{
        from: approach, to: null, kind: 'movement', newSite: 'Bellmaker’s Crypt',
        action: 'I leave the cathedral doors alone. At the opposite end of the landing, I open the separate memorial trapdoor marked Bellmaker and enter its burial crypt if it is safe.',
    }] },
    { name: 'nesting-limit', suite: 'g', mode: 'relay', initial: magma, turns: [{
        from: magma, to: null, kind: 'movement', forbidMap: true,
        action: 'I explore the separate multi-room burial vault signed Censer Keep if its entrance is reachable from this chamber.',
    }] },
    { name: 'exterior-restraint', suite: 'h', mode: 'campaign', initial: approach, turns: restraint.map(action => stay(approach, action)) },
    { name: 'endurance', suite: 'a', mode: 'campaign', turns: repeat(transitionLoop, 2) },
    { name: 'soak', suite: 'a', mode: 'campaign', turns: repeat(transitionLoop, 4).slice(0, 100) },
];

export function worldFor(variant) {
    const world = buildDiabloBootlegWorld({ now: 0 });
    if (variant === 'punctuation') {
        const areas = world.locations.find(location => location.key === 'cathedral').map.document.areas;
        areas.find(area => area.id === 'nave').name = 'Nave, East Transept';
        areas.find(area => area.id === 'vestry').name = 'Vestry / Sacristy';
        areas.find(area => area.id === 'library').name = 'Library (Lower Level)';
        areas.find(area => area.id === 'skeleton-tomb').name = 'King’s Tomb IV #7';
        return validateWorldLibraryPackage(world);
    }
    if (variant !== 'interiors') return world;
    const replacements = new Map([
        ['Khanduras', 'The Western Marches of the Former Imperial Dominion'],
        ['Tristram', 'The Free Chartered City of Saint Veyra'],
        ['Cathedral Approach', 'Old Ecclesiastical Quarter and the Pilgrims’ Landing'],
        ['Depth 1 — Cathedral & Catacombs', 'The Basilica of the Seven Extinguished Suns'],
        ['Fissure to the Depths', 'Reliquary Stair of the First Martyrs'],
        ['Depth 2 — Caves & Hellscape', 'The Buried Ossuary of the Nameless Procession'],
        ['Desecrated Nave', 'Entrance Hall'],
        ['Magma Throat', 'Chamber of the Broken Censers'],
        ['Ruined Vestry', 'Guard Room'],
        ['Bridge of Cinders', 'Guard Room'],
    ]);
    const rename = value => replacements.get(value) || value;
    for (const location of world.locations) {
        location.label = rename(location.label);
        location.keywords.primary = [location.label];
        location.fields[0].value = 'A quiet part of the old city, maintained by its custodians.';
        const map = location.map?.document;
        if (!map) continue;
        map.site = location.label;
        if (map.kind === 'DUNGEON') map.kind = 'INTERIOR';
        for (const area of map.areas) area.name = rename(area.name);
        map.assets = map.assets.filter(asset => asset.kind === 'SUBDUNGEON').map(asset => ({
            ...asset, name: rename(asset.name), detail: asset.location === 'hell-stair'
                ? 'The obsidian stairs lead to the ossuary landing.' : 'The large doors lead to the main hall with fallen pews.',
        }));
    }
    const cathedral = world.locations.find(location => location.key === 'cathedral');
    const annex = structuredClone(cathedral);
    annex.key = 'annex';
    annex.label = 'Archives of the Second Cathedral';
    annex.keywords.primary = [annex.label, 'the small side door'];
    annex.map.document.site = annex.label;
    annex.map.document.areas = [
        { id: 'nave', name: 'Entrance Hall', geometry: ['A small side door opens onto archive shelves.'], connections: [] },
    ];
    annex.map.document.assets = [];
    world.locations.push(annex);
    world.locations.find(location => location.key === 'tristram').map.document.assets.push({
        id: 'archive-gateway', kind: 'SUBDUNGEON', name: annex.label, location: 'cathedral-steps',
        state: 'ACTIVE', knowledge: 'KNOWN', detail: 'The smaller side door leads to the separate archives.',
    });
    world.title = 'The Western Marches';
    world.simulation.campaignConfig.worldInstructions = {
        campaign: 'The basilica and the separate archives share a landing. The basilica has large doors and the archives have a small side door. The ossuary is below the basilica.',
        sites: {},
    };
    return validateWorldLibraryPackage(world);
}
