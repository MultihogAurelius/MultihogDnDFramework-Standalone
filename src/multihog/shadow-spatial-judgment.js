import {
    coerceAssetState,
    normalizeDungeonLabel,
    splitLocationSegments,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';

export const SHADOW_VERDICT_KINDS = Object.freeze([
    'stay',
    'move',
    'unmapped',
    'insufficient_evidence',
]);

const BLOCKED_GATEWAY_STATES = new Set(['LOCKED', 'BLOCKED', 'DESTROYED', 'REMOVED', 'LEFT']);
const GATEWAY_ASSET_KINDS = new Set(['SUBDUNGEON', 'SUBINTERIOR']);

function leafLabel(siteRoot) {
    const parts = splitLocationSegments(siteRoot);
    return parts.at(-1) || String(siteRoot || '').trim();
}

function findGatewayAsset(hostDocument, hostAreaId, childSite, childCountAtArea) {
    const candidates = (hostDocument?.assets || []).filter(asset =>
        GATEWAY_ASSET_KINDS.has(String(asset?.kind || '').toUpperCase())
        && asset.location === hostAreaId);
    if (!candidates.length) return null;
    const childRootNorm = normalizeDungeonLabel(childSite?.siteRoot);
    const childLeafNorm = normalizeDungeonLabel(leafLabel(childSite?.siteRoot));
    const exact = candidates.filter(asset => {
        const nameNorm = normalizeDungeonLabel(asset.name);
        return (childRootNorm && nameNorm === childRootNorm) || (childLeafNorm && nameNorm === childLeafNorm);
    });
    if (exact.length === 1) return exact[0];
    if (candidates.length === 1 && childCountAtArea === 1) return candidates[0];
    return null;
}

const MAX_TRANSITION_GEOMETRY_CHARS = 120;

function compactGeometryHint(rawGeometry) {
    const raw = Array.isArray(rawGeometry)
        ? rawGeometry.map(item => String(item ?? '').trim()).filter(Boolean).join(' ')
        : String(rawGeometry ?? '').trim();
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    if (!cleaned) return null;
    if (cleaned.length <= MAX_TRANSITION_GEOMETRY_CHARS) return cleaned;
    const clipped = cleaned.slice(0, MAX_TRANSITION_GEOMETRY_CHARS - 1);
    const lastSpace = clipped.lastIndexOf(' ');
    return `${(lastSpace > 40 ? clipped.slice(0, lastSpace) : clipped).trimEnd()}…`;
}

/**
 * Build a compact, read-only spatial graph spanning all scoped maps.
 * Includes short geometry cues only for candidate threshold/transition areas
 * (site entrances and child-map host gateways), keeping non-transition essays
 * and non-gateway lore with the Narrator. Never mutates input map records.
 */
export function buildCompactSpatialGraph(mapsInput) {
    const rawList = Array.isArray(mapsInput)
        ? mapsInput
        : Object.values(mapsInput || {});

    const byId = new Map();
    for (const site of rawList) {
        const entryId = site?.entryId || site?.id;
        if (!entryId || !site?.document) continue;
        if (!byId.has(entryId)) byId.set(entryId, site);
    }

    const hostGatewayAreas = new Set();
    for (const child of byId.values()) {
        if (child.hostEntryId && child.hostAreaId) {
            hostGatewayAreas.add(`${child.hostEntryId}::${child.hostAreaId}`);
        }
    }

    const sites = [];
    const areaIndex = new Map();
    let areaCount = 0;
    let connectionCount = 0;

    for (const [siteId, site] of byId.entries()) {
        const doc = site.document || {};
        const entranceAreaId = doc.entranceAreaId || null;
        const areas = (Array.isArray(doc.areas) ? doc.areas : []).map(area => {
            const areaId = String(area?.id || '');
            const connections = (Array.isArray(area?.connections) ? area.connections : [])
                .map(conn => ({
                    to: String(conn?.to || ''),
                    state: String(conn?.state || 'OPEN').toUpperCase(),
                }))
                .filter(conn => conn.to);
            connectionCount += connections.length;
            const isTransitionArea = (entranceAreaId && areaId === entranceAreaId)
                || hostGatewayAreas.has(`${siteId}::${areaId}`);
            const geometryHint = isTransitionArea ? compactGeometryHint(area?.geometry) : null;
            areaIndex.set(`${siteId}::${areaId}`, {
                siteId,
                siteRoot: site.siteRoot || site.label || siteId,
                areaId,
                name: String(area?.name || areaId),
                connections,
                ...(geometryHint ? { geometry: geometryHint } : {}),
            });
            return {
                id: areaId,
                name: String(area?.name || areaId),
                connections,
                ...(geometryHint ? { geometry: geometryHint } : {}),
            };
        });
        areaCount += areas.length;
        sites.push({
            siteId,
            siteRoot: String(site.siteRoot || site.label || siteId),
            label: String(site.label || leafLabel(site.siteRoot) || siteId),
            kind: String(doc.kind || ''),
            parentId: site.parentId || null,
            hostEntryId: site.hostEntryId || null,
            hostAreaId: site.hostAreaId || null,
            entranceAreaId,
            areas,
        });
    }

    const gateways = [];
    let blockedGatewayCount = 0;
    let staleGatewayCount = 0;

    for (const child of byId.values()) {
        const childId = child.entryId || child.id;
        if (!child.hostEntryId) continue;
        const parent = byId.get(child.hostEntryId);
        const childCountAtArea = parent
            ? [...byId.values()].filter(s => s.hostEntryId === child.hostEntryId && s.hostAreaId === child.hostAreaId).length
            : 0;
        const gatewayArea = parent?.document?.areas?.find(a => a.id === child.hostAreaId) || null;
        const entranceArea = child.document?.areas?.find(a => a.id === child.document.entranceAreaId) || null;
        const gatewayAsset = parent && gatewayArea
            ? findGatewayAsset(parent.document, gatewayArea.id, child, childCountAtArea)
            : null;
        const assetState = gatewayAsset ? coerceAssetState(gatewayAsset.state) : 'OPEN';
        const blocked = BLOCKED_GATEWAY_STATES.has(assetState);
        let staleReason = '';
        if (!parent?.document) staleReason = `missing parent map ${child.hostEntryId}`;
        else if (!gatewayArea) staleReason = `missing host gateway area ${child.hostAreaId || '(none)'}`;
        else if (!entranceArea) staleReason = `missing entrance area ${child.document?.entranceAreaId || '(none)'}`;

        if (blocked) blockedGatewayCount++;
        if (staleReason) staleGatewayCount++;

        gateways.push({
            fromSiteId: child.hostEntryId,
            fromAreaId: child.hostAreaId || null,
            toSiteId: childId,
            toAreaId: child.document?.entranceAreaId || null,
            assetState,
            state: staleReason ? 'STALE' : (blocked ? assetState : 'OPEN'),
            staleReason: staleReason || null,
        });
    }

    const payload = { sites, gateways };
    const serializedBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');

    return {
        sites,
        gateways,
        stats: {
            siteCount: sites.length,
            areaCount,
            connectionCount,
            gatewayCount: gateways.length,
            blockedGatewayCount,
            staleGatewayCount,
            serializedBytes,
        },
        hasNode(siteId, areaId) {
            return areaIndex.has(`${siteId}::${areaId}`);
        },
        getNode(siteId, areaId) {
            return areaIndex.get(`${siteId}::${areaId}`) || null;
        },
        findGateway(siteA, areaA, siteB, areaB) {
            return gateways.find(gw =>
                (gw.fromSiteId === siteA && gw.fromAreaId === areaA && gw.toSiteId === siteB && gw.toAreaId === areaB)
                || (gw.toSiteId === siteA && gw.toAreaId === areaA && gw.fromSiteId === siteB && gw.fromAreaId === areaB)) || null;
        },
        findDirectGatewayBetweenSites(siteA, siteB) {
            return gateways.filter(gw => !gw.staleReason && (
                (gw.fromSiteId === siteA && gw.toSiteId === siteB)
                || (gw.toSiteId === siteA && gw.fromSiteId === siteB)
            ));
        },
    };
}

export function formatCompactSpatialGraph(graph) {
    return JSON.stringify({
        sites: graph.sites,
        gateways: graph.gateways,
    });
}

const THINK_BLOCK_RE = /<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi;
const CHOICES_BLOCK_RE = /<choices\b[^>]*>[\s\S]*?(?:<\/choices>|$)/gi;
const LOCATION_FOOTER_LINE_RE = /^\s*(?:\*{0,3}\([^)\r\n]*\)\*{0,3}\s*\|\s*)*\*{0,3}\(\s*Location\s*:[^)\r\n]*\)\*{0,3}(?:\s*\|\s*\*{0,3}\([^)\r\n]*\)\*{0,3})*\s*$|^\s*\*{0,3}\s*Location\s*:[^\r\n]*\*{0,3}\s*$/i;
const LEVEL_TIME_LINE_RE = /^\s*\*{0,3}\s*Level\s+[^\r\n|]+\|\s*[^\r\n]+\*{0,3}\s*$/i;

