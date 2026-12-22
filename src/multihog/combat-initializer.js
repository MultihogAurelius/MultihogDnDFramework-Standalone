import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import {
    assembleCanonicalCombatBlock,
    formatStartCombatToolResult,
    parseParticipantInitiativesFromMemo,
    rollCombatInitiative,
    START_COMBAT_TOOL_NAME,
    validateInitializedCombatBlock,
    validateStartCombatArgs,
} from '../../public/scripts/multihog/combat-tool-contract.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { resolveCombatPrompt } from '../../public/scripts/extensions/multihog/constants.js';
import {
    computeDelta,
    mergeTrackerMemo,
    reconcileTrackerMemo,
} from '../../public/scripts/extensions/multihog/memo-processor.js';
import { hydrateRuntimeView } from '../../public/scripts/extensions/multihog/src/state/state-hydration.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { generationSettings } from './generation-settings.js';
import { visualMemoBlocks } from './memo-actors.js';
import { modelCorrection } from './model-correction.js';
import { insertCombatants, occupiedNames } from './combat-arrivals.js';
import { createSchedule } from '../../public/scripts/multihog/combat-batches.js';
import { commitNarratorTool, readNarratorToolResults } from './narrator-tool-store.js';
import { redactSecrets, resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { MultihogStateError } from './errors.js';

const COMBAT_INIT_LEASE_MS = 5 * 60 * 1000;

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
    return String(value || '').trim();
}

function extractContextBlocks(memo) {
    const blocks = visualMemoBlocks(memo);
    const out = [];
    for (const tag of ['CHARACTER', 'PARTY', 'XP']) {
        if (blocks[tag]) out.push(`[${tag}]\n${blocks[tag]}\n[/${tag}]`);
    }
    return out.join('\n\n');
}

function formatRecentScene(chats, run) {
    const messages = chats?.getChat?.(run.chatId)?.messages || [];
    const recent = messages
        .filter(message => !message.is_system && text(message.mes))
        .slice(-4)
        .map(message => {
            const speaker = message.is_user ? 'Player' : (message.name || 'Narrator');
            const body = text(message.mes);
            return `${speaker}: ${body.length > 1200 ? `${body.slice(0, 1200)}...` : body}`;
        });
    return recent.join('\n\n');
}

function formatActiveLore(snapshot) {
    const entries = Array.isArray(snapshot?.lore?.activeEntries) ? snapshot.lore.activeEntries : [];
    if (!entries.length) return '';
    const prioritized = [
        ...entries.filter(entry => /Combat Profile\s*:/i.test(String(entry.content || ''))),
        ...entries.filter(entry => !/Combat Profile\s*:/i.test(String(entry.content || ''))).slice(0, 8),
    ];
    const seen = new Set();
    const lines = [];
    for (const entry of prioritized) {
        const key = String(entry.id || entry.label || '');
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const label = text(entry.label || entry.id);
        const content = text(entry.content);
        if (!content) continue;
        const limit = /Combat Profile\s*:/i.test(content) ? 1500 : 500;
        lines.push(`### ${label}\n${content.length > limit ? `${content.slice(0, limit)}...` : content}`);
    }
    return lines.join('\n\n');
}

