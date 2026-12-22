import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { MULTIHOG_COMPONENTS } from '../public/scripts/multihog/schema-registry.js';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { recordComponentEffect } from '../src/multihog/variant-effects.js';

const hash = text => crypto.createHash('sha256').update(text).digest('hex');

function makeDirectories() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-combat-retry-'));
    const directories = {
        root,
        chats: path.join(root, 'chats'),
        groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'),
        worlds: path.join(root, 'worlds'),
    };
    for (const directory of Object.values(directories).slice(1)) fs.mkdirSync(directory, { recursive: true });
    return directories;
}

const COMBAT_MEMO_R1 = '[CHARACTER]\nHero — HP: 20/20\n[/CHARACTER]\n[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Hero (18) -> Goblin (12)\nGoblin — HP: 7/7\n[/COMBAT]';
const COMBAT_MEMO_R2 = '[CHARACTER]\nHero — HP: 14/20\n[/CHARACTER]\n[COMBAT]\nCOMBAT ROUND 2\nInitiative/Turn Order: Hero (18) -> Goblin (12)\nGoblin — HP: 3/7\n[/COMBAT]';
const COMBAT_MEMO_R3 = '[CHARACTER]\nHero — HP: 9/20\n[/CHARACTER]\n[COMBAT]\nCOMBAT ROUND 3\nInitiative/Turn Order: Hero (18) -> Goblin (12)\nGoblin — HP: 1/7\n[/COMBAT]';
const NON_COMBAT_MEMO = '[CHARACTER]\nHero — HP: 20/20\n[/CHARACTER]';

function makeSchedule(encounterId, startMessageId, actors = [
    { id: '0-0', name: 'Hero', role: 'player', total: 18 },
    { id: '1-0', name: 'Goblin', role: 'enemies', total: 12 },
]) {
    return { encounterId, startMessageId, entries: [], actors };
}

