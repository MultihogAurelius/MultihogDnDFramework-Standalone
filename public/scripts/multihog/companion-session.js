import { getChatIdentity } from '../chat-state-client.js';
import { getActiveCompanionGeneration, getUtilityGeneration, startUtilityGeneration,
    retryUtilityGeneration, abortUtilityGeneration } from './utility-generation-client.js';

const FRAME_MS = 1000 / 60;
const LIVE_REVEAL_MS = 180;
const LIVE_BURST_THRESHOLD = 24;
const DEFINITIVE_CLIENT_REJECTION_CODES = new Set(['LOAD_TOKEN_REQUIRED', 'CHAT_CHANGED', 'REVISION_CONFLICT']);

function isDefinitivePreQueueRejection(error) {
    if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) return true;
    return DEFINITIVE_CLIENT_REJECTION_CODES.has(error?.code);
}

function previewText(value) {
    return typeof value === 'string' ? value : String(value?.content || '');
}

function withPreviewText(base, text) {
    return typeof base === 'string' ? text : { ...base, content: text };
}

function followPreview(runId, onPreview, onDisconnect) {
    if (typeof EventSource !== 'function') return;
    const source = new EventSource(`/api/multihog/utility/${encodeURIComponent(runId)}/preview`);
    let frame = null;
    let target;
    let visible = '';
    let remaining = null;
    let offset = 0;
    let step = 0;

    const schedule = () => {
        if (frame !== null) return;
        frame = requestAnimationFrame(paint);
    };

    const paint = () => {
        frame = null;
        if (remaining) {
            visible += remaining.slice(offset, offset + step).join('');
            offset += step;
            onPreview(withPreviewText(target, visible));
            if (offset < remaining.length) schedule();
            else remaining = null;
            return;
        }
        visible = previewText(target);
        onPreview(target);
    };

    source.addEventListener('companion:preview', event => {
        const next = JSON.parse(event.data);
        target = next;
        const nextText = previewText(next);
        if (!nextText.startsWith(visible)) {
            remaining = null;
            schedule();
            return;
        }
        const delta = Array.from(nextText.slice(visible.length));
        if (!delta.length) {
            if (!remaining) schedule();
            return;
        }
        if (delta.length <= LIVE_BURST_THRESHOLD) {
            remaining = null;
            schedule();
            return;
        }
        remaining = delta;
        offset = 0;
        step = Math.max(1, Math.ceil(delta.length / (LIVE_REVEAL_MS / FRAME_MS)));
        schedule();
    });
    source.onerror = () => {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        remaining = null;
        onDisconnect();
    };
    return () => {
        source.close();
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        remaining = null;
    };
}

