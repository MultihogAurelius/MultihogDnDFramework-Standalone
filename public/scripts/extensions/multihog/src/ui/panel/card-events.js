import { callGenericPopup, POPUP_TYPE } from '../../../../../popup.js';
import { showCyoaSettingsPopup } from '../../../../../multihog/cyoa-settings-dialog.js';
import { refreshManagedMain } from '../../../../../multihog/main-prompt-runtime.js';
import { fileToDataUrl } from '../../../../../multihog/image-file.js';
import { showLorebookAgentDocumentation, showNarrativePacingExplanation, showQuestsHardcoreExplanation, showRngExplanation, showSettingsHelpPopup } from '../../../../../multihog/help-dialogs.js';
import { refreshRenderedView } from '../../../../../multihog/tracker-view.js';
import { sectionPages } from '../../../../../multihog/tracker-render-state.js';
import { creationRequest } from '../../../../../multihog/creation-prompts.js';
import { bindQuickStartEvents } from '../../../quickstart.js';
import { handleCategorySettings } from '../../../ui-editors.js';
import { handleCharacterCreatorGenerate, showCharacterRollPanel } from '../../../character-creator.js';
import { openAdventureCompanion } from '../../../adventure-companion.js';
import { openSystemPromptControlRoom } from '../../../game-systems.js';
import { showPortraitSettingsMenu } from '../../../../../multihog/visual-settings-dialogs.js';
import { blockToItems, getPageSize, loadBenchedExpanded, loadCollapsed, loadCombatCompact, loadPartyCompact, parseMemoBlocks, saveActiveTab, saveBenchedExpanded, saveCollapsed, saveCombatCompact, savePartyCompact } from '../../../renderer.js';
import { loadDetached, saveDetached } from '../../../../../multihog/detached-panel-state.js';
import { getCharacterCreationConnectionSettings } from '../../../character-creation-connection.js';
import { handleRecolor } from '../../../theme-manager.js';
import { bindNarrativePacing } from '../../../../../multihog/narrative-pacing-control.js';
import { bindCalendarConfiguration } from '../../../../../multihog/calendar-configuration.js';
import { refreshCampaignRecordsView } from './campaign-records-controller.js';
import { resetSceneView, syncAgentImmersionUi, refreshImmersionView } from './panel-scene-view.js';
import { pickGenreCharacterName } from '../../state/character-names.js';
import { bindOnboardingRng } from '../../../../../multihog/rng-mode-control.js';
import { bindNpcRelationshipBars, refreshNativeAgentConfiguration } from '../../../../../multihog/native-agent-configuration.js';
import { LOCATION_MAPPING_SECTION_TAG } from '../../state/section-enabled.js';
import { bindNarratorOptions } from '../../../../../multihog/narrator-options.js';
import { createFullViewControl, readSectionRenderType } from '../../../../../multihog/section-view-controls.js';
import { capturePortraitReferenceEditor } from '../../../portraits.js';
import { createDetachedPanel } from './detached-panel.js';
import { bindQuestArchiveDismissals } from '../../../../../multihog/quest-archive-control.js';
import { ensureCharacterSetupSession } from '../../../../../multihog/character-setup-client.js';
import { runOnboardingCharacter, createPlayerCardFromTracker } from '../../../../../multihog/onboarding-persona.js';
import { readCharacterCreationConfiguration, readCreatorPreferences } from '../../../../../multihog/character-creator-state.js';
import { saveCharacterCreatorValues } from '../../../../../multihog/character-creator-editor.js';
import { bindOnboardingPreferences } from '../../../../../multihog/onboarding-preferences.js';
import { readOnboardingDraft, patchOnboardingDraft } from '../../../../../multihog/onboarding-draft-state.js';
import { openConnectionsModelsSettings, openSettingsOverlay } from '../settings-overlay.js';
import { ensureCampaignEconomyAnchor } from '../../../../../multihog/economy-anchor-service.js';

// Card selection is UI-only and belongs to this controller, not the app entrypoint.
let pillDeselectDocument = null;
function deselectPills(event) {
    if (!event.target.closest('.rt-unit-pill')) {
        document.querySelectorAll('.rt-unit-pill.active').forEach(unit => unit.classList.remove('active'));
    }
}

