import { keywordHits } from './lore-keywords.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { getJobGenerationRun } from './derived-rebuild.js';
import { restContinuation } from '../../public/scripts/multihog/spell-preparation.js';
import {
    syncDungeonRealityState,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { hydrateRuntimeView } from '../../public/scripts/extensions/multihog/src/state/state-hydration.js';
import { shouldProcessRegexRelationshipUpdates } from '../../public/scripts/extensions/multihog/src/state/relationship-prompts.js';
import { buildRelationshipEffects, extractNarratorRelationshipCommands } from './relationship-effects.js';
import { isSkeletonEntry } from '../../public/scripts/extensions/multihog/src/state/lore-entry-role.js';
import { partyDepartureMemo } from './bench-timers.js';

export const DETERMINISTIC_POST_TURN_KINDS = Object.freeze([
    'map-and-relationships',
    'keyword-activation',
    'combat-rng',
]);

export const MODELED_AGENT_KINDS = Object.freeze([
    'state-tracker',
    'map-updater',
    'world-progression',
    'map-evolution',
    'lorebook-agent',
    'lorebook-cleanup',
    'world-progression-recheck',
]);

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function turnMessages(chats, run) {
    const chat = chats?.getChat?.(run.chatId);
    const messages = chat?.messages || [];
    const reply = messages.find(message => message.message_id === run.assistantMessageId);
    const rest = run.promptSnapshot?.instruction === restContinuation
        && messages.find(message => message.message_id === run.promptSnapshot.targetMessageId);
    const assistant = rest && reply ? { ...reply, mes: [rest.mes, reply.mes].join('\n') } : reply;
    const user = messages.find(message => message.message_id === run.userMessageId);
    return { chat, messages, assistant, user };
}

function scanText(user, assistant) {
    return [user?.mes, assistant?.mes].filter(Boolean).join('\n');
}

function executeMapAndRelationships({ repository, chats, lore, run, job }) {
    const { messages, assistant } = turnMessages(chats, run);
    const map = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.MAP);
    const existing = asObject(map.value.dungeonReality);
    const captured = syncDungeonRealityState(existing, messages);
    const operations = [];
    if (captured.changed && captured.state) {
        operations.push({ type: 'set', path: 'dungeonReality', value: captured.state });
    }
    const componentWrites = operations.length ? [{
        component: MULTIHOG_COMPONENTS.MAP, expectedRevision: map.revision, operations,
    }] : [];
    // Use the policy frozen for this turn, not whatever configuration is visible now.
    const components = run.promptSnapshot?.components || {};
    const settings = hydrateRuntimeView({
        ...asObject(components['global-config']?.value),
        ...asObject(components['campaign-config']?.value),
        ...asObject(components.tracker?.value),
    });
    const commands = extractNarratorRelationshipCommands(assistant?.mes);
    let relationshipApplied = 0;
    let unresolvedRelationships = [];
    const tracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
    const trackerOperations = [];
    const benchRequests = job.payload?.benchRequests || [];
    const departures = job.payload?.permanentDepartures || [];
    if (benchRequests.length || departures.length) {
        const memo = partyDepartureMemo(tracker.value, benchRequests, departures);
        if (memo !== undefined) trackerOperations.push({ type: 'set', path: 'currentMemo', value: memo });
    }
    if (commands.length && shouldProcessRegexRelationshipUpdates(settings)) {
        const catalog = lore?.catalog?.({ scopeId: settings.lorebookScopeId || run.chatId }) || [];
        const applied = buildRelationshipEffects(tracker.value, commands, catalog, settings, 'narrator');
        relationshipApplied = applied.applied;
        unresolvedRelationships = applied.unresolved;
        if (applied.applied) trackerOperations.push(...applied.operations);
    }
    if (trackerOperations.length) componentWrites.push({
        component: MULTIHOG_COMPONENTS.TRACKER, expectedRevision: tracker.revision, operations: trackerOperations,
    });
    const output = {
        capturedMaps: Number(captured.capturedChunks || 0),
        mapChanged: Boolean(captured.changed),
        relationshipCommands: commands.length,
        relationshipApplied,
        unresolvedRelationships,
        errors: captured.errors || [],
    };
    return { output, componentWrites };
}

