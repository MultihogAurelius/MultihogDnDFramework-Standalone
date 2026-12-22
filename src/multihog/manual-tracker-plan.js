import { CREATION_DEFAULTS, expandCreationTemplate } from '../../public/scripts/multihog/creation-prompts.js';
import { buildOnboardingActiveBlocks, DEFAULT_STOCK_PROMPTS, resolveTimePromptKey } from '../../public/scripts/extensions/multihog/constants.js';
import { normalizeCalendarDates } from '../../public/scripts/multihog/calendar-date.js';
import { formatXpTablePromptBlock } from '../../public/scripts/multihog/xp-progression.js';
import { buildModulesInstructionText, cleanToolCallMessage } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { buildDirectPromptSystemPrompt, DIRECT_PROMPT_SYSTEM_MODES }
    from '../../public/scripts/extensions/multihog/src/state/direct-prompt-system.js';
import { buildStateTrackerRelationshipCommandInstruction, getRelationshipUpdateMode, RELATIONSHIP_UPDATE_MODES }
    from '../../public/scripts/extensions/multihog/src/state/relationship-prompts.js';
import { getNpcRelationshipMax } from '../../public/scripts/extensions/multihog/src/state/relationship-math.js';
import { measurePromptText } from './prompt-accounting.js';
import { ChatStateError } from '../chat-state/errors.js';
import { applyChatSetup } from '../../public/scripts/extensions/multihog/src/state/chat-setup.js';
import { hydrateRuntimeView } from '../../public/scripts/extensions/multihog/src/state/state-hydration.js';
import { readHistoryBlob } from './tracker-history.js';
import { memoHistoryText } from './memo-actors.js';
import { buildApplyLibraryCardAsPcPrompt } from '../../public/scripts/extensions/multihog/npc-library-lib.js';
import { enabledProgressionGuidance, guidanceText } from '../../public/scripts/multihog/progression-guidance.js';
import { buildTrackerPatchInstruction } from '../../public/scripts/multihog/module-prompt.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { hasTrackerPatchCollision } from './tracker-stat-diff.js';

const MAX_PLAN_BYTES = 16 * 1024 * 1024;

export function validateManualTrackerOptions(value = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !['mode', 'instruction', 'lookback', 'systemPromptMode', 'attachProgressionDocs', 'usePatches', 'libraryId', 'expectedGlobalRevision', 'expectedTrackerRevision'].includes(key))) {
        throw new ChatStateError('Invalid manual Tracker options.', 'INVALID_AGENT_OPTIONS', 400);
    }
    const { mode = 'update', instruction = '', lookback = null,
        systemPromptMode = DIRECT_PROMPT_SYSTEM_MODES.STATE_EXTRACTOR } = value;
    if (!['update', 'audit', 'direct', 'character-setup', 'library-player', 'library-party'].includes(mode) || typeof instruction !== 'string'
        || Buffer.byteLength(instruction) > 64 * 1024 || (['direct', 'character-setup'].includes(mode) && !instruction.trim())
        || (lookback !== null && (!Number.isSafeInteger(lookback) || lookback < 0 || lookback > 10000))
        || !Object.values(DIRECT_PROMPT_SYSTEM_MODES).includes(systemPromptMode)
        || (value.attachProgressionDocs !== undefined && (mode !== 'direct' || typeof value.attachProgressionDocs !== 'boolean'))
        || (value.usePatches !== undefined && (mode !== 'direct' || typeof value.usePatches !== 'boolean'))) {
        throw new ChatStateError('Invalid manual Tracker mode, instruction or lookback.', 'INVALID_AGENT_OPTIONS', 400);
    }
    if (mode === 'library-player' || mode === 'library-party') {
        if (instruction || typeof value.libraryId !== 'string' || !value.libraryId.trim() || value.libraryId.length > 2048
            || ![value.expectedGlobalRevision, value.expectedTrackerRevision].every(revision => Number.isSafeInteger(revision) && revision >= 0)) {
            throw new ChatStateError('An inspected library identity and revision are required.', 'INVALID_AGENT_OPTIONS', 400);
        }
        return { mode, instruction, lookback, systemPromptMode, libraryId: value.libraryId,
            expectedGlobalRevision: value.expectedGlobalRevision, expectedTrackerRevision: value.expectedTrackerRevision };
    }
    if (value.libraryId !== undefined || value.expectedGlobalRevision !== undefined || value.expectedTrackerRevision !== undefined) throw new ChatStateError('Library fields require the library Player Card action.', 'INVALID_AGENT_OPTIONS', 400);
    return { mode, instruction, lookback, systemPromptMode,
        ...(value.attachProgressionDocs ? { attachProgressionDocs: true } : {}),
        ...(value.usePatches ? { usePatches: true } : {}) };
}

