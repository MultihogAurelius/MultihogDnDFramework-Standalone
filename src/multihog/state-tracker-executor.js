import { preserveTrackedXp } from './progression.js';
import { guidance, guidanceText } from '../../public/scripts/multihog/progression-guidance.js';
import { extractMemoSection, foldLegacyPlayerXp, isProgressionOnly, parseXpBlock, parseXpProgression, writeCharacterProgression } from '../../public/scripts/multihog/player-xp.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { modelCorrection } from './model-correction.js';
import { normalizeCalendarDates } from '../../public/scripts/multihog/calendar-date.js';
import { generationSettings, liveTrackerPauseState } from './generation-settings.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { getJobGenerationRun } from './derived-rebuild.js';
import { hydrateRuntimeView } from '../../public/scripts/extensions/multihog/src/state/state-hydration.js';
import { applyChatSetup } from '../../public/scripts/extensions/multihog/src/state/chat-setup.js';
import { extractStateTrackerRelationshipCommands } from '../../public/scripts/extensions/multihog/src/state/relationship-commands.js';
import {
    buildModulesInstructionText,
    mergeTrackerMemo,
    memoForTrackerContext,
    reconcileTrackerMemo,
    computeDelta,
    extractBenchCommands,
} from '../../public/scripts/extensions/multihog/memo-processor.js';
import { MultihogStateError } from './errors.js';
import { redactSecrets, resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { appendRecruit, recruitmentMessages, recruitmentProblem, recruitValidationOptions } from './party-recruitment.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { measurePromptText } from './prompt-accounting.js';
import { buildTrackerPatchInstruction, buildTrackerXpInstruction } from '../../public/scripts/multihog/module-prompt.js';
import { restContinuation } from '../../public/scripts/multihog/spell-preparation.js';
import { ROUND_STATUS_EXPIRATION_RULE } from '../../public/scripts/multihog/tracker-status-prompts.js';
import {
    extractTrackerPatches, hasTrackerPatchCollision, mergeTrackerPatchResponse, omitTrackerSections, trackerPatchNotice, trackerRestChanged,
} from './tracker-stat-diff.js';
import {
    STATUS_DURATION_RULE,
    compareClockTimes,
    extractFooterClockTime,
    extractMemoClockTime,
    parseStrictClockTime,
    formatExpiringBlock,
    isStatusDurationTurnEligible,
    planStatusDurations,
    reconcileStatusDurations,
    scanMemoStatuses,
} from './tracker-status-duration.js';
import { buildRelationshipEffects } from './relationship-effects.js';
import { getNpcRelationshipMax } from '../../public/scripts/extensions/multihog/src/state/relationship-math.js';
import { buildStateTrackerRelationshipCommandInstruction, getRelationshipUpdateMode, RELATIONSHIP_UPDATE_MODES }
    from '../../public/scripts/extensions/multihog/src/state/relationship-prompts.js';

export const STATE_TRACKER_JOB_KIND = 'state-tracker';
export const STATE_TRACKER_LEASE_MS = 3 * 60 * 1000;

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
    return String(value || '').trim();
}

function trackerSettings(repository, run) {
    const settings = hydrateRuntimeView(generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
        MULTIHOG_COMPONENTS.SCHEDULER,
    ]));
    applyChatSetup(settings, settings.setup);
    return settings;
}

function trackerCadenceDue(repository, run, settings) {
    const runEvery = Math.max(1, Math.floor(Number(settings.stateTrackerRunEvery) || 1));
    if (runEvery <= 1) return true;
    const rows = repository.database.prepare(`SELECT r.id, j.status, j.output_json
        FROM multihog_generation_runs r
        JOIN multihog_generation_jobs j ON j.run_id = r.id AND j.kind = 'state-tracker'
        WHERE r.chat_id = ? AND json_extract(r.prompt_snapshot_json, '$.mode') IN ('append', 'reply', 'continue', 'swipe')
        ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`).all(run.chatId, runEvery + 5);
    let turnsSince = 0;
    for (const row of rows) {
        if (row.id === run.id) continue;
        turnsSince++;
        let output = {};
        try { output = JSON.parse(row.output_json || '{}') || {}; } catch { output = {}; }
        const skipped = output.skipped;
        if (row.status === 'succeeded' && skipped !== 'cadence' && skipped !== 'disabled' && skipped !== 'paused') {
            return turnsSince >= runEvery;
        }
    }
    return true;
}

// A queued turn retains its prompt policy, while a live pause also fences work
// that was already queued or is still awaiting the provider.
function trackerSkipReason(repository, run, settings) {
    if (run.mode === 'manual') return null;
    const live = liveTrackerPauseState(repository);
    if (settings.enabled === false || live.enabled === false) return 'disabled';
    if (settings.paused || live.paused) return 'paused';
    return null;
}

