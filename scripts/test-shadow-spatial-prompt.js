import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
    buildCompactSpatialGraph,
    buildShadowJudgmentInput,
    compareShadowToFooter,
    summarizeShadowReplay,
    validateShadowVerdict,
} from '../src/multihog/shadow-spatial-judgment.js';
import { SHADOW_SPATIAL_JUDGE } from '../public/scripts/multihog/spatial-prompts.js';
import { captureGitProvenance, writeRunMeta } from './verify-spatial-evidence.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const EVIDENCE_ROOT = path.resolve(SCRIPT_DIR, '../docs/spatial-navigation-evidence');

export const DEFAULT_CORPORA = Object.freeze([
    'cathedral-completion-baseline-reload',
    'cathedral-completion-preview',
    'cathedral-completion-slice3',
    'cathedral-fissure-relay-baseline',
    'cathedral-fissure-relay-preview',
]);

const AUTHORITATIVE_TOOLS = new Set(['travel', 'start_combat', 'join_combat']);

function cloneMaps(mapsList) {
    const byId = new Map();
    for (const m of mapsList || []) {
        const id = m?.entryId || m?.id;
        if (id && m?.document) byId.set(id, structuredClone(m));
    }
    return byId;
}

function applyMapChanges(mapsById, mapChanges) {
    if (!mapChanges || typeof mapChanges !== 'object') return;
    for (const removed of mapChanges.removed || []) {
        const id = removed?.entryId || removed?.id;
        if (id) mapsById.delete(id);
    }
    for (const added of mapChanges.added || []) {
        const id = added?.entryId || added?.id;
        if (id && added?.document) mapsById.set(id, structuredClone(added));
    }
    for (const mod of mapChanges.modified || []) {
        const after = mod?.after;
        const id = after?.entryId || after?.id;
        if (id && after?.document) mapsById.set(id, structuredClone(after));
    }
}

function extractToolOutcomes(providerEvents) {
    const outcomes = [];
    for (const ev of providerEvents || []) {
        if (ev?.purpose !== 'narrator') continue;
        for (const call of ev.tools || []) {
            const name = call?.name || call?.function?.name || '';
            if (!AUTHORITATIVE_TOOLS.has(name)) continue;
            let args = call?.arguments ?? call?.function?.arguments ?? null;
            if (typeof args === 'string') {
                try { args = JSON.parse(args); } catch { /* leave string */ }
            }
            const entry = { tool: name };
            if (args && typeof args === 'object') entry.arguments = args;
            if (call?.result != null) entry.result = call.result;
            outcomes.push(entry);
        }
    }
    return outcomes;
}

/**
 * Load recorded turns from one saved evidence.jsonl corpus without mutating it.
 * Reconstructs each turn's pre-turn map snapshot by applying prior turns' mapChanges.
 */
