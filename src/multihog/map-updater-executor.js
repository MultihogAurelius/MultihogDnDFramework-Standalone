import { modelCorrection } from './model-correction.js';
import { CAMPAIGN_DATE_PATTERN, normalizeCalendarDates } from '../../public/scripts/multihog/calendar-date.js';
import { withWorldInstructions } from './world-instructions.js';
import { generationSettings } from './generation-settings.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { getJobGenerationRun } from './derived-rebuild.js';
import { isLocationMappingEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import {
    buildMappedSitesInjection,
    dungeonSiteRootsMatch,
    formatDungeonMapForUpdater,
    normalizeDungeonLabel,
    normalizeMapSiteKind,
    resolveBuildingPopulationTarget,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import {
    readMessageOccupancy,
    readPreviousChatOccupancy,
    resolveCommittedLocation,
    resolvePreviousSiteOccupancyLocation,
} from './spatial-occupancy-store.js';
import {
    DEFAULT_MAP_AGENT_CLASSIFIER_SYSTEM_PROMPT,
    MAP_AGENT_ACTIONS,
    buildLockedTurn1CanonPrompt,
    composeMapAgentClassifierUserPrompt,
    extractTurnFootersAndMessages,
    findDuplicateMappedSite,
    locationTitleBaseName,
    parseMapAgentClassification,
    resolveClassifierBuildingTarget,
    unreviewedSiblingMap,
} from '../../public/scripts/extensions/multihog/map-agent-classifier.js';
import { normalizeMapAttachment, resolveHostedCreationContext } from '../../public/scripts/extensions/multihog/map-hosting-context.js';
import { loadArchitectSites } from './map-architect-persist.js';
import { preparePostTurnAreaMap } from './map-architect-executor.js';
import { synthesizePostTurnCreateBrief } from './map-architect-brief.js';
import { hydrateMapCreationContext, resolveStageALocationLoreTree } from './map-agent-hydration.js';
import { parseMapArchitectResponse } from '../../public/scripts/extensions/multihog/map-architect-parser.js';
import { DEFAULT_MAP_UPDATER_SYSTEM_PROMPT, MAP_UPDATER_STORY_SCOPE } from '../../public/scripts/extensions/multihog/map-updater-prompt.js';
import { selectMapUpdaterSystemPrompt } from '../../public/scripts/extensions/multihog/map-updater-direct-prompt.js';
import {
    BUILDING_POPULATION_MIN_LOOKBACK_TURNS,
    extractPlayerBubbleNames,
    formatPartyRosterForMapUpdater,
    isPartyMemberAssetName,
    resolveMapUpdaterStoryWindow,
    validateBuildingPopulationTransaction,
    validatePartyMemberRemovalTransaction,
} from '../../public/scripts/extensions/multihog/map-updater-lib.js';
import { extractCharNameFromMemo } from '../../public/scripts/extensions/multihog/src/state/player-identity.js';
import {
    extractCurrentTimeStr,
    formatAgentChatLogFromIndex,
} from '../../public/scripts/extensions/multihog/memo-processor.js';
import { prepareDungeonMapTransaction, loadDungeonMapContext } from './dungeon-map-context.js';
import { MultihogStateError } from './errors.js';
import { redactSecrets, resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { appendEvolutionThreads, threadsFromMapTransaction } from '../../public/scripts/extensions/multihog/map-evolution-lib.js';

export const MAP_UPDATER_JOB_KIND = 'map-updater';
export const MAP_UPDATER_LEASE_MS = 3 * 60 * 1000;
export const MAX_AUTO_CREATE_ATTEMPTS = 3;
const MAX_CORRECTION_ATTEMPTS = 1;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const EXIT_PASS_FORBIDDEN_OPERATIONS = new Set(['ADD_AREA', 'ADD_ASSET', 'SET_AREA', 'SET_CONNECTION']);
const MAX_CREATION_FAILURE_RECORDS = 32;
const MAX_CREATION_FAILURE_MESSAGE_CHARS = 600;
const SAFE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

function cleanMapAgentErrorMessage(raw) {
    return String(raw || '')
        .replace(/\[MAP_ARCHITECT_ERROR\s*[—-]\s*PRIVATE\]/gi, '')
        .replace(/\[\/MAP_ARCHITECT_ERROR\]/gi, '')
        .replace(/Do not call CreateAreaMap again in this turn\.[^\n]*/gi, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_CREATION_FAILURE_MESSAGE_CHARS);
}

function creationFailureKey(createArgs, hostPreview = null) {
    const entryId = text(createArgs?.targetEntryId);
    if (entryId) return `entry:${entryId}`;
    const label = normalizeDungeonLabel(hostPreview?.peerSite || createArgs?.site || '')
        .replace(/^(?:the|an|a)\s+/, '')
        .trim();
    return label ? `site:${label}` : '';
}

function getCreationFailure(records, key) {
    if (!key) return null;
    const store = asObject(records);
    const entry = store[key];
    return entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : null;
}

function withoutCreationFailure(records, key) {
    const store = { ...asObject(records) };
    if (key) delete store[key];
    return store;
}

function recordCreationFailure(records, { key, site }, { code, stage, message, now = Date.now() }) {
    const store = { ...asObject(records) };
    const previous = getCreationFailure(store, key);
    const attempts = (Number.isInteger(previous?.attempts) && previous.attempts > 0 ? previous.attempts : 0) + 1;
    store[key] = {
        site: text(site).slice(0, 160),
        attempts,
        paused: attempts >= MAX_AUTO_CREATE_ATTEMPTS,
        code: SAFE_ERROR_CODE_PATTERN.test(String(code || '')) ? String(code) : 'MAP_ARCHITECT_FAILED',
        stage: text(stage || 'create').slice(0, 32) || 'create',
        message: cleanMapAgentErrorMessage(message) || 'Map creation failed.',
        lastFailedAt: now,
    };
    const keys = Object.keys(store);
    if (keys.length > MAX_CREATION_FAILURE_RECORDS) {
        keys.sort((left, right) => (Number(store[left]?.lastFailedAt) || 0) - (Number(store[right]?.lastFailedAt) || 0));
        for (const oldKey of keys.slice(0, keys.length - MAX_CREATION_FAILURE_RECORDS)) {
            delete store[oldKey];
        }
    }
    return store;
}

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
    return String(value || '').trim();
}

export function mapUpdaterSettings(repository, run) {
    return generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
        MULTIHOG_COMPONENTS.SCHEDULER,
        MULTIHOG_COMPONENTS.MAP,
    ]);
}

function isMapUpdaterNoop(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    if (value.noop === true) return true;
    return Array.isArray(value.operations) && value.operations.length === 0;
}

function kindRule(kind) {
    if (kind === 'SETTLEMENT') {
        return 'Ordinary settlement structures the party enters are BUILDING assets in the current district. OBJECT is props only. SUBDUNGEON/SUBINTERIOR require explicit narrative establishment, and CreateAreaMap—not Map Updater—owns BUILDING promotion. If CURRENT LOCATION names an untracked ordinary structure, ADD_ASSET kind BUILDING. Positional tails such as "behind the general store" or "outside the inn" stay on the district — never invent a BUILDING from that phrasing. When RECENT STORY clearly identifies existing UNREVEALED BUILDING/OBJECT landmarks from outside, SET_ASSET knowledge KNOWN on each match without clearing notEntered. Footer leaves may shorten the asset name ("General Store" for "Bullion General Store") — still treat that as entry of the matching BUILDING, clear notEntered, and populate normally. On FIRST-ENTRY / INTENT BUILDING POPULATION, ADD_ASSET only map-worthy CREATURE/GROUP/LOOT/HAZARD/TRAP/ALARM/BARRIER/OBJECT contents — never ambient clutter (tipped chairs, dusty booths, ordinary furniture). Named people are CREATURE; unnamed bands are one GROUP with count.';
    }
    return `${kind === 'INTERIOR' ? 'INTERIOR' : 'DUNGEON'} is room-scale. If the party enters a newly invented room the map lacks, ADD_AREA from the narrative.`;
}

