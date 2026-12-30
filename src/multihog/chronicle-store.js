import crypto from 'node:crypto';
import { GAMEPLAY_GLOBAL_PROMPT_DEFAULTS } from '../../public/scripts/multihog/gameplay-prompts.js';
import {
    buildChronicleRequestBatches,
    CHRONICLE_FORMAT_VERSION,
    CHRONICLE_PROMPT_VERSION,
    computeEvidenceRevision,
    normalizeActivityEventIds,
} from './chronicle-context.js';
import { MultihogRevisionConflictError, MultihogStateError } from './errors.js';
import { readHistoryBlob } from './tracker-history.js';
import { isSelectedVariantForChat } from './variant-effects.js';

const MAX_ACCOUNTS_PER_OWNER = 200;
const MAX_BYTES_PER_OWNER = 4 * 1024 * 1024;
const MAX_BYTES_PER_USER = 16 * 1024 * 1024;
const json = value => JSON.stringify(value ?? null);
const parse = (value, fallback = null) => {
    try { return JSON.parse(value); } catch { return fallback; }
};
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function computeRowChecksum(payloadJson, metadataJson) {
    return hash(`${payloadJson}\n${metadataJson}`);
}

function formatAccountRow(row) {
    const payload = parse(row.payload_json, { places: [], cues: [], routineEventIds: [], refMap: {}, omittedGroups: [] });
    const metadata = parse(row.metadata_json, {});
    return {
        id: row.id,
        ownerKind: row.owner_kind,
        ownerId: row.owner_id,
        scopeId: row.scope_id,
        variantId: row.variant_id || '',
        audience: row.audience,
        tickId: row.tick_id,
        jobId: row.job_id,
        historyId: row.history_id || null,
        evidenceRevision: row.evidence_revision,
        selectionKey: row.selection_key,
        isComplete: Boolean(row.is_complete),
        revision: Number(row.revision),
        payload,
        metadata,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
    };
}

