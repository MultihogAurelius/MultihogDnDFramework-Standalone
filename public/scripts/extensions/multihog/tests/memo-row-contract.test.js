import { describe, expect, it } from 'vitest';
import { DEFAULT_STOCK_PROMPTS as stock, resolveCombatPrompt } from '../constants.js';
import { buildDefaultSettings, FULL_REVIEW_STATE_SYSTEM_PROMPT } from '../src/state/defaults.js';
import { buildModulesInstructionText } from '../../../multihog/module-prompt.js';

describe('stock memo row contracts', () => {
    it('uses the same preservation rules for delta and full review', () => {
        const delta = buildDefaultSettings().systemPromptTemplate;
        const rules = delta.match(/<list_formatting>[\s\S]*?<\/list_formatting>/)[0];
        expect(rules).toContain('copy unchanged lines verbatim');
        expect(rules).toContain('Leave ambiguous entries unchanged');
        expect(FULL_REVIEW_STATE_SYSTEM_PROMPT).toContain(rules);
        for (const prompt of [delta, FULL_REVIEW_STATE_SYSTEM_PROMPT]) {
            expect(prompt).not.toMatch(/resource count FIRST|Resource\/Max, Effect/);
        }
    });

    it('keeps ability counters at the end even with dice, ranges and commas', () => {
        const rows = stock.abilities.split('Examples:\n')[1].split('\n');
        for (const sheet of [stock.party, stock.combat]) {
            rows.push(...Array.from(sheet.matchAll(/^Abilities: (?!Ability Name)(.+)$/gm), m => m[1]));
        }
        expect(stock.party).toContain('current/max per cadence');
        expect(stock.combat).toContain('Combat-only pools have no reset suffix');
        expect(rows.length).toBeGreaterThanOrEqual(9);
        expect(rows.some(row => row.includes('; 0/1 per short rest'))).toBe(true);
        for (const row of rows) {
            expect(row).toMatch(/^[\w'][^()]* \([^();]+(?:; \d+\/\d+(?: per (?:short rest|long rest|day|combat))?)?\)$/);
        }
    });

    it('keeps one slotted row per level scoped to its own sheet', () => {
        for (const [sheet, prefix] of [[stock.spells, ''], [stock.party, 'Spells: '], [stock.combat, 'Spells: ']]) {
            expect(sheet).toContain('Keep exhausted rows at 0/max');
            const rows = sheet.split('\n').filter(line => /Level \d+ \(/.test(line));
            expect(rows.length).toBeGreaterThan(0);
            for (const row of rows) {
                expect(row.startsWith(prefix)).toBe(true);
                expect(row.slice(prefix.length)).toMatch(/^Level \d+ \(\d+\/\d+\): [^|:]+$/);
            }
        }
    });

    it('keeps stable fields across clock variants, stacks and counted quests', () => {
        for (const key of ['time', 'time_24h', 'time_ddmmyy', 'time_ddmmyy_24h']) {
            expect(stock[key]).toContain('Zero-pad hours and minutes');
            expect(stock[key]).toMatch(/^Last Rest: .+\nCurrent Time: .+$/m);
        }
        expect(stock.inventory).toContain('Healing Potion x3 (Restores 2d4+2 HP)');
        expect(stock.quests).toContain('[4/6]\n  OBJ_TOTAL: 6');
    });

    it('preserves custom modules and resolves stock combat without rewriting settings', () => {
        const custom = 'Abilities: use my house rules';
        const settings = { modules: { combat: true, abilities: true }, stockPrompts: { combat: stock.combat, abilities: custom } };
        expect(buildModulesInstructionText(settings)).toContain(custom);
        expect(resolveCombatPrompt(custom)).toBe(custom);
        expect(settings.stockPrompts.abilities).toBe(custom);
    });
});
