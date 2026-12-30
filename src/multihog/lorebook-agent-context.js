import { isReferenceOnlyEntry, isSkeletonEntry } from '../../public/scripts/extensions/multihog/src/state/lore-entry-role.js';
import { extractCharacterBlock } from '../../public/scripts/extensions/multihog/src/state/router-utils.js';
import { getNpcRelationshipMax } from '../../public/scripts/extensions/multihog/src/state/relationship-math.js';
import { isLocationMappingEnabled, isWorldMapsEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { occupiedLocationChain } from './spatial-context.js';
import { findLatestDungeonLocation, isOpenCountryLocation, listMappedSiteDocuments, normalizeDungeonLabel, normalizeMapSiteKind, pickActiveSiteForLocation }
    from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { formatEntityBody } from '../lorebooks/entity-fields.js';
import { MultihogStateError } from './errors.js';

export const visibleLorebookCatalog = catalog => catalog.filter(row => !isSkeletonEntry(row) && !isReferenceOnlyEntry(row));

export function lorebookVisibleContent(content, fields = null) {
    return formatEntityBody(fields || [], content);
}

export function scopedActiveLoreIds(scope, catalog) {
    const known = new Set(catalog.map(row => row.id));
    return [...new Set(['activeRouterKeys', 'keywordActivatedKeys', 'pinnedRouterKeys']
        .flatMap(key => scope[key] || []))].filter(id => known.has(id));
}

function entryBlock(row, settings, newly, pinned, occupied) {
    const tags = `${pinned ? ' [PINNED]' : ''}${occupied ? ' [CURRENT LOCATION — AUTO-ACTIVE]' : ''}`;
    let block = `### [${newly ? 'NEWLY ACTIVATED' : 'ACTIVE'}] ${row.path || row.entry.comment || row.id}${tags}\nID: ${row.id}\nContent: ${lorebookVisibleContent(row.entry.content, row.fields)}`;
    const rel = settings.npcRelationshipBars && settings.npcRelationshipValues?.[row.id];
    if (rel) block += `\n[Current Relations: Friendship ${Number(rel.friendship) || 0}, Affection ${Number(rel.affection) || 0}; range ±${getNpcRelationshipMax(settings)}. Reference only: this Agent cannot award ongoing relationship changes.]`;
    return block;
}

/** Read full bodies only for the scoped active pool; no inactive-book snapshot or seed stamp. */
export function composeLorebookAgentContext({ lore, catalog, scope, settings, messages, spatialOccupancy = undefined }) {
    const activeIds = scopedActiveLoreIds(scope, catalog);
    const known = new Set(catalog.map(row => row.id));
    const occupiedIds = isWorldMapsEnabled(settings)
        ? occupiedLocationChain(catalog.filter(row => String(row.category || '').toUpperCase() === 'LOC' && !row.isSkeleton), messages, { spatialOccupancy })
            .map(row => row.id)
            .filter(id => known.has(id))
        : [];
    const occupiedSet = new Set(occupiedIds);
    const effectiveActiveIds = [...new Set([...activeIds, ...occupiedIds])];
    const rows = lore.readEntries(effectiveActiveIds);
    const pinned = new Set(scope.pinnedRouterKeys || []);
    const newly = new Set(scope.keywordActivatedKeys || []);
    const currentLocation = spatialOccupancy !== undefined
        ? String(spatialOccupancy?.locationText || '')
        : findLatestDungeonLocation(messages);
    const openCountry = spatialOccupancy !== undefined
        ? Boolean(spatialOccupancy?.isOpenCountry)
        : isOpenCountryLocation(currentLocation);
    const mappedById = typeof lore.getMap === 'function'
        ? new Map(rows.filter(row => String(row.category).toUpperCase() === 'LOC')
            .map(row => [row.id, lore.getMap(row.id)]).filter(([, map]) => map?.document))
        : null;
    const sites = isLocationMappingEnabled(settings) ? rows.flatMap(row => {
        if (String(row.category).toUpperCase() !== 'LOC') return [];
        const stored = mappedById?.get(row.id);
        if (stored) {
            return [{
                uid: row.entry.uid,
                entryId: row.id,
                hostEntryId: stored.hostEntryId,
                hostAreaId: stored.hostAreaId,
                siteRoot: stored.document.site || row.path || row.entry.comment || row.id,
                kind: normalizeMapSiteKind(stored.document.kind),
                document: stored.document,
            }];
        }
        return listMappedSiteDocuments({ [row.entry.uid]: row.entry }, row.book).map(site => ({ ...site, entryId: row.id }));
    }) : [];
    const currentSite = spatialOccupancy?.kind === 'mapped' && spatialOccupancy.siteId
        ? sites.find(site => site.entryId === spatialOccupancy.siteId) || null
        : (spatialOccupancy?.isOpenCountry || spatialOccupancy?.isUncertain ? null : pickActiveSiteForLocation(sites, currentLocation));
    if (currentSite && sites.filter(site => normalizeDungeonLabel(site.siteRoot) === normalizeDungeonLabel(currentSite.siteRoot)).length > 1) {
        throw new MultihogStateError('More than one active scoped map has this canonical site name.', 'MAP_SITE_AMBIGUOUS', 409);
    }
    const mappedNote = currentSite ? `## MAPPED SITE\nThe party is inside mapped site "${currentSite.siteRoot}" (${currentSite.entryId}). Map occupancy is maintained by the Map Updater. Never emit MAP blocks, map commands or private occupancy in lore. This active root does not consume an activation slot.` : '';
    const occupiedLabels = rows.filter(row => occupiedSet.has(row.id))
        .map(row => `${row.path || row.entry.comment || row.id} (${row.id})`);
    const openCountryNote = openCountry
        ? 'The party is currently in open country ([OPEN]) inside the occupied T1 territory without a T2 site. Never create a LOC record named "[OPEN]". Route incidental travel, roadside, and camp chronicles to the deepest occupied T1 territory unless a distinct persistent T2 site was genuinely established.'
        : '';
    const occupiedNote = [
        occupiedLabels.length
            ? `## CURRENT LOCATION ANCHORS\nAuto-active for the party's current location chain: ${occupiedLabels.join(', ')}. These do NOT consume an activation slot and are already active for the Narrator. Do not include them in activate or deactivate.`
            : '',
        openCountryNote ? (occupiedLabels.length ? openCountryNote : `## CURRENT LOCATION ANCHORS\n${openCountryNote}`) : '',
    ].filter(Boolean).join('\n');
    const character = extractCharacterBlock(settings.currentMemo);
    const quests = String(settings.currentMemo || '').match(/\[QUESTS\][\s\S]*?\[\/QUESTS\]/i)?.[0] || 'None.';
    const time = String(settings.currentMemo || '').match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i)?.[1]?.trim() || 'Unknown';
    return {
        activeIds: effectiveActiveIds,
        occupiedIds,
        unpinnedCount: activeIds.filter(id => !pinned.has(id) && id !== currentSite?.entryId && !occupiedSet.has(id)).length,
        activeMemory: rows.filter(row => occupiedSet.has(row.id) || !newly.has(row.id))
            .map(row => entryBlock(row, settings, false, pinned.has(row.id), occupiedSet.has(row.id))).join('\n\n'),
        newlyActivated: rows.filter(row => !occupiedSet.has(row.id) && newly.has(row.id))
            .map(row => entryBlock(row, settings, true, pinned.has(row.id), false)).join('\n\n'),
        context: [
            `## CURRENT LOCATION\n${currentLocation || 'Unknown'}\nAuthoritative committed occupancy. If the latest narration clearly entered a named interior (chapel, inn, shop, house, alley) not yet mapped, record its established facts accurately.`,
            `## CURRENT TIME\n${time}`,
            occupiedNote,
            mappedNote,
            `## ACTIVE QUESTS\n${quests}`,
            character && `## PLAYER CHARACTER SHEET (committed reference)\nUse this current mechanical sheet as ground truth for equipped gear; it does not authorize editing player-owned identity fields.\n${character}`,
        ].filter(Boolean).join('\n\n'),
    };
}

