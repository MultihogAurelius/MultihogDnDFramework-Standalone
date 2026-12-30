import {
    deriveMappedBreadcrumb,
    formatOccupancyLocation,
    projectLocationFooter,
    resolveFooterLocationToCandidate,
    SPATIAL_OCCUPANCY_VERSION,
} from '../../public/scripts/multihog/spatial-occupancy.js';
import {
    findFooterLocationField,
    findLatestDungeonLocation,
    inspectMappedRoomFooter,
    isOpenCountryLocation,
    pickActiveSiteForLocation,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { isLocationMappingEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { mergeSnapshotSettings } from '../../public/scripts/multihog/prompt-snapshot.js';
import {
    SHADOW_SPATIAL_JUDGE,
    SPATIAL_RECONCILIATION_JUDGE,
} from '../../public/scripts/multihog/spatial-prompts.js';
import { locationRows } from '../lorebooks/spatial-world.js';
import { resolveOpenCountryTerritoryId } from './spatial-occupancy-migration.js';
import {
    buildCompactSpatialGraph,
    buildShadowJudgmentInput,
    compareShadowToFooter,
    redactNarrationDetailed,
    validateShadowVerdict,
} from './shadow-spatial-judgment.js';
import { readLatestChatOccupancy, resolveOccupancyBreadcrumbFromDb } from './spatial-occupancy-store.js';
import { readNarratorToolResults } from './narrator-tool-store.js';
import { modelCorrection } from './model-correction.js';
import { measurePromptText } from './prompt-accounting.js';
import { MultihogStateError } from './errors.js';

const AUTHORITATIVE_TOOL_NAMES = new Set(['travel', 'start_combat', 'join_combat']);
const RECONCILIATION_KINDS = new Set(['mapped', 'open_country', 'unmapped', 'uncertain']);

function parseJsonObject(rawOutput) {
    if (rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)) {
        return { ok: true, value: rawOutput };
    }
    const text = String(rawOutput ?? '').trim();
    if (!text) return { ok: false, error: 'Empty spatial reconciliation response.' };
    const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text);
    const candidate = fenced ? fenced[1].trim() : text;
    try {
        const parsed = JSON.parse(candidate);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, error: 'Spatial reconciliation verdict must be a JSON object.' };
        }
        return { ok: true, value: parsed };
    } catch (err) {
        return { ok: false, error: `Invalid JSON in spatial reconciliation verdict: ${err.message}` };
    }
}

/**
 * Validate a reconciliation adjudicator verdict against the compact spatial graph.
 */
