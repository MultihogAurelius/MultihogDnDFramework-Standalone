import { describe, expect, test } from '@jest/globals';
import { buildDefaultSettings } from '../public/scripts/extensions/multihog/src/state/defaults.js';
import { composeLorebookAgentPrompt } from '../src/multihog/lorebook-agent-prompt.js';
import { LOCATION_OVERVIEW_REVIEW } from '../public/scripts/multihog/location-overview-prompt.js';

function compose(overrides = {}, manual = false) {
    return composeLorebookAgentPrompt({ settings: Object.assign(buildDefaultSettings(), overrides), manual,
        categories: ['NPC', 'LOC', 'TEST'], npcBook: 'Human-readable People', locationBook: 'Places $& {{literal}}' });
}

describe('committed Lorebook Agent prompt composer', () => {
    test('only advertises permanent location edits when the operation is available', () => {
        const settings = buildDefaultSettings();
        expect(compose().system).not.toContain(LOCATION_OVERVIEW_REVIEW);
        expect(composeLorebookAgentPrompt({ settings, categories: ['LOC'], locationFields: true }).system)
            .toContain(LOCATION_OVERVIEW_REVIEW);
    });
    test('treats offered options as non-evidence for lore, events, and quests', () => {
        const { system } = compose();
        expect(system).toContain('cannot alone justify ADD_ASSET, KNOWN, observed:true, or a thread');
        expect(system).toContain('Do not create or update lore, EVENT, or QUEST records from them alone.');
    });

    test('requires read_entry inspection before each permanent Overview edit', () => {
        const { system } = composeLorebookAgentPrompt({
            settings: buildDefaultSettings(), categories: ['LOC'], locationFields: true,
        });
        expect(system).toContain('Before using location_fields for an ID, call read_entry with that exact compact ID and read its current Overview.');
        expect(system).toContain('neighborhood does not inspect the Overview or authorize an edit.');
    });
    test('summary rules apply to WI, Events & Threads rules apply to EVENT, and SITUATION is excluded', () => {
        const settings = buildDefaultSettings();
        settings.routerSystemPromptTemplate = 'Append Day X to every chronicle.';
        const prompt = categories => composeLorebookAgentPrompt({ settings, categories }).system;
        const system = prompt(['WI', 'EVENT']);
        expect(system.indexOf('SUMMARY RULES')).toBeGreaterThan(system.indexOf('Append Day X'));
        expect(system).toContain('WI (Lore)');
        expect(system).toContain('never update/append');
        expect(system).toContain('EVENTS & THREADS RULES (EVENT)');
        expect(system).toContain('Events & Threads (EVENT)');
        expect(system).toContain('commit.update');
        expect(system).not.toContain('SITUATION');
        expect(prompt(['EVENT'])).not.toContain('SUMMARY RULES');
        expect(prompt(['EVENT'])).toContain('EVENTS & THREADS RULES (EVENT)');
        expect(prompt(['NPC'])).not.toContain('SUMMARY RULES');
        expect(prompt(['NPC'])).not.toContain('EVENTS & THREADS RULES');
    });

    test('factory NPC instructions follow each committed campaign without overwriting custom instruction text', () => {
        const a = compose({ npcMajorWords: 300, npcMinorWords: 100, npcRelationshipBars: true, npcRelationshipMax: 250 });
        const b = compose({ npcMajorWords: 200, npcMinorWords: 80, npcRelationshipBars: false, npcRelationshipMax: 50 });
        expect(a.system).toContain('total exactly 300 words'); expect(b.system).toContain('total exactly 200 words');
        expect(a.system).not.toContain('total exactly 225 words');
        const defaults = buildDefaultSettings(); defaults.routerModules.npc.instruction = 'Literal custom NPC instructions {{user}}.';
        const custom = compose({ ...defaults, npcMajorWords: 450 });
        expect(custom.system).toContain('Literal custom NPC instructions {{user}}.');
        expect(custom.system).not.toContain('total exactly 450 words');
    });
    test('includes shared policy, enabled field instructions and authoritative compact-ID contract', () => {
        const result = compose({ routerMaxActivations: 7, npcRelationshipBars: true,
            routerCustomTags: [{ tag: 'TEST', enabled: true, instruction: 'Preserve custom facts.' },
                { tag: 'HIDDEN', enabled: false, instruction: 'Disabled instruction.' }] });
        expect(result.system).toContain('Maximum Active Entities: **7**');
        expect(result.system).toContain('## NPC CORE UPDATES');
        expect(result.system).toContain('## DO NOT RE-RECORD EXISTING ENTITIES');
        expect(result.system).toContain('## NPC RELATIONSHIPS');
        expect(result.system).toContain('AUTOMATIC PASS RESTRICTION');
        expect(result.system).toContain('TEST: Preserve custom facts.');
        expect(result.system).not.toContain('Disabled instruction.');
        expect(result.system).toContain('"$record:0"');
        expect(result.system).toContain('exactly "PC"');
        expect(result.system).toContain('Places $& {{literal}}');
        expect(result.system).toContain('" :: "');
        expect(result.mechanicalContext).toBe('');
    });

    test('expands only runtime slots and never consumes custom macros or literal replacement syntax', () => {
        const settings = { routerCampaignPrefix: 'Root $& $1', routerSystemPromptTemplate: 'Base {{campaignRoot}} {{char}} {{user}} {{custom}}',
            routerAgentSharedContextTemplate: 'Shared {{campaignNpcBook}} {{autoPassRestriction}}',
            routerManualPassRestrictionTemplate: 'Manual {{eligibleCoreFields}} $&',
            npcCoreSections: [{ name: 'Oath', enabled: true }] };
        const before = structuredClone(settings);
        const result = compose(settings, true);
        expect(result.system).toContain('Base Root $& $1 {{char}} {{user}} {{custom}}');
        expect(result.system).toContain('Shared Human-readable People Manual');
        expect(result.system).toContain('$&');
        expect(settings).toEqual(before);
    });

    test('supplies canonical combat and party blocks only when committed mechanical state exists', () => {
        const result = compose({ currentMemo: '[COMBAT]\nSera: 12/12 HP\n[/COMBAT]\n[PARTY]\nSera: level 2\n[/PARTY]' });
        expect(result.system).toContain('## COMBAT PROFILE (mechanical stats provided this turn)');
        expect(result.system).toContain('`record.fields["Combat Profile"]`');
        expect(result.mechanicalContext).toContain('## ACTIVE COMBAT STATE\n[COMBAT]');
        expect(result.mechanicalContext).toContain('Sera: 12/12 HP');
        expect(result.mechanicalContext).toContain('## PARTY MECHANICAL STATE');
        expect(compose().system).not.toContain('## COMBAT PROFILE (mechanical stats provided this turn)');
    });

    test('directs new records to structured fields, including older saved prompt examples', () => {
        const result = compose({ routerSystemPromptTemplate: 'Example {"content": "[CORE]\\nSpecies: …\\n[/CORE]"}' });
        expect(result.system).toContain('Example {"fields": {"Species": "Human"}}');
        expect(result.system).toContain('For new NPC records, use the exact field names below as keys in record.fields');
        expect(result.system).toContain('For a new location, put a short permanent description');
        expect(result.system).not.toContain('The Description field inside the [[ ]] tags MUST start directly');
        expect(result.system).not.toContain('New records may contain one complete CORE block');
    });

    test('manual policy and relationship fragments remain editable, disabled bars add no relationship guidance', () => {
        const result = compose({ routerManualPassRestrictionTemplate: 'Custom manual policy {{eligibleCoreFields}}',
            routerExistingNpcNudgeTemplate: 'Custom chronicle policy.', npcRelationshipBars: false }, true);
        expect(result.system).toContain('Custom manual policy');
        expect(result.system).toContain('Custom chronicle policy.');
        expect(result.system).not.toContain('## NPC RELATIONSHIPS');
        expect(result.system).not.toContain('AUTOMATIC PASS RESTRICTION');
    });

    test('reflects per-section Mutable toggles in auto-pass restriction and tool contract', () => {
        const result = compose({
            npcCoreSections: [
                { id: 'sec_body', name: 'Body', description: 'Base body.', updatePrompt: 'Locked body update rule.', mutable: false },
                { id: 'sec_equipment', name: 'Worn Equipment', description: 'Base gear.', updatePrompt: 'Copy worn gear changes.', mutable: true },
                { id: 'sec_rep', name: 'Reputation', description: 'Base rep.', updatePrompt: 'Update when renown shifts.', mutable: true },
            ],
            pcCoreSections: [
                { id: 'sec_body', name: 'Body', description: 'Base PC body.', updatePrompt: 'Only lasting PC changes.', mutable: true },
                { id: 'sec_equipment', name: 'Worn Equipment', description: 'Base PC gear.', updatePrompt: 'Locked PC gear rule.', mutable: false },
                { id: 'sec_title', name: 'Title', description: 'Base title.', updatePrompt: 'Update when granted a new title.', mutable: true },
            ],
        }, false);
        expect(result.system).toContain('Eligible UPDATE_CORE / commit.core fields: Reputation.');
        expect(result.system).toContain('Mutable fields this pass — NPC: Worn Equipment (equipment), Reputation (core). PC: Body (appearance), Title (core).');
        expect(result.system).toContain('also accepts commit.core for mutable PC fields: Title.');
        expect(result.system).toContain('- NPC Worn Equipment (equipment): Copy worn gear changes.');
        expect(result.system).toContain('- NPC Reputation (core): Update when renown shifts.');
        expect(result.system).toContain('- PC Body (appearance): Only lasting PC changes.');
        expect(result.system).toContain('- PC Title (core): Update when granted a new title.');
        expect(result.system).not.toContain('Locked body update rule.');
        expect(result.system).not.toContain('Locked PC gear rule.');
    });
});
