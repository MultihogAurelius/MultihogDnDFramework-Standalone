import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import { onStateViewsChanged } from '../extensions/multihog/src/state/sqlite-state-store.js';
import { applySettingsThemeToPopup, showSettingsConfirmPopup } from '../extensions/multihog/src/ui/settings-popup.js';
import { switchSettingsOverlayTab } from '../extensions/multihog/src/ui/settings-overlay.js';
import { registerPromptConfigurationView } from './prompt-configuration-views.js';
import {
    cartridgeGroupLabel,
    listPromptEntries,
    PROMPT_CATEGORIES,
    searchPromptEntries,
} from './prompt-registry.js';
import { computeLineDiff, renderDiffHtml } from './prompt-library-diff.js';
import {
    createPromptLibraryPersistence,
    isPromptEntryWritable,
    readPromptLibraryState,
} from './prompt-library-controller.js';

const OVERLAY_ID = 'rt-prompt-library-overlay';
const BADGE_ID = 'rpg_tracker_prompt_library_badge';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function approxTokens(text) {
    const chars = String(text || '').length;
    return chars ? Math.ceil(chars / 4) : 0;
}

function renderHighlightedSnippet(snippet, matchStart, matchLength) {
    if (!snippet) return '';
    if (!matchLength) return escapeHtml(snippet);
    const before = snippet.slice(0, matchStart);
    const hit = snippet.slice(matchStart, matchStart + matchLength);
    const after = snippet.slice(matchStart + matchLength);
    return `${escapeHtml(before)}<mark class="rt-pl-mark">${escapeHtml(hit)}</mark>${escapeHtml(after)}`;
}

async function copyTextToClipboard(text) {
    if (globalThis.navigator?.clipboard && globalThis.isSecureContext) {
        await globalThis.navigator.clipboard.writeText(text);
        return true;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } finally { ta.remove(); }
    return ok;
}

function navigateToOriginalSetting(entry, actions, root = globalThis.document) {
    const loc = entry?.originalLocation;
    if (!loc) return;
    if (loc.action === 'control-room' && typeof actions.openControlRoom === 'function') {
        closePromptLibrary();
        actions.openControlRoom();
        return;
    }
    if (loc.action === 'cyoa' && typeof actions.openCyoa === 'function') {
        closePromptLibrary();
        actions.openCyoa();
        return;
    }
    if (loc.action === 'economy-anchor' && typeof actions.openEconomyAnchor === 'function') {
        closePromptLibrary();
        actions.openEconomyAnchor();
        return;
    }
    if (loc.action === 'game-system-wizard' && typeof actions.openGameSystemWizard === 'function') {
        closePromptLibrary();
        actions.openGameSystemWizard();
        return;
    }
    closePromptLibrary();
    if (loc.tabId) switchSettingsOverlayTab(loc.tabId);
    if (!loc.selector || !root?.querySelector) return;
    const target = root.querySelector(loc.selector);
    if (!target) return;
    let parent = target.parentElement;
    while (parent) {
        if (parent.classList?.contains('inline-drawer')) {
            parent.classList.add('open');
            const content = parent.querySelector(':scope > .inline-drawer-content');
            if (content?.style) {
                content.style.display = 'block';
                content.style.height = 'auto';
                content.style.overflow = 'visible';
            }
        }
        if (parent.tagName === 'DETAILS') parent.open = true;
        parent = parent.parentElement;
    }
    target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    target.focus?.();
    target.classList?.add('rt-pl-target-pulse');
    setTimeout(() => target.classList?.remove('rt-pl-target-pulse'), 1800);
}

let activeInstance = null;

