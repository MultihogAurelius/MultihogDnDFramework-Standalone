import { latestRunningActivity } from './generation-activity.js';
import { multihogFetchJson } from './api-fetch.js';
import { generateUuid } from './uuid.js';
import { COMBAT_BATCH_SIZE, MAX_COMBAT_BATCH_SIZE } from './combat-settings.js';
import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { getActiveDatabaseCampaignId } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { isCombatMemoActive } from './combat-state.js';
import { getSharedCombatSliceGate } from './combat-slice-gate.js';

const BANNER_ID = 'rt-combat-init-banner';
const TERMINAL_RUN_STATUSES = new Set(['finalized', 'failed', 'aborted', 'barrier_failed']);
const menuCleanups = new WeakMap();
const streamSyncStates = new WeakMap();
const lastCombatRunByChat = new Map();
let registeredReloadChat = null;
let registeredVisibleLengthReader = null;

function parseCombatRoundFromMemo(memo) {
    if (!isCombatMemoActive(memo)) return { active: false, round: null };
    const body = String(memo || '').match(/\[COMBAT\]([\s\S]*?)\[\/COMBAT\]/i)?.[1] || '';
    const roundMatch = body.match(/\bRound\s*[:#]?\s*(\d+)\b/i);
    return { active: true, round: roundMatch ? Number(roundMatch[1]) : null };
}

function writeBannerAttribute(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

function ensureBannerElement(root, doc) {
    let banner = root.querySelector?.(`#${BANNER_ID}`) || null;
    if (banner) return banner;
    banner = doc.createElement('div');
    banner.id = BANNER_ID;
    banner.className = 'rt-combat-init-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-busy', 'true');

    const spinner = doc.createElement('span');
    spinner.className = 'rt-combat-init-spinner';
    const icon = doc.createElement('i');
    icon.className = 'fa-solid fa-spinner fa-spin';
    icon.setAttribute('aria-hidden', 'true');
    spinner.appendChild(icon);

    const label = doc.createElement('span');
    label.className = 'rt-combat-init-text';

    banner.append(spinner, label);
    const sendForm = root.querySelector?.('#send_form');
    if (sendForm?.parentElement) {
        const chat = root.querySelector?.('#chat');
        const wasNearBottom = Boolean(chat && !chat.classList?.contains?.('rt-story')
            && Number.isFinite(chat.scrollHeight) && Number.isFinite(chat.clientHeight) && Number.isFinite(chat.scrollTop)
            && (chat.scrollHeight - chat.clientHeight - chat.scrollTop) < 20);
        sendForm.parentElement.insertBefore(banner, sendForm);
        if (wasNearBottom) {
            chat.scrollTop = chat.scrollHeight;
        }
    } else {
        (root.body || root).appendChild(banner);
    }
    return banner;
}

function renderIdleCombatBanner(root, {
    chatId,
    memo,
    run = null,
    control = sendControl,
    retryCombat = sendRetryCombat,
    confirmRetry = defaultConfirmRetryCombat,
    reviewRewind = defaultReviewRewindConflicts,
    reloadChat = defaultReloadChat,
    readChatIdentity = getChatIdentity,
    persistManual = defaultPersistManual,
    getCombatManual,
} = {}) {
    const parsed = parseCombatRoundFromMemo(memo);
    if (!parsed.active || !chatId) {
        clearCombatInitBanner(root);
        return null;
    }
    const doc = root.ownerDocument || root;
    detachStreamListener(doc);
    const remembered = run?.id ? run : (lastCombatRunByChat.get(chatId) || null);
    const syntheticRun = remembered || { id: '', chatId, chatRevision: 0, loadToken: '' };
    const banner = ensureBannerElement(root, doc);
    writeBannerAttribute(banner, 'data-combat-idle', 'true');
    writeBannerAttribute(banner, 'data-chat-id', chatId);
    if (syntheticRun.id) writeBannerAttribute(banner, 'data-run-id', syntheticRun.id);
    else if (banner.getAttribute('data-run-id') !== null) banner.removeAttribute?.('data-run-id');
    writeBannerAttribute(banner, 'aria-busy', 'false');
    const spinner = banner.querySelector('.rt-combat-init-spinner');
    if (spinner && spinner.hidden !== true) spinner.hidden = true;

    const idleOptions = {
        control, retryCombat, confirmRetry, reviewRewind, reloadChat, readChatIdentity,
        persistManual, getCombatManual, idle: true,
    };
    syncControls(doc, banner, syntheticRun, null, false, false, false, null, control, idleOptions);
    const retryBtn = banner.querySelector?.('.rt-batch-retry-combat');
    if (retryBtn && retryBtn.disabled !== !syntheticRun.id) retryBtn.disabled = !syntheticRun.id;
    const moreWrap = banner.querySelector?.('.rt-batch-more-wrap');
    if (moreWrap && moreWrap.hidden !== !syntheticRun.id) moreWrap.hidden = !syntheticRun.id;
    syncWaitingState(doc, false);

    const textNode = banner.querySelector?.('.rt-combat-init-text');
    if (textNode) {
        const label = parsed.round
            ? `⚔ Round ${parsed.round} — Player’s turn`
            : '⚔ Combat active — Player’s turn';
        if (textNode.textContent !== label) textNode.textContent = label;
    }
    return banner;
}

export function registerCombatRetryReloadHandler(handler) {
    registeredReloadChat = typeof handler === 'function' ? handler : null;
    return () => {
        if (registeredReloadChat === handler) registeredReloadChat = null;
    };
}

export function registerCombatVisibleLengthReader(reader) {
    registeredVisibleLengthReader = typeof reader === 'function' ? reader : null;
    return () => {
        if (registeredVisibleLengthReader === reader) registeredVisibleLengthReader = null;
    };
}

async function defaultPersistManual(chatId, manual) {
    const { commitNativeConfigurationValues } = await import('./native-agent-configuration.js');
    await commitNativeConfigurationValues('campaign-config', { combatManual: Boolean(manual) }, { chatId });
}

function sendControl(run, action) {
    return multihogFetchJson('/api/generation/' + encodeURIComponent(run.id) + '/combat-batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, expectedRevision: run.chatRevision, mutationId: generateUuid(),
            count: run.draft?.payload?.combatProgress?.count ?? 0 }),
    });
}

