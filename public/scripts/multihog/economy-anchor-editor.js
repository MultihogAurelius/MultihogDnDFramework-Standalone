import { generateUuid } from './uuid.js';
import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { readStateComponent, commitCampaignValues, registerStateSaveDrain } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { refreshManagedMain } from './main-prompt-runtime.js';
import { refreshPromptConfigurationViews } from './prompt-configuration-views.js';
import { ensureCampaignEconomyAnchor } from './economy-anchor-service.js';
import { extractMemoSection } from './player-xp.js';
import {
    ECONOMY_SLOT_DEFAULT_EMOJI,
    ECONOMY_SLOT_DEFAULT_TONE,
    ECONOMY_TIER_SLOTS,
    ECONOMY_TONE_COLORS,
    ECONOMY_TONE_KEYS,
    MAX_ECONOMY_ANCHOR_CHARS,
    formatEconomyAnchorPreview,
    formatEconomyAnchorText,
    formatEconomyNotesText,
    hasEconomySchemaCurrencies,
    normalizeEconomySchema,
    parseAliasesInput,
    parseEconomyNotesText,
    tierAliasesForInput,
} from './economy-anchor-schema.js';

export { formatEconomyAnchorPreview };

export const ECONOMY_ANCHOR_PLACEHOLDER = 'Benchmarks: (1) Basic meal: 2 SP; (2) Day\'s labor: 1 GP; (3) Working gear: 15 GP; (4) Major asset: 500 GP\nTrade Rule: Scale prices proportionally; used goods sell at 30–50%; scarce/illegal 2–3×.';

const MAX_ECONOMY_INVENTORY_CHARS = 4000;

export function extractExistingInventoryFromMemo(memo) {
    return String(extractMemoSection(String(memo || ''), 'INVENTORY') || '').trim().slice(0, MAX_ECONOMY_INVENTORY_CHARS);
}

function stableSchemaKey(schema) {
    return schema ? JSON.stringify(schema) : '';
}

function getSlotRow(tiersEl, slot) {
    if (!tiersEl?.querySelector) return null;
    return tiersEl.querySelector(`.rt-economy-tier-row[data-slot="${slot}"]`);
}

function setToneButtonState(button, tone, slot) {
    if (!button) return;
    const validTone = Object.hasOwn(ECONOMY_TONE_COLORS, tone) ? tone : ECONOMY_SLOT_DEFAULT_TONE[slot];
    const color = ECONOMY_TONE_COLORS[validTone] || ECONOMY_TONE_COLORS.gold;
    if (button.dataset) button.dataset.tone = validTone;
    button.setAttribute?.('data-tone', validTone);
    if (button.style) {
        if (typeof button.style.setProperty === 'function') {
            button.style.setProperty('--rt-econ-tone', color);
        } else {
            button.style.color = color;
        }
    }
    const label = slot === 'high' ? 'High' : slot === 'mid' ? 'Mid' : 'Low';
    if ('title' in button) button.title = `${label} tier badge color: ${validTone} (click to cycle)`;
    button.setAttribute?.('aria-label', `${label} tier color: ${validTone}`);
}

export function writeEconomyTierInputs(tiersEl, schema) {
    if (!tiersEl?.querySelector) return;
    const normalized = normalizeEconomySchema(schema);
    const bySlot = new Map((normalized?.tiers || []).map(tier => [tier.slot, tier]));
    for (const slot of ECONOMY_TIER_SLOTS) {
        const row = getSlotRow(tiersEl, slot);
        if (!row) continue;
        const tier = bySlot.get(slot) || null;
        const emojiEl = row.querySelector?.('[data-field="emoji"]');
        const unitEl = row.querySelector?.('[data-field="unit"]');
        const aliasesEl = row.querySelector?.('[data-field="aliases"]');
        const valueEl = row.querySelector?.('[data-field="value"]');
        const toneBtn = row.querySelector?.('[data-field="tone"]');
        if (emojiEl) emojiEl.value = tier?.emoji || '';
        if (unitEl) unitEl.value = tier?.unit || '';
        if (aliasesEl) aliasesEl.value = tier ? tierAliasesForInput(tier) : '';
        if (valueEl) valueEl.value = tier ? String(tier.value) : '';
        setToneButtonState(toneBtn, tier?.tone || ECONOMY_SLOT_DEFAULT_TONE[slot], slot);
    }
}

