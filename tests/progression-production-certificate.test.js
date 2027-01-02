import { describe, expect, test } from '@jest/globals';
import {
    classifyProductionConfigurationKey, productionConfigurationKeys, productionConfigurationValueMismatches,
    stableSerialize, semanticProjection, providerProfileProjection,
} from '../scripts/transit-progression.js';

describe('production progression certificate', () => {
    test('run-only unknown keys are visible and unclassified', () => {
        const key = 'futureRunOnlySetting';
        const { keys, classifications } = productionConfigurationKeys([key]);
        expect(keys).toContain(key);
        expect(classifications.unclassified).toContain(key);
        expect(classifyProductionConfigurationKey(key, {})).toBe('unclassified');
    });

    test('every scheduler tick preference detects a mutation', () => {
        const { defaults, keys, classifications } = productionConfigurationKeys();
        const actual = Object.fromEntries(keys.map(key => [key, structuredClone(defaults[key])]));
        expect(productionConfigurationValueMismatches(actual, defaults, classifications)).toEqual([]);
        const mutations = {
            mapEvolutionTickScope: 'selected',
            mapEvolutionTickCount: 3,
            mapEvolutionTickRandomize: false,
            mapEvolutionIntervalHoursBySite: { 'LOC:2': 8 },
        };
        for (const [key, value] of Object.entries(mutations)) {
            const classification = classifyProductionConfigurationKey(key, defaults);
            expect(['factory-default', 'site-preference']).toContain(classification);
            const changed = { ...actual, [key]: value };
            expect(productionConfigurationValueMismatches(changed, defaults, classifications)
                .some(row => row.key === key)).toBe(true);
        }
    });

    test('stable hashing sorts objects but preserves arrays and undefined', () => {
        expect(stableSerialize({ b: 2, a: 1 })).toBe(stableSerialize({ a: 1, b: 2 }));
        expect(stableSerialize({ a: undefined })).not.toBe(stableSerialize({}));
        expect(stableSerialize([1, 2])).not.toBe(stableSerialize([2, 1]));
    });

    test('semantic projection maps only declared identities and set-like arrays', () => {
        const context = {
            identityMaps: { chatId: new Map([['random-a', 'chat:fixture']]) },
            profileHashes: new Map([['profile-a', 'hash-a'], ['profile-b', 'hash-b']]),
        };
        expect(semanticProjection({ chatId: 'random-a' }, context)).toEqual({ chatId: 'chat:fixture' });
        expect(semanticProjection({ chatId: 'random-b' }, context)).toEqual({ chatId: 'random-b' });
        expect(semanticProjection({ timestamp: 123 }, context)).toEqual({ timestamp: 123 });
        expect(semanticProjection({ activeWorldKeys: ['WORLD:2', 'WORLD:1'], routerLog: ['second', 'first'] }, context))
            .toEqual({ activeWorldKeys: ['WORLD:1', 'WORLD:2'], routerLog: ['second', 'first'] });
        expect(semanticProjection({ connectionProfileId: 'profile-a' }, context))
            .not.toEqual(semanticProjection({ connectionProfileId: 'profile-b' }, context));
    });

    test('provider projection retains config, secret refs, and nested agent profiles', () => {
        const profile = { id: 'random-id', name: 'Local', provider: 'custom', revision: 4, createdAt: 123,
            config: { model: 'model-a', endpoint: 'http://127.0.0.1:8080/v1/chat/completions' },
            secretRefs: { apiKey: 'api_key_openai' } };
        const projected = providerProfileProjection(profile);
        expect(projected).not.toHaveProperty('id');
        expect(projected).not.toHaveProperty('revision');
        expect(projected).not.toHaveProperty('createdAt');
        expect(stableSerialize(projected)).not.toBe(stableSerialize(providerProfileProjection({
            ...profile, config: { ...profile.config, model: 'model-b' },
        })));
        expect(stableSerialize(projected)).not.toBe(stableSerialize(providerProfileProjection({
            ...profile, secretRefs: { apiKey: 'another_key' },
        })));
        expect(stableSerialize(providerProfileProjection({ ...profile,
            agentProfiles: { mapper: { ...profile, config: { ...profile.config, model: 'agent-model' } } },
        }))).not.toBe(stableSerialize(projected));
    });
});
