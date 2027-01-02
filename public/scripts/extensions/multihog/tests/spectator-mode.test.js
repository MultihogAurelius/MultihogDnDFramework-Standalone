import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    advancePilotRevealCursor,
    buildPilotRevealTarget,
    buildSpectatorPilotMessages,
    classifySpectatorStop,
    DEFAULT_SPECTATOR_COMPETITIVE_PROMPT,
    DEFAULT_SPECTATOR_ROLEPLAY_PROMPT,
    detectPilotDefeat,
    detectPilotLoop,
    sanitizePilotAction,
    pilotPreview,
    stripHiddenMarkup,
} from '../../../multihog/spectator-pilot.js';
import { beginSummaryCheck } from '../../../multihog/summaryception-work.js';
import { createSpectatorController } from '../../../multihog/spectator-controller.js';
import { holdPilotPage } from '../src/ui/story-mode.js';

describe('spectator-pilot shared logic', () => {
    it('strips hidden markup and keeps orders distinct from established facts', () => {
        expect(stripHiddenMarkup('Visible <think>secret</think> [MAP]hidden map[/MAP] <div hidden>author</div> [PRIVATE] trap DC 20')).toBe('Visible');
        const built = buildSpectatorPilotMessages({
            preset: 'roleplay',
            orders: 'Find a secret entrance.',
            character: { name: 'Aldric', bio: 'Sworn knight.' },
            memo: '[CHARACTER]\nAldric: 20/20 HP\n[/CHARACTER]',
            quests: [{ title: 'Burial Sword', status: 'active', summary: 'Recover the blade.' }],
            playerMap: 'Site: Cathedral\nArea: Nave [VISITED]',
            history: [
                { is_user: false, mes: 'The nave is quiet. <think>GM secret</think>' },
                { is_user: true, mes: 'I check the pews.' },
            ],
            choices: ['Inspect the altar', 'Leave'],
        });
        expect(built.system).toContain(DEFAULT_SPECTATOR_ROLEPLAY_PROMPT);
        expect(built.user).toContain('PRIVATE DIRECTION (ORDERS — NOT ESTABLISHED FACTS)');
        expect(built.user).toContain('do not establish facts about the world');
        expect(built.user).not.toContain('GM secret');
        expect(built.user).toContain('1. Inspect the altar');
    });

    it('uses competitive preset instructions when selected', () => {
        const built = buildSpectatorPilotMessages({
            preset: 'competitive',
            objective: 'Escape with the burial sword.',
            history: [{ is_user: false, mes: 'The grate is closing.' }],
        });
        expect(built.system).toContain(DEFAULT_SPECTATOR_COMPETITIVE_PROMPT);
        expect(built.user).toContain('## CAMPAIGN OBJECTIVE');
        expect(built.user).toContain('Escape with the burial sword.');
    });

    it('gives the bio to Roleplay but only the name and sheet to Competitive', () => {
        const character = { name: 'Cassian', bio: 'A hopeless romantic who believes the Cathedral owes him a romance.' };
        const memo = '[CHARACTER]\nCassian (Bard): 7/9 HP\nGear: lute, rapier\n[/CHARACTER]';
        const roleplay = buildSpectatorPilotMessages({ preset: 'roleplay', character, memo });
        const competitive = buildSpectatorPilotMessages({ preset: 'competitive', character, memo });
        // Roleplay receives the personality/backstory.
        expect(roleplay.user).toContain('hopeless romantic');
        expect(roleplay.user).toContain('Name: Cassian');
        // Competitive receives identity and mechanics, never the backstory.
        expect(competitive.user).toContain('Name: Cassian');
        expect(competitive.user).toContain('Cassian (Bard): 7/9 HP');
        expect(competitive.user).not.toContain('hopeless romantic');
        expect(competitive.user).not.toContain('owes him a romance');
    });

    it('sanitizes pilot actions and rejects empty or control-character outputs', () => {
        expect(sanitizePilotAction('<think>plan</think>Player: "I open the door."')).toEqual({
            ok: true,
            text: 'I open the door.',
        });
        expect(sanitizePilotAction('<think>only thoughts</think>').ok).toBe(false);
        expect(sanitizePilotAction('bad\u0000text').ok).toBe(false);
    });

    it('streams the aside first and never submits it as a move', () => {
        const response = '<think>secret</think>Thought: Not again.\nAction: I duck.';
        for (let i = 0; i <= response.indexOf('I duck'); i++) {
            const frame = pilotPreview(response.slice(0, i));
            expect(frame.text).toBe('');
            expect(frame.thought).not.toContain('secret');
        }
        expect(pilotPreview(response)).toEqual({ thought: 'Not again.', text: 'I duck.' });
        expect(sanitizePilotAction(response)).toEqual({ ok: true, thought: 'Not again.', text: 'I duck.' });
        for (const raw of ['Thought: Wait.', 'Thought: Wait. Action: I duck.', 'Thought: Wait.\nAction: I duck.\nThought: More.']) {
            expect(sanitizePilotAction(raw).ok).toBe(false);
        }
    });

    it('detects loops, defeat, voluntary retreat, and broken turns distinctly', () => {
        expect(detectPilotLoop(['I knock on the door.', 'I knock on the door.'], []).stuck).toBe(true);
        expect(detectPilotDefeat('[CHARACTER]\nAldric: 0/20 HP\nStatus: Unconscious\n[/CHARACTER]')).toBe(true);
        expect(classifySpectatorStop({ error: { code: 'FAIL', message: 'Boom' } }).category).toBe('broken-turn');
        expect(classifySpectatorStop({ memo: '[CHARACTER]\nAldric: 0/20 HP\n[/CHARACTER]' }).category).toBe('earned-defeat');
        expect(classifySpectatorStop({
            actionHistory: ['I head home and abandon the mission.', 'I rest safely.'],
            lastAction: 'I rest safely.',
            loop: { stuck: true, reason: 'repeated-action', detail: 'Repeated' },
        }).category).toBe('voluntary-retreat');
        expect(classifySpectatorStop({
            actionHistory: ['I pull the lever.', 'I pull the lever.'],
            lastAction: 'I pull the lever.',
            loop: { stuck: true, reason: 'repeated-action', detail: 'Repeated' },
        }).category).toBe('stuck-pilot');
    });
});