export function readEconomyDraftFromControls({ textarea, tiersEl = null, pegEl = null } = {}) {
    const rawNotes = String(textarea?.value ?? '').replace(/\r\n?/g, '\n');
    const usdPeg = String(pegEl?.value ?? '').trim();
    const tiers = [];

    if (tiersEl?.querySelector) {
        for (const slot of ECONOMY_TIER_SLOTS) {
            const row = getSlotRow(tiersEl, slot);
            if (!row) continue;
            const unit = String(row.querySelector?.('[data-field="unit"]')?.value ?? '').trim();
            if (!unit) continue;
            const emojiRaw = String(row.querySelector?.('[data-field="emoji"]')?.value ?? '').trim();
            const rawAliases = String(row.querySelector?.('[data-field="aliases"]')?.value ?? '');
            const { name, aliases } = parseAliasesInput(unit, rawAliases);
            const rawVal = Number(row.querySelector?.('[data-field="value"]')?.value);
            const value = Number.isFinite(rawVal) && rawVal >= 1 ? Math.round(rawVal) : 1;
            const toneBtn = row.querySelector?.('[data-field="tone"]');
            const tone = toneBtn?.dataset?.tone || toneBtn?.getAttribute?.('data-tone') || ECONOMY_SLOT_DEFAULT_TONE[slot];
            tiers.push({
                slot,
                name,
                unit,
                aliases,
                emoji: emojiRaw || ECONOMY_SLOT_DEFAULT_EMOJI[slot],
                value,
                tone,
            });
        }
    }

    if (tiers.length > 0) {
        const { benchmarks, tradeRule } = parseEconomyNotesText(rawNotes);
        const economySchema = normalizeEconomySchema({
            tiers,
            usdPeg,
            benchmarks,
            tradeRule,
        });
        const economyAnchor = formatEconomyAnchorText(economySchema);
        return { economyAnchor, economySchema };
    }

    return {
        economyAnchor: rawNotes.trim().slice(0, MAX_ECONOMY_ANCHOR_CHARS),
        economySchema: null,
    };
}

function setEconomyControlsDisabled(disabled, { tiersEl = null, pegEl = null } = {}) {
    if (pegEl) pegEl.disabled = disabled;
    if (tiersEl?.querySelectorAll) {
        for (const control of tiersEl.querySelectorAll('input, button')) {
            control.disabled = disabled;
        }
    }
}

