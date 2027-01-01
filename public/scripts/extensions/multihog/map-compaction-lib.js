/**
 * Pure map detail & spent-prop compaction helpers shared by World Evolution
 * compression on the server and Vitest unit tests.
 * No browser or Node-only imports.
 */

import {
    normalizeDungeonMapDocument,
    resolveAssetEffectiveArea,
} from './dungeon-reality.js';

export const COMPACTION_MIN_DETAIL_CHARS = 240;
export const COMPACTION_MAP_DETAIL_TOKEN_TRIGGER = 1500;
export const PRUNABLE_PROP_KINDS = Object.freeze(['OBJECT', 'LOOT', 'HAZARD', 'BARRIER']);
export const PRUNABLE_PROP_STATES = Object.freeze(['DEACTIVATED', 'EXHAUSTED', 'CLEARED', 'EXPIRED']);
const GATEWAY_KINDS = new Set(['SUBDUNGEON', 'SUBINTERIOR']);

function clone(value) {
    return value === undefined ? undefined : structuredClone(value);
}

/**
 * Split an asset detail into its player/public prose and its verbatim
 * `[PRIVATE]` / `[PRIVATE: ...]` suffix so compaction never drops precommitted
 * DCs, trap mechanisms, or hidden weaknesses.
 */
export function extractPrivateSuffix(detail) {
    const source = String(detail || '');
    const match = source.match(/\[PRIVATE(?:\s*:|\])/i);
    if (!match || match.index == null) {
        return { publicPart: source.trim(), privatePart: '' };
    }
    return {
        publicPart: source.slice(0, match.index).trim(),
        privatePart: source.slice(match.index).trim(),
    };
}

/** Same ~4 chars/token heuristic as the lorebook router. */
export function estimateMapDetailTokens(document) {
    const assets = Array.isArray(document?.assets) ? document.assets : [];
    let chars = 0;
    for (const asset of assets) {
        chars += String(asset?.detail || '').length;
    }
    return Math.ceil(chars / 4);
}

/**
 * Identify assets eligible for detail distillation and spent off-screen
 * `MAP_EVOLUTION` props eligible for pruning.
 */
export function findCompactionCandidates(document, openThreads = [], {
    frozenAreaIds = [],
    minDetailChars = COMPACTION_MIN_DETAIL_CHARS,
} = {}) {
    const normalized = normalizeDungeonMapDocument(clone(document), document?.site);
    const frozenSet = new Set((Array.isArray(frozenAreaIds) ? frozenAreaIds : []).filter(Boolean));
    const openSubjectIds = new Set((Array.isArray(openThreads) ? openThreads : [])
        .map(thread => String(thread?.subjectId || '').trim())
        .filter(Boolean));
    const containerIds = new Set((normalized.assets || [])
        .map(asset => String(asset?.location || '').trim())
        .filter(Boolean));

    const isFrozen = asset => {
        if (!frozenSet.size) return false;
        const area = resolveAssetEffectiveArea(normalized, asset);
        return Boolean(area && frozenSet.has(area.id));
    };

    const bloatedAssets = [];
    const prunableProps = [];
    for (const asset of normalized.assets || []) {
        if (GATEWAY_KINDS.has(asset.kind)) continue;
        if (isFrozen(asset)) continue;
        const { publicPart, privatePart } = extractPrivateSuffix(asset.detail);
        if (publicPart.length >= minDetailChars) {
            bloatedAssets.push({
                id: asset.id,
                name: asset.name,
                kind: asset.kind,
                state: asset.state,
                publicChars: publicPart.length,
                hasPrivate: Boolean(privatePart),
                detail: asset.detail,
            });
        }
        const canPrune = asset.origin === 'MAP_EVOLUTION'
            && asset.knowledge === 'UNREVEALED'
            && PRUNABLE_PROP_KINDS.includes(asset.kind)
            && PRUNABLE_PROP_STATES.includes(asset.state)
            && !containerIds.has(asset.id)
            && !openSubjectIds.has(asset.id)
            && !privatePart;
        if (canPrune) {
            prunableProps.push({
                id: asset.id,
                name: asset.name,
                kind: asset.kind,
                state: asset.state,
                location: asset.location,
                detail: asset.detail,
            });
        }
    }

    return {
        bloatedAssets,
        prunableProps,
        mapDetailTokens: estimateMapDetailTokens(normalized),
    };
}

/**
 * Apply model-proposed `detail_compactions` and `prune_asset_ids` safely.
 * Never modifies state/count/location/entity_id/knowledge/origin, never
 * touches frozen areas or gateways, always re-attaches existing `[PRIVATE]`
 * suffixes verbatim, and skips rewrites that do not shorten public prose.
 */
export function applyMapCompaction(document, compaction = {}, {
    frozenAreaIds = [],
    openThreads = [],
} = {}) {
    const working = normalizeDungeonMapDocument(clone(document), document?.site);
    const frozenSet = new Set((Array.isArray(frozenAreaIds) ? frozenAreaIds : []).filter(Boolean));
    const isFrozen = asset => {
        if (!frozenSet.size) return false;
        const area = resolveAssetEffectiveArea(working, asset);
        return Boolean(area && frozenSet.has(area.id));
    };

    const compactedAssetIds = [];
    const seenCompact = new Set();
    const rawCompactions = Array.isArray(compaction?.detail_compactions) ? compaction.detail_compactions : [];
    for (const item of rawCompactions) {
        if (!item || typeof item !== 'object') continue;
        const id = String(item.asset_id || item.id || '').trim();
        const proposed = typeof item.detail === 'string' ? item.detail : '';
        if (!id || seenCompact.has(id) || !proposed.trim()) continue;
        const asset = working.assets.find(candidate => candidate.id === id);
        if (!asset || GATEWAY_KINDS.has(asset.kind) || isFrozen(asset)) continue;
        const { publicPart: oldPub, privatePart: oldPriv } = extractPrivateSuffix(asset.detail);
        const { publicPart: newPub } = extractPrivateSuffix(proposed);
        if (!newPub || newPub.length >= oldPub.length) continue;
        asset.detail = oldPriv ? `${newPub} ${oldPriv}`.trim() : newPub;
        seenCompact.add(id);
        compactedAssetIds.push(id);
    }

    const prunedAssetIds = [];
    const rawPrunes = Array.isArray(compaction?.prune_asset_ids) ? compaction.prune_asset_ids : [];
    if (rawPrunes.length) {
        const { prunableProps } = findCompactionCandidates(working, openThreads, { frozenAreaIds });
        const eligible = new Set(prunableProps.map(prop => prop.id));
        const pruneSet = new Set();
        for (const rawId of rawPrunes) {
            const id = String(rawId || '').trim();
            if (!id || pruneSet.has(id) || !eligible.has(id)) continue;
            pruneSet.add(id);
            prunedAssetIds.push(id);
        }
        if (pruneSet.size) {
            working.assets = working.assets.filter(asset => !pruneSet.has(asset.id));
        }
    }

    const changed = compactedAssetIds.length > 0 || prunedAssetIds.length > 0;
    return {
        changed,
        document: normalizeDungeonMapDocument(working, working.site),
        compactedAssetIds,
        prunedAssetIds,
    };
}
