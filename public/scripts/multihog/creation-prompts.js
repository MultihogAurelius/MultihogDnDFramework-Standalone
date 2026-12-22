// Shared by the campaign editor, cartridge payload, client request and queued Tracker plan.
export const CREATION_DEFAULTS = Object.freeze({
    customCreationEnabled: false,
    creationIncludeDocuments: false,
    creationSystemPrompt: 'Preserve established facts and explicit player choices. Include Name in [CHARACTER] when enabled. Follow any supplied formats.\n\n{{customModules}}',
    creationUserPrompt: 'Create a player character for this setting. Fill in missing details creatively.\n{{genre}}\n{{genreRules}}\n{{preferences}}\n{{initialSetup}}\n{{card}}\n{{world}}\n{{mechanics}}\n{{economy}}\n{{time}}',
    creationMechanics: '',
    creationFantasy: '',
    creationRealistic: '',
    creationScifi: '',
    creationHorror: '',
});
export const CREATION_KEYS = Object.freeze(Object.keys(CREATION_DEFAULTS));

const genres = { fantasy: 'creationFantasy', realistic: 'creationRealistic', scifi: 'creationScifi', horror: 'creationHorror' };

// Expand only authored text. A macro inside a name, card, rule value or document stays literal.
export function expandCreationTemplate(template, values) {
    let size = template.length;
    return template.replace(/{{\s*(\w+)\s*}}/g, (original, key) => {
        if (!Object.hasOwn(values, key)) return original;
        const text = String(values[key] ?? '');
        size += text.length - original.length;
        if (size > 1024 * 1024) throw new Error('Character creation template expands beyond one million characters. Shorten it or remove repeated placeholders.');
        return text;
    });
}

export function creationRequest(settings, inputs, blocks) {
    const config = { ...CREATION_DEFAULTS, ...settings };
    const values = {
        name: '', gender: '', age: '', orientation: '', species: '', ethnicity: '', archetype: '',
        traits: '', abilities: '', background: '', appearance: '', additional: '', initialSetup: '', card: '', world: '',
        ...inputs, blocks: blocks.join(', '),
    };
    const fields = { name: 'Name', gender: 'Gender', age: 'Age', orientation: 'Orientation', species: 'Species',
        ethnicity: 'Ethnicity', archetype: 'Archetype', traits: 'Traits', abilities: 'Abilities',
        background: 'Background', appearance: 'Appearance', additional: 'Additional' };
    const preferences = Object.entries(fields).filter(([key]) => values[key])
        .map(([key, label]) => `${label}: ${values[key]}`).join('\n');
    const genre = Object.hasOwn(genres, inputs.genre) ? config[genres[inputs.genre]] : '';
    const prompt = expandCreationTemplate(config.creationUserPrompt, {
        ...values, preferences, mechanics: expandCreationTemplate(config.creationMechanics, values),
        genreRules: expandCreationTemplate(genre, values),
    });
    return [prompt.trim(), `Return only memo blocks with matching opening and closing tags. Enabled creation blocks: ${values.blocks}.`]
        .filter(Boolean).join('\n\n');
}