describe('spectator-controller lifecycle & scrollback', () => {
    function makeController(overrides = {}) {
        const session = {
            chatId: 'chat-1',
            revision: 2,
            status: 'paused',
            preset: 'roleplay',
            objective: '',
            orders: '',
            ordersRevision: 1,
            turnLimit: null,
            turnsCompleted: 0,
            delayMs: 0,
            controllerId: 'tab-1',
            ownsControl: true,
            controlledByOther: false,
            authorityEpoch: 1,
            activePilotRunId: null,
            activeGenerationRunId: null,
            phase: 'paused',
            stopReason: null,
        };
        const client = {
            getSpectatorStatus: vi.fn(async () => ({ session: { ...session }, character: { name: 'Aldric', hasPersona: true }, suggestedObjective: '' })),
            configureSpectator: vi.fn(async patch => ({ session: { ...session, ...patch, revision: session.revision + 1 } })),
            controlSpectator: vi.fn(async ({ action }) => {
                session.status = action === 'pause' || action === 'disconnect' ? 'paused' : action === 'takeover' ? 'inactive' : 'running';
                session.revision++;
                session.authorityEpoch++;
                return { session: { ...session } };
            }),
            requestSpectatorDecision: vi.fn(async () => ({ pilotRunId: 'pilot-1', session: { ...session, activePilotRunId: 'pilot-1' } })),
            commitSpectatorTurn: vi.fn(async () => ({ committed: false, session: { ...session, status: 'paused' } })),
            sendSpectatorDisconnectBeacon: vi.fn(),
        };
        const storage = new Map([['multihog_spectator_tab_id', 'tab-1']]);
        const view = {
            onChange: vi.fn(),
            scrollToBottom: vi.fn(),
            scrollToMessage: vi.fn(),
        };
        const controller = createSpectatorController({
            getIdentity: () => ({ state: 'loaded', chatId: 'chat-1', revision: 1, loadToken: 'tok' }),
            readState: () => ({ globalRevision: 1, campaignRevision: 1, trackerRevision: 1 }),
            resolvePilotProfile: async () => ({ id: 'prof-1', revision: 1 }),
            resolveTurnProfiles: async () => ({ profileId: 'prof-1', agentProfileIds: {} }),
            getJobsStatus: async () => ({ generationReady: true, failed: [] }),
            client,
            view,
            storage: {
                getItem: key => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, value),
            },
            pollMs: 5,
            ...overrides,
        });
        return { controller, client, view, session };
    }

    it('coalesces pushed Pilot previews and drops late updates after disconnect', async () => {
        const { controller, session, view } = makeController();
        const close = vi.fn();
        let receive, frame;
        vi.stubGlobal('EventSource', class {
            close = close;
            addEventListener(name, callback) {
                if (name === 'pilot:preview') receive = data => callback({ data: JSON.stringify(data) });
            }
        });
        vi.stubGlobal('requestAnimationFrame', vi.fn(callback => { frame = callback; return 1; }));
        try {
            Object.assign(session, { ownsControl: false, status: 'running', activePilotRunId: 'live', pilotStatus: 'running' });
            await controller.open('chat-1');
            view.onChange.mockClear();
            receive({ thought: 'One' });
            receive({ thought: 'One left.', text: 'I wait.' });
            expect(view.onChange).not.toHaveBeenCalled();
            frame();
            expect(view.onChange).toHaveBeenCalledTimes(1);
            expect(controller.getState().session).toMatchObject({ pilotStreamThought: 'One left.', pilotStreamText: 'I wait.' });
            controller.dispose();
            expect(close).toHaveBeenCalledOnce();
            receive({ thought: 'Stale' });
            expect(controller.getState().session.pilotStreamThought).toBe('One left.');
        } finally {
            controller.dispose();
            vi.unstubAllGlobals();
        }
    });

    it('pauses on reload when the same tab previously owned a running session', async () => {
        const { controller, client, session } = makeController();
        session.status = 'running';
        session.ownsControl = true;
        await controller.open('chat-1');
        expect(client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({
            chatId: 'chat-1',
            action: 'disconnect',
            controllerId: 'tab-1',
        }), expect.any(Object));
        expect(controller.getState().session.status).toBe('paused');
        expect(controller.getState().advanceMode).toBe('auto');
    });

    it('disconnects an owned running session when disposed without a pagehide event', async () => {
        const { controller, client } = makeController();
        await controller.open('chat-1');
        await controller.play();
        controller.dispose();
        expect(client.sendSpectatorDisconnectBeacon).toHaveBeenCalledOnce();
        expect(client.sendSpectatorDisconnectBeacon).toHaveBeenCalledWith({
            chatId: 'chat-1', action: 'disconnect', controllerId: 'tab-1',
        }, expect.any(Object));
    });

    it('does not duplicate the disconnect beacon when pagehide precedes disposal', async () => {
        const { controller, client } = makeController();
        await controller.open('chat-1');
        await controller.play();
        controller.handlePageHide();
        controller.dispose();
        expect(client.sendSpectatorDisconnectBeacon).toHaveBeenCalledOnce();
    });

    it('does not send a disconnect beacon when a paused controller is disposed', async () => {
        const { controller, client } = makeController();
        await controller.open('chat-1');
        controller.dispose();
        expect(client.sendSpectatorDisconnectBeacon).not.toHaveBeenCalled();
    });

    it('pauses auto-scroll when scrolled up and never submits turns from Follow live or First unseen', async () => {
        const { controller, client, view } = makeController();
        await controller.open('chat-1');
        expect(controller.isAutoScrollPaused()).toBe(false);
        controller.onUserScroll({ atBottom: false });
        expect(controller.isAutoScrollPaused()).toBe(true);
        controller.onNewMessage('msg-10');
        controller.onNewMessage('msg-11');
        expect(controller.getState().firstUnseenMessageId).toBe('msg-10');
        expect(controller.getState().unseenCount).toBe(2);

        controller.jumpToFirstUnseen();
        expect(view.scrollToMessage).toHaveBeenCalledWith('msg-10');
        expect(client.requestSpectatorDecision).not.toHaveBeenCalled();

        controller.followLive();
        expect(controller.isAutoScrollPaused()).toBe(false);
        expect(controller.getState().unseenCount).toBe(0);
        expect(view.scrollToBottom).toHaveBeenCalledTimes(1);
        expect(client.requestSpectatorDecision).not.toHaveBeenCalled();
    });

    it('defaults to Manual mode with nextAction and toggles cleanly between Manual and Auto', async () => {
        const { controller, client } = makeController();
        await controller.open('chat-1');
        expect(controller.getState().advanceMode).toBe('manual');

        await controller.setAdvanceMode('auto');
        expect(controller.getState().advanceMode).toBe('auto');
        expect(client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({
            action: 'play',
        }), expect.any(Object));

        await controller.setAdvanceMode('manual');
        expect(controller.getState().advanceMode).toBe('manual');
        expect(client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({
            action: 'pause',
        }), expect.any(Object));

        await controller.nextAction();
        expect(client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({
            action: 'step',
        }), expect.any(Object));
    });

    it('waits for same-chat summary saves before reading revisions for the next Pilot', async () => {
        const finish = beginSummaryCheck('chat-1');
        const other = beginSummaryCheck('chat-2');
        const flushState = vi.fn();
        const { controller, client } = makeController({ flushState });
        try {
            await controller.open('chat-1');
            await controller.play();
            await vi.waitFor(() => expect(client.getSpectatorStatus).toHaveBeenCalled());
            expect(flushState).not.toHaveBeenCalled();
            expect(client.requestSpectatorDecision).not.toHaveBeenCalled();
            finish();
            await vi.waitFor(() => expect(client.requestSpectatorDecision).toHaveBeenCalled());
        } finally {
            finish();
            other();
            await controller.pause();
        }
    });

    it('waits for a summary that arrives after decision but before Pilot commit', async () => {
        let finishSummary = null;
        let profilesResolved = null;
        const profilesReady = new Promise(resolve => { profilesResolved = resolve; });
        const { controller, client, session } = makeController({
            resolveTurnProfiles: async () => {
                profilesResolved();
                return { profileId: 'prof-1', agentProfileIds: {} };
            },
        });
        client.requestSpectatorDecision.mockImplementation(async () => {
            session.activePilotRunId = 'pilot-summary';
            session.pilotStatus = 'succeeded';
            session.revision++;
            finishSummary = beginSummaryCheck('chat-1');
            return { pilotRunId: 'pilot-summary', session: { ...session } };
        });
        client.commitSpectatorTurn.mockImplementation(async () => {
            session.activePilotRunId = null;
            session.status = 'paused';
            return { committed: false, session: { ...session } };
        });
        try {
            await controller.open('chat-1');
            await controller.play();
            await profilesReady;
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(client.commitSpectatorTurn).not.toHaveBeenCalled();
            finishSummary();
            await vi.waitFor(() => expect(client.commitSpectatorTurn).toHaveBeenCalledOnce());
        } finally {
            finishSummary?.();
            controller.dispose();
        }
    });

    it('refreshes state before deciding and recovers from transient REVISION_CONFLICT', async () => {
        const order = [];
        let trackerRevision = 1;
        const refreshState = vi.fn(async () => {
            order.push('refresh');
            trackerRevision++;
        });
        const { controller, client, session } = makeController({
            refreshState,
            readState: () => {
                order.push(`read:${trackerRevision}`);
                return { globalRevision: 1, campaignRevision: 1, trackerRevision };
            },
        });
        client.requestSpectatorDecision
            .mockImplementationOnce(async body => {
                order.push(`decide:${body.expectedTrackerRevision}`);
                throw Object.assign(new Error('Multihog component revision conflict.'), { code: 'REVISION_CONFLICT', status: 409 });
            })
            .mockImplementationOnce(async body => {
                order.push(`decide:${body.expectedTrackerRevision}`);
                session.activePilotRunId = 'pilot-2';
                session.pilotStatus = 'queued';
                session.revision++;
                return { pilotRunId: 'pilot-2', session: { ...session } };
            });

        await controller.open('chat-1');
        await controller.play();
        await vi.waitFor(() => expect(client.requestSpectatorDecision).toHaveBeenCalledTimes(2));
        expect(order.slice(0, 7)).toEqual(['refresh', 'read:2', 'decide:2', 'refresh', 'refresh', 'read:4', 'decide:4']);
        expect(controller.getState().errorMessage).toBe('');
        controller.dispose();
    });

    it('fails closed and pauses the server session when refreshState throws REVISION_CONFLICT or retries exhaust', async () => {
        const conflict = Object.assign(new Error('Overlapping local draft'), { code: 'REVISION_CONFLICT' });
        const { controller, client } = makeController({
            refreshState: vi.fn(async () => { throw conflict; }),
        });
        await controller.open('chat-1');
        await controller.play();
        await vi.waitFor(() => expect(controller.getState().errorMessage).toBe('Overlapping local draft'));
        expect(client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({ action: 'pause' }), expect.any(Object));
        expect(controller.getState().session.status).toBe('paused');
        controller.dispose();

        const exhausted = makeController({ refreshState: vi.fn(async () => {}) });
        exhausted.client.requestSpectatorDecision.mockRejectedValue(
            Object.assign(new Error('Multihog component revision conflict.'), { code: 'REVISION_CONFLICT', status: 409 }),
        );
        await exhausted.controller.open('chat-1');
        await exhausted.controller.play();
        await vi.waitFor(() => expect(exhausted.controller.getState().errorMessage).toContain('revision conflict'));
        expect(exhausted.client.requestSpectatorDecision).toHaveBeenCalledTimes(4);
        expect(exhausted.client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({ action: 'pause' }), expect.any(Object));
        expect(exhausted.controller.getState().session.status).toBe('paused');
        exhausted.controller.dispose();
    });

    it.each(['chat-revision', 'context-revision'])('recovers from transient %s SPECTATOR_STALE_DECISION on commit-turn by re-deciding', async reason => {
        let chatRevision = 1;
        let loadToken = 'tok-1';
        let decideCalls = 0;
        let commitCalls = 0;
        const { controller, client, session } = makeController({
            getIdentity: () => ({ state: 'loaded', chatId: 'chat-1', revision: chatRevision, loadToken }),
            refreshState: vi.fn(async () => {}),
            observeGeneration: vi.fn(async () => {}),
        });
        client.requestSpectatorDecision.mockImplementation(async body => {
            decideCalls++;
            const runId = `pilot-${decideCalls}`;
            session.activePilotRunId = runId;
            session.pilotStatus = 'succeeded';
            session.revision++;
            return { pilotRunId: runId, session: { ...session }, seenChatRevision: body.expectedChatRevision, seenToken: body.loadToken };
        });
        client.commitSpectatorTurn.mockImplementation(async () => {
            commitCalls++;
            if (commitCalls === 1) {
                chatRevision = 2;
                loadToken = 'tok-2';
                session.activePilotRunId = null;
                session.pilotStatus = null;
                session.revision++;
                throw Object.assign(
                    new Error('This pilot decision is stale and was discarded because control, orders, or the chat changed.'),
                    { code: 'SPECTATOR_STALE_DECISION', status: 409, details: { reason } },
                );
            }
            session.activePilotRunId = null;
            session.activeGenerationRunId = 'gen-2';
            session.revision++;
            return { committed: true, generation: { runId: 'gen-2' }, session: { ...session } };
        });
        client.getSpectatorStatus.mockImplementation(async () => {
            if (session.activeGenerationRunId === 'gen-2') {
                session.activeGenerationRunId = null;
                session.status = 'paused';
                session.revision++;
            }
            return { session: { ...session }, character: { name: 'Aldric', hasPersona: true }, suggestedObjective: '' };
        });

        await controller.open('chat-1');
        await controller.play();
        await vi.waitFor(() => expect(commitCalls).toBe(2));
        expect(decideCalls).toBe(2);
        expect(client.requestSpectatorDecision).toHaveBeenNthCalledWith(1, expect.objectContaining({
            expectedChatRevision: 1,
            loadToken: 'tok-1',
        }), expect.any(Object));
        expect(client.requestSpectatorDecision).toHaveBeenNthCalledWith(2, expect.objectContaining({
            expectedChatRevision: 2,
            loadToken: 'tok-2',
        }), expect.any(Object));
        expect(controller.getState().errorMessage).toBe('');
        controller.dispose();
    });

    it.each(['chat-revision', 'context-revision'])('fails closed and pauses with refreshed session revision when %s stale commit retries exhaust', async reason => {
        const { controller, client, session } = makeController({
            refreshState: vi.fn(async () => {}),
        });
        let decideCalls = 0;
        client.requestSpectatorDecision.mockImplementation(async () => {
            decideCalls++;
            session.activePilotRunId = `pilot-${decideCalls}`;
            session.pilotStatus = 'succeeded';
            session.revision++;
            return { pilotRunId: session.activePilotRunId, session: { ...session } };
        });
        client.commitSpectatorTurn.mockImplementation(async () => {
            session.activePilotRunId = null;
            session.pilotStatus = null;
            session.revision += 2;
            throw Object.assign(
                new Error('This pilot decision is stale and was discarded because control, orders, or the chat changed.'),
                { code: 'SPECTATOR_STALE_DECISION', status: 409, details: { reason } },
            );
        });

        await controller.open('chat-1');
        await controller.play();
        await vi.waitFor(() => expect(client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({
            action: 'pause',
            expectedSessionRevision: session.revision - 1,
        }), expect.any(Object)));
        expect(client.commitSpectatorTurn).toHaveBeenCalledTimes(4);
        expect(controller.getState().errorMessage).toContain('stale');
        expect(controller.getState().session.status).toBe('paused');
        controller.dispose();
    });

    it('exits silently without pausing when SPECTATOR_STALE_DECISION reflects a server-side pause', async () => {
        const { controller, client, session } = makeController({
            refreshState: vi.fn(async () => {}),
        });
        client.requestSpectatorDecision.mockImplementation(async () => {
            session.activePilotRunId = 'pilot-1';
            session.pilotStatus = 'succeeded';
            session.revision++;
            return { pilotRunId: 'pilot-1', session: { ...session } };
        });
        client.commitSpectatorTurn.mockImplementation(async () => {
            session.activePilotRunId = null;
            session.pilotStatus = null;
            session.status = 'paused';
            session.revision++;
            throw Object.assign(
                new Error('This pilot decision is stale and was discarded because control, orders, or the chat changed.'),
                { code: 'SPECTATOR_STALE_DECISION', status: 409, details: { reason: 'authority' } },
            );
        });

        await controller.open('chat-1');
        await controller.play();
        await vi.waitFor(() => expect(client.commitSpectatorTurn).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(controller.getState().session.status).toBe('paused'));
        expect(controller.getState().errorMessage).toBe('');
        expect(client.controlSpectator).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'pause' }), expect.any(Object));
        controller.dispose();
    });

    it('pauses instead of spinning on a malformed Pilot decision response', async () => {
        const { controller, client } = makeController();
        client.requestSpectatorDecision.mockResolvedValue({});
        await controller.open('chat-1');
        await controller.play();
        await vi.waitFor(() => expect(controller.getState().errorMessage).toContain('invalid response'));
        expect(client.requestSpectatorDecision).toHaveBeenCalledTimes(1);
        expect(client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({ action: 'pause' }), expect.any(Object));
        expect(controller.getState().session.status).toBe('paused');
        controller.dispose();
    });

    it('keeps settle polling alive after a transient status failure', async () => {
        const { controller, client, session } = makeController();
        session.status = 'stopping';
        session.activeGenerationRunId = 'gen-1';
        let statusCalls = 0;
        client.getSpectatorStatus.mockImplementation(async () => {
            statusCalls++;
            if (statusCalls === 2) throw new Error('temporary status transport failure');
            if (statusCalls >= 3) {
                session.activeGenerationRunId = null;
                session.status = 'paused';
                session.revision++;
            }
            return { session: { ...session }, character: { name: 'Aldric', hasPersona: true }, suggestedObjective: '' };
        });
        await controller.open('chat-1');
        await vi.waitFor(() => expect(statusCalls).toBeGreaterThanOrEqual(3));
        expect(controller.getState().session.status).toBe('paused');
        expect(controller.getState().errorMessage).toBe('');
        controller.dispose();
    });

    it('fails closed when the jobs barrier cannot be read', async () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'unavailable' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
        }));
        vi.stubGlobal('fetch', fetchMock);
        const { controller, client } = makeController({
            getJobsStatus: undefined,
            getViewSignal: () => new AbortController().signal,
        });
        try {
            await controller.open('chat-1');
            await controller.play();
            await vi.waitFor(() => expect(controller.getState().errorMessage).toContain('turn barrier'));
            expect(client.requestSpectatorDecision).not.toHaveBeenCalled();
            expect(client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({ action: 'pause' }), expect.any(Object));
            expect(controller.getState().session.status).toBe('paused');
        } finally {
            controller.dispose();
            vi.unstubAllGlobals();
        }
    });

    it('waits for loading chat before committing and pauses server session if chat is unloaded', async () => {
        let identity = { state: 'loaded', chatId: 'chat-1', revision: 1, loadToken: 'tok-initial' };
        const waitLoadedChat = vi.fn(async () => {
            identity = { state: 'loaded', chatId: 'chat-1', revision: 1, loadToken: 'tok-ready' };
            return identity;
        });
        const loading = makeController({
            getIdentity: () => identity,
            waitLoadedChat,
            resolveTurnProfiles: async () => {
                identity = { state: 'loading', chatId: 'chat-1', revision: 0, loadToken: '' };
                return { profileId: 'prof-1', agentProfileIds: {} };
            },
        });
        loading.client.requestSpectatorDecision.mockImplementation(async () => {
            loading.session.activePilotRunId = 'pilot-1';
            loading.session.pilotStatus = 'succeeded';
            loading.session.revision++;
            return { pilotRunId: 'pilot-1', session: { ...loading.session } };
        });
        await loading.controller.open('chat-1');
        await loading.controller.play();
        await vi.waitFor(() => expect(loading.client.commitSpectatorTurn).toHaveBeenCalledWith(expect.objectContaining({
            loadToken: 'tok-ready',
        }), expect.any(Object)));
        expect(waitLoadedChat).toHaveBeenCalledWith('chat-1');
        loading.controller.dispose();

        // Unloaded before commit pauses cleanly instead of stalling.
        let commitReady = false;
        const unloadedCommit = makeController({
            getIdentity: () => (commitReady
                ? { state: 'unloaded', chatId: '', revision: 0, loadToken: '' }
                : { state: 'loaded', chatId: 'chat-1', revision: 1, loadToken: 'tok' }),
            resolveTurnProfiles: async () => {
                commitReady = true;
                return { profileId: 'prof-1', agentProfileIds: {} };
            },
        });
        unloadedCommit.client.requestSpectatorDecision.mockImplementation(async () => {
            unloadedCommit.session.activePilotRunId = 'pilot-1';
            unloadedCommit.session.pilotStatus = 'succeeded';
            unloadedCommit.session.revision++;
            return { pilotRunId: 'pilot-1', session: { ...unloadedCommit.session } };
        });
        await unloadedCommit.controller.open('chat-1');
        await unloadedCommit.controller.play();
        await vi.waitFor(() => expect(unloadedCommit.controller.getState().session.status).toBe('paused'));
        expect(unloadedCommit.controller.getState().errorMessage).toContain('loaded before submitting');
        expect(unloadedCommit.client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({ action: 'pause' }), expect.any(Object));
        unloadedCommit.controller.dispose();

        // Unloaded before decide pauses cleanly instead of stalling.
        let decideReady = false;
        const unloadedDecide = makeController({
            getIdentity: () => (decideReady
                ? { state: 'unloaded', chatId: '', revision: 0, loadToken: '' }
                : { state: 'loaded', chatId: 'chat-1', revision: 1, loadToken: 'tok' }),
            refreshState: async () => { decideReady = true; },
        });
        await unloadedDecide.controller.open('chat-1');
        await unloadedDecide.controller.play();
        await vi.waitFor(() => expect(unloadedDecide.controller.getState().session.status).toBe('paused'));
        expect(unloadedDecide.controller.getState().errorMessage).toContain('loaded before requesting');
        expect(unloadedDecide.client.controlSpectator).toHaveBeenCalledWith(expect.objectContaining({ action: 'pause' }), expect.any(Object));
        unloadedDecide.controller.dispose();
    });

    it('holds earned defeat and Auto progression until combat slice gating and smooth streaming both finish', async () => {
        let combatPending = false;
        let smoothPending = false;
        const listeners = new Map();
        const fakeDoc = {
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type).add(fn);
            },
            removeEventListener(type, fn) {
                listeners.get(type)?.delete(fn);
            },
            dispatch(type) {
                for (const fn of [...(listeners.get(type) || [])]) fn();
            },
        };

        // 1. Earned defeat during Manual combat slice gating + smooth streaming:
        //    waitingSmoothStream engages before the stopped status emits, and pausing mid-reveal preserves stopped.
        const emittedWhileHeld = [];
        const defeat = makeController({
            doc: fakeDoc,
            isSmoothStreaming: () => smoothPending,
            isCombatRevealPending: chatId => chatId === 'chat-1' && combatPending,
        });
        defeat.view.onChange.mockImplementation(state => {
            if (state.session?.status === 'stopped') {
                emittedWhileHeld.push({
                    waitingSmoothStream: state.waitingSmoothStream,
                    revealAutoActive: state.revealAutoActive,
                    category: state.session.stopReason?.category,
                });
            }
        });
        defeat.client.requestSpectatorDecision.mockImplementationOnce(async () => {
            defeat.session.activePilotRunId = 'pilot-defeat';
            defeat.session.pilotStatus = 'succeeded';
            defeat.session.revision++;
            return { pilotRunId: 'pilot-defeat', session: { ...defeat.session } };
        });
        defeat.client.commitSpectatorTurn.mockImplementationOnce(async () => {
            combatPending = true;
            smoothPending = true;
            defeat.session.activePilotRunId = null;
            defeat.session.pilotStatus = null;
            defeat.session.activeGenerationRunId = 'gen-defeat';
            defeat.session.turnsCompleted = 7;
            defeat.session.revision++;
            return { committed: true, generation: { runId: 'gen-defeat' }, session: { ...defeat.session } };
        });
        let genPolls = 0;
        defeat.client.getSpectatorStatus.mockImplementation(async () => {
            if (defeat.session.activeGenerationRunId === 'gen-defeat') {
                genPolls++;
                if (genPolls >= 2) {
                    defeat.session.activeGenerationRunId = null;
                    defeat.session.status = 'stopped';
                    defeat.session.phase = 'stopped';
                    defeat.session.stopReason = {
                        category: 'earned-defeat',
                        code: 'PLAYER_DEFEATED',
                        message: 'The character was defeated in play.',
                    };
                    defeat.session.revision++;
                }
            }
            return { session: { ...defeat.session }, character: { name: 'Lysandra', hasPersona: true }, suggestedObjective: '' };
        });

        await defeat.controller.open('chat-1');
        await defeat.controller.play();
        await vi.waitFor(() => expect(defeat.controller.getState().session.status).toBe('stopped'));
        // Zero-frame spoiler guard: the very first stopped emission is already held behind waitingSmoothStream.
        expect(emittedWhileHeld[0]).toEqual({
            waitingSmoothStream: true,
            revealAutoActive: true,
            category: 'earned-defeat',
        });

        // Clicking Pause mid-reveal clears revealAutoActive without overwriting SQLite's stopped status.
        defeat.client.controlSpectator.mockClear();
        await defeat.controller.pause();
        expect(defeat.client.controlSpectator).not.toHaveBeenCalled();
        expect(defeat.controller.getState().waitingSmoothStream).toBe(true);
        expect(defeat.controller.getState().revealAutoActive).toBe(false);
        expect(defeat.controller.getState().session.status).toBe('stopped');

        // Releasing combat slices while final smooth streaming is still active keeps waitingSmoothStream true.
        combatPending = false;
        fakeDoc.dispatch('rt_combat_reveal_sync');
        expect(defeat.controller.getState().waitingSmoothStream).toBe(true);

        // Once smooth streaming finishes, waitingSmoothStream clears and exposes the earned defeat.
        smoothPending = false;
        fakeDoc.dispatch('rt_smooth_streaming_sync');
        expect(defeat.controller.getState().waitingSmoothStream).toBe(false);
        expect(defeat.controller.getState().session.stopReason.category).toBe('earned-defeat');
        defeat.controller.dispose();

        // 2. Auto survival waits for Next Actor combat slice gating before requesting Turn 2's decision.
        combatPending = false;
        smoothPending = false;
        const survive = makeController({
            doc: fakeDoc,
            isSmoothStreaming: () => smoothPending,
            isCombatRevealPending: chatId => chatId === 'chat-1' && combatPending,
        });
        let decisions = 0;
        survive.client.requestSpectatorDecision.mockImplementation(async () => {
            decisions++;
            survive.session.activePilotRunId = `pilot-${decisions}`;
            survive.session.pilotStatus = decisions === 1 ? 'succeeded' : 'running';
            survive.session.revision++;
            return { pilotRunId: survive.session.activePilotRunId, session: { ...survive.session } };
        });
        survive.client.commitSpectatorTurn.mockImplementationOnce(async () => {
            combatPending = true;
            survive.session.activePilotRunId = null;
            survive.session.pilotStatus = null;
            survive.session.activeGenerationRunId = 'gen-survive';
            survive.session.turnsCompleted = 1;
            survive.session.revision++;
            return { committed: true, generation: { runId: 'gen-survive' }, session: { ...survive.session } };
        });
        survive.client.getSpectatorStatus.mockImplementation(async () => {
            if (survive.session.activeGenerationRunId === 'gen-survive') {
                survive.session.activeGenerationRunId = null;
                survive.session.revision++;
            }
            return { session: { ...survive.session }, character: { name: 'Lysandra', hasPersona: true }, suggestedObjective: '' };
        });

        await survive.controller.open('chat-1');
        await survive.controller.play();
        await vi.waitFor(() => expect(survive.controller.getState().waitingSmoothStream).toBe(true));
        await new Promise(resolve => setTimeout(resolve, 25));
        expect(decisions).toBe(1);

        combatPending = false;
        fakeDoc.dispatch('rt_combat_reveal_sync');
        await vi.waitFor(() => expect(decisions).toBe(2));
        survive.controller.dispose();
    });
});

