import { actorName, memoActors } from './memo-actor-identity.js';
import { isCombatMemoActive } from './combat-state.js';
import { secureRollDie } from './dice-engine.js';
import { isResolvedCombatantStatusLine, parseCombatants } from '../extensions/multihog/src/state/combat-persistence.js';

export const START_COMBAT_TOOL_NAME = 'start_combat';

export const START_COMBAT_ANTI_STUTTER_DIRECTIVE = 'Combat initialized (Round 1). Do not repeat prior narration. An explicit combat batch overrides the following instructions. Otherwise resolve actions for any combatants ahead of the player in initiative order using these authoritative stats, then present updated CYOA options for the player\'s turn.';

export function buildStartCombatDirective({ cyoaEnabled = true } = {}) {
    return cyoaEnabled
        ? START_COMBAT_ANTI_STUTTER_DIRECTIVE
        : 'Combat initialized (Round 1). Do not repeat prior narration. An explicit combat batch overrides the following instructions. Otherwise resolve actions for any combatants ahead of the player in initiative order using these authoritative stats.';
}

export const START_COMBAT_TOOL = Object.freeze({
    type: 'function',
    function: {
        name: START_COMBAT_TOOL_NAME,
        description: 'Initialize combat when hostilities break out. Pass only the rough enemy/ally cast and concise tactical context; the Combat Initializer generates authoritative stat blocks and rolls deterministic initiative.',
        parameters: {
            type: 'object',
            properties: {
                enemies: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Rough list of enemy groups/individuals with counts (e.g. ["6 Goblin Raiders", "1 Goblin Archer"]).',
                },
                allies: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Optional rough list of non-party allied combatants (e.g. ["Sergeant Vey", "Animated Skeleton"]). Omit [PARTY] members.',
                },
                context: {
                    type: 'string',
                    description: 'Concise 1-2 sentence tactical setup, expected enemy tier, and environment.',
                },
            },
            required: ['enemies', 'context'],
            additionalProperties: false,
        },
    },
});

export const JOIN_COMBAT_TOOL = {
    type: 'function',
    function: {
        name: 'join_combat',
        description: 'During active combat call before newcomers act. Supply only arrivals, never the existing cast. Wait for rolled initiative and follow the updated batch. For permanent recruits use join_party first, which automatically schedules them.',
        parameters: {
            type: 'object',
            properties: {
                ...START_COMBAT_TOOL.function.parameters.properties,
                party: { type: 'array', items: { type: 'string' }, description: 'Exact names of unscheduled active [PARTY] members only. Reuse their sheets.' },
            },
            required: ['context'],
            additionalProperties: false,
        },
    },
};

const WORD_NUMBER_SUFFIX = '(?:One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Eleven|Twelve)';
const ROMAN_SUFFIX = '(?:I|II|III|IV|V|VI|VII|VIII|IX|X)';
const TRAILING_UNIT_INDEX_RX = new RegExp(`^(.+?)\\s+(?:#?\\d+|${WORD_NUMBER_SUFFIX}|${ROMAN_SUFFIX}|[A-Z])$`);
const BUNDLED_COUNT_RX = /\(\s*(?:x|×)?\s*[2-9]\d*\s*\)|\b(?:x|×)\s*[2-9]\d*\b/i;
const BUNDLED_RANGE_RX = /\b\d+\s*[-–—]\s*\d+\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:[-–—]|\bto\b)\s*(?:two|three|four|five|six|seven|eight|nine|ten)\b/i;
const LEADING_COUNT_RX = /^[2-9]\d*\s+\S+/;
const EACH_LINE_RX = /^(?:Info\s*:\s*)?each\b|\bper\s+(?:creature|enemy|raider|goblin|combatant|ally)\b/i;
const HP_LINE_RX = /^[-*]?\s*(.+?):\s*([+-]?[\d,]+|\?+)(?:\/([\d,]+|\?+))?\s*HP\b/i;
const REF_SAVE_RX = /\bRef(?:lex)?\s*[:=]?\s*([+-]?\d+)\b/i;
const DEX_MOD_RX = /\bDEX\s*:?\s*\d+\s*\(([+-]?\d+)\)/i;
const STRUCTURED_SPELLS_LINE_RX = /^Spells\s*:\s*(.+)$/i;
const STRUCTURED_SPELLS_BODY_RX = /^(?:Cantrips\s*:|Level\s+\d+\s*\(\s*\d+\s*\/\s*\d+\s*\)\s*:)/i;
const UNSAFE_COMBATANT_NAME_RX = /(?:->|→)|[\r\n[\]:]|\(\s*[+-]?\d+(?:\.\d+)?\s*\)\s*$/;

