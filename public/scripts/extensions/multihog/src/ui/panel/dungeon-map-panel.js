import { callGenericPopup, POPUP_TYPE } from '../../../../../popup.js';
import { bindMapDirectControls } from '../../../../../multihog/map-direct-controls.js';
import { readMapPanelMemo, readMapPanelBacklog, readMapPanelTheme, isMapPanelMappingEnabled } from '../../../../../multihog/map-panel-state.js';
import { createMapRevealEditor, readMapRevealValue } from '../../../../../multihog/map-reveal-control.js';
import { syncMemoView, refreshRenderedView } from '../../../../../multihog/tracker-view.js';
import { renderEvolutionScheduleStatus } from '../../../../../multihog/schedule-status.js';
import { refreshImmersionView } from './panel-scene-view.js';
import { canResizePanels, makeDraggable, makeResizableBR, resolveViewportClampedGeometry } from '../../../ui-geometry.js';
import { buildDungeonMapGraph, renderDungeonMapGraphSvg, renderDungeonMapReadableHtml } from '../../../dungeon-map-graph.js';
import { renderDungeonGraphAssetTipHtml, renderDungeonGraphOverflowTipHtml, ensureDungeonMapKindArtStyles } from '../../../dungeon-map-icons.js';
import { serializeDungeonMapDocument, parseEditableDungeonMapJson } from '../../../dungeon-reality.js';
import { describeEvolutionBacklog, formatEvolutionElapsedMinutes, stripEvolutionDigestSitePrefix } from '../../../map-evolution-lib.js';
import { runMapEvolutionPass, isMapEvolutionRunning } from '../../../map-evolution.js';
import { isLorebookTaskRunning, isUpdaterTaskRunning } from '../../../../../chat-submission-service.js';
import { createManualMapEditor } from '../../../../../multihog/manual-map-editor.js';
import { openMapStudio } from './map-studio-controls.js';
import { bindMapAssetControls } from './map-asset-controls.js';

export const DUNGEON_MAP_DETACHED_KEY = 'rpg_tracker_dungeon_map_detached';
export const DUNGEON_MAP_GEOMETRY_KEY = 'rpg_tracker_geometry_dungeon_map';
const PANEL_ID = 'rt-dungeon-map-detached';
const PAN_THRESHOLD_PX = 5;

function dungeonMapScrollContainers(root) {
    if (!root) return [];
    const scrolls = [];
    if (root.classList?.contains('rt-dungeon-graph-scroll')) scrolls.push(root);
    if (typeof root.querySelectorAll === 'function') {
        root.querySelectorAll('.rt-dungeon-graph-scroll').forEach(scroll => {
            if (!scrolls.includes(scroll)) scrolls.push(scroll);
        });
    }
    return scrolls;
}

/** Save graph viewport offsets before a map refresh replaces its DOM. */
export function captureDungeonMapViewport(root) {
    return dungeonMapScrollContainers(root).map(scroll => ({
        left: scroll.scrollLeft,
        top: scroll.scrollTop,
    }));
}

/** Restore graph viewport offsets after a map refresh recreates its DOM. */
export function restoreDungeonMapViewport(root, viewport) {
    if (!Array.isArray(viewport)) return;
    for (const [index, scroll] of dungeonMapScrollContainers(root).entries()) {
        const saved = viewport[index];
        if (!saved) continue;
        scroll.scrollLeft = saved.left;
        scroll.scrollTop = saved.top;
    }
}

export function isDungeonMapRevealAll(settings) {
    return settings === undefined ? readMapRevealValue() : !!settings?.dungeonMapRevealAll;
}

async function refreshDungeonMapViews() {
    await refreshImmersionView();
    const panel = document.getElementById(PANEL_ID);
    if (panel?._dungeonMapScene) {
        updateDetachedDungeonMapPanel(panel._dungeonMapScene, panel._dungeonMapHandlers || {});
    }
}

function currentLocationFromMemo() {
    const memo = String(readMapPanelMemo());
    const match = memo.match(/\[LOCATION\]([\s\S]*?)\[\/LOCATION\]/i);
    if (!match) return '';
    return match[1].split('\n').map(line => line.trim()).find(Boolean) || '';
}

function dungeonMapGraphOptions(currentLocation = '') {
    return {
        playerFacing: !isDungeonMapRevealAll(),
        currentLocation: currentLocation || '',
    };
}

export function isDungeonMapDetached() {
    try {
        return localStorage.getItem(DUNGEON_MAP_DETACHED_KEY) === 'true';
    } catch {
        return false;
    }
}

function setDungeonMapDetached(value) {
    try {
        localStorage.setItem(DUNGEON_MAP_DETACHED_KEY, value ? 'true' : 'false');
    } catch (_) { /* ignore */ }
}

function spawnGeometry() {
    const main = document.getElementById('rpg-tracker-agent') || document.getElementById('rpg-tracker-panel');
    const rect = main?.getBoundingClientRect();
    let left = 80;
    let top = 80;
    if (rect) {
        left = rect.right + 12;
        top = rect.top;
        if (left + 420 > window.innerWidth) left = Math.max(12, rect.left - 432);
    }
    return resolveViewportClampedGeometry({
        left, top, width: 440, height: 380,
    }, { defaultWidth: 440, defaultHeight: 380, minWidth: 280, minHeight: 220 });
}

function renderDetachedBody(scene) {
    const map = scene?.dungeonMap;
    if (!map?.document) {
        return '<div class="rt-dungeon-graph-empty">No mapped site at the current location.</div>';
    }
    const graph = buildDungeonMapGraph(map.document, dungeonMapGraphOptions(
        scene.rawLocationText || scene.resolvedPath || '',
    ));
    if (!graph.nodes.length) {
        return '<div class="rt-dungeon-graph-empty">No revealed rooms yet.</div>';
    }
    return `<div class="rt-dungeon-graph-scroll rt-dungeon-graph-scroll-expanded">${renderDungeonMapGraphSvg(graph, {
        compact: false,
        siteRoot: map.siteRoot || graph.site,
    })}</div>`;
}

function bindAreaClicks(root, onAreaClick, { useAreaId = false } = {}) {
    if (!root || typeof onAreaClick !== 'function') return;
    root.querySelectorAll('.rt-dungeon-graph-node-revealed[data-area-path]').forEach(node => {
        const activate = (event) => {
            if (mapAssetGlyphFromEventTarget(event.target)) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            const scroll = node.closest('.rt-dungeon-graph-scroll');
            if (scroll?.dataset.didPan === '1') {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            const area = useAreaId ? node.dataset.areaId : node.dataset.areaPath;
            if (area) void onAreaClick(area);
        };
        node.addEventListener('click', activate);
        node.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') activate(event);
        });
    });
}

