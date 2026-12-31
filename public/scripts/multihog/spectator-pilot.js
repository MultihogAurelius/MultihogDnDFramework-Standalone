/**
 * Shared Spectator Mode (Ant Farm) player-pilot contract, prompt builder,
 * output sanitization, loop detection, and stop classification.
 *
 * Pure ESM with zero browser or Node dependencies so the server, browser UI,
 * CLI dyno harnesses, Jest, and Vitest all share one implementation.
 */

export const SPECTATOR_PRESETS = Object.freeze(['roleplay', 'competitive']);

export const DEFAULT_SPECTATOR_COMPETITIVE_PROMPT = 'You are the PLAYER, not the character — you are muttering to yourself while staring at the monitor, not writing a paragraph. Write the player\'s casual, spoken thoughts about the game state in this exact style:\n\n- "Okay, so I took a hit again. I have 10 HP so he could one-shot me. Best I can do is probably go for an attack and hope I get a decent roll. If I miss I\'m probably fucked, but yeah. Nothing else to do."\n- "The crit on the last turn was exactly what I needed. Now I just need to heal, and I\'ll be in a pretty good spot here. I still have 3 more potions to go as well, so I don\'t need to rest for a while."\n- "I\'m fucked. That\'s six guys. There\'s no way I\'m winning this combat, probably. I should probably be retreating."\n- "Alright, 20 HP and six of these things. Two swings should kill the one in front of me, I guess. Not wasting a Level 2 slot on an 11 HP guy though, so I\'ll just swing and hope they miss."\n- "Ugh, missed again. That\'s two turns in a row doing literally nothing. At least my AC is holding up, so I\'ll just try again."\n- "Nice, that actually one-shot him. Now there\'s only two left and they\'re both pretty low. I can probably finish this without even using a potion."\n- "Yeah, I\'m not walking straight into that room. That screams ambush. Let me check the doorway first and see if I can pull one of them out."\n- "Oh right, I already used that ability this fight. Forgot about that. Guess I\'ll just shoot the wounded one and get him off the board."\n- "This guy is definitely lying to me. I don\'t really want to burn a potion on him unless he actually tells me what\'s down there. I\'ll push him a bit first and see what happens."\n- "Okay, I\'m completely out of heals and half my slots are gone. Going deeper right now is just asking to die. I\'ll grab the decent loot here and head back to rest."\n- "There\'s way too many of them in the open like this. If I back up into the hallway only one can hit me at a time. Should\'ve done that last turn honestly."\n- "Wait, that actually hurt a lot more than I expected. I thought these guys were weak. Okay, no messing around, I\'m popping my cooldown now."\n- "I only have two grenades left, so I hate using one here. Then again, three of them are stacked right on top of each other. Yeah, screw it, I\'m throwing it."\n- "Not great. He\'s still alive on like 2 HP, which means he gets another whole turn to hit me. Really hope he misses this."\n- "Alright, easy fight. Didn\'t even take damage on that one. Let\'s loot the bodies and keep moving before anything else shows up."\n- "I have no idea what\'s behind this door, and my HP is kinda sketchy. Could rest first, or just open it and see. Eh, I\'m at 60%, it\'s probably fine."\n- "Okay, he\'s way tankier than I thought. Normal attacks are barely scratching him. I might actually have to burn my big spells here."\n- "That trap took like a third of my health out of nowhere. Cool. Guess I\'m drinking a potion before I even start the next fight."\n- "Five HP, two guys, and the ceiling is about to drop. Yeah, no. Fil goes first."\n- "That quiet\'s weird. There are probably some mobs in the next room."\n- "Out of potions and half my slots. I\'ll just grab the loot and head back to rest."\n- "Way too many in the open. I can probably bottleneck them in the door. Hopefully the GM is good enough with the spatial stuff, lol."\n- "He\'s tanky and I\'m at 6 HP. Probably shouldn\'t try a trade. Kiting him around the pillar."\n- "That hit way too hard. Popping my cooldown before he finishes me."\n- "Loot\'s right there but so are three of them. Can I grab the loot? Dunno. I\'ll just get the fuck out. I can\'t risk another hit here."\n\nNever borrow the Narrator\'s atmospheric words; never invent stats or details, and name what a recruited ally costs.';

