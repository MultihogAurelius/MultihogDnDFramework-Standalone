import {
    applyLayeredThreadDigests, buildReportOutcomeStamps, estimateMapHistoryTokens,
    formatClosedThreadsForCompression, formatEvolutionThreadLine, normalizeMapEvolutionCompressThreshold,
    MAX_EVOLUTION_AT_CHARS, MAX_EVOLUTION_DIGEST_CHARS, partitionLayeredCompression, storedEvolutionThreads,
} from '../../public/scripts/extensions/multihog/map-evolution-lib.js';
import {
    applyMapCompaction,
    COMPACTION_MAP_DETAIL_TOKEN_TRIGGER,
    findCompactionCandidates,
} from '../../public/scripts/extensions/multihog/map-compaction-lib.js';
import { DEFAULT_MAP_EVOLUTION_COMPRESS_SYSTEM_PROMPT } from '../../public/scripts/extensions/multihog/map-evolution-compress-prompt.js';
import { parseMapArchitectResponse } from '../../public/scripts/extensions/multihog/map-architect-parser.js';
import { normalizeWorldReportMetadata, resolveWorldProgressionRoot, selectPendingWorldReportsForLocation }
    from '../../public/scripts/extensions/multihog/world-progression-lib.js';
import { MultihogStateError } from './errors.js';
import { isWorldReportEntry } from '../../public/scripts/extensions/multihog/src/state/lore-entry-role.js';

export function scopedEvolutionReports(lore, scopeId) {
    const ids = lore.catalog({ scopeId }).filter(isWorldReportEntry).map(row => row.id);
    return lore.readEntries(ids).map(row => ({ ...normalizeWorldReportMetadata(row.entry, row.book, row.entry.uid),
        content: String(row.entry.content || '') }));
}

export function pendingEvolutionReports(reports, settings, site, sites = [site]) {
    const root = resolveWorldProgressionRoot(site, sites);
    return selectPendingWorldReportsForLocation(reports, root?.siteRoot || site.siteRoot, {
        lookback: settings.mapEvolutionWorldReportLookback,
        applied: settings.mapEvolutionWorldReportApplications?.[site.entryId] || {},
    });
}

export function stampEvolutionReports(settings, siteId, rawOutcomes, reports, { noop, digest, currentTime }) {
    const key = siteId;
    const applications = structuredClone(settings.mapEvolutionWorldReportApplications || {});
    const site = applications[key] || {};
    for (const outcome of buildReportOutcomeStamps(rawOutcomes, reports, { noop, digest })) {
        site[outcome.reportId] = { status: outcome.status, localDigest: outcome.localDigest, consideredAt: currentTime };
    }
    const keys = Object.keys(site);
    for (const id of keys.slice(0, Math.max(0, keys.length - 50))) delete site[id];
    applications[key] = site;
    return applications;
}

function normalizeDigestRows(rawRows) {
    const rows = Array.isArray(rawRows) ? rawRows : [];
    return rows.map(row => typeof row === 'string'
        ? { at: 'Compressed history', summary: row.trim() }
        : {
            at: String(row?.at || row?.span || '').replace(/\s+/g, ' ').trim().slice(0, MAX_EVOLUTION_AT_CHARS).trim(),
            summary: String(row?.summary || row?.cause || '').trim(),
        })
        .filter(row => row.summary);
}

/**
 * Unified site compaction: layered thread digests (Layer 0 arcs -> Layer 1 era)
 * plus optional map detail distillation and spent unrevealed prop pruning.
 * Never writes live state before the owning map job commits.
 */
