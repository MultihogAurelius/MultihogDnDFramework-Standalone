import { presentSpatialScene } from './spatial-presentation.js';
import { SPATIAL_NARRATOR } from './spatial-prompts.js';
import { LORE_TIME_READER } from './lore-time-prompts.js';
import { customQueue } from './custom-rng.js';
import { formatXpBlockLine, parseXpBlock } from './level-up-contract.js';
import { normalizeCalendarDates } from './calendar-date.js';
/**
 * First-party Narrator prompt composer.
 *
 * Builds named contributions from a committed prompt snapshot, then turns them
 * into OpenAI-style messages. Contribution order is deterministic; RNG queues
 * are frozen into the snapshot so retries replay the same dice.
 */

import { buildCyoaModeBlock, STATE_MEMO_INJECT_PREAMBLE } from '../extensions/multihog/constants.js';
import { restContinuation } from './spell-preparation.js';
import { isCombatMemoActive } from './combat-state.js';
import { memoForGmContext } from '../extensions/multihog/memo-processor.js';
import { stripAllChoicesFromChatPrompt, stripSupersededChoicesFromChatPrompt } from '../extensions/multihog/src/features/cyoa-prompt-history.js';
import {
    buildDungeonRealityInjection,
    buildMappedSitesInjection,
    findLatestDungeonLocation,
    formatHostedThresholds,
    resolveActiveDungeonSite,
    resolveMentionedDungeonSites,
} from '../extensions/multihog/dungeon-reality.js';
import { deriveMappedBreadcrumb } from './spatial-occupancy.js';
import { formatNarratorSiteActivity } from '../extensions/multihog/map-evolution-lib.js';
import { buildNarrativeModeTags, hasInjectableNarrativePacing } from '../extensions/multihog/src/state/narrative-pacing.js';
import {
    isCyoaEnabled,
    isLocationMappingEnabled,
    isLorebookAgentRuntimeActive,
} from '../extensions/multihog/src/state/section-enabled.js';
import { MULTIHOG_COMPONENTS } from './schema-registry.js';
import { GAMEPLAY_GLOBAL_PROMPT_DEFAULTS } from './gameplay-prompts.js';
import { resolvePromptSettings } from './managed-main.js';
import { RNG_DEFAULTS } from './rng-configuration-contract.js';
import { isInitialScenarioTurn, scenarioContext } from './scenario-context.js';
import { CUSTOM_PROMPT_KIND, LEGACY_PROMPT_IDS, legacyPromptContributions } from './sillytavern-legacy-prompts.js';
import { applyPromptRegexScripts, REGEX_PLACEMENT } from './prompt-regex.js';
import { applyBenchPromptRules, BENCH_TOOL_NAME, benchTriggerMode, hideBenchTagTiming } from './bench-contract.js';
import { transformBaseSectionContent } from './prompt-sections.js';

export const RNG_QUEUE_LEN = 12;
export const RNG_QUEUE_VERSION = 'v7.0';
export const RNG_QUEUE_TAG_D20 = `[RNG_QUEUE ${RNG_QUEUE_VERSION}]`;
export const RNG_QUEUE_TAG_D100 = `[RNG_QUEUE_d100 ${RNG_QUEUE_VERSION}]`;

export const DIRECT_MODE_POV_RULE = '## Point of View (Direct Mode)\nThe user is watching this adventure unfold as a spectator while an AI Pilot controls the player character. Write ALL narration in THIRD PERSON using the player character’s name and pronouns (e.g. "she", "he", "they") — NEVER address the player character as "you" or "your" in narration. Quoted dialogue may still use first/second person naturally.';

export const SYSTEM_CONTRIBUTION_KINDS = Object.freeze([
    'managed-main', 'character', 'scenario-context', 'persona', 'world-instructions', 'direct-mode-pov',
]);
export const POST_HISTORY_CONTRIBUTION_KINDS = Object.freeze(['jailbreak', 'bench-returns']);
const NATIVE_WORLD_INFO_KINDS = new Set([
    'worldInfoBefore', 'worldInfoAfter', 'worldInfoDepth', 'worldInfoExample', 'worldInfoAN',
]);
export const USER_CORE_CONTRIBUTION_KINDS = Object.freeze([
    'player-character', 'npc-relations', 'narrative-pacing', 'cyoa', 'rng',
    'memo', 'quests', 'lore', 'world-progression', 'narrator-recall', 'footer-reminder', 'maps',
]);

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
    return String(value || '').trim();
}

function componentValue(snapshot, name) {
    return asObject(asObject(snapshot.components?.[name]).value);
}

function resolveCyoa(settings) {
    const resolved = resolvePromptSettings({ enabled: settings.enabled, syspromptModules: settings.syspromptModules,
        cyoaConfig: settings.cyoaConfig, syspromptSnippetDatabase: settings.syspromptSnippetDatabase, setup: settings.setup });
    if (!Object.hasOwn(settings, 'syspromptSnippetDatabase') && settings.customSyspromptLibrary) {
        resolved.customSyspromptLibrary = settings.customSyspromptLibrary;
    }
    return resolved;
}

export function mergeSnapshotSettings(snapshot) {
    const settings = {
        ...RNG_DEFAULTS,
        ...componentValue(snapshot, MULTIHOG_COMPONENTS.GLOBAL_CONFIG),
        ...componentValue(snapshot, MULTIHOG_COMPONENTS.CAMPAIGN_CONFIG),
        ...componentValue(snapshot, MULTIHOG_COMPONENTS.TRACKER),
        ...componentValue(snapshot, MULTIHOG_COMPONENTS.SCHEDULER),
        ...componentValue(snapshot, MULTIHOG_COMPONENTS.MAP),
        ...componentValue(snapshot, MULTIHOG_COMPONENTS.VISUAL),
        ...componentValue(snapshot, MULTIHOG_COMPONENTS.COMPANION),
    };
    const lore = asObject(snapshot.lore);
    if (lore.activeRouterKeys) settings.activeRouterKeys = lore.activeRouterKeys;
    if (lore.activeWorldKeys) settings.activeWorldKeys = lore.activeWorldKeys;
    if (lore.keywordActivatedKeys) settings.keywordActivatedKeys = lore.keywordActivatedKeys;
    return settings;
}

function expandRollMacro(expr, random = Math.random) {
    const match = String(expr || '').trim().match(/^(\d{1,3})?d(\d{1,4})(?:\s*([+-])\s*(\d{1,6}))?$/i);
    if (!match) return null;
    const count = Math.min(100, Math.max(1, Number(match[1] || 1)));
    const sides = Math.min(1000, Math.max(1, Number(match[2])));
    const sign = match[3] === '-' ? -1 : 1;
    const mod = match[4] ? Number(match[4]) * sign : 0;
    let total = mod;
    for (let i = 0; i < count; i++) total += rollDie(sides, random);
    return String(total);
}

function stablePickIndex(seed, length) {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i++) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return Math.abs(hash >>> 0) % length;
}

