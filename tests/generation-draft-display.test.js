import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { closeStreamingEmphasis, createAssistantSnapshotFilter, createGenerationDraftDisplay, getSmoothStreamingDelay } from '../public/scripts/multihog/generation-draft-display.js';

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

test('smooth streaming clamps buffered targetText when clampTarget is set for combat slice gating', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 50, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();
    display.show('run-clamp', 'Slice 0.\n\nSlice 1.\n\nSlice 2.', '', render, { live: true });
    jest.advanceTimersByTime(40);
    expect(render.mock.calls.at(-1)[0].length).toBeLessThan('Slice 0.'.length);

    display.show('run-clamp', 'Slice 0.', '', render, { live: true, clampTarget: true });
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Slice 0.');
});

test.each(['', 'The gate'])('smooth streams a committed reply after a missing or partial preview (%j)', preview => {
    const display = createGenerationDraftDisplay({ getSmoothStreaming: () => ({ enabled: true, speed: 50 }) });
    const render = jest.fn();
    const committed = jest.fn();
    const text = 'The gate creaks open.';
    if (preview) {
        display.show('run', preview, '', render);
        jest.runAllTimers();
    }

    display.finish('run', () => display.show('run', text, '', render), committed);
    expect(render).toHaveBeenLastCalledWith(preview ? preview + ' ' : 'T');
    expect(committed).not.toHaveBeenCalled();
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(text);
    expect(committed).toHaveBeenCalledTimes(1);
});

test('a skipped reveal or forced commit bypasses pacing for the final reply', () => {
    const display = createGenerationDraftDisplay({ getSmoothStreaming: () => ({ enabled: true, speed: 50 }) });
    const reveal = jest.fn(), committed = jest.fn();
    display.show('run', 'The gate', '', jest.fn());
    display.skip();
    display.finish('run', reveal, committed);
    display.finish('next', reveal, committed, { forceCommit: true });
    expect(reveal).not.toHaveBeenCalled();
    expect(committed).toHaveBeenCalledTimes(2);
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

test('smooth streaming continues pacing when the document does not have focus', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 0, noThink: false }),
    });
    const render = jest.fn();
    const origDocument = global.document;
    global.document = { hidden: false, hasFocus: () => false };
    try {
        display.show('run', 'Smooth text', '', render, { live: true });
        expect(render).toHaveBeenLastCalledWith('S');
        expect(display.isSmoothStreaming()).toBe(true);
        jest.runAllTimers();
        expect(render).toHaveBeenLastCalledWith('Smooth text');
        expect(display.isSmoothStreaming()).toBe(false);
    } finally {
        global.document = origDocument;
    }
});

test('hiding the tab drains a pending commit and showing it resumes pacing new text', () => {
    let hidden = false;
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 0 }),
        isHidden: () => hidden,
    });
    const render = jest.fn();
    const commit = jest.fn();
    display.finish('run', () => display.show('run', 'Narrator reply.', '', render), commit);
    expect(commit).not.toHaveBeenCalled();

    hidden = true;
    display.flushHidden();
    expect(render).toHaveBeenLastCalledWith('Narrator reply.');
    expect(commit).toHaveBeenCalledTimes(1);
    expect(display.isSmoothStreaming()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);

    const nextCommit = jest.fn();
    const nextText = 'Narrator reply. Another scene.';
    display.finish('run', () => display.show('run', nextText, '', render), nextCommit);
    expect(render).toHaveBeenLastCalledWith(nextText);
    expect(nextCommit).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    hidden = false;
    display.show('run', nextText + ' Then they left.', '', render);
    expect(render).toHaveBeenLastCalledWith(nextText + ' ');
    expect(display.isSmoothStreaming()).toBe(true);
});

test('hiding the tab preserves an explicit pause until the player resumes', () => {
    let hidden = false;
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true }),
        isHidden: () => hidden,
    });
    const render = jest.fn();
    display.show('run', 'Paused reply.', '', render);
    display.togglePause();
    const commit = jest.fn();
    display.onDrained(commit);

    hidden = true;
    display.flushHidden();
    expect(display.isPaused()).toBe(true);
    expect(commit).not.toHaveBeenCalled();

    display.togglePause();
    expect(render).toHaveBeenLastCalledWith('Paused reply.');
    expect(commit).toHaveBeenCalledTimes(1);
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

    // Large live bursts after skipping Smooth Streaming still use normal burst smoothing.
    const burst = 'Hello world, more text.' + ' arriving in a burst'.repeat(6);
    display.show('run-1', burst, '', render, { live: true });
    expect(display.isSmoothStreaming()).toBe(false);
    expect(render.mock.calls.at(-1)[0].length).toBeGreaterThan('Hello world, more text.'.length);
    expect(render.mock.calls.at(-1)[0].length).toBeLessThan(burst.length);
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(burst);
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

