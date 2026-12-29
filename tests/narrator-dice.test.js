import { compileCustomRng } from '../public/scripts/multihog/custom-rng.js';
import { skillExample } from '../public/scripts/multihog/dice-presets.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test, expect, jest } from '@jest/globals';
import { AppStateRepository } from '../src/app-state/repository.js';
import { ChatStateRepository } from '../src/chat-state/repository.js';
import { LorebookRepository } from '../src/lorebooks/repository.js';
import { MultihogRepository } from '../src/multihog/repository.js';
import { GenerationCoordinator } from '../src/multihog/generation-coordinator.js';
import { createNarratorDiceTools, renderDiceToolResult } from '../src/multihog/dice-tools.js';
import { readNarratorToolResults } from '../src/multihog/narrator-tool-store.js';
import { buildProviderRequest } from '../src/multihog/provider-dispatch.js';
import { executeNarratorJob } from '../src/multihog/narrator-executor.js';
import { maintainRecoveryBases } from '../src/app-state/backup.js';
import { recoverUserStateDatabase } from '../src/user-state/recovery.js';

let root, directories, app, chats, lore, repository, chat, queued, job;
function open() {
    app = new AppStateRepository(root); lore = new LorebookRepository(root);
    chats = new ChatStateRepository(directories, { importExisting: false }); repository = new MultihogRepository(root);
}
function close() { repository.close(); chats.close(); lore.close(); app.close(); }
function configure(values) {
    repository.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'campaign-config',
        expectedRevision: repository.getComponent('campaign', chat.chatId, 'campaign-config').revision,
        mutationId: crypto.randomUUID(), operations: Object.entries(values).map(([path, value]) => ({ type: 'set', path, value })) });
}
function queue() {
    const profile = repository.saveGenerationProfile({ name: 'Narrator', provider: 'openrouter', config: { model: 'fixture/model' },
        secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'profile' });
    queued = chats.queueGeneration({ chatId: chat.chatId, expectedRevision: chat.revision, loadToken: chat.loadToken,
        mutationId: 'queue', userMessage: { is_user: true, mes: 'Try the lock.' }, profileId: profile.id });
    new GenerationCoordinator(repository).runOnce();
    job = repository.claimNextJob({ kinds: ['narrator'] });
}
function toolRequest(call, rollDie) {
    const run = repository.getGenerationRun(queued.runId);
    const tools = createNarratorDiceTools(run.promptSnapshot, { rollDie });
    return () => tools[call.name].execute(JSON.parse(call.arguments), { repository, job, toolCall: call });
}
const call = { id: 'dice-one', name: 'RollTheDice', arguments: JSON.stringify({ who: 'Sera', for: 'lock', formula: '1d20+3', dc: 15 }) };
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'narrator-dice-'));
    directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
    open(); chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Dice', mutationId: 'create', messages: [] });
    configure({ rngEnabled: true, diceFunctionTool: true, rngToolD20: true, rngToolD100: true });
});
afterEach(() => { close(); fs.rmSync(root, { recursive: true, force: true }); });

test('dice definitions are frozen with the prompt and server execution needs no browser tool', async () => {
    queue(); const snapshot = repository.getGenerationRun(queued.runId).promptSnapshot;
    expect(snapshot.diceTools.map(d => d.function.name)).toEqual(['RollTheDice', 'RollTheDiceD100']);
    configure({ rngToolD20: false, rngToolD100: false });
    const requests = [];
    const provider = { async *dispatch(request) {
        requests.push(request);
        if (requests.length === 1) yield { type: 'tool_call', ...call };
        else yield { type: 'delta', text: 'The lock opens.' };
    } };
    await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key' });
    expect(requests[0].tools.slice(0, snapshot.diceTools.length)).toEqual(snapshot.diceTools);
    expect(requests[0].tools.map(t => t.function.name)).toContain('start_combat');
    const { body } = buildProviderRequest({ ...requests[0], secrets: { apiKey: 'fixture-key' },
        profile: { provider: 'openai', config: { apiFormat: 'responses', model: 'fixture' } } });
    expect(body.tools.find(tool => tool.name === 'RollTheDice').strict).toBe(false);
    expect(requests[0].tools[0].function.strict).toBeUndefined();
    expect(requests[1].messages.find(m => m.role === 'tool').content).toContain('Sera (lock) rolls a 1d20+3 against DC 15.');
    expect(readNarratorToolResults(repository.database, queued.runId)).toHaveLength(1);
    expect(repository.getGenerationRun(queued.runId).status).not.toBe('awaiting_client_tool');
    expect(chats.getChat(chat.chatId).messages.at(-1).mes).toBe('The lock opens.');
});