export function expandPromptMacros(value, snapshot, options = {}) {
    const source = asObject(snapshot);
    const persona = asObject(source.persona);
    const character = asObject(source.character);
    const user = text(source.player ? source.player.name : persona.name) || 'User';
    const char = text(character.name) || 'Narrator';
    const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
    const date = new Date(nowMs);
    const random = typeof options.random === 'function' ? options.random : Math.random;
    const variables = asObject(source.variables ?? source.chat?.metadata?.variables);
    const globalVariables = asObject(source.globalVariables);
    const hasMacros = String(value ?? '').includes('{{');
    if (!hasMacros) return String(value ?? '');
    let out = String(value ?? '');
    // Strip macro comments first.
    out = out.replace(/\{\{\/\/[\s\S]*?\}\}/g, '');
    out = out.replace(/\{\{([^{}]+)\}\}/g, (full, rawInner) => {
        const inner = rawInner.trim();
        const lower = inner.toLowerCase();
        if (lower === 'user') return user;
        if (lower === 'char') return char;
        if (lower === 'persona') return text(source.player ? source.player.bio : persona.description);
        if (lower === 'newline') return '\n';
        if (lower === 'time') return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        if (lower === 'date') return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
        if (lower === 'weekday') return date.toLocaleDateString('en-US', { weekday: 'long' });
        if (lower === 'isotime') return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
        if (lower === 'isodate') return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        if (lower.startsWith('random::')) {
            const choices = inner.slice('random::'.length).split('::');
            return choices.length ? choices[Math.floor(random() * choices.length)] : '';
        }
        if (lower.startsWith('random:')) {
            const choices = inner.slice('random:'.length).split(',').map(item => item.trim());
            return choices.length ? choices[Math.floor(random() * choices.length)] : '';
        }
        if (lower.startsWith('pick::')) {
            const choices = inner.slice('pick::'.length).split('::');
            return choices.length ? choices[stablePickIndex(`${nowMs}:${inner}`, choices.length)] : '';
        }
        if (lower.startsWith('roll::') || lower.startsWith('roll:')) {
            const expr = inner.slice(inner.indexOf(':') + 1).replace(/^:/, '');
            const rolled = expandRollMacro(expr, random);
            return rolled ?? full;
        }
        if (lower.startsWith('getvar::')) {
            const key = inner.slice('getvar::'.length).trim();
            return Object.hasOwn(variables, key) ? String(variables[key] ?? '') : '';
        }
        if (lower.startsWith('getglobalvar::')) {
            const key = inner.slice('getglobalvar::'.length).trim();
            return Object.hasOwn(globalVariables, key) ? String(globalVariables[key] ?? '') : '';
        }
        if (lower.startsWith('outlet::')) {
            const key = inner.slice('outlet::'.length).trim();
            if (!key || source.skipWIAN) return '';
            const outlets = asObject(asObject(source.nativeWorldInfo).worldInfoOutlets);
            const value = Object.hasOwn(outlets, key) ? outlets[key] : undefined;
            if (Array.isArray(value)) return value.join('\n');
            return typeof value === 'string' ? value : '';
        }
        if (lower === 'trim') return '{{__MH_TRIM__}}';
        return full;
    });
    if (out.includes('{{__MH_TRIM__}}')) {
        out = out.replace(/\s*\{\{__MH_TRIM__\}\}\s*/g, '');
    }
    return out;
}

export function memoForPrompt(memo, policy) {
    return memoForGmContext(memo, policy);
}

function isCombatActive(memo) {
    return /\[COMBAT\][\s\S]*?\[\/COMBAT\]/i.test(String(memo || ''));
}

function relationshipMax(settings) {
    const n = Number(settings.npcRelationshipMax ?? settings.npcRelationshipMaxDefault ?? 150);
    return Number.isFinite(n) ? Math.max(10, Math.min(10000, Math.round(n))) : 150;
}

function friendshipTier(value, max) {
    const v = Math.max(-max, Math.min(max, Math.round(Number(value) || 0)));
    if (v <= -0.85 * max) return { label: 'HOSTILE', hint: 'open contempt, refuses cooperation, may sabotage or attack' };
    if (v <= -0.45 * max) return { label: 'UNFRIENDLY/COLD', hint: 'curt and guarded, answers with bare minimum' };
    if (v <= -0.03 * max) return { label: 'WARY/UNEASY', hint: 'polite but distant' };
    if (v <= 0.03 * max) return { label: 'NEUTRAL/ACQUAINTANCE', hint: 'civil and transactional' };
    if (v <= 0.45 * max) return { label: 'FRIENDLY', hint: 'genuine warmth, willing to help when asked' };
    if (v <= 0.85 * max) return { label: 'CLOSE FRIEND', hint: 'deep trust, proactive help' };
    return { label: 'BONDED/FAMILY', hint: 'unbreakable loyalty' };
}

function affectionTier(value, max) {
    const v = Math.max(-max, Math.min(max, Math.round(Number(value) || 0)));
    if (v <= -0.85 * max) return { label: 'REVULSION', hint: 'finds your presence repulsive' };
    if (v <= -0.45 * max) return { label: 'AVERSION', hint: 'clearly uninterested' };
    if (v <= -0.03 * max) return { label: 'INDIFFERENT/UNINTERESTED', hint: 'no romantic spark' };
    if (v <= 0.03 * max) return { label: 'NEUTRAL/NO AFFECTION', hint: 'no romantic attachment' };
    if (v <= 0.45 * max) return { label: 'INTERESTED', hint: 'responds warmly to compliments' };
    if (v <= 0.85 * max) return { label: 'SMITTEN/INFATUATED', hint: 'cannot hide feelings' };
    return { label: 'DEEPLY IN LOVE', hint: 'emotionally devoted' };
}

export function rollDie(sides, random = Math.random) {
    return 1 + Math.floor(random() * sides);
}

export function makeRngQueue(count, d100, random = Math.random) {
    const length = Number.isInteger(count) && count > 0 ? count : (d100 ? 30 : RNG_QUEUE_LEN);
    const queue = [];
    for (let index = 0; index < length; index++) {
        if (d100) queue.push({ d100: rollDie(100, random) });
        else {
            queue.push({
                d20: rollDie(20, random), d4: rollDie(4, random), d6: rollDie(6, random),
                d8: rollDie(8, random), d10: rollDie(10, random), d12: rollDie(12, random),
            });
        }
    }
    return queue;
}

export function buildRngBlock(queue, d100, turnId) {
    const lines = (queue || []).map((dice, index) => d100
        ? `${index + 1}: d100=${dice.d100}`
        : `${index + 1}: d20=${dice.d20} d4=${dice.d4} d6=${dice.d6} d8=${dice.d8} d10=${dice.d10} d12=${dice.d12}`);
    if (d100) {
        return `${RNG_QUEUE_TAG_D100}\nturn_id=${turnId}\nscope=this_response\n${lines.join('\n')}\n[/RNG_QUEUE_d100]\n`;
    }
    return `${RNG_QUEUE_TAG_D20}\nturn_id=${turnId}\nscope=this_response\n${lines.join('\n')}\n[/RNG_QUEUE]\n`;
}

function contribution(kind, content, extra = {}) {
    const body = text(content);
    if (!body) return null;
    return { kind, content: body, ...extra };
}

function chatPayloads(snapshot) {
    return (snapshot.chat?.messages || []).map(message => asObject(message.payload || message));
}

function loreEntries(snapshot) {
    return Array.isArray(snapshot.lore?.activeEntries) ? snapshot.lore.activeEntries : [];
}

function formatPlayerCharacter(player) {
    const pc = asObject(player);
    if (!text(pc.name) && !text(pc.bio)) return '';
    return `[PLAYER_CHARACTER]\nName: ${text(pc.name)}\n${text(pc.bio)}\n[/PLAYER_CHARACTER]`;
}

function formatRelations(settings, snapshot) {
    if (!settings.npcRelationshipBars) return '';
    const relVals = asObject(settings.npcRelationshipValues);
    const max = relationshipMax(settings);
    const lines = [];
    for (const entry of loreEntries(snapshot)) {
        if (String(entry.category || '').toUpperCase() !== 'NPC') continue;
        const id = String(entry.id || '');
        if (!relVals[id]) continue;
        const rel = asObject(relVals[id]);
        const name = text(entry.label) || id;
        const friendship = Number(rel.friendship) || 0;
        const affection = Number(rel.affection) || 0;
        const fTier = friendshipTier(friendship, max);
        const aTier = affectionTier(affection, max);
        lines.push(`${name}: Friendship ${friendship >= 0 ? '+' : ''}${friendship}, Affection ${affection >= 0 ? '+' : ''}${affection}\n  Friendship tier: ${fTier.label} ΓÇö ${fTier.hint}\n  Affection tier: ${aTier.label} ΓÇö ${aTier.hint}`);
    }
    const header = expandPromptMacros(
        `Current relationship standings between the protagonist and present NPCs. Both axes range from -${max} to +${max}. Let the tier descriptions below each NPC guide how they behave toward {{user}} this turn.`,
        snapshot,
    );
    return `[NPC_RELATIONS]\n${header}\n\n${lines.length ? lines.join('\n\n') : 'No established relationships yet.'}\n[/NPC_RELATIONS]`;
}

