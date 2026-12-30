import { ensureMapLocation } from './world-map.js';
import { SPATIAL_ARCHITECT } from '../../public/scripts/multihog/spatial-prompts.js';
import { withWorldInstructions } from './world-instructions.js';
import { generationSettings } from './generation-settings.js';
/**
 * Server-owned CreateAreaMap: topology + assets via provider-dispatch, then
 * persist into the Locations book. Does not import router.js or llm-client.js.
 */

import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { isLocationMappingEnabled, isWorldMapsEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import {
    canonicalizeReciprocalConnectionDetails,
    dungeonSiteRootsMatch,
    formatDungeonMapForNarrator,
    getDungeonMessageText,
    getLocationLeaf,
    normalizeMapSiteKind,
    normalizeMapSiteThreat,
    locationContainsSiteRoot,
    defaultMapSiteThreat,
    parseDungeonMapDocument,
    pickActiveSiteForLocation,
    splitLocationSegments,
    stripCapturedDungeonMapsFromPrompt,
    validateDungeonMapArchitecture,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';
import {
    DEFAULT_MAP_ARCHITECT_SYSTEM_PROMPT,
    DEFAULT_MAP_ARCHITECT_TOPOLOGY_SYSTEM_PROMPT,
} from '../../public/scripts/extensions/multihog/map-architect-prompt.js';
import { parseMapArchitectResponse } from '../../public/scripts/extensions/multihog/map-architect-parser.js';
import { normalizeMapAttachment, resolveHostedCreationContext } from '../../public/scripts/extensions/multihog/map-hosting-context.js';
import { extractCurrentTimeStr } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { loadArchitectSites, prepareArchitectMap, resolveArchitectResult } from './map-architect-persist.js';
import { commitNarratorTool } from './narrator-tool-store.js';
import { resolveArchitectInclusions, architectInclusionPrompt, architectInclusionErrors } from './map-architect-inclusions.js';
import { NARRATOR_LEASE_MS } from './narrator-executor.js';
import { redactSecrets, resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { collectModelText } from './model-text.js';
import { MultihogStateError } from './errors.js';
import { getJobGenerationRun } from './derived-rebuild.js';
import { architectReferenceContext, inferArchitectBrief } from './map-architect-brief.js';
import {
    buildLockedTurn1CanonPrompt,
    findDuplicateMappedSite,
} from '../../public/scripts/extensions/multihog/map-agent-classifier.js';

export const CREATE_AREA_MAP_TOOL_NAME = 'CreateAreaMap';
const MAX_CORRECTION_ATTEMPTS = 2;

const CREATE_AREA_MAP_PARAMETERS = Object.freeze({
    type: 'object',
    additionalProperties: false,
    properties: {
        site: { type: 'string', description: 'Name of the map being created. Reuse the exact established site name, even if already inside. Invent a name only for an unnamed site. On entry, copy this exact name into the footer. Never translate an already-mapped name.' },
        entrance: { type: 'string', description: 'Exact first area inside the new map: a gate, threshold, landing, door, square, or docks. Never translate it. Explicit offsite attachment leaves it UNREVEALED; active-location creation marks it VISITED.' },
        kind: { type: 'string', enum: ['DUNGEON', 'SETTLEMENT', 'INTERIOR'], description: 'DUNGEON = indoor or outdoor exploration site. INTERIOR = significant lower-risk multi-room site. SETTLEMENT = city/town/village district-scale graph.' },
        scale: { type: 'string', enum: ['SMALL', 'MEDIUM', 'LARGE'], description: 'Geographic size, not danger. DUNGEON: SMALL 4-7 rooms, MEDIUM 7-12, LARGE 12-20. SETTLEMENT: SMALL 4-7 districts, MEDIUM 6-10, LARGE 8-14.' },
        threat: { type: 'string', enum: ['NONE', 'LOW', 'MODERATE', 'HIGH', 'DEADLY'], description: 'Site danger for occupancy and trap density. NONE forbids invented active danger. Independent of party level and scale.' },
        prompt: { type: 'string', description: 'Complete private map-generation guidance: purpose/history, topology, expected inhabitants or danger, tone, and anything that must not be contradicted. This can be detailed. Prompt facts do not by themselves grant player knowledge.' },
        brief_description: { type: 'string', description: 'Brief current description of the site (1–2 sentences: what it is, notable features, typical atmosphere). Stored as the Location CORE General field, and as parent SUBDUNGEON/SUBINTERIOR gateway detail. Do not copy the full prompt.' },
        attachTo: {
            type: ['object', 'null'],
            additionalProperties: false,
            description: 'Use null for every SETTLEMENT, standalone map, or active-cell shorthand. Only nested DUNGEON and INTERIOR maps can specify a parent.',
            properties: {
                site: { type: 'string', description: 'Exact canonical name/path of the existing parent map being edited.' },
                cell: { type: 'string', description: 'Exact existing AREA name on the parent map that receives the new map gateway. No BUILDING or asset is required.' },
            },
            required: ['site', 'cell'],
        },
        include: { type: 'array', items: { type: 'string' }, description: 'Use [] unless creating a SETTLEMENT that absorbs existing peers. Exact existing mapped DUNGEON/INTERIOR names to absorb as SUBDUNGEON/SUBINTERIOR peers.' },
    },
    required: ['site', 'entrance', 'kind', 'scale', 'threat', 'prompt', 'brief_description', 'attachTo', 'include'],
});

const CREATE_AREA_MAP_DESCRIPTION = 'Create and save one private objective map. LOC IDs alone never establish a map. Skip single-room stops. Favor DUNGEON when persistent spatial choices could support RPG mechanics such as stealth, scouting, hazards or retreat. Map the smallest coherent site, such as a hostile forest within a region. Keep individual landmarks as areas. If play spans connected rooms of an unmapped site, call before narration even when already inside. Use INTERIOR for peaceful multi-room play. You are also a soft map editor: a map may be created and attached from anywhere, without moving the player and without first creating a BUILDING. For every SETTLEMENT or standalone map, set attachTo to null. For a nested map, set attachTo.site to the exact existing parent map and attachTo.cell to the exact parent AREA that receives the gateway. site names the new child map; attachTo.cell names where it belongs, so similar names such as Cellar Crypt and Cellar Crypt Dungeon remain different. Example: site="Cellar Crypt Dungeon", attachTo={site:"Malarkey Monument", cell:"Cellar Crypt"}. Request only DUNGEON, INTERIOR, or SETTLEMENT; runtime creates/promotes the appropriate SUB* gateway, canonical path, host metadata, and inactive-parent edit. Explicit attachTo never changes the Location footer or implies entry. Nesting is limited to three mapped levels. If attachTo is null while a mapped site is active, runtime may use the active cell as shorthand. Never create placeholder structures, move the party merely to authorize creation, map OBJECT props/vast regions/ordinary transit routes/districts, or call again after success. include[] remains creation-only for a new SETTLEMENT that absorbs exact standalone DUNGEON/INTERIOR peers.';

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
    return String(value || '').trim();
}

function architectSettings(repository, run) {
    return generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
    ]);
}

