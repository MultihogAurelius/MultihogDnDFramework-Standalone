import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createCombatSliceGate } from '../../../multihog/combat-slice-gate.js';

function makeRun({
    id = 'run-1',
    chatId = 'chat-1',
    status = 'streaming',
    combatPrefetch = true,
    combatManual = true,
    batchSize = 1,
    slices = [],
    currentSlice = null,
    done = false,
    mes = '',
    reasoning,
    selectedVariantId = null,
    assistantMessage = null,
    interruptMessages,
    outputSlices,
    outputBatchSize,
} = {}) {
    const extra = reasoning ? { reasoning, reasoning_type: 'model' } : {};
    const job = {
        id: 'narrator-1',
        kind: 'narrator',
        status: selectedVariantId ? 'succeeded' : (status === 'barrier_failed' ? 'failed' : 'running'),
        payload: { combatPrefetch, combatManual },
        output: outputSlices ? { combatTracked: true, combatSlices: outputSlices, combatBatchSize: outputBatchSize ?? batchSize } : {},
    };
    const draft = selectedVariantId ? null : {
        revision: slices.length + 1,
        payload: {
            mes,
            extra,
            combatProgress: {
                count: slices.length,
                batchSize,
                done,
                slices,
                ...(currentSlice ? { currentSlice } : {}),
            },
        },
    };
    return {
        id,
        chatId,
        status,
        selectedVariantId,
        assistantMessage,
        draft,
        jobs: [job],
        ...(interruptMessages ? { interruptMessages } : {}),
    };
}

