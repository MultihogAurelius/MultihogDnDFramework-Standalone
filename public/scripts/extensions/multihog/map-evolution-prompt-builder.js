/** Pure World Evolution prompt composition shared by server-owned jobs. */
import { formatDungeonMapForEvolution, normalizeMapSiteKind } from './dungeon-reality.js';
import { formatClashReceiptsForCorrection } from './map-clash-lib.js';
import { evolutionAttentionHint, evolutionClockLandmarks, formatEvolutionThreadLine, formatEvolutionElapsedMinutes, stripEvolutionDigestSitePrefix } from './map-evolution-lib.js';
import { OFFERED_OPTIONS_EVIDENCE_RULE } from './src/state/present-now.js';

export const EVOLUTION_AUTHORITY_CONTRACT = `AUTONOMOUS EVOLUTION RULES
Apply these rules if earlier wording or examples conflict.

CREATE EVENTS IN THE CURRENT WINDOW
- Your job is to make the world change on its own. Invent plausible new local causes and let them produce concrete consequences now, starting on the first pass. The map supplies the people, places, resources and limits. You supply what happens next.
- A blank history, quiet checkpoints, no open threads or no World Reports leave you free to initiate events. Never wait for a prior incident or preserve a pristine baseline. You may start a disagreement today without claiming an old feud.
- Favor action when several outcomes fit. Choose the one that changes future choices, costs, access, possessions or the physical environment. Allow successes, losses, surprises and conflicting plans. In a busy location, advance multiple independent developments when time permits.
- First decide what unfolds, then compare the outcome with the map. The material-change test applies to the resulting operations. Respect the elapsed window, established facts, access, schedules, threat level, frozen areas and player agency.

ASSET STATE
- For living actors, use ALERT while braced for an imminent threat, keeping watch, guarding, or tracking an intruder or predator.
- Otherwise use ACTIVE while patrolling, traveling, crafting, investigating, doing non-routine work, or responding to an event.
- Use IDLE only for resting, unengaged, or off-duty actors with no task or crisis. Use DORMANT for actual dormancy. Being alive alone never justifies IDLE.
- Match state to detail when an actor's activity or posture changes. Record lasting injury and impairment in detail until recovery is established. Never leave or set an actor IDLE in an operation where they suffer serious injury or do crisis work. Use ACTIVE or ALERT for an injured actor still working or guarding. Do not invent an injury state.

MATERIAL CHANGES
- Emit zero operations for an entity or area with no material change. Check physical condition, location, activity, threat posture, and possessions. Ignore routine continuation.
- Record each beat once on the primary changed subject, including a new object or changed area. Add a second operation only when that subject's own state, location, count, physical condition, or possessions independently changed. Describe its own change. Do not echo an event on unchanged actors, hazards, or geometry.
- Reserve noop for windows where no plausible material development or valid closure fits. Keep report_outcomes for every supplied report ID.

ELAPSED WINDOW
- Use Last Evolved through current time. Manual and site-exit triggers do not imply a full interval. If the window is unclear, do not assume that it includes an actor's active hours.
- Night-only actors and hazards act only during night in the window. Day-only actors and hazards act only during daylight in the window. No theft, attack, movement, or other escalation while dormant. Skip their unfinished threads until they can act.
- An active observer may discover established older damage once if it adds a missing map fact. Do not invent or advance the older event. Backlog can explain a change now. It cannot grant an earlier action window.
- Count a recurring event once across tick boundaries. Dusk and the following dawn belong to the same night. Only the daylight portion of a mixed window is available for daylight work. Omit uncertain ordinals.
- Use campaign day numbers or dates. Name a weekday only if established for that date. Keep existing deadlines fixed. The window is a time budget. An event partway through leaves time for later actions.
- Allow short journeys and their errands to finish in the same window when plausible. Use consecutive MOVE_ASSET operations for each required OPEN link. Stop midway only for a concrete reason such as distance, delay or an obstacle. Never bypass frozen areas.
- Compare the current map to the END of this window. A shift that starts and ends inside it needs no posture update if the actor ends where and how they started. Keep actual moves, changed duties, lasting effects and due durations.

LOCAL INITIATIVE
- Recent play establishes facts. Outside protected areas, inhabitants can settle disputes, miss opportunities or change arrangements without the party. Never decide for the party or move a protected subject indirectly.
- Consider eligible actors and processes beyond the most recent storyline. Follow their own motives, limits and competing obligations. Successful solutions can free attention for other priorities. Leave settled matters alone.
- Account for competing demands on the same worker, materials or transport. When capacity is limited, let someone choose what waits. Consider other inhabitants' priorities when one actor's business concludes.
- Before repeating a familiar solution, consider how acquired resources, agreements, new infrastructure and upkeep costs change available choices. Preserve lasting terms in detail. Allow actors to decline or save an opportunity.
- Skip routine maintenance and repeated confirmations that something still works. Write cause as a short account of the concrete trigger and result. Omit elapsed-window narration ("the twelve hours ran out"), route boilerplate and uneventful recaps. Include timing only when it matters to the cause.

OBLIGATIONS AND GOODS
- Ordinary interchangeable output stays in the worker's or store's detail when relevant. Avoid a new asset per batch or day. Give goods separate identity when they matter independently, e.g. a disputed shipment, abandoned cargo or a unique find.
- For a tracked OBJECT or LOOT carried by a CREATURE or GROUP, set location to the carrier ID on creation or MOVE_ASSET to that ID on pickup. Moving the carrier moves its contents. Do not copy each leg onto the cargo. Record transfer, consumption or sale on the existing item and keep custody consistent.
- Reconcile each obligation separately against current facts and prior payments. In detail record the remaining balance or settlement, any deadline and what is still held. In cause distinguish a payment, a pledge and its release. Credit each payment once. Never infer fresh arrears from a routine round or collect again to resolve ambiguous history.
- Track separately movable goods individually when their custody diverges. For a bundle, keep its ID for the retained part, update its name and detail with SET_ASSET and reuse or add only the separated item at its actual location. Preserve ownership facts and avoid duplicates.

CAUSAL THREADS
- Set thread_status explicitly. Only the latest entry per subject carries its open thread forward. For open, fit both the immediate cause and what remains at stake into 240 characters, even after a move or shift change. Example: "The courier stopped to rest. The sealed appeal must reach the council by noon."
- A completed task can leave a problem open. When transforming a thread, identify the continuing pressure on its successor if one exists. Never invent operations to supply a successor.
- Ordinary employment, a return journey home or the possibility of more work alone are resolved. An unfinished repair remains open until completed or superseded. After completion, resolve it even if the worker has resumed a trade.
- thread_status values are open (unfinished), resolved (ended), and transformed (continues in a new form). Omitted thread_status defaults to open. Set resolved or transformed explicitly.
- Review the latest open thread per subject. Resolve finished observations, restored baseline, and plots with no remaining causal momentum. Age alone does not close live tension. Passive sightseeing creates no new open thread.
- Close on the same subject. Use a material operation if one fits. For closure alone outside the frozen area, use SET_ASSET with no state or detail changes, SET_AREA with geometry_append:[], or SET_CONNECTION with the existing direction, state, and detail plus bidirectional:false. Include cause, evidence "EVOLVED", and thread_status "resolved". Preserve established injury and kill facts. Do not invent a physical change to close a thread.
- Recent Story can establish prior play on this map. Reconcile stale occupancy and leave unrelated sites and the frozen area untouched.`;

