vi.mock('../src/ui/panel/campaign-records-controller.js', () => ({ refreshCampaignRecordsView: vi.fn(async () => {}) }));
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({ view: null, committed: vi.fn(), tint: vi.fn(), backdrop: vi.fn(), substitute: vi.fn(), renderedActive: false, activeChatId: 'chat-a', bind: vi.fn() }));
vi.mock('../../../../script.js', () => ({ substituteParams: fixture.substitute }));
vi.mock('../../../multihog/tracker-display-state.js', () => ({ readTrackerDisplayState: () => fixture.view }));
vi.mock('../../../multihog/tracker-history-selection.js', () => ({ getTrackerHistoryIndex: history => (history || fixture.view.history).index }));
vi.mock('../../../multihog/panel-ui-state.js', () => ({ readPanelUi: key => key === 'renderedViewActive' ? fixture.renderedActive : false }));
vi.mock('../state-manager.js', () => ({ getActiveChatId: () => fixture.activeChatId }));
vi.mock('../../../multihog/renderer-state.js', () => ({ readOnboardingConfiguration: () => ({}), readVisualState: () => ({}) }));
vi.mock('../../../multihog/raw-memo-editor.js', () => ({ renderCommittedMemo: fixture.committed }));
vi.mock('../src/ui/panel/card-events.js', () => ({ bindRenderedCardEvents: fixture.bind }));
vi.mock('../character-creator.js', () => ({ showCharacterRollPanel: vi.fn() }));
vi.mock('../portraits.js', () => ({ checkAndTriggerAutoGenerations: vi.fn() }));
vi.mock('../immersion.js', () => ({ getCurrentLocationText: vi.fn() }));
vi.mock('../../../multihog/agent-view-refresh.js', () => ({ refreshAgentManifestIfVisible: vi.fn(async () => {}) }));
vi.mock('../src/ui/panel/panel-scene-view.js', () => ({ refreshImmersionView: vi.fn() }));
vi.mock('../src/ui/panel/panel-appearance.js', () => ({ refreshDayNightCycleFromMemo: fixture.tint, applyPanelBackgroundToDom: fixture.backdrop }));
import { refreshRenderedView, syncMemoView, substituteDisplayMacros } from '../../../multihog/tracker-view.js';

let nodes;
beforeEach(() => {
    vi.clearAllMocks();
    fixture.renderedActive = false;
    fixture.activeChatId = 'chat-a';
    fixture.view = { chatId: 'chat-a', tracker: { currentMemo: '[TIME]Noon[/TIME] {{user}}', lastDelta: 'Committed change' }, config: {}, history: { index: -1, memos: ['Earlier'], stale: false } };
    const classes = new Set();
    nodes = { 'rpg-tracker-memo': { value: '', readOnly: false },
        'rpg-tracker-nav-label': { classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) } },
        'rpg-tracker-nav-back': {}, 'rpg-tracker-nav-fwd': {}, 'rpg-tracker-count': {}, 'rpg-tracker-delta-content': {} };
    fixture.committed.mockImplementation((textarea, text) => { textarea.value = text; });
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', {
        getElementById: key => nodes[key],
        querySelectorAll: () => [],
        createElement: () => ({
            setAttribute: vi.fn(),
            appendChild: vi.fn(),
            append: vi.fn(),
            insertBefore: vi.fn(),
            addEventListener: vi.fn(),
        }),
        createTextNode: text => ({ textContent: text }),
    });
});
afterEach(() => vi.unstubAllGlobals());