export function bindRenderedCardEvents(el, memo, isDetachedContext = false, onRefresh = null) {
    const _sectionPages = sectionPages;

    const refresh = onRefresh || refreshRenderedView;
    bindQuickStartEvents(el);

    const characterConnectionShortcut = el.querySelector('#rt-open-character-creation-connection-settings');
    if (characterConnectionShortcut && !characterConnectionShortcut._bound) {
        characterConnectionShortcut._bound = true;
        characterConnectionShortcut.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openConnectionsModelsSettings('character_creation');
        });
    }

    const otherWaysDrawer = el.querySelector('.rt-onboarding-other-drawer');
    const narratorDrawer = el.querySelector('.rt-onboarding-narrator-drawer');
    if (otherWaysDrawer && narratorDrawer && narratorDrawer.previousElementSibling !== otherWaysDrawer) {
        otherWaysDrawer.insertAdjacentElement('afterend', narratorDrawer);
    }
    const savedOtherWays = readOnboardingDraft('otherWays');
    if (savedOtherWays?.open === true && otherWaysDrawer) {
        otherWaysDrawer.classList.add('is-open');
        otherWaysDrawer.querySelector('#rt-onboarding-drawer-toggle')?.setAttribute('aria-expanded', 'true');
    }
    const otherWaysCustomTextarea = /** @type {HTMLTextAreaElement|null} */ (el.querySelector('#rt-onboarding-custom-instructions'));
    const autoExpandOtherWaysTextarea = () => {
        if (!otherWaysCustomTextarea) return;
        const lastAuto = otherWaysCustomTextarea.dataset.rtAutoHeight || '';
        if (otherWaysCustomTextarea.style.height && otherWaysCustomTextarea.style.height !== lastAuto) return;
        otherWaysCustomTextarea.style.height = 'auto';
        const scrollHeight = Number(otherWaysCustomTextarea.scrollHeight || 0);
        if (scrollHeight <= 0) return;
        const nextHeight = `${Math.max(120, Math.min(340, scrollHeight + 4))}px`;
        otherWaysCustomTextarea.dataset.rtAutoHeight = nextHeight;
        otherWaysCustomTextarea.style.height = nextHeight;
    };
    if (otherWaysCustomTextarea && !otherWaysCustomTextarea._rtExpandBound) {
        otherWaysCustomTextarea._rtExpandBound = true;
        otherWaysCustomTextarea.addEventListener('input', autoExpandOtherWaysTextarea);
    }
    if (otherWaysDrawer?.classList.contains('is-open')) autoExpandOtherWaysTextarea();

    el.querySelectorAll('.rt-onboarding-drawer-toggle').forEach(onboardingDrawerToggle => {
        const onboardingDrawer = onboardingDrawerToggle.closest('.rt-onboarding-drawer');
        if (!onboardingDrawer || onboardingDrawerToggle._bound) return;
        onboardingDrawerToggle._bound = true;
        onboardingDrawerToggle.addEventListener('click', () => {
            const isOpen = onboardingDrawer.classList.toggle('is-open');
            onboardingDrawerToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
            if (onboardingDrawer.classList.contains('rt-onboarding-other-drawer')) {
                patchOnboardingDraft('otherWays', { open: isOpen });
                if (isOpen) autoExpandOtherWaysTextarea();
            }
        });
    });

    const openChatBtn = el.querySelector('#rt-onboarding-open-chat');
    if (openChatBtn && !openChatBtn._bound) {
        openChatBtn._bound = true;
        openChatBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openAdventureCompanion();
        });
    }

    const openControlRoomBtn = el.querySelector('#rt-onboarding-open-control-room');
    if (openControlRoomBtn && !openControlRoomBtn._bound) {
        openControlRoomBtn._bound = true;
        openControlRoomBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            void openSystemPromptControlRoom();
        });
    }

    el.querySelectorAll('.rt-onboarding-open-summaryception').forEach(btn => {
        if (btn._bound) return;
        btn._bound = true;
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const extensionsDrawer = document.getElementById('rm_extensions_block');
            if (extensionsDrawer && !extensionsDrawer.classList.contains('openDrawer')) {
                document.querySelector('#extensions-settings-button .drawer-toggle')?.click();
            }
            const scRootToggle = document.querySelector('.sc-settings > .inline-drawer > .inline-drawer-toggle');
            if (scRootToggle?.querySelector('.inline-drawer-icon.down')) {
                scRootToggle.click();
            }
            const connDrawer = document.getElementById('summaryception_connection_settings')?.closest('.inline-drawer');
            const connToggle = connDrawer?.querySelector(':scope > .inline-drawer-toggle');
            if (connToggle?.querySelector('.inline-drawer-icon.down')) {
                connToggle.click();
            }
            const connTarget = document.getElementById('summaryception_connection_settings');
            if (connTarget) {
                connTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        });
    });

    const openWorldProgBtn = el.querySelector('#rt-onboarding-open-worldprog');
    if (openWorldProgBtn && !openWorldProgBtn._bound) {
        openWorldProgBtn._bound = true;
        openWorldProgBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openSettingsOverlay('worldprog');
        });
    }

    const openApiConnectionsBtn = el.querySelector('#rt-onboarding-open-api-connections');
    if (openApiConnectionsBtn && !openApiConnectionsBtn._bound) {
        openApiConnectionsBtn._bound = true;
        openApiConnectionsBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const apiDrawer = document.getElementById('rm_api_block');
            if (apiDrawer && !apiDrawer.classList.contains('openDrawer')) {
                document.querySelector('#sys-settings-button .drawer-toggle')?.click();
            }
        });
    }

    const openConnectionsBtn = el.querySelector('#rt-onboarding-open-connections');
    if (openConnectionsBtn && !openConnectionsBtn._bound) {
        openConnectionsBtn._bound = true;
        openConnectionsBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openConnectionsModelsSettings();
        });
    }

    const openImageSettingsBtn = el.querySelector('#rt-onboarding-open-image-settings');
    if (openImageSettingsBtn && !openImageSettingsBtn._bound) {
        openImageSettingsBtn._bound = true;
        openImageSettingsBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openSettingsOverlay('portraits');
        });
    }

    const openAiConfigBtn = el.querySelector('#rt-onboarding-open-ai-config');
    if (openAiConfigBtn && !openAiConfigBtn._bound) {
        openAiConfigBtn._bound = true;
        openAiConfigBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const aiDrawer = document.querySelector('#ai-config-button .drawer-content');
            if (aiDrawer && !aiDrawer.classList.contains('openDrawer')) {
                document.querySelector('#ai-config-button .drawer-toggle')?.click();
            }
        });
    }

    // The onboarding panel is rendered dynamically, after the static settings
    // controls have been bound. Route its CYOA cog through the popup hook instead.
    const onboardingCyoaSettingsBtn = el.querySelector('#rt_onboarding_cyoa_settings_btn');
    if (onboardingCyoaSettingsBtn && !onboardingCyoaSettingsBtn._bound) {
        onboardingCyoaSettingsBtn._bound = true;
        onboardingCyoaSettingsBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            showCyoaSettingsPopup();
        });
    }

    // Genre tab toggle listener & persistent preference save
    const genreSelect = el.querySelector('#rt-onboarding-genre');
    const onboardingRollNameBtn = /** @type {HTMLButtonElement|null} */ (el.querySelector('#rt-onboarding-roll-name'));
    const onboardingRolledName = /** @type {HTMLInputElement|null} */ (el.querySelector('#rt-onboarding-rolled-name'));
    const onboardingNameHint = /** @type {HTMLElement|null} */ (el.querySelector('#rt-onboarding-name-hint'));
    if (onboardingRolledName && !onboardingRolledName.value && typeof savedOtherWays?.rolledName === 'string' && savedOtherWays.rolledName) {
        onboardingRolledName.value = savedOtherWays.rolledName;
    }
    let selectedOnboardingName = onboardingRolledName?.value?.trim() || '';

    const setNameRequiredButtonsEnabled = (enabled) => {
        el.querySelectorAll('.rt-random-char-btn[data-name-required="true"]').forEach(button => {
            const btnEl = /** @type {HTMLButtonElement} */ (button);
            btnEl.disabled = !enabled;
            btnEl.title = enabled ? '' : 'Roll or enter a character name first';
        });
    };
    const setOnboardingButtonsBusy = (busy) => {
        el.querySelectorAll('.rt-random-char-btn').forEach(button => {
            const btnEl = /** @type {HTMLButtonElement} */ (button);
            btnEl.classList.toggle('is-busy', busy);
            btnEl.disabled = busy ? true : (btnEl.dataset.nameRequired === 'true' ? !selectedOnboardingName : false);
        });
    };
    const setOnboardingStatus = (text, buttonLabel = '') => {
        const statusEl = el.querySelector('#rt-onboarding-status');
        if (statusEl) statusEl.textContent = text;
        const createBtn = /** @type {HTMLButtonElement|null} */ (el.querySelector('.rt-random-char-btn[data-archetype="custom"]'));
        if (createBtn) createBtn.textContent = buttonLabel || 'Create Character';
    };
    const clearOnboardingName = () => {
        selectedOnboardingName = '';
        if (onboardingRolledName) onboardingRolledName.value = '';
        if (onboardingNameHint) onboardingNameHint.textContent = 'Roll or enter a name to create your character.';
        setNameRequiredButtonsEnabled(false);
        patchOnboardingDraft('otherWays', { rolledName: '' });
    };
    if (selectedOnboardingName) {
        if (onboardingNameHint) onboardingNameHint.textContent = 'Edit the name, roll again, or select Create Character.';
        setNameRequiredButtonsEnabled(true);
    } else {
        setNameRequiredButtonsEnabled(false);
    }

    bindOnboardingPreferences(el, { onGenreChanged: clearOnboardingName });
    onboardingRollNameBtn?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const genre = genreSelect?.value || readCreatorPreferences(['onboardingGenre']).onboardingGenre || 'fantasy';
        selectedOnboardingName = pickGenreCharacterName(genre);
        if (onboardingRolledName) onboardingRolledName.value = selectedOnboardingName;
        if (onboardingNameHint) onboardingNameHint.textContent = 'Edit the name, roll again, or select Create Character.';
        setNameRequiredButtonsEnabled(true);
        patchOnboardingDraft('otherWays', { rolledName: selectedOnboardingName });
    });
    onboardingRolledName?.addEventListener('input', () => {
        selectedOnboardingName = onboardingRolledName.value.trim();
        if (onboardingNameHint) {
            onboardingNameHint.textContent = selectedOnboardingName
                ? 'Edit the name, roll again, or select Create Character.'
                : 'Roll or enter a name to create your character.';
        }
        setNameRequiredButtonsEnabled(!!selectedOnboardingName);
        patchOnboardingDraft('otherWays', { rolledName: onboardingRolledName.value });
    });

    bindCalendarConfiguration(el);


    // Character Creator / onboarding ? help icons — tap opens popup (hover title still works on desktop)
    if (!el._crHelpDelegated) {
        el._crHelpDelegated = true;
        const helpSelector = '.rt-cr-help-icon[title]';
        const openCrHelp = (icon) => {
            const msg = icon.getAttribute('title');
            if (msg) void showSettingsHelpPopup(msg);
        };
        el.addEventListener('click', (e) => {
            const icon = e.target instanceof Element ? e.target.closest(helpSelector) : null;
            if (!icon || !el.contains(icon)) return;
            e.preventDefault();
            e.stopPropagation();
            openCrHelp(icon);
        });
        el.addEventListener('keydown', (e) => {
            const icon = e.target instanceof Element ? e.target.closest(helpSelector) : null;
            if (!icon || !el.contains(icon)) return;
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            e.stopPropagation();
            openCrHelp(icon);
        });
    }
    el.querySelectorAll('.rt-cr-help-icon[title]').forEach(icon => {
        icon.setAttribute('role', 'button');
        icon.setAttribute('tabindex', '0');
        icon.setAttribute('aria-label', 'Show help');
    });

    // Character Creator Generate — delegated so clicks survive refreshRenderedView innerHTML swaps
    if (!el._crGenerateDelegated) {
        el._crGenerateDelegated = true;
        el.addEventListener('click', (e) => {
            const target = /** @type {HTMLElement|null} */ (e.target instanceof Element ? e.target.closest('#rt-cr-generate-btn') : null);
            if (!target || /** @type {HTMLButtonElement} */ (target).disabled) return;
            const emptyEl = el.querySelector('.rt-empty');
            if (!emptyEl) return;
            e.preventDefault();
            handleCharacterCreatorGenerate(emptyEl);
        });
    }

    el.querySelectorAll('.rt-random-char-btn').forEach(btn => {
        const generate = async () => {
            if (btn.disabled) return;
            const archetype = btn.dataset.archetype;
            if (archetype === 'char_roll') {
                showCharacterRollPanel(el);
                return;
            }
            const selectedName = selectedOnboardingName;
            if (!selectedName) {
                toastr.info('Roll a character name before generating.', 'RPG Tracker');
                return;
            }
            const source = el.querySelector('.rt-empty') || el;
            const customInstructions = el.querySelector('#rt-onboarding-custom-instructions')?.value.trim() || '';
            if (archetype === 'custom' && !customInstructions) {
                toastr.warning('Please enter custom setting/character instructions first.', 'RPG Tracker');
                return;
            }
            const preferences = readCreatorPreferences(['onboardingGenre', 'onboardingLevel', 'onboardingGearTier', 'onboardingEconomyAnchor']);
            const genre = genreSelect?.value || preferences.onboardingGenre || 'fantasy';
            const levelSelectEl = el.querySelector('#rt-starting-level');
            const levelRawVal = String(levelSelectEl?.value ?? preferences.onboardingLevel ?? 1);
            const noLevel = levelRawVal === 'none';
            const level = noLevel ? null : (parseInt(levelRawVal, 10) || 1);
            const gearTierEl = /** @type {HTMLSelectElement|null} */ (el.querySelector('#rt-onboarding-gear-tier'));
            const gearTier = gearTierEl?.value || preferences.onboardingGearTier || 'auto';
            const economyAnchorCb = /** @type {HTMLInputElement|null} */ (el.querySelector('#rt-onboarding-economy-anchor-cb'));
            const useEconomyAnchor = economyAnchorCb ? !!economyAnchorCb.checked : (preferences.onboardingEconomyAnchor !== false);
            setOnboardingButtonsBusy(true);
            setOnboardingStatus('Opening campaign…', '🎲 Rolling character…');
            try {
                const setupSession = await ensureCharacterSetupSession({ genre, prepare: () => saveCharacterCreatorValues(el, {
                    onboardingLevel: noLevel ? 'none' : level, onboardingGearTier: gearTier, onboardingEconomyAnchor: useEconomyAnchor,
                }) });
                setupSession.assertCurrent();
                let economyAnchor = '';
                if (useEconomyAnchor) {
                    setOnboardingStatus('Calibrating world economy…', '💰 Calibrating economy…');
                    economyAnchor = await ensureCampaignEconomyAnchor({
                        chatId: setupSession.chatId,
                        genre,
                        premise: customInstructions,
                    });
                    setupSession.assertCurrent();
                }
                setOnboardingStatus('Rolling character…', '🎲 Rolling character…');
                const creation = readCharacterCreationConfiguration();
                const instruction = creationRequest(creation, {
                    genre, level, gearTier, name: selectedName, additional: customInstructions,
                    archetype: archetype === 'custom' ? '' : archetype,
                    economy: economyAnchor,
                });
                await runOnboardingCharacter(source, instruction, customInstructions, {
                    session: setupSession,
                    genre,
                    characterName: selectedName,
                    connectionSettings: getCharacterCreationConnectionSettings(),
                    onStatus: (text) => setOnboardingStatus(
                        text,
                        text === 'Creating Player Card…' ? '📜 Creating Player Card…' : '🎲 Rolling character…',
                    ),
                });
            } finally {
                setOnboardingStatus('');
                setOnboardingButtonsBusy(false);
            }
        };
        btn.addEventListener('click', () => {
            void generate().catch(error => {
                console.error('[Multihog] Onboarding failed:', error);
                if (el.isConnected && error.code !== 'CHARACTER_SETUP_DETACHED' && error.name !== 'AbortError') toastr.error(error.message, 'Character setup failed');
            }).finally(() => {
                setOnboardingStatus('');
                setOnboardingButtonsBusy(false);
            });
        });
    });

    el.querySelectorAll('[data-recolor-id]').forEach(wrap => {
        wrap.addEventListener('click', (e) => {
            e.stopPropagation();
            handleRecolor(wrap.dataset.recolorId, wrap.dataset.recolorCurrent, wrap, { onRefresh: refresh });
        });
    });

    // RNG Help Popup Trigger
    el.querySelectorAll('.rt-rng-help-icon').forEach(icon => {
        icon.addEventListener('click', (e) => {
            e.stopPropagation();
            showRngExplanation();
        });
    });

    // Lorebook Agent Documentation (settings + onboarding)
    el.querySelectorAll('.rt-lorebook-agent-docs-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            showLorebookAgentDocumentation();
        });
    });

    // Hardcore Help Popup Triggers
    el.querySelectorAll('.rt-quests-hardcore-help').forEach(icon => {
        icon.addEventListener('click', (e) => {
            e.stopPropagation();
            showQuestsHardcoreExplanation();
        });
    });

    bindNarratorOptions(el, { onSaved: async (key, result, isCurrent) => {
        if (!result.chatId) return;
        if (key === LOCATION_MAPPING_SECTION_TAG) {
            resetSceneView();
            syncAgentImmersionUi();
            await refreshImmersionView();
            if (!isCurrent()) return;
        }
        refresh();
    } });

    bindOnboardingRng(el);


    el.querySelectorAll('.rt-narrative-pacing-help').forEach(button => {
        if (button._bound) return;
        button._bound = true;
        button.addEventListener('click', (e) => {
            e.stopPropagation();
            showNarrativePacingExplanation();
        });
    });

    bindNarrativePacing(el);

    bindNpcRelationshipBars(el.querySelector('#rt_onboarding_mod_npc_rel_bars'));
    refreshNativeAgentConfiguration();

    // Apply System Prompt button (onboarding) — same logic as settings panel "Update Main Sysprompt"
    const onboardingBtnApply = el.querySelector('#rt_onboarding_btn_update_sysprompt');
    if (onboardingBtnApply && !onboardingBtnApply._bound) {
        onboardingBtnApply._bound = true;
        onboardingBtnApply.addEventListener('click', async () => {
            if (onboardingBtnApply.disabled) return;
            onboardingBtnApply.disabled = true;
            try {
                await refreshManagedMain();
                if (onboardingBtnApply.isConnected) {
                    toastr.success('System prompt applied! ✅', 'RPG Tracker', { preventDuplicates: true });
                }
            } catch (error) {
                if (onboardingBtnApply.isConnected) toastr.error(error.message, 'Could not apply system prompt');
            } finally {
                onboardingBtnApply.disabled = false;
            }
        });
    }

    bindQuestArchiveDismissals(el, {
        refresh,
        report: error => {
            console.error('[Multihog] Could not save quest dismissal:', error);
            toastr.error(error.message, 'Quest dismissal failed');
        },
    });

    el.querySelectorAll('.rt-section-header').forEach(header => {
        // Unbind to prevent duplicate listeners
        const oldHeader = header;
        const newHeader = oldHeader.cloneNode(true);
        oldHeader.parentNode.replaceChild(newHeader, oldHeader);

        newHeader.addEventListener('click', (e) => {
            // Prevent toggle if clicking on a button
            if (e.target.closest('button')) return;
            const tag = newHeader.dataset.tag;
            if (!tag) return;
            const col = loadCollapsed();
            if (col.has(tag)) col.delete(tag); else col.add(tag);
            saveCollapsed(col);
            refresh();
        });
    });

    el.querySelectorAll('.rt-page-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const tag = btn.dataset.tag;
            if (!tag || btn.disabled) return;
            if (btn.dataset.page !== undefined) {
                _sectionPages[tag] = Number(btn.dataset.page);
                refresh();
                return;
            }
            const dir = parseInt(btn.dataset.dir);
            const curBlocks = parseMemoBlocks(memo);
            const items = blockToItems(tag, curBlocks[tag] ?? '');

            const renderType = readSectionRenderType(tag);
            const localPageSize = getPageSize(renderType);

            const totalPages = Math.ceil(items.length / localPageSize);
            const cur = _sectionPages[tag] ?? 0;
            _sectionPages[tag] = Math.max(0, Math.min(totalPages - 1, cur + dir));
            refresh();
        });
    });

    const fullViewButtons = [...el.querySelectorAll('.rt-fullview-btn')];
    const fullView = fullViewButtons.length ? createFullViewControl() : null;
    fullViewButtons.forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const tag = btn.dataset.tag; if (!tag || btn.disabled) return;
            btn.disabled = true;
            try { await fullView.toggle(tag); if (fullView.isCurrent()) refresh(); }
            catch (error) { if (fullView.isCurrent()) toastr.error(error.message, 'Section view was not saved'); }
            finally { if (btn.isConnected) btn.disabled = false; }
        });
    });

    el.querySelectorAll('.rt-party-compact-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            savePartyCompact(!loadPartyCompact());
            refresh();
        });
    });

    el.querySelectorAll('.rt-combat-compact-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            saveCombatCompact(!loadCombatCompact());
            refresh();
            el.querySelector('.rt-combat-compact-btn')?.focus();
        });
    });

    el.querySelectorAll('.rt-char-to-persona-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (btn.disabled) return;
            const prev = btn.dataset.idleLabel || btn.textContent.trim() || 'Create PC Card';
            btn.dataset.idleLabel = prev;
            btn.disabled = true;
            btn.textContent = 'Creating…';
            try {
                await createPlayerCardFromTracker();
            } catch (error) {
                if (btn.isConnected) toastr.error(error.message, 'Player Card was not created');
            } finally {
                btn.disabled = false;
                btn.textContent = prev;
            }
        });
    });

    if (!isDetachedContext) {
        el.querySelectorAll('.rt-detach-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const tag = btn.dataset.tag;
                if (!tag) return;
                const detached = loadDetached();
                createDetachedPanel(tag, { refresh });
                detached.add(tag);
                saveDetached(detached);
                refresh();
            });
        });

        el.querySelectorAll('.rt-reattach-btn-inline').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const tag = btn.dataset.tag;
                if (!tag) return;
                const detached = loadDetached();
                detached.delete(tag);
                saveDetached(detached);
                const panel = document.getElementById(`rt-detached-panel-${tag}`);
                if (panel) panel.remove();
                refresh();
            });
        });
    }

    el.querySelectorAll('.rt-category-settings-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleCategorySettings(btn.dataset.tag, btn);
        });
    });

    // ── Tab Mode: tab strip, vitals-strip jump, swipe ──
    //
    // Deliberately NOT touching scrollTop anywhere here. Any programmatic scroll on tab
    // switch (even a "helpful" one) reads as a jarring auto-scroll/bounce, forcing the
    // user to re-locate the content with their eyes every time. Instead, the scrollable
    // area is padded (see .rt-tabmode-wrap / .rt-tabmode-content in style.css) with
    // enough extra room below the content that the browser practically never needs to
    // clamp scrollTop when a shorter tab is selected — so whatever position the user
    // parked the viewport at stays exactly where it is across tab switches.
    el.querySelectorAll('.rt-tab-btn[data-tag]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const tag = btn.dataset.tag;
            if (!tag) return;
            saveActiveTab(tag);
            refresh();
        });
    });

    el.querySelectorAll('.rt-vitals-member[data-jump-tag]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const tag = btn.dataset.jumpTag;
            if (!tag) return;
            saveActiveTab(tag);
            refresh();
        });
    });

    // Benched Party camp-roster chips: click toggles that one member's inline expand
    // (full stat card accordion) — independent of the panel-level collapse above.
    el.querySelectorAll('.rt-benched-chip[data-benched-toggle]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const name = btn.dataset.benchedToggle;
            if (!name) return;
            const expanded = loadBenchedExpanded();
            if (expanded.has(name)) expanded.delete(name); else expanded.add(name);
            saveBenchedExpanded(expanded);
            refresh();
        });
    });

    // Swipe left/right on the active tab's content pane to move to the adjacent tab (touch devices)
    const tabModeWrap = el.querySelector('.rt-tabmode-wrap');
    const tabModeContent = el.querySelector('.rt-tabmode-content');
    if (tabModeWrap && tabModeContent) {
        const tabOrder = (tabModeWrap.dataset.tabOrder || '').split(',').filter(Boolean);
        let touchStartX = 0, touchStartY = 0;
        tabModeContent.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return;
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
        }, { passive: true });
        tabModeContent.addEventListener('touchend', (e) => {
            if (!tabOrder.length) return;
            const touch = e.changedTouches[0];
            const dx = touch.clientX - touchStartX;
            const dy = touch.clientY - touchStartY;
            // Require a mostly-horizontal swipe of at least 50px to avoid hijacking vertical scrolling
            if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
            const activeTag = tabModeContent.dataset.activeTag;
            const idx = tabOrder.indexOf(activeTag);
            if (idx === -1) return;
            const nextIdx = dx < 0 ? Math.min(tabOrder.length - 1, idx + 1) : Math.max(0, idx - 1);
            if (nextIdx === idx) return;
            saveActiveTab(tabOrder[nextIdx]);
            refresh();
        }, { passive: true });
    }

    // Add toggle behavior for Unit Pills (Traits/Abilities)
    el.querySelectorAll('.rt-unit-pill').forEach(unit => {
        unit.addEventListener('click', (e) => {
            e.stopPropagation();
            // Toggle active class to show/hide description
            const wasActive = unit.classList.contains('active');
            // Close others first for a clean experience
            el.querySelectorAll('.rt-unit-pill.active').forEach(u => u.classList.remove('active'));
            if (!wasActive) unit.classList.add('active');
        });
    });

    // Global deselect when clicking anything else
    if (pillDeselectDocument !== document) {
        pillDeselectDocument?.removeEventListener('click', deselectPills);
        document.addEventListener('click', deselectPills);
        pillDeselectDocument = document;
    }

    // ── Portrait drag-drop and click handlers ─────────────────────────────────
    el.querySelectorAll('.rt-entity-portrait-container').forEach(container => {
        const entityName = container.closest('.rt-entity-container')?.dataset?.entityName || '';
        if (!entityName) return;
        const owner = container.closest('.rt-entity-container');
        const actorId = owner?.dataset.actorId;
        const kind = owner?.dataset.visualKind;
        const capture = () => {
            const selector = actorId ? { kind: 'actor', actorId }
                : kind === 'player' ? { kind: 'player' }
                    : { kind: 'character', label: entityName };
            return capturePortraitReferenceEditor(entityName, selector);
        };

        const localApply = async (editor, src) => {
            await editor.apply(src);
            refresh();
            void refreshCampaignRecordsView().catch(() => { });
        };

        container.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            container.classList.add('dragover');
        });

        container.addEventListener('dragleave', (e) => {
            e.stopPropagation();
            container.classList.remove('dragover');
        });

        container.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            container.classList.remove('dragover');
            const file = e.dataTransfer?.files?.[0];
            if (file && file.type.startsWith('image/')) {
                try {
                    const editor = capture();
                    const dataUrl = await fileToDataUrl(file);
                    const cropped = await callGenericPopup(
                        'Set the crop position of the portrait',
                        POPUP_TYPE.CROP,
                        '',
                        { cropImage: dataUrl, cropAspect: 1 }
                    );
                    if (cropped) {
                        await localApply(editor, cropped);
                    }
                } catch (err) {
                    console.error(err);
                    toastr['warning']('Portrait was not saved: ' + err.message, 'Multihog');
                }
                return;
            }
            const url = e.dataTransfer?.getData('text/plain')?.trim();
            if (url && /^https?:\/\//i.test(url)) {
                try { await localApply(capture(), url); }
                catch (error) { toastr['error']('Portrait was not saved: ' + error.message, 'Multihog'); }
            } else {
                toastr['warning']('Drop an image file or drag an image URL from a browser.', 'RPG Tracker');
            }
        });

        container.addEventListener('click', async (e) => {
            e.stopPropagation();
            try {
                await showPortraitSettingsMenu(entityName, refresh, null, { actorId, kind });
            } catch (error) { toastr['error'](error.message, 'Multihog'); }
        });

    });
}
