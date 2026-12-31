import { refreshManagedMain } from '../../multihog/main-prompt-runtime.js';
import { readCreatorPreferences, readCharacterCreationConfiguration } from '../../multihog/character-creator-state.js';
import { saveCharacterCreatorValues } from '../../multihog/character-creator-editor.js';
import { CHARACTER_CREATION_GENRES, ensureCharacterSetupSession } from '../../multihog/character-setup-client.js';
import { getSelectedSavedWorld } from '../../multihog/selected-world-state.js';
import {
    getArchetypesForGenre,
    generateQuickStartCharacter,
    generatePersonaBio,
    addPlayerCardToLorebookAgent,
} from './character-creator.js';
import { flushStateSaves } from './src/state/sqlite-state-store.js';
import { pickGenreCharacterName } from './src/state/character-names.js';
import { submitUserMessage } from '../../chat-submission-service.js';
import { isServerGenerationFailureHandled } from '../../multihog/generation-failure.js';
import { refreshPromptConfigurationViews } from '../../multihog/prompt-configuration-views.js';
import { readOnboardingDraft, patchOnboardingDraft } from '../../multihog/onboarding-draft-state.js';
import { ensureCampaignEconomyAnchor } from '../../multihog/economy-anchor-service.js';
import {
    buildInstantActionOpeningMessage,
    buildInstantActionPromptSection,
    extractInstantActionLevel,
    normalizeInstantActionInstructions,
    resolveInstantActionPlayerCardWords,
    resolveInstantActionStartingLevel,
} from './src/state/instant-action-instructions.js';

/** @type {boolean} */
let _quickStartRunning = false;

/**
 * @param {Uint32Array} [buf]
 * @returns {number} 0..1
 */
function secureRandom() {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / (0xFFFFFFFF + 1);
}

/**
 * @param {string[]} list
 * @returns {string}
 */
function pickRandomArchetype(list) {
    if (!list.length) return 'Fighter';
    const idx = Math.floor(secureRandom() * list.length);
    return list[idx] || list[0];
}

const QUICKSTART_BEGIN_LABEL = '⚡ Begin Instant Action';

/**
 * @param {HTMLElement|null} rootEl
 * @param {string} text
 */
function setQuickStartStatus(rootEl, text) {
    const target = rootEl?.isConnected === false ? document.querySelector('.rt-empty') : rootEl;
    const status = target?.querySelector('#rt-quickstart-status');
    if (status) status.textContent = text;
}

/**
 * @param {HTMLElement|null} rootEl
 * @param {string} text
 */
function setQuickStartButtonLabel(rootEl, text) {
    const target = rootEl?.isConnected === false ? document.querySelector('.rt-empty') : rootEl;
    const beginBtn = /** @type {HTMLButtonElement|null} */ (target?.querySelector('#rt-quickstart-begin'));
    if (beginBtn) beginBtn.textContent = text;
}

/**
 * @param {HTMLElement|null} rootEl
 * @param {boolean} disabled
 */
function setQuickStartBusy(rootEl, disabled) {
    if (!rootEl) return;
    const hasSelectedGenre = Boolean(rootEl.querySelector('.rt-quickstart-genre-btn.is-selected')) || Boolean(getSelectedSavedWorld());
    const hasOnboardingName = Boolean(/** @type {HTMLInputElement|null} */ (rootEl.querySelector('#rt-quickstart-name'))?.value?.trim());
    rootEl.querySelectorAll('.rt-quickstart button, .rt-instant-mode button, .rt-random-char-btn').forEach((btn) => {
        const btnEl = /** @type {HTMLButtonElement} */ (btn);
        btnEl.classList.toggle('is-busy', disabled);
        if (disabled) {
            btnEl.disabled = true;
        } else if (btnEl.id === 'rt-quickstart-roll-name' || btnEl.id === 'rt-quickstart-begin') {
            btnEl.disabled = !hasSelectedGenre;
        } else if (btnEl.dataset.nameRequired === 'true') {
            btnEl.disabled = !hasOnboardingName;
        } else if (btnEl.classList.contains('rt-quickstart-genre-btn') && getSelectedSavedWorld()) {
            btnEl.disabled = true;
        } else {
            btnEl.disabled = false;
        }
    });
    rootEl.querySelectorAll('.rt-quickstart input, .rt-quickstart textarea, .rt-quickstart select').forEach((field) => {
        /** @type {HTMLInputElement|HTMLTextAreaElement} */ (field).disabled = disabled;
    });
    const genBtn = /** @type {HTMLButtonElement|null} */ (rootEl.querySelector('#rt-cr-generate-btn'));
    if (genBtn) genBtn.disabled = disabled;
}

