import { describe, expect, it } from 'vitest';
import {
    DEFAULT_INITIATIVE_MODE,
    INITIATIVE_MODES,
    initiativeMode,
} from '../../../multihog/combat-settings.js';
import { invalidPanelConfiguration } from '../../../multihog/general-configuration-contract.js';
import {
    executeRollDiceBatch,
    MAX_DICE_BATCH_SIZE,
    ROLL_DICE_BATCH_TOOL,
    ROLL_DICE_BATCH_TOOL_NAME,
} from '../../../multihog/dice-tool-contract.js';
import {
    formatLlmStartCombatToolResult,
    parseAndValidateTurnOrder,
    validateInitializedCombatBlock,
} from '../../../multihog/combat-tool-contract.js';
import { planCombat } from '../../../multihog/combat-batches.js';
import { insertCombatantsWithOrder } from '../../../../../src/multihog/combat-arrivals.js';
import { composeCombatInitializerMessages } from '../../../../../src/multihog/combat-initializer.js';

const NO_REF_COMBAT_BLOCK = `[COMBAT]
COMBAT ROUND 1
Initiative/Turn Order: Nimue -> Goblin Scout -> Sera
ENEMIES:
Goblin Scout: 12/12 HP
Att/def: Dagger (+3 / 1d4+1) | Dodge 11
Abilities: Skirmish
Other: Speed 12
Status: Healthy
[/COMBAT]`;

describe('initiativeMode setting and validation', () => {
    it('defaults to stock and accepts stock/llm', () => {
        expect(DEFAULT_INITIATIVE_MODE).toBe('stock');
        expect(INITIATIVE_MODES).toEqual(['stock', 'llm']);
        expect(initiativeMode(undefined)).toBe('stock');
        expect(initiativeMode('invalid')).toBe('stock');
        expect(initiativeMode('stock')).toBe('stock');
        expect(initiativeMode('llm')).toBe('llm');
    });

    it('validates initiativeMode in panel configuration', () => {
        expect(invalidPanelConfiguration({ initiativeMode: 'stock' }, ['initiativeMode'])).toBeNull();
        expect(invalidPanelConfiguration({ initiativeMode: 'llm' }, ['initiativeMode'])).toBeNull();
        expect(invalidPanelConfiguration({ initiativeMode: 'popcorn' }, ['initiativeMode'])).toMatch(/initiativeMode/i);
    });
});

describe('RollDiceBatch tool', () => {
    it('exposes the expected tool schema without a required dc field', () => {
        expect(ROLL_DICE_BATCH_TOOL.function.name).toBe(ROLL_DICE_BATCH_TOOL_NAME);
        expect(ROLL_DICE_BATCH_TOOL.function.parameters.required).toEqual(['rolls']);
        const itemProps = ROLL_DICE_BATCH_TOOL.function.parameters.properties.rolls.items.properties;
        expect(Object.keys(itemProps)).toEqual(['who', 'formula']);
    });

    it('executes multiple custom formulas deterministically', () => {
        const sequence = [4, 6, 3, 18];
        let i = 0;
        const result = executeRollDiceBatch(
            {
                rolls: [
                    { who: 'Nimue', formula: '1d10+3' },
                    { who: 'Sera', formula: '2d6+1' },
                    { who: 'Goblin Scout', formula: '1d20+2' },
                ],
            },
            { rollDie: () => sequence[i++] },
        );
        expect(result.ok).toBe(true);
        expect(result.results).toEqual([
            { who: 'Nimue', formula: '1d10+3', rolls: ['4'], total: 7 },
            { who: 'Sera', formula: '2d6+1', rolls: ['6', '3'], total: 10 },
            { who: 'Goblin Scout', formula: '1d20+2', rolls: ['18'], total: 20 },
        ]);
    });

    it('rejects invalid formulas, empty arrays, and oversized batches', () => {
        expect(executeRollDiceBatch({ rolls: [] }).ok).toBe(false);
        expect(executeRollDiceBatch({ rolls: [{ who: 'Nimue', formula: 'not-dice' }] }).ok).toBe(false);
        const tooMany = Array.from({ length: MAX_DICE_BATCH_SIZE + 1 }, (_, i) => ({ who: `A${i}`, formula: '1d20' }));
        expect(executeRollDiceBatch({ rolls: tooMany }).ok).toBe(false);
    });
});

