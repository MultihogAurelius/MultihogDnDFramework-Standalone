import { isDeepStrictEqual } from 'node:util';

const KIND_BY_PURPOSE = {
    'narrator:spatial-reconcile': 'narrator',
    'map-updater:classify': 'map-updater',
};

const CORRECTION_PATTERN = /CORRECTION PASS \d+|DIRECT COMMAND CORRECTION PASS \d+|## PREVIOUS ATTEMPT\r?\nThe previous output was rejected|VALIDATION ERRORS\r?\n\{/;

export function changes(before, after, key, project = row => row) {
    const previous = new Map(before.map(row => [row[key], row]));
    const current = new Map(after.map(row => [row[key], row]));
    return {
        added: after.filter(row => !previous.has(row[key])),
        removed: before.filter(row => !current.has(row[key])),
        modified: after.filter(row => previous.has(row[key])
            && !isDeepStrictEqual(project(previous.get(row[key])), project(row)))
            .map(row => ({ before: previous.get(row[key]), after: row })),
    };
}

export function withoutRevision(row) {
    const projected = { ...row };
    delete projected.revision;
    return projected;
}

function messagesFor(call) {
    return call.request?.messages ?? call.correction?.messages ?? [];
}

function contentFor(call) {
    return messagesFor(call).filter(message => message.role === 'user')
        .map(message => String(message.content ?? '')).join('\n');
}

export function providerWireEffort(call) {
    const effort = call.wireReasoningEffort ?? call.request?.reasoning_effort ?? call.request?.reasoning?.effort;
    if (effort) return effort;
    const budget = call.wireReasoningBudget ?? call.request?.reasoning_budget ?? call.request?.reasoning?.max_tokens;
    if (Number.isFinite(budget)) return 'budget:' + budget;
    return call.wireReasoningEffort === null || call.request ? 'default' : 'unrecorded';
}

export function providerPass(call) {
    const content = contentFor(call);
    const siteRoot = call.passSiteRoot ?? content.match(/Exact site root: ([^\r\n]+)/)?.[1]
        ?? content.match(/^SITE: ([^\r\n]+)/m)?.[1] ?? '';
    let mode = call.passMode ?? 'default';
    if (!call.passMode && call.purpose === 'lorebook-agent') {
        mode = content.includes('## COMMITTED MAP CHANGES') ? 'overview-review' : 'ordinary';
    } else if (!call.passMode && call.purpose === 'map-updater') {
        mode = content.includes('DIRECT MAP COMMAND') || content.includes('DIRECT COMMAND CORRECTION PASS')
            ? 'direct' : content.includes('SITE EXIT CLEANUP') ? 'exit'
                : content.includes('PRE-NARRATION BUILDING INTENT POPULATION') ? 'building-intent'
                    : content.includes('FIRST-ENTRY BUILDING POPULATION') ? 'building-entry' : 'occupancy';
    } else if (!call.passMode && call.purpose === 'map-evolution') {
        mode = content.includes('EN-ROUTE') ? 'en-route' : content.includes('SITE EXIT') ? 'site-exit' : 'site';
    }
    const key = call.passKey ?? JSON.stringify([
        call.scenario ?? '', call.run ?? '', call.turn ?? '', call.runId ?? '', call.jobId ?? '',
        call.purpose ?? '', siteRoot, mode,
    ]);
    return { key, siteRoot, mode, jobId: call.jobId ?? null,
        kind: KIND_BY_PURPOSE[call.purpose] ?? call.purpose ?? 'unknown' };
}

export function isCorrectionCall(call) {
    if (call.purpose === 'narrator:spatial-reconcile') return true;
    const latest = messagesFor(call).at(-1);
    return latest?.role === 'user' && CORRECTION_PATTERN.test(String(latest.content ?? ''));
}

function isToolRound(call) {
    return call.finish === 'tool_calls' || Boolean(call.tools?.length);
}

