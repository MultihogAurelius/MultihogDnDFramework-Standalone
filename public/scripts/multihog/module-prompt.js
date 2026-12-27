import { normalizeCalendarDates } from './calendar-date.js';
import { CHARACTER_PROGRESSION_PROMPT_RULE, DEFAULT_STOCK_PROMPTS, PARTY_PROGRESSION_PROMPT_RULE, resolveCombatPrompt, resolveTimePromptKey } from '../extensions/multihog/constants.js';
import { formatXpTablePromptBlock } from './xp-progression.js';
import { expandPromptTemplate, memoXpRule } from './gameplay-prompts.js';

const DEFEATED_COMBATANTS_PROMPT_RULE = '- DEFEATED COMBATANTS: Mark defeated enemies as Status: Defeated. Do not omit them from the memo.';
const COMBAT_SIDES_PROMPT_RULE = '- COMBAT SIDES: Group combatants under ENEMIES: and NON-PARTY ALLIES: headers, with enemies first. NON-PARTY ALLIES are allied combatants who are NOT listed in [PARTY]. Never put any [PARTY] member in [COMBAT]. Include both headers when non-party allies are present; otherwise include ENEMIES: only.';
const ONE_COMBATANT_PER_ENTRY_PROMPT_RULE = '- ONE ENTRY PER COMBATANT (NEVER BUNDLE): Output a separate, individual stat block for every single enemy and non-party ally — NEVER bundle or group multiple creatures into one block (e.g., never "Goblin Raiders (4)", "Bandits 1–4", or "Info: each"). Give each individual creature its own named/numbered block with its own HP and status; identical numbered grunts may share a grouped entry on the Initiative/Turn Order: line (e.g. "Goblin Raiders (22)") while every stat block stays discrete.';

export function exactPatchSections(modules, customFields = []) {
    const tags = new Set(['character', 'party', 'inventory', 'abilities', 'spells']
        .filter(key => modules[key]).map(key => key.toUpperCase()));
    const reserved = new Set([...Object.keys(DEFAULT_STOCK_PROMPTS).map(key => key.toUpperCase()),
        'XP', 'RELATIONS', 'PATCH', 'STAT_DIFF', 'UNBENCH']);
    for (const field of customFields ?? []) {
        const tag = field?.tag?.trim().toUpperCase();
        if (field?.enabled && tag && !reserved.has(tag)) tags.add(tag);
    }
    return tags;
}

export function buildTrackerPatchInstruction(modules, customFields) {
    const sections = exactPatchSections(modules, customFields);
    if (!sections.size) return '';
    return `### PATCHES FOR THIS TURN${sections.has('INVENTORY') ? '\nFor completed purchases add units received to the existing inventory total (8 held plus 24 bought becomes 32). Group payment and goods edits. An inquiry or refusal changes neither.' : ''}
For confirmed changes to existing sections, use standalone [PATCH] blocks outside memo sections. This overrides block persistence. Allowed Section values: ${[...sections].join(', ')}.
[PATCH]
Action: EXACT
Section: ${[...sections][0]}
Old: FP: 11/11
New: FP: 9/11
[/PATCH]
The example replaces one line. To add one line immediately below an existing line use Action: INSERT with After: instead of Old: and then New:. To remove an entire line use Action: DELETE with Old: only. Always include Section: as shown.
If Old: or After: repeats, add Context: immediately after Section: once per consecutive line directly above the target. Copy just enough preceding lines in memo order to make the match unique (up to 8, no gaps). Context is never edited.
Copy the whole Old: or After: line verbatim (ignore outer whitespace, max 1024 characters per line). Verify the owner. Calculate final values, preserve unrelated text and bracket tags, and never edit XP or levels. Combine changes per line. For linked edits put the same Group ID: immediately after Action: in each block.
For ambiguous targets, structural changes or Long Rest use complete sections. Never return a section alongside patches to it. Never replay past events. When consuming an already granted buff, do not decrement the granter's ability or spell slot again. A patch alone counts as a change. Output NO_CHANGES_DETECTED alone only for no change.`;
}

