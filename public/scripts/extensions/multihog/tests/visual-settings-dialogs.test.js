import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const services = vi.hoisted(() => ({
    state: {},
    identity: {},
    signal: null,
    visualRevision: 0,
    popup: vi.fn(),
    inspect: vi.fn(),
    promptChar: vi.fn(),
    promptNpc: vi.fn(),
    promptLoc: vi.fn(),
    direct: vi.fn(),
    promptPopup: vi.fn(),
    refreshDb: vi.fn(),
    refreshRecords: vi.fn(),
    refreshRendered: vi.fn(),
    capturePortraitEditor: vi.fn(),
    captureLocationEditor: vi.fn(),
    toast: vi.fn(),
}));

vi.mock('../../../popup.js', () => ({ callGenericPopup: services.popup, POPUP_TYPE: { CONFIRM: 2, CROP: 5 } }));
vi.mock('../../../multihog/visual-state.js', () => ({ readVisualState: () => services.state }));
vi.mock('../../../extensions/multihog/portraits.js', () => ({
    captureImageContext: () => ({
        chatId: services.identity.chatId,
        expectedChatRevision: services.identity.revision,
        expectedVisualRevision: null,
        target: null,
        source: 'native',
        model: '',
    }),
    capturePortraitReferenceEditor: services.capturePortraitEditor,
    captureLocationReferenceEditor: services.captureLocationEditor,
    imageGenToast: services.toast,
    generateNpcPortraitPrompt: services.promptNpc,
    generatePortraitPrompt: services.promptChar,
    generatePortraitDirect: services.direct,
    showPortraitPromptPopup: services.promptPopup,
    normalizeLocationPath: value => String(value || '').trim(),
    resolveLocationImageWithMeta: () => ({ src: '', resolvedPath: '' }),
    scaleImageToLandscape: async value => value,
    generateLocationImagePrompt: services.promptLoc,
}));
vi.mock('../../../chat-state-client.js', () => ({
    getChatViewSignal: () => services.signal,
    getChatCampaignSignal: () => services.signal,
    getChatIdentity: () => services.identity,
    waitForLoadedChat: async chatId => ({ ...services.identity, chatId, state: 'loaded' }),
}));
vi.mock('../../../multihog/memo-actor-rename.js', () => ({ createMemoActorRename: () => null, showMemoActorRename: vi.fn() }));
vi.mock('../../../extensions/multihog/portrait-storage.js', () => ({ lookupCustomPortraitSrc: () => '' }));
vi.mock('../../../extensions/multihog/memo-processor.js', () => ({ escapeHtml: value => String(value || '') }));
vi.mock('../src/ui/panel/campaign-records-controller.js', () => ({ refreshCampaignRecordsView: services.refreshRecords }));
vi.mock('../../../multihog/image-file.js', () => ({ fileToDataUrl: vi.fn() }));
vi.mock('../../../multihog/retained-image-review.js', () => ({ reviewRetainedImage: vi.fn() }));
vi.mock('../../../multihog/tracker-view.js', () => ({ refreshRenderedView: services.refreshRendered }));
vi.mock('../../../multihog/visual-subject-client.js', () => ({ resolveImageSubjectContext: services.inspect }));
vi.mock('../../../multihog/visual-catalog.js', () => ({ captureVisualScan: () => () => {} }));
vi.mock('../src/state/sqlite-state-store.js', () => ({ refreshDatabaseCampaign: services.refreshDb }));

import { showLocationImageSettingsMenu, showPortraitSettingsMenu } from '../../../multihog/visual-settings-dialogs.js';