export function isUnsafeCombatantName(name) {
    return UNSAFE_COMBATANT_NAME_RX.test(String(name || ''));
}

/** Expose `start_combat` only when combat is enabled and not currently active. */
export function buildStartCombatToolDefinition(settings = {}) {
    if (settings.enabled === false || settings.paused) return null;
    if (settings.modules?.combat === false) return null;
    if (isCombatMemoActive(settings.currentMemo)) return null;
    if (settings.isolateCombatContext !== false) {
        const tool = structuredClone(START_COMBAT_TOOL);
        tool.function.description = 'Initialize combat with the rough enemy/ally cast and a self-contained summary of the pre-combat conversation in context.';
        tool.function.parameters.properties.context.description = 'Summarize the lead-up in at most 2000 characters. This replaces earlier chat throughout combat. Include stakes, relationships, location, positioning, hazards, enemy tier, relevant prior events and unresolved player intent. Distinguish pending actions from completed ones.';
        return tool;
    }
    return START_COMBAT_TOOL;
}

function validateStringList(raw, fieldName, { required = false } = {}) {
    if (raw === undefined) {
        if (required) return { ok: false, error: `${fieldName} must be a non-empty array of strings.` };
        return { ok: true, value: [] };
    }
    if (!Array.isArray(raw)) return { ok: false, error: `${fieldName} must be an array of strings.` };
    if (required && raw.length === 0) return { ok: false, error: `${fieldName} must include at least one entry.` };
    if (raw.length > 32) return { ok: false, error: `${fieldName} cannot exceed 32 entries.` };
    const cleaned = [];
    for (const item of raw) {
        if (typeof item !== 'string') return { ok: false, error: `Every item in ${fieldName} must be a string.` };
        const trimmed = item.trim();
        if (!trimmed) return { ok: false, error: `${fieldName} entries cannot be blank.` };
        if (trimmed.length > 256) return { ok: false, error: `${fieldName} entries must be at most 256 characters.` };
        cleaned.push(trimmed);
    }
    return { ok: true, value: cleaned };
}

/** Validate and normalize arguments passed to `start_combat` by the Narrator. */
export function validateStartCombatArgs(rawArgs, { joining = false } = {}) {
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
        return { ok: false, error: 'Supply a combat request object with cast and context.' };
    }
    const enemies = validateStringList(rawArgs.enemies, 'enemies', { required: !joining });
    if (!enemies.ok) return enemies;
    const allies = validateStringList(rawArgs.allies, 'allies', { required: false });
    if (!allies.ok) return allies;
    const party = validateStringList(joining ? rawArgs.party : undefined, 'party');
    if (!party.ok) return party;
    if (!enemies.value.length && !allies.value.length && !party.value.length) {
        return { ok: false, error: 'Specify at least one newcomer.' };
    }
    if (typeof rawArgs.context !== 'string' || !rawArgs.context.trim()) {
        return { ok: false, error: 'context must be a non-empty string.' };
    }
    const context = rawArgs.context.trim();
    if (context.length > 2000) {
        return { ok: false, error: 'context must be at most 2000 characters.' };
    }
    return {
        ok: true,
        value: {
            enemies: enemies.value,
            allies: allies.value,
            ...(joining ? { party: party.value } : {}),
            context,
        },
    };
}

function cleanActorHeaderName(rawName) {
    return String(rawName || '')
        .replace(/^[-*]\s*/, '')
        .replace(/\s*\([^)]*\)\s*$/, '')
        .trim();
}

