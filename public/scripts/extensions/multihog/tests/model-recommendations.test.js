import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const guidanceFiles = [
    'README.md',
    'docs/multihogDnDdoc.md',
    'index.js',
    '../../multihog/help-dialogs.js',
    'renderer.js',
    'adventure-companion.js',
];

describe('model recommendation guidance', () => {
    it('keeps model guidance tentative across all active recommendation surfaces', () => {
        const documentation = readFileSync(new URL('../docs/multihogDnDdoc.md', import.meta.url), 'utf8');
        const lorebookHelp = readFileSync(new URL('../../../multihog/help-dialogs.js', import.meta.url), 'utf8');

        expect(documentation).toContain('choose from your provider\'s current catalog');
        expect(documentation).toMatch(/Narrator \/ GM:.*support function calling/);
        expect(documentation).toMatch(/Lorebook Agent and map agents:.*structured instructions/);
        expect(documentation).toMatch(/Combat Narrator override:.*configure a faster model/);
        expect(lorebookHelp).toContain('treat these as tentative options');

        for (const filename of guidanceFiles) {
            const text = readFileSync(new URL(`../${filename}`, import.meta.url), 'utf8');
            expect(text).not.toContain('GPT-5.6 Luna is now the primary recommendation');
            expect(text).not.toContain('Gemini 3.5 Flash-Lite is probably still the best choice');
            expect(text).not.toContain('recommended tracker model Gemini 3.5 Flash-Lite');
        }

        expect(documentation).toContain('There is no fixed model list');
    });
});
