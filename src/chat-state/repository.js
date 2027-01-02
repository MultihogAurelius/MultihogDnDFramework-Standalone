import { isDeepStrictEqual } from 'node:util';
import { MultihogRepository } from '../multihog/repository.js';
import { MultihogStateError } from '../multihog/errors.js';
import { commitAwards } from '../multihog/progression.js';
import { emptyWorld } from '../lorebooks/spatial-world.js';
import crypto from 'node:crypto';
import { captureGroupSpeaker, loadCharacter, resolveNarratorName } from '../multihog/prompt-sources.js';
import { validForegroundInstruction } from '../../public/scripts/multihog/foreground-instruction.js';
import { assertNoMutatingCompanionRun, finishCompanionRun, owningCompanionRun, saveCompanionProgress } from '../multihog/companion-run.js';
import { formatPlayerTurnCommentary } from '../../public/scripts/multihog/companion-contract.js';
import { isLevelUpPrompt } from '../../public/scripts/multihog/level-up-contract.js';
import fs from 'node:fs';
import path from 'node:path';
import { constants as sqliteConstants, DatabaseSync } from 'node:sqlite';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import {
    ChatLoadTokenError,
    ChatMutationReuseError,
    ChatNotFoundError,
    ChatRevisionConflictError,
    ChatStateError,
} from './errors.js';
import { commitNarratorMessage, insertMessage, messageSearchText, replaceMessage } from './message-store.js';
import { UserStateRedoLog } from './redo-log.js';
import { userStateDatabasePath } from '../user-state/paths.js';
import { userStateQuickCheckFailures } from '../user-state/quick-check.js';
import { migrateMapMemory } from '../lorebooks/map-memory-migration.js';
import { migrateLegacySpatialOccupancy } from '../multihog/spatial-occupancy-migration.js';
import { ensureMapSchema, MAP_TABLES } from '../lorebooks/map-store.js';
import { ENTITY_FIELDS_TABLES } from '../lorebooks/entity-fields.js';
import { registerRecoveryLog, unregisterRecoveryLog } from '../user-state/recovery-log-registry.js';
import { backfillBenchReturnTimes, ensureMultihogSchema } from '../multihog/schema.js';
import { writeMessageOccupancy } from '../multihog/spatial-occupancy-store.js';
import { commitBenchReturns, committedBenchRequests, commitPartyDepartures, parsePermanentDepartures } from '../multihog/bench-timers.js';
import { recordLifecycleEvent } from '../multihog/lifecycle-events.js';
import { applyDerivedEffectState, applyVariantDerivedState, effectHasContent, readVariantEffect, variantEffectNeedsRebuild, writeBranchVariantEffect } from '../multihog/variant-effects.js';
import { queueDerivedRebuild, rebuildProfile, rewindDerivedTimeline } from '../multihog/derived-rebuild.js';
import { findCombatRetryTarget, rewindPendingNarratorToolEffects } from '../multihog/combat-retry.js';
import { MULTIHOG_COMPONENTS } from '../../public/scripts/multihog/schema-registry.js';
import { isGenerationAgentKind } from '../multihog/generation-profile-selection.js';
import { deferRestJobs, queuePostTurnPipeline, resumeRestJobs } from '../multihog/post-turn-pipeline.js';
import { promoteNarratorToolEffects, releaseAbortedNarratorToolEffects } from '../multihog/narrator-tool-store.js';
import { composeManualTrackerPlan, validateManualTrackerOptions } from '../multihog/manual-tracker-plan.js';
import { captureBranchBaseline, cloneBranchState } from '../multihog/branch-state.js';
import { composeManualEvolutionPlan, validateManualEvolutionOptions } from '../multihog/manual-evolution-plan.js';
import { composeManualLorebookPlan, validateManualLorebookOptions } from '../multihog/manual-lorebook-plan.js';
import { composeManualUpdaterPlan, validateManualUpdaterOptions } from '../multihog/manual-updater-plan.js';
import { composeManualWorldPlan, validateManualWorldOptions } from '../multihog/manual-world-plan.js';
import { composeManualArchitectPlan, validateManualArchitectOptions } from '../multihog/manual-architect-plan.js';
import { listArchitectCharacterCards, inspectBiographyCharacter } from '../multihog/map-architect-character-references.js';
import { readScopedNpcEntry, splitNpcEditBody } from '../multihog/npc-edit-generation.js';
import { inspectNpcDestination, resolveCampaignNpcTarget } from '../multihog/npc-creation.js';
import { registerVisualSubject } from '../multihog/visual-subjects.js';
import { NPC_CARD_DEFAULTS, validNpcCardValue } from '../../public/scripts/multihog/npc-card-preferences.js';
import { narratorDefaultsForCampaign, validNarratorDefaults } from '../../public/scripts/multihog/narrator-defaults.js';
import { buildDefaultSettings } from '../../public/scripts/extensions/multihog/src/state/defaults.js';
import { prepareNewCampaignCartridgePreferences } from '../multihog/cartridge-load.js';

