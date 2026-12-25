import { matchAwardEnd } from './xp-awards.js';
import { matchRollEnd } from './skill-rolls.js';

const FRAME_MS = 1000 / 60;
const REVEAL_MS = 440;
const LIVE_REVEAL_MS = 180;
const LIVE_BURST_THRESHOLD = 24;
const MIN_TIMER_MS = 4;
const ROLL_PAUSE_MS = 1500;
const XP_PAUSE_MS = 1200;
const BUTTON_TAG = /<(?:choices|button)\b/i;
const PARTIAL_CHOICE_TAG = /<(?=$|\/?(?:c(?:h(?:o(?:i(?:c(?:e(?:s)?)?)?)?)?)?|b(?:u(?:t(?:t(?:o(?:n)?)?)?)?)?)$)/i;
const PARTIAL_XP_TAG = /(?:\*{1,3}|_{1,3})?\[XP(?::[^[\]\r\n]*)?\]?(?:\*{0,2}|_{0,2})$|(?:\*{1,3}|_{1,3})?\(\s*XP(?::[^()\r\n]*)?\)?(?:\*{0,2}|_{0,2})$|(?:\*{1,2}|_{1,2})?\(\s*(?:Party\s+XP\s*:?\s*\+?\d*|XP\s*:?\s*\+?\d*|\+\d+\s+(?:Party\s+)?XP)(?:\s*[:|\-–—][^()\r\n]*(?:\([^()\r\n]*\)[^()\r\n]*)*)?\)?(?:\*{0,1}|_{0,1})$/i;
const PARTIAL_ROLL_TAG = /(?:^|(?<=\s))(?:\*{1,3}|_{1,3})$|(?:\*{1,3}|_{1,3})\((?:Roll|Attack|Damage):[^)\r\n]*\)?(?:\*{0,2}|_{0,2})$|(?:\*{1,3}|_{1,3})\((?:(?:R(?:o(?:l(?:l)?)?)?|A(?:t(?:t(?:a(?:c(?:k)?)?)?)?)?|D(?:a(?:m(?:a(?:g(?:e)?)?)?)?)?)|[\p{L}][\p{L}\p{M} '’-]{0,59}(?::\s*(?:D(?:C(?:\s+\d{0,3}(?:\s*[,;—–-][^)\r\n]*)?)?)?)?)?)?\)?(?:\*{0,3}|_{0,3})$|(?:\*{1,3}|_{1,3})\([\p{L}][\p{L}\p{M} '’-]{0,59}:\s*DC\s+\d{1,3}(?:\s*[,;—–-][^)\r\n]*)?\)(?:\*{1,3}|_{1,3})\s*(?:<br\s*\/?>\s*)*(?:(?:\*{1,3}|_{1,3})(?:\((?:R(?:o(?:l(?:l(?::[^)\r\n]*)?)?)?)?)?)?|\((?:R(?:o(?:l(?:l(?::[^)\r\n]*)?)?)?)?)?)?\)?(?:\*{0,2}|_{0,2})$|(?:\*{1,3}|_{1,3})\([^:|→()\r\n]{1,60}:[^|\r\n]*→[^)\r\n]*\)?(?:\*{0,2}|_{0,2})$/iu;

function matchInstantToken(text, start) {
    const awardEnd = matchAwardEnd(text, start);
    if (awardEnd > start) return { end: awardEnd, pauseMs: XP_PAUSE_MS };
    const rollEnd = matchRollEnd(text, start);
    if (rollEnd > start) return { end: rollEnd, pauseMs: ROLL_PAUSE_MS };
    return null;
}

