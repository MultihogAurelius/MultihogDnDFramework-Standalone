import { expect, test } from '@jest/globals';
import { applyCartridgeLoad, prepareNewCampaignCartridgePreferences, validateCartridgeLoad } from '../src/multihog/cartridge-load.js';
import { resolvePromptSettings } from '../public/scripts/multihog/managed-main.js';
import { getFactoryCartridgePayload, CARTRIDGE_PAYLOAD_GROUPS } from '../public/scripts/extensions/multihog/src/state/factory-and-diff.js';

test('all shipped cartridge groups remain loadable without modifying stored payloads', () => {
    const payload = getFactoryCartridgePayload(), before = structuredClone(payload);
    const settings = resolvePromptSettings({});
    const result = applyCartridgeLoad(settings, { payload }, CARTRIDGE_PAYLOAD_GROUPS.map(group => group.id));
    expect(payload).toEqual(before);
    expect(result.keys).toContain('setup');
    expect(settings.setup.version).toBe(4);
    expect(settings.cyoaConfig.buttonColor).toBeUndefined();
    expect(settings.cyoaVisualConfig.buttonColor).toBeDefined();
});

test('nested sparse overrides recover all omitted factory values without rewriting stored data', () => {
    const settings = resolvePromptSettings({}), payload = { cyoaConfig: { buttonColor: '#123456' } }, before = structuredClone(payload);
    applyCartridgeLoad(settings, { payload }, ['cyoa']);
    expect(settings.cyoaVisualConfig.buttonColor).toBe('#123456');
    expect(settings.cyoaVisualConfig.buttonOpacity).toBeDefined();
    expect(Object.keys(settings.cyoaConfig).length).toBeGreaterThan(1);
    expect(payload).toEqual(before);
});

test('unknown, duplicate groups and incoming snapshots fail closed', () => {
    const base = { cartridgeId: 'stored', groups: ['cyoa'] };
    expect(() => validateCartridgeLoad(base)).not.toThrow();
    for (const input of [{ ...base, payload: {} }, { ...base, groups: [] }, { ...base, groups: ['cyoa', 'cyoa'] }, { ...base, groups: ['fake'] }]) {
        expect(() => validateCartridgeLoad(input)).toThrow();
    }
});

test('stored credentials, unknown keys and wrong field shapes cannot become configuration', () => {
    for (const payload of [{ openaiKey: 'secret' }, { unsupported: true }, { syspromptModules: [] }, { customFields: {} }]) {
        expect(() => applyCartridgeLoad(resolvePromptSettings({}), { payload }, ['stateTracker', 'gameSystems'])).toThrow();
    }
});

test('duplicate or unidentified catalog entries cannot replace committed definitions', () => {
    const field = { id: '498568fa-28bd-480a-a60b-b10d109d899c', tag: 'COURAGE', scope: 'chat', enabled: true };
    for (const customFields of [[{ ...field, id: 'timestamp' }], [field, field], [field, { ...field, id: '633cfbd5-6647-4824-bf3c-bdb538ca66fd' }]]) {
        expect(() => applyCartridgeLoad(resolvePromptSettings({}), { payload: { customFields } }, ['gameSystems'])).toThrow();
    }
});

