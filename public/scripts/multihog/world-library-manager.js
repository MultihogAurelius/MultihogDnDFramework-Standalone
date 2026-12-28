import { Popup, POPUP_TYPE } from '../popup.js';
import { applySettingsThemeToPopup } from '../extensions/multihog/src/ui/settings-popup.js';
import {
    deleteSavedWorld, downloadSavedWorldPackage, duplicateSavedWorld, importSavedWorld, listSavedWorlds,
    previewSavedWorld, readSavedWorldFile, renameSavedWorld, savedWorldPreviewSummary,
} from './world-library-client.js';
import { createMutationEnvelopeStore } from './mutation-envelope.js';

const libraryMutations = createMutationEnvelopeStore();

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(label, action, id = '') {
    const node = element('button', 'rt-world-library-button', label);
    node.type = 'button';
    node.dataset.action = action;
    if (id) node.dataset.id = id;
    return node;
}

function worldRow(world, onSelect) {
    const row = element('div', 'rt-world-library-row');
    row.dataset.id = world.id;
    const copy = element('div', 'rt-world-library-row-copy');
    copy.append(element('strong', '', world.title));
    copy.append(element('small', '', `${world.id} · revision ${world.revision}`));
    const actions = element('div', 'rt-world-library-row-actions');
    const preview = button('Preview', 'preview', world.id);
    preview.addEventListener('click', () => onSelect(world));
    actions.append(preview, button('Simulate', 'simulate', world.id),
        button('Rename', 'rename', world.id), button('Duplicate', 'duplicate', world.id),
        button('Export file', 'download', world.id), button('Delete', 'delete', world.id));
    row.append(copy, actions);
    return row;
}

/**
 * Manage only explicitly saved library entries. This popup never lists or opens chats.
 * The optional onChanged callback is used by the adventure picker to refresh its draft choices.
 */
