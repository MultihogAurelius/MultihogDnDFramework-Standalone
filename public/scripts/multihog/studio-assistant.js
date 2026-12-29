import { getRequestHeaders } from '../../script.js';
import { resolveNativeUtilityProfile } from '../native-generation-profile.js';
import { captureUtilityEditorContext, assertUtilityEditorContext } from './utility-editor-context.js';
import { runUtilityGeneration } from './utility-generation-client.js';

export async function askStudio(task, records, instructions = '') {
    const globalOnly = task === 'chronicle';
    const connectionFields = globalOnly
        ? ['chronicleConnectionSource', 'chronicleConnectionProfileId', 'chronicleCompletionPresetId']
        : ['mapArchitectConnectionSource', 'mapArchitectConnectionProfileId', 'mapArchitectCompletionPresetId'];
    const [source, selected, preset] = connectionFields;
    const context = captureUtilityEditorContext({ globalOnly, globalFields: [...connectionFields, 'debugMode'] });
    const settings = context.globalView.value;
    const headers = getRequestHeaders();
    const profile = await resolveNativeUtilityProfile({ settings: {
        connectionSource: settings[source] ?? 'default',
        connectionProfileId: settings[selected] || '',
        completionPresetId: settings[preset] || '',
        debugMode: settings.debugMode,
    }, headers, profileKey: globalOnly ? 'chronicle' : 'map-studio' });
    assertUtilityEditorContext(context, { globalOnly });
    const run = await runUtilityGeneration({ callerId: 'map-studio', purpose: 'Map Studio',
        scope: context.chat ? 'campaign' : 'global', chatId: context.chat?.chatId, expectedChatRevision: context.chat?.revision,
        expectedGlobalRevision: context.globalView.revision, expectedCampaignRevision: context.campaignView?.revision,
        profileId: profile.id, expectedProfileRevision: profile.revision, intent: { kind: 'map-studio', task, records, instructions }, headers });
    assertUtilityEditorContext(context, { globalOnly });
    if (!run.output?.content?.trim()) throw new Error('Empty Map Studio response.');
    return run.output.content;
}