describe('retryCombat', () => {
    let directories;
    let app;
    let chats;
    let lorebooks;
    let multihog;
    let chat;
    let profile;

    beforeEach(() => {
        directories = makeDirectories();
        app = new AppStateRepository(directories.root);
        chats = new ChatStateRepository(directories, { reconcileProjections: false });
        lorebooks = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        chat = chats.createChat({
            kind: 'character', ownerKey: 'hero', name: 'Dungeon', messages: [], mutationId: 'create-chat',
        });
        multihog = new MultihogRepository(directories.root);
        profile = multihog.saveGenerationProfile({
            name: 'Narrator', provider: 'openrouter', config: { model: 'fixture/model' },
            secretRefs: {}, expectedRevision: 0, mutationId: 'save-profile',
        });
    });

    afterEach(() => {
        multihog?.close();
        lorebooks?.close();
        chats?.close();
        app?.close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    function appendMessage({ isUser, mes, messageId = crypto.randomUUID(), variantId = null }) {
        const res = chats.commitChat({
            chatId: chat.chatId,
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            mutationId: `append:${messageId}`,
            operations: [{
                type: 'message.append',
                messageId,
                payload: {
                    name: isUser ? 'Hero' : 'GM',
                    is_user: isUser,
                    is_system: false,
                    mes,
                },
            }],
        });
        chat = { ...chat, revision: res.revision, loadToken: res.loadToken };
        let resolvedVariantId = variantId;
        if (!isUser) {
            const existing = chats.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?').get(messageId);
            resolvedVariantId = existing?.variant_id || null;
        }
        return { messageId, variantId: resolvedVariantId };
    }

    function insertRun({
        id = crypto.randomUUID(),
        assistantMessageId,
        selectedVariantId = null,
        status = 'finalized',
        draftId = null,
        createdAt = Date.now(),
    }) {
        const profileJson = JSON.stringify(profile);
        const promptJson = JSON.stringify({ mode: 'append' });
        if (draftId) {
            chats.database.prepare(`INSERT INTO chat_stream_drafts(
                draft_id, chat_id, message_id, mode, base_chat_revision, draft_revision, payload_json, updated_at
            ) VALUES (?, ?, ?, 'append', ?, 1, ?, ?)`).run(
                draftId, chat.chatId, assistantMessageId, chat.revision,
                JSON.stringify({ mes: 'Goblin lunges!', combatProgress: { count: 1, batchSize: 1, done: false } }),
                createdAt,
            );
        }
        chats.database.prepare(`INSERT INTO multihog_generation_runs(
            id, chat_id, user_message_id, assistant_message_id, selected_variant_id, draft_id,
            status, profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)`).run(
            id, chat.chatId, assistantMessageId, selectedVariantId, draftId,
            status, profileJson, promptJson, `mut:${id}`, createdAt, createdAt,
        );
        return id;
    }

    function insertToolCall({ runId, callId, ordinal, name, effects = null }) {
        const callJson = JSON.stringify({ id: callId, name, arguments: '{}' });
        const resultJson = JSON.stringify('ok');
        const effectJson = effects ? JSON.stringify(effects) : '';
        chats.database.prepare(`INSERT INTO multihog_narrator_tools(
            run_id, call_id, ordinal, call_json, call_checksum, result_json, result_checksum,
            effects, effects_checksum, effects_bytes, committed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            runId, callId, ordinal, callJson, hash(callJson), resultJson, hash(resultJson),
            effects ? zlib.gzipSync(effectJson) : null,
            effects ? hash(effectJson) : null,
            Buffer.byteLength(effectJson),
            Date.now(),
        );
    }

    function setTracker(value, { variantId = null, mutationId }) {
        const current = multihog.getStoredComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        const before = current.value || {};
        const after = { ...before, ...value };
        const payload = JSON.stringify(after);
        const revision = Number(current.revision || 0) + 1;
        const now = Date.now();
        chats.database.prepare(`INSERT INTO multihog_components(
            scope_type, scope_id, component_name, revision, payload, checksum, mutation_id, updated_at
        ) VALUES ('campaign', ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope_type, scope_id, component_name) DO UPDATE SET
            revision = excluded.revision, payload = excluded.payload, checksum = excluded.checksum,
            mutation_id = excluded.mutation_id, updated_at = excluded.updated_at`).run(
            chat.chatId, MULTIHOG_COMPONENTS.TRACKER, revision, payload, hash(payload), mutationId, now,
        );
        if (variantId) {
            recordComponentEffect(chats.database, {
                variantId,
                chatId: chat.chatId,
                component: MULTIHOG_COMPONENTS.TRACKER,
                before,
                after,
                paths: Object.keys(value),
                now,
            });
        }
    }

    function readTracker() {
        return multihog.getStoredComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value;
    }

    function readMessages() {
        return chats.database.prepare('SELECT message_id, ordinal, payload_json FROM chat_messages WHERE chat_id = ? ORDER BY ordinal')
            .all(chat.chatId).map(row => ({ messageId: row.message_id, ordinal: Number(row.ordinal), payload: JSON.parse(row.payload_json) }));
    }

    it('rewinds active Round 3 combat (including pending tool effects) back to Round 1 first CYOA message', () => {
        setTracker({ currentMemo: NON_COMBAT_MEMO }, { mutationId: 'init' });

        appendMessage({ isUser: true, mes: 'Enter the cave' });
        const a0 = appendMessage({
            isUser: false,
            mes: 'Goblins ambush you!\n<choices>\n1. Strike the goblin\n2. Defend\n</choices>',
        });
        const r0 = insertRun({ assistantMessageId: a0.messageId, selectedVariantId: a0.variantId, createdAt: 1000 });
        insertToolCall({ runId: r0, callId: 'start-0', ordinal: 0, name: 'start_combat' });
        const scheduleR1 = makeSchedule(r0, a0.messageId);
        setTracker({ currentMemo: COMBAT_MEMO_R1, combatSchedule: scheduleR1, combatDefeatedUi: [] }, {
            variantId: a0.variantId, mutationId: 't0',
        });

        appendMessage({ isUser: true, mes: '1. Strike the goblin' });
        const a1 = appendMessage({
            isUser: false,
            mes: 'You slash the goblin.\n<choices>\n1. Strike again\n</choices>',
        });
        const scheduleR2 = makeSchedule(r0, a0.messageId, [
            ...scheduleR1.actors,
            { id: '2-0', name: 'Goblin Archer', role: 'enemies', total: 8 },
        ]);
        setTracker({ currentMemo: COMBAT_MEMO_R2, combatSchedule: scheduleR2, combatDefeatedUi: ['Skirmisher'] }, {
            variantId: a1.variantId, mutationId: 't1',
        });

        appendMessage({ isUser: true, mes: '1. Strike again' });
        const activeAssistantId = crypto.randomUUID();
        const r2 = insertRun({
            assistantMessageId: activeAssistantId,
            status: 'awaiting_client_tool',
            draftId: 'draft-r2',
            createdAt: 2000,
        });
        const beforeR2 = readTracker();
        const afterR2 = { ...beforeR2, currentMemo: COMBAT_MEMO_R3, combatDefeatedUi: ['Skirmisher', 'Goblin'] };
        setTracker({ currentMemo: COMBAT_MEMO_R3, combatDefeatedUi: ['Skirmisher', 'Goblin'] }, { mutationId: 't2-pending' });
        insertToolCall({
            runId: r2,
            callId: 'batch-0',
            ordinal: 0,
            name: 'internal_combat_slice',
            effects: {
                componentEffects: [{
                    component: MULTIHOG_COMPONENTS.TRACKER,
                    before: beforeR2,
                    after: afterR2,
                    paths: ['currentMemo', 'combatDefeatedUi'],
                }],
            },
        });

        const result = chats.retryCombat({
            runId: r2,
            chatId: chat.chatId,
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            mutationId: 'retry-combat-1',
        });

        expect(result.ok).toBe(true);
        expect(result.source).toBe('schedule');
        expect(result.targetMessageId).toBe(a0.messageId);
        expect(result.deletedMessageIds).toHaveLength(3);
        expect(result.cancelledRunIds).toEqual([r2]);
        expect(result.revision).toBe(chat.revision + 1);

        expect(readMessages().map(m => m.messageId)).toEqual([readMessages()[0].messageId, a0.messageId]);
        expect(readMessages().at(-1).payload.mes).toContain('<choices>');

        const tracker = readTracker();
        expect(tracker.currentMemo).toBe(COMBAT_MEMO_R1);
        expect(tracker.combatSchedule).toEqual(scheduleR1);
        expect(tracker.combatDefeatedUi).toEqual([]);

        const runRow = chats.database.prepare('SELECT status, draft_id FROM multihog_generation_runs WHERE id = ?').get(r2);
        expect(runRow.status).toBe('aborted');
        expect(runRow.draft_id).toBeNull();
        expect(chats.database.prepare('SELECT 1 FROM chat_stream_drafts WHERE draft_id = ?').get('draft-r2')).toBeUndefined();
        expect(chats.database.prepare('SELECT effects FROM multihog_narrator_tools WHERE run_id = ?').get(r2).effects).toBeNull();
        const failedEvent = chats.database.prepare(`SELECT event_type, generation_id, payload_json
            FROM multihog_lifecycle_events WHERE chat_id = ? AND event_type = 'generation:failed'`).get(chat.chatId);
        expect(failedEvent?.generation_id).toBe(r2);
        expect(JSON.parse(failedEvent.payload_json).status).toBe('aborted');
    });

    it('retroactively finds the start_combat message when combatSchedule is a legacy schedule', () => {
        setTracker({ currentMemo: NON_COMBAT_MEMO }, { mutationId: 'init' });
        appendMessage({ isUser: true, mes: 'Open door' });
        const a0 = appendMessage({ isUser: false, mes: 'Ambush!\n<choices>\n1. Fight\n</choices>' });
        const r0 = insertRun({ assistantMessageId: a0.messageId, selectedVariantId: a0.variantId, createdAt: 1000 });
        insertToolCall({ runId: r0, callId: 'start-0', ordinal: 0, name: 'start_combat' });
        setTracker({ currentMemo: COMBAT_MEMO_R1, combatSchedule: makeSchedule(r0, a0.messageId) }, {
            variantId: a0.variantId, mutationId: 't0',
        });

        appendMessage({ isUser: true, mes: '1. Fight' });
        const a1 = appendMessage({ isUser: false, mes: 'Round 2!\n<choices>\n1. Swing\n</choices>' });
        const legacySchedule = makeSchedule(`legacy-${r0}`, a1.messageId);
        setTracker({ currentMemo: COMBAT_MEMO_R2, combatSchedule: legacySchedule }, {
            variantId: a1.variantId, mutationId: 't1',
        });

        const r2 = insertRun({ assistantMessageId: crypto.randomUUID(), status: 'awaiting_client_tool', createdAt: 2000 });
        const result = chats.retryCombat({
            runId: r2,
            chatId: chat.chatId,
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            mutationId: 'retry-legacy',
        });

        expect(result.source).toBe('start_combat_tool');
        expect(result.targetMessageId).toBe(a0.messageId);
        expect(readTracker().currentMemo).toBe(COMBAT_MEMO_R1);
    });

    it('retroactively locates combat start by memo transition and advances to first CYOA choices after it', () => {
        setTracker({ currentMemo: NON_COMBAT_MEMO }, { mutationId: 'init' });

        // Earlier finished combat that must NOT be chosen.
        const oldStart = appendMessage({ isUser: false, mes: 'Old fight!\n<choices>\n1. Hit\n</choices>' });
        setTracker({ currentMemo: COMBAT_MEMO_R1 }, { variantId: oldStart.variantId, mutationId: 'old-start' });
        const oldEnd = appendMessage({ isUser: false, mes: 'Old fight ended.\n<choices>\n1. Loot\n</choices>' });
        setTracker({ currentMemo: NON_COMBAT_MEMO }, { variantId: oldEnd.variantId, mutationId: 'old-end' });

        // Current combat starts WITHOUT choices, then next assistant turn presents the first CYOA choices.
        const startNoCyoa = appendMessage({ isUser: false, mes: 'Enemies charge and strike first!' });
        setTracker({ currentMemo: COMBAT_MEMO_R1 }, { variantId: startNoCyoa.variantId, mutationId: 'cur-start' });
        const firstCyoa = appendMessage({ isUser: false, mes: 'Your turn!\n<choices>\n1. Counterattack\n</choices>' });
        setTracker({ currentMemo: COMBAT_MEMO_R1 }, { variantId: firstCyoa.variantId, mutationId: 'cur-cyoa' });
        appendMessage({ isUser: true, mes: '1. Counterattack' });
        const laterTurn = appendMessage({ isUser: false, mes: 'Round 2 unfolds.\n<choices>\n1. Retreat\n</choices>' });
        setTracker({ currentMemo: COMBAT_MEMO_R2 }, { variantId: laterTurn.variantId, mutationId: 'cur-r2' });

        const r2 = insertRun({ assistantMessageId: crypto.randomUUID(), status: 'awaiting_client_tool', createdAt: 2000 });
        const result = chats.retryCombat({
            runId: r2,
            chatId: chat.chatId,
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            mutationId: 'retry-transition',
        });

        expect(result.source).toBe('memo_transition');
        expect(result.startMessageId).toBe(startNoCyoa.messageId);
        expect(result.targetMessageId).toBe(firstCyoa.messageId);
        expect(readMessages().at(-1).messageId).toBe(firstCyoa.messageId);
        expect(readTracker().currentMemo).toBe(COMBAT_MEMO_R1);
    });

    it('rejects retrying before Round 1 commits and rejects when combat is inactive', () => {
        setTracker({ currentMemo: NON_COMBAT_MEMO }, { mutationId: 'init' });
        const rInactive = insertRun({ assistantMessageId: crypto.randomUUID(), status: 'awaiting_client_tool', createdAt: 1000 });
        expect(() => chats.retryCombat({
            runId: rInactive,
            chatId: chat.chatId,
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            mutationId: 'retry-inactive',
        })).toThrow(/not currently active/i);

        const openingAssistantId = crypto.randomUUID();
        const r0 = insertRun({ assistantMessageId: openingAssistantId, status: 'awaiting_client_tool', createdAt: 2000 });
        insertToolCall({ runId: r0, callId: 'start-0', ordinal: 0, name: 'start_combat' });
        setTracker({ currentMemo: COMBAT_MEMO_R1, combatSchedule: makeSchedule(r0, openingAssistantId) }, { mutationId: 'opening' });

        expect(() => chats.retryCombat({
            runId: r0,
            chatId: chat.chatId,
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            mutationId: 'retry-opening',
        })).toThrow(/Wait for Round 1/i);
    });

    it('reports CHAT_REWIND_CONFLICT with a confirmation token and retries when confirmed', () => {
        setTracker({ currentMemo: NON_COMBAT_MEMO }, { mutationId: 'init' });
        const a0 = appendMessage({ isUser: false, mes: 'Ambush!\n<choices>\n1. Attack\n</choices>' });
        const r0 = insertRun({ assistantMessageId: a0.messageId, selectedVariantId: a0.variantId, createdAt: 1000 });
        insertToolCall({ runId: r0, callId: 'start-0', ordinal: 0, name: 'start_combat' });
        setTracker({ currentMemo: COMBAT_MEMO_R1, combatSchedule: makeSchedule(r0, a0.messageId) }, {
            variantId: a0.variantId, mutationId: 't0',
        });

        appendMessage({ isUser: true, mes: '1. Attack' });
        const a1 = appendMessage({ isUser: false, mes: 'Hit!\n<choices>\n1. Again\n</choices>' });
        setTracker({ currentMemo: COMBAT_MEMO_R2 }, { variantId: a1.variantId, mutationId: 't1' });
        // Manual edit diverges from recorded turn state.
        setTracker({ currentMemo: COMBAT_MEMO_R2 + '\n// custom player note' }, { mutationId: 'manual-edit' });

        const r2 = insertRun({ assistantMessageId: crypto.randomUUID(), status: 'awaiting_client_tool', createdAt: 2000 });
        let conflictError = null;
        try {
            chats.retryCombat({
                runId: r2,
                chatId: chat.chatId,
                expectedRevision: chat.revision,
                loadToken: chat.loadToken,
                mutationId: 'retry-conflict-1',
            });
        } catch (error) {
            conflictError = error;
        }
        expect(conflictError?.code).toBe('CHAT_REWIND_CONFLICT');
        expect(conflictError?.status).toBe(409);
        expect(conflictError?.details?.token).toBeTruthy();
        expect(conflictError?.details?.fields?.length).toBeGreaterThan(0);

        const confirmed = chats.retryCombat({
            runId: r2,
            chatId: chat.chatId,
            expectedRevision: chat.revision,
            loadToken: chat.loadToken,
            mutationId: 'retry-conflict-2',
            keepRewindConflicts: conflictError.details.token,
        });
        expect(confirmed.ok).toBe(true);
        expect(confirmed.targetMessageId).toBe(a0.messageId);
    });
});
