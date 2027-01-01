import { composeNarratorMessages } from '../../public/scripts/multihog/prompt-snapshot.js';
import { OPENROUTER_HEADERS } from '../constants.js';
import { SECRET_KEYS } from '../secret-keys.js';
import { color, getConfigValue } from '../util.js';
import { MultihogStateError } from './errors.js';
import crypto from 'node:crypto';
import { measureProviderRequest, normalizeProviderUsage } from './provider-accounting.js';
import { observeProviderUsage } from './provider-usage-observer.js';
import { sanitizeProviderErrorBody } from './provider-error-body.js';
import {
    OPENAI_API_FORMATS,
    normalizeApiFormat,
    resolveResponsesEndpointUrl,
    supportsResponsesApiFormat,
} from '../../public/scripts/multihog/api-format.js';
import {
    buildResponsesRequestBody,
    createResponsesStreamDecoder,
    decodeResponsesJsonPayload,
    parseSseFrameWithEvent,
    redactResponsesBodyForTrace,
} from '../openai-responses-adapter.js';
import {
    buildChatReasoningContinuity,
    collectReasoningDetails,
    extractVisibleReasoningFromDetails,
    prepareChatCompletionMessages,
    redactChatMessagesForTrace,
    shouldCaptureChatReasoningContinuity,
} from '../chat-reasoning-replay.js';
import { mergeExtraRequestParams } from '../../public/scripts/multihog/extra-request-params.js';
import { resolveOutboundTopP, sanitizeOutboundTopP } from '../../public/scripts/multihog/top-p.js';

const PROVIDER_CHAT_URLS = Object.freeze({
    openai: 'https://api.openai.com/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    groq: 'https://api.groq.com/openai/v1/chat/completions',
    deepseek: 'https://api.deepseek.com/chat/completions',
    mistralai: 'https://api.mistral.ai/v1/chat/completions',
    togetherai: 'https://api.together.xyz/v1/chat/completions',
    fireworks: 'https://api.fireworks.ai/inference/v1/chat/completions',
    xai: 'https://api.x.ai/v1/chat/completions',
    moonshot: 'https://api.moonshot.ai/v1/chat/completions',
    aimlapi: 'https://api.aimlapi.com/v1/chat/completions',
    electronhub: 'https://api.electronhub.ai/v1/chat/completions',
    nanogpt: 'https://nano-gpt.com/api/v1/chat/completions',
    chutes: 'https://llm.chutes.ai/v1/chat/completions',
    pollinations: 'https://gen.pollinations.ai/v1/chat/completions',
    siliconflow: 'https://api.siliconflow.com/v1/chat/completions',
    custom: '',
});

const SENSITIVE_HEADER_NAMES = Object.freeze(['authorization', 'x-api-key', 'api-key', 'cookie']);
// Documented top-level OpenAI request fields used by Multihog, per API format.
const OPENAI_CHAT_REQUEST_FIELDS = new Set([
    'model', 'messages', 'stream', 'stream_options', 'max_completion_tokens',
    'temperature', 'top_p', 'presence_penalty', 'frequency_penalty', 'response_format', 'tools',
    'stop', 'verbosity',
]);
const OPENAI_RESPONSES_REQUEST_FIELDS = new Set([
    'model', 'input', 'instructions', 'store', 'stream', 'include', 'max_output_tokens',
    'temperature', 'top_p', 'reasoning', 'user', 'text', 'tools', 'tool_choice',
]);
const PROVIDER_TIMEOUT_MS = 180_000;
// Streaming requests are bounded by inactivity (any bytes reset it) plus a hard ceiling,
// so slow reasoning models that keep the connection busy are not cut off at a fixed total.
const PROVIDER_STREAM_IDLE_MS = 180_000;
const PROVIDER_STREAM_MAX_MS = 30 * 60_000;
const SSE_DONE = Symbol('provider stream completed');
const LOG_PROVIDER_REQUESTS = process.env.NODE_ENV !== 'test'
    && getConfigValue('logging.multihogProviderRequests', true, 'boolean') !== false;
const LOG_PROVIDER_REQUEST_BODIES = LOG_PROVIDER_REQUESTS
    && getConfigValue('logging.multihogProviderRequestBodies', false, 'boolean');
const MAX_TRACE_SECTION = 128 * 1024;

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const PROVIDER_REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/** Normalize stored profiles defensively, including snapshots created by older clients. */
export function normalizeProviderReasoning(value) {
    const source = asObject(value);
    const reasoning = {};
    const rawBudget = Number(source.budget ?? source.max_tokens);
    if (Number.isSafeInteger(rawBudget) && rawBudget > 0) {
        reasoning.budget = rawBudget;
    } else {
        const effort = String(source.effort || '').trim().toLowerCase();
        if (effort === 'min') reasoning.effort = 'minimal';
        else if (PROVIDER_REASONING_EFFORTS.has(effort)) reasoning.effort = effort;
    }
    if (source.exclude != null) reasoning.exclude = Boolean(source.exclude);
    return reasoning;
}

function secretValues(secrets) {
    return Object.values(asObject(secrets))
        .map(value => String(value || ''))
        .filter(Boolean);
}

function secretSpellings(secrets) {
    return [...new Set(secretValues(secrets).flatMap(secret => [
        secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret),
    ]))].sort((a, b) => b.length - a.length);
}

/** Replace resolved secret material so it cannot leak through errors or events. */
export function redactSecrets(value, secrets) {
    const needles = secretSpellings(secrets);
    if (!needles.length) return value;
    const replace = text => needles.reduce((result, secret) => result.split(secret).join('[redacted]'), String(text));
    const redact = child => {
        if (typeof child === 'string') return replace(child);
        if (!child || typeof child !== 'object') return child;
        if (Array.isArray(child)) return child.map(redact);
        return Object.fromEntries(Object.entries(child).map(([key, item]) => [replace(key), redact(item)]));
    };
    return redact(value);
}

