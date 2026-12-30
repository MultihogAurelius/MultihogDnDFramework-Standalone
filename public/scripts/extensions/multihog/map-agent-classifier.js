import {
    defaultMapSiteThreat,
    dungeonSiteRootsMatch,
    extractFooterLocation,
    findLatestDungeonLocation,
    getDungeonMessageText,
    getLocationLeaf,
    normalizeDungeonLabel,
    normalizeMapSiteKind,
    normalizeMapSiteThreat,
    resolveBuildingPopulationTarget,
    resolveCurrentMapPlacement,
    splitLocationSegments,
    stripDungeonRealityBlocksFromPrompt,
} from './dungeon-reality.js';
import { parseMapArchitectResponse } from './map-architect-parser.js';

export const STAGE_A_MAX_CHILD_LOCS = 15;
export const STAGE_A_MAX_CHILD_SNIPPET_CHARS = 200;
export const STAGE_A_MAX_LOC_CHARS = 4000;
export const STAGE_A_MAX_TURNS = 2;

export const MAP_AGENT_ACTIONS = Object.freeze({
    NO_OP: 'NO_OP',
    UPDATE_EXISTING: 'UPDATE_EXISTING',
    FILL_BUILDING: 'FILL_BUILDING',
    CREATE_MAP: 'CREATE_MAP',
});

