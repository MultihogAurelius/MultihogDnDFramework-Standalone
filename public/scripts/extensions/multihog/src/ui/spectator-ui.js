import { registerAdventureBriefing } from '../../../../multihog/adventure-world-launch.js';
import { openConnectionsModelsSettings } from './settings-overlay.js';
import { createSpectatorController } from '../../../../multihog/spectator-controller.js';
import { getChatIdentity, getChatViewSignal, waitForLoadedChat } from '../../../../chat-state-client.js';
import {
    isSpectatorScrollPaused,
    observeQueuedGeneration,
    registerSpectatorScrollGuard,
    resolveTurnProfiles,
} from '../../../../chat-submission-service.js';
import { resolveNativeUtilityProfile } from '../../../../native-generation-profile.js';
import { createNarratorOptionControl, readNarratorOptions } from '../../../../multihog/narrator-options.js';
import { flushStateSaves, readStateComponent, refreshDatabaseCampaign } from '../state/sqlite-state-store.js';

const STOP_LABELS = Object.freeze({
    'earned-defeat': 'Defeat',
    'voluntary-retreat': 'Retreat',
    'stuck-pilot': 'Pilot stuck',
    'broken-turn': 'Turn failed',
    'turn-limit': 'Turn limit',
});

const PHASE_LABELS = Object.freeze({
    manual: 'Manual',
    paused: 'Paused',
    'pilot-deciding': 'Pilot deciding…',
    'narrator-responding': 'Narrator responding…',
    'world-updating': 'World updating…',
    'waiting-smooth-stream': 'Finishing reveal…',
    'finishing-turn': 'Finishing current turn…',
    'waiting-next-turn': 'Preparing next turn…',
    stopped: 'Stopped',
});

function describePilotConnection() {
    try {
        const global = readStateComponent('global-config', {
            fields: ['spectatorPilotConnectionSource', 'spectatorPilotConnectionProfileId'],
        }).value || {};
        if (global.spectatorPilotConnectionSource === 'profile' && global.spectatorPilotConnectionProfileId) {
            return document.getElementById('rpg_spectator_pilot_connection_profile')?.selectedOptions?.[0]?.textContent || 'Saved profile';
        }
    } catch {
        // Fallback when settings are still initializing.
    }
    return 'Main API';
}

