import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';

import {
    compareClockTimes,
    extractFooterClockTime,
    extractMemoClockTime,
    formatExpiringBlock,
    parseStrictClockTime,
    planStatusDurations,
    reconcileStatusDurations,
    splitStatusEffects,
} from '../src/multihog/tracker-status-duration.js';
import { extractTrackerPatches, mergeTrackerPatchResponse } from '../src/multihog/tracker-stat-diff.js';
import { buildModulesInstructionText } from '../public/scripts/multihog/module-prompt.js';
import { DEFAULT_STOCK_PROMPTS } from '../public/scripts/extensions/multihog/constants.js';
import { mergeTrackerMemo } from '../public/scripts/extensions/multihog/memo-processor.js';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { executeNarratorJob } from '../src/multihog/narrator-executor.js';
import { executeStateTrackerJob } from '../src/multihog/state-tracker-executor.js';
import { MULTIHOG_COMPONENTS } from '../public/scripts/multihog/schema-registry.js';

const baseMemo = [
    '[TIME]',
    'Last Rest: 08:00 AM, Day 1',
    'Current Time: 04:20 PM, Day 1',
    '[/TIME]',
    '[CHARACTER]',
    'Ignis (Wizard): 24/24 HP',
    'Combat: Initiative +2 | Total AC: 15 | Speed 30 ft',
    'Status: (+) Mage Armor (+3 AC, 8h 0m)',
    '[/CHARACTER]',
].join('\n');

describe('clock parsing and footer extraction', () => {
    test('parses 12h/24h Day N and calendar dates strictly', () => {
        expect(parseStrictClockTime('04:20 PM, Day 1')).toEqual({
            raw: '04:20 PM, Day 1', minutes: 16 * 60 + 20, kind: 'day',
        });
        expect(parseStrictClockTime('00:05, Day 2')).toEqual({
            raw: '00:05, Day 2', minutes: 1445, kind: 'day',
        });
        expect(parseStrictClockTime('12:20 AM, Day 2').minutes).toBe(1460);
        expect(parseStrictClockTime('10:00 PM, 01 Jan 2026').kind).toBe('calendar');
        expect(parseStrictClockTime('22:00, 01 Jan 2026').minutes).toBe(parseStrictClockTime('10:00 PM, 01 Jan 2026').minutes);
    });

    test('rejects ambiguous, missing-day, invalid, and mismatched clocks', () => {
        expect(parseStrictClockTime('04:20 PM')).toBeNull();
        expect(parseStrictClockTime('Day 2')).toBeNull();
        expect(parseStrictClockTime('25:00, Day 1')).toBeNull();
        expect(parseStrictClockTime('13:00 PM, Day 1')).toBeNull();
        expect(parseStrictClockTime('04:20 PM, Day 1, 01 Jan 2026')).toBeNull();

        const day1 = parseStrictClockTime('04:20 PM, Day 1');
        const cal1 = parseStrictClockTime('04:22 PM, 01 Jan 2026');
        expect(compareClockTimes(day1, cal1)).toEqual({ ok: false, reason: 'clock-format-mismatch' });
        expect(compareClockTimes(day1, parseStrictClockTime('04:19 PM, Day 1')).ok).toBe(false);
        expect(compareClockTimes(day1, parseStrictClockTime('04:20 PM, Day 1'))).toEqual({ ok: true, elapsedMinutes: 0 });
    });

    test('extracts only the final non-quoted narrator footer timestamp', () => {
        const message = [
            'Old quote: *Level 1 | 01:00 PM, Day 1*',
            '> *Level 1 | 02:00 PM, Day 1*',
            '```',
            '*Level 1 | 03:00 PM, Day 1*',
            '```',
            '<choices>Wait</choices>',
            '*(Status: 24/24 HP) | (XP: 0/300) | (Location: Inn)*',
            '*Level 1 | 04:22 PM, Day 1*',
        ].join('\n');
        const extracted = extractFooterClockTime(message);
        expect(extracted.status).toBe('ok');
        expect(extracted.time.raw).toBe('04:22 PM, Day 1');

        const ambiguous = [
            '*Level 1 | 04:22 PM, Day 1*',
            '*Level 1 | 04:25 PM, Day 1*',
        ].join('\n');
        expect(extractFooterClockTime(ambiguous).status).toBe('ambiguous');
        expect(extractFooterClockTime('The letter says meet at 17:00, Day 4.').status).toBe('missing');
        expect(extractFooterClockTime('Just narrative with no footer.').status).toBe('missing');
    });

    test('extracts prior [TIME] clock ignoring Last Rest', () => {
        const result = extractMemoClockTime(baseMemo);
        expect(result.status).toBe('ok');
        expect(result.time.raw).toBe('04:20 PM, Day 1');
    });
});