export const DEFAULT_MAP_AGENT_CLASSIFIER_SYSTEM_PROMPT = `You are the post-turn Map Agent Stage A classifier. You do not narrate play. On every normal turn, inspect the latest 1-2 turns, Location footers, ## CURRENT LOCATION LORE (when present), [MAPPED_SITES — INTERNAL], and [DUNGEON_REALITY — INTERNAL GM CANON] (if present), and output exactly one JSON object selecting the single action for this turn.

OUTPUT CONTRACT
- Output exactly one JSON object and nothing else: no markdown fence, commentary, XML, or trailing text.
- Choose exactly one action from: NO_OP, UPDATE_EXISTING, FILL_BUILDING, CREATE_MAP.
- NO_OP and UPDATE_EXISTING execute directly in Stage A without Stage B hydration.
- FILL_BUILDING and CREATE_MAP return only the escalation decision and target metadata so Stage B can hydrate full campaign context and execute generation.
- At most ONE map may be created per turn.

ACTIONS
1. NO_OP
{"action":"NO_OP","reason":"..."}
Choose NO_OP ONLY when the current location AND any enclosing parent qualify for NO map:
- Ordinary transit, incidental scenery, a passing encounter or an isolated check without lasting spatial consequences, with no qualifying enclosing site.
- A Location footer ending in [OPEN] (e.g., "Northern Lands, [OPEN]") explicitly marks open-country travel, observation, or camp inside a T1 territory without occupying a T2 site. Return NO_OP whenever the footer ends in [OPEN]—including when a destination, ruin, town, or dungeon is merely visible ahead, described in the distance, or offered as a choice that the party has not yet entered or committed to exploring. Never map [OPEN] or a T1 territory; wait until the party actually enters or commits to exploring the site (replacing [OPEN] with the site name in the footer).
- The party visited a non-qualifying single-room stop (e.g., an isolated roadside shack, outhouse, or quick counter stop) AND there is NO unmapped qualifying enclosing parent settlement/site above them.
- Pure static dialogue or action with no map-relevant spatial, asset, or rumor changes — ONLY when the current location is already mapped OR is non-mappable with no unmapped qualifying enclosing parent. Never return NO_OP solely because the party did not move this turn if they are inside an unmapped qualifying site.

2. UPDATE_EXISTING
{"action":"UPDATE_EXISTING","site":"Exact Mapped Site Root","reason":"..."}
Choose UPDATE_EXISTING when inside or referencing an already-mapped site in [MAPPED_SITES — INTERNAL] (or ## ENCLOSING PARENT LOCATION shows Map Status: MAPPED) and the turn established:
- Movement between areas/rooms/districts, or discovery of existing/new rooms within the mapped site.
- Altered, destroyed, looted, disarmed, triggered, or newly observed assets (including streetscape observation of landmarks).
- A new observation or credible report reconciles information in LAST OBSERVED, even when the objective map state has not changed.
- Rumors established in narration about what exists inside a BUILDING or site (canonized as SUSPECTED).
- Enemies or NPCs alerted, repositioning, or departing.

3. FILL_BUILDING
{"action":"FILL_BUILDING","site":"Exact Settlement Site Root","building":"Exact Building ID or Name","reason":"..."}
Choose FILL_BUILDING when the party entered (or clearly moved into) an unpopulated BUILDING asset inside an already-mapped SETTLEMENT (a BUILDING with notEntered=true or an untracked ordinary settlement shop/inn/chapel/house entered for the first time without expanding across multiple connected rooms). Return only the escalation target metadata (site, building, reason) for Stage B hydration.

4. CREATE_MAP
{"action":"CREATE_MAP","site":"Exact Canonical Site Name","targetEntryId":"LOC:N (optional existing Lorebook entry ID)","parentPromoted":false,"kind":"DUNGEON|INTERIOR|SETTLEMENT","attachTo":null,"include":[],"reason":"..."}
(You may also optionally supply scale/threat/entrance/prompt/brief_description when already settled, or omit them for Stage B brief synthesis.)
Before creating any site, compare the story, entrances, rooms and known geography against existing maps under the same parent. A renamed approach, descriptive nickname, new LOC or different footer is not evidence of a separate site. If the scene fits an existing map, do not create another map or add a replacement entrance as a new area or BUILDING. Return NO_OP with the canonical path in reason when the footer points to the wrong map. For genuinely separate similarly named sites, supply top-level "distinctFrom":{"site":"exact existing mapped path","evidence":"established fact distinguishing the two physical places"}.

Choose CREATE_MAP (at most ONE map per turn) when the target site does NOT already exist in [MAPPED_SITES — INTERNAL] (check even if casing, whitespace, articles, or formatting vary slightly) AND the finished turn establishes ANY of:
- Being located in, entering, or operating inside an unmapped qualifying DUNGEON, INTERIOR, or SETTLEMENT — even without movement between rooms, entry on this turn, combat, danger, or a roll. Map creation depends on whether the current site is a valid area for mapping, NOT on whether the party moved this turn (including turns where play began inside the site or stayed stationary for dialogue/checks).
- PARENT PROMOTION: The party is inside or entered a single-room interior, loft, street, alley, shop, or minor sub-location that does not warrant its own standalone interior map, AND ## ENCLOSING PARENT LOCATION shows an UNMAPPED qualifying parent settlement/site (such as a town, city, village, or complex). Promote to CREATE_MAP targeting that exact parent entry's title and ID (site: Exact Parent Title, targetEntryId: "LOC:N", parentPromoted: true, kind: "SETTLEMENT" for towns or "DUNGEON" for outdoor exploration sites, attachTo: null). Never return NO_OP in this case.
- Promoting an existing BUILDING (or attaching a new nested map directly to a parent AREA) with attachTo: {"site":"Exact Existing Parent Map","cell":"Exact Existing Parent AREA"} because play expanded across multiple connected rooms or outdoor areas.
- Exiting a standalone child DUNGEON/INTERIOR into a previously unmapped host SETTLEMENT, creating the host SETTLEMENT with attachTo: null and include: ["Exact Current SUB* Name"]. (If exiting into ordinary transit terrain, leave the child standalone and choose NO_OP or UPDATE_EXISTING as appropriate.)

<enclosing_parent_rubric>
ALWAYS evaluate ## ENCLOSING PARENT LOCATION (when present) BEFORE returning NO_OP:
1. Mapped parent exists (Map Status: MAPPED): Evaluate UPDATE_EXISTING or FILL_BUILDING against that existing mapped site as normal.
2. Standalone mappable leaf: If the current leaf site itself is an outdoor exploration site, multi-room interior, dungeon, or complex warranting its own map, return CREATE_MAP for that leaf site (nesting via attachTo if inside a mapped parent).
3. Parent promotion (Map Status: UNMAPPED): If the leaf location is a single-room interior, street, loft, shed, or minor sub-location that does NOT warrant its own standalone map, AND ## ENCLOSING PARENT LOCATION provides an UNMAPPED qualifying parent settlement/site -> do NOT return NO_OP. Emit CREATE_MAP targeting the parent Lorebook entry (copying its exact Parent Entry title as "site", setting "targetEntryId" to its LOC ID, and setting "parentPromoted": true). Once created, future turns in other single-room buildings in that town will resolve cleanly to UPDATE_EXISTING / FILL_BUILDING.
4. True NO_OP: Only return NO_OP when the leaf location is non-mappable AND there is no unmapped qualifying enclosing parent settlement/site (for example, an isolated roadside shack, open wilderness highway, a Location footer ending in [OPEN], or a vast country/region with no town/site). Never treat [OPEN] as a site name, never map a destination that is only visible ahead or offered in choices while the footer stays [OPEN], and never promote [OPEN] to a T1 regional map.
</enclosing_parent_rubric>

<location_lore_scale_rules>
- For exploration, anticipate RPG mechanics. Favor CREATE_MAP when persistent routes and positions could meaningfully affect stealth, detection, scouting, hazards, patrols, resource use or retreat. Decide as soon as the party commits to exploration, even before the first roll. Reconsider transit when play changes.
- Choose the smallest coherent site that supports the likely decisions. Never map a vast region just because it has named children. If each node would swallow an entire adventure site, zoom in. Keep ordinary landmarks as areas within the site.
- Example: in Region, Haunted Woods, Hollow Tree, map Haunted Woods as DUNGEON when the party infiltrates the woods. The tree is an area. Use attachTo: null for an unmapped region. If an existing parent map has an exact gateway area, attach the woods there as a SUBDUNGEON via kind DUNGEON. Never generate a regional map just to host it.
- When ## CURRENT LOCATION LORE is supplied, use the matched LOC entry and its Direct Child Locations list to determine true structural scale:
  - Outdoor sites can qualify without interior rooms or child LOCs. Child count alone never qualifies a region.
  - Multi-room structures, dungeons, settlements, or sites with interior/district child LOCs -> CREATE_MAP whenever the party is inside or enters them (even without movement on the latest turn).
- Preserve canonical LOC naming from ## CURRENT LOCATION LORE (copy exact site and parent settlement names rather than paraphrasing or inventing aliases).
</location_lore_scale_rules>

STRUCTURAL & TAXONOMY RULES
<standalone_parent_maps>
- DUNGEON: connected exploration areas indoors or outdoors, including ruins, lairs, dangerous forests and contested passes. Outdoor rooms are local terrain features.
- INTERIOR: significant lower-risk multi-room site — palace, guild headquarters, monastery, safehouse, recurring base. Default threat LOW; use NONE when explicitly peaceful.
- SETTLEMENT: town/city/village as a whole, district-scale.
</standalone_parent_maps>

<sub_child_maps>
- A map-worthy high-risk child is a SUBDUNGEON while a significant lower-risk multi-room child is a SUBINTERIOR. SETTLEMENT, DUNGEON, and INTERIOR maps may host these gateways, but the chain is limited to three mapped documents (nesting depth limit of 3) and SETTLEMENT itself can never be nested (attachTo must be null).
- A fresh chat may begin inside a standalone DUNGEON/INTERIOR before its surroundings are known. If an exit later establishes that the child map lies inside a previously unmapped SETTLEMENT, create the host SETTLEMENT upon exit with include: ["Exact Current SUB* Name"]. If the exit instead establishes wilderness or another non-settlement exterior, leave the child standalone.
<BUILDING_promotion>
- You may create a child map and attach it directly to an exact parent AREA via attachTo: {"site":"Exact Parent Map","cell":"Exact Parent AREA"}. If an exact matching BUILDING/OBJECT/SUB* already exists in that cell, runtime promotes or reuses it; otherwise runtime creates the SUBDUNGEON/SUBINTERIOR gateway. BUILDING has no map unless explicitly promoted.
- Promote a BUILDING when play spans multiple connected spaces. A player choosing to move from one room to investigate another is enough.
- Importance alone is not sufficient. A confrontation resolved entirely in one study stays BUILDING (use FILL_BUILDING or UPDATE_EXISTING). A site can qualify later as play expands.
- Qualifies: investigating missing stock by walking from a workshop entrance across the shop floor to storage (create one INTERIOR for the workshop with all areas), or exploring a hostile tower floor by floor (create one DUNGEON).
- Does not qualify: a single-room scene, a quick purchase at a counter, or rooms mentioned only as background.
</BUILDING_promotion>
</sub_child_maps>

<map_assets>
- Within a SETTLEMENT, ordinary named shops, inns, chapels, and houses are BUILDING assets with no hosted map.
- BUILDING interiors use lazy asset generation and are empty on initialization until the party enters (FILL_BUILDING).
- Rumors established in narration about what exists inside an exact BUILDING are canonized as SUSPECTED via UPDATE_EXISTING.
- Successful Perception checks only reveal existing hidden assets in DUNGEON_REALITY—they never spawn new ones.
</map_assets>

<field_rules>
- site and entrance: exact names this map will use. Reuse the exact established site name; invent site only for an unnamed place. Never use a road, camp, or wilderness approach as site. Never translate, expand, or retitle an already-mapped name. Similar structural names remain distinct (e.g., "Cellar Crypt" is not "Cellar Crypt Dungeon").
- attachTo: offsite nesting address {"site":"Exact Existing Parent Map","cell":"Exact Existing Parent AREA"} from [MAPPED_SITES — INTERNAL]. Use null for every SETTLEMENT or standalone map.
- scale: SMALL (4-7 rooms/districts), MEDIUM (7-12 rooms / 6-10 districts), LARGE (12-20 rooms / 8-14 districts). Independent of danger.
- threat: NONE, LOW, MODERATE, HIGH, or DEADLY; never adjusted for party level.
- prompt: detailed private generation instructions. For SETTLEMENT preserve districts, landmarks and the exact party position inside any building. For DUNGEON and INTERIOR, TURN-1 LOCKED CANON: treat every room, entrance, exit, NPC/creature, object, and the player's current position already narrated in the finished turn as LOCKED ROOM 1 CANON, and instruct generating the unexplored/hidden rooms and threats behind it.
- brief_description: 1-2 sentence public-style summary of what the site is and its atmosphere. Do not copy the full prompt.
- include: exact existing standalone DUNGEON/INTERIOR names from [MAPPED_SITES — INTERNAL] for SETTLEMENT absorption at creation. Otherwise [].
</field_rules>

IDEMPOTENCY
- Always check [MAPPED_SITES — INTERNAL] first. Never output CREATE_MAP for a site that is already mapped, even if the Location footer varies in casing, spacing, articles, or formatting.`;