/** Resolve the authoritative chronological timeline for either a campaign or an independent world. */
export function resolveOwnerTimeline(database, repository, { ownerKind, ownerId, expectedScopeId = '' }) {
    if (ownerKind === 'campaign') {
        if (!database.prepare('SELECT 1 FROM chats WHERE id = ? AND deleted_at IS NULL').get(ownerId)) {
            throw new MultihogStateError('Load a world before reading its Chronicle.', 'CHAT_NOT_FOUND', 404);
        }
        const scopeId = String(repository.getComponent('campaign', ownerId, 'campaign-config').value.lorebookScopeId || ownerId);
        if (expectedScopeId && expectedScopeId !== scopeId) {
            throw new MultihogStateError('The active campaign scope changed.', 'CHRONICLE_SCOPE_CONFLICT', 409);
        }
        const rows = database.prepare(`SELECT h.id AS h_id, h.compressed_payload, h.raw_bytes, h.checksum, h.undone AS h_undone,
                j.id AS job_id, j.output_json, j.run_id, j.completed_at
            FROM multihog_generation_jobs j
            LEFT JOIN multihog_evolution_history h ON j.chat_id = h.chat_id AND h.id = coalesce(
                json_extract(j.output_json, '$.activity.historyId'), json_extract(j.output_json, '$.evolutionHistoryId'), j.id)
            WHERE j.chat_id = ? AND j.kind = 'map-evolution' AND j.status = 'succeeded'
              AND coalesce(h.undone, 0) = 0 AND coalesce(json_extract(j.output_json, '$.activity.undone'), 0) = 0
              AND (json_extract(j.output_json, '$.activity.scopeId') = ? OR
                  (h.id IS NOT NULL AND json_type(j.output_json, '$.activity') IS NULL))
            ORDER BY j.completed_at DESC, j.rowid DESC LIMIT 100`).all(ownerId, scopeId).reverse();
        const ticks = [];
        let prunedHistory = false;
        for (const row of rows) {
            const output = parse(row.output_json, {});
            const data = row.h_id && row.h_id === row.job_id
                ? readHistoryBlob(row.compressed_payload, row.raw_bytes, row.checksum)
                : null;
            if (data && data.scopeId !== scopeId) continue;
            const variantId = String(output.activity?.variantId || data?.variantId || '');
            if (variantId && !isSelectedVariantForChat(database, variantId, ownerId)) continue;
            const activity = output.activity || null;
            if (!activity) {
                if (!output.skipped) prunedHistory = true;
                continue;
            }
            const historyId = activity.historyId || output.evolutionHistoryId || row.h_id || null;
            ticks.push({
                tickId: row.job_id,
                jobId: row.job_id,
                historyId,
                variantId,
                timeLabel: output.timeLabel || activity.endLabel || '',
                activity: { ...activity, events: normalizeActivityEventIds(row.job_id, activity) },
                evidenceRevision: computeEvidenceRevision(activity),
            });
        }
        const totalSucceeded = Number(database.prepare(`SELECT count(*) AS count FROM multihog_generation_jobs
            WHERE chat_id = ? AND kind = 'map-evolution' AND status = 'succeeded'`).get(ownerId)?.count || 0);
        if (totalSucceeded > 100) prunedHistory = true;
        return { ownerKind, ownerId, scopeId, ticks, prunedHistory };
    }

    if (ownerKind === 'world') {
        const world = database.prepare('SELECT id, revision FROM multihog_world_simulations WHERE id = ?').get(ownerId);
        if (!world) {
            throw new MultihogStateError('Independent world simulation not found.', 'WORLD_SIMULATION_NOT_FOUND', 404);
        }
        const config = repository.getStoredComponent('campaign', ownerId, 'campaign-config');
        const scopeId = String(config?.value?.lorebookScopeId || ownerId);
        if (expectedScopeId && expectedScopeId !== scopeId) {
            throw new MultihogStateError('The active world scope changed.', 'CHRONICLE_SCOPE_CONFLICT', 409);
        }
        const rows = database.prepare(`SELECT r.id AS run_id, r.prompt_snapshot_json, r.created_at,
                j.id AS job_id, j.output_json, j.completed_at
            FROM multihog_world_generation_runs r
            JOIN multihog_world_generation_jobs j ON j.run_id = r.id
            WHERE r.world_id = ? AND r.status = 'finalized' AND j.status = 'succeeded'
            ORDER BY r.created_at DESC, r.rowid DESC LIMIT 100`).all(ownerId).reverse();
        const ticks = [];
        let prunedHistory = false;
        for (const row of rows) {
            const output = parse(row.output_json, {});
            if (!output?.activity) {
                if (!output?.skipped) prunedHistory = true;
                continue;
            }
            const prompt = parse(row.prompt_snapshot_json, {});
            const timeLabel = prompt?.manualEvolution?.timeAdvance?.timeLabel || output.timeLabel || output.activity.endLabel || '';
            ticks.push({
                tickId: row.run_id,
                jobId: row.job_id,
                historyId: null,
                variantId: '',
                timeLabel,
                activity: { ...output.activity, events: normalizeActivityEventIds(row.job_id, output.activity) },
                evidenceRevision: computeEvidenceRevision(output.activity),
            });
        }
        const prunedCount = Number(database.prepare(`SELECT count(*) AS count FROM multihog_world_generation_jobs
            WHERE world_id = ? AND status = 'succeeded' AND json_type(output_json, '$.activity') IS NULL`).get(ownerId)?.count || 0);
        if (prunedCount > 0) prunedHistory = true;
        return { ownerKind, ownerId, scopeId, ticks, prunedHistory };
    }

    throw new MultihogStateError('Unsupported Chronicle owner kind.', 'INVALID_STUDIO_INTENT', 400);
}

