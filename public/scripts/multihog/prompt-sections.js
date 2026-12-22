import { customGuidance } from './custom-rng.js';
import { normalizeCalendarDates } from './calendar-date.js';
/**
 * Pure section parsing, ordering and transforms shared by the server composer
 * and the Control Room. No host settings, DOM, or extension runtime imports.
 */
import { DC_SCALE_PROMPT, QUESTS_NARRATOR } from '../extensions/multihog/constants.js';
import { getNpcRelationshipMax } from '../extensions/multihog/src/state/relationship-math.js';
import { buildRelationshipTrackingSysprompt } from '../extensions/multihog/src/state/relationship-prompts.js';
import { buildNarrativePacingSection } from '../extensions/multihog/src/state/narrative-pacing.js';

/** Matches sysprompt section tag names, including bracket-prefixed tags like [PARTY]_mechanics. */
const SYSPROMPT_TAG_NAME = '(?:\\[[^\\]]+\\][\\w_-]*|\\w[\\w_-]*)';

/** Extracts the top-level (non-nested) <tag>...</tag> sections from a raw sysprompt text. */
export function extractTopLevelSections(rawText) {
    const sections = [];
    const re = new RegExp(`<(${SYSPROMPT_TAG_NAME})>([\\s\\S]*?)<\\/\\1>`, 'g');
    let m;
    while ((m = re.exec(rawText || ''))) {
        sections.push({ tag: m[1], content: m[2].trim() });
    }
    return sections;
}


/** True if `content` is empty or just an empty XML wrapper (e.g. <tag>\n\n</tag>). */
export function isBlankSectionContent(content) {
    const trimmed = (content || '').trim();
    if (!trimmed) return true;
    return new RegExp(`^<(${SYSPROMPT_TAG_NAME})>\\s*<\\/\\1>$`).test(trimmed);
}


/**
 * Applies the built-in per-tag content transform (relationship_tracking swap,
 * rng_system disabled-fallback text, quests instruction/hardcore-mode stripping,
 * footer time-format) to one base section in isolation. Returns the full
 * `<tag>...<tag>` block, or '' if the transform determines it should be omitted.
 */
