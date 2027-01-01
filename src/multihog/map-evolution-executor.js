import { createHash } from 'node:crypto';
import { selectEvolutionCurveball } from '../../public/scripts/extensions/multihog/map-evolution-curveballs.js';
import { withWorldInstructions } from './world-instructions.js';
import { generationSettings } from './generation-settings.js';
import { MULTIHOG_COMPONENTS, campaignComponentForKey } from '../../public/scripts/multihog/schema-registry.js';
import { getJobGenerationRun } from './derived-rebuild.js';
import { isLocationMappingEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import {
    normalizeDungeonLabel,
    normalizeMapSiteKind,
    pickActiveSiteForLocation,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';
import { parseMapArchitectResponse } from '../../public/scripts/extensions/multihog/map-architect-parser.js';
import { EVOLUTION_FORUM_PROMPT, EVOLUTION_FORUM_PROMPT_OPEN, EVOLUTION_FORUM_KNOWLEDGE_BOUNDARY } from '../../public/scripts/multihog/evolution-forum-prompt.js';
import { forumContribution, forumInbox, forumState, readPinnedForum } from './evolution-forum.js';
import { runDiscussionRound, readDiscussionForEvolution } from './forum-rounds.js';
import {
    appendEvolutionBacklogEntry,
    appendEvolutionThreads,
    describeEvolutionBacklog,
    describeEvolutionThreads,
    describeEvolutionTimeWindow,
    evolutionIntervalHoursForSettings,
    formatMapEvolutionRecentStory,
    isEvolutionNoop,
    pickSitesForEvolutionTick,
    resolvePlayerBubble,
    stampEvolutionLastFired,
    summarizeEvolutionDigest,
    threadsFromMapTransaction,
} from '../../public/scripts/extensions/multihog/map-evolution-lib.js';
import { DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT } from '../../public/scripts/extensions/multihog/map-evolution-prompt.js';
import { selectMapEvolutionSystemPrompt } from '../../public/scripts/extensions/multihog/map-evolution-direct-prompt.js';
import { extractCurrentTimeStr, parseInWorldTime } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { prepareDungeonMapTransaction } from './dungeon-map-context.js';
import { MultihogStateError } from './errors.js';
import { assertIndependentInputRevisions } from './world-input-revisions.js';
import { redactSecrets, resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { initialUserPrompt, correctionPrompt, EVOLUTION_AUTHORITY_CONTRACT } from '../../public/scripts/extensions/multihog/map-evolution-prompt-builder.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { scopedEvolutionReports, pendingEvolutionReports, stampEvolutionReports, compressEvolutionThreads } from './evolution-memory.js';
import { locationRows } from '../lorebooks/spatial-world.js';
import { formatCampaignTime } from './campaign-time.js';
import { collectSimulationTransit } from './simulation-activity.js';
import { secureRollDie } from '../../public/scripts/multihog/dice-engine.js';
import {
    MAX_CLASH_TOOL_ROUNDS,
    RESOLVE_CLASH_TOOL,
    RESOLVE_CLASH_TOOL_NAME,
    executeResolveClashBatch,
    formatClashReceiptsForCorrection,
    reconcileClashCasualties,
} from '../../public/scripts/extensions/multihog/map-clash-lib.js';
import {
    MAX_ENROUTE_CHECKS,
    buildRoadsideDocumentForEncounter,
    findEnRouteCrossings,
    parseEnRouteResponse,
    validateAndApplyEnRouteEncounter,
} from '../../public/scripts/extensions/multihog/map-enroute-lib.js';
import {
    DEFAULT_MAP_ENROUTE_SYSTEM_PROMPT,
    buildEnRouteCorrectionPrompt,
    buildEnRouteUserPrompt,
} from '../../public/scripts/extensions/multihog/map-enroute-prompt.js';
import {
    appendJourneys,
    applyJourneyArrivalToDocument,
    buildHostedGatewaysForSites,
    buildJourneyFromDeparture,
    dueJourneysAt,
    formatOutgoingRoutesForEvolution,
    normalizeJourneysList,
    countedJourneyStock,
} from '../../public/scripts/extensions/multihog/map-transit-lib.js';

export const MAP_EVOLUTION_JOB_KIND = 'map-evolution';
export const MAP_EVOLUTION_LEASE_MS = 3 * 60 * 1000;

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function runtimeSettings(repository, run) {
    return generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
        MULTIHOG_COMPONENTS.SCHEDULER,
        MULTIHOG_COMPONENTS.MAP,
    ]);
}

function complete(repository, job, output, componentWrites = [], loreWrite = null, loreRepository = null, simulationTransit = null,
                  loreChecks = null, forumPasses = null) {
    return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, output, componentWrites, loreWrite, loreRepository, simulationTransit, loreChecks,
        ...(forumPasses?.length ? { forumPasses } : {}) });
}

function summarizeClashReconciliation(clashReceipts, clashAdjustments) {
    const summaries = (Array.isArray(clashReceipts) ? clashReceipts : [])
        .map(receipt => String(receipt?.summary || '').trim())
        .filter(Boolean);
    if (summaries.length) return summaries.join('; ');
    return (Array.isArray(clashAdjustments) ? clashAdjustments : [])
        .map(adj => (adj.action === 'marked_dead' || adj.action === 'blocked_ghost_departure'
            ? `${adj.assetId} DEAD (clash casualties)`
            : `${adj.assetId} ${adj.action} (${adj.fromCount ?? '?'}→${adj.toCount ?? '?'})`))
        .join('; ');
}

function threadsFromClashAdjustments(clashReceipts, clashAdjustments, existingThreads, { at, jobId }) {
    const covered = new Set((Array.isArray(existingThreads) ? existingThreads : [])
        .map(thread => thread?.subjectId)
        .filter(Boolean));
    const receipts = Array.isArray(clashReceipts) ? clashReceipts : [];
    const threads = [];
    for (const [index, adj] of (Array.isArray(clashAdjustments) ? clashAdjustments : []).entries()) {
        if (!adj?.assetId || covered.has(adj.assetId)) continue;
        const receipt = receipts.find(item =>
            item?.attacker?.asset_ids?.includes(adj.assetId)
            || item?.defender?.asset_ids?.includes(adj.assetId));
        const onAttacker = Boolean(receipt?.attacker?.asset_ids?.includes(adj.assetId));
        const opposingActor = (onAttacker ? receipt?.defender?.asset_ids?.[0] : receipt?.attacker?.asset_ids?.[0]) || 'combat';
        const killed = adj.action === 'marked_dead' || adj.action === 'blocked_ghost_departure';
        const cause = String(receipt?.summary || (killed ? 'Wiped out in combat.' : 'Clash casualties reconciled.')).trim();
        threads.push({
            id: `${receipt?.clash_id || `clash:${jobId}`}:${adj.assetId}:${index}`,
            at,
            status: killed ? 'resolved' : 'open',
            op: 'SET_ASSET',
            subjectId: adj.assetId,
            actor: opposingActor,
            cause,
            summary: killed
                ? `${adj.assetId} DEAD by ${opposingActor}: ${cause}`
                : `SET_ASSET ${adj.assetId} by ${opposingActor}: ${cause}`,
        });
        covered.add(adj.assetId);
    }
    return threads;
}

function skipFrozenOperations(transaction, errors) {
    if (!transaction || !Array.isArray(transaction.operations) || !Array.isArray(errors)) return null;
    const frozen = new Map();
    for (const error of errors) {
        if (error?.code !== 'PLAYER_BUBBLE_FROZEN') continue;
        const match = String(error.path || '').match(/^map\.operations\[(\d+)\]$/);
        if (match) frozen.set(Number(match[1]), error);
    }
    if (!frozen.size) return null;
    const skipped = [...frozen.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([index, error]) => ({
            op: transaction.operations[index]?.op || null,
            frozenAreaId: error.frozenAreaId || null,
            field: error.field || null,
        }));
    return {
        skipped,
        transaction: {
            ...transaction,
            operations: transaction.operations.filter((_op, index) => !frozen.has(index)),
        },
    };
}