/** Check whether a saved account and all its dependent historical inputs remain valid. */
export function isAccountEligibleForTimeline(database, row, tickMap, activeScopeId) {
    if (!row || row.scope_id !== activeScopeId) return false;
    if (computeRowChecksum(row.payload_json, row.metadata_json) !== row.checksum) return false;
    const tick = tickMap.get(row.tick_id);
    if (!tick) return false;
    if ((tick.variantId || '') !== (row.variant_id || '')) return false;
    if (tick.evidenceRevision !== row.evidence_revision) return false;

    const metadata = parse(row.metadata_json, {});
    const deps = Array.isArray(metadata?.historicalInputs?.priorTicks) ? metadata.historicalInputs.priorTicks : [];
    for (const dep of deps) {
        if (!dep?.tickId || !dep?.evidenceRevision) continue;
        const current = tickMap.get(dep.tickId);
        if (current) {
            if (current.evidenceRevision !== dep.evidenceRevision) return false;
            continue;
        }
        // Check if the dependency was explicitly undone, belongs to an unselected variant, or failed/discarded.
        if (row.owner_kind === 'campaign') {
            const job = database.prepare(`SELECT j.status, j.output_json, h.undone AS h_undone
                FROM multihog_generation_jobs j
                LEFT JOIN multihog_evolution_history h ON j.chat_id = h.chat_id AND h.id = coalesce(
                    json_extract(j.output_json, '$.activity.historyId'), json_extract(j.output_json, '$.evolutionHistoryId'), j.id)
                WHERE j.id = ? AND j.chat_id = ?`).get(dep.tickId, row.owner_id);
            if (!job) continue; // Aged out completely; do not break newer ticks.
            if (job.status !== 'succeeded') return false;
            if (Number(job.h_undone || 0) === 1) return false;
            const output = parse(job.output_json, {});
            if (Number(output?.activity?.undone || 0) === 1) return false;
            const depVariant = output?.activity?.variantId || '';
            if (depVariant && !isSelectedVariantForChat(database, depVariant, row.owner_id)) return false;
        } else {
            const run = database.prepare('SELECT status FROM multihog_world_generation_runs WHERE id = ? AND world_id = ?')
                .get(dep.tickId, row.owner_id);
            if (!run) continue;
            if (run.status !== 'finalized') return false;
        }
    }
    return true;
}

/** Batch-read eligible saved Chronicle accounts for timeline hydration (complete first, then filtered). */
export function readChronicleAccountsForTicks(database, { ownerKind, ownerId, scopeId, audience = 'author', ticks }) {
    const result = new Map();
    if (!ticks?.length) return result;
    const tickMap = new Map(ticks.map(tick => [tick.tickId, tick]));
    const rows = database.prepare(`SELECT * FROM multihog_chronicle_accounts
        WHERE owner_kind = ? AND owner_id = ? AND scope_id = ? AND audience = ?
        ORDER BY is_complete DESC, updated_at DESC, rowid DESC`).all(ownerKind, ownerId, scopeId, audience);
    for (const row of rows) {
        if (!isAccountEligibleForTimeline(database, row, tickMap, scopeId)) continue;
        const list = result.get(row.tick_id) || [];
        list.push(formatAccountRow(row));
        result.set(row.tick_id, list);
    }
    return result;
}