/** Updates the modified-count badge inside Customization without mounting the modal. */
export function renderPromptLibraryBadge(root = globalThis.document, { readState = readPromptLibraryState } = {}) {
    const badge = root?.getElementById?.(BADGE_ID);
    if (!badge) return 0;
    try {
        const { state } = readState();
        const entries = listPromptEntries(state);
        const modified = entries.filter(e => e.isModified(state)).length;
        badge.textContent = modified ? `${modified} modified` : 'All stock';
        badge.classList.toggle('is-modified', modified > 0);
        return modified;
    } catch {
        return 0;
    }
}

export function closePromptLibrary() {
    if (!activeInstance) return;
    void activeInstance.requestClose();
}

export function refreshPromptLibrary() {
    activeInstance?.refreshFromStore();
}

/**
 * Opens the centralized Prompt Library authoring workspace.
 * Shares every authoritative value with the original settings editors.
 */
export function openPromptLibrary(actions = {}, {
    root = globalThis.document,
    readState = readPromptLibraryState,
    persistence = createPromptLibraryPersistence(),
    confirm = (title, message, opts) => showSettingsConfirmPopup(title, message, opts),
    notify = (level, message) => globalThis.toastr?.[level]?.(message, 'Prompt Library'),
    identity = getChatIdentity,
    signal = getChatViewSignal,
} = {}) {
    if (activeInstance) {
        activeInstance.refreshFromStore();
        return activeInstance;
    }

    const overlay = root.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.className = 'rt-pl-overlay rt-settings-popup';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Prompt Library');
    applySettingsThemeToPopup(overlay);

    overlay.innerHTML = `
        <div class="rt-pl-backdrop" data-pl-close="1"></div>
        <div class="rt-pl-shell">
            <header class="rt-pl-header">
                <div class="rt-pl-title-wrap">
                    <button type="button" class="menu_button rt-pl-sidebar-toggle" id="rt-pl-sidebar-toggle" aria-label="Toggle prompt list">
                        <i class="fa-solid fa-bars" aria-hidden="true"></i>
                        <span>Prompts</span>
                    </button>
                    <h2 class="rt-pl-title"><i class="fa-solid fa-book-open" aria-hidden="true"></i> Prompt Library</h2>
                    <span class="rt-pl-summary" id="rt-pl-summary"></span>
                </div>
                <button type="button" class="menu_button rt-pl-close-btn" id="rt-pl-close" aria-label="Close Prompt Library">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    <span>Close</span>
                </button>
            </header>
            <div class="rt-pl-toolbar">
                <div class="rt-pl-search-box">
                    <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                    <input type="search" id="rt-pl-search" placeholder="Search names, descriptions, or prompt text (e.g. D&D, Hit Dice, XP, BAB, spell slots, GP)…" autocomplete="off" spellcheck="false" />
                    <button type="button" class="rt-pl-search-clear" id="rt-pl-search-clear" hidden aria-label="Clear search">&times;</button>
                </div>
                <div class="rt-pl-filters" role="group" aria-label="Prompt filters">
                    <button type="button" class="rt-pl-filter-btn active" data-filter="all">All</button>
                    <button type="button" class="rt-pl-filter-btn" data-filter="modified">Modified</button>
                    <button type="button" class="rt-pl-filter-btn" data-filter="cartridge">Cartridge</button>
                    <button type="button" class="rt-pl-filter-btn" data-filter="editable">Editable</button>
                    <button type="button" class="rt-pl-filter-btn" data-filter="readonly">Read-only</button>
                </div>
                <span class="rt-pl-match-count" id="rt-pl-match-count"></span>
            </div>
            <div class="rt-pl-body">
                <aside class="rt-pl-sidebar" id="rt-pl-sidebar" aria-label="Prompt categories"></aside>
                <main class="rt-pl-main" id="rt-pl-main"></main>
            </div>
        </div>
    `;
    root.body.appendChild(overlay);

    const els = {
        summary: overlay.querySelector('#rt-pl-summary'),
        search: overlay.querySelector('#rt-pl-search'),
        searchClear: overlay.querySelector('#rt-pl-search-clear'),
        matchCount: overlay.querySelector('#rt-pl-match-count'),
        sidebar: overlay.querySelector('#rt-pl-sidebar'),
        main: overlay.querySelector('#rt-pl-main'),
        close: overlay.querySelector('#rt-pl-close'),
        sidebarToggle: overlay.querySelector('#rt-pl-sidebar-toggle'),
        filters: [...overlay.querySelectorAll('.rt-pl-filter-btn')],
    };

    let snapshot = readState();
    let entries = listPromptEntries(snapshot.state);
    let selectedId = entries[0]?.id || '';
    let query = '';
    let filter = 'all';
    const collapsedCategories = new Set();
    let draftText = '';
    let draftDirty = false;
    let draftChatId = snapshot.chatId;
    let saving = false;
    let statusState = { kind: 'clean', message: '' };
    let showDiff = false;
    let showPreview = false;
    let showPlaceholders = false;
    let activeSignal = signal();
    let destroyed = false;

    const getSelectedEntry = () => entries.find(e => e.id === selectedId) || entries[0] || null;

    function setStatus(kind, message = '') {
        statusState = { kind, message };
        const badge = overlay.querySelector('#rt-pl-save-status');
        if (!badge) return;
        badge.dataset.status = kind;
        const labels = {
            clean: '',
            dirty: 'Unsaved changes',
            saving: 'Saving…',
            saved: 'Saved',
            error: message || 'Save failed',
            conflict: message || 'Changed elsewhere — reload required',
        };
        badge.textContent = labels[kind] || message;
    }

    function updateMeters() {
        const meter = overlay.querySelector('#rt-pl-meter');
        if (!meter) return;
        const lines = draftText ? draftText.replace(/\r\n?/g, '\n').split('\n').length : 0;
        meter.textContent = `${lines} lines · ${draftText.length.toLocaleString()} chars · ~${approxTokens(draftText).toLocaleString()} tokens`;
    }

    function syncSaveButton() {
        const saveBtn = overlay.querySelector('#rt-pl-btn-save');
        if (saveBtn) {
            const entry = getSelectedEntry();
            const access = isPromptEntryWritable(entry, { campaignLoaded: snapshot.campaignLoaded });
            saveBtn.disabled = saving || !access.writable || !draftDirty;
        }
        const resetBtn = overlay.querySelector('#rt-pl-btn-reset');
        if (resetBtn) {
            const entry = getSelectedEntry();
            const access = isPromptEntryWritable(entry, { campaignLoaded: snapshot.campaignLoaded });
            resetBtn.disabled = saving || !access.writable || !entry?.isModified(snapshot.state);
        }
    }

    function loadEntryDraft(entry) {
        draftText = entry ? entry.getValue(snapshot.state) : '';
        draftDirty = false;
        draftChatId = snapshot.chatId;
        setStatus('clean');
    }

    function renderSidebar() {
        const results = searchPromptEntries(entries, { query, filter }, snapshot.state);
        const totalModified = entries.filter(e => e.isModified(snapshot.state)).length;
        els.summary.textContent = `${entries.length} prompts · ${totalModified} modified`;
        const modifiedBtn = els.filters.find(b => b.dataset.filter === 'modified');
        if (modifiedBtn) modifiedBtn.textContent = totalModified ? `Modified (${totalModified})` : 'Modified';
        els.matchCount.textContent = query || filter !== 'all' ? `${results.length} matching` : '';
        els.searchClear.hidden = !query;

        if (!results.length) {
            els.sidebar.innerHTML = '<div class="rt-pl-empty-list">No prompts match the current search or filter.</div>';
            return;
        }

        const byCategory = new Map();
        for (const item of results) {
            const cat = item.entry.category;
            if (!byCategory.has(cat)) byCategory.set(cat, []);
            byCategory.get(cat).push(item);
        }

        const html = PROMPT_CATEGORIES.filter(cat => byCategory.has(cat.id)).map(cat => {
            const items = byCategory.get(cat.id);
            const modCount = items.filter(i => i.modified).length;
            const collapsed = !query && collapsedCategories.has(cat.id);
            const rows = collapsed ? '' : items.map(({ entry, modified, matchField, snippet, matchStart, matchLength }) => {
                const active = entry.id === selectedId ? ' is-selected' : '';
                const stateBadge = entry.access === 'readonly'
                    ? '<span class="rt-pl-chip rt-pl-chip-readonly">Read-only</span>'
                    : modified
                        ? '<span class="rt-pl-chip rt-pl-chip-modified">Modified</span>'
                        : '<span class="rt-pl-chip rt-pl-chip-stock">Stock</span>';
                const excerpt = query && snippet
                    ? `<div class="rt-pl-item-snippet"><span class="rt-pl-match-tag">${escapeHtml(matchField)}</span> ${renderHighlightedSnippet(snippet, matchStart, matchLength)}</div>`
                    : '';
                return `<button type="button" class="rt-pl-item${active}" data-prompt-id="${escapeHtml(entry.id)}">
                    <div class="rt-pl-item-top">
                        <span class="rt-pl-item-name">${escapeHtml(entry.name)}</span>
                        ${stateBadge}
                    </div>
                    <div class="rt-pl-item-sub">${escapeHtml(entry.subcategory)}</div>
                    ${excerpt}
                </button>`;
            }).join('');

            return `<section class="rt-pl-cat-group" data-category="${cat.id}">
                <button type="button" class="rt-pl-cat-header" data-toggle-cat="${cat.id}" aria-expanded="${!collapsed}">
                    <i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'}" aria-hidden="true"></i>
                    <i class="fa-solid ${cat.icon}" aria-hidden="true"></i>
                    <span class="rt-pl-cat-label">${escapeHtml(cat.label)}</span>
                    ${modCount ? `<span class="rt-pl-cat-mod">${modCount}</span>` : ''}
                    <span class="rt-pl-cat-count">${items.length}</span>
                </button>
                <div class="rt-pl-cat-items">${rows}</div>
            </section>`;
        }).join('');

        els.sidebar.innerHTML = html;
        els.sidebar.querySelectorAll('[data-toggle-cat]').forEach(btn => {
            btn.addEventListener('click', () => {
                const catId = btn.dataset.toggleCat;
                if (collapsedCategories.has(catId)) collapsedCategories.delete(catId);
                else collapsedCategories.add(catId);
                renderSidebar();
            });
        });
        els.sidebar.querySelectorAll('[data-prompt-id]').forEach(btn => {
            btn.addEventListener('click', () => {
                void selectPrompt(btn.dataset.promptId);
            });
        });
    }

    function renderMain() {
        const entry = getSelectedEntry();
        if (!entry) {
            els.main.innerHTML = '<div class="rt-pl-empty-main">Select a prompt from the list to inspect or edit it.</div>';
            return;
        }
        const access = isPromptEntryWritable(entry, { campaignLoaded: snapshot.campaignLoaded });
        const modified = entry.isModified(snapshot.state);
        const scopeLabel = entry.authority.scope === 'global' ? 'Global' : entry.authority.scope === 'campaign' ? 'Campaign' : 'Fixed';
        const statusChip = entry.access === 'readonly'
            ? '<span class="rt-pl-chip rt-pl-chip-readonly">Read-only</span>'
            : modified
                ? '<span class="rt-pl-chip rt-pl-chip-modified">Modified</span>'
                : '<span class="rt-pl-chip rt-pl-chip-stock">Stock default</span>';
        const cartridgeLabel = cartridgeGroupLabel(entry.cartridgeGroup);
        const cartridgeChip = entry.cartridgeGroup
            ? `<span class="rt-pl-chip rt-pl-chip-cartridge" title="${escapeHtml(entry.cartridgeNote || '')}"><i class="fa-solid fa-compact-disc" aria-hidden="true"></i> Cartridge: ${escapeHtml(cartridgeLabel)}</span>`
            : `<span class="rt-pl-chip rt-pl-chip-nocartridge" title="${escapeHtml(entry.cartridgeNote || '')}">Not in cartridge</span>`;

        const readonlyBanner = !access.writable
            ? `<div class="rt-pl-notice"><i class="fa-solid fa-lock" aria-hidden="true"></i> <span>${escapeHtml(access.reason)}</span></div>`
            : '';

        const hasPlaceholders = Array.isArray(entry.placeholders) && entry.placeholders.length > 0;
        const placeholderPanel = showPlaceholders && hasPlaceholders
            ? `<div class="rt-pl-panel rt-pl-placeholders">
                <div class="rt-pl-panel-title">Supported placeholders <small>(click to insert at cursor)</small></div>
                <div class="rt-pl-placeholder-list">
                    ${entry.placeholders.map(p => `<button type="button" class="rt-pl-ph-chip" data-insert-ph="${escapeHtml(p.token)}" title="${escapeHtml(p.description)}">
                        <code>${escapeHtml(p.token)}</code>
                        <span>${escapeHtml(p.description)}</span>
                    </button>`).join('')}
                </div>
            </div>`
            : '';

        let diffPanel = '';
        if (showDiff) {
            const diff = computeLineDiff(entry.getDefault(snapshot.state), draftText);
            diffPanel = `<div class="rt-pl-panel rt-pl-diff-panel">
                <div class="rt-pl-panel-title">Comparison vs. Factory Default</div>
                ${renderDiffHtml(diff, escapeHtml)}
            </div>`;
        }

        let previewPanel = '';
        if (showPreview && typeof entry.preview === 'function') {
            const previewState = entry.authority.kind === 'field'
                ? { ...snapshot.state, [entry.authority.key]: draftText }
                : snapshot.state;
            let previewData;
            try {
                previewData = entry.preview(previewState);
            } catch (error) {
                previewData = { text: `Preview error: ${error.message}`, usesSampleData: false };
            }
            const sampleTag = previewData.usesSampleData
                ? '<span class="rt-pl-chip rt-pl-chip-sample">Representative Example Data</span>'
                : '<span class="rt-pl-chip rt-pl-chip-stock">Live Config Expansion</span>';
            previewPanel = `<div class="rt-pl-panel rt-pl-preview-panel">
                <div class="rt-pl-panel-title">Expanded Preview ${sampleTag} ${previewData.sampleNote ? `<small>${escapeHtml(previewData.sampleNote)}</small>` : ''}</div>
                <pre class="rt-pl-preview-text">${escapeHtml(previewData.text)}</pre>
            </div>`;
        }

        const catLabel = PROMPT_CATEGORIES.find(c => c.id === entry.category)?.label || entry.category;
        els.main.innerHTML = `
            <div class="rt-pl-editor-head">
                <div class="rt-pl-breadcrumb">${escapeHtml(catLabel)} / ${escapeHtml(entry.subcategory)}</div>
                <div class="rt-pl-editor-title-row">
                    <h3>${escapeHtml(entry.name)}</h3>
                    <div class="rt-pl-badges">
                        ${statusChip}
                        <span class="rt-pl-chip rt-pl-chip-scope">${escapeHtml(scopeLabel)}</span>
                        ${cartridgeChip}
                    </div>
                </div>
                <dl class="rt-pl-meta">
                    <div><dt>Purpose</dt><dd>${escapeHtml(entry.purpose)}</dd></div>
                    <div><dt>When sent</dt><dd>${escapeHtml(entry.whenSent)}</dd></div>
                    <div><dt>Conditions</dt><dd>${escapeHtml(entry.dependencies)}</dd></div>
                    ${entry.originalLocation?.label ? `<div><dt>Original location</dt><dd>${escapeHtml(entry.originalLocation.label)}</dd></div>` : ''}
                </dl>
            </div>
            ${readonlyBanner}
            <div class="rt-pl-actions">
                <button type="button" class="menu_button rt-pl-btn-primary" id="rt-pl-btn-save" ${saving || !access.writable || !draftDirty ? 'disabled' : ''}>
                    <i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> Save
                </button>
                <button type="button" class="menu_button" id="rt-pl-btn-copy">
                    <i class="fa-solid fa-copy" aria-hidden="true"></i> Copy Prompt
                </button>
                <button type="button" class="menu_button ${showDiff ? 'active' : ''}" id="rt-pl-btn-diff" ${entry.access === 'readonly' ? 'disabled' : ''}>
                    <i class="fa-solid fa-code-compare" aria-hidden="true"></i> Compare Default
                </button>
                ${typeof entry.preview === 'function' ? `<button type="button" class="menu_button ${showPreview ? 'active' : ''}" id="rt-pl-btn-preview">
                    <i class="fa-solid fa-eye" aria-hidden="true"></i> Preview Expanded
                </button>` : ''}
                ${hasPlaceholders ? `<button type="button" class="menu_button ${showPlaceholders ? 'active' : ''}" id="rt-pl-btn-placeholders">
                    <i class="fa-solid fa-code" aria-hidden="true"></i> Placeholders (${entry.placeholders.length})
                </button>` : ''}
                <button type="button" class="menu_button rt-pl-btn-danger" id="rt-pl-btn-reset" ${saving || !access.writable || !modified ? 'disabled' : ''}>
                    <i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Reset to Default
                </button>
                ${entry.originalLocation?.tabId && entry.access === 'editable' ? `<button type="button" class="menu_button" id="rt-pl-btn-jump">
                    <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i> Original Setting
                </button>` : ''}
                <span class="rt-pl-save-status" id="rt-pl-save-status" data-status="${escapeHtml(statusState.kind)}" role="status" aria-live="polite"></span>
            </div>
            ${placeholderPanel}
            <div class="rt-pl-editor-wrap">
                <textarea id="rt-pl-textarea" class="text_pole rt-pl-textarea" spellcheck="false" ${access.writable ? '' : 'readonly'} aria-label="${escapeHtml(entry.name)}">${escapeHtml(draftText)}</textarea>
                <div class="rt-pl-editor-foot">
                    <span id="rt-pl-meter"></span>
                    <span class="rt-pl-entry-id"><code>${escapeHtml(entry.id)}</code></span>
                </div>
            </div>
            ${diffPanel}
            ${previewPanel}
        `;

        setStatus(statusState.kind, statusState.message);
        updateMeters();

        const textarea = els.main.querySelector('#rt-pl-textarea');
        textarea?.addEventListener('input', () => {
            if (!access.writable) return;
            draftText = textarea.value;
            draftDirty = draftText !== entry.getValue(snapshot.state);
            setStatus(draftDirty ? 'dirty' : 'clean');
            updateMeters();
            syncSaveButton();
        });

        els.main.querySelector('#rt-pl-btn-save')?.addEventListener('click', () => { void saveCurrent(); });
        els.main.querySelector('#rt-pl-btn-copy')?.addEventListener('click', async () => {
            try {
                const ok = await copyTextToClipboard(draftText);
                notify(ok ? 'success' : 'error', ok ? 'Copied prompt to clipboard.' : 'Could not copy prompt.');
            } catch {
                notify('error', 'Could not copy prompt.');
            }
        });
        els.main.querySelector('#rt-pl-btn-diff')?.addEventListener('click', () => { showDiff = !showDiff; renderMain(); });
        els.main.querySelector('#rt-pl-btn-preview')?.addEventListener('click', () => { showPreview = !showPreview; renderMain(); });
        els.main.querySelector('#rt-pl-btn-placeholders')?.addEventListener('click', () => { showPlaceholders = !showPlaceholders; renderMain(); });
        els.main.querySelector('#rt-pl-btn-reset')?.addEventListener('click', () => { void resetCurrent(); });
        els.main.querySelector('#rt-pl-btn-jump')?.addEventListener('click', () => {
            void navigateSafely(entry);
        });
        els.main.querySelectorAll('[data-insert-ph]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (!textarea || !access.writable) return;
                const token = btn.dataset.insertPh || '';
                const start = textarea.selectionStart ?? textarea.value.length;
                const end = textarea.selectionEnd ?? start;
                textarea.value = textarea.value.slice(0, start) + token + textarea.value.slice(end);
                textarea.selectionStart = textarea.selectionEnd = start + token.length;
                textarea.focus();
                draftText = textarea.value;
                draftDirty = draftText !== entry.getValue(snapshot.state);
                setStatus(draftDirty ? 'dirty' : 'clean');
                updateMeters();
                syncSaveButton();
            });
        });
    }

    async function saveCurrent() {
        const entry = getSelectedEntry();
        if (!entry || saving || !draftDirty) return true;
        if (draftChatId !== identity().chatId && entry.authority.scope === 'campaign') {
            setStatus('conflict', 'Chat changed — reload before saving.');
            return false;
        }
        saving = true;
        setStatus('saving');
        syncSaveButton();
        try {
            const result = await persistence.saveEntry(entry, draftText, { root });
            if (destroyed) return true;
            if (result?.detached) {
                setStatus('conflict', 'Campaign changed before save completed.');
                return false;
            }
            snapshot = readState();
            entries = listPromptEntries(snapshot.state);
            draftDirty = false;
            draftText = getSelectedEntry()?.getValue(snapshot.state) ?? draftText;
            setStatus('saved');
            renderSidebar();
            renderMain();
            renderPromptLibraryBadge(root, { readState });
            return true;
        } catch (error) {
            const isConflict = error?.code === 'REVISION_CONFLICT' || error?.status === 409;
            setStatus(isConflict ? 'conflict' : 'error', error?.message || 'Save failed.');
            notify('error', error?.message || 'Could not save prompt.');
            return false;
        } finally {
            saving = false;
            syncSaveButton();
        }
    }

    async function resetCurrent() {
        const entry = getSelectedEntry();
        if (!entry || saving) return;
        const confirmed = await confirm(
            `Reset "${entry.name}"?`,
            `<p style="margin:0;line-height:1.45;">Restore this prompt to its factory default text? Your current customization will be replaced in the authoritative setting.</p>`,
            { okButton: 'Reset to Default', cancelButton: 'Cancel' },
        );
        if (!confirmed || destroyed) return;
        saving = true;
        setStatus('saving');
        syncSaveButton();
        try {
            const result = await persistence.resetEntry(entry, { root });
            if (destroyed || result?.detached) return;
            snapshot = readState();
            entries = listPromptEntries(snapshot.state);
            loadEntryDraft(getSelectedEntry());
            setStatus('saved');
            renderSidebar();
            renderMain();
            renderPromptLibraryBadge(root, { readState });
            notify('success', `Reset "${entry.name}" to factory default.`);
        } catch (error) {
            const isConflict = error?.code === 'REVISION_CONFLICT' || error?.status === 409;
            setStatus(isConflict ? 'conflict' : 'error', error?.message || 'Reset failed.');
            notify('error', error?.message || 'Could not reset prompt.');
        } finally {
            saving = false;
            syncSaveButton();
        }
    }

    async function confirmDiscardIfDirty() {
        if (!draftDirty) return true;
        const saved = await saveCurrent();
        if (saved) return true;
        return Boolean(await confirm(
            'Unsaved Prompt Changes',
            '<p style="margin:0;">Your pending changes could not be saved. Discard them and continue?</p>',
            { okButton: 'Discard Changes', cancelButton: 'Stay Here' },
        ));
    }

    async function selectPrompt(nextId) {
        if (nextId === selectedId) {
            overlay.classList.remove('rt-pl-sidebar-open');
            return;
        }
        if (!(await confirmDiscardIfDirty())) return;
        selectedId = nextId;
        showDiff = false;
        showPreview = false;
        loadEntryDraft(getSelectedEntry());
        overlay.classList.remove('rt-pl-sidebar-open');
        renderSidebar();
        renderMain();
    }

    async function navigateSafely(entry) {
        if (!(await confirmDiscardIfDirty())) return;
        navigateToOriginalSetting(entry, actions, root);
    }

    async function requestClose() {
        if (destroyed) return;
        if (!(await confirmDiscardIfDirty())) return;
        destroyed = true;
        unregisterStateListener();
        unregisterPromptView();
        root.removeEventListener('keydown', onKeydown);
        activeSignal?.removeEventListener?.('abort', onChatAbort);
        overlay.remove();
        if (activeInstance === instance) activeInstance = null;
    }

    function refreshFromStore() {
        if (destroyed) return;
        const nextSnapshot = readState();
        const chatChanged = nextSnapshot.chatId !== snapshot.chatId;
        snapshot = nextSnapshot;
        entries = listPromptEntries(snapshot.state);
        if (!entries.some(e => e.id === selectedId)) selectedId = entries[0]?.id || '';
        const entry = getSelectedEntry();
        if (chatChanged) {
            activeSignal?.removeEventListener?.('abort', onChatAbort);
            activeSignal = signal();
            activeSignal?.addEventListener?.('abort', onChatAbort);
            loadEntryDraft(entry);
            renderMain();
        } else if (!draftDirty) {
            draftText = entry ? entry.getValue(snapshot.state) : '';
            renderMain();
        }
        renderSidebar();
        renderPromptLibraryBadge(root, { readState });
    }

    function onChatAbort() {
        if (draftDirty) {
            setStatus('conflict', 'Chat switched — unsaved draft kept locally until you choose another prompt.');
        }
        refreshFromStore();
    }

    function onKeydown(event) {
        if (event.key === 'Escape' && !root.querySelector('.popup:not(.rt-pl-overlay)')) {
            event.preventDefault();
            event.stopPropagation();
            void requestClose();
        }
    }

    els.search.addEventListener('input', () => {
        query = els.search.value;
        renderSidebar();
    });
    els.searchClear.addEventListener('click', () => {
        query = '';
        els.search.value = '';
        renderSidebar();
        els.search.focus();
    });
    for (const btn of els.filters) {
        btn.addEventListener('click', () => {
            filter = btn.dataset.filter || 'all';
            for (const other of els.filters) other.classList.toggle('active', other === btn);
            renderSidebar();
        });
    }
    els.close.addEventListener('click', () => { void requestClose(); });
    overlay.querySelector('[data-pl-close]')?.addEventListener('click', () => { void requestClose(); });
    els.sidebarToggle.addEventListener('click', () => {
        overlay.classList.toggle('rt-pl-sidebar-open');
    });
    root.addEventListener('keydown', onKeydown);
    activeSignal?.addEventListener?.('abort', onChatAbort);

    const unregisterStateListener = onStateViewsChanged(refreshFromStore);
    const unregisterPromptView = registerPromptConfigurationView(root, 'prompt-library', refreshFromStore);

    loadEntryDraft(getSelectedEntry());
    renderSidebar();
    renderMain();
    renderPromptLibraryBadge(root, { readState });

    const instance = {
        overlay,
        requestClose,
        refreshFromStore,
        selectPrompt,
        saveCurrent,
        resetCurrent,
        getState: () => ({ selectedId, draftText, draftDirty, filter, query, statusState }),
    };
    activeInstance = instance;
    return instance;
}
