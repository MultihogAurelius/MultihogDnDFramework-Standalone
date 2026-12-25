/*
 * OpenAI Responses API Protocol Adapter
 *
 * Adapted from Marinara Engine:
 *   Repository: https://github.com/Pasta-Devs/Marinara-Engine
 *   Source: packages/server/src/services/llm/providers/openai.provider.ts
 *   Commit: 743be3a04298f1286cf2120dda72fd12ec5badc5
 *   License: GNU Affero General Public License v3.0 (AGPL-3.0)
 *
 * Modifications for Multihog (December 2026):
 *   - Ported from TypeScript to pure ESM JavaScript for shared server use.
 *   - Replaced model-name automatic routing with explicit opt-in apiFormat dispatch.
 *   - Defaulted store to false and omitted legacy include by default.
 *   - Added item_id -> call_id stream accumulator with deferred terminal tool emission
 *     and duplicate completion-event suppression.
 *   - Surfaced refusals as explicit errors and preserved provider/model-scoped bounded
 *     encrypted reasoning continuity.
 *   - Added Chat Completions JSON/SSE output translation and diagnostic trace redaction.
 */

import { MultihogStateError } from './multihog/errors.js';
import { resolveOutboundTopP, sanitizeOutboundTopP } from '../public/scripts/multihog/top-p.js';
import {
    TOOL_REASONING_MODES,
    findEligibleReasoningMessageIndices,
    normalizeToolReasoningMode,
} from './chat-reasoning-replay.js';

export const MAX_ENCRYPTED_REASONING_ITEMS = 16;
export const MAX_ENCRYPTED_REASONING_BYTES = 128 * 1024;

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function normalizeTextContent(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
        .map(part => {
            if (typeof part === 'string') return part;
            if (part && typeof part === 'object' && typeof part.text === 'string') return part.text;
            return '';
        })
        .filter(Boolean)
        .join('');
}

function normalizeOpenAIModelId(model) {
    return String(model || '').trim().toLowerCase().replace(/^openai\//, '');
}

export function isOpenAIReasoningModel(model) {
    const id = normalizeOpenAIModelId(model);
    return /^(?:o[1-9]|gpt-5(?!-chat-latest)|gpt-[6-9]|codex-)/.test(id)
        || /-codex(?:-(?:max|mini))?$/.test(id);
}

export function isOpenAINoSamplingModel(model, effort) {
    const id = normalizeOpenAIModelId(model);
    if (/^o[134](?:$|-)/.test(id)) return true;
    if (/^gpt-5-chat-latest$/.test(id)) return false;
    if (/^gpt-5\.(?:1|2|3|4)(?:$|-)/.test(id) && effort === 'none') return false;
    return /^gpt-(?:5|[6-9])(?:$|[.-])/.test(id) || /^codex-/.test(id) || /-codex(?:-(?:max|mini))?$/.test(id);
}

function resolveOpenAIResponsesEffort(model, rawEffort) {
    const effort = String(rawEffort || '').trim().toLowerCase();
    if (!effort || effort === 'auto') return '';
    if (effort === 'min') return 'minimal';
    const id = normalizeOpenAIModelId(model);
    if (effort === 'max' && !/^gpt-5\.6|^gpt-[6-9]/.test(id)) {
        return 'high';
    }
    return effort;
}

function hasReplayableSummaryOrContent(item) {
    if (Array.isArray(item.summary) && item.summary.some(part =>
        (typeof part === 'string' && part.length > 0)
        || (part && typeof part === 'object' && typeof part.text === 'string' && part.text.length > 0),
    )) {
        return true;
    }
    if (Array.isArray(item.content) && item.content.some(part =>
        (typeof part === 'string' && part.length > 0)
        || (part && typeof part === 'object' && typeof part.text === 'string' && part.text.length > 0),
    )) {
        return true;
    }
    return false;
}

export function sanitizeResponsesReasoningItems(items, { requireEncrypted = false } = {}) {
    if (!Array.isArray(items) || !items.length) return [];
    const seen = new Set();
    const result = [];
    let totalBytes = 2; // "[]"
    for (const raw of items) {
        const item = asObject(raw);
        if (!item || item.type !== 'reasoning') {
            continue;
        }
        const hasEncrypted = typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0;
        if (requireEncrypted && !hasEncrypted) {
            continue;
        }
        if (!hasEncrypted && !hasReplayableSummaryOrContent(item)) {
            continue;
        }
        const id = typeof item.id === 'string' && item.id ? item.id : undefined;
        const normalized = {
            type: 'reasoning',
            ...(id ? { id } : {}),
            summary: Array.isArray(item.summary) ? structuredClone(item.summary) : [],
            ...(Array.isArray(item.content) && item.content.length ? { content: structuredClone(item.content) } : {}),
            ...(hasEncrypted ? { encrypted_content: item.encrypted_content } : {}),
            ...(typeof item.signature === 'string' && item.signature ? { signature: item.signature } : {}),
            ...(typeof item.format === 'string' && item.format ? { format: item.format } : {}),
        };
        const dedupeKey = id
            ? `id:${id}`
            : (hasEncrypted ? `enc:${item.encrypted_content}` : `raw:${JSON.stringify(normalized)}`);
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const itemBytes = Buffer.byteLength(JSON.stringify(normalized), 'utf8') + (result.length ? 1 : 0);
        if (result.length >= MAX_ENCRYPTED_REASONING_ITEMS || totalBytes + itemBytes > MAX_ENCRYPTED_REASONING_BYTES) {
            break;
        }
        totalBytes += itemBytes;
        result.push(normalized);
    }
    return result;
}

export function sanitizeEncryptedReasoningItems(items) {
    return sanitizeResponsesReasoningItems(items, { requireEncrypted: true });
}

export function buildProviderContinuity({
    provider = '',
    model = '',
    encryptedReasoning = [],
    reasoningItems = [],
    callItemIds = null,
} = {}) {
    const sourceItems = Array.isArray(reasoningItems) && reasoningItems.length
        ? reasoningItems
        : encryptedReasoning;
    const sanitizedAll = sanitizeResponsesReasoningItems(sourceItems, {
        requireEncrypted: !(Array.isArray(reasoningItems) && reasoningItems.length),
    });
    const sanitizedEncrypted = sanitizeEncryptedReasoningItems(sourceItems);
    if (!sanitizedAll.length) return null;
    const validCallItemIds = {};
    if (callItemIds && typeof callItemIds === 'object') {
        for (const [callId, itemId] of Object.entries(callItemIds)) {
            if (typeof callId === 'string' && callId && typeof itemId === 'string' && itemId.startsWith('fc_')) {
                validCallItemIds[callId] = itemId;
            }
        }
    }
    const allEncrypted = sanitizedAll.length === sanitizedEncrypted.length && sanitizedEncrypted.length > 0;
    return {
        format: 'responses',
        provider: String(provider || '').trim().toLowerCase(),
        model: String(model || '').trim(),
        ...(sanitizedEncrypted.length ? { encryptedReasoning: sanitizedEncrypted } : {}),
        ...(!allEncrypted ? { reasoningItems: sanitizedAll } : {}),
        ...(Object.keys(validCallItemIds).length ? { callItemIds: validCallItemIds } : {}),
    };
}

export function stripProviderContinuityFromMessages(messages) {
    if (!Array.isArray(messages)) return messages;
    return messages.map(message => {
        if (!message || typeof message !== 'object' || !Object.hasOwn(message, 'providerContinuity')) {
            return message;
        }
        const rest = { ...message };
        delete rest.providerContinuity;
        return rest;
    });
}

function translateInputPart(part) {
    if (!part || typeof part !== 'object') return null;
    if (part.type === 'text' || part.type === 'input_text') {
        const text = typeof part.text === 'string' ? part.text : '';
        return text ? { type: 'input_text', text } : null;
    }
    if (part.type === 'image_url') {
        const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
        if (typeof url !== 'string' || !url) return null;
        const detail = typeof part.image_url === 'object' ? part.image_url?.detail : undefined;
        return {
            type: 'input_image',
            image_url: url,
            ...(detail ? { detail } : {}),
        };
    }
    if (part.type === 'input_image') {
        return part;
    }
    if (part.type === 'file') {
        const file = asObject(part.file) || {};
        return {
            type: 'input_file',
            ...(file.filename ? { filename: file.filename } : {}),
            ...(file.file_data ? { file_data: file.file_data } : {}),
            ...(file.file_id ? { file_id: file.file_id } : {}),
            ...(file.file_url ? { file_url: file.file_url } : {}),
        };
    }
    if (part.type === 'input_file' || part.type === 'input_audio') {
        return part;
    }
    if (part.type === 'video_url') {
        return part;
    }
    return part;
}

function translateAssistantContent(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    const parts = [];
    for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        if ((part.type === 'text' || part.type === 'output_text') && typeof part.text === 'string' && part.text) {
            parts.push({ type: 'output_text', text: part.text });
        }
    }
    if (!parts.length) return '';
    if (parts.length === 1 && parts[0].type === 'output_text') return parts[0].text;
    return parts;
}

