import { generateUuid } from './uuid.js';
import { captureNativeGenerationProfile } from './native-profile-capture-client.js';
import { getRequestHeaders } from '../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../popup.js';
import { deleteGenerationProfile, listGenerationProfiles, saveGenerationProfile, selectableGenerationProfiles } from './generation-profile-client.js';

/** Small first-party profile library; provider/model discovery stays in native Connections. */
export async function showGenerationProfiles() {
    const root = document.createElement('div');
    const title = document.createElement('h3'); title.textContent = 'Saved generation profiles'; root.append(title);
    const note = document.createElement('p');
    note.textContent = 'Configure the provider, model and credentials in API Connections, then save its current configuration here. Profiles are independent SQLite records; only secret references are stored. Old Connection Manager selections are not imported. Select a saved profile explicitly in each agent slot.';
    root.append(note);
    const name = document.createElement('input'); name.className = 'text_pole'; name.placeholder = 'New profile name';
    name.setAttribute('aria-label', 'New profile name'); name.maxLength = 120; root.append(name);
    const save = document.createElement('button'); save.className = 'menu_button'; save.textContent = 'Save current connection'; root.append(save);
    save.style.width = 'auto'; save.style.whiteSpace = 'nowrap';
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
    function action(row, label, handler) {
        const button = document.createElement('button'); button.className = 'menu_button'; button.textContent = label;
        button.style.width = 'auto'; button.style.whiteSpace = 'nowrap';
        button.addEventListener('click', () => { void mutate(button, () => handler(button)); }); row.append(button);
    }
    async function refresh() {
        const profiles = selectableGenerationProfiles(await listGenerationProfiles(headers()));
        list.replaceChildren();
        for (const profile of profiles) {
            let pendingReplacement = null;
            const row = document.createElement('div');
            const summary = document.createElement('p');
            const formatLabel = profile.config?.apiFormat === 'responses' ? ' (Responses)' : '';
            summary.textContent = `${profile.name} — ${profile.provider}${formatLabel} / ${profile.config.model || '(no model)'} (revision ${profile.revision})`;
            row.append(summary);
            action(row, 'Rename', async () => {
                const value = await callGenericPopup('Rename this saved profile', POPUP_TYPE.INPUT, profile.name);
                if (!value || !String(value).trim()) return;
                return saveGenerationProfile({ ...profile, name: String(value).trim(), expectedRevision: profile.revision }, headers());
            });
            action(row, 'Replace with current connection', async () => {
                if (pendingReplacement) return saveGenerationProfile(pendingReplacement, headers());
                const confirmed = await callGenericPopup('Replace this profile’s provider and settings with the current API connection? Agents selecting its ID will use the new configuration on their next run.', POPUP_TYPE.CONFIRM);
                if (!confirmed) return;
                const draft = await captureNativeGenerationProfile();
                pendingReplacement = { ...draft, id: profile.id, name: profile.name, expectedRevision: profile.revision, mutationId: generateUuid() };
                return saveGenerationProfile(pendingReplacement, headers());
            });
            action(row, 'Delete', async () => {
                const confirmed = await callGenericPopup('Delete this saved profile? Agents selecting it will report an unavailable profile until you choose another. Queued runs retain their snapshots.', POPUP_TYPE.CONFIRM);
                if (confirmed) return deleteGenerationProfile(profile, headers());
            });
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
        } catch (error) { status.textContent = error.message; }
        finally { save.disabled = false; }
    });
    const reload = document.createElement('button'); reload.className = 'menu_button'; reload.textContent = 'Refresh library';
    reload.style.width = 'auto'; reload.style.whiteSpace = 'nowrap';
    reload.addEventListener('click', async () => {
        reload.disabled = true;
        try {
            await refresh(); pendingCreate = null; status.textContent = '';
        } catch (error) { status.textContent = error.message; }
        finally { reload.disabled = false; }
    });
    root.append(reload);
    try { await refresh(); } catch (error) { status.textContent = error.message; }
    await callGenericPopup(root, POPUP_TYPE.TEXT, '', { wide: true, okButton: 'Close' });
}

/**
 * Mount compact SQLite generation profile controls inside the API Connections panel (#rm_api_block).
 * Mirrors the native Connection Profile row above it and reuses the same revisioned SQLite profile APIs.
 */
