import { afterEach, describe, expect, it } from 'vitest';
import {
    beginChatLoad,
    clearChatIdentity,
    failChatLoad,
    getChatCampaignSignal,
    getChatViewSignal,
    setLoadedChatIdentity,
    waitForLoadedChat,
} from '../../../chat-state-client.js';

afterEach(() => {
    clearChatIdentity();
});

describe('chat campaign signal and reload waiter', () => {
    it('keeps getChatCampaignSignal alive across same-chat reload while getChatViewSignal aborts', async () => {
        setLoadedChatIdentity({ chatId: 'camp-1', name: 'One', revision: 1, loadToken: 'tok-1' });
        const campaignSignal = getChatCampaignSignal();
        const viewSignal = getChatViewSignal();

        beginChatLoad('One', 'camp-1');
        expect(viewSignal.aborted).toBe(true);
        expect(campaignSignal.aborted).toBe(false);

        const waiting = waitForLoadedChat('camp-1', campaignSignal);
        setLoadedChatIdentity({ chatId: 'camp-1', name: 'One', revision: 2, loadToken: 'tok-2' });
        const loaded = await waiting;
        expect(loaded).toMatchObject({ chatId: 'camp-1', revision: 2, state: 'loaded' });
        expect(getChatCampaignSignal()).toBe(campaignSignal);
        expect(campaignSignal.aborted).toBe(false);
    });

    it('aborts getChatCampaignSignal and rejects waiter on chat switch, failChatLoad, and clearChatIdentity', async () => {
        setLoadedChatIdentity({ chatId: 'camp-1', name: 'One', revision: 1, loadToken: 'tok-1' });
        const firstSignal = getChatCampaignSignal();
        beginChatLoad('One', 'camp-1');
        const switchWait = waitForLoadedChat('camp-1', firstSignal);
        setLoadedChatIdentity({ chatId: 'camp-2', name: 'Two', revision: 1, loadToken: 'tok-2' });
        expect(firstSignal.aborted).toBe(true);
        await expect(switchWait).rejects.toMatchObject({ code: 'CAMPAIGN_CHANGED' });

        const secondSignal = getChatCampaignSignal();
        beginChatLoad('Two', 'camp-2');
        const failWait = waitForLoadedChat('camp-2', secondSignal);
        failChatLoad(new Error('network error'));
        expect(secondSignal.aborted).toBe(true);
        await expect(failWait).rejects.toMatchObject({ code: 'CAMPAIGN_CHANGED' });

        setLoadedChatIdentity({ chatId: 'camp-3', name: 'Three', revision: 1, loadToken: 'tok-3' });
        const thirdSignal = getChatCampaignSignal();
        beginChatLoad('Three', 'camp-3');
        const clearWait = waitForLoadedChat('camp-3', thirdSignal);
        clearChatIdentity();
        expect(thirdSignal.aborted).toBe(true);
        await expect(clearWait).rejects.toMatchObject({ code: 'CAMPAIGN_CHANGED' });
    });

    it('rejects waitForLoadedChat immediately when chat differs or signal is already aborted', async () => {
        setLoadedChatIdentity({ chatId: 'camp-1', name: 'One', revision: 1, loadToken: 'tok-1' });
        await expect(waitForLoadedChat('other')).rejects.toMatchObject({ code: 'CAMPAIGN_CHANGED' });
        const aborted = new AbortController();
        aborted.abort();
        await expect(waitForLoadedChat('camp-1', aborted.signal)).rejects.toMatchObject({ code: 'CAMPAIGN_CHANGED' });
    });
});
