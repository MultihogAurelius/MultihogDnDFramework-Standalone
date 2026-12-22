const FRAME_MS = 1000 / 60;
const REVEAL_MS = 440;
const LIVE_REVEAL_MS = 180;
const LIVE_BURST_THRESHOLD = 24;
const MIN_TIMER_MS = 4;
const BUTTON_TAG = /<button\b/i;

/** Delay in ms before revealing the next character in Smooth Streaming mode. */
export function getSmoothStreamingDelay(char, speed = 50) {
    if (!char) {
        return 0;
    }

    const numericSpeed = Number.isFinite(Number(speed)) ? Number(speed) : 50;
    const speedFactor = Math.max(100 - Math.max(0, Math.min(100, numericSpeed)), 1);
    const defaultDelayMs = speedFactor * 0.4;
    const punctuationDelayMs = defaultDelayMs * 25;

    if ([',', '\n'].includes(char)) {
        return punctuationDelayMs / 2;
    }

    if (['.', '!', '?'].includes(char)) {
        return punctuationDelayMs;
    }

    return defaultDelayMs;
}

function defaultHasFocus() {
    return typeof document === 'undefined' || typeof document.hasFocus !== 'function' || document.hasFocus();
}

function planChannel(current, target, live, durationMs) {
    if (target === undefined) {
        return { immediate: undefined, remaining: null, step: 0 };
    }
    if (!target.startsWith(current)) {
        return { immediate: target, remaining: null, step: 0 };
    }
    const remaining = Array.from(target.slice(current.length));
    if (!remaining.length || (live && remaining.length <= LIVE_BURST_THRESHOLD)) {
        return { immediate: target, remaining: null, step: 0 };
    }
    const step = Math.max(1, Math.ceil(remaining.length / (durationMs / FRAME_MS)));
    return { immediate: current, remaining, step };
}