/** Compose the system + user messages for the dedicated Combat Initializer call. */
export function composeCombatInitializerMessages({ chats, run, args, settings, currentMemo, occupied }) {
    const combatFormat = resolveCombatPrompt(settings?.stockPrompts?.combat);
    const systemPrompt = `You are the Combat Initializer for a systemic TTRPG engine. Your ONLY job is to expand the requested encounter cast into discrete, canonical [COMBAT]...[/COMBAT] stat blocks.

<output_contract>
1. Output ONLY a single [COMBAT]...[/COMBAT] block. No prose, no commentary, no JSON wrapper, no markdown code fences.
2. Start with \`COMBAT ROUND 1\`. Initiative/Turn Order will be rolled deterministically by the engine after your response, so focus on accurate, discrete combatant stat blocks.
3. Group combatants under \`ENEMIES:\` first, and \`NON-PARTY ALLIES:\` only when non-party allies are requested.
4. NEVER bundle, group, or summarize multiple creatures into one stat block (NEVER write "Goblin Raiders Three–Six (4)", "Goblins (x3)", "Bandits 1–4", or "Info: each"). Expand every count (e.g. "6 Goblin Raiders") into separate, individually named/numbered stat blocks ("Goblin Raider One", "Goblin Raider Two", ..., "Goblin Raider Six").
5. Every combatant stat block MUST include these lines in order:
   - \`Name: current/max HP\` (numeric current/max HP, e.g. \`Goblin Raider One: 18/18 HP\`)
   - \`Att/def: ...\` (choose MARTIAL or CASTER format; never mix styles on the same combatant)
   - \`Saves: Fort +X, Ref +X, Will +X\` (numeric Fort, Ref, Will modifiers are mandatory)
   - \`Abilities: ...\`
   - \`Spells:\` (CASTER only — structured as \`Spells: Cantrips: ...\` and \`Spells: Level N (avail/max): ...\`, never a flat comma list; omit for MARTIAL)
   - \`Other: ...\`
   - Only for a rare major boss whose last stand adds drama, optionally include a separate line "Boss Death Saves: Yes". All other enemies die immediately at 0 HP.
   - \`Status: Healthy\` (or active starting condition)
6. NEVER include [PARTY] members or the Player Character inside \`ENEMIES:\` or \`NON-PARTY ALLIES:\`.
7. If an active lore entry provides a \`Combat Profile:\` for a returning named NPC, reuse its exact stats verbatim. Only adjust fields directly affected by an explicitly established change such as injury, new gear or advancement.
</output_contract>

<combat_module_reference>
${combatFormat}
</combat_module_reference>`;

    const mechanicalContext = extractContextBlocks(currentMemo);
    const sceneContext = formatRecentScene(chats, run);
    const loreContext = formatActiveLore(run.promptSnapshot);

    const userPrompt = [
        occupied && 'REINFORCEMENTS ONLY. Generate only the requested arrivals. Omit unrequested sides, including ENEMIES for allies alone. Never repeat existing actors. Use distinct names. Already present: ' + [...occupied].join(', '),
        `## ENEMIES TO INITIALIZE\n${args.enemies.map(item => `- ${item}`).join('\n')}`,
        `## NON-PARTY ALLIES TO INITIALIZE\n${args.allies.length ? args.allies.map(item => `- ${item}`).join('\n') : '(none)'}`,
        `## TACTICAL CONTEXT\n${args.context}`,
        mechanicalContext ? `## CURRENT CHARACTER & PARTY CONTEXT\n${mechanicalContext}` : '',
        sceneContext ? `## ACTIVE SCENE CONTEXT\n${sceneContext}` : '',
        loreContext ? `## ACTIVE LORE CONTEXT\n${loreContext}` : '',
        '## OUTPUT ONLY THE [COMBAT]...[/COMBAT] BLOCK:',
    ].filter(Boolean).join('\n\n');

    return [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
    ];
}

async function initializeCast(context, args, settings, liveMemo, partyNames, occupied) {
    const { run, job, chats, repository, provider, directories, readSecret, signal, reportProgress } = context;
    const generationProfile = generationProfileFor(run, 'combat-initializer');
    resolveProviderEndpoint(generationProfile);
    const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
    const profile = {
        ...generationProfile,
        config: { ...asObject(generationProfile.config), stream: true },
    };

    const baseMessages = composeCombatInitializerMessages({
        chats,
        run,
        args,
        occupied,
        settings,
        currentMemo: liveMemo,
    });

    let attemptMessages = [...baseMessages];
    let validated = null;
    let lastError = 'Combat Initializer did not return a valid [COMBAT] block.';

    for (let attempt = 0; attempt <= 1; attempt++) {
        signal?.throwIfAborted();
        if (job?.id && job?.leaseToken) {
            repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: COMBAT_INIT_LEASE_MS });
        }
        reportProgress?.(attempt === 0 ? 'combat-init' : 'combat-init-retry');

        let rawOutput = '';
        try {
            for await (const event of provider.dispatch({
                purpose: 'combat-initializer',
                runId: run.id,
                jobId: job?.id,
                profile,
                secrets,
                messages: attemptMessages,
                signal,
            })) {
                signal?.throwIfAborted();
                if (event.type === 'delta' && event.text) rawOutput += event.text;
            }
        } catch (error) {
            signal?.throwIfAborted();
            if (error instanceof MultihogStateError && error.code && error.code !== 'PROVIDER_DISPATCH_FAILED') {
                throw error;
            }
            const reason = redactSecrets(String(error?.message || 'Provider request failed.'), secrets);
            return { error: reason };
        }

        let check = validateInitializedCombatBlock(rawOutput, { partyNames, requireEnemies: args.enemies.length > 0 });
        if (occupied && check.ok) {
            const names = new Set([...occupied, ...partyNames.map(name => name.toLowerCase())]);
            if (check.entities.some(entity => names.has(entity.name.toLowerCase()))) {
                check = { error: 'Use unique new names. Do not repeat existing combatants or party members.' };
            } else if (['enemies', 'allies'].some(side => Boolean(args[side].length) !== check.entities.some(entity => entity.side === side))) {
                check = { error: 'Include exactly the requested sides, with individual sheets for all arrivals.' };
            } else if (check.entities.some(entity => entity.lines.some(line => /^\[\/?[\w ]+\]|^(?:Initiative\/Turn Order:|COMBAT ROUND)/i.test(line)))) {
                check = { error: 'Do not embed memo sections or initiative inside a combatant sheet.' };
            }
        }
        if (check.ok) {
            validated = check;
            break;
        }
        lastError = check.error;
        if (attempt === 0) {
            attemptMessages = [...baseMessages, ...modelCorrection({ message: check.error })];
        }
    }

    return validated || { error: lastError };
}