export function transformBaseSectionContent(tag, innerContent, settings) {
    const mods = settings.syspromptModules || {};
    const custom = settings.customRng != null && settings.rngEnabled;
    const d100Mode = !custom && !!settings.diceD100Mode;
    if (custom && tag === 'rng_system') return customGuidance(settings.customRng);
    if (custom && ['combat', 'loot', 'random_events', 'resting'].includes(tag)) {
        innerContent = innerContent
            .replace(/In danger, set a DC before rolling an unmodified d20\..*?State the rest type/, 'In danger, check for interruption using the game rules. State the rest type')
            .replace(/^- Nat 20 = crit:.*\r?\n- Nat 1 =.*\r?\n- Advantage\/Disadvantage: roll 2d20.*$/m, '- Resolve criticals, advantage and disadvantage under the game rules.')
            .replace(/Death save each turn start \(d20, no mods\):.*?Damage taken at 0 HP/, 'Resolve death saves each turn under the game rules. Damage taken at 0 HP')
            .replace(/^- Once loot is found, make a separate unmodified d20 quality roll:.*$/m, '- Once loot is found, check its quality under the game rules.')
            .replace(/^Occasionally during travel or time skips, roll an unmodified d20\..*$/m, 'Occasionally check for random events during travel or time skips. Resolve rest interruption separately.');
    }

    if (tag === 'narrative') {
        return buildNarrativePacingSection(settings.narrativePacing, settings.narratorNarrativeRulesPrompt);
    }

    if (tag === 'CYOA_mode' || tag === 'level_up_protocol') {
        // CYOA is a separate first-party user-core contribution; level-up is owned by the isolated Level-Up Agent.
        return '';
    }

    if (tag === 'relationship_tracking') {
        if (!settings.npcRelationshipBars) return '';
        const relMax = getNpcRelationshipMax(settings);
        const relBody = settings.narratorRelationshipTrackingPrompt !== undefined
            ? String(settings.narratorRelationshipTrackingPrompt || '').replaceAll('{{max}}', String(relMax))
            : buildRelationshipTrackingSysprompt(relMax);
        return relBody.trim() ? `<relationship_tracking>\n${relBody}\n</relationship_tracking>` : '';
    }

    if (tag === 'rng_system' && !settings.rngEnabled) {
        const dieWord = d100Mode ? 'd100' : 'd20';
        let fallbackText = `To resolve actions, simulate a fair ${dieWord} roll internally and maintain all ROLL FORMAT rules.\n\n`;
        let matchedFormat = false;
        if (innerContent.includes('ROLL FORMAT')) {
            const rollFormatMatch = innerContent.match(/(ROLL FORMAT[\s\S]*?)(?=\n\[FALLBACK\]|$)/i);
            if (rollFormatMatch) { fallbackText += rollFormatMatch[1].trim(); matchedFormat = true; }
        } else {
            const l4 = innerContent.match(/4\.\s*(Output[\s\S]*?)(?=\n\[FALLBACK\]|$)/i);
            if (l4) { fallbackText += l4[1].replace(/5\.\s*/g, '').trim(); matchedFormat = true; }
        }
        if (!matchedFormat) {
            fallbackText += `Output rolls as \`[ROLL: 1${dieWord}+Mod vs DC X (Result: Y) -> Outcome]\` or \`[ROLL: 1${dieWord}+Mod (Result: Y) -> Outcome]\`.`;
        }
        return `<rng_system>\n${fallbackText.trim()}\n</rng_system>`;
    }

    // Derive hybrid RNG from committed [COMBAT]. Keep only the active mechanic:
    // live tool
    // rolls outside combat, then the pre-seeded queue during combat.
    if (tag === 'rng_system' && settings.rngEnabled && (settings.diceFunctionTool || d100Mode)) {
        const combatMatch = (settings.currentMemo || '').match(/\[COMBAT\]([\s\S]*?)\[\/COMBAT\]/i);
        const combatBody = combatMatch?.[1]?.trim() || '';
        const inCombat = !!combatBody && !/^END_COMBAT$/i.test(combatBody);
        const dieWord = d100Mode ? 'd100' : 'd20';
        const toolName = d100Mode ? 'RollTheDiceD100' : 'RollTheDice';
        const dcScale = settings.narratorDcScalePrompt === undefined
            ? DC_SCALE_PROMPT
            : String(settings.narratorDcScalePrompt || '').trim();
        const dcBlock = dcScale ? `\n\n${dcScale}` : '';
        if (settings.diceFunctionTool && !inCombat) {
            return `<rng_system>\nFor each roll, call ${toolName} with the DC included in the tool parameters; set the DC before seeing the result. Output the DC, roll, and success/failure in parentheses. Use one formula per call. Independent rolls may use parallel calls. For table lookups use the raw result, ignoring pass/fail.${d100Mode ? ' For percentage checks, pass the trigger chance as dc (roll ≤ dc).' : ''}${dcBlock}\n</rng_system>`;
        }

        if (d100Mode) {
            return `<rng_system>
[RNG_QUEUE_d100 v7.0] is internal. Consume d100 lines in order, wrapping after 30. Reveal each roll only as it occurs.
For checks against a percentage, roll ≤ that percentage. For listed attack bonuses and fixed DCs, convert the percentile to 1–20 by rounding up (roll / 5) before adding modifiers. Use the raw percentile for criticals, death saves, loot, travel and rest.
For each damage die with N sides, consume a fresh percentile. Reject values above floor(100 / N) × N and retry. The die result is 1 + ((roll − 1) modulo N).
Show the roll, modifiers, target and outcome. If no queue is provided, simulate fair rolls.${dcBlock}
</rng_system>`;
        }
        const queueName = '[RNG_QUEUE v7.0]';
        return `<rng_system>\n${queueName} is the sole RNG mechanic — internal physics, never revealed or explained.\n<rng_queue_instructions>\nPop lines in order (1, 2, 3...). Each line has labeled dice (${dieWord}=, d4=, d6=, d8=, d10=, d12=). Queue length 12, wraps on exhaustion.\n- ${dieWord} = attacks/checks. Damage dice = matching label on the same line.\n- Always fold in ability scores/proficiency. Reveal a roll only right before it appears in the narrative.\n</rng_queue_instructions>\n\nROLL FORMAT (strict):\n- Attack: *(Attack: 12 [Roll] + 1 [Mod] = 13 vs AC 14)*\n- Save / effect: *(Dexterity Save: 12 [Roll] + 3 [Mod] = 15 vs DC 14)*\n- Damage: *(Damage: d10 + 3 → 8 piercing)*${dcBlock}\n\nUnknown skill bonuses: judge from background/archetype + situational mods.\n[FALLBACK]: No queue provided → simulate a fair ${dieWord} internally, same ROLL FORMAT.\n</rng_system>`;
    }

    if (tag === 'quests') {
        let instruction = QUESTS_NARRATOR;
        if (!mods.questsFrustration) {
            instruction = instruction.replace(/\n?- ?Quest MOOD \(in STATE MEMO, from time pressure \+ FRUSTRATION_COEFF\) should guide questgiver tone for NPC-given quests only\./g, '');
        }
        let result = `<quests>\n${instruction.trim()}\n</quests>`;
        if (!mods.questsDeadlines) {
            result = result.replace(/- Assign an in-world Deadline.*\n/g, '');
            result = result.replace(/- Set auto_fail to true for quests.*\n/g, '');
            result = result.replace(/- If a duration is given.* Day N.*\n/g, '');
        }
        return result;
    }

    if (tag === '[PARTY]_mechanics') {
        let content = innerContent.replace(/\s*<bench_ETA_system>[\s\S]*?<\/bench_ETA_system>/gi, '').trim();
        if (settings.enabled === false || settings.paused || settings.modules?.party === false) {
            content = content.replace(/^When a new companion actually joins, call join_party.*$/m, '').trim();
        }
        if (mods.party_bench === false) {
            content = content.replace(/\s*<leaving_vs_benching>[\s\S]*?<\/leaving_vs_benching>/i, '').trim();
        }
        return `<[PARTY]_mechanics>\n${content}\n</[PARTY]_mechanics>`;
    }

    if (tag === 'party_bench') {
        return '';
    }

    if (tag === 'dungeon_reality_and_hidden_mapping') {
        return `<dungeon_reality>\n${innerContent.trim()}\n</dungeon_reality>`;
    }

    if (tag === 'end_of_output_footer') {
        let footerContent = `<end_of_output_footer>\n${innerContent.trim()}\n</end_of_output_footer>`;
        if (settings.use24hTime) {
            footerContent = footerContent.replace(/\[HH:MM AM\/PM\]/g, '[HH:MM] (24-hour clock, NO AM/PM)');
        }
        if (settings.useDdMmYyFormat) {
            footerContent = normalizeCalendarDates(footerContent.replace(/Day\s+\[X\]|DD\/MM\/YYYY/gi, match => /^day/i.test(match) ? '[DD MMM YYYY]' : 'DD MMM YYYY'));
        }
        if (settings.useDdMmYyFormat) {
            const example = settings.use24hTime ? '23:27, 01 Jan 2026' : '11:27 AM, 01 Jan 2026';
            footerContent = footerContent.replace('\n</end_of_output_footer>',
                '\nWrite calendar dates with a three-letter English month. Example timestamp: ' + example + '.\n</end_of_output_footer>');
        }
        return footerContent;
    }

    // Default: wrap inner content in the section tag
    let result = `<${tag}>\n${innerContent.trim()}\n</${tag}>`;

    // ── d100 Mode substitutions ─────────────────────────────────────────────
    // Applied last so they work across all sections (rng_system, constraints, etc.)
    if (d100Mode) {
        // Preserve the twenty equally likely outcomes of fixed tables. Ordinary
        // checks still use the configured percentile mechanic.
        if (tag === 'loot') {
            result = result.replace('1–5 Junk/broken | 6–10 Common | 11–15 Useful/quality | 16–19 Rare/notable | 20 Exceptional',
                '1–25 Junk/broken | 26–50 Common | 51–75 Useful/quality | 76–95 Rare/notable | 96–100 Exceptional');
        } else if (tag === 'random_events') {
            result = result.replace('≥10 = event occurs', '≤55 = event occurs')
                .replace('≤8 negative, 9–11 ambiguous, ≥12 favorable', '≤40 negative, 41–55 ambiguous, ≥56 favorable');
        } else if (tag === 'resting') {
            result = result.replace('set a DC before rolling an unmodified d20. Roll < DC = interrupted. Use an easier DC for Short Rest (usually <8 unless very hostile).',
                'set the interruption chance before rolling an unmodified d100. Roll ≤ chance = interrupted. Use a lower chance for Short Rest (usually ≤30% unless very hostile).');
        } else if (tag === 'combat') {
            result = result.replaceAll('Nat 20 =', 'Natural 96–100 =').replaceAll('Nat 1 =', 'Natural 1–5 =')
                .replace('roll 2d20', 'roll twice on d100')
                .replace('10+ success, <10 fail', '46+ success, <46 fail');
        }
        result = result
            .replace(/\bRollTheDice\b/g, 'RollTheDiceD100')
            .replace(/\[RNG_QUEUE v7\.0\]/g, '[RNG_QUEUE_d100 v7.0]')
            .replace(/\[\/RNG_QUEUE\]/g, '[/RNG_QUEUE_d100]')
            .replace(/\b1d20\b/g, '1d100')
            .replace(/\bd20\b/gi, 'd100')
            .replace(/(?:The\s+)?first\s+number\s+in\s+each\s+entry\s+is\s+the\s+d100\s+result/gi, 'Each entry in the queue is a d100 result')
            .replace(/(queue\s+length(?:\s+is|:)\s+)12/gi, '$130');
    }

    return result;
}

