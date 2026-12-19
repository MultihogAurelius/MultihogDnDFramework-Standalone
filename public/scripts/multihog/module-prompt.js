import { normalizeCalendarDates } from './calendar-date.js';
import { CHARACTER_PROGRESSION_PROMPT_RULE, DEFAULT_STOCK_PROMPTS, PARTY_PROGRESSION_PROMPT_RULE, resolveCombatPrompt, resolveTimePromptKey } from '../extensions/multihog/constants.js';
import { formatXpTablePromptBlock } from './xp-progression.js';

const DEFEATED_COMBATANTS_PROMPT_RULE = '- DEFEATED COMBATANTS: Mark defeated enemies as Status: Defeated. Do not omit them from the memo.';
const COMBAT_SIDES_PROMPT_RULE = '- COMBAT SIDES: Group combatants under ENEMIES: and NON-PARTY ALLIES: headers, with enemies first. NON-PARTY ALLIES are allied combatants who are NOT listed in [PARTY]. Never put any [PARTY] member in [COMBAT]. Include both headers when non-party allies are present; otherwise include ENEMIES: only.';
const ONE_COMBATANT_PER_ENTRY_PROMPT_RULE = '- ONE ENTRY PER COMBATANT (NEVER BUNDLE): Output a separate, individual stat block for every single enemy and non-party ally — NEVER bundle or group multiple creatures into one block (e.g., never "Goblin Raiders (4)", "Bandits 1–4", or "Info: each"). Give each individual creature its own named/numbered block with its own HP and status; identical numbered grunts may share a grouped entry on the Initiative/Turn Order: line (e.g. "Goblin Raiders (22)") while every stat block stays discrete.';

export function buildTrackerPatchInstruction(modules) {
    const scopes = [modules.character && 'PLAYER', modules.party && 'PARTY'].filter(Boolean);
    const categories = [modules.spells && 'Spells', modules.abilities && 'Abilities',
        modules.character && modules.inventory && 'Inventory',
        (modules.character || modules.party) && 'Combat',
        (modules.character || modules.party) && 'Status'].filter(Boolean);
    if (!scopes.length || !categories.length) return '';
    return `### PATCHES FOR THIS TURN
For confirmed changes in the current narration only, use standalone blocks instead of reprinting unchanged sections. This overrides block persistence. Use the following field order, one field per line:
[PATCH]
Action: DIFF
Scope: ${scopes[0]}
Entity: Exact name from HP header without class suffix
Category: ${categories[0]}
${categories[0] === 'Inventory' ? 'Group: Other Items\n' : ''}Item: ${categories[0] === 'Spells' ? 'Level 1 Slot' : categories[0] === 'Combat' ? 'Total AC' : 'Exact name'}
Change: -1
[/PATCH]
Scopes: ${scopes.join(', ')}. Categories: ${categories.join(', ')}. Use only enabled categories and existing sections.
DIFF uses Item and signed integer Change. Spells: negative spends only at actual slot level, including upcasts. No cantrips. Abilities: exact name, final current/max per cadence. Inventory: PLAYER only, always insert Group: Gear or Group: Other Items after Category. Give the name without bullet, rarity, xN or stats. Change explicit xN stacks only. Combat: Item: Total AC with explicit signed integer Change.
For one ability, unequipped item, or status effect, replace Item and Change with these fields in order:
ADD: Entry (new row or status effect). REMOVE: Old (exact existing row/effect, including last stack unit). REPLACE: Old then New (same name). Use field labels like "Old: ...". Include inventory bullet, emoji, rarity and worth. Omit PARTY's Abilities: prefix.
Status and its dependent stat changes (such as Total AC) must share the same optional Group ID line immediately after Action (e.g. "Group ID: 1") so they succeed or fail together.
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
        modulesText += '\n### CUSTOM MODULES\n';
        enabledCustomFields.forEach(f => {
            const instruction = buildModuleFormatInstruction(f);
            if (instruction) {
                modulesText += `- [${f.tag.toUpperCase()}]: ${instruction}\n`;
            }
        });
    }
    return modulesText.trim();
}

export function buildModuleFormatInstruction(field) {
    return field.prompt || '';
}

