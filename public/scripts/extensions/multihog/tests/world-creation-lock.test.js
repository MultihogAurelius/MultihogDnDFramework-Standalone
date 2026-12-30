import { describe, expect, it } from 'vitest';
import { applyWorldCreationLock, neutralizeWorldCreationInputs, WORLD_CREATION_SELECTOR } from '../src/state/world-creation-lock.js';

function makeControl() {
    return { disabled: false };
}

function makeHost({ controls = [], selfControl = false } = {}) {
    return {
        hidden: false,
        disabled: false,
        matches: selector => selfControl && selector.includes('textarea'),
        querySelectorAll: () => controls,
    };
}

function makeRoot(hosts) {
    return {
        querySelectorAll: selector => (selector === WORLD_CREATION_SELECTOR ? hosts : []),
    };
}

describe('applyWorldCreationLock', () => {
    it('hides world-creation hosts and disables their controls while a saved world is loaded', () => {
        const segButton = makeControl();
        const startTime = makeControl();
        const premise = makeControl();
        const economy = makeControl();
        const modelWorld = makeControl();
        const hosts = [
            makeHost({ controls: [segButton, startTime] }),
            makeHost({ selfControl: true, controls: [premise] }),
            makeHost({ controls: [economy] }),
            makeHost({ controls: [modelWorld] }),
        ];
        applyWorldCreationLock(makeRoot(hosts), true);
        for (const host of hosts) expect(host.hidden).toBe(true);
        expect(segButton.disabled).toBe(true);
        expect(startTime.disabled).toBe(true);
        expect(premise.disabled).toBe(true);
        expect(economy.disabled).toBe(true);
        expect(modelWorld.disabled).toBe(true);
    });

    it('disables a host that is itself a control (e.g. a marked textarea)', () => {
        const host = makeHost({ selfControl: true });
        applyWorldCreationLock(makeRoot([host]), true);
        expect(host.hidden).toBe(true);
        expect(host.disabled).toBe(true);
    });

    it('unhides hosts when the world is cleared but leaves re-enabling to the ordinary render pass', () => {
        const control = makeControl();
        control.disabled = true;
        const host = makeHost({ controls: [control] });
        host.hidden = true;
        applyWorldCreationLock(makeRoot([host]), false);
        expect(host.hidden).toBe(false);
        // The wizard's updateButtons pass re-enables controls through its own
        // paths (busy lock, calendar refresh, import setDisabled); the lock
        // must not fight them by force-enabling during a busy run.
        expect(control.disabled).toBe(true);
    });

    it('tolerates a missing root or missing querySelectorAll', () => {
        expect(() => applyWorldCreationLock(null, true)).not.toThrow();
        expect(() => applyWorldCreationLock({}, true)).not.toThrow();
    });
});

describe('neutralizeWorldCreationInputs', () => {
    it('passes inputs through unchanged for a fresh world', () => {
        const counts = { LOC: 0, FAC: 3, NPC: 6 };
        const importInput = { source: 'pasted setting' };
        const result = neutralizeWorldCreationInputs({
            worldSelected: false,
            counts,
            importInput,
            includeEconomy: true,
            premise: 'typed premise',
            worldInstructions: 'typed instructions',
        });
        expect(result.counts).toBe(counts);
        expect(result.importInput).toBe(importInput);
        expect(result.includeEconomy).toBe(true);
        expect(result.premise).toBe('typed premise');
        expect(result.worldInstructions).toBe('typed instructions');
    });

    it('neutralizes every world-creation input while a saved world is loaded', () => {
        const result = neutralizeWorldCreationInputs({
            worldSelected: true,
            counts: { LOC: 4, FAC: 3, NPC: 6 },
            importInput: { source: 'pasted setting' },
            includeEconomy: true,
            premise: 'typed premise',
            worldInstructions: 'typed instructions',
        });
        expect(result.counts).toEqual({ LOC: 0, FAC: 0, NPC: 0 });
        expect(result.importInput).toBeNull();
        expect(result.includeEconomy).toBe(false);
        expect(result.premise).toBe('');
        expect(result.worldInstructions).toBe('');
    });

    it('treats a missing worldSelected flag as a fresh world', () => {
        const result = neutralizeWorldCreationInputs({ counts: { LOC: 1, FAC: 2, NPC: 3 } });
        expect(result.counts).toEqual({ LOC: 1, FAC: 2, NPC: 3 });
    });
});