describe('pilot reveal cursor (Story Mode streaming)', () => {
    it('builds the reveal target with the thought always before the action', () => {
        const { prefix, target, initialDisplay } = buildPilotRevealTarget({
            thought: 'Not again.',
            caption: 'I duck.',
        });
        expect(prefix).toBe('Not again.\n');
        expect(target).toBe('Not again.\nI duck.');
        expect(initialDisplay).toBe('Not again.\nI duck.');
        // At every reveal position inside the prefix, no action text has leaked.
        for (let i = 0; i < prefix.length; i++) {
            expect(target.slice(0, i)).not.toContain('I duck');
        }
        expect(target.slice(0, prefix.length)).toBe(prefix);
    });

    it('handles thought-only, action-only, and empty targets', () => {
        expect(buildPilotRevealTarget({ thought: 'Hmm.' })).toEqual({
            prefix: 'Hmm.', target: 'Hmm.', initialDisplay: 'Hmm.',
        });
        expect(buildPilotRevealTarget({ caption: 'I duck.' })).toEqual({
            prefix: '', target: 'I duck.', initialDisplay: 'I duck.',
        });
        expect(buildPilotRevealTarget({})).toEqual({ prefix: '', target: '', initialDisplay: '' });
    });

    it('follows the streamed text while live and the caption once committed', () => {
        const live = buildPilotRevealTarget({
            thought: 'Not again.', caption: '', streamedText: 'I du', live: true,
        });
        expect(live.target).toBe('Not again.\nI du');
        expect(live.initialDisplay).toBe('Not again.\n');
        const committed = buildPilotRevealTarget({
            thought: 'Not again.', caption: 'I duck.', streamedText: 'I du', live: false,
        });
        expect(committed.target).toBe('Not again.\nI duck.');
    });

    it('keeps the cursor when a live stream grows continuously', () => {
        const first = advancePilotRevealCursor({
            target: 'Not again.\nI', previousTarget: '', shown: 0, live: true, smooth: true,
        });
        expect(first.shown).toBe(0);
        expect(first.continues).toBe(false);
        const grown = advancePilotRevealCursor({
            target: 'Not again.\nI du', previousTarget: first.target, shown: 5, live: true, smooth: true,
        });
        expect(grown.shown).toBe(5);
        expect(grown.continues).toBe(true);
        expect(grown.changed).toBe(true);
    });

    it('preserves the cursor across the live-to-committed handoff', () => {
        // The committed message continues the streamed text: no restart, no skip.
        const handoff = advancePilotRevealCursor({
            target: 'Not again.\nI duck.',
            previousTarget: 'Not again.\nI du',
            shown: 14,
            live: false,
            smooth: true,
            alreadyCommitted: false,
            seen: false,
        });
        expect(handoff.continues).toBe(true);
        expect(handoff.shown).toBe(14);
    });

    it('restarts a discontinuous live target only when smooth streaming is on', () => {
        const smooth = advancePilotRevealCursor({
            target: 'Different.', previousTarget: 'Not again.', shown: 4, live: true, smooth: true,
        });
        expect(smooth.shown).toBe(0);
        const instant = advancePilotRevealCursor({
            target: 'Different.', previousTarget: 'Not again.', shown: 4, live: true, smooth: false,
        });
        expect(instant.shown).toBe('Different.'.length);
    });

    it('reveals a fresh committed target once, then never re-animates it', () => {
        const fresh = advancePilotRevealCursor({
            target: 'Not again.\nI duck.', previousTarget: '', shown: 0,
            live: false, smooth: true, alreadyCommitted: false, seen: false,
        });
        expect(fresh.shown).toBe(0);
        // Historical navigation: the same key was already animated.
        const seen = advancePilotRevealCursor({
            target: 'Not again.\nI duck.', previousTarget: 'Other.', shown: 0,
            live: false, smooth: true, alreadyCommitted: false, seen: true,
        });
        expect(seen.shown).toBe('Not again.\nI duck.'.length);
    });

    it('completes instantly for already-committed history or when smooth is off', () => {
        const target = 'Not again.\nI duck.';
        expect(advancePilotRevealCursor({
            target, previousTarget: 'Other.', shown: 0, live: false, smooth: true, alreadyCommitted: true,
        }).shown).toBe(target.length);
        expect(advancePilotRevealCursor({
            target, previousTarget: 'Other.', shown: 0, live: false, smooth: false,
        }).shown).toBe(target.length);
    });

    it('leaves the cursor untouched when the target is unchanged', () => {
        const result = advancePilotRevealCursor({
            target: 'Same.', previousTarget: 'Same.', shown: 3, live: true, smooth: true,
        });
        expect(result).toEqual({ target: 'Same.', shown: 3, continues: true, changed: false });
    });
});

