import { describe, expect, it, vi } from 'vitest';
import { createSpectatorController } from '../../../multihog/spectator-controller.js';

function setup() {
    const client = {
        getSpectatorStatus: vi.fn(async chatId => ({ session: { chatId, status: 'inactive', revision: 0 } })),
        controlSpectator: vi.fn(async ({ chatId, action }) => ({
            session: { chatId, status: action === 'open' ? 'paused' : 'inactive', revision: 1 },
        })),
        requestSpectatorDecision: vi.fn(),
    };
    const storage = new Map();
    const controller = createSpectatorController({
        client, storage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    });
    return { client, controller };
}

describe('campaign play mode', () => {
    it('briefs a paused Pilot without playing and keeps the mode after the drawer closes', async () => {
        const { controller, client } = setup();
        await controller.open('a');
        await controller.openSpectatorPanel();
        expect(controller.getState()).toMatchObject({ drawerOpen: true, session: { status: 'paused' } });
        await controller.setAdvanceMode('auto', { start: false });
        expect(controller.getState().advanceMode).toBe('auto');
        expect(client.controlSpectator).toHaveBeenCalledOnce();
        controller.setDrawerOpen(false);
        expect(controller.getState().session.status).toBe('paused');
        expect(client.requestSpectatorDecision).not.toHaveBeenCalled();
        await controller.takeOver();
        expect(controller.getState()).toMatchObject({ drawerOpen: false, session: { status: 'inactive' } });
    });

    it('does not let a stale status restore Direct after a confirmed takeover', async () => {
        const { controller, client } = setup();
        await controller.open('a');
        await controller.openSpectatorPanel();
        const delayed = Promise.withResolvers();
        client.getSpectatorStatus.mockReturnValueOnce(delayed.promise);
        const reading = controller.refreshStatus();
        client.controlSpectator.mockResolvedValueOnce({ session: { chatId: 'a', status: 'inactive', revision: 2 } });
        await controller.takeOver();
        delayed.resolve({ session: { chatId: 'a', status: 'paused', revision: 1 } });
        await reading;
        expect(controller.getState().session.status).toBe('inactive');
    });

    it('discards delayed briefing responses after switching campaigns', async () => {
        const { controller, client } = setup();
        await controller.open('a');
        const delayed = Promise.withResolvers();
        client.controlSpectator.mockReturnValueOnce(delayed.promise);
        const opening = controller.openSpectatorPanel();
        await controller.open('b');
        delayed.resolve({ session: { chatId: 'a', status: 'paused', orders: 'Private' } });
        await opening;
        expect(controller.getState()).toMatchObject({
            chatId: 'b', drawerOpen: false, busy: false, session: { chatId: 'b', status: 'inactive' },
        });
    });
});
