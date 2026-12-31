import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ launch: vi.fn(), open: vi.fn(), identity: { state: 'unloaded', chatId: '' } }));
vi.mock('../../../multihog/world-library-client.js', () => ({ launchSavedWorld: state.launch }));
vi.mock('../../../chat-state-client.js', () => ({ getChatIdentity: () => state.identity }));

const spectator = vi.hoisted(() => ({ configureSpectator: vi.fn(), getSpectatorStatus: vi.fn() }));
vi.mock('../../../multihog/spectator-client.js', () => spectator);

import { createAdventureWorldLauncher, registerAdventureBriefing } from '../../../multihog/adventure-world-launch.js';

beforeEach(() => {
    state.launch.mockReset();
    state.open.mockReset();
    state.identity = { state: 'unloaded', chatId: '' };
    state.open.mockImplementation(async created => { state.identity = { state: 'loaded', chatId: created.chatId }; });
});

it('reuses the same installation and mutation IDs after an uncertain launch response', async () => {
    state.launch.mockRejectedValueOnce(new Error('response lost'));
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const input = { worldId: 'world-a', revision: 3, name: 'Adventure', ownerKey: 'GM' };
    await expect(launcher.launch(input)).rejects.toThrow('response lost');
    state.launch.mockResolvedValueOnce({ chatId: 'chat-a', name: 'Adventure' });
    await expect(launcher.launch(input)).resolves.toEqual({ chatId: 'chat-a', name: 'Adventure' });
    expect(state.launch).toHaveBeenCalledTimes(2);
    const first = state.launch.mock.calls[0][0], second = state.launch.mock.calls[1][0];
    expect(second.chatId).toBe(first.chatId);
    expect(second.mutationId).toBe(first.mutationId);
    expect(state.open).toHaveBeenCalledTimes(1);
});

it('does not install a second copy when the installed chat needs to be reopened', async () => {
    state.launch.mockResolvedValue({ chatId: 'chat-a', name: 'Adventure' });
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const input = { worldId: 'world-a', revision: 3, name: 'Adventure', ownerKey: 'GM' };
    await launcher.launch(input);
    state.identity = { state: 'unloaded', chatId: '' };
    await launcher.launch(input);
    expect(state.launch).toHaveBeenCalledTimes(1);
    expect(state.open).toHaveBeenCalledTimes(2);
});

it('retains each world envelope across A-B-A navigation', async () => {
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const a = { worldId: 'world-a', revision: 3, name: 'Adventure A', ownerKey: 'GM' };
    const b = { worldId: 'world-b', revision: 4, name: 'Adventure B', ownerKey: 'GM' };
    state.launch.mockRejectedValueOnce(new Error('response lost'));
    await expect(launcher.launch(a)).rejects.toThrow('response lost');
    state.launch.mockResolvedValueOnce({ chatId: 'chat-b', name: 'Adventure B' });
    await launcher.launch(b);
    state.launch.mockResolvedValueOnce({ chatId: 'chat-a-retry', name: 'Adventure A' });
    await launcher.launch(a);
    const aCalls = state.launch.mock.calls.map(call => call[0]).filter(call => call.worldId === 'world-a');
    expect(aCalls).toHaveLength(2);
    expect(aCalls[1].chatId).toBe(aCalls[0].chatId);
    expect(aCalls[1].mutationId).toBe(aCalls[0].mutationId);
    expect(state.identity).toEqual({ state: 'loaded', chatId: 'chat-a-retry' });
});

it('does not open an older flight after a newer world launch', async () => {
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const a = { worldId: 'world-a', revision: 3, name: 'Adventure A', ownerKey: 'GM' };
    const b = { worldId: 'world-b', revision: 4, name: 'Adventure B', ownerKey: 'GM' };
    let resolveA;
    state.launch.mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve; }));
    const firstA = launcher.launch(a);
    await vi.waitFor(() => expect(state.launch).toHaveBeenCalledTimes(1));
    state.launch.mockResolvedValueOnce({ chatId: 'chat-b', name: 'Adventure B' });
    await launcher.launch(b);
    resolveA({ chatId: 'chat-a', name: 'Adventure A' });
    await expect(firstA).rejects.toThrow('superseded');
    expect(state.open).toHaveBeenCalledTimes(1);
    expect(state.identity).toEqual({ state: 'loaded', chatId: 'chat-b' });
});

