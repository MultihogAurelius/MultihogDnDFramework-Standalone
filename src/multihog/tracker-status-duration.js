import { CALENDAR_DATE_PATTERN, parseCalendarDate } from '../../public/scripts/multihog/calendar-date.js';
import { extractCurrentTimeStr, parseInWorldTime } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { isCombatMemoActive } from '../../public/scripts/multihog/combat-state.js';

export const STATUS_DURATION_RULE = 'The framework counts down timed effects. Do not decrement their durations. You apply and reverse all mechanical consequences of statuses. Resolve every effect listed as expiring this turn. Remove it unless the narrative explicitly renews or replaces it. Account for other active effects and equipment. Do not reapply a bonus on refresh. Preserve unrelated fields.';

const SECTION_TAG = /\[(\/)?([^\][\r\n]+)\]/g;
const CLOCK_TIME_RE = /\b(\d{1,2}):(\d{2})(?:\s*(AM|PM))?\b/gi;
const DAY_RE = /\b(?:Day|D)\s*(\d+)\b/gi;
const CALENDAR_RE = new RegExp(CALENDAR_DATE_PATTERN, 'gi');
const DURATION_HM_RE = /^(\d+)h(?:[ \t]+(\d+)m)?$/;
const DURATION_M_RE = /^(\d+)m$/;
const MAX_DURATION_MINUTES = 100 * 365 * 1440; // 100 years bound
const HEALTHY_RE = /^(?:healthy|none|n\/a|-|—)$/i;

function trackerSections(memo) {
    const sections = [];
    const open = new Map();
    for (const match of memo.matchAll(SECTION_TAG)) {
        const tag = match[2].trim().toUpperCase();
        const start = match.index;
        const end = start + match[0].length;
        const pending = open.get(tag) || [];
        if (!match[1]) {
            pending.push({ tag, start, bodyStart: end });
            open.set(tag, pending);
        } else if (pending.length) {
            const section = pending.pop();
            sections.push({ ...section, bodyEnd: start, end });
        }
    }
    return sections.sort((a, b) => a.start - b.start);
}

function sectionsFor(sections, tag) {
    return sections.filter(section => section.tag === tag && !sections.some(other =>
        other.tag !== tag && other.start < section.start && other.end >= section.end));
}

function linesIn(memo, sections, section) {
    const body = memo.slice(section.bodyStart, section.bodyEnd);
    const nested = sections.filter(other => other.start >= section.bodyStart && other.start < section.bodyEnd);
    return [...body.matchAll(/[^\r\n]+/g)].flatMap(line => {
        const start = section.bodyStart + line.index;
        const contentStart = start + line[0].length - line[0].trimStart().length;
        return nested.some(other => other.start <= contentStart && other.end > contentStart) ? [] : [{ text: line[0], start }];
    });
}

function sheetHeader(line) {
    const label = line.trim().replace(/^[-*+•–—][ \t]+/, '');
    if (/^(?:Combat|Gear|Proficiencies|Attr|Saves|Skills|Traits|Feats|Abilities|Spells|HD|Status):/i.test(label)) return null;
    const owner = label.match(/^(.+?):[ \t]*(?:(?:\(\([^)]*\)\))[ \t]*)*[+-]?[\d,]+(?:[ \t]*\/[ \t]*[\d,]+)?[ \t]+HP\b/i)?.[1]?.trim();
    const boundary = owner || label.match(/^(.+?\([^()]+\))\s*:|^(.+?):[ \t]*(?:Benched|HP)\b/i)?.slice(1).find(Boolean);
    return boundary && { owner, entity: boundary.trim().replace(/[ \t]+\([^()]+\)$/, '') };
}

/**
 * Strictly parse an in-world timestamp requiring both a clock time and a single
 * unambiguous day/date marker. Reuses campaign calendar/time parsers.
 */
