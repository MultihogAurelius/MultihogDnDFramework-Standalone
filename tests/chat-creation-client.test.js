import { afterEach, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { beginChatLoad, clearChatIdentity, createSqliteChat, deleteSqliteChat, failChatLoad, getChatIdentity,
    getChatViewSignal, invalidateChatView, saveSqliteChatSnapshot, setLoadedChatIdentity } from '../public/scripts/chat-state-client.js';

const originalFetch = globalThis.fetch;
const chatId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const name = 'Fantasy Campaign';
const receipt = { chatId, name, revision: 1, loadToken: 'created-token' };
const request = { chatId, name, kind: 'character', ownerKey: 'Game Master', metadata: {}, messages: [], headers: {}, mutationId: 'create-campaign' };
const response = body => ({ ok: true, status: 200, json: async () => body });
afterEach(() => { globalThis.fetch = originalFetch; clearChatIdentity(); });

const cancelChallenge = { ...response({ code: 'CHAT_DELETE_CONFIRMATION_REQUIRED', details: { runIds: ['turn'] } }),
    ok: false, status: 409 };

test('delete waits for explicit cancellation and never redirects the retry to a newly selected chat', async () => {
    setLoadedChatIdentity(receipt);
    global.fetch = jest.fn().mockResolvedValueOnce(cancelChallenge)
        .mockResolvedValueOnce(response({ deleted: true, chatId, revision: 2 }));
    const confirmCancel = jest.fn(async () => {
        expect(global.fetch).toHaveBeenCalledTimes(1);
        setLoadedChatIdentity({ ...receipt, chatId: 'another-chat' });
        return true;
    });
    await deleteSqliteChat({ headers: {}, confirmCancel });
    const [first, retry] = global.fetch.mock.calls.map(([, options]) => JSON.parse(options.body));
    expect(first.cancelRunIds).toBeUndefined();
    expect(first.purge).toBe(true);
    expect(retry).toEqual({ ...first, mutationId: expect.any(String), cancelRunIds: ['turn'] });
    expect(retry.mutationId).not.toEqual(first.mutationId);
    expect(getChatIdentity().chatId).toBe('another-chat');
});

test('declining cancellation leaves the loaded chat intact and noninteractive callers cannot consent', async () => {
    setLoadedChatIdentity(receipt);
    global.fetch = jest.fn().mockResolvedValue(cancelChallenge);
    await expect(deleteSqliteChat({ headers: {}, confirmCancel: async () => false })).resolves.toBeNull();
    await expect(deleteSqliteChat({ headers: {} })).rejects.toMatchObject({ code: 'CHAT_DELETE_CONFIRMATION_REQUIRED' });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(getChatIdentity()).toMatchObject(receipt);
});

test('retrying a blank campaign create sends the same UUID and mutation without activating it early', async () => {
    globalThis.fetch = jest.fn().mockRejectedValueOnce(new Error('Lost acknowledgement')).mockResolvedValueOnce(response(receipt));
    await expect(createSqliteChat({ ...request, activate: false })).rejects.toThrow('Lost acknowledgement');
    expect(await createSqliteChat({ ...request, activate: false })).toEqual(receipt);
    const [first, second] = globalThis.fetch.mock.calls;
    expect(second).toEqual(first);
    expect(JSON.parse(first[1].body)).toMatchObject({ chatId, mutationId: 'create-campaign', messages: [] });
    expect(getChatIdentity().state).toBe('unloaded');
});

test('a late create acknowledgement cannot change the campaign after navigation', async () => {
    const signal = getChatViewSignal();
    globalThis.fetch = jest.fn(async () => {
        setLoadedChatIdentity({ chatId: 'another-campaign', revision: 1, loadToken: 'other-token' });
        return response(receipt);
    });
    expect(await createSqliteChat({ ...request, signal })).toEqual(receipt);
    expect(getChatIdentity().chatId).toBe('another-campaign');
});

test('creation rejects an acknowledgement for a different chat before publishing it', async () => {
    globalThis.fetch = jest.fn(async () => response({ ...receipt, chatId: 'different-campaign' }));
    await expect(createSqliteChat(request)).rejects.toThrow('could not be verified');
    expect(getChatIdentity().state).toBe('unloaded');
});

function chatActionSource(action) {
    const source = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const start = source.indexOf(`export async function ${action}(`);
    return source.slice(start, source.indexOf('\n}', start) + 2).replace('export ', '');
}

test('a newer History selection wins while the deleted chat’s replacement list is loading', async () => {
    const characters = [{ avatar: 'a.png', chat: name }];
    const dependencies = {
        characters, this_chid: 0, getChatViewSignal, clearChat: invalidateChatView, getRequestHeaders: () => ({}),
        $: () => ({ val: jest.fn() }), saveCharacterDebounced: jest.fn(), beginChatLoad, getChat: jest.fn(),
        fetch: async () => {
            characters[0].chat = 'My selection';
            beginChatLoad('My selection', 'other');
            return response([{ file_name: 'Automatic fallback' }]);
        },
    };
    const action = chatActionSource('replaceCurrentChat');
    const replace = new Function(...Object.keys(dependencies), `${action}; return replaceCurrentChat;`)(...Object.values(dependencies));
    await replace();
    expect(characters[0].chat).toBe('My selection');
    expect(getChatIdentity().chatId).toBe('other');
});

test('refreshing the narrator list during delete cannot redirect the remaining chat selection', async () => {
    const characters = [{ avatar: 'a.png', chat: name }, { avatar: 'b.png', chat: name }];
    const updateRemoteChatName = jest.fn();
    const dependencies = {
        characters, updateRemoteChatName, getChatViewSignal, getRequestHeaders: () => ({}),
        deleteChatInteractively: async () => ({ chatId, deleted: true }), unshallowCharacter: jest.fn(),
        eventSource: { emit: jest.fn() }, event_types: { CHAT_DELETED: 'chat-deleted' },
        fetch: async () => {
            characters.reverse();
            return response([{ file_name: 'Remaining' }]);
        },
    };
    const action = chatActionSource('deleteCharacterChatByName');
    const remove = new Function(...Object.keys(dependencies), `${action}; return deleteCharacterChatByName;`)(...Object.values(dependencies));
    expect(await remove('0', name, receipt)).toBe(true);
    expect(updateRemoteChatName).toHaveBeenCalledWith('1', 'Remaining');
});

function newCharacterChatAction(saveChatConditional) {
    const action = chatActionSource('doNewChat');
    const dependencies = {
        getChatIdentity, getChatViewSignal, createSqliteChat, deleteSqliteChat, saveChatConditional, setLoadedChatIdentity,
        waitUntilCondition: jest.fn(), debounce_timeout: { extended: 0 }, getRequestHeaders: () => ({}),
        appStateClient: { guardChatChange: jest.fn() }, characters: [{ name: 'Narrator', avatar: 'narrator.png' }],
        humanizedDateTime: () => 'new chat', clearChat: jest.fn(), getChatResult: jest.fn(), createOrEditCharacter: jest.fn(),
        eventSource: { emit: jest.fn() }, event_types: { CHAT_CREATED: 'chat-created' },
        getCurrentChatId: () => getChatIdentity().chatId, getCurrentChatName: () => getChatIdentity().name,
    };
    return new Function(...Object.keys(dependencies), `
        let selected_group = '', this_chid = 0, menu_type = '', isChatSaving = false, chat_metadata;
        ${action}
        return doNewChat;
    `)(...Object.values(dependencies));
}

test('New Chat from an open chat sends its loaded identity and creates a separate chat', async () => {
    setLoadedChatIdentity(receipt);
    const fetchMock = jest.fn(async (_url, { body }) => {
        const { chatId, name } = JSON.parse(body);
        return response({ ...receipt, chatId, name });
    });
    global.fetch = fetchMock;
    const save = jest.fn();
    await newCharacterChatAction(save)();

    expect(save).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, { body }] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/chats/create');
    expect(JSON.parse(body)).toMatchObject({ messages: [], preferenceSource: {
        chatId, expectedRevision: receipt.revision, loadToken: receipt.loadToken,
    } });
    expect(getChatIdentity().chatId).not.toBe(chatId);
});

