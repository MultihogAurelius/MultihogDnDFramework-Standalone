import { test, expect } from '@jest/globals';
import { buildProviderRequest } from '../src/multihog/provider-dispatch.js';
import { buildDiceToolDefinitions } from '../public/scripts/multihog/dice-tool-contract.js';
import { buildManagedMainPrompt } from '../public/scripts/multihog/managed-main.js';
import { renderDiceToolResult } from '../src/multihog/dice-tools.js';

const fixtures = {
    d20: {}, percent: { diceD100Mode: true, rngToolD20: false, rngToolD100: true },
    legacy: { legacyDiceNaming: true }, mixed: { rngToolD100: true },
    disabled: { rngEnabled: false, rngToolD20: false }, combat: { currentMemo: '[COMBAT]Round 2[/COMBAT]' },
    override: { syspromptSnippetDatabase: [{ id: 'my', origin: 'unlocked_base', baseTag: 'rng_system', scope: 'global', enabled: true, globalEnabled: true, content: 'My dice' }] },
    queue: { diceFunctionTool: false, rngToolD20: false },
};
for (const [name, flags] of Object.entries(fixtures)) test('stock provider contract ' + name, () => {
    const settings = { rngEnabled: true, diceFunctionTool: true, rngToolD20: true, ...flags };
    const tools = buildDiceToolDefinitions(settings);
    const content = buildManagedMainPrompt('<rng_system>Stock queue</rng_system>', settings);
    const { body } = buildProviderRequest({ messages: [{ role: 'system', content }, { role: 'user', content: 'Go' }],
        tools, secrets: { apiKey: 'fixture' }, profile: { provider: 'openai', config: { apiFormat: 'responses', model: 'fixture' } } });
    expect(body).toMatchSnapshot();
});
test('stock outcomes and fallback', () => {
    expect(['1d20', '1d100', 'bad'].flatMap(formula => [true, false].map(isLegacy =>
        renderDiceToolResult({ formula, dc: 5 }, { isLegacy }, () => 4)))).toMatchSnapshot();
});
