import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from '@jest/globals';
import { write as writeCharacterCard } from '../src/character-card-parser.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { loadPromptSources } from '../src/multihog/prompt-sources.js';
import { composeNarratorMessages, composePromptContributions } from '../public/scripts/multihog/prompt-snapshot.js';
import {
    evaluateNativeWorldInfo,
    WORLD_INFO_LOGIC,
    WORLD_INFO_POSITION,
} from '../public/scripts/multihog/native-world-info.js';

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

function makeCharacterPng(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, writeCharacterCard(TINY_PNG, JSON.stringify({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data,
    })));
}

describe('evaluateNativeWorldInfo', () => {
    test('activates constant entries, keyword matches, regex keys, selective logic, and respects disabled/decorators', () => {
        const result = evaluateNativeWorldInfo({
            books: [{
                source: 'character',
                name: 'Realm',
                entries: [
                    { uid: 1, constant: true, order: 10, position: WORLD_INFO_POSITION.before, content: 'Always here for {{user}}.' },
                    { uid: 2, constant: true, disable: true, position: WORLD_INFO_POSITION.before, content: 'Disabled constant.' },
                    { uid: 3, constant: true, position: WORLD_INFO_POSITION.before, content: '@@dont_activate\nSuppressed.' },
                    { uid: 4, key: ['lantern'], position: WORLD_INFO_POSITION.after, order: 20, content: 'Lantern lore.' },
                    { uid: 5, key: ['/dragon\\s+gate/i'], position: WORLD_INFO_POSITION.before, order: 30, content: 'Dragon Gate lore.' },
                    { uid: 6, key: ['blade'], selective: true, selectiveLogic: WORLD_INFO_LOGIC.AND_ALL, keysecondary: ['silver', 'moon'], position: WORLD_INFO_POSITION.after, content: 'Silver Moon Blade.' },
                    { uid: 7, key: ['blade'], selective: true, selectiveLogic: WORLD_INFO_LOGIC.NOT_ANY, keysecondary: ['cursed'], position: WORLD_INFO_POSITION.after, content: 'Pure Blade.' },
                    { uid: 8, key: ['sword'], matchWholeWords: true, position: WORLD_INFO_POSITION.after, content: 'Whole word sword.' },
                    { uid: 9, key: ['ancient'], position: WORLD_INFO_POSITION.after, content: 'Too deep.' },
                    { uid: 10, key: ['depth'], position: WORLD_INFO_POSITION.atDepth, depth: 1, role: 0, order: 5, content: 'Depth note.' },
                ],
            }],
            messages: [
                { payload: { is_user: true, mes: 'An ancient memory.' } },
                { payload: { is_user: false, mes: 'You see a swordsman near the Dragon  Gate.' } },
                { payload: { is_user: true, mes: 'I raise the lantern and hold the silver moon blade at depth.' } },
            ],
            settings: { world_info_depth: 2 },
            expandMacros: value => value.replaceAll('{{user}}', 'Cormac'),
        });

        expect(result.worldInfoBefore).toContain('Always here for Cormac.');
        expect(result.worldInfoBefore).toContain('Dragon Gate lore.');
        expect(result.worldInfoBefore).not.toContain('Disabled constant.');
        expect(result.worldInfoBefore).not.toContain('Suppressed.');
        expect(result.worldInfoAfter).toContain('Lantern lore.');
        expect(result.worldInfoAfter).toContain('Silver Moon Blade.');
        expect(result.worldInfoAfter).toContain('Pure Blade.');
        expect(result.worldInfoAfter).not.toContain('Whole word sword.');
        expect(result.worldInfoAfter).not.toContain('Too deep.');
        expect(result.worldInfoDepth).toEqual([{ depth: 1, role: 'system', order: 5, content: 'Depth note.' }]);
    });

    test('supports recursion, token budget, and WORLD_INFO prompt regex scripts', () => {
        const result = evaluateNativeWorldInfo({
            books: [{
                source: 'global',
                name: 'Lore',
                entries: [
                    { uid: 1, key: ['tavern'], order: 100, content: 'The tavern is run by Bryn.' },
                    { uid: 2, key: ['Bryn'], order: 90, content: 'Bryn is a retired paladin.' },
                    { uid: 3, key: ['tavern'], order: 80, content: 'This huge block exceeds the budget. '.repeat(20) },
                    { uid: 4, key: ['tavern'], order: 70, ignoreBudget: true, content: 'Critical rule stays.' },
                ],
            }],
            messages: [{ payload: { is_user: true, mes: 'I enter the tavern.' } }],
            settings: { world_info_recursive: true, world_info_budget: 25, world_info_budget_cap: 40 },
            regexScripts: [{
                findRegex: '/paladin/i',
                replaceString: 'knight',
                placement: [5],
                promptOnly: true,
            }],
        });

        expect(result.worldInfoBefore).toContain('The tavern is run by Bryn.');
        expect(result.worldInfoBefore).toContain('Bryn is a retired knight.');
        expect(result.worldInfoBefore).not.toContain('exceeds the budget');
        expect(result.worldInfoBefore).toContain('Critical rule stays.');
    });

    test('supports recursive chains beyond 8 passes when max recursion steps is 0, and respects explicit cap', () => {
        const chainEntries = [];
        for (let i = 0; i < 12; i++) {
            chainEntries.push({
                uid: i + 1,
                key: [`hop_${i}`],
                order: 100 - i,
                content: i < 11 ? `Lead to hop_${i + 1}.` : 'Final secret.',
            });
        }
        const unlimited = evaluateNativeWorldInfo({
            books: [{ source: 'global', name: 'Chain', entries: chainEntries }],
            messages: [{ payload: { is_user: true, mes: 'Start at hop_0.' } }],
            settings: { world_info_recursive: true, world_info_max_recursion_steps: 0 },
        });
        expect(unlimited.worldInfoBefore).toContain('Final secret.');
        expect(unlimited.activated).toHaveLength(12);

        const capped = evaluateNativeWorldInfo({
            books: [{ source: 'global', name: 'Chain', entries: chainEntries }],
            messages: [{ payload: { is_user: true, mes: 'Start at hop_0.' } }],
            settings: { world_info_recursive: true, world_info_max_recursion_steps: 3 },
        });
        expect(capped.worldInfoBefore).not.toContain('Final secret.');
        expect(capped.activated).toHaveLength(3);
    });

    test('applies sticky, cooldown, delay, and sticky-to-cooldown transition across turns', () => {
        const book = {
            source: 'global',
            name: 'Timed',
            entries: [
                { uid: 1, key: ['lantern'], sticky: 2, cooldown: 2, content: 'Lantern glows.' },
                { uid: 2, constant: true, delay: 3, content: 'Late omen.' },
            ],
        };
        const msg = text => ({ payload: { is_user: true, mes: text } });

        // Length 1: delay suppresses entry 2; entry 1 activates and starts sticky+cooldown.
        const turn1 = evaluateNativeWorldInfo({
            books: [book],
            messages: [msg('I light the lantern.')],
        });
        expect(turn1.worldInfoBefore).toContain('Lantern glows.');
        expect(turn1.worldInfoBefore).not.toContain('Late omen.');
        expect(turn1.timedWorldInfo.sticky['Timed.1']).toMatchObject({ start: 1, end: 3, protected: false });

        // Length 2: keyword absent, entry 1 stays active via sticky even though cooldown overlaps.
        const turn2 = evaluateNativeWorldInfo({
            books: [book],
            messages: [msg('I light the lantern.'), msg('I walk quietly.')],
            timedWorldInfo: turn1.timedWorldInfo,
        });
        expect(turn2.worldInfoBefore).toContain('Lantern glows.');
        expect(turn2.worldInfoBefore).not.toContain('Late omen.');

        // Length 3: delay lifted for entry 2; entry 1 sticky ends and starts protected cooldown [3, 5).
        const turn3 = evaluateNativeWorldInfo({
            books: [book],
            messages: [msg('I light the lantern.'), msg('I walk quietly.'), msg('I light the lantern again.')],
            timedWorldInfo: turn2.timedWorldInfo,
        });
        expect(turn3.worldInfoBefore).not.toContain('Lantern glows.');
        expect(turn3.worldInfoBefore).toContain('Late omen.');
        expect(turn3.timedWorldInfo.sticky['Timed.1']).toBeUndefined();
        expect(turn3.timedWorldInfo.cooldown['Timed.1']).toMatchObject({ start: 3, end: 5, protected: true });

        // Length 4: still suppressed by protected cooldown even with keyword match.
        const turn4 = evaluateNativeWorldInfo({
            books: [book],
            messages: [msg('a'), msg('b'), msg('c'), msg('lantern')],
            timedWorldInfo: turn3.timedWorldInfo,
        });
        expect(turn4.worldInfoBefore).not.toContain('Lantern glows.');

        // Length 5: cooldown expired; keyword reactivates entry 1.
        const turn5 = evaluateNativeWorldInfo({
            books: [book],
            messages: [msg('a'), msg('b'), msg('c'), msg('d'), msg('lantern')],
            timedWorldInfo: turn4.timedWorldInfo,
        });
        expect(turn5.worldInfoBefore).toContain('Lantern glows.');
        expect(turn5.timedWorldInfo.sticky['Timed.1']).toMatchObject({ start: 5, end: 7, protected: false });
        expect(turn5.timedWorldInfo.cooldown['Timed.1']).toMatchObject({ start: 5, end: 7, protected: false });

        // Dry run applies delay but does not mutate sticky/cooldown.
        const dry = evaluateNativeWorldInfo({
            books: [book],
            messages: [msg('lantern')],
            dryRun: true,
        });
        expect(dry.worldInfoBefore).toContain('Lantern glows.');
        expect(dry.worldInfoBefore).not.toContain('Late omen.');
        expect(dry.timedWorldInfo).toEqual({ sticky: {}, cooldown: {} });
    });

    test('extends scan depth for minimum activations and respects max depth', () => {
        const books = [{
            source: 'global',
            name: 'DepthBook',
            entries: [
                { uid: 1, key: ['recent'], content: 'Recent lore.' },
                { uid: 2, key: ['mid'], content: 'Mid lore.' },
                { uid: 3, key: ['ancient'], content: 'Ancient lore.' },
            ],
        }];
        const messages = [
            { payload: { is_user: true, mes: 'An ancient relic.' } },
            { payload: { is_user: false, mes: 'A mid clue.' } },
            { payload: { is_user: true, mes: 'Quiet pause.' } },
            { payload: { is_user: true, mes: 'A recent spark.' } },
        ];

        const reached = evaluateNativeWorldInfo({
            books,
            messages,
            settings: { world_info_depth: 1, world_info_min_activations: 3, world_info_min_activations_depth_max: 0 },
        });
        expect(reached.worldInfoBefore).toContain('Recent lore.');
        expect(reached.worldInfoBefore).toContain('Mid lore.');
        expect(reached.worldInfoBefore).toContain('Ancient lore.');

        const capped = evaluateNativeWorldInfo({
            books,
            messages,
            settings: { world_info_depth: 1, world_info_min_activations: 3, world_info_min_activations_depth_max: 3 },
        });
        expect(capped.worldInfoBefore).toContain('Recent lore.');
        expect(capped.worldInfoBefore).toContain('Mid lore.');
        expect(capped.worldInfoBefore).not.toContain('Ancient lore.');
    });

    test('filters entries by character tags for both inclusion and exclusion', () => {
        const books = [{
            source: 'global',
            name: 'Tags',
            entries: [
                { uid: 1, constant: true, characterFilter: { tags: ['tag-fantasy'], isExclude: false }, content: 'Fantasy only.' },
                { uid: 2, constant: true, characterFilter: { tags: ['tag-scifi'], isExclude: false }, content: 'Scifi only.' },
                { uid: 3, constant: true, characterFilter: { tags: ['tag-fantasy'], isExclude: true }, content: 'Not fantasy.' },
                { uid: 4, constant: true, characterFilter: { tags: ['tag-scifi'], isExclude: true }, content: 'Not scifi.' },
            ],
        }];
        const result = evaluateNativeWorldInfo({
            books,
            messages: [{ payload: { is_user: true, mes: 'hi' } }],
            globalScanData: { characterFileName: 'wizard', characterTags: ['tag-fantasy'] },
        });
        expect(result.worldInfoBefore).toContain('Fantasy only.');
        expect(result.worldInfoBefore).not.toContain('Scifi only.');
        expect(result.worldInfoBefore).not.toContain('Not fantasy.');
        expect(result.worldInfoBefore).toContain('Not scifi.');
    });
});

