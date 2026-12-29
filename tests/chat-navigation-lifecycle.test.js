import { afterEach, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import {
    beginChatLoad, clearChatIdentity, failChatLoad as failStateChatLoad, getChatIdentity, getChatViewSignal,
    invalidateChatView, setLoadedChatIdentity,
} from '../public/scripts/chat-state-client.js';

const source = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function implementation(name) {
    const start = source.indexOf(`export async function ${name}(`);
    const end = source.indexOf('\n}', start);
    if (start < 0 || end < 0) throw new Error(`Could not extract ${name}`);
    return source.slice(start, end + 2).replace('export ', '');
}
const getChatSource = implementation('getChat');
const openCharacterChatSource = implementation('openCharacterChat');
const selectCharacterByIdSource = implementation('selectCharacterById');
const createNarratorCampaignSource = implementation('createNarratorCampaign');
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}
function chatResponse(chatId, name, message = `${name} message`) {
    return {
        ok: true,
        headers: { get: key => ({ 'X-Chat-ID': chatId, 'X-Chat-Revision': '2', 'X-Chat-Load-Token': `token-${chatId}` })[key] || null },
        json: async () => [{ chat_metadata: { storage: { chatId, name, revision: 2 } } }, { message_id: chatId, mes: message }],
    };
}

function loaderFixture() {
    const characters = [{ name: 'Narrator', chat: 'A', avatar: 'narrator.png' }];
    const chat = [{ message_id: 'old', mes: 'old' }];
    const fetch = jest.fn();
    const failChatLoad = jest.fn(error => failStateChatLoad(error));
    const toastr = { error: jest.fn() };
    const dependencies = {
        characters, this_chid: 0, chat, chat_metadata: { old: true }, fetch,
        getChatIdentity, getChatViewSignal, beginChatLoad, setLoadedChatIdentity, failChatLoad,
        unshallowCharacter: jest.fn(async () => {}), appStateClient: { guardChatChange: jest.fn(async () => {}) },
        getRequestHeaders: () => ({}), selectSqliteChat: jest.fn(async () => {}), getChatResult: jest.fn(async () => {}),
        ensureMessageMediaIsArray: jest.fn(), ensureStableMessageIds: jest.fn(), syncRedoLastMessageButton: jest.fn(),
        eventSource: { emit: jest.fn() }, event_types: { CHAT_LOADED: 'chat-loaded' },
        getCurrentChatId: () => getChatIdentity().chatId, getCurrentChatName: () => getChatIdentity().name,
        delay: jest.fn(() => new Promise(() => {})), debounce_timeout: { short: 0 },
        document: { activeElement: null }, $: () => ({ is: () => true }), toastr, t: strings => strings[0],
        console: { error: jest.fn(), debug: jest.fn() },
    };
    const names = Object.keys(dependencies);
    const factory = new Function(...names, `${getChatSource}\nreturn { getChat, metadata: () => chat_metadata };`);
    const loaded = factory(...Object.values(dependencies));
    return { ...loaded, characters, chat, fetch, failChatLoad, toastr, dependencies };
}

afterEach(() => clearChatIdentity());

test('an aborted direct load does not begin a new chat view', async () => {
    const fixture = loaderFixture();
    const controller = new AbortController();
    const before = getChatViewSignal();
    controller.abort();
    await expect(fixture.getChat({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fixture.fetch).not.toHaveBeenCalled();
    expect(getChatViewSignal()).toBe(before);
});

test('a late A response cannot overwrite a newer B chat load', async () => {
    const fixture = loaderFixture();
    const a = deferred(), b = deferred();
    fixture.fetch.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);
    fixture.characters[0].chat = 'A';
    const firstA = fixture.getChat();
    await flush();
    fixture.characters[0].chat = 'B';
    const secondB = fixture.getChat();
    await flush();
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    b.resolve(chatResponse('chat-b', 'B'));
    await secondB;
    a.resolve(chatResponse('chat-a', 'A'));
    await firstA;
    expect(getChatIdentity()).toEqual(expect.objectContaining({ state: 'loaded', chatId: 'chat-b', name: 'B' }));
    expect(fixture.chat.map(message => message.message_id)).toEqual(['chat-b']);
    expect(fixture.metadata().storage).toBeUndefined();
    expect(fixture.failChatLoad).not.toHaveBeenCalled();
});

test('a late A failure cannot run failure cleanup against B', async () => {
    const fixture = loaderFixture();
    const a = deferred(), b = deferred();
    fixture.fetch.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);
    fixture.characters[0].chat = 'A';
    const firstA = fixture.getChat();
    await flush();
    fixture.characters[0].chat = 'B';
    const secondB = fixture.getChat();
    await flush();
    b.resolve(chatResponse('chat-b', 'B'));
    await secondB;
    a.reject(new Error('late A failure'));
    await firstA;
    expect(getChatIdentity()).toEqual(expect.objectContaining({ state: 'loaded', chatId: 'chat-b' }));
    expect(fixture.chat.map(message => message.message_id)).toEqual(['chat-b']);
    expect(fixture.failChatLoad).not.toHaveBeenCalled();
    expect(fixture.toastr.error).not.toHaveBeenCalled();
});

