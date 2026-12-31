import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStateRepository } from '../../../../../src/app-state/repository.js';
import { ChatStateRepository } from '../../../../../src/chat-state/repository.js';
import { LorebookRepository } from '../../../../../src/lorebooks/repository.js';
import { MultihogRepository } from '../../../../../src/multihog/repository.js';
import { GenerationCoordinator } from '../../../../../src/multihog/generation-coordinator.js';
import { publicGenerationRun } from '../../../../../src/multihog/generation-event-stream.js';
import { batchRolls } from '../../../../../src/multihog/combat-chain.js';
import { insertCombatants } from '../../../../../src/multihog/combat-arrivals.js';
import { executeStateTrackerJob } from '../../../../../src/multihog/state-tracker-executor.js';
import { recruitmentProblem, recruitmentMessages, appendRecruit, recruitValidationOptions } from '../../../../../src/multihog/party-recruitment.js';
import { executeNarratorJob } from '../../../../../src/multihog/narrator-executor.js';
import { readNarratorToolResults } from '../../../../../src/multihog/narrator-tool-store.js';
import { MULTIHOG_COMPONENTS } from '../../../multihog/schema-registry.js';
import { isCombatMemoActive } from '../../../multihog/combat-state.js';
import {
    buildStartCombatToolDefinition,
    parseParticipantInitiativesFromMemo,
    rollCombatInitiative,
    START_COMBAT_ANTI_STUTTER_DIRECTIVE,
    START_COMBAT_TOOL,
    START_COMBAT_TOOL_NAME,
    validateInitializedCombatBlock,
} from '../../../multihog/combat-tool-contract.js';
import { buildToolInvocationMessage, resolveToolDisplayName, visibleToolMessage } from '../../../multihog/tool-invocation-format.js';
import { describeGenerationActivity, latestRunningActivity } from '../../../multihog/generation-activity.js';
import { clearCombatInitBanner, syncActiveCombatBanner, syncCombatInitBannerFromRun } from '../../../multihog/combat-init-banner.js';
import { RT_PROMPTS } from '../constants.js';

const BASE_MEMO = `[CHARACTER]
Nimue Mortis (Wizard): 24/24 HP
Saves: Fort +2 | Ref +3 | Will +5
Status: Healthy
[/CHARACTER]

[PARTY]
- Sera (Rogue): 20/20 HP
Saves: Fort +2 | Ref +4 | Will +1
Status: Healthy
[/PARTY]`;

const VALID_INIT_RESPONSE = `[COMBAT]
COMBAT ROUND 1
ENEMIES:
Goblin Raider One: 18/18 HP
Att/def: Scimitar (1 attack, +4 / 1d6+2 Slashing) | Ragged Hide (AC: 13)
Saves: Fort +2, Ref +4, Will +1
Abilities: Pack Tactics
Other: Goblin Tier
Status: Healthy
Goblin Raider Two: 18/18 HP
Att/def: Scimitar (1 attack, +4 / 1d6+2 Slashing) | Ragged Hide (AC: 13)
Saves: Fort +2, Ref +4, Will +1
Abilities: Pack Tactics
Other: Goblin Tier
Status: Healthy
Goblin Archer: 14/14 HP
Att/def: Shortbow (1 attack, +4 / 1d6 Piercing) | Shortsword (1 attack, +2 / 1d4+1 Piercing) | Ragged Hide (AC: 12)
Saves: Fort +1, Ref +5, Will +2
Abilities: Keen Shot
Other: Goblin Tier
Status: Healthy
NON-PARTY ALLIES:
Sergeant Vey: 26/26 HP
Att/def: Halberd (1 attack, +5 / 1d10+3 Slashing) | Chainmail (AC: 16)
Saves: Fort +4, Ref +2, Will +2
Abilities: Brace
Other: Bridge Guard
Status: Healthy
[/COMBAT]`;

describe('start_combat contract and validation', () => {
    it('hides stored combat drawers while keeping other calls visible and the transcript intact', () => {
        const combat = { name: START_COMBAT_TOOL_NAME, result: 'internal initiative' };
        expect(visibleToolMessage(buildToolInvocationMessage([combat]))).toBeNull();
        const mixed = buildToolInvocationMessage([combat, { name: 'roll_dice', result: '12' }]);
        const visible = visibleToolMessage(mixed);
        expect(visible.mes).toContain('roll_dice');
        expect(visible.mes).not.toContain('internal initiative');
        expect(mixed.extra.tool_invocations).toHaveLength(2);
    });
    it('honors disabled and percentile-only combat queues', () => {
        const rolls = value => batchRolls({ components: { 'global-config': { value } } }, 'slice', () => 0.5);
        expect(rolls({ rngEnabled: false })).toBe('');
        const percentile = rolls({ rngQueueD20: false, rngQueueD100: true });
        expect(percentile).toContain('1: d100=51');
        expect(percentile).not.toContain('d20=');
    });

    it('gates tool availability on enabled, paused, combat module, and combatActive state', () => {
        expect(buildStartCombatToolDefinition({ enabled: true, modules: { combat: true }, currentMemo: BASE_MEMO }))
            .toMatchObject({ function: { description: expect.stringContaining('self-contained summary') } });
        expect(buildStartCombatToolDefinition({
            enabled: true,
            modules: { combat: true },
            isolateCombatContext: false, currentMemo: `${BASE_MEMO}\n\n[COMBAT]\nEND_COMBAT\n[/COMBAT]`,
        })).toBe(START_COMBAT_TOOL);
        expect(buildStartCombatToolDefinition({
            enabled: true,
            modules: { combat: true },
            currentMemo: `${BASE_MEMO}\n\n[COMBAT]\nCOMBAT ROUND 1\nENEMIES:\nOgre: 40/40 HP\n[/COMBAT]`,
        })).toBeNull();
        expect(buildStartCombatToolDefinition({ enabled: false, currentMemo: BASE_MEMO })).toBeNull();
        expect(buildStartCombatToolDefinition({ enabled: true, paused: true, currentMemo: BASE_MEMO })).toBeNull();
        expect(buildStartCombatToolDefinition({ enabled: true, modules: { combat: false }, currentMemo: BASE_MEMO })).toBeNull();
    });

    it('rejects bundled enemies, info: each lines, flat spell lists, and missing Ref saves', () => {
        const bundled = validateInitializedCombatBlock(`[COMBAT]
COMBAT ROUND 1
ENEMIES:
Goblin Raiders Three–Six (4): 18/18 HP
Info: each
Att/def: Scimitar (1 attack, +4 / 1d6+2 Slashing) | Ragged Hide (AC: 13)
Saves: Fort +2, Ref +4, Will +1
Status: Healthy
[/COMBAT]`);
        expect(bundled.ok).toBe(false);
        expect(bundled.error).toMatch(/Bundled/i);

        const eachLine = validateInitializedCombatBlock(`[COMBAT]
COMBAT ROUND 1
ENEMIES:
Goblin Raider: 18/18 HP
Info: each
Att/def: Scimitar (1 attack, +4 / 1d6+2 Slashing) | Ragged Hide (AC: 13)
Saves: Fort +2, Ref +4, Will +1
Status: Healthy
[/COMBAT]`);
        expect(eachLine.ok).toBe(false);
        expect(eachLine.error).toMatch(/each/i);

        const flatSpells = validateInitializedCombatBlock(`[COMBAT]
COMBAT ROUND 1
ENEMIES:
Cultist Acolyte: 15/15 HP
Att/def: Spell Atk +4 | Spell DC 14 | Dagger (1 attack, +1 / 1d4-1 Piercing) | Robes (AC: 11)
Saves: Fort +1, Ref +2, Will +3
Spells: Fire Bolt, Magic Missile, Shield
Status: Healthy
[/COMBAT]`);
        expect(flatSpells.ok).toBe(false);
        expect(flatSpells.error).toMatch(/unstructured Spells/i);

        const missingRef = validateInitializedCombatBlock(`[COMBAT]
COMBAT ROUND 1
ENEMIES:
Bandit: 18/18 HP
Att/def: Longsword (1 attack, +5 / 1d8+2 Slashing) | Scale Mail (AC: 15)
Saves: Fort +4, Will +1
Status: Healthy
[/COMBAT]`);
        expect(missingRef.ok).toBe(false);
        expect(missingRef.error).toMatch(/Ref/i);
    });

    it('rolls independent initiative for numbered enemies on either side of the player', () => {
        const validated = validateInitializedCombatBlock(VALID_INIT_RESPONSE, { partyNames: ['Nimue Mortis', 'Sera'] });
        expect(validated.ok).toBe(true);
        const participants = parseParticipantInitiativesFromMemo(BASE_MEMO);
        expect(participants.all).toEqual([
            { name: 'Nimue Mortis', mod: 3, role: 'player' },
            { name: 'Sera', mod: 4, role: 'party' },
        ]);

        const rolls = [10, 15, 18, 8, 6, 8];
        let idx = 0;
        const { orderLine, entries } = rollCombatInitiative(validated.entities, participants.all, {
            rollDie: () => rolls[idx++],
        });
        expect(idx).toBe(6);
        expect(orderLine).toBe(
            'Initiative/Turn Order: Goblin Raider One (22) -> Sera (19) -> Nimue Mortis (13) -> Goblin Raider Two (12) -> Goblin Archer (11) -> Sergeant Vey (10)',
        );
        for (const entry of entries) expect(entry.members).toEqual([entry.label]);
    });

    it('keeps all fifteen Reaving Cutthroats separate even with tied rolls and matching Reflex', () => {
        const numbers = 'One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen'.split(' ');
        const enemies = numbers.map(number => ({ name: 'Reaving Cutthroat ' + number, side: 'enemies', refMod: 2 }));
        let calls = 0;
        const { entries } = rollCombatInitiative(enemies, [], { rollDie: () => ++calls % 2 ? 20 : 2 });
        expect(calls).toBe(15);
        expect(entries).toHaveLength(15);
        for (const [index, enemy] of enemies.entries()) {
            expect(entries).toContainEqual(expect.objectContaining({
                label: enemy.name, members: [enemy.name], total: index % 2 ? 4 : 22,
            }));
        }
        expect(resolveToolDisplayName(START_COMBAT_TOOL_NAME)).toBe('Start Combat');
    });

    it('directs the Narrator to invoke start_combat in all shipped <combat_start> prompts', () => {
        const sources = [
            RT_PROMPTS['sysprompt.txt'],
            RT_PROMPTS['sysprompt_legacy.txt'],
            readFileSync(new URL('../sysprompt.txt', import.meta.url), 'utf8'),
            readFileSync(new URL('../sysprompt_legacy.txt', import.meta.url), 'utf8'),
        ];
        for (const source of sources) {
            expect(source).toContain('`start_combat`');
            expect(source).toContain('do NOT invent enemy HP, AC, saves, spells, or initiative rolls inline');
            expect(source).not.toContain('Declare all previously-unknown NPC stats');
        }
    });

    it('rejects enemy names colliding with party members and unsafe turn-order syntax', () => {
        const collidingEnemy = `[COMBAT]
COMBAT ROUND 1
ENEMIES:
Sera: 18/18 HP
Att/def: Dagger (1 attack, +4 / 1d4+2 Piercing) | Leather (AC: 13)
Saves: Fort +2, Ref +4, Will +1
Status: Healthy
[/COMBAT]`;
        const collision = validateInitializedCombatBlock(collidingEnemy, { partyNames: ['Nimue Mortis', 'Sera'] });
        expect(collision.ok).toBe(false);
        expect(collision.error).toMatch(/conflicts with an existing character or party member/i);

        for (const badName of ['Goblin -> Boss', 'Goblin → Boss', 'Goblin (1)', 'Goblin [Boss]', 'Goblin: Boss']) {
            const unsafe = collidingEnemy.replace('Sera: 18/18 HP', `${badName}: 18/18 HP`);
            const res = validateInitializedCombatBlock(unsafe, { partyNames: ['Nimue Mortis', 'Sera'] });
            expect(res.ok).toBe(false);
            expect(res.error).toMatch(/reserved turn-order syntax/i);
        }
    });

    it('rejects stock arrivals with inline closing tag or arrow delimiter without modifying memo', () => {
        const inlineMemo = `${BASE_MEMO}\n\n[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Nimue Mortis (18) -> Sera (15) -> Wolf (12)\nENEMIES:\nWolf: 10/10 HP\nStatus: Healthy [/COMBAT]`;
        const tracker = { currentMemo: inlineMemo };
        const entity = { name: 'Goblin', side: 'enemies', refMod: 2, lines: ['Goblin: 7/7 HP', 'Status: Healthy'] };
        expect(insertCombatants(tracker, { id: 'r1', assistantMessageId: 'm1' }, [entity], [], () => 10)).toBeNull();
        expect(tracker.currentMemo).toBe(inlineMemo);

        const validMemo = `${BASE_MEMO}\n\n[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Nimue Mortis (18) -> Sera (15) -> Wolf (12)\nENEMIES:\nWolf: 10/10 HP\nStatus: Healthy\n[/COMBAT]`;
        expect(insertCombatants({ currentMemo: validMemo }, { id: 'r0', assistantMessageId: 'm0' }, [entity], [], () => 10)).not.toBeNull();
        const arrowEntity = { name: 'Goblin → Boss', side: 'enemies', refMod: 2, lines: ['Goblin → Boss: 7/7 HP', 'Status: Healthy'] };
        expect(insertCombatants({ currentMemo: validMemo }, { id: 'r2', assistantMessageId: 'm2' }, [arrowEntity], [], () => 10)).toBeNull();
    });
});

