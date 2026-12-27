import { characters, getRequestHeaders, isChatSaving, isGenerating, openCharacterChat, selectCharacterById, this_chid } from '../../script.js';
import { createSqliteChat, getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { Popup, POPUP_TYPE } from '../popup.js';
import { generateUuid } from './uuid.js';
import { SALT_BELOW, buildGeneratedWorld, validateWorldPackage } from './world-package.js';

export async function openWorldChat({ chatId, name }) {
    if (!chatId || !name || !characters[this_chid] || isGenerating() || isChatSaving) throw new Error('Wait for the current chat to finish saving.');
    await openCharacterChat(name, chatId);
    if (getChatIdentity().state !== 'loaded' || getChatIdentity().chatId !== chatId) {
        throw new Error('The saved world could not be opened. Select it from the chat list.');
    }
}

function downloadWorld(world) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(world, null, 2)], { type: 'application/json' }));
    link.download = (world.title.replace(/[^\w-]+/g, '-') || 'world') + '.multihog.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

export async function openWorldPackages(initialWorld, { inSimulation = false } = {}) {
    const signal = getChatViewSignal();
    const host = document.createElement('div');
    host.className = 'rt-map-studio rt-world-package';
    host.innerHTML = `
        <h3>Create a World</h3>
        <div class="rt-studio-bar">
            <button type="button" data-action="salt"><i class="fa-solid fa-anchor"></i>The Salt Below</button>
            <button type="button" data-action="import"><i class="fa-solid fa-upload"></i>Import JSON</button>
            <input type="file" accept=".json,application/json" hidden>
        </div>
        <label>World Name<input data-title maxlength="120"></label>
        <label>Premise<textarea rows="4" data-premise maxlength="8000" placeholder="Describe the places, people and conflicts of your world"></textarea></label>
        <div class="rt-studio-bar">
            <label>Starting Time<input data-time value="Day 1, 08:00"></label>
            <label>Narrator<select data-owner></select></label>
        </div>
        <p role="status" aria-live="polite"></p>
        <button type="button" data-action="generate"><i class="fa-solid fa-wand-magic-sparkles"></i>Generate World</button>
        <section data-preview hidden>
            <img hidden alt="Package cover">
            <strong data-summary></strong>
            <pre data-review></pre>
            <button type="button" data-action="save"><i class="fa-solid fa-globe"></i>Launch / Simulate</button>
            <details><summary>Advanced</summary>
                <label>Package details, maps and instructions<textarea data-body rows="12" spellcheck="false"></textarea></label>
                <button type="button" data-action="export"><i class="fa-solid fa-download"></i>Export JSON</button>
            </details>
        </section>`;
    const get = selector => host.querySelector(selector);
    const field = key => get('[data-' + key + ']');
    const status = get('[role=status]');
    const generate = get('[data-action=generate]');
    const launch = get('[data-action=save]');
    const image = get('img');
    let busy = false, pending, launched = false, draft = false;
    const dialog = new Popup(host, POPUP_TYPE.TEXT, '', { leftAlign: true,
        allowVerticalScrolling: true, okButton: 'Close', onClosing: () => !busy });
    for (const narrator of characters) {
        field('owner').add(new Option(narrator.name, narrator.avatar, false, narrator === characters[this_chid]));
    }
    if (!field('owner').options.length) field('owner').add(new Option('Game Master', ''));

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
        field('preview').hidden = !draft;
        generate.hidden = draft;
        launch.disabled = true;
        if (!draft) return;
        field('review').textContent = '';
        field('summary').textContent = '';
        image.hidden = true;
        try {
            const { sites, routes, lore, cover, artwork, campaign, quests, archetypes } = readDraft();
            if (cover) { image.src = artwork[cover]; image.hidden = false; }
            const names = new Map(sites.map(site => [site.id, site.name]));
            const factions = lore.filter(row => row.category === 'FACTION');
            field('summary').textContent = [sites.filter(site => site.map).length + ' maps', routes.length + ' roads',
                factions.length + ' factions', (lore.length - factions.length) + ' other lore entries'].join(' · ');
            field('review').textContent = [campaign,
                ...sites.map(site => [site.name, site.map?.areas.map(room => room.name).join(' → '), site.premise,
                    site.architect, site.updater, site.evolution].filter(Boolean).join('\n')),
                ...routes.map(row => row.name + ' · ' + names.get(row.from) + ' ↔ ' + names.get(row.to) + ' · ' + row.km + ' km'),
                ...lore.map(row => row.category + ' · ' + row.name + '\n' + row.text),
                ...quests.map(row => row.title + ' · ' + row.objective),
                ...archetypes.map(row => row.name + ' · ' + row.text)].filter(Boolean).join('\n\n');
            launch.disabled = false;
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
        if (event.target === field('premise')) draft = false;
        refresh();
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
            signal.throwIfAborted();
            if (action === 'generate') {
                const records = inputs();
                busy = true;
                host.inert = true;
                status.textContent = 'Generating sites, roads, factions and lore…';
                const { askStudio } = await import('./studio-assistant.js');
                const response = await askStudio('world', records);
                signal.throwIfAborted();
                load(buildGeneratedWorld(records, response));
                return;
            }
            if (action !== 'save') return;
            const reviewed = readDraft();
            if (isChatSaving || isGenerating()) throw new Error('Wait for the current campaign to become idle.');
            const name = reviewed.title;
            busy = true;
            host.inert = true;
            status.textContent = 'Installing the new campaign…';
            const avatar = field('owner').value || await (await import('../extensions/multihog/src/ui/game-master-card.js')).ensureDefaultNarratorCard(signal);
            signal.throwIfAborted();
            const key = JSON.stringify([avatar, name, reviewed]);
            if (pending?.key !== key) pending = { key, chatId: generateUuid(), mutationId: generateUuid() };
            const created = await createSqliteChat({ kind: 'character', ownerKey: avatar.replace(/\.png$/i, ''),
                chatId: pending.chatId, mutationId: pending.mutationId, world: reviewed, name, headers: getRequestHeaders(),
                messages: [], activate: false, signal });
            signal.throwIfAborted();
            if (characters[this_chid]?.avatar !== avatar) {
                const index = characters.findIndex(row => row.avatar === avatar);
                if (index < 0) throw new Error('The selected narrator is no longer available.');
                await selectCharacterById(index, { switchMenu: false });
            }
            if (characters[this_chid]?.avatar !== avatar) throw new Error('The world was installed. Open it from the selected narrator’s chat list.');
            if (getChatIdentity().chatId !== created.chatId) await openWorldChat(created);
            launched = true; busy = false;
            await dialog.completeAffirmative();
        } catch (error) { status.textContent = error.message; } finally { busy = false; host.inert = false; }
    };
    if (initialWorld) load(initialWorld);
    else refresh();
    await dialog.show();
    if (launched && !inSimulation) {
        const { openWorldSimulation } = await import('../extensions/multihog/src/ui/panel/world-simulation.js');
        await openWorldSimulation();
    }
    return launched;
}
