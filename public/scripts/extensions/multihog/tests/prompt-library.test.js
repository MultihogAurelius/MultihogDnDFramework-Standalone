import { describe, expect, it, vi } from 'vitest';
import { buildDefaultSettings } from '../src/state/defaults.js';
import { assertStateRegistryExhaustive, componentKeys, stateAuthorityForKey } from '../../../multihog/schema-registry.js';
import { applyControlRoomOperations } from '../../../multihog/control-room-contract.js';
import { resolvePromptSettings } from '../../../multihog/managed-main.js';
import { createStockModulePromptEditor } from '../../../multihog/stock-module-prompt-editor.js';
import { renderPromptLibraryBadge } from '../../../multihog/prompt-library-ui.js';
import { RT_PROMPTS } from '../constants.js';
import {
    GAMEPLAY_PROMPT_DEFAULTS,
    GAMEPLAY_PROMPT_KEYS,
    expandPromptTemplate,
} from '../../../multihog/gameplay-prompts.js';
import { MAPPED_FOOTER_GUIDANCE } from '../../../multihog/spatial-prompts.js';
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

function createStrictStoreRead(store, chatId = 'chat-1') {
    const defaults = buildDefaultSettings();
    return (component, { chatId: requestedChatId = chatId, fields = componentKeys(component) } = {}) => {
        const owned = new Set(componentKeys(component));
        if (!Array.isArray(fields) || fields.some(field => !owned.has(field))) {
            throw new TypeError(`Read fields must belong to ${component}.`);
        }
        const stored = store[component]?.value || {};
        const value = Object.fromEntries([...new Set(fields)].flatMap(field => {
            const source = Object.hasOwn(stored, field) ? stored : defaults;
            return Object.hasOwn(source, field) ? [[field, structuredClone(source[field])]] : [];
        }));
        return {
            component,
            scopeId: component === 'global-config' ? 'current' : requestedChatId,
            revision: store[component]?.revision || 0,
            value,
        };
    };
}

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

    it('exposes the shared mapped footer rule as a read-only fixed contract', () => {
        const defaults = buildDefaultSettings();
        const entries = listPromptEntries(defaults);
        const entry = entries.find(candidate => candidate.id === 'readonly.mappedFooterGuidance');
        expect(entry).toMatchObject({ access: 'readonly', subcategory: 'Fixed Technical Contracts' });
        expect(entry.getValue(defaults)).toBe(MAPPED_FOOTER_GUIDANCE);
        expect(searchPromptEntries(entries, { query: 'complete mapped path' }, defaults)
            .some(hit => hit.entry.id === entry.id)).toBe(true);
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
        const defaults = buildDefaultSettings();
        const store = {
            'global-config': { revision: 2, value: { customSyspromptLibrary: [], syspromptSnippetDatabase: [] } },
            'campaign-config': { revision: 4, value: { setup: { version: 4, customFieldStates: {}, syspromptSnippetStates: {}, gameSystemStates: {} }, syspromptModules: {} } },
            scheduler: { revision: 1, value: {} },
        };
        const read = createStrictStoreRead(store, 'chat-1');
        const commitControlRoom = vi.fn(async (ops) => {
            const draft = resolvePromptSettings({
                ...store['global-config'].value,
                ...store['campaign-config'].value,
            });
            applyControlRoomOperations(draft, ops, { raw: RT_PROMPTS['sysprompt.txt'], chatId: 'chat-1' });
            store['global-config'].value.customSyspromptLibrary = structuredClone(draft.customSyspromptLibrary);
            store['global-config'].value.syspromptSnippetDatabase = structuredClone(draft.syspromptSnippetDatabase);
            store['campaign-config'].value.setup = structuredClone(draft.setup);
            store['campaign-config'].value.syspromptModules = structuredClone(draft.syspromptModules);
            store['global-config'].revision += 1;
            store['campaign-config'].revision += 1;
            return { ok: true, detached: false };
        });
        const controller = createPromptLibraryPersistence({
            read,
            identity: () => ({ state: 'loaded', chatId: 'chat-1' }),
            signal: () => new AbortController().signal,
            commitControlRoom,
            captureContext: () => ({ chat: { chatId: 'chat-1', revision: 1 }, globalView: { revision: store['global-config'].revision }, campaignView: { revision: store['campaign-config'].revision } }),
            newId: () => '33333333-3333-4333-8333-333333333333',
            afterCommit: vi.fn(),
        });
        const roleEntry = listPromptEntries(defaults).find(e => e.id === 'narrator.section.role');
        await controller.saveEntry(roleEntry, 'Custom sci-fi GM role.');
        expect(commitControlRoom.mock.calls[0][0][0].type).toBe('unlock');
        expect(commitControlRoom.mock.calls[0][0][1]).toMatchObject({ type: 'edit', tag: 'role', content: 'Custom sci-fi GM role.' });
        const afterSave = readPromptLibraryState({ read, identity: () => ({ state: 'loaded', chatId: 'chat-1' }) }).state;
        expect(roleEntry.isModified(afterSave)).toBe(true);
        expect(roleEntry.getValue(afterSave)).toBe('Custom sci-fi GM role.');

        await controller.resetEntry(roleEntry);
        expect(commitControlRoom.mock.calls[1][0]).toEqual([{ type: 'relock', tag: 'role' }]);
        const afterReset = readPromptLibraryState({ read, identity: () => ({ state: 'loaded', chatId: 'chat-1' }) }).state;
        expect(roleEntry.isModified(afterReset)).toBe(false);
    });

    it('reads only requested fields like sqlite-state-store and reflects edited <role> and [COMBAT] prompts', async () => {
        const defaults = buildDefaultSettings();
        const chat1Store = {
            'global-config': { revision: 1, value: { customSyspromptLibrary: [], syspromptSnippetDatabase: [] } },
            'campaign-config': { revision: 1, value: {} },
            scheduler: { revision: 1, value: {} },
        };
        const readChat1 = createStrictStoreRead(chat1Store, 'chat-1');

        // Confirm strict reader returns {} when fields: [] is passed.
        expect(readChat1('global-config', { fields: [] }).value).toEqual({});

        // Apply Narrator <role> override through real Control Room reducer.
        const roleId = '44444444-4444-4444-8444-444444444444';
        const draft = resolvePromptSettings({
            ...chat1Store['global-config'].value,
            ...chat1Store['campaign-config'].value,
        });
        applyControlRoomOperations(draft, [
            { type: 'unlock', id: roleId, tag: 'role' },
            { type: 'edit', id: roleId, tag: 'role', content: 'Custom grimdark narrator role.', description: 'Unlocked override of <role>' },
        ], { raw: RT_PROMPTS['sysprompt.txt'], chatId: 'chat-1' });
        chat1Store['global-config'].value.customSyspromptLibrary = structuredClone(draft.customSyspromptLibrary);
        chat1Store['global-config'].value.syspromptSnippetDatabase = structuredClone(draft.syspromptSnippetDatabase);
        chat1Store['campaign-config'].value.setup = structuredClone(draft.setup);
        chat1Store['campaign-config'].value.syspromptModules = structuredClone(draft.syspromptModules);
        chat1Store['global-config'].revision += 1;
        chat1Store['campaign-config'].revision += 1;

        // Apply State Tracker [COMBAT] edit through real stock module editor.
        const stockEditor = createStockModulePromptEditor('combat', 'COMBAT', {
            read: readChat1,
            signal: new AbortController().signal,
            write: async (values, opts) => {
                expect(opts.expectedRevision).toBe(chat1Store['campaign-config'].revision);
                Object.assign(chat1Store['campaign-config'].value, structuredClone(values));
                chat1Store['campaign-config'].revision += 1;
                return {
                    component: 'campaign-config',
                    scopeId: 'chat-1',
                    revision: chat1Store['campaign-config'].revision,
                    value: structuredClone(chat1Store['campaign-config'].value),
                };
            },
        });
        await stockEditor.save('Custom combat rules', 5);

        const loaded = readPromptLibraryState({ read: readChat1, identity: () => ({ state: 'loaded', chatId: 'chat-1' }) });
        const entries = listPromptEntries(loaded.state);
        const roleEntry = entries.find(e => e.id === 'narrator.section.role');
        const combatEntry = entries.find(e => e.id === 'tracker.stock.combat');

        expect(roleEntry.getValue(loaded.state)).toBe('Custom grimdark narrator role.');
        expect(roleEntry.isModified(loaded.state)).toBe(true);
        expect(combatEntry.getValue(loaded.state)).toBe('Custom combat rules');
        expect(combatEntry.isModified(loaded.state)).toBe(true);

        const badge = {
            textContent: '',
            classes: new Set(),
            classList: {
                toggle(name, force) {
                    if (force) badge.classes.add(name);
                    else badge.classes.delete(name);
                },
            },
        };
        const fakeRoot = { getElementById: id => (id === 'rpg_tracker_prompt_library_badge' ? badge : null) };
        const count = renderPromptLibraryBadge(fakeRoot, {
            readState: () => readPromptLibraryState({ read: readChat1, identity: () => ({ state: 'loaded', chatId: 'chat-1' }) }),
        });
        expect(count).toBe(2);
        expect(badge.textContent).toBe('2 modified');
        expect(badge.classes.has('is-modified')).toBe(true);

        // A second campaign with setup: null must not inherit chat-1's chat-scoped <role> override.
        const chat2Store = {
            'global-config': chat1Store['global-config'],
            'campaign-config': { revision: 0, value: { setup: null } },
            scheduler: { revision: 0, value: {} },
        };
        const readChat2 = createStrictStoreRead(chat2Store, 'chat-2');
        const chat2State = readPromptLibraryState({ read: readChat2, identity: () => ({ state: 'loaded', chatId: 'chat-2' }) }).state;
        expect(roleEntry.isModified(chat2State)).toBe(false);
        expect(roleEntry.getValue(chat2State)).toBe(roleEntry.getDefault(defaults));
    });

    it('passes a signal getter function to lore, CYOA, and economy editors', async () => {
        const defaults = buildDefaultSettings();
        const store = {
            'global-config': { revision: 2, value: {} },
            'campaign-config': { revision: 3, value: {} },
            scheduler: { revision: 1, value: {} },
        };
        const read = createStrictStoreRead(store, 'chat-1');
        const ac = new AbortController();

        const loreSubmit = vi.fn(async () => ({ detached: false }));
        const loreEditor = vi.fn(({ signal }) => {
            expect(typeof signal).toBe('function');
            expect(signal()).toBe(ac.signal);
            return { submit: loreSubmit };
        });

        const cyoaCommit = vi.fn(async () => ({ detached: false }));
        const cyoaEditor = vi.fn(async ({ signal }) => {
            expect(typeof signal).toBe('function');
            expect(signal()).toBe(ac.signal);
            return { commit: cyoaCommit };
        });

        const econStage = vi.fn();
        const econFlush = vi.fn(async () => {});
        const economyEditor = vi.fn(({ signal }) => {
            expect(typeof signal).toBe('function');
            expect(signal()).toBe(ac.signal);
            return { stage: econStage, flush: econFlush };
        });

        const controller = createPromptLibraryPersistence({
            read,
            identity: () => ({ state: 'loaded', chatId: 'chat-1' }),
            signal: () => ac.signal,
            loreEditor,
            cyoaEditor,
            economyEditor,
            afterCommit: vi.fn(),
        });
        const entries = listPromptEntries(defaults);
        const npcLoreEntry = entries.find(e => e.id === 'lorebook.module.npc');
        const cyoaEntry = entries.find(e => e.id === 'narrator.cyoaCustomPrompt');
        const econEntry = entries.find(e => e.id === 'narrator.economyAnchor');

        await controller.saveEntry(npcLoreEntry, 'Custom NPC lore rule.');
        expect(loreSubmit).toHaveBeenCalledWith({ type: 'stock-set', id: 'npc', field: 'instruction', value: 'Custom NPC lore rule.' }, 2);

        await controller.resetEntry(npcLoreEntry);
        expect(loreSubmit).toHaveBeenLastCalledWith({ type: 'stock-reset', id: 'npc' }, 2);

        await controller.saveEntry(cyoaEntry, 'Custom CYOA prompt.');
        expect(cyoaCommit).toHaveBeenCalledWith({ type: 'settings', values: { customPromptText: 'Custom CYOA prompt.' } });

        await controller.saveEntry(econEntry, '1 credit = $10');
        expect(econStage).toHaveBeenCalledWith('1 credit = $10', 0);
        expect(econFlush).toHaveBeenCalledTimes(1);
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