function translateMessageContent(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    const parts = content.map(translateInputPart).filter(Boolean);
    return parts.length ? parts : '';
}

function hasNonEmptyContent(content) {
    if (typeof content === 'string') return content.trim().length > 0;
    return Array.isArray(content) && content.length > 0;
}

function canReplayContinuity(continuity, provider, model) {
    if (!continuity || typeof continuity !== 'object') return false;
    if (continuity.format !== 'responses') return false;
    const normalizedProvider = String(provider || '').trim().toLowerCase();
    const normalizedModel = String(model || '').trim();
    const hasItems = (Array.isArray(continuity.reasoningItems) && continuity.reasoningItems.length > 0)
        || (Array.isArray(continuity.encryptedReasoning) && continuity.encryptedReasoning.length > 0);
    return Boolean(normalizedProvider) && Boolean(normalizedModel)
        && continuity.provider === normalizedProvider
        && continuity.model === normalizedModel
        && hasItems;
}

function resolveResponsesReplayMode({ replayEncryptedReasoning = true, toolReasoningMode = undefined, reasoningExcluded = false } = {}) {
    if (!replayEncryptedReasoning) return TOOL_REASONING_MODES.DISABLED;
    if (reasoningExcluded) return TOOL_REASONING_MODES.DISABLED;
    if (toolReasoningMode !== undefined && toolReasoningMode !== null && String(toolReasoningMode).trim() !== '') {
        return normalizeToolReasoningMode(toolReasoningMode);
    }
    return TOOL_REASONING_MODES.ACTIVE_CHAIN;
}

