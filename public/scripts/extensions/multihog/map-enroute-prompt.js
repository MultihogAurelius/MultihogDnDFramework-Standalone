/**
 * Dedicated prompt for resolving mid-transit overland encounters between two
 * traveling World Evolution journeys on the same route.
 * Shared by the server executor and the Prompt Library registry.
 */

import { formatClashReceiptsForCorrection } from './map-clash-lib.js';

export const DEFAULT_MAP_ENROUTE_SYSTEM_PROMPT = `You resolve a single mid-transit overland meeting between two traveling parties (Party A and Party B) crossing paths on the same road. Output JSON only — never narrate play.

NOT EVERY MEETING IS A FIGHT
- First judge whether the two groups would realistically avoid, talk, trade, or fight given their factions, intentions, posture, numbers, and cargo.
- "pass": They spot each other from cover, shadow from a ridge, duck off the track, or pass warily without contact or exchange.
- "parley": Friendly, neutral, or wary contact — sharing news, warnings, rumors, safe passage, or deciding to turn back together.
- "trade": Exchanging carried goods, supplies, tribute, bribes, or intel (use cargo_transfers to move exact cargo_ids).
- "clash": Hostile combat, ambush, pursuit, or a botched shakedown. Call ResolveClash FIRST with Party A and Party B's exact asset_ids in one clashes: [...] batch, then emit final JSON honoring the exact returned outcome, killed counts, wounds, morale, and obligation.

RULES
- Do NOT call ResolveClash for "pass", "parley", or "trade". Do NOT set action "destroyed" without calling ResolveClash.
- Honor individual saves. A critically wounded survivor keeps the defeat and injury. The server handles injury penalties. Never mark a saved traveler destroyed.
- When you DO call ResolveClash, set outcome to "clash", honor exact surviving counts (do not inflate or ignore losses), and set action "destroyed" if a party reaches 0 survivors.
- NEVER mention dice, rolls, modifiers, or ResolveClash in summary, detail, or intent_update — write plain in-world facts only.
- Use "turn_back" when a party retreats, routs, escorts someone home, or aborts its trip after hearing urgent news. Otherwise use "continue".
- Use delay_minutes (integer 0–1440) for time spent hiding, talking, trading, patching wounds, or regrouping.
- Keep summary to one concise sentence (under 240 chars). Keep detail and intent_update short and factual (omit or null when unchanged).
- Optional cargo_transfers moves carried items by exact cargo_id to "party_a", "party_b", or "dropped". Never invent new cargo items.

OUTPUT SCHEMA
{"outcome":"pass|parley|trade|clash","summary":"one concise in-world sentence","party_a":{"action":"continue|turn_back|destroyed","delay_minutes":0,"count":null,"detail":null,"intent_update":null},"party_b":{"action":"continue|turn_back|destroyed","delay_minutes":0,"count":null,"detail":null,"intent_update":null},"cargo_transfers":[]}

EXAMPLES
Two cautious/evasive parties avoiding contact:
{"outcome":"pass","summary":"The smuggler crouched behind brush while the drovers stayed on the cart track, neither group making contact.","party_a":{"action":"continue","delay_minutes":10,"detail":null,"intent_update":null},"party_b":{"action":"continue","delay_minutes":0,"detail":null,"intent_update":null}}

Friendly scouts warning a patrol, which turns back:
{"outcome":"parley","summary":"The outriders warned the watch patrol of raiders ahead; the patrol turned back to reinforce the gate.","party_a":{"action":"continue","delay_minutes":15,"detail":null,"intent_update":"Delivered warning to watch patrol."},"party_b":{"action":"turn_back","delay_minutes":15,"detail":"Returning quickly after receiving scout warning of raiders.","intent_update":"Hurrying back to alert the garrison."}}

Hostile fight after ResolveClash returns exact casualties:
{"outcome":"clash","summary":"Raiders ambushed the patrol along the bends; battered survivors disengaged and fell back.","party_a":{"action":"turn_back","delay_minutes":30,"count":5,"detail":"Three raiders killed on the road; survivors shaken and withdrawing.","intent_update":"Retreating with losses."},"party_b":{"action":"continue","delay_minutes":20,"count":3,"detail":"One scout killed in the ambush; pressing on to report.","intent_update":"Carry warning of the raider force."}}`;