/** Resolve target tick, reuse existing saved account or deduplicate in-flight run, or build budgeted request. */
export function prepareChronicleUtilityRun(database, repository, { intent, profile, values, scope, chatId }) {
    const target = intent.target;
    const ownerKind = target.ownerKind;
    const ownerId = target.ownerId;
    if (ownerKind === 'campaign' && (scope !== 'campaign' || chatId !== ownerId)) {
        throw new MultihogStateError('Campaign Chronicle requests must match the active chat.', 'INVALID_STUDIO_INTENT', 400);
    }
    if (ownerKind === 'world' && scope !== 'global') {
        throw new MultihogStateError('Independent world Chronicle requests must use global scope.', 'INVALID_STUDIO_INTENT', 400);
    }
    const audience = target.audience || 'author';
    if (audience !== 'author') {
        throw new MultihogStateError('Only author Chronicle accounts are currently supported.', 'INVALID_STUDIO_INTENT', 400);
    }

    const timeline = resolveOwnerTimeline(database, repository, {
        ownerKind,
        ownerId,
        expectedScopeId: target.scopeId || '',
    });
    const targetIndex = timeline.ticks.findIndex(tick => tick.tickId === target.tickId);
    if (targetIndex < 0) {
        throw new MultihogStateError('The requested simulation tick is unavailable or was undone.', 'CHRONICLE_TICK_NOT_FOUND', 404);
    }
    const tick = timeline.ticks[targetIndex];
    if (target.jobId && target.jobId !== tick.jobId) {
        throw new MultihogStateError('The requested simulation job does not match the tick.', 'CHRONICLE_TICK_NOT_FOUND', 404);
    }

    const siteId = typeof target.siteId === 'string' ? target.siteId.trim() : '';
    const selectionKey = siteId ? `site:${siteId}` : '';
    const regenerate = target.regenerate === true;
    const tickMap = new Map(timeline.ticks.map(item => [item.tickId, item]));

    // Check existing accounts for reuse or regeneration revision check.
    const existingRows = database.prepare(`SELECT * FROM multihog_chronicle_accounts
        WHERE owner_kind = ? AND owner_id = ? AND scope_id = ? AND variant_id = ?
          AND audience = ? AND tick_id = ? AND evidence_revision = ?
        ORDER BY is_complete DESC`).all(
        ownerKind, ownerId, timeline.scopeId, tick.variantId || '', audience, tick.tickId, tick.evidenceRevision,
    );
    const exactRow = existingRows.find(row => row.selection_key === selectionKey) || null;
    const completeRow = existingRows.find(row => row.selection_key === '') || null;

    if (!regenerate) {
        const reusable = (completeRow && isAccountEligibleForTimeline(database, completeRow, tickMap, timeline.scopeId))
            ? completeRow
            : (exactRow && isAccountEligibleForTimeline(database, exactRow, tickMap, timeline.scopeId)) ? exactRow : null;
        if (reusable) {
            return { reused: true, account: formatAccountRow(reusable) };
        }
    } else {
        const expected = target.expectedAccountRevision ?? 0;
        const actual = exactRow ? Number(exactRow.revision) : 0;
        if (expected !== actual) {
            throw new MultihogRevisionConflictError(expected, actual, 'The saved Chronicle account changed before regeneration.');
        }
    }

    // Deduplicate concurrent in-flight runs.
    const activeRuns = database.prepare(`SELECT id, status, policy_json FROM multihog_utility_runs
        WHERE caller_id = 'map-studio' AND status IN ('queued', 'running', 'waiting_retry')
        ORDER BY created_at DESC`).all();
    for (const active of activeRuns) {
        const policy = parse(active.policy_json, {});
        const meta = policy?.chronicle;
        if (!meta) continue;
        if (meta.ownerKind === ownerKind && meta.ownerId === ownerId && meta.scopeId === timeline.scopeId
            && (meta.variantId || '') === (tick.variantId || '') && meta.audience === audience
            && meta.tickId === tick.tickId && meta.evidenceRevision === tick.evidenceRevision
            && Boolean(meta.regenerate) === regenerate
            && (meta.selectionKey === '' || meta.selectionKey === selectionKey)) {
            if (!regenerate || (meta.selectionKey === selectionKey && Number(meta.expectedAccountRevision || 0) === Number(target.expectedAccountRevision ?? 0))) {
                return { deduplicated: true, runId: active.id, status: active.status };
            }
        }
    }

    // Load eligible saved accounts strictly for ticks before targetIndex.
    const savedAccountsByTickId = readChronicleAccountsForTicks(database, {
        ownerKind,
        ownerId,
        scopeId: timeline.scopeId,
        audience,
        ticks: timeline.ticks.slice(0, targetIndex),
    });

    const systemPrompt = values?.chronicleSystemPrompt?.trim() || GAMEPLAY_GLOBAL_PROMPT_DEFAULTS.chronicleSystemPrompt;
    const built = buildChronicleRequestBatches({
        systemPrompt,
        profile,
        ticks: timeline.ticks,
        targetIndex,
        siteId,
        savedAccountsByTickId,
        prunedHistory: timeline.prunedHistory,
        inputTokenBudget: target.inputTokenBudget,
    });

    const chroniclePolicy = {
        ownerKind,
        ownerId,
        scopeId: timeline.scopeId,
        variantId: tick.variantId || '',
        audience,
        tickId: tick.tickId,
        jobId: tick.jobId,
        historyId: tick.historyId || null,
        evidenceRevision: tick.evidenceRevision,
        selectionKey,
        isComplete: selectionKey === '',
        regenerate,
        expectedAccountRevision: regenerate ? Number(target.expectedAccountRevision ?? 0) : 0,
        promptVersion: CHRONICLE_PROMPT_VERSION,
        promptChecksum: hash(systemPrompt),
        formatVersion: CHRONICLE_FORMAT_VERSION,
        profileId: profile.id,
        profileRevision: Number(profile.revision),
        model: built.metadata.model,
        tokenizer: built.metadata.tokenizer,
        tokenizerMargin: built.metadata.tokenizerMargin,
        inputTokenBudget: built.metadata.inputTokenBudget,
        effectiveInputBudget: built.metadata.effectiveInputBudget,
        measuredInputTokens: built.metadata.measuredInputTokens,
        measuredInputBytes: built.metadata.measuredInputBytes,
        splitRequestCount: built.metadata.splitRequestCount,
        historicalInputs: built.metadata.historicalInputs,
        omittedGroups: built.omittedGroups,
        batches: built.batches.map((batch, index) => ({
            placeMap: batch.placeMap,
            requestPlaces: batch.requestPlaces,
            ...(index > 0 ? { userContent: batch.userContent } : {}),
        })),
    };

    return {
        reused: false,
        deduplicated: false,
        messages: built.batches[0].messages,
        tools: [],
        policy: {
            macroExpansion: 'literal',
            outputCleanup: 'none',
            providerStreaming: true,
            resultContract: 'chronicle-v1',
            chronicle: chroniclePolicy,
        },
    };
}