test('a current load failure keeps the existing failed-chat cleanup path', async () => {
    const fixture = loaderFixture();
    fixture.fetch.mockResolvedValue({ ok: false, json: async () => ({ error: 'load failed' }) });
    await fixture.getChat();
    expect(fixture.failChatLoad).toHaveBeenCalledTimes(1);
    expect(fixture.chat).toHaveLength(0);
    expect(fixture.metadata()).toEqual({});
    expect(getChatIdentity().state).toBe('failed');
    expect(fixture.toastr.error).toHaveBeenCalledTimes(1);
});

test('aborting before clearChat prevents destructive navigation', async () => {
    const controller = new AbortController();
    const waiting = deferred();
    const clearChat = jest.fn();
    const dependencies = {
        getChatViewSignal, beginChatLoad, getChatIdentity,
        waitUntilCondition: jest.fn(() => waiting.promise), debounce_timeout: { extended: 0 },
        appStateClient: { guardChatChange: jest.fn(async () => {}) }, clearChat,
        characters: [{ name: 'Narrator', chat: 'A' }], this_chid: 0, chat_metadata: {},
        getChat: jest.fn(), createOrEditCharacter: jest.fn(), $: jest.fn(),
    };
    const names = Object.keys(dependencies);
    const open = new Function(...names, `${openCharacterChatSource}\nreturn openCharacterChat;`)(...Object.values(dependencies));
    const pending = open('B', 'chat-b', { signal: controller.signal });
    await flush();
    controller.abort();
    waiting.resolve();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(clearChat).not.toHaveBeenCalled();
    expect(dependencies.getChat).not.toHaveBeenCalled();
});

test('aborting while clearChat is pending stops before chat mutation', async () => {
    const controller = new AbortController();
    const clearing = deferred();
    const clearChat = jest.fn(() => clearing.promise);
    const beginChatLoad = jest.fn();
    const dependencies = {
        getChatViewSignal, beginChatLoad, getChatIdentity,
        waitUntilCondition: jest.fn(async () => {}), debounce_timeout: { extended: 0 },
        appStateClient: { guardChatChange: jest.fn(async () => {}) }, clearChat,
        characters: [{ name: 'Narrator', chat: 'A' }], this_chid: 0, chat_metadata: {},
        getChat: jest.fn(), createOrEditCharacter: jest.fn(), $: jest.fn(),
    };
    const names = Object.keys(dependencies);
    const open = new Function(...names, `${openCharacterChatSource}\nreturn openCharacterChat;`)(...Object.values(dependencies));
    const pending = open('B', 'chat-b', { signal: controller.signal });
    await flush();
    expect(clearChat).toHaveBeenCalledTimes(1);
    controller.abort();
    clearing.resolve();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(dependencies.characters[0].chat).toBe('A');
    expect(beginChatLoad).not.toHaveBeenCalled();
    expect(dependencies.getChat).not.toHaveBeenCalled();
});