describe('visual settings dialogs queuing and conflict recovery', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        services.visualRevision = 0;
        services.identity = { state: 'loaded', chatId: 'campaign-1', revision: 1 };
        services.signal = new AbortController().signal;
        services.state = { portraitSkipPromptDialog: true };
        services.popup.mockResolvedValue(4);
        services.refreshRecords.mockResolvedValue(undefined);
        services.refreshDb.mockResolvedValue(undefined);
        services.inspect.mockImplementation(async selector => ({
            chatId: services.identity.chatId,
            expectedChatRevision: services.identity.revision,
            expectedVisualRevision: services.visualRevision,
            source: 'native',
            model: '',
            imageType: selector.kind === 'location' ? 'location' : 'portrait',
            target: { subjectId: selector.entryId || selector.actorId || selector.label || selector.kind, subjectChecksum: 'a'.repeat(64) },
        }));
        services.promptChar.mockImplementation(async (name, context) => {
            if (context.expectedVisualRevision !== services.visualRevision) {
                throw Object.assign(new Error('The portrait editor context changed. Start again from its original campaign.'), { code: 'REVISION_CONFLICT' });
            }
            return `portrait prompt for ${name}`;
        });
        services.promptNpc.mockImplementation(async (name, context) => {
            if (context.expectedVisualRevision !== services.visualRevision) {
                throw Object.assign(new Error('The portrait editor context changed. Start again from its original campaign.'), { code: 'REVISION_CONFLICT' });
            }
            return `npc prompt for ${name}`;
        });
        services.promptLoc.mockImplementation(async (path, context) => {
            if (context.expectedVisualRevision !== services.visualRevision) {
                throw Object.assign(new Error('The portrait editor context changed. Start again from its original campaign.'), { code: 'REVISION_CONFLICT' });
            }
            return `location prompt for ${path}`;
        });
        services.direct.mockImplementation(async (prompt, name, { context }) => {
            if (context.expectedVisualRevision !== services.visualRevision) {
                throw Object.assign(new Error('The visual revision changed.'), { code: 'REVISION_CONFLICT' });
            }
            services.visualRevision++;
            return `managed:${name}:${services.visualRevision}`;
        });
        services.capturePortraitEditor.mockImplementation(() => ({
            retainedImages: [],
            inspectContext: vi.fn(async () => {
                throw Object.assign(new Error('The image editor context changed. Reopen it before applying.'), { code: 'REVISION_CONFLICT' });
            }),
            apply: vi.fn(async () => {
                services.visualRevision++;
            }),
        }));
        services.captureLocationEditor.mockImplementation(() => ({
            retainedImages: [],
            inspectContext: vi.fn(async () => {
                throw Object.assign(new Error('The image editor context changed. Reopen it before applying.'), { code: 'REVISION_CONFLICT' });
            }),
            apply: vi.fn(async () => {
                services.visualRevision++;
            }),
        }));
        vi.stubGlobal('document', {
            getElementById: () => null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('toastr', { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() });
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('queues rapid portrait and location clicks sequentially with advancing visual revisions and zero conflicts', async () => {
        const refresh = vi.fn();
        await Promise.all([
            showPortraitSettingsMenu('Sera', refresh, null, { actorId: 'actor-1' }),
            showPortraitSettingsMenu('Sera', refresh, null, { actorId: 'actor-1' }),
            showPortraitSettingsMenu('Bram', refresh, null, { actorId: 'actor-2' }),
            showLocationImageSettingsMenu('City :: Square', refresh, '', { entryId: 'LOC:1' }),
        ]);

        await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(4));
        expect(services.direct.mock.calls.map(([, , opts]) => opts.context.expectedVisualRevision)).toEqual([0, 1, 2, 3]);
        expect(console.error).not.toHaveBeenCalled();
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    it('still generates after visual.revision advances while the portrait popup is open', async () => {
        const refresh = vi.fn();
        let resolvePopup;
        services.popup.mockImplementationOnce(() => new Promise(resolve => { resolvePopup = resolve; }));

        const menuPromise = showPortraitSettingsMenu('Sera', refresh, null, { actorId: 'actor-1' });
        // Simulate an earlier background image finishing while the dialog stays open.
        services.visualRevision = 5;
        resolvePopup(4);
        await menuPromise;

        await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
        expect(services.direct).toHaveBeenCalledWith('portrait prompt for Sera', 'Sera', {
            context: expect.objectContaining({ expectedVisualRevision: 5 }),
            background: true,
        });
        expect(services.capturePortraitEditor.mock.results[0].value.inspectContext).not.toHaveBeenCalled();
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    it('recovers from a concurrent REVISION_CONFLICT during preview prompt generation and applies via the queue', async () => {
        services.state.portraitSkipPromptDialog = false;
        const refresh = vi.fn();
        services.promptChar
            .mockImplementationOnce(async () => {
                services.visualRevision = 2;
                throw Object.assign(new Error('The portrait editor context changed. Start again from its original campaign.'), { code: 'REVISION_CONFLICT' });
            })
            .mockResolvedValueOnce('Recovered portrait prompt');
        services.promptPopup.mockImplementationOnce(async (prompt, entityName, localApply) => {
            expect(prompt).toBe('Recovered portrait prompt');
            await localApply('managed:preview');
        });

        await showPortraitSettingsMenu('Sera', refresh, null, { actorId: 'actor-1' });

        expect(services.refreshDb).toHaveBeenCalledWith('campaign-1', { includeGlobal: true });
        expect(services.capturePortraitEditor).toHaveBeenCalledTimes(2);
        expect(services.capturePortraitEditor.mock.results[1].value.apply).toHaveBeenCalledWith('managed:preview');
        expect(refresh).toHaveBeenCalledOnce();
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });
});
