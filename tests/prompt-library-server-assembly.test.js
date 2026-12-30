import { expect, test } from '@jest/globals';
import { composeLorebookAgentPrompt } from '../src/multihog/lorebook-agent-prompt.js';
import { composeNarratorMessages } from '../public/scripts/multihog/prompt-snapshot.js';
import { LORE_TIME_WRITER, LORE_TIME_READER } from '../public/scripts/multihog/lore-time-prompts.js';
import { buildManagedMainPrompt } from '../public/scripts/multihog/managed-main.js';
import { RT_PROMPTS } from '../public/scripts/extensions/multihog/constants.js';
import { buildModulesInstructionText } from '../public/scripts/multihog/module-prompt.js';
import { buildCharacterEconomyAnchorSection } from '../public/scripts/multihog/economy-anchor-service.js';
import { DEFAULT_ADVENTURE_OPENING_INSTRUCTION_PROMPT, expandPromptTemplate } from '../public/scripts/multihog/gameplay-prompts.js';
import { composeWorldProgressionSystemPrompt } from '../public/scripts/extensions/multihog/world-progression-prompt.js';
import { combatDirective } from '../public/scripts/multihog/combat-batches.js';
import { composeCombatInitializerMessages } from '../src/multihog/combat-initializer.js';
import { appendRecruit, recruitmentMessages } from '../src/multihog/party-recruitment.js';
import { buildPreparationPayload } from '../src/multihog/spell-preparation.js';
import { buildCompanionPayload } from '../src/multihog/companion-context.js';
import { creationRequest } from '../public/scripts/multihog/creation-prompts.js';
import { resolvePromptSettings } from '../public/scripts/multihog/managed-main.js';

test('Narrator map context presents the same world in metric or imperial units', () => {
    const spatialScene = {
        distanceUnit: 'km',
        nearbyKm: [['Mill', 'E', 0.1]],
        territories: [{ label: 'March', radiusKm: 16.09344 }],
        roads: [['High Road', 'Keep', 3.218688]],
        onward: [['North Road', 'Keep', 'Pass', 1.609344]],
        travel: { coveredKm: 1.609344, remainingKm: 3.218688, speedKmh: 4.828032 },
    };
    const canonical = structuredClone(spatialScene);
    const prompt = mode => composeNarratorMessages({ spatialScene, mapDistanceMode: mode }).map(m => m.content).join('\n');
    expect(prompt('metric')).toContain(JSON.stringify(canonical));
    const imperial = prompt('imperial');
    expect(imperial).toContain('"distanceUnit":"mi"');
    expect(imperial).toContain('"nearby":[["Mill","E",{"value":328.084,"unit":"ft"}]]');
    expect(imperial).toContain('"radius":{"value":10,"unit":"mi"}');
    expect(imperial).toContain('["High Road","Keep",{"value":2,"unit":"mi"}]');
    expect(imperial).toContain('["North Road","Keep","Pass",{"value":1,"unit":"mi"}]');
    expect(imperial).toContain('"coveredDistance":{"value":1,"unit":"mi"}');
    expect(imperial).toContain('"speed":{"value":3,"unit":"mph"}');
    expect(imperial).not.toMatch(/"nearbyKm"|"coveredKm"|"remainingKm"|"speedKmh"/);
    expect(spatialScene).toEqual(canonical);
});

for (const spatial of [true, false]) {
    const spatialScene = spatial ? { roads: [] } : undefined;
    test(`temporary lore uses the same dating rules with spatial mode ${spatial}`, () => {
        const { system } = composeLorebookAgentPrompt({ settings: {}, categories: ['LOC'], spatial });
        expect(system).toContain(LORE_TIME_WRITER);
        const snapshot = {
            chat: { messages: [{ payload: { is_user: true, mes: 'Read the board.' } }] },
            lore: { activeEntries: [{ id: 'LOC:1', category: 'LOCATION', label: 'Station', content: 'Closed through Day 6.' }] },
            spatialScene,
        };
        const prompt = composeNarratorMessages(snapshot).map(m => m.content).join('\n');
        expect(prompt).toContain('Closed through Day 6.');
        expect(prompt.split(LORE_TIME_READER)).toHaveLength(2);
    });
}

