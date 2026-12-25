import { getChatIdentity } from '../chat-state-client.js';
import { getRequestHeaders } from '../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../popup.js';
import { controlImageJob, getImageStorageStatus, listImageJobs, pruneImageStorage } from './image-generation-client.js';
import { DEFAULT_PRUNE_TARGET_BYTES, formatImageBytes, formatStorageSummary } from './image-quota-prompt.js';

/** An explicit view of durable jobs, including those started before a reload. */
export async function showImageJobs() {
    const identity = getChatIdentity();
    const chatId = identity.state === 'loaded' ? identity.chatId : null;
    const root = document.createElement('div');
    const title = document.createElement('h3');
    title.textContent = 'Image jobs'; root.append(title);
    const note = document.createElement('p');
    note.textContent = 'Images do not block generation. Jobs stay with their original campaign across reloads. Generated PNGs are automatically compressed to WebP; stale unused images are reclaimed when needed.';
    root.append(note);
    const storageRow = document.createElement('div');
    storageRow.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid #8885;margin-bottom:8px;';
    const storageText = document.createElement('span');
    storageText.style.cssText = 'font-size:0.9em;opacity:0.9;';
    storageText.textContent = 'Loading storage usage…';
    const buttonGroup = document.createElement('div');
    buttonGroup.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
    const cleanUnusedBtn = document.createElement('button');
    cleanUnusedBtn.type = 'button';
    cleanUnusedBtn.className = 'menu_button';
    cleanUnusedBtn.style.cssText = 'white-space:nowrap;flex:0 0 auto;width:auto;';
    cleanUnusedBtn.textContent = 'Clean unused images';
    cleanUnusedBtn.disabled = true;
    const pruneOldBtn = document.createElement('button');
    pruneOldBtn.type = 'button';
    pruneOldBtn.className = 'menu_button';
    pruneOldBtn.style.cssText = 'white-space:nowrap;flex:0 0 auto;width:auto;';
    pruneOldBtn.textContent = 'Delete ~1 GB of old images';
    pruneOldBtn.disabled = true;
    buttonGroup.append(cleanUnusedBtn, pruneOldBtn);
    storageRow.append(storageText, buttonGroup);
    root.append(storageRow);
    const status = document.createElement('p'); root.append(status);
    const list = document.createElement('div'); root.append(list);
    let closed = false, busy = false, actionError = '';
    async function refresh() {
        if (closed || busy) return;
        busy = true;
        try {
            const [{ jobs }, storage] = await Promise.all([
                listImageJobs(chatId, { headers: getRequestHeaders() }),
                getImageStorageStatus({ headers: getRequestHeaders() }),
            ]);
            if (closed) return;
            storageText.textContent = `Managed image storage: ${formatStorageSummary(storage)}`;
            cleanUnusedBtn.disabled = !(storage.orphanCount > 0);
            pruneOldBtn.disabled = !(storage.mediaCount > 0);
            list.replaceChildren(); status.textContent = actionError || (jobs.length ? '' : 'No image jobs for this campaign.');
            for (const job of jobs) {
                const row = document.createElement('div');
                row.style.cssText = 'text-align:left;padding:10px;border-bottom:1px solid #8885';
                const label = document.createElement('p');
                const sourceLabel = job.request.source === 'native' ? 'Native' : 'Pollinations';
                label.textContent = `${job.request.target?.subjectId || 'Preview'} [${sourceLabel}] — ${job.status} (attempt ${job.attempts}/4)`;
                row.append(label);
                if (job.error) { const error = document.createElement('p'); error.textContent = job.error.message; row.append(error); }
                if (job.output?.reference) {
                    const link = document.createElement('a'); link.textContent = 'Open generated image';
                    link.href = job.output.reference; link.target = '_blank'; link.rel = 'noopener'; row.append(link);
                }
                const action = job.status === 'failed' && job.retryable !== false ? 'retry'
                    : ['queued', 'running', 'waiting_retry'].includes(job.status) ? 'abort' : null;
                if (action) {
                    const button = document.createElement('button');
                    button.className = 'menu_button';
                    button.style.cssText = 'white-space:nowrap;width:auto;';
                    button.textContent = action === 'retry' ? 'Retry' : 'Cancel';
                    button.addEventListener('click', async () => {
                        button.disabled = true;
                        actionError = '';
                        try { await controlImageJob(job, action, { headers: getRequestHeaders() }); }
                        catch (error) { actionError = error.message; status.textContent = actionError; }
                        finally { button.disabled = false; await refresh(); }
                    });
                    row.append(button);
                }
                list.append(row);
            }
        } catch (error) { if (!closed) status.textContent = error.message; }
        finally { busy = false; }
    }
    cleanUnusedBtn.addEventListener('click', async () => {
        cleanUnusedBtn.disabled = true;
        pruneOldBtn.disabled = true;
        actionError = '';
        try {
            const res = await pruneImageStorage({ targetBytes: null, includeReferenced: false }, { headers: getRequestHeaders() });
            status.textContent = `Removed ${res.deletedCount} unused image${res.deletedCount === 1 ? '' : 's'} (${formatImageBytes(res.freedBytes)} freed).`;
        } catch (error) {
            actionError = error.message;
            status.textContent = actionError;
        } finally {
            await refresh();
        }
    });
    pruneOldBtn.addEventListener('click', async () => {
        const confirmed = await callGenericPopup(
            'Delete up to ~1 GB of the oldest managed images? Unused images are removed first, followed by the oldest saved portraits, locations, or backgrounds (their references are cleared automatically).',
            POPUP_TYPE.CONFIRM,
            '',
            { okButton: 'Delete ~1 GB', cancelButton: 'Cancel' },
        );
        if (!confirmed) return;
        cleanUnusedBtn.disabled = true;
        pruneOldBtn.disabled = true;
        actionError = '';
        try {
            const res = await pruneImageStorage(
                { targetBytes: DEFAULT_PRUNE_TARGET_BYTES, includeReferenced: true },
                { headers: getRequestHeaders() },
            );
            status.textContent = `Removed ${res.deletedCount} image${res.deletedCount === 1 ? '' : 's'} (${formatImageBytes(res.freedBytes)} freed).`;
        } catch (error) {
            actionError = error.message;
            status.textContent = actionError;
        } finally {
            await refresh();
        }
    });
    await refresh();
    const timer = setInterval(() => { void refresh(); }, 2000);
    try { await callGenericPopup(root, POPUP_TYPE.TEXT, '', { wide: true, okButton: 'Close' }); }
    finally { closed = true; clearInterval(timer); }
}
