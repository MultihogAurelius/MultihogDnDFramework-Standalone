import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { userStateQuickCheckFailures } from '../user-state/quick-check.js';

// Recovery may open a pre-upgrade base before the lore repository. SQLite
// changesets require the destination to have at least the source column count.
export function migrateMapMemory(database, userRoot) {
    const columns = database.prepare('PRAGMA table_info(map_sites)').all();
    if (!columns.length || columns.some(column => column.name === 'player_memory_json')) return;

    const directory = path.join(userRoot, 'backups', 'user-state');
    fs.mkdirSync(directory, { recursive: true });
    const backup = path.join(directory, database.location()?.endsWith('.recovering')
        ? 'pre-map-memory-recovery.sqlite3' : 'pre-map-memory.sqlite3');
    const temporary = backup + '.tmp';
    fs.rmSync(temporary, { force: true });
    database.prepare('VACUUM INTO ?').run(temporary);
    const copy = new DatabaseSync(temporary, { readOnly: true, allowExtension: false });
    try {
        if (userStateQuickCheckFailures(copy).length) throw new Error('Map memory backup failed verification.');
    } finally {
        copy.close();
    }
    fs.renameSync(temporary, backup);

    database.exec('BEGIN IMMEDIATE');
    try {
        database.exec('ALTER TABLE map_sites ADD COLUMN player_memory_json TEXT CHECK (player_memory_json IS NULL OR json_valid(player_memory_json))');
        database.exec('COMMIT');
    } catch (error) {
        database.exec('ROLLBACK');
        throw error;
    }
}