test('new chat deletes the original UUID using the revision and token acknowledged by its save', async () => {
    setLoadedChatIdentity(receipt);
    const saved = { ...receipt, revision: 2, loadToken: 'saved-token' };
    const fetchMock = jest.fn(async (url, { body }) => {
        const requestBody = JSON.parse(body);
        switch (url) {
            case '/api/chats/save': return response(saved);
            case '/api/chats/create': return response({ ...receipt, chatId: requestBody.chatId, name: requestBody.name });
            case '/api/chats/delete': return response({ chatId, revision: 3, deleted: true });
            default: throw new Error(`Unexpected request: ${url}`);
        }
    });
    global.fetch = fetchMock;
    const doNewChat = newCharacterChatAction(() => saveSqliteChatSnapshot({ messages: [], metadata: {}, headers: {} }));

    await doNewChat({ deleteCurrentChat: true });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/chats/save', '/api/chats/create', '/api/chats/delete']);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).preferenceSource).toEqual({
        chatId, expectedRevision: saved.revision, loadToken: saved.loadToken,
    });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({
        chatId, expectedRevision: saved.revision, loadToken: saved.loadToken,
    });
    expect(getChatIdentity()).toMatchObject({ name: 'Narrator - new chat', state: 'loaded' });
    expect(getChatIdentity().chatId).not.toBe(chatId);
});

