import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { createGenerationDraftDisplay, getSmoothStreamingDelay } from '../public/scripts/multihog/generation-draft-display.js';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('reveals a durable batch over several frames without splitting Unicode code points', () => {
    const display = createGenerationDraftDisplay();
    const render = jest.fn();
    const text = '🙂'.repeat(22);
    display.show('run', text, '', render);
    expect(render).toHaveBeenLastCalledWith('🙂');
    jest.advanceTimersByTime(17);
    expect(render).toHaveBeenLastCalledWith('🙂🙂');
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(text);
});

test('extends the visible continuation with new snapshots and cancels frames when reset', () => {
    const display = createGenerationDraftDisplay();
    const render = jest.fn(), newer = jest.fn();
    display.show('run', 'Original text followed by a longer continuation.', 'Original text', render);
    expect(render.mock.lastCall[0]).toMatch(/^Original text /);
    const visible = render.mock.lastCall[0];
    display.show('run', 'Original text followed by a longer continuation. Another sentence.', '', newer);
    expect(newer.mock.lastCall[0].startsWith(visible)).toBe(true);
    display.reset();
    jest.runAllTimers();
    expect(render).toHaveBeenCalledTimes(1);
    expect(newer).toHaveBeenCalledTimes(1);
});

test('renders small live deltas immediately and paces large live bursts across frames', () => {
    const display = createGenerationDraftDisplay();
    const render = jest.fn();
    display.show('run', 'Hello ', '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith('Hello ');
    expect(render).toHaveBeenCalledTimes(1);

    const burst = 'Hello ' + 'world! '.repeat(20);
    display.show('run', burst, '', render, { live: true });
    expect(render.mock.calls.at(-1)[0].length).toBeGreaterThan('Hello '.length);
    expect(render.mock.calls.at(-1)[0].length).toBeLessThan(burst.length);
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(burst);
});

test('still renders when visible text is unchanged so reasoning-only updates paint', () => {
    const display = createGenerationDraftDisplay();
    const render = jest.fn();
    display.show('run', '', '', render, { live: true });
    display.show('run', '', '', render, { live: true });
    expect(render).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenLastCalledWith('');
});

test('paces large live reasoning bursts across frames', () => {
    const display = createGenerationDraftDisplay();
    const render = jest.fn();
    display.show('run', '', '', render, { live: true, reasoning: 'Thinking... ' });
    expect(render).toHaveBeenLastCalledWith('', 'Thinking... ');
    expect(render).toHaveBeenCalledTimes(1);

    const reasoningBurst = 'Thinking... ' + 'analyzing clues. '.repeat(12);
    display.show('run', '', '', render, { live: true, reasoning: reasoningBurst });
    expect(render.mock.calls.at(-1)[1].length).toBeGreaterThan('Thinking... '.length);
    expect(render.mock.calls.at(-1)[1].length).toBeLessThan(reasoningBurst.length);
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('', reasoningBurst);
});

test('getSmoothStreamingDelay matches speed slider and punctuation pauses', () => {
    expect(getSmoothStreamingDelay('', 50)).toBe(0);
    expect(getSmoothStreamingDelay('a', 50)).toBe(20);
    expect(getSmoothStreamingDelay(',', 50)).toBe(250);
    expect(getSmoothStreamingDelay('\n', 50)).toBe(250);
    expect(getSmoothStreamingDelay('.', 50)).toBe(500);
    expect(getSmoothStreamingDelay('a', 0)).toBe(40);
    expect(getSmoothStreamingDelay('a', 100)).toBeCloseTo(0.4);
});

test('smooth streaming decouples character pacing from faster backend preview updates', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 50, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();

    display.show('run', 'Hi, bye.', '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith('H');

    // Backend pushes more text before the 20ms delay elapses; display must NOT jump ahead.
    jest.advanceTimersByTime(5);
    display.show('run', 'Hi, bye. More!', '', render, { live: true });
    expect(render).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(15);
    expect(render).toHaveBeenLastCalledWith('Hi');

    jest.advanceTimersByTime(20);
    expect(render).toHaveBeenLastCalledWith('Hi,');

    // Comma pauses for 250ms at speed 50.
    jest.advanceTimersByTime(249);
    expect(render).toHaveBeenLastCalledWith('Hi,');
    jest.advanceTimersByTime(1);
    expect(render).toHaveBeenLastCalledWith('Hi, ');

    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Hi, bye. More!');
});

test('smooth streaming noThink renders reasoning immediately while pacing body text', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 50, noThink: true }),
        hasFocus: () => true,
    });
    const render = jest.fn();

    display.show('run', 'Hello', '', render, { live: true, reasoning: 'Long thought process' });
    expect(render).toHaveBeenLastCalledWith('H', 'Long thought process');

    jest.advanceTimersByTime(20);
    expect(render).toHaveBeenLastCalledWith('He', 'Long thought process');

    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Hello', 'Long thought process');
});

