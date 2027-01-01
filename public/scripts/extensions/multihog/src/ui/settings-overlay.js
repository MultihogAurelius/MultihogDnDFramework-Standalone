/**
 * settings-overlay.js — Multihog: RPG & Agentic World Sim
 *
 * External (floating) settings window with a left tab rail.
 * Directionally based on the Fatbody full-screen overlay prototype, but sized
 * as a centered panel rather than a literal fullscreen takeover.
 *
 * The extensions-panel stub keeps a short entry point; the full settings.html
 * markup is injected here once at init — before index.js binds controls by ID.
 *
 * Imports: owning first-party global configuration, FOLDER_NAME via deps
 * Imported by: index.js
 */

import { readStateComponent, commitGlobalValues } from '../state/sqlite-state-store.js';
import { CAMPAIGN_REQUIRED_SETTINGS_TABS, isChatLoaded, createNoChatBanner } from '../../../../multihog/no-chat-gate.js';
import { registerPromptConfigurationView } from '../../../../multihog/prompt-configuration-views.js';
import { syncOpenSettingsPopupsTheme } from './settings-popup.js';
import {
    clearSettingsSearch,
    handleSettingsSearchKeydown,
    installSettingsSearch,
} from './settings-search.js';

/** @type {{ id: string, icon: string, label: string, match?: RegExp }[]} */
const TAB_DEFS = [
    { id: 'general', icon: 'fa-gears', label: 'General & UI', match: /General\s*&\s*UI/i },
    { id: 'connections', icon: 'fa-plug', label: 'Connections', match: /Connections/i },
    { id: 'gamesystems', icon: 'fa-dice-d20', label: 'Game Settings', match: /Game Settings/i },
    { id: 'statetracker', icon: 'fa-brain', label: 'State Tracker', match: /State Tracker/i },
    { id: 'customization', icon: 'fa-sliders', label: 'Customization', match: /Customization/i },
    { id: 'portraits', icon: 'fa-image', label: 'Portraits' },
    { id: 'agent', icon: 'fa-route', label: 'Lorebook Agent', match: /Lorebook Agent/i },
    { id: 'maparchitect', icon: 'fa-map', label: 'Persistent Local Maps', match: /Persistent Local Maps/i },
    { id: 'worldprog', icon: 'fa-globe', label: 'World Progression', match: /World Progression/i },
    { id: 'companion', icon: 'fa-comments', label: 'Adventure Companion', match: /Adventure Companion/i },
];

let _lastTab = 'general';
let _folderName = 'SillyTavern-MultihogDnDFramework';
let appearanceSaving = false;
let readUpdateDialogPreference;

/**
 * @returns {'dark'|'light'}
 */
export function getSettingsOverlayAppearance() {
    const view = readStateComponent('global-config', { fields: ['settingsOverlayAppearance'] });
    const raw = String(view.value.settingsOverlayAppearance || 'light').toLowerCase();
    return raw === 'dark' ? 'dark' : 'light';
}

/**
 * Apply locked dark/light chrome to the overlay (never inherits ST / tracker theme colors).
 * @param {'dark'|'light'} [mode]
 */
export function applySettingsOverlayAppearance(mode) {
    const overlay = document.getElementById('rt-settings-overlay');
    if (!overlay) return;
    const resolved = mode === 'light' || mode === 'dark' ? mode : getSettingsOverlayAppearance();
    overlay.classList.remove('rt-so-mode-dark', 'rt-so-mode-light');
    overlay.classList.add(`rt-so-mode-${resolved}`);
    overlay.querySelectorAll('.rt-so-appearance-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === resolved);
    });
    syncOpenSettingsPopupsTheme(resolved);
}

/**
 * Persist + apply locked settings-window appearance.
 * @param {'dark'|'light'} mode
 */
export async function setSettingsOverlayAppearance(mode) {
    if (mode !== 'light' && mode !== 'dark') throw new TypeError('Choose Light or Dark settings appearance.');
    if (appearanceSaving) throw new Error('Settings appearance is already saving.');
    const view = readStateComponent('global-config', { fields: ['settingsOverlayAppearance'] });
    const overlay = document.getElementById('rt-settings-overlay');
    const buttons = [...(overlay?.querySelectorAll('.rt-so-appearance-btn') || [])].map(button => [button, button.disabled]);
    appearanceSaving = true;
    for (const [button] of buttons) button.disabled = true;
    try {
        const acknowledged = await commitGlobalValues({ settingsOverlayAppearance: mode }, { expectedRevision: view.revision });
        if (document.getElementById('rt-settings-overlay') === overlay) applySettingsOverlayAppearance(mode);
        return acknowledged;
    } finally {
        appearanceSaving = false;
        for (const [button, disabled] of buttons) button.disabled = disabled;
    }
}

