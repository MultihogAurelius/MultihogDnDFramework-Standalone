import { getActiveDatabaseCampaignId, readStateComponent } from '../../state/sqlite-state-store.js';
import { extractCurrentTimeStr } from '../../../memo-processor.js';
import { getTimeOfDayInfo, renderDayNightBadge } from '../../features/day-night.js';

const APPEARANCE_FIELDS = ['enabled', 'trackerTheme', 'lightThemeBrightness', 'statusFooterBgColor', 'statusFooterBgOpacity', 'dayNightCycleEnabled',
    'panelBgImage', 'panelBgImageNight', 'panelBgOverlayStrength',
    'agentPanelBgImage', 'agentPanelBgImageNight', 'agentPanelBgOverlayStrength'];

export function readPanelAppearance() {
    return readStateComponent('global-config', { fields: APPEARANCE_FIELDS });
}

const paintedDayNightBadges = new WeakMap();
const DAYNIGHT_PHASE_CLASSES = ['rt-phase-lateNight', 'rt-phase-dawn', 'rt-phase-morning',
    'rt-phase-midday', 'rt-phase-afternoon', 'rt-phase-sunset', 'rt-phase-night'];

/** Render the explicitly supplied memo (including a local raw-editor preview). Never writes state. */
export function refreshDayNightCycleFromMemo(memoText = '') {
    const settings = readPanelAppearance().value;
    const timeMatch = memoText.match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i);
    const currentTimeStr = timeMatch ? extractCurrentTimeStr(timeMatch[1]) : '';
    const phase = currentTimeStr ? getTimeOfDayInfo(currentTimeStr).phase : '';
    const cycleActive = !!(settings.dayNightCycleEnabled && phase);
    const bgNightPhase = phase === 'night' || phase === 'lateNight';
    for (const panel of document.querySelectorAll('.rpg-tracker-panel')) {
        panel.classList.toggle('rt-daynight-active', cycleActive);
        panel.classList.toggle('rt-bg-night-phase', bgNightPhase);
        for (const cls of DAYNIGHT_PHASE_CLASSES) panel.classList.toggle(cls, cycleActive && cls === `rt-phase-${phase}`);
    }
    const slot = document.getElementById('rt-daynight-badge-slot');
    const badge = cycleActive ? renderDayNightBadge(currentTimeStr) : '';
    if (slot && paintedDayNightBadges.get(slot) !== badge) {
        slot.innerHTML = badge;
        paintedDayNightBadges.set(slot, badge);
    }
}

export function refreshDayNightCycleFromCurrentMemo() {
    const editor = /** @type {HTMLTextAreaElement|null} */ (document.getElementById('rpg-tracker-memo'));
    const memo = editor ? editor.value : getActiveDatabaseCampaignId()
        ? readStateComponent('tracker', { fields: ['currentMemo'] }).value.currentMemo || '' : '';
    refreshDayNightCycleFromMemo(memo);
}

export function scalePanelBackgroundImage(dataUrl, maxDim = 1280) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            let { width, height } = img;
            if (width > maxDim || height > maxDim) {
                const scale = maxDim / Math.max(width, height);
                width = Math.max(1, Math.round(width * scale));
                height = Math.max(1, Math.round(height * scale));
            }
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
                reject(new Error('Canvas unsupported'));
                return;
            }
            ctx.drawImage(img, 0, 0, width, height);
            resolve(canvas.toDataURL('image/jpeg', 0.78));
        };
        img.onerror = () => reject(new Error('Could not load image'));
        img.src = dataUrl;
    });
}

/**
 * CSS url() value from a stored image src (data URL or http(s)).
 * @param {string} src
 * @returns {string}
 */
function cssUrlFromImageSrc(src) {
    if (!src || typeof src !== 'string') return 'none';
    const trimmed = src.trim();
    if (!trimmed) return 'none';
    return `url(${JSON.stringify(trimmed)})`;
}

/**
 * @param {object} settings
 * @param {{ dayKey: string, nightKey: string, strengthKey: string }} keys
 */
export function getPanelBgConfig(settings, keys) {
    const dayRaw = String(settings[keys.dayKey] || '').trim();
    const nightRaw = String(settings[keys.nightKey] || '').trim();
    const daySrc = dayRaw || nightRaw;
    const nightSrc = nightRaw || dayRaw;
    const strength = Math.max(0, Math.min(100, parseInt(String(settings[keys.strengthKey] ?? 55), 10) || 0)) / 100;
    return { daySrc, nightSrc, strength, hasImage: !!(dayRaw || nightRaw) };
}

/** @param {HTMLElement} panel */
function applyPanelBackgroundToElement(panel, config) {
    panel.classList.toggle('rt-has-bg-image', config.hasImage);
    if (config.hasImage) {
        for (const [property, value] of [
            ['--rt-user-bg-image', cssUrlFromImageSrc(config.daySrc)],
            ['--rt-user-bg-image-night', cssUrlFromImageSrc(config.nightSrc)],
            ['--rt-bg-overlay-strength', String(config.strength)],
        ]) {
            if (panel.style.getPropertyValue(property) !== value) panel.style.setProperty(property, value);
        }
    } else {
        panel.style.removeProperty('--rt-user-bg-image');
        panel.style.removeProperty('--rt-user-bg-image-night');
        panel.style.removeProperty('--rt-bg-overlay-strength');
    }
}