/** Pointer-drag pans the overflow container instead of selecting SVG text. */
export function bindDungeonMapPan(root) {
    if (!root) return;
    ensureDungeonMapKindArtStyles();
    const scrolls = [];
    if (root instanceof HTMLElement && root.classList.contains('rt-dungeon-graph-scroll')) {
        scrolls.push(root);
    }
    if (typeof root.querySelectorAll === 'function') {
        root.querySelectorAll('.rt-dungeon-graph-scroll').forEach(scroll => scrolls.push(scroll));
    }
    for (const scroll of scrolls) {
        if (!(scroll instanceof HTMLElement) || scroll.dataset.panBound === '1') continue;
        scroll.dataset.panBound = '1';
        let dragging = false;
        let moved = false;
        let pointerId = null;
        let captureTarget = null;
        let startX = 0;
        let startY = 0;
        let startLeft = 0;
        let startTop = 0;

        const endDrag = (event) => {
            if (!dragging) return;
            if (pointerId !== null && event?.pointerId !== undefined && event.pointerId !== pointerId) return;
            dragging = false;
            scroll.classList.remove('rt-dungeon-graph-panning');
            if (pointerId !== null) {
                try { captureTarget?.releasePointerCapture(pointerId); } catch (_) { /* ignore */ }
            }
            pointerId = null;
            captureTarget = null;
            if (moved) {
                scroll.dataset.didPan = '1';
                requestAnimationFrame(() => {
                    delete scroll.dataset.didPan;
                });
            }
        };

        scroll.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            if (event.target instanceof Element && event.target.closest('button, [data-map-asset-id]')) return;
            dragging = true;
            moved = false;
            pointerId = event.pointerId;
            startX = event.clientX;
            startY = event.clientY;
            startLeft = scroll.scrollLeft;
            startTop = scroll.scrollTop;
            event.stopPropagation();
            // Capture on the pressed element so a click still reaches the room or asset glyph.
            captureTarget = event.target instanceof Element ? event.target : scroll;
            try { captureTarget.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
        });
        scroll.addEventListener('pointermove', (event) => {
            if (!dragging || event.pointerId !== pointerId) return;
            const dx = event.clientX - startX;
            const dy = event.clientY - startY;
            if (!moved && (Math.abs(dx) > PAN_THRESHOLD_PX || Math.abs(dy) > PAN_THRESHOLD_PX)) {
                moved = true;
                scroll.classList.add('rt-dungeon-graph-panning');
                hideDungeonMapAssetTip();
            }
            if (!moved) return;
            scroll.scrollLeft = startLeft - dx;
            scroll.scrollTop = startTop - dy;
            event.preventDefault();
        });
        scroll.addEventListener('pointerup', endDrag);
        scroll.addEventListener('pointercancel', endDrag);
        scroll.addEventListener('lostpointercapture', endDrag);
        scroll.addEventListener('dragstart', (event) => event.preventDefault());
        scroll.addEventListener('selectstart', (event) => event.preventDefault());
    }
    bindDungeonMapAssetPopups(root);
}

const ASSET_TIP_ID = 'rt-dungeon-graph-asset-tip';
let activeAssetTipAnchor = null;
let assetTipPinned = false;
let assetTipResizeBound = false;
let assetTipDismissBound = false;

/**
 * Always host the hover card on document.body.
 * A manual popover keeps it in the top layer above Map Details' modal dialog
 * without parking the node inside the popup (which recosted the blurred SVG
 * on every hover and could stick that path on the compact map until reload).
 */
function ensureDungeonMapAssetTip() {
    let tip = document.getElementById(ASSET_TIP_ID);
    if (!tip) {
        tip = document.createElement('div');
        tip.id = ASSET_TIP_ID;
        tip.className = 'rt-dungeon-graph-asset-tip';
        tip.setAttribute('popover', 'manual');
        tip.hidden = true;
        document.body.appendChild(tip);
    } else if (tip.parentElement !== document.body) {
        document.body.appendChild(tip);
    }
    if (!assetTipResizeBound) {
        assetTipResizeBound = true;
        window.addEventListener('resize', hideDungeonMapAssetTip);
    }
    tip.style.position = 'fixed';
    return tip;
}

function openDungeonMapAssetTip(tip) {
    tip.hidden = false;
    if (typeof tip.showPopover === 'function') {
        try {
            if (!tip.matches(':popover-open')) tip.showPopover();
        } catch (_) { /* already open or unsupported in this state */ }
    }
}

function closeDungeonMapAssetTip(tip) {
    if (typeof tip.hidePopover === 'function') {
        try {
            if (tip.matches(':popover-open')) tip.hidePopover();
        } catch (_) { /* ignore */ }
    }
    tip.hidden = true;
}

export function hideDungeonMapAssetTip() {
    const tip = document.getElementById(ASSET_TIP_ID);
    activeAssetTipAnchor = null;
    assetTipPinned = false;
    if (!tip) return;
    if (tip.parentElement && tip.parentElement !== document.body) {
        document.body.appendChild(tip);
    }
    if (tip.hidden && !(typeof tip.matches === 'function' && tip.matches(':popover-open'))) return;
    closeDungeonMapAssetTip(tip);
    tip.classList.remove('rt-dungeon-graph-asset-tip-overflow');
    tip.replaceChildren();
}

function positionDungeonMapAssetTip(tip, anchor) {
    const rect = anchor.getBoundingClientRect();
    const pad = 8;
    const gap = 8;
    tip.style.position = 'fixed';
    tip.style.left = '0px';
    tip.style.top = '0px';
    const tipRect = tip.getBoundingClientRect();
    let left = rect.left + (rect.width - tipRect.width) / 2;
    let top = rect.top - tipRect.height - gap;
    const placeBelow = top < pad;
    if (placeBelow) top = rect.top + rect.height + gap;
    left = Math.max(pad, Math.min(left, window.innerWidth - tipRect.width - pad));
    top = Math.max(pad, Math.min(top, window.innerHeight - tipRect.height - pad));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tip.style.setProperty('--tip-arrow-left', `${Math.round(rect.left - left + rect.width / 2)}px`);
    tip.classList.toggle('rt-dungeon-graph-asset-tip-below', placeBelow);
}

function showDungeonMapAssetTip(icon) {
    if (activeAssetTipAnchor === icon) return;
    const tip = ensureDungeonMapAssetTip();
    tip.classList.remove('rt-dungeon-graph-asset-tip-overflow');
    tip.innerHTML = renderDungeonGraphAssetTipHtml({
        name: icon.getAttribute('data-asset-name'),
        kind: icon.getAttribute('data-asset-kind'),
        state: icon.getAttribute('data-asset-state'),
        knowledge: icon.getAttribute('data-asset-knowledge'),
        detail: icon.getAttribute('data-asset-detail'),
        count: icon.getAttribute('data-asset-count'),
    });
    activeAssetTipAnchor = icon;
    openDungeonMapAssetTip(tip);
    positionDungeonMapAssetTip(tip, icon);
}

