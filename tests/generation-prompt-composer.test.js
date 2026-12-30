import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, test } from '@jest/globals';
import { restContinuation } from '../public/scripts/multihog/spell-preparation.js';

import {
    composeNarratorMessages,
    composePromptContributions,
    makeRngQueue,
} from '../public/scripts/multihog/prompt-snapshot.js';
import { write as writeCharacterCard } from '../src/character-card-parser.js';
import { loadPromptSources } from '../src/multihog/prompt-sources.js';
import { CHAT_COMPLETION_ORDER_ID, withLegacyPromptSlots } from '../public/scripts/multihog/sillytavern-legacy-prompts.js';

function sequentialRandom() {
    let value = 0.1;
    return () => {
        value = (value + 0.17) % 1;
        return value;
    };
}

function mappedFooterSnapshot(currentLocation, action) {
    const hostDocument = {
        version: 3, site: 'Rustport', kind: 'SETTLEMENT',
        areas: [{ id: 'dock', name: 'Dock Ward' }, { id: 'market', name: 'Market' }], assets: [],
    };
    const childDocument = {
        version: 3, site: 'Rustport :: Dock Ward :: Flooded Sewers', kind: 'DUNGEON', hostSite: 'Rustport',
        areas: [{ id: 'grate', name: 'Treatment Grate' }, { id: 'sump', name: 'Lower Sump' }], assets: [],
    };
    return {
        components: {
            'global-config': { value: { enabled: true, rngEnabled: false } },
            tracker: { value: { currentMemo: '[TIME] Dawn [/TIME]\n[XP]Level: 4 | XP: 2,700/6,500[/XP]' } },
        },
        lore: { maps: {
            host: { siteRoot: hostDocument.site, entryId: 'LOC:1', mapChunks: [JSON.stringify(hostDocument)] },
            child: { siteRoot: childDocument.site, entryId: 'LOC:2', mapChunks: [JSON.stringify(childDocument)] },
        } },
        chat: { messages: [
            { payload: { is_user: false, mes: `You pause to take stock.\n(Location: ${currentLocation})` } },
            { payload: { is_user: true, mes: action } },
        ] },
    };
}