function hideTrailingPartialSyntax(text, safeEnd = 0) {
    if (safeEnd >= text.length) return text;
    const prefix = text.slice(0, safeEnd);
    const tail = text.slice(safeEnd)
        .replace(PARTIAL_CHOICE_TAG, '')
        .replace(PARTIAL_XP_TAG, '')
        .replace(PARTIAL_ROLL_TAG, '');
    return prefix + tail;
}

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
export function createGenerationDraftDisplay({ getSmoothStreaming = null, onSmoothStreamingChange = null, onPauseChange = null, onSkipChange = null } = {}) {
    let runId = null;
    let skippedRunId = null;
    let skipped = false;
    let visible = '';
    let visibleReasoning = '';
    let targetText = '';
    let targetReasoning = undefined;
    let completeEnd = 0;
    let activeRender = null;
    let activeSpeed = 40;
    let timer;
    let smoothMode = false;
    let activeSmooth = false;
    let paused = false;
    let drainCallback = null;

    function setActiveSmooth(next) {
        const value = Boolean(next);
        if (activeSmooth === value) return;
        activeSmooth = value;
        onSmoothStreamingChange?.(value);
    }

    function setPaused(next) {
        const value = Boolean(next);
        if (paused === value) return;
        paused = value;
        onPauseChange?.(value);
    }

    function setSkipped(next) {
        const value = Boolean(next);
        if (skipped === value) return;
        skipped = value;
        onSkipChange?.(value);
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

    function reset({ keepSkip = false } = {}) {
        clearTimeout(timer);
        timer = undefined;
        drainCallback = null;
        smoothMode = false;
        runId = null;
        if (!keepSkip) {
            skippedRunId = null;
            setSkipped(false);
        }
        visible = '';
        visibleReasoning = '';
        targetText = '';
        targetReasoning = undefined;
        completeEnd = 0;
        activeRender = null;
        setPaused(false);
        setActiveSmooth(false);
    }

    /** Clear per-run skip state so the next combat slice smooth-streams normally under the same run ID. */
    function clearSkip() {
        skippedRunId = null;
        setSkipped(false);
    }

    /** Pause or resume an active smooth-streaming reveal. */
    function togglePause() {
        if (!smoothMode || !activeSmooth) return false;
        if (!paused) {
            clearTimeout(timer);
            timer = undefined;
            setPaused(true);
            return true;
        }
        setPaused(false);
        if (isPending()) stepSmooth();
        else {
            setActiveSmooth(false);
            runDrainCallback();
        }
        return true;
    }

    /** Pause or resume an active smooth-streaming reveal. */
    function togglePause() {
        if (!smoothMode || !activeSmooth) return false;
        if (!paused) {
            clearTimeout(timer);
            timer = undefined;
            setPaused(true);
            return true;
        }
        setPaused(false);
        if (isPending()) stepSmooth();
        else {
            setActiveSmooth(false);
            runDrainCallback();
        }
        return true;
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
        setPaused(false);
        setSkipped(true);
        setActiveSmooth(false);
        emitRender(activeRender);
        runDrainCallback();
        return true;
    }

    function emitRender(render) {
        if (!render) return;
        const shown = smoothMode ? hideTrailingPartialSyntax(visible, completeEnd) : visible;
        if (targetReasoning !== undefined) render(shown, visibleReasoning);
        else render(shown);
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

    /** CYOA <choices>/<button> blocks are exempt from pacing: once the reveal reaches them, show everything at once. */
    function flushIfButtonsReached() {
        const cutoff = targetText.search(BUTTON_TAG);
        if (cutoff < 0 || visible.length < cutoff || visible.length >= targetText.length) return false;
        clearTimeout(timer);
        timer = undefined;
        skippedRunId = runId;
        smoothMode = false;
        visible = targetText;
        if (targetReasoning !== undefined) visibleReasoning = targetReasoning;
        setPaused(false);
        setActiveSmooth(false);
        emitRender(activeRender);
        runDrainCallback();
        return true;
    }

    function stepSmooth() {
        timer = undefined;
        if (!smoothMode || paused) return;
        if (flushIfButtonsReached()) return;
        const smooth = getSmoothStreaming?.();
        if (!smooth?.enabled) {
            skippedRunId = runId;
            smoothMode = false;
            visible = targetText;
            if (targetReasoning !== undefined) visibleReasoning = targetReasoning;
            setPaused(false);
            setActiveSmooth(false);
            emitRender(activeRender);
            runDrainCallback();
            return;
        }
        activeSpeed = Number.isFinite(Number(smooth.speed)) ? Number(smooth.speed) : 40;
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
            const shown = hideTrailingPartialSyntax(visible, completeEnd);
            const instant = matchInstantToken(targetText, visible.length)
                ?? (shown.length < visible.length ? matchInstantToken(targetText, shown.length) : null);
            if (instant) {
                visible = targetText.slice(0, instant.end);
                completeEnd = instant.end;
                delayMs = instant.pauseMs ?? getSmoothStreamingDelay(' ', activeSpeed);
            } else {
                const step = takeSmoothChars(visible, targetText, activeSpeed);
                visible = step.next;
                delayMs = step.delayMs;
            }
            emitRender(activeRender);
        } else {
            setActiveSmooth(false);
            runDrainCallback();
            return;
        }
        timer = setTimeout(stepSmooth, Math.max(MIN_TIMER_MS, delayMs));
    }

    function show(id, text, initialText, render, { live = false, reasoning = undefined, initialReasoning = '' } = {}) {
        const smooth = getSmoothStreaming?.();
        const skipped = id === skippedRunId;
        const useSmooth = Boolean(smooth?.enabled) && !skipped;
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
                    completeEnd = 0;
                }
                smoothMode = true;
                if (runId !== skippedRunId) setSkipped(false);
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
                const trimmed = visible.trimEnd();
                if (trimmed.length > 0 && targetText.startsWith(trimmed)) {
                    visible = trimmed;
                } else {
                    visible = targetText;
                    immediateFlush = true;
                }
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

            if (paused) {
                if (immediateFlush) emitRender(activeRender);
                return;
            }
            if (timer !== undefined) {
                const shown = hideTrailingPartialSyntax(visible, completeEnd);
                if (shown.length < visible.length && matchInstantToken(targetText, shown.length)) {
                    clearTimeout(timer);
                    timer = undefined;
                    stepSmooth();
                    return;
                }
                if (immediateFlush) emitRender(activeRender);
                return;
            }
            if (!hasMoreReasoning && !hasMoreText) {
                setPaused(false);
                setActiveSmooth(false);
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
        setPaused(false);
        setActiveSmooth(false);
        if (runId !== id) {
            runId = id;
            visible = initialText;
            visibleReasoning = initialReasoning;
        }
        if (skipped && (!live || BUTTON_TAG.test(text))) {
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

    // Interrupts can arrive in batches while the first round is still being read.
    // The first intermediary completes the current preview. Later ones start fresh.
    function drainInterrupts(messages, ownsView, showRound, finish) {
        let cursor = 0;
        function advance() {
            if (!ownsView()) return;
            while (cursor < messages.length) {
                const message = messages[cursor++];
                if (!message.extra?.is_tool_intermediary || !message.mes || message.mes === '...') continue;
                if (cursor === 1 && targetText && (message.mes === targetText || !message.mes.startsWith(targetText))) continue;
                if (cursor > 1) reset({ keepSkip: true });
                showRound(message);
                if (isPending()) return onDrained(advance);
            }
            reset({ keepSkip: true });
            finish();
        }
        onDrained(advance);
    }

    /** Apply updated smooth-streaming settings (speed or enabled toggle) immediately on an active reveal. */
    function refreshSettings() {
        if (!smoothMode) return;
        const smooth = getSmoothStreaming?.();
        if (paused) {
            if (!smooth?.enabled) {
                setPaused(false);
                stepSmooth();
            }
            return;
        }
        if (timer === undefined) return;
        clearTimeout(timer);
        timer = undefined;
        stepSmooth();
    }

    return {
        show,
        reset,
        skip,
        clearSkip,
        togglePause,
        refreshSettings,
        isPending,
        isSmoothStreaming: () => activeSmooth,
        isPaused: () => Boolean(paused && smoothMode),
        getVisibleLength: () => visible.length,
        onDrained,
        drainInterrupts,
    };
}