describe('status duration planner and reconciliation', () => {
    test('splits status effects only at top-level commas outside balanced parentheses', () => {
        const items = splitStatusEffects(' (+) Mage Armor (+3 AC, 7h 58m), (-) Poisoned (Disadvantage (attacks, saves), 30m)');
        expect(items.map(item => item.text)).toEqual([
            '(+) Mage Armor (+3 AC, 7h 58m)',
            '(-) Poisoned (Disadvantage (attacks, saves), 30m)',
        ]);
        expect(splitStatusEffects('(+) Unbalanced (+3 AC, 1h')).toBeNull();
    });

    test('decrements surviving timers cleanly across 2m, 0m, midnight, CRLF, and multiple owners', () => {
        const crlf = baseMemo.replaceAll('\n', '\r\n');
        const twoMin = planStatusDurations(crlf, 2);
        expect(twoMin.expiring).toEqual([]);
        expect(twoMin.surviving).toHaveLength(1);
        const applied = reconcileStatusDurations(crlf, twoMin);
        expect(applied.memo).toBe(crlf.replace('8h 0m', '7h 58m'));
        expect(applied.memo).toContain('Total AC: 15');

        const zeroMin = planStatusDurations(baseMemo, 0);
        expect(reconcileStatusDurations(baseMemo, zeroMin).memo).toBe(baseMemo);

        const multiOwner = [
            '[CHARACTER]',
            'Ignis: 20/20 HP',
            'Status: (+) Mage Armor (+3 AC, 2h)',
            '[/CHARACTER]',
            '[PARTY]',
            '- Lyra (Bard): 18/18 HP',
            'Status: (+) Mage Armor (+3 AC, 30m), (-) Poisoned (10m)',
            '[/PARTY]',
            '[BENCHED PARTY]',
            '- Sela (Druid): 10/10 HP',
            'Status: (+) Barkskin (10m)',
            '[/BENCHED PARTY]',
        ].join('\n');
        const plan = planStatusDurations(multiOwner, 30);
        expect(plan.surviving.map(e => `${e.scope}:${e.entity}:${e.nextDurationText}`)).toEqual(['PLAYER:Ignis:1h 30m']);
        expect(plan.expiring.map(e => `${e.scope}:${e.entity}:${e.identity}`)).toEqual([
            'PARTY:Lyra:Mage Armor',
            'PARTY:Lyra:Poisoned',
        ]);
    });

    test('does not double-decrement a refreshed effect and skips malformed/duplicate timers', () => {
        const plan = planStatusDurations(baseMemo, 2);
        const refreshed = baseMemo.replace('8h 0m', '8h 0m'); // echoed unchanged -> needs 1 decrement
        expect(reconcileStatusDurations(refreshed, plan).memo).toContain('7h 58m');

        const reformatted = baseMemo.replace('8h 0m', '480m ');
        expect(reconcileStatusDurations(reformatted, plan).memo).toContain('7h 58m');
        expect(reconcileStatusDurations(reformatted, planStatusDurations(baseMemo, 480)).unresolved).toHaveLength(1);

        const replaced = baseMemo.replace('8h 0m', '7h 45m'); // different duration -> no second decrement
        expect(reconcileStatusDurations(replaced, plan).memo).toContain('7h 45m');

        const badMemo = [
            '[CHARACTER]',
            'Ignis: 20/20 HP',
            'Status: (+) Weird (1h 75m), (+) Twin (30m), (+) Twin (20m), (+) Note (deals 1d6 every 10m), (+) Range (1-2h)',
            '[/CHARACTER]',
        ].join('\n');
        const badPlan = planStatusDurations(badMemo, 5);
        expect(badPlan.surviving).toEqual([]);
        expect(badPlan.expiring).toEqual([]);
        expect(badPlan.notices.length).toBeGreaterThanOrEqual(3);
    });

    test('replaces conflicting out-of-combat countdown directive in stock and override prompts', () => {
        const override = `${DEFAULT_STOCK_PROMPTS.time.replace('Do not decrement out-of-combat status durations; the framework counts them down from the clock.', "Use this to track out-of-combat buff durations by comparing to the PRIOR MEMO's time.")}`;
        const built = buildModulesInstructionText({
            modules: { time: true },
            syspromptModules: {},
            stockPrompts: { time: override },
        });
        expect(built).toContain('Do not decrement out-of-combat status durations');
        expect(built).not.toContain('Use this to track out-of-combat buff durations');
    });
});

