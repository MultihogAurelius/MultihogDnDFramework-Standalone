import { expect, it, vi } from 'vitest';
vi.mock('../../../../script.js', () => ({ getRequestHeaders: () => ({}) }));
import { readAgentConnection, readGenerationConfiguration } from '../../../multihog/generation-configuration.js';
import { AGENT_CONNECTION_BINDINGS } from '../../../generation-client.js';

it('reads only the chosen agents connection fields and omits maxTokens override for map agents', () => {
    const mapAgents = new Set(['map-architect', 'map-updater', 'map-evolution', 'spatial-agent']);
    for (const [kind, keys] of Object.entries(AGENT_CONNECTION_BINDINGS)) {
        const read = vi.fn((_component, { fields }) => ({ scopeId: 'current', value: { [keys[0]]: 'profile',
            [keys[1]]: kind + '-profile', [keys[2]]: 'Preset', ...(fields.length === 4 ? { [fields.at(-1)]: 12345 } : {}) } }));
        expect(readAgentConnection(kind, { read })).toEqual({ connectionSource: 'profile', connectionProfileId: kind + '-profile',
            completionPresetId: 'Preset', maxTokens: mapAgents.has(kind) ? 0 : 12345 });
        expect(read.mock.calls[0][1].fields).toHaveLength(mapAgents.has(kind) ? 3 : 4);
        expect(read.mock.calls[0][1].fields.slice(0, 3)).toEqual(keys);
    }
});
it('captures generation bindings and combat memo from owning component views', () => {
    const read = vi.fn((component, options) => ({ scopeId: component === 'global-config' ? 'current' : options.chatId,
        value: component === 'global-config' ? { enabled: true, combatProfileAutoSwitch: true, routerConnectionProfileId: 'lore' }
            : { currentMemo: '[COMBAT]Round 1[/COMBAT]' } }));
    const settings = readGenerationConfiguration({ read, identity: () => ({ state: 'loaded', chatId: 'captured' }) });
    expect(settings).toMatchObject({ enabled: true, routerConnectionProfileId: 'lore', currentMemo: '[COMBAT]Round 1[/COMBAT]' });
    expect(Object.isFrozen(settings)).toBe(true);
    expect(read.mock.calls[1]).toEqual(['tracker', { chatId: 'captured', fields: ['currentMemo'] }]);
    expect(read.mock.calls[0][1].fields).not.toContain('systemPromptTemplate');
    expect(read.mock.calls[0][1].fields).not.toContain('customFields');
});
it('ignores legacy map-agent max token fields and never overrides the connection preset', () => {
    for (const kind of ['map-architect', 'map-updater', 'map-evolution']) {
        const read = vi.fn(() => ({ scopeId: 'current', value: { mapArchitectMaxTokens: 500, mapUpdaterMaxTokens: 500, mapEvolutionMaxTokens: 500 } }));
        expect(readAgentConnection(kind, { read }).maxTokens).toBe(0);
        expect(read.mock.calls[0][1].fields).not.toEqual(expect.arrayContaining(['mapArchitectMaxTokens', 'mapUpdaterMaxTokens', 'mapEvolutionMaxTokens']));
    }
});
it('rejects unloaded or mismatched authority instead of manufacturing a profile snapshot', () => {
    const read = vi.fn(() => ({ scopeId: 'other', value: {} }));
    expect(() => readGenerationConfiguration({ read, identity: () => ({ state: 'failed' }) })).toThrow('loaded generation campaign');
    expect(read).not.toHaveBeenCalled();
    expect(() => readAgentConnection('unknown', { read })).toThrow('Unknown first-party agent');
    expect(() => readAgentConnection('state-tracker', { read })).toThrow('authority is not loaded');
    expect(() => readGenerationConfiguration({ read, identity: () => ({ state: 'loaded', chatId: 'chat' }) })).toThrow('configuration scope changed');
});