it('coalesces concurrent double-fire into one installation and one chat opening', async () => {
    state.launch.mockResolvedValue({ chatId: 'chat-a', name: 'Adventure' });
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const input = { worldId: 'world-a', revision: 3, name: 'Adventure', ownerKey: 'GM' };
    const [first, second] = await Promise.all([launcher.launch(input), launcher.launch(input)]);
    expect(first).toEqual(second);
    expect(state.launch).toHaveBeenCalledTimes(1);
    expect(state.open).toHaveBeenCalledTimes(1);
});

it('does not open a chat when cancellation resolves after a late launch response', async () => {
    let resolveLaunch;
    state.launch.mockImplementationOnce(() => new Promise(resolve => { resolveLaunch = resolve; }));
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const controller = new AbortController();
    const input = { worldId: 'world-a', revision: 3, name: 'Adventure', ownerKey: 'GM', signal: controller.signal };
    const pending = launcher.launch(input);
    await vi.waitFor(() => expect(state.launch).toHaveBeenCalledTimes(1));
    controller.abort();
    resolveLaunch({ chatId: 'chat-a', name: 'Adventure' });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(state.open).not.toHaveBeenCalled();
    expect(state.identity).toEqual({ state: 'unloaded', chatId: '' });
});

it('retains the installed chat when opening fails so retry cannot duplicate it', async () => {
    state.launch.mockResolvedValue({ chatId: 'chat-a', name: 'Adventure' });
    state.open.mockRejectedValueOnce(new Error('opening failed'));
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const input = { worldId: 'world-a', revision: 3, name: 'Adventure', ownerKey: 'GM' };
    await expect(launcher.launch(input)).rejects.toMatchObject({ launched: { chatId: 'chat-a' } });
    state.open.mockImplementationOnce(async created => { state.identity = { state: 'loaded', chatId: created.chatId }; });
    await expect(launcher.launch(input)).resolves.toEqual({ chatId: 'chat-a', name: 'Adventure' });
    expect(state.launch).toHaveBeenCalledTimes(1);
});

it('does not return an aborted same-key flight to a retry', async () => {
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const input = { worldId: 'world-a', revision: 3, name: 'Adventure', ownerKey: 'GM' };
    const controller = new AbortController();
    state.launch.mockImplementationOnce(({ signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }));
    const first = launcher.launch({ ...input, signal: controller.signal });
    await vi.waitFor(() => expect(state.launch).toHaveBeenCalledTimes(1));
    const firstRejection = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    state.launch.mockResolvedValueOnce({ chatId: 'chat-a-retry', name: 'Adventure' });
    const retry = launcher.launch(input);
    await firstRejection;
    await expect(retry).resolves.toEqual({ chatId: 'chat-a-retry', name: 'Adventure' });
    expect(state.launch).toHaveBeenCalledTimes(2);
    expect(state.open).toHaveBeenCalledTimes(1);
});

it('forwards an explicit fresh-chat reuse contract', async () => {
    state.launch.mockResolvedValue({ chatId: 'fresh-chat', name: 'Adventure' });
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    await launcher.launch({ worldId: 'world-a', revision: 3, name: 'Adventure', ownerKey: 'GM',
        chatId: 'fresh-chat', reuseFreshChat: true, expectedChatRevision: 1, loadToken: 'fresh-token' });
    expect(state.launch).toHaveBeenCalledWith(expect.objectContaining({
        chatId: 'fresh-chat', reuseFreshChat: true, expectedChatRevision: 1, loadToken: 'fresh-token',
    }));
});

