import { generateUuid } from './multihog/uuid.js';
import { flushStateSaves } from './extensions/multihog/src/state/sqlite-state-store.js';

const OUTBOX_DATABASE = 'sillytavern-chat-outbox';
const OUTBOX_STORE = 'pending-mutations';

let current = { chatId: '', name: '', revision: 0, loadToken: '', state: 'unloaded', conflict: null };
let chatView = new AbortController();
let campaignView = new AbortController();
let campaignChatId = '';
const loadedWaiters = new Set();
const queues = new Map();
const redoCounts = new Map();

export function getChatRedoCount(chatId) {
    if (!chatId) return 0;
    return Math.max(0, Number(redoCounts.get(String(chatId)) || 0));
}

export function setChatRedoCount(chatId, count) {
    if (!chatId) return 0;
    const normalized = Number.isSafeInteger(Number(count)) && Number(count) > 0 ? Number(count) : 0;
    if (normalized > 0) redoCounts.set(String(chatId), normalized);
    else redoCounts.delete(String(chatId));
    return normalized;
}

/** Cancels UI observers, never the durable jobs belonging to this chat. Not a stored identity. */
function replaceChatView() {
    chatView.abort();
    chatView = new AbortController();
}

function notifyLoadedWaiters() {
    for (const waiter of [...loadedWaiters]) {
        waiter();
    }
}

function resetCampaignView(nextChatId = '') {
    campaignView.abort();
    campaignView = new AbortController();
    campaignChatId = nextChatId;
    notifyLoadedWaiters();
}

export function getChatViewSignal() {
    return chatView.signal;
}

export function getChatCampaignSignal() {
    return campaignView.signal;
}

export function waitForLoadedChat(chatId, signal = campaignView.signal) {
    const id = String(chatId || '');
    const changedError = () => Object.assign(new Error('The campaign changed before the chat finished reloading.'), { code: 'CAMPAIGN_CHANGED' });
    if (!id || signal?.aborted) return Promise.reject(changedError());
    if (current.state === 'loaded' && current.chatId === id) return Promise.resolve({ ...current });
    if (current.state !== 'loading' || current.chatId !== id) return Promise.reject(changedError());
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            loadedWaiters.delete(check);
            signal?.removeEventListener?.('abort', onAbort);
        };
        const onAbort = () => {
            cleanup();
            reject(changedError());
        };
        const check = () => {
            if (signal?.aborted) {
                cleanup();
                reject(changedError());
                return;
            }
            if (current.state === 'loaded' && current.chatId === id) {
                cleanup();
                resolve({ ...current });
                return;
            }
            if (current.chatId !== id || (current.state !== 'loading' && current.state !== 'loaded')) {
                cleanup();
                reject(changedError());
            }
        };
        loadedWaiters.add(check);
        signal?.addEventListener?.('abort', onAbort, { once: true });
    });
}

export function invalidateChatView() {
    replaceChatView();
}

export function isEphemeralChatOutboxRecord(record) {
    return record?.url === '/api/chats/select'
        || /^\/api\/chats\/stream\/(?:start|checkpoint|finish|abort)$/.test(String(record?.url || ''));
}

