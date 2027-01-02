import { matchAwardEnd } from './xp-awards.js';
import { matchRollEnd } from './skill-rolls.js';

const FRAME_MS = 1000 / 60;
const REVEAL_MS = 440;
const LIVE_REVEAL_MS = 180;
const LIVE_BURST_THRESHOLD = 24;
const MIN_TIMER_MS = 4;
const ROLL_PAUSE_MS = 1500;
const XP_PAUSE_MS = 1200;
const TURN_HEADING_PAUSE_MS = 500;
const BUTTON_TAG = /<(?:choices|button)\b/i;
const PARTIAL_CHOICE_TAG = /<(?=$|\/?(?:c(?:h(?:o(?:i(?:c(?:e(?:s)?)?)?)?)?)?|b(?:u(?:t(?:t(?:o(?:n)?)?)?)?)?)$)/i;
const PARTIAL_XP_TAG = /(?:\*{1,3}|_{1,3})?\[XP(?::[^[\]\r\n]*)?\]?(?:\*{0,2}|_{0,2})$|(?:\*{1,3}|_{1,3})?\(\s*XP(?::[^()\r\n]*)?\)?(?:\*{0,2}|_{0,2})$|(?:\*{1,2}|_{1,2})?\(\s*(?:Party\s+XP\s*:?\s*\+?\d*|XP\s*:?\s*\+?\d*|\+\d+\s+(?:Party\s+)?XP)(?:\s*[:|\-–—][^()\r\n]*(?:\([^()\r\n]*\)[^()\r\n]*)*)?\)?(?:\*{0,1}|_{0,1})$/i;
const PARTIAL_COMBAT_TURN_TAG = /(?:^|(?<=\n))[ \t]*\*\*⚔\uFE0F?(?:[ \t]+[^\r\n*]*)?\*?$/u;
const COMBAT_TURN_HEADING = /\*\*⚔\uFE0F?[ \t]+([^\r\n*]+?)\*\*(?=[ \t]*(?:\r?\n|$))/uy;
const PARTIAL_ROLL_TAG = /(?:^|(?<=\s))(?:\*{1,3}|_{1,3})$|(?:\*{1,3}|_{1,3})\((?:Roll|Attack|Damage):[^)\r\n]*\)?(?:\*{0,3}|_{0,3})$|(?:\*{1,3}|_{1,3})\((?:(?:R(?:o(?:l(?:l)?)?)?|A(?:t(?:t(?:a(?:c(?:k)?)?)?)?)?|D(?:a(?:m(?:a(?:g(?:e)?)?)?)?)?)|[\p{L}][\p{L}\p{M} '’-]{0,59}(?::\s*(?:D(?:C(?:\s+\d{0,3}(?:\s*[,;—–-][^)\r\n]*)?)?)?)?)?)?\)?(?:\*{0,3}|_{0,3})$|(?:\*{1,3}|_{1,3})\([\p{L}][\p{L}\p{M} '’-]{0,59}:\s*DC\s+\d{1,3}(?:\s*[,;—–-][^)\r\n]*)?\)(?:\*{1,3}|_{1,3})\s*(?:<br\s*\/?>\s*)*(?:(?:\*{1,3}|_{1,3})(?:\((?:R(?:o(?:l(?:l(?::[^)\r\n]*)?)?)?)?)?)?|\((?:R(?:o(?:l(?:l(?::[^)\r\n]*)?)?)?)?)?)?\)?(?:\*{0,3}|_{0,3})$|(?:\*{1,3}|_{1,3})\([^:|→()\r\n]{1,60}:[^|\r\n]*→[^)\r\n]*\)?(?:\*{0,3}|_{0,3})$/iu;
const PARTIAL_STATUS_FOOTER = /(?:^|(?:\r?\n)+)[ \t]*(?:\*{1,2}|_{1,2})?(?:\((?:S(?:t(?:a(?:t(?:u(?:s(?::[\s\S]*)?)?)?)?)?)?)?|\[(?:S(?:t(?:a(?:t(?:u(?:s(?::[\s\S]*)?)?)?)?)?)?)?)$/i;

/** If a standalone combat turn heading (`**⚔ Name**` / `**⚔️ Name**`) starts at `start`, return its exclusive end index; otherwise -1. */
export function matchCombatTurnEnd(text, start) {
    if (text[start] !== '*' || text[start + 1] !== '*') return -1;
    const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
    if (text.slice(lineStart, start).trim() !== '') return -1;
    COMBAT_TURN_HEADING.lastIndex = start;
    const match = COMBAT_TURN_HEADING.exec(text);
    return match && match[1].trim() ? COMBAT_TURN_HEADING.lastIndex : -1;
}

function matchInstantToken(text, start) {
    const awardEnd = matchAwardEnd(text, start);
    if (awardEnd > start) return { end: awardEnd, pauseMs: XP_PAUSE_MS };
    const rollEnd = matchRollEnd(text, start);
    if (rollEnd > start) return { end: rollEnd, pauseMs: ROLL_PAUSE_MS };
    const turnEnd = matchCombatTurnEnd(text, start);
    if (turnEnd > start) return { end: turnEnd, pauseMs: TURN_HEADING_PAUSE_MS };
    return null;
}

const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})/y;
const HR_ASTERISKS = /^[ \t]{0,3}(?:\*[ \t]*){3,}(?:\r?\n|$)/y;
const BLANK_LINE = /^\r?\n[ \t]*\r?\n/y;
const HTML_BLOCK_OPEN = /^<(style|pre|code)(?:\s[^>]*)?>/iy;
const HTML_TAG = /^<\/?[a-zA-Z][^>\r\n]*>/y;