function initiativeModifier(lines) {
    for (const [field, pattern] of [
        [/^Initiative\s*:/i, /^Initiative\s*:\s*([+-]?\d+)(?=\s|$|\|)/i],
        [/^Saves\s*:/i, REF_SAVE_RX],
        [/^Attr(?:ibutes)?\s*:/i, DEX_MOD_RX],
    ]) {
        const values = lines.filter(line => field.test(line)).map(line => line.match(pattern)?.[1]).filter(Boolean);
        if (values.length) return values.length === 1 && Number.isSafeInteger(Number(values[0])) ? Number(values[0]) : null;
    }
    return null;
}

/** Keep short names used by existing schedules only where they uniquely identify a sheet. */
export function combatRoster(memo) {
    const actors = memoActors({ currentMemo: memo });
    const cards = [];
    for (const tag of ['CHARACTER', 'PARTY']) {
        const members = actors.filter(actor => actor.tag === tag);
        if (!members.length) continue;
        const lines = members[0].content.split('\n').map(line => line.trim());
        for (const [index, member] of members.entries()) {
            const player = tag === 'CHARACTER';
            cards.push({ name: member.label, role: player ? 'player' : 'party',
                lines: player ? lines : lines.slice(member.line, members[index + 1]?.line) });
            if (player) break;
        }
    }
    const counts = new Map();
    for (const { name } of cards) {
        const key = actorName(cleanActorHeaderName(name));
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const card of cards) {
        const short = cleanActorHeaderName(card.name);
        if (short && counts.get(actorName(short)) === 1) card.name = short;
    }
    return cards;
}

export function parseParticipantInitiativesFromMemo(memo, fallbackPlayerName = '') {
    const cards = combatRoster(memo);
    const participant = ({ name, lines, role }) => {
        const mod = initiativeModifier(lines);
        return { name, mod: mod ?? 0, role, ...(mod === null ? { missingModifier: true } : {}) };
    };
    const player = participant(cards.find(card => card.role === 'player')
        ?? { name: String(fallbackPlayerName || '').trim() || 'Player', lines: [], role: 'player' });
    const party = cards.filter(card => card.role === 'party' && actorName(card.name) !== actorName(player.name)
        && !card.lines.some(isResolvedCombatantStatusLine)).map(participant);
    return { player, party, all: [player, ...party] };
}

/** Extract the inner body of `[COMBAT]...[/COMBAT]`. */
export function extractCombatBlock(rawText) {
    const match = String(rawText || '').match(/\[COMBAT\]([\s\S]*?)\[\/COMBAT\]/i);
    return match ? match[1].trim() : null;
}

function parseHpNumbers(line) {
    const match = String(line || '').trim().match(HP_LINE_RX);
    if (!match) return null;
    const currentStr = String(match[2] || '').replace(/,/g, '');
    const maxStr = match[3] ? String(match[3]).replace(/,/g, '') : currentStr;
    if (!/^[+-]?\d+$/.test(currentStr) || !/^\d+$/.test(maxStr)) return null;
    const current = Number.parseInt(currentStr, 10);
    const max = Number.parseInt(maxStr, 10);
    if (!Number.isFinite(current) || !Number.isFinite(max) || max <= 0 || current < 0) return null;
    return { current, max };
}

