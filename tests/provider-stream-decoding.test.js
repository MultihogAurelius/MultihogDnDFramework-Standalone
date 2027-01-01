import { expect, jest, test } from '@jest/globals';
import { stripVTControlCharacters } from 'node:util';
import { applyCompletionPreset, buildGenerationProfileDraft } from '../public/scripts/generation-client.js';
import { buildProviderRequest, createProviderDispatcher, formatProviderRequestTrace, formatProviderResponseTrace, providerRequestTrace, PROVIDER_CHAT_URLS, resolveGenerationSecrets } from '../src/multihog/provider-dispatch.js';
import { color } from '../src/util.js';

const requestInput = () => ({ profile: { provider: 'openai', config: { model: 'test' } },
    secrets: { apiKey: 'test-key' }, messages: [{ role: 'user', content: 'Hello.' }] });

async function collect(response, input = requestInput()) {
    const events = [];
    const dispatcher = createProviderDispatcher({ fetchImpl: async () => response });
    for await (const event of dispatcher.dispatch(input)) events.push(event);
    return events;
}

test('private simulation dispatch reaches the provider without writing request or response traces', async () => {
    const fetchImpl = jest.fn(async () => Response.json({ choices: [{ message: { content: 'Private reply.' } }] }));
    const onIoLog = jest.fn();
    const dispatcher = createProviderDispatcher({ fetchImpl, onIoLog, logProviderTraffic: false });
    const events = await Array.fromAsync(dispatcher.dispatch({ ...requestInput(), stream: false, privateOutput: true }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual(expect.objectContaining({ type: 'delta', text: 'Private reply.' }));
    expect(onIoLog).not.toHaveBeenCalled();
});

test('keyless Custom profiles dispatch without Authorization while retaining saved keys', async () => {
    const profile = { provider: 'custom', config: { endpoint: 'http://127.0.0.1:8080/v1/chat/completions', model: 'qwen' },
        secretRefs: { apiKey: 'api_key_custom' } };
    const dispatcher = createProviderDispatcher({ readSecret: () => '', fetchImpl: async (url, init) => {
        expect(url).toBe(profile.config.endpoint);
        expect(init.headers).not.toHaveProperty('Authorization');
        return Response.json({ choices: [{ message: { content: 'Ready.' } }] });
    } });
    const request = { profile, stream: false, messages: [] };
    const [reply] = await Array.fromAsync(dispatcher.dispatch(request));
    expect(reply).toMatchObject({ text: 'Ready.' });
    const secrets = resolveGenerationSecrets({}, profile.secretRefs, { readSecret: () => 'saved-custom-key' });
    expect(buildProviderRequest({ ...request, secrets }).headers.Authorization).toBe('Bearer saved-custom-key');
    expect(() => resolveGenerationSecrets({}, { apiKey: { key: 'api_key_custom', id: 'named-key' } }, { readSecret: () => '' }))
        .toThrow(expect.objectContaining({ code: 'PROVIDER_SECRET_MISSING' }));
    expect(() => buildProviderRequest({ ...request, profile: { provider: 'openrouter', config: { model: 'cloud' } } }))
        .toThrow(expect.objectContaining({ code: 'PROVIDER_SECRET_MISSING' }));
});

test('distinguishes a timed-out completion body from invalid JSON', async () => {
    const body = new ReadableStream({ start(controller) { controller.error(new DOMException('timeout', 'TimeoutError')); } });
    await expect(collect(new Response(body), { ...requestInput(), stream: false })).rejects.toMatchObject({
        code: 'PROVIDER_RESPONSE_TIMEOUT', status: 504,
    });
});

test('reports an idle provider stream as timed out when fetch aborts the body', async () => {
    jest.useFakeTimers();
    try {
        const dispatcher = createProviderDispatcher({ fetchImpl: async (_url, { signal }) => {
            const body = new ReadableStream({
                start(controller) {
                    signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
                },
            });
            return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
        } });
        const result = dispatcher.dispatch(requestInput()).next();
        const check = expect(result).rejects.toMatchObject({
            code: 'PROVIDER_RESPONSE_TIMEOUT', status: 504, message: 'The provider stopped sending data.',
        });
        await jest.advanceTimersByTimeAsync(180_000);
        await check;
    } finally {
        jest.useRealTimers();
    }
});

test('rejects a provider error finish reason even after receiving partial text', async () => {
    const partial = { choices: [{ delta: { content: 'Unfinished' } }] };
    const failure = { choices: [{ delta: {}, finish_reason: 'error' }] };
    const wire = [partial, failure].map(packet => `data: ${JSON.stringify(packet)}\n\n`).join('');
    await expect(collect(new Response(wire))).rejects.toMatchObject({ code: 'PROVIDER_DISPATCH_FAILED' });
});

test('provider requests preserve snapshotted sampler policy', () => {
    const request = buildProviderRequest({
        profile: { provider: 'openrouter', config: { model: 'test/model', temperature: 0.2,
            max_tokens: 1200, top_p: 0.8, top_k: 40, min_p: 0.03, repetition_penalty: 1.1,
            presence_penalty: 0.1, frequency_penalty: 0.2, reasoning: { effort: 'medium', exclude: false } } },
        secrets: { apiKey: 'secret' }, messages: [],
    });
    expect(request.body).toMatchObject({
        model: 'test/model', temperature: 0.2, max_tokens: 1200,
        min_p: 0.03, repetition_penalty: 1.1, presence_penalty: 0.1, frequency_penalty: 0.2,
        reasoning: { effort: 'medium', exclude: false },
    });
    expect(request.body).not.toHaveProperty('top_p');
    expect(request.body).not.toHaveProperty('top_k');
});

test.each(['openai', 'openrouter', 'custom'])('%s chat completions require supported opt-in for top_k', provider => {
    const input = requestInput();
    input.profile.provider = provider;
    Object.assign(input.profile.config, { endpoint: 'https://example.test/v1/chat/completions', top_k: 40, top_p: 0.8 });

    const { body } = buildProviderRequest(input);
    expect(body).not.toHaveProperty('top_k');
    expect(body.top_p).toBe(0.8);

    input.profile.config.sendTopK = true;
    expect(buildProviderRequest(input).body.top_k).toBe(provider === 'openai' ? undefined : 40);
});

test('OpenRouter Responses requires opt-in for top_k', () => {
    const input = requestInput();
    input.profile.provider = 'openrouter';
    Object.assign(input.profile.config, { apiFormat: 'responses', top_k: 40 });

    expect(buildProviderRequest(input).body).not.toHaveProperty('top_k');
    input.profile.config.sendTopK = true;
    expect(buildProviderRequest(input).body.top_k).toBe(40);
});

test('OpenAI dispatch sends only supported chat completion parameters', async () => {
    const input = requestInput();
    input.profile.provider = ' OpenAI ';
    Object.assign(input.profile.config, {
        model: 'gpt-4o', max_tokens: 1200, temperature: 0.6, top_p: 0.9,
        frequency_penalty: 0.2, presence_penalty: 0.1, response_format: { type: 'json_object' },
        top_k: 40, sendTopK: true, min_p: 0.05, top_a: 0.1, repetition_penalty: 1.1,
        provider: { order: ['test'] }, unknown_parameter: true,
    });
    const dispatcher = createProviderDispatcher({ fetchImpl: async (url, init) => {
        expect(url).toBe(PROVIDER_CHAT_URLS.openai);
        expect(JSON.parse(init.body)).toEqual({
            model: 'gpt-4o', messages: input.messages, stream: false, max_completion_tokens: 1200,
            temperature: 0.6, top_p: 0.9, frequency_penalty: 0.2, presence_penalty: 0.1,
            response_format: { type: 'json_object' },
        });
        return Response.json({ choices: [{ message: { content: '{}' } }] });
    } });
    const [reply] = await Array.fromAsync(dispatcher.dispatch({ ...input, stream: false }));
    expect(reply).toMatchObject({ text: '{}' });
});

test('provider requests repair legacy SillyTavern reasoning values', () => {
    const automatic = buildProviderRequest({
        profile: { provider: 'openrouter', config: { model: 'test/model', reasoning: { effort: 'auto', exclude: false } } },
        secrets: { apiKey: 'secret' }, messages: [],
    });
    expect(automatic.body.reasoning).toEqual({ exclude: false });
    const minimum = buildProviderRequest({
        profile: { provider: 'openrouter', config: { model: 'test/model', reasoning: { effort: 'min', exclude: true } } },
        secrets: { apiKey: 'secret' }, messages: [],
    });
    expect(minimum.body.reasoning).toEqual({ effort: 'minimal', exclude: true });
});

test('Custom dispatch forwards Maximum reasoning from the connection and agent presets', async () => {
    const profile = buildGenerationProfileDraft({ mainApi: 'openai', chatCompletionSettings: {
        chat_completion_source: 'custom', custom_model: 'Qwen4-35B-A3B-Unbound v1.4',
        custom_url: 'http://127.0.0.1:8080/v1', reasoning_effort: 'max', show_thoughts: false,
    } });
    const automatic = applyCompletionPreset(profile.config, { reasoning_effort: 'auto' });
    const agentPreset = applyCompletionPreset(automatic, { reasoning_effort: 'max' });
    const fetchImpl = jest.fn(async () => new Response('data: {"choices":[{"delta":{"content":"Ready."},"finish_reason":"stop"}]}\n\n'));
    const dispatcher = createProviderDispatcher({ fetchImpl });
    const request = { stream: true, messages: requestInput().messages, secrets: {} };

    for (const [purpose, config] of [['narrator', profile.config], ['world-progression', agentPreset]]) {
        const events = await Array.fromAsync(dispatcher.dispatch({ ...request, purpose, profile: { ...profile, config } }));
        expect(events).toContainEqual({ type: 'delta', text: 'Ready.' });
        const [url, init] = fetchImpl.mock.lastCall;
        expect(url).toBe('http://127.0.0.1:8080/v1/chat/completions');
        const body = JSON.parse(init.body);
        expect(body).toMatchObject({ reasoning_effort: 'max' });
        expect(body).not.toHaveProperty('reasoning');
    }
    expect(buildProviderRequest({ ...request, profile: { ...profile, config: automatic } }).body)
        .not.toHaveProperty('reasoning_effort');
});

test('provider console traces contain the exact body but redact secrets and authenticated URLs', () => {
    const trace = providerRequestTrace({ purpose: 'state-tracker', runId: 'run-1', jobId: 'job-1' }, {
        url: 'https://user:password@example.test/v1/chat?api_key=secret-value&region=eu',
        publicRequest: { provider: 'custom', model: 'test/model' },
        body: { model: 'test/model', messages: [{ role: 'user', content: 'Never print secret-value.' }] },
    }, { apiKey: 'secret-value' });
    expect(trace).toMatchObject({
        purpose: 'state-tracker', runId: 'run-1', jobId: 'job-1', provider: 'custom', model: 'test/model',
        body: { messages: [{ role: 'user', content: 'Never print [redacted].' }] },
    });
    const encoded = JSON.stringify(trace);
    expect(encoded).not.toContain('secret-value');
    expect(encoded).not.toContain('user:password');
    expect(trace.url).toContain('region=eu');
    expect(trace.url).toContain('api_key=%5Bredacted%5D');
});

test('terminal traces render actual line breaks and retain redacted message metadata', () => {
    const trace = providerRequestTrace({ purpose: 'narrator' }, {
        url: 'https://example.test', body: { temperature: 0.5, messages: [
            { role: 'system', content: 'Rules\r\n\r\nRead this.\u001b[2J' },
            { role: 'user', name: 'Player', content: [
                { type: 'text', text: 'First line\nSecond line: test-key' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,fixture-bytes' } },
            ] },
        ] },
    }, { apiKey: 'test-key' });
    const output = stripVTControlCharacters(formatProviderRequestTrace(trace));
    expect(output).toContain('Message 1 · system ---\nRules\n\nRead this.\\u001b[2J');
    expect(output).toContain('First line\nSecond line: [redacted]');
    expect(output).toContain('"name": "Player"');
    expect(output).toContain('"temperature": 0.5');
    expect(output).toContain('[inline media omitted]');
    expect(output).not.toMatch(/test-key|fixture-bytes/);
});

test.each([false, true])('terminal prints reasoning before model output and includes tool arguments (stream=%s)', async stream => {
    const request = { ...requestInput(), stream, purpose: 'lorebook-agent', jobId: 'lore-job' };
    const message = { reasoning: 'Checked test-key.\r\nNext step.\u001b[2J', content: 'Found test-key.\nReady.\u001b[2J', tool_calls: [
        { id: 'tool-1', index: 0, function: { name: 'commit', arguments: '{"content":"test-key"}' } },
    ] };
    const payload = JSON.stringify({ choices: [{ [stream ? 'delta' : 'message']: message, finish_reason: 'tool_calls' }] });
    const dispatcher = createProviderDispatcher({ logProviderTraffic: true,
        fetchImpl: async () => new Response(stream ? `data: ${payload}\n\n` : payload) });
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    try {
        const events = [];
        for await (const event of dispatcher.dispatch(request)) events.push(event);
        expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'tool_calls' });
        expect(info).toHaveBeenCalledTimes(2);
        const [requestLog, responseLog] = info.mock.calls.map(([line]) => stripVTControlCharacters(line));
        expect(requestLog).toContain('lorebook-agent provider request (openai/test');
        expect(requestLog).not.toContain('Hello.');
        const requestId = /request ([\da-f-]+)/.exec(requestLog)?.[1];
        expect(responseLog).toContain(`lorebook-agent provider response (request ${requestId}, job lore-job, finish tool_calls)`);
        expect(responseLog).toContain('Assistant reasoning\nChecked [redacted].\nNext step.\\u001b[2J');
        expect(responseLog).toContain('commit (tool-1)\n{"content":"[redacted]"}');
        expect(responseLog).toContain('Assistant text\nFound [redacted].\nReady.\\u001b[2J');
        expect(responseLog.indexOf('Assistant reasoning\n')).toBeLessThan(responseLog.indexOf('Assistant text\n'));
        expect(responseLog).not.toContain('test-key');
    } finally {
        info.mockRestore();
    }
});

test('terminal response trace differentiates colors for reasoning, tool calls, and assistant text', () => {
    const previousLevel = color.level;
    color.level = 1;
    try {
        const output = formatProviderResponseTrace({
            purpose: 'narrator',
            requestId: 'req-1',
            jobId: 'job-1',
            finishReason: 'tool_calls',
            reasoning: 'Line 1\r\nLine 2.\u001b[2J',
            toolCalls: 'roll (tool-1)\n{"sides":20}',
            content: 'Reply 1\r\nReply 2.\u001b[2J',
        });
        expect(output).toContain(color.magenta('[Multihog Generation] narrator provider response (request req-1, job job-1, finish tool_calls)'));
        expect(output).toContain(color.gray('Assistant reasoning\nLine 1\nLine 2.\\u001b[2J'));
        expect(output).toContain(color.yellow('Tool calls\nroll (tool-1)\n{"sides":20}'));
        expect(output).toContain(color.magentaBright('Assistant text\nReply 1\nReply 2.\\u001b[2J'));
        expect(output).not.toContain('\u001b[2J');
        expect(stripVTControlCharacters(output)).toBe([
            '[Multihog Generation] narrator provider response (request req-1, job job-1, finish tool_calls)',
            'Assistant reasoning\nLine 1\nLine 2.\\u001b[2J',
            '',
            'Tool calls\nroll (tool-1)\n{"sides":20}',
            '',
            'Assistant text\nReply 1\nReply 2.\\u001b[2J',
        ].join('\n'));

        const emptyOutput = formatProviderResponseTrace({
            purpose: 'narrator',
            requestId: 'req-2',
            finishReason: 'stop',
        });
        expect(emptyOutput).toContain(color.magenta('[Multihog Generation] narrator provider response (request req-2, job -, finish stop)'));
        expect(emptyOutput).toContain(color.gray('(no assistant text or tool calls)'));
    } finally {
        color.level = previousLevel;
    }
});

test('redacts credential echoes across SSE frames without buffering ordinary prose', async () => {
    const frames = [
        { content: 'Answer test-', reasoning: 'Thinking test-', tool_calls: [
            { index: 0, id: 'call', function: { name: 'tool', arguments: '{"text":"test-' } },
        ] },
        { content: 'key remains. test-', reasoning: 'key.', tool_calls: [
            { index: 0, function: { arguments: 'key"}' } },
        ] },
    ];
    const wire = frames.map(delta => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join('') + 'data: [DONE]\n\n';
    expect(await collect(new Response(wire))).toEqual([
        { type: 'delta', text: 'Answer ' },
        { type: 'reasoning', text: 'Thinking ' },
        { type: 'delta', text: '[redacted] remains. ' },
        { type: 'reasoning', text: '[redacted].' },
        { type: 'delta', text: 'test-' },
        { type: 'tool_call', id: 'call', name: 'tool', arguments: '{"text":"[redacted]"}' },
        { type: 'done', finishReason: 'stop' },
    ]);
});

test('redacts nonstreaming response echoes and withholds secret reader errors', async () => {
    const response = Response.json({ choices: [{ message: { content: 'Echo test-key', reasoning_content: 'test-key' } }] });
    expect(await collect(response, { ...requestInput(), stream: false })).toEqual([
        { type: 'delta', text: 'Echo [redacted]' },
        { type: 'reasoning', text: '[redacted]' },
        { type: 'done', finishReason: 'stop' },
    ]);
    const overlapping = Response.json({ choices: [{ message: { content: 'Echo text' } }] });
    expect(await collect(overlapping, { ...requestInput(), secrets: { apiKey: 'text' }, stream: false })).toContainEqual({
        type: 'delta', text: 'Echo [redacted]',
    });
    const dispatcher = createProviderDispatcher({ readSecret: () => { throw new Error('private credential'); } });
    const input = { ...requestInput(), secrets: undefined };
    input.profile.secretRefs = { apiKey: 'provider' };
    await expect(dispatcher.dispatch(input).next()).rejects.toMatchObject({
        code: 'PROVIDER_SECRET_UNAVAILABLE', status: 503, message: 'The server secret authority is unavailable.',
    });
    await expect(collect(new Response('test-key'), { ...requestInput(), stream: false })).rejects.toMatchObject({
        code: 'PROVIDER_RESPONSE_INVALID', status: 502, message: 'Provider sent invalid completion data.',
    });
});

test.each(['\n', '\r\n'])('native fetch streams decode fragmented UTF-8 and %j frames', async newline => {
    const payload = { choices: [{ delta: { content: 'Hello, 世界 🐉' } }] };
    const wire = `: keepalive${newline}${newline}data: ${JSON.stringify(payload)}${newline}${newline}data: [DONE]${newline}${newline}`;
    const bytes = new TextEncoder().encode(wire);
    const response = new Response(new ReadableStream({
        start(controller) {
            // Exercise boundaries inside UTF-8 characters and CRLF delimiters.
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
            controller.close();
        },
    }));
    const provider = createProviderDispatcher({ fetchImpl: async () => response });
    const events = [];
    for await (const event of provider.dispatch({
        profile: { provider: 'openai', config: { model: 'test' } },
        secrets: { apiKey: 'test-key' }, messages: [],
    })) events.push(event);
    expect(events).toEqual([
        { type: 'delta', text: 'Hello, 世界 🐉' },
        { type: 'done', finishReason: 'stop' },
    ]);
});

test.each(['data: [DONE]', `data: ${JSON.stringify({ choices: [{ delta: { content: 'Complete.' }, finish_reason: 'stop' }] })}`])(
    'accepts an explicit terminal frame without a final blank line: %s', async wire => {
        const events = await collect(new Response(wire));
        expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'stop' });
    });

