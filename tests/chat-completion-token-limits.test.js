import { describe, expect, test } from '@jest/globals';
import {
    MAX_CONTEXT_CEILING,
    MAX_RESPONSE_TOKENS_CEILING,
    MIN_CONTEXT_SIZE,
    MIN_RESPONSE_TOKENS,
    getMaxResponseTokensUpperBound,
    normalizeContextSize,
    normalizeResponseTokens,
    normalizeTokenLimits,
} from '../public/scripts/multihog/chat-completion-token-limits.js';

describe('Chat Completion token limits', () => {
    test('preserves valid context size and response tokens and truncates decimals', () => {
        expect(normalizeTokenLimits({ contextSize: 100_000, responseTokens: 20_000 })).toEqual({
            openai_max_context: 100_000,
            openai_max_tokens: 20_000,
            maxResponseLimit: 100_000 - 1,
        });
        expect(normalizeTokenLimits({ contextSize: 200_000.9, responseTokens: 16_384.7 })).toEqual({
            openai_max_context: 200_000,
            openai_max_tokens: 16_384,
            maxResponseLimit: MAX_RESPONSE_TOKENS_CEILING,
        });
    });

    test('clamps extreme response token values to min(128000, contextSize - 1)', () => {
        for (const value of [2_000_000, 1e30, Number.MAX_VALUE, Infinity, '99999999999999999999999999999']) {
            expect(normalizeResponseTokens(value, 2_000_000)).toBe(MAX_RESPONSE_TOKENS_CEILING);
            expect(normalizeResponseTokens(value, 8_192)).toBe(8_191);
        }
    });

    test('always keeps response tokens strictly below context size', () => {
        for (const contextSize of [MIN_CONTEXT_SIZE, 1_024, 8_192, 65_536, 128_000, 128_001, MAX_CONTEXT_CEILING]) {
            const upper = getMaxResponseTokensUpperBound(contextSize);
            const result = normalizeTokenLimits({ contextSize, responseTokens: contextSize });
            expect(result.openai_max_tokens).toBe(upper);
            expect(result.openai_max_context - result.openai_max_tokens).toBeGreaterThanOrEqual(1);
        }
    });

    test('clamps out-of-range context sizes to [512, 2000000]', () => {
        expect(normalizeContextSize(1)).toBe(MIN_CONTEXT_SIZE);
        expect(normalizeContextSize(511)).toBe(MIN_CONTEXT_SIZE);
        expect(normalizeContextSize(5_000_000)).toBe(MAX_CONTEXT_CEILING);
        expect(normalizeContextSize(Infinity)).toBe(100_000);
    });

    test('handles empty, null, undefined, NaN, booleans, zero, and negative values safely', () => {
        for (const invalid of ['', null, undefined, NaN, true, false, 0, -500]) {
            expect(normalizeContextSize(invalid, 100_000)).toBe(100_000);
        }

        for (const fallbackCase of ['', null, undefined, NaN, true, false]) {
            expect(normalizeResponseTokens(fallbackCase, 100_000, 20_000)).toBe(20_000);
            expect(normalizeResponseTokens(fallbackCase, 8_192, 20_000)).toBe(8_191);
        }

        expect(normalizeResponseTokens(0, 100_000)).toBe(MIN_RESPONSE_TOKENS);
        expect(normalizeResponseTokens(-100, 100_000)).toBe(MIN_RESPONSE_TOKENS);
        expect(normalizeResponseTokens(-Infinity, 100_000, 20_000)).toBe(20_000);
    });
});