export function formatResponsesInput(messages, {
    provider = '',
    model = '',
    replayEncryptedReasoning = true,
    toolReasoningMode = undefined,
    reasoningExcluded = false,
} = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const normalizedProvider = String(provider || '').trim().toLowerCase();
    const normalizedModel = String(model || '').trim();
    const replayMode = resolveResponsesReplayMode({ replayEncryptedReasoning, toolReasoningMode, reasoningExcluded });
    const eligibleReasoningIndices = findEligibleReasoningMessageIndices(list, replayMode);
    const instructionParts = [];
    const input = [];
    const seenReasoningIds = new Set();
    let sawNonSystemInput = false;

    for (let index = 0; index < list.length; index++) {
        const message = list[index];
        if (!message || typeof message !== 'object') continue;
        const role = String(message.role || '').trim().toLowerCase();

        if (role === 'system' || role === 'developer') {
            const text = normalizeTextContent(message.content);
            if (!text.trim()) continue;
            if (!sawNonSystemInput) {
                instructionParts.push(text);
            } else {
                input.push({
                    role: role === 'developer' ? 'developer' : 'system',
                    content: text,
                });
            }
            continue;
        }

        sawNonSystemInput = true;

        if (role === 'assistant') {
            const continuity = message.providerContinuity;
            const continuityScopeMatches = Boolean(
                continuity
                && typeof continuity === 'object'
                && continuity.format === 'responses'
                && normalizedProvider
                && normalizedModel
                && continuity.provider === normalizedProvider
                && continuity.model === normalizedModel,
            );
            if (eligibleReasoningIndices.has(index) && canReplayContinuity(continuity, normalizedProvider, normalizedModel)) {
                const rawItems = Array.isArray(continuity.reasoningItems) && continuity.reasoningItems.length
                    ? continuity.reasoningItems
                    : continuity.encryptedReasoning;
                for (const item of sanitizeResponsesReasoningItems(rawItems)) {
                    if (item.id && seenReasoningIds.has(item.id)) continue;
                    if (item.id) seenReasoningIds.add(item.id);
                    input.push(item);
                }
            }

            if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
                const assistantText = translateAssistantContent(message.content);
                if (hasNonEmptyContent(assistantText)) {
                    input.push({ role: 'assistant', content: assistantText });
                }
                const callItemIds = continuityScopeMatches ? (asObject(continuity?.callItemIds) || {}) : {};
                for (const toolCall of message.tool_calls) {
                    if (!toolCall || typeof toolCall !== 'object') continue;
                    const callId = String(toolCall.id || toolCall.call_id || '');
                    const mappedItemId = typeof callItemIds[callId] === 'string' && callItemIds[callId].startsWith('fc_')
                        ? callItemIds[callId]
                        : (callId.startsWith('fc_') ? callId : undefined);
                    const name = String(toolCall.function?.name || toolCall.name || '');
                    const rawArgs = toolCall.function?.arguments ?? toolCall.arguments ?? '{}';
                    const args = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs);
                    input.push({
                        type: 'function_call',
                        ...(mappedItemId ? { id: mappedItemId } : {}),
                        call_id: callId,
                        name,
                        arguments: args,
                    });
                }
                continue;
            }

            const assistantContent = translateAssistantContent(message.content);
            if (!hasNonEmptyContent(assistantContent)) continue;
            input.push({ role: 'assistant', content: assistantContent });
            continue;
        }

        if (role === 'tool') {
            const callId = String(message.tool_call_id || '');
            let output;
            if (typeof message.content === 'string') {
                output = message.content;
            } else if (Array.isArray(message.content)) {
                output = message.content.map(translateInputPart).filter(Boolean);
            } else if (message.content == null) {
                output = '';
            } else {
                output = JSON.stringify(message.content);
            }
            input.push({
                type: 'function_call_output',
                call_id: callId,
                output,
            });
            continue;
        }

        const parts = Array.isArray(message.content)
            ? message.content.map(translateInputPart).filter(Boolean)
            : null;
        const userParts = parts ? [...parts] : [];
        if (Array.isArray(message.files)) {
            for (const file of message.files) {
                if (!file || typeof file !== 'object') continue;
                userParts.push({
                    type: 'input_file',
                    filename: file.filename ?? 'attachment.pdf',
                    file_data: file.data,
                });
            }
        }
        if (Array.isArray(message.images)) {
            for (const img of message.images) {
                if (typeof img === 'string' && img) {
                    userParts.push({ type: 'input_image', image_url: img });
                }
            }
        }
        if (parts || userParts.length) {
            if (typeof message.content === 'string' && message.content) {
                userParts.unshift({ type: 'input_text', text: message.content });
            }
            if (!userParts.length) continue;
            input.push({ role: 'user', content: userParts });
            continue;
        }

        const content = translateMessageContent(message.content);
        if (!hasNonEmptyContent(content)) continue;
        input.push({ role: 'user', content });
    }

    if (!input.length) {
        input.push({ role: 'user', content: 'Continue.' });
    }

    return {
        instructions: instructionParts.length ? instructionParts.join('\n\n') : undefined,
        input,
    };
}

export function formatResponsesTools(tools) {
    if (!Array.isArray(tools) || !tools.length) return [];
    const formatted = [];
    for (const tool of tools) {
        if (!tool || typeof tool !== 'object') continue;
        if (tool.type === 'function' && tool.function && typeof tool.function === 'object') {
            const fn = tool.function;
            formatted.push({
                type: 'function',
                name: fn.name,
                ...(fn.description !== undefined ? { description: fn.description } : {}),
                ...(fn.parameters !== undefined ? { parameters: fn.parameters } : {}),
                ...(fn.strict !== undefined ? { strict: Boolean(fn.strict) } : {}),
            });
        } else if (tool.type === 'function' && typeof tool.name === 'string') {
            formatted.push({
                type: 'function',
                name: tool.name,
                ...(tool.description !== undefined ? { description: tool.description } : {}),
                ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
                ...(tool.strict !== undefined ? { strict: Boolean(tool.strict) } : {}),
            });
        }
    }
    return formatted;
}

export function formatResponsesToolChoice(toolChoice) {
    if (!toolChoice) return undefined;
    if (typeof toolChoice === 'string') return toolChoice;
    if (typeof toolChoice === 'object') {
        if (toolChoice.type === 'function' && toolChoice.function?.name) {
            return { type: 'function', name: toolChoice.function.name };
        }
        if (toolChoice.type === 'function' && typeof toolChoice.name === 'string') {
            return { type: 'function', name: toolChoice.name };
        }
    }
    return undefined;
}

export function formatResponsesTextOptions({ responseFormat, jsonSchema, verbosity, provider = '', model = '' } = {}) {
    const text = {};
    const normalizedProvider = String(provider || '').trim().toLowerCase();

    if (responseFormat && typeof responseFormat === 'object') {
        if (responseFormat.type === 'json_schema') {
            const js = asObject(responseFormat.json_schema) || responseFormat;
            const schema = js.schema ?? js.value;
            if (schema && typeof schema === 'object') {
                text.format = {
                    type: 'json_schema',
                    name: String(js.name || 'response_schema'),
                    schema,
                    ...(js.description ? { description: String(js.description) } : {}),
                    ...(js.strict !== undefined ? { strict: Boolean(js.strict) } : {}),
                };
            }
        } else if (responseFormat.type) {
            text.format = responseFormat;
        }
    } else if (jsonSchema && typeof jsonSchema === 'object') {
        const schema = jsonSchema.value ?? jsonSchema.schema;
        if (schema && typeof schema === 'object') {
            text.format = {
                type: 'json_schema',
                name: String(jsonSchema.name || 'response_schema'),
                schema,
                ...(jsonSchema.description ? { description: String(jsonSchema.description) } : {}),
                strict: jsonSchema.strict !== false,
            };
        }
    }

    const cleanVerbosity = String(verbosity || '').trim().toLowerCase();
    if (cleanVerbosity && cleanVerbosity !== 'auto') {
        if (normalizedProvider !== 'openai' || /^gpt-[5-9]/i.test(normalizeOpenAIModelId(model))) {
            text.verbosity = cleanVerbosity;
        }
    }

    return Object.keys(text).length ? text : undefined;
}

