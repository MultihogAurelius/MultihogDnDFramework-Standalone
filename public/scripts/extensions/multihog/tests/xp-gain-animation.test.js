import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { computeXpBarPercentage, getLevelThreshold } from '../constants.js';
import { captureXpGainAnimationState, formatAnimatedXpValue, getXpGainTransition } from '../src/ui/panel/xp-gain-animation.js';

const snapshot = (current, max = 2700, level = '3', showAsPercentage = false) => ({
    current,
    max,
    level,
    showAsPercentage,
});

describe('XP gain animation', () => {
    it('calculates a same-level XP gain using segment percentages within the current level', () => {
        expect(getXpGainTransition(snapshot(1200), snapshot(1500))).toEqual({
            gained: 300,
            fromPct: ((1200 - 900) / (2700 - 900)) * 100,
            toPct: ((1500 - 900) / (2700 - 900)) * 100,
        });
    });

    it('computes segment-based XP percentages and handles edge cases safely', () => {
        expect(getLevelThreshold(1)).toBe(0);
        expect(getLevelThreshold(4)).toBe(2700);
        expect(getLevelThreshold(20)).toBe(355000);
        expect(getLevelThreshold(null)).toBeNull();

        // Level 1: floor 0 -> behaves identically to currentXp / nextLevelXp
        expect(computeXpBarPercentage(150, 300, 1)).toBe(50);

        // Fresh level-up at exact threshold: 2,700 / 6,500 at Level 4 -> 0%
        expect(computeXpBarPercentage(2700, 6500, 4)).toBe(0);

        // Mid-level progress: Level 4 (2,700 -> 6,500, span 3,800), 4,600 -> 50%
        expect(computeXpBarPercentage(4600, 6500, 4)).toBe(50);

        // Overflow & underflow clamping
        expect(computeXpBarPercentage(7500, 6500, 4)).toBe(100);
        expect(computeXpBarPercentage(2000, 6500, 4)).toBe(0);

        // Max level cap (Level 20)
        expect(computeXpBarPercentage(355000, 355000, 20)).toBe(100);

        // Custom/non-standard XP curves where floor >= nextLevelXp or invalid inputs
        expect(computeXpBarPercentage(500, 1000, 4)).toBe(50);
        expect(computeXpBarPercentage(1200, 1000, 4)).toBe(100);
        expect(computeXpBarPercentage(0, 0, 4)).toBe(0);
        expect(computeXpBarPercentage(Number.NaN, 6500, 4)).toBe(0);
    });

    it('does not animate initial loads, losses, level-ups, or threshold changes', () => {
        expect(getXpGainTransition(null, snapshot(1200))).toBeNull();
        expect(getXpGainTransition(snapshot(1200), snapshot(1100))).toBeNull();
        expect(getXpGainTransition(snapshot(2600), snapshot(0, 6500, '4'))).toBeNull();
        expect(getXpGainTransition(snapshot(1200), snapshot(1500, 6500))).toBeNull();
    });

    it('formats both numeric and percentage labels during the trickle', () => {
        expect(formatAnimatedXpValue(1500, 2700, false, '3')).toBe('1,500');
        expect(formatAnimatedXpValue(1500, 2700, true, '3')).toBe('33');
        expect(formatAnimatedXpValue(1500, 2700, true, '')).toBe('56');
    });

    it('renders machine-readable XP values and wires animation into refreshes', () => {
        const renderer = readFileSync(new URL('../renderer.js', import.meta.url), 'utf8');
        const index = readFileSync(new URL('../../../multihog/tracker-view.js', import.meta.url), 'utf8');
        const animation = readFileSync(new URL('../src/ui/panel/xp-gain-animation.js', import.meta.url), 'utf8');
        const styles = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

        expect(renderer).toContain('data-xp-current="${cur}"');
        expect(renderer.match(/data-xp-current="\$\{cur\}"/g)).toHaveLength(3);
        expect(renderer).toContain('class="rt-xp-row rt-unit-frame-xp"');
        expect(renderer).toContain('class="rt-xp-current"');
        expect(index).toContain('captureXpGainAnimationState(xpAnimationHost, xpAnimationContext)');
        expect(index).toContain('playXpGainAnimation(xpAnimationHost, capturedXp, xpAnimationContext)');
        expect(index).toContain('const xpAnimationHost = el;');
        expect(animation).not.toContain('rt-xp-gain-floater');
        expect(animation).not.toContain('rt-xp-gain-active');
        expect(styles).not.toContain('rt-xp-gain-active');
        expect(styles).not.toContain('rt-xp-gain-floater');
        expect(styles).not.toContain('rt-bottom-xp');
    });

    it('preserves the visible XP amount across repeated tracker renders', () => {
        const NativeHTMLElement = globalThis.HTMLElement;
        class FakeHTMLElement {
            constructor(dataset = {}) {
                this.dataset = dataset;
                this.row = null;
            }
            querySelector() {
                return this.row;
            }
        }
        globalThis.HTMLElement = FakeHTMLElement;

        try {
            const row = new FakeHTMLElement({
                xpCurrent: '1500',
                xpVisibleCurrent: '1240',
                xpMax: '2700',
                xpLevel: '3',
                xpShowPercentage: 'false',
            });
            const container = new FakeHTMLElement({ rtXpAnimationContext: 'chat::live' });
            container.row = row;

            expect(captureXpGainAnimationState(container, 'chat::live')).toEqual({
                contextMatches: true,
                previous: {
                    current: 1240,
                    max: 2700,
                    level: '3',
                    showAsPercentage: false,
                },
            });
        } finally {
            if (NativeHTMLElement === undefined) delete globalThis.HTMLElement;
            else globalThis.HTMLElement = NativeHTMLElement;
        }
    });
});