describe('validateInitializedCombatBlock requireRef flag', () => {
    it('requires Ref by default (stock mode)', () => {
        const result = validateInitializedCombatBlock(NO_REF_COMBAT_BLOCK, { partyNames: ['Nimue', 'Sera'] });
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/Ref/i);
    });

    it('accepts combatant blocks without Ref when requireRef is false (llm mode)', () => {
        const result = validateInitializedCombatBlock(NO_REF_COMBAT_BLOCK, {
            partyNames: ['Nimue', 'Sera'],
            requireRef: false,
        });
        expect(result.ok).toBe(true);
        expect(result.entities).toHaveLength(1);
        expect(result.entities[0].name).toBe('Goblin Scout');
        expect(result.entities[0].refMod).toBe(0);
    });
});

describe('parseAndValidateTurnOrder', () => {
    const entities = [{ name: 'Goblin Scout', side: 'enemies' }];
    const partyParticipants = [
        { name: 'Nimue', role: 'player' },
        { name: 'Sera', role: 'party' },
    ];

    it('sorts fractional Speed without rounding', () => {
        const raw = NO_REF_COMBAT_BLOCK.replace('Nimue -> Goblin Scout -> Sera', 'Nimue (5.25) -> Goblin Scout (5.75) -> Sera (5.5)');
        const res = parseAndValidateTurnOrder(raw, { entities, partyParticipants });
        expect(res.entries.map(entry => entry.total)).toEqual([5.75, 5.5, 5.25]);
    });

    it('accepts bare-name fixed turn orders and assigns descending synthetic totals', () => {
        const res = parseAndValidateTurnOrder(NO_REF_COMBAT_BLOCK, { entities, partyParticipants });
        expect(res.ok).toBe(true);
        expect(res.scored).toBe(false);
        expect(res.orderLine).toBe('Initiative/Turn Order: Nimue -> Goblin Scout -> Sera');
        expect(res.entries.map(e => ({ name: e.label, role: e.role, total: e.total }))).toEqual([
            { name: 'Nimue', role: 'player', total: 30 },
            { name: 'Goblin Scout', role: 'enemies', total: 20 },
            { name: 'Sera', role: 'party', total: 10 },
        ]);
    });

    it('accepts scored turn orders and sorts descending while preserving ties', () => {
        const raw = `[COMBAT]
COMBAT ROUND 1
Initiative/Turn Order: Sera (12) -> Goblin Scout (18) -> Nimue (12)
ENEMIES:
Goblin Scout: 12/12 HP
Status: Healthy
[/COMBAT]`;
        const res = parseAndValidateTurnOrder(raw, { entities, partyParticipants });
        expect(res.ok).toBe(true);
        expect(res.scored).toBe(true);
        expect(res.orderLine).toBe('Initiative/Turn Order: Goblin Scout (18) -> Sera (12) -> Nimue (12)');
        expect(res.entries.map(e => e.label)).toEqual(['Goblin Scout', 'Sera', 'Nimue']);
    });

    it('rejects missing, duplicate, unknown, and mixed scored/bare participants', () => {
        const missing = NO_REF_COMBAT_BLOCK.replace('Nimue -> Goblin Scout -> Sera', 'Nimue -> Sera');
        expect(parseAndValidateTurnOrder(missing, { entities, partyParticipants }).ok).toBe(false);

        const duplicate = NO_REF_COMBAT_BLOCK.replace('Nimue -> Goblin Scout -> Sera', 'Nimue -> Nimue -> Goblin Scout -> Sera');
        expect(parseAndValidateTurnOrder(duplicate, { entities, partyParticipants }).ok).toBe(false);

        const unknown = NO_REF_COMBAT_BLOCK.replace('Nimue -> Goblin Scout -> Sera', 'Nimue -> Goblin Scout -> Sera -> Mystery');
        expect(parseAndValidateTurnOrder(unknown, { entities, partyParticipants }).ok).toBe(false);

        const mixed = NO_REF_COMBAT_BLOCK.replace('Nimue -> Goblin Scout -> Sera', 'Goblin Scout -> Nimue (100) -> Sera (1)');
        const mixedRes = parseAndValidateTurnOrder(mixed, { entities, partyParticipants });
        expect(mixedRes.ok).toBe(false);
        expect(mixedRes.error).toMatch(/cannot mix scored and unscored/i);
    });
});