export function loadEvidenceCorpusTurns(corpusNameOrPath) {
    const corpusDir = fs.existsSync(corpusNameOrPath)
        ? path.resolve(corpusNameOrPath)
        : path.join(EVIDENCE_ROOT, corpusNameOrPath);
    const corpusName = path.basename(corpusDir);
    const evidenceFile = path.join(corpusDir, 'evidence.jsonl');
    if (!fs.existsSync(evidenceFile)) {
        throw new Error(`Evidence file not found: ${evidenceFile}`);
    }

    const events = fs.readFileSync(evidenceFile, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map(line => JSON.parse(line));

    let revision = null;
    const campaigns = new Map();
    const providersByTurn = new Map();
    const turns = [];

    for (const ev of events) {
        if (ev.type === 'run-start' && ev.revision) {
            revision = ev.revision;
        } else if (ev.type === 'campaign-start') {
            const key = `${ev.scenario}#${ev.run}`;
            campaigns.set(key, {
                targets: ev.targets || {},
                mapsById: cloneMaps(ev.maps || []),
            });
        } else if (ev.type === 'provider') {
            const key = `${ev.scenario}#${ev.run}#${ev.turn}`;
            if (!providersByTurn.has(key)) providersByTurn.set(key, []);
            providersByTurn.get(key).push(ev);
        } else if (ev.type === 'turn') {
            const cKey = `${ev.scenario}#${ev.run}`;
            const camp = campaigns.get(cKey);
            if (!camp) continue;

            // Snapshot maps BEFORE applying this turn's mapChanges.
            const preTurnMaps = [...camp.mapsById.values()].map(m => structuredClone(m));
            const prevTarget = ev.previous ? camp.targets[ev.previous] : null;
            const previous = prevTarget
                ? { siteId: prevTarget.siteId, areaId: prevTarget.areaId, canonical: prevTarget.canonical }
                : null;
            const pKey = `${ev.scenario}#${ev.run}#${ev.turn}`;
            const turnProviders = providersByTurn.get(pKey) || [];
            const toolOutcomes = extractToolOutcomes(turnProviders);
            const reasoningContent = turnProviders
                .map(p => p.reasoning_content || p.reasoning || '')
                .filter(Boolean)
                .join('\n') || null;

            turns.push({
                corpus: corpusName,
                revision,
                scenario: ev.scenario,
                run: ev.run,
                turn: ev.turn,
                recoveryAttempt: ev.recoveryAttempt || 0,
                setting: ev.setting || null,
                previous,
                playerIntent: ev.action?.action || '',
                actionKind: ev.action?.kind || null,
                expected: ev.expected || null,
                footerOutcome: ev.outcome || null,
                footerResolved: ev.finalResolved || null,
                footerLocation: ev.finalFooter?.location || null,
                rawFooterLocation: ev.rawFooter?.location || null,
                narration: ev.narration || '',
                reasoningContent,
                toolOutcomes,
                preTurnMaps,
                narratorError: ev.failure || null,
            });

            applyMapChanges(camp.mapsById, ev.mapChanges);
        }
    }

    return turns;
}

function assertRedactionClean(userPayload) {
    const leaks = [];
    if (/<choices\b/i.test(userPayload)) leaks.push('choices-tag');
    if (/<think\b/i.test(userPayload)) leaks.push('think-tag');
    const narrationPart = userPayload.split('## COMPLETED NARRATION')[1] || '';
    if (/\(\s*Location\s*:/i.test(narrationPart)) leaks.push('location-footer');
    if (/\bLocation\s*:/im.test(narrationPart)) leaks.push('location-label');
    return leaks;
}

async function discoverModel(baseUrl) {
    const res = await fetch(`${baseUrl}/models`);
    if (!res.ok) throw new Error(`GET ${baseUrl}/models failed with HTTP ${res.status}`);
    const body = await res.json();
    const first = body?.data?.[0];
    if (!first?.id) throw new Error('No model returned by /v1/models');
    return { model: first.id, slots: Number(first.slots) || 1 };
}

async function callChatCompletion({ baseUrl, model, messages }) {
    const started = Date.now();
    // Intentionally omit max_tokens: spend local tokens freely per AGENTS.md.
    const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            messages,
            temperature: 0,
            stream: false,
        }),
    });
    const ms = Date.now() - started;
    if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
    }
    const data = await res.json();
    const choice = data?.choices?.[0];
    const message = choice?.message || {};
    const usage = data?.usage || {};
    return {
        content: typeof message.content === 'string' ? message.content : '',
        reasoningContent: typeof message.reasoning_content === 'string' ? message.reasoning_content : null,
        ms,
        usage: {
            promptTokens: Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : null,
            completionTokens: Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : null,
            reasoningTokens: Number.isFinite(usage.completion_tokens_details?.reasoning_tokens)
                ? usage.completion_tokens_details.reasoning_tokens
                : null,
        },
    };
}

