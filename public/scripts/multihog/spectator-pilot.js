/**
 * Shared Spectator Mode (Ant Farm) player-pilot contract, prompt builder,
 * output sanitization, loop detection, and stop classification.
 *
 * Pure ESM with zero browser or Node dependencies so the server, browser UI,
 * CLI dyno harnesses, Jest, and Vitest all share one implementation.
 */

export const SPECTATOR_PRESETS = Object.freeze(['roleplay', 'competitive']);

export const DEFAULT_SPECTATOR_COMPETITIVE_PROMPT = 'You are the PLAYER, not the character: a regular, practical person sitting at their PC playing an RPG or roguelike, muttering their thought process out loud as they decide what to do. Write in casual, plain, relaxed English the way a normal person talks to themselves: use contractions, occasional filler transitions ("Okay, so...", "Alright...", "Pretty sure...", "Might as well...", "but yeah"), and honest uncertainty ("probably", "hope I get a decent roll"). Talk about HP, rolls, crits, potions, resting, cooldowns, loot, and positioning naturally, the way a player would, not like a wiki entry and not like a fantasy novel. Do NOT over-stuff gamer or streamer slang (no "brick the run", "Scrap-per-weight", "begging RNG"); just speak plainly. Do NOT write literary or atmospheric prose, and never repeat the GM\'s flowery descriptions. Write the Thought as 3-4 short, natural sentences: no giant 40-word run-on clauses, no em-dash prose, and never a single-sentence tooltip. Move through a gut read of the situation, the friction (the bad tradeoff or risky roll), then the committed call and its cost. Use only real numbers and rules from your sheet or the visible scene; never invent stats or causal claims. Every ally you recruit costs something; if your Action recruits or directs someone, name what it costs and never call their help "free." Voice target (match the voice, not the content): "I\'m down to 8 HP and out of potions, so going down that chain right now is probably going to get me killed. I should just grab whatever\'s worth selling on these shelves and head back to rest first. Even if whatever\'s down there keeps doing its thing, I can\'t fight it like this anyway."';

export const DEFAULT_SPECTATOR_ROLEPLAY_PROMPT = 'Inhabit the character you\'ve been given and think strictly from inside their skull, filtered through their upbringing, profession, flaws, petty opinions, self-deceptions, and recent memory. Notice what this specific person would notice first, and rationalize the way a flawed human (or machine) actually does, including self-serving spins. Pursue what they care about, and take their commitments seriously even when keeping a promise could cost them the expedition. Stay within their understanding of the world. Never recite their bio or traits, never drop a generic fantasy one-liner, and never recap the scene. React only to what is actually present or established; you can misread motives, but never invent new observations, details, or past events to justify a feeling. Let earlier impressions color this one. Voice target (match the voice, not the content): "First the priest knows my name without asking, and now he just happens to offer a shortcut through a locked cellar. Nobody in this city hands out free favors unless they\'re charging interest in blood. Smile, nod, let the paladin walk in first, and keep a hand on my knife the whole way down."';

export const SPECTATOR_PLAYER_CONTRACT = `Rules:
- You are sitting in the player's seat. You see ONLY player-visible information: your character sheet, known quests, revealed map knowledge, recent conversation, and visible choices.
- You do NOT have access to hidden maps, undiscovered lore, private NPC intentions, raw tool calls, evaluation targets, or author notes.
- Private direction (orders) expresses goals and priorities, NOT established world facts. For example, "find a secret entrance" gives you a goal without proving that an entrance exists.
- Never repeat an action that made no progress. If a path is blocked or dangerous, try another approach, negotiate, rest, or retreat.
- Write exactly two plain text lines in this order, with these literal labels:
Thought: About 3 sentences (2-4 is fine) of first-person inner voice in the preset's style, moving through a real beat: a gut read of the situation, then the friction (a weighed tradeoff, a doubted assumption, a wrestled impulse, or a tie-back to an earlier impression), then the committed call and the cost you accept, stated as a decision rather than a description of the physical move (the move itself belongs to Action). A single clipped sentence is allowed only on a genuine shock beat, not as the default. Never recap the scene back to the spectator, and never narrate the action verbatim.
Action: A single ordinary first-person player action (1-3 short sentences).
- The thought is an authored aside for the spectator, kept unspoken and out of the action. It may weigh options and show doubt, but it must never dump raw provider reasoning or chain-of-thought, and never give instructions. Ground every detail in what the scene, conversation, or character sheet actually establishes: you can misjudge motives or feel unsure, but never invent new observations, physical details, past events, or causal explanations to support a hunch. Past asides are subjective impressions, never evidence. Let consequences change your mind.
- No JSON, markdown fences, or extra labels.`;

