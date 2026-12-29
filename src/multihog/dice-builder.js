import { compileCustomRng, customRollFormat, operations, samples } from '../../public/scripts/multihog/custom-rng.js';
import { newDiceQueue, skillExample } from '../../public/scripts/multihog/dice-presets.js';
import { MultihogStateError } from './errors.js';

export function validateDiceIntent(intent) {
    if (intent?.kind !== 'dice-builder' || Object.keys(intent).some(key => !['kind', 'description'].includes(key))
        || typeof intent.description !== 'string' || !intent.description.trim() || intent.description.length > 4000) {
        throw new MultihogStateError('Describe the dice rules in 1–4000 characters.', 'INVALID_DICE_INTENT', 400);
    }
}

export function buildDicePayload(intent) {
    validateDiceIntent(intent);
    return {
        messages: [{ role: 'system', content: `Design a cartridge RNG. Return only JSON like ${JSON.stringify(skillExample())}.
Prefer one tool, split distinct tasks. Use short one-line descriptions as Narrator instructions.
Expose the results needed for the Narrator's automatic display instructions. Do not duplicate these instructions in the JSON: ${customRollFormat}
Operations with mandatory inputs, extra allowed inputs and selectable result fields: ${JSON.stringify(operations)}.
Any operation can also take who and for. Input examples: ${JSON.stringify(samples)}.
Bindings use mode fixed with value, required with optional name (alias), optional with optional default, or disabled. Exposed inputs may have description.
For check, compare is gte or lte. Set percentage:true only for percentage display. Optional tool strings success and failure label outcomes. Target can be optional for raw totals.
Formulas support standard dice (NdS), Fate/Fudge dice (NdF, faces -1/0/+1), +/- and keep/drop only. Choice weights are nonnegative integers. Faces are repeated strings. Pool counts per-die matches. Explode repeats exact trigger up to cap extra dice. For pre-rolled results use queues alongside or instead of callable tools. Example: ${JSON.stringify({ version: 1, tools: [], queues: [newDiceQueue('D20')] })}.
Up to 4 queues, 1–32 rows each, 1–8 uniquely named columns, 20 dice per formula. Names start with a letter and use letters, digits or underscores. Give one-line consumption instructions. Exhaustion is stop, wrap or tool (set fallback to an enabled callable tool name).
If unsupported return {"unsupported":"specific missing mechanic and how to adjudicate using raw dice"}. Never change distributions.` },
        { role: 'user', content: intent.description }],
        tools: [], policy: { macroExpansion: 'literal', outputCleanup: 'none', providerStreaming: true, resultContract: 'dice-builder-v1' },
    };
}

export function parseDiceDraft(content) {
    try {
        const profile = JSON.parse(content.trim().replace(/^\x60{3}(?:json)?|\x60{3}$/gi, ''));
        if (typeof profile?.unsupported === 'string') throw new Error(profile.unsupported.slice(0, 500));
        compileCustomRng(profile);
        return profile;
    } catch (error) {
        throw new MultihogStateError('Dice draft rejected. ' + error.message, 'INVALID_DICE_DRAFT', 422);
    }
}
