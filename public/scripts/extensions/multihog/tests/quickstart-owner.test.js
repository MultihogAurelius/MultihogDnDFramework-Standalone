import { beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ chatId: 'original', changeAt: '', calls: [], preferences: {},
    save: vi.fn(), read: vi.fn(), flush: vi.fn(), configuration: vi.fn(), economy: vi.fn(), character: vi.fn(), bio: vi.fn(), card: vi.fn(), send: vi.fn() }));
vi.mock('../../../multihog/character-creator-state.js', () => ({ readCreatorPreferences: f.read, readCharacterCreationConfiguration: f.read }));
vi.mock('../../../multihog/character-creator-editor.js', () => ({ saveCharacterCreatorValues: f.save }));
vi.mock('../../../multihog/character-setup-client.js', () => ({ CHARACTER_CREATION_GENRES: { fantasy: 'Fantasy' }, ensureCharacterSetupSession: async ({ prepare }) => {
    await prepare?.();
    const chatId = f.chatId; return { chatId, assertCurrent: () => { if (f.chatId !== chatId) throw new Error('Original campaign changed'); } };
} }));
vi.mock('../src/state/sqlite-state-store.js', () => ({ flushStateSaves: f.flush }));
vi.mock('../../../multihog/main-prompt-runtime.js', () => ({ refreshManagedMain: f.configuration }));
vi.mock('../../../multihog/prompt-configuration-views.js', () => ({ refreshPromptConfigurationViews: vi.fn() }));
vi.mock('../../../multihog/economy-anchor-service.js', () => ({ ensureCampaignEconomyAnchor: f.economy }));
vi.mock('../character-creator.js', () => ({ getArchetypesForGenre: () => ['Fighter'], generateQuickStartCharacter: f.character,
    generatePersonaBio: f.bio, addPlayerCardToLorebookAgent: f.card }));
vi.mock('../../../chat-submission-service.js', () => ({ submitUserMessage: f.send }));
vi.mock('../adventure-wizard.js', () => ({ bindAdventureWizardEvents: vi.fn() }));
import { simulationEntry } from '../world-simulation.js';
import { bindQuickStartEvents, runQuickStart } from '../quickstart.js';
beforeEach(() => {
    vi.stubGlobal('document', {});
    vi.resetAllMocks(); f.chatId = 'original'; f.changeAt = ''; f.calls = [];
    f.preferences = Object.freeze({ onboardingLevel: 1, onboardingGearTier: 'auto', onboardingPersonaWords: '150', onboardingSendStarterMessage: true });
    f.read.mockReturnValue(f.preferences);
    for (const [stage, mock, result] of [['flush', f.flush], ['configuration', f.configuration], ['save', f.save],
        ['economy', f.economy, 'Currency: 1 GP ≈ $100 USD'], ['character', f.character, { charName: 'Sera' }], ['bio', f.bio, 'A biography'], ['card', f.card, true], ['send', f.send]]) {
        mock.mockImplementation(async () => { f.calls.push(stage); if (f.changeAt === stage) f.chatId = 'other'; return result; });
    }
    globalThis.toastr = { info: vi.fn(), success: vi.fn(), error: vi.fn() };
});
const root = () => ({ isConnected: true, querySelector: () => null, querySelectorAll: () => [] });
it('waits for acknowledged settings and links the campaign Player Card before submitting', async () => {
    const panel = root(); await runQuickStart('fantasy', panel, 'Sera');
    expect(f.calls).toEqual(['flush', 'configuration', 'save', 'economy', 'character', 'bio', 'card', 'send']);
    expect(f.save).toHaveBeenCalledWith(panel, { onboardingGenre: 'fantasy' });
    expect(f.character).toHaveBeenCalledWith(expect.objectContaining({ economyAnchor: 'Currency: 1 GP ≈ $100 USD' }));
    expect(f.send).toHaveBeenCalledWith('Begin the adventure', { source: 'multihog:quick-start' });
    expect(toastr.success).toHaveBeenCalledOnce(); expect(f.preferences).not.toHaveProperty('onboardingGenre');
});
it('skips Economy Anchor generation when onboardingEconomyAnchor is false', async () => {
    f.read.mockReturnValue({ ...f.preferences, onboardingEconomyAnchor: false });
    await runQuickStart('fantasy', root(), 'Sera');
    expect(f.economy).not.toHaveBeenCalled();
    expect(f.calls).toEqual(['flush', 'configuration', 'save', 'character', 'bio', 'card', 'send']);
    expect(f.character).toHaveBeenCalledWith(expect.objectContaining({ economyAnchor: '' }));
});
it.each(['flush', 'configuration', 'save', 'economy', 'character', 'bio', 'card'])('navigation after %s prevents all later onboarding stages', async stage => {
    f.changeAt = stage; await runQuickStart('fantasy', root());
    expect(f.calls.at(-1)).toBe(stage); expect(f.send).not.toHaveBeenCalled(); expect(toastr.success).not.toHaveBeenCalled();
    expect(toastr.error).toHaveBeenCalledWith(expect.stringContaining('Original campaign changed'), 'Quick Start', expect.anything());
});
it('a failed settings acknowledgement never dispatches a provider request', async () => {
    f.save.mockRejectedValue(new Error('Revision conflict')); await runQuickStart('fantasy', root());
    expect(f.character).not.toHaveBeenCalled(); expect(toastr.success).not.toHaveBeenCalled();
});
it('the no-starter preference completes setup without submitting a chat message', async () => {
    f.read.mockReturnValue({ ...f.preferences, onboardingSendStarterMessage: false }); await runQuickStart('fantasy', root());
    expect(f.card).toHaveBeenCalledOnce(); expect(f.send).not.toHaveBeenCalled(); expect(toastr.success).toHaveBeenCalledOnce();
});

it('opens adventure setup and keeps it open on repeated clicks', async () => {
    const doors = {};
    let open = false;
    const toggle = { getAttribute: () => String(open), click: () => { open = !open; }, focus: vi.fn(), scrollIntoView: vi.fn() };
    const nodes = { '.rt-world-doors': doors, '#rt-adventure-wizard': {}, '#rt-aw-toggle': toggle };
    bindQuickStartEvents({ querySelector: key => nodes[key] });
    const button = { dataset: { world: 'play' } };
    for (let i = 0; i < 2; i++) {
        await doors.onclick({ target: { closest: () => button } });
        expect(open).toBe(true);
        expect(button.disabled).toBe(false);
    }
    expect(toggle.focus).toHaveBeenCalled();
});

it('offers branching only for campaigns with a clock and runs only on copies', () => {
    const ready = { loaded: true, mapCount: 2, clockReady: true };
    for (const change of [{ loaded: false }, { mapCount: null }, { mapCount: 0, clockReady: false }, { clockReady: false }]) {
        const entry = simulationEntry({ ...ready, ...change });
        expect(entry.branch || entry.run).toBeFalsy();
        expect(entry.guidance).toBeTruthy();
    }
    expect(simulationEntry({ ...ready, mapCount: 0 }).branch).toBe(true);
    expect(simulationEntry({ ...ready, mapCount: 0, copy: true }).run).toBe(true);
    expect(simulationEntry(ready).branch).toBe(true);
    expect(simulationEntry({ ...ready, copy: true }).run).toBe(true);
});
