import { expect, test } from '@jest/globals';
import { applyCartridgeLoad, prepareNewCampaignCartridgePreferences } from '../src/multihog/cartridge-load.js';
import { applyCartridgeOperation } from '../src/multihog/cartridge-library.js';
import { resolvePromptSettings } from '../public/scripts/multihog/managed-main.js';
import { CARTRIDGE_PAYLOAD_GROUPS, getFactoryCartridgePayload } from '../public/scripts/extensions/multihog/src/state/factory-and-diff.js';
import { credentialConfigPaths } from '../public/scripts/multihog/configuration-policy.js';

test('newly exposed gameplay prompts and Class 2 prompts round-trip sparsely through cartridges', () => {
    const settings = resolvePromptSettings({});
    settings.userPromptSuffix = '## CUSTOM SUFFIX:';
    settings.npcRelationshipStateTrackerPrompt = 'Track Loyalty only.';
    settings.worldProgressionSkeletonSystemPrompt = 'Custom skeleton prompt';
    settings.gameSystemWizardSystemPrompt = 'Custom wizard prompt';
    settings.adventureWizardEntitySystemPrompt = 'Custom entity prompt';
    settings.adventureWizardEconomySystemPrompt = 'Custom economy gen prompt';
    settings.companionPersonaPrompt = 'You are a dry-witted ship AI.';
    settings.combatInitializerPrompt = 'Initialize sci-fi encounters: {{combatFormat}}';
    settings.combatDeathRulePrompt = 'Zero stamina knocks out foes.';
    settings.partyRecruitmentPrompt = 'Create a crew member.\n{{sheetFormat}}';
    settings.levelUpAgentPrompt = 'Advance one rank without classes.';
    settings.mapArchitectTopologySystemPrompt = 'Custom topology rules';
    settings.mapEvolutionAuthorityContractPrompt = '';
    settings.benchTriggerMode = 'tool';
    settings.portraitLocationIncludePresentNpcs = true;
    settings.economyAnchor = 'Currency: 1 Credit = $1';

    const created = applyCartridgeOperation([], settings, {
        type: 'create',
        metadata: { name: 'Sci-Fi Total Conversion', description: 'Classless test pack', icon: '🚀' },
    }, Date.now());
    const payload = created.cartridge.payload;
    expect(credentialConfigPaths(payload)).toEqual([]);
    expect(payload.userPromptSuffix).toBe('## CUSTOM SUFFIX:');
    expect(payload.npcRelationshipStateTrackerPrompt).toBe('Track Loyalty only.');
    expect(payload.worldProgressionSkeletonSystemPrompt).toBe('Custom skeleton prompt');
    expect(payload.gameSystemWizardSystemPrompt).toBe('Custom wizard prompt');
    expect(payload.adventureWizardEntitySystemPrompt).toBe('Custom entity prompt');
    expect(payload.adventureWizardEconomySystemPrompt).toBe('Custom economy gen prompt');
    expect(payload.companionPersonaPrompt).toBe('You are a dry-witted ship AI.');
    expect(payload.combatInitializerPrompt).toBe('Initialize sci-fi encounters: {{combatFormat}}');
    expect(payload.combatDeathRulePrompt).toBe('Zero stamina knocks out foes.');
    expect(payload.mapEvolutionAuthorityContractPrompt).toBe('');
    expect(payload.benchTriggerMode).toBe('tool');
    expect(payload.portraitLocationIncludePresentNpcs).toBe(true);
    expect(payload.economyAnchor).toBe('Currency: 1 Credit = $1');
    // Unmodified defaults remain omitted from the sparse payload
    expect(payload).not.toHaveProperty('spellPrepEligibilityPrompt');
    expect(payload).not.toHaveProperty('worldConsolidationSystemPrompt');

    // Selective load of companion only should NOT overwrite combatInitializerPrompt
    const selective = resolvePromptSettings({});
    applyCartridgeLoad(selective, created.cartridge, ['companion']);
    expect(selective.companionPersonaPrompt).toBe('You are a dry-witted ship AI.');
    expect(selective.combatInitializerPrompt).toBe(getFactoryCartridgePayload().combatInitializerPrompt);

    // Full load restores every customized field
    const full = resolvePromptSettings({});
    applyCartridgeLoad(full, created.cartridge, CARTRIDGE_PAYLOAD_GROUPS.map(g => g.id));
    expect(full.userPromptSuffix).toBe('## CUSTOM SUFFIX:');
    expect(full.companionPersonaPrompt).toBe('You are a dry-witted ship AI.');
    expect(full.mapEvolutionAuthorityContractPrompt).toBe('');
    expect(full.partyRecruitmentPrompt).toBe('Create a crew member.\n{{sheetFormat}}');
});

test('older partial cartridges missing newly added keys backfill safely to factory defaults', () => {
    const factory = getFactoryCartridgePayload();
    const older = {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        payload: {
            systemPromptTemplate: 'Legacy tracker prompt {{modulesText}}',
        },
    };
    const loaded = resolvePromptSettings({});
    applyCartridgeLoad(loaded, older, CARTRIDGE_PAYLOAD_GROUPS.map(g => g.id));
    expect(loaded.systemPromptTemplate).toBe('Legacy tracker prompt {{modulesText}}');
    expect(loaded.combatInitializerPrompt).toBe(factory.combatInitializerPrompt);
    expect(loaded.companionPersonaPrompt).toBe(factory.companionPersonaPrompt);
    expect(loaded.progressionCoreRulesPrompt).toBe(factory.progressionCoreRulesPrompt);
    expect(loaded.worldProgressionSkeletonSystemPrompt).toBe(factory.worldProgressionSkeletonSystemPrompt);

    const prepared = prepareNewCampaignCartridgePreferences({}, older);
    expect(prepared.campaignConfig.systemPromptTemplate).toBe('Legacy tracker prompt {{modulesText}}');
    expect(prepared.campaignConfig.combatInitializerPrompt).toBeUndefined();
});

test('invalid drift, curveball, and bench trigger values fail closed on cartridge load', () => {
    expect(() => applyCartridgeLoad(resolvePromptSettings({}), { payload: { benchTriggerMode: 'invalid' } }, ['progressionAndCombat'])).toThrow();
    expect(() => applyCartridgeLoad(resolvePromptSettings({}), { payload: { worldProgressionDrift: { bad: true } } }, ['worldProgression'])).toThrow();
    expect(() => applyCartridgeLoad(resolvePromptSettings({}), { payload: { mapEvolutionCurveballs: { weights: { a: 1 } } } }, ['mapArchitect'])).toThrow();
});