it('adopts a canonical chat identity returned by the fenced opener', async () => {
    state.launch.mockResolvedValue({ chatId: 'requested-chat', name: 'Adventure' });
    state.open.mockImplementationOnce(async () => {
        state.identity = { state: 'loaded', chatId: 'canonical-chat', name: 'Adventure' };
        return state.identity;
    });
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const opened = await launcher.launch({ worldId: 'world-a', revision: 3, name: 'Adventure', ownerKey: 'GM' });
    expect(opened).toMatchObject({ chatId: 'canonical-chat' });
    expect(state.identity.chatId).toBe('canonical-chat');
});

it('aborts an in-flight chat opening when a newer launch fails', async () => {
    const launcher = createAdventureWorldLauncher({ openChat: state.open });
    const a = { worldId: 'world-a', revision: 3, name: 'Adventure A', ownerKey: 'GM' };
    const b = { worldId: 'world-b', revision: 4, name: 'Adventure B', ownerKey: 'GM' };
    state.launch.mockResolvedValueOnce({ chatId: 'chat-a', name: 'Adventure A' });
    state.open.mockImplementationOnce((created, avatar, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }));
    const firstA = launcher.launch(a);
    await vi.waitFor(() => expect(state.open).toHaveBeenCalledTimes(1));
    state.launch.mockRejectedValueOnce(new Error('B failed'));
    await expect(launcher.launch(b)).rejects.toThrow('B failed');
    await expect(firstA).rejects.toMatchObject({ name: 'AbortError' });
    expect(state.identity).toEqual({ state: 'unloaded', chatId: '' });
    expect(state.open).toHaveBeenCalledTimes(1);
});

it('installs only a paused briefing before opening a new B-Spec adventure, once across reopen', async () => {
    const input = { worldId: 'world', revision: 1, name: 'Expedition', ownerKey: 'GM', characterSetup: true };
    const briefing = { preset: 'competitive', objective: 'Rescue Gwen', orders: 'Avoid combat', delayMs: 2000, turnLimit: 12 };
    const onInstalled = vi.fn();
    const unregister = registerAdventureBriefing(() => ({ config: briefing, onInstalled }));
    try {
        spectator.configureSpectator.mockReset().mockResolvedValue({});
        state.launch.mockResolvedValueOnce({ chatId: 'new-campaign' });
        state.open.mockRejectedValueOnce(new Error('offline'));
        const launcher = createAdventureWorldLauncher({ openChat: state.open });
        await expect(launcher.launch(input)).rejects.toThrow('offline');
        await launcher.launch(input);
        expect(spectator.configureSpectator).toHaveBeenCalledExactlyOnceWith({
            ...briefing, expectedSessionRevision: 0, chatId: 'new-campaign',
        }, expect.any(Object));
        expect(spectator.configureSpectator).toHaveBeenCalledBefore(state.open);
        expect(onInstalled).toHaveBeenCalledExactlyOnceWith('new-campaign');
        state.launch.mockResolvedValueOnce({ chatId: 'independent' });
        await launcher.launch({ ...input, characterSetup: false });
        expect(spectator.configureSpectator).toHaveBeenCalledTimes(1);
    } finally { unregister(); }
});

it('recovers a lost briefing acknowledgement only for an identical paused session', async () => {
    const input = { worldId: 'world', revision: 1, ownerKey: 'GM', characterSetup: true };
    const unregister = registerAdventureBriefing(() => ({ config: { orders: 'Scout' } }));
    try {
        spectator.configureSpectator.mockReset().mockRejectedValue(Object.assign(new Error('conflict'), { status: 409 }));
        spectator.getSpectatorStatus.mockResolvedValueOnce({ session: { status: 'paused', orders: 'Escape' } })
            .mockResolvedValueOnce({ session: { status: 'paused', orders: 'Scout' } });
        state.launch.mockResolvedValueOnce({ chatId: 'new-campaign' });
        const launcher = createAdventureWorldLauncher({ openChat: state.open });
        await expect(launcher.launch(input)).rejects.toThrow('conflict');
        expect(state.open).not.toHaveBeenCalled();
        await launcher.launch(input);
        expect(state.open).toHaveBeenCalledOnce();
        expect(state.launch).toHaveBeenCalledOnce();
    } finally { unregister(); }
});