it('renders acknowledged live memo through the draft-aware raw editor and updates its navigation', () => {
    syncMemoView();
    expect(fixture.committed).toHaveBeenCalledExactlyOnceWith(nodes['rpg-tracker-memo'], fixture.view.tracker.currentMemo);
    expect(nodes['rpg-tracker-memo'].value).toContain('{{user}}');
    expect(nodes['rpg-tracker-memo'].readOnly).toBe(false);
    expect(nodes['rpg-tracker-nav-label'].textContent).toBe('[ LIVE ]');
    expect(nodes['rpg-tracker-nav-fwd'].disabled).toBe(true);
    expect(nodes['rpg-tracker-nav-back'].disabled).toBe(false);
    expect(nodes['rpg-tracker-delta-content'].innerHTML).toBe('Committed change');
    expect(fixture.tint).toHaveBeenCalledWith(fixture.view.tracker.currentMemo);
});
it('displays historical memo read-only without replacing the live draft or writing state', () => {
    fixture.view.history = { index: 0, memos: ['[TIME]Dawn[/TIME]', '[TIME]Night[/TIME]'], stale: false };
    syncMemoView();
    expect(fixture.committed).not.toHaveBeenCalled();
    expect(nodes['rpg-tracker-memo']).toMatchObject({ value: '[TIME]Dawn[/TIME]', readOnly: true });
    expect(nodes['rpg-tracker-nav-label'].classList.contains('clickable')).toBe(true);
    expect(nodes['rpg-tracker-nav-fwd'].disabled).toBe(false);
    expect(fixture.view.tracker.currentMemo).toContain('{{user}}');
});
it('clears and locks the editor on an unloaded chat and tolerates an absent panel', () => {
    fixture.view.chatId = null; fixture.view.tracker.currentMemo = '';
    syncMemoView();
    expect(nodes['rpg-tracker-memo']).toMatchObject({ value: '', readOnly: true });
    expect(nodes['rpg-tracker-nav-back'].disabled).toBe(true);
    delete nodes['rpg-tracker-memo'];
    expect(() => syncMemoView()).not.toThrow();
});
it('expands macros only in returned display text and preserves input on unavailable host substitution', () => {
    fixture.substitute.mockImplementation(text => text.replace('{{user}}', 'Sera'));
    const stored = '{{user}} walks.';
    expect(substituteDisplayMacros(stored)).toBe('Sera walks.');
    expect(stored).toBe('{{user}} walks.');
    fixture.substitute.mockImplementation(() => { throw new Error('not loaded'); });
    expect(substituteDisplayMacros(stored)).toBe(stored);
});

it.each(['#rt-adventure-wizard.is-open', '.rt-quickstart button.is-busy'])('preserves mounted onboarding during chat creation for %s', selector => {
    fixture.renderedActive = true;
    fixture.activeChatId = '';
    fixture.view = { chatId: null, tracker: { currentMemo: '' }, config: {}, history: { index: -1, memos: [], stale: false } };
    let flowActive = true;
    const mountedEmpty = { querySelector: sel => (flowActive && sel.includes(selector) ? {} : null) };
    let innerHtmlWrites = 0;
    let currentHtml = '<div class="rt-empty">user draft</div>';
    const renderHost = {
        dataset: { onboardingChatKey: 'global' },
        querySelector: sel => (sel === '.rt-empty' ? mountedEmpty : null),
        querySelectorAll: () => [],
        get innerHTML() { return currentHtml; },
        set innerHTML(val) { innerHtmlWrites++; currentHtml = val; },
    };
    nodes['rpg-tracker-render'] = renderHost;

    // Refresh while there is no loaded chat.
    refreshRenderedView();
    expect(innerHtmlWrites).toBe(0);
    expect(renderHost.innerHTML).toBe('<div class="rt-empty">user draft</div>');
    expect(fixture.bind).not.toHaveBeenCalled();

    // Adopt the mounted flow when its empty chat finishes loading.
    fixture.activeChatId = 'chat-new';
    fixture.view.chatId = 'chat-new';
    refreshRenderedView();
    expect(innerHtmlWrites).toBe(0);
    expect(renderHost.dataset.onboardingChatKey).toBe('chat-new');

    // Same-chat refreshes preserve drafts even after the flow is idle.
    flowActive = false;
    refreshRenderedView();
    expect(innerHtmlWrites).toBe(0);

    fixture.activeChatId = 'chat-other';
    fixture.view.chatId = 'chat-other';
    refreshRenderedView();
    expect(innerHtmlWrites).toBe(1);
    expect(fixture.bind).toHaveBeenCalledOnce();
});