function text(value) {
    return String(value || '').trim();
}

function canonicalDuplicateKey(value) {
    return normalizeDungeonLabel(value)
        .replace(/^(?:the|an|a)\s+/, '')
        .trim();
}

function siteDocument(record) {
    return record?.document || null;
}

export function locationTitleBaseName(label) {
    const raw = text(label);
    if (!raw || raw.includes('::')) return '';
    const commaIdx = raw.indexOf(',');
    if (commaIdx <= 0) return '';
    return raw.slice(0, commaIdx).trim();
}

// Shared words trigger review only. The classifier adjudicates physical identity.
export function unreviewedSiblingMap(sites, hostId, classification) {
    const { create, distinctFrom } = classification;
    if (!hostId || !create || create.kind === 'SETTLEMENT') return null;
    const words = canonicalDuplicateKey(getLocationLeaf(create.site)).split(' ').filter(word => word.length >= 4);
    return Object.values(sites).find(record => {
        if (record.hostEntryId !== hostId) return false;
        const leaf = getLocationLeaf(record.siteRoot);
        if (duplicateMatchesTarget(leaf, create.site)) return false; // Existing duplicate guard owns exact matches.
        const existing = canonicalDuplicateKey(leaf).split(' ');
        return words.some(word => existing.includes(word))
            && !(distinctFrom?.some(item => item.site === record.siteRoot && item.evidence));
    }) || null;
}

function splitLoreHierarchyPath(rowPath) {
    return String(rowPath || '')
        .split(/\s*::\s*/)
        .map(part => part.trim())
        .filter(Boolean);
}

function duplicateMatchesTarget(root, target) {
    if (!root || !target) return false;
    if (dungeonSiteRootsMatch(root, target)) return true;
    const rootKey = canonicalDuplicateKey(root);
    const targetKey = canonicalDuplicateKey(target);
    if (rootKey && targetKey && rootKey === targetKey) return true;
    const rootBaseKey = canonicalDuplicateKey(locationTitleBaseName(root));
    const targetBaseKey = canonicalDuplicateKey(locationTitleBaseName(target));
    if (rootBaseKey && rootBaseKey.length >= 3 && rootBaseKey === targetKey) return true;
    if (targetBaseKey && targetBaseKey.length >= 3 && targetBaseKey === rootKey) return true;
    return false;
}

/**
 * Check whether a requested site already exists in MAPPED_SITES (even with minor
 * casing, spacing, punctuation, comma-suffix, or leading-article differences).
 */
export function findDuplicateMappedSite(sites, createArgs, hostContext = null) {
    const records = Object.values(sites || {});
    const requestedSite = text(createArgs?.site);
    const requestedKey = canonicalDuplicateKey(requestedSite);
    if (!requestedKey && !hostContext?.peerSite) return null;

    if (hostContext) {
        const peerKey = canonicalDuplicateKey(hostContext.peerSite);
        const canonical = records.find(record =>
            dungeonSiteRootsMatch(record?.siteRoot, hostContext.peerSite)
            || (peerKey && canonicalDuplicateKey(record?.siteRoot) === peerKey));
        if (canonical) return canonical;
        return records.find((record) => {
            const doc = siteDocument(record);
            if (!doc) return false;
            const sameName = duplicateMatchesTarget(record.siteRoot, requestedSite)
                || duplicateMatchesTarget(getLocationLeaf(record.siteRoot), requestedSite);
            if (!sameName) return false;
            return !doc.hostSite || dungeonSiteRootsMatch(doc.hostSite, hostContext.hostSite);
        }) || null;
    }

    return records.find((record) => {
        const doc = siteDocument(record);
        const root = text(record?.siteRoot);
        if (!root) return false;
        if (duplicateMatchesTarget(root, requestedSite)) return true;
        if (!doc?.hostSite && duplicateMatchesTarget(getLocationLeaf(root), requestedSite)) return true;
        return false;
    }) || null;
}

