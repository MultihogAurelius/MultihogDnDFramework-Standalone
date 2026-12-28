import { afterEach, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { clearChatIdentity, getChatIdentity, getChatViewSignal, setLoadedChatIdentity } from '../public/scripts/chat-state-client.js';

const source = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function deferredSaveFixture() {
    const identity = setLoadedChatIdentity({ chatId: 'campaign-sc', revision: 5, loadToken: 'rev-5' });
    const chat = [
        { message_id: 'm1', is_user: false, is_system: false, mes: 'Old reply.', extra: {} },
        { message_id: 'm2', is_user: true, is_system: false, mes: 'New action.', extra: {} },
    ];
    const chatMetadata = { summaryception: { summarizedUpTo: -1, layers: [] } };
    const saveChat = jest.fn(async () => {});
    const saveGroupChat = jest.fn(async () => {});
    const saveSqliteChatMetadata = jest.fn(async () => {});
    const cancelDebouncedChatSave = jest.fn();
    const saveTokenCache = jest.fn();
    const warn = jest.fn();
    const debug = jest.fn();
    const error = jest.fn();

    const unresolvedLine = source.match(/^const isUnresolvedServerRun = .+$/m)[0];
    const flushStart = source.indexOf('async function flushPendingChatSaves()');
    const flushBody = source.slice(flushStart, source.indexOf('\n}', flushStart) + 2);
    const saveStart = source.indexOf('export async function saveChatConditional(');
    const saveBody = source.slice(saveStart, source.indexOf('\n}', saveStart) + 2).replace('export ', '');

    const deps = {
        getChatIdentity,
        getChatViewSignal,
        chat_metadata: chatMetadata,
        saveSqliteChatMetadata,
        getRequestHeaders: () => ({}),
        waitUntilCondition: async () => {},
        DEFAULT_SAVE_EDIT_TIMEOUT: 0,
        cancelDebouncedChatSave,
        selected_group: '',
        saveGroupChat,
        saveChat,
        saveTokenCache,
        console: { warn, debug, error },
    };
    const harness = new Function(...Object.keys(deps), `
        let activeServerRunId = null;
        let pendingMetadataSave = null;
        let pendingChatSave = null;
        let pendingChatSaveFlushPromise = null;
        let isChatSaving = false;
        ${unresolvedLine}
        ${flushBody}
        ${saveBody}
        return {
            setRun(run) {
                activeServerRunId = isUnresolvedServerRun(run) ? run.id : null;
                if (!activeServerRunId) return flushPendingChatSaves();
            },
            isUnresolvedServerRun,
            saveChatConditional,
            flushPendingChatSaves,
            getState: () => ({ activeServerRunId, pendingMetadataSave, pendingChatSave, pendingChatSaveFlushPromise }),
        };
    `)(...Object.values(deps));

    return { ...harness, identity, chat, chatMetadata, saveChat, saveGroupChat, saveSqliteChatMetadata, warn };
}

afterEach(() => clearChatIdentity());

test('defers full chat saves during an active run and flushes messages + metadata once resolved', async () => {
    const f = deferredSaveFixture();
    f.setRun({ id: 'run-1', status: 'running_agents' });
    expect(f.getState().activeServerRunId).toBe('run-1');

    // Summaryception saves metadata first, marks messages hidden, then calls ctx.saveChat().
    f.chatMetadata.summaryception = { summarizedUpTo: 0, layers: [[{ text: 'Summary 1' }]] };
    await f.saveChatConditional({ metadataOnly: true });
    f.chat[0].extra.sc_ghosted = true;
    f.chat[0].is_system = true;
    await f.saveChatConditional();

    expect(f.saveChat).not.toHaveBeenCalled();
    expect(f.saveSqliteChatMetadata).not.toHaveBeenCalled();
    expect(f.getState().pendingChatSave).toMatchObject({ chatId: f.identity.chatId });
    expect(f.getState().pendingMetadataSave).toBeNull();

    // Non-terminal run statuses keep the save deferred.
    expect(f.isUnresolvedServerRun({ id: 'run-1', status: 'barrier_failed' })).toBe(true);
    await f.setRun({ id: 'run-1', status: 'barrier_failed' });
    expect(f.saveChat).not.toHaveBeenCalled();

    // When the run finishes, the full chat save flushes once with hidden marks and metadata.
    await f.setRun({ id: 'run-1', status: 'finalized' });
    expect(f.saveChat).toHaveBeenCalledTimes(1);
    expect(f.saveSqliteChatMetadata).not.toHaveBeenCalled();
    expect(f.chat[0].extra.sc_ghosted).toBe(true);
    expect(f.chat[0].is_system).toBe(true);
    expect(f.chatMetadata.summaryception.summarizedUpTo).toBe(0);
    expect(f.getState().pendingChatSave).toBeNull();
});

test('metadata-only save alone still flushes via saveSqliteChatMetadata when run resolves', async () => {
    const f = deferredSaveFixture();
    f.setRun({ id: 'run-meta', status: 'running_agents' });
    f.chatMetadata.note = 'hello';
    await f.saveChatConditional({ metadataOnly: true });
    expect(f.saveSqliteChatMetadata).not.toHaveBeenCalled();
    await f.setRun({ id: 'run-meta', status: 'finalized' });
    expect(f.saveChat).not.toHaveBeenCalled();
    expect(f.saveSqliteChatMetadata).toHaveBeenCalledWith({
        identity: f.identity,
        metadata: { summaryception: { summarizedUpTo: -1, layers: [] }, note: 'hello' },
        headers: {},
    });
});

test('metadata-only save after a deferred full save keeps the full save pending', async () => {
    const f = deferredSaveFixture();
    f.setRun({ id: 'run-2', status: 'streaming' });
    await f.saveChatConditional();
    await f.saveChatConditional({ metadataOnly: true });
    expect(f.getState().pendingChatSave).toMatchObject({ chatId: f.identity.chatId });
    expect(f.getState().pendingMetadataSave).toBeNull();
    await f.setRun({ id: 'run-2', status: 'aborted' });
    expect(f.saveChat).toHaveBeenCalledTimes(1);
    expect(f.saveSqliteChatMetadata).not.toHaveBeenCalled();
});

test('drops deferred saves when the chat view changes or reloads before the run resolves', async () => {
    const f = deferredSaveFixture();
    f.setRun({ id: 'run-3', status: 'running_agents' });
    await f.saveChatConditional();
    setLoadedChatIdentity({ chatId: 'other-chat', revision: 1, loadToken: 'other-tok' });
    await f.setRun({ id: 'run-3', status: 'finalized' });
    expect(f.saveChat).not.toHaveBeenCalled();
    expect(f.saveSqliteChatMetadata).not.toHaveBeenCalled();
});

test('retries transient deferred full save failures and stops retrying on 409 conflicts', async () => {
    const f = deferredSaveFixture();
    f.setRun({ id: 'run-4', status: 'running_agents' });
    await f.saveChatConditional();

    f.saveChat.mockRejectedValueOnce(new Error('network blip'));
    await f.setRun({ id: 'run-4', status: 'finalized' });
    expect(f.getState().pendingChatSave).toMatchObject({ chatId: f.identity.chatId });

    await f.flushPendingChatSaves();
    expect(f.saveChat).toHaveBeenCalledTimes(2);
    expect(f.getState().pendingChatSave).toBeNull();

    f.setRun({ id: 'run-5', status: 'running_agents' });
    await f.saveChatConditional();
    f.saveChat.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    await f.setRun({ id: 'run-5', status: 'failed' });
    expect(f.getState().pendingChatSave).toBeNull();
});

test('concurrent flushPendingChatSaves awaits the in-flight save without double-saving', async () => {
    const f = deferredSaveFixture();
    let release;
    f.saveChat.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    f.setRun({ id: 'run-6', status: 'running_agents' });
    await f.saveChatConditional();

    const first = f.setRun({ id: 'run-6', status: 'finalized' });
    const waiter = f.flushPendingChatSaves();
    await Promise.resolve();
    expect(f.saveChat).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, waiter]);
    expect(f.saveChat).toHaveBeenCalledTimes(1);
});