export function buildResponsesRequestBody({
    provider = '',
    model,
    messages = [],
    tools = [],
    toolChoice,
    stream = true,
    maxTokens,
    maxCompletionTokens,
    maxOutputTokens,
    temperature,
    topP,
    topK,
    responseFormat,
    jsonSchema,
    reasoning,
    includeReasoning,
    verbosity,
    openrouterProvider,
    openrouterPlugins,
    user,
    include,
    replayEncryptedReasoning = true,
    toolReasoningMode,
} = {}) {
    const normalizedProvider = String(provider || '').trim().toLowerCase();
    const reasoningObj = asObject(reasoning) || {};
    const reasoningExcluded = reasoningObj.exclude === true || includeReasoning === false;
    const { instructions, input } = formatResponsesInput(messages, {
        provider: normalizedProvider,
        model,
        replayEncryptedReasoning,
        toolReasoningMode,
        reasoningExcluded,
    });

    const body = {
        model,
        input,
        store: false,
        stream: Boolean(stream),
    };

    if (instructions) {
        body.instructions = instructions;
    }

    if (Array.isArray(include) && include.length) {
        body.include = include.slice();
    }

    const tokenLimit = maxOutputTokens ?? maxCompletionTokens ?? maxTokens;
    if (tokenLimit != null && Number.isFinite(Number(tokenLimit)) && Number(tokenLimit) > 0) {
        body.max_output_tokens = Number(tokenLimit);
    }

    const rawEffort = String(reasoningObj.effort || '').trim().toLowerCase();
    const resolvedOpenAIEffort = resolveOpenAIResponsesEffort(model, rawEffort);
    const wantsReasoningSummary = includeReasoning !== undefined
        ? Boolean(includeReasoning)
        : reasoningObj.exclude === undefined ? false : reasoningObj.exclude !== true;

    const resolvedTopP = resolveOutboundTopP(topP, {
        reasoningEffort: resolvedOpenAIEffort || rawEffort,
        reasoning: reasoningObj,
    });
    if (normalizedProvider === 'openai') {
        if (!isOpenAINoSamplingModel(model, resolvedOpenAIEffort)) {
            if (temperature != null && Number.isFinite(Number(temperature))) {
                body.temperature = Number(temperature);
            }
            if (resolvedTopP !== undefined) {
                body.top_p = resolvedTopP;
            }
        }
        if (isOpenAIReasoningModel(model)) {
            const reasoningField = {};
            if (resolvedOpenAIEffort) {
                reasoningField.effort = resolvedOpenAIEffort;
            }
            if ((resolvedOpenAIEffort && resolvedOpenAIEffort !== 'none' && wantsReasoningSummary)
                || (!resolvedOpenAIEffort && includeReasoning === true)) {
                reasoningField.summary = 'auto';
            }
            if (Object.keys(reasoningField).length) {
                body.reasoning = reasoningField;
            }
        }
        if (typeof user === 'string' && user) {
            body.user = user;
        }
    } else if (normalizedProvider === 'openrouter') {
        if (temperature != null && Number.isFinite(Number(temperature))) {
            body.temperature = Number(temperature);
        }
        if (resolvedTopP !== undefined) {
            body.top_p = resolvedTopP;
        }
        if (topK != null && Number.isFinite(Number(topK)) && Number(topK) > 0) {
            body.top_k = Number(topK);
        }
        const reasoningField = {};
        const rawBudget = Number(reasoningObj.budget ?? reasoningObj.max_tokens);
        if (Number.isSafeInteger(rawBudget) && rawBudget > 0) {
            reasoningField.max_tokens = Math.min(rawBudget, 1_000_000);
        } else if (rawEffort && rawEffort !== 'auto') {
            reasoningField.effort = rawEffort === 'min' ? 'minimal' : rawEffort;
        }
        if (reasoningObj.exclude !== undefined) {
            reasoningField.exclude = Boolean(reasoningObj.exclude);
        } else if (includeReasoning === true) {
            reasoningField.exclude = false;
        }
        if (reasoningField.exclude !== true && reasoningField.effort !== 'none'
            && (reasoningField.max_tokens || reasoningField.effort || reasoningField.exclude === false)) {
            reasoningField.summary = 'auto';
        }
        if (Object.keys(reasoningField).length) {
            body.reasoning = reasoningField;
        }
        if (openrouterProvider && typeof openrouterProvider === 'object' && Object.keys(openrouterProvider).length) {
            body.provider = openrouterProvider;
        }
        if (Array.isArray(openrouterPlugins) && openrouterPlugins.length) {
            body.plugins = openrouterPlugins;
        }
    } else {
        if (temperature != null && Number.isFinite(Number(temperature))) {
            body.temperature = Number(temperature);
        }
        if (resolvedTopP !== undefined) {
            body.top_p = resolvedTopP;
        }
        if (rawEffort && rawEffort !== 'auto') {
            const effort = rawEffort === 'min' ? 'minimal' : rawEffort;
            body.reasoning = {
                effort,
                ...(effort !== 'none' && wantsReasoningSummary ? { summary: 'auto' } : {}),
            };
        }
    }

    const textOptions = formatResponsesTextOptions({
        responseFormat,
        jsonSchema,
        verbosity,
        provider: normalizedProvider,
        model,
    });
    if (textOptions) {
        body.text = textOptions;
    }

    const formattedTools = formatResponsesTools(tools);
    if (formattedTools.length) {
        body.tools = formattedTools;
        const formattedChoice = formatResponsesToolChoice(toolChoice);
        if (formattedChoice) {
            body.tool_choice = formattedChoice;
        }
    }

    sanitizeOutboundTopP(body, { reasoningEffort: resolvedOpenAIEffort || rawEffort, reasoning: reasoningObj });
    return body;
}

export function parseSseFrameWithEvent(frame) {
    const lines = String(frame || '').split(/\r?\n/);
    let event = '';
    const dataLines = [];
    for (const line of lines) {
        if (line.startsWith('event:')) {
            event = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
        }
    }
    if (!dataLines.length) return null;
    const data = dataLines.join('\n').trim();
    if (!data) return null;
    if (data === '[DONE]') {
        return { event, done: true, data: '[DONE]', payload: null };
    }
    try {
        return { event, done: false, data, payload: JSON.parse(data) };
    } catch {
        throw new MultihogStateError('Provider sent invalid stream data.', 'PROVIDER_STREAM_INVALID', 502);
    }
}

export function normalizeResponsesIncompleteReason(reason) {
    const normalized = String(reason || '').trim().toLowerCase();
    if (!normalized) return 'incomplete';
    if (normalized === 'max_output_tokens' || normalized === 'max_tokens' || normalized === 'length') {
        return 'length';
    }
    return normalized;
}