/**
 * Apply the player's current Narrator Configuration before Instant Action begins.
 */
async function applyQuickStartConfiguration() {
    await refreshManagedMain();

    refreshPromptConfigurationViews(document);
}

/**
 * Send an outgoing user chat message the same way CYOA buttons do.
 * @param {string} text
 */
async function sendOutgoingChatMessage(text) {
    await submitUserMessage(text, { source: 'multihog:quick-start' });
}

/**
 * Full Instant Action pipeline for one genre. Steps are strictly sequential.
 * @param {string} genre
 * @param {HTMLElement|null} [rootEl]
 * @param {string} [selectedName]
 * @param {string} [instructionText]
 * @param {() => Promise<void>} [prepare]
 */
export async function runQuickStart(genre, rootEl = null, selectedName = '', instructionText = '', prepare) {
    if (_quickStartRunning) {
        toastr.info('Quick Start is already running. Please wait.', 'Quick Start');
        return;
    }

    const validGenre = ['fantasy', 'realistic', 'scifi', 'horror'].includes(genre) ? genre : 'fantasy';
    let root = rootEl || /** @type {HTMLElement|null} */ (document.querySelector('.rt-empty'));
    const nameVal = String(selectedName || '').trim();
    const instantActionInstructions = normalizeInstantActionInstructions(instructionText);

    _quickStartRunning = true;
    setQuickStartBusy(root, true);
    setQuickStartButtonLabel(root, '⚡ Opening campaign…');
    setQuickStartStatus(root, 'Opening campaign…');

    let portraits, view;
    try {
        const session = await ensureCharacterSetupSession({ genre: validGenre, prepare });
        if (root?.isConnected === false) root = document.querySelector('.rt-empty');
        setQuickStartBusy(root, true);
        setQuickStartButtonLabel(root, '⚡ Enabling systems…');
        [portraits, view] = await Promise.all([
            import('./portraits.js').catch(() => null),
            import('../../multihog/tracker-view.js').catch(() => null),
        ]);
        portraits?.beginAutoGenerationHold?.();
        session.assertCurrent();
        await flushStateSaves(); session.assertCurrent();
        setQuickStartStatus(root, 'Enabling systems…');
        await applyQuickStartConfiguration();
        session.assertCurrent();

        await saveCharacterCreatorValues(root || {}, { onboardingGenre: validGenre });
        session.assertCurrent();
        const s = readCreatorPreferences(['onboardingLevel', 'onboardingInstantActionRandomLevel', 'onboardingGearTier',
            'onboardingPersonaWords', 'onboardingPersonaWordsCustom', 'onboardingSendStarterMessage', 'onboardingEconomyAnchor']);

        const archetypes = getArchetypesForGenre(validGenre);
        const customCreation = readCharacterCreationConfiguration().customCreationEnabled;
        const className = (customCreation || instantActionInstructions) ? '__random__' : pickRandomArchetype(archetypes);
        const noLevel = s.onboardingLevel === 'none';
        const randomLevel = s.onboardingInstantActionRandomLevel === true;
        const level = resolveInstantActionStartingLevel({
            noLevel,
            level: s.onboardingLevel,
            randomLevel,
            random: secureRandom,
        });
        const gearTier = s.onboardingGearTier || 'auto';
        const wordCount = resolveInstantActionPlayerCardWords(
            s.onboardingPersonaWords || '150',
            s.onboardingPersonaWordsCustom,
        );
        const genreLabel = CHARACTER_CREATION_GENRES[validGenre];
        const setupLevel = extractInstantActionLevel(instantActionInstructions);
        const levelDetail = setupLevel != null
            ? `Lv ${setupLevel} (Initial Setup)`
            : (noLevel ? 'no levels' : `Lv ${level}`);
        const creationDetails = [
            genreLabel,
            instantActionInstructions || customCreation ? 'custom setup' : className,
            nameVal || 'AI-chosen name',
            customCreation ? '' : levelDetail,
        ].filter(Boolean).join(' · ');

        let economyAnchor = '';
        if (s.onboardingEconomyAnchor !== false) {
            setQuickStartButtonLabel(root, '💰 Calibrating economy…');
            setQuickStartStatus(root, 'Calibrating world economy…');
            economyAnchor = await ensureCampaignEconomyAnchor({
                chatId: session.chatId,
                genre: validGenre,
                premise: instantActionInstructions,
            });
            session.assertCurrent();
        }

        setQuickStartButtonLabel(root, '🎲 Rolling character…');
        setQuickStartStatus(root, `Rolling character (${creationDetails})…`);
        const { charName } = await generateQuickStartCharacter({
            genre: validGenre,
            className,
            level,
            gearTier,
            nameVal,
            instantActionInstructions,
            economyAnchor,
        });
        session.assertCurrent();

        setQuickStartButtonLabel(root, '📜 Creating Player Card…');
        setQuickStartStatus(root, 'Creating Lorebook Agent Player Card…');
        const bio = await generatePersonaBio(
            charName,
            wordCount,
            buildInstantActionPromptSection(instantActionInstructions),
        );
        session.assertCurrent();
        if (!bio) {
            throw new Error('Player Card generation returned empty.');
        }
        const ok = await addPlayerCardToLorebookAgent(charName, bio, wordCount);
        session.assertCurrent();
        if (!ok) {
            throw new Error('Could not add Player Card — no active chat.');
        }
        const readyDetail = instantActionInstructions || customCreation ? 'custom instructions' : className;
        if (s.onboardingSendStarterMessage !== false) {
            setQuickStartButtonLabel(root, '⚡ Starting adventure…');
            setQuickStartStatus(root, 'Starting adventure…');
            await sendOutgoingChatMessage(buildInstantActionOpeningMessage(instantActionInstructions));
            session.assertCurrent();
            setQuickStartStatus(root, `Ready — ${charName} (${readyDetail})`);
        } else {
            setQuickStartStatus(root, `Ready — ${charName} (${readyDetail}). Type your first action.`);
        }
        toastr.success(`Quick Start ready: ${charName} · ${readyDetail}`, 'Quick Start');
    } catch (err) {
        const msg = err?.message || String(err);
        console.error('[Quick Start]', err);
        setQuickStartStatus(root, 'Ready');
        if (!isServerGenerationFailureHandled(err)) {
            toastr.error(`Quick Start failed: ${msg}`, 'Quick Start', { timeOut: 8000 });
        }
    } finally {
        portraits?.endAutoGenerationHold?.(view?.refreshArtworkViews || null);
        _quickStartRunning = false;
        setQuickStartButtonLabel(root, QUICKSTART_BEGIN_LABEL);
        setQuickStartBusy(root, false);
    }
}