export async function openWorldLibraryManager({ onChanged = () => {} } = {}) {
    const host = element('div', 'rt-world-library-manager');
    host.innerHTML = `
        <h3>World Library</h3>
        <p class="rt-world-library-help">Only explicitly saved worlds appear here. Browsing or editing a campaign does not add it to the library.</p>
        <div class="rt-world-library-toolbar">
            <button type="button" class="rt-world-library-button" data-action="create">Create world</button>
            <button type="button" class="rt-world-library-button" data-action="import">Import world file</button>
            <input type="file" accept=".json,application/json" hidden>
        </div>
        <div data-list class="rt-world-library-list" aria-live="polite"></div>
        <section data-preview hidden>
            <h4 data-preview-title></h4>
            <p data-preview-meta></p>
            <div data-preview-labels></div>
            <details><summary>Read-only world package</summary><pre data-preview-package></pre></details>
        </section>
        <p data-status role="status" aria-live="polite"></p>`;
    const list = host.querySelector('[data-list]');
    const preview = host.querySelector('[data-preview]');
    const status = host.querySelector('[data-status]');
    const file = host.querySelector('input[type=file]');
    let worlds = [], selected = null, busy = false, requestSerial = 0, previewController = null;
    const dialog = new Popup(host, POPUP_TYPE.TEXT, '', { leftAlign: true, wide: true, large: true,
        allowVerticalScrolling: true, okButton: 'Close', onClosing: () => !busy });
    applySettingsThemeToPopup(dialog);

    function report(message) { status.textContent = String(message || ''); }
    function renderList() {
        list.replaceChildren();
        if (!worlds.length) {
            list.append(element('p', 'rt-world-library-empty',
                'The library is empty. Create or import a world, or use Export World As… from a campaign World Map.'));
            return;
        }
        for (const world of worlds) list.append(worldRow(world, selectWorld));
    }
    function findWorld(id) { return worlds.find(world => world.id === id) || null; }
    function showPreview(packageValue, revision) {
        const summary = savedWorldPreviewSummary({ ...packageValue, revision });
        preview.hidden = false;
        host.querySelector('[data-preview-title]').textContent = summary.title;
        host.querySelector('[data-preview-meta]').textContent =
            `${summary.id} · revision ${summary.revision} · ${summary.locations} locations · ${summary.routes} routes · ${summary.journeys} active journeys${summary.clock ? ` · ${summary.clock}` : ''}`;
        const labels = host.querySelector('[data-preview-labels]');
        labels.replaceChildren();
        for (const label of summary.labels) labels.append(element('span', 'rt-world-library-label', label));
        if (summary.labels.length > summary.locations) labels.append(element('span', '', ` … ${summary.locations - summary.labels.length} more`));
        host.querySelector('[data-preview-package]').textContent = JSON.stringify(packageValue, null, 2);
    }
    async function selectWorld(world) {
        if (busy) return;
        const serial = ++requestSerial;
        previewController?.abort();
        previewController = new AbortController();
        selected = world;
        preview.hidden = true;
        report(`Loading ${world.title}…`);
        try {
            const result = await previewSavedWorld(world.id, world.revision, { signal: previewController.signal });
            if (serial !== requestSerial || selected?.id !== world.id || selected?.revision !== world.revision) return;
            showPreview(result.package, result.revision);
            report('');
        } catch (error) {
            if (serial === requestSerial && !previewController.signal.aborted) report(error.message);
        }
    }
    async function refresh() {
        const serial = ++requestSerial;
        previewController?.abort();
        report('Loading saved worlds…');
        try {
            const next = await listSavedWorlds();
            if (serial !== requestSerial) return;
            worlds = next;
            if (selected) selected = worlds.find(world => world.id === selected.id) || null;
            renderList();
            report(worlds.length ? '' : 'No saved worlds yet.');
            onChanged(worlds);
        } catch (error) {
            if (serial === requestSerial) report(error.message);
        }
    }
    async function mutate(action) {
        if (busy || !selected) return;
        const world = findWorld(selected.id);
        if (!world) { report('The selected world is no longer in the library. Refresh and try again.'); await refresh(); return; }
        busy = true;
        host.inert = true;
        let mutationKey = null;
        try {
            if (action === 'rename') {
                const name = globalThis.prompt('Rename saved world', world.title);
                if (name === null) return;
                if (!name.trim()) throw new Error('Enter a world name.');
                mutationKey = `rename:${JSON.stringify([world.id, name, world.revision])}`;
                const args = libraryMutations.get(mutationKey, () => ({ worldId: world.id, name, expectedRevision: world.revision }));
                await renameSavedWorld(args.worldId, args.name, args.expectedRevision, { mutationId: args.mutationId });
            } else if (action === 'duplicate') {
                mutationKey = `duplicate:${JSON.stringify([world.id, world.revision, `${world.title} copy`])}`;
                const args = libraryMutations.get(mutationKey, () => ({ worldId: world.id, expectedRevision: world.revision,
                    name: `${world.title} copy` }));
                await duplicateSavedWorld(args.worldId, args.expectedRevision, { name: args.name, mutationId: args.mutationId });
            } else if (action === 'delete') {
                if (!globalThis.confirm(`Delete “${world.title}” from the library? Existing adventures and simulations keep their own copies.`)) return;
                mutationKey = `delete:${JSON.stringify([world.id, world.revision])}`;
                const args = libraryMutations.get(mutationKey, () => ({ worldId: world.id, expectedRevision: world.revision }));
                await deleteSavedWorld(args.worldId, args.expectedRevision, { mutationId: args.mutationId });
                selected = null;
                preview.hidden = true;
            } else if (action === 'download') {
                const result = await previewSavedWorld(world.id, world.revision);
                downloadSavedWorldPackage(result.package);
                return;
            }
            if (mutationKey) libraryMutations.acknowledge(mutationKey);
            report('Saved.');
            await refresh();
        } catch (error) {
            if (mutationKey) libraryMutations.fail(mutationKey, error);
            report(error.message);
        } finally { busy = false; host.inert = false; }
    }
    host.addEventListener('click', async event => {
        const action = event.target.closest('button[data-action]')?.dataset.action;
        if (!action || busy) return;
        if (['rename', 'duplicate', 'delete', 'download'].includes(action)) {
            const id = event.target.closest('button[data-action]').dataset.id;
            selected = findWorld(id) || selected;
            if (selected?.id === id) await mutate(action);
            return;
        }
        if (action === 'simulate') {
            const world = findWorld(event.target.closest('button[data-action]').dataset.id);
            if (!world) return;
            const { openIndependentWorldSimulation } = await import('./world-simulation-panel.js');
            await openIndependentWorldSimulation({ worldId: world.id, revision: world.revision, onChanged: refresh });
            return;
        }
        if (action === 'import') { file.click(); return; }
        if (action === 'create') {
            const form = element('div', 'rt-world-library-manager');
            form.innerHTML = '<h3>Create world</h3><p>This creates an independent library entry without opening a chat or Narrator.</p>'
                + '<label>World name<input data-name maxlength="120"></label>'
                + '<label>Premise<textarea data-premise rows="4" maxlength="8000"></textarea></label>'
                + '<label>Starting time<input data-time value="Day 1, 08:00"></label>'
                + '<label>Regions <input type="number" data-regions min="1" max="4" value="1"></label>'
                + '<label>Sites per region <input type="number" data-sites min="1" max="8" value="1"></label>'
                + '<label>Map flavor (optional)<textarea data-flavor rows="2" maxlength="2000"></textarea></label>'
                + '<label>Lore notes (optional)<textarea data-lore rows="3" maxlength="8000"></textarea></label>'
                + '<p data-status role="status"></p>';
            const createDialog = new Popup(form, POPUP_TYPE.CONFIRM, '', { okButton: 'Create', leftAlign: true });
            const result = await createDialog.show();
            if (result !== 1) return;
            const name = form.querySelector('[data-name]').value.trim();
            const premise = form.querySelector('[data-premise]').value.trim();
            const time = form.querySelector('[data-time]').value.trim();
            const regionCount = form.querySelector('[data-regions]').value;
            const sitesPerRegion = form.querySelector('[data-sites]').value;
            const mapFlavor = form.querySelector('[data-flavor]').value.trim();
            const lore = form.querySelector('[data-lore]').value.trim();
            if (!name || !premise) { report('Enter a world name and premise.'); return; }
            busy = true; host.inert = true;
            const mutationKey = `create:${JSON.stringify({ title: name, premise, time, regionCount, sitesPerRegion, mapFlavor, lore })}`;
            try {
                const { createSavedWorld } = await import('./world-library-client.js');
                const args = libraryMutations.get(mutationKey, () => ({ title: name, premise, time, regionCount, sitesPerRegion, mapFlavor, lore }));
                await createSavedWorld({ ...args, mutationId: args.mutationId });
                libraryMutations.acknowledge(mutationKey);
                report('World created.');
                await refresh();
            } catch (error) {
                libraryMutations.fail(mutationKey, error);
                report(error.message);
            } finally { busy = false; host.inert = false; }
        }
    });
    file.addEventListener('change', async () => {
        if (!file.files?.length || busy) return;
        busy = true; host.inert = true;
        let mutationKey = null;
        try {
            const packageValue = await readSavedWorldFile(file.files[0]);
            mutationKey = `import:${JSON.stringify(packageValue)}`;
            const args = libraryMutations.get(mutationKey, () => ({ package: packageValue }));
            await importSavedWorld(args.package, { mutationId: args.mutationId });
            libraryMutations.acknowledge(mutationKey);
            report('World imported.');
            await refresh();
        } catch (error) {
            if (mutationKey) libraryMutations.fail(mutationKey, error);
            report(error.message);
        } finally { busy = false; host.inert = false; file.value = ''; }
    });
    renderList();
    await refresh();
    await dialog.show();
    requestSerial++;
    previewController?.abort();
    return selected;
}
