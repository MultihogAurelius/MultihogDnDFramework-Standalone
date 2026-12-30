import { multihogFetch, readErrorSnippet } from './api-fetch.js';

function requestError(result, status, fallback) {
    const error = new Error(result?.error || fallback);
    error.code = result?.code;
    error.status = status;
    error.details = result?.details;
    return error;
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
    return response.json().catch(() => ({}));
}

export function getSpectatorStatus(chatId, { controllerId = null, headers, fetchImpl, signal } = {}) {
    const params = new URLSearchParams({ chatId: String(chatId || '') });
    if (controllerId) params.set('controllerId', String(controllerId));
    return requestJson(`/api/multihog/spectator/status?${params.toString()}`, {
        method: 'GET',
        headers,
        fetchImpl,
        signal,
    });
}

export function configureSpectator(body, options = {}) {
    return requestJson('/api/multihog/spectator/config', {
        ...options,
        method: 'POST',
        body,
    });
}

export function controlSpectator(body, options = {}) {
    return requestJson('/api/multihog/spectator/control', {
        ...options,
        method: 'POST',
        body,
    });
}

export function requestSpectatorDecision(body, options = {}) {
    return requestJson('/api/multihog/spectator/decide', {
        ...options,
        method: 'POST',
        body,
    });
}

export function commitSpectatorTurn(body, options = {}) {
    return requestJson('/api/multihog/spectator/commit-turn', {
        ...options,
        method: 'POST',
        body,
    });
}

/**
 * Best-effort pause notification during tab reload/unload so further pilot
 * decisions wait for explicit resume while any accepted Narrator turn settles.
 */
export function sendSpectatorDisconnectBeacon(body, { headers = {}, fetchImpl } = {}) {
    try {
        void multihogFetch('/api/multihog/spectator/control', {
            method: 'POST',
            keepalive: true,
            cache: 'no-store',
            headers,
            fetchImpl,
            body: JSON.stringify(body),
        }).catch(() => {});
    } catch {
        // Unload delivery is best-effort; reload also pauses on open().
    }
}
