import { getChatIdentity } from '../chat-state-client.js';
import { generateUuid } from './uuid.js';
import { launchSavedWorld } from './world-library-client.js';
import { isDefinitiveMutationError } from './mutation-envelope.js';

// Only explicit character setup launches can carry the empty chat's briefing.
let readBriefing;
export function registerAdventureBriefing(reader) {
    readBriefing = reader;
    return () => { if (readBriefing === reader) readBriefing = null; };
}

function navigationAbort(message = 'The adventure launch was superseded.') {
    return Object.assign(new Error(message), { name: 'AbortError', code: 'ABORTED' });
}

/**
 * Explicitly install a saved world and open only the resulting adventure chat.
 * Each world/revision/name/Narrator key retains its own chat UUID and mutation ID.
 * A navigation generation prevents an older flight from opening or clearing a newer one.
 */
export function createAdventureWorldLauncher({ openChat, fetchImpl } = {}) {
    const pending = new Map(), flights = new Map();
    let generation = 0, activeKey = null, navigation = Promise.resolve();

    function assertCurrent(key, expectedGeneration, signal) {
        if (expectedGeneration !== generation || activeKey !== key) throw navigationAbort();
        signal?.throwIfAborted();
    }

    async function openInstalled(created, avatar, { key, expectedGeneration, signal }) {
        assertCurrent(key, expectedGeneration, signal);
        const run = navigation.then(async () => {
            assertCurrent(key, expectedGeneration, signal);
            if (openChat) return openChat(created, avatar, { signal });
            const { openWorldChat } = await import('./world-packages.js');
            assertCurrent(key, expectedGeneration, signal);
            return openWorldChat({ chatId: created.chatId, name: created.name, avatar }, { forceReload: true, signal });
        });
        navigation = run.catch(() => {});
        const result = await run;
        assertCurrent(key, expectedGeneration, signal);
        return result;
    }

    return {
        async launch({ worldId, revision, name, ownerKey, avatar = '', chatId, reuseFreshChat = false, characterSetup = false,
            expectedChatRevision, loadToken, signal } = {}) {
            if (!worldId || !Number.isInteger(revision) || revision < 1) throw new Error('Select a saved world revision first.');
            if (!ownerKey) throw new Error('Choose a Narrator before launching the adventure.');
            if (reuseFreshChat && !chatId) throw new Error('Choose the fresh chat to reuse before launching the adventure.');
            signal?.throwIfAborted();
            const campaignName = String(name || 'Adventure').trim().slice(0, 200);
            const key = JSON.stringify([worldId, revision, campaignName, ownerKey, chatId || null, reuseFreshChat, characterSetup]);
            const existing = flights.get(key);
            if (existing && activeKey === key && existing.generation === generation && !existing.controller.signal.aborted) {
                return existing.promise;
            }
            if (activeKey !== key) {
                for (const flight of flights.values()) flight.controller.abort();
                generation++;
                activeKey = key;
            }
            const expectedGeneration = generation;
            const controller = new AbortController();
            const forwardAbort = () => controller.abort(signal?.reason);
            signal?.addEventListener('abort', forwardAbort, { once: true });
            if (signal?.aborted) forwardAbort();
            const flightSignal = controller.signal;
            const briefing = characterSetup && !chatId ? readBriefing?.(getChatIdentity()) : null;
            let request = pending.get(key);
            if (!request) {
                request = { key, briefing, chatId: chatId || generateUuid(), mutationId: generateUuid(), created: null,
                    reuseFreshChat, expectedChatRevision, loadToken };
                pending.set(key, request);
            }
            const promise = (async () => {
                try {
                    flightSignal.throwIfAborted();
                    if (!request.created) {
                        const launched = await launchSavedWorld({
                            worldId, expectedWorldRevision: revision, name: campaignName, ownerKey,
                            chatId: request.chatId, mutationId: request.mutationId,
                            reuseFreshChat: request.reuseFreshChat,
                            ...(request.reuseFreshChat ? {
                                expectedChatRevision: request.expectedChatRevision, loadToken: request.loadToken,
                            } : {}),
                            signal: flightSignal, fetchImpl,
                        });
                        request.created = launched;
                    }
                    assertCurrent(key, expectedGeneration, flightSignal);
                    if (request.briefing) {
                        const { config, onInstalled } = request.briefing;
                        const { configureSpectator, getSpectatorStatus } = await import('./spectator-client.js');
                        const target = request.created.chatId;
                        const options = { signal: flightSignal, fetchImpl };
                        assertCurrent(key, expectedGeneration, flightSignal);
                        try {
                            await configureSpectator({ ...config, chatId: target, expectedSessionRevision: 0 }, options);
                        } catch (error) {
                            // A lost response may have already installed this exact paused briefing.
                            if (error.status !== 409) throw error;
                            const { session } = await getSpectatorStatus(target, options);
                            if (session?.status !== 'paused' || !Object.entries(config).every(([k, v]) => session[k] === v)) throw error;
                        }
                        onInstalled?.(target);
                        request.briefing = null;
                        assertCurrent(key, expectedGeneration, flightSignal);
                    }
                    const opened = await openInstalled(request.created, avatar, { key, expectedGeneration, signal: flightSignal });
                    assertCurrent(key, expectedGeneration, flightSignal);
                    const identity = getChatIdentity();
                    const openedChatId = opened?.chatId || request.created.chatId;
                    if (identity.state !== 'loaded' || identity.chatId !== openedChatId || (opened?.state && opened.state !== 'loaded')) {
                        throw Object.assign(new Error('The adventure was installed but its chat could not be opened. Use the chat list to open it.'), {
                            code: 'WORLD_LAUNCH_OPEN_FAILED', launched: request.created,
                        });
                    }
                    return identity.chatId === request.created.chatId ? request.created : {
                        ...request.created, chatId: identity.chatId, revision: identity.revision, loadToken: identity.loadToken,
                    };
                } catch (error) {
                    if (!request.created && isDefinitiveMutationError(error)) pending.delete(key);
                    const cancelled = error?.name === 'AbortError' || error?.code === 'ABORTED';
                    if (request.created && !cancelled && !error?.launched && error && typeof error === 'object') {
                        // Preserve the installed identity for draft recovery and
                        // retry. Cancellation/supersession must not retarget it.
                        error.launched = request.created;
                    }
                    throw error;
                }
            })();
            flights.set(key, { promise, generation: expectedGeneration, controller });
            try { return await promise; } finally {
                signal?.removeEventListener('abort', forwardAbort);
                if (flights.get(key)?.promise === promise) flights.delete(key);
            }
        },
        pending: key => key ? pending.get(key) : [...pending.values()],
    };
}
