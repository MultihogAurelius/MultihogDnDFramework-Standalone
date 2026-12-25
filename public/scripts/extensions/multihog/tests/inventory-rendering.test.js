import './renderer-fixture.js';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rendererSettings } from './renderer-fixture-state.js';

vi.mock('../portrait-storage.js', () => ({
    lookupCustomPortraitSrc: () => '',
}));

import { blockToItems, renderMemoAsCards } from '../renderer.js';

const SILVER_MARK_SCHEMA = {
    version: 1,
    tiers: [
        {
            slot: 'high',
            name: 'Silver Mark',
            unit: 'SM',
            aliases: ['Silver Marks', 'Mark', 'Marks'],
            emoji: '💰',
            value: 10,
            prefix: false,
            tone: 'silver',
        },
        {
            slot: 'low',
            name: 'Shard',
            unit: 'Shards',
            aliases: ['Shard'],
            emoji: '🪙',
            value: 1,
            prefix: false,
            tone: 'copper',
        },
    ],
    usdPeg: '1 SM ≈ $10 USD, 1 Shard ≈ $1 USD',
    benchmarks: 'Meal 3 Shards | Labor 1 SM | Shortsword 10 SM | Cottage 500 SM',
    tradeRule: 'Scale proportionally.',
};

describe('inventory item rendering', () => {
    const originalWorthMode = rendererSettings.inventoryWorthMode;
    const originalShowTotal = rendererSettings.showTotalInventoryValue;
    const originalEconomySchema = rendererSettings.economySchema;

    beforeEach(() => {
        rendererSettings.inventoryWorthMode = 'hover';
        rendererSettings.showTotalInventoryValue = true;
        rendererSettings.economySchema = null;
    });

    afterEach(() => {
        rendererSettings.inventoryWorthMode = originalWorthMode;
        rendererSettings.showTotalInventoryValue = originalShowTotal;
        rendererSettings.economySchema = originalEconomySchema;
    });

    it('preserves commas inside bullet-delimited D&D item names', () => {
        const items = blockToItems('INVENTORY', `
Gear:
- 🪄 [Rare] [E] Runekind, Quarterstaff +2 (1d6+2 Bludgeoning, +2 to hit; arcane focus) (~4,500 GP)
- 🔪 [Uncommon] Rune-Tooth, Dagger +1 (1d4+1 Piercing, +1 to hit; finesse; thrown 20/60) (~330 GP)
`);
        const html = items.join('');

        expect(html.match(/class="rt-card-item rt-inventory-item/g)).toHaveLength(2);
        expect(html).toContain('Runekind, Quarterstaff +2');
        expect(html).toContain('Rune-Tooth, Dagger +1');
    });

    it('still supports legacy non-bulleted comma-separated inventory lines', () => {
        const items = blockToItems('INVENTORY', `
Gear:
Rope, Torch, Rations
`);
        const html = items.join('');

        expect(html.match(/class="rt-card-item rt-inventory-item/g)).toHaveLength(3);
        expect(html).toContain('Rope');
        expect(html).toContain('Torch');
        expect(html).toContain('Rations');
    });

    it('keeps category text and bullet color controls independent', () => {
        const styles = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

        expect(styles).toMatch(/\.rt-card-item::before\s*\{[^}]*color:\s*var\(--rt-cat-bullet-color,\s*var\(--rt-text-muted\)\);/s);
        expect(styles).toMatch(/\.rt-section-body\[style\*="--rt-cat-text-color"\] \.rt-inventory-item > span:not\(\.rt-coin-badge\)\s*\{[^}]*color:\s*var\(--rt-cat-text-color\)\s*!important;/s);
    });

    it('pipes economySchema units, emojis, colors, inline worths, and totals into INVENTORY badges', () => {
        rendererSettings.inventoryWorthMode = 'display';
        rendererSettings.economySchema = SILVER_MARK_SCHEMA;

        const memo = `[INVENTORY]
Gear:
- 🗡️ Shortsword (~10 SM)
- 🪢 Rope, 50 ft
Other Items:
- 🧪 Injury poison x2 (Fort DC 14 or 1d2 Str for 1 min; ~12 SM each)
- 💎 Crystal Shard
- 💰 11 SM
- 11 SM
- 🪙 35 Shards
[/INVENTORY]`;
        const items = blockToItems('INVENTORY', memo.replace(/^\[INVENTORY\]|\[\/INVENTORY\]$/g, ''));
        const html = items.join('');

        // Display-mode worth badge on Shortsword
        expect(html).toContain('title="Worth: 10 SM"');
        expect(html).toContain('💰 10 SM');
        // Inline semicolon worth on Injury poison
        expect(html).toContain('title="Effect: Fort DC 14 or 1d2 Str for 1 min\nWorth: 12 SM each"');
        expect(html).toContain('💰 12 SM each');
        // Bare currency lines (both with and without leading emoji) render with single configured emoji
        expect(html.match(/💰 11 SM/g)).toHaveLength(2);
        expect(html).not.toContain('💰 💰');
        expect(html).toContain('🪙 35 Shards');
        expect(html).toContain('color:#c0c0c0');
        expect(html).toContain('color:#cd7f32');
        // False-positive guards: Crystal Shard & Rope, 50 ft remain normal items
        expect(html).toContain('>💎 Crystal Shard</div>');
        expect(html).toContain('>🪢 Rope, 50 ft</div>');
        // Total value: 10 SM + 12 SM + 11 SM + 11 SM + 35 Shards = 47 SM, 5 Shards
        expect(items.totalValueGP).toBe('47 SM, 5 Shards');
        expect(items.totalValueIcon).toBe('💰');
        expect(items.totalValueColor).toBe('#c0c0c0');
        expect(items.detectedCurrency).toBe('schema');

        const cardHtml = renderMemoAsCards(memo, null, {});
        expect(cardHtml).toContain('class="rt-total-value-badge"');
        expect(cardHtml).toContain('💰 47 SM, 5 Shards');
        expect(cardHtml).toContain('color: #c0c0c0');

        // Changing emoji on schema immediately changes rendered bare & worth badges
        rendererSettings.economySchema = {
            ...SILVER_MARK_SCHEMA,
            tiers: [
                { ...SILVER_MARK_SCHEMA.tiers[0], emoji: '⚖️' },
                SILVER_MARK_SCHEMA.tiers[1],
            ],
        };
        const updatedHtml = renderMemoAsCards(memo, null, {});
        expect(updatedHtml).toContain('⚖️ 11 SM');
        expect(updatedHtml).toContain('⚖️ 47 SM, 5 Shards');
        expect(updatedHtml).not.toContain('💰 11 SM');
    });

    it('supports single-tier prefix ($), single-tier suffix (Cr), and non-decimal 3-tier schemas', () => {
        rendererSettings.inventoryWorthMode = 'display';

        // Single-tier prefix USD
        rendererSettings.economySchema = {
            version: 1,
            tiers: [{ slot: 'low', name: 'Dollar', unit: '$', aliases: ['USD', 'Dollars'], emoji: '💵', value: 1, prefix: true, tone: 'green' }],
            usdPeg: '1 USD = $1 USD',
            benchmarks: '',
            tradeRule: '',
        };
        const usdItems = blockToItems('INVENTORY', '- 💵 $50\n- 120 USD\n- Jacket (~$30)');
        expect(usdItems.totalValueGP).toBe('$200');
        expect(usdItems.totalValueIcon).toBe('💵');
        expect(usdItems.totalValueColor).toBe('#85bb65');

        // Single-tier sci-fi credits
        rendererSettings.economySchema = {
            version: 1,
            tiers: [{ slot: 'low', name: 'Credit', unit: 'Cr', aliases: ['Credits'], emoji: '💳', value: 1, prefix: false, tone: 'violet' }],
            usdPeg: '1 Cr ≈ $1 USD',
            benchmarks: '',
            tradeRule: '',
        };
        const crItems = blockToItems('INVENTORY', '- 💳 250 Cr\n- Datapad (~120 Credits)');
        expect(crItems.totalValueGP).toBe('370 Cr');
        expect(crItems.totalValueIcon).toBe('💳');
        expect(crItems.totalValueColor).toBe('#aa88ff');

        // Non-decimal 3-tier (240 / 12 / 1)
        rendererSettings.economySchema = {
            version: 1,
            tiers: [
                { slot: 'high', name: 'Crown', unit: 'Crown', aliases: ['Crowns'], emoji: '👑', value: 240, prefix: false, tone: 'gold' },
                { slot: 'mid', name: 'Shilling', unit: 'Shil', aliases: ['Shilling', 'Shillings'], emoji: '🥈', value: 12, prefix: false, tone: 'silver' },
                { slot: 'low', name: 'Penny', unit: 'd', aliases: ['Penny', 'Pence'], emoji: '🥉', value: 1, prefix: false, tone: 'copper' },
            ],
            usdPeg: '',
            benchmarks: '',
            tradeRule: '',
        };
        const imperialItems = blockToItems('INVENTORY', '- 1 Crown\n- 21 Shillings\n- 5 Pence');
        expect(imperialItems.totalValueGP).toBe('2 Crown, 1 Shil, 5 d');
        expect(imperialItems.totalValueIcon).toBe('👑');
    });

    it('falls back cleanly to built-in GP/SP/CP parsing when economySchema is null', () => {
        rendererSettings.economySchema = null;
        rendererSettings.inventoryWorthMode = 'display';
        const items = blockToItems('INVENTORY', '- 🗡️ Shortsword (~10 GP)\n- 💰 2 GP\n- 🪙 5 SP');
        expect(items.detectedCurrency).toBe('gp');
        expect(items.totalValueGP).toBe('12 GP, 5 SP');
    });
});
