import crypto from 'node:crypto';
import { decode } from 'html-entities';
import { MultihogStateError } from './errors.js';
import { resolvePromptSettings } from '../../public/scripts/multihog/managed-main.js';
import { resolveCampaignPlayer } from '../../public/scripts/extensions/multihog/src/state/player-identity.js';
import { isCyoaEnabled } from '../../public/scripts/extensions/multihog/src/state/section-enabled.js';
import { cleanToolCallMessage, memoForGmContext } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { readStoredMap } from '../lorebooks/map-store.js';
import {
    formatDungeonMapForPlayer,
    locationContainsSiteRoot,
    normalizeDungeonLabel,
    projectDungeonMapForPlayer,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';
import {
    buildSpectatorPilotMessages,
    defaultSpectatorPresetPrompt,
    normalizeSpectatorPreset,
    SPECTATOR_PRESETS,
    stripHiddenMarkup,
} from '../../public/scripts/multihog/spectator-pilot.js';

export const SPECTATOR_PILOT_CONTRACT = 'spectator-pilot-v1';

const ALLOWED_INTENT_KEYS = Object.freeze([
    'kind',
    'controllerId',
    'authorityEpoch',
    'ordersRevision',
    'preset',
    'objective',
    'orders',
]);
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const MAX_OBJECTIVE_BYTES = 4000;
const MAX_ORDERS_BYTES = 8000;
const MAX_HISTORY_MESSAGES = 16;
const MAX_THOUGHTS = 32;
const MAX_THOUGHT_CHARS = 6000;

const checksum = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = message => { throw new MultihogStateError(message, 'INVALID_SPECTATOR_INTENT', 400); };

/**
 * Validate a client-submitted Spectator pilot intent.
 * Clients may pass authority/briefing metadata only — never prompts, history, maps, or tools.
 */
export function validateSpectatorPilotIntent(intent, scope = 'campaign') {
    if (scope !== 'campaign') fail('Direct requires an active campaign chat.');
    if (!intent || typeof intent !== 'object' || Array.isArray(intent)
        || intent.kind !== 'spectator-pilot'
        || Object.keys(intent).some(key => !ALLOWED_INTENT_KEYS.includes(key))) {
        fail('Invalid Spectator pilot intent payload.');
    }
    if (typeof intent.controllerId !== 'string' || !intent.controllerId.trim() || intent.controllerId.length > 128) {
        fail('Spectator pilot requires a valid controller ID.');
    }
    if (!Number.isSafeInteger(intent.authorityEpoch) || intent.authorityEpoch < 1) {
        fail('Spectator pilot requires a positive authority epoch.');
    }
    if (!Number.isSafeInteger(intent.ordersRevision) || intent.ordersRevision < 1) {
        fail('Spectator pilot requires a positive orders revision.');
    }
    if (!SPECTATOR_PRESETS.includes(intent.preset)) {
        fail('Spectator preset must be "roleplay" or "competitive".');
    }
    if (typeof intent.objective !== 'string' || Buffer.byteLength(intent.objective) > MAX_OBJECTIVE_BYTES
        || CONTROL_CHAR_RE.test(intent.objective)) {
        fail('Spectator objective must be plain text up to 4,000 bytes.');
    }
    if (typeof intent.orders !== 'string' || Buffer.byteLength(intent.orders) > MAX_ORDERS_BYTES
        || CONTROL_CHAR_RE.test(intent.orders)) {
        fail('Spectator orders must be plain text up to 8,000 bytes.');
    }
}

function redactHiddenExits(document) {
    const projected = projectDungeonMapForPlayer(document);
    const revealedIds = new Set(
        (projected.areas || [])
            .filter(area => area.knowledge === 'VISITED' || area.knowledge === 'DISCOVERED')
            .map(area => area.id),
    );
    const areas = (projected.areas || []).map(area => {
        if (!revealedIds.has(area.id)) return area;
        const connections = (area.connections || []).filter(connection => {
            if (revealedIds.has(connection.to)) return true;
            const detail = String(connection?.detail || '').trim();
            const privateIdx = detail.search(/\[PRIVATE(?:\s*:|\])/i);
            if (privateIdx >= 0) {
                const publicPrefix = detail.slice(0, privateIdx).trim();
                if (!publicPrefix) return false;
            }
            return true;
        });
        return { ...area, connections };
    });
    return { ...projected, areas };
}

function extractPlayerQuests(trackerValue) {
    const quests = trackerValue?.quests;
    if (!Array.isArray(quests)) return [];
    return quests
        .filter(quest => quest && typeof quest === 'object')
        .map(quest => ({
            title: stripHiddenMarkup(quest.title || quest.name || ''),
            status: stripHiddenMarkup(quest.status || ''),
            summary: stripHiddenMarkup(quest.summary || quest.description || quest.objective || ''),
        }))
        .filter(quest => quest.title);
}

function extractVisibleChoices(settings, tail) {
    if (!isCyoaEnabled(settings) || !tail || tail.is_user || tail.is_system) return [];
    const choiceBlock = String(tail.mes || tail.content || '').match(/<choices\b[^>]*>([\s\S]*?)<\/choices>/i)?.[1] || '';
    if (!choiceBlock) return [];
    return [...choiceBlock.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)]
        .filter(match => !/(?:^|\s)disabled(?:\s|=|$)/i.test(match[1]))
        .map(match => decode(match[2].replace(/<[^>]*>/g, '')).trim())
        .filter(Boolean)
        .slice(0, 50);
}

/**
 * Build a strictly player-visible Spectator pilot prompt inside the owning queue transaction.
 * Excludes worldInstructions, inactive/raw lorebook entries, GM notes, hidden maps,
 * unrevealed exits marked [PRIVATE], tool payloads, and provider reasoning.
 */
