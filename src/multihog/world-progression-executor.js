import { normalizeCalendarDates } from '../../public/scripts/multihog/calendar-date.js';
import { withWorldInstructions } from './world-instructions.js';
import { generationSettings } from './generation-settings.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { getJobGenerationRun } from './derived-rebuild.js';
import { composeWorldProgressionSystemPrompt } from '../../public/scripts/extensions/multihog/world-progression-prompt.js';
import { extractCurrentTimeStr, parseInWorldTime } from '../../public/scripts/extensions/multihog/memo-processor.js';
import { formatInWorldTime } from '../../public/scripts/multihog/time-format.js';
import { buildWorldProgressionLocationDossiers, selectWorldProgressionLocations, stampLocationAdvancement } from '../../public/scripts/extensions/multihog/world-progression-lib.js';
import { normalizeDungeonLabel } from '../../public/scripts/extensions/multihog/dungeon-reality.js';
import { resolveCommittedLocation } from './spatial-occupancy-store.js';
import { readWorldDriftSettings } from '../../public/scripts/multihog/world-drift-config.js';
import { extractWorldDriftFallbacks, rollWorldDrift } from './world-drift.js';
import { MultihogStateError } from './errors.js';
import { resolveGenerationSecrets, resolveProviderEndpoint } from './provider-dispatch.js';
import { generationProfileFor } from './generation-profile-selection.js';
import { isWorldReportEntry } from '../../public/scripts/extensions/multihog/src/state/lore-entry-role.js';
import { lorebookVisibleContent } from './lorebook-agent-context.js';
import { consolidatedWorldScope, prepareWorldConsolidation, rawWorldReports } from './world-consolidation.js';
import { requestWorldText } from './world-model-request.js';
import { executeWorldSource } from './world-source.js';
import { executeWorldSkeleton } from './world-skeleton.js';

export const WORLD_PROGRESSION_JOB_KINDS = Object.freeze(['world-progression', 'world-progression-recheck']);
export const WORLD_PROGRESSION_LEASE_MS = 3 * 60 * 1000;

function settingsFor(repository, run) {
    return generationSettings(repository, run, [
        MULTIHOG_COMPONENTS.TRACKER,
        MULTIHOG_COMPONENTS.SCHEDULER,
        MULTIHOG_COMPONENTS.MAP,
    ]);
}

function currentTime(settings) {
    const block = String(settings.currentMemo || '').match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i)?.[1] || '';
    return extractCurrentTimeStr(block);
}

function complete(repository, job, output, componentWrites = []) {
    return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, output, componentWrites });
}

function watermarkWrite(scheduler, periodLabel, selectedLocations) {
    const nextDue = scheduler.value.worldProgressionNextDueAtMinutes;
    const completedAt = parseInWorldTime(periodLabel);
    return {
        component: MULTIHOG_COMPONENTS.SCHEDULER, expectedRevision: scheduler.revision,
        operations: [
            { type: 'set', path: 'worldProgressionLastFiredPeriodLabel', value: periodLabel },
            { type: 'set', path: 'worldProgressionLastFiredAtMinutes', value: parseInWorldTime(periodLabel) },
            ...(Number.isSafeInteger(nextDue) && nextDue >= 0 && completedAt >= nextDue
                ? [{ type: 'set', path: 'worldProgressionNextDueAtMinutes', value: -1 }] : []),
            { type: 'set', path: 'worldProgressionLocationLastAdvanced', value:
                stampLocationAdvancement(scheduler.value.worldProgressionLocationLastAdvanced, selectedLocations, periodLabel) },
        ],
    };
}

function locationContext(lore, catalog, settings, sites) {
    const rows = catalog.filter(row => !isWorldReportEntry(row));
    const entriesById = new Map(lore.readEntries(rows.map(row => row.id)).map(row => [row.id, row]));
    const books = Object.create(null);
    for (const row of rows) {
        const read = entriesById.get(row.id);
        const entry = read?.entry;
        if (!entry) continue;
        // Book titles are display labels; row metadata determines the role.
        books[row.book] ??= { entries: {} };
        const fields = read.fields?.filter(field => !['Host Site', 'Host Brief'].includes(field.key));
        books[row.book].entries[row.id] = { ...entry, comment: row.path || entry.comment, content: lorebookVisibleContent(entry.content, fields),
            extensions: { ...entry.extensions, rpgCategory: row.category } };
    }
    return buildWorldProgressionLocationDossiers(books, { exclusionList: settings.worldProgressionExclusionList, sites });
}