function partyRosterSection(memo, { directPass = false } = {}) {
    const roster = formatPartyRosterForMapUpdater(memo);
    const player = extractCharNameFromMemo(memo);
    if (!roster && !player) return '';
    const playerLine = player ? `Player character (from the memo [CHARACTER] sheet — never a map asset): ${player}\n` : '';
    if (directPass) {
        return `
## PLAYER & PARTY NAMES (REFERENCE ONLY)
Never ADD_ASSET the player character or any listed party member. Do not perform unrelated PARTY cleanup unless the DIRECT INSTRUCTION asks for it.
${playerLine}${roster}
`;
    }
    return `
## PLAYER & PARTY (must not exist as assets)
Never ADD_ASSET the player character or any listed party member: they travel in the player bubble and cannot remain durable map occupancy. If the CURRENT MAP already contains a matching CREATURE, REMOVE_ASSET that exact asset now. This invariant applies to CREATURE only, not GROUP.
${playerLine}${roster}
`;
}

function rejectPartyMemberAssets(transaction, memo) {
    const partyNames = extractPlayerBubbleNames(memo);
    if (!partyNames.length || !transaction || typeof transaction !== 'object') return [];
    const ops = Array.isArray(transaction.operations) ? transaction.operations : [];
    return ops.flatMap((operation, index) => {
        if (String(operation?.op || '').toUpperCase() !== 'ADD_ASSET') return [];
        const name = String(operation?.name || '').trim();
        if (!isPartyMemberAssetName(name, partyNames)) return [];
        return [{
            code: 'PARTY_MEMBER_NOT_AN_ASSET',
            path: `operations[${index}].name`,
            hint: `"${name}" is the player character or a [PARTY] member. Do not ADD_ASSET the player or party.`,
        }];
    });
}

function formatBuildingPopulationBundle(target) {
    if (!target) return '';
    const intentPhase = target.phase === 'intent';
    const identity = target.building
        ? `Building: ${target.building.id} | ${target.building.name}\nDetail: ${target.building.detail || '(none)'}\nOwner: ${target.building.owner || '(none)'}`
        : `Untracked building name: ${target.untrackedName}\nCreate this BUILDING in ${target.area.id} before adding its contents.`;
    const children = target.children.length
        ? target.children.map(asset => `- ${asset.id} | ${asset.kind} | ${asset.name} | ${asset.state} | ${asset.knowledge} | ${asset.detail || ''}`).join('\n')
        : '- None.';
    return `
## ${intentPhase ? 'PRE-NARRATION BUILDING INTENT POPULATION' : 'FIRST-ENTRY BUILDING POPULATION'} (MANDATORY THIS PASS)
${intentPhase
        ? `The player's latest action deliberately targets this BUILDING. Establish its objective hidden contents now, before the narrator adjudicates approach, entry, perception, or danger. The player action is intent only: do not assume entry succeeded, invent a roll outcome, or mark new contents perceived.\nPlayer action: ${target.playerText || '(not supplied)'}`
        : 'The completed GM footer places the party inside this BUILDING for the first unresolved time.'}
District: ${target.area.id} | ${target.area.name}
District geometry: ${(target.area.geometry || [])[0] || '(none)'}
${identity}
Existing contained assets:
${children}

Resolve this lightweight, map-free interior now using the normal flat operations array. RECENT STORY was widened for this population pass so you can ground contents in what was established. ADD_ASSET only map-worthy CREATURE, GROUP, LOOT, HAZARD, TRAP, ALARM, BARRIER, or interactive/scavengable OBJECT contents — never ambient set dressing (tipped chairs, dusty booths, ordinary counters, general mess). New children must be ADD_ASSET with location equal to the exact BUILDING id/name; never SET_ASSET a brand-new invented asset_id. Keep the interior lean and interesting, not excessive (do not pack every house with enemies when the district is already crowded). Reconcile established SUSPECTED contents rather than duplicating them. ${intentPhase ? 'Every newly generated contained asset must be UNREVEALED; only later GM narration can make it KNOWN or SUSPECTED. Do not emit chronicles in this pre-narration pass.' : 'KNOWN requires observation in RECENT STORY; concealed additions are UNREVEALED; an unconfirmed rumor stays SUSPECTED; certain knowledge may be KNOWN.'} An established empty, closed, or abandoned building may add no contents. In every case, explicitly finish with SET_ASSET on the BUILDING using notEntered:false. Do not output noop, ADD_AREA, SUBDUNGEON, SUBINTERIOR, or CreateAreaMap.`;
}

function formatLocationSection(loaded, { exitPass = false, previousLocation = '', inspectorPass = false } = {}) {
    if (exitPass) {
        return `## SITE EXIT CLEANUP (MANDATORY REVIEW)
Departed mapped site: ${loaded.context.siteRoot}
Previous committed location: ${previousLocation || loaded.context.siteRoot}
Current committed location: ${loaded.currentLocation || 'Unknown'}
Review only existing assets on this departed map, especially CREATURE/GROUP assets who left with the party. Do not use ADD_AREA, ADD_ASSET, SET_AREA, or SET_CONNECTION here. Never create or restructure destination rooms, assets, areas, or connections in this pass; destination changes belong to the destination map's own pass. Use {"noop":true} when no existing departed-site asset changed.`;
    }
    if (inspectorPass) return `## INSPECTOR TARGET SITE
${loaded.context.siteRoot}
The party is elsewhere. Use the current location only as context, not as evidence of arrival or building entry here.
Current committed location: ${loaded.currentLocation || 'Unknown'}`;
    return `## CURRENT LOCATION
${loaded.currentLocation || 'Unknown'}
Authoritative committed occupancy.`;
}

function formatFailure(errors) {
    return JSON.stringify({
        ok: false,
        retryable: true,
        code: errors?.[0]?.code || 'INVALID_MAP_TRANSACTION',
        errors: errors || [],
    }, null, 2);
}

export function currentTimeFrom(settings, recentStory) {
    const timeRegex = new RegExp(String.raw`(\d{1,2}:\d{2}\s*(?:AM|PM)?,\s*${CAMPAIGN_DATE_PATTERN})`, 'gi');
    const narrativeTimeMatch = [...String(recentStory || '').matchAll(timeRegex)].at(-1);
    const memoTimeMatch = settings.currentMemo?.match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i);
    const cleanMemoTime = memoTimeMatch ? extractCurrentTimeStr(memoTimeMatch[1]) : '';
    return narrativeTimeMatch ? normalizeCalendarDates(narrativeTimeMatch[1]) : cleanMemoTime;
}

function recentStoryContext(messages, settings, extra = {}) {
    if (extra.isManual && extra.lookback === 0 && !extra.minLookbackTurns) return '';
    const window = resolveMapUpdaterStoryWindow(messages, settings, extra);
    return formatAgentChatLogFromIndex(messages, window.startIdx, !!settings.routerIncludeHidden, window.sinceLastRun, { preserveUnchosenOptions: true });
}