export async function compressEvolutionThreads({
    settings,
    siteRoot,
    siteId,
    document = null,
    frozenAreaIds = [],
    request,
    collectText,
}) {
    if (settings.mapEvolutionCompressEnabled === false) return null;
    const stored = storedEvolutionThreads(settings.mapEvolutionThreadsBySite, siteId);
    const {
        open,
        eraDigests,
        keptArcDigests,
        promotingArcs,
        agingClosed,
        retainedClosed,
    } = partitionLayeredCompression(stored);
    const threshold = normalizeMapEvolutionCompressThreshold(settings.mapEvolutionCompressThreshold);
    const fullClosed = [...eraDigests, ...keptArcDigests, ...promotingArcs, ...agingClosed, ...retainedClosed];
    const fullClosedTokens = estimateMapHistoryTokens(formatClosedThreadsForCompression(fullClosed));
    // Trigger on the same full closed-pool token metric shown in Testing Ground,
    // then prefer compressing agingClosed while retaining the recent tail verbatim.
    const poolToCompress = agingClosed.length >= 2 ? agingClosed : agingClosed.concat(retainedClosed);
    const tailToKeep = agingClosed.length >= 2 ? retainedClosed : [];
    const closedText = formatClosedThreadsForCompression(poolToCompress);
    const closedTokens = estimateMapHistoryTokens(closedText);
    const needsThreadCompress = poolToCompress.length >= 2 && fullClosedTokens >= threshold;
    const needsEraPromote = promotingArcs.length >= 2;
    const detailTrigger = Math.min(COMPACTION_MAP_DETAIL_TOKEN_TRIGGER, Math.max(400, Math.round(threshold * 0.43)));
    const candidates = document ? findCompactionCandidates(document, open, { frozenAreaIds }) : null;
    const needsMapCompact = Boolean(
        candidates
        && candidates.mapDetailTokens >= detailTrigger
        && (candidates.bloatedAssets.length >= 2 || candidates.prunableProps.length >= 3),
    );
    if (!needsThreadCompress && !needsEraPromote && !needsMapCompact) return null;

    const openText = open.map(entry => formatEvolutionThreadLine({ ...entry, status: 'open', compressed: false })).join('\n');
    const priorDigestsText = [...eraDigests, ...keptArcDigests].map(formatEvolutionThreadLine).join('\n');
    const promoteText = promotingArcs.map(formatEvolutionThreadLine).join('\n');
    const bloatedText = candidates?.bloatedAssets?.length
        ? candidates.bloatedAssets.map(asset => `- ${asset.id} (${asset.kind}, ${asset.state}, ${asset.publicChars} public chars${asset.hasPrivate ? ', has [PRIVATE]' : ''}): ${asset.detail}`).join('\n')
        : '';
    const prunableText = candidates?.prunableProps?.length
        ? candidates.prunableProps.map(prop => `- ${prop.id} (${prop.kind}, ${prop.state}, at ${prop.location}): ${prop.detail}`).join('\n')
        : '';

    const system = String(settings.mapEvolutionCompressSystemPrompt || DEFAULT_MAP_EVOLUTION_COMPRESS_SYSTEM_PROMPT);
    // Prompt in approximate words (models thrash when counting exact characters),
    // while keeping a generous character ceiling as a quiet safety guardrail.
    const softBudget = Math.min(MAX_EVOLUTION_DIGEST_CHARS, Math.max(800, Math.floor(threshold / 2)));
    const targetWordsHigh = Math.max(90, Math.round(softBudget / 6.2));
    const targetWordsLow = Math.max(60, Math.round(targetWordsHigh * 0.7));
    const hardCapChars = Math.min(MAX_EVOLUTION_DIGEST_CHARS, Math.max(1500, Math.ceil(softBudget * 1.65)));
    const sections = [
        `SITE: ${siteRoot}`,
        `OPEN THREADS — keep these verbatim.\n${openText || '(none)'}`,
    ];
    if (priorDigestsText) {
        sections.push(`PRIOR DIGESTS (context only — do not repeat or rewrite)\n${priorDigestsText}`);
    }
    if (needsEraPromote) {
        sections.push(`ARC DIGESTS TO PROMOTE TO LAYER 1 (merge into 1 era_digests item)\n${promoteText}`);
    }
    if (needsThreadCompress) {
        sections.push(`CLOSED EVENTS TO COMPRESS (${closedTokens} estimated tokens; threshold ${threshold})\n${closedText}\n\nUse 1–3 concise summaries in "digests" (aim for roughly ${targetWordsLow}–${targetWordsHigh} words total, 2–3 sentences each; do not count characters). Preserve lasting changes, unresolved implications, named actors and exact deadlines before routine details. Keep separate obligations distinct. Preserve known settlements, remaining balances and custody of pledges without guessing missing amounts.`);
    }
    if (bloatedText) {
        sections.push(`BLOATED ASSET DETAILS TO DISTILL (rewrite each to 1–2 crisp sentences of present state, ~15–35 words; preserve any [PRIVATE] section verbatim)\n${bloatedText}`);
    }
    if (prunableText) {
        sections.push(`PRUNABLE SPENT OFF-SCREEN PROPS (optional exact IDs in "prune_asset_ids" once captured in digests)\n${prunableText}`);
    }
    sections.push('Return JSON only.');
    const userMessage = sections.join('\n\n');

    let error = '';
    for (let attempt = 0; attempt < 2; attempt++) {
        const raw = await collectText({ ...request, purpose: 'map-evolution-compress',
            profile: request.profile,
            messages: [{ role: 'system', content: system + (attempt ? `\nPrevious digest JSON was invalid: ${error}` : '') },
                { role: 'user', content: userMessage }] });
        const parsed = parseMapArchitectResponse(raw);
        const value = parsed.value;
        const arcRows = Array.isArray(value?.digests) ? value.digests : Array.isArray(value) ? value
            : typeof value?.summary === 'string' ? [value] : [];
        const newArcDigests = needsThreadCompress ? normalizeDigestRows(arcRows) : [];
        const newEraDigests = needsEraPromote ? normalizeDigestRows(value?.era_digests) : [];
        if (newArcDigests.length > 4
            || newArcDigests.reduce((sum, row) => sum + row.summary.length, 0) > hardCapChars
            || newEraDigests.length > 4
            || newEraDigests.reduce((sum, row) => sum + row.summary.length, 0) > hardCapChars) {
            // Never replace history with fragments or discard the end of a long arc.
            if (attempt) return null;
            error = `Rewrite more concisely in 1–3 short summaries (~${targetWordsLow}–${targetWordsHigh} words total).`;
            continue;
        }
        const compacted = document
            ? applyMapCompaction(document, value, { frozenAreaIds, openThreads: open })
            : null;
        const hasThreads = newArcDigests.length > 0 || newEraDigests.length > 0;
        const hasMapChanges = Boolean(compacted?.changed);
        if (hasThreads || hasMapChanges) {
            const threadsBySite = hasThreads
                ? applyLayeredThreadDigests(settings.mapEvolutionThreadsBySite, siteId, {
                    newArcDigests,
                    newEraDigests,
                    keptEraDigests: eraDigests,
                    keptArcDigests: needsEraPromote ? keptArcDigests : [...keptArcDigests, ...promotingArcs],
                    retainedClosed: needsThreadCompress ? tailToKeep : agingClosed.concat(retainedClosed),
                })
                : null;
            return {
                threadsBySite,
                document: hasMapChanges ? compacted.document : null,
                compactedAssetIds: compacted?.compactedAssetIds || [],
                prunedAssetIds: compacted?.prunedAssetIds || [],
            };
        }
        error = parsed.error || 'No valid digests or map compactions.';
    }
    throw new MultihogStateError('World Evolution returned invalid history compression.', 'MAP_EVOLUTION_COMPRESSION_INVALID', 502);
}
