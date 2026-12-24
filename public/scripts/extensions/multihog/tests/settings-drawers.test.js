import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const settingsMarkup = readFileSync(new URL('../settings.html', import.meta.url), 'utf8');

function divDepthAt(marker) {
    const beforeMarker = settingsMarkup.slice(0, settingsMarkup.indexOf(marker));
    const tags = beforeMarker.match(/<\/?div(?:\s[^>]*)?>/g) || [];
    return tags.reduce((depth, tag) => depth + (tag.startsWith('</') ? -1 : 1), 0);
}

describe('General & UI settings', () => {
    it('opens Narrator Configuration by default', () => {
        expect(settingsMarkup).toMatch(/<div class="inline-drawer open" id="rpg_narrator_config_block">[\s\S]*?<b>Narrator Configuration<\/b>[\s\S]*?<div class="inline-drawer-content" style="display: block;">/);
    });

    it('keeps every primary section inside the framework drawer', () => {
        const primaryHeaders = [
            '<b>General &amp; UI</b>',
            '<b>Connections &amp; Models</b>',
            '<b>Game Settings</b>',
            '<b>Customization</b>',
            '<b>State Tracker & Modules</b>',
            '<b>Lorebook Agent</b>',
            '<b>Persistent Local Maps</b>',
            '<b>World Progression</b>',
            '<b>Adventure Companion</b>',
        ];
        const expectedDepth = divDepthAt(primaryHeaders[0]);

        expect(primaryHeaders.map(divDepthAt)).toEqual(primaryHeaders.map(() => expectedDepth));
        expect((settingsMarkup.match(/<div(?:\s|>)/g) || []).length)
            .toBe((settingsMarkup.match(/<\/div>/g) || []).length);
    });

    it('keeps Core & Branching and UI Appearance under General & UI and exposes a drawer-free Portraits tab', () => {
        expect(settingsMarkup).toContain('<b>Core &amp; Branching</b>');
        expect(settingsMarkup).toContain('<b>UI Appearance</b>');
        const portraits = '<div id="rpg_portrait_config_block" data-settings-tab="portraits"';
        expect(settingsMarkup).toContain(portraits);
        expect(divDepthAt(portraits)).toBe(divDepthAt('<div class="inline-drawer" id="rpg_connections_models_drawer">'));
    });

    it('groups gameplay drawers separately from customization tools', () => {
        const start = settingsMarkup.indexOf('<b>Game Settings</b>');
        const split = settingsMarkup.indexOf('<b>Customization</b>');
        const end = settingsMarkup.indexOf('<b>State Tracker & Modules</b>');
        const game = settingsMarkup.slice(start, split);
        const tools = settingsMarkup.slice(split, end);
        for (const name of ['Character Progression Settings', 'Combat Settings', 'Narrator Configuration']) {
            const header = '<b>' + name + '</b>';
            expect(game).toContain(header);
            expect(divDepthAt(header)).toBe(divDepthAt('<b>Combat Settings</b>'));
        }
        for (const id of ['rpg_gs_wizard_connection_source', 'rpg_tracker_btn_game_system_wizard',
            'rpg_tracker_btn_manage_game_systems', 'rpg_tracker_btn_control_room', 'rpg_tracker_btn_manage_cartridges']) {
            expect(tools).toContain('id="' + id + '"');
        }
    });

    it('keeps narrator creation available in Core & Branching', () => {
        const generalStart = settingsMarkup.indexOf('<b>General &amp; UI</b>');
        const connectionsStart = settingsMarkup.indexOf('<b>Connections &amp; Models</b>');
        const generalMarkup = settingsMarkup.slice(generalStart, connectionsStart);
        expect(generalMarkup).toContain('id="rpg_tracker_game_master_name"');
        expect(generalMarkup).toContain('id="rpg_tracker_create_game_master_card"');
        const indexSource = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
        expect(indexSource).toContain('createOrSelectGameMasterCard');
        expect(indexSource).toContain("$('#rpg_tracker_create_game_master_card')");
    });

    it('links General & UI to the canonical Map Themes controls', () => {
        const generalStart = settingsMarkup.indexOf('<b>General &amp; UI</b>');
        const connectionsStart = settingsMarkup.indexOf('<b>Connections &amp; Models</b>');
        const generalMarkup = settingsMarkup.slice(generalStart, connectionsStart);
        expect(generalMarkup).toContain('<b>Map Appearance</b>');
        expect(generalMarkup).toContain('id="rpg_open_map_themes"');
        expect(generalMarkup).toContain('managed under Persistent Local Maps');
    });

    it('places Connections & Models immediately after General & UI', () => {
        const general = settingsMarkup.indexOf('<b>General &amp; UI</b>');
        const connections = settingsMarkup.indexOf('<b>Connections &amp; Models</b>');
        const gameSystems = settingsMarkup.indexOf('<b>Game Settings</b>');

        expect(general).toBeGreaterThanOrEqual(0);
        expect(connections).toBeGreaterThan(general);
        expect(gameSystems).toBeGreaterThan(connections);
        const connectionsMarkup = settingsMarkup.slice(connections, gameSystems);
        const modelGuidance = 'Consider a stronger model for combat setup, character creation, and leveling up.';
        const introMarkup = connectionsMarkup.match(/<div class="rt-connections-models-intro">([\s\S]*?)<\/div>/)?.[1];
        expect(introMarkup).toContain('Configure the model connection used by each Multihog feature.');
        expect(introMarkup).toContain('Agents use Main API or a saved SQLite generation profile.');
        expect(introMarkup).toContain(modelGuidance);
    });

    it('provides one central slot for every feature connection', () => {
        [
            'rpg_connection_slot_state_tracker',
            'rpg_connection_slot_combat_initializer',
            'rpg_connection_slot_lorebook_agent',
            'rpg_connection_slot_character_creation',
            'rpg_connection_slot_adventure_companion',
            'rpg_connection_slot_game_system_wizard',
            'rpg_connection_slot_map_architect',
            'rpg_connection_slot_map_runtime',
            'rpg_connection_slot_map_evolution',
            'rpg_connection_slot_world_progression',
            'rpg_connection_slot_portraits',
        ].forEach(id => expect(settingsMarkup).toContain(`id="${id}"`));

        const indexSource = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
        expect(indexSource).toContain('organizeConnectionSettingsUI();');
        expect(indexSource).toContain('initSettingsOverlay(');
        expect(indexSource).not.toContain("settings-stub");
        expect(indexSource).toContain("control: '#rpg_tracker_connection_source'");
        expect(indexSource).toContain("control: '#rpg_tracker_router_source'");
        expect(indexSource).toContain("control: '#rpg_adventure_companion_connection_source'");
        expect(indexSource).toContain("control: '#rpg_gs_wizard_connection_source'");
        expect(indexSource).toContain("control: '#rpg_map_architect_connection_source'");
        expect(indexSource).toContain("control: '#rpg_map_runtime_connection_source'");
        expect(indexSource).toContain("control: '#rpg_map_evolution_connection_source'");
        expect(indexSource).toContain("control: '#rpg_world_connection_source'");
        expect(indexSource).toContain("control: '#rpg_portrait_connection_source'");
        expect(indexSource).not.toContain('rt-connection-recommendation');
        expect(indexSource).toMatch(/key: 'map_evolution'[^\n]+label: 'Map Evolution' \}/);
        expect(settingsMarkup).toContain('id="rpg_connection_apply_all_box"');
        expect(settingsMarkup).toContain('Apply Connection Setup to All');

        const style = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        expect(style).toContain('.rpg-tracker-settings .rt-central-connection-header');
        expect(style).toContain('font-size: 0.88em !important;');
        expect(style).toContain('.rt-connection-category-heading');

        const categoryOrder = [
            'data-connection-category="core"',
            'data-connection-category="maps"',
            'data-connection-category="characters"',
            'data-connection-category="tools"',
        ];
        const categoryPositions = categoryOrder.map((marker) => settingsMarkup.indexOf(marker));
        expect(categoryPositions.every((pos) => pos >= 0)).toBe(true);
        expect([...categoryPositions].sort((a, b) => a - b)).toEqual(categoryPositions);
    });

    it('uses the same chevron across settings drawers and keeps State Tracker utility labels centered', () => {
        expect(settingsMarkup).toContain('<b>Connection Settings</b>');
        expect(settingsMarkup).toContain('<b>Combat Initializer</b>');
        expect(settingsMarkup).toContain('<b>Core Prompt</b>');
        const drawerIconClasses = [...settingsMarkup.matchAll(/class="(inline-drawer-icon [^"]+)"/g)]
            .map(([, classes]) => classes);
        expect(new Set(drawerIconClasses)).toEqual(new Set(['inline-drawer-icon fa-solid fa-circle-chevron-down']));
        const style = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        expect(style).toMatch(/\.rpg-tracker-settings \.inline-drawer-toggle > \.inline-drawer-icon\s*\{\s*transform: rotate\(-90deg\);/);
        expect(style).toMatch(/\.rpg-tracker-settings \.inline-drawer\.open > \.inline-drawer-toggle > \.inline-drawer-icon\s*\{\s*transform: rotate\(0deg\);/);
        expect(style).toContain('.rpg-tracker-settings .rt-centered-drawer-header');
        expect(style).toContain('justify-content: center;');
        expect(style).toContain('right: 14px;');
    });

    it('keeps portrait-specific drawers and the emergency purge within the Portraits tab', () => {
        const portraitsStart = settingsMarkup.indexOf('data-settings-tab="portraits"');
        const gameSystemsStart = settingsMarkup.indexOf('<b>Game Settings</b>');
        const portraitsMarkup = settingsMarkup.slice(portraitsStart, gameSystemsStart);

        expect(portraitsMarkup).toContain('<b>Portraits LLM Connection</b>');
        expect(portraitsMarkup).toContain('<b>Portrait and Location Image Styles</b>');
        expect(portraitsMarkup).toContain('<b>Portrait Prompt Templates</b>');
        expect(portraitsMarkup).toContain('id="rpg_portrait_prompt_presets_container"');
        expect(portraitsMarkup).toContain('id="rpg_portrait_prompt_preset_save_btn"');
        expect(portraitsMarkup).toContain('id="rpg_tracker_purge_all_portraits"');
        expect(portraitsMarkup).toContain('id="rpg_tracker_portrait_use_story_lookback"');
        expect(portraitsMarkup).toContain('id="rpg_tracker_portrait_story_lookback"');
        expect(portraitsMarkup.indexOf('Portrait and Location Image Styles'))
            .toBeLessThan(portraitsMarkup.indexOf('<b>Portrait Prompt Templates</b>'));
        expect(portraitsMarkup).not.toContain('<b>Portrait Prompt Presets</b>');
        expect(portraitsMarkup).toContain('load it into the <b>Portrait Prompt Templates</b> below');
        expect(portraitsMarkup).toContain('Save Setup to Library');
    });

    it('mirrors every Adventure Companion option and gives it a dedicated connection', () => {
        const companionStart = settingsMarkup.indexOf('<b>Adventure Companion</b>');
        const companionMarkup = settingsMarkup.slice(companionStart);

        expect(companionMarkup).toContain('Open Adventure Companion with the <b>CHAT</b> button at the top of the State Tracker. It can help with your adventure when <b>Tutorial Mode</b> is enabled, getting you to grips with the extension.');
        expect(companionMarkup).toContain('Otherwise, it\'s there if you just feel like chatting about your adventure or brainstorm, etc.');
        expect(companionMarkup).toContain('You can also ask it to make changes in the State Tracker, Lorebook Agent, or Map Updater, and it can take actions for you if you ask it to (by typing messages or making CYOA mode choices for you.)');

        [
            'rpg_adventure_companion_tutorial_mode',
            'rpg_adventure_companion_lookback',
            'rpg_adventure_companion_lookback_all',
            'rpg_adventure_companion_inject_lore',
            'rpg_adventure_companion_inject_memo',
            'rpg_adventure_companion_inject_map',
            'rpg_adventure_companion_connection_source',
            'rpg_adventure_companion_connection_profile',
            'rpg_adventure_companion_completion_preset',
        ].forEach((id) => expect(companionMarkup).toContain(`id="${id}"`));
    });

    it('omits the retired help drawer', () => {
        expect(settingsMarkup).not.toContain('<b>Multihog Help</b>');
    });

    it('places Persistent Maps directly below Lorebook Agent', () => {
        const agentStart = settingsMarkup.indexOf('<b>Lorebook Agent</b>');
        const mapStart = settingsMarkup.indexOf('<b>Persistent Local Maps</b>');
        const worldStart = settingsMarkup.indexOf('<b>World Progression</b>');

        expect(agentStart).toBeGreaterThanOrEqual(0);
        expect(mapStart).toBeGreaterThan(agentStart);
        expect(worldStart).toBeGreaterThan(mapStart);
        expect(settingsMarkup.indexOf('<b>Map Architect</b>')).toBeGreaterThan(mapStart);
        expect(settingsMarkup.indexOf('<b>Architect Prompt</b>')).toBeLessThan(0);
    });

    it('places editable map themes at the bottom of Persistent Maps', () => {
        const mapStart = settingsMarkup.indexOf('<b>Persistent Local Maps</b>');
        const evolutionStart = settingsMarkup.indexOf('<b>Map Evolution</b>', mapStart);
        const themesStart = settingsMarkup.indexOf('<b>Map Themes</b>', mapStart);
        const worldStart = settingsMarkup.indexOf('<b>World Progression</b>');
        const mapMarkup = settingsMarkup.slice(mapStart, worldStart);

        expect(themesStart).toBeGreaterThan(evolutionStart);
        expect(themesStart).toBeLessThan(worldStart);
        expect(mapMarkup).toContain('id="rpg_map_theme_preset"');
        expect(mapMarkup).toContain('id="rpg_map_theme_load"');
        expect(mapMarkup).toContain('id="rpg_map_theme_save"');
        expect(mapMarkup).toContain('id="rpg_map_theme_delete"');
        expect(mapMarkup).toContain('id="rpg_map_theme_colors"');
        expect(mapMarkup).toContain('id="rpg_map_theme_bg_upload"');
        expect(mapMarkup).toContain('id="rpg_map_theme_bg_clear"');
        expect(mapMarkup).toContain('id="rpg_map_theme_bg_url"');
        expect(mapMarkup).toContain('id="rpg_map_theme_bg_overlay"');
    });

    it('places Adventure Companion directly below World Progression', () => {
        const worldStart = settingsMarkup.indexOf('<b>World Progression</b>');
        const companionStart = settingsMarkup.indexOf('<b>Adventure Companion</b>');

        expect(worldStart).toBeGreaterThanOrEqual(0);
        expect(companionStart).toBeGreaterThan(worldStart);
        expect(settingsMarkup.indexOf('<b>Lorebook Agent</b>')).toBeLessThan(worldStart);
    });

    it('groups the animation toggles in UI Appearance', () => {
        const appearance = settingsMarkup.indexOf('<b>UI Appearance</b>');
        const background = settingsMarkup.indexOf('id="rpg_tracker_panel_bg_block"', appearance);
        const markup = settingsMarkup.slice(appearance, background);
        expect(markup).toContain('id="rpg_tracker_animate_hp_bars"');
        expect(markup).toContain('id="rpg_tracker_animate_all_custom_bars"');
        expect(markup).toContain('id="rpg_tracker_npc_rel_toast"');
        expect(settingsMarkup).not.toContain('âˆ’value');
    });

    it('places status footer background controls in UI Appearance', () => {
        const appearance = settingsMarkup.indexOf('<b>UI Appearance</b>');
        const footerBlock = settingsMarkup.indexOf('id="rpg_tracker_status_footer_bg_block"', appearance);
        const fontBlock = settingsMarkup.indexOf('id="rpg_tracker_font_size"', appearance);
        expect(footerBlock).toBeGreaterThan(appearance);
        expect(fontBlock).toBeGreaterThan(footerBlock);
        const markup = settingsMarkup.slice(footerBlock, fontBlock);
        expect(markup).toContain('id="rpg_tracker_status_footer_bg_color"');
        expect(markup).toContain('id="rpg_tracker_status_footer_bg_opacity"');
        expect(markup).toContain('id="rpg_tracker_status_footer_bg_reset"');
    });

    it('aligns nested settings accordions flush-left and consolidates State Tracker module actions', () => {
        const style = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        expect(style).toContain('.rt-settings-overlay .rt-so-panel .inline-drawer .inline-drawer');
        expect(style).toContain('margin-left: 0;');
        expect(style).toContain('width: 100%;');
        expect(style).toContain('box-sizing: border-box;');
        expect(style).toContain('gap: 6px;');

        expect(settingsMarkup).toContain('class="rt-st-module-actions-primary"');
        expect(settingsMarkup).toContain('class="rt-st-module-actions-secondary"');
        const secondaryStart = settingsMarkup.indexOf('class="rt-st-module-actions-secondary"');
        const secondaryEnd = settingsMarkup.indexOf('</div>', secondaryStart);
        const secondaryMarkup = settingsMarkup.slice(secondaryStart, secondaryEnd);
        [
            'id="rpg_tracker_export_all_modules"',
            'id="rpg_tracker_import_modules"',
            'id="rpg_tracker_btn_reset_all_prompts"',
            'id="rpg_tracker_delete_all_custom_modules"',
        ].forEach(id => expect(secondaryMarkup).toContain(id));
    });
});
