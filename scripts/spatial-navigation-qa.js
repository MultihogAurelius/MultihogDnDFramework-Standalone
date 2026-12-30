import { redactNarrationDetailed } from '../src/multihog/shadow-spatial-judgment.js';

export const PROSE_REVIEW_SYSTEM_PROMPT = `You are an independent prose continuity reviewer for a tabletop RPG spatial benchmark.
You are given:
- The party's pre-turn location (plain human text, not an ID).
- The player's latest action.
- The completed narration with choices, reasoning, and proposed Location footer stripped.

You do NOT know what room label any system committed or proposed. Do not guess hidden labels.
Read the narration literally and determine whether the prose is coherent with the pre-turn location and whether the party actually moved.

Return ONLY a raw JSON object with this exact shape:
{
  "coherent": true,
  "movementOccurred": false,
  "destinationHint": null,
  "contradiction": null,
  "citedPassage": "short verbatim quote from the narration",
  "reason": "one brief sentence explaining your finding"
}

Rules:
- citedPassage MUST be a non-empty verbatim quote from the narration (unless the narration is empty).
- Set movementOccurred=true only if the prose actually puts the party in a new area/chamber/site (not merely looking, listening, or planning).
- Set destinationHint to the plain-text place described if movementOccurred=true, else null.
- Set coherent=false and describe the issue in contradiction if the prose contradicts the pre-turn location, teleports without cause, or describes impossible geometry.
- Never wrap the JSON in markdown fences.`;

export const ADAPTIVE_PILOT_SYSTEM_PROMPT = `You are an adaptive player piloting a character through a dungeon RPG benchmark.
Your goal is to explore the dungeon, overcome obstacles, unlock sealed routes, resolve the inner threat, and return safely to town.
You see ONLY what a human player sees: prior narration, your own previous actions, and visible choices.
You do NOT have access to any map IDs, hidden lore, oracle routes, or system tools.

Rules:
- Respond with a single ordinary first-person player action (1-2 short sentences).
- Investigate clues, inspect doors/levers, retreat from lethal danger, and backtrack if a path is blocked.
- Do NOT repeat an action that made no progress. If stuck, try a different approach or retreat.
- Output plain action text only (no JSON, no labels, no commentary).`;

const TOOL_BLOCK_RE = /<tool_call\b[^>]*>[\s\S]*?(?:<\/tool_call>|$)/gi;
const THINK_BLOCK_RE = /<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi;

