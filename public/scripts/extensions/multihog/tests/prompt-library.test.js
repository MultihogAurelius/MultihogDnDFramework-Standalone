import { describe, expect, it, vi } from 'vitest';
import { buildDefaultSettings } from '../src/state/defaults.js';
import { assertStateRegistryExhaustive, stateAuthorityForKey } from '../../../multihog/schema-registry.js';
import {
    GAMEPLAY_PROMPT_DEFAULTS,
    GAMEPLAY_PROMPT_KEYS,
    expandPromptTemplate,
} from '../../../multihog/gameplay-prompts.js';
import {
    listPromptEntries,
    searchPromptEntries,
    validatePromptRegistry,
    PROMPT_CATEGORIES,
} from '../../../multihog/prompt-registry.js';
import { computeLineDiff, renderDiffHtml } from '../../../multihog/prompt-library-diff.js';
import {
    createPromptLibraryPersistence,
    isPromptEntryWritable,
    readPromptLibraryState,
} from '../../../multihog/prompt-library-controller.js';
import {
    bindNativeAgentConfiguration,
    createAgentConfigurationEditor,
} from '../../../multihog/native-agent-configuration.js';
import {
    refreshPromptConfigurationViews,
    registerPromptConfigurationView,
} from '../../../multihog/prompt-configuration-views.js';

describe('Prompt Library Registry & Defaults', () => {
    it('validates registry completeness with zero duplicate IDs and valid schema authorities', () => {
        const defaults = buildDefaultSettings();
        const entries = listPromptEntries(defaults);
        expect(entries.length).toBeGreaterThanOrEqual(70);
        expect(validatePromptRegistry(entries)).toBe(true);
        const ids = entries.map(e => e.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const cat of PROMPT_CATEGORIES) {
            expect(entries.some(e => e.category === cat.id)).toBe(true);
        }
        for (const key of GAMEPLAY_PROMPT_KEYS) {
            expect(stateAuthorityForKey(key)).not.toBeNull();
            expect(defaults[key]).toBe(GAMEPLAY_PROMPT_DEFAULTS[key]);
        }
    });

    it('keeps state registry exhaustive over all default settings keys', () => {
        expect(assertStateRegistryExhaustive(Object.keys(buildDefaultSettings()))).toBe(true);
    });

    it('discovers D&D assumptions across categories via full-text search with highlighted snippets', () => {
        const defaults = buildDefaultSettings();
        const entries = listPromptEntries(defaults);
        for (const term of ['D&D', 'Hit Dice', 'XP', 'Class', 'spell slots', 'BAB', 'GP']) {
            const hits = searchPromptEntries(entries, { query: term }, defaults);
            expect(hits.length, `Expected search hits for "${term}"`).toBeGreaterThan(0);
            expect(hits.every(h => typeof h.snippet === 'string' && h.matchLength === term.length)).toBe(true);
        }
    });

    it('filters modified-only, cartridge-included, editable, and read-only entries accurately', () => {
        const defaults = buildDefaultSettings();
        const modifiedState = {
            ...defaults,
            combatDeathRulePrompt: 'All defeated foes fall unconscious until stabilized.',
            npcRelationshipStateTrackerPrompt: 'Track Respect only.',
        };
        const entries = listPromptEntries(modifiedState);
        const modifiedHits = searchPromptEntries(entries, { filter: 'modified' }, modifiedState);
        expect(modifiedHits.map(h => h.entry.id)).toContain('combat.deathRule');
        expect(modifiedHits.map(h => h.entry.id)).toContain('tracker.relationshipCommand');
        expect(modifiedHits.length).toBe(2);

        const cartridgeHits = searchPromptEntries(entries, { filter: 'cartridge' }, modifiedState);
        expect(cartridgeHits.every(h => Boolean(h.entry.cartridgeGroup))).toBe(true);
        expect(cartridgeHits.length).toBeGreaterThan(40);

        const readonlyHits = searchPromptEntries(entries, { filter: 'readonly' }, modifiedState);
        expect(readonlyHits.length).toBeGreaterThanOrEqual(5);
        expect(readonlyHits.every(h => h.entry.access === 'readonly' && h.entry.readonlyReason.length > 0)).toBe(true);

        const editableHits = searchPromptEntries(entries, { filter: 'editable' }, modifiedState);
        expect(editableHits.every(h => h.entry.access === 'editable')).toBe(true);
    });

    it('includes dynamic custom Narrator snippets and custom Tracker modules', () => {
        const state = {
            ...buildDefaultSettings(),
            customSyspromptLibrary: [
                { id: '11111111-1111-4111-8111-111111111111', tag: 'sanity_rules', content: 'Track sanity.', enabled: true, scope: 'chat' },
            ],
            customFields: [
                { id: '22222222-2222-4222-8222-222222222222', tag: 'HEAT', label: 'Heat', prompt: 'Track police heat.', enabled: true, scope: 'chat' },
            ],
        };
        const entries = listPromptEntries(state);
        expect(entries.some(e => e.id === 'narrator.snippet.11111111-1111-4111-8111-111111111111')).toBe(true);
        expect(entries.some(e => e.id === 'tracker.custom.22222222-2222-4222-8222-222222222222')).toBe(true);
    });
});

