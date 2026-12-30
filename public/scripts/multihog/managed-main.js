import { RT_PROMPTS } from '../extensions/multihog/constants.js';
import { buildDefaultSettings } from '../extensions/multihog/src/state/defaults.js';
import { applyChatSetup } from '../extensions/multihog/src/state/chat-setup.js';
import { findActiveUnlockedBaseOverride, isBaseSectionEnabled, isEffectiveSectionEnabled } from '../extensions/multihog/src/state/section-enabled.js';
import { extractTopLevelSections, isBlankSectionContent, normalizeSectionOrder, transformBaseSectionContent } from './prompt-sections.js';
import { buildModulesInstructionText } from './module-prompt.js';
import { applyBenchPromptRules, benchTriggerMode } from './bench-contract.js';
import { expandPromptTemplate } from './gameplay-prompts.js';

const stockXp = extractTopLevelSections(RT_PROMPTS['sysprompt.txt']).find(section => section.tag === 'xp_system')?.content;

const namedXpRecipient = 'Use the active character’s name. For companions, omit the class parenthetical when the bare name is unique. If names collide, use the full roster label if it identifies one recipient.';

const xpAwardRules = {
    shared: 'Party XP is Shared. Always use PARTY for XP awards, as in [XP:PARTY:150|Found the vault], even when {{user}} is alone or only one character made the check. Each active party member, including {{user}}, receives the full amount.',
    split: 'Party XP is Split. Always use PARTY for XP awards, as in [XP:PARTY:150|Found the vault], even when {{user}} is alone or only one character made the check. Price the total reward. The engine divides PARTY awards across the active party by the square root of its size, rounded to the nearest integer with a minimum of 1 XP per recipient.',
    individual: `Party XP is Individual. Award XP only with named tags, such as [XP:Nimue Mortis:50|Picked the lock]. Emit one tag per character who earned XP. ${namedXpRecipient}`,
    'player-only': 'Party XP is Player-only. Always use PARTY for XP awards, as in [XP:PARTY:150|Found the vault]. Only {{user}} receives the award.',
};

function fillDefaults(target, defaults) {
    for (const [key, value] of Object.entries(defaults)) {
        if (target[key] === undefined) target[key] = structuredClone(value);
        else if (value && typeof value === 'object' && !Array.isArray(value)
            && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
            fillDefaults(target[key], value);
        }
    }
    return target;
}

/** Resolve a definition editor, not a campaign activation projection. */
export function resolveCatalogSettings(values = {}) {
    return fillDefaults(structuredClone(values), buildDefaultSettings());
}

/** Prompt activation always comes from the committed campaign scope. */
export function resolvePromptSettings(values = {}) {
    const settings = resolveCatalogSettings(values);
    applyChatSetup(settings, settings.setup);
    return settings;
}

/** Pure Main assembly. Power/pause affects runtime behavior, not Main ownership. */
export function buildManagedMainPrompt(rawText, values = {}) {
    const settings = resolvePromptSettings(values);
    const sections = extractTopLevelSections(rawText);
    const base = new Map(sections.map(section => [section.tag, section.content]));
    const library = settings.customSyspromptLibrary || [];
    const pieces = normalizeSectionOrder(settings, sections).map(key => {
        if (key.startsWith('lib:')) {
            const item = library.find(entry => entry.id === key.slice(4));
            return item?.enabled && !isBlankSectionContent(item.content) ? item.content : '';
        }
        const tag = key.slice(5);
        if (tag === 'CYOA_mode' || tag === 'level_up_protocol') return '';
        const override = findActiveUnlockedBaseOverride(library, tag);
        if (override) return override.enabled && !isBlankSectionContent(override.content) ? override.content : '';
        if (tag === 'xp_system' && settings.modules?.xp === false && base.get(tag)?.replaceAll('\r\n', '\n') === stockXp) return '';
        return isBaseSectionEnabled(tag, settings) ? transformBaseSectionContent(tag, base.get(tag) || '', settings) : '';
    }).filter(Boolean);
    let content = pieces.join('\n\n');
    if (settings.progressionSettings?.stockProgression === false) {
        content = content.replace(' For example, a major quest at level 6 should give 5000-10,000 XP.', '')
            .replace('Use cumulative XP from the tracker', 'Use XP from the tracker');
    }
    const economyAnchor = String(settings.economyAnchor || '').trim();
    if (economyAnchor) {
        const pricingLine = settings.economyPricingRulePrompt === undefined
            ? 'Override generic RPG/D&D prices with these benchmarks for all item worths, bribes, wages, and payouts.'
            : String(settings.economyPricingRulePrompt || '').trim();
        content = `${content}\n\n<economy_anchor>\n${economyAnchor}${pricingLine ? `\n${pricingLine}` : ''}\n</economy_anchor>`;
    }
    if (content.includes('{{modulesText}}')) content = content.replace('{{modulesText}}', buildModulesInstructionText(settings));
    const distribution = settings.progressionSettings?.distribution;
    const distKey = Object.hasOwn(xpAwardRules, distribution) ? distribution : 'shared';
    const xpRuleText = settings.narratorXpAwardRulesPrompt === undefined
        ? xpAwardRules[distKey]
        : expandPromptTemplate(String(settings.narratorXpAwardRulesPrompt || ''), {
            shared: distKey === 'shared',
            split: distKey === 'split',
            individual: distKey === 'individual',
            playerOnly: distKey === 'player-only',
        }).trim();
    content = content.replaceAll('{{xpAwardRules}}', settings.modules?.xp === false ? '' : xpRuleText);
    if (!settings.rngEnabled) {
        content = content.replace(/.*RollTheDice(?:D100)?.*\n?/gi, '')
            .replace(/.*\[RNG_QUEUE(?:_d100)?\s+v[\d.]+[^\]]*\].*\n?/gi, '');
    }
    if (!isEffectiveSectionEnabled('CYOA_mode', settings)) {
        content = content
            .replace(/,\s*or outputting `<choices>` \/ CYOA options\./gi, '.')
            .replace(/,\s*then present updated CYOA options for \{\{user\}\}'s turn\./gi, '.')
            .replace(/\s+after any <\/choices>/gi, '');
    }
    return applyBenchPromptRules(content.replace(/\n{3,}/g, '\n\n'), benchTriggerMode(settings));
}