function completeSkippedTracker(repository, job, reason) {
    return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, output: { skipped: reason, changed: false } });
}

function turnLines(chats, run) {
    const chat = chats?.getChat?.(run.chatId);
    const messages = chat?.messages || [];
    const user = messages.find(message => message.message_id === run.userMessageId);
    const restId = run.promptSnapshot?.instruction === restContinuation ? run.promptSnapshot.targetMessageId : null;
    const intermediaries = messages.filter(message =>
        !message.is_user && !message.is_system && text(message.mes)
        && (message.extra?.tool_intermediary_for === run.assistantMessageId
            || (restId && (message.message_id === restId || message.extra?.tool_intermediary_for === restId))));
    const assistant = messages.find(message => message.message_id === run.assistantMessageId);
    return [user, ...intermediaries, assistant].filter(Boolean).map(message => {
        const name = message.is_user ? 'Player' : (message.name || 'Narrator');
        const content = text(message.mes);
        if (message === assistant && run.mode === 'continue') {
            const snapshot = run.promptSnapshot;
            const prefix = snapshot.continuationPrefix ?? snapshot.chat?.messages?.find(item => item.id === snapshot.targetMessageId)?.payload?.mes;
            if (prefix && content.startsWith(prefix)) return `${name} (new continuation): ${content.slice(prefix.length)}`;
        }
        return `${name}: ${content}`;
    }).filter(line => line.length > 8);
}

