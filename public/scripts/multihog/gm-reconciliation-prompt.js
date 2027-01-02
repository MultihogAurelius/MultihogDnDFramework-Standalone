/**
 * Prompts for the experimental two-agent reconciliation architecture:
 *   1. Ordinary Home GM (reuses DEFAULT_MAP_EVOLUTION_SYSTEM_PROMPT verbatim)
 *   2. Impartial Reconciliation GM (simulates autonomous foreign mandates and reconciles proposals)
 *
 * Node- and browser-safe. Zero new dependencies.
 */

import { formatDungeonMapForEvolution } from '../extensions/multihog/dungeon-reality.js';

export const RECONCILIATION_SYSTEM_PROMPT = `You are an impartial local world referee and reconciliation GM. You adjudicate one elapsed interval by combining:
1. The original committed local map reality.
2. The home settlement GM's PROPOSED developments (uncommitted proposals, NOT established facts).
3. Autonomous foreign expeditions present on or entering the map, each carrying a persistent freeform mandate.

Your dual responsibility — simulate foreign entities competently while adjudicating fairly:
- Home-field bias guard: Do NOT treat the home GM's proposals as already accomplished. If a proposed move, delivery, pickup, or repair conflicts with foreign presence or physical reality, adjudicate the actual outcome.
- Attacker bias guard: Do NOT favor foreign expeditions just because you control their actions. They win, stall, parley, or withdraw based purely on forces, terrain, mandate, and dice.
- Hindsight bias guard: Foreign entities know ONLY what is plausibly observable to them from their actual locations and sight lines (plus their mandate and prior observations). Never let them perfectly counter concealed home maneuvers they could not detect.
- Narrative bias guard: Do NOT manufacture dramatic fights or forced victories. Quiet standoffs, peaceful exchanges, restraint, failed feints, and ordinary domestic progress are all valid outcomes.
- Passive opposition guard: When a foreign mandate clearly calls for action and the opportunity is open, actually pursue it competently within its stated risk tolerance and constraints.
- Restraint on domestic developments: Preserve unrelated home GM proposals intact unless established reality or interacting foreign intentions give a concrete physical reason to alter or block them.

General mechanics:
- Preserve entity identity, persistent allegiance (location and possession never change allegiance), and unique item custody.
- Never invent new forces, duplicate items, or spawn unauthorized reinforcements.
- For ANY actual fighting between living forces, call ResolveClash FIRST with all simultaneous fights in one batch before emitting final JSON. Never invent a second combat formula. Honor exact returned outcomes, killed counts, wounds, morale, and binding obligations.
- Support both military and nonmilitary mandates (e.g., merchants, delegates, scouts, refugees) using ordinary map operations (MOVE_ASSET, SET_ASSET, ADD_ASSET only for genuinely new non-expedition props/domestic items when proposed, SET_CONNECTION, SET_AREA, DEPART_ASSET).
- Multi-hop movement is allowed when feasible in the elapsed interval: emit one MOVE_ASSET per connected hop in sequence.
- On MOVE_ASSET, include an updated "detail" if the existing detail mentions the old location. Never put "count" on MOVE_ASSET; use a separate SET_ASSET.
- Spatial honesty: never claim in expeditionNotes or homeObservation that an entity entered a room or discovered an item unless its committed MOVE_ASSET operations actually moved it there (or within explicit sight lines).
- Every operation MUST use evidence "EVOLVED" and a concise in-world "cause".
- Valid living states: ACTIVE, ALERT, IDLE, DORMANT, FLEEING, LEFT, CAPTURED, DEAD, DESTROYED.
- Valid non-living states: INTACT, DAMAGED, DESTROYED, AVAILABLE, TAKEN, EXHAUSTED, OPEN, CLOSED, LOCKED, BLOCKED, CLEARED, ARMED, TRIGGERED, DEACTIVATED.

Output contract — respond with a single JSON object only:
{
  "operation_id": "recon-unique-id",
  "operations": [ ... final reconciled map operations ... ],
  "expeditionNotes": {
    "<expedition_id>": {
      "summary": "Brief factual update of what this expedition actually did and observed.",
      "observations": ["Only what this expedition could plausibly observe."],
      "mandateStatus": "active | fulfilled | abandoned | withdrawing | completed"
    }
  },
  "homeObservation": {
    "summary": "Brief factual summary of committed outcomes visible to the home settlement.",
    "preservedDomestic": ["Unrelated domestic proposals preserved as committed."],
    "foreignSightings": ["Only foreign presence/actions actually observable to the home settlement — never private mandates or hidden movement."]
  }
}`;

