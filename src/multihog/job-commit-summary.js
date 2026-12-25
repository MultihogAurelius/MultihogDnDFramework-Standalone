const MAX_ITEMS = 32;
const MAX_TEXT_LENGTH = 180;
const MAX_LABEL_LENGTH = 120;

const MAP_JOB_KINDS = new Set(['map-updater', 'map-evolution', 'map-architect']);

function clip(value, max = MAX_TEXT_LENGTH) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1).trimEnd()}…`;
}

function resolveOpEntryId(operation, index, createdByIndex) {
    if (operation?.op === 'create') return createdByIndex.get(index) || null;
    if (operation?.op === 'consolidate') return operation.survivorId || null;
    return operation?.id || null;
}

function lookupEntryLabel(database, scopeId, entryId) {
    if (!database || !scopeId || !entryId) return '';
    try {
        const row = database.prepare(`SELECT e.title FROM entries e
            JOIN scope_books s ON s.lorebook_id = e.lorebook_id
            WHERE s.scope_id = ? AND e.public_id = ? COLLATE NOCASE`).get(scopeId, entryId);
        return typeof row?.title === 'string' ? clip(row.title, 80) : '';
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

function summarizeLoreOperation(operation, index, { createdByIndex, isMapJob, labelsById }) {
    const op = String(operation?.op || 'change');
    const id = resolveOpEntryId(operation, index, createdByIndex);
    const knownLabel = operation?.label
        ? clip(operation.label, 80)
        : (id ? labelsById.get(id) || '' : '');
    const idPart = id ? `[${id}]` : '';
    const namePart = knownLabel ? ` ${knownLabel}` : '';

    if (op === 'create') {
        const bookPart = operation?.book ? ` (${clip(operation.book, 50)})` : '';
        const preview = formatLoreContentPreview(operation?.content, { isMapJob });
        return {
            label: clip(`Created ${idPart}${namePart}${bookPart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(preview ? { detail: preview } : {}),
        };
    }
    if (op === 'append') {
        const preview = formatLoreContentPreview(operation?.content, { isMapJob });
        return {
            label: clip(`Appended ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(preview ? { detail: preview } : {}),
        };
    }
    if (op === 'replace') {
        const preview = formatLoreContentPreview(operation?.content, { isMapJob });
        return {
            label: clip(`Updated ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(preview ? { detail: preview } : {}),
        };
    }
    if (op === 'patch') {
        const fields = formatPatchFields(operation);
        return {
            label: clip(`Patched ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
            ...(fields ? { detail: clip(fields, MAX_TEXT_LENGTH) } : {}),
        };
    }
    if (op === 'delete') {
        return {
            label: clip(`Deleted ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
        };
    }
    if (op === 'consolidate') {
        const targets = Array.isArray(operation?.targetIds) ? operation.targetIds.join(', ') : '';
        return {
            label: clip(`Consolidated ${idPart}${namePart}${targets ? ` ← ${targets}` : ''}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
        };
    }
    return {
        label: clip(`${op} ${idPart}${namePart}`.replace(/\s+/g, ' ').trim(), MAX_LABEL_LENGTH),
    };
}

function summarizeComponentWrites(componentWrites, componentRevisions) {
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
        // Skip purely internal watermark stamps when nothing else is noteworthy.
        const meaningfulPaths = paths.filter(path => !/Watermark$|LastRunTurn$/i.test(path));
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
            pushItem(summarizeLoreOperation(operation, index, { createdByIndex, isMapJob, labelsById }));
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
    for (const item of summarizeComponentWrites(summaryComponentWrites, componentRevisions)) {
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