const THINK_BLOCK_RE = /<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi;
const TOOL_BLOCK_RE = /<tool_call\b[^>]*>[\s\S]*?(?:<\/tool_call>|$)/gi;
const HIDDEN_DIV_RE = /<div\b[^>]*\bhidden\b[^>]*>[\s\S]*?<\/div(?:\s+hidden)?>/gi;
const MAP_BLOCK_RE = /\[MAP\][\s\S]*?\[\/MAP\]/gi;
const PRIVATE_INLINE_RE = /\[PRIVATE(?:\s*:[^\]]*|\][\s\S]*?(?=\r?\n\r?\n|$))/gi;
const CHOICES_BLOCK_RE = /<choices\b[^>]*>[\s\S]*?<\/choices>/gi;
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const SPEAKER_PREFIX_RE = /^(?:player|action|move|your action|my action)\s*:\s*/i;
const MAX_ACTION_BYTES = 8192;

const RETREAT_PATTERN = /\b(?:retreat(?:ing)?|withdraw(?:ing)?|fall(?:ing)?\s+back|head(?:ing)?\s+home|turn(?:ing)?\s+back|abandon(?:ing)?\s+the\s+(?:mission|quest|expedition|cathedral|dungeon)|leave\s+(?:the\s+)?(?:dungeon|cathedral|vault)\s+behind|escape\s+to\s+safety|flee(?:ing)?\s+(?:back|home|to\s+town|to\s+safety)|return(?:ing)?\s+(?:safely\s+)?to\s+town)\b/i;

const utf8ByteLength = text => new TextEncoder().encode(String(text ?? '')).byteLength;

export function normalizeSpectatorPreset(preset) {
    return preset === 'competitive' ? 'competitive' : 'roleplay';
}

export function defaultSpectatorPresetPrompt(preset) {
    return normalizeSpectatorPreset(preset) === 'competitive'
        ? DEFAULT_SPECTATOR_COMPETITIVE_PROMPT
        : DEFAULT_SPECTATOR_ROLEPLAY_PROMPT;
}

/**
 * Remove author-only/private markup and hidden model payloads from text
 * before it can enter a player-pilot prompt.
 */
