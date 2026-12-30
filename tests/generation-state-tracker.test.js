import assert from 'node:assert/strict';
import { executeNarratorJob, reconcileFinalCombatSlices } from '../src/multihog/narrator-executor.js';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { AppStateRepository } from '../src/app-state/repository.js';
import { maintainRecoveryBases } from '../src/app-state/backup.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { executeLorebookAgentJob } from '../src/multihog/lorebook-agent-executor.js';
import { restContinuation } from '../public/scripts/multihog/spell-preparation.js';
import { composeStateTrackerMessages, executeStateTrackerJob } from '../src/multihog/state-tracker-executor.js';
import { migrateCombatDefaults, migrateMapEvolutionDefaults, MultihogRepository } from '../src/multihog/repository.js';
import { recoverUserStateDatabase } from '../src/user-state/recovery.js';
import { MULTIHOG_COMPONENTS } from '../public/scripts/multihog/schema-registry.js';
import { readVariantEffect } from '../src/multihog/variant-effects.js';
import { rewindDerivedTimeline } from '../src/multihog/derived-rebuild.js';
import { composeNarratorMessages } from '../public/scripts/multihog/prompt-snapshot.js';
import { formatXpTablePromptBlock } from '../public/scripts/multihog/xp-progression.js';

const SECRET = 'sk-test-secret-value';

function scriptedProvider(events, capture = {}) {
    return {
        async *dispatch(request) {
            capture.last = request;
            for (const event of events) yield event;
        },
    };
}

