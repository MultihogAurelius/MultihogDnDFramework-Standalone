import { describe, expect, jest, test } from '@jest/globals';
import { renderGenerationStatus } from '../public/scripts/multihog/generation-session-view.js';

/** Tiny DOM interface double: records text nodes and callbacks, without parsing trusted/untrusted HTML. */
function element(document) {
    return { ownerDocument: document, children: [], hidden: true, dataset: {},
        append(...nodes) { this.children.push(...nodes); },
        setAttribute: jest.fn(),
        replaceChildren: jest.fn(function () { this.children = []; }),
        addEventListener(type, handler) { this[type] = handler; } };
}
function region() { const document = { createElement: () => element(document) }; return element(document); }
function storyRegion({ smooth = true, story = true } = {}) {
    const htmlClasses = new Set(smooth ? ['rt-smooth-streaming'] : []);
    const chatClasses = new Set(story ? ['rt-story'] : []);
    const chat = { classList: { contains: name => chatClasses.has(name) } };
    const elements = new Map([['chat', chat]]);
    const listeners = new Map();
    const document = {
        documentElement: { classList: { contains: name => htmlClasses.has(name) } },
        getElementById: id => elements.get(id) || null,
        createElement: () => element(document),
        createTextNode: text => ({ textContent: text }),
        addEventListener: jest.fn((type, handler) => { listeners.set(type, handler); }),
        removeEventListener: jest.fn((type, handler) => { if (listeners.get(type) === handler) listeners.delete(type); }),
    };
    return { container: element(document), document, htmlClasses, chatClasses, listeners };
}
describe('actionable generation status region', () => {
    test('failures are literal text and Retry/Continue are accessible native buttons', () => {
        const container = region(), action = jest.fn();
        renderGenerationStatus(container, { kind: 'blocked', text: 'Reply saved; blocked.',
            failures: [{ kind: 'lorebook-agent', message: '<img src=x onerror=alert(1)>' }],
            actions: ['retry', 'continue-stale'] }, action);
        expect(container.hidden).toBe(false);
        expect(container.dataset.status).toBe('blocked');
        expect(container.children[1].children[0].textContent).toBe('lorebook-agent: <img src=x onerror=alert(1)>');
        const buttons = container.children[2].children;
        expect(buttons.map(button => [button.type, button.textContent])).toEqual([
            ['button', 'Retry failed jobs'], ['button', 'Continue with stale state'],
        ]);
        buttons[0].click(); expect(action).toHaveBeenCalledWith('retry');
    });
    test('unchanged snapshots preserve focused controls; pending actions disable them; idle hides the region', () => {
        const container = region(), action = jest.fn();
        const state = { kind: 'connection-error', text: 'Offline', actions: ['reconnect'] };
        renderGenerationStatus(container, state, action);
        const button = container.children[1].children[0];
        renderGenerationStatus(container, { ...state }, action);
        expect(container.replaceChildren).toHaveBeenCalledTimes(1);
        expect(container.children[1].children[0]).toBe(button);
        renderGenerationStatus(container, { ...state, disabled: true }, action);
        expect(container.children[1].children[0]).toBe(button);
        expect(button.disabled).toBe(true);
        expect(container.replaceChildren).toHaveBeenCalledTimes(1);
        renderGenerationStatus(container, { kind: 'idle', actions: [] }, action);
        expect(container.hidden).toBe(true); expect(container.children).toEqual([]);
    });
    test('uses custom stop labels for rebuild and post-turn controls', () => {
        const container = region(), action = jest.fn();
        renderGenerationStatus(container, { kind: 'working', text: 'Rebuilding campaign state: 36 required jobs remain.',
            actions: ['stop'], stopLabel: 'Stop rebuild' }, action);
        const button = container.children[1].children[0];
        expect(button.textContent).toBe('Stop rebuild');
        button.click();
        expect(action).toHaveBeenCalledWith('stop');
    });
    test('defers the map creation banner in Story Mode until Smooth Streaming finishes', () => {
        const { container, document, htmlClasses, chatClasses, listeners } = storyRegion();
        const action = jest.fn();
        const mapStatus = { kind: 'working', theme: 'map-architect', icon: 'fa-compass',
            text: 'Map Architect · Populating the map (Batch 1 of 3)…', actions: ['stop'], stopLabel: 'Stop remaining work' };

        renderGenerationStatus(container, mapStatus, action);
        expect(container.hidden).toBe(true);
        expect(listeners.has('rt_smooth_streaming_sync')).toBe(true);
        expect(listeners.has('rt_combat_reveal_sync')).toBe(true);

        // Newer status updates while still streaming replace the deferred snapshot.
        const batch2 = { ...mapStatus, text: 'Map Architect · Populating the map (Batch 2 of 3)…' };
        renderGenerationStatus(container, batch2, action);
        expect(container.hidden).toBe(true);
        expect(document.addEventListener).toHaveBeenCalledTimes(2);

        // Once Smooth Streaming finishes, the latest map banner reveals itself and detaches.
        htmlClasses.delete('rt-smooth-streaming');
        listeners.get('rt_smooth_streaming_sync')();
        expect(container.hidden).toBe(false);
        expect(container.dataset.theme).toBe('map-architect');
        expect(container.children[2].textContent).toBe('Map Architect · Populating the map (Batch 2 of 3)…');
        expect(document.removeEventListener).toHaveBeenCalledTimes(2);

        // Outside Story Mode, the banner shows immediately even while Smooth Streaming is active.
        htmlClasses.add('rt-smooth-streaming');
        chatClasses.delete('rt-story');
        renderGenerationStatus(container, mapStatus, action);
        expect(container.hidden).toBe(false);
        expect(container.dataset.theme).toBe('map-architect');

        // Clearing to idle while deferred detaches the listener and prevents stale reveals.
        chatClasses.add('rt-story');
        renderGenerationStatus(container, mapStatus, action);
        expect(container.hidden).toBe(true);
        renderGenerationStatus(container, { kind: 'idle', actions: [] }, action);
        expect(listeners.size).toBe(0);
    });
    test('does not defer map error barriers during Story Mode Smooth Streaming', () => {
        const { container, document } = storyRegion();
        renderGenerationStatus(container, { kind: 'blocked', theme: 'map-architect', icon: 'fa-circle-exclamation',
            text: 'Manual Map Architect work failed.', actions: ['retry', 'stop'] }, jest.fn());
        expect(container.hidden).toBe(false);
        expect(container.dataset.status).toBe('blocked');
        expect(document.addEventListener).not.toHaveBeenCalled();
    });
});