/** Parse and validate the Combat Initializer's `[COMBAT]...[/COMBAT]` output. */
export function validateInitializedCombatBlock(rawText, { partyNames = [], requireEnemies = true, requireRef = true } = {}) {
    const body = extractCombatBlock(rawText);
    if (!body || /^END_COMBAT$/i.test(body)) {
        return { ok: false, error: 'Output must contain a non-empty [COMBAT]...[/COMBAT] block.' };
    }

    const entities = parseCombatants(body);
    if (!entities.length) {
        return { ok: false, error: 'No valid combatant stat blocks were found inside [COMBAT].' };
    }
    if (requireEnemies && !entities.some(entity => entity.side === 'enemies')) {
        return { ok: false, error: '[COMBAT] must include at least one enemy under ENEMIES:.' };
    }

    const partyExactSet = new Set((partyNames || []).map(name => String(name || '').trim().toLowerCase()).filter(Boolean));
    const partySet = new Set((partyNames || []).map(name => cleanActorHeaderName(name).toLowerCase()).filter(Boolean));
    const seenNames = new Set();
    const enriched = [];

    for (const entity of entities) {
        const name = String(entity.name || '').trim();
        const lower = name.toLowerCase();
        if (!name) {
            return { ok: false, error: 'Every combatant must have a non-empty name.' };
        }
        if (BUNDLED_COUNT_RX.test(name) || BUNDLED_RANGE_RX.test(name) || LEADING_COUNT_RX.test(name)) {
            return { ok: false, error: `Bundled combatant entry "${name}" is forbidden. Emit one separate stat block per individual creature.` };
        }
        if (isUnsafeCombatantName(name)) {
            return { ok: false, error: `Combatant name "${name}" contains reserved turn-order syntax. Remove delimiters ("->", "→"), brackets, colons, newlines, or trailing numeric scores in parentheses.` };
        }
        if (seenNames.has(lower)) {
            return { ok: false, error: `Duplicate combatant "${name}". Each individual combatant must have a unique numbered or named entry.` };
        }
        seenNames.add(lower);

        if (entity.side === 'allies' && (partyExactSet.has(lower) || partySet.has(lower) || partySet.has(cleanActorHeaderName(name).toLowerCase()))) {
            return { ok: false, error: `[PARTY] member "${name}" must not appear under NON-PARTY ALLIES:.` };
        }
        if (entity.side === 'enemies' && (partyExactSet.has(lower) || partySet.has(lower))) {
            return { ok: false, error: `Enemy "${name}" conflicts with an existing character or party member name. Use a distinct combatant name.` };
        }

        if (entity.lines.some(line => EACH_LINE_RX.test(line.trim()))) {
            return { ok: false, error: `Combatant "${name}" uses a bundled "each" multiplier line. Emit separate individual stat blocks instead.` };
        }

        if (!parseHpNumbers(entity.lines[0])) {
            return { ok: false, error: `Combatant "${name}" must specify numeric current/max HP (e.g. "${name}: 18/18 HP").` };
        }

        if (!entity.lines.some(line => /^Att\/def\s*:/i.test(line))) {
            return { ok: false, error: `Combatant "${name}" is missing an Att/def: line.` };
        }

        const savesLine = entity.lines.find(line => /^Saves\s*:/i.test(line));
        const refMatch = savesLine?.match(REF_SAVE_RX);
        if (requireRef && (!savesLine || !refMatch)) {
            return { ok: false, error: `Combatant "${name}" must include a Saves: line with a numeric Ref modifier (e.g. "Saves: Fort +2, Ref +4, Will +1").` };
        }

        if (!entity.lines.some(line => /^Status\s*:/i.test(line))) {
            return { ok: false, error: `Combatant "${name}" is missing a Status: line.` };
        }

        for (const line of entity.lines) {
            const spellsMatch = line.match(STRUCTURED_SPELLS_LINE_RX);
            if (spellsMatch && !STRUCTURED_SPELLS_BODY_RX.test(spellsMatch[1].trim())) {
                return { ok: false, error: `Combatant "${name}" has an unstructured Spells: line. Use "Cantrips: ..." and "Level N (avail/max): ...".` };
            }
        }

        enriched.push({
            ...entity,
            refMod: refMatch ? Number.parseInt(refMatch[1], 10) : 0,
        });
    }

    return { ok: true, entities: enriched };
}

export function stripTrailingUnitIndex(name) {
    const match = String(name || '').trim().match(TRAILING_UNIT_INDEX_RX);
    return match ? match[1].trim() : null;
}

export function pluralizeGroupName(base) {
    const trimmed = String(base || '').trim();
    if (!trimmed) return trimmed;
    if (/s$/i.test(trimmed)) return trimmed;
    if (/[^aeiou]y$/i.test(trimmed)) return `${trimmed.slice(0, -1)}ies`;
    if (/(?:ch|sh|x|z)$/i.test(trimmed)) return `${trimmed}es`;
    return `${trimmed}s`;
}

const ROLE_PRIORITY = Object.freeze({
    player: 0,
    party: 1,
    allies: 2,
    enemies: 3,
});

