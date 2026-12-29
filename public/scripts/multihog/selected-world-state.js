let selectedWorld = null;

function normalizeSelection(selection) {
    if (!selection || typeof selection !== 'object') return null;
    const worldId = typeof selection.worldId === 'string' ? selection.worldId.trim() : '';
    const revision = Number(selection.revision);
    if (!worldId || !Number.isInteger(revision) || revision < 1) return null;
    const title = typeof selection.title === 'string' ? selection.title.trim() : '';
    return Object.freeze({ worldId, revision, title });
}

/** Memory-only draft selection shared across the welcome screen's World bar and launch flows. */
export function getSelectedSavedWorld() {
    return selectedWorld;
}

export function setSelectedSavedWorld(selection) {
    selectedWorld = normalizeSelection(selection);
    return selectedWorld;
}

export function clearSelectedSavedWorld() {
    selectedWorld = null;
}

/** Omit UUID/revision clutter when titles are unique; disambiguate duplicates only. */
export function formatFriendlyWorldLabel(world, allWorlds = []) {
    const title = String(world?.title || world?.name || 'Saved world').trim();
    const key = title.toLocaleLowerCase();
    const matches = Array.isArray(allWorlds)
        ? allWorlds.filter(item => String(item?.title || item?.name || '').trim().toLocaleLowerCase() === key).length
        : 0;
    if (matches > 1 && world?.id) return `${title} · ${String(world.id).slice(0, 8)}`;
    return title;
}