function formatSummaryMarkdown(summary, meta, records) {
    const lines = [
        '# Shadow Spatial Judgment Replay Report',
        '',
        `- **Mode:** ${meta.dryRun ? 'dry-run' : 'live'}`,
        `- **Model:** ${meta.model || '(dry-run)'}`,
        `- **Corpora:** ${meta.corpora.join(', ')}`,
        `- **Turns evaluated:** ${summary.totalTurns}`,
        `- **First-shot valid:** ${summary.firstShotValid}/${summary.totalTurns}`,
        `- **Retry-recovered valid:** ${summary.recoveredValid}/${summary.totalTurns}`,
        `- **Failed validation:** ${summary.failedValidation}/${summary.totalTurns}`,
        '',
        '## Agreement & Disagreement Matrix',
        '',
        '| Reconciliation | Count |',
        '| --- | ---: |',
        `| Agree (mapped) | ${summary.reconciliation['agree-mapped']} |`,
        `| Conflict (hold) | ${summary.reconciliation['conflict-hold']} |`,
        `| Shadow abstain (unmapped / insufficient) | ${summary.reconciliation['shadow-abstain']} |`,
        `| Shadow invalid | ${summary.reconciliation['shadow-invalid']} |`,
        '',
        '## Verdict Counts',
        '',
        '| Verdict | Count |',
        '| --- | ---: |',
        `| \`stay\` | ${summary.verdictCounts.stay} |`,
        `| \`move\` | ${summary.verdictCounts.move} |`,
        `| \`unmapped\` | ${summary.verdictCounts.unmapped} |`,
        `| \`insufficient_evidence\` | ${summary.verdictCounts.insufficient_evidence} |`,
        '',
        '## Comparison vs. Scripted Expected',
        '',
        `- **Scored turns:** ${summary.scoredAgainstExpected}`,
        `- **Both right:** ${summary.bothRight}`,
        `- **Both wrong:** ${summary.bothWrong}`,
        `- **Wrong-footer catches:** ${summary.wrongFooterCatches}`,
        `- **Shadow regressions:** ${summary.shadowRegressions}`,
        `- **Multi-hop moves flagged:** ${summary.multiHopCount}`,
        '',
        '## Graph Size & Cost',
        '',
        `- **Mean graph size:** ${summary.meanGraphBytes} bytes (${summary.meanGraphAreas} areas)`,
        `- **Mean latency:** ${summary.meanLatencyMs} ms`,
        `- **Mean tokens (prompt / completion / reasoning):** ${summary.meanPromptTokens} / ${summary.meanCompletionTokens} / ${summary.meanReasoningTokens}`,
    ];

    const catches = records.filter(r => r.comparison?.wrongFooterCatch);
    if (catches.length) {
        lines.push('', '## Wrong-Footer Catches', '');
        for (const r of catches) {
            lines.push(`- \`${r.corpus}\` ${r.scenario} r${r.run} t${r.turn}: footer=(${r.footerResolved?.siteId}/${r.footerResolved?.areaId}) shadow=(${r.shadowResult?.verdict?.siteId}/${r.shadowResult?.verdict?.areaId}) expected=(${r.expected?.siteId}/${r.expected?.areaId})`);
        }
    }

    const regressions = records.filter(r => r.comparison?.shadowRegression);
    if (regressions.length) {
        lines.push('', '## Shadow Regressions', '');
        for (const r of regressions) {
            lines.push(`- \`${r.corpus}\` ${r.scenario} r${r.run} t${r.turn}: footer=(${r.footerResolved?.siteId}/${r.footerResolved?.areaId}) shadow=(${r.shadowResult?.verdict?.siteId}/${r.shadowResult?.verdict?.areaId}) expected=(${r.expected?.siteId}/${r.expected?.areaId})`);
        }
    }

    return lines.join('\n') + '\n';
}

