import { readStateComponent, commitCampaignValues } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { DEFAULT_ECONOMY_PRICING_RULE_PROMPT } from './gameplay-prompts.js';

export function buildCharacterEconomyAnchorSection(economyAnchor, pricingRule = DEFAULT_ECONOMY_PRICING_RULE_PROMPT) {
    const clean = String(economyAnchor || '').trim().slice(0, 1600);
    if (!clean) return '';
    const rule = String(pricingRule ?? DEFAULT_ECONOMY_PRICING_RULE_PROMPT).trim();
    return `\n\n--- ECONOMY ANCHOR (AUTHORITATIVE PRICING) ---\n${clean}${rule ? `\n${rule}` : ''}`;
}

export async function ensureCampaignEconomyAnchor({
    chatId,
    genre = '',
    premise = '',
    extraInstructions = '',
    existingInventory = '',
    force = false,
    connectionSettings = null,
    signal,
    read = readStateComponent,
    commit = commitCampaignValues,
    generate,
    refreshMain,
    refreshViews,
    syncView,
    refreshRendered,
} = {}) {
    if (!chatId) return '';
    const existingCfg = read('campaign-config', { chatId, fields: ['economyAnchor', 'economySchema'] });
    const existing = String(existingCfg?.value?.economyAnchor || '').trim();
    if (existing && !force) return existing;

    const cleanInventory = String(existingInventory || '').trim().slice(0, 4000);
    const resolvedConnections = connectionSettings || await import('../extensions/multihog/character-creation-connection.js')
        .then(m => m.getCharacterCreationConnectionSettings());
    const generateFn = generate || await import('./adventure-wizard-client.js')
        .then(m => m.generateAdventureEconomyAnchor);

    let generated = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            generated = await generateFn({
                genre,
                premise,
                extraInstructions,
                ...(cleanInventory ? { existingInventory: cleanInventory } : {}),
                connectionSettings: resolvedConnections,
                signal,
            });
            break;
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'CHAT_CHANGED' || attempt >= 1) {
                throw error;
            }
        }
    }
    const isObject = generated && typeof generated === 'object' && !Array.isArray(generated);
    const anchor = String(isObject ? (generated.economyAnchor ?? generated.content ?? '') : (generated || '')).trim();
    const schema = isObject ? (generated.economySchema ?? null) : null;
    if (!anchor) return '';

    const cfg = read('campaign-config', { chatId, fields: ['economyAnchor', 'economySchema'] });
    await commit(
        { economyAnchor: anchor, economySchema: schema },
        { component: 'campaign-config', chatId: cfg.scopeId || chatId, expectedRevision: cfg.revision },
    );
    const refreshMainFn = refreshMain || await import('./main-prompt-runtime.js').then(m => m.refreshManagedMain);
    await refreshMainFn?.();
    if (refreshViews) {
        refreshViews();
    } else if (typeof document !== 'undefined') {
        const viewsMod = await import('./prompt-configuration-views.js');
        viewsMod.refreshPromptConfigurationViews(document);
    }
    if (syncView) {
        syncView();
    } else if (typeof document !== 'undefined') {
        const editorMod = await import('./economy-anchor-editor.js');
        editorMod.syncEconomyAnchorView();
    }
    if (refreshRendered) {
        refreshRendered();
    } else if (typeof document !== 'undefined') {
        const trackerViewMod = await import('./tracker-view.js');
        trackerViewMod.refreshRenderedView?.();
    }
    return anchor;
}
