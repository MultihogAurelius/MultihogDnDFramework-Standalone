import { stripDungeonMapSection } from '../../../dungeon-reality.js';
import { readAgentKeysCollapsed } from '../../../../../multihog/agent-activity-state.js';
import { inspectLoreScope, changeLoreScope, isLoreScopeCurrent, readRouterStatus } from '../../../../../multihog/lore-scope-controller.js';

/** Server logs carry epoch milliseconds; older display-only records may already be text. */
export function formatRouterLogTime(value) {
    if (typeof value === 'string') return value;
    if (typeof value !== 'number' || !Number.isFinite(value)) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}

/**
 * Renders the Lorebook Agent's active-key pills, router log, and World Progression status.
 */
export function createRouterViewRenderer({
    agentPanel,
    escapeHtml,
    extractCurrentTimeStr,
    formatInWorldTime,
    parseInWorldTime,
    inspect = inspectLoreScope,
    mutate = changeLoreScope,
    isCurrent = isLoreScopeCurrent,
    readStatus = readRouterStatus,
    refreshManifest,
    refreshScene,
    reportError = error => console.error('[Multihog] Lore panel failed:', error),
}) {
    let generation = 0;
    let actionBusy = false;
    let lastKeys, lastLog;
    function paintWorldStatus() {
        const wpS = readStatus();
        const wpLabel = wpS.worldProgressionLastFiredPeriodLabel || '';
        const wpMins = wpLabel ? (parseInWorldTime(wpLabel) ?? -1) : -1;
        const wpIntervalMins = (wpS.worldProgressionIntervalHours || 24) * 60;
        function _fmtWP(m) {
            return formatInWorldTime(m);
        }
        const wpLastEl = agentPanel.querySelector('#rt-agent-world-last-fired');
        const wpNextEl = agentPanel.querySelector('#rt-agent-world-next-fire');
        const wpBadge = agentPanel.querySelector('#rt-agent-world-enabled-badge');
        if (wpLastEl && wpLastEl.textContent !== (wpLabel || 'Never')) wpLastEl.textContent = wpLabel || 'Never';

        let wpNextMins = -1;
        if (wpMins >= 0) {
            wpNextMins = wpMins + wpIntervalMins;
        } else {
            const tMatch = (wpS.currentMemo || '').match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i);
            const tStr = tMatch ? extractCurrentTimeStr(tMatch[1]) : '';
            const tMins = tStr ? (parseInWorldTime(tStr) ?? -1) : -1;
            if (tMins >= 0) wpNextMins = tMins + wpIntervalMins;
        }
        const nextLabel = wpNextMins >= 0 ? _fmtWP(wpNextMins) : '—';
        if (wpNextEl && wpNextEl.textContent !== nextLabel) wpNextEl.textContent = nextLabel;
        if (wpBadge && wpBadge.textContent !== (wpS.worldProgressionEnabled ? 'ON' : 'OFF')) {
            wpBadge.textContent = wpS.worldProgressionEnabled ? 'ON' : 'OFF';
            wpBadge.style.cssText = wpS.worldProgressionEnabled
                ? 'font-size:0.692em; padding:1px 7px; border-radius:10px; font-weight:bold; background:rgba(52,168,83,0.18); color:#34a853; border:1px solid rgba(52,168,83,0.3);'
                : 'font-size:0.692em; padding:1px 7px; border-radius:10px; font-weight:bold; background:rgba(255,255,255,0.06); color:rgba(255,255,255,0.35); border:1px solid rgba(255,255,255,0.1);';
        }
    }
    return async function renderRouterUI({ statusOnly = false, updateScene = true } = {}) {
        if (statusOnly) {
            paintWorldStatus();
            return { ok: true };
        }
        const renderGeneration = ++generation;
        const keysContainer = agentPanel.querySelector('#rt-agent-router-active-keys');
        const logContainer = agentPanel.querySelector('#rt-agent-router-log');
        if (!keysContainer || !logContainer || agentPanel.isConnected === false) return { ok: true };
        try {
        const view = await inspect();
        if (generation !== renderGeneration || agentPanel.isConnected === false || (view && !isCurrent(view))) return { ok: true, detached: true };
        const s = view?.scopeState.value || {};
        paintWorldStatus();

        const collapsed = readAgentKeysCollapsed();
        const display = collapsed ? 'none' : 'flex';
        if (keysContainer.style.display !== display) keysContainer.style.display = display;
        const chevron = agentPanel.querySelector('#rt-agent-keys-chevron');
        if (chevron) {
            chevron.style.transform = collapsed ? 'rotate(-90deg)' : '';
        }

        const promptOnly = new Set(view?.promptKeywordIds || []);
        const keywordTriggeredSet = new Set([...(s.keywordActivatedKeys || []), ...promptOnly]);
        const activeKeys = [...new Set([...(s.activeRouterKeys || []), ...(s.activeWorldKeys || []), ...(s.pinnedRouterKeys || []), ...keywordTriggeredSet])];
        const pinnedSet = new Set(s.pinnedRouterKeys || []);
        const activeRows = new Map((view?.entries || []).map(row => [row.id, row]));

        // Match the actual active-lore injection, which never includes a stored
        // [MAP] attachment. Map canon is injected separately while the current
        // footer is inside that root or the player names the exact root this turn.
        let activeTokens = 0;
        for (const k of activeKeys) {
            const entry = activeRows.get(k)?.entry;
            if (entry) {
                activeTokens += Math.round(stripDungeonMapSection(entry.content || '').length / 4);
            }
        }
        const activeTokensEl = agentPanel.querySelector('#rt-agent-active-tokens');
        if (activeTokensEl) {
            activeTokensEl.textContent = activeRows.size < activeKeys.length ? '(incomplete)' : `(~${activeTokens}t)`;
        }

        const keysHtml = activeKeys.map(k => {
            const row = activeRows.get(k);
            const bookName = row?.book || '';
            const entry = row?.entry;

            let label = k;
            let title = "No entry found.";
            if (entry) {
                label = entry.comment || (entry.key?.[0]) || k;
                title = `[${bookName}] ${entry.key?.join(', ')}\n\n${(entry.content || '').substring(0, 500)}${entry.content?.length > 500 ? '...' : ''}`;
            }

            const isPinned = pinnedSet.has(k);
            const isKeywordTriggered = !isPinned && keywordTriggeredSet.has(k);
            const pillBg = isPinned
                ? 'rgba(20, 60, 35, 0.9)'
                : (isKeywordTriggered ? 'rgba(58, 46, 14, 0.9)' : 'rgba(42, 42, 53, 0.8)');
            const pillBorder = isPinned
                ? '1px solid rgba(52, 168, 83, 0.65)'
                : (isKeywordTriggered ? '1px solid rgba(210, 160, 40, 0.6)' : '1px solid rgba(255,255,255,0.1)');
            const tooltipPrefix = isPinned
                ? '📌 Pinned — always active\n\n'
                : (isKeywordTriggered ? '⌂ Keyword-triggered this turn\n\n' : '');
            const prefixIcon = isPinned
                ? '<span style="color: #34a853; font-size: 0.9em; flex-shrink: 0;" title="Pinned — always active">📌</span>'
                : (isKeywordTriggered ? '<span style="color: #d4a028; font-size: 0.9em; flex-shrink: 0;" title="Keyword-triggered this turn">⌂</span>' : '');
            // Pinned pills expose Unpin instead of Deactivate — deactivating a still-pinned
            // entry would just get re-activated on the next reconciliation pass.
            const actionHtml = promptOnly.has(k) ? '' : isPinned
                ? `<button type="button" class="rt-router-pill-action rt-router-unpin-key" data-key="${escapeHtml(k)}" title="Unpin" aria-label="Unpin lore entry">✕</button>`
                : `<button type="button" class="rt-router-pill-action rt-router-kill-key" data-key="${escapeHtml(k)}" title="Deactivate" aria-label="Deactivate lore entry">✕</button>`;

            return `<span class="rt-router-pill" style="background: ${pillBg}; padding: 2px 8px; border-radius: 12px; font-size: 0.769em; border: ${pillBorder}; display: inline-flex; align-items: center; gap: 6px; cursor: help; max-width: 120px;" title="${escapeHtml(tooltipPrefix + title)}">
                    ${prefixIcon}
                    <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1;">${escapeHtml(label)}</span>
                    ${actionHtml}
                </span>`;
        }).join('') || '<span style="opacity:0.5; font-size:10px;">None</span>';

        if (lastKeys !== keysHtml) {
            keysContainer.innerHTML = keysHtml;
            lastKeys = keysHtml;
        }

        const logHtml = (s.routerLog || []).map(entry => {
            let diffStr = '';
            if (entry.activate?.length) diffStr += `<span style="color:#55ff55;">+${entry.activate.length}</span> `;
            if (entry.deactivate?.length) diffStr += `<span style="color:#ff5555;">-${entry.deactivate.length}</span> `;
            if (entry.record?.length) diffStr += `<span style="color:#55ccff;" title="Created: ${entry.record.join(', ')}">*${entry.record.length}</span> `;
            if (entry.delete?.length) diffStr += `<span style="color:#ff3333; font-weight: bold;" title="Deleted: ${entry.delete.join(', ')}">✕${entry.delete.length}</span> `;
            if (entry.rewrite?.length) diffStr += `<span style="color:#e67e22; font-weight: bold;" title="Rewritten: ${entry.rewrite.join(', ')}">✎${entry.rewrite.length}</span> `;
            if (entry.consolidate?.length) diffStr += `<span style="color:#9b59b6; font-weight: bold;" title="Consolidated: ${entry.consolidate.join(', ')}">⎘${entry.consolidate.length}</span> `;
            return `<div style="background: rgba(0,0,0,0.3); padding: 6px; border-radius: 4px; font-size: 0.769em; margin-bottom: 4px; border-left: 2px solid rgba(255,255,255,0.05);">
                    <div style="display:flex; justify-content: space-between; opacity: 0.7; margin-bottom: 2px; font-weight: bold;">
                        <span>${escapeHtml(formatRouterLogTime(entry.time))}</span>
                        <span>${diffStr}</span>
                    </div>
                    <div style="line-height: 1.3;">${escapeHtml(typeof entry.reason === 'string' ? entry.reason : '')}</div>
                </div>`;
        }).join('') || '<span style="opacity:0.5; font-size:10px;">No logs yet.</span>';

        if (lastLog !== logHtml) {
            logContainer.innerHTML = logHtml;
            lastLog = logHtml;
        }

        async function applyAction(button, operation) {
            if (actionBusy || !view || !isCurrent(view) || generation !== renderGeneration) return;
            actionBusy = true; button.disabled = true;
            try {
                const result = await mutate(view, operation);
                if (result.detached || generation !== renderGeneration || !isCurrent(view)) return;
                await renderRouterUI();
                await refreshManifest(operation.action);
            } catch (error) {
                if (generation === renderGeneration && isCurrent(view)) {
                    reportError(error);
                    if (typeof toastr !== 'undefined') toastr.error(error.message || 'Lore action was not saved.', 'Lorebook Agent');
                }
            } finally { actionBusy = false; button.disabled = false; }
        }

        // Actions own the inspected revision, never the currently visible settings object.
        keysContainer.querySelectorAll('.rt-router-kill-key').forEach(btn => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                const target = /** @type {HTMLElement} */ (e.currentTarget);
                const key = target.getAttribute('data-key');
                await applyAction(target, { action: 'deactivate', id: key });
            };
        });

        // Attach unpin handlers (pinned)
        keysContainer.querySelectorAll('.rt-router-unpin-key').forEach(btn => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                const target = /** @type {HTMLElement} */ (e.currentTarget);
                const key = target.getAttribute('data-key');
                await applyAction(target, { action: 'set-pin', id: key, pinned: false });
            };
        });

        if (updateScene && view && isCurrent(view)) {
            try { await refreshScene(); } catch (error) { reportError(error); }
        }
        return { ok: true };
        } catch (error) {
            if (generation !== renderGeneration || ['CHAT_CHANGED', 'CAMPAIGN_CHANGED'].includes(error.code)) return { ok: true, detached: true };
            lastKeys = lastLog = undefined;
            keysContainer.textContent = 'Lore unavailable — refresh or reload.';
            const tokens = agentPanel.querySelector('#rt-agent-active-tokens');
            if (tokens) tokens.textContent = '(unavailable)';
            reportError(error);
            return { ok: false, error };
        }
    };
}
