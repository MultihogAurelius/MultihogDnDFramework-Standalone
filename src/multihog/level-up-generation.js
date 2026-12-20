import { currentSuggestion } from './progression.js';
import { jsonSyntaxHint } from '../../public/scripts/extensions/multihog/model-json-error.js';
import crypto from 'node:crypto';
import { MultihogStateError } from './errors.js';
import { cleanToolCallMessage } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { LEVEL_UP_CHOICE_STEPS, LEVEL_UP_SECTION_TAGS, formatXpBlockLine } from '../../public/scripts/multihog/level-up-contract.js';
import { foldLegacyPlayerXp } from '../../public/scripts/multihog/player-xp.js';
import { guidance, guidanceText } from '../../public/scripts/multihog/progression-guidance.js';
import { formatXpTablePromptBlock, getNextLevelXp } from '../../public/scripts/multihog/xp-progression.js';

const checksum = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (message, code = 'INVALID_LEVEL_UP_INTENT', status = 400) => {
    throw new MultihogStateError(message, code, status);
};

const LEVEL_UP_MEMO_SECTIONS_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: [...LEVEL_UP_SECTION_TAGS],
    properties: Object.fromEntries(LEVEL_UP_SECTION_TAGS.map(tag => [tag, { type: 'string' }])),
};

const LEVEL_UP_PHASE1_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['requiresChoice', 'requiresChoiceReason', 'precomputedGains', 'choiceSteps', 'choicePrompt', 'summaryMarkdown', 'updatedMemoSections'],
    properties: {
        requiresChoice: { type: 'boolean' },
        requiresChoiceReason: { type: 'string' },
        precomputedGains: {
            type: 'object',
            additionalProperties: false,
            required: ['hpGainSummary', 'newFeatures', 'babAndAprSummary', 'skillPointsSummary', 'partySyncDeltas'],
            properties: {
                hpGainSummary: { type: 'string' },
                newFeatures: { type: 'array', items: { type: 'string' } },
                babAndAprSummary: { type: 'string' },
                skillPointsSummary: { type: 'string' },
                partySyncDeltas: { type: 'array', items: { type: 'string' } },
            },
        },
        choicePrompt: { type: 'string' },
        choiceSteps: { type: 'array', items: { type: 'string', enum: LEVEL_UP_CHOICE_STEPS } },
        summaryMarkdown: { type: 'string' },
        updatedMemoSections: LEVEL_UP_MEMO_SECTIONS_SCHEMA,
    },
};

const LEVEL_UP_PHASE2_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['resolved', 'choiceAccepted', 'appliedChoiceSummary', 'replyMarkdown', 'updatedMemoSections'],
    properties: {
        resolved: { type: 'boolean' },
        choiceAccepted: { type: 'boolean' },
        appliedChoiceSummary: { type: 'string' },
        replyMarkdown: { type: 'string' },
        updatedMemoSections: LEVEL_UP_MEMO_SECTIONS_SCHEMA,
    },
};

export function validateLevelUpIntent(intent, scope = 'campaign') {
    if (scope !== 'campaign') fail('Level-Up Agent requires campaign scope.');
    if (!intent || typeof intent !== 'object' || Array.isArray(intent)) fail('A Level-Up intent object is required.');
    if (intent.kind === 'level-up') {
        const allowed = ['kind', 'previousLevel', 'newLevel', 'currentXp', 'xpThreshold', 'rolledXp', 'nextThreshold', 'regenerate', 'actorId'];
        if (Object.keys(intent).some(key => !allowed.includes(key))) fail('Unexpected fields in level-up intent.');
        if (intent.actorId !== undefined && (typeof intent.actorId !== 'string' || !intent.actorId || intent.actorId.length > 128)) fail('Invalid level-up actor ID.');
        if (intent.regenerate !== undefined && intent.regenerate !== true) fail('regenerate must be true when supplied.');
        if (!Number.isSafeInteger(intent.previousLevel) || intent.previousLevel < 1 || intent.previousLevel > 19) {
            fail('previousLevel must be an integer between 1 and 19.');
        }
        if (!Number.isSafeInteger(intent.newLevel) || intent.newLevel <= intent.previousLevel || intent.newLevel > 20) {
            fail('newLevel must be an integer greater than previousLevel up to 20.');
        }
        for (const key of ['currentXp', 'rolledXp']) {
            if (!Number.isSafeInteger(intent[key]) || intent[key] < 0) fail(`${key} must be a non-negative integer.`);
        }
        for (const key of ['xpThreshold', 'nextThreshold']) {
            if (!Number.isSafeInteger(intent[key]) || intent[key] <= 0) fail(`${key} must be a positive integer.`);
        }
        return;
    }
    if (intent.kind === 'level-up-resolve') {
        const allowed = ['kind', 'playerMessage'];
        if (Object.keys(intent).some(key => !allowed.includes(key))) fail('Unexpected fields in level-up-resolve intent.');
        if (typeof intent.playerMessage !== 'string' || !intent.playerMessage.trim()
            || Buffer.byteLength(intent.playerMessage) > 8 * 1024
            || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(intent.playerMessage)) {
            fail('Level-Up choice resolution requires a bounded player message.');
        }
        return;
    }
    fail('Unsupported Level-Up intent kind.');
}