function showDungeonMapOverflowTip(overflowEl) {
    if (activeAssetTipAnchor === overflowEl) return;
    const raw = overflowEl.getAttribute('data-overflow-assets');
    if (!raw) return;
    let assets;
    try {
        assets = JSON.parse(raw);
    } catch {
        return;
    }
    if (!Array.isArray(assets) || !assets.length) return;
    const tip = ensureDungeonMapAssetTip();
    tip.classList.add('rt-dungeon-graph-asset-tip-overflow');
    tip.innerHTML = renderDungeonGraphOverflowTipHtml(assets);
    activeAssetTipAnchor = overflowEl;
    openDungeonMapAssetTip(tip);
    positionDungeonMapAssetTip(tip, overflowEl);
}

function iconFromEventTarget(target) {
    return target instanceof Element ? target.closest('.rt-dungeon-graph-icon') : null;
}

function overflowFromEventTarget(target) {
    return target instanceof Element ? target.closest('.rt-dungeon-graph-icon-overflow') : null;
}

function mapAssetGlyphFromEventTarget(target) {
    return iconFromEventTarget(target) || overflowFromEventTarget(target);
}

function glyphInScroll(scroll, target) {
    const icon = iconFromEventTarget(target);
    if (icon && scroll.contains(icon)) return icon;
    const overflow = overflowFromEventTarget(target);
    if (overflow && scroll.contains(overflow)) return overflow;
    return null;
}

function bindAssetTipOutsideDismiss() {
    if (assetTipDismissBound || typeof document === 'undefined') return;
    assetTipDismissBound = true;
    document.addEventListener('pointerdown', (event) => {
        if (!assetTipPinned) return;
        const tip = document.getElementById(ASSET_TIP_ID);
        if (tip?.contains(event.target)) return;
        if (mapAssetGlyphFromEventTarget(event.target)) return;
        hideDungeonMapAssetTip();
    }, true);
}

function pinDungeonMapAssetTip(glyph) {
    assetTipPinned = true;
    if (glyph.classList.contains('rt-dungeon-graph-icon-overflow')) showDungeonMapOverflowTip(glyph);
    else showDungeonMapAssetTip(glyph);
}

export function bindDungeonMapAssetPopups(root) {
    if (!root) return;
    bindAssetTipOutsideDismiss();
    const scrolls = [];
    if (root instanceof HTMLElement && root.classList.contains('rt-dungeon-graph-scroll')) {
        scrolls.push(root);
    }
    if (typeof root.querySelectorAll === 'function') {
        root.querySelectorAll('.rt-dungeon-graph-scroll').forEach(scroll => scrolls.push(scroll));
    }
    for (const scroll of scrolls) {
        if (!(scroll instanceof HTMLElement) || scroll.dataset.assetTipBound === '1') continue;
        scroll.dataset.assetTipBound = '1';
        scroll.addEventListener('pointerover', (event) => {
            const next = glyphInScroll(scroll, event.target);
            if (!next || next === activeAssetTipAnchor || next.classList.contains('rt-map-asset-drag-source')) return;
            if (next.classList.contains('rt-dungeon-graph-icon-overflow')) showDungeonMapOverflowTip(next);
            else showDungeonMapAssetTip(next);
        });
        scroll.addEventListener('pointerout', (event) => {
            if (assetTipPinned) return;
            const fromIcon = iconFromEventTarget(event.target);
            const fromOverflow = overflowFromEventTarget(event.target);
            const toIcon = iconFromEventTarget(event.relatedTarget);
            const toOverflow = overflowFromEventTarget(event.relatedTarget);
            const leavingIcon = fromIcon && fromIcon !== toIcon && fromIcon !== toOverflow;
            const leavingOverflow = fromOverflow && fromOverflow !== toOverflow && fromOverflow !== toIcon;
            if (leavingIcon || leavingOverflow) hideDungeonMapAssetTip();
        });
        scroll.addEventListener('click', (event) => {
            const next = glyphInScroll(scroll, event.target);
            if (!next || next.hasAttribute('data-map-asset-id')) return;
            event.preventDefault();
            event.stopPropagation();
            if (scroll.dataset.didPan === '1') {
                hideDungeonMapAssetTip();
                return;
            }
            if (activeAssetTipAnchor === next && assetTipPinned) {
                hideDungeonMapAssetTip();
                return;
            }
            pinDungeonMapAssetTip(next);
        }, true);
        scroll.addEventListener('scroll', hideDungeonMapAssetTip, { passive: true });
    }
}