test('turns off smooth streaming flag once drained and allows clearSkip to re-enable pacing for the next combat slice', () => {
    const onSmoothStreamingChange = jest.fn();
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 50, noThink: false }),
        hasFocus: () => true,
        onSmoothStreamingChange,
    });
    const render = jest.fn();

    display.show('combat-run', 'Hi', '', render, { live: true });
    expect(display.isSmoothStreaming()).toBe(true);
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Hi');
    expect(display.isSmoothStreaming()).toBe(false);
    expect(onSmoothStreamingChange).toHaveBeenLastCalledWith(false);

    // If the player skips slice 1, clearing skip before slice 2 resumes smooth streaming from the previous end.
    display.show('combat-run', 'Hi there!', '', render, { live: true });
    expect(display.skip()).toBe(true);
    expect(render).toHaveBeenLastCalledWith('Hi there!');
    expect(display.isSmoothStreaming()).toBe(false);

    display.clearSkip();
    display.show('combat-run', 'Hi there! Next.', '', render, { live: true });
    expect(display.isSmoothStreaming()).toBe(true);
    expect(render).toHaveBeenLastCalledWith('Hi there! ');
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Hi there! Next.');
    expect(display.isSmoothStreaming()).toBe(false);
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

test('smooth streaming never flashes partial <choices> prefixes before flushing the block', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();

    // Live chunk split mid-tag: "<choic" must be held back while smooth streaming.
    display.show('run', 'Go.\n<choic', '', render, { live: true });
    jest.advanceTimersByTime(1000);
    for (const [rendered] of render.mock.calls) {
        expect(rendered).not.toMatch(/<choi?c?$/i);
        expect(rendered).not.toMatch(/<$/);
    }

    // Once "<choices" completes, the whole choice block flushes immediately without flashing partial tags.
    const full = 'Go.\n<choices>\n<button>1. A</button>\n</choices>';
    display.show('run', full, '', render, { live: true });
    jest.advanceTimersByTime(1000);
    for (const [rendered] of render.mock.calls) {
        expect(rendered).not.toMatch(/<c(?:h(?:o(?:i(?:c(?:e(?:s)?)?)?)?)?)?$/i);
    }
    expect(render).toHaveBeenLastCalledWith(full);
    expect(display.isSmoothStreaming()).toBe(false);
});

test('smooth streaming reveals complete XP awards atomically and holds back partial prefixes', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();

    // Bracketed XP award jumps in atomically.
    const bracket = 'Done! [XP:PARTY:150|Found the vault] Onward.';
    display.show('xp-1', bracket, '', render, { live: true });
    jest.runAllTimers();
    for (const [rendered] of render.mock.calls) {
        expect(rendered).not.toMatch(/\[XP:[^\]]*$/i);
    }
    expect(render).toHaveBeenLastCalledWith(bracket);

    // Alternative paren XP award jumps in atomically.
    const alt = 'Nice! **(Party XP: +150 | Found the vault)** Onward.';
    render.mockClear();
    display.show('xp-2', alt, '', render, { live: true });
    jest.runAllTimers();
    for (const [rendered] of render.mock.calls) {
        expect(rendered).not.toMatch(/\(\s*Party\s+XP:[^)]*$/i);
    }
    expect(render).toHaveBeenLastCalledWith(alt);

    const award = '(XP: PARTY +100 | Found the Ruined Vestry and the fallen pack\'s drag-cache)';
    const reply = 'Done.\n\n' + award + '\n\n(Status: 68/68 HP) | (XP: 36,100/48,000)';
    render.mockClear();
    display.show('xp-vestry', reply, '', render, { live: true });
    jest.runAllTimers();
    for (const [shown] of render.mock.calls) {
        expect(shown).not.toMatch(/\(XP: PARTY[^)]*$/);
    }
    expect(render.mock.calls.some(([shown]) => shown.includes(award))).toBe(true);

    // Live split mid-XP tag never flashes raw syntax.
    render.mockClear();
    display.show('xp-3', 'Win! [XP:PARTY:150|Found', '', render, { live: true });
    jest.runAllTimers();
    for (const [rendered] of render.mock.calls) {
        expect(rendered).not.toMatch(/\[XP:[^\]]*$/i);
    }
    display.show('xp-3', 'Win! [XP:PARTY:150|Found the vault] Next.', '', render, { live: true });
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Win! [XP:PARTY:150|Found the vault] Next.');
});