/**
 * Strictly redact private reasoning, offered <choices>, and the Narrator's proposed
 * Location footer from completed narration before passing it to the shadow spatial judge.
 */
export function redactNarrationDetailed(rawText) {
    let text = String(rawText ?? '');
    let reasoningStripped = 0;
    let choicesStripped = 0;
    let footerStripped = 0;

    text = text.replace(THINK_BLOCK_RE, () => {
        reasoningStripped++;
        return '';
    });
    text = text.replace(CHOICES_BLOCK_RE, () => {
        choicesStripped++;
        return '';
    });

    const lines = text.split(/\r?\n/);
    const kept = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (LOCATION_FOOTER_LINE_RE.test(line)) {
            footerStripped++;
            // Also drop an immediately following "*Level X | HH:MM AM, Day Y*" footer line.
            if (i + 1 < lines.length && LEVEL_TIME_LINE_RE.test(lines[i + 1])) {
                i++;
            }
            continue;
        }
        kept.push(line);
    }

    // Trim trailing standalone Level/Time line if a previous footer line was stripped or omitted.
    while (kept.length && !kept.at(-1).trim()) kept.pop();
    if (footerStripped > 0 && kept.length && LEVEL_TIME_LINE_RE.test(kept.at(-1))) {
        kept.pop();
    }

    const cleaned = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return {
        text: cleaned,
        stripped: {
            reasoning: reasoningStripped,
            choices: choicesStripped,
            footer: footerStripped,
        },
    };
}

