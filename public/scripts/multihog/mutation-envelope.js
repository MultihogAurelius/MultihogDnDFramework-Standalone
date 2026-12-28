import { generateUuid } from './uuid.js';

const DEFINITIVE_CODES = new Set([
    'REVISION_CONFLICT', 'REVISION_CONTRACT_REQUIRED', 'LOAD_TOKEN_REQUIRED', 'CHAT_NOT_FOUND', 'WORLD_NOT_FOUND',
    'WORLD_SCOPE_OWNERSHIP_REQUIRED', 'WORLD_CHAT_DEPENDENT_STATE', 'WORLD_REPORT_STATE_UNSUPPORTED',
    'UNSAFE_WORLD_REFERENCE', 'INVALID_WORLD_LIBRARY', 'INVALID_WORLD_TARGET', 'INVALID_PROFILE',
]);

/** A lost response may have committed; a 4xx response or explicit contract error did not authorize a retry. */
export function isDefinitiveMutationError(error) {
    const status = Number(error?.status || 0);
    if (DEFINITIVE_CODES.has(String(error?.code || ''))) return true;
    // A timeout does not prove that the server did not commit the mutation.
    return status >= 400 && status < 500 && status !== 408;
}

/** Retain complete request arguments, including the mutation ID, until the operation is acknowledged. */
export function createMutationEnvelopeStore({ id = generateUuid } = {}) {
    const envelopes = new Map();
    return {
        get(key, makeArgs) {
            if (!envelopes.has(key)) envelopes.set(key, { ...makeArgs(), mutationId: id() });
            return envelopes.get(key);
        },
        acknowledge(key) { envelopes.delete(key); },
        fail(key, error) { if (isDefinitiveMutationError(error)) envelopes.delete(key); },
        clear() { envelopes.clear(); },
        has(key) { return envelopes.has(key); },
    };
}
