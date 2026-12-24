import { rendererSettings } from './renderer-fixture-state.js';
import './renderer-fixture.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { testExtensionSettings } from './setup.js';

vi.mock('../portrait-storage.js', () => ({
    lookupCustomPortraitSrc: () => '',
}));

import {
    STOCK_FIELD_RULES,
    blockToItems,
    isEmptyOptionalFieldValue,
    parseFeatsField,
    parsePillItems,
    renderLineInEntityContext,
    renderMemoAsCards,
    splitSmart,
} from '../renderer.js';
import {
    applyBenchCommands,
    extractBenchCommands,
    hydratePartyRelocationStats,
    memoForGmContext,
    memoForTrackerContext,
    mergeMemo,
    mergeTrackerMemo,
    reconcileTrackerMemo,
} from '../memo-processor.js';
import { extractPartyMemberNames } from '../map-updater-lib.js';
import { extractCharNameFromMemo } from '../src/state/player-identity.js';
import { DEFAULT_STOCK_PROMPTS, PARTY_SHEET_FORMAT, RT_PROMPTS } from '../constants.js';
import { buildDefaultSettings } from '../src/state/defaults.js';
import { applyLevelUpMemoSections } from '../../../multihog/level-up-contract.js';
import { buildLevelUpPayload } from '../../../../../src/multihog/level-up-generation.js';

beforeEach(() => {
    for (const key of Object.keys(testExtensionSettings)) delete testExtensionSettings[key];
    rendererSettings.displayGroupsEnabled = false;
    rendererSettings.displayGroups = [];
    localStorage.clear();
});

describe('Feats: parser & schema support', () => {
    it('registers feats as a first-class pills field alongside traits', () => {
        expect(STOCK_FIELD_RULES.traits).toBe('pills');
        expect(STOCK_FIELD_RULES.feats).toBe('pills');
    });

    it('parses single and multiple feats without splitting on commas or semicolons inside parentheses', () => {
        const input = 'Rapid Shot (one extra longbow attack each round at -2; Farstrider Cadence covers the first-round penalty), Deadly Aim (-2/+4 on ranged attacks)';
        expect(splitSmart(input)).toEqual([
            'Rapid Shot (one extra longbow attack each round at -2; Farstrider Cadence covers the first-round penalty)',
            'Deadly Aim (-2/+4 on ranged attacks)',
        ]);
        expect(parseFeatsField(input)).toEqual([
            {
                name: 'Rapid Shot',
                description: 'one extra longbow attack each round at -2; Farstrider Cadence covers the first-round penalty',
                polarity: 'neutral',
            },
            {
                name: 'Deadly Aim',
                description: '-2/+4 on ranged attacks',
                polarity: 'neutral',
            },
        ]);
    });

    it('preserves commas and nested parentheses inside feat descriptions and multi-paren feat names', () => {
        const input = 'Great Weapon Master (-5 attack, +10 damage; bonus attack on crit or kill (melee only)), Weapon Focus (Longbow) (+1 to hit with longbows)';
        expect(parseFeatsField(input)).toEqual([
            {
                name: 'Great Weapon Master',
                description: '-5 attack, +10 damage; bonus attack on crit or kill (melee only)',
                polarity: 'neutral',
            },
            {
                name: 'Weapon Focus (Longbow)',
                description: '+1 to hit with longbows',
                polarity: 'neutral',
            },
        ]);
    });

    it('parses feats without parenthetical descriptions and with empty parens cleanly', () => {
        expect(parseFeatsField('Alert, Tough (), Lucky (3 rerolls/day)')).toEqual([
            { name: 'Alert', description: '', polarity: 'neutral' },
            { name: 'Tough', description: '', polarity: 'neutral' },
            { name: 'Lucky', description: '3 rerolls/day', polarity: 'neutral' },
        ]);
    });

    it('treats empty values and none-sentinels as empty for optional Feats', () => {
        for (const emptyVal of ['', '   ', 'None', 'none', 'N/A', 'na', '-', '—', 'None declared', '(none)']) {
            expect(isEmptyOptionalFieldValue(emptyVal)).toBe(true);
            expect(parseFeatsField(emptyVal)).toEqual([]);
        }
        // Non-optional pill parsing still preserves explicit entries like "None declared"
        expect(parsePillItems('None declared')).toEqual([
            { name: 'None declared', description: '', polarity: 'neutral' },
        ]);
    });

    it('keeps pill name, counter, and tooltip intact when a trailing note follows the closing paren', () => {
        const line = "Hunter's Mark (swift action, mark one creature within 60 ft; +1d6 damage on every hit against it and +2 to track it for the scene; 2/3 per day) — active on Tullis";
        expect(parsePillItems(line)).toEqual([
            {
                name: "Hunter's Mark",
                description: 'swift action, mark one creature within 60 ft; +1d6 damage on every hit against it and +2 to track it for the scene; 2/3 per day',
                polarity: 'neutral',
                suffix: 'active on Tullis',
            },
        ]);

        const memo = `[ABILITIES]\n- ${line}\n[/ABILITIES]`;
        const html = renderMemoAsCards(memo, null, {});
        expect(html).toContain(`<span class="rt-unit-name">Hunter's Mark</span>`);
        expect(html).toContain('<span class="rt-unit-icon">2/3</span>');
        expect(html).toContain('<span class="rt-unit-descr">(swift action, mark one creature within 60 ft; +1d6 damage on every hit against it and +2 to track it for the scene; 2/3 per day) — active on Tullis</span>');
        expect(html).not.toContain('no-desc');

        // Also handle hyphen/en-dash/pipe trailing separators without breaking normal pills
        expect(parsePillItems('Rage (bonus action; 1/2 per day) - active')).toEqual([
            { name: 'Rage', description: 'bonus action; 1/2 per day', polarity: 'neutral', suffix: 'active' },
        ]);
        expect(parsePillItems('Hex (curse target; 1/1 per short rest) – on guard')).toEqual([
            { name: 'Hex', description: 'curse target; 1/1 per short rest', polarity: 'neutral', suffix: 'on guard' },
        ]);
        expect(parsePillItems('Bless (ally +1d4) | concentrating')).toEqual([
            { name: 'Bless', description: 'ally +1d4', polarity: 'neutral', suffix: 'concentrating' },
        ]);
    });
});

