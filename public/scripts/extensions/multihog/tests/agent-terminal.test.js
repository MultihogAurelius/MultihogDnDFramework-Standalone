import { describe, expect, it, vi } from 'vitest';
import {
    AGENT_TERMINAL_TAB_IDS,
    createEmptyTerminalBuffers,
    isValidTerminalTab,
    createTerminalFeed,
    createTerminalPaintScheduler,
    resolveTerminalSource,
} from '../src/ui/panel/agent-terminal.js';

describe('agent terminal helpers', () => {
    it('routes known metadata sources to terminal tabs', () => {
        expect(resolveTerminalSource({})).toBe('lorebook_agent');
        expect(resolveTerminalSource({ source: 'state_tracker' })).toBe('state_tracker');
        expect(resolveTerminalSource({ source: 'lorebook_agent' })).toBe('lorebook_agent');
        expect(resolveTerminalSource({ source: 'map_updater' })).toBe('map_updater');
        expect(resolveTerminalSource({ source: 'map_evolution' })).toBe('map_evolution');
        expect(resolveTerminalSource({ source: 'map_architect' })).toBe('map_architect');
    });

    it('creates isolated per-source buffers', () => {
        const buffers = createEmptyTerminalBuffers();
        buffers.lorebook_agent.push({ type: 'thought', content: 'Lore step' });
        buffers.map_updater.push({ type: 'start', content: 'Map updater start' });

        expect(buffers.lorebook_agent).toHaveLength(1);
        expect(buffers.map_updater).toHaveLength(1);
        expect(buffers.map_evolution).toHaveLength(0);
        expect(buffers.map_architect).toHaveLength(0);
        expect(buffers.state_tracker).toHaveLength(0);
    });

    it('clears only the targeted source buffer on start', () => {
        const buffers = createEmptyTerminalBuffers();
        buffers.lorebook_agent.push({ type: 'thought', content: 'Keep me' });
        buffers.map_updater.push({ type: 'thought', content: 'Old updater step' });

        const source = resolveTerminalSource({ source: 'map_updater' });
        buffers[source] = [];
        buffers[source].push({ type: 'start', content: 'Initializing Map Updater...' });

        expect(buffers.lorebook_agent).toHaveLength(1);
        expect(buffers.map_updater).toHaveLength(1);
        expect(buffers.map_updater[0].type).toBe('start');
    });

    it('validates terminal tab ids', () => {
        AGENT_TERMINAL_TAB_IDS.forEach(id => expect(isValidTerminalTab(id)).toBe(true));
        expect(isValidTerminalTab('not_a_tab')).toBe(false);
    });

    it('renders expandable commit details on terminal steps with commitSummary', async () => {
        const { renderLorebookTerminal, terminalCommitKey } = await import('../renderer.js');
        const step = {
            type: 'finish',
            content: 'Map Updater saved changes.',
            timestamp: 1700000000000,
            metadata: {
                generationId: 'run-1',
                jobId: 'job-1',
                source: 'map_updater',
                commitSummary: {
                    items: [{ label: 'Site: Oakvale · UPDATE_EXISTING', detail: 'Updated <script>safe</script>' }],
                },
            },
        };

        const collapsed = renderLorebookTerminal([step]);
        expect(collapsed).toContain('rt-terminal-commit-toggle');
        expect(collapsed).toContain('aria-expanded="false"');
        expect(collapsed).toContain('Details');
        expect(collapsed).not.toContain('rt-terminal-commit-details');

        const expandedKeys = new Set([terminalCommitKey(step)]);
        const expanded = renderLorebookTerminal([step], { expandedCommitKeys: expandedKeys });
        expect(expanded).toContain('aria-expanded="true"');
        expect(expanded).toContain('Hide details');
        expect(expanded).toContain('rt-terminal-commit-details');
        expect(expanded).toContain('Site: Oakvale · UPDATE_EXISTING');
        expect(expanded).not.toContain('<script>');
        expect(expanded).toContain('&lt;script&gt;safe&lt;/script&gt;');
    });
});

function terminalFixture() {
    const children = [];
    const classes = new Set();
    const template = { content: {}, set innerHTML(content) {
        const node = {
            content,
            remove: () => children.splice(children.indexOf(node), 1),
            replaceWith: replacement => children.splice(children.indexOf(node), 1, replacement),
        };
        this.content.firstElementChild = node;
    } };
    const feed = { children, scrollTop: 0, scrollHeight: 100, clientHeight: 20,
        classList: { contains: cls => classes.has(cls), toggle: (cls, value) => value ? classes.add(cls) : classes.delete(cls) },
        ownerDocument: { createElement: () => template, createTextNode: data => ({ data, appendData(tail) { this.data += tail; } }) },
        replaceChildren: vi.fn((...nodes) => { children.splice(0, children.length, ...nodes); }),
        append: vi.fn(node => { children.push(node); }),
    };
    const markup = vi.fn(step => step.content);
    return { feed, markup, paint: createTerminalFeed(feed, markup, step => step.content) };
}

it('coalesces a burst and preserves unaffected terminal rows, including after an existing step changes', () => {
    const { feed, paint, markup } = terminalFixture();
    const initial = { content: 'Start' }, error = { content: 'Transient error' }, retry = { content: 'Retry' };
    const steps = [initial];
    const expandedKeys = new Set();
    paint(steps, null, expandedKeys);
    const original = feed.children[0];

    let frame;
    const schedule = vi.fn(callback => { frame = callback; return 1; });
    const requestPaint = createTerminalPaintScheduler(() => paint(steps, null, expandedKeys), schedule);
    steps.push(error);
    requestPaint();
    steps.push(retry);
    requestPaint();
    requestPaint();
    expect(schedule).toHaveBeenCalledOnce();
    frame();
    expect(feed.children.map(row => row.content)).toEqual(['Start', 'Transient error', 'Retry']);
    expect(feed.children[0]).toBe(original);
    expect(markup).toHaveBeenCalledTimes(3);
    expect(feed.replaceChildren).not.toHaveBeenCalled();
    expect(feed.scrollTop).toBe(0);

    const retryNode = feed.children[2];
    error.content = 'Cancelled';
    paint(steps, null, expandedKeys);
    paint(steps, null, expandedKeys);
    expect(feed.children[1].content).toBe('Cancelled');
    expect(feed.children[0]).toBe(original);
    expect(feed.children[2]).toBe(retryNode);
    expect(markup).toHaveBeenCalledTimes(4);
    paint([error, retry], null, expandedKeys);
    expect(feed.children[1]).toBe(retryNode);
});

it('extends the same token text node through live updates and clears on a new attempt', () => {
    const { feed, paint } = terminalFixture();
    const keys = new Set();
    paint([], 'working', keys);
    const text = feed.children[0];
    paint([], 'working…', keys);
    paint([], 'working…', keys);
    expect(feed.children[0]).toBe(text);
    expect(text.data).toBe('working…');
    expect(feed.replaceChildren).toHaveBeenCalledOnce();
    paint([], '', keys);
    expect(text.data).toBe('');
    paint([{ content: 'Stopped' }], null, keys);
    expect(feed.children.map(row => row.content)).toEqual(['Stopped']);
});
