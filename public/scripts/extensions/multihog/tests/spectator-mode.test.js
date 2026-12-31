import { describe, expect, it, vi } from 'vitest';
import {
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
import { createSpectatorController } from '../../../multihog/spectator-controller.js';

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
});
