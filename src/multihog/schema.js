/**
 * Creates the first-party Multihog tables on an already configured user-state connection.
 * Kept shared because chat mutations and Multihog jobs must participate in the same transaction.
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function ensureMultihogSchema(database) {
    database.exec(`
        CREATE TABLE IF NOT EXISTS multihog_visual_subjects (
            id TEXT PRIMARY KEY,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            source_kind TEXT NOT NULL CHECK (source_kind IN ('player', 'lore', 'memo', 'scene')),
            source_key TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE(chat_id, source_kind, source_key)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_evolution_history (
            id TEXT PRIMARY KEY,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            compressed_payload BLOB NOT NULL,
            checksum TEXT NOT NULL,
            raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0),
            undone INTEGER NOT NULL CHECK (undone IN (0, 1)),
            created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_evolution_history_chat ON multihog_evolution_history(chat_id, created_at);
        CREATE TABLE IF NOT EXISTS multihog_llm_io_log (
            id TEXT PRIMARY KEY,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            run_id TEXT,
            job_id TEXT,
            purpose TEXT NOT NULL,
            direction TEXT NOT NULL CHECK (direction IN ('request', 'response')),
            compressed_payload BLOB NOT NULL,
            checksum TEXT NOT NULL,
            raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0),
            created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_llm_io_log_chat ON multihog_llm_io_log(chat_id, created_at);
        CREATE TABLE IF NOT EXISTS multihog_components (
            scope_type TEXT NOT NULL CHECK (scope_type IN ('global', 'campaign')),
            scope_id TEXT NOT NULL,
            component_name TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (revision > 0),
            payload TEXT NOT NULL CHECK (json_valid(payload)),
            checksum TEXT NOT NULL,
            mutation_id TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope_type, scope_id, component_name),
            CHECK ((scope_type = 'global' AND scope_id = 'current' AND component_name = 'global-config')
                OR (scope_type = 'campaign' AND component_name != 'global-config'))
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_components_scope
            ON multihog_components(scope_type, scope_id, component_name);
        CREATE TABLE IF NOT EXISTS multihog_mutation_receipts (
            mutation_id TEXT PRIMARY KEY,
            scope_type TEXT NOT NULL,
            scope_id TEXT NOT NULL,
            component_name TEXT NOT NULL,
            request_checksum TEXT NOT NULL,
            expected_revision INTEGER NOT NULL,
            response_json TEXT NOT NULL CHECK (json_valid(response_json)),
            committed_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_receipts_time ON multihog_mutation_receipts(committed_at);
        CREATE TABLE IF NOT EXISTS multihog_generation_receipts (
            mutation_id TEXT PRIMARY KEY,
            request_checksum TEXT NOT NULL,
            response_json TEXT NOT NULL CHECK (json_valid(response_json)),
            commit_sequence INTEGER NOT NULL,
            committed_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_generation_receipts_time
            ON multihog_generation_receipts(committed_at);
        CREATE TABLE IF NOT EXISTS multihog_lifecycle_events (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL,
            chat_id TEXT,
            message_id TEXT,
            variant_id TEXT,
            generation_id TEXT,
            chat_revision INTEGER,
            component_revisions_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(component_revisions_json)),
            mutation_id TEXT NOT NULL,
            payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
            committed_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_events_chat ON multihog_lifecycle_events(chat_id, sequence DESC);

        CREATE TABLE IF NOT EXISTS multihog_generation_profiles (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL,
            config_json TEXT NOT NULL CHECK (json_valid(config_json)),
            secret_refs_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(secret_refs_json)),
            revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_generation_runs (
            id TEXT PRIMARY KEY,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            user_message_id TEXT REFERENCES chat_messages(message_id) ON DELETE SET NULL,
            assistant_message_id TEXT,
            selected_variant_id TEXT,
            status TEXT NOT NULL CHECK (status IN (
                'queued', 'streaming', 'awaiting_client_tool', 'finalized', 'failed', 'aborted', 'barrier_failed'
            )),
            profile_snapshot_json TEXT NOT NULL CHECK (json_valid(profile_snapshot_json)),
            prompt_snapshot_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(prompt_snapshot_json)),
            input_revisions_json TEXT NOT NULL CHECK (json_valid(input_revisions_json)),
            draft_id TEXT REFERENCES chat_stream_drafts(draft_id) ON DELETE SET NULL,
            error_json TEXT CHECK (error_json IS NULL OR json_valid(error_json)),
            mutation_id TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            finalized_at INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_runs_chat ON multihog_generation_runs(chat_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS multihog_runs_status ON multihog_generation_runs(status, updated_at);
        CREATE TABLE IF NOT EXISTS multihog_rebuild_profiles (
            chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
            profile_json TEXT NOT NULL CHECK (json_valid(profile_json)),
            checksum TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_generation_jobs (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES multihog_generation_runs(id) ON DELETE CASCADE,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            required INTEGER NOT NULL DEFAULT 1 CHECK (required IN (0, 1)),
            status TEXT NOT NULL CHECK (status IN (
                'queued', 'running', 'waiting_retry', 'awaiting_client_tool', 'succeeded', 'failed', 'waived', 'cancelled'
            )),
            dependencies_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(dependencies_json)),
            input_revisions_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(input_revisions_json)),
            payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
            output_json TEXT CHECK (output_json IS NULL OR json_valid(output_json)),
            attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0 AND attempt_count <= 4),
            next_attempt_at INTEGER,
            lease_token TEXT,
            lease_expires_at INTEGER,
            error_json TEXT CHECK (error_json IS NULL OR json_valid(error_json)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            completed_at INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_jobs_ready
            ON multihog_generation_jobs(status, next_attempt_at, created_at);
        CREATE INDEX IF NOT EXISTS multihog_jobs_chat
            ON multihog_generation_jobs(chat_id, required, status, created_at);
        CREATE INDEX IF NOT EXISTS multihog_jobs_run
            ON multihog_generation_jobs(run_id, status);
        CREATE TABLE IF NOT EXISTS multihog_narrator_tools (
            run_id TEXT NOT NULL REFERENCES multihog_generation_runs(id) ON DELETE CASCADE,
            call_id TEXT NOT NULL,
            ordinal INTEGER NOT NULL,
            call_json TEXT NOT NULL CHECK (json_valid(call_json)),
            call_checksum TEXT NOT NULL,
            result_json TEXT NOT NULL CHECK (json_valid(result_json)),
            result_checksum TEXT NOT NULL,
            effects BLOB,
            effects_checksum TEXT,
            effects_bytes INTEGER NOT NULL DEFAULT 0,
            committed_at INTEGER NOT NULL,
            PRIMARY KEY (run_id, call_id),
            UNIQUE (run_id, ordinal)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_utility_runs (
            id TEXT PRIMARY KEY,
            caller_id TEXT NOT NULL,
            purpose TEXT NOT NULL,
            scope_type TEXT NOT NULL CHECK (scope_type IN ('global', 'campaign')),
            scope_id TEXT NOT NULL,
            chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
            status TEXT NOT NULL CHECK (status IN (
                'queued', 'running', 'waiting_retry', 'succeeded', 'failed', 'cancelled'
            )),
            profile_id TEXT NOT NULL,
            profile_revision INTEGER NOT NULL CHECK (profile_revision > 0),
            profile_snapshot_json TEXT NOT NULL CHECK (json_valid(profile_snapshot_json)),
            messages_json TEXT NOT NULL CHECK (json_valid(messages_json)),
            tools_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tools_json)),
            policy_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(policy_json)),
            input_revisions_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(input_revisions_json)),
            output_json TEXT CHECK (output_json IS NULL OR json_valid(output_json)),
            attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0 AND attempt_count <= 4),
            next_attempt_at INTEGER,
            lease_token TEXT,
            lease_expires_at INTEGER,
            error_json TEXT CHECK (error_json IS NULL OR json_valid(error_json)),
            mutation_id TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            completed_at INTEGER,
            CHECK ((scope_type = 'global' AND scope_id = 'current' AND chat_id IS NULL)
                OR (scope_type = 'campaign' AND scope_id = chat_id AND chat_id IS NOT NULL))
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_utility_ready
            ON multihog_utility_runs(status, next_attempt_at, created_at);
        CREATE INDEX IF NOT EXISTS multihog_utility_scope
            ON multihog_utility_runs(scope_type, scope_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS multihog_image_jobs (
            id TEXT PRIMARY KEY,
            chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
            request_json TEXT NOT NULL CHECK (json_valid(request_json)),
            status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting_retry', 'succeeded', 'failed', 'cancelled')),
            revision INTEGER NOT NULL DEFAULT 1,
            attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 4),
            lease_token TEXT,
            lease_expires_at INTEGER,
            next_attempt_at INTEGER,
            output_json TEXT CHECK (output_json IS NULL OR json_valid(output_json)),
            error_json TEXT CHECK (error_json IS NULL OR json_valid(error_json)),
            mutation_id TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            completed_at INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_images_ready
            ON multihog_image_jobs(status, next_attempt_at, created_at);
        CREATE TABLE IF NOT EXISTS multihog_image_media (
            checksum TEXT PRIMARY KEY,
            content_type TEXT NOT NULL,
            content BLOB NOT NULL,
            created_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_message_variants (
            id TEXT PRIMARY KEY,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            message_id TEXT NOT NULL REFERENCES chat_messages(message_id) ON DELETE CASCADE,
            source_run_id TEXT REFERENCES multihog_generation_runs(id) ON DELETE SET NULL,
            payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
            checksum TEXT NOT NULL,
            has_effects INTEGER NOT NULL DEFAULT 0 CHECK (has_effects IN (0, 1)),
            created_at INTEGER NOT NULL,
            UNIQUE (message_id, checksum)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_variants_message
            ON multihog_message_variants(message_id, created_at);
        CREATE TABLE IF NOT EXISTS multihog_message_occupancy (
            message_id TEXT NOT NULL REFERENCES chat_messages(message_id) ON DELETE CASCADE,
            variant_id TEXT NOT NULL REFERENCES multihog_message_variants(id) ON DELETE CASCADE,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            version INTEGER NOT NULL CHECK (version >= 1),
            kind TEXT NOT NULL CHECK (kind IN ('mapped', 'open_country', 'unmapped', 'uncertain')),
            site_id TEXT,
            area_id TEXT,
            payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
            checksum TEXT NOT NULL,
            committed_at INTEGER NOT NULL,
            PRIMARY KEY (message_id, variant_id),
            CHECK (
                (kind = 'mapped' AND site_id IS NOT NULL AND length(site_id) > 0 AND area_id IS NOT NULL AND length(area_id) > 0)
                OR (kind <> 'mapped' AND site_id IS NULL AND area_id IS NULL)
            )
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_message_occupancy_chat
            ON multihog_message_occupancy(chat_id, committed_at DESC);
        CREATE INDEX IF NOT EXISTS multihog_message_occupancy_variant
            ON multihog_message_occupancy(variant_id);
        CREATE TABLE IF NOT EXISTS multihog_migration_issues (
            id TEXT PRIMARY KEY,
            migration_key TEXT NOT NULL,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            message_id TEXT REFERENCES chat_messages(message_id) ON DELETE CASCADE,
            variant_id TEXT REFERENCES multihog_message_variants(id) ON DELETE CASCADE,
            issue_code TEXT NOT NULL,
            raw_value TEXT NOT NULL DEFAULT '',
            details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
            created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_migration_issues_chat
            ON multihog_migration_issues(chat_id, migration_key, created_at DESC);
        CREATE TABLE IF NOT EXISTS multihog_bench_timers (
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            id TEXT NOT NULL,
            member_id TEXT NOT NULL,
            member_label TEXT NOT NULL,
            task TEXT NOT NULL,
            benched_at INTEGER CHECK (benched_at >= 0),
            return_at INTEGER CHECK (return_at >= 0),
            duration INTEGER NOT NULL CHECK (duration > 0),
            dc INTEGER NOT NULL CHECK (dc BETWEEN 5 AND 30),
            modifier INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'BENCHED' CHECK (status IN ('BENCHED', 'PENDING_RESOLUTION', 'OVERDUE', 'RESOLVED')),
            roll_result_json TEXT CHECK (roll_result_json IS NULL OR json_valid(roll_result_json)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            original_return_at INTEGER NOT NULL DEFAULT -1 CHECK (original_return_at >= -1),
            is_early INTEGER NOT NULL DEFAULT 0 CHECK (is_early IN (0, 1)),
            trigger_duration INTEGER NOT NULL DEFAULT 0 CHECK (trigger_duration >= 0),
            PRIMARY KEY (chat_id, id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_bench_returns (
            chat_id TEXT NOT NULL,
            timer_id TEXT NOT NULL,
            variant_id TEXT NOT NULL REFERENCES multihog_message_variants(id) ON DELETE CASCADE,
            PRIMARY KEY (chat_id, timer_id, variant_id),
            FOREIGN KEY (chat_id, timer_id) REFERENCES multihog_bench_timers(chat_id, id) ON DELETE CASCADE
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_bench_returns_variant ON multihog_bench_returns(variant_id);
        CREATE TABLE IF NOT EXISTS multihog_bench_departures (
            chat_id TEXT NOT NULL,
            timer_id TEXT NOT NULL,
            variant_id TEXT NOT NULL REFERENCES multihog_message_variants(id) ON DELETE CASCADE,
            PRIMARY KEY (chat_id, timer_id, variant_id),
            FOREIGN KEY (chat_id, timer_id) REFERENCES multihog_bench_timers(chat_id, id) ON DELETE CASCADE
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_bench_departures_variant ON multihog_bench_departures(variant_id);
        CREATE TABLE IF NOT EXISTS multihog_variant_selection (
            message_id TEXT PRIMARY KEY REFERENCES chat_messages(message_id) ON DELETE CASCADE,
            variant_id TEXT NOT NULL REFERENCES multihog_message_variants(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
            selected_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_variant_slots (
            message_id TEXT NOT NULL REFERENCES chat_messages(message_id) ON DELETE CASCADE,
            swipe_id INTEGER NOT NULL CHECK (swipe_id >= 0),
            variant_id TEXT NOT NULL REFERENCES multihog_message_variants(id) ON DELETE CASCADE,
            PRIMARY KEY (message_id, swipe_id),
            UNIQUE (variant_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_variant_tombstones (
            variant_id TEXT PRIMARY KEY REFERENCES multihog_message_variants(id) ON DELETE CASCADE,
            deleted_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_variant_effect_blobs (
            checksum TEXT PRIMARY KEY,
            compressed_json BLOB NOT NULL,
            raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_variant_effect_sets (
            variant_id TEXT PRIMARY KEY REFERENCES multihog_message_variants(id) ON DELETE CASCADE,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            effect_json BLOB NOT NULL,
            checksum TEXT NOT NULL,
            raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0),
            selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
            invalidated_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_effect_pruning
            ON multihog_variant_effect_sets(selected, created_at);
        CREATE INDEX IF NOT EXISTS multihog_effect_checksum ON multihog_variant_effect_sets(checksum);
        CREATE TABLE IF NOT EXISTS multihog_provider_accounting (
            id TEXT PRIMARY KEY,
            run_id TEXT REFERENCES multihog_generation_runs(id) ON DELETE CASCADE,
            utility_run_id TEXT REFERENCES multihog_utility_runs(id) ON DELETE CASCADE,
            job_id TEXT REFERENCES multihog_generation_jobs(id) ON DELETE CASCADE,
            footprint_json TEXT NOT NULL CHECK (json_valid(footprint_json)),
            usage_json TEXT CHECK (usage_json IS NULL OR json_valid(usage_json)),
            status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'cancelled')),
            usage_status TEXT NOT NULL CHECK (usage_status IN ('pending', 'reported', 'missing', 'invalid')),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            CHECK ((run_id IS NOT NULL AND job_id IS NOT NULL AND utility_run_id IS NULL)
                OR (run_id IS NULL AND job_id IS NULL AND utility_run_id IS NOT NULL))
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_provider_accounting_run ON multihog_provider_accounting(run_id, created_at);
        CREATE INDEX IF NOT EXISTS multihog_provider_accounting_utility ON multihog_provider_accounting(utility_run_id, created_at);
        CREATE TABLE IF NOT EXISTS multihog_stale_waivers (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES multihog_generation_runs(id) ON DELETE CASCADE,
            chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
            failed_job_ids_json TEXT NOT NULL CHECK (json_valid(failed_job_ids_json)),
            input_revisions_json TEXT NOT NULL CHECK (json_valid(input_revisions_json)),
            mutation_id TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL
        ) STRICT;

        -- Independent author worlds have no chats row, player message, or load token.
        -- Their scope ID is the runtime world UUID, never a campaign/chat identity.
        CREATE TABLE IF NOT EXISTS multihog_world_simulations (
            id TEXT PRIMARY KEY,
            library_world_id TEXT NOT NULL,
            library_revision INTEGER NOT NULL CHECK (library_revision > 0),
            title TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (revision > 0),
            status TEXT NOT NULL CHECK (status IN ('ready', 'running', 'failed')),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_world_simulations_library
            ON multihog_world_simulations(library_world_id, created_at);
        CREATE TABLE IF NOT EXISTS multihog_world_schedules (
            world_id TEXT PRIMARY KEY REFERENCES multihog_world_simulations(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL CHECK (revision >= 0),
            enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
            advance_minutes INTEGER NOT NULL CHECK (advance_minutes > 0),
            interval_ms INTEGER NOT NULL CHECK (interval_ms > 0),
            profile_id TEXT NOT NULL,
            profile_revision INTEGER NOT NULL CHECK (profile_revision >= 0),
            options_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(options_json)),
            next_run_at INTEGER NOT NULL,
            mutation_id TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_world_generation_runs (
            id TEXT PRIMARY KEY,
            world_id TEXT NOT NULL REFERENCES multihog_world_simulations(id) ON DELETE CASCADE,
            status TEXT NOT NULL CHECK (status IN ('queued', 'streaming', 'finalized', 'failed', 'aborted')),
            profile_snapshot_json TEXT NOT NULL CHECK (json_valid(profile_snapshot_json)),
            prompt_snapshot_json TEXT NOT NULL CHECK (json_valid(prompt_snapshot_json)),
            input_revisions_json TEXT NOT NULL CHECK (json_valid(input_revisions_json)),
            mutation_id TEXT NOT NULL UNIQUE,
            error_json TEXT CHECK (error_json IS NULL OR json_valid(error_json)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            finalized_at INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_world_runs_world
            ON multihog_world_generation_runs(world_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS multihog_world_generation_jobs (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES multihog_world_generation_runs(id) ON DELETE CASCADE,
            world_id TEXT NOT NULL REFERENCES multihog_world_simulations(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            required INTEGER NOT NULL DEFAULT 1 CHECK (required IN (0, 1)),
            status TEXT NOT NULL CHECK (status IN (
                'queued', 'running', 'waiting_retry', 'succeeded', 'failed', 'waived', 'cancelled'
            )),
            dependencies_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(dependencies_json)),
            input_revisions_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(input_revisions_json)),
            payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
            output_json TEXT CHECK (output_json IS NULL OR json_valid(output_json)),
            attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0 AND attempt_count <= 4),
            next_attempt_at INTEGER,
            lease_token TEXT,
            lease_expires_at INTEGER,
            error_json TEXT CHECK (error_json IS NULL OR json_valid(error_json)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            completed_at INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_world_jobs_ready
            ON multihog_world_generation_jobs(world_id, status, next_attempt_at, created_at);
        CREATE TABLE IF NOT EXISTS multihog_evolution_forums (
            world_id TEXT PRIMARY KEY REFERENCES multihog_world_simulations(id) ON DELETE CASCADE,
            enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
            knowledge_boundary INTEGER NOT NULL DEFAULT 1 CHECK (knowledge_boundary IN (0, 1)),
            dedicated INTEGER NOT NULL DEFAULT 0 CHECK (dedicated IN (0, 1)),
            sequence INTEGER NOT NULL DEFAULT 0,
            pinned_job TEXT,
            cutoff INTEGER NOT NULL DEFAULT 0,
            last_window INTEGER,
            last_delivery_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(last_delivery_json))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_evolution_forum_posts (
            world_id TEXT NOT NULL REFERENCES multihog_evolution_forums(world_id) ON DELETE CASCADE,
            sequence INTEGER NOT NULL,
            site_id TEXT NOT NULL,
            speaker TEXT NOT NULL,
            minutes INTEGER NOT NULL,
            time_label TEXT NOT NULL,
            text TEXT NOT NULL,
            thread INTEGER NOT NULL,
            thread_site_id TEXT NOT NULL,
            parent INTEGER,
            source_job TEXT NOT NULL,
            cycle_id TEXT NOT NULL DEFAULT '',
            round INTEGER NOT NULL DEFAULT 0,
            committed_at INTEGER NOT NULL,
            PRIMARY KEY (world_id, sequence),
            UNIQUE (world_id, site_id, cycle_id, round)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_evolution_forum_rounds (
            world_id TEXT NOT NULL REFERENCES multihog_evolution_forums(world_id) ON DELETE CASCADE,
            cycle_id TEXT NOT NULL,
            round INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
            cutoff INTEGER NOT NULL DEFAULT 0,
            world_minutes INTEGER NOT NULL,
            world_time_label TEXT NOT NULL,
            world_revision INTEGER NOT NULL,
            knowledge_boundary INTEGER NOT NULL DEFAULT 1 CHECK (knowledge_boundary IN (0, 1)),
            round_count INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            closed_at INTEGER,
            PRIMARY KEY (world_id, cycle_id, round)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_evolution_forum_receipts (
            world_id TEXT NOT NULL,
            cycle_id TEXT NOT NULL,
            round INTEGER NOT NULL,
            site_id TEXT NOT NULL,
            outcome TEXT NOT NULL CHECK (outcome IN ('posted', 'silent', 'invalid_post', 'invalid_text', 'invalid_count', 'undelivered_parent', 'failed', 'timeout')),
            post_sequence INTEGER,
            error TEXT,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (world_id, cycle_id, round, site_id),
            FOREIGN KEY (world_id, cycle_id, round) REFERENCES multihog_evolution_forum_rounds(world_id, cycle_id, round) ON DELETE CASCADE
        ) STRICT;
        CREATE TABLE IF NOT EXISTS multihog_world_evolution_history (
            id TEXT PRIMARY KEY,
            world_id TEXT NOT NULL REFERENCES multihog_world_simulations(id) ON DELETE CASCADE,
            run_id TEXT,
            compressed_payload BLOB NOT NULL,
            checksum TEXT NOT NULL,
            raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0),
            created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_world_history_world
            ON multihog_world_evolution_history(world_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS multihog_chronicle_accounts (
            id TEXT PRIMARY KEY,
            owner_kind TEXT NOT NULL CHECK (owner_kind IN ('campaign', 'world')),
            owner_id TEXT NOT NULL,
            chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
            world_id TEXT REFERENCES multihog_world_simulations(id) ON DELETE CASCADE,
            scope_id TEXT NOT NULL,
            variant_id TEXT NOT NULL DEFAULT '',
            audience TEXT NOT NULL CHECK (audience IN ('author', 'player')),
            tick_id TEXT NOT NULL,
            job_id TEXT NOT NULL,
            history_id TEXT,
            evidence_revision TEXT NOT NULL,
            selection_key TEXT NOT NULL DEFAULT '',
            is_complete INTEGER NOT NULL CHECK (is_complete IN (0, 1)),
            revision INTEGER NOT NULL CHECK (revision > 0),
            payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
            metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
            checksum TEXT NOT NULL,
            raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            CHECK ((owner_kind = 'campaign' AND chat_id = owner_id AND world_id IS NULL)
                OR (owner_kind = 'world' AND world_id = owner_id AND chat_id IS NULL)),
            CHECK ((selection_key = '' AND is_complete = 1)
                OR (selection_key != '' AND is_complete = 0)),
            UNIQUE (owner_kind, owner_id, scope_id, variant_id, audience, tick_id, evidence_revision, selection_key)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS multihog_chronicle_owner_lookup
            ON multihog_chronicle_accounts(owner_kind, owner_id, scope_id, audience, updated_at DESC);
        CREATE INDEX IF NOT EXISTS multihog_chronicle_tick_lookup
            ON multihog_chronicle_accounts(owner_kind, owner_id, tick_id, evidence_revision);
        CREATE INDEX IF NOT EXISTS multihog_chronicle_job_lookup
            ON multihog_chronicle_accounts(owner_kind, owner_id, job_id);
        CREATE TABLE IF NOT EXISTS multihog_spectator_sessions (
            chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
            status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN (
                'inactive', 'paused', 'running', 'stepping', 'stopping', 'stopped'
            )),
            pending_stop_target TEXT CHECK (pending_stop_target IS NULL OR pending_stop_target IN ('paused', 'inactive')),
            preset TEXT NOT NULL DEFAULT 'roleplay' CHECK (preset IN ('roleplay', 'competitive')),
            objective TEXT NOT NULL DEFAULT '',
            orders TEXT NOT NULL DEFAULT '',
            orders_revision INTEGER NOT NULL DEFAULT 1 CHECK (orders_revision > 0),
            turn_limit INTEGER CHECK (turn_limit IS NULL OR turn_limit >= 1),
            turns_completed INTEGER NOT NULL DEFAULT 0 CHECK (turns_completed >= 0),
            delay_ms INTEGER NOT NULL DEFAULT 1500 CHECK (delay_ms >= 0 AND delay_ms <= 30000),
            controller_id TEXT,
            authority_epoch INTEGER NOT NULL DEFAULT 1 CHECK (authority_epoch > 0),
            active_pilot_run_id TEXT REFERENCES multihog_utility_runs(id) ON DELETE SET NULL,
            active_generation_run_id TEXT REFERENCES multihog_generation_runs(id) ON DELETE SET NULL,
            pending_submission_json TEXT CHECK (pending_submission_json IS NULL OR json_valid(pending_submission_json)),
            last_action_message_id TEXT,
            last_action_text TEXT NOT NULL DEFAULT '',
            stop_reason_json TEXT CHECK (stop_reason_json IS NULL OR json_valid(stop_reason_json)),
            action_history_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(action_history_json)),
            location_history_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(location_history_json)),
            updated_at INTEGER NOT NULL
        ) STRICT;
    `);
    const variantColumns = new Set(database.prepare('PRAGMA table_info(multihog_message_variants)').all().map(row => row.name));
    if (!variantColumns.has('has_effects')) {
        const ownTx = !database.isTransaction;
        if (ownTx) database.exec('BEGIN IMMEDIATE');
        try {
            database.exec(`
                ALTER TABLE multihog_message_variants ADD COLUMN has_effects INTEGER NOT NULL DEFAULT 0 CHECK (has_effects IN (0, 1));
                UPDATE multihog_message_variants SET has_effects = 1 WHERE id IN (
                    SELECT variant_id FROM multihog_variant_effect_sets WHERE raw_bytes > 0
                );
            `);
            if (ownTx) database.exec('COMMIT');
        } catch (error) {
            if (ownTx) database.exec('ROLLBACK');
            throw error;
        }
    }
    const timerColumns = new Set(database.prepare('PRAGMA table_info(multihog_bench_timers)').all().map(row => row.name));
    if (!timerColumns.has('original_return_at')) {
        const ownTx = !database.isTransaction;
        if (ownTx) database.exec('BEGIN IMMEDIATE');
        try {
            database.exec(`
                ALTER TABLE multihog_bench_timers ADD COLUMN original_return_at INTEGER NOT NULL DEFAULT -1 CHECK (original_return_at >= -1);
                ALTER TABLE multihog_bench_timers ADD COLUMN is_early INTEGER NOT NULL DEFAULT 0 CHECK (is_early IN (0, 1));
                ALTER TABLE multihog_bench_timers ADD COLUMN trigger_duration INTEGER NOT NULL DEFAULT 0 CHECK (trigger_duration >= 0);
            `);
            backfillBenchReturnTimes(database);
            if (ownTx) database.exec('COMMIT');
        } catch (error) {
            if (ownTx) database.exec('ROLLBACK');
            throw error;
        }
    }
    const forumColumns = new Set(database.prepare('PRAGMA table_info(multihog_evolution_forums)').all().map(row => row.name));
    if (!forumColumns.has('knowledge_boundary')) {
        const ownTx = !database.isTransaction;
        if (ownTx) database.exec('BEGIN IMMEDIATE');
        try {
            database.exec(`ALTER TABLE multihog_evolution_forums ADD COLUMN knowledge_boundary INTEGER NOT NULL DEFAULT 1 CHECK (knowledge_boundary IN (0, 1))`);
            if (ownTx) database.exec('COMMIT');
        } catch (error) {
            if (ownTx) database.exec('ROLLBACK');
            throw error;
        }
    }
    if (forumColumns.size > 0 && !forumColumns.has('dedicated')) {
        const ownTx = !database.isTransaction;
        if (ownTx) database.exec('BEGIN IMMEDIATE');
        try {
            database.exec(`ALTER TABLE multihog_evolution_forums ADD COLUMN dedicated INTEGER NOT NULL DEFAULT 0 CHECK (dedicated IN (0, 1))`);
            if (ownTx) database.exec('COMMIT');
        } catch (error) {
            if (ownTx) database.exec('ROLLBACK');
            throw error;
        }
    }
    // Rebuild forum posts table to replace the one-post-per-timestamp constraint
    // with one-post-per-site-per-round, enabling dedicated discussion rounds.
    const forumPostColumns = new Set(database.prepare('PRAGMA table_info(multihog_evolution_forum_posts)').all().map(row => row.name));
    if (forumPostColumns.size > 0 && !forumPostColumns.has('cycle_id')) {
        const ownTx = !database.isTransaction;
        if (ownTx) database.exec('BEGIN IMMEDIATE');
        try {
            database.exec(`
                CREATE TABLE multihog_evolution_forum_posts_next (
                    world_id TEXT NOT NULL REFERENCES multihog_evolution_forums(world_id) ON DELETE CASCADE,
                    sequence INTEGER NOT NULL,
                    site_id TEXT NOT NULL,
                    speaker TEXT NOT NULL,
                    minutes INTEGER NOT NULL,
                    time_label TEXT NOT NULL,
                    text TEXT NOT NULL,
                    thread INTEGER NOT NULL,
                    thread_site_id TEXT NOT NULL,
                    parent INTEGER,
                    source_job TEXT NOT NULL,
                    cycle_id TEXT NOT NULL DEFAULT '',
                    round INTEGER NOT NULL DEFAULT 0,
                    committed_at INTEGER NOT NULL,
                    PRIMARY KEY (world_id, sequence),
                    UNIQUE (world_id, site_id, cycle_id, round)
                ) STRICT;
                INSERT INTO multihog_evolution_forum_posts_next
                    (world_id, sequence, site_id, speaker, minutes, time_label, text, thread, thread_site_id, parent, source_job, cycle_id, round, committed_at)
                    SELECT world_id, sequence, site_id, speaker, minutes, time_label, text, thread, thread_site_id, parent, source_job, '', 0, committed_at
                    FROM multihog_evolution_forum_posts;
                DROP TABLE multihog_evolution_forum_posts;
                ALTER TABLE multihog_evolution_forum_posts_next RENAME TO multihog_evolution_forum_posts;
            `);
            if (ownTx) database.exec('COMMIT');
        } catch (error) {
            if (ownTx && database.isTransaction) database.exec('ROLLBACK');
            throw error;
        }
    }
    const subjectTable = database.prepare('SELECT sql FROM sqlite_master WHERE type = \'table\' AND name = \'multihog_visual_subjects\'').get();
    if (subjectTable?.sql && !subjectTable.sql.includes('\'scene\'')) {
        const ownTx = !database.isTransaction;
        if (ownTx) database.exec('BEGIN IMMEDIATE');
        try {
            database.exec(`
                CREATE TABLE multihog_visual_subjects_next (
                    id TEXT PRIMARY KEY,
                    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    source_kind TEXT NOT NULL CHECK (source_kind IN ('player', 'lore', 'memo', 'scene')),
                    source_key TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    UNIQUE(chat_id, source_kind, source_key)
                ) STRICT;
                INSERT INTO multihog_visual_subjects_next(id, chat_id, source_kind, source_key, created_at)
                    SELECT id, chat_id, source_kind, source_key, created_at FROM multihog_visual_subjects;
                DROP TABLE multihog_visual_subjects;
                ALTER TABLE multihog_visual_subjects_next RENAME TO multihog_visual_subjects;
            `);
            if (ownTx) database.exec('COMMIT');
        } catch (error) {
            if (ownTx && database.isTransaction) database.exec('ROLLBACK');
            throw error;
        }
    }
}

/** Unanchored timers keep the -1 sentinel until a world clock is available. */
export function backfillBenchReturnTimes(database) {
    database.exec(`UPDATE multihog_bench_timers SET original_return_at = return_at
        WHERE original_return_at = -1 AND return_at IS NOT NULL`);
}