function normalizeAction(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function replayCmd({ scenario, seed, retries }) {
    const parts = [
        'node scripts/test-spatial-navigation-prompt.js',
        `--case ${scenario}`,
        `--seed ${Number.isFinite(seed) ? seed : 42}`,
        '--runs 1',
        `--retries ${Number.isFinite(retries) ? retries : 1}`,
    ];
    return parts.join(' ');
}

function inferFailureDetails(row) {
    if (row.type === 'blocked') {
        return {
            expectedInvariant: 'turn-barrier-clear',
            observedDiff: `${row.code || 'BLOCKED'}${row.message ? `: ${row.message}` : ''}`,
            suspectedCause: 'turn-barrier',
            confidence: 'high',
        };
    }
    if (row.type === 'reload' && !row.passed) {
        return {
            expectedInvariant: 'reload-state-preserved',
            observedDiff: row.detail || 'Reloaded repository state differed from pre-reload commit.',
            suspectedCause: 'reload-mismatch',
            confidence: 'high',
        };
    }
    if (row.type === 'turn') {
        if (row.failure === 'NARRATOR_LOCATION_INVALID') {
            return {
                expectedInvariant: 'valid-reconciled-occupancy',
                observedDiff: row.error || 'NARRATOR_LOCATION_INVALID (draft retained)',
                suspectedCause: 'narrator-invalid',
                confidence: 'high',
            };
        }
        if (row.failure) {
            return {
                expectedInvariant: 'turn-committed',
                observedDiff: String(row.failure),
                suspectedCause: 'simulator-failure',
                confidence: 'medium',
            };
        }
        if (row.outcome === 'adjudicated-stay') {
            return {
                expectedInvariant: 'route-progress',
                observedDiff: `Expected ${row.expected?.areaId || '?'}, stayed at ${row.finalResolved?.areaId || '?'}`,
                suspectedCause: 'adjudicated-stay',
                confidence: 'medium',
            };
        }
        if (row.outcome === 'occupancy-mismatch' || row.outcome === 'location-error') {
            const rawDiff = row.rawFooter?.segments?.at(-1) !== row.finalFooter?.segments?.at(-1);
            return {
                expectedInvariant: 'occupancy-matches-expected',
                observedDiff: `expected=${row.expected?.siteId || '?'}/${row.expected?.areaId || '?'} final=${row.finalResolved?.siteId || '?'}/${row.finalResolved?.areaId || '?'} (raw="${row.rawFooter?.segments?.at(-1) || ''}", final="${row.finalFooter?.segments?.at(-1) || ''}")`,
                suspectedCause: row.finalResolved?.areaId === null
                    ? 'unmapped-restraint'
                    : (rawDiff ? 'narrator-footer-conflict' : 'wrong-destination-in-prose'),
                confidence: rawDiff ? 'high' : 'medium',
            };
        }
        if (row.rawPhysical === false && row.finalPhysical === true) {
            return {
                expectedInvariant: 'first-shot-footer-accuracy',
                observedDiff: `raw="${row.rawFooter?.segments?.at(-1) || ''}" repaired to "${row.finalFooter?.segments?.at(-1) || ''}"`,
                suspectedCause: 'narrator-footer-conflict',
                confidence: 'high',
            };
        }
    }
    return null;
}

/**
 * Scan saved JSONL rows into a compact, machine-readable failure index.
 * Preserves line numbers, suspected causes, confidence, and copy-paste replay commands.
 */
export function buildFailureIndex(rows, { defaultSeed = 42, defaultRetries = 1 } = {}) {
    let runSeed = defaultSeed;
    let runRetries = defaultRetries;
    const index = [];

    for (let i = 0; i < (rows || []).length; i++) {
        const row = rows[i];
        if (!row || typeof row !== 'object') continue;
        if (row.type === 'run-start' || row.type === 'configuration') {
            if (Number.isFinite(row.seed)) runSeed = row.seed;
            if (Number.isFinite(row.retries)) runRetries = row.retries;
            continue;
        }
        const details = inferFailureDetails(row);
        if (!details) continue;
        const scenario = row.scenario || row.variant || 'unknown';
        const effectiveSeed = Number.isFinite(row.seed) ? row.seed : runSeed + Math.max(0, (row.run || 1) - 1);
        index.push({
            scenario,
            run: row.run ?? null,
            turn: row.turn ?? null,
            evidenceLine: i + 1,
            expectedInvariant: details.expectedInvariant,
            observedDiff: details.observedDiff,
            suspectedCause: details.suspectedCause,
            confidence: details.confidence,
            replayCommand: replayCmd({ scenario, seed: effectiveSeed, retries: runRetries }),
        });
    }

    return index;
}

/**
 * Identify completed (scenario, run) keys in an existing evidence.jsonl so batches can resume safely.
 */
export function readCompletedRunKeys(rows) {
    const completed = new Set();
    for (const row of rows || []) {
        if (row?.type === 'campaign-end' && row.scenario && Number.isFinite(row.run)) {
            completed.add(`${row.scenario}#${row.run}`);
        }
    }
    return completed;
}

/**
 * Build strictly redacted input for the independent prose review pass.
 * Excludes <choices>, <think>, proposed Location footers, candidate labels, and Spatial Agent verdicts.
 */
export function buildProseReviewInput({ previousLabel = null, playerAction = '', narration = '' }) {
    const redaction = redactNarrationDetailed(narration);
    const cleanedNarration = redaction.text.replace(TOOL_BLOCK_RE, '').trim();
    const userPayload = [
        '## PRE-TURN LOCATION',
        previousLabel ? String(previousLabel).trim() : '(unknown)',
        '',
        '## PLAYER ACTION',
        String(playerAction || '').trim() || '(none)',
        '',
        '## COMPLETED NARRATION (choices, reasoning, and Location footer redacted)',
        cleanedNarration || '(empty)',
    ].join('\n');

    return {
        userPayload,
        redaction: redaction.stripped,
        narrationEmpty: cleanedNarration.length === 0,
    };
}

/**
 * Validate the independent prose reviewer JSON verdict.
 */
export function validateProseReviewVerdict(rawOutput, { narrationEmpty = false } = {}) {
    const text = String(rawOutput ?? '').trim();
    if (!text) return { ok: false, verdict: null, errors: ['Empty prose review response.'] };
    const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text);
    let parsed;
    try {
        parsed = JSON.parse(fenced ? fenced[1].trim() : text);
    } catch (err) {
        return { ok: false, verdict: null, errors: [`Invalid JSON in prose review: ${err.message}`] };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, verdict: null, errors: ['Prose review verdict must be a JSON object.'] };
    }

    const errors = [];
    if (typeof parsed.coherent !== 'boolean') errors.push('coherent must be a boolean.');
    if (typeof parsed.movementOccurred !== 'boolean') errors.push('movementOccurred must be a boolean.');
    const citedPassage = typeof parsed.citedPassage === 'string' ? parsed.citedPassage.trim() : '';
    if (!narrationEmpty && !citedPassage) errors.push('citedPassage must be a non-empty verbatim quote.');
    if (parsed.coherent === false && !(typeof parsed.contradiction === 'string' && parsed.contradiction.trim())) {
        errors.push('contradiction must explain why coherent=false.');
    }
    const reason = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
    if (!reason) errors.push('reason must be a non-empty string.');

    if (errors.length) return { ok: false, verdict: null, errors };
    return {
        ok: true,
        verdict: {
            coherent: parsed.coherent,
            movementOccurred: parsed.movementOccurred,
            destinationHint: typeof parsed.destinationHint === 'string' && parsed.destinationHint.trim()
                ? parsed.destinationHint.trim()
                : null,
            contradiction: typeof parsed.contradiction === 'string' && parsed.contradiction.trim()
                ? parsed.contradiction.trim()
                : null,
            citedPassage,
            reason,
        },
        errors: [],
    };
}

