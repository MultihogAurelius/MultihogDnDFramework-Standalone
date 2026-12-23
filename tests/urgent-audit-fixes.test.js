import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    composeNarratorMessages,
    composePromptContributions,
    expandPromptMacros,
} from '../public/scripts/multihog/prompt-snapshot.js';
import { loadPromptSources } from '../src/multihog/prompt-sources.js';
import { buildProviderRequest } from '../src/multihog/provider-dispatch.js';
import { buildGenerationProfileDraft } from '../public/scripts/generation-client.js';
import { executePostTurnJob } from '../src/multihog/post-turn-executor.js';
import { applyCartridgeLoad } from '../src/multihog/cartridge-load.js';
import { prepareNarratorRecall } from '../src/multihog/narrator-recall.js';
import { setConfigFilePath } from '../src/util.js';
import { executeStateTrackerJob } from '../src/multihog/state-tracker-executor.js';

describe('URGENT.txt audit fixes', () => {
    test('depth-injected summary and prompts never split assistant tool_calls from tool results', () => {
        const snapshot = {
            components: { 'global-config': { value: { enabled: false } } },
            summaryception: {
                content: '<auto_injected_historical_context>Summary here.</auto_injected_historical_context>',
                position: 'inChat',
                depth: 3,
                role: 'user',
            },
            chat: {
                messages: [
                    { id: 'u1', payload: { is_user: true, mes: 'First turn.' } },
                    { id: 't1', payload: { is_user: false, is_system: true, extra: { tool_invocations: [
                        { id: 'call_1', name: 'RollTheDice', parameters: { sides: 20 }, result: '14' },
                        { id: 'call_2', name: 'RollTheDice', parameters: { sides: 6 }, result: '5' },
                    ] } } },
                    { id: 'a1', payload: { is_user: false, mes: 'You strike true.' } },
                    { id: 'u2', payload: { is_user: true, mes: 'Next turn.' } },
                ],
            },
        };
        const messages = composeNarratorMessages(snapshot);
        const toolIndices = messages.map((m, idx) => (m.role === 'tool' ? idx : -1)).filter(idx => idx >= 0);
        expect(toolIndices.length).toBe(2);
        const toolCallIdx = messages.findIndex(m => Array.isArray(m.tool_calls));
        expect(toolIndices).toEqual([toolCallIdx + 1, toolCallIdx + 2]);
        const summaryIdx = messages.findIndex(m => String(m.content || '').includes('Summary here.'));
        expect(summaryIdx).toBeGreaterThan(-1);
        expect(summaryIdx).toBeLessThan(toolCallIdx);
    });

    test('strips unmarked tool_invocations inside ghosted Summaryception range while keeping unsummarized tools', () => {
        const snapshot = {
            components: { 'global-config': { value: { enabled: false } } },
            summaryception: {
                content: '<auto_injected_historical_context>Old scenes.</auto_injected_historical_context>',
                position: 'inChat',
                depth: 12,
                role: 'user',
            },
            chat: {
                messages: [
                    { id: 'u0', payload: { is_user: true, is_system: true, mes: 'OLD_USER', extra: { sc_ghosted: true } } },
                    { id: 't0', payload: { is_user: false, is_system: true, extra: { tool_invocations: [{ id: 'old_call', name: 'RollTheDice', parameters: {}, result: 'OLD_DIE' }] } } },
                    { id: 'a0', payload: { is_user: false, is_system: true, mes: 'OLD_REPLY', extra: { sc_ghosted: true } } },
                    { id: 't1', payload: { is_user: false, is_system: true, extra: { tool_invocations: [{ id: 'live_call', name: 'RollTheDice', parameters: {}, result: 'LIVE_DIE' }] } } },
                    { id: 'a1', payload: { is_user: false, mes: 'Live reply.' } },
                    { id: 'u1', payload: { is_user: true, mes: 'Live action.' } },
                ],
            },
        };
        const messages = composeNarratorMessages(snapshot);
        const serialized = JSON.stringify(messages);
        expect(serialized).not.toContain('OLD_USER');
        expect(serialized).not.toContain('OLD_DIE');
        expect(serialized).not.toContain('OLD_REPLY');
        expect(serialized).toContain('LIVE_DIE');
        expect(serialized).toContain('Live reply.');
    });

    test('honors loreInjectionPosition and worldProgressionInjectionPosition at depth with role', () => {
        const snapshot = {
            components: {
                'global-config': { value: { enabled: true } },
                'campaign-config': {
                    value: {
                        loreInjectionPosition: 4,
                        loreInjectionDepth: 1,
                        loreInjectionRole: 1,
                        worldProgressionInjectionPosition: 4,
                        worldProgressionInjectionDepth: 2,
                        worldProgressionInjectionRole: 2,
                    },
                },
            },
            lore: {
                activeWorldKeys: ['WORLD:1'],
                activeEntries: [
                    { id: 'NPC:1', category: 'NPC', label: 'Vera', content: 'The innkeeper.' },
                    { id: 'WORLD:1', category: 'WORLD', label: 'Autumn', content: 'Leaves turn.' },
                ],
            },
            chat: {
                messages: [
                    { id: 'm1', payload: { is_user: false, mes: 'Opening.' } },
                    { id: 'm2', payload: { is_user: true, mes: 'I enter.' } },
                ],
            },
        };
        const messages = composeNarratorMessages(snapshot);
        const userInput = messages.find(m => String(m.content || '').includes('### CURRENT USER INPUT'));
        expect(userInput.content).not.toContain('## ACTIVE LORE (AGENT)');
        expect(userInput.content).not.toContain('## WORLD PROGRESSION REPORTS');
        expect(messages.some(m => m.role === 'user' && m.content.includes('The innkeeper.'))).toBe(true);
        expect(messages.some(m => m.role === 'assistant' && m.content.includes('Leaves turn.'))).toBe(true);
    });

    test('expands comments, random, roll, persona, time/date, and variable macros', () => {
        const snapshot = {
            player: { name: 'Ari', bio: 'A nimble rogue.' },
            character: { name: 'GM' },
            variables: { gold: '42' },
            globalVariables: { season: 'Winter' },
        };
        const expanded = expandPromptMacros(
            '{{// secret note}}{{user}}/{{char}} {{random::A::B}} {{random:X,Y}} {{roll:2d6+1}} {{roll:d20}} {{persona}} {{getvar::gold}} {{getglobalvar::season}} {{isodate}} {{isotime}}',
            snapshot,
            { random: () => 0, now: Date.UTC(2026, 0, 15, 12, 30, 0) },
        );
        expect(expanded).not.toContain('secret note');
        expect(expanded).toContain('Ari/GM A X 3 1 A nimble rogue. 42 Winter 2026-01-15');
        expect(expanded).toMatch(/\d{2}:\d{2}$/);
    });

    test('trims oldest complete turns to fit maxContext without splitting tool pairs', () => {
        const snapshot = {
            components: { 'global-config': { value: { enabled: false } } },
            maxContext: 60,
            profile: { config: { max_tokens: 10 } },
            chat: {
                messages: [
                    { id: 'u1', payload: { is_user: true, mes: 'OLD '.repeat(30) } },
                    { id: 't1', payload: { is_user: false, is_system: true, extra: { tool_invocations: [{ id: 'c1', name: 'RollTheDice', parameters: {}, result: '12' }] } } },
                    { id: 'a1', payload: { is_user: false, mes: 'MIDDLE '.repeat(20) } },
                    { id: 'u2', payload: { is_user: true, mes: 'Current input.' } },
                ],
            },
        };
        const messages = composeNarratorMessages(snapshot);
        expect(JSON.stringify(messages)).not.toContain('OLD OLD');
        expect(messages.at(-1).content).toContain('Current input.');
        expect(messages.some(m => m.role === 'tool')).toBe(false);
    });

    test('loads Authors Note, maxContext, and reply formatting from native settings', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-an-'));
        const database = new DatabaseSync(':memory:');
        database.exec('CREATE TABLE documents(document_type TEXT, document_key TEXT, revision INTEGER, payload TEXT)');
        database.prepare('INSERT INTO documents VALUES (?, ?, ?, ?)').run('native-settings', 'current', 1, JSON.stringify({
            oai_settings: { openai_max_context: 4096 },
            power_user: {
                collapse_newlines: true,
                trim_sentences: true,
                user_prompt_bias: 'The door creaks',
                custom_stopping_strings: JSON.stringify(['\n{{user}}:']),
                custom_stopping_strings_macro: true,
            },
            extension_settings: {
                variables: { global: { weather: 'Rain' } },
                note: { default: 'Keep tension high.', defaultPosition: 1, defaultDepth: 2, defaultRole: 0 },
            },
        }));
        try {
            const sources = loadPromptSources({
                userRoot: root,
                database,
                chat: { metadata_json: JSON.stringify({ note_prompt: 'Focus on mystery.', variables: { clue: 'key' } }) },
            });
            expect(sources.maxContext).toBe(4096);
            expect(sources.authorsNote).toEqual({ content: 'Focus on mystery.', position: 'inChat', depth: 2, role: 'system' });
            expect(sources.variables).toEqual({ clue: 'key' });
            expect(sources.globalVariables).toEqual({ weather: 'Rain' });
            expect(sources.replyFormatting).toEqual({
                collapseNewlines: true,
                trimSentences: true,
                startReplyWith: 'The door creaks',
                stoppingStrings: ['\nUser:'],
            });
            const contributions = composePromptContributions({
                ...sources,
                components: { 'global-config': { value: { enabled: false } } },
                extensionPrompts: [{ content: 'Injected rule.', position: 'inChat', depth: 1, role: 'system' }],
                chat: { messages: [{ id: 'u1', payload: { is_user: true, mes: 'Look.' } }] },
            }).contributions;
            expect(contributions.some(c => c.kind === 'authorsNote' && c.content === 'Focus on mystery.')).toBe(true);
            expect(contributions.some(c => c.kind === 'extensionPrompt' && c.content === 'Injected rule.')).toBe(true);
        } finally {
            database.close();
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('forwards OpenRouter web search, middleout, verbosity, stop strings, and non-OpenAI opt-in top_k', () => {
        const draft = buildGenerationProfileDraft({
            mainApi: 'openai',
            chatCompletionSettings: {
                chat_completion_source: 'openrouter',
                openrouter_model: 'openai/gpt-4o-mini',
                enable_web_search: true,
                verbosity: 'low',
                openrouter_middleout: 'off',
                top_k_openai: 30,
            },
        });
        expect(draft.config).toMatchObject({
            enable_web_search: true,
            verbosity: 'low',
            middleout: 'off',
            top_k: 30,
            sendTopK: true,
        });
        const built = buildProviderRequest({
            profile: { provider: 'openrouter', config: { ...draft.config, stop: ['END'] } },
            secrets: { apiKey: 'test-key' },
            messages: [{ role: 'user', content: 'Hi' }],
        });
        expect(built.body.plugins).toEqual([{ id: 'web' }]);
        expect(built.body.transforms).toEqual([]);
        expect(built.body.verbosity).toBe('low');
        expect(built.body.top_k).toBe(30);
        expect(built.body.stop).toEqual(['END']);
    });

    test('keyword activation expires stale entries and caps overflow by routerMaxKeywordOverflow', () => {
        let scopeState = { activeRouterKeys: [], pinnedRouterKeys: [], keywordActivatedKeys: ['WI:1', 'WI:2', 'WI:3'] };
        const lore = {
            catalog: () => [
                { id: 'WI:1', keys: ['alpha'], depth: 1 },
                { id: 'WI:2', keys: ['beta'], depth: 2 },
                { id: 'WI:3', keys: ['gamma'], depth: 2 },
                { id: 'WI:4', keys: ['delta'], depth: 2 },
            ],
            getScopeState: () => ({ revision: 1, value: scopeState }),
        };
        const chats = {
            getChat: () => ({
                messages: [
                    { message_id: 'u1', is_user: true, mes: 'beta gamma' },
                    { message_id: 'a1', is_user: false, mes: 'delta' },
                ],
            }),
        };
        const repository = {
            getGenerationRun: () => ({
                id: 'run-1',
                chatId: 'chat-1',
                userMessageId: 'u1',
                assistantMessageId: 'a1',
                promptSnapshot: {
                    components: {
                        'campaign-config': {
                            value: { routerMaxActivations: 1, routerMaxKeywordOverflow: 1 },
                        },
                    },
                },
            }),
        };
        const result = executePostTurnJob({ repository, chats, lore, job: { kind: 'keyword-activation', runId: 'run-1' } });
        expect(result.output.expired).toEqual(['WI:1']);
        expect(result.output.keywordActivatedKeys.length).toBeLessThanOrEqual(2);
        expect(result.output.keywordActivatedKeys).toContain('WI:4');
        expect(result.scopeWrite.state.keywordActivatedKeys).toEqual(result.output.keywordActivatedKeys);
    });

    test('cartridge load reports keptCategories and updates routerCustomTags when updateExistingModules is true', () => {
        const settings = {
            routerCustomTags: [{ tag: 'SPELL', label: 'Spells', description: 'Old description', enabled: true }],
            customFields: [],
            customSyspromptLibrary: [],
            gameSystems: [],
        };
        const stored = {
            id: 'cart-1',
            payload: {
                routerCustomTags: [{ tag: 'SPELL', label: 'Spells', description: 'New description', enabled: true }],
            },
        };
        const kept = applyCartridgeLoad(structuredClone(settings), stored, ['lorebookAgent'], { updateExistingModules: false });
        expect(kept.keptCategories).toEqual([{ tag: 'SPELL', label: 'Spells' }]);
        const updatedSettings = structuredClone(settings);
        const updated = applyCartridgeLoad(updatedSettings, stored, ['lorebookAgent'], { updateExistingModules: true });
        expect(updated.keptCategories).toEqual([]);
        expect(updatedSettings.routerCustomTags[0].description).toBe('New description');
    });

    test('state tracker honors stateTrackerRunEvery cadence using durable run history', async () => {
        const database = new DatabaseSync(':memory:');
        database.exec(`
            CREATE TABLE multihog_generation_runs (id TEXT, chat_id TEXT, prompt_snapshot_json TEXT, created_at INTEGER);
            CREATE TABLE multihog_generation_jobs (run_id TEXT, kind TEXT, status TEXT, output_json TEXT);
        `);
        database.prepare('INSERT INTO multihog_generation_runs VALUES (?, ?, ?, ?)').run('r0', 'c1', JSON.stringify({ mode: 'append' }), 100);
        database.prepare('INSERT INTO multihog_generation_jobs VALUES (?, ?, ?, ?)').run('r0', 'state-tracker', 'succeeded', JSON.stringify({ changed: true }));
        database.prepare('INSERT INTO multihog_generation_runs VALUES (?, ?, ?, ?)').run('r1', 'c1', JSON.stringify({ mode: 'append' }), 200);
        database.prepare('INSERT INTO multihog_generation_jobs VALUES (?, ?, ?, ?)').run('r1', 'state-tracker', 'succeeded', JSON.stringify({ skipped: 'cadence' }));
        database.prepare('INSERT INTO multihog_generation_runs VALUES (?, ?, ?, ?)').run('r2', 'c1', JSON.stringify({ mode: 'append' }), 300);
        database.prepare('INSERT INTO multihog_generation_jobs VALUES (?, ?, ?, ?)').run('r2', 'state-tracker', 'queued', null);
        let completion = null;
        const repository = {
            database,
            getGenerationRun: () => ({
                id: 'r2',
                chatId: 'c1',
                mode: 'append',
                status: 'streaming',
                jobs: [],
                promptSnapshot: {
                    components: {
                        'global-config': { value: { enabled: true, paused: false } },
                        scheduler: { value: { stateTrackerRunEvery: 3 } },
                    },
                },
            }),
            getComponent: (scope, chatId, name) => name === 'scheduler'
                ? { value: { stateTrackerRunEvery: 3 } }
                : { value: { enabled: true, paused: false } },
            completeJob: payload => { completion = payload; return payload; },
        };
        await executeStateTrackerJob({
            repository,
            chats: {},
            lore: {},
            job: { id: 'j2', runId: 'r2', leaseToken: 'lt' },
            provider: {},
            directories: {},
            readSecret: () => '',
        });
        expect(completion?.output).toEqual({ skipped: 'cadence', changed: false });
        database.close();
    });

    test('narrator recall includes sc_ghosted messages while skipping ordinary is_system messages', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-recall-'));
        const configPath = path.join(tmpRoot, 'config.yaml');
        fs.writeFileSync(configPath, 'narratorRecallTimeoutMs: 2000\n');
        setConfigFilePath(configPath);
        const database = new DatabaseSync(':memory:');
        database.exec(`
            CREATE TABLE multihog_generation_runs (id TEXT, chat_id TEXT, user_message_id TEXT, prompt_snapshot_json TEXT);
            CREATE TABLE chats (id TEXT, revision INTEGER, owner_id TEXT, deleted_at INTEGER, metadata_json TEXT);
            CREATE TABLE chat_owners (id TEXT, kind TEXT, external_key TEXT);
            CREATE TABLE chat_messages (chat_id TEXT, message_id TEXT, ordinal INTEGER, revision INTEGER, payload_json TEXT);
            CREATE TABLE multihog_variant_selection (message_id TEXT, variant_id TEXT);
        `);
        database.prepare('INSERT INTO chat_owners VALUES (?, ?, ?)').run('o1', 'character', 'gm.png');
        database.prepare('INSERT INTO chats VALUES (?, ?, ?, NULL, ?)').run('c1', 2, 'o1', '{}');
        database.prepare('INSERT INTO multihog_generation_runs VALUES (?, ?, ?, ?)').run('r1', 'c1', 'm3', JSON.stringify({ mode: 'append' }));
        database.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?)').run('c1', 'm0', 0, 1, JSON.stringify({ is_user: false, is_system: true, mes: 'Ghosted scene.', extra: { sc_ghosted: true } }));
        database.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?)').run('c1', 'm1', 1, 1, JSON.stringify({ is_user: false, is_system: true, mes: 'Hidden system note.' }));
        database.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?)').run('c1', 'm2', 2, 1, JSON.stringify({ is_user: false, is_system: false, mes: 'Recent reply.' }));
        database.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?)').run('c1', 'm3', 3, 1, JSON.stringify({ is_user: true, is_system: false, mes: 'Next action.' }));
        let seenHistory = [];
        const repository = {
            database,
            userRoot: os.tmpdir(),
            completePromptSnapshotJob: () => {},
        };
        const task = prepareNarratorRecall(repository, {
            id: 'j1', runId: 'r1', chatId: 'c1', leaseToken: 'lt', inputRevisions: { chat: 2 },
        }, () => ({ history }) => {
            seenHistory = history;
            return null;
        });
        expect(typeof task).toBe('function');
        await task({ signal: new AbortController().signal });
        expect(seenHistory.map(m => m.text)).toEqual(['Ghosted scene.', 'Recent reply.']);
        database.close();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    });
});