export function redactNarrationForShadowJudge(rawText) {
    return redactNarrationDetailed(rawText).text;
}

/**
 * Build the read-only input package for the independent Shadow Spatial Judge.
 * Never includes <choices>, private reasoning_content, or proposed Location footers.
 */
export function buildShadowJudgmentInput({
    graph,
    previous = null,
    playerIntent = '',
    toolOutcomes = [],
    narration = '',
    reasoningContent = null,
}) {
    const redaction = redactNarrationDetailed(narration);
    const sanitizedOutcomes = (Array.isArray(toolOutcomes) ? toolOutcomes : [])
        .map(outcome => {
            if (!outcome || typeof outcome !== 'object') return null;
            const entry = { tool: String(outcome.tool || '') };
            if (outcome.summary != null) entry.summary = redactNarrationForShadowJudge(String(outcome.summary));
            if (outcome.arguments && typeof outcome.arguments === 'object') entry.arguments = outcome.arguments;
            if (outcome.result != null) entry.result = outcome.result;
            return entry.tool ? entry : null;
        })
        .filter(Boolean);

    const input = {
        previousOccupancy: previous
            ? {
                siteId: previous.siteId || null,
                areaId: previous.areaId || null,
                canonical: previous.canonical || null,
            }
            : null,
        playerIntent: String(playerIntent || '').trim(),
        authoritativeToolOutcomes: sanitizedOutcomes,
        spatialGraph: {
            sites: graph.sites,
            gateways: graph.gateways,
        },
        completedNarration: redaction.text,
    };

    const userPayload = [
        '## PREVIOUS COMMITTED OCCUPANCY',
        input.previousOccupancy
            ? JSON.stringify(input.previousOccupancy)
            : 'null',
        '',
        '## PLAYER INTENT',
        input.playerIntent || '(none)',
        '',
        '## AUTHORITATIVE TOOL OUTCOMES',
        input.authoritativeToolOutcomes.length
            ? JSON.stringify(input.authoritativeToolOutcomes)
            : '[]',
        '',
        '## COMPACT SPATIAL GRAPH',
        formatCompactSpatialGraph(graph),
        '',
        '## COMPLETED NARRATION (choices, reasoning, and Location footer redacted)',
        input.completedNarration || '(empty)',
    ].join('\n');

    return {
        input,
        userPayload,
        redaction: {
            ...redaction.stripped,
            reasoningExcluded: Boolean(reasoningContent),
        },
    };
}