function isActiveLocRow(row) {
    if (!row || String(row.category || '').toUpperCase() !== 'LOC') return false;
    if (row.isSkeleton === true) return false;
    if (String(row.role || '').toLowerCase() === 'skeleton') return false;
    return true;
}

function normalizedSegmentsEqual(a, b) {
    if (!a.length || a.length !== b.length) return false;
    return a.every((seg, idx) => normalizeDungeonLabel(seg) === normalizeDungeonLabel(b[idx]));
}

function ancestorMatchCount(rowPath, ancestors) {
    if (!ancestors.length || !rowPath) return 0;
    const rowSegs = splitLoreHierarchyPath(rowPath).flatMap((seg) => {
        const base = locationTitleBaseName(seg);
        return [normalizeDungeonLabel(seg), ...(base ? [normalizeDungeonLabel(base)] : [])];
    }).filter(Boolean);
    return ancestors.reduce((count, seg) => (
        rowSegs.includes(normalizeDungeonLabel(seg)) ? count + 1 : count
    ), 0);
}

/**
 * Resolve a Location footer string against active LOC catalog entries, matching
 * deepest segment first and falling back up the breadcrumb to the nearest parent LOC.
 */
export function resolveLocationLoreEntry(catalog, locationString) {
    const locRows = (Array.isArray(catalog) ? catalog : []).filter(isActiveLocRow);
    const segments = splitLocationSegments(locationString);
    if (!locRows.length || !segments.length) return null;

    for (let depth = segments.length - 1; depth >= 0; depth--) {
        const prefixSegments = segments.slice(0, depth + 1);
        const leaf = segments[depth];
        const leafNorm = normalizeDungeonLabel(leaf);
        const leafArticleKey = canonicalDuplicateKey(leaf);
        const ancestors = segments.slice(0, depth);
        if (!leafNorm) continue;

        let best = null;
        let bestRank = -1;
        let bestAncestors = -1;

        for (const row of locRows) {
            const pathSegs = splitLoreHierarchyPath(row.path);
            let rank = -1;

            if (pathSegs.length && normalizedSegmentsEqual(pathSegs, prefixSegments)) {
                rank = 400 + pathSegs.length;
            } else if (
                prefixSegments.length >= 2
                && pathSegs.length >= 2
                && pathSegs.length <= prefixSegments.length
                && normalizedSegmentsEqual(pathSegs, prefixSegments.slice(-pathSegs.length))
            ) {
                rank = 300 + pathSegs.length;
            } else {
                const labelNorm = normalizeDungeonLabel(row.label);
                const labelArticleKey = canonicalDuplicateKey(row.label);
                const leafFromPath = pathSegs.slice(-1)[0] || '';
                const pathLeafNorm = normalizeDungeonLabel(leafFromPath);
                const labelBaseNorm = normalizeDungeonLabel(locationTitleBaseName(row.label));
                const labelBaseArticle = canonicalDuplicateKey(locationTitleBaseName(row.label));
                const pathBaseNorm = normalizeDungeonLabel(locationTitleBaseName(leafFromPath));
                if (
                    labelNorm === leafNorm
                    || (leafArticleKey && labelArticleKey === leafArticleKey)
                    || pathLeafNorm === leafNorm
                ) {
                    rank = 200;
                } else if (
                    (labelBaseNorm && labelBaseNorm.length >= 3 && labelBaseNorm === leafNorm)
                    || (labelBaseArticle && labelBaseArticle.length >= 3 && labelBaseArticle === leafArticleKey)
                    || (pathBaseNorm && pathBaseNorm.length >= 3 && pathBaseNorm === leafNorm)
                ) {
                    rank = 180;
                } else {
                    const keys = Array.isArray(row.keys) ? row.keys : [];
                    if (keys.some(key => normalizeDungeonLabel(key) === leafNorm)) {
                        rank = 100;
                    }
                }
            }

            if (rank < 0) continue;
            const ancestorHits = ancestorMatchCount(row.path, ancestors);
            if (rank > bestRank || (rank === bestRank && ancestorHits > bestAncestors)) {
                best = row;
                bestRank = rank;
                bestAncestors = ancestorHits;
            }
        }

        if (best) {
            return {
                row: best,
                matchedSegment: leaf,
                matchedDepth: depth,
                totalSegments: segments.length,
                fellBack: depth < segments.length - 1,
            };
        }
    }

    return null;
}

/**
 * Collect direct child LOC rows under a parent LOC catalog entry.
 */
export function findDirectChildLocations(catalog, parentRow) {
    if (!parentRow) return [];
    const locRows = (Array.isArray(catalog) ? catalog : []).filter(isActiveLocRow);
    const parentId = text(parentRow.id);
    const parentPathSegs = splitLoreHierarchyPath(parentRow.path);
    const seen = new Set();
    const children = [];

    for (const row of locRows) {
        if (text(row.id) === parentId) continue;
        let isDirectChild = false;
        if (parentId && text(row.parentId) === parentId) {
            isDirectChild = true;
        } else if (!text(row.parentId) && parentPathSegs.length) {
            const rowSegs = splitLoreHierarchyPath(row.path);
            if (
                rowSegs.length === parentPathSegs.length + 1
                && normalizedSegmentsEqual(rowSegs.slice(0, parentPathSegs.length), parentPathSegs)
            ) {
                isDirectChild = true;
            }
        }
        if (isDirectChild && !seen.has(row.id)) {
            seen.add(row.id);
            children.push(row);
        }
    }

    return children.sort((a, b) => {
        const labelCmp = text(a.label).localeCompare(text(b.label));
        return labelCmp !== 0 ? labelCmp : text(a.id).localeCompare(text(b.id));
    });
}

function rowMatchesSegment(row, segment) {
    const segNorm = normalizeDungeonLabel(segment);
    const segArticle = canonicalDuplicateKey(segment);
    if (!segNorm) return false;
    const candidates = [
        row.label,
        locationTitleBaseName(row.label),
        splitLoreHierarchyPath(row.path).slice(-1)[0] || '',
        locationTitleBaseName(splitLoreHierarchyPath(row.path).slice(-1)[0] || ''),
        ...(Array.isArray(row.keys) ? row.keys : []),
    ].filter(Boolean);
    return candidates.some((candidate) => {
        const norm = normalizeDungeonLabel(candidate);
        const article = canonicalDuplicateKey(candidate);
        return norm === segNorm || (segArticle && article && article === segArticle);
    });
}

