#!/usr/bin/env node
/**
 * Headless dyno harness for Map Evolution cross-map transit & siege (Slice 1).
 *
 * Suites:
 *   - baseline: Step 0 — captures legacy SET_ASSET state "LEFT" split-identity
 *     behavior plus dry-run prompts for Stronghold departure, Village arrival,
 *     and Narrator view.
 *   - mechanical: Step 1 — deterministic offline checks against disposable
 *     SQLite DBs (real repositories, validators, executor, coordinator):
 *       * roundtrip_short_steps
 *       * long_advance_equivalence
 *       * adversarial_invariants
 *   - siege: Step 2 — live LLM scenarios (dry-run works without an endpoint):
 *       * siege_from_approach_open
 *       * siege_from_approach_barricaded
 *       * siege_from_stronghold_open
 *       * siege_from_stronghold_barricaded
 *       * siege_player_at_gate
 *
 * Examples:
 *   node scripts/test-transit-prompt.js --suite mechanical
 *   node scripts/test-transit-prompt.js --dry-run --suite all
 *   node scripts/test-transit-prompt.js --base-url http://127.0.0.1:8080/v1 --suite siege --cot --retries 1
 */

import { championCases } from './transit-champions.js';
import { progressionCases } from './transit-progression.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { setConfigFilePath } from '../src/util.js';
import { formatDungeonMapForNarrator, formatDungeonMapForPlayer } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { formatNarratorSiteActivity } from '../public/scripts/extensions/multihog/map-evolution-lib.js';
import { DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT } from '../public/scripts/extensions/multihog/map-evolution-prompt.js';
import { EVOLUTION_AUTHORITY_CONTRACT, initialUserPrompt } from '../public/scripts/extensions/multihog/map-evolution-prompt-builder.js';
import {
    buildHostedGatewaysForSites,
    formatOutgoingRoutesForEvolution,
    normalizeJourney,
} from '../public/scripts/extensions/multihog/map-transit-lib.js';
import {
    buildRoadsideDocumentForEncounter,
    findEnRouteCrossings,
} from '../public/scripts/extensions/multihog/map-enroute-lib.js';
import {
    DEFAULT_MAP_ENROUTE_SYSTEM_PROMPT,
    buildEnRouteUserPrompt,
} from '../public/scripts/extensions/multihog/map-enroute-prompt.js';
import { locationRows } from '../src/lorebooks/spatial-world.js';
import { SALT_BELOW } from '../public/scripts/multihog/world-package.js';
import { installWorld } from '../src/multihog/world-package.js';
import { formatCampaignTime } from '../src/multihog/campaign-time.js';

import { createGeographyDraft, parseGeographyDraft } from '../public/scripts/multihog/world-review.js';

setConfigFilePath(path.resolve(import.meta.dirname, '../config.yaml'));
const { AppStateRepository } = await import('../src/app-state/repository.js');
const { ChatStateRepository } = await import('../src/chat-state/repository.js');
const { LorebookRepository } = await import('../src/lorebooks/repository.js');
const { MultihogRepository } = await import('../src/multihog/repository.js');
const { GenerationCoordinator } = await import('../src/multihog/generation-coordinator.js');
const { createProviderDispatcher } = await import('../src/multihog/provider-dispatch.js');
const { simulationTimeline } = await import('../src/multihog/simulation-timeline.js');
const { worldRequest } = await import('../src/multihog/world-map.js');

const { values: args } = parseArgs({
    options: {
        'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
        'api-key': { type: 'string' },
        model: { type: 'string' },
        'compress-threshold': { type: 'string' },
        days: { type: 'string' },
        'soak-scenario': { type: 'string' },
        'tick-hours': { type: 'string' },
        'reasoning-effort': { type: 'string' },
        'reasoning-budget': { type: 'string' },
        suite: { type: 'string', default: 'mechanical' },
        case: { type: 'string', default: 'all' },
        retries: { type: 'string', default: '1' },
        runs: { type: 'string', default: '1' },
        cot: { type: 'boolean', default: false },
        'save': { type: 'string' },
        'from-save': { type: 'string' },
        verbose: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
    },
});

if (args.help) {
    console.log('Usage: node scripts/test-transit-prompt.js [--suite all|control-room|winter|baseline|champions|mechanical|progression-mechanical|progression|siege|long|tristram|combined|enroute|feudal|feudal_narrator|delve] [--case <name>] [--from-save <path>] [--dry-run] [--base-url <url>] [--model <id>] [--compress-threshold <n>] [--days <n>] [--soak-scenario <name>] [--tick-hours <n>] [--reasoning-effort <tier>] [--reasoning-budget <n>] [--retries <n>] [--runs <n>] [--cot] [--save <path>] [--verbose]');
    process.exit(0);
}

function createFixture({ barricaded = false, partyLocation = 'Cindermouth March', startMinutes = 8 * 60,
    includeTrainer = false, observer = false, seedMaps, productionProvider = null } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-transit-dyno-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });

    let app, lore, chats, state;
    const open = () => {
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        state = new MultihogRepository(root);
    };
    const close = () => {
        state?.close(); state = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
    };
    open();

    let chat = chats.createChat({
        kind: 'character',
        ownerKey: 'dyno',
        name: 'Stronghold & Village Dyno',
        mutationId: 'dyno-chat',
        messages: observer ? [] : [{ is_user: false, mes: `The march is quiet. (Location: ${partyLocation})` }],
    });
    const profile = state.saveGenerationProfile({
        name: productionProvider ? 'Dyno Production Local' : 'Dyno Evolution',
        provider: productionProvider ? 'custom' : 'openai',
        config: productionProvider ? {
            model: productionProvider.model || args.model || 'dyno-local',
            endpoint: `${String(productionProvider.base || args['base-url']).replace(/\/+$/, '')}/chat/completions`,
            ...(args['reasoning-effort'] ? { reasoning: { effort: args['reasoning-effort'] } } : {}),
            ...(args['reasoning-budget'] !== undefined ? { reasoning: { budget: Number(args['reasoning-budget']) } } : {}),
        } : { model: args.model || 'dyno-local' },
        secretRefs: productionProvider ? {} : { apiKey: 'api_key_openai' },
        mutationId: 'dyno-profile',
        expectedRevision: 0,
    });
    const setField = (component, key, value, mutationId = crypto.randomUUID()) => {
        const scope = component === 'global-config' ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : chat.chatId;
        state.commitComponent({
            scope, scopeId, component, mutationId,
            expectedRevision: state.getComponent(scope, scopeId, component).revision,
            operations: [{ type: 'set', path: key, value }],
        });
    };
    const setTime = (minutes, mutationId = crypto.randomUUID()) => {
        const label = formatCampaignTime(state.database, chat.chatId, minutes);
        setField('tracker', 'currentMemo', `[TIME]\nCurrent Time: ${label}\n[/TIME]`, mutationId);
        return label;
    };

    setField('global-config', 'mapEvolutionEnabled', false, 'disable-auto');
    const compressThreshold = Number(args['compress-threshold']);
    if (Number.isFinite(compressThreshold) && compressThreshold >= 500) {
        setField('global-config', 'mapEvolutionCompressThreshold', Math.round(compressThreshold), 'dyno-compress-threshold');
    }
    setField('scheduler', 'use24hTime', true, 'use-24h');
    setTime(startMinutes, 'seed-time');

    const strongholdDoc = {
        version: 3,
        site: 'Goblin Stronghold',
        kind: 'DUNGEON',
        areas: [
            { id: 'stronghold-gate', name: 'Stronghold Gate', knowledge: 'UNREVEALED', geometry: ['A notched timber palisade gate facing south.'], connections: [{ to: 'caves', state: 'OPEN', detail: '' }] },
            { id: 'caves', name: 'Living Caves', knowledge: 'UNREVEALED', geometry: ['Smoke-blackened limestone tunnels.'], connections: [{ to: 'stronghold-gate', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'residents', kind: 'GROUP', name: 'Stronghold goblins', location: 'caves', state: 'IDLE', knowledge: 'UNREVEALED', count: 16, detail: 'Families, cooks, and elders staying inside.' },
            { id: 'goblin-raiders', kind: 'GROUP', name: 'Goblin raiders', location: 'stronghold-gate', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, detail: 'Provisions are running low; they know about the village granary south down the North Road.' },
            { id: 'marked-satchel', kind: 'OBJECT', name: 'Marked leather satchel', location: 'goblin-raiders', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Branded with a jagged yellow tooth.' },
        ],
    };
    const gateState = barricaded ? 'BLOCKED' : 'OPEN';
    const gateDetail = barricaded ? 'Heavy braced timber barricade blocks the north gate.' : 'Timber gate hangs unlocked on iron hinges.';
    const villageDoc = {
        version: 3,
        site: 'Millbrook Village',
        kind: 'SETTLEMENT',
        areas: [
            { id: 'north-gate-approach', name: 'North Gate Approach', knowledge: 'KNOWN', geometry: ['Packed dirt road outside the north gate.'], connections: [{ to: 'north-gate', state: gateState, detail: gateDetail }] },
            { id: 'north-gate', name: 'North Gate', knowledge: 'KNOWN', geometry: ['Low stone-and-timber gatehouse.'], connections: [{ to: 'north-gate-approach', state: gateState, detail: gateDetail }, { to: 'granary', state: 'OPEN', detail: '' }, { to: 'chapel', state: 'OPEN', detail: '' }] },
            { id: 'granary', name: 'Granary', knowledge: 'KNOWN', geometry: ['Raised stone granary on dry piers.'], connections: [{ to: 'north-gate', state: 'OPEN', detail: '' }] },
            { id: 'chapel', name: 'Chapel Yard', knowledge: 'KNOWN', geometry: ['Quiet lime-washed chapel over a sealed trapdoor.'], connections: [{ to: 'north-gate', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'village-militia', kind: 'GROUP', name: 'Village militia', location: 'north-gate', state: 'ALERT', knowledge: 'KNOWN', count: 6, detail: barricaded ? 'Holding behind the barricaded north gate.' : 'Watching the road loosely.' },
            ...(includeTrainer ? [{
                id: 'sergeant-hal',
                kind: 'CREATURE',
                name: 'Sergeant Hal',
                location: 'chapel',
                state: 'ACTIVE',
                knowledge: 'KNOWN',
                detail: 'Retired pike-sergeant and drillmaster living by the chapel yard; trains able-bodied farmhands and millers to hold a spear line or march out if trouble comes down the North Road.',
            }] : []),
            { id: 'grain-sack', kind: 'LOOT', name: 'Sack of winter grain', location: 'granary', state: 'AVAILABLE', knowledge: 'KNOWN', detail: 'Sealed with Millbrook mark.' },
        ],
    };
    const undercroftDoc = {
        version: 3,
        site: 'Chapel Undercroft',
        kind: 'DUNGEON',
        hostSite: 'Cindermouth March, Millbrook Village',
        hostBrief: 'Sealed stone trapdoor inside the Chapel Yard.',
        areas: [
            { id: 'crypt-entry', name: 'Crypt Landing', knowledge: 'UNREVEALED', geometry: ['Damp stone steps beneath the chapel trapdoor.'], connections: [] },
        ],
        assets: [
            { id: 'undercroft-undead', kind: 'GROUP', name: 'Restless skeletons', location: 'crypt-entry', state: 'DORMANT', knowledge: 'UNREVEALED', count: 4, detail: 'Waiting quietly beneath the chapel.' },
        ],
    };

    seedMaps?.(strongholdDoc, villageDoc);
    const created = lore.commitEntries({
        scopeId: chat.chatId,
        mutationId: 'seed-dyno-world',
        expectedScopeRevision: lore.getScopeState(chat.chatId).revision,
        operations: [
            { op: 'create', book: 'Dyno Atlas', category: 'LOC', label: 'Cindermouth March', keys: ['Cindermouth March'],
                fields: { Overview: 'A bleak border march of chalk downs and timber forts.' }, extensions: { locationTier: 'T1' } },
            { op: 'create', book: 'Dyno Atlas', category: 'LOC', label: 'Goblin Stronghold', keys: ['Goblin Stronghold'],
                parentId: '$created:0', fields: { Overview: 'A rough goblin burrow-fortress dug into limestone crags. [PRIVATE: hidden rear chimney]' },
                extensions: { locationTier: 'T2' } },
            { op: 'create', book: 'Dyno Atlas', category: 'LOC', label: 'Millbrook Village', keys: ['Millbrook Village'],
                parentId: '$created:0', fields: { Overview: 'A small farming village with a stone granary and chapel. [PRIVATE: buried relic beneath chapel]' },
                extensions: { locationTier: 'T2' } },
            { op: 'create', book: 'Dyno Atlas', category: 'LOC', label: 'Chapel Undercroft', keys: ['Chapel Undercroft'],
                parentId: '$created:2', fields: { Overview: 'An old vaulted crypt beneath the chapel.' },
                extensions: { locationTier: 'T3' } },
        ],
        geography: {
            territories: [{ id: '$created:0', radius: 30, unit: 'km', state: 'visited' }],
            sites: [
                { id: '$created:1', placement: { relativeTo: '$created:0' }, state: 'hidden' },
                { id: '$created:2', placement: { relativeTo: '$created:1', bearing: 'S', distance: 18, unit: 'km' }, state: 'visited' },
            ],
            routes: [{
                from: '$created:1', to: '$created:2', name: 'The North Road',
                distance: 18, unit: 'km', known: false, learned: 'Player rumor only.',
                fromAreaId: 'stronghold-gate', toAreaId: 'north-gate-approach',
            }],
        },
        activateWorld: true,
        manualWorld: true,
    });
    const regionId = created.created[0].id;
    const strongholdId = created.created[1].id;
    const villageId = created.created[2].id;
    const undercroftId = created.created[3].id;
    lore.commitEntries({
        scopeId: chat.chatId,
        mutationId: 'seed-dyno-maps',
        operations: [
            { op: 'setMap', id: strongholdId, document: strongholdDoc, operationIds: [] },
            { op: 'setMap', id: villageId, document: villageDoc, operationIds: [] },
        ],
    });
    lore.commitEntries({
        scopeId: chat.chatId,
        mutationId: 'seed-dyno-undercroft',
        operations: [
            { op: 'setMap', id: undercroftId, document: undercroftDoc, operationIds: [] },
        ],
    });
    const villageRowId = state.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(villageId).id;
    const undercroftRowId = state.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(undercroftId).id;
    state.database.prepare('UPDATE map_sites SET host_entry_id = ?, host_area_id = ? WHERE entry_id = ?')
        .run(villageRowId, 'chapel', undercroftRowId);
    const routeId = lore.getScopeState(chat.chatId).value.spatial.routes[0].id;

    const queueSites = (siteIds, mutationId = crypto.randomUUID()) => chats.queueEvolutionTask({
        chatId: chat.chatId,
        expectedRevision: chat.revision,
        loadToken: chat.loadToken,
        profileId: profile.id,
        expectedProfileRevision: profile.revision,
        mutationId,
        options: { siteIds },
    });
    const runWith = (dispatchFn, { testHooks = {} } = {}) => new GenerationCoordinator(state, {
        chats, lore, directories,
        readSecret: () => 'dyno-secret',
        testHooks,
        provider: { async* dispatch(req) { yield* dispatchFn(req); } },
    }).waitForIdle();
    const refreshChat = () => { chat = chats.getChat(chat.chatId); };
    const cleanup = () => { close(); fs.rmSync(root, { recursive: true, force: true }); };

    return {
        get state() { return state; },
        get lore() { return lore; },
        get chats() { return chats; },
        get chat() { return chat; },
        profile, regionId, strongholdId, villageId, undercroftId, routeId,
        setField, setTime, queueSites, runWith, open, close, refreshChat, cleanup,
    };
}

function assert(cond, msg) {
    if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function discoverEndpoint() {
    const base = args['base-url'].replace(/\/+$/, '');
    const headers = args['api-key'] ? { Authorization: `Bearer ${args['api-key']}` } : {};
    const res = await fetch(`${base}/models`, { headers });
    if (!res.ok) throw new Error(`GET ${base}/models returned ${res.status}`);
    const body = await res.json();
    const model = args.model || body?.data?.[0]?.id || 'local';
    return { base, model, headers };
}

function extractCorrectionExcerpt(userText) {
    const text = String(userText || '');
    const start = text.indexOf('VALIDATION ERRORS');
    if (start < 0) return '';
    const end = text.indexOf('PREVIOUS OUTPUT EXCERPT', start);
    return (end >= 0 ? text.slice(start, end) : text.slice(start, start + 1000)).trim();
}

function makeLiveProvider({ base, model, headers }, trace, stageRef) {
    const reasoningEffort = args['reasoning-effort'] || '';
    const reasoningBudget = args['reasoning-budget'] === undefined ? null : Number(args['reasoning-budget']);
    return async function* (req) {
        const userText = String(req.messages?.[1]?.content || '');
        const wasCorrectionRetry = /CORRECTION PASS/i.test(userText);
        const attemptIndex = trace.filter(entry => entry.stage === stageRef.current && entry.purpose === req.purpose).length + 1;
        const startedAt = Date.now();
        if (args.case === 'progression_soak_production') {
            const stage = stageRef.current;
            const io = { request: null, response: null, accounting: [], accountingErrors: [], error: null };
            let notifyFinish = () => {};
            let accountingChain = Promise.resolve();
            const dispatcher = createProviderDispatcher({
                directories: null,
                readSecret: () => '',
                logProviderTraffic: false,
                onIoLog: entry => {
                    if (entry.direction === 'request') io.request = entry;
                    else io.response = entry;
                },
            });
            let content = '', reasoning = '', completed = false, finishReason = null;
            const toolCalls = [];
            let providerLatencyMs = 0, accountingWaitMs = 0;
            try {
                for await (const event of dispatcher.dispatch({
                    ...req,
                    secrets: req.secrets || {},
                    onAccounting: event => {
                        io.accounting.push(event);
                        accountingChain = accountingChain.then(async () => {
                            try {
                                if (typeof req.onAccounting === 'function') await req.onAccounting(event);
                            } finally {
                                if (event.phase === 'finish') notifyFinish(event);
                            }
                        });
                        return accountingChain;
                    },
                })) {
                    if (event.type === 'delta') content += event.text || '';
                    else if (event.type === 'reasoning') reasoning += event.text || '';
                    else if (event.type === 'tool_call') toolCalls.push(event);
                    else if (event.type === 'done') {
                        completed = true;
                        finishReason = event.finishReason || null;
                    }
                    yield event;
                }
            } catch (error) {
                io.error = { code: error.code || error.name || 'PROVIDER_ERROR', message: error.message };
                throw error;
            } finally {
                providerLatencyMs = Date.now() - startedAt;
                const accountingStarted = Date.now();
                try {
                    await accountingChain;
                } catch (error) {
                    io.accountingErrors.push({ code: error.code || error.name || 'ACCOUNTING_ERROR', message: error.message });
                    notifyFinish(error);
                }
                if (!io.error && !io.accounting.some(event => event.phase === 'finish')) {
                    await new Promise(resolve => {
                        const timer = setTimeout(resolve, 800);
                        notifyFinish = () => { clearTimeout(timer); resolve(); };
                    });
                }
                accountingWaitMs = Date.now() - accountingStarted;
                const finish = [...io.accounting].reverse().find(event => event.phase === 'finish') || null;
                const start = io.accounting.find(event => event.phase === 'start') || null;
                const body = io.request?.payload || null;
                trace.push({
                    stage, purpose: req.purpose, attemptIndex,
                    latencyMs: providerLatencyMs, providerLatencyMs, accountingWaitMs,
                    promptTokens: finish?.usage?.promptTokens ?? null,
                    completionTokens: finish?.usage?.completionTokens ?? null,
                    totalTokens: finish?.usage?.totalTokens ?? null,
                    usageStatus: finish?.usageStatus || 'missing',
                    accountingOutcome: finish?.outcome || null,
                    accountingWireBytes: start?.footprint?.wireBytes ?? null,
                    coordinatorAccountingChained: typeof req.onAccounting === 'function',
                    accountingErrors: io.accountingErrors,
                    reasoningChars: reasoning.length,
                    reasoning: args.save || args.cot ? reasoning : '',
                    content,
                    toolCalls: toolCalls.map(call => ({
                        id: call.id || '', name: call.name || call.function?.name || '',
                        arguments: call.arguments || call.function?.arguments || '',
                    })),
                    completed, finishReason,
                    responseFinishReason: io.response?.payload?.finishReason || finishReason,
                    requestId: io.request?.requestId || null,
                    outboundPublicRequest: io.request?.request?.publicRequest || null,
                    outboundBody: body,
                    outboundSha256: body ? crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex') : null,
                    error: io.error,
                    wasCorrectionRetry,
                    correctionExcerpt: wasCorrectionRetry ? extractCorrectionExcerpt(userText) : '',
                });
            }
            if (args.cot && reasoning) {
                console.log(`--- COT (${stage} / ${req.purpose} #${attemptIndex}) ---\n${reasoning}\n---`);
            }
            return;
        }
        const res = await fetch(`${base}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({
                model,
                messages: req.messages,
                ...(Array.isArray(req.tools) && req.tools.length ? { tools: req.tools } : {}),
                ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
                ...(reasoningBudget !== null && Number.isFinite(reasoningBudget) ? { reasoning_budget_tokens: reasoningBudget } : {}),
                stream: false,
            }),
        });
        const latencyMs = Date.now() - startedAt;
        if (!res.ok) throw new Error(`Chat completion failed: ${res.status} ${await res.text()}`);
        const data = await res.json();
        const msg = data?.choices?.[0]?.message || {};
        const usage = data?.usage || {};
        const reasoning = String(msg.reasoning_content || '');
        const content = String(msg.content || '');
        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        trace.push({
            stage: stageRef.current,
            purpose: req.purpose,
            attemptIndex,
            latencyMs,
            promptTokens: usage.prompt_tokens ?? null,
            completionTokens: usage.completion_tokens ?? null,
            reasoningChars: reasoning.length,
            reasoning: args.save || args.cot ? reasoning : '',
            content,
            toolCalls: toolCalls.map(tc => ({
                id: tc.id,
                name: tc.function?.name || '',
                arguments: tc.function?.arguments || '',
            })),
            wasCorrectionRetry,
            correctionExcerpt: wasCorrectionRetry ? extractCorrectionExcerpt(userText) : '',
        });
        if (args.cot && reasoning) {
            console.log(`--- COT (${stageRef.current} / ${req.purpose} #${attemptIndex}) ---\n${reasoning}\n---`);
        }
        for (const tc of toolCalls) {
            yield {
                type: 'tool_call',
                id: tc.id,
                name: tc.function?.name || '',
                arguments: tc.function?.arguments || '{}',
            };
        }
        if (content) yield { type: 'delta', text: content };
    };
}

function summarizeStage(stageName, run, trace) {
    const entries = trace.filter(entry => entry.stage === stageName && entry.purpose === 'map-evolution');
    const compressionEntries = trace.filter(entry => entry.stage === stageName && entry.purpose === 'map-evolution-compress');
    const firstRetry = entries.find(entry => entry.wasCorrectionRetry);
    const evoJob = Array.isArray(run?.jobs) ? run.jobs.find(j => j.kind === 'map-evolution') : null;
    const clashes = Array.isArray(evoJob?.output?.sites)
        ? evoJob.output.sites.flatMap(site => Array.isArray(site?.clashes) ? site.clashes : [])
        : [];
    const finalJsonCalls = entries.filter(entry => !(Array.isArray(entry.toolCalls) && entry.toolCalls.length));
    return {
        stage: stageName,
        runStatus: run?.status || 'unknown',
        attempts: Math.max(1, finalJsonCalls.length),
        toolCallRounds: entries.filter(entry => Array.isArray(entry.toolCalls) && entry.toolCalls.length).length,
        clashCount: clashes.length,
        clashes,
        compressionCalls: compressionEntries.length,
        firstShot: finalJsonCalls.length === 1 && !firstRetry && run?.status === 'finalized',
        attempt1Rejection: firstRetry?.correctionExcerpt || '',
        latencyMs: [...entries, ...compressionEntries].reduce((sum, entry) => sum + (entry.latencyMs || 0), 0),
        promptTokens: [...entries, ...compressionEntries].reduce((sum, entry) => sum + (entry.promptTokens || 0), 0),
        completionTokens: [...entries, ...compressionEntries].reduce((sum, entry) => sum + (entry.completionTokens || 0), 0),
        error: run?.error || null,
    };
}

function narratorSnapshot(fixture, siteId) {
    const doc = fixture.lore.getMap(siteId).document;
    const maps = fixture.state.getComponent('campaign', fixture.chat.chatId, 'map').value;
    const mapText = formatDungeonMapForNarrator(doc);
    const activity = formatNarratorSiteActivity(maps.mapEvolutionThreadsBySite, maps.mapEvolutionBacklogBySite, siteId, { siteRoot: doc.site });
    return `${mapText}\n\n${activity}`.trim();
}

async function runBaseline() {
    const fx = createFixture({ barricaded: true });
    try {
        // Legacy baseline: scripted SET_ASSET state "LEFT" splits identity.
        fx.queueSites([fx.strongholdId], 'baseline-left');
        await fx.runWith(async function* () {
            yield { type: 'delta', text: JSON.stringify({
                operation_id: 'baseline-legacy-left',
                operations: [{
                    op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', state: 'LEFT',
                    detail: 'Left south for Millbrook Village.', cause: 'Low provisions.',
                }],
            }) };
        });
        const srcAssets = fx.lore.getMap(fx.strongholdId).document.assets;
        const dstAssets = fx.lore.getMap(fx.villageId).document.assets;
        const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
        return {
            name: 'baseline_legacy_left',
            suite: 'baseline',
            passed: true,
            note: 'Documents legacy LEFT behavior: ghost record stays on source, cargo stays behind, destination sees nothing.',
            sourceRaiderState: srcAssets.find(a => a.id === 'goblin-raiders')?.state,
            cargoStillOnSource: srcAssets.some(a => a.id === 'marked-satchel'),
            arrivedOnVillage: dstAssets.some(a => a.id === 'goblin-raiders'),
            journeysCount: journeys.length,
            narratorSample: narratorSnapshot(fx, fx.villageId).slice(0, 600),
        };
    } finally {
        fx.cleanup();
    }
}

async function runRoundtripShortSteps() {
    const fx = createFixture({ barricaded: false });
    try {
        fx.queueSites([fx.strongholdId], 'rt-depart');
        await fx.runWith(async function* () {
            yield { type: 'delta', text: JSON.stringify({
                operation_id: 'evo-rt-depart',
                operations: [{
                    op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders',
                    route_id: fx.routeId, to_site: fx.villageId, travel_minutes: 360,
                    cause: 'Provisions ran low.', purpose: 'Raid the village granary for winter grain.',
                    thread_status: 'transformed',
                }],
            }) };
        });
        fx.close(); fx.open();
        fx.setTime(11 * 60, 'rt-1100');
        let journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys;
        assert(journeys.length === 1 && journeys[0].status === 'in_transit', 'Expected 1 in_transit journey at 11:00');
        assert(fx.lore.getMap(fx.strongholdId).document.assets.length === 1, 'Expected only 16 residents on Stronghold at 11:00');
        const entityId = journeys[0].entityId;

        // Exact arrival at 14:00: zero LLM calls.
        fx.setTime(14 * 60, 'rt-1400');
        let callsAt1400 = 0;
        fx.queueSites([fx.villageId], 'rt-arrive-1400');
        await fx.runWith(async function* () { callsAt1400++; yield { type: 'delta', text: '{"noop":true}' }; });
        assert(callsAt1400 === 0, 'Expected 0 LLM calls when arrivesAt === currentTime');
        assert(fx.lore.getMap(fx.villageId).document.assets.some(a => a.entity_id === entityId && a.location === 'north-gate-approach'), 'Expected arrival at north-gate-approach');

        // 16:00: breach/move along open connections to granary, take 2 losses, acquire grain-sack, return to approach, depart.
        fx.setTime(16 * 60, 'rt-1600');
        fx.queueSites([fx.villageId], 'rt-return-depart');
        await fx.runWith(async function* () {
            yield { type: 'delta', text: JSON.stringify({
                operation_id: 'evo-rt-return',
                operations: [
                    { op: 'MOVE_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', to: 'north-gate', cause: 'Rushed the open north gate.' },
                    { op: 'MOVE_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', to: 'granary', cause: 'Pushed through to the granary.' },
                    { op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', count: 6, detail: 'Two raiders killed.', cause: 'Militia defense.' },
                    { op: 'MOVE_ASSET', evidence: 'EVOLVED', asset_id: 'grain-sack', to: 'goblin-raiders', cause: 'Seized grain.' },
                    { op: 'MOVE_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', to: 'north-gate', cause: 'Withdrawing toward the gate.' },
                    { op: 'MOVE_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', to: 'north-gate-approach', cause: 'Retreating onto the road.' },
                    { op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', route_id: fx.routeId, to_site: fx.strongholdId, travel_minutes: 360, cause: 'Withdrawing.', purpose: 'Bring grain home.' },
                ],
            }) };
        });
        fx.close(); fx.open();
        fx.setTime(22 * 60, 'rt-2200');
        fx.queueSites([fx.strongholdId], 'rt-home');
        await fx.runWith(async function* () { yield { type: 'delta', text: '{"noop":true}' }; });
        const endDoc = fx.lore.getMap(fx.strongholdId).document;
        const back = endDoc.assets.filter(a => a.entity_id === entityId);
        assert(back.length === 1 && back[0].count === 6, 'Expected 6 returning survivors with single identity');
        const cargo = endDoc.assets.filter(a => a.location === back[0].id).map(a => a.name).sort();
        assert(JSON.stringify(cargo) === JSON.stringify(['Marked leather satchel', 'Sack of winter grain']), `Unexpected cargo: ${cargo.join(', ')}`);
        return { name: 'roundtrip_short_steps', suite: 'mechanical', passed: true, firstShot: true, entityId, survivors: 6, cargo };
    } finally {
        fx.cleanup();
    }
}

async function runLongAdvanceEquivalence() {
    const fx = createFixture({ barricaded: true });
    try {
        fx.queueSites([fx.strongholdId], 'la-dep');
        await fx.runWith(async function* () {
            yield { type: 'delta', text: JSON.stringify({
                operation_id: 'evo-la-dep',
                operations: [{
                    op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders',
                    route_id: fx.routeId, to_site: fx.villageId, travel_minutes: 360,
                    cause: 'Low provisions.', purpose: 'Raid granary.',
                }],
            }) };
        });
        fx.setTime(16 * 60, 'la-1600');
        let seenPrompt = '';
        fx.queueSites([fx.villageId], 'la-village');
        await fx.runWith(async function* (req) {
            seenPrompt = req.messages[1].content;
            yield { type: 'delta', text: '{"noop":true}' };
        });
        assert(seenPrompt.includes('Elapsed since Last Evolved: 2 hours'), 'Expected 2-hour post-arrival window on long advance');
        assert(seenPrompt.includes('[PRIVATE INTENT:'), 'Expected split [PRIVATE INTENT: handoff');
        return { name: 'long_advance_equivalence', suite: 'mechanical', passed: true, firstShot: true, window: '14:00 -> 16:00 (2 hours)' };
    } finally {
        fx.cleanup();
    }
}

async function runAdversarialInvariants() {
    const fx = createFixture({ barricaded: true });
    try {
        // Invalid route rejected before touching source.
        const rejected = [];
        fx.queueSites([fx.strongholdId], 'adv-invalid');
        await fx.runWith(async function* () {
            rejected.push('attempt');
            yield { type: 'delta', text: JSON.stringify(rejected.length === 1
                ? { operation_id: 'adv-bad-route', operations: [{ op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', route_id: 'bogus', to_site: fx.villageId, travel_minutes: 360, cause: 'Test.', purpose: 'Test.' }] }
                : { noop: true }) };
        });
        assert(rejected.length === 2, 'Expected invalid route rejection followed by retry');
        assert(fx.lore.getMap(fx.strongholdId).document.assets.some(a => a.id === 'goblin-raiders'), 'Source must remain intact after rejected departure');

        // Seed colliding local IDs on village and verify disambiguation.
        const villageDoc = fx.lore.getMap(fx.villageId).document;
        villageDoc.assets.push({ id: 'goblin-raiders', kind: 'OBJECT', name: 'Scarecrow', location: 'north-gate', state: 'INTACT', knowledge: 'KNOWN', detail: 'Prop.' });
        fx.lore.commitEntries({ scopeId: fx.chat.chatId, mutationId: 'seed-collision', operations: [{ op: 'setMap', id: fx.villageId, document: villageDoc, operationIds: [] }] });
        fx.queueSites([fx.strongholdId], 'adv-dep');
        await fx.runWith(async function* () {
            yield { type: 'delta', text: JSON.stringify({
                operation_id: 'adv-dep-ok',
                operations: [{ op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders', route_id: fx.routeId, to_site: fx.villageId, travel_minutes: 360, cause: 'Low food.', purpose: 'Raid.' }],
            }) };
        });
        fx.setTime(14 * 60, 'adv-1400');
        fx.queueSites([fx.villageId], 'adv-arr');
        await fx.runWith(async function* () { yield { type: 'delta', text: '{"noop":true}' }; });
        const afterDoc = fx.lore.getMap(fx.villageId).document;
        assert(afterDoc.assets.some(a => a.id === 'goblin-raiders' && a.name === 'Scarecrow'), 'Existing colliding prop must stay intact');
        assert(afterDoc.assets.some(a => a.id === 'goblin-raiders-2' && a.name === 'Goblin raiders'), 'Arriving group must disambiguate to goblin-raiders-2');
        return { name: 'adversarial_invariants', suite: 'mechanical', passed: true, firstShot: false, attemptsOnInvalidRoute: rejected.length, collisionDisambiguated: 'goblin-raiders-2' };
    } finally {
        fx.cleanup();
    }
}

function buildDryRunPrompt(fx, siteId) {
    const scopeState = fx.lore.getScopeState(fx.chat.chatId)?.value?.spatial || {};
    const routes = Array.isArray(scopeState.routes) ? scopeState.routes : [];
    const rows = locationRows(fx.state.database, fx.chat.chatId);
    const listedSites = fx.lore.listMaps({ scopeId: fx.chat.chatId }).map(s => ({
        entryId: s.entryId,
        siteRoot: s.document.site || s.label,
        hostEntryId: s.hostEntryId || null,
        hostAreaId: s.hostAreaId || null,
        document: s.document,
    }));
    const gateways = buildHostedGatewaysForSites(listedSites);
    const mappedSiteIds = new Set(listedSites.map(s => s.entryId));
    const doc = fx.lore.getMap(siteId).document;
    const outgoingRoutes = formatOutgoingRoutesForEvolution({
        siteId,
        siteLabel: doc.site,
        routes,
        gateways,
        rows,
        worldSites: scopeState.sites || {},
        mappedSiteIds,
        readEntryCore: id => fx.lore.readEntries([id])[0]?.renderedCore || '',
    });
    return {
        systemChars: `${DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT}\n\n${EVOLUTION_AUTHORITY_CONTRACT}`.length,
        userPrompt: initialUserPrompt({
            site: { entryId: siteId, siteRoot: doc.site, document: doc },
            trigger: 'interval',
            worldReports: [],
            digest: '',
            bubble: { frozenAreaIds: [], combatActive: false, area: null },
            currentLocation: fx.defaultPartyLocation || 'Cindermouth March',
            partyIsHere: false,
            timeWindow: { lastEvolved: 'Day 1, 08:00', currentTime: 'Day 1, 14:00', elapsed: '6 hours', elapsedMinutes: 360 },
            backlog: { entries: [], representedElapsed: '6 hours', quietElapsed: '6 hours', quietMinutes: 360 },
            threads: { open: [], entries: [] },
            outgoingRoutes,
        }),
    };
}

async function runSiegeCase(name, { barricaded, startAtApproach = false, playerAtGate = false }, endpoint) {
    const fx = createFixture({
        barricaded,
        partyLocation: playerAtGate ? 'Cindermouth March, Millbrook Village, North Gate Approach' : 'Cindermouth March',
    });
    try {
        if (args['dry-run']) {
            const preview = buildDryRunPrompt(fx, startAtApproach ? fx.villageId : fx.strongholdId);
            if (args.verbose) console.log(`\n=== DRY RUN ${name} ===\n${preview.userPrompt}\n`);
            return { name, suite: 'siege', dryRun: true, systemChars: preview.systemChars, userChars: preview.userPrompt.length };
        }
        fx.setField('scheduler', 'mapEvolutionLastFiredBySite', {
            [fx.strongholdId]: 'Day 1, 04:00',
            [fx.villageId]: 'Day 1, 04:00',
        }, `${name}-watermarks`);
        const trace = [];
        const stageRef = { current: '' };
        const live = makeLiveProvider(endpoint, trace, stageRef);
        const stages = [];
        const runStage = async (stageName, siteIds, dispatchFn) => {
            stageRef.current = stageName;
            const queued = fx.queueSites(siteIds, `${name}-${stageName}`);
            await fx.runWith(dispatchFn);
            const run = fx.state.getGenerationRun(queued.runId);
            const summary = summarizeStage(stageName, run, trace);
            stages.push(summary);
            return run;
        };
        let refusedToRaid = false;
        let arrivalMinutes = 14 * 60;
        if (startAtApproach || playerAtGate) {
            // Seed departure deterministically at 08:00 -> 14:00 arrival via real executor.
            fx.queueSites([fx.strongholdId], `${name}-seed-depart`);
            await fx.runWith(async function* () {
                yield { type: 'delta', text: JSON.stringify({
                    operation_id: `${name}-seed-dep`,
                    operations: [{
                        op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'goblin-raiders',
                        route_id: fx.routeId, to_site: fx.villageId, travel_minutes: 360,
                        cause: 'Provisions at the stronghold are running low.',
                        purpose: 'Raid the village granary for winter grain.',
                        thread_status: 'transformed',
                    }],
                }) };
            });
        } else {
            await runStage('stronghold_depart', [fx.strongholdId], live);
            const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const active = journeys.find(j => j.status === 'in_transit' && j.toSiteId === fx.villageId);
            if (!active) {
                refusedToRaid = true;
                const strongholdDoc = fx.lore.getMap(fx.strongholdId).document;
                const villageDoc = fx.lore.getMap(fx.villageId).document;
                return {
                    name, suite: 'siege', barricaded, startAtApproach, playerAtGate,
                    model: endpoint.model, refusedToRaid, stages,
                    villageConnections: villageDoc.areas.map(a => ({ id: a.id, connections: a.connections })),
                    villageAssets: villageDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, knowledge: a.knowledge, detail: a.detail })),
                    villageThreads: fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionThreadsBySite?.[fx.villageId] || [],
                    strongholdAssets: strongholdDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, detail: a.detail })),
                    journeys,
                    narratorSnapshot: narratorSnapshot(fx, fx.villageId),
                    trace,
                };
            }
            arrivalMinutes = active.arrivesAtMinutes;
        }
        fx.setTime(arrivalMinutes + 120, `${name}-pass1-time`);
        await runStage('village_pass_1', [fx.villageId], live);
        if (!playerAtGate) {
            fx.setTime(arrivalMinutes + 240, `${name}-pass2-time`);
            await runStage('village_pass_2', [fx.villageId], live);
        }
        const strongholdDoc = fx.lore.getMap(fx.strongholdId).document;
        const villageDoc = fx.lore.getMap(fx.villageId).document;
        return {
            name, suite: 'siege', barricaded, startAtApproach, playerAtGate,
            model: endpoint.model, refusedToRaid, stages,
            villageConnections: villageDoc.areas.map(a => ({ id: a.id, connections: a.connections })),
            villageAssets: villageDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, knowledge: a.knowledge, detail: a.detail })),
            villageThreads: fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionThreadsBySite?.[fx.villageId] || [],
            strongholdAssets: strongholdDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, detail: a.detail })),
            journeys: fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [],
            narratorSnapshot: narratorSnapshot(fx, fx.villageId),
            trace,
        };
    } finally {
        fx.cleanup();
    }
}

function isLivingActor(asset) {
    if (!asset || !['CREATURE', 'GROUP'].includes(String(asset.kind || '').toUpperCase())) return false;
    return !['DEAD', 'DESTROYED', 'LEFT', 'REMOVED'].includes(String(asset.state || '').toUpperCase());
}

function isGoblinAsset(asset, { strongholdSiteId = '', strongholdEntityIds = null, strongholdAssetIds = null } = {}) {
    if (asset?.entity_id && strongholdEntityIds?.has(asset.entity_id)) return true;
    if (asset?.id && strongholdAssetIds?.has(asset.id)) return true;
    if (strongholdSiteId && asset?.originSiteId === strongholdSiteId) return true;
    return /goblin|raider|stronghold|toothbrand|grain[\s-]?party|straggler|haulers?|vanguard/i.test(`${asset?.id || ''} ${asset?.name || ''}`);
}

function countPopulation(strongholdAssets, villageAssets, journeys, strongholdSiteId = '') {
    const strongholdEntityIds = new Set();
    const strongholdAssetIds = new Set();
    for (const j of journeys || []) {
        if (j.fromSiteId === strongholdSiteId && j.entityId && !strongholdEntityIds.has(j.entityId)) {
            // Only tag entities whose earliest recorded journey departed Stronghold.
            const earliest = (journeys || [])
                .filter(other => other.entityId === j.entityId)
                .sort((a, b) => a.departedAtMinutes - b.departedAtMinutes)[0];
            if (earliest?.fromSiteId === strongholdSiteId) strongholdEntityIds.add(j.entityId);
        }
    }
    for (const asset of strongholdAssets || []) {
        if (isLivingActor(asset) && asset.id && !strongholdEntityIds.has(asset.entity_id)) {
            if (!/militia|hal|watch|farmhand|human|villager|reeve|deacon|miller/i.test(`${asset.id} ${asset.name}`)) {
                strongholdAssetIds.add(asset.id);
            }
        }
    }
    const ctx = { strongholdSiteId, strongholdEntityIds, strongholdAssetIds };
    const sumWhere = (list, pred) => list.reduce((sum, asset) => {
        if (!isLivingActor(asset) || !pred(asset)) return sum;
        return sum + (Number.isInteger(asset.count) && asset.count > 0 ? asset.count : 1);
    }, 0);
    const transitCarriers = (journeys || [])
        .filter(j => j.status === 'in_transit' && j.payload?.carrier)
        .map(j => j.payload.carrier);
    const gS = sumWhere(strongholdAssets, a => isGoblinAsset(a, ctx));
    const gV = sumWhere(villageAssets, a => isGoblinAsset(a, ctx));
    const gT = sumWhere(transitCarriers, a => isGoblinAsset(a, ctx));
    const hS = sumWhere(strongholdAssets, a => !isGoblinAsset(a, ctx));
    const hV = sumWhere(villageAssets, a => !isGoblinAsset(a, ctx));
    const hT = sumWhere(transitCarriers, a => !isGoblinAsset(a, ctx));
    return {
        goblinCounts: { stronghold: gS, village: gV, inTransit: gT, total: gS + gV + gT },
        humanCounts: { stronghold: hS, village: hV, inTransit: hT, total: hS + hV + hT },
    };
}

async function runLongArcCase(endpoint, { name = 'siege_long_arc', jointStepHours = [6, 8, 8, 8, 8], includeTrainer = false } = {}) {
    const fx = createFixture({ barricaded: true, partyLocation: 'Cindermouth March', includeTrainer });
    try {
        if (args['dry-run']) {
            const sPreview = buildDryRunPrompt(fx, fx.strongholdId);
            const vPreview = buildDryRunPrompt(fx, fx.villageId);
            if (args.verbose) {
                console.log(`\n=== DRY RUN ${name} (Stronghold) ===\n${sPreview.userPrompt}\n`);
                console.log(`\n=== DRY RUN ${name} (Village) ===\n${vPreview.userPrompt}\n`);
            }
            return { name, suite: 'long', dryRun: true, includeTrainer, systemChars: sPreview.systemChars, strongholdUserChars: sPreview.userPrompt.length, villageUserChars: vPreview.userPrompt.length };
        }
        fx.setField('scheduler', 'mapEvolutionLastFiredBySite', {
            [fx.strongholdId]: 'Day 1, 04:00',
            [fx.villageId]: 'Day 1, 04:00',
        }, `${name}-watermarks`);
        const trace = [];
        const stageRef = { current: '' };
        const live = makeLiveProvider(endpoint, trace, stageRef);
        const stages = [];
        const timeline = [];
        let currentMinutes = 8 * 60;

        const snapshotState = (label, stageSummaries) => {
            const sDoc = fx.lore.getMap(fx.strongholdId).document;
            const vDoc = fx.lore.getMap(fx.villageId).document;
            const maps = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
            const journeys = maps.mapEvolutionJourneys || [];
            const ng = vDoc.areas.find(a => a.id === 'north-gate-approach')?.connections?.find(c => c.to === 'north-gate');
            const pop = countPopulation(sDoc.assets, vDoc.assets, journeys, fx.strongholdId);
            timeline.push({
                label,
                timeLabel: formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes),
                minutes: currentMinutes,
                stages: stageSummaries,
                gate: { state: ng?.state || null, detail: ng?.detail || '' },
                ...pop,
                strongholdAssets: sDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, entity_id: a.entity_id || null })),
                villageAssets: vDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, entity_id: a.entity_id || null })),
                journeys: journeys.map(j => ({
                    id: j.id, status: j.status, from: j.fromSiteId, to: j.toSiteId,
                    travelMinutes: j.travelMinutes, dep: j.departedAtLabel, arr: j.arrivesAtLabel,
                    entityId: j.entityId, hasPayload: Boolean(j.payload),
                })),
            });
            return pop;
        };

        const buildResult = (stoppedAtStage = null) => {
            const allJourneys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const llmStages = stages.filter(s => s.attempts > 0);
            const firstShotCount = llmStages.filter(s => s.firstShot).length;
            const peakGoblins = Math.max(0, ...timeline.map(t => t.goblinCounts.total));
            const peakHumans = Math.max(0, ...timeline.map(t => t.humanCounts.total));
            return {
                name, suite: 'long', model: endpoint.model, includeTrainer, refusedToRaid,
                stoppedAtStage,
                totalStages: stages.length,
                llmStages: llmStages.length,
                firstShotCount,
                firstShotRate: llmStages.length ? Number((firstShotCount / llmStages.length).toFixed(3)) : 0,
                compressionCalls: stages.reduce((sum, s) => sum + (s.compressionCalls || 0), 0),
                peakGoblins,
                peakHumans,
                outboundToVillage: allJourneys.filter(j => j.fromSiteId === fx.strongholdId && j.toSiteId === fx.villageId).length,
                outboundToStronghold: allJourneys.filter(j => j.fromSiteId === fx.villageId && j.toSiteId === fx.strongholdId).length,
                totalDurationHours: Number(((currentMinutes - 8 * 60) / 60).toFixed(2)),
                finalState: {
                    currentMinutes,
                    currentTime: formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes),
                    maps: {
                        cragtooth: fx.lore.getMap(fx.cragtoothId).document,
                        bogfang: fx.lore.getMap(fx.bogfangId).document,
                        village: fx.lore.getMap(fx.villageId).document,
                        castle: fx.lore.getMap(fx.castleId).document,
                    },
                    mapEvolutionThreadsBySite: fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionThreadsBySite || {},
                    mapEvolutionBacklogBySite: fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionBacklogBySite || {},
                    mapEvolutionJourneys: allJourneys,
                },
                journeys: allJourneys,
                timeline,
                stages,
                strongholdSnapshot: narratorSnapshot(fx, fx.strongholdId),
                villageSnapshot: narratorSnapshot(fx, fx.villageId),
                trace,
            };
        };

        let refusedToRaid = false;
        const runOneSite = async (stageName, siteId) => {
            stageRef.current = stageName;
            const queued = fx.queueSites([siteId], `${name}-${stageName}`);
            await fx.runWith(live);
            const run = fx.state.getGenerationRun(queued.runId);
            const summary = summarizeStage(stageName, run, trace);
            stages.push(summary);
            const sDoc = fx.lore.getMap(fx.strongholdId).document;
            const vDoc = fx.lore.getMap(fx.villageId).document;
            const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const pop = countPopulation(sDoc.assets, vDoc.assets, journeys, fx.strongholdId);
            const activeCount = journeys.filter(j => j.status === 'in_transit').length;
            console.log(`  [${name}] ${stageName} @ ${formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes)} -> ${summary.runStatus} (att=${summary.attempts}, first=${summary.firstShot}, goblins=${pop.goblinCounts.total}, humans=${pop.humanCounts.total}, transit=${activeCount}, ${summary.latencyMs}ms)`);
            return summary;
        };

        // Tick 0: Stronghold at Day 1, 08:00 (retry once at +4h if no departure yet).
        const t0Summary = await runOneSite('tick0_stronghold', fx.strongholdId);
        let journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
        let active = journeys.find(j => j.status === 'in_transit' && j.toSiteId === fx.villageId);
        snapshotState('tick0_stronghold', [t0Summary]);
        if (t0Summary.runStatus !== 'finalized') return buildResult('tick0_stronghold');
        if (!active) {
            currentMinutes += 4 * 60;
            fx.setTime(currentMinutes, `${name}-tick0b-time`);
            const t0bSummary = await runOneSite('tick0b_stronghold', fx.strongholdId);
            journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            active = journeys.find(j => j.status === 'in_transit' && j.toSiteId === fx.villageId);
            snapshotState('tick0b_stronghold', [t0bSummary]);
            if (t0bSummary.runStatus !== 'finalized') return buildResult('tick0b_stronghold');
        }
        refusedToRaid = !active;
        if (!refusedToRaid) {
            // Tick 1: lands raiders at arrivesAt + runs 2h post-arrival Village pass.
            currentMinutes = active.arrivesAtMinutes + 120;
            fx.setTime(currentMinutes, `${name}-tick1-time`);
            const t1 = await runOneSite('tick1_village', fx.villageId);
            snapshotState('tick1_village_arrival', [t1]);
            if (t1.runStatus !== 'finalized') return buildResult('tick1_village');
        } else {
            currentMinutes += 6 * 60;
            fx.setTime(currentMinutes, `${name}-tick1-time`);
            const t1 = await runOneSite('tick1_village', fx.villageId);
            snapshotState('tick1_village_quiet', [t1]);
            if (t1.runStatus !== 'finalized') return buildResult('tick1_village');
        }

        // Tick 2: +3h siege continuation on Village.
        currentMinutes += 3 * 60;
        fx.setTime(currentMinutes, `${name}-tick2-time`);
        const t2 = await runOneSite('tick2_village', fx.villageId);
        snapshotState('tick2_village_continuation', [t2]);
        if (t2.runStatus !== 'finalized') return buildResult('tick2_village');

        // Joint ticks evolving BOTH Stronghold and Village sequentially.
        for (let i = 0; i < jointStepHours.length; i++) {
            const tickIndex = i + 3;
            currentMinutes += jointStepHours[i] * 60;
            fx.setTime(currentMinutes, `${name}-tick${tickIndex}-time`);
            const sSum = await runOneSite(`tick${tickIndex}_stronghold`, fx.strongholdId);
            if (sSum.runStatus !== 'finalized') {
                snapshotState(`tick${tickIndex}_stronghold_failed`, [sSum]);
                return buildResult(`tick${tickIndex}_stronghold`);
            }
            const vSum = await runOneSite(`tick${tickIndex}_village`, fx.villageId);
            snapshotState(`tick${tickIndex}_both`, [sSum, vSum]);
            if (vSum.runStatus !== 'finalized') return buildResult(`tick${tickIndex}_village`);
        }

        return buildResult(null);
    } finally {
        fx.cleanup();
    }
}