export function validateReconciliationVerdict(rawOutput, graph) {
    const parsedResult = parseJsonObject(rawOutput);
    if (!parsedResult.ok) {
        return { ok: false, verdict: null, errors: [parsedResult.error] };
    }
    const raw = parsedResult.value;
    const errors = [];
    const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
    if (!RECONCILIATION_KINDS.has(kind)) {
        errors.push(`Unknown kind "${kind}". Expected one of: mapped, open_country, unmapped, uncertain.`);
    }

    const siteId = raw.siteId == null || raw.siteId === '' ? null : String(raw.siteId).trim();
    const areaId = raw.areaId == null || raw.areaId === '' ? null : String(raw.areaId).trim();
    const unmappedLabel = raw.unmappedLabel == null || raw.unmappedLabel === '' ? null : String(raw.unmappedLabel).trim();
    const supportingPassage = typeof raw.supportingPassage === 'string' ? raw.supportingPassage.trim() : '';
    const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';

    if (kind === 'mapped') {
        if (!siteId || !areaId) {
            errors.push('Kind "mapped" requires both siteId and areaId.');
        } else if (!graph.hasNode(siteId, areaId)) {
            errors.push(`Unknown destination (${siteId}, ${areaId}) not present in spatial graph.`);
        }
        if (!supportingPassage) {
            errors.push('Kind "mapped" requires a non-empty supportingPassage.');
        }
    } else if (kind === 'unmapped') {
        if (siteId !== null || areaId !== null) {
            errors.push(`Kind "unmapped" must not set siteId/areaId (got ${siteId}, ${areaId}).`);
        }
        if (!supportingPassage) {
            errors.push('Kind "unmapped" requires a non-empty supportingPassage.');
        }
    } else if (kind === 'open_country' || kind === 'uncertain') {
        if (siteId !== null || areaId !== null) {
            errors.push(`Kind "${kind}" must not set siteId/areaId (got ${siteId}, ${areaId}).`);
        }
    }

    const rawCrossings = raw.crossedGateways === undefined ? [] : raw.crossedGateways;
    const crossedGateways = [];
    if (!Array.isArray(rawCrossings)) {
        errors.push('crossedGateways must be an array.');
    } else {
        for (let i = 0; i < rawCrossings.length; i++) {
            const gw = rawCrossings[i];
            if (!gw || typeof gw !== 'object') {
                errors.push(`crossedGateways[${i}] must be an object.`);
                continue;
            }
            const fromSiteId = String(gw.fromSiteId || '').trim();
            const fromAreaId = String(gw.fromAreaId || '').trim();
            const toSiteId = String(gw.toSiteId || '').trim();
            const toAreaId = String(gw.toAreaId || '').trim();
            if (!graph.hasNode(fromSiteId, fromAreaId) || !graph.hasNode(toSiteId, toAreaId)) {
                errors.push(`crossedGateways[${i}] references unknown node (${fromSiteId}/${fromAreaId} -> ${toSiteId}/${toAreaId}).`);
                continue;
            }
            crossedGateways.push({ fromSiteId, fromAreaId, toSiteId, toAreaId });
        }
    }

    if (errors.length) return { ok: false, verdict: null, errors };
    return {
        ok: true,
        verdict: { kind, siteId, areaId, unmappedLabel, crossedGateways, supportingPassage, reason },
        errors: [],
    };
}

function mapsListFromSnapshot(snapshot) {
    const maps = snapshot?.lore?.maps;
    if (!maps || typeof maps !== 'object') return [];
    const seen = new Set();
    const list = [];
    for (const site of Object.values(maps)) {
        const id = site?.entryId || site?.id;
        if (!id || !site?.document || seen.has(id)) continue;
        seen.add(id);
        list.push(site);
    }
    return list;
}

function latestPlayerIntent(snapshot) {
    const messages = snapshot?.chat?.messages || [];
    for (let i = messages.length - 1; i >= 0; i--) {
        const payload = messages[i]?.payload || messages[i];
        if (payload?.is_user) return String(payload.mes || '').trim();
    }
    return '';
}

function extractAuthoritativeToolOutcomes(repository, runId) {
    if (!repository?.database || !runId) return [];
    const results = readNarratorToolResults(repository.database, runId);
    const out = [];
    for (const stored of results) {
        const name = stored?.call?.name;
        if (!AUTHORITATIVE_TOOL_NAMES.has(name)) continue;
        const entry = { tool: name };
        if (stored.call.arguments && typeof stored.call.arguments === 'object') {
            entry.arguments = stored.call.arguments;
        }
        if (stored.result != null) entry.result = stored.result;
        out.push(entry);
    }
    return out;
}

function buildMappedOccupancy({ repository = null, scopeId = null, mapsList, siteId, areaId, crossedGateways = [], source, reconciliation, supportingPassage = '', reason = '' }) {
    const dbCrumbs = repository?.database && scopeId
        ? resolveOccupancyBreadcrumbFromDb(repository.database, scopeId, { kind: 'mapped', siteId, areaId })
        : null;
    const breadcrumbSnapshot = dbCrumbs?.length
        ? dbCrumbs
        : (deriveMappedBreadcrumb(mapsList, siteId, areaId) || [siteId, areaId]);
    return {
        version: SPATIAL_OCCUPANCY_VERSION,
        kind: 'mapped',
        siteId,
        areaId,
        breadcrumbSnapshot,
        ...(crossedGateways.length ? { crossedGateways } : {}),
        source,
        reconciliation,
        ...(supportingPassage ? { supportingPassage } : {}),
        ...(reason ? { reason } : {}),
    };
}