export function composeMapUpdaterUserPrompt(loaded, {
    recentStory,
    memo,
    currentTime,
    populationTarget = null,
    exitPass = false,
    previousLocation = '',
    inspectorPass = false,
    instruction = '',
    hydratedContext = '',
} = {}) {
    const kind = normalizeMapSiteKind(loaded.context.document?.kind);
    if (instruction) return `DIRECT MAP COMMAND

## DIRECT INSTRUCTION (AUTHORITATIVE SCOPE)
${instruction}

## TARGET MAP
Exact site root: ${loaded.context.siteRoot}
Kind: ${kind}

## CURRENT MAP
${formatDungeonMapForUpdater(loaded.context.document, '')}
${partyRosterSection(memo, { directPass: true })}
## OPTIONAL INTERPRETIVE CONTEXT
Current footer: ${loaded.currentLocation || 'Unknown'}
Current in-world time: ${currentTime || 'Unknown'}
Recent story:
${recentStory || '(No additional recent context.)'}

Use this context only to resolve references in the DIRECT INSTRUCTION. Do not derive extra maintenance work from it.
Output only the required JSON object.`;
    return `UPDATE THE ATTACHED MAP
Exact site root: ${loaded.context.siteRoot}
Kind: ${kind}
${kindRule(kind)}

${formatLocationSection(loaded, { exitPass, previousLocation, inspectorPass })}
${partyRosterSection(memo)}
## CURRENT IN-WORLD TIME (AUTHORITATIVE)
${currentTime || 'Unknown'}

## CURRENT MAP
${formatDungeonMapForUpdater(loaded.context.document, inspectorPass ? '' : loaded.currentLocation)}
${formatBuildingPopulationBundle(populationTarget)}${text(hydratedContext) ? `\n\n## HYDRATED CAMPAIGN CONTEXT\n${text(hydratedContext)}` : ''}

## RECENT STORY
${MAP_UPDATER_STORY_SCOPE}
${recentStory || '(No additional recent context.)'}
Output only the required JSON object. Use {"noop":true} when no durable map fact or player observation changed.`;
}

function completeRejectedOperations(priorOutput, errors) {
    if (priorOutput.length <= 1000) return '';
    const parsed = parseMapArchitectResponse(priorOutput).value;
    if (!parsed || !Array.isArray(parsed.operations)) return '';
    const indexes = new Set();
    for (const error of errors || []) {
        const match = /^map\.operations\[(\d+)\]/.exec(String(error?.path || ''));
        if (match) indexes.add(Number(match[1]));
    }
    const operations = [...indexes].sort((left, right) => left - right).flatMap(index =>
        parsed.operations[index] === undefined ? [] : [{ index, operation: parsed.operations[index] }]);
    return operations.length ? `\n\nCOMPLETE REJECTED OPERATIONS (untruncated)\n${JSON.stringify(operations, null, 2)}` : '';
}

function correctionPrompt(loaded, recentStory, priorOutput, errors, attempt, memo, currentTime, populationTarget, promptOpts) {
    if (promptOpts.instruction) return `DIRECT COMMAND CORRECTION PASS ${attempt}
Return one complete corrected JSON object. Preserve the direct instruction's scope.
VALIDATION ERRORS
${formatFailure(errors)}
PREVIOUS OUTPUT EXCERPT (up to 1000 characters)
${priorOutput.slice(0, 1000)}${completeRejectedOperations(priorOutput, errors)}
${composeMapUpdaterUserPrompt(loaded, { recentStory, memo, currentTime, ...promptOpts })}`;
    return `CORRECTION PASS ${attempt}
Your previous map update was rejected. Return a complete corrected JSON object, not a patch.

VALIDATION ERRORS
${formatFailure(errors)}

PREVIOUS OUTPUT EXCERPT (up to 1000 characters)
${priorOutput.slice(0, 1000)}${completeRejectedOperations(priorOutput, errors)}

${formatLocationSection(loaded, promptOpts)}
${partyRosterSection(memo)}
## CURRENT IN-WORLD TIME (AUTHORITATIVE)
${currentTime || 'Unknown'}

## CURRENT MAP
${formatDungeonMapForUpdater(loaded.context.document, promptOpts.inspectorPass ? '' : loaded.currentLocation)}
${formatBuildingPopulationBundle(populationTarget)}${text(promptOpts?.hydratedContext) ? `\n\n## HYDRATED CAMPAIGN CONTEXT\n${text(promptOpts.hydratedContext)}` : ''}

## RECENT STORY
${MAP_UPDATER_STORY_SCOPE}
${recentStory || '(No additional recent context.)'}
Output only the corrected JSON object.`;
}

function cadenceDue(settings, chatLength) {
    const lastLen = Number(settings.mapUpdaterLastRunChatLength) || 0;
    const runEvery = Math.max(1, Number(settings.mapUpdaterRunEvery) || 1);
    if (lastLen <= 0) return true;
    return (Number(chatLength) - lastLen) >= runEvery;
}

async function collectText(provider, request) {
    let output = '';
    let bytes = 0;
    for await (const event of provider.dispatch(request)) {
        if (event.type === 'delta' && event.text) {
            bytes += Buffer.byteLength(event.text, 'utf8');
            if (bytes > MAX_RESPONSE_BYTES) {
                throw new MultihogStateError('Map Updater output exceeds the response limit.', 'MAP_UPDATER_RESPONSE_TOO_LARGE', 502);
            }
            output += event.text;
        }
    }
    return output;
}

function completeSkip(repository, job, skipped, extra = {}) {
    return repository.completeJob({
        jobId: job.id, leaseToken: job.leaseToken, output: { changed: false, skipped, ...extra },
    });
}

const NO_STAMP_SKIPS = new Set(['no_active_map', 'no_such_map', 'location_mapping_off', 'disabled', 'not_due']);

function watermarkWrites(scheduler, map, chatLength, { stamp = true, mapOps = [] } = {}) {
    const writes = [];
    if (stamp) writes.push({ component: MULTIHOG_COMPONENTS.SCHEDULER, expectedRevision: scheduler.revision, operations: [
        { type: 'set', path: 'mapUpdaterLastRunChatLength', value: Number(chatLength) || 0 },
        { type: 'set', path: 'mapUpdaterLastRunAt', value: Date.now() },
    ] });
    if (mapOps.length) writes.push({ component: MULTIHOG_COMPONENTS.MAP, expectedRevision: map.revision, operations: mapOps });
    return writes;
}

async function runOccupancyPass({
    lore, job, run, provider, secrets, settings, messages,
    loadedContext, reportProgress, trigger = 'normal', deferWatermark = false, manual = null,
    forcedPopulationTarget = null, hydratedContext = '', hydratedHistory = '', signal,
    database = null, scopeId = null,
}) {
    if (loadedContext.skipped) return loadedContext;
    const loaded = { context: loadedContext, currentLocation: loadedContext.currentLocation };
    const exitPass = trigger === 'site_exit';
    const instruction = manual?.instruction || '';
    const inspectorPass = Boolean(manual && !loadedContext.isActiveSite);
    const populationTarget = exitPass || instruction || inspectorPass
        ? null
        : (forcedPopulationTarget || resolveBuildingPopulationTarget(loadedContext.document, loadedContext.currentLocation));
    const memo = text(settings.currentMemo);
    const recentStory = text(hydratedHistory) || recentStoryContext(messages, settings, {
        isManual: Boolean(manual), lookback: manual?.lookback ?? null,
        minLookbackTurns: populationTarget ? BUILDING_POPULATION_MIN_LOOKBACK_TURNS : null,
    });
    const currentTime = currentTimeFrom(settings, recentStory);
    const previousLocation = exitPass
        ? (resolvePreviousSiteOccupancyLocation(database, {
            chatId: run.chatId,
            scopeId: scopeId || settings.lorebookScopeId || run.chatId,
            siteId: loadedContext.entryId,
            excludeMessageId: run.assistantMessageId || null,
        }) || loadedContext.siteRoot)
        : '';
    const promptOpts = {
        exitPass,
        instruction, inspectorPass,
        hydratedContext,
        previousLocation,
    };
    const systemPrompt = selectMapUpdaterSystemPrompt(instruction, settings.mapUpdaterSystemPrompt || DEFAULT_MAP_UPDATER_SYSTEM_PROMPT);
    let prompt = composeMapUpdaterUserPrompt(loaded, {
        recentStory, memo, currentTime, populationTarget, ...promptOpts,
    });
    const profile = {
        ...asObject(run.profile),
        config: { ...asObject(run.profile?.config), stream: true },
    };
    let lastIssues = [];
    let lastOutput = '';
    for (let attempt = 0; attempt <= MAX_CORRECTION_ATTEMPTS; attempt++) {
        reportProgress(attempt ? 'updater-correction' : exitPass ? 'updater-exit' : 'updater-review');
        lastOutput = await collectText(provider, {
            purpose: MAP_UPDATER_JOB_KIND, runId: run.id, jobId: job.id,
            profile, secrets, signal, messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: withWorldInstructions(settings.useDdMmYyFormat ? normalizeCalendarDates(prompt) : prompt,
                    settings, loadedContext.entryId, 'updater') },
            ],
        });
        const parsed = parseMapArchitectResponse(lastOutput);
        if (!parsed.value) {
            lastIssues = [{ code: 'INVALID_JSON', path: '$', hint: parsed.error || 'No JSON object was found.' }];
            if (attempt < MAX_CORRECTION_ATTEMPTS) {
                prompt = correctionPrompt(loaded, recentStory, lastOutput, lastIssues, attempt + 1, memo, currentTime, populationTarget, promptOpts);
                continue;
            }
            break;
        }
        const partyIssues = rejectPartyMemberAssets(parsed.value, memo);
        const partyRemovalIssues = instruction ? [] : validatePartyMemberRemovalTransaction(parsed.value, loadedContext.document, memo);
        const populationIssues = validateBuildingPopulationTransaction(parsed.value, populationTarget);
        const exitIssues = exitPass && Array.isArray(parsed.value.operations)
            ? parsed.value.operations.flatMap((operation, index) => {
                const op = text(operation?.op).toUpperCase();
                return EXIT_PASS_FORBIDDEN_OPERATIONS.has(op) ? [{
                    code: 'EXIT_PASS_OPERATION_FORBIDDEN', path: `map.operations[${index}].op`, received: op,
                    hint: 'Site exit cleanup updates existing assets only. Do not add or restructure rooms, assets, areas, or connections on the departed map; destination changes belong to the destination map pass.',
                }] : [];
            }) : [];
        lastIssues = [...partyIssues, ...partyRemovalIssues, ...populationIssues, ...exitIssues];
        if (lastIssues.length) {
            if (attempt < MAX_CORRECTION_ATTEMPTS) {
                prompt = correctionPrompt(loaded, recentStory, lastOutput, lastIssues, attempt + 1, memo, currentTime, populationTarget, promptOpts);
                continue;
            }
            break;
        }
        if (isMapUpdaterNoop(parsed.value)) {
            return { ok: true, noop: true, siteRoot: loadedContext.siteRoot, stamp: !deferWatermark };
        }
        if (Array.isArray(parsed.value.operations)) {
            for (const operation of parsed.value.operations) {
                if (operation?.notEntered === true && text(operation.op).toUpperCase() === 'ADD_ASSET'
                    && text(operation.kind).toUpperCase() === 'BUILDING') {
                    // ADD_ASSET already initializes buildings as unentered.
                    delete operation.notEntered;
                }
            }
        }
        const committed = prepareDungeonMapTransaction({
            lore,
            context: loadedContext,
            transaction: parsed.value,
            currentTime,
            observationAllowed: !instruction && !inspectorPass && populationTarget?.phase !== 'intent',
            protectHostGateway: !manual,
            scopeId: String(settings.lorebookScopeId || run.chatId),
        });
        if (!committed.ok) {
            lastIssues = committed.errors || [{ code: 'MAP_COMMIT_FAILED', path: 'map', hint: 'Persistence rejected the transaction.' }];
            if (lastIssues.some(issue => issue.code === 'REVISION_CONFLICT')) {
                throw new MultihogStateError('The mapped book changed while the model was running.', 'REVISION_CONFLICT', 409);
            }
            if (attempt < MAX_CORRECTION_ATTEMPTS && committed.retryable !== false) {
                prompt = correctionPrompt(loaded, recentStory, lastOutput, lastIssues, attempt + 1, memo, currentTime, populationTarget, promptOpts);
                continue;
            }
            break;
        }
        return {
            ok: true, noop: false, siteRoot: loadedContext.siteRoot,
            operationId: committed.operationId, stamp: !deferWatermark,
            loreOperations: committed.operations || [], expectedBookRevisions: committed.expectedBookRevisions || {},
            siteId: loadedContext.entryId,
            threads: committed.alreadyApplied ? [] : threadsFromMapTransaction(parsed.value, {
                at: currentTime, createdAssets: committed.createdAssets || [],
                observationOnly: committed.observationOnly,
            }),
        };
    }
    throw new MultihogStateError(text(lastOutput)
        ? 'Map Updater returned an invalid transaction after correction.'
        : 'Map Updater returned no transaction after correction.',
    text(lastOutput) ? 'MAP_UPDATER_INVALID_TRANSACTION' : 'MAP_UPDATER_EMPTY_RESPONSE', 502, lastIssues);
}

/**
 * Runs a claimed post-turn Map Agent (Map Updater) job:
 * - Skips when mapping is off, cadence is not due, or the turn was a level-up interception.
 * - Classifies every normal turn into NO_OP, UPDATE_EXISTING, FILL_BUILDING, or CREATE_MAP.
 * - Isolates transient post-turn failures so chat state and future turns remain unblocked.
 */
export async function executeMapUpdaterJob({
    repository,
    chats,
    lore,
    job,
    provider,
    directories,
    readSecret,
    signal,
    hydrateContext = hydrateMapCreationContext,
}) {
    const run = getJobGenerationRun(repository, job);
    if (run.status === 'aborted') return { status: 'aborted' };
    const manual = run.mode === 'manual' ? run.promptSnapshot?.manualUpdater : null;
    if (run.mode === 'manual' && !manual?.scopeId) {
        throw new MultihogStateError('The queued manual Map Updater target is unavailable.', 'GENERATION_CONFIGURATION_REQUIRED', 409);
    }
    const manualTargeted = Boolean(manual?.siteId);
    const settings = mapUpdaterSettings(repository, run);
    const scheduler = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.SCHEDULER);
    const map = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.MAP);
    const tracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
    if (!manual && (settings.enabled === false || settings.mapUpdaterEnabled === false)) return completeSkip(repository, job, 'disabled');
    if (!isLocationMappingEnabled(settings)) return completeSkip(repository, job, 'location_mapping_off');
    if (!lore) return completeSkip(repository, job, 'no_active_map');

    const messages = chats?.getChat?.(run.chatId)?.messages || [];
    const assistantMsg = messages.find(message => message.message_id === run.assistantMessageId);
    const userMsg = messages.find(message => message.message_id === run.userMessageId);
    const isLevelUpInterception = Boolean(
        (tracker.value?.pendingLevelUp && Number.isInteger(tracker.value.pendingLevelUp.targetLevel))
        || assistantMsg?.extra?.multihogLevelUp
        || userMsg?.extra?.multihogLevelUp,
    );
    if (!manual && isLevelUpInterception) {
        return completeSkip(repository, job, 'level_up_intercepted');
    }

    const generationProfile = generationProfileFor(run, MAP_UPDATER_JOB_KIND);
    const agentRun = { ...run, profile: generationProfile };
    resolveProviderEndpoint(generationProfile);
    const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
    const chatLength = messages.length;
    const scopeId = String(manual?.scopeId || settings.lorebookScopeId || run.chatId);
    const currentContext = loadDungeonMapContext({ lore, chats, run, settings, siteId: manual?.siteId || '' });
    if (manualTargeted && currentContext.skipped) throw new MultihogStateError('The queued map is missing or outside its original scope.', 'MAP_SCOPE_CONFLICT', 409);
    const combatActive = isCombatMemoActive(tracker.value?.currentMemo);
    if (!manual && combatActive && currentContext.skipped) {
        return completeSkip(repository, job, 'combat_active_no_map');
    }
    const loadedSites = manualTargeted
        ? null
        : loadArchitectSites(lore, scopeId, settings.routerCampaignPrefix ? `${settings.routerCampaignPrefix}_Locations` : 'Locations');

    const currentRoot = currentContext.skipped ? '' : text(currentContext.siteRoot);
    const previousRoot = text(settings.mapUpdaterLastSiteRoot);
    let pendingExitRoot = manual ? '' : text(settings.mapUpdaterPendingExitRoot);
    const rootsDiffer = normalizeDungeonLabel(previousRoot) !== normalizeDungeonLabel(currentRoot);
    const mapOps = [];
    if (!manual && !pendingExitRoot && previousRoot && currentRoot && rootsDiffer) {
        pendingExitRoot = previousRoot;
        mapOps.push({ type: 'set', path: 'mapUpdaterPendingExitRoot', value: previousRoot });
    }
    const forceBuilding = Boolean(currentRoot && resolveBuildingPopulationTarget(currentContext.document, currentContext.currentLocation));
    const due = cadenceDue(settings, chatLength) || forceBuilding || Boolean(pendingExitRoot);
    if (!manual && !due) return completeSkip(repository, job, 'not_due');

    // Inspect both maps (and all scoped books in auto mode) before the first provider yield.
    const exitContext = pendingExitRoot ? loadDungeonMapContext({ lore, chats, run, settings, siteRoot: pendingExitRoot }) : null;
    const resumedPendingSite = Boolean(exitContext?.entryId && exitContext.entryId === currentContext.entryId);
    if (resumedPendingSite) mapOps.push({ type: 'set', path: 'mapUpdaterPendingExitRoot', value: '' });
    const expectedBookRevisions = manualTargeted
        ? Object.fromEntries([exitContext, currentContext]
            .filter(context => context && !context.skipped).map(context => [context.bookName, context.bookRevision]))
        : Object.fromEntries(Object.entries(loadedSites?.books || {}).map(([name, book]) => [name, book.revision]));
    let expectedScopeRevision = lore.getScopeState(scopeId).revision;
    // Only check components that map-updater actually writes/stamps. Unrelated State Tracker
    // updates (HP, XP, gold, quests) must not discard an in-flight map generation.
    const componentChecks = [[MULTIHOG_COMPONENTS.SCHEDULER, scheduler],
        [MULTIHOG_COMPONENTS.MAP, map]].map(([component, inspected]) => ({ component, expectedRevision: inspected.revision }));
    const reportProgress = (stage, detail = null) => repository.recordGenerationActivity({ job, source: MAP_UPDATER_JOB_KIND, stage, detail });
    let activeCreateSite = null;
    let activeCreateStage = 'create';

    try {
        if (manualTargeted) {
            const result = await runOccupancyPass({ lore, job, run: agentRun, provider, secrets, settings, messages,
                loadedContext: currentContext, manual, reportProgress, signal, database: repository.database, scopeId });
            const operations = result.loreOperations || [];
            if (operations.length) reportProgress('updater-save');
            return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
                componentChecks, loreChecks: { expectedScopeRevision, expectedBookRevisions },
                componentWrites: result.threads?.length ? [{ component: MULTIHOG_COMPONENTS.MAP, expectedRevision: map.revision,
                    operations: [{ type: 'set', path: 'mapEvolutionThreadsBySite', value: appendEvolutionThreads(
                        map.value.mapEvolutionThreadsBySite, manual.siteId, result.threads) }] }] : [],
                loreWrite: operations.length ? { operations, expectedScopeRevision, expectedBookRevisions } : null,
                loreRepository: lore, output: { ok: true, changed: operations.length > 0, noop: result.noop === true,
                    siteId: manual.siteId, siteRoot: currentContext.siteRoot } });
        }

        // Step 1: Stage A — Classify the finished turn with targeted LOC lore tree (no Stage B hydration).
        const assistantOccupancy = run.assistantMessageId
            ? readMessageOccupancy(repository.database, { messageId: run.assistantMessageId })
            : null;
        const currentLoc = resolveCommittedLocation(repository.database, {
            chatId: run.chatId,
            scopeId,
            ...(assistantOccupancy ? { occupancy: assistantOccupancy } : {}),
        });
        const previousOccupancy = readPreviousChatOccupancy(repository.database, run.chatId, {
            beforeMessageId: run.assistantMessageId || null,
        });
        const previousLoc = resolveCommittedLocation(repository.database, {
            chatId: run.chatId,
            scopeId,
            occupancy: previousOccupancy,
        });
        const turnInfo = extractTurnFootersAndMessages(messages, {
            userMessageId: run.userMessageId,
            assistantMessageId: run.assistantMessageId,
            currentLocation: currentLoc.locationText,
            previousLocation: previousLoc.locationText,
        });
        const openCountryFooter = currentLoc.isOpenCountry;
        if (!manual && openCountryFooter && !pendingExitRoot) {
            return completeSkip(repository, job, 'open_country_no_map');
        }
        reportProgress('updater-classify');
        const catalog = typeof lore.catalog === 'function' ? lore.catalog({ scopeId }) : [];
        const stageALocTree = resolveStageALocationLoreTree({
            lore,
            scopeId,
            catalog,
            currentLocation: turnInfo.currentFooter,
            mappedSites: loadedSites.sites,
        });
        const mappedSitesManifest = buildMappedSitesInjection(loadedSites.sites, { forMapAgent: true });
        const activeDungeonReality = currentContext.skipped
            ? ''
            : formatDungeonMapForUpdater(currentContext.document, currentContext.currentLocation);
        const detectedBuildingTarget = currentContext.skipped
            ? null
            : resolveBuildingPopulationTarget(currentContext.document, currentContext.currentLocation);
        const classifierPrompt = composeMapAgentClassifierUserPrompt({
            playerMessage: turnInfo.playerMessage,
            narratorMessage: turnInfo.narratorMessage,
            recentTurns: turnInfo.recentTurns,
            previousFooter: turnInfo.previousFooter,
            currentFooter: turnInfo.currentFooter,
            locationLoreContext: stageALocTree?.formatted || '',
            mappedSitesManifest,
            activeDungeonReality,
            buildingPopulationTarget: detectedBuildingTarget,
            manualInstruction: manual?.instruction || '',
        });
        const classifierProfile = {
            ...asObject(agentRun.profile),
            config: { ...asObject(agentRun.profile?.config), stream: true },
        };
        let classifierRaw = '';
        let classification = null;
        for (let attempt = 0; attempt <= MAX_CORRECTION_ATTEMPTS; attempt++) {
            const priorClassifierError = attempt > 0
                ? { message: classification?.error || 'Return one valid Stage A JSON classification object.' }
                : (job.error?.code === 'MAP_AGENT_INVALID_CLASSIFICATION' ? job.error : null);
            classifierRaw = await collectText(provider, {
                purpose: `${MAP_UPDATER_JOB_KIND}:classify`,
                runId: run.id,
                jobId: job.id,
                profile: classifierProfile,
                secrets,
                signal,
                messages: [
                    { role: 'system', content: text(settings.mapAgentClassifierSystemPrompt) || DEFAULT_MAP_AGENT_CLASSIFIER_SYSTEM_PROMPT },
                    { role: 'user', content: classifierPrompt },
                    ...modelCorrection(priorClassifierError),
                ],
            });
            classification = parseMapAgentClassification(classifierRaw);
            if (!manual && !combatActive && !openCountryFooter && classification.action === MAP_AGENT_ACTIONS.CREATE_MAP) {
                const parent = classification.create.attachTo?.site;
                const hostId = parent
                    ? Object.values(loadedSites.sites).find(site => dungeonSiteRootsMatch(site.siteRoot, parent))?.entryId
                    : currentContext.entryId;
                const sibling = unreviewedSiblingMap(loadedSites.sites, hostId || currentContext.entryId, classification);
                if (sibling) {
                    const error = `Compare "${classification.create.site}" against "${sibling.siteRoot}". A changed title or approach does not establish a separate place. Return NO_OP if uncertain or the same place. Otherwise include top-level distinctFrom with site (exact existing path) and evidence (established physical distinction). Use an array for multiple matches.`;
                    classification = attempt < MAX_CORRECTION_ATTEMPTS
                        ? { ok: false, error }
                        : { ok: true, action: MAP_AGENT_ACTIONS.NO_OP, reason: `Unresolved possible duplicate of ${sibling.siteRoot}.` };
                }
            }
            if (classification.ok) break;
            if (attempt < MAX_CORRECTION_ATTEMPTS) reportProgress('updater-correction');
        }
        if (!classification.ok) {
            throw new MultihogStateError(
                classification.error || 'Map Agent classifier returned invalid output.',
                'MAP_AGENT_INVALID_CLASSIFICATION',
                502,
            );
        }

        const hasExistingBooks = Object.keys(expectedBookRevisions).length > 0;
        const noopLoreChecks = hasExistingBooks ? { expectedScopeRevision, expectedBookRevisions } : null;

        // Step 2: Action routing
        if (classification.action === MAP_AGENT_ACTIONS.NO_OP) {
            if (pendingExitRoot && !resumedPendingSite && exitContext && !exitContext.skipped) {
                const exitResult = await runOccupancyPass({
                    lore, job, run: agentRun, provider, secrets, settings, messages,
                    loadedContext: exitContext, trigger: 'site_exit', deferWatermark: false, reportProgress, signal,
                });
                const operations = exitResult.loreOperations || [];
                if (operations.length) {
                    mapOps.push({ type: 'set', path: 'mapUpdaterPendingExitRoot', value: '' });
                    if (currentRoot) mapOps.push({ type: 'set', path: 'mapUpdaterLastSiteRoot', value: currentRoot });
                    if (exitResult.threads?.length) {
                        mapOps.push({
                            type: 'set',
                            path: 'mapEvolutionThreadsBySite',
                            value: appendEvolutionThreads(map.value.mapEvolutionThreadsBySite, exitResult.siteId, exitResult.threads),
                        });
                    }
                    reportProgress('updater-save');
                    return repository.completeJob({
                        jobId: job.id,
                        leaseToken: job.leaseToken,
                        componentWrites: watermarkWrites(scheduler, map, chatLength, { stamp: true, mapOps }),
                        loreWrite: { operations, expectedScopeRevision, expectedBookRevisions: exitResult.expectedBookRevisions || {} },
                        loreRepository: lore,
                        componentChecks,
                        loreChecks: { expectedScopeRevision, expectedBookRevisions },
                        output: {
                            ok: true,
                            changed: true,
                            noop: false,
                            action: MAP_AGENT_ACTIONS.NO_OP,
                            reason: classification.reason,
                            siteRoot: currentRoot,
                        },
                    });
                }
            }
            return repository.completeJob({
                jobId: job.id,
                leaseToken: job.leaseToken,
                componentChecks,
                loreChecks: noopLoreChecks,
                output: {
                    ok: true,
                    changed: false,
                    noop: true,
                    action: MAP_AGENT_ACTIONS.NO_OP,
                    reason: classification.reason,
                    siteRoot: currentRoot,
                },
            });
        }

        if (classification.action === MAP_AGENT_ACTIONS.CREATE_MAP) {
            if (!manual && openCountryFooter) {
                return repository.completeJob({
                    jobId: job.id,
                    leaseToken: job.leaseToken,
                    componentChecks,
                    loreChecks: noopLoreChecks,
                    output: {
                        ok: true,
                        changed: false,
                        noop: true,
                        action: MAP_AGENT_ACTIONS.NO_OP,
                        skipped: 'open_country_create_disabled',
                        reason: 'Map creation is disabled while the Location footer is in [OPEN] open country.',
                    },
                });
            }
            if (!manual && combatActive) {
                return repository.completeJob({
                    jobId: job.id,
                    leaseToken: job.leaseToken,
                    componentChecks,
                    loreChecks: noopLoreChecks,
                    output: {
                        ok: true,
                        changed: false,
                        noop: true,
                        action: MAP_AGENT_ACTIONS.NO_OP,
                        skipped: 'combat_active_create_disabled',
                        reason: 'Map creation is disabled during active combat.',
                    },
                });
            }
            const createArgs = classification.create;
            const enclosingParent = stageALocTree?.enclosingParent || null;
            const isParentPromotedMatch = Boolean(
                enclosingParent
                && enclosingParent.mapStatus === 'UNMAPPED'
                && !createArgs.attachTo
                && (
                    createArgs.parentPromoted === true
                    || (createArgs.targetEntryId && createArgs.targetEntryId === enclosingParent.id)
                    || dungeonSiteRootsMatch(createArgs.site, enclosingParent.label)
                    || (locationTitleBaseName(enclosingParent.label)
                        && dungeonSiteRootsMatch(createArgs.site, locationTitleBaseName(enclosingParent.label)))
                ),
            );
            const effectiveCreateArgs = isParentPromotedMatch
                ? {
                    ...createArgs,
                    site: enclosingParent.label,
                    targetEntryId: enclosingParent.id,
                    parentPromoted: true,
                }
                : createArgs;
            const parentPromotion = isParentPromotedMatch
                ? {
                    entryId: enclosingParent.id,
                    label: enclosingParent.label,
                    currentSubLocation: enclosingParent.currentSubLocation,
                    leafSegment: enclosingParent.leafSegment,
                    childLocations: (enclosingParent.children || []).map(child => child.label).filter(Boolean),
                }
                : null;

            let hostPreview = null;
            try {
                hostPreview = resolveHostedCreationContext(loadedSites, turnInfo.currentFooter, {
                    ...effectiveCreateArgs,
                    briefDescription: effectiveCreateArgs.brief_description,
                    attachTo: normalizeMapAttachment(effectiveCreateArgs.attachTo),
                });
            } catch {
                hostPreview = null;
            }
            const failureKey = creationFailureKey(effectiveCreateArgs, hostPreview);
            const hasFailureRecord = Boolean(failureKey && getCreationFailure(map.value.mapCreationFailuresBySite, failureKey));
            const clearFailureWrite = () => (hasFailureRecord ? [{
                component: MULTIHOG_COMPONENTS.MAP,
                expectedRevision: map.revision,
                operations: [{ type: 'set', path: 'mapCreationFailuresBySite', value: withoutCreationFailure(map.value.mapCreationFailuresBySite, failureKey) }],
            }] : []);
            const duplicate = findDuplicateMappedSite(loadedSites.sites, effectiveCreateArgs, hostPreview);
            if (duplicate) {
                return repository.completeJob({
                    jobId: job.id,
                    leaseToken: job.leaseToken,
                    componentChecks,
                    componentWrites: clearFailureWrite(),
                    loreChecks: noopLoreChecks,
                    output: {
                        ok: true,
                        changed: false,
                        noop: true,
                        action: MAP_AGENT_ACTIONS.NO_OP,
                        duplicatePrevented: true,
                        existingSite: duplicate.siteRoot,
                        reason: classification.reason,
                    },
                });
            }

            const existingFailure = !manual && failureKey
                ? getCreationFailure(map.value.mapCreationFailuresBySite, failureKey)
                : null;
            if (!manual && existingFailure?.paused) {
                return repository.completeJob({
                    jobId: job.id,
                    leaseToken: job.leaseToken,
                    componentChecks,
                    loreChecks: noopLoreChecks,
                    output: {
                        ok: true,
                        changed: false,
                        noop: true,
                        action: MAP_AGENT_ACTIONS.NO_OP,
                        skipped: 'create_map_retry_limit',
                        paused: true,
                        siteRoot: effectiveCreateArgs.site,
                        failedAttempts: existingFailure.attempts,
                        maxAttempts: MAX_AUTO_CREATE_ATTEMPTS,
                        error: {
                            code: existingFailure.code,
                            message: existingFailure.message,
                        },
                    },
                });
            }

            activeCreateSite = !manual && failureKey ? { key: failureKey, site: effectiveCreateArgs.site } : null;
            activeCreateStage = 'create';

            reportProgress('updater-hydrate');
            const hydrated = hydrateContext({
                lore,
                settings,
                messages,
                scopeId,
                action: MAP_AGENT_ACTIONS.CREATE_MAP,
                targetSite: effectiveCreateArgs.site,
                parentSite: effectiveCreateArgs.attachTo?.site || currentRoot,
                attachTo: effectiveCreateArgs.attachTo,
                include: effectiveCreateArgs.include,
                loadedSites,
                currentLocation: turnInfo.currentFooter,
                stageALocTree,
                parentPromotion,
            });

            const reportArchitectProgress = (stage, detail = null) => repository.recordGenerationActivity({ job, source: 'map-architect', stage, detail });
            reportProgress('updater-create');
            let resolvedCreateArgs = effectiveCreateArgs;
            if (effectiveCreateArgs.needsBrief) {
                activeCreateStage = 'brief';
                reportArchitectProgress('brief');
                resolvedCreateArgs = await synthesizePostTurnCreateBrief({
                    createSpec: effectiveCreateArgs,
                    hydrated,
                    turnInfo,
                    parentPromotion,
                    manualInstruction: manual?.instruction || '',
                    priorFailure: existingFailure && ['brief', 'save'].includes(existingFailure.stage) ? existingFailure : null,
                    provider,
                    directories,
                    readSecret,
                    run,
                    job,
                    signal,
                });
            }

            activeCreateStage = 'create';
            const basePrompt = manual?.instruction && !effectiveCreateArgs.needsBrief
                ? `${resolvedCreateArgs.prompt}\n\nDirect user instruction: ${manual.instruction}`
                : resolvedCreateArgs.prompt;
            const groundedArgs = {
                ...resolvedCreateArgs,
                ...(effectiveCreateArgs.targetEntryId ? { targetEntryId: effectiveCreateArgs.targetEntryId } : {}),
                prompt: buildLockedTurn1CanonPrompt(basePrompt, {
                    playerMessage: turnInfo.playerMessage,
                    narratorMessage: turnInfo.narratorMessage,
                    currentFooter: turnInfo.currentFooter,
                    kind: resolvedCreateArgs.kind,
                    site: resolvedCreateArgs.site,
                    entrance: resolvedCreateArgs.entrance,
                    parentPromotion,
                }),
            };
            const plan = await preparePostTurnAreaMap(groundedArgs, {
                expectedGeography: { expectedScopeRevision, expectedBookRevisions },
                geographyCommitted: source => {
                    expectedScopeRevision = source.revision;
                    if (noopLoreChecks) noopLoreChecks.expectedScopeRevision = source.revision;
                    for (const book of source.books) expectedBookRevisions[book.name] = book.revision;
                },
                repository,
                chats,
                lore,
                provider,
                directories,
                readSecret,
                run,
                job,
                signal,
                reportProgress: reportArchitectProgress,
                activeEntry: true,
                playerMessage: turnInfo.playerMessage,
                narratorMessage: turnInfo.narratorMessage,
                hydratedStory: hydrated?.recentHistory || '',
                referenceContext: hydrated?.formattedReferenceContext || '',
                targetEntryId: effectiveCreateArgs.targetEntryId || '',
                parentPromotion,
                priorFailure: existingFailure && existingFailure.stage !== 'brief' ? existingFailure : null,
            });
            if (!plan?.loreWrite) {
                activeCreateSite = null;
                return repository.completeJob({
                    jobId: job.id,
                    leaseToken: job.leaseToken,
                    componentChecks,
                    componentWrites: clearFailureWrite(),
                    loreChecks: noopLoreChecks,
                    output: {
                        ok: true,
                        changed: false,
                        noop: true,
                        action: MAP_AGENT_ACTIONS.NO_OP,
                        duplicatePrevented: true,
                        existingSite: plan?.document?.site || resolvedCreateArgs.site,
                    },
                });
            }

            const absorbedExit = Boolean(exitContext && Array.isArray(resolvedCreateArgs.include)
                && resolvedCreateArgs.include.some(name => dungeonSiteRootsMatch(name, exitContext.siteRoot)));
            let exitResult = null;
            if (pendingExitRoot && !resumedPendingSite && !absorbedExit && exitContext && !exitContext.skipped) {
                const savedCreateSite = activeCreateSite;
                activeCreateSite = null;
                activeCreateStage = 'exit';
                exitResult = await runOccupancyPass({
                    lore, job, run: agentRun, provider, secrets, settings, messages,
                    loadedContext: exitContext, trigger: 'site_exit', deferWatermark: true, reportProgress, signal,
                });
                activeCreateSite = savedCreateSite;
            }

            const combinedOperations = [
                ...plan.loreWrite.operations,
                ...(exitResult?.loreOperations || []),
            ];
            const combinedBookRevisions = {
                ...plan.loreWrite.expectedBookRevisions,
                ...(exitResult?.expectedBookRevisions || {}),
            };
            mapOps.push({ type: 'set', path: 'mapUpdaterPendingExitRoot', value: '' });
            mapOps.push({ type: 'set', path: 'mapUpdaterLastSiteRoot', value: plan.document.site });
            if (hasFailureRecord) {
                mapOps.push({
                    type: 'set',
                    path: 'mapCreationFailuresBySite',
                    value: withoutCreationFailure(map.value.mapCreationFailuresBySite, failureKey),
                });
            }
            if (exitResult?.threads?.length) {
                mapOps.push({
                    type: 'set',
                    path: 'mapEvolutionThreadsBySite',
                    value: appendEvolutionThreads(map.value.mapEvolutionThreadsBySite, exitResult.siteId, exitResult.threads),
                });
            }
            const componentWrites = watermarkWrites(scheduler, map, chatLength, { stamp: !manual, mapOps });
            activeCreateStage = 'save';
            reportProgress('updater-save');
            return repository.completeJob({
                jobId: job.id,
                leaseToken: job.leaseToken,
                componentWrites,
                loreWrite: {
                    operations: combinedOperations,
                    expectedScopeRevision,
                    expectedBookRevisions: combinedBookRevisions,
                    ...(plan.loreWrite.scopeState ? { scopeState: plan.loreWrite.scopeState } : {}),
                },
                loreRepository: lore,
                componentChecks,
                loreChecks: { expectedScopeRevision, expectedBookRevisions },
                output: {
                    ok: true,
                    changed: true,
                    noop: false,
                    action: MAP_AGENT_ACTIONS.CREATE_MAP,
                    createdMap: plan.created,
                    siteRoot: plan.document.site,
                },
            });
        }

        // UPDATE_EXISTING or FILL_BUILDING
        let targetContext = currentContext;
        if (targetContext.skipped && classification.site) {
            targetContext = loadDungeonMapContext({ lore, chats, run, settings, siteRoot: classification.site });
        }
        if (targetContext.skipped) {
            return repository.completeJob({
                jobId: job.id,
                leaseToken: job.leaseToken,
                componentChecks,
                loreChecks: noopLoreChecks,
                output: {
                    ok: true,
                    changed: false,
                    noop: true,
                    action: MAP_AGENT_ACTIONS.NO_OP,
                    skipped: targetContext.skipped,
                    siteRoot: currentRoot,
                },
            });
        }

        const isFillBuilding = classification.action === MAP_AGENT_ACTIONS.FILL_BUILDING;
        const forcedPopulationTarget = isFillBuilding
            ? resolveClassifierBuildingTarget(targetContext.document, targetContext.currentLocation, classification.building)
            : null;
        let hydratedBuildingDossier = null;
        if (isFillBuilding) {
            reportProgress('updater-hydrate');
            hydratedBuildingDossier = hydrateContext({
                lore,
                settings,
                messages,
                scopeId,
                action: MAP_AGENT_ACTIONS.FILL_BUILDING,
                includeHidden: Boolean(settings.routerIncludeHidden),
                preserveUnchosenOptions: true,
                targetSite: forcedPopulationTarget?.building?.name
                    || forcedPopulationTarget?.untrackedName
                    || classification.building,
                parentSite: targetContext.siteRoot,
                buildingTarget: forcedPopulationTarget,
                loadedSites,
                currentLocation: targetContext.currentLocation || turnInfo.currentFooter,
                stageALocTree,
            });
        }
        const targetRoot = text(targetContext.siteRoot);
        const exitSameAsTarget = Boolean(exitContext?.entryId && exitContext.entryId === targetContext.entryId);
        let exitResult = null;
        if (pendingExitRoot && !resumedPendingSite && !exitSameAsTarget && exitContext && !exitContext.skipped) {
            exitResult = await runOccupancyPass({
                lore, job, run: agentRun, provider, secrets, settings, messages,
                loadedContext: exitContext, trigger: 'site_exit', deferWatermark: true, reportProgress, signal,
                database: repository.database, scopeId,
            });
            mapOps.push({ type: 'set', path: 'mapUpdaterPendingExitRoot', value: '' });
            if (targetRoot) mapOps.push({ type: 'set', path: 'mapUpdaterLastSiteRoot', value: targetRoot });
        } else if (targetRoot && normalizeDungeonLabel(previousRoot) !== normalizeDungeonLabel(targetRoot)) {
            mapOps.push({ type: 'set', path: 'mapUpdaterLastSiteRoot', value: targetRoot });
        }

        const occupancy = await runOccupancyPass({
            lore, job, run: agentRun, provider, secrets, settings, messages,
            loadedContext: targetContext, reportProgress, forcedPopulationTarget,
            hydratedContext: hydratedBuildingDossier?.formattedReferenceContext || '',
            hydratedHistory: hydratedBuildingDossier?.recentHistory || '',
            signal, database: repository.database, scopeId,
        });
        if (occupancy.siteRoot) mapOps.push({ type: 'set', path: 'mapUpdaterLastSiteRoot', value: occupancy.siteRoot });

        const passes = [exitResult, occupancy].filter(Boolean);
        const operations = passes.flatMap(pass => pass.loreOperations || []);
        if (passes.some(pass => pass.threads?.length)) {
            const threads = passes.reduce((value, pass) => pass.threads?.length
                ? appendEvolutionThreads(value, pass.siteId, pass.threads) : value, map.value.mapEvolutionThreadsBySite);
            mapOps.push({ type: 'set', path: 'mapEvolutionThreadsBySite', value: threads });
        }
        const stamp = !manual && occupancy.stamp !== false && !NO_STAMP_SKIPS.has(String(occupancy.skipped || ''));
        const componentWrites = watermarkWrites(scheduler, map, chatLength, { stamp, mapOps });
        const loreWrite = operations.length ? { operations, expectedScopeRevision,
            expectedBookRevisions: Object.assign({}, ...passes.map(pass => pass.expectedBookRevisions || {})) } : null;
        if (loreWrite) reportProgress('updater-save');
        return repository.completeJob({
            jobId: job.id, leaseToken: job.leaseToken, componentWrites, loreWrite, loreRepository: lore,
            componentChecks, loreChecks: { expectedScopeRevision, expectedBookRevisions },
            output: {
                changed: operations.length > 0,
                ok: occupancy.ok !== false,
                noop: occupancy.noop === true,
                action: classification.action,
                skipped: occupancy.skipped || null,
                siteRoot: occupancy.siteRoot || targetRoot,
                exit: exitResult ? Object.fromEntries(Object.entries(exitResult).filter(([key]) => !['loreOperations', 'expectedBookRevisions', 'threads'].includes(key))) : null,
            },
        });
    } catch (error) {
        if (signal?.aborted || error?.code === 'REVISION_CONFLICT' || error?.code === 'MAP_SITE_AMBIGUOUS') {
            throw error;
        }
        const safeMessage = cleanMapAgentErrorMessage(redactSecrets(String(error?.message || error || 'Map Agent error'), secrets))
            || 'Map Agent error';
        const failureStage = text(error?.mapStage || (activeCreateSite ? activeCreateStage : ''));
        const safeCode = (error instanceof MultihogStateError && SAFE_ERROR_CODE_PATTERN.test(error.code))
            ? error.code
            : (SAFE_ERROR_CODE_PATTERN.test(String(error?.mapCode || ''))
                ? String(error.mapCode)
                : (activeCreateSite
                    ? (failureStage === 'save' ? 'MAP_ARCHITECT_SAVE_FAILED' : 'MAP_ARCHITECT_FAILED')
                    : 'MAP_AGENT_TRANSIENT_FAILURE'));
        if (!manual) {
            if (process.env.NODE_ENV !== 'test') {
                console.warn(`[Multihog Map Agent] Failure on job ${job.id} (${safeCode}${failureStage ? `, stage=${failureStage}` : ''}): ${safeMessage}`);
            }
            if (activeCreateSite) {
                const freshMap = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.MAP);
                const nextFailures = recordCreationFailure(freshMap.value.mapCreationFailuresBySite, activeCreateSite, {
                    code: safeCode,
                    stage: failureStage || 'create',
                    message: safeMessage,
                });
                const failureRecord = nextFailures[activeCreateSite.key];
                const activityDetail = failureRecord.paused
                    ? `${activeCreateSite.site} (${failureRecord.attempts}/${MAX_AUTO_CREATE_ATTEMPTS}): ${safeMessage}`
                    : `${activeCreateSite.site} (${failureRecord.attempts}/${MAX_AUTO_CREATE_ATTEMPTS}, will retry): ${safeMessage}`;
                reportProgress(failureRecord.paused ? 'updater-create-paused' : 'updater-failed', activityDetail);
                const output = {
                    ok: false,
                    changed: false,
                    action: 'ERROR',
                    stage: failureRecord.stage,
                    siteRoot: activeCreateSite.site,
                    failedAttempts: failureRecord.attempts,
                    maxAttempts: MAX_AUTO_CREATE_ATTEMPTS,
                    paused: failureRecord.paused,
                    error: { code: safeCode, message: safeMessage },
                };
                try {
                    return repository.completeJob({
                        jobId: job.id,
                        leaseToken: job.leaseToken,
                        componentWrites: [{
                            component: MULTIHOG_COMPONENTS.MAP,
                            expectedRevision: freshMap.revision,
                            operations: [{ type: 'set', path: 'mapCreationFailuresBySite', value: nextFailures }],
                        }],
                        output,
                    });
                } catch (writeError) {
                    if (writeError?.code !== 'REVISION_CONFLICT') throw writeError;
                    return repository.completeJob({
                        jobId: job.id,
                        leaseToken: job.leaseToken,
                        output,
                    });
                }
            }
            reportProgress('updater-failed', safeMessage);
            return repository.completeJob({
                jobId: job.id,
                leaseToken: job.leaseToken,
                output: {
                    ok: false,
                    changed: false,
                    action: 'ERROR',
                    error: { code: safeCode, message: safeMessage },
                },
            });
        }
        if (error.code && error.code !== 'PROVIDER_DISPATCH_FAILED') throw error;
        throw new MultihogStateError(
            safeMessage,
            error.code || 'PROVIDER_DISPATCH_FAILED',
            error.status || 502,
            redactSecrets(error.details, secrets),
        );
    }
}