function buildCompactPlaystyleSummary(database, chatId) {
    const rows = database.prepare(`
        SELECT payload_json FROM chat_messages
        WHERE chat_id = ?
        ORDER BY ordinal DESC
        LIMIT 20
    `).all(chatId).reverse();
    const lines = [];
    let totalChars = 0;
    const recent = [];
    for (const row of rows) {
        let payload;
        try { payload = JSON.parse(row.payload_json); } catch { continue; }
        if (!payload || payload.is_system || payload.extra?.multihogLevelUp) continue;
        const text = cleanToolCallMessage(String(payload.mes || payload.content || '')).trim();
        if (!text) continue;
        recent.push({ role: payload.is_user ? 'Player' : (payload.name || 'Narrator'), text });
    }
    for (const item of recent.slice(-5)) {
        const snippet = item.text.length > 320 ? `${item.text.slice(0, 317)}...` : item.text;
        const line = `${item.role}: ${snippet}`;
        if (totalChars + line.length > 1_600) break;
        lines.push(line);
        totalChars += line.length;
    }
    return lines.join('\n\n') || '(No recent narrative activity recorded yet.)';
}

function advancementMessages({ actor, memo, playstyle, docs, mode, pending, intent }) {
    const allocation = {
        automatic: 'Allocate rewards now. Set requiresChoice false.',
        manual: 'Ask the player to allocate the rewards directly. Set requiresChoice true.',
        assisted: 'Give editable options and ask the player to choose or customize. Set requiresChoice true.',
    };
    const activeStep = pending?.remainingSteps?.[0];
    const nextStep = pending?.remainingSteps?.[1];
    let task = allocation[mode];
    if (intent.regenerate) {
        task = 'Regenerate the pending question. Set requiresChoice true. Keep all previously accepted choices.';
    } else if (pending) {
        task = 'Resolve the player reply against the pending proposal. If unclear set resolved false and ask for clarification. Provide replyMarkdown and appliedChoiceSummary.';
    }
    const sequence = activeStep
        ? [
            `The only active decision is "${activeStep}". Previously accepted choices are in pending.acceptedChoices.`,
            intent.regenerate
                ? 'Ask only about the active decision. Offer a fresh set of options in choicePrompt.'
                : [
                    'Evaluate only the active decision. Set choiceAccepted true only when the player has supplied a complete, unambiguous allocation for it. In appliedChoiceSummary record the exact accepted allocation, including custom wording and numeric values.',
                    nextStep
                        ? `Set resolved false and leave the memo sections empty. If accepted, briefly acknowledge the choice and use replyMarkdown to ask only about "${nextStep}", with <choices><button> options. Otherwise answer or clarify only "${activeStep}".`
                        : 'If accepted, set resolved true and apply all previously accepted choices plus this choice together. Otherwise set resolved false and clarify only this decision.',
                ].join(' '),
        ].join(' ')
        : intent.kind === 'level-up' && [
            `For a choice, list each applicable decision in choiceSteps in this order: ${LEVEL_UP_CHOICE_STEPS.join(', ')}. Include every decision that needs user input. Skip categories that can be applied automatically or do not apply. Use "other" only for choices outside the named categories.`,
            'Ask only about the first listed decision. The summaryMarkdown may mention the actor, level, XP and fixed gains, but every question and every button must address only that first decision. Leave later decisions for separate messages after the player replies.',
        ].join(' ');
    return [{ role: 'system', content: [
        'You are the Multihog Level-Up Agent. Advance ONLY the named actor, one level. The complete editable memo is canon. Keep explicit exceptions, invented abilities, arbitrary fields, all other actors and unrelated wording intact. Never infer a missing track or force a BAB update. Suggestions are advisory. INT changes affect future budgets only. Apply permanent CON changes once to available original pre-CON HP contributions, minimum 1 per level including the new level with final CON. Preserve damage and use recorded rolls. Do not change earned XP.',
        actor.reverse ? 'Return to previousLevel. Undo only benefits from newLevel using the recorded gains. Keep later unrelated edits. Set requiresChoice false.' : task,
        sequence,
        'Apply only this level’s changes. Reuse confirmed gains and accepted choices. For attacks, saves and skills, add established progression and modifier differences once to recorded totals. Preserve unexplained offsets and listed modifiers. If a track is unclear, leave its contribution unchanged. Do not reconstruct earlier levels, reconcile unrelated discrepancies or reconsider settled choices.',
        'The spell list shows usable spells. Learning or preparation rules determine which names appear. Never track a known or prepared count. Write Cantrips: Spell A, Spell B first if present, then one row per tier in ascending order: Level N (available/max): Spell A, Spell B. Only slot numbers and the slash go inside the counter. Preserve spent slots. Adding a name alone never changes slots. Example with four spells: Level 1 (3/3): Hunter’s Mark, Longstrider, Animal Friendship, Pass without Trace.',
        actor.player ? 'In [SPELLS] use bare rows without bullets or prefixes.' : 'Prefix each companion spell row with "Spells: ".',
        !actor.reverse && [
            'Each button sends one immediate reply. When asking for skill ranks or skill points, offer a few distinct named bundles in <choices>. Each button must spend the entire available skill budget within all caps. Use a short emoji, name and exact increments, e.g. for three ranks "🔍 Investigator — Investigation +2, Insight +1". Combine ranks in the same skill into one increment. Omit totals and explanations from buttons. Never offer individual +1 buttons to combine, duplicate a split in a different order, or ask for multiple clicks. Accept a legal custom split typed in chat.',
            'You are responsible for designing level-up features and upgrades. Respect explicit progression rules and supplied options. When the scenario or character is actually D&D, draw from D&D features appropriate to the edition, class and level. Shared stats alone do not establish D&D. For other settings create balanced custom features tailored to the character, recent play and new level. If unsure or no list is provided, improvise a fitting option set.',
            'Whenever asking for a feature choice, immediately offer several distinct named features as selectable <choices><button> options with concrete effects, numbers, uses and limits as applicable. Never substitute a menu or require the player to design the feature. If asked to show available features, present the options and keep the decision open. A selection by name is sufficient to accept the offered mechanics. Preserve them in appliedChoiceSummary.',
        ].join(' '),
        'Return JSON matching the schema. For updatedMemoSections return changed section bodies without wrappers and empty strings for unchanged sections. Update level and threshold in place on the selected character or companion sheet.',
        !actor.player && `For this companion return only their complete updated sheet in "${actor.benched ? 'BENCHED PARTY' : 'PARTY'}". Preserve their heading and use this exact progression line: ${formatXpBlockLine({
            level: actor.reverse ? actor.previousLevel : actor.newLevel, currentXp: actor.currentXp, xpThreshold: actor.nextThreshold,
        })}.`,
        intent.kind === 'level-up' && 'Include a concise summaryMarkdown and precomputedGains. When requiresChoice is true, keep sections empty and supply choicePrompt with <choices><button> and an emoji for each editable option.',
        'When adding a feat to a conventional sheet use Feats: Feat_Name (Effect). NEVER mix feats into `Traits:` or `Gear:`. Respect existing custom syntax.',
        formatXpTablePromptBlock(),
        actor.player && `Use this exact progression line below the player’s HP header in [CHARACTER]: ${formatXpBlockLine({
            level: actor.reverse ? actor.previousLevel : actor.newLevel, currentXp: actor.currentXp,
            xpThreshold: getNextLevelXp(actor.reverse ? actor.previousLevel : actor.newLevel),
        })}.`,
        guidanceText(docs),
    ].filter(Boolean).join('\n\n') }, { role: 'user', content: [
        'Actor and suggested changes: ' + JSON.stringify(actor),
        'Current memo\n' + memo, 'Recent play\n' + playstyle,
        pending && 'Pending proposal ' + JSON.stringify(pending),
        intent.playerMessage,
    ].filter(Boolean).join('\n\n') }];
}