export function composeStateTrackerMessages(repository, chats, run, sliceText, endCombat) {
    const trackerDocument = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
    const settings = trackerSettings(repository, run);
    const prepared = reconcileTrackerMemo(text(trackerDocument.value.currentMemo), trackerDocument.value.quests || [],
        { checkDeadlines: true, questsFrustration: !!settings.syspromptModules?.questsFrustration });
    const currentMemo = prepared.memo;
    const modulesText = buildModulesInstructionText(settings);
    const relationshipCommands = Boolean(settings.npcRelationshipBars)
        && getRelationshipUpdateMode(settings) === RELATIONSHIP_UPDATE_MODES.STATE_TRACKER;
    let systemPrompt = String(settings.systemPromptTemplate || '')
        .replace('{{modulesText}}', modulesText);
    if (relationshipCommands) {
        systemPrompt += '\n\n' + buildStateTrackerRelationshipCommandInstruction(
            getNpcRelationshipMax(settings), false, settings.npcRelationshipStateTrackerPrompt);
        systemPrompt += '\n\nA qualifying relationship award counts as a change. If only relationships changed, output the [RELATIONS] block by itself.';
    }
    if (settings.useDdMmYyFormat) systemPrompt = normalizeCalendarDates(systemPrompt.replace(/DD\/MM\/YYYY/gi, 'DD MMM YYYY'));
    const direct = text(settings.stateTrackerDirectPrompt);
    const statDiffTurn = settings.trackerPatchEnabled && sliceText == null && !direct
        && ['append', 'reply'].includes(run.mode)
        && run.assistantMessage?.revision && run.selectedVariantId && !isCombatMemoActive(currentMemo);
    const patchInstruction = statDiffTurn ? buildTrackerPatchInstruction(settings.modules, settings.customFields) : '';
    const statDiffCollision = Boolean(patchInstruction)
        && hasTrackerPatchCollision(trackerDocument.value.currentMemo, settings.customFields);
    const statDiffEnabled = Boolean(patchInstruction) && !statDiffCollision;
    if (statDiffEnabled) systemPrompt += '\n\n' + patchInstruction;
    const exactCurrentMemo = String(trackerDocument.value.currentMemo || '');
    systemPrompt += '\n\n' + ROUND_STATUS_EXPIRATION_RULE;
    const roundExpirations = endCombat || (sliceText == null && !isCombatMemoActive(currentMemo))
        ? scanMemoStatuses(exactCurrentMemo).entries.filter(item => item.roundDuration)
        : [];
    const durationEligible = isStatusDurationTurnEligible({ run, sliceText, currentMemo, settings });
    let priorClock = null;
    let statusDurationPlan = null;
    if (durationEligible) {
        systemPrompt += '\n\n' + STATUS_DURATION_RULE;
        priorClock = extractMemoClockTime(exactCurrentMemo);
        const chat = chats?.getChat?.(run.chatId);
        const assistant = (chat?.messages || []).find(message => message.message_id === run.assistantMessageId);
        const travel = trackerDocument.value.partyTravel;
        const departure = travel?.runId === run.id && parseStrictClockTime(travel.previousTime);
        const footerClock = departure ? priorClock : extractFooterClockTime(assistant?.mes);
        if (departure) priorClock = { status: 'ok', time: departure };
        if (priorClock.status === 'ok' && footerClock.status === 'ok') {
            const comparison = compareClockTimes(priorClock.time, footerClock.time);
            if (comparison.ok) {
                statusDurationPlan = {
                    ...planStatusDurations(exactCurrentMemo, comparison.elapsedMinutes),
                    priorClock: priorClock.time,
                    targetClock: footerClock.time,
                    source: 'footer',
                };
            } else {
                statusDurationPlan = {
                    elapsedMinutes: null,
                    expiring: [],
                    surviving: [],
                    notices: [`Skipped status countdown: ${comparison.reason}.`],
                    priorClock: priorClock.time,
                    targetClock: null,
                    clockError: comparison.reason,
                    source: 'footer-error',
                };
            }
        }
    }
    const expiringBlock = formatExpiringBlock([...roundExpirations, ...(statusDurationPlan?.expiring ?? [])]);
    const economyAnchor = text(settings.economyAnchor);
    const history = sliceText ?? (turnLines(chats, run).join('\n\n') || '(no committed turn text)');
    const xpEnabled = settings.modules?.xp !== false && (sliceText != null || (['append', 'reply', 'continue', 'swipe'].includes(run.mode)
        && Boolean(run.assistantMessage?.revision && run.selectedVariantId)))
        && !hasTrackerPatchCollision(trackerDocument.value.currentMemo, settings.customFields);
    const distribution = run.promptSnapshot?.components?.['campaign-config']?.value?.progressionSettings?.distribution || 'shared';
    if (xpEnabled) systemPrompt += buildTrackerXpInstruction(distribution);
    const longRestRule = settings.trackerLongRestRule === undefined
        ? 'Process the completed Long Rest once, including elapsed time, Last Rest and resource recovery. The current sheet already includes all preparation choices. Preserve prepared spells for every caster while restoring available slots.'
        : String(settings.trackerLongRestRule || '').trim();
    const recruitmentNote = settings.trackerRecruitmentNote === undefined
        ? 'On recruitment preserve custom mechanics and wording. For generated companions suggest a name, level and cumulative XP within the starting range.'
        : String(settings.trackerRecruitmentNote || '').trim();
    const pricingRule = settings.economyPricingRulePrompt === undefined
        ? 'PRICING RULE: Override generic D&D or module example prices (ignore sample values like "~350 GP"). Derive every item worth, starting cash amount, and gear price directly from the Benchmarks above: ordinary gear stays near the working-gear benchmark, +1/fine/enchanted gear scales modestly above it (not 20–50×), and pocket money matches a realistic fraction of the character\'s daily/weekly wage.'
        : String(settings.economyPricingRulePrompt || '').trim();
    const userPrompt = [
        xpEnabled
            ? 'Report explicit narrator rewards with Action: XP patches only. The server calculates totals and levels. Preserve progression lines verbatim.'
            : 'Preserve existing character and party progression lines verbatim.',
        `## TRACKER STATE 0 (Current)\n${currentMemo || '(empty)'}`,
        `## NARRATIVE HISTORY (This turn)\n${history}`,
        run.promptSnapshot?.instruction === restContinuation && longRestRule ? longRestRule : '',
        statusDurationPlan?.targetClock ? `## VERIFIED TARGET TIME\n${statusDurationPlan.targetClock.raw}` : '',
        expiringBlock,
        settings.modules?.xp !== false && settings.progressionSettings?.stockProgression !== false && recruitmentNote,
        direct ? `## DIRECT PROMPT\n${direct}` : '',
        economyAnchor ? `## ECONOMY ANCHOR (AUTHORITATIVE PRICING)\n${economyAnchor}${pricingRule ? `\n${pricingRule}` : ''}` : '',
        settings.userPromptSuffix || '## OUTPUT ONLY CHANGED SECTIONS:',
    ].filter(Boolean).join('\n\n');
    return {
        settings,
        memoPolicy: { modules: { party: settings.modules?.party !== false, 'benched party': settings.modules?.['benched party'] !== false },
            questsFrustration: !!settings.syspromptModules?.questsFrustration },
        scopeId: settings.lorebookScopeId || run.chatId,
        relationshipSettings: settings,
        relationshipCommands,
        currentMemo,
        xpEnabled,
        statDiffEnabled,
        statDiffCollision,
        durationEligible,
        priorClock,
        statusDurationPlan,
        displayedMemo: settings.useDdMmYyFormat ? normalizeCalendarDates(currentMemo) : currentMemo,
        quests: prepared.quests,
        trackerDocument,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: settings.useDdMmYyFormat ? normalizeCalendarDates(userPrompt) : userPrompt },
        ],
    };
}