function memoTime(settings) {
    const block = String(settings.currentMemo || '').match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i)?.[1] || '';
    return extractCurrentTimeStr(block);
}

function mappedSites(lore, scopeId) {
    const sites = [];
    const roots = new Set();
    for (const site of lore.listMaps({ scopeId })) {
        const siteRoot = site.document.site || site.label;
        const root = normalizeDungeonLabel(siteRoot);
        if (roots.has(root)) throw new MultihogStateError('More than one scoped map has this canonical site name.',
            'MAP_SITE_AMBIGUOUS', 409);
        roots.add(root);
        sites.push({
            uid: String(site.uid),
            entryId: site.entryId,
            siteRoot,
            hostEntryId: site.hostEntryId,
            hostAreaId: site.hostAreaId || null,
            parentId: site.parentId,
            kind: normalizeMapSiteKind(site.document.kind),
            document: site.document,
            bookName: site.book,
            bookRevision: site.bookRevision,
        });
    }
    return sites;
}

function lastMinutes(lastFiredBySite, siteId) {
    const label = asObject(lastFiredBySite)[siteId];
    const parsed = parseInWorldTime(label);
    return Number.isFinite(parsed) ? parsed : null;
}

function mapStateWrites(documents, operations) {
    if (!operations.length) return [];
    const groups = new Map();
    for (const operation of operations) {
        const owner = campaignComponentForKey(operation.path.split('.')[0]);
        if (![MULTIHOG_COMPONENTS.MAP, MULTIHOG_COMPONENTS.SCHEDULER].includes(owner)) {
            throw new Error(`World Evolution does not own ${operation.path}.`);
        }
        if (!groups.has(owner)) groups.set(owner, []);
        groups.get(owner).push(operation);
    }
    return [...groups].map(([component, operations]) => ({ component, expectedRevision: documents[component].revision, operations }));
}

function contextFor(site, currentLocation) {
    return {
        bookName: site.bookName,
        bookRevision: site.bookRevision,
        uid: String(site.uid),
        entryId: site.entryId,
        siteRoot: site.siteRoot,
        currentLocation,
        document: site.document,
        books: { [site.bookName]: site.book },
    };
}

async function collectText(provider, request) {
    let output = '';
    for await (const event of provider.dispatch(request)) {
        if (event.type === 'delta' && event.text) output += event.text;
    }
    return output;
}

async function collectTurn(provider, request) {
    let text = '';
    const toolCalls = [];
    for await (const event of provider.dispatch(request)) {
        if (event.type === 'delta' && event.text) text += event.text;
        if (event.type === 'tool_call' && event.name) toolCalls.push(event);
    }
    return { text, toolCalls };
}

function appendToolExchange(messages, assistantText, toolCalls, toolResults) {
    return [
        ...messages,
        {
            role: 'assistant',
            content: assistantText || '',
            tool_calls: toolCalls.map(call => ({
                id: call.id || call.name,
                type: 'function',
                function: {
                    name: call.name,
                    arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {}),
                },
            })),
        },
        ...toolResults.map(({ call, content }) => ({
            role: 'tool',
            tool_call_id: call.id || call.name,
            content,
        })),
    ];
}

function promptFor(site, settings, messages, currentLocation, currentTime, lastLabel, manual, reports, digest, trigger, { outgoingRoutes = '', inboundJourneys = [], documentOverride = null, authorOnly = false, partyIsHere = false } = {}) {
    const activeDoc = documentOverride || site.document;
    const activeSite = documentOverride ? { ...site, document: documentOverride } : site;
    const bubble = partyIsHere ? resolvePlayerBubble(activeDoc, currentLocation, {
        combatActive: isCombatMemoActive(settings.currentMemo),
    }) : { frozenAreaIds: [], combatActive: false, area: null };
    const timeWindow = describeEvolutionTimeWindow(lastLabel, currentTime);
    return { bubble, options: {
        site: activeSite, trigger: manual ? 'manual' : trigger, worldReports: reports, digest,
        bubble, currentLocation, partyIsHere, authorOnly,
        onSitePreset: settings.mapEvolutionOnSitePreset === 'standard' ? 'standard' : 'dynamic',
        timeWindow, backlog: authorOnly ? { entries: [], representedElapsed: 'Unknown', quietMinutes: 0, quietElapsed: 'Unknown', truncated: false }
            : describeEvolutionBacklog(settings.mapEvolutionBacklogBySite, site.entryId, timeWindow.elapsedMinutes),
        threads: authorOnly ? { entries: [], open: [], truncated: false } : describeEvolutionThreads(settings.mapEvolutionThreadsBySite, site.entryId),
        directInstruction: manual?.instruction || '',
        recentStory: authorOnly ? '' : formatMapEvolutionRecentStory(messages, settings, manual?.lookback),
        outgoingRoutes,
        inboundJourneys,
    } };
}