/** Show live frames smoothly (pacing large provider bursts or honoring Smooth Streaming) or pace checkpoint batches. */
export function createGenerationDraftDisplay({ getSmoothStreaming = null, hasFocus = defaultHasFocus, onSmoothStreamingChange = null } = {}) {
    let runId = null;
    let skippedRunId = null;
    let visible = '';
    let visibleReasoning = '';
    let targetText = '';
    let targetReasoning = undefined;
    let activeRender = null;
    let activeSpeed = 40;
    let timer;
    let smoothMode = false;
    let activeSmooth = false;
    let drainCallback = null;

    function setActiveSmooth(next) {
        const value = Boolean(next);
        if (activeSmooth === value) return;
        activeSmooth = value;
        onSmoothStreamingChange?.(value);
    }

    function runDrainCallback() {
        const callback = drainCallback;
        drainCallback = null;
        callback?.();
    }

    /** True while Smooth Streaming still has hidden backlog to reveal. */
    function isPending() {
        return smoothMode && (targetText.length > visible.length
            || (targetReasoning !== undefined && targetReasoning.length > visibleReasoning.length));
    }

    /** Run callback once the backlog is fully revealed (immediately when nothing is pending). Replaces any earlier callback. */
    function onDrained(callback) {
        if (!isPending()) {
            callback();
            return;
        }
        drainCallback = callback;
    }

    function reset() {
        clearTimeout(timer);
        timer = undefined;
        drainCallback = null;
        smoothMode = false;
        runId = null;
        skippedRunId = null;
        visible = '';
        visibleReasoning = '';
        targetText = '';
        targetReasoning = undefined;
        activeRender = null;
        setActiveSmooth(false);
    }

    /** Reveal buffered text immediately and bypass smooth pacing for the remainder of the active run. */
    function skip() {
        if (!smoothMode && !activeSmooth) return false;
        clearTimeout(timer);
        timer = undefined;
        skippedRunId = runId;
        smoothMode = false;
        visible = targetText;
        if (targetReasoning !== undefined) visibleReasoning = targetReasoning;
        setActiveSmooth(false);
        emitRender(activeRender);
        runDrainCallback();
        return true;
    }

    function emitRender(render) {
        if (!render) return;
        if (targetReasoning !== undefined) render(visible, visibleReasoning);
        else render(visible);
    }

    function takeSmoothChars(current, target, speed) {
        const remaining = Array.from(target.slice(current.length));
        if (!remaining.length) return { next: current, lastChar: '', delayMs: 0 };
        const first = remaining[0];
        const firstDelay = getSmoothStreamingDelay(first, speed);
        if (firstDelay >= MIN_TIMER_MS) {
            return { next: current + first, lastChar: first, delayMs: firstDelay };
        }
        // At max speed (< 4ms per char), group characters up to one timer tick while still pausing at punctuation.
        const maxChars = Math.max(1, Math.round(MIN_TIMER_MS / Math.max(firstDelay, 0.1)));
        let taken = '';
        let lastChar = '';
        let delayMs = 0;
        for (let i = 0; i < remaining.length && i < maxChars; i++) {
            const ch = remaining[i];
            taken += ch;
            lastChar = ch;
            delayMs = getSmoothStreamingDelay(ch, speed);
            if (delayMs >= MIN_TIMER_MS) break;
        }
        return { next: current + taken, lastChar, delayMs };
    }

    /** CYOA <button> choices are exempt from pacing: once the reveal reaches them, show everything at once. */
    function flushIfButtonsReached() {
        const cutoff = targetText.search(BUTTON_TAG);
        if (cutoff < 0 || visible.length < cutoff || visible.length >= targetText.length) return false;
        clearTimeout(timer);
        timer = undefined;
        skippedRunId = runId;
        smoothMode = false;
        visible = targetText;
        if (targetReasoning !== undefined) visibleReasoning = targetReasoning;
        setActiveSmooth(false);
        emitRender(activeRender);
        runDrainCallback();
        return true;
    }

    function stepSmooth() {
        timer = undefined;
        if (!smoothMode) return;
        if (flushIfButtonsReached()) return;
        if (!hasFocus() || !getSmoothStreaming?.()?.enabled) {
            skippedRunId = runId;
            smoothMode = false;
            visible = targetText;
            if (targetReasoning !== undefined) visibleReasoning = targetReasoning;
            setActiveSmooth(false);
            emitRender(activeRender);
            runDrainCallback();
            return;
        }
        let delayMs = 0;
        // Reasoning precedes the reply, so once reply text exists the thinking is complete: show it at once
        // instead of starving the reply behind a long thought.
        if (targetText.length > 0 && targetReasoning !== undefined && targetReasoning.length > visibleReasoning.length) {
            visibleReasoning = targetReasoning;
            emitRender(activeRender);
        }
        if (targetReasoning !== undefined && targetReasoning.length > visibleReasoning.length) {
            const step = takeSmoothChars(visibleReasoning, targetReasoning, activeSpeed);
            visibleReasoning = step.next;
            delayMs = step.delayMs;
            emitRender(activeRender);
        } else if (targetText.length > visible.length) {
            const step = takeSmoothChars(visible, targetText, activeSpeed);
            visible = step.next;
            delayMs = step.delayMs;
            emitRender(activeRender);
        } else {
            runDrainCallback();
            return;
        }
        timer = setTimeout(stepSmooth, Math.max(MIN_TIMER_MS, delayMs));
    }

    function show(id, text, initialText, render, { live = false, reasoning = undefined, initialReasoning = '' } = {}) {
        const smooth = getSmoothStreaming?.();
        const skipped = id === skippedRunId;
        const useSmooth = Boolean(smooth?.enabled) && hasFocus() && !skipped;
        if (runId !== id) {
            runDrainCallback();
            if (skippedRunId !== null && skippedRunId !== id) skippedRunId = null;
        }

        if (useSmooth) {
            if (runId !== id || !smoothMode) {
                clearTimeout(timer);
                timer = undefined;
                if (runId !== id) {
                    runId = id;
                    visible = initialText;
                    visibleReasoning = initialReasoning;
                }
                smoothMode = true;
            }
            activeRender = render;
            activeSpeed = Number.isFinite(Number(smooth.speed)) ? Number(smooth.speed) : 40;
            let immediateFlush = false;
            // A stale, shorter durable checkpoint must not rewind text the preview already delivered.
            if (targetText.startsWith(text) && text.length < targetText.length) {
                text = targetText;
                if (reasoning === undefined || (targetReasoning ?? '').startsWith(reasoning)) reasoning = targetReasoning ?? reasoning;
            }
            targetText = text;
            targetReasoning = reasoning;
            if (!targetText.startsWith(visible)) {
                visible = targetText;
                immediateFlush = true;
            }
            if (targetReasoning !== undefined) {
                if (smooth.noThink || !targetReasoning.startsWith(visibleReasoning)) {
                    if (visibleReasoning !== targetReasoning) {
                        visibleReasoning = targetReasoning;
                        immediateFlush = true;
                    }
                }
            }

            const hasMoreReasoning = targetReasoning !== undefined && targetReasoning.length > visibleReasoning.length;
            const hasMoreText = targetText.length > visible.length;
            if (flushIfButtonsReached()) return;
            if (hasMoreReasoning || hasMoreText) setActiveSmooth(true);

            if (timer !== undefined) {
                if (immediateFlush) emitRender(activeRender);
                return;
            }
            if (!hasMoreReasoning && !hasMoreText) {
                emitRender(activeRender);
                runDrainCallback();
                return;
            }
            stepSmooth();
            return;
        }

        clearTimeout(timer);
        timer = undefined;
        smoothMode = false;
        setActiveSmooth(false);
        if (runId !== id) {
            runId = id;
            visible = initialText;
            visibleReasoning = initialReasoning;
        }
        if (skipped) {
            visible = text;
            if (reasoning !== undefined) visibleReasoning = reasoning;
            if (reasoning !== undefined) render(visible, visibleReasoning);
            else render(visible);
            return;
        }
        const durationMs = live ? LIVE_REVEAL_MS : REVEAL_MS;
        const textPlan = planChannel(visible, text, live, durationMs);
        const reasoningPlan = planChannel(visibleReasoning, reasoning, live, durationMs);
        visible = textPlan.immediate;
        if (reasoning !== undefined) visibleReasoning = reasoningPlan.immediate;

        if (!textPlan.remaining && !reasoningPlan.remaining) {
            if (reasoning !== undefined) render(visible, visibleReasoning);
            else render(visible);
            return;
        }

        let textOffset = 0;
        let reasoningOffset = 0;
        function frame() {
            if (textPlan.remaining && textOffset < textPlan.remaining.length) {
                visible += textPlan.remaining.slice(textOffset, textOffset + textPlan.step).join('');
                textOffset += textPlan.step;
            }
            if (reasoningPlan.remaining && reasoningOffset < reasoningPlan.remaining.length) {
                visibleReasoning += reasoningPlan.remaining.slice(reasoningOffset, reasoningOffset + reasoningPlan.step).join('');
                reasoningOffset += reasoningPlan.step;
            }
            if (reasoning !== undefined) render(visible, visibleReasoning);
            else render(visible);
            const hasMoreText = textPlan.remaining && textOffset < textPlan.remaining.length;
            const hasMoreReasoning = reasoningPlan.remaining && reasoningOffset < reasoningPlan.remaining.length;
            if (hasMoreText || hasMoreReasoning) timer = setTimeout(frame, FRAME_MS);
        }
        frame();
    }

    return { show, reset, skip, isPending, isSmoothStreaming: () => activeSmooth, onDrained };
}
