import { describe, expect, it } from 'vitest';
import { coreRules, enabledProgressionGuidance, guidance, guidanceText, spellPreparationRules } from '../../../multihog/progression-guidance.js';
import { buildPanelMarkup } from '../src/ui/panel/panel-markup.js';

describe('direct progression guidance', () => {
    it('shares one preparation section between Core and the standalone advisor document', () => {
        const section = spellPreparationRules.content;
        expect(section).toContain('Paladin | 2 | half class level');
        expect(section).toContain('Wizard | 1 | class level + INT modifier');
        for (const docs of [guidance(), enabledProgressionGuidance()]) {
            expect(docs).toEqual([coreRules]);
            expect(guidanceText(docs).split(section)).toHaveLength(2);
            expect(guidanceText(docs)).not.toContain('There is no daily preparation');
        }
        const advisor = guidanceText([spellPreparationRules]);
        expect(advisor).toContain(section);
        expect(advisor).not.toContain('## Ability scores');
        expect(advisor).not.toContain('Full slots');
    });

    it('offers unchecked progression docs and PATCH diffs toggles in the direct prompt bar', () => {
        const markup = buildPanelMarkup({ settings: { currentMemo: '' }, ui: {} });
        const bar = markup.slice(markup.indexOf('id="rpg-tracker-prompt-bar"'), markup.indexOf('id="rpg-tracker-prompt-send"'));
        expect(bar).toContain('type="checkbox" id="rt-direct-progression-docs"');
        expect(bar).toContain('type="checkbox" id="rt-direct-use-patches"');
        expect(bar).not.toContain('checked');
    });

    it('includes enabled shared and personal documents once, including Core', () => {
        const library = [{ id: 'custom', title: 'Custom', content: 'Custom rules' },
            { id: 'disabled', title: 'Disabled', content: 'Unused rules' }];
        const docs = enabledProgressionGuidance(library, {
            shared: ['core', 'custom'], actors: { player: { docs: ['custom'], optOut: true }, ally: { docs: ['custom'] } },
        });
        expect(docs.map(doc => doc.id)).toEqual(['custom', 'core']);
        expect(guidanceText(docs)).toContain(coreRules.content);
        expect(guidanceText(docs)).not.toContain('Unused rules');
        expect(enabledProgressionGuidance(library, { shared: [], actors: {} })).toEqual([]);
        expect(enabledProgressionGuidance().map(doc => doc.id)).toEqual(['core']);
    });
});
