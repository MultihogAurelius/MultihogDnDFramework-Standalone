import { getCurrentChatName } from '../../../../../../script.js';
import { getChatIdentity, getChatViewSignal } from '../../../../../chat-state-client.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../../../popup.js';
import { readCampaignLoreContext } from '../../../../../multihog/lore-catalog.js';
import { createMutationEnvelopeStore } from '../../../../../multihog/mutation-envelope.js';
import { getCampaignComponentRevision, flushStateSaves, readStateComponent } from '../../state/sqlite-state-store.js';
import { applySettingsThemeToPopup } from '../settings-popup.js';

const campaignExportMutations = createMutationEnvelopeStore();

/**
 * Audited, revision-fenced Export World As… workflow shared by Simulate a World
 * and the campaign World Map dialog.
 */
export async function exportActiveCampaignWorld() {
    let active = getChatIdentity();
    let signal = getChatViewSignal();
    const capture = () => {
        active = getChatIdentity();
        signal = getChatViewSignal();
    };
    const loaded = () => active.state === 'loaded' && !signal.aborted && getChatIdentity().chatId === active.chatId;
    const assertActive = () => { if (!loaded()) throw new Error('The active world changed.'); };

    assertActive();
    await flushStateSaves();
    capture();
    assertActive();
    const exportTarget = { chatId: active.chatId, revision: active.revision, loadToken: active.loadToken };
    const exportSignal = signal;
    const assertExportTarget = () => {
        const identity = getChatIdentity();
        if (exportSignal.aborted || identity.state !== 'loaded' || identity.chatId !== exportTarget.chatId
            || identity.revision !== exportTarget.revision || identity.loadToken !== exportTarget.loadToken) {
            throw new Error('The active world changed during export.');
        }
    };
    const form = document.createElement('div');
    form.className = 'rt-map-studio rt-world-prompt';
    form.innerHTML = '<h3>Export World As…</h3>'
        + '<p>Save an independent library copy of the complete world map, local maps, permanent location lore and world-owned simulation state.</p>'
        + '<p>Messages, protagonist and party state, player knowledge, quests, memo, Narrator settings and execution history stay behind. Absolute world time is preserved.</p>'
        + '<label>World name<input data-export-name maxlength="120"></label><p data-export-status role="status" class="rt-world-prompt-status"></p>';
    const nameInput = form.querySelector('[data-export-name]');
    const statusEl = form.querySelector('[data-export-status]');
    nameInput.value = `${getCurrentChatName().slice(0, 100)} · World`;
    const popup = new Popup(form, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Export World',
        cancelButton: 'Cancel',
        leftAlign: true,
        onClosing: dialog => {
            if (dialog?.result !== POPUP_RESULT.AFFIRMATIVE && dialog?.result !== 1) return true;
            if (!nameInput.value.trim()) {
                if (statusEl) statusEl.textContent = 'Enter a world name.';
                nameInput.focus?.();
                return false;
            }
            return true;
        },
    });
    applySettingsThemeToPopup(popup);
    const result = await popup.show();
    if (result !== POPUP_RESULT.AFFIRMATIVE) return { saved: null, cancelled: true };
    assertExportTarget();
    const name = nameInput.value.trim();
    if (!name) throw new Error('Enter a world name.');
    const [{ inspectAdventureScopeState }, { exportCampaignWorldAs, requireWorldExportReceipt }] = await Promise.all([
        import('../../../../../multihog/adventure-wizard-client.js'),
        import('../../../../../multihog/world-library-client.js'),
    ]);
    assertExportTarget();
    capture();
    assertActive();
    const scopeContext = readCampaignLoreContext();
    if (!scopeContext || scopeContext.chatId !== active.chatId) throw new Error('Load a campaign before exporting.');
    // Pin every authority the export candidate binds before the asynchronous
    // scope inspection so a navigation, scope retarget or revision change
    // during the inspection can never mix campaigns into one candidate.
    const pinned = {
        chatId: active.chatId,
        revision: active.revision,
        loadToken: active.loadToken,
        signal,
        scopeId: scopeContext.scopeId,
        componentRevisions: Object.fromEntries(['campaign-config', 'scheduler', 'map', 'tracker'].map(component => [
            component, getCampaignComponentRevision(active.chatId, component),
        ])),
        globalRevision: readStateComponent('global-config', { fields: [] }).revision,
    };
    const scope = await inspectAdventureScopeState();
    capture();
    const identity = getChatIdentity();
    const scopeAfter = readCampaignLoreContext();
    if (pinned.signal.aborted || identity.state !== 'loaded' || identity.chatId !== pinned.chatId
        || identity.revision !== pinned.revision || identity.loadToken !== pinned.loadToken) {
        throw new Error('The active world changed during export inspection.');
    }
    if (!scopeAfter || scopeAfter.chatId !== pinned.chatId || scopeAfter.scopeId !== pinned.scopeId
        || scope.chatId !== pinned.chatId || scope.scopeId !== pinned.scopeId) {
        throw new Error('The campaign lore scope changed during export inspection.');
    }
    for (const [component, revision] of Object.entries(pinned.componentRevisions)) {
        if (getCampaignComponentRevision(pinned.chatId, component) !== revision) {
            throw new Error('The campaign state changed during export inspection.');
        }
    }
    if (readStateComponent('global-config', { fields: [] }).revision !== pinned.globalRevision) {
        throw new Error('The campaign state changed during export inspection.');
    }
    const candidate = { chatId: pinned.chatId, expectedChatRevision: pinned.revision, loadToken: pinned.loadToken,
        expectedScopeRevision: scope.scopeRevision, expectedGlobalRevision: pinned.globalRevision,
        componentRevisions: pinned.componentRevisions, bookRevisions: scope.bookRevisions, name };
    const key = `${active.chatId}:${JSON.stringify(candidate)}`;
    const args = campaignExportMutations.get(key, () => candidate);
    try {
        const saved = requireWorldExportReceipt(await exportCampaignWorldAs({ ...args, signal }));
        campaignExportMutations.acknowledge(key);
        return { saved, cancelled: false };
    } catch (error) {
        campaignExportMutations.fail(key, error);
        throw error;
    }
}
