import { getRequestHeaders } from '../../script.js';
import { resolveNativeUtilityProfile } from '../native-generation-profile.js';
import { captureUtilityEditorContext, assertUtilityEditorContext } from './utility-editor-context.js';
import { runUtilityGeneration } from './utility-generation-client.js';

export async function askStudio(task, records, instructions = '') {
    const context = captureUtilityEditorContext({ globalFields: ['mapArchitectConnectionSource', 'mapArchitectConnectionProfileId',
        'mapArchitectCompletionPresetId', 'mapArchitectMaxTokens', 'debugMode'] });
    const settings = context.globalView.value;
    const headers = getRequestHeaders();
    const profile = await resolveNativeUtilityProfile({ settings: {
        connectionSource: settings.mapArchitectConnectionSource ?? 'default',
        connectionProfileId: settings.mapArchitectConnectionProfileId || '',
        completionPresetId: settings.mapArchitectCompletionPresetId || '',
        maxTokens: settings.mapArchitectMaxTokens || 0, debugMode: settings.debugMode,
    }, headers, profileKey: 'map-studio' });
    assertUtilityEditorContext(context);
    const run = await runUtilityGeneration({ callerId: 'map-studio', purpose: 'Map Studio',
        scope: context.chat ? 'campaign' : 'global', chatId: context.chat?.chatId, expectedChatRevision: context.chat?.revision,
        expectedGlobalRevision: context.globalView.revision, expectedCampaignRevision: context.campaignView?.revision,
        profileId: profile.id, expectedProfileRevision: profile.revision, intent: { kind: 'map-studio', task, records, instructions }, headers });
    assertUtilityEditorContext(context);
    if (!run.output?.content?.trim()) throw new Error('Empty Map Studio response.');
    return run.output.content;
}