/** Roll one independent d20 plus modifier per participant, including numbered creatures. */
export function rollCombatInitiative(entities, partyParticipants = [], { rollDie = secureRollDie } = {}) {
    const slots = [];
    for (const member of partyParticipants || []) {
        const mod = Number.isFinite(Number(member?.mod)) ? Math.trunc(Number(member.mod)) : 0;
        slots.push({
            label: String(member?.name || 'Player').trim(),
            mod,
            ...(member.missingModifier ? { missingModifier: true } : {}),
            role: member?.role === 'party' ? 'party' : 'player',
            members: [String(member?.name || 'Player').trim()],
        });
    }

    for (const entity of entities || []) {
        const mod = Number.isFinite(Number(entity.refMod)) ? Math.trunc(Number(entity.refMod)) : 0;
        slots.push({
            label: entity.name,
            mod,
            role: entity.side === 'allies' ? 'allies' : 'enemies',
            members: [entity.name],
        });
    }

    const entries = slots.map(slot => {
        const d20 = rollDie(20);
        if (!Number.isInteger(d20) || d20 < 1 || d20 > 20) {
            throw new RangeError('Invalid d20 initiative roll.');
        }
        return {
            ...slot,
            d20,
            total: d20 + slot.mod,
        };
    });

    entries.sort((a, b) => {
        if (b.total !== a.total) return b.total - a.total;
        if (b.mod !== a.mod) return b.mod - a.mod;
        const roleDiff = (ROLE_PRIORITY[a.role] ?? 9) - (ROLE_PRIORITY[b.role] ?? 9);
        if (roleDiff !== 0) return roleDiff;
        return a.label.localeCompare(b.label);
    });

    const orderLine = `Initiative/Turn Order: ${entries.map(entry => `${entry.label} (${entry.total})`).join(' -> ')}`;
    return { orderLine, entries };
}

/** Assemble the canonical `[COMBAT]...[/COMBAT]` block from validated entities and initiative order. */
export function assembleCanonicalCombatBlock({ entities, orderLine, round = 1 }) {
    const enemies = (entities || []).filter(entity => entity.side === 'enemies');
    const allies = (entities || []).filter(entity => entity.side === 'allies');
    const lines = [
        '[COMBAT]',
        `COMBAT ROUND ${round}`,
        orderLine,
        'ENEMIES:',
        ...enemies.flatMap(entity => entity.lines),
    ];
    if (allies.length) {
        lines.push('NON-PARTY ALLIES:', ...allies.flatMap(entity => entity.lines));
    }
    lines.push('[/COMBAT]');
    return lines.join('\n');
}

function formatSignedMod(mod) {
    return mod >= 0 ? `+${mod}` : `${mod}`;
}

