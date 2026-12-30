import { Popup, POPUP_TYPE } from '../popup.js';
import { applySettingsThemeToPopup } from '../extensions/multihog/src/ui/settings-popup.js';
import {
    createSavedWorld, deleteSavedWorld, deleteWorldSimulation, downloadSavedWorldPackage, duplicateSavedWorld, importSavedWorld,
    listSavedWorlds, listWorldSimulations, previewSavedWorld, readSavedWorldFile, renameSavedWorld, savedWorldPreviewSummary,
} from './world-library-client.js';
import {
    buildDiabloBootlegWorld,
    buildStarshipBootlegWorld,
    DIABLO_BOOTLEG_TITLE,
    scenarioPackageToLibraryWorld,
    STARSHIP_BOOTLEG_TITLE,
    worldLibraryChart,
} from './world-library-package.js';
import { buildGeneratedWorld, SALT_BELOW, validateWorldPackage } from './world-package.js';
import { mountWorldChart } from './world-chart.js';
import { createMutationEnvelopeStore } from './mutation-envelope.js';
import {
    formatFriendlyWorldLabel,
    openThemedConfirm,
    openThemedTextPrompt,
} from './world-simulation-ui.js';

const libraryMutations = createMutationEnvelopeStore();

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function actionButton(label, action, { id = '', icon = '', variant = '' } = {}) {
    const node = element('button', `rt-world-library-button${variant ? ` ${variant}` : ''}`);
    node.type = 'button';
    node.dataset.action = action;
    if (id) node.dataset.id = id;
    if (icon) {
        const i = element('i', `fa-solid fa-${icon}`);
        i.setAttribute('aria-hidden', 'true');
        node.append(i);
    }
    node.append(label);
    return node;
}

function mountOptionalChart(container, pkg, onSelect) {
    if (!container) return;
    if (typeof document.createElementNS !== 'function' || !pkg) {
        container.hidden = true;
        return;
    }
    const chart = worldLibraryChart(pkg);
    if (!chart.territories.length && !chart.sites.length) {
        container.hidden = true;
        return;
    }
    container.hidden = false;
    mountWorldChart(container, chart, site => onSelect?.(site));
}

function worldRow(world, allWorlds, { simulateMode = false, onSelect }) {
    const row = element('div', 'rt-world-library-row');
    row.dataset.id = world.id;
    row.title = `ID: ${world.id} · revision ${world.revision}`;
    const copy = element('div', 'rt-world-library-row-copy');
    copy.append(element('strong', '', formatFriendlyWorldLabel(world, allWorlds)));
    const actions = element('div', 'rt-world-library-row-actions');
    const preview = actionButton('Preview', 'preview', { id: world.id, icon: 'eye' });
    preview.addEventListener('click', () => onSelect(world));
    const simulate = actionButton('Simulate (beta)', 'simulate', {
        id: world.id,
        icon: 'clock',
        variant: simulateMode ? 'is-primary' : '',
    });
    const rename = actionButton('Rename', 'rename', { id: world.id, icon: 'pen' });
    const duplicate = actionButton('Duplicate', 'duplicate', { id: world.id, icon: 'copy' });
    const download = actionButton('Export file', 'download', { id: world.id, icon: 'download' });
    const remove = actionButton('Delete', 'delete', { id: world.id, icon: 'trash', variant: 'is-danger' });
    if (simulateMode) {
        actions.append(simulate, preview, rename, duplicate, download, remove);
    } else {
        actions.append(preview, simulate, rename, duplicate, download, remove);
    }
    row.append(copy, actions);
    return row;
}

function activeSimulationRow(sim) {
    const row = element('div', 'rt-world-library-row rt-world-library-active-sim');
    row.dataset.id = sim.libraryWorldId;
    row.title = `Runtime: ${sim.worldId} · revision ${sim.revision}`;
    const copy = element('div', 'rt-world-library-row-copy');
    copy.append(element('strong', '', sim.title || 'Active simulation'));
    const statusLabel = sim.schedule?.enabled
        ? `Running continuously · +${sim.schedule.advanceMinutes / 60} h every ${sim.schedule.intervalMs / 1000} s`
        : (sim.status === 'running' ? 'Tick in progress' : 'Ready to resume');
    copy.append(element('small', '', statusLabel));
    const actions = element('div', 'rt-world-library-row-actions');
    actions.append(
        actionButton('Open Simulation', 'simulate', {
            id: sim.libraryWorldId,
            icon: 'play',
            variant: 'is-primary',
        }),
        actionButton('Delete', 'delete-sim', {
            id: sim.worldId,
            icon: 'trash',
            variant: 'is-danger',
        }),
    );
    row.append(copy, actions);
    return row;
}

