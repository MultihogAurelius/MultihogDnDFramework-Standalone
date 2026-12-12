import { describe, expect, it } from 'vitest';
import { buildSillyTavernLoreBlock, readSillyTavernCards, readSillyTavernLoreBlock }
    from '../../../multihog/sillytavern-card-data.js';
import { extractLibraryIdentityContent } from '../npc-library-lib.js';
import { splitEmbeddedCore } from '../../../../../src/lorebooks/entity-fields.js';

describe('SillyTavern verbatim import', () => {
    it('uses the V3 data fields once and includes only enabled lore text and keywords', () => {
        const description = 'She said "stay".\r\n  {{user}} stayed.\r\n\r\nA second paragraph.';
        const lore = 'A path to C:\\Woods.\r\n[CORE]\r\nFriendship/Rapport: an old feud.\r\n[/CORE]';
        const card = {
            spec: 'chara_card_v3', spec_version: '3.0', name: 'Root name',
            description, personality: 'Root personality', scenario: 'Root scenario',
            talkativeness: 0.5, extensions: { root: true },
            data: {
                name: '  Sera  ', description: ` ${description} \r\n`, personality: ' \r\n ',
                scenario: 'A rainy road.', first_mes: ' Hello. ', mes_example: 'Sera: "Good evening."',
                alternate_greetings: ['  One.\r\nTwo. ', '  ', false, ' Three. '],
                creator_notes: 'Author notes', system_prompt: 'System instructions',
                group_only_greetings: ['Group greeting'],
                character_book: { extensions: { engine: true }, entries: [
                    { id: 8, comment: 'The Woods', name: 'Other title', keys: ['Woods', 'Pine'],
                        enabled: true, content: lore, use_regex: true, insertion_order: 100,
                        extensions: { depth: 4, sticky: 2 } },
                    { name: 'Name fallback', content: 'Keep this.' },
                    { keys: ['Key fallback'], content: 'Keep this as well.' },
                    { content: 'Generic title.' },
                    { enabled: false, content: 'Disabled text.' },
                    { name: 'Blank entry', content: ' \r\n ' },
                ] },
            },
        };
        const expected = [
            'Name: Sera', `## Description\n${description.replaceAll('\r\n', '\n')}`,
            '## Scenario\nA rainy road.', '## First Message\nHello.',
            '## Alternate Greetings\nOne.\nTwo.\n\nThree.',
            '## Example Dialogue\nSera: "Good evening."',
            `## Embedded Lorebook\n### The Woods\nKeywords: Woods, Pine\n${lore.replaceAll('\r\n', '\n')}`,
            '### Name fallback\nKeep this.',
            '### Key fallback\nKeywords: Key fallback\nKeep this as well.',
            '### Entry\nGeneric title.',
        ].join('\n\n');
        const block = buildSillyTavernLoreBlock(card);
        expect(readSillyTavernLoreBlock(block)).toBe(expected);
        expect(block).not.toMatch(/extensions|spec_version|talkativeness|use_regex|insertion_order|creator_notes|character_book/);
        expect(extractLibraryIdentityContent(block)).toBe(block);
        expect(splitEmbeddedCore(block)).toEqual({
            hasCore: true, fields: [{ key: 'SillyTavern Lore', value: expected }], content: '',
        });
    });

    it('formats V1 and V2 cards and omits empty optional sections', () => {
        const data = { name: 'Sera', personality: ' Patient. ', alternate_greetings: [' '], character_book: { entries: [{ enabled: false, content: 'Omit.' }] } };
        const v1 = buildSillyTavernLoreBlock(data);
        expect(readSillyTavernLoreBlock(v1)).toBe('Name: Sera\n\n## Personality\nPatient.');
        expect(buildSillyTavernLoreBlock({ spec: 'chara_card_v2', description: 'Omit root.', data })).toBe(v1);
    });

    it('imports only the narrative fields of a selected persona backup record', () => {
        const [persona] = readSillyTavernCards({
            personas: { 'portrait.png': 'Sera' },
            persona_descriptions: { 'portrait.png': { description: '  Quiet.\r\n  Careful. ', depth: 4, title: 'Metadata' } },
        }, 'persona');
        expect(readSillyTavernLoreBlock(buildSillyTavernLoreBlock(persona.verbatimPayload)))
            .toBe('Name: Sera\n\n## Description\nQuiet.\n  Careful.');
    });
});
