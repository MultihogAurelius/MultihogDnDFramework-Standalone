import { normalizeCalendarDates } from './calendar-date.js';
import { CHARACTER_PROGRESSION_PROMPT_RULE, DEFAULT_STOCK_PROMPTS, PARTY_PROGRESSION_PROMPT_RULE, resolveCombatPrompt, resolveTimePromptKey } from '../extensions/multihog/constants.js';
import { formatXpTablePromptBlock } from './xp-progression.js';

const DEFEATED_COMBATANTS_PROMPT_RULE = '- DEFEATED COMBATANTS: Mark defeated enemies as Status: Defeated. Do not omit them from the memo.';
const COMBAT_SIDES_PROMPT_RULE = '- COMBAT SIDES: Group combatants under ENEMIES: and NON-PARTY ALLIES: headers, with enemies first. NON-PARTY ALLIES are allied combatants who are NOT listed in [PARTY]. Never put any [PARTY] member in [COMBAT]. Include both headers when non-party allies are present; otherwise include ENEMIES: only.';
const ONE_COMBATANT_PER_ENTRY_PROMPT_RULE = '- ONE ENTRY PER COMBATANT (NEVER BUNDLE): Output a separate, individual stat block for every single enemy and non-party ally — NEVER bundle or group multiple creatures into one block (e.g., never "Goblin Raiders (4)", "Bandits 1–4", or "Info: each"). Give each individual creature its own named/numbered block with its own HP and status; identical numbered grunts may share a grouped entry on the Initiative/Turn Order: line (e.g. "Goblin Raiders (22)") while every stat block stays discrete.';

export function buildTrackerPatchInstruction(modules) {
    if (!modules.character && !modules.party) return '';
    const ownerTargets = [modules.character && '[CHARACTER]', modules.party && '[PARTY]'].filter(Boolean).join(' or ');
    const categories = [modules.spells && 'Spells', modules.abilities && 'Abilities',
        modules.character && modules.inventory && 'Inventory',
        (modules.character || modules.party) && 'Combat',
        (modules.character || modules.party) && 'Status'].filter(Boolean);
    const diffCategories = categories.filter(category => category !== 'Status');
    const entryCategories = categories.filter(category => category !== 'Spells' && category !== 'Combat');
    const diffLines = [
        modules.spells && '  - Spells: `Item: Level N Slot`, negative signed integer `Change:` (actual slot level spent, including upcasts; no cantrips).',
        modules.abilities && '  - Abilities: `Item:` exact ability name only, signed integer `Change:` (e.g. `-1`). The existing row must end with `; current/max per cadence`.',
        modules.character && modules.inventory && '  - Inventory (player only): insert `Group: Gear` or `Group: Other Items` right after `Category: Inventory`. `Item:` name without bullet, emoji, rarity, `xN`, or stats; signed integer `Change:` for explicit `xN` stacks only (min `x1`; use `Action: REMOVE` for the last unit).',
        '  - Combat: `Item: Total AC`, signed integer `Change:` (e.g. `+3` or `-3`).',
    ].filter(Boolean);
    const exampleCategory = modules.spells ? 'Spells' : modules.abilities ? 'Abilities' : 'Combat';
    const exampleItem = exampleCategory === 'Spells' ? 'Level 1 Slot' : exampleCategory === 'Combat' ? 'Total AC' : 'Exact ability name';
    const entryNotes = [
        modules.character && modules.inventory && 'For `Inventory` (player only, unequipped items only), insert `Group: Gear` or `Group: Other Items` right after `Category: Inventory`. Include the leading `- `, emoji, rarity tag, and worth; omit `[E]`.',
        modules.abilities && 'For `Abilities`, omit `[PARTY]`\'s `Abilities:` prefix; use `Name (effect)` or `Name (effect; current/max per cadence)`.',
        'For `Status`, pass one status effect only (never the full `Status:` line).',
    ].filter(Boolean);
    return `### PATCHES FOR THIS TURN
Only built-in modules support [PATCH]. Never use any PATCH action for custom modules or game systems, even if a field resembles an allowed category. Return each changed custom section in full, preserving unchanged entries.

For confirmed changes in the current narration only, use standalone [PATCH] blocks instead of reprinting unchanged sections. This overrides block persistence. Always set \`Action:\` to the exact action (\`DIFF\`, \`ADD\`, \`REMOVE\`, or \`REPLACE\`), one field per line, in the exact order shown. Never mix fields from different actions (never put \`Entry:\`, \`ADD:\`, \`REMOVE:\`, \`Old:\`, or \`New:\` inside \`Action: DIFF\`).

Allowed categories: ${categories.join(', ')}. Use only enabled categories and existing sections. \`Entity:\` must be the exact name from the HP header without its class suffix and must uniquely identify a character in ${ownerTargets} (NEVER use [PATCH] for [COMBAT] enemies or non-party allies; use full [COMBAT] sections for those).

1. \`Action: DIFF\` (${diffCategories.join(', ')} only — NEVER \`Status\`):
[PATCH]
Action: DIFF
Entity: Exact name
Category: ${exampleCategory}
Item: ${exampleItem}
Change: -1
[/PATCH]
\`Change:\` is ALWAYS a nonzero signed integer like \`-1\` or \`+3\` (never \`1/3 per long rest\`).
${diffLines.join('\n')}

2. \`Action: ADD\`, \`Action: REMOVE\`, or \`Action: REPLACE\` (${entryCategories.join(', ')} only — NEVER \`Spells\` or \`Combat\`):
[PATCH]
Action: ADD
Entity: Exact name
Category: Status
Entry: (+) Effect Name (effect, duration)
[/PATCH]
[PATCH]
Action: REMOVE
Entity: Exact name
Category: Status
Old: (+) Exact Existing Effect (effect, duration)
[/PATCH]
[PATCH]
Action: REPLACE
Entity: Exact name
Category: Status
Old: (+) Exact Existing Effect (old effect, duration)
New: (+) Exact Existing Effect (new effect, duration)
[/PATCH]
${entryNotes.join('\n')}

Status and its dependent stat changes (such as \`Total AC\`) must share the same optional \`Group ID:\` line immediately after \`Action:\` (e.g. \`Group ID: 1\`) so they succeed or fail together.
Consuming or expending an already-active \`Status\` buff (such as Bardic Inspiration) removes it from the holder's \`Status\` only — do not decrement the granter's ability or spell slot unless a new use is granted this turn.
Combine changes per target. Never double-apply in a returned section. Copy patched rows unchanged if also returning that sheet. Use complete sections for Long Rest, equipment, spell selection, complex or dependent changes. Never replay past events. A command alone counts as a change. Output NO_CHANGES_DETECTED alone only for no change.`;
}

