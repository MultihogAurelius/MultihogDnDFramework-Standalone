export const MIN_CONTEXT_SIZE = 512;
export const MAX_CONTEXT_CEILING = 2_000_000;
export const MIN_RESPONSE_TOKENS = 1;
export const MAX_RESPONSE_TOKENS_CEILING = 128_000;

/**
 * Clamp and normalize the Chat Completion context size.
 * @param {unknown} value
 * @param {number} [fallback=100_000]
 * @returns {number}
 */
export function normalizeContextSize(value, fallback = 100_000) {
    const safeFallback = Number.isFinite(Number(fallback)) ? Math.trunc(Number(fallback)) : 100_000;
    const isUnset = value === '' || value == null || typeof value === 'boolean';
    const numeric = isUnset ? NaN : Number(value);
    const candidate = Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : safeFallback;
    return Math.min(MAX_CONTEXT_CEILING, Math.max(MIN_CONTEXT_SIZE, candidate));
}

/**
 * Compute the maximum valid Max Response Length for a given Context Size.
 * Leaves at least 1 token for prompts and caps at MAX_RESPONSE_TOKENS_CEILING.
 * @param {unknown} contextSize
 * @returns {number}
 */
export function getMaxResponseTokensUpperBound(contextSize) {
    return Math.max(
        MIN_RESPONSE_TOKENS,
        Math.min(MAX_RESPONSE_TOKENS_CEILING, normalizeContextSize(contextSize) - 1),
    );
}

/**
 * Clamp and normalize the Chat Completion Max Response Length against Context Size.
 * @param {unknown} value
 * @param {unknown} contextSize
 * @param {number} [fallback=20_000]
 * @returns {number}
 */
export function normalizeResponseTokens(value, contextSize, fallback = 20_000) {
    const upper = getMaxResponseTokensUpperBound(contextSize);
    const isUnset = value === '' || value == null || typeof value === 'boolean';
    const numeric = isUnset ? NaN : Number(value);
    if (numeric === Infinity) {
        return upper;
    }
    if (!Number.isFinite(numeric)) {
        const safeFallback = Number.isFinite(Number(fallback)) ? Math.trunc(Number(fallback)) : 20_000;
        return Math.min(upper, Math.max(MIN_RESPONSE_TOKENS, safeFallback));
    }
    return Math.min(upper, Math.max(MIN_RESPONSE_TOKENS, Math.trunc(numeric)));
}

/**
 * Normalize both Chat Completion token limits together.
 * @param {{ contextSize: unknown, responseTokens: unknown, defaultContext?: number, defaultResponse?: number }} params
 * @returns {{ openai_max_context: number, openai_max_tokens: number, maxResponseLimit: number }}
 */
export function normalizeTokenLimits({
    contextSize,
    responseTokens,
    defaultContext = 100_000,
    defaultResponse = 20_000,
}) {
    const openai_max_context = normalizeContextSize(contextSize, defaultContext);
    const maxResponseLimit = getMaxResponseTokensUpperBound(openai_max_context);
    const openai_max_tokens = normalizeResponseTokens(responseTokens, openai_max_context, defaultResponse);
    return {
        openai_max_context,
        openai_max_tokens,
        maxResponseLimit,
    };
}
