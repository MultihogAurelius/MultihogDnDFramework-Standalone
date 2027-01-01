/** Shared helpers for the tabbed Agent Console in the Lorebook Agent panel. */

export const AGENT_TERMINAL_TABS = [
    { id: 'state_tracker', label: 'State Tracker' },
    { id: 'lorebook_agent', label: 'Lorebook Agent' },
    { id: 'map_updater', label: 'Map Updater' },
    { id: 'map_evolution', label: 'World Evolution' },
    { id: 'map_architect', label: 'Map Architect' },
];

export const AGENT_TERMINAL_TAB_IDS = AGENT_TERMINAL_TABS.map(tab => tab.id);

/** Agent sources that share the Lorebook Agent panel Stop button. */
export const AGENT_PANEL_RUNNING_SOURCES = new Set([
    'lorebook_agent',
    'map_updater',
    'map_evolution',
    'map_architect',
]);

/** Agent sources whose finish/error should refresh Campaign Records. */
export const MANIFEST_REFRESH_SOURCES = new Set([
    'lorebook_agent',
    'map_updater',
    'map_evolution',
    'map_architect',
]);

/**
 * @param {Record<string, unknown>} [metadata]
 * @returns {'state_tracker'|'lorebook_agent'|'map_updater'|'map_evolution'|'map_architect'}
 */
export function resolveTerminalSource(metadata = {}) {
    const source = metadata?.source;
    if (source === 'state_tracker') return 'state_tracker';
    if (source === 'map_updater') return 'map_updater';
    if (source === 'map_evolution') return 'map_evolution';
    if (source === 'map_architect') return 'map_architect';
    if (source === 'lorebook_agent') return 'lorebook_agent';
    return 'lorebook_agent';
}

/** @returns {Record<string, object[]>} */
export function createEmptyTerminalBuffers() {
    return Object.fromEntries(AGENT_TERMINAL_TAB_IDS.map(id => [id, []]));
}

/**
 * @param {string} type
 * @param {string} content
 * @param {Record<string, unknown>} [metadata]
 */
export function broadcastAgentStep(type, content, metadata = {}) {
    document.dispatchEvent(new CustomEvent('rt_lore_agent_step', {
        detail: { type, content, metadata, timestamp: metadata.timestamp || Date.now() },
    }));
}

/**
 * @param {string} type
 * @param {string} content
 * @param {Record<string, unknown>} [metadata]
 */
export function broadcastStateTrackerStep(type, content, metadata = {}) {
    broadcastAgentStep(type, content, { source: 'state_tracker', ...metadata });
}

/**
 * @param {string} tabId
 * @returns {boolean}
 */
export function isValidTerminalTab(tabId) {
    return AGENT_TERMINAL_TAB_IDS.includes(tabId);
}

/**
 * @param {string | undefined | null} tabId
 * @param {string} [fallback='lorebook_agent']
 * @returns {string}
 */
export function resolveActiveTerminalTab(tabId, fallback = 'lorebook_agent') {
    return isValidTerminalTab(tabId) ? tabId : fallback;
}

/** Reconcile buffered steps by object identity, with a separate stable node for token streaming. */
export function createTerminalFeed(feed, renderStep, commitKey) {
    const rows = new Map();
    const text = feed.ownerDocument.createTextNode('');
    const template = feed.ownerDocument.createElement('template');

    return (steps, streamText, expandedKeys, { scroll = true, forceScroll = false } = {}) => {
        const stream = streamText !== null;
        const switching = feed.classList.contains('rt-agent-terminal-feed-stream') !== stream;
        const liveSteps = stream ? null : new Set(steps);
        let follow;
        const beforeWrite = () => {
            follow ??= scroll && (forceScroll || feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 8);
        };
        if (forceScroll) beforeWrite();
        if (switching) {
            beforeWrite();
            feed.classList.toggle('rt-agent-terminal-feed-stream', stream);
            feed.replaceChildren(...(stream ? [text] : []));
            rows.clear();
        }
        if (stream) {
            if (text.data !== streamText) {
                beforeWrite();
                if (streamText.startsWith(text.data)) text.appendData(streamText.slice(text.length));
                else text.data = streamText;
            }
        } else {
            for (const [step, row] of rows) {
                if (liveSteps.has(step)) continue;
                beforeWrite();
                row.node.remove();
                rows.delete(step);
            }
            for (const step of steps) {
                const key = commitKey(step);
                const expanded = expandedKeys.has(key);
                const { content, type, timestamp } = step;
                const time = step.metadata?.time;
                const summary = JSON.stringify(step.metadata?.commitSummary);
                const previous = rows.get(step);
                const sameContent = previous && previous.content === content && previous.type === type
                    && previous.timestamp === timestamp && previous.time === time && previous.summary === summary;
                if (sameContent && previous.expanded === expanded) continue;
                beforeWrite();
                template.innerHTML = renderStep(step, expandedKeys);
                const node = template.content.firstElementChild;
                if (sameContent) {
                    const button = previous.node.querySelector('.rt-terminal-commit-toggle');
                    const nextButton = node.querySelector('.rt-terminal-commit-toggle');
                    if (button && nextButton) {
                        button.setAttribute('aria-expanded', String(expanded));
                        button.querySelector('i').className = nextButton.querySelector('i').className;
                        button.querySelector('span').textContent = nextButton.querySelector('span').textContent;
                        previous.node.querySelector('.rt-terminal-commit-details')?.remove();
                        const details = node.querySelector('.rt-terminal-commit-details');
                        if (details) previous.node.append(details);
                    }
                    previous.expanded = expanded;
                } else {
                    if (previous) previous.node.replaceWith(node);
                    else feed.append(node);
                    rows.set(step, { node, content, type, timestamp, time, summary, expanded });
                }
            }
        }
        if (follow && feed.scrollTop !== feed.scrollHeight - feed.clientHeight) feed.scrollTop = feed.scrollHeight;
    };
}

/** Paint the latest buffered state once per animation frame. */
export function createTerminalPaintScheduler(paint, requestFrame = globalThis.requestAnimationFrame) {
    let frame = null;
    return () => {
        frame ??= requestFrame(() => {
            frame = null;
            paint();
        });
    };
}