const integer = value => Number.isSafeInteger(value) && value >= 0;

export function normalizeResponsesUsageToChatUsage(usage) {
    if (!usage || typeof usage !== 'object') return undefined;
    if (['prompt_tokens', 'completion_tokens', 'total_tokens'].every(k => integer(usage[k]))) {
        return usage;
    }
    if (!integer(usage.input_tokens) || !integer(usage.output_tokens)) {
        return undefined;
    }
    const totalTokens = integer(usage.total_tokens) ? usage.total_tokens : usage.input_tokens + usage.output_tokens;
    const result = {
        prompt_tokens: usage.input_tokens,
        completion_tokens: usage.output_tokens,
        total_tokens: totalTokens,
    };
    if (usage.input_tokens_details && typeof usage.input_tokens_details === 'object') {
        result.prompt_tokens_details = usage.input_tokens_details;
    }
    if (usage.output_tokens_details && typeof usage.output_tokens_details === 'object') {
        result.completion_tokens_details = usage.output_tokens_details;
    }
    return result;
}

function extractProviderError(payload) {
    if (!payload || typeof payload !== 'object') return '';
    if (typeof payload.error === 'string') return payload.error;
    if (payload.error && typeof payload.error === 'object' && typeof payload.error.message === 'string') {
        return payload.error.message;
    }
    if (typeof payload.message === 'string' && !payload.output && !payload.response) return payload.message;
    return '';
}

function extractRefusalFromResponse(json) {
    const parts = [];
    if (typeof json?.refusal === 'string' && json.refusal) {
        parts.push(json.refusal);
    }
    const output = Array.isArray(json?.output) ? json.output : [];
    for (const item of output) {
        if (item?.type !== 'message' || !Array.isArray(item.content)) continue;
        for (const part of item.content) {
            if (part?.type === 'refusal' && typeof part.refusal === 'string' && part.refusal) {
                parts.push(part.refusal);
            }
        }
    }
    return parts.join('');
}

function extractTextFromResponse(json) {
    if (typeof json?.output_text === 'string' && json.output_text) {
        return json.output_text;
    }
    const output = Array.isArray(json?.output) ? json.output : [];
    let text = '';
    for (const item of output) {
        if (item?.type !== 'message') continue;
        if (typeof item.content === 'string') {
            text += item.content;
            continue;
        }
        if (Array.isArray(item.content)) {
            for (const part of item.content) {
                if ((part?.type === 'output_text' || part?.type === 'text') && typeof part.text === 'string') {
                    text += part.text;
                }
            }
        }
    }
    return text;
}

function extractReasoningSummaryParts(item) {
    if (!item || item.type !== 'reasoning' || !Array.isArray(item.summary)) return [];
    const parts = [];
    for (let index = 0; index < item.summary.length; index++) {
        const part = item.summary[index];
        if (part && typeof part === 'object' && part.type === 'summary_text' && typeof part.text === 'string') {
            parts.push({ index, text: part.text });
        } else if (typeof part === 'string') {
            parts.push({ index, text: part });
        }
    }
    return parts;
}

function extractReasoningContentParts(item) {
    if (!item || item.type !== 'reasoning' || !Array.isArray(item.content)) return [];
    const parts = [];
    for (let index = 0; index < item.content.length; index++) {
        const part = item.content[index];
        if (part && typeof part === 'object' && (part.type === 'reasoning_text' || part.type === 'text') && typeof part.text === 'string') {
            parts.push({ index, text: part.text });
        } else if (typeof part === 'string') {
            parts.push({ index, text: part });
        }
    }
    return parts;
}

export function decodeResponsesJsonPayload(json, { provider = '', model = '' } = {}) {
    if (!json || typeof json !== 'object') {
        throw new MultihogStateError('Provider sent invalid completion data.', 'PROVIDER_RESPONSE_INVALID', 502);
    }
    const errorDetail = extractProviderError(json);
    if (json.status === 'failed' || (json.error && !json.output)) {
        throw new MultihogStateError(errorDetail || 'Provider rejected the request.', 'PROVIDER_DISPATCH_FAILED', 502);
    }

    const text = extractTextFromResponse(json);
    const refusal = extractRefusalFromResponse(json);
    const output = Array.isArray(json.output) ? json.output : [];
    const toolCalls = [];
    const callItemIds = {};
    const reasoningItems = [];
    let reasoning = '';

    for (const item of output) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'function_call') {
            if (item.status === 'incomplete') continue;
            const name = String(item.name || '');
            if (!name) continue;
            const callId = String(item.call_id || item.id || '');
            if (typeof item.id === 'string' && item.id.startsWith('fc_') && callId) {
                callItemIds[callId] = item.id;
            }
            toolCalls.push({
                id: callId,
                name,
                arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
            });
        } else if (item.type === 'reasoning') {
            if ((typeof item.encrypted_content === 'string' && item.encrypted_content) || hasReplayableSummaryOrContent(item)) {
                reasoningItems.push(item);
            }
            const summaryParts = extractReasoningSummaryParts(item);
            const contentParts = extractReasoningContentParts(item);
            for (const part of (summaryParts.length ? summaryParts : contentParts)) {
                reasoning += part.text;
            }
        }
    }

    if (refusal && !text && !toolCalls.length) {
        throw new MultihogStateError(`Provider refused the request: ${refusal}`, 'PROVIDER_REFUSAL', 502);
    }

    const finishReason = json.status === 'incomplete'
        ? normalizeResponsesIncompleteReason(json.incomplete_details?.reason)
        : (toolCalls.length ? 'tool_calls' : 'stop');

    const providerContinuity = buildProviderContinuity({
        provider,
        model: String(model || json.model || ''),
        reasoningItems,
        callItemIds,
    });

    return {
        id: typeof json.id === 'string' ? json.id : '',
        model: typeof json.model === 'string' ? json.model : String(model || ''),
        created: Number.isFinite(Number(json.created_at)) ? Number(json.created_at) : Math.floor(Date.now() / 1000),
        text,
        reasoning,
        toolCalls,
        finishReason,
        rawUsage: json.usage ?? null,
        providerContinuity,
    };
}