describe('combat-slice-gate', () => {
    it('gates slices from a fast LLM when beginRun was called locally and steps through to final release', () => {
        const events = [];
        const gate = createCombatSliceGate({ onChange: event => events.push(event) });
        gate.beginRun('run-fast', { chatId: 'chat-1' });

        const s0 = 'Ally heals hero.';
        const s1 = 'Goblin slashes hero.';
        const s2 = 'Hero stands ready.\n<choices>Attack</choices>';
        const fullMes = `${s0}\n\n${s1}\n\n${s2}`;
        const slices = [
            { index: 0, start: 0, end: s0.length, label: 'Round 1 — Ally’s turn' },
            { index: 1, start: s0.length + 2, end: s0.length + 2 + s1.length, label: 'Round 1 — Goblin’s turn' },
            { index: 2, start: s0.length + 2 + s1.length + 2, end: fullMes.length, label: 'Round 2 — Player’s turn' },
        ];

        const finalizedRun = makeRun({
            id: 'run-fast',
            status: 'finalized',
            selectedVariantId: 'var-1',
            assistantMessage: { payload: { mes: fullMes, extra: { reasoning: 'final thoughts' } } },
            outputSlices: slices,
            outputBatchSize: 1,
            interruptMessages: [{ message_id: 'int-later', extra: { is_tool_intermediary: true } }],
        });

        const view0 = gate.observeRun(finalizedRun, { renderMessage: true });
        expect(view0.active).toBe(true);
        expect(view0.revealedIndex).toBe(0);
        expect(view0.gated).toBe(true);
        expect(view0.waitingForNext).toBe(true);
        expect(view0.holdFinalCommit).toBe(true);
        expect(view0.deferTrackerRefresh).toBe(true);
        expect(view0.bannerLabel).toBe('Round 1 — Ally’s turn');

        const gated0 = gate.gateRunForDisplay(finalizedRun);
        expect(gated0.status).toBe('streaming');
        expect(gated0.selectedVariantId).toBeNull();
        expect(gated0.draft.payload.mes).toBe(s0);
        expect(gated0.draft.payload.extra.reasoning).toBeUndefined();
        expect(gated0.interruptMessages).toEqual([]);

        // Step to slice 1 (still gated, still holding final commit)
        expect(gate.advanceSlice()).toBe(true);
        const view1 = gate.getView('run-fast');
        expect(view1.revealedIndex).toBe(1);
        expect(view1.gated).toBe(true);
        expect(view1.holdFinalCommit).toBe(true);
        expect(view1.deferTrackerRefresh).toBe(true);
        expect(view1.bannerLabel).toBe('Round 1 — Goblin’s turn');
        expect(gate.gateRunForDisplay(finalizedRun).draft.payload.mes).toBe(`${s0}\n\n${s1}`);

        // Step to final slice (ungated so final slice streams, tracker still deferred until released)
        expect(gate.advanceSlice()).toBe(true);
        const view2 = gate.getView('run-fast');
        expect(view2.revealedIndex).toBe(2);
        expect(view2.isFinalSlice).toBe(true);
        expect(view2.gated).toBe(false);
        expect(view2.waitingForNext).toBe(false);
        expect(view2.holdFinalCommit).toBe(false);
        expect(view2.deferTrackerRefresh).toBe(true);
        expect(gate.advanceSlice()).toBe(false);

        // Final release clears the gate and emits released event
        expect(gate.markFinalReleased('run-fast')).toBe(true);
        expect(gate.isActive()).toBe(false);
        expect(gate.isTrackerRefreshDeferred('chat-1')).toBe(false);
        expect(events.at(-1).reason).toBe('released');
    });

    it('preserves initial interrupts before slice 0 and defers tracker only when ahead', () => {
        const gate = createCombatSliceGate();
        gate.beginRun('run-live', { chatId: 'chat-1' });

        // During start_combat / slice 0 generation: tracker NOT deferred
        const startRun = makeRun({
            id: 'run-live',
            mes: 'Ally swings',
            slices: [],
            currentSlice: { index: 0, start: 0, label: 'Round 1 — Ally’s turn' },
            interruptMessages: [{ message_id: 'int-0', extra: { is_tool_intermediary: true } }],
        });
        const v0 = gate.observeRun(startRun, { renderMessage: true });
        expect(v0.gated).toBe(false);
        expect(v0.waitingForNext).toBe(false);
        expect(v0.deferTrackerRefresh).toBe(false);

        // Slice 0 commits and server starts slice 1: gated at slice 0, tracker deferred until final release
        const s0End = 'Ally swings.'.length;
        const s1Run = makeRun({
            id: 'run-live',
            mes: 'Ally swings.\n\nGoblin strikes',
            reasoning: 'goblin reasoning',
            slices: [{ index: 0, start: 0, end: s0End, label: 'Round 1 — Ally’s turn' }],
            currentSlice: { index: 1, start: s0End + 2, label: 'Round 1 — Goblin’s turn' },
            interruptMessages: [
                { message_id: 'int-0', extra: { is_tool_intermediary: true } },
                { message_id: 'int-1', extra: { is_tool_intermediary: true } },
            ],
        });
        const v1 = gate.observeRun(s1Run, { renderMessage: true, smoothStreaming: true });
        expect(v1.gated).toBe(true);
        expect(v1.deferTrackerRefresh).toBe(true);
        const gated1 = gate.gateRunForDisplay(s1Run);
        expect(gated1.draft.payload.mes).toBe('Ally swings.');
        expect(gated1.draft.payload.extra.reasoning).toBeUndefined();
        expect(gated1.interruptMessages.map(m => m.message_id)).toEqual(['int-0']);

        // Slice 1 commits while user is still reading slice 0: tracker remains deferred
        const s1End = 'Ally swings.\n\nGoblin strikes.'.length;
        const s2Run = makeRun({
            id: 'run-live',
            mes: 'Ally swings.\n\nGoblin strikes.\n\nWolf howls',
            slices: [
                { index: 0, start: 0, end: s0End, label: 'Round 1 — Ally’s turn' },
                { index: 1, start: s0End + 2, end: s1End, label: 'Round 1 — Goblin’s turn' },
            ],
            currentSlice: { index: 2, start: s1End + 2, label: 'Round 1 — Wolf’s turn' },
        });
        const v2 = gate.observeRun(s2Run, { renderMessage: true, smoothStreaming: true });
        expect(v2.deferTrackerRefresh).toBe(true);
        expect(gate.isTrackerRefreshDeferred('chat-1')).toBe(true);
        expect(gate.isTrackerRefreshDeferred('chat-other')).toBe(false);

        // Advancing to slice 1 keeps SQLite refresh deferred until final release
        gate.advanceSlice();
        expect(gate.isTrackerRefreshDeferred('chat-1')).toBe(true);
    });

    it('supports Manual -> Auto and Auto -> Manual toggling with visibleLength', () => {
        const gate = createCombatSliceGate();
        gate.beginRun('run-toggle', { chatId: 'chat-1' });
        const slices = [
            { index: 0, start: 0, end: 10, label: 'Turn 0' },
            { index: 1, start: 12, end: 22, label: 'Turn 1' },
            { index: 2, start: 24, end: 34, label: 'Turn 2' },
        ];
        const run = makeRun({
            id: 'run-toggle',
            mes: '0123456789\n\n0123456789\n\n0123456789',
            slices,
            currentSlice: { index: 2, start: 24, label: 'Turn 2' },
            done: true,
        });
        gate.observeRun(run, { renderMessage: true });
        expect(gate.getView().revealedIndex).toBe(0);
        expect(gate.getView().gated).toBe(true);

        // Switch Manual -> Auto: jumps to final slice
        gate.setManual(false);
        expect(gate.getView().manual).toBe(false);
        expect(gate.getView().gated).toBe(false);
        expect(gate.getView().revealedIndex).toBe(2);

        // Server snapshot still says combatManual: true (in flight) — override protects local state
        gate.observeRun(run, { renderMessage: true });
        expect(gate.getView().manual).toBe(false);

        // Switch Auto -> Manual while reading at visibleLength 15 (inside slice 1)
        gate.setManual(true, { visibleLength: 15 });
        expect(gate.getView().manual).toBe(true);
        expect(gate.getView().revealedIndex).toBe(1);
        expect(gate.getView().gated).toBe(true);
        expect(gate.getView().textEnd).toBe(22);
    });

    it('handles single-slice end_combat, barrier_failed release, abort reset, and reload recovery', () => {
        const gate = createCombatSliceGate();

        // Reload after completion must NOT activate gating
        const finished = makeRun({
            id: 'run-done',
            status: 'finalized',
            selectedVariantId: 'var-9',
            assistantMessage: { payload: { mes: 'Done.' } },
            outputSlices: [{ index: 0, start: 0, end: 5, label: 'Round 1 — Goblin’s turn' }],
        });
        expect(gate.observeRun(finished)).toBeNull();
        expect(gate.isActive()).toBe(false);

        // Reload mid-combat initializes revealedIndex to slices.length so already-committed slices show immediately
        const midRun = makeRun({
            id: 'run-mid',
            mes: 'First.\n\nSecond',
            slices: [{ index: 0, start: 0, end: 6, label: 'Turn 0' }],
            currentSlice: { index: 1, start: 8, label: 'Turn 1' },
        });
        const midView = gate.observeRun(midRun);
        expect(midView.revealedIndex).toBe(1);
        expect(midView.gated).toBe(false);

        // barrier_failed releases gating when no more buffered slices remain
        const barrierRun = makeRun({
            id: 'run-mid',
            status: 'barrier_failed',
            mes: 'First.',
            slices: [{ index: 0, start: 0, end: 6, label: 'Turn 0' }],
        });
        const barrierView = gate.observeRun(barrierRun);
        expect(barrierView.manual).toBe(false);
        expect(barrierView.gated).toBe(false);

        // Abort resets gate
        const onChange = vi.fn();
        const gate2 = createCombatSliceGate({ onChange });
        gate2.beginRun('run-abort', { chatId: 'chat-1' });
        gate2.observeRun(makeRun({ id: 'run-abort', slices: [{ index: 0, start: 0, end: 5, label: 'Turn 0' }] }));
        expect(gate2.isActive()).toBe(true);
        gate2.observeRun(makeRun({ id: 'run-abort', status: 'aborted' }));
        expect(gate2.isActive()).toBe(false);
        expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ reason: 'reset' }));

        // Single-slice end_combat when started locally reveals once without waiting
        gate2.beginRun('run-end', { chatId: 'chat-1' });
        const endView = gate2.observeRun(makeRun({
            id: 'run-end',
            status: 'finalized',
            selectedVariantId: 'var-end',
            assistantMessage: { payload: { mes: 'Victory!' } },
            outputSlices: [{ index: 0, start: 0, end: 8, label: 'Round 1 — Goblin’s turn' }],
        }));
        expect(endView.isFinalSlice).toBe(true);
        expect(endView.gated).toBe(false);
        expect(endView.waitingForNext).toBe(false);
    });

    it('syncs per-slice trackerDisplay on smooth streaming completion in Manual and Auto modes', () => {
        const events = [];
        const gate = createCombatSliceGate({ onChange: event => events.push(event) });
        const td0 = { currentMemo: 'Hero: 10/10 HP', combatDefeatedUi: [], combatSchedule: null };
        const td1 = { currentMemo: 'Hero: 6/10 HP', combatDefeatedUi: [], combatSchedule: null };
        const td2 = { currentMemo: 'Hero: 6/10 HP\nGoblin: 0/8 HP', combatDefeatedUi: ['Goblin'], combatSchedule: null };
        const slices = [
            { index: 0, start: 0, end: 10, label: 'Player', trackerDisplay: td0 },
            { index: 1, start: 12, end: 22, label: 'Goblin', trackerDisplay: td1 },
            { index: 2, start: 24, end: 34, label: 'Ally', trackerDisplay: td2 },
        ];

        // Manual mode: pre-turn -> slice 0 settles -> slice 1 settles -> final slice settles + sticky display
        gate.beginRun('run-manual', { chatId: 'chat-1' });
        gate.observeRun(makeRun({
            id: 'run-manual',
            status: 'finalized',
            selectedVariantId: 'v1',
            assistantMessage: { payload: { mes: '0123456789\n\n0123456789\n\n0123456789' } },
            outputSlices: slices,
            combatManual: true,
        }), { renderMessage: true, smoothStreaming: true });

        expect(gate.getDisplayTrackerOverride('chat-1')).toBeNull();
        expect(gate.observeVisibleLength(5)).toBe(false);
        expect(gate.observeVisibleLength(10)).toBe(true);
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td0);
        expect(gate.observeVisibleLength(10)).toBe(false);

        gate.advanceSlice();
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td0);
        expect(gate.onSmoothStreamingIdle()).toBe(true);
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td1);

        gate.advanceSlice();
        expect(gate.observeVisibleLength(34)).toBe(true);
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td2);

        // Final release keeps stickyDisplay until clearStickyDisplay()
        expect(gate.markFinalReleased('run-manual')).toBe(true);
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td2);
        expect(gate.getDisplayTrackerOverride('chat-other')).toBeNull();
        gate.clearStickyDisplay('chat-1');
        expect(gate.getDisplayTrackerOverride('chat-1')).toBeNull();

        // Auto mode: continuous observeVisibleLength settles each slice in order
        gate.beginRun('run-auto', { chatId: 'chat-1' });
        gate.observeRun(makeRun({
            id: 'run-auto',
            mes: '0123456789\n\n0123456789\n\n0123456789',
            slices,
            done: true,
            combatManual: false,
        }), { renderMessage: true, smoothStreaming: true });
        expect(gate.observeVisibleLength(10)).toBe(true);
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td0);
        expect(gate.observeVisibleLength(22)).toBe(true);
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td1);
        expect(gate.observeVisibleLength(34)).toBe(true);
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td2);

        // Late tracker commit arriving after smooth streaming already went idle settles immediately
        gate.beginRun('run-late', { chatId: 'chat-1' });
        gate.observeRun(makeRun({
            id: 'run-late',
            mes: '0123456789',
            slices: [slices[0]],
            combatManual: true,
        }), { renderMessage: true, smoothStreaming: false });
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td0);
        expect(events.some(e => e.reason === 'settled')).toBe(true);

        // Sticky display clears on reset() and beginRun()
        gate.markFinalReleased('run-late');
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td0);
        gate.reset();
        expect(gate.getDisplayTrackerOverride('chat-1')).toBeNull();

        gate.beginRun('run-next', { chatId: 'chat-1' });
        gate.observeRun(makeRun({
            id: 'run-next',
            mes: '0123456789',
            slices: [slices[0]],
            combatManual: true,
        }), { renderMessage: true, smoothStreaming: false });
        gate.markFinalReleased('run-next');
        expect(gate.getDisplayTrackerOverride('chat-1')).toEqual(td0);
        gate.beginRun('run-next-2', { chatId: 'chat-1' });
        expect(gate.getDisplayTrackerOverride('chat-1')).toBeNull();
    });

    it('reveals tagged initial and later interrupts in slice order on fast finalized deliveries', () => {
        const gate = createCombatSliceGate();
        gate.beginRun('run-tagged', { chatId: 'chat-1' });
        const s0 = 'Ally strikes.';
        const s1 = 'Goblin counters.';
        const fullMes = `${s0}\n\n${s1}`;
        const slices = [
            { index: 0, start: 0, end: s0.length, label: 'Round 1 — Ally’s turn' },
            { index: 1, start: s0.length + 2, end: fullMes.length, label: 'Round 1 — Goblin’s turn' },
        ];
        const finalizedRun = makeRun({
            id: 'run-tagged',
            status: 'finalized',
            selectedVariantId: 'var-1',
            assistantMessage: { payload: { mes: fullMes } },
            outputSlices: slices,
            outputBatchSize: 1,
            interruptMessages: [
                { message_id: 'int-start', extra: { is_tool_intermediary: true, combat_slice_index: 0 } },
                { message_id: 'int-later', extra: { is_tool_intermediary: true, combat_slice_index: 1 } },
            ],
        });

        gate.observeRun(finalizedRun, { renderMessage: true });
        expect(gate.gateRunForDisplay(finalizedRun).interruptMessages.map(m => m.message_id)).toEqual(['int-start']);

        gate.advanceSlice();
        expect(gate.gateRunForDisplay(finalizedRun).interruptMessages.map(m => m.message_id)).toEqual(['int-start', 'int-later']);
    });

    it('advances bannerLabel across actors in Auto mode as slices settle and stream', () => {
        const gate = createCombatSliceGate();
        gate.beginRun('run-auto-banner', { chatId: 'chat-1' });
        const slices = [
            { index: 0, start: 0, end: 10, label: 'Round 1 — Dagmar Sterling’s turn' },
            { index: 1, start: 12, end: 22, label: 'Round 1 — Brother Aldric’s turn' },
            { index: 2, start: 24, end: 34, label: 'Round 1 — Goatman Three’s turn' },
        ];
        const run = makeRun({
            id: 'run-auto-banner',
            combatManual: false,
            slices,
            currentSlice: { index: 2, start: 24, label: 'Round 1 — Goatman Three’s turn' },
            mes: '0123456789\n\n0123456789\n\n0123456789',
        });

        expect(gate.observeRun(run, { smoothStreaming: true }).bannerLabel).toBe('Round 1 — Dagmar Sterling’s turn');
        gate.observeVisibleLength(10);
        expect(gate.getView('run-auto-banner').bannerLabel).toBe('Round 1 — Brother Aldric’s turn');
        gate.observeVisibleLength(22);
        expect(gate.getView('run-auto-banner').bannerLabel).toBe('Round 1 — Goatman Three’s turn');
        gate.observeVisibleLength(34);
        expect(gate.getView('run-auto-banner').bannerLabel).toBe('Round 1 — Goatman Three’s turn');
    });

    it('gates live preview slices ahead of an older durable checkpoint and arms beginRun for queued turns', () => {
        const gate = createCombatSliceGate();
        gate.beginRun('run-queued', { chatId: 'chat-1' });
        const s0 = 'Lysandra fires.';
        const s1 = 'Drone Nine claws (24/31 HP).';
        const s2 = 'Brood Five bites (20/31 HP).';
        const s3 = 'Drone Eighteen rakes (15/31 HP).';
        const s4 = 'Drone Four crits (7/31 HP).';
        const slices = [];
        let cursor = 0;
        for (const [idx, text] of [s0, s1, s2, s3].entries()) {
            slices.push({ index: idx, start: cursor, end: cursor + text.length, label: `Slice ${idx}` });
            cursor += text.length + 2;
        }
        const previewMes = [s0, s1, s2, s3, s4].join('\n\n');

        // User advanced to slice 2 while durable snapshot only knew about [0, 1].
        gate.observeRun(makeRun({
            id: 'run-queued',
            mes: [s0, s1, s2].join('\n\n'),
            slices: slices.slice(0, 2),
            currentSlice: { index: 2, start: slices[2].start, label: 'Slice 2' },
        }), { renderMessage: true, smoothStreaming: true });
        expect(gate.advanceSlice()).toBe(true);
        expect(gate.advanceSlice()).toBe(true);
        expect(gate.getView('run-queued').revealedIndex).toBe(2);

        // Live preview arrives with slices [0..3] and Slice 4 prose before durable poll catches up.
        const previewRun = makeRun({
            id: 'run-queued',
            mes: previewMes,
            slices,
            currentSlice: { index: 4, start: cursor, label: 'Slice 4' },
        });
        const view = gate.observeRun(previewRun, { renderMessage: true, messageRun: previewRun, smoothStreaming: true });
        expect(view.gated).toBe(true);
        expect(view.revealedIndex).toBe(2);
        expect(gate.gateRunForDisplay(previewRun).draft.payload.mes).toBe([s0, s1, s2].join('\n\n'));

        const coreScript = readFileSync(new URL('../../../../script.js', import.meta.url), 'utf8');
        expect(coreScript).toContain('combatSliceGate.observeRun(run, { renderMessage, messageRun: run');
        expect(coreScript).not.toContain('combatSliceGate.observeRun(durableRun || run');
        expect(coreScript).toContain('pendingObservedGeneration = runId ? { runId, chatId } : null');
        expect(coreScript).toContain('clampTarget: Boolean(gateView?.gated)');
    });
});