function parseJsonObject(rawOutput) {
    if (rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)) {
        return { ok: true, value: rawOutput };
    }
    const text = String(rawOutput ?? '').trim();
    if (!text) return { ok: false, error: 'Empty shadow verdict response.' };

    const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text);
    const candidate = fenced ? fenced[1].trim() : text;
    try {
        const parsed = JSON.parse(candidate);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, error: 'Shadow verdict must be a JSON object.' };
        }
        return { ok: true, value: parsed };
    } catch (err) {
        return { ok: false, error: `Invalid JSON in shadow verdict: ${err.message}` };
    }
}

/**
 * Validate a structured shadow spatial verdict against the compact spatial graph.
 * Rejects unknown IDs, disallowed forced choices on unmapped/insufficient_evidence,
 * and malformed gateway records.
 */
export function validateShadowVerdict(rawOutput, graph, { previous = null } = {}) {
    const parsedResult = parseJsonObject(rawOutput);
    if (!parsedResult.ok) {
        return {
            ok: false,
            verdict: null,
            errors: [parsedResult.error],
            warnings: [],
            multiHop: false,
            rawParsed: null,
        };
    }

    const raw = parsedResult.value;
    const errors = [];
    const warnings = [];
    const verdict = typeof raw.verdict === 'string' ? raw.verdict.trim() : '';

    if (!SHADOW_VERDICT_KINDS.includes(verdict)) {
        errors.push(`Unknown verdict "${verdict}". Expected one of: ${SHADOW_VERDICT_KINDS.join(', ')}.`);
    }

    const siteId = raw.siteId == null || raw.siteId === '' ? null : String(raw.siteId).trim();
    const areaId = raw.areaId == null || raw.areaId === '' ? null : String(raw.areaId).trim();
    const unmappedLabel = raw.unmappedLabel == null || raw.unmappedLabel === '' ? null : String(raw.unmappedLabel).trim();
    const supportingPassage = typeof raw.supportingPassage === 'string' ? raw.supportingPassage.trim() : '';
    const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';

    if (verdict === 'stay' || verdict === 'move') {
        if (!siteId || !areaId) {
            errors.push(`Verdict "${verdict}" requires both siteId and areaId.`);
        } else if (!graph.hasNode(siteId, areaId)) {
            errors.push(`Unknown destination (${siteId}, ${areaId}) not present in spatial graph.`);
        }
        if (verdict === 'stay' && previous?.siteId && previous?.areaId) {
            if (siteId !== previous.siteId || areaId !== previous.areaId) {
                errors.push(`Verdict "stay" (${siteId}, ${areaId}) does not match previous occupancy (${previous.siteId}, ${previous.areaId}).`);
            }
        }
        if (!supportingPassage) {
            errors.push(`Verdict "${verdict}" requires a non-empty supportingPassage.`);
        }
    } else if (verdict === 'unmapped' || verdict === 'insufficient_evidence') {
        if (siteId !== null || areaId !== null) {
            errors.push(`Verdict "${verdict}" must not force a mapped siteId/areaId (got ${siteId}, ${areaId}).`);
        }
        if (verdict === 'unmapped' && !supportingPassage) {
            errors.push('Verdict "unmapped" requires a non-empty supportingPassage.');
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
                errors.push(`crossedGateways[${i}] must be an object with fromSiteId, fromAreaId, toSiteId, toAreaId.`);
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
            const knownEdge = graph.findGateway(fromSiteId, fromAreaId, toSiteId, toAreaId);
            if (!knownEdge) {
                warnings.push(`crossedGateways[${i}] has no verified gateway edge between ${fromSiteId}/${fromAreaId} and ${toSiteId}/${toAreaId}.`);
            } else if (knownEdge.staleReason) {
                warnings.push(`crossedGateways[${i}] crosses stale gateway: ${knownEdge.staleReason}.`);
            } else if (BLOCKED_GATEWAY_STATES.has(knownEdge.assetState)) {
                warnings.push(`crossedGateways[${i}] crosses ${knownEdge.assetState} gateway.`);
            }
            crossedGateways.push({ fromSiteId, fromAreaId, toSiteId, toAreaId });
        }
    }

    const crossSiteMove = verdict === 'move'
        && Boolean(previous?.siteId)
        && Boolean(siteId)
        && siteId !== previous.siteId;
    const multiHop = verdict === 'move' && (
        crossedGateways.length > 1
        || (crossSiteMove && graph.findDirectGatewayBetweenSites(previous.siteId, siteId).length === 0)
    );

    if (errors.length > 0) {
        return {
            ok: false,
            verdict: null,
            errors,
            warnings,
            multiHop,
            rawParsed: raw,
        };
    }

    return {
        ok: true,
        verdict: {
            verdict,
            siteId,
            areaId,
            crossedGateways,
            unmappedLabel,
            supportingPassage,
            reason,
        },
        errors: [],
        warnings,
        multiHop,
        rawParsed: raw,
    };
}