export function createResponsesStreamDecoder({ provider = '', model = '' } = {}) {
    let terminalReceived = false;
    let emittedText = false;
    let refusalText = '';
    let rawUsage = null;
    let responseId = '';
    let responseModel = String(model || '');
    let responseCreated = Math.floor(Date.now() / 1000);
    const emittedReasoningByKey = new Map();
    const toolItems = new Map();
    const callIdToKey = new Map();
    const outputIndexToKey = new Map();
    const reasoningItemsMap = new Map();

    function captureMeta(resp) {
        if (!resp || typeof resp !== 'object') return;
        if (typeof resp.id === 'string' && resp.id) responseId = resp.id;
        if (typeof resp.model === 'string' && resp.model) responseModel = resp.model;
        if (Number.isFinite(Number(resp.created_at))) responseCreated = Number(resp.created_at);
    }

    function captureReasoningItem(item) {
        if (!item || item.type !== 'reasoning') return;
        const hasEncrypted = typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0;
        if (!hasEncrypted && !hasReplayableSummaryOrContent(item)) return;
        const key = typeof item.id === 'string' && item.id
            ? `id:${item.id}`
            : (hasEncrypted ? `enc:${item.encrypted_content}` : `raw:${JSON.stringify(item)}`);
        reasoningItemsMap.set(key, item);
    }

    function emitReasoningDelta(key, deltaText, outEvents) {
        if (!deltaText) return;
        const previous = emittedReasoningByKey.get(key) || '';
        emittedReasoningByKey.set(key, previous + deltaText);
        outEvents.push({ type: 'reasoning', text: deltaText });
    }

    function emitReasoningFull(key, fullText, outEvents) {
        if (!fullText) return;
        const previous = emittedReasoningByKey.get(key) || '';
        if (fullText === previous || previous.startsWith(fullText)) return;
        if (fullText.startsWith(previous)) {
            const suffix = fullText.slice(previous.length);
            if (suffix) {
                emittedReasoningByKey.set(key, fullText);
                outEvents.push({ type: 'reasoning', text: suffix });
            }
            return;
        }
        let overlap = Math.min(previous.length, fullText.length);
        while (overlap > 0 && !previous.endsWith(fullText.slice(0, overlap))) {
            overlap -= 1;
        }
        const suffix = fullText.slice(overlap);
        if (suffix) {
            emittedReasoningByKey.set(key, previous + suffix);
            outEvents.push({ type: 'reasoning', text: suffix });
        }
    }

    function findOrCreateToolEntry({ itemId, callId, outputIndex }) {
        let key = (itemId && toolItems.has(itemId) && itemId)
            || (callId && callIdToKey.get(callId))
            || (Number.isInteger(outputIndex) && outputIndexToKey.get(outputIndex))
            || null;
        if (!key) {
            key = itemId || callId || (Number.isInteger(outputIndex) ? `idx:${outputIndex}` : `idx:${toolItems.size}`);
        }
        let entry = toolItems.get(key);
        if (!entry) {
            entry = {
                key,
                itemId: itemId || '',
                callId: callId || itemId || '',
                outputIndex: Number.isInteger(outputIndex) ? outputIndex : toolItems.size,
                name: '',
                arguments: '',
                completed: false,
                argumentsDone: false,
            };
            toolItems.set(key, entry);
        }
        if (itemId && !entry.itemId) entry.itemId = itemId;
        if (callId && (!entry.callId || entry.callId === entry.itemId)) entry.callId = callId;
        if (Number.isInteger(outputIndex)) {
            entry.outputIndex = outputIndex;
            outputIndexToKey.set(outputIndex, key);
        }
        if (entry.callId) callIdToKey.set(entry.callId, key);
        return entry;
    }

    function reconcileCompletedItem(item, outputIndex, outEvents) {
        if (!item || typeof item !== 'object') return;
        if (item.type === 'function_call') {
            if (item.status === 'incomplete') return;
            const entry = findOrCreateToolEntry({
                itemId: typeof item.id === 'string' ? item.id : '',
                callId: typeof item.call_id === 'string' ? item.call_id : '',
                outputIndex,
            });
            if (typeof item.name === 'string' && item.name) entry.name = item.name;
            if (typeof item.arguments === 'string' && (item.arguments || !entry.arguments)) {
                entry.arguments = item.arguments;
            }
            entry.completed = true;
            return;
        }
        if (item.type === 'reasoning') {
            captureReasoningItem(item);
            const itemPrefix = typeof item.id === 'string' && item.id ? item.id : 'reasoning';
            const summaryParts = extractReasoningSummaryParts(item);
            if (summaryParts.length) {
                for (const part of summaryParts) {
                    emitReasoningFull(`${itemPrefix}:${part.index}`, part.text, outEvents);
                }
            } else {
                for (const part of extractReasoningContentParts(item)) {
                    emitReasoningFull(`${itemPrefix}:content:${part.index}`, part.text, outEvents);
                }
            }
            return;
        }
        if (item.type === 'message' && Array.isArray(item.content)) {
            for (const part of item.content) {
                if (part?.type === 'refusal' && typeof part.refusal === 'string' && part.refusal && !refusalText) {
                    refusalText += part.refusal;
                }
            }
        }
    }

    return {
        push(eventName, payload) {
            if (terminalReceived) return [];
            const parsed = asObject(payload);
            if (!parsed) return [];
            const eventType = String(eventName || parsed.type || '');
            const events = [];

            if (eventType === 'error' || (parsed.error && !parsed.response)) {
                const msg = extractProviderError(parsed) || 'Provider rejected the request.';
                throw new MultihogStateError(msg, 'PROVIDER_DISPATCH_FAILED', 502);
            }

            switch (eventType) {
                case 'response.created':
                case 'response.in_progress': {
                    captureMeta(parsed.response);
                    break;
                }
                case 'response.text.delta':
                case 'response.output_text.delta': {
                    if (typeof parsed.delta === 'string' && parsed.delta) {
                        emittedText = true;
                        events.push({ type: 'delta', text: parsed.delta });
                    }
                    break;
                }
                case 'response.refusal.delta': {
                    if (typeof parsed.delta === 'string' && parsed.delta) {
                        refusalText += parsed.delta;
                    }
                    break;
                }
                case 'response.refusal.done': {
                    if (typeof parsed.refusal === 'string' && parsed.refusal && !refusalText) {
                        refusalText = parsed.refusal;
                    }
                    break;
                }
                case 'response.reasoning_summary_text.delta': {
                    if (typeof parsed.delta === 'string' && parsed.delta) {
                        const key = `${parsed.item_id || 'reasoning'}:${parsed.summary_index ?? 0}`;
                        emitReasoningDelta(key, parsed.delta, events);
                    }
                    break;
                }
                case 'response.reasoning_text.delta':
                case 'response.reasoning.delta': {
                    if (typeof parsed.delta === 'string' && parsed.delta) {
                        const key = `${parsed.item_id || 'reasoning'}:content:${parsed.content_index ?? 0}`;
                        emitReasoningDelta(key, parsed.delta, events);
                    }
                    break;
                }
                case 'response.reasoning_text.done':
                case 'response.reasoning.done': {
                    const key = `${parsed.item_id || 'reasoning'}:content:${parsed.content_index ?? 0}`;
                    const text = typeof parsed.text === 'string' ? parsed.text : '';
                    emitReasoningFull(key, text, events);
                    break;
                }
                case 'response.reasoning_summary_part.added':
                case 'response.reasoning_summary_text.done':
                case 'response.reasoning_summary_part.done': {
                    const key = `${parsed.item_id || 'reasoning'}:${parsed.summary_index ?? 0}`;
                    const text = typeof parsed.text === 'string'
                        ? parsed.text
                        : (parsed.part?.type === 'summary_text' && typeof parsed.part.text === 'string' ? parsed.part.text : '');
                    emitReasoningFull(key, text, events);
                    break;
                }
                case 'response.output_item.added': {
                    const item = asObject(parsed.item);
                    if (item?.type === 'function_call') {
                        const entry = findOrCreateToolEntry({
                            itemId: typeof item.id === 'string' ? item.id : '',
                            callId: typeof item.call_id === 'string' ? item.call_id : '',
                            outputIndex: parsed.output_index,
                        });
                        if (typeof item.name === 'string' && item.name) entry.name = item.name;
                        if (typeof item.arguments === 'string' && item.arguments) entry.arguments = item.arguments;
                    }
                    break;
                }
                case 'response.function_call_arguments.delta': {
                    if (typeof parsed.delta === 'string' && parsed.delta) {
                        const entry = findOrCreateToolEntry({
                            itemId: typeof parsed.item_id === 'string' ? parsed.item_id : '',
                            callId: typeof parsed.call_id === 'string' ? parsed.call_id : '',
                            outputIndex: parsed.output_index,
                        });
                        entry.arguments += parsed.delta;
                    }
                    break;
                }
                case 'response.function_call_arguments.done': {
                    const entry = findOrCreateToolEntry({
                        itemId: typeof parsed.item_id === 'string' ? parsed.item_id : '',
                        callId: typeof parsed.call_id === 'string' ? parsed.call_id : '',
                        outputIndex: parsed.output_index,
                    });
                    if (typeof parsed.name === 'string' && parsed.name && !entry.name) {
                        entry.name = parsed.name;
                    }
                    if (typeof parsed.arguments === 'string') {
                        entry.arguments = parsed.arguments;
                    }
                    entry.argumentsDone = true;
                    break;
                }
                case 'response.output_item.done': {
                    const item = asObject(parsed.item);
                    if (item?.type === 'function_call') {
                        const entry = findOrCreateToolEntry({
                            itemId: typeof item.id === 'string' ? item.id : '',
                            callId: typeof item.call_id === 'string' ? item.call_id : '',
                            outputIndex: parsed.output_index,
                        });
                        if (typeof item.name === 'string' && item.name) entry.name = item.name;
                        if (typeof item.arguments === 'string' && (item.arguments || !entry.arguments)) {
                            entry.arguments = item.arguments;
                        }
                        entry.completed = item.status !== 'incomplete';
                    } else if (item?.type === 'reasoning') {
                        captureReasoningItem(item);
                        const itemPrefix = typeof item.id === 'string' && item.id ? item.id : 'reasoning';
                        const summaryParts = extractReasoningSummaryParts(item);
                        if (summaryParts.length) {
                            for (const part of summaryParts) {
                                emitReasoningFull(`${itemPrefix}:${part.index}`, part.text, events);
                            }
                        } else {
                            for (const part of extractReasoningContentParts(item)) {
                                emitReasoningFull(`${itemPrefix}:content:${part.index}`, part.text, events);
                            }
                        }
                    } else if (item?.type === 'message' && Array.isArray(item.content)) {
                        for (const part of item.content) {
                            if (part?.type === 'refusal' && typeof part.refusal === 'string' && part.refusal && !refusalText) {
                                refusalText += part.refusal;
                            }
                        }
                    }
                    break;
                }
                case 'response.failed': {
                    const resp = asObject(parsed.response);
                    const msg = extractProviderError(resp) || extractProviderError(parsed) || 'Provider reported that model generation failed.';
                    throw new MultihogStateError(msg, 'PROVIDER_DISPATCH_FAILED', 502);
                }
                case 'response.completed':
                case 'response.incomplete': {
                    terminalReceived = true;
                    const resp = asObject(parsed.response);
                    captureMeta(resp);
                    if (resp?.status === 'failed') {
                        const msg = extractProviderError(resp) || 'Provider reported that model generation failed.';
                        throw new MultihogStateError(msg, 'PROVIDER_DISPATCH_FAILED', 502);
                    }
                    if (resp?.usage !== undefined) {
                        rawUsage = resp.usage;
                    }
                    if (resp && Array.isArray(resp.output)) {
                        for (let index = 0; index < resp.output.length; index++) {
                            reconcileCompletedItem(resp.output[index], index, events);
                        }
                    }
                    if (!refusalText && resp) {
                        refusalText = extractRefusalFromResponse(resp);
                    }

                    const completedToolCalls = [...toolItems.values()]
                        .filter(entry => entry.name && (entry.completed || entry.argumentsDone))
                        .sort((a, b) => a.outputIndex - b.outputIndex);

                    if (!emittedText && !refusalText && resp) {
                        const fallbackText = extractTextFromResponse(resp);
                        if (fallbackText) {
                            emittedText = true;
                            events.push({ type: 'delta', text: fallbackText });
                        }
                    }

                    if (refusalText && !emittedText && !completedToolCalls.length) {
                        throw new MultihogStateError(`Provider refused the request: ${refusalText}`, 'PROVIDER_REFUSAL', 502);
                    }

                    const callItemIds = {};
                    for (const entry of completedToolCalls) {
                        const callId = entry.callId || entry.itemId;
                        if (entry.itemId && entry.itemId.startsWith('fc_') && callId) {
                            callItemIds[callId] = entry.itemId;
                        }
                        events.push({
                            type: 'tool_call',
                            id: callId,
                            name: entry.name,
                            arguments: entry.arguments || '{}',
                        });
                    }

                    const isIncomplete = eventType === 'response.incomplete' || resp?.status === 'incomplete';
                    const finishReason = isIncomplete
                        ? normalizeResponsesIncompleteReason(resp?.incomplete_details?.reason)
                        : (completedToolCalls.length ? 'tool_calls' : 'stop');

                    const providerContinuity = buildProviderContinuity({
                        provider,
                        model: String(model || responseModel || ''),
                        reasoningItems: [...reasoningItemsMap.values()],
                        callItemIds,
                    });

                    events.push({
                        type: 'done',
                        finishReason,
                        ...(providerContinuity ? { providerContinuity } : {}),
                    });
                    break;
                }
            }

            return events;
        },

        finish() {
            if (!terminalReceived) {
                throw new MultihogStateError('Provider disconnected before completing the reply.', 'PROVIDER_STREAM_INCOMPLETE', 502);
            }
        },

        getState() {
            return {
                terminalReceived,
                rawUsage,
                responseId,
                responseModel,
                responseCreated,
            };
        },
    };
}