describe('expandPromptTemplate', () => {
    it('expands conditionals before substituting values so player text stays literal', () => {
        const result = expandPromptTemplate('{{#show}}Name: {{name}}{{/show}}', {
            show: true,
            name: '{{#secret}}DO_NOT_EXPAND{{/secret}} {{other}}',
            other: 'LEAKED',
        });
        expect(result).toBe('Name: {{#secret}}DO_NOT_EXPAND{{/secret}} {{other}}');
    });

    it('supports fallback defaults and optional single-brace expansion', () => {
        expect(expandPromptTemplate('Hello {{name|Traveler}} — {periodLabel}', { name: '', periodLabel: 'Days 1–7' }, { singleBrace: true }))
            .toBe('Hello Traveler — Days 1–7');
    });

    it('guards against runaway template expansion', () => {
        const huge = 'x'.repeat(200_000);
        expect(() => expandPromptTemplate('{{a}}{{a}}{{a}}{{a}}{{a}}{{a}}', { a: huge })).toThrow(/one million characters/i);
    });
});

describe('Line Diff & HTML Rendering', () => {
    it('reports identical prompts and highlights additions and removals accurately', () => {
        expect(computeLineDiff('line1\nline2', 'line1\nline2').identical).toBe(true);
        const diff = computeLineDiff('a\nb\nc', 'a\nB_NEW\nc\nd');
        expect(diff.identical).toBe(false);
        expect(diff.removedCount).toBe(1);
        expect(diff.addedCount).toBe(2);
        const html = renderDiffHtml(diff);
        expect(html).toContain('rt-pl-diff-remove');
        expect(html).toContain('rt-pl-diff-add');
        expect(html).toContain('B_NEW');
    });
});