function escapePopupText(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/** Render the bounded per-site Evolution ledger without leaking material details while Reveal All is off. */
export function renderMapEvolutionHistoryHtml(backlogBySite, siteId, { revealAll = false, siteRoot = '' } = {}) {
    const history = describeEvolutionBacklog(backlogBySite, siteId, -1, { lookback: 20 });
    if (!history.entries.length) {
        return '<div class="rt-dungeon-map-evolution-empty">No World Evolution passes have been recorded for this site.</div>';
    }
    const rows = history.entries.map(entry => {
        const material = entry.kind === 'commit';
        const label = material ? 'Material commit' : 'Quiet checkpoint';
        const icon = material ? 'fa-code-commit' : 'fa-pause';
        const passes = !material && entry.passes > 1 ? ` · ${entry.passes} passes` : '';
        const elapsed = entry.elapsedMinutes >= 0
            ? formatEvolutionElapsedMinutes(entry.elapsedMinutes)
            : 'Unknown elapsed time';
        const details = material && !revealAll
            ? 'Material details hidden. Turn on Reveal All to inspect this commit.'
            : stripEvolutionDigestSitePrefix(entry.summary, siteRoot);
        const operation = material && revealAll && entry.operationId
            ? `<code>${escapePopupText(entry.operationId)}</code>`
            : '';
        return `<div class="rt-dungeon-map-evolution-entry rt-dungeon-map-evolution-${entry.kind}">
            <div class="rt-dungeon-map-evolution-entry-head">
                <span><i class="fa-solid ${icon}"></i> ${label}${passes}</span>
                <time>${escapePopupText(entry.at)}</time>
            </div>
            <div class="rt-dungeon-map-evolution-elapsed">${escapePopupText(elapsed)}</div>
            <div class="rt-dungeon-map-evolution-summary">${escapePopupText(details)}</div>
            ${operation}
        </div>`;
    });
    return rows.join('');
}

/**
 * Shared mapped-site inspector used by both Visuals/Map and Lorebook Location entries.
 * UNREVEALED rooms/assets, raw JSON, and material Evolution details stay hidden
 * unless Reveal All is on. Reveal All is remembered per chat and also reveals
 * the Visuals/Map graph.
 * @param {object} mapDocument
 * @param {{ siteLabel?: string, currentLocation?: string }} [options]
 */
export async function openDungeonMapReadablePopup(mapDocument, { siteId = '', siteLabel = '', currentLocation = '' } = {}) {
    if (!mapDocument) return;
    let mapEditor;
    try { mapEditor = await createManualMapEditor(siteId); } catch (error) {
        if (error.code !== 'CHAT_CHANGED') globalThis.toastr?.error?.(error.message, 'Map Inspector');
        return;
    }
    if (!mapEditor.isCurrent()) return;
    const site = siteLabel || mapDocument.site || 'Site map';
    let currentDocument = mapEditor.document;
    let revealAll = isDungeonMapRevealAll();
    let currentView = 'readable';
    let studio = null;
    let rawDirty = false;
    let rawDraft = '';
    let rawSaving = false;
    let revealSaving = false;
    let testingGroundOpen = false;
    const locationLabel = currentLocation || currentLocationFromMemo();
    const popupDom = document.createElement('div');
    popupDom.className = 'rt-dungeon-map-popup';
    popupDom.innerHTML = `
        <div class="rt-dungeon-map-title"><i class="fa-solid fa-map-location-dot"></i> ${escapePopupText(site)}</div>
        <div class="rt-dungeon-map-subtitle">Revealed rooms, routes, and known assets. Unrevealed map facts and material Evolution details stay hidden unless you turn on Reveal All.</div>
        <div class="rt-dungeon-map-toolbar">
            <label class="rt-dungeon-map-reveal-toggle"><input type="checkbox" class="rt-dungeon-map-reveal-all"${revealAll ? ' checked' : ''}> Reveal All</label>
            <button type="button" class="menu_button rt-map-manage-assets" aria-pressed="false">Manage Entities / Assets</button>
            <button type="button" class="menu_button interactable rt-dungeon-map-testing-ground"><i class="fa-solid fa-flask"></i> World Evolution Sandbox</button>
            <span class="rt-map-studio"><button type="button" class="rt-dungeon-map-simulation"><i class="fa-solid fa-hourglass-half" aria-hidden="true"></i> Simulation</button></span>
        </div>
        <div class="rt-map-asset-tools" hidden>
            <span class="rt-map-asset-hint">Click a room title to add an asset. Click an asset marker to edit it, or drag it to another room.</span>
            <div class="rt-map-asset-drafts" aria-live="polite"></div>
            <div class="rt-map-asset-actions">
                <span role="status" aria-live="polite"></span>
                <button type="button" class="menu_button rt-map-asset-retry" hidden>Retry Save</button>
                <button type="button" class="menu_button rt-map-asset-reload" hidden>Reload Map</button>
            </div>
        </div>
        <section class="rt-dungeon-map-updater-section">
            <div class="rt-dungeon-map-updater-header">
                <div class="rt-dungeon-map-updater-title"><i class="fa-solid fa-arrows-rotate"></i> Map Updater</div>
            </div>
        </section>
        <div class="rt-dungeon-map-view-row">
            <div class="rt-dungeon-map-view-switch" role="tablist" aria-label="Map view">
                <button type="button" class="rt-dungeon-map-view-btn rt-dungeon-map-view-btn-active" data-map-view="readable" role="tab" aria-selected="true"><i class="fa-solid fa-list"></i> Map Entries</button>
                <button type="button" class="rt-dungeon-map-view-btn" data-map-view="studio" role="tab" aria-selected="false" disabled><i class="fa-solid fa-pen-ruler"></i> Edit Map</button>
                <button type="button" class="rt-dungeon-map-view-btn" data-map-view="raw" role="tab" aria-selected="false" ${revealAll ? '' : 'disabled '}title="${revealAll ? 'Edit raw map JSON' : 'Turn on Reveal All to edit raw JSON'}"><i class="fa-solid fa-code"></i> Raw JSON</button>
            </div>
            <button type="button" class="rt-dungeon-map-view-btn rt-world-guidance" disabled><i class="fa-solid fa-book-open"></i> Instructions</button>
            <button type="button" class="menu_button interactable rt-map-updater-direct-toggle" title="Show or hide Map Updater direct prompt" aria-expanded="true"><i class="fa-solid fa-comment-dots"></i> Direct Prompt</button>
        </div>
        <div class="rt-map-updater-direct-panel">
            <div class="rt-map-updater-direct-bar">
                <textarea class="rt-map-updater-direct-input text_pole" rows="2" placeholder="Instruct Map Updater for this site only… (Enter to run, Shift+Enter for newline)"></textarea>
                <div class="rt-map-updater-direct-actions">
                    <label class="rt-lookback-field rt-map-updater-direct-lookback-label" title="Recent story lookback for this manual Map Updater run">
                        <span class="rt-lookback-field-label">Lookback:</span>
                        <input type="text" inputmode="numeric" pattern="[0-9]*" class="rt-lookback-field-input rt-map-updater-direct-lookback" min="0" max="100" value="10">
                    </label>
                    <button type="button" class="rt-map-updater-direct-run menu_button interactable"><i class="fa-solid fa-play"></i> Run</button>
                </div>
            </div>
            <span class="rt-map-updater-direct-status" role="status" aria-live="polite"></span>
        </div>
        <div class="rt-dungeon-graph-scroll rt-dungeon-map-popup-graph" data-map-graph></div>
        <div class="rt-dungeon-map-readable" data-map-panel="readable"></div>
        <div class="rt-map-studio" data-map-panel="studio" hidden></div>
        <div class="rt-dungeon-map-raw-wrap" data-map-panel="raw" hidden>
            <div class="rt-dungeon-map-raw-toolbar">
                <button type="button" class="menu_button interactable rt-dungeon-map-raw-save"><i class="fa-solid fa-floppy-disk"></i> Save JSON</button>
                <button type="button" class="menu_button rt-dungeon-map-raw-discard" hidden>Discard JSON Changes</button>
                <span class="rt-dungeon-map-raw-status" role="status" aria-live="polite"></span>
            </div>
            <textarea class="rt-dungeon-map-raw" spellcheck="false" aria-label="Map JSON editor"></textarea>
        </div>
        <section class="rt-dungeon-map-evolution-section">
            <div class="rt-dungeon-map-evolution-header">
                <div class="rt-dungeon-map-evolution-title"><i class="fa-solid fa-clock-rotate-left"></i> World Evolution History</div>
                <button type="button" class="menu_button interactable rt-dungeon-map-evolve-now"><i class="fa-solid fa-wand-magic-sparkles"></i> World Evolution: Run Now</button>
            </div>
            <div class="rt-dungeon-map-run-status" role="status" aria-live="polite"></div>
            <div class="rt-dungeon-map-evolution-privacy">Material summaries follow Reveal All; quiet checkpoints never reveal hidden map contents.</div>
            <div class="rt-dungeon-map-evolution-history"></div>
        </section>`;
    const readable = popupDom.querySelector('.rt-dungeon-map-readable');
    const raw = popupDom.querySelector('.rt-dungeon-map-raw');
    const rawSave = popupDom.querySelector('.rt-dungeon-map-raw-save');
    const rawStatus = popupDom.querySelector('.rt-dungeon-map-raw-status');
    const rawDiscard = popupDom.querySelector('.rt-dungeon-map-raw-discard');
    const studioHost = popupDom.querySelector('.rt-map-studio');
    const studioButton = popupDom.querySelector('[data-map-view="studio"]');
    const instructionsButton = popupDom.querySelector('.rt-world-guidance');
    const rawButton = popupDom.querySelector('[data-map-view="raw"]');
    const revealControl = popupDom.querySelector('.rt-dungeon-map-reveal-all');
    const graphHost = popupDom.querySelector('[data-map-graph]');
    const history = popupDom.querySelector('.rt-dungeon-map-evolution-history');
    const runButton = popupDom.querySelector('.rt-dungeon-map-evolve-now');
    const runStatus = popupDom.querySelector('.rt-dungeon-map-run-status');
    const directRun = popupDom.querySelector('.rt-map-updater-direct-run');
    const otherEditors = popupDom.querySelectorAll('.rt-map-updater-direct-toggle, .rt-map-updater-direct-panel, .rt-dungeon-map-evolve-now, .rt-dungeon-map-testing-ground, .rt-dungeon-map-simulation');
    const setMapView = (view) => {
        currentView = revealAll && !assetControls.active ? view : 'readable';
        for (const button of popupDom.querySelectorAll('[data-map-view]')) {
            const active = button.dataset.mapView === currentView;
            button.classList.toggle('rt-dungeon-map-view-btn-active', active);
            button.setAttribute('aria-selected', String(active));
        }
        for (const panel of popupDom.querySelectorAll('[data-map-panel]')) {
            panel.hidden = panel.dataset.mapPanel !== currentView;
        }
    };
    const paintGraph = (draft, drag) => {
        const graphViewport = captureDungeonMapViewport(graphHost);
        const manageAssets = assetControls.active;
        const graph = buildDungeonMapGraph(draft?.map || currentDocument, {
            playerFacing: !revealAll,
            currentLocation: locationLabel,
            manageAssets,
        });
        if (drag) graph.nodes.find(node => node.id === drag.id).position = drag.point;
        const previous = drag && graphHost.querySelector('svg').viewBox.baseVal;
        graphHost.innerHTML = renderDungeonMapGraphSvg(graph, { compact: false, siteRoot: site, manageAssets });
        if (previous) {
            // Keep the viewport from clamping mid-gesture when the last room moves inward.
            const svg = graphHost.querySelector('svg');
            const bounds = svg.viewBox.baseVal;
            svg.setAttribute('width', bounds.width = Math.max(bounds.width, previous.width));
            svg.setAttribute('height', bounds.height = Math.max(bounds.height, previous.height));
        }
        bindDungeonMapPan(graphHost);
        if (!manageAssets) {
            bindAreaClicks(graphHost, areaId => {
                if (studio) return studio.select(areaId);
                const room = [...readable.querySelectorAll('.rt-dungeon-map-area[data-area-id]')]
                    .find(card => card.dataset.areaId === areaId);
                if (!room) return;
                setMapView('readable');
                room.scrollIntoView({ block: 'start', inline: 'nearest' });
                room.focus({ preventScroll: true });
            }, { useAreaId: true });
        }
        restoreDungeonMapViewport(graphHost, graphViewport);
        if (draft) {
            for (const node of graphHost.querySelectorAll('[data-area-id]')) {
                node.setAttribute('aria-pressed', String(node.dataset.areaId === draft.room.id));
                if (draft.addedRooms?.has(node.dataset.areaId)) {
                    node.classList.add('rt-studio-proposed-room');
                    node.setAttribute('aria-label', node.getAttribute('aria-label') + ' (proposed)');
                }
            }
        }
    };
    const paint = () => {
        hideDungeonMapAssetTip();
        const scroll = readable.scrollTop;
        assetControls.beforePaint();
        readable.innerHTML = renderDungeonMapReadableHtml(currentDocument, { revealAll, manageAssets: assetControls.active });
        readable.scrollTop = scroll;
        raw.value = revealAll ? (rawDirty ? rawDraft : serializeDungeonMapDocument({ ...currentDocument, playerMemory: undefined })) : '';
        paintGraph();
        if (history) history.innerHTML = renderMapEvolutionHistoryHtml(
            readMapPanelBacklog(),
            siteId,
            { revealAll, siteRoot: site },
        );
        if (rawButton) {
            rawButton.disabled = !revealAll || assetControls.active;
            rawButton.title = assetControls.active ? 'Finish managing assets to edit raw JSON'
                : revealAll ? 'Edit raw map JSON' : 'Turn on Reveal All to edit raw JSON';
        }
        rawSave.disabled = !revealAll || rawSaving;
        rawDiscard.hidden = !rawDirty;
        if ((!revealAll || assetControls.active) && currentView === 'raw') setMapView('readable');
        for (const control of otherEditors) control.inert = assetControls.active;
        assetControls.updateControls();
    };
    const closeStudio = () => {
        studio.dispose();
        studio = null;
        studioHost.onclick = studioHost.oninput = studioHost.onchange = null;
        studioHost.replaceChildren();
        popupDom.querySelector('.rt-dungeon-map-view-switch').inert = false;
        setMapView('readable');
    };
    const reloadInspectorFromLiveMap = async ({ resetRaw = true } = {}) => {
        mapEditor.assertCurrent();
        const fresh = await createManualMapEditor(siteId);
        mapEditor.assertCurrent();
        mapEditor = fresh;
        currentDocument = mapEditor.document;
        if (studio) closeStudio();
        if (resetRaw) {
            rawDirty = false;
            rawDraft = '';
        }
        paint();
        try {
            await refreshDungeonMapViews();
            syncMemoView();
            refreshRenderedView();
            renderEvolutionScheduleStatus();
        } catch (error) {
            console.warn('[Multihog] Could not refresh map views', error);
            mapUpdaterToast('warning', 'Map Details refreshed. Another map view could not refresh.', 'Map');
        }
    };
    const assetSaveEditors = new WeakMap();
    const assetControls = bindMapAssetControls(popupDom, {
        readable,
        hideAssetTip: hideDungeonMapAssetTip,
        getDocument: () => currentDocument,
        save: async edit => {
            const captured = assetSaveEditors.get(edit) || mapEditor;
            assetSaveEditors.set(edit, captured);
            const result = await captured.editAsset(edit);
            if (result.detached || !popupDom.isConnected) return;
            await reloadInspectorFromLiveMap();
        },
        reload: () => reloadInspectorFromLiveMap(),
        paint,
        canEdit: () => revealAll && !revealSaving && !studio,
        canToggle: () => {
            if (rawDirty) {
                setMapView('raw');
                mapUpdaterToast('warning', revealAll ? 'Save or discard your Raw JSON changes first.'
                    : 'Turn on Reveal All to save or discard your Raw JSON changes first.', 'Map');
                return false;
            }
            return revealAll && !rawSaving && !revealSaving && !testingGroundOpen && !directRun.disabled && !runButton.disabled;
        },
        onStateChange: () => {
            studioButton.disabled = !revealAll || rawDirty || rawSaving || revealSaving || assetControls.active || assetControls.hasDraft;
            instructionsButton.disabled = !!studio || studioButton.disabled;
            studioButton.title = !revealAll ? 'Turn on Reveal All to edit rooms and routes'
                : rawDirty ? 'Save or discard JSON changes first' : 'Edit rooms and routes';
            revealControl.disabled = !!studio || revealSaving || rawSaving || assetControls.active || assetControls.busy || assetControls.hasDraft || assetControls.hasPending;
        },
    });
    paint();
    const revealEditor = createMapRevealEditor();
    instructionsButton.addEventListener('click', async () => {
        if (!revealAll || studio || rawDirty || rawSaving || assetControls.active) return;
        try {
            const { openWorldInstructions } = await import('../../../../../multihog/world-instructions.js');
            mapEditor.assertCurrent();
            if (revealAll && await openWorldInstructions(siteId)) await reloadInspectorFromLiveMap();
        } catch (error) {
            mapUpdaterToast('error', error.message, 'Instructions');
        }
    });
    popupDom.querySelector('.rt-dungeon-map-reveal-all')?.addEventListener('change', async (event) => {
        const control = event.target, enabled = !!control.checked;
        revealSaving = true;
        assetControls.updateControls();
        try {
            const result = await revealEditor.set(enabled);
            if (!revealEditor.isCurrent() || result.detached) return;
            revealAll = revealEditor.value;
            paint();
            await reloadInspectorFromLiveMap({ resetRaw: false });
        } catch (error) {
            if (!revealEditor.isCurrent()) return;
            control.checked = revealAll;
            mapUpdaterToast('error', error.message || 'Reveal All could not be saved.', 'Map');
        } finally {
            revealSaving = false;
            if (revealEditor.isCurrent()) assetControls.updateControls();
        }
    });
    for (const button of popupDom.querySelectorAll('[data-map-view]')) {
        button.addEventListener('click', () => {
            if (studio || button.disabled) return;
            if (button === studioButton) {
                if (testingGroundOpen || directRun.disabled || runButton.disabled) {
                    mapUpdaterToast('warning', 'Wait for the map operation to finish.', 'Map');
                    return;
                }
                studio = openMapStudio(studioHost, {
                    graphHost, siteId, assertCurrent: () => mapEditor.assertCurrent(),
                    document: currentDocument, location: locationLabel, escape: escapePopupText, preview: paintGraph,
                    save: async document => {
                        const result = await mapEditor.save(document);
                        if (result.detached) throw new Error('Campaign changed. Reopen the map inspector.');
                        await reloadInspectorFromLiveMap();
                        mapUpdaterToast('success', 'Map saved.', 'Map');
                    },
                    exit: reload => {
                        if (reload) return reloadInspectorFromLiveMap();
                        closeStudio();
                        paint();
                    },
                });
                popupDom.querySelector('.rt-dungeon-map-view-switch').inert = true;
                for (const control of otherEditors) control.inert = true;
                assetControls.updateControls();
            }
            setMapView(button.dataset.mapView);
        });
    }
    raw?.addEventListener('input', () => {
        rawDirty = true;
        studioButton.disabled = true;
        instructionsButton.disabled = true;
        rawDraft = raw.value;
        rawDiscard.hidden = false;
        if (rawStatus) rawStatus.textContent = 'Unsaved changes.';
    });
    rawDiscard.addEventListener('click', async () => {
        if (rawSaving) return;
        rawSaving = true;
        raw.readOnly = true;
        rawSave.disabled = rawDiscard.disabled = true;
        assetControls.updateControls();
        try {
            await reloadInspectorFromLiveMap();
            rawStatus.textContent = '';
            raw.focus();
        } catch (error) {
            rawStatus.textContent = error.message || 'The map could not be reloaded.';
        } finally {
            rawSaving = false;
            raw.readOnly = false;
            rawSave.disabled = !revealAll;
            rawDiscard.disabled = false;
            assetControls.updateControls();
        }
    });
    rawSave?.addEventListener('click', async () => {
        if (!revealAll || !raw || rawSave.disabled || revealSaving) return;
        const parsed = parseEditableDungeonMapJson(raw.value, site);
        if (!parsed.ok) {
            if (rawStatus) rawStatus.textContent = parsed.errors.join(' ');
            if (typeof globalThis.toastr?.error === 'function') {
                globalThis.toastr.error(parsed.errors.join(' '), 'Map JSON', { timeOut: 8000 });
            }
            return;
        }
        rawSaving = true;
        raw.readOnly = true;
        rawSave.disabled = rawDiscard.disabled = true;
        assetControls.updateControls();
        if (rawStatus) rawStatus.textContent = 'Saving…';
        try {
            const result = await mapEditor.save(parsed.document);
            if (result.detached || !mapEditor.isCurrent() || !popupDom.isConnected) return;
            rawDirty = false;
            await reloadInspectorFromLiveMap({ resetRaw: true });
            if (!mapEditor.isCurrent() || !popupDom.isConnected) return;
            if (rawStatus) rawStatus.textContent = 'Saved.';
            if (typeof globalThis.toastr?.success === 'function') {
                globalThis.toastr.success(`Map JSON saved for ${site}.`, 'Map Inspector', { timeOut: 4000 });
            }
        } catch (error) {
            if (error.code === 'CHAT_CHANGED' || !mapEditor.isCurrent() || !popupDom.isConnected) return;
            const message = String(error?.message || error);
            if (rawStatus) rawStatus.textContent = message;
            if (typeof globalThis.toastr?.error === 'function') {
                globalThis.toastr.error(message, 'Map JSON', { timeOut: 10000 });
            }
        } finally {
            rawSaving = false;
            raw.readOnly = false;
            rawSave.disabled = !revealAll;
            rawDiscard.disabled = false;
            assetControls.updateControls();
        }
    });
    runButton?.addEventListener('click', async () => {
        if (isLorebookTaskRunning() || isUpdaterTaskRunning() || isMapEvolutionRunning()) {
            if (runStatus) runStatus.textContent = 'Another lore or map agent is already running.';
            return;
        }
        runButton.disabled = true;
        if (runStatus) runStatus.textContent = `Running World Evolution for ${site}…`;
        try {
            const result = await runMapEvolutionPass({ trigger: 'manual', isManual: true, siteIds: [siteId] });
            if (result?.ok) {
                await reloadInspectorFromLiveMap();
                const applied = Number(result.applied) || 0;
                const noops = Number(result.noops) || 0;
                if (runStatus) runStatus.textContent = applied
                    ? `World Evolution committed ${applied} material update${applied === 1 ? '' : 's'} for ${site}.`
                    : noops
                        ? `World Evolution considered ${site} and made no material change.`
                        : `World Evolution completed for ${site}.`;
            } else {
                const skipped = String(result?.skipped || '');
                if (runStatus) runStatus.textContent = skipped === 'busy'
                    ? 'Another lore or map agent is already running.'
                    : skipped === 'location_mapping_off'
                        ? 'Persistent Maps is off.'
                        : `World Evolution could not complete for ${site}.`;
            }
        } catch (error) {
            if (runStatus) runStatus.textContent = `World Evolution failed: ${String(error?.message || error)}`;
        } finally {
            runButton.disabled = false;
        }
    });
    popupDom.querySelector('.rt-dungeon-map-testing-ground')?.addEventListener('click', async () => {
        testingGroundOpen = true;
        try {
            const { openMapEvolutionTestingGround } = await import('./panel-map-evolution-debug.js');
            await openMapEvolutionTestingGround({ siteId });
            await reloadInspectorFromLiveMap();
        } finally {
            testingGroundOpen = false;
        }
    });
    popupDom.querySelector('.rt-dungeon-map-simulation')?.addEventListener('click', async () => {
        const { openWorldSimulation } = await import('./world-simulation.js');
        await openWorldSimulation({ siteId });
    });
    bindMapUpdaterDirectControls(popupDom, {
        siteId,
        siteRoot: site,
        onSuccess: () => reloadInspectorFromLiveMap(),
    });
    await callGenericPopup(popupDom, POPUP_TYPE.TEXT, '', {
        okButton: 'Close', cancelButton: false, wide: true, large: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        onClosing: () => !assetControls.busy && (!studio || studio.canClose()),
        onClose: () => hideDungeonMapAssetTip(),
    });
    studio?.dispose();
}

function openSceneMapDetails(scene) {
    const mapDocument = scene?.dungeonMap?.document;
    if (!mapDocument) return;
    void openDungeonMapReadablePopup(mapDocument, {
        siteId: scene.dungeonMap?.entryId || '',
        siteLabel: scene.dungeonMap?.siteRoot || mapDocument.site || '',
        currentLocation: scene.rawLocationText || scene.resolvedPath || '',
    });
}

/**
 * Create or reuse the floating site-map window.
 * @param {{ onAreaClick?: (path: string) => Promise<void>|void, onReattach?: () => void }} [handlers]
 */
export function ensureDetachedDungeonMapPanel(handlers = {}) {
    let panel = document.getElementById(PANEL_ID);
    if (panel) return panel;

    const theme = readMapPanelTheme();
    panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.className = `rpg-tracker-panel rpg-tracker-detached-panel rt-detached-panel rt-dungeon-map-detached-panel ${theme}`;
    panel.innerHTML = `
        <div class="rpg-tracker-header rt-detached-header" id="rt-dungeon-map-detached-header">
            <div class="rpg-tracker-header-left">
                <span><i class="fa-solid fa-map-location-dot"></i> Site map</span>
            </div>
            <div class="rpg-tracker-header-right">
                <button type="button" class="rt-dungeon-map-details" title="Open map details" aria-label="Open map details">Map Details</button>
                <button type="button" class="rpg-tracker-icon-btn rt-reattach-btn" title="Re-attach">✕</button>
            </div>
        </div>
        <div class="rpg-tracker-content rpg-tracker-detached-body" id="rt-dungeon-map-detached-body"></div>
        <div class="rt-resizer-br rt-detached-resizer-br" title="Resize"></div>
    `;
    document.body.appendChild(panel);

    const header = panel.querySelector('#rt-dungeon-map-detached-header');
    if (header instanceof HTMLElement) {
        makeDraggable(panel, header, DUNGEON_MAP_GEOMETRY_KEY);
    }
    const resizer = panel.querySelector('.rt-detached-resizer-br');
    if (resizer instanceof HTMLElement && canResizePanels()) {
        makeResizableBR(panel, resizer, DUNGEON_MAP_GEOMETRY_KEY);
    }

    try {
        const saved = JSON.parse(localStorage.getItem(DUNGEON_MAP_GEOMETRY_KEY) || 'null');
        const geo = saved
            ? resolveViewportClampedGeometry(saved, { defaultWidth: 440, defaultHeight: 380, minWidth: 280, minHeight: 220 })
            : spawnGeometry();
        panel.style.left = geo.left + 'px';
        panel.style.top = geo.top + 'px';
        panel.style.width = geo.width + 'px';
        panel.style.height = geo.height + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
    } catch {
        const geo = spawnGeometry();
        panel.style.left = geo.left + 'px';
        panel.style.top = geo.top + 'px';
        panel.style.width = geo.width + 'px';
        panel.style.height = geo.height + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
    }

    panel.querySelector('.rt-dungeon-map-details')?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openSceneMapDetails(panel._dungeonMapScene);
    });
    panel.querySelector('.rt-reattach-btn')?.addEventListener('click', () => {
        reattachDungeonMapPanel();
        if (typeof handlers.onReattach === 'function') handlers.onReattach();
    });

    panel._dungeonMapHandlers = handlers;
    return panel;
}