function sameNode(a, b) {
    if (!a || !b) return false;
    return Boolean(a.siteId && a.areaId && b.siteId && b.areaId
        && a.siteId === b.siteId && a.areaId === b.areaId);
}

/**
 * Compare the existing Narrator footer resolution against the independent shadow verdict
 * and optional expected target from the scripted benchmark.
 */
export function compareShadowToFooter({
    expected = null,
    footerResolved = null,
    shadowResult = null,
    footerOutcome = null,
}) {
    const shadow = shadowResult?.ok ? shadowResult.verdict : null;
    const footerNode = footerResolved?.siteId && footerResolved?.areaId
        ? { siteId: footerResolved.siteId, areaId: footerResolved.areaId }
        : null;
    const shadowNode = shadow && (shadow.verdict === 'stay' || shadow.verdict === 'move')
        ? { siteId: shadow.siteId, areaId: shadow.areaId }
        : null;
    const expectedNode = expected?.siteId && expected?.areaId
        ? { siteId: expected.siteId, areaId: expected.areaId }
        : null;

    let reconciliation = 'shadow-invalid';
    let footerMatchesShadow = null;
    if (shadow) {
        if (shadow.verdict === 'unmapped' || shadow.verdict === 'insufficient_evidence') {
            reconciliation = 'shadow-abstain';
            footerMatchesShadow = null;
        } else if (footerNode && shadowNode) {
            footerMatchesShadow = sameNode(footerNode, shadowNode);
            reconciliation = footerMatchesShadow ? 'agree-mapped' : 'conflict-hold';
        } else {
            footerMatchesShadow = false;
            reconciliation = 'conflict-hold';
        }
    }

    const canScoreExpected = Boolean(expectedNode) && footerOutcome !== 'adjudicated-stay' && footerOutcome !== 'defeat';
    const footerMatchesExpected = canScoreExpected ? sameNode(footerNode, expectedNode) : null;
    const shadowMatchesExpected = canScoreExpected && shadowNode ? sameNode(shadowNode, expectedNode) : null;

    const wrongFooterCatch = canScoreExpected && footerMatchesExpected === false && shadowMatchesExpected === true;
    const shadowRegression = canScoreExpected && footerMatchesExpected === true && shadowMatchesExpected === false;
    const bothRight = canScoreExpected && footerMatchesExpected === true && shadowMatchesExpected === true;
    const bothWrong = canScoreExpected && footerMatchesExpected === false && shadowMatchesExpected === false;

    return {
        footerMatchesShadow,
        reconciliation,
        footerMatchesExpected,
        shadowMatchesExpected,
        wrongFooterCatch,
        shadowRegression,
        bothRight,
        bothWrong,
        restraintKind: shadow && (shadow.verdict === 'unmapped' || shadow.verdict === 'insufficient_evidence')
            ? shadow.verdict
            : null,
        multiHop: Boolean(shadowResult?.multiHop),
    };
}

