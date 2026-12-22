import { readFileSync, existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RT_PROMPTS } from '../constants.js';
import { buildManagedMainPrompt, resolvePromptSettings } from '../../../multihog/managed-main.js';
import { extractTopLevelSections, normalizeSectionOrder } from '../../../multihog/prompt-sections.js';
import { getMainPromptText, getManagedMainSlot, notifyManagedMainChanged,
    onManagedMainChanged, registerManagedMainResolver, registerManualMainResolver } from '../../../multihog/main-prompt-slot.js';

const raw = '<role>Referee for {{user}}.</role>\n<quests>Shipped quests.</quests>\n<end_of_output_footer>ALWAYS end with:\nDay [X], [HH:MM AM/PM]</end_of_output_footer>\n<CYOA_mode>Choose.</CYOA_mode>\n<constraints>Be consistent.</constraints>';

afterEach(() => {
    registerManagedMainResolver(() => null);
    registerManualMainResolver(() => '');
});

describe('derived managed Main', () => {
    it('keeps custom XP sections but omits stock award rules when XP is disabled', () => {
        const settings = { modules: { xp: false } };
        expect(buildManagedMainPrompt(RT_PROMPTS['sysprompt.txt'], settings)).not.toContain('<xp_system>');
        expect(buildManagedMainPrompt('<xp_system>Use milestones.{{xpAwardRules}}</xp_system>', settings).trim())
            .toContain('<xp_system>\nUse milestones.\n</xp_system>');
    });

    it.each(['sysprompt.txt', 'sysprompt_legacy.txt'])('uses the campaign XP award format in %s', file => {
        const template = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        for (const source of [template, RT_PROMPTS[file]]) {
            const prompt = distribution => buildManagedMainPrompt(source, { progressionSettings: { distribution } });
            const block = distribution => prompt(distribution).match(/<xp_system>([\s\S]*?)<\/xp_system>/)[1];
            const partyTag = '[XP:PARTY:150|Found the vault]';
            const namedTag = '[XP:Nimue Mortis:50|Picked the lock]';
            const shared = block('shared');
            expect(prompt()).toBe(prompt('shared'));
            expect(shared).toContain('Party XP is Shared.');
            const playerOnly = block('player-only');
            expect(playerOnly).toContain('Only {{user}} receives the award.');

            const split = block('split');
            expect(split).toContain('Party XP is Split.');
            expect(split).toContain('Price the total reward.');
            expect(split).toContain('square root of its size');
            for (const partyOnly of [shared, split, playerOnly]) {
                expect(partyOnly).toContain('Always use PARTY');
                expect(partyOnly.match(/\[XP:[^\]]+\]/g)).toEqual([partyTag]);
                expect(partyOnly).not.toMatch(/parenthetical|roster label|names collide/i);
            }
            for (const partyMode of [shared, split]) {
                expect(partyMode).toContain('even when {{user}} is alone or only one character made the check');
            }

            const individual = block('individual');
            expect(individual).toContain('Party XP is Individual.');
            expect(individual.match(/\[XP:[^\]]+\]/g)).toEqual([namedTag]);
            expect(individual).toContain('Emit one tag per character who earned XP.');
            expect(individual).toContain('omit the class parenthetical when the bare name is unique');
            expect(individual).toContain('If names collide, use the full roster label');

            for (const xp of [shared, split, individual, playerOnly]) {
                expect(xp).toContain('Use a positive integer and a reason.');
                expect(xp).toContain('Use cumulative XP from the tracker for the footer.');
                expect(xp).toContain('Omit XP tags for roster changes alone');
                expect(xp).not.toContain('{{xpAwardRules}}');
            }
        }
    });

    it('fills sparse defaults without persisting or mutating them', () => {
        const values = { syspromptModules: { quests: false }, syspromptSectionOrder: ['base:constraints'] };
        const before = structuredClone(values);
        const content = buildManagedMainPrompt(raw, values);
        expect(content).toContain('<role>');
        expect(content).not.toContain('<quests>');
        expect(content).not.toContain('<CYOA_mode>');
        expect(values).toEqual(before);
        expect(resolvePromptSettings(values).syspromptModules.end_of_output_footer).not.toBe(false);
    });

    it('keeps enabled custom sections in Control Room order and respects unlocked overrides', () => {
        const content = buildManagedMainPrompt(raw, {
            syspromptSectionOrder: ['base:role', 'lib:custom', 'base:quests', 'base:constraints'],
            setup: { syspromptSnippetStates: { custom: true, override: true } },
            syspromptSnippetDatabase: [
                { id: 'custom', tag: 'test', enabled: true, content: '<test>User rules.</test>' },
                { id: 'off', tag: 'off', enabled: false, content: '<off>Never send.</off>' },
                { id: 'override', origin: 'unlocked_base', baseTag: 'quests', enabled: true, content: '<quests>My rules.</quests>' },
            ],
        });
        expect(content.indexOf('<test>')).toBeGreaterThan(content.indexOf('<role>'));
        expect(content.indexOf('<test>')).toBeLessThan(content.indexOf('<quests>'));
        expect(content).toContain('<quests>My rules.</quests>');
        expect(content).not.toContain('Shipped quests');
        expect(content).not.toContain('Never send');
    });

    it('keeps chat-bound overrides in their built-in slot across campaigns', () => {
        const values = {
            syspromptSectionOrder: ['base:role', 'lib:role-override'],
            syspromptSnippetDatabase: [{
                id: 'role-override', tag: 'role', origin: 'unlocked_base', baseTag: 'role', scope: 'chat',
                content: '<role>Custom referee.</role>',
            }],
        };
        const sections = extractTopLevelSections(raw);
        for (const [states, expectedRole] of [
            [{}, 'Referee for {{user}}.'],
            [{ 'role-override': true }, 'Custom referee.'],
            [{ 'role-override': false }, null],
        ]) {
            const campaign = { ...values, setup: { version: 4, syspromptSnippetStates: states } };
            const order = normalizeSectionOrder(resolvePromptSettings(campaign), sections);
            expect(order.filter(key => key.includes('role'))).toEqual(['base:role']);
            const prompt = buildManagedMainPrompt(raw, campaign);
            expect(Array.from(prompt.matchAll(/<role>\s*([^<]+?)\s*<\/role>/g), match => match[1]))
                .toEqual(expectedRole ? [expectedRole] : []);
        }
    });

    it('hydrates only the selected campaign activation record from shared catalogs', () => {
        const common = {
            syspromptSnippetDatabase: [{ id: 'local', tag: 'test', scope: 'chat', enabled: true, content: '<test>Campaign-only.</test>' }],
        };
        const selected = buildManagedMainPrompt(raw, { ...common, setup: { version: 4, syspromptSnippetStates: { local: true } } });
        expect(selected).toContain('Campaign-only');
        expect(buildManagedMainPrompt(raw, { ...common, setup: { version: 4, syspromptSnippetStates: {} } })).not.toContain('Campaign-only');
        // Retained obsolete payload fields cannot re-enable cross-campaign activation.
        expect(buildManagedMainPrompt(raw, { ...common, chatSetupLinkEnabled: false,
            customSyspromptLibrary: [{ id: 'local', enabled: true, content: '<test>Leaked projection.</test>' }],
            setup: { version: 4, syspromptSnippetStates: {} } })).not.toContain('Leaked projection');
        expect(buildManagedMainPrompt(raw, { ...common, chatSetupLinkEnabled: false,
            setup: { version: 4, syspromptSnippetStates: { local: true } } })).toContain('Campaign-only');
    });

    it('keeps the rest of Main when Multihog is paused or benching is disabled', () => {
        const content = buildManagedMainPrompt(raw, { enabled: true });
        expect(buildManagedMainPrompt(raw, { enabled: true, paused: true })).toBe(content);
        const disabled = buildManagedMainPrompt(raw, { enabled: false });
        expect(disabled).toContain('<role>');
        expect(disabled).not.toContain('<bench_rules>');
    });

    it('preserves the footer and applies only configured date/time formatting', () => {
        expect(buildManagedMainPrompt(raw)).toContain('Day [X], [HH:MM AM/PM]');
        expect(buildManagedMainPrompt(raw, { use24hTime: true, useDdMmYyFormat: true }))
            .toContain('[DD MMM YYYY], [HH:MM] (24-hour clock, NO AM/PM)');
    });

    it('derives hybrid RNG from committed combat state without a prompt rewrite', () => {
        const template = '<rng_system>ROLL FORMAT: strict</rng_system>';
        const values = { rngEnabled: true, diceFunctionTool: true };
        expect(buildManagedMainPrompt(template, values)).toContain('call RollTheDice');
        expect(buildManagedMainPrompt(template, { ...values, currentMemo: '[COMBAT] ENEMIES: Ogre [/COMBAT]' }))
            .toContain('[RNG_QUEUE v7.0]');
        expect(buildManagedMainPrompt(template, { ...values, currentMemo: '[COMBAT] END_COMBAT [/COMBAT]' }))
            .toContain('call RollTheDice');
    });

    it.each([
        ['sysprompt_legacy.txt', false, '', false],
        ['sysprompt.txt', true, '', false],
        ['sysprompt.txt', true, '[COMBAT] ENEMIES: Ogre [/COMBAT]', false],
        ['sysprompt.txt', true, '[COMBAT] END_COMBAT [/COMBAT]', true],
        ['sysprompt.txt', true, '[COMBAT] ENEMIES: Ogre [/COMBAT]', true],
    ])('includes the DC scale in %s (tools %s, combat %j, d100 %s)', (file, diceFunctionTool, currentMemo, diceD100Mode) => {
        const template = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        const content = buildManagedMainPrompt(template, { rngEnabled: true, diceFunctionTool, currentMemo, diceD100Mode });
        const rng = content.match(/<rng_system>([\s\S]*?)<\/rng_system>/)?.[1];
        expect(rng?.replace(/\r\n/g, '\n')).toContain([
            'DC SCALE: Trivial 8 | Easy 14 | Moderate 18 | Hard 23 | Severe 28 | Near-impossible 33+',
            'Set DC from the base task shifted by situational context (environment, leverage, NPC disposition/relationship)—fold circumstance into the DC (or skip the roll when context makes the outcome certain).',
        ].join('\n'));
    });

    it.each(['sysprompt.txt', 'sysprompt_legacy.txt'])('builds the shipped %s without a host runtime', file => {
        const template = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        const content = buildManagedMainPrompt(template);
        expect(content).toContain('<role>');
        expect(content).toContain('<end_of_output_footer>');
        expect(content).not.toContain('{{modulesText}}');
        expect(content).not.toContain('<CYOA_mode>');
    });

    it.each([
        ['sysprompt.txt', true, true, ''],
        ['sysprompt.txt', true, true, '[COMBAT]Ogre[/COMBAT]'],
        ['sysprompt_legacy.txt', false, true, ''],
        ['sysprompt_legacy.txt', false, false, ''],
    ])('keeps fixed tables and combat ownership consistent in %s (tools %s, RNG %s, memo %j)', (file, diceFunctionTool, rngEnabled, currentMemo) => {
        const template = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        const options = { rngEnabled, diceFunctionTool, currentMemo };
        const standard = buildManagedMainPrompt(template, options);
        const percentile = buildManagedMainPrompt(template, { ...options, diceD100Mode: true });
        expect(standard).toContain('16–19 Rare/notable | 20 Exceptional');
        expect(standard).toContain('≥10 = event occurs');
        expect(percentile).toContain('76–95 Rare/notable | 96–100 Exceptional');
        expect(percentile).toContain('≤55 = event occurs');
        expect(percentile).toContain('≤40 negative, 41–55 ambiguous, ≥56 favorable');
        expect(percentile).toContain('Roll ≤ chance = interrupted');
        expect(percentile).toContain('46+ success, <46 fail');
        if (rngEnabled && (!diceFunctionTool || currentMemo)) {
            expect(percentile).toContain('wrapping after 30');
            expect(percentile).not.toContain('d4=');
        }
        for (const prompt of [standard, percentile]) {
            expect(prompt).not.toMatch(/BASE NPC TIERS|LEVEL THRESHOLDS:|Tier ranges:|in one batch|into a single tool call/);
            expect(prompt).toContain('Boss Death Saves: Yes');
            expect(prompt).toContain('call join_party');
            expect(prompt).not.toContain('On joining: state');
        }
    });

    it('exposes a cached UI-only slot and returns manual Main in custom mode', () => {
        let content = 'Committed';
        let changes = 0;
        const remove = onManagedMainChanged(() => changes++);
        registerManualMainResolver(() => 'Manual Main');
        registerManagedMainResolver(() => ({ content, readOnly: true }));
        content = 'Pending';
        expect(getMainPromptText()).toBe('Committed');
        notifyManagedMainChanged();
        expect(getMainPromptText()).toBe('Pending');
        expect(changes).toBe(2);
        registerManagedMainResolver(() => null);
        expect(getManagedMainSlot()).toBeNull();
        expect(getMainPromptText()).toBe('Manual Main');
        remove();
    });

    it('removes first-party prompt textarea access and the settings-copy owner', () => {
        for (const file of ['index.js', 'game-systems.js']) {
            expect(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).not.toContain('main_prompt_quick_edit_textarea');
        }
        expect(existsSync(new URL('../src/state/main-prompt-owner.js', import.meta.url))).toBe(false);
        const manager = readFileSync(new URL('../../../PromptManager.js', import.meta.url), 'utf8');
        expect(manager).toContain('textarea.readOnly = Boolean(derived)');
        expect(manager).toContain("if (promptId === 'main' && getManagedMainSlot()) return;");
    });

    it('cannot fail an acknowledged save or resurrect native Main after a preview error', () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            registerManualMainResolver(() => 'Stale native prompt');
            expect(() => registerManagedMainResolver(() => { throw new Error('Malformed preview'); })).not.toThrow();
            expect(getManagedMainSlot()).toMatchObject({ content: '', readOnly: true, error: expect.any(String) });
            expect(getMainPromptText()).toBe('');
            expect(log).toHaveBeenCalledOnce();
        } finally { log.mockRestore(); }
    });
});
