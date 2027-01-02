import { generateUuid } from './uuid.js';
import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { flushNativeSettingsSource } from '../native-settings-source.js';

import { multihogFetch, readErrorSnippet } from './api-fetch.js';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

function requestError(result, status, fallback) {
    const error = new Error(result?.error || fallback);
    error.code = result?.code;
    error.status = status;
    error.details = result?.details;
    return error;
}

async function readJson(response) {
    return response.json().catch(() => ({}));
}

async function requestJson(url, { method = 'GET', body, headers = {}, fetchImpl, signal } = {}) {
    const response = await multihogFetch(url, {
        method,
        cache: 'no-store',
        headers,
        fetchImpl,
        signal,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
        const { result, snippet } = await readErrorSnippet(response);
        const base = `Request failed with HTTP ${response.status}.`;
        throw requestError(result, response.status, snippet ? `${base} ${snippet}` : base);
    }
    return readJson(response);
}

function wait(ms, signal) {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const abort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', abort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', abort, { once: true });
    });
}

export async function startUtilityGeneration({
    callerId,
    purpose,
    scope = 'global',
    chatId,
    expectedChatRevision,
    profileId,
    expectedProfileRevision,
    messages,
    tools = [],
    policy = {},
    intent,
    expectedGlobalRevision,
    expectedCampaignRevision,
    expectedTrackerRevision,
    expectedVisualRevision,
    expectedCompanionRevision,
    mutationId = generateUuid(),
    headers = {},
    fetchImpl,
    signal,
} = {}) {
    const requiresChatRevision = scope === 'campaign' && callerId !== 'companion-turn';
    if (scope === 'campaign' && (!chatId || (requiresChatRevision && !expectedChatRevision))) {
        const identity = getChatIdentity();
        if (identity.state !== 'loaded' || !identity.chatId || (requiresChatRevision && !identity.revision)) {
            const error = new Error('A loaded SQLite chat is required for campaign utility generation.');
            error.code = 'LOAD_TOKEN_REQUIRED';
            throw error;
        }
        chatId ||= identity.chatId;
        if (requiresChatRevision) expectedChatRevision ||= identity.revision;
    }
    const body = structuredClone({
        callerId, purpose, scope, chatId: scope === 'campaign' ? chatId : null,
        expectedChatRevision: scope === 'campaign' ? (expectedChatRevision ?? null) : null,
        profileId, expectedProfileRevision, messages, tools, policy, intent, expectedGlobalRevision, expectedCampaignRevision,
        expectedTrackerRevision, expectedVisualRevision, expectedCompanionRevision, mutationId,
    });
    const view = getChatIdentity(), viewSignal = getChatViewSignal();
    await flushNativeSettingsSource();
    signal?.throwIfAborted();
    if (scope === 'campaign' && view.state === 'loaded' && view.chatId === chatId
        && (viewSignal.aborted || getChatIdentity().chatId !== chatId
            || (expectedChatRevision != null && getChatIdentity().revision !== expectedChatRevision))) {
        throw Object.assign(new Error('The campaign changed while saving native prompt sources.'), { code: 'CHAT_CHANGED' });
    }
    return requestJson('/api/multihog/utility/start', {
        method: 'POST', headers, fetchImpl,
        body,
    });
}

export function getUtilityGeneration(runId, options = {}) {
    return requestJson(`/api/multihog/utility/${encodeURIComponent(runId)}`, options);
}

export async function getActiveCompanionGeneration(chatId, options = {}) {
    const result = await requestJson(`/api/multihog/companion/active?chatId=${encodeURIComponent(chatId)}`, options);
    return result.run;
}

export function abortUtilityGeneration(runId, options = {}) {
    return requestJson(`/api/multihog/utility/${encodeURIComponent(runId)}/abort`, {
        ...options,
        method: 'POST',
        body: { mutationId: options.mutationId || generateUuid() },
    });
}

export function retryUtilityGeneration(runId, options = {}) {
    return requestJson(`/api/multihog/utility/${encodeURIComponent(runId)}/retry`, {
        ...options,
        method: 'POST',
        body: { mutationId: options.mutationId || generateUuid() },
    });
}

export async function waitForUtilityGeneration(runId, {
    signal,
    pollIntervalMs = 150,
    headers = {},
    fetchImpl,
    onRun,
} = {}) {
    while (true) {
        if (signal?.aborted) throw new DOMException('Utility generation was aborted.', 'AbortError');
        const run = await getUtilityGeneration(runId, { headers, fetchImpl, signal });
        signal?.throwIfAborted();
        onRun?.(run);
        if (TERMINAL.has(run.status)) return run;
        await wait(Math.max(25, Number(pollIntervalMs) || 150), signal);
    }
}

export async function runUtilityGeneration(options = {}) {
    const started = await startUtilityGeneration(options);
    if (started.status === 'succeeded' && started.output) return started;
    let abortRequested = false;
    const abort = () => {
        if (abortRequested) return;
        abortRequested = true;
        void abortUtilityGeneration(started.runId, {
            headers: options.headers,
            fetchImpl: options.fetchImpl,
        }).catch(() => {});
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    // Cancellation can arrive while the queue acknowledgement is in flight.
    if (options.signal?.aborted) abort();
    try {
        const run = await waitForUtilityGeneration(started.runId, options);
        if (run.status === 'cancelled') throw new DOMException('Utility generation was aborted.', 'AbortError');
        if (run.status === 'failed') {
            const error = new Error(run.error?.message || 'Utility generation failed.');
            error.code = run.error?.code || 'UTILITY_GENERATION_FAILED';
            error.details = run.error?.details;
            error.runId = run.id;
            throw error;
        }
        return run;
    } finally {
        options.signal?.removeEventListener('abort', abort);
    }
}