/** Hold only a trailing partial credential, which may finish in the next SSE frame. */
function createStreamRedactor(secrets) {
    const needles = secretSpellings(secrets);
    if (!needles.length) return value => value;
    const fullMatch = new RegExp(needles.map(value => RegExp.escape(value)).join('|'), 'g');
    let pending = '';
    return (text, done = false) => {
        let tail = pending + text;
        let safe = '';
        let end = 0;
        for (const match of tail.matchAll(fullMatch)) {
            safe += tail.slice(end, match.index) + '[redacted]';
            end = match.index + match[0].length;
        }
        tail = tail.slice(end);
        pending = '';
        if (!done) {
            for (let length = Math.min(tail.length, needles[0].length - 1); length > 0; length--) {
                const suffix = tail.slice(-length);
                if (!needles.some(secret => secret.startsWith(suffix))) continue;
                pending = suffix;
                tail = tail.slice(0, -length);
                break;
            }
        }
        return safe + tail;
    };
}

export function resolveGenerationSecrets(directories, secretRefs, { readSecret } = {}) {
    if (typeof readSecret !== 'function') {
        throw new MultihogStateError('A server secret reader is required.', 'PROVIDER_SECRET_READER_REQUIRED', 500);
    }
    const refs = asObject(secretRefs);
    const secrets = {};
    const missing = [];
    for (const [name, reference] of Object.entries(refs)) {
        const key = typeof reference === 'string' ? reference : reference?.key;
        const id = typeof reference === 'object' && reference ? reference.id : null;
        let value;
        try {
            value = key ? String(readSecret(directories, key, id) || '') : '';
        } catch {
            throw new MultihogStateError('The server secret authority is unavailable.', 'PROVIDER_SECRET_UNAVAILABLE', 503);
        }
        // Native Custom connections use the active key when one exists. A named key remains required.
        if (value) secrets[name] = value;
        else if (!(name === 'apiKey' && key === SECRET_KEYS.CUSTOM && !id)) missing.push(name);
    }
    if (missing.length) {
        throw new MultihogStateError('A referenced generation secret is missing on the server.',
            'PROVIDER_SECRET_MISSING', 409, { fields: missing });
    }
    return secrets;
}

export { composeNarratorMessages };

export function resolveProviderEndpoint(profile) {
    const snapshot = asObject(profile);
    const provider = String(snapshot.provider || '').trim().toLowerCase();
    const config = asObject(snapshot.config);
    const configured = String(config.endpoint || config.chatUrl || '').trim();
    const useResponses = supportsResponsesApiFormat(provider)
        && normalizeApiFormat(config.apiFormat) === OPENAI_API_FORMATS.RESPONSES;
    if (configured) {
        return useResponses ? resolveResponsesEndpointUrl(configured, { provider }) : configured;
    }
    if (!provider || provider === 'unconfigured') {
        throw new MultihogStateError('Generation has no provider configured.', 'PROVIDER_UNCONFIGURED', 409);
    }
    const url = useResponses ? resolveResponsesEndpointUrl('', { provider }) : PROVIDER_CHAT_URLS[provider];
    if (url === undefined) {
        throw new MultihogStateError(`Unsupported generation provider: ${provider}.`, 'PROVIDER_UNSUPPORTED', 400);
    }
    if (!url) {
        throw new MultihogStateError('A custom provider requires an endpoint.', 'PROVIDER_ENDPOINT_REQUIRED', 400);
    }
    return url;
}