describe('start_combat end-to-end Narrator execution', () => {
    let root;
    let directories;
    let app;
    let chats;
    let lore;
    let repository;
    let chat;
    let narratorProfile;
    let trackerProfile;

    function open() {
        app = new AppStateRepository(root);
        lore = new LorebookRepository(root);
        chats = new ChatStateRepository(directories, { importExisting: false });
        repository = new MultihogRepository(root);
    }

    function close() {
        repository.close();
        chats.close();
        lore.close();
        app.close();
    }

    function setTrackerMemo(memo) {
        const current = repository.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        repository.commitComponent({
            scope: 'campaign',
            scopeId: chat.chatId,
            component: MULTIHOG_COMPONENTS.TRACKER,
            expectedRevision: current.revision,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'currentMemo', value: memo }],
        });
    }

    function queueTurn(text = 'We step onto the bridge.', bindings = {}) {
        const currentChat = chats.getLoadIdentity(chat.chatId);
        const queued = chats.queueGeneration({
            chatId: chat.chatId,
            expectedRevision: currentChat.revision,
            loadToken: currentChat.loadToken,
            mutationId: crypto.randomUUID(),
            userMessage: { is_user: true, mes: text },
            profileId: narratorProfile.id,
            agentProfileIds: { 'state-tracker': trackerProfile.id, ...bindings },
        });
        new GenerationCoordinator(repository).runOnce();
        const job = repository.claimNextJob({ kinds: ['narrator'] });
        return { queued, job };
    }

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'start-combat-'));
        directories = {
            root,
            chats: path.join(root, 'chats'),
            groupChats: path.join(root, 'group chats'),
            groups: path.join(root, 'groups'),
            worlds: path.join(root, 'worlds'),
        };
        for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
        open();
        chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Bridge Ambush', mutationId: 'create', messages: [] });
        trackerProfile = repository.saveGenerationProfile({
            name: 'Fast Tracker',
            provider: 'openrouter',
            config: { model: 'fast/tracker-model' },
            secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: 0,
            mutationId: 'tracker-profile',
        });
        narratorProfile = repository.saveGenerationProfile({
            name: 'Narrator',
            provider: 'openrouter',
            config: { model: 'narrator/model' },
            secretRefs: { apiKey: 'api_key_openrouter' },
            expectedRevision: 0,
            mutationId: 'narrator-profile',
        });
        repository.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
            expectedRevision: 0, mutationId: 'auto', operations: [{ type: 'set', path: 'combatManual', value: false }] });
        repository.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: 0, mutationId: 'batch', operations: [{ type: 'set', path: 'combatBatchSize', value: 4 }] });
        setTrackerMemo(BASE_MEMO);
    });

    afterEach(() => {
        close();
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('uses the inspected library card to append one companion without rewriting the roster', async () => {
        const library = repository.commitNpcLibrary({ expectedRevision: repository.getComponent('global', 'current', 'global-config').revision,
            mutationId: 'library', operations: [{ op: 'create', name: 'Lark', content: 'A retired scout.', keys: ['Lark'] }] });
        const identity = chats.getLoadIdentity(chat.chatId);
        chats.queueTrackerTask({ chatId: chat.chatId, expectedRevision: identity.revision, loadToken: identity.loadToken,
            mutationId: 'recruit', profileId: trackerProfile.id, expectedProfileRevision: trackerProfile.revision,
            options: { mode: 'library-party', libraryId: library.affectedIds[0], expectedGlobalRevision: library.revision,
                expectedTrackerRevision: repository.getComponent('campaign', chat.chatId, 'tracker').revision } });
        const job = repository.claimNextJob({ kinds: ['state-tracker'] });
        const sheet = 'Lark (Scout): 20/20 HP\nLevel: 3 | XP: 900/2700\nCombat: BAB: +3\nSaves: Fort +2 | Ref +4 | Will +1';
        const provider = { async *dispatch(request) {
            expect(JSON.stringify(request.messages)).toContain('A retired scout.');
            expect(JSON.stringify(request.messages)).toContain('# Multihog Core');
            yield { type: 'delta', text: '[PARTY]\n' + sheet + '\n[/PARTY]' };
        } };
        await executeStateTrackerJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key' });
        expect(repository.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo)
            .toBe(BASE_MEMO.replace('[/PARTY]', '\n' + sheet + '\n[/PARTY]'));
    });

    it.each([
        ['XP disabled', { modules: { xp: false } }, 'Kit Rooke (Courier): 10/10 HP Combat: Dodge 9 | Parry 8 (Knife) | Move 6 Saves: Fort +12 | Ref +6 | Will +12 Status: Healthy'],
        ['a custom prompt', { partyRecruitmentPrompt: 'Use courier stats.' }, 'Kit Rooke (Courier) : 10/10 HP\nCombat: Dodge 9'],
    ])('validates the recruit name separately from HP with %s', (_, settings, sheet) => {
        const options = recruitValidationOptions(settings);
        const output = `[PARTY] ${sheet} [/PARTY]`;
        expect(appendRecruit(BASE_MEMO, 'Kit Rooke', output, options).sheet).toBe(sheet);
        expect(() => appendRecruit(BASE_MEMO, 'Lark', output, options)).toThrow(/exactly one/);
        expect(() => appendRecruit(BASE_MEMO, 'Kit Rooke', output.replace('[/PARTY]', '\nOther: 2 HP[/PARTY]'), options)).toThrow(/exactly one/);
    });

    it('respects shared document selection and rejects unsafe recruitment', () => {
        const settings = { progressionSettings: { shared: ['special'], actors: { player: { docs: ['core'] } } },
            progressionLibrary: [{ id: 'special', title: 'Special', content: 'House rules' }] };
        const prompt = JSON.stringify(recruitmentMessages({ settings, name: 'Lark', outline: 'Scout', memo: BASE_MEMO }));
        expect(prompt).toContain('House rules');
        expect(prompt).not.toContain('# Multihog Core');
        expect(recruitmentProblem(BASE_MEMO.replaceAll('PARTY', 'BENCHED PARTY'), 'Sera', 'scout')).toContain('benched');
        expect(recruitmentProblem('[PARTY]A: 1 HP\nB: 1 HP\nC: 1 HP\nD: 1 HP\nE: 1 HP[/PARTY]', 'Lark', 'scout')).toContain('full');
        expect(() => appendRecruit(BASE_MEMO, 'Lark', '[PARTY]Lark: 1/1 HP\nLevel: 1 | XP: 0/300\nCombat: +1\nSaves: +1\nOther: 2 HP[/PARTY]')).toThrow();
        expect(appendRecruit(BASE_MEMO, 'Lark', '[PARTY]Lark (Scout): 20/20 HP\nCombat: BAB: +3\nSaves: Fort +2 | Ref +4 | Will +1[/PARTY]', { requireLevelXp: false }).sheet)
            .toContain('Lark (Scout): 20/20 HP');
        expect(() => appendRecruit(BASE_MEMO, 'Lark', '[PARTY]Lark (Scout): 20/20 HP\nCombat: BAB: +3[/PARTY]', { requireLevelXp: false })).toThrow(/HP, Combat and Saves\./);
        const noXpPrompt = JSON.stringify(recruitmentMessages({ settings: { ...settings, modules: { xp: false } }, name: 'Lark', outline: 'Scout', memo: BASE_MEMO }));
        expect(noXpPrompt).not.toContain('Level: N | XP: current/next');
        expect(noXpPrompt).not.toContain('Cumulative XP by level (XP_TABLE)');
    });

    it('builds a recruit with shared guidance before resuming the narrator, without duplicating members', async () => {
        const { job } = queueTurn('Invite Lark.', { 'party-recruitment': trackerProfile.id });
        const sheet = 'Lark (Scout): 20/20 HP\nLevel: 3 | XP: 900/2700\nCombat: BAB: +3\nSaves: Fort +2 | Ref +4 | Will +1';
        let calls = 0, builds = 0;
        const provider = {
            async *dispatch(request) {
                const prompt = JSON.stringify(request.messages);
                if (request.purpose === 'party-recruitment') {
                    expect(prompt).toContain('# Multihog Core');
                    expect(prompt).toContain('seasoned scout');
                    expect(request.profile.config.model).toBe('fast/tracker-model');
                    yield { type: 'delta', text: ++builds === 1 ? '[PARTY]Bad[/PARTY]' : '[PARTY]\n' + sheet + '\n[/PARTY]' };
                    return;
                }
                expect(prompt).not.toContain('# Multihog Core');
                if (++calls <= 2) {
                    if (calls === 2) expect(prompt).toContain('Joined: Lark');
                    expect(JSON.stringify(request.tools)).toContain('join_party');
                    yield { type: 'tool_call', id: 'recruit-' + calls, name: 'join_party',
                        arguments: JSON.stringify({ name: 'Lark', outline: 'seasoned scout' }) };
                } else {
                    expect(prompt).toContain('Already in the party');
                    yield { type: 'delta', text: 'Lark joins us.' };
                }
            },
        };
        await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key' });
        expect(builds).toBe(2);
        expect(chats.getChat(chat.chatId).messages.some(row => row.mes?.includes('Lark (Scout) joined the party — Level 3'))).toBe(true);
        expect(repository.getComponent('campaign', chat.chatId, 'tracker').value.currentMemo)
            .toBe(BASE_MEMO.replace('[/PARTY]', '\n' + sheet + '\n[/PARTY]'));
    });

    it.each(['party', 'allies'])('joins only %s to a later round and preserves existing text and initiative', async side => {
        const memo = BASE_MEMO + '\n\n[COMBAT]\nCOMBAT ROUND 5\nInitiative/Turn Order: Nimue Mortis (17) -> '
            + (side === 'party' ? '' : 'Sera (12) -> ') + 'Wolf (8)\nENEMIES:\nWolf: 7/15 HP\nNotes: limping  \n[/COMBAT]';
        setTrackerMemo(memo);
        const { job } = queueTurn();
        let calls = 0, builds = 0;
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'combat-initializer') {
                    builds++;
                    const text = builds === 1 ? VALID_INIT_RESPONSE
                        : '[COMBAT]\nCOMBAT ROUND 1\nNON-PARTY ALLIES:' + VALID_INIT_RESPONSE.split('NON-PARTY ALLIES:')[1];
                    yield { type: 'delta', text };
                    return;
                }
                if (++calls === 1) {
                    yield { type: 'tool_call', id: 'help', name: 'join_combat',
                        arguments: JSON.stringify({ [side]: [side === 'party' ? 'Sera' : 'Sergeant Vey'], context: 'Help arrives.' }) };
                } else yield { type: 'delta', text: 'Help arrives.' };
            },
        };
        let rolls = 0;
        await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: () => { rolls++; return 9; } } });
        const tracker = repository.getComponent('campaign', chat.chatId, 'tracker').value;
        expect(rolls).toBe(1);
        expect(builds).toBe(side === 'party' ? 0 : 2);
        expect(tracker.currentMemo).toContain(BASE_MEMO + '\n\n[COMBAT]\nCOMBAT ROUND 5');
        expect(tracker.currentMemo).toContain('Wolf: 7/15 HP\nNotes: limping  \n');
        expect(tracker.currentMemo).toContain(side === 'party' ? 'Sera (13) -> Wolf (8)' : 'Sera (12) -> Sergeant Vey (11) -> Wolf (8)');
        expect(tracker.combatSchedule.actors.filter(actor => actor.role === side)).toHaveLength(1);
    });

    it('inserts reinforcements and a recruit between batches without replaying or rerolling the opening', async () => {
        repository.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: repository.getComponent('global', 'current', 'global-config').revision, mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'combatBatchSize', value: 1 }] });
        const { job, queued } = queueTurn();
        const turns = [];
        const rolls = [5, 1, 15, 10, 16, 12, 12];
        let calls = 0, builds = 0;
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'combat-initializer') {
                    const opening = ++builds === 1;
                    if (!opening) expect(JSON.stringify(request.messages)).toContain('REINFORCEMENTS ONLY');
                    const text = opening ? VALID_INIT_RESPONSE.split('Goblin Archer:')[0] + '[/COMBAT]'
                        : '[COMBAT]\nCOMBAT ROUND 1\nENEMIES:\nGoblin Archer:' + VALID_INIT_RESPONSE.split('Goblin Archer:')[1];
                    yield { type: 'delta', text };
                    return;
                }
                if (request.purpose === 'party-recruitment') {
                    const isTamsin = JSON.stringify(request.messages).includes('Tamsin');
                    yield {
                        type: 'delta',
                        text: isTamsin
                            ? '[PARTY]\nTamsin (Healer): 18/18 HP\nLevel: 3 | XP: 900/2700\nCombat: BAB: +2\nSaves: Fort +2 | Ref +2 | Will +4\n[/PARTY]'
                            : '[PARTY]\nLark (Scout): 20/20 HP\nLevel: 3 | XP: 900/2700\nCombat: BAB: +3\nSaves: Fort +2 | Ref +4 | Will +1\n[/PARTY]',
                    };
                    return;
                }
                if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    return;
                }
                const names = request.tools.map(tool => tool.function.name);
                if (++calls === 1) {
                    expect(names).not.toContain('join_combat');
                    yield { type: 'tool_call', id: 'open', name: 'start_combat', arguments: JSON.stringify({ enemies: ['two raiders'], context: 'Bridge.' }) };
                    return;
                }
                expect(names).toContain('join_combat');
                expect(names).not.toContain('start_combat');
                if (calls === 3 || calls === 5) {
                    yield { type: 'tool_call', id: 'arrive-' + calls, name: 'join_combat',
                        arguments: JSON.stringify({ enemies: ['Goblin Archer'], allies: ['Sergeant Vey'], context: 'They arrive.' }) };
                    return;
                }
                if (calls === 4) {
                    yield { type: 'tool_call', id: 'recruit', name: 'join_party', arguments: JSON.stringify({ name: 'Lark', outline: 'scout' }) };
                    return;
                }
                turns.push(request.messages.at(-1).content.match(/Round 1 \| ([^|]+) \| act/)?.[1]);
                yield { type: 'delta', text: 'A strike.' };
            },
        };
        await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: () => rolls.shift() } });
        expect(turns).toEqual(['Goblin Raider One', 'Lark', 'Goblin Raider Two', 'Sergeant Vey']);
        expect(builds).toBe(2);
        expect(rolls).toEqual([]);
        const tracker = repository.getComponent('campaign', chat.chatId, 'tracker').value;
        expect(tracker.combatSchedule).toMatchObject({ encounterId: queued.runId, summary: 'Bridge.' });
        expect(tracker.combatSchedule.actors.map(actor => actor.id)).toEqual(['added-4', '0-0', 'added-6', '1-0', 'added-5', '2-0', '3-0']);
        expect(tracker.currentMemo).toContain('Goblin Archer (21) -> Goblin Raider One (19) -> Lark (16) -> Goblin Raider Two (14) -> Sergeant Vey (14)');
        expect(tracker.currentMemo.match(/Lark \(Scout\):/g)).toHaveLength(1);
    });

    it('uses the Combat Initializer instead of rolling d20 + Ref when join_party recruits mid-fight in System-driven mode', async () => {
        repository.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: repository.getComponent('global', 'current', 'global-config').revision, mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'initiativeMode', value: 'llm' }] });
        const { job } = queueTurn('Recruit Lark mid-fight.');
        let builds = 0;
        let narratorCalls = 0;
        const initDie = () => { throw new Error('Stock d20 + Ref initiative must not roll in System-driven mode'); };
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'combat-initializer') {
                    builds++;
                    if (builds === 1) {
                        yield { type: 'delta', text: '[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Nimue Mortis -> Goblin Raider One -> Sera\nENEMIES:\nGoblin Raider One: 22/22 HP\nAtt/def: Club (+3 / 1d6+1) | Dodge 11\nStatus: Healthy\n[/COMBAT]' };
                    } else {
                        const userMsg = request.messages.at(-1).content;
                        expect(userMsg).toContain('## PARTY MEMBERS JOINING COMBAT');
                        expect(userMsg).toContain('- Lark');
                        yield { type: 'delta', text: '[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Nimue Mortis -> Lark -> Goblin Raider One -> Sera\n[/COMBAT]' };
                    }
                    return;
                }
                if (request.purpose === 'party-recruitment') {
                    const isTamsin = JSON.stringify(request.messages).includes('Tamsin');
                    yield {
                        type: 'delta',
                        text: isTamsin
                            ? '[PARTY]\nTamsin (Healer): 18/18 HP\nLevel: 3 | XP: 900/2700\nCombat: BAB: +2\nSaves: Fort +2 | Ref +2 | Will +4\n[/PARTY]'
                            : '[PARTY]\nLark (Scout): 20/20 HP\nLevel: 3 | XP: 900/2700\nCombat: BAB: +3\nSaves: Fort +2 | Ref +4 | Will +1\n[/PARTY]',
                    };
                    return;
                }
                if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    return;
                }
                narratorCalls++;
                if (narratorCalls === 1) {
                    yield { type: 'tool_call', id: 'open-llm', name: 'start_combat', arguments: JSON.stringify({ enemies: ['one raider'], context: 'Bridge.' }) };
                    return;
                }
                if (narratorCalls === 2) {
                    yield { type: 'tool_call', id: 'recruit-llm', name: 'join_party', arguments: JSON.stringify({ name: 'Lark', outline: 'scout' }) };
                    return;
                }
                yield { type: 'delta', text: 'Lark slips into line.' };
            },
        };
        await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: initDie } });
        expect(builds).toBe(2);
        const tracker = repository.getComponent('campaign', chat.chatId, 'tracker').value;
        expect(tracker.currentMemo).toContain('Initiative/Turn Order: Nimue Mortis -> Lark -> Goblin Raider One -> Sera');
        expect(tracker.currentMemo).not.toMatch(/Lark \(\d+\)/);
    });

    it('isolates the opening and resolves eight enemies individually without hitting the batch limit', async () => {
        repository.commitComponent({ scope: 'global', scopeId: 'current', component: 'global-config',
            expectedRevision: repository.getComponent('global', 'current', 'global-config').revision, mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'combatBatchSize', value: 1 }, { type: 'set', path: 'isolateCombatContext', value: true }] });
        const { job, queued } = queueTurn('Unique opening text');
        const example = VALID_INIT_RESPONSE.split('ENEMIES:\n')[1].split('Goblin Raider Two:')[0];
        const cards = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']
            .map(number => example.replace('Raider One', 'Raider ' + number)).join('');
        const requests = [];
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'combat-initializer') {
                    yield { type: 'delta', text: '[COMBAT]\nCOMBAT ROUND 1\nENEMIES:\n' + cards + '[/COMBAT]' };
                } else if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                } else if (requests.push(request) === 1) {
                    expect(JSON.stringify(request.messages)).toContain('Unique opening text');
                    yield { type: 'tool_call', id: 'ambush', name: START_COMBAT_TOOL_NAME,
                        arguments: JSON.stringify({ enemies: ['8 Goblin Raiders'], context: 'Bridge ambush.' }) };
                } else yield { type: 'delta', text: 'An arrow flies.' };
            },
        };
        const rolls = [5, 1, 19, 18, 17, 16, 15, 14, 13, 12];
        await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: () => rolls.shift() } });
        expect(requests).toHaveLength(9);
        const turns = repository.getGenerationRun(queued.runId).activity.filter(item => item.detail?.startsWith('Round '));
        expect(turns.length).toBeGreaterThan(0);
        for (const turn of turns) expect(turn.detail).toMatch(/^Round 1 — Goblin Raider [^/]+’s turn$/);
        expect(JSON.stringify(requests[0].tools)).toContain('pre-combat conversation');
        for (const request of requests.slice(1)) {
            expect(JSON.stringify(request.messages)).not.toContain('Unique opening text');
            expect(request.messages.some(row => row.content?.includes('Pre-combat summary'))).toBe(true);
            expect(request.messages.at(-1).content).toContain('only the named combatant');
        }
    });

    it.each([false, true])('batches an opening ambush and closes after an unexpected victory (%s)', async endsEarly => {
        const { job, queued } = queueTurn();
        const example = VALID_INIT_RESPONSE.split('ENEMIES:\n')[1].split('Goblin Raider Two:')[0];
        const cards = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']
            .map(number => example.replace('Raider One', 'Raider ' + number)).join('');
        const requests = [];
        const provider = {
            async *dispatch(request) {
                requests.push(request);
                if (requests.length === 1) {
                    yield { type: 'tool_call', id: 'ambush', name: START_COMBAT_TOOL_NAME,
                        arguments: JSON.stringify({ enemies: ['8 Goblin Raiders'], context: 'Bridge ambush.' }) };
                } else if (request.purpose === 'combat-initializer') {
                    yield { type: 'delta', text: '[COMBAT]\nCOMBAT ROUND 1\nENEMIES:\n' + cards + '[/COMBAT]' };
                } else if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: endsEarly ? '[COMBAT]\nEND_COMBAT\n[/COMBAT]' : 'NO_CHANGES_DETECTED' };
                } else yield { type: 'delta', text: 'Arrows fly.' };
            },
        };
        const rolls = [5, 1, 19, 18, 17, 16, 15, 14, 13, 12];
        await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: () => rolls.shift() } });
        const narrators = requests.filter(r => r.purpose === 'narrator');
        expect(narrators).toHaveLength(3);
        expect(narrators[1].messages.at(-1).content).toContain('COMBAT BATCH 1/2');
        expect(narrators[1].messages.at(-1).content).toContain('No summary');
        expect(narrators[1].messages.at(-1).content).not.toContain('Finish with the required player footer');
        expect(narrators[2].messages.at(-1).content).toContain('Finish with the required player footer AFTER </choices>');
        const queues = request => request.messages.map(message => message.content).join('\n')
            .match(/turn_id=[^\n]+\nscope=this_response/g) || [];
        expect(queues(narrators[1])).toEqual(['turn_id=' + queued.runId + '-1\nscope=this_response']);
        expect(queues(narrators[2])).toEqual(endsEarly ? [] : ['turn_id=' + queued.runId + '-2\nscope=this_response']);
        expect(narrators[2].messages.at(-1).content).toContain(endsEarly ? 'Closing beat only' : 'COMBAT BATCH 2/2');
        expect(requests.filter(r => r.purpose === 'state-tracker')).toHaveLength(endsEarly ? 1 : 2);
        const tracker = repository.getComponent('campaign', chat.chatId, 'tracker').value;
        expect((endsEarly ? tracker.combatAftermath : tracker.combatSchedule).encounterId).toBe(queued.runId);
    });

    it.each([false, true])('initializes Round 1 (custom initializer = %s), commits SQLite state, unmounts start_combat, and returns the anti-stutter result', async (custom) => {
        const bindings = custom ? { 'combat-initializer': repository.saveGenerationProfile({
            name: 'Initializer', provider: 'openrouter', config: { model: 'combat/model' },
            secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'combat-profile',
        }).id } : {};
        const { queued, job } = queueTurn(undefined, bindings);
        const requests = [];
        const provider = {
            async *dispatch(request) {
                requests.push(request);
                if (request.purpose === 'combat-initializer') {
                    yield { type: 'delta', text: VALID_INIT_RESPONSE };
                    yield { type: 'done' };
                    return;
                }
                const narratorRound = requests.filter(r => r.purpose === 'narrator').length;
                if (narratorRound === 1) {
                    yield {
                        type: 'tool_call',
                        id: 'sc-1',
                        name: START_COMBAT_TOOL_NAME,
                        arguments: JSON.stringify({
                            enemies: ['2 Goblin Raiders', '1 Goblin Archer'],
                            allies: ['Sergeant Vey'],
                            context: 'Goblin ambush on the stone bridge; Goblin Tier foes.',
                        }),
                    };
                    yield { type: 'done' };
                } else {
                    yield { type: 'delta', text: 'The raiders charge across the stones!' };
                    yield { type: 'done' };
                }
            },
        };

        const rolls = [10, 15, 18, 8, 6, 8];
        let rollIdx = 0;
        await executeNarratorJob({
            repository,
            chats,
            lore,
            job,
            directories,
            provider,
            readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: () => rolls[rollIdx++] },
        });

        const narratorRequests = requests.filter(r => r.purpose === 'narrator');
        const initRequests = requests.filter(r => r.purpose === 'combat-initializer');
        expect(narratorRequests).toHaveLength(2);
        expect(chats.getChat(chat.chatId).messages.flatMap(message => message.extra?.tool_invocations || [])
            .some(call => call.name === START_COMBAT_TOOL_NAME)).toBe(false);
        expect(initRequests).toHaveLength(1);
        const initializer = initRequests[0].messages.find(message => message.role === 'system').content;
        expect(initializer).toContain('HP 8–15 | AC 10–12 | Attack +0–2 | Spell DC 12–14 | Saves +0–2');
        expect(initializer).toContain('Only adjust fields directly affected by an explicitly established change');
        expect(initRequests[0].profile.config.model).toBe(custom ? 'combat/model' : 'narrator/model');
        expect(narratorRequests[0].tools.map(t => t.function.name)).toContain(START_COMBAT_TOOL_NAME);
        expect(narratorRequests[1].tools.map(t => t.function.name)).not.toContain(START_COMBAT_TOOL_NAME);

        const toolMessage = narratorRequests[1].messages.find(m => m.role === 'tool');
        expect(toolMessage.content).toContain('[COMBAT]');
        expect(toolMessage.content).toContain('COMBAT ROUND 1');
        expect(toolMessage.content).toContain('Initiative/Turn Order: Goblin Raider One (22) -> Sera (19) -> Nimue Mortis (13) -> Goblin Raider Two (12) -> Goblin Archer (11) -> Sergeant Vey (10)');
        expect(toolMessage.content).toContain('Goblin Raider One: 18/18 HP');
        expect(toolMessage.content).toContain('Goblin Raider Two: 18/18 HP');
        expect(toolMessage.content).toContain(START_COMBAT_ANTI_STUTTER_DIRECTIVE);

        const tracker = repository.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value;
        expect(isCombatMemoActive(tracker.currentMemo)).toBe(true);
        expect(tracker.currentMemo).toContain('COMBAT ROUND 1');
        expect(tracker.currentMemo).toContain('Goblin Raider One: 18/18 HP');
        expect(tracker.currentMemo).toContain('Goblin Raider Two: 18/18 HP');
        expect(tracker.currentMemo).toContain('NON-PARTY ALLIES:\nSergeant Vey: 26/26 HP');

        const events = repository.database.prepare(
            "SELECT event_type, payload_json FROM multihog_lifecycle_events WHERE chat_id = ? AND event_type = 'campaign:changed'",
        ).all(chat.chatId);
        expect(events.length).toBeGreaterThanOrEqual(1);
        const activityStages = repository.database.prepare(
            "SELECT payload_json FROM multihog_lifecycle_events WHERE chat_id = ? AND generation_id = ? AND event_type = 'generation:activity' ORDER BY sequence",
        ).all(chat.chatId, queued.runId).map(row => JSON.parse(row.payload_json));
        expect(activityStages.filter(a => a.source === 'combat-initializer').map(a => a.stage))
            .toEqual(['tool-start', 'combat-init', 'tool-finished']);
        expect(readNarratorToolResults(repository.database, queued.runId)).toHaveLength(1);
        expect(chats.getChat(chat.chatId).messages.at(-1).mes).toBe('The raiders charge across the stones!');
    });

    it('retries once on bundled Initializer output and recovers when retry is valid', async () => {
        const { queued, job } = queueTurn();
        const requests = [];
        let initAttempt = 0;
        const provider = {
            async *dispatch(request) {
                requests.push(request);
                if (request.purpose === 'combat-initializer') {
                    initAttempt++;
                    yield {
                        type: 'delta',
                        text: initAttempt === 1
                            ? `[COMBAT]\nCOMBAT ROUND 1\nENEMIES:\nGoblin Raiders (2): 18/18 HP\nInfo: each\nAtt/def: Scimitar (1 attack, +4 / 1d6+2 Slashing) | Ragged Hide (AC: 13)\nSaves: Fort +2, Ref +4, Will +1\nStatus: Healthy\n[/COMBAT]`
                            : VALID_INIT_RESPONSE,
                    };
                    yield { type: 'done' };
                    return;
                }
                const narratorRound = requests.filter(r => r.purpose === 'narrator').length;
                if (narratorRound === 1) {
                    yield {
                        type: 'tool_call',
                        id: 'sc-retry',
                        name: START_COMBAT_TOOL_NAME,
                        arguments: JSON.stringify({ enemies: ['2 Goblin Raiders', '1 Goblin Archer'], context: 'Ambush.' }),
                    };
                    yield { type: 'done' };
                } else {
                    yield { type: 'delta', text: 'Steel flashes in the torchlight.' };
                    yield { type: 'done' };
                }
            },
        };

        await executeNarratorJob({
            repository,
            chats,
            lore,
            job,
            directories,
            provider,
            readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: () => 12 },
        });

        expect(initAttempt).toBe(2);
        const tracker = repository.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER).value;
        expect(isCombatMemoActive(tracker.currentMemo)).toBe(true);
        const activityStages = repository.database.prepare(
            "SELECT payload_json FROM multihog_lifecycle_events WHERE chat_id = ? AND generation_id = ? AND event_type = 'generation:activity' ORDER BY sequence",
        ).all(chat.chatId, queued.runId).map(row => JSON.parse(row.payload_json));
        expect(activityStages.filter(a => a.source === 'combat-initializer').map(a => a.stage))
            .toEqual(['tool-start', 'combat-init', 'combat-init-retry', 'tool-finished']);
    });

    it('fails safely without activating combat or mutating tracker state when Initializer remains malformed', async () => {
        const beforeTracker = repository.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        const beforeEvents = repository.database.prepare(
            "SELECT count(*) AS count FROM multihog_lifecycle_events WHERE chat_id = ? AND event_type = 'campaign:changed'",
        ).get(chat.chatId).count;
        const { queued, job } = queueTurn();
        let initCalls = 0;
        const requests = [];
        const provider = {
            async *dispatch(request) {
                requests.push(request);
                if (request.purpose === 'combat-initializer') {
                    initCalls++;
                    yield { type: 'delta', text: '[COMBAT]\nCOMBAT ROUND 1\nENEMIES:\nGoblins (x4): 18/18 HP\n[/COMBAT]' };
                    yield { type: 'done' };
                    return;
                }
                const narratorRound = requests.filter(r => r.purpose === 'narrator').length;
                if (narratorRound === 1) {
                    yield {
                        type: 'tool_call',
                        id: 'sc-fail',
                        name: START_COMBAT_TOOL_NAME,
                        arguments: JSON.stringify({ enemies: ['4 Goblins'], context: 'Ambush.' }),
                    };
                    yield { type: 'done' };
                } else {
                    yield { type: 'delta', text: 'Shadows stir beyond the firelight.' };
                    yield { type: 'done' };
                }
            },
        };

        await executeNarratorJob({
            repository,
            chats,
            lore,
            job,
            directories,
            provider,
            readSecret: () => 'fixture-key',
        });

        expect(initCalls).toBe(2);
        const afterTracker = repository.getComponent('campaign', chat.chatId, MULTIHOG_COMPONENTS.TRACKER);
        expect(afterTracker.revision).toBe(beforeTracker.revision);
        expect(afterTracker.value.currentMemo).toBe(BASE_MEMO);
        expect(isCombatMemoActive(afterTracker.value.currentMemo)).toBe(false);
        const afterEvents = repository.database.prepare(
            "SELECT count(*) AS count FROM multihog_lifecycle_events WHERE chat_id = ? AND event_type = 'campaign:changed'",
        ).get(chat.chatId).count;
        expect(afterEvents).toBe(beforeEvents);
        const narratorRequests = requests.filter(r => r.purpose === 'narrator');
        expect(narratorRequests[1].messages.find(m => m.role === 'tool').content).toContain('Combat initialization failed:');
        const activityStages = repository.database.prepare(
            "SELECT payload_json FROM multihog_lifecycle_events WHERE chat_id = ? AND generation_id = ? AND event_type = 'generation:activity' ORDER BY sequence",
        ).all(chat.chatId, queued.runId).map(row => JSON.parse(row.payload_json));
        expect(activityStages.filter(a => a.source === 'combat-initializer').map(a => a.stage))
            .toEqual(['tool-start', 'combat-init', 'combat-init-retry', 'tool-failed']);
    });

    it('omits start_combat when combat is already active and fails closed if called anyway', async () => {
        setTrackerMemo(`${BASE_MEMO}\n\n[COMBAT]\nCOMBAT ROUND 1\nENEMIES:\nOgre: 40/40 HP\n[/COMBAT]`);
        const { queued, job } = queueTurn('I swing at the ogre.');
        const snapshot = repository.getGenerationRun(queued.runId).promptSnapshot;
        expect(snapshot.startCombatTool).toBeUndefined();

        const requests = [];
        const provider = {
            async *dispatch(request) {
                requests.push(request);
                yield {
                    type: 'tool_call',
                    id: 'sc-illegal',
                    name: START_COMBAT_TOOL_NAME,
                    arguments: JSON.stringify({ enemies: ['Ogre'], context: 'Already fighting.' }),
                };
                yield { type: 'done' };
            },
        };

        await expect(executeNarratorJob({
            repository,
            chats,
            lore,
            job,
            directories,
            provider,
            readSecret: () => 'fixture-key',
        })).rejects.toMatchObject({ code: 'START_COMBAT_TOOL_UNAVAILABLE' });
        expect(requests[0].tools.map(t => t.function.name)).not.toContain(START_COMBAT_TOOL_NAME);
        expect(readNarratorToolResults(repository.database, queued.runId)).toEqual([]);
    });

    it('keeps omitted trailing actors pending in an incomplete combat batch', async () => {
        const playerOnly = '[CHARACTER]\nNimue Mortis (Wizard): 24/24 HP\nSaves: Fort +2 | Ref +3 | Will +5\nStatus: Healthy\n[/CHARACTER]';
        const memo = `${playerOnly}\n\n[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Nimue Mortis (20) -> Bandit 1 (15) -> Bandit 2 (12) -> Bandit 3 (9)\nENEMIES:\nBandit 1: 10/10 HP\nStatus: Healthy\nBandit 2: 10/10 HP\nStatus: Healthy\nBandit 3: 10/10 HP\nStatus: Healthy\n[/COMBAT]`;
        setTrackerMemo(memo);
        repository.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: 'global-config',
            expectedRevision: repository.getComponent('global', 'current', 'global-config').revision,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'combatBatchSize', value: 2 }],
        });
        const { job } = queueTurn('I brace behind my shield.');
        const narratorPrompts = [];
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    return;
                }
                narratorPrompts.push(request.messages.at(-1).content);
                if (narratorPrompts.length === 1) {
                    yield { type: 'delta', text: '**⚔ Bandit 1**\n\nBandit 1 slashes at Nimue and misses.' };
                } else {
                    yield { type: 'delta', text: '**⚔ Bandit 2**\n\nBandit 2 flanks.\n\n**⚔ Bandit 3**\n\nBandit 3 fires wide.' };
                }
            },
        };
        await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key' });
        expect(narratorPrompts).toHaveLength(2);
        expect(narratorPrompts[1]).toContain('Bandit 2');
        expect(narratorPrompts[1]).toContain('Bandit 3');
    });

    it('fails closed when a live middle actor is skipped out of order in a combat batch', async () => {
        const playerOnly = '[CHARACTER]\nNimue Mortis (Wizard): 24/24 HP\nSaves: Fort +2 | Ref +3 | Will +5\nStatus: Healthy\n[/CHARACTER]';
        const memo = `${playerOnly}\n\n[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Nimue Mortis (20) -> Bandit 1 (15) -> Bandit 2 (12) -> Bandit 3 (9) -> Bandit 4 (6)\nENEMIES:\nBandit 1: 10/10 HP\nStatus: Healthy\nBandit 2: 10/10 HP\nStatus: Healthy\nBandit 3: 10/10 HP\nStatus: Healthy\nBandit 4: 10/10 HP\nStatus: Healthy\n[/COMBAT]`;
        setTrackerMemo(memo);
        repository.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: 'global-config',
            expectedRevision: repository.getComponent('global', 'current', 'global-config').revision,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'combatBatchSize', value: 3 }],
        });
        const { job } = queueTurn('I stand ready.');
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    return;
                }
                yield { type: 'delta', text: '**⚔ Bandit 1**\n\nBandit 1 strikes.\n\n**⚔ Bandit 3**\n\nBandit 3 shoots.' };
            },
        };
        await expect(executeNarratorJob({
            repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key',
        })).rejects.toMatchObject({ code: 'COMBAT_INCOMPLETE_BATCH' });
    });

    it('allows advancing past an omitted middle actor who became defeated during the batch', async () => {
        const playerOnly = '[CHARACTER]\nNimue Mortis (Wizard): 24/24 HP\nSaves: Fort +2 | Ref +3 | Will +5\nStatus: Healthy\n[/CHARACTER]';
        const memo = `${playerOnly}\n\n[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Nimue Mortis (20) -> Bandit 1 (15) -> Bandit 2 (12) -> Bandit 3 (9) -> Bandit 4 (6)\nENEMIES:\nBandit 1: 10/10 HP\nStatus: Healthy\nBandit 2: 10/10 HP\nStatus: Healthy\nBandit 3: 10/10 HP\nStatus: Healthy\nBandit 4: 10/10 HP\nStatus: Healthy\n[/COMBAT]`;
        setTrackerMemo(memo);
        repository.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: 'global-config',
            expectedRevision: repository.getComponent('global', 'current', 'global-config').revision,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'combatBatchSize', value: 3 }],
        });
        const { job } = queueTurn('I stand ready.');
        let trackerStep = 0;
        let narratorStep = 0;
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'state-tracker') {
                    trackerStep++;
                    yield {
                        type: 'delta',
                        text: trackerStep === 1
                            ? memo.replace('Bandit 2: 10/10 HP\nStatus: Healthy', 'Bandit 2: 0/10 HP\nStatus: Dead')
                            : 'NO_CHANGES_DETECTED',
                    };
                    return;
                }
                narratorStep++;
                yield {
                    type: 'delta',
                    text: narratorStep === 1
                        ? '**⚔ Bandit 1**\n\nBandit 1 accidentally shoots Bandit 2 dead.\n\n**⚔ Bandit 3**\n\nBandit 3 panics.'
                        : '**⚔ Bandit 4**\n\nBandit 4 raises a trembling crossbow.',
                };
            },
        };
        const res = await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key' });
        expect(narratorStep).toBe(2);
        expect(trackerStep).toBe(2);
        expect(res.variantId).toBeTruthy();
    });

    it('discards stale RollDiceBatch rolls from a rejected initiative attempt', async () => {
        repository.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: 'global-config',
            expectedRevision: repository.getComponent('global', 'current', 'global-config').revision,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'initiativeMode', value: 'llm' }],
        });
        const { job } = queueTurn('We draw blades.');
        let initStep = 0;
        let narratorStep = 0;
        const rolls = [1, 2, 3, 4];
        let toolContent = '';
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'combat-initializer') {
                    initStep++;
                    if (initStep === 1) {
                        yield {
                            type: 'tool_call',
                            id: 'rb-1',
                            name: 'RollDiceBatch',
                            arguments: JSON.stringify({ rolls: [{ who: 'Nimue Mortis', formula: '1d20' }, { who: 'Goblin Scout', formula: '1d20' }] }),
                        };
                        return;
                    }
                    if (initStep === 2) {
                        // Missing Sera -> fails validation
                        yield { type: 'delta', text: '[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Nimue Mortis (1) -> Goblin Scout (2)\nENEMIES:\nGoblin Scout: 12/12 HP\nAtt/def: Club (+2)\nStatus: Healthy\n[/COMBAT]' };
                        return;
                    }
                    if (initStep === 3) {
                        yield {
                            type: 'tool_call',
                            id: 'rb-2',
                            name: 'RollDiceBatch',
                            arguments: JSON.stringify({ rolls: [{ who: 'Nimue Mortis', formula: '1d20' }, { who: 'Goblin Scout', formula: '1d20' }] }),
                        };
                        return;
                    }
                    yield { type: 'delta', text: '[COMBAT]\nCOMBAT ROUND 1\nInitiative/Turn Order: Goblin Scout (4) -> Nimue Mortis (3) -> Sera (2)\nENEMIES:\nGoblin Scout: 12/12 HP\nAtt/def: Club (+2)\nStatus: Healthy\n[/COMBAT]' };
                    return;
                }
                if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    return;
                }
                narratorStep++;
                if (narratorStep === 1) {
                    yield {
                        type: 'tool_call',
                        id: 'sc-stale',
                        name: START_COMBAT_TOOL_NAME,
                        arguments: JSON.stringify({ enemies: ['Goblin Scout'], context: 'Stale roll test.' }),
                    };
                    return;
                }
                toolContent = request.messages.find(m => m.role === 'tool')?.content || '';
                yield { type: 'delta', text: 'The goblin leaps out.' };
            },
        };
        await executeNarratorJob({
            repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: () => rolls.shift() },
        });
        expect(rolls).toEqual([]);
        expect(toolContent).toContain('[3]');
        expect(toolContent).toContain('[4]');
        expect(toolContent).not.toContain('[1]');
        expect(toolContent).not.toContain('[2]');
    });

    it('tags combat_slice_index on pre-slice-0 and later-slice interrupts', async () => {
        repository.commitComponent({
            scope: 'global',
            scopeId: 'current',
            component: 'global-config',
            expectedRevision: repository.getComponent('global', 'current', 'global-config').revision,
            mutationId: crypto.randomUUID(),
            operations: [{ type: 'set', path: 'combatBatchSize', value: 1 }],
        });
        const { job } = queueTurn('We enter combat.');
        let narratorStep = 0;
        const provider = {
            async *dispatch(request) {
                if (request.purpose === 'combat-initializer') {
                    yield { type: 'delta', text: VALID_INIT_RESPONSE };
                    return;
                }
                if (request.purpose === 'party-recruitment') {
                    const isTamsin = JSON.stringify(request.messages).includes('Tamsin');
                    yield {
                        type: 'delta',
                        text: isTamsin
                            ? '[PARTY]\nTamsin (Healer): 18/18 HP\nLevel: 3 | XP: 900/2700\nCombat: BAB: +2\nSaves: Fort +2 | Ref +2 | Will +4\n[/PARTY]'
                            : '[PARTY]\nLark (Scout): 20/20 HP\nLevel: 3 | XP: 900/2700\nCombat: BAB: +3\nSaves: Fort +2 | Ref +4 | Will +1\n[/PARTY]',
                    };
                    return;
                }
                if (request.purpose === 'state-tracker') {
                    yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
                    return;
                }
                narratorStep++;
                if (narratorStep === 1) {
                    yield { type: 'tool_call', id: 'jp-0', name: 'join_party', arguments: JSON.stringify({ name: 'Lark', outline: 'scout' }) };
                    return;
                }
                if (narratorStep === 2) {
                    yield { type: 'tool_call', id: 'sc-0', name: START_COMBAT_TOOL_NAME, arguments: JSON.stringify({ enemies: ['2 Goblin Raiders', '1 Goblin Archer'], allies: ['Sergeant Vey'], context: 'Bridge.' }) };
                    return;
                }
                if (narratorStep === 3) {
                    yield { type: 'delta', text: 'Raider One lunges.' };
                    return;
                }
                if (narratorStep === 4) {
                    yield { type: 'tool_call', id: 'jp-1', name: 'join_party', arguments: JSON.stringify({ name: 'Tamsin', outline: 'healer' }) };
                    return;
                }
                yield { type: 'delta', text: 'Combat continues.' };
            },
        };
        const rolls = [2, 1, 1, 20, 18, 15, 10, 12];
        await executeNarratorJob({
            repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key',
            testHooks: { rollInitiativeDie: () => rolls.shift() },
        });
        const msgs = chats.getChat(chat.chatId).messages;
        const larkMsg = msgs.find(m => m.extra?.tool_invocations?.some(i => i.id === 'jp-0'));
        const tamsinMsg = msgs.find(m => m.extra?.tool_invocations?.some(i => i.id === 'jp-1'));
        expect(larkMsg?.extra?.combat_slice_index).toBe(0);
        expect(tamsinMsg?.extra?.combat_slice_index).toBe(1);
    });
});