function sendRetryCombat(run, { chatId, expectedRevision, loadToken, keepRewindConflicts } = {}) {
    return multihogFetchJson('/api/generation/' + encodeURIComponent(run.id) + '/retry-combat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chatId: chatId || run.chatId,
            expectedRevision: expectedRevision ?? run.chatRevision,
            loadToken: loadToken || run.loadToken,
            mutationId: generateUuid(),
            ...(keepRewindConflicts ? { keepRewindConflicts } : {}),
        }),
    });
}

async function defaultConfirmRetryCombat() {
    const text = 'Rewind to Round 1 of the current combat (the player’s first CYOA choices) and discard all later turns in this combat?';
    const popup = globalThis.Popup?.show?.confirm;
    if (typeof popup === 'function') {
        const result = await popup('Retry Combat', text, { okButton: 'Retry Combat', cancelButton: 'Cancel' });
        return Boolean(result);
    }
    if (typeof globalThis.confirm === 'function') return Boolean(globalThis.confirm(text));
    return false;
}

async function defaultReviewRewindConflicts(fields = []) {
    const list = fields.join(', ');
    const text = `Some campaign data changed since those turns (${list}). Keep those conflicting values and still rewind to Round 1?`;
    const popup = globalThis.Popup?.show?.confirm;
    if (typeof popup === 'function') {
        const result = await popup('Keep conflicting campaign data?', text, { okButton: 'Retry Combat', cancelButton: 'Cancel' });
        return Boolean(result);
    }
    if (typeof globalThis.confirm === 'function') return Boolean(globalThis.confirm(text));
    return false;
}

function defaultReloadChat() {
    return registeredReloadChat?.();
}

function detachMenuListeners(doc) {
    if (!doc) return;
    const cleanup = menuCleanups.get(doc);
    if (cleanup) {
        cleanup();
        menuCleanups.delete(doc);
    }
}

