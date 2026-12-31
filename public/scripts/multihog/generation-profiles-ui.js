import { generateUuid } from './uuid.js';
import { captureNativeGenerationProfile } from './native-profile-capture-client.js';
import { getRequestHeaders } from '../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../popup.js';
import { deleteGenerationProfile, listGenerationProfiles, saveGenerationProfile, selectableGenerationProfiles } from './generation-profile-client.js';

/** Small first-party profile library; provider/model discovery stays in native Connections. */
export async function showGenerationProfiles() {
    const root = document.createElement('div');
    root.className = 'rt-gen-profiles';
    const title = document.createElement('h3'); title.textContent = 'Saved generation profiles'; root.append(title);
    const note = document.createElement('p');
    note.textContent = 'Configure the provider, model and credentials in API Connections, then save its current configuration here. Profiles are independent SQLite records; only secret references are stored. Old Connection Manager selections are not imported. Select a saved profile explicitly in each agent slot.';
    root.append(note);
    const createRow = document.createElement('div'); createRow.className = 'rt-gen-profiles-create'; root.append(createRow);
    const name = document.createElement('input'); name.className = 'text_pole'; name.placeholder = 'New profile name';
    name.setAttribute('aria-label', 'New profile name'); name.maxLength = 120; createRow.append(name);
    const save = document.createElement('button'); save.type = 'button'; save.className = 'rt-gen-profiles-btn'; save.textContent = 'Save current connection'; createRow.append(save);
    const status = document.createElement('p'); root.append(status);
    const list = document.createElement('div'); root.append(list);
    let pendingCreate = null;
    const headers = () => ({ headers: getRequestHeaders() });
    async function mutate(button, operation) {
        button.disabled = true;
        try {
            if (!await operation()) return;
            status.textContent = 'Profile library updated. Agent profile lists refresh when opened.';
            await refresh();
        } catch (error) {
            status.textContent = error.code === 'REVISION_CONFLICT'
                ? 'The profile changed elsewhere. Refresh the library before editing it again.' : error.message;
        } finally { button.disabled = false; }
    }
    function action(row, label, handler, danger = false) {
        const button = document.createElement('button'); button.type = 'button';
        button.className = danger ? 'rt-gen-profiles-btn rt-gen-profiles-btn-danger' : 'rt-gen-profiles-btn';
        button.textContent = label;
        button.addEventListener('click', () => { void mutate(button, () => handler(button)); }); row.append(button);
    }
    async function refresh() {
        const profiles = selectableGenerationProfiles(await listGenerationProfiles(headers()));
        list.replaceChildren();
        for (const profile of profiles) {
            let pendingReplacement = null;
            const row = document.createElement('div'); row.className = 'rt-gen-profiles-row';
            const summary = document.createElement('p'); summary.className = 'rt-gen-profiles-summary';
            const formatLabel = profile.config?.apiFormat === 'responses' ? ' (Responses)' : '';
            summary.textContent = `${profile.name} — ${profile.provider}${formatLabel} / ${profile.config.model || '(no model)'} (revision ${profile.revision})`;
            row.append(summary);
            const actions = document.createElement('div'); actions.className = 'rt-gen-profiles-actions'; row.append(actions);
            action(actions, 'Rename', async () => {
                const value = await callGenericPopup('Rename this saved profile', POPUP_TYPE.INPUT, profile.name);
                if (!value || !String(value).trim()) return;
                return saveGenerationProfile({ ...profile, name: String(value).trim(), expectedRevision: profile.revision }, headers());
            });
            action(actions, 'Replace with current connection', async () => {
                if (pendingReplacement) return saveGenerationProfile(pendingReplacement, headers());
                const confirmed = await callGenericPopup('Replace this profile’s provider and settings with the current API connection? Agents selecting its ID will use the new configuration on their next run.', POPUP_TYPE.CONFIRM);
                if (!confirmed) return;
                const draft = await captureNativeGenerationProfile();
                pendingReplacement = { ...draft, id: profile.id, name: profile.name, expectedRevision: profile.revision, mutationId: generateUuid() };
                return saveGenerationProfile(pendingReplacement, headers());
            });
            action(actions, 'Delete', async () => {
                const confirmed = await callGenericPopup('Delete this saved profile? Agents selecting it will report an unavailable profile until you choose another. Queued runs retain their snapshots.', POPUP_TYPE.CONFIRM);
                if (confirmed) return deleteGenerationProfile(profile, headers());
            }, true);
            list.append(row);
        }
        if (!profiles.length) { const empty = document.createElement('p'); empty.textContent = 'No saved profiles yet.'; list.append(empty); }
    }
    save.addEventListener('click', async () => {
        if (!name.value.trim()) { status.textContent = 'Enter a profile name first.'; return; }
        if (pendingCreate && pendingCreate.name !== name.value.trim()) {
            status.textContent = 'Refresh the library to resolve the previous save before creating a different profile.'; return;
        }
        save.disabled = true;
        try {
            pendingCreate ||= { ...await captureNativeGenerationProfile(),
                name: name.value.trim(), mutationId: generateUuid() };
            await saveGenerationProfile(pendingCreate, headers());
            pendingCreate = null;
            status.textContent = 'Profile saved. Agent profile lists refresh when opened.';
            name.value = ''; await refresh();
        } catch (error) { status.textContent = error.message; } finally { save.disabled = false; }
    });
    const footer = document.createElement('div'); footer.className = 'rt-gen-profiles-footer'; root.append(footer);
    const reload = document.createElement('button'); reload.type = 'button'; reload.className = 'rt-gen-profiles-btn'; reload.textContent = 'Refresh library';
    reload.addEventListener('click', async () => {
        reload.disabled = true;
        try {
            await refresh(); pendingCreate = null; status.textContent = '';
        } catch (error) { status.textContent = error.message; } finally { reload.disabled = false; }
    });
    footer.append(reload);
    try { await refresh(); } catch (error) { status.textContent = error.message; }
    await callGenericPopup(root, POPUP_TYPE.TEXT, '', { wide: true, okButton: 'Close' });
}