export function buildSpectatorPilotPayload(intent, values, _main, { database, scope = 'campaign', chatId, components, inputRevisions, excludeMessageId = null }) {
    validateSpectatorPilotIntent(intent, scope);
    const settings = resolvePromptSettings(values);
    const preset = normalizeSpectatorPreset(intent.preset);
    const presetKey = preset === 'competitive' ? 'spectatorCompetitivePrompt' : 'spectatorRoleplayPrompt';
    const presetPrompt = String(settings[presetKey] || '').trim() || defaultSpectatorPresetPrompt(preset);

    const trackerValue = components?.tracker?.value || {};
    const character = resolveCampaignPlayer(trackerValue);
    const memo = memoForGmContext(trackerValue.currentMemo || '', { modules: settings.modules || {} });
    const quests = extractPlayerQuests(trackerValue);

    const rawMessages = database.prepare(`SELECT message_id AS id, revision, payload_json FROM chat_messages
        WHERE chat_id = ? AND (? IS NULL OR message_id <> ?) ORDER BY ordinal`)
        .all(chatId, excludeMessageId, excludeMessageId)
        .map(row => ({ ...JSON.parse(row.payload_json), id: row.id, revision: Number(row.revision) }));

    const visibleMessages = rawMessages.filter(message => {
        if (message.is_system) return false;
        const cleaned = stripHiddenMarkup(cleanToolCallMessage(String(message.mes || message.content || '')));
        return Boolean(cleaned);
    });
    const recent = visibleMessages.slice(-MAX_HISTORY_MESSAGES);
    const remembered = new Map();
    let remaining = MAX_THOUGHT_CHARS;
    for (let i = visibleMessages.length - 1; i >= 0 && remembered.size < MAX_THOUGHTS; i--) {
        const message = visibleMessages[i];
        const pilot = message.extra?.spectator;
        if (!message.is_user || pilot?.authoredBy !== 'spectator' || pilot.preset !== preset
            || message.name !== (character.name || 'Player') || typeof pilot.thought !== 'string') continue;
        const thought = stripHiddenMarkup(pilot.thought.slice(0, 480)).replace(/\s+/g, ' ');
        if (!thought) continue;
        if (thought.length > remaining) break;
        remembered.set(message.id, thought);
        remaining -= thought.length;
    }
    const older = visibleMessages.slice(0, -MAX_HISTORY_MESSAGES).filter(message => remembered.has(message.id));
    const history = recent.map(message => ({
        is_user: Boolean(message.is_user),
        is_system: false,
        thought: remembered.get(message.id),
        mes: cleanToolCallMessage(String(message.mes || message.content || '')),
    }));

    const tail = visibleMessages.at(-1) || null;
    const choices = extractVisibleChoices(settings, tail);

    const scopeId = String(components?.['campaign-config']?.value?.lorebookScopeId || chatId);
    const committedLoc = resolveCommittedLocation(database, { chatId, scopeId,
        ...(excludeMessageId ? { excludeMessageId } : {}) });
    const location = committedLoc.locationText || '';
    const mapEntries = database.prepare(`SELECT e.id AS row_id, e.public_id, e.label, e.revision FROM entries e
        JOIN scope_books s ON s.lorebook_id = e.lorebook_id WHERE s.scope_id = ? ORDER BY e.id`).all(scopeId);
    const matchingMaps = mapEntries.flatMap(entry => {
        const stored = readStoredMap(database, entry.row_id);
        const document = stored?.document;
        if (!document) return [];
        const root = document.site || entry.label;
        if (committedLoc.kind === 'mapped' && committedLoc.siteId) {
            return entry.public_id === committedLoc.siteId ? [{ entry, document, root }] : [];
        }
        if (committedLoc.kind === 'unmapped' && location) {
            return locationContainsSiteRoot(location, root) ? [{ entry, document, root }] : [];
        }
        return [];
    }).sort((a, b) => normalizeDungeonLabel(b.root).length - normalizeDungeonLabel(a.root).length);

    let playerMap = '';
    if (matchingMaps[0]) {
        const redactedDoc = redactHiddenExits(matchingMaps[0].document);
        playerMap = formatDungeonMapForPlayer(redactedDoc, location);
    }

    inputRevisions.spectatorStory = [...older, ...recent].map(({ id, revision }) => ({ id, revision }));
    inputRevisions.spectatorOrdersRevision = intent.ordersRevision;
    inputRevisions.spectatorMap = matchingMaps[0]
        ? { id: matchingMaps[0].entry.public_id, revision: Number(matchingMaps[0].entry.revision) }
        : null;
    inputRevisions.spectatorContextChecksum = checksum({
        preset,
        ordersRevision: intent.ordersRevision,
        story: inputRevisions.spectatorStory,
        map: inputRevisions.spectatorMap,
    });

    const built = buildSpectatorPilotMessages({
        preset,
        presetPrompt,
        objective: intent.objective,
        orders: intent.orders,
        character,
        memo,
        quests,
        playerMap,
        history,
        earlierThoughts: older.map(message => remembered.get(message.id)),
        choices,
        maxHistoryMessages: MAX_HISTORY_MESSAGES,
    });

    return {
        messages: built.messages,
        tools: [],
        policy: {
            macroExpansion: 'literal',
            outputCleanup: 'none',
            providerStreaming: true,
            resultContract: SPECTATOR_PILOT_CONTRACT,
            maxAttempts: 1,
            preset,
            ordersRevision: intent.ordersRevision,
            authorityEpoch: intent.authorityEpoch,
            playerName: character.name || 'Player',
        },
    };
}