function createBannerDomHarness() {
    let rootRef = null;
    const createNode = (tagName = 'div') => {
        const attributes = new Map();
        const children = [];
        const node = {
            nodeType: 1,
            tagName: tagName.toUpperCase(),
            get ownerDocument() { return rootRef; },
            id: '',
            className: '',
            textContent: '',
            parentElement: null,
            children,
            setAttribute(name, value) { attributes.set(name, String(value)); },
            getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
            append(...items) {
                for (const item of items) {
                    if (item.parentElement) item.remove?.();
                    item.parentElement = node;
                    children.push(item);
                }
            },
            appendChild(item) {
                node.append(item);
                return item;
            },
            insertBefore(item, ref) {
                if (item.parentElement) item.remove?.();
                const idx = children.indexOf(ref);
                item.parentElement = node;
                if (idx >= 0) children.splice(idx, 0, item);
                else children.push(item);
                return item;
            },
            remove() {
                if (!node.parentElement) return;
                const siblings = node.parentElement.children;
                const idx = siblings.indexOf(node);
                if (idx >= 0) siblings.splice(idx, 1);
                node.parentElement = null;
            },
            querySelector(selector) {
                const match = (candidate) => {
                    if (selector.startsWith('#')) return candidate.id === selector.slice(1);
                    if (selector.startsWith('.')) {
                        return String(candidate.className || '').split(/\s+/).includes(selector.slice(1));
                    }
                    return candidate.tagName === selector.toUpperCase();
                };
                for (const child of children) {
                    if (match(child)) return child;
                    const nested = child.querySelector(selector);
                    if (nested) return nested;
                }
                return null;
            },
        };
        return node;
    };
    const body = createNode('body');
    const container = createNode('div');
    const sendForm = createNode('form');
    sendForm.id = 'send_form';
    container.append(sendForm);
    body.append(container);
    rootRef = {
        body,
        createElement: tag => createNode(tag),
        querySelector: selector => body.querySelector(selector),
    };
    return { doc: rootRef, container, sendForm };
}

