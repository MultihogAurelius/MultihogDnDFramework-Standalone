/**
 * Adaptive AI pilot for the campaign-balancing harness.
 *
 * The pilot plays a character through the campaign using only player-visible
 * information (prior narration, own previous actions, visible choices). It is
 * blind to hidden campaign information, map IDs, oracle routes, and evaluation
 * criteria — same constraint as a human player.
 *
 * Different pilot personalities produce different tactical approaches:
 * - cautious: retreats early, rests often, avoids unnecessary fights
 * - balanced: weighs risk vs reward, uses resources deliberately
 * - aggressive: pushes forward, accepts fights, rarely retreats
 * - tactical: focuses fire, uses terrain, conserves spell slots
 *
 * Pattern mirrors the spatial navigation dyno's adaptive pilot.
 */

export const PILOT_PERSONALITIES = {
    cautious: {
        label: 'Cautious Delver',
        system: `You are a cautious, survival-focused adventurer delving into a dark dungeon.
Your priority is staying alive. You retreat from fights that look even slightly dangerous.
You rest and heal whenever you can. You avoid unnecessary risks and prefer to clear areas
methodically rather than rushing deeper. You recruit companions when available because
numbers mean safety. You buy supplies before every delve.`,
    },
    balanced: {
        label: 'Balanced Adventurer',
        system: `You are a pragmatic adventurer delving into a dark dungeon.
You weigh risk against reward. You fight when the odds are reasonable, retreat when
outmatched, and rest when resources run low. You recruit companions to fill gaps in
your party's capabilities. You explore thoroughly but don't take foolhardy risks.`,
    },
    aggressive: {
        label: 'Aggressive Delver',
        system: `You are an aggressive, glory-seeking adventurer delving into a dark dungeon.
You push deeper whenever possible. You accept fights rather than avoiding them.
You rarely retreat and only rest when absolutely necessary. You seek out champions
and bosses for the reward and renown. You recruit companions who add damage.`,
    },
    tactical: {
        label: 'Tactical Veteran',
        system: `You are a tactical, experienced adventurer delving into a dark dungeon.
You focus fire on the most dangerous enemies first. You use terrain, chokepoints,
and positioning to your advantage. You conserve spell slots and abilities for
important fights. You retreat in good order when a fight turns bad. You recruit
companions that complement your own capabilities.`,
    },
};

export function pilotSystemPrompt(personality = 'balanced', archetype = '') {
    const p = PILOT_PERSONALITIES[personality] || PILOT_PERSONALITIES.balanced;
    const archetypeLine = archetype
        ? `\nYour character is a ${archetype}. Play to your strengths and cover your weaknesses.`
        : '';
    return `You are an adaptive player piloting a character through a dungeon RPG campaign.
${p.system}${archetypeLine}

You see ONLY what a human player sees: prior narration, your own previous actions,
your character sheet, and visible choices. You do NOT have access to map IDs, hidden
lore, enemy stat blocks, oracle routes, or system tools.

Rules:
- Respond with a single ordinary first-person player action (1-3 short sentences).
- In combat: attack, use abilities, cast spells, help allies, or retreat — decide based on the situation.
- Out of combat: explore, search, talk to NPCs, recruit companions, buy supplies, rest, or move deeper.
- Recruit companions when they are available and useful. Ask about their capabilities.
- Manage resources: heal when hurt, rest when depleted, buy supplies when low.
- Do NOT repeat an action that made no progress. If stuck, try a different approach.
- If you are losing a fight badly, retreat toward safety.
- Output plain action text only (no JSON, no labels, no commentary, no markdown).`;
}

const THINK_BLOCK_RE = /<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi;
const TOOL_BLOCK_RE = /<tool_call\b[^>]*>[\s\S]*?(?:<\/tool_call>|$)/gi;

export function buildPilotPrompt({ history = [], objective = '', maxHistoryMessages = 12, memoSummary = '' } = {}) {
    const recent = (Array.isArray(history) ? history : []).slice(-maxHistoryMessages);
    const lines = [];
    if (objective) {
        lines.push('## OBJECTIVE', String(objective).trim(), '');
    }
    if (memoSummary) {
        lines.push('## YOUR CHARACTER & PARTY', memoSummary, '');
    }
    lines.push('## VISIBLE HISTORY');
    for (const msg of recent) {
        const role = msg?.is_user ? 'You' : (msg?.name || 'Narrator');
        const cleaned = String(msg?.mes ?? '')
            .replace(THINK_BLOCK_RE, '')
            .replace(TOOL_BLOCK_RE, '')
            .trim();
        if (!cleaned) continue;
        lines.push(`**${role}:** ${cleaned}`);
        lines.push('');
    }
    lines.push('What do you do next?');
    return lines.join('\n').trim();
}

function normalizeAction(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Detect repeated no-progress loops in a pilot run.
 * Returns { stuck, reason, detail }.
 */
export function detectPilotLoop(actionHistory, locationHistory, { repeatWindow = 3 } = {}) {
    const actions = (actionHistory || []).map(normalizeAction).filter(Boolean);
    if (actions.length >= 2) {
        const last = actions.at(-1);
        const prev = actions.at(-2);
        if (last && last === prev) {
            return { stuck: true, reason: 'repeated-action', detail: `Repeated identical action: "${last}"` };
        }
    }
    if (actions.length >= repeatWindow) {
        const window = actions.slice(-repeatWindow);
        if (new Set(window).size === 1) {
            return { stuck: true, reason: 'repeated-action-window', detail: `Same action repeated ${repeatWindow} times.` };
        }
    }
    const locs = (locationHistory || []).map(l => String(l || '').trim()).filter(Boolean);
    if (locs.length >= repeatWindow + 1) {
        const tail = locs.slice(-(repeatWindow + 1));
        if (new Set(tail).size === 1 && actions.length >= repeatWindow) {
            const recentActions = actions.slice(-repeatWindow);
            if (new Set(recentActions).size < recentActions.length) {
                return { stuck: true, reason: 'stationary-repeat-loop', detail: `Stuck at "${tail[0]}" while repeating actions.` };
            }
        }
    }
    return { stuck: false, reason: null, detail: null };
}

/**
 * Extract a concise character/party summary from the parsed memo for the pilot.
 * This is player-visible information (their own character sheet).
 */
export function memoSummaryForPilot(parsedMemo) {
    if (!parsedMemo) return '';
    const lines = [];
    if (parsedMemo.player) {
        const p = parsedMemo.player;
        lines.push(`${p.name}: ${p.hpCurrent}/${p.hpMax} HP, Level ${p.level || '?'}, Status: ${p.status}`);
        if (p.totalSpellSlotsMax > 0) {
            lines.push(`  Spell slots: ${p.totalSpellSlotsAvailable}/${p.totalSpellSlotsMax}`);
        }
        if (p.hd) {
            lines.push(`  Hit dice: ${p.hd.current}/${p.hd.max}`);
        }
    }
    for (const m of (parsedMemo.party || [])) {
        lines.push(`${m.name}: ${m.hpCurrent}/${m.hpMax} HP, Level ${m.level || '?'}, Status: ${m.status}`);
    }
    if (parsedMemo.combat?.active) {
        lines.push(`IN COMBAT — Round ${parsedMemo.combat.round || '?'}${parsedMemo.combat.enemies ? ': ' + parsedMemo.combat.enemies : ''}`);
    }
    return lines.join('\n');
}
