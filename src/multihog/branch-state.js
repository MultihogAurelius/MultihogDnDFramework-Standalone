import crypto from 'node:crypto';
import sanitize from 'sanitize-filename';
import { isDeepStrictEqual } from 'node:util';
import { ChatStateError } from '../chat-state/errors.js';
import { reserveLoreEntryIds } from '../lorebooks/entry-ids.js';
import { orderSnapshotsForRestore } from '../lorebooks/location-tree.js';
import { readEntryFields, roleForExtra, writeEntryFields } from '../lorebooks/entity-fields.js';
import { readStoredMap, writeStoredMap } from '../lorebooks/map-store.js';
import { applyVariantDerivedState, readVariantEffect, writeBranchVariantEffect, variantEffectNeedsRebuild } from './variant-effects.js';
import { rebuildProfile } from './derived-rebuild.js';
import { pruneVariantEffectData } from './effect-retention.js';
import { commitBenchReturns, linkBenchDeparture } from './bench-timers.js';
import { remapOccupancyPayload, writeMessageOccupancy } from './spatial-occupancy-store.js';

const copy = value => structuredClone(value);
const hash = text => crypto.createHash('sha256').update(text).digest('hex');

// Earlier SQLite builds inherited a preceding swipe's after-picture as its
// before-picture. Never guess a historical baseline from contradictory records.
function assertSharedBranchBaselines(database, chatId) {
    const baselines = new Map();
    const rows = database.prepare(`SELECT v.id, v.message_id FROM multihog_message_variants v
        JOIN multihog_variant_slots s ON s.variant_id = v.id
        JOIN multihog_variant_effect_sets e ON e.variant_id = v.id
        WHERE v.chat_id = ? AND e.invalidated_at IS NULL`).all(chatId);
    for (const row of rows) {
        const effect = readVariantEffect(database, row.id);
        const fields = [];
        for (const [component, value] of Object.entries(effect?.components || {})) {
            for (const [path, field] of Object.entries(value.fields || {})) fields.push([['component', component, path], field.before]);
        }
        for (const [path, field] of Object.entries(effect?.lore?.scopeFields || {})) fields.push([['scope', effect.lore.scopeId, path], field.before]);
        for (const [id, field] of Object.entries(effect?.lore?.entries || {})) fields.push([['entry', id], field.before]);
        for (const [path, before] of fields) {
            const key = JSON.stringify([row.message_id, ...path]);
            if (baselines.has(key) && !isDeepStrictEqual(baselines.get(key), before)) {
                throw new ChatStateError('Stored swipes disagree about their original state. This branch cannot be created safely.',
                    'BRANCH_BASELINE_UNAVAILABLE', 409, { messageId: row.message_id });
            }
            baselines.set(key, before);
        }
    }
}

/** Inspect a historical picture in a rollback-only savepoint. No source write,
 * projection operation, receipt or recovery record escapes the savepoint. */