/** One bounded draft, one inspected campaign-config revision, no mutable settings projection. */
export function createEconomyAnchorEditor({
    identity = getChatIdentity,
    signal = getChatViewSignal,
    read = readStateComponent,
    commit = commitCampaignValues,
    register = registerStateSaveDrain,
    mutationId = generateUuid,
    onSaved = () => {},
    onError = () => {},
} = {}) {
    const { state, chatId } = identity();
    const target = { state, chatId };
    const fence = signal();
    if (target.state !== 'loaded' || !target.chatId) throw new Error('A loaded campaign is required to edit Economy Anchor.');
    let view;
    let staged = null;
    let pending = null;
    let running = null;
    let timer = null;
    let unregister = null;

    const isCurrent = () => !fence.aborted && identity().state === 'loaded' && identity().chatId === target.chatId;
    const assertCurrent = () => {
        if (!isCurrent()) throw Object.assign(new Error('The campaign changed. Reload before editing Economy Anchor.'), { code: 'CHAT_CHANGED' });
    };

    function inspect() {
        view = read('campaign-config', { chatId: target.chatId, fields: ['economyAnchor', 'economySchema'] });
        if (view.scopeId !== target.chatId) throw new Error('The campaign is not loaded.');
        view = structuredClone(view);
    }

    const cancelTimer = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
    };

    function onAbort() {
        cancelTimer();
        staged = null;
        unregister?.();
        unregister = null;
    }

    async function flush() {
        cancelTimer();
        if (running) return running;
        running = (async () => {
            while (pending || staged !== null) {
                assertCurrent();
                if (!pending) {
                    const draft = staged;
                    staged = null;
                    const currentAnchor = String(view.value?.economyAnchor || '').trim();
                    const currentSchema = normalizeEconomySchema(view.value?.economySchema ?? null);

                    let values;
                    if (draft.kind === 'string') {
                        const normalized = String(draft.source).replace(/\r\n?/g, '\n').trim().slice(0, MAX_ECONOMY_ANCHOR_CHARS);
                        const clearSchema = normalized === '' && currentSchema !== null;
                        if (normalized === currentAnchor && !clearSchema) continue;
                        values = clearSchema
                            ? { economyAnchor: normalized, economySchema: null }
                            : { economyAnchor: normalized };
                    } else {
                        const nextAnchor = String(draft.economyAnchor || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_ECONOMY_ANCHOR_CHARS);
                        const nextSchema = normalizeEconomySchema(draft.economySchema ?? null);
                        if (nextAnchor === currentAnchor && stableSchemaKey(nextSchema) === stableSchemaKey(currentSchema)) {
                            continue;
                        }
                        values = { economyAnchor: nextAnchor, economySchema: nextSchema };
                    }

                    pending = {
                        source: draft.source,
                        values,
                        options: {
                            chatId: target.chatId,
                            component: 'campaign-config',
                            expectedRevision: view.revision,
                            mutationId: mutationId(),
                        },
                    };
                }
                const result = await commit(pending.values, pending.options);
                assertCurrent();
                if (result?.scopeId !== target.chatId || result.component !== 'campaign-config'
                    || !Number.isSafeInteger(result.revision) || result.revision < view.revision || result.revision > view.revision + 1
                    || result.value?.economyAnchor !== pending.values.economyAnchor) {
                    throw new Error('Invalid Economy Anchor acknowledgement. Reload before editing.');
                }
                if (Object.hasOwn(pending.values, 'economySchema')) {
                    const ackSchema = normalizeEconomySchema(result.value?.economySchema ?? null);
                    if (stableSchemaKey(ackSchema) !== stableSchemaKey(pending.values.economySchema)) {
                        throw new Error('Invalid Economy Anchor schema acknowledgement. Reload before editing.');
                    }
                }
                const source = pending.source;
                view = structuredClone(result);
                pending = null;
                await onSaved({
                    economyAnchor: view.value.economyAnchor,
                    economySchema: normalizeEconomySchema(view.value?.economySchema ?? null),
                    source,
                });
            }
            cancelTimer();
            unregister?.();
            unregister = null;
            fence.removeEventListener('abort', onAbort);
        })().catch(error => {
            if (isCurrent()) onError(error);
            throw error;
        }).finally(() => {
            running = null;
        });
        return running;
    }

    return {
        isCurrent,
        flush,
        get hasPending() { return Boolean(pending || staged !== null || running); },
        stage(input, delay = 600) {
            assertCurrent();
            let draft;
            if (typeof input === 'string') {
                if (input.length > MAX_ECONOMY_ANCHOR_CHARS * 4) {
                    throw new TypeError('A bounded Economy Anchor string is required.');
                }
                draft = { kind: 'string', source: input };
            } else if (input && typeof input === 'object' && !Array.isArray(input)) {
                const text = String(input.economyAnchor ?? '');
                if (text.length > MAX_ECONOMY_ANCHOR_CHARS * 4) {
                    throw new TypeError('A bounded Economy Anchor string is required.');
                }
                draft = {
                    kind: 'object',
                    source: input.source ?? text,
                    economyAnchor: text,
                    economySchema: input.economySchema ?? null,
                };
            } else {
                throw new TypeError('A bounded Economy Anchor string or draft object is required.');
            }
            if (!pending && !running && staged === null) inspect();
            staged = draft;
            if (!unregister) {
                unregister = register(flush);
                fence.addEventListener('abort', onAbort, { once: true });
            }
            cancelTimer();
            if (delay > 0) timer = setTimeout(() => { void flush().catch(() => {}); }, delay);
        },
    };
}