export function buildProviderRequest({ profile, secrets = {}, messages, tools = [], stream, responseFormat }) {
    const snapshot = asObject(profile);
    const provider = String(snapshot.provider || '').trim().toLowerCase();
    const config = asObject(snapshot.config);
    const url = resolveProviderEndpoint(snapshot);
    const model = String(config.model || '').trim();
    if (!model) throw new MultihogStateError('Generation profile is missing a model.', 'PROVIDER_MODEL_REQUIRED', 400);
    const apiKey = secrets.apiKey || secrets.key;
    const headers = {
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        'Content-Type': 'application/json',
        ...asObject(config.headers),
    };
    if (provider === 'openrouter') {
        Object.assign(headers, OPENROUTER_HEADERS);
    }
    if (provider !== 'custom'
        && !String(headers.Authorization || '').replace(/^Bearer\s+/i, '').trim()) {
        throw new MultihogStateError('Generation profile is missing an API key reference.', 'PROVIDER_SECRET_MISSING', 409);
    }
    const requestTools = tools.length ? tools : (Array.isArray(config.tools) ? config.tools : []);
    // Presets can carry top_k across providers. Only forward it on explicit opt-in.
    const topK = provider !== 'openai' && config.sendTopK === true ? config.top_k : undefined;
    const useResponses = supportsResponsesApiFormat(provider)
        && normalizeApiFormat(config.apiFormat) === OPENAI_API_FORMATS.RESPONSES;
    if (useResponses) {
        const maxTokens = config.max_tokens != null && Number.isFinite(Number(config.max_tokens)) && Number(config.max_tokens) > 0
            ? Number(config.max_tokens)
            : undefined;
        const reasoning = normalizeProviderReasoning(config.reasoning);
        const body = buildResponsesRequestBody({
            provider,
            model,
            messages: messages || [],
            // Preserve optional arguments such as RollTheDice.compare on Responses.
            tools: requestTools.map(tool => {
                const fn = tool?.function;
                const schema = fn?.parameters;
                if (fn?.strict !== undefined || !schema?.properties
                    || Object.keys(schema.properties).every(key => schema.required?.includes(key))) return tool;
                return { ...tool, function: { ...fn, strict: false } };
            }),
            stream: stream == null ? true : Boolean(stream),
            maxTokens,
            temperature: config.temperature,
            topP: config.top_p,
            topK,
            responseFormat: responseFormat || config.response_format,
            reasoning,
            includeReasoning: config.includeReasoning ?? (reasoning.exclude !== undefined ? !reasoning.exclude : undefined),
            toolReasoningMode: config.toolReasoningMode ?? config.tool_reasoning_mode,
            verbosity: config.verbosity,
            openrouterProvider: config.provider,
        });
        const baseBody = provider === 'openai' ? filterOpenAIRequestBody(body, OPENAI_RESPONSES_REQUEST_FIELDS) : body;
        const hasStructuredOutput = Boolean(responseFormat || config.response_format || baseBody.text?.format);
        const finalBody = sanitizeOutboundTopP(mergeExtraRequestParams(baseBody, config.extraRequestParams, {
            protectResponseFormat: hasStructuredOutput,
            additionalReservedKeys: [
                'input',
                'instructions',
                ...(hasStructuredOutput ? ['text'] : []),
            ],
        }));
        return {
            url,
            headers,
            body: finalBody,
            apiFormat: OPENAI_API_FORMATS.RESPONSES,
            publicRequest: {
                url,
                provider: snapshot.provider,
                model,
                apiFormat: OPENAI_API_FORMATS.RESPONSES,
                stream: finalBody.stream,
                messageCount: (messages || []).length,
                toolCount: requestTools.length,
            },
        };
    }
    const cleanMessages = prepareChatCompletionMessages(messages || [], {
        provider,
        model,
        config,
    });
    const body = {
        model,
        messages: cleanMessages,
        stream: stream == null ? true : Boolean(stream),
    };
    if (config.temperature != null) body.temperature = Number(config.temperature);
    if (config.max_tokens != null && Number.isFinite(Number(config.max_tokens)) && Number(config.max_tokens) > 0) {
        const tokenLimitField = provider === 'openai' ? 'max_completion_tokens' : 'max_tokens';
        body[tokenLimitField] = Number(config.max_tokens);
    }
    if (responseFormat) body.response_format = responseFormat;
    else if (config.response_format) body.response_format = config.response_format;
    if (config.provider) body.provider = config.provider;
    const reasoning = normalizeProviderReasoning(config.reasoning);
    for (const key of ['presence_penalty', 'frequency_penalty', 'min_p', 'top_a', 'repetition_penalty']) {
        if (config[key] != null && Number.isFinite(Number(config[key]))) body[key] = Number(config[key]);
    }
    const topP = resolveOutboundTopP(config.top_p, { reasoning });
    if (topP !== undefined) body.top_p = topP;
    if (topK != null && Number.isFinite(Number(topK))) body.top_k = Number(topK);
    if (Array.isArray(config.stop) && config.stop.length) {
        body.stop = config.stop.filter(item => typeof item === 'string' && item.length > 0).slice(0, 16);
    }
    const verbosity = String(config.verbosity || '').trim().toLowerCase();
    if (verbosity && verbosity !== 'auto' && ['openai', 'openrouter', 'custom'].includes(provider)) {
        body.verbosity = verbosity;
    }
    if (provider === 'openrouter') {
        if (reasoning.budget > 0) {
            body.reasoning = {
                max_tokens: reasoning.budget,
                ...(reasoning.exclude !== undefined ? { exclude: reasoning.exclude } : {}),
            };
        } else {
            body.reasoning = Object.keys(reasoning).length
                ? reasoning
                : { exclude: config.includeReasoning !== true };
        }
        if (config.enable_web_search === true && !/:online$/i.test(model)) {
            body.plugins = [{ id: 'web' }];
        }
        if (config.middleout === 'on') body.transforms = ['middle-out'];
        else if (config.middleout === 'off') body.transforms = [];
    } else if (provider === 'custom') {
        if (reasoning.budget > 0) body.reasoning_budget = reasoning.budget;
        else if (reasoning.effort) body.reasoning_effort = reasoning.effort;
    }
    if (requestTools.length) body.tools = requestTools;
    if (body.stream && provider === 'openai') body.stream_options = { include_usage: true };
    const baseBody = provider === 'openai' ? filterOpenAIRequestBody(body, OPENAI_CHAT_REQUEST_FIELDS) : body;
    const hasStructuredOutput = Boolean(responseFormat || config.response_format);
    const finalBody = sanitizeOutboundTopP(mergeExtraRequestParams(baseBody, config.extraRequestParams, {
        protectResponseFormat: hasStructuredOutput,
    }));
    return {
        url,
        headers,
        body: finalBody,
        publicRequest: {
            url,
            provider: snapshot.provider,
            model,
            stream: finalBody.stream,
            messageCount: cleanMessages.length,
            toolCount: requestTools.length,
        },
    };
}

function filterOpenAIRequestBody(body, allowedFields) {
    return Object.fromEntries(Object.entries(body).filter(([field]) => allowedFields.has(field)));
}

function collectToolCalls(existing, deltas) {
    const calls = existing.slice();
    for (const delta of deltas || []) {
        const index = Number.isInteger(delta.index) ? delta.index : calls.length;
        const current = calls[index] || { id: '', name: '', arguments: '' };
        if (delta.id) current.id = String(delta.id);
        if (delta.function?.name) current.name = String(delta.function.name);
        if (delta.function?.arguments) current.arguments += String(delta.function.arguments);
        calls[index] = current;
    }
    return calls;
}

export function extractCompletionText(content) {
    if (content == null) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(extractCompletionText).join('');
    if (typeof content === 'object') {
        if (content.text != null) return String(content.text);
        if (content.content != null) return extractCompletionText(content.content);
    }
    return '';
}

