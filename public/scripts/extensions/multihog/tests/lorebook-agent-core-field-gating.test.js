import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    getEligibleCoreFieldNames,
    getEligiblePcCoreFieldNames,
    hasMutableVisualSection,
    isSectionMutable,
    isCombatProfileField,
    isAppearanceField,
    isEquipmentField,
} from '../src/state/router-utils.js';
import { DEFAULT_NPC_SECTIONS, DEFAULT_PC_SECTIONS } from '../src/state/schema-sections.js';

const routerSource = readFileSync(new URL('../router.js', import.meta.url), 'utf8');
const fragmentSource = readFileSync(new URL('../src/state/lorebook-runtime-fragments.js', import.meta.url), 'utf8');
const schemaSource = readFileSync(new URL('../src/state/schema-sections.js', import.meta.url), 'utf8');
const moduleInstrSource = readFileSync(new URL('../src/state/module-instructions.js', import.meta.url), 'utf8');

describe('getEligibleCoreFieldNames', () => {
    it('automatic passes expose only Combat Profile', () => {
        expect(getEligibleCoreFieldNames(DEFAULT_NPC_SECTIONS, false)).toEqual(['Combat Profile']);
    });

    it('manual/Direct Prompt passes expose identity fields (including Species) but not Body/Equipment', () => {
        const fields = getEligibleCoreFieldNames(DEFAULT_NPC_SECTIONS, true);
        expect(fields).toContain('Species');
        expect(fields).toContain('Personality');
        expect(fields).toContain('Brief Background');
        expect(fields).toContain('Habits/Behaviors');
        expect(fields).toContain('Strengths');
        expect(fields).toContain('Flaws');
        expect(fields).toContain('Combat Profile');
        expect(fields.some(isCombatProfileField)).toBe(true);
        expect(fields).not.toContain('Body');
        expect(fields).not.toContain('Equipment');
        expect(fields).not.toContain('Worn Equipment');
        expect(fields.every(f => !/^body$|^equipment$|appearance/i.test(f))).toBe(true);
        expect(fields.every(f => !isEquipmentField(f))).toBe(true);
    });

    it('manual passes expose custom hex/color NPC sections', () => {
        const sections = [...DEFAULT_NPC_SECTIONS, { name: 'Color Code' }];
        expect(getEligibleCoreFieldNames(sections, true)).toContain('Color Code');
        expect(getEligibleCoreFieldNames(sections, false)).toEqual(['Combat Profile']);
    });

    it('falls back to Combat Profile when sections are empty on automatic passes', () => {
        expect(getEligibleCoreFieldNames([], false)).toEqual(['Combat Profile']);
    });

    it('honors explicit mutable flags on default and custom NPC/PC sections', () => {
        expect(isSectionMutable(DEFAULT_NPC_SECTIONS.find(s => s.id === 'sec_body'))).toBe(true);
        expect(isSectionMutable(DEFAULT_NPC_SECTIONS.find(s => s.id === 'sec_equipment'))).toBe(true);
        expect(isSectionMutable(DEFAULT_NPC_SECTIONS.find(s => s.id === 'sec_combat_profile'))).toBe(true);
        expect(isSectionMutable(DEFAULT_NPC_SECTIONS.find(s => s.id === 'sec_species'))).toBe(false);
        expect(isSectionMutable({ id: 'legacy_body', name: 'Body' })).toBe(true);
        expect(isSectionMutable({ id: 'legacy_species', name: 'Species' })).toBe(false);

        const customNpc = [
            ...DEFAULT_NPC_SECTIONS.map(s => s.id === 'sec_combat_profile' ? { ...s, mutable: false } : s),
            { id: 'sec_rep', name: 'Reputation', mutable: true },
        ];
        expect(getEligibleCoreFieldNames(customNpc, false)).toEqual(['Reputation']);

        const lockedVisualNpc = DEFAULT_NPC_SECTIONS.map(s => s.id === 'sec_body' ? { ...s, mutable: false } : s);
        expect(hasMutableVisualSection(lockedVisualNpc, isAppearanceField)).toBe(false);
        expect(hasMutableVisualSection(lockedVisualNpc, isEquipmentField)).toBe(true);

        expect(getEligiblePcCoreFieldNames(DEFAULT_PC_SECTIONS)).toEqual([]);
        const customPc = [
            ...DEFAULT_PC_SECTIONS.map(s => s.id === 'sec_personality' ? { ...s, mutable: true } : s),
            { id: 'sec_title', name: 'Title', mutable: true },
        ];
        expect(getEligiblePcCoreFieldNames(customPc)).toEqual(['Personality', 'Title']);
    });
});

