import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
    chatId: 'chat-econ-1',
    revision: 3,
    economyAnchor: '',
    economySchema: null,
    commits: [],
    refreshCount: 0,
    viewRefreshes: 0,
    renderedRefreshes: 0,
}));

vi.mock('../../../chat-state-client.js', () => ({
    getChatIdentity: () => (state.chatId ? { state: 'loaded', chatId: state.chatId, revision: 1, loadToken: 'tok-1' } : { state: 'empty', chatId: null }),
    getChatViewSignal: () => new AbortController().signal,
}));

vi.mock('../src/state/sqlite-state-store.js', () => ({
    readStateComponent: (component) => {
        if (component === 'campaign-config') {
            return {
                scopeId: state.chatId,
                revision: state.revision,
                value: {
                    economyAnchor: state.economyAnchor,
                    economySchema: state.economySchema,
                },
            };
        }
        return { scopeId: state.chatId, revision: 1, value: {} };
    },
    commitCampaignValues: vi.fn(async (values, options) => {
        state.commits.push({ values, options });
        state.revision += 1;
        if (Object.hasOwn(values, 'economyAnchor')) state.economyAnchor = values.economyAnchor;
        if (Object.hasOwn(values, 'economySchema')) state.economySchema = values.economySchema;
        return {
            scopeId: options.chatId,
            component: options.component,
            revision: state.revision,
            value: {
                economyAnchor: state.economyAnchor,
                economySchema: state.economySchema,
            },
        };
    }),
    registerStateSaveDrain: () => () => {},
    getCommittedPromptValues: () => ({ economyAnchor: state.economyAnchor, economySchema: state.economySchema }),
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

vi.mock('../../../multihog/tracker-view.js', () => ({
    refreshRenderedView: vi.fn(() => {
        state.renderedRefreshes += 1;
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
    compileEconomyCurrencyMatcher,
    formatEconomyAnchorText,
    normalizeEconomySchema,
    parseAliasesInput,
    parseEconomyNotesText,
} from '../../../multihog/economy-anchor-schema.js';
import {
    buildCharacterEconomyAnchorSection,
    ensureCampaignEconomyAnchor,
} from '../../../multihog/economy-anchor-service.js';
import { buildPanelMarkup } from '../src/ui/panel/panel-markup.js';
import { buildDefaultSettings } from '../src/state/defaults.js';
import { validCreatorFormValue } from '../../../multihog/character-creator-contract.js';

const SAMPLE_TEMPLATE = `<core_rules>\nBase narrator rules.\n</core_rules>`;

function createEventTargetStub(initial = {}) {
    const listeners = new Map();
    return {
        ...initial,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatch(type, event = { type }) {
            for (const fn of listeners.get(type) || []) fn(event);
        },
    };
}

function createTextareaStub(initialValue = '') {
    return createEventTargetStub({ value: initialValue, readOnly: false });
}

function createTiersStub() {
    const slots = ['high', 'mid', 'low'];
    const rows = new Map();
    for (const slot of slots) {
        const toneBtn = {
            dataset: { tone: slot === 'high' ? 'gold' : slot === 'mid' ? 'silver' : 'copper' },
            disabled: false,
            title: '',
            style: { setProperty(k, v) { this[k] = v; } },
            setAttribute(k, v) { if (k === 'data-tone') this.dataset.tone = v; },
            getAttribute(k) { return k === 'data-tone' ? this.dataset.tone : null; },
        };
        const fields = {
            emoji: { value: '', disabled: false },
            unit: { value: '', disabled: false },
            aliases: { value: '', disabled: false },
            value: { value: '', disabled: false },
            tone: toneBtn,
        };
        const row = {
            dataset: { slot },
            getAttribute(k) { return k === 'data-slot' ? slot : null; },
            querySelector(sel) {
                const m = sel.match(/\[data-field="([^"]+)"\]/);
                return m ? fields[m[1]] || null : null;
            },
        };
        toneBtn.closest = sel => (sel === '.rt-economy-tier-row' ? row : null);
        rows.set(slot, { row, fields });
    }
    return createEventTargetStub({
        rows,
        querySelector(sel) {
            const m = sel.match(/data-slot="([^"]+)"/);
            return m ? rows.get(m[1])?.row || null : null;
        },
        querySelectorAll() {
            const all = [];
            for (const { fields } of rows.values()) {
                all.push(fields.emoji, fields.unit, fields.aliases, fields.value, fields.tone);
            }
            return all;
        },
    });
}

describe('Economy Anchor — schema, prompt injection, and State Tracker UI', () => {
    const originalDocument = globalThis.document;

    beforeEach(() => {
        state.chatId = 'chat-econ-1';
        state.revision = 3;
        state.economyAnchor = '';
        state.economySchema = null;
        state.commits = [];
        state.refreshCount = 0;
        state.viewRefreshes = 0;
        state.renderedRefreshes = 0;
    });

    afterEach(() => {
        globalThis.document = originalDocument;
    });

    it('normalizes schema tiers, formats anchor text/previews, and compiles matchers cleanly', () => {
        const schema = normalizeEconomySchema({
            tiers: [
                { slot: 'low', name: 'Shard', unit: 'Shards', aliases: ['Shard', 'shards'], emoji: '🪙', value: 1, tone: 'copper' },
                { slot: 'high', name: 'Silver Mark', unit: 'SM', aliases: ['Silver Marks', 'Mark', 'Marks'], emoji: '💰', value: 10, tone: 'silver' },
            ],
            usdPeg: '1 SM ≈ $10 USD, 1 Shard ≈ $1 USD',
            benchmarks: 'Meal 3 Shards | Labor 1 SM | Shortsword 10 SM | Cottage 500 SM',
            tradeRule: 'Scale proportionally.',
        });

        expect(schema.tiers.map(t => t.slot)).toEqual(['high', 'low']);
        expect(schema.tiers[0].aliases).toEqual(['Silver Marks', 'Mark', 'Marks']);
        expect(schema.tiers[1].aliases).toEqual([]); // dedupes exact match of name/unit

        const anchorText = formatEconomyAnchorText(schema);
        expect(anchorText).toContain('Currency: 💰 Silver Mark (SM) [1 SM = 10 Shards] | 🪙 Shard (Shards) [base unit]; 1 SM ≈ $10 USD, 1 Shard ≈ $1 USD');
        expect(anchorText).toContain('Benchmarks: Meal 3 Shards');
        expect(anchorText).toContain('Trade Rule: Scale proportionally.');

        expect(formatEconomyAnchorPreview(anchorText, schema)).toContain('💰 SM (10) · 🪙 Shards');
        expect(parseAliasesInput('SM', 'Silver Mark, Silver Marks, Mark')).toEqual({
            name: 'Silver Mark',
            aliases: ['Silver Marks', 'Mark'],
        });
        expect(parseEconomyNotesText('Benchmarks: Meal 3 Shards\nTrade Rule: Used goods 30–50%.')).toEqual({
            benchmarks: 'Meal 3 Shards',
            tradeRule: 'Used goods 30–50%.',
        });

        const matcher = compileEconomyCurrencyMatcher(schema);
        expect(matcher.matchBareCurrencyLine('💰 11 SM')).toMatchObject({ matched: true, totalBase: 110, emoji: '💰', amountText: '11 SM' });
        expect(matcher.matchBareCurrencyLine('🪙 35 Shards')).toMatchObject({ matched: true, totalBase: 35, emoji: '🪙', amountText: '35 Shards' });
        expect(matcher.matchBareCurrencyLine('Crystal Shard').matched).toBe(false);
        expect(matcher.matchBareCurrencyLine('Rope, 50 ft').matched).toBe(false);
        expect(matcher.formatTotal(145)).toMatchObject({ text: '14 SM, 5 Shards', emoji: '💰', color: '#c0c0c0' });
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

    it('renders the structured tier slots and persisted Economy Anchor in State Tracker markup', () => {
        const emptyHtml = buildPanelMarkup({
            settings: { currentMemo: '', enabled: true, economyAnchor: '', economySchema: null },
            agentPanelCollapsedClass: '',
            ui: { trackerCollapsed: false, agentCollapsed: false, agentSettingsOpen: false },
        });
        expect(emptyHtml).toContain('id="rt-economy-anchor-bar"');
        expect(emptyHtml).toContain('id="rt-economy-tiers"');
        expect(emptyHtml).toContain('data-slot="high"');
        expect(emptyHtml).toContain('data-slot="mid"');
        expect(emptyHtml).toContain('data-slot="low"');
        expect(emptyHtml).toContain('id="rt-economy-anchor-peg"');
        expect(emptyHtml).toContain('id="rt-economy-anchor-input"');
        expect(emptyHtml).toContain(`placeholder="${ECONOMY_ANCHOR_PLACEHOLDER}"`);
        expect(emptyHtml).toContain('id="rt-economy-anchor-preview">Not set</span>');
        expect(emptyHtml).toContain('id="rt-economy-anchor-use-inventory"');
        expect(emptyHtml).toContain('id="rt-economy-anchor-generate-btn"');

        const persistedSchema = {
            version: 1,
            tiers: [{ slot: 'high', name: 'Scudo', unit: 'Scudo', aliases: ['Scudi'], emoji: '💰', value: 1, prefix: false, tone: 'gold' }],
            usdPeg: '1 Scudo ≈ $50 USD',
            benchmarks: 'Meal 1/5 Scudo | Labor 2 Scudi/day | Rapier 12 Scudi | Townhouse 400 Scudi',
            tradeRule: 'Scale proportionally.',
        };
        const persisted = formatEconomyAnchorText(persistedSchema);
        const filledHtml = buildPanelMarkup({
            settings: { currentMemo: '', enabled: true, economyAnchor: persisted, economySchema: persistedSchema },
            agentPanelCollapsedClass: '',
            ui: { trackerCollapsed: false, agentCollapsed: false, agentSettingsOpen: false },
        });
        expect(filledHtml).toContain('value="Scudo"');
        expect(filledHtml).toContain('value="1 Scudo ≈ $50 USD"');
        expect(filledHtml).toContain('Benchmarks: Meal 1/5 Scudo');
        expect(filledHtml).toContain(`id="rt-economy-anchor-preview">${formatEconomyAnchorPreview(persisted, persistedSchema)}</span>`);
    });

    it('commits structured tier edits and tone cycling atomically and refreshes rendered inventory view', async () => {
        const textarea = createTextareaStub('Benchmarks: Meal 3 Shards\nTrade Rule: Scale proportionally.');
        const preview = { textContent: 'Not set' };
        const tiersEl = createTiersStub();
        const pegEl = createEventTargetStub({ value: '1 SM ≈ $10 USD', disabled: false });
        globalThis.document = /** @type {any} */ ({
            getElementById(id) {
                if (id === 'rt-economy-anchor-input') return textarea;
                if (id === 'rt-economy-anchor-preview') return preview;
                if (id === 'rt-economy-tiers') return tiersEl;
                if (id === 'rt-economy-anchor-peg') return pegEl;
                return null;
            },
        });

        const binding = bindEconomyAnchorEditor(textarea, {
            previewEl: preview,
            tiersEl,
            pegEl,
        });

        const high = tiersEl.rows.get('high').fields;
        const low = tiersEl.rows.get('low').fields;
        high.emoji.value = '💰';
        high.unit.value = 'SM';
        high.aliases.value = 'Silver Mark, Marks';
        high.value.value = '10';
        low.emoji.value = '🪙';
        low.unit.value = 'Shards';
        low.aliases.value = 'Shard';
        low.value.value = '1';

        tiersEl.dispatch('input');
        await binding.flush();

        expect(state.commits).toHaveLength(1);
        expect(state.commits[0].options.component).toBe('campaign-config');
        expect(state.commits[0].options.chatId).toBe('chat-econ-1');
        expect(state.commits[0].options.expectedRevision).toBe(3);
        expect(state.commits[0].values.economySchema.tiers).toHaveLength(2);
        expect(state.commits[0].values.economySchema.tiers[0]).toMatchObject({
            slot: 'high',
            unit: 'SM',
            name: 'Silver Mark',
            aliases: ['Marks'],
            emoji: '💰',
            value: 10,
            tone: 'gold',
        });
        expect(state.commits[0].values.economyAnchor).toContain('Silver Mark (SM)');
        expect(state.refreshCount).toBe(1);
        expect(state.viewRefreshes).toBe(1);
        expect(state.renderedRefreshes).toBe(1);
        expect(preview.textContent).toContain('💰 SM (10) · 🪙 Shards');

        // Cycle high tier tone (gold -> silver)
        tiersEl.dispatch('click', {
            target: {
                closest: sel => (sel === '.rt-economy-tier-tone' ? high.tone : null),
            },
        });
        await binding.flush();
        expect(state.economySchema.tiers[0].tone).toBe('silver');
        expect(high.tone.dataset.tone).toBe('silver');

        // syncEconomyAnchorView reflects committed campaign state (and clears/locks when unloaded)
        syncEconomyAnchorView();
        expect(high.unit.value).toBe('SM');
        expect(pegEl.value).toBe('1 SM ≈ $10 USD');
        expect(textarea.readOnly).toBe(false);
        expect(pegEl.disabled).toBe(false);

        state.chatId = null;
        syncEconomyAnchorView();
        expect(high.unit.value).toBe('');
        expect(pegEl.value).toBe('');
        expect(textarea.value).toBe('');
        expect(textarea.readOnly).toBe(true);
        expect(pegEl.disabled).toBe(true);
        expect(high.unit.disabled).toBe(true);
    });

    it('keeps plain-text fallback commits working when tier controls are absent', async () => {
        const textarea = createTextareaStub('');
        const preview = { textContent: 'Not set' };
        const binding = bindEconomyAnchorEditor(textarea, { previewEl: preview });

        const updatedAnchor = 'Currency: 1 Shell ≈ $5 USD\nBenchmarks: Ration 2 Shells | Labor 15 Shells/day | Rifle 80 Shells | Rig 4,000 Shells\nTrade Rule: Used goods sell at 30–50%; scarce/illegal 2–3×.';
        textarea.value = updatedAnchor;
        textarea.dispatch('input');
        await binding.flush();

        expect(state.commits).toHaveLength(1);
        expect(state.commits[0].values).toEqual({ economyAnchor: updatedAnchor });
        expect(preview.textContent).toBe('1 Shell ≈ $5 USD');
        expect(buildManagedMainPrompt(SAMPLE_TEMPLATE, { economyAnchor: state.economyAnchor })).toContain('1 Shell ≈ $5 USD');
    });

    it('ensureCampaignEconomyAnchor reuses existing anchor, commits { economyAnchor, economySchema }, and retries transient errors', async () => {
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
        const markSchema = {
            version: 1,
            tiers: [{ slot: 'high', name: 'Mark', unit: 'Mark', aliases: ['Marks'], emoji: '💰', value: 1, prefix: false, tone: 'silver' }],
            usdPeg: '1 Mark ≈ $10 USD',
            benchmarks: 'Meal 1 Mark',
            tradeRule: 'Scale proportionally.',
        };
        const generated = await ensureCampaignEconomyAnchor({
            chatId: 'chat-econ-1',
            genre: '',
            premise: 'Frontier dock',
            connectionSettings: { connectionSource: 'default' },
            generate: vi.fn(async () => {
                attempts += 1;
                if (attempts === 1) throw new Error('Temporary disconnect');
                return { economyAnchor: 'Currency: 1 Mark ≈ $10 USD', economySchema: markSchema };
            }),
            syncView: vi.fn(),
            refreshRendered: vi.fn(),
        });
        expect(attempts).toBe(2);
        expect(generated).toBe('Currency: 1 Mark ≈ $10 USD');
        expect(state.economyAnchor).toBe('Currency: 1 Mark ≈ $10 USD');
        expect(state.economySchema).toEqual(markSchema);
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
            refreshRendered: vi.fn(),
        });
        expect(genForced).toHaveBeenCalledWith(expect.objectContaining({
            existingInventory: 'Funds: 14 Iron Tokens\n- Rusty Wrench',
        }));
        expect(forced).toBe('Currency: 1 Iron Token ≈ $2 USD');
        expect(state.economyAnchor).toBe('Currency: 1 Iron Token ≈ $2 USD');
        expect(state.economySchema).toBeNull();
    });

    it('Generate Anchor button hydrates structured tier slots, optionally passes [INVENTORY], and preserves state on error', async () => {
        const memoText = '[TIME]\nDay 1\n[/TIME]\n\n[INVENTORY]\nCurrency: 42 Brass Cogs\n- Brass Spyglass\n- Leather Satchel\n[/INVENTORY]';
        expect(extractExistingInventoryFromMemo(memoText)).toBe('Currency: 42 Brass Cogs\n- Brass Spyglass\n- Leather Satchel');
        expect(extractExistingInventoryFromMemo('[TIME]\nDay 1\n[/TIME]')).toBe('');

        const textarea = createTextareaStub('Currency: 1 Old Coin ≈ $1 USD');
        const preview = { textContent: '1 Old Coin ≈ $1 USD' };
        const tiersEl = createTiersStub();
        const pegEl = createEventTargetStub({ value: '', disabled: false });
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
        const cogSchema = {
            version: 1,
            tiers: [{ slot: 'high', name: 'Brass Cog', unit: 'Cogs', aliases: ['Cog', 'Brass Cogs'], emoji: '⚙️', value: 1, prefix: false, tone: 'copper' }],
            usdPeg: '1 Brass Cog ≈ $5 USD',
            benchmarks: 'Meal 1 Cog',
            tradeRule: 'Scale proportionally.',
        };
        const generateAnchor = vi.fn(async () => {
            state.economyAnchor = formatEconomyAnchorText(cogSchema);
            state.economySchema = cogSchema;
            return state.economyAnchor;
        });
        const notify = vi.fn();
        const report = vi.fn();
        globalThis.document = /** @type {any} */ ({ getElementById: () => null });

        bindEconomyAnchorEditor(textarea, {
            previewEl: preview,
            tiersEl,
            pegEl,
            generateBtn,
            useInventoryCheckbox,
            generateAnchor,
            readTracker: () => ({ scopeId: 'chat-econ-1', revision: 1, value: { currentMemo: memoText } }),
            notify,
            report,
        });

        await generateBtn.click();
        expect(generateAnchor).toHaveBeenCalledWith({
            chatId: 'chat-econ-1',
            genre: '',
            existingInventory: 'Currency: 42 Brass Cogs\n- Brass Spyglass\n- Leather Satchel',
            force: true,
        });
        expect(tiersEl.rows.get('high').fields.unit.value).toBe('Cogs');
        expect(tiersEl.rows.get('high').fields.emoji.value).toBe('⚙️');
        expect(pegEl.value).toBe('1 Brass Cog ≈ $5 USD');
        expect(textarea.value).toBe('Benchmarks: Meal 1 Cog\nTrade Rule: Scale proportionally.');
        expect(preview.textContent).toContain('⚙️ Cogs');
        expect(state.renderedRefreshes).toBe(1);
        expect(generateBtn.disabled).toBe(false);
        expect(generateBtn.innerHTML).toBe('<span>Generate Anchor</span>');
        expect(notify).not.toHaveBeenCalled();

        // Error: reports failure and keeps existing values intact
        generateAnchor.mockRejectedValueOnce(new Error('Provider offline'));
        await generateBtn.click();
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'Provider offline' }));
        expect(tiersEl.rows.get('high').fields.unit.value).toBe('Cogs');
        expect(generateBtn.disabled).toBe(false);
    });
});