export function buildTrackerXpInstruction(distribution) {
    const xpTarget = {
        shared: 'Shared: use PARTY even for a solo achievement. Each active member receives the full amount.',
        split: 'Split: use PARTY and the original total. The server divides the award.',
        individual: 'Individual: use one patch per named recipient. Use their exact roster name including class if ambiguous. Use PARTY only for an explicitly collective award.',
        'player-only': 'Player-only: use PARTY for the player reward. Ignore companion rewards.',
    };
    return `

XP awards are reported separately even when other patches are unavailable. For each explicit NEW XP reward in the final narrator reply (or current combat slice), return one standalone block outside memo sections, for example:
[PATCH]
Action: XP
Entity: ${distribution === 'individual' ? 'Nimue Mortis' : 'PARTY'}
Category: XP
Item: Diagnosed the wound
Change: +50
[/PATCH]
Read meaning regardless of punctuation, Markdown or prose. ${xpTarget[distribution] || xpTarget.shared} Item is the brief reason. Copy the full positive integer amount before distribution. Never infer rewards from accomplishments, player requests, examples, past awards, totals, thresholds, or hypothetical rewards. Never repeat a reward. Combine awards with identical recipient and reason into one sum. Only report new continuation text. Leave sheet XP and levels unchanged. An XP patch alone is a valid response.`;
}

export function partyXpFormat(text, settings) {
    if (settings.modules?.xp !== false && settings.progressionSettings?.stockProgression !== false) return text;
    return text.replace(PARTY_PROGRESSION_PROMPT_RULE, '').replace('Level: 3 | XP: 900/2700\n', '')
        .replace('Level: N | XP: current/next\n', '');
}

export function buildModulesInstructionText(settings) {
    const stockXp = settings.modules.xp !== false && settings.progressionSettings?.stockProgression !== false;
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
            if (key === 'character' && stockXp) {
                const charRule = settings.trackerProgressionCharacterRule === undefined
                    ? CHARACTER_PROGRESSION_PROMPT_RULE
                    : String(settings.trackerProgressionCharacterRule || '').trim();
                if (charRule) p += '\n' + charRule;
            }
            if (key === 'party') {
                p = p.replace(/^\[PARTY\] is the active roster.*output \[BENCH\] only.*$/gim,
                    '[PARTY] is the active roster. The server records temporary departures before the State Tracker runs.');
                p = partyXpFormat(p, settings);
                const partyRule = !stockXp ? '' : settings.trackerProgressionPartyRule === undefined
                    ? PARTY_PROGRESSION_PROMPT_RULE
                    : expandPromptTemplate(String(settings.trackerProgressionPartyRule || ''), { xpTable: '' }).trim();
                if (partyRule && !p.includes(PARTY_PROGRESSION_PROMPT_RULE) && settings.trackerProgressionPartyRule === undefined) {
                    p = `${p}\n${PARTY_PROGRESSION_PROMPT_RULE}`;
                } else if (partyRule && settings.trackerProgressionPartyRule !== undefined && !p.includes(partyRule)) {
                    p = `${p}\n${partyRule}`;
                }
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

    const customXp = memoXpRule(settings);
    if (customXp && (settings.modules.character || settings.modules.party)) modulesText += '\n' + customXp + '\n';
    if (stockXp && settings.modules.party && Object.hasOwn(promptsMap, 'party')) {
        const xpTableBlock = formatXpTablePromptBlock('Companion cumulative XP by level (PARTY_XP_TABLE)');
        if (settings.trackerProgressionPartyRule === undefined) {
            modulesText += `\n${xpTableBlock}\n`;
        } else {
            const raw = String(settings.trackerProgressionPartyRule || '');
            if (raw.includes('{{xpTable}}')) {
                modulesText += `\n${xpTableBlock}\n`;
            }
        }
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
            modulesText += `- [${f.tag.toUpperCase()}] (custom)${instruction ? ': ' + instruction : ''}\n`;
        });
    }
    return modulesText.trim();
}

export function buildModuleFormatInstruction(field) {
    return field.prompt || '';
}