test('start_combat switches the same run to the combat roll format immediately', async () => {
    queue();
    const frozen = repository.getGenerationRun(queued.runId).promptSnapshot;
    // The frozen snapshot predates combat: its managed main carries the dice-tool DC format.
    expect(frozen.managedMain).toContain('Output the DC, roll');

    const requests = [];
    const combatBlock = '[COMBAT]\nENEMIES:\nGoblin One: 18/18 HP\n'
        + 'Att/def: Rusty Blade (1 attack, +4 / 1d8+2 Slashing) | Leather (AC: 13)\n'
        + 'Saves: Fort +2, Ref +4, Will +1\nStatus: Healthy\n[/COMBAT]';
    const provider = { async *dispatch(request) {
        requests.push(request);
        if (request.purpose === 'combat-initializer') {
            yield { type: 'delta', text: combatBlock };
            return;
        }
        if (request.purpose !== 'narrator') {
            yield { type: 'delta', text: 'NO_CHANGES_DETECTED' };
            return;
        }
        const narratorCalls = requests.filter(item => item.purpose === 'narrator').length;
        if (narratorCalls === 1) {
            yield { type: 'tool_call', id: 'start-0', name: 'start_combat',
                arguments: JSON.stringify({ enemies: ['Goblin One'], context: 'A goblin bursts from the shadows.' }) };
        } else {
            yield { type: 'delta', text: 'The goblin charges.' };
        }
    } };
    await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key' });

    const narratorRequests = requests.filter(item => item.purpose === 'narrator');
    expect(narratorRequests.length).toBeGreaterThanOrEqual(2);
    const systemText = request => request.messages
        .filter(message => message.role === 'system').map(message => message.content).join('\n');
    // The first narrator call ran with the pre-combat frozen prompt.
    expect(systemText(narratorRequests[0])).toContain('Output the DC, roll');
    // Every narrator call after start_combat committed uses the combat attack-vs-AC format.
    for (const request of narratorRequests.slice(1)) {
        expect(systemText(request)).toContain('ROLL FORMAT');
        expect(systemText(request)).toContain('vs AC');
        expect(systemText(request)).not.toContain('Output the DC, roll');
        expect(systemText(request)).not.toContain('When calling start_combat');
    }
});

test('lost acknowledgement, retry and restart return the same committed random answer', () => {
    queue(); const random = jest.fn(() => 18);
    repository.testHooks.afterCommit = () => { throw new Error('lost dice acknowledgement'); };
    expect(toolRequest(call, random)).toThrow('lost dice acknowledgement');
    repository.testHooks = {};
    expect(toolRequest(call, random)()).toContain('The result is: 21.');
    expect(random).toHaveBeenCalledTimes(1);
    close(); open();
    expect(toolRequest(call, random)()).toContain('The result is: 21.');
    expect(random).toHaveBeenCalledTimes(1);
    expect(readNarratorToolResults(repository.database, queued.runId)).toHaveLength(1);
    const changed = { ...call, arguments: JSON.stringify({ formula: '1d100' }) };
    expect(toolRequest(changed, random)).toThrow();
    expect(random).toHaveBeenCalledTimes(1);
});

test('rollback and invalid lease leave no acknowledged dice answer', () => {
    queue(); const random = jest.fn(() => 12);
    repository.testHooks.beforeCommit = () => { throw new Error('before dice commit'); };
    expect(toolRequest(call, random)).toThrow('before dice commit');
    repository.testHooks = {};
    expect(readNarratorToolResults(repository.database, queued.runId)).toEqual([]);
    const original = job; job = { ...job, leaseToken: 'wrong-lease' };
    expect(toolRequest(call, random)).toThrow(expect.objectContaining({ code: 'GENERATION_JOB_LEASE_CONFLICT' }));
    expect(random).toHaveBeenCalledTimes(1);
    job = original;
    expect(toolRequest(call, random)()).toContain('The result is: 15.');
    expect(random).toHaveBeenCalledTimes(2);
});