describe('first-party prompt composer', () => {
    test('asks the narrator to yield once at a long rest and resumes with the updated sheet', () => {
        const snapshot = { mode: 'append', components: {
            tracker: { value: { currentMemo: '[TIME]\nLast Rest: N/A\n[/TIME]\n[SPELLS]\nLevel 1 (3/3): Sleep\n[/SPELLS]' } },
        } };
        const prompt = input => composeNarratorMessages(input).map(m => m.content).join('\n');
        expect(prompt(snapshot)).toContain('LONG REST EXCEPTION');
        const reply = prompt({ ...snapshot, mode: 'reply', instruction: restContinuation });
        expect(reply).not.toContain('LONG REST EXCEPTION');
        expect(reply).toContain(restContinuation);
        expect(reply).toContain('Sleep');
    });
    test('shows omitted legacy prompts as disabled without changing the saved order', () => {
        const order = [
            { identifier: 'main', enabled: true },
            { identifier: 'scenario', enabled: true },
            { identifier: 'nsfw', enabled: true },
            { identifier: 'chatHistory', enabled: true },
        ];
        const display = withLegacyPromptSlots(order);
        expect(display.filter(entry => order.includes(entry))).toEqual(order);
        expect(display.filter(entry => !order.includes(entry))).toEqual([
            { identifier: 'personaDescription', enabled: false },
            { identifier: 'charDescription', enabled: false },
            { identifier: 'charPersonality', enabled: false },
            { identifier: 'enhanceDefinitions', enabled: false },
            { identifier: 'dialogueExamples', enabled: false },
        ]);
        expect(order).toHaveLength(4);
    });

    test.each(['The conductor knows what happened.', ''])('uses chat-scoped scenario context only for the initial message (%j)', context => {
        const metadata = { multihogScenario: { title: 'Last Train', context } };
        const character = { name: 'Game Master', description: 'The card describes another setting.' };
        const initial = composeNarratorMessages({
            managedMain: 'Narrate the campaign.',
            character,
            chat: { metadata, messages: [] },
        });
        expect(initial[0]).toEqual({
            role: 'system',
            content: ['Narrate the campaign.', context && `## Initial Scenario / Lore\n${context}`].filter(Boolean).join('\n\n'),
        });

        const subsequent = composeNarratorMessages({
            managedMain: 'Narrate the campaign.',
            character,
            chat: {
                metadata,
                messages: [
                    { payload: { mes: 'You wake up on the last train.' } },
                    { payload: { is_user: true, mes: 'I look around.' } },
                ],
            },
        });
        expect(subsequent[0].content).not.toContain('## Initial Scenario / Lore');
        expect(subsequent[0].content).toContain('The card describes another setting.');
        expect(subsequent[1]).toEqual({ role: 'assistant', content: 'You wake up on the last train.' });
    });

    test('uses saved opening text and lore as prompt context for a generated first reply', () => {
        const openingScene = 'The last train rolls into the station.';
        const context = 'The conductor knows who closed the station.';
        const instruction = 'Begin the adventure.';
        const snapshot = { mode: 'reply', instruction, chat: {
            metadata: { multihogScenario: { title: 'Last Train', openingScene, context } }, messages: [],
        } };
        const messages = composeNarratorMessages(snapshot);
        expect(messages[0]).toEqual({ role: 'system', content: `## Initial Scenario / Lore\n${openingScene}\n\n${context}` });
        expect(messages.some(message => message.role === 'assistant')).toBe(false);
        expect(messages.at(-1)).toEqual({ role: 'user', content: instruction });
        const typed = composeNarratorMessages({ chat: { ...snapshot.chat, messages: [{ payload: { is_user: true, mes: 'I hail the conductor.' } }] } });
        expect(typed[0]).toEqual(messages[0]);
        expect(typed.at(-1).content).toContain('I hail the conductor.');
    });

    test('filters old assistant choice blocks from frozen history without a browser prompt hook', () => {
        const messages = Array.from({ length: 6 }, (_, index) => ({ payload: {
            is_user: false, mes: `Reply ${index}<choices>choice-${index}</choices>`,
        } }));
        const snapshot = { components: { 'global-config': { value: { enabled: true } },
            'campaign-config': { value: { syspromptModules: { CYOA_mode: true },
            cyoaConfig: { stripOldChoicesFromPrompt: true } } } }, chat: { messages } };
        const before = JSON.stringify(snapshot);
        const history = composeNarratorMessages(snapshot).filter(message => message.role === 'assistant');
        expect(history).toHaveLength(6);
        expect(history[0].content).toBe('Reply 0');
        expect(history[1].content).toBe('Reply 1');
        expect(history[2].content).toContain('<choices>');
        expect(JSON.stringify(snapshot)).toBe(before);
        snapshot.components['campaign-config'].value.cyoaConfig.stripOldChoicesFromPrompt = false;
        expect(composeNarratorMessages(snapshot).filter(message => message.role === 'assistant')[0].content).toContain('<choices>');
    });
    test('marks only the owning LOC as mapped, even with identical names or child lore', () => {
        const snapshot = {
            components: { 'global-config': { value: { enabled: true } } },
            chat: { messages: [{ payload: { is_user: true, mes: 'Begin.' } }] },
            lore: {
                keywordActivatedKeys: ['LOC:2'],
                activeEntries: [
                    { id: 'LOC:1', label: 'Workshop' },
                    { id: 'LOC:2', label: 'Workshop', childLocations: ['Entrance', 'Storage'] },
                    { id: 'LOC:3', label: 'Workshop :: Office' },
                    { id: 'NPC:1', label: 'Owner' },
                ],
                maps: { workshop: { siteRoot: 'Workshop', entryId: 'LOC:1', document: { kind: 'INTERIOR', areas: [] },
                    locationEntries: [{ id: 'LOC:3' }] } },
            },
        };
        const prompt = JSON.stringify(composeNarratorMessages(snapshot));
        expect(prompt).toContain('Workshop [MAPPED = YES');
        expect(prompt).toContain('Workshop [MAPPED = NO');
        expect(prompt).toContain('Workshop :: Office [MAPPED = NO');
        expect(prompt).not.toContain('Owner [MAPPED');
        expect(prompt).not.toContain('CreateAreaMap');
    });

    test('orders named contributions and prepends the user-core block', () => {
        const snapshot = {
            profile: { config: { systemPrompt: 'You are the GM.' } },
            promptManager: { jailbreak: 'Stay in the scene.' },
            character: {
                name: 'Game Master', description: 'A patient referee.', personality: 'Deprecated personality.',
                scenario: 'Deprecated scenario.', systemPrompt: 'Deprecated card instructions.',
            },
            persona: { name: 'Cormac', description: 'A river scout.' },
            components: {
                'global-config': { value: { enabled: true, rngEnabled: false } },
                tracker: { value: {
                    currentMemo: '[TIME] Dawn [/TIME]\n[QUESTS]\nFind the ford.\n[/QUESTS]',
                    playerCharacter: { name: 'Cormac', bio: 'Scout of the ford.' },
                    npcRelationshipBars: true,
                    npcRelationshipValues: { 'NPC:1': { friendship: 20, affection: 5 } },
                } },
            },
            lore: {
                activeEntries: [
                    { id: 'NPC:1', category: 'NPC', label: 'Mira', content: 'Ferry keeper.' },
                    { id: 'LOC:2', category: 'LOCATION', label: 'Ford', content: 'Shallow crossing.' },
                ],
            },
            chat: { messages: [
                { payload: { is_user: false, mes: 'The river hisses.' } },
                { payload: { is_user: true, mes: 'I look upstream.' } },
            ] },
        };

        const { contributions } = composePromptContributions(snapshot, { random: sequentialRandom(), now: 1 });
        expect(contributions.map(item => item.kind)).toEqual([
            'managed-main', 'character', 'persona', 'jailbreak',
            'player-character', 'npc-relations', 'cyoa', 'memo', 'quests', 'footer-reminder', 'maps', 'lore',
        ]);

        const messages = composeNarratorMessages(snapshot, { random: sequentialRandom(), now: 1 });
        expect(messages[0].role).toBe('system');
        expect(messages[0].content).toContain('You are the GM.');
        expect(messages[0].content).toContain('A patient referee.');
        expect(messages[0].content).not.toContain('Deprecated');
        expect(messages[0].content).toContain('A river scout.');
        expect(messages[1]).toMatchObject({ role: 'assistant', content: 'The river hisses.' });
        expect(messages[2].content).toContain('[PLAYER_CHARACTER]');
        expect(messages[2].content).toContain('Mira: Friendship +20');
        expect(messages[2].content).toContain('TRACKER STATE 0');
        expect(messages[2].content).toContain('[TIME] Dawn [/TIME]');
        expect(messages[2].content).toContain('[QUESTS]');
        expect(messages[2].content).toContain('Find the ford.');
        expect(messages[2].content).toContain('## ACTIVE LORE (AGENT)');
        expect(messages[2].content).toContain('### CURRENT USER INPUT\nI look upstream.');
        expect(messages.at(-1)).toEqual({ role: 'system', content: 'Stay in the scene.' });

        const skipped = composeNarratorMessages({ ...snapshot, skipWIAN: true }, { random: sequentialRandom(), now: 1 });
        expect(skipped[2].content).not.toContain('Ferry keeper.');
        expect(skipped[2].content).not.toContain('Shallow crossing.');
        expect(skipped[2].content).toContain('TRACKER STATE 0');
    });

    test('freezes RNG queues so a retry replays the same dice', () => {
        const snapshot = {
            components: { 'campaign-config': { value: {} } },
            chat: { messages: [{ payload: { is_user: true, mes: 'I attack.' } }] },
        };
        const first = composePromptContributions(snapshot, { random: sequentialRandom(), now: 42 });
        expect(first.rng.d20).toHaveLength(12);
        const rngBlock = first.contributions.find(item => item.kind === 'rng').content;
        const replay = composePromptContributions({ ...snapshot, rng: first.rng }, { random: () => 0.99, now: 42 });
        expect(replay.contributions.find(item => item.kind === 'rng').content).toBe(rngBlock);
        const queue = makeRngQueue(2, true, sequentialRandom());
        expect(queue).toHaveLength(2);
        expect(queue.every(item => item.d100 >= 1 && item.d100 <= 100)).toBe(true);
        expect(makeRngQueue(2, true, sequentialRandom()).map(item => item.d100))
            .toEqual(queue.map(item => item.d100));
    });

    test.each([{ rngEnabled: false }, { rngQueueD20: false }, { diceFunctionTool: true }])(
        'does not add a noncombat queue when the campaign opts out through %j', value => {
            const { rng, contributions } = composePromptContributions({ components: { 'campaign-config': { value } } });
            expect(rng).toEqual({});
            expect(contributions.some(item => item.kind === 'rng')).toBe(false);
        },
    );

    test.each([
        ['shorter_outputs', '<output_length>', 'Keep the output length short/modest'],
        ['high_agency', '<high_agency_mode_on>', 'Keep outputs short-to moderate-length'],
        ['downtime', '<slice_of_life_mode_on>', 'Keep the pacing relaxed'],
        ['normal', '', ''],
    ])('includes the selected %s pacing instruction alongside the default RNG queue', (narrativePacing, tag, instruction) => {
        const snapshot = {
            components: { 'campaign-config': { value: { narrativePacing } } },
            promptManager: { main: 'Custom Main' },
            chat: { messages: [{ payload: { is_user: true, mes: 'Continue.' } }] },
        };
        const { contributions } = composePromptContributions(snapshot);
        const user = composeNarratorMessages({ ...snapshot, contributions }).at(-1).content;
        expect(user).toContain('[RNG_QUEUE v7.0]');
        if (tag) {
            expect(user).toContain(tag);
            expect(user).toContain(instruction);
        } else expect(contributions.some(item => item.kind === 'narrative-pacing')).toBe(false);
    });

    test('keeps CYOA and pacing in the user-core when those modules are on', () => {
        const messages = composeNarratorMessages({
            components: {
                'global-config': { value: {
                    enabled: true,
                    narrativePacing: 'high_agency',
                    syspromptModules: { CYOA_mode: true },
                    cyoaConfig: { slots: [{ type: 'narrative' }, { type: 'narrative' }] },
                } },
            },
            chat: { messages: [{ payload: { is_user: true, mes: 'What now?' } }] },
        });
        expect(messages.at(-1).content).toContain('<high_agency_mode_on>');
        expect(messages.at(-1).content).toContain('<CYOA_mode>');
        expect(messages.at(-1).content).toContain('What now?');
    });

    test('hydrates the default CYOA toggle for sparse snapshots and honors campaign overrides', () => {
        const snapshot = { chat: { messages: [{ payload: { is_user: true, mes: 'What now?' } }] }, components: {
            'global-config': { value: {} }, 'campaign-config': { value: { cyoaConfig: { useCustomPrompt: true, customPromptText: 'Present two exits.' } } },
        } };
        const value = snapshot.components['campaign-config'].value;
        expect(composeNarratorMessages(snapshot).at(-1).content).toContain('<CYOA_mode>\nPresent two exits.\n</CYOA_mode>');
        value.syspromptModules = { CYOA_mode: false };
        expect(composePromptContributions(snapshot).contributions.some(item => item.kind === 'cyoa')).toBe(false);
        snapshot.components['global-config'].value.syspromptSnippetDatabase = [
            { id: 'override', origin: 'unlocked_base', baseTag: 'CYOA_mode', scope: 'chat' },
        ];
        value.setup = { syspromptSnippetStates: { override: true } };
        expect(composePromptContributions(snapshot).contributions.some(item => item.kind === 'cyoa')).toBe(true);
        snapshot.components['global-config'].value.enabled = false;
        expect(composePromptContributions(snapshot).contributions.some(item => item.kind === 'cyoa')).toBe(false);
    });

    test('loads character cards and Prompt Manager text without secret fields', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-prompt-sources-'));
        fs.mkdirSync(path.join(root, 'characters'));
        const png = Buffer.from(
            '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
            'hex',
        );
        const card = JSON.stringify({
            data: {
                name: 'Game Master',
                description: 'Keeps the table honest.',
                personality: 'Even.',
                scenario: 'A riverside campaign.',
                mes_example: '<START>\n{{user}}: What lies ahead?\n{{char}}: A ford.',
                api_key: 'should-not-matter',
            },
        });
        fs.writeFileSync(path.join(root, 'characters', 'gm.png'), writeCharacterCard(png, card));
        const nativeSettings = {
            oai_settings: {
                prompts: [
                    { identifier: 'main', content: 'Managed Main lives here.' },
                    { identifier: 'jailbreak', content: 'End in the footer.' },
                ],
            },
            power_user: { persona_description: 'Cormac of the ford.', persona_name: 'Cormac' },
            secrets: { api_key: 'sk-live-secret' },
        };
        const database = new DatabaseSync(':memory:');
        database.exec('CREATE TABLE documents(document_type TEXT, document_key TEXT, revision INTEGER, payload TEXT)');
        database.prepare('INSERT INTO documents VALUES (?, ?, ?, ?)')
            .run('native-settings', 'current', 19, JSON.stringify(nativeSettings));
        fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
            oai_settings: { prompts: [{ identifier: 'main', content: 'STALE JSON MUST NOT WIN' }] },
        }));

        const sources = loadPromptSources({
            userRoot: root,
            database,
            chat: { owner_kind: 'character', owner_external_key: 'gm.png', metadata_json: '{}' },
        });
        expect(sources).toMatchObject({
            promptManager: { jailbreak: 'End in the footer.' },
            persona: { name: 'Cormac', description: 'Cormac of the ford.' },
            character: {
                name: 'Game Master',
                description: 'Keeps the table honest.',
                personality: 'Even.',
                scenario: 'A riverside campaign.',
            },
        });
        expect(JSON.stringify(sources)).not.toContain('sk-live-secret');
        expect(JSON.stringify(sources)).not.toContain('STALE JSON MUST NOT WIN');
        expect(sources.nativeSettingsRevision).toBe(19);
        expect(sources.managedMain).toContain('<role>');
        expect(sources.promptManager.main).toBeUndefined();
        const custom = loadPromptSources({
            userRoot: root, database, chat: {},
            components: { 'global-config': { value: { customSysprompt: true } } },
        });
        expect(custom.managedMain).toBeNull();
        expect(composePromptContributions({ ...custom, components: {
            'global-config': { value: { customSysprompt: true } },
        } }).contributions[0].content).toBe('Managed Main lives here.');
        database.prepare('UPDATE documents SET payload = ?').run(JSON.stringify({
            ...nativeSettings,
            power_user: { default_persona: 'p.png', personas: { 'p.png': 'Locked Persona' },
                persona_descriptions: { 'p.png': { description: 'Exact locked persona description.' } },
                persona_description: 'A different current persona.' },
        }));
        const locked = loadPromptSources({ userRoot: root, database, chat: { metadata: { persona: 'p.png' } } });
        expect(locked.persona).toMatchObject({ name: 'Locked Persona', description: 'Exact locked persona description.' });
        const components = {
            tracker: { value: {
                playerCharacter: { name: 'Kieran Coppervein', bio: 'A dwarven forgecleric.' },
                currentMemo: '[CHARACTER] Old Name (Cleric): 104/104 HP [/CHARACTER]',
            } },
        };
        const campaign = loadPromptSources({ userRoot: root, database, chat: { metadata: { persona: 'p.png' } }, components });
        expect(campaign.player).toEqual({ name: 'Kieran Coppervein', bio: 'A dwarven forgecleric.' });
        expect(campaign).not.toHaveProperty('persona');
        const contributions = composePromptContributions({ ...campaign, components, managedMain: 'Address {{user}} directly.' }).contributions;
        expect(contributions[0].content).toBe('Address Kieran Coppervein directly.');
        expect(contributions.filter(item => item.content.includes('A dwarven forgecleric.')).map(item => item.kind)).toEqual(['player-character']);
        expect(contributions.some(item => item.content.includes('Exact locked persona description.'))).toBe(false);
        const disabled = loadPromptSources({ userRoot: root, database, chat: { metadata: { persona: 'p.png' } },
            components: { ...components, 'global-config': { value: { enabled: false } } } });
        expect(disabled.persona).toEqual(locked.persona);

        const legacyOrder = [
            'personaDescription', 'main', 'charDescription', 'charPersonality', 'scenario',
            'enhanceDefinitions', 'dialogueExamples', 'chatHistory', 'jailbreak',
        ].map(identifier => ({ identifier, enabled: identifier !== 'charDescription' }));
        database.prepare('UPDATE documents SET payload = ?').run(JSON.stringify({
            ...nativeSettings,
            oai_settings: {
                ...nativeSettings.oai_settings,
                prompts: [
                    ...nativeSettings.oai_settings.prompts,
                    { identifier: 'enhanceDefinitions', content: 'Keep {{char}} consistent.', role: 'assistant', injection_position: 1, injection_depth: 1 },
                ],
                prompt_order: [{ character_id: String(CHAT_COMPLETION_ORDER_ID), order: legacyOrder }],
                scenario_format: 'Setting: {{scenario}}',
                new_example_chat_prompt: 'Example dialogue',
            },
        }));
        const legacy = loadPromptSources({ userRoot: root, database, chat: { owner_kind: 'character', owner_external_key: 'gm.png' } });
        const snapshot = {
            ...legacy,
            managedMain: 'Narrate.',
            components: { 'global-config': { value: { enabled: false } } },
            chat: { messages: [{ payload: { is_user: true, mes: 'I head north.' } }] },
        };
        snapshot.contributions = composePromptContributions(snapshot).contributions;
        expect(composeNarratorMessages(snapshot)).toEqual([
            { role: 'system', content: 'Cormac of the ford.' },
            { role: 'system', content: 'Narrate.' },
            { role: 'system', content: 'Even.' },
            { role: 'system', content: 'Setting: A riverside campaign.' },
            { role: 'system', content: 'Example dialogue' },
            { role: 'system', name: 'example_user', content: 'What lies ahead?' },
            { role: 'system', name: 'example_assistant', content: 'A ford.' },
            { role: 'assistant', content: 'Keep Game Master consistent.' },
            { role: 'user', content: 'I head north.' },
            { role: 'system', content: 'End in the footer.' },
        ]);
        const noPersona = composePromptContributions({ ...snapshot, persona: { ...snapshot.persona, position: 9 } }).contributions;
        expect(noPersona.some(item => item.kind === 'personaDescription')).toBe(false);
        const legacyCampaign = loadPromptSources({ userRoot: root, database, chat: { metadata: { persona: 'p.png' } }, components });
        const legacyContributions = composePromptContributions({ ...legacyCampaign, components }).contributions;
        expect(legacyContributions.filter(item => item.content.includes('A dwarven forgecleric.')).map(item => item.kind))
            .toEqual(['personaDescription']);

        // Custom prompts added in the native ST Prompt Manager are wired in order, respecting enablement, role, depth, and triggers.
        const customOrder = [
            { identifier: 'main', enabled: true },
            { identifier: 'nsfw', enabled: true },
            { identifier: 'custom-before', enabled: true },
            { identifier: 'custom-disabled', enabled: false },
            { identifier: 'charPersonality', enabled: true },
            { identifier: 'custom-after-personality', enabled: true },
            { identifier: 'custom-depth', enabled: true },
            { identifier: 'custom-swipe-only', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'jailbreak', enabled: true },
            { identifier: 'custom-after-jb', enabled: true },
        ];
        database.prepare('UPDATE documents SET payload = ?').run(JSON.stringify({
            ...nativeSettings,
            oai_settings: {
                ...nativeSettings.oai_settings,
                prompts: [
                    ...nativeSettings.oai_settings.prompts,
                    { identifier: 'nsfw', name: 'Auxiliary Prompt', system_prompt: true, role: 'system', content: 'Auxiliary guidance.' },
                    { identifier: 'custom-before', name: 'TESTPROMPT', system_prompt: false, role: 'system', content: 'Custom for {{user}} and {{char}}.' },
                    { identifier: 'custom-disabled', name: 'OFF', system_prompt: false, role: 'system', content: 'Should not appear.' },
                    { identifier: 'custom-after-personality', name: 'AFTER_P', system_prompt: false, role: 'user', content: 'After personality.' },
                    { identifier: 'custom-depth', name: 'DEPTH', system_prompt: false, role: 'assistant', content: 'In-chat note.', injection_position: 1, injection_depth: 1, injection_order: 50 },
                    { identifier: 'custom-swipe-only', name: 'SWIPE', system_prompt: false, role: 'system', content: 'Swipe only.', injection_trigger: ['swipe'] },
                    { identifier: 'custom-after-jb', name: 'AFTER_JB', system_prompt: false, role: 'system', content: 'Final note.' },
                ],
                prompt_order: [{ character_id: String(CHAT_COMPLETION_ORDER_ID), order: customOrder }],
            },
        }));
        const customSources = loadPromptSources({ userRoot: root, database, chat: { owner_kind: 'character', owner_external_key: 'gm.png' } });
        const customSnapshot = {
            ...customSources,
            managedMain: 'Narrate.',
            components: { 'global-config': { value: { enabled: false } } },
            chat: { messages: [{ payload: { is_user: true, mes: 'I look around.' } }] },
        };
        customSnapshot.contributions = composePromptContributions(customSnapshot).contributions;
        expect(composeNarratorMessages(customSnapshot)).toEqual([
            { role: 'system', content: 'Narrate.\n\nKeeps the table honest.\n\nCormac of the ford.' },
            { role: 'system', content: 'Auxiliary guidance.' },
            { role: 'system', content: 'Custom for Cormac and Game Master.' },
            { role: 'system', content: 'Even.' },
            { role: 'user', content: 'After personality.' },
            { role: 'assistant', content: 'In-chat note.' },
            { role: 'user', content: 'I look around.' },
            { role: 'system', content: 'End in the footer.' },
            { role: 'system', content: 'Final note.' },
        ]);
        const swipeContributions = composePromptContributions({ ...customSnapshot, mode: 'swipe', contributions: undefined }).contributions;
        expect(swipeContributions.some(item => item.content === 'Swipe only.')).toBe(true);

        // Prompt-time regex scripts (GLOBAL, SCOPED, PRESET) apply to outgoing messages without mutating stored history.
        fs.mkdirSync(path.join(root, 'OpenAI Settings'), { recursive: true });
        fs.writeFileSync(path.join(root, 'OpenAI Settings', 'Megumin.json'), JSON.stringify({
            extensions: {
                regex_scripts: [
                    {
                        scriptName: 'Preset Append',
                        findRegex: '/^(.+)$/s',
                        replaceString: '$1\n[PRESET_NOTE for {{user}}]',
                        placement: [1],
                        promptOnly: true,
                        maxDepth: 0,
                    },
                    {
                        scriptName: 'Markdown Only',
                        findRegex: '/look/',
                        replaceString: 'MARKDOWN_ONLY',
                        placement: [1],
                        markdownOnly: true,
                        promptOnly: false,
                    },
                ],
            },
        }));
        database.prepare('UPDATE documents SET payload = ?').run(JSON.stringify({
            ...nativeSettings,
            oai_settings: {
                ...nativeSettings.oai_settings,
                preset_settings_openai: 'Megumin',
            },
            extension_settings: {
                regex: [
                    {
                        scriptName: 'Global User Inject',
                        findRegex: '/I look around\\./',
                        replaceString: '{{match}} [GLOBAL_INSTRUCTION]',
                        placement: [1],
                        promptOnly: true,
                    },
                    {
                        scriptName: 'Global AI Depth 1',
                        findRegex: '/You see a door\\./',
                        replaceString: '$0 [DEPTH_1]',
                        placement: [2],
                        promptOnly: true,
                        minDepth: 1,
                        maxDepth: 1,
                    },
                    {
                        scriptName: 'Disabled',
                        findRegex: '/around/',
                        replaceString: 'DISABLED',
                        placement: [1],
                        disabled: true,
                    },
                    {
                        scriptName: 'Invalid',
                        findRegex: '/[unclosed/',
                        replaceString: 'BAD',
                        placement: [1],
                    },
                ],
                preset_allowed_regex: { openai: ['Megumin'] },
            },
        }));
        const regexSources = loadPromptSources({ userRoot: root, database, chat: { owner_kind: 'character', owner_external_key: 'gm.png' } });
        const regexChat = [
            { payload: { is_user: false, mes: 'You see a door.' } },
            { payload: { is_user: true, mes: 'I look around.' } },
        ];
        const regexMessages = composeNarratorMessages({
            ...regexSources,
            managedMain: 'Narrate.',
            components: { 'global-config': { value: { enabled: false } } },
            chat: { messages: regexChat },
        });
        expect(regexMessages.filter(m => m.role === 'assistant')[0].content).toBe('You see a door. [DEPTH_1]');
        expect(regexMessages.filter(m => m.role === 'user')[0].content).toBe('I look around. [GLOBAL_INSTRUCTION]\n[PRESET_NOTE for Cormac]');
        expect(regexChat[1].payload.mes).toBe('I look around.');

        // When regex extension is disabled, no promptRegexScripts are loaded.
        database.prepare('UPDATE documents SET payload = ?').run(JSON.stringify({
            ...nativeSettings,
            extension_settings: {
                disabledExtensions: ['regex'],
                regex: [{ findRegex: '/./', replaceString: 'X', placement: [1] }],
            },
        }));
        expect(loadPromptSources({ userRoot: root, database, chat: {} }).promptRegexScripts).toBeUndefined();

        database.close();
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('a derived slot wins over native and profile text, including an intentional empty Main', () => {
        const snapshot = { managedMain: 'Derived rules', profile: { config: { systemPrompt: 'Profile rules' } },
            promptManager: { main: 'Native rules' } };
        expect(composePromptContributions(snapshot).contributions[0].content).toBe('Derived rules');
        expect(composePromptContributions({ ...snapshot, managedMain: '' }).contributions)
            .not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'managed-main' })]));
    });

    test('places footer-reminder at the end of userCore, or at the end of opening instruction when present', () => {
        const baseSnapshot = {
            components: {
                'global-config': { value: { enabled: true } },
                tracker: { value: { currentMemo: '[TIME] Dawn [/TIME]\n[XP]Level: 4 | XP: 2,700/6,500[/XP]' } },
            },
            lore: { activeEntries: [{ id: 'LOC:1', category: 'LOCATION', label: 'Ford', content: 'Shallow crossing.' }] },
            chat: { messages: [{ payload: { is_user: true, mes: 'I look around.' } }] },
        };
        const normalMessages = composeNarratorMessages(baseSnapshot);
        const userContent = normalMessages.at(-1).content;
        const lorePos = userContent.indexOf('## ACTIVE LORE (AGENT)');
        const footerPos = userContent.indexOf('<end_of_output_footer>');
        const inputPos = userContent.indexOf('### CURRENT USER INPUT');
        expect(lorePos).toBeGreaterThan(-1);
        expect(footerPos).toBeGreaterThan(lorePos);
        expect(inputPos).toBeGreaterThan(footerPos);
        expect(userContent).toContain('REQUIRED ON THIS OPENING/FIRST MESSAGE');

        const openingMessages = composeNarratorMessages({
            ...baseSnapshot,
            mode: 'reply',
            instruction: 'Begin the adventure.',
            chat: { messages: [] },
        });
        const coreMessage = openingMessages.find(m => m.role === 'user' && m.content.includes('### CURRENT USER INPUT'));
        expect(coreMessage.content).not.toContain('<end_of_output_footer>');
        const finalMessage = openingMessages.at(-1);
        expect(finalMessage.role).toBe('user');
        expect(finalMessage.content).toMatch(/^Begin the adventure\.\n\n<end_of_output_footer>/);
        expect(finalMessage.content).toContain('placed AFTER </choices>');
        expect(finalMessage.content).toContain('Level: 4 | XP: 2,700/6,500');
        expect(finalMessage.content).not.toContain('XP_TABLE');
    });

    test('keeps the active map canon next to the action after travel prose and mentioned maps', () => {
        const action = 'I inspect the grate without moving and consider Sunken Archive.';
        const snapshot = mappedFooterSnapshot(
            'Rustport, Dock Ward, Flooded Sewers, Treatment Grate',
            action,
        );
        snapshot.lore.activeEntries = [{ id: 'LOC:3', category: 'LOCATION', label: 'Rustport', content: 'A port city.' }];
        snapshot.lore.maps.mentioned = {
            siteRoot: 'Sunken Archive', entryId: 'LOC:4',
            mapChunks: [JSON.stringify({
                version: 3, site: 'Sunken Archive', kind: 'DUNGEON',
                areas: [{ id: 'entry', name: 'Archive Entry' }], assets: [],
            })],
        };
        snapshot.spatialScene = { distanceUnit: 'km', current: { site: 'Rustport' } };
        const current = composeNarratorMessages(snapshot)
            .find(message => String(message.content).includes('### CURRENT USER INPUT'));
        const content = current.content;
        const inputPosition = content.indexOf('### CURRENT USER INPUT');
        const endMarker = '[/DUNGEON_REALITY]';
        const blocks = [...content.matchAll(/^\[DUNGEON_REALITY — INTERNAL GM CANON\]\nSite: ([^\n]+)/gm)]
            .map(match => ({
                site: match[1], start: match.index,
                end: content.indexOf(endMarker, match.index) + endMarker.length,
            }));

        expect(blocks.map(block => block.site)).toEqual([
            'Sunken Archive',
            'Rustport :: Dock Ward :: Flooded Sewers',
        ]);
        expect(content.indexOf('[MAPPED_SITES — INTERNAL]')).toBeLessThan(blocks[0].start);
        expect(content.indexOf('Geography follows a strict three-level hierarchy')).toBeLessThan(blocks[0].start);
        expect(content.indexOf('## ACTIVE LORE (AGENT)')).toBeLessThan(blocks[0].start);
        expect(content.indexOf('<end_of_output_footer>')).toBeLessThan(blocks[0].start);
        expect(content.slice(blocks.at(-1).end, inputPosition).trim()).toBe('');
        expect(content.indexOf(action)).toBeGreaterThan(inputPosition);
    });

    test('repeats the active mapped path and room names after the current action', () => {
        const snapshot = mappedFooterSnapshot(
            'Rustport, Dock Ward, Flooded Sewers, Treatment Grate',
            'I inspect the grate without moving.',
        );
        const { contributions } = composePromptContributions(snapshot);
        const mapsIndex = contributions.findIndex(item => item.kind === 'maps');
        expect(contributions[mapsIndex + 1]?.kind).toBe('map-footer-reminder');

        const messages = composeNarratorMessages({ ...snapshot, contributions });
        expect(composeNarratorMessages({ ...snapshot, contributions })).toEqual(messages);
        const current = messages.find(message => String(message.content).includes('### CURRENT USER INPUT'));
        const actionPosition = current.content.indexOf('I inspect the grate without moving.');
        const reminderPosition = current.content.indexOf('[MAPPED LOCATION FOOTER — CURRENT ACTION]');
        expect(reminderPosition).toBeGreaterThan(actionPosition);
        expect(current.content.trimEnd().endsWith('[/MAPPED LOCATION FOOTER]')).toBe(true);
        expect(current.content).toContain(
            'Active mapped path: Rustport, Dock Ward, Flooded Sewers, <Exact Current Map Area>\n  Mapped areas: Treatment Grate | Lower Sump',
        );
        expect(current.content.match(/On entry and every turn inside/g)).toHaveLength(2);
        expect(current.content).toContain('using one exact area name from the occupied map and preserving its spelling and punctuation');
        expect(current.content).toContain('Choose that area from the current action and finished narration, not the previous footer or offered choices.');
        expect(current.content).toContain('When the current footer already names the mapped site, movement within it or through its hosted gateways is local narration, not world travel: do not call travel; update the Location footer instead.');

        const instructed = composeNarratorMessages({
            ...snapshot, contributions, mode: 'reply', instruction: 'Inspect the grate carefully.',
        });
        const instructedCore = instructed.find(message => String(message.content).includes('### CURRENT USER INPUT'));
        expect(instructedCore.content).not.toContain('[MAPPED LOCATION FOOTER — CURRENT ACTION]');
        expect(instructed.at(-1).content).toMatch(/^Inspect the grate carefully\.\n\n\[MAPPED LOCATION FOOTER/);
        expect(instructed.at(-1).content.indexOf('<end_of_output_footer>'))
            .toBeGreaterThan(instructed.at(-1).content.indexOf('[MAPPED LOCATION FOOTER — CURRENT ACTION]'));

        const whitespaceInstruction = composeNarratorMessages({ ...snapshot, contributions, instruction: '   ' });
        expect(whitespaceInstruction.map(message => String(message.content)).join('\n')
            .match(/\[MAPPED LOCATION FOOTER — CURRENT ACTION\]/g)).toHaveLength(1);
        expect(whitespaceInstruction.filter(message => message.role === 'user' && !String(message.content).trim()))
            .toHaveLength(0);
        expect(whitespaceInstruction.at(-1).content).toContain('[MAPPED LOCATION FOOTER — CURRENT ACTION]');

        const whitespaceReply = composeNarratorMessages({
            contributions: [{ kind: 'managed-main', content: 'Narrate.' }],
            mode: 'reply', instruction: '   ',
            chat: { messages: [{ payload: { is_user: false, mes: 'Earlier scene.' } }] },
        });
        expect(whitespaceReply.at(-1)).toEqual({ role: 'user',
            content: 'Write the next assistant reply, continuing the narrative from the committed conversation.' });
    });

    test('offers a mapped entry path only at its complete current gateway', () => {
        const snapshot = mappedFooterSnapshot('Rustport, Dock Ward', 'I enter the flooded sewers.');
        const { contributions } = composePromptContributions(snapshot);
        const reminder = contributions.find(item => item.kind === 'map-footer-reminder')?.content;
        expect(reminder).toContain(
            'If this action enters: Rustport, Dock Ward, Flooded Sewers, <Exact Current Map Area>\n  Mapped areas: Treatment Grate | Lower Sump',
        );
        expect(reminder).not.toContain('Active mapped path: Rustport, Dock Ward, Flooded Sewers');
        const current = composeNarratorMessages({ ...snapshot, contributions })
            .find(message => String(message.content).includes('### CURRENT USER INPUT'));
        expect(current.content.indexOf('[MAPPED LOCATION FOOTER — CURRENT ACTION]'))
            .toBeGreaterThan(current.content.indexOf('I enter the flooded sewers.'));

        const elsewhere = mappedFooterSnapshot('Rustport, Market', 'I enter the flooded sewers.');
        const elsewhereReminder = composePromptContributions(elsewhere).contributions
            .find(item => item.kind === 'map-footer-reminder')?.content;
        expect(elsewhereReminder).toContain('Active mapped path: Rustport, <Exact Current Map Area>');
        expect(elsewhereReminder).not.toContain('If this action enters:');

        const disabled = mappedFooterSnapshot('Rustport, Dock Ward', 'I enter the flooded sewers.');
        disabled.components['global-config'].value.enabled = false;
        expect(composePromptContributions(disabled).contributions
            .some(item => ['maps', 'map-footer-reminder'].includes(item.kind))).toBe(false);
    });

    const thresholdCases = [
        ['Rustport, Dock Ward', 'sump', 'Lower Sump'],
        ['Rustport, Dock Ward, Flooded Sewers, Lower Sump', 'sump', 'Dock Ward'],
        ['Rustport, Dock Ward, Flooded Sewers, Treatment Grate', 'sump', null],
        ['Rustport, Market', 'sump', null],
        ['Rustport, Dock Ward', 'missing', null],
        ['Rustport, Dock Ward', undefined, null],
    ];
    for (const [location, entranceAreaId, expected] of thresholdCases) {
        test(`previews the scoped opposite threshold from ${location} with entrance ${entranceAreaId}`, () => {
            const snapshot = mappedFooterSnapshot(location, 'I look through the opening.');
            const { host, child } = snapshot.lore.maps;
            host.document = JSON.parse(host.mapChunks[0]);
            child.document = JSON.parse(child.mapChunks[0]);
            delete host.mapChunks;
            delete child.mapChunks;
            Object.assign(child, { hostEntryId: host.entryId, hostAreaId: 'dock' });
            child.document.entranceAreaId = entranceAreaId;
            child.document.areas[1].geometry = ['Stone steps under shallow water.'];
            child.document.assets.push({ id: 'trap', name: 'Sluice trap', kind: 'TRAP', state: 'DISABLED',
                knowledge: 'UNREVEALED', location: 'sump', cause: 'The sluice cable snapped.' });
            child.document.assets.push({ id: 'sentry', name: 'Hidden sentry', kind: 'CREATURE', state: 'ACTIVE',
                knowledge: 'UNREVEALED', location: 'sump' });
            child.document.assets.push({ id: 'elsewhere', name: 'Distant secret', kind: 'CREATURE', state: 'ACTIVE',
                knowledge: 'UNREVEALED', location: 'grate' });
            const before = structuredClone(snapshot);
            const canon = composePromptContributions(snapshot).contributions.find(item => item.kind === 'maps').content;
            const preview = canon.match(/### Hosted threshold previews\n([\s\S]*?)\n\n### Player-observable Location history/)?.[1];
            const facts = String(preview);
            expect(facts.match(/ — (.*?) \[/)?.[1] ?? null).toBe(expected);
            expect(facts.includes('Stone steps under shallow water.')).toBe(expected === 'Lower Sump');
            expect(facts.includes('Hidden sentry')).toBe(expected === 'Lower Sump');
            expect(facts.includes('The sluice cable snapped.')).toBe(expected === 'Lower Sump');
            expect(facts).not.toContain('Distant secret');
            expect(snapshot).toEqual(before);
        });
    }

    test('injects Summaryception summaries and skips hidden or ghosted messages without losing story text', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multihog-summaryception-'));
        const database = new DatabaseSync(':memory:');
        database.exec('CREATE TABLE documents(document_type TEXT, document_key TEXT, revision INTEGER, payload TEXT)');
        const metadata = {
            summaryception: {
                summarizedUpTo: 1,
                layers: [
                    [{ id: 'l0', text: 'Met the ferryman $& at {{user}} dock.', turnRange: [2, 3], span: [2, 3] }],
                    [{ id: 'l1', text: 'Started at the ruined watchtower.', span: [0, 1] }],
                ],
            },
        };
        const chatMessages = [
            { id: 'm0', payload: { is_user: false, is_system: true, mes: 'OPENING_SENTINEL', extra: { sc_ghosted: true } } },
            { id: 'm1', payload: { is_user: true, is_system: true, mes: 'USER_GHOSTED_SENTINEL', extra: { sc_ghosted: true } } },
            { id: 'm2', payload: { is_user: false, is_system: true, mes: 'MANUAL_HIDDEN_SENTINEL' } },
            { id: 'm3', payload: { is_user: false, is_system: true, extra: { tool_invocations: [{ id: 'tc1', name: 'RollDice', parameters: { sides: 20 }, result: '17' }] } } },
            { id: 'm4', payload: { is_user: false, is_system: false, mes: 'Recent reply.' } },
            { id: 'm5', payload: { is_user: true, is_system: false, mes: 'Next action.' } },
        ];
        const saveSettings = (ext) => {
            database.prepare('DELETE FROM documents').run();
            database.prepare('INSERT INTO documents VALUES (?, ?, ?, ?)')
                .run('native-settings', 'current', 1, JSON.stringify({ extension_settings: ext }));
        };

        // Default Summaryception settings (no extension_settings.summaryception stored yet).
        saveSettings({});
        const defaultSources = loadPromptSources({
            userRoot: root,
            database,
            chat: { metadata_json: JSON.stringify(metadata) },
        });
        expect(defaultSources.summaryception).toMatchObject({ position: 'inChat', depth: 12, role: 'user' });
        expect(defaultSources.summaryception.content).toContain('<auto_injected_historical_context>');
        expect(defaultSources.summaryception.content).toContain('1. Started at the ruined watchtower.\n  2. Met the ferryman $& at {{user}} dock.');

        const composed = composeNarratorMessages({
            ...defaultSources,
            components: { 'global-config': { value: { enabled: false } } },
            chat: { metadata, messages: chatMessages },
        });
        const summaryIndex = composed.findIndex(m => m.content.includes('<auto_injected_historical_context>'));
        expect(summaryIndex).toBeGreaterThan(-1);
        expect(composed[summaryIndex].role).toBe('user');
        expect(composed[summaryIndex].content).toContain('1. Started at the ruined watchtower.');
        expect(composed[summaryIndex].content).toContain('2. Met the ferryman $& at {{user}} dock.');
        const serialized = JSON.stringify(composed);
        expect(serialized).not.toContain('OPENING_SENTINEL');
        expect(serialized).not.toContain('USER_GHOSTED_SENTINEL');
        expect(serialized).not.toContain('MANUAL_HIDDEN_SENTINEL');
        expect(composed.some(m => m.role === 'tool' && m.tool_call_id === 'tc1' && m.content === '17')).toBe(true);
        expect(composed.some(m => m.role === 'assistant' && m.content === 'Recent reply.')).toBe(true);
        expect(composed.some(m => m.role === 'user' && m.content === 'Next action.')).toBe(true);
        expect(summaryIndex).toBeLessThan(composed.findIndex(m => m.content === 'Recent reply.'));

        // Never leak secrets; honor placement, depth, role, and disableGhosting.
        saveSettings({
            summaryception: {
                enabled: true,
                openaiKey: 'sk-summary-secret',
                disableGhosting: true,
                injectionPosition: 'before_main',
                injectionRole: 'system',
                injectionTemplate: '[SUMMARY]\n{{summary}}',
            },
        });
        const beforeMainSources = loadPromptSources({ userRoot: root, database, chat: { metadata } });
        expect(JSON.stringify(beforeMainSources)).not.toContain('sk-summary-secret');
        expect(beforeMainSources.summaryception).toMatchObject({ position: 'beforeMain', depth: null, role: 'system', stripGhosted: true });
        const unhiddenGhostedChat = [
            { id: 'm0', payload: { is_user: false, is_system: false, mes: 'UNHIDDEN_GHOSTED', extra: { sc_ghosted: true } } },
            { id: 'm1', payload: { is_user: true, is_system: false, mes: 'Keep me.' } },
        ];
        const beforeMainMessages = composeNarratorMessages({
            ...beforeMainSources,
            managedMain: 'Main rules.',
            components: { 'global-config': { value: { enabled: false } } },
            chat: { metadata, messages: unhiddenGhostedChat },
        });
        expect(beforeMainMessages[0]).toEqual({
            role: 'system',
            content: '[SUMMARY]\n  1. Started at the ruined watchtower.\n  2. Met the ferryman $& at {{user}} dock.',
        });
        expect(beforeMainMessages[1]).toEqual({ role: 'system', content: 'Main rules.' });
        expect(JSON.stringify(beforeMainMessages)).not.toContain('UNHIDDEN_GHOSTED');

        // Honor after_main and chat_top placement and custom in_chat depth.
        saveSettings({ summaryception: { injectionPosition: 'after_main', injectionRole: 'system' } });
        const afterMain = composeNarratorMessages({
            ...loadPromptSources({ userRoot: root, database, chat: { metadata } }),
            managedMain: 'Main rules.',
            components: { 'global-config': { value: { enabled: false } } },
            chat: { metadata, messages: [{ id: 'm1', payload: { is_user: true, mes: 'Hello.' } }] },
        });
        expect(afterMain[0].content).toBe('Main rules.');
        expect(afterMain[1].content).toContain('<auto_injected_historical_context>');

        saveSettings({ summaryception: { injectionPosition: 'chat_top', injectionRole: 'user' } });
        const chatTop = composeNarratorMessages({
            ...loadPromptSources({ userRoot: root, database, chat: { metadata } }),
            managedMain: 'Main rules.',
            components: { 'global-config': { value: { enabled: false } } },
            chat: { metadata, messages: [
                { id: 'm0', payload: { is_user: false, mes: 'Older turn.' } },
                { id: 'm1', payload: { is_user: true, mes: 'Newest turn.' } },
            ] },
        });
        expect(chatTop.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
        expect(chatTop[1].content).toContain('<auto_injected_historical_context>');

        saveSettings({ summaryception: { injectionPosition: 'in_chat', injectionDepth: 1, injectionRole: 'assistant' } });
        const depth1 = composeNarratorMessages({
            ...loadPromptSources({ userRoot: root, database, chat: { metadata } }),
            managedMain: 'Main rules.',
            components: { 'global-config': { value: { enabled: false } } },
            chat: { metadata, messages: [
                { id: 'm0', payload: { is_user: false, mes: 'Older turn.' } },
                { id: 'm1', payload: { is_user: true, mes: 'Newest turn.' } },
            ] },
        });
        expect(depth1.map(m => m.role)).toEqual(['system', 'assistant', 'assistant', 'user']);
        expect(depth1[2].content).toContain('<auto_injected_historical_context>');

        // When Summaryception is disabled or has no summary, keep sc_ghosted messages with their real roles.
        saveSettings({ summaryception: { enabled: false } });
        expect(loadPromptSources({ userRoot: root, database, chat: { metadata } }).summaryception).toBeUndefined();
        saveSettings({ disabledExtensions: ['summaryception'] });
        expect(loadPromptSources({ userRoot: root, database, chat: { metadata } }).summaryception).toBeUndefined();
        const fallbackMessages = composeNarratorMessages({
            components: { 'global-config': { value: { enabled: false } } },
            chat: { messages: chatMessages },
        });
        expect(fallbackMessages.find(m => m.content === 'OPENING_SENTINEL')).toEqual({ role: 'assistant', content: 'OPENING_SENTINEL' });
        expect(fallbackMessages.find(m => m.content === 'USER_GHOSTED_SENTINEL')).toEqual({ role: 'user', content: 'USER_GHOSTED_SENTINEL' });
        expect(JSON.stringify(fallbackMessages)).not.toContain('MANUAL_HIDDEN_SENTINEL');

        // Also keep unhidden sc_ghosted messages when no summary is present even if disableGhosting was set.
        const unhiddenFallback = composeNarratorMessages({
            components: { 'global-config': { value: { enabled: false } } },
            chat: { messages: unhiddenGhostedChat },
        });
        expect(unhiddenFallback.find(m => m.content === 'UNHIDDEN_GHOSTED')).toEqual({ role: 'assistant', content: 'UNHIDDEN_GHOSTED' });

        database.close();
        fs.rmSync(root, { recursive: true, force: true });
    });
});