/** Commit a validated Chronicle account inside the utility completion transaction. */
export function publishChronicleAccount(database, repository, { run, chroniclePolicy, payload, now }) {
    let timeline;
    try {
        timeline = resolveOwnerTimeline(database, repository, {
            ownerKind: chroniclePolicy.ownerKind,
            ownerId: chroniclePolicy.ownerId,
            expectedScopeId: chroniclePolicy.scopeId,
        });
    } catch (error) {
        return { error: { code: 'CHRONICLE_STALE_EVIDENCE', message: error.message || 'The Chronicle target is no longer valid.' } };
    }
    const tick = timeline.ticks.find(item => item.tickId === chroniclePolicy.tickId);
    if (!tick || (tick.variantId || '') !== (chroniclePolicy.variantId || '') || tick.evidenceRevision !== chroniclePolicy.evidenceRevision) {
        return { error: { code: 'CHRONICLE_STALE_EVIDENCE', message: 'The tick changed or was undone while the Chronicle was being written.' } };
    }

    const tickMap = new Map(timeline.ticks.map(item => [item.tickId, item]));
    const deps = Array.isArray(chroniclePolicy.historicalInputs?.priorTicks) ? chroniclePolicy.historicalInputs.priorTicks : [];
    for (const dep of deps) {
        const depTick = tickMap.get(dep.tickId);
        if (depTick && depTick.evidenceRevision !== dep.evidenceRevision) {
            return { error: { code: 'CHRONICLE_STALE_EVIDENCE', message: 'Earlier context changed while the Chronicle was being written.' } };
        }
        if (!depTick) {
            if (chroniclePolicy.ownerKind === 'campaign') {
                const job = database.prepare(`SELECT j.status, h.undone AS h_undone, j.output_json
                    FROM multihog_generation_jobs j
                    LEFT JOIN multihog_evolution_history h ON j.chat_id = h.chat_id AND h.id = coalesce(
                        json_extract(j.output_json, '$.activity.historyId'), json_extract(j.output_json, '$.evolutionHistoryId'), j.id)
                    WHERE j.id = ? AND j.chat_id = ?`).get(dep.tickId, chroniclePolicy.ownerId);
                if (job) {
                    if (job.status !== 'succeeded' || Number(job.h_undone || 0) === 1
                        || Number(parse(job.output_json, {})?.activity?.undone || 0) === 1) {
                        return { error: { code: 'CHRONICLE_STALE_EVIDENCE', message: 'Earlier context was undone while the Chronicle was being written.' } };
                    }
                    const depVariant = parse(job.output_json, {})?.activity?.variantId || '';
                    if (depVariant && !isSelectedVariantForChat(database, depVariant, chroniclePolicy.ownerId)) {
                        return { error: { code: 'CHRONICLE_STALE_EVIDENCE', message: 'Earlier context belongs to a different variant.' } };
                    }
                }
            }
        }
    }

    const existing = database.prepare(`SELECT * FROM multihog_chronicle_accounts
        WHERE owner_kind = ? AND owner_id = ? AND scope_id = ? AND variant_id = ?
          AND audience = ? AND tick_id = ? AND evidence_revision = ? AND selection_key = ?`).get(
        chroniclePolicy.ownerKind,
        chroniclePolicy.ownerId,
        chroniclePolicy.scopeId,
        chroniclePolicy.variantId || '',
        chroniclePolicy.audience,
        chroniclePolicy.tickId,
        chroniclePolicy.evidenceRevision,
        chroniclePolicy.selectionKey,
    );

    if (chroniclePolicy.regenerate) {
        const actual = existing ? Number(existing.revision) : 0;
        if (actual !== Number(chroniclePolicy.expectedAccountRevision ?? 0)) {
            return { error: { code: 'CHRONICLE_REVISION_CONFLICT', message: 'The saved Chronicle account changed before regeneration finished.' } };
        }
    } else if (existing) {
        return { account: formatAccountRow(existing) };
    }

    const metadata = {
        formatVersion: chroniclePolicy.formatVersion,
        promptVersion: chroniclePolicy.promptVersion,
        promptChecksum: chroniclePolicy.promptChecksum,
        sourceRevision: chroniclePolicy.evidenceRevision,
        model: chroniclePolicy.model,
        profileId: chroniclePolicy.profileId,
        profileRevision: chroniclePolicy.profileRevision,
        utilityRunId: run.id,
        inputTokenBudget: chroniclePolicy.inputTokenBudget,
        effectiveInputBudget: chroniclePolicy.effectiveInputBudget,
        tokenizer: chroniclePolicy.tokenizer,
        tokenizerMargin: chroniclePolicy.tokenizerMargin,
        measuredInputTokens: chroniclePolicy.measuredInputTokens,
        measuredInputBytes: chroniclePolicy.measuredInputBytes,
        splitRequestCount: chroniclePolicy.splitRequestCount,
        historicalInputs: chroniclePolicy.historicalInputs,
        coverage: {
            isComplete: Boolean(chroniclePolicy.isComplete),
            omittedGroups: payload.omittedGroups || [],
            gaps: chroniclePolicy.historicalInputs?.gaps || [],
        },
    };
    const payloadJson = json(payload);
    const metadataJson = json(metadata);
    const rowChecksum = computeRowChecksum(payloadJson, metadataJson);
    const rawBytes = Buffer.byteLength(payloadJson, 'utf8') + Buffer.byteLength(metadataJson, 'utf8');

    let accountId;
    if (existing) {
        accountId = existing.id;
        database.prepare(`UPDATE multihog_chronicle_accounts
            SET revision = revision + 1, payload_json = ?, metadata_json = ?, checksum = ?, raw_bytes = ?, updated_at = ?
            WHERE id = ? AND revision = ?`).run(payloadJson, metadataJson, rowChecksum, rawBytes, now, existing.id, existing.revision);
    } else {
        accountId = crypto.randomUUID();
        database.prepare(`INSERT INTO multihog_chronicle_accounts(
            id, owner_kind, owner_id, chat_id, world_id, scope_id, variant_id, audience,
            tick_id, job_id, history_id, evidence_revision, selection_key, is_complete,
            revision, payload_json, metadata_json, checksum, raw_bytes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`).run(
            accountId,
            chroniclePolicy.ownerKind,
            chroniclePolicy.ownerId,
            chroniclePolicy.ownerKind === 'campaign' ? chroniclePolicy.ownerId : null,
            chroniclePolicy.ownerKind === 'world' ? chroniclePolicy.ownerId : null,
            chroniclePolicy.scopeId,
            chroniclePolicy.variantId || '',
            chroniclePolicy.audience,
            chroniclePolicy.tickId,
            chroniclePolicy.jobId,
            chroniclePolicy.historyId || null,
            chroniclePolicy.evidenceRevision,
            chroniclePolicy.selectionKey,
            chroniclePolicy.isComplete ? 1 : 0,
            payloadJson,
            metadataJson,
            rowChecksum,
            rawBytes,
            now,
            now,
        );
    }

    pruneChronicleAccountsWithinTransaction(database, {
        ownerKind: chroniclePolicy.ownerKind,
        ownerId: chroniclePolicy.ownerId,
        preserveId: accountId,
    });

    const saved = database.prepare('SELECT * FROM multihog_chronicle_accounts WHERE id = ?').get(accountId);
    return { account: formatAccountRow(saved) };
}