function buildOpenCountryOccupancy({ territoryId = null, breadcrumbSnapshot = [], source, reconciliation, supportingPassage = '', reason = '' }) {
    return {
        version: SPATIAL_OCCUPANCY_VERSION,
        kind: 'open_country',
        siteId: null,
        areaId: null,
        territoryId,
        breadcrumbSnapshot,
        source,
        reconciliation,
        ...(supportingPassage ? { supportingPassage } : {}),
        ...(reason ? { reason } : {}),
    };
}

function buildUnmappedOccupancy({ label = null, parentSiteId = null, breadcrumbSnapshot = [], source, reconciliation, supportingPassage = '', reason = '' }) {
    return {
        version: SPATIAL_OCCUPANCY_VERSION,
        kind: 'unmapped',
        siteId: null,
        areaId: null,
        label,
        parentSiteId,
        breadcrumbSnapshot,
        source,
        reconciliation,
        ...(supportingPassage ? { supportingPassage } : {}),
        ...(reason ? { reason } : {}),
    };
}

function applyProjectedFooter(reply, occupancy, mapsList, { repository = null, scopeId = null } = {}) {
    let projectedOccupancy = occupancy;
    if (occupancy?.kind === 'mapped' && repository?.database && scopeId) {
        const dbCrumbs = resolveOccupancyBreadcrumbFromDb(repository.database, scopeId, occupancy);
        if (dbCrumbs?.length) {
            projectedOccupancy = { ...occupancy, breadcrumbSnapshot: dbCrumbs };
            // Pass null for mapsInput so projectLocationFooter uses the authoritative DB breadcrumb.
            const nextMes = projectLocationFooter(reply.mes, projectedOccupancy, null);
            if (nextMes !== reply.mes) {
                reply.mes = nextMes;
                reply.extra = { ...(reply.extra || {}), token_count: measurePromptText(reply.mes).textTokens };
            }
            return;
        }
    }
    const nextMes = projectLocationFooter(reply.mes, projectedOccupancy, mapsList);
    if (nextMes !== reply.mes) {
        reply.mes = nextMes;
        reply.extra = { ...(reply.extra || {}), token_count: measurePromptText(reply.mes).textTokens };
    }
}

async function dispatchTextOnce(provider, request, purpose, messages) {
    let answer = '';
    let rejection = null;
    try {
        for await (const event of provider.dispatch({ ...request, purpose, messages, tools: [] })) {
            if (event.type === 'delta') answer += event.text || '';
            if (event.type === 'tool_call') rejection = 'unexpected-tool-call';
            if (event.finishReason === 'length') rejection = 'output-truncated';
        }
    } catch {
        request.signal?.throwIfAborted();
        rejection = 'provider-interruption';
    }
    return { answer, rejection };
}

function resolveTerritoryIdFromDb(repository, scopeId, breadcrumb = []) {
    if (!repository?.database || !scopeId || !breadcrumb.length) return null;
    try {
        const hasEntries = repository.database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'entries\'').get()
            && repository.database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'scope_books\'').get();
        if (!hasEntries) return null;
        return resolveOpenCountryTerritoryId(breadcrumb.join(', '), locationRows(repository.database, scopeId));
    } catch {
        return null;
    }
}

/**
 * Determine and reconcile the party's committed spatial occupancy after narration completes,
 * strictly before `finalizeGeneration` persists the message and releases post-turn agents.
 * Never replays committed Narrator tools.
 */