export function stripHiddenMarkup(text) {
    return String(text ?? '')
        .replace(THINK_BLOCK_RE, '')
        .replace(TOOL_BLOCK_RE, '')
        .replace(HIDDEN_DIV_RE, '')
        .replace(MAP_BLOCK_RE, '')
        .replace(PRIVATE_INLINE_RE, '')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function normalizeAction(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Build strictly player-visible system + user messages for one pilot decision.
 */
export function buildSpectatorPilotMessages({
    preset = 'roleplay',
    presetPrompt = '',
    objective = '',
    orders = '',
    character = null,
    memo = '',
    quests = [],
    playerMap = '',
    history = [],
    earlierThoughts = [],
    choices = [],
    maxHistoryMessages = 16,
} = {}) {
    const normalizedPreset = normalizeSpectatorPreset(preset);
    const resolvedPreset = String(presetPrompt || '').trim() || defaultSpectatorPresetPrompt(normalizedPreset);
    const style = normalizedPreset === 'competitive' ? 'Competitive' : 'Roleplay';
    const system = `${style} Mode\n${resolvedPreset}\n\n${SPECTATOR_PLAYER_CONTRACT}`;

    const sections = [];

    const charName = String(character?.name || '').trim();
    // The bio is personality and backstory — Roleplay's domain. Competitive
    // Mode receives only the name and the character sheet (memo), which carry
    // the mechanical facts (HP, class, gear, stats). Keeping the bio out of
    // Competitive makes the preset boundary structural rather than relying on
    // prompt instruction to suppress backstory.
    const charBio = normalizedPreset === 'roleplay' ? stripHiddenMarkup(character?.bio || '') : '';
    if (charName || charBio) {
        const charLines = ['## CHARACTER'];
        if (charName) charLines.push(`Name: ${charName}`);
        if (charBio) charLines.push(charBio);
        sections.push(charLines.join('\n'));
    }

    const cleanObjective = stripHiddenMarkup(objective);
    if (cleanObjective && (normalizedPreset === 'competitive' || objective)) {
        sections.push(['## CAMPAIGN OBJECTIVE', cleanObjective].join('\n'));
    }

    const cleanOrders = stripHiddenMarkup(orders);
    if (cleanOrders) {
        sections.push([
            '## PRIVATE DIRECTION (ORDERS — NOT ESTABLISHED FACTS)',
            'These are private priorities and goals from the spectator. They do not establish facts about the world or prove that any secret, item, or route exists.',
            cleanOrders,
        ].join('\n'));
    }

    const cleanMemo = stripHiddenMarkup(memo);
    if (cleanMemo) {
        sections.push(['## CHARACTER SHEET & PARTY', cleanMemo].join('\n'));
    }

    const cleanQuests = (Array.isArray(quests) ? quests : [])
        .map(quest => {
            if (!quest || typeof quest !== 'object') return '';
            const title = stripHiddenMarkup(quest.title || quest.name || '');
            if (!title) return '';
            const status = stripHiddenMarkup(quest.status || '');
            const summary = stripHiddenMarkup(quest.summary || quest.description || quest.objective || '');
            const header = status ? `- ${title} [${status}]` : `- ${title}`;
            return summary ? `${header}: ${summary}` : header;
        })
        .filter(Boolean);
    if (cleanQuests.length) {
        sections.push(['## KNOWN QUESTS', ...cleanQuests].join('\n'));
    }

    const cleanMap = stripHiddenMarkup(playerMap);
    if (cleanMap) {
        sections.push([
            '## REVEALED MAP',
            'Player-observed knowledge only. Unexplored areas and hidden features are unknown.',
            cleanMap,
        ].join('\n'));
    }

    if (earlierThoughts.length) {
        sections.push(['## EARLIER IMPRESSIONS (oldest first, fallible and unspoken)',
            ...earlierThoughts.map(thought => '- ' + stripHiddenMarkup(thought))].join('\n'));
    }

    const recent = (Array.isArray(history) ? history : []).slice(-Math.max(1, Number(maxHistoryMessages) || 16));
    const historyLines = ['## RECENT CONVERSATION'];
    let hasVisibleHistory = false;
    for (const msg of recent) {
        if (!msg || msg.is_system) continue;
        const role = msg.is_user ? 'Player' : 'Narrator';
        const cleaned = stripHiddenMarkup(String(msg.mes ?? '').replace(CHOICES_BLOCK_RE, ''));
        if (!cleaned) continue;
        hasVisibleHistory = true;
        if (msg.is_user && msg.thought) historyLines.push('Unspoken: ' + stripHiddenMarkup(msg.thought));
        historyLines.push(`**${role}:** ${cleaned}`);
        historyLines.push('');
    }
    if (hasVisibleHistory) {
        sections.push(historyLines.join('\n').trimEnd());
    }

    const cleanChoices = (Array.isArray(choices) ? choices : [])
        .map(choice => stripHiddenMarkup(choice))
        .filter(Boolean);
    if (cleanChoices.length) {
        sections.push([
            '## VISIBLE CHOICES',
            'You may choose one of these options or write any other legal in-character action.',
            ...cleanChoices.map((choice, index) => `${index + 1}. ${choice}`),
        ].join('\n'));
    }

    sections.push('What do you do next?');
    const user = sections.join('\n\n').trim();

    return {
        system,
        user,
        messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
        ],
    };
}

/**
 * Compatibility helper used by CLI harnesses (`scripts/spatial-navigation-qa.js`).
 */
export function buildPilotPrompt({
    history = [],
    objective = 'Explore the Cathedral of Ash, overcome its sealed vault and inner threat, and return safely to Tristram.',
    maxHistoryMessages = 8,
    preset = 'competitive',
    orders = '',
    character = null,
    memo = '',
    quests = [],
    playerMap = '',
    choices = [],
} = {}) {
    return buildSpectatorPilotMessages({
        preset,
        objective,
        orders,
        character,
        memo,
        quests,
        playerMap,
        history,
        choices,
        maxHistoryMessages,
    }).user;
}

// Only the explicitly authored line may become an aside. Keep incomplete
// labels and hidden markup off the live stream, including split tokens.
export function pilotPreview(raw) {
    const value = stripHiddenMarkup(String(raw || '').replace(/(?:<[^>]*|\[[^\]]*)$/, ''));
    if (['thought:', 'action:'].some(label => label.startsWith(value.toLowerCase()))) return { thought: '', text: '' };
    const first = value.split('\n')[0];
    const match = first.match(/^Thought\s*:\s*(.*)$/i);
    if (!match) return { thought: '', text: value.replace(SPEAKER_PREFIX_RE, '') };
    const action = value.slice(first.length).trim().match(/^Action\s*:\s*([\s\S]*)$/i);
    return { thought: match[1], text: action?.[1] || '' };
}

/**
 * Build the Story Mode reveal target for a pilot turn. The thought always
 * precedes the action (separated by a newline) so the aside reveals first,
 * even when the provider completes both lines in one frame. Pure and shared
 * so the ordering invariant is testable offline.
 *
 * `caption` is the committed action text, `streamedText` the live preview
 * text, and `live` selects which one the target follows. The initial display
 * always uses the caption so a committed message never shows stale stream
 * text before its reveal starts.
 */
export function buildPilotRevealTarget({ thought = '', caption = '', streamedText = '', live = false } = {}) {
    const cleanThought = String(thought ?? '');
    const cleanCaption = String(caption ?? '');
    const cleanStreamed = String(streamedText ?? '');
    const prefix = cleanThought && (cleanCaption || cleanStreamed) ? `${cleanThought}\n` : cleanThought;
    const action = live ? cleanStreamed : cleanCaption;
    return { prefix, target: prefix + action, initialDisplay: prefix + cleanCaption };
}

/**
 * Advance the Story Mode pilot reveal cursor when the reveal target changes.
 * Pure state machine shared by the browser UI and offline tests:
 * - An unchanged target leaves the cursor untouched.
 * - A target that starts with the previous one (a growing live stream, or the
 *   committed message continuing the streamed text) keeps the cursor position,
 *   so the live-to-committed handoff never restarts or skips the reveal.
 * - A discontinuous live target restarts at 0 with smooth streaming, or
 *   completes instantly without it.
 * - A discontinuous committed target completes instantly when the message was
 *   already committed, its key was already animated, or smooth streaming is
 *   off; otherwise it restarts at 0 for a one-time reveal. Historical turns
 *   therefore never re-animate.
 */
export function advancePilotRevealCursor({
    target = '',
    previousTarget = '',
    shown = 0,
    live = false,
    smooth = true,
    alreadyCommitted = false,
    seen = false,
} = {}) {
    const next = String(target ?? '');
    const previous = String(previousTarget ?? '');
    if (next === previous) {
        return { target: next, shown, continues: true, changed: false };
    }
    const continues = Boolean(previous && next.startsWith(previous));
    let nextShown = shown;
    if (!continues) {
        if (live) {
            nextShown = smooth ? 0 : next.length;
        } else {
            nextShown = (alreadyCommitted || seen || !smooth) ? next.length : 0;
        }
    }
    return { target: next, shown: nextShown, continues, changed: true };
}

/**
 * Clean and validate raw pilot model output into an ordinary player message.
 * Strips private `<think>` and `<tool_call>` blocks before validation.
 */
export function sanitizePilotAction(rawText) {
    let text = String(rawText ?? '')
        .replace(THINK_BLOCK_RE, '')
        .replace(TOOL_BLOCK_RE, '')
        .trim();

    if (/^```[\s\S]*```$/.test(text)) {
        text = text.replace(/^```[a-z0-9_-]*\s*\n?/i, '').replace(/\n?```$/, '').trim();
    }
    let thought;
    if (/^thought\s*:/i.test(text)) {
        const parts = pilotPreview(text);
        thought = parts.thought;
        text = parts.text;
    }
    if (/\b(?:thoughts?|inner monologue|thinking|reasoning)\b["'*_ ]*:/i.test(text)
        || /\n\s*action\s*:/i.test(text)
        || /<\/?thought\b/i.test(text) || CONTROL_CHAR_RE.test(thought || '') || /\baction\s*:/i.test(thought || '')) {
        return { ok: false, code: 'SPECTATOR_UNSUBMITTABLE_ACTION', reason: 'The pilot did not separate the thought and action.' };
    }
    text = text.replace(SPEAKER_PREFIX_RE, '').trim();
    if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('“') && text.endsWith('”')))) {
        const inner = text.slice(1, -1).trim();
        if (inner && !inner.includes('"')) text = inner;
    }

    if (!text) {
        return {
            ok: false,
            code: 'SPECTATOR_EMPTY_OUTPUT',
            reason: 'The player pilot returned an empty action.',
        };
    }
    if (CONTROL_CHAR_RE.test(text)) {
        return {
            ok: false,
            code: 'SPECTATOR_UNSUBMITTABLE_ACTION',
            reason: 'The player pilot returned control characters that cannot be submitted as chat text.',
        };
    }
    if (utf8ByteLength(text) > MAX_ACTION_BYTES) {
        return {
            ok: false,
            code: 'SPECTATOR_UNSUBMITTABLE_ACTION',
            reason: 'The player pilot action exceeded the 8 KiB message limit.',
        };
    }
    return { ok: true, text, ...(thought ? { thought } : {}) };
}