/** Enforce count and byte bounds per owner and per user. */
export function pruneChronicleAccountsWithinTransaction(database, { ownerKind, ownerId, preserveId = '' }) {
    // 1. Per-owner count cap.
    database.prepare(`DELETE FROM multihog_chronicle_accounts
        WHERE owner_kind = ? AND owner_id = ? AND id != ? AND id NOT IN (
            SELECT id FROM multihog_chronicle_accounts
            WHERE owner_kind = ? AND owner_id = ?
            ORDER BY updated_at DESC, rowid DESC LIMIT ?
        )`).run(ownerKind, ownerId, preserveId, ownerKind, ownerId, MAX_ACCOUNTS_PER_OWNER);

    // 2. Per-owner byte cap.
    let ownerBytes = Number(database.prepare(`SELECT coalesce(sum(raw_bytes), 0) AS bytes
        FROM multihog_chronicle_accounts WHERE owner_kind = ? AND owner_id = ?`).get(ownerKind, ownerId)?.bytes || 0);
    if (ownerBytes > MAX_BYTES_PER_OWNER) {
        for (const row of database.prepare(`SELECT id, raw_bytes FROM multihog_chronicle_accounts
            WHERE owner_kind = ? AND owner_id = ? AND id != ?
            ORDER BY updated_at ASC, rowid ASC`).all(ownerKind, ownerId, preserveId)) {
            if (ownerBytes <= MAX_BYTES_PER_OWNER) break;
            database.prepare('DELETE FROM multihog_chronicle_accounts WHERE id = ?').run(row.id);
            ownerBytes -= Number(row.raw_bytes);
        }
    }

    // 3. Per-user byte cap.
    let totalBytes = Number(database.prepare(`SELECT coalesce(sum(raw_bytes), 0) AS bytes
        FROM multihog_chronicle_accounts`).get()?.bytes || 0);
    if (totalBytes > MAX_BYTES_PER_USER) {
        for (const row of database.prepare(`SELECT id, raw_bytes FROM multihog_chronicle_accounts
            WHERE id != ? ORDER BY updated_at ASC, rowid ASC`).all(preserveId)) {
            if (totalBytes <= MAX_BYTES_PER_USER) break;
            database.prepare('DELETE FROM multihog_chronicle_accounts WHERE id = ?').run(row.id);
            totalBytes -= Number(row.raw_bytes);
        }
    }
}