function mapArchitectFailure(message, { code = 'MAP_ARCHITECT_FAILED', stage = 'create' } = {}) {
    const error = new Error(`[MAP_ARCHITECT_ERROR — PRIVATE]\n${message}\nDo not call CreateAreaMap again in this turn. Preserve the established fiction and retry only after a later player turn.\n[/MAP_ARCHITECT_ERROR]`);
    error.mapCode = code;
    error.mapStage = stage;
    return error;
}

function formatPriorFailureSection(priorFailure, allowedStages = []) {
    if (!priorFailure?.message) return '';
    if (allowedStages.length && priorFailure.stage && !allowedStages.includes(priorFailure.stage)) return '';
    const attempts = Number.isInteger(priorFailure.attempts) && priorFailure.attempts > 0
        ? ` (failed attempts so far: ${priorFailure.attempts})`
        : '';
    const stage = priorFailure.stage ? ` stage="${priorFailure.stage}"` : '';
    const code = priorFailure.code ? ` code="${priorFailure.code}"` : '';
    return `\n\nPREVIOUS ATTEMPT FAILED${attempts}${stage}${code}\n${String(priorFailure.message).slice(0, 600)}\nFix the issue above in this complete output. Do not repeat the same error.`;
}

function wrapFailure(error) {
    const message = String(error?.message || error || 'Unknown failure');
    if (message.includes('MAP_ARCHITECT_ERROR') || message.includes('MAP_ARCHITECT_ATTACHMENT_ERROR')) return message;
    return mapArchitectFailure(message).message;
}

function kindBrief(kind) {
    if (kind === 'SETTLEMENT') return 'SETTLEMENT = the city/town/village as a whole, district-scale; ordinary structures are BUILDING assets, while zero to two strongly justified future peer sites may organically be SUBDUNGEON/SUBINTERIOR assets.';
    if (kind === 'INTERIOR') return 'INTERIOR = a significant low-risk multi-room site with a stable room graph.';
    return 'DUNGEON = a local exploration site. Populate rooms or outdoor areas fully.';
}

function topologyKindBrief(kind) {
    if (kind === 'SETTLEMENT') return 'SETTLEMENT = the city, town, village, or camp as a district-scale graph.';
    if (kind === 'INTERIOR') return 'INTERIOR = a significant low-risk multi-room site with a stable room graph.';
    return 'DUNGEON = a local exploration site with a complete hidden graph of rooms or outdoor terrain features.';
}

function threatBrief(threat, kind) {
    if (normalizeMapSiteKind(kind) === 'SETTLEMENT') {
        return {
            NONE: 'NONE = peaceful civic occupancy with no invented active danger.',
            LOW: 'LOW = sleepy watch and civilian life; not a war zone.',
            MODERATE: 'MODERATE = normal garrison or street crime.',
            HIGH: 'HIGH = occupation, curfews, armed factions in several districts.',
            DEADLY: 'DEADLY = active siege, massacre, or open war in the streets.',
        }[threat] || 'Threat is site danger, not party level.';
    }
    return {
        NONE: 'NONE = no invented active danger.',
        LOW: 'LOW = mostly empty/abandoned; sparse hostiles and traps.',
        MODERATE: 'MODERATE = moderate occupancy; hostiles here and there; some traps and hazards; safe pauses are not too unlikely.',
        HIGH: 'HIGH = frequent hostiles, packs or patrols, traps on multiple routes.',
        DEADLY: 'DEADLY = dense overlapping threats and layered traps; still traversable.',
    }[threat] || 'Threat is site danger, not party level.';
}

function findExistingArchitectSite(sites, requestedSite, hostContext = null) {
    const records = Object.values(sites || {});
    if (!hostContext) {
        return records.find(record => dungeonSiteRootsMatch(record?.siteRoot, requestedSite));
    }
    const canonical = records.find(record => dungeonSiteRootsMatch(record?.siteRoot, hostContext.peerSite));
    if (canonical) return canonical;
    return records.find(record => {
        const document = record?.document || (record?.mapChunks?.length ? parseDungeonMapDocument(record.mapChunks[0], record.siteRoot).document : null);
        if (!document || !dungeonSiteRootsMatch(record.siteRoot, requestedSite)) return false;
        return !document.hostSite || document.hostSite === hostContext.hostSite;
    });
}