/**
 * Appearance toggle pinned to the top of the General & UI tab.
 * @param {HTMLElement} tabsHost
 */
function installAppearanceToggle(tabsHost) {
    const general = tabsHost.querySelector('.rt-settings-tab[data-tab="general"]');
    if (!(general instanceof HTMLElement)) return;
    if (general.querySelector('.rt-so-appearance-bar')) return;

    const bar = document.createElement('div');
    bar.className = 'rt-so-appearance-bar';
    bar.innerHTML = `
        <div class="rt-so-appearance-label">
            <span>Settings window appearance</span>
            <i class="fa-solid fa-circle-question" title="Locked Dark / Light chrome for this settings window only. Prevents SillyTavern / tracker theme colors from making the menu unreadable."></i>
        </div>
        <div class="rt-so-appearance-seg" role="group" aria-label="Settings window appearance">
            <button type="button" class="rt-so-appearance-btn" data-mode="dark"><i class="fa-solid fa-moon"></i> Dark</button>
            <button type="button" class="rt-so-appearance-btn" data-mode="light"><i class="fa-solid fa-sun"></i> Light</button>
        </div>`;
    general.insertBefore(bar, general.firstChild);

    const updateCard = general.querySelector('.rt-so-update-card');
    if (updateCard) bar.after(updateCard);

    bar.querySelectorAll('.rt-so-appearance-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            void setSettingsOverlayAppearance(btn.dataset.mode === 'light' ? 'light' : 'dark').catch(error => {
                console.error('[Multihog] Settings appearance was not saved:', error);
                globalThis.toastr?.error('Settings appearance was not saved. Reload before retrying.', 'Settings');
            });
        });
    });
    applySettingsOverlayAppearance(getSettingsOverlayAppearance());
}

/** Soft night gradient for the panel chrome (not a fullscreen stage). */
function backgroundSvg() {
    return `
<svg class="rt-so-bg-svg" viewBox="0 0 960 640" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="rtso-sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0a0e18"/>
      <stop offset="0.55" stop-color="#151222"/>
      <stop offset="1" stop-color="#1c1410"/>
    </linearGradient>
    <radialGradient id="rtso-glow" cx="0.72" cy="0.28" r="0.55">
      <stop offset="0" stop-color="#ff9a2a" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#e0561a" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="960" height="640" fill="url(#rtso-sky)"/>
  <ellipse cx="700" cy="180" rx="320" ry="220" fill="url(#rtso-glow)"/>
  <path d="M0,520 L120,500 L260,518 L400,492 L560,516 L720,490 L960,520 L960,640 L0,640 Z" fill="#06070c" opacity="0.9"/>
</svg>`;
}

/**
 * Map a primary settings drawer to a tab id via its header label.
 * @param {Element} drawer
 */
function resolveTabId(drawer) {
    const label = drawer.querySelector(':scope > .inline-drawer-toggle b')?.textContent?.trim() || '';
    const hit = TAB_DEFS.find(t => t.match?.test(label));
    return hit?.id || null;
}

/**
 * @param {HTMLElement} tabsHost
 * @param {string} tabId
 * @returns {HTMLElement}
 */
function ensureTabPane(tabsHost, tabId) {
    let tab = tabsHost.querySelector(`.rt-settings-tab[data-tab="${tabId}"]`);
    if (!tab) {
        tab = document.createElement('div');
        tab.className = 'rt-settings-tab';
        tab.dataset.tab = tabId;
        tabsHost.appendChild(tab);
    }
    const def = TAB_DEFS.find(t => t.id === tabId);
    tab.dataset.tabLabel = def?.label || tabId;
    return tab;
}

/**
 * Expand the top-level drawer inside a tab so its content is immediately usable.
 * @param {HTMLElement} tab
 */
function expandPrimaryDrawer(tab) {
    const drawer = tab.querySelector(':scope > .inline-drawer');
    if (!drawer) return;
    drawer.classList.add('open');
    const content = drawer.querySelector(':scope > .inline-drawer-content');
    if (content instanceof HTMLElement) {
        content.style.display = 'block';
        content.style.overflow = 'visible';
        content.style.height = 'auto';
    }
}