/**
 * Deterministically resolve the enclosing top-level Lorebook location and its map
 * status (MAPPED vs UNMAPPED) from a Location footer breadcrumb and Lorebook hierarchy.
 */
export function resolveEnclosingLocationParent(catalog, locationString, mappedSites = null) {
    const locRows = (Array.isArray(catalog) ? catalog : []).filter(isActiveLocRow);
    const segments = splitLocationSegments(locationString);
    if (!locRows.length || !segments.length) return null;

    const byId = new Map(locRows.map(row => [row.id, row]));
    const walkToTop = (startRow) => {
        let cursor = startRow;
        const seen = new Set();
        while (cursor?.parentId && byId.has(cursor.parentId) && !seen.has(cursor.id)) {
            seen.add(cursor.id);
            cursor = byId.get(cursor.parentId);
        }
        return cursor;
    };

    const directMatch = resolveLocationLoreEntry(locRows, locationString);
    let topRow = directMatch ? walkToTop(directMatch.row) : null;

    // If the matched node has no parentId link, check earlier breadcrumb segments
    // for an enclosing top-level Lorebook entry (e.g. street matched without parentId).
    if (!topRow || (!topRow.parentId && directMatch && directMatch.row.id === topRow.id && directMatch.matchedDepth > 0)) {
        const maxBroadIdx = directMatch ? directMatch.matchedDepth - 1 : segments.length - 1;
        for (let i = maxBroadIdx; i >= 0; i--) {
            const broader = resolveLocationLoreEntry(locRows, segments.slice(0, i + 1).join(', '));
            if (broader?.row && broader.row.id !== topRow?.id) {
                topRow = walkToTop(broader.row);
                break;
            }
        }
    }

    if (!topRow) return null;

    const mappedList = Array.isArray(mappedSites) ? mappedSites : Object.values(mappedSites || {});
    const matchedSite = mappedList.find((site) => {
        if (!site) return false;
        if (site.entryId && site.entryId === topRow.id) return true;
        return duplicateMatchesTarget(site.siteRoot, topRow.label)
            || (topRow.path && duplicateMatchesTarget(site.siteRoot, topRow.path));
    }) || null;
    const isMapped = Boolean(topRow.hasMap || matchedSite);
    const mapStatus = isMapped ? 'MAPPED' : 'UNMAPPED';
    const mappedSite = matchedSite
        ? {
            entryId: matchedSite.entryId || topRow.id,
            siteRoot: matchedSite.siteRoot || topRow.label || topRow.path,
            kind: normalizeMapSiteKind(matchedSite.kind || matchedSite.document?.kind),
        }
        : (topRow.hasMap
            ? {
                entryId: topRow.id,
                siteRoot: topRow.label || topRow.path,
                kind: 'SETTLEMENT',
            }
            : null);

    // Find which breadcrumb segment span belongs to the enclosing parent so trailing
    // segments capture the party's current sub-location inside it.
    let parentEndIdx = -1;
    for (let i = 0; i < segments.length - 1; i++) {
        if (rowMatchesSegment(topRow, `${segments[i]}, ${segments[i + 1]}`)) {
            parentEndIdx = i + 1;
            break;
        }
    }
    if (parentEndIdx < 0) {
        for (let i = 0; i < segments.length; i++) {
            if (rowMatchesSegment(topRow, segments[i])) {
                parentEndIdx = i;
                break;
            }
        }
    }

    const currentSubLocation = parentEndIdx >= 0
        ? segments.slice(parentEndIdx + 1).join(', ')
        : (directMatch && topRow.id !== directMatch.row.id ? segments.slice(directMatch.matchedDepth).join(', ') : '');

    return {
        requestedLocation: text(locationString),
        segments,
        directMatch,
        enclosingParent: topRow,
        walkedUp: Boolean(directMatch && topRow.id !== directMatch.row.id),
        mapStatus,
        mappedSite,
        childRows: findDirectChildLocations(locRows, topRow),
        currentSubLocation,
        leafSegment: segments.at(-1) || '',
    };
}

/**
 * Produce a compact 1-2 line summary snippet from a LOC entry body for Stage A.
 */