describe('native World Info end-to-end prompt pipeline', () => {
    test('loads linked, global, chat, persona, and extra character books, skips scoped books, and respects Prompt Manager slots/order', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-wi-prompt-'));
        const lore = new LorebookRepository(root);
        const database = new DatabaseSync(path.join(root, 'user-state.sqlite3'));
        try {
            database.exec(`CREATE TABLE IF NOT EXISTS documents (
                document_type TEXT NOT NULL,
                document_key TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 1,
                payload TEXT NOT NULL,
                PRIMARY KEY (document_type, document_key)
            )`);

            lore.replaceBook('CharWorld', {
                entries: {
                    0: { uid: 0, comment: 'Always Char', key: [], content: 'Linked constant lore.', constant: true, position: 0, order: 10 },
                    1: { uid: 1, comment: 'Keyword Char', key: ['obsidian'], content: 'Obsidian spire lore.', position: 1, order: 20 },
                    2: { uid: 2, comment: 'Depth Char', key: ['obsidian'], content: 'At-depth reminder.', position: 4, depth: 0, role: 0, order: 5 },
                },
            });
            lore.replaceBook('ExtraCharWorld', {
                entries: {
                    0: { uid: 0, comment: 'Extra', key: [], content: 'Extra char lore.', constant: true, position: 0, order: 15 },
                },
            });
            lore.replaceBook('GlobalWorld', {
                entries: {
                    0: { uid: 0, comment: 'Global', key: [], content: 'Global lore.', constant: true, position: 0, order: 5 },
                },
            });
            lore.replaceBook('ChatWorld', {
                entries: {
                    0: { uid: 0, comment: 'Chat', key: [], content: 'Chat lore.', constant: true, position: 1, order: 15 },
                },
            });
            lore.replaceBook('PersonaWorld', {
                entries: {
                    0: { uid: 0, comment: 'Persona', key: [], content: 'Persona lore.', constant: true, position: 1, order: 10 },
                },
            });
            lore.replaceBook('CampaignScopedWorld', {
                entries: {
                    0: { uid: 0, comment: 'Scoped', key: [], content: 'MUST NOT LEAK VIA NATIVE WI.', constant: true, position: 0, order: 1 },
                },
            }, { scopeId: 'chat-1' });

            makeCharacterPng(path.join(root, 'characters', 'gm.png'), {
                name: 'GM',
                description: 'Character description.',
                extensions: { world: 'CharWorld' },
            });

            const nativeSettings = {
                world_info: {
                    globalSelect: ['GlobalWorld', 'CampaignScopedWorld'],
                    charLore: [{ name: 'gm', extraBooks: ['ExtraCharWorld'] }],
                },
                world_info_depth: 2,
                world_info_budget: 25,
                power_user: { persona_description_lorebook: 'PersonaWorld' },
                oai_settings: {
                    openai_max_context: 16384,
                    prompts: [
                        { identifier: 'main', role: 'system', content: 'Main rules.' },
                        { identifier: 'worldInfoBefore', marker: true },
                        { identifier: 'charDescription', marker: true },
                        { identifier: 'worldInfoAfter', marker: true },
                        { identifier: 'chatHistory', marker: true },
                    ],
                    prompt_order: [{
                        character_id: 100001,
                        order: [
                            { identifier: 'main', enabled: true },
                            { identifier: 'worldInfoBefore', enabled: true },
                            { identifier: 'charDescription', enabled: true },
                            { identifier: 'worldInfoAfter', enabled: true },
                            { identifier: 'chatHistory', enabled: true },
                        ],
                    }],
                },
            };
            database.prepare('INSERT INTO documents(document_type, document_key, revision, payload) VALUES (?, ?, ?, ?)')
                .run('native-settings', 'current', 1, JSON.stringify(nativeSettings));

            const chat = {
                owner_kind: 'character',
                owner_external_key: 'gm.png',
                metadata: { world_info: 'ChatWorld' },
            };
            const chatMessages = [
                { payload: { is_user: true, mes: 'I touch the obsidian spire.' } },
            ];
            const sources = loadPromptSources({
                userRoot: root,
                database,
                chat,
                messages: chatMessages,
                components: { 'global-config': { value: { enabled: false } } },
            });

            expect(sources.nativeWorldInfo).toBeDefined();
            expect(sources.nativeWorldInfo.worldInfoBefore).toContain('Linked constant lore.');
            expect(sources.nativeWorldInfo.worldInfoBefore).toContain('Extra char lore.');
            expect(sources.nativeWorldInfo.worldInfoBefore).toContain('Global lore.');
            expect(sources.nativeWorldInfo.worldInfoBefore).not.toContain('MUST NOT LEAK VIA NATIVE WI.');
            expect(sources.nativeWorldInfo.worldInfoAfter).toContain('Obsidian spire lore.');
            expect(sources.nativeWorldInfo.worldInfoAfter).toContain('Chat lore.');
            expect(sources.nativeWorldInfo.worldInfoAfter).toContain('Persona lore.');

            const composed = composeNarratorMessages({
                ...sources,
                managedMain: 'Narrate.',
                components: { 'global-config': { value: { enabled: false } } },
                chat: { messages: chatMessages },
            });
            const contents = composed.map(message => message.content);
            const beforeIdx = contents.findIndex(item => item.includes('Linked constant lore.'));
            const charIdx = contents.findIndex(item => item === 'Character description.');
            const afterIdx = contents.findIndex(item => item.includes('Obsidian spire lore.'));
            const depthIdx = contents.findIndex(item => item === 'At-depth reminder.');
            const userIdx = contents.findIndex(item => item === 'I touch the obsidian spire.');

            expect(beforeIdx).toBeGreaterThan(-1);
            expect(charIdx).toBeGreaterThan(beforeIdx);
            expect(afterIdx).toBeGreaterThan(charIdx);
            expect(userIdx).toBeGreaterThan(afterIdx);
            expect(depthIdx).toBeGreaterThan(userIdx);

            // skipWIAN suppresses native World Info contributions.
            const skipped = composePromptContributions({
                ...sources,
                skipWIAN: true,
                managedMain: 'Narrate.',
                components: { 'global-config': { value: { enabled: false } } },
                chat: { messages: chatMessages },
            }).contributions;
            expect(skipped.some(item => item.kind.startsWith('worldInfo'))).toBe(false);

            // Disabling worldInfoBefore in Prompt Manager suppresses only that slot.
            nativeSettings.oai_settings.prompt_order[0].order[1].enabled = false;
            database.prepare('UPDATE documents SET payload = ?').run(JSON.stringify(nativeSettings));
            const disabledBefore = loadPromptSources({
                userRoot: root,
                database,
                chat,
                messages: chatMessages,
                components: { 'global-config': { value: { enabled: false } } },
            });
            const contribs = composePromptContributions({
                ...disabledBefore,
                managedMain: 'Narrate.',
                components: { 'global-config': { value: { enabled: false } } },
                chat: { messages: chatMessages },
            }).contributions;
            expect(contribs.some(item => item.kind === 'worldInfoBefore')).toBe(false);
            expect(contribs.some(item => item.kind === 'worldInfoAfter')).toBe(true);
        } finally {
            database.close();
            lore.close();
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('loads global World Info books saved under settings.world_info_settings', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-wi-global-'));
        const lore = new LorebookRepository(root);
        const database = new DatabaseSync(path.join(root, 'user-state.sqlite3'));
        try {
            database.exec(`CREATE TABLE IF NOT EXISTS documents (
                document_type TEXT NOT NULL,
                document_key TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 1,
                payload TEXT NOT NULL,
                PRIMARY KEY (document_type, document_key)
            )`);
            lore.replaceBook('GlobalAllChats', {
                entries: {
                    0: { uid: 0, comment: 'Global Constant', key: [], content: 'All-chat global lore.', constant: true, position: 0, order: 10 },
                },
            });
            database.prepare('INSERT INTO documents (document_type, document_key, revision, payload) VALUES (?, ?, ?, ?)')
                .run('native-settings', 'current', 1, JSON.stringify({
                    world_info_settings: {
                        world_info: { globalSelect: ['GlobalAllChats'] },
                        world_info_depth: 2,
                    },
                }));
            const sources = loadPromptSources({
                userRoot: root,
                database,
                chat: { metadata_json: '{}' },
                messages: [{ payload: { is_user: true, mes: 'Hello.' } }],
                components: { 'global-config': { value: { enabled: false } } },
            });
            expect(sources.nativeWorldInfo?.worldInfoBefore).toContain('All-chat global lore.');
        } finally {
            database.close();
            lore.close();
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('expands {{outlet::name}}, preserves example before/after order, and wraps Author\'s Note placement', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-wi-outlets-'));
        const lore = new LorebookRepository(root);
        const database = new DatabaseSync(path.join(root, 'user-state.sqlite3'));
        try {
            database.exec(`CREATE TABLE IF NOT EXISTS documents (
                document_type TEXT NOT NULL,
                document_key TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 1,
                payload TEXT NOT NULL,
                PRIMARY KEY (document_type, document_key)
            )`);
            lore.replaceBook('OutletOnly', {
                entries: {
                    0: { uid: 0, key: [], content: 'Injected via outlet.', constant: true, position: 7, outletName: 'my_facts', order: 10 },
                    1: { uid: 1, key: [], content: 'Example before.', constant: true, position: 5, order: 10 },
                    2: { uid: 2, key: [], content: 'Example after.', constant: true, position: 6, order: 10 },
                    3: { uid: 3, key: [], content: 'AN top lore.', constant: true, position: 2, order: 10 },
                    4: { uid: 4, key: [], content: 'AN bottom lore.', constant: true, position: 3, order: 10 },
                },
            });
            database.prepare('INSERT INTO documents (document_type, document_key, revision, payload) VALUES (?, ?, ?, ?)')
                .run('native-settings', 'current', 1, JSON.stringify({
                    world_info: { globalSelect: ['OutletOnly'] },
                    oai_settings: {
                        prompts: [
                            { identifier: 'main', role: 'system', content: 'Main.' },
                            { identifier: 'dialogueExamples', marker: true },
                            { identifier: 'chatHistory', marker: true },
                        ],
                        prompt_order: [{
                            character_id: 100001,
                            order: [
                                { identifier: 'main', enabled: true },
                                { identifier: 'dialogueExamples', enabled: true },
                                { identifier: 'chatHistory', enabled: true },
                            ],
                        }],
                    },
                    extension_settings: {
                        note: { default: 'Core Author Note.', defaultPosition: 1, defaultDepth: 1, defaultRole: 0 },
                    },
                }));

            const sources = loadPromptSources({
                userRoot: root,
                database,
                chat: { metadata_json: '{}' },
                messages: [
                    { payload: { is_user: true, mes: 'First.' } },
                    { payload: { is_user: false, mes: 'Second.' } },
                    { payload: { is_user: true, mes: 'Third.' } },
                ],
                components: { 'global-config': { value: { enabled: false } } },
            });
            expect(sources.nativeWorldInfo?.worldInfoOutlets).toEqual({ my_facts: ['Injected via outlet.'] });

            const messages = composeNarratorMessages({
                ...sources,
                managedMain: 'Rules: {{outlet::my_facts}} | Missing: {{outlet::none}}',
                character: { name: 'GM', messageExamples: '<START>\nPlayer: Hi\nGM: Hello' },
                player: { name: 'Player', bio: '' },
                components: { 'global-config': { value: { enabled: false } } },
                chat: {
                    messages: [
                        { payload: { is_user: true, mes: 'First.' } },
                        { payload: { is_user: false, mes: 'Second.' } },
                        { payload: { is_user: true, mes: 'Third.' } },
                    ],
                },
            });
            const contents = messages.map(m => m.content);
            expect(contents[0]).toContain('Rules: Injected via outlet. | Missing:');
            expect(contents[0]).not.toContain('{{outlet::');

            const exBeforeIdx = contents.findIndex(c => c === 'Example before.');
            const charExIdx = contents.findIndex(c => c === '[Example Chat]');
            const exAfterIdx = contents.findIndex(c => c === 'Example after.');
            expect(exBeforeIdx).toBeGreaterThan(-1);
            expect(charExIdx).toBeGreaterThan(exBeforeIdx);
            expect(exAfterIdx).toBeGreaterThan(charExIdx);

            // AN entries wrap the Author's Note at depth 1 (before final user message 'Third.').
            const anTopIdx = contents.findIndex(c => c === 'AN top lore.');
            const anCoreIdx = contents.findIndex(c => c === 'Core Author Note.');
            const anBotIdx = contents.findIndex(c => c === 'AN bottom lore.');
            const lastUserIdx = contents.findIndex(c => c === 'Third.');
            expect(anTopIdx).toBeGreaterThan(-1);
            expect(anCoreIdx).toBe(anTopIdx + 1);
            expect(anBotIdx).toBe(anCoreIdx + 1);
            expect(lastUserIdx).toBe(anBotIdx + 1);

            // skipWIAN suppresses outlet expansion too.
            const skipped = composePromptContributions({
                ...sources,
                skipWIAN: true,
                managedMain: 'Rules: {{outlet::my_facts}}',
                components: { 'global-config': { value: { enabled: false } } },
                chat: { messages: [] },
            }).contributions;
            expect(skipped.find(c => c.kind === 'managed-main')?.content).toBe('Rules:');
        } finally {
            database.close();
            lore.close();
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('loadPromptSources applies tag_map filtering and emits timedWorldInfo updates', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-wi-tags-'));
        const lore = new LorebookRepository(root);
        const database = new DatabaseSync(path.join(root, 'user-state.sqlite3'));
        try {
            database.exec(`CREATE TABLE IF NOT EXISTS documents (
                document_type TEXT NOT NULL,
                document_key TEXT NOT NULL,
                revision INTEGER NOT NULL DEFAULT 1,
                payload TEXT NOT NULL,
                PRIMARY KEY (document_type, document_key)
            )`);
            lore.replaceBook('TagBook', {
                entries: {
                    0: { uid: 0, key: ['gem'], content: 'Ruby lore.', sticky: 2, characterFilter: { tags: ['tag-1'], isExclude: false } },
                    1: { uid: 1, key: [], constant: true, content: 'Excluded lore.', characterFilter: { tags: ['tag-1'], isExclude: true } },
                },
            });
            makeCharacterPng(path.join(root, 'characters', 'hero.png'), {
                name: 'Hero',
                description: 'A hero.',
            });
            database.prepare('INSERT INTO documents (document_type, document_key, revision, payload) VALUES (?, ?, ?, ?)')
                .run('native-settings', 'current', 1, JSON.stringify({
                    world_info: { globalSelect: ['TagBook'] },
                    tag_map: { 'hero.png': ['tag-1'] },
                }));
            const sources = loadPromptSources({
                userRoot: root,
                database,
                chat: { owner_kind: 'character', owner_external_key: 'hero.png', metadata_json: '{}' },
                messages: [{ payload: { is_user: true, mes: 'I find a gem.' } }],
                components: { 'global-config': { value: { enabled: false } } },
            });
            expect(sources.nativeWorldInfo?.worldInfoBefore).toContain('Ruby lore.');
            expect(sources.nativeWorldInfo?.worldInfoBefore).not.toContain('Excluded lore.');
            expect(sources.nativeWorldInfoTimedEffects?.sticky['TagBook.0']).toMatchObject({ start: 1, end: 3 });

            // Re-running with outlet-only book still attaches nativeWorldInfo.
            lore.replaceBook('OnlyOutlet', {
                entries: {
                    0: { uid: 0, key: [], content: 'Sole outlet.', constant: true, position: 7, outletName: 'solo' },
                },
            });
            database.prepare('UPDATE documents SET payload = ?').run(JSON.stringify({
                world_info: { globalSelect: ['OnlyOutlet'] },
            }));
            const outletOnly = loadPromptSources({
                userRoot: root,
                database,
                chat: { metadata_json: '{}' },
                messages: [{ payload: { is_user: true, mes: 'Hi.' } }],
                components: { 'global-config': { value: { enabled: false } } },
            });
            expect(outletOnly.nativeWorldInfo?.worldInfoOutlets).toEqual({ solo: ['Sole outlet.'] });
        } finally {
            database.close();
            lore.close();
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