describe('grouped Status and Combat Total AC patches', () => {
    const modules = { character: true, party: true, spells: true };

    function apply(response, original = baseMemo) {
        const parsed = extractTrackerPatches(response, true);
        if (parsed.error) throw new Error(parsed.error);
        return mergeTrackerPatchResponse({
            original, displayed: original, output: parsed.memo, modules, requests: parsed.requests,
            unchanged: { memo: original }, mergeSections: (base, output) => mergeTrackerMemo(base, output),
        });
    }

    test('accepts ADD: only as the Entry field of an ADD patch', () => {
        const response = [
            '[PATCH]', 'Action: ADD', 'Group ID: 1', 'Scope: PLAYER', 'Entity: Ignis',
            'Category: Status', 'ADD: (+) Shield (+5 AC, 1 turn)', '[/PATCH]',
            '[PATCH]', 'Action: DIFF', 'Group ID: 1', 'Scope: PLAYER', 'Entity: Ignis',
            'Category: Combat', 'Item: Total AC', 'Change: +5', '[/PATCH]',
        ].join('\n');
        expect(extractTrackerPatches(response, true)).toEqual(extractTrackerPatches(response.replace('ADD:', 'Entry:'), true));
        const result = apply(response);
        expect(result.applied).toBe(2);
        expect(result.memo).toContain('Total AC: 20');
        expect(result.memo).toContain('(+) Shield (+5 AC, 1 turn)');
        expect(extractTrackerPatches(response.replace('ADD:', 'Value:'), true).error).toContain('ADD patch expected Entry:');
        expect(extractTrackerPatches(response.replace('Action: ADD', 'Action: REMOVE'), true).error).toContain('REMOVE patch expected Old:');
        expect(extractTrackerPatches(response.replace('Change:', 'ADD:'), true).requests).toEqual([]);
    });

    test('removes expiring status and adjusts Total AC atomically with Group ID', () => {
        const response = [
            '[PATCH]',
            'Action: REMOVE',
            'Group ID: 1',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Status',
            'Old: (+) Mage Armor (+3 AC, 8h 0m)',
            '[/PATCH]',
            '[PATCH]',
            'Action: DIFF',
            'Group ID: 1',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Combat',
            'Item: Total AC',
            'Change: -3',
            '[/PATCH]',
        ].join('\n');
        const notes = baseMemo.replace('Combat:', 'Notes:');
        expect(apply(response, notes).memo).toBe(notes);
        const result = apply(response);
        expect(result.applied).toBe(2);
        expect(result.skipped).toEqual([]);
        expect(result.memo).toContain('Status: Healthy');
        expect(result.memo).toContain('Total AC: 12');
    });

    test('skips the entire group when one dependent edit fails', () => {
        const badAc = [
            '[PATCH]',
            'Action: REMOVE',
            'Group ID: 1',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Status',
            'Old: (+) Mage Armor (+3 AC, 8h 0m)',
            '[/PATCH]',
            '[PATCH]',
            'Action: DIFF',
            'Group ID: 1',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Combat',
            'Item: Total AC',
            'Change: -99',
            '[/PATCH]',
        ].join('\n');
        const result = apply(badAc);
        expect(result.applied).toBe(0);
        expect(result.memo).toBe(baseMemo);
        expect(result.skipped.map(item => item.reason)).toEqual(['group-failed', 'out-of-range']);

        const badRemove = [
            '[PATCH]',
            'Action: REMOVE',
            'Group ID: 2',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Status',
            'Old: (+) Mage Armor (+3 AC, 7h 0m)',
            '[/PATCH]',
            '[PATCH]',
            'Action: DIFF',
            'Group ID: 2',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Combat',
            'Item: Total AC',
            'Change: -3',
            '[/PATCH]',
        ].join('\n');
        const result2 = apply(badRemove);
        expect(result2.applied).toBe(0);
        expect(result2.memo).toBe(baseMemo);
        expect(result2.skipped.map(item => item.reason)).toEqual(['entry-conflict', 'group-failed']);
    });

    test('supports ADD from Healthy and REPLACE in place', () => {
        const healthyMemo = baseMemo.replace('(+) Mage Armor (+3 AC, 8h 0m)', 'Healthy').replace('Total AC: 15', 'Total AC: 12');
        const addRes = apply([
            '[PATCH]',
            'Action: ADD',
            'Group ID: 1',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Status',
            'Entry: (+) Mage Armor (+3 AC, 8h 0m)',
            '[/PATCH]',
            '[PATCH]',
            'Action: DIFF',
            'Group ID: 1',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Combat',
            'Item: Total AC',
            'Change: +3',
            '[/PATCH]',
        ].join('\n'), healthyMemo);
        expect(addRes.memo).toContain('Status: (+) Mage Armor (+3 AC, 8h 0m)');
        expect(addRes.memo).toContain('Total AC: 15');

        const repRes = apply([
            '[PATCH]',
            'Action: REPLACE',
            'Scope: PLAYER',
            'Entity: Ignis',
            'Category: Status',
            'Old: (+) Mage Armor (+3 AC, 8h 0m)',
            'New: (+) Mage Armor (+3 AC, 7h 0m)',
            '[/PATCH]',
        ].join('\n'), baseMemo);
        expect(repRes.memo).toContain('Status: (+) Mage Armor (+3 AC, 7h 0m)');
    });
});