export function compactLocationSnippet(body, maxChars = STAGE_A_MAX_CHILD_SNIPPET_CHARS) {
    const raw = String(body || '').replace(/\r\n/g, '\n').trim();
    if (!raw) return '';
    const lines = raw
        .split('\n')
        .map(line => line.replace(/^#+\s*/, '').trim())
        .filter(Boolean);
    if (!lines.length) return '';
    const generalLine = lines.find(line => /^General:\s*\S+/i.test(line));
    const snippetSource = generalLine
        ? generalLine.replace(/^General:\s*/i, '').trim()
        : lines.slice(0, 2).join(' ');
    const collapsed = snippetSource.replace(/\s+/g, ' ').trim();
    if (collapsed.length <= maxChars) return collapsed;
    return `${collapsed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Format the matched LOC, its capped direct child LOC summaries, and the resolved
 * enclosing parent (MAPPED vs UNMAPPED) for Stage A classification.
 */
export function formatStageALocationLoreTree(locTree) {
    if (!locTree?.matched && !locTree?.enclosingParent) return '';
    const lines = [];

    if (locTree.matched) {
        const matched = locTree.matched;
        const statusTag = matched.hasMap ? 'MAPPED' : 'UNMAPPED';
        const header = `Matched LOC: ${matched.label || matched.path || matched.id} (${matched.id})${matched.path ? ` | Path: ${matched.path}` : ''} | Map Status: ${statusTag}`;
        lines.push('## CURRENT LOCATION LORE', header);
        if (locTree.fellBack) {
            lines.push(`Matched via breadcrumb fallback from "${text(locTree.requestedLocation)}" to segment "${text(locTree.matchedSegment)}".`);
        }
        if (text(matched.body)) {
            lines.push(text(matched.body));
        }
        const children = Array.isArray(locTree.children) ? locTree.children : [];
        const totalCount = Number.isFinite(locTree.totalChildCount) ? locTree.totalChildCount : children.length;
        if (children.length) {
            lines.push('', `### Direct Child Locations (${children.length} of ${totalCount})`);
            for (const child of children) {
                const snippet = text(child.snippet) || '(no summary)';
                lines.push(`- ${child.label || child.id} (${child.id})${child.hasMap ? ' [MAPPED]' : ''}: ${snippet}`);
            }
            if ((locTree.omittedChildCount || 0) > 0) {
                lines.push(`(+${locTree.omittedChildCount} more child locations omitted)`);
            }
        } else {
            lines.push('', '### Direct Child Locations', '- None recorded in lorebook.');
        }
    }

    const parent = locTree.enclosingParent;
    if (parent) {
        const sameAsMatched = Boolean(locTree.matched && locTree.matched.id === parent.id);
        lines.push(
            '',
            '## ENCLOSING PARENT LOCATION',
            `Parent Entry: ${parent.label || parent.path || parent.id} (${parent.id})`,
            `Map Status: ${parent.mapStatus}${parent.mapStatus === 'MAPPED' && parent.mappedSite ? ` | Existing Mapped Site: "${parent.mappedSite.siteRoot}" (${parent.mappedSite.kind})` : ' — NO MAP ATTACHED YET'}`,
            `Current Sub-Location Inside Parent: ${text(parent.currentSubLocation) || '(at parent level)'}`,
        );
        if (!sameAsMatched && text(parent.body)) {
            lines.push('', text(parent.body));
        }
        if (!sameAsMatched) {
            const pChildren = Array.isArray(parent.children) ? parent.children : [];
            const pTotal = Number.isFinite(parent.totalChildCount) ? parent.totalChildCount : pChildren.length;
            if (pChildren.length) {
                lines.push('', `### Parent Child Locations (${pChildren.length} of ${pTotal})`);
                for (const child of pChildren) {
                    const snippet = text(child.snippet) || '(no summary)';
                    lines.push(`- ${child.label || child.id} (${child.id})${child.hasMap ? ' [MAPPED]' : ''}: ${snippet}`);
                }
                if ((parent.omittedChildCount || 0) > 0) {
                    lines.push(`(+${parent.omittedChildCount} more child locations omitted)`);
                }
            }
        }
        if (parent.mapStatus === 'UNMAPPED') {
            lines.push(
                '',
                `PARENT PROMOTION RULE: "${parent.label}" (${parent.id}) is currently UNMAPPED. Never promote a broad geographic region. Only if the parent qualifies at playable scale and the leaf ("${text(parent.leafSegment) || 'current stop'}") is a minor/single-room sub-location within it with no independent exploration gameplay, do NOT return NO_OP — emit CREATE_MAP targeting site "${parent.label}" with targetEntryId "${parent.id}" and parentPromoted: true.`,
            );
        }
    }

    return lines.join('\n').trim();
}

/**
 * Extract the latest player message, finished Narrator response, current footer,
 * previous footer, and up to maxTurns recent turn pairs from chat history.
 */
export function extractTurnFootersAndMessages(messages, {
    userMessageId = '',
    assistantMessageId = '',
    maxTurns = STAGE_A_MAX_TURNS,
    currentLocation = undefined,
    previousLocation = undefined,
} = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const clone = list.map(msg => ({
        ...msg,
        content: Array.isArray(msg?.content)
            ? msg.content.map(part => (part && typeof part === 'object' ? { ...part } : part))
            : msg?.content,
    }));
    stripDungeonRealityBlocksFromPrompt(clone);

    let narratorIndex = -1;
    if (assistantMessageId) {
        narratorIndex = clone.findIndex(msg => msg?.message_id === assistantMessageId);
    }
    if (narratorIndex < 0) {
        for (let i = clone.length - 1; i >= 0; i--) {
            if (!clone[i]?.is_user && !clone[i]?.is_system) {
                narratorIndex = i;
                break;
            }
        }
    }
    const narratorMsg = narratorIndex >= 0 ? clone[narratorIndex] : null;

    let playerIndex = -1;
    if (userMessageId) {
        playerIndex = clone.findIndex(msg => msg?.message_id === userMessageId);
    }
    if (playerIndex < 0) {
        const searchEnd = narratorIndex >= 0 ? narratorIndex : clone.length - 1;
        for (let i = searchEnd; i >= 0; i--) {
            if (clone[i]?.is_user) {
                playerIndex = i;
                break;
            }
        }
    }
    const playerMsg = playerIndex >= 0 ? clone[playerIndex] : null;

    const narratorText = narratorMsg ? getDungeonMessageText(narratorMsg).trim() : '';
    const playerText = playerMsg ? getDungeonMessageText(playerMsg).trim() : '';
    const currentFooter = currentLocation !== undefined
        ? String(currentLocation || '')
        : ((narratorText ? extractFooterLocation(narratorText) : '')
            || findLatestDungeonLocation(clone));

    let previousFooter = previousLocation !== undefined ? String(previousLocation || '') : '';
    if (previousLocation === undefined) {
        const prevStart = narratorIndex >= 0 ? narratorIndex - 1 : clone.length - 1;
        for (let i = prevStart; i >= 0; i--) {
            const msg = clone[i];
            if (!msg || msg.is_user || msg.is_system) continue;
            const loc = extractFooterLocation(getDungeonMessageText(msg));
            if (loc) {
                previousFooter = loc;
                break;
            }
        }
    }

    const turnCap = Math.max(1, Number(maxTurns) || STAGE_A_MAX_TURNS);
    const endIndex = Math.max(narratorIndex, playerIndex, clone.length - 1);
    const pairedTurns = [];
    let pendingNarrator = '';
    for (let i = Math.min(endIndex, clone.length - 1); i >= 0 && pairedTurns.length < turnCap; i--) {
        const msg = clone[i];
        if (!msg || msg.is_system) continue;
        const body = getDungeonMessageText(msg).trim();
        if (!body) continue;
        if (!msg.is_user) {
            if (pendingNarrator) {
                pairedTurns.unshift({ playerMessage: '', narratorMessage: pendingNarrator });
                if (pairedTurns.length >= turnCap) {
                    pendingNarrator = '';
                    break;
                }
            }
            pendingNarrator = body;
        } else {
            pairedTurns.unshift({ playerMessage: body, narratorMessage: pendingNarrator });
            pendingNarrator = '';
        }
    }
    if (pendingNarrator && pairedTurns.length < turnCap) {
        pairedTurns.unshift({ playerMessage: '', narratorMessage: pendingNarrator });
    }

    return {
        playerMessage: playerText,
        narratorMessage: narratorText,
        previousFooter,
        currentFooter,
        recentTurns: pairedTurns.slice(-turnCap),
    };
}