function topologyUserPrompt(args, context, currentLocation = '', hostContext = null, entranceKnowledge = 'VISITED', { lockedTurn1Canon = false, priorFailure = null } = {}) {
    return `CREATE ONE PRIVATE TOPOLOGY
Exact site root: ${args.site}
Entrance area: ${args.entrance}
Entrance knowledge: ${entranceKnowledge}${entranceKnowledge === 'UNREVEALED' ? ' (offsite structural creation; the party has not entered)' : ''}
Kind: ${args.kind} (${topologyKindBrief(args.kind)})
Scale: ${args.scale}
Threat: ${args.threat}
PRIVATE MAP-GENERATION PROMPT (does not grant player knowledge):
${args.prompt}
Attachment: ${args.attachTo ? `Create offsite and attach beneath map "${args.attachTo.site}" in exact cell "${args.attachTo.cell}". This is a structural edit only; do not move the party or infer that they entered.` : 'No explicit offsite attachment; runtime may use the active mapped cell as shorthand.'}
${hostContext?.topologyPromptContext || ''}
Live location footer: ${currentLocation || '(none yet)'}
${lockedTurn1Canon ? `
LOCKED TURN 1 CANON
Preserve the exact areas, connections, and current party position established in Turn 1. For on-site creation, mark the entrance and connected areas the party physically entered or traversed VISITED, up to three total unless the story establishes familiarity with the whole site. ${args.kind === 'SETTLEMENT' ? 'Keep ordinary building interiors within their district. Only district-scale spaces become areas.' : 'Preserve each distinct space.'} Mark unexplored areas UNREVEALED or DISCOVERED if explicitly seen from afar or learned about. When Live location footer names a specific area/room inside this site, copy that exact leaf name verbatim as that area's \`name\` (do not prepend extra adjectives like "Tarred …" or paraphrase it). Keep every other area \`name\` concise (2–5 words, title-style; put physical descriptions in \`geometry\`, not in \`name\`).` : ''}

LANGUAGE
Copy Exact site root and Entrance area character-for-character. Write every human-readable area name, geometry line, and route detail in that same language and script. Do not translate them into English. JSON keys, kebab-case IDs, and enums stay English.
Write each connection detail once as a direction-neutral description of the passage, then copy that exact string onto the reverse. Do not rewrite it from the other room.

RECENT STORY CONTEXT
${context || '(No additional recent context.)'}

${formatPriorFailureSection(priorFailure, ['topology', 'placement', 'save', 'create'])}

USER-SELECTED REFERENCE CONTEXT
(none selected)

Output only the required JSON object. Follow the ${args.kind} instruction set.`;
}

function topologyCorrectionPrompt(args, context, priorOutput, parseError, errors, attempt, hostContext = null, entranceKnowledge = 'VISITED') {
    const issues = parseError
        ? [{ code: 'INVALID_JSON', path: '$', hint: parseError }]
        : errors.map(({ code, path, hint }) => ({ code, path, hint }));
    return `TOPOLOGY CORRECTION PASS ${attempt}
Your previous topology was rejected. Return the complete corrected topology object, not a patch.

Requested site: ${args.site}
Requested entrance: ${args.entrance}
Requested entrance knowledge: ${entranceKnowledge}
Requested kind: ${args.kind} (${topologyKindBrief(args.kind)})
Scale: ${args.scale}
Threat: ${args.threat}
PRIVATE MAP-GENERATION PROMPT (does not grant player knowledge):
${args.prompt}
${hostContext?.topologyPromptContext || ''}

VALIDATION ERRORS
${JSON.stringify(issues, null, 2)}

PREVIOUS OUTPUT EXCERPT (up to 4000 characters)
${priorOutput.slice(0, 4000)}

RECENT STORY CONTEXT
${context || '(No additional recent context.)'}

Output only the corrected topology JSON object. Follow the ${args.kind} instruction set.`;
}

function lockedTopologyForPrompt(document) {
    return {
        version: document.version,
        site: document.site,
        kind: document.kind,
        threat: document.threat,
        areas: document.areas,
    };
}

function assetsUserPrompt(args, topology, context, currentTime = '', hostContext = null, includeManifest = [], { priorFailure = null } = {}) {
    return `POPULATE ONE LOCKED PRIVATE MAP
Exact site root: ${args.site}
Kind: ${args.kind} (${kindBrief(args.kind)})
Scale: ${args.scale}
Threat: ${args.threat} (${threatBrief(args.threat, args.kind)})
PRIVATE MAP-GENERATION PROMPT (does not grant player knowledge):
${args.prompt}
${hostContext?.promptContext || ''}
${architectInclusionPrompt(includeManifest)}
Current in-world time (authoritative): ${currentTime || 'Unknown'}

LOCKED TOPOLOGY — copy area IDs exactly; do not alter or reproduce this structure in the response:
${JSON.stringify(lockedTopologyForPrompt(topology), null, 2)}

RECENT STORY CONTEXT
${context || '(No additional recent context.)'}

${formatPriorFailureSection(priorFailure, ['placement', 'save', 'create'])}

USER-SELECTED REFERENCE CONTEXT
(none selected)

Output exactly {"assets":[...]} and nothing else.`;
}

function assetsCorrectionPrompt(args, topology, context, priorOutput, parseError, errors, attempt, currentTime = '', hostContext = null, includeManifest = []) {
    const issues = parseError
        ? [{ code: 'INVALID_JSON', path: '$', hint: parseError }]
        : errors.map(({ code, path, hint }) => ({ code, path, hint }));
    return `CONTENT CORRECTION PASS ${attempt}
Your previous placement payload was rejected. Return the complete corrected {"assets":[...]} object, not a patch and not the topology.

Requested site: ${args.site}
Requested kind: ${args.kind}
Scale: ${args.scale}
Threat: ${args.threat} (${threatBrief(args.threat, args.kind)})
PRIVATE MAP-GENERATION PROMPT (does not grant player knowledge):
${args.prompt}
${hostContext?.promptContext || ''}
${architectInclusionPrompt(includeManifest)}
Current in-world time: ${currentTime || 'Unknown'}

LOCKED TOPOLOGY
${JSON.stringify(lockedTopologyForPrompt(topology), null, 2)}

VALIDATION ERRORS
${JSON.stringify(issues, null, 2)}

PREVIOUS OUTPUT EXCERPT (up to 4000 characters)
${priorOutput.slice(0, 4000)}

RECENT STORY CONTEXT
${context || '(No additional recent context.)'}

Output exactly {"assets":[...]} and nothing else.`;
}

function envelopeErrors(value, allowedKeys, requiredKey, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const errors = Object.keys(value)
        .filter(key => !allowedKeys.includes(key))
        .map(key => ({ code: 'UNKNOWN_FIELD', path: `$.${key}`, hint: `${label} output must not contain "${key}".` }));
    if (!(requiredKey in value)) {
        errors.push({ code: 'MISSING_FIELD', path: `$.${requiredKey}`, hint: `${label} output must contain ${requiredKey}.` });
    }
    return errors;
}

function normalizeInitialPlacementAssets(assets) {
    if (!Array.isArray(assets)) return assets;
    return assets.map(asset => (
        asset && typeof asset === 'object' && !Array.isArray(asset)
            ? { ...asset, origin: 'INITIAL_MAP' }
            : asset
    ));
}

function remapBatchPlacementErrors(errors, priorCount) {
    if (!priorCount || !Array.isArray(errors)) return errors || [];
    return errors.map((error) => {
        if (!error || typeof error.path !== 'string') return error;
        const match = error.path.match(/^\$\.assets\[(\d+)\](.*)$/);
        if (!match) return error;
        const index = Number(match[1]);
        if (index < priorCount) return error;
        return { ...error, path: `$.assets[${index - priorCount}]${match[2]}` };
    });
}

function conciseIssues(issues) {
    const groups = [];
    const byKey = new Map();
    for (const issue of issues || []) {
        const key = `${issue?.code || ''}::${issue?.hint || ''}`;
        const existing = byKey.get(key);
        if (existing) {
            existing.count += 1;
            if (existing.paths.length < 3 && issue?.path && !existing.paths.includes(issue.path)) {
                existing.paths.push(issue.path);
            }
            continue;
        }
        const entry = {
            code: issue?.code || 'ERROR',
            hint: issue?.hint || '',
            paths: issue?.path ? [issue.path] : [],
            count: 1,
        };
        byKey.set(key, entry);
        groups.push(entry);
    }
    return groups.slice(0, 12).map((entry) => {
        const extra = entry.count > entry.paths.length ? ` (+${entry.count - entry.paths.length} more)` : '';
        const at = entry.paths.length ? ` at ${entry.paths.join(', ')}${extra}` : '';
        return `${entry.code}${at}: ${entry.hint}`;
    }).join('; ');
}

function existingResult(siteRecord) {
    const document = siteRecord.document || parseDungeonMapDocument(siteRecord.mapChunks[0], siteRecord.siteRoot).document;
    return `[MAP_ARCHITECT_RESULT — PRIVATE]\nA map for ${siteRecord.siteRoot} was already attached. Reuse it; do not create or replace it.\n\n${formatDungeonMapForNarrator(document)}\n\nKeep unseen facts private and continue narration from the player-observable entrance.\n[/MAP_ARCHITECT_RESULT]`;
}

function successResult(saved, args, hostContext) {
    const status = saved.existing ? 'A concurrent map already existed and was preserved.' : `Map saved to ${saved.entryId}.`;
    const continuation = hostContext?.explicit
        ? 'This was an offsite structural edit. Do not move the player, change the Location footer, or narrate entry into the new map.'
        : `Continue narration from ${args.entrance}; reveal only what the player can perceive. Once they enter, copy this exact site name into the Location footer: "${args.site}".`;
    return `[MAP_ARCHITECT_RESULT — PRIVATE]\n${status}\nTreat this as objective current canon. Do not expose unseen facts.\n\n${formatDungeonMapForNarrator(saved.document)}\n\n${continuation}\n[/MAP_ARCHITECT_RESULT]`;
}

function lookbackTurns(settings) {
    const configured = Number(settings?.mapArchitectLookback);
    if (Number.isFinite(configured)) return Math.max(0, Math.min(100, Math.floor(configured)));
    return 12;
}

function recentStory(messages, lookback, dungeonState) {
    const chat = Array.isArray(messages) ? messages : [];
    if (lookback <= 0) return '';
    const recent = chat.slice(-Math.max(0, lookback)).map(message => ({
        ...message,
        content: Array.isArray(message?.content)
            ? message.content.map(part => (part && typeof part === 'object' ? { ...part } : part))
            : message?.content,
    }));
    stripCapturedDungeonMapsFromPrompt(recent, dungeonState);
    return recent.map(message => {
        const body = getDungeonMessageText(message).trim();
        if (!body) return '';
        const role = message?.is_user ? 'PLAYER' : 'NARRATOR';
        return `${role}: ${body}`;
    }).filter(Boolean).join('\n\n');
}

function currentTimeFrom(settings) {
    const memoTimeMatch = settings.currentMemo?.match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i);
    return memoTimeMatch ? extractCurrentTimeStr(memoTimeMatch[1]) : '';
}

function renewLease(context) {
    const { repository, job } = context;
    if (!repository?.renewJobLease || !job?.id || !job?.leaseToken) return;
    repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: NARRATOR_LEASE_MS });
}

/**
 * Prepare a new area map post-turn for atomic commit inside Map Updater.
 * Returns the prepared map plan without writing directly to SQLite.
 */
export async function preparePostTurnAreaMap(rawArgs, context = {}) {
    return runCreateAreaMap(rawArgs, {
        ...context,
        postTurnCreate: true,
        completeMap: plan => plan,
    });
}

/**
 * Run CreateAreaMap inside a tool context. Failures return a private error string.
 */
export async function executeCreateAreaMapTool(rawArgs, context = {}) {
    try {
        context.signal?.throwIfAborted();
        return await runCreateAreaMap(rawArgs, context);
    } catch (error) {
        context.signal?.throwIfAborted();
        return wrapFailure(error);
    }
}

/** Manual creation uses the same workflow, but errors hold its required barrier. */
export async function executeManualArchitectJob(context) {
    const { repository, lore, job } = context;
    const reportProgress = (stage, detail = null) => repository.recordGenerationActivity({ job, source: 'map-architect', stage, detail });
    const run = getJobGenerationRun(repository, job);
    const plan = structuredClone(run.promptSnapshot?.manualArchitect);
    if (!plan || !lore) throw new MultihogStateError('The queued Map Architect intent is unavailable.', 'MAP_ARCHITECT_PLAN_REQUIRED', 409);
    // A previous attempt may have committed geography before the layout provider failed.
    const receipt = repository.database.prepare('SELECT response_json FROM multihog_generation_receipts WHERE mutation_id=?')
        .get('map-geography:' + job.id + ':map');
    if (receipt) {
        const { source, targetId } = JSON.parse(receipt.response_json);
        if (source.chatId !== run.chatId || source.scopeId !== plan.scopeId) throw mapArchitectFailure('The campaign changed.');
        plan.scopeRevision = source.revision;
        plan.bookIds = source.books.map(row => row.id);
        plan.bookRevisions = Object.fromEntries(source.books.map(row => [row.name, row.revision]));
        plan.args.siteId = targetId;
        plan.args.site = lore.readEntries([targetId])[0]?.entry.comment;
    }
    const mapCurrentLocation = plan.args.mode === 'current';
    const loreChecks = { expectedScopeRevision: plan.scopeRevision, expectedScopeBookIds: plan.bookIds,
        expectedBookRevisions: plan.bookRevisions };
    const componentChecks = [{ component: MULTIHOG_COMPONENTS.TRACKER, expectedRevision: plan.trackerRevision }];
    const verify = () => {
        const books = repository.database.prepare('SELECT lorebook_id FROM scope_books WHERE scope_id = ? ORDER BY lorebook_id')
            .all(plan.scopeId).map(row => Number(row.lorebook_id));
        if (String(architectSettings(repository, run).lorebookScopeId || run.chatId) !== plan.scopeId
            || lore.getScopeState(plan.scopeId).revision !== plan.scopeRevision
            || repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER).revision !== plan.trackerRevision
            || JSON.stringify(books) !== JSON.stringify(plan.bookIds)
            || Object.entries(plan.bookRevisions).some(([name, revision]) => lore.getBookRevision(name) !== revision)) {
            throw new MultihogStateError('Map Architect inputs changed after queueing.', 'REVISION_CONFLICT', 409);
        }
    };
    verify();
    const complete = prepared => {
        context.signal?.throwIfAborted();
        return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, componentChecks, loreChecks,
            loreRepository: lore, loreWrite: prepared.loreWrite ? { ...prepared.loreWrite,
                expectedScopeRevision: loreChecks.expectedScopeRevision } : null,
            output: { ok: true, siteRoot: prepared.document.site, createdMap: prepared.created,
                existing: prepared.existing === true, changed: Boolean(prepared.loreWrite?.operations.length),
                entryId: prepared.entryId.startsWith('$created:') ? null : prepared.entryId,
                createdRootOperationIndex: prepared.entryId.startsWith('$created:') ? Number(prepared.entryId.slice(9)) : null } });
    };
    try {
        const settings = architectSettings(repository, run);
        if (!isLocationMappingEnabled(settings)) throw new MultihogStateError(
            'Persistent Maps is disabled. No map was generated or saved.', 'MAP_ARCHITECT_DISABLED', 409);
        const references = architectReferenceContext(lore, plan);
        let args = plan.args;
        if (args.mode === 'infer' || mapCurrentLocation) {
            const loaded = loadArchitectSites(lore, plan.scopeId);
            const lookback = args.lookback ?? lookbackTurns(settings);
            const { messages } = context.chats.getChat(run.chatId);
            const story = recentStory(messages, lookback, { sites: loaded.sites });
            const currentLocation = mapCurrentLocation
                ? resolveCommittedLocation(repository.database, { chatId: run.chatId, scopeId: plan.scopeId }).locationText
                : '';
            renewLease(context);
            reportProgress('brief');
            args = await inferArchitectBrief({ ...context, run }, { plan, story, references, lookback, currentLocation, settings });
            verify();
        }
        return await runCreateAreaMap(args, { ...context, run, reportProgress, completeMap: complete,
            expectedGeography: loreChecks,
            geographyCommitted: source => {
                loreChecks.expectedScopeRevision = source.revision;
                loreChecks.expectedScopeBookIds = source.books.map(row => row.id);
                loreChecks.expectedBookRevisions = Object.fromEntries(source.books.map(row => [row.name, row.revision]));
            },
            targetEntryId: plan.args.siteId, referenceContext: references, manualCreation: true, mapCurrentLocation });
    } catch (error) {
        context.signal?.throwIfAborted();
        if (error instanceof MultihogStateError) throw error;
        throw new MultihogStateError(wrapFailure(error), 'MAP_ARCHITECT_EXECUTION_FAILED', 502);
    }
}

function commitPreparedMap(context, plan, args, hostContext) {
    if (context.completeMap) return context.completeMap(plan);
    return commitNarratorTool(context.repository, { job: context.job, call: context.toolCall, lore: context.lore,
        loreWrite: plan.loreWrite, renderResult: result => successResult(resolveArchitectResult(plan, result), args, hostContext) });
}

function withArchitectReferences(prompt, context) {
    if (!context.referenceContext) return prompt;
    return `${prompt.replace('\n\nUSER-SELECTED REFERENCE CONTEXT\n(none selected)\n', '\n')}\n\n${context.referenceContext}`;
}

async function runCreateAreaMap(rawArgs, context) {
    const { repository, chats, lore, provider, directories, readSecret, run, job } = context;
    if (!run) throw mapArchitectFailure('CreateAreaMap requires an active Narrator run.');
    const settings = architectSettings(repository, run);
    if (!isLocationMappingEnabled(settings)) {
        throw mapArchitectFailure('Persistent Maps is disabled in Components. No map was generated or saved.');
    }
    const include = Array.isArray(rawArgs?.include)
        ? [...new Set(rawArgs.include.map(item => text(item)).filter(Boolean))]
        : [];
    const args = {
        site: text(rawArgs?.site),
        entrance: text(rawArgs?.entrance),
        prompt: text(rawArgs?.prompt),
        briefDescription: text(rawArgs?.brief_description),
        kind: normalizeMapSiteKind(rawArgs?.kind),
        scale: text(rawArgs?.scale || 'MEDIUM').toUpperCase(),
        threat: normalizeMapSiteThreat(rawArgs?.threat, defaultMapSiteThreat(rawArgs?.kind)),
        attachTo: normalizeMapAttachment(rawArgs?.attachTo),
    };
    if (!args.site || !args.entrance || !args.prompt || !args.briefDescription) {
        throw mapArchitectFailure('site, entrance, prompt, and brief_description are required. Establish those facts before a later attempt.', {
            code: 'MAP_ARCHITECT_INVALID_ARGS', stage: 'create',
        });
    }
    if (!['SMALL', 'MEDIUM', 'LARGE'].includes(args.scale)) args.scale = 'MEDIUM';
    const scopeId = settings.lorebookScopeId || run.chatId;
    let loaded = loadArchitectSites(lore, scopeId,
        settings.routerCampaignPrefix ? `${settings.routerCampaignPrefix}_Locations` : 'Locations');
    const messages = chats?.getChat?.(run.chatId)?.messages || [];
    const committedLoc = resolveCommittedLocation(repository.database, { chatId: run.chatId, scopeId });
    const currentLocation = committedLoc.locationText;
    let hostLocation = context.manualCreation ? '' : currentLocation;
    if (context.mapCurrentLocation && (committedLoc.siteId || currentLocation)) {
        const sites = Object.values(loaded.sites);
        const mappedTarget = committedLoc.kind === 'mapped' && committedLoc.siteId
            ? (() => {
                const activeSite = sites.find(site => site.entryId === committedLoc.siteId);
                return activeSite && dungeonSiteRootsMatch(getLocationLeaf(activeSite.siteRoot), args.site) ? activeSite : null;
            })()
            : pickActiveSiteForLocation(
                sites.filter(site => dungeonSiteRootsMatch(getLocationLeaf(site.siteRoot), args.site)), currentLocation);
        if (mappedTarget) {
            context.reportProgress?.('reuse');
            return context.completeMap({ entryId: mappedTarget.entryId, created: false, existing: true, document: mappedTarget.document });
        }
        const active = committedLoc.kind === 'mapped' && committedLoc.siteId
            ? sites.find(site => site.entryId === committedLoc.siteId) || null
            : (committedLoc.kind === 'unmapped' && currentLocation ? pickActiveSiteForLocation(sites, currentLocation) : null);
        const segments = splitLocationSegments(currentLocation);
        const targetIndex = segments.lastIndexOf(args.site);
        if (active && targetIndex > 0 && locationContainsSiteRoot(segments.slice(0, targetIndex).join(' :: '), active.siteRoot)) {
            hostLocation = currentLocation;
        }
    }
    const postTurnCreate = Boolean(context.postTurnCreate);
    let hostContext = resolveHostedCreationContext(loaded, hostLocation, args);
    if (loaded.spatial || isWorldMapsEnabled(settings)) {
        const scopeId = settings.lorebookScopeId || run.chatId;
        const includeIds = resolveArchitectInclusions(include, loaded.sites, { kind: args.kind, hostContext }).map(row => row.entryId);
        const target = await ensureMapLocation({ ...context, brief: args.prompt, includeIds }, scopeId, getLocationLeaf(args.site),
            rawArgs.targetEntryId || context.targetEntryId, hostContext?.hostEntryId);
        if (target) {
            if (target.tier === 'T1') {
                if (!context.completeMap) return 'This territory uses the World view. No local map was created.';
                return context.completeMap({ entryId: target.id, created: false, document: { site: target.label }, regional: true });
            }
            loaded = loadArchitectSites(lore, scopeId, loaded.bookName);
            context.targetEntryId = target.id;
            args.site = target.label;
            const children = loaded.catalog.filter(row => row.parentId === target.id).map(row => [row.id, row.label, row.hasMap]);
            args.prompt += '\n' + SPATIAL_ARCHITECT + '\n' + JSON.stringify({ target, children, host: hostContext?.hostAreaId });
        }
    }
    let entranceKnowledge = hostContext?.explicit || (context.manualCreation && !context.mapCurrentLocation
        && !locationContainsSiteRoot(currentLocation, args.site))
        ? 'UNREVEALED' : 'VISITED';
    if (postTurnCreate) {
        const activeEntry = Boolean(
            context.activeEntry
            || !hostContext?.explicit
            || (currentLocation && locationContainsSiteRoot(currentLocation, args.site)),
        );
        entranceKnowledge = activeEntry ? 'VISITED' : 'UNREVEALED';
        if (hostContext) {
            hostContext = { ...hostContext, hidden: !activeEntry };
        }
        args.prompt = buildLockedTurn1CanonPrompt(args.prompt, {
            playerMessage: context.playerMessage || '',
            narratorMessage: context.narratorMessage || '',
            currentFooter: currentLocation,
            kind: args.kind,
            site: args.site,
            entrance: args.entrance,
            parentPromotion: context.parentPromotion || null,
        });
    }
    const existing = loaded.spatial ? Object.values(loaded.sites).find(row => row.entryId === context.targetEntryId)
        : findExistingArchitectSite(loaded.sites, args.site, hostContext) || findDuplicateMappedSite(loaded.sites, args, hostContext);
    const includeManifest = resolveArchitectInclusions(include, loaded.sites, { kind: args.kind, existing, hostContext });
    const existingDoc = existing?.document || (existing?.mapChunks?.length ? parseDungeonMapDocument(existing.mapChunks[0], existing.siteRoot).document : null);
    if (existingDoc) {
        context.reportProgress?.('reuse');
        if (hostContext && (!postTurnCreate || !existingDoc.hostSite || !dungeonSiteRootsMatch(existingDoc.hostSite, hostContext.hostSite))) {
            const plan = prepareArchitectMap({
                lore,
                prefix: settings.routerCampaignPrefix,
                siteRoot: args.site,
                mapDocument: existingDoc,
                locationCore: args.briefDescription,
                locationKeys: rawArgs.locationKeys,
                hostContext,
                scopeId: String(settings.lorebookScopeId || run.chatId),
                settings,
                inspected: loaded,
                targetEntryId: context.targetEntryId,
            });
            return commitPreparedMap(context, plan, args, hostContext);
        }
        if (context.completeMap) return context.completeMap({ entryId: existing.entryId, created: false, existing: true,
            document: existingDoc });
        return existingResult(existing);
    }

    const generationProfile = generationProfileFor(run, 'map-architect');
    resolveProviderEndpoint(generationProfile);
    const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
    const profile = {
        ...generationProfile,
        config: { ...asObject(generationProfile.config), stream: true },
    };
    const story = typeof context.hydratedStory === 'string' && context.hydratedStory.trim()
        ? context.hydratedStory
        : recentStory(messages, rawArgs.lookback ?? lookbackTurns(settings), { sites: loaded.sites });
    const currentTime = currentTimeFrom(settings);
    const architectureOpts = {
        site: args.site,
        entrance: args.entrance,
        entranceKnowledge,
        scale: args.scale,
        kind: args.kind,
        threat: args.threat,
    };

    const matches = loaded.catalog.filter(row => row.category === 'LOC' && !row.isSkeleton
        && (row.path === args.site || row.label === args.site));
    const guidanceId = context.targetEntryId || (matches.length === 1 ? matches[0].id : null);
    const guided = prompt => withWorldInstructions(withArchitectReferences(prompt, context), settings, guidanceId, 'architect');
    let topologyPrompt = topologyUserPrompt(args, story, currentLocation, hostContext, entranceKnowledge, {
        lockedTurn1Canon: postTurnCreate,
        priorFailure: context.priorFailure || null,
    });
    let topology = null;
    let topologyIssues = [];
    for (let attempt = 0; attempt <= MAX_CORRECTION_ATTEMPTS; attempt++) {
        renewLease(context);
        context.reportProgress?.(attempt ? 'topology-correction' : 'topology');
        let output = '';
        try {
            output = await collectModelText(provider, {
                purpose: 'map-architect:topology', runId: run.id, jobId: job.id,
                profile, secrets, signal: context.signal, messages: [
                    { role: 'system', content: text(settings.mapArchitectTopologySystemPrompt) || DEFAULT_MAP_ARCHITECT_TOPOLOGY_SYSTEM_PROMPT },
                    { role: 'user', content: guided(topologyPrompt) },
                ],
            }, { errorPrefix: 'MAP_ARCHITECT' });
        } catch (error) {
            throw mapArchitectFailure(redactSecrets(error.message, secrets), {
                code: error?.code || 'MAP_ARCHITECT_TOPOLOGY_FAILED', stage: 'topology',
            });
        }
        const parsed = parseMapArchitectResponse(output);
        if (parsed.value?.areas) canonicalizeReciprocalConnectionDetails(parsed.value.areas);
        const envelope = envelopeErrors(parsed.value, ['version', 'site', 'kind', 'threat', 'areas'], 'areas', 'Topology');
        const candidate = parsed.value && !envelope.length
            ? {
                version: parsed.value.version,
                site: parsed.value.site,
                kind: parsed.value.kind,
                threat: parsed.value.threat,
                areas: parsed.value.areas,
                assets: [],
            }
            : null;
        const validation = candidate
            ? validateDungeonMapArchitecture(candidate, architectureOpts)
            : { valid: false, errors: [] };
        if (validation.valid) {
            topology = validation.document;
            break;
        }
        topologyIssues = parsed.error
            ? [{ code: 'INVALID_JSON', path: '$', hint: parsed.error }]
            : [...envelope, ...validation.errors];
        if (attempt < MAX_CORRECTION_ATTEMPTS) {
            topologyPrompt = topologyCorrectionPrompt(args, story, output, parsed.error, topologyIssues, attempt + 1, hostContext, entranceKnowledge);
        }
    }
    if (!topology) {
        throw mapArchitectFailure(`The architect could not produce a valid connected topology after ${MAX_CORRECTION_ATTEMPTS + 1} attempts. Nothing was saved. Problems: ${conciseIssues(topologyIssues)}`, {
            code: 'MAP_ARCHITECT_TOPOLOGY_INVALID', stage: 'topology',
        });
    }

    const placementSystem = text(settings.mapArchitectSystemPrompt) || DEFAULT_MAP_ARCHITECT_SYSTEM_PROMPT;
    const batchSize = 3;
    const total = Math.ceil(topology.areas.length / batchSize);
    const placementRules = `
${postTurnCreate ? `
LOCKED TURN 1 CANON
${args.kind === 'SETTLEMENT' ? 'Place observed buildings and landmarks as KNOWN in their districts. Keep indoor occupants and fixtures out of district assets. When the interior itself is a locked area, place its observed occupants and meaningful fixtures there as KNOWN.' : 'Preserve every NPC/creature and object already narrated in Turn 1 as KNOWN in their Turn-1 location.'} Generate unseen threats, loot, and hazards in unexplored areas as UNREVEALED.` : ''}
${args.kind === 'SETTLEMENT' ? `
SETTLEMENT PLACEMENT PRIORITY
The locked topology and asset schema override conflicting requests in generation notes or references. Preserve the underlying story facts.
- If a site already has its own locked area, use that area for its contents. Never duplicate it as a BUILDING in another district, even if requested as a leaf BUILDING. Defer it if outside this batch.
- Otherwise place an ordinary structure once as an empty BUILDING in its district. Leave indoor contents for first-entry population. Only locked area IDs are valid locations.
- Always omit notEntered, even if the brief requests false or the party is already inside. Runtime owns this field.
- In an UNREVEALED area every asset is UNREVEALED, even when mentioned elsewhere. This takes precedence over familiarity and Turn 1 knowledge.
- For each requested district choose the first fitting set of distinct public features, structures or people. Usually 2-4 entries suffice. Include required facts and peers even if more are needed. Threat applies across the site. Skip optional counts unless group size matters.` : ''}`;
    const scope = total === 1 ? '' : `

BATCH PLACEMENT
The whole topology is context. Populate only the requested area IDs. Size ranges are whole-map guidance only. Do not count earlier assets, budget for later batches or fill a quota. Use earlier contents only to avoid duplicates and preserve continuity. Place each required peer once in its best district, deferring it if that district comes later. Preserve prior assets unchanged and never emit them again. Routes may cross any locked area. Return only new assets for this batch, including on correction.`;
    let completedMap = topology;
    for (let batch = 0; batch < total; batch++) {
        const areaIds = topology.areas.slice(batch * batchSize, (batch + 1) * batchSize).map(area => area.id);
        const batchContext = total === 1 ? '' : `

PLACEMENT BATCH ${batch + 1} OF ${total}
Earlier contents (read only): ${JSON.stringify(completedMap.assets)}
Populate only these locations: ${JSON.stringify(areaIds)}
Return {"assets":[...]} for these locations only.`;
        let placementPrompt = assetsUserPrompt(args, topology, story, currentTime, hostContext, includeManifest, {
            priorFailure: context.priorFailure || null,
        });
        let accepted = null;
        let placementIssues = [];
        for (let attempt = 0; attempt <= MAX_CORRECTION_ATTEMPTS; attempt++) {
            renewLease(context);
            const batchDetail = total > 1 ? `Batch ${batch + 1} of ${total}` : null;
            context.reportProgress?.(attempt ? 'placement-correction' : 'placement', batchDetail);
            let output = '';
            try {
                output = await collectModelText(provider, {
                    purpose: 'map-architect:placement', runId: run.id, jobId: job.id,
                    profile, secrets, signal: context.signal, messages: [
                        { role: 'system', content: placementSystem + placementRules + scope },
                        { role: 'user', content: guided(placementPrompt) + batchContext },
                    ],
                }, { errorPrefix: 'MAP_ARCHITECT' });
            } catch (error) {
                throw mapArchitectFailure(redactSecrets(error.message, secrets), {
                    code: error?.code || 'MAP_ARCHITECT_PLACEMENT_FAILED', stage: 'placement',
                });
            }
            const parsed = parseMapArchitectResponse(output);
            const envelope = envelopeErrors(parsed.value, ['assets'], 'assets', 'Content placement');
            const rawAssets = parsed.value?.assets;
            const assets = normalizeInitialPlacementAssets(rawAssets);
            if (!Array.isArray(assets)) {
                envelope.push({ code: 'INVALID_ASSETS', path: '$.assets', hint: 'Return assets as an array.' });
            } else {
                assets.forEach((asset, index) => {
                    if (!areaIds.includes(asset?.location)) envelope.push({
                        code: 'OUTSIDE_BATCH', path: `$.assets[${index}].location`,
                        hint: `Return only new assets located in ${areaIds.join(', ')}. Omit assets belonging elsewhere.`,
                    });
                });
            }
            const priorAssetCount = completedMap.assets.length;
            const candidate = Array.isArray(assets) && !envelope.length
                ? { ...lockedTopologyForPrompt(topology), assets: [...completedMap.assets, ...assets] }
                : null;
            const validation = candidate
                ? validateDungeonMapArchitecture(candidate, architectureOpts)
                : { valid: false, errors: [] };
            const batchValidationErrors = remapBatchPlacementErrors(validation.errors, priorAssetCount);
            const inclusionErrors = validation.valid ? architectInclusionErrors(validation.document, includeManifest.filter(peer =>
                batch === total - 1 || validation.document.assets.some(asset => asset.name === peer.site))) : [];
            if (validation.valid && !inclusionErrors.length) {
                // Intermediate batches retain the input schema. Normalization adds runtime-only fields such as BUILDING.notEntered.
                accepted = batch === total - 1 ? validation.document : candidate;
                break;
            }
            placementIssues = parsed.error
                ? [{ code: 'INVALID_JSON', path: '$', hint: parsed.error }]
                : [...envelope, ...batchValidationErrors, ...inclusionErrors];
            if (attempt < MAX_CORRECTION_ATTEMPTS) {
                placementPrompt = assetsCorrectionPrompt(args, topology, story, output, parsed.error, placementIssues, attempt + 1, currentTime, hostContext, includeManifest);
            }
        }
        if (!accepted) {
            throw mapArchitectFailure(`The architect produced valid topology but could not place valid contents for ${areaIds.join(', ')} after ${MAX_CORRECTION_ATTEMPTS + 1} attempts. Nothing was saved. Problems: ${conciseIssues(placementIssues)}`, {
                code: 'MAP_ARCHITECT_PLACEMENT_INVALID', stage: 'placement',
            });
        }
        completedMap = accepted;
    }
    context.reportProgress?.('save');
    let plan;
    try {
        plan = prepareArchitectMap({
            lore,
            prefix: settings.routerCampaignPrefix,
            siteRoot: args.site,
            mapDocument: completedMap,
            locationCore: args.briefDescription,
            locationKeys: rawArgs.locationKeys,
            hostContext,
            scopeId: String(settings.lorebookScopeId || run.chatId),
            settings,
            inspected: loaded,
            includeManifest,
            targetEntryId: text(rawArgs?.targetEntryId || context.targetEntryId),
        });
    } catch (error) {
        if (error && typeof error === 'object' && error.code !== 'REVISION_CONFLICT' && error.code !== 'MAP_SITE_AMBIGUOUS') {
            error.mapStage = error.mapStage || 'save';
            error.mapCode = error.mapCode || 'MAP_ARCHITECT_SAVE_FAILED';
        }
        throw error;
    }
    return commitPreparedMap(context, plan, args, hostContext);
}

export function createCreateAreaMapTool() {
    return {
        definition: {
            type: 'function',
            function: {
                name: CREATE_AREA_MAP_TOOL_NAME,
                strict: true,
                description: CREATE_AREA_MAP_DESCRIPTION,
                parameters: CREATE_AREA_MAP_PARAMETERS,
            },
        },
        description: CREATE_AREA_MAP_DESCRIPTION,
        parameters: CREATE_AREA_MAP_PARAMETERS,
        execute: (args, context) => executeCreateAreaMapTool(args, context),
    };
}