describe('State Tracker executor status countdown integration', () => {
    const SECRET = 'sk-test-secret';
    let directories;
    let app;
    let chats;
    let lore;
    let multihog;
    let chat;

    function open() {
        app = new AppStateRepository(directories.root);
        lore = new LorebookRepository(directories.root, { worldsDirectory: directories.worlds });
        chats = new ChatStateRepository(directories, { importExisting: false, reconcileProjections: false });
        multihog = new MultihogRepository(directories.root);
    }

    function close() {
        multihog?.close(); multihog = null;
        chats?.close(); chats = null;
        lore?.close(); lore = null;
        app?.close(); app = null;
    }

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-status-duration-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
        open();
        chat = chats.createChat({
            kind: 'character', ownerKey: 'ignis', name: 'Campaign', messages: [], mutationId: 'create-chat',
        });
        fs.writeFileSync(path.join(directories.root, 'secrets.json'), JSON.stringify({ api_key_openrouter: SECRET }));
        multihog.commitComponent({
            scope: 'campaign', scopeId: chat.chatId, component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: 0, mutationId: 'seed-memo',
            operations: [{ type: 'set', path: 'currentMemo', value: baseMemo }],
        });
    });

    afterEach(() => {
        close();
        fs.rmSync(directories.root, { recursive: true, force: true });
    });

    async function seedTurn(footerTime) {
        const profile = multihog.saveGenerationProfile({
            name: 'Tracker', provider: 'openrouter', config: { model: 'test/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'create-profile',
        });
        const queued = chats.queueGeneration({
            chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
            mutationId: 'queue-turn',
            userMessage: { name: 'Player', is_user: true, mes: 'Wait quietly.' },
            profileId: profile.id,
        });
        new GenerationCoordinator(multihog).runOnce();
        const narratorJob = multihog.claimNextJob({ kinds: ['narrator'] });
        const assistantMes = footerTime
            ? `Time passes.\n*(Status: 24/24 HP) | (XP: 0/300) | (Location: Inn)*\n*Level 1 | ${footerTime}*`
            : 'Time passes with no footer.';
        await executeNarratorJob({
            repository: multihog,
            chats,
            lore,
            job: narratorJob,
            directories,
            readSecret: () => SECRET,
            provider: {
                async *dispatch() {
                    yield { type: 'delta', text: assistantMes };
                },
            },
        });
        new GenerationCoordinator(multihog).runOnce();
        return multihog.claimNextJob({ kinds: ['state-tracker'] });
    }

    test('counts down 2 minutes from a TIME-only response with 1 model call', async () => {
        const job = await seedTurn('04:22 PM, Day 1');
        const calls = [];
        const provider = {
            async *dispatch(request) {
                calls.push(request);
                yield { type: 'delta', text: '[TIME]\nLast Rest: 08:00 AM, Day 1\nCurrent Time: 04:22 PM, Day 1\n[/TIME]' };
            },
        };
        await executeStateTrackerJob({
            repository: multihog, chats, lore, job, provider, directories,
            readSecret: () => SECRET,
        });
        expect(calls).toHaveLength(1);
        const completedJob = multihog.getGenerationRun(job.runId).jobs.find(j => j.id === job.id);
        expect(completedJob.output.statusDurationApplied).toBe(1);
        const saved = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo;
        expect(saved).toContain('Current Time: 04:22 PM, Day 1');
        expect(saved).toContain('Last Rest: 08:00 AM, Day 1');
        expect(saved).toContain('Status: (+) Mage Armor (+3 AC, 7h 58m)');
        expect(saved).toContain('Total AC: 15');
    });

    test('supplies EXPIRING THIS TURN and repairs once on a missed expiry', async () => {
        const job = await seedTurn('12:20 AM, Day 2');
        const calls = [];
        const provider = {
            async *dispatch(request) {
                calls.push(request);
                if (calls.length === 1) {
                    // Model forgets to resolve the expiring effect
                    yield { type: 'delta', text: '[TIME]\nLast Rest: 08:00 AM, Day 1\nCurrent Time: 12:20 AM, Day 2\n[/TIME]' };
                } else {
                    yield {
                        type: 'delta',
                        text: [
                            '[TIME]',
                            'Last Rest: 08:00 AM, Day 1',
                            'Current Time: 12:20 AM, Day 2',
                            '[/TIME]',
                            '[CHARACTER]',
                            'Ignis (Wizard): 24/24 HP',
                            'Combat: Initiative +2 | Total AC: 12 | Speed 30 ft',
                            'Status: Healthy',
                            '[/CHARACTER]',
                        ].join('\n'),
                    };
                }
            },
        };
        await executeStateTrackerJob({
            repository: multihog, chats, lore, job, provider, directories,
            readSecret: () => SECRET,
        });
        expect(calls).toHaveLength(2);
        expect(calls[0].messages[1].content).toContain(formatExpiringBlock([
            { scope: 'PLAYER', entity: 'Ignis', effectText: '(+) Mage Armor (+3 AC, 8h 0m)' },
        ]));
        const saved = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo;
        expect(saved).toContain('Current Time: 12:20 AM, Day 2');
        expect(saved).toContain('Status: Healthy');
        expect(saved).toContain('Total AC: 12');
    });

    test('keeps the first response clock and HP through a focused expiry repair', async () => {
        const job = await seedTurn(null);
        const responses = [
            baseMemo.replace('04:20 PM, Day 1', '12:20 AM, Day 2').replace('24/24 HP', '19/24 HP'),
            '[PATCH]\nAction: REMOVE\nGroup ID: armor\nScope: PLAYER\nEntity: Ignis\nCategory: Status\nOld: (+) Mage Armor (+3 AC, 8h 0m)\n[/PATCH]\n[PATCH]\nAction: DIFF\nGroup ID: armor\nScope: PLAYER\nEntity: Ignis\nCategory: Combat\nItem: Total AC\nChange: -3\n[/PATCH]',
        ];
        const provider = { async *dispatch() { yield { type: 'delta', text: responses.shift() }; } };
        await executeStateTrackerJob({ repository: multihog, chats, lore, job, provider, directories, readSecret: () => SECRET });
        const saved = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo;
        expect(saved).toContain('12:20 AM, Day 2');
        expect(saved).toContain('19/24 HP');
        expect(saved).toContain('Status: Healthy');
        expect(saved).toContain('Total AC: 12');
    });

    test('rejects a repair replaying an already applied AC change', async () => {
        const job = await seedTurn('12:20 AM, Day 2');
        const patch = '[PATCH]\nAction: DIFF\nScope: PLAYER\nEntity: Ignis\nCategory: Combat\nItem: Total AC\nChange: -3\n[/PATCH]';
        const provider = { async *dispatch() { yield { type: 'delta', text: patch }; } };
        await expect(executeStateTrackerJob({ repository: multihog, chats, lore, job, provider, directories,
            readSecret: () => SECRET })).rejects.toThrow('Repair repeated an applied PATCH');
        expect(multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo).toBe(baseMemo);
    });

    test('preserves prior clock and sheet if expiry remains unresolved after single repair', async () => {
        const job = await seedTurn('12:20 AM, Day 2');
        const calls = [];
        const provider = {
            async *dispatch(request) {
                calls.push(request);
                yield { type: 'delta', text: '[TIME]\nLast Rest: 08:00 AM, Day 1\nCurrent Time: 12:20 AM, Day 2\n[/TIME]' };
            },
        };
        await expect(executeStateTrackerJob({
            repository: multihog, chats, lore, job, provider, directories,
            readSecret: () => SECRET,
        })).rejects.toThrow('Unresolved expiring status effects');
        expect(calls).toHaveLength(2);
        const saved = multihog.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value.currentMemo;
        expect(saved).toBe(baseMemo);
    });
});