function findEmphasisSpans(text) {
    const spans = [];
    const openers = [];
    let i = 0;
    const len = text.length;

    while (i < len) {
        const ch = text[i];

        if (ch === '\\') {
            i += 2;
            continue;
        }

        if (i === 0 || text[i - 1] === '\n') {
            FENCE_OPEN.lastIndex = i;
            const fence = FENCE_OPEN.exec(text);
            if (fence) {
                openers.length = 0;
                const fenceChar = fence[1][0];
                const fenceLen = fence[1].length;
                const closeFence = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*(?:\\r?\\n|$)`);
                let nl = text.indexOf('\n', i);
                if (nl === -1) break;
                i = nl + 1;
                while (i < len) {
                    const nextNl = text.indexOf('\n', i);
                    const lineEnd = nextNl === -1 ? len : nextNl + 1;
                    if (closeFence.test(text.slice(i, lineEnd))) {
                        i = lineEnd;
                        break;
                    }
                    i = lineEnd;
                }
                continue;
            }

            HR_ASTERISKS.lastIndex = i;
            const hr = HR_ASTERISKS.exec(text);
            if (hr) {
                openers.length = 0;
                i = HR_ASTERISKS.lastIndex;
                continue;
            }
        }

        if (ch === '\r' || ch === '\n') {
            BLANK_LINE.lastIndex = i;
            if (BLANK_LINE.exec(text)) {
                openers.length = 0;
                i = BLANK_LINE.lastIndex;
                continue;
            }
            i += 1;
            continue;
        }

        if (ch === '`') {
            let btLen = 1;
            while (i + btLen < len && text[i + btLen] === '`') btLen += 1;
            let j = i + btLen;
            let closedAt = -1;
            while (j < len) {
                if (text[j] === '\r' || text[j] === '\n') {
                    BLANK_LINE.lastIndex = j;
                    if (BLANK_LINE.exec(text)) break;
                    j += 1;
                    continue;
                }
                if (text[j] === '`') {
                    let closeLen = 1;
                    while (j + closeLen < len && text[j + closeLen] === '`') closeLen += 1;
                    if (closeLen === btLen) {
                        closedAt = j + closeLen;
                        break;
                    }
                    j += closeLen;
                    continue;
                }
                j += 1;
            }
            i = closedAt >= 0 ? closedAt : i + btLen;
            continue;
        }

        if (ch === '<') {
            HTML_BLOCK_OPEN.lastIndex = i;
            const block = HTML_BLOCK_OPEN.exec(text);
            if (block) {
                const closeRe = new RegExp(`</${block[1]}\\s*>`, 'gi');
                closeRe.lastIndex = HTML_BLOCK_OPEN.lastIndex;
                const closed = closeRe.exec(text);
                i = closed ? closeRe.lastIndex : len;
                continue;
            }
            HTML_TAG.lastIndex = i;
            if (HTML_TAG.exec(text)) {
                i = HTML_TAG.lastIndex;
                continue;
            }
            i += 1;
            continue;
        }

        if (ch === '*') {
            let runLen = 1;
            while (i + runLen < len && text[i + runLen] === '*') runLen += 1;
            if (runLen > 3) {
                i += runLen;
                continue;
            }
            const before = i > 0 ? text[i - 1] : '';
            const after = i + runLen < len ? text[i + runLen] : '';
            const canClose = Boolean(before) && !/\s/.test(before);
            const canOpen = Boolean(after) && !/\s/.test(after);
            let closeCursor = i;
            let remaining = runLen;

            while (canClose && remaining > 0) {
                let matchIdx = -1;
                let consume = 0;
                for (let k = openers.length - 1; k >= 0; k -= 1) {
                    const opener = openers[k];
                    if (opener.end === closeCursor) continue;
                    const opLen = opener.end - opener.start;
                    if (remaining === 1 && (opLen === 1 || opLen === 3)) {
                        matchIdx = k;
                        consume = 1;
                        break;
                    }
                    if (remaining === 2 && (opLen === 2 || opLen === 3)) {
                        matchIdx = k;
                        consume = 2;
                        break;
                    }
                    if (remaining === 3) {
                        matchIdx = k;
                        consume = opLen;
                        break;
                    }
                }
                if (matchIdx === -1) break;
                openers.length = matchIdx + 1;
                const opener = openers[matchIdx];
                const openStart = opener.end - consume;
                const openEnd = opener.end;
                opener.end -= consume;
                if (opener.end === opener.start) openers.pop();
                spans.push({
                    openStart,
                    openEnd,
                    closeStart: closeCursor,
                    closeEnd: closeCursor + consume,
                    count: consume,
                });
                closeCursor += consume;
                remaining -= consume;
            }

            if (remaining > 0 && canOpen) {
                openers.push({ start: closeCursor, end: i + runLen });
            }
            i += runLen;
            continue;
        }

        i += 1;
    }

    return spans;
}

/** Close any in-progress `*`/`**`/`***` emphasis spans in `shown` using matched spans from `targetText`. */
export function closeStreamingEmphasis(shown, targetText, spans = findEmphasisSpans(targetText)) {
    if (!shown || shown.length >= targetText.length || !targetText.startsWith(shown) || !spans.length) {
        return shown;
    }

    let cutLen = shown.length;
    let changed = true;
    while (changed) {
        changed = false;
        for (const span of spans) {
            if (span.openStart < cutLen && cutLen <= span.openEnd) {
                cutLen = span.openStart;
                changed = true;
            } else if (span.closeStart < cutLen && cutLen < span.closeEnd) {
                cutLen = span.closeStart;
                changed = true;
            }
        }
    }

    const base = shown.slice(0, cutLen);
    const active = spans
        .filter(span => span.openEnd < cutLen && cutLen < span.closeEnd)
        .sort((a, b) => b.openStart - a.openStart);
    if (!active.length) return base;

    const closing = active.map(span => '*'.repeat(span.count)).join('');
    const wsMatch = /\s+$/.exec(base);
    if (wsMatch) {
        const bodyEnd = base.length - wsMatch[0].length;
        if (bodyEnd > active[0].openEnd) {
            return base.slice(0, bodyEnd) + closing + wsMatch[0];
        }
        return base;
    }
    return base + closing;
}

function hideTrailingPartialSyntax(text, safeEnd = 0) {
    if (safeEnd >= text.length) return text;
    const prefix = text.slice(0, safeEnd);
    const tail = text.slice(safeEnd)
        .replace(PARTIAL_CHOICE_TAG, '')
        .replace(PARTIAL_STATUS_FOOTER, '')
        .replace(PARTIAL_XP_TAG, '')
        .replace(PARTIAL_COMBAT_TURN_TAG, '')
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
export function createGenerationDraftDisplay({
    getSmoothStreaming = null,
    onSmoothStreamingChange = null,
    onPauseChange = null,
    onSkipChange = null,
    isHeld = null,
    isHidden = () => globalThis.document?.hidden,
} = {}) {
    let runId = null;
    let skippedRunId = null;
    let skipped = false;
    let visible = '';
    let visibleReasoning = '';
    let targetText = '';
    let targetReasoning = undefined;
    let cachedSpanText = '';
    let cachedSpans = [];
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

    function finish(id, reveal, commit, { forceCommit = false, revealFinalSlice = false } = {}) {
        if (forceCommit) {
            commit();
            return;
        }
        // The final snapshot can be the first to contain the reply, or carry text the last preview missed.
        if (revealFinalSlice || (getSmoothStreaming?.()?.enabled && id !== skippedRunId)) reveal();
        onDrained(commit);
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
        cachedSpanText = '';
        cachedSpans = [];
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

    function getTargetSpans() {
        if (targetText !== cachedSpanText) {
            cachedSpanText = targetText;
            cachedSpans = findEmphasisSpans(targetText);
        }
        return cachedSpans;
    }

    function emitRender(render) {
        if (!render) return;
        const shown = smoothMode
            ? closeStreamingEmphasis(hideTrailingPartialSyntax(visible, completeEnd), targetText, getTargetSpans())
            : visible.replace(PARTIAL_STATUS_FOOTER, '');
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

    // A hidden tab may throttle character timers. Drain without marking the turn as skipped.
    function flushHidden() {
        if (!smoothMode || paused || !isHidden()) return false;
        clearTimeout(timer);
        timer = undefined;
        visible = targetText;
        if (targetReasoning !== undefined) visibleReasoning = targetReasoning;
        emitRender(activeRender);
        setActiveSmooth(false);
        runDrainCallback();
        return true;
    }

    function stepSmooth() {
        timer = undefined;
        if (!smoothMode || paused) return;
        if (flushHidden()) return;
        if (isHeld?.()) return;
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

    function show(id, text, initialText, render, { live = false, reasoning = undefined, initialReasoning = '', clampTarget = false } = {}) {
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
            if (!clampTarget && targetText.startsWith(text) && text.length < targetText.length) {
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
            if (flushHidden()) return;
            if (!isHeld?.() && flushIfButtonsReached()) return;
            if (hasMoreReasoning || hasMoreText) setActiveSmooth(true);

            if (paused || isHeld?.()) {
                if (immediateFlush && !isHeld?.()) emitRender(activeRender);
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
            const shown = visible.replace(PARTIAL_STATUS_FOOTER, '');
            if (reasoning !== undefined) visibleReasoning = reasoning;
            if (reasoning !== undefined) render(shown, visibleReasoning);
            else render(shown);
            return;
        }
        const durationMs = live ? LIVE_REVEAL_MS : REVEAL_MS;
        const textPlan = planChannel(visible, text, live, durationMs);
        const reasoningPlan = planChannel(visibleReasoning, reasoning, live, durationMs);
        visible = textPlan.immediate;
        if (reasoning !== undefined) visibleReasoning = reasoningPlan.immediate;

        if (!textPlan.remaining && !reasoningPlan.remaining) {
            const shown = visible.replace(PARTIAL_STATUS_FOOTER, '');
            if (reasoning !== undefined) render(shown, visibleReasoning);
            else render(shown);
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
            const shown = visible.replace(PARTIAL_STATUS_FOOTER, '');
            if (reasoning !== undefined) render(shown, visibleReasoning);
            else render(shown);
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

    function resumeHeld() {
        if (!smoothMode || paused || timer !== undefined || isHeld?.()) return;
        if (isPending()) stepSmooth();
        else if (activeSmooth) {
            setActiveSmooth(false);
            runDrainCallback();
        }
    }

    /** Apply updated smooth-streaming settings (speed or enabled toggle) immediately on an active reveal. */
    function refreshSettings() {
        if (!smoothMode) return;
        const smooth = getSmoothStreaming?.();
        if (isHeld?.() && smooth?.enabled) return;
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
        flushHidden,
        togglePause,
        resumeHeld,
        refreshSettings,
        isPending,
        isSmoothStreaming: () => activeSmooth,
        isPaused: () => Boolean(paused && smoothMode),
        getVisibleLength: () => visible.length,
        onDrained,
        finish,
        drainInterrupts,
    };
}

/** Compare the inputs consumed by the assistant row, after combat reveal gating. */
export function createAssistantSnapshotFilter() {
    let previous;
    return (view, run, { forceCommit = false } = {}) => {
        if (view.aborted || !run.assistantMessageId) return false;
        const canonical = run.assistantMessage;
        const draft = run.draft;
        const payload = draft?.payload;
        const extra = payload?.extra;
        const interrupts = run.interruptMessages || payload?.interruptMessages || [];
        const terminal = ['finalized', 'failed', 'aborted', 'barrier_failed'].includes(run.status);
        const inputs = [
            view, run.id, run.assistantMessageId, run.selectedVariantId, terminal,
            Boolean(canonical), canonical?.revision, Boolean(payload), payload?.mes, payload?.name,
            JSON.stringify(extra), JSON.stringify(interrupts.map(message => message.message_id)),
        ];
        if (!forceCommit && previous?.every((value, index) => value === inputs[index])) return false;
        previous = inputs;
        return true;
    };
}
