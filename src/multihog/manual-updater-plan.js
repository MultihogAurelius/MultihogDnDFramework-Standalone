import { ChatStateError } from '../chat-state/errors.js';
import { readStoredMap } from '../lorebooks/map-store.js';
import { locationContainsSiteRoot, normalizeDungeonLabel } from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';

export function validateManualUpdaterOptions(value = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !['siteId', 'instruction', 'lookback'].includes(key))) {
        throw new ChatStateError('Invalid manual Map Updater options.', 'INVALID_AGENT_OPTIONS', 400);
    }
    const { siteId = null, instruction = '', lookback = null } = value;
    if ((siteId !== null && (typeof siteId !== 'string' || !/^[A-Z][A-Z0-9_]{0,31}:[1-9]\d*$/.test(siteId)))
        || typeof instruction !== 'string' || Buffer.byteLength(instruction) > 64 * 1024
        || (lookback !== null && (!Number.isSafeInteger(lookback) || lookback < 0 || lookback > 100))) {
        throw new ChatStateError('Invalid manual Map Updater target, instruction or lookback.', 'INVALID_AGENT_OPTIONS', 400);
    }
    return { siteId, instruction: instruction.trim(), lookback };
}

function findInstructionMentionedSites(instruction, sites) {
    const normalizedInstruction = ` ${normalizeDungeonLabel(instruction)} `;
    if (!normalizedInstruction.trim()) return [];
    const matched = sites.filter(({ root }) => {
        const normalizedRoot = normalizeDungeonLabel(root);
        return normalizedRoot.length >= 2 && normalizedInstruction.includes(` ${normalizedRoot} `);
    });
    if (!matched.length) return [];
    matched.sort((a, b) => normalizeDungeonLabel(b.root).length - normalizeDungeonLabel(a.root).length);
    const maximal = [];
    for (const candidate of matched) {
        const key = normalizeDungeonLabel(candidate.root);
        const shadowed = maximal.some(item => {
            const existingKey = normalizeDungeonLabel(item.root);
            return existingKey !== key && ` ${existingKey} `.includes(` ${key} `);
        });
        if (!shadowed) maximal.push(candidate);
    }
    return maximal;
}

/** Resolve an explicit ID, a uniquely named map in a direct command, or the footer location into an immutable scoped map ID. */
export function composeManualUpdaterPlan(database, chatId, intent) {
    const config = database.prepare(`SELECT payload FROM multihog_components
        WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config'`).get(chatId);
    const scopeId = String((config ? JSON.parse(config.payload).lorebookScopeId : '') || chatId);
    const allSites = database.prepare(`SELECT e.id AS row_id, e.public_id, e.label FROM map_sites m
        JOIN entries e ON e.id = m.entry_id JOIN scope_books s ON s.lorebook_id = e.lorebook_id
        WHERE s.scope_id = ? AND (? IS NULL OR e.public_id = ?)`).all(scopeId, intent.siteId, intent.siteId).flatMap(row => {
        const stored = readStoredMap(database, row.row_id);
        if (!stored?.document) return [];
        const root = stored.document.site || row.label;
        return [{ id: row.public_id, root }];
    });
    if (intent.siteId) {
        if (!allSites.length) {
            throw new ChatStateError('The requested map is missing or outside this campaign.', 'MAP_SCOPE_CONFLICT', 409);
        }
        return { ...intent, siteId: allSites[0].id, scopeId };
    }
    const instructionMatches = intent.instruction ? findInstructionMentionedSites(intent.instruction, allSites) : [];
    if (instructionMatches.length === 1) {
        return { ...intent, siteId: instructionMatches[0].id, scopeId };
    }
    if (instructionMatches.length > 1) {
        const distinctRoots = new Set(instructionMatches.map(item => normalizeDungeonLabel(item.root)));
        if (distinctRoots.size === 1) {
            throw new ChatStateError('More than one scoped map has this canonical site name.', 'MAP_SITE_AMBIGUOUS', 409);
        }
    }
    const committedLoc = resolveCommittedLocation(database, { chatId, scopeId });
    if (committedLoc.kind === 'mapped' && committedLoc.siteId) {
        const matched = allSites.find(item => item.id === committedLoc.siteId);
        return { ...intent, siteId: matched ? matched.id : null, scopeId };
    }
    if (committedLoc.isUncertain && /ambiguous-site/.test(committedLoc.occupancy?.reason || '')) {
        throw new ChatStateError('More than one scoped map has this canonical site name.', 'MAP_SITE_AMBIGUOUS', 409);
    }
    if (committedLoc.kind === 'unmapped' && committedLoc.locationText) {
        const candidates = allSites.filter(({ root }) => Boolean(locationContainsSiteRoot(committedLoc.locationText, root)));
        candidates.sort((a, b) => normalizeDungeonLabel(b.root).length - normalizeDungeonLabel(a.root).length);
        if (!candidates.length) return { ...intent, siteId: null, scopeId };
        if (candidates.some((candidate, index) => index > 0
            && normalizeDungeonLabel(candidate.root) === normalizeDungeonLabel(candidates[0].root))) {
            throw new ChatStateError('More than one scoped map has this canonical site name.', 'MAP_SITE_AMBIGUOUS', 409);
        }
        return { ...intent, siteId: candidates[0].id, scopeId };
    }
    return { ...intent, siteId: null, scopeId };
}