/**
 * Build the floating settings window and inject settings markup into tab panes.
 * Must run BEFORE index.js binds settings controls by ID.
 *
 * @param {string} settingsHtml - rendered settings.html
 * @param {{ folderName?: string, readUpdateDialogPreference?: () => boolean }} [opts]
 */
export function initSettingsOverlay(settingsHtml, opts = {}) {
    readUpdateDialogPreference = opts.readUpdateDialogPreference;
    if (opts.folderName) _folderName = opts.folderName;

    document.getElementById('rt-settings-overlay')?.remove();

    const host = document.createElement('div');
    host.innerHTML = settingsHtml;
    const settingsRoot = host.querySelector('.rpg-tracker-settings');
    if (!settingsRoot) {
        console.warn('[RPG Tracker] settings-overlay: .rpg-tracker-settings missing from markup');
        return;
    }

    const frameworkContent = settingsRoot.querySelector(':scope > .inline-drawer > .inline-drawer-content')
        || settingsRoot;
    const tabsHost = document.createElement('div');
    tabsHost.className = 'rpg-tracker-settings rt-so-settings-root';

    for (const section of [...frameworkContent.children]) {
        if (!(section instanceof HTMLElement)) continue;
        const isDrawer = section.classList.contains('inline-drawer');
        const tabId = isDrawer ? resolveTabId(section) : section.dataset.settingsTab;
        const tab = ensureTabPane(tabsHost, tabId || 'general');
        tab.appendChild(section);
        if (isDrawer && tabId) expandPrimaryDrawer(tab);
    }

    const overlay = document.createElement('div');
    overlay.id = 'rt-settings-overlay';
    overlay.className = 'rt-settings-overlay';
    overlay.setAttribute('data-custom-inline-drawers', '');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = `
        <div class="rt-so-dim" data-rt-so-close="1"></div>
        <div class="rt-so-panel" role="dialog" aria-modal="true" aria-label="Multihog: RPG & Agentic World Sim Settings">
            <div class="rt-so-bg">${backgroundSvg()}</div>
            <div class="rt-so-header">
                <div class="rt-so-title"><i class="fa-solid fa-dungeon"></i> Multihog: RPG & Agentic World Sim — Settings</div>
                <div class="rt-so-search">
                    <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                    <input type="search" id="rt-so-search-input" placeholder="Search settings…" autocomplete="off" spellcheck="false" aria-label="Search settings" />
                    <button type="button" id="rt-so-search-clear" class="rt-so-search-clear" hidden title="Clear search" aria-label="Clear search">&times;</button>
                </div>
                <button type="button" id="rt-so-close" class="menu_button interactable" title="Close (Esc)">✕</button>
            </div>
            <div class="rt-so-body">
                <nav class="rt-so-tabs" aria-label="Settings sections"></nav>
                <div class="rt-so-content">
                    <div class="rt-so-search-empty" hidden role="status" aria-live="polite"></div>
                </div>
            </div>
        </div>`;

    const nav = overlay.querySelector('.rt-so-tabs');
    for (const t of TAB_DEFS) {
        // Only show tabs that have content.
        if (!tabsHost.querySelector(`.rt-settings-tab[data-tab="${t.id}"]`)) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rt-so-tab-btn';
        btn.dataset.tab = t.id;
        btn.setAttribute('aria-label', t.label);
        btn.title = t.label;
        btn.innerHTML = `<i class="fa-solid ${t.icon}" aria-hidden="true"></i><span>${t.label}</span><span class="rt-so-tab-count" hidden></span>`;
        nav.appendChild(btn);
    }

    overlay.querySelector('.rt-so-content').appendChild(tabsHost);
    installAppearanceToggle(tabsHost);
    document.body.appendChild(overlay);
    applySettingsOverlayAppearance(getSettingsOverlayAppearance());
    installSettingsSearch(overlay, { onCleared: () => switchSettingsOverlayTab(_lastTab) });

    overlay.querySelectorAll('.rt-so-tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => switchSettingsOverlayTab(btn.dataset.tab));
    });
    overlay.querySelectorAll('.rt-customization-guide [data-jump-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const tabId = btn.dataset.jumpTab;
            clearSettingsSearch(overlay);
            switchSettingsOverlayTab(tabId);
            overlay.querySelector('.rt-so-content').scrollTop = 0;
            overlay.querySelector('.rt-so-tab-active')?.focus();
        });
    });
    overlay.querySelector('#rt-so-close')?.addEventListener('click', closeSettingsOverlay);
    overlay.querySelector('.rt-so-dim')?.addEventListener('click', closeSettingsOverlay);

    if (!globalThis.__rtSettingsOverlayEscBound) {
        globalThis.__rtSettingsOverlayEscBound = true;
        document.addEventListener('keydown', (e) => {
            const open = document.getElementById('rt-settings-overlay');
            handleSettingsSearchKeydown(e, open, {
                close: closeSettingsOverlay,
                restoreTab: () => switchSettingsOverlayTab(_lastTab),
            });
        });
    }

    installPanelDrag(overlay);
    switchSettingsOverlayTab(_lastTab);
}

