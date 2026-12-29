/**
 * Saved-world lock for Create Adventure world-creation fields.
 *
 * When a saved world is selected in the shared World bar, the world already
 * embeds its premise, calendar, economy, and entities in its maps and Location
 * entries. The world-creation controls are taken away (hidden + disabled),
 * mirroring the [data-genre-picker] treatment, and the generation config
 * neutralizes their values so a restored draft cannot silently feed the
 * import/entity/integration/economy stages.
 */

export const WORLD_CREATION_SELECTOR = '[data-world-creation]';

const WORLD_CREATION_CONTROL_SELECTOR = 'button, select, input, textarea';

/**
 * Hide world-creation hosts and disable their controls while a saved world is
 * loaded. When unlocked, only unhide: re-enabling belongs to the wizard's
 * ordinary render pass (busy locks, calendar refresh, import controls), which
 * runs immediately afterwards through refreshMeta/updateButtons.
 *
 * @param {HTMLElement|null} rootEl onboarding root containing the wizard
 * @param {boolean} locked whether a saved world is selected
 */
export function applyWorldCreationLock(rootEl, locked) {
    const flag = Boolean(locked);
    for (const host of rootEl?.querySelectorAll?.(WORLD_CREATION_SELECTOR) || []) {
        host.hidden = flag;
        if (!flag) continue;
        if (host.matches?.(WORLD_CREATION_CONTROL_SELECTOR)) host.disabled = true;
        for (const control of host.querySelectorAll?.(WORLD_CREATION_CONTROL_SELECTOR) || []) {
            control.disabled = true;
        }
    }
}

/**
 * Effective world-creation inputs for the generation run. While a saved world
 * is loaded every world-creation input is neutralized: no import source, zero
 * entity counts, no economy regeneration, and empty premise/instructions, so
 * stages 2-5 skip and scenario generation stays grounded in the world's own
 * lore catalog (the server falls back to the campaign's existing economy
 * anchor). Fresh-world runs pass their inputs through unchanged.
 */
export function neutralizeWorldCreationInputs({ worldSelected, counts, importInput, includeEconomy, premise, worldInstructions } = {}) {
    if (!worldSelected) {
        return { counts, importInput, includeEconomy, premise, worldInstructions };
    }
    return {
        counts: { LOC: 0, FAC: 0, NPC: 0 },
        importInput: null,
        includeEconomy: false,
        premise: '',
        worldInstructions: '',
    };
}