export function buildLevelUpPayload(intent, _values, _main, { database, scope = 'campaign', chatId, components, inputRevisions }) {
    validateLevelUpIntent(intent, scope);
    const trackerValue = components.tracker?.value || {};
    const config = components['campaign-config']?.value?.progressionSettings || {};
    const pending = trackerValue.pendingLevelUp;
    const queue = trackerValue.progressionQueue || [];
    const actorId = intent.actorId ?? pending?.actor?.actorId;
    const queued = actorId ? queue.find(item => item.actorId === actorId) : queue[0];
    if (actorId && (!queued || queued.newLevel !== (intent.newLevel ?? pending?.targetLevel)
        || ((intent.regenerate || intent.kind === 'level-up-resolve') && pending?.actor?.actorId !== actorId))) {
        fail('The selected level changed.', 'REVISION_CONFLICT', 409);
    }
    const actor = currentSuggestion(trackerValue, queued || { player: true, newLevel: intent.newLevel ?? trackerValue.pendingLevelUp?.targetLevel,
        currentXp: intent.currentXp ?? trackerValue.pendingLevelUp?.currentXp });
    const key = actor.player ? 'player' : actor.actorId;
    const defaultMode = actor.player && config.defaultScope !== 'all' ? 'assisted' : (config.defaultMode || 'automatic');
    const mode = config.actors?.[key]?.mode || defaultMode;
    const docs = guidance(components['global-config']?.value?.progressionLibrary, config, key);
    if ((intent.regenerate || intent.kind === 'level-up-resolve') && (!pending || typeof pending !== 'object'
        || (intent.regenerate && pending.targetLevel !== intent.newLevel))) {
        fail('No matching pending level-up exists for this campaign.', 'PENDING_LEVEL_UP_REQUIRED', 409);
    }
    const messages = advancementMessages({ actor: { ...actor, label: trackerValue.memoActorBindings?.[key]?.label || actor.label },
        memo: foldLegacyPlayerXp(trackerValue.currentMemo), playstyle: buildCompactPlaystyleSummary(database, chatId), docs, mode,
        pending: (intent.regenerate || intent.kind === 'level-up-resolve') && pending, intent });
    inputRevisions.tracker = components.tracker?.revision ?? 0;
    inputRevisions.levelUpDocs = checksum(docs.map(doc => ({ id: doc.id, scope: doc.scope, title: doc.title, updatedAt: doc.updatedAt })));

    if (intent.kind === 'level-up') {
        return {
            messages,
            tools: [],
            policy: {
                macroExpansion: 'literal',
                outputCleanup: 'none',
                providerStreaming: true,
                structuredOutput: 'prefer',
                schemaName: 'multihog_level_up',
                strictSchema: true,
                resultContract: 'level-up-v1',
                targetLevel: intent.newLevel,
                previousLevel: intent.previousLevel,
                rolledXp: actor.currentXp,
                nextThreshold: actor.nextThreshold ?? getNextLevelXp(actor.reverse ? actor.previousLevel : actor.newLevel),
                automaticCompanion: !actor.player && mode === 'automatic' && !intent.regenerate,
                remainingSteps: intent.regenerate ? pending.remainingSteps : undefined,
                jsonSchema: LEVEL_UP_PHASE1_SCHEMA,
            },
        };
    }

    return {
        messages,
        tools: [],
        policy: {
            macroExpansion: 'literal',
            outputCleanup: 'none',
            providerStreaming: true,
            structuredOutput: 'prefer',
            schemaName: 'multihog_level_up_resolve',
            strictSchema: true,
            resultContract: 'level-up-resolve-v1',
            targetLevel: Number(pending.targetLevel),
            previousLevel: Number(pending.previousLevel),
            rolledXp: actor.currentXp,
            nextThreshold: actor.nextThreshold ?? getNextLevelXp(actor.reverse ? actor.previousLevel : actor.newLevel),
            remainingSteps: pending.remainingSteps,
            jsonSchema: LEVEL_UP_PHASE2_SCHEMA,
        },
    };
}