/** Parse and validate an LLM-authored `Initiative/Turn Order:` line (scored or bare names). */
export function parseAndValidateTurnOrder(rawText, { entities = [], partyParticipants = [] } = {}) {
    const body = extractCombatBlock(rawText);
    if (!body) {
        return { ok: false, error: 'Output must contain a [COMBAT]...[/COMBAT] block.' };
    }
    const orderMatch = body.match(/^\s*Initiative(?:\s*\/\s*turn order)?\s*:\s*(.+)$/im);
    if (!orderMatch) {
        return { ok: false, error: 'Missing "Initiative/Turn Order:" line inside [COMBAT]. List every active combatant and party member separated by "->".' };
    }

    const expected = new Map();
    for (const member of partyParticipants || []) {
        const name = String(member?.name || '').trim();
        if (!name) continue;
        const role = ['player', 'party', 'enemies', 'allies'].includes(member?.role)
            ? member.role
            : 'player';
        expected.set(name.toLowerCase(), {
            name,
            role,
        });
    }
    for (const entity of entities || []) {
        const name = String(entity?.name || '').trim();
        if (!name) continue;
        expected.set(name.toLowerCase(), {
            name,
            role: entity.side === 'allies' ? 'allies' : 'enemies',
        });
    }

    const rawTokens = orderMatch[1].split(/\s*(?:->|→)\s*/).map(token => token.trim()).filter(Boolean);
    if (!rawTokens.length) {
        return { ok: false, error: '"Initiative/Turn Order:" must not be empty.' };
    }

    const parsed = [];
    const seen = new Set();
    for (const token of rawTokens) {
        const exactBare = expected.has(token.toLowerCase());
        const scored = exactBare ? null : token.match(/^(.+?)\s*\(([+-]?\d+(?:\.\d+)?)\)$/);
        const rawName = (scored ? scored[1] : token).trim();
        const score = scored ? Number(scored[2]) : null;
        if (score !== null && (!Number.isFinite(score) || Math.abs(score) > Number.MAX_SAFE_INTEGER)) {
            return { ok: false, error: `Invalid initiative score in "${token}".` };
        }
        const key = rawName.toLowerCase();
        const target = expected.get(key);
        if (!target) {
            return { ok: false, error: `Unknown participant "${rawName}" in Initiative/Turn Order:. Include only active party members and initialized combatants.` };
        }
        if (seen.has(key)) {
            return { ok: false, error: `Duplicate participant "${target.name}" in Initiative/Turn Order:. List each participant exactly once.` };
        }
        seen.add(key);
        parsed.push({
            label: target.name,
            role: target.role,
            members: [target.name],
            score,
        });
    }

    const missing = [...expected.entries()]
        .filter(([key]) => !seen.has(key))
        .map(([, info]) => info.name);
    if (missing.length) {
        return { ok: false, error: `Initiative/Turn Order: is missing: ${missing.join(', ')}. Include every active party member and combatant.` };
    }

    const scoredCount = parsed.filter(entry => entry.score !== null).length;
    if (scoredCount > 0 && scoredCount < parsed.length) {
        return { ok: false, error: 'Initiative/Turn Order: cannot mix scored and unscored participants. Include a numeric score in parentheses for every participant or omit scores for all of them.' };
    }
    const allScored = scoredCount === parsed.length;
    let entries;
    if (allScored) {
        // Stable descending sort when all entries carry explicit numeric scores.
        entries = parsed
            .map((entry, idx) => ({ ...entry, idx }))
            .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
            .map(({ idx: _idx, score, ...rest }) => ({ ...rest, total: score }));
    } else {
        // Preserve LLM-authored order with synthetic descending sort keys spaced for readability.
        entries = parsed.map(({ score: _score, ...rest }, idx) => ({
            ...rest,
            total: (parsed.length - idx) * 10,
        }));
    }

    const orderLine = allScored
        ? `Initiative/Turn Order: ${entries.map(entry => `${entry.label} (${entry.total})`).join(' -> ')}`
        : `Initiative/Turn Order: ${entries.map(entry => entry.label).join(' -> ')}`;

    return { ok: true, orderLine, entries, scored: allScored };
}

/** Format the finalized tool response in system-driven (`llm`) initiative mode. */
export function formatLlmStartCombatToolResult({ combatBlock, entries, batchRolls = [], directive = START_COMBAT_ANTI_STUTTER_DIRECTIVE }) {
    const lines = [combatBlock, ''];
    if (batchRolls.length) {
        lines.push('Initiative Rolls:');
        for (const roll of batchRolls) {
            const detail = Array.isArray(roll.rolls) && roll.rolls.length ? ` [${roll.rolls.join(', ')}]` : '';
            lines.push(`- ${roll.who}: ${roll.formula}${detail} = ${roll.total}`);
        }
        lines.push('');
    } else if (entries?.length) {
        lines.push(`Turn Order: ${entries.map(entry => entry.label).join(' -> ')}`, '');
    }
    lines.push(directive);
    return lines.join('\n');
}

export function initiativeWarning(entries) {
    if (!Array.isArray(entries)) return '';
    const names = entries.filter(entry => entry?.missingModifier).map(entry => entry.label);
    return names.length ? names.join(', ') + ' used +0 because no unique initiative modifier was found.' : '';
}

/** Format the finalized `start_combat` tool response returned to the Narrator. */
export function formatStartCombatToolResult({ combatBlock, entries, directive = START_COMBAT_ANTI_STUTTER_DIRECTIVE }) {
    const rollLines = (entries || [])
        .map(entry => `- ${entry.label}: d20(${entry.d20}) + Modifier(${formatSignedMod(entry.mod)}) = ${entry.total}`);
    return [
        combatBlock,
        '',
        'Initiative Rolls:',
        ...rollLines,
        ...[initiativeWarning(entries)].filter(Boolean),
        '',
        directive,
    ].join('\n');
}