function formatWorldReportPressures(reports) {
    if (!Array.isArray(reports) || reports.length === 0) {
        return '(Local actors and conditions can drive this pass independently.)';
    }
    return reports.map(report =>
        `### ${report.periodLabel || 'World Report'} [report_id: ${report.reportId}]\n${report.excerpt}`,
    ).join('\n\n');
}

function formatEvolutionThreads(threads) {
    const openLines = (threads.open || []).map(entry => formatEvolutionThreadLine({ ...entry, status: 'open', compressed: false }));
    const recentLines = (threads.entries || []).map(entry => formatEvolutionThreadLine(entry));
    const open = openLines.length
        ? openLines.join('\n')
        : '(No open threads. Look for a new local cause.)';
    const recent = recentLines.length
        ? recentLines.join('\n')
        : '(No attributed map changes are retained as threads yet.)';
    return `Open threads (latest per subject):
${open}
${threads.truncated ? '(Only the most recent bounded portion of the thread ledger is shown.)\n' : ''}Recent attributed events (DIGEST lines are already-compressed closed history; do not treat them as live open plots):
${recent}`;
}

function formatEvolutionBacklog(backlog, siteRoot = '') {
    const lines = backlog.entries.map(entry => {
        const outcome = entry.kind === 'commit' ? 'MATERIAL COMMIT' : 'QUIET CHECKPOINT';
        const interval = entry.elapsedMinutes >= 0
            ? formatEvolutionElapsedMinutes(entry.elapsedMinutes)
            : 'Unknown interval';
        const passes = entry.kind === 'quiet' && entry.passes > 1 ? ` across ${entry.passes} passes` : '';
        const operation = entry.operationId ? ` [operation_id: ${entry.operationId}]` : '';
        const summary = stripEvolutionDigestSitePrefix(entry.summary, siteRoot);
        return `- ${entry.at} — ${outcome}${passes}${operation}; accumulated preceding time: ${interval}; ${summary}`;
    });
    const history = lines.length
        ? lines.join('\n')
        : '(No prior World Evolution checkpoints are retained for this site.)';
    return `Recent trajectory represented, including the current gap: ${backlog.representedElapsed}
Quiet time accumulated since the most recent material commit, including the current gap: ${backlog.quietElapsed}
${backlog.truncated ? '(Only the most recent bounded portion of the trajectory is shown.)\n' : ''}${history}`;
}