function isCompactSettingsViewport() {
    return typeof window !== 'undefined'
        && !!window.matchMedia?.('(max-width: 720px)')?.matches;
}

/**
 * Clear drag-pinned coords so flex/safe-area centering can place the panel again.
 * @param {HTMLElement} overlay
 */
function resetSettingsPanelGeometry(overlay) {
    const panel = overlay.querySelector('.rt-so-panel');
    if (!(panel instanceof HTMLElement)) return;
    panel.style.left = '';
    panel.style.top = '';
    panel.style.transform = '';
    panel.style.width = '';
    panel.style.height = '';
    panel.classList.remove('rt-so-panel-positioned', 'rt-so-panel-dragging');
}

/**
 * Lightweight drag by header so the window feels external/detached.
 * Disabled on compact/mobile viewports (near-fullscreen sheet).
 * @param {HTMLElement} overlay
 */
function installPanelDrag(overlay) {
    const panel = overlay.querySelector('.rt-so-panel');
    const header = overlay.querySelector('.rt-so-header');
    if (!(panel instanceof HTMLElement) || !(header instanceof HTMLElement)) return;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    header.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('button, input, textarea, .rt-so-search')) return;
        if (isCompactSettingsViewport()) return;
        const rect = panel.getBoundingClientRect();
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;
        panel.style.left = `${origLeft}px`;
        panel.style.top = `${origTop}px`;
        panel.style.transform = 'none';
        panel.classList.add('rt-so-panel-positioned', 'rt-so-panel-dragging');
        header.setPointerCapture?.(e.pointerId);
    });

    header.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const maxL = Math.max(8, window.innerWidth - panel.offsetWidth - 8);
        const maxT = Math.max(8, window.innerHeight - panel.offsetHeight - 8);
        panel.style.left = `${Math.min(maxL, Math.max(8, origLeft + dx))}px`;
        panel.style.top = `${Math.min(maxT, Math.max(8, origTop + dy))}px`;
    });

    const endDrag = () => {
        dragging = false;
        panel.classList.remove('rt-so-panel-dragging');
    };
    header.addEventListener('pointerup', endDrag);
    header.addEventListener('pointercancel', endDrag);

    if (!globalThis.__rtSettingsOverlayResizeBound) {
        globalThis.__rtSettingsOverlayResizeBound = true;
        window.addEventListener('resize', () => {
            const open = document.getElementById('rt-settings-overlay');
            if (open?.classList.contains('rt-so-open') && isCompactSettingsViewport()) {
                resetSettingsPanelGeometry(open);
            }
        });
    }
}

/**
 * Gate campaign-scoped settings tabs when no chat is loaded while leaving
 * global tabs (General & UI, Connections, Portraits) unlocked.
 * @param {HTMLElement|null} [overlay]
 */
export function syncSettingsOverlayCampaignGate(overlay = document.getElementById('rt-settings-overlay')) {
    if (!overlay || typeof overlay.querySelectorAll !== 'function') return;
    const loaded = isChatLoaded();
    for (const button of overlay.querySelectorAll('.rt-so-tab-btn')) {
        const tabId = button.dataset?.tab || '';
        const needsChat = !loaded && CAMPAIGN_REQUIRED_SETTINGS_TABS.has(tabId);
        button.classList?.toggle('rt-so-tab-needs-chat', needsChat);
    }
    for (const pane of overlay.querySelectorAll('.rt-settings-tab')) {
        const tabId = pane.dataset?.tab || '';
        const needsChat = !loaded && CAMPAIGN_REQUIRED_SETTINGS_TABS.has(tabId);
        pane.classList?.toggle('rt-so-tab-requires-chat', needsChat);
        let banner = pane.querySelector?.(':scope > .rt-no-chat-gate') || null;
        if (needsChat && !banner && typeof document.createElement === 'function') {
            banner = createNoChatBanner({
                variant: 'banner',
                title: 'Open or start a chat to edit this tab',
                message: 'These settings are saved per chat/campaign. Start a new chat or open an existing chat first. General & UI, Connections, and Portraits stay available anytime.',
                buttonLabel: 'Start New Chat',
                onBeforeStart: () => closeSettingsOverlay(),
            });
            pane.insertBefore(banner, pane.firstChild);
        } else if (!needsChat && banner) {
            banner.remove();
        }
        for (const drawer of pane.querySelectorAll?.(':scope > .inline-drawer') || []) {
            drawer.inert = needsChat;
        }
    }
}