export function captureBranchBaseline(database, { chatId, boundary, boundaryVariantId, now }) {
    if (!database.isTransaction) throw new TypeError('Branch capture requires its owning transaction.');
    assertSharedBranchBaselines(database, chatId);
    database.exec('SAVEPOINT branch_baseline');
    try {
        const tail = database.prepare(`SELECT s.variant_id, e.invalidated_at, e.variant_id AS effect_id FROM chat_messages m
            JOIN multihog_variant_selection s ON s.message_id = m.message_id
            LEFT JOIN multihog_variant_effect_sets e ON e.variant_id = s.variant_id
            WHERE m.chat_id = ? AND m.ordinal > ? ORDER BY m.ordinal DESC`).all(chatId, boundary);
        for (const row of tail) {
            if (row.effect_id && row.invalidated_at !== null) {
                throw new ChatStateError('Historical branch state needs a derived-state rebuild first.', 'BRANCH_BASELINE_UNAVAILABLE', 409);
            }
            applyVariantDerivedState(database, { chatId, outgoingVariantId: row.variant_id, incomingVariantId: null, now });
        }
        const selected = database.prepare(`SELECT s.variant_id FROM chat_messages m JOIN multihog_variant_selection s
            ON s.message_id = m.message_id WHERE m.chat_id = ? AND m.ordinal = ?`).get(chatId, boundary)?.variant_id;
        const alternate = boundaryVariantId && boundaryVariantId !== selected;
        const prunedAlternate = Boolean(alternate && variantEffectNeedsRebuild(database, boundaryVariantId));
        if (alternate) applyVariantDerivedState(database, { chatId, outgoingVariantId: selected,
            incomingVariantId: prunedAlternate ? null : boundaryVariantId, now });
        const components = database.prepare(`SELECT component_name, payload FROM multihog_components
            WHERE scope_type = 'campaign' AND scope_id = ? ORDER BY component_name`).all(chatId)
            .map(row => ({ name: row.component_name, value: JSON.parse(row.payload) }));
        const scopeId = String(components.find(row => row.name === 'campaign-config')?.value.lorebookScopeId || chatId);
        const scope = database.prepare('SELECT state_json FROM scope_state WHERE scope_id = ?').get(scopeId);
        const idToPublicId = new Map();
        const rawBooks = database.prepare(`SELECT b.* FROM lorebooks b JOIN scope_books s ON s.lorebook_id = b.id
            WHERE s.scope_id = ? ORDER BY b.id`).all(scopeId).map(book => ({ ...book,
            entries: database.prepare('SELECT * FROM entries WHERE lorebook_id = ? ORDER BY uid').all(book.id) }));
        for (const book of rawBooks) for (const entry of book.entries) idToPublicId.set(Number(entry.id), entry.public_id);
        const books = rawBooks.map(book => ({
            ...book,
            entries: book.entries.map(entry => ({
                ...entry,
                parentPublicId: entry.parent_id == null ? null : (idToPublicId.get(Number(entry.parent_id)) || null),
                fields: readEntryFields(database, entry.id),
                map: readStoredMap(database, entry.id),
                keywords: database.prepare('SELECT * FROM entry_keywords WHERE entry_id = ? ORDER BY kind, ordinal').all(entry.id),
            })),
        }));
        const effects = database.prepare(`SELECT m.message_id, v.id AS variant_id, v.payload_json, v.source_run_id, slot.swipe_id,
            CASE WHEN m.ordinal = ? AND ? IS NOT NULL THEN v.id = ? ELSE s.variant_id = v.id END AS selected,
            e.invalidated_at FROM chat_messages m
            JOIN multihog_variant_selection s ON s.message_id = m.message_id
            JOIN multihog_variant_slots slot ON slot.message_id = m.message_id
            JOIN multihog_message_variants v ON v.id = slot.variant_id
            LEFT JOIN multihog_variant_effect_sets e ON e.variant_id = v.id
            WHERE m.chat_id = ? AND m.ordinal <= ? ORDER BY m.ordinal`).all(boundary, boundaryVariantId || null,
                boundaryVariantId || null, chatId, boundary).map(row => {
            if (row.selected && row.invalidated_at != null && !(prunedAlternate && row.variant_id === boundaryVariantId)) {
                throw new ChatStateError('Branch history needs a derived-state rebuild first.', 'BRANCH_BASELINE_UNAVAILABLE', 409);
            }
            const effect = row.invalidated_at == null ? readVariantEffect(database, row.variant_id) : null;
            if (effect?.lore?.scopeId && effect.lore.scopeId !== scopeId) {
                throw new ChatStateError('Branch effects belong to a different lore scope.', 'BRANCH_SCOPE_CONFLICT', 409);
            }
            return { messageId: row.message_id, variantId: row.variant_id, sourceRunId: row.source_run_id, selected: Boolean(row.selected), swipeId: Number(row.swipe_id),
                payload: JSON.parse(row.payload_json), effect };
        });
        let profile = null;
        try { profile = rebuildProfile(database, chatId); }
        catch (error) { if (error.code !== 'REBUILD_PROFILE_REQUIRED') throw error; }
        const subjects = database.prepare('SELECT id, source_kind, source_key FROM multihog_visual_subjects WHERE chat_id = ? ORDER BY id').all(chatId);
        const hasOccupancy = Boolean(database.prepare(
            'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'multihog_message_occupancy\'',
        ).get());
        const occupancies = hasOccupancy
            ? database.prepare(`SELECT o.message_id AS messageId, o.variant_id AS variantId,
                o.payload_json AS payloadJson, o.committed_at AS committedAt
                FROM multihog_message_occupancy o
                JOIN chat_messages m ON m.message_id = o.message_id
                WHERE o.chat_id = ? AND m.ordinal <= ?
                ORDER BY m.ordinal`).all(chatId, boundary).map(row => ({
                messageId: row.messageId,
                variantId: row.variantId,
                occupancy: JSON.parse(row.payloadJson),
                committedAt: Number(row.committedAt),
            }))
            : [];
        const hasSpectator = Boolean(database.prepare(
            'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'multihog_spectator_sessions\'',
        ).get());
        const spectatorRow = hasSpectator
            ? database.prepare('SELECT preset, objective, orders, turn_limit, delay_ms FROM multihog_spectator_sessions WHERE chat_id = ?').get(chatId)
            : null;
        const spectator = spectatorRow ? {
            preset: spectatorRow.preset,
            objective: spectatorRow.objective,
            orders: spectatorRow.orders,
            turnLimit: spectatorRow.turn_limit == null ? null : Number(spectatorRow.turn_limit),
            delayMs: Number(spectatorRow.delay_ms),
        } : null;
        return { chatId, components, scopeId, scopeState: scope ? JSON.parse(scope.state_json) : {}, books, effects, subjects, occupancies, profile, spectator, needsRebuild: false };
    } finally {
        database.exec('ROLLBACK TO branch_baseline');
        database.exec('RELEASE branch_baseline');
    }
}