function clearChatFixture(flushBehavior) {
    const clearStart = source.indexOf('export async function clearChat(');
    const clearBody = source.slice(clearStart, source.indexOf('\n}', clearStart) + 2).replace('export ', '');
    const events = [];
    const identity = { state: 'loaded', chatId: 'campaign-sc', revision: 5, loadToken: 'rev-5' };
    const chat = [{ message_id: 'm1', mes: 'unsaved' }];
    const jq = () => ({ length: 0, children: () => ({ remove() {} }), remove() {}, trigger() { return this; } });
    const deps = {
        initialPending: { chatId: identity.chatId, signal: { aborted: false } }, flushBehavior, events, identity, chat,
        getChatIdentity: () => identity, invalidateChatView: () => events.push('invalidate'), cancelDebouncedChatSave() {}, cancelDebouncedMetadataSave() {},
        closeMessageEditor() {}, extension_prompts: {}, is_delete_mode: false, chatElement: { children: () => ({ remove() {} }) },
        $: jq, console: { debug() {}, log() {} },
    };
    const harness = new Function(...Object.keys(deps), `
        let pendingChatSave = initialPending;
        let pendingMetadataSave = null;
        async function flushPendingChatSaves() {
            events.push('flush');
            if (flushBehavior === 'complete') pendingChatSave = null;
        }
        ${clearBody}
        return { clearChat, getState: () => ({ pendingChatSave }) };
    `)(...Object.values(deps));
    return { ...harness, events, chat };
}

test('clearData flushes a pending save before invalidating the chat view', async () => {
    const f = clearChatFixture('complete');
    await f.clearChat({ clearData: true });
    expect(f.events).toEqual(['flush', 'invalidate']);
    expect(f.getState().pendingChatSave).toBeNull();
    expect(f.chat).toHaveLength(0);
});

test('clearData refuses to discard a pending save that cannot be flushed', async () => {
    const f = clearChatFixture('pending');
    await expect(f.clearChat({ clearData: true })).rejects.toThrow('unsaved');
    expect(f.events).not.toContain('invalidate');
    expect(f.chat).toHaveLength(1);
    expect(f.getState().pendingChatSave).not.toBeNull();
});