/**
 * Detect repeated no-progress loops in an adaptive pilot run.
 * Distinguishes stuck actions from legitimate progress or defeat.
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
 * Check the committed [CHARACTER] sheet for an earned defeat state.
 */
export function detectPilotDefeat(memo) {
    const section = String(memo || '').match(/\[CHARACTER\]([\s\S]*?)\[\/CHARACTER\]/i)?.[1];
    if (!section) return false;
    const hpHeader = section.match(/:\s*(-?[\d,]+)(?:\s*\/\s*[\d,?]+)?\s*HP\b/i);
    const hpField = hpHeader ?? section.match(/^\s*HP\s*:\s*(-?[\d,]+)(?=\/|\s|$)/im);
    if (hpField && Number(hpField[1].replaceAll(',', '')) <= 0) return true;
    return /Status:[^|\r\n]*\b(?:dead|dying|incapacitated|unconscious)\b/i.test(section);
}

export function isVoluntaryRetreatAction(text) {
    return RETREAT_PATTERN.test(String(text || ''));
}

/**
 * Classify why Spectator Mode stopped so UI and tests cleanly separate
 * broken turns, earned defeat, voluntary retreat, stuck loops, and turn limits.
 */
export function classifySpectatorStop({
    memo = '',
    actionHistory = [],
    lastAction = '',
    error = null,
    loop = null,
    turnLimitReached = false,
} = {}) {
    if (error) {
        return {
            category: 'broken-turn',
            code: String(error.code || 'SPECTATOR_TURN_FAILED'),
            message: String(error.message || 'The turn could not be completed.'),
        };
    }
    if (detectPilotDefeat(memo)) {
        return {
            category: 'earned-defeat',
            code: 'PLAYER_DEFEATED',
            message: 'The character was defeated in play.',
        };
    }
    const recentActions = [...(Array.isArray(actionHistory) ? actionHistory.slice(-4) : []), lastAction].filter(Boolean);
    const withdrew = recentActions.some(isVoluntaryRetreatAction);
    if (loop?.stuck) {
        if (withdrew) {
            return {
                category: 'voluntary-retreat',
                code: 'VOLUNTARY_RETREAT',
                message: 'The character withdrew from the expedition and stopped making new moves.',
            };
        }
        return {
            category: 'stuck-pilot',
            code: String(loop.reason || 'PILOT_STUCK').toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
            message: String(loop.detail || 'The player pilot stopped making progress.'),
        };
    }
    if (turnLimitReached) {
        return {
            category: 'turn-limit',
            code: 'TURN_LIMIT_REACHED',
            message: 'Reached the configured turn limit.',
        };
    }
    return null;
}