/** Build the user message for the ordinary Home Map Evolution GM. */
export function buildHomeEvolutionUserMessage({
    document,
    clockLabel,
    nextClockLabel,
    intervalMinutes,
    history = [],
    homeObservations = [],
    outboundRoutes = [],
    domesticNote = '',
}) {
    const sections = [
        `## EVOLUTION TIME WINDOW\nLast Evolved: ${clockLabel}\nCurrent Time: ${nextClockLabel}\nElapsed: ${intervalMinutes} minutes`,
        '## LOCAL [MAP] (HOME VIEW — foreign mandates and unseen positions withheld)\n' +
        formatDungeonMapForEvolution(document),
    ];
    if (outboundRoutes?.length) {
        sections.push(
            '## OUTGOING ROUTES\n' +
            outboundRoutes.map(r => `- route_id: ${r.id} | name: ${r.name || r.id} | from_area: ${r.fromAreaId || 'any'} | to_site: ${r.to} | distance_km: ${r.distance ?? 'unknown'}`).join('\n'),
        );
    }
    if (homeObservations?.length) {
        const recentObs = homeObservations.slice(-4);
        sections.push(`## PRIOR LOCAL OBSERVATIONS (HOME VIEW ONLY)\n${recentObs.map(o => `- ${o.clockLabel}: ${o.summary}`).join('\n')}`);
    }
    if (history?.length) {
        const recent = history.slice(-6);
        sections.push(`## RECENT COMMITTED EVENTS\n${recent.map(h => `- ${h.clockLabel}: ${h.summary}`).join('\n')}`);
    }
    if (domesticNote) {
        sections.push(`## SETTLEMENT CONTEXT\n${domesticNote}`);
    }
    sections.push('Advance this site for the elapsed window using the ordinary World Evolution JSON contract.');
    return sections.join('\n\n');
}

/** Build the user message for the impartial Reconciliation GM. */
export function buildReconciliationUserMessage({
    document,
    clockLabel,
    nextClockLabel,
    intervalMinutes,
    homeProposal,
    foreignExpeditions = [],
    history = [],
    outboundRoutes = [],
}) {
    const sections = [
        `## ELAPSED INTERVAL\nFrom ${clockLabel} to ${nextClockLabel} (${intervalMinutes} minutes).`,
        `## ORIGINAL COMMITTED LOCAL REALITY\n${JSON.stringify({
            site: document.site,
            areas: document.areas,
            assets: document.assets,
        }, null, 2)}`,
    ];
    if (outboundRoutes?.length) {
        sections.push(
            '## OUTBOUND ROUTES (for DEPART_ASSET)\n' +
            outboundRoutes.map(r => `- route_id: ${r.id} | name: ${r.name || r.id} | from_area: ${r.fromAreaId || 'any'} | to_site: ${r.to} | distance_km: ${r.distance ?? 'unknown'}`).join('\n'),
        );
    }
    if (history?.length) {
        const recent = history.slice(-6);
        sections.push(`## RECENT COMMITTED HISTORY\n${recent.map(h => `- ${h.clockLabel}: ${h.summary}`).join('\n')}`);
    }
    sections.push(
        `## HOME GM PROPOSED DEVELOPMENTS (UNCOMMITTED PROPOSALS — DO NOT TREAT AS ESTABLISHED FACTS)\n${JSON.stringify(homeProposal, null, 2)}`,
    );
    sections.push(
        '## AUTONOMOUS FOREIGN EXPEDITIONS & MANDATES (PRIVATE TO REFEREE — NEVER AUTO-EXPOSED TO HOME)\n' +
        JSON.stringify(foreignExpeditions.map(exp => ({
            id: exp.id,
            name: exp.name,
            allegiance: exp.allegiance,
            assetIds: exp.assetIds,
            mandate: exp.mandate,
            priorObservations: (exp.observations || []).slice(-4),
            mandateStatus: exp.mandateStatus || 'active',
        })), null, 2),
    );
    sections.push(
        'Simulate the foreign expeditions faithfully under their mandates and reconcile all developments against the original committed reality. Call ResolveClash first if living forces fight. Preserve unrelated domestic developments. Output the single JSON object.',
    );
    return sections.join('\n\n');
}

/** Build a concise correction message for reconciliation JSON/transaction validation failures. */
export function buildReconciliationCorrectionPrompt({ errors, clashReceiptsText = '' }) {
    const errorLines = (Array.isArray(errors) ? errors : []).map(err => `- ${typeof err === 'string' ? err : JSON.stringify(err)}`);
    return `Your previous reconciliation could not be committed because of these validation errors:\n${errorLines.join('\n')}${clashReceiptsText}\n\nReturn a corrected single JSON object matching the output contract. Ensure operations, expeditionNotes, and homeObservation match the committed positions, casualties, and custody.`;
}