function formatLore(snapshot, settings) {
    const entries = loreEntries(snapshot);
    if (!entries.length) return '';
    // Only the owning LOC has a map. Descendant lore and matching labels cannot establish ownership.
    const mappedIds = new Set(Object.values(snapshot.lore?.maps || {})
        .filter(site => site?.document && site.entryId).map(site => site.entryId));
    const keywordIds = new Set((settings.keywordActivatedKeys || []).map(String));
    const worldIds = new Set((settings.activeWorldKeys || []).map(String));
    const keyword = [];
    const agent = [];
    const world = [];
    for (const entry of entries) {
        const id = String(entry.id || '');
        const location = entry.category === 'LOC' || id.startsWith('LOC:');
        const mapped = mappedIds.has(id);
        const marker = location ? (mapped ? '[MAPPED = YES | Existing site map.]'
            : '[MAPPED = NO | No map of its own. Child locations are lore only.]') : '';
        const body = [
            [text(entry.label || entry.id), marker].filter(Boolean).join(' '),
            text(entry.content),
            entry.childLocations?.length ? 'Child locations (lore only): ' + entry.childLocations.join(' | ') : '',
        ].filter(Boolean).join('\n');
        if (!body) continue;
        if (worldIds.has(id) || id.startsWith('WORLD:')) world.push(body);
        else if (keywordIds.has(id)) keyword.push(body);
        else agent.push(body);
    }
    const parts = [];
    if (keyword.length) parts.push(`## ACTIVE LORE (KEYWORD)\n${keyword.join('\n\n')}`);
    if (agent.length) parts.push(`## ACTIVE LORE (AGENT)\n${agent.join('\n\n')}`);
    if (world.length) parts.push(`## WORLD PROGRESSION REPORTS\n${world.join('\n\n')}`);
    return parts.join('\n\n');
}

function findLatestPlayerText(chat) {
    for (let index = chat.length - 1; index >= 0; index--) {
        if (chat[index]?.is_user && text(chat[index]?.mes)) return String(chat[index].mes);
    }
    return '';
}

function siteActivityKey(site, threadsBySite, backlogBySite) {
    const entryId = text(site?.entryId);
    const siteRoot = text(site?.siteRoot);
    if (entryId && (asObject(threadsBySite)[entryId] || asObject(backlogBySite)[entryId])) return entryId;
    if (siteRoot && (asObject(threadsBySite)[siteRoot] || asObject(backlogBySite)[siteRoot])) return siteRoot;
    return entryId || siteRoot;
}

function snapshotLocationState(snapshot, chat = null) {
    if (snapshot && snapshot.spatialOccupancy !== undefined) {
        const loc = snapshot.spatialOccupancy;
        if (!loc || typeof loc !== 'object') {
            return { kind: null, siteId: null, areaId: null, territoryId: null, locationText: '', isOpenCountry: false, isUncertain: false };
        }
        return {
            kind: loc.kind || null,
            siteId: loc.siteId || null,
            areaId: loc.areaId || null,
            territoryId: loc.territoryId || null,
            locationText: String(loc.locationText || ''),
            isOpenCountry: Boolean(loc.isOpenCountry),
            isUncertain: Boolean(loc.isUncertain),
        };
    }
    const messages = chat || chatPayloads(snapshot);
    const locationText = findLatestDungeonLocation(messages);
    return { kind: null, siteId: null, areaId: null, territoryId: null, locationText, isOpenCountry: false, isUncertain: false };
}

function formatMaps(snapshot, settings) {
    if (!isLocationMappingEnabled(settings)) return { manifest: '', canon: '' };
    const scopedMaps = asObject(asObject(snapshot.lore).maps);
    const sites = {
        ...asObject(asObject(settings.dungeonReality).sites),
        ...scopedMaps,
    };
    const scopedList = Object.values(scopedMaps);
    const chat = chatPayloads(snapshot);
    const locState = snapshotLocationState(snapshot, chat);
    let currentLocation = locState.locationText;
    let active = null;
    if (locState.kind === 'mapped' && locState.siteId) {
        active = scopedList.find(site => site?.entryId === locState.siteId)
            || Object.values(sites).find(site => site?.entryId === locState.siteId)
            || null;
        if (active && locState.areaId) {
            const derived = deriveMappedBreadcrumb(scopedList, locState.siteId, locState.areaId);
            if (derived?.length) currentLocation = derived.join(', ');
        }
    } else if (locState.isOpenCountry || locState.isUncertain) {
        active = null;
    } else if (currentLocation) {
        active = resolveActiveDungeonSite({ sites }, currentLocation);
    }
    const manifest = buildMappedSitesInjection(sites, { currentLocation });
    const mentioned = resolveMentionedDungeonSites({ sites }, findLatestPlayerText(chat));
    const sitesToInject = [active, ...mentioned]
        .filter((site, index, list) => site && list.findIndex(candidate =>
            (candidate?.entryId || candidate?.siteRoot) === (site?.entryId || site?.siteRoot)) === index)
        // Keep the occupied map closest to the current action; mentioned maps stay available above it.
        .sort((a, b) => Number(a === active) - Number(b === active));
    const parts = [];
    for (const site of sitesToInject) {
        const key = siteActivityKey(site, settings.mapEvolutionThreadsBySite, settings.mapEvolutionBacklogBySite);
        const activityText = key ? formatNarratorSiteActivity(
            settings.mapEvolutionThreadsBySite,
            settings.mapEvolutionBacklogBySite,
            key,
            {
                maxTokens: settings.mapEvolutionNarratorCommitTokens,
                siteRoot: site.siteRoot,
            },
        ) : '';
        parts.push(buildDungeonRealityInjection(site, currentLocation, {
            ...(site === active ? { thresholdPreview: formatHostedThresholds(scopedList, active, currentLocation, { activeAreaId: locState.areaId || null }) } : {}),
            ...(activityText ? { activityText } : {}),
            ...(site !== active ? { referencedByName: true } : {}),
        }));
    }
    return {
        manifest,
        canon: parts.filter(Boolean).join('\n\n'),
    };
}

function roleFromNumeric(value) {
    const n = Number(value);
    if (n === 1) return 'user';
    if (n === 2) return 'assistant';
    return 'system';
}

function formatQuests(memo) {
    const match = String(memo || '').match(/\[QUESTS\]([\s\S]*?)\[\/QUESTS\]/i);
    const body = text(match?.[1]);
    return body ? `[QUESTS]\n${body}\n[/QUESTS]` : '';
}

function footerReminder(settings, snapshot, memo, combatEnd = false) {
    const library = Array.isArray(settings.customSyspromptLibrary) ? settings.customSyspromptLibrary : [];
    const override = library.find(item => item.origin === 'unlocked_base'
        && item.baseTag === 'end_of_output_footer'
        && item._chatSetupMember !== false);
    const enabled = override ? !!override.enabled : settings.syspromptModules?.end_of_output_footer !== false;
    if (!enabled) return '';
    const main = managedMain(snapshot, settings);
    const liveMatch = main.match(/<end_of_output_footer>([\s\S]*?)<\/end_of_output_footer>/i);
    let inner = text(liveMatch?.[1]);
    if (!inner) {
        inner = `ALWAYS end every output (even after tool chains) with:
*(Status: [HP]) | (XP: [current]/[next level]) | (Location: [Main, Sub, Sub-sub, etc])*
*Level [X] | [HH:MM AM/PM], Day [X]*`;
        if (settings.use24hTime) inner = inner.replace(/\[HH:MM AM\/PM\]/g, '[HH:MM] (24-hour clock, NO AM/PM)');
        if (settings.useDdMmYyFormat) inner = normalizeCalendarDates(inner.replace(/Day\s+\[X\]|DD\/MM\/YYYY/gi, match => /^day/i.test(match) ? '[DD MMM YYYY]' : 'DD MMM YYYY'));
    }
    const afterWith = inner.match(/\bwith\b\s*:?\s*([\s\S]*)/i);
    const format = text(afterWith?.[1]);
    const cyoaActive = isCyoaEnabled(resolveCyoa(settings));
    if (combatEnd) {
        return expandPromptMacros(
            (cyoaActive
                ? 'Finish with the required player footer AFTER </choices> if present. Use the latest player state. Do not stop at the choices.\n'
                : 'Finish with the required player footer. Use the latest player state.\n') + (format || inner),
            snapshot,
        );
    }
    if (!format) return '';
    const userCount = chatPayloads(snapshot).filter(message => message.is_user).length;
    if (userCount > 1) return '';
    const xp = parseXpBlock(memo);
    const xpReminder = xp ? `\nCopy the opening level and XP into the footer from this tracker value: ${formatXpBlockLine(xp)}.` : '';
    const footerLead = cyoaActive
        ? 'Do NOT stop after the narrative or <choices>. Your response is INCOMPLETE unless the absolute final two lines of your output match this exact format (placed AFTER </choices> if <choices> is present):'
        : 'Do NOT stop early. Your response is INCOMPLETE unless the absolute final two lines of your output match this exact format:';
    return expandPromptMacros(`<end_of_output_footer>
[CRITICAL — MANDATORY END-OF-OUTPUT FOOTER (REQUIRED ON THIS OPENING/FIRST MESSAGE)]
${footerLead}
${format}${xpReminder}
</end_of_output_footer>`, snapshot);
}

