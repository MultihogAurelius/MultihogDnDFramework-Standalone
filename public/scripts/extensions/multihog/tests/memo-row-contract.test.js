import './renderer-fixture.js';
import { describe, expect, it } from 'vitest';
import { DEFAULT_STOCK_PROMPTS as stock, resolveCombatPrompt } from '../constants.js';
import { parseQuestsFromText } from '../memo-processor.js';
import { blockToItems, renderQuestLog } from '../renderer.js';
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

    it('renders the terminal ability counter even when the effect contains a ratio', () => {
        const abilities = [
            'Guard (Block 1/2 damage, then move 5 ft; 0/2 per short rest)',
            'Slow Fall (Take 1/2 falling damage)',
            'Rage (2/3, Deal +2 damage), Ward (Reduce damage by 3; uses 1/1)',
        ];
        const [guard, slowFall, legacy] = blockToItems('ABILITIES', abilities.join('\n'));
        expect(guard).toContain('class="rt-unit-icon">0/2</span>');
        expect(guard).toContain('(Block 1/2 damage, then move 5 ft; 0/2 per short rest)');
        expect(slowFall).not.toContain('rt-unit-icon');
        expect(legacy).toContain('class="rt-unit-icon">2/3</span>');
        expect(legacy).toContain('class="rt-unit-icon">1/1</span>');

        for (const tag of ['CHARACTER', 'PARTY', 'BENCHED PARTY', 'COMBAT']) {
            const sheet = [
                'Elara (Ranger): 26/45 HP',
                `Abilities: ${abilities[0]}`,
                'Abilities: Arcane Ward (Block 1/2 damage; 1/3)',
            ];
            const [entity] = blockToItems(tag, sheet.join('\n'));
            if (tag.endsWith('PARTY')) expect(entity.match(/Abilities:/g)).toHaveLength(1);
            expect(entity).toContain('class="rt-unit-icon">0/2</span>');
            expect(entity).toContain('class="rt-unit-icon">1/3</span>');
            expect(entity).not.toContain('class="rt-unit-icon">1/2</span>');
        }
    });

    it('renders cantrips and each slot level on its own row for standalone and entity spells', () => {
        const spells = ['Cantrips: Mage Hand', "Level 1 (0/2): Hunter's Mark, Pass without Trace (+10 Stealth for 1 hour, concentration), Goodberry", 'Level 2 (1/1): Aid'];
        const sheets = ['PARTY', 'BENCHED PARTY', 'COMBAT'].map(tag => blockToItems(tag, [
            'Elara (Ranger): 26/45 HP',
            ...spells.map(row => `Spells: ${row}`),
            'Gareth (Fighter): 8/12 HP',
        ].join('\n')));

        const standalone = blockToItems('SPELLS', spells.join('\n'));
        expect(standalone[0]).not.toContain('rt-slot-pip');
        expect(standalone[1]).not.toContain('rt-slot-available');
        for (const [caster, nextEntity] of sheets) {
            expect(nextEntity).not.toContain('rt-spell-row');
            expect(caster).toContain('Goodberry');
        }
        for (const html of [standalone.join(''), ...sheets.map(([caster]) => caster)]) {
            expect(html.match(/class="rt-spell-name\b/g)).toHaveLength(5);
            expect(html).toContain('spell:pass-without-trace"');
            expect(html).toContain('class="rt-spell-name rt-spell-detail">Pass without Trace<span class="rt-unit-descr">(+10 Stealth for 1 hour, concentration)</span></a>');
            expect(html).toContain('>Goodberry</a>');
            expect(html.match(/class="rt-spell-row"/g)).toHaveLength(3);
            expect(html.match(/rt-slot-pip rt-slot-used/g)).toHaveLength(2);
            expect(html.match(/rt-slot-pip rt-slot-available/g)).toHaveLength(1);
        }
    });

    it('renders stock inventory stacks and both clock formats', () => {
        const inventory = blockToItems('INVENTORY', stock.inventory.match(/^Gear:\n[\s\S]+?(?=\n\[\/INVENTORY\])/m)[0]);
        const html = inventory.join('');
        expect(html).toContain('Healing Potion x3');
        expect(html).toContain('Effect: Restores 2d4+2 HP');
        expect(html).toContain('Worth: 50 GP');
        expect(html).toContain('Rope, 50 ft');
        expect(html).toContain('1,200 GP');

        for (const format of ['Day 1', '01 Jan 2026']) {
            for (const meridiem of [' AM', '']) {
                const [rest, current] = blockToItems('TIME', `Last Rest: 08:00${meridiem}, ${format}\nCurrent Time: 09:00${meridiem}, ${format}`);
                expect(rest).toContain('(1 hour ago)');
                expect(current).toContain(`09:00${meridiem}, ${format}`);
            }
        }
    });

    it('keeps quest totals on their own objectives and renders the inline progress', () => {
        const example = stock.quests.match(/^QUEST: [\s\S]+?(?=\n- Use OBJ_ACTIVE)/m)[0];
        const [quest] = parseQuestsFromText(example.replaceAll('\n', '\r\n'));
        expect(quest.objectives[0].total).toBeUndefined();
        expect(quest.objectives[1]).toMatchObject({ progress: 4, total: 6 });
        expect(renderQuestLog([quest], '12:00 PM, Day 1', new Set(), new Set())).toContain('class="rt-quest-progress">4/6</span>');

        const [totalOnly] = parseQuestsFromText('QUEST: Supplies\nOBJ_ACTIVE: Find the camp\nOBJ_ACTIVE: Collect rations\n  OBJ_TOTAL: 4');
        expect(totalOnly.objectives[0].total).toBeUndefined();
        expect(totalOnly.objectives[1].total).toBe(4);
        const [legacy] = parseQuestsFromText('QUEST: Supplies\nOBJ_ACTIVE: Collect rations\nREWARD: 10 GP\nOBJ_TOTAL: 4');
        expect(legacy.objectives[0].total).toBe(4);
    });

    it('preserves custom modules and resolves stock combat without rewriting settings', () => {
        const custom = 'Abilities: use my house rules';
        const settings = { modules: { combat: true, abilities: true }, stockPrompts: { combat: stock.combat, abilities: custom } };
        expect(buildModulesInstructionText(settings)).toContain(custom);
        expect(resolveCombatPrompt(custom)).toBe(custom);
        expect(settings.stockPrompts.abilities).toBe(custom);
    });
});