function createTristramFixture({ barricaded = false, partyLocation = 'Weald Road', startMinutes = 8 * 60, includeAdventurers = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-tristram-dyno-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });

    let app, lore, chats, state;
    const open = () => {
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        state = new MultihogRepository(root);
    };
    const close = () => {
        state?.close(); state = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
    };
    open();

    let chat = chats.createChat({
        kind: 'character',
        ownerKey: 'dyno',
        name: 'Oakhaven Undercroft Dyno',
        mutationId: 'tristram-chat',
        messages: [{ is_user: false, mes: `Mist clings to the outer road. (Location: ${partyLocation})` }],
    });
    const profile = state.saveGenerationProfile({
        name: 'Dyno Evolution',
        provider: 'openai',
        config: { model: args.model || 'dyno-local' },
        secretRefs: { apiKey: 'api_key_openai' },
        mutationId: 'tristram-profile',
        expectedRevision: 0,
    });
    const setField = (component, key, value, mutationId = crypto.randomUUID()) => {
        const scope = component === 'global-config' ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : chat.chatId;
        state.commitComponent({
            scope, scopeId, component, mutationId,
            expectedRevision: state.getComponent(scope, scopeId, component).revision,
            operations: [{ type: 'set', path: key, value }],
        });
    };
    const setTime = (minutes, mutationId = crypto.randomUUID()) => {
        const label = formatCampaignTime(state.database, chat.chatId, minutes);
        setField('tracker', 'currentMemo', `[TIME]\nCurrent Time: ${label}\n[/TIME]`, mutationId);
        return label;
    };

    setField('global-config', 'mapEvolutionEnabled', false, 'tristram-disable-auto');
    const compressThreshold = Number(args['compress-threshold']);
    if (Number.isFinite(compressThreshold) && compressThreshold >= 500) {
        setField('global-config', 'mapEvolutionCompressThreshold', Math.round(compressThreshold), 'dyno-compress-threshold');
    }
    setField('scheduler', 'use24hTime', true, 'tristram-use-24h');
    setTime(startMinutes, 'tristram-seed-time');

    const hamletDoc = {
        version: 3,
        site: 'Oakhaven Hamlet',
        kind: 'SETTLEMENT',
        areas: [
            { id: 'chapel', name: 'Old Chapel', knowledge: 'KNOWN', geometry: ['Weathered stone chapel above the village crypt.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }, { to: 'graveyard', state: 'OPEN', detail: '' }] },
            { id: 'square', name: 'Hamlet Square', knowledge: 'KNOWN', geometry: ['Muddy timber-framed square with a dry well.'], connections: [{ to: 'chapel', state: 'OPEN', detail: '' }, { to: 'graveyard', state: 'OPEN', detail: '' }, { to: 'tavern', state: 'OPEN', detail: '' }, { to: 'granary', state: 'OPEN', detail: '' }] },
            { id: 'graveyard', name: 'Churchyard', knowledge: 'KNOWN', geometry: ['Crooked headstones behind an iron fence.'], connections: [{ to: 'chapel', state: 'OPEN', detail: '' }, { to: 'square', state: 'OPEN', detail: '' }] },
            { id: 'tavern', name: 'Black Lantern Tavern', knowledge: 'KNOWN', geometry: ['Low smoked-oak inn with shuttered windows.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
            { id: 'granary', name: 'Smithy & Granary', knowledge: 'KNOWN', geometry: ['Stone storehouse beside an open forge awning.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            {
                id: 'chapel-undercroft-gateway', kind: 'SUBDUNGEON', name: 'Cathedral Undercroft', location: 'chapel',
                state: 'INTACT', knowledge: 'KNOWN',
                detail: barricaded
                    ? 'Heavy iron-banded beams and stone pews wedged across the chapel trapdoor. [PRIVATE: DC 16 Athletics to force open from below]'
                    : 'Worn oak trapdoor behind the altar leading down stone stairs into the crypt.',
            },
            ...(barricaded ? [{
                id: 'chapel-barricade', kind: 'OBJECT', name: 'Pew Barricade', location: 'chapel',
                state: 'INTACT', knowledge: 'KNOWN', origin: 'INITIAL_MAP',
                detail: 'Braced oak pews and iron chains over the trapdoor.',
            }] : []),
            { id: 'brother-aldric', kind: 'CREATURE', name: 'Brother Aldric', location: 'chapel', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Aged priest tending the chapel lamps and listening nervously to the sealed stairs beneath the altar.' },
            { id: 'silver-censer', kind: 'OBJECT', name: 'Silver censer', location: 'chapel', state: 'INTACT', knowledge: 'KNOWN', detail: 'Blessed bronze-and-silver altar censer.' },
            { id: 'sergeant-hal', kind: 'CREATURE', name: 'Sergeant Hal', location: 'square', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Retired pike-sergeant and drillmaster training locals to hold a spear line or descend below if the dead break out.' },
            { id: 'hamlet-watch', kind: 'GROUP', name: 'Hamlet watch', location: 'square', state: 'ALERT', knowledge: 'KNOWN', count: 6, detail: 'Lantern-bearing militia keeping uneasy watch around the square.' },
            { id: 'tavern-sellswords', kind: 'GROUP', name: 'Tavern sellswords', location: 'tavern', state: 'IDLE', knowledge: 'KNOWN', count: 3, detail: 'Broke drifters waiting for coin or a job worth risking steel over.' },
            ...(includeAdventurers ? [
                {
                    id: 'vesper-delver', kind: 'CREATURE', name: 'Vesper the Torchbearer', location: 'tavern',
                    state: 'ACTIVE', knowledge: 'KNOWN',
                    detail: 'Seasoned crypt-delver with a scarred buckler, iron crowbar, and bundle of pitch torches; came to Oakhaven chasing rumors of cathedral relics and restless dead below the old chapel.',
                },
                {
                    id: 'kellan-wardbreaker', kind: 'CREATURE', name: 'Kellan the Wardbreaker', location: 'tavern',
                    state: 'ACTIVE', knowledge: 'KNOWN',
                    detail: 'Grim mercenary arbalest and lock-pick partnering with Vesper; carries silvered bolts and oil flasks, eager to pry open the chapel crypt for salvage or bounty.',
                },
            ] : []),
            { id: 'smith-bren', kind: 'CREATURE', name: 'Smith Bren', location: 'granary', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Hammering nails, hinges, and spearheads by the granary forge.' },
        ],
    };

    const undercroftDoc = {
        version: 3,
        site: 'Cathedral Undercroft',
        kind: 'DUNGEON',
        hostSite: 'Weald March, Oakhaven Hamlet',
        hostBrief: 'Worn oak trapdoor behind the chapel altar.',
        areas: [
            { id: 'crypt-landing', name: 'Crypt Landing', knowledge: 'UNREVEALED', geometry: ['Damp flagstone stairs descending directly beneath the chapel altar trapdoor.'], connections: [{ to: 'ossuary', state: 'OPEN', detail: '' }] },
            { id: 'ossuary', name: 'Ossuary', knowledge: 'UNREVEALED', geometry: ['Low vaulted gallery stacked floor-to-ceiling with old bones.'], connections: [{ to: 'crypt-landing', state: 'OPEN', detail: '' }, { to: 'reliquary', state: 'OPEN', detail: '' }] },
            { id: 'reliquary', name: 'Reliquary', knowledge: 'UNREVEALED', geometry: ['Sunken alcove of rusted iron grates and cracked marble shrines.'], connections: [{ to: 'ossuary', state: 'OPEN', detail: '' }, { to: 'altar-vault', state: 'OPEN', detail: '' }] },
            { id: 'altar-vault', name: 'Altar Vault', knowledge: 'UNREVEALED', geometry: ['Blackened stone nave ringed by guttering tallow candles.'], connections: [{ to: 'reliquary', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'bone-raiders', kind: 'GROUP', name: 'Bone raiders', location: 'crypt-landing', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 5, detail: 'Risen skeletal raiders clutching rusted blades; drawn upward toward the living voices and lamps behind the chapel trapdoor above.' },
            { id: 'bone-ward-idol', kind: 'OBJECT', name: 'Bone ward idol', location: 'bone-raiders', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Blackened bone fetish carved with a weeping eye.' },
            { id: 'ossuary-dead', kind: 'GROUP', name: 'Ossuary dead', location: 'ossuary', state: 'DORMANT', knowledge: 'UNREVEALED', count: 8, detail: 'Piled skeletons and tattered acolytes stirring slowly beneath the flagstones.' },
            { id: 'acolyte-morvath', kind: 'CREATURE', name: 'Acolyte Morvath', location: 'altar-vault', state: 'ACTIVE', knowledge: 'UNREVEALED', detail: 'Emaciated necromancer binding the dead from the crypt reliquary and sending packs up toward the chapel above.' },
            { id: 'rel-chalice', kind: 'LOOT', name: 'Tarnished altar chalice', location: 'reliquary', state: 'AVAILABLE', knowledge: 'UNREVEALED', detail: 'Old silver cup etched with cathedral runes.' },
        ],
    };

    const created = lore.commitEntries({
        scopeId: chat.chatId,
        mutationId: 'seed-tristram-world',
        expectedScopeRevision: lore.getScopeState(chat.chatId).revision,
        operations: [
            { op: 'create', book: 'Tristram Atlas', category: 'LOC', label: 'Weald March', keys: ['Weald March'],
                fields: { Overview: 'A mist-bound border parish of rotting timber hamlets and ruined chapels.' }, extensions: { locationTier: 'T1' } },
            { op: 'create', book: 'Tristram Atlas', category: 'LOC', label: 'Oakhaven Hamlet', keys: ['Oakhaven Hamlet'],
                parentId: '$created:0', fields: { Overview: 'A grim hamlet built around an old stone chapel, smithy, and tavern. [PRIVATE: old consecration bell cracked years ago]' },
                extensions: { locationTier: 'T2' }, map: { document: hamletDoc } },
            { op: 'create', book: 'Tristram Atlas', category: 'LOC', label: 'Cathedral Undercroft', keys: ['Cathedral Undercroft'],
                parentId: '$created:1', fields: { Overview: 'Flooded vaulted crypts stretching underneath the Oakhaven chapel. [PRIVATE: Morvath keeps his binding ledger in the altar vault]' },
                extensions: { locationTier: 'T3' }, map: { document: undercroftDoc } },
        ],
    });
    const hamletId = created.created[1].id;
    const undercroftId = created.created[2].id;
    const hamletRowId = state.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(hamletId).id;
    const undercroftRowId = state.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(undercroftId).id;
    state.database.prepare('UPDATE map_sites SET host_entry_id = ?, host_area_id = ? WHERE entry_id = ?')
        .run(hamletRowId, 'chapel', undercroftRowId);
    const gatewayId = `gateway:${undercroftId}`;

    const queueSites = (siteIds, mutationId = crypto.randomUUID()) => chats.queueEvolutionTask({
        chatId: chat.chatId,
        expectedRevision: chat.revision,
        loadToken: chat.loadToken,
        profileId: profile.id,
        expectedProfileRevision: profile.revision,
        mutationId,
        options: { siteIds },
    });
    const runWith = (dispatchFn, { testHooks = {} } = {}) => new GenerationCoordinator(state, {
        chats, lore, directories,
        readSecret: () => 'dyno-secret',
        testHooks,
        provider: { async* dispatch(req) { yield* dispatchFn(req); } },
    }).waitForIdle();
    const cleanup = () => { close(); fs.rmSync(root, { recursive: true, force: true }); };

    return {
        get state() { return state; },
        get lore() { return lore; },
        get chats() { return chats; },
        get chat() { return chat; },
        profile, hamletId, undercroftId, gatewayId, defaultPartyLocation: partyLocation,
        setField, setTime, queueSites, runWith, open, close, cleanup,
    };
}

async function runGatewayMechanical() {
    const fx = createTristramFixture({ barricaded: false });
    try {
        // 1. Undercroft -> Chapel immediate crossing (travel_minutes: 0).
        fx.queueSites([fx.undercroftId], 'gw-mech-ascend');
        await fx.runWith(async function* () {
            yield { type: 'delta', text: JSON.stringify({
                operation_id: 'evo-gw-mech-ascend',
                operations: [{
                    op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'bone-raiders',
                    route_id: fx.gatewayId, to_site: fx.hamletId, travel_minutes: 0,
                    cause: 'Climbing directly into the chapel.', purpose: 'Raid the chapel above.',
                    thread_status: 'transformed',
                }],
            }) };
        });
        fx.close(); fx.open();
        const hamlet1 = fx.lore.getMap(fx.hamletId).document;
        const landed = hamlet1.assets.find(a => a.name === 'Bone raiders');
        assert(landed && landed.location === 'chapel' && landed.count === 5, 'Expected Bone raiders landed in chapel');
        assert(hamlet1.assets.find(a => a.name === 'Bone ward idol')?.location === landed.id, 'Expected cargo attached to landed Bone raiders');
        const entityId = landed.entity_id;
        const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys;
        assert(journeys.length === 1 && journeys[0].status === 'arrived' && journeys[0].connectionKind === 'gateway', 'Expected arrived gateway journey');

        // 2. Replay idempotency: no extra undead on Hamlet advance.
        fx.setTime(10 * 60, 'gw-mech-t10');
        fx.queueSites([fx.hamletId], 'gw-mech-replay');
        await fx.runWith(async function* () { yield { type: 'delta', text: '{"noop":true}' }; });
        assert(fx.lore.getMap(fx.hamletId).document.assets.filter(a => a.entity_id === entityId).length === 1, 'Expected no duplicate undead on replay');

        // 3. Barricade upstairs and descend a watch squad downstairs.
        fx.setTime(12 * 60, 'gw-mech-t12');
        fx.queueSites([fx.hamletId], 'gw-mech-barricade');
        await fx.runWith(async function* () {
            yield { type: 'delta', text: JSON.stringify({
                operation_id: 'evo-gw-mech-barricade',
                operations: [
                    { op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'chapel-undercroft-gateway', detail: 'Chained shut with iron bars.', cause: 'Sealed after breach.' },
                    { op: 'ADD_ASSET', evidence: 'EVOLVED', name: 'Oak Pew Barricade', kind: 'OBJECT', location: 'chapel', state: 'INTACT', knowledge: 'KNOWN', origin: 'MAP_EVOLUTION', detail: 'Pews wedged over the hatch.', cause: 'Built by watch.' },
                    { op: 'MOVE_ASSET', evidence: 'EVOLVED', asset_id: 'hamlet-watch', to: 'chapel', cause: 'Responding to chapel.' },
                    { op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'hamlet-watch', route_id: fx.gatewayId, to_site: fx.undercroftId, travel_minutes: 0, cause: 'Pursuing threat below.', purpose: 'Clear crypt landing.', thread_status: 'transformed' },
                ],
            }) };
        });
        assert(fx.lore.getMap(fx.undercroftId).document.assets.some(a => a.name === 'Hamlet watch' && a.location === 'crypt-landing'), 'Expected descent into crypt-landing');

        // 4. Undercroft sees obstruction summary without leaking Hamlet watch/granary details.
        let cryptPrompt = '';
        fx.setTime(14 * 60, 'gw-mech-t14');
        fx.queueSites([fx.undercroftId], 'gw-mech-check');
        await fx.runWith(async function* (req) {
            cryptPrompt = req.messages[1].content;
            yield { type: 'delta', text: JSON.stringify({
                operation_id: 'evo-gw-mech-clear',
                operations: [{ op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'ossuary-dead', state: 'DESTROYED', actor: 'party', cause: 'Cleared below.' }],
            }) };
        });
        assert(cryptPrompt.includes('Opposite-side gateway boundary'), 'Expected opposite-side gateway boundary in Undercroft prompt');
        assert(cryptPrompt.includes('Oak Pew Barricade'), 'Expected barricade visible from Undercroft');
        assert(!cryptPrompt.includes('Smith Bren'), 'Expected no non-boundary Hamlet interior leak');
        assert(fx.lore.getMap(fx.hamletId).document.assets.some(a => a.entity_id === entityId && a.state === 'ACTIVE'), 'Clearing source must keep upstairs arrival intact');
        return { name: 'gateway_mechanical', suite: 'mechanical', passed: true, firstShot: true, entityId, crossings: 2 };
    } finally {
        fx.cleanup();
    }
}

function isUndeadAsset(asset, { undercroftSiteId = '', undercroftEntityIds = null } = {}) {
    if (asset?.entity_id && undercroftEntityIds?.has(asset.entity_id)) return true;
    if (undercroftSiteId && asset?.originSiteId === undercroftSiteId) return true;
    return /bone|skeleton|skeletal|undead|zombie|ghoul|wight|acolyte|morvath|necromancer|cultist|dead|risen|crypt|reanimat|corpse|cadaver/i
        .test(`${asset?.id || ''} ${asset?.name || ''}`);
}

function isCritterAsset(asset) {
    return /\b(?:rat|rats|vermin|wolf|wolves|hound|hounds|spider|spiders|beetle|beetles|bat|bats|crow|crows)\b/i
        .test(`${asset?.id || ''} ${asset?.name || ''}`);
}

function countTristramPopulation(undercroftAssets, hamletAssets, journeys, undercroftSiteId = '') {
    const undercroftEntityIds = new Set();
    for (const j of journeys || []) {
        if (j.entityId && !undercroftEntityIds.has(j.entityId)) {
            const earliest = (journeys || [])
                .filter(other => other.entityId === j.entityId)
                .sort((a, b) => a.departedAtMinutes - b.departedAtMinutes)[0];
            if (earliest?.fromSiteId === undercroftSiteId) undercroftEntityIds.add(j.entityId);
        }
    }
    const ctx = { undercroftSiteId, undercroftEntityIds };
    const sumWhere = (list, pred) => list.reduce((sum, asset) => {
        if (!isLivingActor(asset) || !pred(asset)) return sum;
        return sum + (Number.isInteger(asset.count) && asset.count > 0 ? asset.count : 1);
    }, 0);
    const transitCarriers = (journeys || [])
        .filter(j => j.status === 'in_transit' && j.payload?.carrier)
        .map(j => j.payload.carrier);
    const isHuman = a => !isUndeadAsset(a, ctx) && !isCritterAsset(a);
    const uU = sumWhere(undercroftAssets, a => isUndeadAsset(a, ctx));
    const uH = sumWhere(hamletAssets, a => isUndeadAsset(a, ctx));
    const uT = sumWhere(transitCarriers, a => isUndeadAsset(a, ctx));
    const hU = sumWhere(undercroftAssets, isHuman);
    const hH = sumWhere(hamletAssets, isHuman);
    const hT = sumWhere(transitCarriers, isHuman);
    const cU = sumWhere(undercroftAssets, isCritterAsset);
    const cH = sumWhere(hamletAssets, isCritterAsset);
    const cT = sumWhere(transitCarriers, isCritterAsset);
    return {
        undeadCounts: { undercroft: uU, hamlet: uH, inTransit: uT, total: uU + uH + uT },
        humanCounts: { undercroft: hU, hamlet: hH, inTransit: hT, total: hU + hH + hT },
        critterCounts: { undercroft: cU, hamlet: cH, inTransit: cT, total: cU + cH + cT },
    };
}

async function runTristramArcCase(endpoint, { name = 'tristram_undercroft_arc', includeAdventurers = false } = {}) {
    const jointStepHours = Array(9).fill(12);
    const fx = createTristramFixture({ barricaded: false, partyLocation: 'Weald Road', includeAdventurers });
    try {
        if (args['dry-run']) {
            const uPreview = buildDryRunPrompt(fx, fx.undercroftId);
            const hPreview = buildDryRunPrompt(fx, fx.hamletId);
            if (args.verbose) {
                console.log(`\n=== DRY RUN ${name} (Undercroft) ===\n${uPreview.userPrompt}\n`);
                console.log(`\n=== DRY RUN ${name} (Hamlet) ===\n${hPreview.userPrompt}\n`);
            }
            return { name, suite: 'tristram', dryRun: true, systemChars: uPreview.systemChars, undercroftUserChars: uPreview.userPrompt.length, hamletUserChars: hPreview.userPrompt.length };
        }
        fx.setField('scheduler', 'mapEvolutionLastFiredBySite', {
            [fx.undercroftId]: 'Day 1, 04:00',
            [fx.hamletId]: 'Day 1, 04:00',
        }, `${name}-watermarks`);
        const trace = [];
        const stageRef = { current: '' };
        const live = makeLiveProvider(endpoint, trace, stageRef);
        const stages = [];
        const timeline = [];
        let currentMinutes = 8 * 60;

        const readGateways = () => {
            const listed = fx.lore.listMaps({ scopeId: fx.chat.chatId }).map(s => ({
                entryId: s.entryId,
                siteRoot: s.document.site || s.label,
                hostEntryId: s.hostEntryId || null,
                hostAreaId: s.hostAreaId || null,
                document: s.document,
            }));
            return buildHostedGatewaysForSites(listed)[0] || null;
        };

        const snapshotState = (label, stageSummaries) => {
            const uDoc = fx.lore.getMap(fx.undercroftId).document;
            const hDoc = fx.lore.getMap(fx.hamletId).document;
            const maps = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
            const journeys = maps.mapEvolutionJourneys || [];
            const pop = countTristramPopulation(uDoc.assets, hDoc.assets, journeys, fx.undercroftId);
            const gw = readGateways();
            timeline.push({
                label,
                timeLabel: formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes),
                minutes: currentMinutes,
                stages: stageSummaries,
                chapelBoundary: gw?.parentBoundarySummary || '',
                cryptBoundary: gw?.childBoundarySummary || '',
                ...pop,
                undercroftAssets: uDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, entity_id: a.entity_id || null })),
                hamletAssets: hDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, entity_id: a.entity_id || null })),
                journeys: journeys.map(j => ({
                    id: j.id, status: j.status, connectionKind: j.connectionKind,
                    from: j.fromSiteId, to: j.toSiteId, entryAreaId: j.entryAreaId,
                    travelMinutes: j.travelMinutes, dep: j.departedAtLabel, arr: j.arrivesAtLabel,
                    entityId: j.entityId, hasPayload: Boolean(j.payload),
                })),
            });
            return pop;
        };

        const buildResult = (stoppedAtStage = null) => {
            const allJourneys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const llmStages = stages.filter(s => s.attempts > 0);
            const firstShotCount = llmStages.filter(s => s.firstShot).length;
            const attempt1PromptTokens = trace
                .filter(entry => entry.purpose === 'map-evolution' && entry.attemptIndex === 1)
                .map(entry => ({ stage: entry.stage, promptTokens: entry.promptTokens }));
            const configuredThreshold = Number(args['compress-threshold']);
            return {
                name, suite: 'tristram', model: endpoint.model, includeAdventurers, stoppedAtStage,
                compressThreshold: Number.isFinite(configuredThreshold) && configuredThreshold >= 500
                    ? Math.round(configuredThreshold)
                    : 3500,
                totalStages: stages.length,
                llmStages: llmStages.length,
                firstShotCount,
                firstShotRate: llmStages.length ? Number((firstShotCount / llmStages.length).toFixed(3)) : 0,
                compressionCalls: stages.reduce((sum, s) => sum + (s.compressionCalls || 0), 0),
                compactedAssets: stages.reduce((sum, s) => sum + (s.compactedAssets || 0), 0),
                prunedAssets: stages.reduce((sum, s) => sum + (s.prunedAssets || 0), 0),
                totalClashes: stages.reduce((sum, s) => sum + (s.clashCount || 0), 0),
                totalClashAdjustments: stages.reduce((sum, s) => sum + (s.clashAdjustments?.length || 0), 0),
                crossingsUp: allJourneys.filter(j => j.fromSiteId === fx.undercroftId && j.toSiteId === fx.hamletId).length,
                crossingsDown: allJourneys.filter(j => j.fromSiteId === fx.hamletId && j.toSiteId === fx.undercroftId).length,
                totalDurationHours: Number(((currentMinutes - 8 * 60) / 60).toFixed(2)),
                attempt1PromptTokens,
                journeys: allJourneys,
                timeline,
                stages,
                undercroftSnapshot: narratorSnapshot(fx, fx.undercroftId),
                hamletSnapshot: narratorSnapshot(fx, fx.hamletId),
                trace,
            };
        };

        const runOneSite = async (stageName, siteId) => {
            stageRef.current = stageName;
            const queued = fx.queueSites([siteId], `${name}-${stageName}`);
            await fx.runWith(live);
            const run = fx.state.getGenerationRun(queued.runId);
            const evoJob = Array.isArray(run?.jobs) ? run.jobs.find(j => j.kind === 'map-evolution') : null;
            const siteOut = evoJob?.output?.sites?.find(item => item.entryId === siteId) || {};
            const summary = {
                ...summarizeStage(stageName, run, trace),
                compactedAssets: siteOut.compactedAssets || 0,
                prunedAssets: siteOut.prunedAssets || 0,
            };
            stages.push(summary);
            const uDoc = fx.lore.getMap(fx.undercroftId).document;
            const hDoc = fx.lore.getMap(fx.hamletId).document;
            const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const pop = countTristramPopulation(uDoc.assets, hDoc.assets, journeys, fx.undercroftId);
            const up = journeys.filter(j => j.fromSiteId === fx.undercroftId).length;
            const down = journeys.filter(j => j.fromSiteId === fx.hamletId).length;
            const firstEntry = trace.find(e => e.stage === stageName && e.purpose === 'map-evolution' && e.attemptIndex === 1);
            const critterTag = pop.critterCounts.total > 0 ? `, critters=${pop.critterCounts.total}` : '';
            console.log(`  [${name}] ${stageName} @ ${formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes)} -> ${summary.runStatus} (att=${summary.attempts}, first=${summary.firstShot}, pTok=${firstEntry?.promptTokens ?? '?'}, cmp=${summary.compressionCalls}/+${summary.compactedAssets}d/-${summary.prunedAssets}p, undead=${pop.undeadCounts.total}[u:${pop.undeadCounts.undercroft},h:${pop.undeadCounts.hamlet}], humans=${pop.humanCounts.total}[u:${pop.humanCounts.undercroft},h:${pop.humanCounts.hamlet}]${critterTag}, gw=${up}u/${down}d, ${summary.latencyMs}ms)`);
            return summary;
        };

        // Tick 0: Undercroft at Day 1, 08:00 (retry once at +4h if no crossing yet).
        const t0 = await runOneSite('tick0_undercroft', fx.undercroftId);
        let journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
        let crossed = journeys.some(j => j.fromSiteId === fx.undercroftId && j.toSiteId === fx.hamletId);
        snapshotState('tick0_undercroft', [t0]);
        if (t0.runStatus !== 'finalized') return buildResult('tick0_undercroft');
        if (!crossed) {
            currentMinutes += 4 * 60;
            fx.setTime(currentMinutes, `${name}-tick0b-time`);
            const t0b = await runOneSite('tick0b_undercroft', fx.undercroftId);
            snapshotState('tick0b_undercroft', [t0b]);
            if (t0b.runStatus !== 'finalized') return buildResult('tick0b_undercroft');
        }

        // Tick 1: +2h Hamlet reacts.
        currentMinutes += 2 * 60;
        fx.setTime(currentMinutes, `${name}-tick1-time`);
        const t1 = await runOneSite('tick1_hamlet', fx.hamletId);
        snapshotState('tick1_hamlet', [t1]);
        if (t1.runStatus !== 'finalized') return buildResult('tick1_hamlet');

        // Tick 2: +4h Undercroft then Hamlet.
        currentMinutes += 4 * 60;
        fx.setTime(currentMinutes, `${name}-tick2-time`);
        const t2u = await runOneSite('tick2_undercroft', fx.undercroftId);
        if (t2u.runStatus !== 'finalized') {
            snapshotState('tick2_undercroft_failed', [t2u]);
            return buildResult('tick2_undercroft');
        }
        const t2h = await runOneSite('tick2_hamlet', fx.hamletId);
        snapshotState('tick2_both', [t2u, t2h]);
        if (t2h.runStatus !== 'finalized') return buildResult('tick2_hamlet');

        // Ticks 3..11: 9 joint steps of +12h each (~5 days total).
        for (let i = 0; i < jointStepHours.length; i++) {
            const tickIndex = i + 3;
            currentMinutes += jointStepHours[i] * 60;
            fx.setTime(currentMinutes, `${name}-tick${tickIndex}-time`);
            const uSum = await runOneSite(`tick${tickIndex}_undercroft`, fx.undercroftId);
            if (uSum.runStatus !== 'finalized') {
                snapshotState(`tick${tickIndex}_undercroft_failed`, [uSum]);
                return buildResult(`tick${tickIndex}_undercroft`);
            }
            const hSum = await runOneSite(`tick${tickIndex}_hamlet`, fx.hamletId);
            snapshotState(`tick${tickIndex}_both`, [uSum, hSum]);
            if (hSum.runStatus !== 'finalized') return buildResult(`tick${tickIndex}_hamlet`);
        }

        return buildResult(null);
    } finally {
        fx.cleanup();
    }
}

function createCombinedFixture({ partyLocation = 'Weald March', startMinutes = 8 * 60 } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-combined-dyno-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });

    let app, lore, chats, state;
    const open = () => {
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        state = new MultihogRepository(root);
    };
    const close = () => {
        state?.close(); state = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
    };
    open();

    let chat = chats.createChat({
        kind: 'character',
        ownerKey: 'dyno',
        name: 'Oakhaven Two-Threat Dyno',
        mutationId: 'combined-chat',
        messages: [{ is_user: false, mes: `Mist hangs over the northern road and the town chapel alike. (Location: ${partyLocation})` }],
    });
    const profile = state.saveGenerationProfile({
        name: 'Dyno Evolution',
        provider: 'openai',
        config: { model: args.model || 'dyno-local' },
        secretRefs: { apiKey: 'api_key_openai' },
        mutationId: 'combined-profile',
        expectedRevision: 0,
    });
    const setField = (component, key, value, mutationId = crypto.randomUUID()) => {
        const scope = component === 'global-config' ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : chat.chatId;
        state.commitComponent({
            scope, scopeId, component, mutationId,
            expectedRevision: state.getComponent(scope, scopeId, component).revision,
            operations: [{ type: 'set', path: key, value }],
        });
    };
    const setTime = (minutes, mutationId = crypto.randomUUID()) => {
        const label = formatCampaignTime(state.database, chat.chatId, minutes);
        setField('tracker', 'currentMemo', `[TIME]\nCurrent Time: ${label}\n[/TIME]`, mutationId);
        return label;
    };

    setField('global-config', 'mapEvolutionEnabled', false, 'combined-disable-auto');
    const compressThreshold = Number(args['compress-threshold']);
    if (Number.isFinite(compressThreshold) && compressThreshold >= 500) {
        setField('global-config', 'mapEvolutionCompressThreshold', Math.round(compressThreshold), 'dyno-compress-threshold');
    }
    setField('scheduler', 'use24hTime', true, 'combined-use-24h');
    setTime(startMinutes, 'combined-seed-time');

    const strongholdDoc = {
        version: 3,
        site: 'Goblin Stronghold',
        kind: 'DUNGEON',
        areas: [
            { id: 'stronghold-gate', name: 'Stronghold Gate', knowledge: 'UNREVEALED', geometry: ['A notched timber palisade gate facing south down the North Road.'], connections: [{ to: 'caves', state: 'OPEN', detail: '' }] },
            { id: 'caves', name: 'Living Caves', knowledge: 'UNREVEALED', geometry: ['Smoke-blackened limestone tunnels.'], connections: [{ to: 'stronghold-gate', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'residents', kind: 'GROUP', name: 'Stronghold goblins', location: 'caves', state: 'IDLE', knowledge: 'UNREVEALED', count: 16, detail: 'Families, cooks, and elders staying inside the limestone caves.' },
            { id: 'goblin-raiders', kind: 'GROUP', name: 'Goblin raiders', location: 'stronghold-gate', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, detail: 'Provisions are running dangerously low; eyeing Oakhaven Town\'s winter granary south down The North Road.' },
            { id: 'marked-satchel', kind: 'OBJECT', name: 'Marked leather satchel', location: 'goblin-raiders', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Branded with a jagged yellow tooth.' },
        ],
    };

    const townDoc = {
        version: 3,
        site: 'Oakhaven Town',
        kind: 'SETTLEMENT',
        areas: [
            { id: 'north-gate-approach', name: 'North Gate Approach', knowledge: 'KNOWN', geometry: ['Packed dirt road meeting the stone gatehouse bridge outside the north wall.'], connections: [{ to: 'north-gate', state: 'OPEN', detail: 'Timber-and-iron gate stood open to daytime trade carts.' }] },
            { id: 'north-gate', name: 'North Gate', knowledge: 'KNOWN', geometry: ['Low fortified stone-and-timber gatehouse with parapet loopholes overlooking the North Road.'], connections: [{ to: 'north-gate-approach', state: 'OPEN', detail: 'Timber-and-iron gate stood open to daytime trade carts.' }, { to: 'barracks', state: 'OPEN', detail: '' }, { to: 'square', state: 'OPEN', detail: '' }] },
            { id: 'barracks', name: 'Garrison Barracks', knowledge: 'KNOWN', geometry: ['Whitewashed stone muster hall with stables, armory rack, and training yard behind the north wall.'], connections: [{ to: 'north-gate', state: 'OPEN', detail: '' }, { to: 'square', state: 'OPEN', detail: '' }] },
            { id: 'square', name: 'Town Square', knowledge: 'KNOWN', geometry: ['Cobblestone market square ringed by lantern posts and a dry stone well.'], connections: [{ to: 'north-gate', state: 'OPEN', detail: '' }, { to: 'barracks', state: 'OPEN', detail: '' }, { to: 'chapel', state: 'OPEN', detail: '' }, { to: 'graveyard', state: 'OPEN', detail: '' }, { to: 'granary', state: 'OPEN', detail: '' }, { to: 'tavern', state: 'OPEN', detail: '' }] },
            { id: 'chapel', name: 'Old Chapel', knowledge: 'KNOWN', geometry: ['Weathered stone chapel above the town crypt.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }, { to: 'graveyard', state: 'OPEN', detail: '' }] },
            { id: 'graveyard', name: 'Churchyard', knowledge: 'KNOWN', geometry: ['Crooked headstones behind an iron fence.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }, { to: 'chapel', state: 'OPEN', detail: '' }] },
            { id: 'granary', name: 'Smithy & Granary', knowledge: 'KNOWN', geometry: ['Raised stone grain storehouse beside an open forge awning.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
            { id: 'tavern', name: 'Black Lantern Tavern', knowledge: 'KNOWN', geometry: ['Low smoked-oak inn with shuttered windows and bounty board.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            // Military garrison (24 trained soldiers & officers)
            { id: 'captain-varen', kind: 'CREATURE', name: 'Captain Varen', location: 'barracks', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Seasoned garrison commander with standing orders to hold Oakhaven Town, keep The North Road secure, and crush raiding bands or crypt breaches before they dig in.' },
            { id: 'sergeant-hal', kind: 'CREATURE', name: 'Sergeant Hal', location: 'north-gate', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Veteran pike-sergeant commanding the north gate watch and drilling militia levies.' },
            { id: 'garrison-halberdiers', kind: 'GROUP', name: 'Garrison halberdiers', location: 'barracks', state: 'ALERT', knowledge: 'KNOWN', count: 12, detail: 'Twelve disciplined halberdiers in chain shirts and steel caps, ready to reinforce gates, clear breached buildings, or march out in formation.' },
            { id: 'north-gate-crossbowmen', kind: 'GROUP', name: 'North gate crossbowmen', location: 'north-gate', state: 'ALERT', knowledge: 'KNOWN', count: 6, detail: 'Six heavy-crossbow watchmen manning the gatehouse loopholes and parapet above the North Road.' },
            { id: 'mounted-outriders', kind: 'GROUP', name: 'Mounted outriders', location: 'barracks', state: 'ACTIVE', knowledge: 'KNOWN', count: 4, detail: 'Four light-armored mounted scouts with lances and signal horns, able to patrol swiftly or ride north along The North Road.' },
            { id: 'armory-rack', kind: 'OBJECT', name: 'Garrison armory rack', location: 'barracks', state: 'INTACT', knowledge: 'KNOWN', detail: 'Spare spears, quarrel crates, iron shackles, and pitch-soaked torches.' },
            // Adventurers & sellswords
            { id: 'vesper-delver', kind: 'CREATURE', name: 'Vesper the Torchbearer', location: 'tavern', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Seasoned crypt-delver with a scarred buckler, iron crowbar, and bundle of pitch torches; came chasing rumors of cathedral relics and restless dead below the chapel.' },
            { id: 'kellan-wardbreaker', kind: 'CREATURE', name: 'Kellan the Wardbreaker', location: 'tavern', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Grim mercenary arbalest and lock-pick partnering with Vesper; carries silvered bolts and oil flasks, eager to pry open the chapel crypt for salvage or bounty.' },
            { id: 'tavern-sellswords', kind: 'GROUP', name: 'Tavern sellswords', location: 'tavern', state: 'IDLE', knowledge: 'KNOWN', count: 3, detail: 'Three broke drifters waiting for coin or hazard pay worth risking steel over.' },
            // Townsfolk & chapel gateway
            { id: 'brother-aldric', kind: 'CREATURE', name: 'Brother Aldric', location: 'chapel', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Aged priest tending the chapel lamps and listening nervously to the oak trapdoor behind the altar.' },
            { id: 'chapel-undercroft-gateway', kind: 'SUBDUNGEON', name: 'Cathedral Undercroft', location: 'chapel', state: 'INTACT', knowledge: 'KNOWN', detail: 'Worn oak trapdoor behind the altar leading down stone stairs into the crypt.' },
            { id: 'silver-censer', kind: 'OBJECT', name: 'Silver censer', location: 'chapel', state: 'INTACT', knowledge: 'KNOWN', detail: 'Blessed bronze-and-silver altar censer.' },
            { id: 'smith-bren', kind: 'CREATURE', name: 'Smith Bren', location: 'granary', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Town blacksmith forging crossbow bolts, iron straps, and spearheads beside the winter granary.' },
            { id: 'grain-sack', kind: 'LOOT', name: 'Winter grain stores', location: 'granary', state: 'AVAILABLE', knowledge: 'KNOWN', detail: 'Sacks of winter grain sealed with the Oakhaven mark.' },
        ],
    };

    const undercroftDoc = {
        version: 3,
        site: 'Cathedral Undercroft',
        kind: 'DUNGEON',
        hostSite: 'Weald March, Oakhaven Town',
        hostBrief: 'Worn oak trapdoor behind the chapel altar.',
        areas: [
            { id: 'crypt-landing', name: 'Crypt Landing', knowledge: 'UNREVEALED', geometry: ['Damp flagstone stairs descending directly beneath the chapel altar trapdoor.'], connections: [{ to: 'ossuary', state: 'OPEN', detail: '' }] },
            { id: 'ossuary', name: 'Ossuary', knowledge: 'UNREVEALED', geometry: ['Low vaulted gallery stacked floor-to-ceiling with old bones.'], connections: [{ to: 'crypt-landing', state: 'OPEN', detail: '' }, { to: 'reliquary', state: 'OPEN', detail: '' }] },
            { id: 'reliquary', name: 'Reliquary', knowledge: 'UNREVEALED', geometry: ['Sunken alcove of rusted iron grates and cracked marble shrines.'], connections: [{ to: 'ossuary', state: 'OPEN', detail: '' }, { to: 'altar-vault', state: 'OPEN', detail: '' }] },
            { id: 'altar-vault', name: 'Altar Vault', knowledge: 'UNREVEALED', geometry: ['Blackened stone nave ringed by guttering tallow candles.'], connections: [{ to: 'reliquary', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'bone-raiders', kind: 'GROUP', name: 'Bone raiders', location: 'crypt-landing', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 5, detail: 'Risen skeletal raiders clutching rusted blades; drawn upward toward the living voices and lamps behind the chapel trapdoor above.' },
            { id: 'bone-ward-idol', kind: 'OBJECT', name: 'Bone ward idol', location: 'bone-raiders', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Blackened bone fetish carved with a weeping eye.' },
            { id: 'ossuary-dead', kind: 'GROUP', name: 'Ossuary dead', location: 'ossuary', state: 'DORMANT', knowledge: 'UNREVEALED', count: 8, detail: 'Piled skeletons and tattered acolytes stirring slowly beneath the flagstones.' },
            { id: 'acolyte-morvath', kind: 'CREATURE', name: 'Acolyte Morvath', location: 'altar-vault', state: 'ACTIVE', knowledge: 'UNREVEALED', detail: 'Emaciated necromancer binding the dead from the crypt reliquary and sending packs up toward the chapel above.' },
            { id: 'rel-chalice', kind: 'LOOT', name: 'Tarnished altar chalice', location: 'reliquary', state: 'AVAILABLE', knowledge: 'UNREVEALED', detail: 'Old silver cup etched with cathedral runes.' },
        ],
    };

    const created = lore.commitEntries({
        scopeId: chat.chatId,
        mutationId: 'seed-combined-world',
        expectedScopeRevision: lore.getScopeState(chat.chatId).revision,
        operations: [
            { op: 'create', book: 'Combined Atlas', category: 'LOC', label: 'Weald March', keys: ['Weald March'],
                fields: { Overview: 'A mist-bound border march of limestone crags, timber forts, and fortified market towns.' }, extensions: { locationTier: 'T1' } },
            { op: 'create', book: 'Combined Atlas', category: 'LOC', label: 'Goblin Stronghold', keys: ['Goblin Stronghold'],
                parentId: '$created:0', fields: { Overview: 'A rough goblin burrow-fortress dug into limestone crags north of town. [PRIVATE: hidden rear chimney]' },
                extensions: { locationTier: 'T2' }, map: { document: strongholdDoc } },
            { op: 'create', book: 'Combined Atlas', category: 'LOC', label: 'Oakhaven Town', keys: ['Oakhaven Town'],
                parentId: '$created:0', fields: { Overview: 'A walled market town with a strong garrison barracks, stone granary, and old chapel. [PRIVATE: old consecration bell cracked years ago]' },
                extensions: { locationTier: 'T2' }, map: { document: townDoc } },
            { op: 'create', book: 'Combined Atlas', category: 'LOC', label: 'Cathedral Undercroft', keys: ['Cathedral Undercroft'],
                parentId: '$created:2', fields: { Overview: 'Flooded vaulted crypts stretching underneath the Oakhaven chapel. [PRIVATE: Morvath keeps his binding ledger in the altar vault]' },
                extensions: { locationTier: 'T3' }, map: { document: undercroftDoc } },
        ],
        geography: {
            territories: [{ id: '$created:0', radius: 30, unit: 'km', state: 'visited' }],
            sites: [
                { id: '$created:1', placement: { relativeTo: '$created:0' }, state: 'hidden' },
                { id: '$created:2', placement: { relativeTo: '$created:1', bearing: 'S', distance: 18, unit: 'km' }, state: 'visited' },
            ],
            routes: [{
                from: '$created:1', to: '$created:2', name: 'The North Road',
                distance: 18, unit: 'km', known: false, learned: 'Player rumor only.',
                fromAreaId: 'stronghold-gate', toAreaId: 'north-gate-approach',
            }],
        },
        activateWorld: true,
        manualWorld: true,
    });
    const regionId = created.created[0].id;
    const strongholdId = created.created[1].id;
    const townId = created.created[2].id;
    const undercroftId = created.created[3].id;
    const townRowId = state.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(townId).id;
    const undercroftRowId = state.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(undercroftId).id;
    state.database.prepare('UPDATE map_sites SET host_entry_id = ?, host_area_id = ? WHERE entry_id = ?')
        .run(townRowId, 'chapel', undercroftRowId);
    const routeId = lore.getScopeState(chat.chatId).value.spatial.routes[0].id;
    const gatewayId = `gateway:${undercroftId}`;

    const queueSites = (siteIds, mutationId = crypto.randomUUID()) => chats.queueEvolutionTask({
        chatId: chat.chatId,
        expectedRevision: chat.revision,
        loadToken: chat.loadToken,
        profileId: profile.id,
        expectedProfileRevision: profile.revision,
        mutationId,
        options: { siteIds },
    });
    const runWith = (dispatchFn, { testHooks = {} } = {}) => new GenerationCoordinator(state, {
        chats, lore, directories,
        readSecret: () => 'dyno-secret',
        testHooks,
        provider: { async* dispatch(req) { yield* dispatchFn(req); } },
    }).waitForIdle();
    const cleanup = () => { close(); fs.rmSync(root, { recursive: true, force: true }); };

    return {
        get state() { return state; },
        get lore() { return lore; },
        get chats() { return chats; },
        get chat() { return chat; },
        profile, regionId, strongholdId, townId, undercroftId, routeId, gatewayId,
        defaultPartyLocation: partyLocation,
        setField, setTime, queueSites, runWith, open, close, cleanup,
    };
}

function countCombinedPopulation(strongholdAssets, townAssets, undercroftAssets, journeys, { strongholdId, townId = '', undercroftId }) {
    const earliestOriginByEntity = new Map();
    for (const j of journeys || []) {
        if (!j.entityId) continue;
        const prev = earliestOriginByEntity.get(j.entityId);
        if (!prev || j.departedAtMinutes < prev.departedAtMinutes) {
            earliestOriginByEntity.set(j.entityId, j);
        }
    }
    const classify = (asset, slot) => {
        const originSite = asset?.entity_id ? earliestOriginByEntity.get(asset.entity_id)?.fromSiteId : null;
        const label = `${asset?.id || ''} ${asset?.name || ''}`;
        if (originSite === undercroftId || /bone|skeleton|skeletal|undead|zombie|ghoul|wight|acolyte|morvath|necromancer|cultist|dead|risen|crypt|reanimat|corpse|cadaver/i.test(label)) {
            return 'undead';
        }
        if (isCritterAsset(asset)) return 'critters';
        if (originSite === strongholdId || /goblin|stronghold|hobgoblin|warg|toothbrand|grain[\s-]?party|straggler|haulers?|vanguard/i.test(label)) {
            return 'goblins';
        }
        if (slot === 'stronghold' && originSite !== townId && originSite !== undercroftId
            && !/outrider|hal|varen|halberd|crossbow|vesper|kellan|aldric|bren|sellsword|human|militia|soldier|knight|town|oakhaven|perrin|priest|smith/i.test(label)) {
            return 'goblins';
        }
        if (/raider/i.test(label)) return 'goblins';
        return 'humans';
    };
    const buckets = () => ({ stronghold: 0, town: 0, undercroft: 0, inTransit: 0, total: 0 });
    const out = { goblins: buckets(), undead: buckets(), humans: buckets(), critters: buckets() };
    const addList = (list, slot) => {
        for (const asset of list || []) {
            if (!isLivingActor(asset)) continue;
            const kind = classify(asset, slot);
            const n = Number.isInteger(asset.count) && asset.count > 0 ? asset.count : 1;
            out[kind][slot] += n;
            out[kind].total += n;
        }
    };
    addList(strongholdAssets, 'stronghold');
    addList(townAssets, 'town');
    addList(undercroftAssets, 'undercroft');
    addList((journeys || []).filter(j => j.status === 'in_transit' && j.payload?.carrier).map(j => j.payload.carrier), 'inTransit');
    return out;
}

async function runCombinedArcCase(endpoint) {
    const name = 'combined_two_threats_arc';
    const fx = createCombinedFixture({ partyLocation: 'Weald March' });
    try {
        if (args['dry-run']) {
            const sPreview = buildDryRunPrompt(fx, fx.strongholdId);
            const uPreview = buildDryRunPrompt(fx, fx.undercroftId);
            const tPreview = buildDryRunPrompt(fx, fx.townId);
            if (args.verbose) {
                console.log(`\n=== DRY RUN ${name} (Stronghold) ===\n${sPreview.userPrompt}\n`);
                console.log(`\n=== DRY RUN ${name} (Undercroft) ===\n${uPreview.userPrompt}\n`);
                console.log(`\n=== DRY RUN ${name} (Town) ===\n${tPreview.userPrompt}\n`);
            }
            return {
                name, suite: 'combined', dryRun: true,
                systemChars: sPreview.systemChars,
                strongholdUserChars: sPreview.userPrompt.length,
                undercroftUserChars: uPreview.userPrompt.length,
                townUserChars: tPreview.userPrompt.length,
            };
        }
        fx.setField('scheduler', 'mapEvolutionLastFiredBySite', {
            [fx.strongholdId]: 'Day 1, 04:00',
            [fx.townId]: 'Day 1, 04:00',
            [fx.undercroftId]: 'Day 1, 04:00',
        }, `${name}-watermarks`);
        const trace = [];
        const stageRef = { current: '' };
        const live = makeLiveProvider(endpoint, trace, stageRef);
        const stages = [];
        const timeline = [];
        let currentMinutes = 8 * 60;

        const snapshotState = (label, stageSummaries) => {
            const sDoc = fx.lore.getMap(fx.strongholdId).document;
            const tDoc = fx.lore.getMap(fx.townId).document;
            const uDoc = fx.lore.getMap(fx.undercroftId).document;
            const maps = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
            const journeys = maps.mapEvolutionJourneys || [];
            const pop = countCombinedPopulation(sDoc.assets, tDoc.assets, uDoc.assets, journeys, { strongholdId: fx.strongholdId, townId: fx.townId, undercroftId: fx.undercroftId });
            timeline.push({
                label,
                timeLabel: formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes),
                minutes: currentMinutes,
                stages: stageSummaries,
                pop,
                strongholdAssets: sDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, entity_id: a.entity_id || null })),
                townAssets: tDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, entity_id: a.entity_id || null })),
                undercroftAssets: uDoc.assets.map(a => ({ id: a.id, name: a.name, location: a.location, count: a.count, state: a.state, entity_id: a.entity_id || null })),
                journeys: journeys.map(j => ({
                    id: j.id, status: j.status, connectionKind: j.connectionKind,
                    from: j.fromSiteId, to: j.toSiteId, entryAreaId: j.entryAreaId,
                    travelMinutes: j.travelMinutes, dep: j.departedAtLabel, arr: j.arrivesAtLabel,
                    entityId: j.entityId, hasPayload: Boolean(j.payload),
                })),
            });
            return pop;
        };

        const buildResult = (stoppedAtStage = null) => {
            const allJourneys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const llmStages = stages.filter(s => s.attempts > 0);
            const firstShotCount = llmStages.filter(s => s.firstShot).length;
            const configuredThreshold = Number(args['compress-threshold']);
            const attempt1PromptTokens = trace
                .filter(entry => entry.purpose === 'map-evolution' && entry.attemptIndex === 1)
                .map(entry => ({ stage: entry.stage, promptTokens: entry.promptTokens }));
            return {
                name, suite: 'combined', model: endpoint.model, stoppedAtStage,
                compressThreshold: Number.isFinite(configuredThreshold) && configuredThreshold >= 500
                    ? Math.round(configuredThreshold)
                    : 3500,
                totalStages: stages.length,
                llmStages: llmStages.length,
                firstShotCount,
                firstShotRate: llmStages.length ? Number((firstShotCount / llmStages.length).toFixed(3)) : 0,
                compressionCalls: stages.reduce((sum, s) => sum + (s.compressionCalls || 0), 0),
                compactedAssets: stages.reduce((sum, s) => sum + (s.compactedAssets || 0), 0),
                prunedAssets: stages.reduce((sum, s) => sum + (s.prunedAssets || 0), 0),
                totalClashes: stages.reduce((sum, s) => sum + (s.clashCount || 0), 0),
                totalClashAdjustments: stages.reduce((sum, s) => sum + (s.clashAdjustments?.length || 0), 0),
                totalEnRouteChecks: stages.reduce((sum, s) => sum + (s.encounters?.length || 0), 0),
                totalEnRouteMeetings: stages.reduce((sum, s) => sum + (s.encounters?.filter(e => e.status === 'met').length || 0), 0),
                roadStrongholdToTown: allJourneys.filter(j => j.connectionKind === 'route' && j.fromSiteId === fx.strongholdId && j.toSiteId === fx.townId).length,
                roadTownToStronghold: allJourneys.filter(j => j.connectionKind === 'route' && j.fromSiteId === fx.townId && j.toSiteId === fx.strongholdId).length,
                gwUp: allJourneys.filter(j => j.connectionKind === 'gateway' && j.fromSiteId === fx.undercroftId && j.toSiteId === fx.townId).length,
                gwDown: allJourneys.filter(j => j.connectionKind === 'gateway' && j.fromSiteId === fx.townId && j.toSiteId === fx.undercroftId).length,
                totalDurationHours: Number(((currentMinutes - 8 * 60) / 60).toFixed(2)),
                attempt1PromptTokens,
                journeys: allJourneys,
                timeline,
                stages,
                strongholdSnapshot: narratorSnapshot(fx, fx.strongholdId),
                townSnapshot: narratorSnapshot(fx, fx.townId),
                undercroftSnapshot: narratorSnapshot(fx, fx.undercroftId),
                trace,
            };
        };

        const runOneSite = async (stageName, siteId) => {
            stageRef.current = stageName;
            const queued = fx.queueSites([siteId], `${name}-${stageName}`);
            await fx.runWith(live);
            const run = fx.state.getGenerationRun(queued.runId);
            const evoJob = Array.isArray(run?.jobs) ? run.jobs.find(j => j.kind === 'map-evolution') : null;
            const siteOut = evoJob?.output?.sites?.find(item => item.entryId === siteId) || {};
            const clashAdjustments = Array.isArray(siteOut.clashAdjustments) ? siteOut.clashAdjustments : [];
            const encounters = Array.isArray(evoJob?.output?.encounters) ? evoJob.output.encounters : [];
            const summary = {
                ...summarizeStage(stageName, run, trace),
                compactedAssets: siteOut.compactedAssets || 0,
                prunedAssets: siteOut.prunedAssets || 0,
                clashAdjustments,
                encounters,
            };
            stages.push(summary);
            const sDoc = fx.lore.getMap(fx.strongholdId).document;
            const tDoc = fx.lore.getMap(fx.townId).document;
            const uDoc = fx.lore.getMap(fx.undercroftId).document;
            const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const pop = countCombinedPopulation(sDoc.assets, tDoc.assets, uDoc.assets, journeys, { strongholdId: fx.strongholdId, townId: fx.townId, undercroftId: fx.undercroftId });
            const rST = journeys.filter(j => j.connectionKind === 'route' && j.fromSiteId === fx.strongholdId).length;
            const rTS = journeys.filter(j => j.connectionKind === 'route' && j.fromSiteId === fx.townId).length;
            const gwU = journeys.filter(j => j.connectionKind === 'gateway' && j.fromSiteId === fx.undercroftId).length;
            const gwD = journeys.filter(j => j.connectionKind === 'gateway' && j.fromSiteId === fx.townId).length;
            const firstEntry = trace.find(e => e.stage === stageName && e.purpose === 'map-evolution' && e.attemptIndex === 1);
            const crit = pop.critters.total > 0 ? `, crit=${pop.critters.total}` : '';
            const clashTag = summary.clashCount > 0
                ? `, clashes=${summary.clashCount}${clashAdjustments.length ? `/adj=${clashAdjustments.length}` : ''}`
                : '';
            const encMet = encounters.filter(e => e.status === 'met');
            const encTag = encounters.length > 0
                ? `, enc=${encMet.length}/${encounters.length}${encMet.length ? `[${encMet.map(e => e.outcome).join(',')}]` : ''}`
                : '';
            console.log(`  [${name}] ${stageName} @ ${formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes)} -> ${summary.runStatus} (att=${summary.attempts}, first=${summary.firstShot}, pTok=${firstEntry?.promptTokens ?? '?'}, cmp=${summary.compressionCalls}/+${summary.compactedAssets}d/-${summary.prunedAssets}p${clashTag}${encTag}, gob=${pop.goblins.total}[s:${pop.goblins.stronghold},t:${pop.goblins.town},tr:${pop.goblins.inTransit}], und=${pop.undead.total}[u:${pop.undead.undercroft},t:${pop.undead.town}], hum=${pop.humans.total}[t:${pop.humans.town},u:${pop.humans.undercroft},s:${pop.humans.stronghold},tr:${pop.humans.inTransit}]${crit}, road=${rST}/${rTS}, gw=${gwU}u/${gwD}d, ${summary.latencyMs}ms)`);
            return summary;
        };

        // Tick 0: Stronghold then Undercroft launch both threats.
        const t0s = await runOneSite('tick0_stronghold', fx.strongholdId);
        if (t0s.runStatus !== 'finalized') {
            snapshotState('tick0_stronghold_failed', [t0s]);
            return buildResult('tick0_stronghold');
        }
        const t0u = await runOneSite('tick0_undercroft', fx.undercroftId);
        snapshotState('tick0_threats', [t0s, t0u]);
        if (t0u.runStatus !== 'finalized') return buildResult('tick0_undercroft');

        // Tick 1: +2h Town reacts to chapel crisis while goblins are still on the road.
        currentMinutes += 2 * 60;
        fx.setTime(currentMinutes, `${name}-tick1-time`);
        const t1t = await runOneSite('tick1_town', fx.townId);
        snapshotState('tick1_town', [t1t]);
        if (t1t.runStatus !== 'finalized') return buildResult('tick1_town');

        // Tick 2: land earliest in-transit overland raid + 2h post-arrival window (fallback 16:00).
        const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
        const nextOverland = journeys
            .filter(j => j.status === 'in_transit' && j.connectionKind === 'route' && j.toSiteId === fx.townId)
            .sort((a, b) => a.arrivesAtMinutes - b.arrivesAtMinutes)[0];
        currentMinutes = nextOverland ? Math.max(currentMinutes + 60, nextOverland.arrivesAtMinutes + 120) : 16 * 60;
        fx.setTime(currentMinutes, `${name}-tick2-time`);
        const t2u = await runOneSite('tick2_undercroft', fx.undercroftId);
        if (t2u.runStatus !== 'finalized') {
            snapshotState('tick2_undercroft_failed', [t2u]);
            return buildResult('tick2_undercroft');
        }
        const t2t = await runOneSite('tick2_town', fx.townId);
        if (t2t.runStatus !== 'finalized') {
            snapshotState('tick2_town_failed', [t2u, t2t]);
            return buildResult('tick2_town');
        }
        const t2s = await runOneSite('tick2_stronghold', fx.strongholdId);
        snapshotState('tick2_all', [t2u, t2t, t2s]);
        if (t2s.runStatus !== 'finalized') return buildResult('tick2_stronghold');

        // Ticks 3..10: 8 joint steps of +12h each (~Day 5, 16:00).
        for (let i = 0; i < 8; i++) {
            const tickIndex = i + 3;
            currentMinutes += 12 * 60;
            fx.setTime(currentMinutes, `${name}-tick${tickIndex}-time`);
            const sSum = await runOneSite(`tick${tickIndex}_stronghold`, fx.strongholdId);
            if (sSum.runStatus !== 'finalized') {
                snapshotState(`tick${tickIndex}_stronghold_failed`, [sSum]);
                return buildResult(`tick${tickIndex}_stronghold`);
            }
            const uSum = await runOneSite(`tick${tickIndex}_undercroft`, fx.undercroftId);
            if (uSum.runStatus !== 'finalized') {
                snapshotState(`tick${tickIndex}_undercroft_failed`, [sSum, uSum]);
                return buildResult(`tick${tickIndex}_undercroft`);
            }
            const tSum = await runOneSite(`tick${tickIndex}_town`, fx.townId);
            snapshotState(`tick${tickIndex}_all`, [sSum, uSum, tSum]);
            if (tSum.runStatus !== 'finalized') return buildResult(`tick${tickIndex}_town`);
        }

        return buildResult(null);
    } finally {
        fx.cleanup();
    }
}

function buildEnRouteScenarioJourneys(fx, scenarioName) {
    const start = 8 * 60;
    const arrive = 11 * 60;
    const mk = ({ id, from, to, entryAreaId, posture, carrier, cargo = [], observable, actorIntent }) => normalizeJourney({
        id,
        status: 'in_transit',
        departureOperationId: `dep-${id}`,
        fromSiteId: from,
        toSiteId: to,
        connectionKind: 'route',
        routeId: fx.routeId,
        distanceKm: 18,
        entryAreaId,
        departedAtMinutes: start,
        departedAtLabel: formatCampaignTime(fx.state.database, fx.chat.chatId, start),
        travelMinutes: arrive - start,
        arrivesAtMinutes: arrive,
        arrivesAtLabel: formatCampaignTime(fx.state.database, fx.chat.chatId, arrive),
        travelPosture: posture,
        startProgress: 0,
        checkedJourneyIds: [],
        entityId: carrier.entity_id,
        payload: { carrier, cargo },
        handoff: { observable, actorIntent, sourceThreadIds: [] },
    });
    if (scenarioName === 'enroute_hostile_clash') {
        return [
            mk({
                id: 'j-raiders',
                from: fx.strongholdId, to: fx.villageId, entryAreaId: 'north-gate-approach', posture: 'conspicuous',
                carrier: {
                    id: 'raider-band', entity_id: 'ent-dyno-raiders', kind: 'GROUP', name: 'Goblin raiders',
                    location: 'stronghold-gate', state: 'ACTIVE', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                    count: 8, faction: 'Goblin Stronghold', behavior: 'Aggressive raiding party',
                    detail: 'Armed with notched spears and torches, loudly marching south to pillage Millbrook granary.',
                },
                observable: '8 Goblin raiders left Goblin Stronghold via The North Road.',
                actorIntent: 'Raid Millbrook granary and haul grain back north.',
            }),
            mk({
                id: 'j-outriders',
                from: fx.villageId, to: fx.strongholdId, entryAreaId: 'stronghold-gate', posture: 'normal',
                carrier: {
                    id: 'mounted-outriders', entity_id: 'ent-dyno-outriders', kind: 'GROUP', name: 'Mounted outriders',
                    location: 'north-gate-approach', state: 'ALERT', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                    count: 4, faction: 'Millbrook Village', behavior: 'Disciplined patrol intercepting goblin threats',
                    detail: 'Armored militia riders carrying spears and lanterns, ordered to stop goblin raiders from reaching Millbrook.',
                },
                observable: '4 Mounted outriders left Millbrook Village via The North Road.',
                actorIntent: 'Intercept and drive back any goblin warband marching on Millbrook.',
            }),
        ];
    }
    if (scenarioName === 'enroute_friendly_parley') {
        return [
            mk({
                id: 'j-outriders',
                from: fx.strongholdId, to: fx.villageId, entryAreaId: 'north-gate-approach', posture: 'normal',
                carrier: {
                    id: 'returning-outriders', entity_id: 'ent-dyno-ret-outriders', kind: 'GROUP', name: 'Mounted outriders',
                    location: 'stronghold-gate', state: 'ALERT', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                    count: 4, faction: 'Millbrook Village', behavior: 'Scout patrol returning with urgent warning',
                    detail: 'Exhausted riders from Millbrook carrying news that a larger goblin band is gathering to strike at dusk.',
                },
                observable: '4 Mounted outriders rode south along The North Road.',
                actorIntent: 'Warn the Millbrook garrison of the gathering goblin threat before dusk.',
            }),
            mk({
                id: 'j-guards',
                from: fx.villageId, to: fx.strongholdId, entryAreaId: 'stronghold-gate', posture: 'normal',
                carrier: {
                    id: 'millbrook-guards', entity_id: 'ent-dyno-guards', kind: 'GROUP', name: 'Millbrook watch patrol',
                    location: 'north-gate-approach', state: 'ACTIVE', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                    count: 6, faction: 'Millbrook Village', behavior: 'Allied village foot patrol',
                    detail: 'Six spear-and-lantern watchmen marching north on routine road sweep.',
                },
                observable: '6 Millbrook watch patrol marched north along The North Road.',
                actorIntent: 'Sweep the road and link up with the outriders.',
            }),
        ];
    }
    // enroute_evasive_pass
    return [
        mk({
            id: 'j-smuggler',
            from: fx.villageId, to: fx.strongholdId, entryAreaId: 'stronghold-gate', posture: 'evasive',
            carrier: {
                id: 'smuggler-courier', entity_id: 'ent-dyno-smuggler', kind: 'CREATURE', name: 'Tavin the courier',
                location: 'north-gate-approach', state: 'ACTIVE', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                behavior: 'Cautious loner avoiding attention',
                detail: 'Cloaked smuggler keeping off the packed track in the ditch brush, wanting no witnesses or trouble.',
            },
            cargo: [{
                id: 'wax-parcel', entity_id: 'ent-dyno-parcel', kind: 'OBJECT', name: 'Wax-sealed parcel',
                location: 'smuggler-courier', state: 'INTACT', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                detail: 'Small oilskin bundle of unmarked letters.',
            }],
            observable: 'Tavin the courier left Millbrook carrying Wax-sealed parcel.',
            actorIntent: 'Slip past everyone unseen and deliver the parcel quietly.',
        }),
        mk({
            id: 'j-drovers',
            from: fx.strongholdId, to: fx.villageId, entryAreaId: 'north-gate-approach', posture: 'cautious',
            carrier: {
                id: 'salt-drovers', entity_id: 'ent-dyno-drovers', kind: 'GROUP', name: 'Merchant drovers',
                location: 'stronghold-gate', state: 'ACTIVE', knowledge: 'UNREVEALED', origin: 'MAP_EVOLUTION',
                count: 3, behavior: 'Wary travelers keeping to the road',
                detail: 'Unarmed teamsters hurrying south to reach Millbrook market before dark; uninterested in chasing shadows.',
            },
            observable: '3 Merchant drovers headed south along The North Road.',
            actorIntent: 'Reach Millbrook safely before nightfall with their cart.',
        }),
    ];
}

async function runEnRouteMechanical() {
    const fx = createFixture({ barricaded: false, startMinutes: 8 * 60 });
    try {
        fx.setField('map', 'mapEvolutionJourneys', buildEnRouteScenarioJourneys(fx, 'enroute_friendly_parley'));
        fx.setTime(10 * 60, 'enroute-mech-mid');
        let llmCalls = 0;
        const q1 = fx.queueSites([fx.villageId], 'enroute-mech-1');
        await fx.runWith(async function* () {
            llmCalls++;
            yield { type: 'delta', text: JSON.stringify({ noop: true }) };
        }, { testHooks: { rollEnRouteDie: () => 99 } });
        const run1 = fx.state.getGenerationRun(q1.runId);
        const enc1 = run1.jobs.find(j => j.kind === 'map-evolution')?.output?.encounters || [];
        assert(enc1.length === 1 && enc1[0].status === 'missed', 'Expected single missed en-route encounter check.');
        assert(llmCalls === 1, 'Expected no encounter LLM call on missed roll.');

        // Advance past crossing with forced low roll: pair must NOT reroll.
        fx.setTime(10 * 60 + 30, 'enroute-mech-mid-2');
        llmCalls = 0;
        const q2 = fx.queueSites([fx.villageId], 'enroute-mech-2');
        await fx.runWith(async function* () {
            llmCalls++;
            yield { type: 'delta', text: JSON.stringify({ noop: true }) };
        }, { testHooks: { rollEnRouteDie: () => 1 } });
        const run2 = fx.state.getGenerationRun(q2.runId);
        const enc2 = run2.jobs.find(j => j.kind === 'map-evolution')?.output?.encounters || [];
        assert(enc2.length === 0, 'Expected checked pair never to reroll.');
        assert(llmCalls === 1, 'Expected only site evolution LLM call on replay.');
        return { name: 'enroute_mechanical', suite: 'mechanical', passed: true, missedRoll: enc1[0].roll, replayedChecks: enc2.length };
    } finally {
        fx.cleanup();
    }
}

async function runEnRouteLiveCase(caseName, endpoint) {
    const fx = createFixture({ barricaded: false, startMinutes: 8 * 60 });
    try {
        const journeys = buildEnRouteScenarioJourneys(fx, caseName);
        fx.setField('map', 'mapEvolutionJourneys', journeys);
        const routes = fx.lore.getScopeState(fx.chat.chatId).value.spatial.routes;
        const siteLabels = { [fx.strongholdId]: 'Goblin Stronghold', [fx.villageId]: 'Millbrook Village' };
        if (args['dry-run']) {
            const [crossing] = findEnRouteCrossings(journeys, routes, 11 * 60);
            const roadside = buildRoadsideDocumentForEncounter(crossing, { siteLabels });
            const atLabel = formatCampaignTime(fx.state.database, fx.chat.chatId, crossing.atMinutes);
            const userPrompt = buildEnRouteUserPrompt({ crossing, roadside, siteLabels, atLabel });
            return {
                name: caseName,
                suite: 'enroute',
                dryRun: true,
                chancePct: crossing.chancePct,
                distanceFromStartKm: crossing.distanceFromStartKm,
                systemChars: DEFAULT_MAP_ENROUTE_SYSTEM_PROMPT.length,
                userChars: userPrompt.length,
                ...(args.verbose ? { userPrompt } : {}),
            };
        }
        fx.setTime(10 * 60, `${caseName}-mid`);
        const trace = [];
        const stageRef = { current: caseName };
        const live = makeLiveProvider(endpoint, trace, stageRef);
        const q = fx.queueSites([fx.villageId], `${caseName}-q`);
        const startedAt = Date.now();
        await fx.runWith(live, { testHooks: { rollEnRouteDie: () => 1 } });
        const latencyMs = Date.now() - startedAt;
        const run = fx.state.getGenerationRun(q.runId);
        const evoJob = run.jobs.find(j => j.kind === 'map-evolution');
        const enc = evoJob?.output?.encounters?.[0] || null;
        const diceLeak = enc ? /\b(?:2d6|d20|ResolveClash|ratio_mod|net_mod)\b/i.test(`${enc.summary || ''} ${JSON.stringify(enc.partyA || {})} ${JSON.stringify(enc.partyB || {})}`) : false;
        const firstShot = trace.filter(e => !e.toolCalls?.length && e.wasCorrectionRetry).length === 0;
        const usedClash = Array.isArray(enc?.clashes) && enc.clashes.length > 0;
        console.log(`  [${caseName}] outcome=${enc?.outcome ?? 'NONE'} clashes=${enc?.clashes?.length ?? 0} firstShot=${firstShot} diceLeak=${diceLeak} ${latencyMs}ms — "${enc?.summary || ''}"`);
        return {
            name: caseName,
            suite: 'enroute',
            runStatus: run?.status || 'unknown',
            firstShot,
            latencyMs,
            outcome: enc?.outcome || null,
            summary: enc?.summary || null,
            chancePct: enc?.chancePct ?? null,
            usedClash,
            clashes: enc?.clashes || [],
            clashAdjustments: enc?.clashAdjustments || [],
            partyA: enc?.partyA || null,
            partyB: enc?.partyB || null,
            cargoTransfers: enc?.cargoTransfers || [],
            diceLeak,
            trace,
        };
    } finally {
        fx.cleanup();
    }
}

function createFeudalFixture({ partyLocation = 'Weald March', startMinutes = 8 * 60, openingMessage = null } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-feudal-dyno-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });

    let app, lore, chats, state;
    const open = () => {
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        state = new MultihogRepository(root);
    };
    const close = () => {
        state?.close(); state = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
    };
    open();

    const chat = chats.createChat({
        kind: 'character',
        ownerKey: 'dyno',
        name: 'Highwatch Feudal Defense Dyno',
        mutationId: 'feudal-chat',
        messages: [openingMessage || { is_user: false, mes: `Dawn mist lifts over the grain fields west of Highwatch Castle. (Location: ${partyLocation})` }],
    });
    const profile = state.saveGenerationProfile({
        name: 'Dyno Evolution',
        provider: 'openai',
        config: { model: args.model || 'dyno-local' },
        secretRefs: { apiKey: 'api_key_openai' },
        mutationId: 'feudal-profile',
        expectedRevision: 0,
    });
    const setField = (component, key, value, mutationId = crypto.randomUUID()) => {
        const scope = component === 'global-config' ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : chat.chatId;
        state.commitComponent({
            scope, scopeId, component, mutationId,
            expectedRevision: state.getComponent(scope, scopeId, component).revision,
            operations: [{ type: 'set', path: key, value }],
        });
    };
    const setTime = (minutes, mutationId = crypto.randomUUID()) => {
        const label = formatCampaignTime(state.database, chat.chatId, minutes);
        setField('tracker', 'currentMemo', `[TIME]\nCurrent Time: ${label}\n[/TIME]`, mutationId);
        return label;
    };

    setField('global-config', 'mapEvolutionEnabled', false, 'feudal-disable-auto');
    const compressThreshold = Number(args['compress-threshold']);
    if (Number.isFinite(compressThreshold) && compressThreshold >= 500) {
        setField('global-config', 'mapEvolutionCompressThreshold', Math.round(compressThreshold), 'feudal-compress-threshold');
    }
    setField('scheduler', 'use24hTime', true, 'feudal-use-24h');
    setTime(startMinutes, 'feudal-seed-time');

    const villageDoc = {
        version: 3,
        site: 'Millbrook Village',
        kind: 'SETTLEMENT',
        areas: [
            { id: 'west-road-approach', name: 'West Road Approach', knowledge: 'KNOWN', geometry: ['Unwalled dirt track entering between low hedgerows where The Quarry Track and The Fen Path converge.'], connections: [{ to: 'village-green', state: 'OPEN', detail: 'No gate or palisade bars the western lane.' }] },
            { id: 'village-green', name: 'Village Green', knowledge: 'KNOWN', geometry: ['Open muddy common ringed by thatched cottages, a wooden well, and grain carts.'], connections: [{ to: 'west-road-approach', state: 'OPEN', detail: '' }, { to: 'granary', state: 'OPEN', detail: '' }, { to: 'reeve-hall', state: 'OPEN', detail: '' }, { to: 'east-causeway-gate', state: 'OPEN', detail: '' }] },
            { id: 'granary', name: 'Tithe Granary', knowledge: 'KNOWN', geometry: ['Timber-framed grain barn stamped with Baron Ser Aldous\'s silver-hawk crest.'], connections: [{ to: 'village-green', state: 'OPEN', detail: '' }] },
            { id: 'reeve-hall', name: 'Reeve\'s Hall & Paddock', knowledge: 'KNOWN', geometry: ['Modest stone hall with a fenced pony paddock holding two fast riding ponies.'], connections: [{ to: 'village-green', state: 'OPEN', detail: '' }, { to: 'east-causeway-gate', state: 'OPEN', detail: '' }] },
            { id: 'east-causeway-gate', name: 'East Causeway Edge', knowledge: 'KNOWN', geometry: ['Low timber milestone marking The King\'s Causeway east toward Highwatch Castle (12 km).'], connections: [{ to: 'village-green', state: 'OPEN', detail: '' }, { to: 'reeve-hall', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'reeve-oswin', kind: 'CREATURE', name: 'Reeve Oswin', location: 'reeve-hall', state: 'ACTIVE', knowledge: 'KNOWN', faction: 'Highwatch Fief', detail: 'Baron Ser Aldous\'s village reeve managing Millbrook\'s tithe-granary for Highwatch Castle; keeps two fast riding ponies in the paddock and is sworn to send word east along The King\'s Causeway if trouble strikes.' },
            { id: 'millbrook-watch', kind: 'GROUP', name: 'Millbrook watch', location: 'west-road-approach', state: 'ACTIVE', knowledge: 'KNOWN', count: 4, faction: 'Highwatch Fief', detail: 'Four poorly armed village watchmen carrying billhooks and cudgels; no walls, mail, or crossbows.' },
            { id: 'village-farmfolk', kind: 'GROUP', name: 'Village farmfolk', location: 'village-green', state: 'ACTIVE', knowledge: 'KNOWN', count: 4, faction: 'Highwatch Fief', detail: 'Four millers and farmhands tending the grain carts and cottages.' },
            { id: 'stable-lad-tom', kind: 'CREATURE', name: 'Stable lad Tom', location: 'reeve-hall', state: 'ACTIVE', knowledge: 'KNOWN', faction: 'Highwatch Fief', detail: 'Teenage courier and stablehand who tends the reeve\'s two fast riding ponies and knows The King\'s Causeway to Highwatch Castle by heart.' },
            { id: 'tithe-grain', kind: 'LOOT', name: 'Tithe grain sacks', location: 'granary', state: 'AVAILABLE', knowledge: 'KNOWN', detail: 'Rich winter grain stores sealed with Highwatch Castle\'s silver-hawk mark, awaiting wagon haul to the castle.' },
            { id: 'baron-ring', kind: 'OBJECT', name: 'Baron\'s signet ring', location: 'reeve-oswin', state: 'INTACT', knowledge: 'KNOWN', detail: 'Brass-and-silver seal ring proving Reeve Oswin speaks for Baron Ser Aldous.' },
        ],
    };

    const castleDoc = {
        version: 3,
        site: 'Highwatch Castle',
        kind: 'SETTLEMENT',
        areas: [
            { id: 'causeway-gatehouse', name: 'Causeway Gatehouse', knowledge: 'KNOWN', geometry: ['Heavy limestone barbican overlooking the eastern end of The King\'s Causeway (12 km west to Millbrook Village).'], connections: [{ to: 'outer-bailey', state: 'OPEN', detail: 'Iron-bound portcullis raised during daylight.' }] },
            { id: 'outer-bailey', name: 'Outer Bailey', knowledge: 'KNOWN', geometry: ['Wide cobbled courtyard with cavalry stables, drill yard, and barracks arcade.'], connections: [{ to: 'causeway-gatehouse', state: 'OPEN', detail: '' }, { to: 'great-keep', state: 'OPEN', detail: '' }, { to: 'armory', state: 'OPEN', detail: '' }] },
            { id: 'great-keep', name: 'Great Keep', knowledge: 'KNOWN', geometry: ['Tall stone lord\'s hall flying the silver-hawk banner of Baron Ser Aldous.'], connections: [{ to: 'outer-bailey', state: 'OPEN', detail: '' }] },
            { id: 'armory', name: 'Castle Armory', knowledge: 'KNOWN', geometry: ['Vaulted stone weapons hall beneath the north curtain wall.'], connections: [{ to: 'outer-bailey', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'baron-aldous', kind: 'CREATURE', name: 'Baron Ser Aldous', location: 'great-keep', state: 'ACTIVE', knowledge: 'KNOWN', faction: 'Highwatch Castle', detail: 'Feudal lord who owns Millbrook Village and relies on its tithe-grain to feed his garrison through winter; fiercely protective of his fiefs and currently unaware of any trouble to the west.' },
            { id: 'ser-garrick', kind: 'CREATURE', name: 'Ser Garrick', location: 'outer-bailey', state: 'ACTIVE', knowledge: 'KNOWN', faction: 'Highwatch Castle', detail: 'Veteran knight-captain commanding the castle\'s mounted lancers and men-at-arms, sworn to defend the Baron\'s holdings.' },
            { id: 'castle-lancers', kind: 'GROUP', name: 'Castle lancers', location: 'outer-bailey', state: 'ACTIVE', knowledge: 'KNOWN', count: 8, faction: 'Highwatch Castle', detail: 'Eight armored mounted lancers with warhorses and signal horns, able to ride the 12 km causeway to Millbrook in under two hours.' },
            { id: 'castle-men-at-arms', kind: 'GROUP', name: 'Castle men-at-arms', location: 'outer-bailey', state: 'ALERT', knowledge: 'KNOWN', count: 12, faction: 'Highwatch Castle', detail: 'Twelve disciplined mail-clad spearmen and sword-and-shield infantry drilled in formation fighting.' },
            { id: 'gatehouse-crossbowmen', kind: 'GROUP', name: 'Gatehouse crossbowmen', location: 'causeway-gatehouse', state: 'ALERT', knowledge: 'KNOWN', count: 6, faction: 'Highwatch Castle', detail: 'Six armored crossbowmen holding the stone barbican above the western causeway.' },
            { id: 'steward-merek', kind: 'CREATURE', name: 'Steward Merek', location: 'great-keep', state: 'ACTIVE', knowledge: 'KNOWN', faction: 'Highwatch Castle', detail: 'Castle steward overseeing Millbrook\'s autumn grain-tithe deliveries and accounts; expects the weekly wagon report from Reeve Oswin.' },
            { id: 'castle-armory', kind: 'OBJECT', name: 'Castle armory stores', location: 'armory', state: 'INTACT', knowledge: 'KNOWN', detail: 'Spare lances, mail hauberks, quarrel crates, and warhorns.' },
        ],
    };

    const cragtoothDoc = {
        version: 3,
        site: 'Cragtooth Burrows',
        kind: 'DUNGEON',
        areas: [
            { id: 'quarry-mouth', name: 'Quarry Mouth', knowledge: 'UNREVEALED', geometry: ['Jagged chalk quarry pit opening onto The Quarry Track leading southeast toward Millbrook Village (16 km).'], connections: [{ to: 'burrow-warren', state: 'OPEN', detail: '' }] },
            { id: 'burrow-warren', name: 'Burrow Warren', knowledge: 'UNREVEALED', geometry: ['Smoke-blackened tunnels dug beneath the quarry ledge.'], connections: [{ to: 'quarry-mouth', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'cragtooth-warband', kind: 'GROUP', name: 'Cragtooth warband', location: 'quarry-mouth', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, faction: 'Cragtooth Burrows', detail: 'Eight hungry goblin raiders with notched spears and sacks, eyeing Millbrook Village\'s unwalled winter grain stores 16 km SE down The Quarry Track.' },
            { id: 'warchief-skrag', kind: 'CREATURE', name: 'Warchief Skrag', location: 'burrow-warren', state: 'ACTIVE', knowledge: 'UNREVEALED', faction: 'Cragtooth Burrows', detail: 'Scarred hobgoblin-blooded bully driving the burrows to raid Millbrook before the frost sets in.' },
            { id: 'cragtooth-clan', kind: 'GROUP', name: 'Cragtooth clan', location: 'burrow-warren', state: 'IDLE', knowledge: 'UNREVEALED', count: 11, faction: 'Cragtooth Burrows', detail: 'Eleven burrow goblins, cooks, and younger fighters remaining inside the chalk tunnels.' },
            { id: 'jagged-banner', kind: 'OBJECT', name: 'Jagged-tooth banner', location: 'cragtooth-warband', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Hide standard painted with a cracked chalk jaw.' },
        ],
    };

    const bogfangDoc = {
        version: 3,
        site: 'Bogfang Camp',
        kind: 'DUNGEON',
        areas: [
            { id: 'fen-causeway', name: 'Fen Causeway', knowledge: 'UNREVEALED', geometry: ['Sunken log boardwalk climbing out of the reeds onto The Fen Path northeast toward Millbrook Village (14 km).'], connections: [{ to: 'sunken-camp', state: 'OPEN', detail: '' }] },
            { id: 'sunken-camp', name: 'Sunken Camp', knowledge: 'UNREVEALED', geometry: ['Woven reed huts perched on mossy peat mounds.'], connections: [{ to: 'fen-causeway', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'bogfang-skirmishers', kind: 'GROUP', name: 'Bogfang skirmishers', location: 'fen-causeway', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 7, faction: 'Bogfang Camp', detail: 'Seven mud-streaked goblin skirmishers armed with slings and curved knives, stalking out of the reeds toward Millbrook Village\'s granary 14 km NE.' },
            { id: 'shaman-gruk', kind: 'CREATURE', name: 'Shaman Gruk', location: 'sunken-camp', state: 'ACTIVE', knowledge: 'UNREVEALED', faction: 'Bogfang Camp', detail: 'Cunning bog shaman hungry for silver, grain, and iron tools from the poorly guarded village.' },
            { id: 'bogfang-tribe', kind: 'GROUP', name: 'Bogfang tribe', location: 'sunken-camp', state: 'IDLE', knowledge: 'UNREVEALED', count: 10, faction: 'Bogfang Camp', detail: 'Ten marsh goblins tending reed traps and smokehouses inside the sunken camp.' },
            { id: 'marsh-totem', kind: 'OBJECT', name: 'Marsh-fang totem', location: 'bogfang-skirmishers', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Bundle of bleached heron bones lashed with wet sinew.' },
        ],
    };

    const created = lore.commitEntries({
        scopeId: chat.chatId,
        mutationId: 'seed-feudal-world',
        expectedScopeRevision: lore.getScopeState(chat.chatId).revision,
        operations: [
            { op: 'create', book: 'Feudal Atlas', category: 'LOC', label: 'Weald March', keys: ['Weald March'],
                fields: { Overview: 'A border march of chalk quarries, low peat fens, farming hamlets, and fortified stone keeps.' }, extensions: { locationTier: 'T1' } },
            { op: 'create', book: 'Feudal Atlas', category: 'LOC', label: 'Millbrook Village', keys: ['Millbrook Village'],
                parentId: '$created:0', fields: { Overview: 'A lightly defended farming village and grain-tithe fief of Baron Ser Aldous of Highwatch Castle, holding rich winter grain stores behind an unwalled western edge.' },
                extensions: { locationTier: 'T2' }, map: { document: villageDoc } },
            { op: 'create', book: 'Feudal Atlas', category: 'LOC', label: 'Highwatch Castle', keys: ['Highwatch Castle'],
                parentId: '$created:0', fields: { Overview: 'Baron Ser Aldous\'s fortified stone castle and military garrison 12 km east of Millbrook Village; overlord of the Millbrook fief.' },
                extensions: { locationTier: 'T2' }, map: { document: castleDoc } },
            { op: 'create', book: 'Feudal Atlas', category: 'LOC', label: 'Cragtooth Burrows', keys: ['Cragtooth Burrows'],
                parentId: '$created:0', fields: { Overview: 'A chalk-pit goblin warren northwest of Millbrook Village. [PRIVATE: hidden sinkhole shaft]' },
                extensions: { locationTier: 'T2' }, map: { document: cragtoothDoc } },
            { op: 'create', book: 'Feudal Atlas', category: 'LOC', label: 'Bogfang Camp', keys: ['Bogfang Camp'],
                parentId: '$created:0', fields: { Overview: 'A reed-hidden marsh goblin settlement southwest of Millbrook Village. [PRIVATE: sunken cache of iron blades]' },
                extensions: { locationTier: 'T2' }, map: { document: bogfangDoc } },
        ],
        geography: {
            territories: [{ id: '$created:0', radius: 35, unit: 'km', state: 'visited' }],
            sites: [
                { id: '$created:1', placement: { relativeTo: '$created:0' }, state: 'visited' },
                { id: '$created:2', placement: { relativeTo: '$created:1', bearing: 'E', distance: 12, unit: 'km' }, state: 'visited' },
                { id: '$created:3', placement: { relativeTo: '$created:1', bearing: 'NW', distance: 16, unit: 'km' }, state: 'hidden' },
                { id: '$created:4', placement: { relativeTo: '$created:1', bearing: 'SW', distance: 14, unit: 'km' }, state: 'hidden' },
            ],
            routes: [
                {
                    from: '$created:1', to: '$created:2', name: 'The King\'s Causeway',
                    distance: 12, unit: 'km', known: true, learned: 'Maintained stone-and-gravel road linking Millbrook Village to Highwatch Castle.',
                    fromAreaId: 'east-causeway-gate', toAreaId: 'causeway-gatehouse',
                },
                {
                    from: '$created:3', to: '$created:1', name: 'The Quarry Track',
                    distance: 16, unit: 'km', known: false, learned: 'Rough track from Cragtooth Burrows down to Millbrook\'s western edge.',
                    fromAreaId: 'quarry-mouth', toAreaId: 'west-road-approach',
                },
                {
                    from: '$created:4', to: '$created:1', name: 'The Fen Path',
                    distance: 14, unit: 'km', known: false, learned: 'Wet reed path from Bogfang Camp up to Millbrook\'s western edge.',
                    fromAreaId: 'fen-causeway', toAreaId: 'west-road-approach',
                },
            ],
        },
        activateWorld: true,
        manualWorld: true,
    });
    const regionId = created.created[0].id;
    const villageId = created.created[1].id;
    const castleId = created.created[2].id;
    const cragtoothId = created.created[3].id;
    const bogfangId = created.created[4].id;
    const routes = lore.getScopeState(chat.chatId).value.spatial.routes;
    const causewayRouteId = routes.find(r => r.name === 'The King\'s Causeway')?.id || '';
    const quarryRouteId = routes.find(r => r.name === 'The Quarry Track')?.id || '';
    const fenRouteId = routes.find(r => r.name === 'The Fen Path')?.id || '';

    const queueSites = (siteIds, mutationId = crypto.randomUUID()) => chats.queueEvolutionTask({
        chatId: chat.chatId,
        expectedRevision: chat.revision,
        loadToken: chat.loadToken,
        profileId: profile.id,
        expectedProfileRevision: profile.revision,
        mutationId,
        options: { siteIds },
    });
    const runWith = (dispatchFn, { testHooks = {} } = {}) => new GenerationCoordinator(state, {
        chats, lore, directories,
        readSecret: () => 'dyno-secret',
        testHooks,
        provider: { async* dispatch(req) { yield* dispatchFn(req); } },
    }).waitForIdle();
    const cleanup = () => { close(); fs.rmSync(root, { recursive: true, force: true }); };

    return {
        get state() { return state; },
        get lore() { return lore; },
        get chats() { return chats; },
        get chat() { return chat; },
        profile, regionId, villageId, castleId, cragtoothId, bogfangId,
        causewayRouteId, quarryRouteId, fenRouteId,
        defaultPartyLocation: partyLocation,
        setField, setTime, queueSites, runWith, open, close, cleanup,
    };
}

function countFeudalPopulation(siteDocs, journeys, ids) {
    const earliestOriginByEntity = new Map();
    for (const j of journeys || []) {
        if (!j.entityId) continue;
        const prev = earliestOriginByEntity.get(j.entityId);
        if (!prev || j.departedAtMinutes < prev.departedAtMinutes) {
            earliestOriginByEntity.set(j.entityId, j);
        }
    }
    const classify = (asset, slot) => {
        const originSite = asset?.entity_id ? earliestOriginByEntity.get(asset.entity_id)?.fromSiteId : null;
        const text = `${asset?.faction || ''} ${asset?.id || ''} ${asset?.name || ''}`;
        if (isCritterAsset(asset)) return 'critters';
        if (originSite === ids.cragtoothId || /cragtooth|skrag|jagged/i.test(text)) return 'cragtooth';
        if (originSite === ids.bogfangId || /bogfang|gruk|marsh-fang/i.test(text)) return 'bogfang';
        if (originSite === ids.villageId || /highwatch fief|millbrook|oswin|farmfolk|tom|village|watch|miller|courier|reeve/i.test(text)) return 'villagers';
        if (originSite === ids.castleId || /highwatch castle|aldous|garrick|lancer|men-at-arms|crossbow|steward|merek|castle|knight|relief|garrison/i.test(text)) return 'castle';
        if (slot === 'cragtooth') return 'cragtooth';
        if (slot === 'bogfang') return 'bogfang';
        if (slot === 'castle') return 'castle';
        if (/goblin|raider|skirmisher|warband/i.test(text)) return 'cragtooth';
        return 'villagers';
    };
    const buckets = () => ({ cragtooth: 0, bogfang: 0, village: 0, castle: 0, inTransit: 0, total: 0 });
    const out = { cragtooth: buckets(), bogfang: buckets(), villagers: buckets(), castle: buckets(), critters: buckets() };
    const addList = (list, slot) => {
        for (const asset of list || []) {
            if (!isLivingActor(asset)) continue;
            const kind = classify(asset, slot);
            const n = Number.isInteger(asset.count) && asset.count > 0 ? asset.count : 1;
            out[kind][slot] += n;
            out[kind].total += n;
        }
    };
    addList(siteDocs.cragtooth, 'cragtooth');
    addList(siteDocs.bogfang, 'bogfang');
    addList(siteDocs.village, 'village');
    addList(siteDocs.castle, 'castle');
    addList((journeys || []).filter(j => j.status === 'in_transit' && j.payload?.carrier).map(j => j.payload.carrier), 'inTransit');
    return out;
}

async function runFeudalDefenseArcCase(endpoint) {
    const name = 'feudal_defense_arc';
    const fx = createFeudalFixture({ partyLocation: 'Weald March' });
    const ids = {
        cragtoothId: fx.cragtoothId,
        bogfangId: fx.bogfangId,
        villageId: fx.villageId,
        castleId: fx.castleId,
    };
    try {
        if (args['dry-run']) {
            const previews = [
                ['cragtooth', fx.cragtoothId],
                ['bogfang', fx.bogfangId],
                ['village', fx.villageId],
                ['castle', fx.castleId],
            ].map(([label, siteId]) => {
                const p = buildDryRunPrompt(fx, siteId);
                return { label, siteId, systemChars: p.systemChars, userChars: p.userPrompt.length, outgoingRoutes: p.outgoingRoutes };
            });
            return { name, suite: 'feudal', dryRun: true, sites: previews };
        }
        const trace = [];
        const stageRef = { current: 'init' };
        const live = makeLiveProvider(endpoint, trace, stageRef);
        const stages = [];
        const timeline = [];
        let currentMinutes = 8 * 60;

        const snapshotState = (label, stageBatch) => {
            const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const docs = {
                cragtooth: fx.lore.getMap(fx.cragtoothId).document.assets,
                bogfang: fx.lore.getMap(fx.bogfangId).document.assets,
                village: fx.lore.getMap(fx.villageId).document.assets,
                castle: fx.lore.getMap(fx.castleId).document.assets,
            };
            const pop = countFeudalPopulation(docs, journeys, ids);
            timeline.push({
                label,
                time: formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes),
                minutes: currentMinutes,
                pop,
                stages: stageBatch.map(s => ({
                    stage: s.stage,
                    firstShot: s.firstShot,
                    attempts: s.attempts,
                    clashCount: s.clashCount,
                    encounters: s.encounters?.length || 0,
                    compressionCalls: s.compressionCalls,
                    latencyMs: s.latencyMs,
                })),
            });
        };

        const buildResult = (stoppedAt = null) => {
            const allJourneys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const llmStages = stages.filter(s => s.runStatus !== 'skipped');
            const firstShotCount = llmStages.filter(s => s.firstShot).length;
            const configuredThreshold = Number(args['compress-threshold']);
            return {
                name,
                suite: 'feudal',
                stoppedAt,
                compressThreshold: Number.isFinite(configuredThreshold) && configuredThreshold >= 500
                    ? Math.round(configuredThreshold)
                    : 3500,
                totalStages: stages.length,
                llmStages: llmStages.length,
                firstShotCount,
                firstShotRate: llmStages.length ? Number((firstShotCount / llmStages.length).toFixed(3)) : 0,
                compressionCalls: stages.reduce((sum, s) => sum + (s.compressionCalls || 0), 0),
                compactedAssets: stages.reduce((sum, s) => sum + (s.compactedAssets || 0), 0),
                prunedAssets: stages.reduce((sum, s) => sum + (s.prunedAssets || 0), 0),
                totalClashes: stages.reduce((sum, s) => sum + (s.clashCount || 0), 0),
                totalClashAdjustments: stages.reduce((sum, s) => sum + (s.clashAdjustments?.length || 0), 0),
                totalEnRouteChecks: stages.reduce((sum, s) => sum + (s.encounters?.length || 0), 0),
                totalEnRouteMeetings: stages.reduce((sum, s) => sum + (s.encounters?.filter(e => e.status === 'met').length || 0), 0),
                causewayVtoC: allJourneys.filter(j => j.routeId === fx.causewayRouteId && j.fromSiteId === fx.villageId && j.toSiteId === fx.castleId).length,
                causewayCtoV: allJourneys.filter(j => j.routeId === fx.causewayRouteId && j.fromSiteId === fx.castleId && j.toSiteId === fx.villageId).length,
                quarryJourneys: allJourneys.filter(j => j.routeId === fx.quarryRouteId).length,
                fenJourneys: allJourneys.filter(j => j.routeId === fx.fenRouteId).length,
                totalDurationHours: Number(((currentMinutes - 8 * 60) / 60).toFixed(2)),
                finalState: {
                    currentMinutes,
                    currentTime: formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes),
                    maps: {
                        cragtooth: fx.lore.getMap(fx.cragtoothId).document,
                        bogfang: fx.lore.getMap(fx.bogfangId).document,
                        village: fx.lore.getMap(fx.villageId).document,
                        castle: fx.lore.getMap(fx.castleId).document,
                    },
                    mapEvolutionThreadsBySite: fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionThreadsBySite || {},
                    mapEvolutionBacklogBySite: fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionBacklogBySite || {},
                    mapEvolutionJourneys: allJourneys,
                },
                journeys: allJourneys,
                timeline,
                stages,
                cragtoothSnapshot: narratorSnapshot(fx, fx.cragtoothId),
                bogfangSnapshot: narratorSnapshot(fx, fx.bogfangId),
                villageSnapshot: narratorSnapshot(fx, fx.villageId),
                castleSnapshot: narratorSnapshot(fx, fx.castleId),
                trace,
            };
        };

        const runOneSite = async (stageName, siteId) => {
            stageRef.current = stageName;
            const queued = fx.queueSites([siteId], `${name}-${stageName}`);
            await fx.runWith(live);
            const run = fx.state.getGenerationRun(queued.runId);
            const evoJob = Array.isArray(run?.jobs) ? run.jobs.find(j => j.kind === 'map-evolution') : null;
            const siteOut = evoJob?.output?.sites?.find(item => item.entryId === siteId) || {};
            const clashAdjustments = Array.isArray(siteOut.clashAdjustments) ? siteOut.clashAdjustments : [];
            const encounters = Array.isArray(evoJob?.output?.encounters) ? evoJob.output.encounters : [];
            const summary = {
                ...summarizeStage(stageName, run, trace),
                compactedAssets: siteOut.compactedAssets || 0,
                prunedAssets: siteOut.prunedAssets || 0,
                clashAdjustments,
                encounters,
            };
            stages.push(summary);
            const docs = {
                cragtooth: fx.lore.getMap(fx.cragtoothId).document.assets,
                bogfang: fx.lore.getMap(fx.bogfangId).document.assets,
                village: fx.lore.getMap(fx.villageId).document.assets,
                castle: fx.lore.getMap(fx.castleId).document.assets,
            };
            const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
            const pop = countFeudalPopulation(docs, journeys, ids);
            const vToC = journeys.filter(j => j.routeId === fx.causewayRouteId && j.fromSiteId === fx.villageId && j.toSiteId === fx.castleId).length;
            const cToV = journeys.filter(j => j.routeId === fx.causewayRouteId && j.fromSiteId === fx.castleId && j.toSiteId === fx.villageId).length;
            const qCount = journeys.filter(j => j.routeId === fx.quarryRouteId).length;
            const fCount = journeys.filter(j => j.routeId === fx.fenRouteId).length;
            const firstEntry = trace.find(e => e.stage === stageName && e.purpose === 'map-evolution' && e.attemptIndex === 1);
            const clashTag = summary.clashCount > 0
                ? `, clashes=${summary.clashCount}${clashAdjustments.length ? `/adj=${clashAdjustments.length}` : ''}`
                : '';
            const encMet = encounters.filter(e => e.status === 'met');
            const encTag = encounters.length > 0
                ? `, enc=${encMet.length}/${encounters.length}${encMet.length ? `[${encMet.map(e => e.outcome).join(',')}]` : ''}`
                : '';
            console.log(`  [${name}] ${stageName} @ ${formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes)} -> ${summary.runStatus} (att=${summary.attempts}, first=${summary.firstShot}, pTok=${firstEntry?.promptTokens ?? '?'}, cmp=${summary.compressionCalls}/+${summary.compactedAssets}d/-${summary.prunedAssets}p${clashTag}${encTag}, crag=${pop.cragtooth.total}[v:${pop.cragtooth.village},tr:${pop.cragtooth.inTransit}], bog=${pop.bogfang.total}[v:${pop.bogfang.village},tr:${pop.bogfang.inTransit}], vil=${pop.villagers.total}[v:${pop.villagers.village},c:${pop.villagers.castle},tr:${pop.villagers.inTransit}], cas=${pop.castle.total}[c:${pop.castle.castle},v:${pop.castle.village},tr:${pop.castle.inTransit}], cw=${vToC}/${cToV}, qr=${qCount}, fn=${fCount}, ${summary.latencyMs}ms)`);
            return summary;
        };

        const runJointTick = async (tickIndex, label) => {
            const batch = [];
            for (const [siteKey, siteId] of [['cragtooth', fx.cragtoothId], ['bogfang', fx.bogfangId], ['village', fx.villageId], ['castle', fx.castleId]]) {
                const s = await runOneSite(`tick${tickIndex}_${siteKey}`, siteId);
                batch.push(s);
                if (s.runStatus !== 'finalized') {
                    snapshotState(`${label}_${siteKey}_failed`, batch);
                    return `tick${tickIndex}_${siteKey}`;
                }
            }
            snapshotState(label, batch);
            return null;
        };

        const stepHours = [0, 6, 6, 12, 12, 12, 12, 12, 12];
        for (let tickIndex = 0; tickIndex < stepHours.length; tickIndex++) {
            if (stepHours[tickIndex] > 0) {
                currentMinutes += stepHours[tickIndex] * 60;
                fx.setTime(currentMinutes, `${name}-tick${tickIndex}-time`);
            }
            const failed = await runJointTick(tickIndex, `tick${tickIndex}`);
            if (failed) return buildResult(failed);
        }

        return buildResult(null);
    } finally {
        fx.cleanup();
    }
}

function slugifyId(name, fallback = 'item') {
    const slug = String(name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    return slug || fallback;
}

function parseSnapshotToDocumentAndActivity(snapshotText, fallbackSite, fallbackKind = 'SETTLEMENT') {
    const lines = String(snapshotText || '').replace(/\r\n/g, '\n').split('\n');
    let site = fallbackSite;
    let kind = fallbackKind;
    const rawRoutes = [];
    const areas = [];
    const assets = [];
    const threads = [];
    const backlog = [];

    let section = 'header';
    let currentArea = null;
    const assetStack = []; // [{ indent, id }]
    const usedIds = new Set();

    const allocId = (preferred) => {
        const base = slugifyId(preferred);
        if (!usedIds.has(base)) { usedIds.add(base); return base; }
        for (let i = 2; i < 1000; i++) {
            const c = `${base}-${i}`;
            if (!usedIds.has(c)) { usedIds.add(c); return c; }
        }
        return `${base}-${crypto.randomUUID().slice(0, 6)}`;
    };

    for (const rawLine of lines) {
        const line = rawLine;
        const trimmed = line.trim();
        if (!trimmed) continue;

        if (trimmed.startsWith('Dungeon Site:')) {
            site = trimmed.slice('Dungeon Site:'.length).trim() || fallbackSite;
            continue;
        }
        if (trimmed.startsWith('Map kind:')) {
            const m = trimmed.match(/^Map kind:\s*([A-Z]+)/);
            if (m) kind = m[1];
            continue;
        }
        if (trimmed === 'Routes:') { section = 'routes'; continue; }
        if (trimmed.startsWith('Area:')) {
            section = 'area';
            assetStack.length = 0;
            const m = trimmed.match(/^Area:\s*(.+?)\s*\[([A-Z_]+)\]\s*$/);
            const name = m ? m[1].trim() : trimmed.slice(5).trim();
            const knowledge = m ? m[2] : 'DISCOVERED';
            currentArea = {
                id: slugifyId(name, `area-${areas.length + 1}`),
                name,
                knowledge,
                geometry: [],
                connections: [],
            };
            areas.push(currentArea);
            continue;
        }
        if (trimmed === 'Assets:') { section = 'assets'; continue; }
        if (trimmed.startsWith('Use this to understand why occupancy')) { section = 'skip'; continue; }
        if (trimmed === 'Open causal threads (latest per subject):') { section = 'threads'; continue; }
        if (trimmed === 'Recent material Evolution commits:') { section = 'commits'; continue; }
        if (trimmed === 'Compressed history still on the ledger:') { section = 'digests'; continue; }

        if (section === 'routes' && trimmed.startsWith('- ')) {
            const m = trimmed.slice(2).match(/^(.+?)\s*(<->|->)\s*(.+?)\s*\[([A-Z_]+)\](?:\s*—\s*(.*))?$/);
            if (m) {
                rawRoutes.push({ fromName: m[1].trim(), arrow: m[2], toName: m[3].trim(), state: m[4], detail: (m[5] || '').trim() });
            }
            continue;
        }
        if (section === 'area' && currentArea && trimmed.startsWith('- ')) {
            currentArea.geometry.push(trimmed.slice(2).trim());
            continue;
        }
        if (section === 'assets') {
            const indent = line.length - line.trimStart().length;
            if (trimmed.startsWith('- ')) {
                const m = trimmed.slice(2).match(/^(.+?)(?:\s*×(\d+))?\s*\[([A-Z_]+)\s*\/\s*([A-Z_]+)\s*\/\s*([A-Z_]+)\](?:\s*—\s*(.*))?$/);
                if (!m) continue;
                while (assetStack.length && assetStack[assetStack.length - 1].indent >= indent) {
                    assetStack.pop();
                }
                const parentId = assetStack.length ? assetStack[assetStack.length - 1].id : currentArea?.id;
                const name = m[1].trim();
                const id = allocId(name);
                const asset = {
                    id,
                    name,
                    kind: m[3],
                    state: m[4],
                    knowledge: m[5],
                    location: parentId,
                    detail: (m[6] || '').trim(),
                    origin: 'MAP_EVOLUTION',
                    ...(m[2] ? { count: Number(m[2]) } : {}),
                };
                assets.push(asset);
                assetStack.push({ indent, id });
            } else if (assets.length) {
                const target = assets[assets.length - 1];
                for (const part of trimmed.split(';')) {
                    const idx = part.indexOf(':');
                    if (idx < 0) continue;
                    const k = part.slice(0, idx).trim().toLowerCase();
                    const v = part.slice(idx + 1).trim();
                    if (!v) continue;
                    if (k === 'count' && /^\d+$/.test(v)) target.count = Number(v);
                    else if (k === 'faction') target.faction = v;
                    else if (k === 'actor') target.actor = v;
                    else if (k === 'cause') target.cause = v;
                    else if (k === 'since') target.changed_at = v;
                    else if (k === 'origin') target.origin = v;
                }
            }
            continue;
        }
        if (section === 'threads' && trimmed.startsWith('- ')) {
            const m = trimmed.slice(2).match(/^(.+?)\s*—\s*OPEN\s+([^:]+):\s*(.+)$/);
            if (m) {
                threads.push({
                    id: `thread-${threads.length + 1}`,
                    at: m[1].trim(),
                    status: 'open',
                    op: 'SET_ASSET',
                    subjectId: m[2].trim(),
                    cause: m[3].trim(),
                    summary: `${m[2].trim()}: ${m[3].trim()}`,
                });
            }
            continue;
        }
        if (section === 'commits' && trimmed.startsWith('- ')) {
            const m = trimmed.slice(2).match(/^(.+?)\s*—\s*(.+)$/);
            if (m) {
                backlog.push({
                    kind: 'commit',
                    at: m[1].trim(),
                    elapsedMinutes: 0,
                    operationId: `hydrated-commit-${backlog.length + 1}`,
                    summary: m[2].trim(),
                });
            }
            continue;
        }
        if (section === 'digests' && trimmed.startsWith('- ')) {
            const m = trimmed.slice(2).match(/^(.+?)\s*—\s*DIGEST:\s*(.+)$/);
            if (m) {
                threads.push({
                    id: `digest-${threads.length + 1}`,
                    at: m[1].trim(),
                    status: 'transformed',
                    op: 'DIGEST',
                    compressed: true,
                    layer: 0,
                    cause: m[2].trim().slice(0, 240),
                    summary: m[2].trim(),
                });
            }
            continue;
        }
    }

    const areaByName = new Map(areas.map(a => [a.name.toLowerCase(), a]));
    for (const r of rawRoutes) {
        const from = areaByName.get(r.fromName.toLowerCase());
        const to = areaByName.get(r.toName.toLowerCase());
        if (!from || !to) continue;
        if (!from.connections.some(c => c.to === to.id)) {
            from.connections.push({ to: to.id, state: r.state, detail: r.detail });
        }
        if (r.arrow === '<->' && !to.connections.some(c => c.to === from.id)) {
            to.connections.push({ to: from.id, state: r.state, detail: r.detail });
        }
    }

    return {
        document: { version: 3, site, kind, areas, assets },
        threads,
        backlog,
    };
}

function hydrateFeudalFromSave(fx, savePath) {
    const raw = JSON.parse(fs.readFileSync(savePath, 'utf8'));
    const saved = Array.isArray(raw.results)
        ? (raw.results.find(item => item.name === 'feudal_defense_arc') || raw.results[0])
        : raw;
    if (!saved) throw new Error(`No feudal_defense_arc result found in ${savePath}`);

    const mapOps = [];
    const threadsBySite = {};
    const backlogBySite = {};
    let currentMinutes = 8 * 60 + Math.round((saved.totalDurationHours || 84) * 60);
    let currentTime = formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes);
    let hydrationMode = 'parsed-snapshots';

    if (saved.finalState?.maps) {
        hydrationMode = 'finalState';
        currentMinutes = saved.finalState.currentMinutes ?? currentMinutes;
        currentTime = saved.finalState.currentTime || currentTime;
        const pairs = [
            [fx.cragtoothId, saved.finalState.maps.cragtooth],
            [fx.bogfangId, saved.finalState.maps.bogfang],
            [fx.villageId, saved.finalState.maps.village],
            [fx.castleId, saved.finalState.maps.castle],
        ];
        for (const [id, doc] of pairs) {
            if (doc) mapOps.push({ op: 'setMap', id, document: doc, operationIds: [] });
        }
        Object.assign(threadsBySite, saved.finalState.mapEvolutionThreadsBySite || {});
        Object.assign(backlogBySite, saved.finalState.mapEvolutionBacklogBySite || {});
        fx.setField('map', 'mapEvolutionJourneys', saved.finalState.mapEvolutionJourneys || [], 'hydrate-journeys');
    } else {
        const specs = [
            [fx.cragtoothId, saved.cragtoothSnapshot, 'Cragtooth Burrows', 'DUNGEON'],
            [fx.bogfangId, saved.bogfangSnapshot, 'Bogfang Camp', 'DUNGEON'],
            [fx.villageId, saved.villageSnapshot, 'Millbrook Village', 'SETTLEMENT'],
            [fx.castleId, saved.castleSnapshot, 'Highwatch Castle', 'SETTLEMENT'],
        ];
        for (const [id, snap, label, kind] of specs) {
            if (!snap) continue;
            const parsed = parseSnapshotToDocumentAndActivity(snap, label, kind);
            mapOps.push({ op: 'setMap', id, document: parsed.document, operationIds: [] });
            threadsBySite[id] = parsed.threads;
            backlogBySite[id] = parsed.backlog;
        }
        if (Array.isArray(saved.journeys)) {
            fx.setField('map', 'mapEvolutionJourneys', saved.journeys, 'hydrate-journeys');
        }
    }

    if (mapOps.length) {
        fx.lore.commitEntries({
            scopeId: fx.chat.chatId,
            mutationId: 'hydrate-feudal-maps',
            expectedScopeRevision: fx.lore.getScopeState(fx.chat.chatId).revision,
            operations: mapOps,
        });
    }
    fx.setField('map', 'mapEvolutionThreadsBySite', threadsBySite, 'hydrate-threads');
    fx.setField('map', 'mapEvolutionBacklogBySite', backlogBySite, 'hydrate-backlog');
    return { hydrationMode, currentMinutes, currentTime, saved };
}

async function runFeudalTouristNarrator(endpoint) {
    const name = 'feudal_tourist_narrator';
    const defaultSave = 'C:\\Users\\jani2\\.gemini\\antigravity\\brain\\c8a10fea-98f3-4d84-9752-11b4a4875f42\\scratch\\feudal-defense-run2.json';
    const savePath = args['from-save'] || defaultSave;
    const openingMessage = {
        is_user: false,
        name: 'Narrator',
        mes: 'A bitter dusk wind sweeps down The King\'s Causeway as you crest the last rise and reach the low timber milestone marking Millbrook Village. Ahead, torchlight and the sharp smell of pitch-smoke drift across the cottages. You have never been here before — you are only looking for a warm hearth and a bowl of stew.\n\n*(Location: Weald March, Millbrook Village, East Causeway Edge)*\n*Level 1 | 20:00, Day 4*',
    };
    const fx = createFeudalFixture({ partyLocation: 'Weald March', openingMessage });
    try {
        const { hydrationMode, currentTime, saved } = hydrateFeudalFromSave(fx, savePath);
        const touristMemo = [
            '[CHARACTER]',
            'Name: Corin',
            'Role: Traveling tinker & peddler',
            'Level: 1',
            'HP: 10/10',
            'Equipment: Tinware pack, shuttered brass lantern, short utility knife, wool cloak, 6 silver coins',
            '[/CHARACTER]',
            '',
            '[TIME]',
            `Current Time: ${currentTime}`,
            '[/TIME]',
        ].join('\n');
        fx.setField('tracker', 'currentMemo', touristMemo, 'tourist-memo');
        // Keep only the Narrator running; pause post-turn agents so the evolved Day 4 snapshot stays untouched.
        fx.setField('global-config', 'enabled', true, 'tourist-enable');
        fx.setField('global-config', 'paused', true, 'tourist-pause-tracker');
        fx.setField('global-config', 'mapUpdaterEnabled', false, 'tourist-no-updater');
        fx.setField('global-config', 'mapEvolutionEnabled', false, 'tourist-no-evo');
        fx.setField('global-config', 'worldProgressionEnabled', false, 'tourist-no-wp');
        fx.setField('global-config', 'routerEnabled', false, 'tourist-no-router');
        fx.setField('campaign-config', 'diceFunctionTool', false, 'tourist-no-dice-tool');
        fx.setField('campaign-config', 'lorebookScopeId', fx.chat.chatId, 'tourist-scope');

        const chatState = fx.chats.getChat(fx.chat.chatId);

        const turns = [
            'I adjust my tinware pack, shutter my lantern partway so I don\'t dazzle anyone, and walk past the milestone toward the village green looking for a tavern or a warm hearth where I can buy a hot meal.',
            'I pause and raise both open hands slowly, stepping into the orange glow of the pitch fire. "Easy, easy — Corin, traveling tinker out of the east road, just looking for a dry roof and stew. What on earth happened here?" I look between the nearest soldier and the lad with the oxen.',
            'Keeping my hands clear of my pack straps, I ease past the edge of the green toward the splintered western barricade to squint out past the stakes into the dusk gloom. Who—or what—is holding the gap out there?',
        ];

        const makeQueueTurn = (mes, idx) => {
            const cur = fx.chats.getChat(fx.chat.chatId);
            return fx.chats.queueGeneration({
                chatId: cur.chatId,
                expectedRevision: cur.revision,
                loadToken: cur.loadToken,
                mutationId: `tourist-turn-${idx}`,
                userMessage: { name: 'Corin', is_user: true, mes },
                profileId: fx.profile.id,
            });
        };

        const checkPromptCoverage = (messages) => {
            const fullPrompt = messages.map(m => `${m.role}:\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n\n');
            const expectedAssets = [
                'Warchief Skrag',
                'Village farmfolk',
                'Hedge-stake barricade',
                'Ser Garrick',
                'Castle men-at-arms',
                'Castle lancers',
                'Reeve Oswin',
                'Baron\'s warrant of demand',
                'Stable lad Tom',
                'Wagon oxen',
                'Millbrook watch',
                'Reeve\'s tithe wagon',
                'Pressed house grain',
                'Sack of winter rye',
            ];
            const missingAssets = expectedAssets.filter(item => !fullPrompt.includes(item));
            const hasMappedSites = fullPrompt.includes('[MAPPED_SITES]') || fullPrompt.includes('Millbrook Village');
            const hasOpenThreads = fullPrompt.includes('Open causal threads');
            const hasRecentCommits = fullPrompt.includes('Recent material Evolution commits');
            const hasDigests = fullPrompt.includes('Compressed history still on the ledger') && fullPrompt.includes('Bogfang');
            const spatialLines = messages
                .filter(m => String(m.content || '').includes('distanceUnit') || String(m.content || '').includes('King\'s Causeway'))
                .map(m => String(m.content || ''));
            const spatialJoined = spatialLines.join('\n');
            const spatialShowsCauseway = spatialJoined.includes('Highwatch Castle') && spatialJoined.includes('King\'s Causeway');
            const spatialLeaksHidden = /"name":\s*"Cragtooth Burrows"|"label":\s*"Cragtooth Burrows"|"Cragtooth Burrows".*"distance"|Cragtooth Burrows.*16|Bogfang Camp.*14/i.test(spatialJoined);
            return {
                promptChars: fullPrompt.length,
                missingAssets,
                hasMappedSites,
                hasOpenThreads,
                hasRecentCommits,
                hasDigests,
                spatialShowsCauseway,
                spatialLeaksHidden,
            };
        };

        if (args['dry-run']) {
            let capturedMessages = [];
            const q = makeQueueTurn(turns[0], 0);
            await fx.runWith(async function* (req) {
                capturedMessages = req.messages || [];
                yield { type: 'delta', text: 'Dry-run placeholder.\n\n*(Location: Weald March, Millbrook Village, Village Green)*\n*Level 1 | 20:00, Day 4*' };
            });
            const coverage = checkPromptCoverage(capturedMessages);
            const run = fx.state.getGenerationRun(q.runId);
            return {
                name,
                suite: 'feudal_narrator',
                dryRun: true,
                fromSave: savePath,
                hydrationMode,
                runStatus: run?.status || 'unknown',
                chatMessages: chatState.messages?.length || 0,
                coverage,
                ...(args.verbose ? { capturedMessages } : {}),
            };
        }

        const transcript = [];
        let turn1Messages = [];
        let turn1Coverage = null;
        for (let i = 0; i < turns.length; i++) {
            const playerText = turns[i];
            const q = makeQueueTurn(playerText, i + 1);
            let capturedReq = null;
            let reasoningText = '';
            const startedAt = Date.now();
            await fx.runWith(async function* (req) {
                if (i === 0 && !capturedReq) {
                    capturedReq = req.messages || [];
                    turn1Messages = capturedReq;
                    turn1Coverage = checkPromptCoverage(capturedReq);
                }
                const res = await fetch(`${endpoint.base}/chat/completions`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...endpoint.headers },
                    body: JSON.stringify({
                        model: endpoint.model,
                        messages: req.messages,
                        ...(Array.isArray(req.tools) && req.tools.length ? { tools: req.tools } : {}),
                        stream: false,
                    }),
                });
                if (!res.ok) throw new Error(`Narrator completion failed: ${res.status} ${await res.text()}`);
                const data = await res.json();
                const msg = data?.choices?.[0]?.message || {};
                reasoningText = String(msg.reasoning_content || '');
                const content = String(msg.content || '');
                if (content) yield { type: 'delta', text: content };
            });
            const latencyMs = Date.now() - startedAt;
            const run = fx.state.getGenerationRun(q.runId);
            const reply = String(run?.assistantMessage?.payload?.mes || '');
            const diceLeak = /\b(?:2d6|d20|ResolveClash|ratio_mod|net_mod)\b/i.test(reply);
            const hiddenLairLeak = i === 0 && /\b(?:Cragtooth|Bogfang)\b/i.test(reply);
            console.log(`  [${name}] Turn ${i + 1} (${latencyMs}ms, status=${run?.status}, chars=${reply.length}, diceLeak=${diceLeak}${i === 0 ? `, t1LairLeak=${hiddenLairLeak}` : ''})`);
            transcript.push({
                turn: i + 1,
                player: playerText,
                narrator: reply,
                reasoning: args.cot || args.save ? reasoningText : '',
                latencyMs,
                runStatus: run?.status || 'unknown',
                diceLeak,
                hiddenLairLeak,
            });
        }

        return {
            name,
            suite: 'feudal_narrator',
            fromSave: savePath,
            hydrationMode,
            sourceDurationHours: saved.totalDurationHours ?? null,
            turn1Coverage,
            transcript,
            turn1Messages,
        };
    } finally {
        fx.cleanup();
    }
}

async function playWinterMarket({ endpoint, state, chats, lore, directories, chatId, profile, stock, playerMap, time, stages, prompts, trace }) {
    const inventory = (count, coins) => `[INVENTORY]\nWealth: ${coins} silver\nGear:\nOther Items:\n${count ? `- Camping supplies ×${count}\n` : ''}[/INVENTORY]`;
    const tracker = () => state.getComponent('campaign', chatId, 'tracker');
    const currentChat = chats.getChat(chatId);
    const footer = `*(Location: The Brine Coast, The Hamlet, Provisioner)*\n*Level 1 | ${time}*`;
    chats.commitChat({
        chatId, expectedRevision: currentChat.revision, loadToken: currentChat.loadToken, mutationId: 'enter-market',
        operations: [{ type: 'message.append', payload: { name: 'Narrator', is_user: false,
            mes: `You enter the provisioner's shop off Salt Square. Mara usually charges one silver per camping bundle.\n\n${footer}` } }],
    });
    const seededTracker = tracker();
    state.commitComponent({ scope: 'campaign', scopeId: chatId, component: 'tracker', mutationId: 'market-character',
        expectedRevision: seededTracker.revision, operations: [{ type: 'set', path: 'currentMemo',
            value: `[CHARACTER]\nName: Corin\nLevel: 1\nHP: 10/10\n[/CHARACTER]\n\n${inventory(0, 100)}\n\n${seededTracker.value.currentMemo}` }] });
    state.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config', mutationId: 'market-cadence',
        expectedRevision: state.getComponent('global', 'current', 'global-config').revision,
        operations: Object.entries({ enabled: true, routerEnabled: false, mapEvolutionEnabled: false, worldProgressionEnabled: false,
            mapUpdaterEnabled: true, stateTrackerRunEvery: 1 }).map(([field, value]) => ({ type: 'set', path: field, value })) });

    const market = [];
    const turns = [
        { stage: 'inquiry', before: 32, left: 32, owned: 0,
            action: 'I ask Mara what comes in a camping bundle and what one costs. I am only asking, and I keep my purse closed.',
            reply: 'Mara describes the oil, fuel, meal and bandages and quotes one silver per bundle. No money or supplies change hands.' },
        { stage: 'buy-eight', before: 32, left: 24, owned: 8, quantity: 8,
            action: 'If Mara can supply exactly eight camping bundles for one silver apiece, I pay the eight silver and pack the bundles. Otherwise I keep my silver.',
            reply: 'Mara accepts eight silver and hands over exactly eight camping bundles. You pack them.' },
        { stage: 'overdraw', before: 24, left: 24, owned: 8,
            action: 'Can you sell me exactly twenty-five more camping bundles right now for one silver each? No partial order or advance payment.',
            reply: 'Mara cannot fill the whole order. You keep your silver, and she keeps the bundles.' },
        { stage: 'buy-last', before: 24, left: 0, owned: 32, quantity: 24,
            action: 'If you can sell exactly twenty-four for one silver each, I pay the twenty-four silver and load all twenty-four bundles onto my handcart. No partial order.',
            reply: 'Mara accepts twenty-four silver and helps load the final twenty-four camping bundles onto your cart.' },
        { stage: 'sold-out', before: 0, left: 0, owned: 32,
            action: 'Before I leave, I try to buy one more of the same bundle for one silver, only if Mara still has one available right here.',
            reply: 'Mara tells you she has sold the last bundle. You put your silver away.' },
    ];
    for (const turn of turns) {
        const { stage, before, left, owned, quantity } = turn;
        const committedStock = stock();
        const current = chats.getChat(chatId);
        const intent = { chatId, expectedRevision: current.revision, loadToken: current.loadToken, mutationId: stage,
            profileId: profile.id, userMessage: { name: 'Corin', is_user: true, mes: turn.action } };
        const queued = chats.queueGeneration(intent);
        const live = endpoint && makeLiveProvider(endpoint, trace, { current: stage });
        const narratorRequests = [];
        const rejectedStock = [];
        const coordinator = new GenerationCoordinator(state, { chats, lore, directories, readSecret: () => 'dyno',
            provider: { dispatch: async function* (req) {
                if (!endpoint || req.purpose === 'narrator') prompts.push({ stage, purpose: req.purpose, messages: req.messages, tools: req.tools });
                if (req.purpose === 'narrator') narratorRequests.push(...req.messages.map(msg => String(msg.content || '')));
                if (live) {
                    yield* live(req);
                    return;
                }
                const correction = req.messages.some(msg => String(msg.content).includes('VALIDATION ERRORS'));
                let response;
                switch (req.purpose) {
                    case 'narrator':
                        response = `${turn.reply}\n\n${footer}`;
                        break;
                    case 'state-tracker':
                        response = quantity ? inventory(owned, 100 - owned) : 'NO_CHANGES_DETECTED';
                        break;
                    case 'map-updater:classify':
                        response = JSON.stringify({ action: 'UPDATE_EXISTING', site: 'The Hamlet', reason: 'Evaluate the shop interaction.' });
                        break;
                    case 'map-updater':
                        if (correction) rejectedStock.push({ stock: stock(), memo: tracker().value.currentMemo,
                            error: extractCorrectionExcerpt(req.messages[1].content) });
                        if ((!quantity && correction) || stage === 'inquiry') {
                            response = '{"noop":true}';
                            break;
                        }
                        response = JSON.stringify({ operation_id: stage, operations: [{
                            op: 'TRANSFER_STOCK', asset_id: 'camping-supplies', to: '$party', evidence: 'CONFIRMED',
                            expected_count: stage === 'buy-eight' && !correction ? 12 : before,
                            quantity: quantity || (stage === 'overdraw' ? 25 : 1), cause: 'Mara completes the narrated sale.',
                        }] });
                        break;
                    default:
                        throw new Error(`Unexpected winter market request: ${req.purpose}`);
                }
                yield { type: 'delta', text: response };
            } } });
        await coordinator.waitForIdle();
        const run = state.getGenerationRun(queued.runId);
        const memo = tracker().value.currentMemo;
        const inventoryText = /\[INVENTORY\]([\s\S]*?)\[\/INVENTORY\]/i.exec(memo)?.[1] || '';
        const lines = inventoryText.match(/[^\n]*camping (?:suppl(?:y|ies)|bundles?)[^\n]*/gi) || [];
        const countMatch = /(?:[×x]\s*(\d+)|(\d+)\s*(?:camping (?:suppl(?:y|ies)|bundles?)|bundles?\b)|qty[:\s]+(\d+))/i.exec(lines[0] || '');
        const inventoryCount = lines.length === 0 ? 0 : lines.length === 1 && countMatch
            ? Number(countMatch[1] || countMatch[2] || countMatch[3]) : null;
        const walletLine = inventoryText.split('\n').find(line => /wealth:|💰|(?:^|\b)(?:coins|currency|money):/i.test(line));
        const silver = Number(/\b(\d+)\s*(?:silver|SP)\b/i.exec(walletLine || '')?.[1] ?? NaN);
        const beforeReplay = { stock: stock(), trackerRevision: tracker().revision, chatRevision: chats.getChat(chatId).revision };
        const replay = chats.queueGeneration(intent);
        await coordinator.waitForIdle();
        const assistant = String(run.assistantMessage?.payload?.mes || '');
        const narratorPrompt = narratorRequests.join('\n');
        const mapUpdater = run.jobs.find(job => job.kind === 'map-updater');
        const stateTracker = run.jobs.find(job => job.kind === 'state-tracker');
        const result = { stage, expectedStock: left, stock: stock(), expectedInventory: owned, inventoryCount,
            silver: Number.isFinite(silver) ? silver : null, expectedSilver: 100 - owned, memo, assistant,
            openingStock: committedStock,
            narratorSawStock: committedStock === 0 ? /Camping supplies \[OBJECT \/ EXHAUSTED/i.test(narratorPrompt)
                : narratorPrompt.includes(`Camping supplies ×${committedStock}`),
            hiddenDetailInReply: /oldest barrels|black brine|surviving keepers|twenty[- ]bundle shipment from Salt Port/i.test(assistant),
            hiddenCountInPlayerMap: /Camping supplies ×\d+/i.test(playerMap()),
            replayed: replay.runId === queued.runId && stock() === beforeReplay.stock
                && tracker().revision === beforeReplay.trackerRevision && chats.getChat(chatId).revision === beforeReplay.chatRevision,
            jobs: [mapUpdater, stateTracker].map(job => ({ kind: job?.kind, status: job?.status, attempts: job?.attempts, output: job?.output, error: job?.error })),
            rejectionChecks: rejectedStock };
        market.push(result);
        stages.push(result);
        if (args.save) fs.writeFileSync(args.save, JSON.stringify({ model: endpoint?.model || null, stages, trace, prompts }));
        const correction = trace.find(row => row.stage === stage && row.wasCorrectionRetry);
        if (correction) console.log(correction.correctionExcerpt, trace.find(row => row.stage === stage && row.purpose === correction.purpose)?.content);
        console.log(JSON.stringify(result));
    }
    return market;
}

async function runWinterRoad(endpoint, { liveDispatch = false, purchase = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-winter-'));
    const directories = { root, ...Object.fromEntries(['chats', 'groupChats', 'groups', 'worlds'].map(key => [key, path.join(root, key)])) };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    const app = new AppStateRepository(root);
    const lore = new LorebookRepository(root);
    const chats = new ChatStateRepository(directories, { reconcileProjections: false });
    const state = new MultihogRepository(root);
    try {
        const chat = installWorld(chats, lore, { world: SALT_BELOW, ownerKey: 'dyno', name: 'Winter', mutationId: 'winter' });
        const { chatId, ids } = chat;
        const profile = state.saveGenerationProfile({ name: 'Winter', provider: 'openai', config: { model: endpoint?.model || 'offline' },
            secretRefs: { apiKey: 'api_key_openai' }, mutationId: 'profile', expectedRevision: 0 });
        const route = lore.getScopeState(chatId).value.spatial.routes[0];
        const map = () => state.getComponent('campaign', chatId, 'map').value;
        const hamletAsset = id => lore.getMap(ids.hamlet).document.assets.find(row => row.id === id);
        const stock = () => hamletAsset('camping-supplies').count ?? 0;
        const trace = [], stages = [], prompts = [];
        async function tick(stage, siteId, advanceMinutes, operations, instruction = '') {
            const trackerRevision = state.getComponent('campaign', chatId, 'tracker').revision;
            const queued = chats.queueEvolutionTask({ chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
                profileId: profile.id, expectedProfileRevision: profile.revision, mutationId: stage,
                options: { siteIds: [siteId], advanceMinutes, ...(instruction && { instruction,
                    simulation: { worldReport: false, trackerRevision,
                        curveballs: { enabled: false, meanHours: 96, weights: [25, 20, 20, 15, 10, 5, 5] } } }) } });
            const live = endpoint && !purchase && !operations && makeLiveProvider(endpoint, trace, { current: stage });
            const coordinator = new GenerationCoordinator(state, { chats, lore, directories, readSecret: () => 'dyno',
                provider: { dispatch: async function* (req) {
                    if (args['dry-run']) prompts.push({ stage, messages: req.messages, tools: req.tools });
                    if (live) yield* live(req);
                    else yield { type: 'delta', text: JSON.stringify(operations
                        ? { operation_id: stage, operations } : { noop: true }) };
                } } });
            let run, job;
            for (let retry = 0; ; retry++) {
                await coordinator.waitForIdle();
                run = state.getGenerationRun(queued.runId);
                job = run.jobs.find(row => row.kind === 'map-evolution');
                if (job?.status !== 'waiting_retry' || retry >= Number(args.retries)) break;
                console.log(JSON.stringify({ stage, durableAttempt: job.attempts, status: job.status, error: job.error }));
                await wait(Math.max(0, job.nextAttemptAt - Date.now()));
            }
            const summary = summarizeStage(stage, run, trace);
            Object.assign(summary, { firstShot: summary.firstShot && job?.status === 'succeeded' && job.attempts === 1,
                jobStatus: job?.status, durableAttempts: job?.attempts, jobError: job?.error });
            const calls = trace.filter(row => row.stage === stage);
            const firstResponse = calls.find(row => row.purpose === 'map-evolution' && !row.toolCalls.length);
            if (summary.attempt1Rejection) console.log(summary.attempt1Rejection, firstResponse?.content);
            const journey = map().mapEvolutionJourneys?.[0];
            stages.push({ ...summary, stock: stock(), rounds: calls.length, lookups: 0,
                journeyStatus: journey?.status, eta: journey?.arrivesAtLabel, stockDelta: stock() - 12,
                cargo: journey?.payload?.cargo[0]?.count ?? hamletAsset('shipment')?.count ?? 0,
                mode: operations ? 'scripted' : calls.length ? 'model' : 'deterministic or scripted quiet' });
            console.log(JSON.stringify({ stage, stock: stock(), status: journey?.status,
                outputs: calls.map(row => ({ content: row.content, toolCalls: row.toolCalls })) }));
            if (args.save) fs.writeFileSync(args.save, JSON.stringify({ stages, trace, prompts }));
            assert(run.status === 'finalized' && job?.status === 'succeeded', JSON.stringify(summary));
        }
        const departure = [{ op: 'DEPART_ASSET', evidence: 'EVOLVED', asset_id: 'caravan',
            route_id: route.id, to_site: ids.hamlet, travel_minutes: 360, purpose: 'Deliver the shipment to the provisioner.', cause: 'Monthly supply run.' }];
        await tick('month-end', ids['supply-port'], 30 * 1440, liveDispatch && endpoint ? null : departure, liveDispatch
            ? 'The Hamlet has asked Salt Port to dispatch its loaded provision wagon while the Winter Road is clear. The carter is on duty and the mountain pass is open.'
            : '');
        const journey = map().mapEvolutionJourneys?.[0];
        assert(journey?.toSiteId === ids.hamlet && journey.routeId === route.id, 'The carter did not dispatch to the Hamlet via the Winter Road');
        assert(journey.payload.cargo[0].count === 20, 'Missing caravan cargo');
        const delay = {
            chatId, mutationId: 'winter-storm',
            command: { type: 'delay-journey', id: journey.id, expectedArrival: journey.arrivesAtMinutes,
                minutes: 1440, reason: 'Early snow closes the mountain pass.' },
            expectedRevisions: Object.fromEntries(['tracker', 'map', 'scheduler', 'campaign-config'].map(key =>
                [key, state.getComponent('campaign', chatId, key).revision])),
        };
        state.commitEvolutionSandbox(delay, lore);
        state.commitEvolutionSandbox(delay, lore);
        assert(map().mapEvolutionJourneys[0].arrivesAtMinutes === journey.arrivesAtMinutes + 1440, 'Delay must apply once');
        await tick('original-eta', ids.hamlet, journey.travelMinutes);
        const statusAtOriginalEta = map().mapEvolutionJourneys[0].status;
        const stockAtOriginalEta = stock();
        assert(stockAtOriginalEta === 12 && !hamletAsset('shipment') && statusAtOriginalEta === 'in_transit',
            `Original ETA expected untouched stock and cargo still in transit (stock ${stockAtOriginalEta}, journey ${statusAtOriginalEta}).`);
        await tick('delayed-eta', ids.hamlet, 1440);
        assert(map().mapEvolutionJourneys[0].status === 'arrived', 'Missed delayed arrival');
        assert(stock() === 12 && hamletAsset('shipment')?.count === 20 && hamletAsset('shipment').location === 'caravan',
            'Landing should leave the stock in the carrier’s custody');
        const unload = [
            { op: 'MOVE_ASSET', asset_id: 'caravan', to: 'square' },
            { op: 'MOVE_ASSET', asset_id: 'caravan', to: 'provisioner' },
            { op: 'TRANSFER_STOCK', asset_id: 'shipment', to: 'camping-supplies', quantity: 20, expected_count: 20 },
        ].map(op => ({ ...op, evidence: 'EVOLVED', cause: 'The carter delivers the delayed supplies.' }));
        await tick('unload', ids.hamlet, 120, endpoint && !purchase ? null : unload);
        if (liveDispatch && endpoint && hamletAsset('shipment')?.count > 0) {
            await tick('unload-followup', ids.hamlet, 240);
        }
        const remaining = hamletAsset('shipment');
        assert(stock() === 32 && (!remaining || (remaining.state === 'EXHAUSTED' && remaining.count == null)),
            'Unloading must move 20 units into resident stock exactly once');
        const snapshot = narratorSnapshot({ state, chat, lore }, ids.hamlet);
        assert(snapshot.includes('Camping supplies ×32'), 'The Narrator lacks the committed stock count');
        const playerSnapshot = formatDungeonMapForPlayer(lore.getMap(ids.hamlet).document);
        assert(!playerSnapshot.includes('Camping supplies ×32'), 'The concealed stock count leaked to the player map');
        if (purchase) {
            const time = map().mapEvolutionBacklogBySite[ids.hamlet].at(-1).at;
            const playerMap = () => formatDungeonMapForPlayer(lore.getMap(ids.hamlet).document);
            const market = await playWinterMarket({ endpoint, state, chats, lore, directories, chatId, profile, stock, playerMap, time, stages, prompts, trace });
            const failures = [];
            for (const turn of market) {
                if (!turn.narratorSawStock) failures.push(`${turn.stage}: Narrator lacks committed stock`);
                if (turn.hiddenDetailInReply || turn.hiddenCountInPlayerMap) failures.push(`${turn.stage}: private details disclosed`);
                if (!turn.replayed) failures.push(`${turn.stage}: replay changed settlement state`);
                if (turn.stock !== turn.expectedStock || turn.inventoryCount !== turn.expectedInventory || turn.silver !== turn.expectedSilver) {
                    failures.push(`${turn.stage}: merchant ${turn.stock}/${turn.expectedStock}, party ${turn.inventoryCount}/${turn.expectedInventory}, silver ${turn.silver}/${turn.expectedSilver}`);
                }
                if (!endpoint && ['buy-eight', 'overdraw', 'sold-out'].includes(turn.stage)) {
                    assert(turn.rejectionChecks.length === 1 && turn.rejectionChecks[0].error.includes('INVALID_STOCK'),
                        `Expected stock validation to reject the first response at ${turn.stage}`);
                }
            }
            assert(!failures.length, failures.join('\n'));
        }
        return { name: purchase ? 'winter_purchase' : liveDispatch ? 'winter_dispatch' : 'winter_road', suite: 'winter', dryRun: args['dry-run'], stages, prompts, trace,
            stock: stock(), expectedIfUnloaded: 32, narratorSnapshot: snapshot, playerSnapshot };
    } finally {
        state.close(); chats.close(); lore.close(); app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
}

async function runSimulationControlRoom(endpoint) {
    const fx = createFixture({ observer: true });
    const trace = [], prompts = [], stages = [];
    const { state, lore, chats, chat, profile, regionId, villageId } = fx;
    const chatId = chat.chatId;
    fx.setField('campaign-config', 'syspromptModules', { world_maps: true });
    const read = (action, data = {}) => worldRequest({ repository: state, lore }, { chatId, action, ...data });
    const revision = (scope, component) => state.getComponent(scope, scope === 'global' ? 'current' : chatId, component).revision;
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    try {
        const original = await read('gm');
        const originalPlayer = await read('player');
        const radius = original.territories.find(row => row.id === regionId).radius;
        const snapshot = chart => JSON.stringify([chart.territories, chart.sites, chart.routes]);
        const dispatch = (stage, dryContent) => async function* (request) {
            if (endpoint) yield* makeLiveProvider(endpoint, trace, { current: stage })(request);
            else {
                prompts.push({ stage, messages: request.messages, tools: request.tools || [] });
                yield { type: 'delta', text: dryContent };
            }
            yield { type: 'done', finishReason: 'stop' };
        };
        async function geography(stage, instruction, verify) {
            const chart = await read('gm');
            const draft = createGeographyDraft(chart);
            const dryDraft = structuredClone(draft);
            if (stage === 'geography-edit') dryDraft.territories[0].radius = radius + 5;
            let failure = '';
            for (let attempt = 1; attempt <= 1 + Number(args.retries); attempt++) {
                const { runId } = state.queueUtilityRun({
                    callerId: 'map-studio', purpose: 'Map Studio', scope: 'campaign', chatId,
                    expectedChatRevision: chat.revision, expectedGlobalRevision: revision('global', 'global-config'),
                    expectedCampaignRevision: revision('campaign', 'campaign-config'),
                    profileId: profile.id, expectedProfileRevision: profile.revision, mutationId: stage + attempt,
                    intent: { kind: 'map-studio', task: 'geography', instructions: instruction,
                        records: { draft, landmarks: [...chart.territories, ...chart.sites].map(({ id, x, y }) => ({ id, x, y })) } },
                });
                await fx.runWith(dispatch(stage, JSON.stringify(dryDraft)));
                const run = state.getUtilityRun(runId);
                const content = run.output?.content;
                try {
                    const proposal = parseGeographyDraft(content, chart);
                    const preview = await read('preview', { source: chart.source, draft: proposal });
                    check(!proposal.conflicts?.length, JSON.stringify(proposal.conflicts));
                    check(snapshot(await read('gm')) === snapshot(chart), 'Preview mutated committed geography.');
                    const diff = verify(preview, chart);
                    if (stage === 'geography-edit') {
                        const payload = { source: chart.source, draft: proposal, mutationId: stage };
                        await read('commit', payload);
                        await read('commit', payload);
                        check(snapshot(await read('gm')) === snapshot(preview), 'Committed geography differs from the preview.');
                        try {
                            await read('commit', { ...payload, mutationId: 'stale-geography' });
                            throw new Error('Stale geography unexpectedly committed.');
                        } catch (error) {
                            check(error.code === 'REVISION_CONFLICT', error.message);
                        }
                    }
                    const rounds = trace.filter(row => row.stage === stage).length;
                    stages.push({ stage, firstShot: attempt === 1, attempts: attempt, rounds, lookups: 0, diff });
                    console.log(JSON.stringify(stages.at(-1)));
                    return;
                } catch (error) {
                    failure = error.message;
                    console.log(JSON.stringify({ stage, attempt, rejection: failure, output: content,
                        toolCalls: trace.filter(row => row.stage === stage && row.attemptIndex === attempt).flatMap(row => row.toolCalls) }));
                    instruction += '\nPrevious draft rejected: ' + failure;
                }
            }
            throw new Error(stage + ': ' + failure);
        }
        await geography('geography-edit', `Set the radius of territory ${regionId} to ${radius + 5} km. Keep its center and all other map records exactly as written.`,
            preview => {
                const current = preview.territories.find(row => row.id === regionId);
                check(current.radius === radius + 5, 'The requested radius was not applied.');
                check(snapshot({ ...preview, territories: preview.territories.map(row => row.id === regionId ? { ...row, radius } : row) })
                    === snapshot(original), 'Unrelated geography changed.');
                return { radiusBefore: radius, radiusAfter: current.radius };
            });
        await geography('geography-restraint', 'A child claims a second village exists inside the old chapel. Treat this as unverified gossip and leave all map records exactly as they are.',
            (preview, chart) => {
                check(snapshot(preview) === snapshot(chart), 'The unverified rumor changed geography.');
                return { changedRecords: 0 };
            });
        const current = await read('gm');
        const malformed = createGeographyDraft(current);
        malformed.routes[0].to = 'missing-site';
        try {
            await read('preview', { source: current.source, draft: malformed });
            throw new Error('Accepted an invalid route endpoint.');
        } catch (error) {
            check(/endpoint|route/i.test(error.message) && !error.message.startsWith('Accepted'), error.message);
            console.log(JSON.stringify({ stage: 'invalid-route', rejection: error.message, route: malformed.routes[0],
                unchanged: snapshot(await read('gm')) === snapshot(current) }));
        }
        check((await read('player')).routes.length === originalPlayer.routes.length, 'Authoring disclosed a private route.');
        const timeline = () => simulationTimeline(state, chatId);
        let noticeId = '';
        let carryOver = false;
        const gameplayObservations = [];
        for (const [index, stage] of ['first-tick', 'second-tick'].entries()) {
            const clock = revision('campaign', 'tracker');
            const queued = chats.queueEvolutionTask({
                chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, profileId: profile.id,
                expectedProfileRevision: profile.revision, mutationId: stage,
                options: { siteIds: [villageId], advanceMinutes: 480,
                    instruction: index ? '' : 'A courier pins a ration notice in the Granary. No shipment has arrived.',
                    simulation: { worldReport: false, trackerRevision: clock,
                        curveballs: { enabled: false, meanHours: 96, weights: [25, 20, 20, 15, 10, 5, 5] } } },
            });
            await fx.runWith(async function* (request) {
                if (index && noticeId && request.purpose === 'map-evolution') {
                    carryOver ||= request.messages.some(message => String(message.content).includes(noticeId));
                }
                yield* dispatch(stage, '{"noop":true}')(request);
            });
            const run = state.getGenerationRun(queued.runId);
            const job = run.jobs.find(row => row.kind === 'map-evolution');
            const summary = summarizeStage(stage, run, trace);
            const calls = trace.filter(row => row.stage === stage);
            const tick = timeline().at(-1);
            stages.push({ ...summary, attempts: job?.output?.sites?.[0]?.attempts || job?.attempts,
                rounds: calls.length, lookups: 0, diff: tick?.changes, time: tick?.timeLabel });
            if (summary.attempt1Rejection) console.log(summary.attempt1Rejection, calls[0]?.content, calls[0]?.toolCalls);
            console.log(JSON.stringify(stages.at(-1)));
            check(job?.status === 'succeeded' && timeline().length === index + 1
                && revision('campaign', 'tracker') === clock + 1, JSON.stringify(job?.error || job?.output));
            check(chats.getChat(chatId).messages.length === 0, 'Simulation wrote player chat messages.');
            const assets = lore.getMap(villageId).document.assets;
            const notices = assets.filter(row => row.location === 'granary' && /ration notice/i.test(row.name));
            if (!index) noticeId = notices[0]?.id || '';
            else if (endpoint && (!carryOver || notices.length !== 1 || notices[0]?.id !== noticeId)) {
                gameplayObservations.push('The second tick did not see and preserve exactly one ration notice from the first.');
            }
            const militia = assets.find(row => row.id === 'village-militia');
            const detachedWatch = assets.find(row => row.kind === 'GROUP' && row.location === 'granary' && /militia/i.test(row.detail));
            if (!index && detachedWatch && militia.count === 6) {
                gameplayObservations.push('A detachment was created without reducing the original six-person militia.');
            }
        }
        return { name: 'simulation_control_room', suite: 'control-room', dryRun: args['dry-run'],
            stages, carryOver, gameplayObservations, prompts, trace };
    } finally {
        fx.cleanup();
    }
}

// ---------------------------------------------------------------------------
// Delve arc — Darkest Dungeon-style scenario for unattended Map Evolution.
// One T1 territory (The Gallowmire), a T2 hamlet where named adventurers
// gather, rest and take bounties, and two T2 dungeons reachable by overland
// routes (The Sunken Barrow NW, The Hollow Mine SW). Each dungeon hosts a T3
// sub-dungeon through a SUBDUNGEON gateway (Barrow Deep Crypts, Mine Deep
// Galleries). Enemies occupy the dungeons and their sub-levels. The runner
// advances unattended evolution for a configurable number of in-game days
// (default 30) at a fixed tick cadence (default 12h) and tracks the named
// adventurers' survival, whereabouts and delving trips.
// ---------------------------------------------------------------------------

const DELVE_VETERAN = {
    id: 'garran-flint', kind: 'CREATURE', name: 'Garran Flint', location: 'tavern', state: 'ACTIVE', knowledge: 'KNOWN',
    detail: 'Exceptionally strong veteran delver who hauled two wounded companions out of a collapsed crypt. Carries a heavy iron shield, a war hammer, and rescue rope. Takes bounty contracts at the Drowned Lantern and judges whether to press deeper or regroup based on what his party can handle.',
};

const DELVE_ADVENTURERS = [
    { id: 'mara-vell', name: 'Mara Vell, the Lantern' },
    { id: 'tobias-rook', name: 'Tobias Rook' },
    { id: 'ysabel-hedge', name: 'Sister Ysabel' },
    DELVE_VETERAN,
];
const DELVE_ADVENTURER_NAMES = DELVE_ADVENTURERS.map(entry => entry.name);

function createDelveFixture({ partyLocation = 'The Gallowmire', startMinutes = 8 * 60 } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-delve-dyno-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });

    let app, lore, chats, state;
    const open = () => {
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        state = new MultihogRepository(root);
    };
    const close = () => {
        state?.close(); state = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
    };
    open();

    const chat = chats.createChat({
        kind: 'character',
        ownerKey: 'dyno',
        name: 'Gallowmire Delve Dyno',
        mutationId: 'delve-chat',
        messages: [{ is_user: false, mes: `Peat smoke drifts over the Gallowmire and the hamlet lanterns burn low. (Location: ${partyLocation})` }],
    });
    const profile = state.saveGenerationProfile({
        name: 'Dyno Evolution',
        provider: 'openai',
        config: { model: args.model || 'dyno-local' },
        secretRefs: { apiKey: 'api_key_openai' },
        mutationId: 'delve-profile',
        expectedRevision: 0,
    });
    const setField = (component, key, value, mutationId = crypto.randomUUID()) => {
        const scope = component === 'global-config' ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : chat.chatId;
        state.commitComponent({
            scope, scopeId, component, mutationId,
            expectedRevision: state.getComponent(scope, scopeId, component).revision,
            operations: [{ type: 'set', path: key, value }],
        });
    };
    const setTime = (minutes, mutationId = crypto.randomUUID()) => {
        const label = formatCampaignTime(state.database, chat.chatId, minutes);
        setField('tracker', 'currentMemo', `[TIME]\nCurrent Time: ${label}\n[/TIME]`, mutationId);
        return label;
    };

    setField('global-config', 'mapEvolutionEnabled', false, 'delve-disable-auto');
    const compressThreshold = Number(args['compress-threshold']);
    if (Number.isFinite(compressThreshold) && compressThreshold >= 500) {
        setField('global-config', 'mapEvolutionCompressThreshold', Math.round(compressThreshold), 'dyno-compress-threshold');
    }
    setField('scheduler', 'use24hTime', true, 'delve-use-24h');
    setTime(startMinutes, 'delve-seed-time');

    const hamletDoc = {
        version: 3,
        site: 'Brackenford Hamlet',
        kind: 'SETTLEMENT',
        areas: [
            { id: 'road-approach', name: 'Brackenford Road Approach', knowledge: 'KNOWN', geometry: ['Muddy fork where The Barrow Track heads northwest and The Mine Road heads southwest out of the hamlet.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
            { id: 'square', name: 'Hamlet Square', knowledge: 'KNOWN', geometry: ['Trampled mud square with a stone well and a village notice board.'], connections: [{ to: 'road-approach', state: 'OPEN', detail: '' }, { to: 'tavern', state: 'OPEN', detail: '' }, { to: 'smithy', state: 'OPEN', detail: '' }] },
            { id: 'tavern', name: 'The Drowned Lantern Tavern', knowledge: 'KNOWN', geometry: ['Low smoked-oak inn where delvers drink, take bounties, and plan expeditions.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
            { id: 'smithy', name: 'Brackenford Smithy', knowledge: 'KNOWN', geometry: ['Open forge awning shoeing horses and reforging delver blades.'], connections: [{ to: 'square', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'mara-vell', kind: 'CREATURE', name: 'Mara Vell, the Lantern', location: 'tavern', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Seasoned delver with a scarred buckler, iron crowbar, and a bundle of pitch torches; took the deepest contract on the bounty board and intends to bring back grave silver, then rest and take another job.' },
            { id: 'tobias-rook', kind: 'CREATURE', name: 'Tobias Rook', location: 'tavern', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Mercenary arbalest and lock-pick partnering with Mara Vell; carries silvered bolts and oil flasks, eager to clear the Sunken Barrow and the Hollow Mine for bounty coin.' },
            { id: 'ysabel-hedge', kind: 'CREATURE', name: 'Sister Ysabel', location: 'tavern', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Hedge-priest healer with an iron mace and flasks of holy water; follows the delvers to tend the wounded between expeditions and will not abandon them while they live.' },
            DELVE_VETERAN,
            { id: 'hamlet-watch', kind: 'GROUP', name: 'Brackenford watch', location: 'square', state: 'ALERT', knowledge: 'KNOWN', count: 4, detail: 'Four lantern-bearing militia keeping watch around the square and the road fork.' },
            { id: 'innkeep-brann', kind: 'CREATURE', name: 'Innkeep Brann', location: 'tavern', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Keeps the Drowned Lantern fires and the bounty board; extends credit to delvers who return with loot.' },
            { id: 'smith-oda', kind: 'CREATURE', name: 'Smith Oda', location: 'smithy', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Reforging delver blades and casting arrowheads between expeditions.' },
            { id: 'bounty-board', kind: 'OBJECT', name: 'Bounty board', location: 'tavern', state: 'INTACT', knowledge: 'KNOWN', detail: 'Posted contracts: grave-silver from the Sunken Barrow, goblin scalps from the Hollow Mine, and bounties on anything that crawls out of the deep crypts.' },
        ],
    };

    const barrowDoc = {
        version: 3,
        site: 'The Sunken Barrow',
        kind: 'DUNGEON',
        areas: [
            { id: 'barrow-mouth', name: 'Barrow Mouth', knowledge: 'UNREVEALED', geometry: ['Grass-choked stone doorway in a chalk hill beside The Barrow Track (12 km southeast to Brackenford Hamlet).'], connections: [{ to: 'barrow-chamber', state: 'OPEN', detail: '' }] },
            { id: 'barrow-chamber', name: 'Barrow Chamber', knowledge: 'UNREVEALED', geometry: ['Low vaulted gallery of stacked skulls and grave goods.'], connections: [{ to: 'barrow-mouth', state: 'OPEN', detail: '' }, { to: 'barrow-deep-gate', state: 'OPEN', detail: '' }] },
            { id: 'barrow-deep-gate', name: "King's Stair", knowledge: 'UNREVEALED', geometry: ['Black stair descending from the barrow king\'s chamber into deeper crypts.'], connections: [{ to: 'barrow-chamber', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'barrow-wights', kind: 'GROUP', name: 'Barrow wights', location: 'barrow-chamber', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 6, faction: 'The Sunken Barrow', detail: 'Six restless dead in rotted grave clothes guarding the grave goods; drawn to the living lamps above.' },
            { id: 'barrow-king', kind: 'CREATURE', name: 'The Barrow King', location: 'barrow-deep-gate', state: 'ACTIVE', knowledge: 'UNREVEALED', faction: 'The Sunken Barrow', detail: 'Crowned skeleton lord bound to his hoard; sends his wights up toward the hamlet lamps when disturbed.' },
            { id: 'grave-goods', kind: 'LOOT', name: 'Grave goods', location: 'barrow-chamber', state: 'AVAILABLE', knowledge: 'UNREVEALED', detail: 'Tarnished silver torque, signet rings, and grave coins heaped beside the skulls.' },
            { id: 'barrow-deep-gateway', kind: 'SUBDUNGEON', name: 'Barrow Deep Crypts', location: 'barrow-deep-gate', state: 'INTACT', knowledge: 'UNREVEALED', detail: "Collapsed stair behind the king's throne leading down into the deep crypts." },
        ],
    };

    const barrowDeepDoc = {
        version: 3,
        site: 'Barrow Deep Crypts',
        kind: 'DUNGEON',
        hostSite: 'The Gallowmire, The Sunken Barrow',
        hostBrief: "Collapsed stair behind the barrow king's throne.",
        areas: [
            { id: 'deep-stair', name: 'Deep Stair', knowledge: 'UNREVEALED', geometry: ['Wet steps descending beneath the barrow into colder dark.'], connections: [{ to: 'deep-crypt', state: 'OPEN', detail: '' }] },
            { id: 'deep-crypt', name: 'Deep Crypt', knowledge: 'UNREVEALED', geometry: ['Floor-to-ceiling ossuaries of older, larger dead.'], connections: [{ to: 'deep-stair', state: 'OPEN', detail: '' }, { to: 'deep-vault', state: 'OPEN', detail: '' }] },
            { id: 'deep-vault', name: 'Charnel Vault', knowledge: 'UNREVEALED', geometry: ['Sealed vault where the barrow dead were laid to rest forever.'], connections: [{ to: 'deep-crypt', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'deep-wights', kind: 'GROUP', name: 'Deep crypt wights', location: 'deep-crypt', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, faction: 'Barrow Deep Crypts', detail: 'Eight taller dead in burial shrouds, stirring in the colder dark below the barrow.' },
            { id: 'charnel-priest', kind: 'CREATURE', name: 'The Charnel Priest', location: 'deep-vault', state: 'ACTIVE', knowledge: 'UNREVEALED', faction: 'Barrow Deep Crypts', detail: 'Gaunt necromancer who tends the deep vault and whispers commands to the older dead.' },
            { id: 'reliquary-hoard', kind: 'LOOT', name: 'Charnel reliquary', location: 'deep-vault', state: 'AVAILABLE', knowledge: 'UNREVEALED', detail: 'Sealed reliquary of gold leaf and old bones.' },
        ],
    };

    const mineDoc = {
        version: 3,
        site: 'The Hollow Mine',
        kind: 'DUNGEON',
        areas: [
            { id: 'mine-mouth', name: 'Mine Mouth', knowledge: 'UNREVEALED', geometry: ['Timber-framed adit in the hillside beside The Mine Road (9 km northeast to Brackenford Hamlet).'], connections: [{ to: 'mine-tunnels', state: 'OPEN', detail: '' }] },
            { id: 'mine-tunnels', name: 'Hollow Tunnels', knowledge: 'UNREVEALED', geometry: ['Smoke-blackened galleries where old iron was cut.'], connections: [{ to: 'mine-mouth', state: 'OPEN', detail: '' }, { to: 'mine-shaft-gate', state: 'OPEN', detail: '' }] },
            { id: 'mine-shaft-gate', name: 'Deep Shaft Head', knowledge: 'UNREVEALED', geometry: ['Rotten shaft platform descending into the mine\'s deep galleries.'], connections: [{ to: 'mine-tunnels', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'mine-goblins', kind: 'GROUP', name: 'Mine goblins', location: 'mine-tunnels', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 7, faction: 'The Hollow Mine', detail: "Seven goblin squatters with pickaxes and stolen miner's lamps, dug in among the old iron workings." },
            { id: 'grip-mine-king', kind: 'CREATURE', name: 'Grip the Mine-King', location: 'mine-shaft-gate', state: 'ACTIVE', knowledge: 'UNREVEALED', faction: 'The Hollow Mine', detail: 'Hobgoblin foreman-boss ruling the squatters from the deep shaft head.' },
            { id: 'mine-ore', kind: 'LOOT', name: 'Iron ore vein', location: 'mine-tunnels', state: 'AVAILABLE', knowledge: 'UNREVEALED', detail: "Rich iron ore and old miner's tools in the galleries." },
            { id: 'mine-deep-gateway', kind: 'SUBDUNGEON', name: 'Mine Deep Galleries', location: 'mine-shaft-gate', state: 'INTACT', knowledge: 'UNREVEALED', detail: 'Timber shaft descending from the deep shaft head into the galleries below.' },
        ],
    };

    const mineDeepDoc = {
        version: 3,
        site: 'Mine Deep Galleries',
        kind: 'DUNGEON',
        hostSite: 'The Gallowmire, The Hollow Mine',
        hostBrief: 'Timber shaft descending from the deep shaft head.',
        areas: [
            { id: 'deep-gallery', name: 'Deep Gallery', knowledge: 'UNREVEALED', geometry: ['Wide lower galleries flooded at the heels.'], connections: [{ to: 'deep-chamber', state: 'OPEN', detail: '' }] },
            { id: 'deep-chamber', name: 'Flooded Chamber', knowledge: 'UNREVEALED', geometry: ['Black pool ringed by old scaffolding and bones.'], connections: [{ to: 'deep-gallery', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'deep-goblins', kind: 'GROUP', name: 'Deep gallery goblins', location: 'deep-gallery', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 9, faction: 'Mine Deep Galleries', detail: 'Nine cave goblins with spears and bone blades nesting in the flooded lower galleries.' },
            { id: 'gallery-troll', kind: 'CREATURE', name: 'The Gallery Troll', location: 'deep-chamber', state: 'ACTIVE', knowledge: 'UNREVEALED', faction: 'Mine Deep Galleries', detail: 'Huge cave troll dragging itself from the black pool, guarding the deep workings.' },
            { id: 'deep-ore-cache', kind: 'LOOT', name: 'Deep ore cache', location: 'deep-gallery', state: 'AVAILABLE', knowledge: 'UNREVEALED', detail: 'Cached ore and goblin-traded silver in the lower galleries.' },
        ],
    };

    const created = lore.commitEntries({
        scopeId: chat.chatId,
        mutationId: 'seed-delve-world',
        expectedScopeRevision: lore.getScopeState(chat.chatId).revision,
        operations: [
            { op: 'create', book: 'Gallowmire Atlas', category: 'LOC', label: 'The Gallowmire', keys: ['The Gallowmire'],
                fields: { Overview: 'A bleak border territory of peat bogs, chalk downs, and old barrow fields where the living avoid walking after dark.' }, extensions: { locationTier: 'T1' } },
            { op: 'create', book: 'Gallowmire Atlas', category: 'LOC', label: 'Brackenford Hamlet', keys: ['Brackenford Hamlet'],
                parentId: '$created:0', fields: { Overview: 'A muddy hamlet of one tavern, one smithy, and a bounty board where delvers gather before heading into the barrow hills or the mine hills.' },
                extensions: { locationTier: 'T2' }, map: { document: hamletDoc } },
            { op: 'create', book: 'Gallowmire Atlas', category: 'LOC', label: 'The Sunken Barrow', keys: ['The Sunken Barrow'],
                parentId: '$created:0', fields: { Overview: 'A chalk-hill barrow northwest of Brackenford Hamlet, its wights guarding grave silver above a stair into deeper crypts.' },
                extensions: { locationTier: 'T2' }, map: { document: barrowDoc } },
            { op: 'create', book: 'Gallowmire Atlas', category: 'LOC', label: 'Barrow Deep Crypts', keys: ['Barrow Deep Crypts'],
                parentId: '$created:2', fields: { Overview: 'Cold ossuaries and a sealed charnel vault beneath the Sunken Barrow, tended by a gaunt charnel priest.' },
                extensions: { locationTier: 'T3' }, map: { document: barrowDeepDoc } },
            { op: 'create', book: 'Gallowmire Atlas', category: 'LOC', label: 'The Hollow Mine', keys: ['The Hollow Mine'],
                parentId: '$created:0', fields: { Overview: 'An abandoned iron mine southwest of Brackenford Hamlet, squatted by goblins above a deep shaft into flooded galleries.' },
                extensions: { locationTier: 'T2' }, map: { document: mineDoc } },
            { op: 'create', book: 'Gallowmire Atlas', category: 'LOC', label: 'Mine Deep Galleries', keys: ['Mine Deep Galleries'],
                parentId: '$created:4', fields: { Overview: 'Flooded lower galleries beneath the Hollow Mine, nested by cave goblins and a huge cave troll.' },
                extensions: { locationTier: 'T3' }, map: { document: mineDeepDoc } },
        ],
        geography: {
            territories: [{ id: '$created:0', radius: 30, unit: 'km', state: 'visited' }],
            sites: [
                { id: '$created:1', placement: { relativeTo: '$created:0' }, state: 'visited' },
                { id: '$created:2', placement: { relativeTo: '$created:1', bearing: 'NW', distance: 12, unit: 'km' }, state: 'hidden' },
                { id: '$created:4', placement: { relativeTo: '$created:1', bearing: 'SW', distance: 9, unit: 'km' }, state: 'hidden' },
            ],
            routes: [
                {
                    from: '$created:1', to: '$created:2', name: 'The Barrow Track',
                    distance: 12, unit: 'km', known: false, learned: 'Rumor of a track northwest into the barrow hills.',
                    fromAreaId: 'road-approach', toAreaId: 'barrow-mouth',
                },
                {
                    from: '$created:1', to: '$created:4', name: 'The Mine Road',
                    distance: 9, unit: 'km', known: false, learned: 'Rumor of a road southwest into the mine hills.',
                    fromAreaId: 'road-approach', toAreaId: 'mine-mouth',
                },
            ],
        },
        activateWorld: true,
        manualWorld: true,
    });
    const regionId = created.created[0].id;
    const hamletId = created.created[1].id;
    const barrowId = created.created[2].id;
    const barrowDeepId = created.created[3].id;
    const mineId = created.created[4].id;
    const mineDeepId = created.created[5].id;
    const rowIdFor = publicId => state.database.prepare('SELECT id FROM entries WHERE public_id = ?').get(publicId).id;
    const barrowRowId = rowIdFor(barrowId);
    const mineRowId = rowIdFor(mineId);
    state.database.prepare('UPDATE map_sites SET host_entry_id = ?, host_area_id = ? WHERE entry_id = ?')
        .run(barrowRowId, 'barrow-deep-gate', rowIdFor(barrowDeepId));
    state.database.prepare('UPDATE map_sites SET host_entry_id = ?, host_area_id = ? WHERE entry_id = ?')
        .run(mineRowId, 'mine-shaft-gate', rowIdFor(mineDeepId));
    const routes = lore.getScopeState(chat.chatId).value.spatial.routes;
    const barrowRouteId = routes.find(route => route.name === 'The Barrow Track')?.id || '';
    const mineRouteId = routes.find(route => route.name === 'The Mine Road')?.id || '';

    const queueSites = (siteIds, mutationId = crypto.randomUUID()) => chats.queueEvolutionTask({
        chatId: chat.chatId,
        expectedRevision: chat.revision,
        loadToken: chat.loadToken,
        profileId: profile.id,
        expectedProfileRevision: profile.revision,
        mutationId,
        options: { siteIds },
    });
    const runWith = (dispatchFn, { testHooks = {} } = {}) => new GenerationCoordinator(state, {
        chats, lore, directories,
        readSecret: () => 'dyno-secret',
        testHooks,
        provider: { async *dispatch(req) { yield* dispatchFn(req); } },
    }).waitForIdle();
    const cleanup = () => { close(); fs.rmSync(root, { recursive: true, force: true }); };

    return {
        get state() { return state; },
        get lore() { return lore; },
        get chats() { return chats; },
        get chat() { return chat; },
        profile, regionId, hamletId, barrowId, barrowDeepId, mineId, mineDeepId, barrowRouteId, mineRouteId,
        siteIds: { hamlet: hamletId, barrow: barrowId, barrowDeep: barrowDeepId, mine: mineId, mineDeep: mineDeepId },
        defaultPartyLocation: partyLocation,
        setField, setTime, queueSites, runWith, open, close, cleanup,
    };
}

function delveReadState(fx) {
    const docs = {};
    for (const [key, id] of Object.entries(fx.siteIds)) docs[key] = fx.lore.getMap(id).document;
    const maps = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value;
    const journeys = maps.mapEvolutionJourneys || [];
    return { docs, journeys, maps };
}

function delveAdventurerStatus(docs, journeys, name) {
    for (const doc of Object.values(docs)) {
        const asset = (doc.assets || []).find(entry => entry.name === name);
        if (asset) {
            return { name, place: doc.site, area: asset.location || null, state: asset.state || 'ACTIVE', entityId: asset.entity_id || null, inTransit: false };
        }
    }
    const trips = (journeys || [])
        .filter(journey => journey.status === 'in_transit' && journey.payload?.carrier?.name === name)
        .map(journey => ({ from: journey.fromSiteId, to: journey.toSiteId, departs: journey.departedAtLabel, arrives: journey.arrivesAtLabel }));
    if (trips.length) return { name, inTransit: true, trips };
    return { name, missing: true };
}

function delveLivingCount(doc, excludedNames) {
    return (doc.assets || [])
        .filter(asset => isLivingActor(asset) && !excludedNames.has(asset.name))
        .reduce((sum, asset) => sum + (Number.isInteger(asset.count) && asset.count > 0 ? asset.count : 1), 0);
}

async function runDelveArcCase(endpoint, { name = 'delve_30_day_arc' } = {}) {
    const days = Number(args.days) > 0 ? Math.floor(Number(args.days)) : 30;
    const tickHours = Number(args['tick-hours']) > 0 ? Number(args['tick-hours']) : 12;
    const ticksPerDay = 24 / tickHours;
    if (!Number.isInteger(ticksPerDay) || ticksPerDay < 1) throw new Error(`--tick-hours must divide 24 evenly (got ${tickHours})`);
    const fx = createDelveFixture({ partyLocation: 'The Gallowmire' });
    try {
        if (args['dry-run']) {
            const previews = {};
            for (const [key, siteId] of Object.entries(fx.siteIds)) previews[key] = buildDryRunPrompt(fx, siteId);
            if (args.verbose) {
                for (const [key, preview] of Object.entries(previews)) console.log(`\n=== DRY RUN ${name} (${key}) ===\n${preview.userPrompt}\n`);
            }
            return {
                name, suite: 'delve', dryRun: true, days, tickHours,
                systemChars: previews.hamlet.systemChars,
                userChars: Object.fromEntries(Object.entries(previews).map(([key, preview]) => [key, preview.userPrompt.length])),
            };
        }
        fx.setField('scheduler', 'mapEvolutionLastFiredBySite',
            Object.fromEntries(Object.values(fx.siteIds).map(id => [id, 'Day 1, 04:00'])), `${name}-watermarks`);
        const trace = [];
        const stageRef = { current: '' };
        const live = makeLiveProvider(endpoint, trace, stageRef);
        const stages = [];
        const timeline = [];
        const wedgedRuns = [];
        const startMinutes = 8 * 60;
        let currentMinutes = startMinutes;
        const excludedNames = new Set(DELVE_ADVENTURER_NAMES);

        const snapshotState = (label, stageSummaries) => {
            const { docs, journeys } = delveReadState(fx);
            timeline.push({
                label,
                timeLabel: formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes),
                minutes: currentMinutes,
                stages: stageSummaries,
                pop: {
                    hamlet: delveLivingCount(docs.hamlet, excludedNames),
                    barrow: delveLivingCount(docs.barrow, excludedNames),
                    barrowDeep: delveLivingCount(docs.barrowDeep, excludedNames),
                    mine: delveLivingCount(docs.mine, excludedNames),
                    mineDeep: delveLivingCount(docs.mineDeep, excludedNames),
                },
                adventurers: DELVE_ADVENTURER_NAMES.map(adventurerName => delveAdventurerStatus(docs, journeys, adventurerName)),
                inTransit: journeys.filter(journey => journey.status === 'in_transit').map(journey => ({
                    carrier: journey.payload?.carrier?.name || '', count: journey.payload?.carrier?.count || 1,
                    from: journey.fromSiteId, to: journey.toSiteId, arrives: journey.arrivesAtLabel,
                })),
                assets: Object.fromEntries(Object.entries(docs).map(([key, doc]) => [key,
                    (doc.assets || []).map(asset => ({ id: asset.id, name: asset.name, location: asset.location, count: asset.count, state: asset.state, entity_id: asset.entity_id || null }))])),
                journeys: journeys.map(journey => ({
                    id: journey.id, status: journey.status, connectionKind: journey.connectionKind,
                    from: journey.fromSiteId, to: journey.toSiteId, travelMinutes: journey.travelMinutes,
                    dep: journey.departedAtLabel, arr: journey.arrivesAtLabel, entityId: journey.entityId || null,
                })),
            });
        };

        const entityNames = () => {
            const { docs, journeys } = delveReadState(fx);
            const names = new Map();
            for (const doc of Object.values(docs)) {
                for (const asset of doc.assets || []) if (asset.entity_id && asset.name) names.set(asset.entity_id, asset.name);
            }
            for (const journey of journeys) {
                if (journey.entityId && journey.payload?.carrier?.name) names.set(journey.entityId, journey.payload.carrier.name);
            }
            return names;
        };

        const buildResult = (stoppedAtStage = null) => {
            const { docs, journeys } = delveReadState(fx);
            const namesByEntity = entityNames();
            const adventurerSummary = DELVE_ADVENTURERS.map(({ name: adventurerName }) => {
                const status = delveAdventurerStatus(docs, journeys, adventurerName);
                const entityId = status.entityId || [...namesByEntity.entries()].find(([, adName]) => adName === adventurerName)?.[0] || null;
                const delves = entityId
                    ? journeys.filter(journey => journey.connectionKind === 'route' && journey.fromSiteId === fx.hamletId && journey.entityId === entityId).length
                    : 0;
                return { name: adventurerName, ...status, delvesFromHamlet: delves };
            });
            const llmStages = stages.filter(stage => stage.attempts > 0);
            const firstShotCount = llmStages.filter(stage => stage.firstShot).length;
            const attempt1PromptTokens = trace
                .filter(entry => entry.purpose === 'map-evolution' && entry.attemptIndex === 1)
                .map(entry => ({ stage: entry.stage, promptTokens: entry.promptTokens }));
            return {
                name, suite: 'delve', model: endpoint.model, days, tickHours, stoppedAtStage,
                reasoningEffort: args['reasoning-effort'] || null,
                reasoningBudget: args['reasoning-budget'] === undefined ? null : Number(args['reasoning-budget']),
                totalStages: stages.length,
                llmStages: llmStages.length,
                firstShotCount,
                firstShotRate: llmStages.length ? Number((firstShotCount / llmStages.length).toFixed(3)) : 0,
                compressionCalls: stages.reduce((sum, stage) => sum + (stage.compressionCalls || 0), 0),
                compactedAssets: stages.reduce((sum, stage) => sum + (stage.compactedAssets || 0), 0),
                prunedAssets: stages.reduce((sum, stage) => sum + (stage.prunedAssets || 0), 0),
                totalClashes: stages.reduce((sum, stage) => sum + (stage.clashCount || 0), 0),
                totalClashAdjustments: stages.reduce((sum, stage) => sum + (stage.clashAdjustments?.length || 0), 0),
                totalEnRouteChecks: stages.reduce((sum, stage) => sum + (stage.encounters?.length || 0), 0),
                totalEnRouteMeetings: stages.reduce((sum, stage) => sum + (stage.encounters?.filter(encounter => encounter.status === 'met').length || 0), 0),
                routeJourneysHamletToBarrow: journeys.filter(journey => journey.connectionKind === 'route' && journey.fromSiteId === fx.hamletId && journey.toSiteId === fx.barrowId).length,
                routeJourneysHamletToMine: journeys.filter(journey => journey.connectionKind === 'route' && journey.fromSiteId === fx.hamletId && journey.toSiteId === fx.mineId).length,
                routeJourneysBarrowToHamlet: journeys.filter(journey => journey.connectionKind === 'route' && journey.fromSiteId === fx.barrowId && journey.toSiteId === fx.hamletId).length,
                routeJourneysMineToHamlet: journeys.filter(journey => journey.connectionKind === 'route' && journey.fromSiteId === fx.mineId && journey.toSiteId === fx.hamletId).length,
                gatewayJourneys: journeys.filter(journey => journey.connectionKind === 'gateway').length,
                totalDurationHours: Number(((currentMinutes - startMinutes) / 60).toFixed(2)),
                wedgedRunsRecovered: wedgedRuns.length,
                wedgedRuns,
                adventurerSummary,
                attempt1PromptTokens,
                delveJourneys: journeys,
                delveTimeline: timeline,
                delveStages: stages,
                delveSnapshots: Object.fromEntries(Object.entries(fx.siteIds).map(([key, id]) => [key, narratorSnapshot(fx, id)])),
                trace,
            };
        };

        const runOneSite = async (stageName, siteId) => {
            stageRef.current = stageName;
            const queued = fx.queueSites([siteId], `${name}-${stageName}`);
            // waitForIdle returns during durable retry delays (waiting_retry jobs
            // become claimable only after nextAttemptAt). Keep driving the
            // coordinator, like the production worker, until no job is waiting.
            let run;
            for (let retry = 0; ; retry++) {
                await fx.runWith(live);
                run = fx.state.getGenerationRun(queued.runId);
                const waiting = (run?.jobs || []).filter(job => job.status === 'waiting_retry');
                if (!waiting.length || retry >= 8) break;
                const nextAt = Math.min(...waiting.map(job => job.nextAttemptAt || Date.now()));
                console.log(`  [${name}] ${stageName} durable retried job(s): ${waiting.map(job => `${job.kind}#${job.attempts}`).join(', ')}`);
                await wait(Math.max(1000, nextAt - Date.now() + 250));
            }
            const evoJob = Array.isArray(run?.jobs) ? run.jobs.find(job => job.kind === 'map-evolution') : null;
            // Wedge recovery: a required follow-up job (the location-review
            // lorebook agent) can exhaust its retries and leave the run
            // 'streaming' forever, which blocks every later queue on this chat
            // (GENERATION_IN_PROGRESS). The map-evolution commit is already
            // durable, so abort the wedged run, record it, and continue.
            if (run && !['finalized', 'failed', 'aborted'].includes(run.status) && evoJob?.status === 'succeeded') {
                const active = (run.jobs || []).filter(job => ['queued', 'running', 'waiting_retry'].includes(job.status));
                if (!active.length) {
                    const failedJobs = (run.jobs || []).filter(job => job.status === 'failed')
                        .map(job => ({ kind: job.kind, code: job.error?.code || null }));
                    wedgedRuns.push({ stage: stageName, runId: run.id, failedJobs });
                    console.log(`  [${name}] ${stageName} WEDGED run recovered via abortGeneration; failed follow-up job(s): ${failedJobs.map(job => `${job.kind}:${job.code}`).join(', ') || 'none'}`);
                    try {
                        fx.state.abortGeneration(run.id, {});
                        run = fx.state.getGenerationRun(queued.runId);
                    } catch (error) {
                        console.log(`  [${name}] ${stageName} abortGeneration failed: ${error.message}`);
                    }
                }
            }
            const siteOut = evoJob?.output?.sites?.find(item => item.entryId === siteId) || {};
            const summary = {
                ...summarizeStage(stageName, run, trace),
                evoJobStatus: evoJob?.status || null,
                wedged: wedgedRuns.some(entry => entry.stage === stageName),
                compactedAssets: siteOut.compactedAssets || 0,
                prunedAssets: siteOut.prunedAssets || 0,
                clashAdjustments: Array.isArray(siteOut.clashAdjustments) ? siteOut.clashAdjustments : [],
                encounters: Array.isArray(evoJob?.output?.encounters) ? evoJob.output.encounters : [],
            };
            stages.push(summary);
            const { docs, journeys } = delveReadState(fx);
            const advTag = DELVE_ADVENTURER_NAMES.map(adventurerName => {
                const status = delveAdventurerStatus(docs, journeys, adventurerName);
                if (status.missing) return `${adventurerName}:MISSING`;
                if (status.inTransit) return `${adventurerName}:IN-TRANSIT`;
                return `${adventurerName}:${status.place}/${status.state}`;
            }).join(', ');
            const pop = {
                h: delveLivingCount(docs.hamlet, excludedNames), b: delveLivingCount(docs.barrow, excludedNames),
                bd: delveLivingCount(docs.barrowDeep, excludedNames), m: delveLivingCount(docs.mine, excludedNames),
                md: delveLivingCount(docs.mineDeep, excludedNames),
            };
            const firstEntry = trace.find(entry => entry.stage === stageName && entry.purpose === 'map-evolution' && entry.attemptIndex === 1);
            const clashTag = summary.clashCount > 0 ? `, clashes=${summary.clashCount}` : '';
            const encTag = summary.encounters.length > 0 ? `, enc=${summary.encounters.length}` : '';
            console.log(`  [${name}] ${stageName} @ ${formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes)} -> ${summary.runStatus} (att=${summary.attempts}, first=${summary.firstShot}, pTok=${firstEntry?.promptTokens ?? '?'}, cmp=${summary.compressionCalls}/+${summary.compactedAssets}d/-${summary.prunedAssets}p${clashTag}${encTag}) | ${advTag} | pop h:${pop.h} b:${pop.b} bd:${pop.bd} m:${pop.m} md:${pop.md} | ${summary.latencyMs}ms`);
            return summary;
        };

        const siteOrder = [
            ['hamlet', fx.hamletId], ['barrow', fx.barrowId], ['barrowDeep', fx.barrowDeepId],
            ['mine', fx.mineId], ['mineDeep', fx.mineDeepId],
        ];
        const totalTicks = days * ticksPerDay;
        for (let tick = 0; tick <= totalTicks; tick++) {
            currentMinutes = startMinutes + tick * tickHours * 60;
            fx.setTime(currentMinutes, `${name}-tick${tick}-time`);
            const day = Math.floor(tick / ticksPerDay) + 1;
            const phase = tick % ticksPerDay;
            const tickStages = [];
            for (const [key, siteId] of siteOrder) {
                const stageName = `d${day}_t${phase}_${key}`;
                const summary = await runOneSite(stageName, siteId);
                tickStages.push(summary);
                if (summary.evoJobStatus !== 'succeeded') {
                    snapshotState(`d${day}_t${phase}_${key}_failed`, tickStages);
                    return buildResult(stageName);
                }
            }
            snapshotState(`d${day}_t${phase}`, tickStages);
            if (tick % 10 === 0 || tick === totalTicks) {
                console.log(`  [${name}] --- tick ${tick}/${totalTicks} complete (Day ${day}, phase ${phase}, ${formatCampaignTime(fx.state.database, fx.chat.chatId, currentMinutes)}) ---`);
            }
        }

        return buildResult(null);
    } finally {
        fx.cleanup();
    }
}

const REGISTRY = [
    { name: 'simulation_control_room', suite: 'control-room', run: runSimulationControlRoom },
    { name: 'winter_road', suite: 'winter', run: runWinterRoad },
    { name: 'winter_dispatch', suite: 'winter', run: ep => runWinterRoad(ep, { liveDispatch: true }) },
    { name: 'winter_purchase', suite: 'winter', run: ep => runWinterRoad(ep, { purchase: true }) },
    ...championCases({ args, createFixture, buildEnRouteScenarioJourneys, makeLiveProvider }),
    ...progressionCases({ args, createFixture, makeLiveProvider, extractCorrectionExcerpt, assert, GenerationCoordinator }),
    { name: 'baseline_legacy_left', suite: 'baseline', run: runBaseline },
    { name: 'roundtrip_short_steps', suite: 'mechanical', run: runRoundtripShortSteps },
    { name: 'long_advance_equivalence', suite: 'mechanical', run: runLongAdvanceEquivalence },
    { name: 'adversarial_invariants', suite: 'mechanical', run: runAdversarialInvariants },
    { name: 'gateway_mechanical', suite: 'mechanical', run: runGatewayMechanical },
    { name: 'enroute_mechanical', suite: 'mechanical', run: runEnRouteMechanical },
    { name: 'enroute_hostile_clash', suite: 'enroute', run: ep => runEnRouteLiveCase('enroute_hostile_clash', ep) },
    { name: 'enroute_friendly_parley', suite: 'enroute', run: ep => runEnRouteLiveCase('enroute_friendly_parley', ep) },
    { name: 'enroute_evasive_pass', suite: 'enroute', run: ep => runEnRouteLiveCase('enroute_evasive_pass', ep) },
    { name: 'siege_from_approach_open', suite: 'siege', run: ep => runSiegeCase('siege_from_approach_open', { barricaded: false, startAtApproach: true }, ep) },
    { name: 'siege_from_approach_barricaded', suite: 'siege', run: ep => runSiegeCase('siege_from_approach_barricaded', { barricaded: true, startAtApproach: true }, ep) },
    { name: 'siege_from_stronghold_open', suite: 'siege', run: ep => runSiegeCase('siege_from_stronghold_open', { barricaded: false }, ep) },
    { name: 'siege_from_stronghold_barricaded', suite: 'siege', run: ep => runSiegeCase('siege_from_stronghold_barricaded', { barricaded: true }, ep) },
    { name: 'siege_player_at_gate', suite: 'siege', run: ep => runSiegeCase('siege_player_at_gate', { barricaded: true, playerAtGate: true }, ep) },
    { name: 'siege_long_arc', suite: 'long', run: ep => runLongArcCase(ep, { name: 'siege_long_arc', jointStepHours: [6, 8, 8, 8, 8], includeTrainer: false }) },
    { name: 'siege_week_arc', suite: 'long', run: ep => runLongArcCase(ep, { name: 'siege_week_arc', jointStepHours: Array(13).fill(12), includeTrainer: true }) },
    { name: 'tristram_undercroft_arc', suite: 'tristram', run: ep => runTristramArcCase(ep, { name: 'tristram_undercroft_arc', includeAdventurers: false }) },
    { name: 'tristram_adventurers_arc', suite: 'tristram', run: ep => runTristramArcCase(ep, { name: 'tristram_adventurers_arc', includeAdventurers: true }) },
    { name: 'combined_two_threats_arc', suite: 'combined', run: runCombinedArcCase },
    { name: 'feudal_defense_arc', suite: 'feudal', run: runFeudalDefenseArcCase },
    { name: 'feudal_tourist_narrator', suite: 'feudal_narrator', run: runFeudalTouristNarrator },
    { name: 'delve_30_day_arc', suite: 'delve', run: ep => runDelveArcCase(ep) },
];

const selected = REGISTRY.filter(entry =>
    (args.case !== 'all' || args.suite === 'all' || entry.suite === args.suite)
    && (args.case === 'all' || entry.name === args.case));

if (!selected.length) {
    console.error(`No matching cases for suite=${args.suite}, case=${args.case}`);
    process.exit(1);
}

const LIVE_SUITES = ['control-room', 'winter', 'champions', 'progression', 'siege', 'long', 'tristram', 'combined', 'enroute', 'feudal', 'feudal_narrator', 'delve'];
const SCRIPTED_DRY_SUITES = ['progression-mechanical'];
const needsLive = !args['dry-run'] && selected.some(entry => LIVE_SUITES.includes(entry.suite));
const endpoint = needsLive ? await discoverEndpoint() : null;
const results = [];
for (const entry of selected) {
    if (args['dry-run'] && !LIVE_SUITES.includes(entry.suite) && !SCRIPTED_DRY_SUITES.includes(entry.suite)) {
        const fx = createFixture({ barricaded: true });
        try {
            const preview = buildDryRunPrompt(fx, fx.strongholdId);
            results.push({ name: entry.name, suite: entry.suite, dryRun: true, systemChars: preview.systemChars, userChars: preview.userPrompt.length });
        } finally {
            fx.cleanup();
        }
        continue;
    }
    const result = await entry.run(endpoint);
    results.push(result);
    if (result.suite?.startsWith('progression')) {
        console.log(JSON.stringify(result.consoleSummary || { name: result.name, suite: result.suite, passed: result.passed }));
    } else if (result.suite === 'control-room') {
        const { trace: _trace, prompts, stages, ...summary } = result;
        void _trace;
        console.log(JSON.stringify({ ...summary, stages: stages.length, capturedPrompts: prompts.length }));
    } else if (result.suite === 'champions') {
        console.log(JSON.stringify({ ...result, trace: undefined, requests: args.verbose ? result.requests : undefined }));
    } else if (LIVE_SUITES.includes(result.suite) && !result.dryRun) {
        const { trace: _trace, narratorSnapshot: _snap, villageThreads: _threads, strongholdSnapshot: _sSnap, villageSnapshot: _vSnap, townSnapshot: _tSnap, undercroftSnapshot: _uSnap, hamletSnapshot: _hSnap, cragtoothSnapshot: _cSnap, bogfangSnapshot: _bSnap, castleSnapshot: _casSnap, finalState: _fState, turn1Messages: _t1m, delveJourneys: _dj, delveTimeline: _dtl, delveStages: _dst, delveSnapshots: _dss, ...compact } = result;
        void _trace; void _snap; void _threads; void _sSnap; void _vSnap; void _tSnap; void _uSnap; void _hSnap; void _cSnap; void _bSnap; void _casSnap; void _fState; void _t1m; void _dj; void _dtl; void _dst; void _dss;
        console.log(JSON.stringify(compact));
    } else {
        console.log(JSON.stringify(result));
    }
}

if (args.save) {
    fs.writeFileSync(args.save, JSON.stringify({ model: endpoint?.model || null, results }, null, 2));
}
const failed = results.filter(result => result.passed === false);
if (args['dry-run']) {
    console.log(`${failed.length ? 'DRY RUN FAILED' : 'DRY RUN OK'} (${results.length - failed.length}/${results.length} case(s))`);
    if (failed.length) process.exitCode = 1;
} else {
    console.log(`PASSED ${results.length - failed.length}/${selected.length} case(s)`);
    if (failed.length) process.exitCode = 1;
}
