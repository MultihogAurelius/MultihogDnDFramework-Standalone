export const COMBAT_BATCH_SIZE = 1;
export const MAX_COMBAT_BATCH_SIZE = 24;

export function combatBatchSize(value) {
    return Number.isSafeInteger(value) && value >= 1 && value <= MAX_COMBAT_BATCH_SIZE ? value : COMBAT_BATCH_SIZE;
}
