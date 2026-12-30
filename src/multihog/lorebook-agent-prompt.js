import { SPATIAL_AGENT } from '../../public/scripts/multihog/spatial-prompts.js';
import { LORE_TIME_WRITER } from '../../public/scripts/multihog/lore-time-prompts.js';
import { LOCATION_OVERVIEW_INSPECTION, LOCATION_OVERVIEW_REVIEW } from '../../public/scripts/multihog/location-overview-prompt.js';
import { expandLorebookPromptTemplate, upgradeLegacyLorebookAgentPrompt }
    from '../../public/scripts/extensions/multihog/src/state/lorebook-prompt-templates.js';
import {
    adjustPromptTimestamps,
    extractPartyBlock,
    isAppearanceField,
    isEquipmentField,
    isSectionMutable,
} from '../../public/scripts/extensions/multihog/src/state/router-utils.js';
import { resolveAutoPassRestriction, resolveCombatProfileGuidance, resolveExistingNpcNudge, resolveRelSection }
    from '../../public/scripts/extensions/multihog/src/state/lorebook-runtime-fragments.js';
import { resolveLorebookCoreMutability } from './lorebook-core-updates.js';
import { resolveLoreCategoryInstruction } from '../../public/scripts/multihog/npc-card-preferences.js';
import { DEFAULT_MODULES, MODULE_DISPLAY_LABEL }
    from '../../public/scripts/extensions/multihog/src/state/default-modules.js';
import { OFFERED_OPTIONS_EVIDENCE_RULE } from '../../public/scripts/extensions/multihog/src/state/present-now.js';