export function buildModulesInstructionText(settings) {
    let modulesText = '';
    const promptsMap = settings.stockPrompts || DEFAULT_STOCK_PROMPTS;

    modulesText += '### CORE MODULES\n';
    for (const [key, prompt] of Object.entries(promptsMap)) {
        // Never emit helper prompts as their own modules
        if (key === 'xp' || key === 'time_24h' || key === 'time_ddmmyy' || key === 'time_ddmmyy_24h') continue;

        if (key === 'quests' && settings.syspromptModules?.quests === false) continue;
        if (settings.modules[key]) {
            let p = key === 'combat' ? resolveCombatPrompt(prompt) : prompt;
            if (key === 'benched party') {
                if (/Infer benching\/reunion from the narrative/i.test(p)) p = DEFAULT_STOCK_PROMPTS[key];
                p = p.replace(/^(?:Bench ETAs:|The ETA must always be|ETA \[BENCH\] example:).*$/gim, '').trim();
            }
            if (key === 'character' && settings.modules.xp !== false) p += '\n' + CHARACTER_PROGRESSION_PROMPT_RULE;
            if (key === 'party') {
                p = p.replace(/^\[PARTY\] is the active roster.*output \[BENCH\] only.*$/gim,
                    '[PARTY] is the active roster. The server records temporary departures before the State Tracker runs.');
                if (!p.includes(PARTY_PROGRESSION_PROMPT_RULE)) p = `${p}\n${PARTY_PROGRESSION_PROMPT_RULE}`;
            }

            // ── Dynamic prompt customization for Quests ──────────────────────
            if (key === 'quests') {
                const isDeadlines = !!settings.syspromptModules?.questsDeadlines;
                const isFrustration = !!settings.syspromptModules?.questsFrustration;
                if (settings.useDdMmYyFormat) {
                    p = p
                        .replace(/Day 1/g, '01 Jan 2026')
                        .replace(/Day 4/g, '04 Jan 2026')
                        .replace(/Day N/g, 'DD MMM YYYY');
                }
                if (!isDeadlines) p = p.replace(/\n\s*DEADLINE:.*?\n/g, '\n');
                if (!isFrustration) {
                    p = p.replace(/\n\s*FRUSTRATION_COEFF:.*?\n/g, '\n');
                    p = p.replace(/\n- On quest creation, set FRUSTRATION_COEFF.*\n/g, '\n');
                    p = p.replace(/\n- For NPC-given quests only[^\n]*\n/g, '\n');
                    p = p.replace(/\n- Omit FRUSTRATION_COEFF for emergent\/self-imposed quests[^\n]*\n/g, '\n');
                    p = p.replace(/\n- For emergent\/self-imposed quests: set TYPE: emergent, use GIVER: Self @ —, and omit FRUSTRATION_COEFF entirely \(no NPC expects completion\)\.\n/g, '\n- For emergent/self-imposed quests: set TYPE: emergent and use GIVER: Self @ —.\n');
                }
            }

            // ── Dynamic prompt swap for Time Module ─────────────────────────
            if (key === 'time') {
                const timeKey = resolveTimePromptKey(settings);
                if (timeKey !== 'time') {
                    p = promptsMap[timeKey] || DEFAULT_STOCK_PROMPTS[timeKey];
                }
                p = p.replace(/Use this to track out-of-combat buff durations by comparing to the PRIOR MEMO's time\./gi,
                    'Do not decrement out-of-combat status durations; the framework counts them down from the clock.');
            }

            // This is a state-transport invariant, not theme text. Keep it active
            // for legacy and customized COMBAT prompts without modifying the saved prompt.
            if (key === 'combat' && !/\bDEFEATED COMBATANTS\s*:/i.test(p)) {
                p = `${p}\n${DEFEATED_COMBATANTS_PROMPT_RULE}`;
            }
            if (key === 'combat' && !/\bNON-PARTY\s+ALLIES\b/i.test(p)) {
                p = `${p}\n${COMBAT_SIDES_PROMPT_RULE}`;
            }
            if (key === 'combat' && !/\bONE ENTRY PER COMBATANT\b/i.test(p)) {
                p = `${p}\n${ONE_COMBATANT_PER_ENTRY_PROMPT_RULE}`;
            }

            if (settings.useDdMmYyFormat) p = normalizeCalendarDates(p.replace(/DD\/MM\/YYYY/gi, 'DD MMM YYYY'));
            modulesText += `- [${key.toUpperCase()}]: ${p}\n`;
        }
    }

    if (settings.modules.party && Object.hasOwn(promptsMap, 'party')) {
        modulesText += `\n${formatXpTablePromptBlock('Companion cumulative XP by level (PARTY_XP_TABLE)')}\n`;
    }

    // Only inject timing anchor on first turn of new campaign (before [TIME] block exists in memo).
    // Once the State Tracker has written the initial [TIME] block, it manages time itself.
    if (settings.initialDate && !settings.currentMemo?.match(/\[TIME\]/i)) {
        modulesText += `\n### CAMPAIGN TIMING RULES\n- The campaign starting date is ${normalizeCalendarDates(settings.initialDate)}. Ensure the very first [TIME] block and all early timeline entries align with this starting anchor.\n`;
    }

    const enabledCustomFields = (settings.customFields || []).filter(f => f.enabled && f.tag && f.tag.toUpperCase() !== 'XP');
    if (enabledCustomFields.length > 0) {
        modulesText += '\n### CUSTOM MODULES AND GAME SYSTEMS\n';
        enabledCustomFields.forEach(f => {
            const instruction = buildModuleFormatInstruction(f);
            modulesText += `- [${f.tag.toUpperCase()}] (custom, full section only, no PATCH)${instruction ? ': ' + instruction : ''}\n`;
        });
    }
    return modulesText.trim();
}

export function buildModuleFormatInstruction(field) {
    return field.prompt || '';
}