async function main() {
    const { values: options } = parseArgs({
        options: {
            'base-url': { type: 'string', default: 'http://127.0.0.1:8080/v1' },
            model: { type: 'string' },
            corpus: { type: 'string', multiple: true },
            case: { type: 'string', multiple: true },
            retries: { type: 'string', default: '1' },
            limit: { type: 'string' },
            output: { type: 'string' },
            'dry-run': { type: 'boolean' },
            save: { type: 'boolean' },
            cot: { type: 'boolean' },
            force: { type: 'boolean' },
        },
    });
    const runStartedMs = Date.now();
    const runStartedAt = new Date(runStartedMs).toISOString();
    const provenance = captureGitProvenance();

    const baseUrl = options['base-url'].replace(/\/+$/, '');
    const retries = Number(options.retries);
    if (!Number.isSafeInteger(retries) || retries < 0) throw new Error('Invalid --retries');
    const limit = options.limit ? Number(options.limit) : null;
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('Invalid --limit');
    const dryRun = Boolean(options['dry-run']);
    const corpora = (options.corpus || []).map(s => s.trim()).filter(Boolean);
    const activeCorpora = corpora.length ? corpora : DEFAULT_CORPORA;
    const filters = (options.case || []).map(s => s.trim()).filter(Boolean);

    const allTurns = [];
    for (const corpus of activeCorpora) {
        const turns = loadEvidenceCorpusTurns(corpus);
        for (const t of turns) {
            if (!filters.length || filters.includes(t.corpus) || filters.includes(t.scenario)) {
                allTurns.push(t);
            }
        }
    }
    const selectedTurns = limit ? allTurns.slice(0, limit) : allTurns;
    if (!selectedTurns.length) {
        throw new Error(`No turns matched filters: ${filters.join(', ') || '(none)'}`);
    }

    let model = options.model || null;
    let slots = 1;
    if (!dryRun && !model) {
        const discovered = await discoverModel(baseUrl);
        model = discovered.model;
        slots = discovered.slots;
        console.log(`Auto-discovered model: ${model} (slots: ${slots})`);
    }

    let outputDir = null;
    let logFile = null;
    if (options.output) {
        outputDir = path.resolve(path.basename(options.output) === options.output ? EVIDENCE_ROOT : '.', options.output);
        fs.mkdirSync(outputDir, { recursive: true });
        logFile = path.join(outputDir, 'shadow-evidence.jsonl');
        if (fs.existsSync(logFile) && !options.force) {
            throw new Error(`Refusing to overwrite existing evidence directory without --force: ${outputDir}`);
        }
        fs.writeFileSync(logFile, '');
    }

    const records = [];
    let redactionFailures = 0;

    for (const turn of selectedTurns) {
        const graph = buildCompactSpatialGraph(turn.preTurnMaps);
        const built = buildShadowJudgmentInput({
            graph,
            previous: turn.previous,
            playerIntent: turn.playerIntent,
            toolOutcomes: turn.toolOutcomes,
            narration: turn.narration,
            reasoningContent: turn.reasoningContent,
        });

        const leaks = assertRedactionClean(built.userPayload);
        if (leaks.length) {
            redactionFailures++;
            console.error(`REDACTION LEAK in ${turn.corpus} ${turn.scenario} r${turn.run} t${turn.turn}: ${leaks.join(', ')}`);
        }

        if (dryRun) {
            const record = {
                corpus: turn.corpus,
                scenario: turn.scenario,
                run: turn.run,
                turn: turn.turn,
                graphStats: graph.stats,
                redaction: built.redaction,
                redactionLeaks: leaks,
                firstShotOk: false,
                shadowResult: null,
                comparison: {
                    reconciliation: 'shadow-invalid',
                    footerMatchesExpected: null,
                    shadowMatchesExpected: null,
                    wrongFooterCatch: false,
                    shadowRegression: false,
                    bothRight: false,
                    bothWrong: false,
                    multiHop: false,
                },
                expected: turn.expected,
                footerResolved: turn.footerResolved,
                ms: null,
                usage: null,
            };
            records.push(record);
            if (logFile) {
                fs.appendFileSync(logFile, JSON.stringify(options.save ? { ...record, userPayload: built.userPayload } : record) + '\n');
            }
            continue;
        }

        // Sequential execution (respects single-slot local servers).
        const messages = [
            { role: 'system', content: SHADOW_SPATIAL_JUDGE },
            { role: 'user', content: built.userPayload },
        ];

        let attempts = 0;
        let firstShotOk = false;
        let attempt1Error = null;
        let attempt1Raw = null;
        let shadowResult = null;
        let totalMs = 0;
        let lastUsage = null;
        let lastReasoning = null;
        let lastRaw = '';

        while (attempts <= retries) {
            attempts++;
            const response = await callChatCompletion({ baseUrl, model, messages });
            totalMs += response.ms;
            lastUsage = response.usage;
            lastReasoning = response.reasoningContent;
            lastRaw = response.content;
            if (options.cot && lastReasoning) {
                console.log(`[CoT ${turn.corpus} ${turn.scenario} r${turn.run} t${turn.turn} attempt ${attempts}]\n${lastReasoning}\n`);
            }

            shadowResult = validateShadowVerdict(response.content, graph, { previous: turn.previous });
            if (attempts === 1) {
                firstShotOk = shadowResult.ok;
                if (!shadowResult.ok) {
                    attempt1Error = shadowResult.errors.join('; ');
                    attempt1Raw = response.content;
                }
            }
            if (shadowResult.ok) break;
            messages.push({ role: 'assistant', content: response.content });
            messages.push({
                role: 'user',
                content: `Your previous JSON verdict was rejected:\n- ${shadowResult.errors.join('\n- ')}\nReturn ONLY a corrected raw JSON object matching the required schema.`,
            });
        }

        const comparison = compareShadowToFooter({
            expected: turn.expected,
            footerResolved: turn.footerResolved,
            shadowResult,
            footerOutcome: turn.footerOutcome,
        });

        const record = {
            corpus: turn.corpus,
            scenario: turn.scenario,
            run: turn.run,
            turn: turn.turn,
            attempts,
            firstShotOk,
            attempt1Error,
            attempt1Raw: options.save ? attempt1Raw : undefined,
            graphStats: graph.stats,
            redaction: built.redaction,
            redactionLeaks: leaks,
            expected: turn.expected,
            footerOutcome: turn.footerOutcome,
            footerResolved: turn.footerResolved,
            shadowResult,
            comparison,
            ms: totalMs,
            usage: lastUsage,
            reasoningContent: options.save ? lastReasoning : undefined,
            rawContent: options.save ? lastRaw : undefined,
            userPayload: options.save ? built.userPayload : undefined,
        };
        records.push(record);
        if (logFile) fs.appendFileSync(logFile, JSON.stringify(record) + '\n');

        const statusTag = comparison.wrongFooterCatch
            ? 'CATCH'
            : comparison.shadowRegression
                ? 'REGRESS'
                : shadowResult.ok
                    ? comparison.reconciliation
                    : 'INVALID';
        console.log(`[${statusTag}] ${turn.corpus} ${turn.scenario} r${turn.run} t${turn.turn} firstShot=${firstShotOk} attempts=${attempts} ms=${totalMs}${attempt1Error ? ` err1="${attempt1Error}"` : ''}`);
    }

    const summary = summarizeShadowReplay(records);
    const meta = {
        dryRun,
        model,
        corpora: [...new Set(selectedTurns.map(t => t.corpus))],
    };
    const report = formatSummaryMarkdown(summary, meta, records);
    if (outputDir) {
        fs.writeFileSync(path.join(outputDir, 'report.md'), report);
        if (options.save && !dryRun) {
            const args = [
                'node scripts/test-shadow-spatial-prompt.js',
                ...activeCorpora.map(c => `--corpus ${c}`),
                ...filters.map(c => `--case ${c}`),
                `--retries ${retries}`,
                ...(model ? [`--model "${model}"`] : []),
                '--save',
                `--output ${path.basename(outputDir)}`,
            ];
            writeRunMeta(outputDir, {
                id: path.basename(outputDir),
                kind: 'shadow-replay',
                startedAt: runStartedAt,
                wallTimeSeconds: Math.round((Date.now() - runStartedMs) / 1000),
                exitCode: redactionFailures > 0 ? 1 : 0,
                revision: provenance.revision,
                dirty: provenance.dirty,
                diffSha256: provenance.diffSha256,
                dirtyPaths: provenance.dirtyPaths,
                model,
                settings: { slots, context: null, reasoningEffort: null, uncapped: true },
                seeds: null,
                runs: 1,
                retries,
                providerCalls: records.reduce((sum, r) => sum + (r.attempts || 0), 0),
                turns: records.length,
                cases: [...new Set(selectedTurns.map(t => t.corpus))],
                reproduce: args.join(' '),
                summary: {
                    firstShotValid: `${summary.firstShotValid}/${summary.total}`,
                    agreeMapped: `${summary.agreeMapped}/${summary.total}`,
                    conflicts: summary.conflicts,
                    abstentions: summary.abstentions,
                    wrongFooterCatches: summary.wrongFooterCatches,
                    shadowRegressions: summary.shadowRegressions,
                    meanLatencyMs: summary.meanLatencyMs,
                },
                verdict: 'inconclusive',
            });
        }
    }

    if (dryRun) {
        console.log(`Dry run complete: ${records.length} turns across ${meta.corpora.length} corpora.`);
        console.log(`System prompt bytes: ${Buffer.byteLength(SHADOW_SPATIAL_JUDGE, 'utf8')}`);
        console.log(`Mean compact graph: ${summary.meanGraphBytes} bytes, ${summary.meanGraphAreas} areas`);
        console.log(`Redaction leaks: ${redactionFailures}`);
        if (redactionFailures > 0) process.exitCode = 1;
    } else {
        console.log('\n' + report);
    }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    main().catch(err => {
        console.error(err);
        process.exit(1);
    });
}