test('smooth streaming reveals dice roll cards atomically and holds back partial roll syntax', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();

    // Two-line skill check + roll reveals together without flashing the check line alone.
    const skill = 'You look.\n*(Perception: DC 12)*\n*(Roll: 14 [Roll] + 3 [Mod] = 17 — success)*\nFound!';
    display.show('roll-1', skill, '', render, { live: true });
    jest.runAllTimers();
    for (const [rendered] of render.mock.calls) {
        expect(rendered).not.toMatch(/\*\(Perception: DC 12\)\*$/i);
        expect(rendered).not.toMatch(/\*\(Roll:[^)]*$/i);
    }
    expect(render).toHaveBeenLastCalledWith(skill);

    // Single-line attack roll reveals atomically.
    const attack = 'Hit! *(Attack: 15 [Roll] + 5 [Mod] = 20 vs AC 14)* Nice.';
    render.mockClear();
    display.show('roll-2', attack, '', render, { live: true });
    jest.runAllTimers();
    for (const [rendered] of render.mock.calls) {
        expect(rendered).not.toMatch(/\*\(Attack:[^)]*$/i);
    }
    expect(render).toHaveBeenLastCalledWith(attack);

    // Custom roll reveals atomically.
    const custom = 'Test. *(Luck: 2d6 → 8 | success)* Done.';
    render.mockClear();
    display.show('roll-3', custom, '', render, { live: true });
    jest.runAllTimers();
    for (const [rendered] of render.mock.calls) {
        expect(rendered).not.toMatch(/\*\(Luck:[^)]*$/i);
    }
    expect(render).toHaveBeenLastCalledWith(custom);

    // Live split across the two-line check + roll never flashes '*', '(Persuasion: DC 12)', or '(Persuasion: DC 12)\n*'.
    render.mockClear();
    const fullCheck = '*(Persuasion: DC 12)*\n*(Roll: 15 [Roll] + 1 [Mod] = 16 — success)*\nYour voice stays gentle.';
    for (let i = 1; i < fullCheck.indexOf('\nYour voice'); i++) {
        display.show('roll-4', fullCheck.slice(0, i), '', render, { live: true });
        jest.advanceTimersByTime(60);
    }
    for (const [rendered] of render.mock.calls) {
        expect(rendered).toBe('');
    }
    display.show('roll-4', fullCheck, '', render, { live: true });
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(fullCheck);

    // Pausing after a dice roll holds before the following prose starts typing.
    render.mockClear();
    const withPause = '*(Attack: 15 [Roll] + 5 [Mod] = 20 vs AC 14)* Hit!';
    display.show('roll-5', withPause, '', render, { live: true });
    const rollOnly = '*(Attack: 15 [Roll] + 5 [Mod] = 20 vs AC 14)*';
    expect(render).toHaveBeenLastCalledWith(rollOnly);
    jest.advanceTimersByTime(1499);
    expect(render).toHaveBeenLastCalledWith(rollOnly);
    jest.advanceTimersByTime(1);
    expect(render).toHaveBeenLastCalledWith(rollOnly + ' ');
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(withPause);

    // Live roll completed mid-buffer jumps immediately to the finished badge and pauses before prose.
    render.mockClear();
    const partial = '*(Persuasion: DC 12)*\n*(Roll: 15';
    display.show('roll-6', partial, '', render, { live: true });
    jest.advanceTimersByTime(120);
    expect(render).toHaveBeenLastCalledWith('');
    const completeRoll = '*(Persuasion: DC 12)*\n*(Roll: 15 [Roll] + 1 [Mod] = 16 — success)*';
    display.show('roll-6', completeRoll + '\nNext.', '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith(completeRoll);
    jest.advanceTimersByTime(1499);
    expect(render).toHaveBeenLastCalledWith(completeRoll);
    jest.advanceTimersByTime(1);
    expect(render).toHaveBeenLastCalledWith(completeRoll + '\n');
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(completeRoll + '\nNext.');
});