function redactReasoningDetailsSecrets(details, secrets) {
    if (!Array.isArray(details) || !details.length) return [];
    return details.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const copy = { ...item };
        if (typeof copy.text === 'string') copy.text = redactSecrets(copy.text, secrets);
        if (typeof copy.summary === 'string') copy.summary = redactSecrets(copy.summary, secrets);
        return copy;
    });
}

function completionEvents(message, finishReason) {
    const events = [];
    const text = extractCompletionText(message?.content);
    const rawReasoning = message?.reasoning_content || message?.reasoning || '';
    const reasoning = rawReasoning
        ? String(rawReasoning)
        : extractVisibleReasoningFromDetails(message?.reasoning_details);
    if (text) events.push({ type: 'delta', text });
    if (reasoning) events.push({ type: 'reasoning', text: reasoning });
    for (const call of message?.tool_calls || []) {
        events.push({
            type: 'tool_call',
            id: String(call.id || ''),
            name: String(call.function?.name || call.name || ''),
            arguments: String(call.function?.arguments || call.arguments || ''),
        });
    }
    events.push({ type: 'done', finishReason: finishReason || 'stop' });
    return events;
}

function redactCompletionEvent(event, secrets) {
    return Object.fromEntries(Object.entries(event).map(([key, value]) => [key, key === 'type' ? value : redactSecrets(value, secrets)]));
}

function verifyCompletionPayload(payload, secrets) {
    if (payload?.error) {
        throw new MultihogStateError(redactSecrets(String(payload.error.message || 'Provider rejected the request.'), secrets),
            'PROVIDER_DISPATCH_FAILED', 502);
    }
    if (payload?.choices?.[0]?.finish_reason === 'error') {
        throw new MultihogStateError('The provider reported that model generation failed.', 'PROVIDER_DISPATCH_FAILED', 502);
    }
}

async function* readSseEvents(response, onActivity) {
    const stream = response.body;
    if (!stream) throw new MultihogStateError('Provider stream has no body.', 'PROVIDER_STREAM_INCOMPLETE', 502);
    // Native fetch yields Uint8Array, not Buffer. Keep decoder state across
    // chunks so a network boundary cannot corrupt a multibyte character.
    const decoder = new TextDecoder();
    let buffer = '';
    // Do not await ReadableStream tee cancellation: the telemetry branch may
    // still be reading a usage trailer after foreground completion.
    try {
        for await (const chunk of (stream.values?.({ preventCancel: true }) || stream)) {
            onActivity?.();
            buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
            const parts = buffer.split(/\r?\n\r?\n/);
            buffer = parts.pop() ?? '';
            for (const part of parts) {
                const frame = parseSseFrameWithEvent(part);
                if (frame != null) yield frame;
                if (frame?.done) return;
            }
        }
        // Some compatible endpoints omit the last blank line. Do not drop a valid
        // terminal frame, but never infer completion from transport EOF alone.
        buffer += decoder.decode();
        const frame = parseSseFrameWithEvent(buffer);
        if (frame != null) yield frame;
    } finally {
        if (stream.cancel && !stream.locked) void stream.cancel().catch(() => {});
    }
}

async function* readSse(response, onActivity) {
    for await (const frame of readSseEvents(response, onActivity)) {
        yield frame.done ? SSE_DONE : frame.payload;
    }
}

function publicHeaders(headers) {
    const visible = {};
    for (const [name, value] of Object.entries(asObject(headers))) {
        visible[name] = SENSITIVE_HEADER_NAMES.includes(name.toLowerCase()) ? '[redacted]' : value;
    }
    return visible;
}

function redactedEndpoint(value) {
    try {
        const url = new URL(String(value || ''));
        if (url.username) url.username = '[redacted]';
        if (url.password) url.password = '[redacted]';
        for (const name of [...url.searchParams.keys()]) {
            if (/(?:key|secret|token|password|auth|signature)/i.test(name)) url.searchParams.set(name, '[redacted]');
        }
        return url.toString();
    } catch {
        return '[invalid endpoint]';
    }
}

/** Show request text and shape without credentials or inline media bytes. */
export function providerRequestTrace(request, prepared, secrets = {}) {
    const body = prepared?.body || {};
    if (Array.isArray(body.input)) {
        return redactSecrets({
            purpose: String(request?.purpose || 'generation'),
            runId: request?.runId || null,
            jobId: request?.jobId || null,
            url: redactedEndpoint(prepared?.url),
            provider: prepared?.publicRequest?.provider || null,
            model: prepared?.publicRequest?.model || null,
            body: redactResponsesBodyForTrace(body),
        }, secrets);
    }
    const messages = redactChatMessagesForTrace(body.messages);
    return redactSecrets({
        purpose: String(request?.purpose || 'generation'),
        runId: request?.runId || null,
        jobId: request?.jobId || null,
        url: redactedEndpoint(prepared?.url),
        provider: prepared?.publicRequest?.provider || null,
        model: prepared?.publicRequest?.model || null,
        body: messages ? { ...body, messages } : body,
    }, secrets);
}

