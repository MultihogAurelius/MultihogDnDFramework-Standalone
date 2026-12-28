import { expect, test, vi } from 'vitest';
import { journeyLines, renderJourney, journeyTiming, presentJourney } from '../journey-card.js';

test('choices stay hidden through the entrance and reading interval', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', {});
    try {
        const card = { isConnected: true, dataset: { runId: 'trip' }, animate: vi.fn(), closest: () => null };
        const choice = { classList: { add: vi.fn(), remove: vi.fn() } };
        const reveal = vi.fn();
        presentJourney(card, [choice], reveal);
        expect(card.animate).toHaveBeenCalledOnce();
        expect(choice.classList.add).toHaveBeenCalledWith('mh-journey-wait');
        vi.advanceTimersByTime(4624);
        expect(reveal).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(choice.classList.remove).toHaveBeenCalledWith('mh-journey-wait');
        expect(reveal).toHaveBeenCalledOnce();
        presentJourney(null, [choice], reveal);
        expect(reveal).toHaveBeenCalledTimes(2);
    } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    }
});

test('a live journey gets one entrance and three seconds to read across redraws', () => {
    expect(journeyTiming('live', true, false, 100)).toEqual({ elapsed: 0, duration: 1625, remaining: 4625 });
    expect(journeyTiming('live', true, false, 1725).remaining).toBe(3000);
    expect(journeyTiming('live', true, false, 4725)).toBeNull();
    expect(journeyTiming('reduced', true, true, 100).remaining).toBe(3000);
    expect(journeyTiming('old', false, false)).toBeNull();
    expect(journeyTiming('old', true, false).elapsed).toBe(0);
});

test('Smooth Stream replay starts a fresh entrance for the same saved journey', () => {
    const journey = { runId: 'replay', km: 2, minutes: 20 };
    journeyTiming('replay', true, false, 100);
    expect(journeyTiming('replay', true, false, 5000)).toBeNull();
    expect(renderJourney(null, { extra: { journey } }, true, true)).toBeUndefined();
    expect(journeyTiming('replay', true, false, 6000)).toEqual({ elapsed: 0, duration: 1625, remaining: 4625 });
});

test.each([true, false])('places the full journey before choices or after prose (live=%s)', live => {
    const choices = { before: vi.fn() };
    const text = { querySelector: vi.fn().mockReturnValueOnce(choices), append: vi.fn() };
    const root = { querySelector: selector => selector === '.mes_text' ? text : null };
    const message = { extra: { journey: { runId: 'placement', km: 2, minutes: 20 } } };
    vi.stubGlobal('document', { createElement: tag => ({ tag, dataset: {}, append: vi.fn() }) });
    try {
        const card = renderJourney(root, message, live, false);
        expect(card.tag).toBe('section');
        expect(card.append).toHaveBeenCalledTimes(3);
        expect(choices.before).toHaveBeenCalledWith(card);
        const withoutChoices = renderJourney(root, message, live, false);
        expect(text.append).toHaveBeenCalledWith(withoutChoices);
    } finally {
        vi.unstubAllGlobals();
    }
});

test('the encounter marks the stop before the remaining distance', () => {
    const leg = { start: 'Ford', stop: 'Road', km: 2, minutes: 20, encounter: 'Riders', remainingKm: 4, toward: 'Keep' };
    expect(journeyLines(leg).map(row => row[1])).toEqual([
        'Journey · 2 km · 20 min', 'From Ford', 'Stopped at Road', 'Encounter here · Riders', '4 km remaining toward Keep',
    ]);
    expect(journeyLines({ ...leg, remainingKm: 0, stop: 'Keep' })[2][1]).toBe('Arrived at Keep');
});