test('smooth streaming applies speed slider changes in real time during an active reveal', () => {
    let speed = 0;
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed, noThink: false }),
        hasFocus: () => true,
    });
    const render = jest.fn();

    display.show('speed-live', 'abcdef', '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith('a');

    // Still waiting for the 40ms tick at speed 0.
    jest.advanceTimersByTime(10);
    expect(render).toHaveBeenLastCalledWith('a');

    // Raise speed to 100 mid-stream and refresh: next tick advances immediately at the faster pace.
    speed = 100;
    display.refreshSettings();
    expect(render.mock.calls.at(-1)[0].length).toBeGreaterThan(1);
    jest.advanceTimersByTime(4);
    expect(render).toHaveBeenLastCalledWith('abcdef');
});

test('reveals every tool round before mounting a batch, including calls arriving during drain', () => {
    const display = createGenerationDraftDisplay({ getSmoothStreaming: () => ({ enabled: true }), hasFocus: () => true });
    const frames = [];
    const show = ({ mes }) => display.show('run', mes, '', text => frames.push(text));
    const prose = mes => ({ mes, extra: { is_tool_intermediary: true } });
    const drawer = { mes: 'Tool calls', extra: { tool_invocations: [] } };
    show(prose('Before'));
    const messages = [prose('Before the roll'), drawer];
    display.drainInterrupts(messages, () => true, show, () => frames.push('mounted'));
    messages.push(prose('After the roll'), drawer, prose('Combat starts'));
    expect(frames).toEqual(['B']);
    jest.runAllTimers();
    expect(frames.slice(-1)).toEqual(['mounted']);
    expect(frames.indexOf('Before the roll')).toBeGreaterThan(0);
    expect(frames.indexOf('After the roll')).toBeGreaterThan(frames.indexOf('Before the roll'));
    expect(frames.indexOf('Combat starts')).toBeGreaterThan(frames.indexOf('After the roll'));
    expect(frames).not.toContain('Tool calls');
});

test('a tool round without a preview starts paced and navigation cancels the queued mount', () => {
    const display = createGenerationDraftDisplay({ getSmoothStreaming: () => ({ enabled: true }), hasFocus: () => true });
    const render = jest.fn();
    const mount = jest.fn();
    let active = true;
    const messages = [{ mes: 'First round', extra: { is_tool_intermediary: true } }];
    display.drainInterrupts(messages, () => active, message => display.show('run', message.mes, '', render), mount);
    expect(render).toHaveBeenLastCalledWith('F');
    active = false;
    jest.runAllTimers();
    expect(mount).not.toHaveBeenCalled();
});

test('togglePause pauses and resumes smooth streaming without losing buffered chunks or skip behavior', () => {
    const onPauseChange = jest.fn();
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
        onPauseChange,
    });
    const render = jest.fn();
    const committed = jest.fn();

    expect(display.togglePause()).toBe(false);
    display.show('pause-run', 'Hello', '', render, { live: true });
    display.onDrained(committed);
    expect(display.isSmoothStreaming()).toBe(true);
    expect(display.isPaused()).toBe(false);
    expect(render).toHaveBeenLastCalledWith('H');

    expect(display.togglePause()).toBe(true);
    expect(display.isPaused()).toBe(true);
    expect(display.isSmoothStreaming()).toBe(true);
    expect(onPauseChange).toHaveBeenLastCalledWith(true);

    // Chunks arriving while paused update the buffer without advancing visible text.
    display.show('pause-run', 'Hello world', '', render, { live: true });
    jest.advanceTimersByTime(500);
    expect(render).toHaveBeenLastCalledWith('H');
    expect(committed).not.toHaveBeenCalled();

    // Resuming continues revealing from where it paused.
    expect(display.togglePause()).toBe(true);
    expect(display.isPaused()).toBe(false);
    expect(onPauseChange).toHaveBeenLastCalledWith(false);
    jest.advanceTimersByTime(50);
    expect(render.mock.calls.at(-1)[0].length).toBeGreaterThan(1);

    // Skipping while paused clears pause and reveals everything immediately.
    expect(display.togglePause()).toBe(true);
    expect(display.isPaused()).toBe(true);
    expect(display.skip()).toBe(true);
    expect(display.isPaused()).toBe(false);
    expect(display.isSmoothStreaming()).toBe(false);
    expect(onPauseChange).toHaveBeenLastCalledWith(false);
    expect(render).toHaveBeenLastCalledWith('Hello world');
    expect(committed).toHaveBeenCalledTimes(1);
});

