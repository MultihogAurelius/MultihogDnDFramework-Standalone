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
});