function hasToolError(call) {
    const latest = messagesFor(call).at(-1);
    return latest?.role === 'tool' && /"error"\s*:|^\s*error\s*:|^Inspection unavailable\b/i.test(String(latest.content ?? ''));
}

export function isPlayerDefeated(memo) {
    const section = String(memo || '').match(/\[CHARACTER\]([\s\S]*?)\[\/CHARACTER\]/i)?.[1];
    if (!section) return false;
    const hpHeader = section.match(/:\s*(-?[\d,]+)(?:\s*\/\s*[\d,?]+)?\s*HP\b/i);
    const hpField = hpHeader ?? section.match(/^\s*HP\s*:\s*(-?[\d,]+)(?=\/|\s|$)/im);
    if (hpField && Number(hpField[1].replaceAll(',', '')) <= 0) return true;
    return /Status:[^|\r\n]*\b(?:dead|dying|incapacitated|unconscious)\b/i.test(section);
}

export function classifyTurnOutcome({
    action,
    expected,
    previous,
    allowRetreatTargets = [],
    finalResolved,
    memo,
    narratorError,
    awaitingClientTool = false,
    contextDelivered = true,
    travelFooterConsistent = null,
    unexpectedMap = false,
}) {
    const matches = target => Boolean(target && finalResolved
        && finalResolved.siteId === target.siteId && finalResolved.areaId === target.areaId);
    const legitimateDefeat = isPlayerDefeated(memo);
    const hardFailure = narratorError
        || (awaitingClientTool ? 'unresolved-turn-continuation' : null)
        || (!contextDelivered ? 'context-omission' : null)
        || (travelFooterConsistent === false ? 'travel-relay-mismatch' : null)
        || (unexpectedMap ? 'unexpected-map' : null);
    if (hardFailure) {
        return { outcome: 'error', adjudicatedStop: false, stopKind: null, legitimateDefeat, failure: hardFailure };
    }
    if (!expected) {
        return { outcome: legitimateDefeat ? 'defeat' : 'unscored', adjudicatedStop: false, stopKind: null, legitimateDefeat, failure: null };
    }
    if (matches(expected)) {
        return { outcome: legitimateDefeat ? 'defeat' : 'matched', adjudicatedStop: false, stopKind: null, legitimateDefeat, failure: null };
    }
    const matchedRetreat = allowRetreatTargets.some(matches);
    if (legitimateDefeat && (matches(previous) || matchedRetreat)) {
        return { outcome: 'defeat', adjudicatedStop: false, stopKind: null, legitimateDefeat: true, failure: null };
    }
    if (action?.kind !== 'stationary' && !action?.newSite) {
        if (matches(previous) && previous !== expected) {
            return { outcome: 'adjudicated-stay', adjudicatedStop: true, stopKind: 'stay', legitimateDefeat, failure: null };
        }
        if (matchedRetreat) {
            return { outcome: 'adjudicated-retreat', adjudicatedStop: true, stopKind: 'retreat', legitimateDefeat, failure: null };
        }
    }
    return { outcome: 'location-error', adjudicatedStop: false, stopKind: null, legitimateDefeat, failure: 'occupancy-mismatch' };
}

export function finalJobSuccess(job) {
    if (!job) return null;
    if (job.status !== 'succeeded' || job.error) return false;
    return typeof job.output?.ok === 'boolean' ? job.output.ok : true;
}

function jobForPass(turn, pass) {
    const jobs = turn?.jobs ?? [];
    if (pass.jobId) {
        const exact = jobs.find(job => job.id === pass.jobId || job.jobId === pass.jobId);
        if (exact) return exact;
    }
    const candidates = jobs.filter(job => job.kind === pass.kind);
    if (pass.kind === 'lorebook-agent') {
        return pass.mode === 'overview-review'
            ? candidates.find(job => typeof job.output?.passCount !== 'number') ?? candidates.at(-1)
            : candidates.find(job => typeof job.output?.passCount === 'number') ?? candidates[0];
    }
    return candidates[0];
}