function el(doc, tag, className = '', text = '') {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function makeButton(doc, label, { className = '', icon = '', title = '', onClick } = {}) {
    const button = el(doc, 'button', `rt-spectator-btn ${className}`.trim());
    button.type = 'button';
    if (title) button.title = title;
    if (icon) {
        const i = el(doc, 'i', `fa-solid ${icon} fa-fw`);
        i.setAttribute('aria-hidden', 'true');
        button.append(i);
    }
    if (label) button.append(el(doc, 'span', '', label));
    if (onClick) button.addEventListener('click', onClick);
    return button;
}

function findMessageElement(doc, chatMessages, messageId) {
    if (!messageId) return null;
    const index = (chatMessages || []).findIndex(msg => msg?.message_id === messageId);
    if (index >= 0) {
        const byIndex = doc.querySelector(`#chat > .mes[mesid="${index}"]`);
        if (byIndex) return byIndex;
    }
    return doc.querySelector(`#chat > .mes[data-message-id="${messageId}"]`);
}

function isScrolledNearBottom(chatEl) {
    if (!chatEl) return true;
    return chatEl.scrollHeight - chatEl.clientHeight - chatEl.scrollTop <= 48;
}

/**
 * Mount the Direct button beside the composer controls and the compact
 * Direct control strip + briefing drawer above the generation banner.
 */
export function installSpectatorUi({
    storyMode,
    doc = globalThis.document,
    getChat = () => [],
    getPortrait = () => '',
    getHeaders = () => ({}),
    flush = flushStateSaves,
    resolvePilotProfile = async () => {
        const settings = readStateComponent('global-config', {
            fields: [
                'spectatorPilotConnectionSource',
                'spectatorPilotConnectionProfileId',
                'spectatorPilotCompletionPresetId',
            ],
        }).value || {};
        return resolveNativeUtilityProfile({
            headers: getHeaders(),
            profileKey: 'spectator-pilot',
            settings: {
                connectionSource: settings.spectatorPilotConnectionSource || 'default',
                connectionProfileId: settings.spectatorPilotConnectionProfileId || '',
                completionPresetId: settings.spectatorPilotCompletionPresetId || '',
            },
        });
    },
    readRevisions = () => ({
        globalRevision: readStateComponent('global-config', { fields: [] }).revision,
        campaignRevision: readStateComponent('campaign-config', { fields: [] }).revision,
        trackerRevision: readStateComponent('tracker', { fields: [] }).revision,
    }),
    controllerOptions = {},
} = {}) {
    if (!doc) return null;
    const rightSendForm = doc.getElementById('rightSendForm');
    const formSheld = doc.getElementById('form_sheld');
    const statusAnchor = doc.getElementById('generation-session-status-anchor');
    const statusStack = doc.getElementById('generation-session-status-stack');
    const statusBanner = doc.getElementById('generation-session-status');
    const sendForm = doc.getElementById('send_form');
    const sendTextarea = doc.getElementById('send_textarea');
    const sendButton = doc.getElementById('send_but');
    const chatEl = doc.getElementById('chat');
    if (!rightSendForm || !formSheld) return null;

    // Avoid duplicate mounting if re-initialized.
    doc.getElementById('spectator-mode-toggle')?.remove();
    doc.getElementById('spectator-control-strip')?.remove();
    doc.getElementById('spectator-pilot-stream')?.remove();

    const toggleButton = el(doc, 'button', 'fa-solid fa-eye');
    toggleButton.id = 'spectator-mode-toggle';
    toggleButton.type = 'button';
    toggleButton.title = 'Direct · Give orders to the AI Pilot';
    toggleButton.setAttribute('aria-label', 'Direct · Give orders to the AI Pilot');
    toggleButton.setAttribute('aria-pressed', 'false');
    const deleteBtn = doc.getElementById('delete_last_message_btn');
    if (deleteBtn) rightSendForm.insertBefore(toggleButton, deleteBtn);
    else rightSendForm.prepend(toggleButton);

    const strip = el(doc, 'section', 'rt-spectator-strip');
    strip.id = 'spectator-control-strip';
    strip.setAttribute('aria-label', 'Direct controls');
    strip.hidden = true;

    const bar = el(doc, 'div', 'rt-spectator-bar');
    const identityGroup = el(doc, 'div', 'rt-spectator-identity');
    const optionsMenuBtn = makeButton(doc, '', { className: 'rt-spectator-icon-btn', icon: 'fa-bars', title: 'Options menu (Close chat, New chat, etc.)' });
    optionsMenuBtn.id = 'spectator-options-menu-btn';
    optionsMenuBtn.setAttribute('aria-label', 'Options menu');
    const wandMenuBtn = makeButton(doc, '', { className: 'rt-spectator-icon-btn', icon: 'fa-wand-magic-sparkles', title: 'Extensions menu' });
    wandMenuBtn.setAttribute('aria-label', 'Extensions menu');
    const titleEl = el(doc, 'span', 'rt-spectator-title', 'Direct');
    const presetPill = el(doc, 'span', 'rt-spectator-pill rt-spectator-pill-preset', 'Roleplay');
    const phaseEl = el(doc, 'span', 'rt-spectator-phase', 'Paused');
    const turnEl = el(doc, 'span', 'rt-spectator-turns');
    const spec = el(doc, 'span', 'rt-spectator-pill rt-spec-label', 'DIRECT');
    const portrait = el(doc, 'img', 'rt-spectator-portrait');
    portrait.alt = '';
    portrait.hidden = true;
    portrait.onerror = () => { portrait.hidden = true; };
    let portraitKey = '';
    identityGroup.append(optionsMenuBtn, wandMenuBtn, portrait, spec, titleEl, presetPill, phaseEl, turnEl);

    const mission = el(doc, 'div', 'rt-spectator-mission');
    const missionText = el(doc, 'span', 'rt-spectator-mission-text');
    const smoothHint = el(doc, 'button', 'rt-spectator-smooth-hint');
    smoothHint.type = 'button';
    const smoothKey = el(doc, 'kbd', null, 'R');
    smoothHint.append(smoothKey, doc.createTextNode('Skip / replay smooth streaming'));
    smoothHint.title = 'Tap or press R to skip active Smooth Streaming or replay the last streamed turn';
    smoothHint.addEventListener('click', () => {
        if (typeof KeyboardEvent === 'function') {
            doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, cancelable: true }));
        }
    });
    mission.append(missionText, smoothHint);
    const isSmoothStreamingEnabled = () => Boolean(doc.querySelector('#smooth_streaming')?.checked);
    const actionsGroup = el(doc, 'div', 'rt-spectator-actions');
    const advanceToggle = el(doc, 'div', 'rt-spectator-advance-toggle');
    advanceToggle.setAttribute('role', 'radiogroup');
    advanceToggle.setAttribute('aria-label', 'Turn pacing');
    const manualModeBtn = makeButton(doc, 'Manual', { className: 'rt-spectator-mode-btn', title: 'Ask for each next action manually' });
    const autoModeBtn = makeButton(doc, 'Auto', { className: 'rt-spectator-mode-btn', title: 'Automatically request the next action after the turn pipeline and Smooth Streaming finish' });
    manualModeBtn.setAttribute('role', 'radio');
    autoModeBtn.setAttribute('role', 'radio');
    advanceToggle.append(manualModeBtn, autoModeBtn);

    const nextActionBtn = makeButton(doc, 'Step', { className: 'rt-spectator-btn-primary', icon: 'fa-forward-step', title: 'Ask the pilot for the next action and run one turn' });
    const playPauseBtn = makeButton(doc, 'Start Pilot', { className: 'rt-spectator-btn-primary', icon: 'fa-play' });
    const ordersBtn = makeButton(doc, 'Orders & controls', { icon: 'fa-sliders', title: 'Open Direct settings and orders' });
    const takeControlBtn = makeButton(doc, 'Use this tab', { className: 'rt-spectator-btn-accent', icon: 'fa-right-to-bracket', title: 'Take control from the other tab' });
    takeControlBtn.hidden = true;
    const takeOverBtn = makeButton(doc, 'Take control', { className: 'rt-spectator-btn-danger', icon: 'fa-hand', title: 'Switch to Play and choose your own actions' });
    const followLiveBtn = makeButton(doc, 'Follow live', { className: 'rt-spectator-btn-accent', icon: 'fa-angles-down', title: 'Catch up to the latest message without advancing time' });
    followLiveBtn.hidden = true;
    const firstUnseenBtn = makeButton(doc, 'First unseen', { className: 'rt-spectator-btn-accent', icon: 'fa-eye', title: 'Jump to the first unseen action' });
    firstUnseenBtn.hidden = true;
    const rewindBtn = makeButton(doc, '', { className: 'rt-spectator-icon-btn', icon: 'fa-rotate-left', title: 'Rewind last turn' });
    rewindBtn.setAttribute('aria-label', 'Rewind last turn');
    const redoBtn = makeButton(doc, '', { className: 'rt-spectator-icon-btn', icon: 'fa-rotate-right', title: 'Restore last deleted message' });
    redoBtn.setAttribute('aria-label', 'Restore last deleted message');
    const advanceSlot = el(doc, 'div', 'rt-spectator-advance-slot');
    advanceSlot.append(nextActionBtn, playPauseBtn);
    actionsGroup.append(firstUnseenBtn, followLiveBtn, rewindBtn, redoBtn, advanceToggle, advanceSlot, ordersBtn, takeControlBtn);
    bar.append(identityGroup, actionsGroup);

    const pilotStreamRow = el(doc, 'div', 'rt-spectator-pilot-stream');
    pilotStreamRow.id = 'spectator-pilot-stream';
    pilotStreamRow.setAttribute('aria-live', 'polite');
    pilotStreamRow.hidden = true;

    const errorRow = el(doc, 'div', 'rt-spectator-error');
    errorRow.setAttribute('role', 'alert');
    errorRow.hidden = true;

    const stopRow = el(doc, 'div', 'rt-spectator-stop-summary');
    stopRow.hidden = true;
    const stopBadge = el(doc, 'span', 'rt-spectator-pill rt-spectator-stop-badge');
    const stopMessage = el(doc, 'span', 'rt-spectator-stop-message');
    const stopLastAction = el(doc, 'span', 'rt-spectator-stop-action');
    const jumpToExchangeBtn = makeButton(doc, 'Jump to exchange', { icon: 'fa-arrow-up-right-from-square' });
    stopRow.append(stopBadge, stopMessage, stopLastAction, jumpToExchangeBtn);

    const drawer = el(doc, 'div', 'rt-spectator-drawer');
    drawer.hidden = true;

    const metaRow = el(doc, 'div', 'rt-spectator-drawer-meta');
    const agentMeta = el(doc, 'span', 'rt-spectator-meta-item');
    const charMeta = el(doc, 'span', 'rt-spectator-meta-item');
    const modelBtn = makeButton(doc, 'Pilot model', { icon: 'fa-plug', title: 'Configure the AI Pilot connection for all campaigns',
        onClick: () => openConnectionsModelsSettings('spectator_pilot') });
    metaRow.append(charMeta, agentMeta, modelBtn);

    const modeGroup = el(doc, 'div', 'rt-spectator-mode-toggle');
    modeGroup.setAttribute('role', 'radiogroup');
    modeGroup.setAttribute('aria-label', 'Pilot preset');
    const roleplayBtn = makeButton(doc, 'Roleplay Mode', { className: 'rt-spectator-mode-btn' });
    const competitiveBtn = makeButton(doc, 'Competitive Mode', { className: 'rt-spectator-mode-btn' });
    roleplayBtn.setAttribute('role', 'radio');
    competitiveBtn.setAttribute('role', 'radio');
    modeGroup.append(roleplayBtn, competitiveBtn);

    const objectiveField = el(doc, 'label', 'rt-spectator-field');
    objectiveField.append(el(doc, 'span', 'rt-spectator-field-label', 'Campaign Objective'));
    const objectiveInput = el(doc, 'input', 'rt-spectator-input');
    objectiveInput.type = 'text';
    objectiveInput.placeholder = 'State the victory condition (e.g., Recover the burial sword and escape).';
    objectiveField.append(objectiveInput);

    const ordersField = el(doc, 'label', 'rt-spectator-field');
    const ordersLabel = el(doc, 'span', 'rt-spectator-field-label', 'Orders / Instructions (private direction, optional in Roleplay Mode)');
    const ordersInput = el(doc, 'textarea', 'rt-spectator-textarea');
    ordersInput.rows = 3;
    ordersInput.placeholder = 'Recover the burial sword. Bring everyone home. Avoid a fight if you can.';
    ordersField.append(ordersLabel, ordersInput);

    const optionsRow = el(doc, 'div', 'rt-spectator-options-row');
    const turnLimitField = el(doc, 'label', 'rt-spectator-field rt-spectator-field-compact');
    turnLimitField.append(el(doc, 'span', 'rt-spectator-field-label', 'Turn limit (optional)'));
    const turnLimitInput = el(doc, 'input', 'rt-spectator-input');
    turnLimitInput.type = 'number';
    turnLimitInput.min = '1';
    turnLimitInput.max = '500';
    turnLimitInput.step = '1';
    turnLimitInput.placeholder = 'Unlimited';
    turnLimitField.append(turnLimitInput);

    const delayField = el(doc, 'label', 'rt-spectator-field rt-spectator-field-compact');
    delayField.append(el(doc, 'span', 'rt-spectator-field-label', 'Reading delay (s)'));
    const delayInput = el(doc, 'input', 'rt-spectator-input');
    delayInput.type = 'number';
    delayInput.min = '0';
    delayInput.max = '30';
    delayInput.step = '0.5';
    delayInput.value = '1.5';
    delayField.append(delayInput);

    const cyoaField = el(doc, 'label', 'rt-spectator-field rt-spectator-checkbox-field');
    cyoaField.title = 'Toggle campaign CYOA choice blocks (<choices>) for both the Narrator and AI Pilot.';
    const cyoaCheckbox = el(doc, 'input');
    cyoaCheckbox.type = 'checkbox';
    cyoaField.append(cyoaCheckbox, el(doc, 'span', 'rt-spectator-field-label', 'CYOA choices'));
    const thoughtField = el(doc, 'label', 'rt-spectator-field rt-spectator-checkbox-field');
    thoughtField.title = 'Show the Pilot’s unspoken thoughts before actions. Hiding them only changes the display.';
    const thoughts = el(doc, 'input');
    thoughts.type = 'checkbox';
    thoughts.checked = true;
    try { thoughts.checked = localStorage.getItem('rt_spectator_thoughts') !== 'off'; } catch { /* Optional display preference. */ }
    thoughtField.append(thoughts, el(doc, 'span', 'rt-spectator-field-label', 'Thoughts'));
    optionsRow.append(turnLimitField, delayField, cyoaField);
    actionsGroup.insertBefore(thoughtField, ordersBtn);

    const drawerActions = el(doc, 'div', 'rt-spectator-drawer-actions');
    const saveOrdersBtn = makeButton(doc, 'Save orders', { icon: 'fa-floppy-disk' });
    const drawerPlayBtn = makeButton(doc, 'Start Pilot', { className: 'rt-spectator-btn-primary', icon: 'fa-play' });
    const drawerStepBtn = makeButton(doc, 'Step', { icon: 'fa-forward-step' });
    drawerActions.append(saveOrdersBtn, drawerPlayBtn, drawerStepBtn);

    const handoff = el(doc, 'div', 'rt-spectator-handoff');
    const question = el(doc, 'span');
    const stayBtn = makeButton(doc, 'Keep directing', { icon: 'fa-eye' });
    const confirmBtn = makeButton(doc, 'Switch to Play', { icon: 'fa-gamepad', className: 'rt-spectator-btn-danger' });
    handoff.append(question, stayBtn, confirmBtn);
    handoff.hidden = true;
    const handoffRow = el(doc, 'div', 'rt-spectator-handoff');
    handoffRow.append(takeOverBtn);
    const guidance = el(doc, 'div', 'rt-spectator-guidance');
    drawer.append(metaRow, modeGroup, guidance, objectiveField, ordersField, optionsRow, drawerActions, handoffRow);
    strip.append(bar, mission, errorRow, stopRow, drawer, handoff);
    if (statusStack) statusStack.append(pilotStreamRow);
    else strip.insertBefore(pilotStreamRow, errorRow);

    // Keep the strip directly above the composer, below the anchored status stack
    // and the delete-confirmation bar, so the overlay never covers it.
    if (sendForm?.parentElement === formSheld) formSheld.insertBefore(strip, sendForm);
    else if (statusAnchor) formSheld.insertBefore(strip, statusAnchor.nextSibling);
    else if (statusBanner) formSheld.insertBefore(strip, statusBanner);
    else formSheld.prepend(strip);

    let draftPreset = 'roleplay';
    let draftDirty = false;
    let savedPlaceholder = sendTextarea ? sendTextarea.placeholder : '';
    let composerLocked = false;
    let lastHydratedKey = '';
    let cyoaSaving = false;
    let cyoaDefaultedForChatId = null;
    let lastPilotStreamKey = '';
    let openingMessageId = null;
    let pendingOpeningStartChatId = null;

    function emitPilotStream({ active, pending, text, thinking, thought, charName }) {
        const key = JSON.stringify([active, pending, thinking, text, thought, charName, thoughts.checked]);
        if (key === lastPilotStreamKey) return;
        lastPilotStreamKey = key;
        if (typeof CustomEvent === 'function') {
            doc.dispatchEvent(new CustomEvent('rt_spectator_pilot_stream', {
                detail: { active, pending, text, thinking, thought, charName, showThoughts: thoughts.checked },
            }));
        }
    }

    function syncCyoaToggle(disabled = false) {
        if (cyoaSaving) {
            cyoaCheckbox.disabled = true;
            return;
        }
        try {
            const options = readNarratorOptions();
            cyoaCheckbox.checked = Boolean(options.available && options.values.CYOA_mode);
            cyoaCheckbox.disabled = disabled || !options.available;
        } catch {
            cyoaCheckbox.disabled = true;
        }
    }

    function readDraftPatch() {
        const rawLimit = turnLimitInput.value.trim();
        const turnLimit = rawLimit === '' ? null : Math.max(1, Math.min(500, Math.round(Number(rawLimit))));
        const rawDelay = Number(delayInput.value);
        const delayMs = Number.isFinite(rawDelay) ? Math.max(0, Math.min(30_000, Math.round(rawDelay * 1000))) : 1500;
        return {
            preset: draftPreset,
            objective: objectiveInput.value.trim(),
            orders: ordersInput.value.trim(),
            turnLimit,
            delayMs,
        };
    }

    function syncPresetToggle() {
        const isComp = draftPreset === 'competitive';
        roleplayBtn.classList.toggle('is-active', !isComp);
        competitiveBtn.classList.toggle('is-active', isComp);
        roleplayBtn.setAttribute('aria-checked', String(!isComp));
        competitiveBtn.setAttribute('aria-checked', String(isComp));
        objectiveField.hidden = !isComp;
        guidance.textContent = isComp
            ? 'The Pilot plays to win. Set a goal and any limits on how to reach it.'
            : 'The Pilot follows the character’s personality. Give private orders or let them decide.';
        ordersLabel.textContent = isComp
            ? 'Additional instructions (optional — private direction)'
            : 'Orders / Instructions (optional — the character\'s persona is enough to start)';
    }

    function clearMenuAnchorStyles(menuId) {
        const menu = doc.getElementById(menuId);
        if (!menu) return;
        menu.style.position = '';
        menu.style.left = '';
        menu.style.bottom = '';
        menu.style.top = '';
        menu.style.right = '';
        menu.style.transform = '';
    }

    function syncComposerLock(locked, statusText = '') {
        if (locked === composerLocked) {
            if (locked && sendTextarea && statusText && sendTextarea.placeholder !== statusText) sendTextarea.placeholder = statusText;
            return;
        }
        composerLocked = locked;
        sendForm?.classList.toggle('rt-spectator-locked', locked);
        chatEl?.classList.toggle('rt-spectator-locked', locked);
        if (sendTextarea) {
            if (locked) {
                savedPlaceholder = sendTextarea.placeholder;
                sendTextarea.disabled = true;
                sendTextarea.placeholder = statusText || 'Direct is active. Switch to Play to speak for your character.';
            } else {
                sendTextarea.disabled = false;
                sendTextarea.placeholder = savedPlaceholder;
            }
        }
        if (sendButton) {
            sendButton.classList.toggle('disabled', locked);
            sendButton.setAttribute('aria-disabled', String(locked));
        }
        if (!locked) {
            clearMenuAnchorStyles('options');
            clearMenuAnchorStyles('extensionsMenu');
        }
    }

    function setValue(element, property, value) {
        if (element[property] !== value) element[property] = value;
    }

    function setAttribute(element, attribute, value) {
        if (element.getAttribute(attribute) !== value) element.setAttribute(attribute, value);
    }

    function render(state) {
        const session = state?.session;
        const active = Boolean(session && session.status !== 'inactive');
        const loading = Boolean(state?.chatId && !session && state.busy);
        const visible = active || Boolean(state?.drawerOpen || state?.errorMessage);
        const preparing = active && !getChat().length;
        const editing = Boolean(state?.drawerOpen);
        const confirming = active && !handoff.hidden;
        setValue(toggleButton, 'disabled', !state?.chatId || state.busy);
        setAttribute(ordersBtn, 'aria-expanded', String(editing));
        for (const button of chatEl?.querySelectorAll('#chat-start-hint [data-play-spec]') || []) {
            setAttribute(button, 'aria-pressed', String(button.dataset.playSpec === (active ? 'direct' : 'play')));
            setValue(button, 'disabled', state.busy);
        }
        setValue(strip, 'hidden', !visible);
        setAttribute(toggleButton, 'aria-pressed', String(active));
        toggleButton.classList.toggle('is-spectating', active);

        const charName = state?.character?.name || 'Player';
        setValue(titleEl, 'textContent', charName);
        const key = active ? JSON.stringify([state.chatId, charName, preparing]) : '';
        if (key !== portraitKey) {
            portraitKey = key;
            const src = active && state.character?.hasPersona ? getPortrait(charName) : '';
            setValue(portrait, 'hidden', !src);
            if (src) portrait.src = src;
            else portrait.removeAttribute('src');
        }
        setValue(question, 'textContent', `Take control of ${charName}? You’ll choose each action until you return to Direct.`);
        const brief = [session?.preset === 'competitive' && session.objective, session?.orders].filter(Boolean).join(' · ');
        const characterReady = chatEl?.querySelector('#chat-start-hint')?.dataset.mode === 'character-created';
        const setupHint = characterReady
            ? 'Choose Start for the opening scene.'
            : 'Create your character in the State Tracker on the left using Instant Action or Character Creator.';
        setValue(missionText, 'textContent', preparing ? setupHint
            : brief || (session?.preset === 'competitive' ? 'Pursuing the campaign objective' : 'Following the character’s personality'));
        setValue(missionText, 'title', brief);
        setValue(smoothHint, 'hidden', !isSmoothStreamingEnabled());
        setValue(mission, 'hidden', !active || (editing && !preparing));
        setValue(agentMeta, 'textContent', `Player agent: ${describePilotConnection()}`);
        setValue(charMeta, 'textContent', `Character: ${charName}${state?.character?.hasPersona ? ' (persona ready)' : ''}`);

        const sessionPreset = session?.preset || 'roleplay';
        setValue(presetPill, 'textContent', sessionPreset === 'competitive' ? 'Competitive' : 'Roleplay');
        setValue(presetPill.dataset, 'preset', sessionPreset);

        const isAuto = state?.advanceMode === 'auto';
        let phaseKey = session?.phase || 'manual';
        if (state?.waitingSmoothStream) phaseKey = 'waiting-smooth-stream';
        let phaseText = PHASE_LABELS[phaseKey] || 'Paused';
        if (phaseKey === 'paused' && !isAuto) {
            phaseText = 'Ready';
        }
        if (session?.status === 'stopping') {
            phaseText = session.pendingStopTarget === 'inactive'
                ? 'Taking over — finishing current turn…'
                : 'Pausing — finishing current turn…';
        } else if (session?.controlledByOther) {
            phaseText = 'Controlled by another tab';
        }
        setValue(phaseEl, 'textContent', phaseText);
        setValue(phaseEl.dataset, 'phase', phaseKey);

        const turns = Number(session?.turnsCompleted || 0);
        const limit = session?.turnLimit;
        setValue(turnEl, 'textContent', limit != null ? `Turn ${turns}/${limit}` : (turns > 0 ? `Turn ${turns}` : ''));
        setValue(turnEl, 'hidden', !turnEl.textContent);

        const isRunning = session?.status === 'running' || session?.status === 'stepping';
        const isStopping = session?.status === 'stopping';
        const isStopped = session?.status === 'stopped';
        const revealing = Boolean(state?.waitingSmoothStream);
        const showPause = isRunning || Boolean(revealing && state?.revealAutoActive);
        const disabled = Boolean(state?.busy);

        manualModeBtn.classList.toggle('is-active', !isAuto);
        autoModeBtn.classList.toggle('is-active', isAuto);
        setAttribute(manualModeBtn, 'aria-checked', String(!isAuto));
        setAttribute(autoModeBtn, 'aria-checked', String(isAuto));
        setValue(manualModeBtn, 'disabled', disabled || isStopping);
        setValue(autoModeBtn, 'disabled', disabled || isStopping || (revealing && !isAuto) || Boolean(session?.controlledByOther && !showPause));

        setValue(nextActionBtn, 'disabled', disabled || revealing || isRunning || isStopping || Boolean(session?.controlledByOther));

        const playLabel = showPause ? 'Pause' : (turns > 0 || isStopped ? 'Resume' : 'Start Pilot');
        setValue(playPauseBtn.querySelector('span'), 'textContent', playLabel);
        setValue(playPauseBtn.querySelector('i'), 'className', `fa-solid ${showPause ? 'fa-pause' : 'fa-play'} fa-fw`);
        setValue(playPauseBtn, 'disabled', disabled || isStopping || (revealing && !showPause) || Boolean(session?.controlledByOther && !showPause));
        setValue(ordersBtn, 'disabled', disabled);
        setValue(takeOverBtn, 'disabled', disabled || isStopping);
        setValue(takeOverBtn, 'hidden', !active);
        setValue(confirmBtn, 'disabled', disabled || isStopping);
        setValue(stayBtn, 'disabled', disabled);
        setValue(actionsGroup, 'hidden', !active || confirming);
        setValue(autoModeBtn, 'title', editing || preparing ? 'Select continuous play. The Pilot will wait for you to start.' : 'Start continuous play');
        setValue(nextActionBtn, 'hidden', isAuto || editing || preparing || isRunning);
        setValue(playPauseBtn, 'hidden', (!isAuto && !isRunning) || editing || preparing);

        const nativeRedoBtn = doc.getElementById('redo_last_message_btn');
        setValue(rewindBtn, 'hidden', preparing);
        setValue(redoBtn, 'hidden', preparing);
        setValue(rewindBtn, 'disabled', disabled || revealing || isRunning || isStopping || !getChat().length || Boolean(session?.controlledByOther));
        setValue(redoBtn, 'disabled', disabled || revealing || isRunning || isStopping || Boolean(session?.controlledByOther) || Boolean(nativeRedoBtn?.disabled));
        setValue(ordersBtn, 'hidden', false);
        setAttribute(ordersBtn, 'aria-expanded', String(editing));
        setValue(ordersBtn.querySelector('span'), 'textContent', editing ? 'Close' : 'Orders & controls');
        setValue(ordersBtn.querySelector('i'), 'className', `fa-solid ${editing ? 'fa-xmark' : 'fa-sliders'} fa-fw`);
        setValue(saveOrdersBtn.querySelector('span'), 'textContent', preparing ? 'Save briefing' : 'Save orders');
        setValue(drawerPlayBtn.querySelector('span'), 'textContent', turns ? 'Resume' : 'Start Pilot');
        setValue(drawerPlayBtn, 'title', 'Play continuously until you pause or reach a stop');
        setValue(drawerStepBtn, 'title', 'Play one turn and pause');
        setValue(drawerStepBtn.querySelector('span'), 'textContent', turns ? 'Step' : 'Begin · One turn');
        setValue(drawerPlayBtn, 'hidden', preparing || !isAuto);
        setValue(drawerStepBtn, 'hidden', preparing || isAuto);
        setValue(handoffRow, 'hidden', confirming);
        setValue(takeControlBtn, 'hidden', !session?.controlledByOther);
        setValue(takeControlBtn, 'disabled', disabled);

        const storyHistory = Boolean(chatEl?.classList?.contains('rt-story-history'));
        setValue(followLiveBtn, 'hidden', !(state?.scrolledUp || storyHistory));
        setValue(firstUnseenBtn, 'hidden', !(Number(state?.unseenCount || 0) > 0));
        if (!firstUnseenBtn.hidden) {
            setValue(firstUnseenBtn.querySelector('span'), 'textContent', `First unseen (${state.unseenCount})`);
        }

        const streamText = String(session?.pilotStreamText || '');
        const thought = thoughts.checked ? session?.pilotStreamThought || '' : '';
        const streamThinking = Boolean(session?.pilotStreamReasoning && !streamText);
        const pilotBusy = Boolean(
            active
            && (session?.pilotStatus === 'queued'
                || session?.pilotStatus === 'running'
                || session?.pilotStatus === 'succeeded'
                || session?.phase === 'pilot-deciding'),
        );
        const streamActive = Boolean(active && pilotBusy && (streamText || streamThinking || thought));
        emitPilotStream({ active: streamActive, pending: pilotBusy, text: streamText, thinking: streamThinking, thought, charName });
        const inStoryMode = Boolean(chatEl?.classList?.contains('rt-story'));
        if (streamActive && !inStoryMode) {
            setValue(pilotStreamRow, 'hidden', false);
            pilotStreamRow.classList.toggle('is-thinking', streamThinking);
            const nextText = thought ? '💭 ' + thought + (streamText ? '\n↳ [Pilot] ' + streamText : '') : streamText ? `↳ [Pilot] ${streamText}` : '↳ [Pilot] Thinking…';
            if (pilotStreamRow.textContent !== nextText) pilotStreamRow.textContent = nextText;
        } else {
            setValue(pilotStreamRow, 'hidden', true);
            pilotStreamRow.classList.remove('is-thinking');
            if (pilotStreamRow.textContent) pilotStreamRow.textContent = '';
        }

        if (state?.errorMessage) {
            setValue(errorRow, 'textContent', state.errorMessage);
            setValue(errorRow, 'hidden', false);
        } else {
            setValue(errorRow, 'textContent', '');
            setValue(errorRow, 'hidden', true);
        }

        const stop = session?.stopReason;
        if (isStopped && stop && !revealing) {
            setValue(stopRow, 'hidden', false);
            setValue(stopRow.dataset, 'category', stop.category || 'broken-turn');
            setValue(stopBadge, 'textContent', STOP_LABELS[stop.category] || 'Stopped');
            setValue(stopMessage, 'textContent', stop.message || 'Direct stopped.');
            setValue(stopLastAction, 'textContent', stop.lastActionText ? `Last action: "${stop.lastActionText.slice(0, 120)}"` : '');
            setValue(jumpToExchangeBtn, 'hidden', !(stop.lastActionMessageId || session.lastActionMessageId));
        } else {
            setValue(stopRow, 'hidden', true);
        }

        const hydrateKey = `${state?.chatId || ''}:${session?.ordersRevision || 0}:${session?.turnLimit ?? ''}:${session?.delayMs ?? ''}`;
        if (session && !draftDirty && hydrateKey !== lastHydratedKey) {
            lastHydratedKey = hydrateKey;
            draftPreset = session.preset || 'roleplay';
            objectiveInput.value = session.objective || state?.suggestedObjective || '';
            ordersInput.value = session.orders || '';
            turnLimitInput.value = session.turnLimit == null ? '' : String(session.turnLimit);
            delayInput.value = String((Number(session.delayMs ?? 1500)) / 1000);
        }
        syncPresetToggle();
        syncCyoaToggle(disabled);
        if (active && !getChat().length && state?.chatId && cyoaDefaultedForChatId !== state.chatId) {
            try {
                const options = readNarratorOptions();
                if (options.available) {
                    if (options.values.CYOA_mode) void disableCyoaIfEnabled(state.chatId);
                    else cyoaDefaultedForChatId = state.chatId;
                }
            } catch { /* Options not ready yet; retry on next render. */ }
        }
        setValue(drawer, 'hidden', !editing || confirming);
        if (!active) handoff.hidden = true;
        setValue(drawerPlayBtn, 'disabled', disabled || isStopping || revealing);
        setValue(drawerStepBtn, 'disabled', disabled || isStopping || revealing);
        setValue(saveOrdersBtn, 'disabled', disabled || isStopping);
        for (const field of [ordersInput, objectiveInput, turnLimitInput, delayInput, competitiveBtn, roleplayBtn]) setValue(field, 'disabled', disabled);

        sendForm?.classList.toggle('rt-spectator-loading', loading);
        if (active) {
            syncComposerLock(true, isStopping
                ? 'Finishing accepted turn before restoring manual input…'
                : 'Direct is active. Switch to Play to speak for your character.');
        } else {
            syncComposerLock(false);
        }
    }

    const controller = createSpectatorController({
        getIdentity: getChatIdentity,
        getHeaders,
        readState: readRevisions,
        refreshState: chatId => refreshDatabaseCampaign(chatId, { includeGlobal: true }),
        waitLoadedChat: chatId => waitForLoadedChat(chatId),
        flushState: flush,
        resolvePilotProfile,
        resolveTurnProfiles,
        async observeGeneration(runId, chatId) {
            const finish = storyMode?.beginPilotReload(chatId);
            try {
                await observeQueuedGeneration(runId, chatId);
            } finally {
                finish?.();
            }
        },
        view: {
            onChange: render,
            scrollToBottom() {
                if (!chatEl) return;
                if (chatEl.classList.contains('rt-story-history')) {
                    const present = doc.querySelector('#rt-story-bar button:nth-of-type(3)');
                    if (present && !present.hidden) present.click();
                }
                const page = chatEl.classList.contains('rt-story') ? chatEl.querySelector('.rt-story-page') : chatEl;
                if (page) page.scrollTop = page.scrollHeight;
            },
            scrollToMessage(messageId) {
                const target = findMessageElement(doc, getChat(), messageId);
                target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            },
        },
        ...controllerOptions,
    });

    const unregisterScrollGuard = registerSpectatorScrollGuard(() => controller.isAutoScrollPaused());

    const onScroll = () => {
        if (!chatEl) return;
        const state = controller.getState();
        if (!state.session || state.session.status === 'inactive') return;
        controller.onUserScroll({ atBottom: isScrolledNearBottom(chatEl) });
    };
    chatEl?.addEventListener('scroll', onScroll, { passive: true });

    const onPageHide = () => controller.handlePageHide();
    globalThis.addEventListener?.('pagehide', onPageHide);

    const unregisterBriefing = registerAdventureBriefing(identity => {
        const state = controller.getState();
        if (identity.state !== 'loaded' || identity.chatId !== state.chatId || getChat().length) return null;
        if (state.busy) throw new Error('Wait for campaign controls to finish saving.');
        if (state.session?.status !== 'paused') return null;
        const { advanceMode } = state;
        return {
            config: readDraftPatch(),
            onInstalled: chatId => controller.rememberPacing(chatId, advanceMode),
        };
    });

    function requestHandoff() {
        handoff.hidden = false;
        render(controller.getState());
        stayBtn.focus();
    }

    async function chooseMode(event) {
        const card = event.target.closest?.('#chat > #chat-start-hint .rt-play-mode');
        const button = event.target.closest?.('#chat > #chat-start-hint [data-play-spec], .rpg-tracker-panel .rt-onboarding-hero [data-brief-pilot]')
            || card?.querySelector('[data-play-spec]');
        if (!button || button.disabled || button.closest('.mes')) return;
        if (getChatIdentity().state === 'unloaded' && button.hasAttribute('data-brief-pilot')) {
            button.disabled = true;
            const signal = getChatViewSignal();
            try {
                const { openGameMasterCampaign } = await import('./game-master-card.js');
                const created = await openGameMasterCampaign(signal, 'Direct Campaign');
                if (getChatIdentity().chatId !== created.chatId) return;
                await controller.open(created.chatId);
                if (getChatIdentity().chatId !== created.chatId) return;
            } catch (error) {
                if (error.name !== 'AbortError') globalThis.toastr?.error?.(error.message, 'Direct');
                return;
            } finally {
                button.disabled = false;
            }
        }
        const state = controller.getState();
        if (state.busy || !state.chatId || state.chatId !== getChatIdentity().chatId) return;
        const active = state.session && state.session.status !== 'inactive';
        if (button.dataset.playSpec === 'play') {
            if (active) {
                const canSwitchImmediately = !getChat().length
                    && !['running', 'stepping', 'stopping'].includes(state.session.status);
                if (canSwitchImmediately) {
                    handoff.hidden = true;
                    draftDirty = false;
                    lastHydratedKey = '';
                    await controller.takeOver();
                } else {
                    requestHandoff();
                }
            } else {
                doc.querySelector('#chat-start-hint .rt-getstarted-list .rt-getstarted-link, #start-chat-narrative')?.focus();
            }
        } else if (active) {
            if (['running', 'stepping'].includes(state.session.status) || (state.waitingSmoothStream && state.revealAutoActive)) {
                void controller.pause();
            }
            handoff.hidden = true;
            controller.setDrawerOpen(true);
        } else void openDirect();
    }
    doc.addEventListener('click', chooseMode);
    toggleButton.addEventListener('click', () => { void openDirect(); });
    function selectPacing(mode) {
        const state = controller.getState();
        void controller.setAdvanceMode(mode, { start: !state.drawerOpen && getChat().length > 0 });
    }
    manualModeBtn.addEventListener('click', () => selectPacing('manual'));
    autoModeBtn.addEventListener('click', () => selectPacing('auto'));
    nextActionBtn.addEventListener('click', () => { void controller.nextAction(); });
    playPauseBtn.addEventListener('click', () => {
        const currentState = controller.getState();
        const s = currentState.session;
        if (s?.status === 'running' || s?.status === 'stepping' || (currentState.waitingSmoothStream && currentState.revealAutoActive)) {
            void controller.pause();
        } else {
            void controller.play();
        }
    });
    ordersBtn.addEventListener('click', async () => {
        const currentState = controller.getState();
        const opening = !currentState.drawerOpen;
        if (opening) {
            const s = currentState.session;
            if (s?.status === 'running' || s?.status === 'stepping' || (currentState.waitingSmoothStream && currentState.revealAutoActive)) {
                void controller.pause();
            }
            lastHydratedKey = '';
            controller.setDrawerOpen(true);
            return;
        }
        if (draftDirty) {
            const ok = await controller.saveConfig(readDraftPatch());
            if (!ok) return;
        }
        draftDirty = false;
        lastHydratedKey = '';
        controller.setDrawerOpen(false);
    });
    takeControlBtn.addEventListener('click', () => { void controller.takeControl(); });
    takeOverBtn.addEventListener('click', requestHandoff);
    stayBtn.addEventListener('click', () => {
        handoff.hidden = true;
        render(controller.getState());
        (drawer.hidden ? ordersBtn : takeOverBtn).focus();
    });
    confirmBtn.addEventListener('click', async () => {
        handoff.hidden = true;
        draftDirty = false;
        lastHydratedKey = '';
        if (await controller.takeOver()) sendTextarea?.focus();
    });
    followLiveBtn.addEventListener('click', () => controller.followLive());
    firstUnseenBtn.addEventListener('click', () => controller.jumpToFirstUnseen());
    const toggleNativeMenu = (event, buttonId, menuId, anchor) => {
        event.stopPropagation();
        const nativeBtn = doc.getElementById(buttonId);
        const menu = doc.getElementById(menuId);
        if (!nativeBtn || !menu) return;
        const rect = anchor.getBoundingClientRect();
        nativeBtn.click();
        const place = () => {
            if (!menu || menu.style.display === 'none') return;
            const win = doc.defaultView || globalThis;
            const vh = win.innerHeight || 0;
            const vw = win.innerWidth || 0;
            const left = Math.max(8, Math.min(rect.left, Math.max(8, vw - (menu.offsetWidth || 220) - 8)));
            const bottom = Math.max(8, vh - rect.top + 6);
            menu.style.position = 'fixed';
            menu.style.left = `${Math.round(left)}px`;
            menu.style.bottom = `${Math.round(bottom)}px`;
            menu.style.top = 'auto';
            menu.style.right = 'auto';
            menu.style.transform = 'none';
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(place);
        else place();
    };
    optionsMenuBtn.addEventListener('click', event => toggleNativeMenu(event, 'options_button', 'options', optionsMenuBtn));
    wandMenuBtn.addEventListener('click', event => toggleNativeMenu(event, 'extensionsMenuButton', 'extensionsMenu', wandMenuBtn));
    rewindBtn.addEventListener('click', () => {
        const currentState = controller.getState();
        const s = currentState.session;
        if (currentState.waitingSmoothStream || s?.status === 'running' || s?.status === 'stepping' || s?.status === 'stopping') return;
        doc.getElementById('delete_last_message_btn')?.click();
    });
    redoBtn.addEventListener('click', () => {
        const currentState = controller.getState();
        const s = currentState.session;
        if (currentState.waitingSmoothStream || s?.status === 'running' || s?.status === 'stepping' || s?.status === 'stopping') return;
        doc.getElementById('redo_last_message_btn')?.click();
    });
    const nativeRedoForObserver = doc.getElementById('redo_last_message_btn');
    const redoObserver = nativeRedoForObserver && typeof MutationObserver === 'function'
        ? new MutationObserver(() => render(controller.getState()))
        : null;
    redoObserver?.observe(nativeRedoForObserver, { attributes: true, attributeFilter: ['disabled'] });
    jumpToExchangeBtn.addEventListener('click', () => controller.jumpToLastExchange());

    roleplayBtn.addEventListener('click', () => { draftPreset = 'roleplay'; draftDirty = true; syncPresetToggle(); });
    competitiveBtn.addEventListener('click', () => { draftPreset = 'competitive'; draftDirty = true; syncPresetToggle(); });
    objectiveInput.addEventListener('input', () => { draftDirty = true; });
    ordersInput.addEventListener('input', () => { draftDirty = true; });
    turnLimitInput.addEventListener('input', () => { draftDirty = true; });
    delayInput.addEventListener('input', () => { draftDirty = true; });
    thoughts.addEventListener('change', () => {
        try { localStorage.setItem('rt_spectator_thoughts', thoughts.checked ? 'on' : 'off'); } catch { /* Optional. */ }
        render(controller.getState());
    });
    async function setCyoaEnabled(nextEnabled) {
        if (cyoaSaving) return false;
        cyoaSaving = true;
        cyoaCheckbox.checked = nextEnabled;
        cyoaCheckbox.disabled = true;
        try {
            const control = createNarratorOptionControl();
            await control.set('CYOA_mode', nextEnabled);
            return true;
        } catch (error) {
            cyoaCheckbox.checked = !nextEnabled;
            errorRow.textContent = error?.message || 'Could not update CYOA setting.';
            errorRow.hidden = false;
            globalThis.toastr?.error?.(error?.message || 'Could not update CYOA setting.', 'Direct');
            return false;
        } finally {
            cyoaSaving = false;
            syncCyoaToggle(Boolean(controller.getState().busy));
        }
    }

    async function disableCyoaIfEnabled(chatId) {
        if (!chatId || cyoaSaving) return false;
        cyoaDefaultedForChatId = chatId;
        let cyoaEnabled = false;
        try {
            const options = readNarratorOptions();
            cyoaEnabled = Boolean(options.available && options.values.CYOA_mode);
        } catch {
            cyoaEnabled = false;
        }
        if (cyoaEnabled) return setCyoaEnabled(false);
        return false;
    }

    async function openDirect() {
        const before = controller.getState();
        const chatId = before.chatId;
        const wasActive = Boolean(before.session && before.session.status !== 'inactive');
        await controller.openSpectatorPanel();
        const after = controller.getState();
        const isActive = Boolean(after.session && after.session.status !== 'inactive');
        if (!wasActive && isActive && after.chatId === chatId) {
            await disableCyoaIfEnabled(chatId);
        }
    }

    cyoaCheckbox.addEventListener('change', () => {
        cyoaDefaultedForChatId = controller.getState().chatId || null;
        void setCyoaEnabled(cyoaCheckbox.checked);
    });

    saveOrdersBtn.addEventListener('click', async () => {
        const ok = await controller.saveConfig(readDraftPatch());
        if (ok) {
            draftDirty = false;
            lastHydratedKey = '';
            controller.setDrawerOpen(false);
        }
    });
    drawerPlayBtn.addEventListener('click', async () => {
        const patch = readDraftPatch();
        draftDirty = false;
        await controller.play({ configPatch: patch });
    });
    drawerStepBtn.addEventListener('click', async () => {
        const patch = readDraftPatch();
        draftDirty = false;
        await controller.step({ configPatch: patch });
    });

    function startPilotFromOpening(state) {
        if (state.busy || state.session?.status !== 'paused' || !state.chatId) return false;
        if (state.advanceMode === 'manual') return false;
        if (!getChat().length) return false;
        pendingOpeningStartChatId = null;
        const patch = readDraftPatch();
        draftDirty = false;
        void controller.play({ configPatch: patch });
        return true;
    }

    const onStartMode = () => render(controller.getState());
    const onSmoothSettingInput = event => {
        if (event.target?.id === 'smooth_streaming') {
            smoothHint.hidden = !isSmoothStreamingEnabled();
        }
    };
    doc.addEventListener('input', onSmoothSettingInput);
    const onChatStart = event => {
        const state = controller.getState();
        const chatId = event?.detail?.chatId || state.chatId;
        if (!chatId || state.chatId !== chatId || state.session?.status !== 'paused') return;
        if (state.advanceMode === 'manual') return;
        if (!startPilotFromOpening(state)) {
            pendingOpeningStartChatId = chatId;
        }
    };
    chatEl?.addEventListener('multihog-chat-start-mode', onStartMode);
    chatEl?.addEventListener('multihog-chat-start', onChatStart);
    return {
        controller,
        open: async chatId => {
            openingMessageId = null;
            pendingOpeningStartChatId = null;
            cyoaDefaultedForChatId = null;
            handoff.hidden = true;
            draftDirty = false;
            lastHydratedKey = '';
            await controller.open(chatId);
            const opened = controller.getState();
            const isActive = Boolean(opened.session && opened.session.status !== 'inactive');
            if (isActive && !getChat().length && opened.chatId === chatId) {
                void disableCyoaIfEnabled(chatId);
            }
        },
        notifyMessageAdded(messageId) {
            controller.onNewMessage(messageId);
            const state = controller.getState();
            if (state.session?.status === 'paused' && messageId !== openingMessageId
                && getChat().length === 1 && getChat()[0]?.message_id === messageId) {
                openingMessageId = messageId;
                if (pendingOpeningStartChatId && pendingOpeningStartChatId === state.chatId) {
                    startPilotFromOpening(state);
                    return;
                }
                render(state);
                void controller.refreshStatus().catch(() => {});
            }
        },
        isScrollPaused: () => isSpectatorScrollPaused(),
        dispose() {
            unregisterBriefing();
            clearMenuAnchorStyles('options');
            clearMenuAnchorStyles('extensionsMenu');
            redoObserver?.disconnect();
            pendingOpeningStartChatId = null;
            doc.removeEventListener('input', onSmoothSettingInput);
            chatEl?.removeEventListener('multihog-chat-start-mode', onStartMode);
            chatEl?.removeEventListener('multihog-chat-start', onChatStart);
            doc.removeEventListener('click', chooseMode);
            unregisterScrollGuard();
            chatEl?.removeEventListener('scroll', onScroll);
            globalThis.removeEventListener?.('pagehide', onPageHide);
            controller.dispose();
            toggleButton.remove();
            strip.remove();
            pilotStreamRow.remove();
            sendForm?.classList.remove('rt-spectator-loading');
            syncComposerLock(false);
        },
    };
}
