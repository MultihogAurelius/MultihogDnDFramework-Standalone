import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { getRequestHeaders } from '../../script.js';
import { readStateComponent } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { captureUtilityEditorContext, assertUtilityEditorContext } from './utility-editor-context.js';
import { resolveImageSubjectContext } from './visual-subject-client.js';
import { resolveNativeUtilityProfile } from '../native-generation-profile.js';
import { runUtilityGeneration } from './utility-generation-client.js';

const conflict = () => Object.assign(new Error('The portrait editor context changed. Start again from its original campaign.'), { code: 'REVISION_CONFLICT' });

/** Preview only: server-owned sources and output validation, no browser prompt/body assembly. */
export async function generateVisualPrompt(mode, label, imageContext, { signal: suppliedSignal } = {}) {
    if (!['character', 'npc', 'location'].includes(mode)) throw new TypeError('Unknown visual prompt mode.');
    const identity = getChatIdentity();
    const background = Boolean(suppliedSignal);
    const signal = suppliedSignal || getChatViewSignal();
    if (identity.state !== 'loaded' || !identity.chatId || (imageContext && imageContext.chatId !== identity.chatId)) throw conflict();
    const context = captureUtilityEditorContext({ tracker: true, globalFields: [
        'portraitConnectionSource', 'portraitConnectionProfileId', 'portraitCompletionPresetId', 'maxTokens', 'debugMode',
    ] });
    const target = imageContext?.target?.subjectId ? imageContext : await resolveImageSubjectContext({ kind: mode, label });
    const assertVisualTarget = ({ afterRun = false } = {}) => {
        const current = getChatIdentity();
        const visual = readStateComponent('visual', { fields: [] });
        const chatOk = background && afterRun
            ? ((current.state === 'loaded' || current.state === 'loading') && current.chatId === identity.chatId)
            : (current.state === 'loaded' && current.chatId === identity.chatId);
        const visualOk = (background && afterRun) || visual.revision === target.expectedVisualRevision;
        if (signal.aborted || !chatOk || target.chatId !== identity.chatId
            || visual.scopeId !== identity.chatId || !visualOk) throw conflict();
    };
    const assertCurrent = () => {
        assertVisualTarget();
        assertUtilityEditorContext(context);
    };
    assertCurrent();
    const settings = context.globalView.value;
    const headers = getRequestHeaders();
    const profile = await resolveNativeUtilityProfile({ settings: {
        connectionSource: settings.portraitConnectionSource ?? 'default', connectionProfileId: settings.portraitConnectionProfileId || '',
        completionPresetId: settings.portraitCompletionPresetId || '', maxTokens: settings.maxTokens, debugMode: settings.debugMode,
    }, headers, profileKey: 'portrait-subject' });
    assertCurrent();
    const run = await runUtilityGeneration({ callerId: 'portrait-subject', purpose: 'Visual Prompt', scope: 'campaign',
        chatId: identity.chatId, expectedChatRevision: identity.revision, expectedGlobalRevision: context.globalView.revision,
        expectedCampaignRevision: context.campaignView.revision, expectedTrackerRevision: context.trackerView.revision,
        expectedVisualRevision: target.expectedVisualRevision, profileId: profile.id, expectedProfileRevision: profile.revision,
        intent: { kind: 'visual-prompt', mode, subjectId: target.target.subjectId, subjectChecksum: target.target.subjectChecksum },
        ...(background ? { signal } : {}), headers });
    // The server validated the input snapshot at dispatch. New story turns do
    // not invalidate its output. Image writes still validate the subject checksum.
    assertVisualTarget({ afterRun: true });
    if (typeof run.output?.prompt !== 'string' || !run.output.prompt.trim()) throw new Error('The server returned no validated image prompt.');
    return run.output.prompt;
}
