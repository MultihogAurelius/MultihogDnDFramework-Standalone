import { preserveTrackedXp } from './progression.js';
import { guidance, guidanceText } from '../../public/scripts/multihog/progression-guidance.js';
import { stripAwards } from '../../public/scripts/multihog/xp-awards.js';
import { extractMemoSection, foldLegacyPlayerXp, isProgressionOnly, parseXpBlock, parseXpProgression, writeCharacterProgression } from '../../public/scripts/multihog/player-xp.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { modelCorrection } from './model-correction.js';
import { normalizeCalendarDates } from '../../public/scripts/multihog/calendar-date.js';
import { generationSettings } from './generation-settings.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { getJobGenerationRun } from './derived-rebuild.js';
import { hydrateRuntimeView } from '../../public/scripts/extensions/multihog/src/state/state-hydration.js';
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
import { generationProfileFor } from './generation-profile-selection.js';
import { measurePromptText } from './prompt-accounting.js';
import { buildTrackerPatchInstruction } from '../../public/scripts/multihog/module-prompt.js';
import {
    extractTrackerPatches, hasTrackerPatchCollision, mergeTrackerPatchResponse, omitTrackerSections, trackerPatchNotice,
} from './tracker-stat-diff.js';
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
    return hydrateRuntimeView(generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
        MULTIHOG_COMPONENTS.SCHEDULER,
    ]));
}

// A queued turn retains its prompt policy, while a live pause also fences work
// that was already queued or is still awaiting the provider.
function trackerSkipReason(repository, run, settings) {
    if (run.mode === 'manual') return null;
    const live = repository.getComponent('global', 'current', MULTIHOG_COMPONENTS.GLOBAL_CONFIG).value;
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
    const intermediaries = messages.filter(message =>
        !message.is_user && !message.is_system && message.extra?.tool_intermediary_for === run.assistantMessageId && text(message.mes));
    const assistant = messages.find(message => message.message_id === run.assistantMessageId);
    return [user, ...intermediaries, assistant].filter(Boolean).map(message => {
        const name = message.is_user ? 'Player' : (message.name || 'Narrator');
        return `${name}: ${text(message.mes)}`;
    }).filter(line => line.length > 8);
}