export function deleteChronicleAccountsForOwner(database, ownerKind, ownerId) {
    database.prepare('DELETE FROM multihog_chronicle_accounts WHERE owner_kind = ? AND owner_id = ?')
        .run(ownerKind, ownerId);
}

export function pruneChronicleAccountsForJobs(database, ownerKind, ownerId, jobIds) {
    if (!jobIds?.length) return;
    const stmt = database.prepare(`DELETE FROM multihog_chronicle_accounts
        WHERE owner_kind = ? AND owner_id = ? AND job_id = ?`);
    for (const jobId of jobIds) stmt.run(ownerKind, ownerId, jobId);
}

export function deleteChronicleAccountsForHistories(database, chatId, historyIds) {
    if (!historyIds?.length) return;
    const discardedTickIds = new Set();
    const findRows = database.prepare(`SELECT id, tick_id FROM multihog_chronicle_accounts
        WHERE owner_kind = 'campaign' AND owner_id = ? AND history_id = ?`);
    const delStmt = database.prepare('DELETE FROM multihog_chronicle_accounts WHERE id = ?');
    for (const historyId of historyIds) {
        for (const row of findRows.all(chatId, historyId)) {
            discardedTickIds.add(row.tick_id);
            delStmt.run(row.id);
        }
        // Also collect job IDs matching historyId even if no direct account existed on that tick.
        for (const job of database.prepare(`SELECT id FROM multihog_generation_jobs
            WHERE chat_id = ? AND kind = 'map-evolution'
              AND (json_extract(output_json, '$.activity.historyId') = ? OR json_extract(output_json, '$.evolutionHistoryId') = ? OR id = ?)`)
            .all(chatId, historyId, historyId, historyId)) {
            discardedTickIds.add(job.id);
        }
    }
    if (!discardedTickIds.size) return;
    for (const row of database.prepare(`SELECT id, metadata_json FROM multihog_chronicle_accounts
        WHERE owner_kind = 'campaign' AND owner_id = ?`).all(chatId)) {
        const deps = parse(row.metadata_json, {})?.historicalInputs?.priorTicks || [];
        if (deps.some(dep => discardedTickIds.has(dep?.tickId))) {
            delStmt.run(row.id);
        }
    }
}