/** Compose from the queued configuration and inspected campaign, never the visible browser chat. */
export function composeLorebookAgentPrompt({ settings, manual, categories, npcBook, locationBook, spatial, locationFields = false }) {
    const memo = String(settings.currentMemo || '');
    const combat = memo.match(/\[COMBAT\]([\s\S]*?)\[\/COMBAT\]/i)?.[0] || '';
    const party = extractPartyBlock(memo) || '';
    const mutability = resolveLorebookCoreMutability(settings, manual);
    const fields = mutability.npcCoreFields.join(', ') || 'None';
    const npcMutableSummary = [
        ...(mutability.npcAppearanceAllowed ? ['Body (appearance)'] : []),
        ...(mutability.npcEquipmentAllowed ? ['Worn Equipment (equipment)'] : []),
        ...mutability.npcCoreFields.map(field => `${field} (core)`),
    ];
    const pcMutableSummary = [
        ...(mutability.pcAppearanceAllowed ? ['Body (appearance)'] : []),
        ...(mutability.pcEquipmentAllowed ? ['Worn Equipment (equipment)'] : []),
        ...mutability.pcCoreFields.map(field => `${field} (core)`),
    ];
    const pcCoreLine = mutability.pcCoreFields.length
        ? `\nThe linked player card ("PC") also accepts commit.core for mutable PC fields: ${mutability.pcCoreFields.join(', ')}.`
        : '';
    const mutabilityLine = `Mutable fields this pass — NPC: ${npcMutableSummary.join(', ') || 'None'}. PC: ${pcMutableSummary.join(', ') || 'None'}. Locked fields must NOT be edited on this pass.`;
    const updateRuleLines = [];
    if (!manual) {
        const formatUpdateRule = (owner, sec) => {
            if (!sec?.name || !isSectionMutable(sec)) return null;
            const prompt = typeof sec.updatePrompt === 'string' ? sec.updatePrompt.trim() : '';
            if (!prompt) return null;
            const tool = isAppearanceField(sec.name) ? 'appearance' : isEquipmentField(sec.name) ? 'equipment' : 'core';
            return `- ${owner} ${sec.name} (${tool}): ${prompt}`;
        };
        for (const sec of mutability.npcSections) {
            const line = formatUpdateRule('NPC', sec);
            if (line) updateRuleLines.push(line);
        }
        for (const sec of mutability.pcSections) {
            const line = formatUpdateRule('PC', sec);
            if (line) updateRuleLines.push(line);
        }
    }
    const updateRulesBlock = updateRuleLines.length
        ? `\nMutable field update rules:\n${updateRuleLines.join('\n')}`
        : '';
    const stockInstructions = Object.entries(settings.routerModules || {})
        .filter(([id, module]) => Object.hasOwn(DEFAULT_MODULES, id) && module?.enabled !== false && categories.includes(String(module?.tag || '').toUpperCase()))
        .map(([id, module]) => {
            const tag = String(module.tag).toUpperCase();
            const label = MODULE_DISPLAY_LABEL[id] ? `${MODULE_DISPLAY_LABEL[id]} (${tag})` : tag;
            return `- ${label}: ${resolveLoreCategoryInstruction(tag, settings, module.instruction, true)}`;
        });
    const customInstructions = (settings.routerCustomTags || [])
        .filter(module => module?.enabled !== false && categories.includes(String(module?.tag || '').toUpperCase()))
        .map(module => {
            const tag = String(module.tag).toUpperCase();
            return `- ${tag}: ${resolveLoreCategoryInstruction(tag, settings, module.instruction, true)}`;
        });
    const categoryInstructions = [...stockInstructions, ...customInstructions].join('\n');
    const values = {
        campaignRoot: settings.routerCampaignPrefix || 'Campaign',
        campaignNpcBook: npcBook,
        campaignLocBook: locationBook,
        maxActivations: Math.max(1, Number(settings.routerMaxActivations) || 12),
        eligibleCoreFields: fields,
        autoPassRestriction: resolveAutoPassRestriction(settings, manual, fields),
        existingNpcNudge: resolveExistingNpcNudge(settings),
        fieldInstructions: categoryInstructions,
        combatProfileGuidance: resolveCombatProfileGuidance(settings, Boolean(combat || party), 'agent'),
        relSection: resolveRelSection(settings, 'agent'),
        pcAppearanceGuidance: 'The linked player card uses only id "PC" for appearance/equipment. Never create a PC lore entry.',
    };
    const expand = template => adjustPromptTimestamps(upgradeLegacyLorebookAgentPrompt(expandLorebookPromptTemplate(template, values)), settings);
    const system = [
        ...(spatial ? [SPATIAL_AGENT] : []),
        expand(settings.routerSystemPromptTemplate || 'You are the Lorebook Agent.'),
        expand(settings.routerAgentSharedContextTemplate || ''),
        `## FIRST-PARTY TOOL CONTRACT (takes precedence over spatial, template, and category instructions)
ACTIVE MEMORY and ARCHIVE INDEX together are the complete entity catalog. Never search to establish existence.
${OFFERED_OPTIONS_EVIDENCE_RULE}
This evidence rule overrides spatial gap-filling and world-building instructions as well as templates and categories.
Use only immutable compact IDs from that catalog for existing entries; names and aliases are not tool IDs.
New records receive IDs from the server and activate automatically. Omit new records from activate.
The linked player card accepts exactly "PC" for appearance/equipment, never a name or macro.${pcCoreLine}
${mutabilityLine}${updateRulesBlock}
Initial relationship rel items address a record in this same commit: "$record:0", "$record:1", etc. Never use an existing NPC ID here.
Generic rewrite/consolidation cannot change CORE or MAP; use explicit eligible core-field tools instead.
When a LOC record sets parentId, use only its local name in label. The parent supplies the rest of the path.
Only LOC records can set parentId. ${spatial
        ? 'Every LOC record requires tier ("T1", "T2", or "T3"). Omit parentId only for root T1 territories (regions, valleys, rivers, hills, moors, provinces). Never leave a T2 site (town, village, dungeon, fortress, ruin, camp) or T3 locality without a parent: if no T1 territory exists yet, create the missing T1 territory first (provisional: true if unnamed in lore) and point the T2 site\'s parentId to it via $record:N. Reference an existing parent from the catalog or an earlier LOC in the same commit using $record:N.'
        : 'Omit it for root locations and all other categories. Reference a parent from the catalog or an earlier LOC in the same commit using $record:N.'}
Submit each new entity once. Every record must include nonempty fields or chronicle content in the actual tool arguments.
For new records, put lasting identity in record.fields and chronicle text in record.content. NPCs use their configured field names, and locations and factions use fields.Overview. Never use legacy CORE or MAP block delimiters in tool arguments. Append accepts narrative only. Consolidation requires distinct targets, cannot remove a mapped entry, and cannot discard a different CORE identity.
${LORE_TIME_WRITER}
Call commit exactly once when finished, as the sole action of its round. Empty commit {} is a valid no-change result.
Native tools are preferred. Text-only output must use Action: toolname({"arg":"value"}).
## AVAILABLE RECORD CATEGORIES
${categories.join(', ') || 'None. Do not create entries.'}`,
        locationFields && LOCATION_OVERVIEW_REVIEW,
        locationFields && LOCATION_OVERVIEW_INSPECTION,
        categories.includes('WI') && [
            '## SUMMARY RULES (override older timestamp, append and category instructions for WI)',
            'WI (Lore): one durable fact or concept with independent relevance, such as a quota rule or contract. Explain how it works. Keep facts specific to one NPC, location or faction with that owner.',
            'For WI summaries use a stable title and one concise paragraph in record.content. No Day X, date or time prefixes. No play-by-play. Omit incidental logistics and superseded details.',
            'Check for an existing topic first. Only on material change, read its full entry and use rewrite with the complete revised summary, never update/append. Preserve still-relevant facts. Do not duplicate the same information across categories. Skip unchanged topics.',
        ].join('\n'),
        categories.includes('EVENT') && [
            '## EVENTS & THREADS RULES (EVENT)',
            'Events & Threads (EVENT): record consequential world developments, multi-day incidents, and unfolding mysteries, threats, or arcs (e.g., floods, blackouts, deaths, raids, active conspiracies, creeping dangers, and their resolutions). Never use EVENT as a fallback for a disabled category.',
            'Boundary vs. Quests (QUEST): QUEST is strictly for objectives the player has unambiguously committed to pursue; EVENT tracks world-level incidents, active mysteries, and developing threads whether or not the player has formally taken them on as a quest.',
            'Use a short, stable title without a date prefix. Every EVENT development must start on its own line with the full in-world date and clock time from the corresponding narrative footer. Always use a numeric clock time from the narrative footer (e.g., "08:45 PM" or "14:00")—never vague words like "dawn", "before dawn", "mid-morning", "dusk", or "night". Preserve earlier timestamps. Never infer missing times from the current clock or copy date-only formatting from older entries.',
            adjustPromptTimestamps('Example: "[Day 2, 10:42] River crests at 11 ft, flooding Mingo Lane."', settings),
            'Updates & self-terminating arcs: check for an existing topic first. When an existing EVENT develops, you may use commit.update to append new timestamped lines (preserving prior timestamped beats) rather than rewriting or deleting history. When an unfolding thread resolves, append a final timestamped resolution line.',
            'Granularity guardrail (anti-bloat): append a new timestamped line ONLY for a material escalation, turning point, reveal, or resolution—never log routine turn-by-turn actions, minor dialogue, or duplicate lines.',
        ].join('\n'),
    ].filter(Boolean).join('\n\n');
    return { system, mechanicalContext: [
        combat && `## ACTIVE COMBAT STATE\n${combat}`,
        party && `## PARTY MECHANICAL STATE\n${party}`,
    ].filter(Boolean).join('\n\n'), maxActivations: values.maxActivations };
}