const bindings = new WeakMap();

export function autoResizeEconomyAnchorInput(textarea) {
    if (!textarea?.style) return;
    textarea.style.height = 'auto';
    const scrollHeight = Number(textarea.scrollHeight || 0);
    if (scrollHeight <= 0) return;
    const nextHeight = Math.max(84, Math.min(280, scrollHeight + 4));
    textarea.style.height = `${nextHeight}px`;
}

export function renderCommittedEconomyAnchor(textarea, text, previewEl = null, { schema = null, tiersEl = null, pegEl = null } = {}) {
    const clean = String(text || '');
    const normalizedSchema = normalizeEconomySchema(schema);
    const hasTiers = hasEconomySchemaCurrencies(normalizedSchema);
    const editor = bindings.get(textarea)?.editor();
    if (!editor?.isCurrent() || !editor.hasPending) {
        if (tiersEl) writeEconomyTierInputs(tiersEl, normalizedSchema);
        if (pegEl) pegEl.value = normalizedSchema?.usdPeg || '';
        textarea.value = hasTiers && tiersEl ? formatEconomyNotesText(normalizedSchema) : clean;
    }
    if (previewEl) {
        previewEl.textContent = formatEconomyAnchorPreview(
            clean || textarea.value,
            hasTiers ? normalizedSchema : null,
        );
    }
    autoResizeEconomyAnchorInput(textarea);
}

