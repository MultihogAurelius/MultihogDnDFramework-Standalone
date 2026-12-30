import { readHistoryBlob } from './tracker-history.js';
import { MultihogStateError } from './errors.js';
import { computeEvidenceRevision } from './chronicle-context.js';
import { readChronicleAccountsForTicks } from './chronicle-store.js';
import { legacySimulationActivity } from './simulation-activity.js';
import { isSelectedVariantForChat } from './variant-effects.js';
import { resolveAssetEffectiveArea } from '../../public/scripts/extensions/multihog/dungeon-reality.js';

export function simulationBranches(repository, chatId) {
    const db = repository.database;
    const current = db.prepare(`SELECT owner_id, json_extract(metadata_json, '$.simulation_source.chatId') AS source
        FROM chats WHERE id = ? AND deleted_at IS NULL`).get(chatId);
    if (!current) throw new MultihogStateError('Load a world before comparing branches.', 'CHAT_NOT_FOUND', 404);
    const source = current.source || chatId;
    return db.prepare(`SELECT id, display_name AS name FROM chats WHERE owner_id = ? AND id <> ? AND deleted_at IS NULL
        AND (id = ? OR json_extract(metadata_json, '$.simulation_source.chatId') = ?)
        ORDER BY updated_at DESC LIMIT 50`).all(current.owner_id, chatId, source, source);
}

function changesForSite({ id, before, after }, arrivals, journeys) {
    const changes = [];
    const site = after.document?.site || before.document?.site || id;
    for (const key of ['areas', 'assets']) {
        const prior = new Map((before.document?.[key] || []).map(row => [row.id, row]));
        const current = new Map((after.document?.[key] || []).map(row => [row.id, row]));
        for (const subject of new Set([...prior.keys(), ...current.keys()])) {
            const from = prior.get(subject), to = current.get(subject);
            const fields = [...new Set([...Object.keys(from || {}), ...Object.keys(to || {})])]
                .filter(field => JSON.stringify(from?.[field]) !== JSON.stringify(to?.[field]));
            if (!fields.length) continue;
            const row = to || from;
            let kind = !from ? 'Added' : !to ? 'Removed' : 'Changed';
            if (key === 'assets') {
                const arrival = arrivals.find(item => item.toSiteId === id && (item.localCarrierId === subject || item.localCargoIds?.includes(subject)));
                const departure = journeys.find(item => item.fromSiteId === id && item.entityId === (to?.entity_id || from?.entity_id));
                if (arrival) kind = 'Arrived';
                else if (departure) kind = 'Departed';
                else if (to?.state === 'DEAD' && from && from.state !== 'DEAD') kind = 'Died';
                else if (from && to && fields.includes('location')) kind = 'Moved';
                else if (from && to && fields.includes('count')) kind = 'Count changed';
            } else if (fields.includes('connections') && from && to) kind = 'Routes changed';
            const rooms = key === 'areas' ? [subject] : [...new Set([
                from && resolveAssetEffectiveArea(before.document, from)?.id,
                to && resolveAssetEffectiveArea(after.document, to)?.id,
            ].filter(Boolean))];
            changes.push({ siteId: id, site, kind, subject, name: row.name, fields, rooms,
                before: from || null, after: to || null });
        }
    }
    return changes;
}