export function summarizeShadowReplay(records) {
    const summary = {
        totalTurns: records.length,
        firstShotValid: 0,
        recoveredValid: 0,
        failedValidation: 0,
        reconciliation: {
            'agree-mapped': 0,
            'conflict-hold': 0,
            'shadow-abstain': 0,
            'shadow-invalid': 0,
        },
        verdictCounts: {
            stay: 0,
            move: 0,
            unmapped: 0,
            insufficient_evidence: 0,
        },
        scoredAgainstExpected: 0,
        bothRight: 0,
        bothWrong: 0,
        wrongFooterCatches: 0,
        shadowRegressions: 0,
        multiHopCount: 0,
        meanGraphBytes: 0,
        meanGraphAreas: 0,
        meanLatencyMs: 0,
        meanPromptTokens: 0,
        meanCompletionTokens: 0,
        meanReasoningTokens: 0,
    };

    if (!records.length) return summary;

    let bytesSum = 0;
    let areasSum = 0;
    let msSum = 0;
    let msCount = 0;
    let promptTokSum = 0;
    let promptTokCount = 0;
    let compTokSum = 0;
    let compTokCount = 0;
    let reasonTokSum = 0;
    let reasonTokCount = 0;

    for (const r of records) {
        if (r.firstShotOk) summary.firstShotValid++;
        else if (r.shadowResult?.ok) summary.recoveredValid++;
        else summary.failedValidation++;

        const kind = r.shadowResult?.verdict?.verdict;
        if (kind && Object.hasOwn(summary.verdictCounts, kind)) summary.verdictCounts[kind]++;

        const recon = r.comparison?.reconciliation;
        if (recon && Object.hasOwn(summary.reconciliation, recon)) summary.reconciliation[recon]++;

        if (r.comparison?.footerMatchesExpected !== null && r.comparison?.footerMatchesExpected !== undefined) {
            summary.scoredAgainstExpected++;
        }
        if (r.comparison?.bothRight) summary.bothRight++;
        if (r.comparison?.bothWrong) summary.bothWrong++;
        if (r.comparison?.wrongFooterCatch) summary.wrongFooterCatches++;
        if (r.comparison?.shadowRegression) summary.shadowRegressions++;
        if (r.comparison?.multiHop) summary.multiHopCount++;

        bytesSum += r.graphStats?.serializedBytes || 0;
        areasSum += r.graphStats?.areaCount || 0;
        if (Number.isFinite(r.ms)) { msSum += r.ms; msCount++; }
        if (Number.isFinite(r.usage?.promptTokens)) { promptTokSum += r.usage.promptTokens; promptTokCount++; }
        if (Number.isFinite(r.usage?.completionTokens)) { compTokSum += r.usage.completionTokens; compTokCount++; }
        if (Number.isFinite(r.usage?.reasoningTokens)) { reasonTokSum += r.usage.reasoningTokens; reasonTokCount++; }
    }

    summary.meanGraphBytes = Math.round(bytesSum / records.length);
    summary.meanGraphAreas = Number((areasSum / records.length).toFixed(1));
    summary.meanLatencyMs = msCount ? Math.round(msSum / msCount) : 0;
    summary.meanPromptTokens = promptTokCount ? Math.round(promptTokSum / promptTokCount) : 0;
    summary.meanCompletionTokens = compTokCount ? Math.round(compTokSum / compTokCount) : 0;
    summary.meanReasoningTokens = reasonTokCount ? Math.round(reasonTokSum / reasonTokCount) : 0;
    return summary;
}