export function parseStrictClockTime(raw) {
    const source = String(raw || '').includes('\n') ? extractCurrentTimeStr(String(raw || '')) : String(raw || '').trim();
    if (!source) return null;

    const times = [...source.matchAll(CLOCK_TIME_RE)];
    if (times.length !== 1) return null;
    const hour = Number(times[0][1]);
    const minute = Number(times[0][2]);
    const meridiem = times[0][3] ? times[0][3].toUpperCase() : null;
    if (minute < 0 || minute > 59) return null;
    if (meridiem) {
        if (hour < 1 || hour > 12) return null;
    } else if (hour < 0 || hour > 23) {
        return null;
    }

    const calendarMatches = [...source.matchAll(CALENDAR_RE)];
    const dayMatches = [...source.matchAll(DAY_RE)];
    if (calendarMatches.length > 1 || dayMatches.length > 1) return null;
    if (calendarMatches.length && dayMatches.length) return null;
    if (!calendarMatches.length && !dayMatches.length) return null;

    if (calendarMatches.length && !parseCalendarDate(calendarMatches[0][0])) return null;
    if (dayMatches.length) {
        const day = Number(dayMatches[0][1]);
        if (!Number.isSafeInteger(day) || day < 0) return null;
    }

    const minutes = parseInWorldTime(source);
    if (minutes == null || !Number.isSafeInteger(minutes)) return null;
    return {
        raw: source,
        minutes,
        kind: calendarMatches.length ? 'calendar' : 'day',
    };
}

/** Extract the prior [TIME] block's current timestamp strictly. */
export function extractMemoClockTime(memo) {
    const sections = sectionsFor(trackerSections(String(memo || '')), 'TIME');
    if (sections.length !== 1) {
        return { status: sections.length ? 'ambiguous' : 'missing', raw: '', time: null };
    }
    const body = String(memo || '').slice(sections[0].bodyStart, sections[0].bodyEnd);
    const timeLines = body.split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !/^last rest:/i.test(line));
    if (timeLines.length !== 1) {
        return { status: timeLines.length ? 'ambiguous' : 'missing', raw: '', time: null };
    }
    const raw = timeLines[0].replace(/^(?:current\s+)?time:\s*/i, '').trim();
    const parsed = parseStrictClockTime(raw);
    if (!parsed) return { status: 'malformed', raw, time: null };
    return { status: 'ok', raw, time: parsed };
}

/**
 * Extract one trustworthy timestamp from the final narrator footer of a single
 * committed assistant variant. Excludes quoted history, code fences and earlier turns.
 */