export async function reconcileSpatialOccupancy({
    reply,
    snapshot,
    repository,
    run,
    provider,
    request,
    completedTravel = null,
    observe = null,
}) {
    const mapsList = mapsListFromSnapshot(snapshot);
    const mappingEnabled = Boolean(mapsList.length) && isLocationMappingEnabled(mergeSnapshotSettings(snapshot));

    // 1. Authoritative open-country travel result.
    if (completedTravel && isOpenCountryLocation(completedTravel.location)) {
        const footerField = findFooterLocationField(reply.mes);
        const baseCrumbs = snapshot?.travel?.territory
            ? [snapshot.travel.territory]
            : (footerField?.location ? footerField.location.split(/\s*(?:::|,|\/|>|›|»|→)\s*/).map(p => p.trim()).filter(p => p && !/^\[open\]$/i.test(p)) : []);
        const occupancy = buildOpenCountryOccupancy({
            territoryId: snapshot?.travel?.territoryId || null,
            breadcrumbSnapshot: baseCrumbs,
            source: 'travel',
            reconciliation: 'travel-authoritative',
        });
        applyProjectedFooter(reply, occupancy, mapsList);
        observe?.({ decision: 'travel-authoritative', occupancy });
        return { occupancy, reconciliation: 'travel-authoritative', shadowVerdict: null, adjudicated: false };
    }

    // 2. Mapping disabled or no scoped maps: commit footer classification without LLM calls.
    if (!mappingEnabled) {
        observe?.({ decision: 'mapping-unavailable' });
        const field = findFooterLocationField(reply.mes);
        if (!field?.location) return { occupancy: null, reconciliation: 'no-footer', shadowVerdict: null, adjudicated: false };
        const baseCrumbs = field.location.split(/\s*(?:::|,|\/|>|›|»|→)\s*/).map(p => p.trim()).filter(p => p && !/^\[open\]$/i.test(p));
        if (isOpenCountryLocation(field.location)) {
            const occupancy = buildOpenCountryOccupancy({
                territoryId: resolveTerritoryIdFromDb(repository, snapshot.lore?.scopeId, baseCrumbs),
                breadcrumbSnapshot: baseCrumbs,
                source: 'footer_only',
                reconciliation: 'footer-only',
            });
            return { occupancy, reconciliation: 'footer-only', shadowVerdict: null, adjudicated: false };
        }
        const occupancy = buildUnmappedOccupancy({
            label: field.location,
            breadcrumbSnapshot: field.location.split(/\s*(?:::|,|\/|>|›|»|→)\s*/).map(p => p.trim()).filter(Boolean),
            source: 'footer_only',
            reconciliation: 'footer-only',
        });
        return { occupancy, reconciliation: 'footer-only', shadowVerdict: null, adjudicated: false };
    }

    // 3. Previous committed occupancy (strictly from SQLite when a DB is present — never fall back past uncertain).
    const hasDb = Boolean(repository?.database && run?.chatId);
    const excludeMessageId = run?.mode && run.mode !== 'append' ? run.assistantMessageId : null;
    const storedPrevious = hasDb
        ? readLatestChatOccupancy(repository.database, run.chatId, { excludeMessageId })
        : null;
    const previousFooterText = hasDb
        ? ''
        : findLatestDungeonLocation((snapshot.chat?.messages || []).map(row => row.payload || row));
    let previous = null;
    if (storedPrevious?.kind === 'mapped') {
        const liveCrumbs = resolveOccupancyBreadcrumbFromDb(repository.database, snapshot.lore?.scopeId, storedPrevious);
        const derived = deriveMappedBreadcrumb(mapsList, storedPrevious.siteId, storedPrevious.areaId);
        const canonical = (derived || liveCrumbs || storedPrevious.breadcrumbSnapshot || []).join(', ');
        previous = {
            kind: 'mapped',
            siteId: storedPrevious.siteId,
            areaId: storedPrevious.areaId,
            canonical,
        };
    } else if (storedPrevious?.kind === 'open_country') {
        previous = { kind: 'open_country', siteId: null, areaId: null, canonical: formatOccupancyLocation(storedPrevious) };
    } else if (storedPrevious?.kind === 'unmapped') {
        previous = { kind: 'unmapped', siteId: null, areaId: null, canonical: formatOccupancyLocation(storedPrevious) };
    } else if (storedPrevious?.kind === 'uncertain') {
        previous = { kind: 'uncertain', siteId: null, areaId: null, canonical: '' };
    } else if (!hasDb && previousFooterText) {
        const resolvedPrev = resolveFooterLocationToCandidate(mapsList, previousFooterText);
        if (resolvedPrev?.kind === 'mapped') {
            previous = {
                kind: 'mapped',
                siteId: resolvedPrev.siteId,
                areaId: resolvedPrev.areaId,
                canonical: (deriveMappedBreadcrumb(mapsList, resolvedPrev.siteId, resolvedPrev.areaId) || []).join(', ') || previousFooterText,
            };
        } else if (resolvedPrev?.kind === 'open_country') {
            previous = { kind: 'open_country', siteId: null, areaId: null, canonical: previousFooterText };
        }
    }

    // 4. Structural footer inspection + deterministic canonicalization (no narrator:location LLM call).
    const inspection = inspectMappedRoomFooter(snapshot.lore.maps, reply.mes);
    observe?.(inspection);
    if (inspection.decision === 'ambiguous-site') {
        throw new MultihogStateError('The Location field matches more than one hosted map. The narrative draft was retained.', 'NARRATOR_LOCATION_INVALID', 422);
    }
    if (inspection.decision === 'host-gateway-conflict') {
        throw new MultihogStateError('The Location field appends a direct host gateway as a room inside its child map. The narrative draft was retained.', 'NARRATOR_LOCATION_INVALID', 422);
    }
    if (inspection.decision === 'no-usable-field') {
        if (previous?.kind === 'open_country' || (!hasDb && isOpenCountryLocation(previousFooterText))) {
            return { occupancy: null, reconciliation: 'no-footer', shadowVerdict: null, adjudicated: false };
        }
        const previousSite = previous?.kind === 'mapped'
            ? previous.siteId
            : (!hasDb ? pickActiveSiteForLocation(mapsList, previousFooterText) : null);
        if (previousSite) {
            throw new MultihogStateError('The reply has no usable Location field after a mapped site. The narrative draft was retained.', 'NARRATOR_LOCATION_INVALID', 422);
        }
        return { occupancy: null, reconciliation: 'no-footer', shadowVerdict: null, adjudicated: false };
    }
    if (inspection.repair?.namedRoom) {
        const { start, end, path, namedRoom } = inspection.repair;
        reply.mes = reply.mes.slice(0, start) + `(Location: ${[...path, namedRoom].join(', ')})` + reply.mes.slice(end);
        reply.extra = { ...(reply.extra || {}), token_count: measurePromptText(reply.mes).textTokens };
    }

    const footerCandidate = resolveFooterLocationToCandidate(mapsList, reply.mes, { isFullMessage: true });
    if (!footerCandidate) {
        return { occupancy: null, reconciliation: 'no-footer', shadowVerdict: null, adjudicated: false };
    }

    // If neither previous nor footer touches a mapped room-scale area (and inspection did not flag correction-required), commit directly.
    const previousMapped = previous?.kind === 'mapped' ? { siteId: previous.siteId, areaId: previous.areaId, canonical: previous.canonical } : null;
    const footerMapped = footerCandidate.kind === 'mapped' ? { siteId: footerCandidate.siteId, areaId: footerCandidate.areaId } : null;
    if (!previousMapped && !footerMapped && inspection.decision !== 'correction-required') {
        const occupancy = footerCandidate.kind === 'open_country'
            ? buildOpenCountryOccupancy({
                territoryId: resolveTerritoryIdFromDb(repository, snapshot.lore?.scopeId, footerCandidate.breadcrumbSnapshot),
                breadcrumbSnapshot: footerCandidate.breadcrumbSnapshot,
                source: 'footer_only',
                reconciliation: 'footer-only',
            })
            : buildUnmappedOccupancy({
                label: footerCandidate.label,
                parentSiteId: footerCandidate.parentSiteId,
                breadcrumbSnapshot: footerCandidate.breadcrumbSnapshot,
                source: 'footer_only',
                reconciliation: 'footer-only',
            });
        applyProjectedFooter(reply, occupancy, mapsList);
        return { occupancy, reconciliation: 'footer-only', shadowVerdict: null, adjudicated: false };
    }

    // 5. Independent Shadow Spatial Judge (strictly redacted, zero write authority).
    const graph = buildCompactSpatialGraph(mapsList);
    const playerIntent = latestPlayerIntent(snapshot);
    const toolOutcomes = extractAuthoritativeToolOutcomes(repository, run?.id);
    const shadowInput = buildShadowJudgmentInput({
        graph,
        previous: previousMapped,
        playerIntent,
        toolOutcomes,
        narration: reply.mes,
        reasoningContent: reply.extra?.reasoning || null,
    });

    const shadowMessages = [
        { role: 'system', content: SHADOW_SPATIAL_JUDGE },
        { role: 'user', content: shadowInput.userPayload },
    ];
    let shadowResult = { ok: false, verdict: null, errors: ['Not executed'] };
    for (let attempt = 0; attempt < 2; attempt++) {
        request.signal?.throwIfAborted();
        const { answer, rejection } = await dispatchTextOnce(provider, request, 'narrator:spatial', shadowMessages);
        if (rejection) {
            shadowResult = { ok: false, verdict: null, errors: [rejection] };
        } else {
            shadowResult = validateShadowVerdict(answer, graph, { previous: previousMapped });
            if (shadowResult.ok) break;
        }
        if (attempt === 0) {
            shadowMessages.push(...modelCorrection({
                message: `Invalid shadow verdict: ${shadowResult.errors.join(' ')} Return valid raw JSON only.`,
            }));
        }
    }

    const comparison = compareShadowToFooter({
        footerResolved: footerMapped,
        shadowResult,
    });
    observe?.({
        decision: 'shadow-reconciliation',
        reconciliation: comparison.reconciliation,
        footerCandidate,
        shadowOk: shadowResult.ok,
        shadowVerdict: shadowResult.verdict,
        shadowErrors: shadowResult.errors,
    });

    // 6a. Fast path: footer and shadow agree on the exact same mapped (siteId, areaId).
    if (comparison.reconciliation === 'agree-mapped' && footerMapped && shadowResult.ok) {
        const occupancy = buildMappedOccupancy({
            repository,
            scopeId: snapshot.lore?.scopeId,
            mapsList,
            siteId: footerMapped.siteId,
            areaId: footerMapped.areaId,
            crossedGateways: shadowResult.verdict.crossedGateways || [],
            source: 'reconciled',
            reconciliation: 'agree-mapped',
            supportingPassage: shadowResult.verdict.supportingPassage,
            reason: shadowResult.verdict.reason,
        });
        applyProjectedFooter(reply, occupancy, mapsList, { repository, scopeId: snapshot.lore?.scopeId });
        return { occupancy, reconciliation: 'agree-mapped', shadowVerdict: shadowResult.verdict, adjudicated: false };
    }

    // 6b. Fast path: both agree the destination is unmapped (or open country + shadow unmapped), unless inspection flagged a mapped room mismatch.
    if (shadowResult.ok && shadowResult.verdict.verdict === 'unmapped' && footerCandidate.kind !== 'mapped' && inspection.decision !== 'correction-required') {
        const occupancy = footerCandidate.kind === 'open_country'
            ? buildOpenCountryOccupancy({
                territoryId: resolveTerritoryIdFromDb(repository, snapshot.lore?.scopeId, footerCandidate.breadcrumbSnapshot),
                breadcrumbSnapshot: footerCandidate.breadcrumbSnapshot,
                source: 'reconciled',
                reconciliation: 'agree-unmapped',
                supportingPassage: shadowResult.verdict.supportingPassage,
                reason: shadowResult.verdict.reason,
            })
            : buildUnmappedOccupancy({
                label: footerCandidate.label || shadowResult.verdict.unmappedLabel,
                parentSiteId: footerCandidate.parentSiteId,
                breadcrumbSnapshot: footerCandidate.breadcrumbSnapshot,
                source: 'reconciled',
                reconciliation: 'agree-unmapped',
                supportingPassage: shadowResult.verdict.supportingPassage,
                reason: shadowResult.verdict.reason,
            });
        applyProjectedFooter(reply, occupancy, mapsList);
        return { occupancy, reconciliation: 'agree-unmapped', shadowVerdict: shadowResult.verdict, adjudicated: false };
    }

    // 6c. Conflict / abstention / invalid shadow: bounded adjudication without replaying tools.
    const candidateA = footerCandidate.kind === 'mapped'
        ? {
            kind: 'mapped',
            siteId: footerCandidate.siteId,
            areaId: footerCandidate.areaId,
            canonical: (deriveMappedBreadcrumb(mapsList, footerCandidate.siteId, footerCandidate.areaId) || []).join(', '),
        }
        : footerCandidate.kind === 'open_country'
            ? { kind: 'open_country', canonical: formatOccupancyLocation({ kind: 'open_country', breadcrumbSnapshot: footerCandidate.breadcrumbSnapshot }) }
            : { kind: 'unmapped', label: footerCandidate.label };

    const candidateB = shadowResult.ok
        ? {
            verdict: shadowResult.verdict.verdict,
            siteId: shadowResult.verdict.siteId,
            areaId: shadowResult.verdict.areaId,
            canonical: shadowResult.verdict.siteId && shadowResult.verdict.areaId
                ? (deriveMappedBreadcrumb(mapsList, shadowResult.verdict.siteId, shadowResult.verdict.areaId) || []).join(', ')
                : null,
            unmappedLabel: shadowResult.verdict.unmappedLabel,
            supportingPassage: shadowResult.verdict.supportingPassage,
            reason: shadowResult.verdict.reason,
        }
        : { verdict: 'invalid', errors: shadowResult.errors };

    const redactedNarration = redactNarrationDetailed(reply.mes).text;
    const reconPayload = [
        '## PREVIOUS COMMITTED OCCUPANCY',
        previousMapped ? JSON.stringify(previousMapped) : (previous ? JSON.stringify(previous) : 'null'),
        '',
        '## PLAYER INTENT',
        playerIntent || '(none)',
        '',
        '## AUTHORITATIVE TOOL OUTCOMES',
        toolOutcomes.length ? JSON.stringify(toolOutcomes) : '[]',
        '',
        '## COMPACT SPATIAL GRAPH',
        JSON.stringify({ sites: graph.sites, gateways: graph.gateways }),
        '',
        '## CANDIDATE A (proposed Location field)',
        JSON.stringify(candidateA),
        '',
        '## CANDIDATE B (independent spatial judgment)',
        JSON.stringify(candidateB),
        '',
        '## COMPLETED NARRATION (choices, reasoning, and Location footer redacted)',
        redactedNarration || '(empty)',
    ].join('\n');

    const reconMessages = [
        { role: 'system', content: SPATIAL_RECONCILIATION_JUDGE },
        { role: 'user', content: reconPayload },
    ];
    let reconResult = { ok: false, verdict: null, errors: ['Not executed'] };
    for (let attempt = 0; attempt < 2; attempt++) {
        request.signal?.throwIfAborted();
        const { answer, rejection } = await dispatchTextOnce(provider, request, 'narrator:spatial-reconcile', reconMessages);
        if (rejection) {
            reconResult = { ok: false, verdict: null, errors: [rejection] };
        } else {
            reconResult = validateReconciliationVerdict(answer, graph);
            if (reconResult.ok) break;
        }
        if (attempt === 0) {
            reconMessages.push(...modelCorrection({
                message: `Invalid reconciliation verdict: ${reconResult.errors.join(' ')} Return valid raw JSON only.`,
            }));
        }
    }

    observe?.({
        decision: 'reconciliation-adjudicated',
        priorReconciliation: comparison.reconciliation,
        adjudicatedOk: reconResult.ok,
        adjudicated: reconResult.verdict,
        errors: reconResult.errors,
    });

    if (reconResult.ok && reconResult.verdict.kind === 'uncertain' && previous?.kind === 'uncertain') {
        const occupancy = {
            version: SPATIAL_OCCUPANCY_VERSION,
            kind: 'uncertain',
            siteId: null,
            areaId: null,
            source: 'reconciled',
            reconciliation: 'legacy-uncertain',
            ...(reconResult.verdict.supportingPassage ? { supportingPassage: reconResult.verdict.supportingPassage } : {}),
            ...(reconResult.verdict.reason ? { reason: reconResult.verdict.reason } : {}),
        };
        return {
            occupancy,
            reconciliation: 'legacy-uncertain',
            shadowVerdict: shadowResult.verdict,
            adjudicated: true,
        };
    }

    if (!reconResult.ok || reconResult.verdict.kind === 'uncertain') {
        const detail = reconResult.ok
            ? reconResult.verdict.reason
            : reconResult.errors.join(' ');
        throw new MultihogStateError(
            `Could not reconcile occupied location with completed narration${detail ? ` (${detail})` : ''}. The narrative draft was retained.`,
            'NARRATOR_LOCATION_INVALID',
            422,
        );
    }

    const finalVerdict = reconResult.verdict;
    let occupancy;
    if (finalVerdict.kind === 'mapped') {
        occupancy = buildMappedOccupancy({
            repository,
            scopeId: snapshot.lore?.scopeId,
            mapsList,
            siteId: finalVerdict.siteId,
            areaId: finalVerdict.areaId,
            crossedGateways: finalVerdict.crossedGateways || [],
            source: 'adjudicated',
            reconciliation: 'recovered',
            supportingPassage: finalVerdict.supportingPassage,
            reason: finalVerdict.reason,
        });
    } else if (finalVerdict.kind === 'open_country') {
        const baseCrumbs = footerCandidate.kind === 'open_country'
            ? footerCandidate.breadcrumbSnapshot
            : (previous?.canonical ? previous.canonical.split(/\s*(?:::|,|\/|>|›|»|→)\s*/).map(p => p.trim()).filter(p => p && !/^\[open\]$/i.test(p)) : []);
        occupancy = buildOpenCountryOccupancy({
            territoryId: snapshot?.travel?.territoryId || resolveTerritoryIdFromDb(repository, snapshot.lore?.scopeId, baseCrumbs),
            breadcrumbSnapshot: baseCrumbs,
            source: 'adjudicated',
            reconciliation: 'recovered',
            supportingPassage: finalVerdict.supportingPassage,
            reason: finalVerdict.reason,
        });
    } else {
        let parentSiteId = footerCandidate.parentSiteId || null;
        let ancestorCrumbs = footerCandidate.breadcrumbSnapshot || [];
        if (!parentSiteId && !ancestorCrumbs.length) {
            const anchorSiteId = footerCandidate.kind === 'mapped'
                ? footerCandidate.siteId
                : (previousMapped?.siteId || null);
            if (anchorSiteId) {
                parentSiteId = anchorSiteId;
                const anchorAreaId = footerCandidate.kind === 'mapped'
                    ? footerCandidate.areaId
                    : (previousMapped?.areaId || null);
                const dbCrumbs = anchorAreaId && repository?.database && snapshot.lore?.scopeId
                    ? resolveOccupancyBreadcrumbFromDb(repository.database, snapshot.lore.scopeId, { kind: 'mapped', siteId: anchorSiteId, areaId: anchorAreaId })
                    : null;
                const fullCrumbs = dbCrumbs?.length
                    ? dbCrumbs
                    : (anchorAreaId ? (deriveMappedBreadcrumb(mapsList, anchorSiteId, anchorAreaId) || []) : []);
                ancestorCrumbs = fullCrumbs.length > 1 ? fullCrumbs.slice(0, -1) : fullCrumbs;
            }
        }
        occupancy = buildUnmappedOccupancy({
            label: finalVerdict.unmappedLabel || footerCandidate.label || 'Unmapped location',
            parentSiteId,
            breadcrumbSnapshot: ancestorCrumbs,
            source: 'adjudicated',
            reconciliation: 'unmapped-restraint',
            supportingPassage: finalVerdict.supportingPassage,
            reason: finalVerdict.reason,
        });
    }

    applyProjectedFooter(reply, occupancy, mapsList, { repository, scopeId: snapshot.lore?.scopeId });
    return {
        occupancy,
        reconciliation: occupancy.reconciliation,
        shadowVerdict: shadowResult.verdict,
        adjudicated: true,
    };
}
