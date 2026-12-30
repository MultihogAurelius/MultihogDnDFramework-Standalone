import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
vi.mock('../state-manager.js', () => ({ getSettings: () => { throw new Error('Pure processing must not consult ambient settings.'); } }));
import { mergeTrackerMemo, deduplicateMemo, memoForTrackerContext, memoForGmContext, serializeQuestsToText, writeQuestsToMemo,
    reconcileTrackerMemo, parseInWorldTime } from '../memo-processor.js';
import { formatInWorldTime } from '../../../multihog/time-format.js';
import { composePromptContributions } from '../../../multihog/prompt-snapshot.js';

describe('explicit memo and time policies', () => {
    it('returns a detached combat archive without mutating caller state or sharing it with another campaign', () => {
        const archive = Object.freeze([Object.freeze({ name: 'Old foe', content: 'Old foe: 0/10 HP\nStatus: Dead' })]);
        const current = '[COMBAT]\nCOMBAT ROUND 2\n[/COMBAT]';
        const first = mergeTrackerMemo(current, '[COMBAT]\nCOMBAT ROUND 3\nBandit: 0/18 HP\nStatus: Defeated\n[/COMBAT]', { combatDefeatedUi: archive });
        expect(first.combatDefeatedUi.map(row => row.name)).toEqual(['Old foe', 'Bandit']); expect(first.combatDefeatedUi).not.toBe(archive);
        expect(archive.map(row => row.name)).toEqual(['Old foe']);
        const other = mergeTrackerMemo(current, '[TIME]\nDay 2, 08:00\n[/TIME]'); expect(other.combatDefeatedUi).toEqual([]);
        expect(deduplicateMemo('[TIME]Old[/TIME]\n[TIME]New[/TIME]')).not.toContain('Old');
    });
    it('keeps the exact no-change sentinel quiet but warns for other untagged output', () => {
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const memo = '[TIME]\nCurrent Time: 08:00 AM, Day 1\n[/TIME]';
            expect(mergeTrackerMemo(memo, 'NO_CHANGES_DETECTED').memo).toBe(memo);
            expect(mergeTrackerMemo(memo, '  no_changes_detected\n').memo).toBe(memo);
            expect(warning).not.toHaveBeenCalled();
            expect(mergeTrackerMemo(memo, 'Untagged prose').memo).toBe(memo);
            expect(warning).toHaveBeenCalledTimes(1);
        } finally {
            warning.mockRestore();
        }
    });
    it('uses explicit party policy independently for every merge and outgoing context', () => {
        const memo = '[PARTY]\nAlice: 20/20 HP\nStatus: Healthy\n[/PARTY]';
        const output = '[TIME]\nDay 2, 08:00\n[/TIME]\n[BENCH] Alice - Rest';
        const disabled = mergeTrackerMemo(memo, output, { modules: { 'benched party': false } });
        expect(disabled.memo).not.toContain('[BENCHED PARTY]'); expect(disabled.memo).toContain('Alice: 20/20 HP');
        const enabled = mergeTrackerMemo(memo, output, { modules: { 'benched party': true } });
        expect(enabled.memo).toContain('[BENCHED PARTY]');
        for (const prepare of [memoForTrackerContext, memoForGmContext]) {
            expect(prepare(enabled.memo, { modules: { 'benched party': false } })).not.toContain('[BENCHED PARTY]');
            expect(prepare(enabled.memo, { modules: { 'benched party': true } })).toContain('[BENCHED PARTY]');
        }
    });
    it('keeps the first legacy custom block and replaces or clears every copy when updating it', () => {
        const memo = '[CUSTOM TAG 2]\nCurrent\n[/CUSTOM TAG 2]\n\n[TIME]Old[/TIME]\n\n[custom tag 2]Stale[/custom tag 2]';
        expect(deduplicateMemo(memo)).toBe('[CUSTOM TAG 2]\nCurrent\n[/CUSTOM TAG 2]\n\n[TIME]Old[/TIME]');
        expect(mergeTrackerMemo(memo, '[Custom Tag 2]New[/Custom Tag 2]').memo)
            .toBe('[Custom Tag 2]\nNew\n[/Custom Tag 2]\n\n[TIME]Old[/TIME]');
        expect(mergeTrackerMemo(memo, '[Custom Tag 2]CLEARED[/Custom Tag 2]').memo).toBe('[TIME]Old[/TIME]');
        expect(mergeTrackerMemo('[TIME]\nOld\n[/TIME]', '[TIME]Old[/TIME]').memo).toBe('[TIME]\nOld\n[/TIME]');
    });
    it('serializes quest mood only from the supplied memo time and policy', () => {
        const quest = { id: 'q', title: 'Delivery', status: 'active', giver_name: 'Sera', giver_location: 'Ward',
            accepted_time: '08:00 AM, Day 1', deadline_time: '08:00 AM, Day 3', frustration_coefficient: 1, objectives: [] };
        expect(serializeQuestsToText([quest])).not.toContain('MOOD:');
        expect(serializeQuestsToText([quest], { questsFrustration: true, currentTime: '08:00 AM, Day 2' })).toContain('MOOD: Very Pleased');
        const text = writeQuestsToMemo([quest], '[TIME]\n08:00 AM, Day 2\n[/TIME]', { questsFrustration: true });
        expect(text).toContain('MOOD: Very Pleased'); expect(reconcileTrackerMemo(text, [], { questsFrustration: true }).memo).toContain('MOOD: Very Pleased');
        expect(() => writeQuestsToMemo([quest])).toThrow('explicit quest source');
    });
    it('formats the same minute count using explicit independent campaign flags', () => {
        const minutes = 14 * 60 + 30;
        expect(formatInWorldTime(minutes)).toBe('Day 1, 02:30 PM');
        expect(formatInWorldTime(minutes, { use24hTime: true })).toBe('Day 1, 14:30');
        const date = parseInWorldTime('04/10/2026, 14:30');
        expect(formatInWorldTime(date, { use24hTime: true, useDdMmYyFormat: true })).toBe('04 Oct 2026, 14:30');
        expect(formatInWorldTime(-1, { use24hTime: true })).toBe('Never');
        expect(formatInWorldTime(-65, { allowDayZero: true })).toBe('Day 0, 10:55 PM');
        expect(formatInWorldTime(-1, { allowDayZero: true })).toBe('Day 0, 11:59 PM');
        expect(formatInWorldTime(-1440, { use24hTime: true, allowDayZero: true })).toBe('Day 0, 00:00');
        expect(formatInWorldTime(null, { allowDayZero: true })).toBe('Never');
    });
    it('keeps the pure merge and time paths independent and retires dormant native lore fallbacks', () => {
        const source = readFileSync(new URL('../memo-processor.js', import.meta.url), 'utf8');
        const merge = source.slice(source.indexOf('export function mergeTrackerMemo'), source.indexOf('export function writeQuestsToMemo'));
        expect(merge).not.toContain('getSettings');
        expect(source).not.toContain('getSettings');
        expect(source).not.toContain('state-manager.js');
        expect(source).not.toContain('applyQuestSyncAndStripMemo');
        for (const retired of ['buildLorebookContext', 'getLastUserAction', 'syncQuestsToMemo', 'syncQuestsFromMemo', 'world_names', 'updateWorldInfoList']) {
            expect(source).not.toContain(retired);
        }
        const time = readFileSync(new URL('../../../multihog/time-format.js', import.meta.url), 'utf8');
        expect(time).not.toContain('getSettings'); expect(time.match(/from '[^']+';/g)).toEqual(["from './calendar-date.js';"]);
    });
    it('hides selected tracker blocks from the narrator prompt without hiding them from the tracker', () => {
        const memo = '[INVENTORY]\nSecret key\n[/INVENTORY]\n\n[BENCHED PARTY]\nBram: 10/10 HP\nStatus: Resting\n[/BENCHED PARTY]\n\n[NEW_FIELD]\nHidden score: 42\n[/NEW_FIELD]\n\n[QUESTS]\nQUEST: Find the vault\n[/QUESTS]\n\n[TIME]\nDay 2, 08:00\n[/TIME]';
        const policy = { narratorHiddenModules: { INVENTORY: true, 'BENCHED PARTY': true, NEW_FIELD: true, QUESTS: true } };
        const gmMemo = memoForGmContext(memo, policy);
        expect(gmMemo).not.toContain('[INVENTORY]');
        expect(gmMemo).not.toContain('[BENCHED PARTY]');
        expect(gmMemo).not.toContain('[NEW_FIELD]');
        expect(gmMemo).not.toContain('Secret key');
        expect(gmMemo).toContain('[TIME]');
        const trackerMemo = memoForTrackerContext(memo, policy);
        expect(trackerMemo).toContain('[INVENTORY]');
        expect(trackerMemo).toContain('[BENCHED PARTY]');
        expect(trackerMemo).toContain('[NEW_FIELD]');
        const composed = composePromptContributions({
            components: {
                'campaign-config': { value: { enabled: true, narratorHiddenModules: { INVENTORY: true, QUESTS: true } } },
                tracker: { value: { currentMemo: memo } },
            },
        });
        expect(composed.contributions.some(item => item.kind === 'quests')).toBe(false);
        const memoContribution = composed.contributions.find(item => item.kind === 'memo')?.content || '';
        expect(memoContribution).not.toContain('Secret key');
        expect(memoContribution).toContain('[TIME]');
    });
});