test('new chat stops the replacement when the source save fails', async () => {
    setLoadedChatIdentity(receipt);
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    const save = jest.fn(async ({ throwOnError } = {}) => {
        if (throwOnError) throw new Error('The chat changed after it was loaded.');
    });
    const doNewChat = newCharacterChatAction(save);

    await expect(doNewChat({ deleteCurrentChat: true })).rejects.toThrow('The chat changed after it was loaded.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getChatIdentity()).toMatchObject(receipt);
});

test('group creation evaluates greetings in a fresh view and forwards the previous group preference source', async () => {
    setLoadedChatIdentity(receipt);
    const preferenceSource = { chatId, expectedRevision: receipt.revision, loadToken: receipt.loadToken };
    const source = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const start = source.indexOf('export async function createNewGroupChat(');
    const action = source.slice(start, source.indexOf('\n}', start) + 2).replace('export ', '');
    const chat = [{ mes: 'Old group message' }];
    const greeting = jest.fn(async () => {
        expect(getChatIdentity().state).toBe('loading');
        expect(chat).toEqual([]);
        return { mes: 'Welcome to the new group chat.' };
    });
    const dependencies = { beginChatLoad, createSqliteChat, failChatLoad, getChatIdentity, getChatViewSignal, setLoadedChatIdentity,
        chat, clearChat: async () => { invalidateChatView(); chat.length = 0; }, updateChatMetadata: jest.fn(),
        groups: [{ id: 'group', members: ['member.png'] }], characters: [{ avatar: 'member.png' }],
        humanizedDateTime: () => 'new group chat', getFirstCharacterMessage: greeting, getRequestHeaders: () => ({}),
        editGroup: jest.fn(), printMessages: jest.fn(), openChatView: jest.fn(),
        chatElement: { find: () => ({ remove: jest.fn() }) }, eventSource: { emit: jest.fn() },
        event_types: { GROUP_CHAT_CREATED: 'group-created', CHAT_CHANGED: 'chat-changed' },
        appStateClient: { completeChatChange: jest.fn() },
    };
    const createGroup = new Function(...Object.keys(dependencies), `${action}\nreturn createNewGroupChat;`)(...Object.values(dependencies));
    const fetchMock = jest.fn(async (_url, { body }) => {
        const { chatId, name } = JSON.parse(body);
        return response({ ...receipt, chatId, name });
    });
    global.fetch = fetchMock;
    await createGroup('group', { preferenceSource, signal: getChatViewSignal() });

    expect(greeting).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ kind: 'group', preferenceSource,
        messages: [{ mes: 'Welcome to the new group chat.' }] });
    expect(getChatIdentity()).toMatchObject({ state: 'loaded', name: 'new group chat' });
    expect(getChatIdentity().chatId).not.toBe(chatId);
});