test('opening adopts the replacement view when the server assigns a canonical chat UUID', async () => {
    const fixture = loaderFixture();
    fixture.fetch.mockResolvedValue(chatResponse('canonical-chat', 'B'));
    fixture.characters[0].chat = 'B';
    const clearChat = jest.fn(async () => invalidateChatView());
    const createOrEditCharacter = jest.fn(async () => {});
    const dependencies = {
        getChatViewSignal, beginChatLoad, getChatIdentity,
        waitUntilCondition: jest.fn(async () => {}), debounce_timeout: { extended: 0 },
        appStateClient: { guardChatChange: jest.fn(async () => {}) }, clearChat,
        characters: [{ name: 'Narrator', chat: 'A' }], this_chid: 0, chat_metadata: {},
        getChat: fixture.getChat, createOrEditCharacter, $: jest.fn(() => ({ val: jest.fn() })),
    };
    const names = Object.keys(dependencies);
    const open = new Function(...names, `${openCharacterChatSource}\nreturn openCharacterChat;`)(...Object.values(dependencies));
    await open('B');
    expect(getChatIdentity()).toEqual(expect.objectContaining({ state: 'loaded', chatId: 'canonical-chat' }));
    expect(getChatViewSignal().aborted).toBe(false);
    expect(createOrEditCharacter).toHaveBeenCalledTimes(1);
});

test('selectCharacterById records the selected narrator as active_character for auto-load', async () => {
    const setActiveCharacter = jest.fn();
    const setCharacterId = jest.fn();
    const loadOrCreateCharacterChat = jest.fn(async () => {});
    const dependencies = {
        characters: [{ name: 'Game Master', avatar: 'Game Master.png' }],
        isChatSaving: false, selected_group: null, is_group_generating: false,
        this_chid: undefined, is_send_press: false, selected_button: '', chat_metadata: {},
        setCharacterId, setCharacterName: jest.fn(), setActiveCharacter,
        resetSelectedGroup: jest.fn(), clearChat: jest.fn(async () => {}),
        cancelTtsPlay: jest.fn(), this_edit_mes_id: undefined,
        loadOrCreateCharacterChat, unshallowCharacter: jest.fn(async () => {}),
        select_selected_character: jest.fn(), toastr: { info: jest.fn() }, t: strings => strings[0],
    };
    const select = new Function(...Object.keys(dependencies), `${selectCharacterByIdSource}\nreturn selectCharacterById;`)(...Object.values(dependencies));
    await select(0);
    expect(setCharacterId).toHaveBeenCalledWith(0);
    expect(setActiveCharacter).toHaveBeenCalledWith('Game Master.png');
    expect(loadOrCreateCharacterChat).toHaveBeenCalledTimes(1);
});

test('createNarratorCampaign records the narrator as active_character for auto-load', async () => {
    const controller = new AbortController();
    const setActiveCharacter = jest.fn();
    const setCharacterId = jest.fn();
    const getChatResult = jest.fn(async () => {});
    const characters = [{ name: 'Game Master', avatar: 'Game Master.png', shallow: false, chat: '' }];
    const dependencies = {
        pendingNarratorCampaign: null,
        characters, getChatIdentity, getChatViewSignal, setLoadedChatIdentity,
        isChatSaving: false, is_send_press: false, is_group_generating: false,
        unshallowCharacter: jest.fn(async () => {}),
        generateUuid: () => 'campaign-uuid',
        humanizedDateTime: () => '2026-12-29@16h30m28s428ms',
        createSqliteChat: jest.fn(async ({ chatId, name }) => ({
            chatId, name, revision: 1, loadToken: 'tok', multihogProgression: { version: 1 },
        })),
        getRequestHeaders: () => ({}),
        preserveNeutralChat: jest.fn(),
        clearChat: jest.fn(async () => {}),
        resetSelectedGroup: jest.fn(), cancelTtsPlay: jest.fn(),
        this_edit_mes_id: undefined, selected_button: '', chat_metadata: {},
        setCharacterId, setActiveCharacter, getChatResult,
        eventSource: { emit: jest.fn(async () => {}) },
        event_types: { CHAT_CREATED: 'chat-created' },
    };
    const create = new Function(...Object.keys(dependencies), `${createNarratorCampaignSource}\nreturn createNarratorCampaign;`)(...Object.values(dependencies));
    await create('Game Master.png', controller.signal);
    expect(setCharacterId).toHaveBeenCalledWith(0);
    expect(setActiveCharacter).toHaveBeenCalledWith('Game Master.png');
    expect(getChatResult).toHaveBeenCalledTimes(1);
});