describe('combat-init banner and generation-activity', () => {
    it('does not read combat memo or mutate the composer for ordinary or unrelated manual progress', () => {
        const { doc, container, sendForm } = createBannerDomHarness();
        const getTrackerMemo = vi.fn();
        const options = { getActiveChatId: () => 'chat', getTrackerMemo };
        const before = container.children.slice();
        expect(syncCombatInitBannerFromRun({ id: 'plain', chatId: 'chat', status: 'streaming' }, doc, options)).toBeNull();
        expect(syncCombatInitBannerFromRun({ id: 'manual', chatId: 'chat', mode: 'manual', status: 'finalized' }, doc, options)).toBeNull();
        expect(getTrackerMemo).not.toHaveBeenCalled();
        expect(container.children).toEqual(before);
        expect(container.children[0]).toBe(sendForm);
    });

    it.each([1, 9])('updates the same banner across combat actions with batch size %i', async batchSize => {
        const { doc } = createBannerDomHarness();
        const progress = { count: 1, batchSize };
        const job = { id: 'job', kind: 'narrator', attempts: 1, payload: { combatManual: true, combatWaiting: true } };
        const render = (status, detail) => syncCombatInitBannerFromRun({
            id: 'run', chatId: 'chat', jobs: [{ ...job, status }],
            draft: { payload: { combatProgress: progress } },
            activity: detail ? [{ jobId: job.id, attempt: 1, source: 'combat-initializer', stage: 'combat-batch', detail }] : [],
        }, doc, { getActiveChatId: () => 'chat', control: () => {} });
        const banner = render('awaiting_client_tool', 'First action');
        const label = banner.querySelector('.rt-combat-init-text');
        const previous = label.textContent;
        const next = banner.querySelector('.rt-batch-next');
        await next.onclick();
        job.payload.combatWaiting = false;
        for (const status of ['queued', 'running', 'awaiting_client_tool', 'waiting_retry']) {
            expect(render(status)).toBe(banner);
            expect(label.textContent).toBe(previous);
            expect(next.hidden).toBe(true);
        }
        expect(render('running', 'Second action')).toBe(banner);
        expect(label.textContent).toContain('Second action');
        job.payload.combatManual = false;
        expect(render('running')).toBe(banner);
        expect(render('running', 'Third action')).toBe(banner);
        expect(label.textContent).toContain('Third action');
        progress.done = true;
        expect(render('running')).toBeNull();
        expect(doc.querySelector('#rt-combat-init-banner')).toBeNull();
    });

    it('offers manual stepping only while a combat batch is waiting', async () => {
        const { doc } = createBannerDomHarness();
        const actions = [];
        const render = waiting => syncCombatInitBannerFromRun({
            id: 'run', chatId: 'chat', status: waiting ? 'awaiting_client_tool' : 'streaming',
            draft: { payload: { combatProgress: { count: waiting ? 1 : 0, batchSize: 9 } } },
            jobs: [{ id: 'job', kind: 'narrator', status: waiting ? 'awaiting_client_tool' : 'running',
                attempts: 1, payload: { combatManual: waiting, combatWaiting: waiting } }],
            activity: [{ jobId: 'job', attempt: 1, source: 'combat-initializer', stage: 'combat-batch', detail: 'Batch 1/3' }],
        }, doc, { getActiveChatId: () => 'chat', control: (_, action) => actions.push(action) });
        const banner = render(false);
        expect(banner.querySelector('.rt-batch-size').value).toBe('9');
        expect(banner.querySelector('.rt-combat-init-text').textContent).toContain('9 NPCs max this turn');
        expect(banner.querySelector('.rt-batch-next').hidden).toBe(true);
        await banner.querySelector('.rt-batch-mode').onclick();
        expect(render(true)).toBe(banner);
        expect(banner.querySelector('.rt-batch-mode').textContent).toBe('Manual');
        expect(banner.querySelector('.rt-batch-next').hidden).toBe(false);
        await banner.querySelector('.rt-batch-next').onclick();
        await banner.querySelector('.rt-batch-mode').onclick();
        expect(actions).toEqual(['manual', 'next', 'auto']);
    });

    it('expands a menu next to Manual with Retry Combat and handles confirmation and conflicts', async () => {
        const { doc } = createBannerDomHarness();
        const listeners = new Map();
        doc.addEventListener = (type, fn) => listeners.set(type, fn);
        doc.removeEventListener = type => listeners.delete(type);

        const calls = [];
        let reloaded = 0;
        let reviewedFields = null;
        let confirmResult = false;
        let failOnce = true;

        const banner = syncCombatInitBannerFromRun({
            id: 'run-r3',
            chatId: 'chat-1',
            chatRevision: 7,
            loadToken: 'tok-7',
            status: 'awaiting_client_tool',
            draft: { payload: { combatProgress: { count: 2, batchSize: 1 } } },
            jobs: [{ id: 'job', kind: 'narrator', status: 'awaiting_client_tool',
                attempts: 1, payload: { combatManual: true, combatWaiting: true } }],
            activity: [{ jobId: 'job', attempt: 1, source: 'combat-initializer', stage: 'combat-batch', detail: 'Round 3 — Goblin’s turn' }],
        }, doc, {
            getActiveChatId: () => 'chat-1',
            readChatIdentity: () => ({ state: 'loaded', chatId: 'chat-1', revision: 7, loadToken: 'tok-7' }),
            confirmRetry: async () => confirmResult,
            reviewRewind: async fields => { reviewedFields = fields; return true; },
            retryCombat: async (run, params) => {
                calls.push({ runId: run.id, ...params });
                if (failOnce) {
                    failOnce = false;
                    const err = new Error('Conflict');
                    err.status = 409;
                    err.code = 'CHAT_REWIND_CONFLICT';
                    err.details = { token: 'confirm-tok', fields: ['tracker.currentMemo'] };
                    throw err;
                }
                return { ok: true };
            },
            reloadChat: async () => { reloaded++; },
        });

        const more = banner.querySelector('.rt-batch-more');
        const menu = banner.querySelector('.rt-batch-more-menu');
        const retryBtn = banner.querySelector('.rt-batch-retry-combat');
        expect(more).not.toBeNull();
        expect(menu.hidden).toBe(true);
        expect(more.getAttribute('aria-expanded')).toBe('false');
        expect(retryBtn.querySelector('span').textContent).toBe('Retry Combat');

        more.onclick();
        expect(menu.hidden).toBe(false);
        expect(more.getAttribute('aria-expanded')).toBe('true');

        listeners.get('keydown')({ key: 'Escape' });
        expect(menu.hidden).toBe(true);
        expect(more.getAttribute('aria-expanded')).toBe('false');

        // Cancelling confirmation performs no request.
        more.onclick();
        await retryBtn.onclick();
        expect(menu.hidden).toBe(true);
        expect(calls).toEqual([]);

        // Confirming handles 409 CHAT_REWIND_CONFLICT, retries with token, clears banner, and reloads chat.
        confirmResult = true;
        more.onclick();
        await retryBtn.onclick();
        expect(reviewedFields).toEqual(['tracker.currentMemo']);
        expect(calls).toEqual([
            { runId: 'run-r3', chatId: 'chat-1', expectedRevision: 7, loadToken: 'tok-7' },
            { runId: 'run-r3', chatId: 'chat-1', expectedRevision: 7, loadToken: 'tok-7', keepRewindConflicts: 'confirm-tok' },
        ]);
        expect(reloaded).toBe(1);
        expect(doc.querySelector('#rt-combat-init-banner')).toBeNull();
    });

    it('keeps Next Actor hidden until smooth streaming finishes', () => {
        const { doc } = createBannerDomHarness();
        const classes = new Set(['rt-smooth-streaming']);
        const listeners = new Map();
        doc.documentElement = {
            classList: {
                contains: name => classes.has(name),
                toggle: (name, force) => {
                    const add = force === undefined ? !classes.has(name) : Boolean(force);
                    if (add) classes.add(name);
                    else classes.delete(name);
                },
            },
            dataset: {},
        };
        doc.addEventListener = (type, fn) => listeners.set(type, fn);
        doc.removeEventListener = type => listeners.delete(type);

        const banner = syncCombatInitBannerFromRun({
            id: 'run-stream',
            chatId: 'chat-1',
            status: 'awaiting_client_tool',
            draft: { payload: { combatProgress: { count: 1, batchSize: 1 } } },
            jobs: [{ id: 'job', kind: 'narrator', status: 'awaiting_client_tool',
                attempts: 1, payload: { combatManual: true, combatWaiting: true } }],
            activity: [{ jobId: 'job', attempt: 1, source: 'combat-initializer', stage: 'combat-batch', detail: 'Round 1 — Goblin’s turn' }],
        }, doc, { getActiveChatId: () => 'chat-1', control: () => {} });

        expect(banner).not.toBeNull();
        expect(banner.querySelector('.rt-batch-next').hidden).toBe(true);
        expect(banner.querySelector('.rt-combat-init-spinner').hidden).toBe(false);
        expect(classes.has('rt-combat-waiting')).toBe(false);

        // Once smooth streaming finishes, the banner immediately reveals Next Actor.
        classes.delete('rt-smooth-streaming');
        listeners.get('rt_smooth_streaming_sync')();
        expect(banner.querySelector('.rt-batch-next').hidden).toBe(false);
        expect(banner.querySelector('.rt-combat-init-spinner').hidden).toBe(true);
        expect(classes.has('rt-combat-waiting')).toBe(true);
    });

    it('restores saved Auto mode over a stale Manual run snapshot after reload', () => {
        const { doc } = createBannerDomHarness();
        const setManual = vi.fn();
        const view = {
            active: true,
            manual: true,
            batchSize: 1,
            revealedIndex: 0,
            waitingForNext: true,
            holdFinalCommit: true,
            isFinalSlice: false,
            finalReleased: false,
        };
        const run = {
            id: 'run-stale-manual',
            chatId: 'chat-1',
            status: 'finalized',
            selectedVariantId: 'var-1',
            draft: null,
            jobs: [{ id: 'job', kind: 'narrator', status: 'succeeded', payload: { combatManual: true } }],
            activity: [{ jobId: 'job', attempt: 1, source: 'combat-initializer', stage: 'combat-batch', detail: 'Round 2' }],
        };

        const banner = syncCombatInitBannerFromRun(run, doc, {
            getActiveChatId: () => 'chat-1',
            getCombatManual: () => false,
            sliceGate: { getView: () => view, setManual },
        });

        expect(banner.querySelector('.rt-batch-mode').textContent).toBe('Auto');
        expect(setManual).toHaveBeenCalledWith(false, { visibleLength: 0 });
    });

    it('keeps banner visible after server finalization for prefetched slices and advances locally without control()', async () => {
        const { doc } = createBannerDomHarness();
        const control = vi.fn();
        const persistManual = vi.fn().mockResolvedValue(undefined);
        const advanceSlice = vi.fn();
        const setManual = vi.fn();
        const reset = vi.fn();
        const view = {
            active: true,
            manual: true,
            batchSize: 1,
            revealedIndex: 0,
            waitingForNext: true,
            holdFinalCommit: true,
            isFinalSlice: false,
            finalReleased: false,
            bannerLabel: 'Round 1 — Ally’s turn',
        };
        const sliceGate = {
            getView: () => view,
            advanceSlice,
            setManual,
            reset,
        };
        const finalizedRun = {
            id: 'run-prefetch',
            chatId: 'chat-1',
            status: 'finalized',
            selectedVariantId: 'var-1',
            draft: null,
            jobs: [{ id: 'job', kind: 'narrator', status: 'succeeded', payload: { combatPrefetch: true, combatManual: true } }],
            activity: [{ jobId: 'job', attempt: 1, source: 'combat-initializer', stage: 'combat-batch', detail: 'Round 2 — Goblin’s turn' }],
        };

        const banner = syncCombatInitBannerFromRun(finalizedRun, doc, {
            getActiveChatId: () => 'chat-1',
            control,
            persistManual,
            sliceGate,
            getVisibleLength: () => 42,
        });
        expect(banner).not.toBeNull();
        expect(banner.querySelector('.rt-combat-init-text').textContent).toBe('⚔ Round 1 — Ally’s turn');
        expect(banner.querySelector('.rt-batch-next').hidden).toBe(false);

        await banner.querySelector('.rt-batch-next').onclick();
        expect(advanceSlice).toHaveBeenCalledTimes(1);
        expect(control).not.toHaveBeenCalled();

        await banner.querySelector('.rt-batch-mode').onclick();
        expect(setManual).toHaveBeenCalledWith(false, { visibleLength: 42 });
        expect(persistManual).toHaveBeenCalledWith('chat-1', false);
        expect(control).not.toHaveBeenCalled();
    });

    it('describes combat-initializer stages and extracts latest running activity', () => {
        expect(describeGenerationActivity({ source: 'combat-initializer', stage: 'combat-init' })).toEqual({
            source: 'combat-initializer',
            label: 'Combat Initializer',
            terminalSource: null,
            type: 'progress',
            content: 'Generating combat stats and rolling initiative…',
        });
        expect(describeGenerationActivity({ source: 'combat-initializer', stage: 'combat-init-retry' })?.content)
            .toBe('Validating and retrying combat stat blocks…');
        expect(latestRunningActivity({
            jobs: [{ id: 'j1', status: 'running', attempts: 0 }],
            activity: [{ jobId: 'j1', attempt: 0, source: 'combat-initializer', stage: 'combat-init' }],
        })?.stage ?? latestRunningActivity({
            jobs: [{ id: 'j1', status: 'running', attempts: 0 }],
            activity: [{ jobId: 'j1', attempt: 0, source: 'combat-initializer', stage: 'combat-init' }],
        })?.type).toBe('progress');
    });

    it('renders above #send_form during combat initialization, updates on retry, ignores other chats, and clears on finish/terminal', () => {
        const { doc, container, sendForm } = createBannerDomHarness();
        const activeChatId = 'chat-active';
        const makeRun = (overrides = {}) => ({
            id: 'run-1',
            chatId: activeChatId,
            status: 'running',
            jobs: [{ id: 'job-1', kind: 'narrator', status: 'running', attempts: 1 }],
            activity: [{ sequence: 1, jobId: 'job-1', attempt: 1, source: 'combat-initializer', stage: 'tool-start' }],
            ...overrides,
        });

        const banner = syncCombatInitBannerFromRun(makeRun(), doc, { getActiveChatId: () => activeChatId });
        expect(banner).not.toBeNull();
        expect(banner.id).toBe('rt-combat-init-banner');
        expect(banner.getAttribute('role')).toBe('status');
        expect(banner.getAttribute('aria-busy')).toBe('true');
        expect(container.children.indexOf(banner)).toBe(0);
        expect(container.children.indexOf(sendForm)).toBe(1);
        expect(banner.querySelector('.rt-combat-init-spinner')).not.toBeNull();
        expect(banner.querySelector('.rt-combat-init-text')?.textContent)
            .toBe('⚔ Combat Initializing — Generating combat stats and rolling initiative…');

        for (const detail of ['Round 1 — Resolving combat batch 1/2…', 'Updating combat state…', undefined, 'Concluding combat…']) {
            const run = publicGenerationRun(makeRun({
                activity: [{ sequence: 2, jobId: 'job-1', attempt: 1, source: 'combat-initializer', stage: 'combat-batch', detail }],
            }));
            syncCombatInitBannerFromRun(run, doc, { getActiveChatId: () => activeChatId });
            expect(banner.querySelector('.rt-combat-init-text')?.textContent).toBe('⚔ ' + (detail || 'Resolving combat…'));
        }

        // Background chat run must neither replace nor clear the active chat's banner.
        expect(syncCombatInitBannerFromRun(makeRun({ chatId: 'chat-other', status: 'finalized' }), doc, {
            getActiveChatId: () => activeChatId,
        })).toBeNull();
        expect(doc.querySelector('#rt-combat-init-banner')).toBe(banner);

        // Retry stage updates text on the same banner element.
        const updated = syncCombatInitBannerFromRun(makeRun({
            activity: [
                { sequence: 1, jobId: 'job-1', attempt: 1, source: 'combat-initializer', stage: 'tool-start' },
                { sequence: 2, jobId: 'job-1', attempt: 1, source: 'combat-initializer', stage: 'combat-init-retry' },
            ],
        }), doc, { getActiveChatId: () => activeChatId });
        expect(updated).toBe(banner);
        expect(banner.querySelector('.rt-combat-init-text')?.textContent)
            .toBe('⚔ Combat Initializing — Validating and retrying combat stat blocks…');

        // Finished / failed stages clear the banner.
        expect(syncCombatInitBannerFromRun(makeRun({
            activity: [
                { sequence: 1, jobId: 'job-1', attempt: 1, source: 'combat-initializer', stage: 'tool-finished' },
            ],
        }), doc, { getActiveChatId: () => activeChatId })).toBeNull();
        expect(doc.querySelector('#rt-combat-init-banner')).toBeNull();

        // Re-show then clear on terminal status and tool-failed.
        syncCombatInitBannerFromRun(makeRun(), doc, { getActiveChatId: () => activeChatId });
        expect(doc.querySelector('#rt-combat-init-banner')).not.toBeNull();
        syncCombatInitBannerFromRun(makeRun({ status: 'finalized' }), doc, { getActiveChatId: () => activeChatId });
        expect(doc.querySelector('#rt-combat-init-banner')).toBeNull();

        syncCombatInitBannerFromRun(makeRun(), doc, { getActiveChatId: () => activeChatId });
        syncCombatInitBannerFromRun(makeRun({
            activity: [{ sequence: 3, jobId: 'job-1', attempt: 1, source: 'combat-initializer', stage: 'tool-failed' }],
        }), doc, { getActiveChatId: () => activeChatId });
        expect(doc.querySelector('#rt-combat-init-banner')).toBeNull();

        syncCombatInitBannerFromRun(makeRun(), doc, { getActiveChatId: () => activeChatId });
        clearCombatInitBanner(doc);
        expect(doc.querySelector('#rt-combat-init-banner')).toBeNull();
    });

    it('keeps the combat banner visible on the player turn while [COMBAT] is active and clears it when combat ends', async () => {
        const { doc } = createBannerDomHarness();
        const chatId = 'chat-combat-idle';
        let memo = '[COMBAT]\nRound: 2\nOrder: Hero, Goblin\n[/COMBAT]';
        const persistManual = vi.fn(async () => {});
        const control = vi.fn(async () => {});
        const run = {
            id: 'run-combat-1',
            chatId,
            chatRevision: 3,
            loadToken: 'tok-1',
            status: 'finalized',
            jobs: [{ id: 'job-1', kind: 'narrator', status: 'succeeded', attempts: 1 }],
            activity: [],
        };

        const banner = syncCombatInitBannerFromRun(run, doc, {
            getActiveChatId: () => chatId,
            getTrackerMemo: () => memo,
            getCombatManual: () => true,
            persistManual,
            control,
        });
        expect(banner).not.toBeNull();
        expect(banner.getAttribute('data-combat-idle')).toBe('true');
        expect(banner.getAttribute('aria-busy')).toBe('false');
        expect(banner.querySelector('.rt-combat-init-spinner')?.hidden).toBe(true);
        expect(banner.querySelector('.rt-batch-next')?.hidden).toBe(true);
        expect(banner.querySelector('.rt-combat-init-text')?.textContent).toBe('⚔ Round 2 — Player’s turn');

        const modeBtn = banner.querySelector('.rt-batch-mode');
        expect(modeBtn?.textContent).toBe('Manual');
        await modeBtn.onclick();
        expect(persistManual).toHaveBeenCalledWith(chatId, false);
        expect(control).not.toHaveBeenCalled();
        expect(modeBtn.textContent).toBe('Auto');
        expect(modeBtn.getAttribute('aria-pressed')).toBe('true');

        memo = '[CHARACTER]\nHero: 20/20 HP\n[/CHARACTER]';
        expect(syncActiveCombatBanner(doc, {
            chatId,
            getTrackerMemo: () => memo,
            getCombatManual: () => false,
            persistManual,
        })).toBeNull();
        expect(doc.querySelector('#rt-combat-init-banner')).toBeNull();
    });
});