/**
 * Lazily bind the Advanced Instant Action when its container is rendered.
 * @param {HTMLElement} rootEl
 */
export async function bindAdventureWizard(rootEl) {
    if (!rootEl?.querySelector?.('#rt-adventure-wizard')) return;
    const mod = await import('./adventure-wizard.js');
    mod.bindAdventureWizardEvents(rootEl);
}

/**
 * Wire Quick Start genre buttons and Advanced Instant Action inside an onboarding root.
 * @param {HTMLElement} rootEl
 */
export function bindQuickStartEvents(rootEl) {
    if (!rootEl) return;
    if (rootEl.querySelector?.('#rt-adventure-wizard')) {
        void bindAdventureWizard(rootEl).catch(error => {
            console.error('[Instant Action] Failed to initialize advanced setup:', error);
        });
    }
    const section = rootEl.querySelector('#rt-quickstart');
    if (!section || /** @type {any} */ (section)._qsBound) return;
    /** @type {any} */ (section)._qsBound = true;

    const genreButtons = [...section.querySelectorAll('.rt-quickstart-genre-btn')];
    const rollButton = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-quickstart-roll-name'));
    const startButton = /** @type {HTMLButtonElement|null} */ (section.querySelector('#rt-quickstart-begin'));
    const nameInput = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-quickstart-name'));
    const instructionsInput = /** @type {HTMLTextAreaElement|null} */ (section.querySelector('#rt-quickstart-instructions'));
    const wordCountSelect = /** @type {HTMLSelectElement|null} */ (section.querySelector('#rt-quickstart-persona-words'));
    const wordCountCustom = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-quickstart-persona-words-custom'));
    const sendStarterCheckbox = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-quickstart-send-starter'));
    const economyAnchorCheckbox = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-quickstart-economy-anchor'));
    const randomLevelCheckbox = /** @type {HTMLInputElement|null} */ (section.querySelector('#rt-quickstart-random-level'));
    const levelSelect = section.querySelector('#rt-quickstart-level');
    const setup = section.querySelector('#rt-adventure-wizard');
    const goal = section.querySelector('#rt-instant-goal');
    const modeButtons = [...section.querySelectorAll('[data-instant-mode]')];
    let selectedGenre = '';
    let selectedName = '';

    const saveQuickStartDraft = () => {
        patchOnboardingDraft('quickStart', {
            genre: selectedGenre,
            name: nameInput?.value || '',
            instructions: instructionsInput?.value || '',
        });
    };

    const savedQuickStart = readOnboardingDraft('quickStart');
    if (randomLevelCheckbox && levelSelect?.value === 'none') randomLevelCheckbox.checked = false;
    const setMode = mode => {
        if (!setup) return;
        setup.dataset.mode = mode === 'advanced' ? 'advanced' : 'simple';
        setup.dataset.goal = goal?.value || 'opening';
        setup.classList.toggle('is-open', setup.dataset.mode === 'advanced' && section.classList.contains('is-open'));
        for (const button of modeButtons) {
            button.setAttribute('aria-pressed', String(button.dataset.instantMode === setup.dataset.mode));
        }
    };
    if (goal && savedQuickStart?.goal === 'character') goal.value = 'character';
    setMode(savedQuickStart?.mode);
    for (const button of modeButtons) {
        button.addEventListener('click', () => {
            setMode(button.dataset.instantMode);
            patchOnboardingDraft('quickStart', { mode: setup.dataset.mode });
        });
    }
    goal?.addEventListener('change', () => {
        setMode(setup.dataset.mode);
        patchOnboardingDraft('quickStart', { goal: goal.value });
    });
    setup?.addEventListener('instant-setup', () => {
        selectedGenre = section.querySelector('.rt-quickstart-genre-btn.is-selected')?.dataset.genre || '';
        selectedName = nameInput?.value.trim() || '';
        setQuickStartStatus(rootEl, selectedGenre ? 'Ready to begin' : 'Select a genre to begin');
        if (startButton) startButton.disabled = !selectedGenre && !getSelectedSavedWorld();
        if (rollButton) rollButton.disabled = !selectedGenre && !getSelectedSavedWorld();
        saveQuickStartDraft();
    });
    if (savedQuickStart) {
        if (typeof savedQuickStart.genre === 'string' && Object.hasOwn(CHARACTER_CREATION_GENRES, savedQuickStart.genre)) {
            selectedGenre = savedQuickStart.genre;
            genreButtons.forEach((genreButton) => {
                const isSelected = /** @type {HTMLButtonElement} */ (genreButton).dataset.genre === selectedGenre;
                genreButton.classList.toggle('is-selected', isSelected);
                genreButton.setAttribute('aria-pressed', String(isSelected));
            });
            if (rollButton) rollButton.disabled = false;
            if (startButton) startButton.disabled = false;
        }
        if (typeof savedQuickStart.name === 'string' && nameInput) {
            nameInput.value = savedQuickStart.name;
            selectedName = savedQuickStart.name.trim();
        }
        if (typeof savedQuickStart.instructions === 'string' && instructionsInput) {
            instructionsInput.value = savedQuickStart.instructions;
        }
        if (selectedName && selectedGenre) {
            setQuickStartStatus(rootEl, 'Name ready — edit, reroll, or begin');
        } else if (selectedGenre) {
            setQuickStartStatus(rootEl, `${CHARACTER_CREATION_GENRES[selectedGenre] || selectedGenre} selected — name optional`);
        }
    }

    const persistQuickStartOptions = async () => {
        const values = {};
        if (levelSelect) values.onboardingLevel = levelSelect.value === 'none' ? 'none' : Number(levelSelect.value);
        if (wordCountSelect) values.onboardingPersonaWords = wordCountSelect.value || '150';
        if (wordCountCustom) values.onboardingPersonaWordsCustom = wordCountCustom.value;
        if (wordCountCustom) wordCountCustom.style.display = wordCountSelect?.value === 'other' ? 'block' : 'none';
        if (sendStarterCheckbox) values.onboardingSendStarterMessage = !!sendStarterCheckbox.checked;
        if (economyAnchorCheckbox) values.onboardingEconomyAnchor = !!economyAnchorCheckbox.checked;
        if (randomLevelCheckbox) values.onboardingInstantActionRandomLevel = !!randomLevelCheckbox.checked;
        if (Object.keys(values).length) await saveCharacterCreatorValues(rootEl, values);
    };
    const reportSaveFailure = error => { if (rootEl.isConnected) toastr.error(error.message, 'Quick Start settings were not saved'); };

    genreButtons.forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            selectedGenre = /** @type {HTMLButtonElement} */ (btn).dataset.genre || 'fantasy';
            genreButtons.forEach((genreButton) => {
                const isSelected = genreButton === btn;
                genreButton.classList.toggle('is-selected', isSelected);
                genreButton.setAttribute('aria-pressed', String(isSelected));
            });
            if (rollButton) rollButton.disabled = false;
            if (startButton) startButton.disabled = false;
            setQuickStartStatus(rootEl, `${CHARACTER_CREATION_GENRES[selectedGenre] || selectedGenre} selected — name optional`);
            saveQuickStartDraft();
        });
    });

    rollButton?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const effectiveGenre = selectedGenre || (getSelectedSavedWorld() ? 'fantasy' : '');
        if (!effectiveGenre) return;
        selectedName = pickGenreCharacterName(effectiveGenre);
        if (nameInput) {
            nameInput.value = selectedName;
            nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (startButton) startButton.disabled = false;
        setQuickStartStatus(rootEl, 'Name ready — reroll or begin');
        saveQuickStartDraft();
    });

    nameInput?.addEventListener('input', () => {
        selectedName = nameInput.value.trim();
        if (selectedName) {
            setQuickStartStatus(rootEl, 'Name ready — edit, reroll, or begin');
        } else if (selectedGenre) {
            setQuickStartStatus(rootEl, 'Name blank — the AI will choose');
        }
        saveQuickStartDraft();
    });

    instructionsInput?.addEventListener('input', saveQuickStartDraft);
    instructionsInput?.addEventListener('change', saveQuickStartDraft);

    wordCountSelect?.addEventListener('change', () => void persistQuickStartOptions().catch(reportSaveFailure));
    wordCountCustom?.addEventListener('change', () => void persistQuickStartOptions().catch(reportSaveFailure));
    sendStarterCheckbox?.addEventListener('change', () => void persistQuickStartOptions().catch(reportSaveFailure));
    economyAnchorCheckbox?.addEventListener('change', () => void persistQuickStartOptions().catch(reportSaveFailure));
    levelSelect?.addEventListener('change', () => {
        if (randomLevelCheckbox) randomLevelCheckbox.checked = false;
        void persistQuickStartOptions().catch(reportSaveFailure);
    });
    randomLevelCheckbox?.addEventListener('change', () => {
        if (randomLevelCheckbox.checked && levelSelect?.value === 'none') levelSelect.value = '1';
        void persistQuickStartOptions().catch(reportSaveFailure);
    });

    startButton?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const effectiveGenre = selectedGenre || (getSelectedSavedWorld() ? 'fantasy' : '');
        if (!effectiveGenre) return;
        void runQuickStart(effectiveGenre, rootEl, selectedName, instructionsInput?.value || '', persistQuickStartOptions);
    });
}