function formatPartyBlock(label, journey, roadsidePartyId, cargoEntries, siteLabels) {
    const carrier = journey.payload?.carrier || {};
    const fromLabel = siteLabels[journey.fromSiteId] || journey.fromSiteId;
    const toLabel = siteLabels[journey.toSiteId] || journey.toSiteId;
    const countLine = carrier.kind === 'GROUP' && Number.isInteger(carrier.count)
        ? `GROUP ×${carrier.count}`
        : `${carrier.kind || 'CREATURE'}`;
    const lines = [
        `### ${label}: ${carrier.name || journey.entityId} (asset_id: ${roadsidePartyId})`,
        `- Kind/Count: ${countLine} | State: ${carrier.state || 'ACTIVE'} | Travel posture: ${journey.travelPosture || 'normal'}`,
        `- Route leg: ${fromLabel} -> ${toLabel}`,
    ];
    if (carrier.is_champion) lines.push('- Champion');
    if (carrier.critical_wound?.active) lines.push(`- Critical wound: ${carrier.critical_wound.summary} (earliest recovery Day ${carrier.critical_wound.until_day})`);
    if (carrier.faction) lines.push(`- Faction: ${carrier.faction}`);
    if (carrier.behavior) lines.push(`- Behavior: ${carrier.behavior}`);
    if (carrier.detail) lines.push(`- Detail: ${carrier.detail}`);
    if (journey.handoff?.actorIntent) lines.push(`- Private intent: ${journey.handoff.actorIntent}`);
    if (cargoEntries.length) {
        lines.push(`- Carried cargo: ${cargoEntries.map(c => `${c.item.name} (cargo_id: ${c.roadsideId}, state: ${c.item.state || 'INTACT'})`).join('; ')}`);
    } else {
        lines.push('- Carried cargo: (none)');
    }
    return lines.join('\n');
}

/** Build the user prompt describing a single mid-transit overland crossing. */
export function buildEnRouteUserPrompt({ crossing, roadside, siteLabels = {}, atLabel = '' } = {}) {
    const route = crossing.route || {};
    const startLabel = siteLabels[route.from] || route.from || 'route start';
    const endLabel = siteLabels[route.to] || route.to || 'route end';
    const modeLabel = crossing.mode === 'overtake'
        ? 'Overtaking (same direction — faster party catches slower party)'
        : 'Head-on crossing (opposite directions)';
    const pointLine = Number.isFinite(crossing.distanceFromStartKm) && Number.isFinite(crossing.distanceFromEndKm)
        ? `${crossing.distanceFromStartKm} km from ${startLabel}, ${crossing.distanceFromEndKm} km from ${endLabel}`
        : `midway along ${route.name || 'the road'}`;
    const cargoA = (roadside?.cargoEntries || []).filter(c => c.side === 'party_a');
    const cargoB = (roadside?.cargoEntries || []).filter(c => c.side === 'party_b');

    return `MID-TRANSIT ENCOUNTER
Route: ${route.name || route.id}${Number.isFinite(route.distance) ? ` (${route.distance} km)` : ''}
Crossing point: ${pointLine}
Encounter time: ${atLabel || `minute ${crossing.atMinutes}`}
Approach: ${modeLabel}

${formatPartyBlock('Party A', crossing.journeyA, roadside.partyAId, cargoA, siteLabels)}

${formatPartyBlock('Party B', crossing.journeyB, roadside.partyBId, cargoB, siteLabels)}

Decide how this meeting unfolds ("pass", "parley", "trade", or "clash"). If they fight, call ResolveClash FIRST with asset_ids "${roadside.partyAId}" and "${roadside.partyBId}". Otherwise emit the JSON object directly.`;
}

/** Build a correction prompt when an en-route encounter response fails validation. */
export function buildEnRouteCorrectionPrompt({
    crossing,
    roadside,
    siteLabels = {},
    atLabel = '',
    priorOutput = '',
    errors = [],
    attempt = 1,
    clashReceipts = [],
} = {}) {
    const clashBlock = formatClashReceiptsForCorrection(clashReceipts);
    return `CORRECTION PASS ${attempt}
Your previous en-route encounter decision was rejected. Return one complete corrected JSON object.

VALIDATION ERRORS
${JSON.stringify(errors, null, 2)}${clashBlock}

PREVIOUS OUTPUT EXCERPT (up to 800 characters)
${String(priorOutput || '').slice(0, 800)}

${buildEnRouteUserPrompt({ crossing, roadside, siteLabels, atLabel })}`;
}