/** Explicit body search uses FTS candidates, but observations and matches exclude private map data. */
export function searchLorebookVisibleBodies(lore, catalog, query) {
    const bookNames = [...new Set(catalog.map(row => row.book))];
    const byId = new Map(catalog.map(row => [row.id, row]));
    const candidates = lore.searchEntries(query, { bookNames, limit: 100 }).filter(row => byId.has(row.id));
    const fold = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
    const tokens = fold(query).match(/[\p{L}\p{N}_]+/gu) || [];
    const literal = query.trim().length < 3 || /[^\p{L}\p{N}_\s-]/u.test(query);
    return lore.readEntries(candidates.map(row => row.id)).flatMap(row => {
        const content = lorebookVisibleContent(row.entry.content, row.fields);
        const metadata = byId.get(row.id);
        const haystack = fold(`${row.id}\n${metadata.label}\n${(metadata.keys || []).join(' ')}\n${content}`);
        const words = haystack.match(/[\p{L}\p{N}_]+/gu) || [];
        const matched = literal ? haystack.includes(fold(query.trim())) : tokens.length && tokens.every(token => words.some(word => word.startsWith(token)));
        return matched ? [{ id: row.id, label: metadata.label, excerpt: content.slice(0, 240) }] : [];
    }).slice(0, 20);
}
