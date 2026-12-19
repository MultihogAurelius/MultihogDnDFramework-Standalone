import { normalizeCalendarDates } from './calendar-date.js';
import { CHARACTER_PROGRESSION_PROMPT_RULE, DEFAULT_STOCK_PROMPTS, PARTY_PROGRESSION_PROMPT_RULE, resolveCombatPrompt, resolveTimePromptKey } from '../extensions/multihog/constants.js';
import { formatXpTablePromptBlock } from './xp-progression.js';

const DEFEATED_COMBATANTS_PROMPT_RULE = '- DEFEATED COMBATANTS: Mark defeated enemies as Status: Defeated. Do not omit them from the memo.';
const COMBAT_SIDES_PROMPT_RULE = '- COMBAT SIDES: Group combatants under ENEMIES: and NON-PARTY ALLIES: headers, with enemies first. NON-PARTY ALLIES are allied combatants who are NOT listed in [PARTY]. Never put any [PARTY] member in [COMBAT]. Include both headers when non-party allies are present; otherwise include ENEMIES: only.';
const ONE_COMBATANT_PER_ENTRY_PROMPT_RULE = '- ONE ENTRY PER COMBATANT (NEVER BUNDLE): Output a separate, individual stat block for every single enemy and non-party ally — NEVER bundle or group multiple creatures into one block (e.g., never "Goblin Raiders (4)", "Bandits 1–4", or "Info: each"). Give each individual creature its own named/numbered block with its own HP and status; identical numbered grunts may share a grouped entry on the Initiative/Turn Order: line (e.g. "Goblin Raiders (22)") while every stat block stays discrete.';

export function buildSpellSlotDiffInstruction(modules) {
    const scopes = [modules.character && 'PLAYER', modules.party && 'PARTY'].filter(Boolean);
    if (!modules.spells || !scopes.length) return '';
    return `### SPELL-SLOT SPENDING IN THIS TURN
This output contract takes precedence over section-only output and block persistence for spell-slot expenditures. For a confirmed cast that spends an existing slot in this turn’s committed narration, output a standalone command:
[STAT_DIFF]
Scope: ${scopes[0]}
Entity: Exact caster name from the HP header, without the class suffix
Category: Spells
Item: Level 1 Slot
Change: -1
[/STAT_DIFF]
Allowed scopes: ${scopes.join(', ')}. PLAYER uses CHARACTER and SPELLS. PARTY uses the named active member’s Spells row. Use the actual slot level spent, including upcasts. Combine spends on the same row into one negative integer. Exclude cantrips, uncertain or proposed actions, past events, slot gains, and Long Rest effects. Keep rest recovery and structural changes in complete affected sections. When also changing the same sheet structurally, copy the old slot counter verbatim so the command can apply it once. A command alone counts as a change. Other changed sections and authorized commands may accompany it. Output NO_CHANGES_DETECTED by itself only when there is no change.`;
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