export function responsesDecodedToChatCompletionJson(decoded, { model = '' } = {}) {
    const message = {
        role: 'assistant',
        content: decoded.text || (decoded.toolCalls.length ? null : ''),
    };
    if (decoded.reasoning) {
        message.reasoning_content = decoded.reasoning;
        message.reasoning = decoded.reasoning;
    }
    if (decoded.toolCalls.length) {
        message.tool_calls = decoded.toolCalls.map(call => ({
            id: call.id,
            type: 'function',
            function: {
                name: call.name,
                arguments: call.arguments,
            },
        }));
    }
    const usage = normalizeResponsesUsageToChatUsage(decoded.rawUsage);
    return {
        id: decoded.id || `chatcmpl_${Date.now()}`,
        object: 'chat.completion',
        created: decoded.created || Math.floor(Date.now() / 1000),
        model: decoded.model || model,
        choices: [{
            index: 0,
            message,
            finish_reason: decoded.finishReason || 'stop',
        }],
        ...(usage ? { usage } : {}),
    };
}

export function createResponsesToChatSseTranslator({ model = '', id = '', created } = {}) {
    const chunkId = id || `chatcmpl_${Date.now()}`;
    const chunkCreated = Number.isFinite(Number(created)) ? Number(created) : Math.floor(Date.now() / 1000);
    let toolCallIndex = 0;

    function chunk(delta, finishReason = null, extra = {}) {
        return `data: ${JSON.stringify({
            id: chunkId,
            object: 'chat.completion.chunk',
            created: chunkCreated,
            model,
            choices: [{
                index: 0,
                delta,
                finish_reason: finishReason,
            }],
            ...extra,
        })}\n\n`;
    }

    return {
        formatEvent(event, rawUsage = null) {
            if (!event || typeof event !== 'object') return [];
            if (event.type === 'delta' && event.text) {
                return [chunk({ content: event.text })];
            }
            if (event.type === 'reasoning' && event.text) {
                return [chunk({ reasoning_content: event.text, reasoning: event.text })];
            }
            if (event.type === 'tool_call') {
                const index = toolCallIndex++;
                return [chunk({
                    tool_calls: [{
                        index,
                        id: event.id,
                        type: 'function',
                        function: {
                            name: event.name,
                            arguments: event.arguments,
                        },
                    }],
                })];
            }
            if (event.type === 'done') {
                const usage = normalizeResponsesUsageToChatUsage(rawUsage);
                return [
                    chunk({}, event.finishReason || 'stop', usage ? { usage } : {}),
                    'data: [DONE]\n\n',
                ];
            }
            return [];
        },

        formatError(message, { type = 'api_error' } = {}) {
            return `data: ${JSON.stringify({
                error: {
                    message: String(message || 'Unknown error occurred'),
                    ...(type ? { type } : {}),
                },
            })}\n\n`;
        },
    };
}