export function updateDetachedDungeonMapPanel(scene, handlers = {}) {
    if (!isMapPanelMappingEnabled()) {
        reattachDungeonMapPanel();
        return;
    }
    if (!isDungeonMapDetached()) {
        document.getElementById(PANEL_ID)?.remove();
        return;
    }
    const panel = ensureDetachedDungeonMapPanel(handlers);
    const merged = { ...(panel._dungeonMapHandlers || {}), ...handlers };
    panel._dungeonMapHandlers = merged;
    panel._dungeonMapScene = scene;
    const site = scene?.dungeonMap?.siteRoot || scene?.dungeonMap?.document?.site || 'Site map';
    const title = panel.querySelector('.rpg-tracker-header-left span');
    if (title) {
        title.replaceChildren();
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-map-location-dot';
        title.append(icon, ` ${site}`);
    }
    const body = panel.querySelector('#rt-dungeon-map-detached-body');
    if (body) {
        const viewport = captureDungeonMapViewport(body);
        body.innerHTML = renderDetachedBody(scene);
        restoreDungeonMapViewport(body, viewport);
        bindAreaClicks(body, merged.onAreaClick);
        bindDungeonMapPan(body);
    }
    panel.style.display = 'flex';
}

export function detachDungeonMapPanel(scene, handlers = {}) {
    if (!isMapPanelMappingEnabled()) return;
    setDungeonMapDetached(true);
    updateDetachedDungeonMapPanel(scene, handlers);
}