export function mountApiConnectionsGenerationProfiles({ onChanged = null, doc = document } = {}) {
    const container = doc.getElementById('rm_api_block');
    if (!(container instanceof HTMLElement)) return null;
    const existing = doc.getElementById('multihog_api_profiles_section');
    if (existing) return existing;

    const section = doc.createElement('div');
    section.id = 'multihog_api_profiles_section';
    section.className = 'wide100p';

    const header = doc.createElement('div');
    header.className = 'flex-container alignItemsBaseline';
    const heading = doc.createElement('h3');
    heading.className = 'margin0';
    heading.textContent = 'Saved generation profiles';
    header.append(heading);
    section.append(header);

    const row = doc.createElement('div');
    row.className = 'flex-container';
    const select = doc.createElement('select');
    select.id = 'multihog_api_sqlite_profiles';
    select.className = 'text_pole flex1';
    select.setAttribute('aria-label', 'Saved generation profiles');
    row.append(select);

    const status = doc.createElement('small');
    status.className = 'rt-api-profiles-status';
    status.hidden = true;
    const setStatus = (text) => {
        status.textContent = text || '';
        status.hidden = !text;
    };

    const headers = () => ({ headers: getRequestHeaders() });
    let loadedProfiles = [];
    let selectedId = '';
    const profileById = (id) => loadedProfiles.find(profile => profile.id === id) || null;
    const formatProfileLabel = (profile) => {
        const formatLabel = profile.config?.apiFormat === 'responses' ? ' (Responses)' : '';
        return `${profile.name} — ${profile.provider}${formatLabel} / ${profile.config?.model || '(no model)'}`;
    };

    const buttons = [];
    function makeIconButton(id, iconClass, title, handler) {
        const button = doc.createElement('i');
        button.id = id;
        button.className = `menu_button fa-solid ${iconClass}`;
        button.title = title;
        button.setAttribute('role', 'button');
        button.setAttribute('tabindex', '0');
        button.setAttribute('aria-label', title);
        const invoke = () => {
            if (button.classList.contains('disabled')) return;
            void mutate(button, handler);
        };
        button.addEventListener('click', invoke);
        button.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                invoke();
            }
        });
        row.append(button);
        buttons.push(button);
        return button;
    }

    let updateBtn;
    let renameBtn;
    let deleteBtn;
    function syncButtonStates() {
        const hasSelection = Boolean(profileById(select.value));
        updateBtn?.classList.toggle('disabled', !hasSelection);
        renameBtn?.classList.toggle('disabled', !hasSelection);
        deleteBtn?.classList.toggle('disabled', !hasSelection);
    }

    async function refresh({ keepStatus = false } = {}) {
        const profiles = selectableGenerationProfiles(await listGenerationProfiles(headers()));
        loadedProfiles = profiles;
        const previous = select.value || selectedId;
        select.replaceChildren();
        const emptyOption = doc.createElement('option');
        emptyOption.value = '';
        emptyOption.textContent = profiles.length ? 'Select a SQLite profile...' : 'No saved SQLite profiles';
        select.append(emptyOption);
        for (const profile of profiles) {
            const option = doc.createElement('option');
            option.value = profile.id;
            option.textContent = formatProfileLabel(profile);
            select.append(option);
        }
        select.value = profiles.some(profile => profile.id === previous) ? previous : '';
        selectedId = select.value;
        syncButtonStates();
        if (!keepStatus) setStatus('');
    }

    async function mutate(button, operation) {
        button.classList.add('disabled');
        try {
            const changed = await operation();
            if (!changed) return;
            await refresh({ keepStatus: true });
            await onChanged?.();
        } catch (error) {
            setStatus(error.code === 'REVISION_CONFLICT'
                ? 'The profile changed elsewhere. Refresh before editing it again.'
                : error.message);
        } finally {
            button.classList.remove('disabled');
            syncButtonStates();
        }
    }

    select.addEventListener('change', () => {
        selectedId = select.value;
        syncButtonStates();
        setStatus('');
    });

    makeIconButton('multihog_api_profile_create', 'fa-file-circle-plus', 'Save current connection', async () => {
        const name = await callGenericPopup('New SQLite generation profile name', POPUP_TYPE.INPUT, '');
        if (!name || !String(name).trim()) return false;
        const draft = await captureNativeGenerationProfile();
        const result = await saveGenerationProfile({ ...draft, name: String(name).trim(), mutationId: generateUuid() }, headers());
        if (result?.profile?.id) selectedId = result.profile.id;
        setStatus(`Saved "${String(name).trim()}" to SQLite.`);
        return true;
    });

    updateBtn = makeIconButton('multihog_api_profile_update', 'fa-save', 'Replace with current connection', async () => {
        const profile = profileById(select.value);
        if (!profile) return false;
        const confirmed = await callGenericPopup(`Replace “${profile.name}” with the current API connection? Agents selecting this profile will use the new configuration on their next run.`, POPUP_TYPE.CONFIRM);
        if (!confirmed) return false;
        const draft = await captureNativeGenerationProfile();
        await saveGenerationProfile({ ...draft, id: profile.id, name: profile.name, expectedRevision: profile.revision, mutationId: generateUuid() }, headers());
        setStatus(`Updated "${profile.name}".`);
        return true;
    });

    renameBtn = makeIconButton('multihog_api_profile_rename', 'fa-pencil', 'Rename', async () => {
        const profile = profileById(select.value);
        if (!profile) return false;
        const value = await callGenericPopup('Rename this SQLite generation profile', POPUP_TYPE.INPUT, profile.name);
        if (!value || !String(value).trim()) return false;
        await saveGenerationProfile({ ...profile, name: String(value).trim(), expectedRevision: profile.revision }, headers());
        setStatus(`Renamed to "${String(value).trim()}".`);
        return true;
    });

    makeIconButton('multihog_api_profile_refresh', 'fa-rotate', 'Refresh library', async () => {
        await refresh();
        return false;
    });

    deleteBtn = makeIconButton('multihog_api_profile_delete', 'fa-trash-can', 'Delete', async () => {
        const profile = profileById(select.value);
        if (!profile) return false;
        const confirmed = await callGenericPopup(`Delete “${profile.name}”? Agents selecting it will report an unavailable profile until you choose another. Queued runs retain their snapshots.`, POPUP_TYPE.CONFIRM);
        if (!confirmed) return false;
        await deleteGenerationProfile(profile, headers());
        selectedId = '';
        setStatus(`Deleted "${profile.name}".`);
        return true;
    });

    makeIconButton('multihog_api_profile_manage', 'fa-list', 'Saved generation profiles', async () => {
        await showGenerationProfiles();
        return true;
    });

    section.append(row, status);
    const nativeDetails = container.querySelector('#connection_profile_details_content');
    const nativeBlock = nativeDetails?.closest('.wide100p');
    if (nativeBlock?.parentElement === container) nativeBlock.after(section);
    else container.prepend(section);

    syncButtonStates();
    void refresh().catch(error => setStatus(error.message));
    return section;
}