export function bindEconomyAnchorEditor(textarea, {
    previewEl = null,
    tiersEl = null,
    pegEl = null,
    generateBtn = null,
    useInventoryCheckbox = null,
    saved,
    report,
    notify,
    refreshMain = refreshManagedMain,
    refreshViews = () => {
        if (typeof document !== 'undefined') refreshPromptConfigurationViews(document);
    },
    refreshRendered,
    createEditor = createEconomyAnchorEditor,
    generateAnchor = ensureCampaignEconomyAnchor,
    read = readStateComponent,
    readTracker = readStateComponent,
    identity = getChatIdentity,
} = {}) {
    if (!textarea) return { async flush() {} };
    let editor;
    let generating = false;
    const previous = bindings.get(textarea);
    if (previous) {
        textarea.removeEventListener('input', previous.inputListener);
        textarea.removeEventListener('blur', previous.blurListener);
        previous.tiersEl?.removeEventListener?.('input', previous.inputListener);
        previous.tiersEl?.removeEventListener?.('click', previous.toneClickListener);
        previous.tiersEl?.removeEventListener?.('focusout', previous.blurListener);
        previous.pegEl?.removeEventListener?.('input', previous.inputListener);
        previous.pegEl?.removeEventListener?.('blur', previous.blurListener);
        previous.detailsEl?.removeEventListener('toggle', previous.toggleListener);
        if (previous.generateBtn && previous.generateListener) {
            previous.generateBtn.removeEventListener('click', previous.generateListener);
        }
    }

    const triggerRefreshRendered = async () => {
        if (refreshRendered) {
            await refreshRendered();
        } else if (typeof document !== 'undefined') {
            const viewMod = await import('./tracker-view.js');
            viewMod.refreshRenderedView?.();
        }
    };

    const hasStructuredControls = Boolean(tiersEl || pegEl);

    const ensureEditor = () => {
        if (!editor?.isCurrent()) {
            editor = createEditor({
                onError: report,
                onSaved: async result => {
                    const hasTiers = hasEconomySchemaCurrencies(result.economySchema);
                    if (!hasStructuredControls && textarea.value === result.source) {
                        textarea.value = result.economyAnchor;
                    }
                    if (previewEl) {
                        previewEl.textContent = formatEconomyAnchorPreview(result.economyAnchor, hasTiers ? result.economySchema : null);
                    }
                    autoResizeEconomyAnchorInput(textarea);
                    await refreshMain?.();
                    refreshViews?.();
                    await triggerRefreshRendered();
                    await saved?.(result);
                },
            });
        }
        return editor;
    };

    const stageCurrentDraft = () => {
        autoResizeEconomyAnchorInput(textarea);
        if (hasStructuredControls) {
            const draft = readEconomyDraftFromControls({ textarea, tiersEl, pegEl });
            ensureEditor().stage({ ...draft, source: textarea.value }, 600);
            if (previewEl) {
                previewEl.textContent = formatEconomyAnchorPreview(draft.economyAnchor, draft.economySchema);
            }
        } else {
            ensureEditor().stage(textarea.value, 600);
            if (previewEl) previewEl.textContent = formatEconomyAnchorPreview(textarea.value);
        }
    };

    const inputListener = () => {
        try {
            stageCurrentDraft();
        } catch (error) {
            report?.(error);
        }
    };

    const toneClickListener = (event) => {
        const btn = event?.target?.closest?.('.rt-economy-tier-tone');
        if (!btn) return;
        const row = btn.closest?.('.rt-economy-tier-row');
        const slot = row?.dataset?.slot || row?.getAttribute?.('data-slot') || 'high';
        const currentTone = btn.dataset?.tone || btn.getAttribute?.('data-tone') || ECONOMY_SLOT_DEFAULT_TONE[slot];
        const currentIndex = ECONOMY_TONE_KEYS.indexOf(currentTone);
        const nextTone = ECONOMY_TONE_KEYS[(currentIndex + 1) % ECONOMY_TONE_KEYS.length];
        setToneButtonState(btn, nextTone, slot);
        try {
            stageCurrentDraft();
        } catch (error) {
            report?.(error);
        }
    };

    const blurListener = () => {
        if (editor?.isCurrent() && editor.hasPending) {
            void editor.flush().catch(() => {});
        }
    };

    const generateListener = async () => {
        if (generating) return;
        const chat = identity();
        if (chat.state !== 'loaded' || !chat.chatId) {
            report?.(new Error('A loaded campaign is required to generate an Economy Anchor.'));
            return;
        }
        generating = true;
        const originalHtml = generateBtn?.innerHTML;
        const originalText = generateBtn?.textContent;
        if (generateBtn) {
            generateBtn.disabled = true;
            if (typeof generateBtn.innerHTML === 'string') {
                generateBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i><span>Generating…</span>';
            } else {
                generateBtn.textContent = 'Generating…';
            }
        }
        try {
            if (editor?.isCurrent() && editor.hasPending) {
                await editor.flush();
            }
            let existingInventory = '';
            if (useInventoryCheckbox?.checked) {
                let memo = '';
                try {
                    memo = String(readTracker('tracker', { chatId: chat.chatId, fields: ['currentMemo'] })?.value?.currentMemo || '');
                } catch {
                    memo = '';
                }
                existingInventory = extractExistingInventoryFromMemo(memo);
                if (!existingInventory) {
                    notify?.('No [INVENTORY] items found in the State Tracker memo; generating from world lore instead.');
                }
            }
            const anchor = await generateAnchor({
                chatId: chat.chatId,
                genre: '',
                existingInventory,
                force: true,
            });
            if (!anchor) {
                report?.(new Error('Model returned an empty Economy Anchor.'));
                return;
            }
            let committedAnchor = anchor;
            let committedSchema = null;
            try {
                const cfg = read('campaign-config', { chatId: chat.chatId, fields: ['economyAnchor', 'economySchema'] });
                if (typeof cfg?.value?.economyAnchor === 'string' && cfg.value.economyAnchor) {
                    committedAnchor = cfg.value.economyAnchor;
                }
                committedSchema = normalizeEconomySchema(cfg?.value?.economySchema ?? null);
            } catch {
                committedSchema = null;
            }
            renderCommittedEconomyAnchor(textarea, committedAnchor, previewEl, {
                schema: committedSchema,
                tiersEl,
                pegEl,
            });
            await triggerRefreshRendered();
            await saved?.({ economyAnchor: committedAnchor, economySchema: committedSchema, source: committedAnchor });
        } catch (error) {
            report?.(error);
        } finally {
            generating = false;
            if (generateBtn) {
                generateBtn.disabled = false;
                if (typeof originalHtml === 'string') {
                    generateBtn.innerHTML = originalHtml;
                } else if (typeof originalText === 'string') {
                    generateBtn.textContent = originalText;
                }
            }
        }
    };

    const detailsEl = typeof textarea.closest === 'function' ? textarea.closest('details') : null;
    const toggleListener = () => {
        if (detailsEl?.open) autoResizeEconomyAnchorInput(textarea);
    };

    textarea.addEventListener('input', inputListener);
    textarea.addEventListener('blur', blurListener);
    tiersEl?.addEventListener?.('input', inputListener);
    tiersEl?.addEventListener?.('click', toneClickListener);
    tiersEl?.addEventListener?.('focusout', blurListener);
    pegEl?.addEventListener?.('input', inputListener);
    pegEl?.addEventListener?.('blur', blurListener);
    detailsEl?.addEventListener('toggle', toggleListener);
    generateBtn?.addEventListener?.('click', generateListener);
    bindings.set(textarea, {
        editor: () => editor,
        inputListener,
        toneClickListener,
        blurListener,
        detailsEl,
        toggleListener,
        tiersEl,
        pegEl,
        generateBtn,
        generateListener,
    });
    return {
        async flush() {
            if (editor?.isCurrent()) await editor.flush();
        },
    };
}