/**
 * Return a world title that does not collide with existing saved worlds,
 * appending ` #2`, ` #3`, etc. to duplicates within the 120-character limit.
 */
export function nextUniqueStarterTitle(title, existingWorlds = []) {
    const base = String(title || '').trim();
    if (!base) return '';
    const taken = new Set(
        (Array.isArray(existingWorlds) ? existingWorlds : [])
            .map(world => String(typeof world === 'string' ? world : world?.title || '').trim().toLowerCase())
            .filter(Boolean),
    );
    if (!taken.has(base.toLowerCase())) return base;
    let n = 2;
    while (true) {
        const suffix = ` #${n}`;
        const candidate = `${base.slice(0, 120 - suffix.length).trimEnd()}${suffix}`;
        if (!taken.has(candidate.toLowerCase())) return candidate;
        n++;
    }
}

/** Add the bundled starter world directly into the library. */
async function saveStarterWorld(title, kind = 'salt', existingWorlds = []) {
    const defaultTitle = kind === 'diablo'
        ? DIABLO_BOOTLEG_TITLE
        : kind === 'starship'
            ? STARSHIP_BOOTLEG_TITLE
            : SALT_BELOW.title;
    const requestedTitle = String(title || defaultTitle).trim();
    if (!requestedTitle) throw new Error('Enter a world name.');
    const customTitle = nextUniqueStarterTitle(requestedTitle, existingWorlds);
    const pkg = kind === 'diablo'
        ? buildDiabloBootlegWorld({ title: customTitle })
        : kind === 'starship'
            ? buildStarshipBootlegWorld({ title: customTitle })
            : scenarioPackageToLibraryWorld({ ...SALT_BELOW, title: customTitle });
    const mutationKey = `starter:${JSON.stringify([kind, customTitle])}`;
    const args = libraryMutations.get(mutationKey, () => ({ package: pkg, name: customTitle }));
    try {
        const result = await importSavedWorld(args.package, { name: args.name, mutationId: args.mutationId });
        libraryMutations.acknowledge(mutationKey);
        return { result, title: customTitle };
    } catch (error) {
        libraryMutations.fail(mutationKey, error);
        throw error;
    }
}

/**
 * Create-world dialog with three tabs: Generate with AI, Starter Worlds (The Salt Below & Diablo Bootleg),
 * and Blank Scaffold. Validates inline and never closes or wipes inputs on error.
 */