test('saved timestamp IDs load as stable UUIDs with linked sections and activation intact', () => {
    const snippetId = '1700000000000', systemId = '1700000000001';
    const existingId = '498568fa-28bd-480a-a60b-b10d109d899c';
    const stored = { payload: {
        customSyspromptLibrary: [{ id: snippetId, scope: 'chat', enabled: true, content: '<custom>Rules</custom>' },
            { id: existingId, scope: 'global', enabled: false }],
        syspromptSectionOrder: [`lib:${snippetId}`, `lib:${existingId}`],
        gameSystems: [{ id: systemId, scope: 'chat', enabled: true, syspromptLibraryId: snippetId }],
    } };
    const original = structuredClone(stored);
    const settings = resolvePromptSettings({});
    applyCartridgeLoad(settings, stored, ['stateTracker']);
    const normalizedId = settings.syspromptSnippetDatabase[0].id;
    expect(normalizedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(settings.syspromptSnippetDatabase[1].id).toBe(existingId);
    expect(settings.syspromptSectionOrder).toEqual([`lib:${normalizedId}`, `lib:${existingId}`]);
    expect(settings.setup.syspromptSnippetStates[normalizedId]).toBe(true);
    applyCartridgeLoad(settings, stored, ['gameSystems']);
    expect(settings.gameSystemDatabase[0].syspromptLibraryId).toBe(normalizedId);
    const repeated = resolvePromptSettings({});
    applyCartridgeLoad(repeated, stored, ['stateTracker', 'gameSystems']);
    expect(repeated.syspromptSnippetDatabase).toEqual(settings.syspromptSnippetDatabase);
    expect(repeated.gameSystemDatabase).toEqual(settings.gameSystemDatabase);
    expect(stored).toEqual(original);
});

test('prepareNewCampaignCartridgePreferences keeps storage sparse and merges catalogs additively as chat-scoped', () => {
    const existingSnippetId = '11111111-1111-4111-8111-111111111111';
    const matchingSnippetId = '22222222-2222-4222-8222-222222222222';
    const conflictSnippetId = '33333333-3333-4333-8333-333333333333';
    const missingSnippetId = '44444444-4444-4444-8444-444444444444';
    const systemId = '55555555-5555-4555-8555-555555555555';
    const globalFieldId = '66666666-6666-4666-8666-666666666666';
    const newFieldId = '77777777-7777-4777-8777-777777777777';

    const config = {
        syspromptSnippetDatabase: [
            { id: existingSnippetId, scope: 'chat', name: 'Existing Campaign Snippet', content: '<other/>' },
            { id: matchingSnippetId, scope: 'chat', name: 'Shared', content: '<shared/>' },
            { id: conflictSnippetId, scope: 'chat', name: 'Edited', content: '<live-edited/>' },
        ],
        trackerModuleDatabase: [
            { id: globalFieldId, tag: 'SANITY', scope: 'global', globalEnabled: false, label: 'Global Sanity', prompt: 'Live' },
        ],
        gameSystemDatabase: [],
    };
    const stored = {
        id: '99999999-9999-4999-8999-999999999999',
        payload: {
            customCreationEnabled: true,
            creationUserPrompt: 'Build {{name}}',
            narrativePacing: 'high_agency',
            use24hTime: true,
            cyoaConfig: { buttonColor: '#123456' },
            customSyspromptLibrary: [
                { id: matchingSnippetId, scope: 'chat', enabled: true, name: 'Shared', content: '<shared/>' },
                { id: conflictSnippetId, scope: 'chat', enabled: true, name: 'Edited', content: '<cartridge-original/>' },
                { id: missingSnippetId, scope: 'global', enabled: true, name: 'Imported', content: '<imported/>' },
            ],
            syspromptSectionOrder: [`lib:${matchingSnippetId}`, `lib:${conflictSnippetId}`, `lib:${missingSnippetId}`],
            customFields: [
                { id: '88888888-8888-4888-8888-888888888888', tag: 'SANITY', scope: 'chat', enabled: true, label: 'Cartridge Sanity', prompt: 'Old' },
                { id: newFieldId, tag: 'HEAT', scope: 'global', enabled: true, label: 'Heat', prompt: 'Track heat' },
            ],
            gameSystems: [
                { id: systemId, scope: 'global', enabled: true, name: 'Heat System', syspromptLibraryId: conflictSnippetId, customFieldTag: 'HEAT' },
            ],
            npcCoreSections: [{ id: 'custom', name: 'Custom', icon: 'x', color: '#fff', description: 'Should stay global only' }],
        },
    };
    const beforeConfig = structuredClone(config);
    const prepared = prepareNewCampaignCartridgePreferences(config, stored);
    expect(config).toEqual(beforeConfig);

    // Non-catalog global settings are never mutated; cyoa visual keys stay out of campaign-config.
    expect(prepared.campaignConfig.npcCoreSections).toBeUndefined();
    expect(prepared.campaignConfig.cyoaConfig).toBeUndefined();
    expect(prepared.campaignConfig).toMatchObject({
        customCreationEnabled: true,
        creationUserPrompt: 'Build {{name}}',
        narrativePacing: 'high_agency',
    });
    expect(prepared.scheduler).toEqual({ use24hTime: true });

    // Existing catalog entries remain untouched; missing/conflicting entries are added as chat-scoped.
    const nextSnippets = prepared.globalCatalogUpdates.syspromptSnippetDatabase;
    expect(nextSnippets.find(row => row.id === existingSnippetId).content).toBe('<other/>');
    expect(nextSnippets.find(row => row.id === conflictSnippetId).content).toBe('<live-edited/>');
    const missingEntry = nextSnippets.find(row => row.id === missingSnippetId);
    expect(missingEntry).toMatchObject({ scope: 'chat', content: '<imported/>' });
    expect(missingEntry).not.toHaveProperty('globalEnabled');
    const conflictVariant = nextSnippets.find(row => row.content === '<cartridge-original/>');
    expect(conflictVariant.id).not.toBe(conflictSnippetId);
    expect(conflictVariant.scope).toBe('chat');

    const nextFields = prepared.globalCatalogUpdates.trackerModuleDatabase;
    expect(nextFields.find(row => row.tag === 'SANITY')).toMatchObject({ id: globalFieldId, scope: 'global', globalEnabled: false, label: 'Global Sanity' });
    expect(nextFields.find(row => row.tag === 'HEAT')).toMatchObject({ id: newFieldId, scope: 'chat' });

    const nextSystem = prepared.globalCatalogUpdates.gameSystemDatabase.find(row => row.id === systemId);
    expect(nextSystem).toMatchObject({ scope: 'chat', syspromptLibraryId: conflictVariant.id, customFieldTag: 'HEAT' });

    expect(prepared.campaignConfig.syspromptSectionOrder).toEqual([`lib:${matchingSnippetId}`, `lib:${conflictVariant.id}`, `lib:${missingSnippetId}`]);
    expect(prepared.campaignConfig.setup.syspromptSnippetStates).toEqual({
        [matchingSnippetId]: true,
        [conflictVariant.id]: true,
        [missingSnippetId]: true,
    });
    expect(prepared.campaignConfig.setup.customFieldStates).toEqual({ HEAT: true });
    expect(prepared.campaignConfig.setup.gameSystemStates).toEqual({ [systemId]: true });

    // Re-running against the updated global catalog is a complete no-op (no duplicate variant entries).
    const second = prepareNewCampaignCartridgePreferences({ ...config, ...prepared.globalCatalogUpdates }, stored);
    expect(second.globalCatalogUpdates).toBeNull();
    expect(second.campaignConfig).toEqual(prepared.campaignConfig);
    expect(second.scheduler).toEqual(prepared.scheduler);
});

test('prepareNewCampaignCartridgePreferences handles global-scoped snippet enablement mismatch without flipping global state', () => {
    const snippetId = '12121212-1212-4121-8121-121212121212';
    const config = {
        syspromptSnippetDatabase: [{ id: snippetId, scope: 'global', globalEnabled: false, name: 'Toggle', content: '<toggle/>' }],
    };
    const stored = {
        id: '34343434-3434-4343-8343-343434343434',
        payload: { customSyspromptLibrary: [{ id: snippetId, scope: 'chat', enabled: true, name: 'Toggle', content: '<toggle/>' }] },
    };
    const prepared = prepareNewCampaignCartridgePreferences(config, stored);
    const variant = prepared.globalCatalogUpdates.syspromptSnippetDatabase.find(row => row.id !== snippetId);
    expect(variant).toMatchObject({ scope: 'chat', content: '<toggle/>' });
    expect(prepared.globalCatalogUpdates.syspromptSnippetDatabase.find(row => row.id === snippetId).globalEnabled).toBe(false);
    expect(prepared.campaignConfig.setup.syspromptSnippetStates[variant.id]).toBe(true);
});

test('prepareNewCampaignCartridgePreferences rejects invalid cartridge payloads', () => {
    expect(() => prepareNewCampaignCartridgePreferences({}, { id: 'x', payload: { openaiKey: 'secret' } })).toThrow();
    expect(() => prepareNewCampaignCartridgePreferences({}, { id: 'x', payload: { unknownKey: true } })).toThrow();
});

test('applyCartridgeLoad merges progression documents additively, resolves collisions deterministically, and preserves existing docs on Stock load', () => {
    const existingId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const matchingId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const conflictId = 'cccccccc-3333-4333-8333-333333333333';
    const newId = 'dddddddd-4444-4444-8444-444444444444';

    const settings = resolvePromptSettings({
        progressionLibrary: [
            { id: existingId, title: 'Other Campaign Doc', content: 'Keep me' },
            { id: matchingId, title: 'Shared Rules', content: 'Same text' },
            { id: conflictId, title: 'Homebrew', content: 'Live version' },
        ],
        progressionSettings: { shared: [existingId] },
    });
    const stored = {
        id: 'eeeeeeee-5555-4555-8555-555555555555',
        payload: {
            progressionLibrary: [
                { id: matchingId, title: 'Shared Rules', content: 'Same text' },
                { id: conflictId, title: 'Homebrew', content: 'Cartridge version' },
                { id: newId, title: 'Spell Prep Guide', content: 'Custom prep' },
            ],
            progressionSettings: {
                stockProgression: false,
                distribution: 'split',
                hpMode: 'higher',
                shared: [matchingId, conflictId, 'core'],
                actors: {
                    player: { mode: 'manual', docs: [conflictId], preparationDocs: [newId] },
                    'old-companion-uuid': { docs: [newId] },
                },
            },
        },
    };

    applyCartridgeLoad(settings, stored, ['progressionAndCombat']);
    expect(settings.progressionLibrary).toHaveLength(5);
    expect(settings.progressionLibrary.find(d => d.id === existingId)).toMatchObject({ content: 'Keep me' });
    expect(settings.progressionLibrary.find(d => d.id === conflictId)).toMatchObject({ content: 'Live version' });
    const variant = settings.progressionLibrary.find(d => d.content === 'Cartridge version');
    expect(variant.id).not.toBe(conflictId);
    expect(settings.progressionSettings).toEqual({
        stockProgression: false,
        distribution: 'split',
        hpMode: 'higher',
        shared: [matchingId, variant.id, 'core'],
        actors: { player: { mode: 'manual', docs: [variant.id], preparationDocs: [newId] } },
    });

    // Re-applying is idempotent — no duplicate variant is created.
    const countAfterFirst = settings.progressionLibrary.length;
    applyCartridgeLoad(settings, stored, ['progressionAndCombat']);
    expect(settings.progressionLibrary).toHaveLength(countAfterFirst);

    // Loading Stock resets progressionSettings to {} without deleting global docs.
    applyCartridgeLoad(settings, { id: '__stock__', payload: getFactoryCartridgePayload() }, ['progressionAndCombat']);
    expect(settings.progressionSettings).toEqual({});
    expect(settings.progressionLibrary).toHaveLength(countAfterFirst);
});

test('applyCartridgeLoad fails closed on invalid progression docs, settings, and dangling references', () => {
    const validDoc = { id: '11111111-1111-4111-8111-111111111111', title: 'Valid', content: 'Body' };
    const manyDocs = Array.from({ length: 21 }, (_, i) => ({
        id: `doc-${i}`,
        title: `Doc ${i}`,
        content: 'Body',
    }));
    const badPayloads = [
        { progressionLibrary: [validDoc], progressionSettings: { stockProgression: 'false' } },
        { progressionLibrary: [{ id: 'core', title: 'Reserved', content: 'No' }] },
        { progressionLibrary: [{ id: 'a', title: '', content: 'Missing title' }] },
        { progressionLibrary: [validDoc, validDoc] },
        { progressionLibrary: manyDocs },
        { progressionLibrary: [validDoc], progressionSettings: { distribution: 'bogus' } },
        { progressionLibrary: [validDoc], progressionSettings: { shared: 'not-array' } },
        { progressionLibrary: [validDoc], progressionSettings: { actors: { player: { preparationDocs: ['core'] } } } },
        { progressionLibrary: [validDoc], progressionSettings: { shared: ['missing-doc-id'] } },
        { progressionLibrary: [validDoc], progressionSettings: { actors: { player: { docs: ['missing-doc-id'] } } } },
        { progressionLibrary: [validDoc], progressionSettings: { actors: { player: { preparationDocs: ['missing-doc-id'] } } } },
    ];
    for (const payload of badPayloads) {
        expect(() => applyCartridgeLoad(resolvePromptSettings({}), { id: 'test', payload }, ['progressionAndCombat'])).toThrow();
    }
});

test('prepareNewCampaignCartridgePreferences merges progression docs additively and is idempotent on repeat runs', () => {
    const existingId = '11111111-1111-4111-8111-111111111111';
    const conflictId = '22222222-2222-4222-8222-222222222222';
    const newId = '33333333-3333-4333-8333-333333333333';
    const config = {
        progressionLibrary: [
            { id: existingId, title: 'Existing', content: 'Stay untouched' },
            { id: conflictId, title: 'Rules', content: 'Existing rules' },
        ],
    };
    const stored = {
        id: '44444444-4444-4444-8444-444444444444',
        payload: {
            progressionLibrary: [
                { id: conflictId, title: 'Rules', content: 'Cartridge rules' },
                { id: newId, title: 'Creation Guide', content: 'Use these stats' },
            ],
            progressionSettings: {
                shared: [conflictId, newId],
                actors: { player: { docs: [newId], preparationDocs: [newId] } },
            },
        },
    };
    const before = structuredClone(config);
    const prepared = prepareNewCampaignCartridgePreferences(config, stored);
    expect(config).toEqual(before);

    const nextLib = prepared.globalCatalogUpdates.progressionLibrary;
    expect(nextLib.find(d => d.id === existingId).content).toBe('Stay untouched');
    expect(nextLib.find(d => d.id === conflictId).content).toBe('Existing rules');
    const variant = nextLib.find(d => d.content === 'Cartridge rules');
    expect(variant.id).not.toBe(conflictId);
    expect(nextLib.find(d => d.id === newId).content).toBe('Use these stats');
    expect(prepared.campaignConfig.progressionSettings).toEqual({
        shared: [variant.id, newId],
        actors: { player: { docs: [newId], preparationDocs: [newId] } },
    });

    const second = prepareNewCampaignCartridgePreferences({ ...config, ...prepared.globalCatalogUpdates }, stored);
    expect(second.globalCatalogUpdates).toBeNull();
    expect(second.campaignConfig.progressionSettings).toEqual(prepared.campaignConfig.progressionSettings);
});

test('re-imported Wizard systems sharing a tag cannot disable the original campaign', () => {
    const settings = resolvePromptSettings({});
    const load = n => {
        const id = suffix => n.repeat(8) + '-1111-4111-8111-' + suffix.repeat(12);
        const row = { scope: 'chat', enabled: true };
        applyCartridgeLoad(settings, { payload: {
            customFields: [{ ...row, id: id('a'), tag: 'COURAGE' }],
            customSyspromptLibrary: [{ ...row, id: id('b'), content: 'Rules ' + n }],
            gameSystems: [{ ...row, id: id('c'), syspromptLibraryId: id('b'), customFieldTag: 'COURAGE' }],
        } }, ['stateTracker', 'gameSystems']);
    };
    load('1');
    const original = structuredClone(settings.setup);
    load('2');
    expect(settings.gameSystemDatabase).toHaveLength(2);
    expect(settings.syspromptSnippetDatabase).toHaveLength(2);
    expect(settings.trackerModuleDatabase).toHaveLength(1);
    const other = resolvePromptSettings({ ...settings, setup: original });
    expect(other.customFields[0].enabled).toBe(true);
    expect(other.gameSystems.map(item => item.enabled)).toEqual([true, false]);
    expect(other.customSyspromptLibrary.map(item => item.enabled)).toEqual([true, false]);
});

test('a full progression library reuses identical documents under fresh import IDs', () => {
    const progressionLibrary = Array.from({ length: 20 }, (_, i) => ({ id: 'doc-' + i, title: 'Rules', content: 'Text ' + i }));
    const settings = resolvePromptSettings({ progressionLibrary });
    applyCartridgeLoad(settings, { payload: {
        progressionLibrary: [{ ...progressionLibrary[19], id: 'fresh' }],
        progressionSettings: { shared: ['fresh'] },
    } }, ['progressionAndCombat']);
    expect(settings.progressionLibrary).toEqual(progressionLibrary);
    expect(settings.progressionSettings.shared).toEqual(['doc-19']);
});

test('re-importing identical snippets and game systems under fresh IDs reuses existing global entries', () => {
    const settings = resolvePromptSettings({});
    const makeCart = n => {
        const id = suffix => n.repeat(8) + '-1111-4111-8111-' + suffix.repeat(12);
        return {
            id: id('d'),
            payload: {
                customFields: [{ id: id('a'), tag: 'SANITY', scope: 'chat', enabled: true, format: 'SANITY: 100/100', instruction: 'Track sanity.' }],
                customSyspromptLibrary: [{ id: id('b'), label: 'Sanity Rules', content: 'Lose sanity on horror.', scope: 'chat', enabled: true }],
                gameSystems: [{ id: id('c'), name: 'Sanity', customFieldTag: 'SANITY', syspromptLibraryId: id('b'), scope: 'chat', enabled: true }],
                syspromptSectionOrder: [`lib:${id('b')}`],
            },
        };
    };
    applyCartridgeLoad(settings, makeCart('1'), ['stateTracker', 'gameSystems']);
    const firstSnippetId = settings.syspromptSnippetDatabase[0].id;
    const firstSystemId = settings.gameSystemDatabase[0].id;
    applyCartridgeLoad(settings, makeCart('2'), ['stateTracker', 'gameSystems']);
    applyCartridgeLoad(settings, makeCart('3'), ['stateTracker', 'gameSystems']);
    expect(settings.syspromptSnippetDatabase).toHaveLength(1);
    expect(settings.gameSystemDatabase).toHaveLength(1);
    expect(settings.trackerModuleDatabase).toHaveLength(1);
    expect(settings.syspromptSectionOrder).toContain(`lib:${firstSnippetId}`);
    expect(settings.setup.gameSystemStates[firstSystemId]).toBe(true);
});

test('progressionDocSignature normalizes CRLF and LF line endings and customFieldTag check is case-insensitive', () => {
    const docLf = { id: 'doc-lf', title: 'Rules', content: 'Line 1\nLine 2' };
    const docCrlf = { id: 'doc-crlf', title: 'Rules', content: 'Line 1\r\nLine 2' };
    const settings = resolvePromptSettings({ progressionLibrary: [docLf] });
    applyCartridgeLoad(settings, {
        id: 'crlf-cart',
        payload: {
            progressionLibrary: [docCrlf],
            progressionSettings: { shared: ['core', docCrlf.id] },
            customFields: [{ id: '11111111-1111-4111-8111-111111111111', tag: 'MANA', scope: 'chat', enabled: true }],
            gameSystems: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Mana', customFieldTag: 'mana', scope: 'chat', enabled: true }],
        },
    }, ['progressionAndCombat', 'gameSystems']);
    expect(settings.progressionLibrary).toEqual([docLf]);
    expect(settings.progressionSettings.shared).toEqual(['core', 'doc-lf']);
});

test('cartridge load reports kept tracker modules by default and updates them in place when opted in', () => {
    const fieldId = '11111111-1111-4111-8111-111111111111';
    const settings = resolvePromptSettings({});
    const v1 = {
        id: 'cart-v1',
        payload: {
            customFields: [{ id: fieldId, tag: 'SANITY', label: 'Sanity', icon: 'S', prompt: 'Old prompt', template: 'Old tpl', scope: 'chat', enabled: true }],
        },
    };
    const v2 = {
        id: 'cart-v2',
        payload: {
            customFields: [{ id: '22222222-2222-4222-8222-222222222222', tag: 'SANITY', label: 'Sanity', icon: 'S', prompt: 'New prompt', template: 'New tpl', scope: 'chat', enabled: true }],
        },
    };

    const first = applyCartridgeLoad(settings, v1, ['gameSystems']);
    expect(first.keptModules).toEqual([]);
    expect(settings.trackerModuleDatabase[0].prompt).toBe('Old prompt');

    const kept = applyCartridgeLoad(settings, v2, ['gameSystems']);
    expect(kept.keptModules).toEqual([{ tag: 'SANITY', label: 'Sanity' }]);
    expect(settings.trackerModuleDatabase).toHaveLength(1);
    expect(settings.trackerModuleDatabase[0]).toMatchObject({ id: fieldId, prompt: 'Old prompt', template: 'Old tpl', scope: 'chat' });

    const updated = applyCartridgeLoad(settings, v2, ['gameSystems'], { updateExistingModules: true });
    expect(updated.keptModules).toEqual([]);
    expect(settings.trackerModuleDatabase).toHaveLength(1);
    expect(settings.trackerModuleDatabase[0]).toMatchObject({ id: fieldId, prompt: 'New prompt', template: 'New tpl', scope: 'chat' });
});

test('cartridge load merges routerCustomTags additively so user-created lore categories are preserved', () => {
    const userTag = { tag: 'MAGIC_ITEMS', instruction: 'Track magic items', format: 'Name | Effect | Notes' };
    const sharedTagExisting = { tag: 'FACTIONS', instruction: 'User factions', format: 'Name | Goal | Notes' };
    const sharedTagIncoming = { tag: 'factions', instruction: 'Cartridge factions', format: 'Name | Leader | Notes' };
    const newTag = { tag: 'RELICS', instruction: 'Track relics', format: 'Name | Lore | Notes' };
    const settings = resolvePromptSettings({
        routerCustomTags: [userTag, sharedTagExisting],
    });

    applyCartridgeLoad(settings, { id: 'lore-cart', payload: { routerCustomTags: [sharedTagIncoming, newTag] } }, ['lorebookAgent']);
    expect(settings.routerCustomTags).toEqual([userTag, sharedTagExisting, newTag]);

    applyCartridgeLoad(settings, { id: '__stock__', payload: getFactoryCartridgePayload() }, ['lorebookAgent']);
    expect(settings.routerCustomTags).toEqual([userTag, sharedTagExisting, newTag]);
});

test('validateCartridgeLoad accepts optional boolean updateExistingModules and rejects non-boolean values', () => {
    const base = { cartridgeId: 'stored', groups: ['gameSystems'] };
    expect(() => validateCartridgeLoad({ ...base, updateExistingModules: true })).not.toThrow();
    expect(() => validateCartridgeLoad({ ...base, updateExistingModules: false })).not.toThrow();
    expect(() => validateCartridgeLoad({ ...base, updateExistingModules: 'yes' })).toThrow();
});

test('cartridge load and new campaign setup carry narratorHiddenModules and reject invalid shapes', () => {
    const factory = getFactoryCartridgePayload();
    expect(factory.narratorHiddenModules).toEqual({});

    const stored = {
        id: 'hidden-modules-cart',
        payload: { narratorHiddenModules: { COMBAT: true, TIME: false, SANITY: true } },
    };
    const settings = resolvePromptSettings({});
    const loaded = applyCartridgeLoad(settings, stored, ['stateTracker']);
    expect(loaded.keys).toContain('narratorHiddenModules');
    expect(settings.narratorHiddenModules).toEqual({ COMBAT: true, SANITY: true });

    const prepared = prepareNewCampaignCartridgePreferences({}, stored);
    expect(prepared.campaignConfig.narratorHiddenModules).toEqual({ COMBAT: true, SANITY: true });

    for (const narratorHiddenModules of [[], null, 'COMBAT', { combat: true }, { COMBAT: 'yes' }]) {
        expect(() => applyCartridgeLoad(resolvePromptSettings({}), { payload: { narratorHiddenModules } }, ['stateTracker'])).toThrow(/narratorHiddenModules/);
    }
});

test('cartridge load preserves mutable and updatePrompt fields on NPC and PC sections', () => {
    const npcCoreSections = [
        { id: 'sec_custom', name: 'Reputation', description: 'Standing in the realm.', updatePrompt: 'Update when deeds change standing.', icon: '⭐', color: '#f59e0b', mutable: true },
        { id: 'sec_origin', name: 'Origin', description: 'Where they came from.', icon: '🏠', color: '#3b82f6', mutable: false },
    ];
    const pcCoreSections = [
        { id: 'sec_scars', name: 'Scars', description: 'Visible marks.', updatePrompt: 'Add lasting injuries only.', icon: '⚡', color: '#ef4444', mutable: true },
    ];
    const settings = resolvePromptSettings({});
    applyCartridgeLoad(settings, { id: 'mutable-sections-cart', payload: { npcCoreSections, pcCoreSections } }, ['characterSheets']);
    expect(settings.npcCoreSections).toEqual(npcCoreSections);
    expect(settings.pcCoreSections).toEqual(pcCoreSections);
});

test('cartridge load rejects multiple Game Systems sharing the same tracker tag or snippet ID', () => {
    const snippetId = '11111111-1111-4111-8111-111111111111';
    const fieldId = '22222222-2222-4222-8222-222222222222';
    const sysOne = '33333333-3333-4333-8333-333333333333';
    const sysTwo = '44444444-4444-4444-8444-444444444444';
    expect(() => applyCartridgeLoad(resolvePromptSettings({}), {
        id: 'shared-tag-cart',
        payload: {
            customFields: [{ id: fieldId, tag: 'SHARED', scope: 'chat', enabled: true }],
            gameSystems: [
                { id: sysOne, name: 'One', customFieldTag: 'SHARED', scope: 'chat', enabled: true },
                { id: sysTwo, name: 'Two', customFieldTag: 'shared', scope: 'chat', enabled: true },
            ],
        },
    }, ['gameSystems'])).toThrow(/cannot share the same tracker module tag/);

    expect(() => applyCartridgeLoad(resolvePromptSettings({}), {
        id: 'shared-snippet-cart',
        payload: {
            customSyspromptLibrary: [{ id: snippetId, label: 'Shared', content: 'Rules.', scope: 'chat', enabled: true }],
            gameSystems: [
                { id: sysOne, name: 'One', syspromptLibraryId: snippetId, scope: 'chat', enabled: true },
                { id: sysTwo, name: 'Two', syspromptLibraryId: snippetId, scope: 'chat', enabled: true },
            ],
        },
    }, ['stateTracker', 'gameSystems'])).toThrow(/cannot share the same GM section snippet/);
});
