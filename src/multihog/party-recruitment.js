import { PARTY_SHEET_FORMAT } from '../../public/scripts/extensions/multihog/constants.js';
import { computeDelta } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { actorName, memoActors } from '../../public/scripts/multihog/memo-actor-identity.js';
import { guidance, guidanceText } from '../../public/scripts/multihog/progression-guidance.js';
import { formatXpTablePromptBlock } from '../../public/scripts/multihog/xp-progression.js';
import { MultihogStateError } from './errors.js';
import { insertCombatants, occupiedNames } from './combat-arrivals.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';
import { parseParticipantInitiativesFromMemo } from '../../public/scripts/multihog/combat-tool-contract.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { generationSettings } from './generation-settings.js';
import { commitNarratorTool, readNarratorToolResults } from './narrator-tool-store.js';
import { resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';

export const joinPartyTool = {
    type: 'function',
    function: {
        name: 'join_party',
        description: 'Recruit one new permanent companion. Wait for the sheet before using them. Never use for unbenching.',
        parameters: {
            type: 'object', additionalProperties: false, required: ['name', 'outline'],
            properties: {
                name: { type: 'string', description: 'Exact established name without class or stats.' },
                outline: { type: 'string', description: 'Rough archetype and relative strength, e.g. veteran desert scout, stronger than most guards. Include established powers, gear, injuries and level if known.' },
            },
        },
    },
};

function matches(label, name) {
    return actorName(label) === actorName(name) || actorName(label.replace(/\s*\([^()]*\)$/, '')) === actorName(name);
}

export function recruitmentProblem(memo, name, outline) {
    if (typeof name !== 'string' || !name.trim() || /[\r\n[\]:]/.test(name) || typeof outline !== 'string' || !outline.trim()) {
        return 'Supply one name and a rough character outline.';
    }
    const roster = memoActors({ currentMemo: memo });
    for (const actor of roster) {
        if (actor.tag === 'COMBAT' || !matches(actor.label, name)) continue;
        return actor.tag === 'BENCHED PARTY' ? 'Already benched. Use unbenching instead.' : 'Already in the party.';
    }
    if (roster.filter(actor => actor.tag === 'PARTY').length >= 5) return 'The party is full.';
    for (const tag of ['PARTY', 'BENCHED PARTY']) {
        const markers = memo.match(new RegExp('\\[/?' + tag + '\\]', 'gi')) || [];
        if (markers.length && markers.join('').toUpperCase() !== '[' + tag + '][/' + tag + ']') {
            return 'Ambiguous roster markers. Review the memo before recruiting.';
        }
    }
    return '';
}

export function recruitmentMessages({ settings, name, outline, memo, scene, lore }) {
    const docs = guidance(settings.progressionLibrary, settings.progressionSettings, null);
    return [{ role: 'system', content: [
        'Create one complete playable companion. Return only their sheet inside [PARTY] and [/PARTY]. Preserve the exact name. Never include other members or instructions.',
        'Respect established facts including gear, injuries, spent resources, demonstrated abilities and explicit exceptions. Infer missing class, level and choices from the outline, relative strength and setting. Party power is context, not a required level. Improvise fitting homebrew where guidance is absent.',
        'Apply all grants through the starting level. Choose skills, feats, abilities and ready-to-use spells autonomously. Omit inapplicable rows. Preserve established XP or use the starting level floor and next cumulative threshold.',
        PARTY_SHEET_FORMAT, formatXpTablePromptBlock(), guidanceText(docs),
    ].filter(Boolean).join('\n\n') }, { role: 'user', content: [
        'Current memo:\n' + memo, lore && 'Active lore:\n' + lore, scene && 'Recent events:\n' + scene,
        'Recruit: ' + name, outline,
    ].filter(Boolean).join('\n\n') }];
}

export function appendRecruit(memo, name, output) {
    const sheet = output.trim().match(/^\[PARTY\]([\s\S]*?)\[\/PARTY\]$/i)?.[1].trim();
    const actors = memoActors({ currentMemo: output });
    if (!sheet || /\[\/[\w ]+\]|\[(?:PARTY|BENCHED PARTY|CHARACTER|COMBAT)\]|^\s*\[[\w ]+\]\s*$/im.test(sheet)
        || actors.length !== 1 || actors[0].line !== 0 || !matches(actors[0].label, name)
        || !/^.+:\s*-?\d+\s*\/\s*\d+\s*HP\s*\nLevel:\s*\d+\s*\|\s*XP:\s*[\d,]+\s*\/\s*[\d,]+/i.test(sheet)
        || !/^Combat:/im.test(sheet) || !/^Saves:/im.test(sheet)) {
        throw new MultihogStateError('Return exactly one [PARTY] sheet for ' + name + ' with HP, Level | XP, Combat and Saves.', 'TRACKER_INVALID_OUTPUT', 502);
    }
    const end = memo.search(/\[\/PARTY\]/i);
    const currentMemo = end === -1 ? [memo, '[PARTY]\n' + sheet + '\n[/PARTY]'].filter(Boolean).join('\n\n')
        : memo.slice(0, end) + (memo[end - 1] === '\n' ? '\n' : '\n\n') + sheet + '\n' + memo.slice(end);
    const found = memoActors({ currentMemo }).filter(a => a.tag === 'PARTY' && matches(a.label, name));
    if (found.length !== 1) throw new MultihogStateError('Cannot identify the new party entry.', 'AMBIGUOUS_ROSTER', 409);
    return { currentMemo, sheet };
}

export async function executeJoinParty(args, { repository, run, toolCall, job, provider, directories, readSecret, signal, chats, rollDie, combatCheckpoint }) {
    const previous = readNarratorToolResults(repository.database, run.id).find(item => item.call.id === toolCall.id);
    if (previous) return previous.result;
    const tracker = repository.getComponent('campaign', run.chatId, 'tracker');
    const memo = tracker.value.currentMemo || '';
    const { name, outline } = args || {};
    const problem = recruitmentProblem(memo, name, outline);
    if (problem) return 'No change. ' + problem;
    const active = isCombatMemoActive(memo);
    if (active && occupiedNames(tracker.value).has(name.trim().toLowerCase())) {
        return 'No change. This actor already has a combat slot. Do not recruit them twice.';
    }
    const settings = generationSettings(repository, run, []);
    const messages = recruitmentMessages({ settings, name, outline, memo,
        scene: [...chats.getChat(run.chatId).messages.filter(m => !m.is_system).slice(-4)
            .map(m => (m.is_user ? 'Player' : m.name) + ': ' + m.mes), toolCall.assistantContent].join('\n').slice(-8000),
        lore: run.promptSnapshot.lore?.activeEntries?.map(e => e.label + '\n' + e.content).join('\n\n'),
    });
    const profile = generationProfileFor(run, 'party-recruitment');
    resolveProviderEndpoint(profile);
    const secrets = resolveGenerationSecrets(directories, profile.secretRefs, { readSecret });
    for (let attempt = 0; attempt < 2; attempt++) {
        signal?.throwIfAborted();
        repository.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: 300000 });
        let output = '';
        for await (const event of provider.dispatch({ purpose: 'party-recruitment', runId: run.id, jobId: job.id,
            profile: { ...profile, config: { ...profile.config, stream: true,
                ...(settings.levelUpMaxTokens > 0 ? { max_tokens: settings.levelUpMaxTokens } : {}) } }, secrets, messages, signal })) {
            if (event.type === 'delta') output += event.text || '';
        }
        signal?.throwIfAborted();
        let recruit;
        try {
            recruit = appendRecruit(memo, name, output);
        } catch (error) {
            if (error.code !== 'TRACKER_INVALID_OUTPUT') throw error;
            messages.push({ role: 'user', content: error.message });
            continue;
        }
        let arrival;
        if (active) {
            const members = parseParticipantInitiativesFromMemo(recruit.currentMemo).party
                .filter(member => matches(member.name, name));
            if (members.length === 1) arrival = insertCombatants(tracker.value, run, [], members, rollDie, recruit.currentMemo);
            if (!arrival) return 'No change. Could not safely place the recruit in the current turn order.';
        }
        const currentMemo = arrival?.currentMemo ?? recruit.currentMemo;
        return commitNarratorTool(repository, {
            job, call: toolCall, combatCheckpoint,
            trackerWrite(prior, revision) {
                if (revision !== tracker.revision) throw new MultihogStateError('Roster changed during recruitment.', 'REVISION_CONFLICT', 409);
                const next = { ...prior, currentMemo, lastDelta: computeDelta(memo, currentMemo) };
                if (arrival) next.combatSchedule = arrival.combatSchedule;
                return {
                    next,
                    paths: ['currentMemo', 'lastDelta', 'memoActorBindings', ...(arrival ? ['combatSchedule'] : [])],
                };
            },
            renderResult: () => 'Joined: ' + name + '. Use this committed sheet without repeating it.\n' + recruit.sheet
                + (arrival ? '\nAlready scheduled. Follow the updated turn order. Do not call join_combat again for this recruit.\n' + arrival.combatBlock : ''),
        });
    }
    return 'Recruitment failed. No change. Do not invent a sheet or claim a join. Tell the player and retry next turn.';
}