/** Read the bounded, checksum-verified transaction history. Never use rejected model text as evidence. */
export function simulationTimeline(repository, chatId) {
    const db = repository.database;
    if (!db.prepare('SELECT 1 FROM chats WHERE id = ? AND deleted_at IS NULL').get(chatId)) {
        throw new MultihogStateError('Load a world before reading its timeline.', 'CHAT_NOT_FOUND', 404);
    }
    const scope = repository.getComponent('campaign', chatId, 'campaign-config').value.lorebookScopeId || chatId;
    const history = db.prepare(`SELECT h.*, j.id AS job_id, j.output_json, j.run_id, j.attempt_count, j.created_at AS started, j.completed_at AS ended,
        w.status AS report_status, w.output_json AS report_output, w.completed_at AS reported
        FROM multihog_generation_jobs j
        LEFT JOIN multihog_evolution_history h ON j.chat_id = h.chat_id AND h.id = coalesce(
            json_extract(j.output_json, '$.activity.historyId'), json_extract(j.output_json, '$.evolutionHistoryId'), j.id)
        LEFT JOIN multihog_generation_jobs w ON w.run_id = j.run_id AND w.kind = 'world-progression'
        WHERE j.chat_id = ? AND j.kind = 'map-evolution' AND j.status = 'succeeded'
        AND coalesce(h.undone, 0) = 0 AND coalesce(json_extract(j.output_json, '$.activity.undone'), 0) = 0
        AND (json_extract(j.output_json, '$.activity.scopeId') = ? OR
            (h.id IS NOT NULL AND json_type(j.output_json, '$.activity') IS NULL))
        ORDER BY j.completed_at DESC, j.rowid DESC LIMIT 50`).all(chatId, scope).reverse();
    const committed = history.flatMap(row => {
        const output = JSON.parse(row.output_json || '{}');
        const data = row.id && row.id === row.job_id ? readHistoryBlob(row.compressed_payload, row.raw_bytes, row.checksum) : null;
        if (data && data.scopeId !== scope) return [];
        const variant = output.activity?.variantId || data?.variantId;
        if (variant && !isSelectedVariantForChat(db, variant, chatId)) return [];
        const { sites = [], arrivals = [], encounters = [], timeLabel } = output;
        const transit = data?.components.find(item => item.path === 'mapEvolutionJourneys');
        const previous = new Map((transit?.before.value || []).map(item => [item.id, item]));
        const journeys = (transit?.after.value || []).filter(item => !previous.has(item.id));
        const changes = (data?.maps || []).flatMap(site => changesForSite(site, arrivals, journeys));
        for (const item of transit?.after.value || []) {
            const from = previous.get(item.id);
            if (JSON.stringify(from) === JSON.stringify(item)) continue;
            changes.push({ siteId: item.fromSiteId, site: item.fromSiteId, subject: item.id, name: item.payload?.carrier?.name || from?.payload?.carrier?.name || item.entityId,
                kind: 'Journey', rooms: [], fields: ['status', 'arrivesAtLabel'], before: from || null, after: item });
        }
        const report = JSON.parse(row.report_output || 'null');
        const reportId = report?.created?.find(item => item.id?.startsWith('WORLD:'))?.id;
        const regional = reportId && db.prepare(`SELECT e.content FROM entries e JOIN scope_books s ON s.lorebook_id = e.lorebook_id
            WHERE s.scope_id = ? AND e.public_id = ? AND e.category = 'WORLD'`).get(scope, reportId)?.content;
        return [{ id: row.job_id, jobId: row.job_id, scopeId: scope, variantId: variant || '',
            evidenceRevision: output.activity ? computeEvidenceRevision(output.activity) : '',
            startedAt: row.started, timeLabel: timeLabel || 'Time not recorded',
            elapsedMs: (row.reported || row.ended) - row.started, attempts: row.attempt_count, sites, arrivals, encounters,
            activity: output.activity || legacySimulationActivity(output), skipped: output.skipped,
            reportStatus: row.report_status, regional, changes: changes.map((change, index) => ({ ...change, id: `${row.job_id}/${index + 1}` })) }];
    });
    const chroniclesByTick = readChronicleAccountsForTicks(db, {
        ownerKind: 'campaign',
        ownerId: chatId,
        scopeId: scope,
        audience: 'author',
        ticks: committed.map(tick => ({ tickId: tick.id, variantId: tick.variantId, evidenceRevision: tick.evidenceRevision })),
    });
    const hydratedCommitted = committed.map(tick => ({
        ...tick,
        chronicles: chroniclesByTick.get(tick.id) || [],
    }));
    const failed = db.prepare(`SELECT j.id, j.error_json, j.status, j.attempt_count, j.created_at, j.completed_at,
        json_extract(r.prompt_snapshot_json, '$.manualEvolution.timeAdvance.timeLabel') AS time_label
        FROM multihog_generation_jobs j JOIN multihog_generation_runs r ON r.id = j.run_id
        WHERE j.chat_id = ? AND j.kind = 'map-evolution' AND j.status IN ('failed', 'aborted', 'skipped')
        AND json_extract(r.prompt_snapshot_json, '$.manualEvolution.simulation') IS NOT NULL
        AND json_extract(r.prompt_snapshot_json, '$.manualEvolution.scopeId') = ?
        ORDER BY j.created_at DESC LIMIT 50`).all(chatId, scope).map(row => {
        const error = JSON.parse(row.error_json || 'null');
        return { id: row.id, startedAt: row.created_at, timeLabel: row.time_label || 'Time not committed',
            status: row.status, attempts: row.attempt_count, elapsedMs: row.completed_at - row.created_at,
            error: error && { code: error.code, message: error.message }, changes: [] };
    });
    return [...hydratedCommitted, ...failed].sort((a, b) => a.startedAt - b.startedAt);
}