function formatFailure(errors) {
    const list = Array.isArray(errors) ? errors : [];
    const lines = list.map(error => {
        const received = error.received != null ? ` (received: ${JSON.stringify(error.received)})` : '';
        const allowed = Array.isArray(error.allowed) && error.allowed.length
            ? ` Allowed: ${error.allowed.join(', ')}.`
            : '';
        const hint = error.hint ? ` ${error.hint}` : '';
        return `- ${error.path || '$'}: ${error.code}${received}.${allowed}${hint}`;
    });
    return `The following ${list.length} error(s) were found:\n${lines.join('\n')}\n\nCorrect only the rejected fields and retry with the same operation_id. Nothing from the rejected commit was written.`;
}

function kindPolicy(kind) {
    if (kind === 'SETTLEMENT') {
        return 'SETTLEMENT: evolve districts, BUILDING assets, props, and occupants through civic life or unrest. CreateAreaMap owns peer-map promotion.';
    }
    if (kind === 'INTERIOR') {
        return 'INTERIOR: evolve room-scale occupancy, projects, access and wear. At NONE/LOW threat, use nonviolent developments consistent with the established purpose.';
    }
    return 'DUNGEON: allow plausible restock, local projects, and arrivals with access. Co-located groups may cooperate. Keep play-established deaths and destruction.';
}

function triggerHeadline(trigger) {
    if (trigger === 'site_exit') return 'SITE EXIT RESTOCK / DECAY';
    if (trigger === 'manual') return 'MANUAL WORLD EVOLUTION';
    return 'INTERVAL RESTLESSNESS';
}

function formatDirectInstructionBlock(directInstruction) {
    const text = String(directInstruction || '').trim();
    if (!text) return '';
    return `\n## DIRECT INSTRUCTION (THIS PASS ONLY)\nFollow this user instruction for this evolution pass. It does not override JSON output rules or the durable-only contract. The actual top-level instruction authorizes only the specific change it explicitly requests; it does not reclassify other RECENT STORY options or intents.\n${text}\n`;
}

function evolutionDetailPolicy(partyIsHere, onSitePreset) {
    if (!partyIsHere || onSitePreset === 'standard') return '';
    return `## LEVEL OF DETAIL — CURRENT MAP (TACTICAL AND FELT)
Outside the frozen area, prioritize material developments the party could discover soon. Reactions, reinforcements, and projects must fit the elapsed window. Map Updater owns observed/current-area events. Do not invent a development just because the party is nearby.`;
}