export function reattachDungeonMapPanel() {
    setDungeonMapDetached(false);
    document.getElementById(PANEL_ID)?.remove();
}

function mapUpdaterToast(kind, message, title = 'Map Updater') {
    const toast = globalThis.toastr;
    if (!toast || !message) return;
    if (kind === 'success') toast.success(message, title);
    else if (kind === 'info') toast.info(message, title);
    else if (kind === 'warning') toast.warning(message, title);
    else toast.error(message, title);
}

function summarizeMapUpdaterResult(result) {
    const skipped = result?.skipped;
    if (skipped === 'location_mapping_off' || skipped === 'dungeon_reality_off') {
        return { kind: 'warning', message: 'Persistent Maps is off.' };
    }
    if (skipped === 'no_active_map') return { kind: 'warning', message: 'No active dungeon or settlement map.' };
    if (skipped === 'no_such_map') return { kind: 'warning', message: 'That mapped site could not be loaded.' };
    if (skipped === 'disabled') return { kind: 'warning', message: 'Map Updater is disabled.' };
    if (skipped === 'busy') return { kind: 'warning', message: 'Another agent is already running.' };
    if (skipped === 'stopped') return { kind: 'info', message: 'Stopped.' };
    if (result?.ok && result?.noop) return { kind: 'info', message: 'Nothing durable changed.' };
    if (result?.ok && (result?.action === 'CREATE_MAP' || result?.createdMap)) {
        return { kind: 'success', message: result.siteRoot ? `Area map created (${result.siteRoot}).` : 'Area map created.' };
    }
    if (result?.ok) return { kind: 'success', message: 'Occupancy update applied.' };
    return { kind: 'error', message: 'Could not apply a valid occupancy update.' };
}