describe('server-owned core-field gating wiring', () => {
    it('threads manual intent into the atomic server core preparation', () => {
        expect(routerSource).not.toContain('async function applyAction(');
        expect(readFileSync(new URL('../../../../../src/multihog/lorebook-agent-executor.js', import.meta.url), 'utf8')).toContain('prepareLorebookCoreUpdates({ lore, catalog, args, settings, operations, tracker, manual })');
    });

    it('hard-rejects non-mutable core updates on automatic passes', () => {
        const core = readFileSync(new URL('../../../../../src/multihog/lorebook-core-updates.js', import.meta.url), 'utf8');
        expect(core).toContain('resolveLorebookCoreMutability(settings, manual)');
        expect(core).toContain('if (!canonical)');
    });

    it('commit.core enum uses server-resolved mutability (not the full section list)', () => {
        expect(readFileSync(new URL('../../../../../src/multihog/lorebook-agent-executor.js', import.meta.url), 'utf8')).toContain('enum: coreFields');
        expect(fragmentSource).toContain('AUTOMATIC PASS RESTRICTION: Only the configured mutable fields may be updated automatically');
        expect(readFileSync(new URL('../../../../../src/multihog/lorebook-agent-prompt.js', import.meta.url), 'utf8')).toContain('resolveAutoPassRestriction(settings, manual, fields)');
    });

    it('Body/Species/Worn Equipment sections exist with clear, non-overlapping descriptions', () => {
        const names = DEFAULT_NPC_SECTIONS.map(s => s.name);
        expect(names).toEqual(expect.arrayContaining(['Species', 'Body', 'Worn Equipment']));
        expect(schemaSource).toMatch(/not a transient outfit-of-the-scene/i);
        expect(schemaSource).toContain('Do NOT describe worn gear here — see Worn Equipment.');
        const species = DEFAULT_NPC_SECTIONS.find(s => s.id === 'sec_species');
        expect(species?.description).toMatch(/gender/i);
    });

    it('prompts nudge chronicle entries for notable existing-NPC moments', () => {
        expect(fragmentSource).toContain('For notable existing-NPC moments that do not change any [CORE] field');
        expect(readFileSync(new URL('../../../../../src/multihog/lorebook-agent-prompt.js', import.meta.url), 'utf8')).toContain('resolveExistingNpcNudge(settings)');
        expect(moduleInstrSource).toContain('For notable existing-NPC moments that do not change any [CORE] field');
    });

    it('lets automatic Combat Profile patches follow [PARTY] lasting progression after level-up', () => {
        expect(moduleInstrSource).toContain('## PARTY MECHANICAL STATE');
        expect(moduleInstrSource).toContain('Do NOT create a Combat Profile from [PARTY] if none exists');
        expect(schemaSource).toContain('also patch lasting stats from [PARTY] after level-up');
    });

    it('splits default Worn Equipment Base description from its Update Prompt', () => {
        const npcEquip = DEFAULT_NPC_SECTIONS.find(s => s.id === 'sec_equipment');
        expect(npcEquip?.description).toBe('Currently worn/carried gear only — weapons, armor, clothing, accessories visible on the character. NOT coins, bags of loot, inventory lists, or pocket items.');
        expect(npcEquip?.updatePrompt).toBe('Update whenever what a character visibly has equipped changes; copy from what the narrative explicitly shows them wearing/wielding.');
        const pcEquip = DEFAULT_PC_SECTIONS.find(s => s.id === 'sec_equipment');
        expect(pcEquip?.description).not.toContain('Updates as worn gear changes');
        expect(pcEquip?.updatePrompt).toContain('visibly has equipped changes');
    });
});