function recentNarrative(messages, lookback) {
    const count = Math.max(0, Number(lookback) || 0);
    if (!count) return '';
    return messages.filter(message => !message.is_user && !message.is_system && String(message.mes || '').trim())
        .slice(-count)
        .map(message => lorebookVisibleContent(String(message.mes)
            .replace(/<details[^>]*>[\s\S]*?<\/details>/gi, '').replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi, '')))
        .filter(Boolean).join('\n\n');
}

/** Generate one due location-centric macro report and persist it as WORLD lore. */
export async function executeWorldProgressionJob({ repository, chats, lore, job, provider, directories, readSecret }) {
    const run = getJobGenerationRun(repository, job);
    const manual = run.mode === 'manual' ? run.promptSnapshot?.manualWorld : null;
    const consolidating = manual?.mode === 'consolidate';
    if (run.mode === 'manual' && !manual) throw new MultihogStateError(
        'The manual World Progression intent is missing.', 'MANUAL_WORLD_PLAN_REQUIRED', 409);
    if (['source', 'skeleton'].includes(manual?.mode)) {
        const profile = generationProfileFor(run, 'world-progression');
        resolveProviderEndpoint(profile);
        const secrets = resolveGenerationSecrets(directories, profile.secretRefs, { readSecret });
        return manual.mode === 'source' ? executeWorldSource({ repository, job, run, provider, profile, secrets })
            : executeWorldSkeleton({ repository, lore, job, run, provider, profile, secrets });
    }
    const settings = settingsFor(repository, run);
    const scheduler = repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.SCHEDULER);
    if (!manual && (!settings.worldProgressionEnabled || settings.routerEnabled === false)) {
        return complete(repository, job, { changed: false, skipped: 'disabled' });
    }
    const time = currentTime(settings);
    const nowMinutes = parseInWorldTime(time);
    if (manual && !consolidating && repository.getComponent('campaign', run.chatId, MULTIHOG_COMPONENTS.TRACKER).revision !== manual.trackerRevision) {
        throw new MultihogStateError('The State Memo changed after the world report was queued.', 'REVISION_CONFLICT', 409);
    }
    if (!consolidating && (!time || !Number.isFinite(nowMinutes))) {
        return complete(repository, job, { changed: false, skipped: 'time-unavailable' });
    }
    const lastLabel = String(settings.worldProgressionLastFiredPeriodLabel || '').trim();
    const nextDue = settings.worldProgressionNextDueAtMinutes;
    const overridden = Number.isSafeInteger(nextDue) && nextDue >= 0;
    if (!manual && overridden && nowMinutes < nextDue) return complete(repository, job, { changed: false, skipped: 'not_due' });
    if (!manual && !overridden && !lastLabel) {
        return complete(repository, job, { changed: false, skipped: 'baseline' },
            [watermarkWrite(scheduler, formatInWorldTime(nowMinutes, { ...settings, allowDayZero: true }), [])]);
    }
    const lastMinutes = parseInWorldTime(lastLabel);
    const interval = Math.max(1, Number(settings.worldProgressionIntervalHours) || 24) * 60;
    if (!manual && !overridden && (!Number.isFinite(lastMinutes) || nowMinutes - lastMinutes < interval)) {
        return complete(repository, job, { changed: false, skipped: 'not_due' });
    }
    if (!lore) throw new MultihogStateError('Lorebook repository is unavailable.', 'LOREBOOK_REPOSITORY_UNAVAILABLE', 503);
    const generationProfile = generationProfileFor(run, 'world-progression');
    resolveProviderEndpoint(generationProfile);
    const secrets = resolveGenerationSecrets(directories, generationProfile.secretRefs, { readSecret });
    const scopeId = String(settings.lorebookScopeId || run.chatId);
    const scope = lore.getScopeState(scopeId);
    const scopeBooks = lore.listScopeBooks(scopeId);
    if (scopeBooks.length > 64) throw new MultihogStateError('World Progression scope exceeds the inspected-book limit.',
        'WORLD_PROGRESSION_CONTEXT_TOO_LARGE', 413);
    const expectedBookRevisions = Object.fromEntries(scopeBooks.map(name => [name, lore.getBookRevision(name)]));
    const expectedScopeBookIds = repository.database.prepare('SELECT lorebook_id FROM scope_books WHERE scope_id = ? ORDER BY lorebook_id')
        .all(scopeId).map(row => Number(row.lorebook_id));
    const componentChecks = [MULTIHOG_COMPONENTS.TRACKER, MULTIHOG_COMPONENTS.SCHEDULER, MULTIHOG_COMPONENTS.MAP,
        MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG].map(component => ({ component,
        expectedRevision: repository.getComponent('campaign', run.chatId, component).revision }));
    const catalog = lore.catalog({ scopeId });
    const reports = lore.readEntries(catalog.filter(isWorldReportEntry).map(row => row.id));
    const consolidationArgs = { rows: reports, repository, scopeId, provider, job, run, profile: generationProfile, secrets };
    if (consolidating) {
        if (manual.scopeId !== scopeId || manual.scopeRevision !== scope.revision
            || JSON.stringify(manual.bookIds) !== JSON.stringify(expectedScopeBookIds)
            || Object.entries(manual.bookRevisions).some(([name, revision]) => expectedBookRevisions[name] !== revision)) {
            throw new MultihogStateError('World reports changed after consolidation was queued.', 'REVISION_CONFLICT', 409);
        }
        const prepared = await prepareWorldConsolidation({ ...consolidationArgs, ids: manual.ids });
        return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken, componentChecks,
            loreWrite: { expectedScopeRevision: scope.revision, expectedBookRevisions, operations: prepared.operations,
                scopeState: consolidatedWorldScope(scope.value, prepared.affectedIds, prepared.survivorId) },
            loreChecks: { expectedScopeRevision: scope.revision, expectedBookRevisions, expectedScopeBookIds }, loreRepository: lore,
            output: { ok: true, mode: 'consolidate', periodLabel: prepared.periodLabel, count: prepared.count,
                affectedIds: prepared.affectedIds, survivorId: prepared.survivorId } });
    }
    const sites = lore.listMaps({ scopeId });
    const messages = chats.getChat(run.chatId).messages || [];
    const context = locationContext(lore, catalog, settings, sites);
    let drift = run.jobs.find(row => row.id === job.id)?.payload?.worldDrift;
    const selected = drift ? drift.locations.map(name => context.dossiers.find(row => row.name === name))
        : selectWorldProgressionLocations(context.dossiers, {
            count: settings.worldProgressionLocationsPerReport,
            lastAdvanced: settings.worldProgressionLocationLastAdvanced,
            randomize: settings.worldProgressionLocationRandomize !== false,
            sites,
            currentLocation: resolveCommittedLocation(repository.database, { chatId: run.chatId, scopeId }).locationText,
        });
    if (drift && (drift.nowMinutes !== nowMinutes || selected.some(row => !row))) {
        throw new MultihogStateError('The in-world time or designated World Progression locations changed after rolling.',
            'REVISION_CONFLICT', 409);
    }
    const locations = selected.map(row => row.name);
    const worldRows = catalog.filter(isWorldReportEntry)
        .sort((a, b) => Number(a.id.split(':')[1]) - Number(b.id.split(':')[1]));
    const periodLabel = normalizeCalendarDates(manual?.periodLabel) || formatInWorldTime(nowMinutes, settings);
    const driftPolicy = readWorldDriftSettings(settings.worldProgressionDrift);
    if (!drift && driftPolicy.enabled) {
        const regionalElapsed = Number.isFinite(lastMinutes) && lastMinutes >= 0
            ? Math.max(0, nowMinutes - lastMinutes) : manual ? 0 : interval;
        const roll = (name, elapsedMinutes, kind) => ({ scope: name, kind,
            ...rollWorldDrift(driftPolicy, { elapsedMinutes, force: manual?.forceDevelopment === true }) });
        const rolls = locations.map(name => {
            const previous = parseInWorldTime(String(settings.worldProgressionLocationLastAdvanced?.[normalizeDungeonLabel(name)] ?? ''));
            const elapsed = Number.isFinite(previous) && previous >= 0
                ? Math.max(0, nowMinutes - previous) : regionalElapsed;
            return roll(name, elapsed, 'location');
        });
        rolls.push(roll('Wider Currents', regionalElapsed, 'regional'));
        drift = repository.sealWorldDrift({ jobId: job.id, leaseToken: job.leaseToken, plan: { nowMinutes, locations, rolls } });
    }
    const existingBook = worldRows[0]?.book;
    const preferredName = `${settings.routerCampaignPrefix || 'Campaign'}_World`;
    // A creation label does not grant ownership of a pre-existing book.
    // Scope-derived disambiguation is only a new display name, never a lookup rule.
    const book = existingBook || (lore.getBookRevision(preferredName) > 0
        ? `${preferredName} (${scopeId})` : preferredName);
    const existingTarget = repository.database.prepare(`SELECT b.id,
        (SELECT count(*) FROM scope_books s WHERE s.lorebook_id = b.id) AS scope_count,
        (SELECT count(*) FROM scope_books s WHERE s.lorebook_id = b.id AND s.scope_id = ?) AS owned
        FROM lorebooks b WHERE b.name = ? COLLATE NOCASE`).get(scopeId, book);
    if (existingTarget && (!existingTarget.owned || Number(existingTarget.scope_count) !== 1)) {
        throw new MultihogStateError('World Progression cannot write a foreign or shared report book.', 'WORLD_REPORT_SCOPE_CONFLICT', 409);
    }
    const writeBookRevisions = { ...expectedBookRevisions, [book]: existingTarget ? lore.getBookRevision(book) : 0 };
    const threshold = Math.max(2, Math.min(128, Number(settings.worldProgressionConsolidateInterval) || 7));
    const consolidation = settings.worldProgressionConsolidateEnabled && rawWorldReports(reports).length >= threshold
        ? await prepareWorldConsolidation({ ...consolidationArgs, count: threshold }) : null;
    const historyRows = (consolidation?.rows || reports).sort((a, b) => Number(a.id.split(':')[1]) - Number(b.id.split(':')[1]));
    const historical = historyRows.slice(-(Number(settings.worldProgressionHistoryLookback) || historyRows.length || 1))
        .map(row => `### ${row.entry.comment || row.id}\n${lorebookVisibleContent(row.entry.content)}`).join('\n\n');
    const system = composeWorldProgressionSystemPrompt(settings, periodLabel, manual?.instruction || '', drift?.rolls);
    const user = `## DESIGNATED LOCATIONS\n${locations.map(name => `- ${name}`).join('\n') || '(none; write Wider Currents only)'}\n\n## LOCATION DOSSIERS\nNamed entities and any non-designated sub-locations in the dossiers are read-only context. Use report headings only for the designated list and Wider Currents.\n${selected.map(row => `# ${row.name}\n${row.text}`).join('\n\n') || '(none)'}\n\n## WIDER-WORLD CONTEXT\nUse only for regional or global pressures; do not advance named individuals.\n${context.globalContext}\n\n## HISTORICAL WORLD REPORTS\n${historical || 'None.'}\n\n## RECENT NARRATIVE\n${recentNarrative(messages, settings.worldProgressionLookback) || 'None.'}\n\nWrite the report for ${periodLabel}.`;
    const report = await requestWorldText({ provider, job, run, profile: generationProfile, secrets,
        messages: [{ role: 'system', content: system },
            { role: 'user', content: withWorldInstructions(settings.useDdMmYyFormat ? normalizeCalendarDates(user) : user, settings) }] });
    const { prose, fallbacks } = drift ? extractWorldDriftFallbacks(report, drift.rolls) : { prose: report.trim() };
    const keep = Math.max(1, Number(settings.worldProgressionKeepActive) || 1);
    const prior = historyRows.map(row => row.id);
    const operations = consolidation?.operations || [];
    const activeWorldKeys = [...(keep > 1 ? prior.slice(-(keep - 1)) : []), `$created:${operations.length}`];
    const scopeState = consolidation ? consolidatedWorldScope(scope.value, consolidation.affectedIds, consolidation.survivorId) : scope.value;
    const loreWrite = {
        expectedScopeRevision: scope.revision,
        expectedBookRevisions: writeBookRevisions,
        operations: [...operations, { op: 'create', book, category: 'WORLD', label: periodLabel,
            keys: ['world progression', 'world report', periodLabel.toLowerCase()], content: prose,
            extensions: { rpgWorldProgression: { periodLabel, selectedLocations: locations } } }],
        scopeState: { ...scopeState, activeWorldKeys,
            campaignBooks: [...new Set([...(scope.value.campaignBooks || []), book])] },
    };
    return repository.completeJob({ jobId: job.id, leaseToken: job.leaseToken,
        loreWrite, loreRepository: lore, componentWrites: [watermarkWrite(scheduler, periodLabel, locations)],
        componentChecks, loreChecks: { expectedScopeRevision: scope.revision, expectedBookRevisions, expectedScopeBookIds },
        output: { ok: true, periodLabel, selectedLocations: locations,
            ...(drift ? { worldDrift: { rolls: drift.rolls, fallbacks } } : {}),
            ...(consolidation ? { consolidation: { count: consolidation.count, survivorId: consolidation.survivorId,
                affectedIds: consolidation.affectedIds, periodLabel: consolidation.periodLabel } } : {}) } });
}