/** @param {HTMLElement} panel */
function clearPanelBackgroundOnElement(panel) {
    panel.classList.remove('rt-has-bg-image');
    panel.style.removeProperty('--rt-user-bg-image');
    panel.style.removeProperty('--rt-user-bg-image-night');
    panel.style.removeProperty('--rt-bg-overlay-strength');
}

export const PANEL_BG_TRACKER_KEYS = { dayKey: 'panelBgImage', nightKey: 'panelBgImageNight', strengthKey: 'panelBgOverlayStrength' };
export const PANEL_BG_AGENT_KEYS = { dayKey: 'agentPanelBgImage', nightKey: 'agentPanelBgImageNight', strengthKey: 'agentPanelBgOverlayStrength' };

/**
 * Applies optional user panel backdrops: State Tracker and detached Lorebook Agent use separate images.
 */
export function applyPanelBackgroundToDom(settings = readPanelAppearance().value) {
    const main = document.getElementById('rpg-tracker-panel');
    if (main instanceof HTMLElement) {
        applyPanelBackgroundToElement(main, getPanelBgConfig(settings, PANEL_BG_TRACKER_KEYS));
    }

    const agent = document.getElementById('rpg-tracker-agent');
    if (agent instanceof HTMLElement) {
        if (agent.classList.contains('rt-detached-panel') && agent.parentElement === document.body) {
            applyPanelBackgroundToElement(agent, getPanelBgConfig(settings, PANEL_BG_AGENT_KEYS));
        } else {
            clearPanelBackgroundOnElement(agent);
        }
    }
}

/**
 * Swaps rt-theme-* on tracker panels without clearing other state classes, then
 * re-applies day/night cycle tint/badge when that feature is enabled.
 * @param {string} [newTheme]
 */
export function applyTrackerThemeToDom(newTheme) {
    const settings = readPanelAppearance().value;
    const theme = newTheme || settings.trackerTheme || 'rt-theme-native';
    document.body.classList.toggle('rt-theme-light-active', theme === 'rt-theme-light');
    applyLightThemeBrightnessToDom(settings.lightThemeBrightness);
    applyStatusFooterBackgroundToDom(settings.statusFooterBgColor, settings.statusFooterBgOpacity);

    const swapThemeOn = (/** @type {HTMLElement} */ el) => {
        Array.from(el.classList).filter(c => c.startsWith('rt-theme-')).forEach(c => el.classList.remove(c));
        el.classList.add(theme);
    };

    const mainPanel = document.getElementById('rpg-tracker-panel');
    if (mainPanel) {
        swapThemeOn(mainPanel);
        mainPanel.classList.toggle('is-disabled', !settings.enabled);
    }

    document.querySelectorAll('.rpg-tracker-detached-panel, .rpg-tracker-agent-panel, .rt-adventure-companion-detached').forEach(dp => {
        swapThemeOn(dp);
        if (dp.classList.contains('rpg-tracker-detached-panel')) {
            dp.classList.toggle('is-disabled', !settings.enabled);
        }
    });

    applyPanelBackgroundToDom(settings);
    refreshDayNightCycleFromCurrentMemo();
}

export function applyLightThemeBrightnessToDom(value = 100) {
    const brightness = typeof value === 'number' && Number.isFinite(value)
        ? Math.max(75, Math.min(100, Math.round(value))) : 100;
    const percent = `${brightness}%`;
    document.body.style.setProperty('--rt-light-brightness', percent);
    const slider = /** @type {HTMLInputElement|null} */ (document.getElementById('rpg_tracker_light_brightness'));
    if (slider) slider.value = String(brightness);
    const output = document.getElementById('rpg_tracker_light_brightness_value');
    if (output) output.textContent = percent;
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function applyStatusFooterBackgroundToDom(color = '', opacity = 90) {
    const rawColor = typeof color === 'string' ? color.trim() : '';
    const hasCustomColor = HEX_COLOR_RE.test(rawColor);
    const normalizedOpacity = typeof opacity === 'number' && Number.isFinite(opacity)
        ? Math.max(0, Math.min(100, Math.round(opacity))) : 90;

    if (hasCustomColor) {
        const r = parseInt(rawColor.slice(1, 3), 16);
        const g = parseInt(rawColor.slice(3, 5), 16);
        const b = parseInt(rawColor.slice(5, 7), 16);
        const alpha = normalizedOpacity / 100;
        document.body.style.setProperty('--rt-status-footer-bg', `rgba(${r}, ${g}, ${b}, ${alpha})`);
    } else {
        document.body.style.removeProperty('--rt-status-footer-bg');
    }

    const fallbackSwatch = document.body.classList.contains('rt-theme-light-active') ? '#f2f2fc' : '#1d1c2a';
    const colorInput = /** @type {HTMLInputElement|null} */ (document.getElementById('rpg_tracker_status_footer_bg_color'));
    if (colorInput) colorInput.value = hasCustomColor ? rawColor.toLowerCase() : fallbackSwatch;
    const opacityInput = /** @type {HTMLInputElement|null} */ (document.getElementById('rpg_tracker_status_footer_bg_opacity'));
    if (opacityInput) opacityInput.value = String(normalizedOpacity);
    const opacityValue = document.getElementById('rpg_tracker_status_footer_bg_opacity_val');
    if (opacityValue) opacityValue.textContent = `${normalizedOpacity}%`;
    const resetButton = /** @type {HTMLButtonElement|null} */ (document.getElementById('rpg_tracker_status_footer_bg_reset'));
    if (resetButton) resetButton.disabled = !hasCustomColor;
}