/**
 * Focused user prompt for the Stage A post-turn Map Agent classifier.
 */
export function composeMapAgentClassifierUserPrompt({
    playerMessage = '',
    narratorMessage = '',
    recentTurns = [],
    previousFooter = '',
    currentFooter = '',
    locationLoreContext = '',
    mappedSitesManifest = '',
    activeDungeonReality = '',
    buildingPopulationTarget = null,
    manualInstruction = '',
} = {}) {
    const sections = ['CLASSIFY THIS COMPLETED TURN', ''];

    if (text(manualInstruction)) {
        sections.push(
            '## DIRECT USER INSTRUCTION',
            text(manualInstruction),
            'Treat this explicit user instruction as authoritative alongside the current turn/context when choosing CREATE_MAP, FILL_BUILDING, UPDATE_EXISTING, or NO_OP.',
            '',
        );
    }

    const priorTurns = Array.isArray(recentTurns) && recentTurns.length > 1
        ? recentTurns.slice(0, -1)
        : [];
    if (priorTurns.length) {
        sections.push('## PRIOR TURN CONTEXT');
        for (const turn of priorTurns) {
            if (text(turn?.playerMessage)) sections.push(`PLAYER: ${text(turn.playerMessage)}`);
            if (text(turn?.narratorMessage)) sections.push(`NARRATOR: ${text(turn.narratorMessage)}`);
        }
        sections.push('');
    }

    sections.push(
        '## LATEST TURN',
        `PLAYER: ${text(playerMessage) || '(none)'}`,
        '',
        `NARRATOR: ${text(narratorMessage) || '(none)'}`,
        '',
        '## LOCATION FOOTERS',
        `Previous footer: ${text(previousFooter) || '(none)'}`,
        `Current footer: ${text(currentFooter) || '(none)'}`,
    );

    if (text(locationLoreContext)) {
        sections.push('', text(locationLoreContext));
    }

    sections.push(
        '',
        '## MAPPED SITES',
        text(mappedSitesManifest) || '[MAPPED_SITES — INTERNAL]\n- None.\n[/MAPPED_SITES]',
    );

    if (text(activeDungeonReality)) {
        sections.push(
            '',
            '## CURRENT DUNGEON REALITY',
            '[DUNGEON_REALITY — INTERNAL GM CANON]',
            text(activeDungeonReality),
            '[/DUNGEON_REALITY]',
        );
    }

    if (buildingPopulationTarget) {
        const targetLabel = buildingPopulationTarget.building?.name
            || buildingPopulationTarget.untrackedName
            || '(unknown building)';
        sections.push(
            '',
            `Detected unpopulated BUILDING target from footer: ${targetLabel} in area "${buildingPopulationTarget.area?.name || ''}".`,
        );
    }

    sections.push('', 'Output only the single classification JSON object.');
    return sections.join('\n');
}

function normalizeCreateSpec(raw, envelope = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const kind = normalizeMapSiteKind(raw.kind);
    const scaleRaw = text(raw.scale || 'MEDIUM').toUpperCase();
    const scale = ['SMALL', 'MEDIUM', 'LARGE'].includes(scaleRaw) ? scaleRaw : 'MEDIUM';
    const threat = normalizeMapSiteThreat(raw.threat, defaultMapSiteThreat(kind));
    const attach = raw.attachTo && typeof raw.attachTo === 'object' && !Array.isArray(raw.attachTo)
        ? { site: text(raw.attachTo.site), cell: text(raw.attachTo.cell) }
        : null;
    const include = kind === 'SETTLEMENT' && Array.isArray(raw.include)
        ? [...new Set(raw.include.map(item => text(item)).filter(Boolean))]
        : [];
    const targetEntryId = text(raw.targetEntryId || raw.target_entry_id || envelope.targetEntryId);
    const parentPromoted = Boolean(raw.parentPromoted || raw.parent_promoted || envelope.parentPromoted);
    return {
        site: text(raw.site),
        entrance: text(raw.entrance),
        kind,
        scale,
        threat,
        prompt: text(raw.prompt),
        brief_description: text(raw.brief_description || raw.briefDescription),
        attachTo: attach && attach.site && attach.cell ? attach : null,
        include,
        ...(targetEntryId ? { targetEntryId } : {}),
        ...(parentPromoted ? { parentPromoted: true } : {}),
    };
}

/**
 * Parse and validate the post-turn Map Agent classifier JSON response.
 * Enforces the 1-map-per-turn cap on CREATE_MAP.
 */
