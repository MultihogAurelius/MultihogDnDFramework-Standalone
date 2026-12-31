import { STOCK_CREATION, creationRequest } from '../../../multihog/creation-prompts.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const rendererSource = readFileSync(new URL('../renderer.js', import.meta.url), 'utf8');
const creatorSource = readFileSync(new URL('../character-creator.js', import.meta.url), 'utf8');

describe('Character Creator fields', () => {
    it('exposes Orientation to the right of Age, with a relationship-system help tip', () => {
        expect(rendererSource).toContain('id="rt-cr-orientation"');
        // Field must sit after Age in the same Name/Gender/Age row.
        const ageIdx = rendererSource.indexOf('id="rt-cr-age"');
        const orientIdx = rendererSource.indexOf('id="rt-cr-orientation"');
        expect(ageIdx).toBeGreaterThan(-1);
        expect(orientIdx).toBeGreaterThan(ageIdx);
        expect(rendererSource).toContain('Needed for the relationship system and CYOA romantic options');
        expect(creatorSource).toContain('orientationVal');
        expect(creatorSource).toContain('Sexual Orientation:');
        expect(creatorSource).toContain("setVal('#rt-cr-orientation'");
    });

    it('only requests an Abilities preference when the [ABILITIES] module is enabled', () => {
        const prompt = abilities => creationRequest({ modules: { character: true, abilities } }, { level: 1, genre: 'fantasy' });
        expect(prompt(true)).toMatch(/^Abilities:/m);
        expect(prompt(false)).not.toMatch(/^Abilities:/m);
    });

    it('preserves custom wording while respecting disabled modules', () => {
        expect(STOCK_CREATION.stockCreationUserPrompt).toContain('Preserve all explicit player wording, custom fields and mechanical exceptions');
        expect(STOCK_CREATION.stockCreationUserPrompt).toContain('do not fall back to a generic D&D template');
        expect(STOCK_CREATION.stockCreationUserPrompt).toContain('it is disabled — do NOT output that block or its concept');
    });

    it('lets anachronistic characters keep their own gear instead of world-era equivalents', () => {
        const prompt = creationRequest(
            { modules: { character: true, inventory: true } },
            { name: 'T-800', archetype: 'Infiltrator', genre: 'fantasy', level: 14, world: 'Medieval Tristram' },
        );
        expect(prompt).toContain('The character determines its own gear, items, weapons, armor, and proficiencies');
        expect(prompt).toContain('do NOT reskin, downgrade, or replace it with world-era equivalents');
        expect(prompt).toContain('CHARACTER-FIRST GEAR');
        expect(prompt).toContain("NEVER override the starting level, explicit player preferences, Initial Setup instructions, or the character's own identity, gear, technology, and proficiencies");
        expect(STOCK_CREATION.stockCreationRealistic).toContain('anachronistic or cross-genre character');
        expect(STOCK_CREATION.stockCreationScifi).toContain('anachronistic or cross-genre character');
        expect(STOCK_CREATION.stockCreationHorror).toContain('anachronistic or cross-genre character');
    });

    it('renders the visible stock templates and honors selective edits and empty overrides', () => {
        const settings = { modules: { character: true, inventory: true, abilities: true, spells: true, time: true, xp: true } };
        const inputs = { name: 'Aster', genre: 'realistic', level: 3, gearTier: 'auto' };
        const stock = creationRequest(settings, inputs);
        expect(stock).toContain('Class:');
        expect(stock).toContain('Hit Dice (HD)');
        expect(stock).toContain('Firearms on new gear');
        expect(stock).not.toContain('{{');
        const edited = creationRequest({ ...settings, stockCreationRealistic: 'Modern setting', stockCreationCombat: '',
            stockCreationMechanics: 'Use {{name}} and {{combatGuide}}', stockCreationLevelRules: '' }, inputs);
        expect(edited).toContain('Modern setting');
        expect(edited).toContain('Use Aster');
        expect(edited).not.toMatch(/Firearms|STARTING LEVEL|Hit Dice \(HD\)/);
        const replacement = creationRequest({ ...settings, stockCreationUserPrompt: 'Name {{name}}' },
            { ...inputs, name: '{{mechanics}}' });
        expect(replacement).toContain('Name {{mechanics}}');
        expect(replacement).not.toMatch(/Firearms|Level|Class:|Hit Dice/);
    });

    it('labels the CHARACTER header control Create PC Card', () => {
        expect(rendererSource).toContain('class="rt-char-to-persona-btn"');
        expect(rendererSource).toContain('Create PC Card');
        const btnBlock = rendererSource.slice(
            rendererSource.indexOf('class="rt-char-to-persona-btn"'),
            rendererSource.indexOf('class="rt-char-to-persona-btn"') + 500,
        );
        expect(btnBlock).not.toMatch(/>\s*👤\s*</);
    });

    it('keeps the main creator boxes free of example placeholders', () => {
        const ids = [
            'rt-cr-name',
            'rt-cr-gender',
            'rt-cr-age',
            'rt-cr-orientation',
            'rt-cr-species',
            'rt-cr-ethnicity',
            'rt-cr-background',
            'rt-cr-appearance',
        ];

        for (const id of ids) {
            const input = rendererSource.match(new RegExp(`<input id="${id}"[^>]*>`))?.[0];
            expect(input, `missing ${id}`).toBeTruthy();
            expect(input).not.toContain('placeholder=');
        }
    });
});