/** Compile UI intent from committed database rows; no browser transcript or prompt snapshot is accepted. */
export function composeManualTrackerPlan(database, chatId, options) {
    let recruit;
    if (options.mode === 'library-player' || options.mode === 'library-party') {
        const row = database.prepare("SELECT revision,payload FROM multihog_components WHERE scope_type='global' AND scope_id='current' AND component_name='global-config'").get();
        if (Number(row?.revision || 0) !== options.expectedGlobalRevision) throw new ChatStateError('The inspected library changed.', 'REVISION_CONFLICT', 409);
        const record = JSON.parse(row?.payload || '{}').npcLibrary?.find(record => record.id === options.libraryId);
        if (!record) throw new ChatStateError('The inspected library record no longer exists.', 'NPC_LIBRARY_NOT_FOUND', 404);
        const tracker = database.prepare("SELECT revision,payload FROM multihog_components WHERE scope_type='campaign' AND scope_id=? AND component_name='tracker'").get(chatId);
        if (Number(tracker?.revision || 0) !== options.expectedTrackerRevision) throw new ChatStateError('The tracker changed.', 'REVISION_CONFLICT', 409);
        if (options.mode === 'library-party') {
            recruit = { name: record.name, outline: record.content };
        } else {
            const card = JSON.parse(tracker?.payload || '{}').playerCharacter;
            if (card?.name !== record.name || card?.bio !== record.content) {
                throw new ChatStateError('The installed Player Card changed before Tracker could start.', 'REVISION_CONFLICT', 409);
            }
            options = { mode: 'direct', instruction: buildApplyLibraryCardAsPcPrompt(record), lookback: options.lookback, systemPromptMode: options.systemPromptMode };
        }
    }
    const settings = {};
    for (const row of database.prepare(`SELECT payload FROM multihog_components
        WHERE (scope_type = 'global' AND scope_id = 'current' AND component_name = 'global-config')
        OR (scope_type = 'campaign' AND scope_id = ? AND component_name IN ('campaign-config','tracker','scheduler'))
        ORDER BY CASE WHEN scope_type = 'global' THEN 0 ELSE 1 END`).all(chatId)) {
        Object.assign(settings, JSON.parse(row.payload));
    }
    hydrateRuntimeView(settings);
    const customCreation = options.mode === 'character-setup' && settings.customCreationEnabled === true;
    const modules = customCreation ? '' : buildModulesInstructionText(settings);
    const direct = options.mode === 'direct' || options.mode === 'character-setup';
    let system = direct
        ? buildDirectPromptSystemPrompt(settings, modules, options.systemPromptMode)
        : String(settings.systemPromptTemplate)
            .replace('{{modulesText}}', modules);
    if (customCreation) {
        applyChatSetup(settings, settings.setup);
        const blocks = buildOnboardingActiveBlocks(settings);
        const prompts = settings.stockPrompts || DEFAULT_STOCK_PROMPTS;
        const customModules = [];
        const instructions = blocks.map(tag => {
            const field = settings.customFields?.find(item => item.enabled && item.tag?.toUpperCase() === tag);
            const key = tag === 'TIME' ? resolveTimePromptKey(settings) : tag.toLowerCase();
            const body = field ? [field.prompt, field.template].filter(Boolean).join('\n') : prompts[key] ?? DEFAULT_STOCK_PROMPTS[key];
            const line = `[${tag}] ${body || ''}`;
            if (field || body !== DEFAULT_STOCK_PROMPTS[key]) customModules.push(line);
            return line;
        });
        system = expandCreationTemplate(settings.creationSystemPrompt ?? CREATION_DEFAULTS.creationSystemPrompt,
            { customModules: customModules.join('\n\n'), modules: instructions.join('\n\n'), blocks: blocks.join(', ') });
    }
    if (options.mode === 'direct') {
        system += '\n\n' + [
            'When creating a player character with numeric levels through Direct Prompt, put a progression line immediately below its HP header in [CHARACTER], formatted as `Level: X | XP: current/next`.',
            'Use the 5e cumulative XP table below for any missing values. Use the starting level’s XP as the default current total and the following level’s XP as the default threshold. At level 20, use the level 20 value as the threshold.',
            'For example, a new level 5 character with no XP values specified starts at `Level: 5 | XP: 6,500/14,000`.',
            'Preserve any level, XP total, or threshold explicitly supplied by the user. For other Direct Prompt edits, add or revise the progression line in [CHARACTER] only when the user explicitly requests it.',
            formatXpTablePromptBlock(),
        ].join('\n');
    }
    if (!customCreation && settings.npcRelationshipBars && getRelationshipUpdateMode(settings) === RELATIONSHIP_UPDATE_MODES.STATE_TRACKER) {
        system += '\n\n' + buildStateTrackerRelationshipCommandInstruction(getNpcRelationshipMax(settings),
            options.mode === 'audit', settings.npcRelationshipStateTrackerPrompt);
    }
    const memoText = String(settings.currentMemo || '');
    const patchInstruction = options.mode === 'direct' && options.usePatches && !isCombatMemoActive(memoText)
        ? buildTrackerPatchInstruction(settings.modules || {}) : '';
    const statDiffCollision = Boolean(patchInstruction)
        && hasTrackerPatchCollision(memoText, settings.customFields);
    const statDiffEnabled = Boolean(patchInstruction) && !statDiffCollision;
    if (statDiffEnabled) system += '\n\n' + patchInstruction;
    if (options.mode === 'audit') system = system
        .replace(/Only output sections that actually changed/gi, 'Perform a full audit of the narrative history and output the COMPLETE state for all enabled modules')
        .replace(/Omit unchanged sections entirely/gi, 'Do NOT omit any section; output a complete, verified state memo');
    if (!customCreation && settings.useDdMmYyFormat) system = system
        .replace(/\[Day\s+X,\s+HH:MM\]/g, '[DD MMM YYYY, HH:MM]')
        .replace(/Day\s+3,\s+14:00/g, '03 Jan 2026, 14:00')
        .replace(/Day\s+1,\s+11:52/g, '01 Jan 2026, 11:52')
        .replace(/Day\s+([12346])\b/g, (_, day) => `${String(day).padStart(2, '0')} Jan 2026`)
        .replace(/Day\s+[NX]|DD\/MM\/YYYY/gi, 'DD MMM YYYY');
    if (!customCreation && settings.useDdMmYyFormat) system = normalizeCalendarDates(system);
    const all = database.prepare('SELECT message_id, payload_json FROM chat_messages WHERE chat_id = ? ORDER BY ordinal')
        .all(chatId).map(row => ({ ...JSON.parse(row.payload_json), message_id: row.message_id }));
    let selected = all;
    if (options.mode !== 'audit') {
        if (direct || options.lookback !== null || settings.lookbackSinceLastUser === false) {
            const count = options.lookback ?? (direct ? settings.directPromptContext : settings.lookbackMessages) ?? 2;
            selected = count > 0 ? all.slice(-count) : [];
        } else {
            let start = all.length - 1;
            while (start > 0 && !all[start].is_user) start--;
            selected = all.slice(start === 0 && !all[0]?.is_user ? Math.max(0, all.length - 2) : Math.max(0, start));
        }
    }
    const lines = selected.map(message => {
        const raw = cleanToolCallMessage(message.mes || message.content || '');
        const body = settings.useDdMmYyFormat ? normalizeCalendarDates(raw) : raw;
        return body === null ? null : `${message.is_user ? 'Player' : message.name || 'Narrator'}: ${body}`;
    }).filter(line => line !== null);
    const scopeId = String(settings.lorebookScopeId || chatId);
    const scope = JSON.parse(database.prepare('SELECT state_json FROM scope_state WHERE scope_id = ?').get(scopeId)?.state_json || '{}');
    const activeIds = [...new Set(['activeRouterKeys', 'activeWorldKeys', 'keywordActivatedKeys', 'pinnedRouterKeys']
        .flatMap(key => scope[key] || []))];
    const active = settings.ctxWorldInfo && activeIds.length ? database.prepare(`SELECT e.public_id, e.label, e.content
        FROM entries e JOIN scope_books s ON s.lorebook_id = e.lorebook_id WHERE s.scope_id = ?
        AND e.public_id IN (${activeIds.map(() => '?').join(',')}) ORDER BY e.id`).all(scopeId, ...activeIds) : [];
    const rawLore = active.map(row => `### ${row.public_id} | ${row.label}\n${row.content}`).join('\n\n');
    const lore = settings.useDdMmYyFormat ? normalizeCalendarDates(rawLore) : rawLore;
    const chunks = [];
    const contextTokens = Math.max(4000, Math.min(1_000_000, Number(settings.fullAuditMaxTokens) || 32000));
    const economyAnchor = String(settings.economyAnchor || '').trim();
    const budget = Math.max(1000, contextTokens - measurePromptText(system + lore + economyAnchor + String(settings.currentMemo || '')).textTokens - 3000);
    if (options.mode === 'audit') {
        let chunk = [];
        let used = 0;
        for (const line of lines) {
            const tokens = measurePromptText(line).textTokens;
            if (tokens > budget) throw new ChatStateError('One message exceeds the configured full-audit context budget. Increase that budget before retrying.',
                'TRACKER_CONTEXT_TOO_LARGE', 413);
            if (used + tokens > budget && chunk.length) { chunks.push(chunk.join('\n\n')); chunk = []; used = 0; }
            chunk.push(line); used += tokens;
        }
        if (chunk.length) chunks.push(chunk.join('\n\n'));
    } else chunks.push(lines.join('\n\n'));
    if (!chunks.length) chunks.push('(no committed narrative)');
    if (chunks.length > 256) throw new ChatStateError('The full audit exceeds the 256-chunk safety limit.', 'TRACKER_CONTEXT_TOO_LARGE', 413);
    const historyCount = Math.max(0, Math.min(10, Math.floor(Number(settings.trackerHistoryCount) || 1) - 1));
    const priorMemos = options.mode === 'update' && historyCount ? database.prepare(`SELECT b.compressed_payload,
        b.raw_bytes, h.memo_checksum FROM campaign_history h LEFT JOIN history_blobs b ON b.checksum = h.memo_checksum
        WHERE h.campaign_key = ? ORDER BY h.position LIMIT ?`).all(chatId, historyCount)
        .map(row => memoHistoryText(readHistoryBlob(row.compressed_payload, row.raw_bytes, row.memo_checksum))).reverse() : [];
    const progressionGuidance = options.mode === 'direct' && options.attachProgressionDocs
        ? guidanceText(enabledProgressionGuidance(settings.progressionLibrary, settings.progressionSettings)) : '';
    const plan = { ...(recruit ? { recruit } : {}), system, lore, economyAnchor, chunks, options, contextTokens, priorMemos, progressionGuidance,
        ...(options.usePatches ? { statDiffEnabled, statDiffCollision,
            statDiffModules: settings.modules || {}, statDiffCustomFields: settings.customFields } : {}),
        memoPolicy: { modules: { party: settings.modules?.party !== false, 'benched party': settings.modules?.['benched party'] !== false },
            questsFrustration: !!settings.syspromptModules?.questsFrustration },
        relationshipMax: getNpcRelationshipMax(settings), scopeId,
        ...(customCreation ? { customCreation: true, includeCreationDocuments: settings.creationIncludeDocuments === true } : {}),
        suffix: settings.userPromptSuffix,
        relationshipCommands: Boolean(settings.npcRelationshipBars)
            && getRelationshipUpdateMode(settings) === RELATIONSHIP_UPDATE_MODES.STATE_TRACKER };
    if (Buffer.byteLength(JSON.stringify(plan)) > MAX_PLAN_BYTES) {
        throw new ChatStateError('The manual Tracker input exceeds its 16 MB safety limit.', 'TRACKER_CONTEXT_TOO_LARGE', 413);
    }
    return plan;
}