test('customized non-D&D templates remove hardcoded D&D instructions in server assembly', () => {
    const customSettings = resolvePromptSettings({
        modules: { character: true, party: true, inventory: true, abilities: true, spells: false, time: true, xp: false },
        stockPrompts: {
            character: 'Crew record: Name | Stamina | Skills',
            party: 'Crew member: Name | Stamina | Role',
            combat: 'Encounter unit: Name | Shield | Integrity | Actions',
        },
        trackerProgressionCharacterRule: '',
        trackerProgressionPartyRule: '',
        combatDeathRulePrompt: 'Defeated foes surrender at 0 Stamina.',
        combatInitializerPrompt: 'Build sci-fi encounter units.\n{{combatFormat}}',
        partyRecruitmentPrompt: 'Create one crew member inside [PARTY]...[/PARTY].\n{{sheetFormat}}',
        economyAnchor: 'Currency: 1 Credit = $1',
        economyPricingRulePrompt: 'Use Credits for all pricing.',
        narratorDcScalePrompt: 'Target scale: Routine 6 | Standard 10 | Extreme 16',
        narratorNarrativeRulesPrompt: 'Write brisk noir prose.',
        narratorXpAwardRulesPrompt: '{{#shared}}Grant shared milestone points.{{/shared}}',
        worldProgressionRuntimePrompt: 'Keep each report under 50 words.',
    });

    const modulesText = buildModulesInstructionText(customSettings);
    expect(modulesText).not.toContain('PARTY_XP_TABLE');
    expect(modulesText).not.toContain('PLAYER PROGRESSION');
    expect(modulesText).not.toContain('355,000');

    const mainPrompt = buildManagedMainPrompt(RT_PROMPTS['sysprompt.txt'], {
        ...customSettings,
        diceFunctionTool: true,
        rngEnabled: true,
    });
    expect(mainPrompt).toContain('Target scale: Routine 6 | Standard 10 | Extreme 16');
    expect(mainPrompt).toContain('Write brisk noir prose.');
    expect(mainPrompt).toContain('Use Credits for all pricing.');
    expect(mainPrompt).not.toContain('Override generic RPG/D&D prices');
    expect(mainPrompt).not.toContain('Near-impossible 33+');

    const initMsgs = composeCombatInitializerMessages({
        chats: { getChat: () => ({ messages: [] }) },
        run: { chatId: 'c1', promptSnapshot: {} },
        args: { enemies: ['Drone'], allies: [], context: 'Airlock ambush' },
        settings: customSettings,
        currentMemo: '',
        occupied: null,
    });
    expect(initMsgs[0].content).toContain('Build sci-fi encounter units.');
    expect(initMsgs[0].content).not.toContain('Goblin Raider');
    expect(initMsgs[0].content).not.toContain('Fort +X');

    const recruitMsgs = recruitmentMessages({
        settings: customSettings,
        name: 'Vex',
        outline: 'Ex-courier pilot',
        memo: '',
        scene: '',
        lore: '',
    });
    expect(recruitMsgs[0].content).toContain('Create one crew member inside [PARTY]...[/PARTY].');
    expect(recruitMsgs[0].content).not.toContain('PARTY_SHEET_FORMAT');
    expect(recruitMsgs[0].content).not.toContain('355,000');

    // Non-D&D recruit sheet succeeds when strictDndFields is false
    const appended = appendRecruit('', 'Vex', '[PARTY]\nVex (Pilot)\nStamina: 12/12\n[/PARTY]', { strictDndFields: false });
    expect(appended.currentMemo).toContain('Vex (Pilot)');

    const directive = combatDirective({
        slice: [{ round: 1, name: 'Drone', role: 'enemy', type: 'turn' }],
        batchSize: 1,
        totalRemaining: 1,
        playerRound: 1,
        final: true,
    }, 0, customSettings.combatDeathRulePrompt);
    expect(directive).toContain('Defeated foes surrender at 0 Stamina.');
    expect(directive).not.toContain('Boss Death Saves');

    const worldPrompt = composeWorldProgressionSystemPrompt(customSettings, 'Days 1–5');
    expect(worldPrompt).toContain('Keep each report under 50 words.');
    expect(worldPrompt).not.toContain('120-word maximum');

    const econSection = buildCharacterEconomyAnchorSection(customSettings.economyAnchor, customSettings.economyPricingRulePrompt);
    expect(econSection).toContain('Use Credits for all pricing.');
    expect(econSection).not.toContain('~350 GP');

    const opening = expandPromptTemplate(DEFAULT_ADVENTURE_OPENING_INSTRUCTION_PROMPT, { connectToWorld: true });
    expect(opening).toContain('**Who You Are**');
    expect(opening).toContain('**What You Know**');
    const customOpening = expandPromptTemplate('Open directly in media res.{{#connectToWorld}} Brief the player.{{/connectToWorld}}', { connectToWorld: false });
    expect(customOpening).toBe('Open directly in media res.');
});

