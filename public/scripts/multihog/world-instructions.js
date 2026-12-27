import { Popup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';
import { commitCampaignValues, flushStateSaves, readStateComponent } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { readCampaignLoreCatalog, readCampaignLoreContext } from './lore-catalog.js';
import { generateUuid } from './uuid.js';

const audiences = {
    premise: 'Location premise',
    architect: 'Map Architect · construction and expansion',
    updater: 'Map Updater · active exploration',
    evolution: 'Map Evolution · elapsed time',
};

/** Unmapped locations use the same compact identity before and after generation. */
export async function openWorldInstructions(siteId = '') {
    const target = readCampaignLoreContext();
    const assertCurrent = () => {
        const current = readCampaignLoreContext();
        if (!target || target.signal.aborted || current?.chatId !== target.chatId || current.scopeId !== target.scopeId) {
            throw new Error('Reopen Instructions in the current campaign.');
        }
    };
    assertCurrent();
    await flushStateSaves();
    assertCurrent();
    const { entries } = await readCampaignLoreCatalog();
    assertCurrent();
    const locations = entries.filter(row => row.category === 'LOC' && !row.isSkeleton);
    if (siteId && !locations.some(row => row.id === siteId)) throw new Error('This location is no longer available.');
    const view = readStateComponent('campaign-config', { chatId: target.chatId, fields: ['worldInstructions'] });
    const draft = structuredClone(view.value.worldInstructions || {});
    draft.sites ||= {};
    const root = document.createElement('div');
    root.className = 'rt-map-studio rt-world-instructions';
    root.innerHTML = `
        <h3>Standing instructions</h3>
        <p>These private notes guide agents on future runs. Current facts take precedence. Leave fields blank for standard behavior.</p>
        <label>Campaign · Narrator, World Progression and map agents<textarea data-campaign maxlength="8000" rows="3"></textarea></label>
        <label>Location<select></select></label>
        <div class="rt-studio-fields">${Object.entries(audiences).map(([key, label]) =>
        `<label>${label}<textarea data-key="${key}" maxlength="8000" rows="4"></textarea></label>`).join('')}</div>
        <span role="status"></span>`;
    const campaign = root.querySelector('[data-campaign]');
    campaign.value = draft.campaign || '';
    const select = root.querySelector('select');
    for (const row of locations) select.add(new Option(`${row.path || row.label} · ${row.id}${row.hasMap ? '' : ' · unbuilt'}`, row.id));
    if (siteId) select.value = siteId;
    if (!locations.length) {
        select.parentElement.hidden = true;
        root.querySelector('.rt-studio-fields').hidden = true;
    }
    const fields = root.querySelectorAll('[data-key]');
    const paint = () => {
        for (const field of fields) field.value = draft.sites[select.value]?.[field.dataset.key] || '';
    };
    paint();
    select.onchange = paint;
    for (const field of fields) field.oninput = () => {
        const site = draft.sites[select.value] ||= {};
        if (field.value.trim()) site[field.dataset.key] = field.value;
        else delete site[field.dataset.key];
        if (!Object.keys(site).length) delete draft.sites[select.value];
    };
    let pending, busy = false;
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Save Instructions', cancelButton: 'Discard', wide: true, leftAlign: true,
        async onClosing(dialog) {
            if (busy) return false;
            if (dialog.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            busy = true;
            try {
                assertCurrent();
                draft.campaign = campaign.value;
                const payload = JSON.stringify(draft);
                if (pending?.payload !== payload) pending = { payload, mutationId: generateUuid() };
                root.inert = true;
                await commitCampaignValues({ worldInstructions: draft }, { chatId: target.chatId,
                    expectedRevision: view.revision, mutationId: pending.mutationId });
                return true;
            } catch (error) {
                root.querySelector('[role=status]').textContent = error.message;
                return false;
            } finally {
                root.inert = busy = false;
            }
        },
    });
    return await popup.show() === POPUP_RESULT.AFFIRMATIVE;
}