function setMenuOpen(more, menu, open) {
    if (!more || !menu) return;
    menu.hidden = !open;
    more.setAttribute('aria-expanded', String(Boolean(open)));
}

function syncControls(doc, banner, run, job, waiting, serverWaiting, localWaiting, view, control, actions = {}) {
    const initialSize = view?.batchSize ?? run.draft?.payload?.combatProgress?.batchSize ?? COMBAT_BATCH_SIZE;
    let group = banner.querySelector('.rt-batch-controls');
    if (!group) {
        group = doc.createElement('div');
        group.className = 'rt-batch-controls';
        const label = doc.createElement('label');
        label.className = 'rt-batch-size-label';
        label.textContent = 'Actors per output/turn';
        const input = doc.createElement('input');
        input.className = 'text_pole rt-batch-size';
        input.type = 'number';
        input.min = '1';
        input.max = String(MAX_COMBAT_BATCH_SIZE);
        input.step = '1';
        input.title = '1 = Turn by turn. Higher values set NPCs per batch for future turns. Shared with Game Settings.';
        label.appendChild(input);
        group.appendChild(label);
        for (const name of ['mode', 'next']) {
            const button = doc.createElement('button');
            button.type = 'button';
            button.className = 'menu_button rt-batch-' + name;
            if (name === 'mode') button.setAttribute('aria-label', 'Automatically continue combat batches');
            if (name === 'next' && initialSize === 1) banner.appendChild(button);
            else group.appendChild(button);
        }
        const moreWrap = doc.createElement('div');
        moreWrap.className = 'rt-batch-more-wrap';
        const more = doc.createElement('button');
        more.type = 'button';
        more.className = 'menu_button rt-batch-more';
        more.setAttribute('aria-haspopup', 'menu');
        more.setAttribute('aria-expanded', 'false');
        more.setAttribute('aria-label', 'More combat actions');
        more.title = 'More combat actions';
        const chevron = doc.createElement('i');
        chevron.className = 'fa-solid fa-chevron-down';
        chevron.setAttribute('aria-hidden', 'true');
        more.appendChild(chevron);
        const menu = doc.createElement('div');
        menu.className = 'rt-batch-more-menu';
        menu.setAttribute('role', 'menu');
        menu.hidden = true;
        const retryCombat = doc.createElement('button');
        retryCombat.type = 'button';
        retryCombat.className = 'menu_button rt-batch-retry-combat';
        retryCombat.setAttribute('role', 'menuitem');
        const retryIcon = doc.createElement('i');
        retryIcon.className = 'fa-solid fa-rotate-left';
        retryIcon.setAttribute('aria-hidden', 'true');
        const retryText = doc.createElement('span');
        retryText.textContent = 'Retry Combat';
        retryCombat.append(retryIcon, retryText);
        menu.appendChild(retryCombat);
        moreWrap.append(more, menu);
        group.appendChild(moreWrap);
        banner.appendChild(group);

        detachMenuListeners(doc);
        const onDocClick = event => {
            if (menu.hidden) return;
            if (moreWrap.contains?.(event?.target)) return;
            setMenuOpen(more, menu, false);
        };
        const onDocKeyDown = event => {
            if (menu.hidden || event?.key !== 'Escape') return;
            setMenuOpen(more, menu, false);
            more.focus?.();
        };
        doc.addEventListener?.('click', onDocClick);
        doc.addEventListener?.('keydown', onDocKeyDown);
        menuCleanups.set(doc, () => {
            doc.removeEventListener?.('click', onDocClick);
            doc.removeEventListener?.('keydown', onDocKeyDown);
        });
    }
    const mode = group.querySelector('.rt-batch-mode');
    const size = group.querySelector('.rt-batch-size');
    const more = group.querySelector('.rt-batch-more');
    const menu = group.querySelector('.rt-batch-more-menu');
    const retryCombatBtn = group.querySelector('.rt-batch-retry-combat');
    const setting = doc.querySelector('#rpg_combat_batch_size');
    const activeSize = view?.batchSize ?? run.draft?.payload?.combatProgress?.batchSize ?? COMBAT_BATCH_SIZE;
    const sizeValue = setting?.value || String(activeSize);
    if (doc.activeElement !== size && !size.disabled && size.value !== sizeValue) size.value = sizeValue;
    size.onchange = async () => {
        if (!size.reportValidity() || !size.value) {
            size.value = setting?.value || String(activeSize);
            return;
        }
        size.disabled = true;
        try {
            const { commitNativeConfigurationValues } = await import('./native-agent-configuration.js');
            await commitNativeConfigurationValues('global-config', { combatBatchSize: Number(size.value) }, { chatId: run.chatId });
        } catch (error) {
            size.value = setting?.value || String(activeSize);
            globalThis.toastr?.error(error.message || 'Could not save combat batch size.');
        } finally {
            size.disabled = false;
        }
    };
    const next = banner.querySelector('.rt-batch-next');
    const savedManual = actions.getCombatManual?.(run.chatId);
    const hasLocalOverride = view?.manualOverride != null;
    const manual = hasLocalOverride ? Boolean(view.manual) : typeof savedManual === 'boolean'
        ? savedManual
        : view?.active ? Boolean(view.manual) : Boolean(job?.payload?.combatManual);
    if (view?.active && !hasLocalOverride && typeof savedManual === 'boolean' && view.manual !== savedManual) {
        actions.sliceGate?.setManual?.(savedManual, { visibleLength: actions.getVisibleLength?.() ?? 0 });
    }
    const modeLabel = manual ? 'Manual' : 'Auto';
    if (mode.textContent !== modeLabel) mode.textContent = modeLabel;
    writeBannerAttribute(mode, 'aria-pressed', String(!manual));
    const modeTitle = (manual ? 'Resume automatic batches' : 'Pause after the current batch') + '. Saved for this chat.';
    if (mode.title !== modeTitle) mode.title = modeTitle;
    const nextLabel = activeSize === 1 ? 'Next Actor' : 'Next batch';
    if (next.textContent !== nextLabel) next.textContent = nextLabel;
    if (next.hidden !== !waiting) next.hidden = !waiting;
    const setBusy = busy => {
        mode.disabled = next.disabled = busy;
        if (more) more.disabled = busy;
        if (retryCombatBtn) retryCombatBtn.disabled = busy;
    };
    const submit = async action => {
        if (mode.disabled) return;
        if (action === 'next' && typeof globalThis.CustomEvent === 'function') {
            doc.dispatchEvent?.(new globalThis.CustomEvent('rt_combat_next_slice'));
        }
        setBusy(true);
        try {
            await control(run, action);
        } catch (error) {
            globalThis.toastr?.error(error.message || 'Could not change combat mode.');
        } finally {
            setBusy(false);
        }
    };
    const {
        sliceGate = null,
        getVisibleLength = registeredVisibleLengthReader,
        persistManual = defaultPersistManual,
    } = actions;
    mode.onclick = async () => {
        if (mode.disabled) return;
        const action = manual ? 'auto' : 'manual';
        if (actions.idle) {
            setBusy(true);
            try {
                await persistManual(run.chatId, action !== 'auto');
                mode.textContent = action === 'auto' ? 'Auto' : 'Manual';
                mode.setAttribute('aria-pressed', String(action === 'auto'));
            } catch (error) {
                globalThis.toastr?.error(error.message || 'Could not save combat mode.');
            } finally {
                setBusy(false);
            }
            return;
        }
        const progress = run.draft?.payload?.combatProgress;
        if (view?.active) {
            sliceGate?.setManual?.(action !== 'auto', { visibleLength: getVisibleLength?.() ?? 0 });
            if (progress && !progress.done && !run.selectedVariantId) {
                try {
                    await control(run, action);
                } catch (error) {
                    globalThis.toastr?.error(error.message || 'Could not change combat mode.');
                }
            } else {
                try {
                    await persistManual(run.chatId, action !== 'auto');
                } catch (error) {
                    globalThis.toastr?.error(error.message || 'Could not save combat mode.');
                }
            }
            return;
        }
        await submit(action);
    };
    next.onclick = () => {
        if (localWaiting && !serverWaiting) {
            if (next.disabled) return;
            if (typeof globalThis.CustomEvent === 'function') {
                doc.dispatchEvent?.(new globalThis.CustomEvent('rt_combat_next_slice'));
            }
            sliceGate?.advanceSlice?.();
            return;
        }
        void submit('next');
    };
    if (more && menu) {
        more.onclick = event => {
            event?.stopPropagation?.();
            setMenuOpen(more, menu, menu.hidden);
        };
    }
    if (retryCombatBtn) {
        const {
            retryCombat = sendRetryCombat,
            confirmRetry = defaultConfirmRetryCombat,
            reviewRewind = defaultReviewRewindConflicts,
            reloadChat = defaultReloadChat,
            readChatIdentity = getChatIdentity,
        } = actions;
        retryCombatBtn.onclick = async () => {
            if (retryCombatBtn.disabled) return;
            setMenuOpen(more, menu, false);
            const signal = getChatViewSignal();
            if (!await confirmRetry(run) || signal.aborted) return;
            const identity = readChatIdentity?.() || {};
            if (identity.chatId && identity.chatId !== run.chatId) return;
            const params = {
                chatId: identity.chatId || run.chatId,
                expectedRevision: identity.state === 'loaded' && Number.isInteger(identity.revision)
                    ? identity.revision : run.chatRevision,
                loadToken: identity.state === 'loaded' && identity.loadToken ? identity.loadToken : run.loadToken,
            };
            setBusy(true);
            try {
                try {
                    await retryCombat(run, params);
                } catch (error) {
                    const { token, fields } = error?.details || {};
                    if (error?.status === 409 && error?.code === 'CHAT_REWIND_CONFLICT' && token && fields?.length) {
                        if (signal.aborted || !await reviewRewind(fields) || signal.aborted) return;
                        await retryCombat(run, { ...params, keepRewindConflicts: token });
                    } else {
                        throw error;
                    }
                }
                if (signal.aborted) return;
                sliceGate?.reset?.();
                clearCombatInitBanner(doc);
                await reloadChat?.();
                globalThis.toastr?.success?.('Rewound to Round 1 of combat.');
            } catch (error) {
                globalThis.toastr?.error?.(error.message || 'Could not retry combat.');
            } finally {
                setBusy(false);
            }
        };
    }
}