export async function executeJoinCombatTool(rawArgs, context) {
    const { repository, run, toolCall, job, signal, rollDie, combatCheckpoint } = context;
    signal?.throwIfAborted();
    const previous = readNarratorToolResults(repository.database, run.id).find(item => item.call.id === toolCall.id);
    if (previous) return previous.result;
    const tracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER);
    const memo = tracker.value.currentMemo;
    if (!isCombatMemoActive(memo)) return 'No change. Combat is not active.';
    const parsed = validateStartCombatArgs(rawArgs, { joining: true });
    if (!parsed.ok) return 'No change. ' + parsed.error;
    const args = parsed.value;
    const participants = parseParticipantInitiativesFromMemo(memo);
    const occupied = occupiedNames(tracker.value);
    const party = [];
    for (const name of args.party) {
        const matches = participants.party.filter(member => member.name === name);
        if (matches.length !== 1 || occupied.has(name.toLowerCase()) || party.includes(matches[0])) {
            return 'No change. Specify each unscheduled party member once by exact sheet name.';
        }
        party.push(matches[0]);
    }
    const names = participants.all.map(member => member.name);
    if ([...args.enemies, ...args.allies].some(name => occupied.has(name.toLowerCase()) || names.some(n => n.toLowerCase() === name.toLowerCase()))) {
        return 'No change. Supply only new combatants. Use party for existing unscheduled companions.';
    }
    let entities = [];
    if (args.enemies.length || args.allies.length) {
        const settings = hydrateRuntimeView(generationSettings(repository, run, [MULTIHOG_COMPONENTS.TRACKER, MULTIHOG_COMPONENTS.SCHEDULER]));
        const result = await initializeCast(context, args, settings, memo, names, occupied);
        if (result.error) return 'No change. ' + result.error;
        entities = result.entities;
    }
    signal?.throwIfAborted();
    const update = insertCombatants(tracker.value, run, entities, party, rollDie);
    if (!update) return 'No change. Could not reconcile the current roster and turn order. Do not invent turns.';
    const { currentMemo, combatSchedule, combatBlock, entries } = update;
    return commitNarratorTool(repository, {
        job, call: toolCall, combatCheckpoint,
        trackerWrite(prior, revision) {
            if (revision !== tracker.revision) throw new MultihogStateError('Combat changed during arrival.', 'COMBAT_CONFLICT', 409);
            return { next: { ...prior, currentMemo, combatSchedule, lastDelta: computeDelta(memo, currentMemo) },
                paths: ['currentMemo', 'combatSchedule', 'lastDelta', 'memoActorBindings'] };
        },
        renderResult: () => formatStartCombatToolResult({ combatBlock, entries,
            directive: 'Joined combat. Continue from the current position. Follow the updated batch if present. Never replay turns. A passed initiative waits until next round.' }),
    });
}

function safeFailureResult(reason) {
    return `Combat initialization failed: ${reason} Combat is NOT active and tracker state was left unchanged.`;
}