describe('story-mode pilot streaming wiring', () => {
    const source = readFileSync(new URL('../src/ui/story-mode.js', import.meta.url), 'utf8');

    it('keeps the same Pilot controls through the empty loading and loaded frames', () => {
        const reload = { chatId: 'original' };
        const page = { append: vi.fn() };
        const chat = {
            ownerDocument: { createElement: () => page },
            append: vi.fn(node => { node.isConnected = true; }),
        };
        const aside = { classList: { add: vi.fn() } };
        const action = {};
        for (const state of ['loading', 'loaded']) {
            expect(holdPilotPage(reload, { chatId: 'original', state }, chat, aside, action)).toBe(true);
        }
        expect(chat.append).toHaveBeenCalledTimes(1);
        expect(page.append).toHaveBeenCalledExactlyOnceWith(aside, action);
        expect(page.className).toContain('rt-story-page-steady');
        expect(aside.classList.add).toHaveBeenCalledWith('rt-story-thought-steady');
        expect(holdPilotPage(reload, { chatId: 'other', state: 'loading' }, chat, aside, action)).toBe(false);
        expect(holdPilotPage(reload, { chatId: 'original', state: 'failed' }, chat, aside, action)).toBe(false);
    });

    it('uses the shared pure reveal functions', () => {
        expect(source).toContain('buildPilotRevealTarget');
        expect(source).toContain('advancePilotRevealCursor');
    });

    it('completes the reveal instantly on skip and releases the Narrator hold', () => {
        const skip = source.slice(source.indexOf('rt_pilot_smooth_skip'));
        expect(skip).toContain('pilotRevealShown = pilotRevealTarget.length');
        expect(skip).toContain('syncPilotHold(false)');
    });

    it('holds the Narrator until the pilot reveal finishes', () => {
        expect(source).toContain('livePilot || pilotWaiting || pilotAnimating || pilotEndBeatTimer !== null');
        expect(source).toContain('syncPilotHold(shouldHoldNarrator)');
    });

    it('releases the Narrator and catches up the pilot reveal when the tab is hidden', () => {
        expect(source).toContain("document.addEventListener('visibilitychange'");
        expect(source).toMatch(/if \(hidden\) \{\s*stopPilotReveal\(\);\s*pilotRevealShown = pilotRevealTarget\.length;\s*syncPilotHold\(false\);/);
        expect(source).toContain('pilotRevealShown = hidden ? target.length : cursor.shown');
        expect(source).toMatch(/const shouldHoldNarrator = Boolean\(\s*enabled\s*&& !hidden/);
    });

    it('keeps the thought visible on completed turns with a toggle icon', () => {
        expect(source).toContain('revisit.hidden = !thought || revealThought');
        expect(source).toContain('collapsedThought = expanded ? input : null');
    });

    it('resets the reveal cursor when a new pilot decision starts', () => {
        const stream = source.slice(source.indexOf('rt_spectator_pilot_stream'));
        expect(stream).toContain('pilotRevealTarget = ');
        expect(stream).toContain('pilotRevealShown = 0');
    });
});

describe('spectator-ui reveal gating', () => {
    const uiSource = readFileSync(new URL('../src/ui/spectator-ui.js', import.meta.url), 'utf8');

    it('hides the stop summary and locks turn-start controls while waitingSmoothStream is active', () => {
        expect(uiSource).toContain('const revealing = Boolean(state?.waitingSmoothStream);');
        expect(uiSource).toContain('if (isStopped && stop && !revealing)');
        expect(uiSource).toContain('const showPause = isRunning || Boolean(revealing && state?.revealAutoActive);');
        expect(uiSource).toContain('setValue(nextActionBtn, \'disabled\', disabled || revealing || isRunning || isStopping || Boolean(session?.controlledByOther));');
    });
});
