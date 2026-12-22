import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
const settingsHtml = readFileSync(new URL('../settings.html', import.meta.url), 'utf8');

describe('State Tracker settings', () => {
    it('places Connection Settings after Enable Multihog Framework', () => {
        const enableAt = settingsHtml.indexOf('id="rpg_tracker_enabled"');
        const connectionAt = settingsHtml.indexOf('id="rpg_tracker_connection_source"');
        const inventoryAt = settingsHtml.indexOf('id="rpg_inventory_config_block"');
        const corePromptAt = settingsHtml.indexOf('<b>Core Prompt</b>');

        expect(enableAt).toBeGreaterThanOrEqual(0);
        expect(connectionAt).toBeGreaterThan(enableAt);
        expect(inventoryAt).toBeGreaterThan(connectionAt);
        expect(corePromptAt).toBeGreaterThan(inventoryAt);
    });
});