async function openCreateWorldDialog({ existingWorlds = [] } = {}) {
    const form = element('div', 'rt-map-studio rt-world-library-manager rt-world-create-dialog');
    form.innerHTML = `
        <h3>Create World</h3>
        <p class="rt-world-library-help">Adds an independent world to your library without opening a chat or Narrator.</p>
        <div class="rt-world-create-tabs" role="tablist" aria-label="Creation method">
            <button type="button" class="rt-world-library-button is-active" data-create-tab="ai" role="tab" aria-selected="true"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>Generate with AI</button>
            <button type="button" class="rt-world-library-button" data-create-tab="starter" role="tab" aria-selected="false"><i class="fa-solid fa-anchor" aria-hidden="true"></i>Starter Worlds</button>
            <button type="button" class="rt-world-library-button" data-create-tab="blank" role="tab" aria-selected="false"><i class="fa-solid fa-border-none" aria-hidden="true"></i>Blank Scaffold</button>
        </div>

        <section data-create-pane="ai">
            <div class="rt-world-create-grid">
                <label>World name<input data-ai-name maxlength="120" placeholder="e.g., The Brine Coast"></label>
                <label>Starting time<input data-ai-time value="Day 1, 08:00" maxlength="80"></label>
            </div>
            <label>Premise<textarea data-ai-premise rows="3" maxlength="8000" placeholder="Describe the places, tensions, and conflicts of your world"></textarea></label>
            <div class="rt-world-create-grid">
                <label>Regions<input type="number" data-ai-regions min="1" max="4" value="2"></label>
                <label>Sites per region<input type="number" data-ai-sites min="1" max="3" value="2"></label>
            </div>
            <label>Map flavor &amp; lore (optional)<textarea data-ai-flavor rows="2" maxlength="8000" placeholder="Terrain, climate, naming style, and roads between settlements"></textarea></label>
            <div class="rt-world-library-toolbar">
                <button type="button" class="rt-world-library-button is-primary" data-create-action="ai-generate"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i><span data-ai-gen-label>Generate Preview</span></button>
                <button type="button" class="rt-world-library-button is-primary" data-create-action="ai-save" disabled><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i>Save to Library</button>
            </div>
            <div data-ai-preview hidden>
                <p class="rt-world-library-help" data-ai-summary></p>
                <div class="mh-world rt-world-library-chart" data-ai-chart hidden></div>
                <details><summary>Sites, roads, and lore</summary><pre data-ai-review></pre></details>
            </div>
        </section>

        <section data-create-pane="starter" hidden>
            <p class="rt-world-library-help"><strong>The Salt Below (Darkest Dungeon Bootleg)</strong> — The Hamlet (with five recruits and two champions), Salt Port, and three nearby dungeons (The Ossuary, The Warrens, The Sunken Cove) in The Brine Coast, plus the distant vampire-haunted Breach in The Crimson Seat.</p>
            <div class="rt-world-library-toolbar">
                <label>World name<input data-starter-name maxlength="120" value="The Salt Below (Darkest Dungeon Bootleg)"></label>
                <button type="button" class="rt-world-library-button is-primary" data-create-action="starter-save"><i class="fa-solid fa-plus" aria-hidden="true"></i>Add to Library</button>
            </div>
            <div class="mh-world rt-world-library-chart" data-starter-chart hidden></div>
            <p class="rt-world-library-help"><strong>The Cathedral of Ash (Diablo Bootleg)</strong> — Explore two dungeon levels beneath Tristram while Hearthwick debates closing the only road bringing grain to the village.</p>
            <div class="rt-world-library-toolbar">
                <label>World name<input data-diablo-name maxlength="120" value="The Cathedral of Ash (Diablo Bootleg)"></label>
                <button type="button" class="rt-world-library-button is-primary" data-create-action="diablo-save"><i class="fa-solid fa-plus" aria-hidden="true"></i>Add to Library</button>
            </div>
            <p class="rt-world-library-help"><strong>Dropzone Bravo (Starship Troopers with Popular Game Characters)</strong> — Doomguy, Duke Nukem, JC Denton, Max Payne, Super Mario, Gordon Freeman, Lara Croft, and a Whiterun Guard holding out against massive bug swarms and heavy hive bosses.</p>
            <div class="rt-world-library-toolbar">
                <label>World name<input data-starship-name maxlength="120" value="Dropzone Bravo (Starship Troopers with Popular Game Characters)"></label>
                <button type="button" class="rt-world-library-button is-primary" data-create-action="starship-save"><i class="fa-solid fa-plus" aria-hidden="true"></i>Add to Library</button>
            </div>
        </section>

        <section data-create-pane="blank" hidden>
            <p class="rt-world-library-help">Creates placeholder regions and sites without AI. No local maps or roads are generated yet — use this when you want a minimal starting scaffold.</p>
            <div class="rt-world-create-grid">
                <label>World name<input data-name maxlength="120" placeholder="e.g., My Custom World"></label>
                <label>Starting time<input data-time value="Day 1, 08:00" maxlength="80"></label>
            </div>
            <label>Premise<textarea data-premise rows="3" maxlength="8000" placeholder="Describe the setting"></textarea></label>
            <div class="rt-world-create-grid">
                <label>Regions<input type="number" data-regions min="1" max="4" value="1"></label>
                <label>Sites per region<input type="number" data-sites min="1" max="8" value="1"></label>
            </div>
            <label>Map flavor (optional)<textarea data-flavor rows="2" maxlength="2000"></textarea></label>
            <label>Lore notes (optional)<textarea data-lore rows="2" maxlength="8000"></textarea></label>
            <div class="rt-world-library-toolbar">
                <button type="button" class="rt-world-library-button is-primary" data-create-action="blank-save"><i class="fa-solid fa-plus" aria-hidden="true"></i>Create Blank World</button>
            </div>
        </section>

        <p data-status role="status" aria-live="polite" class="rt-world-prompt-status"></p>`;

    const q = sel => form.querySelector(sel);
    q('[data-starter-name]').value = nextUniqueStarterTitle(SALT_BELOW.title, existingWorlds);
    q('[data-diablo-name]').value = nextUniqueStarterTitle(DIABLO_BOOTLEG_TITLE, existingWorlds);
    q('[data-starship-name]').value = nextUniqueStarterTitle(STARSHIP_BOOTLEG_TITLE, existingWorlds);
    const status = q('[data-status]');
    const report = msg => { if (status) status.textContent = String(msg || ''); };
    let busy = false;
    let created = false;
    let aiDraftLibraryPkg = null;

    const dialog = new Popup(form, POPUP_TYPE.TEXT, '', {
        okButton: 'Close',
        wide: true,
        large: true,
        leftAlign: true,
        allowVerticalScrolling: true,
        onClosing: () => !busy,
    });
    applySettingsThemeToPopup(dialog);

    function setTab(tab) {
        for (const btn of form.querySelectorAll?.('[data-create-tab]') || []) {
            const active = btn.dataset.createTab === tab;
            btn.classList?.toggle?.('is-active', active);
            btn.setAttribute?.('aria-selected', String(active));
        }
        for (const pane of form.querySelectorAll?.('[data-create-pane]') || []) {
            pane.hidden = pane.dataset.createPane !== tab;
        }
        report('');
        if (tab === 'starter') {
            try {
                const pkg = scenarioPackageToLibraryWorld(SALT_BELOW);
                mountOptionalChart(q('[data-starter-chart]'), pkg, site => report(site.label));
            } catch { /* ignore preview errors */ }
        }
    }

    function invalidateAiDraft() {
        aiDraftLibraryPkg = null;
        const saveBtn = q('[data-create-action="ai-save"]');
        if (saveBtn) saveBtn.disabled = true;
        const preview = q('[data-ai-preview]');
        if (preview) preview.hidden = true;
        const genLabel = q('[data-ai-gen-label]');
        if (genLabel) genLabel.textContent = 'Generate Preview';
    }

    form.addEventListener('input', event => {
        const target = event?.target;
        if (!target) return;
        if (['ai-name', 'ai-time', 'ai-premise', 'ai-regions', 'ai-sites', 'ai-flavor']
            .some(attr => target === q(`[data-${attr}]`))) {
            invalidateAiDraft();
        }
    });

    form.addEventListener('click', async event => {
        const tabBtn = event.target.closest('[data-create-tab]');
        if (tabBtn && !busy) {
            setTab(tabBtn.dataset.createTab);
            return;
        }
        const actionBtn = event.target.closest('[data-create-action]');
        const action = actionBtn?.dataset.createAction;
        if (!action || busy) return;

        if (action === 'ai-generate') {
            const title = q('[data-ai-name]').value.trim();
            const premise = q('[data-ai-premise]').value.trim();
            const time = q('[data-ai-time]').value.trim();
            const regionCount = Number(q('[data-ai-regions]').value);
            const sitesPerRegion = Number(q('[data-ai-sites]').value);
            const flavor = q('[data-ai-flavor]').value.trim();
            if (!title || !premise) { report('Enter a world name and premise.'); return; }
            if (!Number.isInteger(regionCount) || regionCount < 1 || regionCount > 4
                || !Number.isInteger(sitesPerRegion) || sitesPerRegion < 1 || sitesPerRegion > 3) {
                report('Choose 1–4 regions and 1–3 sites per region.');
                return;
            }
            try {
                validateWorldPackage({ format: 'multihog-world', version: 1, title, premise, time });
            } catch (error) {
                report(error.message);
                return;
            }
            busy = true;
            form.inert = true;
            report('Generating sites, roads, factions, and lore…');
            try {
                const { askStudio } = await import('./studio-assistant.js');
                const response = await askStudio('world', { title, premise, time, regionCount, sitesPerRegion }, flavor);
                const scenario = buildGeneratedWorld({ title, premise, time, regionCount, sitesPerRegion }, response);
                const libPkg = scenarioPackageToLibraryWorld(scenario);
                aiDraftLibraryPkg = libPkg;
                const summary = savedWorldPreviewSummary(libPkg);
                q('[data-ai-summary]').textContent = `${summary.locations} locations · ${summary.routes} routes · ${summary.clock}`;
                mountOptionalChart(q('[data-ai-chart]'), libPkg, site => report(site.label));
                const reviewEl = q('[data-ai-review]');
                if (reviewEl) {
                    reviewEl.textContent = [
                        libPkg.simulation?.campaignConfig?.worldInstructions?.campaign || '',
                        ...scenario.sites.map(s => `${s.name}: ${s.premise || ''}`),
                        ...scenario.routes.map(r => `${r.name} (${r.km} km)`),
                    ].filter(Boolean).join('\n\n');
                }
                q('[data-ai-preview]').hidden = false;
                q('[data-create-action="ai-save"]').disabled = false;
                q('[data-ai-gen-label]').textContent = 'Regenerate Preview';
                report('Preview ready. Review the map and click Save to Library.');
            } catch (error) {
                report(error.message);
            } finally {
                busy = false;
                form.inert = false;
            }
            return;
        }

        if (action === 'ai-save') {
            if (!aiDraftLibraryPkg) { report('Generate a preview first.'); return; }
            busy = true;
            form.inert = true;
            report('Saving world to library…');
            const mutationKey = `create-ai:${JSON.stringify(aiDraftLibraryPkg)}`;
            try {
                const args = libraryMutations.get(mutationKey, () => ({ package: aiDraftLibraryPkg, name: aiDraftLibraryPkg.title }));
                await importSavedWorld(args.package, { name: args.name, mutationId: args.mutationId });
                libraryMutations.acknowledge(mutationKey);
                created = true;
                busy = false;
                await dialog.completeAffirmative();
            } catch (error) {
                libraryMutations.fail(mutationKey, error);
                report(error.message);
            } finally {
                busy = false;
                form.inert = false;
            }
            return;
        }

        if (action === 'starter-save' || action === 'diablo-save' || action === 'starship-save') {
            const kind = action === 'diablo-save' ? 'diablo' : action === 'starship-save' ? 'starship' : 'salt';
            const inputSel = kind === 'diablo' ? '[data-diablo-name]' : kind === 'starship' ? '[data-starship-name]' : '[data-starter-name]';
            const name = q(inputSel).value.trim();
            if (!name) { report('Enter a world name.'); return; }
            busy = true;
            form.inert = true;
            report('Adding starter world…');
            try {
                await saveStarterWorld(name, kind, existingWorlds);
                created = true;
                busy = false;
                await dialog.completeAffirmative();
            } catch (error) {
                report(error.message);
            } finally {
                busy = false;
                form.inert = false;
            }
            return;
        }

        if (action === 'blank-save') {
            const name = q('[data-name]').value.trim();
            const premise = q('[data-premise]').value.trim();
            const time = q('[data-time]').value.trim();
            const regionCount = q('[data-regions]').value;
            const sitesPerRegion = q('[data-sites]').value;
            const mapFlavor = q('[data-flavor]').value.trim();
            const lore = q('[data-lore]').value.trim();
            if (!name || !premise) { report('Enter a world name and premise.'); return; }
            busy = true;
            form.inert = true;
            report('Creating blank world…');
            const mutationKey = `create:${JSON.stringify({ title: name, premise, time, regionCount, sitesPerRegion, mapFlavor, lore })}`;
            try {
                const args = libraryMutations.get(mutationKey, () => ({ title: name, premise, time, regionCount, sitesPerRegion, mapFlavor, lore }));
                await createSavedWorld({ ...args, mutationId: args.mutationId });
                libraryMutations.acknowledge(mutationKey);
                created = true;
                busy = false;
                await dialog.completeAffirmative();
            } catch (error) {
                libraryMutations.fail(mutationKey, error);
                report(error.message);
            } finally {
                busy = false;
                form.inert = false;
            }
        }
    });

    await dialog.show();
    return created;
}