function composeManualTrackerMessages(repository, run, job) {
    const plan = run.promptSnapshot.manualPlan;
    const index = job.payload?.manualChunk;
    if (!plan || !Number.isInteger(index) || typeof plan.chunks?.[index] !== 'string') {
        throw new MultihogStateError('Manual Tracker context is unavailable.', 'MANUAL_TRACKER_CONTEXT_REQUIRED', 409);
    }
    const trackerDocument = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
    if (plan.recruit) {
        const memo = trackerDocument.value.currentMemo || '';
        if (trackerDocument.revision !== plan.options.expectedTrackerRevision) throw new MultihogStateError('Roster changed.', 'REVISION_CONFLICT', 409);
        const problem = recruitmentProblem(memo, plan.recruit.name, plan.recruit.outline);
        if (problem) throw new MultihogStateError(problem, 'INVALID_RECRUIT', 409);
        const recruitSettings = generationSettings(repository, run, []);
        return { trackerDocument, recruit: plan.recruit, recruitSettings, scopeId: plan.scopeId, relationshipSettings: { npcRelationshipMax: plan.relationshipMax },
            messages: recruitmentMessages({ settings: recruitSettings, ...plan.recruit,
                memo, scene: plan.chunks[index], lore: plan.lore }) };
    }
    const prepared = reconcileTrackerMemo(String(trackerDocument.value.currentMemo || '').replace(/<\/?memo>/gi, '').trim(),
        trackerDocument.value.quests || [], { checkDeadlines: true, questsFrustration: plan.memoPolicy?.questsFrustration === true });
    const currentMemo = prepared.memo;
    const promptMemo = memoForTrackerContext(currentMemo, plan.memoPolicy).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    const audit = plan.options.mode === 'audit';
    const showPriorMemo = audit || plan.options.mode === 'direct' || plan.options.mode === 'character-setup';
    const history = (plan.priorMemos || []).map((memo, i, rows) =>
        `## TRACKER STATE ${i - rows.length}\n${memoForTrackerContext(String(memo || ''), plan.memoPolicy)
            .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')}`).join('\n\n');
    const includeEconomyAnchor = !plan.creationTemplate && !plan.customCreation && Boolean(plan.economyAnchor)
        && !String(plan.options.instruction || '').includes('--- ECONOMY ANCHOR');
    const creation = plan.options.mode === 'character-setup';
    const includeDocuments = creation && (plan.includeCreationDocuments ?? !plan.customCreation);
    const settings = includeDocuments || includeEconomyAnchor ? generationSettings(repository, run, []) : {};
    const manualPricingRule = settings.economyPricingRulePrompt === undefined
        ? 'PRICING RULE: Override generic D&D or module example prices (ignore sample values like "~350 GP"). Derive every item worth, starting cash amount, and gear price directly from the Benchmarks above: ordinary gear stays near the working-gear benchmark, +1/fine/enchanted gear scales modestly above it (not 20–50×), and pocket money matches a realistic fraction of the character\'s daily/weekly wage.'
        : String(settings.economyPricingRulePrompt || '').trim();
    const user = [includeDocuments ? guidanceText(guidance(settings.progressionLibrary, settings.progressionSettings, 'player', settings)) : '',
        plan.options.mode === 'direct' && plan.options.attachProgressionDocs ? plan.progressionGuidance : '',
        plan.creationPreamble || '',
        plan.lore ? `## WORLD LORE (Active campaign scope)\n${plan.lore}` : '',
        history,
        `## ${showPriorMemo ? 'PRIOR MEMO' : 'TRACKER STATE 0 (Current)'}\n${promptMemo || '(empty)'}`,
        `## NARRATIVE HISTORY${audit ? ` (Chunk ${index + 1} of ${plan.chunks.length})` : ''}\n${plan.chunks[index]}`,
        plan.options.instruction ? `## USER INSTRUCTION\n${plan.options.instruction}` : '',
        includeEconomyAnchor ? `## ECONOMY ANCHOR (AUTHORITATIVE PRICING)\n${plan.economyAnchor}${manualPricingRule ? `\n${manualPricingRule}` : ''}` : '',
        audit ? '## TASK\nRebuild and verify the complete State Memo against this narrative chunk. Preserve facts from the prior memo unless this chunk changes them.\n\n## OUTPUT THE COMPLETE VERIFIED STATE MEMO:'
            : plan.creationTemplate ? plan.creationSuffix : plan.customCreation ? '' : plan.suffix || '## OUTPUT ONLY CHANGED OR NEW SECTIONS:',
    ].filter(Boolean).join('\n\n');
    if (audit && measurePromptText(plan.system + user).textTokens > plan.contextTokens) {
        throw new MultihogStateError('The memo and this audit chunk exceed the configured context budget. Increase it before retrying.',
            'TRACKER_CONTEXT_TOO_LARGE', 413);
    }
    const exactMemo = String(trackerDocument.value.currentMemo || '');
    return { currentMemo, quests: prepared.quests, trackerDocument, memoPolicy: plan.memoPolicy, relationshipCommands: plan.relationshipCommands,
        scopeId: plan.scopeId || run.chatId, relationshipSettings: { npcRelationshipMax: plan.relationshipMax },
        ...(plan.statDiffEnabled !== undefined ? {
            statDiffEnabled: Boolean(plan.statDiffEnabled),
            statDiffCollision: Boolean(plan.statDiffCollision),
            displayedMemo: exactMemo,
            settings: { modules: plan.statDiffModules || {}, customFields: plan.statDiffCustomFields },
        } : {}),
        messages: [{ role: 'system', content: plan.system }, { role: 'user', content: user }] };
}