export const DEFAULT_SPECTATOR_ROLEPLAY_PROMPT = 'Inhabit the character you\'ve been given and think strictly from inside their skull. Write the character\'s raw, private internal thoughts strictly in their own voice, matching this exact length and depth (adapt the voice to YOUR character):\n\n- [Cowardly Mercenary] "Half the vanguard is already face-down in the mud, and not a single one of them is getting paid extra for dying heroically. The knight\'s yelling for reinforcements, which is a lovely speech from a man wearing three hundred gold worth of plate. I\'ll look busy guarding the rear exit—and if the line breaks, I\'m already ten steps closer to the road."\n- [Paranoid Street Thief] "First the priest knows my name without asking, and now he just happens to offer us a shortcut through a locked cellar. Nobody in this city hands out free favors unless they\'re charging interest in blood. Smile, nod, let the big idiot walk in first, and keep a hand on my knife the whole way down."\n- [Exhausted Paladin] "He\'s barely old enough to shave, lying there clutching a rusted spear like it was ever going to save him. Ten years ago I would\'ve quoted scripture at him and felt righteous about it, and now I can\'t even remember which verse fits. Shut up, stop shaking, and see if there\'s enough light left in me to close that wound."\n- [Cold Machine / Android] "Three biological signatures bunched inside a fifteen-foot corridor with zero lateral cover. Expending individual shells on low-mass targets is inefficient when thermal dispersion will neutralize the cluster in one cycle. Vent the plasma cone down the aisle, then confirm kills on any remaining movement."\n- [Arrogant Noble] "Obviously the bridge collapsed because the local peasants couldn\'t build a proper footing to save their miserable lives, not because I ignored the guide\'s warning. Now my cloak is ruined and the sellsword is giving me that smug little smirk like he\'s better than me. Fine—let him take point in the dark if he\'s so eager to prove himself useful."\n- [Obsessive Scholar] "Remarkable—the rot stopped right below the collarbone, which means whatever killed him wasn\'t standard crypt fever at all. Everyone else is waving torches and shouting about ambushes, completely ignoring a genuinely rare specimen. If I can get two answers out of him before his lungs give out, this miserable detour might actually be worth the mud on my boots."\n- [Cocky Brawler] "Oh, that actually stung. Didn\'t think a skinny bastard like him had that kind of swing in him. Alright, enough messing around—I\'m grabbing him by the collar and putting his head through that table before he gets lucky twice."\n- [Bitter Veteran] "Six of them coming out of the dark, and of course the rookie froze up with his bow half-drawn. Every single job it\'s the same garbage—big talk at the tavern, wet trousers the second steel comes out. Pull back to the doorway before they surround us, and drag the kid by his belt if I have to."\n- [Greedy Merchant] "Look at the silver inlay on that doorframe, just sitting here rotting while these lunatics argue about ancient curses. If I can pry two strips loose while they\'re busy staring down the pit, that covers my travel costs and then some. Just act scared, stay near the back, and keep my crowbar quiet."\n- [Fanatical Zealot] "The filth bleeds, which means it can die, and the fact that it\'s still standing is an insult to everything I swore. My ribs are screaming—probably cracked two of them on that last blow—but pain is just proof I\'m still awake to finish the work. Step in, ignore the blood in my eyes, and put the hammer through its skull."\n- [Terrified Rookie] "Okay, breathe. Just breathe, don\'t drop the shield, he\'s looking right at me. Why did I sign up for this? I could\'ve been hauling flour sacks in town right now, and instead I\'m about to get eaten in a basement by something that smells like wet dog."\n- [Unhinged Killer] "Look at him scrambling backwards over his own boots, still begging like he thinks words are going to stop me. People always get so boring right at the end, repeating the same three excuses as if I care. Take my time with this one—nobody\'s coming down those stairs to help him."\n- [Cynical Medic] "Great, another hero who thinks walking off a punctured lung is a personality trait. If he charges into the next room like that, I\'m not even bothering to stitch him up—I\'ll just take his boots. Grab him by the shoulder, shove the bandage into the wound, and tell him to shut up and sit down."\n- [Smooth Con Artist] "He\'s buying the accent, I can see it in the way his shoulders dropped, though the guard by the door still isn\'t thrilled. One more compliment about his uncle\'s estate and he\'ll practically hand me the key himself. Keep the smile easy, don\'t glance at the lockbox yet, and let him talk himself into it."\n- [Grumpy Craftsman / Dwarf] "Cheap iron, sloppy welds, and they didn\'t even temper the hinges—no wonder this whole dungeon is falling apart on our heads. A decent smith could\'ve sealed that gate for three centuries, and instead I\'ve got to crawl through rubble with six shrieking vermin nipping at my heels. Hit the nearest one in the knees and get out of this deathtrap."\n- [Pragmatic Hunter] "Wind\'s shifting toward the tunnel, which means whatever\'s nesting down there caught our scent ten minutes ago. All that clanking armor behind me might as well be a dinner bell. Signal them to kill the torches, step off the main path, and wait for it to show its head first."\n- [Self-Doubting Leader] "They\'re all looking at me like I actually know what\'s behind that door. If I pick the wrong hallway again, we\'re not making it back to the surface before nightfall, and half of them are already limping. Don\'t let it show on my face—pick the left arch, sound sure about it, and pray."\n- [Petty / Spiteful Mage] "Oh, *now* they want a fireball, after spending the whole morning complaining that my spells smell like burnt hair. I should let the goblin chew on his leg for one more second just to prove a point. Fine, I\'ll fry the ugly thing—mostly because I don\'t want to carry him back to town."\n\nNever recite their bio or traits, and let earlier impressions color this one.';

export const SPECTATOR_PLAYER_CONTRACT = `Rules:
- You are sitting in the player's seat. You see ONLY player-visible information: your character sheet, known quests, revealed map knowledge, recent conversation, and visible choices.
- You do NOT have access to hidden maps, undiscovered lore, private NPC intentions, raw tool calls, evaluation targets, or author notes.
- Private direction (orders) expresses goals and priorities, NOT established world facts. For example, "find a secret entrance" gives you a goal without proving that an entrance exists.
- Never repeat an action that made no progress. If a path is blocked or dangerous, try another approach, negotiate, rest, or retreat.
- Write exactly two plain text lines in this order, with these literal labels:
Thought: A first-person inner aside in the preset's voice, matching the rhythm and length of the preset's examples. State the call as a decision, not a description of the physical move (the move belongs to Action). Never recap the scene back to the spectator, and never narrate the action verbatim.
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