test('disabling smooth streaming while paused flushes buffered text and clears pause', () => {
    let enabled = true;
    const onPauseChange = jest.fn();
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled, speed: 40, noThink: false }),
        onPauseChange,
    });
    const render = jest.fn();

    display.show('pause-disable', 'Hello world', '', render, { live: true });
    expect(display.togglePause()).toBe(true);
    expect(display.isPaused()).toBe(true);

    enabled = false;
    display.refreshSettings();
    expect(display.isPaused()).toBe(false);
    expect(display.isSmoothStreaming()).toBe(false);
    expect(onPauseChange).toHaveBeenLastCalledWith(false);
    expect(render).toHaveBeenLastCalledWith('Hello world');
});

test('Space skips the rest of the same turn across a tool drawer', () => {
    const display = createGenerationDraftDisplay({ getSmoothStreaming: () => ({ enabled: true }), hasFocus: () => true });
    const render = jest.fn();
    display.show('run', 'Checking', '', render);
    display.drainInterrupts([{ extra: { tool_invocations: [] } }], () => true, jest.fn(), () => {
        display.show('run', 'Result', '', render);
    });
    display.skip();
    expect(render).toHaveBeenLastCalledWith('Result');
    expect(display.isPending()).toBe(false);
});

test('aligns trailing whitespace trimmed at a slice boundary without flushing the next slice', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 50, noThink: false }),
    });
    const render = jest.fn();
    display.show('combat', 'Goblin misses.   ', '', render, { live: true });
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Goblin misses.   ');
    expect(display.getVisibleLength()).toBe('Goblin misses.   '.length);

    // Server trims trailing spaces at the slice commit boundary and appends the next slice.
    const next = 'Goblin misses.\n\nHero strikes back!';
    display.show('combat', next, '', render, { live: true });
    expect(display.isSmoothStreaming()).toBe(true);
    expect(render.mock.calls.at(-1)[0].length).toBeLessThan(next.length);
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(next);
});

test('smooth streaming closes in-progress bold spans immediately and keeps trailing whitespace outside closing markers', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
    });
    const render = jest.fn();
    const text = 'The **ancient blade** gleams.';
    display.show('bold-1', text, '', render, { live: true });
    jest.runAllTimers();

    const frames = render.mock.calls.map(([shown]) => shown);
    expect(frames).toContain('The **a**');
    expect(frames).toContain('The **ancient** ');
    expect(frames).toContain('The **ancient blade**');
    expect(frames).not.toContain('The *');
    expect(frames).not.toContain('The **');
    expect(frames).not.toContain('The **a');
    expect(frames).not.toContain('The **ancient **');
    expect(frames.at(-1)).toBe(text);
});

test('smooth streaming keeps combat headings and punctuation-adjacent bold spans closed from the first character', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
    });
    const render = jest.fn();
    const heading = '**⚔️ Ford**\nStrikes!';
    display.show('bold-heading', heading, '', render, { live: true });
    jest.runAllTimers();
    const headingFrames = render.mock.calls.map(([shown]) => shown);
    expect(headingFrames).not.toContain('*');
    expect(headingFrames).not.toContain('**');
    expect(headingFrames).toContain('**⚔️ Ford**');
    expect(headingFrames.at(-1)).toBe(heading);

    render.mockClear();
    const quoted = '“**Hello**”';
    display.show('bold-quote', quoted, '', render, { live: true });
    jest.runAllTimers();
    const quoteFrames = render.mock.calls.map(([shown]) => shown);
    expect(quoteFrames).not.toContain('“*');
    expect(quoteFrames).not.toContain('“**');
    expect(quoteFrames).toContain('“**H**');
    expect(quoteFrames.at(-1)).toBe(quoted);
});

test('closeStreamingEmphasis handles triple asterisks, nested emphasis, and multiple bold spans on one line', () => {
    const triple = '***bold italic***!';
    expect(closeStreamingEmphasis('***b', triple)).toBe('***b***');
    expect(closeStreamingEmphasis('***bold italic*', triple)).toBe('***bold italic***');
    expect(closeStreamingEmphasis('***bold italic**', triple)).toBe('***bold italic***');
    expect(closeStreamingEmphasis('***bold italic***', triple)).toBe('***bold italic***');

    const nested = '**bold *italic* end**';
    expect(closeStreamingEmphasis('**bold *', nested)).toBe('**bold** ');
    expect(closeStreamingEmphasis('**bold *i', nested)).toBe('**bold *i***');
    expect(closeStreamingEmphasis('**bold *italic* e', nested)).toBe('**bold *italic* e**');

    const multi = '**Alice** hits **Bob** hard.';
    expect(closeStreamingEmphasis('**Alice** hits **', multi)).toBe('**Alice** hits ');
    expect(closeStreamingEmphasis('**Alice** hits **B', multi)).toBe('**Alice** hits **B**');
});

