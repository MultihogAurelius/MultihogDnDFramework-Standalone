import { MultihogStateError } from './errors.js';

export const MAX_UTILITY_OUTPUT_BYTES = 2 * 1024 * 1024;

/** Exhaustion is not completion; no partial prose, reasoning or tool call is acknowledged. */
export async function collectUtilityOutput(provider, request) {
    const fail = (message, suffix) => new MultihogStateError(message, `UTILITY_OUTPUT_${suffix}`, 502);
    request.signal?.throwIfAborted();
    const declaredTools = new Set((request.tools || []).map(tool => tool.function?.name));
    let content = '', reasoning = '', bytes = 0, toolCall = null, finishReason = null, providerContinuity = null;
    const account = value => {
        bytes += Buffer.byteLength(value, 'utf8');
        if (bytes > MAX_UTILITY_OUTPUT_BYTES) throw fail('Response exceeds 2 MiB. Shorten it and keep the required fields.', 'TOO_LARGE');
    };
    for await (const event of provider.dispatch(request)) {
        request.signal?.throwIfAborted();
        if (finishReason !== null) throw fail('Utility stream continued after completion.', 'INVALID_STREAM');
        if (!event || typeof event !== 'object'
            || !['delta', 'reasoning', 'tool_call', 'tool_call_delta', 'done'].includes(event.type)
            || (['delta', 'reasoning'].includes(event.type) && typeof event.text !== 'string')) {
            throw fail('Utility stream violated its event contract.', 'INVALID_STREAM');
        }
        if (event.type === 'delta' && event.text) {
            account(event.text); content += event.text;
            await request.onTextDelta?.(event.text, content);
        } else if (event.type === 'reasoning' && event.text) {
            account(event.text); reasoning += event.text;
            if (!content && reasoning === event.text) await request.onReasoningStart?.();
        } else if (event.type === 'tool_call') {
            if (toolCall || !declaredTools.has(event.name)) {
                throw fail(toolCall ? 'Call at most one tool per response.' : `Use a declared tool${declaredTools.size ? ` (${[...declaredTools].join(', ')})` : ' only when tools are supplied; otherwise return the requested text'}.`, 'INVALID_TOOL');
            }
            const id = String(event.id || ''), name = String(event.name || ''), rawArguments = String(event.arguments || '');
            if (!id || id.length > 256 || rawArguments.length > 256 * 1024) throw fail('Tool calls require an ID of 1–256 characters and arguments of at most 262,144 characters.', 'INVALID_TOOL');
            account(id + name + rawArguments);
            toolCall = { id, name, rawArguments };
        } else if (event.type === 'done') {
            finishReason = String(event.finishReason || 'stop');
            if (!['stop', 'end_turn', 'tool_calls', 'function_call'].includes(finishReason)) {
                throw fail('Utility response did not complete.', 'INCOMPLETE');
            }
            if (event.providerContinuity) {
                providerContinuity = event.providerContinuity;
            }
        }
    }
    request.signal?.throwIfAborted();
    if (finishReason === null) throw fail('Utility stream ended without provider completion.', 'INCOMPLETE');
    if (!content.trim() && !toolCall) throw fail('Return nonempty text in the requested format or call one declared tool.', 'EMPTY');
    if (['tool_calls', 'function_call'].includes(finishReason) && !toolCall) throw fail('Send the complete declared tool call with its JSON arguments, or return the requested text.', 'INVALID_TOOL');
    return { content, reasoning: reasoning || null, toolCall, finishReason, ...(providerContinuity ? { providerContinuity } : {}) };
}
