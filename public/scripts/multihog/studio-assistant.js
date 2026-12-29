import { getRequestHeaders } from '../../script.js';
import { resolveNativeUtilityProfile } from '../native-generation-profile.js';
import { captureUtilityEditorContext, assertUtilityEditorContext } from './utility-editor-context.js';
import { runUtilityGeneration } from './utility-generation-client.js';

export async function askStudio(task, records, instructions = '') {
    const isChronicle = task === 'chronicle';
    const isCampaignChronicle = isChronicle && records?.ownerKind === 'campaign';
    const globalOnly = isChronicle && !isCampaignChronicle;
    const connectionFields = isChronicle
        ? ['chronicleConnectionSource', 'chronicleConnectionProfileId', 'chronicleCompletionPresetId']
        : ['mapArchitectConnectionSource', 'mapArchitectConnectionProfileId', 'mapArchitectCompletionPresetId'];
    const [source, selected, preset] = connectionFields;
    const context = captureUtilityEditorContext({ globalOnly, globalFields: [...connectionFields, 'debugMode'] });
    if (isCampaignChronicle && context.chat?.chatId !== records.ownerId) {
        throw new Error('The active campaign changed.');
    }
    const settings = context.globalView.value;
    const headers = getRequestHeaders();
    const profile = await resolveNativeUtilityProfile({ settings: {
        connectionSource: settings[source] ?? 'default',
        connectionProfileId: settings[selected] || '',
        completionPresetId: settings[preset] || '',
        debugMode: settings.debugMode,
    }, headers, profileKey: isChronicle ? 'chronicle' : 'map-studio' });
    assertUtilityEditorContext(context, { globalOnly });
    const scope = isChronicle ? (isCampaignChronicle ? 'campaign' : 'global') : (context.chat ? 'campaign' : 'global');
    const intent = isChronicle
        ? { kind: 'map-studio', task, target: records, instructions }
        : { kind: 'map-studio', task, records, instructions };
    const run = await runUtilityGeneration({ callerId: 'map-studio', purpose: 'Map Studio',
        scope, chatId: scope === 'campaign' ? context.chat?.chatId : undefined,
        expectedChatRevision: scope === 'campaign' ? context.chat?.revision : undefined,
        expectedGlobalRevision: context.globalView.revision,
        expectedCampaignRevision: scope === 'campaign' ? context.campaignView?.revision : undefined,
        profileId: profile.id, expectedProfileRevision: profile.revision, intent, headers });
    assertUtilityEditorContext(context, { globalOnly });
    if (isChronicle && run.output?.account) {
        const account = run.output.account;
        return JSON.stringify({
            ...(account.payload || {}),
            accountId: account.id,
            revision: account.revision,
            selectionKey: account.selectionKey,
            isComplete: account.isComplete,
            evidenceRevision: account.evidenceRevision,
        });
    }
    if (!run.output?.content?.trim()) throw new Error('Empty Map Studio response.');
    return run.output.content;
}