function parseJsonObject(raw, code) {
    const text = String(raw || '').trim();
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new MultihogStateError('Return a complete JSON object enclosed in braces, using the fields in the Level-Up prompt.', code, 422);
    let parsed;
    try { parsed = JSON.parse(match[0]); } catch (error) {
        throw new MultihogStateError(`Level-Up Agent output: ${jsonSyntaxHint(error)}`, code, 422);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new MultihogStateError('Level-Up Agent output must be a JSON object.', code, 422);
    }
    return parsed;
}

function normalizeMemoSections(rawSections, code) {
    const source = rawSections && typeof rawSections === 'object' && !Array.isArray(rawSections) ? rawSections : {};
    const out = {};
    for (const tag of LEVEL_UP_SECTION_TAGS) {
        const val = source[tag];
        if (val !== undefined && typeof val !== 'string') {
            throw new MultihogStateError(`Level-Up Agent section ${tag} must be a string.`, code, 422);
        }
        out[tag] = typeof val === 'string' ? val.trim() : '';
    }
    return out;
}

function normalizeStringArray(value) {
    return Array.isArray(value) ? value.map(item => String(item || '').trim()).filter(Boolean) : [];
}

/** Validate and normalize Phase 1 Level-Up output. */
export function parseLevelUpOutput(content, policy = {}) {
    const code = 'INVALID_LEVEL_UP_OUTPUT';
    if (typeof content !== 'string' || !content.trim() || content.length > 100_000) {
        throw new MultihogStateError('Return a nonempty Level-Up JSON object of at most 100,000 characters.', code, 422);
    }
    const parsed = parseJsonObject(content, code);
    if (typeof parsed.requiresChoice !== 'boolean') {
        throw new MultihogStateError('Level-Up Agent output requires a boolean requiresChoice flag.', code, 422);
    }
    if (policy.automaticCompanion && parsed.requiresChoice) {
        fail('Allocate the companion’s advancement automatically.', code, 422);
    }
    const summaryMarkdown = String(parsed.summaryMarkdown || '').trim();
    if (!summaryMarkdown) {
        throw new MultihogStateError('Level-Up Agent output requires summaryMarkdown.', code, 422);
    }
    const updatedMemoSections = normalizeMemoSections(parsed.updatedMemoSections, code);
    const choicePrompt = String(parsed.choicePrompt || '').trim();
    const choiceSteps = policy.remainingSteps?.length ? policy.remainingSteps
        : LEVEL_UP_CHOICE_STEPS.filter(step => Array.isArray(parsed.choiceSteps) && parsed.choiceSteps.includes(step));
    if (parsed.requiresChoice && (!choiceSteps.length || !choicePrompt || Object.values(updatedMemoSections).some(Boolean))) {
        fail('Return an ordered plan and a prompt for the first level-up decision before applying any changes.', code, 422);
    }
    if (!parsed.requiresChoice && !Object.values(updatedMemoSections).some(Boolean)) {
        throw new MultihogStateError('Non-choice level-up must return a changed memo section.', code, 422);
    }
    const gains = parsed.precomputedGains && typeof parsed.precomputedGains === 'object' ? parsed.precomputedGains : {};
    return {
        targetLevel: Number(policy.targetLevel || 0) || null,
        requiresChoice: parsed.requiresChoice,
        requiresChoiceReason: String(parsed.requiresChoiceReason || '').trim(),
        precomputedGains: {
            hpGainSummary: String(gains.hpGainSummary || '').trim(),
            newFeatures: normalizeStringArray(gains.newFeatures),
            babAndAprSummary: String(gains.babAndAprSummary || '').trim(),
            skillPointsSummary: String(gains.skillPointsSummary || '').trim(),
            partySyncDeltas: normalizeStringArray(gains.partySyncDeltas),
        },
        choicePrompt,
        choiceSteps,
        summaryMarkdown,
        updatedMemoSections,
    };
}

