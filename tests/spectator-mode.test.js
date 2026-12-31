import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import {
    commitPilotTurn,
    configureSpectator,
    controlSpectator,
    getSpectatorStatus,
    requestPilotDecision,
} from '../src/multihog/spectator-service.js';
import { validateSpectatorPilotIntent } from '../src/multihog/spectator-context.js';
import {
    DEFAULT_SPECTATOR_COMPETITIVE_PROMPT,
    DEFAULT_SPECTATOR_ROLEPLAY_PROMPT,
} from '../public/scripts/multihog/spectator-pilot.js';
import { serializeDungeonMapDocument } from '../public/scripts/extensions/multihog/dungeon-reality.js';
import { writeMessageOccupancy } from '../src/multihog/spatial-occupancy-store.js';

describe('Spectator Mode (Ant Farm) server integration', () => {
    let directories, app, chats, lore, state, chat, profile;

    function open() {
        app = new AppStateRepository(directories.root);
        lore = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        state = new MultihogRepository(directories.root);
    }

    function close() {
        state?.close();
        chats?.close();
        lore?.close();
        app?.close();
    }

    function setComponent(component, key, value, chatId = chat.chatId) {
        const scope = component === 'global-config' ? 'global' : 'campaign';
        const scopeId = scope === 'global' ? 'current' : chatId;
        state.commitComponent({
            scope,
            scopeId,
            component,
            expectedRevision: state.getComponent(scope, scopeId, component).revision,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: key, value }],
        });
    }

    function revisions(chatId = chat.chatId) {
        const live = chats.getChat(chatId);
        return {
            expectedChatRevision: live.revision,
            loadToken: live.loadToken,
            expectedGlobalRevision: state.getComponent('global', 'current', 'global-config').revision,
            expectedCampaignRevision: state.getComponent('campaign', chatId, 'campaign-config').revision,
            expectedTrackerRevision: state.getComponent('campaign', chatId, 'tracker').revision,
        };
    }

    function makeCoordinator(provider) {
        return new GenerationCoordinator(state, {
            chats,
            lore,
            directories,
            provider,
            readSecret: () => 'fixture-secret',
        });
    }

    function mockProvider({ pilotReply = 'I cautiously step through the arched doorway.', pilotReasoning = '', narratorReply = 'Cold ash swirls across the nave.' } = {}) {
        const calls = [];
        const provider = {
            async *dispatch(request) {
                calls.push({
                    purpose: request.purpose,
                    messages: structuredClone(request.messages),
                });
                if (request.purpose === 'Spectator Pilot') {
                    if (pilotReasoning) {
                        yield { type: 'reasoning', text: pilotReasoning };
                    }
                    if (pilotReply) {
                        yield { type: 'delta', text: pilotReply };
                    }
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                if (request.purpose === 'narrator') {
                    yield { type: 'delta', text: narratorReply };
                    yield { type: 'done', finishReason: 'stop' };
                    return;
                }
                yield { type: 'done', finishReason: 'stop' };
            },
        };
        return { provider, calls };
    }

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spectator-mode-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        Object.values(directories).forEach(directory => fs.mkdirSync(directory, { recursive: true }));
        open();
        chat = chats.createChat({
            kind: 'character',
            ownerKey: 'narrator',
            name: 'Cathedral Expedition',
            mutationId: 'create-chat',
            messages: [
                {
                    is_user: false,
                    name: 'Narrator',
                    mes: 'Rain lashes the steps of the Cathedral of Ash. Inside, the healer coughs softly beside the lantern.',
                },
            ],
        });
        profile = state.saveGenerationProfile({
            name: 'Spectator Test Model',
            provider: 'openrouter',
            config: { model: 'test/pilot' },
            secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: 0,
            mutationId: 'create-profile',
        });
        setComponent('tracker', 'playerCharacter', {
            name: 'Aldric',
            bio: 'A sworn knight who vowed to return the burial sword before dawn.',
        });
        setComponent('tracker', 'currentMemo', '[CHARACTER]\nAldric (Knight): 24/24 HP\nStatus: Healthy\n[/CHARACTER]');
        setComponent('global-config', 'enabled', false);
        setComponent('global-config', 'routerEnabled', false);
    });

    afterEach(() => {
        close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    test('validates pilot intents strictly and rejects client-supplied prompts or history', () => {
        expect(() => validateSpectatorPilotIntent({
            kind: 'spectator-pilot',
            controllerId: 'tab-1',
            authorityEpoch: 1,
            ordersRevision: 1,
            preset: 'roleplay',
            objective: '',
            orders: '',
            history: [],
        }, 'campaign')).toThrow();
        expect(() => validateSpectatorPilotIntent({
            kind: 'spectator-pilot',
            controllerId: 'tab-1',
            authorityEpoch: 1,
            ordersRevision: 1,
            preset: 'roleplay',
            objective: '',
            orders: '',
        }, 'global')).toThrow();
    });

    test('opening a fresh chat with expectedSessionRevision 0 succeeds without 409 conflict', () => {
        const initial = getSpectatorStatus({ database: state.database, repository: state, chatId: chat.chatId, controllerId: 'tab-a' });
        expect(initial.session.revision).toBe(0);
        const opened = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'open',
            controllerId: 'tab-a',
            expectedSessionRevision: initial.session.revision,
        });
        expect(opened.session.status).toBe('paused');
        expect(opened.session.revision).toBeGreaterThanOrEqual(1);
    });

    test('Roleplay Mode starts from an existing save with only a persona and responds to consequences on turn 2', async () => {
        const rev1 = revisions();
        const opened = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev1.expectedChatRevision,
            loadToken: rev1.loadToken,
        });
        expect(opened.session.status).toBe('running');
        expect(opened.session.preset).toBe('roleplay');
        expect(opened.session.orders).toBe('');

        const mock1 = mockProvider({
            pilotReply: 'Thought: I promised Elin a sunrise.\nAction: I check the lantern and lead us inside the nave.',
            pilotReasoning: 'SECRET_CHAIN_OF_THOUGHT_DO_NOT_LEAK',
            narratorReply: 'You step into the nave. A skeletal sentinel rises between the pews!',
        });
        const coord1 = makeCoordinator(mock1.provider);
        const decision1 = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord1,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: opened.session.authorityEpoch,
            expectedSessionRevision: opened.session.revision,
            expectedOrdersRevision: opened.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-1',
            ...rev1,
        });
        await coord1.waitForIdle();

        // Reasoning must never be persisted into the utility output or chat message.
        const storedUtility = state.getUtilityRun(decision1.pilotRunId);
        expect(storedUtility.output.reasoning).toBeUndefined();
        expect(JSON.stringify(storedUtility.output)).not.toContain('SECRET_CHAIN_OF_THOUGHT');

        const committed1 = commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: opened.session.authorityEpoch,
            pilotRunId: decision1.pilotRunId,
            loadToken: rev1.loadToken,
            profileId: profile.id,
        });
        expect(committed1.committed).toBe(true);
        await coord1.waitForIdle();

        const afterTurn1 = getSpectatorStatus({ database: state.database, repository: state, chatId: chat.chatId, controllerId: 'tab-a' });
        expect(afterTurn1.session.status).toBe('running');
        expect(afterTurn1.session.turnsCompleted).toBe(1);
        const messagesAfter1 = chats.getChat(chat.chatId).messages;
        const playerMsg = messagesAfter1.find(m => m.is_user);
        expect(playerMsg.extra.spectator.thought).toBe('I promised Elin a sunrise.');
        const narrator = mock1.calls.find(c => c.purpose === 'narrator');
        expect(JSON.stringify(narrator.messages)).not.toContain('I promised Elin');
        expect(playerMsg.mes).toBe('I check the lantern and lead us inside the nave.');
        expect(playerMsg.extra.spectator).toMatchObject({ authoredBy: 'spectator', preset: 'roleplay' });
        expect(JSON.stringify(playerMsg)).not.toContain('SECRET_CHAIN_OF_THOUGHT');

        // Turn 2: pilot receives the actual Narrator consequence from turn 1.
        const rev2 = revisions();
        const mock2 = mockProvider({ pilotReply: 'I shield the healer and challenge the sentinel.' });
        const coord2 = makeCoordinator(mock2.provider);
        requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord2,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: afterTurn1.session.authorityEpoch,
            expectedSessionRevision: afterTurn1.session.revision,
            expectedOrdersRevision: afterTurn1.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-2',
            ...rev2,
        });
        await coord2.waitForIdle();

        expect(JSON.stringify(mock2.calls[0].messages)).toContain('Unspoken: I promised Elin a sunrise.');
        const pilotTurn2Prompt = mock2.calls.find(c => c.purpose === 'Spectator Pilot').messages;
        expect(pilotTurn2Prompt[0].content).toContain(DEFAULT_SPECTATOR_ROLEPLAY_PROMPT);
        expect(pilotTurn2Prompt[1].content).toContain('sworn knight');
        expect(pilotTurn2Prompt[1].content).toContain('skeletal sentinel rises between the pews');
    });

    test('remembers older impressions once, scoped to this character and playstyle', async () => {
        const past = (thought, name = 'Aldric', preset = 'roleplay') => ({
            type: 'message.append',
            payload: { name, is_user: true, mes: 'I wait.', extra: { spectator: { authoredBy: 'spectator', preset, thought } } },
        });
        chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'old-thoughts',
            operations: [...Array.from({ length: 34 }, (_, i) => past('Doubt #' + i + '.')),
                past('Other hero', 'Pip'), past('Other mode', 'Aldric', 'competitive'),
                { type: 'message.append', payload: { name: 'Narrator', is_user: false, mes: 'The bell rings.' } }],
        });
        const seat = { database: state.database, repository: state, chats, chatId: chat.chatId, controllerId: 'memory' };
        const rev = revisions();
        const { session } = controlSpectator({ ...seat, ...rev, action: 'step' });
        const mock = mockProvider();
        const coordinator = makeCoordinator(mock.provider);
        requestPilotDecision({ ...seat, ...rev, coordinator, authorityEpoch: session.authorityEpoch,
            expectedSessionRevision: session.revision, expectedOrdersRevision: session.ordersRevision,
            profileId: profile.id, expectedProfileRevision: profile.revision, mutationId: 'remember' });
        await coordinator.waitForIdle();
        const prompt = mock.calls[0].messages[1].content;
        expect(prompt).not.toMatch(/Doubt #[01]\.|Other hero|Other mode/);
        expect(prompt.match(/Doubt #/g)).toHaveLength(32);
        expect(prompt).toContain('- Doubt #2.');
        expect(prompt).toContain('Unspoken: Doubt #33.');
    });

    test('caps remembered impressions by the 6,000-character budget before the count cap', async () => {
        // Each thought is exactly 480 chars (the per-thought truncation cap).
        // 12 × 480 = 5,760 ≤ 6,000; the 13th (480 > 240 remaining) stops retention.
        const longThought = i => String(i).padStart(2, '0') + 'x'.repeat(478);
        const past = i => ({
            type: 'message.append',
            payload: { name: 'Aldric', is_user: true, mes: 'I wait.', extra: { spectator: { authoredBy: 'spectator', preset: 'roleplay', thought: longThought(i) } } },
        });
        chats.commitChat({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken, mutationId: 'long-thoughts',
            operations: Array.from({ length: 20 }, (_, i) => past(i)),
        });
        const seat = { database: state.database, repository: state, chats, chatId: chat.chatId, controllerId: 'memory-budget' };
        const rev = revisions();
        const { session } = controlSpectator({ ...seat, ...rev, action: 'step' });
        const mock = mockProvider();
        const coordinator = makeCoordinator(mock.provider);
        requestPilotDecision({ ...seat, ...rev, coordinator, authorityEpoch: session.authorityEpoch,
            expectedSessionRevision: session.revision, expectedOrdersRevision: session.ordersRevision,
            profileId: profile.id, expectedProfileRevision: profile.revision, mutationId: 'remember-budget' });
        await coordinator.waitForIdle();
        const prompt = mock.calls[0].messages[1].content;
        expect(prompt.match(/x{478}/g)).toHaveLength(12);
        expect(prompt).toContain(longThought(19)); // newest retained
        expect(prompt).toContain(longThought(8)); // oldest retained (20 − 12)
        expect(prompt).not.toContain(longThought(7)); // dropped when the budget ran out
    });

    test('burial sword dilemma changes ONLY pilot instructions while Narrator receives identical inputs', async () => {
        const scenarioSeed = async preset => {
            const c = chats.createChat({
                kind: 'character',
                ownerKey: 'narrator',
                name: `Burial Sword (${preset})`,
                mutationId: `chat-${preset}`,
                messages: [
                    { is_user: false, name: 'Narrator', mes: 'The healer is bleeding badly, the escape grate is lowering, and the burial sword glints beyond the altar.' },
                ],
            });
            setComponent('tracker', 'playerCharacter', { name: 'Aldric', bio: 'A sworn knight.' }, c.chatId);
            setComponent('tracker', 'currentMemo', '[CHARACTER]\nAldric: 18/24 HP\nStatus: Healthy\n[/CHARACTER]', c.chatId);
            configureSpectator({
                database: state.database,
                repository: state,
                chatId: c.chatId,
                preset,
                objective: 'Recover the burial sword and escape alive.',
                orders: 'Recover the burial sword. Avoid losing the healer.',
            });
            const rev = revisions(c.chatId);
            const started = controlSpectator({
                database: state.database,
                repository: state,
                chats,
                chatId: c.chatId,
                action: 'step',
                controllerId: `tab-${preset}`,
                expectedChatRevision: rev.expectedChatRevision,
                loadToken: rev.loadToken,
            });
            const mock = mockProvider({ pilotReply: 'I weigh the risks and move toward the altar.' });
            const coord = makeCoordinator(mock.provider);
            const decided = requestPilotDecision({
                database: state.database,
                repository: state,
                coordinator: coord,
                chats,
                chatId: c.chatId,
                controllerId: `tab-${preset}`,
                authorityEpoch: started.session.authorityEpoch,
                expectedSessionRevision: started.session.revision,
                expectedOrdersRevision: started.session.ordersRevision,
                profileId: profile.id,
                expectedProfileRevision: profile.revision,
                mutationId: `decide-${preset}`,
                ...rev,
            });
            await coord.waitForIdle();
            commitPilotTurn({
                database: state.database,
                repository: state,
                chats,
                chatId: c.chatId,
                controllerId: `tab-${preset}`,
                authorityEpoch: started.session.authorityEpoch,
                pilotRunId: decided.pilotRunId,
                loadToken: rev.loadToken,
                profileId: profile.id,
            });
            await coord.waitForIdle();
            return {
                pilotSystem: mock.calls.find(call => call.purpose === 'Spectator Pilot').messages[0].content,
                narratorMessages: mock.calls.find(call => call.purpose === 'narrator').messages,
            };
        };

        const roleplay = await scenarioSeed('roleplay');
        const competitive = await scenarioSeed('competitive');
        expect(roleplay.pilotSystem).toContain(DEFAULT_SPECTATOR_ROLEPLAY_PROMPT);
        expect(competitive.pilotSystem).toContain(DEFAULT_SPECTATOR_COMPETITIVE_PROMPT);
        expect(roleplay.pilotSystem).not.toBe(competitive.pilotSystem);
        expect(roleplay.narratorMessages).toEqual(competitive.narratorMessages);
    });

    test('excludes hidden Pilot context and rejects a map edit after the decision freezes', async () => {
        setComponent('campaign-config', 'worldInstructions', {
            campaign: 'AUTHOR_SECRET_CAMPAIGN_NOTE: The bishop is the traitor.',
        });
        const map = serializeDungeonMapDocument({
            version: 3,
            site: 'Cathedral of Ash',
            areas: [
                {
                    id: 'nave',
                    name: 'Nave',
                    knowledge: 'VISITED',
                    geometry: ['Charred wooden pews.'],
                    connections: [
                        { to: 'secret_tunnel', state: 'CLOSED', detail: '[PRIVATE] Hidden exit behind the third pew.' },
                        { to: 'vestry', state: 'OPEN', detail: 'An arched oak door.' },
                    ],
                },
                {
                    id: 'secret_tunnel',
                    name: 'Secret Escape Tunnel',
                    knowledge: 'UNREVEALED',
                    geometry: ['Slick stone stairs leading outside.'],
                    connections: [],
                },
                {
                    id: 'vestry',
                    name: 'Vestry',
                    knowledge: 'DISCOVERED',
                    geometry: ['Smells of incense.'],
                    connections: [],
                },
            ],
            assets: [
                {
                    id: 'hidden-switch',
                    kind: 'OBJECT',
                    name: 'Concealed Brass Lever',
                    location: 'nave',
                    state: 'IDLE',
                    knowledge: 'UNREVEALED',
                    detail: 'Opens the secret escape tunnel.',
                },
            ],
        });
        const mapEntryId = lore.commitEntries({
            scopeId: chat.chatId,
            mutationId: 'add-map',
            operations: [
                { op: 'create', book: 'Places', category: 'LOC', label: 'Cathedral of Ash', content: 'GM_HIDDEN_SITE_SECRET', keys: ['Cathedral'], map: { document: JSON.parse(map) } },
                { op: 'create', book: 'People', category: 'NPC', label: 'Bishop', content: 'INACTIVE_LORE_SECRET', keys: ['Bishop'] },
            ],
        }).created[0].id;
        // Place the committed location inside the mapped Nave.
        const msgId = chats.getChat(chat.chatId).messages[0].message_id;
        const variantId = chats.listMessageVariants({ chatId: chat.chatId, messageId: msgId }).selectedVariantId;
        writeMessageOccupancy(state.database, {
            chatId: chat.chatId,
            messageId: msgId,
            variantId,
            occupancy: {
                version: 1,
                kind: 'mapped',
                siteId: mapEntryId,
                areaId: 'nave',
                breadcrumbSnapshot: ['Cathedral of Ash', 'Nave'],
                locationText: 'Cathedral of Ash, Nave',
            },
        });

        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'step',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I search the charred pews.' });
        const coord = makeCoordinator(mock.provider);
        const decided = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            expectedSessionRevision: started.session.revision,
            expectedOrdersRevision: started.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-hidden',
            ...rev,
        });
        await coord.waitForIdle();

        const userPrompt = mock.calls.find(c => c.purpose === 'Spectator Pilot').messages[1].content;
        expect(userPrompt).toContain('Charred wooden pews.');
        expect(userPrompt).toContain('Nave -> Vestry [OPEN]');
        for (const secret of [
            'AUTHOR_SECRET_CAMPAIGN_NOTE',
            'GM_HIDDEN_SITE_SECRET',
            'INACTIVE_LORE_SECRET',
            'Secret Escape Tunnel',
            'Hidden exit behind the third pew',
            'Nave -> Unexplored',
            'Concealed Brass Lever',
            'Opens the secret escape tunnel',
        ]) {
            expect(userPrompt).not.toContain(secret);
        }

        const editedMap = structuredClone(lore.getMap(mapEntryId).document);
        editedMap.areas.find(area => area.id === 'nave').geometry.push('Fresh map edit after Pilot.');
        lore.commitEntries({ scopeId: chat.chatId, mutationId: 'map-edit-after-pilot', operations: [
            { op: 'setMap', id: mapEntryId, document: editedMap },
        ] });
        expect(chats.getChat(chat.chatId).revision).toBe(rev.expectedChatRevision);
        expect(() => commitPilotTurn({
            database: state.database, repository: state, chats,
            chatId: chat.chatId, controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            pilotRunId: decided.pilotRunId, loadToken: rev.loadToken, profileId: profile.id,
        })).toThrow(expect.objectContaining({
            code: 'SPECTATOR_STALE_DECISION', status: 409,
            details: expect.objectContaining({ reason: 'context-revision', fields: ['spectatorContextChecksum'] }),
        }));
        expect(chats.getChat(chat.chatId).messages).toHaveLength(1);
    });

    test('pause during slow pilot discards late decision; pause during accepted Narrator turn settles exactly once', async () => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'Late move that must be rejected.' });
        const coord = makeCoordinator(mock.provider);
        const decided = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            expectedSessionRevision: started.session.revision,
            expectedOrdersRevision: started.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-slow',
            ...rev,
        });
        await coord.waitForIdle();

        // Pause BEFORE commitPilotTurn runs.
        const paused = controlSpectator({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            action: 'pause',
            controllerId: 'tab-a',
            expectedSessionRevision: decided.session.revision,
        });
        expect(paused.session.status).toBe('paused');
        expect(() => commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            pilotRunId: decided.pilotRunId,
            loadToken: rev.loadToken,
            profileId: profile.id,
        })).toThrow(expect.objectContaining({ code: 'SPECTATOR_STALE_DECISION' }));
        expect(chats.getChat(chat.chatId).messages).toHaveLength(1);

        // Now accept a turn, pause mid-Narrator turn, verify it enters 'stopping' then settles once to 'paused'.
        const rev2 = revisions();
        const resumed = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev2.expectedChatRevision,
            loadToken: rev2.loadToken,
        });
        const decided2 = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: resumed.session.authorityEpoch,
            expectedSessionRevision: resumed.session.revision,
            expectedOrdersRevision: resumed.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-accepted',
            ...rev2,
        });
        await coord.waitForIdle();

        const committed = commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: resumed.session.authorityEpoch,
            pilotRunId: decided2.pilotRunId,
            loadToken: rev2.loadToken,
            profileId: profile.id,
        });
        expect(committed.committed).toBe(true);

        // Idempotent duplicate commit retry returns the same run without duplicating messages.
        const duplicate = commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: resumed.session.authorityEpoch,
            pilotRunId: decided2.pilotRunId,
            loadToken: rev2.loadToken,
            profileId: profile.id,
        });
        expect(duplicate.reused).toBe(true);
        expect(duplicate.generation.runId).toBe(committed.generation.runId);

        const stopping = controlSpectator({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            action: 'pause',
            controllerId: 'tab-a',
            expectedSessionRevision: committed.session.revision,
        });
        expect(stopping.session.status).toBe('stopping');
        expect(stopping.session.pendingStopTarget).toBe('paused');

        await coord.waitForIdle();
        const settled = getSpectatorStatus({ database: state.database, repository: state, chatId: chat.chatId, controllerId: 'tab-a' });
        expect(settled.session.status).toBe('paused');
        expect(settled.session.turnsCompleted).toBe(1);
        expect(chats.getChat(chat.chatId).messages).toHaveLength(3);
    });

    test('editing orders rejects stale pilot decisions', async () => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'step',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I rush the altar.' });
        const coord = makeCoordinator(mock.provider);
        const decided = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            expectedSessionRevision: started.session.revision,
            expectedOrdersRevision: started.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-orders',
            ...rev,
        });
        await coord.waitForIdle();

        const edited = configureSpectator({
            database: state.database,
            repository: state,
            coordinator: coord,
            chatId: chat.chatId,
            orders: 'Retreat if the healer coughs blood.',
            expectedSessionRevision: decided.session.revision,
        });
        expect(edited.session.ordersRevision).toBe(started.session.ordersRevision + 1);
        expect(() => commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            pilotRunId: decided.pilotRunId,
            loadToken: rev.loadToken,
            profileId: profile.id,
        })).toThrow(expect.objectContaining({ code: 'SPECTATOR_STALE_DECISION' }));
    });

    test('duplicate tab conflict and disconnect isolation', () => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        expect(() => controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-b',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        })).toThrow(expect.objectContaining({ code: 'SPECTATOR_AUTHORITY_CONFLICT' }));

        // Disconnect from non-owning tab B must NOT pause tab A.
        const afterB = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'disconnect',
            controllerId: 'tab-b',
        });
        expect(afterB.session.status).toBe('running');

        // Disconnect from owning tab A pauses it cleanly.
        const afterA = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'disconnect',
            controllerId: 'tab-a',
        });
        expect(afterA.session.status).toBe('paused');
        expect(afterA.session.authorityEpoch).toBeGreaterThan(started.session.authorityEpoch);
    });

    test('step once, take over, speak manually, and hand back — pilot sees human intervention', async () => {
        const rev1 = revisions();
        const stepped = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'step',
            controllerId: 'tab-a',
            expectedChatRevision: rev1.expectedChatRevision,
            loadToken: rev1.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I listen at the cathedral door.', narratorReply: 'You hear faint chanting.' });
        const coord = makeCoordinator(mock.provider);
        const decided1 = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: stepped.session.authorityEpoch,
            expectedSessionRevision: stepped.session.revision,
            expectedOrdersRevision: stepped.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'step-1',
            ...rev1,
        });
        await coord.waitForIdle();
        commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: stepped.session.authorityEpoch,
            pilotRunId: decided1.pilotRunId,
            loadToken: rev1.loadToken,
            profileId: profile.id,
        });
        await coord.waitForIdle();

        const afterStep = getSpectatorStatus({ database: state.database, repository: state, chatId: chat.chatId, controllerId: 'tab-a' });
        expect(afterStep.session.status).toBe('paused');

        const tookOver = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'takeover',
            controllerId: 'tab-a',
            expectedSessionRevision: afterStep.session.revision,
        });
        expect(tookOver.session.status).toBe('inactive');

        // Human speaks manually.
        const revManual = revisions();
        chats.queueGeneration({
            chatId: chat.chatId,
            expectedRevision: revManual.expectedChatRevision,
            loadToken: revManual.loadToken,
            mutationId: 'manual-turn',
            profileId: profile.id,
            userMessage: { name: 'Aldric', is_user: true, mes: 'Wait—I toss a silver coin into the nave.' },
        });
        await coord.waitForIdle();

        // Hand seat back to pilot.
        const revBack = revisions();
        const resumed = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'step',
            controllerId: 'tab-a',
            expectedChatRevision: revBack.expectedChatRevision,
            loadToken: revBack.loadToken,
        });
        const mockBack = mockProvider({ pilotReply: 'I watch where the coin rolls.' });
        const coordBack = makeCoordinator(mockBack.provider);
        requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coordBack,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: resumed.session.authorityEpoch,
            expectedSessionRevision: resumed.session.revision,
            expectedOrdersRevision: resumed.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'hand-back-decide',
            ...revBack,
        });
        await coordBack.waitForIdle();
        const promptBack = mockBack.calls.find(c => c.purpose === 'Spectator Pilot').messages[1].content;
        expect(promptBack).toContain('I toss a silver coin into the nave.');
    });

    test('distinguishes empty pilot failure, earned defeat, and loop stop cleanly', async () => {
        // 1. Empty pilot output -> broken-turn
        const rev1 = revisions();
        const s1 = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev1.expectedChatRevision,
            loadToken: rev1.loadToken,
        });
        const emptyCoord = makeCoordinator(mockProvider({ pilotReply: '' }).provider);
        requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: emptyCoord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: s1.session.authorityEpoch,
            expectedSessionRevision: s1.session.revision,
            expectedOrdersRevision: s1.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'empty-pilot',
            ...rev1,
        });
        await emptyCoord.waitForIdle();
        const stoppedEmpty = getSpectatorStatus({ database: state.database, repository: state, chatId: chat.chatId, controllerId: 'tab-a' });
        expect(stoppedEmpty.session.status).toBe('stopped');
        expect(stoppedEmpty.session.stopReason.category).toBe('broken-turn');

        // 2. Earned defeat -> earned-defeat
        setComponent('tracker', 'currentMemo', '[CHARACTER]\nAldric: 0/24 HP\nStatus: Unconscious\n[/CHARACTER]');
        const rev2 = revisions();
        const s2 = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'step',
            controllerId: 'tab-a',
            expectedChatRevision: rev2.expectedChatRevision,
            loadToken: rev2.loadToken,
        });
        const defeatCoord = makeCoordinator(mockProvider({ pilotReply: 'I gasp in the ash.' }).provider);
        const d2 = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: defeatCoord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: s2.session.authorityEpoch,
            expectedSessionRevision: s2.session.revision,
            expectedOrdersRevision: s2.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'defeat-pilot',
            ...rev2,
        });
        await defeatCoord.waitForIdle();
        commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: s2.session.authorityEpoch,
            pilotRunId: d2.pilotRunId,
            loadToken: rev2.loadToken,
            profileId: profile.id,
        });
        await defeatCoord.waitForIdle();
        const stoppedDefeat = getSpectatorStatus({ database: state.database, repository: state, chatId: chat.chatId, controllerId: 'tab-a' });
        expect(stoppedDefeat.session.status).toBe('stopped');
        expect(stoppedDefeat.session.stopReason.category).toBe('earned-defeat');
    });

    test('branching isolates spectator briefing and clears live control on the branch', () => {
        configureSpectator({
            database: state.database,
            repository: state,
            chatId: chat.chatId,
            preset: 'competitive',
            objective: 'Claim the burial sword.',
            orders: 'Stay quiet.',
        });
        const live = chats.getChat(chat.chatId);
        const branch = chats.branchChat({
            sourceChatId: chat.chatId,
            throughMessageId: live.messages[0].message_id,
            targetChatId: crypto.randomUUID(),
            name: 'What-if branch',
            expectedRevision: live.revision,
            loadToken: live.loadToken,
            mutationId: 'branch-spectator',
        });
        const branchStatus = getSpectatorStatus({ database: state.database, repository: state, chatId: branch.chatId, controllerId: 'tab-a' });
        expect(branchStatus.session.status).toBe('paused');
        expect(branchStatus.session.preset).toBe('competitive');
        expect(branchStatus.session.objective).toBe('Claim the burial sword.');
        expect(branchStatus.session.orders).toBe('Stay quiet.');
        expect(branchStatus.session.controllerId).toBeNull();
        expect(branchStatus.session.authorityEpoch).toBe(1);
    });

    test('chat metadata mutation during pilot decision throws SPECTATOR_STALE_DECISION chat-revision, clears pending run, and allows re-decide', async () => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I advance carefully.' });
        const coord = makeCoordinator(mock.provider);
        const decided = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            expectedSessionRevision: started.session.revision,
            expectedOrdersRevision: started.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-before-meta-patch',
            ...rev,
        });
        await coord.waitForIdle();

        // Simulate a concurrent client metadata save advancing chats.revision.
        chats.commitChat({
            chatId: chat.chatId,
            expectedRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
            mutationId: 'bg-meta-patch',
            operations: [{ type: 'metadata.patch', patch: { bgTimestamp: 12345 } }],
        });

        let caught;
        try {
            commitPilotTurn({
                database: state.database,
                repository: state,
                chats,
                chatId: chat.chatId,
                controllerId: 'tab-a',
                authorityEpoch: started.session.authorityEpoch,
                pilotRunId: decided.pilotRunId,
                loadToken: chats.getChat(chat.chatId).loadToken,
                profileId: profile.id,
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).toMatchObject({
            code: 'SPECTATOR_STALE_DECISION',
            status: 409,
            details: { reason: 'chat-revision' },
        });

        const afterStale = getSpectatorStatus({
            database: state.database,
            repository: state,
            chatId: chat.chatId,
            controllerId: 'tab-a',
        });
        expect(afterStale.session.status).toBe('running');
        expect(afterStale.session.activePilotRunId).toBeNull();
        expect(afterStale.session.pendingSubmission).toBeNull();

        // Re-deciding and committing at the new chat revision succeeds cleanly.
        const rev2 = revisions();
        const decided2 = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: afterStale.session.authorityEpoch,
            expectedSessionRevision: afterStale.session.revision,
            expectedOrdersRevision: afterStale.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-after-meta-patch',
            ...rev2,
        });
        await coord.waitForIdle();

        const committed = commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: afterStale.session.authorityEpoch,
            pilotRunId: decided2.pilotRunId,
            loadToken: rev2.loadToken,
            profileId: profile.id,
        });
        expect(committed.committed).toBe(true);
        await coord.waitForIdle();
        expect(chats.getChat(chat.chatId).messages).toHaveLength(3);
    });

    test('tracker mutation after Pilot context freezes rejects the stale action without a chat revision change', async () => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database, repository: state, chats,
            chatId: chat.chatId, action: 'play', controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision, loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I advance carefully.' });
        const coord = makeCoordinator(mock.provider);
        const decided = requestPilotDecision({
            database: state.database, repository: state, coordinator: coord, chats,
            chatId: chat.chatId, controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            expectedSessionRevision: started.session.revision,
            expectedOrdersRevision: started.session.ordersRevision,
            profileId: profile.id, expectedProfileRevision: profile.revision,
            mutationId: 'decide-before-tracker-edit', ...rev,
        });
        await coord.waitForIdle();
        setComponent('tracker', 'currentMemo', '[COMBAT]\\nRound: 99\\n[/COMBAT]');
        expect(chats.getChat(chat.chatId).revision).toBe(rev.expectedChatRevision);

        expect(() => commitPilotTurn({
            database: state.database, repository: state, chats,
            chatId: chat.chatId, controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            pilotRunId: decided.pilotRunId,
            loadToken: rev.loadToken, profileId: profile.id,
        })).toThrow(expect.objectContaining({
            code: 'SPECTATOR_STALE_DECISION', status: 409,
            details: expect.objectContaining({ reason: 'context-revision' }),
        }));
        expect(chats.getChat(chat.chatId).messages).toHaveLength(1);
        expect(state.database.prepare('SELECT count(*) AS n FROM multihog_generation_runs WHERE chat_id = ?')
            .get(chat.chatId).n).toBe(0);

        const afterStale = getSpectatorStatus({
            database: state.database, repository: state, chatId: chat.chatId, controllerId: 'tab-a',
        });
        expect(afterStale.session).toMatchObject({ status: 'running', activePilotRunId: null, pendingSubmission: null });
        const rev2 = revisions();
        const decided2 = requestPilotDecision({
            database: state.database, repository: state, coordinator: coord, chats,
            chatId: chat.chatId, controllerId: 'tab-a',
            authorityEpoch: afterStale.session.authorityEpoch,
            expectedSessionRevision: afterStale.session.revision,
            expectedOrdersRevision: afterStale.session.ordersRevision,
            profileId: profile.id, expectedProfileRevision: profile.revision,
            mutationId: 'decide-after-tracker-edit', ...rev2,
        });
        await coord.waitForIdle();
        expect(commitPilotTurn({
            database: state.database, repository: state, chats,
            chatId: chat.chatId, controllerId: 'tab-a',
            authorityEpoch: afterStale.session.authorityEpoch,
            pilotRunId: decided2.pilotRunId, loadToken: rev2.loadToken, profileId: profile.id,
        }).committed).toBe(true);
        await coord.waitForIdle();
        expect(chats.getChat(chat.chatId).messages).toHaveLength(3);
    });

    test.each([
        ['pause', 'paused'],
        ['takeover', 'inactive'],
    ])('rolls back the whole turn when %s lands after validation but before queueing', async (action, expectedStatus) => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I enter the nave.' });
        const coord = makeCoordinator(mock.provider);
        const decided = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            expectedSessionRevision: started.session.revision,
            expectedOrdersRevision: started.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: `decide-pre-queue-${action}`,
            ...rev,
        });
        await coord.waitForIdle();

        const originalQueue = chats.queueGeneration;
        chats.queueGeneration = function queueWithAuthorityRace(options) {
            controlSpectator({
                database: state.database,
                repository: state,
                chats,
                chatId: chat.chatId,
                action,
                controllerId: 'tab-a',
            });
            return originalQueue.call(this, options);
        };
        let conflict;
        try {
            commitPilotTurn({
                database: state.database,
                repository: state,
                chats,
                chatId: chat.chatId,
                controllerId: 'tab-a',
                authorityEpoch: started.session.authorityEpoch,
                pilotRunId: decided.pilotRunId,
                loadToken: rev.loadToken,
                profileId: profile.id,
            });
        } catch (error) {
            conflict = error;
        } finally {
            chats.queueGeneration = originalQueue;
        }

        expect(conflict).toMatchObject({
            code: 'SPECTATOR_STALE_DECISION',
            status: 409,
            details: { reason: 'authority' },
        });
        expect(chats.getChat(chat.chatId).messages).toHaveLength(1);
        expect(state.database.prepare('SELECT id FROM multihog_generation_runs WHERE mutation_id = ?')
            .get(`spectator-turn:${decided.pilotRunId}`)).toBeUndefined();
        const settled = getSpectatorStatus({
            database: state.database,
            repository: state,
            chatId: chat.chatId,
            controllerId: 'tab-a',
        }).session;
        expect(settled).toMatchObject({
            status: expectedStatus,
            activePilotRunId: null,
            activeGenerationRunId: null,
            pendingSubmission: null,
            turnsCompleted: 0,
        });
    });

    test('recovers a durable generation when the spectator attachment acknowledgement is interrupted', async () => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I enter the nave.' });
        const coord = makeCoordinator(mock.provider);
        const decided = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            expectedSessionRevision: started.session.revision,
            expectedOrdersRevision: started.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-interrupted-attachment',
            ...rev,
        });
        await coord.waitForIdle();

        const originalAfterCommit = chats.testHooks.afterCommit;
        const afterCommit = jest.fn(originalAfterCommit);
        afterCommit.mockImplementationOnce(() => {
            throw new Error('injected post-queue acknowledgement failure');
        });
        chats.testHooks.afterCommit = afterCommit;
        let interruption;
        try {
            commitPilotTurn({
                database: state.database,
                repository: state,
                chats,
                chatId: chat.chatId,
                controllerId: 'tab-a',
                authorityEpoch: started.session.authorityEpoch,
                pilotRunId: decided.pilotRunId,
                loadToken: rev.loadToken,
                profileId: profile.id,
            });
        } catch (error) {
            interruption = error;
        } finally {
            chats.testHooks.afterCommit = originalAfterCommit;
        }
        expect(interruption?.message).toBe('injected post-queue acknowledgement failure');
        const durable = state.database.prepare('SELECT id, user_message_id FROM multihog_generation_runs WHERE mutation_id = ?')
            .get(`spectator-turn:${decided.pilotRunId}`);
        expect(durable).toBeTruthy();

        const recovered = getSpectatorStatus({
            database: state.database,
            repository: state,
            chatId: chat.chatId,
            controllerId: 'tab-a',
        });
        expect(recovered.session.activeGenerationRunId).toBe(durable.id);
        expect(recovered.session.activePilotRunId).toBeNull();
        expect(recovered.session.pendingSubmission).toBeNull();
        expect(recovered.session.turnsCompleted).toBe(1);

        const retry = commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            pilotRunId: decided.pilotRunId,
            loadToken: rev.loadToken,
            profileId: profile.id,
        });
        expect(retry).toMatchObject({ committed: true, reused: true, generation: { runId: durable.id } });
        await coord.waitForIdle();
        const settled = getSpectatorStatus({
            database: state.database,
            repository: state,
            chatId: chat.chatId,
            controllerId: 'tab-a',
        });
        expect(settled.session.turnsCompleted).toBe(1);
        expect(chats.getChat(chat.chatId).messages).toHaveLength(3);
    });

    test('reattaches a legacy orphaned generation by stable mutation identity', async () => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I enter the nave.' });
        const coord = makeCoordinator(mock.provider);
        const decided = requestPilotDecision({
            database: state.database,
            repository: state,
            coordinator: coord,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            expectedSessionRevision: started.session.revision,
            expectedOrdersRevision: started.session.ordersRevision,
            profileId: profile.id,
            expectedProfileRevision: profile.revision,
            mutationId: 'decide-legacy-orphan',
            ...rev,
        });
        await coord.waitForIdle();

        const originalQueue = chats.queueGeneration;
        chats.queueGeneration = function queueWithoutAttachment(options) {
            originalQueue.call(this, { ...options, onGenerationQueued: null });
            throw new Error('injected legacy acknowledgement loss');
        };
        let interruption;
        try {
            commitPilotTurn({
                database: state.database,
                repository: state,
                chats,
                chatId: chat.chatId,
                controllerId: 'tab-a',
                authorityEpoch: started.session.authorityEpoch,
                pilotRunId: decided.pilotRunId,
                loadToken: rev.loadToken,
                profileId: profile.id,
            });
        } catch (error) {
            interruption = error;
        } finally {
            chats.queueGeneration = originalQueue;
        }
        expect(interruption?.message).toBe('injected legacy acknowledgement loss');
        const durable = state.database.prepare('SELECT id, user_message_id FROM multihog_generation_runs WHERE mutation_id = ?')
            .get(`spectator-turn:${decided.pilotRunId}`);
        expect(durable).toBeTruthy();

        const recovered = getSpectatorStatus({
            database: state.database,
            repository: state,
            chatId: chat.chatId,
            controllerId: 'tab-a',
        }).session;
        expect(recovered).toMatchObject({
            activeGenerationRunId: durable.id,
            activePilotRunId: null,
            pendingSubmission: null,
            turnsCompleted: 1,
        });
        const retry = commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            pilotRunId: decided.pilotRunId,
            loadToken: rev.loadToken,
            profileId: profile.id,
        });
        expect(retry).toMatchObject({ committed: true, reused: true, generation: { runId: durable.id } });
        await coord.waitForIdle();
        expect(getSpectatorStatus({
            database: state.database,
            repository: state,
            chatId: chat.chatId,
            controllerId: 'tab-a',
        }).session.turnsCompleted).toBe(1);
        expect(chats.getChat(chat.chatId).messages).toHaveLength(3);
    });

    test('reattaches an orphaned Pilot utility run only when its authority and input revisions still match', async () => {
        const rev = revisions();
        const started = controlSpectator({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            action: 'play',
            controllerId: 'tab-a',
            expectedChatRevision: rev.expectedChatRevision,
            loadToken: rev.loadToken,
        });
        const mock = mockProvider({ pilotReply: 'I enter the nave.' });
        const coord = makeCoordinator(mock.provider);
        const originalQueue = state.queueUtilityRun;
        state.queueUtilityRun = function queueWithLostAttachment(options) {
            originalQueue.call(this, options);
            throw new Error('injected pilot attachment loss');
        };
        let interruption;
        let decided;
        try {
            decided = requestPilotDecision({
                database: state.database,
                repository: state,
                coordinator: coord,
                chats,
                chatId: chat.chatId,
                controllerId: 'tab-a',
                authorityEpoch: started.session.authorityEpoch,
                expectedSessionRevision: started.session.revision,
                expectedOrdersRevision: started.session.ordersRevision,
                profileId: profile.id,
                expectedProfileRevision: profile.revision,
                mutationId: 'decide-utility-orphan',
                ...rev,
            });
        } catch (error) {
            interruption = error;
        } finally {
            state.queueUtilityRun = originalQueue;
        }
        expect(interruption?.message).toBe('injected pilot attachment loss');
        expect(decided).toBeUndefined();
        const durable = state.database.prepare('SELECT id FROM multihog_utility_runs WHERE mutation_id = ?')
            .get('decide-utility-orphan');
        expect(durable).toBeTruthy();

        const recovered = getSpectatorStatus({
            database: state.database,
            repository: state,
            chatId: chat.chatId,
            controllerId: 'tab-a',
        }).session;
        expect(recovered.activePilotRunId).toBe(durable.id);
        expect(recovered.pendingSubmission).toMatchObject({ pilotRunId: durable.id });
        await coord.waitForIdle();
        const committed = commitPilotTurn({
            database: state.database,
            repository: state,
            chats,
            chatId: chat.chatId,
            controllerId: 'tab-a',
            authorityEpoch: started.session.authorityEpoch,
            pilotRunId: durable.id,
            loadToken: rev.loadToken,
            profileId: profile.id,
        });
        expect(committed.committed).toBe(true);
        await coord.waitForIdle();
        expect(chats.getChat(chat.chatId).messages).toHaveLength(3);
    });
});