function redactResponsesTracePart(part) {
    if (!part || typeof part !== 'object') return part;
    if (part.type === 'input_audio') {
        return {
            type: 'input_audio',
            input_audio: {
                format: part.input_audio?.format,
                data: '[inline audio omitted]',
            },
        };
    }
    if (part.type === 'input_image') {
        const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
        if (typeof url === 'string' && url.startsWith('data:')) {
            return typeof part.image_url === 'string'
                ? { ...part, image_url: '[inline media omitted]' }
                : { ...part, image_url: { ...part.image_url, url: '[inline media omitted]' } };
        }
        return part;
    }
    if (part.type === 'input_file') {
        if (part.file_data) {
            return { ...part, file_data: '[inline file omitted]' };
        }
        return part;
    }
    if (['image_url', 'video_url'].includes(part.type)) {
        const url = typeof part[part.type] === 'string' ? part[part.type] : part[part.type]?.url;
        if (typeof url === 'string' && url.startsWith('data:')) {
            return typeof part[part.type] === 'string'
                ? { ...part, [part.type]: '[inline media omitted]' }
                : { ...part, [part.type]: { ...part[part.type], url: '[inline media omitted]' } };
        }
        return part;
    }
    return part;
}

export function redactResponsesBodyForTrace(body) {
    if (!body || typeof body !== 'object' || !Array.isArray(body.input)) return body;
    const input = body.input.map(item => {
        if (!item || typeof item !== 'object') return item;
        if (item.type === 'reasoning') {
            return {
                type: 'reasoning',
                ...(item.id ? { id: item.id } : {}),
                ...(Array.isArray(item.summary) && item.summary.length ? { summary: item.summary } : {}),
                ...(Array.isArray(item.content) && item.content.length ? { content: item.content } : {}),
                ...(typeof item.encrypted_content === 'string' && item.encrypted_content
                    ? { encrypted_content: '[encrypted reasoning omitted]' }
                    : {}),
                ...(typeof item.signature === 'string' && item.signature
                    ? { signature: '[reasoning signature omitted]' }
                    : {}),
            };
        }
        if (Array.isArray(item.content)) {
            return {
                ...item,
                content: item.content.map(redactResponsesTracePart),
            };
        }
        if (item.type === 'function_call_output' && Array.isArray(item.output)) {
            return {
                ...item,
                output: item.output.map(redactResponsesTracePart),
            };
        }
        return item;
    });
    return { ...body, input };
}