/** Execute `start_combat`: call Combat Initializer, validate, roll deterministic initiative, and commit Round 1. */
export async function executeStartCombatTool(rawArgs, context = {}) {
    const { run, job, repository, signal, toolCall, rollDie } = context;
    signal?.throwIfAborted();

    if (toolCall?.id) {
        const existing = readNarratorToolResults(repository.database, run.id)
            .find(item => item.call.id === toolCall.id);
        if (existing) return existing.result;
    }

    const parsedArgs = validateStartCombatArgs(rawArgs);
    if (!parsedArgs.ok) {
        return safeFailureResult(parsedArgs.error);
    }

    const liveTracker = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER).value || {};
    const liveMemo = String(liveTracker.currentMemo || '');
    if (isCombatMemoActive(liveMemo)) {
        return 'Combat is already active. Continue using the current [COMBAT] state without calling start_combat.';
    }

    const settings = hydrateRuntimeView(generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
        MULTIHOG_COMPONENTS.SCHEDULER,
    ]));
    const fallbackPlayerName = run.promptSnapshot?.player?.name || run.promptSnapshot?.persona?.name || '';
    const participants = parseParticipantInitiativesFromMemo(liveMemo, fallbackPlayerName);
    const partyNames = participants.all.map(member => member.name);

    const validated = await initializeCast(context, parsedArgs.value, settings, liveMemo, partyNames);
    if (validated.error) return safeFailureResult(validated.error);

    const initiative = rollCombatInitiative(validated.entities, participants.all, { rollDie });
    const combatBlock = assembleCanonicalCombatBlock({
        entities: validated.entities,
        orderLine: initiative.orderLine,
        round: 1,
    });
    const formattedResult = formatStartCombatToolResult({
        combatBlock,
        entries: initiative.entries,
    });

    const memoPolicy = {
        modules: settings.modules || {},
        questsFrustration: Boolean(settings.syspromptModules?.questsFrustration),
        allowBench: false,
    };

    try {
        commitNarratorTool(repository, {
            job,
            call: toolCall,
            trackerWrite: prior => {
                const priorMemo = String(prior.currentMemo || '');
                if (isCombatMemoActive(priorMemo)) {
                    throw new MultihogStateError('Combat is already active.', 'COMBAT_ALREADY_ACTIVE', 409);
                }
                const merged = mergeTrackerMemo(priorMemo, combatBlock, {
                    ...memoPolicy,
                    combatDefeatedUi: [],
                });
                const reconciled = reconcileTrackerMemo(merged.memo, prior.quests || [], {
                    ...memoPolicy,
                    checkDeadlines: true,
                });
                const nextMemo = reconciled.memo;
                const next = {
                    ...prior,
                    combatSchedule: {
                        ...createSchedule(initiative.entries, run.id, run.assistantMessageId),
                        ...(run.promptSnapshot?.components?.['global-config']?.value?.isolateCombatContext !== false
                            ? { summary: parsedArgs.value.context } : {}),
                    },
                    currentMemo: nextMemo,
                    lastDelta: computeDelta(priorMemo.trim(), nextMemo),
                    combatDefeatedUi: [],
                };
                if (JSON.stringify(reconciled.quests) !== JSON.stringify(prior.quests || [])) {
                    next.quests = reconciled.quests;
                }
                return {
                    next,
                    paths: ['combatSchedule', 'currentMemo', 'lastDelta', 'combatDefeatedUi', 'memoActorBindings',
                        ...(Object.hasOwn(next, 'quests') && next.quests !== prior.quests ? ['quests'] : [])],
                };
            },
            renderResult: () => formattedResult,
        });
    } catch (error) {
        if (error?.code === 'COMBAT_ALREADY_ACTIVE') {
            return 'Combat is already active. Continue using the current [COMBAT] state without calling start_combat.';
        }
        throw error;
    }

    return formattedResult;
}

/** Build the server-side `start_combat` tool map entry when frozen in the prompt snapshot. */
export function createNarratorStartCombatTool(snapshot, { rollDie } = {}) {
    if (!snapshot?.startCombatTool) return {};
    return {
        [START_COMBAT_TOOL_NAME]: {
            definition: snapshot.startCombatTool,
            execute(args, context) {
                return executeStartCombatTool(args, { ...context, rollDie });
            },
        },
    };
}