describe('Prompt Library Controller & Expanded Previews', () => {
    it('renders expanded previews without mutating state or invoking AI calls', () => {
        const state = buildDefaultSettings();
        const before = JSON.stringify(state);
        const entries = listPromptEntries(state);
        const previewEntries = entries.filter(e => typeof e.preview === 'function');
        expect(previewEntries.length).toBeGreaterThan(5);
        for (const entry of previewEntries) {
            const preview = entry.preview(state);
            expect(typeof preview.text).toBe('string');
            expect(preview.text.length).toBeGreaterThan(0);
        }
        expect(JSON.stringify(state)).toBe(before);
    });

    it('delegates field edits and emptyMeansDefault resets strictly through the owning writer', async () => {
        const store = {
            'global-config': { revision: 3, value: { npcRelationshipStateTrackerPrompt: '' } },
            'campaign-config': { revision: 5, value: {} },
            scheduler: { revision: 1, value: {} },
        };
        const commitField = vi.fn(async (component, values) => {
            Object.assign(store[component].value, values);
            store[component].revision += 1;
        });
        const afterCommit = vi.fn();
        const controller = createPromptLibraryPersistence({
            read: (component) => ({ scopeId: component === 'global-config' ? 'current' : 'chat-1', revision: store[component].revision, value: store[component].value }),
            identity: () => ({ state: 'loaded', chatId: 'chat-1' }),
            signal: () => new AbortController().signal,
            commitField,
            afterCommit,
        });
        const entries = listPromptEntries(buildDefaultSettings());
        const relEntry = entries.find(e => e.id === 'tracker.relationshipCommand');
        await controller.saveEntry(relEntry, 'Custom respect axis.');
        expect(commitField).toHaveBeenCalledWith('global-config', { npcRelationshipStateTrackerPrompt: 'Custom respect axis.' }, expect.objectContaining({ chatId: 'chat-1' }));
        expect(afterCommit).toHaveBeenCalledTimes(1);

        await controller.resetEntry(relEntry);
        expect(commitField).toHaveBeenLastCalledWith('global-config', { npcRelationshipStateTrackerPrompt: '' }, expect.objectContaining({ chatId: 'chat-1' }));
    });

    it('blocks editing campaign-scoped prompts when no campaign chat is loaded', () => {
        const entries = listPromptEntries(buildDefaultSettings());
        const campaignEntry = entries.find(e => e.id === 'combat.deathRule');
        const globalEntry = entries.find(e => e.id === 'maps.architectTopology');
        expect(isPromptEntryWritable(campaignEntry, { campaignLoaded: false }).writable).toBe(false);
        expect(isPromptEntryWritable(campaignEntry, { campaignLoaded: true }).writable).toBe(true);
        expect(isPromptEntryWritable(globalEntry, { campaignLoaded: false }).writable).toBe(true);
    });

    it('saves and relocks Narrator base sections via the Control Room writer', async () => {
        const store = {
            'global-config': { revision: 2, value: { customSyspromptLibrary: [] } },
            'campaign-config': { revision: 4, value: {} },
            scheduler: { revision: 1, value: {} },
        };
        const commitControlRoom = vi.fn(async (ops) => {
            if (ops[0].type === 'unlock') {
                store['global-config'].value.customSyspromptLibrary.push({
                    id: ops[0].id, tag: ops[0].tag, origin: 'unlocked_base', baseTag: ops[0].tag, content: ops[1].content, enabled: true, scope: 'chat',
                });
            } else if (ops[0].type === 'relock') {
                store['global-config'].value.customSyspromptLibrary = [];
            }
            return { ok: true, detached: false };
        });
        const controller = createPromptLibraryPersistence({
            read: (component) => ({ scopeId: component === 'global-config' ? 'current' : 'chat-1', revision: store[component].revision, value: store[component].value }),
            identity: () => ({ state: 'loaded', chatId: 'chat-1' }),
            signal: () => new AbortController().signal,
            commitControlRoom,
            captureContext: () => ({ chat: { chatId: 'chat-1', revision: 1 }, globalView: { revision: 2 }, campaignView: { revision: 4 } }),
            newId: () => '33333333-3333-4333-8333-333333333333',
            afterCommit: vi.fn(),
        });
        const roleEntry = listPromptEntries(buildDefaultSettings()).find(e => e.id === 'narrator.section.role');
        await controller.saveEntry(roleEntry, 'Custom sci-fi GM role.');
        expect(commitControlRoom.mock.calls[0][0][0].type).toBe('unlock');
        expect(commitControlRoom.mock.calls[0][0][1]).toMatchObject({ type: 'edit', tag: 'role', content: 'Custom sci-fi GM role.' });

        await controller.resetEntry(roleEntry);
        expect(commitControlRoom.mock.calls[1][0]).toEqual([{ type: 'relock', tag: 'role' }]);
    });

    it('keeps Prompt Library and original settings controls synchronized over one authoritative store', async () => {
        vi.useFakeTimers();
        try {
            const defaults = buildDefaultSettings();
            const store = {
                'global-config': { revision: 1, value: { mapArchitectSystemPrompt: defaults.mapArchitectSystemPrompt } },
                'campaign-config': { revision: 1, value: {} },
                'tracker-config': { revision: 0, value: {} },
                map: { revision: 0, value: {} },
                scheduler: { revision: 1, value: {} },
            };
            const chatId = 'chat-sync-1';
            const ac = new AbortController();
            const identity = () => ({ state: 'loaded', chatId });
            const read = (component) => ({
                component,
                scopeId: component === 'global-config' ? 'current' : chatId,
                revision: store[component].revision,
                value: structuredClone(store[component].value),
            });
            const writeGlobal = vi.fn(async (values, opts) => {
                expect(opts.expectedRevision).toBe(store['global-config'].revision);
                Object.assign(store['global-config'].value, structuredClone(values));
                store['global-config'].revision += 1;
                return read('global-config');
            });
            const writeCampaign = vi.fn(async (values, opts) => {
                expect(opts.expectedRevision).toBe(store['campaign-config'].revision);
                Object.assign(store['campaign-config'].value, structuredClone(values));
                store['campaign-config'].revision += 1;
                return read('campaign-config');
            });

            class Control extends EventTarget { value = ''; checked = false; disabled = false; style = {}; }
            const mapInput = new Control();
            const root = {
                querySelector: sel => (sel === '#rpg_map_architect_system_prompt' ? mapInput : null),
            };
            const binding = bindNativeAgentConfiguration(root, {
                identity,
                signal: () => ac.signal,
                read,
                createEditor: (component, opts) => createAgentConfigurationEditor(component, {
                    ...opts,
                    identity,
                    signal: () => ac.signal,
                    read,
                    global: writeGlobal,
                    campaign: writeCampaign,
                    register: () => () => {},
                }),
                afterSaved: () => {},
                report: err => { throw err; },
                flush: async () => {},
            });
            expect(mapInput.value).toBe(defaults.mapArchitectSystemPrompt);

            const persistence = createPromptLibraryPersistence({
                read,
                identity,
                signal: () => ac.signal,
                commitField: (component, values, opts) => binding.save(component, values, opts),
                afterCommit: () => binding.refresh(),
            });
            const mapEntry = listPromptEntries(defaults).find(e => e.id === 'maps.architectPlacement');
            await persistence.saveEntry(mapEntry, 'Edited from Prompt Library', { root });
            expect(store['global-config'].value.mapArchitectSystemPrompt).toBe('Edited from Prompt Library');
            expect(mapInput.value).toBe('Edited from Prompt Library');

            // Edit from the original control and verify Prompt Library reads the exact same value.
            mapInput.value = 'Edited from original tab';
            mapInput.dispatchEvent(new Event('input'));
            await vi.advanceTimersByTimeAsync(700);
            expect(store['global-config'].value.mapArchitectSystemPrompt).toBe('Edited from original tab');
            const refreshed = readPromptLibraryState({ read, identity });
            expect(mapEntry.getValue(refreshed.state)).toBe('Edited from original tab');

            binding.dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it('fences stale campaign writes on chat switch and fails closed on 409 revision conflicts', async () => {
        const store = {
            'global-config': { revision: 1, value: {} },
            'campaign-config': { revision: 2, value: { combatDeathRulePrompt: 'Original rule' } },
            scheduler: { revision: 1, value: {} },
        };
        const chat1Signal = new AbortController();
        let activeChat = 'chat-1';
        const commitField = vi.fn(async (component, values, opts) => {
            if (opts.signal?.aborted) {
                throw Object.assign(new Error('The configuration view campaign changed.'), { code: 'CHAT_CHANGED' });
            }
            const err = new Error('Revision conflict');
            err.code = 'REVISION_CONFLICT';
            err.status = 409;
            throw err;
        });
        const persistence = createPromptLibraryPersistence({
            read: (component) => ({
                scopeId: component === 'global-config' ? 'current' : activeChat,
                revision: store[component].revision,
                value: structuredClone(store[component].value),
            }),
            identity: () => ({ state: 'loaded', chatId: activeChat }),
            signal: () => chat1Signal.signal,
            commitField,
            afterCommit: vi.fn(),
        });
        const deathEntry = listPromptEntries(buildDefaultSettings()).find(e => e.id === 'combat.deathRule');
        await expect(persistence.saveEntry(deathEntry, 'Conflicting edit')).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
        expect(store['campaign-config'].value.combatDeathRulePrompt).toBe('Original rule');

        // Simulate switching chats and aborting the previous view signal.
        activeChat = 'chat-2';
        chat1Signal.abort();
        await expect(persistence.saveEntry(deathEntry, 'Stale cross-chat edit')).rejects.toThrow(/changed/i);
        expect(store['campaign-config'].value.combatDeathRulePrompt).toBe('Original rule');
    });

    it('refreshes registered Prompt Library views when cartridge load notifies prompt configuration views', () => {
        const root = {};
        let observed = '';
        const store = { combatDeathRulePrompt: 'Stock rule' };
        const unregister = registerPromptConfigurationView(root, 'prompt-library', () => {
            observed = store.combatDeathRulePrompt;
        });
        store.combatDeathRulePrompt = 'Loaded cartridge death rule';
        refreshPromptConfigurationViews(root);
        expect(observed).toBe('Loaded cartridge death rule');
        unregister();
    });
});