test('verified-base corruption recovery preserves the exact acknowledged dice result', async () => {
    queue(); await maintainRecoveryBases(chats);
    const random = jest.fn(() => 17), result = toolRequest(call, random)();
    close(); fs.writeFileSync(path.join(root, 'user-state.sqlite3'), 'corrupt disposable dice database');
    recoverUserStateDatabase(directories); open();
    expect(toolRequest(call, random)()).toBe(result);
    expect(random).toHaveBeenCalledTimes(1);
    expect(repository.database.prepare('PRAGMA quick_check').get().quick_check).toBe('ok');
});

test('disabled first-party dice calls fail closed instead of pausing for a browser', async () => {
    configure({ rngToolD20: false, rngToolD100: false }); queue();
    const provider = { async *dispatch() { yield { type: 'tool_call', ...call }; } };
    await expect(executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key' }))
        .rejects.toMatchObject({ code: 'DICE_TOOL_UNAVAILABLE' });
    expect(readNarratorToolResults(repository.database, queued.runId)).toEqual([]);
});

test('invalid argument shapes consume no randomness', () => {
    queue(); const random = jest.fn(() => 10);
    for (const args of [{ formula: [] }, { who: 'x'.repeat(513) }, { dc: '15' }, []]) {
        expect(toolRequest({ ...call, arguments: JSON.stringify(args) }, random))
            .toThrow(expect.objectContaining({ code: 'INVALID_DICE_ARGUMENTS' }));
    }
    expect(random).not.toHaveBeenCalled();
});

test('comparison, legacy default, d100 default and invalid-formula fallback retain the established answer format', () => {
    expect(renderDiceToolResult({ who: 'Sera', dc: 50, formula: '1d100' }, {}, () => 40)).toContain('40 ≤ 50% → HIT');
    expect(renderDiceToolResult({ dc: 15, formula: 'd20+3' }, {}, () => 8)).toContain('Result: FAILURE');
    expect(renderDiceToolResult({}, { isLegacy: true }, () => 4)).toBe('The result of a 1d6 roll is: 4. Individual rolls: 4');
    expect(renderDiceToolResult({ dc: 30 }, { forceLte: true, defaultFormula: '1d100' }, () => 40)).toContain('40 ≤ 30% → MISS');
    expect(renderDiceToolResult({ formula: 'bad' }, { defaultFormula: '1d100' }, () => 35)).toContain('requested formula "bad" was invalid, defaulted to 1d100');
});

test('the dice wizard runs through the server and returns a validated draft without changing campaign settings', async () => {
    const profile = repository.saveGenerationProfile({ name: 'Wizard', provider: 'openrouter', config: { model: 'fixture/model' },
        secretRefs: { apiKey: 'api_key_openrouter' }, expectedRevision: 0, mutationId: 'wizard' });
    const queuedDraft = repository.queueUtilityRun({ callerId: 'dice-builder', purpose: 'Dice Builder', scope: 'global',
        profileId: profile.id, expectedProfileRevision: profile.revision, expectedGlobalRevision: 0, mutationId: 'design',
        intent: { kind: 'dice-builder', description: '3d6 under skill with damage' } });
    const provider = { async *dispatch() { yield { type: 'delta', text: JSON.stringify(skillExample()) }; yield { type: 'done' }; } };
    await new GenerationCoordinator(repository, { chats, directories, provider, readSecret: () => 'fixture-key' }).waitForIdle();
    const draft = repository.getUtilityRun(queuedDraft.runId);
    expect(draft.status).toBe('succeeded');
    expect(compileCustomRng(draft.output.customRng)).toEqual(compileCustomRng(skillExample()));
    expect(repository.getComponent('campaign', chat.chatId, 'campaign-config').value.customRng).toBeUndefined();
});

test('custom calls survive edits and restart and reject mismatched frozen policies', () => {
    configure({ customRng: skillExample() });
    queue();
    const snapshot = repository.getGenerationRun(queued.runId).promptSnapshot;
    expect(snapshot.diceTools.map(t => t.function.name)).toEqual(['SkillCheck', 'DamageRoll']);
    expect(snapshot.diceTools[0].function.parameters.required).toEqual(['who', 'for', 'skill']);
    expect(snapshot.rng).toEqual({});
    expect(() => createNarratorDiceTools({ ...snapshot, dicePolicy: undefined })).toThrow(/policy/);
    const changed = structuredClone(snapshot);
    changed.dicePolicy.tools[0].inputs.formula.value = '1d20';
    expect(() => createNarratorDiceTools(changed)).toThrow(/policy/);
    configure({ customRng: null });
    const check = { id: 'check', name: 'SkillCheck', arguments: JSON.stringify({ who: 'Mira', for: 'Stealth', skill: 14 }) };
    const random = jest.fn().mockReturnValueOnce(3).mockReturnValueOnce(5).mockReturnValueOnce(3);
    const result = toolRequest(check, random)();
    expect(result).toBe('Mira (Stealth) · 3d6 [3, 5, 3] = 11\n11 ≤ 14 → SUCCESS (margin +3)');
    close(); open();
    expect(toolRequest(check, random)()).toBe(result);
    expect(random).toHaveBeenCalledTimes(3);
    expect(readNarratorToolResults(repository.database, queued.runId)).toHaveLength(1);
});

test('custom provider dispatch supports parallel calls and correctable errors without exposing policies', async () => {
    const profile = skillExample();
    profile.tools[0].inputs.for.mode = 'optional';
    configure({ customRng: profile });
    queue();
    const requests = [];
    const provider = { async *dispatch(request) {
        requests.push(request);
        if (requests.length === 1) {
            yield { type: 'tool_call', id: 'a', name: 'SkillCheck', arguments: '{"who":"Mira","skill":14}' };
            yield { type: 'tool_call', id: 'b', name: 'DamageRoll', arguments: '{"who":"Mira","formula":"bad"}' };
        } else yield { type: 'delta', text: 'Resolved.' };
    } };
    await executeNarratorJob({ repository, chats, lore, job, directories, provider, readSecret: () => 'fixture-key' });
    const { body } = buildProviderRequest({ ...requests[0], secrets: { apiKey: 'fixture-key' },
        profile: { provider: 'openai', config: { apiFormat: 'responses', model: 'fixture' } } });
    expect(body.tools.find(t => t.name === 'SkillCheck')).toMatchObject({ strict: false, parameters: { required: ['who', 'skill'] } });
    expect(JSON.stringify(body)).not.toMatch(/dicePolicy|RollTheDice|RNG_QUEUE/);
    expect(requests[1].messages.filter(m => m.role === 'tool').map(m => m.content)).toEqual([
        expect.stringContaining('3d6 ['), expect.stringContaining('Correct the call')]);
    expect(readNarratorToolResults(repository.database, queued.runId)).toHaveLength(2);
});

test('loading the example into combat keeps both tools available and cancellation draws nothing', () => {
    const { cartridgeId } = repository.commitCartridge({ expectedGlobalRevision: 0, mutationId: 'custom-cartridge',
        operation: { type: 'import', cartridge: { format: 'multihog-game-cartridge', version: 1, name: 'Skill game',
            description: '', icon: 'G', payload: { customRng: skillExample() } } } });
    repository.loadCartridge({ chatId: chat.chatId, expectedChatRevision: chat.revision, expectedGlobalRevision: 1,
        expectedCampaignRevision: 1, mutationId: 'load-custom', cartridgeId, groups: ['stateTracker'] });
    repository.commitComponent({ scope: 'campaign', scopeId: chat.chatId, component: 'tracker', expectedRevision: 0,
        mutationId: 'combat', operations: [{ type: 'set', path: 'currentMemo', value: '[COMBAT]\nRound 2\n[/COMBAT]' }] });
    queue();
    const snapshot = repository.getGenerationRun(queued.runId).promptSnapshot;
    const rollDie = jest.fn();
    const tools = createNarratorDiceTools(snapshot, { rollDie });
    expect(Object.keys(tools)).toEqual(['SkillCheck', 'DamageRoll']);
    expect(snapshot.rng).toEqual({});
    const args = { who: 'Mira', formula: '1d6' };
    const toolCall = { id: 'cancel-roll', name: 'DamageRoll', arguments: JSON.stringify(args) };
    expect(() => tools.DamageRoll.execute(args, { job, repository, toolCall, signal: AbortSignal.abort() })).toThrow();
    expect(rollDie).not.toHaveBeenCalled();
    expect(readNarratorToolResults(repository.database, queued.runId)).toEqual([]);
});

test('RNG off suppresses custom tools despite mixed stock flags', () => {
    configure({ customRng: skillExample(), rngEnabled: false });
    queue();
    const snapshot = repository.getGenerationRun(queued.runId).promptSnapshot;
    expect(snapshot.diceTools).toEqual([]);
    expect(snapshot.rng).toEqual({});
    expect(createNarratorDiceTools(snapshot)).toEqual({});
});