/**
 * Reconciles settings.syspromptSectionOrder against the live set of base tags and
 * orderable library entries. Unlocked overrides only appear in their base:<tag>
 * slot when they belong to the current campaign. Drops
 * stale keys, appends missing base tags defensively, and inserts any new library
 * entries right before base:constraints (matching the legacy "append before
 * <constraints>" behavior) or at the end if there's no constraints row.
 * Mutates + returns settings.syspromptSectionOrder.
 * @param {object} settings
 * @param {{tag:string, content:string}[]} baseSections - from extractTopLevelSections()
 * @returns {string[]}
 */
export function normalizeSectionOrder(settings, baseSections) {
    if (!Array.isArray(settings.syspromptSectionOrder)) settings.syspromptSectionOrder = [];
    settings.syspromptSectionOrder = settings.syspromptSectionOrder.map(key =>
        key === 'base:party_join_leave' ? 'base:[PARTY]_mechanics' : key,
    );
    (settings.customSyspromptLibrary || []).forEach(p => {
        if (p.baseTag === 'party_join_leave') p.baseTag = '[PARTY]_mechanics';
    });
    const library = settings.customSyspromptLibrary || [];
    const orderableLibKeys = new Set(library
        .filter(p => p.origin !== 'unlocked_base')
        .map(p => `lib:${p.id}`));
    const baseKeys = baseSections.map(s => `base:${s.tag}`);
    const baseKeySet = new Set(baseKeys);

    let order = settings.syspromptSectionOrder.filter(key => {
        if (key.startsWith('base:')) return baseKeySet.has(key);
        if (key.startsWith('lib:')) return orderableLibKeys.has(key);
        return false;
    });

    baseKeys.forEach(key => {
        if (order.includes(key)) return;
        const fileIdx = baseKeys.indexOf(key);
        let insertAt = order.length;
        for (let i = fileIdx - 1; i >= 0; i--) {
            const earlierPos = order.indexOf(baseKeys[i]);
            if (earlierPos !== -1) {
                insertAt = earlierPos + 1;
                break;
            }
        }
        if (insertAt === order.length) {
            for (let i = fileIdx + 1; i < baseKeys.length; i++) {
                const laterPos = order.indexOf(baseKeys[i]);
                if (laterPos !== -1) {
                    insertAt = laterPos;
                    break;
                }
            }
        }
        order.splice(insertAt, 0, key);
    });

    // Keep CYOA_mode directly above constraints when reconciling saved order.
    const cyoaKey = 'base:CYOA_mode';
    const constraintsKey = 'base:constraints';
    const cyoaIdx = order.indexOf(cyoaKey);
    const constraintsIdxForCyoa = order.indexOf(constraintsKey);
    if (cyoaIdx !== -1 && constraintsIdxForCyoa !== -1 && cyoaIdx > constraintsIdxForCyoa) {
        order.splice(cyoaIdx, 1);
        order.splice(constraintsIdxForCyoa, 0, cyoaKey);
    }

    const newLibKeys = [...orderableLibKeys].filter(key => !order.includes(key));
    if (newLibKeys.length) {
        const constraintsIdx = order.indexOf('base:constraints');
        if (constraintsIdx === -1) {
            order.push(...newLibKeys);
        } else {
            order.splice(constraintsIdx, 0, ...newLibKeys);
        }
    }

    settings.syspromptSectionOrder = order;
    return order;
}

