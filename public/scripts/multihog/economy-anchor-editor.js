import { generateUuid } from './uuid.js';
import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { readStateComponent, commitCampaignValues, registerStateSaveDrain } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { refreshManagedMain } from './main-prompt-runtime.js';
import { refreshPromptConfigurationViews } from './prompt-configuration-views.js';
import { ensureCampaignEconomyAnchor } from './economy-anchor-service.js';
import { extractMemoSection } from './player-xp.js';

export const ECONOMY_ANCHOR_PLACEHOLDER = 'Currency: 1 GP ≈ $100 USD (10 SP = 1 GP)\nBenchmarks: Meal 2 SP | Labor 1 GP/day | Gear 15 GP | Home 500 GP\nTrade Rule: Scale prices proportionally; used goods sell at 30–50%; scarce/illegal 2–3×.';

const MAX_ECONOMY_ANCHOR_CHARS = 2000;
const MAX_ECONOMY_INVENTORY_CHARS = 4000;

export function extractExistingInventoryFromMemo(memo) {
    return String(extractMemoSection(String(memo || ''), 'INVENTORY') || '').trim().slice(0, MAX_ECONOMY_INVENTORY_CHARS);
}

export function formatEconomyAnchorPreview(text) {
    const clean = String(text || '').trim();
    if (!clean) return 'Not set';
    const firstLine = clean.split(/\r?\n/).find(line => line.trim()) || clean;
    const compact = firstLine.replace(/^Currency:\s*/i, '').trim();
    return compact.length > 56 ? `${compact.slice(0, 55)}…` : compact;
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
        view = read('campaign-config', { chatId: target.chatId, fields: ['economyAnchor'] });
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
                    const source = staged;
                    staged = null;
                    const normalized = String(source).replace(/\r\n?/g, '\n').trim().slice(0, MAX_ECONOMY_ANCHOR_CHARS);
                    if (normalized === String(view.value?.economyAnchor || '').trim()) continue;
                    pending = {
                        source,
                        values: { economyAnchor: normalized },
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
                const source = pending.source;
                view = structuredClone(result);
                pending = null;
                await onSaved({ economyAnchor: view.value.economyAnchor, source });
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
        stage(text, delay = 600) {
            assertCurrent();
            if (typeof text !== 'string' || text.length > MAX_ECONOMY_ANCHOR_CHARS * 4) {
                throw new TypeError('A bounded Economy Anchor string is required.');
            }
            if (!pending && !running && staged === null) inspect();
            staged = text;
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
    const nextHeight = Math.max(96, Math.min(320, scrollHeight + 4));
    textarea.style.height = `${nextHeight}px`;
}

export function renderCommittedEconomyAnchor(textarea, text, previewEl = null) {
    const clean = String(text || '');
    const editor = bindings.get(textarea)?.editor();
    if (!editor?.isCurrent() || !editor.hasPending) {
        textarea.value = clean;
    }
    if (previewEl) {
        previewEl.textContent = formatEconomyAnchorPreview(textarea.value);
    }
    autoResizeEconomyAnchorInput(textarea);
}

export function bindEconomyAnchorEditor(textarea, {
    previewEl = null,
    generateBtn = null,
    useInventoryCheckbox = null,
    saved,
    report,
    notify,
    refreshMain = refreshManagedMain,
    refreshViews = () => {
        if (typeof document !== 'undefined') refreshPromptConfigurationViews(document);
    },
    createEditor = createEconomyAnchorEditor,
    generateAnchor = ensureCampaignEconomyAnchor,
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
        previous.detailsEl?.removeEventListener('toggle', previous.toggleListener);
        if (previous.generateBtn && previous.generateListener) {
            previous.generateBtn.removeEventListener('click', previous.generateListener);
        }
    }

    const ensureEditor = () => {
        if (!editor?.isCurrent()) {
            editor = createEditor({
                onError: report,
                onSaved: async result => {
                    if (textarea.value === result.source) textarea.value = result.economyAnchor;
                    if (previewEl) previewEl.textContent = formatEconomyAnchorPreview(result.economyAnchor);
                    autoResizeEconomyAnchorInput(textarea);
                    await refreshMain?.();
                    refreshViews?.();
                    await saved?.(result);
                },
            });
        }
        return editor;
    };

    const inputListener = () => {
        try {
            autoResizeEconomyAnchorInput(textarea);
            ensureEditor().stage(textarea.value, 600);
            if (previewEl) previewEl.textContent = formatEconomyAnchorPreview(textarea.value);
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
            textarea.value = anchor;
            if (previewEl) previewEl.textContent = formatEconomyAnchorPreview(anchor);
            autoResizeEconomyAnchorInput(textarea);
            await saved?.({ economyAnchor: anchor, source: anchor });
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
    detailsEl?.addEventListener('toggle', toggleListener);
    generateBtn?.addEventListener?.('click', generateListener);
    bindings.set(textarea, {
        editor: () => editor,
        inputListener,
        blurListener,
        detailsEl,
        toggleListener,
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
    const generateBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById('rt-economy-anchor-generate-btn'));
    const useInventoryCheckbox = /** @type {HTMLInputElement|null} */ (document.getElementById('rt-economy-anchor-use-inventory'));
    if (!textarea) return;
    const chat = identity();
    if (chat.state !== 'loaded' || !chat.chatId) {
        renderCommittedEconomyAnchor(textarea, '', previewEl);
        textarea.readOnly = true;
        if (generateBtn) generateBtn.disabled = true;
        if (useInventoryCheckbox) useInventoryCheckbox.disabled = true;
        return;
    }
    let anchor = '';
    try {
        anchor = String(read('campaign-config', { chatId: chat.chatId, fields: ['economyAnchor'] })?.value?.economyAnchor || '');
    } catch {
        anchor = '';
    }
    renderCommittedEconomyAnchor(textarea, anchor, previewEl);
    textarea.readOnly = false;
    if (generateBtn) generateBtn.disabled = false;
    if (useInventoryCheckbox) useInventoryCheckbox.disabled = false;
}
