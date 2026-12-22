import { getChatIdentity } from '../chat-state-client.js';
import { readStateComponent } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { isLevelUpDeferred, nextQueuedLevelUps } from './level-up-deferral.js';
import { deferQueuedLevelUp, dismissPendingLevelUp, runLevelUpAgent } from './level-up-agent.js';
import {
    setLevelUpWorkingState,
    clearLevelUpWorkingState,
    getLevelUpWorkingState,
    isLevelUpWorking,
    canAbortLevelUpAgent,
    abortLevelUpAgent,
} from './level-up-working-state.js';

export {
    setLevelUpWorkingState,
    clearLevelUpWorkingState,
    getLevelUpWorkingState,
    isLevelUpWorking,
};

/**
 * Render or clear the Level-Up banner above the chat composer.
 * Displays immediately when the Level-Up trigger fires, while applying choices,
 * and while awaiting a player choice for a pending ASI/Feat milestone.
 */
export function syncPendingLevelUpBanner(root = globalThis.document, {
    read = readStateComponent,
    identity = getChatIdentity,
    dismiss = dismissPendingLevelUp,
    defer = deferQueuedLevelUp,
    abort = abortLevelUpAgent,
    report = (error) => globalThis.toastr?.error(error.message || 'Could not update pending level-up.', 'Level-Up Agent'),
} = {}) {
    if (!root) return null;
    const current = identity();
    const existing = root.querySelector('#rt-pending-levelup-banner');

    if (current.state !== 'loaded' || !current.chatId) {
        existing?.remove();
        return null;
    }

    const working = getLevelUpWorkingState(current.chatId);
    const tracker = working ? null : read('tracker', { chatId: current.chatId, fields: ['pendingLevelUp', 'progressionQueue'] });
    const pending = tracker?.value?.pendingLevelUp;
    const queued = nextQueuedLevelUps(tracker?.value?.progressionQueue)
        .find(item => !isLevelUpDeferred(current.chatId, item));
    const hasPending = Boolean(pending && Number.isInteger(pending.targetLevel));

    if ((!working && !hasPending && !queued)
        || read('campaign-config', { chatId: current.chatId, fields: ['modules'] })?.value?.modules?.xp === false) {
        existing?.remove();
        return null;
    }

    const doc = root.ownerDocument || root;
    let banner = existing;
    if (!banner) {
        banner = doc.createElement('div');
        banner.id = 'rt-pending-levelup-banner';
        banner.className = 'rt-pending-levelup-banner';
        banner.setAttribute('role', 'status');

        const spinner = doc.createElement('span');
        spinner.className = 'rt-pending-levelup-spinner';
        spinner.hidden = true;
        const icon = doc.createElement('i');
        icon.className = 'fa-solid fa-spinner fa-spin';
        icon.setAttribute('aria-hidden', 'true');
        spinner.appendChild(icon);

        const label = doc.createElement('span');
        label.className = 'rt-pending-levelup-text';

        const dismissBtn = doc.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'menu_button interactable rt-pending-levelup-dismiss';
        dismissBtn.textContent = 'Dismiss';
        dismissBtn.addEventListener('click', async () => {
            dismissBtn.disabled = true;
            const chatId = identity().chatId;
            try {
                const pending = read('tracker', { chatId, fields: ['pendingLevelUp'] }).value.pendingLevelUp;
                if (pending?.actor) {
                    await runLevelUpAgent({ chatId, trigger: pending.actor, regenerate: true });
                } else if (pending) {
                    await dismiss({ chatId });
                }
            } catch (error) {
                report(error);
            } finally {
                syncPendingLevelUpBanner(root, { read, identity, dismiss, report });
            }
        });

        const deferBtn = doc.createElement('button');
        deferBtn.type = 'button';
        deferBtn.className = 'menu_button interactable rt-pending-levelup-defer';
        deferBtn.textContent = 'Dismiss';
        deferBtn.addEventListener('click', async () => {
            deferBtn.disabled = true;
            const chatId = identity().chatId;
            try {
                const currentTracker = read('tracker', { chatId, fields: ['pendingLevelUp', 'progressionQueue'] });
                if (currentTracker.value?.pendingLevelUp) {
                    await dismiss({ chatId });
                } else {
                    const queuedItem = nextQueuedLevelUps(currentTracker.value?.progressionQueue)
                        .find(item => !isLevelUpDeferred(chatId, item));
                    if (queuedItem) {
                        defer({ chatId, actorId: queuedItem.actorId, read, identity });
                    }
                }
            } catch (error) {
                report(error);
            } finally {
                deferBtn.disabled = false;
                syncPendingLevelUpBanner(root, { read, identity, dismiss, defer, report });
            }
        });

        const manager = doc.createElement('button');
        manager.type = 'button';
        manager.className = 'menu_button';
        manager.textContent = 'Progression';
        manager.setAttribute('data-progression', 'current');
        const advance = doc.createElement('button');
        advance.type = 'button';
        advance.className = 'menu_button rt-advance';
        advance.textContent = 'Level up';
        advance.addEventListener('click', async () => {
            const chatId = identity().chatId;
            const currentTracker = read('tracker', { chatId, fields: ['progressionQueue'] });
            try {
                const trigger = nextQueuedLevelUps(currentTracker.value.progressionQueue)
                    .find(item => !isLevelUpDeferred(chatId, item));
                await runLevelUpAgent({ chatId, trigger });
            } catch (error) {
                report(error);
            }
        });
        const stopBtn = doc.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'menu_button interactable rt-pending-levelup-stop';
        stopBtn.textContent = 'Stop';
        stopBtn.hidden = true;
        stopBtn.addEventListener('click', () => {
            stopBtn.disabled = true;
            const chatId = identity().chatId;
            try {
                abort(chatId);
            } catch (error) {
                stopBtn.disabled = false;
                report(error);
            }
        });

        banner.append(spinner, label, manager, stopBtn, advance, dismissBtn, deferBtn);
        const sendForm = root.querySelector('#send_form');
        if (sendForm?.parentElement) {
            sendForm.parentElement.insertBefore(banner, sendForm);
        } else {
            (root.body || root).appendChild(banner);
        }
    }

    const spinnerNode = banner.querySelector('.rt-pending-levelup-spinner');
    const textNode = banner.querySelector('.rt-pending-levelup-text');
    const btn = banner.querySelector('.rt-pending-levelup-dismiss');
    const stopBtn = banner.querySelector('.rt-pending-levelup-stop');

    const advance = banner.querySelector('.rt-advance');
    banner.querySelector('.rt-pending-levelup-defer').hidden = Boolean(working || (!pending?.actor && (!queued || pending)));
    advance.hidden = Boolean(working || pending || !queued);
    advance.textContent = queued?.reverse ? 'Reconcile' : 'Level up';
    if (working) {
        banner.classList.add('is-working');
        banner.setAttribute('aria-busy', 'true');
        if (spinnerNode) spinnerNode.hidden = false;
        if (textNode) {
            const from = Number.isInteger(working.previousLevel) ? `Level ${working.previousLevel} → ` : '';
            const to = Number.isInteger(working.targetLevel) ? `Level ${working.targetLevel}` : 'next level';
            textNode.textContent = working.phase === 'resolving'
                ? `⬆ Level Up (${from}${to}) — Applying your choice…`
                : `⬆ Level Up (${from}${to}) — Level-Up Agent is working…`;
        }
        if (stopBtn) {
            const canStop = Boolean(working.canStop || canAbortLevelUpAgent(current.chatId));
            stopBtn.hidden = !canStop;
            stopBtn.disabled = !canStop;
        }
        if (btn) {
            btn.hidden = true;
            btn.disabled = true;
        }
        return banner;
    }

    if (stopBtn) {
        stopBtn.hidden = true;
        stopBtn.disabled = true;
    }

    banner.classList.remove('is-working');
    banner.removeAttribute('aria-busy');
    if (spinnerNode) spinnerNode.hidden = true;
    if (!pending) {
        textNode.textContent = queued.label + (queued.reverse ? ' · Review lost level ' : ' · Level ') + queued.newLevel;
        btn.hidden = true;
        return banner;
    }
    btn.textContent = pending.actor ? 'Regenerate' : 'Dismiss';
    if (textNode) {
        const from = Number.isInteger(pending.previousLevel) ? `Level ${pending.previousLevel} → ` : '';
        textNode.textContent = `⬆ Level Up Pending (${from}Level ${pending.targetLevel}) — Choose an option below or reply in chat to continue.`;
    }
    if (btn) {
        btn.hidden = false;
        btn.disabled = false;
    }

    return banner;
}