const RECEIPT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const RECEIPT_LIMIT = 1000;
const REWIND_REDO_RETENTION_BYTES = 16 * 1024 * 1024;
const CHAT_COMMIT_ACTIONS = new Set([
    'chat.create', 'chat.commit', 'chat.rename', 'chat.delete', 'chat.restore', 'chat.branch', 'chat.redo',
    'combat.retry', 'generation.queue', 'generation.finalize', 'message.variant.select', 'message.variant.delete',
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// These components contain both preferences and data tied to the source campaign.
const INHERITED_CAMPAIGN_FIELDS = {
    tracker: ['npcRelationshipMax'],
    scheduler: ['use24hTime', 'useDdMmYyFormat', 'initialDate', 'initialTime',
        'mapEvolutionTickScope', 'mapEvolutionTickCount', 'mapEvolutionTickRandomize'],
    map: ['dungeonMapRevealAll', 'mapEvolutionWorldReportLookback', 'worldProgressionSkeletonAtmosphereLookback',
        'worldProgressionSkeletonUseExisting', 'worldProgressionSkeletonUseLorebooks', 'worldProgressionSkeletonLorebookOnly',
        'worldProgressionConsolidateEnabled', 'worldProgressionConsolidateInterval', 'worldProgressionExclusionList'],
};
const RECOVERY_TABLES = Object.freeze([
    'lorebook_metadata',
    'entry_keywords', 'entries', 'scope_books', 'scope_state', 'lore_change_sets', 'mutation_receipts',
    'chat_messages', 'chat_stream_drafts', 'chat_owner_state', 'chats', 'chat_owners',
    'documents', 'campaign_history', 'campaign_redo', 'history_blobs', 'write_receipts', 'document_mutation_receipts',
    'lorebooks', 'projection_tombstones', ...MAP_TABLES, ...ENTITY_FIELDS_TABLES,
    'chat_projection_tombstones',
    'chat_mutation_receipts', 'user_commit_ledger',
    'multihog_generation_runs', 'multihog_generation_jobs', 'multihog_message_variants', 'multihog_rebuild_profiles',
    'multihog_message_occupancy',
    'multihog_migration_issues',
    'multihog_bench_timers', 'multihog_bench_returns', 'multihog_bench_departures',
    'multihog_narrator_tools', 'multihog_provider_accounting',
    'multihog_utility_runs', 'multihog_image_jobs', 'multihog_spectator_sessions',
    'multihog_visual_subjects',
    'multihog_variant_selection', 'multihog_variant_slots', 'multihog_variant_tombstones',
    'multihog_variant_effect_blobs', 'multihog_variant_effect_sets', 'multihog_stale_waivers', 'multihog_evolution_history',
    'multihog_chat_rewind_redo',
    'multihog_lifecycle_events', 'multihog_components', 'multihog_mutation_receipts',
]);

function json(value) {
    return JSON.stringify(value ?? null);
}

function parse(value, fallback = null) {
    try { return JSON.parse(value); } catch { return fallback; }
}

function checksum(value) {
    return crypto.createHash('sha256').update(typeof value === 'string' ? value : json(value)).digest('hex');
}

function normalizeName(value) {
    return String(value || '').normalize('NFKC').trim().toLocaleLowerCase();
}

function safeProjectionSegment(value) {
    return sanitize(String(value || '')).trim() || 'unassigned';
}

function directoryBytes(directory) {
    if (!fs.existsSync(directory)) return 0;
    return fs.readdirSync(directory, { withFileTypes: true }).reduce((total, item) => {
        const target = path.join(directory, item.name);
        return total + (item.isDirectory() && !item.isSymbolicLink()
            ? directoryBytes(target) : item.isFile() ? fs.statSync(target).size : 0);
    }, 0);
}

function publicMessage(row) {
    const payload = parse(row.payload_json, {});
    return { ...payload, message_id: row.message_id };
}

export class ChatStateRepository {
    constructor(directories, options = {}) {
        this.directories = directories;
        this.userRoot = directories.root;
        this.databasePath = options.databasePath || userStateDatabasePath(this.userRoot);
        this.testHooks = options.testHooks || {};
        this.tokenSecret = null;
        this.projectionError = null;
        this.database = new DatabaseSync(this.databasePath, {
            allowExtension: false,
            enableForeignKeyConstraints: true,
            timeout: 5000,
        });
        try {
            this.database.enableDefensive(true);
            this.database.exec('PRAGMA auto_vacuum = INCREMENTAL');
            this.database.exec('PRAGMA journal_mode = WAL');
            this.database.exec('PRAGMA synchronous = FULL');
            this.database.exec('PRAGMA foreign_keys = ON');
            this.database.exec('PRAGMA recursive_triggers = ON');
            this.database.exec('PRAGMA busy_timeout = 5000');
            this.database.exec('PRAGMA wal_autocheckpoint = 256');
            this.database.exec('PRAGMA journal_size_limit = 33554432');
            this.#migrateSchema();
            this.#backfillMessageVariants();
            this.#backfillVariantSlots();
            let tokenSecret = this.database.prepare("SELECT value FROM app_metadata WHERE key = 'chat-load-token-secret'").get()?.value;
            if (!/^[0-9a-f]{64}$/i.test(String(tokenSecret || ''))) {
                tokenSecret = crypto.randomBytes(32).toString('hex');
                this.database.prepare("INSERT INTO app_metadata(key, value) VALUES ('chat-load-token-secret', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
                    .run(tokenSecret);
            }
            this.tokenSecret = Buffer.from(tokenSecret, 'hex');
            const ledgerFloor = Number(this.database.prepare('SELECT coalesce(max(sequence), 0) AS sequence FROM user_commit_ledger').get().sequence);
            this.redo = new UserStateRedoLog(this.userRoot, ledgerFloor);
            registerRecoveryLog(this.userRoot, this.redo);
            migrateMapMemory(this.database, this.userRoot);
            migrateLegacySpatialOccupancy(this.database, this.userRoot);
            this.#replayCommittedRecoveryChangesets();
            this.assertHealthy();
            this.repairSearchIndexIfNeeded();
            if (options.reconcileProjections !== false) this.reconcileProjections();
        } catch (error) {
            unregisterRecoveryLog(this.userRoot, this.redo);
            try { this.database.close(); } catch { /* already closed */ }
            throw error;
        }
    }

    close() {
        unregisterRecoveryLog(this.userRoot, this.redo);
        this.database.close();
    }

    #migrateSchema() {
        this.database.exec(`
            CREATE TABLE IF NOT EXISTS chat_owners (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL CHECK (kind IN ('character', 'group', 'orphan')),
                external_key TEXT NOT NULL COLLATE NOCASE,
                aliases_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(aliases_json)),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (kind, external_key)
            ) STRICT;
            CREATE TABLE IF NOT EXISTS chats (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL REFERENCES chat_owners(id),
                kind TEXT NOT NULL CHECK (kind IN ('character', 'group')),
                display_name TEXT NOT NULL,
                normalized_name TEXT NOT NULL,
                metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
                revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
                parent_chat_id TEXT REFERENCES chats(id),
                branch_message_id TEXT,
                projection_dirty INTEGER NOT NULL DEFAULT 1 CHECK (projection_dirty IN (0, 1)),
                projected_revision INTEGER NOT NULL DEFAULT 0 CHECK (projected_revision >= 0),
                projection_checksum TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER
            ) STRICT;
            CREATE UNIQUE INDEX IF NOT EXISTS chats_live_owner_name
                ON chats(owner_id, normalized_name) WHERE deleted_at IS NULL;
            CREATE INDEX IF NOT EXISTS chats_owner_updated ON chats(owner_id, deleted_at, updated_at DESC);
            CREATE TABLE IF NOT EXISTS chat_owner_state (
                owner_id TEXT PRIMARY KEY REFERENCES chat_owners(id) ON DELETE CASCADE,
                current_chat_id TEXT REFERENCES chats(id),
                revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
                updated_at INTEGER NOT NULL
            ) STRICT;
            CREATE TABLE IF NOT EXISTS chat_messages (
                row_id INTEGER PRIMARY KEY AUTOINCREMENT,
                message_id TEXT NOT NULL UNIQUE,
                chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
                payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
                payload_checksum TEXT NOT NULL,
                search_text TEXT NOT NULL DEFAULT '',
                speaker TEXT NOT NULL DEFAULT '',
                revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (chat_id, ordinal)
            ) STRICT;
            CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages(chat_id, ordinal);
            CREATE TABLE IF NOT EXISTS multihog_chat_rewind_redo (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                base_revision INTEGER NOT NULL,
                messages_json TEXT NOT NULL CHECK (json_valid(messages_json)),
                effects_json TEXT NOT NULL CHECK (json_valid(effects_json)),
                metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
                created_at INTEGER NOT NULL
            ) STRICT;
            CREATE INDEX IF NOT EXISTS multihog_chat_rewind_redo_chat
                ON multihog_chat_rewind_redo(chat_id, id DESC);
            CREATE TABLE IF NOT EXISTS chat_stream_drafts (
                draft_id TEXT PRIMARY KEY,
                chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                message_id TEXT NOT NULL,
                mode TEXT NOT NULL CHECK (mode IN ('append', 'replace', 'swipe', 'continue')),
                payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
                draft_revision INTEGER NOT NULL DEFAULT 1 CHECK (draft_revision > 0),
                base_chat_revision INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE (chat_id, message_id)
            ) STRICT;
            CREATE TABLE IF NOT EXISTS chat_mutation_receipts (
                mutation_id TEXT PRIMARY KEY,
                chat_id TEXT,
                request_checksum TEXT NOT NULL,
                response_json TEXT NOT NULL CHECK (json_valid(response_json)),
                commit_sequence INTEGER NOT NULL,
                committed_at INTEGER NOT NULL
            ) STRICT;
            CREATE INDEX IF NOT EXISTS chat_receipts_time ON chat_mutation_receipts(committed_at);
            CREATE TABLE IF NOT EXISTS user_commit_ledger (
                sequence INTEGER PRIMARY KEY,
                mutation_id TEXT NOT NULL UNIQUE,
                domain TEXT NOT NULL,
                request_checksum TEXT NOT NULL,
                result_checksum TEXT NOT NULL,
                committed_at INTEGER NOT NULL
            ) STRICT;
            CREATE TABLE IF NOT EXISTS chat_projection_tombstones (
                projection_path TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL
            ) STRICT;
            CREATE VIRTUAL TABLE IF NOT EXISTS chat_message_fts USING fts5(
                search_text,
                speaker,
                content=chat_messages,
                content_rowid=row_id,
                tokenize='unicode61 remove_diacritics 2'
            );
            CREATE TRIGGER IF NOT EXISTS chat_messages_fts_insert AFTER INSERT ON chat_messages BEGIN
                INSERT INTO chat_message_fts(rowid, search_text, speaker)
                VALUES (new.row_id, new.search_text, new.speaker);
            END;
            CREATE TRIGGER IF NOT EXISTS chat_messages_fts_delete AFTER DELETE ON chat_messages BEGIN
                INSERT INTO chat_message_fts(chat_message_fts, rowid, search_text, speaker)
                VALUES ('delete', old.row_id, old.search_text, old.speaker);
            END;
            CREATE TRIGGER IF NOT EXISTS chat_messages_fts_update
            AFTER UPDATE OF search_text, speaker ON chat_messages BEGIN
                INSERT INTO chat_message_fts(chat_message_fts, rowid, search_text, speaker)
                VALUES ('delete', old.row_id, old.search_text, old.speaker);
                INSERT INTO chat_message_fts(rowid, search_text, speaker)
                VALUES (new.row_id, new.search_text, new.speaker);
            END;
            CREATE VIEW IF NOT EXISTS campaign_documents AS
                SELECT document_key AS chat_id, revision, payload, checksum, mutation_id, updated_at
                FROM documents WHERE document_type = 'multihog-campaign';
            INSERT INTO app_metadata(key, value) VALUES ('chat-schema-version', '1')
                ON CONFLICT(key) DO UPDATE SET value = excluded.value;
        `);
        ensureMultihogSchema(this.database);
    }

    #backfillMessageVariants() {
        const missing = this.database.prepare(`SELECT m.message_id, m.chat_id, m.payload_json, m.payload_checksum,
            m.created_at FROM chat_messages m LEFT JOIN multihog_variant_selection s ON s.message_id = m.message_id
            WHERE s.message_id IS NULL ORDER BY m.row_id`).all();
        if (!missing.length) return;
        this.database.exec('BEGIN IMMEDIATE');
        try {
            for (const row of missing) {
                const variantId = crypto.randomUUID();
                this.database.prepare(`INSERT INTO multihog_message_variants(
                    id, chat_id, message_id, payload_json, checksum, created_at
                ) VALUES (?, ?, ?, ?, ?, ?)`).run(variantId, row.chat_id, row.message_id,
                    row.payload_json, row.payload_checksum, Number(row.created_at));
                this.database.prepare(`INSERT INTO multihog_variant_selection(message_id, variant_id, revision, selected_at)
                    VALUES (?, ?, 1, ?)`).run(row.message_id, variantId, Date.now());
            }
            this.database.exec('COMMIT');
        } catch (error) {
            this.database.exec('ROLLBACK');
            throw error;
        }
    }

    #backfillVariantSlots() {
        if (this.database.prepare("SELECT 1 FROM app_metadata WHERE key = 'variant-slots-backfill-v1'").get()) return;
        this.database.exec('BEGIN IMMEDIATE');
        try {
            const rows = this.database.prepare(`SELECT v.id, v.message_id, v.payload_json,
                CASE WHEN s.variant_id = v.id THEN 1 ELSE 0 END AS selected
                FROM multihog_message_variants v
                LEFT JOIN multihog_variant_selection s ON s.message_id = v.message_id
                ORDER BY v.created_at, v.rowid`).all();
            const slots = new Map();
            for (const row of rows) {
                const swipeId = Number(parse(row.payload_json, {})?.swipe_id ?? 0);
                if (!Number.isSafeInteger(swipeId) || swipeId < 0) continue;
                const key = `${row.message_id}:${swipeId}`;
                if (!slots.has(key) || row.selected || !slots.get(key).selected) slots.set(key, row);
            }
            const insert = this.database.prepare(`INSERT INTO multihog_variant_slots(message_id, swipe_id, variant_id)
                VALUES (?, ?, ?)`);
            for (const [key, row] of slots) insert.run(row.message_id, Number(key.slice(row.message_id.length + 1)), row.id);
            this.database.prepare("INSERT INTO app_metadata(key, value) VALUES ('variant-slots-backfill-v1', 'done')").run();
            this.database.exec('COMMIT');
        } catch (error) {
            this.database.exec('ROLLBACK');
            throw error;
        }
    }

    assertHealthy() {
        const failures = userStateQuickCheckFailures(this.database);
        if (failures.length) throw new ChatStateError(`SQLite quick_check failed: ${JSON.stringify(failures)}`, 'DATABASE_CORRUPT', 503);
    }

    repairSearchIndexIfNeeded() {
        const indexed = Number(this.database.prepare('SELECT count(*) AS count FROM chat_message_fts').get().count);
        const current = Number(this.database.prepare('SELECT count(*) AS count FROM chat_messages').get().count);
        let valid = indexed === current;
        if (valid) {
            try { this.database.exec("INSERT INTO chat_message_fts(chat_message_fts, rank) VALUES ('integrity-check', 1)"); }
            catch { valid = false; }
        }
        if (!valid) this.database.exec("INSERT INTO chat_message_fts(chat_message_fts) VALUES ('rebuild')");
        return !valid;
    }

    rebuildSearchIndex() {
        this.database.exec("INSERT INTO chat_message_fts(chat_message_fts) VALUES ('rebuild')");
        this.repairSearchIndexIfNeeded();
        return { rebuilt: true };
    }

    #getOrCreateOwner(kind, externalKey) {
        const normalizedKind = ['character', 'group'].includes(kind) ? kind : 'orphan';
        const key = String(externalKey || 'unassigned');
        const existing = this.database.prepare('SELECT * FROM chat_owners WHERE kind = ? AND external_key = ?')
            .get(normalizedKind, key);
        if (existing) return existing;
        const id = crypto.randomUUID();
        const now = Date.now();
        this.database.prepare(`INSERT INTO chat_owners(id, kind, external_key, aliases_json, created_at, updated_at)
            VALUES (?, ?, ?, '[]', ?, ?)`).run(id, normalizedKind, key, now, now);
        return this.database.prepare('SELECT * FROM chat_owners WHERE id = ?').get(id);
    }

    resolveOwner(kind, externalKey) {
        return this.database.prepare('SELECT * FROM chat_owners WHERE kind = ? AND external_key = ?')
            .get(kind, String(externalKey || '')) || null;
    }

    renameOwner({ kind, oldKey, newKey, mutationId }) {
        const sourceKey = String(oldKey || '');
        const targetKey = String(newKey || '');
        if (!sourceKey || !targetKey) throw new ChatStateError('Both owner aliases are required.', 'INVALID_OWNER_ALIAS', 400);
        const affected = this.listChats({ kind, ownerKey: sourceKey }).map(item => item.chatId);
        const oldPaths = affected.map(id => this.#projectionPath(this.#chatRow(id)));
        const response = this.#mutation({ mutationId, payload: { action: 'owner.rename', kind, oldKey: sourceKey, newKey: targetKey }, apply: () => {
            const owner = this.resolveOwner(kind, sourceKey);
            if (!owner) return { renamed: false, chatIds: [] };
            const conflict = this.resolveOwner(kind, targetKey);
            if (conflict && conflict.id !== owner.id) throw new ChatStateError('The new owner alias already exists.', 'OWNER_ALIAS_CONFLICT', 409);
            const aliases = [...new Set([...parse(owner.aliases_json, []), sourceKey])];
            const now = Date.now();
            this.database.prepare('UPDATE chat_owners SET external_key = ?, aliases_json = ?, updated_at = ? WHERE id = ?')
                .run(targetKey, json(aliases), now, owner.id);
            this.database.prepare('UPDATE chats SET projection_dirty = 1, updated_at = ? WHERE owner_id = ? AND deleted_at IS NULL')
                .run(now, owner.id);
            for (const projectionPath of oldPaths) {
                this.database.prepare('INSERT OR REPLACE INTO chat_projection_tombstones(projection_path, created_at) VALUES (?, ?)')
                    .run(projectionPath, now);
            }
            return { renamed: true, ownerId: owner.id, chatIds: affected };
        } });
        this.#processProjectionTombstones();
        for (const chatId of affected) this.#projectSafely(chatId);
        return response;
    }

    deleteOwnerChats({ kind, ownerKey, mutationId, purge = false }) {
        const key = String(ownerKey || '');
        const payload = { action: 'owner.delete-chats', kind, ownerKey: key };
        if (purge === true) payload.purge = true;
        const response = this.#mutation({ mutationId, payload, apply: () => {
            const owner = this.resolveOwner(kind, key);
            if (!owner) return { deleted: 0, chatIds: [] };
            const rows = this.database.prepare('SELECT * FROM chats WHERE owner_id=? AND deleted_at IS NULL ORDER BY id').all(owner.id);
            const paths = rows.map(row => this.#projectionPath({ ...row, owner_key: owner.external_key }));
            const now = Date.now();
            this.database.prepare(`UPDATE chats SET deleted_at = ?, revision = revision + 1,
                projection_dirty = 1, updated_at = ? WHERE owner_id = ? AND deleted_at IS NULL`).run(now, now, owner.id);
            this.database.prepare(`UPDATE chat_owner_state SET current_chat_id = NULL,
                revision = revision + 1, updated_at = ? WHERE owner_id = ?`).run(now, owner.id);
            for (const projectionPath of paths) {
                this.database.prepare('INSERT OR REPLACE INTO chat_projection_tombstones(projection_path, created_at) VALUES (?, ?)')
                    .run(projectionPath, now);
            }
            const chatIds = rows.map(row => row.id);
            if (payload.purge) {
                for (const plan of this.#planPurgeBatch(chatIds)) {
                    if (!plan.blocked && !plan.keepForSharedBook) this.#applyPurge(plan);
                }
            }
            return { deleted: rows.length, chatIds };
        } });
        this.#processProjectionTombstones();
        return response;
    }

    #loadToken(chatId, revision) {
        // A token is scoped by the per-user secret, immutable chat ID, and exact
        // revision. Keeping it deterministic lets long-lived generation streams
        // publish the authoritative post-finalization identity without producing
        // a different snapshot on every poll.
        const payload = Buffer.from(json({ chatId, revision })).toString('base64url');
        const signature = crypto.createHmac('sha256', this.tokenSecret).update(payload).digest('base64url');
        return `${payload}.${signature}`;
    }

    #verifyLoadToken(token, chatId, revision) {
        if (typeof token !== 'string') throw new ChatLoadTokenError();
        const [payload, supplied] = token.split('.');
        if (!payload || !supplied) throw new ChatLoadTokenError();
        const expected = crypto.createHmac('sha256', this.tokenSecret).update(payload).digest('base64url');
        const a = Buffer.from(supplied);
        const b = Buffer.from(expected);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new ChatLoadTokenError();
        const decoded = parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (decoded?.chatId !== chatId || Number(decoded?.revision) !== Number(revision)) throw new ChatLoadTokenError();
    }

    #chatRow(chatId, includeDeleted = false) {
        const row = this.database.prepare(`SELECT c.*, o.kind AS owner_kind, o.external_key AS owner_key
            FROM chats c JOIN chat_owners o ON o.id = c.owner_id
            WHERE c.id = ? ${includeDeleted ? '' : 'AND c.deleted_at IS NULL'}`).get(chatId);
        if (!row) throw new ChatNotFoundError(chatId);
        return row;
    }

    #assertNoUnresolvedGeneration(chatId, companionOwnerId = null) {
        assertNoMutatingCompanionRun(this.database, chatId, companionOwnerId);
        const run = this.database.prepare(`SELECT id, status FROM multihog_generation_runs
            WHERE chat_id = ? AND status NOT IN ('finalized', 'failed', 'aborted')
            ORDER BY created_at DESC LIMIT 1`).get(chatId);
        if (run) {
            throw new ChatStateError(
                'The chat cannot be changed while its server-owned generation is unresolved.',
                'GENERATION_IN_PROGRESS',
                409,
                { runId: run.id, status: run.status },
            );
        }
    }

    #redoCount(chatId) {
        return Number(this.database.prepare('SELECT count(*) AS count FROM multihog_chat_rewind_redo WHERE chat_id = ?').get(chatId).count);
    }

    #resultForRow(row, includeMessages = true) {
        const messages = includeMessages ? this.database.prepare(`SELECT message_id, ordinal, payload_json
            FROM chat_messages WHERE chat_id = ? ORDER BY ordinal`).all(row.id).map(publicMessage) : undefined;
        const drafts = includeMessages ? this.database.prepare(`SELECT draft_id AS draftId, message_id AS messageId, mode,
            payload_json AS payloadJson, draft_revision AS revision, base_chat_revision AS baseChatRevision
            FROM chat_stream_drafts WHERE chat_id = ? ORDER BY updated_at`).all(row.id)
            .map(item => ({ ...item, payload: parse(item.payloadJson, {}), payloadJson: undefined })) : undefined;
        return {
            chatId: row.id,
            name: row.display_name,
            kind: row.kind,
            owner: { id: row.owner_id, kind: row.owner_kind, key: row.owner_key },
            metadata: parse(row.metadata_json, {}),
            revision: Number(row.revision),
            redoCount: this.#redoCount(row.id),
            parentChatId: row.parent_chat_id,
            branchMessageId: row.branch_message_id,
            deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
            messages,
            drafts,
            loadToken: this.#loadToken(row.id, Number(row.revision)),
        };
    }

    getChat(chatId, options = {}) {
        return this.#resultForRow(this.#chatRow(String(chatId || ''), options.includeDeleted === true));
    }

    listMessageVariants({ chatId, messageId }) {
        const id = String(chatId || '');
        this.#chatRow(id);
        const message = this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ? AND message_id = ?')
            .get(id, String(messageId || ''));
        if (!message) throw new ChatStateError('Message not found.', 'MESSAGE_NOT_FOUND', 404);
        const selectedVariantId = this.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
            .get(message.message_id)?.variant_id || null;
        const slots = this.database.prepare(`SELECT s.variant_id AS variantId, s.swipe_id AS swipeId
            FROM multihog_variant_slots s JOIN multihog_message_variants v ON v.id = s.variant_id
            WHERE v.chat_id = ? AND s.message_id = ? ORDER BY s.swipe_id`).all(id, message.message_id);
        return { chatId: id, messageId: message.message_id, selectedVariantId,
            variants: slots.map(slot => ({ ...slot, selected: slot.variantId === selectedVariantId })) };
    }

    findChat(kind, ownerKey, name) {
        const row = this.database.prepare(`SELECT c.*, o.kind AS owner_kind, o.external_key AS owner_key
            FROM chats c JOIN chat_owners o ON o.id = c.owner_id
            WHERE o.kind = ? AND o.external_key = ? AND c.normalized_name = ? AND c.deleted_at IS NULL`)
            .get(kind, String(ownerKey || ''), normalizeName(name));
        return row ? this.#resultForRow(row) : null;
    }

    findAnyChatByName(kind, name) {
        const rows = this.database.prepare(`SELECT c.*, o.kind AS owner_kind, o.external_key AS owner_key
            FROM chats c JOIN chat_owners o ON o.id = c.owner_id
            WHERE o.kind = ? AND c.normalized_name = ? AND c.deleted_at IS NULL`).all(kind, normalizeName(name));
        return rows.length === 1 ? this.#resultForRow(rows[0]) : null;
    }

    listChats({ kind, ownerKey, includeDeleted = false } = {}) {
        const clauses = [];
        const values = [];
        if (kind) { clauses.push('o.kind = ?'); values.push(kind); }
        if (ownerKey) { clauses.push('o.external_key = ?'); values.push(String(ownerKey)); }
        if (!includeDeleted) clauses.push('c.deleted_at IS NULL');
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        return this.database.prepare(`SELECT c.*, o.kind AS owner_kind, o.external_key AS owner_key,
            CASE WHEN os.current_chat_id = c.id THEN 1 ELSE 0 END AS is_current,
            (SELECT count(*) FROM chat_messages m WHERE m.chat_id = c.id) AS message_count
            FROM chats c JOIN chat_owners o ON o.id = c.owner_id
            LEFT JOIN chat_owner_state os ON os.owner_id = o.id ${where}
            ORDER BY is_current DESC, c.updated_at DESC`).all(...values).map(row => ({
            chatId: row.id,
            name: row.display_name,
            kind: row.kind,
            owner: { id: row.owner_id, kind: row.owner_kind, key: row.owner_key },
            revision: Number(row.revision),
            messageCount: Number(row.message_count),
            deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
            updatedAt: Number(row.updated_at),
            current: Boolean(row.is_current),
            loadToken: this.#loadToken(row.id, Number(row.revision)),
        }));
    }

    selectChat({ chatId, expectedRevision, loadToken, mutationId }) {
        const id = String(chatId || '');
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        return this.#mutation({ mutationId, chatId: id,
            payload: { action: 'chat.select', chatId: id, expectedRevision }, apply: () => {
                const row = this.#chatRow(id);
                if (Number(row.revision) !== expectedRevision) {
                    throw new ChatRevisionConflictError(expectedRevision, Number(row.revision));
                }
                const now = Date.now();
                this.database.prepare(`INSERT INTO chat_owner_state(owner_id, current_chat_id, revision, updated_at)
                    VALUES (?, ?, 1, ?) ON CONFLICT(owner_id) DO UPDATE SET current_chat_id = excluded.current_chat_id,
                    revision = chat_owner_state.revision + 1, updated_at = excluded.updated_at`).run(row.owner_id, id, now);
                return { chatId: id, selected: true };
            } });
    }

    #receipt(mutationId, requestChecksum) {
        const receipt = this.database.prepare('SELECT * FROM chat_mutation_receipts WHERE mutation_id = ?').get(mutationId);
        if (!receipt) return null;
        if (receipt.request_checksum !== requestChecksum) throw new ChatMutationReuseError();
        if (!this.redo.hasCommit(receipt.commit_sequence, mutationId)) {
            this.redo.commit(receipt.commit_sequence, mutationId, checksum(receipt.response_json));
        }
        return parse(receipt.response_json, {});
    }

    #pruneReceipts() {
        this.database.prepare('DELETE FROM chat_mutation_receipts WHERE committed_at < ?').run(Date.now() - RECEIPT_AGE_MS);
        this.database.prepare(`DELETE FROM chat_mutation_receipts WHERE mutation_id IN (
            SELECT mutation_id FROM chat_mutation_receipts ORDER BY committed_at DESC LIMIT -1 OFFSET ?
        )`).run(RECEIPT_LIMIT);
    }

    #mutation({ mutationId, chatId = null, payload, apply }) {
        if (!mutationId) throw new ChatStateError('mutationId is required.', 'REVISION_CONTRACT_REQUIRED', 428);
        this.redo.reconcileCommittedLedger(this.database);
        const requestChecksum = checksum(payload);
        this.database.exec('BEGIN IMMEDIATE');
        const sessions = RECOVERY_TABLES.map(table => ({ table, session: this.database.createSession({ table }) }));
        let response;
        let sequence;
        let committed = false;
        try {
            // Recheck under the write lock. A concurrent request may have
            // committed the same mutation after the caller's first read.
            const prior = this.#receipt(mutationId, requestChecksum);
            if (prior) {
                this.database.exec('COMMIT');
                committed = true;
                return prior;
            }
            sequence = this.redo.reserveSequence();
            response = apply(sequence);
            if (CHAT_COMMIT_ACTIONS.has(payload.action) && response?.chatId && Number.isInteger(response.revision)) {
                const operationTypes = Array.isArray(payload.operations)
                    ? [...new Set(payload.operations.map(operation => operation?.type).filter(Boolean))] : [];
                const affectedMessageIds = Array.isArray(response.affectedMessageIds)
                    ? response.affectedMessageIds : [];
                const messageId = response.messageId || response.userMessageId
                    || (affectedMessageIds.length === 1 ? affectedMessageIds[0] : null);
                recordLifecycleEvent(this.database, {
                    type: 'chat:committed', chatId: response.chatId, messageId,
                    variantId: response.variantId || null, generationId: response.runId || null,
                    chatRevision: response.revision, componentRevisions: response.componentRevisions || {},
                    mutationId, payload: {
                        action: payload.action, operationTypes,
                        affectedMessageIds: affectedMessageIds.slice(0, 32),
                        affectedMessageIdsTruncated: affectedMessageIds.length > 32,
                    },
                });
                if (response.loreChanged) recordLifecycleEvent(this.database, {
                    type: 'lore:changed', chatId: response.chatId, messageId,
                    variantId: response.variantId || null, chatRevision: response.revision,
                    mutationId, payload: { source: payload.action },
                });
            }
            const responseJson = json(response);
            const resultChecksum = checksum(responseJson);
            const now = Date.now();
            this.database.prepare(`INSERT INTO user_commit_ledger(sequence, mutation_id, domain, request_checksum,
                result_checksum, committed_at) VALUES (?, ?, 'chat', ?, ?, ?)`)
                .run(sequence, mutationId, requestChecksum, resultChecksum, now);
            this.database.prepare(`INSERT INTO chat_mutation_receipts(mutation_id, chat_id, request_checksum,
                response_json, commit_sequence, committed_at) VALUES (?, ?, ?, ?, ?, ?)`)
                .run(mutationId, chatId, requestChecksum, responseJson, sequence, now);
            this.#pruneReceipts();
            const changesets = sessions.map(item => ({ table: item.table, data: item.session.changeset() }))
                .filter(item => item.data.length > 0);
            this.testHooks.beforeRedo?.();
            this.redo.prepare(sequence, mutationId, requestChecksum, changesets);
            this.testHooks.afterRedo?.();
            this.testHooks.beforeCommit?.();
            this.database.exec('COMMIT');
            committed = true;
            this.testHooks.afterCommit?.();
        } catch (error) {
            if (!committed) this.database.exec('ROLLBACK');
            throw error;
        } finally {
            for (const item of sessions) item.session.close();
        }
        this.redo.commit(sequence, mutationId, checksum(json(response)));
        return response;
    }

    #replayCommittedRecoveryChangesets() {
        ensureMapSchema(this.database);
        this.database.enableDefensive(false);
        this.database.exec('PRAGMA foreign_keys = OFF');
        try {
            for (const frame of this.redo.committedChangesets()) {
                const ledger = this.database.prepare('SELECT mutation_id FROM user_commit_ledger WHERE sequence = ?').get(frame.sequence);
                if (ledger) {
                    if (ledger.mutation_id !== frame.mutationId) {
                        throw new ChatStateError(`Recovery sequence ${frame.sequence} conflicts with the database ledger.`,
                            'RECOVERY_LEDGER_CONFLICT', 503);
                    }
                    continue;
                }
                this.database.exec('BEGIN IMMEDIATE');
                try {
                    for (const changeset of frame.changesets) {
                        try {
                            const applied = this.database.applyChangeset(changeset.data, {
                                onConflict: () => sqliteConstants.SQLITE_CHANGESET_ABORT,
                            });
                            if (!applied) throw new Error('SQLite rejected the changeset.');
                        } catch (error) {
                            throw new Error(`${changeset.table}: ${error.message}`);
                        }
                    }
                    if (frame.changesets.some(change => change.table === 'multihog_bench_timers')) {
                        backfillBenchReturnTimes(this.database);
                    }
                    this.database.exec('COMMIT');
                } catch (error) {
                    this.database.exec('ROLLBACK');
                    throw new ChatStateError(`Could not replay acknowledged recovery change ${frame.sequence}: ${error.message}`,
                        'RECOVERY_REPLAY_FAILED', 503);
                }
            }
            const violations = this.database.prepare('PRAGMA foreign_key_check').all();
            if (violations.length) throw new ChatStateError('Recovered changes violate database relationships.',
                'RECOVERY_FOREIGN_KEY_FAILED', 503, { violations });
        } finally {
            this.database.exec('PRAGMA foreign_keys = ON');
            this.database.enableDefensive(true);
        }
        this.redo.reconcileCommittedLedger(this.database);
    }

    #freshCampaignPreferences(chatId) {
        const components = {};
        const rows = this.database.prepare(`SELECT component_name, payload, checksum FROM multihog_components
            WHERE scope_type='campaign' AND scope_id=?`).all(chatId);
        for (const row of rows) {
            const value = parse(row.payload, null);
            if (checksum(row.payload) !== row.checksum || !value || typeof value !== 'object' || Array.isArray(value)) {
                throw new ChatStateError('Fresh-chat campaign state failed verification.', 'STATE_CHECKSUM_MISMATCH', 503);
            }
            components[row.component_name] = value;
        }
        return components;
    }

    #assertFreshChatForInstall({ chatId, ownerId, expectedRevision, loadToken }) {
        const row = this.#chatRow(chatId);
        if (row.owner_id !== ownerId || row.deleted_at !== null || row.parent_chat_id || row.branch_message_id
            || Number(row.revision) !== 1) {
            // A later rename or other mutation makes the chat no longer untouched,
            // even if its current messages and campaign components are empty.
            throw new ChatStateError('The selected chat is not an eligible fresh chat.', 'CHAT_NOT_UNTOUCHED', 409);
        }
        this.#verifyLoadToken(loadToken, chatId, expectedRevision);
        if (Number(row.revision) !== Number(expectedRevision)) throw new ChatRevisionConflictError(expectedRevision, Number(row.revision));
        const metadata = parse(row.metadata_json, {});
        const progression = metadata.multihogProgression;
        if (!progression || progression.version !== 1 || typeof progression.playerId !== 'string'
            || Object.keys(metadata).some(key => key !== 'multihogProgression')) {
            throw new ChatStateError('The selected chat does not have untouched server-created provenance.', 'CHAT_NOT_UNTOUCHED', 409);
        }
        const forbidden = [
            ['chat_messages', 'chat_id'], ['chat_stream_drafts', 'chat_id'],
            ['multihog_generation_runs', 'chat_id'], ['multihog_generation_jobs', 'chat_id'],
            ['multihog_utility_runs', 'chat_id'], ['multihog_image_jobs', 'chat_id'],
            ['multihog_visual_subjects', 'chat_id'], ['multihog_message_variants', 'chat_id'],
            ['multihog_message_occupancy', 'chat_id'],
            ['multihog_migration_issues', 'chat_id'],
            ['multihog_variant_effect_sets', 'chat_id'], ['multihog_evolution_history', 'chat_id'],
            ['multihog_llm_io_log', 'chat_id'], ['multihog_chat_rewind_redo', 'chat_id'],
            ['multihog_bench_timers', 'chat_id'], ['multihog_bench_returns', 'chat_id'],
            ['multihog_bench_departures', 'chat_id'], ['multihog_rebuild_profiles', 'chat_id'],
            ['multihog_stale_waivers', 'chat_id'], ['scope_books', 'scope_id'], ['scope_state', 'scope_id'],
        ];
        for (const [table, column] of forbidden) {
            if (this.database.prepare(`SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`).get(chatId)) {
                throw new ChatStateError('The selected chat already contains campaign or generation state.', 'CHAT_NOT_UNTOUCHED', 409);
            }
        }
        if (this.database.prepare('SELECT 1 FROM documents WHERE document_type=\'multihog-campaign\' AND document_key=?').get(chatId)
            || this.database.prepare('SELECT 1 FROM lorebooks WHERE name=? COLLATE NOCASE').get(`World ${chatId}`)) {
            throw new ChatStateError('The selected chat already contains campaign state.', 'CHAT_NOT_UNTOUCHED', 409);
        }
        const components = this.#freshCampaignPreferences(chatId);
        const defaults = buildDefaultSettings();
        const schedulerDefaults = Object.fromEntries(['use24hTime', 'useDdMmYyFormat', 'initialDate', 'initialTime',
            'mapEvolutionTickScope', 'mapEvolutionTickCount', 'mapEvolutionTickRandomize'].map(key => [key, defaults[key]]));
        const campaignDefaults = [{}, narratorDefaultsForCampaign({}),
            narratorDefaultsForCampaign({ syspromptModules: defaults.syspromptModules })];
        for (const [name, value] of Object.entries(components)) {
            const keys = Object.keys(value);
            const valid = name === 'campaign-config'
                ? validNarratorDefaults(value) && campaignDefaults.some(candidate => isDeepStrictEqual(value, candidate))
                : name === 'tracker' ? keys.every(key => key === 'npcRelationshipMax'
                    && isDeepStrictEqual(value[key], NPC_CARD_DEFAULTS.npcRelationshipMax))
                    : name === 'tracker-config' ? keys.every(key => key === 'trackerPatchEnabled' && typeof value[key] === 'boolean')
                        : name === 'scheduler' ? keys.every(key => Object.hasOwn(schedulerDefaults, key)
                            && isDeepStrictEqual(value[key], schedulerDefaults[key]))
                            : false;
            if (!valid) throw new ChatStateError('The selected chat contains non-default campaign state.', 'CHAT_NOT_UNTOUCHED', 409);
        }
        return { row, components };
    }

    createChat({ spatial = false, chatId: requestedChatId, kind, ownerKey, name, metadata = {}, messages = [], mutationId,
        parentChatId = null, branchMessageId = null, preferenceSource }, worldSeed = null) {
        const reuseChatId = worldSeed?.reuseChatId || null;
        if (reuseChatId && (!UUID_PATTERN.test(reuseChatId) || (requestedChatId && requestedChatId !== reuseChatId))) {
            throw new ChatStateError('The fresh-chat reuse target is invalid.', 'INVALID_WORLD_TARGET', 400);
        }
        const chatId = reuseChatId || (UUID_PATTERN.test(requestedChatId) ? requestedChatId : crypto.randomUUID());
        const requestMessages = Array.isArray(messages) ? messages : [];
        if (reuseChatId && (spatial || preferenceSource || parentChatId || branchMessageId || requestMessages.length)) {
            throw new ChatStateError('A fresh chat can only be reused for an empty world installation.', 'CHAT_NOT_UNTOUCHED', 409);
        }
        const prepared = requestMessages.map((payload, ordinal) => ({
            messageId: UUID_PATTERN.test(payload?.message_id) ? payload.message_id : crypto.randomUUID(),
            ordinal,
            payload: { ...payload, message_id: undefined },
        }));
        // Hash only client input. Server-allocated chat/message IDs must not cause a
        // byte-for-byte retry of the same create mutation to look different.
        const worldRequest = worldSeed?.request || (worldSeed?.world ? { world: worldSeed.world } : {});
        const payload = { action: 'chat.create', chatId: UUID_PATTERN.test(requestedChatId) ? requestedChatId : null, kind, ownerKey, name, metadata,
            messages: requestMessages, parentChatId, branchMessageId, preferenceSource,
            ...(reuseChatId ? { reuseChatId, expectedChatRevision: worldSeed.expectedChatRevision, loadToken: worldSeed.loadToken } : {}),
            ...(worldSeed ? worldRequest : {}) };
        const response = this.#mutation({ mutationId, chatId, payload, apply: () => {
            const owner = this.#getOrCreateOwner(kind, ownerKey);
            let preferences, globalUpdate = null, nextRevision = 1;
            if (reuseChatId) {
                const fresh = this.#assertFreshChatForInstall({ chatId, ownerId: owner.id,
                    expectedRevision: worldSeed.expectedChatRevision, loadToken: worldSeed.loadToken });
                preferences = fresh.components;
                nextRevision = Number(fresh.row.revision) + 1;
            } else {
                const defaults = preferenceSource === undefined ? this.#defaultCampaignPreferences()
                    : { components: this.#readSourceCampaignPreferences(preferenceSource, owner.id), globalUpdate: null };
                preferences = defaults.components;
                globalUpdate = defaults.globalUpdate;
            }
            const now = Date.now();
            const multihogProgression = { version: 1, playerId: crypto.randomUUID() };
            if (reuseChatId) {
                const updated = this.database.prepare(`UPDATE chats SET display_name=?, normalized_name=?, metadata_json=?, revision=?, updated_at=?
                    WHERE id=? AND revision=?`).run(String(name || '').trim(), normalizeName(name), json({ ...metadata, multihogProgression }),
                    nextRevision, now, chatId, worldSeed.expectedChatRevision);
                if (Number(updated.changes) !== 1) throw new ChatRevisionConflictError(worldSeed.expectedChatRevision, nextRevision - 1);
            } else {
                try {
                    this.database.prepare(`INSERT INTO chats(id, owner_id, kind, display_name, normalized_name, metadata_json,
                        revision, parent_chat_id, branch_message_id, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`)
                        .run(chatId, owner.id, kind, String(name || '').trim(), normalizeName(name), json({ ...metadata, multihogProgression }),
                            parentChatId, branchMessageId, now, now);
                } catch (error) {
                    if (String(error.message).includes('UNIQUE')) {
                        throw new ChatStateError('A chat with this name already exists for this owner.', 'CHAT_NAME_CONFLICT', 409);
                    }
                    throw error;
                }
            }
            if (spatial) {
                this.database.prepare('INSERT INTO scope_state(scope_id,state_json,revision,updated_at) VALUES (?,?,1,?)')
                    .run(chatId, json({ spatial: emptyWorld() }), now);
                preferences['campaign-config'] = {
                    ...(preferences['campaign-config'] || {}),
                    syspromptModules: {
                        ...(preferences['campaign-config']?.syspromptModules || {}),
                        world_maps: true,
                    },
                };
            }
            preferences['tracker-config'] = { trackerPatchEnabled: true };
            const ids = worldSeed?.install(this.database, chatId, preferences);
            if (globalUpdate) this.#updateGlobalCatalogs(globalUpdate, mutationId, now);
            const componentRevisions = this.#initializeCampaignPreferences(chatId, preferences, mutationId, now,
                { reuse: Boolean(reuseChatId), chatRevision: nextRevision });
            for (const item of prepared) insertMessage(this.database, chatId, item.messageId, item.ordinal, item.payload, now);
            this.database.prepare(`INSERT INTO chat_owner_state(owner_id, current_chat_id, revision, updated_at)
                VALUES (?, ?, 1, ?) ON CONFLICT(owner_id) DO UPDATE SET current_chat_id = excluded.current_chat_id,
                revision = chat_owner_state.revision + 1, updated_at = excluded.updated_at`).run(owner.id, chatId, now);
            return { chatId, multihogProgression, revision: nextRevision, name: String(name || '').trim(), createdMessageIds: prepared.map(x => x.messageId),
                ...(reuseChatId ? { reused: true } : {}),
                ...(Object.keys(componentRevisions).length ? { componentRevisions } : {}), ...(ids ? { ids, loreChanged: true } : {}) };
        } });
        this.#projectSafely(response.chatId);
        return { ...response, ...this.#loadResponseIdentity(response.chatId, response.revision) };
    }

    #defaultCampaignPreferences() {
        const row = this.database.prepare(`SELECT revision, payload, checksum FROM multihog_components
            WHERE scope_type = 'global' AND scope_id = 'current' AND component_name = 'global-config'`).get();
        if (!row) return { components: {}, globalUpdate: null };
        const config = parse(row.payload);
        if (checksum(row.payload) !== row.checksum || !config || typeof config !== 'object' || Array.isArray(config)) {
            throw new ChatStateError('Global configuration failed its checksum. Chat creation was not committed.', 'STATE_CHECKSUM_MISMATCH', 503);
        }
        const scale = config.npcRelationshipMaxDefault ?? NPC_CARD_DEFAULTS.npcRelationshipMax;
        if (!validNpcCardValue('npcRelationshipMaxDefault', scale)) {
            throw new ChatStateError('The configured new-chat relationship scale is invalid.', 'INVALID_RELATIONSHIP_DEFAULT', 503);
        }
        const narrator = config.narratorDefaults === undefined ? {} : config.narratorDefaults;
        if (!validNarratorDefaults(narrator)) {
            throw new ChatStateError('The configured narrator defaults are invalid.', 'INVALID_NARRATOR_DEFAULTS', 503);
        }
        const tracker = scale === NPC_CARD_DEFAULTS.npcRelationshipMax ? {} : { npcRelationshipMax: scale };
        const cartridgeId = config.newCampaignCartridgeId;
        if (cartridgeId !== undefined && cartridgeId !== null) {
            if (typeof cartridgeId !== 'string' || !cartridgeId || cartridgeId === '__stock__') {
                throw new ChatStateError('The configured new-campaign cartridge ID is invalid.', 'INVALID_NEW_CAMPAIGN_CARTRIDGE', 503);
            }
            const cartridge = Array.isArray(config.gameCartridges)
                ? config.gameCartridges.find(item => item?.id === cartridgeId)
                : null;
            if (!cartridge) {
                throw new ChatStateError('The cartridge selected for new campaigns no longer exists.', 'CARTRIDGE_NOT_FOUND', 503);
            }
            let prepared;
            try {
                prepared = prepareNewCampaignCartridgePreferences(config, cartridge);
            } catch (error) {
                throw new ChatStateError(error.message, error.code || 'INVALID_CARTRIDGE_LOAD', 503);
            }
            const globalUpdate = prepared.globalCatalogUpdates ? {
                nextRevision: Number(row.revision) + 1,
                nextValue: { ...config, ...prepared.globalCatalogUpdates },
            } : null;
            return {
                components: {
                    tracker,
                    'campaign-config': prepared.campaignConfig,
                    scheduler: prepared.scheduler,
                },
                globalUpdate,
            };
        }
        return {
            components: {
                tracker,
                'campaign-config': narratorDefaultsForCampaign(narrator),
            },
            globalUpdate: null,
        };
    }

    #updateGlobalCatalogs({ nextValue, nextRevision }, mutationId, now) {
        const payload = json(nextValue);
        this.database.prepare(`UPDATE multihog_components
            SET revision = ?, payload = ?, checksum = ?, mutation_id = ?, updated_at = ?
            WHERE scope_type = 'global' AND scope_id = 'current' AND component_name = 'global-config'`)
            .run(nextRevision, payload, checksum(payload), mutationId, now);
        recordLifecycleEvent(this.database, { type: 'global:changed', mutationId,
            componentRevisions: { [MULTIHOG_COMPONENTS.GLOBAL_CONFIG]: nextRevision }, now });
    }

    #readSourceCampaignPreferences(preferenceSource, ownerId) {
        const { chatId, expectedRevision, loadToken } = preferenceSource || {};
        if (typeof chatId !== 'string' || !UUID_PATTERN.test(chatId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
            throw new ChatStateError('A loaded source chat is required to inherit preferences.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        this.#verifyLoadToken(loadToken, chatId, expectedRevision);
        const source = this.#chatRow(chatId);
        if (source.owner_id !== ownerId) {
            throw new ChatStateError('The source chat belongs to a different owner.', 'CHAT_PREFERENCE_SOURCE_MISMATCH', 409);
        }
        if (Number(source.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(source.revision));

        const components = {};
        const rows = this.database.prepare(`SELECT component_name, payload, checksum FROM multihog_components
            WHERE scope_type = 'campaign' AND scope_id = ? AND component_name IN ('campaign-config', 'tracker', 'scheduler', 'map')`).all(chatId);
        for (const row of rows) {
            const value = parse(row.payload);
            if (checksum(row.payload) !== row.checksum || !value || typeof value !== 'object' || Array.isArray(value)) {
                throw new ChatStateError('Source campaign configuration failed its checksum. Chat creation was not committed.', 'STATE_CHECKSUM_MISMATCH', 503);
            }
            const component = row.component_name;
            if (component === 'campaign-config') {
                // Lore scope and its legacy naming prefix belong to the source campaign.
                delete value.lorebookScopeId;
                delete value.routerCampaignPrefix;
                components[component] = value;
            } else {
                components[component] = Object.fromEntries(INHERITED_CAMPAIGN_FIELDS[component]
                    .filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
            }
        }
        return components;
    }

    /** Capture preferences once inside chat.create's recovery transaction. */
    #initializeCampaignPreferences(chatId, components, mutationId, now, { reuse = false, chatRevision = 1 } = {}) {
        const componentRevisions = {};
        const priorRows = new Map(reuse ? this.database.prepare(`SELECT component_name, revision, payload FROM multihog_components
            WHERE scope_type='campaign' AND scope_id=?`).all(chatId).map(row => [row.component_name, row]) : []);
        const insert = this.database.prepare(`INSERT INTO multihog_components(scope_type, scope_id, component_name,
            revision, payload, checksum, mutation_id, updated_at) VALUES ('campaign', ?, ?, 1, ?, ?, ?, ?)`);
        const update = this.database.prepare(`UPDATE multihog_components SET revision=revision+1, payload=?, checksum=?, mutation_id=?, updated_at=?
            WHERE scope_type='campaign' AND scope_id=? AND component_name=? AND revision=?`);
        const remove = this.database.prepare(`DELETE FROM multihog_components
            WHERE scope_type='campaign' AND scope_id=? AND component_name=? AND revision=?`);
        for (const [component, value] of Object.entries(components)) {
            const prior = priorRows.get(component);
            if (!Object.keys(value).length) {
                if (prior) {
                    const result = remove.run(chatId, component, prior.revision);
                    if (Number(result.changes) !== 1) throw new ChatStateError('Campaign component changed during installation.', 'REVISION_CONFLICT', 409);
                    componentRevisions[component] = Number(prior.revision) + 1;
                }
                continue;
            }
            const payload = json(value);
            if (prior && prior.payload === payload) continue;
            if (prior) {
                const result = update.run(payload, checksum(payload), mutationId, now, chatId, component, prior.revision);
                if (Number(result.changes) !== 1) throw new ChatStateError('Campaign component changed during installation.', 'REVISION_CONFLICT', 409);
                componentRevisions[component] = Number(prior.revision) + 1;
            } else {
                insert.run(chatId, component, payload, checksum(payload), mutationId, now);
                componentRevisions[component] = 1;
            }
        }
        if (!Object.keys(componentRevisions).length) return componentRevisions;
        recordLifecycleEvent(this.database, { type: 'campaign:changed', chatId, chatRevision,
            componentRevisions, mutationId, payload: { components: Object.keys(componentRevisions), reason: reuse ? 'world-installed' : 'chat-created' }, now });
        return componentRevisions;
    }

    #loadResponseIdentity(chatId, revision) {
        return { loadToken: this.#loadToken(chatId, revision) };
    }

    getLoadIdentity(chatId) {
        const row = this.#chatRow(String(chatId || ''));
        const revision = Number(row.revision);
        return {
            chatId: row.id,
            name: row.display_name,
            revision,
            loadToken: this.#loadToken(row.id, revision),
        };
    }

    #activeGenerationDraftMessageIds(chatId) {
        return this.database.prepare(`SELECT d.message_id AS message_id FROM chat_stream_drafts d
            JOIN multihog_generation_runs r ON r.draft_id = d.draft_id
            WHERE r.chat_id = ? AND r.status IN ('queued', 'streaming', 'awaiting_client_tool', 'barrier_failed')`)
            .all(chatId).map(row => row.message_id);
    }

    /** Generation runs keep a FK to the user message; clear it before that row can be deleted. */
    #detachMessageReferences(chatId, messageIds) {
        const ids = [...new Set((messageIds || []).map(id => String(id || '')).filter(Boolean))];
        if (!ids.length) return;
        const placeholders = ids.map(() => '?').join(', ');
        this.database.prepare(`UPDATE multihog_generation_runs SET user_message_id = NULL, updated_at = ?
            WHERE chat_id = ? AND user_message_id IN (${placeholders})`).run(Date.now(), chatId, ...ids);
        // In-flight Narrator drafts are referenced with ON DELETE SET NULL. Deleting them
        // would strip draft_id and fail the job four times with DRAFT_NOT_FOUND.
        this.database.prepare(`DELETE FROM chat_stream_drafts WHERE chat_id = ? AND message_id IN (${placeholders})
            AND draft_id NOT IN (
                SELECT draft_id FROM multihog_generation_runs
                WHERE chat_id = ? AND draft_id IS NOT NULL
                  AND status IN ('queued', 'streaming', 'awaiting_client_tool', 'barrier_failed')
            )`).run(chatId, ...ids, chatId);
    }

    #parkMessageOrdinals(chatId, finalCount = 0) {
        const range = this.database.prepare(`SELECT count(*) AS count, coalesce(max(ordinal), -1) AS max_ordinal
            FROM chat_messages WHERE chat_id = ?`).get(chatId);
        if (!Number(range.count)) return;
        const offset = Math.max(Number(range.max_ordinal), finalCount - 1) + 1;
        this.database.prepare('UPDATE chat_messages SET ordinal = ordinal + ? WHERE chat_id = ?').run(offset, chatId);
    }

    #reorder(chatId, orderedIds) {
        const current = this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ? ORDER BY ordinal')
            .all(chatId).map(row => row.message_id);
        if (orderedIds.length !== current.length || new Set(orderedIds).size !== current.length
            || current.some(id => !orderedIds.includes(id))) {
            throw new ChatStateError('Reorder must contain every current message ID exactly once.', 'INVALID_REORDER', 400);
        }
        this.#parkMessageOrdinals(chatId, orderedIds.length);
        const update = this.database.prepare('UPDATE chat_messages SET ordinal = ? WHERE chat_id = ? AND message_id = ?');
        orderedIds.forEach((id, ordinal) => update.run(ordinal, chatId, id));
    }

    #tailRewindOrdinal(chatId, operations) {
        const rows = this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ? ORDER BY ordinal').all(chatId);
        if (!rows.length) return null;
        const remainingIds = rows.map(row => row.message_id);
        let rewindFrom = rows.length;
        for (const operation of operations) {
            if (operation?.type === 'messages.clear') {
                remainingIds.length = 0;
                rewindFrom = 0;
            } else if (operation?.type === 'message.delete') {
                const messageId = String(operation.messageId || '');
                if (remainingIds.length && remainingIds.at(-1) === messageId) {
                    remainingIds.pop();
                    rewindFrom = Math.min(rewindFrom, remainingIds.length);
                }
            } else if (operation?.type === 'snapshot.replace') {
                const incoming = Array.isArray(operation.messages) ? operation.messages : [];
                if (incoming.length < remainingIds.length
                    && incoming.every((message, index) => message?.message_id === remainingIds[index])) {
                    remainingIds.length = incoming.length;
                    rewindFrom = Math.min(rewindFrom, incoming.length);
                }
            }
        }
        return rewindFrom < rows.length ? rewindFrom : null;
    }

    #assertNoSnapshotSwipeSwitch(chatId, messageId, nextPayload) {
        const selected = this.database.prepare(`SELECT m.payload_json, s.variant_id, e.effect_json
            FROM chat_messages m JOIN multihog_variant_selection s ON s.message_id = m.message_id
            JOIN multihog_variant_effect_sets e ON e.variant_id = s.variant_id
            WHERE m.chat_id = ? AND m.message_id = ?`).get(chatId, messageId);
        if (!selected) return;
        const previousSwipe = Number(parse(selected.payload_json, {})?.swipe_id ?? 0);
        const nextSwipe = Number(nextPayload?.swipe_id ?? 0);
        if (previousSwipe !== nextSwipe) {
            const effects = readVariantEffect(this.database, selected.variant_id);
            const hasEffects = Object.values(effects.components || {})
                .some(component => Object.keys(component?.fields || {}).length > 0)
                || Object.keys(effects.lore?.scopeFields || {}).length > 0
                || Object.keys(effects.lore?.entries || {}).length > 0;
            if (!hasEffects) return;
            throw new ChatStateError('This swipe owns derived state. Select its immutable variant instead of replacing the chat snapshot.',
                'VARIANT_SELECTION_REQUIRED', 409, { messageId });
        }
    }

    commitChat({ chatId, expectedRevision, mutationId, loadToken, operations }) {
        const id = String(chatId || '');
        if (!Number.isInteger(expectedRevision) || !Array.isArray(operations) || !operations.length) {
            throw new ChatStateError('A revision and non-empty operations list are required.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        const payload = { action: 'chat.commit', chatId: id, expectedRevision, operations };
        const response = this.#mutation({ mutationId, chatId: id, payload, apply: () => {
            const row = this.#chatRow(id);
            if (Number(row.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(row.revision));
            this.#assertNoUnresolvedGeneration(id);
            const now = Date.now();
            const createdMessageIds = {};
            const affectedMessageIds = new Set();
            const rememberMessage = messageId => {
                if (messageId && affectedMessageIds.size < 33) affectedMessageIds.add(messageId);
            };
            const beforeMessageIds = this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ? ORDER BY ordinal')
                .all(id).map(item => item.message_id);
            const rewindOrdinal = this.#tailRewindOrdinal(id, operations);
            const hasScenario = Boolean(parse(row.metadata_json, {})?.multihogScenario);
            if (hasScenario && beforeMessageIds.length > 0) {
                const openingId = beforeMessageIds[0];
                const removesOpening = rewindOrdinal === 0 || operations.some(operation => {
                    if (operation?.type === 'messages.clear') return true;
                    if (operation?.type === 'message.delete' && String(operation.messageId || '') === openingId) return true;
                    if (operation?.type === 'snapshot.replace' && Array.isArray(operation.messages)) {
                        return !operation.messages.some(message => String(message?.message_id || '') === openingId);
                    }
                    return false;
                });
                if (removesOpening) {
                    throw new ChatStateError(
                        'The initial adventure or character creation cannot be undone.',
                        'BASELINE_PROTECTED',
                        409,
                    );
                }
            }
            const pendingRedoSnapshot = rewindOrdinal !== null
                && operations.length === 1 && operations[0].type === 'snapshot.replace'
                ? this.#captureRewindRedoSnapshot(id, rewindOrdinal)
                : null;
            const derived = rewindOrdinal === null ? { componentRevisions: {}, loreChanged: false }
                : rewindDerivedTimeline(this.database, { chatId: id, ordinal: rewindOrdinal, now,
                    deletion: operations.length === 1 && operations[0].type === 'snapshot.replace'
                        ? { revision: expectedRevision, confirmation: operations[0].keepRewindConflicts } : null });
            let reconcileLevelUp = false;
            for (const operation of operations) {
                switch (operation?.type) {
                    case 'metadata.replace': {
                        if (!operation.metadata || typeof operation.metadata !== 'object' || Array.isArray(operation.metadata)) {
                            throw new ChatStateError('Chat metadata must be an object.', 'INVALID_METADATA', 400);
                        }
                        this.#replaceChatMetadata(id, operation.metadata);
                        break;
                    }
                    case 'metadata.patch': {
                        if (!operation.patch || typeof operation.patch !== 'object' || Array.isArray(operation.patch)
                            || Object.keys(operation.patch).some(key => ['__proto__', 'constructor', 'prototype', 'storage'].includes(key))) {
                            throw new ChatStateError('Chat metadata patch must contain valid fields.', 'INVALID_METADATA', 400);
                        }
                        const current = parse(this.database.prepare('SELECT metadata_json FROM chats WHERE id = ?').get(id).metadata_json, {});
                        const next = { ...current, ...(operation.patch || {}), multihogProgression: current.multihogProgression };
                        this.database.prepare('UPDATE chats SET metadata_json = ? WHERE id = ?').run(json(next), id);
                        break;
                    }
                    case 'level-up.replace':
                    case 'level-up.append':
                    case 'message.append': {
                        const levelUp = operation.type !== 'message.append';
                        const replacing = operation.type === 'level-up.replace';
                        if (levelUp && (!operation.levelUpUpdate || operations.length !== 1)) {
                            throw new ChatStateError('Level-up requires a single message and tracker update.', 'INVALID_OPERATION', 400);
                        }
                        const messageId = UUID_PATTERN.test(operation.messageId) ? operation.messageId : crypto.randomUUID();
                        let payload = operation.payload || {};
                        if (replacing) {
                            const targetLevel = payload.extra?.targetLevel;
                            const target = MultihogRepository.currentLevelUpPrompt(this.database, id, targetLevel ?? null);
                            const previous = parse(target?.payload_json, null);
                            if (target?.message_id !== messageId || !isLevelUpPrompt(previous, targetLevel) || typeof payload.mes !== 'string') {
                                throw new ChatStateError('The active level-up prompt changed.', 'REVISION_CONFLICT', 409);
                            }
                            payload = { ...previous, mes: payload.mes };
                            replaceMessage(this.database, id, messageId, payload, now);
                        } else {
                            const ordinal = Number(this.database.prepare('SELECT coalesce(max(ordinal), -1) + 1 AS ordinal FROM chat_messages WHERE chat_id = ?').get(id).ordinal);
                            insertMessage(this.database, id, messageId, ordinal, payload, now);
                        }
                        if (levelUp) {
                            try {
                                derived.componentRevisions.tracker = MultihogRepository.applyLevelUpMessage(this.database, {
                                    chatId: id, messageId, mutationId, payload, update: operation.levelUpUpdate, now, replacing,
                                });
                            } catch (error) {
                                if (!(error instanceof MultihogStateError)) throw error;
                                throw new ChatStateError(error.message, error.code, error.status, error.details);
                            }
                        }
                        rememberMessage(messageId);
                        if (operation.clientId) createdMessageIds[operation.clientId] = messageId;
                        break;
                    }
                    case 'level-up.reconcile':
                        if (operations.length !== 1) throw new ChatStateError('Level-up reconciliation must run alone.', 'INVALID_OPERATION', 400);
                        reconcileLevelUp = true;
                        break;
                    case 'message.replace':
                        this.#assertNoSnapshotSwipeSwitch(id, String(operation.messageId || ''), operation.payload);
                        replaceMessage(this.database, id, String(operation.messageId || ''), operation.payload || {}, now);
                        rememberMessage(String(operation.messageId || ''));
                        break;
                    case 'message.delete': {
                        const messageId = String(operation.messageId || '');
                        this.#detachMessageReferences(id, [messageId]);
                        const result = this.database.prepare('DELETE FROM chat_messages WHERE chat_id = ? AND message_id = ?')
                            .run(id, messageId);
                        if (!result.changes) throw new ChatStateError('Message not found.', 'MESSAGE_NOT_FOUND', 404);
                        rememberMessage(messageId);
                        const remaining = this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ? ORDER BY ordinal')
                            .all(id).map(item => item.message_id);
                        this.#reorder(id, remaining);
                        break;
                    }
                    case 'messages.reorder':
                        this.#reorder(id, Array.isArray(operation.messageIds) ? operation.messageIds.map(String) : []);
                        break;
                    case 'messages.clear':
                        if (operation.confirm !== 'CLEAR_CHAT') throw new ChatStateError('Explicit chat clear confirmation is required.', 'CLEAR_CONFIRMATION_REQUIRED', 400);
                        this.#detachMessageReferences(id, this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ?')
                            .all(id).map(row => row.message_id));
                        this.database.prepare('DELETE FROM chat_messages WHERE chat_id = ?').run(id);
                        break;
                    case 'snapshot.replace':
                        if (Array.isArray(operation.messages)) {
                            const existingIds = new Set(this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ?')
                                .all(id).map(row => row.message_id));
                            for (const message of operation.messages) {
                                if (existingIds.has(message?.message_id)) {
                                    this.#assertNoSnapshotSwipeSwitch(id, message.message_id, message);
                                }
                            }
                        }
                        for (const messageId of this.#replaceSnapshot(id, operation.messages, operation.metadata,
                            now, operation.allowClear === true)) rememberMessage(messageId);
                        break;
                    default:
                        throw new ChatStateError(`Unsupported chat operation: ${operation?.type}`, 'INVALID_OPERATION', 400);
                }
            }
            if (pendingRedoSnapshot) {
                this.#storeRewindRedoSnapshot(id, expectedRevision, pendingRedoSnapshot, now);
            } else {
                const afterMessageIds = this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ? ORDER BY ordinal')
                    .all(id).map(item => item.message_id);
                const sequenceChanged = afterMessageIds.length !== beforeMessageIds.length
                    || afterMessageIds.some((messageId, index) => messageId !== beforeMessageIds[index]);
                if (sequenceChanged || operations.some(op => ['message.append', 'level-up.append', 'level-up.replace', 'message.delete', 'messages.reorder', 'messages.clear'].includes(op?.type))) {
                    this.database.prepare('DELETE FROM multihog_chat_rewind_redo WHERE chat_id = ?').run(id);
                }
            }
            const nextRevision = expectedRevision + 1;
            this.database.prepare(`UPDATE chats SET revision = ?, projection_dirty = 1, updated_at = ? WHERE id = ?`)
                .run(nextRevision, now, id);
            if (reconcileLevelUp || operations.some(operation => ['message.delete', 'messages.clear', 'snapshot.replace'].includes(operation.type))) {
                const trackerRevision = MultihogRepository.clearOrphanedLevelUp(this.database, { chatId: id, mutationId, now });
                if (trackerRevision !== null) derived.componentRevisions.tracker = trackerRevision;
            }
            const rebuild = null;
            return { chatId: id, revision: nextRevision, redoCount: this.#redoCount(id), createdMessageIds,
                affectedMessageIds: [...affectedMessageIds],
                componentRevisions: derived.componentRevisions, loreChanged: derived.loreChanged,
                projection: { pending: true }, rebuild };
        } });
        this.#projectSafely(id);
        return { ...response, ...this.#loadResponseIdentity(id, response.revision), projection: this.#projectionStatus(id) };
    }

    #replaceChatMetadata(chatId, metadata) {
        // Native snapshot saves can carry metadata captured before the scenario was applied.
        const current = parse(this.database.prepare('SELECT metadata_json FROM chats WHERE id = ?').get(chatId).metadata_json, {});
        const next = { ...metadata, multihogProgression: current.multihogProgression };
        if (Object.hasOwn(current, 'multihogScenario')) next.multihogScenario = current.multihogScenario;
        this.database.prepare('UPDATE chats SET metadata_json = ? WHERE id = ?').run(json(next), chatId);
    }

    #replaceSnapshot(chatId, messages, metadata, now, allowClear) {
        if (!Array.isArray(messages)) {
            throw new ChatStateError('An empty snapshot requires explicit clear authorization.', 'EMPTY_SNAPSHOT_REJECTED', 400);
        }
        const ids = messages.map(message => String(message?.message_id || ''));
        if (ids.some(id => !UUID_PATTERN.test(id)) || new Set(ids).size !== ids.length) {
            throw new ChatStateError('Every snapshot message requires a unique stable message_id.', 'MESSAGE_ID_REQUIRED', 428);
        }
        const existing = new Map(this.database.prepare(`SELECT message_id, payload_checksum FROM chat_messages WHERE chat_id = ?`)
            .all(chatId).map(row => [row.message_id, row.payload_checksum]));
        if (!messages.length && existing.size && !allowClear) {
            throw new ChatStateError('An empty snapshot requires explicit clear authorization.', 'EMPTY_SNAPSHOT_REJECTED', 400);
        }
        const draftMessageIds = new Set(this.#activeGenerationDraftMessageIds(chatId));
        const committed = messages.filter(message => !draftMessageIds.has(String(message?.message_id || '')));
        const committedIds = committed.map(message => String(message.message_id));
        const keep = new Set(committedIds);
        const removed = [...existing.keys()].filter(currentId => !keep.has(currentId));
        const affected = removed.slice(0, 33);
        this.#detachMessageReferences(chatId, removed);
        for (const currentId of removed) {
            this.database.prepare('DELETE FROM chat_messages WHERE chat_id = ? AND message_id = ?').run(chatId, currentId);
        }
        this.#parkMessageOrdinals(chatId, committed.length);
        const place = this.database.prepare('UPDATE chat_messages SET ordinal = ? WHERE chat_id = ? AND message_id = ?');
        for (const [ordinal, message] of committed.entries()) {
            const clean = { ...message };
            delete clean.message_id;
            const serialized = json(clean);
            const messageId = committedIds[ordinal];
            if (!existing.has(messageId)) {
                insertMessage(this.database, chatId, messageId, ordinal, clean, now);
                if (affected.length < 33) affected.push(messageId);
            }
            else {
                place.run(ordinal, chatId, messageId);
                if (existing.get(messageId) !== checksum(serialized)) {
                    replaceMessage(this.database, chatId, messageId, clean, now);
                    if (affected.length < 33) affected.push(messageId);
                }
            }
        }
        if (metadata !== undefined) this.#replaceChatMetadata(chatId, metadata);
        return affected;
    }

    renameChat({ chatId, name, expectedRevision, mutationId, loadToken }) {
        const id = String(chatId || '');
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        const nextName = String(name || '').trim();
        if (!nextName) throw new ChatStateError('A chat name is required.', 'INVALID_CHAT_NAME', 400);
        const response = this.#mutation({ mutationId, chatId: id,
            payload: { action: 'chat.rename', chatId: id, name: nextName, expectedRevision }, apply: () => {
                const row = this.#chatRow(id);
                if (Number(row.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(row.revision));
                this.#assertNoUnresolvedGeneration(id);
                try {
                    this.database.prepare(`UPDATE chats SET display_name = ?, normalized_name = ?, revision = revision + 1,
                        projection_dirty = 1, updated_at = ? WHERE id = ?`)
                        .run(nextName, normalizeName(nextName), Date.now(), id);
                } catch (error) {
                    if (String(error.message).includes('UNIQUE')) throw new ChatStateError('A chat with this name already exists.', 'CHAT_NAME_CONFLICT', 409);
                    throw error;
                }
                return { chatId: id, name: nextName, revision: expectedRevision + 1 };
            } });
        this.#projectSafely(id);
        return { ...response, ...this.#loadResponseIdentity(id, response.revision), projection: this.#projectionStatus(id) };
    }

    deleteChat({ chatId, expectedRevision, mutationId, loadToken, cancelRunIds = [], purge = false }) {
        const id = String(chatId || '');
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        if (!Array.isArray(cancelRunIds) || cancelRunIds.some(value => typeof value !== 'string')) {
            throw new ChatStateError('Expected generation IDs for cancellation.', 'INVALID_CANCEL_RUN_IDS', 400);
        }
        const payload = { action: 'chat.delete', chatId: id, expectedRevision };
        // Previously queued requests only authorized recoverable deletion.
        if (purge === true) payload.purge = true;
        if (cancelRunIds.length) payload.cancelRunIds = cancelRunIds;
        const response = this.#mutation({ mutationId, chatId: id, payload, apply: () => {
            const row = this.#chatRow(id);
            if (Number(row.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(row.revision));
            const now = Date.now();
            const { confirmationRequired, cancelledRunIds } = MultihogRepository.cancelTurnsForDelete(this.database, id, cancelRunIds, now);
            if (confirmationRequired) {
                throw new ChatStateError('This chat is still generating. Cancel generation and delete the chat?',
                    'CHAT_DELETE_CONFIRMATION_REQUIRED', 409, { runIds: confirmationRequired });
            }
            this.database.prepare(`UPDATE chats SET deleted_at = ?, revision = revision + 1,
                projection_dirty = 1, updated_at = ? WHERE id = ?`).run(now, now, id);
            this.database.prepare(`INSERT OR REPLACE INTO chat_projection_tombstones(projection_path, created_at)
                VALUES (?, ?)`).run(this.#projectionPath(row), now);
            const result = { chatId: id, revision: expectedRevision + 1, deleted: true,
                ...(cancelledRunIds.length ? { cancelledRunIds } : {}) };
            if (payload.purge) {
                const plan = this.#purgePlan(id);
                if (plan.blocked) return { ...result, purged: false, retainedReason: plan.blocked };
                this.#applyPurge(plan);
                return { ...result, purged: true };
            }
            return result;
        } });
        this.#processProjectionTombstones();
        return response.purged ? response : { ...response, ...this.#loadResponseIdentity(id, response.revision) };
    }

    restoreChat({ chatId, expectedRevision, mutationId, loadToken }) {
        const id = String(chatId || '');
        if (!Number.isInteger(expectedRevision)) {
            throw new ChatStateError('Revisioned chat restore contract is required.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        const response = this.#mutation({ mutationId, chatId: id,
            payload: { action: 'chat.restore', chatId: id, expectedRevision }, apply: () => {
                const row = this.#chatRow(id, true);
                if (Number(row.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(row.revision));
                if (row.deleted_at === null) throw new ChatStateError('The chat is not deleted.', 'CHAT_NOT_DELETED', 409);
                const duplicate = this.database.prepare(`SELECT id FROM chats WHERE owner_id = ? AND normalized_name = ?
                    AND deleted_at IS NULL AND id <> ?`).get(row.owner_id, row.normalized_name, id);
                if (duplicate) throw new ChatStateError('Restore would conflict with an existing chat name.', 'CHAT_NAME_CONFLICT', 409);
                this.database.prepare(`UPDATE chats SET deleted_at = NULL, revision = revision + 1,
                    projection_dirty = 1, updated_at = ? WHERE id = ?`).run(Date.now(), id);
                return { chatId: id, revision: expectedRevision + 1, restored: true };
            } });
        this.#projectSafely(id);
        return { ...response, ...this.#loadResponseIdentity(id, response.revision) };
    }

    #captureRewindRedoSnapshot(chatId, ordinal) {
        const messages = this.database.prepare(`SELECT message_id, ordinal, payload_json, payload_checksum,
            search_text, speaker, revision, created_at, updated_at
            FROM chat_messages WHERE chat_id = ? AND ordinal >= ? ORDER BY ordinal ASC`).all(chatId, ordinal);
        if (!messages.length) return null;
        const messageIds = messages.map(row => row.message_id);
        const placeholders = messageIds.map(() => '?').join(', ');
        const variants = this.database.prepare(`SELECT id, message_id, source_run_id, payload_json, checksum, has_effects, created_at
            FROM multihog_message_variants WHERE chat_id = ? AND message_id IN (${placeholders}) ORDER BY created_at ASC`).all(chatId, ...messageIds);
        const selections = this.database.prepare(`SELECT message_id, variant_id, revision, selected_at
            FROM multihog_variant_selection WHERE message_id IN (${placeholders})`).all(...messageIds);
        const slots = this.database.prepare(`SELECT message_id, swipe_id, variant_id
            FROM multihog_variant_slots WHERE message_id IN (${placeholders})`).all(...messageIds);
        const hasOccupancy = Boolean(this.database.prepare(
            'SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'multihog_message_occupancy\'',
        ).get());
        const occupancies = hasOccupancy
            ? this.database.prepare(`SELECT message_id, variant_id, chat_id, version, kind, site_id, area_id,
                payload_json, checksum, committed_at
                FROM multihog_message_occupancy WHERE chat_id = ? AND message_id IN (${placeholders})`).all(chatId, ...messageIds)
            : [];
        const selectedOrder = this.database.prepare(`SELECT s.variant_id, m.message_id, m.ordinal
            FROM chat_messages m JOIN multihog_variant_selection s ON s.message_id = m.message_id
            WHERE m.chat_id = ? AND m.ordinal >= ? ORDER BY m.ordinal ASC`).all(chatId, ordinal);
        const selectedVariantIds = new Set(selectedOrder.map(row => row.variant_id));
        const effects = [];
        for (const row of selectedOrder) {
            const effect = readVariantEffect(this.database, row.variant_id);
            if (!effectHasContent(effect)) continue;
            effects.push({ messageId: row.message_id, variantId: row.variant_id, selected: true, effect });
        }
        for (const variant of variants) {
            if (selectedVariantIds.has(variant.id)) continue;
            const effect = readVariantEffect(this.database, variant.id);
            if (!effectHasContent(effect)) continue;
            effects.push({ messageId: variant.message_id, variantId: variant.id, selected: false, effect });
        }
        const chatRow = this.database.prepare('SELECT metadata_json FROM chats WHERE id = ?').get(chatId);
        return { messages, variants, selections, slots, occupancies, effects, metadata: parse(chatRow?.metadata_json, {}) };
    }

    #pruneRewindRedoSnapshots(chatId, newestId) {
        const rows = this.database.prepare(`SELECT id,
            length(CAST(messages_json AS BLOB)) + length(CAST(effects_json AS BLOB)) + length(CAST(metadata_json AS BLOB)) AS bytes
            FROM multihog_chat_rewind_redo WHERE chat_id = ? ORDER BY id ASC`).all(chatId);
        let totalBytes = rows.reduce((sum, row) => sum + Number(row.bytes || 0), 0);
        if (totalBytes <= REWIND_REDO_RETENTION_BYTES) return;
        const remove = this.database.prepare('DELETE FROM multihog_chat_rewind_redo WHERE id = ?');
        for (const row of rows) {
            if (totalBytes <= REWIND_REDO_RETENTION_BYTES) break;
            if (Number(row.id) === Number(newestId)) continue;
            remove.run(row.id);
            totalBytes -= Number(row.bytes || 0);
        }
    }

    #storeRewindRedoSnapshot(chatId, baseRevision, snapshot, now) {
        if (!snapshot?.messages?.length) return;
        const info = this.database.prepare(`INSERT INTO multihog_chat_rewind_redo(
            chat_id, base_revision, messages_json, effects_json, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`).run(
            chatId,
            baseRevision,
            json({ messages: snapshot.messages, variants: snapshot.variants, selections: snapshot.selections, slots: snapshot.slots, occupancies: snapshot.occupancies || [] }),
            json(snapshot.effects),
            json(snapshot.metadata),
            now,
        );
        this.#pruneRewindRedoSnapshots(chatId, Number(info.lastInsertRowid));
    }

    redoLastRewind({ chatId, expectedRevision, mutationId, loadToken }) {
        const id = String(chatId || '');
        if (!Number.isInteger(expectedRevision)) {
            throw new ChatStateError('A revision is required to redo a rewind.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        const response = this.#mutation({
            mutationId,
            chatId: id,
            payload: { action: 'chat.redo', chatId: id, expectedRevision },
            apply: () => {
                const row = this.#chatRow(id);
                if (Number(row.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(row.revision));
                this.#assertNoUnresolvedGeneration(id);
                const redoRow = this.database.prepare(`SELECT * FROM multihog_chat_rewind_redo
                    WHERE chat_id = ? ORDER BY id DESC LIMIT 1`).get(id);
                if (!redoRow) {
                    throw new ChatStateError('There is no rewound turn available to restore.', 'CHAT_REDO_EMPTY', 404);
                }
                const saved = parse(redoRow.messages_json, {});
                const savedEffects = parse(redoRow.effects_json, []);
                const savedMetadata = parse(redoRow.metadata_json, null);
                const messages = Array.isArray(saved.messages) ? saved.messages : [];
                if (!messages.length) {
                    throw new ChatStateError('The stored redo snapshot has no messages.', 'CHAT_REDO_CORRUPT', 500);
                }
                const currentBounds = this.database.prepare(`SELECT count(*) AS count, coalesce(max(ordinal), -1) AS max_ordinal
                    FROM chat_messages WHERE chat_id = ?`).get(id);
                const currentCount = Number(currentBounds.count);
                const expectedStartOrdinal = Number(currentBounds.max_ordinal) + 1;
                const ordinalsValid = messages.every((msg, index) => Number(msg.ordinal) === expectedStartOrdinal + index
                    && Number(msg.ordinal) === currentCount + index);
                if (!ordinalsValid) {
                    throw new ChatStateError('Cannot redo this turn because the chat messages changed after rewinding.',
                        'CHAT_REDO_CONFLICT', 409);
                }
                const messageIds = messages.map(msg => msg.message_id);
                const messagePlaceholders = messageIds.map(() => '?').join(', ');
                if (this.database.prepare(`SELECT 1 FROM chat_messages WHERE message_id IN (${messagePlaceholders}) LIMIT 1`).get(...messageIds)) {
                    throw new ChatStateError('Cannot redo this turn because the chat messages changed after rewinding.',
                        'CHAT_REDO_CONFLICT', 409);
                }
                const savedVariants = Array.isArray(saved.variants) ? saved.variants : [];
                if (savedVariants.length) {
                    const variantIds = savedVariants.map(variant => variant.id);
                    const variantPlaceholders = variantIds.map(() => '?').join(', ');
                    if (this.database.prepare(`SELECT 1 FROM multihog_message_variants WHERE id IN (${variantPlaceholders}) LIMIT 1`).get(...variantIds)) {
                        throw new ChatStateError('Cannot redo this turn because the chat messages changed after rewinding.',
                            'CHAT_REDO_CONFLICT', 409);
                    }
                }
                const savedSelections = Array.isArray(saved.selections) ? saved.selections : [];
                const variantById = new Map(savedVariants.map(variant => [variant.id, variant]));
                const effectVariantIds = new Set(Array.isArray(savedEffects) ? savedEffects.map(entry => entry.variantId) : []);
                for (const sel of savedSelections) {
                    const savedVariant = variantById.get(sel.variant_id);
                    if (Number(savedVariant?.has_effects) === 1 && !effectVariantIds.has(sel.variant_id)) {
                        throw new ChatStateError('The stored redo snapshot is missing derived-state records.', 'CHAT_REDO_CORRUPT', 500);
                    }
                }
                const now = Date.now();
                const insertMessage = this.database.prepare(`INSERT INTO chat_messages(
                    message_id, chat_id, ordinal, payload_json, payload_checksum,
                    search_text, speaker, revision, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
                for (const msg of messages) {
                    insertMessage.run(
                        msg.message_id, id, msg.ordinal, msg.payload_json, msg.payload_checksum,
                        msg.search_text || '', msg.speaker || '', msg.revision || 1, msg.created_at || now, now,
                    );
                }
                const insertVariant = this.database.prepare(`INSERT INTO multihog_message_variants(
                    id, chat_id, message_id, source_run_id, payload_json, checksum, has_effects, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`);
                for (const variant of savedVariants) {
                    const runExists = variant.source_run_id
                        ? Boolean(this.database.prepare('SELECT 1 FROM multihog_generation_runs WHERE id = ?').get(variant.source_run_id))
                        : false;
                    insertVariant.run(
                        variant.id, id, variant.message_id, runExists ? variant.source_run_id : null,
                        variant.payload_json, variant.checksum, variant.created_at || now,
                    );
                }
                const insertSelection = this.database.prepare(`INSERT INTO multihog_variant_selection(
                    message_id, variant_id, revision, selected_at
                ) VALUES (?, ?, ?, ?)`);
                for (const sel of savedSelections) {
                    insertSelection.run(sel.message_id, sel.variant_id, sel.revision || 1, now);
                }
                const insertSlot = this.database.prepare(`INSERT INTO multihog_variant_slots(
                    message_id, swipe_id, variant_id
                ) VALUES (?, ?, ?)`);
                for (const slot of saved.slots || []) {
                    insertSlot.run(slot.message_id, slot.swipe_id, slot.variant_id);
                }
                if (Array.isArray(saved.occupancies) && saved.occupancies.length) {
                    const insertOccupancy = this.database.prepare(`INSERT INTO multihog_message_occupancy(
                        message_id, variant_id, chat_id, version, kind, site_id, area_id, payload_json, checksum, committed_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
                    for (const occ of saved.occupancies) {
                        insertOccupancy.run(
                            occ.message_id, occ.variant_id, occ.chat_id, occ.version, occ.kind,
                            occ.site_id ?? null, occ.area_id ?? null, occ.payload_json, occ.checksum, occ.committed_at || now,
                        );
                    }
                }
                const componentRevisions = {};
                let loreChanged = false;
                for (const entry of savedEffects) {
                    if (entry.selected !== false) {
                        let applied;
                        try {
                            applied = applyDerivedEffectState(this.database, {
                                chatId: id,
                                outgoing: null,
                                incoming: entry.effect,
                                allowAlreadyReverted: false,
                                now,
                            });
                        } catch (error) {
                            if (error.code !== 'VARIANT_EFFECT_CONFLICT') throw error;
                            throw new ChatStateError(
                                'Cannot redo this turn because campaign state changed after rewinding.',
                                'CHAT_REDO_CONFLICT',
                                409,
                                error.details,
                            );
                        }
                        Object.assign(componentRevisions, applied.componentRevisions);
                        loreChanged ||= applied.loreChanged;
                    }
                    writeBranchVariantEffect(this.database, {
                        chatId: id,
                        variantId: entry.variantId,
                        effect: entry.effect,
                        now,
                    });
                }
                if (savedMetadata && typeof savedMetadata === 'object' && !Array.isArray(savedMetadata)) {
                    this.#replaceChatMetadata(id, savedMetadata);
                }
                const restoredMetadata = parse(this.database.prepare('SELECT metadata_json FROM chats WHERE id = ?').get(id).metadata_json, {});
                this.database.prepare('DELETE FROM multihog_chat_rewind_redo WHERE id = ?').run(redoRow.id);
                const nextRevision = expectedRevision + 1;
                this.database.prepare('UPDATE chats SET revision = ?, projection_dirty = 1, updated_at = ? WHERE id = ?')
                    .run(nextRevision, now, id);
                return {
                    chatId: id,
                    revision: nextRevision,
                    redoCount: this.#redoCount(id),
                    messages: messages.map(publicMessage),
                    metadata: restoredMetadata,
                    affectedMessageIds: messageIds,
                    componentRevisions,
                    loreChanged,
                    projection: { pending: true },
                };
            },
        });
        this.#projectSafely(id);
        return { ...response, ...this.#loadResponseIdentity(id, response.revision), projection: this.#projectionStatus(id) };
    }

    #purgePlan(id) {
        const db = this.database;
        const row = db.prepare(`SELECT c.id AS chatId, c.display_name AS name, o.external_key AS owner,
            c.kind, c.deleted_at AS deletedAt, c.revision,
            (SELECT count(*) FROM chat_messages WHERE chat_id=c.id) AS messages,
            (SELECT count(*) FROM campaign_history WHERE campaign_key=c.id) AS history,
            (SELECT count(*) FROM campaign_redo WHERE campaign_key=c.id) AS redo,
            (SELECT count(*) FROM multihog_evolution_history WHERE chat_id=c.id) AS evolution
            FROM chats c JOIN chat_owners o ON o.id=c.owner_id WHERE c.id=?`).get(id);
        if (!row?.deletedAt) throw new ChatStateError('Only deleted chats can be purged.', 'CHAT_NOT_DELETED', 409);
        const child = db.prepare('SELECT id FROM chats WHERE parent_chat_id=? LIMIT 1').get(id);
        if (child) return { ...row, blocked: 'A branch still depends on this chat.', child: child.id };

        // Only a private, chat-owned scope can be removed. Redirects and aliases
        // may outlive this chat, even if they have just one scope_books binding.
        const conflict = db.prepare(`SELECT 1 FROM multihog_components
            WHERE scope_type='campaign' AND component_name='campaign-config' AND (
                (scope_id=? AND coalesce(nullif(json_extract(payload,'$.lorebookScopeId'),''),scope_id)<>?)
                OR (scope_id<>? AND trim(json_extract(payload,'$.lorebookScopeId'))=? COLLATE NOCASE))
            UNION ALL SELECT 1 FROM multihog_world_simulations WHERE id=? COLLATE NOCASE`).get(id, id, id, id, id);
        if (conflict) return { ...row, blocked: 'The lore scope is shared or redirected.' };

        const components = db.prepare(`SELECT component_name AS name, revision FROM multihog_components
            WHERE scope_type='campaign' AND scope_id=? ORDER BY component_name`).all(id);
        const scope = db.prepare('SELECT revision FROM scope_state WHERE scope_id=?').get(id);
        const loreHistory = db.prepare('SELECT count(*) AS n FROM lore_change_sets WHERE scope_id=?').get(id).n;
        const books = db.prepare(`SELECT b.id, b.name, b.revision,
            (SELECT count(*) FROM entries WHERE lorebook_id=b.id) AS entries,
            (SELECT count(*) FROM map_sites m JOIN entries e ON e.id=m.entry_id WHERE e.lorebook_id=b.id) AS maps,
            EXISTS(SELECT 1 FROM scope_books x WHERE x.lorebook_id=b.id AND x.scope_id<>s.scope_id) AS shared,
            (SELECT count(*) FROM scope_books x WHERE x.lorebook_id=b.id) AS owners
            FROM scope_books s JOIN lorebooks b ON b.id=s.lorebook_id WHERE s.scope_id=? ORDER BY b.id`).all(id);
        for (const book of books) {
            if (book.shared) continue;
            const referenced = db.prepare(`SELECT 1 FROM scope_state s, json_each(s.state_json, '$.campaignBooks') j
                WHERE s.scope_id<>? AND j.value=? COLLATE NOCASE LIMIT 1`).get(id, book.name);
            const filename = sanitize(`${book.name}.json`);
            if (referenced || fs.existsSync(path.join(this.directories.worlds || path.join(this.userRoot, 'worlds'), filename))) {
                return { ...row, blocked: 'A lorebook has another reference or a conflicting World Info file.' };
            }
        }
        const related = db.prepare(`SELECT
            (SELECT count(*) FROM chat_stream_drafts WHERE chat_id=$id) AS drafts,
            (SELECT count(*) FROM multihog_chat_rewind_redo WHERE chat_id=$id) AS rewinds,
            (SELECT count(*) FROM multihog_message_variants WHERE chat_id=$id) AS variants,
            (SELECT count(*) FROM multihog_chronicle_accounts WHERE chat_id=$id) AS chronicles,
            (SELECT count(*) FROM multihog_generation_runs WHERE chat_id=$id) AS generations,
            (SELECT count(*) FROM multihog_generation_jobs WHERE chat_id=$id) AS jobs,
            (SELECT count(*) FROM multihog_utility_runs WHERE chat_id=$id) AS utilities,
            (SELECT count(*) FROM multihog_image_jobs WHERE chat_id=$id) AS images,
            (SELECT count(*) FROM multihog_visual_subjects WHERE chat_id=$id) AS subjects,
            (SELECT count(*) FROM multihog_llm_io_log WHERE chat_id=$id) AS logs,
            (SELECT count(*) FROM multihog_bench_timers WHERE chat_id=$id) AS timers,
            (SELECT count(*) FROM multihog_spectator_sessions WHERE chat_id=$id) AS sessions`).get({ $id: id });
        const plan = { ...row, components, scopeRevision: scope?.revision ?? null, loreHistory, books, related };
        return { ...plan, token: checksum(plan) };
    }

    #planPurgeBatch(ids) {
        // Evaluate the whole set before detaching anything. Keep one binding
        // when all owners of a shared book would otherwise disappear together.
        const removing = new Map();
        return ids.map(id => {
            const plan = this.#purgePlan(id);
            if (plan.blocked) return plan;
            const shared = plan.books.filter(book => book.shared);
            if (shared.some(book => removing.get(book.id) === book.owners - 1)) {
                return { ...plan, keepForSharedBook: true };
            }
            for (const book of shared) removing.set(book.id, (removing.get(book.id) || 0) + 1);
            return plan;
        });
    }

    previewDeletedCampaigns() {
        const rows = this.database.prepare('SELECT id FROM chats WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id').all();
        return this.#planPurgeBatch(rows.map(row => row.id));
    }

    purgeDeletedCampaigns({ campaigns, mutationId, confirm }) {
        if (confirm !== 'PURGE_SELECTED' || !Array.isArray(campaigns) || !campaigns.length
            || campaigns.some(item => !item?.chatId || typeof item.token !== 'string')
            || new Set(campaigns.map(item => item.chatId)).size !== campaigns.length) {
            throw new ChatStateError('Select and confirm deleted campaigns.', 'PURGE_CONFIRMATION_REQUIRED', 400);
        }
        return this.#mutation({ mutationId, payload: { action: 'chat.purge-selected', campaigns }, apply: () => {
            const plans = campaigns.map(({ chatId, token }) => {
                const plan = this.#purgePlan(chatId);
                if (plan.blocked || token !== plan.token) {
                    throw new ChatStateError('Review the changed campaign list.', 'STALE_PURGE', 409);
                }
                return plan;
            });
            for (const plan of plans) this.#applyPurge(plan);
            return { purged: plans.map(plan => plan.chatId) };
        } });
    }

    purgeChat({ chatId, mutationId, confirm }) {
        const id = String(chatId || '');
        if (confirm !== `PURGE-${id}`) throw new ChatStateError('Exact purge confirmation is required.', 'PURGE_CONFIRMATION_REQUIRED', 400);
        return this.#mutation({ mutationId, chatId: id, payload: { action: 'chat.purge', chatId: id }, apply: () => {
            const plan = this.#purgePlan(id);
            if (plan.child) throw new ChatStateError(plan.blocked, 'CHAT_HAS_BRANCHES', 409, { childChatId: plan.child });
            if (plan.blocked) throw new ChatStateError(plan.blocked, 'SHARED_SCOPE', 409);
            this.#applyPurge(plan);
            return { chatId: id, purged: true };
        } });
    }

    #applyPurge({ chatId: id, books }) {
        const db = this.database;
        // Capture only this chat's content-addressed data. Other campaigns and
        // branches may hold the same checksums in either undo or redo.
        const history = db.prepare(`SELECT memo_checksum, map_checksum FROM campaign_history WHERE campaign_key=?
            UNION SELECT memo_checksum, map_checksum FROM campaign_redo WHERE campaign_key=?`).all(id, id);
        const effects = db.prepare('SELECT DISTINCT checksum FROM multihog_variant_effect_sets WHERE chat_id=?').all(id);
        db.prepare('DELETE FROM multihog_mutation_receipts WHERE scope_type=? AND scope_id=?').run('campaign', id);
        db.prepare('DELETE FROM multihog_components WHERE scope_type=? AND scope_id=?').run('campaign', id);
        db.prepare('DELETE FROM multihog_lifecycle_events WHERE chat_id=?').run(id);
        db.prepare('DELETE FROM campaign_history WHERE campaign_key=?').run(id);
        db.prepare('DELETE FROM campaign_redo WHERE campaign_key=?').run(id);
        db.prepare('DELETE FROM lore_change_sets WHERE scope_id=?').run(id);
        db.prepare('DELETE FROM mutation_receipts WHERE scope_id=?').run(id);
        db.prepare('DELETE FROM scope_books WHERE scope_id=?').run(id);
        db.prepare('DELETE FROM scope_state WHERE scope_id=?').run(id);
        for (const book of books) {
            if (book.shared) {
                if (!db.prepare('SELECT 1 FROM scope_books WHERE lorebook_id=?').get(book.id)) {
                    throw new ChatStateError('Keep at least one owner of a shared book.', 'SHARED_BOOK', 409);
                }
                continue;
            }
            db.prepare('DELETE FROM lorebooks WHERE id=?').run(book.id);
        }
        db.prepare('UPDATE chat_owner_state SET current_chat_id=NULL, revision=revision+1, updated_at=? WHERE current_chat_id=?')
            .run(Date.now(), id);
        db.prepare('DELETE FROM chats WHERE id=?').run(id);
        const dropHistory = db.prepare(`DELETE FROM history_blobs WHERE checksum=$hash
            AND NOT EXISTS (SELECT 1 FROM campaign_history WHERE memo_checksum=$hash OR map_checksum=$hash)
            AND NOT EXISTS (SELECT 1 FROM campaign_redo WHERE memo_checksum=$hash OR map_checksum=$hash)`);
        for (const hash of new Set(history.flatMap(row => [row.memo_checksum, row.map_checksum]))) {
            if (hash) dropHistory.run({ $hash: hash });
        }
        const dropEffect = db.prepare(`DELETE FROM multihog_variant_effect_blobs WHERE checksum=$hash
            AND NOT EXISTS (SELECT 1 FROM multihog_variant_effect_sets WHERE checksum=$hash)`);
        for (const { checksum } of effects) {
            if (checksum) dropEffect.run({ $hash: checksum });
        }
    }

    branchChat({ sourceChatId, throughMessageId, throughVariantId, name, mutationId, targetChatId, expectedRevision, loadToken,
        branchMessagePayload, simulationCopy = false }) {
        const source = this.#chatRow(String(sourceChatId || ''), true);
        if (!Number.isInteger(expectedRevision)) {
            throw new ChatStateError('A source revision is required to create a branch.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        this.#verifyLoadToken(loadToken, source.id, expectedRevision);
        if (!UUID_PATTERN.test(targetChatId)) throw new ChatStateError('An immutable target chat UUID is required.', 'TARGET_CHAT_ID_REQUIRED', 428);
        const targetId = targetChatId;
        const targetScopeId = targetId;
        const response = this.#mutation({ mutationId, chatId: targetId,
            payload: { action: 'chat.branch', sourceChatId, targetId, throughMessageId, throughVariantId, name, targetScopeId,
                expectedRevision, branchMessagePayload, ...(simulationCopy === true && { simulationCopy }) }, apply: () => {
                const liveSource = this.#chatRow(source.id);
                if (Number(liveSource.revision) !== expectedRevision) {
                    throw new ChatRevisionConflictError(expectedRevision, Number(liveSource.revision));
                }
                this.#assertNoUnresolvedGeneration(source.id);
                const owner = this.database.prepare('SELECT * FROM chat_owners WHERE id = ?').get(source.owner_id);
                const sourceMessages = this.database.prepare(`SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY ordinal`).all(source.id);
                const boundary = throughMessageId ? sourceMessages.findIndex(row => row.message_id === throughMessageId) : sourceMessages.length - 1;
                const emptyWorld = simulationCopy === true && !sourceMessages.length && !throughMessageId && !throughVariantId && !branchMessagePayload;
                if (boundary < 0 && !emptyWorld) throw new ChatStateError('Branch message not found.', 'MESSAGE_NOT_FOUND', 404);
                const boundaryMessage = sourceMessages[boundary];
                const selectedBoundary = emptyWorld ? null : this.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?').get(boundaryMessage.message_id);
                const boundaryVariantId = throughVariantId || selectedBoundary?.variant_id;
                const boundaryVariant = emptyWorld ? null : this.database.prepare(`SELECT v.payload_json, slot.swipe_id FROM multihog_message_variants v
                    JOIN multihog_variant_slots slot ON slot.variant_id = v.id WHERE v.id = ? AND v.chat_id = ? AND v.message_id = ?`)
                    .get(boundaryVariantId, source.id, boundaryMessage.message_id);
                if (!emptyWorld && !boundaryVariant) throw new ChatStateError('Branch variant not found.', 'MESSAGE_VARIANT_NOT_FOUND', 404);
                const boundaryPayload = emptyWorld ? null : boundaryVariantId === selectedBoundary?.variant_id
                    ? parse(boundaryMessage.payload_json, {}) : { ...parse(boundaryVariant.payload_json, {}),
                        swipes: parse(boundaryMessage.payload_json, {}).swipes,
                        swipe_info: parse(boundaryMessage.payload_json, {}).swipe_info, swipe_id: Number(boundaryVariant.swipe_id) };
                if (branchMessagePayload) for (const key of ['mes', 'is_user', 'is_system', 'swipe_id', 'swipes']) {
                    if (Object.hasOwn(branchMessagePayload, key) && json(branchMessagePayload[key]) !== json(boundaryPayload[key])) {
                        throw new ChatStateError('The branch boundary no longer matches its selected variant.', 'BRANCH_VARIANT_CONFLICT', 409);
                    }
                }
                const now = Date.now();
                const baseline = captureBranchBaseline(this.database, { chatId: source.id, boundary, boundaryVariantId, now });
                const branchMetadata = { ...parse(source.metadata_json, {}),
                    main_chat_ref: { chatId: source.id, label: source.display_name } };
                delete branchMetadata.simulation_source;
                if (simulationCopy === true) branchMetadata.simulation_source = branchMetadata.main_chat_ref;
                this.database.prepare(`INSERT INTO chats(id, owner_id, kind, display_name, normalized_name, metadata_json,
                    revision, parent_chat_id, branch_message_id, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`)
                    .run(targetId, owner.id, source.kind, name, normalizeName(name), json(branchMetadata),
                        source.id, boundaryMessage?.message_id || null, now, now);
                const copiedMessages = sourceMessages.slice(0, boundary + 1);
                const messageMap = Object.fromEntries(copiedMessages.map(row => [row.message_id, crypto.randomUUID()]));
                const clonedLore = cloneBranchState(this.database, { baseline, targetChatId: targetId,
                    name, mutationId, messageMap, now, createMessages: remap => {
                        for (const [ordinal, row] of copiedMessages.entries()) {
                            const original = ordinal === boundary ? boundaryPayload : parse(row.payload_json, {});
                            const messagePayload = ordinal === boundary && branchMessagePayload
                                ? { ...original, ...branchMessagePayload,
                                    extra: { ...(original.extra || {}), ...(branchMessagePayload.extra || {}) } } : original;
                            insertMessage(this.database, targetId, messageMap[row.message_id], ordinal, remap(messagePayload), now);
                        }
                    } });
                const rebuild = null;
                const componentRevisions = Object.fromEntries(this.database.prepare(`SELECT component_name FROM multihog_components
                    WHERE scope_type = 'campaign' AND scope_id = ?`).all(targetId).map(row => [row.component_name, 1]));
                recordLifecycleEvent(this.database, { type: 'campaign:changed', chatId: targetId, chatRevision: 1,
                    componentRevisions, mutationId, payload: { parentChatId: source.id, branchMessageId: boundaryMessage?.message_id || null }, now });
                recordLifecycleEvent(this.database, { type: 'lore:changed', chatId: targetId, chatRevision: 1,
                    mutationId, payload: { scopeId: targetScopeId, affectedIds: Object.values(clonedLore.entryMap).slice(0, 100),
                        affectedCount: Object.keys(clonedLore.entryMap).length, reason: 'branch' }, now });
                return { chatId: targetId, revision: 1, parentChatId: source.id, ...(simulationCopy === true && { kind: source.kind, name }),
                    lorebookScopeId: clonedLore.scopeId, bookIdMap: clonedLore.bookMap,
                    entryIdMap: clonedLore.entryMap, visualSubjectIdMap: clonedLore.subjectMap, rebuild, projection: { pending: true } };
            } });
        this.#projectSafely(targetId);
        return { ...response, ...this.#loadResponseIdentity(targetId, 1) };
    }

    #captureGenerationInputRevisions(chatId, chatRevision, profileRevision) {
        const revisions = { chat: Number(chatRevision), profile: Number(profileRevision || 0) };
        for (const component of Object.values(MULTIHOG_COMPONENTS)) revisions[component] = 0;
        const rows = this.database.prepare(`SELECT component_name, revision FROM multihog_components
            WHERE (scope_type = 'global' AND scope_id = 'current')
               OR (scope_type = 'campaign' AND scope_id = ?)`).all(chatId);
        for (const row of rows) revisions[row.component_name] = Number(row.revision);
        const campaignConfig = this.database.prepare(`SELECT payload FROM multihog_components
            WHERE scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config'`).get(chatId);
        const scopeId = String(parse(campaignConfig?.payload, {})?.lorebookScopeId || chatId);
        const scope = this.database.prepare('SELECT revision FROM scope_state WHERE scope_id = ?').get(scopeId);
        revisions.loreScope = Number(scope?.revision || 0);
        return revisions;
    }

    /**
     * A failed Narrator with no committed reply must not brick the next send.
     * Required jobs after a selected variant still close the turn barrier.
     */
    #abortUncommittedFailedRuns(chatId, now) {
        const failed = this.database.prepare(`SELECT j.id, j.kind, j.run_id, j.error_json, r.selected_variant_id,
            json_extract(r.prompt_snapshot_json, '$.mode') AS run_mode
            FROM multihog_generation_jobs j
            JOIN multihog_generation_runs r ON r.id = j.run_id
            WHERE j.chat_id = ? AND j.required = 1 AND j.status = 'failed' ORDER BY j.created_at`).all(chatId);
        const uncommittedRunIds = [...new Set(failed
            .filter(row => !row.selected_variant_id && row.run_mode !== 'manual')
            .map(row => row.run_id))];
        for (const runId of uncommittedRunIds) {
            this.database.prepare(`UPDATE multihog_generation_runs SET status = 'aborted', updated_at = ?
                WHERE id = ? AND selected_variant_id IS NULL
                AND status IN ('queued', 'streaming', 'awaiting_client_tool', 'barrier_failed')`).run(now, runId);
            releaseAbortedNarratorToolEffects(this.database, runId);
            this.database.prepare(`UPDATE multihog_generation_jobs SET status = 'cancelled', lease_token = NULL,
                lease_expires_at = NULL, updated_at = ?, completed_at = ? WHERE run_id = ?
                AND status IN ('queued', 'running', 'waiting_retry', 'awaiting_client_tool', 'failed')`).run(now, now, runId);
            const draft = this.database.prepare('SELECT draft_id FROM multihog_generation_runs WHERE id = ?').get(runId);
            if (draft?.draft_id) {
                this.database.prepare('DELETE FROM chat_stream_drafts WHERE draft_id = ?').run(draft.draft_id);
            }
        }
        return failed
            .filter(row => row.selected_variant_id || !uncommittedRunIds.includes(row.run_id))
            .map(row => ({
                id: row.id, runId: row.run_id, kind: row.kind, error: parse(row.error_json, {}),
            }));
    }

    /** Queue a durable manual Tracker task without appending or regenerating any chat message. */
    queueTrackerTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision, options = {} }) {
        return this.#queueManualTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision,
            kind: 'state-tracker', intent: validateManualTrackerOptions(options) });
    }

    queueEvolutionTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision, agentProfileIds, options = {} }) {
        return this.#queueManualTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision,
            agentProfileIds, kind: 'map-evolution', intent: validateManualEvolutionOptions(options) });
    }

    queueLorebookTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision, options = {} }) {
        return this.#queueManualTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision,
            kind: 'lorebook-agent', intent: validateManualLorebookOptions(options) });
    }

    queueUpdaterTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision, agentProfileIds = {}, options = {} }) {
        return this.#queueManualTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision,
            agentProfileIds, kind: 'map-updater', intent: validateManualUpdaterOptions(options) });
    }

    queueWorldTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision, options = {} }) {
        return this.#queueManualTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision,
            kind: 'world-progression', intent: validateManualWorldOptions(options) });
    }

    queueArchitectTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision, options = {} }) {
        return this.#queueManualTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision,
            kind: 'map-architect', intent: validateManualArchitectOptions(options) });
    }

    resolveBiographyCharacter({ chatId, expectedRevision, mutationId, loadToken, externalKey }) {
        if (typeof externalKey !== 'string' || !externalKey.trim() || externalKey.length > 512
            || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
            throw new ChatStateError('A native card alias and loaded revision are required.', 'CHARACTER_REFERENCE_REQUIRED', 428);
        }
        const id = String(chatId || '');
        return this.#mutation({ mutationId, chatId: id, payload: { action: 'character.reference', chatId: id, expectedRevision, externalKey },
            apply: () => {
                this.#verifyLoadToken(loadToken, id, expectedRevision);
                const chat = this.#chatRow(id);
                if (Number(chat.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(chat.revision));
                const card = inspectBiographyCharacter(this.directories, externalKey);
                const key = externalKey.replace(/\.png$/i, '');
                const owners = this.database.prepare("SELECT id FROM chat_owners WHERE kind = 'character' AND external_key IN (?, ?)").all(key, `${key}.png`);
                if (owners.length > 1) throw new ChatStateError('Character owner aliases are ambiguous.', 'CHARACTER_CARD_OWNER_AMBIGUOUS', 409);
                const owner = owners[0] || this.#getOrCreateOwner('character', key);
                return { id: owner.id, name: card.name, checksum: card.checksum };
            } });
    }

    resolveVisualSubject({ chatId, expectedRevision, loadToken, selector, mutationId }) {
        return this.#mutation({ mutationId, chatId, payload: { action: 'visual.subject.resolve', chatId, expectedRevision, selector }, apply: () => {
            this.#verifyLoadToken(loadToken, chatId, expectedRevision);
            const chat = this.#chatRow(chatId);
            if (chat.revision !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, chat.revision);
            const subject = registerVisualSubject(this.database, chatId, selector);
            const visual = this.database.prepare(`SELECT revision FROM multihog_components WHERE scope_type = 'campaign'
                AND scope_id = ? AND component_name = 'visual'`).get(chatId);
            return { chatId, chatRevision: chat.revision, subject, visualRevision: Number(visual?.revision || 0) };
        } });
    }

    readNpcCreationTarget({ chatId, expectedRevision, loadToken, bookName }) {
        this.#verifyLoadToken(loadToken, chatId, expectedRevision);
        const chat = this.#chatRow(chatId);
        if (chat.revision !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, chat.revision);
        let target;
        if (bookName === null || bookName === undefined) {
            target = resolveCampaignNpcTarget(this.database, chatId);
        } else {
            const book = this.database.prepare('SELECT id FROM lorebooks WHERE name = ? COLLATE NOCASE').get(String(bookName));
            target = book ? { bookId: Number(book.id) } : { newBookName: bookName };
        }
        return { chatId, chatRevision: chat.revision, ...inspectNpcDestination(this.database, chatId, target) };
    }

    validateLoadedChat({ chatId, expectedRevision, loadToken }) {
        this.#verifyLoadToken(loadToken, chatId, expectedRevision);
        const chat = this.#chatRow(chatId);
        if (chat.revision !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, chat.revision);
        return { chatId, revision: chat.revision };
    }

    readNpcEditorEntry({ chatId, expectedRevision, loadToken, entryId }) {
        const chat = this.validateLoadedChat({ chatId, expectedRevision, loadToken });
        return { chatId, chatRevision: chat.revision, ...readScopedNpcEntry(this.database, chatId, entryId) };
    }

    commitNpcEditorEntry({ chatId, expectedRevision, loadToken, entryId, expectedEntryRevision,
        expectedBookRevision, expectedScopeRevision, content = '', fields, label, fullEntry = false, mutationId }, lore) {
        const trimmedLabel = label === undefined ? undefined : (typeof label === 'string' ? label.trim() : null);
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1
            || ![expectedEntryRevision, expectedBookRevision].every(value => Number.isSafeInteger(value) && value > 0)
            || !Number.isSafeInteger(expectedScopeRevision) || expectedScopeRevision < 0
            || typeof content !== 'string' || content.length > 64_000 || typeof fullEntry !== 'boolean'
            || (label !== undefined && (!trimmedLabel || trimmedLabel.length > 200))
            || (fullEntry && fields !== undefined)) throw new ChatStateError('A loaded revisioned NPC edit is required.', 'REVISION_CONTRACT_REQUIRED', 428);
        const payload = { action: 'npc.entry.edit', chatId, expectedRevision, entryId, expectedEntryRevision, expectedBookRevision, expectedScopeRevision, content, ...(fields === undefined ? {} : { fields }), ...(trimmedLabel === undefined ? {} : { label: trimmedLabel }), ...(fullEntry ? { fullEntry } : {}) };
        return this.#mutation({ mutationId, chatId, payload, apply: () => {
            const current = this.readNpcEditorEntry({ chatId, expectedRevision, loadToken, entryId });
            const entry = current.entry;
            if (entry.revision !== expectedEntryRevision || entry.bookRevision !== expectedBookRevision
                || current.scopeRevision !== expectedScopeRevision) throw new ChatStateError('NPC lore changed. Reopen the editor.', 'REVISION_CONFLICT', 409);
            if (this.database.prepare('SELECT count(*) AS n FROM scope_books WHERE lorebook_id = ?').get(entry.bookId).n !== 1) {
                throw new ChatStateError('Shared books cannot be edited as private campaign NPCs.', 'NPC_BOOK_SHARED', 409);
            }
            const body = fullEntry ? splitNpcEditBody(content, entry.fields) : { content, ...(fields === undefined ? {} : { fields }) };
            const operations = [{ op: 'replace', id: entry.id, ...body }];
            if (trimmedLabel !== undefined && trimmedLabel !== entry.label) {
                operations.push({ op: 'patch', id: entry.id, label: trimmedLabel });
            }
            const result = lore.withTransaction(this.database, view => view.commitEntries({ scopeId: current.scopeId, chatId,
                mutationId: `npc-editor:${mutationId}`, expectedScopeRevision, expectedBookRevisions: { [entry.book]: expectedBookRevision },
                operations }));
            return { ...this.readNpcEditorEntry({ chatId, expectedRevision, loadToken, entryId }), affectedIds: result.affectedIds, projection: 'dirty' };
        } });
    }

    architectReferenceCatalog({ chatId, expectedRevision, mutationId, loadToken }) {
        const id = String(chatId || '');
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new ChatStateError(
            'A loaded chat revision is required.', 'REVISION_CONTRACT_REQUIRED', 428);
        // Catalog bodies are reads, not retry snapshots. Receipts retain only registration acknowledgement.
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        const current = this.#chatRow(id);
        if (Number(current.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(current.revision));
        let native;
        this.#mutation({ mutationId, chatId: id, payload: { action: 'architect.references', chatId: id, expectedRevision },
            apply: () => {
                this.#verifyLoadToken(loadToken, id, expectedRevision);
                const chat = this.#chatRow(id);
                if (Number(chat.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(chat.revision));
                native = listArchitectCharacterCards(this.directories);
                for (const card of native.cards) {
                    const owners = this.database.prepare("SELECT * FROM chat_owners WHERE kind = 'character' AND external_key IN (?, ?)")
                        .all(card.externalKey, `${card.externalKey}.png`);
                    if (owners.length > 1) throw new ChatStateError('Character owner aliases are ambiguous.', 'MAP_ARCHITECT_CHARACTER_OWNER_AMBIGUOUS', 409);
                    if (!owners[0]) this.#getOrCreateOwner('character', card.externalKey);
                }
                return { registered: true };
            } });
        const config = this.database.prepare(`SELECT payload FROM multihog_components WHERE scope_type = 'campaign'
            AND scope_id = ? AND component_name = 'campaign-config'`).get(id);
        const scopeId = String((config ? parse(config.payload, {}).lorebookScopeId : '') || id);
        const books = this.database.prepare(`SELECT b.id, b.name, b.revision FROM lorebooks b JOIN scope_books s
            ON s.lorebook_id = b.id WHERE s.scope_id = ? ORDER BY b.name COLLATE NOCASE`).all(scopeId);
        native ||= listArchitectCharacterCards(this.directories);
        const characters = native.cards.flatMap(card => {
            const owners = this.database.prepare("SELECT id FROM chat_owners WHERE kind = 'character' AND external_key IN (?, ?)")
                .all(card.externalKey, `${card.externalKey}.png`);
            if (owners.length !== 1) throw new ChatStateError('Refresh the character reference catalog.', 'MAP_ARCHITECT_CHARACTER_CATALOG_CHANGED', 409);
            return [{ id: owners[0].id, name: card.name, checksum: card.checksum }];
        });
        return { chatId: id, scopeId, revision: expectedRevision, books, characters, issues: native.issues };
    }

    /** First-party worker entrypoint; never exposed as a browser request contract. */
    queueCompanionCommand({ runId, leaseToken }) {
        const { row, policy, progress } = owningCompanionRun(this.database, runId, leaseToken);
        const action = progress?.actions?.[progress.actionIndex];
        const kind = { command_state_tracker: 'state-tracker', command_lorebook_agent: 'lorebook-agent', command_map_updater: 'map-updater' }[action?.name];
        if (progress?.phase !== 'actions' || !kind) throw new ChatStateError('The saved Companion command is invalid.', 'INVALID_COMPANION_ACTION', 409);
        const profile = policy.profiles[kind];
        if (!profile) throw new ChatStateError('No frozen generation profile was supplied for this Companion command.', 'COMPANION_PROFILE_REQUIRED', 409);
        const expectedRevision = JSON.parse(row.input_revisions_json).chat;
        const options = kind === 'map-updater' ? validateManualUpdaterOptions({ instruction: action.instruction })
            : kind === 'state-tracker' ? validateManualTrackerOptions({ mode: 'direct', instruction: action.instruction })
                : validateManualLorebookOptions({ mode: 'direct', instruction: action.instruction });
        return this.#queueManualTask({ chatId: row.chat_id, expectedRevision, mutationId: `companion-command:${runId}:${progress.actionCount}`,
            loadToken: this.#loadToken(row.chat_id, expectedRevision), profileId: profile.id, expectedProfileRevision: profile.revision, kind, intent: options },
        { runId, leaseToken, profile, progress });
    }

    #queueManualTask({ chatId, expectedRevision, mutationId, loadToken, profileId, expectedProfileRevision, agentProfileIds = {}, kind, intent }, companion = null) {
        const id = String(chatId || '');
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || !profileId
            || !Number.isSafeInteger(expectedProfileRevision) || expectedProfileRevision < 1) {
            throw new ChatStateError('Loaded chat and profile revisions are required.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        const requestedAgentProfiles = agentProfileIds === undefined ? {} : agentProfileIds;
        if (!requestedAgentProfiles || typeof requestedAgentProfiles !== 'object' || Array.isArray(requestedAgentProfiles)
            || Object.keys(requestedAgentProfiles).some(agentKind => !isGenerationAgentKind(agentKind))) {
            throw new ChatStateError('Agent generation profile bindings are invalid.', 'INVALID_AGENT_PROFILES', 400);
        }
        const hasRequestedAgentProfiles = Object.keys(requestedAgentProfiles).length > 0;
        return this.#mutation({ mutationId, chatId: id,
            payload: { action: kind === 'state-tracker' ? 'tracker.queue' : `${kind}.queue`,
                chatId: id, expectedRevision, profileId, expectedProfileRevision,
                ...(hasRequestedAgentProfiles ? { agentProfileIds: requestedAgentProfiles } : {}),
                options: intent },
            apply: () => {
                if (companion) owningCompanionRun(this.database, companion.runId, companion.leaseToken);
                this.#verifyLoadToken(loadToken, id, expectedRevision);
                const chat = this.#chatRow(id);
                if (Number(chat.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(chat.revision));
                this.#assertNoUnresolvedGeneration(id, companion?.runId);
                const profile = companion ? { ...companion.profile, config_json: json(companion.profile.config), secret_refs_json: json(companion.profile.secretRefs) }
                    : this.database.prepare('SELECT * FROM multihog_generation_profiles WHERE id = ?').get(profileId);
                if (!profile) throw new ChatStateError('Generation profile not found.', 'GENERATION_PROFILE_NOT_FOUND', 404);
                if (Number(profile.revision) !== expectedProfileRevision) {
                    throw new ChatStateError('The selected generation profile changed. Reload before running the agent.', 'REVISION_CONFLICT', 409);
                }
                const snapshotProfile = row => ({
                    id: row.id, name: row.name, provider: row.provider, revision: Number(row.revision),
                    config: parse(row.config_json, {}), secretRefs: parse(row.secret_refs_json, {}),
                });
                const snapshot = snapshotProfile(profile);
                const resolvedAgentProfiles = companion?.profile?.agentProfiles && typeof companion.profile.agentProfiles === 'object'
                    ? structuredClone(companion.profile.agentProfiles)
                    : {};
                for (const [agentKind, boundProfileId] of Object.entries(requestedAgentProfiles)) {
                    const boundId = String(boundProfileId || '').trim();
                    if (!boundId) continue;
                    const row = this.database.prepare('SELECT * FROM multihog_generation_profiles WHERE id = ?').get(boundId);
                    if (!row) {
                        throw new ChatStateError(`Generation profile not found for ${agentKind}.`,
                            'GENERATION_PROFILE_NOT_FOUND', 404, { kind: agentKind, profileId: boundId });
                    }
                    resolvedAgentProfiles[agentKind] = snapshotProfile(row);
                }
                const plan = kind === 'state-tracker' ? composeManualTrackerPlan(this.database, id, intent)
                    : kind === 'map-evolution' ? composeManualEvolutionPlan(this.database, id, intent)
                        : kind === 'map-updater' ? composeManualUpdaterPlan(this.database, id, intent)
                        : kind === 'world-progression' ? composeManualWorldPlan(this.database, id, intent)
                        : kind === 'map-architect' ? composeManualArchitectPlan(this.database, id, intent, this.directories)
                        : composeManualLorebookPlan(this.database, id, intent);
                const planKey = kind === 'state-tracker' ? 'manualPlan'
                    : kind === 'map-evolution' ? 'manualEvolution' : kind === 'map-updater' ? 'manualUpdater'
                    : kind === 'world-progression' ? 'manualWorld' : kind === 'map-architect' ? 'manualArchitect' : 'manualLorebook';
                // Simulation owns no message. The regional report reads the committed clock and
                // can be retried independently without rerunning transit or advancing time again.
                const paired = kind === 'map-evolution' && plan.simulation?.worldReport;
                const chunks = kind === 'state-tracker' || (kind === 'lorebook-agent' && ['audit', 'world-import'].includes(intent.mode))
                    ? plan.chunks.length : paired ? 2 : 1;
                const components = Object.fromEntries(this.database.prepare(`SELECT component_name, revision, payload FROM multihog_components
                    WHERE (scope_type = 'global' AND scope_id = 'current' AND component_name = 'global-config')
                    OR (scope_type = 'campaign' AND scope_id = ? AND component_name = 'campaign-config')`).all(id)
                    .map(row => [row.component_name, { revision: Number(row.revision), value: parse(row.payload, {}) }]));
                if (['map-updater', 'map-architect'].includes(kind) && !resolvedAgentProfiles['lorebook-agent']) {
                    const settings = components['global-config']?.value;
                    if (settings?.routerConnectionSource === 'profile' && settings.routerConnectionProfileId) {
                        const agent = this.database.prepare('SELECT * FROM multihog_generation_profiles WHERE id=?').get(settings.routerConnectionProfileId);
                        if (agent) resolvedAgentProfiles['lorebook-agent'] = snapshotProfile(agent);
                    }
                }
                if (kind === 'map-updater' && !resolvedAgentProfiles['map-architect']) {
                    const globalConfig = components['global-config']?.value;
                    if (globalConfig?.mapArchitectConnectionSource === 'profile'
                        && typeof globalConfig.mapArchitectConnectionProfileId === 'string'
                        && globalConfig.mapArchitectConnectionProfileId.trim()) {
                        const fallbackRow = this.database.prepare('SELECT * FROM multihog_generation_profiles WHERE id = ?')
                            .get(globalConfig.mapArchitectConnectionProfileId.trim());
                        if (fallbackRow) resolvedAgentProfiles['map-architect'] = snapshotProfile(fallbackRow);
                    }
                }
                if (Object.keys(resolvedAgentProfiles).length) snapshot.agentProfiles = resolvedAgentProfiles;
                const runId = crypto.randomUUID();
                const now = Date.now();
                // Character setup belongs to the campaign even when a greeting already exists.
                const characterSetup = kind === 'state-tracker' && intent.mode === 'character-setup';
                const selected = characterSetup || plan.simulation ? null : this.database.prepare(`SELECT s.variant_id FROM chat_messages m
                    JOIN multihog_variant_selection s ON s.message_id = m.message_id
                    WHERE m.chat_id = ? AND coalesce(json_extract(m.payload_json, '$.is_user'), 0) = 0
                    AND coalesce(json_extract(m.payload_json, '$.is_system'), 0) = 0 ORDER BY m.ordinal DESC LIMIT 1`).get(id);
                const inputRevisions = this.#captureGenerationInputRevisions(id, expectedRevision, expectedProfileRevision);
                this.database.prepare(`INSERT INTO multihog_generation_runs(id, chat_id, selected_variant_id, status,
                    profile_snapshot_json, prompt_snapshot_json, input_revisions_json, mutation_id, created_at, updated_at)
                    VALUES (?, ?, ?, 'streaming', ?, ?, ?, ?, ?, ?)`).run(runId, id, selected?.variant_id || null,
                    json(snapshot), json({ mode: 'manual', agentKind: kind, components, [planKey]: plan,
                        ...(paired && { manualWorld: { mode: 'report', periodLabel: plan.timeAdvance.timeLabel,
                            trackerRevision: plan.timeAdvance.expectedRevision + 1, instruction: plan.instruction } }) }),
                    json(inputRevisions), mutationId, now, now);
                let predecessor = null;
                for (let index = 0; index < chunks; index++) {
                    const jobId = crypto.randomUUID();
                    const payload = { manualChunk: index };
                    if (kind === 'lorebook-agent' && intent.mode === 'world-import') {
                        payload.worldImportProgress = plan.chunks[index].progress;
                    }
                    this.database.prepare(`INSERT INTO multihog_generation_jobs(id, run_id, chat_id, kind, required, status,
                        dependencies_json, input_revisions_json, payload_json, attempt_count, created_at, updated_at)
                        VALUES (?, ?, ?, ?, 1, 'queued', ?, ?, ?, 0, ?, ?)`).run(jobId, runId, id, paired && index === 1 ? 'world-progression' : kind,
                        json(predecessor ? [predecessor] : []), json(inputRevisions), json(payload), now, now);
                    predecessor = jobId;
                }
                recordLifecycleEvent(this.database, { type: 'generation:queued', chatId: id, generationId: runId,
                    variantId: selected?.variant_id || null, chatRevision: expectedRevision, mutationId,
                    payload: { mode: 'manual', kind, chunks }, now });
                if (companion) saveCompanionProgress(this.database, { runId: companion.runId, leaseToken: companion.leaseToken,
                    progress: { ...companion.progress, phase: 'waiting', childRunId: runId } });
                return { runId, chatId: id, revision: expectedRevision, chunks,
                    ...this.#loadResponseIdentity(id, expectedRevision) };
            } });
    }

    queueCompanionPlayerTurn({ runId, leaseToken, opening = null }) {
        const { row, policy, progress } = owningCompanionRun(this.database, runId, leaseToken);
        const action = progress?.actions?.[progress.actionIndex];
        if (progress?.phase !== 'actions' || action?.name !== (opening ? 'generate_opening' : 'act_for_user') || (opening && !policy.allowedActions?.generate_opening)) throw new ChatStateError('The saved Companion player action is invalid.', 'INVALID_COMPANION_ACTION', 409);
        if (!policy.profiles.narrator) throw new ChatStateError('No frozen Narrator profile was supplied.', 'COMPANION_PROFILE_REQUIRED', 409);
        let text = action.action_text;
        if (!opening && !text) {
            const choice = policy.choiceSnapshot;
            const message = choice && this.database.prepare('SELECT revision FROM chat_messages WHERE chat_id = ? AND message_id = ?').get(row.chat_id, choice.messageId);
            const selected = choice && this.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?').get(choice.messageId)?.variant_id || null;
            if (!message || Number(message.revision) !== choice.messageRevision || selected !== choice.variantId
                || !Number.isSafeInteger(action.choice_index) || !choice.choices[action.choice_index - 1]) throw new ChatStateError('The committed choice is no longer available.', 'COMPANION_CHOICE_CONFLICT', 409);
            text = choice.choices[action.choice_index - 1];
        }
        const expectedRevision = JSON.parse(row.input_revisions_json).chat;
        const profile = structuredClone(policy.profiles.narrator);
        profile.agentProfiles = Object.fromEntries(Object.entries(policy.profiles).filter(([kind]) => isGenerationAgentKind(kind)));
        if (opening) {
            const receipt = { action: 'Opening scene', success: true, status: 'submitted', terminal: true, message: 'The Narrator is preparing the opening scene.' };
            return this.queueGeneration({ chatId: row.chat_id, expectedRevision, loadToken: this.#loadToken(row.chat_id, expectedRevision),
                mutationId: `companion-opening:${runId}:${progress.actionCount}`, profileId: profile.id, mode: 'reply', instruction: opening },
            { runId, leaseToken, profile, progress: { ...progress, results: [...progress.results, receipt] }, content: receipt.message });
        }
        const result = { action: 'Player turn', success: true, status: 'submitted', terminal: true, message: 'The player turn was committed and queued.' };
        const finished = { ...progress, results: [...progress.results, result] };
        const content = formatPlayerTurnCommentary(action, progress.modelText, finished.results);
        return this.queueGeneration({ chatId: row.chat_id, expectedRevision, loadToken: this.#loadToken(row.chat_id, expectedRevision),
            mutationId: `companion-player:${runId}:${progress.actionCount}`, profileId: profile.id,
            userMessage: { name: policy.playerName, is_user: true, mes: text, extra: { multihogPlayer: true } } },
        { runId, leaseToken, profile, progress: finished, content });
    }

    queueGeneration({ chatId, expectedRevision, mutationId, loadToken, userMessage,
        userMessageId: requestedUserMessageId, mode = 'append', targetMessageId = null,
        profileId = null, agentProfileIds = {}, instruction, continuationPrefix, skipWIAN, combatPrefetch, speakerAvatar, extensionPrompts, mapDistanceMode,
        onGenerationQueued = null }, companion = null) {
        const id = String(chatId || '');
        if (!Number.isInteger(expectedRevision) || !['append', 'swipe', 'continue', 'reply'].includes(mode)
            || (mode === 'append' && (!userMessage || typeof userMessage !== 'object'))
            || (mode !== 'append' && !(mode === 'reply' && targetMessageId === null)
                && !UUID_PATTERN.test(String(targetMessageId || '')))) {
            throw new ChatStateError('A revision and valid generation target are required.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        if (!agentProfileIds || typeof agentProfileIds !== 'object' || Array.isArray(agentProfileIds)
            || Object.keys(agentProfileIds).some(kind => !isGenerationAgentKind(kind))) {
            throw new ChatStateError('Agent profile bindings contain an unsupported job kind.', 'INVALID_AGENT_PROFILES', 400);
        }
        if (instruction !== undefined && !validForegroundInstruction(instruction)) {
            throw new ChatStateError('Invalid foreground instruction.', 'INVALID_GENERATION_INSTRUCTION', 400);
        }
        if (continuationPrefix !== undefined && (mode !== 'continue' || !validForegroundInstruction(continuationPrefix))) {
            throw new ChatStateError('Invalid continuation prefix.', 'INVALID_GENERATION_TARGET', 400);
        }
        if (skipWIAN !== undefined && typeof skipWIAN !== 'boolean') {
            throw new ChatStateError('Invalid World Info exclusion option.', 'INVALID_GENERATION_OPTIONS', 400);
        }
        if (combatPrefetch !== undefined && typeof combatPrefetch !== 'boolean') {
            throw new ChatStateError('Invalid combat prefetch option.', 'INVALID_GENERATION_OPTIONS', 400);
        }
        if (onGenerationQueued !== null && typeof onGenerationQueued !== 'function') {
            throw new ChatStateError('Invalid generation queued callback.', 'INVALID_GENERATION_OPTIONS', 400);
        }
        if (speakerAvatar !== undefined && (typeof speakerAvatar !== 'string' || !['append', 'reply'].includes(mode))) {
            throw new ChatStateError('Invalid group speaker request.', 'INVALID_GROUP_SPEAKER', 400);
        }
        const worldInfoOption = skipWIAN ? { skipWIAN } : {};
        const combatPrefetchOption = combatPrefetch ? { combatPrefetch: true } : {};
        const sanitizedExtensionPrompts = [];
        if (Array.isArray(extensionPrompts)) {
            if (extensionPrompts.length > 32) {
                throw new ChatStateError('Too many injected extension prompts.', 'INVALID_GENERATION_OPTIONS', 400);
            }
            for (const item of extensionPrompts) {
                if (!item || typeof item !== 'object' || typeof item.content !== 'string' || item.content.length > 65536) {
                    throw new ChatStateError('Invalid injected extension prompt.', 'INVALID_GENERATION_OPTIONS', 400);
                }
                const role = ['system', 'user', 'assistant'].includes(item.role) ? item.role : 'system';
                const position = ['beforeMain', 'beforeHistory', 'afterHistory', 'inChat'].includes(item.position) ? item.position : 'inChat';
                const depth = position === 'inChat'
                    ? (Number.isFinite(Number(item.depth)) ? Math.max(0, Math.trunc(Number(item.depth))) : 4)
                    : null;
                sanitizedExtensionPrompts.push({ content: item.content, role, position, ...(depth != null ? { depth } : {}) });
            }
        }
        const extensionPromptsOption = sanitizedExtensionPrompts.length ? { extensionPrompts: sanitizedExtensionPrompts } : {};
        const prefixOption = continuationPrefix === undefined ? {} : { continuationPrefix };
        const mapDistanceOption = mapDistanceMode === 'imperial' ? { mapDistanceMode } : {};
        instruction = instruction?.trim();
        const payload = { action: 'generation.queue', chatId: id, expectedRevision, mode, targetMessageId,
            userMessage: mode === 'append' ? userMessage : null,
            userMessageId: requestedUserMessageId ?? null, profileId, agentProfileIds,
            ...prefixOption, ...worldInfoOption, ...combatPrefetchOption, ...extensionPromptsOption, ...mapDistanceOption,
            ...(speakerAvatar !== undefined ? { speakerAvatar } : {}),
            ...(instruction ? { instruction } : {}),
            ...(companion ? { companionRunId: companion.runId } : {}) };
        const response = this.#mutation({ mutationId, chatId: id, payload, apply: () => {
            // Receipts are checked before this transaction: a retry must not be
            // rejected by its own jobs or allocate a second set of identities.
            this.#verifyLoadToken(loadToken, id, expectedRevision);
            if (companion) owningCompanionRun(this.database, companion.runId, companion.leaseToken);
            assertNoMutatingCompanionRun(this.database, id, companion?.runId);
            const chat = this.#chatRow(id);
            if (Number(chat.revision) !== expectedRevision) {
                throw new ChatRevisionConflictError(expectedRevision, Number(chat.revision));
            }
            const now = Date.now();
            const failed = this.#abortUncommittedFailedRuns(id, now);
            if (failed.length) {
                throw new ChatStateError('Required post-turn work failed.', 'TURN_BARRIER_FAILED', 409, {
                    jobs: failed,
                });
            }
            const pending = this.database.prepare(`SELECT j.id, j.kind, j.status FROM multihog_generation_jobs j
                WHERE j.chat_id = ? AND j.required = 1
                    AND j.status IN ('queued', 'running', 'waiting_retry', 'awaiting_client_tool')
                ORDER BY j.created_at`).all(id);
            if (pending.length) {
                throw new ChatStateError('Required post-turn work is still running.', 'TURN_BARRIER_PENDING', 409, { jobs: pending });
            }
            const runId = crypto.randomUUID();
            const prePromptJobId = crypto.randomUUID();
            const promptSnapshotJobId = crypto.randomUUID();
            const narratorJobId = crypto.randomUUID();
            let userMessageId = UUID_PATTERN.test(requestedUserMessageId) ? requestedUserMessageId : crypto.randomUUID();
            let assistantMessageId = crypto.randomUUID();
            let targetPayload = null;
            if (mode !== 'append') {
                const target = this.database.prepare(`SELECT message_id, ordinal, payload_json FROM chat_messages
                    WHERE chat_id = ? AND message_id = ?`).get(id, targetMessageId);
                const tail = this.database.prepare('SELECT message_id FROM chat_messages WHERE chat_id = ? ORDER BY ordinal DESC LIMIT 1')
                    .get(id)?.message_id;
                targetPayload = parse(target?.payload_json, {});
                const emptyReply = mode === 'reply' && targetMessageId === null && !tail;
                if (!emptyReply && (!target || target.message_id !== tail || targetPayload.is_system
                    || (mode !== 'reply' && targetPayload.is_user))) {
                    throw new ChatStateError('Generation requires the latest committed message of the appropriate role.',
                        mode === 'swipe' ? 'INVALID_SWIPE_TARGET' : 'INVALID_GENERATION_TARGET', 409);
                }
                if (mode !== 'reply') assistantMessageId = target.message_id;
                userMessageId = emptyReply ? null : mode === 'reply' && targetPayload.is_user ? target.message_id : this.database.prepare(`SELECT message_id FROM chat_messages
                    WHERE chat_id = ? AND ordinal < ? AND json_extract(payload_json, '$.is_user') = 1
                    ORDER BY ordinal DESC LIMIT 1`).get(id, target.ordinal)?.message_id || null;
            }
            const variantSpeaker = chat.owner_kind === 'group' && ['continue', 'swipe'].includes(mode)
                ? targetPayload : null;
            const groupAvatar = speakerAvatar ?? (variantSpeaker?.original_avatar || undefined);
            const groupSpeaker = groupAvatar === undefined ? null : captureGroupSpeaker(this.userRoot, chat, groupAvatar);
            const draftId = crypto.randomUUID();
            const profile = companion ? { ...companion.profile, config_json: json(companion.profile.config), secret_refs_json: json(companion.profile.secretRefs) }
                : profileId ? this.database.prepare('SELECT * FROM multihog_generation_profiles WHERE id = ?').get(profileId) : null;
            if (profileId && !profile) throw new ChatStateError('Generation profile not found.', 'GENERATION_PROFILE_NOT_FOUND', 404);
            const snapshotProfile = row => ({
                id: row.id, name: row.name, provider: row.provider, revision: Number(row.revision),
                config: parse(row.config_json, {}), secretRefs: parse(row.secret_refs_json, {}),
            });
            const profileSnapshot = profile ? {
                id: profile.id, name: profile.name, provider: profile.provider, revision: Number(profile.revision),
                config: parse(profile.config_json, {}), secretRefs: parse(profile.secret_refs_json, {}),
            } : { id: null, name: 'Unconfigured', provider: 'unconfigured', revision: 0, config: {}, secretRefs: {} };
            profileSnapshot.agentProfiles = companion ? structuredClone(companion.profile.agentProfiles) : {};
            for (const [kind, requestedProfileId] of Object.entries(agentProfileIds)) {
                const boundId = String(requestedProfileId || '').trim();
                if (!boundId) continue;
                const row = this.database.prepare('SELECT * FROM multihog_generation_profiles WHERE id = ?').get(boundId);
                if (!row) throw new ChatStateError(`Generation profile not found for ${kind}.`,
                    'GENERATION_PROFILE_NOT_FOUND', 404, { kind, profileId: boundId });
                profileSnapshot.agentProfiles[kind] = snapshotProfile(row);
            }
            const rebuildProfile = json(profileSnapshot);
            this.database.prepare(`INSERT INTO multihog_rebuild_profiles(chat_id, profile_json, checksum, updated_at)
                VALUES (?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET profile_json = excluded.profile_json,
                    checksum = excluded.checksum, updated_at = excluded.updated_at`)
                .run(id, rebuildProfile, checksum(rebuildProfile), now);
            let storedUserMessage = null;
            if (mode === 'append') {
                const ordinal = Number(this.database.prepare(`SELECT coalesce(max(ordinal), -1) + 1 AS ordinal
                    FROM chat_messages WHERE chat_id = ?`).get(id).ordinal);
                storedUserMessage = { ...userMessage, send_date: userMessage.send_date ?? now };
                insertMessage(this.database, id, userMessageId, ordinal, storedUserMessage, now);
            }
            const nextRevision = expectedRevision + 1;
            const groupVariantName = !groupSpeaker ? variantSpeaker?.name : undefined;
            const narratorName = resolveNarratorName({ profile: profileSnapshot, promptSnapshot: {
                groupSpeaker, groupVariantName, character: loadCharacter(this.userRoot, chat.owner_kind, chat.owner_key),
            } });
            const continuation = mode === 'continue' ? targetPayload : null;
            const draftPayload = {
                ...continuation,
                name: narratorName,
                mes: continuationPrefix ?? continuation?.mes ?? '',
                extra: { ...continuation?.extra, streaming: true },
            };
            this.database.prepare(`UPDATE chats SET revision = ?, projection_dirty = 1, updated_at = ? WHERE id = ?`)
                .run(nextRevision, now, id);
            this.database.prepare('DELETE FROM multihog_chat_rewind_redo WHERE chat_id = ?').run(id);
            this.database.prepare(`INSERT INTO chat_stream_drafts(
                draft_id, chat_id, message_id, mode, payload_json, draft_revision, base_chat_revision, updated_at
            ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`)
                .run(draftId, id, assistantMessageId, mode === 'reply' ? 'append' : mode, json(draftPayload), nextRevision, now);
            if (companion) finishCompanionRun(this.database, { runId: companion.runId, leaseToken: companion.leaseToken,
                content: companion.content, progress: companion.progress, generationRunId: runId, mutationId });
            const inputRevisions = this.#captureGenerationInputRevisions(id, nextRevision, profile?.revision);
            const promptSnapshot = { status: 'pending', chatId: id, chatRevision: nextRevision,
                mode, targetMessageId: mode !== 'append' ? targetMessageId : null, inputRevisions, narratorName,
                ...(groupSpeaker ? { groupSpeaker } : {}),
                ...(groupVariantName ? { groupVariantName } : {}),
                ...prefixOption, ...worldInfoOption, ...combatPrefetchOption, ...extensionPromptsOption, ...mapDistanceOption, ...(instruction ? { instruction } : {}) };
            this.database.prepare(`INSERT INTO multihog_generation_runs(
                id, chat_id, user_message_id, assistant_message_id, status, profile_snapshot_json,
                prompt_snapshot_json, input_revisions_json, draft_id, mutation_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)`)
                .run(runId, id, userMessageId, assistantMessageId, json(profileSnapshot), json(promptSnapshot),
                    json(inputRevisions), draftId, mutationId, now, now);
            this.database.prepare(`INSERT INTO multihog_generation_jobs(
                id, run_id, chat_id, kind, required, status, dependencies_json, input_revisions_json,
                payload_json, attempt_count, created_at, updated_at
            ) VALUES (?, ?, ?, 'pre-prompt-context', 1, 'queued', '[]', ?, '{}', 0, ?, ?)`)
                .run(prePromptJobId, runId, id, json(inputRevisions), now, now);
            this.database.prepare(`INSERT INTO multihog_generation_jobs(
                id, run_id, chat_id, kind, required, status, dependencies_json, input_revisions_json,
                payload_json, attempt_count, created_at, updated_at
            ) VALUES (?, ?, ?, 'prompt-snapshot', 1, 'queued', ?, ?, '{}', 0, ?, ?)`)
                .run(promptSnapshotJobId, runId, id, json([prePromptJobId]), json(inputRevisions), now, now);
            this.database.prepare(`INSERT INTO multihog_generation_jobs(
                id, run_id, chat_id, kind, required, status, dependencies_json, input_revisions_json,
                payload_json, attempt_count, created_at, updated_at
            ) VALUES (?, ?, ?, 'narrator', 1, 'queued', ?, ?, '{}', 0, ?, ?)`)
                .run(narratorJobId, runId, id, json([promptSnapshotJobId]), json(inputRevisions), now, now);
            this.database.prepare(`INSERT INTO multihog_lifecycle_events(
                event_type, chat_id, message_id, generation_id, chat_revision,
                component_revisions_json, mutation_id, payload_json, committed_at
            ) VALUES ('generation:queued', ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(id, userMessageId, runId, nextRevision, json(inputRevisions), mutationId,
                    json({ prePromptJobId, promptSnapshotJobId, narratorJobId, draftId }), now);
            const queued = { chatId: id, revision: nextRevision, redoCount: 0, runId, prePromptJobId, promptSnapshotJobId, narratorJobId, draftId,
                userMessageId, assistantMessageId, mode, inputRevisions, status: 'queued',
                ...(storedUserMessage ? { userMessage: { message_id: userMessageId, ...storedUserMessage } } : {}) };
            // Spectator attachment must share this transaction: a durable player turn without
            // its generation attachment would otherwise strand Direct after an acknowledgement
            // failure. The callback is synchronous and receives the queue connection so it can
            // revalidate and update the spectator row before this transaction commits.
            onGenerationQueued?.({ database: this.database, generation: queued });
            return queued;
        } });
        this.#projectSafely(id);
        return { ...response, ...this.#loadResponseIdentity(id, response.revision), projection: this.#projectionStatus(id) };
    }

    #prepareSwipeState({ chatId, ordinal, outgoingVariantId, incomingVariantId, now }) {
        const unchanged = { componentRevisions: {}, loreChanged: false, profile: null };
        if (!outgoingVariantId || outgoingVariantId === incomingVariantId) return unchanged;

        const historical = Boolean(this.database.prepare('SELECT 1 FROM chat_messages WHERE chat_id = ? AND ordinal > ? LIMIT 1')
            .get(chatId, ordinal));
        if (!historical && !variantEffectNeedsRebuild(this.database, incomingVariantId)) {
            return { ...applyVariantDerivedState(this.database, {
                chatId, outgoingVariantId, incomingVariantId, allowAlreadyReverted: true, now,
            }), profile: null };
        }
        const affectsTimeline = this.database.prepare(`SELECT 1 FROM multihog_variant_effect_sets e
            JOIN multihog_message_variants v ON v.id = e.variant_id JOIN chat_messages m ON m.message_id = v.message_id
            WHERE m.chat_id = ? AND m.ordinal >= ? LIMIT 1`).get(chatId, ordinal);
        if (!affectsTimeline) return unchanged;

        const profile = rebuildProfile(this.database, chatId);
        const derived = historical
            ? rewindDerivedTimeline(this.database, { chatId, ordinal, now })
            : applyVariantDerivedState(this.database, {
                chatId, outgoingVariantId, incomingVariantId: null, allowAlreadyReverted: true, preservePortraits: true, now,
            });
        return { ...derived, profile };
    }

    selectMessageVariant({ chatId, messageId, variantId, expectedRevision, loadToken, mutationId }) {
        const id = String(chatId || '');
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        const payload = { action: 'message.variant.select', chatId: id, messageId, variantId, expectedRevision };
        const response = this.#mutation({ mutationId, chatId: id, payload, apply: () => {
            const chat = this.#chatRow(id);
            if (Number(chat.revision) !== expectedRevision) {
                throw new ChatRevisionConflictError(expectedRevision, Number(chat.revision));
            }
            this.#assertNoUnresolvedGeneration(id);
            const variant = this.database.prepare(`SELECT v.*, m.ordinal FROM multihog_message_variants v
                JOIN chat_messages m ON m.message_id = v.message_id
                LEFT JOIN multihog_variant_tombstones t ON t.variant_id = v.id
                WHERE v.id = ? AND v.message_id = ? AND v.chat_id = ? AND t.variant_id IS NULL`)
                .get(String(variantId || ''), String(messageId || ''), id);
            if (!variant) throw new ChatStateError('Message variant not found.', 'MESSAGE_VARIANT_NOT_FOUND', 404);
            const mappedSlot = this.database.prepare(`SELECT swipe_id FROM multihog_variant_slots
                WHERE variant_id = ?`).get(variantId);
            if (!mappedSlot && this.database.prepare(`SELECT 1 FROM multihog_variant_tombstones t
                JOIN multihog_message_variants v ON v.id = t.variant_id WHERE v.message_id = ? LIMIT 1`)
                .get(messageId)) {
                throw new ChatStateError('An archived swipe cannot be selected after swipe deletion.',
                    'MESSAGE_VARIANT_NOT_FOUND', 404);
            }
            const targetSwipeId = mappedSlot?.swipe_id ?? Number(parse(variant.payload_json, {})?.swipe_id ?? 0);
            if (!Number.isSafeInteger(targetSwipeId) || targetSwipeId < 0
                || !this.database.prepare(`SELECT 1 FROM multihog_variant_slots
                    WHERE message_id = ? AND swipe_id = ?`).get(messageId, targetSwipeId)) {
                throw new ChatStateError('Message variant has no current swipe slot.', 'MESSAGE_VARIANT_NOT_FOUND', 404);
            }
            const now = Date.now();
            const outgoingVariantId = this.database.prepare('SELECT variant_id FROM multihog_variant_selection WHERE message_id = ?')
                .get(messageId)?.variant_id || null;
            const ordinal = Number(variant.ordinal);
            const derived = this.#prepareSwipeState({ chatId: id, ordinal, outgoingVariantId, incomingVariantId: variantId, now });
            const messagePayload = parse(variant.payload_json, {});
            const currentPayload = parse(this.database.prepare('SELECT payload_json FROM chat_messages WHERE chat_id = ? AND message_id = ?')
                .get(id, messageId)?.payload_json, {});
            // The immutable variant records the reply. Swipe slots and shared UI arrays
            // may have changed since its creation, including through deletion.
            if (Array.isArray(currentPayload.swipes)) {
                messagePayload.swipes = currentPayload.swipes;
                messagePayload.swipe_info = currentPayload.swipe_info;
            }
            messagePayload.swipe_id = targetSwipeId;
            const serializedMessage = json(messagePayload);
            this.database.prepare(`UPDATE chat_messages SET payload_json = ?, payload_checksum = ?, search_text = ?,
                speaker = ?, revision = revision + 1, updated_at = ? WHERE message_id = ? AND chat_id = ?`)
                .run(serializedMessage, checksum(serializedMessage), messageSearchText(messagePayload),
                    String(messagePayload.name || ''), now, messageId, id);
            this.database.prepare(`INSERT INTO multihog_variant_selection(message_id, variant_id, revision, selected_at)
                VALUES (?, ?, 1, ?) ON CONFLICT(message_id) DO UPDATE SET variant_id = excluded.variant_id,
                    revision = multihog_variant_selection.revision + 1, selected_at = excluded.selected_at`)
                .run(messageId, variantId, now);
            this.database.prepare(`UPDATE multihog_variant_slots SET variant_id = ?
                WHERE message_id = ? AND swipe_id = ?`).run(variantId, messageId, targetSwipeId);
            this.database.prepare(`UPDATE multihog_variant_effect_sets SET selected = CASE WHEN variant_id = ? THEN 1 ELSE 0 END,
                updated_at = ? WHERE variant_id IN (SELECT id FROM multihog_message_variants WHERE message_id = ?)`)
                .run(variantId, now, messageId);
            const nextRevision = expectedRevision + 1;
            this.database.prepare('DELETE FROM multihog_chat_rewind_redo WHERE chat_id = ?').run(id);
            this.database.prepare(`UPDATE chats SET revision = ?, projection_dirty = 1, updated_at = ? WHERE id = ?`)
                .run(nextRevision, now, id);
            const rebuild = derived.profile ? queueDerivedRebuild(this.database, {
                chatId: id, ordinal, revision: nextRevision, profile: derived.profile, mutationId, now,
            }) : null;
            this.database.prepare(`INSERT INTO multihog_lifecycle_events(
                event_type, chat_id, message_id, variant_id, chat_revision,
                component_revisions_json, mutation_id, payload_json, committed_at
            ) VALUES ('message:variant-selected', ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(id, messageId, variantId, nextRevision, json(derived.componentRevisions), mutationId,
                    json({ loreChanged: derived.loreChanged, rebuild }), now);
            return { chatId: id, messageId, variantId, revision: nextRevision,
                message: { message_id: messageId, ...messagePayload },
                componentRevisions: derived.componentRevisions, loreChanged: derived.loreChanged, rebuild };
        } });
        this.#projectSafely(id);
        return { ...response, ...this.#loadResponseIdentity(id, response.revision), projection: this.#projectionStatus(id) };
    }

    deleteMessageVariant({ chatId, messageId, variantId, expectedRevision, loadToken, mutationId }) {
        const id = String(chatId || '');
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        const payload = { action: 'message.variant.delete', chatId: id, messageId, variantId, expectedRevision };
        const response = this.#mutation({ mutationId, chatId: id, payload, apply: () => {
            const chat = this.#chatRow(id);
            if (Number(chat.revision) !== expectedRevision) {
                throw new ChatRevisionConflictError(expectedRevision, Number(chat.revision));
            }
            this.#assertNoUnresolvedGeneration(id);
            const message = this.database.prepare(`SELECT ordinal, payload_json FROM chat_messages
                WHERE chat_id = ? AND message_id = ?`).get(id, String(messageId || ''));
            if (!message) throw new ChatStateError('Message not found.', 'MESSAGE_NOT_FOUND', 404);
            const current = parse(message.payload_json, {});
            const slots = this.database.prepare(`SELECT s.swipe_id AS swipeId, s.variant_id AS variantId,
                v.payload_json AS payloadJson FROM multihog_variant_slots s
                JOIN multihog_message_variants v ON v.id = s.variant_id
                WHERE s.message_id = ? AND v.chat_id = ? ORDER BY s.swipe_id`).all(messageId, id);
            const deleted = slots.find(slot => slot.variantId === variantId);
            if (!deleted) throw new ChatStateError('Message variant not found.', 'MESSAGE_VARIANT_NOT_FOUND', 404);
            if (slots.length <= 1) throw new ChatStateError('The final swipe cannot be deleted.', 'LAST_MESSAGE_VARIANT', 409);
            if (!Array.isArray(current.swipes) || current.swipes.length !== slots.length
                || slots.some((slot, index) => slot.swipeId !== index)) {
                throw new ChatStateError('Swipe slots do not match the saved message. Reload before deleting.',
                    'VARIANT_SLOT_CONFLICT', 409);
            }
            const selectedVariantId = this.database.prepare(`SELECT variant_id FROM multihog_variant_selection
                WHERE message_id = ?`).get(messageId)?.variant_id;
            const selectedIndex = slots.findIndex(slot => slot.variantId === selectedVariantId);
            if (selectedIndex < 0) throw new ChatStateError('The selected swipe has no slot.', 'VARIANT_SLOT_CONFLICT', 409);
            const remaining = slots.filter(slot => slot.variantId !== variantId);
            const nextIndex = deleted.swipeId === selectedIndex
                ? Math.min(deleted.swipeId, remaining.length - 1)
                : selectedIndex - Number(deleted.swipeId < selectedIndex);
            const nextVariantId = remaining[nextIndex].variantId;
            const now = Date.now();
            const ordinal = Number(message.ordinal);
            const derived = this.#prepareSwipeState({
                chatId: id, ordinal, outgoingVariantId: selectedVariantId, incomingVariantId: nextVariantId, now,
            });
            const nextPayload = nextVariantId === selectedVariantId ? { ...current }
                : parse(remaining[nextIndex].payloadJson, {});
            nextPayload.swipes = [...current.swipes];
            nextPayload.swipes.splice(deleted.swipeId, 1);
            if (Array.isArray(current.swipe_info)) {
                nextPayload.swipe_info = [...current.swipe_info];
                nextPayload.swipe_info.splice(deleted.swipeId, 1);
            }
            nextPayload.swipe_id = nextIndex;
            const serialized = json(nextPayload);
            this.database.prepare(`UPDATE chat_messages SET payload_json = ?, payload_checksum = ?, search_text = ?,
                speaker = ?, revision = revision + 1, updated_at = ? WHERE chat_id = ? AND message_id = ?`)
                .run(serialized, checksum(serialized), messageSearchText(nextPayload),
                    String(nextPayload.name || ''), now, id, messageId);
            this.database.prepare(`DELETE FROM multihog_variant_slots WHERE message_id = ? AND variant_id = ?`)
                .run(messageId, variantId);
            this.database.prepare(`INSERT INTO multihog_variant_tombstones(variant_id, deleted_at)
                VALUES (?, ?)`).run(variantId, now);
            // Deleted swipe effects are no longer selectable and need not consume
            // the bounded non-selected effect budget.
            this.database.prepare(`DELETE FROM multihog_variant_effect_sets WHERE variant_id = ?`)
                .run(variantId);
            const shift = this.database.prepare(`UPDATE multihog_variant_slots SET swipe_id = ?
                WHERE message_id = ? AND variant_id = ?`);
            for (let index = deleted.swipeId; index < remaining.length; index++) {
                shift.run(index, messageId, remaining[index].variantId);
            }
            if (nextVariantId !== selectedVariantId) {
                this.database.prepare(`UPDATE multihog_variant_selection SET variant_id = ?,
                    revision = revision + 1, selected_at = ? WHERE message_id = ?`)
                    .run(nextVariantId, now, messageId);
                this.database.prepare(`UPDATE multihog_variant_effect_sets
                    SET selected = CASE WHEN variant_id = ? THEN 1 ELSE 0 END, updated_at = ?
                    WHERE variant_id IN (SELECT id FROM multihog_message_variants WHERE message_id = ?)`)
                    .run(nextVariantId, now, messageId);
            }
            const revision = expectedRevision + 1;
            this.database.prepare('DELETE FROM multihog_chat_rewind_redo WHERE chat_id = ?').run(id);
            this.database.prepare(`UPDATE chats SET revision = ?, projection_dirty = 1, updated_at = ? WHERE id = ?`)
                .run(revision, now, id);
            const rebuild = derived.profile ? queueDerivedRebuild(this.database, {
                chatId: id, ordinal, revision, profile: derived.profile, mutationId, now,
            }) : null;
            if (nextVariantId !== selectedVariantId) {
                recordLifecycleEvent(this.database, { type: 'message:variant-selected', chatId: id,
                    messageId, variantId: nextVariantId, chatRevision: revision,
                    componentRevisions: derived.componentRevisions, mutationId,
                    payload: { deletedVariantId: variantId, rebuild } });
            }
            return { chatId: id, messageId, variantId: nextVariantId, deletedVariantId: variantId,
                revision, message: { message_id: messageId, ...nextPayload },
                componentRevisions: derived.componentRevisions, loreChanged: derived.loreChanged, rebuild };
        } });
        this.#projectSafely(id);
        return { ...response, ...this.#loadResponseIdentity(id, response.revision), projection: this.#projectionStatus(id) };
    }

    finalizeGeneration({ runId, jobId, leaseToken, mutationId, payload: assistantPayload, interruptMessages = null, combatMeta = null, spatialOccupancy = undefined }) {
        if (!assistantPayload || typeof assistantPayload !== 'object') {
            throw new ChatStateError('A complete assistant payload is required.', 'INVALID_GENERATION_RESULT', 400);
        }
        const initialRun = this.database.prepare('SELECT chat_id FROM multihog_generation_runs WHERE id = ?').get(String(runId || ''));
        if (!initialRun) throw new ChatStateError('Generation run not found.', 'GENERATION_RUN_NOT_FOUND', 404);
        const { interruptMessages: payloadInterrupts, ...cleanAssistantPayload } = assistantPayload;
        const response = this.#mutation({ mutationId, chatId: initialRun.chat_id,
            payload: { action: 'generation.finalize', runId, jobId, assistantPayload: cleanAssistantPayload }, apply: () => {
                const run = this.database.prepare('SELECT * FROM multihog_generation_runs WHERE id = ?').get(runId);
                const job = this.database.prepare(`SELECT * FROM multihog_generation_jobs
                    WHERE id = ? AND run_id = ? AND kind = 'narrator'`).get(jobId, runId);
                if (!run || !job) throw new ChatStateError('Narrator job not found.', 'GENERATION_JOB_NOT_FOUND', 404);
                if (job.status !== 'running' || job.lease_token !== leaseToken) {
                    throw new ChatStateError('Narrator job lease is no longer valid.', 'GENERATION_JOB_LEASE_CONFLICT', 409);
                }
                const draft = this.database.prepare('SELECT * FROM chat_stream_drafts WHERE draft_id = ?').get(run.draft_id);
                if (!draft) throw new ChatStateError('Generation draft not found.', 'DRAFT_NOT_FOUND', 404);
                const chat = this.#chatRow(run.chat_id);
                if (Number(chat.revision) !== Number(draft.base_chat_revision)) {
                    throw new ChatRevisionConflictError(Number(draft.base_chat_revision), Number(chat.revision));
                }
                const now = Date.now();
                const draftInterrupts = parse(draft.payload_json, {}).interruptMessages;
                const interrupts = Array.isArray(interruptMessages) && interruptMessages.length
                    ? interruptMessages
                    : Array.isArray(payloadInterrupts) && payloadInterrupts.length
                        ? payloadInterrupts
                        : Array.isArray(draftInterrupts) ? draftInterrupts : [];
                const { variantId, derived } = commitNarratorMessage(this.database, {
                    runId, chat, messageId: run.assistant_message_id, mode: draft.mode,
                    payload: cleanAssistantPayload, interrupts, now,
                    skipAutoOccupancy: spatialOccupancy !== undefined,
                });
                const committedOccupancy = spatialOccupancy
                    ? writeMessageOccupancy(this.database, {
                        chatId: chat.id,
                        messageId: run.assistant_message_id,
                        variantId,
                        occupancy: spatialOccupancy,
                        now,
                    })
                    : null;
                promoteNarratorToolEffects(this.database, { runId, chatId: chat.id, variantId, now });
                const snapshot = parse(run.prompt_snapshot_json, {});
                commitBenchReturns(this.database, chat.id, variantId, snapshot.benchReturns, { finalize: true, now });
                const longRest = Boolean(snapshot.longRestTool && this.database.prepare(`SELECT 1 FROM multihog_narrator_tools
                    WHERE run_id = ? AND json_extract(call_json, '$.name') = 'long_rest'`).get(runId));
                const newText = String(cleanAssistantPayload.mes || '').slice(draft.mode === 'continue'
                    ? String(snapshot.continuationPrefix ?? snapshot.chat?.messages?.find(message => message.id === snapshot.targetMessageId)?.payload?.mes ?? '').length : 0);
                const benchRequests = committedBenchRequests(this.database, runId, snapshot, newText);
                const permanentDepartures = parsePermanentDepartures(newText);
                const nextRevision = Number(chat.revision) + 1;
                const awardRevision = commitAwards(this.database, { chatId: chat.id, messageId: run.assistant_message_id,
                    variantId, rewards: parse(draft.payload_json, {}).combatProgress?.xpAwards, returns: snapshot.benchReturns, snapshot, mutationId, now });
                const trackerRevision = commitPartyDepartures(this.database, { chatId: chat.id, variantId,
                    requests: benchRequests, departures: permanentDepartures, mutationId, runId,
                    messageId: run.assistant_message_id, chatRevision: nextRevision, now }) ?? awardRevision;
                this.database.prepare('DELETE FROM chat_stream_drafts WHERE draft_id = ?').run(draft.draft_id);
                this.database.prepare('DELETE FROM multihog_chat_rewind_redo WHERE chat_id = ?').run(chat.id);
                this.database.prepare(`UPDATE chats SET revision = ?, projection_dirty = 1, updated_at = ? WHERE id = ?`)
                    .run(nextRevision, now, chat.id);
                this.database.prepare(`UPDATE multihog_generation_jobs SET status = 'succeeded', output_json = ?,
                    lease_token = NULL, lease_expires_at = NULL, error_json = NULL, updated_at = ?, completed_at = ?
                    WHERE id = ?`).run(json({ messageId: run.assistant_message_id, variantId,
                    ...(longRest ? { longRest, trackerRevision: trackerRevision ?? snapshot.components.tracker.revision } : {}),
                    ...(parse(draft.payload_json, {}).combatProgress?.count ? { combatTracked: true } : {}),
                    ...(combatMeta?.slices?.length ? { combatSlices: combatMeta.slices, combatBatchSize: combatMeta.batchSize } : {}),
                    ...(committedOccupancy ? { spatialOccupancy: committedOccupancy } : {}) }), now, now, job.id);
                const pipeline = { runId, chatId: chat.id,
                    inputRevisions: run.input_revisions_json, predecessorJobId: job.id, now };
                const jobIds = resumeRestJobs(this.database, snapshot, pipeline) ?? queuePostTurnPipeline(this.database, pipeline);
                if (longRest) deferRestJobs(this.database, runId, now);
                const status = longRest ? 'finalized' : 'streaming';
                this.database.prepare(`UPDATE multihog_generation_runs SET status = ?, finalized_at = ?,
                    selected_variant_id = ?, draft_id = NULL, updated_at = ? WHERE id = ?`)
                    .run(status, longRest ? now : null, variantId, now, runId);
                this.database.prepare(`INSERT INTO multihog_lifecycle_events(
                    event_type, chat_id, message_id, variant_id, generation_id, chat_revision,
                    component_revisions_json, mutation_id, payload_json, committed_at
                ) VALUES ('generation:finalized', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                    .run(chat.id, run.assistant_message_id, variantId, runId, nextRevision,
                        run.input_revisions_json, mutationId, json({ jobs: jobIds }), now);
                if (longRest) recordLifecycleEvent(this.database, { type: 'turn:barrier-satisfied', chatId: chat.id,
                    messageId: run.assistant_message_id, variantId, generationId: runId, chatRevision: nextRevision,
                    mutationId, payload: { longRest }, now });
                if (derived && (derived.loreChanged || Object.keys(derived.componentRevisions).length)) {
                    recordLifecycleEvent(this.database, { type: 'message:variant-selected', chatId: chat.id,
                        messageId: run.assistant_message_id, variantId, generationId: runId,
                        chatRevision: nextRevision, mutationId, now, ...derived, payload: { loreChanged: derived.loreChanged } });
                }
                return { chatId: chat.id, revision: nextRevision, runId, messageId: run.assistant_message_id,
                    variantId, status, jobs: jobIds, ...(derived || {}),
                    ...(committedOccupancy ? { spatialOccupancy: committedOccupancy } : {}),
                    ...(trackerRevision ? { componentRevisions: { ...derived?.componentRevisions, tracker: trackerRevision } } : {}) };
            } });
        this.#projectSafely(response.chatId);
        return { ...response, ...this.#loadResponseIdentity(response.chatId, response.revision),
            projection: this.#projectionStatus(response.chatId) };
    }

    checkpointStream({ draftId, expectedDraftRevision, mutationId, payload }) {
        return this.#mutation({ mutationId, payload: { action: 'stream.checkpoint', draftId, expectedDraftRevision, payload }, apply: () => {
            const row = this.database.prepare('SELECT * FROM chat_stream_drafts WHERE draft_id = ?').get(draftId);
            if (!row) throw new ChatStateError('Stream draft not found.', 'DRAFT_NOT_FOUND', 404);
            if (Number(row.draft_revision) !== expectedDraftRevision) {
                throw new ChatRevisionConflictError(expectedDraftRevision, Number(row.draft_revision));
            }
            const next = expectedDraftRevision + 1;
            this.database.prepare(`UPDATE chat_stream_drafts SET payload_json = ?, draft_revision = ?, updated_at = ?
                WHERE draft_id = ?`).run(json(payload), next, Date.now(), draftId);
            return { chatId: row.chat_id, draftId, draftRevision: next };
        } });
    }

    mutationStatus(mutationId) {
        const row = this.database.prepare(`SELECT response_json, committed_at FROM chat_mutation_receipts WHERE mutation_id = ?`)
            .get(String(mutationId || ''));
        return row ? { committed: true, committedAt: Number(row.committed_at), result: parse(row.response_json, {}) }
            : { committed: false };
    }

    search(query, { chatId, kind, limit = 50 } = {}) {
        const tokens = String(query || '').normalize('NFKC').match(/[\p{L}\p{N}_]+/gu) || [];
        if (!tokens.length) return [];
        const ftsQuery = tokens.map(token => `"${token.replaceAll('"', '""')}"*`).join(' AND ');
        /** @type {(string|number)[]} */
        const values = [ftsQuery];
        if (chatId) values.push(chatId);
        if (kind) values.push(kind);
        values.push(Math.min(200, limit));
        return this.database.prepare(`SELECT m.chat_id AS chatId, m.message_id AS messageId, m.ordinal,
            m.payload_json AS payloadJson, bm25(chat_message_fts) AS score
            FROM chat_message_fts JOIN chat_messages m ON m.row_id = chat_message_fts.rowid
            JOIN chats c ON c.id = m.chat_id
            JOIN chat_owners o ON o.id = c.owner_id
            WHERE chat_message_fts MATCH ? AND c.deleted_at IS NULL ${chatId ? 'AND m.chat_id = ?' : ''}
                ${kind ? 'AND o.kind = ?' : ''}
            ORDER BY score LIMIT ?`).all(...values)
            .map(row => ({ ...row, payload: parse(row.payloadJson, {}), payloadJson: undefined }));
    }

    #projectionPath(row) {
        if (row.kind === 'group') return path.join(this.directories.groupChats, `${row.id}.jsonl`);
        return path.join(this.directories.chats, safeProjectionSegment(row.owner_key), `${row.id}.jsonl`);
    }

    #projectionStatus(chatId) {
        const row = this.database.prepare('SELECT projection_dirty, projected_revision, revision FROM chats WHERE id = ?').get(chatId);
        return row ? {
            pending: Boolean(row.projection_dirty),
            projectedRevision: Number(row.projected_revision),
            revision: Number(row.revision),
            error: this.projectionError?.message || null,
        } : { pending: false };
    }

    #renderProjection(row) {
        const metadata = parse(row.metadata_json, {});
        metadata.storage = { chatId: row.id, revision: Number(row.revision), name: row.display_name };
        const header = { chat_metadata: metadata, user_name: 'unused', character_name: 'unused' };
        const messages = this.database.prepare(`SELECT message_id, payload_json FROM chat_messages
            WHERE chat_id = ? ORDER BY ordinal`).all(row.id).map(publicMessage);
        return [header, ...messages].map(item => json(item)).join('\n');
    }

    #projectSafely(chatId) {
        try {
            const row = this.#chatRow(chatId, true);
            if (row.deleted_at !== null) return;
            const data = this.#renderProjection(row);
            const filePath = this.#projectionPath(row);
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            this.testHooks.beforeProjection?.();
            writeFileAtomicSync(filePath, data, { encoding: 'utf8', fsync: true });
            const digest = checksum(data);
            if (row.projection_dirty || row.projected_revision !== row.revision || row.projection_checksum !== digest) {
                this.#mutation({ mutationId: `chat-projection:${crypto.randomUUID()}`, chatId,
                    payload: { action: 'chat.projection', chatId, revision: row.revision, checksum: digest }, apply: () => {
                        this.database.prepare(`UPDATE chats SET projection_dirty = 0, projected_revision = revision,
                            projection_checksum = ? WHERE id = ? AND revision = ?`).run(digest, chatId, row.revision);
                        return { chatId, projectedRevision: row.revision, checksum: digest };
                    } });
            }
            this.projectionError = null;
            this.#writeProjectionCatalog();
        } catch (error) {
            this.projectionError = error;
        }
    }

    #writeProjectionCatalog() {
        const catalog = this.listChats({ includeDeleted: false }).map(chat => ({
            chatId: chat.chatId,
            name: chat.name,
            kind: chat.kind,
            owner: chat.owner,
            revision: chat.revision,
        }));
        writeFileAtomicSync(path.join(this.userRoot, 'chat-projections.json'), json({ version: 1, chats: catalog }), {
            encoding: 'utf8', fsync: true,
        });
    }

    #processProjectionTombstones() {
        for (const row of this.database.prepare('SELECT projection_path FROM chat_projection_tombstones').all()) {
            try {
                fs.rmSync(row.projection_path, { force: true });
                this.#mutation({ mutationId: `chat-projection-delete:${crypto.randomUUID()}`,
                    payload: { action: 'chat.projection.delete', path: row.projection_path }, apply: () => {
                        this.database.prepare('DELETE FROM chat_projection_tombstones WHERE projection_path = ?').run(row.projection_path);
                        return { removed: row.projection_path };
                    } });
            } catch (error) {
                this.projectionError = error;
            }
        }
    }

    reconcileProjections() {
        this.#processProjectionTombstones();
        for (const row of this.database.prepare('SELECT * FROM chats WHERE deleted_at IS NULL').all()) {
            const target = this.#projectionPath(row);
            let current = false;
            try {
                current = !row.projection_dirty && row.projected_revision === row.revision
                    && checksum(fs.readFileSync(target, 'utf8')) === row.projection_checksum;
            } catch { /* A missing or unreadable compatibility projection must be regenerated. */ }
            if (!current) this.#projectSafely(row.id);
        }
    }

    /** Rewind the current combat back to its first round and first player CYOA message. */
    retryCombat({ runId, chatId, expectedRevision, loadToken, mutationId, keepRewindConflicts }) {
        const id = String(chatId || '');
        const targetRunId = String(runId || '');
        if (!id || !targetRunId || !Number.isInteger(expectedRevision) || expectedRevision < 1 || typeof mutationId !== 'string' || !mutationId.trim()) {
            throw new ChatStateError('chatId, runId, expectedRevision, and mutationId are required.', 'REVISION_CONTRACT_REQUIRED', 428);
        }
        this.#verifyLoadToken(loadToken, id, expectedRevision);
        const payload = { action: 'combat.retry', chatId: id, runId: targetRunId, expectedRevision };
        const response = this.#mutation({ mutationId, chatId: id, payload, apply: () => {
            const row = this.#chatRow(id);
            if (Number(row.revision) !== expectedRevision) throw new ChatRevisionConflictError(expectedRevision, Number(row.revision));
            const runRow = this.database.prepare(`SELECT id, chat_id, status, draft_id AS draftId,
                selected_variant_id AS selectedVariantId, assistant_message_id
                FROM multihog_generation_runs WHERE id = ? AND chat_id = ?`).get(targetRunId, id);
            if (!runRow) throw new ChatStateError('Generation run not found for this chat.', 'GENERATION_RUN_NOT_FOUND', 404);
            const generations = this.database.prepare(`SELECT id, draft_id AS draftId, selected_variant_id AS selectedVariantId,
                assistant_message_id, status, created_at
                FROM multihog_generation_runs WHERE chat_id = ? AND (
                    status IN ('queued', 'streaming', 'awaiting_client_tool')
                    OR (status = 'barrier_failed' AND id = ?)
                    OR (status = 'barrier_failed' AND EXISTS (
                        SELECT 1 FROM multihog_generation_jobs j WHERE j.run_id = multihog_generation_runs.id
                            AND j.status IN ('queued', 'running', 'waiting_retry', 'awaiting_client_tool')
                    ))
                ) ORDER BY created_at DESC, id DESC`).all(id, targetRunId);
            const companions = this.database.prepare(`SELECT id, output_json FROM multihog_utility_runs
                WHERE chat_id = ? AND caller_id = 'companion-turn' AND status IN ('queued', 'running', 'waiting_retry')
                  AND (coalesce(json_extract(output_json, '$.phase'), 'model') IN ('actions', 'waiting')
                      OR coalesce(json_extract(output_json, '$.actionCount'), 0) > 0)`).all(id);
            const activeRun = generations.find(entry => !entry.selectedVariantId) || (runRow.selectedVariantId ? null : runRow);
            const target = findCombatRetryTarget(this.database, id, { activeRun });
            const now = Date.now();
            const conflicts = new Map();
            const componentRevisions = {};
            let loreChanged = false;
            for (const generation of generations) {
                if (generation.selectedVariantId) continue;
                const reverted = rewindPendingNarratorToolEffects(this.database, {
                    chatId: id, runId: generation.id, conflicts, now,
                });
                Object.assign(componentRevisions, reverted.componentRevisions);
                loreChanged ||= reverted.loreChanged;
            }
            const derived = rewindDerivedTimeline(this.database, {
                chatId: id,
                ordinal: target.ordinal + 1,
                now,
                deletion: { revision: expectedRevision, confirmation: keepRewindConflicts },
                conflicts,
            });
            Object.assign(componentRevisions, derived.componentRevisions);
            loreChanged ||= derived.loreChanged;
            const { cancelledRunIds } = MultihogRepository.cancelRunsForCombatRetry(this.database, generations, companions, now);
            if (target.deletedMessageIds.length) {
                this.#detachMessageReferences(id, target.deletedMessageIds);
                this.database.prepare('DELETE FROM chat_messages WHERE chat_id = ? AND ordinal > ?')
                    .run(id, target.ordinal);
            }
            const trackerRevision = MultihogRepository.clearOrphanedLevelUp(this.database, { chatId: id, mutationId, now });
            if (trackerRevision !== null) componentRevisions.tracker = trackerRevision;
            const nextRevision = expectedRevision + 1;
            this.database.prepare('DELETE FROM multihog_chat_rewind_redo WHERE chat_id = ?').run(id);
            this.database.prepare('UPDATE chats SET revision = ?, projection_dirty = 1, updated_at = ? WHERE id = ?')
                .run(nextRevision, now, id);
            for (const generation of generations) {
                recordLifecycleEvent(this.database, {
                    type: 'generation:failed',
                    chatId: id,
                    generationId: generation.id,
                    messageId: generation.assistant_message_id || null,
                    chatRevision: nextRevision,
                    mutationId: `${mutationId}:cancel:${generation.id}`,
                    payload: { status: 'aborted', reason: 'combat-retry' },
                    now,
                });
            }
            if (Object.keys(componentRevisions).length) {
                recordLifecycleEvent(this.database, {
                    type: 'campaign:changed',
                    chatId: id,
                    chatRevision: nextRevision,
                    componentRevisions,
                    mutationId,
                    payload: { action: 'combat.retry', targetMessageId: target.messageId },
                    now,
                });
            }
            return {
                chatId: id,
                revision: nextRevision,
                redoCount: 0,
                source: target.source,
                startMessageId: target.startMessageId,
                targetMessageId: target.messageId,
                targetOrdinal: target.ordinal,
                deletedMessageIds: target.deletedMessageIds,
                cancelledRunIds,
                componentRevisions,
                loreChanged,
                projection: { pending: true },
            };
        } });
        this.#projectSafely(id);
        return { ok: true, ...response, ...this.#loadResponseIdentity(id, response.revision), projection: this.#projectionStatus(id) };
    }

    getStatus() {
        const database = fs.statSync(this.databasePath);
        const walPath = `${this.databasePath}-wal`;
        return {
            healthy: true,
            writable: !this.projectionError,
            databasePath: this.databasePath,
            databaseBytes: database.size,
            walBytes: fs.existsSync(walPath) ? fs.statSync(walPath).size : 0,
            liveChats: Number(this.database.prepare('SELECT count(*) AS count FROM chats WHERE deleted_at IS NULL').get().count),
            deletedChats: Number(this.database.prepare('SELECT count(*) AS count FROM chats WHERE deleted_at IS NOT NULL').get().count),
            messageBytes: Number(this.database.prepare('SELECT coalesce(sum(length(payload_json)), 0) AS bytes FROM chat_messages').get().bytes),
            draftBytes: Number(this.database.prepare('SELECT coalesce(sum(length(payload_json)), 0) AS bytes FROM chat_stream_drafts').get().bytes),
            dirtyProjections: Number(this.database.prepare('SELECT count(*) AS count FROM chats WHERE projection_dirty = 1').get().count),
            projectionTombstones: Number(this.database.prepare('SELECT count(*) AS count FROM chat_projection_tombstones').get().count),
            receiptRows: Number(this.database.prepare('SELECT count(*) AS count FROM chat_mutation_receipts').get().count),
            commitSequence: Number(this.database.prepare('SELECT coalesce(max(sequence), 0) AS sequence FROM user_commit_ledger').get().sequence),
            projectionBytes: directoryBytes(this.directories.chats) + directoryBytes(this.directories.groupChats),
            backupBytes: directoryBytes(path.join(this.userRoot, 'backups', 'user-state')),
            projectionError: this.projectionError?.message || null,
            recovery: this.redo.getStatus(),
        };
    }
}
