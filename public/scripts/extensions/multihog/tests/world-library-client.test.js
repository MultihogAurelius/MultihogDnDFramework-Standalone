import { beforeEach, expect, it, vi } from 'vitest';
import { multihogFetchJson } from '../../../multihog/api-fetch.js';
import {
    deleteSavedWorld, duplicateSavedWorld, exportWorldSimulation, isCurrentWorldPreview, launchSavedWorld, listSavedWorlds,
    previewSavedWorld, readSavedWorldFile, renameSavedWorld, requireWorldExportReceipt,
} from '../../../multihog/world-library-client.js';

vi.mock('../../../multihog/api-fetch.js', () => ({ multihogFetchJson: vi.fn() }));

beforeEach(() => { multihogFetchJson.mockReset(); });

it('uses saved-world UUID and revision contracts for picker and manager operations', async () => {
    multihogFetchJson.mockResolvedValue({ worlds: [{ id: 'world-a', title: 'A', revision: 2 }] });
    await expect(listSavedWorlds()).resolves.toEqual([{ id: 'world-a', title: 'A', revision: 2 }]);
    expect(multihogFetchJson).toHaveBeenLastCalledWith('/api/multihog/worlds/list', expect.objectContaining({ method: 'POST' }), expect.any(Function));

    multihogFetchJson.mockResolvedValue({ package: { id: 'world-a' }, revision: 2 });
    await previewSavedWorld('world-a', 2);
    expect(multihogFetchJson).toHaveBeenLastCalledWith('/api/multihog/worlds/preview', expect.objectContaining({
        body: JSON.stringify({ worldId: 'world-a', expectedRevision: 2 }),
    }), expect.any(Function));

    multihogFetchJson.mockResolvedValue({ chatId: 'chat-a' });
    await launchSavedWorld({ worldId: 'world-a', expectedWorldRevision: 2, name: 'Adventure', ownerKey: 'GM', chatId: 'chat-a', mutationId: 'launch-1' });
    expect(multihogFetchJson).toHaveBeenLastCalledWith('/api/multihog/worlds/launch', expect.objectContaining({
        body: JSON.stringify({ worldId: 'world-a', expectedWorldRevision: 2, name: 'Adventure', ownerKey: 'GM',
            chatId: 'chat-a', mutationId: 'launch-1', reuseFreshChat: false }),
    }), expect.any(Function));

    multihogFetchJson.mockResolvedValue({});
    await renameSavedWorld('world-a', 'Renamed', 2, { mutationId: 'rename-1' });
    await duplicateSavedWorld('world-a', 2, { mutationId: 'duplicate-1' });
    await deleteSavedWorld('world-a', 2, { mutationId: 'delete-1' });
    expect(multihogFetchJson.mock.calls.map(call => call[0])).toEqual([
        '/api/multihog/worlds/list', '/api/multihog/worlds/preview', '/api/multihog/worlds/launch',
        '/api/multihog/worlds/rename', '/api/multihog/worlds/duplicate', '/api/multihog/worlds/delete',
    ]);
});

it('rejects late preview responses after switching or cancelling a draft', () => {
    const a = { worldId: 'a', revision: 1 }, b = { worldId: 'b', revision: 4 };
    expect(isCurrentWorldPreview({ selection: a, requestId: 1, currentSelection: b, currentRequestId: 2 })).toBe(false);
    expect(isCurrentWorldPreview({ selection: a, requestId: 1, currentSelection: a, currentRequestId: 2 })).toBe(false);
    expect(isCurrentWorldPreview({ selection: a, requestId: 2, currentSelection: null, currentRequestId: 3 })).toBe(false);
    expect(isCurrentWorldPreview({ selection: a, requestId: 2, currentSelection: a, currentRequestId: 2 })).toBe(true);
});

it('accepts only full library files at the import boundary', async () => {
    const file = { size: 100, text: async () => JSON.stringify({ format: 'multihog-world', version: 1 }) };
    await expect(readSavedWorldFile(file)).rejects.toMatchObject({ code: 'SCENARIO_V1_COMPATIBILITY_REQUIRED' });
    const full = { size: 100, text: async () => JSON.stringify({ format: 'multihog-world-library' }) };
    await expect(readSavedWorldFile(full)).resolves.toEqual({ format: 'multihog-world-library' });
});

it('verifies export receipts before acknowledging a saved world', () => {
    expect(() => requireWorldExportReceipt({ world: { format: 'multihog-world', version: 1, id: 'world-a', revision: 1 } })).toThrow('could not be verified');
    expect(() => requireWorldExportReceipt({ world: { format: 'multihog-world-library', version: 1, id: 'world-a', revision: 0 } })).toThrow('could not be verified');
    const receipt = { world: { format: 'multihog-world-library', version: 1, id: 'world-a', revision: 2 } };
    expect(requireWorldExportReceipt(receipt)).toBe(receipt);
});

it('sends the complete independent export revision fingerprint', async () => {
    multihogFetchJson.mockResolvedValue({ world: { format: 'multihog-world-library', version: 1, id: 'world-a', revision: 2 } });
    await exportWorldSimulation({
        worldId: 'world-a', expectedWorldRevision: 3, expectedScopeRevision: 4, expectedGlobalRevision: 5,
        componentRevisions: { map: 6 }, bookRevisions: { locations: 7 }, name: 'Evolved', mutationId: 'export-1',
    });
    expect(multihogFetchJson).toHaveBeenCalledWith('/api/multihog/worlds/simulation/export', expect.objectContaining({
        body: JSON.stringify({
            worldId: 'world-a', expectedWorldRevision: 3, expectedScopeRevision: 4, expectedGlobalRevision: 5,
            componentRevisions: { map: 6 }, bookRevisions: { locations: 7 }, name: 'Evolved', mutationId: 'export-1',
        }),
    }), expect.any(Function));
});