describe('Feats: UI rendering on Extended Character & [PARTY] cards', () => {
    it('renders Feats: using the exact pill + tooltip component as Traits: and never yellow paren highlights', () => {
        const traitsLine = 'Traits: Keen Senses (advantage on Perception; +2 initiative), Alert';
        const featsLine = 'Feats: Rapid Shot (one extra longbow attack each round at -2; Farstrider Cadence covers the first-round penalty), Deadly Aim (-2/+4 on ranged attacks), Tough';

        const traitsHtml = renderLineInEntityContext('CHARACTER', traitsLine, 'Kaelen', traitsLine);
        const featsHtml = renderLineInEntityContext('CHARACTER', featsLine, 'Kaelen', featsLine);

        expect(traitsHtml).toContain('class="rt-entity-sub-line rt-units-container"');
        expect(featsHtml).toContain('class="rt-entity-sub-line rt-units-container"');
        expect(featsHtml).toContain('<span class="rt-entity-sub-label">Feats:</span>');
        expect(featsHtml).not.toContain('rt-paren-highlight');

        // Feats with effects get .rt-unit-pill (without no-desc) + .rt-unit-descr tooltip
        expect(featsHtml).toContain('<span class="rt-unit-pill">');
        expect(featsHtml).toContain('<span class="rt-unit-name">Rapid Shot</span>');
        expect(featsHtml).toContain('<span class="rt-unit-descr">(one extra longbow attack each round at -2; Farstrider Cadence covers the first-round penalty)</span>');
        expect(featsHtml).toContain('<span class="rt-unit-name">Deadly Aim</span>');
        expect(featsHtml).toContain('<span class="rt-unit-descr">(-2/+4 on ranged attacks)</span>');

        // Bare feat without parenthetical description gets .no-desc (no tooltip dot) and no .rt-unit-descr
        expect(featsHtml).toContain('<span class="rt-unit-pill no-desc"><span class="rt-unit-name">Tough</span></span>');
    });

    it('renders Feats: consistently on Extended Character (standalone and Display Group) and [PARTY] cards adjacent to Traits:', () => {
        const memo = `[CHARACTER]
Kaelen (Ranger): 42/42 HP
Combat: BAB: +5 | Ranged (1 attack): +9 | Melee (1 attack): +6 | Base AC: 14 | Total AC: 17
Traits: Farstrider Cadence (negates first-round Rapid Shot penalty)
Feats: Rapid Shot (one extra longbow attack each round at -2; Farstrider Cadence covers the first-round penalty), Alert
Status: Healthy
[/CHARACTER]

[PARTY]
Elara (Cleric): 34/34 HP
Combat: BAB: +3 | Ranged (1 attack): +4 | Melee (1 attack): +5 | Base AC: 11 | Total AC: 17
Traits: Channeler (restores +2 HP on heal spells)
Feats: War Caster (advantage on concentration saves, cast somatic spells with shield), Tough
Status: Healthy
[/PARTY]`;

        const standaloneHtml = renderMemoAsCards(memo, null, {});
        expect(standaloneHtml).toContain('<span class="rt-entity-sub-label">Traits:</span>');
        expect(standaloneHtml).toContain('<span class="rt-entity-sub-label">Feats:</span>');
        const featRows = standaloneHtml.match(/<div class="rt-entity-sub-line rt-units-container"><span class="rt-entity-sub-label">Feats:<\/span>[\s\S]*?<\/div><div class="rt-entity-sub-line/g) || [];
        expect(featRows).toHaveLength(2);
        for (const row of featRows) expect(row).not.toContain('rt-paren-highlight');
        expect(standaloneHtml).toContain('Rapid Shot');
        expect(standaloneHtml).toContain('War Caster');
        expect(standaloneHtml).toContain('(advantage on concentration saves, cast somatic spells with shield)');
        expect(standaloneHtml).toContain('<span class="rt-unit-pill no-desc"><span class="rt-unit-name">Alert</span></span>');
        expect(standaloneHtml).toContain('<span class="rt-unit-pill no-desc"><span class="rt-unit-name">Tough</span></span>');

        // Verify Feats: appears directly after Traits: inside both CHARACTER and PARTY cards
        const charIdxTraits = standaloneHtml.indexOf('Farstrider Cadence');
        const charIdxFeats = standaloneHtml.indexOf('Rapid Shot');
        const charIdxStatus = standaloneHtml.indexOf('Status:', charIdxFeats);
        expect(charIdxTraits).toBeGreaterThan(-1);
        expect(charIdxFeats).toBeGreaterThan(charIdxTraits);
        expect(charIdxStatus).toBeGreaterThan(charIdxFeats);

        const partyIdxTraits = standaloneHtml.indexOf('Channeler');
        const partyIdxFeats = standaloneHtml.indexOf('War Caster');
        expect(partyIdxTraits).toBeGreaterThan(-1);
        expect(partyIdxFeats).toBeGreaterThan(partyIdxTraits);

        // Also test Extended Character Display Group layout
        rendererSettings.displayGroupsEnabled = true;
        rendererSettings.displayGroups = [{
            id: 'extended-char',
            name: 'Extended Character',
            icon: '🧙',
            enabled: true,
            members: ['CHARACTER'],
        }];
        const extendedHtml = renderMemoAsCards(memo, null, {});
        expect(extendedHtml).toContain('Extended Character');
        expect(extendedHtml).toContain('<span class="rt-entity-sub-label">Feats:</span>');
        expect(extendedHtml).toContain('Rapid Shot');
        const extendedFeatRows = extendedHtml.match(/<div class="rt-entity-sub-line rt-units-container"><span class="rt-entity-sub-label">Feats:<\/span>[\s\S]*?<\/div><div class="rt-entity-sub-line/g) || [];
        expect(extendedFeatRows).toHaveLength(2);
        for (const row of extendedFeatRows) expect(row).not.toContain('rt-paren-highlight');
    });

    it('cleanly omits Feats: row when empty, absent, or None while keeping non-optional fields intact', () => {
        const memo = `[CHARACTER]
Kaelen (Ranger): 30/30 HP
Traits: Darkvision (60 ft)
Feats: None
Status: Healthy
[/CHARACTER]

[PARTY]
Elara (Cleric): 24/24 HP
Traits: Devout (immune to fear)
Feats:
Status: Healthy
Bram (Fighter): 32/32 HP
Traits: Stoic
Status: Healthy
[/PARTY]`;

        const html = renderMemoAsCards(memo, null, {});
        expect(html).not.toContain('Feats:');
        expect(html).not.toContain('>None<');
        expect(html).toContain('Darkvision');
        expect(html).toContain('Devout');
        expect(html).toContain('Stoic');

        // Regression check: non-optional fields like Abilities: None declared remain unaffected
        const combatLine = renderLineInEntityContext('COMBAT', 'Abilities: None declared', 'Goblin', 'Abilities: None declared');
        expect(combatLine).toContain('None declared');
    });
});

describe('Feats: round-trip persistence, serialization, and member parsing', () => {
    it('preserves Feats: across mergeMemo, reconcileTrackerMemo, bench/unbench, context formatters, and level-up merges', () => {
        const featsLine = 'Feats: Rapid Shot (one extra longbow attack each round at -2; Farstrider Cadence covers the first-round penalty), Tough (+2 HP per level)';
        const priorMemo = `[XP]
Level: 3 | XP: 2,800/2,700
[/XP]

[CHARACTER]
Kaelen (Ranger): 32/32 HP
Combat: BAB: +3 | Ranged (1 attack): +6 | Melee (1 attack): +4 | Base AC: 13 | Total AC: 15
Traits: Farstrider Cadence (negates first-round Rapid Shot penalty)
${featsLine}
Status: Healthy
[/CHARACTER]

[PARTY]
Elara (Cleric): 24/24 HP
Combat: BAB: +2 | Ranged (1 attack): +2 | Melee (1 attack): +4 | Base AC: 10 | Total AC: 16
Traits: Channeler (+2 HP on heal spells)
Feats: Tough (+2 HP per level)
Status: Healthy
Bram (Fighter): 36/36 HP
Combat: BAB: +3 | Ranged (1 attack): +4 | Melee (1 attack): +6 | Base AC: 12 | Total AC: 18
Feats: Great Weapon Master (-5 attack, +10 damage; bonus attack on crit)
Status: Healthy
[/PARTY]`;

        // 1. mergeTrackerMemo + reconcileTrackerMemo round-trip
        const updatedChar = `[CHARACTER]
Kaelen (Ranger): 32/32 HP
Combat: BAB: +3 | Ranged (1 attack): +6 | Melee (1 attack): +4 | Base AC: 13 | Total AC: 15
Traits: Farstrider Cadence (negates first-round Rapid Shot penalty)
${featsLine}
Status: Healthy
[/CHARACTER]`;
        const merged = mergeTrackerMemo(priorMemo, updatedChar, { allowBench: false });
        const reconciled = reconcileTrackerMemo(merged.memo, []);
        expect(reconciled.memo).toContain(featsLine);
        expect(reconciled.memo).toContain('Feats: Tough (+2 HP per level)');
        expect(reconciled.memo).toContain('Feats: Great Weapon Master (-5 attack, +10 damage; bonus attack on crit)');

        // 2. Field-label recognition in member parsers prevents splitting on "HP" inside Feats:
        expect(extractPartyMemberNames(reconciled.memo)).toEqual(['Elara', 'Bram']);
        expect(extractCharNameFromMemo('[CHARACTER]\nFeats: Tough (+2 HP per level)\n[/CHARACTER]')).toBe('');

        // 3. Bench + unbench round-trip + hydratePartyRelocationStats preserves Feats:
        const benchCmds = extractBenchCommands('[BENCH] Elara — tending the wounded');
        const benched = applyBenchCommands(reconciled.memo, reconciled.memo, benchCmds);
        expect(benched).toContain('[BENCHED PARTY]');
        expect(benched).toContain('Feats: Tough (+2 HP per level)');

        const hydrated = hydratePartyRelocationStats(benched, benched);
        expect(hydrated).toContain('Feats: Tough (+2 HP per level)');

        const unbenchCmds = extractBenchCommands('[UNBENCH] Elara');
        const unbenched = applyBenchCommands(benched, benched, unbenchCmds);
        expect(unbenched).toContain('Feats: Tough (+2 HP per level)');

        // 4. Context formatters preserve Feats:
        expect(memoForTrackerContext(reconciled.memo)).toContain(featsLine);
        expect(memoForGmContext(reconciled.memo)).toContain(featsLine);

        // 5. Level-up merge preserves Feats:
        const leveled = applyLevelUpMemoSections(reconciled.memo, {
            XP: 'Level: 4 | XP: 100/6,500',
            CHARACTER: `Kaelen (Ranger): 40/40 HP
Combat: BAB: +4 | Ranged (1 attack): +7 | Melee (1 attack): +5 | Base AC: 13 | Total AC: 15
Traits: Farstrider Cadence (negates first-round Rapid Shot penalty)
${featsLine}, Deadly Aim (-2/+4 on ranged attacks)
Status: Healthy`,
        }, { newLevel: 4, rolledXp: 100, nextThreshold: 6500 });
        expect(leveled).toContain(`${featsLine}, Deadly Aim (-2/+4 on ranged attacks)`);
        expect(mergeMemo(leveled, 'NO_CHANGES_DETECTED')).toBe(leveled);
    });
});

describe('Feats: prompt & agent alignment', () => {
    it('documents Feats: as an official optional line in CHARACTER, PARTY, State Tracker, and recruitment prompts', () => {
        expect(DEFAULT_STOCK_PROMPTS.character).toContain('Feats: Feat_Name (Effect) (optional — include only when the character has feats)');
        expect(DEFAULT_STOCK_PROMPTS.character).toContain('never mix feats into `Traits:` or `Gear:`');

        expect(DEFAULT_STOCK_PROMPTS.party).toContain('Feats: Feat_Name (Effect) (optional — include only when the member has feats)');
        expect(DEFAULT_STOCK_PROMPTS.party).toContain('never mix feats into `Traits:` or `Gear:`');

        const defaults = buildDefaultSettings();
        expect(defaults.systemPromptTemplate).toContain('Record acquired feats under `Feats: Feat_Name (Effect)`');
        expect(defaults.systemPromptTemplate).toContain('never mix feats into `Traits:` or `Gear:`');

        expect(PARTY_SHEET_FORMAT).toContain('Feats: Feat_Name (Effect) (optional — include only when the member has feats)');
        const narratorSources = [
            RT_PROMPTS['sysprompt.txt'],
            RT_PROMPTS['sysprompt_legacy.txt'],
            readFileSync(new URL('../sysprompt.txt', import.meta.url), 'utf8'),
            readFileSync(new URL('../sysprompt_legacy.txt', import.meta.url), 'utf8'),
        ];
        for (const source of narratorSources) {
            expect(source).toContain('call join_party');
            expect(source).not.toContain('Feats: Feat_Name');
        }
    });

    it('instructs the Level-Up Agent (Phase 1 and Phase 2) to record acquired feats under Feats:', () => {
        const fakeDb = { prepare: () => ({ all: () => [] }) };
        const baseComponents = {
            'global-config': { value: { levelUpReferenceDocs: [] } },
            'campaign-config': { value: { campaignLevelUpReferenceDocs: [] } },
            tracker: {
                revision: 1,
                value: {
                    currentMemo: '[XP]\nLevel: 3 | XP: 2,750/2,700\n[/XP]\n\n[CHARACTER]\nKaelen (Ranger): 30/30 HP\n[/CHARACTER]',
                    pendingLevelUp: { previousLevel: 3, targetLevel: 4, rolledXp: 50, nextThreshold: 6500 },
                },
            },
        };

        const phase1 = buildLevelUpPayload({
            kind: 'level-up',
            previousLevel: 3,
            newLevel: 4,
            currentXp: 2750,
            xpThreshold: 2700,
            rolledXp: 50,
            nextThreshold: 6500,
        }, {}, '', { database: fakeDb, chatId: 'chat-feats', components: baseComponents, inputRevisions: {} });

        const phase2 = buildLevelUpPayload({
            kind: 'level-up-resolve',
            playerMessage: 'Option C: Rapid Shot',
        }, {}, '', { database: fakeDb, chatId: 'chat-feats', components: baseComponents, inputRevisions: {} });

        expect(phase1.messages[0].content).toContain('Feats: Feat_Name (Effect)');
        expect(phase1.messages[0].content).toContain('NEVER mix feats into `Traits:` or `Gear:`');
        expect(phase2.messages[0].content).toContain('Feats: Feat_Name (Effect)');
        expect(phase2.messages[0].content).toContain('NEVER mix feats into `Traits:` or `Gear:`');
    });
});