function formatRecentStoryBlock(recentStory) {
    return `## RECENT STORY
${recentStory || '(None — lookback is 0 or chat is empty.)'}
${OFFERED_OPTIONS_EVIDENCE_RULE}
Independent off-screen simulation is limited to EVOLVED causes derived from map, time, and established state; never use an offered option or player intent as the cause or as player knowledge.
This block may be empty. When present, it is global recent play — not pre-filtered to this site. Apply only facts that belong to THIS map: occupants who left, went elsewhere, joined the party away from here, died off-map, or other contradictions with CURRENT MAP. Ignore unrelated events on other maps. Map Updater runs only on the party's current map; World Evolution runs on every due map and must reconcile stale ACTIVE occupancy when play says someone is gone. Do not restage events in the frozen bubble. When empty, evolve from the map, time window, backlog, threads, and World Reports only.`;
}

function formatInboundJourneys(journeys) {
    const lines = journeys.map(({ source, status, time, stock }) => {
        const cargo = stock.map(item => `${item.name} ×${item.count}`).join(', ');
        if (status === 'in_transit') return `- IN TRANSIT from ${source}; current ETA ${time}${cargo ? `; in carrier custody: ${cargo}` : ''}.`;
        if (status === 'destroyed') return `- LOST en route from ${source}${cargo ? `; tracked cargo: ${cargo}` : ''}.`;
        return `- ARRIVED from ${source} at ${time}${cargo ? `; cargo at landing: ${cargo}` : ''}. Consult the current map for remaining cargo and custody.`;
    });
    return `## INBOUND TRANSIT (AUTHORITATIVE)
${lines.join('\n') || '(No inbound journeys in the retained record.)'}
Standing schedules, expected shipments and reports do not establish arrivals. Never invent prior deliveries from mapped sites to fill a long window. A landed shipment is still in the carrier's custody until moved or transferred. For counted cargo, only TRANSFER_STOCK can credit a matching resident stockpile. Keep local consumption and independent production separate from deliveries. Use SET_ASSET with local_producer (an existing co-located creature or group ID) and a concrete cause only for goods actually made here from available materials in this window.`;
}

