import { characters, getRequestHeaders, isChatSaving, isGenerating, openCharacterChat, saveChatConditional, selectCharacterById, this_chid } from '../../script.js';
import { createSqliteChat, getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { Popup, POPUP_TYPE } from '../popup.js';
import { multihogFetchJson } from './api-fetch.js';
import { generateUuid } from './uuid.js';
import { mountWorldChart } from './world-chart.js';
import { formatFriendlyWorldLabel } from './selected-world-state.js';
import { SALT_BELOW, packageChart, buildGeneratedWorld, validateWorldPackage } from './world-package.js';

/** @deprecated Chat-based scenario compatibility only. Use listAdventureWorlds for the saved-world picker. */
export async function listLegacyAdventureWorlds({ includeUnavailable = false } = {}) {
    const { chats } = await multihogFetchJson('/api/chats/list', {
        method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ kind: 'character', allOwners: true }),
        signal: getChatViewSignal(),
    }, () => 'Could not load saved campaigns.');
    const narrators = new Map(characters.map(row => [row.avatar.replace(/\.png$/i, ''), row]));
    const worlds = chats.flatMap(({ chatId, name, owner }) => {
        const narrator = narrators.get(owner.key);
        if (!narrator && !includeUnavailable) return [];
        return [{ chatId, name, avatar: narrator?.avatar, label: name + ' · ' + (narrator?.name || owner.key + ' (narrator unavailable)') }];
    });
    const labels = new Map();
    for (const { label } of worlds) labels.set(label, (labels.get(label) || 0) + 1);
    for (const world of worlds) {
        if (labels.get(world.label) > 1) world.label += ' · ' + world.chatId.slice(0, 8);
    }
    return worlds;
}

/** Saved-library picker contract: no chats are listed, opened, or used as world identity. */
export async function listAdventureWorlds() {
    const { listSavedWorlds } = await import('./world-library-client.js');
    const worlds = await listSavedWorlds();
    return worlds.map(world => ({ ...world, worldId: world.id, chatId: null, name: world.title,
        label: formatFriendlyWorldLabel(world, worlds) }));
}

/** The public world manager never navigates to a chat during selection or preview. */
export async function openWorldPackages(_initialWorld = null, { onChanged } = {}) {
    const { openWorldLibraryManager } = await import('./world-library-manager.js');
    return openWorldLibraryManager({ onChanged });
}

export async function openWorldChat({ chatId, name, avatar = characters[this_chid]?.avatar }, { forceReload = false, signal } = {}) {
    if (!chatId || !name || isGenerating() || isChatSaving) throw new Error('Wait for the current chat to finish saving.');
    signal?.throwIfAborted();
    const identity = getChatIdentity();
    if (!forceReload && identity.state === 'loaded' && identity.chatId === chatId && characters[this_chid]?.avatar === avatar) return;
    if (identity.state === 'loaded') await saveChatConditional?.({ throwOnError: true });
    signal?.throwIfAborted();
    if (isGenerating() || isChatSaving) throw new Error('Wait for the current chat to finish saving.');
    if (characters[this_chid]?.avatar !== avatar) {
        const index = characters.findIndex(row => row.avatar === avatar);
        if (index < 0) throw new Error('The selected narrator is no longer available.');
        await selectCharacterById(index, { switchMenu: false, signal });
        signal?.throwIfAborted();
    }
    if (!avatar || characters[this_chid]?.avatar !== avatar) throw new Error('Could not open the selected narrator.');
    if (!forceReload && getChatIdentity().state === 'loaded' && getChatIdentity().chatId === chatId) return;
    signal?.throwIfAborted();
    const opened = signal ? await openCharacterChat(name, chatId, { signal }) : await openCharacterChat(name, chatId);
    signal?.throwIfAborted();
    const current = getChatIdentity();
    const openedChatId = opened?.chatId || chatId;
    if (current.state !== 'loaded' || current.chatId !== openedChatId || (opened?.state && opened.state !== 'loaded')) {
        throw new Error('The saved world could not be opened. Select it from the chat list.');
    }
    return current;
}

