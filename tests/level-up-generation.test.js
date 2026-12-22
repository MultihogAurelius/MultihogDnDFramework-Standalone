function xpPatch(amount, reason, target = 'PARTY') {
    return `[PATCH]\nAction: DIFF\nEntity: ${target}\nCategory: XP\nItem: ${reason}\nChange: +${amount}\n[/PATCH]`;
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { parseLevelUpResolveOutput } from '../src/multihog/level-up-generation.js';
import { executeStateTrackerJob } from '../src/multihog/state-tracker-executor.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { MULTIHOG_COMPONENTS } from '../public/scripts/multihog/schema-registry.js';
import { composeNarratorMessages } from '../public/scripts/multihog/prompt-snapshot.js';

describe('server-owned Level-Up Agent pipeline', () => {
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chat;
    let profile;

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-levelup-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        multihog = new MultihogRepository(root);
        chat = chats.createChat({
            kind: 'character',
            ownerKey: 'sera',
            name: 'Level-Up Campaign',
            messages: [
                { message_id: 'm1', name: 'Player', is_user: true, mes: 'I swing my warhammer at the goblin chief.' },
                { message_id: 'm2', name: 'Narrator', is_user: false, mes: 'The goblin chief falls!' },
                {
                    message_id: 'm3',
                    name: 'Level-Up Agent',
                    is_user: false,
                    is_system: true,
                    mes: '⬆ LEVEL UP — Now Level 3.',
                    extra: { type: 'level_up', multihogLevelUp: true },
                },
            ],
            mutationId: 'create-chat',
        });
        profile = multihog.saveGenerationProfile({
            name: 'Heavy Reasoning',
            provider: 'openrouter',
            config: { model: 'test/reasoning-model' },
            secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: 0,
            mutationId: 'create-profile',
        });
    });

    afterEach(() => {
        multihog?.close();
        chats?.close();
        lore?.close();
        app?.close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    async function finalizeTrackerTurn(memoBefore, trackerOutput, narration = 'Battle ends.', targetMessageId) {
        const trackerBefore = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        if (memoBefore !== undefined) {
            multihog.commitComponent({
                scope: 'campaign',
                scopeId: chat.chatId,
                component: MULTIHOG_COMPONENTS.TRACKER,
                expectedRevision: trackerBefore.revision,
                mutationId: `seed-${Date.now()}-${Math.random()}`,
                operations: [{ type: 'set', path: 'currentMemo', value: memoBefore }],
            });
        }
        const refreshedChat = chats.getChat(chat.chatId);
        const queued = chats.queueGeneration({
            chatId: chat.chatId,
            expectedRevision: refreshedChat.revision,
            loadToken: refreshedChat.loadToken,
            mutationId: `turn-${Date.now()}-${Math.random()}`,
            ...(targetMessageId ? { mode: 'swipe', targetMessageId } : { userMessage: { name: 'Player', is_user: true, mes: 'Finish the fight.' } }),
            profileId: profile.id,
        });
        const pre = multihog.claimNextJob();
        multihog.completeJob({ jobId: pre.id, leaseToken: pre.leaseToken });
        new GenerationCoordinator(multihog).runOnce();
        const narrator = multihog.claimNextJob({ kinds: ['narrator'] });
        chats.finalizeGeneration({
            runId: queued.runId,
            jobId: narrator.id,
            leaseToken: narrator.leaseToken,
            mutationId: `fin-${Date.now()}-${Math.random()}`,
            payload: { name: 'Narrator', is_user: false, mes: narration },
        });
        for (const kind of ['map-and-relationships', 'keyword-activation']) {
            const job = multihog.claimNextJob({ kinds: [kind] });
            multihog.completeJob({ jobId: job.id, leaseToken: job.leaseToken });
        }
        const trackerJob = multihog.claimNextJob({ kinds: ['state-tracker'] });
        const result = await executeStateTrackerJob({
            repository: multihog,
            chats,
            lore,
            job: trackerJob,
            directories,
            readSecret: () => 'sk-test-secret',
            provider: {
                async *dispatch() {
                    yield { type: 'delta', text: trackerOutput };
                    yield { type: 'done' };
                },
            },
        });
        while (true) {
            const remaining = multihog.claimNextJob();
            if (!remaining) break;
            multihog.completeJob({ jobId: remaining.id, leaseToken: remaining.leaseToken, output: { skipped: 'test' } });
        }
        return result;
    }

    test('preserves hand-edited opening XP for the player and party', () => {
        const tracker = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        multihog.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: tracker.revision,
            mutationId: 'seed-opening-xp',
            operations: [{
                type: 'set',
                path: 'currentMemo',
                value: '[XP]Level: 4 | XP: 0/300[/XP]\n[PARTY]Lyra: 21/21 HP\nLevel: 4 | XP: 500/300[/PARTY]',
            }],
        });
        const saved = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        expect(saved.value.currentMemo).toContain('[XP]Level: 4 | XP: 0/300[/XP]');
        expect(saved.value.currentMemo).toContain('Lyra: 21/21 HP\nLevel: 4 | XP: 500/300');
    });

    test.each([true, false])('deleting level-up messages rewinds stats separately from narrator XP (queued=%s)', async queued => {
        const { chatId } = chat;
        const tracker = () => multihog.getComponent('campaign', chatId, 'tracker');
        const memo = '[XP]Level: 3 | XP: 2695/2700[/XP]\n[CHARACTER]Gaelan: 26/26 HP | DEX 17[/CHARACTER]';
        await finalizeTrackerTurn(memo, queued ? xpPatch(5, 'Discovery') : 'NO_CHANGES_DETECTED', queued ? '[XP:PARTY:5|Discovery]' : 'Discovery');
        const before = tracker();
        const original = chats.getChat(chatId).messages;
        const commit = (mutationId, op) => {
            const current = chats.getChat(chatId);
            return chats.commitChat({ chatId, mutationId, expectedRevision: current.revision, loadToken: current.loadToken, operations: [op] });
        };
        const append = (phase, values, expectedRevision = tracker().revision) => ({
            type: values ? 'level-up.append' : 'message.append', payload: { mes: phase, is_user: phase === 'choice', is_system: phase !== 'choice',
                extra: { multihogLevelUp: true, levelUpPhase: phase, targetLevel: 4 } },
            ...(values ? { levelUpUpdate: { expectedRevision, values } } : {}),
        });
        const pendingLevelUp = { previousLevel: 3, targetLevel: 4, ...(queued ? { actor: before.value.progressionQueue[0] } : {}) };
        commit('proposal', append('proposal', { pendingLevelUp }));
        commit('choice', append('choice'));
        const firstStep = chats.getChat(chatId).messages;
        const advanced = { ...pendingLevelUp, remainingSteps: ['feature'], acceptedChoices: { attribute: '+2 DEX' } };
        commit('next-step', append('clarify', { pendingLevelUp: advanced }));
        const prompt = chats.getChat(chatId).messages.at(-1);
        const replacement = {
            type: 'level-up.replace', messageId: prompt.message_id, payload: { ...prompt, mes: 'Choose a different feature' },
            levelUpUpdate: { expectedRevision: tracker().revision, values: { pendingLevelUp: { ...advanced, choicePrompt: 'Choose a different feature' } } },
        };
        expect(() => commit('wrong-prompt', { ...replacement, messageId: firstStep.at(-2).message_id }))
            .toThrow(expect.objectContaining({ status: 409 }));
        commit('regenerate', replacement);
        expect(chats.getChat(chatId).messages).toHaveLength(firstStep.length + 1);
        expect(chats.getChat(chatId).messages.at(-1)).toMatchObject({ message_id: prompt.message_id, mes: 'Choose a different feature' });
        expect(tracker().value.pendingLevelUp.acceptedChoices).toEqual({ attribute: '+2 DEX' });
        commit('undo-next-step', { type: 'snapshot.replace', messages: firstStep });
        expect(tracker().value.pendingLevelUp).toEqual(pendingLevelUp);
        const proposed = chats.getChat(chatId).messages;
        const values = { currentMemo: before.value.currentMemo.replace('26/26', '34/34').replace('DEX 17', 'DEX 19').replace('Level: 3', 'Level: 4'),
            pendingLevelUp: null, ...(queued ? { progressionQueue: [] } : { lastProcessedLevel: 4 }) };
        expect(() => commit('stale', append('resolved', values, before.revision))).toThrow(expect.objectContaining({ status: 409 }));
        expect(chats.getChat(chatId).messages).toHaveLength(proposed.length);
        commit('resolved', append('resolved', values));
        expect(tracker().value.currentMemo).toContain('DEX 19');
        commit('undo-resolution', { type: 'snapshot.replace', messages: proposed });
        expect(tracker().value.currentMemo).toBe(before.value.currentMemo);
        expect(tracker().value.pendingLevelUp).toEqual(pendingLevelUp);
        commit('resolve-again', append('resolved', values));
        commit('undo-sequence', { type: 'snapshot.replace', messages: original });
        expect(tracker().value).toEqual(before.value);
        commit('automatic', append('resolved', values));
        const summary = chats.getChat(chatId).messages.at(-1);
        commit('undo-automatic', { type: 'message.delete', messageId: summary.message_id });
        expect(tracker().value).toEqual(before.value);

        // Earlier implementations saved the pending field independently of its message.
        multihog.commitComponent({
            scope: 'campaign', scopeId: chatId, component: 'tracker', expectedRevision: tracker().revision,
            mutationId: 'legacy-pending', operations: [{ type: 'set', path: 'pendingLevelUp', value: pendingLevelUp }],
        });
        commit('repair-legacy-pending', { type: 'level-up.reconcile' });
        expect(tracker().value).toEqual({ ...before.value, pendingLevelUp: null });
    });

    test('credits explicit prose through the tracker and reports an unresolved recipient', async () => {
        const result = await finalizeTrackerTurn(
            '[CHARACTER]Iris: 8/8 HP\nLevel: 1 | XP: 0/300[/CHARACTER]',
            xpPatch(50, 'Diagnosed the wound') + '\n' + xpPatch(20, 'Assisted', 'Unknown'),
            'The party earns fifty experience points for diagnosing the wound. Unknown earns twenty for assisting.',
        );
        const output = result.jobs.find(job => job.kind === 'state-tracker').output;
        expect(output.statDiffApplied).toBe(1);
        expect(output.statDiffNotices).toEqual([expect.stringContaining('Unknown')]);
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('XP: 50/300');
    });

    test.each([
        ['Level: 21 | XP: 175/150 | XP Floor: 100', 175],
        ['Level: 21 | XP: 75/50', 75],
    ])('advances one memo level at a time with overflow in %s', async (line, xp) => {
        const { chatId } = chat;
        multihog.commitComponent({ scope: 'campaign', scopeId: chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'custom-xp',
            operations: [{ type: 'set', path: 'progressionSettings', value: { stockProgression: false } }] });
        await finalizeTrackerTurn('[CHARACTER]Iris: 8/8 HP\nLevel: 20 | XP: 75/100[/CHARACTER]',
            xpPatch(100, 'Door'), '[XP:PARTY:100|Door]');
        const before = multihog.getComponent('campaign', chatId, 'tracker');
        expect(before.value.progressionQueue).toMatchObject([{ newLevel: 21, memoXp: true, currentXp: 175 }]);
        const current = chats.getChat(chatId);
        const resolve = progression => chats.commitChat({
            chatId, expectedRevision: current.revision, loadToken: current.loadToken, mutationId: 'advance-' + progression.length,
            operations: [{
                type: 'level-up.append',
                payload: { mes: 'Iris reaches level 21.', is_user: false, is_system: true,
                    extra: { multihogLevelUp: true, levelUpPhase: 'resolved', targetLevel: 21, actorId: before.value.progressionQueue[0].actorId } },
                levelUpUpdate: { expectedRevision: before.revision, values: {
                    currentMemo: '[CHARACTER]Iris: 8/8 HP\n' + progression + '[/CHARACTER]', progressionQueue: [], pendingLevelUp: null,
                } },
            }],
        });
        expect(() => resolve('Level: 21 | XP: 0/50')).toThrow(/XP Floor/);
        resolve(line);
        expect(multihog.getComponent('campaign', chatId, 'tracker').value.progressionQueue)
            .toMatchObject([{ newLevel: 22, currentXp: xp }]);
    });

    test('XP off prevents awards and preserves the existing sheet', async () => {
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'xp-off',
            operations: [{ type: 'set', path: 'modules', value: { character: true, party: true, xp: false } }] });
        await finalizeTrackerTurn('[CHARACTER]Iris: 8/8 HP\nLevel: 1 | XP: 0/300[/CHARACTER]',
            'NO_CHANGES_DETECTED', '[XP:PARTY:300|Door]');
        const { value } = multihog.getComponent('campaign', chat.chatId, 'tracker');
        expect(value.currentMemo).toContain('XP: 0/300');
        expect(value.progressionQueue).toBeUndefined();
    });

    test('a narrator tag alone cannot credit XP', async () => {
        await finalizeTrackerTurn('[CHARACTER]Iris: 8/8 HP\nLevel: 1 | XP: 0/300[/CHARACTER]',
            'NO_CHANGES_DETECTED', '[XP:PARTY:300|Door]');
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('XP: 0/300');
    });

    test('tracker XP patches queue levels without accepting rewritten sheet totals', async () => {
        const result = await finalizeTrackerTurn(
            '[XP]Level: 1 | XP: 0/300[/XP]\n[CHARACTER]Alden: 20/20 HP[/CHARACTER]\n[PARTY]Lyra: 10/10 HP\nLevel: 1 | XP: 0/300[/PARTY]',
            '[CHARACTER]Alden: 19/20 HP\nLevel: 9 | XP: 48000/64000[/CHARACTER]' + '\n' + xpPatch(300, 'Door') + '\n' + xpPatch(600, 'Vault'),
            'First [XP:PARTY:300|Door] then [XP:PARTY:600|Vault]',
        );
        expect(result.jobs.find(j => j.kind === 'state-tracker').output.levelUp).toBe(true);
        const { value } = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        expect(value.currentMemo.match(/XP: 900/g)).toHaveLength(2);
        expect(value.currentMemo).toContain('Alden: 19/20 HP\nLevel: 1 | XP: 900/300');
        expect(value.currentMemo).not.toContain('[XP]');
        expect(value.progressionQueue.map(item => item.newLevel)).toEqual([2, 3, 2, 3]);
        expect(new Set(value.progressionQueue.map(item => item.actorId)).size).toBe(2);
    });

    test('resolves a selected companion ahead of the first queued actor', async () => {
        await finalizeTrackerTurn(
            '[CHARACTER]Alden: 20/20 HP[/CHARACTER]\n[PARTY]Lyra: 10/10 HP\nLevel: 1 | XP: 0/300[/PARTY]\n[XP]Level: 1 | XP: 0/300[/XP]',
            xpPatch(300, 'Door'),
            '[XP:PARTY:300|Door]',
        );
        const { chatId } = chat;
        const before = multihog.getComponent('campaign', chatId, 'tracker');
        const queue = before.value.progressionQueue;
        const companion = queue.find(item => !item.player);
        expect(companion).toMatchObject({ player: false, newLevel: 2 });
        const current = chats.getChat(chatId);
        const currentMemo = before.value.currentMemo.replace('Level: 1 | XP: 300/300[/PARTY]', 'Level: 2 | XP: 300/900[/PARTY]');
        chats.commitChat({
            chatId, expectedRevision: current.revision, loadToken: current.loadToken, mutationId: 'resolve-companion-first',
            operations: [{
                type: 'level-up.append',
                payload: { mes: 'Lyra reaches level 2.', is_user: false, is_system: true,
                    extra: { multihogLevelUp: true, levelUpPhase: 'resolved', targetLevel: 2, actorId: companion.actorId } },
                levelUpUpdate: { expectedRevision: before.revision, values: { currentMemo, progressionQueue: queue.filter(item => item.player), pendingLevelUp: null } },
            }],
        });
        expect(multihog.getComponent('campaign', chatId, 'tracker').value).toMatchObject({
            currentMemo,
            progressionQueue: queue.filter(item => item.player),
            earnedLevels: { [companion.actorId]: [{ newLevel: 2 }] },
        });
    });

    test.each([
        ['a persona macro in the sheet', '{{user}}'],
        ['a literal name with a class in the sheet', 'Kieran Coppervein'],
    ])('credits an individual player award with %s', async (_case, heading) => {
        const current = chats.getChat(chat.chatId);
        chats.commitChat({
            chatId: chat.chatId, expectedRevision: current.revision, loadToken: current.loadToken, mutationId: 'set-persona',
            operations: [{ type: 'metadata.patch', patch: { persona_name: 'Kieran Coppervein' } }],
        });
        const narration = '[XP:Kieran Coppervein:50|Examined the ford-soldier\'s corpse]';
        await finalizeTrackerTurn(
            `[CHARACTER]${heading} (Necromancer): 32/32 HP[/CHARACTER]\n[XP]Total: 6,500 / 14,000 XP (Level 5)[/XP]`,
            xpPatch(50, 'Examined the ford-soldier\'s corpse', 'Kieran Coppervein'),
            narration,
        );
        const tracker = multihog.getComponent('campaign', chat.chatId, 'tracker').value;
        expect(tracker.currentMemo).toContain(`[CHARACTER]\n${heading} (Necromancer): 32/32 HP\nLevel: 5 | XP: 6,550/14,000\n[/CHARACTER]`);
        expect(tracker.currentMemo).not.toContain('[XP]');
        expect(chats.getChat(chat.chatId).messages.at(-1).mes).toBe(narration);
    });

    test('credits a named companion by bare name and queues only that companion', async () => {
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'individual-xp',
            operations: [{ type: 'set', path: 'progressionSettings', value: { distribution: 'individual' } }] });
        await finalizeTrackerTurn(
            '[CHARACTER]Alden: 20/20 HP[/CHARACTER]\n[XP]Level: 3 | XP: 900/2700[/XP]\n'
                + '[PARTY]Elara (Ranger): 26/45 HP\nLevel: 3 | XP: 2650/2700\nKael (Fighter): 40/40 HP\nLevel: 3 | XP: 900/2700[/PARTY]',
            '[PARTY]Elara (Ranger): 25/45 HP\nLevel: 3 | XP: 2800/2700\nKael (Fighter): 40/40 HP\nLevel: 3 | XP: 900/2700[/PARTY]' + '\n' + xpPatch(50, 'Found the vault', 'Elara'),
            '[XP:Elara:50|Found the vault]',
        );
        const { value } = multihog.getComponent('campaign', chat.chatId, 'tracker');
        expect(value.currentMemo).toContain('Elara (Ranger): 25/45 HP\nLevel: 3 | XP: 2700/2700');
        expect(value.currentMemo).toContain('Kael (Fighter): 40/40 HP\nLevel: 3 | XP: 900/2700');
        expect(value.progressionQueue).toMatchObject([{ label: 'Elara (Ranger)', newLevel: 4, currentXp: 2700 }]);
    });

    test('queues Ilthara each time she crosses her recorded threshold in play, while hand edits save quietly', async () => {
        const { chatId } = chat;
        const tracker = () => multihog.getComponent('campaign', chatId, 'tracker');
        const memo = '[PARTY]Ilthara Sunquill (Wizard): 13/13 HP\nLevel: 2 | XP: 290/300[/PARTY]';
        await finalizeTrackerTurn(memo, xpPatch(50, 'Discovery'), '[XP:PARTY:50|Discovery]');
        expect(tracker().value.progressionQueue).toMatchObject([{ player: false, previousLevel: 2, newLevel: 3,
            currentXp: 340, xpThreshold: 300, nextThreshold: 2700 }]);
        const edit = (value, mutationId) => multihog.commitComponent({ scope: 'campaign', scopeId: chatId, component: 'tracker',
            expectedRevision: tracker().revision, mutationId, operations: [{ type: 'set', path: 'currentMemo', value }] });
        edit(memo, 'lower-ilthara-xp');
        expect(tracker().value.progressionQueue).toEqual([]);
        const raised = edit(memo.replace('290', '2500'), 'raise-ilthara-xp');
        expect(raised.value.progressionQueue).toEqual([]);
        edit(memo.replace('290', '295'), 'correct-ilthara-xp');
        await finalizeTrackerTurn(undefined, xpPatch(15, 'Discovery'), '[XP:PARTY:15|Discovery]');

        const advance = (currentMemo, mutationId) => {
            const current = chats.getChat(chatId);
            return chats.commitChat({ chatId, expectedRevision: current.revision, loadToken: current.loadToken, mutationId,
                operations: [{
                    type: 'level-up.append',
                    payload: { mes: 'Ilthara reaches level 3.', is_user: false, is_system: true,
                        extra: { multihogLevelUp: true, levelUpPhase: 'resolved', targetLevel: 3 } },
                    levelUpUpdate: { expectedRevision: tracker().revision, values: { currentMemo, progressionQueue: [], pendingLevelUp: null } },
                }],
            });
        };
        expect(() => advance(tracker().value.currentMemo, 'wrong-ilthara-result')).toThrow(expect.objectContaining({ status: 422 }));
        const advanced = '[PARTY]Ilthara Sunquill (Wizard): 19/19 HP\nLevel: 3 | XP: 310/2,700[/PARTY]';
        advance(advanced, 'resolve-ilthara');
        expect(tracker().value).toMatchObject({ currentMemo: advanced, progressionQueue: [] });
        edit(memo.replace('290', '295'), 'rewind-ilthara');
        expect(tracker().value.progressionQueue).toEqual([]);
        const replay = await finalizeTrackerTurn(undefined, xpPatch(15, 'Another discovery'), '[XP:PARTY:15|Another discovery]');
        expect(replay.jobs.find(job => job.kind === 'state-tracker').output.levelUpTrigger)
            .toMatchObject({ label: 'Ilthara Sunquill (Wizard)', newLevel: 3, currentXp: 310 });
        expect(tracker().value.progressionQueue).toMatchObject([{ previousLevel: 2, newLevel: 3, currentXp: 310 }]);
        advance(advanced, 'resolve-ilthara-again');
        expect(tracker().value).toMatchObject({ currentMemo: advanced, progressionQueue: [] });
    });

    test('swiping away and returning restores XP and original dice after reopening', async () => {
        const chatId = chat.chatId;
        multihog.commitComponent({ scope: 'campaign', scopeId: chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'roll-hp', operations: [{ type: 'set', path: 'progressionSettings', value: { hpMode: 'higher' } }] });
        await finalizeTrackerTurn('[XP]Level: 1 | XP: 0/300[/XP]\n[CHARACTER]Iris: 8/8 HP\nArchetype: Martial[/CHARACTER]',
            xpPatch(300, 'Door'), '[XP:PARTY:300|Door]');
        const read = () => multihog.getComponent('campaign', chatId, 'tracker').value;
        const earned = read().progressionQueue[0];
        expect(earned.advice.rolls).toHaveLength(2);
        await finalizeTrackerTurn(undefined, 'NO_CHANGES_DETECTED', 'The door remains locked.', earned.messageId);
        expect(read().currentMemo).toContain('XP: 0/300');
        expect(read().progressionQueue?.length || 0).toBe(0);
        multihog.close();
        multihog = new MultihogRepository(directories.root);
        const current = chats.getChat(chatId);
        chats.selectMessageVariant({ chatId, messageId: earned.messageId, variantId: earned.variantId,
            loadToken: current.loadToken, expectedRevision: current.revision, mutationId: 'restore-award' });
        expect(read().progressionQueue).toEqual([earned]);
        expect(read().currentMemo).toContain('XP: 300/300');
    });

    test('prose edits preserve tracker awards and stale advancement is rejected', async () => {
        await finalizeTrackerTurn('[XP]Level: 1 | XP: 0/300[/XP]\n[CHARACTER]Iris: 8/8 HP\nArchetype: Martial\nSongcraft **night**[/CHARACTER]',
            xpPatch(900, 'Discovery'), '[XP:PARTY:900|Discovery]');
        const chatId = chat.chatId;
        const tracker = () => multihog.getComponent('campaign', chatId, 'tracker');
        const edit = (mes, mutationId) => {
            const current = chats.getChat(chatId);
            const message = current.messages.at(-1);
            const request = { chatId, expectedRevision: current.revision, loadToken: current.loadToken, mutationId,
                operations: [{ type: 'message.replace', messageId: message.message_id, payload: { ...message, mes } }] };
            chats.commitChat(request);
            chats.commitChat(request);
        };
        const before = tracker();
        edit('Reworded. [XP:PARTY:900|Discovery]', 'edit-wording');
        const after = tracker();
        expect(after.value.progressionQueue[0].advice).toEqual(before.value.progressionQueue[0].advice);
        expect(after.value.currentMemo).toContain('XP: 900');
        const resolve = row => multihog.commitComponent({ scope: 'campaign', scopeId: chatId, component: 'tracker',
            expectedRevision: row.revision, mutationId: 'accept-' + row.revision, operations: [
                { type: 'set', path: 'currentMemo', value: row.value.currentMemo.replace('Level: 1', 'Level: 2') },
                { type: 'set', path: 'progressionQueue', value: row.value.progressionQueue.slice(1) },
            ] });
        expect(() => resolve(before)).toThrow();
        resolve(after);
        edit('A smaller discovery [XP:PARTY:300|Discovery]', 'edit-less');
        expect(tracker().value.progressionQueue).toHaveLength(1);
        edit('No discovery.', 'edit-none');
        expect(tracker().value.currentMemo).toContain('Songcraft **night**');
        expect(tracker().value.currentMemo).toContain('XP: 900');
    });

    test('older chats receive server-owned progression on the next narrator turn', async () => {
        multihog.database.prepare('UPDATE chats SET metadata_json = ? WHERE id = ?').run('{}', chat.chatId);
        const current = chats.getChat(chat.chatId);
        chats.commitChat({ chatId: chat.chatId, expectedRevision: current.revision, mutationId: 'old-patch',
            loadToken: current.loadToken, operations: [{ type: 'metadata.patch', patch: { multihogProgression: { version: 1 } } }] });
        expect(chats.getChat(chat.chatId).metadata.multihogProgression).toBeUndefined();
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'old-config', operations: [{ type: 'set', path: 'progressionSettings', value: {} }] });
        await finalizeTrackerTurn('[CHARACTER]Iris: 8/8 HP[/CHARACTER]\n[XP]Level: 1 | XP: 0/300[/XP]',
            xpPatch(300, 'Door'), '[XP:PARTY:300|Door]');
        const { value } = multihog.getComponent('campaign', chat.chatId, 'tracker');
        const { playerId } = chats.getChat(chat.chatId).metadata.multihogProgression;
        expect(playerId).toBeTruthy();
        expect(value.currentMemo).toContain('XP: 300');
        expect(value.progressionQueue).toMatchObject([{ actorId: playerId, newLevel: 2 }]);
    });

    test.each([true, false])('queues isolated level-up & level-up-resolve runs with reference docs and excludes unrelated lore (legacy=%s)', async legacy => {
        if (legacy) multihog.database.prepare('UPDATE chats SET metadata_json = ? WHERE id = ?').run('{}', chat.chatId);
        lore.commitEntries({
            scopeId: chat.chatId,
            mutationId: 'seed-lore',
            operations: [{
                op: 'create',
                book: 'Campaign Lore',
                category: 'Location',
                label: 'Secret Vault',
                keys: ['Vault'],
                content: 'UNRELATED_LORE_SECRET_CONTENT',
            }],
        });

        const global = multihog.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: 0,
            mutationId: 'seed-global-docs',
            operations: [{
                type: 'set',
                path: 'progressionLibrary',
                value: [{ id: 'g1', title: 'Global Feat Rules', content: 'GLOBAL_LEVEL_UP_RULE_TEXT' },
                    { id: 'c1', title: 'Fighter Trajectory', content: 'CAMPAIGN_LEVEL_UP_RULE_TEXT' }],
            }],
        });
        const campaign = multihog.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG,
            expectedRevision: 0,
            mutationId: 'seed-campaign-docs',
            operations: [{
                type: 'set',
                path: 'progressionSettings',
                value: { shared: ['g1', 'c1'] },
            }],
        });
        const tracker = multihog.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: 0,
            mutationId: 'seed-tracker-for-lvl',
            operations: [{
                type: 'set',
                path: 'currentMemo',
                value: '[XP]\nLevel: 3 | XP: 2,800/2,700\n[/XP]\n\n[CHARACTER]\nAlden (Fighter): 27/27 HP\n[/CHARACTER]\n\n[PARTY]\nLyra (Cleric): 21/21 HP\n[/PARTY]',
            }],
        });

        const currentChat = chats.getChat(chat.chatId);
        // Phase 2 must fail closed when no pendingLevelUp exists
        expect(() => multihog.queueUtilityRun({
            callerId: 'level-up-agent',
            purpose: 'Level-Up Agent',
            scope: 'campaign',
            chatId: chat.chatId,
            expectedChatRevision: currentChat.revision,
            expectedGlobalRevision: global.revision,
            expectedCampaignRevision: campaign.revision,
            expectedTrackerRevision: tracker.revision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            intent: { kind: 'level-up-resolve', playerMessage: 'Option C: Toughness' },
            mutationId: 'resolve-without-pending',
        })).toThrow(expect.objectContaining({ code: 'PENDING_LEVEL_UP_REQUIRED' }));

        // Phase 1 builds isolated prompt with reference docs & no unrelated lore
        const queued = multihog.queueUtilityRun({
            callerId: 'level-up-agent',
            purpose: 'Level-Up Agent',
            scope: 'campaign',
            chatId: chat.chatId,
            expectedChatRevision: currentChat.revision,
            expectedGlobalRevision: global.revision,
            expectedCampaignRevision: campaign.revision,
            expectedTrackerRevision: tracker.revision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            intent: {
                kind: 'level-up',
                previousLevel: 3,
                newLevel: 4,
                currentXp: 2800,
                xpThreshold: 2700,
                rolledXp: 100,
                nextThreshold: 6500,
            },
            mutationId: 'queue-phase1',
        });

        const frozen = multihog.getUtilityRun(queued.runId);
        const promptBlob = frozen.messages.map(m => m.content).join('\n');
        expect(promptBlob).toContain('GLOBAL_LEVEL_UP_RULE_TEXT');
        expect(promptBlob).toContain('CAMPAIGN_LEVEL_UP_RULE_TEXT');
        expect(promptBlob).toContain('Alden (Fighter)');
        expect(promptBlob).toContain('Lyra (Cleric)');
        expect(promptBlob).not.toContain('UNRELATED_LORE_SECRET_CONTENT');
        expect(promptBlob).not.toContain('⬆ LEVEL UP — Now Level 3.');

        const provider = {
            async *dispatch() {
                yield {
                    type: 'delta',
                    text: JSON.stringify({
                        requiresChoice: true,
                        choiceSteps: ['attribute', 'feature', 'bab', 'skills'],
                        requiresChoiceReason: 'Level 4 ASI/Feat',
                        precomputedGains: {
                            hpGainSummary: '+7 Max HP',
                            newFeatures: ['ASI/Feat'],
                            babAndAprSummary: 'BAB +4',
                            skillPointsSummary: '+2 Skill Pts',
                            partySyncDeltas: ['Lyra: +5 HP | +1 Level 2 spell slot'],
                        },
                        choicePrompt: 'Option A / B / C',
                        summaryMarkdown: '⬆ LEVEL UP — Now Level 4.\n→ Awaiting your choice before the story continues.',
                        updatedMemoSections: { XP: '', CHARACTER: '', PARTY: '', ABILITIES: '', SPELLS: '' },
                    }),
                };
                yield { type: 'done' };
            },
        };
        const coordinator = new GenerationCoordinator(multihog, { chats, directories, provider, readSecret: () => 'sk-test-secret' });
        await coordinator.waitForIdle();
        const completed = multihog.getUtilityRun(queued.runId);
        expect(completed.status).toBe('succeeded');
        expect(completed.output.levelUp).toMatchObject({ requiresChoice: true, targetLevel: 4 });

        const pending = multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: tracker.revision, mutationId: 'save-pending-choice',
            operations: [{ type: 'set', path: 'pendingLevelUp', value: {
                previousLevel: 3, targetLevel: 4, choicePrompt: 'A or B?', rolledXp: 2800, nextThreshold: 6500,
                remainingSteps: ['attribute', 'feature', 'bab', 'skills'],
            } }],
        });
        const resolution = multihog.queueUtilityRun({
            callerId: 'level-up-agent', purpose: 'Level-Up Agent', scope: 'campaign',
            chatId: chat.chatId, expectedChatRevision: currentChat.revision,
            expectedGlobalRevision: global.revision, expectedCampaignRevision: campaign.revision,
            expectedTrackerRevision: pending.revision, profileId: profile.id, expectedProfileRevision: profile.revision,
            intent: { kind: 'level-up-resolve', playerMessage: 'A' }, mutationId: 'resolve-pending-choice',
        });
        const resolveRun = multihog.getUtilityRun(resolution.runId);
        const instructions = resolveRun.messages[0].content;
        expect(instructions).toContain('GLOBAL_LEVEL_UP_RULE_TEXT');
        expect(instructions).toContain('CAMPAIGN_LEVEL_UP_RULE_TEXT');
        expect(instructions).toContain('The only active decision is "attribute"');
        expect(instructions).toContain('ask only about "feature"');
        expect(instructions).toContain('Each button must spend the entire available skill budget');
        expect(() => parseLevelUpResolveOutput(JSON.stringify({
            resolved: true, choiceAccepted: true, appliedChoiceSummary: '+1 Dexterity', replyMarkdown: 'Level 4 applied',
            updatedMemoSections: { CHARACTER: 'Alden: Dexterity 18' },
        }), { remainingSteps: ['attribute', 'feature'] })).toThrow(expect.objectContaining({ code: 'INVALID_LEVEL_UP_OUTPUT' }));
    });

    test('defers image jobs while Level-Up Agent is queued, active, or pending handoff, and includes <choices><button> emoji guidance', async () => {
        const result = await finalizeTrackerTurn(
            '[XP]\nLevel: 2 | XP: 700/900\n[/XP]\n\n[CHARACTER]\nAlden (Fighter): 20/20 HP\n[/CHARACTER]',
            '[XP]\nLevel: 2 | XP: 1,050/900\n[/XP]',
        );
        expect(multihog.getGenerationRun(result.id).status).toBe('finalized');

        expect(multihog.hasPendingLevelUpWork()).toBe(false);

        const refreshedChat = chats.getChat(chat.chatId);
        const queuedImage = multihog.images.queue({
            chatId: chat.chatId,
            expectedChatRevision: refreshedChat.revision,
            expectedVisualRevision: 0,
            target: null,
            prompt: 'Scene art illustration',
            model: 'flux',
            allowFallback: false,
            mutationId: 'defer-image-until-levelup',
        });

        const coordinator = new GenerationCoordinator(multihog, {
            chats,
            directories,
            readSecret: () => 'sk-test-secret',
            imageFetch: async () => {
                throw new Error('Image fetch should not execute before Level-Up completes');
            },
        });

        // Queue a Level-Up utility run (choice level 4) and verify prompt requires <choices><button> + emojis.
        const global = multihog.getComponent('global', 'current', MULTIHOG_COMPONENTS.GLOBAL_CONFIG);
        const campaign = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG);
        const tracker = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        const levelUpRun = multihog.queueUtilityRun({
            callerId: 'level-up-agent',
            purpose: 'Level-Up Agent',
            scope: 'campaign',
            chatId: chat.chatId,
            expectedChatRevision: refreshedChat.revision,
            expectedGlobalRevision: global.revision,
            expectedCampaignRevision: campaign.revision,
            expectedTrackerRevision: tracker.revision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            intent: {
                kind: 'level-up',
                previousLevel: 3,
                newLevel: 4,
                currentXp: 2800,
                xpThreshold: 2700,
                rolledXp: 100,
                nextThreshold: 6500,
            },
            mutationId: 'queue-levelup-before-image',
        });

        coordinator.runOnce();
        expect(coordinator.imageInFlight.size).toBe(0);
        const runRecord = multihog.getUtilityRun(levelUpRun.runId);
        expect(runRecord.messages[0].content).toContain('<choices>');
        expect(runRecord.messages[0].content).toContain('<button>');
        expect(runRecord.messages[0].content).toContain('emoji');
        expect(runRecord.messages[0].content).toContain('Never track a known or prepared count');
        expect(runRecord.messages[0].content).toContain('Level 1 (3/3): Hunter’s Mark, Longstrider, Animal Friendship, Pass without Trace');
        expect(runRecord.messages[0].content).toContain('Preserve unexplained offsets');
        expect(runRecord.messages[0].content).toContain('Never offer individual +1 buttons to combine');

        // Claiming utility runs prioritizes level-up-agent, and image claiming remains deferred while running.
        const claimedUtility = multihog.claimNextUtilityRun();
        expect(claimedUtility.id).toBe(levelUpRun.runId);
        expect(multihog.hasPendingLevelUpWork()).toBe(true);
        coordinator.runOnce();
        expect(coordinator.imageInFlight.size).toBe(0);

        // Once the Level-Up Agent run completes and tracker commits pendingLevelUp/lastProcessedLevel,
        // image work is immediately unblocked and claimable.
        multihog.completeUtilityRun({
            runId: levelUpRun.runId,
            leaseToken: claimedUtility.leaseToken,
            output: {
                levelUp: {
                    targetLevel: 4,
                    requiresChoice: false,
                    requiresChoiceReason: '',
                    precomputedGains: { hpGainSummary: '+7 Max HP', newFeatures: [], babAndAprSummary: 'BAB +4', skillPointsSummary: '+2', partySyncDeltas: [] },
                    choicePrompt: '',
                    summaryMarkdown: '⬆ LEVEL UP — Now Level 4.',
                    updatedMemoSections: { XP: 'Level: 4 | XP: 100/6,500', CHARACTER: '', PARTY: '', ABILITIES: '', SPELLS: '' },
                },
            },
        });
        multihog.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: tracker.revision,
            mutationId: 'commit-processed-4',
            operations: [{ type: 'set', path: 'lastProcessedLevel', value: 4 }],
        });

        expect(multihog.hasPendingLevelUpWork()).toBe(false);
        const claimedImage = multihog.images.claim();
        expect(claimedImage?.id).toBe(queuedImage.jobId);
    });

    test('defers Map Architect jobs while Level-Up work is active and runs them right after', async () => {
        const claimedKinds = [];
        let pendingLevelUp = true;
        const fakeRepository = {
            hasPendingLevelUpWork: () => pendingLevelUp,
            images: { claim: () => null },
            claimNextJob: ({ kinds }) => {
                claimedKinds.push(...kinds);
                if (kinds.includes('map-architect')) {
                    return { id: 'job-arch-1', runId: 'run-arch-1', kind: 'map-architect', leaseToken: 'lease-1', attempts: 1 };
                }
                return null;
            },
            claimNextUtilityRun: () => null,
        };
        const coordinator = new GenerationCoordinator(fakeRepository, {
            chats: {},
            directories: {},
            provider: { async *dispatch() {} },
        });
        coordinator.runOnce();
        expect(claimedKinds).not.toContain('map-architect');

        pendingLevelUp = false;
        const seenAfter = [];
        fakeRepository.claimNextJob = ({ kinds }) => {
            seenAfter.push(...kinds);
            return null;
        };
        coordinator.runOnce();
        expect(seenAfter).toContain('map-architect');
    });

    test('excludes multihogLevelUp messages from Narrator prompt snapshot messages', () => {
        const composed = composeNarratorMessages({
            narrator: { main: 'Main prompt' },
            chat: {
                messages: [
                    { id: 'm1', payload: { is_user: true, mes: 'Attack!' } },
                    { id: 'm2', payload: { is_user: false, mes: 'Hit!' } },
                    { id: 'm3', payload: { is_user: false, is_system: true, mes: '⬆ LEVEL UP — Now Level 3.', extra: { multihogLevelUp: true } } },
                ],
            },
            lore: { entries: [] },
        });
        const joined = composed.map(m => m.content).join('\n');
        expect(joined).toContain('Attack!');
        expect(joined).toContain('Hit!');
        expect(joined).not.toContain('⬆ LEVEL UP — Now Level 3.');
    });
});
