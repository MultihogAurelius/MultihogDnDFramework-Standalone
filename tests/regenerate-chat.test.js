import { expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { regenerateCommittedReply } from '../public/scripts/multihog/regenerate-chat.js';
const identity = { state: 'loaded', chatId: 'chat-a' };

for (const mode of ['swipe', 'regenerate']) {
    test(`rejects retired ${mode} without dispatch`, () => {
        const submit = jest.fn();
        const messages = [{ message_id: 'message-a', mes: 'Committed reply', is_user: false }];
        expect(() => regenerateCommittedReply({ mode, messages, identity, submit }))
            .toThrow(expect.objectContaining({ code: 'GENERATION_OPTIONS_UNSUPPORTED' }));
        expect(submit).not.toHaveBeenCalled();
    });
}

test('invalid continuation targets cannot dispatch', () => {
    const submit = jest.fn();
    for (const messages of [[], [{ message_id: 'system-a', is_system: true }], [{ mes: 'Uncommitted' }]]) {
        expect(() => regenerateCommittedReply({ mode: 'continue', messages, identity, submit }))
            .toThrow(expect.objectContaining({ code: 'GENERATION_TARGET_REQUIRED' }));
    }
    expect(submit).not.toHaveBeenCalled();
});
test('Continue captures the assistant UUID without editing committed text', async () => {
    const messages = [{ message_id:'assistant-a',mes:'Existing.' }],submit = jest.fn(async request=>request);
    await expect(regenerateCommittedReply({ mode:'continue',messages,identity,submit }))
        .resolves.toEqual({ source:'continue',mode:'continue',targetMessageId:'assistant-a' });
    expect(messages[0].mes).toBe('Existing.');
    expect(()=>regenerateCommittedReply({ mode:'continue',messages:[{ message_id:'u',is_user:true }],identity,submit }))
        .toThrow(expect.objectContaining({ code:'GENERATION_TARGET_REQUIRED' }));
});
test('failed load and unsupported prompt overrides fail closed without a browser fallback', () => {
    const submit = jest.fn(),messages = [{ message_id:'a' }];
    expect(() => regenerateCommittedReply({ mode:'continue',messages,identity:{ state:'failed' },submit })).toThrow(expect.objectContaining({ code:'LOAD_TOKEN_REQUIRED' }));
    expect(submit).not.toHaveBeenCalled();
});
test('continuation rejects unsupported forced speaker indices', () => {
    const submit = jest.fn();
    for (const force_chid of [0, 12]) {
        expect(() => regenerateCommittedReply({ mode: 'continue', messages: [{ message_id: 'assistant-a' }], identity, submit,
            options: { force_chid } })).toThrow(expect.objectContaining({ code: 'GENERATION_OPTIONS_UNSUPPORTED' }));
    }
    expect(submit).not.toHaveBeenCalled();
});
test('native Continue forwards its trimmed additional instruction', () => {
    const submit = jest.fn();
    regenerateCommittedReply({ mode: 'continue', messages: [{ message_id: 'assistant-a' }], identity, submit,
        options: { quiet_prompt: ' Keep it brief. ', quietToLoud: true } });
    expect(submit).toHaveBeenCalledWith({ source: 'continue', mode: 'continue',
        targetMessageId: 'assistant-a', instruction: 'Keep it brief.' });
});
test('the public Generate entry dispatches continuation before browser prompt composition or mutation', () => {
    const source = fs.readFileSync(new URL('../public/script.js',import.meta.url),'utf8');
    const start = source.indexOf('export async function Generate('),branch = source.indexOf('return regenerateCommittedReply(',start);
    expect(branch).toBeGreaterThan(start);expect(branch).toBeLessThan(source.indexOf('console.log(\'Generate entered\')',start));
    expect(source).not.toContain('option_regenerate');
    const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    expect(html).toContain('id="delete_last_message_btn"');
    expect(html).not.toMatch(/option_regenerate|mes_swipe_picker|class="swipe_(left|right)/);
});