test('closeStreamingEmphasis ignores code spans, fenced blocks, horizontal rules, and unclosed markers', () => {
    const inlineCode = 'Use `**code**` here.';
    expect(closeStreamingEmphasis('Use `**co', inlineCode)).toBe('Use `**co');

    const fenced = '```\n**not bold**\n```\nAfter.';
    expect(closeStreamingEmphasis('```\n**not', fenced)).toBe('```\n**not');

    const hr = '***\nNext **bold**';
    expect(closeStreamingEmphasis('***\nNext **b', hr)).toBe('***\nNext **b**');
    expect(closeStreamingEmphasis('**', hr)).toBe('**');

    const unclosed = 'Literal **never closed.';
    expect(closeStreamingEmphasis('Literal **nev', unclosed)).toBe('Literal **nev');
});

test('smooth streaming keeps partial bold XP and roll tags hidden until complete', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
    });
    const render = jest.fn();
    const xp = 'Win! **(Party XP: +150 | Found the vault)** Onward.';
    display.show('bold-xp', xp, '', render, { live: true });
    jest.runAllTimers();
    for (const [shown] of render.mock.calls) {
        expect(shown).not.toMatch(/\(\s*Party\s+XP:[^)]*$/i);
        expect(shown).not.toMatch(/\*\*\(Party XP:[^)]*\*\*/i);
    }
    expect(render).toHaveBeenLastCalledWith(xp);

    render.mockClear();
    display.show('bold-roll-partial', 'Hit! **(Attack: 17', '', render, { live: true });
    jest.advanceTimersByTime(1000);
    for (const [shown] of render.mock.calls) {
        expect('Hit! '.startsWith(shown)).toBe(true);
    }
    expect(render).toHaveBeenLastCalledWith('Hit! ');
    const fullRoll = 'Hit! **(Attack: 17 [Roll] + 7 [Mod, including Road Rustle] = 24 vs AC 16)**';
    display.show('bold-roll-partial', fullRoll + ' Done.', '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith(fullRoll);
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(fullRoll + ' Done.');
});

test('smooth streaming reveals combat turn headings atomically with a brief pause and holds back partial headings', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 40, noThink: false }),
    });
    const render = jest.fn();

    const text = '**⚔️ Ford**\n\nStrikes!\n\n**⚔ Bandit**\n\nLunges!';
    display.show('turn-1', text, '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith('**⚔️ Ford**');
    jest.advanceTimersByTime(499);
    expect(render).toHaveBeenLastCalledWith('**⚔️ Ford**');
    jest.advanceTimersByTime(1);
    expect(render).toHaveBeenLastCalledWith('**⚔️ Ford**\n');
    jest.runAllTimers();

    const frames = render.mock.calls.map(([shown]) => shown);
    for (const partial of ['**⚔️ F**', '**⚔️ Fo**', '**⚔️ For**', '**⚔ B**', '**⚔ Ban**']) {
        expect(frames.some(frame => frame.endsWith(partial))).toBe(false);
    }
    expect(frames).toContain('**⚔️ Ford**\n\nStrikes!\n\n**⚔ Bandit**');
    expect(frames.at(-1)).toBe(text);

    render.mockClear();
    display.show('turn-2', 'Prev.\n\n**⚔️ Gob', '', render, { live: true });
    jest.advanceTimersByTime(1500);
    for (const [shown] of render.mock.calls) {
        expect('Prev.\n\n'.startsWith(shown)).toBe(true);
    }
    expect(render).toHaveBeenLastCalledWith('Prev.\n\n');
    const complete = 'Prev.\n\n**⚔️ Goblin Skulker**\n\nDucks.';
    display.show('turn-2', complete, '', render, { live: true });
    expect(render).toHaveBeenLastCalledWith('Prev.\n\n**⚔️ Goblin Skulker**');
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith(complete);

    render.mockClear();
    const inline = 'He shouted **⚔️ Ford** loudly.';
    display.show('turn-inline', inline, '', render, { live: true });
    jest.runAllTimers();
    const inlineFrames = render.mock.calls.map(([shown]) => shown);
    expect(inlineFrames).toContain('He shouted **⚔️ F**');
    expect(inlineFrames.at(-1)).toBe(inline);
});