describe('server-owned State Tracker execution', () => {
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chat;

    function open() {
        app = new AppStateRepository(directories.root);
        lore = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        multihog = new MultihogRepository(directories.root);
    }

    function close() {
        multihog?.close(); multihog = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
    }

    function readSecret(_directories, key) {
        return key === 'api_key_openrouter' ? SECRET : '';
    }

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-state-tracker-'));
        directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
        for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
        open();
        chat = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'Campaign',
            messages: [], mutationId: 'create-chat' });
        fs.writeFileSync(path.join(directories.root, 'secrets.json'), JSON.stringify({ api_key_openrouter: SECRET }));
        multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: 0, mutationId: 'seed-memo',
            operations: [{ type: 'set', path: 'currentMemo', value: '[TIME]\nDay 1, 06:00\n[/TIME]' }],
        });
    });

    afterEach(() => {
        close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    test('combat defaults migrate all chats once and preserve subsequent opt-outs', async () => {
        const other = chats.createChat({ kind: 'character', ownerKey: 'sera', name: 'Other', messages: [], mutationId: 'other' });
        const ids = [chat.chatId, other.chatId];
        const choose = revision => {
            multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
                expectedRevision: revision, mutationId: randomUUID(), operations: [
                    { type: 'set', path: 'combatBatchSize', value: 7 }, { type: 'set', path: 'isolateCombatContext', value: false },
                ] });
            for (const scopeId of ids) multihog.commitComponent({ scope: 'campaign', scopeId, component: 'campaign-config',
                expectedRevision: revision, mutationId: randomUUID(), operations: [{ type: 'set', path: 'combatManual', value: false }] });
        };
        choose(0);
        await migrateCombatDefaults(app);
        expect(multihog.bootstrap().global.value).toMatchObject({ combatBatchSize: 1, isolateCombatContext: true });
        for (const id of ids) expect(multihog.getComponent('campaign', id, 'campaign-config').value.combatManual).toBe(true);
        choose(2);
        close();
        open();
        await migrateCombatDefaults(app);
        expect(multihog.bootstrap().global.value).toMatchObject({ combatBatchSize: 7, isolateCombatContext: false });
        for (const id of ids) expect(multihog.getComponent('campaign', id, 'campaign-config').value.combatManual).toBe(false);
    });

    test('background map cadence migrates a custom interval once without resetting the current map cadence', async () => {
        const choose = (revision, hours) => multihog.commitComponent({
            scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: revision, mutationId: randomUUID(), operations: [
                { type: 'set', path: 'mapEvolutionIntervalHours', value: hours },
                { type: 'set', path: 'mapEvolutionOnSiteIntervalHours', value: 2 },
            ],
        });
        choose(0, 17);
        await migrateMapEvolutionDefaults(app);
        expect(multihog.bootstrap().global).toMatchObject({
            revision: 2, value: { mapEvolutionIntervalHours: 5, mapEvolutionOnSiteIntervalHours: 2 },
        });
        choose(2, 9);
        close();
        open();
        await migrateMapEvolutionDefaults(app);
        expect(multihog.bootstrap().global).toMatchObject({
            revision: 3, value: { mapEvolutionIntervalHours: 9, mapEvolutionOnSiteIntervalHours: 2 },
        });
    });

    function queue(suffix = '') {
        const profile = multihog.saveGenerationProfile({
            name: 'Narrator', provider: 'openrouter', config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'create-profile',
        });
        return chats.queueGeneration({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'queue-tracker-turn' + suffix,
            userMessage: { name: 'Player', is_user: true, mes: 'Walk the bank toward the ford.' },
            profileId: profile.id,
        });
    }

    test.each([7, 10, 13, 19, 8, 37, 9])('combat handles %i actors in durable slices', async size => {
        const earlyExit = size === 9;
        const batchSize = size === 10 ? 3 : 4;
        const setSize = value => multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: multihog.getComponent('global', 'current', 'global-config').revision, mutationId: randomUUID(),
            operations: [{ type: 'set', path: 'combatBatchSize', value }] });
        setSize(batchSize);
        if (size !== 8) multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'auto', operations: [{ type: 'set', path: 'combatManual', value: false }] });
        const names = Array.from({ length: size }, (_, i) => 'Bandit ' + (i + 1));
        const status = earlyExit ? ['[PARTY]', 'Vess (Sorcerer): 26/26 HP', 'Combat: Total AC: 16',
            'Status: Rahkaa (+1 AC, 1 round), Mage Armor (+3 AC, 8h)', '[/PARTY]'] : [];
        const memo = ['[XP]Level: 1 | XP: 0/300[/XP]', '[CHARACTER]', 'Hero: 10/10 HP', '[/CHARACTER]', ...status, '[COMBAT]', 'COMBAT ROUND 1',
            'Initiative/Turn Order: Hero (20) -> ' + (earlyExit ? 'Vess (15) -> ' : '') + names.map(name => name + ' (10)').join(' -> '),
            'ENEMIES:', ...names.map(name => name + ': 10/10 HP'), '[/COMBAT]'].join('\n');
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: 1, mutationId: 'combat', operations: [{ type: 'set', path: 'currentMemo', value: memo }] });
        const queued = queue();
        new GenerationCoordinator(multihog).runOnce();
        let job = multihog.claimNextJob({ kinds: ['narrator'] });
        const calls = [];
        let fail = true;
        const provider = { async *dispatch(request) {
            if (size === 13 && calls.includes('state-tracker')) {
                assert.equal(request.profile.config.model, request.purpose === 'narrator' ? 'test/replacement' : 'test/model');
            }
            calls.push(request.purpose);
            if (request.purpose === 'state-tracker') {
                if (fail) { fail = false; yield { type: 'delta', text: 'invalid' }; }
                else if (earlyExit && request.messages.at(-1).content.startsWith('Return only corrections')) {
                    assert.ok(request.messages.at(-1).content.includes('PARTY | Vess | Rahkaa (+1 AC, 1 round)'));
                    yield { type: 'delta', text: '[PARTY]\nVess (Sorcerer): 26/26 HP\nCombat: Total AC: 15\nStatus: Mage Armor (+3 AC, 8h)\n[/PARTY]' };
                } else if (earlyExit) {
                    assert.ok(request.messages.at(-1).content.includes('EXPIRING THIS TURN\nPARTY | Vess | Rahkaa (+1 AC, 1 round)'));
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                } else if (size === 7) {
                    const first = request.messages.at(-1).content.includes('BoundaryAward');
                    yield { type: 'delta', text: `[PATCH]\nAction: DIFF\nEntity: PARTY\nCategory: XP\nItem: Strike\nChange: +${first ? 100 : 200}\n[/PATCH]` };
                } else yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
            } else if (earlyExit) {
                assert.ok(request.messages.at(-1).content.includes('<end_combat/>'));
                yield { type: 'delta', text: 'You escape.\n<end_com' };
                yield { type: 'delta', text: 'bat/>\n<choices>Explore</choices>' };
            } else if (size === 7) {
                const state = multihog.getComponent('campaign', chat.chatId, 'tracker').value;
                assert.ok(state.currentMemo.includes('XP: 0/300'));
                assert.equal(state.progressionQueue, undefined);
                const continuation = request.messages.find(message => message.content?.includes('Already narrated'));
                if (continuation) assert.ok(!continuation.content.includes('BoundaryAward'));
                const award = continuation ? '[XP:PARTY:200|Finish]' : '[XP:PARTY:100|BoundaryAward]' + 'a'.repeat(7970);
                yield { type: 'delta', text: award + ' A strike. <choices>Move</choices>' };
            } else yield { type: 'delta', text: 'A strike. <choices>Move</choices>' };
        } };
        const execute = () => executeNarratorJob({ repository: multihog, chats, lore, job, directories, provider, readSecret });
        await expect(execute()).rejects.toMatchObject({ code: 'TRACKER_INVALID_OUTPUT' });
        if (size === 10) setSize(12);
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').revision).toBe(2);
        if (size === 13) {
            multihog.abortGeneration(queued.runId);
            close();
            open();
            const replacement = multihog.saveGenerationProfile({
                name: 'Replacement', provider: 'openrouter', config: { model: 'test/replacement' },
                secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'replacement',
            });
            multihog.retryGeneration(queued.runId, { combatProfileId: replacement.id });
            job = multihog.claimNextJob({ kinds: ['narrator'] });
        }
        const control = (action, count, turn = queued) => multihog.setCombatBatchMode(turn.runId, {
            action, count, mutationId: randomUUID(), expectedRevision: chats.getLoadIdentity(chat.chatId).revision,
        });
        if (size === 8) {
            // Unconfigured chats pause by default.
            await execute();
            control('next', 1);
            job = multihog.claimNextJob({ kinds: ['narrator'] });
        }
        if (size === 19) {
            control('manual', 0);
            await execute();
            const first = multihog.getGenerationRun(queued.runId);
            if (first.status !== 'awaiting_client_tool' || first.draft.payload.combatProgress.count !== 1) throw new Error('Expected first pause');
            close();
            open();
            control('next', 1);
            job = multihog.claimNextJob({ kinds: ['narrator'] });
            await execute();
            const second = multihog.getGenerationRun(queued.runId);
            if (second.status !== 'awaiting_client_tool' || second.draft.payload.combatProgress.count !== 2) throw new Error('Expected second pause');
            const stale = await Promise.resolve().then(() => control('next', 1)).catch(error => error.code);
            if (stale !== 'COMBAT_CONTROL_CONFLICT') throw new Error('Stale click advanced a later batch');
            control('auto', 2);
            job = multihog.claimNextJob({ kinds: ['narrator'] });
        }
        if (size === 37) {
            const limit = await execute().catch(error => error.code);
            if (limit !== 'COMBAT_LIMIT') throw new Error('Expected suspension at 36 actions');
            multihog.completeJob({ jobId: job.id, leaseToken: job.leaseToken, error: { code: 'COMBAT_LIMIT' } });
            multihog.retryGeneration(queued.runId);
            job = multihog.claimNextJob({ kinds: ['narrator'] });
        }
        await execute();
        const count = earlyExit ? 1 : Math.ceil(size / batchSize);
        expect(calls.filter(kind => kind === 'narrator')).toHaveLength(count);
        expect(calls.filter(kind => kind === 'state-tracker')).toHaveLength(count + 1 + Number(earlyExit));
        const messages = chats.getChat(chat.chatId).messages;
        expect(messages).toHaveLength(2);
        if (earlyExit) {
            assert.ok(messages.at(-1).mes.includes('You escape.'));
            assert.ok(!messages.at(-1).mes.includes('end_combat'));
            const state = multihog.getComponent('campaign', chat.chatId, 'tracker').value;
            assert.ok(!state.currentMemo.includes('COMBAT ROUND'));
            assert.ok(!state.currentMemo.includes('Rahkaa'));
            assert.ok(state.currentMemo.includes('Total AC: 15'));
            assert.ok(state.currentMemo.includes('Status: Mage Armor (+3 AC, 8h)'));
            assert.equal(state.combatSchedule, null);
            assert.equal(state.combatAftermath.encounterId, queued.runId);
        } else assert.equal(messages.at(-1).mes.match(/A strike/g).length, count);
        expect(messages.at(-1).mes.match(/<choices>/g)).toHaveLength(1);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'narrator').output.combatTracked).toBe(true);
        if (size === 7) {
            assert.ok(messages.at(-1).mes.includes('[XP:PARTY:100|BoundaryAward]'));
            assert.ok(messages.at(-1).mes.includes('[XP:PARTY:200|Finish]'));
            const state = multihog.getComponent('campaign', chat.chatId, 'tracker').value;
            assert.ok(state.currentMemo.includes('XP: 300/300'));
            assert.equal(state.progressionQueue.length, 1);
        }
        if (size === 8) await verifyNextRound();

        async function verifyNextRound() {
            // Isolate the next generation from unrelated background jobs.
            multihog.database.prepare('UPDATE multihog_generation_jobs SET status = \'succeeded\' WHERE run_id = ?').run(queued.runId);
            multihog.database.prepare('UPDATE multihog_generation_runs SET status = \'finalized\' WHERE id = ?').run(queued.runId);
            close();
            open();
            const identity = chats.getLoadIdentity(chat.chatId);
            const second = chats.queueGeneration({ chatId: chat.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken,
                mutationId: 'round-two', profileId: multihog.getGenerationRun(queued.runId).profile.id,
                userMessage: { is_user: true, mes: 'Hold position.' } });
            new GenerationCoordinator(multihog).runOnce();
            job = multihog.claimNextJob({ kinds: ['narrator'] });
            await execute();
            const paused = multihog.getGenerationRun(second.runId);
            expect(paused.status).toBe('awaiting_client_tool');
            expect(paused.draft.payload.combatProgress.count).toBe(1);
            expect(paused.jobs.find(item => item.kind === 'narrator').payload).toMatchObject({ combatManual: true, combatWaiting: true });
            control('auto', 1, second);
            job = multihog.claimNextJob({ kinds: ['narrator'] });
            await execute();
            expect(multihog.getComponent('campaign', chat.chatId, 'campaign-config').value.combatManual).toBe(false);
        }
    });

    test('combatPrefetch runs friendly and hostile NPC turns in manual mode without pausing and records slices', async () => {
        const memo = [
            '[XP]Level: 1 | XP: 0/300[/XP]',
            '[CHARACTER]', 'Hero: 10/10 HP', '[/CHARACTER]',
            '[PARTY]', 'Lyra: 12/12 HP', '[/PARTY]',
            '[COMBAT]', 'COMBAT ROUND 1',
            'Initiative/Turn Order: Hero (20) -> Lyra (15) -> Goblin (10)',
            'ENEMIES:', 'Goblin: 8/8 HP',
            '[/COMBAT]',
        ].join('\n');
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: 1, mutationId: 'combat-prefetch-memo', operations: [{ type: 'set', path: 'currentMemo', value: memo }] });
        const profile = multihog.saveGenerationProfile({
            name: 'Narrator', provider: 'openrouter', config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'create-profile-prefetch',
        });
        const queued = chats.queueGeneration({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'queue-prefetch-turn', combatPrefetch: true,
            userMessage: { name: 'Player', is_user: true, mes: 'Attack!' },
            profileId: profile.id,
        });
        new GenerationCoordinator(multihog).runOnce();
        const job = multihog.claimNextJob({ kinds: ['narrator'] });
        expect(job.payload).toMatchObject({ combatManual: true, combatPrefetch: true });

        let narratorCalls = 0;
        const texts = ['Hero swings.', 'Lyra casts healing.', 'Goblin counters. <choices>Strike</choices>'];
        const provider = { async *dispatch(request) {
            if (request.purpose === 'state-tracker') {
                yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
            } else {
                yield { type: 'delta', text: texts[narratorCalls++] || 'Closing.' };
            }
        } };
        const outcome = await executeNarratorJob({ repository: multihog, chats, lore, job, directories, provider, readSecret });
        expect(outcome.status).toBe('streaming');
        expect(narratorCalls).toBe(3);

        const finishedRun = multihog.getGenerationRun(queued.runId);
        expect(finishedRun.selectedVariantId).toBeTruthy();
        const narratorJob = finishedRun.jobs.find(item => item.kind === 'narrator');
        expect(narratorJob.output.combatTracked).toBe(true);
        expect(narratorJob.output.combatBatchSize).toBe(1);
        expect(narratorJob.output.combatSlices).toHaveLength(3);
        const finalMes = chats.getChat(chat.chatId).messages.at(-1).mes;
        const slices = narratorJob.output.combatSlices;
        expect(finalMes.slice(slices[0].start, slices[0].end)).toBe('Hero swings.');
        expect(finalMes.slice(slices[1].start, slices[1].end)).toBe('Lyra casts healing.');
        expect(finalMes.slice(slices[2].start, slices[2].end)).toContain('Goblin counters.');
        expect(slices[0].label).toContain('Hero');
        expect(slices[1].label).toContain('Lyra');
        expect(slices[2].label).toContain('Goblin');
        for (const slice of slices) {
            expect(slice.trackerDisplay).toMatchObject({
                currentMemo: expect.any(String),
                combatDefeatedUi: expect.any(Array),
            });
            expect(slice.trackerDisplay).toHaveProperty('combatSchedule');
        }
    });

    test('setCombatBatchMode allows toggling mode and disabling prefetch even after count advances', () => {
        const queued = queue('-toggle');
        new GenerationCoordinator(multihog).runOnce();
        const job = multihog.claimNextJob({ kinds: ['narrator'] });
        multihog.database.prepare('UPDATE multihog_generation_jobs SET payload_json = ? WHERE id = ?')
            .run(JSON.stringify({ combatManual: true, combatPrefetch: true }), job.id);
        multihog.database.prepare('UPDATE chat_stream_drafts SET payload_json = ? WHERE draft_id = ?')
            .run(JSON.stringify({ mes: 'Hero.', combatProgress: { count: 2, batchSize: 1, done: false } }), queued.draftId);
        const rev = chats.getLoadIdentity(chat.chatId).revision;
        const autoRes = multihog.setCombatBatchMode(queued.runId, {
            action: 'auto', count: 0, expectedRevision: rev, mutationId: 'toggle-auto-stale-count',
        });
        expect(autoRes.manual).toBe(false);
        const stopPrefetch = multihog.setCombatBatchMode(queued.runId, {
            action: 'manual', count: 0, prefetch: false, expectedRevision: rev, mutationId: 'disable-prefetch',
        });
        expect(stopPrefetch.manual).toBe(true);
        const updatedJob = multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'narrator');
        expect(updatedJob.payload).toMatchObject({ combatManual: true, combatPrefetch: false });
    });

    test('reconcileFinalCombatSlices handles exact match, collapseNewlines, and appended footer', () => {
        const rawSlices = [
            { index: 0, start: 0, end: 10, label: 'Slice 0' },
            { index: 1, start: 12, end: 25, label: 'Slice 1' },
        ];
        const rawMes = 'Hero hits.\n\nGoblin falls.';
        const finalMes = 'Hero hits.\n\nGoblin falls.\n\n(Status: HP 10/10)';
        const reconciled = reconcileFinalCombatSlices(rawSlices, rawMes, finalMes, { replyFormatting: {} });
        expect(reconciled).toEqual([
            { index: 0, start: 0, end: 10, label: 'Slice 0' },
            { index: 1, start: 12, end: finalMes.length, label: 'Slice 1' },
        ]);
        const collapsedRaw = 'Hero hits.\n\n\n\nGoblin falls.';
        const collapsedSlices = [
            { index: 0, start: 0, end: 10, label: 'Slice 0' },
            { index: 1, start: 14, end: collapsedRaw.length, label: 'Slice 1' },
        ];
        const collapsedFinal = 'Hero hits.\n\nGoblin falls.';
        const collapsedOut = reconcileFinalCombatSlices(collapsedSlices, collapsedRaw, collapsedFinal, { replyFormatting: { collapseNewlines: true } });
        expect(collapsedOut[0].end).toBe(10);
        expect(collapsedOut[1].end).toBe(collapsedFinal.length);
    });

    test('combat end slice plus XP award chains variant effects chronologically and rewinds cleanly', async () => {
        const preTurnMemo = [
            '[CHARACTER]', 'Hero: 10/10 HP', 'Level: 1 | XP: 0/300', '[/CHARACTER]',
            '[TIME]', '06:10 AM, Day 0', '[/TIME]',
            '[COMBAT]', 'COMBAT ROUND 1',
            'Initiative/Turn Order: Hero (20) -> Goblin (10)',
            'ENEMIES:', 'Goblin: 3/10 HP',
            '[/COMBAT]',
        ].join('\n');
        multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: 1, mutationId: 'combat-end-xp-memo',
            operations: [{ type: 'set', path: 'currentMemo', value: preTurnMemo }],
        });
        const profile = multihog.saveGenerationProfile({
            name: 'Narrator', provider: 'openrouter', config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'create-profile-end-xp',
        });
        const queued = chats.queueGeneration({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'queue-combat-end-xp', combatPrefetch: true,
            userMessage: { name: 'Player', is_user: true, mes: 'Finish the goblin.' },
            profileId: profile.id,
        });
        new GenerationCoordinator(multihog).runOnce();
        const job = multihog.claimNextJob({ kinds: ['narrator'] });

        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'state-tracker') {
                    yield {
                        type: 'delta',
                        text: [
                            '[TIME]', '06:12 AM, Day 0', '[/TIME]',
                            '[COMBAT]', 'NONE', '[/COMBAT]',
                            '[PATCH]', 'Action: DIFF', 'Entity: PARTY', 'Category: XP', 'Item: Victory', 'Change: +150', '[/PATCH]',
                        ].join('\n'),
                    };
                } else {
                    yield { type: 'delta', text: 'You fell the goblin. [XP:PARTY:150|Victory]\n<end_combat/>\n<choices>Search</choices>' };
                }
            },
        };
        const outcome = await executeNarratorJob({ repository: multihog, chats, lore, job, directories, provider, readSecret });
        const finishedRun = multihog.getGenerationRun(queued.runId);
        const variantId = outcome.variantId || finishedRun.selectedVariantId;
        expect(variantId).toBeTruthy();

        const liveAfter = multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo;
        expect(liveAfter).toContain('06:12 AM');
        expect(liveAfter).toContain('XP: 150/300');
        expect(liveAfter).not.toContain('COMBAT ROUND');

        const effect = readVariantEffect(multihog.database, variantId);
        const memoEffect = effect?.components?.tracker?.fields?.currentMemo;
        expect(memoEffect?.before?.value).toBe(preTurnMemo);
        expect(memoEffect?.after?.value).toBe(liveAfter);

        // Rewinding the turn must succeed with no conflict and restore preTurnMemo exactly.
        const rewound = rewindDerivedTimeline(multihog.database, {
            chatId: chat.chatId, ordinal: 0, now: Date.now(),
        });
        expect(rewound.componentRevisions.tracker).toBeDefined();
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toBe(preTurnMemo);
    });

    test('<retry_turn/> on a player slice returns control immediately without running NPC turns', async () => {
        const memo = [
            '[CHARACTER]', 'Hero: 10/10 HP', '[/CHARACTER]',
            '[COMBAT]', 'COMBAT ROUND 1',
            'Initiative/Turn Order: Hero (20) -> Goblin (10)',
            'ENEMIES:', 'Goblin: 8/8 HP',
            '[/COMBAT]',
        ].join('\n');
        multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: 1, mutationId: 'retry-turn-memo',
            operations: [{ type: 'set', path: 'currentMemo', value: memo }],
        });
        const profile = multihog.saveGenerationProfile({
            name: 'Narrator', provider: 'openrouter', config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'create-profile-retry-turn',
        });
        chats.queueGeneration({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'queue-retry-turn', combatPrefetch: true,
            userMessage: { name: 'Player', is_user: true, mes: 'Throw dagger at goblin 30 ft away.' },
            profileId: profile.id,
        });
        new GenerationCoordinator(multihog).runOnce();
        const job = multihog.claimNextJob({ kinds: ['narrator'] });

        let narratorCalls = 0;
        let seenPrompt = '';
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                } else {
                    narratorCalls++;
                    seenPrompt = request.messages.at(-1).content;
                    yield { type: 'delta', text: 'Out of range — choose another action.\n<retry_turn/>\n<choices>Move closer</choices>' };
                }
            },
        };
        await executeNarratorJob({ repository: multihog, chats, lore, job, directories, provider, readSecret });
        expect(narratorCalls).toBe(1);
        expect(seenPrompt).toContain('<retry_turn/>');
        const finalMes = chats.getChat(chat.chatId).messages.at(-1).mes;
        expect(finalMes).toContain('Out of range');
        expect(finalMes).not.toContain('retry_turn');
        expect(finalMes).toContain('<choices>Move closer</choices>');
        const afterMemo = multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo;
        expect(afterMemo).toContain('COMBAT ROUND 1');
    });

    function finalizeTurn(mes = 'Cormac follows the gravel lip downstream.', suffix = '') {
        const queued = queue(suffix);
        const pre = multihog.claimNextJob();
        multihog.completeJob({ jobId: pre.id, leaseToken: pre.leaseToken });
        new GenerationCoordinator(multihog).runOnce();
        const narrator = multihog.claimNextJob({ kinds: ['narrator'] });
        chats.finalizeGeneration({
            runId: queued.runId, jobId: narrator.id, leaseToken: narrator.leaseToken,
            mutationId: 'finalize-tracker-turn' + suffix,
            payload: { name: 'Narrator', is_user: false, mes },
        });
        return queued;
    }

    test.each([
        ['shared', 'PARTY', 'Shared:'],
        ['split', 'PARTY', 'Split:'],
        ['individual', 'Nimue Mortis', 'Individual:'],
        ['player-only', 'PARTY', 'Player-only:'],
    ])('shows the original reward and %s XP patch instructions', (distribution, entity, rule) => {
        const reward = ' ***(XP:PARTY:50|Diagnosed the wound)***';
        const run = multihog.getGenerationRun(finalizeTurn(reward).runId);
        run.promptSnapshot.components['campaign-config'] = { value: { progressionSettings: { distribution } } };
        const { messages } = composeStateTrackerMessages(multihog, chats, run);
        expect(messages[0].content).toContain(`Entity: ${entity}\nCategory: XP`);
        expect(messages[0].content).toContain(rule);
        expect(messages.at(-1).content).toContain(reward.trim());
    });

    test('composes a tracker prompt from the committed memo and this turn', () => {
        const queued = finalizeTurn();
        const composed = composeStateTrackerMessages(multihog, chats, multihog.getGenerationRun(queued.runId));
        const blob = composed.messages.map(message => message.content).join('\n');
        expect(blob).toContain('Day 1, 06:00');
        expect(blob).toContain('Walk the bank toward the ford.');
        expect(blob).toContain('Cormac follows the gravel lip downstream.');
        expect(blob).toContain('OUTPUT ONLY CHANGED SECTIONS');
        expect(blob).not.toContain(SECRET);
        expect(composed.messages[0].role).toBe('system');
    });

    test.each([
        [true, 'state_tracker', true],
        [true, 'regex', false],
        [false, 'state_tracker', false],
    ])('includes relationship commands according to the queued configuration (%s, %s)', (enabled, mode, expected) => {
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG,
            expectedRevision: 0, mutationId: 'relationship-policy',
            operations: [{ type: 'set', path: 'npcRelationshipBars', value: enabled }] });
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: MULTIHOG_COMPONENTS.GLOBAL_CONFIG,
            expectedRevision: 0, mutationId: 'relationship-preferences',
            operations: [{ type: 'set', path: 'npcRelationshipUpdateMode', value: mode }] });
        const queued = finalizeTurn();
        const composed = composeStateTrackerMessages(multihog, chats, multihog.getGenerationRun(queued.runId));
        expect(composed.relationshipCommands).toBe(expected);
        expect(composed.messages[0].content.includes('## RELATIONSHIP DELTA COMMANDS')).toBe(expected);
        expect(composed.messages[0].content.includes('If only relationships changed, output the [RELATIONS] block by itself.')).toBe(expected);
    });

    test('keeps queued prompt policy while reading newly committed Tracker state', () => {
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG,
            expectedRevision: 0, mutationId: 'original-tracker-policy',
            operations: [{ type: 'set', path: 'systemPromptTemplate', value: 'Original immutable Tracker instruction' }] });
        const queued = finalizeTurn();
        const global = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG);
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG,
            expectedRevision: global.revision, mutationId: 'new-tracker-policy',
            operations: [{ type: 'set', path: 'systemPromptTemplate', value: 'Instruction for future turns only' }] });
        const tracker = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: tracker.revision, mutationId: 'new-committed-state',
            operations: [{ type: 'set', path: 'currentMemo', value: '[TIME]\nDay 1, 07:00\n[/TIME]' }] });
        const composed = composeStateTrackerMessages(multihog, chats, multihog.getGenerationRun(queued.runId));
        expect(composed.messages[0].content).toMatch(/^Original immutable Tracker instruction\n\n/);
        expect(composed.messages[0].content).not.toContain('Instruction for future turns only');
        expect(composed.messages[1].content).toContain('Day 1, 07:00');
        expect(composed.messages[1].content).not.toContain('Day 1, 06:00');
    });

    test('merges changed memo sections after Narrator finalize', async () => {
        const capture = {};
        const queued = finalizeTurn();
        const worker = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret,
            provider: scriptedProvider([
                { type: 'delta', text: '[TIME]\nDay 1, 08:15\n[/TIME]' },
                { type: 'done', finishReason: 'stop' },
            ], capture),
        });
        await worker.waitForIdle();
        const run = multihog.getGenerationRun(queued.runId);
        expect(run.jobs.find(job => job.kind === 'state-tracker')).toMatchObject({ status: 'succeeded' });
        expect(run.jobs.find(job => job.kind === 'lorebook-agent')).toMatchObject({
            required: true, status: 'succeeded', output: expect.objectContaining({ skipped: 'not_due' }),
        });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toContain('Day 1, 08:15');
        expect(JSON.stringify(capture.last.messages)).not.toContain(SECRET);
        expect(capture.last.profile.config.stream).toBe(true);
    });

    test('commits the defeated-combat display archive with its memo and retains it after restart', async () => {
        const queued = finalizeTurn();
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: '[COMBAT]\nCOMBAT ROUND 2\nBandit: 0/18 HP\nStatus: Defeated\nGhoul: 10/20 HP\nStatus: Healthy\n[/COMBAT]' }]) });
        await worker.waitForIdle();
        const job = multihog.getGenerationRun(queued.runId).jobs.find(item => item.kind === 'state-tracker');
        const tracker = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        expect(tracker.value.currentMemo).toContain('Ghoul: 10/20 HP'); expect(tracker.value.currentMemo).not.toContain('Bandit:');
        expect(tracker.value.combatDefeatedUi.map(row => row.name)).toEqual(['Bandit']);
        const other = chats.createChat({ kind: 'character', ownerKey: 'other', name: 'Independent', mutationId: 'other-campaign' });
        expect(multihog.getComponent('campaign', other.chatId, MULTIHOG_COMPONENTS.TRACKER).value).not.toHaveProperty('combatDefeatedUi');
        close(); open();
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER)).toEqual(tracker);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id).status).toBe('succeeded');
        const undone = multihog.changeTrackerHistory({ chatId: chat.chatId, expectedRevision: tracker.revision,
            mutationId: 'combat-undo', token: multihog.listTrackerHistory(chat.chatId).token, action: 'undo' });
        expect(undone.value).not.toHaveProperty('combatDefeatedUi'); expect(undone.value.currentMemo).not.toContain('Ghoul:');
        const redone = multihog.changeTrackerHistory({ chatId: chat.chatId, expectedRevision: undone.revision,
            mutationId: 'combat-redo', token: multihog.listTrackerHistory(chat.chatId).token, action: 'redo' });
        expect(redone.value.combatDefeatedUi).toEqual(tracker.value.combatDefeatedUi); expect(redone.value.currentMemo).toBe(tracker.value.currentMemo);
    });

    test('treats NO_CHANGES_DETECTED as a successful no-op', async () => {
        const queued = finalizeTurn();
        const worker = new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret,
            provider: scriptedProvider([
                { type: 'delta', text: 'NO_CHANGES_DETECTED' },
                { type: 'done', finishReason: 'stop' },
            ]),
        });
        const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            await worker.waitForIdle();
            expect(warning.mock.calls.filter(([message]) => String(message).includes('No valid [TAG]'))).toEqual([]);
        } finally {
            warning.mockRestore();
        }
        expect(multihog.getGenerationRun(queued.runId).jobs.find(job => job.kind === 'state-tracker'))
            .toMatchObject({ status: 'succeeded', output: expect.objectContaining({ changed: false }) });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toContain('Day 1, 06:00');
    });

    test('schedules a committed GM bench tag, rolls at the due minute, and reuses the result on retry and swipe', async () => {
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 0, mutationId: 'disable-unrelated-agents',
            operations: ['routerEnabled', 'mapUpdaterEnabled', 'mapEvolutionEnabled'].map(path => ({ type: 'set', path, value: false })) });
        const writeMemo = (value, mutationId) => multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: 'tracker', mutationId,
            expectedRevision: multihog.getComponent('campaign', chat.chatId, 'tracker').revision,
            operations: [{ type: 'set', path: 'currentMemo', value }],
        });
        writeMemo('[TIME]\nDay 1, 06:00\n[/TIME]\n[PARTY]\nGarrick: 20/20 HP\nLevel: 5 | XP: 6500/14000\nKey Skills: Perception +2\n[/PARTY]', 'seed-party');
        await maintainRecoveryBases(chats);
        const earlyRng = jest.spyOn(Math, 'random').mockReturnValue(0);
        let first;
        try {
            first = finalizeTurn('Garrick heads for the mill. *(Benched: Garrick — scouting the mill | ETA: 2h | DC: 14)*');
        } finally {
            earlyRng.mockRestore();
        }
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value).toHaveProperty('benchTimerIds');
        const work = async text => new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text }]) }).waitForIdle();
        await work('NO_CHANGES_DETECTED');
        const departureRun = multihog.getGenerationRun(first.runId);
        expect(departureRun.promptSnapshot.benchTriggerMode).toBe('tag');
        expect(departureRun.promptSnapshot.benchTool).toBeUndefined();
        expect(departureRun.jobs.find(job => job.kind === 'map-and-relationships')).toMatchObject({ status: 'succeeded', error: null });
        const tracker = multihog.getComponent('campaign', chat.chatId, 'tracker').value;
        const [[memberId, timerId]] = Object.entries(tracker.benchTimerIds);
        expect(tracker.benchEtaByActorId).toEqual({ [memberId]: 480 });
        expect(tracker).not.toHaveProperty('debugBenchEtaByActorId');
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: multihog.getComponent('global', 'current', 'global-config').revision, mutationId: 'show-debug-bench-eta',
            operations: [{ type: 'set', path: 'debugBenchEta', value: true }] });
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.debugBenchEtaByActorId)
            .toEqual({ [memberId]: { returnAt: 420, early: true } });
        expect(multihog.getStoredComponent('campaign', chat.chatId, 'tracker').value).not.toHaveProperty('benchEtaByActorId');
        expect(multihog.getStoredComponent('campaign', chat.chatId, 'tracker').value).not.toHaveProperty('debugBenchEtaByActorId');
        const readTimer = () => multihog.database.prepare('SELECT * FROM multihog_bench_timers WHERE chat_id = ? AND id = ?')
            .get(chat.chatId, timerId);
        expect(readTimer()).toMatchObject({ member_id: memberId, task: 'scouting the mill', benched_at: 360,
            return_at: 420, original_return_at: 480, is_early: 1, dc: 14, modifier: 2, status: 'BENCHED', roll_result_json: null });
        const profileId = multihog.getGenerationRun(first.runId).profile.id;
        const freeze = (mutationId, options = {}) => {
            const identity = chats.getLoadIdentity(chat.chatId);
            const queued = chats.queueGeneration({ chatId: chat.chatId, expectedRevision: identity.revision,
                loadToken: identity.loadToken, mutationId, profileId, userMessage: { name: 'Player', is_user: true, mes: 'I wait.' },
                ...options });
            const pre = multihog.claimNextJob({ kinds: ['pre-prompt-context'] });
            multihog.completeJob({ jobId: pre.id, leaseToken: pre.leaseToken });
            new GenerationCoordinator(multihog).runOnce();
            return multihog.getGenerationRun(queued.runId);
        };
        writeMemo(tracker.currentMemo.replace('06:00', '06:59'), 'one-minute-early');
        const early = freeze('before-return');
        expect(early.promptSnapshot.benchReturns).toBeUndefined();
        expect(early.promptSnapshot.components.tracker.value).not.toHaveProperty('debugBenchEtaByActorId');
        const earlyPrompt = JSON.stringify(composeNarratorMessages(early.promptSnapshot));
        expect(earlyPrompt).toContain('Garrick (Benched — scouting the mill)');
        expect(earlyPrompt).not.toContain('Perception +2');
        expect(earlyPrompt).not.toContain('ETA: 2h');
        expect(readTimer().roll_result_json).toBeNull();
        multihog.abortGeneration(early.id);

        writeMemo(tracker.currentMemo.replace('06:00', '07:00'), 'at-return-minute');
        const due = freeze('due-return');
        const [returnCheck] = due.promptSnapshot.benchReturns;
        const rollResult = JSON.parse(readTimer().roll_result_json);
        const { roll } = rollResult;
        expect(readTimer().status).toBe('PENDING_RESOLUTION');
        expect(returnCheck.text).toContain('TIMING: Returned EARLY (after 1h of an expected 2h).');
        expect(returnCheck.text).toContain(`rolled ${roll} + 2 = ${roll + 2} vs DC 14`);
        expect(composeNarratorMessages(due.promptSnapshot).at(-1)).toMatchObject({ role: 'system', content: expect.stringContaining(returnCheck.text) });
        multihog.abortGeneration(due.id);
        close(); open();
        const retry = freeze('retry-return');
        expect(retry.promptSnapshot.benchReturns).toEqual([returnCheck]);
        const narrator = multihog.claimNextJob({ kinds: ['narrator'] });
        const finalized = chats.finalizeGeneration({ runId: retry.id, jobId: narrator.id, leaseToken: narrator.leaseToken,
            mutationId: 'commit-return', payload: { name: 'Narrator', mes: 'News arrives from the mill.' } });
        await work('NO_CHANGES_DETECTED');
        const expectedReward = { SUCCESS: 750, FAILURE: 187, 'CRITICAL SUCCESS': 1125, 'CRITICAL FAILURE': 0 }[rollResult.tier];
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('XP: ' + (6500 + expectedReward));
        expect(multihog.getGenerationRun(retry.id).jobs.map(({ kind, status, error }) => ({ kind, status, error })))
            .not.toContainEqual(expect.objectContaining({ status: 'waiting_retry' }));
        close();
        fs.writeFileSync(path.join(directories.root, 'user-state.sqlite3'), 'corrupt disposable test database');
        recoverUserStateDatabase(directories);
        open();

        const identity = chats.getLoadIdentity(chat.chatId);
        const branch = chats.branchChat({ sourceChatId: chat.chatId, throughMessageId: finalized.messageId,
            targetChatId: randomUUID(), name: 'Mill branch', expectedRevision: identity.revision, loadToken: identity.loadToken,
            mutationId: 'branch-return' });
        const branchTracker = multihog.getComponent('campaign', branch.chatId, 'tracker').value;
        expect(branchTracker.currentMemo).toContain('XP: ' + (6500 + expectedReward));
        const [[branchMemberId, branchTimerId]] = Object.entries(branchTracker.benchTimerIds);
        expect(branchMemberId).not.toBe(memberId);
        const branchResolution = multihog.database.prepare(`SELECT t.member_id, t.roll_result_json FROM multihog_bench_timers t
            JOIN multihog_bench_returns r ON r.chat_id = t.chat_id AND r.timer_id = t.id
            JOIN multihog_variant_selection s ON s.variant_id = r.variant_id
            WHERE t.chat_id = ? AND t.id = ?`).get(branch.chatId, branchTimerId);
        expect(branchResolution).toEqual({ member_id: branchMemberId, roll_result_json: JSON.stringify(rollResult) });

        const swipe = freeze('swipe-return', { mode: 'swipe', targetMessageId: finalized.messageId });
        expect(swipe.promptSnapshot.benchReturns).toEqual([returnCheck]);
        multihog.abortGeneration(swipe.id);
        const later = freeze('after-return');
        expect(later.promptSnapshot.benchReturns).toBeUndefined();
        expect(JSON.parse(readTimer().roll_result_json)).toEqual(rollResult);
    });

    function claimTracker() {
        const queued = finalizeTurn();
        new GenerationCoordinator(multihog, { chats, lore }).runOnce();
        const job = multihog.claimNextJob({ kinds: ['state-tracker'], leaseMs: 180_000 });
        expect(job).not.toBeNull();
        return { queued, job };
    }

    function setTrackerPaused(paused, mutationId) {
        const global = multihog.getComponent('global', 'current', 'global-config');
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: global.revision, mutationId,
            operations: [{ type: 'set', path: 'paused', value: paused }] });
    }

    describe('automatic spell-slot diffs', () => {
        const memo = '  🐉 Custom notes\r\n\r\n[CHARACTER]\r\nÍgnis (Mage): 20/20 HP\r\n[/CHARACTER]\r\n'
            + '[SPELLS]\r\nLevel 1 (10/10): Shield  \r\n[/SPELLS]\r\n\r\n'
            + '[PARTY]\r\n- Lyra (Bard): 18/18 HP\r\nSpells: Level 1 (10/10): Healing Word\r\n[/PARTY]\r\n  ';
        const command = '[STAT_DIFF]\nScope: PLAYER\nEntity: Ígnis\nCategory: Spells\nItem: Level 1 Slot\nChange: -1\n[/STAT_DIFF]';
        const read = () => multihog.getComponent('campaign', chat.chatId, 'tracker');
        const save = value => multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: read().revision, mutationId: randomUUID(), operations: [{ type: 'set', path: 'currentMemo', value }] });
        const execute = (job, provider = scriptedProvider([{ type: 'delta', text: command }])) =>
            executeStateTrackerJob({ repository: multihog, chats, lore, job, provider, directories, readSecret });
        beforeEach(() => {
            save(memo);
        });

        test('legacy chats ignore the old global PATCH setting', () => {
            const { queued } = claimTracker();
            const run = multihog.getGenerationRun(queued.runId);
            const components = run.promptSnapshot.components;
            delete components['tracker-config'];
            components['global-config'] = { value: { trackerPatchEnabled: true } };
            expect(composeStateTrackerMessages(multihog, chats, run).messages[0].content).not.toContain('PATCHES FOR THIS TURN');
        });

        test('uses the saved PATCH toggle for both the queued prompt and response parser', async () => {
            const setPatchEnabled = (value, expectedRevision) => multihog.commitComponent({
                scope: 'campaign', scopeId: chat.chatId, component: 'tracker-config', expectedRevision, mutationId: randomUUID(),
                operations: [{ type: 'set', path: 'trackerPatchEnabled', value }],
            });
            expect(multihog.getComponent('campaign', chat.chatId, 'tracker-config').value.trackerPatchEnabled).toBe(true);
            setPatchEnabled(false, 1);
            const { queued, job } = claimTracker();
            setPatchEnabled(true, 2);
            const run = multihog.getGenerationRun(queued.runId);
            expect(composeStateTrackerMessages(multihog, chats, run).messages[0].content).not.toContain('PATCHES FOR THIS TURN');
            await expect(execute(job)).rejects.toMatchObject({ code: 'TRACKER_INVALID_OUTPUT' });
            expect(read().value.currentMemo).toBe(memo);
        });

        test('commits PATCH actions alongside a spell spend in the same revision', async () => {
            const original = memo + '\r\n[ABILITIES]\r\nFocus (Gain 1d6; 2/3 per day)\r\n[/ABILITIES]';
            save(original);
            const { job } = claimTracker();
            const text = [
                command.replace('[STAT_DIFF]', '[PATCH]\nAction: DIFF').replace('[/STAT_DIFF]', '[/PATCH]'),
                '[PATCH]\nAction: ADD\nScope: PLAYER\nEntity: Ígnis\nCategory: Abilities\nEntry: Sight (See 60 ft)\n[/PATCH]',
            ].join('\n');
            const prior = read();
            await execute(job, scriptedProvider([{ type: 'delta', text }]));
            expect(read().revision).toBe(prior.revision + 1);
            expect(read().value.currentMemo).toBe(original.replace('10/10): Shield', '9/10): Shield')
                .replace('[ABILITIES]', '[ABILITIES]\r\nSight (See 60 ft)'));
        });

        test('commits exact bytes, re-acknowledges the same write, and spends again for a later reply', async () => {
            const queued = finalizeTurn('Ígnis casts Shield.');
            const run = multihog.getGenerationRun(queued.runId);
            expect(composeStateTrackerMessages(multihog, chats, run).messages[0].content).toContain('[PATCH]');
            new GenerationCoordinator(multihog, { chats, lore }).runOnce();
            const job = multihog.claimNextJob({ kinds: ['state-tracker'] });
            let completion;
            const originalComplete = multihog.completeJob.bind(multihog);
            const spy = jest.spyOn(multihog, 'completeJob').mockImplementation(request => {
                completion = request;
                return originalComplete(request);
            });
            const other = chats.createChat({ kind: 'character', ownerKey: 'other', name: 'Other', mutationId: 'other-campaign' });
            await expect(execute(job, { async *dispatch() {
                multihog.testHooks.afterCommit = () => { throw new Error('lost acknowledgement'); };
                yield { type: 'delta', text: command };
            } })).rejects.toThrow('lost acknowledgement');
            spy.mockRestore();
            close();
            open();
            const written = read();
            expect(written.value.currentMemo).toBe(memo.replace('10/10): Shield', '9/10): Shield'));
            expect(written.value.lastDelta).toContain('9/10');
            expect(multihog.getComponent('campaign', other.chatId, 'tracker').revision).toBe(0);
            expect(multihog.completeJob(completion).jobs.find(row => row.id === job.id).output.statDiffApplied).toBe(1);
            expect(read()).toEqual(written);
            await new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
                provider: scriptedProvider([{ type: 'delta', text: 'NO_CHANGES_DETECTED' }]) }).waitForIdle();
            chat = { ...chat, ...chats.getLoadIdentity(chat.chatId) };
            finalizeTurn('Ígnis casts Shield again.', '-later');
            new GenerationCoordinator(multihog, { chats, lore }).runOnce();
            await execute(multihog.claimNextJob({ kinds: ['state-tracker'] }));
            expect(read().value.currentMemo).toBe(memo.replace('10/10): Shield', '8/10): Shield'));
        });

        test('refuses an expired lease and a distinct job for an already handled reply', async () => {
            const { job } = claimTracker();
            await expect(execute(job, { async *dispatch() {
                multihog.database.prepare('UPDATE multihog_generation_jobs SET lease_expires_at = 0 WHERE id = ?').run(job.id);
                yield { type: 'delta', text: command };
            } })).rejects.toMatchObject({ code: 'GENERATION_JOB_LEASE_CONFLICT' });
            expect(read().value.currentMemo).toBe(memo);
            expect(multihog.claimNextJob({ kinds: ['state-tracker'] })).toBeNull();
            multihog.database.prepare('UPDATE multihog_generation_jobs SET next_attempt_at = 0 WHERE id = ?').run(job.id);
            const retry = multihog.claimNextJob({ kinds: ['state-tracker'] });
            await execute(retry);
            const committed = read();
            const id = randomUUID();
            const leaseToken = randomUUID();
            multihog.database.prepare(`INSERT INTO multihog_generation_jobs(
                id, run_id, chat_id, kind, status, lease_token, lease_expires_at, created_at, updated_at)
                VALUES (?, ?, ?, 'state-tracker', 'running', ?, ?, ?, ?)`)
                .run(id, job.runId, chat.chatId, leaseToken, Date.now() + 60_000, Date.now(), Date.now());
            await expect(execute({ ...job, id, leaseToken })).rejects.toMatchObject({ code: 'TRACKER_STAT_DIFF_CONFLICT', status: 409 });
            expect(read()).toEqual(committed);
        });

        test('surfaces a concurrent hand edit and prevents retry against the refreshed revision', async () => {
            const { job } = claimTracker();
            const handEdit = memo.replace('20/20 HP', '19/20 HP') + '\r\nα Custom annotation';
            const provider = { async *dispatch() {
                save(handEdit);
                yield { type: 'delta', text: command };
            } };
            const error = await execute(job, provider).catch(failure => failure);
            expect(error).toMatchObject({ code: 'TRACKER_STAT_DIFF_CONFLICT', status: 409 });
            multihog.completeJob({ jobId: job.id, leaseToken: job.leaseToken, error: { code: error.code, message: error.message } });
            expect(() => multihog.retryGeneration(job.runId)).toThrow('Review the memo');
            expect(read().value.currentMemo).toBe(handEdit);
        });

        test('retains the inspected revision if the lease expires before the conflict is acknowledged', async () => {
            const { job } = claimTracker();
            const handEdit = memo.replace('10/10): Shield', '7/10): Shield');
            await expect(execute(job, { async *dispatch() {
                save(handEdit);
                multihog.database.prepare('UPDATE multihog_generation_jobs SET lease_expires_at = 0 WHERE id = ?').run(job.id);
                yield { type: 'delta', text: command };
            } })).rejects.toMatchObject({ code: 'GENERATION_JOB_LEASE_CONFLICT' });
            expect(multihog.claimNextJob({ kinds: ['state-tracker'] })).toBeNull();
            multihog.database.prepare('UPDATE multihog_generation_jobs SET next_attempt_at = 0 WHERE id = ?').run(job.id);
            const retry = multihog.claimNextJob({ kinds: ['state-tracker'] });
            const dispatch = jest.fn();
            await expect(execute(retry, { dispatch })).rejects.toMatchObject({ code: 'TRACKER_STAT_DIFF_CONFLICT', status: 409 });
            expect(dispatch).not.toHaveBeenCalled();
            expect(read().value.currentMemo).toBe(handEdit);
        });

        test('preserves a custom tag collision and reports skipped edits outside the memo', async () => {
            const custom = memo + '\r\n[STAT_DIFF]\r\nCustom record  \r\n[/STAT_DIFF]\r\n';
            save(custom);
            const { job } = claimTracker();
            const capture = {};
            const run = await execute(job, scriptedProvider([{ type: 'delta', text: command }], capture));
            expect(capture.last.messages[0].content).not.toContain('PATCHES FOR THIS TURN');
            expect(run.jobs.find(row => row.id === job.id).output.statDiffNotices).toEqual([expect.stringContaining('custom memo field')]);
            expect(read().value.currentMemo).toBe(custom);
        });

        test('preserves a custom PATCH block without interpreting it as an action', async () => {
            const custom = memo + '\r\n[PATCH]\r\nArchived notes\r\n[/PATCH]';
            save(custom);
            const { job } = claimTracker();
            const capture = {};
            await execute(job, scriptedProvider([{ type: 'delta', text: '[PATCH]\nOther notes\n[/PATCH]' }], capture));
            expect(capture.last.messages[0].content).not.toContain('PATCHES FOR THIS TURN');
            expect(read().value.currentMemo).toBe(custom);
        });

        test('commits a diff alongside an ordinary section and keeps relationship commands out of the memo', async () => {
            multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
                expectedRevision: 0, mutationId: 'enable-tracker-relationships',
                operations: [{ type: 'set', path: 'npcRelationshipUpdateMode', value: 'state_tracker' }] });
            multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
                expectedRevision: 0, mutationId: 'tracker-campaign-preferences',
                operations: [{ type: 'set', path: 'npcRelationshipBars', value: true },
                    { type: 'set', path: 'systemPromptTemplate', value: 'Keep my custom tracker instruction. {{modulesText}}' }] });
            const { job } = claimTracker();
            const capture = {};
            const response = command + '\n[RELATIONS]\nfriendship +1 Aster\n[/RELATIONS]\n[TIME]Day 1, 08:15[/TIME]';
            const run = await execute(job, scriptedProvider([{ type: 'delta', text: response }], capture));
            const output = run.jobs.find(row => row.id === job.id).output;
            expect(output).toMatchObject({ statDiffApplied: 1, relationshipCommands: 1 });
            expect(capture.last.messages[0].content).toContain('Keep my custom tracker instruction.');
            expect(read().value.currentMemo).toBe(memo.replace('10/10): Shield', '9/10): Shield')
                + '\n\n[TIME]\nDay 1, 08:15\n[/TIME]');
        });

        test('reports an exhausted pool and rejects malformed envelopes before any write', async () => {
            const exhausted = memo.replace('10/10): Shield', '0/10): Shield');
            save(exhausted);
            const { job } = claimTracker();
            const before = read();
            await expect(execute(job, scriptedProvider([{ type: 'delta', text: command + '\nNO_CHANGES_DETECTED' }])))
                .rejects.toMatchObject({ code: 'TRACKER_INVALID_OUTPUT' });
            expect(read()).toEqual(before);
            const run = await execute(job);
            expect(run.jobs.find(row => row.id === job.id).output.statDiffNotices[0]).toContain('too few available slots');
            expect(read()).toEqual(before);
        });
    });

    for (const [timing, pauseBefore, pauseAfter] of [
        ['before the turn', () => setTrackerPaused(true, 'pause-before-turn'), () => {}],
        ['after the turn', () => {}, () => setTrackerPaused(true, 'pause-after-turn')],
    ]) {
        test(`skips automatic Tracker work when paused ${timing}`, async () => {
            pauseBefore();
            const { queued, job } = claimTracker();
            pauseAfter();
            const before = multihog.getComponent('campaign', chat.chatId, 'tracker');
            const dispatch = jest.fn();
            await executeStateTrackerJob({ repository: multihog, chats, lore, job,
                provider: { dispatch }, directories, readSecret });
            expect(dispatch).not.toHaveBeenCalled();
            expect(multihog.getComponent('campaign', chat.chatId, 'tracker')).toEqual(before);
            expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id))
                .toMatchObject({ status: 'succeeded', output: { skipped: 'paused', changed: false } });
        });
    }

    test('discards an automatic Tracker result if paused while the provider is streaming', async () => {
        const { queued, job } = claimTracker();
        const before = multihog.getComponent('campaign', chat.chatId, 'tracker');
        const provider = { async *dispatch() {
            yield { type: 'delta', text: '[TIME]\nDay 1, 08:15\n[/TIME]' };
            setTrackerPaused(true, 'pause-during-stream');
        } };
        await executeStateTrackerJob({ repository: multihog, chats, lore, job, provider, directories, readSecret });
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker')).toEqual(before);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id))
            .toMatchObject({ status: 'succeeded', output: { skipped: 'paused', changed: false } });
    });

    const restMemo = '[TIME]\nLast Rest: N/A\nCurrent Time: 06:00, Day 2\n[/TIME]';
    async function narrateRest() {
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: 1, mutationId: 'seed-rest',
            operations: [{ type: 'set', path: 'currentMemo', value: restMemo }] });
        const queued = queue();
        new GenerationCoordinator(multihog).runOnce();
        const job = multihog.claimNextJob({ kinds: ['narrator'] });
        const narration = 'The party wakes after eight hours at 14:00.';
        const capture = {};
        await executeNarratorJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'tool_call', name: 'long_rest', id: 'rest', arguments: JSON.stringify({ narration }) }], capture) });
        expect(capture.last.tools.map(tool => tool.function.name)).toContain('long_rest');
        const messages = chats.getChat(chat.chatId).messages;
        expect(messages).toHaveLength(2);
        expect(messages.at(-1).mes).toBe(narration);
        const run = multihog.getGenerationRun(queued.runId);
        expect(run.jobs.find(item => item.kind === 'narrator').output.longRest).toBe(true);
        expect(run.status).toBe('finalized');
        return run;
    }

    test('preparation before tracking belongs to the rest and rewinds across casters', async () => {
        const rest = await narrateRest();
        close();
        open();
        expect(multihog.getPendingLongRest(chat.chatId)?.id).toBe(rest.id);
        const tracker = () => multihog.getComponent('campaign', chat.chatId, 'tracker');
        for (const spell of ['Sleep', 'Shield']) {
            multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
                expectedRevision: tracker().revision, mutationId: 'prepare-' + spell, restRunId: rest.id,
                operations: [{ type: 'set', path: 'currentMemo', value: tracker().value.currentMemo + '\n' + spell },
                    { type: 'set', path: 'lastDelta', value: spell }] });
        }
        const turn = chats.getChat(chat.chatId);
        chats.commitChat({ chatId: chat.chatId, expectedRevision: turn.revision, loadToken: turn.loadToken,
            mutationId: 'rewind-rest', operations: [{ type: 'snapshot.replace', messages: turn.messages.slice(0, -1) }] });
        expect(tracker().value.currentMemo).toBe(restMemo);
        expect(multihog.getPendingLongRest(chat.chatId)).toBeNull();
        expect(tracker().value.lastDelta).toBeUndefined();
    });

    test('rest continuation resumes the original jobs with one tracker and no extra lore turn', async () => {
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: multihog.getComponent('global', 'current', 'global-config').revision, mutationId: 'rest-cadence',
            operations: [{ type: 'set', path: 'routerEnabled', value: true }, { type: 'set', path: 'routerRunEvery', value: 2 }] });
        const rest = await narrateRest();
        const original = kind => rest.jobs.find(item => item.kind === kind).id;
        expect(rest.status).toBe('finalized');
        expect(multihog.claimNextJob({ kinds: ['map-and-relationships', 'state-tracker', 'combat-rng', 'map-updater', 'lorebook-agent'] })).toBeNull();
        const identity = chats.getLoadIdentity(chat.chatId);
        const continuation = chats.queueGeneration({ chatId: chat.chatId, expectedRevision: identity.revision,
            loadToken: identity.loadToken, mutationId: 'rest-resume', profileId: rest.profile.id,
            mode: 'reply', targetMessageId: rest.assistantMessageId, instruction: restContinuation });
        const finish = kind => {
            const next = multihog.claimNextJob({ kinds: [kind] });
            multihog.completeJob({ jobId: next.id, leaseToken: next.leaseToken });
        };
        finish('pre-prompt-context');
        new GenerationCoordinator(multihog).runOnce();
        const narrator = multihog.claimNextJob({ kinds: ['narrator'] });
        const result = chats.finalizeGeneration({ runId: continuation.runId, jobId: narrator.id, leaseToken: narrator.leaseToken,
            mutationId: 'rest-final', payload: { name: 'Narrator', is_user: false, mes: 'Which path do you take?' } });
        expect(result.jobs['state-tracker']).toBe(original('state-tracker'));
        expect(multihog.getPendingLongRest(chat.chatId)).toBeNull();
        const resumed = multihog.getGenerationRun(continuation.runId);
        expect(resumed.promptSnapshot.longRestTool).toBeUndefined();
        const history = JSON.stringify(composeStateTrackerMessages(multihog, chats, resumed).messages);
        expect(history).toContain('The party wakes after eight hours');
        expect(history).toContain('Which path do you take?');
        finish('map-and-relationships');
        finish('keyword-activation');
        finish('state-tracker');
        expect(result.jobs['map-updater']).toBe(original('map-updater'));
        expect(result.jobs['lorebook-agent']).toBe(original('lorebook-agent'));
        for (const kind of ['combat-rng', 'map-updater', 'world-progression', 'map-evolution']) finish(kind);
        const agent = multihog.claimNextJob({ kinds: ['lorebook-agent'] });
        const run = await executeLorebookAgentJob({ repository: multihog, chats, lore, job: agent, directories, readSecret });
        expect(run.jobs.find(item => item.id === agent.id).output).toMatchObject({ skipped: 'not_due', turns: 1 });
    });

    test('resuming permits automatic updates on a new turn', async () => {
        setTrackerPaused(true, 'pause');
        setTrackerPaused(false, 'resume');
        const { queued, job } = claimTracker();
        const capture = {};
        await executeStateTrackerJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: '[TIME]\nDay 1, 08:15\n[/TIME]' }], capture) });
        expect(capture.last.purpose).toBe('state-tracker');
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('08:15');
        expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id))
            .toMatchObject({ status: 'succeeded', output: { changed: true } });
    });

    test('registers the GM bench tool only in tool mode and commits one bench from duplicate calls', async () => {
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'tool-bench-mode',
            operations: [{ type: 'set', path: 'benchTriggerMode', value: 'tool' }] });
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 0, mutationId: 'tool-test-agents',
            operations: ['routerEnabled', 'mapUpdaterEnabled', 'mapEvolutionEnabled'].map(path => ({ type: 'set', path, value: false })) });
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: 1, mutationId: 'seed-tool-party',
            operations: [{ type: 'set', path: 'currentMemo', value: '[TIME]\nDay 1, 06:00\n[/TIME]\n[PARTY]\nGarrick: 20/20 HP\nSera: 20/20 HP\n[/PARTY]' }] });
        const queued = queue();
        let narratorRound = 0;
        const argumentsJson = JSON.stringify({ name: 'Garrick', task: 'scouting the mill', eta_hours: 6, dc: 14 });
        const requests = [];
        await new GenerationCoordinator(multihog, { chats, lore, directories, readSecret, provider: {
            async *dispatch(request) {
                if (request.purpose !== 'narrator') {
                    yield { type: 'delta', text: '[BENCHED PARTY]\n[BENCH] Sera — watching the road\n[/BENCHED PARTY]' };
                } else {
                    requests.push(request);
                    if (narratorRound++ === 0) {
                        for (const id of ['bench-1', 'bench-2']) yield { type: 'tool_call', id, name: 'BenchPartyMember', arguments: argumentsJson };
                    } else {
                        yield { type: 'delta', text: 'Garrick leaves. *(Benched: Sera — watching the road | ETA: 1h | DC: 12)*' };
                    }
                }
                yield { type: 'done' };
            },
        } }).waitForIdle();
        expect(multihog.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(requests[0].tools.map(tool => tool.function.name)).toContain('BenchPartyMember');
        expect(JSON.stringify(requests[0].messages)).not.toContain('ETA: 6h');
        expect(multihog.database.prepare('SELECT member_label, task, original_return_at, dc FROM multihog_bench_timers WHERE chat_id = ?').all(chat.chatId))
            .toEqual([{ member_label: 'Garrick', task: 'scouting the mill', original_return_at: 720, dc: 14 }]);
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toMatch(/\[PARTY\]\s+(?:- )?Sera: 20\/20 HP/);
    });

    function manualRequest(options = { mode: 'direct', instruction: 'Set time to morning.' }) {
        const profile = multihog.saveGenerationProfile({ name: 'Manual Tracker', provider: 'openrouter',
            config: { model: 'manual/model' }, secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: 0, mutationId: 'manual-profile' });
        const identity = chats.getLoadIdentity(chat.chatId);
        return { chatId: chat.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken,
            profileId: profile.id, expectedProfileRevision: profile.revision, mutationId: 'queue-manual', options };
    }

    test('queues one manual task idempotently without creating a chat message or draft', async () => {
        const request = manualRequest();
        const queued = chats.queueTrackerTask(request);
        expect(chats.queueTrackerTask(request)).toEqual(queued);
        expect(chats.getChat(chat.chatId).messages).toHaveLength(0);
        expect(multihog.getGenerationRun(queued.runId)).toMatchObject({ mode: 'manual', draft: null,
            assistantMessageId: null, status: 'streaming' });
        const capture = {};
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: '[TIME]\nDay 1, 09:00\n[/TIME]' }], capture) });
        await worker.waitForIdle();
        expect(multihog.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(capture.last.messages[1].content).toContain('Set time to morning.');
        expect(chats.getChat(chat.chatId)).toMatchObject({ revision: request.expectedRevision, messages: [] });
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).toContain('09:00');
    });

    test('a direct State Tracker task publishes a companion threshold crossing', async () => {
        const tracker = () => multihog.getComponent('campaign', chat.chatId, 'tracker');
        const memo = '[PARTY]\nIlthara (Wizard): 13/13 HP\nLevel: 2 | XP: 295/300\n[/PARTY]';
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: tracker().revision, mutationId: 'seed-companion-xp',
            operations: [{ type: 'set', path: 'currentMemo', value: memo }],
        });
        const queued = chats.queueTrackerTask(manualRequest({ mode: 'direct', instruction: 'Give Ilthara 15 XP.' }));
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: memo.replace('295', '310') }]) });
        await worker.waitForIdle();
        const levelUp = { label: 'Ilthara (Wizard)', currentXp: 310, previousLevel: 2, newLevel: 3, trackerRunId: queued.runId };
        const run = multihog.getGenerationRun(queued.runId);
        expect(run.status).toBe('finalized');
        expect(run.jobs.find(job => job.kind === 'state-tracker')?.output).toMatchObject({ levelUp: true, levelUpTrigger: levelUp });
        expect(tracker().value.progressionQueue).toMatchObject([levelUp]);
    });

    test.each([
        { mode: 'direct', priorXp: '', expectedXp: 'Level: 4 | XP: 0/3,000' },
        { mode: 'direct', priorXp: 'Level: 3 | XP: 2,700/6,500', expectedXp: 'Level: 4 | XP: 0/3,000', legacyInput: true },
        { mode: 'update', priorXp: 'Level: 3 | XP: 2,700/6,500', expectedXp: 'Level: 3 | XP: 2,700/6,500' },
        { mode: 'audit', priorXp: 'Level: 3 | XP: 2,700/6,500', expectedXp: 'Level: 3 | XP: 2,700/6,500' },
    ])('applies the player XP policy for $mode with prior XP "$priorXp"', async ({ mode, priorXp, expectedXp, legacyInput }) => {
        const tracker = () => multihog.getComponent('campaign', chat.chatId, 'tracker');
        const sheet = `[CHARACTER]\nAster: 12/12 HP\n${priorXp ? priorXp + '\n' : ''}Status: Healthy\n[/CHARACTER]`;
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: tracker().revision, mutationId: 'seed-xp',
            operations: [{ type: 'set', path: 'currentMemo', value: `${tracker().value.currentMemo}\n\n${sheet}` }],
        });
        const options = mode === 'direct' ? { mode, instruction: 'Set my level to 4 and XP to 0/3,000.' } : { mode };
        const queued = chats.queueTrackerTask(manualRequest(options));
        const capture = {};
        const tag = legacyInput ? 'XP' : 'CHARACTER';
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: `[${tag}]\nLevel: 4 | XP: 0/3,000\n[/${tag}]` }], capture) });
        await worker.waitForIdle();
        const system = capture.last.messages[0].content;
        expect(system.includes('add or revise the progression line in [CHARACTER]')).toBe(mode === 'direct');
        expect(system.includes(formatXpTablePromptBlock())).toBe(mode === 'direct');
        expect(system.includes('Level: 5 | XP: 6,500/14,000')).toBe(mode === 'direct');
        expect(multihog.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(tracker().value.currentMemo).not.toContain('[XP]');
        expect(tracker().value.currentMemo).toContain(`[CHARACTER]\nAster: 12/12 HP\n${expectedXp}\nStatus: Healthy\n[/CHARACTER]`);
        expect(tracker().value.progressionQueue || []).toEqual([]);
    });

    test('stock creation honors edited system, preamble and suffix without restoring automatic guidance', async () => {
        const config = multihog.getComponent('campaign', chat.chatId, 'campaign-config');
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: config.revision, mutationId: 'edit-stock-creation',
            operations: Object.entries({ stockCreationSystemPrompt: 'Use plain text', stockCreationPreamble: 'Before creation',
                stockCreationSuffix: 'After creation', stockCreationIncludeDocuments: false, economyAnchor: 'Local prices' })
                .map(([path, value]) => ({ type: 'set', path, value })),
        });
        chats.queueTrackerTask(manualRequest({ mode: 'character-setup', instruction: 'Invent a sailor.', systemPromptMode: 'modules_only' }));
        const capture = {};
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: '[CHARACTER]\nAster, sailor\n[/CHARACTER]' }], capture) });
        await worker.waitForIdle();
        expect(capture.last.messages[0].content).toBe('Use plain text');
        expect(capture.last.messages[1].content).toMatch(/^Before creation[\s\S]*Invent a sailor.[\s\S]*After creation$/);
        expect(capture.last.messages[1].content).not.toMatch(/cumulative XP|PRICING RULE/);
    });

    test('custom character setup sends authored formats without stock progression or pricing instructions', async () => {
        const config = multihog.getComponent('campaign', chat.chatId, 'campaign-config');
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: config.revision, mutationId: 'custom-creation',
            operations: Object.entries({ customCreationEnabled: true, creationSystemPrompt: 'FORMAT {{customModules}}',
                stockPrompts: { character: 'Name and occupation' }, modules: { character: true, xp: true, party: true },
                economyAnchor: 'Local prices', userPromptSuffix: 'Tracker suffix' }).map(([path, value]) => ({ type: 'set', path, value })),
        });
        multihog.commitCustomModules({ chatId: chat.chatId, expectedChatRevision: chat.revision,
            expectedGlobalRevision: multihog.getComponent('global', 'current', 'global-config').revision,
            expectedCampaignRevision: multihog.getComponent('campaign', chat.chatId, 'campaign-config').revision,
            mutationId: 'creation-module', operations: [{ type: 'create', scope: 'chat', enabled: true,
                field: { tag: 'VOYAGES', label: 'Voyages', icon: 'V', prompt: 'List voyages', template: 'Port | Year' } }] });
        const queued = chats.queueTrackerTask(manualRequest({ mode: 'character-setup', instruction: 'Invent a sailor.', systemPromptMode: 'modules_only' }));
        const capture = {};
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: '[CHARACTER]\nAster, sailor\n[/CHARACTER]' }], capture) });
        await worker.waitForIdle();
        expect(capture.last.messages[0].content).toContain('FORMAT [CHARACTER] Name and occupation');
        expect(capture.last.messages[0].content).toContain('[VOYAGES] List voyages\nPort | Year');
        expect(capture.last.messages[1].content).toContain('Invent a sailor.');
        expect(capture.last.messages.map(m => m.content).join('\n')).not.toMatch(/cumulative XP|D&D|Tracker suffix|PRICING RULE|PARTY_XP_TABLE/i);
        expect(multihog.getGenerationRun(queued.runId).status).toBe('finalized');
    });

    test.each([1, 0])('preserves character setup after deleting turns and retaining %i messages', async keepCount => {
        const greeted = chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'native-greeting',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: 'Welcome.' } }],
        });
        const request = manualRequest({ mode: 'character-setup', instruction: 'Create a character named Aster.', systemPromptMode: 'modules_only' });
        const setup = chats.queueTrackerTask(request);
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: '[CHARACTER]\nAster: 10/10 HP\n[/CHARACTER]' }]) });
        await worker.waitForIdle();
        expect(multihog.getGenerationRun(setup.runId)).toMatchObject({ status: 'finalized', selectedVariantId: null });
        expect(chats.getChat(chat.chatId)).toMatchObject({ revision: greeted.revision, messages: [expect.objectContaining({ mes: 'Welcome.' })] });
        const initial = multihog.getComponent('campaign', chat.chatId, 'tracker');
        expect(initial.value.currentMemo).toContain('Aster: 10/10 HP');
        expect(multihog.listEvents({ chatId: chat.chatId }).filter(event => event.type === 'character:setup')).toEqual([
            expect.objectContaining({ generationId: setup.runId, messageId: null, variantId: null,
                componentRevisions: expect.objectContaining({ tracker: initial.revision }) }),
        ]);
        const playerCard = { name: 'Aster', bio: 'A traveler.' };
        const savedCard = multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: 'tracker', expectedRevision: initial.revision,
            mutationId: 'setup-player-card', operations: [{ type: 'set', path: 'playerCharacter', value: playerCard }],
        });

        const adventure = chats.commitChat({
            chatId: chat.chatId, expectedRevision: greeted.revision, loadToken: greeted.loadToken, mutationId: 'first-adventure',
            operations: [{ type: 'message.append', payload: { name: 'Narrator', mes: 'Aster is wounded.' } }],
        });
        const [greeting, reply] = chats.getChat(chat.chatId).messages;
        const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: reply.message_id }).selectedVariantId;
        multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: 'tracker', expectedRevision: savedCard.revision, variantId,
            mutationId: 'adventure-damage', operations: [{ type: 'set', path: 'currentMemo', value: initial.value.currentMemo.replace('10/10 HP', '7/10 HP') }],
        });
        const kept = [greeting].slice(0, keepCount);
        chats.commitChat({
            chatId: chat.chatId, expectedRevision: adventure.revision, loadToken: adventure.loadToken, mutationId: 'rewind-adventure',
            operations: [{ type: 'snapshot.replace', messages: kept, allowClear: keepCount === 0 }],
        });
        expect(chats.getChat(chat.chatId).messages).toEqual(kept);
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value).toMatchObject({
            currentMemo: initial.value.currentMemo, playerCharacter: playerCard,
        });
    });

    test('freezes committed prompts and profile choices across restart', async () => {
        const request = manualRequest();
        const queued = chats.queueTrackerTask(request);
        const frozen = multihog.getGenerationRun(queued.runId).promptSnapshot.manualPlan.system;
        multihog.saveGenerationProfile({ id: request.profileId, name: 'Changed', provider: 'openrouter',
            config: { model: 'changed/model' }, secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: request.expectedProfileRevision, mutationId: 'change-manual-profile' });
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'change-manual-system',
            operations: [{ type: 'set', path: 'systemPromptTemplate', value: 'New prompt for the next task.' }] });
        close(); open();
        const capture = {};
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: 'NO_CHANGES_DETECTED' }], capture) });
        await worker.waitForIdle();
        expect(capture.last.profile.config.model).toBe('manual/model');
        expect(capture.last.messages[0].content).toBe(frozen);
        expect(multihog.getGenerationRun(queued.runId).status).toBe('finalized');
    });

    test('manual updates freeze verified bounded prior memo history', async () => {
        let revision = multihog.getComponent('campaign', chat.chatId, 'tracker').revision;
        for (const memo of ['[TIME]\nHistorical dawn\n[/TIME]', '[TIME]\nCurrent morning\n[/TIME]']) {
            const result = multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
                expectedRevision: revision, mutationId: `memo-${revision}`,
                operations: [{ type: 'set', path: 'currentMemo', value: memo }] });
            revision = result.revision;
        }
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 0, mutationId: 'prior-memo-count',
            operations: [{ type: 'set', path: 'trackerHistoryCount', value: 2 }] });
        const queued = chats.queueTrackerTask(manualRequest({ mode: 'update' }));
        expect(multihog.getGenerationRun(queued.runId).promptSnapshot.manualPlan.priorMemos)
            .toEqual(['[TIME]\nHistorical dawn\n[/TIME]']);
        const capture = {};
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: 'NO_CHANGES_DETECTED' }], capture) });
        await worker.waitForIdle();
        expect(capture.last.messages[1].content).toContain('TRACKER STATE -1\n[TIME]\nHistorical dawn');
        expect(capture.last.messages[1].content).toContain('Current morning');
    });

    test('corrupt history cannot become a manual prompt or partially queued job', () => {
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: multihog.getComponent('campaign', chat.chatId, 'tracker').revision, mutationId: 'history-before-corruption',
            operations: [{ type: 'set', path: 'currentMemo', value: '[TIME]\nMorning\n[/TIME]' }] });
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 0, mutationId: 'corrupt-history-count',
            operations: [{ type: 'set', path: 'trackerHistoryCount', value: 2 }] });
        multihog.database.prepare('UPDATE history_blobs SET compressed_payload = ?').run(Buffer.from('corrupt'));
        expect(() => chats.queueTrackerTask(manualRequest({ mode: 'update' }))).toThrow('history failed integrity');
        expect(multihog.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });

    test('a full audit processes immutable chunks chronologically from the last acknowledged memo', async () => {
        const seeded = chats.commitChat({ chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'audit-story', operations: Array.from({ length: 4 }, (_, i) => ({ type: 'message.append',
                payload: { is_user: i % 2 === 0, mes: `Record ${i}: ${'narrative '.repeat(600)}` } })) });
        chat = { ...chat, revision: seeded.revision, loadToken: seeded.loadToken };
        multihog.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 0, mutationId: 'audit-budget', operations: [{ type: 'set', path: 'fullAuditMaxTokens', value: 4000 }] });
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'audit-template', operations: [{ type: 'set', path: 'systemPromptTemplate', value: 'Audit carefully.' }] });
        const queued = chats.queueTrackerTask(manualRequest({ mode: 'audit' }));
        expect(queued.chunks).toBeGreaterThan(1);
        let chunk = 0;
        const requests = [];
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: { async *dispatch(request) {
                requests.push(request.messages[1].content);
                chunk++;
                yield { type: 'delta', text: `[TIME]\nAudited chunk ${chunk}\n[/TIME]` };
            } } });
        await worker.waitForIdle({ maxIterations: 100 });
        expect(chunk).toBe(queued.chunks);
        expect(requests[1]).toContain('Audited chunk 1');
        expect(multihog.getGenerationRun(queued.runId).status).toBe('finalized');
        expect(chats.getChat(chat.chatId).messages).toHaveLength(4);
    });

    test('manual failures without an assistant variant remain required barriers, not discarded Narrator failures', () => {
        const queued = chats.queueTrackerTask(manualRequest());
        const job = multihog.claimNextJob({ kinds: ['state-tracker'] });
        multihog.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
            error: { code: 'MANUAL_FAILED', message: 'Please retry.' } });
        multihog.database.prepare('UPDATE multihog_generation_jobs SET status = \'failed\', attempt_count = 4 WHERE id = ?').run(job.id);
        multihog.database.prepare('UPDATE multihog_generation_runs SET status = \'barrier_failed\' WHERE id = ?').run(queued.runId);
        const identity = chats.getLoadIdentity(chat.chatId);
        expect(() => chats.queueGeneration({ chatId: chat.chatId, expectedRevision: identity.revision,
            loadToken: identity.loadToken, mutationId: 'blocked-after-manual', userMessage: { is_user: true, mes: 'Continue' } }))
            .toThrow('Required post-turn work failed');
        const retried = multihog.retryGeneration(queued.runId, { expectedRevision: identity.revision, mutationId: 'retry-manual' });
        expect(retried.run.status).toBe('streaming');
    });

    test('deadline, archive and delta changes commit with a manual no-change result', async () => {
        const quests = [{ id: 'deadline', title: 'Deliver before dawn', status: 'active', auto_fail: true,
            accepted_time: 'Day 1, 01:00', deadline_time: 'Day 1, 05:00', objectives: [] }];
        const memo = `[TIME]\nDay 1, 06:00\n[/TIME]\n[QUESTS]\n${JSON.stringify(quests)}\n[/QUESTS]`;
        multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker',
            expectedRevision: 1, mutationId: 'seed-expired-quest', operations: [
                { type: 'set', path: 'currentMemo', value: memo }, { type: 'set', path: 'quests', value: quests },
            ] });
        const queued = chats.queueTrackerTask(manualRequest());
        const capture = {};
        const worker = new GenerationCoordinator(multihog, { chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: 'NO_CHANGES_DETECTED' }], capture) });
        await worker.waitForIdle();
        expect(capture.last.messages[1].content).not.toContain('Deliver before dawn');
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value).toMatchObject({
            quests: [{ ...quests[0], status: 'failed' }], lastDelta: expect.stringContaining('delta-removed'),
        });
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo).not.toContain('[QUESTS]');
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').value).not.toHaveProperty('historyIndex');
        expect(multihog.getGenerationRun(queued.runId).status).toBe('finalized');
    });

    test('invalid manual output fails rather than acknowledging an empty or malformed response', async () => {
        chats.queueTrackerTask(manualRequest());
        const job = multihog.claimNextJob({ kinds: ['state-tracker'] });
        await expect(executeStateTrackerJob({ repository: multihog, chats, lore, job, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: 'Here is a summary, without any memo.' }]) }))
            .rejects.toMatchObject({ code: 'TRACKER_INVALID_OUTPUT' });
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker').revision).toBe(1);
    });

    test('manual tasks bound to a selected swipe can stop without undoing acknowledged chunks', () => {
        const turn = finalizeTurn();
        const prior = multihog.getGenerationRun(turn.runId);
        // This fixture isolates the manual task from the preceding completed turn barrier.
        multihog.database.prepare('UPDATE multihog_generation_jobs SET status = \'succeeded\' WHERE run_id = ?').run(turn.runId);
        multihog.database.prepare('UPDATE multihog_generation_runs SET status = \'finalized\' WHERE id = ?').run(turn.runId);
        const queued = chats.queueTrackerTask(manualRequest());
        expect(multihog.getGenerationRun(queued.runId).selectedVariantId).toBe(prior.selectedVariantId);
        const before = multihog.getComponent('campaign', chat.chatId, 'tracker');
        const result = multihog.abortGeneration(queued.runId, { expectedRevision: queued.revision, mutationId: 'stop-manual' });
        expect(result.run.status).toBe('aborted');
        expect(multihog.getComponent('campaign', chat.chatId, 'tracker')).toEqual(before);
        expect(chats.getChat(chat.chatId).messages).toHaveLength(2);
    });

    test('rejects raw prompt overrides, stale profiles and missing chat load tokens', () => {
        const request = manualRequest();
        expect(() => chats.queueTrackerTask({ ...request, options: { systemPrompt: 'Browser override' } })).toThrow('Invalid manual Tracker options');
        expect(() => chats.queueTrackerTask({ ...request, expectedProfileRevision: 900 })).toThrow('profile changed');
        expect(() => chats.queueTrackerTask({ ...request, loadToken: null })).toThrow();
        expect(multihog.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs').get().n).toBe(0);
    });

    test('cannot overwrite a memo edited while the provider was running', async () => {
        const { queued, job } = claimTracker();
        const provider = { async *dispatch() {
            const live = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
            multihog.commitComponent({ scope: 'campaign', scopeId: chat.chatId,
                component: MULTIHOG_COMPONENTS.TRACKER, expectedRevision: live.revision,
                mutationId: 'concurrent-hand-edit',
                operations: [{ type: 'set', path: 'currentMemo', value: '[TIME]\nHand edit must survive\n[/TIME]' }] });
            yield { type: 'delta', text: '[TIME]\nDay 1, 09:00\n[/TIME]' };
        } };
        await expect(executeStateTrackerJob({ repository: multihog, chats, lore, job, provider,
            directories, readSecret })).rejects.toMatchObject({ code: 'TRACKER_STAT_DIFF_CONFLICT', status: 409 });
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo)
            .toContain('Hand edit must survive');
        expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id).status).toBe('running');
    });

    test('rolls back memo, history and job acknowledgement together before commit', async () => {
        const { queued, job } = claimTracker();
        const before = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        const history = multihog.listTrackerHistory(chat.chatId);
        const events = multihog.listEvents();
        multihog.testHooks.beforeCommit = () => { throw new Error('injected atomic completion failure'); };
        await expect(executeStateTrackerJob({ repository: multihog, chats, lore, job,
            provider: scriptedProvider([{ type: 'delta', text: '[TIME]\nDay 1, 09:00\n[/TIME]\n[COMBAT]\nBandit: 0/18 HP\nStatus: Defeated\n[/COMBAT]' }]),
            directories, readSecret })).rejects.toThrow('injected atomic completion failure');
        delete multihog.testHooks.beforeCommit;
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER)).toEqual(before);
        expect(multihog.listTrackerHistory(chat.chatId)).toEqual(history);
        expect(multihog.listEvents()).toEqual(events);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id).status).toBe('running');
    });

    test('one invalid owning-field write rolls back every component and job status', () => {
        const { queued, job } = claimTracker();
        const before = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        expect(() => multihog.completeJob({ jobId: job.id, leaseToken: job.leaseToken, output: { changed: true },
            componentWrites: [
                { component: 'tracker', expectedRevision: before.revision,
                    operations: [{ type: 'set', path: 'currentMemo', value: 'must roll back' }] },
                { component: 'map', expectedRevision: 0,
                    operations: [{ type: 'set', path: 'currentMemo', value: 'wrong owner' }] },
            ] })).toThrow('does not own currentMemo');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER)).toEqual(before);
        expect(multihog.getGenerationRun(queued.runId).jobs.find(item => item.id === job.id).status).toBe('running');
    });

    test('an interrupted acknowledgement retries the same committed result without rewriting state', () => {
        const { queued, job } = claimTracker();
        const before = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        const request = { jobId: job.id, leaseToken: job.leaseToken, output: { changed: true },
            componentWrites: [{ component: 'tracker', expectedRevision: before.revision,
                operations: [{ type: 'set', path: 'currentMemo', value: '[TIME]\nDay 1, 09:00\n[/TIME]' }] }] };
        multihog.testHooks.afterCommit = () => { throw new Error('acknowledgement interrupted'); };
        expect(() => multihog.completeJob(request)).toThrow('acknowledgement interrupted');
        delete multihog.testHooks.afterCommit;
        const committed = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        const history = multihog.listTrackerHistory(chat.chatId);
        const retried = multihog.completeJob(request);
        expect(retried.id).toBe(queued.runId);
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER)).toEqual(committed);
        expect(multihog.listTrackerHistory(chat.chatId)).toEqual(history);
        expect(retried.jobs.find(item => item.id === job.id)).toMatchObject({ status: 'succeeded',
            output: { changed: true, componentRevisions: { tracker: before.revision + 1 } } });
    });

    test('includes persisted economyAnchor when direct prompting the State Tracker and omits it when unset', async () => {
        const queuedWithout = chats.queueTrackerTask(manualRequest({ mode: 'direct', instruction: 'Add 5 silver to inventory.' }));
        const captureWithout = {};
        await new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: 'NO_CHANGES_DETECTED' }], captureWithout),
        }).waitForIdle();
        expect(multihog.getGenerationRun(queuedWithout.runId).status).toBe('finalized');
        expect(captureWithout.last.messages[1].content).not.toContain('## ECONOMY ANCHOR');

        const anchor = 'Currency: 1 Gold Crown ≈ $100 USD (10 Silver = 1 Crown)\nBenchmarks: Meal 2 Silver | Labor 1 Crown/day | Sword 15 Crowns | Cottage 500 Crowns\nTrade Rule: Scale prices proportionally.';
        const cfgRev = multihog.getComponent('campaign', chat.chatId, 'campaign-config').revision;
        multihog.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: 'campaign-config',
            expectedRevision: cfgRev,
            mutationId: 'seed-direct-economy-anchor',
            operations: [{ type: 'set', path: 'economyAnchor', value: anchor }],
        });

        const queuedWith = chats.queueTrackerTask({
            ...manualRequest({ mode: 'direct', instruction: 'Price the salvaged spyglass.' }),
            mutationId: 'manual-direct-with-economy',
        });
        const captureWith = {};
        await new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: 'NO_CHANGES_DETECTED' }], captureWith),
        }).waitForIdle();
        expect(multihog.getGenerationRun(queuedWith.runId).status).toBe('finalized');
        expect(captureWith.last.messages[1].content).toContain('## ECONOMY ANCHOR');
        expect(captureWith.last.messages[1].content).toContain('1 Gold Crown ≈ $100 USD');
        expect(captureWith.last.messages[1].content).toContain('Price the salvaged spyglass.');
    });

    test('applies standalone PATCH diffs on an opted-in direct prompt without a committed turn', async () => {
        const memo = [
            '[CHARACTER]',
            'Ignis (Fire Wizard): 12/12 HP',
            'Status: (+) Mage Armor (+3 AC, 7h 47m), (+) Bardic Inspiration (+1d6 to one attack roll, 10m)',
            '[/CHARACTER]',
            '[SPELLS]',
            'Cantrips: Fire Bolt',
            'Level 1 (2/3): Shield, Magic Missile',
            '[/SPELLS]',
        ].join('\n');
        const trackerRev = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).revision;
        multihog.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: trackerRev,
            mutationId: 'seed-direct-patch-memo',
            operations: [{ type: 'set', path: 'currentMemo', value: memo }],
        });
        const queued = chats.queueTrackerTask({
            ...manualRequest({ mode: 'direct', instruction: 'Remove Bardic Inspiration and spend a Level 1 slot.', usePatches: true }),
            mutationId: 'manual-direct-with-patches',
        });
        const patchResponse = [
            '[PATCH]',
            'Action: REMOVE',
            'Entity: Ignis',
            'Category: Status',
            'Old: (+) Bardic Inspiration (+1d6 to one attack roll, 10m)',
            '[/PATCH]',
            '[PATCH]',
            'Action: DIFF',
            'Entity: Ignis',
            'Category: Spells',
            'Item: Level 1 Slot',
            'Change: -1',
            '[/PATCH]',
        ].join('\n');
        const capture = {};
        await new GenerationCoordinator(multihog, {
            chats, lore, directories, readSecret,
            provider: scriptedProvider([{ type: 'delta', text: patchResponse }], capture),
        }).waitForIdle();
        const run = multihog.getGenerationRun(queued.runId);
        expect(run.status).toBe('finalized');
        expect(run.jobs.find(job => job.kind === 'state-tracker')?.output).toMatchObject({
            changed: true,
            statDiffApplied: 2,
            statDiffNotices: [],
        });
        expect(capture.last.messages[0].content).toContain('PATCHES FOR THIS TURN');
        const updatedMemo = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo;
        expect(updatedMemo).toContain('Status: (+) Mage Armor (+3 AC, 7h 47m)\n');
        expect(updatedMemo).not.toContain('Bardic Inspiration');
        expect(updatedMemo).toContain('Level 1 (1/3): Shield, Magic Missile');
    });

    test('State Tracker applies each campaign setup instead of global customFields', () => {
        const fieldId = '8f65d037-a8de-40e0-b8d0-062be41f7b5d';
        const definition = {
            id: fieldId, tag: 'SANITY', label: 'Sanity', icon: 'S', scope: 'chat',
            format: 'SANITY: 100/100', prompt: 'Track sanity loss.',
        };
        const run = multihog.getGenerationRun(finalizeTurn().runId);
        run.promptSnapshot.components['global-config'] = {
            value: {
                trackerModuleDatabase: [definition],
                customFields: [{ ...definition, enabled: true }],
            },
        };
        run.promptSnapshot.components['campaign-config'] = {
            value: {
                setup: { version: 4, customFieldStates: { SANITY: false }, gameSystemStates: {}, syspromptSnippetStates: {} },
            },
        };
        const composedOff = composeStateTrackerMessages(multihog, chats, run);
        expect(composedOff.settings.customFields.find(item => item.tag === 'SANITY')?.enabled).toBe(false);
        expect(composedOff.messages[0].content).not.toContain('Track sanity loss.');

        run.promptSnapshot.components['campaign-config'] = {
            value: {
                setup: { version: 4, customFieldStates: { SANITY: true }, gameSystemStates: {}, syspromptSnippetStates: {} },
            },
        };
        const composedOn = composeStateTrackerMessages(multihog, chats, run);
        expect(composedOn.settings.customFields.find(item => item.tag === 'SANITY')?.enabled).toBe(true);
        expect(composedOn.messages[0].content).toContain('Track sanity loss.');
    });
});