export function extractFooterClockTime(assistantText) {
    const source = String(assistantText || '');
    if (!source.trim()) return { status: 'missing', raw: '', time: null };

    // If </choices> exists, only inspect text after the final closing tag.
    const choicesClose = source.toLowerCase().lastIndexOf('</choices>');
    const tailSource = choicesClose >= 0 ? source.slice(choicesClose + '</choices>'.length) : source;

    const rawLines = tailSource.split(/\r?\n/);
    const nonQuoted = [];
    let inFence = false;
    for (const line of rawLines) {
        const trimmed = line.trim();
        if (/^```/.test(trimmed)) {
            inFence = !inFence;
            continue;
        }
        if (inFence || /^>/.test(trimmed)) continue;
        if (trimmed) nonQuoted.push(trimmed);
    }

    // Only examine the final footer lines.
    const candidates = nonQuoted.slice(-4);
    const found = [];
    for (const line of candidates) {
        const unwrapped = line.replace(/^[*_]+|[*_]+$/g, '').trim();
        if (!/^Level\s+\d+\s*\|/i.test(unwrapped)) continue;
        const parts = unwrapped.split('|').map(part => part.trim()).filter(Boolean);
        for (const part of parts) {
            if (/^Location:/i.test(part) || /^Status:/i.test(part) || /^XP:/i.test(part) || /^Level\s+\d+/i.test(part)) {
                continue;
            }
            const parsed = parseStrictClockTime(part);
            if (parsed) found.push(parsed);
        }
    }

    if (!found.length) return { status: 'missing', raw: '', time: null };
    const uniqueMinutes = new Set(found.map(item => `${item.kind}:${item.minutes}`));
    if (uniqueMinutes.size > 1) return { status: 'ambiguous', raw: found.map(item => item.raw).join(' | '), time: null };
    return { status: 'ok', raw: found[0].raw, time: found[0] };
}

/** Compare two strictly parsed timestamps without guessing or wrapping backward. */
export function compareClockTimes(prior, target) {
    if (!prior || !target) return { ok: false, reason: 'missing-clock' };
    if (prior.kind !== target.kind) return { ok: false, reason: 'clock-format-mismatch' };
    const elapsedMinutes = target.minutes - prior.minutes;
    if (elapsedMinutes < 0) return { ok: false, reason: 'backward-clock-jump', elapsedMinutes };
    return { ok: true, elapsedMinutes };
}

/** Format remaining minutes back to the original timer style. */
export function formatDurationMinutes(minutes, template = {}) {
    const safe = Math.max(0, Math.floor(minutes));
    const hours = Math.floor(safe / 60);
    const mins = safe % 60;
    if (hours > 0) {
        if (mins === 0 && !template.hadMinutes) return `${hours}h`;
        return `${hours}h ${mins}m`;
    }
    return `${mins}m`;
}

/**
 * Split a Status: row value at top-level commas outside balanced parentheses.
 * Returns null if parentheses are unbalanced.
 */
export function splitStatusEffects(value, baseOffset = 0) {
    const source = String(value || '');
    const effects = [];
    let depth = 0;
    let partStart = 0;

    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (ch === '(') depth++;
        else if (ch === ')') {
            depth--;
            if (depth < 0) return null;
        } else if (ch === ',' && depth === 0) {
            const rawPart = source.slice(partStart, i);
            const leading = rawPart.length - rawPart.trimStart().length;
            const trimmed = rawPart.trim();
            if (trimmed) {
                effects.push({
                    text: trimmed,
                    start: baseOffset + partStart + leading,
                    end: baseOffset + partStart + leading + trimmed.length,
                });
            }
            partStart = i + 1;
        }
    }
    if (depth !== 0) return null;

    const rawPart = source.slice(partStart);
    const leading = rawPart.length - rawPart.trimStart().length;
    const trimmed = rawPart.trim();
    if (trimmed) {
        effects.push({
            text: trimmed,
            start: baseOffset + partStart + leading,
            end: baseOffset + partStart + leading + trimmed.length,
        });
    }
    return effects;
}

/** Find the matching opening paren index for a trailing ')' at end of text. */
function findTrailingParenGroup(text) {
    if (!text.endsWith(')')) return null;
    let depth = 0;
    for (let i = text.length - 1; i >= 0; i--) {
        if (text[i] === ')') depth++;
        else if (text[i] === '(') {
            depth--;
            if (depth === 0) return { open: i, close: text.length - 1 };
        }
    }
    return null;
}

/** Normalize an effect name for matching (strips optional sign prefix and trailing paren group). */
export function extractEffectIdentity(effectText) {
    const trimmed = String(effectText || '').trim();
    let head = trimmed;
    for (let group = findTrailingParenGroup(head); group?.open > 0; group = findTrailingParenGroup(head)) {
        head = head.slice(0, group.open).trimEnd();
    }
    const base = head.replace(/^(?:\(\+\)|\(-\)|\(~\)|\[\+\]|\[-\]|\[~\])[ \t]*/u, '').trim();
    return base || head;
}

/**
 * Extract a complete terminal duration from an effect's trailing parentheses.
 * Rejects dice, ranges, recurring rates, malformed minutes, and incidental prose.
 */
function parseTerminalDuration(effect) {
    const paren = findTrailingParenGroup(effect.text);
    if (!paren) return { kind: 'none' };

    const innerStart = paren.open + 1;
    const inner = effect.text.slice(innerStart, paren.close);
    // Find last top-level comma inside the trailing parens.
    let depth = 0;
    let segmentStart = 0;
    for (let i = 0; i < inner.length; i++) {
        if (inner[i] === '(') depth++;
        else if (inner[i] === ')') depth--;
        else if (inner[i] === ',' && depth === 0) segmentStart = i + 1;
    }

    const rawSeg = inner.slice(segmentStart);
    const leading = rawSeg.length - rawSeg.trimStart().length;
    const trimmed = rawSeg.trim();
    if (!trimmed) return { kind: 'none' };

    // Exclude obvious malformed or non-terminal timer patterns that look like durations.
    const hm = trimmed.match(DURATION_HM_RE);
    const mOnly = !hm && trimmed.match(DURATION_M_RE);
    if (!hm && !mOnly) {
        if (/^\d+[hm]\b/i.test(trimmed) || /\b\d+[hm]\s*-\s*\d+[hm]\b/i.test(trimmed)) {
            return { kind: 'malformed', text: trimmed };
        }
        return { kind: 'none' };
    }

    const hours = hm ? Number(hm[1]) : 0;
    const mins = hm ? (hm[2] !== undefined ? Number(hm[2]) : 0) : Number(mOnly[1]);
    if (!Number.isSafeInteger(hours) || !Number.isSafeInteger(mins)) return { kind: 'malformed', text: trimmed };
    if (hm && hm[2] !== undefined && mins >= 60) return { kind: 'malformed', text: trimmed };
    const totalMinutes = hours * 60 + mins;
    if (!Number.isSafeInteger(totalMinutes) || totalMinutes > MAX_DURATION_MINUTES) {
        return { kind: 'malformed', text: trimmed };
    }

    const durationStart = effect.start + innerStart + segmentStart + leading;
    return {
        kind: 'duration',
        totalMinutes,
        durationStart,
        durationEnd: durationStart + trimmed.length,
        durationText: trimmed,
        hadMinutes: Boolean(hm && hm[2] !== undefined),
    };
}

/**
 * Scan [CHARACTER] and active [PARTY] sheets only for Status: rows and effects.
 * Never scans [BENCHED PARTY] or [COMBAT].
 */
export function scanMemoStatuses(memo) {
    const source = String(memo || '');
    const sections = trackerSections(source);
    const notices = [];
    const entries = [];

    const scanScope = (scope, tag) => {
        const sheets = sectionsFor(sections, tag);
        if (sheets.length > 1) {
            notices.push(`Skipped status timers in ${scope}: more than one [${tag}] section exists.`);
            return;
        }
        if (sheets.length !== 1) return;

        const lines = linesIn(source, sections, sheets[0]);
        const headers = lines.flatMap(({ text }, index) => {
            const header = sheetHeader(text);
            return header ? [{ ...header, index }] : [];
        });

        const ownerCounts = new Map();
        for (const h of headers) {
            ownerCounts.set(h.entity, (ownerCounts.get(h.entity) || 0) + 1);
        }
        if (scope === 'PLAYER' && headers.length > 1) {
            notices.push('Skipped status timers in PLAYER: more than one sheet header exists in [CHARACTER].');
            return;
        }

        for (let i = 0; i < headers.length; i++) {
            const header = headers[i];
            if (!header.owner) {
                notices.push(`Skipped status timers for ${header.entity}: missing HP header.`);
                continue;
            }
            if (ownerCounts.get(header.entity) > 1) {
                notices.push(`Skipped status timers for ${scope} ${header.entity}: duplicate owner header.`);
                continue;
            }
            const nextHeader = headers[i + 1];
            const sheetLines = lines.slice(header.index + 1, nextHeader?.index);
            const statusRows = sheetLines.filter(line => /^[ \t]*Status:/i.test(line.text));
            if (statusRows.length > 1) {
                notices.push(`Skipped status timers for ${scope} ${header.entity}: more than one Status row exists.`);
                continue;
            }
            if (!statusRows.length) continue;

            const row = statusRows[0];
            const colonIndex = row.text.indexOf(':');
            const rawValue = row.text.slice(colonIndex + 1);
            const valueOffset = row.start + colonIndex + 1;
            const trimmedValue = rawValue.trim();
            if (!trimmedValue || HEALTHY_RE.test(trimmedValue)) continue;

            const parsedEffects = splitStatusEffects(rawValue, valueOffset);
            if (!parsedEffects) {
                notices.push(`Skipped status timers for ${scope} ${header.entity}: unbalanced parentheses in Status row.`);
                continue;
            }

            const nameCounts = new Map();
            const effectItems = parsedEffects.map(effect => {
                const identity = extractEffectIdentity(effect.text);
                nameCounts.set(identity, (nameCounts.get(identity) || 0) + 1);
                return { effect, identity, timer: parseTerminalDuration(effect) };
            });

            for (const item of effectItems) {
                if (item.timer.kind === 'malformed') {
                    notices.push(`Skipped timer for ${scope} ${header.entity} (${item.identity}): malformed duration "${item.timer.text}".`);
                    continue;
                }
                if (nameCounts.get(item.identity) > 1) {
                    if (item.timer.kind === 'duration') {
                        notices.push(`Skipped timer for ${scope} ${header.entity} (${item.identity}): duplicate effect name.`);
                    }
                    continue;
                }
                if (item.timer.kind !== 'duration') continue;

                entries.push({
                    key: JSON.stringify([scope, header.entity, item.identity]),
                    scope,
                    entity: header.entity,
                    owner: header.owner,
                    identity: item.identity,
                    effectText: item.effect.text,
                    effectStart: item.effect.start,
                    effectEnd: item.effect.end,
                    durationStart: item.timer.durationStart,
                    durationEnd: item.timer.durationEnd,
                    durationText: item.timer.durationText,
                    remainingMinutes: item.timer.totalMinutes,
                    hadMinutes: item.timer.hadMinutes,
                });
            }
        }
    };

    scanScope('PLAYER', 'CHARACTER');
    scanScope('PARTY', 'PARTY');

    return { entries, notices };
}

/**
 * Pure planner: computes surviving timer decrements and expiring effects
 * from an exact prior memo and elapsed campaign minutes. Does not mutate memo.
 */
export function planStatusDurations(memo, elapsedMinutes) {
    const scan = scanMemoStatuses(memo);
    const expiring = [];
    const surviving = [];
    const safeElapsed = Math.max(0, Math.floor(elapsedMinutes || 0));

    for (const entry of scan.entries) {
        const nextMinutes = entry.remainingMinutes - safeElapsed;
        if (nextMinutes <= 0) {
            expiring.push({ ...entry, nextMinutes: 0 });
        } else {
            const nextDurationText = formatDurationMinutes(nextMinutes, { hadMinutes: entry.hadMinutes });
            surviving.push({
                ...entry,
                nextMinutes,
                nextDurationText,
            });
        }
    }

    return {
        elapsedMinutes: safeElapsed,
        expiring,
        surviving,
        notices: scan.notices,
    };
}

/** Build the temporary EXPIRING THIS TURN prompt block (never written to live memo). */
export function formatExpiringBlock(expiring) {
    if (!Array.isArray(expiring) || !expiring.length) return '';
    return [
        'EXPIRING THIS TURN',
        ...expiring.map(item => `${item.scope} | ${item.entity} | ${item.effectText}`),
    ].join('\n');
}

/** Whether a tracker turn is eligible for harness-owned status duration countdown. */
export function isStatusDurationTurnEligible({ run, sliceText, currentMemo, settings }) {
    if (sliceText != null) return false;
    if (!run || !['append', 'reply'].includes(run.mode)) return false;
    if (settings?.modules?.time === false) return false;
    if (isCombatMemoActive(String(currentMemo || ''))) return false;
    return true;
}

/**
 * Reconcile a planned countdown against a candidate memo after the tracker model
 * returns. Splices only untouched surviving timers and reports any unresolved
 * expiring effects still present with unchanged time in the candidate.
 */
export function reconcileStatusDurations(candidateMemo, plan) {
    const candidate = String(candidateMemo || '');
    if (!plan) {
        return { memo: candidate, unresolved: [], applied: 0, notices: [] };
    }

    const scanned = scanMemoStatuses(candidate);
    const byKey = new Map(scanned.entries.map(item => [item.key, item]));
    const unresolved = [];
    const edits = [];
    const notices = [...new Set([...plan.notices, ...scanned.notices])];

    if (plan.elapsedMinutes > 0 || plan.expiring.length) {
        for (const item of plan.expiring) {
            const match = byKey.get(item.key);
            // Reformatting the same remaining time does not renew an effect.
            if (match && match.remainingMinutes === item.remainingMinutes) {
                unresolved.push(item);
            }
        }

        for (const item of plan.surviving) {
            const match = byKey.get(item.key);
            if (!match || !plan.elapsedMinutes) continue; // Removed / dispelled / replaced by tracker
            // Only decrement if the duration text is still unchanged (untouched or echoed verbatim).
            // Never double-decrement a refreshed or explicitly adjusted duration.
            if (match.remainingMinutes === item.remainingMinutes) {
                edits.push({
                    start: match.durationStart,
                    end: match.durationEnd,
                    expected: match.durationText,
                    newValue: item.nextDurationText,
                });
            }
        }
    }

    let memo = candidate;
    if (edits.length) {
        const descending = edits.sort((a, b) => b.start - a.start || b.end - a.end);
        let nextStart = memo.length;
        for (const edit of descending) {
            if (edit.end > nextStart || memo.slice(edit.start, edit.end) !== edit.expected) {
                notices.push('Skipped status timer splice due to overlapping or modified spans.');
                return { memo: candidate, unresolved, applied: 0, notices };
            }
            nextStart = edit.start;
        }
        for (const edit of descending) {
            memo = memo.slice(0, edit.start) + edit.newValue + memo.slice(edit.end);
        }
    }

    return { memo, unresolved, applied: edits.length, notices };
}
