import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
    chatId: 'chat-econ-1',
    revision: 3,
    economyAnchor: '',
    commits: [],
    refreshCount: 0,
    viewRefreshes: 0,
}));

vi.mock('../../../chat-state-client.js', () => ({
    getChatIdentity: () => (state.chatId ? { state: 'loaded', chatId: state.chatId, revision: 1, loadToken: 'tok-1' } : { state: 'empty', chatId: null }),
    getChatViewSignal: () => new AbortController().signal,
}));

vi.mock('../src/state/sqlite-state-store.js', () => ({
    readStateComponent: (component) => {
        if (component === 'campaign-config') {
            return { scopeId: state.chatId, revision: state.revision, value: { economyAnchor: state.economyAnchor } };
        }
        return { scopeId: state.chatId, revision: 1, value: {} };
    },
    commitCampaignValues: vi.fn(async (values, options) => {
        state.commits.push({ values, options });
        state.revision += 1;
        state.economyAnchor = values.economyAnchor;
        return {
            scopeId: options.chatId,
            component: options.component,
            revision: state.revision,
            value: { economyAnchor: state.economyAnchor },
        };
    }),
    registerStateSaveDrain: () => () => {},
    getCommittedPromptValues: () => ({ economyAnchor: state.economyAnchor }),
}));

vi.mock('../../../multihog/main-prompt-runtime.js', () => ({
    refreshManagedMain: vi.fn(async () => {
        state.refreshCount += 1;
    }),
}));

vi.mock('../../../multihog/prompt-configuration-views.js', () => ({
    refreshPromptConfigurationViews: vi.fn(() => {
        state.viewRefreshes += 1;
    }),
}));

import { buildManagedMainPrompt } from '../../../multihog/managed-main.js';
import {
    ECONOMY_ANCHOR_PLACEHOLDER,
    bindEconomyAnchorEditor,
    extractExistingInventoryFromMemo,
    formatEconomyAnchorPreview,
    syncEconomyAnchorView,
} from '../../../multihog/economy-anchor-editor.js';
import {
    buildCharacterEconomyAnchorSection,
    ensureCampaignEconomyAnchor,
} from '../../../multihog/economy-anchor-service.js';
import { buildPanelMarkup } from '../src/ui/panel/panel-markup.js';
import { buildDefaultSettings } from '../src/state/defaults.js';
import { validCreatorFormValue } from '../../../multihog/character-creator-contract.js';

const SAMPLE_TEMPLATE = `<core_rules>\nBase narrator rules.\n</core_rules>`;

function createTextareaStub(initialValue = '') {
    const listeners = new Map();
    return {
        value: initialValue,
        readOnly: false,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatch(type) {
            for (const fn of listeners.get(type) || []) fn({ type });
        },
    };
}