export function composeStateTrackerMessages(repository, chats, run, sliceText) {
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
        && !settings.fullReviewStateMode && ['append', 'reply'].includes(run.mode)
        && run.assistantMessage?.revision && run.selectedVariantId && !isCombatMemoActive(currentMemo);
    const patchInstruction = statDiffTurn ? buildTrackerPatchInstruction(settings.modules) : '';
    const statDiffCollision = Boolean(patchInstruction)
        && hasTrackerPatchCollision(trackerDocument.value.currentMemo, settings.customFields);
    const statDiffEnabled = Boolean(patchInstruction) && !statDiffCollision;
    if (statDiffEnabled) systemPrompt += '\n\n' + patchInstruction;
    const economyAnchor = text(settings.economyAnchor);
    const history = stripAwards(sliceText || turnLines(chats, run).join('\n\n') || '(no committed turn text)');
    const userPrompt = [
        'The framework alone accounts for XP and levels. Preserve existing character and party progression lines verbatim.',
        `## TRACKER STATE 0 (Current)\n${currentMemo || '(empty)'}`,
        `## NARRATIVE HISTORY (This turn)\n${history}`,
        'On recruitment preserve custom mechanics and wording. For generated companions suggest a name, level and cumulative XP within the starting range.',
        direct ? `## DIRECT PROMPT\n${direct}` : '',
        economyAnchor ? `## ECONOMY ANCHOR (AUTHORITATIVE PRICING)\n${economyAnchor}\nPRICING RULE: Override generic D&D or module example prices (ignore sample values like "~350 GP"). Derive every item worth, starting cash amount, and gear price directly from the Benchmarks above: ordinary gear stays near the working-gear benchmark, +1/fine/enchanted gear scales modestly above it (not 20–50×), and pocket money matches a realistic fraction of the character's daily/weekly wage.` : '',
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
        statDiffEnabled,
        statDiffCollision,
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
    const prepared = reconcileTrackerMemo(String(trackerDocument.value.currentMemo || '').replace(/<\/?memo>/gi, '').trim(),
        trackerDocument.value.quests || [], { checkDeadlines: true, questsFrustration: plan.memoPolicy?.questsFrustration === true });
    const currentMemo = prepared.memo;
    const promptMemo = memoForTrackerContext(currentMemo, plan.memoPolicy).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    const audit = plan.options.mode === 'audit';
    const showPriorMemo = audit || plan.options.mode === 'direct' || plan.options.mode === 'character-setup';
    const history = (plan.priorMemos || []).map((memo, i, rows) =>
        `## TRACKER STATE ${i - rows.length}\n${memoForTrackerContext(String(memo || ''), plan.memoPolicy)
            .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')}`).join('\n\n');
    const includeEconomyAnchor = Boolean(plan.economyAnchor)
        && !String(plan.options.instruction || '').includes('--- ECONOMY ANCHOR');
    const creation = plan.options.mode === 'character-setup';
    const settings = creation ? generationSettings(repository, run, []) : {};
    const user = [creation ? guidanceText(guidance(settings.progressionLibrary, settings.progressionSettings)) : '',
        plan.options.mode === 'direct' && plan.options.attachProgressionDocs ? plan.progressionGuidance : '',
        creation ? 'Preserve every custom memo fact and user exception. Suggest cumulative XP in the starting level range only when unspecified.' : '',
        plan.lore ? `## WORLD LORE (Active campaign scope)\n${plan.lore}` : '',
        history,
        `## ${showPriorMemo ? 'PRIOR MEMO' : 'TRACKER STATE 0 (Current)'}\n${promptMemo || '(empty)'}`,
        `## NARRATIVE HISTORY${audit ? ` (Chunk ${index + 1} of ${plan.chunks.length})` : ''}\n${plan.chunks[index]}`,
        plan.options.instruction ? `## USER INSTRUCTION\n${plan.options.instruction}` : '',
        includeEconomyAnchor ? `## ECONOMY ANCHOR (AUTHORITATIVE PRICING)\n${plan.economyAnchor}\nPRICING RULE: Override generic D&D or module example prices (ignore sample values like "~350 GP"). Derive every item worth, starting cash amount, and gear price directly from the Benchmarks above: ordinary gear stays near the working-gear benchmark, +1/fine/enchanted gear scales modestly above it (not 20–50×), and pocket money matches a realistic fraction of the character's daily/weekly wage.` : '',
        audit ? '## TASK\nRebuild and verify the complete State Memo against this narrative chunk. Preserve facts from the prior memo unless this chunk changes them.\n\n## OUTPUT THE COMPLETE VERIFIED STATE MEMO:'
            : plan.suffix || '## OUTPUT ONLY CHANGED OR NEW SECTIONS:',
    ].filter(Boolean).join('\n\n');
    if (audit && measurePromptText(plan.system + user).textTokens > plan.contextTokens) {
        throw new MultihogStateError('The memo and this audit chunk exceed the configured context budget. Increase it before retrying.',
            'TRACKER_CONTEXT_TOO_LARGE', 413);
    }
    return { currentMemo, quests: prepared.quests, trackerDocument, memoPolicy: plan.memoPolicy, relationshipCommands: plan.relationshipCommands,
        scopeId: plan.scopeId || run.chatId, relationshipSettings: { npcRelationshipMax: plan.relationshipMax },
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
    const generationProfile = generationProfileFor(run, STATE_TRACKER_JOB_KIND);
    resolveProviderEndpoint(generationProfile);
    const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
    const composed = run.mode === 'manual' ? composeManualTrackerMessages(repository, run, job)
        : composeStateTrackerMessages(repository, chats, run, sliceText);
    const statDiffInput = composed.statDiffEnabled || job.payload?.trackerStatDiffInput
        ? repository.sealTrackerStatDiffInput({ jobId: job.id, leaseToken: job.leaseToken,
            source: job.payload?.trackerStatDiffInput || { expectedRevision: composed.trackerDocument.revision,
                messageRevision: run.assistantMessage.revision } })
        : null;
    const profile = {
        ...generationProfile,
        config: { ...asObject(generationProfile.config), stream: true },
    };
    let text = '';
    try {
        for await (const event of provider.dispatch({
            purpose: STATE_TRACKER_JOB_KIND, runId: run.id, jobId: job.id,
            profile, secrets, signal, messages: [...composed.messages, ...modelCorrection(job.error?.code === 'TRACKER_INVALID_OUTPUT' ? job.error : null)],
        })) {
            if (event.type === 'delta' && event.text) text += event.text;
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

    // The pause may have been committed while the provider was streaming.
    // No tracker effects are applied after that policy change.
    const completionSkipReason = trackerSkipReason(repository, run, settings);
    if (combatSlice && completionSkipReason) throw new MultihogStateError('Combat tracker paused.', 'COMBAT_PAUSED', 409);
    if (completionSkipReason) return completeSkippedTracker(repository, job, completionSkipReason);

    const collision = hasTrackerPatchCollision(composed.trackerDocument.value.currentMemo,
        composed.settings?.customFields ?? settings.customFields);
    const diffs = collision ? { requests: [], memo: text } : extractTrackerPatches(text, composed.statDiffEnabled);
    if (diffs.error) throw new MultihogStateError(diffs.error, 'TRACKER_INVALID_OUTPUT', 502);
    let cleaned = cleanTrackerOutput(diffs.memo);
    if (composed.statDiffCollision) cleaned = omitTrackerSections(cleaned, new Set(['STAT_DIFF', 'PATCH'])).trim();
    const hasTaggedSection = /\[[^\]/][^\]]*\][\s\S]*?\[\/[^\]]+\]/.test(cleaned);
    const noChanges = /^NO_CHANGES_DETECTED$/i.test(cleaned);
    const benchCommands = extractBenchCommands(cleaned);
    const hasBenchCommands = composed.memoPolicy.modules?.party !== false && composed.memoPolicy.modules?.['benched party'] !== false
        && benchCommands.unbenches.length;
    if ((combatSlice || run.mode === 'manual') && !noChanges && !hasTaggedSection && !hasBenchCommands) {
        throw new MultihogStateError('Return changed memo sections with matching tags, for example [CHARACTER]…[/CHARACTER]. If there is no change, return NO_CHANGES_DETECTED.',
            'TRACKER_INVALID_OUTPUT', 502);
    }

    const parsed = extractStateTrackerRelationshipCommands(hasTaggedSection || hasBenchCommands ? cleaned : '');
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
    const tracker = composed.trackerDocument;
    const exactMemo = String(tracker.value.currentMemo || '');
    const preserveExact = diffs.requests.length > 0 || composed.statDiffCollision;
    const mergeSections = (base, output) => {
        const merge = mergeTrackerMemo(base, output, { ...composed.memoPolicy, allowBench: false,
            combatDefeatedUi: tracker.value.combatDefeatedUi || [] });
        let mergedMemo = merge.memo;
        if ((preserveExact ? extractMemoSection(output, 'CHARACTER') : outputSheet) || suppliedXp) {
            const authoritativeXp = suppliedXp ?? priorXp;
            const mergedXp = parseXpProgression(extractMemoSection(mergedMemo, 'CHARACTER'));
            if (authoritativeXp?.level !== mergedXp?.level || authoritativeXp?.currentXp !== mergedXp?.currentXp
                || authoritativeXp?.xpThreshold !== mergedXp?.xpThreshold) {
                mergedMemo = writeCharacterProgression(mergedMemo, authoritativeXp);
            }
        }
        const reconciled = reconcileTrackerMemo(foldLegacyPlayerXp(mergedMemo),
            composed.quests, { ...composed.memoPolicy, checkDeadlines: true });
        return { ...reconciled, combatDefeatedUi: merge.combatDefeatedUi,
            memo: run.mode === 'manual' ? reconciled.memo : preserveTrackedXp(tracker.value, reconciled.memo) };
    };
    const priorMemo = preserveExact ? exactMemo : exactMemo.trim();
    const result = preserveExact ? mergeTrackerPatchResponse({
        original: exactMemo, displayed: composed.displayedMemo, output: trackerMemo, modules: composed.settings.modules,
        requests: diffs.requests, mergeSections,
        unchanged: { memo: exactMemo, quests: tracker.value.quests || [], combatDefeatedUi: tracker.value.combatDefeatedUi || [] },
        hasBenchCommands,
    }) : mergeSections(composed.currentMemo, trackerMemo);
    if (result.invalid) throw new MultihogStateError('PATCH targets overlap or cannot be verified.', 'TRACKER_INVALID_OUTPUT', 502);
    const merged = result.memo;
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
    if (combatSlice) return { operations, revision: tracker.revision };
    return repository.completeJob({
        jobId: job.id,
        leaseToken: job.leaseToken,
        ...(statDiffInput ? { trackerStatDiff: statDiffInput } : {}),
        componentWrites: operations.length ? [{
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: tracker.revision,
            operations,
        }] : [],
        output: {
            changed: operations.length > 0,
            relationshipCommands: commands.length,
            relationshipApplied: relationships.applied,
            unresolvedRelationships: relationships.unresolved,
            memoLength: merged.length,
            levelUp: false,
            levelUpTrigger: null,
            ...(preserveExact ? { statDiffApplied: result.applied,
                statDiffNotices: composed.statDiffCollision ? ['Patches are disabled because PATCH or STAT_DIFF is already a custom memo field.']
                    : result.skipped.map(trackerPatchNotice) } : {}),
        },
    });
}