/** A detachable viewer only. Closing or navigating never cancels the durable run. */
export function createCompanionSession({ identity = getChatIdentity, discover = getActiveCompanionGeneration,
    read = getUtilityGeneration, start = startUtilityGeneration, retry = retryUtilityGeneration,
    cancel = abortUtilityGeneration, capture, getHistory, refresh, adoptGeneration = async () => {},
    options = () => ({}), view = {}, pollMs = 500, follow = followPreview } = {}) {
    let active = null;
    let preparing = false;
    const owns = session => active === session && (session.temporary
        ? (identity().state === 'unloaded' && !identity().chatId)
        : (identity().state === 'loaded' && identity().chatId === session.chatId));
    function detach() {
        if (active?.timer) clearTimeout(active.timer);
        if (active) stopPreview(active);
        active = null;
    }
    function stopPreview(session) {
        session.stopPreview?.();
        session.stopPreview = null;
        session.preview = undefined;
    }
    function display(session) { if (owns(session)) view.onStatus?.(session.run, session.error, session.preview); }
    async function update(session, run) {
        if (!owns(session)) return;
        if (run?.id === session.run?.id && Number(run?.updatedAt || 0) < Number(session.run?.updatedAt || 0)) return;
        session.run = run; session.error = null;
        if (run && ['succeeded', 'cancelled', 'failed'].includes(run.status)) {
            stopPreview(session);
            await refresh(session.chatId, ...(session.temporary ? [{ stage: 'terminal', temporary: true, run }] : []));
            if (!owns(session)) return;
            if (run.output?.generationRunId) await adoptGeneration(run.output.generationRunId, session.chatId);
        }
        if (!owns(session)) return;
        display(session);
        if (run && ['queued', 'running', 'waiting_retry'].includes(run.status)) {
            if (!session.stopPreview && view.onPreview) {
                session.stopPreview = follow(run.id, content => {
                    if (!owns(session) || session.error) return;
                    session.preview = content;
                    view.onPreview(content);
                }, () => { session.preview = undefined; });
            }
            session.timer = setTimeout(() => { session.timer = null; void poll(session); }, pollMs);
        }
    }
    async function poll(session) {
        if (!owns(session)) return;
        const runId = session.run?.id || session.runId;
        if (!runId) return;
        const version = session.version;
        try {
            const run = await read(runId, options());
            if (session.version === version) await update(session, run);
        } catch (error) { if (owns(session) && session.version === version) { stopPreview(session); session.error = error; display(session); } }
    }
    async function open() {
        detach();
        const chat = identity();
        if (chat.state !== 'loaded') { view.onStatus?.(null, null); return; }
        const session = active = { chatId: chat.chatId, temporary: false, run: null, error: null, runId: null };
        try { await update(session, await discover(chat.chatId, options())); }
        catch (error) { if (owns(session)) { session.error = error; display(session); } }
    }
    async function submit(text) {
        if (preparing || active?.error || active?.run && !['succeeded', 'cancelled'].includes(active.run.status)) {
            throw new Error('Resolve the current Companion run before sending another request.');
        }
        preparing = true;
        detach();
        const initial = identity();
        const temporary = initial.state === 'unloaded' && !initial.chatId;
        const session = active = { chatId: temporary ? '' : initial.chatId, temporary, run: null, error: null, runId: null };
        let request;
        try { request = await (temporary && getHistory ? capture(text, { history: getHistory() }) : capture(text)); }
        catch (error) { if (active === session) active = null; preparing = false; throw error; }
        if (!owns(session)) { preparing = false; return { detached: true }; }
        const chat = identity();
        if (temporary
            ? (chat.state !== 'unloaded' || !!chat.chatId || request.scope !== 'global')
            : (chat.state !== 'loaded' || request.chatId !== chat.chatId)) {
            if (active === session) active = null;
            preparing = false;
            throw new Error('The Companion chat changed before submission.');
        }
        try {
            const queued = await start({ ...request, ...options() });
            // A lost acknowledgement is recovered by discovery, never by a second action.
            if (!owns(session)) return;
            session.runId = queued.runId;
            await refresh(session.chatId, ...(temporary ? [{ stage: 'queued', temporary: true, text: request.intent?.text ?? text, runId: queued.runId }] : []));
            await update(session, await read(queued.runId, options()));
        } catch (error) {
            if (!session.runId && (temporary || isDefinitivePreQueueRejection(error))) {
                if (active === session) active = null;
                view.onStatus?.(null, null);
                if (!temporary && error?.code === 'COMPANION_IN_PROGRESS') void open();
            } else if (owns(session)) {
                session.error = error;
                display(session);
            }
            throw error;
        } finally { preparing = false; }
    }
    async function act(action) {
        const session = active;
        if (!session || !owns(session)) return;
        if (action === 'reconnect') {
            if (session.temporary && (session.run?.id || session.runId)) {
                session.version = (session.version || 0) + 1;
                return poll(session);
            }
            return open();
        }
        if (!session.run || session.acting) return;
        session.acting = true;
        session.version = (session.version || 0) + 1;
        if (session.timer) clearTimeout(session.timer);
        stopPreview(session);
        try {
            if (action === 'retry') await retry(session.run.id, options());
            else if (action === 'cancel') await cancel(session.run.id, options());
            else throw new Error('Unknown Companion action.');
            await poll(session);
        } catch (error) { if (owns(session)) { session.error = error; display(session); } }
        finally { session.acting = false; }
    }
    return {
        open,
        submit,
        act,
        detach,
        get run() { return active?.run || null; },
        get blocked() { return Boolean(preparing || active?.error || active?.run && !['succeeded', 'cancelled'].includes(active.run.status)); },
    };
}