describe('formatLlmStartCombatToolResult', () => {
    it('formats custom roll results without hardcoding d20 + Ref', () => {
        const out = formatLlmStartCombatToolResult({
            combatBlock: NO_REF_COMBAT_BLOCK,
            entries: [{ label: 'Nimue' }, { label: 'Goblin Scout' }, { label: 'Sera' }],
            batchRolls: [{ who: 'Nimue', formula: '2d6+1', rolls: ['4', '5'], total: 10 }],
        });
        expect(out).toContain('Initiative Rolls:');
        expect(out).toContain('- Nimue: 2d6+1 [4, 5] = 10');
        expect(out).not.toContain('Ref(');
    });

    it('formats fixed no-roll turn orders cleanly', () => {
        const out = formatLlmStartCombatToolResult({
            combatBlock: NO_REF_COMBAT_BLOCK,
            entries: [{ label: 'Nimue' }, { label: 'Goblin Scout' }, { label: 'Sera' }],
        });
        expect(out).toContain('Turn Order: Nimue -> Goblin Scout -> Sera');
        expect(out).not.toContain('Initiative Rolls:');
    });
});

describe('bare-name legacy scheduling and LLM reinforcements', () => {
    const memo = `[CHARACTER]
Nimue: 24/24 HP
Status: Healthy
[/CHARACTER]

[PARTY]
Sera: 20/20 HP
Status: Healthy
[/PARTY]

${NO_REF_COMBAT_BLOCK}`;

    it('schedules bare-name turn orders in planCombat legacy fallback', () => {
        const plan = planCombat({ currentMemo: memo }, { id: 'run-1', assistantMessageId: 'msg-1' });
        expect(plan).not.toBeNull();
        expect(plan.schedule.actors.map(a => a.name)).toEqual(['Nimue', 'Goblin Scout', 'Sera']);
    });

    it('merges newcomers and updated LLM order (including reordering) while preserving existing IDs', () => {
        const tracker = {
            currentMemo: memo,
            combatSchedule: {
                encounterId: 'enc-1',
                startMessageId: 'msg-1',
                actors: [
                    { id: '0-0', name: 'Nimue', role: 'player', total: 30 },
                    { id: '1-0', name: 'Goblin Scout', role: 'enemies', total: 20 },
                    { id: '2-0', name: 'Sera', role: 'party', total: 10 },
                ],
                entries: [
                    { label: 'Nimue', role: 'player', members: ['Nimue'], total: 30 },
                    { label: 'Goblin Scout', role: 'enemies', members: ['Goblin Scout'], total: 20 },
                    { label: 'Sera', role: 'party', members: ['Sera'], total: 10 },
                ],
            },
        };
        const newEntities = [
            {
                name: 'Goblin Brute',
                side: 'enemies',
                lines: ['Goblin Brute: 28/28 HP', 'Att/def: Club (+5 / 1d8+3) | Armor 12', 'Status: Healthy'],
            },
        ];
        const orderResult = {
            orderLine: 'Initiative/Turn Order: Sera -> Goblin Brute -> Nimue -> Goblin Scout',
            entries: [
                { label: 'Sera', role: 'party', members: ['Sera'], total: 40 },
                { label: 'Goblin Brute', role: 'enemies', members: ['Goblin Brute'], total: 30 },
                { label: 'Nimue', role: 'player', members: ['Nimue'], total: 20 },
                { label: 'Goblin Scout', role: 'enemies', members: ['Goblin Scout'], total: 10 },
            ],
        };
        const update = insertCombatantsWithOrder(tracker, { id: 'run-2', assistantMessageId: 'msg-2' }, newEntities, orderResult);
        expect(update).not.toBeNull();
        expect(update.currentMemo).toContain('Initiative/Turn Order: Sera -> Goblin Brute -> Nimue -> Goblin Scout');
        expect(update.currentMemo).toContain('Goblin Brute: 28/28 HP');
        expect(update.combatSchedule.actors.map(a => `${a.name}:${a.id}`)).toEqual([
            'Sera:2-0',
            'Goblin Brute:added-3',
            'Nimue:0-0',
            'Goblin Scout:1-0',
        ]);
    });

    it('rejects LLM arrivals when [/COMBAT] is inline on the final line', () => {
        const inlineMemo = memo.replace('Status: Healthy\n[/COMBAT]', 'Status: Healthy [/COMBAT]');
        const tracker = {
            currentMemo: inlineMemo,
            combatSchedule: {
                encounterId: 'enc-1',
                startMessageId: 'msg-1',
                actors: [
                    { id: '0-0', name: 'Nimue', role: 'player', total: 30 },
                    { id: '1-0', name: 'Goblin Scout', role: 'enemies', total: 20 },
                    { id: '2-0', name: 'Sera', role: 'party', total: 10 },
                ],
                entries: [],
            },
        };
        const newEntities = [{ name: 'Goblin Brute', side: 'enemies', lines: ['Goblin Brute: 28/28 HP', 'Status: Healthy'] }];
        const orderResult = {
            orderLine: 'Initiative/Turn Order: Nimue -> Goblin Brute -> Goblin Scout -> Sera',
            entries: [
                { label: 'Nimue', role: 'player', members: ['Nimue'], total: 40 },
                { label: 'Goblin Brute', role: 'enemies', members: ['Goblin Brute'], total: 30 },
                { label: 'Goblin Scout', role: 'enemies', members: ['Goblin Scout'], total: 20 },
                { label: 'Sera', role: 'party', members: ['Sera'], total: 10 },
            ],
        };
        expect(insertCombatantsWithOrder(tracker, { id: 'run-2', assistantMessageId: 'msg-2' }, newEntities, orderResult)).toBeNull();
        expect(tracker.currentMemo).toBe(inlineMemo);
    });
});

describe('composeCombatInitializerMessages mode prompts', () => {
    const baseArgs = { enemies: ['1 Goblin Scout'], allies: [], context: 'Ambush in the alley.' };
    const run = { chatId: 'c1', promptSnapshot: {} };
    const chats = { getChat: () => ({ messages: [] }) };

    it('keeps stock prompt free of LLM initiative addendum', () => {
        const msgs = composeCombatInitializerMessages({ chats, run, args: baseArgs, settings: {}, currentMemo: '', mode: 'stock' });
        expect(msgs[0].content).not.toContain('system_driven_initiative');
    });

    it('includes RollDiceBatch and fixed-order instructions in llm mode', () => {
        const msgs = composeCombatInitializerMessages({
            chats,
            run,
            args: baseArgs,
            settings: {},
            currentMemo: '',
            mode: 'llm',
            existingOrderLine: 'Initiative/Turn Order: Nimue -> Sera',
            existingParticipants: [{ name: 'Nimue' }, { name: 'Sera' }],
        });
        expect(msgs[0].content).toContain('system_driven_initiative');
        expect(msgs[0].content).toContain('RollDiceBatch');
        expect(msgs[1].content).toContain('Initiative/Turn Order: Nimue -> Sera');
    });
});