/** Validate and normalize Phase 2 Level-Up choice resolution output. */
export function parseLevelUpResolveOutput(content, policy = {}) {
    const code = 'INVALID_LEVEL_UP_OUTPUT';
    if (typeof content !== 'string' || !content.trim() || content.length > 100_000) {
        throw new MultihogStateError('Return a nonempty Level-Up JSON object of at most 100,000 characters.', code, 422);
    }
    const parsed = parseJsonObject(content, code);
    if (typeof parsed.resolved !== 'boolean') {
        throw new MultihogStateError('Level-Up resolution output requires a boolean resolved flag.', code, 422);
    }
    const replyMarkdown = String(parsed.replyMarkdown || '').trim();
    if (!replyMarkdown) {
        throw new MultihogStateError('Level-Up resolution output requires replyMarkdown.', code, 422);
    }
    const updatedMemoSections = normalizeMemoSections(parsed.updatedMemoSections, code);
    const choiceAccepted = parsed.choiceAccepted === true;
    const appliedChoiceSummary = String(parsed.appliedChoiceSummary || '').trim();
    if (policy.remainingSteps?.length && (typeof parsed.choiceAccepted !== 'boolean'
        || (choiceAccepted && !appliedChoiceSummary)
        || (!parsed.resolved && Object.values(updatedMemoSections).some(Boolean))
        || parsed.resolved !== (choiceAccepted && policy.remainingSteps.length === 1))) {
        fail('Resolve only the current level-up decision and apply changes after the final choice.', code, 422);
    }
    if (parsed.resolved && !Object.values(updatedMemoSections).some(Boolean)) {
        throw new MultihogStateError('Resolved level-up must return a changed memo section.', code, 422);
    }
    return {
        targetLevel: Number(policy.targetLevel || 0) || null,
        resolved: parsed.resolved,
        choiceAccepted,
        appliedChoiceSummary,
        replyMarkdown,
        updatedMemoSections,
    };
}