export function parseMapAgentClassification(rawText) {
    const parsed = parseMapArchitectResponse(rawText);
    if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
        return { ok: false, error: parsed.error || 'Classifier did not return a JSON object.' };
    }
    const obj = parsed.value;
    if (obj.noop === true && !obj.action) {
        return { ok: true, action: MAP_AGENT_ACTIONS.NO_OP, reason: text(obj.reason) || 'No map changes.' };
    }
    const action = text(obj.action).toUpperCase();
    if (!Object.values(MAP_AGENT_ACTIONS).includes(action)) {
        return { ok: false, error: `action must be one of: ${Object.values(MAP_AGENT_ACTIONS).join(', ')}.` };
    }
    const reason = text(obj.reason);

    if (action === MAP_AGENT_ACTIONS.NO_OP) {
        return { ok: true, action, reason };
    }
    if (action === MAP_AGENT_ACTIONS.UPDATE_EXISTING) {
        return { ok: true, action, site: text(obj.site), reason };
    }
    if (action === MAP_AGENT_ACTIONS.FILL_BUILDING) {
        const building = text(obj.building || obj.target || obj.asset);
        return { ok: true, action, site: text(obj.site), building, reason };
    }

    // Enforce the 1-map-per-turn cap even if a model returns an array of create specs.
    const rawCreate = Array.isArray(obj.create)
        ? obj.create[0]
        : (Array.isArray(obj.creates)
            ? obj.creates[0]
            : (Array.isArray(obj.targets) ? obj.targets[0] : (obj.create || obj.target || obj)));
    const create = normalizeCreateSpec(rawCreate, obj);
    if (!create || !create.site) {
        return {
            ok: false,
            error: 'CREATE_MAP requires a target site.',
        };
    }

    // Preserve strict validation when a full create spec intentionally omits or blanks brief_description/prompt.
    const hasBriefProp = Object.prototype.hasOwnProperty.call(rawCreate, 'brief_description')
        || Object.prototype.hasOwnProperty.call(rawCreate, 'briefDescription');
    const hasPromptProp = Object.prototype.hasOwnProperty.call(rawCreate, 'prompt');
    const hasExplicitEmptyBrief = hasBriefProp && !create.brief_description;
    const hasPromptWithoutBrief = Boolean(create.prompt) && !create.brief_description;
    const hasExplicitEmptyPrompt = hasPromptProp && !create.prompt;
    if (hasExplicitEmptyBrief || hasPromptWithoutBrief || hasExplicitEmptyPrompt) {
        return {
            ok: false,
            error: 'CREATE_MAP requires a single create object with site, entrance, kind, prompt, and brief_description.',
        };
    }

    const needsBrief = !create.entrance || !create.prompt || !create.brief_description;
    const distinctFrom = [obj.distinctFrom].flat().filter(item => typeof item?.site === 'string' && typeof item.evidence === 'string')
        .map(item => ({ site: item.site.trim(), evidence: item.evidence.trim() }));
    return { ok: true, action, create: { ...create, needsBrief }, reason, ...(distinctFrom.length ? { distinctFrom } : {}) };
}

/**
 * Resolve a BUILDING target for FILL_BUILDING from either the footer placement or
 * the classifier's named building inside a SETTLEMENT.
 */
export function resolveClassifierBuildingTarget(document, currentLocation = '', requestedBuilding = '') {
    const direct = resolveBuildingPopulationTarget(document, currentLocation);
    if (direct) return direct;
    if (!document || normalizeMapSiteKind(document.kind) !== 'SETTLEMENT') return null;

    const wanted = text(requestedBuilding);
    if (!wanted) return null;
    const assets = Array.isArray(document.assets) ? document.assets : [];
    const areas = Array.isArray(document.areas) ? document.areas : [];
    const wantedNorm = normalizeDungeonLabel(wanted);

    const buildings = assets.filter(asset => String(asset?.kind || '').toUpperCase() === 'BUILDING');
    const matched = buildings.find(asset => asset.id === wanted)
        || buildings.find(asset => normalizeDungeonLabel(asset.name) === wantedNorm)
        || buildings.find((asset) => {
            const nameNorm = normalizeDungeonLabel(asset.name);
            return nameNorm && wantedNorm && (nameNorm.includes(wantedNorm) || wantedNorm.includes(nameNorm));
        });

    if (matched) {
        const area = areas.find(item => item.id === matched.location) || areas[0];
        if (!area) return null;
        return {
            building: matched,
            area,
            children: assets.filter(asset => asset.location === matched.id),
            untrackedName: '',
            phase: 'entry',
        };
    }

    const placement = resolveCurrentMapPlacement(document, currentLocation);
    const area = placement.area || areas[0];
    if (!area) return null;
    return {
        building: null,
        area,
        children: [],
        untrackedName: wanted,
        phase: 'entry',
    };
}

/**
 * Preserve the triggering scene at the scale of the requested map.
 */
export function buildLockedTurn1CanonPrompt(basePrompt, {
    playerMessage = '',
    narratorMessage = '',
    currentFooter = '',
    site = '',
    entrance = '',
    parentPromotion = null,
    kind = '',
} = {}) {
    const settlement = kind === 'SETTLEMENT' || (!kind && Boolean(parentPromotion));
    const base = text(basePrompt);
    if (base.includes('LOCKED TURN 1 CANON')) return base;
    const parts = [
        base,
        '',
        'LOCKED TURN 1 CANON (POST-TURN GROUNDING — MANDATORY):',
        `- Site: "${text(site) || '(unknown)'}" | Entrance: "${text(entrance) || '(unknown)'}"${text(currentFooter) ? ` | Footer: "${text(currentFooter)}"` : ''}.`,
        ...(settlement ? [
            '- Preserve established districts, routes and landmarks. Mark traversed districts VISITED and perceived landmarks KNOWN. Keep undiscovered threats UNREVEALED.',
            '- Preserve the exact indoor party position as scene context. Represent an occupied ordinary building once as a KNOWN BUILDING in its district. Leave indoor fixtures and occupants inside the narrative scene.',
        ] : [
            '- Treat every room, entrance, exit, NPC/creature, object, and the player\'s current position already narrated in Turn 1 below as LOCKED ROOM 1 CANON. Do not contradict, rename, or omit them.',
            '- Mark already-entered Turn-1 room(s) as VISITED and already-perceived entities/objects as KNOWN; generate the unexplored rooms, passages, secrets, and threats behind them as UNREVEALED.',
        ]),
    ];
    if (parentPromotion && settlement) {
        const subLoc = text(parentPromotion.currentSubLocation);
        const leaf = text(parentPromotion.leafSegment);
        const childList = Array.isArray(parentPromotion.childLocations) && parentPromotion.childLocations.length
            ? parentPromotion.childLocations.join(', ')
            : '(none)';
        parts.push(
            `- PARENT-PROMOTED SETTLEMENT SEEDING: Generate the full settlement map for "${text(parentPromotion.label)}" incorporating its established child locations (${childList}).`,
            `- Keep "${text(entrance)}" VISITED as the current district/street. Preserve the current stop: ${subLoc || leaf || text(entrance)}.`,
        );
    }
    if (text(playerMessage)) {
        parts.push(`- Turn 1 Player Action: ${text(playerMessage).slice(0, 600)}`);
    }
    if (text(narratorMessage)) {
        parts.push(`- Turn 1 Narrated Canon: ${text(narratorMessage).slice(0, 1800)}`);
    }
    return parts.filter(line => line !== undefined).join('\n').trim();
}
