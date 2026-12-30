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
import { bindAdventureWizardEvents } from '../adventure-wizard.js';
import { simulationEntry } from '../world-simulation.js';
import { bindQuickStartEvents, runQuickStart } from '../quickstart.js';
import { clearOnboardingDraft, readOnboardingDraft } from '../../../multihog/onboarding-draft-state.js';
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

it.each([[1, 1], [7, 7], [20, 20], ['none', null]])('uses the selected Simple level %s for generation', async (onboardingLevel, level) => {
    f.read.mockReturnValue({ ...f.preferences, onboardingLevel });
    await runQuickStart('fantasy', root(), 'Sera');
    expect(f.character).toHaveBeenCalledWith(expect.objectContaining({ level }));
});

it('binds advanced setup when onboarding renders Instant Action', async () => {
    const wizard = {};
    const panel = { querySelector: selector => selector === '#rt-adventure-wizard' ? wizard : null };
    bindQuickStartEvents(panel);
    await vi.waitFor(() => expect(bindAdventureWizardEvents).toHaveBeenCalledExactlyOnceWith(panel));
});

it('runs in the current campaign when the clock and map data are ready', () => {
    const ready = { loaded: true, mapCount: 2, clockReady: true };
    for (const change of [{ loaded: false }, { mapCount: null }, { mapCount: 0, clockReady: false }, { clockReady: false }]) {
        const entry = simulationEntry({ ...ready, ...change });
        expect(entry.run).toBeFalsy();
        expect(entry.guidance).toBeTruthy();
    }
    expect(simulationEntry({ ...ready, mapCount: 0 }).run).toBe(true);
    expect(simulationEntry(ready)).toMatchObject({ run: true, exportable: true });
    expect(simulationEntry({ ...ready, clockReady: false }).exportable).toBe(true);
});

it('keeps the shared inputs across mode changes and saves the fixed level with randomization off', async () => {
    clearOnboardingDraft('quickStart');
    const control = (value = '') => Object.assign(new EventTarget(), {
        value, dataset: {}, classList: { toggle: vi.fn(), contains: () => true }, setAttribute: vi.fn(),
    });
    const simple = control(), advanced = control(), setup = control(), level = control('1'), random = control();
    simple.dataset.instantMode = 'simple';
    advanced.dataset.instantMode = 'advanced';
    const name = control('Sera'), instructions = control('A coastal ranger');
    const nodes = {
        '#rt-adventure-wizard': setup, '#rt-quickstart-level': level, '#rt-quickstart-random-level': random,
        '#rt-quickstart-name': name, '#rt-quickstart-instructions': instructions,
    };
    const section = Object.assign(control(), {
        querySelector: key => nodes[key] || null,
        querySelectorAll: key => key === '[data-instant-mode]' ? [simple, advanced] : [],
    });
    const panel = { querySelector: key => key === '#rt-quickstart' ? section : nodes[key] };
    bindQuickStartEvents(panel);
    expect(setup.dataset.mode).toBe('simple');
    random.checked = true;
    level.value = '9';
    level.dispatchEvent(new Event('change'));
    expect(random.checked).toBe(false);
    expect(f.save).toHaveBeenCalledWith(panel, { onboardingLevel: 9, onboardingInstantActionRandomLevel: false });
    advanced.dispatchEvent(new Event('click'));
    expect(setup.dataset.mode).toBe('advanced');
    expect(readOnboardingDraft('quickStart').mode).toBe('advanced');
    const restored = control();
    const nextSection = { ...section, _qsBound: false, querySelector: key => key === '#rt-adventure-wizard' ? restored : null,
        querySelectorAll: () => [] };
    bindQuickStartEvents({ querySelector: key => key === '#rt-quickstart' ? nextSection : null });
    expect(restored.dataset.mode).toBe('advanced');
    simple.dispatchEvent(new Event('click'));
    expect([name.value, instructions.value, level.value]).toEqual(['Sera', 'A coastal ranger', '9']);
    clearOnboardingDraft('quickStart');
});