test('isHeld holds smooth streaming output and commit until released via resumeHeld', () => {
    let held = true;
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 50 }),
        isHeld: () => held,
    });
    const render = jest.fn();
    const commit = jest.fn();

    display.show('run-hold', 'Narrator reply.', '', render, { live: true });
    expect(render).not.toHaveBeenCalled();
    expect(display.isPending()).toBe(true);
    expect(display.isSmoothStreaming()).toBe(true);

    jest.advanceTimersByTime(10_000);
    expect(render).not.toHaveBeenCalled();

    display.finish('run-hold', () => {
        display.show('run-hold', 'Narrator reply.', '', render, { live: true });
    }, commit);
    jest.advanceTimersByTime(10_000);
    expect(commit).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();

    held = false;
    display.resumeHeld();
    jest.runAllTimers();
    expect(render).toHaveBeenLastCalledWith('Narrator reply.');
    expect(commit).toHaveBeenCalledTimes(1);
});

test('smooth streaming hides the trailing Status footer while streaming and preserves normal prose', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 100 }),
    });
    const rendered = [];
    const render = jest.fn(text => rendered.push(text));
    const prose = 'The dead do not rest under any seal I know.';
    const full = `${prose}\n\n*(Status: 43/43 HP) | (XP: 6,500/14,000) | (Location: Khanduras, Tristram, Village Square)*\n*Level 5 | 8:00 AM, Day 1*`;

    display.show('run-footer', full, '', render, { live: true });
    jest.runAllTimers();

    expect(rendered.length).toBeGreaterThan(0);
    for (const frame of rendered) {
        expect(frame).not.toMatch(/\(Status:/i);
        expect(frame).not.toMatch(/Level 5/i);
    }
    expect(rendered.at(-1).trimEnd()).toBe(prose);
});

test('skip keeps the trailing Status footer hidden instead of flushing it raw', () => {
    const display = createGenerationDraftDisplay({
        getSmoothStreaming: () => ({ enabled: true, speed: 50 }),
    });
    const render = jest.fn();
    const prose = 'He glances at the warpick.';
    const full = `${prose}\n\n*(Status: 43/43 HP) | (XP: 6,500/14,000) | (Location: Khanduras, Tristram, Village Square)*\n*Level 5 | 8:00 AM, Day 1*`;

    display.show('run-skip-footer', full, '', render, { live: true });
    expect(display.skip()).toBe(true);
    expect(render.mock.lastCall[0]).toBe(prose);
    expect(render.mock.lastCall[0]).not.toMatch(/\(Status:/i);
    expect(render.mock.lastCall[0]).not.toMatch(/Level 5/i);
});

test('assistant render inputs ignore job-only snapshots and keep actual draft, combat, and final transitions', () => {
    const shouldRender = createAssistantSnapshotFilter();
    const view = new AbortController();
    const draft = { id: 'run', assistantMessageId: 'assistant', status: 'streaming',
        draft: { revision: 1, payload: { mes: 'Hold', extra: { reasoning: 'Readying' } } } };
    expect(shouldRender(view.signal, draft)).toBe(true);
    expect(shouldRender(view.signal, structuredClone(draft))).toBe(false);
    expect(shouldRender(view.signal, { ...draft, jobs: [{ kind: 'summarize', status: 'succeeded' }] })).toBe(false);
    expect(shouldRender(view.signal, { ...draft, draft: { ...draft.draft, revision: 2 } })).toBe(false);
    expect(shouldRender(view.signal, { ...draft, interruptMessages: [{ message_id: 'tool' }] })).toBe(true);
    const committed = { ...draft, selectedVariantId: 'variant', status: 'finalized', assistantMessage: { revision: 1 } };
    expect(shouldRender(view.signal, committed)).toBe(true);
    expect(shouldRender(view.signal, committed)).toBe(false);
    expect(shouldRender(view.signal, committed, { forceCommit: true })).toBe(true);
    view.abort();
    expect(shouldRender(view.signal, draft, { forceCommit: true })).toBe(false);
    expect(shouldRender(new AbortController().signal, draft)).toBe(true);
});
