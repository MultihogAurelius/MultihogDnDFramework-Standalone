import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ launch: vi.fn(), open: vi.fn(), identity: { state: 'unloaded', chatId: '' } }));
vi.mock('../../../multihog/world-library-client.js', () => ({ launchSavedWorld: state.launch }));
vi.mock('../../../chat-state-client.js', () => ({ getChatIdentity: () => state.identity }));

import { createAdventureWorldLauncher } from '../../../multihog/adventure-world-launch.js';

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