/**
 * Mount an informational note at the top of the API Connections panel (#rm_api_block)
 * clarifying that these settings govern the main narrator and linking to Multihog's
 * Connections & Models settings and the Saved generation profiles library.
 */
export function mountApiConnectionsGenerationProfiles({ onChanged = null, onOpenConnections = null, doc = document } = {}) {
    const container = doc.getElementById('rm_api_block');
    if (!(container instanceof HTMLElement)) return null;
    const existing = doc.getElementById('multihog_api_profiles_section');
    if (existing) return existing;

    const section = doc.createElement('div');
    section.id = 'multihog_api_profiles_section';
    section.className = 'wide100p rt-api-connections-note';

    const note1 = doc.createElement('p');
    note1.textContent = 'The active connection configured here governs the main narrator.';
    section.append(note1);

    const note2 = doc.createElement('p');
    note2.append(doc.createTextNode('To set up Multihog agent connections (State Tracker, Lorebook Agent, etc), select your configuration here in this API Connections menu, then open '));

    const profilesLink = doc.createElement('a');
    profilesLink.href = '#';
    profilesLink.id = 'multihog_api_open_profiles';
    profilesLink.className = 'rt-api-connections-link';
    profilesLink.textContent = 'Saved generation profiles';
    profilesLink.addEventListener('click', async (event) => {
        event.preventDefault();
        try {
            await showGenerationProfiles();
            await onChanged?.();
        } catch (error) {
            globalThis.toastr?.error(error.message, 'Saved generation profiles');
        }
    });
    note2.append(profilesLink);
    note2.append(doc.createTextNode(' and press '));
    const saveBtnText = doc.createElement('strong');
    saveBtnText.textContent = 'Save current connection';
    note2.append(saveBtnText);
    note2.append(doc.createTextNode(' to save it as a profile. Then select it for whatever Multihog agent you want (or assign to all from the bottom of the '));

    if (typeof onOpenConnections === 'function') {
        const connectionsLink = doc.createElement('a');
        connectionsLink.href = '#';
        connectionsLink.id = 'multihog_api_open_connections';
        connectionsLink.className = 'rt-api-connections-link';
        connectionsLink.textContent = 'Connections & Models';
        connectionsLink.addEventListener('click', (event) => {
            event.preventDefault();
            onOpenConnections();
        });
        note2.append(connectionsLink);
        note2.append(doc.createTextNode(' menu.)'));
    } else {
        note2.append(doc.createTextNode('menu.)'));
    }

    section.append(note2);
    container.prepend(section);
    return section;
}