export function initialUserPrompt({ site, trigger, worldReports, digest, bubble, currentLocation, partyIsHere, authorOnly = false, onSitePreset = 'dynamic', timeWindow, backlog, threads, directInstruction = '', recentStory = '', curveball, outgoingRoutes = '', inboundJourneys = [] }) {
    const kind = normalizeMapSiteKind(site.document?.kind);
    const bubbleLine = bubble.area
        ? `${bubble.area.id} (${bubble.area.name})${bubble.combatActive ? ' — combat is active' : ''}`
        : '(Party is not inside this site. No freeze.)';
    const reportBlock = formatWorldReportPressures(worldReports);
    const digestBlock = String(digest || '').trim() || '(None yet this period.)';
    const instruction = String(directInstruction || '').trim();
    const detailPolicy = evolutionDetailPolicy(partyIsHere, onSitePreset);
    if (instruction) {
        return `${triggerHeadline(trigger)}
Exact site root: ${site.siteRoot}
Kind: ${kind}

${authorOnly ? '## AUTHOR MODE\nNo player, party, current location, combat bubble, or recent chat is present in this simulation.' : `## PLAYER BUBBLE (FROZEN)\n${partyIsHere ? bubbleLine : '(Party is not inside this site. No freeze.)'}\nDo not MOVE, ADD, SET, or REMOVE assets in the frozen area. Do not SET_CONNECTION or SET_AREA on it.\n\n## CURRENT LOCATION\n${currentLocation || 'Unknown'}`}

## CURRENT MAP
${formatDungeonMapForEvolution(site.document, authorOnly ? '' : partyIsHere ? currentLocation : '')}

${formatInboundJourneys(inboundJourneys)}

${authorOnly ? '' : formatRecentStoryBlock(recentStory)}
${formatDirectInstructionBlock(instruction)}
Output only the required JSON object. Apply only the direct instruction. Prefer {"noop":true} when the instruction cannot be applied safely.`;
    }
    const activeWindow = timeWindow.elapsedMinutes > 0;
    const substantial = activeWindow && (timeWindow.elapsedMinutes >= 360 || backlog.quietMinutes >= 720);
    const initiative = substantial && kind === 'SETTLEMENT'
        ? 'Aim for at least one consequential local event this pass. Consider two different districts or groups and let both advance if plausible. Give residents a decision with a real effect, even on a peaceful day.'
        : 'Initiate or advance a concrete local development wherever this window and the site allow.';
    return `${triggerHeadline(trigger)}
Exact site root: ${site.siteRoot}
Kind: ${kind}
${kindPolicy(kind)}

## EVOLUTION TIME WINDOW (AUTHORITATIVE)
Last Evolved for this site: ${timeWindow.lastEvolved}
Current in-world time: ${timeWindow.currentTime}
Elapsed since Last Evolved: ${timeWindow.elapsed}
${evolutionClockLandmarks(timeWindow)}
New actions must fit this window and the actor's active hours. Skip actors and hazards outside their active hours.
${detailPolicy ? `\n${detailPolicy}\n` : '\n'}## ACCUMULATED EVOLUTION BACKLOG (THIS SITE)
${formatEvolutionBacklog(backlog, site.siteRoot)}

Use earlier commits and quiet time to explain current developments. Do not repeat earlier commits or backdate new activity.

## OPEN CAUSAL THREADS (THIS SITE)
${formatEvolutionThreads(threads || { open: [], entries: [] })}

Skip live threads whose actors are dormant. Close completed observations and spent threads on the same subject with thread_status "resolved". A [PRIVATE INTENT: ...] tag on an arrival thread is known only to the arriving group, never to local defenders unless observed.

${authorOnly ? '## AUTHOR MODE\nNo player, party, current location, combat bubble, or recent chat is present in this simulation.' : `## PLAYER BUBBLE (FROZEN)\n${partyIsHere ? bubbleLine : '(Party is not inside this site. No freeze.)'}\nDo not MOVE, ADD, SET, or REMOVE assets in the frozen area. Do not SET_CONNECTION or SET_AREA on it.\n\n## CURRENT LOCATION\n${currentLocation || 'Unknown'}`}

## CURRENT MAP
${formatDungeonMapForEvolution(site.document, authorOnly ? '' : partyIsHere ? currentLocation : '')}

${formatInboundJourneys(inboundJourneys)}

${authorOnly ? '' : formatRecentStoryBlock(recentStory)}
${outgoingRoutes ? `
## OUTGOING ROUTES
${outgoingRoutes}
These are physical routes and HOSTED GATEWAY links from this site plus brief regional overviews of destinations (never live interior conditions or player-only secrets). DEPART_ASSET always leaves THIS site (${site.siteRoot}) toward to_site — never emit DEPART_ASSET if a group wants to stay at or has already reached ${site.siteRoot}. Never use SET_ASSET state LEFT to travel to a MAPPED site listed above; reserve LEFT strictly for unmapped/off-world exits. When a CREATURE or GROUP leaves along a MAPPED route or HOSTED GATEWAY, use DEPART_ASSET with evidence "EVOLVED", exact route_id, to_site, travel_minutes, optional travel_posture ("conspicuous" | "normal" | "cautious" | "evasive", default "normal" — overland routes only, based on size, light, road vs off-trail route, scouting, or deliberate evasion), cause, purpose, and thread_status "transformed". For overland routes, estimate travel_minutes realistically from distance in km and group circumstances (ordinary marching on foot is roughly 3–5 km/h; faster if mounted or light scouts, slower if encumbered, wounded, stealthing, or in rough terrain). For a HOSTED GATEWAY, use travel_minutes: 0 for an immediate crossing (or brief positive minutes) and account for any obstruction shown in "Opposite-side gateway boundary" rather than walking straight through a barricade or seal. To barricade or seal a hosted entrance on this map, update the SUBDUNGEON/SUBINTERIOR gateway's detail (never its state) and/or ADD_ASSET an OBJECT barricade in that area. Carried items travel automatically; do not follow DEPART_ASSET with operations on the departed carrier or its cargo. Never use ADD_ASSET to spawn arrivals, scouts, or reinforcements from a MAPPED site listed above — they must actually depart from that site via DEPART_ASSET and arrive through transit. Keep geography distinct: obstacles or landmarks reported in an arrival handoff belong to the named origin/destination site, not this site's gate.
` : ''}
## WORLD REPORT PRESSURES
${reportBlock}

These reports are directional prose, not explicit deltas. Decide the best concrete local realization using this map and its current state. A newer pressure may reverse or supersede an older direction while leaving plausible aftermath. If play or the Map Updater already realized a pressure, preserve it and mark that report already_realized_by_play instead of duplicating it.

## PRIOR EVOLUTION THIS PERIOD
${digestBlock}
${evolutionAttentionHint(backlog, threads)}
${curveball?.direction ? `
## CURVEBALL FOR THIS WINDOW — ${curveball.category}
${curveball.direction}
All time, access, player protection and report rules still apply. If this particular direction lacks a prerequisite, drop only the suggestion and originate a different local event in this window. Never mention the roll in map facts or causes.
` : ''}

## DECISION FOR THIS PASS
${initiative}
Output only the required JSON object. Include report_outcomes when World Report pressures are supplied: [{"report_id":"exact supplied id","status":"materialized|already_realized_by_play|considered"}]. Use {"noop":true} only if no valid change or closure fits. When in doubt between stasis and a plausible change, choose change.`;
}

export function correctionPrompt({ site, priorOutput, errors, attempt, clashReceipts = [], ...options }) {
    const frozen = errors?.filter(error => error.code === 'PLAYER_BUBBLE_FROZEN') || [];
    const clashBlock = formatClashReceiptsForCorrection(clashReceipts);
    const reminder = frozen.length ? `

FROZEN AREA CORRECTION
${frozen.map(error => `${error.path}: ${error.hint}`).join('\n')}
Drop dependent operations and chronicles too. Keep independent valid changes. Never change evidence to bypass the freeze. If nothing valid remains, return {"noop":true}.` : '';
    return `CORRECTION PASS ${attempt}
Your previous World Evolution response was rejected. Return a complete corrected JSON object, not a patch. Reuse the same operation_id unless the error says to mint a new one.

Requested site: ${site.siteRoot}

VALIDATION ERRORS
${formatFailure(errors)}

Field reminder: Every operation MUST include "evidence": "EVOLVED" and a short cause (one brief sentence, ~25 words). Use "thread_status" (never "thread"). DEAD/DESTROYED also needs actor ("party", an asset id, or a short off-map name). Packs are one GROUP with count (2-99), not many singleton CREATUREs. SET_ASSET count for attrition. MOVE_ASSET uses "to", optional "from", and optional "detail" (update "detail" if it still names the old area), never "location". SET_CONNECTION uses "from", "to", "state", and "detail" (never "asset_id", "connection_id", or "direction"). SET_AREA uses "area_id" (never "asset_id") and "geometry_append" (array of strings). On SUBDUNGEON/SUBINTERIOR gateways, only "detail" (and "knowledge") may change — never "state". ADD_ASSET uses "location" for the destination area. DEPART_ASSET uses "evidence": "EVOLVED", "asset_id", "route_id", "to_site" (the exact ID from OUTGOING ROUTES, e.g. "LOC:3" — never a site name), "travel_minutes" (integer 1-525600 for overland routes; 0-525600 for HOSTED GATEWAY), optional "travel_posture" ("conspicuous" | "normal" | "cautious" | "evasive"), "purpose", and "cause" (no "state" or "detail"). After DEPART_ASSET the asset is gone from this map — do not reference it in any later operation. Output valid JSON with no duplicate keys.${clashBlock}

PREVIOUS OUTPUT EXCERPT (up to 1000 characters)
${String(priorOutput || '').slice(0, 1000)}

${initialUserPrompt({ site, ...options })}${reminder}`;
}

