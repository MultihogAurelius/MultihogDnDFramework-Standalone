import { MultihogStateError } from './errors.js';
import { preparationRoster } from '../../public/scripts/multihog/spell-preparation.js';
import { guidanceText, resolveSpellPreparationRules } from '../../public/scripts/multihog/progression-guidance.js';
import {
    DEFAULT_SPELL_PREP_ADVISOR_PROMPT,
    DEFAULT_SPELL_PREP_ELIGIBILITY_PROMPT,
    expandPromptTemplate,
} from '../../public/scripts/multihog/gameplay-prompts.js';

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
    const campaignConfig = components['campaign-config'].value || {};
    const settings = campaignConfig.progressionSettings || {};
    const docs = selected.map(actor => {
        const ids = settings.actors?.[actor.id]?.preparationDocs || [];
        const rules = library.filter(doc => ids.includes(doc.id));
        return rules.length ? actor.label + '\n' + guidanceText(rules) : '';
    }).filter(Boolean);
    const prepRules = resolveSpellPreparationRules(campaignConfig);
    const targetBlockInstruction = selected[0]?.player
        ? 'Use the player spell block.'
        : 'Inside those tags include only this companion’s complete Spells: lines, each prefixed Spells: as on the sheet.';
    const task = check
        ? String(campaignConfig.spellPrepEligibilityPrompt ?? DEFAULT_SPELL_PREP_ELIGIBILITY_PROMPT)
        : expandPromptTemplate(String(campaignConfig.spellPrepAdvisorPrompt ?? DEFAULT_SPELL_PREP_ADVISOR_PROMPT), { targetBlockInstruction });
    const context = [prepRules.content, ...docs, 'Roster\n' + selected.map(a => a.label).join('\n'),
        'Sheet\n' + tracker.currentMemo, 'Recent adventure\n' + intent.recent,
        ...(check ? [] : ['Selected caster: ' + intent.actor, 'Prior discussion\n' + intent.history,
            'Latest draft\n' + intent.draft, 'Player request\n' + intent.request])].filter(Boolean);
    return { messages: [{ role: 'system', content: task }, { role: 'user', content: context.join('\n\n') }],
        tools: [], policy: { macroExpansion: 'literal', outputCleanup: 'none' } };
}