/**
 * Manage only explicitly saved library entries. This popup never lists or opens chats.
 * When mode === 'simulate', emphasizes active background simulations and 1-click Simulate.
 */
export async function openWorldLibraryManager({ mode = 'manage', onChanged = () => {}, campaignSettings = null } = {}) {
    const simulateMode = mode === 'simulate';
    const host = element('div', 'rt-world-library-manager');
    host.innerHTML = `
        <h3>${simulateMode ? 'Simulate a World (beta)' : 'World Library'}</h3>
        <p class="rt-world-library-help">${simulateMode
        ? 'Advance a saved world forward in time without a player character or chat, or resume an active simulation.'
        : 'Saved worlds are reusable across adventures and independent simulations. Export any campaign from its World Map.'}</p>
        <div class="rt-world-library-toolbar">
            <button type="button" class="rt-world-library-button${simulateMode ? '' : ' is-primary'}" data-action="create"><i class="fa-solid fa-plus" aria-hidden="true"></i>Create world</button>
            <button type="button" class="rt-world-library-button" data-action="import"><i class="fa-solid fa-upload" aria-hidden="true"></i>Import world file</button>
            <input type="file" accept=".json,application/json" hidden>
        </div>
        <details class="rt-world-library-starters">
            <summary class="rt-world-library-button"><i class="fa-solid fa-box-archive" aria-hidden="true"></i>Starter worlds</summary>
            <div class="rt-world-library-toolbar">
                <button type="button" class="rt-world-library-button" data-action="quick-starter"><i class="fa-solid fa-anchor" aria-hidden="true"></i>The Salt Below (Darkest Dungeon Bootleg)</button>
                <button type="button" class="rt-world-library-button" data-action="quick-diablo"><i class="fa-solid fa-skull" aria-hidden="true"></i>The Cathedral of Ash (Diablo Bootleg)</button>
                <button type="button" class="rt-world-library-button" data-action="quick-starship"><i class="fa-solid fa-bug" aria-hidden="true"></i>Dropzone Bravo (Starship Troopers with Popular Game Characters)</button>
            </div>
        </details>
        <section data-active-sims-section hidden>
            <h4 class="rt-world-library-subhead">Active simulations</h4>
            <div data-active-sims class="rt-world-library-list"></div>
        </section>
        <div data-list class="rt-world-library-list" aria-live="polite"></div>
        <section data-preview hidden>
            <div class="rt-world-library-preview-head">
                <h4 data-preview-title></h4>
                <button type="button" class="rt-world-library-button" data-action="close-preview"><i class="fa-solid fa-xmark" aria-hidden="true"></i>Close preview</button>
            </div>
            <p class="rt-world-library-help" data-preview-meta></p>
            <div class="mh-world rt-world-library-chart" data-preview-chart hidden></div>
            <div data-preview-labels></div>
            <details><summary>Technical world package (JSON)</summary><pre data-preview-package></pre></details>
        </section>
        <p data-status role="status" aria-live="polite"></p>`;
    const list = host.querySelector('[data-list]');
    const activeSimsSection = host.querySelector('[data-active-sims-section]');
    const activeSimsList = host.querySelector('[data-active-sims]');
    const preview = host.querySelector('[data-preview]');
    const previewChart = host.querySelector('[data-preview-chart]');
    const status = host.querySelector('[data-status]');
    const file = host.querySelector('input[type=file]');
    let worlds = [], activeSims = [], selected = null, busy = false, requestSerial = 0, previewController = null;
    const dialog = new Popup(host, POPUP_TYPE.TEXT, '', { leftAlign: true, wide: true, large: true,
        allowVerticalScrolling: true, okButton: 'Close', onClosing: () => !busy });
    applySettingsThemeToPopup(dialog);

    function report(message) { status.textContent = String(message || ''); }
    function renderActiveSimulations() {
        if (!activeSimsSection || !activeSimsList) return;
        const visible = simulateMode ? activeSims.filter(sim => worlds.some(world => world.id === sim.libraryWorldId)) : [];
        activeSimsSection.hidden = !visible.length;
        activeSimsList.replaceChildren();
        for (const sim of visible) activeSimsList.append(activeSimulationRow(sim));
    }
    function renderList() {
        list.replaceChildren();
        renderActiveSimulations();
        if (!worlds.length) {
            const empty = element('div', 'rt-world-library-empty');
            empty.append(element('p', '',
                'Your library is empty. Load a bundled starter world, create a new world, import a file, or export one from a campaign World Map.'));
            const emptyActions = element('div', 'rt-world-library-toolbar');
            emptyActions.append(
                actionButton('Load Starter: The Salt Below (Darkest Dungeon Bootleg)', 'quick-starter', { icon: 'anchor', variant: 'is-primary' }),
                actionButton('Load Starter: The Cathedral of Ash (Diablo Bootleg)', 'quick-diablo', { icon: 'skull' }),
                actionButton('Load Starter: Dropzone Bravo (Starship Troopers with Popular Game Characters)', 'quick-starship', { icon: 'bug' }),
                actionButton('Create world', 'create', { icon: 'plus' }),
                actionButton('Import world file', 'import', { icon: 'upload' }),
            );
            empty.append(emptyActions);
            list.append(empty);
            return;
        }
        for (const world of worlds) list.append(worldRow(world, worlds, { simulateMode, onSelect: selectWorld }));
    }
    function findWorld(id) { return worlds.find(world => world.id === id) || null; }
    function syncPreviewButtons() {
        const activeId = !preview.hidden ? selected?.id : '';
        for (const btn of list.querySelectorAll?.('button[data-action="preview"]') || []) {
            const active = Boolean(activeId && btn.dataset?.id === activeId);
            btn.classList?.toggle?.('is-active', active);
            btn.setAttribute?.('aria-pressed', String(active));
        }
    }
    function closePreview() {
        requestSerial++;
        previewController?.abort();
        selected = null;
        preview.hidden = true;
        previewChart.hidden = true;
        previewChart.replaceChildren();
        syncPreviewButtons();
        report('');
    }
    function showPreview(packageValue, revision) {
        const summary = savedWorldPreviewSummary({ ...packageValue, revision });
        preview.hidden = false;
        host.querySelector('[data-preview-title]').textContent = summary.title;
        host.querySelector('[data-preview-meta]').textContent =
            `${summary.locations} location${summary.locations === 1 ? '' : 's'} · ${summary.routes} route${summary.routes === 1 ? '' : 's'} · ${summary.journeys} active journey${summary.journeys === 1 ? '' : 's'}${summary.clock ? ` · ${summary.clock}` : ''}`;
        mountOptionalChart(previewChart, packageValue, site => report(site.label));
        const labels = host.querySelector('[data-preview-labels]');
        labels.replaceChildren();
        for (const label of summary.labels) labels.append(element('span', 'rt-world-library-label', label));
        if (summary.locations > summary.labels.length) {
            labels.append(element('span', 'rt-world-library-help', ` … ${summary.locations - summary.labels.length} more`));
        }
        host.querySelector('[data-preview-package]').textContent = JSON.stringify(packageValue, null, 2);
        syncPreviewButtons();
    }
    async function selectWorld(world) {
        if (busy) return;
        if (!preview.hidden && selected?.id === world.id) {
            closePreview();
            return;
        }
        const serial = ++requestSerial;
        previewController?.abort();
        previewController = new AbortController();
        selected = world;
        preview.hidden = true;
        syncPreviewButtons();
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
            const [next, sims] = await Promise.all([
                listSavedWorlds(),
                simulateMode ? listWorldSimulations().catch(() => []) : Promise.resolve([]),
            ]);
            if (serial !== requestSerial) return;
            worlds = next;
            activeSims = Array.isArray(sims) ? sims : [];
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
                const name = await openThemedTextPrompt({
                    title: 'Rename Saved World',
                    label: 'World name',
                    value: world.title,
                    okButton: 'Rename',
                    emptyError: 'Enter a world name.',
                });
                if (name === null) return;
                mutationKey = `rename:${JSON.stringify([world.id, name, world.revision])}`;
                const args = libraryMutations.get(mutationKey, () => ({ worldId: world.id, name, expectedRevision: world.revision }));
                await renameSavedWorld(args.worldId, args.name, args.expectedRevision, { mutationId: args.mutationId });
            } else if (action === 'duplicate') {
                mutationKey = `duplicate:${JSON.stringify([world.id, world.revision, `${world.title} copy`])}`;
                const args = libraryMutations.get(mutationKey, () => ({ worldId: world.id, expectedRevision: world.revision,
                    name: `${world.title} copy` }));
                await duplicateSavedWorld(args.worldId, args.expectedRevision, { name: args.name, mutationId: args.mutationId });
            } else if (action === 'delete') {
                const confirmed = await openThemedConfirm({
                    title: 'Delete Saved World',
                    body: `Delete “${world.title}” from the library? Existing adventures and simulations keep their own copies.`,
                    okButton: 'Delete',
                    destructive: true,
                });
                if (!confirmed) return;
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
        const actionBtn = event.target.closest('button[data-action]');
        const action = actionBtn?.dataset.action;
        if (!action || busy) return;
        if (['rename', 'duplicate', 'delete', 'download'].includes(action)) {
            const id = actionBtn.dataset.id;
            selected = findWorld(id) || selected;
            if (selected?.id === id) await mutate(action);
            return;
        }
        if (action === 'simulate') {
            const world = findWorld(actionBtn.dataset.id);
            if (!world) return;
            const { openIndependentWorldSimulation } = await import('./world-simulation-panel.js');
            await openIndependentWorldSimulation({ worldId: world.id, revision: world.revision, onChanged: refresh });
            await refresh();
            return;
        }
        if (action === 'delete-sim') {
            const sim = activeSims.find(item => item.worldId === actionBtn.dataset.id);
            if (!sim) { report('The selected simulation is no longer active. Refresh and try again.'); await refresh(); return; }
            busy = true;
            host.inert = true;
            let mutationKey = null;
            try {
                const confirmed = await openThemedConfirm({
                    title: 'Delete Active Simulation',
                    body: `Delete the active simulation “${sim.title || 'Active simulation'}”? Its progress and continuous schedule will be removed. The saved world in your library stays untouched.`,
                    okButton: 'Delete',
                    destructive: true,
                });
                if (!confirmed) return;
                mutationKey = `delete-sim:${JSON.stringify([sim.worldId, sim.revision])}`;
                const args = libraryMutations.get(mutationKey, () => ({ worldId: sim.worldId, expectedRevision: sim.revision }));
                await deleteWorldSimulation(args.worldId, args.expectedRevision, { mutationId: args.mutationId });
                libraryMutations.acknowledge(mutationKey);
                report('Simulation deleted.');
                await refresh();
            } catch (error) {
                if (mutationKey) libraryMutations.fail(mutationKey, error);
                report(error.message);
            } finally {
                busy = false;
                host.inert = false;
            }
            return;
        }
        if (action === 'close-preview') { closePreview(); return; }
        if (action === 'import') { file.click(); return; }
        if (action === 'quick-starter' || action === 'quick-diablo' || action === 'quick-starship') {
            const kind = action === 'quick-diablo' ? 'diablo' : action === 'quick-starship' ? 'starship' : 'salt';
            const title = kind === 'diablo' ? DIABLO_BOOTLEG_TITLE : kind === 'starship' ? STARSHIP_BOOTLEG_TITLE : SALT_BELOW.title;
            busy = true;
            host.inert = true;
            report(`Adding ${title}…`);
            try {
                const saved = await saveStarterWorld(title, kind, worlds);
                report(`Added ${saved.title} to your library.`);
                await refresh();
            } catch (error) {
                report(error.message);
            } finally {
                busy = false;
                host.inert = false;
            }
            return;
        }
        if (action === 'create') {
            const created = await openCreateWorldDialog({ existingWorlds: worlds });
            if (created) {
                report('World saved to library.');
                await refresh();
            }
        }
    });
    file.addEventListener('cancel', event => event.stopPropagation());
    file.addEventListener('change', async () => {
        if (!file.files?.length || busy) return;
        busy = true; host.inert = true;
        let mutationKey = null;
        try {
            const packageValue = await readSavedWorldFile(file.files[0]);
            mutationKey = `import:${JSON.stringify(packageValue)}`;
            const args = libraryMutations.get(mutationKey, () => ({ package: packageValue }));
            const { warnings = [] } = await importSavedWorld(args.package, { mutationId: args.mutationId });
            libraryMutations.acknowledge(mutationKey);
            await refresh();
            report(['World imported.', ...warnings].join(' '));
        } catch (error) {
            if (mutationKey) libraryMutations.fail(mutationKey, error);
            report(error.message);
        } finally { busy = false; host.inert = false; file.value = ''; }
    });
    renderList();
    await refresh();
    // Keep the bound controls and their draft intact across library visits.
    const originalParent = campaignSettings?.parentElement;
    try {
        if (originalParent) host.querySelector('.rt-world-library-starters').before(campaignSettings);
        await dialog.show();
    } finally {
        originalParent?.append(campaignSettings);
        requestSerial++;
        previewController?.abort();
    }
    return selected;
}
