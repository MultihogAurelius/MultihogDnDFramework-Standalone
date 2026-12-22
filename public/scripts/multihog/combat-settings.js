export const COMBAT_BATCH_SIZE = 1;
export const MAX_COMBAT_BATCH_SIZE = 24;
export const INITIATIVE_MODES = Object.freeze(['stock', 'llm']);
export const DEFAULT_INITIATIVE_MODE = 'stock';

export function combatBatchSize(value) {
    return Number.isSafeInteger(value) && value >= 1 && value <= MAX_COMBAT_BATCH_SIZE ? value : COMBAT_BATCH_SIZE;
}

export function initiativeMode(value) {
    return INITIATIVE_MODES.includes(value) ? value : DEFAULT_INITIATIVE_MODE;
}
