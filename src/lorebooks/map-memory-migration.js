import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { userStateQuickCheckFailures } from '../user-state/quick-check.js';

// Recovery may open a pre-upgrade base before the lore repository. SQLite
// changesets require the destination to have at least the source column count.
export function migrateMapMemory(database, userRoot) {
    const columns = database.prepare('PRAGMA table_info(map_sites)').all();
    const memory = columns.length && !columns.some(column => column.name === 'player_memory_json');
    const areas = database.prepare('PRAGMA table_info(map_areas)').all();
    const missingX = areas.length && !areas.some(column => column.name === 'layout_x');
    const missingY = areas.length && !areas.some(column => column.name === 'layout_y');
    const layout = missingX || missingY;
    if (!memory && !layout) return;

    const directory = path.join(userRoot, 'backups', 'user-state');
    fs.mkdirSync(directory, { recursive: true });
    const suffix = database.location()?.endsWith('.recovering') ? '-recovery' : '';
    const backup = path.join(directory, 'pre-map-' + (memory ? 'memory' : 'layout') + suffix + '.sqlite3');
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
        if (missingX) database.exec('ALTER TABLE map_areas ADD COLUMN layout_x INTEGER');
        if (missingY) database.exec('ALTER TABLE map_areas ADD COLUMN layout_y INTEGER');
        if (memory) database.exec('ALTER TABLE map_sites ADD COLUMN player_memory_json TEXT CHECK (player_memory_json IS NULL OR json_valid(player_memory_json))');
        database.exec('COMMIT');
    } catch (error) {
        database.exec('ROLLBACK');
        throw error;
    }
}
