import { GAMEPLAY_GLOBAL_PROMPT_DEFAULTS } from '../../public/scripts/multihog/gameplay-prompts.js';
import { MultihogStateError } from './errors.js';

const audiences = { architect: 'Map Architect', updater: 'Map Updater', evolution: 'World Evolution' };
const text = value => typeof value === 'string' ? value.trim() : '';

/** Preserve the original prompt byte-for-byte when no guidance applies. */
export function withWorldInstructions(prompt, settings, siteId, audience) {
    const instructions = settings.worldInstructions;
    const site = siteId && instructions?.sites?.[siteId];
    const guidance = [
        ['Campaign', instructions?.campaign],
        ['Location premise', site?.premise],
        [audiences[audience], site?.[audience]],
    ].filter(([label, value]) => label && text(value));
    if (!guidance.length) return prompt;
    const rule = text(settings.worldInstructionsPrompt) || GAMEPLAY_GLOBAL_PROMPT_DEFAULTS.worldInstructionsPrompt;
    return [prompt, rule, ...guidance.map(([label, value]) => label + '\n' + text(value))].join('\n\n');
}

export function validateWorldInstructions(database, scopeId, instructions, previous) {
    const record = value => value && typeof value === 'object' && !Array.isArray(value);
    const valid = value => typeof value === 'string' && value.length <= 8000;
    if (!record(instructions) || Object.keys(instructions).some(key => !['campaign', 'sites'].includes(key))
        || (instructions.campaign !== undefined && !valid(instructions.campaign))
        || !record(instructions.sites ?? {}) || Object.keys(instructions.sites ?? {}).length > 4096) {
        throw new MultihogStateError('Use plain text up to 8,000 characters per instruction.', 'INVALID_WORLD_INSTRUCTIONS', 400);
    }
    const exists = database.prepare(`SELECT 1 FROM entries e JOIN scope_books s ON s.lorebook_id = e.lorebook_id
        WHERE e.category = 'LOC' AND e.public_id = ? AND s.scope_id = ?`);
    for (const [id, fields] of Object.entries(instructions.sites ?? {})) {
        if (!record(fields) || Object.entries(fields).some(([key, value]) =>
            (key !== 'premise' && !Object.hasOwn(audiences, key)) || !valid(value))) {
            throw new MultihogStateError('Use plain text up to 8,000 characters per location field.', 'INVALID_WORLD_INSTRUCTIONS', 400);
        }
        // A removed location must not block editing unrelated guidance.
        if (JSON.stringify(fields) !== JSON.stringify(previous?.sites?.[id]) && !exists.get(id, scopeId)) {
            throw new MultihogStateError('The selected location is outside this campaign. Reopen Instructions.', 'MAP_SCOPE_CONFLICT', 409);
        }
    }
}