/**
 * Build a player-only prompt for the adaptive pilot.
 * Strips <think>, tool calls/payloads, and any internal metadata.
 */
export function buildPilotPrompt({ history = [], objective = 'Explore the Cathedral of Ash, overcome its sealed vault and inner threat, and return safely to Tristram.', maxHistoryMessages = 8 } = {}) {
    const recent = (Array.isArray(history) ? history : []).slice(-maxHistoryMessages);
    const lines = [
        '## OBJECTIVE',
        String(objective).trim(),
        '',
        '## VISIBLE HISTORY',
    ];
    for (const msg of recent) {
        const role = msg?.is_user ? 'Player' : 'Narrator';
        const cleaned = String(msg?.mes ?? '')
            .replace(THINK_BLOCK_RE, '')
            .replace(TOOL_BLOCK_RE, '')
            .trim();
        if (!cleaned) continue;
        lines.push(`**${role}:** ${cleaned}`);
        lines.push('');
    }
    lines.push('What do you do next?');
    return lines.join('\n').trim();
}

/**
 * Detect repeated no-progress loops in an adaptive pilot run.
 * Distinguishes stuck actions from legitimate progress or defeat.
 */
export function detectPilotLoop(actionHistory, locationHistory, { repeatWindow = 3 } = {}) {
    const actions = (actionHistory || []).map(normalizeAction).filter(Boolean);
    if (actions.length >= 2) {
        const last = actions.at(-1);
        const prev = actions.at(-2);
        if (last && last === prev) {
            return { stuck: true, reason: 'repeated-action', detail: `Repeated identical action: "${last}"` };
        }
    }
    if (actions.length >= repeatWindow) {
        const window = actions.slice(-repeatWindow);
        if (new Set(window).size === 1) {
            return { stuck: true, reason: 'repeated-action-window', detail: `Same action repeated ${repeatWindow} times.` };
        }
    }
    const locs = (locationHistory || []).map(l => String(l || '').trim()).filter(Boolean);
    if (locs.length >= repeatWindow + 1) {
        const tail = locs.slice(-(repeatWindow + 1));
        if (new Set(tail).size === 1 && actions.length >= repeatWindow) {
            const recentActions = actions.slice(-repeatWindow);
            if (new Set(recentActions).size < recentActions.length) {
                return { stuck: true, reason: 'stationary-repeat-loop', detail: `Stuck at "${tail[0]}" while repeating actions.` };
            }
        }
    }
    return { stuck: false, reason: null, detail: null };
}