/**
 * @param {string} [tabId]
 */
export function switchSettingsOverlayTab(tabId) {
    const overlay = document.getElementById('rt-settings-overlay');
    if (!overlay) return;
    if (!TAB_DEFS.some(t => t.id === tabId) || !overlay.querySelector(`.rt-settings-tab[data-tab="${tabId}"]`)) {
        tabId = overlay.querySelector('.rt-so-tab-btn')?.dataset?.tab || TAB_DEFS[0].id;
    }
    _lastTab = tabId;
    overlay.querySelectorAll('.rt-so-tab-btn').forEach((b) => {
        b.classList.toggle('rt-so-tab-active', b.dataset.tab === tabId);
    });
    syncSettingsOverlayCampaignGate(overlay);
    if (overlay.classList.contains('rt-so-searching')) {
        overlay.querySelector(`.rt-settings-tab[data-tab="${tabId}"]`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
    }
    overlay.querySelectorAll('.rt-settings-tab').forEach((s) => {
        const show = s.dataset.tab === tabId;
        s.style.display = show ? 'block' : 'none';
        if (show) expandPrimaryDrawer(/** @type {HTMLElement} */ (s));
    });
}

export function openSettingsOverlay(tabId) {
    const overlay = document.getElementById('rt-settings-overlay');
    if (!overlay) return;
    registerPromptConfigurationView(document, 'settings-overlay-chat-gate', () => syncSettingsOverlayCampaignGate());
    const updateDialog = overlay.querySelector('#multihog_show_update_dialog');
    if (updateDialog && readUpdateDialogPreference) updateDialog.checked = readUpdateDialogPreference();
    resetSettingsPanelGeometry(overlay);
    overlay.classList.add('rt-so-open');
    overlay.setAttribute('aria-hidden', 'false');
    applySettingsOverlayAppearance(getSettingsOverlayAppearance());
    syncSettingsOverlayCampaignGate(overlay);
    if (tabId) switchSettingsOverlayTab(tabId);
    else switchSettingsOverlayTab(_lastTab);
}

export function setSettingsDrawerOpen(drawer) {
    if (!(drawer instanceof HTMLElement)) return;
    drawer.classList.add('open');
    const content = drawer.querySelector(':scope > .inline-drawer-content');
    if (content instanceof HTMLElement) content.style.display = 'block';
}

export function openConnectionsModelsSettings(targetKey = '') {
    openSettingsOverlay('connections');
    const connectionsDrawer = document.getElementById('rpg_connections_models_drawer');
    setSettingsDrawerOpen(connectionsDrawer);
    const narratorProfile = targetKey === 'combat_narrator'
        ? document.getElementById('rpg_tracker_combat_profile_auto_switch')
        : null;
    const drawerKey = targetKey === 'combat_narrator' ? 'combat_initializer' : targetKey;
    const targetDrawer = drawerKey === 'character_creation'
        ? document.getElementById('rpg_character_creation_connection_drawer')
        : [...document.querySelectorAll('#rt-settings-overlay .rt-central-connection-drawer')]
            .find(drawer => drawer.dataset.connectionKey === drawerKey);
    setSettingsDrawerOpen(targetDrawer);
    narratorProfile?.focus({ preventScroll: true });
    (narratorProfile || targetDrawer || connectionsDrawer)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
}

export function closeSettingsOverlay() {
    const overlay = document.getElementById('rt-settings-overlay');
    if (!overlay) return;
    clearSettingsSearch(overlay);
    switchSettingsOverlayTab(_lastTab);
    overlay.classList.remove('rt-so-open');
    overlay.setAttribute('aria-hidden', 'true');
}

/** @returns {HTMLElement|null} */
export function getSettingsOverlayRoot() {
    return document.querySelector('#rt-settings-overlay .rpg-tracker-settings');
}