export function combatFooterReminder(snapshot) {
    const settings = mergeSnapshotSettings(snapshot);
    return settings.enabled === false ? '' : footerReminder(settings, snapshot, '', true);
}

function findLatestFooterXp(chat) {
    for (let index = chat.length - 1; index >= 0; index--) {
        const message = chat[index];
        if (!message || message.is_user || message.is_system) continue;
        const mes = String(message.mes || '');
        const xpMatch = mes.match(/\(XP:\s*([\d,]+)\s*\/\s*([\d,]+)\)/i);
        const levelMatch = mes.match(/\*+Level\s+(\d+)\b/i);
        if (xpMatch && levelMatch) {
            return {
                level: Number(levelMatch[1]),
                currentXp: Number(xpMatch[1].replaceAll(',', '')),
                xpThreshold: Number(xpMatch[2].replaceAll(',', '')),
            };
        }
    }
    return null;
}

export function completeCombatFooter(snapshot, memo, narration, { retryTurn = false } = {}) {
    const reminder = combatFooterReminder(snapshot);
    if (!reminder.includes('(Status:') || !reminder.includes('(Location:') || !reminder.includes('*Level ')) return narration;
    const tail = narration.split(/<\/choices>/i).at(-1);
    if (/\(Location:/i.test(tail)) return narration;
    const chat = chatPayloads(snapshot);
    const location = snapshotLocationState(snapshot, chat).locationText;
    if (/\(Status:|^\s*\*+Level\s+\d+/im.test(tail)) {
        return retryTurn && location ? narration.trimEnd() + '\n*(Location: ' + location + ')*' : narration;
    }
    const player = memo.match(/\[CHARACTER\]([\s\S]*?)\[\/CHARACTER\]/i)?.[1];
    const hp = player?.match(/:\s*(-?[\d,]+\s*\/\s*[\d,]+)\s*HP\b/i)?.[1];
    const xp = parseXpBlock(memo) || findLatestFooterXp(chat);
    const time = memo.match(/\[TIME\]([\s\S]*?)\[\/TIME\]/i)?.[1]?.match(/Current Time:\s*([^\r\n]+)/i)?.[1]?.trim();
    if (!hp || !time || !location) return narration;
    return xp ? [
        narration.trimEnd(), '',
        '*(Status: ' + hp + ' HP) | (XP: ' + xp.currentXp + '/' + xp.xpThreshold + ') | (Location: ' + location + ')*',
        '*Level ' + xp.level + ' | ' + time + '*',
    ].join('\n') : [
        narration.trimEnd(), '',
        '*(Status: ' + hp + ' HP) | (Location: ' + location + ')*',
        '*' + time + '*',
    ].join('\n');
}

function managedMain(snapshot, settings) {
    // An intentionally empty managed slot must not resurrect native/preset text.
    if (typeof snapshot.managedMain === 'string') return snapshot.managedMain;
    return text(asObject(asObject(snapshot.profile).config).systemPrompt)
        || text(snapshot.promptManager?.main)
        || (settings.customSysprompt ? text(settings.customSyspromptText) : '');
}

/**
 * @param {object} snapshot
 * @param {{ random?: () => number, now?: number }} [options]
 */
export function composePromptContributions(snapshot, options = {}) {
    const source = asObject(snapshot);
    const settings = mergeSnapshotSettings(source);
    const enabled = settings.enabled !== false;
    const random = typeof options.random === 'function' ? options.random : Math.random;
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const memo = source.components?.[MULTIHOG_COMPONENTS.TRACKER]?.value?.currentMemo
        ?? settings.currentMemo
        ?? '';
    const allowLongRest = enabled && !settings.paused && !isCombatMemoActive(memo) && ['append', 'reply'].includes(source.mode)
        && source.instruction !== restContinuation && /^Last Rest:[ \t]*\S/im.test(memo);
    const contributions = [];
    const add = (kind, content, extra) => {
        const item = contribution(kind, expandPromptMacros(content, source, { random, now }), extra);
        if (item) contributions.push(item);
    };

    const main = managedMain(source, settings);
    const trigger = Object.hasOwn(source, 'benchTriggerMode') ? source.benchTriggerMode
        : settings.benchTriggerMode && benchTriggerMode(settings);
    add('managed-main', applyBenchPromptRules(main, trigger));
    const legacySlots = new Set(source.promptManager?.legacyPrompts?.map(prompt => prompt.identifier));
    const scenario = source.chat?.metadata?.multihogScenario;
    if (isInitialScenarioTurn(source) && typeof scenario?.context === 'string') {
        const context = scenarioContext(scenario);
        if (context) add('scenario-context', `## Initial Scenario / Lore\n${context}`);
    } else if (!legacySlots.has('charDescription')) {
        add('character', asObject(source.character).description);
    }
    if (!legacySlots.has('personaDescription')) add('persona', asObject(source.persona).description);
    const worldGuidance = text(settings.worldInstructions?.campaign);
    if (enabled && worldGuidance) {
        const rule = text(settings.worldInstructionsPrompt) || GAMEPLAY_GLOBAL_PROMPT_DEFAULTS.worldInstructionsPrompt;
        contributions.push(contribution('world-instructions', `${rule}\n\nCampaign\n${worldGuidance}`));
    }
    if (enabled && source.directMode) {
        add('direct-mode-pov', DIRECT_MODE_POV_RULE);
    }
    add('jailbreak', source.promptManager?.jailbreak);
    const legacy = legacyPromptContributions(source, value => expandPromptMacros(value, source, { random, now }));
    contributions.push(...legacy);

    if (!source.skipWIAN && source.nativeWorldInfo && typeof source.nativeWorldInfo === 'object') {
        const wi = source.nativeWorldInfo;
        const order = Array.isArray(source.promptManager?.promptOrder) ? source.promptManager.promptOrder : [];
        const slots = asObject(source.promptManager?.worldInfoSlots);
        const positionFor = identifier => {
            const index = order.indexOf(identifier);
            if (index < 0) return 'beforeHistory';
            const mainIndex = order.indexOf('main');
            const historyIndex = order.indexOf('chatHistory');
            const jailbreakIndex = order.indexOf('jailbreak');
            if (mainIndex >= 0 && index < mainIndex) return 'beforeMain';
            if (historyIndex < 0 || index < historyIndex) return 'beforeHistory';
            if (jailbreakIndex < 0 || index < jailbreakIndex) return 'afterHistory';
            return 'afterJailbreak';
        };
        const orderIndex = identifier => {
            const idx = order.indexOf(identifier);
            return idx >= 0 ? idx : undefined;
        };
        if (slots.worldInfoBefore !== false && text(wi.worldInfoBefore)) {
            const idx = orderIndex('worldInfoBefore');
            add('worldInfoBefore', wi.worldInfoBefore, { position: positionFor('worldInfoBefore'), role: 'system', ...(idx !== undefined ? { orderIndex: idx } : {}) });
        }
        if (slots.worldInfoAfter !== false && text(wi.worldInfoAfter)) {
            const idx = orderIndex('worldInfoAfter');
            add('worldInfoAfter', wi.worldInfoAfter, { position: positionFor('worldInfoAfter'), role: 'system', ...(idx !== undefined ? { orderIndex: idx } : {}) });
        }
        if (Array.isArray(wi.worldInfoExamples)) {
            const examplesIndex = orderIndex('dialogueExamples');
            const examplesPosition = examplesIndex !== undefined ? positionFor('dialogueExamples') : 'beforeHistory';
            const beforeOrder = examplesIndex !== undefined ? examplesIndex - 0.5 : Number.MAX_SAFE_INTEGER - 12;
            const afterOrder = examplesIndex !== undefined ? examplesIndex + 0.5 : Number.MAX_SAFE_INTEGER - 11;
            for (const example of wi.worldInfoExamples) {
                if (!text(example?.content)) continue;
                const placement = example.position === 'after' ? 'after' : 'before';
                add('worldInfoExample', example.content, {
                    position: examplesPosition,
                    role: 'system',
                    examplePosition: placement,
                    orderIndex: placement === 'before' ? beforeOrder : afterOrder,
                });
            }
        }
        const anBefore = Array.isArray(wi.worldInfoAN?.before) ? wi.worldInfoAN.before.filter(Boolean).join('\n') : '';
        const anAfter = Array.isArray(wi.worldInfoAN?.after) ? wi.worldInfoAN.after.filter(Boolean).join('\n') : '';
        const anSource = asObject(source.authorsNote);
        const anRole = ['system', 'user', 'assistant'].includes(anSource.role) ? anSource.role : 'system';
        const anPosition = ['beforeMain', 'beforeHistory', 'afterHistory', 'inChat'].includes(anSource.position) ? anSource.position : 'inChat';
        const anDepth = anPosition === 'inChat'
            ? (Number.isFinite(Number(anSource.depth)) ? Math.max(0, Math.trunc(Number(anSource.depth))) : 4)
            : null;
        const anSlotIndex = orderIndex('authorsNote');
        const anBaseOrder = anSlotIndex !== undefined ? anSlotIndex : Number.MAX_SAFE_INTEGER - 10;
        if (text(anBefore)) {
            add('worldInfoAN', anBefore, {
                position: anPosition,
                role: anRole,
                anPosition: 'before',
                ...(anDepth != null ? { depth: anDepth, priority: 99 } : { orderIndex: anSlotIndex !== undefined ? anSlotIndex - 0.5 : anBaseOrder - 1 }),
            });
        }
        if (text(anAfter)) {
            add('worldInfoAN', anAfter, {
                position: anPosition,
                role: anRole,
                anPosition: 'after',
                ...(anDepth != null ? { depth: anDepth, priority: 101 } : { orderIndex: anSlotIndex !== undefined ? anSlotIndex + 0.5 : anBaseOrder + 1 }),
            });
        }
        if (Array.isArray(wi.worldInfoDepth)) {
            for (const item of wi.worldInfoDepth) {
                if (!text(item?.content)) continue;
                const role = ['system', 'assistant', 'user'].includes(item.role) ? item.role : 'system';
                const depth = Number.isFinite(Number(item.depth)) ? Math.max(0, Math.trunc(Number(item.depth))) : 4;
                const priority = Number.isFinite(Number(item.order)) ? Number(item.order) : 100;
                add('worldInfoDepth', item.content, { role, depth, priority });
            }
        }
    }

    if (source.summaryception && text(source.summaryception.content)) {
        const sc = source.summaryception;
        const role = ['system', 'user', 'assistant'].includes(sc.role) ? sc.role : 'user';
        const position = ['beforeMain', 'beforeHistory', 'inChat'].includes(sc.position) ? sc.position : 'inChat';
        const depth = position === 'inChat'
            ? (Number.isFinite(Number(sc.depth)) ? Math.max(0, Math.trunc(Number(sc.depth))) : 12)
            : null;
        // Keep summarized story text literal rather than expanding prompt macros.
        const item = contribution('summaryception', sc.content, {
            role,
            position,
            ...(depth != null ? { depth, priority: 100 } : {}),
        });
        if (item) contributions.push(item);
    }

    if (!source.skipWIAN && source.authorsNote && text(source.authorsNote.content)) {
        const an = source.authorsNote;
        const role = ['system', 'user', 'assistant'].includes(an.role) ? an.role : 'system';
        const position = ['beforeMain', 'beforeHistory', 'afterHistory', 'inChat'].includes(an.position) ? an.position : 'inChat';
        const depth = position === 'inChat'
            ? (Number.isFinite(Number(an.depth)) ? Math.max(0, Math.trunc(Number(an.depth))) : 4)
            : null;
        const wi = asObject(source.nativeWorldInfo);
        const hasAnWI = Boolean(
            (Array.isArray(wi.worldInfoAN?.before) && text(wi.worldInfoAN.before.filter(Boolean).join('\n')))
            || (Array.isArray(wi.worldInfoAN?.after) && text(wi.worldInfoAN.after.filter(Boolean).join('\n'))),
        );
        const anSlotIndex = Array.isArray(source.promptManager?.promptOrder)
            ? source.promptManager.promptOrder.indexOf('authorsNote')
            : -1;
        const anOrderIndex = anSlotIndex >= 0
            ? anSlotIndex
            : (hasAnWI && depth == null ? Number.MAX_SAFE_INTEGER - 10 : undefined);
        add('authorsNote', an.content, {
            role,
            position,
            ...(depth != null ? { depth, priority: 100 } : {}),
            ...(depth == null && anOrderIndex !== undefined ? { orderIndex: anOrderIndex } : {}),
        });
    }

    if (!source.skipWIAN && Array.isArray(source.extensionPrompts)) {
        for (const prompt of source.extensionPrompts) {
            if (!text(prompt?.content)) continue;
            const role = ['system', 'user', 'assistant'].includes(prompt.role) ? prompt.role : 'system';
            const position = ['beforeMain', 'beforeHistory', 'afterHistory', 'inChat'].includes(prompt.position) ? prompt.position : 'inChat';
            const depth = position === 'inChat'
                ? (Number.isFinite(Number(prompt.depth)) ? Math.max(0, Math.trunc(Number(prompt.depth))) : 4)
                : null;
            add('extensionPrompt', prompt.content, {
                role,
                position,
                ...(depth != null ? { depth, priority: 100 } : {}),
            });
        }
    }

    if (enabled) {
        const player = settings.playerCharacter;
        const bio = expandPromptMacros(text(player?.bio), source).trim();
        const bioInLegacyPrompt = bio && legacy.some(item => item.kind === 'personaDescription' && item.content === bio);
        add('player-character', formatPlayerCharacter(bioInLegacyPrompt ? { ...player, bio: '' } : player));
        add('npc-relations', formatRelations(settings, source));
    }
    if (enabled || hasInjectableNarrativePacing(settings.narrativePacing)) {
        add('narrative-pacing', buildNarrativeModeTags(settings.narrativePacing));
        const cyoa = resolveCyoa(settings);
        if (isCyoaEnabled(cyoa)) {
            const block = buildCyoaModeBlock(cyoa.cyoaConfig);
            const customChoices = settings.customRng && settings.rngEnabled && !cyoa.cyoaConfig.useCustomPrompt;
            add('cyoa', customChoices ? block.replace('</CYOA_mode>',
                'Adapt example checks to the cartridge mechanics. Preserve targets when the player chooses. Resolve rolls only after selection.\n</CYOA_mode>') : block);
        }
    }
    const rng = {};
    if (enabled && settings.rngEnabled && settings.customRng != null) {
        const queue = source.rng?.custom ?? customQueue(settings.customRng);
        if (queue) {
            rng.custom = queue;
            add('rng', queue);
        }
    } else if (enabled && settings.rngEnabled && (!settings.diceFunctionTool || isCombatActive(memo))) {
        const rngParts = [];
        const frozen = asObject(source.rng);
        if (settings.rngQueueD20 !== false) {
            rng.d20 = Array.isArray(frozen.d20) ? frozen.d20 : makeRngQueue(RNG_QUEUE_LEN, false, random);
            rngParts.push(buildRngBlock(rng.d20, false, now));
        }
        if (settings.rngQueueD100) {
            rng.d100 = Array.isArray(frozen.d100) ? frozen.d100 : makeRngQueue(30, true, random);
            rngParts.push(buildRngBlock(rng.d100, true, now));
        }
        add('rng', rngParts.join('\n'));
    }
    if (enabled && memo) {
        add('memo', `${STATE_MEMO_INJECT_PREAMBLE}\n\n## TRACKER STATE 0 (Current)\n${memoForPrompt(memo, { ...settings, overdueBenchNames: source.overdueBenchNames })}`);
        if (settings.syspromptModules?.quests !== false && settings.narratorHiddenModules?.QUESTS !== true) add('quests', formatQuests(memo));
        const cyoaActive = isCyoaEnabled(resolveCyoa(settings));
        const restPause = allowLongRest
            ? (cyoaActive
                ? 'LONG REST EXCEPTION (overrides footer and choice requirements): When a Long Rest actually completes this turn and there are spells to prepare, call long_rest alone. Put the entire wake-up scene in its narration argument with elapsed time and wake-up time. No separate text, status footer or choices. Never call in modern scenarios or any scenario with no spells to prepare. Never call for a mention, interrupted rest, short rest or an already completed rest. In those cases follow the normal narration, footer and choice requirements.'
                : 'LONG REST EXCEPTION (overrides footer requirements): When a Long Rest actually completes this turn and there are spells to prepare, call long_rest alone. Put the entire wake-up scene in its narration argument with elapsed time and wake-up time. No separate text or status footer. Never call in modern scenarios or any scenario with no spells to prepare. Never call for a mention, interrupted rest, short rest or an already completed rest. In those cases follow the normal narration and footer requirements.')
            : '';
        add('footer-reminder', [footerReminder(settings, source, memo), restPause].filter(Boolean).join('\n'));
    }
    const maps = formatMaps(source, settings);
    add('maps', [
        source.spatialScene && SPATIAL_NARRATOR + '\n' + JSON.stringify(presentSpatialScene(source.spatialScene, source.mapDistanceMode)),
        source.spatialScene && LORE_TIME_READER,
        maps.manifest,
        maps.canon,
    ].filter(Boolean).join('\n\n'));
    if (!source.skipWIAN && (isLorebookAgentRuntimeActive(settings) || loreEntries(source).length)) {
        const loreText = formatLore(source, settings);
        const loreDepthExtra = Number(settings.loreInjectionPosition) === 4 ? {
            position: 'inChat',
            depth: Number.isFinite(Number(settings.loreInjectionDepth)) ? Math.max(0, Math.trunc(Number(settings.loreInjectionDepth))) : 4,
            role: roleFromNumeric(settings.loreInjectionRole),
            priority: 100,
        } : undefined;
        const wpDepthExtra = Number(settings.worldProgressionInjectionPosition) === 4 ? {
            position: 'inChat',
            depth: Number.isFinite(Number(settings.worldProgressionInjectionDepth)) ? Math.max(0, Math.trunc(Number(settings.worldProgressionInjectionDepth))) : 3,
            role: roleFromNumeric(settings.worldProgressionInjectionRole),
            priority: 100,
        } : undefined;
        const worldMatch = loreText.match(/## WORLD PROGRESSION REPORTS\n([\s\S]*)$/);
        const timeNote = !source.spatialScene && loreText ? LORE_TIME_READER + '\n\n' : '';
        if (worldMatch && loreText.startsWith('## WORLD PROGRESSION REPORTS')) {
            add('world-progression', timeNote + loreText, wpDepthExtra);
        } else if (worldMatch) {
            add('lore', timeNote + loreText.slice(0, worldMatch.index).trim(), loreDepthExtra);
            add('world-progression', worldMatch[0], wpDepthExtra);
        } else {
            add('lore', timeNote + loreText, loreDepthExtra);
        }
    }
    if (enabled && source.benchReturns?.length) add('bench-returns', source.benchReturns.map(result => result.text).join('\n\n'));

    return { contributions, settings, rng, allowLongRest };
}

function lastUserIndex(messages) {
    for (let index = messages.length - 1; index >= 0; index--) {
        if (messages[index].role === 'user') return index;
    }
    return -1;
}

function chatMessages(snapshot, resolveMedia, { includeReasoningContinuity = false, hasSummaryception = false } = {}) {
    const rawMessages = snapshot.chat?.messages || [];
    const payloads = rawMessages.map(message => asObject(message?.payload || message));
    const isLevelUp = payload => Boolean(payload.extra?.multihogLevelUp);
    const isToolMessage = payload => Boolean(payload.is_system && Array.isArray(payload.extra?.tool_invocations));
    const isSkippedGhosted = payload => hasSummaryception && Boolean(payload.extra?.sc_ghosted) && !isLevelUp(payload);
    const skippedGhostedRunIds = new Set();
    if (hasSummaryception) {
        for (const payload of payloads) {
            if (isSkippedGhosted(payload) && payload.extra?.source_run_id) {
                skippedGhostedRunIds.add(String(payload.extra.source_run_id));
            }
        }
    }
    const isToolCoveredBySummary = index => {
        if (!hasSummaryception) return false;
        const sourceRunId = payloads[index].extra?.source_run_id ? String(payloads[index].extra.source_run_id) : '';
        if (sourceRunId && skippedGhostedRunIds.has(sourceRunId)) return true;
        let prevSkipped = false;
        for (let j = index - 1; j >= 0; j--) {
            if (isLevelUp(payloads[j]) || isToolMessage(payloads[j])) continue;
            prevSkipped = isSkippedGhosted(payloads[j]);
            break;
        }
        let nextPayload = null;
        let nextSkipped = false;
        for (let j = index + 1; j < payloads.length; j++) {
            if (isLevelUp(payloads[j]) || isToolMessage(payloads[j])) continue;
            nextPayload = payloads[j];
            nextSkipped = isSkippedGhosted(nextPayload);
            break;
        }
        if (prevSkipped && nextSkipped) return true;
        return Boolean(nextSkipped && nextPayload && !nextPayload.is_user);
    };
    const out = [];
    for (let i = 0; i < rawMessages.length; i++) {
        const message = rawMessages[i];
        const payload = payloads[i];
        if (isLevelUp(payload)) continue;
        const isGhosted = Boolean(payload.extra?.sc_ghosted);
        const isHidden = Boolean(payload.is_system || payload.is_hidden);
        if (isGhosted && hasSummaryception) continue;
        if (isToolMessage(payload)) {
            if (isToolCoveredBySummary(i)) continue;
            const invocations = payload.extra.tool_invocations.filter(item => item?.name && item.name !== BENCH_TOOL_NAME);
            if (!invocations.length) continue;
            let content = '';
            let intermediaryReasoning = '';
            if (out.length && out.at(-1)._isToolIntermediary) {
                const popped = out.pop();
                content = popped.content;
                intermediaryReasoning = popped._reasoning || '';
            }
            const originProvider = String(payload.extra?.api || '').trim().toLowerCase();
            const originModel = String(payload.extra?.model || '').trim();
            const invocationReasoning = invocations.find(inv => typeof inv.reasoning === 'string' && inv.reasoning.length > 0)?.reasoning || '';
            const plainReasoning = invocationReasoning || intermediaryReasoning;
            out.push({
                role: 'assistant',
                content,
                ...(includeReasoningContinuity && originProvider && originModel && plainReasoning ? {
                    providerContinuity: {
                        format: 'chat_completions',
                        provider: originProvider,
                        model: originModel,
                        reasoning: plainReasoning,
                    },
                } : {}),
                tool_calls: invocations.map(inv => ({
                    id: String(inv.id || inv.name || ''),
                    type: 'function',
                    function: {
                        name: String(inv.name || ''),
                        arguments: typeof inv.parameters === 'string'
                            ? inv.parameters
                            : JSON.stringify(inv.parameters ?? {}),
                    },
                })),
            });
            for (const inv of invocations) {
                out.push({
                    role: 'tool',
                    tool_call_id: String(inv.id || inv.name || ''),
                    content: typeof inv.result === 'string'
                        ? (inv.result || '[No content]')
                        : JSON.stringify(inv.result ?? '[No content]'),
                });
            }
            continue;
        }
        if (isHidden && !isGhosted) continue;
        const adjusted = (snapshot.mode === 'continue' && message.id === snapshot.targetMessageId && typeof snapshot.continuationPrefix === 'string')
            ? { ...payload, mes: snapshot.continuationPrefix }
            : {
                ...payload,
                media: resolveMedia?.(message.promptMedia || message.promptImages) || [],
                mes: [payload.mes, message.attachmentText].filter(Boolean).join('\n\n'),
            };
        const isAssistant = !adjusted.is_user;
        const plainReasoning = isAssistant && typeof payload.extra?.reasoning === 'string' ? payload.extra.reasoning : '';
        if (!text(adjusted.mes) && !adjusted.is_user && !(payload.extra?.is_tool_intermediary && plainReasoning)) continue;
        const originProvider = String(payload.extra?.api || '').trim().toLowerCase();
        const originModel = String(payload.extra?.model || '').trim();
        out.push({
            role: adjusted.is_user ? 'user' : 'assistant',
            content: adjusted.is_user ? String(adjusted.mes || '') : hideBenchTagTiming(adjusted.mes),
            ...(adjusted.media?.length ? { media: adjusted.media } : {}),
            ...(includeReasoningContinuity && isAssistant && !payload.extra?.is_tool_intermediary && originProvider && originModel && plainReasoning ? {
                providerContinuity: {
                    format: 'chat_completions',
                    provider: originProvider,
                    model: originModel,
                    reasoning: plainReasoning,
                },
            } : {}),
            ...(payload.extra?.is_tool_intermediary ? { _isToolIntermediary: true, _reasoning: plainReasoning } : {}),
        });
    }
    return out.map(({ _isToolIntermediary, _reasoning, ...entry }) => entry);
}

function joinContents(items) {
    return items.map(item => item.content).filter(Boolean).join('\n\n');
}

/**
 * Compose-time combat activation. A run's prompt snapshot freezes the tracker memo
 * at run start, so a start_combat committed mid-run would otherwise leave every later
 * provider call in the same run with the pre-combat <rng_system> roll format (DC
 * parentheses instead of attack-vs-AC) and a stale memo contribution. When the live
 * tracker entered combat after the snapshot was frozen, return a patched copy whose
 * combat-dependent sections reflect the live state immediately; otherwise return the
 * snapshot unchanged. The frozen snapshot itself is never mutated.
 */
export function applyLiveCombatActivation(promptSnapshot, liveTracker) {
    const snapshot = asObject(promptSnapshot);
    const trackerKey = MULTIHOG_COMPONENTS.TRACKER;
    const frozenMemo = String(componentValue(snapshot, trackerKey).currentMemo || '');
    const live = asObject(liveTracker);
    const liveMemo = String(live.currentMemo || '');
    if (!liveMemo || liveMemo === frozenMemo) return promptSnapshot;
    if (!isCombatMemoActive(liveMemo) || isCombatMemoActive(frozenMemo)) return promptSnapshot;

    const patched = {
        ...snapshot,
        components: {
            ...asObject(snapshot.components),
            [trackerKey]: {
                ...asObject(snapshot.components?.[trackerKey]),
                value: { ...componentValue(snapshot, trackerKey), ...live, currentMemo: liveMemo },
            },
        },
    };
    // start_combat is no longer callable once combat is live; drop it so the
    // composer cannot re-advertise the tool hint from the frozen snapshot.
    delete patched.startCombatTool;

    const settings = mergeSnapshotSettings(patched);
    // Only the hybrid dice-tool/queue rng_system branches depend on combat state;
    // custom RNG guidance and the disabled-RNG fallback do not.
    const combatDependentRng = settings.customRng == null && settings.rngEnabled
        && (settings.diceFunctionTool || settings.diceD100Mode);
    if (combatDependentRng) {
        const spliceRngSystem = value => String(value).replace(/<rng_system>([\s\S]*?)<\/rng_system>/i,
            (match, inner) => transformBaseSectionContent('rng_system', inner, settings));
        if (typeof patched.managedMain === 'string') patched.managedMain = spliceRngSystem(patched.managedMain);
        if (Array.isArray(patched.contributions)) {
            patched.contributions = patched.contributions.map(item => (item?.kind === 'managed-main' && typeof item.content === 'string'
                ? { ...item, content: spliceRngSystem(item.content) }
                : item));
        }
    }
    if (Array.isArray(patched.contributions)) {
        patched.contributions = patched.contributions.map(item => {
            if (item?.kind !== 'memo') return item;
            const content = text(expandPromptMacros(
                `${STATE_MEMO_INJECT_PREAMBLE}\n\n## TRACKER STATE 0 (Current)\n${memoForPrompt(liveMemo, { ...settings, overdueBenchNames: snapshot.overdueBenchNames })}`,
                patched));
            return content ? { ...item, content } : item;
        });
    }
    return patched;
}

/**
 * Compose OpenAI chat messages from a prompt snapshot. Prefers frozen
 * `contributions` when the snapshot job already committed them.
 */
export function composeNarratorMessages(promptSnapshot, options = {}) {
    const snapshot = asObject(promptSnapshot);
    const contributions = Array.isArray(snapshot.contributions) && snapshot.contributions.length
        ? snapshot.contributions
        : composePromptContributions(snapshot, options).contributions;
    const messages = [];
    const system = contributions.filter(item => SYSTEM_CONTRIBUTION_KINDS.includes(item.kind));
    const postHistory = contributions.filter(item => POST_HISTORY_CONTRIBUTION_KINDS.includes(item.kind));
    const hasInstruction = Boolean(text(snapshot.instruction));
    const userCore = contributions
        .filter(item => USER_CORE_CONTRIBUTION_KINDS.includes(item.kind)
            && item.depth == null
            && !(options.omitRng && item.kind === 'rng')
            && !(hasInstruction && item.kind === 'footer-reminder'))
        .sort((a, b) => USER_CORE_CONTRIBUTION_KINDS.indexOf(a.kind) - USER_CORE_CONTRIBUTION_KINDS.indexOf(b.kind));
    const instructionFooter = hasInstruction
        ? contributions.find(item => item.kind === 'footer-reminder')
        : null;
    const mapFooterReminder = contributions.find(item => item.kind === 'map-footer-reminder');
    const currentInputFooter = hasInstruction ? '' : text(mapFooterReminder?.content);
    const withCurrentInputFooter = content => currentInputFooter ? `${content}\n\n${currentInputFooter}` : content;
    const isPositionedContribution = item => LEGACY_PROMPT_IDS.has(item.kind)
        || item.kind === CUSTOM_PROMPT_KIND
        || NATIVE_WORLD_INFO_KINDS.has(item.kind)
        || item.kind === 'summaryception'
        || item.kind === 'authorsNote'
        || item.kind === 'extensionPrompt'
        || (USER_CORE_CONTRIBUTION_KINDS.includes(item.kind) && item.depth != null);
    const legacy = contributions.filter(isPositionedContribution);
    const legacyMessage = ({ role, content, name }) => ({ role, content, ...(name ? { name } : {}) });
    const order = Array.isArray(snapshot.promptManager?.promptOrder) ? snapshot.promptManager.promptOrder : [];
    const slotOrder = item => {
        if (Number.isFinite(item.orderIndex)) return item.orderIndex;
        const key = item.identifier || item.kind;
        const idx = order.indexOf(key);
        if (idx >= 0) return idx;
        if (item.kind === 'worldInfoBefore') return -1;
        return Number.MAX_SAFE_INTEGER;
    };
    const appendLegacy = position => messages.push(...legacy
        .filter(item => item.depth == null && item.position === position)
        .sort((a, b) => slotOrder(a) - slotOrder(b))
        .map(legacyMessage));
    appendLegacy('beforeMain');
    if (system.length) messages.push({ role: 'system', content: joinContents(system) });
    appendLegacy('beforeHistory');
    const settings = mergeSnapshotSettings(snapshot);
    const schedule = Object.hasOwn(options, 'combatSchedule') ? options.combatSchedule : snapshot.components?.tracker?.value?.combatSchedule;
    if (!schedule?.summary && snapshot.startCombatTool && settings.isolateCombatContext !== false) {
        messages.push({ role: 'system', content: 'When calling start_combat, use its context field for a self-contained summary of the lead-up, including tactical setup and any pending player action. It will replace earlier chat during combat.' });
    }
    let historySource = snapshot;
    if (schedule?.summary && schedule.startMessageId) {
        const rows = snapshot.chat?.messages || [];
        const start = rows.findIndex(row => row.id === schedule.startMessageId);
        // The opening assistant message is still a draft. Its tool exchange is
        // appended by the executor, and the summary carries the triggering intent.
        const combatRows = start >= 0 ? rows.slice(start)
            : schedule.encounterId === snapshot.runId ? [] : rows.filter(row => row.id === options.userMessageId);
        historySource = { ...snapshot, chat: { ...snapshot.chat, messages: combatRows } };
        messages.push({ role: 'system', content: 'Pre-combat summary (background only, current state takes precedence):\n' + schedule.summary });
    }
    const hasSummaryception = contributions.some(item => item.kind === 'summaryception');
    const rawHistory = chatMessages(historySource, options.resolveMedia, {
        includeReasoningContinuity: Boolean(options.includeReasoningContinuity),
        hasSummaryception,
    });
    const regexScripts = Array.isArray(snapshot.promptRegexScripts) ? snapshot.promptRegexScripts : [];
    const expandRegexMacros = value => expandPromptMacros(value, snapshot);
    const regexedHistory = regexScripts.length
        ? rawHistory.map((message, index) => {
            const placement = message.role === 'user'
                ? REGEX_PLACEMENT.USER_INPUT
                : (message.role === 'assistant' ? REGEX_PLACEMENT.AI_OUTPUT : null);
            if (!placement || typeof message.content !== 'string' || !message.content) return message;
            const depth = rawHistory.length - index - (snapshot.mode === 'continue' ? 2 : 1);
            // Ordinary scripts already run on saved assistant replies at finalize time.
            const scripts = placement === REGEX_PLACEMENT.AI_OUTPUT
                ? regexScripts.filter(script => script?.promptOnly)
                : regexScripts;
            const content = scripts.length
                ? applyPromptRegexScripts(message.content, scripts, {
                    placement,
                    depth,
                    expandMacros: expandRegexMacros,
                })
                : message.content;
            return content === message.content ? message : { ...message, content };
        })
        : rawHistory;
    const cyoaEnabled = userCore.some(item => item.kind === 'cyoa');
    const history = cyoaEnabled
        ? (settings.cyoaConfig?.stripOldChoicesFromPrompt !== false ? stripSupersededChoicesFromChatPrompt(regexedHistory) : regexedHistory)
        : stripAllChoicesFromChatPrompt(regexedHistory);
    const userIndex = lastUserIndex(history);
    if (userCore.length && userIndex >= 0) {
        const original = text(history[userIndex].content) || '[Continue the narrative]';
        history[userIndex] = {
            ...history[userIndex],
            content: withCurrentInputFooter(`${joinContents(userCore)}\n\n### CURRENT USER INPUT\n${original}`),
        };
    } else if (userCore.length && userIndex < 0) {
        history.push({
            role: 'user',
            content: withCurrentInputFooter(`${joinContents(userCore)}\n\n### CURRENT USER INPUT\n[Continue the narrative]`),
        });
    }
    let retainedHistory = history.filter(message => text(message.content) || message.media?.length || message.tool_calls?.length);
    const afterHistoryItems = legacy
        .filter(item => item.depth == null && item.position === 'afterHistory')
        .sort((a, b) => slotOrder(a) - slotOrder(b))
        .map(legacyMessage);
    const afterJailbreakItems = legacy
        .filter(item => item.depth == null && item.position === 'afterJailbreak')
        .sort((a, b) => slotOrder(a) - slotOrder(b))
        .map(legacyMessage);
    const depthItems = legacy.filter(item => item.depth != null).sort((a, b) => a.priority - b.priority);
    const tailMessages = [];
    if (postHistory.length) tailMessages.push({ role: 'system', content: joinContents(postHistory) });
    tailMessages.push(...afterJailbreakItems);
    if (snapshot.mode === 'continue') tailMessages.push({ role: 'user',
        content: 'Continue the last assistant message exactly from where it ends. Output only the new continuation; do not repeat the existing text.' });
    if (snapshot.mode === 'reply' && history.at(-1)?.role !== 'user' && (snapshot.targetMessageId || !hasInstruction)) tailMessages.push({ role: 'user',
        content: 'Write the next assistant reply, continuing the narrative from the committed conversation.' });
    if (hasInstruction) {
        const instructionText = [snapshot.instruction, mapFooterReminder?.content, instructionFooter?.content]
            .filter(Boolean).join('\n\n');
        tailMessages.push({ role: 'user', content: instructionText });
    }
    const maxContext = Number(options.maxContext ?? snapshot.maxContext);
    if (Number.isFinite(maxContext) && maxContext > 0 && retainedHistory.length > 1) {
        const reserve = Math.max(0, Number(options.maxResponseTokens ?? snapshot.profile?.config?.max_tokens) || 0);
        const budget = Math.max(0, maxContext - reserve);
        const countTokens = typeof options.countTokens === 'function'
            ? options.countTokens
            : (list => Math.ceil(list.reduce((sum, msg) => sum + JSON.stringify(msg.content ?? '').length + JSON.stringify(msg.tool_calls ?? '').length + 16, 0) / 4));
        const protectedIndex = Math.max(0, lastUserIndex(retainedHistory));
        const assembleForBudget = (slice) => {
            const fixed = [...messages, ...slice, ...afterHistoryItems, ...tailMessages];
            return [...fixed, ...depthItems.map(legacyMessage)];
        };
        while (retainedHistory.length > 1 && countTokens(assembleForBudget(retainedHistory)) > budget) {
            const currentProtected = lastUserIndex(retainedHistory);
            const dropLimit = currentProtected >= 0 ? currentProtected : Math.max(0, protectedIndex, retainedHistory.length - 1);
            if (dropLimit <= 0) break;
            let dropCount = 1;
            if (retainedHistory[0]?.tool_calls?.length) {
                while (dropCount < dropLimit && retainedHistory[dropCount]?.role === 'tool') {
                    dropCount++;
                }
            }
            if (dropCount > dropLimit) break;
            retainedHistory = retainedHistory.slice(dropCount);
        }
    }
    const inChat = new Map();
    for (const item of depthItems) {
        let index = Math.max(0, retainedHistory.length - item.depth);
        // Never insert an in-chat prompt between an assistant tool_calls message and its tool results.
        while (index > 0 && retainedHistory[index]?.role === 'tool') {
            index--;
        }
        if (!inChat.has(index)) inChat.set(index, []);
        inChat.get(index).push(legacyMessage(item));
    }
    for (const [index, { media, ...message }] of retainedHistory.entries()) {
        messages.push(...(inChat.get(index) || []));
        messages.push(media?.length ? { ...message, content: [...(message.content ? [{ type: 'text', text: message.content }] : []), ...media] } : message);
    }
    messages.push(...(inChat.get(retainedHistory.length) || []));
    messages.push(...afterHistoryItems);
    messages.push(...tailMessages);
    return messages;
}
