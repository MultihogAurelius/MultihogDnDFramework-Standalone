import { normalizeCalendarDates } from '../../multihog/calendar-date.js';
/** Dedicated default prompt for location-centric macro simulation. */
export const DEFAULT_WORLD_PROGRESSION_SYSTEM_PROMPT = `You are the World Currents Engine, a macro simulator for an RPG world's off-screen development.

The report covers the in-world period: **{periodLabel}**

Your job is to supply **background macro gravity**, not a local summary. World Evolution and the GM already handle ground-level events, buildings, local objects, and village minutiae—do NOT recap, re-describe, or swallow what they are doing. Instead, introduce or shift 1–2 non-granular macro pressures per designated location that local simulation can react to, alongside world-scale currents active everywhere.

You receive dossiers for designated locations for context and continuity. Treat all entity, building, and sub-location facts as read-only constraints: never simulate, advance, relocate, injure, kill, recruit, or change any named NPC, creature, object, building, map asset, or party member.

## RULES
1. **Strict length budget:**
   - Each \`## <Location Name>\` section: **1–2 short paragraphs, up to 120 words.**
   - \`## Wider Currents\`: **1–2 short paragraphs, up to 130 words.**
   - Write plain, clipped, concrete reporting prose. Avoid literary throat-clearing, rhetorical reframing, or essay-style padding.
2. **Macro gravity, not local recap:** For each designated location, focus on **1–2 active directional pressures** (e.g., supply bottlenecks, trade shifts, external scrutiny, seasonal/weather strain, regional spillover, civic drift, scarcity, disease, migration). Do not audit every domain, do not break a location down building-by-building, and do not re-narrate local incidents, notices, tools, or recent scenes already in the dossier.
3. **Leave local realization open:** Never prescribe specific areas, rooms, encounters, patrol layouts, remedies, or asset deltas. Provide directional pressure and let World Evolution and the GM decide how locals respond.
4. **Wider Currents must travel:** \`## Wider Currents\` is always active—even on open roads and in wilderness—and must not merely clone one settlement's local plot onto the entire region. Favor forces that affect travelers, wild country, and settlements alike (weather/seasonal shifts, fauna or migration, road traffic, regional scarcity, troop/institutional movement, spreading rumors).
5. **Non-linear causality:** Build on prior conditions without assuming automatic escalation or arbitrary oscillation. Trends may intensify, hold, plateau, fracture, backfire, fade, or reverse when an intelligible macro cause warrants it. Respect geography, travel speed, and institutional reach.
6. **Player actions are off-screen causes, not subjects:** Reflect only their macro aftershocks without retelling scenes.
7. **Format:** Write exactly one \`## <Location Name>\` section for each designated location (using the exact supplied spelling), followed by exactly one \`## Wider Currents\` section. Use only these headings. Output only the report—no JSON, no map operations, no preamble.`;

export const DEFAULT_WORLD_PROGRESSION_RUNTIME_PROMPT = `## LOCATION-CENTRIC RUNTIME CONTRACT (AUTHORITATIVE)
- Use one "## <Location Name>" heading per designated location with exact spelling, then one "## Wider Currents". Use only these headings.
- Each section is 1–2 short paragraphs, with a 120-word maximum per location and a 130-word maximum for Wider Currents.
- Give each location 1–2 directional macro pressures. Use entity and sub-location facts as read-only constraints. Do not change individual subjects, recap local events, or decide encounters or map changes.
- Keep Wider Currents relevant to travel, wilderness, and settlements. Build causally on prior conditions and leave several plausible local responses open to the GM and World Evolution.

## PROGRESSION ACROSS REPORTS
- Silently compare each section with its own latest available account. Locations may skip reports. With no prior account, establish a baseline from the supplied context. Treat earlier forecasts and rumors as uncertain.
- Advance a pressure as far as the elapsed time and known causes allow. Lead with the concrete consequence for this period. What became possible, harder, cheaper, or unnecessary, and for whom? For example, diverted freight can ease congestion at the origin while raising transport costs inland.
- Revisit an earlier prediction when relevant. Show what brought it about, delayed it, or made it obsolete. Allow adaptation, recovery and resolution. Retire spent pressures unless their consequences still matter.
- If conditions hold, briefly explain what sustains the balance and its practical effect. One sentence is enough. Never force a new incident or fill space by repeating a forecast.
- In Wider Currents, select the most consequential regional shift or persistent constraint. Trace how its effects differ across routes or regions. Omit recurring background lists and stock closing lines.`;

