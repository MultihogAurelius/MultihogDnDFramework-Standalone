import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { AppStateRepository } from '../../../../../src/app-state/repository.js';
import { LorebookRepository } from '../../../../../src/lorebooks/repository.js';
import { ChatStateRepository } from '../../../../../src/chat-state/repository.js';
import { MultihogRepository } from '../../../../../src/multihog/repository.js';
import { composeManualTrackerPlan, validateManualTrackerOptions } from '../../../../../src/multihog/manual-tracker-plan.js';
import { coreRules } from '../../../multihog/progression-guidance.js';

let root, app, lore, chats, state;
afterEach(() => {
    state?.close();
    chats?.close();
    lore?.close();
    app?.close();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = app = lore = chats = state = null;
});

it('freezes only enabled progression documents for an opted-in direct prompt', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-progression-'));
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    app = new AppStateRepository(root);
    lore = new LorebookRepository(root);
    chats = new ChatStateRepository(directories, { importExisting: false });
    state = new MultihogRepository(root);
    const chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Progression', mutationId: 'create' });
    function set(scope, scopeId, component, field, value) {
        state.commitComponent({ scope, scopeId, component, expectedRevision: state.getComponent(scope, scopeId, component).revision,
            mutationId: crypto.randomUUID(), operations: [{ type: 'set', path: field, value }] });
    }
    set('global', 'current', 'global-config', 'progressionLibrary', [
        { id: 'custom', title: 'Custom', content: 'CUSTOM_RULES' },
        { id: 'disabled', title: 'Disabled', content: 'DISABLED_RULES' },
    ]);
    set('campaign', chat.chatId, 'campaign-config', 'progressionSettings',
        { distribution: 'individual', shared: ['core'], actors: { player: { docs: ['custom'] } } });
    expect(state.getComponent('campaign', chat.chatId, 'campaign-config').value.progressionSettings.distribution).toBe('individual');
    const options = { mode: 'direct', instruction: 'Update the memo' };
    const plan = opts => composeManualTrackerPlan(state.database, chat.chatId, validateManualTrackerOptions(opts));
    expect(plan(options).progressionGuidance).toBe('');
    expect(plan(options).system).toContain('XP_TABLE');
    set('campaign', chat.chatId, 'campaign-config', 'modules', { character: true, party: true, xp: false });
    expect(plan(options).system).not.toMatch(/XP_TABLE|5e cumulative XP|XP Floor|PARTY PROGRESSION/);
    set('campaign', chat.chatId, 'campaign-config', 'modules', { character: true, party: true, xp: true });
    set('campaign', chat.chatId, 'campaign-config', 'progressionSettings', { stockProgression: false });
    expect(plan(options).system).toContain('XP Floor');
    expect(plan(options).system).not.toMatch(/XP_TABLE|5e cumulative XP/);
    set('campaign', chat.chatId, 'campaign-config', 'progressionSettings',
        { distribution: 'individual', shared: ['core'], actors: { player: { docs: ['custom'] } } });
    const attached = plan({ ...options, attachProgressionDocs: true });
    expect(attached.progressionGuidance).toContain(coreRules.content);
    expect(attached.progressionGuidance).toContain('CUSTOM_RULES');
    expect(attached.progressionGuidance).not.toContain('DISABLED_RULES');
    set('campaign', chat.chatId, 'campaign-config', 'progressionSettings', { shared: [], actors: {} });
    expect(plan({ ...options, attachProgressionDocs: true }).progressionGuidance).toBe('');
    expect(attached.progressionGuidance).toContain('CUSTOM_RULES');
    expect(() => validateManualTrackerOptions({ ...options, attachProgressionDocs: 'yes' })).toThrow();
    expect(() => validateManualTrackerOptions({ mode: 'update', attachProgressionDocs: true })).toThrow();
});

it('freezes PATCH settings for an opted-in direct prompt and gates collisions', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-patches-'));
    const directories = { root, chats: path.join(root, 'chats'), groupChats: path.join(root, 'group chats'),
        groups: path.join(root, 'groups'), worlds: path.join(root, 'worlds') };
    app = new AppStateRepository(root);
    lore = new LorebookRepository(root);
    chats = new ChatStateRepository(directories, { importExisting: false });
    state = new MultihogRepository(root);
    const chat = chats.createChat({ kind: 'character', ownerKey: 'fixture', name: 'Patches', mutationId: 'create' });
    function set(scope, scopeId, component, field, value) {
        state.commitComponent({ scope, scopeId, component, expectedRevision: state.getComponent(scope, scopeId, component).revision,
            mutationId: crypto.randomUUID(), operations: [{ type: 'set', path: field, value }] });
    }
    const options = { mode: 'direct', instruction: 'Spend one slot' };
    const plan = opts => composeManualTrackerPlan(state.database, chat.chatId, validateManualTrackerOptions(opts));
    expect(plan(options).system).not.toContain('PATCHES FOR THIS TURN');
    expect(plan(options).statDiffEnabled).toBeUndefined();
    const enabled = plan({ ...options, usePatches: true });
    expect(enabled.statDiffEnabled).toBe(true);
    expect(enabled.statDiffCollision).toBe(false);
    expect(enabled.system).toContain('PATCHES FOR THIS TURN');
    set('campaign', chat.chatId, 'tracker', 'currentMemo', '[COMBAT]\nCOMBAT ROUND 1\n[/COMBAT]');
    const inCombat = plan({ ...options, usePatches: true });
    expect(inCombat.statDiffEnabled).toBe(false);
    expect(inCombat.statDiffCollision).toBe(false);
    expect(inCombat.system).not.toContain('PATCHES FOR THIS TURN');
    set('campaign', chat.chatId, 'tracker', 'currentMemo', '[PATCH]\nCustom note\n[/PATCH]');
    const collided = plan({ ...options, usePatches: true });
    expect(collided.statDiffEnabled).toBe(false);
    expect(collided.statDiffCollision).toBe(true);
    expect(collided.system).not.toContain('PATCHES FOR THIS TURN');
    expect(() => validateManualTrackerOptions({ ...options, usePatches: 'yes' })).toThrow();
    expect(() => validateManualTrackerOptions({ mode: 'update', usePatches: true })).toThrow();
});
