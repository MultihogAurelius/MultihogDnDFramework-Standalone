const mapStages = {
    'tool-start': ['tool', 'Creating a map…'],
    brief: ['progress', 'Preparing the map brief…'],
    topology: ['progress', 'Designing the map layout…'],
    'topology-correction': ['progress', 'Correcting the map layout…'],
    placement: ['progress', detail => detail ? `Populating the map (${detail})…` : 'Populating the map…'],
    'placement-correction': ['progress', detail => detail ? `Correcting map contents (${detail})…` : 'Correcting map contents…'],
    reuse: ['progress', 'Using an existing map…'],
    save: ['progress', 'Saving the map…'],
    'tool-finished': ['finish', 'Map is ready.'],
    'tool-failed': ['error', 'Map creation failed.'],
};
const updaterStages = {
    'updater-classify': ['progress', 'Classifying map changes for this turn…'],
    'updater-hydrate': ['progress', 'Hydrating campaign context for map generation…'],
    'updater-create': ['progress', 'Creating a new area map…'],
    'updater-review': ['progress', 'Reviewing the map against recent events…'],
    'updater-exit': ['progress', 'Checking the site the party just left…'],
    'updater-correction': ['progress', 'Correcting the proposed map changes…'],
    'updater-save': ['progress', 'Saving map updates…'],
    'updater-failed': ['error', detail => detail ? `Map Agent failed: ${detail}` : 'Map Agent hit a transient error; skipped without blocking.'],
    'updater-create-paused': ['error', detail => detail ? `Map creation paused after repeated failures: ${detail}` : 'Map creation paused after repeated failures. Run manually to retry.'],
    'revision-retry': ['error', 'A map input changed during the update. The server will retry with current state.'],
    'revision-failed': ['error', 'A map input changed during the update. The attempted changes were discarded.'],
};
const lorebookStages = {
    'tool-read-entry': ['tool', detail => detail ? `Reading entry: ${detail}` : 'Reading entry…'],
    'tool-grep-lore': ['tool', detail => detail ? `Searching lore: "${detail}"` : 'Searching lore…'],
    'tool-commit': ['tool', detail => detail ? `Committing: ${detail}` : 'Committing changes…'],
};
const toolStages = {
    'tool-start': ['tool', 'Running…'],
    'tool-finished': ['finish', 'Finished.'],
    'tool-failed': ['error', 'Failed.'],
};
const combatInitStages = {
    'combat-batch': ['progress', detail => detail?.trim() || 'Resolving combat…'],
    'batch-fallback': ['error', 'Ambiguous initiative. Using normal resolution.'],
    'tool-start': ['progress', 'Generating combat stats and rolling initiative…'],
    'combat-init': ['progress', 'Generating combat stats and rolling initiative…'],
    'combat-init-retry': ['progress', 'Validating and retrying combat stat blocks…'],
    'tool-finished': ['finish', 'Combat initialized.'],
    'tool-failed': ['error', 'Combat initialization failed.'],
};

export function describeGenerationActivity(activity) {
    const [label, terminalSource, stages] = {
        'map-architect': ['Map Architect', 'map_architect', mapStages],
        'map-updater': ['Map Updater', 'map_updater', updaterStages],
        'lorebook-agent': ['Lorebook Agent', 'lorebook_agent', lorebookStages],
        'lorebook-cleanup': ['Lorebook Cleanup', 'lorebook_agent', lorebookStages],
        'party-recruitment': ['Party Recruitment', null, {
            'tool-start': ['tool', 'Creating companion…'],
            'tool-finished': ['finish', 'Companion joined the party.'],
            'tool-failed': ['error', 'Companion could not join.'],
        }],
        'combat-initializer': ['Combat Initializer', null, combatInitStages],
        dice: ['Dice Roll', null, toolStages],
        'narrator-tool': ['Narrator Tool', null, toolStages],
    }[activity.source] || [];
    if (!stages || !Object.hasOwn(stages, activity.stage)) return null;
    const [type, template] = stages[activity.stage];
    const content = typeof template === 'function' ? template(activity.detail) : template;
    return { source: activity.source, label, terminalSource, type, content };
}

export function latestRunningActivity(run) {
    const activity = (run.activity || []).findLast(item => (run.jobs || []).some(job =>
        job.id === item.jobId && job.status === 'running' && job.attempts === item.attempt));
    return activity ? describeGenerationActivity(activity) : null;
}
