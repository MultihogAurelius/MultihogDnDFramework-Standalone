import { rendererSettings } from './renderer-fixture-state.js';
import './renderer-fixture.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testExtensionSettings } from './setup.js';

vi.mock('../portrait-storage.js', () => ({
    lookupCustomPortraitSrc: () => '',
}));

import { normalizeTrackerMemoXp } from '../../../multihog/level-up-contract.js';
import { blockToItems, renderMemoAsCards, renderTabModeView } from '../renderer.js';

const memo = `[XP]
Total: 1,200 / 2,700 XP (Level 3)
[/XP]

[TIME]
08:00 AM, Day 2
[/TIME]`;

beforeEach(() => {
    for (const key of Object.keys(testExtensionSettings)) delete testExtensionSettings[key];
    localStorage.clear();
});

describe('character XP bar', () => {
    it('renders old XP-only memos in a Character card', () => {
        const html = renderMemoAsCards(memo, null, {});
        expect(html).toContain('data-tag="CHARACTER"');
        expect(html).not.toContain('data-tag="XP"');
        expect(html).toContain('data-xp-current="1200"');
        expect(html).toContain('data-xp-max="2700"');
        expect(html).toContain('data-xp-level="3"');
    });

    it('shows level and status once in stacked, tabbed and detached Character views', () => {
        rendererSettings.blockOrder = ['XP', 'CHARACTER', 'TIME'];
        const sheet = '[CHARACTER]\nIgnis (Fire Wizard): 12/12 HP\nStatus: Healthy\n[/CHARACTER]';
        const legacy = memo + '\n' + sheet;
        const inline = sheet.replace('Status:', 'Level: 3 | XP: 1,200/2,700\nStatus:');
        for (const source of [legacy, inline]) {
            for (const html of [renderMemoAsCards(source, null, {}), renderTabModeView(source, {}), renderMemoAsCards(source, 'CHARACTER', {})]) {
                expect(html).not.toContain('data-tag="XP"');
                expect(html.match(/data-xp-current="1200"/g)).toHaveLength(1);
                expect(html).toContain('class="rt-xp-row rt-unit-frame-xp"');
                expect(html.match(/>Lv 3</g)).toHaveLength(1);
                expect(html.match(/Status:/g)).toHaveLength(1);
                expect(html).toMatch(/class="rt-entity-sub-label">Status:<\/span>[^\n]*>Healthy</);
            }
        }
        expect(renderMemoAsCards(sheet, null, {})).not.toContain('data-xp-current');
    });

    it('renders segment-based bar fill widths while preserving cumulative numeric labels', () => {
        const renderXp = xpMemo => renderMemoAsCards(xpMemo, null, {});
        const freshLevel4Legacy = renderXp(normalizeTrackerMemoXp('[XP]\nLevel: 4 | XP: 0/6,500\n[/XP]'));
        expect(freshLevel4Legacy).toContain('width:0.0%');
        expect(freshLevel4Legacy).toContain('XP: <span class="rt-xp-current">2,700</span> / <span class="rt-xp-max">6,500</span>');

        const freshLevel4Total = renderXp('[XP]\nTotal: 2,700 / 6,500 XP (Level 4)\n[/XP]');
        expect(freshLevel4Total).toContain('width:0.0%');
        expect(freshLevel4Total).toContain('XP: <span class="rt-xp-current">2,700</span> / <span class="rt-xp-max">6,500</span>');

        const midLevel4 = renderXp('[XP]\nLevel: 4 | XP: 4,600/6,500\n[/XP]');
        expect(midLevel4).toContain('width:50.0%');

        const level1 = renderXp('[XP]\nLevel: 1 | XP: 150/300\n[/XP]');
        expect(level1).toContain('width:50.0%');

        const overflow = renderXp('[XP]\nLevel: 4 | XP: 7,500/6,500\n[/XP]');
        expect(overflow).toContain('width:100.0%');

        const underflow = renderXp('[XP]\nLevel: 4 | XP: 2,000/6,500\n[/XP]');
        expect(underflow).toContain('width:0.0%');

        const maxLevel = renderXp(normalizeTrackerMemoXp('[XP]\nLevel: 20 | XP: 360,000/64,000\n[/XP]'));
        expect(maxLevel).toContain('width:100.0%');
        expect(maxLevel).toContain('data-xp-current="360000"');
        expect(maxLevel).toContain('data-xp-max="355000"');

        const markerHtml = blockToItems('CUSTOM', '((XB)) Level 4: 4,600/6,500 XP').join('');
        expect(markerHtml).toContain('width:50.0%');
        expect(markerHtml).toContain('<span class="rt-xp-current">4,600</span>/<span class="rt-xp-max">6,500</span>');

        const customCurve = renderXp('[XP]\nLevel: 4 | XP: 500/1,000\n[/XP]');
        expect(customCurve).toContain('width:50.0%');
    });
});