function terminalText(text) {
    return text.replace(/\r\n/g, '\n').replace(/\p{Cc}/gu, character =>
        character === '\n' || character === '\t' ? character : `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function formatProviderRequestTrace(trace) {
    const { body: rawBody, ...metadata } = trace;
    if (Array.isArray(rawBody?.input)) {
        const { input, instructions, ...body } = rawBody;
        const blocks = [color.cyan(`[Multihog Generation] ${terminalText(metadata.purpose)} provider request`),
            terminalText(JSON.stringify({ ...metadata, body }, null, 2))];
        if (typeof instructions === 'string' && instructions) {
            blocks.push([
                color.cyan('--- Instructions ---'),
                color.green(terminalText(instructions)),
            ].join('\n'));
        }
        for (const [index, item] of input.entries()) {
            const label = item?.role || item?.type || 'unknown';
            const { content, ...fields } = item || {};
            delete fields.role;
            const lines = [color.cyan(`--- Input ${index + 1} · ${terminalText(String(label))} ---`)];
            if (Object.keys(fields).length) lines.push(terminalText(JSON.stringify(fields, null, 2)));
            if (Array.isArray(content)) {
                for (const part of content) {
                    if (['text', 'input_text', 'output_text'].includes(part?.type) && typeof part.text === 'string') {
                        const { type, text, ...options } = part;
                        if (Object.keys(options).length) lines.push(terminalText(JSON.stringify({ type, ...options }, null, 2)));
                        lines.push(color.green(terminalText(text)));
                    } else lines.push(terminalText(JSON.stringify(part ?? null, null, 2)));
                }
            } else if (typeof content === 'string') {
                lines.push(color.green(terminalText(content)));
            } else if (content !== undefined) {
                lines.push(terminalText(JSON.stringify(content, null, 2)));
            }
            blocks.push(lines.join('\n'));
        }
        return blocks.join('\n\n');
    }
    const { body: { messages, ...body }, ...restMetadata } = trace;
    const blocks = [color.cyan(`[Multihog Generation] ${terminalText(restMetadata.purpose)} provider request`),
        terminalText(JSON.stringify({ ...restMetadata, body }, null, 2))];
    for (const [index, message] of (messages || []).entries()) {
        const { role, content, ...fields } = message;
        const lines = [color.cyan(`--- Message ${index + 1} · ${terminalText(String(role ?? 'unknown'))} ---`)];
        if (Object.keys(fields).length) lines.push(terminalText(JSON.stringify(fields, null, 2)));
        if (Array.isArray(content)) {
            for (const part of content) {
                if (part?.type === 'text' && typeof part.text === 'string') {
                    const { type, text, ...options } = part;
                    if (Object.keys(options).length) lines.push(terminalText(JSON.stringify({ type, ...options }, null, 2)));
                    lines.push(color.green(terminalText(text)));
                } else lines.push(terminalText(JSON.stringify(part ?? null, null, 2)));
            }
        } else if (typeof content === 'string') {
            lines.push(color.green(terminalText(content)));
        } else if (content !== undefined) {
            lines.push(terminalText(JSON.stringify(content, null, 2)));
        }
        blocks.push(lines.join('\n'));
    }
    return blocks.join('\n\n');
}

function logProviderRequest(request, prepared, secrets, requestId) {
    const metadata = redactSecrets(`${request.purpose || 'generation'} provider request (${prepared.publicRequest.provider}/${prepared.body.model}, request ${requestId}, run ${request.runId || '-'}, job ${request.jobId || '-'})`, secrets);
    console.info(color.cyan(`[Multihog Generation] ${terminalText(metadata)}`));
    if (LOG_PROVIDER_REQUEST_BODIES) console.info(formatProviderRequestTrace(providerRequestTrace(request, prepared, secrets)));
}

function appendTraceText(current, next) {
    if (current.length > MAX_TRACE_SECTION) return current;
    return current + next.slice(0, MAX_TRACE_SECTION + 1 - current.length);
}

function formatTraceSection(label, value) {
    if (!value) return '';
    return `${label}\n${value.slice(0, MAX_TRACE_SECTION)}${value.length > MAX_TRACE_SECTION ? '\n[terminal output truncated]' : ''}`;
}

function formatColoredTraceSection(label, value, paint) {
    const section = formatTraceSection(label, value);
    return section ? paint(terminalText(section)) : '';
}

export function formatProviderResponseTrace({
    purpose = 'generation',
    requestId,
    jobId = '-',
    finishReason = 'incomplete',
    reasoning = '',
    toolCalls = '',
    content = '',
} = {}) {
    const header = color.magenta(terminalText(
        `[Multihog Generation] ${purpose || 'generation'} provider response (request ${requestId}, job ${jobId || '-'}, finish ${finishReason || 'incomplete'})`,
    ));
    const sections = [
        formatColoredTraceSection('Assistant reasoning', reasoning, color.gray),
        formatColoredTraceSection('Tool calls', toolCalls, color.yellow),
        formatColoredTraceSection('Assistant text', content, color.magentaBright),
    ].filter(Boolean);
    const body = sections.length ? sections.join('\n\n') : color.gray('(no assistant text or tool calls)');
    return `${header}\n${body}`;
}

export function logNarratorToolResult({ runId, jobId, call, result, error, failed = false, secrets = {}, logProviderTraffic = LOG_PROVIDER_REQUESTS }) {
    if (!logProviderTraffic) return;
    const callArgs = typeof call?.arguments === 'string' ? call.arguments : JSON.stringify(call?.arguments ?? {});
    const callText = `${call?.name || 'unknown'} (${call?.id || 'no ID'})\n${callArgs}`;
    const resultText = error
        ? String(error?.message || error)
        : (typeof result === 'string' ? result : JSON.stringify(result ?? null));
    const status = error || failed ? 'failed' : 'ok';
    const header = `[Multihog Generation] narrator tool result (run ${runId || '-'}, job ${jobId || '-'}, status ${status})`;
    const body = [
        formatTraceSection('Tool call', callText),
        formatTraceSection(error ? 'Tool error' : 'Tool result', resultText),
    ].filter(Boolean).join('\n\n');
    const paint = error || failed ? color.red : color.yellow;
    console.info(paint(terminalText(redactSecrets(`${header}\n${body}`, secrets))));
}

async function* traceProviderResponse(events, request, requestId, { logProviderTraffic = true, onIoLog = null, secrets = {} } = {}) {
    let reasoning = '';
    let content = '';
    let toolCalls = '';
    let finishReason;
    try {
        for await (const event of events) {
            if (event.type === 'reasoning') reasoning = appendTraceText(reasoning, event.text);
            if (event.type === 'delta') content = appendTraceText(content, event.text);
            if (event.type === 'tool_call') toolCalls = appendTraceText(toolCalls, `${event.name} (${event.id || 'no ID'})\n${event.arguments}\n`);
            if (event.type === 'done') finishReason = event.finishReason;
            yield event;
        }
    } finally {
        if (logProviderTraffic && (finishReason || reasoning || content || toolCalls)) {
            console.info(formatProviderResponseTrace({
                purpose: request.purpose,
                requestId,
                jobId: request.jobId,
                finishReason,
                reasoning,
                toolCalls,
                content,
            }));
        }
        if (onIoLog) {
            try {
                onIoLog({
                    request,
                    direction: 'response',
                    requestId,
                    payload: redactSecrets({ reasoning, content, toolCalls, finishReason }, secrets),
                });
            } catch { /* best-effort durable logging */ }
        }
    }
}

/**
 * Normalized provider dispatcher. Secrets are resolved on the server and never
 * copied into the public request view, events, or thrown error details.
 */
export function createProviderDispatcher({
    directories,
    fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null,
    readSecret,
    logProviderTraffic = LOG_PROVIDER_REQUESTS,
    onIoLog = null,
} = {}) {
    const provider = {
        async* dispatch(request, requestId) {
            const profile = asObject(request.profile);
            const secrets = request.secrets || resolveGenerationSecrets(directories, profile.secretRefs, { readSecret });
            const prepared = buildProviderRequest({
                profile,
                secrets,
                messages: request.messages,
                tools: request.tools || [],
                stream: request.stream,
                responseFormat: request.responseFormat,
                purpose: request.purpose,
            });
            request.publicRequest = { ...prepared.publicRequest, headers: publicHeaders(prepared.headers) };
            if (onIoLog && !request.privateOutput) {
                try {
                    onIoLog({ request, direction: 'request', requestId, payload: redactSecrets(prepared.body, secrets) });
                } catch { /* best-effort durable logging */ }
            }
            if (logProviderTraffic && !request.privateOutput) logProviderRequest(request, prepared, secrets, requestId);
            const sink = typeof request.onAccounting === 'function' ? request.onAccounting : null;
            if (sink) await sink({ phase: 'start', requestId, footprint: measureProviderRequest(prepared.body) });
            const record = result => {
                if (!sink) return;
                try {
                    Promise.resolve(sink({ phase: 'finish', requestId, ...result }))
                        .catch(() => console.warn('[Multihog] Provider accounting could not be recorded.'));
                } catch { console.warn('[Multihog] Provider accounting could not be recorded.'); }
            };
            let observation, usage = null, invalidUsage = false, completed = false;
            let idleTimer = null, hardTimer = null, touch = () => {};
            const deadline = new AbortController();
            try {
                let response;
                try {
                    const streaming = prepared.body.stream !== false;
                    const abortFor = message => () => deadline.abort(new DOMException(message, 'TimeoutError'));
                    const arm = () => {
                        clearTimeout(idleTimer);
                        idleTimer = setTimeout(abortFor('The provider stopped sending data.'), streaming ? PROVIDER_STREAM_IDLE_MS : PROVIDER_TIMEOUT_MS);
                    };
                    arm();
                    if (streaming) {
                        touch = arm; // Any received bytes reset the idle deadline.
                        hardTimer = setTimeout(abortFor('The provider response exceeded the maximum duration.'), PROVIDER_STREAM_MAX_MS);
                    }
                    const signal = request.signal
                        ? AbortSignal.any([request.signal, deadline.signal])
                        : deadline.signal;
                    response = await fetchImpl(prepared.url, {
                        method: 'POST',
                        headers: prepared.headers,
                        body: JSON.stringify(prepared.body),
                        signal,
                    });
                } catch (error) {
                    if (deadline.signal.aborted) throw deadline.signal.reason;
                    throw new MultihogStateError(redactSecrets(error.message, secrets), 'PROVIDER_DISPATCH_FAILED', 502);
                }
                if (!response?.ok) {
                    const rawDetail = await response.text().catch(() => response.statusText);
                    const detail = redactSecrets(sanitizeProviderErrorBody(rawDetail, {
                        status: response.status,
                        statusText: response.statusText,
                        contentType: response.headers?.get?.('content-type') || '',
                    }), secrets);
                    throw new MultihogStateError(detail || `Provider returned HTTP ${response.status}.`,
                        'PROVIDER_DISPATCH_FAILED', 502, { status: response.status });
                }
                // Some upstreams ignore stream:true and answer with one JSON document.
                const jsonFallback = prepared.body.stream && /application\/json/i.test(response.headers?.get?.('content-type') || '');
                if (prepared.body.stream === false || jsonFallback) {
                    const body = await response.text().catch(error => {
                        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
                            throw new MultihogStateError('The provider did not send a complete response before the request was cancelled or timed out.', 'PROVIDER_RESPONSE_TIMEOUT', 504);
                        }
                        throw new MultihogStateError('The provider connection closed before its response could be read.', 'PROVIDER_RESPONSE_READ_FAILED', 502);
                    });
                    let payload;
                    try {
                        payload = JSON.parse(body);
                    } catch {
                        throw new MultihogStateError('Provider sent invalid completion data.', 'PROVIDER_RESPONSE_INVALID', 502);
                    }
                    if (prepared.apiFormat === OPENAI_API_FORMATS.RESPONSES) {
                        let decoded;
                        try {
                            decoded = decodeResponsesJsonPayload(payload, {
                                provider: prepared.publicRequest.provider,
                                model: prepared.publicRequest.model,
                            });
                        } catch (error) {
                            throw new MultihogStateError(
                                redactSecrets(error.message, secrets),
                                error.code || 'PROVIDER_DISPATCH_FAILED',
                                error.status || 502,
                            );
                        }
                        usage = normalizeProviderUsage(decoded.rawUsage);
                        invalidUsage = decoded.rawUsage != null && !usage;
                        completed = true;
                        if (decoded.text) yield redactCompletionEvent({ type: 'delta', text: decoded.text }, secrets);
                        if (decoded.reasoning) yield redactCompletionEvent({ type: 'reasoning', text: decoded.reasoning }, secrets);
                        for (const call of decoded.toolCalls) {
                            yield redactCompletionEvent({ type: 'tool_call', ...call }, secrets);
                        }
                        yield {
                            type: 'done',
                            finishReason: redactSecrets(decoded.finishReason, secrets),
                            ...(decoded.providerContinuity ? { providerContinuity: decoded.providerContinuity } : {}),
                        };
                        return;
                    }
                    verifyCompletionPayload(payload, secrets);
                    usage = normalizeProviderUsage(payload.usage);
                    invalidUsage = payload.usage != null && !usage;
                    if (!payload?.choices?.[0]?.message) {
                        throw new MultihogStateError('Provider response has no assistant message.', 'PROVIDER_RESPONSE_INVALID', 502);
                    }
                    const message = payload?.choices?.[0]?.message || {};
                    completed = true;
                    const msgReasoningContent = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
                    const msgReasoning = typeof message.reasoning === 'string' ? message.reasoning : '';
                    const continuity = shouldCaptureChatReasoningContinuity({
                        provider: prepared.publicRequest.provider,
                        config: profile.config,
                        reasoningDetails: message.reasoning_details,
                    })
                        ? buildChatReasoningContinuity({
                            provider: prepared.publicRequest.provider,
                            model: prepared.publicRequest.model,
                            reasoningDetails: redactReasoningDetailsSecrets(message.reasoning_details, secrets),
                            reasoning: redactSecrets(msgReasoningContent || msgReasoning, secrets),
                            reasoningField: msgReasoningContent ? 'reasoning_content' : (msgReasoning ? 'reasoning' : undefined),
                        })
                        : null;
                    for (const event of completionEvents(message, payload?.choices?.[0]?.finish_reason)) {
                        if (event.type === 'done') {
                            yield {
                                type: 'done',
                                finishReason: redactSecrets(event.finishReason, secrets),
                                ...(continuity ? { providerContinuity: continuity } : {}),
                            };
                        } else {
                            yield redactCompletionEvent(event, secrets);
                        }
                    }
                    return;
                }
                if (prepared.apiFormat === OPENAI_API_FORMATS.RESPONSES) {
                    const decoder = createResponsesStreamDecoder({
                        provider: prepared.publicRequest.provider,
                        model: prepared.publicRequest.model,
                    });
                    const redactText = createStreamRedactor(secrets);
                    const redactReasoning = createStreamRedactor(secrets);
                    function* flushStreamRedactors() {
                        const text = redactText('', true);
                        const reasoning = redactReasoning('', true);
                        if (text) yield { type: 'delta', text };
                        if (reasoning) yield { type: 'reasoning', text: reasoning };
                    }
                    if (sink && response.body) observation = observeProviderUsage(response.body, record);
                    for await (const frame of readSseEvents(observation || response, touch)) {
                        if (frame.done) break;
                        let events;
                        try {
                            events = decoder.push(frame.event, frame.payload);
                        } catch (error) {
                            throw new MultihogStateError(
                                redactSecrets(error.message, secrets),
                                error.code || 'PROVIDER_DISPATCH_FAILED',
                                error.status || 502,
                            );
                        }
                        const hasDone = events.some(item => item.type === 'done');
                        if (hasDone) {
                            for (const item of events) {
                                if (item.type === 'delta' && item.text) {
                                    const text = redactText(item.text);
                                    if (text) yield { type: 'delta', text };
                                } else if (item.type === 'reasoning' && item.text) {
                                    const text = redactReasoning(item.text);
                                    if (text) yield { type: 'reasoning', text };
                                }
                            }
                            yield* flushStreamRedactors();
                            for (const item of events) {
                                if (item.type === 'tool_call') {
                                    yield redactCompletionEvent(item, secrets);
                                } else if (item.type === 'done') {
                                    completed = true;
                                    yield {
                                        type: 'done',
                                        finishReason: redactSecrets(item.finishReason, secrets),
                                        ...(item.providerContinuity ? { providerContinuity: item.providerContinuity } : {}),
                                    };
                                    return;
                                }
                            }
                        } else {
                            for (const item of events) {
                                if (item.type === 'delta' && item.text) {
                                    const text = redactText(item.text);
                                    if (text) yield { type: 'delta', text };
                                } else if (item.type === 'reasoning' && item.text) {
                                    const text = redactReasoning(item.text);
                                    if (text) yield { type: 'reasoning', text };
                                } else if (item.type === 'tool_call') {
                                    yield redactCompletionEvent(item, secrets);
                                }
                            }
                        }
                    }
                    decoder.finish();
                    return;
                }
                let toolCalls = [];
                let streamedText = false;
                let streamedReasoning = false;
                let reasoningDetails = [];
                let rawReasoning = '';
                let reasoningField;
                const redactText = createStreamRedactor(secrets);
                const redactReasoning = createStreamRedactor(secrets);
                function* finish(finishReason) {
                    const text = redactText('', true);
                    const reasoning = redactReasoning('', true);
                    if (text) yield { type: 'delta', text };
                    if (reasoning) yield { type: 'reasoning', text: reasoning };
                    for (const call of toolCalls.filter(item => item.name)) yield redactCompletionEvent({ type: 'tool_call', ...call }, secrets);
                    const continuity = shouldCaptureChatReasoningContinuity({
                        provider: prepared.publicRequest.provider,
                        config: profile.config,
                        reasoningDetails,
                    })
                        ? buildChatReasoningContinuity({
                            provider: prepared.publicRequest.provider,
                            model: prepared.publicRequest.model,
                            reasoningDetails: redactReasoningDetailsSecrets(reasoningDetails, secrets),
                            reasoning: redactSecrets(rawReasoning, secrets),
                            reasoningField,
                        })
                        : null;
                    yield {
                        type: 'done',
                        finishReason: redactSecrets(finishReason, secrets),
                        ...(continuity ? { providerContinuity: continuity } : {}),
                    };
                }
                if (sink && response.body) observation = observeProviderUsage(response.body, record);
                for await (const payload of readSse(observation || response, touch)) {
                    if (payload === SSE_DONE) {
                        completed = true;
                        yield* finish('stop');
                        return;
                    }
                    verifyCompletionPayload(payload, secrets);
                    const choice = payload?.choices?.[0] || {};
                    const delta = choice.delta || {};
                    const deltaText = extractCompletionText(delta.content);
                    if (deltaText) {
                        streamedText = true;
                        const text = redactText(deltaText);
                        if (text) yield { type: 'delta', text };
                    }
                    if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
                        reasoningDetails = collectReasoningDetails(reasoningDetails, delta.reasoning_details);
                    }
                    const hasReasoningContent = typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0;
                    const hasPlainReasoning = typeof delta.reasoning === 'string' && delta.reasoning.length > 0;
                    if (hasReasoningContent) {
                        if (!reasoningField) reasoningField = 'reasoning_content';
                        rawReasoning += delta.reasoning_content;
                    } else if (hasPlainReasoning) {
                        if (!reasoningField) reasoningField = 'reasoning';
                        rawReasoning += delta.reasoning;
                    }
                    const nextReasoning = hasReasoningContent
                        ? delta.reasoning_content
                        : (hasPlainReasoning ? delta.reasoning : extractVisibleReasoningFromDetails(delta.reasoning_details));
                    if (nextReasoning) {
                        streamedReasoning = true;
                        const text = redactReasoning(String(nextReasoning));
                        if (text) yield { type: 'reasoning', text };
                    }
                    if (delta.tool_calls?.length) {
                        toolCalls = collectToolCalls(toolCalls, delta.tool_calls);
                    }
                    const finishReason = choice.finish_reason;
                    if (finishReason) {
                        completed = true;
                        if (!streamedText) {
                            const messageText = extractCompletionText(choice.message?.content);
                            if (messageText) yield { type: 'delta', text: redactSecrets(messageText, secrets) };
                        }
                        if (!reasoningDetails.length && Array.isArray(choice.message?.reasoning_details) && choice.message.reasoning_details.length) {
                            reasoningDetails = collectReasoningDetails(reasoningDetails, choice.message.reasoning_details);
                        }
                        if (!rawReasoning) {
                            const msgReasoningContent = typeof choice.message?.reasoning_content === 'string' ? choice.message.reasoning_content : '';
                            const msgReasoning = typeof choice.message?.reasoning === 'string' ? choice.message.reasoning : '';
                            if (msgReasoningContent) {
                                rawReasoning = msgReasoningContent;
                                reasoningField = 'reasoning_content';
                            } else if (msgReasoning) {
                                rawReasoning = msgReasoning;
                                reasoningField = 'reasoning';
                            }
                        }
                        if (!streamedReasoning) {
                            const fallbackReasoning = rawReasoning || extractVisibleReasoningFromDetails(choice.message?.reasoning_details);
                            if (fallbackReasoning) yield { type: 'reasoning', text: redactSecrets(fallbackReasoning, secrets) };
                        }
                        yield* finish(finishReason);
                        return;
                    }
                }
                throw new MultihogStateError('Provider disconnected before completing the reply.', 'PROVIDER_STREAM_INCOMPLETE', 502);
            } catch (caught) {
                let error = caught;
                if (!request.signal?.aborted && deadline.signal.aborted) {
                    error = new MultihogStateError(deadline.signal.reason.message, 'PROVIDER_RESPONSE_TIMEOUT', 504);
                } else if (!request.signal?.aborted && error?.name === 'AbortError') {
                    error = new MultihogStateError('The provider connection closed before the response completed.', 'PROVIDER_RESPONSE_READ_FAILED', 502);
                }
                if (logProviderTraffic && !request.privateOutput && !request.signal?.aborted) {
                    const detail = error instanceof MultihogStateError ? `${error.code}: ${error.message}` : 'Unexpected provider error.';
                    console.warn(color.yellow(terminalText(`[Multihog Generation] Provider failed (request ${requestId})\n${redactSecrets(detail, secrets)}`)));
                }
                throw error;
            } finally {
                clearTimeout(idleTimer);
                clearTimeout(hardTimer);
                const outcome = completed ? 'completed' : request.signal?.aborted ? 'cancelled' : 'failed';
                if (observation) observation.finish(outcome);
                else record({ outcome, usage, usageStatus: usage ? 'reported' : invalidUsage ? 'invalid' : 'missing' });
            }
        },
    };
    return {
        directories,
        dispatch(request) {
            const requestId = crypto.randomUUID();
            const events = provider.dispatch(request, requestId);
            if (!request.privateOutput && (logProviderTraffic || onIoLog)) {
                return traceProviderResponse(events, request, requestId, { logProviderTraffic, onIoLog, secrets: request.secrets || {} });
            }
            return events;
        },
    };
}

export { PROVIDER_CHAT_URLS };
