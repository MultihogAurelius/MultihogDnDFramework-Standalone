import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, jest, test } from '@jest/globals';
import { beginSummaryCheck, waitForSummaryChecks } from '../public/scripts/multihog/summaryception-work.js';
import { composeNarratorMessages } from '../public/scripts/multihog/prompt-snapshot.js';
import { loadPromptSources } from '../src/multihog/prompt-sources.js';

const scSource = fs.readFileSync(
    new URL('../public/scripts/extensions/summaryception/index.js', import.meta.url),
    'utf8',
).replace(/\r\n/g, '\n');

function extractFunction(name) {
    const startMatch = scSource.match(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
    const constMatch = scSource.match(new RegExp(`^const ${name} = .*$`, 'm'));
    if (!startMatch && constMatch) return constMatch[0];
    if (!startMatch) throw new Error(`Function not found: ${name}`);
    const idx = startMatch.index;
    const parenStart = scSource.indexOf('(', idx);
    let pDepth = 0;
    let bodyStart = -1;
    for (let i = parenStart; i < scSource.length; i++) {
        if (scSource[i] === '(') pDepth++;
        else if (scSource[i] === ')') {
            pDepth--;
            if (pDepth === 0) {
                bodyStart = scSource.indexOf('{', i);
                break;
            }
        }
    }
    let depth = 0;
    for (let i = bodyStart; i < scSource.length; i++) {
        if (scSource[i] === '{') depth++;
        else if (scSource[i] === '}') {
            depth--;
            if (depth === 0) return scSource.slice(idx, i + 1);
        }
    }
    throw new Error(`Unclosed function: ${name}`);
}

function createSummaryceptionHarness({ chatA, chatB = null, settings = {}, callSummarizerImpl = async () => 'Summary line.' } = {}) {
    let activeKey = 'chat-a';
    const chats = {
        'chat-a': chatA,
        ...(chatB ? { 'chat-b': chatB } : {}),
    };
    const metadatas = {
        'chat-a': {
            summaryception: {
                layers: [[]],
                summarizedUpTo: -1,
                ghostedIndices: [],
                archive: {},
                lineage: 1,
            },
        },
        ...(chatB ? {
            'chat-b': {
                summaryception: {
                    layers: [[]],
                    summarizedUpTo: -1,
                    ghostedIndices: [],
                    archive: {},
                    lineage: 1,
                },
            },
        } : {}),
    };
    const scSettings = {
        enabled: true,
        turnsPerSummary: 1,
        verbatimTurns: 1,
        maxLayers: 3,
        snippetsPerLayer: 20,
        snippetsPerPromotion: 3,
        disableGhosting: false,
        useSpeakerNames: true,
        applyRegexToPassage: false,
        summarizerSystemPrompt: 'System prompt',
        summarizerUserPrompt: 'Player={{player_name}}\nCtx={{context_str}}\nStory={{story_txt}}\nEnd.',
        injectionTemplate: '[SUMMARY]\n{{summary}}',
        ...settings,
    };
    const events = [];
    const executeSlashCommandsWithOptions = jest.fn(async (cmd) => {
        events.push(`slash:${cmd}`);
        const match = String(cmd).match(/^\/(hide|unhide) (\d+)(?:-(\d+))?$/);
        if (match) {
            const [, action, rawStart, rawEnd] = match;
            const start = Number(rawStart);
            const end = rawEnd !== undefined ? Number(rawEnd) : start;
            const chat = chats[activeKey];
            for (let i = start; i <= end; i++) {
                if (chat[i]) chat[i].is_system = action === 'hide';
            }
        }
    });
    const saveMetadata = jest.fn(async () => {
        events.push(`saveMetadata:${activeKey}`);
    });
    const saveChat = jest.fn(async () => {
        events.push(`saveChat:${activeKey}`);
    });
    const ctx = {
        name1: 'Alex',
        extensionSettings: { summaryception: scSettings },
        get chat() { return chats[activeKey]; },
        get chatMetadata() { return metadatas[activeKey]; },
        getCurrentChatId: () => activeKey,
        executeSlashCommandsWithOptions,
        saveMetadata,
        saveChat,
    };
    const toastr = { info: jest.fn(), success: jest.fn(), warning: jest.fn(), error: jest.fn(), clear: jest.fn() };
    const callSummarizer = jest.fn(callSummarizerImpl);
    const maybePromoteLayer = jest.fn(async () => {});
    const snippetFns = [
        'currentChatId',
        'captureChatContext',
        'isSameChatContext',
        'saveChatStore',
        'getSettings',
        'getChatStore',
        'getPlayerName',
        'isPinned',
        'isLeaf',
        'isMerged',
        'spanOf',
        'hashText',
        'rangeFingerprint',
        'lastLayer0TurnEnd',
        'newSnippetId',
        'toContiguousRuns',
        'hideIndices',
        'ghostMessage',
        'ghostMessagesUpTo',
        'isIndexCoveredByActiveSnippets',
        'unghostRangeIfUncovered',
        'formatToolInvocationsForPassage',
        'buildPassageFromRange',
        'buildFullContext',
        'assembleSummaryBlock',
        'orderedActiveSnippets',
        'summarizeOneBatch',
        'summarizeOneBatchFromTurns',
        'resummarizeSnippet',
    ];
    const code = `
        const MODULE_NAME = 'summaryception';
        const LOG_PREFIX = '[Summaryception]';
        const TOAST_TITLE = 'Summaryception';
        const EMPTY_CONTEXT = '(none yet)';
        const LABEL_PLAYER = 'Player';
        const LABEL_ASSISTANT = 'Assistant';
        const BATCH_EMPTY_SKIP = 'EMPTY_SKIP';
        const BENCH_TOOL_NAME = 'BenchPartyMember';
        const LINEAGE_VERSION = 1;
        const TUNING = { toastMedium: 1, toastDefault: 1 };
        const defaultSettings = {};
        const regexEngine = null;
        let chatEpoch = 0;
        let isSummarizing = false;
        const log = () => {};
        const trace = () => {};
        const routineToast = () => {};
        const migrateLineage = () => {};
        const regenerationContext = () => EMPTY_CONTEXT;
        ${snippetFns.map(extractFunction).join('\n\n')}
        return {
            buildPassageFromRange,
            rangeFingerprint,
            assembleSummaryBlock,
            summarizeOneBatch,
            summarizeOneBatchFromTurns,
            resummarizeSnippet,
            unghostRangeIfUncovered,
            lastLayer0TurnEnd,
            bumpEpoch: () => { chatEpoch++; },
            getStore: (key) => metadatas[key].summaryception,
        };
    `;
    const api = new Function('SillyTavern', 'toastr', 'callSummarizer', 'maybePromoteLayer', 'metadatas', 'console', code)(
        { getContext: () => ctx },
        toastr,
        callSummarizer,
        maybePromoteLayer,
        metadatas,
        { log: () => {}, warn: () => {}, error: () => {} },
    );
    return {
        ...api,
        chats,
        metadatas,
        events,
        scSettings,
        callSummarizer,
        saveMetadata,
        saveChat,
        executeSlashCommandsWithOptions,
        switchChat: (key) => { activeKey = key; },
    };
}

test('automatic checks hold Direct through the save and release cancelled timers', async () => {
    jest.useFakeTimers();
    const save = Promise.withResolvers();
    const schedule = new Function('beginSummaryCheck', 'maybeSummarizeTurns', 'setTimeout', 'clearTimeout', `
        let summarizeTimer = null, cancelScheduledCheck = null;
        const TUNING = { messageReceivedDelay: 10, generationIdleSettle: 10 };
        const currentChatId = () => 'chat-a';
        const getSettings = () => ({ enabled: true });
        const isGenerationBusy = () => false;
        const onChatMutated = () => {}, resummarizeStaleSnippets = () => {};
        const snapshotChat = () => {}, updateInjection = () => {}, updateUI = () => {};
        ${extractFunction('clearScheduledCheck')}
        ${extractFunction('scheduleSummarization')}
        return { scheduleSummarization, clearScheduledCheck };
    `)(beginSummaryCheck, () => save.promise, setTimeout, clearTimeout);
    try {
        schedule.scheduleSummarization();
        const cancelled = waitForSummaryChecks('chat-a');
        schedule.clearScheduledCheck();
        await cancelled;
        schedule.scheduleSummarization();
        const ready = jest.fn();
        const pending = waitForSummaryChecks('chat-a').then(ready);
        await jest.advanceTimersByTimeAsync(25);
        schedule.clearScheduledCheck();
        await jest.advanceTimersByTimeAsync(1);
        expect(ready).not.toHaveBeenCalled();
        save.resolve();
        await pending;
        expect(ready).toHaveBeenCalledTimes(1);
    } finally {
        save.resolve();
        schedule.clearScheduledCheck();
        jest.useRealTimers();
    }
});

test('switching chats during summarization discards the stale result without ghosting the new chat', async () => {
    let release;
    const h = createSummaryceptionHarness({
        chatA: [
            { is_user: true, name: 'Alex', mes: 'Chat A user', extra: {} },
            { is_user: false, name: 'GM', mes: 'Chat A reply', extra: {} },
        ],
        chatB: [
            { is_user: true, name: 'Alex', mes: 'Chat B user', extra: {} },
            { is_user: false, name: 'GM', mes: 'Chat B reply', extra: {} },
        ],
        callSummarizerImpl: () => new Promise(resolve => { release = resolve; }),
    });

    const pending = h.summarizeOneBatch([{ index: 1, mes: 'Chat A reply' }]);
    await Promise.resolve();
    h.switchChat('chat-b');
    release('Stale Chat A summary.');
    const ok = await pending;

    expect(ok).toBe(false);
    expect(h.chats['chat-b'][0].extra.sc_ghosted).toBeUndefined();
    expect(h.chats['chat-b'][1].extra.sc_ghosted).toBeUndefined();
    expect(h.chats['chat-b'][0].is_system).toBeUndefined();
    expect(h.getStore('chat-a').layers[0]).toEqual([]);
    expect(h.getStore('chat-b').layers[0]).toEqual([]);
    expect(h.executeSlashCommandsWithOptions).not.toHaveBeenCalled();
    expect(h.saveMetadata).not.toHaveBeenCalled();
    expect(h.saveChat).not.toHaveBeenCalled();
});

test('edits made during summarization keep the pre-summarization fingerprint and mark the snippet stale', async () => {
    let release;
    const chatA = [
        { is_user: true, name: 'Alex', mes: 'Original question.', extra: {} },
        { is_user: false, name: 'GM', mes: 'Original reply.', extra: {} },
    ];
    const h = createSummaryceptionHarness({
        chatA,
        callSummarizerImpl: () => new Promise(resolve => { release = resolve; }),
    });
    const originalHash = h.rangeFingerprint(chatA, 0, 1);

    const pending = h.summarizeOneBatch([{ index: 1, mes: 'Original reply.' }]);
    await Promise.resolve();
    chatA[1].mes = 'Edited reply with brand new lore.';
    release('Summary of original reply.');
    const ok = await pending;

    expect(ok).toBe(true);
    const snippet = h.getStore('chat-a').layers[0][0];
    expect(snippet.sourceHash).toBe(originalHash);
    expect(snippet.sourceHash).not.toBe(h.rangeFingerprint(chatA, 0, 1));
    expect(snippet.stale).toBe(true);
});

test('catch-up hides messages before saving metadata', async () => {
    const h = createSummaryceptionHarness({
        chatA: [
            { is_user: true, name: 'Alex', mes: 'First prompt.', extra: {} },
            { is_user: false, name: 'GM', mes: 'First reply.', extra: {} },
        ],
    });

    const ok = await h.summarizeOneBatchFromTurns([{ index: 1, mes: 'First reply.' }]);
    expect(ok).toBe(true);
    const hideIdx = h.events.indexOf('slash:/hide 0-1');
    const saveMetaIdx = h.events.indexOf('saveMetadata:chat-a');
    expect(hideIdx).toBeGreaterThanOrEqual(0);
    expect(saveMetaIdx).toBeGreaterThan(hideIdx);
});

test('deleting a snippet unghosts uncovered messages while keeping messages covered by another snippet ghosted', async () => {
    const chatA = [
        { is_user: true, is_system: true, name: 'Alex', mes: 'Turn 0', extra: { sc_ghosted: true } },
        { is_user: false, is_system: true, name: 'GM', mes: 'Reply 0', extra: { sc_ghosted: true } },
        { is_user: true, is_system: true, name: 'Alex', mes: 'Turn 1', extra: { sc_ghosted: true } },
        { is_user: false, is_system: true, name: 'GM', mes: 'Reply 1', extra: { sc_ghosted: true } },
    ];
    const h = createSummaryceptionHarness({ chatA });
    const store = h.getStore('chat-a');
    store.layers[0] = [{ id: 's1', text: 'First', turnRange: [2, 3], span: [2, 3] }];
    store.ghostedIndices = [0, 1, 2, 3];

    const restored = await h.unghostRangeIfUncovered(store, [0, 2]);
    expect(restored).toBe(2);
    expect(chatA[0].extra.sc_ghosted).toBeUndefined();
    expect(chatA[1].extra.sc_ghosted).toBeUndefined();
    expect(chatA[2].extra.sc_ghosted).toBe(true);
    expect(chatA[3].extra.sc_ghosted).toBe(true);
    expect(store.ghostedIndices).toEqual([2, 3]);
    expect(h.executeSlashCommandsWithOptions).toHaveBeenCalledWith('/unhide 0-1', { showOutput: false });
});

test('buildPassageFromRange includes tool invocation results and omits BenchPartyMember', () => {
    const h = createSummaryceptionHarness({
        chatA: [
            { is_user: true, name: 'Alex', mes: 'I check the lockbox.', extra: {} },
            {
                is_user: false,
                is_system: true,
                mes: '',
                extra: {
                    tool_invocations: [
                        { id: 'c1', name: 'InspectLockbox', parameters: { item: 'lockbox' }, result: 'Found a brass crow key.' },
                        { id: 'c2', name: 'BenchPartyMember', parameters: {}, result: 'INTERNAL_BENCH' },
                    ],
                },
            },
            { is_user: false, name: 'GM', mes: 'You pocket the discovery.', extra: {} },
        ],
    });
    const passage = h.buildPassageFromRange(h.chats['chat-a'], 0, 2);
    expect(passage).toContain('Alex: I check the lockbox.');
    expect(passage).toContain('Tool InspectLockbox({"item":"lockbox"}) -> Found a brass crow key.');
    expect(passage).not.toContain('INTERNAL_BENCH');
    expect(passage).toContain('GM: You pocket the discovery.');
});

test('dollar replacement sequences do not corrupt summarizer prompts or injected summary blocks', () => {
    const h = createSummaryceptionHarness({ chatA: [] });
    const promptTemplate = 'Player={{player_name}}\nCtx={{context_str}}\nStory={{story_txt}}\nEnd.';
    const story = 'Price $& and $\' and $` and $$ and $1.';
    const ctxStr = 'Prior $& and {{story_txt}}.';
    const built = scSource.match(/const promptValues = \{[\s\S]*?token => promptValues\[token\]\);/)[0];
    const renderPrompt = new Function('getPlayerName', 'contextStr', 'storyTxt', 'EMPTY_CONTEXT', 'promptOverride', 's', `
        ${built}
        return prompt;
    `);
    const prompt = renderPrompt(() => 'Alex $&', ctxStr, story, '(none yet)', '', { summarizerUserPrompt: promptTemplate });
    expect(prompt).toBe(`Player=Alex $&\nCtx=${ctxStr}\nStory=${story}\nEnd.`);

    h.getStore('chat-a').layers[0] = [{ id: 's1', text: 'Cost $& and $\' total.' }];
    expect(h.assembleSummaryBlock()).toBe('[SUMMARY]\n  1. Cost $& and $\' total.');
});

test('Narrator prompt omits unhidden ghosted messages even after disabling disableGhosting and keeps uncovered tool results', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-sc-reconcile-'));
    const database = new DatabaseSync(':memory:');
    database.exec('CREATE TABLE documents(document_type TEXT, document_key TEXT, revision INTEGER, payload TEXT)');
    database.prepare('INSERT INTO documents VALUES (?, ?, ?, ?)')
        .run('native-settings', 'current', 1, JSON.stringify({
            extension_settings: { summaryception: { enabled: true, disableGhosting: false } },
        }));
    const metadata = {
        summaryception: {
            summarizedUpTo: 5,
            layers: [[{ id: 'l0', text: 'Earlier scene summary.', turnRange: [4, 5], span: [4, 5] }]],
        },
    };
    const messages = [
        { id: 'u0', payload: { is_user: true, is_system: false, mes: 'UNHIDDEN_LIVE_USER' } },
        { id: 't0', payload: { is_user: false, is_system: true, extra: { tool_invocations: [{ id: 'live_early', name: 'Inspect', parameters: {}, result: 'UNIQUE_CLUE_KEEP' }] } } },
        { id: 'a0', payload: { is_user: false, is_system: false, mes: 'UNHIDDEN_LIVE_REPLY' } },
        { id: 'u1', payload: { is_user: true, is_system: false, mes: 'OLD_GHOSTED_UNHIDDEN_USER', extra: { sc_ghosted: true } } },
        { id: 't1', payload: { is_user: false, is_system: true, extra: { tool_invocations: [{ id: 'covered_tool', name: 'Roll', parameters: {}, result: 'COVERED_ROLL_SKIP' }] } } },
        { id: 'a1', payload: { is_user: false, is_system: false, mes: 'OLD_GHOSTED_UNHIDDEN_REPLY', extra: { sc_ghosted: true } } },
        { id: 'u2', payload: { is_user: true, is_system: false, mes: 'Current player turn.' } },
    ];
    try {
        const sources = loadPromptSources({ userRoot: root, database, chat: { metadata } });
        const composed = composeNarratorMessages({
            ...sources,
            components: { 'global-config': { value: { enabled: false } } },
            chat: { metadata, messages },
        });
        const serialized = JSON.stringify(composed);
        expect(serialized).not.toContain('OLD_GHOSTED_UNHIDDEN_USER');
        expect(serialized).not.toContain('OLD_GHOSTED_UNHIDDEN_REPLY');
        expect(serialized).not.toContain('COVERED_ROLL_SKIP');
        expect(serialized).toContain('UNIQUE_CLUE_KEEP');
        expect(serialized).toContain('Earlier scene summary.');
        expect(serialized).toContain('Current player turn.');
    } finally {
        database.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
});