test('custom creation mode no longer leaks hardcoded D&D combatGuide and respects custom gear/xp/time templates', () => {
    const settings = resolvePromptSettings({
        customCreationEnabled: true,
        creationUserPrompt: 'BUILD:\n{{gearGuide}}\n{{combatGuide}}\n{{xpGuide}}\n{{timeGuide}}',
        creationGearGuidePrompt: 'Issue one standard jumpsuit and med-kit.',
        creationXpGuidePrompt: 'No numeric XP.',
        creationTimeGuidePrompt: 'Stardate: {{startDate}}',
        modules: { character: true, inventory: true, time: true, xp: true },
    });
    const out = creationRequest(settings, { name: 'Kira', genre: 'scifi', level: 1, gearTier: 'auto' });
    expect(out).toContain('Issue one standard jumpsuit and med-kit.');
    expect(out).toContain('No numeric XP.');
    expect(out).not.toContain('BAB');
    expect(out).not.toContain('Rapier');
    expect(out).not.toContain('XP_TABLE');
});

test('spell preparation respects edited rules, eligibility, and advisor prompts', () => {
    const payload = buildPreparationPayload(
        { kind: 'rest-eligibility', actor: '', request: '', history: '', draft: '', recent: '' },
        {},
        '',
        {
            components: {
                tracker: { value: { currentMemo: '[CHARACTER]\nAster (Psion): 20/20 HP\n[/CHARACTER]\n[SPELLS]\nFocus: Pulse\n[/SPELLS]' } },
                'global-config': { value: { progressionLibrary: [] } },
                'campaign-config': {
                    value: {
                        progressionSettings: {},
                        spellPreparationRulesPrompt: 'Psions attune powers after meditation.',
                        spellPrepEligibilityPrompt: 'Return actors with Focus lines only.',
                    },
                },
            },
        },
    );
    expect(payload.messages[0].content).toBe('Return actors with Focus lines only.');
    expect(payload.messages[1].content).toContain('Psions attune powers after meditation.');
    expect(payload.messages[0].content).not.toContain('2014 D&D 5e');
});

test('Companion uses edited persona while preserving the fixed 4-action security boundary', () => {
    const payload = buildCompanionPayload(
        { kind: 'companion-turn', text: 'Hello', history: [] },
        { companionPersonaPrompt: 'You are HAL, calm and concise.' },
        '',
        {
            database: null,
            scope: 'global',
            chatId: '',
            components: {},
            inputRevisions: {},
        },
    );
    expect(payload.messages[0].content).toContain('You are HAL, calm and concise.');
    expect(payload.messages[0].content).toContain('Actions — these four ONLY (hard limit):');
    expect(payload.messages[0].content).not.toContain('witty, imaginative friend');
});
