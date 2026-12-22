import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    DEFAULT_MODULES,
    MODULE_BOOK_CATEGORY,
    MODULE_DISPLAY_LABEL,
} from '../src/state/default-modules.js';
import { buildDefaultSettings } from '../src/state/defaults.js';
import {
    buildRouterCategoryMap,
    getEnabledRouterCategoryTags,
} from '../src/state/router-utils.js';
import { hydrateRuntimeView } from '../src/state/state-hydration.js';
import { upgradeLegacyLorebookAgentPrompt } from '../src/state/lorebook-prompt-templates.js';
import {
    prepareLoreDefinitionOperation,
    validateLoreDefinitionOperation,
} from '../../../multihog/lore-definition-contract.js';
import { groupLorebookManifest } from '../src/ui/panel/lorebook-display-groups.js';
import { composeLorebookAgentPrompt } from '../../../../../src/multihog/lorebook-agent-prompt.js';
import {
    validateLorebookEventMutation,
    violatesLoreSummaryPolicy,
} from '../../../../../src/multihog/lorebook-mutation-policy.js';
import { LorebookRepository } from '../../../../../src/lorebooks/repository.js';

const tempDirs = [];

afterEach(() => {
    while (tempDirs.length) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('SITUATION removal and Events & Threads (EVENT) upgrade', () => {
    it('removes SITUATION from stock module registries, defaults, and router maps', () => {
        const defaults = buildDefaultSettings();
        expect(DEFAULT_MODULES).not.toHaveProperty('situation');
        expect(MODULE_BOOK_CATEGORY).not.toHaveProperty('situation');
        expect(MODULE_DISPLAY_LABEL).not.toHaveProperty('situation');
        expect(defaults.routerModules).not.toHaveProperty('situation');
        expect(Object.values(DEFAULT_MODULES).map(m => m.tag)).not.toContain('SITUATION');
        expect(getEnabledRouterCategoryTags(defaults)).not.toContain('SITUATION');
        expect(buildRouterCategoryMap(defaults)).not.toHaveProperty('SITUATION');
        expect(buildRouterCategoryMap(defaults).EVENT).toBe('Events');
    });

    it('strips retired routerModules.situation on hydration, definition writes, and router tag lookup', () => {
        const legacySettings = {
            routerModules: {
                npc: { enabled: true, tag: 'NPC' },
                event: { enabled: true, tag: 'EVENT' },
                situation: { enabled: true, tag: 'SITUATION', format: 'Name | Details | Keywords', instruction: 'Legacy' },
            },
        };
        expect(getEnabledRouterCategoryTags(legacySettings)).toEqual(['NPC', 'EVENT']);

        const hydrated = hydrateRuntimeView(structuredClone(legacySettings));
        expect(hydrated.routerModules).not.toHaveProperty('situation');

        expect(() => validateLoreDefinitionOperation({
            type: 'stock-set', id: 'situation', field: 'enabled', value: true,
        })).toThrow();
        const prepared = prepareLoreDefinitionOperation(legacySettings, {
            type: 'stock-set', id: 'event', field: 'enabled', value: false,
        });
        expect(prepared.value).not.toHaveProperty('situation');
    });

    it('rebrands EVENT as Events & Threads (EVENT) in prompts while preserving the EVENT wire tag and upgrading legacy prompts', () => {
        const defaults = buildDefaultSettings();
        expect(defaults.routerSystemPromptTemplate).not.toContain('SITUATION');
        expect(defaults.routerAgentSharedContextTemplate).not.toContain('SITUATION');
        expect(defaults.routerModularPromptTemplate).not.toContain('SITUATION');

        const legacyPrompt = 'Use timestamps only for time-sensitive chronicles. WI, SITUATION and EVENT summaries never use timestamp prefixes.\nEVENT, WI and SITUATION use standalone summaries in content.';
        const upgraded = upgradeLegacyLorebookAgentPrompt(legacyPrompt);
        expect(upgraded).not.toContain('SITUATION');
        expect(upgraded).toContain('Events & Threads (EVENT)');

        const { system } = composeLorebookAgentPrompt({
            settings: {
                ...defaults,
                routerModules: {
                    ...defaults.routerModules,
                    situation: { enabled: true, tag: 'SITUATION', instruction: 'Stale situation prompt.' },
                },
            },
            manual: false,
            categories: ['QUEST', 'WI', 'EVENT'],
            npcBook: 'Campaign_NPCs',
            locationBook: 'Campaign_Locations',
        });

        expect(system).not.toContain('SITUATION');
        expect(system).toContain('Events & Threads (EVENT)');
        expect(system).toContain('## AVAILABLE RECORD CATEGORIES\nQUEST, WI, EVENT');
        expect(system).toContain('## EVENTS & THREADS RULES (EVENT)');
        expect(system).toContain('unfolding mysteries');
        expect(system).toContain('Boundary vs. Quests (QUEST)');
        expect(system).toContain('full in-world date and clock time');
        expect(system).not.toContain('concise date prefixes');
        expect(system).not.toContain('[Day 2] Raiders');
        expect(system).toContain('Day N');
        expect(system).toContain('commit.update');
        expect(system).toContain('material escalation, turning point, reveal, or resolution');
        expect(system).toContain('routine turn-by-turn');
    });

    it('upgrades saved date-only examples before applying calendar and clock preferences', () => {
        const { system } = composeLorebookAgentPrompt({
            settings: {
                useDdMmYyFormat: true,
                use24hTime: true,
                routerSystemPromptTemplate: 'Use timestamps (NPC, LOC, FAC, QUEST), concise date prefixes ([Day N] or [Day N]) for Events & Threads (EVENT) entries. [Day 2] Raiders storm the workshop.',
                routerAgentSharedContextTemplate: '[05 Jun 2002] <initial consequential occurrence or unfolding thread>',
            },
            categories: ['EVENT'],
        });
        expect(system).not.toContain('concise date prefixes');
        expect(system).toContain('[02 Jan 2026, 10:42] Raiders');
        expect(system).toContain('[02 Jan 2026, 10:42] <initial');
    });

    it('validator allows timestamped EVENT creates and appends while blocking duplicates and WI timestamps', () => {
        // WI still requires undated summaries and rejects appends.
        expect(violatesLoreSummaryPolicy('update', { content: '[05 Jun 2002] Still blocked.' }, 'WI')).toBe(true);
        expect(violatesLoreSummaryPolicy('record', { content: '[05 Jun 2002] Dated WI.' }, 'WI')).toBe(true);

        // EVENT bypasses the WI undated-summary policy.
        expect(violatesLoreSummaryPolicy('record', { label: 'Muskingum River Flood', content: '[05 Jun 2002] River crests.' }, 'EVENT')).toBe(false);
        expect(violatesLoreSummaryPolicy('update', { content: '[07 Jun 2002] Floodwaters recede.' }, 'EVENT')).toBe(false);

        // Create dated EVENT entry
        expect(validateLorebookEventMutation('record', {
            label: 'Muskingum River Flood',
            content: '[05 Jun 2002, 14:00] River crests at 11 ft, flooding Mingo Lane.',
        })).toBe('[05 Jun 2002, 14:00] River crests at 11 ft, flooding Mingo Lane.');

        // Append subsequent dated escalation/resolution line
        expect(validateLorebookEventMutation(
            'update',
            { content: '[07 Jun 2002, 10:42 AM] Floodwaters recede and county crews reopen the road.' },
            '[05 Jun 2002, 14:00] River crests at 11 ft, flooding Mingo Lane.',
        )).toBe('[07 Jun 2002, 10:42 AM] Floodwaters recede and county crews reopen the road.');

        // Multi-day incidents still need a timestamp
        expect(validateLorebookEventMutation('record', {
            label: 'Three-Day Blackout',
            content: '[05 Jun 2002, 14:00] Substation failure leaves the east ward without power.',
        })).toContain('[05 Jun 2002, 14:00]');
        expect(validateLorebookEventMutation('record', {
            label: 'Bridge Quarantine',
            content: '[Day 2, 10:42 AM] Watch seals the south span until inspection finishes.',
        })).toContain('[Day 2, 10:42 AM]');

        // Anti-bloat / sanity guards
        expect(() => validateLorebookEventMutation('record', { label: '', content: '[05 Jun 2002, 14:00] Missing title.' })).toThrow();
        expect(() => validateLorebookEventMutation('update', { content: '   ' }, '[05 Jun 2002, 14:00] Existing.')).toThrow();
        expect(() => validateLorebookEventMutation('record', {
            label: 'Loop',
            content: '[05 Jun 2002, 14:00] Same beat.\n[05 Jun 2002, 14:00]  Same beat.',
        })).toThrow();
        expect(() => validateLorebookEventMutation(
            'update',
            { content: '[05 Jun 2002, 14:00] River crests at 11 ft.' },
            '[05 Jun 2002, 14:00] River crests at 11 ft.',
        )).toThrow();
    });

    it.each(['record', 'update', 'rewrite', 'consolidate'])('rejects missing or invalid EVENT times on %s', action => {
        for (const content of [
            '[Day 1] Tremors detected.',
            '[05 Jun 2002] River crests.',
            '[Days 2-4] Quarantine.',
            '[Day 1, 25:62] Invalid.',
            '[Day 1, 11:10 AM] Tremors.\n[Day 1] A rupture.',
            '[Day 1, 11:10 AM] Tremors. [Day 1] A rupture.',
        ]) {
            expect(() => validateLorebookEventMutation(action, { label: 'Rupture', content })).toThrow(/clock time/);
        }
    });

    it('accepts new timestamped lines alongside legacy history', () => {
        const content = '[Day 1, 11:15 AM] Focus found.\n[Day 1, 11:20 AM] Animals fled.';
        expect(validateLorebookEventMutation('update', { content }, '[Day 1] Tremors.')).toBe(content);
    });

    it('loads legacy SQLite SITUATION entries cleanly without throwing and displays Events under Events & Threads', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-situation-'));
        tempDirs.push(root);
        const lore = new LorebookRepository(root);
        try {
            lore.replaceBook('Campaign_Situations', {
                entries: {
                    0: {
                        uid: 0,
                        comment: 'Vann Street Vault Signal',
                        key: ['Vann Street', 'vault signal'],
                        content: 'An intermittent signal pulses beneath Vann Street.',
                        extensions: { rpgCategory: 'SITUATION' },
                    },
                },
            }, { scopeId: 'camp-1' });
            lore.replaceBook('Campaign_Events', {
                entries: {
                    0: {
                        uid: 0,
                        comment: 'Muskingum River Flood',
                        key: ['Muskingum River Flood', 'Mingo Lane'],
                        content: '[05 Jun 2002] River crests at 11 ft, flooding Mingo Lane.',
                        extensions: { rpgCategory: 'EVENT' },
                    },
                },
            }, { scopeId: 'camp-1' });

            const catalog = lore.catalog({ scopeId: 'camp-1' });
            expect(catalog.map(row => row.category).sort()).toEqual(['EVENT', 'SITUATION']);
            const entries = lore.readEntries(catalog.map(row => row.id));
            expect(entries).toHaveLength(2);
            expect(entries.find(row => row.category === 'SITUATION')?.entry.content).toContain('intermittent signal');
            expect(entries.find(row => row.category === 'EVENT')?.category).toBe('EVENT');

            const groups = groupLorebookManifest(catalog, { prefix: 'Campaign' });
            expect(groups.find(group => group.key === 'legacy:Situations')).toMatchObject({
                displayName: 'Situations (Legacy)',
                legacy: true,
            });
            expect(groups.find(group => group.key === 'stock:Events')).toMatchObject({
                displayName: 'Events & Threads',
            });
        } finally {
            lore.close();
        }
    });
});