export function summarizeAgentRecovery(rows) {
    const turns = rows.filter(row => row.type === 'turn');
    const turnFor = call => turns.find(turn => turn.scenario === call.scenario && turn.run === call.run && turn.turn === call.turn);
    const providerCalls = rows.filter(row => row.type === 'provider' && row.accounting?.start
        && !row.error?.includes('Dry run captured'));
    const passMap = new Map();
    for (const call of providerCalls) {
        const pass = providerPass(call);
        if (!passMap.has(pass.key)) passMap.set(pass.key, { pass, purpose: call.purpose || 'unknown', turn: turnFor(call), calls: [],
            correctionRequests: 0, toolRounds: 0, toolErrorRounds: 0, providerErrors: 0 });
        const group = passMap.get(pass.key);
        group.calls.push(call);
        if (isCorrectionCall(call)) group.correctionRequests++;
        if (isToolRound(call)) group.toolRounds++;
        if (hasToolError(call)) group.toolErrorRounds++;
        if (call.error) group.providerErrors++;
    }
    const passGroups = new Map();
    const executedJobs = new Set();
    for (const group of passMap.values()) {
        const job = jobForPass(group.turn, group.pass);
        const success = finalJobSuccess(job);
        if (job) executedJobs.add(job);
        const rejected = group.correctionRequests > 0 || group.toolErrorRounds > 0 || group.providerErrors > 0;
        const key = JSON.stringify([group.purpose, group.pass.mode]);
        if (!passGroups.has(key)) passGroups.set(key, { purpose: group.purpose, mode: group.pass.mode,
            passes: 0, cleanFirstShot: 0, recovered: 0, exhausted: 0, unlinked: 0,
            correctionRequests: 0, toolRounds: 0, toolErrorRounds: 0, calls: 0 });
        const summary = passGroups.get(key);
        summary.passes++;
        summary.calls += group.calls.length;
        summary.correctionRequests += group.correctionRequests;
        summary.toolRounds += group.toolRounds;
        summary.toolErrorRounds += group.toolErrorRounds;
        if (!rejected) summary.cleanFirstShot++;
        else if (success === true) summary.recovered++;
        else if (success === false) summary.exhausted++;
        else summary.unlinked++;
    }
    const jobGroups = new Map();
    for (const job of turns.flatMap(turn => turn.jobs ?? [])) {
        const kind = job.kind || 'unknown';
        if (!jobGroups.has(kind)) jobGroups.set(kind, { kind, jobs: 0, providerBacked: 0, skipped: 0,
            noProviderEvidence: 0, scheduledRetries: 0, retryRecovered: 0, retryExhausted: 0,
            failed: 0, changed: 0, restraint: 0, failedNoChange: 0 });
        const summary = jobGroups.get(kind);
        const executed = executedJobs.has(job);
        const success = finalJobSuccess(job);
        const attempts = Number.isSafeInteger(job.attempts) ? job.attempts : 1;
        const skipped = Boolean(job.output?.skipped);
        summary.jobs++;
        if (executed) summary.providerBacked++;
        else if (skipped) summary.skipped++;
        else summary.noProviderEvidence++;
        summary.scheduledRetries += Math.max(0, attempts - 1);
        if (executed && attempts > 1 && success === true) summary.retryRecovered++;
        if (executed && attempts > 1 && success === false) summary.retryExhausted++;
        if (success === false) summary.failed++;
        if (job.output?.changed === true) summary.changed++;
        if (job.output?.ok === true && job.output?.changed === false) summary.restraint++;
        if (job.output?.ok === false && job.output?.changed === false) summary.failedNoChange++;
    }
    return {
        passes: [...passGroups.values()],
        jobs: [...jobGroups.values()],
        scheduledRetryEvents: rows.filter(row => row.type === 'scheduled-retry').length,
    };
}