function openOutbox() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(OUTBOX_DATABASE, 1);
        request.onupgradeneeded = () => {
            const database = request.result;
            if (!database.objectStoreNames.contains(OUTBOX_STORE)) database.createObjectStore(OUTBOX_STORE, { keyPath: 'mutationId' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function outboxWrite(record) {
    if (typeof indexedDB === 'undefined') return;
    const database = await openOutbox();
    try {
        await new Promise((resolve, reject) => {
            const transaction = database.transaction(OUTBOX_STORE, 'readwrite');
            transaction.objectStore(OUTBOX_STORE).put(record);
            transaction.oncomplete = resolve;
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally { database.close(); }
}

async function outboxDelete(mutationId) {
    if (typeof indexedDB === 'undefined') return;
    const database = await openOutbox();
    try {
        await new Promise((resolve, reject) => {
            const transaction = database.transaction(OUTBOX_STORE, 'readwrite');
            transaction.objectStore(OUTBOX_STORE).delete(mutationId);
            transaction.oncomplete = resolve;
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally { database.close(); }
}

async function outboxAll() {
    if (typeof indexedDB === 'undefined') return [];
    const database = await openOutbox();
    try {
        return await new Promise((resolve, reject) => {
            const request = database.transaction(OUTBOX_STORE).objectStore(OUTBOX_STORE).getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    } finally { database.close(); }
}

function enqueue(chatId, action) {
    const previous = queues.get(chatId) || Promise.resolve();
    const next = previous.then(action, action).finally(() => {
        if (queues.get(chatId) === next) queues.delete(chatId);
    });
    queues.set(chatId, next);
    return next;
}

async function post(url, body, headers) {
    const response = await fetch(url, { method: 'POST', cache: 'no-cache', headers, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(result.error || `Chat request failed with HTTP ${response.status}.`);
        error.code = result.code;
        error.status = response.status;
        error.details = result.details;
        throw error;
    }
    return result;
}

export function beginChatLoad(name = '', chatId = '') {
    replaceChatView();
    const nextChatId = String(chatId || '');
    if (!nextChatId || nextChatId !== campaignChatId) {
        resetCampaignView(nextChatId);
    }
    current = { chatId: nextChatId, name: String(name || ''), revision: 0,
        loadToken: '', state: 'loading', conflict: null };
}

export function failChatLoad(error) {
    replaceChatView();
    if (current.chatId) redoCounts.delete(current.chatId);
    current = { ...current, state: 'failed', conflict: error || null, revision: 0, loadToken: '' };
    resetCampaignView('');
}

export function setLoadedChatIdentity(identity) {
    const nextChatId = String(identity?.chatId || '');
    if (current.chatId !== nextChatId) replaceChatView();
    if (nextChatId !== campaignChatId) resetCampaignView(nextChatId);
    current = {
        chatId: nextChatId,
        name: String(identity?.name || ''),
        revision: Number(identity?.revision || 0),
        loadToken: String(identity?.loadToken || ''),
        state: 'loaded',
        conflict: null,
    };
    if (current.chatId && Number.isSafeInteger(identity?.redoCount)) {
        setChatRedoCount(current.chatId, identity.redoCount);
    }
    notifyLoadedWaiters();
    return getChatIdentity();
}

export function clearChatIdentity() {
    replaceChatView();
    if (current.chatId) redoCounts.delete(current.chatId);
    current = { chatId: '', name: '', revision: 0, loadToken: '', state: 'unloaded', conflict: null };
    resetCampaignView('');
}

export function getChatIdentity() {
    return { ...current };
}

export function ensureStableMessageIds(messages) {
    for (const message of messages || []) {
        if (!message.message_id) message.message_id = generateUuid();
    }
    return messages;
}

/** Streaming placeholders live in chat_stream_drafts, not committed chat_messages. */
export function omitStreamingPlaceholders(messages) {
    return (messages || []).filter(message => {
        if (!message?.extra?.streaming) return true;
        return Boolean(String(message.mes || '').trim());
    });
}

export async function createSqliteChat({ kind, ownerKey, name, metadata, messages, headers, activate = true, world,
    chatId = generateUuid(), mutationId = generateUuid(), signal, preferenceSource }) {
    await flushStateSaves();
    signal?.throwIfAborted();
    const body = { chatId, kind, ownerKey, name, metadata, messages: ensureStableMessageIds(messages), mutationId, preferenceSource,
        ...(world ? { world } : {}) };
    await outboxWrite({ mutationId, url: '/api/chats/create', body, chatId, createdAt: Date.now() });
    const result = await post('/api/chats/create', body, headers);
    if (result.chatId !== chatId || typeof result.name !== 'string' || !Number.isSafeInteger(result.revision) || result.revision < 1
        || typeof result.loadToken !== 'string' || !result.loadToken) throw new Error('Chat creation could not be verified.');
    await outboxDelete(mutationId);
    if (activate && !signal?.aborted) setLoadedChatIdentity(result);
    return result;
}

export async function branchSqliteChat({ name, throughMessageId, branchMessagePayload, headers, identity = getChatIdentity(), simulationCopy = false }) {
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken || identity.revision < 1) {
        throw new Error('A successfully loaded source chat is required to create a branch.');
    }
    const mutationId = generateUuid();
    const targetChatId = generateUuid();
    let throughVariantId;
    if (!simulationCopy) {
        const variants = await post('/api/chats/variants/list', { chatId: identity.chatId, messageId: throughMessageId }, headers);
        throughVariantId = Number.isSafeInteger(branchMessagePayload?.swipe_id)
            ? variants.variants.find(variant => variant.swipeId === branchMessagePayload.swipe_id)?.variantId : variants.selectedVariantId;
        if (!throughVariantId) throw new Error('The requested branch swipe is no longer available. Reload before branching.');
    }
    const body = { sourceChatId: identity.chatId, targetChatId, name, throughMessageId, throughVariantId, branchMessagePayload,
        expectedRevision: identity.revision, loadToken: identity.loadToken, mutationId, ...(simulationCopy && { simulationCopy }) };
    await outboxWrite({ mutationId, url: '/api/chats/branch', body, chatId: identity.chatId, createdAt: Date.now() });
    const result = await post('/api/chats/branch', body, headers);
    await outboxDelete(mutationId);
    return result;
}

/** A captured leaf patch retries one envelope; it never advances its base to a newer chat revision. */
export function createSqliteChatMetadataPatch({ patch, headers, identity = getChatIdentity(), signal = getChatViewSignal(), mutationId = generateUuid() }) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length
        || Object.keys(patch).some(key => ['__proto__', 'constructor', 'prototype', 'storage'].includes(key))) throw new TypeError('Explicit chat metadata fields are required.');
    return createCapturedChatCommit({ operations: [{ type: 'metadata.patch', patch }], headers, identity, signal, mutationId });
}

/** Commit one message; keep this captured envelope for an uncertain retry. */
export function createSqliteChatMessageAppend({ message, levelUpUpdate, replaceLevelUp = false, headers, identity = getChatIdentity(), signal = getChatViewSignal(), mutationId = generateUuid() }) {
    if (!message || typeof message !== 'object' || Array.isArray(message)
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(message.message_id)) {
        throw new TypeError('A message with an immutable UUID is required.');
    }
    const { message_id: messageId, ...payload } = message;
    const type = replaceLevelUp ? 'level-up.replace' : levelUpUpdate ? 'level-up.append' : 'message.append';
    return createCapturedChatCommit({ operations: [{ type, messageId, clientId: replaceLevelUp ? undefined : messageId, payload, levelUpUpdate }],
        headers, identity, signal, mutationId, validate: result => (replaceLevelUp || result.createdMessageIds?.[messageId] === messageId)
            && result.affectedMessageIds?.includes(messageId) });
}

export function reconcileSqlitePendingLevelUp({ headers, identity = getChatIdentity(), signal = getChatViewSignal() } = {}) {
    return createCapturedChatCommit({ operations: [{ type: 'level-up.reconcile' }], headers, identity, signal, mutationId: generateUuid() }).commit();
}

function createCapturedChatCommit({ operations, headers, identity, signal, mutationId, validate = () => true }) {
    identity = { ...identity };
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken || !Number.isSafeInteger(identity.revision) || identity.revision < 1) {
        throw Object.assign(new Error('A loaded chat is required to commit a chat change.'), { code: 'LOAD_TOKEN_REQUIRED' });
    }
    const body = { chatId: identity.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken, mutationId,
        operations: JSON.parse(JSON.stringify(operations)) };
    const currentView = () => !signal.aborted && current.chatId === body.chatId && current.state === 'loaded';
    let running, completed;
    return { commit() {
        if (completed) return Promise.resolve(completed);
        if (running) return running;
        running = enqueue(body.chatId, async () => {
            if (!currentView()) throw Object.assign(new Error('The chat changed before its captured commit.'), { code: 'CHAT_CHANGED' });
            if (current.revision !== body.expectedRevision) throw Object.assign(new Error('Reload the changed chat before applying this captured commit.'), { code: 'REVISION_CONFLICT', status: 409 });
            await outboxWrite({ mutationId, url: '/api/chats/commit', body, chatId: body.chatId, createdAt: Date.now() });
            try {
                const result = await post('/api/chats/commit', body, headers);
                if (result.chatId !== body.chatId || result.revision !== body.expectedRevision + 1 || typeof result.loadToken !== 'string' || !result.loadToken || !validate(result)) {
                    throw new Error('Invalid chat commit acknowledgement. Reload before editing.');
                }
                await outboxDelete(mutationId);
                const detached = !currentView() || current.revision !== body.expectedRevision;
                if (!detached) setLoadedChatIdentity({ ...identity, ...result });
                completed = { ...result, detached };
                return completed;
            } catch (error) {
                if (error.status === 409 && currentView()) current = { ...current, state: 'conflict', conflict: error };
                throw error;
            }
        }).finally(() => { running = null; });
        return running;
    } };
}

/** Metadata writes cannot delete or replace messages, including on a new empty chat. */
export async function saveSqliteChatMetadata({ metadata, headers, identity = getChatIdentity() }) {
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken || identity.revision < 1) {
        const error = new Error('Chat metadata save rejected because no successfully loaded SQLite revision is active.');
        error.code = 'LOAD_TOKEN_REQUIRED';
        throw error;
    }
    const snapshot = JSON.parse(JSON.stringify(metadata));
    return enqueue(identity.chatId, async () => {
        const live = getChatIdentity();
        if (live.chatId !== identity.chatId || live.state !== 'loaded') throw new Error('The active chat changed before its metadata save began.');
        const mutationId = generateUuid();
        const body = { chatId: live.chatId, expectedRevision: live.revision, loadToken: live.loadToken, mutationId,
            operations: [{ type: 'metadata.replace', metadata: snapshot }] };
        await outboxWrite({ mutationId, url: '/api/chats/commit', body, chatId: live.chatId, createdAt: Date.now() });
        try {
            const result = await post('/api/chats/commit', body, headers);
            await outboxDelete(mutationId);
            if (current.chatId === live.chatId && current.state === 'loaded') setLoadedChatIdentity({ ...live, ...result });
            return result;
        } catch (error) {
            if (error.status === 409 && current.chatId === live.chatId) current = { ...current, state: 'conflict', conflict: error };
            throw error;
        }
    });
}

export async function saveSqliteChatSnapshot({ messages, metadata, headers, allowClear = false, signal = getChatViewSignal(), reviewRewind }) {
    const identity = { ...getChatIdentity() };
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken || identity.revision < 1) {
        const error = new Error('Chat save rejected because no successfully loaded SQLite revision is active.');
        error.code = 'LOAD_TOKEN_REQUIRED';
        throw error;
    }
    ensureStableMessageIds(messages);
    const snapshotMessages = JSON.parse(JSON.stringify(omitStreamingPlaceholders(messages)));
    const snapshotMetadata = metadata === undefined ? undefined : JSON.parse(JSON.stringify(metadata));
    return enqueue(identity.chatId, async () => {
        const assertCurrent = () => {
            const live = getChatIdentity();
            if (signal.aborted || live.chatId !== identity.chatId || live.state !== 'loaded') {
                throw new Error('The active chat changed before its save began.');
            }
            if (live.revision !== identity.revision || live.loadToken !== identity.loadToken) {
                throw Object.assign(new Error('Reload the changed chat before applying this captured snapshot.'), {
                    code: 'REVISION_CONFLICT', status: 409,
                });
            }
        };
        assertCurrent();
        const header = { chat_metadata: snapshotMetadata, user_name: 'unused', character_name: 'unused' };
        async function sendSnapshot(keepRewindConflicts) {
            assertCurrent();
            const mutationId = generateUuid();
            const body = {
                keepRewindConflicts,
                chatId: identity.chatId,
                expectedRevision: identity.revision,
                loadToken: identity.loadToken,
                mutationId,
                chat: [header, ...snapshotMessages],
                clearConfirmation: allowClear ? 'CLEAR_CHAT' : undefined,
            };
            await outboxWrite({ mutationId, url: '/api/chats/save', body, chatId: identity.chatId, createdAt: Date.now() });
            assertCurrent();
            try {
                const result = await post('/api/chats/save', body, headers);
                if (result.chatId !== identity.chatId || result.revision !== identity.revision + 1 || typeof result.loadToken !== 'string' || !result.loadToken) {
                    throw new Error('Invalid chat save acknowledgement. Reload before editing.');
                }
                await outboxDelete(mutationId);
                const active = getChatIdentity();
                if (!signal.aborted && active.chatId === identity.chatId && active.state === 'loaded'
                    && active.revision === identity.revision && active.loadToken === identity.loadToken) {
                    setLoadedChatIdentity({ ...identity, ...result });
                }
                return result;
            } catch (error) {
                if (error.status === 409 && error.code === 'CHAT_REWIND_CONFLICT') {
                    // The server explicitly rejected this deletion with the loaded revision still valid.
                    await outboxDelete(mutationId);
                    const { token, fields } = error.details || {};
                    if (!keepRewindConflicts && reviewRewind && token && fields?.length && !signal.aborted) {
                        if (!await reviewRewind(fields)) return { cancelled: true };
                        const active = getChatIdentity();
                        if (signal.aborted || active.state !== 'loaded' || active.chatId !== identity.chatId
                            || active.revision !== identity.revision || active.loadToken !== identity.loadToken) {
                            throw new Error('The active chat changed during rewind review.');
                        }
                        return sendSnapshot(token);
                    }
                } else if (error.status === 409 && !signal.aborted && current.chatId === identity.chatId) {
                    current = { ...current, state: 'conflict', conflict: error };
                }
                throw error;
            }
        }
        return sendSnapshot();
    });
}

export async function redoSqliteChatRewind({ headers, signal = getChatViewSignal() }) {
    const identity = getChatIdentity();
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken || identity.revision < 1) {
        throw new Error('A loaded chat is required to redo a rewind.');
    }
    return enqueue(identity.chatId, async () => {
        signal?.throwIfAborted();
        const live = getChatIdentity();
        if (live.chatId !== identity.chatId || live.state !== 'loaded') {
            throw new Error('The active chat changed before redo began.');
        }
        const mutationId = generateUuid();
        const body = {
            chatId: live.chatId,
            expectedRevision: live.revision,
            loadToken: live.loadToken,
            mutationId,
        };
        let result;
        try {
            result = await post('/api/chats/redo-rewind', body, headers);
        } catch (error) {
            if (error?.code === 'CHAT_REDO_EMPTY') setChatRedoCount(live.chatId, 0);
            throw error;
        }
        if (result.chatId !== live.chatId || result.revision !== live.revision + 1
            || typeof result.loadToken !== 'string' || !result.loadToken) {
            throw new Error('Invalid chat redo acknowledgement. Reload before editing.');
        }
        if (current.chatId === live.chatId && current.state === 'loaded') {
            setLoadedChatIdentity({ ...live, ...result });
        }
        return result;
    });
}

export async function selectSqliteChat({ headers, identity = getChatIdentity() }) {
    const mutationId = generateUuid();
    const body = { chatId: identity.chatId, expectedRevision: identity.revision,
        loadToken: identity.loadToken, mutationId };
    await outboxWrite({ mutationId, url: '/api/chats/select', body, chatId: identity.chatId, createdAt: Date.now() });
    try {
        return await post('/api/chats/select', body, headers);
    } finally {
        // Current-chat selection is a replaceable owner preference, not chat
        // content. A later load selects the right chat again, so a rejected or
        // interrupted selection must never become a permanent recovery item.
        try { await outboxDelete(mutationId); }
        catch (error) { console.warn('Could not clear the transient chat-selection outbox record.', error); }
    }
}

/** Resolve a UI swipe slot to an immutable server variant and select it atomically. */
export async function selectSqliteMessageSwipe({ messageId, swipeId, headers }) {
    const identity = getChatIdentity();
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken) {
        throw new Error('A loaded chat is required to select a message swipe.');
    }
    return enqueue(identity.chatId, async () => {
        const live = getChatIdentity();
        if (live.chatId !== identity.chatId || live.state !== 'loaded') {
            throw new Error('The active chat changed before its swipe selection began.');
        }
        const catalog = await post('/api/chats/variants/list', { chatId: live.chatId, messageId }, headers);
        const variant = catalog.variants?.find(item => item.swipeId === swipeId);
        if (!variant) {
            const error = new Error('The selected swipe has no committed server variant. Reload the chat before trying again.');
            error.code = 'MESSAGE_VARIANT_NOT_FOUND';
            throw error;
        }
        const mutationId = generateUuid();
        const body = { chatId: live.chatId, messageId, variantId: variant.variantId,
            expectedRevision: live.revision, loadToken: live.loadToken, mutationId };
        await outboxWrite({ mutationId, url: '/api/chats/variants/select', body,
            chatId: live.chatId, createdAt: Date.now() });
        try {
            const result = await post('/api/chats/variants/select', body, headers);
            await outboxDelete(mutationId);
            if (current.chatId === live.chatId && current.state === 'loaded') {
                setLoadedChatIdentity({ ...live, ...result });
            }
            return result;
        } catch (error) {
            if (error.status === 409 && current.chatId === live.chatId) {
                current = { ...current, state: 'conflict', conflict: error };
            }
            throw error;
        }
    });
}

/** Delete a committed swipe without changing the visible snapshot before acknowledgement. */
export async function deleteSqliteMessageSwipe({ messageId, swipeId, headers }) {
    const identity = getChatIdentity();
    if (identity.state !== 'loaded' || !identity.chatId || !identity.loadToken) {
        throw new Error('A loaded chat is required to delete a message swipe.');
    }
    return enqueue(identity.chatId, async () => {
        const live = getChatIdentity();
        if (live.chatId !== identity.chatId || live.state !== 'loaded') {
            throw new Error('The active chat changed before swipe deletion began.');
        }
        const catalog = await post('/api/chats/variants/list', { chatId: live.chatId, messageId }, headers);
        const variant = catalog.variants?.find(item => item.swipeId === swipeId);
        if (!variant) {
            const error = new Error('This swipe has no committed server variant. Reload the chat before deleting it.');
            error.code = 'MESSAGE_VARIANT_NOT_FOUND';
            throw error;
        }
        const mutationId = generateUuid();
        const body = { chatId: live.chatId, messageId, variantId: variant.variantId,
            expectedRevision: live.revision, loadToken: live.loadToken, mutationId };
        await outboxWrite({ mutationId, url: '/api/chats/variants/delete', body,
            chatId: live.chatId, createdAt: Date.now() });
        try {
            const result = await post('/api/chats/variants/delete', body, headers);
            await outboxDelete(mutationId);
            if (current.chatId === live.chatId && current.state === 'loaded') {
                setLoadedChatIdentity({ ...live, ...result });
            }
            return result;
        } catch (error) {
            if (error.status === 409 && current.chatId === live.chatId) {
                current = { ...current, state: 'conflict', conflict: error };
            }
            throw error;
        }
    });
}

export async function renameSqliteChat({ name, headers, identity = getChatIdentity() }) {
    const mutationId = generateUuid();
    const body = { chatId: identity.chatId, name, expectedRevision: identity.revision,
        loadToken: identity.loadToken, mutationId };
    await outboxWrite({ mutationId, url: '/api/chats/rename', body, chatId: identity.chatId, createdAt: Date.now() });
    let result;
    try {
        result = await post('/api/chats/rename', body, headers);
    } catch (error) {
        if (error.code === 'CHAT_NAME_CONFLICT') await outboxDelete(mutationId);
        throw error;
    }
    await outboxDelete(mutationId);
    if (current.chatId === identity.chatId && current.revision === identity.revision) setLoadedChatIdentity({ ...identity, ...result });
    return result;
}

function deleteRefused(error) {
    return [400, 404, 409, 428].includes(error?.status) && !!error.code;
}

export async function deleteSqliteChat({ headers, identity = getChatIdentity(), confirmCancel = null }) {
    const target = { chatId: identity.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken };
    const url = '/api/chats/delete';
    async function attempt(cancelRunIds) {
        const mutationId = generateUuid();
        const body = { ...target, mutationId, cancelRunIds, purge: true };
        await outboxWrite({ mutationId, url, body, chatId: target.chatId, createdAt: Date.now() });
        try {
            const result = await post(url, body, headers);
            if (!result.deleted || result.chatId !== target.chatId) throw new Error('Chat deletion could not be verified.');
            await outboxDelete(mutationId);
            if (current.chatId === target.chatId) clearChatIdentity();
            if (result.retainedReason) globalThis.toastr?.info(`Chat retained for recovery. ${result.retainedReason}`);
            return result;
        } catch (error) {
            // A refused request must not be retried on reload after the user chose to keep the chat.
            // Retain ambiguous network failures for the existing mutation receipt check.
            if (deleteRefused(error)) await outboxDelete(mutationId);
            throw error;
        }
    }

    try {
        return await attempt();
    } catch (error) {
        const runIds = error.details?.runIds;
        if (!confirmCancel || error.code !== 'CHAT_DELETE_CONFIRMATION_REQUIRED' || !Array.isArray(runIds) || !runIds.length) throw error;
        if (!await confirmCancel()) return null;
        return attempt(runIds);
    }
}

export async function reconcileChatOutbox(headers) {
    const pending = await outboxAll();
    const unresolved = [];
    for (const record of pending) {
        try {
            const status = await post('/api/chats/mutation/status', { mutationId: record.mutationId }, headers);
            if (status.committed) {
                await outboxDelete(record.mutationId);
                continue;
            }
            if (isEphemeralChatOutboxRecord(record)) {
                await outboxDelete(record.mutationId);
                continue;
            }
            const result = await post(record.url, record.body, headers);
            await outboxDelete(record.mutationId);
            if (record.url === '/api/chats/delete') {
                if (current.chatId === record.chatId && result.deleted) clearChatIdentity();
            } else if (record.chatId && current.chatId === record.chatId && result?.revision) {
                setLoadedChatIdentity({ ...current, ...result });
            }
        } catch (error) {
            if (isEphemeralChatOutboxRecord(record) || (record.url === '/api/chats/delete' && deleteRefused(error))) {
                await outboxDelete(record.mutationId);
                continue;
            }
            unresolved.push({
                ...record,
                conflict: error?.status === 409,
                error: {
                    message: String(error?.message || 'The pending write could not be verified.'),
                    code: String(error?.code || ''),
                    status: Number(error?.status || 0),
                    details: error?.details || null,
                },
            });
        }
    }
    return unresolved;
}

export async function discardChatOutboxMutations(records) {
    const mutationIds = [...new Set((Array.isArray(records) ? records : [])
        .map(record => typeof record === 'string' ? record : record?.mutationId)
        .filter(Boolean))];
    for (const mutationId of mutationIds) await outboxDelete(mutationId);
    return mutationIds.length;
}
