import { rendererSettings } from './renderer-fixture-state.js';
import './renderer-fixture.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { testExtensionSettings } from './setup.js';

vi.mock('../portrait-storage.js', () => ({
    lookupCustomPortraitSrc: () => '',
}));

import { blockToItems, loadPartyCompact, renderMemoAsCards, saveBenchedExpanded, savePartyCompact } from '../renderer.js';

const PARTY_MEMO = `[PARTY]
Elara (Ranger): 26/45 HP | AC: 15
Att/def: Longbow
Status: Healthy
Kael: 40/40 HP
Saves: Fort +4, Ref +2, Will +1
[/PARTY]`;

const CASTER_PARTY_MEMO = `[PARTY]
Perrin (Mage Apprentice): 10/13 HP
Spells: Cantrips: Fire Bolt, Light
Spells: Level 1 (3/3): Magic Missile, Shield, Burning Hands
Corwin Vale (Ex-Stormwind Footman): 25/28 HP
[/PARTY]`;

beforeEach(() => {
    for (const key of Object.keys(testExtensionSettings)) delete testExtensionSettings[key];
    rendererSettings.displayGroupsEnabled = false;
    localStorage.clear();
});

describe('PARTY compact mode', () => {
    it('uses the memo floor or zero for custom player, party and benched bars', () => {
        const previous = rendererSettings.progressionSettings;
        rendererSettings.progressionSettings = { stockProgression: false };
        try {
            for (const tag of ['CHARACTER', 'PARTY', 'BENCHED PARTY']) {
                const sheet = 'Kit: 10/10 HP\nLevel: 37 | XP: 300/900';
                const cumulative = blockToItems(tag, sheet + ' | XP Floor: 300').join('');
                expect(cumulative).toContain('data-xp-floor="300"');
                expect(cumulative).toContain('width:0.0%');
                expect(blockToItems(tag, sheet).join('')).toContain('width:33.3%');
            }
        } finally { rendererSettings.progressionSettings = previous; }
    });

    it('renders cumulative XP independently for active and benched sheets', () => {
        const content = 'Elara (Ranger): 26/45 HP\nLevel: 3 | XP: 1,800/2,700\n'
            + 'Kael: 40/40 HP\nTotal: 125 / 300 XP (Level 1)\n\nPerrin: 10/13 HP\nXP from awards: 50';
        for (const tag of ['PARTY', 'BENCHED PARTY']) {
            const [elara, kael, perrin] = blockToItems(tag, content);
            expect(elara).toContain('data-companion-xp data-xp-current="1800" data-xp-max="2700" data-xp-level="3"');
            expect(elara).toContain('width:50.0%');
            expect(kael).toContain('data-companion-xp data-xp-current="125" data-xp-max="300" data-xp-level="1"');
            expect(kael).toContain('width:41.7%');
            expect(perrin).toContain('XP from awards:');
            expect(perrin).not.toContain('data-companion-xp');
        }
    });

    it('renders SPELLS when the first level follows an inline Spells: label', () => {
        const memo = `[SPELLS]
Cantrips: Chill Touch, Eldritch Blast
Spells: Level 1 (1/1): Hunter's Mark
Level 2 (1/1): Hunter's Mark
[/SPELLS]`;

        const html = renderMemoAsCards(memo, null, {});

        expect(html.match(/class="rt-spell-row"/g)).toHaveLength(3);
        expect(html).toContain('Chill Touch');
        expect(html).toContain('Eldritch Blast');
        expect(html).toContain('Level 1');
        expect(html).toContain('Level 2');
        expect(html).toContain('spell:hunters-mark');
        expect(html).not.toContain('rt-card-item">Spells:');
    });

    it('puts a Compact Mode toggle on the PARTY module header', () => {
        const html = renderMemoAsCards(PARTY_MEMO, null, {});
        expect(html).toContain('class="rt-party-compact-btn"');
        expect(html).toContain('Compact Mode</button>');
        expect(html).toContain('data-tag="PARTY"');
        expect(html).toContain('aria-pressed="false"');
        expect(html).toContain('Compact mode: portrait, name, and HP only');
        expect(html).not.toContain('rt-section-card rt-party-compact');
        expect(html).toContain('rt-entity-name');
        expect(html).toContain('rt-hp-bar');
        expect(html).toContain('rt-hp-label');
        expect(html).toContain('rt-entity-sub-line');
        expect(html).toContain('rt-entity-portrait-container');
    });

    it('marks the PARTY card compact and persists the choice', () => {
        savePartyCompact(true);
        expect(loadPartyCompact()).toBe(true);
        const html = renderMemoAsCards(PARTY_MEMO, null, {});
        expect(html).toContain('rt-section-card rt-party-compact');
        expect(html).toContain('class="rt-party-compact-btn active"');
        expect(html).toContain('aria-pressed="true"');
        expect(html).toContain('Show full party details');
        expect(html).toContain('Elara (Ranger)');
        expect(html).toContain('Kael');
        expect(html).toContain('rt-hp-bar');
        expect(html).toContain('rt-entity-sub-line');
    });

    it('still emits spell rows in compact HTML so CSS can hide them', () => {
        savePartyCompact(true);
        const html = renderMemoAsCards(CASTER_PARTY_MEMO, null, {});
        expect(html).toContain('rt-section-card rt-party-compact');
        expect(html).toContain('rt-spell-row');
        expect(html).toContain('rt-spell-level');
        expect(html).toContain('Fire Bolt');
        expect(html).toContain('Magic Missile');
        expect(html).toContain('rt-hp-bar');
        expect(html).toContain('Perrin (Mage Apprentice)');
    });

    it('puts Compact Mode on a Display Group host that contains PARTY', () => {
        const settings = rendererSettings;
        settings.blockOrder = ['PARTY', 'TIME'];
        settings.displayGroupsEnabled = true;
        settings.displayGroups = [{
            id: 'roster',
            name: 'Roster',
            icon: '👥',
            enabled: true,
            members: ['PARTY'],
        }];
        savePartyCompact(true);

        const html = renderMemoAsCards(PARTY_MEMO, null, {});
        expect(html).toContain('rt-display-group-card');
        expect(html).toContain('class="rt-party-compact-btn active"');
        expect(html).toContain('rt-display-group-member rt-party-compact');
        expect(html).not.toContain('rt-section-card rt-party-compact');
    });

    it('keeps the benched roster and expanded member details available in compact mode', () => {
        savePartyCompact(true);
        saveBenchedExpanded(new Set(['Gareth']));
        const html = renderMemoAsCards(`${PARTY_MEMO}
[BENCHED PARTY]
Gareth: 30/38 HP
Att/def: Longsword
[/BENCHED PARTY]`, null, {});

        expect(html).toContain('rt-section-card rt-party-compact');
        expect(html).toContain('data-benched-toggle="Gareth"');
        expect(html).toContain('rt-benched-expanded-card');
        expect(html).toContain('Longsword');
    });

    it('hides extra lines only for active party members in compact mode', () => {
        const styles = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        const compactHideRule = styles.match(/(\.rt-party-compact[^{}]+)\{\s*display: none !important;/)?.[1];
        expect(compactHideRule?.trim()).toBe(
            '.rt-party-compact :is(.rt-entity-sub-line, .rt-spell-row, .rt-multi-marker-row, .rt-card-item, .rt-card-kv):not(:where(.rt-benched-panel *))',
        );
    });

    it('binds the header button to persist compact mode', () => {
        const source = readFileSync(new URL('../src/ui/panel/card-events.js', import.meta.url), 'utf8');
        expect(source).toContain('el.querySelectorAll(\'.rt-party-compact-btn\')');
        expect(source).toContain('savePartyCompact(!loadPartyCompact())');
    });
});
