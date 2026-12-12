import { getRequestHeaders } from '../../script.js';
import { getCharacterCreationConnectionSettings } from '../extensions/multihog/character-creation-connection.js';
import { commitNpcLibraryOperations, readStateComponent } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { resolveNativeUtilityProfile } from '../native-generation-profile.js';
import { buildSillyTavernLoreBlock, readSillyTavernCards, readSillyTavernPng } from './sillytavern-card-data.js';
import { runUtilityGeneration } from './utility-generation-client.js';
import { generateUuid } from './uuid.js';

const generationFields = ['characterCreationConnectionSource', 'characterCreationConnectionProfileId',
    'characterCreationCompletionPresetId', 'maxTokens', 'routerConnectionSource', 'routerConnectionProfileId',
    'routerCompletionPresetId', 'routerMaxTokens', 'debugMode'];

async function adaptCard(card, role, view, instructions) {
    const callerId = 'sillytavern-card-import';
    const headers = getRequestHeaders();
    const settings = view.value;
    const connection = role === 'pc' ? getCharacterCreationConnectionSettings(settings) : {
        connectionSource: settings.routerConnectionSource ?? 'default',
        connectionProfileId: settings.routerConnectionProfileId || '',
        completionPresetId: settings.routerCompletionPresetId || '',
        maxTokens: settings.routerMaxTokens || 0,
        debugMode: settings.debugMode,
    };
    const profile = await resolveNativeUtilityProfile({ settings: connection, headers, profileKey: `${callerId}-${role}` });
    const run = await runUtilityGeneration({
        callerId, purpose: 'SillyTavern Import', scope: 'global', headers,
        expectedGlobalRevision: view.revision, profileId: profile.id, expectedProfileRevision: profile.revision,
        intent: { kind: callerId, role, name: card.name, card: card.payload, ...(instructions ? { instructions } : {}) },
    }).catch(error => {
        if (error.code === 'INVALID_UTILITY_INTENT') {
            throw new Error('This server does not recognize SillyTavern Import. Restart the server from the Multihog fork and open its URL.', { cause: error });
        }
        throw error;
    });
    const bio = run.output?.bio;
    if (typeof bio !== 'string' || !bio.trim() || /\[\/?CORE\]/i.test(bio)) throw new Error('The model did not return valid card sections.');
    return `[CORE]\n${bio}\n[/CORE]`;
}

function readPortrait(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read the portrait.'));
        reader.readAsDataURL(blob);
    });
}