test('smooth streaming reveals reply text without waiting for a long reasoning backlog', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 0, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();
    display.show('run', '', '', render, { live: true, reasoning: 'x'.repeat(500) });
    display.show('run', 'Reply', '', render, { live: true, reasoning: 'x'.repeat(500) });
    jest.advanceTimersByTime(100);
    expect(render.mock.calls.at(-1)[1]).toHaveLength(500);
    expect(render.mock.calls.at(-1)[0].length).toBeGreaterThan(0);
});

test('smooth streaming ignores stale shorter checkpoints and drains before the final commit', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 50, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();
    display.show('run', 'abcdef', '', render, { live: true });
    jest.advanceTimersByTime(25);
    const before = render.mock.calls.at(-1)[0];
    display.show('run', 'abc', '', render, { live: false });
    expect(render.mock.calls.at(-1)[0].length).toBeGreaterThanOrEqual(before.length);

    const committed = jest.fn();
    expect(display.isPending()).toBe(true);
    display.onDrained(committed);
    expect(committed).not.toHaveBeenCalled();
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('abcdef');
    expect(committed).toHaveBeenCalledTimes(1);
});

test('smooth streaming reveals CYOA buttons immediately once the reveal reaches them', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 0, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();
    const text = 'Go.\n<button>1. A</button>\n<button>2. B</button>';
    display.show('run', text, '', render, { live: true });
    jest.advanceTimersByTime(10);
    expect(render.mock.calls.at(-1)[0].length).toBeLessThan(text.length);
    jest.advanceTimersByTime(4000);
    expect(render).toHaveBeenLastCalledWith(text);
    expect(display.isPending()).toBe(false);
});

test('smooth streaming bypasses pacing when the document does not have focus', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 0, noThink: false }),
        hasFocus: () => false,
    });
    const render = jest.fn();

    display.show('run', 'Instant text', '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith('Instant text');
    expect(render).toHaveBeenCalledTimes(1);
    expect(display.isSmoothStreaming()).toBe(false);
});

test('skip flushes smooth streaming, runs drain callback, and bypasses pacing for the rest of the run', () => {
    const onSmoothStreamingChange = jest.fn();
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
        hasFocus: () => true,
        onSmoothStreamingChange,
    });
    const render = jest.fn();
    const committed = jest.fn();

    expect(display.skip()).toBe(false);
    display.show('run-1', 'Hello world', '', render, { live: true });
    expect(display.isSmoothStreaming()).toBe(true);
    expect(onSmoothStreamingChange).toHaveBeenLastCalledWith(true);
    expect(render).toHaveBeenLastCalledWith('H');

    display.onDrained(committed);
    expect(committed).not.toHaveBeenCalled();

    expect(display.skip()).toBe(true);
    expect(display.isSmoothStreaming()).toBe(false);
    expect(onSmoothStreamingChange).toHaveBeenLastCalledWith(false);
    expect(render).toHaveBeenLastCalledWith('Hello world');
    expect(committed).toHaveBeenCalledTimes(1);

    // Further chunks in the same skipped run render immediately without re-enabling smooth streaming.
    display.show('run-1', 'Hello world, more text.', '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith('Hello world, more text.');
    expect(display.isSmoothStreaming()).toBe(false);

    // A new run resumes smooth streaming.
    display.show('run-2', 'Next turn', '', render, { live: true });
    expect(display.isSmoothStreaming()).toBe(true);
    expect(onSmoothStreamingChange).toHaveBeenLastCalledWith(true);
    expect(render).toHaveBeenLastCalledWith('N');
    display.reset();
    expect(display.isSmoothStreaming()).toBe(false);
    expect(onSmoothStreamingChange).toHaveBeenLastCalledWith(false);
});

test('disabling smooth streaming mid-stream flushes buffered text and clears smooth state', () => {
    let enabled = true;
    const onSmoothStreamingChange = jest.fn();
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled, speed: 40, noThink: false }),
        hasFocus: () => true,
        onSmoothStreamingChange,
    });
    const render = jest.fn();
    const committed = jest.fn();

    display.show('run', 'Testing toggle off.', '', render, { live: true });
    display.onDrained(committed);
    expect(display.isSmoothStreaming()).toBe(true);

    enabled = false;
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Testing toggle off.');
    expect(committed).toHaveBeenCalledTimes(1);
    expect(display.isSmoothStreaming()).toBe(false);
    expect(onSmoothStreamingChange).toHaveBeenLastCalledWith(false);
});

test('reaching CYOA buttons clears smooth streaming state and keeps subsequent buttons unpaced', () => {
    const onSmoothStreamingChange = jest.fn();
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 0, noThink: false }),
        hasFocus: () => true,
        onSmoothStreamingChange,
    });
    const render = jest.fn();
    const text = 'Go.\n<button>1. A</button>';
    display.show('run', text, '', render, { live: true });
    expect(display.isSmoothStreaming()).toBe(true);

    jest.advanceTimersByTime(4000);
    expect(render).toHaveBeenLastCalledWith(text);
    expect(display.isSmoothStreaming()).toBe(false);
    expect(onSmoothStreamingChange).toHaveBeenLastCalledWith(false);

    const more = text + '\n<button>2. B</button>';
    display.show('run', more, '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith(more);
    expect(display.isSmoothStreaming()).toBe(false);
});
