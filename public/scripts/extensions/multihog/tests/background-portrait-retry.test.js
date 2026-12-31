import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    inspect: vi.fn(),
    prompt: vi.fn(),
    generate: vi.fn(),
    identity: { state: 'loaded', chatId: 'campaign', revision: 1 },
    viewSignal: new AbortController().signal,
    campaignSignal: new AbortController().signal,
    waitLoaded: vi.fn(async () => ({ state: 'loaded', chatId: 'campaign', revision: 1 })),
}));
vi.mock('../../../../script.js', () => ({ getRequestHeaders: () => ({}) }));
vi.mock('../../../popup.js', () => ({}));
vi.mock('../../../secrets.js', () => ({}));
vi.mock('../../../chat-state-client.js', () => ({
    getChatIdentity: () => mocks.identity,
    getChatViewSignal: () => mocks.viewSignal,
    getChatCampaignSignal: () => mocks.campaignSignal,
    waitForLoadedChat: mocks.waitLoaded,
}));
vi.mock('../../../multihog/visual-state.js', () => ({ readVisualState: () => ({ hideImageGenToasts: true }) }));
vi.mock('../../../multihog/visual-catalog.js', () => ({ captureVisualScan: () => undefined }));
vi.mock('../../../multihog/visual-subject-client.js', () => ({ resolveImageSubjectContext: mocks.inspect }));
vi.mock('../../../multihog/portrait-generation-client.js', () => ({ generateVisualPrompt: mocks.prompt }));
vi.mock('../../../multihog/image-generation-client.js', () => ({ runImageGeneration: mocks.generate }));
vi.mock('../../../multihog/visual-reference-editor.js', () => ({}));
vi.mock('../../../multihog/visual-preferences.js', () => ({}));
vi.mock('../src/state/sqlite-state-store.js', () => ({ refreshDatabaseCampaign: vi.fn() }));
vi.mock('../src/state/player-identity.js', () => ({}));
vi.mock('../renderer.js', () => ({}));
vi.mock('../memo-processor.js', () => ({}));
vi.mock('../portrait-storage.js', () => ({ lookupCustomPortraitSrc: () => '' }));

import { triggerBackgroundPortraitGeneration } from '../portraits.js';

afterEach(() => {
    vi.resetAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    mocks.identity = { state: 'loaded', chatId: 'campaign', revision: 1 };
    mocks.viewSignal = new AbortController().signal;
    mocks.campaignSignal = new AbortController().signal;
    mocks.waitLoaded.mockImplementation(async () => ({ ...mocks.identity }));
});

it.each([false, true])('retries a subject conflict only before an image job exists (queued: %s)', async queued => {
    vi.stubGlobal('toastr', { error: vi.fn() });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const name = 'Grave-Robber Skulker B';
    const selector = { kind: 'actor', actorId: 'skulker-id' };
    const context = checksum => ({
        chatId: 'campaign', source: 'native', target: { subjectId: 'skulker-subject', subjectChecksum: checksum },
    });
    mocks.inspect.mockResolvedValueOnce(context('old')).mockResolvedValueOnce(context('new'));
    mocks.prompt.mockResolvedValueOnce('old prompt').mockResolvedValueOnce('new prompt');
    mocks.generate.mockRejectedValueOnce(Object.assign(new Error('The visual subject changed after inspection.'), {
        code: 'IMAGE_SUBJECT_CONFLICT', ...(queued ? { jobId: 'existing-job' } : { status: 409 }),
    })).mockResolvedValueOnce({ output: { reference: '/image.png' } });
    const refresh = vi.fn();

    triggerBackgroundPortraitGeneration(name, refresh, selector);
    await vi.waitFor(() => {
        if (queued) expect(console.error).toHaveBeenCalled();
        else expect(refresh).toHaveBeenCalledOnce();
    });

    expect(mocks.inspect.mock.calls).toEqual(queued ? [[selector]] : [[selector], [selector]]);
    expect(mocks.generate.mock.calls.map(([request]) => [request.prompt, request.target.subjectChecksum]))
        .toEqual(queued ? [['old prompt', 'old']] : [['old prompt', 'old'], ['new prompt', 'new']]);
});

it('survives same-chat reload, caches prompt on unchanged checksum retry, and suppresses VISUAL_SUBJECT_UNAVAILABLE toast', async () => {
    const toastrError = vi.fn();
    vi.stubGlobal('toastr', { error: toastrError });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const selector = { kind: 'actor', actorId: 'cache-actor' };
    const ctx = { chatId: 'campaign', source: 'native', target: { subjectId: 'subj-1', subjectChecksum: 'same-sum' } };
    const viewController = new AbortController();
    mocks.viewSignal = viewController.signal;
    mocks.inspect.mockResolvedValue(ctx);
    mocks.prompt.mockImplementationOnce(async () => {
        // Simulate same-chat reload aborting viewSignal while campaignSignal stays live.
        viewController.abort();
        mocks.identity = { state: 'loading', chatId: 'campaign', revision: 0 };
        mocks.waitLoaded.mockImplementationOnce(async () => {
            await new Promise(resolve => setTimeout(resolve, 0));
            mocks.identity = { state: 'loaded', chatId: 'campaign', revision: 2 };
            return { ...mocks.identity };
        });
        return 'cached portrait prompt';
    });
    mocks.generate
        .mockRejectedValueOnce(Object.assign(new Error('visual busy'), { code: 'REVISION_CONFLICT', status: 409 }))
        .mockResolvedValueOnce({ output: { reference: '/cached.png' } });
    const refresh = vi.fn();

    triggerBackgroundPortraitGeneration('Risen Dead One', refresh, selector);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(mocks.prompt).toHaveBeenCalledTimes(1);
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    expect(mocks.generate.mock.calls[1][0].prompt).toBe('cached portrait prompt');
    expect(toastrError).not.toHaveBeenCalled();

    const vanished = { kind: 'actor', actorId: 'vanished-actor' };
    mocks.inspect.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'VISUAL_SUBJECT_UNAVAILABLE', status: 404 }));
    triggerBackgroundPortraitGeneration('Slain Skeleton', refresh, vanished);
    await vi.waitFor(() => expect(infoSpy).toHaveBeenCalled());
    expect(toastrError).not.toHaveBeenCalled();
});