function syncWaitingState(doc, waiting, buttonLabel = '') {
    const rootEl = doc?.documentElement;
    if (!rootEl?.classList) return;
    const wasWaiting = rootEl.classList.contains('rt-combat-waiting');
    const prevLabel = rootEl.dataset?.combatNextLabel || '';
    rootEl.classList.toggle('rt-combat-waiting', Boolean(waiting));
    if (rootEl.dataset) {
        if (waiting && buttonLabel && prevLabel !== buttonLabel) rootEl.dataset.combatNextLabel = buttonLabel;
        else if (!waiting && prevLabel) delete rootEl.dataset.combatNextLabel;
    }
    if (wasWaiting !== Boolean(waiting) || prevLabel !== (waiting ? buttonLabel : '')) {
        if (typeof globalThis.CustomEvent === 'function') {
            doc.dispatchEvent?.(new globalThis.CustomEvent('rt_composer_placeholder_sync'));
        }
    }
}

function detachStreamListener(doc) {
    if (!doc) return;
    const state = streamSyncStates.get(doc);
    if (state) {
        doc.removeEventListener?.('rt_smooth_streaming_sync', state.listener);
        streamSyncStates.delete(doc);
    }
}

function attachStreamListener(doc, run, options) {
    if (!doc) return;
    const existing = streamSyncStates.get(doc);
    if (existing) {
        existing.run = run;
        existing.options = options;
        return;
    }
    const state = {
        run,
        options,
        listener() {
            syncCombatInitBannerFromRun(state.run, doc, state.options);
        },
    };
    doc.addEventListener?.('rt_smooth_streaming_sync', state.listener);
    streamSyncStates.set(doc, state);
}