function downloadWorld(world) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(world, null, 2)], { type: 'application/json' }));
    link.download = (world.title.replace(/[^\w-]+/g, '-') || 'world') + '.multihog.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

/** @deprecated Legacy multihog-world v1 scenario editor. Use openWorldPackages for the saved-library manager. */
export async function openLegacyWorldPackages(initialWorld, { adventure = false } = {}) {
    const signal = getChatViewSignal();
    const host = document.createElement('div');
    host.className = 'rt-map-studio rt-world-package';
    host.innerHTML = `
        <h3>Create or Manage Worlds</h3>
        <label>World<select data-world><option value="">New World</option></select></label>
        <div data-editor>
            <div class="rt-studio-bar">
                <button type="button" data-action="salt"><i class="fa-solid fa-anchor"></i>The Salt Below (Darkest Dungeon Bootleg)</button>
                <button type="button" data-action="import"><i class="fa-solid fa-upload"></i>Import JSON</button>
                <button type="button" data-action="reset"><i class="fa-solid fa-rotate-left"></i>Start Over</button>
                <input type="file" accept=".json,application/json" hidden>
            </div>
            <label>World Name<input data-title maxlength="120"></label>
            <label>Premise<textarea rows="4" data-premise maxlength="8000" placeholder="Describe the places, people and conflicts of your world"></textarea></label>
            <div class="rt-studio-bar">
                <label>Starting Time<input data-time value="Day 1, 08:00"></label>
                <label>Narrator<select data-owner></select></label>
            </div>
            <div class="rt-studio-bar">
                <label>Regions<input type="number" data-regions min="1" max="4" value="2"></label>
                <label>Sites per region<input type="number" data-sites min="1" max="3" value="2"></label>
            </div>
            <label>Map flavor and lore<textarea rows="2" data-flavor maxlength="8000" placeholder="Terrain, climate, names and the roads between settlements"></textarea></label>
            <button type="button" data-action="generate"><i class="fa-solid fa-wand-magic-sparkles"></i><span data-generate-label>Generate World</span></button>
            <section data-preview hidden>
                <img hidden alt="Package cover">
                <strong data-summary></strong>
                <div class="rt-aw-worldmap-preview" data-chart></div>
                <details><summary>Sites, roads and lore</summary><pre data-review></pre></details>
                <details><summary>Advanced</summary>
                    <label>Package details, maps and instructions<textarea data-body rows="12" spellcheck="false"></textarea></label>
                    <button type="button" data-action="export"><i class="fa-solid fa-download"></i>Export JSON</button>
                </details>
            </section>
        </div>
        <section data-saved-preview hidden>
            <p data-map-status role="status"></p>
            <div class="rt-aw-worldmap-preview" data-saved-chart hidden></div>
        </section>
        <button type="button" data-action="save" hidden><i class="fa-solid fa-globe"></i>${adventure ? 'Use for Adventure' : 'Set as Active World'}</button>
        <p role="status" aria-live="polite"></p>`;
    const get = selector => host.querySelector(selector);
    const field = key => get('[data-' + key + ']');
    const status = get('[role=status]');
    const activate = get('[data-action=save]');
    const image = get('img');
    const worlds = new Map();
    let busy = false, pending, activated = false, draft = false, mapRequest;
    const dialog = new Popup(host, POPUP_TYPE.TEXT, '', { leftAlign: true, wide: true,
        allowVerticalScrolling: true, okButton: 'Close', onClosing: () => !busy });
    for (const narrator of characters) {
        field('owner').add(new Option(narrator.name, narrator.avatar, false, narrator === characters[this_chid]));
    }
    if (!field('owner').options.length) field('owner').add(new Option('Game Master', ''));
    const defaultOwner = field('owner').value;

    function inputs() {
        const title = field('title').value.trim();
        const premise = field('premise').value.trim();
        const time = field('time').value.trim();
        if (!title || !premise) throw new Error('Enter a world name and premise.');
        validateWorldPackage({ format: 'multihog-world', version: 1, title, premise, time });
        return { title, premise, time };
    }

    function readDraft() {
        if (!draft) throw new Error('Generate or load a world first.');
        return validateWorldPackage({ ...JSON.parse(field('body').value), ...inputs() });
    }

    function refresh() {
        status.textContent = '';
        const saved = worlds.get(field('world').value);
        field('editor').hidden = Boolean(saved);
        field('preview').hidden = !draft;
        field('generate-label').textContent = draft ? 'Regenerate World' : 'Generate World';
        activate.hidden = !saved && !draft;
        activate.disabled = !saved?.avatar;
        if (saved || !draft) return;
        field('review').textContent = '';
        field('summary').textContent = '';
        image.hidden = true;
        try {
            const world = readDraft();
            const { sites, routes, lore, cover, artwork, campaign, quests, archetypes } = world;
            const chart = packageChart(world);
            mountWorldChart(field('chart'), chart, site => {
                status.textContent = sites.find(row => row.id === site.id)?.premise || site.label;
            });
            if (cover) { image.src = artwork[cover]; image.hidden = false; }
            const names = new Map(sites.map(site => [site.id, site.name]));
            const factions = lore.filter(row => row.category === 'FACTION');
            field('summary').textContent = [chart.territories.length + ' regions', sites.length + ' sites', sites.filter(site => site.map).length + ' local maps', routes.length + ' roads',
                factions.length + ' factions', (lore.length - factions.length) + ' other lore entries'].join(' · ');
            field('review').textContent = [campaign,
                ...sites.map(site => [site.name, site.map?.areas.map(room => room.name).join(' → '), site.premise,
                    site.architect, site.updater, site.evolution].filter(Boolean).join('\n')),
                ...routes.map(row => row.name + ' · ' + names.get(row.from) + ' ↔ ' + names.get(row.to) + ' · ' + row.km + ' km'),
                ...lore.map(row => row.category + ' · ' + row.name + '\n' + row.text),
                ...quests.map(row => row.title + ' · ' + row.objective),
                ...archetypes.map(row => row.name + ' · ' + row.text)].filter(Boolean).join('\n\n');
            activate.disabled = false;
        } catch (error) {
            status.textContent = error.message;
        }
    }

    function load(world) {
        const { title, premise, time, ...body } = validateWorldPackage(world);
        field('title').value = title;
        field('premise').value = premise;
        field('time').value = time;
        field('body').value = JSON.stringify(body, null, 2);
        draft = true;
        refresh();
    }
    host.oninput = event => {
        if (!['premise', 'title', 'time', 'body', 'regions', 'sites', 'flavor'].some(key => event.target === field(key))) return;
        if (['premise', 'regions', 'sites', 'flavor'].some(key => event.target === field(key))) draft = false;
        refresh();
    };
    field('world').onchange = async () => {
        mapRequest?.abort();
        refresh();
        const chatId = field('world').value;
        const saved = worlds.has(chatId);
        field('saved-preview').hidden = !saved;
        if (!saved) return;

        mapRequest = new AbortController();
        const previewSignal = AbortSignal.any([signal, mapRequest.signal]);
        const chart = field('saved-chart');
        const mapStatus = field('map-status');
        chart.hidden = true;
        mapStatus.textContent = 'Loading saved world map…';
        try {
            const data = await multihogFetchJson('/api/multihog/maps/world', {
                method: 'POST', headers: getRequestHeaders(),
                body: JSON.stringify({ chatId, action: 'gm' }), signal: previewSignal,
            }, () => 'Could not load the saved world map.');
            if (previewSignal.aborted) return;
            if (!data.active) {
                mapStatus.textContent = data.disabled ? 'World Maps are disabled in Components.' : 'This world has no saved world map.';
                return;
            }
            mountWorldChart(chart, data, site => { mapStatus.textContent = site.label; });
            chart.hidden = false;
            mapStatus.textContent = '';
        } catch (error) {
            if (!previewSignal.aborted) mapStatus.textContent = error.message;
        }
    };
    const file = get('input[type=file]');
    file.onchange = async () => {
        if (!file.files?.length || busy) return;
        busy = true;
        host.inert = true;
        try {
            if (file.files[0].size > 2000000) throw new Error('The file is larger than 2 MB.');
            load(JSON.parse(await file.files[0].text()));
        } catch (error) { status.textContent = error.message; } finally {
            busy = false;
            host.inert = false;
            file.value = '';
        }
    };
    host.onclick = async event => {
        const action = event.target.closest('button')?.dataset.action;
        if (!action || busy) return;
        try {
            if (action === 'salt') return load(SALT_BELOW);
            if (action === 'import') return file.click();
            if (action === 'export') return downloadWorld(readDraft());
            if (action === 'reset') {
                for (const key of ['title', 'premise', 'time', 'regions', 'sites', 'flavor', 'body']) {
                    field(key).value = field(key).defaultValue;
                }
                field('owner').value = defaultOwner;
                draft = false;
                refresh();
                return;
            }
            signal.throwIfAborted();
            if (action === 'generate') {
                const records = inputs();
                records.regionCount = Number(field('regions').value);
                records.sitesPerRegion = Number(field('sites').value);
                if (![records.regionCount, records.sitesPerRegion].every(Number.isInteger)
                    || records.regionCount < 1 || records.regionCount > 4 || records.sitesPerRegion < 1 || records.sitesPerRegion > 3) {
                    throw new Error('Choose 1–4 regions and 1–3 sites per region.');
                }
                busy = true;
                host.inert = true;
                status.textContent = 'Generating sites, roads, factions and lore…';
                const { askStudio } = await import('./studio-assistant.js');
                const response = await askStudio('world', records, field('flavor').value.trim());
                signal.throwIfAborted();
                load(buildGeneratedWorld(records, response));
                return;
            }
            if (action !== 'save') return;
            if (isChatSaving || isGenerating()) throw new Error('Wait for the current campaign to become idle.');
            busy = true;
            host.inert = true;
            const saved = worlds.get(field('world').value);
            if (saved) {
                if (!saved.avatar) throw new Error('The selected narrator is no longer available.');
                status.textContent = 'Setting the active world…';
                await openWorldChat(saved);
            } else {
                const reviewed = readDraft();
                const name = reviewed.title;
                status.textContent = 'Installing the new campaign…';
                const avatar = field('owner').value || await (await import('../extensions/multihog/src/ui/game-master-card.js')).ensureDefaultNarratorCard(signal);
                signal.throwIfAborted();
                const key = JSON.stringify([avatar, name, reviewed]);
                if (pending?.key !== key) pending = { key, chatId: generateUuid(), mutationId: generateUuid() };
                const created = await createSqliteChat({ kind: 'character', ownerKey: avatar.replace(/\.png$/i, ''),
                    chatId: pending.chatId, mutationId: pending.mutationId, world: reviewed, name, headers: getRequestHeaders(),
                    messages: [], activate: false, signal });
                signal.throwIfAborted();
                if (getChatIdentity().chatId !== created.chatId) await openWorldChat({ ...created, avatar });
            }
            activated = true; busy = false;
            await dialog.completeAffirmative();
        } catch (error) { status.textContent = error.message; } finally { busy = false; host.inert = false; }
    };
    if (initialWorld) load(initialWorld);
    else refresh();
    listLegacyAdventureWorlds({ includeUnavailable: true }).then(list => {
        for (const world of list) {
            worlds.set(world.chatId, world);
            const option = new Option(world.label, world.chatId);
            option.disabled = !world.avatar;
            field('world').add(option);
        }
    }).catch(error => {
        if (!signal.aborted) status.textContent = error.message;
    });
    await dialog.show();
    mapRequest?.abort();
    return activated;
}