describe('Economy Anchor — managed prompt injection and State Tracker UI', () => {
    const originalDocument = globalThis.document;

    beforeEach(() => {
        state.chatId = 'chat-econ-1';
        state.revision = 3;
        state.economyAnchor = '';
        state.commits = [];
        state.refreshCount = 0;
        state.viewRefreshes = 0;
    });

    afterEach(() => {
        globalThis.document = originalDocument;
    });

    it('injects Economy Anchor into buildManagedMainPrompt when present and omits it cleanly when unset', () => {
        const withoutAnchor = buildManagedMainPrompt(SAMPLE_TEMPLATE, { economyAnchor: '' });
        expect(withoutAnchor).toContain('Base narrator rules.');
        expect(withoutAnchor).not.toContain('<economy_anchor>');

        const anchor = 'Currency: 1 GP ≈ $100 USD (10 SP = 1 GP)\nBenchmarks: Meal 2 SP | Labor 1 GP/day | Gear 15 GP | Home 500 GP\nTrade Rule: Scale prices proportionally; used goods sell at 30–50%; scarce/illegal 2–3×.';
        const withAnchor = buildManagedMainPrompt(SAMPLE_TEMPLATE, { economyAnchor: anchor });
        expect(withAnchor).toContain('<economy_anchor>');
        expect(withAnchor).toContain(anchor);
        expect(withAnchor).toContain('</economy_anchor>');
    });

    it('renders the persisted Economy Anchor in State Tracker markup and handles empty state cleanly', () => {
        const emptyHtml = buildPanelMarkup({
            settings: { currentMemo: '', enabled: true, economyAnchor: '' },
            agentPanelCollapsedClass: '',
            ui: { trackerCollapsed: false, agentCollapsed: false, agentSettingsOpen: false },
        });
        expect(emptyHtml).toContain('id="rt-economy-anchor-bar"');
        expect(emptyHtml).toContain('id="rt-economy-anchor-input"');
        expect(emptyHtml).toContain(`placeholder="${ECONOMY_ANCHOR_PLACEHOLDER}"`);
        expect(emptyHtml).toContain('id="rt-economy-anchor-preview">Not set</span>');
        expect(emptyHtml).toContain('id="rt-economy-anchor-use-inventory"');
        expect(emptyHtml).toContain('id="rt-economy-anchor-generate-btn"');

        const persisted = 'Currency: 1 Scudo ≈ $50 USD\nBenchmarks: Meal 1/5 Scudo | Labor 2 Scudi/day | Rapier 12 Scudi | Townhouse 400 Scudi\nTrade Rule: Scale proportionally.';
        const filledHtml = buildPanelMarkup({
            settings: { currentMemo: '', enabled: true, economyAnchor: persisted },
            agentPanelCollapsedClass: '',
            ui: { trackerCollapsed: false, agentCollapsed: false, agentSettingsOpen: false },
        });
        expect(filledHtml).toContain(`>${persisted}</textarea>`);
        expect(filledHtml).toContain(`id="rt-economy-anchor-preview">${formatEconomyAnchorPreview(persisted)}</span>`);
    });

    it('commits edits to campaign-config, refreshes the managed prompt, and propagates the updated anchor', async () => {
        const textarea = createTextareaStub('');
        const preview = { textContent: 'Not set' };
        globalThis.document = /** @type {any} */ ({
            getElementById(id) {
                if (id === 'rt-economy-anchor-input') return textarea;
                if (id === 'rt-economy-anchor-preview') return preview;
                return null;
            },
        });

        const binding = bindEconomyAnchorEditor(textarea, { previewEl: preview });

        const updatedAnchor = 'Currency: 1 Shell ≈ $5 USD\nBenchmarks: Ration 2 Shells | Labor 15 Shells/day | Rifle 80 Shells | Rig 4,000 Shells\nTrade Rule: Used goods sell at 30–50%; scarce/illegal 2–3×.';
        textarea.value = updatedAnchor;
        textarea.dispatch('input');
        await binding.flush();

        expect(state.commits).toHaveLength(1);
        expect(state.commits[0].options.component).toBe('campaign-config');
        expect(state.commits[0].options.chatId).toBe('chat-econ-1');
        expect(state.commits[0].options.expectedRevision).toBe(3);
        expect(state.commits[0].values).toEqual({ economyAnchor: updatedAnchor });
        expect(state.refreshCount).toBe(1);
        expect(state.viewRefreshes).toBe(1);
        expect(preview.textContent).toBe('1 Shell ≈ $5 USD');

        const livePrompt = buildManagedMainPrompt(SAMPLE_TEMPLATE, { economyAnchor: state.economyAnchor });
        expect(livePrompt).toContain('<economy_anchor>');
        expect(livePrompt).toContain('1 Shell ≈ $5 USD');

        // syncEconomyAnchorView reflects committed campaign state (and clears/locks when unloaded)
        state.economyAnchor = 'Currency: 1 Mark ≈ $20 USD';
        syncEconomyAnchorView();
        expect(textarea.value).toBe('Currency: 1 Mark ≈ $20 USD');
        expect(textarea.readOnly).toBe(false);

        state.chatId = null;
        syncEconomyAnchorView();
        expect(textarea.value).toBe('');
        expect(textarea.readOnly).toBe(true);
    });

    it('ensureCampaignEconomyAnchor reuses existing anchor, generates & commits once when empty, and retries transient errors', async () => {
        expect(buildDefaultSettings().onboardingEconomyAnchor).toBe(true);
        expect(validCreatorFormValue('onboardingEconomyAnchor', true)).toBe(true);
        expect(validCreatorFormValue('onboardingEconomyAnchor', false)).toBe(true);
        expect(validCreatorFormValue('onboardingEconomyAnchor', 'yes')).toBe(false);

        state.economyAnchor = 'Currency: 1 Existing Credit ≈ $1 USD';
        const genUnused = vi.fn();
        const reused = await ensureCampaignEconomyAnchor({
            chatId: 'chat-econ-1',
            genre: 'scifi',
            connectionSettings: { connectionSource: 'default' },
            generate: genUnused,
        });
        expect(reused).toBe('Currency: 1 Existing Credit ≈ $1 USD');
        expect(genUnused).not.toHaveBeenCalled();

        state.economyAnchor = '';
        let attempts = 0;
        const generated = await ensureCampaignEconomyAnchor({
            chatId: 'chat-econ-1',
            genre: '',
            premise: 'Frontier dock',
            connectionSettings: { connectionSource: 'default' },
            generate: vi.fn(async () => {
                attempts += 1;
                if (attempts === 1) throw new Error('Temporary disconnect');
                return 'Currency: 1 Mark ≈ $10 USD';
            }),
            syncView: vi.fn(),
        });
        expect(attempts).toBe(2);
        expect(generated).toBe('Currency: 1 Mark ≈ $10 USD');
        expect(state.economyAnchor).toBe('Currency: 1 Mark ≈ $10 USD');
        expect(state.commits).toHaveLength(1);
        expect(buildCharacterEconomyAnchorSection(generated)).toContain('--- ECONOMY ANCHOR (AUTHORITATIVE PRICING) ---');
        expect(buildCharacterEconomyAnchorSection('')).toBe('');

        // force: true regenerates and overwrites an existing anchor while passing existingInventory
        const genForced = vi.fn(async () => 'Currency: 1 Iron Token ≈ $2 USD');
        const forced = await ensureCampaignEconomyAnchor({
            chatId: 'chat-econ-1',
            genre: '',
            existingInventory: 'Funds: 14 Iron Tokens\n- Rusty Wrench',
            force: true,
            connectionSettings: { connectionSource: 'default' },
            generate: genForced,
            syncView: vi.fn(),
        });
        expect(genForced).toHaveBeenCalledWith(expect.objectContaining({
            existingInventory: 'Funds: 14 Iron Tokens\n- Rusty Wrench',
        }));
        expect(forced).toBe('Currency: 1 Iron Token ≈ $2 USD');
        expect(state.economyAnchor).toBe('Currency: 1 Iron Token ≈ $2 USD');
    });

    it('Generate Anchor button generates on demand, optionally passes [INVENTORY], and preserves text on error', async () => {
        const memoText = '[TIME]\nDay 1\n[/TIME]\n\n[INVENTORY]\nCurrency: 42 Brass Cogs\n- Brass Spyglass\n- Leather Satchel\n[/INVENTORY]';
        expect(extractExistingInventoryFromMemo(memoText)).toBe('Currency: 42 Brass Cogs\n- Brass Spyglass\n- Leather Satchel');
        expect(extractExistingInventoryFromMemo('[TIME]\nDay 1\n[/TIME]')).toBe('');

        const textarea = createTextareaStub('Currency: 1 Old Coin ≈ $1 USD');
        const preview = { textContent: '1 Old Coin ≈ $1 USD' };
        const genListeners = new Set();
        const generateBtn = {
            disabled: false,
            innerHTML: '<span>Generate Anchor</span>',
            textContent: 'Generate Anchor',
            addEventListener(type, fn) { if (type === 'click') genListeners.add(fn); },
            removeEventListener(type, fn) { if (type === 'click') genListeners.delete(fn); },
            async click() { for (const fn of genListeners) await fn({ type: 'click' }); },
        };
        const useInventoryCheckbox = { checked: true, disabled: false };
        const generateAnchor = vi.fn(async () => 'Currency: 1 Brass Cog ≈ $5 USD');
        const notify = vi.fn();
        const report = vi.fn();

        bindEconomyAnchorEditor(textarea, {
            previewEl: preview,
            generateBtn,
            useInventoryCheckbox,
            generateAnchor,
            readTracker: () => ({ scopeId: 'chat-econ-1', revision: 1, value: { currentMemo: memoText } }),
            notify,
            report,
        });

        // Checked: includes extracted [INVENTORY]
        await generateBtn.click();
        expect(generateAnchor).toHaveBeenCalledWith({
            chatId: 'chat-econ-1',
            genre: '',
            existingInventory: 'Currency: 42 Brass Cogs\n- Brass Spyglass\n- Leather Satchel',
            force: true,
        });
        expect(textarea.value).toBe('Currency: 1 Brass Cog ≈ $5 USD');
        expect(preview.textContent).toBe('1 Brass Cog ≈ $5 USD');
        expect(generateBtn.disabled).toBe(false);
        expect(generateBtn.innerHTML).toBe('<span>Generate Anchor</span>');
        expect(notify).not.toHaveBeenCalled();

        // Unchecked: omits existingInventory
        useInventoryCheckbox.checked = false;
        generateAnchor.mockResolvedValueOnce('Currency: 1 Florin ≈ $25 USD');
        await generateBtn.click();
        expect(generateAnchor).toHaveBeenLastCalledWith({
            chatId: 'chat-econ-1',
            genre: '',
            existingInventory: '',
            force: true,
        });
        expect(textarea.value).toBe('Currency: 1 Florin ≈ $25 USD');

        // Error: reports failure and keeps existing text intact
        generateAnchor.mockRejectedValueOnce(new Error('Provider offline'));
        await generateBtn.click();
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'Provider offline' }));
        expect(textarea.value).toBe('Currency: 1 Florin ≈ $25 USD');
        expect(generateBtn.disabled).toBe(false);
    });
});