function bindMapUpdaterDirectControls(root, { siteId = null, siteRoot = null, onSuccess } = {}) {
    return bindMapDirectControls(root, { siteId, siteRoot, onSuccess: onSuccess || refreshDungeonMapViews,
        busy: () => isLorebookTaskRunning() || isUpdaterTaskRunning() || isMapEvolutionRunning(), notify: mapUpdaterToast, summarize: summarizeMapUpdaterResult });
}

/** Bind pop-out / reattach / area clicks inside a Visuals/Map embed. */
export function bindDungeonMapEmbedEvents(root, {
    scene,
    onAreaClick,
    onDetach,
    onReattach,
} = {}) {
    if (!root) return;
    bindAreaClicks(root, onAreaClick);
    bindDungeonMapPan(root);
    bindMapUpdaterDirectControls(root);
    root.querySelectorAll('.mh-open-world').forEach(button => {
        button.onclick = () => import('../../../../../multihog/world-map.js').then(module => module.openWorldMap());
    });
    root.querySelectorAll('.rt-immersion-map').forEach(container => {
        const buttons = container.querySelectorAll('.rt-map-view-btn[data-map-view]');
        const areaPane = container.querySelector('.rt-dungeon-graph-scroll');
        const worldPane = container.querySelector('.rt-world-map-inline');
        const heading = container.querySelector('.rt-dungeon-map-heading');
        if (!worldPane) return;
        const areaTitle = heading?.textContent || 'Site map';
        let worldLoaded = false;
        let worldLoading = false;
        const scrollToBottom = () => {
            const scroller = container.closest('.rpg-tracker-content');
            if (!scroller) return;
            const runScroll = () => { scroller.scrollTop = scroller.scrollHeight; };
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(runScroll);
            else runScroll();
        };
        const loadWorldPane = async ({ autoScroll = true } = {}) => {
            if (worldLoaded) {
                if (autoScroll) scrollToBottom();
                return;
            }
            if (worldLoading) return;
            worldLoading = true;
            worldPane.innerHTML = '<div class="rt-world-map-inline-status">Loading world map…</div>';
            try {
                const [{ getRequestHeaders }, { multihogFetch }, { readCampaignLoreContext }, { mountWorldChart }, { openWorldMap }] = await Promise.all([
                    import('../../../../../../script.js'),
                    import('../../../../../multihog/api-fetch.js'),
                    import('../../../../../multihog/lore-catalog.js'),
                    import('../../../../../multihog/world-chart.js'),
                    import('../../../../../multihog/world-map.js'),
                ]);
                const target = readCampaignLoreContext();
                if (!target) {
                    worldPane.innerHTML = '<div class="rt-world-map-inline-status">Open a campaign to view the world map.</div>';
                    return;
                }
                const response = await multihogFetch('/api/multihog/maps/world', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    signal: target.signal,
                    body: JSON.stringify({ chatId: target.chatId, action: 'player' }),
                });
                const data = await response.json();
                if (!response.ok) throw new Error(data.error || 'Could not load world map.');
                if (!worldPane.isConnected) return;
                worldPane.replaceChildren();
                const bar = document.createElement('div');
                bar.className = 'rt-world-map-inline-bar';
                const isWorldOnly = container.classList.contains('rt-immersion-map-world-only');
                if (!data.active) {
                    const msg = document.createElement('span');
                    msg.className = 'rt-world-map-inline-status';
                    msg.textContent = 'World map is not enabled yet for this campaign.';
                    const setupBtn = document.createElement('button');
                    setupBtn.type = 'button';
                    setupBtn.className = 'rt-dungeon-map-details';
                    setupBtn.textContent = 'Set up World Map';
                    setupBtn.onclick = () => openWorldMap();
                    bar.append(msg, setupBtn);
                    worldPane.append(bar);
                } else {
                    const chartHost = document.createElement('div');
                    chartHost.className = 'rt-world-map-inline-chart';
                    worldPane.append(chartHost);
                    mountWorldChart(chartHost, data, () => openWorldMap());
                    if (!isWorldOnly) {
                        const fullBtn = document.createElement('button');
                        fullBtn.type = 'button';
                        fullBtn.className = 'rt-map-view-btn push-right';
                        fullBtn.title = 'Open the full world map';
                        fullBtn.innerHTML = '<i class="fa-solid fa-up-right-from-square"></i> Open full';
                        fullBtn.onclick = () => openWorldMap();
                        chartHost.querySelector('.mh-tools')?.append(fullBtn);
                    }
                }
                worldLoaded = true;
                if (autoScroll) scrollToBottom();
            } catch (error) {
                if (!worldPane.isConnected) return;
                worldPane.innerHTML = `<div class="rt-world-map-inline-status">${String(error.message || 'Could not load world map.').replace(/[<>&]/g, '')}</div>`;
            } finally {
                worldLoading = false;
            }
        };
        if (container.classList.contains('rt-immersion-map-world-only')) {
            void loadWorldPane({ autoScroll: false });
            return;
        }
        if (!buttons.length || !areaPane) return;
        const setMode = async mode => {
            const isWorld = mode === 'world';
            buttons.forEach(btn => {
                const active = btn.dataset.mapView === mode;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', String(active));
            });
            areaPane.hidden = isWorld;
            worldPane.hidden = !isWorld;
            if (heading) heading.textContent = isWorld ? 'World Map' : areaTitle;
            if (!isWorld) return;
            await loadWorldPane({ autoScroll: true });
        };
        buttons.forEach(btn => {
            btn.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                setMode(btn.dataset.mapView);
            });
        });
    });
    root.querySelectorAll('.rt-dungeon-map-details').forEach(button => {
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openSceneMapDetails(scene);
        });
    });
    root.querySelector('.rt-dungeon-map-detach')?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        detachDungeonMapPanel(scene, { onAreaClick, onReattach });
        if (typeof onDetach === 'function') onDetach();
    });
    root.querySelector('.rt-dungeon-map-reattach')?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        reattachDungeonMapPanel();
        if (typeof onReattach === 'function') onReattach();
    });
}