/** Clone all live and historical identities before remapping values. Copied book
 * labels are human-readable; source book names and ownership are never changed. */
export function cloneBranchState(database, { baseline, targetChatId, name, mutationId, messageMap, createMessages, now }) {
    const names = new Set(baseline.books.map(book => book.name));
    const ids = new Map(baseline.books.flatMap(book => book.entries.map(entry => [entry.public_id, entry.id_prefix])));
    for (const row of baseline.effects) for (const [id, field] of Object.entries(row.effect?.lore?.entries || {})) {
        ids.set(id, field.after?.idPrefix || field.before?.idPrefix || id.split(':')[0]);
        for (const entry of [field.before, field.after]) if (entry) names.add(entry.book);
    }
    const allocated = ids.size ? reserveLoreEntryIds(database, ids.size) : [];
    const entryMap = new Map(), entryMapLower = new Map(), numericMap = new Map();
    [...ids].forEach(([id, prefix], index) => {
        const nextId = `${prefix}:${allocated[index]}`;
        entryMap.set(id, nextId);
        entryMapLower.set(id.toLowerCase(), nextId);
        numericMap.set(id, allocated[index]);
    });
    const currentNames = database.prepare('SELECT name FROM lorebooks').all().map(row => row.name);
    const usedNames = new Set(currentNames.map(name => name.toLowerCase()));
    const usedFiles = new Set(currentNames.map(name => sanitize(`${name}.json`).toLowerCase()));
    const bookMap = new Map();
    for (const original of names) {
        const characters = Array.from(sanitize(`${original} (${name})`));
        while (Buffer.byteLength(characters.join('')) > 200) characters.pop();
        const base = characters.join('') || 'Branch lore';
        let next = base, suffix = 2;
        while (usedNames.has(next.toLowerCase()) || usedFiles.has(sanitize(`${next}.json`).toLowerCase())) next = `${base} ${suffix++}`;
        usedNames.add(next.toLowerCase()); usedFiles.add(sanitize(`${next}.json`).toLowerCase()); bookMap.set(original, next);
    }
    const tracker = baseline.components.find(component => component.name === 'tracker')?.value;
    const actorIds = new Set(Object.keys(tracker?.memoActorBindings || {}));
    const timerIds = new Set(Object.values(tracker?.benchTimerIds || {}));
    const timersByVariant = new Map();
    const departuresByVariant = new Map();
    const readReturns = database.prepare('SELECT timer_id AS timerId FROM multihog_bench_returns WHERE variant_id = ?');
    const readDepartures = database.prepare('SELECT timer_id AS timerId FROM multihog_bench_departures WHERE variant_id = ?');
    for (const row of baseline.effects) {
        const fields = row.effect?.components?.tracker?.fields || {};
        const returns = readReturns.all(row.variantId);
        const departures = readDepartures.all(row.variantId);
        if (returns.length) timersByVariant.set(row.variantId, returns);
        if (departures.length) departuresByVariant.set(row.variantId, departures);
        for (const { timerId } of [...returns, ...departures]) timerIds.add(timerId);
        for (const leaf of [fields.memoActorBindings?.before, fields.memoActorBindings?.after]) {
            for (const id of Object.keys(leaf?.value || {})) actorIds.add(id);
        }
        for (const leaf of [fields.benchTimerIds?.before, fields.benchTimerIds?.after]) {
            for (const id of Object.values(leaf?.value || {})) timerIds.add(id);
        }
    }
    const readTimer = database.prepare('SELECT * FROM multihog_bench_timers WHERE chat_id = ? AND id = ?');
    const timers = [...timerIds].map(id => readTimer.get(baseline.chatId, id)).filter(Boolean);
    for (const timer of timers) actorIds.add(timer.member_id);
    const eligibleSubjects = (baseline.subjects || []).filter(subject => {
        if (subject.source_kind === 'lore') return entryMap.has(subject.source_key);
        if (subject.source_kind === 'memo') return actorIds.has(subject.source_key);
        return true;
    });
    const subjectMap = new Map(eligibleSubjects.map(subject => [subject.id, crypto.randomUUID()]));
    const actorMap = new Map([...actorIds].map(id => [id, crypto.randomUUID()]));
    const messageIdMap = new Map(Object.entries(messageMap || {}));
    const insertTimer = database.prepare(`INSERT INTO multihog_bench_timers
        (chat_id, id, member_id, member_label, task, benched_at, return_at, duration, dc, modifier, status, roll_result_json, created_at, updated_at,
         original_return_at, is_early, trigger_duration)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const timer of timers) insertTimer.run(targetChatId, timer.id, actorMap.get(timer.member_id), timer.member_label,
        timer.task, timer.benched_at, timer.return_at, timer.duration, timer.dc, timer.modifier,
        timer.status, timer.roll_result_json, timer.created_at, timer.updated_at, timer.original_return_at, timer.is_early, timer.trigger_duration);
    const visualPathMap = new Map([...subjectMap].map(([source, target]) =>
        [`visualReferences.${source}`, `visualReferences.${target}`]));
    for (const subject of eligibleSubjects) {
        database.prepare('INSERT INTO multihog_visual_subjects(id, chat_id, source_kind, source_key, created_at) VALUES (?, ?, ?, ?, ?)')
            .run(subjectMap.get(subject.id), targetChatId, subject.source_kind, entryMap.get(subject.source_key) ?? actorMap.get(subject.source_key) ?? subject.source_key, now);
    }
    const sourceBookIds = new Map();
    const eligibleSourceBooks = new Set(baseline.books.filter(book => book.entries.some(entry => JSON.parse(entry.extra_json).extensions?.rpgSkeleton !== true)).map(book => book.id));
    const variantMap = new Map();
    const spatial = baseline.scopeState?.spatial;
    if (spatial) variantMap.set(spatial.worldId, crypto.randomUUID());
    const remapBookName = value => typeof value === 'string' ? (bookMap.get(value) ?? value) : value;
    const remapBookList = list => Array.isArray(list) ? list.map(item => remapBookName(item)) : list;
    const remap = (value, sourceSelection = false, preserveKeys = false) => {
        if (sourceSelection && typeof value === 'number') {
            if (!sourceBookIds.has(value) || !eligibleSourceBooks.has(value)) throw new ChatStateError('A selected source book is unavailable in this branch baseline.', 'BRANCH_BASELINE_UNAVAILABLE', 409);
            return sourceBookIds.get(value);
        }
        if (typeof value === 'string') return variantMap.get(value) ?? entryMap.get(value) ?? entryMapLower.get(value.toLowerCase()) ?? messageIdMap.get(value) ?? subjectMap.get(value) ?? actorMap.get(value)
            ?? ([baseline.scopeId, baseline.chatId].includes(value) ? targetChatId : value.replace(/\b[A-Za-z][A-Za-z0-9_]{0,31}:[1-9]\d*\b/g, id => entryMapLower.get(id.toLowerCase()) ?? id));
        if (Array.isArray(value)) return value.map(item => remap(item, sourceSelection, preserveKeys));
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => {
            const nextKey = preserveKeys ? key : (entryMap.get(key) ?? entryMapLower.get(key.toLowerCase()) ?? messageIdMap.get(key) ?? subjectMap.get(key) ?? actorMap.get(key) ?? visualPathMap.get(key) ?? key);
            return [nextKey, remap(item, sourceSelection || key === 'worldProgressionSkeletonLorebookFilter', preserveKeys || key === 'extra')];
        }));
        return value;
    };
    for (const book of baseline.books) {
        const bookMetadata = remap(JSON.parse(book.metadata_json));
        if (bookMetadata && typeof bookMetadata === 'object' && typeof bookMetadata.name === 'string') {
            bookMetadata.name = remapBookName(bookMetadata.name);
        }
        const result = database.prepare(`INSERT INTO lorebooks(name, metadata_json, revision, projection_dirty, created_at, updated_at)
            VALUES (?, ?, 1, 1, ?, ?)`).run(bookMap.get(book.name), JSON.stringify(bookMetadata), now, now);
        const bookId = Number(result.lastInsertRowid);
        sourceBookIds.set(book.id, bookId);
        database.prepare('INSERT INTO scope_books(scope_id, lorebook_id, created_at) VALUES (?, ?, ?)').run(targetChatId, bookId, now);
    }
    const allClonedEntries = orderSnapshotsForRestore(baseline.books.flatMap(book => book.entries.map(entry => ({
        ...entry,
        publicId: entry.public_id,
        bookId: sourceBookIds.get(book.id),
    }))));
    for (const entry of allClonedEntries) {
        const publicId = entryMap.get(entry.public_id);
        const extra = remap(JSON.parse(entry.extra_json), false, true);
        const nextParentId = entry.parentPublicId ? numericMap.get(entry.parentPublicId) ?? null : null;
        const role = entry.role || roleForExtra(extra);
        database.prepare(`INSERT INTO entries(id, public_id, id_prefix, lorebook_id, uid, category, role, label,
            normalized_label, parent_id, content, extra_json, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
            .run(numericMap.get(entry.public_id), publicId, entry.id_prefix, entry.bookId, entry.uid, entry.category, role,
                entry.label, entry.normalized_label, nextParentId, remap(entry.content), JSON.stringify(extra), now, now);
        for (const keyword of entry.keywords) database.prepare(`INSERT INTO entry_keywords(entry_id, kind, ordinal, value, normalized_value)
            VALUES (?, ?, ?, ?, ?)`).run(numericMap.get(entry.public_id), keyword.kind, keyword.ordinal, keyword.value, keyword.normalized_value);
        if (Array.isArray(entry.fields) && entry.fields.length) {
            writeEntryFields(database, numericMap.get(entry.public_id), entry.fields.map(item => ({ key: item.key, value: remap(item.value) })));
        }
        if (entry.map) {
            const hosting = entry.map.hostEntryPublicId
                ? { hostEntryId: numericMap.get(entry.map.hostEntryPublicId) ?? null, hostAreaId: entry.map.hostAreaId || null }
                : null;
            writeStoredMap(database, numericMap.get(entry.public_id), remap(entry.map.document), entry.map.operationIds, hosting);
        }
    }
    const nextScopeState = remap(baseline.scopeState);
    if (nextScopeState && typeof nextScopeState === 'object' && Array.isArray(nextScopeState.campaignBooks)) {
        nextScopeState.campaignBooks = remapBookList(nextScopeState.campaignBooks);
    }
    database.prepare('INSERT INTO scope_state(scope_id, state_json, revision, updated_at) VALUES (?, ?, 1, ?)')
        .run(targetChatId, JSON.stringify(nextScopeState), now);
    createMessages(remap);
    for (const row of baseline.effects) {
        const selected = row.selected && database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(messageIdMap.get(row.messageId));
        variantMap.set(row.variantId, row.selected ? selected?.variant_id : crypto.randomUUID());
    }
    const components = baseline.components.map(component => ({ ...component, value: remap(component.value) }));
    if (!components.some(component => component.name === 'campaign-config')) {
        components.push({
            name: 'campaign-config',
            value: baseline.scopeState?.spatial ? { syspromptModules: { world_maps: true } } : {},
        });
    }
    for (const component of components) {
        if (component.name === 'campaign-config') component.value.lorebookScopeId = targetChatId;
        const payload = JSON.stringify(component.value);
        database.prepare(`INSERT INTO multihog_components(scope_type, scope_id, component_name, revision, payload, checksum, mutation_id, updated_at)
            VALUES ('campaign', ?, ?, 1, ?, ?, ?, ?)`).run(targetChatId, component.name, payload, hash(payload), `${mutationId}:${component.name}`, now);
    }
    for (const row of baseline.effects) {
        const targetMessageId = messageIdMap.get(row.messageId);
        const variantId = variantMap.get(row.variantId);
        if (!row.selected) {
            const payload = JSON.stringify(remap(row.payload));
            database.prepare(`INSERT INTO multihog_message_variants(id, chat_id, message_id, payload_json, checksum, created_at)
                VALUES (?, ?, ?, ?, ?, ?)`).run(variantId, targetChatId, targetMessageId, payload, hash(payload), now);
            database.prepare('INSERT INTO multihog_variant_slots(message_id, swipe_id, variant_id) VALUES (?, ?, ?)')
                .run(targetMessageId, row.swipeId, variantId);
        }
        if (!variantId) throw new ChatStateError('The branch variant could not be identified.', 'BRANCH_VARIANT_MISSING', 409);
        commitBenchReturns(database, targetChatId, variantId, timersByVariant.get(row.variantId));
        for (const { timerId } of departuresByVariant.get(row.variantId) || []) {
            linkBenchDeparture(database, targetChatId, timerId, variantId);
        }
        if (row.sourceRunId) database.prepare('UPDATE multihog_message_variants SET source_run_id=? WHERE id=?').run(row.sourceRunId, variantId);
        if (!row.effect) continue;
        const effect = remap(copy(row.effect));
        const scopeBooksField = effect.lore?.scopeFields?.campaignBooks;
        if (scopeBooksField) {
            for (const side of ['before', 'after']) {
                if (scopeBooksField[side]?.present && Array.isArray(scopeBooksField[side].value)) {
                    scopeBooksField[side].value = remapBookList(scopeBooksField[side].value);
                }
            }
        }
        for (const [oldId, field] of Object.entries(row.effect.lore?.entries || {})) {
            const nextId = entryMap.get(oldId);
            const nextField = effect.lore.entries[nextId];
            for (const side of ['before', 'after']) if (field[side]) {
                nextField[side].id = numericMap.get(oldId);
                nextField[side].publicId = nextId;
                if (typeof field[side].book === 'string') nextField[side].book = remapBookName(field[side].book);
                if (field[side].parentPublicId) nextField[side].parentId = numericMap.get(field[side].parentPublicId) ?? nextField[side].parentId;
                if (field[side].map?.hostEntryPublicId) {
                    nextField[side].map.hostEntryId = numericMap.get(field[side].map.hostEntryPublicId) ?? nextField[side].map.hostEntryId;
                }
            }
        }
        writeBranchVariantEffect(database, { chatId: targetChatId, variantId, effect, now });
    }
    for (const row of baseline.occupancies || []) {
        const targetMessageId = messageIdMap.get(row.messageId);
        const targetVariantId = variantMap.get(row.variantId);
        if (!targetMessageId || !targetVariantId || !row.occupancy) continue;
        const remapped = remapOccupancyPayload(row.occupancy, entryMap);
        writeMessageOccupancy(database, {
            chatId: targetChatId,
            messageId: targetMessageId,
            variantId: targetVariantId,
            occupancy: remapped,
            now: row.committedAt || now,
        });
    }
    if (baseline.profile) {
        const profile = JSON.stringify(baseline.profile);
        database.prepare('INSERT INTO multihog_rebuild_profiles(chat_id, profile_json, checksum, updated_at) VALUES (?, ?, ?, ?)')
            .run(targetChatId, profile, hash(profile), now);
    }
    if (baseline.spectator) {
        database.prepare(`INSERT INTO multihog_spectator_sessions(
            chat_id, revision, status, pending_stop_target, preset, objective, orders,
            orders_revision, turn_limit, turns_completed, delay_ms, controller_id,
            authority_epoch, active_pilot_run_id, active_generation_run_id,
            pending_submission_json, last_action_message_id, last_action_text,
            stop_reason_json, action_history_json, location_history_json, updated_at
        ) VALUES (?, 1, 'paused', NULL, ?, ?, ?, 1, ?, 0, ?, NULL, 1, NULL, NULL, NULL, NULL, '', NULL, '[]', '[]', ?)`)
            .run(
                targetChatId,
                baseline.spectator.preset,
                baseline.spectator.objective,
                baseline.spectator.orders,
                baseline.spectator.turnLimit == null ? null : Number(baseline.spectator.turnLimit),
                Number(baseline.spectator.delayMs ?? 1500),
                now,
            );
    }
    pruneVariantEffectData(database);
    return {
        scopeId: targetChatId,
        bookMap: Object.fromEntries(bookMap),
        entryMap: Object.fromEntries(entryMap),
        subjectMap: Object.fromEntries(subjectMap),
    };
}