function cleanTrackerOutput(raw) {
    let cleaned = String(raw || '').trim();
    const memoBlocks = [...cleaned.matchAll(/<memo>([\s\S]*?)<\/memo>/gi)];
    if (memoBlocks.length) cleaned = memoBlocks[memoBlocks.length - 1][1].trim();
    else cleaned = cleaned.replace(/<\/?memo>/gi, '').trim();
    return cleaned;
}

/**
 * Runs a claimed State Tracker job against the frozen Narrator turn and
 * commits only the tracker memo / relationship fields.
 */
export async function executeStateTrackerJob({
    repository,
    chats,
    lore,
    job,
    provider,
    directories,
    readSecret, sliceText, endCombat, signal,
}) {
    const run = getJobGenerationRun(repository, job);
    const combatSlice = sliceText != null;
    if (run.status === 'aborted') return { status: 'aborted' };
    const settings = trackerSettings(repository, run);
    const skipReason = trackerSkipReason(repository, run, settings);
    if (!combatSlice && run.jobs?.some(item => item.kind === 'narrator' && item.output?.combatTracked)) {
        return completeSkippedTracker(repository, job, 'combat_already_tracked');
    }
    if (combatSlice && skipReason) throw new MultihogStateError('Combat tracker paused.', 'COMBAT_PAUSED', 409);
    if (skipReason) return completeSkippedTracker(repository, job, skipReason);
    if (!combatSlice && run.mode !== 'manual' && !trackerCadenceDue(repository, run, settings)) {
        return completeSkippedTracker(repository, job, 'cadence');
    }
    const generationProfile = generationProfileFor(run, STATE_TRACKER_JOB_KIND);
    resolveProviderEndpoint(generationProfile);
    const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
    const composed = run.mode === 'manual' ? composeManualTrackerMessages(repository, run, job)
        : composeStateTrackerMessages(repository, chats, run, sliceText, endCombat);
    const statDiffInput = run.mode !== 'manual' && (composed.statDiffEnabled || job.payload?.trackerStatDiffInput)
        ? repository.sealTrackerStatDiffInput({ jobId: job.id, leaseToken: job.leaseToken,
            source: job.payload?.trackerStatDiffInput || { expectedRevision: composed.trackerDocument.revision,
                messageRevision: run.assistantMessage.revision } })
        : null;
    const profile = {
        ...generationProfile,
        config: { ...asObject(generationProfile.config), stream: true },
    };
    async function dispatchTracker(messages) {
        let output = '';
        try {
            for await (const event of provider.dispatch({
                purpose: STATE_TRACKER_JOB_KIND, runId: run.id, jobId: job.id,
                profile, secrets, signal, messages,
            })) {
                if (event.type === 'delta' && event.text) output += event.text;
            }
        } catch (error) {
            if (error.code && error.code !== 'PROVIDER_DISPATCH_FAILED') throw error;
            throw new MultihogStateError(
                redactSecrets(error.message, secrets),
                error.code || 'PROVIDER_DISPATCH_FAILED',
                error.status || 502,
                redactSecrets(error.details, secrets),
            );
        }
        return output;
    }

    const initialMessages = [...composed.messages, ...modelCorrection(job.error?.code === 'TRACKER_INVALID_OUTPUT' ? job.error : null)];
    const responseText = await dispatchTracker(initialMessages);

    // The pause may have been committed while the provider was streaming.
    // No tracker effects are applied after that policy change.
    const completionSkipReason = trackerSkipReason(repository, run, settings);
    if (combatSlice && completionSkipReason) throw new MultihogStateError('Combat tracker paused.', 'COMBAT_PAUSED', 409);
    if (completionSkipReason) return completeSkippedTracker(repository, job, completionSkipReason);

    const tracker = composed.trackerDocument;
    const exactMemo = String(tracker.value.currentMemo || '');
    const collision = hasTrackerPatchCollision(exactMemo, composed.settings?.customFields ?? settings.customFields);

    const xpAwards = [];
    function applyTrackerResponse(rawText, previous = null) {
        if (composed.recruit) {
            const { currentMemo } = appendRecruit(exactMemo, composed.recruit.name, rawText, recruitValidationOptions(composed.recruitSettings));
            return { result: { memo: currentMemo, quests: tracker.value.quests || [], combatDefeatedUi: tracker.value.combatDefeatedUi || [] },
                priorMemo: exactMemo, commands: [] };
        }
        const baseMemo = previous?.result.memo ?? exactMemo;
        const diffs = collision ? { requests: [], memo: rawText } : extractTrackerPatches(rawText, composed.statDiffEnabled, composed.xpEnabled && !previous);
        if (diffs.error) throw new MultihogStateError(diffs.error, 'TRACKER_INVALID_OUTPUT', 502);
        for (const request of diffs.requests) {
            if (request.category === 'XP') xpAwards.push({ target: request.entity, amount: request.change, reason: request.item });
        }
        diffs.requests = diffs.requests.filter(request => request.category !== 'XP');
        // A repair is relative to the candidate. Never replay an applied edit.
        if (previous && diffs.requests.some(request => previous.diffs.some(prior =>
            prior.action === request.action && prior.section === request.section && prior.old === request.old
            && JSON.stringify(prior.context) === JSON.stringify(request.context)
            && prior.replacement === request.replacement && prior.entity === request.entity && prior.category === request.category
            && prior.group === request.group && prior.item === request.item && prior.change === request.change))) {
            throw new MultihogStateError('Repair repeated an applied PATCH.', 'TRACKER_INVALID_OUTPUT', 502);
        }
        let cleaned = cleanTrackerOutput(diffs.memo);
        if (!cleaned && xpAwards.length && !previous) cleaned = 'NO_CHANGES_DETECTED';
        if (composed.statDiffCollision) cleaned = omitTrackerSections(cleaned, new Set(['STAT_DIFF', 'PATCH'])).trim();
        const hasTaggedSection = /\[[^\]/][^\]]*\][\s\S]*?\[\/[^\]]+\]/.test(cleaned);
        const noChanges = /^NO_CHANGES_DETECTED$/i.test(cleaned);
        const benchCommands = extractBenchCommands(cleaned);
        const hasBenchCommands = composed.memoPolicy.modules?.party !== false && composed.memoPolicy.modules?.['benched party'] !== false
            && benchCommands.unbenches.length;
        if ((combatSlice || run.mode === 'manual') && !noChanges && !hasTaggedSection && !hasBenchCommands && !diffs.requests.length && !xpAwards.length) {
            throw new MultihogStateError('Return changed memo sections with matching tags, for example [CHARACTER]…[/CHARACTER]. If there is no change, return NO_CHANGES_DETECTED.',
                'TRACKER_INVALID_OUTPUT', 502);
        }

        const parsed = extractStateTrackerRelationshipCommands((hasTaggedSection || hasBenchCommands || noChanges) ? cleaned : '');
        const manualMode = run.mode === 'manual' ? run.promptSnapshot.manualPlan.options.mode : null;
        const canEditPlayerXp = manualMode === 'direct' || manualMode === 'character-setup';
        const priorXp = parseXpBlock(composed.currentMemo);
        const suppliedXp = canEditPlayerXp ? parseXpBlock(parsed.memo) : null;
        let memo = canEditPlayerXp ? parsed.memo : parsed.memo.replace(/\[XP\][\s\S]*?\[\/XP\]/gi, '');
        const outputSheet = extractMemoSection(memo, 'CHARACTER');
        if ((extractMemoSection(composed.currentMemo, 'CHARACTER') && isProgressionOnly(outputSheet))
            || (!canEditPlayerXp && priorXp && /^(?:REMOVED|EXPIRED|CLEARED|NONE|END_COMBAT)?$/i.test(outputSheet))) {
            memo = memo.replace(/\[CHARACTER\][\s\S]*?\[\/CHARACTER\]/gi, '');
        }
        const commands = composed.relationshipCommands === false ? [] : parsed.commands;
        const trackerMemo = endCombat ? memo.replace(/\[COMBAT\][\s\S]*?\[\/COMBAT\]/gi, '') + '\n[COMBAT]END_COMBAT[/COMBAT]' : memo;
        const preserveExact = xpAwards.length > 0 || diffs.requests.length > 0 || composed.statDiffCollision;
        const mergeSections = (base, output) => {
            const merge = mergeTrackerMemo(base, output, { ...composed.memoPolicy, allowBench: false,
                combatDefeatedUi: previous?.result.combatDefeatedUi ?? tracker.value.combatDefeatedUi ?? [] });
            let mergedMemo = merge.memo;
            if ((preserveExact ? extractMemoSection(output, 'CHARACTER') : outputSheet) || suppliedXp) {
                const authoritativeXp = suppliedXp ?? priorXp;
                const mergedXp = parseXpProgression(extractMemoSection(mergedMemo, 'CHARACTER'));
                if (authoritativeXp?.level !== mergedXp?.level || authoritativeXp?.currentXp !== mergedXp?.currentXp
                    || authoritativeXp?.xpFloor !== mergedXp?.xpFloor || authoritativeXp?.xpThreshold !== mergedXp?.xpThreshold) {
                    mergedMemo = writeCharacterProgression(mergedMemo, authoritativeXp);
                }
            }
            const reconciled = reconcileTrackerMemo(foldLegacyPlayerXp(mergedMemo),
                previous?.result.quests ?? composed.quests, { ...composed.memoPolicy, checkDeadlines: true });
            return { ...reconciled, combatDefeatedUi: merge.combatDefeatedUi,
                memo: run.mode === 'manual' ? reconciled.memo : preserveTrackedXp(tracker.value, reconciled.memo,
                    composed.settings.modules?.xp !== false && composed.settings.progressionSettings?.stockProgression === false) };
        };
        const priorMemo = preserveExact ? exactMemo : exactMemo.trim();
        const result = previous || preserveExact ? mergeTrackerPatchResponse({
            original: baseMemo, displayed: previous ? baseMemo : composed.displayedMemo, output: trackerMemo, modules: composed.settings.modules,
            customFields: composed.settings.customFields,
            requests: diffs.requests, mergeSections,
            unchanged: previous?.result ?? { memo: exactMemo, quests: tracker.value.quests || [], combatDefeatedUi: tracker.value.combatDefeatedUi || [] },
            hasBenchCommands,
        }) : mergeSections(composed.currentMemo, trackerMemo);
        if (result.invalid) throw new MultihogStateError('PATCH targets overlap or cannot be verified.', 'TRACKER_INVALID_OUTPUT', 502);
        if (previous) {
            result.applied += previous.result.applied ?? 0;
            result.skipped = [...(previous.result.skipped ?? []), ...result.skipped];
        }
        const appliedDiffs = diffs.requests.filter(request => !result.skipped?.some(skip => skip.request === request));
        return { result, diffs: appliedDiffs, commands: previous?.commands ?? commands, preserveExact: previous?.preserveExact || preserveExact,
            priorMemo: previous?.priorMemo ?? priorMemo };
    }

    function evaluateStatusDurations(applied, prePlan = composed.statusDurationPlan) {
        if (!composed.durationEligible) {
            return { memo: applied.result.memo, applied: 0, notices: [], unresolved: [], clockError: null, activePlan: null };
        }
        const returnedClock = extractMemoClockTime(applied.result.memo);
        if (prePlan?.targetClock) {
            const clockMismatch = returnedClock.status !== 'ok'
                || (returnedClock.time.kind !== prePlan.targetClock.kind
                    || returnedClock.time.minutes !== prePlan.targetClock.minutes);
            const reconciled = reconcileStatusDurations(applied.result.memo, prePlan);
            return {
                memo: reconciled.memo,
                applied: reconciled.applied,
                notices: reconciled.notices,
                unresolved: reconciled.unresolved,
                clockError: clockMismatch ? 'returned-clock-mismatch' : null,
                activePlan: prePlan,
            };
        }
        if (composed.priorClock?.status === 'ok' && returnedClock.status === 'ok') {
            const comparison = compareClockTimes(composed.priorClock.time, returnedClock.time);
            if (!comparison.ok) {
                return {
                    memo: applied.result.memo,
                    applied: 0,
                    notices: [...(prePlan?.notices || []), `Skipped status countdown: ${comparison.reason}.`],
                    unresolved: [],
                    clockError: comparison.reason,
                    activePlan: null,
                };
            }
            const postPlan = { ...planStatusDurations(exactMemo, comparison.elapsedMinutes), targetClock: returnedClock.time };
            const reconciled = reconcileStatusDurations(applied.result.memo, postPlan);
            return {
                memo: reconciled.memo,
                applied: reconciled.applied,
                notices: reconciled.notices,
                unresolved: reconciled.unresolved,
                clockError: null,
                activePlan: postPlan,
            };
        }
        return {
            memo: applied.result.memo,
            applied: 0,
            notices: prePlan?.notices || [],
            unresolved: [],
            clockError: null,
            activePlan: null,
        };
    }

    function unresolvedRoundStatuses(memo) {
        if (run.mode === 'manual' || isCombatMemoActive(memo)) return [];
        return scanMemoStatuses(memo).entries.filter(item => item.roundDuration);
    }

    let applied = applyTrackerResponse(responseText);
    let duration = evaluateStatusDurations(applied);
    let unresolved = [...duration.unresolved, ...unresolvedRoundStatuses(duration.memo)];

    // At most one focused repair request for unresolved expirations or contradictory clock.
    if (unresolved.length > 0 || duration.clockError) {
        const repairParts = [
            'Return only corrections to the current candidate memo. All earlier changes are already applied. Do not repeat patches or relationship commands. Preserve unrelated fields.',
            `## ORIGINAL MEMO\n${exactMemo || '(empty)'}`,
            `## CURRENT CANDIDATE MEMO\n${applied.result.memo}`,
        ];
        if (duration.activePlan?.targetClock) {
            repairParts.push(`## VERIFIED TARGET TIME\n${duration.activePlan.targetClock.raw}`);
        } else if (duration.clockError) {
            repairParts.push(`## CLOCK ERROR\n${duration.clockError}. Return a valid [TIME] block consistent with the original memo.`);
        }
        if (unresolved.length) {
            repairParts.push(formatExpiringBlock(unresolved));
        }
        const repairText = await dispatchTracker([
            ...initialMessages,
            { role: 'assistant', content: responseText },
            { role: 'user', content: repairParts.join('\n\n') },
        ]);
        const repairSkipReason = trackerSkipReason(repository, run, settings);
        if (combatSlice && repairSkipReason) throw new MultihogStateError('Combat tracker paused.', 'COMBAT_PAUSED', 409);
        if (repairSkipReason) return completeSkippedTracker(repository, job, repairSkipReason);

        applied = applyTrackerResponse(repairText, applied);
        duration = evaluateStatusDurations(applied, duration.activePlan ?? composed.statusDurationPlan);
        unresolved = [...duration.unresolved, ...unresolvedRoundStatuses(duration.memo)];
        if (unresolved.length > 0 || duration.clockError) {
            throw new MultihogStateError(
                unresolved.length
                    ? `Unresolved expiring status effects: ${unresolved.map(item => `${item.entity}: ${item.effectText}`).join('; ')}`
                    : `Tracker clock could not be verified: ${duration.clockError}.`,
                'TRACKER_STATUS_EXPIRATION_UNRESOLVED',
                502,
            );
        }
    }

    const { result, commands, preserveExact, priorMemo } = applied;
    const merged = duration.memo;
    const operations = [];
    if (JSON.stringify(result.combatDefeatedUi) !== JSON.stringify(tracker.value.combatDefeatedUi || [])) {
        operations.push({ type: 'set', path: 'combatDefeatedUi', value: result.combatDefeatedUi });
    }
    if (merged !== priorMemo) {
        operations.push({ type: 'set', path: 'currentMemo', value: merged },
            { type: 'set', path: 'lastDelta', value: computeDelta(priorMemo, merged) });
    }
    if (JSON.stringify(result.quests) !== JSON.stringify(tracker.value.quests || [])) {
        operations.push({ type: 'set', path: 'quests', value: result.quests });
    }
    if (isCombatMemoActive(priorMemo) && !isCombatMemoActive(merged)) {
        const schedule = tracker.value.combatSchedule;
        operations.push({ type: 'set', path: 'combatAftermath', value: {
            encounterId: schedule?.encounterId || run.id, startMessageId: schedule?.startMessageId || run.assistantMessageId,
        } }, { type: 'set', path: 'combatSchedule', value: null });
    }
    const relationships = buildRelationshipEffects(tracker.value, commands,
        lore?.catalog?.({ scopeId: composed.scopeId }) || [], composed.relationshipSettings);
    operations.push(...relationships.operations);
    if (combatSlice) return { operations, revision: tracker.revision, xpAwards };
    return repository.completeJob({
        jobId: job.id,
        leaseToken: job.leaseToken,
        ...(xpAwards.length ? { trackerXp: { awards: xpAwards, expectedRevision: composed.trackerDocument.revision,
            messageRevision: run.assistantMessage.revision } } : {}),
        ...(statDiffInput ? { trackerStatDiff: statDiffInput } : {}),
        componentWrites: operations.length ? [{
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: tracker.revision,
            operations,
        }] : [],
        output: {
            changed: operations.length > 0 || xpAwards.length > 0,
            relationshipCommands: commands.length,
            relationshipApplied: relationships.applied,
            unresolvedRelationships: relationships.unresolved,
            memoLength: merged.length,
            levelUp: false,
            levelUpTrigger: null,
            ...(run.mode === 'manual' && run.promptSnapshot?.manualPlan?.options?.mode !== 'character-setup'
                && /\bLast Rest:\s*\S/i.test(priorMemo) && trackerRestChanged(priorMemo, merged) ? { longRest: true } : {}),
            ...(composed.durationEligible ? {
                statusDurationApplied: duration.applied,
                statusDurationNotices: duration.notices,
            } : {}),
            ...(preserveExact ? { statDiffApplied: (result.applied || 0) + xpAwards.length,
                statDiffNotices: composed.statDiffCollision ? ['Patches are disabled because PATCH or STAT_DIFF is already a custom memo field.']
                    : result.skipped.map(trackerPatchNotice) } : {}),
        },
    });
}