export function mountSillyTavernImport(panel, { onImported }) {
    panel.innerHTML = `
        <label class="rt-npc-form-label">Source
            <select class="rt-npc-form-input" data-source>
                <option value="character">SillyTavern character card</option>
                <option value="persona">SillyTavern persona</option>
            </select>
        </label>
        <div>
            <button type="button" class="rt-npc-generate-btn" data-choose-file>Choose card file</button>
            <span class="rt-npc-library-hint" data-file-name aria-live="polite"></span>
            <input type="file" accept=".png,.json" data-file hidden>
        </div>
        <div class="rt-npc-library-hint" data-file-hint></div>
        <label class="rt-npc-form-label" data-card-label>Card
            <select class="rt-npc-form-input" data-card></select>
        </label>
        <div data-portrait-row>
            <button type="button" class="rt-npc-generate-btn" data-choose-portrait>Choose portrait image (optional)</button>
            <span class="rt-npc-library-hint" data-portrait-name aria-live="polite"></span>
            <input type="file" accept="image/png,image/jpeg,image/webp" data-portrait hidden>
        </div>
        <label class="rt-npc-form-label">Import mode
            <select class="rt-npc-form-input" data-mode>
                <option value="adapt">Adapt to Multihog card sections</option>
                <option value="verbatim">Import verbatim as one lore block</option>
            </select>
        </label>
        <div data-role-label>
            <label class="rt-npc-form-label">Sections to use
                <select class="rt-npc-form-input" data-role>
                    <option value="npc">Multihog NPC Sections</option>
                    <option value="pc">Multihog PC Sections</option>
                </select>
            </label>
            <a class="rt-npc-import-settings-link" data-section-settings href="#rpg_tracker_btn_edit_npc_sections">Open Lorebook Agent section settings</a>
            <div class="rt-npc-library-hint">Adaptation sends the selected card to your configured AI connection.</div>
        </div>
        <button type="button" class="rt-npc-generate-btn" data-preview>Preview import</button>
        <div data-extra-preview>
            <label class="rt-npc-form-label" data-instructions-label>Extra instructions
                <textarea class="rt-npc-form-input" rows="4" maxlength="8000" data-instructions></textarea>
            </label>
            <button type="button" class="rt-npc-generate-btn" data-preview-with-instructions>Preview import with extra instructions</button>
        </div>
        <label class="rt-npc-form-label" data-review-label>Import preview
            <textarea class="rt-npc-form-input" rows="9" readonly data-review></textarea>
        </label>
        <button type="button" class="rt-npc-generate-btn" data-save disabled>Save to Library</button>
        <div class="rt-npc-library-hint" role="status" data-status></div>`;

    const source = panel.querySelector('[data-source]');
    const file = panel.querySelector('[data-file]');
    const chooseFile = panel.querySelector('[data-choose-file]');
    const fileName = panel.querySelector('[data-file-name]');
    const portraitRow = panel.querySelector('[data-portrait-row]');
    const choosePortrait = panel.querySelector('[data-choose-portrait]');
    const portrait = panel.querySelector('[data-portrait]');
    const portraitName = panel.querySelector('[data-portrait-name]');
    const selected = panel.querySelector('[data-card]');
    const mode = panel.querySelector('[data-mode]');
    const role = panel.querySelector('[data-role]');
    const sectionSettings = panel.querySelector('[data-section-settings]');
    const preview = panel.querySelector('[data-preview]');
    const extraPreview = panel.querySelector('[data-extra-preview]');
    const previewWithInstructions = panel.querySelector('[data-preview-with-instructions]');
    const instructionsLabel = panel.querySelector('[data-instructions-label]');
    const instructionsInput = panel.querySelector('[data-instructions]');
    const review = panel.querySelector('[data-review]');
    const save = panel.querySelector('[data-save]');
    const status = panel.querySelector('[data-status]');
    const cardLabel = panel.querySelector('[data-card-label]');
    const roleLabel = panel.querySelector('[data-role-label]');
    const reviewLabel = panel.querySelector('[data-review-label]');
    const fileHint = panel.querySelector('[data-file-hint]');
    let cards = [];
    let portraitSrc = '';
    let embeddedPortrait = '';
    let draft;
    let busy = false;
    let showInstructions = false;

    const updateControls = () => {
        cardLabel.style.display = cards.length ? '' : 'none';
        portraitRow.style.display = cards.length ? '' : 'none';
        roleLabel.style.display = mode.value === 'adapt' ? '' : 'none';
        reviewLabel.style.display = draft ? '' : 'none';
        const locked = busy || Boolean(draft?.retry);
        sectionSettings.hash = role.value === 'pc' ? 'rpg_tracker_btn_edit_pc_sections_agent' : 'rpg_tracker_btn_edit_npc_sections';
        sectionSettings.setAttribute('aria-disabled', String(locked));
        for (const control of [source, file, chooseFile, selected, mode, role, choosePortrait, portrait]) control.disabled = locked;
        preview.disabled = locked || !cards.length;
        extraPreview.style.display = mode.value === 'adapt' ? '' : 'none';
        instructionsLabel.style.display = showInstructions ? '' : 'none';
        instructionsInput.disabled = locked;
        previewWithInstructions.disabled = preview.disabled;
        save.disabled = busy || !draft;
    };

    const clearDraft = () => {
        draft = undefined;
        review.value = '';
        status.textContent = '';
        updateControls();
    };

    const resetPortrait = () => {
        portraitSrc = embeddedPortrait;
        portrait.value = '';
        portraitName.textContent = embeddedPortrait ? 'Using the card’s PNG portrait.' : '';
    };

    const clearFile = () => {
        cards = [];
        instructionsInput.value = '';
        showInstructions = false;
        embeddedPortrait = '';
        resetPortrait();
        selected.replaceChildren();
        clearDraft();
    };

    const setSource = () => {
        file.value = '';
        fileName.textContent = '';
        role.value = source.value === 'persona' ? 'pc' : 'npc';
        fileHint.textContent = source.value === 'persona'
            ? 'Choose a Persona Management backup JSON, a SillyTavern settings.json, or a persona card. A card PNG contains the card data and the portrait.'
            : 'Choose a SillyTavern character card PNG or JSON. The PNG image contains both the card data and the portrait.';
        clearFile();
    };

    source.addEventListener('change', setSource);
    sectionSettings.addEventListener('click', event => {
        event.preventDefault();
        if (busy || draft?.retry) return;
        const editor = document.getElementById(sectionSettings.hash.slice(1));
        if (!editor) return;
        clearDraft();
        editor.click();
    });
    chooseFile.addEventListener('click', () => {
        file.value = '';
        file.click();
    });
    for (const control of [selected, mode, role]) control.addEventListener('change', clearDraft);
    selected.addEventListener('change', resetPortrait);
    selected.addEventListener('change', () => {
        instructionsInput.value = '';
        showInstructions = false;
        updateControls();
    });
    instructionsInput.addEventListener('input', clearDraft);
    choosePortrait.addEventListener('click', () => portrait.click());
    portrait.addEventListener('change', async () => {
        const image = portrait.files[0];
        if (!image) return;
        clearDraft();
        busy = true;
        updateControls();
        try {
            if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type) || image.size > 8 * 1024 * 1024) {
                throw new Error('Choose a PNG, JPEG, or WebP portrait up to 8 MB.');
            }
            portraitSrc = await readPortrait(image);
            portraitName.textContent = image.name;
        } catch (error) {
            resetPortrait();
            status.textContent = error.message;
        } finally {
            busy = false;
            updateControls();
        }
    });
    file.addEventListener('change', async () => {
        clearFile();
        const upload = file.files[0];
        if (!upload) return;
        fileName.textContent = upload.name;
        busy = true;
        status.textContent = 'Reading card file…';
        updateControls();
        try {
            if (upload.size > 8 * 1024 * 1024) throw new Error('Choose a file up to 8 MB.');
            const png = /\.png$/i.test(upload.name);
            const bytes = png ? new Uint8Array(await upload.arrayBuffer()) : null;
            const payload = png ? readSillyTavernPng(bytes) : JSON.parse(await upload.text());
            const imported = readSillyTavernCards(payload, source.value);
            embeddedPortrait = png ? await readPortrait(new Blob([bytes], { type: 'image/png' })) : '';
            resetPortrait();
            cards = imported;
            const options = document.createDocumentFragment();
            for (const [index, card] of cards.entries()) {
                options.append(new Option(card.avatar ? `${card.name} (${card.avatar})` : card.name, String(index)));
            }
            selected.replaceChildren(options);
            status.textContent = '';
        } catch (error) {
            status.textContent = error instanceof SyntaxError ? 'The file is not valid JSON.' : error.message;
        } finally {
            busy = false;
            updateControls();
        }
    });

    const previewImport = async (instructions = '') => {
        clearDraft();
        const card = cards[Number(selected.value)];
        if (!card) return;
        busy = true;
        status.textContent = mode.value === 'adapt' ? 'Adapting card to the configured sections…' : 'Preparing lore block…';
        updateControls();
        try {
            if (card.name.length > 200 || /[\x00-\x1f]/.test(card.name)) throw new Error('The card name is too long or contains control characters.');
            const view = readStateComponent('global-config', { fields: generationFields });
            const content = mode.value === 'adapt' ? await adaptCard(card, role.value, view, instructions)
                : buildSillyTavernLoreBlock(card.verbatimPayload ?? card.payload);
            if (content.length > 64_000) throw new Error('The lore block exceeds the 64,000-character card limit.');
            draft = { expectedRevision: view.revision, mutationId: generateUuid(),
                operation: { op: 'create', uniqueName: true, name: card.name, content, keys: [card.name], portraitSrc } };
            review.value = content;
            status.textContent = '';
        } catch (error) {
            status.textContent = error.message;
        } finally {
            busy = false;
            updateControls();
        }
    };
    preview.addEventListener('click', () => previewImport());
    previewWithInstructions.addEventListener('click', () => {
        if (!showInstructions) {
            showInstructions = true;
            updateControls();
            instructionsInput.focus();
            return;
        }
        const instructions = instructionsInput.value.trim();
        if (!instructions) {
            instructionsInput.focus();
            status.textContent = 'Enter extra instructions for this preview.';
            return;
        }
        return previewImport(instructions);
    });

    save.addEventListener('click', async () => {
        if (!draft || busy) return;
        busy = true;
        status.textContent = 'Saving to the NPC/PC Library…';
        updateControls();
        try {
            const result = await commitNpcLibraryOperations([draft.operation], draft);
            const [record] = result.records;
            clearDraft();
            status.textContent = `Saved "${record.name}" to the Library.`;
            if (panel.isConnected) await onImported();
        } catch (error) {
            const conflict = error.code === 'REVISION_CONFLICT';
            if (conflict) clearDraft();
            else if (draft) draft.retry = !error.status || error.status >= 500;
            status.textContent = error.message;
        } finally {
            busy = false;
            updateControls();
        }
    });
    setSource();
}
