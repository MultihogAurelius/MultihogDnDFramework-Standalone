const MAX_ITEMS = 32;
const MAX_TEXT_LENGTH = 280;
const MAX_LABEL_LENGTH = 120;

const MAP_JOB_KINDS = new Set(['map-updater', 'map-evolution', 'map-architect']);
const INTERNAL_COMPONENT_PATH_RE = /(?:Watermark|LastRunTurn|LastRunChatLength|LastRunAt|LastSiteRoot|PendingExitRoot|LastSiteId|LastFiredBySite|NextDueBySite|CreationFailuresBySite)$/i;

function clip(value, max = MAX_TEXT_LENGTH) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1).trimEnd()}…`;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function cleanStr(value) {
    return String(value ?? '').trim();
}

function normKey(value) {
    return cleanStr(value).toLowerCase();
}

function normalizeCount(value) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n >= 1 ? n : 1;
}

function resolveOpEntryId(operation, index, createdByIndex) {
    if (operation?.op === 'create') return createdByIndex.get(index) || null;
    if (operation?.op === 'consolidate') return operation.survivorId || null;
    return operation?.id || null;
}

function lookupEntryLabel(database, scopeId, entryId) {
    if (!database || !scopeId || !entryId) return '';
    try {
        const row = database.prepare(`SELECT e.label FROM entries e
            JOIN scope_books s ON s.lorebook_id = e.lorebook_id
            WHERE s.scope_id = ? AND e.public_id = ? COLLATE NOCASE`).get(scopeId, entryId);
        return typeof row?.label === 'string' ? clip(row.label, 80) : '';
    } catch {
        return '';
    }
}

function formatPatchFields(operation) {
    const parts = [];
    if (operation.label !== undefined) parts.push(`label="${clip(operation.label, 60)}"`);
    if (Array.isArray(operation.keys)) parts.push(`keys=[${operation.keys.map(key => clip(key, 30)).slice(0, 6).join(', ')}]`);
    if (operation.parentId !== undefined) parts.push(`parent=${operation.parentId ?? 'none'}`);
    if (operation.extensions && typeof operation.extensions === 'object') {
        const ext = Object.entries(operation.extensions).map(([k, v]) => `${k}=${String(v)}`);
        if (ext.length) parts.push(ext.join(', '));
    }
    return parts.join(', ');
}

function formatLoreContentPreview(content, { isMapJob = false } = {}) {
    if (typeof content !== 'string') return '';
    const trimmed = content.trim();
    if (!trimmed) return '';
    if (isMapJob && (trimmed.startsWith('{') || trimmed.length > 400)) {
        return `(${trimmed.length} chars)`;
    }
    return clip(trimmed, MAX_TEXT_LENGTH);
}

function formatMapSnapshotSummary(document) {
    if (!document || typeof document !== 'object') return '';
    const areas = asArray(document.areas).length;
    const assets = asArray(document.assets).length;
    const parts = [];
    if (document.kind) parts.push(cleanStr(document.kind));
    parts.push(`${areas} ${areas === 1 ? 'area' : 'areas'}`);
    parts.push(`${assets} ${assets === 1 ? 'asset' : 'assets'}`);
    return parts.join(' · ');
}

function getMapRecord(mapCollection, entryId) {
    if (!mapCollection || !entryId) return null;
    const key = normKey(entryId);
    if (mapCollection instanceof Map) return mapCollection.get(key) || mapCollection.get(entryId) || null;
    if (typeof mapCollection === 'object') {
        if (Object.hasOwn(mapCollection, entryId)) return mapCollection[entryId];
        const found = Object.keys(mapCollection).find(candidate => normKey(candidate) === key);
        return found ? mapCollection[found] : null;
    }
    return null;
}

function findThreadsForSite(threadsBySite, entryId) {
    if (!threadsBySite || typeof threadsBySite !== 'object' || !entryId) return [];
    const key = normKey(entryId);
    if (Object.hasOwn(threadsBySite, entryId)) return asArray(threadsBySite[entryId]);
    const found = Object.keys(threadsBySite).find(candidate => normKey(candidate) === key);
    return found ? asArray(threadsBySite[found]) : [];
}

function findAddedThreads(beforeThreadsBySite, afterThreadsBySite, entryId) {
    if (!afterThreadsBySite) return [];
    const before = findThreadsForSite(beforeThreadsBySite, entryId);
    const after = findThreadsForSite(afterThreadsBySite, entryId);
    if (!after.length) return [];
    const beforeIds = new Set(before.map(thread => cleanStr(thread?.id)).filter(Boolean));
    return after.filter((thread, index) => {
        if (!thread || typeof thread !== 'object') return false;
        const id = cleanStr(thread.id);
        return id ? !beforeIds.has(id) : index >= before.length;
    });
}

function formatCauseList(threads) {
    const seen = new Set();
    const parts = [];
    for (const thread of threads) {
        const cause = cleanStr(thread?.cause);
        if (!cause) continue;
        const actor = cleanStr(thread?.actor);
        const formatted = actor ? `${clip(cause, 120)} (by ${clip(actor, 40)})` : clip(cause, 120);
        const dedupeKey = normKey(formatted);
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        parts.push(formatted);
    }
    return parts.join('; ');
}

function formatFieldChange(label, before, after, maxEach = 80) {
    const b = cleanStr(before);
    const a = cleanStr(after);
    if (b === a) return '';
    if (!b) return `${label}: "${clip(a, maxEach)}"`;
    if (!a) return `${label} cleared`;
    return `${label}: "${clip(b, Math.min(maxEach, 50))}" → "${clip(a, maxEach)}"`;
}

function overlayObservedRows(rows, overrides) {
    const overrideMap = new Map();
    for (const row of asArray(overrides)) {
        if (typeof row?.id === 'string') overrideMap.set(row.id, row.record ?? null);
    }
    const merged = [];
    const seen = new Set();
    for (const live of asArray(rows)) {
        seen.add(live.id);
        if (overrideMap.has(live.id)) {
            const record = overrideMap.get(live.id);
            if (record) merged.push(record);
        } else {
            merged.push(live);
        }
    }
    for (const [id, record] of overrideMap) {
        if (!seen.has(id) && record) merged.push(record);
    }
    return merged;
}

function stringListDiff(beforeList, afterList) {
    const beforeItems = asArray(beforeList).map(cleanStr).filter(Boolean);
    const afterItems = asArray(afterList).map(cleanStr).filter(Boolean);
    const beforeSet = new Set(beforeItems);
    const afterSet = new Set(afterItems);
    return {
        added: afterItems.filter(item => !beforeSet.has(item)),
        removed: beforeItems.filter(item => !afterSet.has(item)),
    };
}

function formatGeometryDiff(beforeList, afterList) {
    const { added, removed } = stringListDiff(beforeList, afterList);
    const parts = [];
    if (added.length) parts.push(`+geometry: ${added.map(fact => `"${clip(fact, 80)}"`).join('; ')}`);
    if (removed.length) parts.push(`-geometry: ${removed.map(fact => `"${clip(fact, 80)}"`).join('; ')}`);
    return parts;
}

function formatAssetHeading(asset, { includeCount = false } = {}) {
    const kind = cleanStr(asset?.kind) || 'ASSET';
    const name = cleanStr(asset?.name) || cleanStr(asset?.id) || 'unnamed';
    const count = normalizeCount(asset?.count);
    return includeCount && count > 1 ? `${kind}: ${name} (×${count})` : `${kind}: ${name}`;
}

function diffMapDocuments(beforeDoc, afterDoc, {
    beforeHosting = null,
    afterHosting = null,
    addedThreads = [],
} = {}) {
    const beforeAreas = asArray(beforeDoc?.areas);
    const afterAreas = asArray(afterDoc?.areas);
    const beforeAssets = asArray(beforeDoc?.assets);
    const afterAssets = asArray(afterDoc?.assets);

    const beforeAreaById = new Map(beforeAreas.map(area => [area.id, area]));
    const afterAreaById = new Map(afterAreas.map(area => [area.id, area]));
    const beforeAssetById = new Map(beforeAssets.map(asset => [asset.id, asset]));
    const afterAssetById = new Map(afterAssets.map(asset => [asset.id, asset]));

    const areaNamesById = new Map();
    for (const area of [...beforeAreas, ...afterAreas]) {
        if (area?.id) areaNamesById.set(area.id, cleanStr(area.name) || area.id);
    }
    const assetNamesById = new Map();
    for (const asset of [...beforeAssets, ...afterAssets]) {
        if (asset?.id) assetNamesById.set(asset.id, cleanStr(asset.name) || asset.id);
    }
    const areaIdByKey = new Map();
    for (const [id, name] of areaNamesById) {
        areaIdByKey.set(normKey(id), id);
        areaIdByKey.set(normKey(name), id);
    }

    const locName = (id) => {
        if (id == null || cleanStr(id) === '') return 'none';
        return areaNamesById.get(id) || assetNamesById.get(id) || cleanStr(id);
    };
    const matchAreaRef = (ref, area) => {
        const key = normKey(ref);
        return Boolean(key && (key === normKey(area?.id) || key === normKey(area?.name)));
    };
    const matchAssetRef = (ref, asset) => {
        const key = normKey(ref);
        return Boolean(key && (key === normKey(asset?.id) || key === normKey(asset?.name)));
    };
    const matchConnectionThread = (thread, fromId, toId, bidirectional) => {
        if (cleanStr(thread?.op) !== 'SET_CONNECTION') return false;
        const [rawFrom, rawTo] = cleanStr(thread.subjectId).split('->');
        if (!rawFrom || !rawTo) return false;
        const resolvedFrom = areaIdByKey.get(normKey(rawFrom)) || rawFrom;
        const resolvedTo = areaIdByKey.get(normKey(rawTo)) || rawTo;
        if (normKey(resolvedFrom) === normKey(fromId) && normKey(resolvedTo) === normKey(toId)) return true;
        return Boolean(bidirectional
            && normKey(resolvedFrom) === normKey(toId)
            && normKey(resolvedTo) === normKey(fromId));
    };

    const metaChanges = [];
    if (cleanStr(beforeDoc?.site) !== cleanStr(afterDoc?.site) && (beforeDoc?.site || afterDoc?.site)) {
        metaChanges.push(formatFieldChange('site', beforeDoc?.site, afterDoc?.site, 60));
    }
    if (cleanStr(beforeDoc?.kind) !== cleanStr(afterDoc?.kind) && (beforeDoc?.kind || afterDoc?.kind)) {
        metaChanges.push(`kind: ${cleanStr(beforeDoc?.kind) || 'none'} → ${cleanStr(afterDoc?.kind) || 'none'}`);
    }
    if (cleanStr(beforeDoc?.threat) !== cleanStr(afterDoc?.threat)) {
        metaChanges.push(formatFieldChange('threat', beforeDoc?.threat, afterDoc?.threat, 60));
    }
    if (cleanStr(beforeDoc?.hostSite) !== cleanStr(afterDoc?.hostSite)) {
        metaChanges.push(formatFieldChange('hostSite', beforeDoc?.hostSite, afterDoc?.hostSite, 60));
    }
    if (cleanStr(beforeDoc?.hostBrief) !== cleanStr(afterDoc?.hostBrief)) {
        metaChanges.push(cleanStr(afterDoc?.hostBrief) ? 'hostBrief updated' : 'hostBrief cleared');
    }
    if (beforeHosting || afterHosting) {
        const bEntry = cleanStr(beforeHosting?.hostEntryId);
        const aEntry = cleanStr(afterHosting?.hostEntryId);
        const bArea = cleanStr(beforeHosting?.hostAreaId);
        const aArea = cleanStr(afterHosting?.hostAreaId);
        if (bEntry !== aEntry || bArea !== aArea) {
            const target = aEntry ? `${aEntry}${aArea ? ` (${aArea})` : ''}` : 'none';
            const prior = bEntry ? `${bEntry}${bArea ? ` (${bArea})` : ''}` : 'none';
            metaChanges.push(`hosting: ${prior} → ${target}`);
        }
    }

    const items = [];
    if (metaChanges.filter(Boolean).length) {
        items.push({ label: 'Map properties updated', detail: clip(metaChanges.filter(Boolean).join(' · '), MAX_TEXT_LENGTH) });
    }

    const addedAreaIds = new Set();
    const removedAreaIds = new Set();
    const changedLiveAreaIds = new Set();
    const changedRouteAreaIds = new Set();

    const addedAreaItems = [];
    const updatedAreaItems = [];
    const removedAreaItems = [];

    for (const area of afterAreas) {
        if (beforeAreaById.has(area.id)) continue;
        addedAreaIds.add(area.id);
        const parts = [];
        const geometry = asArray(area.geometry).map(cleanStr).filter(Boolean);
        if (geometry.length) parts.push(`geometry: ${geometry.map(fact => `"${clip(fact, 80)}"`).join('; ')}`);
        const connections = asArray(area.connections).map(conn => {
            if (conn?.to) changedRouteAreaIds.add(conn.to);
            const connDetail = cleanStr(conn?.detail);
            return `${locName(conn?.to)} [${cleanStr(conn?.state) || 'OPEN'}]${connDetail ? ` — ${clip(connDetail, 60)}` : ''}`;
        });
        if (connections.length) parts.push(`connected to ${connections.join(', ')}`);
        const cause = formatCauseList(addedThreads.filter(thread =>
            cleanStr(thread.op) === 'ADD_AREA' && matchAreaRef(thread.subjectId, area)));
        if (cause) parts.push(`cause: ${cause}`);
        const know = cleanStr(area.knowledge);
        addedAreaItems.push({
            label: clip(`Added area: ${cleanStr(area.name) || area.id}${know ? ` [${know}]` : ''}`, MAX_LABEL_LENGTH),
            ...(parts.length ? { detail: clip(parts.join(' · '), MAX_TEXT_LENGTH) } : {}),
        });
    }

    for (const area of beforeAreas) {
        if (afterAreaById.has(area.id)) continue;
        removedAreaIds.add(area.id);
        for (const conn of asArray(area.connections)) {
            if (conn?.to) changedRouteAreaIds.add(conn.to);
        }
        const cause = formatCauseList(addedThreads.filter(thread =>
            cleanStr(thread.op) === 'REMOVE_AREA' && matchAreaRef(thread.subjectId, area)));
        removedAreaItems.push({
            label: clip(`Removed area: ${cleanStr(area.name) || area.id}`, MAX_LABEL_LENGTH),
            ...(cause ? { detail: clip(`cause: ${cause}`, MAX_TEXT_LENGTH) } : {}),
        });
    }

    for (const after of afterAreas) {
        const before = beforeAreaById.get(after.id);
        if (!before) continue;
        const diffs = [];
        if (cleanStr(before.name) !== cleanStr(after.name)) {
            diffs.push(`name: "${clip(before.name, 40)}" → "${clip(after.name, 40)}"`);
        }
        if (cleanStr(before.knowledge) !== cleanStr(after.knowledge)) {
            diffs.push(`knowledge: ${cleanStr(before.knowledge) || 'none'} → ${cleanStr(after.knowledge) || 'none'}`);
        }
        diffs.push(...formatGeometryDiff(before.geometry, after.geometry));
        if (!diffs.length) continue;
        changedLiveAreaIds.add(after.id);
        const cause = formatCauseList(addedThreads.filter(thread =>
            cleanStr(thread.op) === 'SET_AREA' && matchAreaRef(thread.subjectId, after)));
        if (cause) diffs.push(`cause: ${cause}`);
        updatedAreaItems.push({
            label: clip(`Updated area: ${cleanStr(after.name) || after.id}`, MAX_LABEL_LENGTH),
            detail: clip(diffs.join(' · '), MAX_TEXT_LENGTH),
        });
    }

    // Connection diffs between areas that existed both before and after.
    const buildEdgeMap = (areas) => {
        const map = new Map();
        for (const area of areas) {
            if (addedAreaIds.has(area.id) || removedAreaIds.has(area.id)) continue;
            for (const conn of asArray(area.connections)) {
                const to = cleanStr(conn?.to);
                if (!to || addedAreaIds.has(to) || removedAreaIds.has(to)) continue;
                map.set(`${area.id}\0${to}`, {
                    from: area.id,
                    to,
                    state: cleanStr(conn?.state) || 'OPEN',
                    detail: cleanStr(conn?.detail),
                });
            }
        }
        return map;
    };
    const beforeEdges = buildEdgeMap(beforeAreas);
    const afterEdges = buildEdgeMap(afterAreas);
    const edgeKeys = [...new Set([...beforeEdges.keys(), ...afterEdges.keys()])].sort();
    const handledEdges = new Set();
    const routeAddedItems = [];
    const routeUpdatedItems = [];
    const routeRemovedItems = [];

    const edgeTransition = (b, a) => {
        if (!b && a) return { type: 'added', state: a.state, detail: a.detail };
        if (b && !a) return { type: 'removed', state: b.state, detail: b.detail };
        if (b.state !== a.state || b.detail !== a.detail) {
            return { type: 'updated', beforeState: b.state, afterState: a.state, beforeDetail: b.detail, afterDetail: a.detail };
        }
        return null;
    };

    for (const key of edgeKeys) {
        if (handledEdges.has(key)) continue;
        const [from, to] = key.split('\0');
        const change = edgeTransition(beforeEdges.get(key), afterEdges.get(key));
        if (!change) continue;
        const revKey = `${to}\0${from}`;
        const revChange = edgeTransition(beforeEdges.get(revKey), afterEdges.get(revKey));
        const bidirectional = Boolean(revChange && JSON.stringify(revChange) === JSON.stringify(change));
        handledEdges.add(key);
        if (bidirectional) handledEdges.add(revKey);
        changedRouteAreaIds.add(from);
        changedRouteAreaIds.add(to);
        const arrow = bidirectional ? '↔' : '→';
        const routeName = `${locName(from)} ${arrow} ${locName(to)}`;
        const cause = formatCauseList(addedThreads.filter(thread => matchConnectionThread(thread, from, to, bidirectional)));
        if (change.type === 'added') {
            const parts = [];
            if (change.detail) parts.push(clip(change.detail, 100));
            if (cause) parts.push(`cause: ${cause}`);
            routeAddedItems.push({
                label: clip(`Route added: ${routeName} [${change.state}]`, MAX_LABEL_LENGTH),
                ...(parts.length ? { detail: clip(parts.join(' · '), MAX_TEXT_LENGTH) } : {}),
            });
        } else if (change.type === 'removed') {
            routeRemovedItems.push({
                label: clip(`Route removed: ${routeName}`, MAX_LABEL_LENGTH),
                ...(cause ? { detail: clip(`cause: ${cause}`, MAX_TEXT_LENGTH) } : {}),
            });
        } else {
            const parts = [];
            if (change.beforeState !== change.afterState) parts.push(`state: ${change.beforeState} → ${change.afterState}`);
            if (change.beforeDetail !== change.afterDetail) {
                parts.push(formatFieldChange('detail', change.beforeDetail, change.afterDetail, 90));
            }
            if (cause) parts.push(`cause: ${cause}`);
            routeUpdatedItems.push({
                label: clip(`Route updated: ${routeName}`, MAX_LABEL_LENGTH),
                detail: clip(parts.join(' · '), MAX_TEXT_LENGTH),
            });
        }
    }

    const addedAssetIds = new Set();
    const removedAssetIds = new Set();
    const changedLiveAssetIds = new Set();
    const addedAssetItems = [];
    const movedAssetItems = [];
    const updatedAssetItems = [];
    const removedAssetItems = [];

    for (const asset of afterAssets) {
        if (beforeAssetById.has(asset.id)) continue;
        addedAssetIds.add(asset.id);
        const parts = [`in ${locName(asset.location)}`];
        if (cleanStr(asset.state)) parts.push(cleanStr(asset.state));
        if (cleanStr(asset.knowledge)) parts.push(cleanStr(asset.knowledge));
        if (cleanStr(asset.faction)) parts.push(`faction: ${clip(asset.faction, 40)}`);
        if (cleanStr(asset.owner)) parts.push(`owner: ${clip(asset.owner, 40)}`);
        if (cleanStr(asset.behavior)) parts.push(`behavior: ${clip(asset.behavior, 50)}`);
        if (cleanStr(asset.duration)) parts.push(`duration: ${clip(asset.duration, 50)}`);
        const route = asArray(asset.route).map(locName);
        if (route.length) parts.push(`route: ${route.join(' → ')}`);
        const detail = cleanStr(asset.detail);
        if (detail) parts.push(clip(detail, 110));
        const cause = cleanStr(asset.cause);
        const actor = cleanStr(asset.actor);
        if (cause && normKey(cause) !== normKey(detail)) {
            parts.push(`cause: ${clip(cause, 100)}${actor ? ` (by ${clip(actor, 40)})` : ''}`);
        }
        addedAssetItems.push({
            label: clip(`Added ${formatAssetHeading(asset, { includeCount: true })}`, MAX_LABEL_LENGTH),
            detail: clip(parts.join(' · '), MAX_TEXT_LENGTH),
        });
    }

    for (const asset of beforeAssets) {
        if (afterAssetById.has(asset.id)) continue;
        removedAssetIds.add(asset.id);
        const parts = [`was in ${locName(asset.location)}`];
        if (cleanStr(asset.state)) parts.push(`last state: ${cleanStr(asset.state)}`);
        const cause = formatCauseList(addedThreads.filter(thread =>
            cleanStr(thread.op) === 'REMOVE_ASSET' && matchAssetRef(thread.subjectId, asset)));
        if (cause) parts.push(`cause: ${cause}`);
        removedAssetItems.push({
            label: clip(`Removed ${formatAssetHeading(asset, { includeCount: true })}`, MAX_LABEL_LENGTH),
            detail: clip(parts.join(' · '), MAX_TEXT_LENGTH),
        });
    }

    for (const after of afterAssets) {
        const before = beforeAssetById.get(after.id);
        if (!before) continue;
        const diffs = [];
        let moved = false;
        if (cleanStr(before.name) !== cleanStr(after.name)) {
            diffs.push(`name: "${clip(before.name, 40)}" → "${clip(after.name, 40)}"`);
        }
        if (cleanStr(before.kind) !== cleanStr(after.kind)) {
            diffs.push(`kind: ${cleanStr(before.kind) || 'none'} → ${cleanStr(after.kind) || 'none'}`);
        }
        if (cleanStr(before.location) !== cleanStr(after.location)) {
            moved = true;
            diffs.push(`location: ${locName(before.location)} → ${locName(after.location)}`);
        }
        if (cleanStr(before.state) !== cleanStr(after.state)) {
            diffs.push(`state: ${cleanStr(before.state) || 'none'} → ${cleanStr(after.state) || 'none'}`);
        }
        if (cleanStr(before.knowledge) !== cleanStr(after.knowledge)) {
            diffs.push(`knowledge: ${cleanStr(before.knowledge) || 'none'} → ${cleanStr(after.knowledge) || 'none'}`);
        }
        const beforeCount = normalizeCount(before.count);
        const afterCount = normalizeCount(after.count);
        if (beforeCount !== afterCount) {
            diffs.push(`count: ${beforeCount} → ${afterCount}`);
        }
        if (cleanStr(after.kind) === 'BUILDING' && (before.notEntered !== false) !== (after.notEntered !== false)) {
            diffs.push(after.notEntered === false ? 'entered' : 'marked unentered');
        }
        const detailChange = formatFieldChange('detail', before.detail, after.detail, 100);
        if (detailChange) diffs.push(detailChange);
        for (const field of ['faction', 'owner', 'behavior', 'duration', 'origin']) {
            const change = formatFieldChange(field, before[field], after[field], 50);
            if (change) diffs.push(change);
        }
        const beforeRoute = asArray(before.route).map(cleanStr);
        const afterRoute = asArray(after.route).map(cleanStr);
        if (JSON.stringify(beforeRoute) !== JSON.stringify(afterRoute)) {
            const fromRoute = beforeRoute.length ? beforeRoute.map(locName).join(' → ') : 'none';
            const toRoute = afterRoute.length ? afterRoute.map(locName).join(' → ') : 'none';
            diffs.push(`route: [${fromRoute}] → [${toRoute}]`);
        }
        if (!diffs.length) continue;
        changedLiveAssetIds.add(after.id);
        const causeChanged = cleanStr(after.cause) && (
            cleanStr(before.cause) !== cleanStr(after.cause)
            || cleanStr(before.actor) !== cleanStr(after.actor)
        );
        const threadCause = formatCauseList(addedThreads.filter(thread =>
            ['MOVE_ASSET', 'SET_ASSET', 'ADD_ASSET'].includes(cleanStr(thread.op)) && matchAssetRef(thread.subjectId, after)));
        if (causeChanged && normKey(after.cause) !== normKey(after.detail)) {
            const actor = cleanStr(after.actor);
            diffs.push(`cause: ${clip(after.cause, 100)}${actor ? ` (by ${clip(actor, 40)})` : ''}`);
        } else if (threadCause) {
            diffs.push(`cause: ${threadCause}`);
        }
        const item = {
            label: clip(`${moved ? 'Moved' : 'Updated'} ${formatAssetHeading(after)}`, MAX_LABEL_LENGTH),
            detail: clip(diffs.join(' · '), MAX_TEXT_LENGTH),
        };
        if (moved) movedAssetItems.push(item);
        else updatedAssetItems.push(item);
    }

    // Observation-only diffs (playerMemory shifted without a live reality change).
    const observedItems = [];
    const beforeObsAreas = new Map(overlayObservedRows(beforeAreas, beforeDoc?.playerMemory?.areas).map(row => [row.id, row]));
    const afterObsAreas = new Map(overlayObservedRows(afterAreas, afterDoc?.playerMemory?.areas).map(row => [row.id, row]));
    for (const id of new Set([...beforeObsAreas.keys(), ...afterObsAreas.keys()])) {
        if (addedAreaIds.has(id) || removedAreaIds.has(id) || changedLiveAreaIds.has(id)) continue;
        const b = beforeObsAreas.get(id);
        const a = afterObsAreas.get(id);
        if (JSON.stringify(b ?? null) === JSON.stringify(a ?? null)) continue;
        const diffs = [];
        if (b && a) {
            if (cleanStr(b.knowledge) !== cleanStr(a.knowledge)) {
                diffs.push(`knowledge: ${cleanStr(b.knowledge) || 'none'} → ${cleanStr(a.knowledge) || 'none'}`);
            }
            diffs.push(...formatGeometryDiff(b.geometry, a.geometry));
            if (!changedRouteAreaIds.has(id) && JSON.stringify(b.connections ?? []) !== JSON.stringify(a.connections ?? [])) {
                diffs.push('routes updated');
            }
            if (!diffs.length && cleanStr(b.name) !== cleanStr(a.name)) {
                diffs.push(`name: "${clip(b.name, 40)}" → "${clip(a.name, 40)}"`);
            }
        }
        if (changedRouteAreaIds.has(id) && !diffs.length) continue;
        observedItems.push({
            label: clip(`Observed area: ${cleanStr(a?.name || b?.name) || locName(id)}`, MAX_LABEL_LENGTH),
            ...(diffs.length ? { detail: clip(diffs.join(' · '), MAX_TEXT_LENGTH) } : {}),
        });
    }

    const beforeObsAssets = new Map(overlayObservedRows(beforeAssets, beforeDoc?.playerMemory?.assets).map(row => [row.id, row]));
    const afterObsAssets = new Map(overlayObservedRows(afterAssets, afterDoc?.playerMemory?.assets).map(row => [row.id, row]));
    for (const id of new Set([...beforeObsAssets.keys(), ...afterObsAssets.keys()])) {
        if (addedAssetIds.has(id) || removedAssetIds.has(id) || changedLiveAssetIds.has(id)) continue;
        const b = beforeObsAssets.get(id);
        const a = afterObsAssets.get(id);
        if (JSON.stringify(b ?? null) === JSON.stringify(a ?? null)) continue;
        if (cleanStr(b?.knowledge || 'UNREVEALED') === 'UNREVEALED' && cleanStr(a?.knowledge || 'UNREVEALED') === 'UNREVEALED') continue;
        const diffs = [];
        if (b && a) {
            if (cleanStr(b.location) !== cleanStr(a.location)) diffs.push(`location: ${locName(b.location)} → ${locName(a.location)}`);
            if (cleanStr(b.state) !== cleanStr(a.state)) diffs.push(`state: ${cleanStr(b.state) || 'none'} → ${cleanStr(a.state) || 'none'}`);
            if (cleanStr(b.knowledge) !== cleanStr(a.knowledge)) diffs.push(`knowledge: ${cleanStr(b.knowledge) || 'none'} → ${cleanStr(a.knowledge) || 'none'}`);
            const detailChange = formatFieldChange('detail', b.detail, a.detail, 90);
            if (detailChange) diffs.push(detailChange);
        } else if (a) {
            diffs.push(`in ${locName(a.location)}`);
            if (cleanStr(a.state)) diffs.push(cleanStr(a.state));
            if (cleanStr(a.knowledge)) diffs.push(cleanStr(a.knowledge));
        } else if (b) {
            diffs.push('no longer observed');
        }
        observedItems.push({
            label: clip(`Observed ${formatAssetHeading(a || b)}`, MAX_LABEL_LENGTH),
            ...(diffs.length ? { detail: clip(diffs.join(' · '), MAX_TEXT_LENGTH) } : {}),
        });
    }

    items.push(
        ...addedAreaItems,
        ...updatedAreaItems,
        ...removedAreaItems,
        ...routeAddedItems,
        ...routeUpdatedItems,
        ...routeRemovedItems,
        ...addedAssetItems,
        ...movedAssetItems,
        ...updatedAssetItems,
        ...removedAssetItems,
        ...observedItems,
    );

    return {
        items,
        observationOnly: items.length > 0 && items.length === observedItems.length,
    };
}

function summarizeLoreOperation(operation, index, {
    createdByIndex,
    isMapJob,
    labelsById,
    beforeMaps,
    afterMaps,
    beforeThreadsBySite,
    afterThreadsBySite,
}) {
    const rawOp = String(operation?.op || 'change');
    const op = rawOp.toLowerCase();
    const id = resolveOpEntryId(operation, index, createdByIndex);
    const beforeMap = id ? getMapRecord(beforeMaps, id) : null;
    const afterMap = id ? getMapRecord(afterMaps, id) : null;
    const knownLabel = operation?.label
        ? clip(operation.label, 80)
        : (operation?.entry?.comment
            ? clip(operation.entry.comment, 80)
            : (afterMap?.label || beforeMap?.label
                ? clip(afterMap?.label || beforeMap?.label, 80)
                : (id ? labelsById.get(id) || '' : '')));
    const idPart = id ? `[${id}]` : '';
    const namePart = knownLabel ? ` ${knownLabel}` : '';

    if (op === 'create') {
        const bookPart = operation?.book ? ` (${clip(operation.book, 50)})` : '';
        const preview = operation?.map?.document
            ? formatMapSnapshotSummary(operation.map.document)
            : formatLoreContentPreview(operation?.content ?? operation?.entry?.content, { isMapJob });
        return [{
            label: clip(`Created ${idPart}${namePart}${bookPart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(preview ? { detail: preview } : {}),
        }];
    }
    if (op === 'setmap' || op === 'editmapasset') {
        const beforeDoc = beforeMap?.document || null;
        const afterDoc = afterMap?.document || operation?.document || null;
        if (beforeDoc && afterDoc) {
            const addedThreads = findAddedThreads(beforeThreadsBySite, afterThreadsBySite, id);
            const { items, observationOnly } = diffMapDocuments(beforeDoc, afterDoc, {
                beforeHosting: beforeMap ? { hostEntryId: beforeMap.hostEntryId, hostAreaId: beforeMap.hostAreaId } : null,
                afterHosting: afterMap
                    ? { hostEntryId: afterMap.hostEntryId, hostAreaId: afterMap.hostAreaId }
                    : (operation?.hosting || null),
                addedThreads,
            });
            const verb = observationOnly ? 'Map observed' : 'Map updated';
            const header = {
                label: clip(`${verb} ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
                ...(!items.length ? { detail: formatMapSnapshotSummary(afterDoc) || 'No entity changes' } : {}),
            };
            return [header, ...items];
        }
        const preview = formatMapSnapshotSummary(afterDoc);
        return [{
            label: clip(`Map updated ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(preview ? { detail: preview } : {}),
        }];
    }
    if (op === 'removemap') {
        const preview = formatMapSnapshotSummary(beforeMap?.document);
        return [{
            label: clip(`Removed map ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(preview ? { detail: preview } : {}),
        }];
    }
    if (op === 'setfields') {
        const source = operation?.patch && typeof operation.patch === 'object'
            ? operation.patch
            : (operation?.fields && typeof operation.fields === 'object' ? operation.fields : null);
        const keys = source ? Object.keys(source).slice(0, 8) : [];
        return [{
            label: clip(`Updated fields ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(keys.length ? { detail: clip(keys.join(', '), MAX_TEXT_LENGTH) } : {}),
        }];
    }
    if (op === 'append') {
        const preview = formatLoreContentPreview(operation?.content, { isMapJob });
        return [{
            label: clip(`Appended ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(preview ? { detail: preview } : {}),
        }];
    }
    if (op === 'replace') {
        const preview = formatLoreContentPreview(operation?.content, { isMapJob });
        return [{
            label: clip(`Updated ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(preview ? { detail: preview } : {}),
        }];
    }
    if (op === 'patch') {
        const fields = formatPatchFields(operation);
        return [{
            label: clip(`Patched ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(fields ? { detail: clip(fields, MAX_TEXT_LENGTH) } : {}),
        }];
    }
    if (op === 'delete') {
        return [{
            label: clip(`Deleted ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
        }];
    }
    if (op === 'consolidate') {
        const targets = Array.isArray(operation?.targetIds) ? operation.targetIds.join(', ') : '';
        return [{
            label: clip(`Consolidated ${idPart}${namePart}${targets ? ` ← ${targets}` : ''}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
        }];
    }
    return [{
        label: clip(`${rawOp} ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
    }];
}

function summarizeComponentWrites(componentWrites, componentRevisions, { hasMapDiff = false } = {}) {
    const items = [];
    for (const write of componentWrites || []) {
        const component = String(write?.component || 'component');
        const revision = componentRevisions?.[component];
        const paths = [];
        const seen = new Set();
        for (const op of write?.operations || []) {
            const path = String(op?.path || op?.type || '').trim();
            if (!path || seen.has(path)) continue;
            seen.add(path);
            paths.push(path);
        }
        // Skip purely internal watermark/routing stamps (and raw thread list once map diffs include causes).
        const meaningfulPaths = paths.filter(path =>
            !INTERNAL_COMPONENT_PATH_RE.test(path)
            && !(hasMapDiff && path === 'mapEvolutionThreadsBySite'));
        if (!meaningfulPaths.length && paths.length) continue;
        const revLabel = Number.isInteger(revision) ? ` (rev ${revision})` : '';
        items.push({
            label: clip(`Component: ${component}${revLabel}`, MAX_LABEL_LENGTH),
            ...(meaningfulPaths.length ? { detail: clip(meaningfulPaths.join(', '), MAX_TEXT_LENGTH) } : {}),
        });
    }
    return items;
}

/**
 * Builds a bounded, human-readable commit summary from authoritative job completion data.
 * Returns null when the job did not commit any changes.
 */
export function buildJobCommitSummary({
    jobKind = '',
    output = null,
    loreWrite = null,
    loreResult = null,
    componentWrites = [],
    componentRevisions = {},
    trackerXp = null,
    scopeWrite = null,
    scopeRevision = undefined,
    database = null,
    scopeId = '',
    beforeMaps = null,
    afterMaps = null,
    beforeThreadsBySite = null,
    afterThreadsBySite = null,
} = {}) {
    const hasLore = Boolean(loreResult?.affectedIds?.length || loreWrite?.operations?.length);
    const hasComponents = Boolean(Object.keys(componentRevisions || {}).length || componentWrites?.length);
    const hasXp = Boolean(trackerXp?.awards?.length);
    const hasScope = Boolean(scopeWrite);
    const changed = Boolean(hasLore || hasComponents || hasXp || hasScope || output?.changed);
    if (!changed) return null;

    const items = [];
    const pushItem = (item) => {
        if (!item?.label) return;
        items.push(item);
    };

    const isMapJob = MAP_JOB_KINDS.has(jobKind);
    const hasMapDiff = Boolean(loreWrite?.operations?.some(op =>
        ['setmap', 'editmapasset', 'removemap'].includes(String(op?.op || '').toLowerCase())));

    // Job-level context line for map & state tracker outputs.
    if (output?.siteRoot) {
        const actionPart = output.action ? ` · ${output.action}` : (output.createdMap ? ' · CREATE_MAP' : '');
        pushItem({ label: clip(`Site: ${output.siteRoot}${actionPart}`, MAX_LABEL_LENGTH) });
    }
    if (jobKind === 'map-evolution' && Array.isArray(output?.sites)) {
        const changedSites = output.sites.filter(site => site?.changed);
        for (const site of changedSites) {
            const parts = [site.siteRoot || site.entryId || 'site'];
            if (site.entryId && site.siteRoot) parts.push(`[${site.entryId}]`);
            if (site.trigger) parts.push(`(${site.trigger})`);
            pushItem({ label: clip(`Evolved: ${parts.join(' ')}`, MAX_LABEL_LENGTH) });
        }
        if (output.timeLabel) {
            pushItem({ label: clip(`Time: ${output.timeLabel}`, MAX_LABEL_LENGTH) });
        }
    }
    if (jobKind === 'state-tracker') {
        if (Number.isFinite(output?.memoLength)) {
            pushItem({ label: `Memo updated (${output.memoLength} chars)` });
        }
        if (output?.statDiffApplied > 0) {
            pushItem({ label: `Stat/slot edits applied: ${output.statDiffApplied}` });
        }
        if (output?.statusDurationApplied > 0) {
            pushItem({ label: `Status durations applied: ${output.statusDurationApplied}` });
        }
        if (output?.relationshipApplied > 0) {
            const total = Number.isFinite(output?.relationshipCommands) ? `/${output.relationshipCommands}` : '';
            pushItem({ label: `Relationships updated: ${output.relationshipApplied}${total}` });
        }
        if (output?.longRest) {
            pushItem({ label: 'Long rest recorded' });
        }
        if (output?.levelUp) {
            pushItem({ label: 'Level-up queued' });
        }
    }
    if (hasXp) {
        const awardLabels = trackerXp.awards
            .map(award => award?.name || award?.character || award?.target || award?.reason || '')
            .filter(Boolean);
        pushItem({
            label: `XP awards committed: ${trackerXp.awards.length}`,
            ...(awardLabels.length ? { detail: clip(awardLabels.join(', '), MAX_TEXT_LENGTH) } : {}),
        });
    }
    if (output?.initializedRelationshipCount > 0) {
        pushItem({ label: `Initial relationships added: ${output.initializedRelationshipCount}` });
    }
    if (Array.isArray(output?.affectedCoreIds) && output.affectedCoreIds.length) {
        pushItem({
            label: `Core entries synced: ${output.affectedCoreIds.length}`,
            detail: clip(output.affectedCoreIds.join(', '), MAX_TEXT_LENGTH),
        });
    }

    // Lore operations (the exact operations committed in this transaction).
    if (Array.isArray(loreWrite?.operations) && loreWrite.operations.length) {
        const createdByIndex = new Map((loreResult?.created || []).map(entry => [Number(entry.operationIndex), entry.id]));
        const labelsById = new Map();
        for (const [index, operation] of loreWrite.operations.entries()) {
            if (operation?.op === 'create' || operation?.label) continue;
            const id = resolveOpEntryId(operation, index, createdByIndex);
            if (id && !labelsById.has(id)) {
                const label = lookupEntryLabel(database, scopeId, id);
                if (label) labelsById.set(id, label);
            }
        }
        for (const [index, operation] of loreWrite.operations.entries()) {
            for (const item of summarizeLoreOperation(operation, index, {
                createdByIndex,
                isMapJob,
                labelsById,
                beforeMaps,
                afterMaps,
                beforeThreadsBySite,
                afterThreadsBySite,
            })) {
                pushItem(item);
            }
        }
    } else if (Array.isArray(loreResult?.affectedIds) && loreResult.affectedIds.length) {
        pushItem({
            label: `Lore entries affected: ${loreResult.affectedIds.length}`,
            detail: clip(loreResult.affectedIds.join(', '), MAX_TEXT_LENGTH),
        });
    }

    // Component writes (skip redundant tracker line when state-tracker already summarized its fields).
    const summaryComponentWrites = jobKind === 'state-tracker'
        ? componentWrites.filter(write => write?.component !== 'tracker')
        : componentWrites;
    for (const item of summarizeComponentWrites(summaryComponentWrites, componentRevisions, { hasMapDiff })) {
        pushItem(item);
    }

    if (hasScope) {
        const keywords = Array.isArray(scopeWrite?.state?.keywordActivatedKeys)
            ? scopeWrite.state.keywordActivatedKeys.length : 0;
        const revLabel = Number.isInteger(scopeRevision) ? ` (rev ${scopeRevision})` : '';
        pushItem({ label: `Keyword activations updated: ${keywords}${revLabel}` });
    }

    if (!items.length) return null;
    const truncated = items.length > MAX_ITEMS;
    return {
        items: truncated ? items.slice(0, MAX_ITEMS) : items,
        ...(truncated ? { truncated: true, totalCount: items.length } : {}),
    };
}