/** Remove the Combat Initialization progress banner above the chat composer if present. */
export function clearCombatInitBanner(root = globalThis.document) {
    const doc = root?.ownerDocument || root;
    detachMenuListeners(doc);
    detachStreamListener(doc);
    root?.querySelector?.(`#${BANNER_ID}`)?.remove?.();
    syncWaitingState(doc, false);
}

/**
 * Keep the red combat banner visible between turns (player/pilot turn) while
 * `[COMBAT]` is active in the tracker memo, and clear an idle banner as soon
 * as combat ends. Leaves any actively-streaming/waiting run banner untouched.
 */
export function syncActiveCombatBanner(root = globalThis.document, {
    chatId = getActiveDatabaseCampaignId(),
    getTrackerMemo,
    getCombatManual,
    persistManual = defaultPersistManual,
} = {}) {
    if (!root) return null;
    const activeChatId = String(chatId || '');
    const existing = root.querySelector?.(`#${BANNER_ID}`) || null;
    const existingIdle = existing?.getAttribute?.('data-combat-idle') === 'true';
    if (!activeChatId) {
        if (existingIdle) clearCombatInitBanner(root);
        return null;
    }
    const memo = typeof getTrackerMemo === 'function' ? getTrackerMemo(activeChatId) : '';
    if (!isCombatMemoActive(memo)) {
        lastCombatRunByChat.delete(activeChatId);
        if (existingIdle) clearCombatInitBanner(root);
        return null;
    }
    // Never clobber an active generation / combat-batch banner.
    if (existing && !existingIdle) return existing;
    return renderIdleCombatBanner(root, {
        chatId: activeChatId,
        memo,
        getCombatManual,
        persistManual,
    });
}