test.each(['', ': keepalive\n\n', 'data: {"choices":[{"delta":{"content":"Partial."}}]}\n\n'])(
    'transport EOF without a terminal marker fails closed: %j', async wire => {
        await expect(collect(new Response(wire))).rejects.toMatchObject({ code: 'PROVIDER_STREAM_INCOMPLETE' });
    });

test.each(['data: {broken}\n\n', 'data: {"choices":'])(
    'malformed data is not mistaken for a heartbeat: %j', async wire => {
        await expect(collect(new Response(wire))).rejects.toMatchObject({ code: 'PROVIDER_STREAM_INVALID' });
    });

test.each([true, false])('HTTP 200 provider errors are failures, not completions (stream=%s)', async stream => {
    const input = requestInput();
    input.stream = stream;
    const payload = { error: { message: 'Rejected test-key' } };
    const wire = stream ? `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n` : JSON.stringify(payload);
    await expect(collect(new Response(wire), input)).rejects.toMatchObject({
        code: 'PROVIDER_DISPATCH_FAILED', message: 'Rejected [redacted]',
    });
});

test('tool argument fragments are assembled only after explicit completion', async () => {
    const frames = [
        { choices: [{ delta: { reasoning_content: 'Thinking.', tool_calls: [
            { index: 0, id: 'call-1', function: { name: 'CreateAreaMap', arguments: '{"name":' } },
        ] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"Hall"}' } }] }, finish_reason: 'tool_calls' }] },
    ];
    const events = await collect(new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')));
    expect(events).toContainEqual({ type: 'reasoning', text: 'Thinking.' });
    expect(events).toContainEqual({ type: 'tool_call', id: 'call-1', name: 'CreateAreaMap', arguments: '{"name":"Hall"}' });
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'tool_calls' });
});

test.each(Object.entries(PROVIDER_CHAT_URLS).flatMap(([provider, endpoint]) =>
    [false, true].map(stream => [provider, endpoint, stream])))(
    'supported %s endpoint (%s, stream=%s) preserves the immutable request contract', async (provider, endpoint, stream) => {
    const input = { ...requestInput(), stream };
    input.profile = { provider, config: { model: 'test/model',
        ...(provider === 'custom' ? { endpoint: 'https://custom.test/v1/chat/completions' } : {}),
        temperature: 0.3, max_tokens: 400, seed: 17, top_p: 0.8,
        ...(provider === 'openrouter' ? { provider: { order: ['test-provider'], allow_fallbacks: false },
            reasoning: { effort: 'medium', exclude: false } } : {}),
    } };
    input.tools = [{ type: 'function', function: { name: 'test_tool', parameters: { type: 'object' } } }];
    input.responseFormat = { type: 'json_object' };
    const original = JSON.stringify(input);
    let received;
    const dispatcher = createProviderDispatcher({ fetchImpl: async (url, init) => {
        received = { url, headers: init.headers, body: JSON.parse(init.body) };
        return stream
            ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"ok":true}' }, finish_reason: 'stop' }] })}\n\n`)
            : Response.json({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] });
    } });
    const events = [];
    for await (const event of dispatcher.dispatch(input)) events.push(event);
    expect(received.url).toBe(endpoint || 'https://custom.test/v1/chat/completions');
    expect(received.headers.Authorization).toBe('Bearer test-key');
    expect(received.body).toMatchObject({ model: 'test/model', stream, messages: input.messages,
        temperature: 0.3,
        ...(provider === 'openrouter' ? {} : { top_p: 0.8 }),
        [provider === 'openai' ? 'max_completion_tokens' : 'max_tokens']: 400,
        tools: input.tools, response_format: input.responseFormat });
    if (provider === 'openrouter') expect(received.body).not.toHaveProperty('top_p');
    expect(received.body).not.toHaveProperty('seed');
    if (provider === 'openrouter') expect(received.body).toMatchObject({ provider: input.profile.config.provider,
        reasoning: { effort: 'medium', exclude: false } });
    expect(events).toEqual([{ type: 'delta', text: '{"ok":true}' }, { type: 'done', finishReason: 'stop' }]);
    const { publicRequest, ...unchanged } = input;
    expect(JSON.stringify(unchanged)).toBe(original);
    expect(JSON.stringify(publicRequest)).not.toContain('test-key');
});