/** Runtime authority is not optional, even when the campaign supplies its own style prompt. */
export function composeWorldProgressionSystemPrompt(settings, periodLabel, instruction = '', drift = []) {
    let prompt = String(settings.worldProgressionSystemPrompt || DEFAULT_WORLD_PROGRESSION_SYSTEM_PROMPT)
        .replace(/\{periodLabel\}/g, periodLabel).replace(/\{wordTarget\}/g, '600');
    if (settings.useDdMmYyFormat) {
        prompt = normalizeCalendarDates(prompt.replace(/DD\/MM\/YYYY/gi, 'DD MMM YYYY'));
        prompt += '\n\n## DATE FORMAT RULE\nUse DD MMM YYYY for calendar dates (e.g. 01 Jan 2026).';
    }
    const runtimeRules = settings.worldProgressionRuntimePrompt === undefined
        ? DEFAULT_WORLD_PROGRESSION_RUNTIME_PROMPT
        : String(settings.worldProgressionRuntimePrompt || '').trim();
    if (runtimeRules) prompt += `\n\n${runtimeRules}`;
    if (instruction.trim()) prompt += `\n\n## EXTRA INSTRUCTIONS FOR THIS RUN\n${instruction.trim()}`;
    if (drift.length) prompt += renderExternalDrift(drift);
    return prompt;
}

const developmentGuide = {
    Continuity: 'Maintain the broad equilibrium. Describe only a practical effect or what sustains it. One sentence is enough.',
    Intensification: 'Give an existing process more momentum, reach, or influence in its current direction, whatever that direction is.',
    Adaptation: 'Materially change how an established collective or system functions in response to prevailing conditions.',
    Improvement: 'Make an established condition more favorable by easing a constraint, restoring capacity, or opening an opportunity.',
    Deterioration: 'Make an established condition less favorable with an observable consequence.',
    Resolution: 'Bring an established pressure, process, or uncertainty to a conclusion. Only its consequences may remain active.',
    Reversal: 'Change the direction of an established trend for an intelligible cause.',
    Transformation: 'Qualitatively change the nature, function, or significance of an established condition.',
    Emergence: 'Introduce a plausible development meaningfully distinct from the existing dominant pressures.',
    Disruption: 'Depart consequentially from the prevailing equilibrium. This may create opportunity or reorganization.',
};

function renderExternalDrift(drift) {
    const instructions = drift.map(({ scope, elapsedHours, forced, development, magnitude, domain, origin }, i) =>
        `${i + 1}. ${JSON.stringify(scope)} (elapsed hours: ${elapsedHours}${forced ? '; manual override' : ''}) — ${development}`
        + [magnitude, domain, origin].filter(Boolean).map(value => ` | ${value}`).join('')).join('\n');
    const meanings = [...new Set(drift.map(row => row.development))]
        .map(outcome => `- ${outcome}: ${developmentGuide[outcome]}`).join('\n');
    return `\n\n## EXTERNALLY DETERMINED WORLD DEVELOPMENTS (AUTHORITATIVE)
Use the assigned result as each section's focus, overriding any earlier request for a fixed number of active pressures or constant change. Every result except Continuity requires an actual change during this reporting period. A forecast, rumor, warning, or intention alone is insufficient. A manual override allows a change to become apparent at the current instant.
Use canon, plausible causes, and each scope's elapsed time. Magnitude is relative: Minor is limited but observable, Moderate affects actual opportunities or constraints, Significant changes the prevailing situation, and Exceptional has unusually lasting implications. A domain guides the subject; when absent, choose a suitable subject. Setting-defined phenomena are processes established by this world's premises. Origin is relative to the scope: Internal starts within it, External starts beyond it within established reach, Interaction combines existing conditions, Delayed consequence follows a past development, and Independent occurrence can arise outside dominant pressures.
Try an active pressure, then a secondary or dormant condition, then a plausible background process. Only if necessary, relax domain or origin, then reduce magnitude, then use the closest causally compatible development. Preserve canon, temporal and geographic plausibility, and all authority boundaries. Never invent unsupported world mechanics.
Connect scopes when plausible and realize each result independently, even when they share a cause. Keep Wider Currents broader than any one location. Keep completed developments, active pressures, emerging conditions, forecasts, and unverified claims distinct. Omit spent pressures and unchanged background unless their consequences matter.
Write natural in-world prose without roll terminology or instructions. If you had to relax a requirement, append one final line per relaxation using [WORLD_DRIFT_FALLBACK <scope number> <domain|origin|magnitude|development>]. These lines are metadata outside the report.

${instructions}

${meanings}`;
}