export function syncEconomyAnchorView({ read = readStateComponent, identity = getChatIdentity } = {}) {
    if (typeof document === 'undefined') return;
    const textarea = /** @type {HTMLTextAreaElement|null} */ (document.getElementById('rt-economy-anchor-input'));
    const previewEl = document.getElementById('rt-economy-anchor-preview');
    const tiersEl = document.getElementById('rt-economy-tiers');
    const pegEl = /** @type {HTMLInputElement|null} */ (document.getElementById('rt-economy-anchor-peg'));
    const generateBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('rt-economy-anchor-generate-btn'));
    const useInventoryCheckbox = /** @type {HTMLInputElement|null} */ (document.getElementById('rt-economy-anchor-use-inventory'));
    if (!textarea) return;
    const chat = identity();
    if (chat.state !== 'loaded' || !chat.chatId) {
        renderCommittedEconomyAnchor(textarea, '', previewEl, { schema: null, tiersEl, pegEl });
        textarea.readOnly = true;
        setEconomyControlsDisabled(true, { tiersEl, pegEl });
        if (generateBtn) generateBtn.disabled = true;
        if (useInventoryCheckbox) useInventoryCheckbox.disabled = true;
        return;
    }
    let anchor = '';
    let schema = null;
    try {
        const cfg = read('campaign-config', { chatId: chat.chatId, fields: ['economyAnchor', 'economySchema'] });
        anchor = String(cfg?.value?.economyAnchor || '');
        schema = normalizeEconomySchema(cfg?.value?.economySchema ?? null);
    } catch {
        anchor = '';
        schema = null;
    }
    renderCommittedEconomyAnchor(textarea, anchor, previewEl, { schema, tiersEl, pegEl });
    textarea.readOnly = false;
    setEconomyControlsDisabled(false, { tiersEl, pegEl });
    if (generateBtn) generateBtn.disabled = false;
    if (useInventoryCheckbox) useInventoryCheckbox.disabled = false;
}
