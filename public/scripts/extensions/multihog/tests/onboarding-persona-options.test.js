import './renderer-fixture.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { testExtensionSettings } from './setup.js';

vi.mock('../portrait-storage.js', () => ({
    lookupCustomPortraitSrc: () => '',
}));

import { isOnboardingMemo, renderMemoAsCards } from '../renderer.js';

describe('onboarding Player Card options', () => {
    beforeEach(() => {
        for (const key of Object.keys(testExtensionSettings)) delete testExtensionSettings[key];
    });

    it('offers a campaign Player Card in both setup views', () => {
        const html = renderMemoAsCards('', null, {});

        expect(html).toContain('id="rt-onboarding-player-card-cb"');
        expect(html).not.toContain('id="rt-onboarding-st-persona-cb"');
        expect(html).toContain('id="rt-cr-player-card-cb"');
        expect(html).not.toContain('id="rt-cr-st-persona-cb"');
        expect(html.match(/Create Player Card in Lorebook Agent \(Recommended\)/g)).toHaveLength(2);
        expect(html).not.toContain('Create ST Persona');
        expect(html).not.toContain('Import ST Persona');
        expect(html).not.toContain('Create Persona (Recommended)');
    });

    it('requires a name for Create Character and omits the legacy card importer', () => {
        const html = renderMemoAsCards('', null, {});

        expect(html).toContain('id="rt-quickstart-name" placeholder="Optional — enter, roll, or let AI choose"');
        expect(html).toContain('id="rt-quickstart-roll-name"');
        expect(html.match(/data-archetype="custom" data-name-required="true" disabled/g)).toHaveLength(1);
        expect(html).toContain('title="Roll or enter a character name first">Create Character</button>');
        expect(html).not.toMatch(/data-archetype="persona">/);
        expect(html).not.toContain('data-archetype="pc_import"');
        expect(html).not.toContain('rt-pc-import-panel');

        const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        expect(css).toMatch(/\.rt-random-char-btn:disabled\s*\{[^}]*cursor:\s*not-allowed/);
        expect(css).toMatch(/\.rt-random-char-btn\.is-busy:disabled\s*\{[^}]*cursor:\s*wait/);
    });

    it('includes onboarding help with Adventure Companion link', () => {
        const html = renderMemoAsCards('', null, {});

        expect(html).toContain('<span>Need Help?</span>');
        expect(html).toContain('id="rt-onboarding-open-chat"');
        expect(html).toContain('Adventure Companion');
        expect(html).toContain('Tutorial Mode');
        expect(html.split('<span>Need Help?</span>')[1].split('</details>')[0]).toContain('href="https://discord.gg/df66uFQYU6" target="_blank" rel="noopener noreferrer">Multihog Discord</a>');
        expect(html).not.toContain('SillyTavern Discord');
        expect(html).not.toContain('Hell, head there anyway!');
        expect(html).not.toContain('Need help? Open');
    });

    it('keeps How It Works as system explainers, separate from Need Help', () => {
        const html = renderMemoAsCards('', null, {});
        const headingIndex = html.indexOf('<span>How It Works</span>');
        const noteIndex = html.indexOf('class="rt-onboarding-prompt-backup-note"');
        const howIndex = html.indexOf('class="rt-onboarding-how-it-works"');
        const autoIndex = html.indexOf('Auto-Tracking:');
        const mapEvoIndex = html.indexOf('Map Evolution');
        const setupHeadingIndex = html.indexOf('<span>Setup Guide</span>');
        const helpHeadingIndex = html.indexOf('<span>Need Help?</span>');
        const helpIndex = html.indexOf('class="rt-onboarding-chat-tip"');

        expect(headingIndex).toBeGreaterThanOrEqual(0);
        expect(noteIndex).toBeGreaterThan(headingIndex);
        expect(howIndex).toBeGreaterThan(noteIndex);
        expect(autoIndex).toBeGreaterThan(howIndex);
        expect(mapEvoIndex).toBeGreaterThan(autoIndex);
        expect(setupHeadingIndex).toBeGreaterThan(mapEvoIndex);
        expect(helpHeadingIndex).toBeGreaterThan(setupHeadingIndex);
        expect(helpIndex).toBeGreaterThan(helpHeadingIndex);
        expect(html).toContain('Multihog ships with a D&amp;D-inspired ruleset built for any setting.');
        expect(html).toContain('id="rt-onboarding-open-control-room"');
        expect(html).toContain('Built-In Context Compression (Summaryception):');
        expect(html).toContain('rt-onboarding-open-summaryception');
        expect(html).toContain('id="rt-onboarding-open-worldprog"');
        expect(html).toContain('<span>Recommended Models</span>');
        expect(html).toContain('Model capabilities and pricing change often');
        expect(html).not.toContain('Qwen4-35B-A3B');
        expect(html).toContain('id="rt-onboarding-open-ai-config"');

        // All documentation sections live in collapsed-by-default native <details> drawers
        const drawers = html.match(/<details\b[^>]*class="rt-onboarding-info-drawer"[^>]*>/g) || [];
        expect(drawers).toHaveLength(4);
        for (const tag of drawers) {
            expect(tag).not.toMatch(/\bopen\b/);
        }

        // Onboarding body typography should be upright rather than blanket-italic
        const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        expect(css).toMatch(/\.rt-onboarding-info-drawers\s*\{[^}]*font-style:\s*normal/);
    });

    it('lists Chat Completion API before Function Calling in the Setup Guide', () => {
        const html = renderMemoAsCards('', null, {});
        const setupIndex = html.indexOf('<span>Setup Guide</span>');
        const apiIndex = html.indexOf('Connect Your Narrator:');
        const agentsIndex = html.indexOf('Connect Background Agents:');
        const prefsIndex = html.indexOf('Choose Your Preferences in Narrator Configuration Above');
        const rollIndex = html.indexOf('Roll Your Character:');
        const imageIndex = html.indexOf('Set Up Image Generation (Optional):');

        expect(setupIndex).toBeGreaterThanOrEqual(0);
        expect(apiIndex).toBeGreaterThan(setupIndex);
        expect(agentsIndex).toBeGreaterThan(apiIndex);
        expect(prefsIndex).toBeGreaterThan(agentsIndex);
        expect(rollIndex).toBeGreaterThan(prefsIndex);
        expect(imageIndex).toBeGreaterThan(rollIndex);
        expect(html).toContain('Set context and maximum response limits to values your provider and model support');
        expect(html).toContain('Pre-Seeded Only');
        expect(html).toContain('CreateAreaMap');
        expect(html).toContain('id="rt-onboarding-open-api-connections"');
        expect(html).toContain('id="rt-onboarding-open-connections"');
        expect(html).toContain('id="rt-onboarding-open-image-settings"');
        expect(html).not.toContain('Leave the card fields empty');
    });

    it('omits the inline narrator card creator from the Setup Guide', () => {
        const html = renderMemoAsCards('', null, {});

        expect(html).not.toContain('id="rt-onboarding-create-gm"');
        expect(html).not.toContain('id="rt-onboarding-gm-name"');
        expect(html).toContain('plays like a novel with a single <b>Narrator/Game Master</b>');
    });

    it('links the startup welcome note to the dev blogs in GitHub Discussions', () => {
        const html = renderMemoAsCards('', null, {});

        expect(html).toContain('Welcome to Multihog Simulation Sandbox!');
        expect(html).toContain('href="https://github.com/MultihogAurelius/MultihogDnDFramework-Standalone/discussions"');
        expect(html).toContain('GitHub Discussions</a>');
    });

    it('shows the Multihog Discord invite alongside startup actions', () => {
        const html = renderMemoAsCards('', null, {});

        expect(html).toContain('class="rt-discord-btn" href="https://discord.gg/df66uFQYU6" target="_blank" rel="noopener noreferrer"');
        expect(html).toContain('fa-brands fa-discord');
        expect(html).toContain('class="rt-bmc-btn"');
    });

    it('groups custom setup under Instant Action and keeps fresh campaign controls available to Worlds', () => {
        const html = renderMemoAsCards('', null, {});

        expect(html).not.toContain('Create Adventure');
        expect(html).not.toContain('Other Ways to Begin');
        expect(html).toContain('data-instant-mode="simple" aria-pressed="true"');
        expect(html).toContain('data-instant-mode="advanced" aria-pressed="false"');
        expect(html.match(/id="rt-quickstart-level"/g)).toHaveLength(1);
        expect(html.match(/id="rt-quickstart-name"/g)).toHaveLength(1);
        expect(html).not.toContain('rt-onboarding-custom-instructions');
        expect(html).not.toContain('data-aw-tab=');
        expect(html).not.toContain('rt-aw-entity-progress');
        expect(html).toContain('id="rt-campaign-world"');
        const other = html.slice(html.indexOf('id="rt-onboarding-instant-body"'), html.indexOf('id="rt-char-roll-panel"'));
        for (const id of ['char-class', 'gear-tier', 'starting-circumstances', 'review-mode', 'generate-play']) {
            expect(other).toContain(`id="rt-aw-${id}"`);
        }
        expect(html).not.toContain('(including character)');
        expect(html).toContain('id="rt-aw-date-seg"');
        expect(html).toContain('id="rt-aw-start-date"');
        expect(html).toContain('id="rt-aw-clock-seg"');
        expect(html).toContain('id="rt-aw-start-time"');
        expect(html).toContain('id="rt-aw-create-character"');
    });

    it('keeps onboarding visible when memo only contains an auto-injected [TIME] seed block', () => {
        const timeOnly = '[TIME]\nLast Rest: N/A\nCurrent Time: 08:00 AM, Day 1\n[/TIME]';
        expect(isOnboardingMemo('')).toBe(true);
        expect(isOnboardingMemo(timeOnly)).toBe(true);
        expect(isOnboardingMemo(`${timeOnly}\n\n[CHARACTER]\nName: Aria\n[/CHARACTER]`)).toBe(false);

        // Full render stays on onboarding so the user can still launch Character Creator
        expect(renderMemoAsCards(timeOnly, null, {})).toContain('id="rt-adventure-wizard"');
        // Single-tag TIME render still renders the TIME card
        expect(renderMemoAsCards(timeOnly, 'TIME', {})).toContain('data-tag="TIME"');
    });
});