function executeKeywordActivation({ lore, chats, run }) {
    if (!lore) return { output: { matched: [], skipped: 'lore-repository-unavailable' } };
    const components = run.promptSnapshot?.components || {};
    const settings = hydrateRuntimeView({
        ...asObject(components['global-config']?.value),
        ...asObject(components['campaign-config']?.value),
    });
    const scopeId = String(settings.lorebookScopeId || run.chatId);
    const { messages, user, assistant } = turnMessages(chats, run);
    const recentMessages = messages.filter(message => message && !message.is_system);
    const haystack = scanText(user, assistant);
    const catalog = lore.catalog({ scopeId }) || [];
    const byId = new Map();
    const matched = [];
    for (const entry of catalog) {
        if (isSkeletonEntry(entry)) continue;
        byId.set(entry.id, entry);
        if ((entry.keys || []).some(key => keywordHits(haystack, key))) matched.push(entry.id);
    }
    const current = lore.getScopeState(scopeId);
    const existingKeywords = Array.isArray(current.value.keywordActivatedKeys) ? current.value.keywordActivatedKeys : [];
    const pinnedSet = new Set(Array.isArray(current.value.pinnedRouterKeys) ? current.value.pinnedRouterKeys : []);
    const activeRouterKeys = Array.isArray(current.value.activeRouterKeys) ? current.value.activeRouterKeys : [];
    const matchedSet = new Set(matched);
    // Auto-expire previously keyword-activated entries whose keywords have left the scan window.
    const surviving = [];
    const expired = [];
    for (const id of existingKeywords) {
        if (matchedSet.has(id)) continue; // refreshed below at highest priority (end)
        if (pinnedSet.has(id)) {
            surviving.push(id);
            continue;
        }
        const entry = byId.get(id);
        if (!entry) {
            expired.push(id);
            continue;
        }
        const keys = Array.isArray(entry.keys) ? entry.keys : [];
        if (!keys.length) {
            surviving.push(id);
            continue;
        }
        const depth = Number.isFinite(Number(entry.depth)) && Number(entry.depth) > 0
            ? Math.trunc(Number(entry.depth))
            : 4;
        const windowText = recentMessages.slice(-depth).map(m => String(m.mes || '')).join('\n');
        if (keys.some(key => keywordHits(windowText, key))) surviving.push(id);
        else expired.push(id);
    }
    const nextKeywords = [...new Set([...surviving, ...matched])];
    // Apply routerMaxKeywordOverflow cap: total active (agent + keyword) <= routerMaxActivations + routerMaxKeywordOverflow.
    const overflowCap = Math.max(0, Math.floor(Number(settings.routerMaxKeywordOverflow ?? 0) || 0));
    const evicted = [];
    if (overflowCap > 0) {
        const maxActive = Math.max(1, Math.floor(Number(settings.routerMaxActivations) || 12));
        const hardCeiling = maxActive + overflowCap;
        const activeUnion = new Set([...activeRouterKeys, ...pinnedSet, ...nextKeywords]);
        let excess = activeUnion.size - hardCeiling;
        if (excess > 0) {
            for (let i = 0; i < nextKeywords.length && excess > 0;) {
                const id = nextKeywords[i];
                if (pinnedSet.has(id) || activeRouterKeys.includes(id)) {
                    i++;
                    continue;
                }
                nextKeywords.splice(i, 1);
                evicted.push(id);
                excess--;
            }
        }
    }
    const changed = nextKeywords.length !== existingKeywords.length
        || nextKeywords.some((id, index) => id !== existingKeywords[index]);
    const scopeWrite = !changed ? null
        : { expectedRevision: current.revision, state: { ...current.value, keywordActivatedKeys: nextKeywords } };
    return { output: { matched, expired, evicted, scopeId, keywordActivatedKeys: nextKeywords }, scopeWrite };
}

function executeCombatRng({ repository, run }) {
    const tracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
    const memo = String(tracker.value.currentMemo || '');
    return { combat: /\[COMBAT\][\s\S]*?\[\/COMBAT\]/i.test(memo) };
}

/**
 * Runs a claimed deterministic post-turn job. Agent jobs without a server
 * handler must stay queued; this function refuses them.
 */
export function executePostTurnJob({ repository, chats, lore, job }) {
    const run = getJobGenerationRun(repository, job);
    if (job.kind === 'map-and-relationships') {
        return executeMapAndRelationships({ repository, chats, lore, job, run });
    }
    if (job.kind === 'keyword-activation') {
        return executeKeywordActivation({ lore, chats, run });
    }
    if (job.kind === 'combat-rng') {
        return { output: executeCombatRng({ repository, run }) };
    }
    throw new Error(`No server handler for post-turn job kind: ${job.kind}`);
}