it.each([
    '#rt-adventure-wizard.is-open',
    '.rt-quickstart button.is-busy',
    '.rt-random-char-btn.is-busy',
    '#rt-cr-generate-btn.is-busy',
])('preserves mounted onboarding during chat creation from loaded chat for %s', selector => {
    fixture.renderedActive = true;
    fixture.activeChatId = 'chat-a';
    fixture.view = { chatId: 'chat-a', tracker: { currentMemo: '' }, config: {}, history: { index: -1, memos: [], stale: false } };
    let flowActive = true;
    const mountedEmpty = { querySelector: sel => (flowActive && sel.includes(selector) ? {} : null) };
    let innerHtmlWrites = 0;
    let currentHtml = '<div class="rt-empty">user draft</div>';
    const renderHost = {
        dataset: { onboardingChatKey: 'chat-a' },
        querySelector: sel => (sel === '.rt-empty' ? mountedEmpty : null),
        querySelectorAll: () => [],
        get innerHTML() { return currentHtml; },
        set innerHTML(val) { innerHtmlWrites++; currentHtml = val; },
    };
    nodes['rpg-tracker-render'] = renderHost;

    // Transient unloaded chat during saved-world launch keeps the active flow mounted.
    fixture.activeChatId = '';
    fixture.view.chatId = null;
    refreshRenderedView();
    expect(innerHtmlWrites).toBe(0);
    expect(renderHost.innerHTML).toBe('<div class="rt-empty">user draft</div>');
    expect(fixture.bind).not.toHaveBeenCalled();

    // Adopt the mounted flow when the new world chat finishes loading.
    fixture.activeChatId = 'chat-new';
    fixture.view.chatId = 'chat-new';
    refreshRenderedView();
    expect(innerHtmlWrites).toBe(0);
    expect(renderHost.dataset.onboardingChatKey).toBe('chat-new');

    // Once idle, switching to another chat re-renders normally.
    flowActive = false;
    fixture.activeChatId = 'chat-other';
    fixture.view.chatId = 'chat-other';
    refreshRenderedView();
    expect(innerHtmlWrites).toBe(1);
    expect(fixture.bind).toHaveBeenCalledOnce();
});

it('offers only Start New Chat when the chat closes with campaign-specific onboarding mounted', () => {
    fixture.renderedActive = true;
    fixture.activeChatId = '';
    fixture.view.chatId = null;
    fixture.view.tracker.currentMemo = '';
    const renderHost = {
        dataset: { onboardingChatKey: 'chat-a' },
        innerHTML: '<div class="rt-empty">campaign draft</div>',
        querySelector: sel => (sel === '.rt-empty' ? { querySelector: () => null } : null),
        appendChild: vi.fn(),
    };
    nodes['rpg-tracker-render'] = renderHost;

    refreshRenderedView();

    expect(renderHost.innerHTML).toBe('');
    expect(renderHost.dataset.onboardingChatKey).toBeUndefined();
    expect(renderHost.appendChild).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ className: 'rt-no-chat-empty' }));
    const [[banner]] = renderHost.appendChild.mock.calls;
    const actions = banner.appendChild.mock.calls.map(([child]) => child).find(child => child.className === 'rt-no-chat-actions');
    expect(actions.insertBefore).not.toHaveBeenCalled();
    expect(actions.appendChild).toHaveBeenCalledOnce();
    const [[startButton]] = actions.appendChild.mock.calls;
    expect(startButton.appendChild.mock.calls.at(-1)[0].textContent).toBe('Start New Chat');
    expect(fixture.bind).not.toHaveBeenCalled();
});
