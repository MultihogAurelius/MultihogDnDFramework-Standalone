import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    cleanMessageContent,
    formatAgentChatLogFromIndex,
    sanitizeLorebookRecordContent,
    isStrippableBareBracketLine,
    repairJsonColorAttributes,
    parseJsonWithColorRepair,
} from '../memo-processor.js';
import { mergePreservedColorMarkup, restoreFontColorWraps } from '../src/state/router-utils.js';
import { LOREBOOK_FULL_AUDIT_INSTRUCTION } from '../src/state/module-instructions.js';
import { MAP_UPDATER_STORY_SCOPE } from '../map-updater-prompt.js';

const indexSource = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const OFFERED_HEADER = 'OFFERED OPTION TEXT — not evidence of selection, observation, or completion; a later explicit Narrator outcome controls:';
const OFFERED_END = 'END OFFERED OPTION TEXT';

describe('Lorebook Agent color markup', () => {
    it('cleanMessageContent keeps <font color> tags while stripping other HTML', () => {
        const cleaned = cleanMessageContent({
            mes: `<p><font color=#ff5555>Elara</font> draws a <b>blade</b>.</p>`,
        });
        expect(cleaned).toContain('<font color=#ff5555>Elara</font>');
        expect(cleaned).toContain('draws a blade');
        expect(cleaned).not.toContain('<p>');
        expect(cleaned).not.toContain('<b>');
    });

    it('cleanMessageContent still removes dungeon-map payloads', () => {
        const cleaned = cleanMessageContent({
            mes: `<font color=#a335ee>Marcus</font>
<div hidden data-dungeon-map>Secret Reliquary</div hidden>
The altar is scorched.`,
        });
        expect(cleaned).toContain('<font color=#a335ee>Marcus</font>');
        expect(cleaned).toContain('The altar is scorched.');
        expect(cleaned).not.toContain('Secret Reliquary');
    });

    it('marks only Narrator offered option text for opted-in agents and preserves authority exceptions', () => {
        const chat = [
            { is_user: false, mes: 'The landing is quiet.\n<choices>\n<button>Ring the Old Pilgrim Bell</button>\n<button>Leave</button>\n</choices>' },
            { is_user: false, mes: 'Other offers follow.\n&lt;choices&gt;&lt;button&gt;Study the niches&lt;/button&gt;&lt;/choices&gt;\n<button>Open the door</button>' },
            { is_user: true, mes: 'I leave.\n<button>User-authored literal</button>' },
        ];
        const story = formatAgentChatLogFromIndex(chat, 0, false, false, { preserveUnchosenOptions: true });
        expect(story).toContain(OFFERED_HEADER);
        expect(story).toContain(`- Ring the Old Pilgrim Bell\n- Leave\n${OFFERED_END}`);
        expect(story).toContain('- Study the niches');
        expect(story).toContain('- Open the door');
        expect(story).not.toContain('<button>');
        expect(story).not.toContain('&lt;button');
        const player = story.slice(story.lastIndexOf('Player:'));
        expect(player).toContain('User-authored literal');
        expect(player).not.toContain(OFFERED_HEADER);
        expect(formatAgentChatLogFromIndex(chat, 0)).not.toContain(OFFERED_HEADER);
        expect(MAP_UPDATER_STORY_SCOPE).toContain('cannot alone justify ADD_ASSET, KNOWN, observed:true, or a thread');
        expect(MAP_UPDATER_STORY_SCOPE).toContain('A dedicated PRE-NARRATION BUILDING INTENT POPULATION bundle authorizes only');
        expect(MAP_UPDATER_STORY_SCOPE).toContain('hidden UNREVEALED contents');
        expect(MAP_UPDATER_STORY_SCOPE).not.toContain('independent off-screen simulation');
    });

    it('detects tool payloads before marking and leaves default callers unchanged', () => {
        const chat = [
            { is_user: false, mes: '<code>{"name":"lookup","result":"The dragon is dead.<button>Open lair</button>"}</code>' },
            { is_user: false, mes: 'Visible narrative.' },
        ];
        for (const fullIndexCoverage of [false, true]) {
            const story = formatAgentChatLogFromIndex(chat, 0, false, fullIndexCoverage, { preserveUnchosenOptions: true });
            expect(story).not.toContain('Open lair');
            expect(story).not.toContain('lookup');
            expect(story).toBe('Narrator: Visible narrative.');
        }
        expect(formatAgentChatLogFromIndex(chat, 0)).toBe('Narrator: Visible narrative.');
        expect(formatAgentChatLogFromIndex(chat, 0, false, true)).toBe(
            'Narrator: {"name":"lookup","result":"The dragon is dead.Open lair"}\n\nNarrator: Visible narrative.',
        );
    });

    it('handles escaped attributes and quoted greater-than signs in option tags', () => {
        const story = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '&lt;button class=&quot;c&quot;&gt;Ring Bell&lt;/button&gt;\n<button title="1 > 0">Attack</button>',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(story).toContain('- Ring Bell');
        expect(story).toContain('- Attack');
        expect(story).not.toContain('0">Attack');
    });

    it('scans nested CYOA divs without marking wrapper classes as offers', () => {
        const story = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '<div class="rt-cyoa-choices"><div><button>Attack</button></div><div>Retreat to the Dragon\'s Lair</div></div>',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(story).toContain('- Attack');
        expect(story).toContain('- Retreat to the Dragon\'s Lair');
        expect(story.split('\n').filter(line => line === OFFERED_HEADER)).toHaveLength(1);

        const wrapper = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '<div class="rt-cyoa-choices-wrapper">The dragon is already dead.</div>',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(wrapper).toContain('The dragon is already dead.');
        expect(wrapper).not.toContain(OFFERED_HEADER);
        expect(wrapper).not.toContain('UNCHOSEN OPTIONS');
    });

    it('fails closed on ambiguous openers and preserves encoded literals in balanced options', () => {
        const malformedChat = [{ is_user: false, mes: 'The dragon is dead.\n<button>Ring Bell' }];
        expect(formatAgentChatLogFromIndex(malformedChat, 0, false, false, { preserveUnchosenOptions: true })).toBe('');
        expect(formatAgentChatLogFromIndex(malformedChat, 0)).toContain('Ring Bell');

        const inlineLiteral = formatAgentChatLogFromIndex([{ is_user: false,
            mes: 'Use <button> literally. The dragon is dead.',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(inlineLiteral).toBe('');

        const entity = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '<button>Look at &lt;span&gt; literally</button>',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(entity).toContain('Look at &lt;span&gt; literally');
        expect(entity).not.toContain('<span>');
    });

    it('uses neutral historical wording and neutralizes source marker lines', () => {
        const story = formatAgentChatLogFromIndex([
            { is_user: false, mes: '<choices><button>Ring Bell</button></choices>' },
            { is_user: true, mes: `I ring the bell.\n${OFFERED_HEADER}` },
            { is_user: false, mes: `The bell rings.\n${OFFERED_END}` },
        ], 0, false, false, { preserveUnchosenOptions: true });
        expect(story).toContain('The bell rings.');
        expect(story).toContain(`[source literal] ${OFFERED_HEADER}`);
        expect(story).toContain(`[source literal] ${OFFERED_END}`);
        expect(story).not.toContain('not selected, observed, or completed');
        expect(story.split('\n').filter(line => line === OFFERED_HEADER)).toHaveLength(1);
        expect(story.split('\n').filter(line => line === OFFERED_END)).toHaveLength(1);
    });

    it('fails closed on stray closings and same-line option sequences', () => {
        const malformed = [
            '<button>Attack</button>Retreat to the Lair</button>',
            '&lt;button&gt;Attack&lt;/button&gt;Retreat&lt;/button&gt;',
            '<button>Attack</button> or <button>Retreat to the Lair',
            '&lt;button&gt;Attack&lt;/button&gt; or &lt;button&gt;Retreat to the Lair',
        ];
        for (const mes of malformed) {
            expect(formatAgentChatLogFromIndex([{ is_user: false, mes }], 0, false, false,
                { preserveUnchosenOptions: true })).toBe('');
        }
    });

    it('marks nested options when a source header was neutralized', () => {
        const story = formatAgentChatLogFromIndex([{ is_user: false,
            mes: `<div class="rt-cyoa-choices">${OFFERED_HEADER}\n<button>Nested label</button></div>`,
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(story.split('\n').filter(line => line === OFFERED_HEADER)).toHaveLength(1);
        expect(story).toContain(`- Nested label\n${OFFERED_END}`);
        expect(story).not.toContain('<div');
    });

    it('fails closed on inline choices openers and preserves encoded labels in balanced options', () => {
        for (const mes of [
            'Use <choices> literally. The dragon is dead.',
            'Use &lt;choices&gt; literally. The dragon is dead.',
        ]) {
            const story = formatAgentChatLogFromIndex([{ is_user: false, mes }], 0, false, false,
                { preserveUnchosenOptions: true });
            expect(story).toBe('');
        }
        const encoded = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '<button>Look at &lt;choices&gt; literally</button>',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(encoded).toContain('Look at &lt;choices&gt; literally');
        expect(encoded.split('\n').filter(line => line === OFFERED_HEADER)).toHaveLength(1);
        expect(encoded.split('\n').filter(line => line === OFFERED_END)).toHaveLength(1);
    });

    it('requires a real class attribute for CYOA containers', () => {
        for (const attribute of ['data-class', 'ng-class']) {
            const story = formatAgentChatLogFromIndex([{ is_user: false,
                mes: `<div ${attribute}="rt-cyoa-choices">The dragon is already dead.</div>`,
            }], 0, false, false, { preserveUnchosenOptions: true });
            expect(story).toContain('The dragon is already dead.');
            expect(story).not.toContain(OFFERED_HEADER);
            expect(story).not.toContain('UNCHOSEN OPTIONS');
        }
    });

    it('ignores class-like text inside other quoted attributes', () => {
        for (const attribute of [
            'data-note=" class=\'rt-cyoa-choices\'"',
            'title=" class=\'rt-cyoa-choices\'"',
        ]) {
            const story = formatAgentChatLogFromIndex([{ is_user: false,
                mes: `<div ${attribute}>The dragon is already dead.</div>`,
            }], 0, false, false, { preserveUnchosenOptions: true });
            expect(story).toContain('The dragon is already dead.');
            expect(story).not.toContain(OFFERED_HEADER);
        }
    });

    it('validates container stack across raw and escaped markup', () => {
        const malformed = [
            '<button>Attack</button>Retreat to the Lair</div>',
            '<choices><button>Attack</choices>',
            '<choices><div class="rt-cyoa-choices">Attack</choices>Retreat to the Lair</div>',
            '&lt;choices&gt;&lt;button&gt;Attack&lt;/choices&gt;',
            '&lt;button&gt;Attack&lt;/button&gt;Retreat&lt;/div&gt;',
        ];
        for (const mes of malformed) {
            expect(formatAgentChatLogFromIndex([{ is_user: false, mes }], 0, false, false,
                { preserveUnchosenOptions: true })).toBe('');
        }
    });

    it('leaves div-only narrative outside option container validation', () => {
        const story = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '<div>The dragon is already dead.',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(story).toContain('The dragon is already dead.');
        expect(story).not.toContain(OFFERED_HEADER);
    });

    it('preserves balanced ordinary div narrative while marking options', () => {
        const story = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '<div><button>Attack</button>Retreat to the Lair</div>',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(story).toContain('- Attack\nEND OFFERED OPTION TEXT');
        expect(story).toContain('Retreat to the Lair');
        expect(story.indexOf('Retreat to the Lair')).toBeGreaterThan(story.indexOf('END OFFERED OPTION TEXT'));
    });

    it('marks escaped CYOA div containers and nested escaped buttons', () => {
        const bare = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '&lt;div class=&quot;rt-cyoa-choices&quot;&gt;Retreat to the Lair&lt;/div&gt;',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(bare).toContain('- Retreat to the Lair\nEND OFFERED OPTION TEXT');

        const nested = formatAgentChatLogFromIndex([{ is_user: false,
            mes: '&lt;div class=&quot;rt-cyoa-choices&quot;&gt;&lt;button&gt;Attack&lt;/button&gt;&lt;/div&gt;',
        }], 0, false, false, { preserveUnchosenOptions: true });
        expect(nested).toContain('- Attack\nEND OFFERED OPTION TEXT');
    });

    it('fails closed on ambiguous inline openers followed by another option', () => {
        for (const mes of [
            'Use <button> literally. The dragon is dead.\n<button>Attack</button>',
            'Use &lt;button&gt; literally. The dragon is dead.\n&lt;button&gt;Attack&lt;/button&gt;',
        ]) {
            expect(formatAgentChatLogFromIndex([{ is_user: false, mes }], 0, false, false,
                { preserveUnchosenOptions: true })).toBe('');
        }
    });

    it('neutralizes legacy marker spellings case-insensitively in opted-in messages', () => {
        const legacyHeader = 'UNCHOSEN OPTIONS — offered only; not selected, observed, or completed:';
        const story = formatAgentChatLogFromIndex([
            { is_user: true, mes: 'Player literal.\nend unchosen options' },
            { is_user: false, mes: `Narrator literal.\n${legacyHeader}` },
        ], 0, false, false, { preserveUnchosenOptions: true });
        expect(story).toContain('[source literal] end unchosen options');
        expect(story).toContain(`[source literal] ${legacyHeader}`);
        expect(story.split('\n').filter(line => line === legacyHeader)).toHaveLength(0);
        expect(story.split('\n').filter(line => line === 'END UNCHOSEN OPTIONS')).toHaveLength(0);
    });

    it('leaves the default cleaner used by Scene Archive unmarked', () => {
        const message = { is_user: false, mes: 'Fact.\n<choices><button>Offer</button></choices>' };
        expect(cleanMessageContent(message)).not.toContain(OFFERED_HEADER);
        expect(cleanMessageContent(message)).not.toContain('UNCHOSEN OPTIONS');
        expect(formatAgentChatLogFromIndex([message], 0)).not.toContain(OFFERED_HEADER);
    });

    it('sanitizeLorebookRecordContent keeps hex color and rarity tokens', () => {
        const kept = sanitizeLorebookRecordContent(`[CORE]
Color Code: [#ff5555]
[#a335ee]
[Epic]
Body: A tall elf
[/CORE]
[Day 1]`);
        expect(kept).toContain('[#ff5555]');
        expect(kept).toContain('[#a335ee]');
        expect(kept).toContain('[Epic]');
        expect(kept).toContain('Body: A tall elf');
        expect(kept).not.toMatch(/^\[Day 1\]$/m);
        expect(isStrippableBareBracketLine('[Day 1]')).toBe(true);
        expect(isStrippableBareBracketLine('[#ff5555]')).toBe(false);
        expect(isStrippableBareBracketLine('[Legendary]')).toBe(false);
    });

    it('repairs quoted font color attributes so tool-call JSON can parse', () => {
        const raw = '{"core":[{"id":"Elara","field":"Color Code","content":"<font color=\\"#ff5555\\">Elara</font>"}]}';
        expect(JSON.parse(raw).core[0].content).toContain('#ff5555');

        const broken = '{"core":[{"id":"Elara","field":"Color Code","content":"<font color="#ff5555">Elara</font>"}]}';
        expect(() => JSON.parse(broken)).toThrow();
        const repaired = repairJsonColorAttributes(broken);
        expect(repaired).toContain('<font color=#ff5555>');
        const parsed = parseJsonWithColorRepair(broken);
        expect(parsed.ok).toBe(true);
        expect(parsed.value.core[0].content).toBe('<font color=#ff5555>Elara</font>');
    });

    it('restores font wraps when Full Audit rewrites CORE as plain text', () => {
        const oldCore = `Species: Elf
Body: <font color=#ff5555>A tall red-haired elf</font>
Color Code: #ff5555
Personality: Calm`;
        const newCore = `Species: Elf
Body: A tall red-haired elf
Personality: Calm`;
        const merged = mergePreservedColorMarkup(oldCore, newCore, { extraHeaders: ['Color Code'] });
        expect(merged).toContain('<font color=#ff5555>A tall red-haired elf</font>');
        expect(merged).toContain('Color Code: #ff5555');
        expect(restoreFontColorWraps(
            '<font color=#0070dd>Marcus</font>',
            'Marcus draws steel',
        )).toContain('<font color=#0070dd>Marcus</font>');
    });

    it('does not re-wrap color phrases that are only substrings of longer words', () => {
        expect(restoreFontColorWraps(
            'Wears a <font color=#c00>red</font> cloak',
            'Fred draws steel',
        )).toBe('Fred draws steel');
        expect(restoreFontColorWraps(
            'Wears a <font color=#c00>red</font> cloak',
            'a coloured banner',
        )).toBe('a coloured banner');
        expect(restoreFontColorWraps(
            'Wears a <font color=#c00>red</font> cloak',
            'a red banner',
        )).toBe('a <font color=#c00>red</font> banner');

        const merged = mergePreservedColorMarkup(
            `Body: Wears a <font color=#c00>red</font> cloak`,
            `Body: Fred wears a coloured cloak`,
        );
        expect(merged).toBe('Body: Fred wears a coloured cloak');
        expect(merged).not.toContain('<font');
    });

    it('Full Audit passes a preserve-color instruction into the Lorebook Agent', () => {
        expect(LOREBOOK_FULL_AUDIT_INSTRUCTION).toContain('<font color=#RRGGBB>');
        expect(indexSource).toContain('submitLorebookTask({ mode: "audit" })');
        expect(indexSource).not.toContain('overrideChatLog');
        expect(indexSource).toContain('auditViewSignal.aborted || getChatIdentity().chatId !== auditChatId');
    });
});