/** Advance every due mapped site selected for this turn and persist its per-site clock. */
export async function executeMapEvolutionJob({ repository, chats, lore, job, provider, directories, readSecret, testHooks = {} }) {
    const rollEnRouteDie = typeof testHooks?.rollEnRouteDie === 'function' ? testHooks.rollEnRouteDie : secureRollDie;
    const rollClashDie = typeof testHooks?.rollClashDie === 'function' ? testHooks.rollClashDie : secureRollDie;
    const run = getJobGenerationRun(repository, job);
    assertIndependentInputRevisions(repository, run, job);
    const sealed = run.jobs.find(row => row.id === job.id)?.payload?.evolutionResults || {};
    const seal = (key, result) => repository.sealEvolutionResult({ jobId: job.id, leaseToken: job.leaseToken, key, result });
    const plan = run.mode === 'manual' && run.promptSnapshot?.agentKind === MAP_EVOLUTION_JOB_KIND
        ? run.promptSnapshot.manualEvolution : null;
    // An event is context for ordinary elapsed time, not a direct command. Keep
    // transit, report consumption, curveballs, and clash adjudication active.
    const manual = plan?.simulation ? { ...plan, instruction: '' } : plan;
    const scheduled = Boolean(plan?.scheduled);
    const requestedSiteIds = scheduled ? plan?.scheduledSiteIds : plan?.siteIds;
    const settings = runtimeSettings(repository, run);
    const documents = Object.fromEntries([MULTIHOG_COMPONENTS.MAP, MULTIHOG_COMPONENTS.SCHEDULER, MULTIHOG_COMPONENTS.TRACKER]
        .map(component => [component, repository.getComponent('campaign', run.worldId || run.chatId, component)]));
    if (manual?.timeAdvance) {
        if (documents.tracker.revision !== manual.timeAdvance.expectedRevision) {
            throw new MultihogStateError('Campaign time changed after simulation was queued.', 'REVISION_CONFLICT', 409);
        }
        // Planned time is private input until the complete map pass commits. Retrying
        // a failed provider call cannot advance the clock a second time.
        settings.currentMemo = manual.timeAdvance.memo;
    }
    const stateOperations = [];
    const setStateOp = (path, value) => {
        const index = stateOperations.findIndex(op => op.path === path);
        if (index >= 0) stateOperations[index] = { type: 'set', path, value };
        else stateOperations.push({ type: 'set', path, value });
    };
    const expectedBookRevisions = {};
    if ((!manual || scheduled) && (settings.mapEvolutionEnabled === false || settings.routerEnabled === false)) {
        return complete(repository, job, { changed: false, skipped: 'disabled' });
    }
    if (manual?.simulation?.worldReport && !manual.siteIds.length) {
        return complete(repository, job, { changed: false, sites: [], timeLabel: manual.timeAdvance.timeLabel },
            [{ component: MULTIHOG_COMPONENTS.TRACKER, expectedRevision: manual.timeAdvance.expectedRevision,
                operations: [{ type: 'set', path: 'currentMemo', value: manual.timeAdvance.memo }] }]);
    }
    if (!isLocationMappingEnabled(settings)) {
        if (manual?.simulation) throw new MultihogStateError('Enable location mapping to simulate mapped sites.', 'LOCATION_MAPPING_OFF', 409);
        return complete(repository, job, { changed: false, skipped: 'location_mapping_off' });
    }
    if (!lore) throw new MultihogStateError('Lorebook repository is unavailable.', 'LOREBOOK_REPOSITORY_UNAVAILABLE', 503);
    const worldMode = Boolean(run.worldId);
    const pinnedForum = worldMode && !manual?.instruction ? readPinnedForum(repository.database, run.worldId, job.id) : null;
    const forumBoundary = worldMode && pinnedForum
        ? (forumState(repository.database, run.worldId)?.knowledge_boundary ?? 1) !== 0
        : true;
    const forumPasses = [];
    const scopeId = String(settings.lorebookScopeId || run.worldId || run.chatId);
    if (manual && manual.scopeId !== scopeId) throw new MultihogStateError('The queued map scope is unavailable.', 'MAP_SCOPE_CONFLICT', 409);
    const sites = mappedSites(lore, scopeId);
    if (manual && manual.siteIds.some(id => !sites.some(site => site.entryId === id))) {
        throw new MultihogStateError('A queued map was deleted or moved outside this campaign.', 'MAP_SCOPE_CONFLICT', 409);
    }
    if (!sites.length) {
        const writes = manual?.timeAdvance ? [{
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: manual.timeAdvance.expectedRevision,
            operations: [{ type: 'set', path: 'currentMemo', value: manual.timeAdvance.memo }],
        }] : [];
        return complete(repository, job, { changed: writes.length > 0, skipped: 'no_maps',
            ...(manual?.timeAdvance ? { timeLabel: manual.timeAdvance.timeLabel } : {}) }, writes);
    }
    const sitesById = new Map(sites.map(site => [site.entryId, site]));
    const mappedSiteIds = new Set(sites.map(site => site.entryId));
    const scopeState = lore.getScopeState(scopeId);
    const loreChecks = {
        expectedScopeRevision: scopeState.revision,
        expectedBookRevisions: Object.fromEntries(sites.map(site => [site.bookName, site.bookRevision])),
    };
    const world = scopeState?.value?.spatial || null;
    const worldRoutes = Array.isArray(world?.routes) ? world.routes : [];
    const worldSites = world?.sites || {};
    const hasGateways = sites.some(site => site.hostEntryId && mappedSiteIds.has(site.hostEntryId));
    const locRows = (worldRoutes.length || hasGateways) ? locationRows(repository.database, scopeId) : [];
    const messages = worldMode ? [] : (chats?.getChat(run.chatId).messages || []);
    const committedLoc = worldMode ? null : resolveCommittedLocation(repository.database, { chatId: run.chatId, scopeId });
    const currentLocation = worldMode ? '' : (committedLoc?.locationText || '');
    const currentTime = memoTime(settings);
    const currentMinutes = parseInWorldTime(currentTime);
    if (!currentTime || !Number.isFinite(currentMinutes)) {
        if (manual) throw new MultihogStateError('Set a valid campaign time before running World Evolution.', 'MAP_TIME_REQUIRED', 409);
        return complete(repository, job, { changed: false, skipped: 'time-unavailable' });
    }
    const occupiedSite = worldMode ? null
        : committedLoc?.kind === 'mapped'
            ? (sitesById.get(committedLoc.siteId) || null)
            : (committedLoc?.kind === 'unmapped' && currentLocation ? pickActiveSiteForLocation(sites, currentLocation) : null);
    const currentRoot = occupiedSite?.siteRoot || '';
    const currentSiteId = occupiedSite?.entryId || '';
    let fired = asObject(settings.mapEvolutionLastFiredBySite);
    const nextDue = { ...asObject(settings.mapEvolutionNextDueBySite) };
    let journeys = normalizeJourneysList(settings.mapEvolutionJourneys);
    const startLabel = manual?.timeAdvance ? memoTime(documents.tracker.value) : '';
    const transit = manual?.timeAdvance ? collectSimulationTransit({
        start: parseInWorldTime(startLabel), end: currentMinutes, startLabel, endLabel: currentTime, world, journeys,
        labels: new Map([...locRows.map(row => [row.id, row.label]), ...sites.map(row => [row.entryId, row.siteRoot])]),
    }) : null;
    const travel = worldMode ? null : documents.tracker.value.partyTravel;
    const heldId = travel?.scopeId === scopeId && travel.contact && Boolean(committedLoc?.isOpenCountry)
        ? travel.contact.journeyId : null;
    let journeysChanged = false;
    // Keep progress fixed while the party parleys. Rebase once per elapsed
    // interval so resuming later does not teleport the carrier to its destination.
    const held = heldId && journeys.find(j => j.id === heldId && j.status === 'in_transit');
    if (held) {
        transit?.hold(held, travel.contact.at);
        const at = Math.max(travel.contact.at, held.departedAtMinutes);
        const remaining = held.arrivesAtMinutes - at;
        if (currentMinutes > at && remaining > 0) {
            const span = held.arrivesAtMinutes - held.departedAtMinutes;
            held.startProgress = 1 - (1 - held.startProgress) * remaining / span;
            held.departedAtMinutes = currentMinutes;
            held.departedAtLabel = currentTime;
            held.travelMinutes = remaining;
            held.arrivesAtMinutes = currentMinutes + remaining;
            held.arrivesAtLabel = formatCampaignTime(repository.database, run.worldId || run.chatId, held.arrivesAtMinutes);
            journeysChanged = true;
        }
    }
    const encounterResults = [];
    const pendingDocsBySite = new Map();
    const pendingOpsBySite = new Map();
    const arrivedSiteIds = new Set();
    const landedArrivals = [];
    const newGatewayJourneyIds = new Set();
    const coreCache = new Map();
    const readEntryCore = id => {
        if (!coreCache.has(id)) {
            const entry = lore.readEntries([id])[0];
            coreCache.set(id, String(entry?.renderedCore || ''));
        }
        return coreCache.get(id);
    };
    const recordSiteDoc = (site, document, opEntries = []) => {
        pendingDocsBySite.set(site.entryId, document);
        expectedBookRevisions[site.bookName] = site.bookRevision;
        if (!pendingOpsBySite.has(site.entryId)) {
            const fresh = lore.getMap(site.entryId);
            pendingOpsBySite.set(site.entryId, Array.isArray(fresh?.operationIds) ? [...fresh.operationIds] : []);
        }
        const list = pendingOpsBySite.get(site.entryId);
        for (const opEntry of opEntries) {
            const opId = typeof opEntry === 'string' ? opEntry : opEntry?.id;
            if (opId && !list.some(item => (typeof item === 'string' ? item : item?.id) === opId)) {
                list.push(opEntry);
            }
        }
        if (list.length > 100) pendingOpsBySite.set(site.entryId, list.slice(-100));
    };
    const landArrivalBatch = (site, batch) => {
        let doc = pendingDocsBySite.get(site.entryId) || site.document;
        let maxArrivalMinutes = -Infinity;
        let maxArrivalLabel = '';
        for (const journey of batch) {
            const arrival = applyJourneyArrivalToDocument(doc, journey, { currentTime: journey.arrivesAtLabel || currentTime });
            if (!arrival.ok) {
                throw new MultihogStateError(arrival.error || 'Could not land arriving journey.', 'MAP_ARRIVAL_FAILED', 500);
            }
            const nextJourney = {
                ...journey,
                status: 'arrived',
                arrivalOperationId: arrival.arrivalOperationId,
                stockManifest: countedJourneyStock(journey.payload?.cargo),
                payload: null,
            };
            journeys = journeys.map(item => item.id === journey.id ? nextJourney : item);
            journeysChanged = true;
            if (journey.arrivesAtMinutes > maxArrivalMinutes) {
                maxArrivalMinutes = journey.arrivesAtMinutes;
                maxArrivalLabel = journey.arrivesAtLabel || formatCampaignTime(repository.database, run.worldId || run.chatId, journey.arrivesAtMinutes);
            }
            if (!arrival.alreadyApplied) {
                transit?.arrive(journey, arrival);
                doc = arrival.document;
                recordSiteDoc(site, doc, [{ id: arrival.arrivalOperationId, signature: arrival.arrivalOperationId }]);
                if (!worldMode) {
                    if (arrival.thread) {
                        settings.mapEvolutionThreadsBySite = appendEvolutionThreads(
                            settings.mapEvolutionThreadsBySite, site.entryId, [arrival.thread],
                        );
                    }
                    const summary = arrival.thread?.summary || `ARRIVE_ASSET ${arrival.localCarrierId} at ${arrival.resolvedAreaId}`;
                    settings.mapEvolutionBacklogBySite = appendEvolutionBacklogEntry(
                        settings.mapEvolutionBacklogBySite, site.entryId, {
                            kind: 'commit',
                            at: maxArrivalLabel || currentTime,
                            elapsedMinutes: -1,
                            operationId: arrival.arrivalOperationId,
                            summary,
                        },
                    );
                }
                landedArrivals.push({
                    journeyId: journey.id,
                    fromSiteId: journey.fromSiteId,
                    toSiteId: site.entryId,
                    entryAreaId: arrival.resolvedAreaId,
                    localCarrierId: arrival.localCarrierId,
                    localCargoIds: arrival.localCargoIds,
                    arrivesAtMinutes: journey.arrivesAtMinutes,
                    arrivesAtLabel: maxArrivalLabel,
                });
            }
        }
        const priorMinutes = lastMinutes(fired, site.entryId);
        if (Number.isFinite(maxArrivalMinutes) && (priorMinutes == null || priorMinutes < maxArrivalMinutes)) {
            fired = stampEvolutionLastFired(fired, [site.entryId], maxArrivalLabel || currentTime);
        }
        arrivedSiteIds.add(site.entryId);
    };
    const intervalHoursFor = evolutionIntervalHoursForSettings(settings, currentSiteId);
    if (worldMode && !scheduled) settings.mapEvolutionTickScope = 'all';
    const selection = manual && !scheduled ? { baseline: [], due: sites.filter(site => manual.siteIds.includes(site.entryId)) } : pickSitesForEvolutionTick(sites, {
        scope: settings.mapEvolutionTickScope,
        count: settings.mapEvolutionTickCount,
        randomize: settings.mapEvolutionTickRandomize !== false,
        selectedSiteIds: scheduled && Array.isArray(requestedSiteIds) ? requestedSiteIds : settings.mapEvolutionSelectedSiteIds,
        currentRoot,
        currentMinutes,
        intervalHoursFor,
        lastFiredMinutesFor: root => lastMinutes(fired, root),
        nextDueMinutesFor: id => nextDue[id],
        allowDayZero: true,
    });
    // The same required job owns departure and interval work. Failure cannot consume
    // the departure marker, and names/renames are never the remembered identity.
    const departure = !manual && !worldMode && settings.mapEvolutionLastSiteId && settings.mapEvolutionLastSiteId !== currentSiteId
        ? sites.find(site => site.entryId === settings.mapEvolutionLastSiteId) : null;
    const exitSite = departure && lastMinutes(fired, departure.entryId) !== currentMinutes ? departure : null;
    if (!manual) {
        if (exitSite && !selection.due.some(site => site.entryId === exitSite.entryId)) selection.due.unshift(exitSite);
        selection.baseline = selection.baseline.filter(site => !selection.due.some(due => due.entryId === site.entryId));
        if (!worldMode && settings.mapEvolutionLastSiteId !== currentSiteId) {
            setStateOp('mapEvolutionLastSiteId', currentSiteId);
        }
    }
    if (selection.baseline.length) {
        fired = stampEvolutionLastFired(fired, selection.baseline.map(site => site.entryId), currentTime);
        setStateOp('mapEvolutionLastFiredBySite', fired);
    }
    let cachedProviderContext = null;
    const ensureProviderContext = () => {
        if (!cachedProviderContext) {
            const generationProfile = generationProfileFor(run, MAP_EVOLUTION_JOB_KIND);
            resolveProviderEndpoint(generationProfile);
            const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
            const profile = { ...generationProfile, config: { ...asObject(generationProfile.config), stream: true } };
            cachedProviderContext = { profile, secrets };
        }
        return cachedProviderContext;
    };
    const runResolveClashLoop = async ({
        request,
        systemContent,
        userPrompt,
        tools,
        clashDocument,
        passKey,
        atMinutes,
        frozenAreaIds = [],
        clashReceipts,
        clashCache,
    }) => {
        if (!clashReceipts.length && sealed[passKey]) {
            clashReceipts.push(...sealed[passKey]);
            userPrompt += formatClashReceiptsForCorrection(clashReceipts);
        }
        let loopMessages = [
            { role: 'system', content: systemContent },
            { role: 'user', content: userPrompt },
        ];
        let raw = '';
        const maxRounds = tools ? MAX_CLASH_TOOL_ROUNDS : 0;
        for (let round = 0; round <= maxRounds; round++) {
            // One valid ResolveClash batch round per pass; only allow a second round if the first had a tool error.
            const offerTools = Boolean(tools && !clashReceipts.length && round < MAX_CLASH_TOOL_ROUNDS);
            const turn = await collectTurn(provider, {
                ...request,
                messages: loopMessages,
                ...(offerTools ? { tools } : {}),
            });
            if (!turn.toolCalls.length || !offerTools) {
                raw = turn.text;
                break;
            }
            const toolResults = [];
            for (const call of turn.toolCalls) {
                if (call.name !== RESOLVE_CLASH_TOOL_NAME) {
                    toolResults.push({
                        call,
                        content: JSON.stringify({ error: `Unsupported tool "${call.name}". Use "${RESOLVE_CLASH_TOOL_NAME}" or emit final JSON.` }),
                    });
                    continue;
                }
                if (clashReceipts.length) {
                    toolResults.push({ call, content: JSON.stringify({ error: 'Use only the first resolved batch for this pass.' }) });
                    continue;
                }
                let parsedArgs;
                try {
                    parsedArgs = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : call.arguments;
                } catch {
                    toolResults.push({
                        call,
                        content: JSON.stringify({ error: 'Invalid JSON arguments for ResolveClash.' }),
                    });
                    continue;
                }
                const resolved = executeResolveClashBatch(parsedArgs, clashDocument, {
                    frozenAreaIds,
                    rollDie: rollClashDie,
                    day: Math.floor(atMinutes / 1440) + 1,
                    clashPrefix: clashDocument.assets.some(a => a.is_champion)
                        ? `clash-${createHash('sha256').update(job.id + passKey).digest('hex').slice(0, 16)}` : 'clash',
                    cache: clashCache,
                    nextClashIndex: clashReceipts.length + 1,
                });
                if (!resolved.ok) {
                    toolResults.push({ call, content: JSON.stringify({ error: resolved.error }) });
                    continue;
                }
                clashReceipts.push(...seal(passKey, resolved.newReceipts));
                toolResults.push({ call, content: JSON.stringify({ clashes: resolved.results }) });
            }
            loopMessages = appendToolExchange(loopMessages, turn.text, turn.toolCalls, toolResults);
            repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: MAP_EVOLUTION_LEASE_MS });
        }
        return raw;
    };
    const markCheckedPair = (idA, idB) => {
        const appendChecked = (existing, otherId) => {
            const list = Array.isArray(existing) ? existing : [];
            if (list.includes(otherId)) return list;
            return [...list, otherId].slice(-50);
        };
        journeys = journeys.map(item => {
            if (item.id === idA) return { ...item, checkedJourneyIds: appendChecked(item.checkedJourneyIds, idB) };
            if (item.id === idB) return { ...item, checkedJourneyIds: appendChecked(item.checkedJourneyIds, idA) };
            return item;
        });
        journeysChanged = true;
    };
    // Phase 0.5: Resolve mid-transit overland crossings chronologically before landing due arrivals.
    if (!manual?.instruction && worldRoutes.length) {
        const allowedSiteIds = requestedSiteIds?.length ? new Set(requestedSiteIds) : null;
        const siteLabels = {};
        for (const row of locRows) {
            if (row?.id && row?.label) siteLabels[row.id] = row.label;
        }
        for (const [id, site] of sitesById.entries()) {
            siteLabels[id] = site.siteRoot;
        }
        for (let checkCount = 0; checkCount < MAX_ENROUTE_CHECKS; checkCount++) {
            const crossings = findEnRouteCrossings(journeys.filter(j => j.id !== heldId), worldRoutes, currentMinutes, { allowedSiteIds });
            if (!crossings.length) break;
            const crossing = crossings[0];
            markCheckedPair(crossing.journeyA.id, crossing.journeyB.id);
            const passKey = `road:${crossing.pairKey}`;
            const rollKey = `encounter:${crossing.pairKey}`;
            const roll = sealed[rollKey] ?? seal(rollKey, rollEnRouteDie(100));
            const atLabel = formatCampaignTime(repository.database, run.worldId || run.chatId, crossing.atMinutes);
            const baseRecord = {
                pairKey: crossing.pairKey,
                routeId: crossing.routeId,
                routeName: crossing.route.name || '',
                atMinutes: crossing.atMinutes,
                atLabel,
                distanceFromStartKm: crossing.distanceFromStartKm,
                mode: crossing.mode,
                chancePct: crossing.chancePct,
                roll,
            };
            if (roll > crossing.chancePct) {
                encounterResults.push({
                    status: 'missed',
                    ...baseRecord,
                    partyA: { journeyId: crossing.journeyA.id, name: crossing.journeyA.payload?.carrier?.name || '' },
                    partyB: { journeyId: crossing.journeyB.id, name: crossing.journeyB.payload?.carrier?.name || '' },
                });
                continue;
            }
            const ctx = ensureProviderContext();
            const request = { purpose: MAP_EVOLUTION_JOB_KIND, runId: run.id, jobId: job.id, profile: ctx.profile, secrets: ctx.secrets };
            const roadside = buildRoadsideDocumentForEncounter(crossing, { siteLabels });
            const clashReceipts = [];
            const clashCache = new Map();
            let userPrompt = buildEnRouteUserPrompt({ crossing, roadside, siteLabels, atLabel });
            let applied = null;
            try {
                for (let attempt = 0; attempt < 3; attempt++) {
                    const raw = await runResolveClashLoop({
                        request,
                        systemContent: DEFAULT_MAP_ENROUTE_SYSTEM_PROMPT,
                        userPrompt: withWorldInstructions(userPrompt, settings),
                        tools: [RESOLVE_CLASH_TOOL],
                        clashDocument: roadside.document,
                        passKey, atMinutes: crossing.atMinutes,
                        frozenAreaIds: [],
                        clashReceipts,
                        clashCache,
                    });
                    const parsed = parseEnRouteResponse(raw);
                    applied = parsed.ok
                        ? validateAndApplyEnRouteEncounter({
                            crossing,
                            rawDecision: parsed.value,
                            clashReceipts,
                            roadside,
                            siteLabels,
                            atLabel,
                            formatTime: mins => formatCampaignTime(repository.database, run.worldId || run.chatId, mins),
                        })
                        : { ok: false, errors: [{ code: 'INVALID_ENROUTE_RESPONSE', path: '$', hint: parsed.error || 'Invalid JSON.' }] };
                    if (applied.ok) break;
                    const error = applied.errors?.[0];
                    const exhausted = attempt === 2;
                    console.warn('[Multihog] En-route encounter validation rejected', {
                        jobId: job.id, attempt: attempt + 1, correcting: !exhausted, errors: applied.errors,
                    });
                    if (exhausted) {
                        throw new MultihogStateError(error?.hint || 'En-route encounter decision was rejected.',
                            error?.code || 'MAP_ENROUTE_FAILED', 502, applied.errors);
                    }
                    userPrompt = buildEnRouteCorrectionPrompt({
                        crossing,
                        roadside,
                        siteLabels,
                        atLabel,
                        priorOutput: raw,
                        errors: applied.errors,
                        attempt: attempt + 1,
                        clashReceipts,
                    });
                    repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: MAP_EVOLUTION_LEASE_MS });
                }
            } catch (error) {
                if (error.code && error.code !== 'PROVIDER_DISPATCH_FAILED') throw error;
                throw new MultihogStateError(redactSecrets(error.message, ctx.secrets), error.code || 'MAP_ENROUTE_FAILED',
                    error.status || 502, redactSecrets(error.details, ctx.secrets));
            }
            journeys = journeys.map(item => {
                if (item.id === applied.journeyA.id) return applied.journeyA;
                if (item.id === applied.journeyB.id) return applied.journeyB;
                return item;
            });
            transit?.meet(crossing, applied, atLabel);
            journeysChanged = true;
            encounterResults.push({
                status: 'met',
                outcome: applied.outcome,
                summary: applied.summary,
                ...baseRecord,
                partyA: applied.partyASummary,
                partyB: applied.partyBSummary,
                ...(applied.cargoTransfers.length ? { cargoTransfers: applied.cargoTransfers } : {}),
                ...(clashReceipts.length ? {
                    clashes: clashReceipts.map(({ clash_id, objective, outcome, attacker, defender, rolls }) => ({
                        clash_id,
                        objective,
                        outcome,
                        margin: rolls.margin,
                        attackerKilled: attacker.killed,
                        defenderKilled: defender.killed,
                        attacker, defender,
                    })),
                } : {}),
                ...(applied.clashAdjustments.length ? { clashAdjustments: applied.clashAdjustments } : {}),
            });
            repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: MAP_EVOLUTION_LEASE_MS });
        }
    }
    // Phase 1: Land due arrivals deterministically (no pre-arrival LLM pass).
    const dueArrivals = dueJourneysAt(journeys, currentMinutes, manual ? { siteIds: requestedSiteIds || undefined } : {})
        .filter(journey => journey.id !== heldId && sitesById.has(journey.toSiteId));
    const arrivalsBySite = new Map();
    for (const journey of dueArrivals) {
        if (!arrivalsBySite.has(journey.toSiteId)) arrivalsBySite.set(journey.toSiteId, []);
        arrivalsBySite.get(journey.toSiteId).push(journey);
    }
    // Build chronological steps per site when multiple distinct arrival timestamps fall inside one jump.
    const intermediateStepsBySite = new Map();
    for (const [toSiteId, list] of arrivalsBySite.entries()) {
        const site = sitesById.get(toSiteId);
        const byTime = new Map();
        for (const journey of list) {
            if (!byTime.has(journey.arrivesAtMinutes)) byTime.set(journey.arrivesAtMinutes, []);
            byTime.get(journey.arrivesAtMinutes).push(journey);
        }
        const timestamps = [...byTime.keys()].sort((a, b) => a - b);
        if (timestamps.length === 1) {
            landArrivalBatch(site, byTime.get(timestamps[0]));
        } else {
            intermediateStepsBySite.set(toSiteId, timestamps.map(t => ({ atMinutes: t, batch: byTime.get(t) })));
        }
        selection.baseline = selection.baseline.filter(item => item.entryId !== toSiteId);
        const needsPostArrival = timestamps[timestamps.length - 1] < currentMinutes;
        if (needsPostArrival && !selection.due.some(item => item.entryId === toSiteId)) {
            selection.due.push(site);
        }
    }
    // Filter out arrival sites that landed exactly at currentMinutes (0 remaining post-arrival time),
    // unless an explicit direct instruction targets them.
    if (!manual?.instruction) {
        selection.due = selection.due.filter(site => {
            if (intermediateStepsBySite.has(site.entryId)) return true;
            if (!arrivedSiteIds.has(site.entryId)) return true;
            return lastMinutes(fired, site.entryId) < currentMinutes;
        });
    }
    const buildLoreWrite = () => {
        const ops = [];
        for (const [entryId, document] of pendingDocsBySite.entries()) {
            const site = sitesById.get(entryId);
            ops.push({ op: 'setMap', id: entryId, document, operationIds: pendingOpsBySite.get(entryId) || [],
                // Normalization can drop hostSite when the stored host brief is null.
                ...(site?.hostEntryId != null ? { hosting: {
                    hostEntryId: site.hostEntryId,
                    hostAreaId: site.hostAreaId,
                } } : {}) });
        }
        return ops.length ? {
            operations: ops,
            expectedBookRevisions,
            expectedScopeRevision: scopeState.revision,
        } : null;
    };
    const pushTransitStateOps = () => {
        if (!journeysChanged) return;
        setStateOp('mapEvolutionJourneys', journeys);
        setStateOp('mapEvolutionLastFiredBySite', fired);
        if (!worldMode) {
            setStateOp('mapEvolutionBacklogBySite', settings.mapEvolutionBacklogBySite || {});
            setStateOp('mapEvolutionThreadsBySite', settings.mapEvolutionThreadsBySite || {});
        }
    };
    if (!selection.due.length) {
        if (journeysChanged) {
            pushTransitStateOps();
            const writes = mapStateWrites(documents, stateOperations);
            if (manual?.timeAdvance) {
                writes.push({ component: MULTIHOG_COMPONENTS.TRACKER,
                    expectedRevision: manual.timeAdvance.expectedRevision,
                    operations: [{ type: 'set', path: 'currentMemo', value: manual.timeAdvance.memo }] });
            }
            return complete(repository, job, {
                changed: landedArrivals.length > 0 || encounterResults.some(item => item.status === 'met'),
                ...(encounterResults.length ? { encounters: encounterResults } : {}),
                arrivals: landedArrivals,
                sites: [],
                ...(manual?.timeAdvance ? { timeLabel: manual.timeAdvance.timeLabel } : {}),
                baselinedSites: selection.baseline.map(site => site.siteRoot),
            }, writes, buildLoreWrite(), lore, transit?.finish(pendingDocsBySite.keys()), loreChecks);
        }
        return complete(repository, job, { changed: false, skipped: selection.baseline.length ? 'baseline' : 'not_due',
            baselinedSites: selection.baseline.map(site => site.siteRoot) }, mapStateWrites(documents, stateOperations), null, null, null, loreChecks);
    }
    const { profile, secrets } = ensureProviderContext();
    const results = [];
    const reports = worldMode ? [] : scopedEvolutionReports(lore, scopeId);
    const digest = [];
    const runSitePass = async (site, { windowEndTime, windowEndMinutes, trigger, pressures }) => {
        const key = site.entryId;
        // A first sandbox tick has an explicit start even without a prior site watermark.
        const lastLabel = fired[key] || (manual?.timeAdvance ? memoTime(documents.tracker.value) : '');
        const docOverride = pendingDocsBySite.get(key) || null;
        const gateways = buildHostedGatewaysForSites(sites, { pendingDocsBySite });
        const outgoingRoutes = formatOutgoingRoutesForEvolution({
            siteId: key,
            siteLabel: site.siteRoot,
            routes: worldRoutes,
            gateways,
            rows: locRows,
            worldSites,
            mappedSiteIds,
            readEntryCore,
        });
        const inbound = journeys.filter(journey => journey.toSiteId === key);
        const inboundJourneys = inbound
            .filter(journey => journey.status === 'in_transit' || journey.arrivesAtMinutes <= windowEndMinutes)
            .map(journey => ({
                source: sitesById.get(journey.fromSiteId)?.siteRoot || journey.fromSiteId,
                status: journey.status,
                time: journey.arrivesAtLabel || formatCampaignTime(repository.database, run.worldId || run.chatId, journey.arrivesAtMinutes),
                stock: journey.status === 'in_transit' ? countedJourneyStock(journey.payload?.cargo) : journey.stockManifest || [],
            }));
        const prompt = promptFor(site, settings, messages, currentLocation, windowEndTime, lastLabel, manual, pressures, digest.join('\n'), trigger, {
            outgoingRoutes,
            inboundJourneys,
            documentOverride: docOverride,
            authorOnly: worldMode,
            partyIsHere: currentSiteId === site.entryId,
        });
        // A retry of this generation must see the same opportunity, even after a worker restart.
        const elapsed = prompt.options.timeWindow.elapsedMinutes;
        const seed = createHash('sha256').update(JSON.stringify([run.id, key, windowEndMinutes])).digest();
        const curveball = manual?.instruction ? null : selectEvolutionCurveball(elapsed,
            seed.readUInt32BE(0) / 2 ** 32, seed.readUInt32BE(4) / 2 ** 32, manual?.simulation?.curveballs ?? settings.mapEvolutionCurveballs);
        prompt.options.curveball = curveball;
        const request = { purpose: MAP_EVOLUTION_JOB_KIND, runId: run.id, jobId: job.id, profile, secrets };
        const isDedicated = Boolean(forumBoard?.dedicated);
        // In dedicated mode, read the published discussion from the discussion phase.
        // In integrated mode, use the pinned forum from the job claim.
        const discussionPosts = isDedicated && dedicatedDiscussion?.cutoff
            ? readDiscussionForEvolution(repository.database, run.worldId, dedicatedDiscussion.cutoff)
            : null;
        const effectiveForum = isDedicated ? discussionPosts : pinnedForum;
        const inbox = effectiveForum && windowEndMinutes === currentMinutes
            ? forumInbox(effectiveForum, key, currentMinutes, windowEndMinutes) : null;
        const forumContext = inbox ? `\n\nWRITERS’ ROOM INBOX (quoted JSON)\n${JSON.stringify(inbox.excerpts)}` : '';
        let userPrompt = `EVOLVE THIS MAP\n${initialUserPrompt(prompt.options)}`;
        let transaction, committed, rawOutcomes, rawContribution;
        let skippedFrozen = [];
        const activeJourneyEntityIds = new Set(journeys.filter(j => j.status === 'in_transit').map(j => j.entityId));
        const transitContext = {
            siteId: key,
            routes: worldRoutes,
            gateways,
            mappedSiteIds,
            activeJourneyEntityIds,
            inboundStock: inboundJourneys.flatMap(journey => journey.stock),
        };
        const clashReceipts = [];
        const clashCache = new Map();
        const activeDocument = docOverride || site.document;
        const event = manual?.simulation && plan.instruction && windowEndMinutes === currentMinutes
            ? `\n\nWORLD EVENT THIS INTERVAL\n${plan.instruction}` : '';
        const rejections = [];
        const tools = manual?.instruction || worldMode ? undefined : [RESOLVE_CLASH_TOOL];
        const baseSystemContent = selectMapEvolutionSystemPrompt(manual?.instruction,
            [
                settings.mapEvolutionSystemPrompt || DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT,
                settings.mapEvolutionAuthorityContractPrompt === undefined
                    ? EVOLUTION_AUTHORITY_CONTRACT
                    : String(settings.mapEvolutionAuthorityContractPrompt || '').trim(),
            ].filter(Boolean).join('\n\n'));
        const authorSystemContent = worldMode ? `${baseSystemContent}\n\nAUTHOR-ONLY WORLD SIMULATION: There is no player, party, current location, combat bubble, or chat history. Do not create player or party assets, do not use player chronicles, and evolve only world-owned map state.` : baseSystemContent;
        // In dedicated mode, the map pass reads discussion as context but produces no forum output.
        // Only the knowledge boundary policy applies (no output format instructions).
        // In integrated mode, the full forum prompt (boundary + output format) applies.
        let systemContent = authorSystemContent;
        if (inbox && !isDedicated) {
            const forumPrompt = forumBoundary ? EVOLUTION_FORUM_PROMPT : EVOLUTION_FORUM_PROMPT_OPEN;
            systemContent = `${authorSystemContent}\n\n${forumPrompt}`;
        } else if (inbox && isDedicated && forumBoundary) {
            systemContent = `${authorSystemContent}\n\n${EVOLUTION_FORUM_KNOWLEDGE_BOUNDARY}`;
        }
        for (let attempt = 0; attempt < 3; attempt++) {
            skippedFrozen = [];
            const raw = await runResolveClashLoop({
                request,
                systemContent,
                userPrompt: withWorldInstructions(userPrompt + event, settings, site.entryId, 'evolution') + forumContext,
                tools,
                clashDocument: activeDocument,
                passKey: `site:${key}:${windowEndMinutes}`, atMinutes: windowEndMinutes,
                frozenAreaIds: prompt.bubble.frozenAreaIds,
                clashReceipts,
                clashCache,
            });
            const parsed = parseMapArchitectResponse(raw);
            transaction = parsed.value ? { ...parsed.value } : null;
            rawOutcomes = transaction?.report_outcomes;
            // In dedicated mode, the map pass produces no forum output.
            rawContribution = isDedicated ? undefined : transaction?.forum;
            if (inbox && transaction) delete transaction.forum;
            if (transaction) delete transaction.report_outcomes;
            committed = !transaction ? { ok: false, errors: [{ code: 'MAP_EVOLUTION_INVALID_RESPONSE', path: '$', hint: parsed.error || 'Invalid JSON.' }] }
                : isEvolutionNoop(transaction) ? { ok: true, alreadyApplied: false, departures: [] }
                    : prepareDungeonMapTransaction({
                        lore,
                        context: contextFor(site, currentLocation),
                        transaction,
                        currentTime: windowEndTime,
                        evolutionDay: Math.floor(windowEndMinutes / 1440) + 1,
                        frozenAreaIds: prompt.bubble.frozenAreaIds,
                        observationAllowed: false,
                        authorOnly: worldMode,
                        transitContext,
                        documentOverride: docOverride,
                    });
            if (!manual && !committed.ok) {
                const filtered = skipFrozenOperations(transaction, committed.errors);
                if (filtered) {
                    transaction = filtered.transaction;
                    skippedFrozen = filtered.skipped;
                    console.warn('[Multihog] World Evolution skipped frozen-area operation(s)', {
                        jobId: job.id, siteRoot: site.siteRoot, skipped: skippedFrozen,
                    });
                    committed = isEvolutionNoop(transaction)
                        ? { ok: true, alreadyApplied: false, departures: [] }
                        : prepareDungeonMapTransaction({
                            lore,
                            context: contextFor(site, currentLocation),
                            transaction,
                            currentTime: windowEndTime,
                            evolutionDay: Math.floor(windowEndMinutes / 1440) + 1,
                            frozenAreaIds: prompt.bubble.frozenAreaIds,
                            observationAllowed: false,
                            authorOnly: worldMode,
                            transitContext,
                            documentOverride: docOverride,
                        });
                }
            }
            if (committed.ok && clashReceipts.length) {
                const assets = [...(committed.document || activeDocument).assets, ...(committed.departures || []).map(dep => dep.carrier)];
                const assignments = clashReceipts.flatMap(r => [r.attacker, r.defender]).flatMap(side => side.assignments || []);
                const mismatch = assignments.find(row => {
                    const asset = assets.find(a => a.id === row.asset_id);
                    return !asset || (row.entity_id && asset.entity_id !== row.entity_id)
                        || (row.surviving_count && ['DEAD', 'DESTROYED', 'LEFT', 'REMOVED'].includes(asset.state));
                });
                if (mismatch || committed.alreadyApplied) {
                    committed = { ok: false, errors: [{ code: 'CLASH_ASSIGNMENT_CONFLICT', path: 'map.operations',
                        hint: mismatch ? `Keep ${mismatch.asset_id} on the map or in a real departure with ${mismatch.surviving_count} survivors. Record deaths with DEAD, never remove participants.`
                            : 'Use a fresh operation ID for this clash.' }] };
                }
            }
            if (committed.ok) break;
            const error = committed.errors?.[0];
            if (manual?.simulation) rejections.push({ attempt: attempt + 1, code: error?.code, path: error?.path,
                hint: String(error?.hint || '').slice(0, 512) });
            const exhausted = committed.retryable === false || attempt === 2;
            console.warn('[Multihog] World Evolution validation rejected', {
                jobId: job.id, attempt: attempt + 1, correcting: !exhausted,
                errors: committed.errors?.map(({ code, path, field, frozenAreaId }) => ({ code, path, field, frozenAreaId })),
            });
            if (exhausted) throw new MultihogStateError(error?.hint || 'World Evolution transaction was rejected.',
                error?.code || 'MAP_EVOLUTION_COMMIT_FAILED', error?.code === 'REVISION_CONFLICT' ? 409 : 502, committed.errors);
            const priorOutput = inbox ? JSON.stringify(transaction) : raw;
            userPrompt = correctionPrompt({ ...prompt.options, priorOutput, errors: committed.errors, attempt: attempt + 1, clashReceipts });
            repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: MAP_EVOLUTION_LEASE_MS });
        }
        // In dedicated mode, forum publication already happened in the discussion phase.
        if (!isDedicated && inbox && !committed.alreadyApplied) {
            forumPasses.push({ siteId: key, speaker: site.siteRoot, minutes: windowEndMinutes, timeLabel: windowEndTime,
                contribution: forumContribution(rawContribution, inbox),
                delivered: [...inbox.refs.keys()], omitted: inbox.omitted, expiredParents: inbox.expiredParents });
        }
        let finalDocument = committed.document || null;
        let finalDepartures = Array.isArray(committed.departures) ? committed.departures : [];
        let clashAdjustments = [];
        if (clashReceipts.length && !committed.alreadyApplied) {
            const reconciled = reconcileClashCasualties(
                finalDocument || activeDocument,
                finalDepartures,
                clashReceipts,
                { currentTime: windowEndTime },
            );
            if (reconciled.changed) {
                finalDocument = reconciled.document;
                finalDepartures = reconciled.departures;
                clashAdjustments = reconciled.adjustments;
            }
        }
        if (finalDocument) {
            recordSiteDoc(site, finalDocument, committed.operationIds || []);
        }
        if (finalDepartures.length && !committed.alreadyApplied) {
            const newJourneys = finalDepartures.map(dep => {
                const arrivesAtMinutes = windowEndMinutes + dep.travelMinutes;
                const arrivesAtLabel = formatCampaignTime(repository.database, run.worldId || run.chatId, arrivesAtMinutes);
                return buildJourneyFromDeparture(dep, {
                    operationId: committed.operationId,
                    departedAtMinutes: windowEndMinutes,
                    departedAtLabel: windowEndTime,
                    arrivesAtMinutes,
                    arrivesAtLabel,
                    fromSiteLabel: site.siteRoot,
                    routeName: dep.routeName,
                });
            });
            const priorJourneyIds = new Set(journeys.map(prior => prior.id));
            journeys = appendJourneys(journeys, newJourneys);
            for (const journey of journeys) {
                if (priorJourneyIds.has(journey.id)) continue;
                transit?.depart(journey);
                if (journey.connectionKind === 'gateway' && journey.arrivesAtMinutes <= windowEndMinutes) {
                    newGatewayJourneyIds.add(journey.id);
                }
            }
            journeysChanged = true;
        }
        fired = stampEvolutionLastFired(fired, [site.entryId], windowEndTime);
        if (Number.isSafeInteger(nextDue[key]) && windowEndMinutes >= nextDue[key]) {
            delete nextDue[key];
            setStateOp('mapEvolutionNextDueBySite', { ...nextDue });
        }
        const noopTransaction = isEvolutionNoop(transaction);
        const clashChanged = clashAdjustments.length > 0;
        const siteChanged = (!noopTransaction && !committed.alreadyApplied) || clashChanged;
        const txDigest = summarizeEvolutionDigest(site.siteRoot, transaction);
        const siteDigest = txDigest || (clashChanged ? summarizeClashReconciliation(clashReceipts, clashAdjustments) : '');
        const backlog = worldMode ? settings.mapEvolutionBacklogBySite : appendEvolutionBacklogEntry(settings.mapEvolutionBacklogBySite, site.entryId, {
            kind: (!noopTransaction || clashChanged) ? 'commit' : 'quiet', at: windowEndTime,
            elapsedMinutes: elapsed, operationId: committed.operationId || '',
            ...(curveball && { rolls: [{ at: windowEndTime, ...curveball }] }),
            summary: siteDigest
                || (clashChanged ? 'Authoritative clash casualties committed.' : 'No material map change was committed.'),
        });
        if (!worldMode) settings.mapEvolutionBacklogBySite = backlog;
        if (siteDigest) digest.push(siteDigest);
        if ((!worldMode || transit) && siteChanged) {
            const txThreads = (!noopTransaction && !committed.alreadyApplied)
                ? threadsFromMapTransaction(transaction, { at: windowEndTime, createdAssets: committed.createdAssets || [] })
                : [];
            const clashThreads = clashChanged
                ? threadsFromClashAdjustments(clashReceipts, clashAdjustments, txThreads, { at: windowEndTime, jobId: job.id })
                : [];
            const threads = [...txThreads, ...clashThreads];
            if (threads.length) {
                if (!worldMode) settings.mapEvolutionThreadsBySite = appendEvolutionThreads(settings.mapEvolutionThreadsBySite, site.entryId, threads);
                transit?.explain(site.entryId, threads, activeDocument);
            }
        }
        const compressed = worldMode ? null : await compressEvolutionThreads({
            settings,
            siteRoot: site.siteRoot,
            siteId: site.entryId,
            document: pendingDocsBySite.get(site.entryId) || site.document,
            frozenAreaIds: prompt.bubble.frozenAreaIds,
            request,
            collectText: input => collectText(provider, input),
        });
        if (compressed?.threadsBySite) settings.mapEvolutionThreadsBySite = compressed.threadsBySite;
        if (compressed?.document) recordSiteDoc(site, compressed.document);
        if (!worldMode) {
            settings.mapEvolutionWorldReportApplications = stampEvolutionReports(settings, site.entryId, rawOutcomes, pressures,
                { noop: !siteChanged, digest: siteDigest, currentTime: windowEndTime });
        }
        setStateOp('mapEvolutionLastFiredBySite', fired);
        if (!worldMode) {
            setStateOp('mapEvolutionBacklogBySite', backlog);
            setStateOp('mapEvolutionThreadsBySite', settings.mapEvolutionThreadsBySite || {});
            setStateOp('mapEvolutionWorldReportApplications', settings.mapEvolutionWorldReportApplications);
        }
        if (journeysChanged) {
            setStateOp('mapEvolutionJourneys', journeys);
        }
        repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: MAP_EVOLUTION_LEASE_MS });
        results.push({ siteRoot: site.siteRoot, entryId: site.entryId, trigger: manual ? 'manual' : trigger,
            ...(manual?.simulation && { rejections, attempts: rejections.length + 1, elapsedMinutes: elapsed,
                curveball: curveball?.category || null }),
            changed: siteChanged,
            operationId: committed.operationId || null,
            departed: finalDepartures.length,
            ...(compressed?.compactedAssetIds?.length ? { compactedAssets: compressed.compactedAssetIds.length } : {}),
            ...(compressed?.prunedAssetIds?.length ? { prunedAssets: compressed.prunedAssetIds.length } : {}),
            ...(clashReceipts.length ? { clashes: clashReceipts.map(({ clash_id, objective, outcome, attacker, defender, rolls }) => ({
                clash_id,
                objective,
                outcome,
                margin: rolls.margin,
                attackerKilled: attacker.killed,
                defenderKilled: defender.killed,
                attacker, defender,
            })) } : {}),
            ...(clashAdjustments.length ? { clashAdjustments } : {}),
            ...(skippedFrozen.length ? { skippedFrozen } : {}) });
    };
    // Dedicated discussion phase: run forum inference independently before map evolution.
    // Published posts are committed in their own transaction and survive map failures.
    let dedicatedDiscussion = null;
    const forumBoard = worldMode ? forumState(repository.database, run.worldId) : null;
    if (worldMode && forumBoard?.enabled && forumBoard.dedicated && selection.due.length > 0) {
        const discussionSites = selection.due.map(site => ({
            entryId: site.entryId,
            siteRoot: site.siteRoot,
            premise: worldSites[site.entryId]?.premise || site.document?.site || '',
            briefing: `${site.siteRoot} (${site.kind}): ${worldSites[site.entryId]?.premise || 'No additional context.'}`,
        }));
        try {
            dedicatedDiscussion = await runDiscussionRound({
                database: repository.database,
                worldId: run.worldId,
                worldMinutes: currentMinutes,
                worldTimeLabel: currentTime,
                worldRevision: run.revision ?? 0,
                sites: discussionSites,
                provider,
                profile,
                knowledgeBoundary: forumBoard.knowledge_boundary !== 0,
                notify: (id) => repository.notifyForumPublished?.(id),
                personas: testHooks?.personas || null,
            });
        } catch (discussionError) {
            // Discussion failure must not block map evolution.
            // Record degraded coverage and continue with the last committed context.
            console.warn('[Multihog] Dedicated discussion round failed:', discussionError?.message || discussionError);
            dedicatedDiscussion = { error: String(discussionError?.message || discussionError).slice(0, 200) };
        }
    }

    try {
        for (const site of selection.due) {
            const key = site.entryId;
            const pressures = manual?.instruction || worldMode ? [] : pendingEvolutionReports(reports, settings, site, sites);
            const trigger = site.entryId === exitSite?.entryId ? 'site_exit' : 'interval';
            const steps = intermediateStepsBySite.get(key);
            if (steps && steps.length) {
                for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
                    const step = steps[stepIndex];
                    landArrivalBatch(site, step.batch);
                    const nextAt = stepIndex + 1 < steps.length ? steps[stepIndex + 1].atMinutes : currentMinutes;
                    if (nextAt > step.atMinutes) {
                        const endLabel = nextAt === currentMinutes
                            ? currentTime
                            : formatCampaignTime(repository.database, run.worldId || run.chatId, nextAt);
                        await runSitePass(site, {
                            windowEndTime: endLabel,
                            windowEndMinutes: nextAt,
                            trigger: 'arrival',
                            pressures: stepIndex === steps.length - 1 ? pressures : [],
                        });
                    }
                }
            } else {
                await runSitePass(site, {
                    windowEndTime: currentTime,
                    windowEndMinutes: currentMinutes,
                    trigger: arrivedSiteIds.has(key) ? 'arrival' : trigger,
                    pressures,
                });
            }
        }
    } catch (error) {
        if (error.code && error.code !== 'PROVIDER_DISPATCH_FAILED') throw error;
        throw new MultihogStateError(redactSecrets(error.message, secrets), error.code || 'MAP_EVOLUTION_FAILED',
            error.status || 502, redactSecrets(error.details, secrets));
    }
    const immediateGatewayArrivals = journeys
        .filter(j => j.status === 'in_transit' && newGatewayJourneyIds.has(j.id) && j.arrivesAtMinutes <= currentMinutes && sitesById.has(j.toSiteId))
        .sort((a, b) => (a.arrivesAtMinutes - b.arrivesAtMinutes) || a.id.localeCompare(b.id));
    if (immediateGatewayArrivals.length) {
        const byDest = new Map();
        for (const journey of immediateGatewayArrivals) {
            if (!byDest.has(journey.toSiteId)) byDest.set(journey.toSiteId, []);
            byDest.get(journey.toSiteId).push(journey);
        }
        for (const [toSiteId, batch] of byDest.entries()) {
            landArrivalBatch(sitesById.get(toSiteId), batch);
        }
    }
    pushTransitStateOps();
    const writes = mapStateWrites(documents, stateOperations);
    if (manual?.timeAdvance) writes.push({ component: MULTIHOG_COMPONENTS.TRACKER,
        expectedRevision: manual.timeAdvance.expectedRevision,
        operations: [{ type: 'set', path: 'currentMemo', value: manual.timeAdvance.memo }] });
    return complete(repository, job, {
        changed: results.some(result => result.changed) || landedArrivals.length > 0 || encounterResults.some(item => item.status === 'met'),
        ...(encounterResults.length ? { encounters: encounterResults } : {}),
        ...(landedArrivals.length ? { arrivals: landedArrivals } : {}),
        sites: results,
        ...(manual?.timeAdvance ? { timeLabel: manual.timeAdvance.timeLabel } : {}),
        baselinedSites: selection.baseline.map(site => site.siteRoot),
    }, writes, buildLoreWrite(), lore, transit?.finish(pendingDocsBySite.keys()), loreChecks, forumPasses);
}