/**
 * Render or clear the Combat Initialization banner above `#send_form` based on
 * the live server generation run snapshot. Styled to match `#rt-pending-levelup-banner`.
 */
export function syncCombatInitBannerFromRun(run, root = globalThis.document, {
    getActiveChatId = getActiveDatabaseCampaignId,
    control = sendControl,
    retryCombat = sendRetryCombat,
    confirmRetry = defaultConfirmRetryCombat,
    reviewRewind = defaultReviewRewindConflicts,
    reloadChat = defaultReloadChat,
    readChatIdentity = getChatIdentity,
    sliceGate = getSharedCombatSliceGate(),
    getVisibleLength = registeredVisibleLengthReader,
    persistManual = defaultPersistManual,
    getCombatManual,
    getTrackerMemo,
} = {}) {
    if (!root || !run?.id || !run?.chatId || ['manual', 'rebuild'].includes(run.mode)) return null;

    const activeChatId = String(getActiveChatId() || '');
    if (activeChatId && run.chatId !== activeChatId) return null;

    const view = sliceGate?.getView?.(run.id) || null;
    const activity = latestRunningActivity(run);
    const progress = run.draft?.payload?.combatProgress;
    const hasActivity = activity?.source === 'combat-initializer' && activity.type === 'progress';
    let banner = root.querySelector?.(`#${BANNER_ID}`) || null;
    if (!progress && !hasActivity && !view?.active && !banner && !TERMINAL_RUN_STATUSES.has(run.status)) return null;

    const memo = typeof getTrackerMemo === 'function' ? getTrackerMemo(run.chatId) : '';
    const combatActiveInMemo = isCombatMemoActive(memo);
    if (combatActiveInMemo) {
        lastCombatRunByChat.set(run.chatId, {
            id: run.id,
            chatId: run.chatId,
            chatRevision: run.chatRevision,
            loadToken: run.loadToken,
        });
    }

    const keepForGate = Boolean(view?.active && (view.waitingForNext || view.holdFinalCommit || (view.isFinalSlice && !view.finalReleased)));

    if (TERMINAL_RUN_STATUSES.has(run.status) && !keepForGate) {
        if (combatActiveInMemo) {
            return renderIdleCombatBanner(root, {
                chatId: run.chatId,
                memo,
                run,
                control, retryCombat, confirmRetry, reviewRewind, reloadChat, readChatIdentity,
                persistManual, getCombatManual,
            });
        }
        clearCombatInitBanner(root);
        return null;
    }

    const job = run.jobs?.find(item => item.kind === 'narrator');
    const doc = root.ownerDocument || root;
    const streamActive = Boolean(doc?.documentElement?.classList?.contains?.('rt-smooth-streaming'));
    const serverWaiting = Boolean(progress && job?.status === 'awaiting_client_tool' && job.payload?.combatWaiting);
    const localWaiting = Boolean(view?.active && view.waitingForNext);
    const waiting = (serverWaiting || localWaiting) && !streamActive;
    // Resuming queues the narrator before the next actor's activity arrives.
    const advancing = progress && !progress.done && ['queued', 'running', 'waiting_retry', 'awaiting_client_tool'].includes(job?.status)
        && banner?.getAttribute('data-run-id') === run.id;
    const gateActive = Boolean(view?.active && !view.finalReleased);
    if (!serverWaiting && !localWaiting && !hasActivity && !advancing && !gateActive) {
        if (combatActiveInMemo) {
            return renderIdleCombatBanner(root, {
                chatId: run.chatId,
                memo,
                run,
                control, retryCombat, confirmRetry, reviewRewind, reloadChat, readChatIdentity,
                persistManual, getCombatManual,
            });
        }
        clearCombatInitBanner(root);
        return null;
    }

    const options = {
        getActiveChatId, control, retryCombat, confirmRetry, reviewRewind, reloadChat, readChatIdentity, getCombatManual,
        getTrackerMemo, sliceGate, getVisibleLength, persistManual,
    };
    attachStreamListener(doc, run, options);
    banner = ensureBannerElement(root, doc);
    if (banner.getAttribute('data-combat-idle') !== null) banner.removeAttribute?.('data-combat-idle');
    writeBannerAttribute(banner, 'data-chat-id', run.chatId);
    const moreWrap = banner.querySelector?.('.rt-batch-more-wrap');
    if (moreWrap && moreWrap.hidden !== false) moreWrap.hidden = false;

    writeBannerAttribute(banner, 'data-run-id', run.id);
    writeBannerAttribute(banner, 'aria-busy', String(!waiting));
    const spinner = banner.querySelector('.rt-combat-init-spinner');
    if (spinner.hidden !== waiting) spinner.hidden = waiting;
    if ((progress && !progress.done && job) || gateActive) {
        syncControls(doc, banner, run, job, waiting, serverWaiting, localWaiting, view, control, options);
    } else {
        detachMenuListeners(doc);
        banner.querySelector('.rt-batch-next')?.remove();
        banner.querySelector('.rt-batch-controls')?.remove();
    }
    const nextButton = banner.querySelector?.('.rt-batch-next');
    syncWaitingState(doc, Boolean(waiting && nextButton && !nextButton.hidden), nextButton?.textContent || 'Next Actor');
    if (!waiting && !hasActivity && !gateActive) return banner;
    const textNode = banner.querySelector?.('.rt-combat-init-text');
    if (textNode) {
        const latest = run.activity?.at(-1);
        const activeSize = view?.batchSize ?? progress?.batchSize ?? COMBAT_BATCH_SIZE;
        let label;
        if (view?.active) {
            label = waiting
                ? (activeSize === 1
                    ? '⚔ ' + (view.bannerLabel || 'Action complete')
                    : `⚔ Batch ${view.revealedIndex + 1} complete`)
                : '⚔ ' + (view.bannerLabel || (latest?.stage === 'combat-batch' && activity?.content) || 'Resolving combat…');
        } else {
            label = waiting && activeSize === 1
                ? '⚔ ' + (latest?.stage === 'combat-batch' && latest.detail || 'Action complete')
                : waiting ? `⚔ Batch ${progress.count} complete`
                    : latest?.stage === 'combat-batch' ? `⚔ ${activity.content}` : `⚔ Combat Initializing — ${activity.content}`;
        }
        if (activeSize > 1) label += ` · ${activeSize} NPCs max this turn`;
        if (textNode.textContent !== label) textNode.textContent = label;
    }

    return banner;
}
