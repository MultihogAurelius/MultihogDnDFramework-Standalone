import { MultihogStateError } from './errors.js';
import { preparationRoster } from '../../public/scripts/multihog/spell-preparation.js';
import { guidanceText, spellPreparationRules } from '../../public/scripts/multihog/progression-guidance.js';

export function validatePreparationIntent(intent) {
    for (const [field, limit] of Object.entries({ actor: 512, request: 4000, history: 16000, draft: 24000, recent: 10000 })) {
        if (typeof intent[field] !== 'string' || intent[field].length > limit) {
            throw new MultihogStateError('Invalid preparation request length.', 'INVALID_PREPARATION_INTENT', 400);
        }
    }
}

export function buildPreparationPayload(intent, _values, _main, { components }) {
    const tracker = components.tracker.value;
    const roster = preparationRoster(tracker);
    const check = intent.kind === 'rest-eligibility';
    const selected = check ? roster : roster.filter(a => a.label === intent.actor);
    if (!check && selected.length !== 1) throw new MultihogStateError('Caster changed.', 'REVISION_CONFLICT', 409);
    const library = components['global-config'].value.progressionLibrary || [];
    const settings = components['campaign-config'].value.progressionSettings || {};
    const docs = selected.map(actor => {
        const ids = settings.actors?.[actor.id]?.preparationDocs || [];
        const rules = library.filter(doc => ids.includes(doc.id));
        return rules.length ? actor.label + '\n' + guidanceText(rules) : '';
    }).filter(Boolean);
    const task = check
        ? `Check every roster member independently for spell preparation after the completed Long Rest. Include the player and all eligible companions. Assume active party members rested together even if the narration names only the player. Exclude anyone benched, absent or explicitly unable to complete the rest.
Under 2014 D&D 5e defaults, Druids, Clerics, Wizards and Artificers prepare spells from class level 1, and Paladins from class level 2. Bards, Rangers, Sorcerers and Warlocks normally keep known spells. Respect multiclass features and explicit sheet, player or campaign overrides.
For example, if a Fire Wizard rests with an active level 1 Druid and a Bard under these defaults, include both the Fire Wizard and the Druid. Full slots and an existing spell selection do not disqualify them.
Return only eligible labels exactly as listed, one per line without bullets, or NONE if nobody qualifies. Do not select spells.`
        : `You are a conversational spellcasting advisor. Help the player understand choices and party synergy. Explain trade-offs briefly, distinguish rulings from rules and respect player preferences. Use only player-visible knowledge. Never reveal secrets or predict hidden encounters.
Answer questions without repeating the draft. When asked for a recommendation, suggest one complete selection with a short rationale and optionally two other directions in prose. Respect the latest edited draft. For an actionable proposal output exactly one [SPELLS] ... [/SPELLS] block with tags on separate lines, no code fences. Preserve the format, counters, cantrips, descriptions, empty rows and unrelated notes. ${selected[0].player ? 'Use the player spell block.' : 'Inside those tags include only this companion’s complete Spells: lines, each prefixed Spells: as on the sheet.'} Never claim to save changes.`;
    const context = [spellPreparationRules.content, ...docs, 'Roster\n' + selected.map(a => a.label).join('\n'),
        'Sheet\n' + tracker.currentMemo, 'Recent adventure\n' + intent.recent,
        ...(check ? [] : ['Selected caster: ' + intent.actor, 'Prior discussion\n' + intent.history,
            'Latest draft\n' + intent.draft, 'Player request\n' + intent.request])];
    return { messages: [{ role: 'system', content: task }, { role: 'user', content: context.join('\n\n') }],
        tools: [], policy: { macroExpansion: 'literal', outputCleanup: 'none' } };
}
