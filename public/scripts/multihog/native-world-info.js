import { applyPromptRegexScripts, REGEX_PLACEMENT, regexFromString } from './prompt-regex.js';

export const WORLD_INFO_POSITION = Object.freeze({
    before: 0,
    after: 1,
    ANTop: 2,
    ANBottom: 3,
    atDepth: 4,
    EMTop: 5,
    EMBottom: 6,
    outlet: 7,
});

export const WORLD_INFO_LOGIC = Object.freeze({
    AND_ANY: 0,
    NOT_ALL: 1,
    NOT_ANY: 2,
    AND_ALL: 3,
});

export const WORLD_INFO_INSERTION_STRATEGY = Object.freeze({
    evenly: 0,
    character_first: 1,
    global_first: 2,
});

export const WORLD_INFO_ROLE = Object.freeze({
    0: 'system',
    1: 'user',
    2: 'assistant',
});

const DEFAULT_SCAN_DEPTH = 2;
const MAX_SCAN_DEPTH = 1000;
const DEFAULT_INJECTION_DEPTH = 4;
const DEFAULT_ORDER = 100;
const DEFAULT_BUDGET_PERCENT = 25;
const DEFAULT_MAX_CONTEXT = 8192;

const SCAN_STATE = Object.freeze({
    NONE: 0,
    INITIAL: 1,
    RECURSION: 2,
    MIN_ACTIVATIONS: 3,
});

function getStringHash(str, seed = 0) {
    if (typeof str !== 'string') return 0;
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0, ch; i < str.length; i++) {
        ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function estimateTokens(value) {
    const text = String(value || '');
    return text ? Math.ceil(text.length / 4) : 0;
}

function parseDecorators(content) {
    const raw = String(content || '');
    const decorators = [];
    const lines = raw.split(/\r?\n/);
    let index = 0;
    while (index < lines.length) {
        const trimmed = lines[index].trim();
        if (trimmed.startsWith('@@') && /^@@[a-z_]+(?:\s+.*)?$/i.test(trimmed)) {
            decorators.push(trimmed.split(/\s+/)[0].toLowerCase());
            index++;
        } else {
            break;
        }
    }
    return [decorators, lines.slice(index).join('\n')];
}

function compareEntriesByOrder(a, b) {
    return (Number(b.order ?? DEFAULT_ORDER) - Number(a.order ?? DEFAULT_ORDER))
        || (Number(a.uid ?? 0) - Number(b.uid ?? 0));
}

function normalizeTrigger(mode) {
    const value = String(mode || '').trim().toLowerCase();
    if (value === 'swipe' || value === 'continue') return value;
    return 'normal';
}

function buildScanLines(messages, includeNames) {
    const lines = [];
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index];
        const payload = message?.payload && typeof message.payload === 'object' ? message.payload : message;
        if (!payload || payload.is_system) continue;
        const body = String(payload.mes || '');
        if (!body) continue;
        const name = String(payload.name || (payload.is_user ? 'User' : 'Assistant')).trim();
        lines.push(includeNames && name ? `${name}: ${body}` : body);
    }
    return lines;
}

function matchKey(haystack, needle, entry, defaults) {
    const trimmed = String(needle || '').trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
        const keyRegex = regexFromString(trimmed);
        if (keyRegex) return keyRegex.test(haystack);
    }
    const caseSensitive = Boolean(entry.caseSensitive ?? defaults.caseSensitive);
    const matchWholeWords = Boolean(entry.matchWholeWords ?? defaults.matchWholeWords);
    const hay = caseSensitive ? haystack : haystack.toLowerCase();
    const target = caseSensitive ? trimmed : trimmed.toLowerCase();
    if (matchWholeWords && target.split(/\s+/).length <= 1) {
        const regex = new RegExp(`(?:^|\\W)(${escapeRegex(target)})(?:$|\\W)`);
        return regex.test(hay);
    }
    return hay.includes(target);
}

function buildBufferText(scanLines, recurseBuffer, entry, globalScanData, defaults, scanState, currentScanDepth = defaults.scanDepth) {
    const rawDepth = entry.scanDepth ?? currentScanDepth;
    const depth = Math.max(0, Math.min(MAX_SCAN_DEPTH, Number.isFinite(Number(rawDepth)) ? Math.floor(Number(rawDepth)) : DEFAULT_SCAN_DEPTH));
    const JOINER = '\n\x01';
    let result = depth > 0 ? `\x01${scanLines.slice(0, depth).join(JOINER)}` : '';
    if (entry.matchPersonaDescription && globalScanData.personaDescription) result += JOINER + globalScanData.personaDescription;
    if (entry.matchCharacterDescription && globalScanData.characterDescription) result += JOINER + globalScanData.characterDescription;
    if (entry.matchCharacterPersonality && globalScanData.characterPersonality) result += JOINER + globalScanData.characterPersonality;
    if (entry.matchCharacterDepthPrompt && globalScanData.characterDepthPrompt) result += JOINER + globalScanData.characterDepthPrompt;
    if (entry.matchScenario && globalScanData.scenario) result += JOINER + globalScanData.scenario;
    if (entry.matchCreatorNotes && globalScanData.creatorNotes) result += JOINER + globalScanData.creatorNotes;
    if (recurseBuffer.length > 0 && scanState !== SCAN_STATE.MIN_ACTIVATIONS) {
        result += JOINER + recurseBuffer.join(JOINER);
    }
    return result;
}

function scoreEntry(entry, textToScan, defaults, expandMacros) {
    const primary = Array.isArray(entry.key) ? entry.key : [];
    const secondary = Array.isArray(entry.keysecondary) ? entry.keysecondary : [];
    let primaryScore = 0;
    let secondaryScore = 0;
    for (const key of primary) {
        const substituted = expandMacros ? expandMacros(String(key || '')) : String(key || '');
        if (substituted && matchKey(textToScan, substituted, entry, defaults)) primaryScore++;
    }
    if (!primary.length) return 0;
    for (const key of secondary) {
        const substituted = expandMacros ? expandMacros(String(key || '')) : String(key || '');
        if (substituted && matchKey(textToScan, substituted, entry, defaults)) secondaryScore++;
    }
    if (secondary.length > 0) {
        const logic = Number(entry.selectiveLogic ?? WORLD_INFO_LOGIC.AND_ANY);
        if (logic === WORLD_INFO_LOGIC.AND_ANY) return primaryScore + secondaryScore;
        if (logic === WORLD_INFO_LOGIC.AND_ALL) return secondaryScore === secondary.length ? primaryScore + secondaryScore : primaryScore;
    }
    return primaryScore;
}

function matchSecondary(entry, textToScan, defaults, expandMacros) {
    const secondary = Array.isArray(entry.keysecondary) ? entry.keysecondary : [];
    const logic = Number(entry.selectiveLogic ?? WORLD_INFO_LOGIC.AND_ANY);
    let hasAny = false;
    let hasAll = true;
    for (const key of secondary) {
        const substituted = expandMacros ? expandMacros(String(key || '')) : String(key || '');
        const hit = Boolean(substituted && matchKey(textToScan, substituted, entry, defaults));
        if (hit) hasAny = true;
        else hasAll = false;
        if (logic === WORLD_INFO_LOGIC.AND_ANY && hit) return true;
        if (logic === WORLD_INFO_LOGIC.NOT_ALL && !hit) return true;
    }
    if (logic === WORLD_INFO_LOGIC.NOT_ANY) return !hasAny;
    if (logic === WORLD_INFO_LOGIC.AND_ALL) return hasAll;
    return false;
}

function entryKey(entry) {
    return `${entry.world}.${entry.uid}`;
}

function normalizeTimedWorldInfo(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const cleanBucket = bucket => {
        const out = {};
        if (!bucket || typeof bucket !== 'object') return out;
        for (const [key, value] of Object.entries(bucket)) {
            if (!value || typeof value !== 'object') continue;
            out[key] = { ...value };
        }
        return out;
    };
    return {
        sticky: cleanBucket(source.sticky),
        cooldown: cleanBucket(source.cooldown),
    };
}

function findTimedEntry(entries, key, value) {
    if (value?.hash != null) {
        const byHash = entries.find(entry => String(entry.hash) === String(value.hash));
        if (byHash) return byHash;
    }
    return entries.find(entry => entryKey(entry) === key) || null;
}

function createTimedEffectsState(entries, chatLength, rawTimedWorldInfo, dryRun) {
    const state = normalizeTimedWorldInfo(rawTimedWorldInfo);
    const activeSticky = new Set();
    const activeCooldown = new Set();
    const activeDelay = new Set();

    const processType = (type, activeSet, onEnded) => {
        for (const [key, value] of Object.entries(state[type])) {
            const entry = findTimedEntry(entries, key, value);
            if (chatLength <= Number(value.start) && !value.protected) {
                delete state[type][key];
                continue;
            }
            if (!entry) {
                if (chatLength >= Number(value.end)) {
                    delete state[type][key];
                }
                continue;
            }
            const duration = Number(entry[type]);
            if (!(duration > 0)) {
                delete state[type][key];
                continue;
            }
            if (chatLength >= Number(value.end)) {
                delete state[type][key];
                if (typeof onEnded === 'function') onEnded(entry, key);
                continue;
            }
            activeSet.add(entryKey(entry));
        }
    };

    if (!dryRun) {
        processType('sticky', activeSticky, (entry, key) => {
            const cooldownDuration = Number(entry.cooldown);
            if (!(cooldownDuration > 0)) return;
            state.cooldown[key] = {
                hash: entry.hash,
                start: chatLength,
                end: chatLength + cooldownDuration,
                protected: true,
            };
            activeCooldown.add(entryKey(entry));
        });
        processType('cooldown', activeCooldown, null);
    }

    for (const entry of entries) {
        const delay = Number(entry.delay);
        if (delay > 0 && chatLength < delay) {
            activeDelay.add(entryKey(entry));
        }
    }

    return { state, activeSticky, activeCooldown, activeDelay };
}

function recordTimedEffects(timedState, activatedEntries, chatLength, dryRun) {
    if (dryRun) return;
    for (const entry of activatedEntries) {
        const key = entryKey(entry);
        for (const type of ['sticky', 'cooldown']) {
            const duration = Number(entry[type]);
            if (duration > 0 && !timedState.state[type][key]) {
                timedState.state[type][key] = {
                    hash: entry.hash,
                    start: chatLength,
                    end: chatLength + duration,
                    protected: false,
                };
            }
        }
    }
}

function filterByInclusionGroups(
    candidates,
    activatedEntries,
    scanLines,
    recurseBuffer,
    globalScanData,
    defaults,
    useGroupScoring,
    expandMacros,
    scanState,
    currentScanDepth,
    timedState,
    random,
) {
    const groups = new Map();
    for (const entry of candidates) {
        const rawGroup = String(entry.group || '').trim();
        if (!rawGroup) continue;
        const names = rawGroup.split(',').map(item => item.trim()).filter(Boolean);
        for (const name of names) {
            if (!groups.has(name)) groups.set(name, []);
            groups.get(name).push(entry);
        }
    }
    const excluded = new Set();
    for (const [groupName, members] of groups.entries()) {
        const stickyMembers = members.filter(member => timedState.activeSticky.has(entryKey(member)));
        if (stickyMembers.length > 0) {
            for (const member of members) {
                if (!stickyMembers.includes(member)) excluded.add(member);
            }
        }
        for (const member of members) {
            const key = entryKey(member);
            if (timedState.activeCooldown.has(key) || timedState.activeDelay.has(key)) {
                excluded.add(member);
            }
        }
        if (stickyMembers.length > 0) continue;

        if ([...activatedEntries.values()].some(active => String(active.group || '').split(',').map(s => s.trim()).includes(groupName))) {
            for (const member of members) excluded.add(member);
            continue;
        }
        const activeMembers = members.filter(member => !excluded.has(member));
        if (activeMembers.length <= 1) continue;
        const overrides = activeMembers.filter(member => member.groupOverride);
        let winner;
        if (overrides.length > 0) {
            winner = overrides.sort(compareEntriesByOrder)[0];
        } else if (useGroupScoring) {
            let bestScore = -1;
            let best = [];
            for (const member of activeMembers) {
                const buffer = buildBufferText(scanLines, recurseBuffer, member, globalScanData, defaults, scanState, currentScanDepth);
                const score = scoreEntry(member, buffer, defaults, expandMacros);
                if (score > bestScore) {
                    bestScore = score;
                    best = [member];
                } else if (score === bestScore) {
                    best.push(member);
                }
            }
            winner = best.length === 1 ? best[0] : pickWeighted(best, random);
        } else {
            winner = pickWeighted(activeMembers, random);
        }
        for (const member of activeMembers) {
            if (member !== winner) excluded.add(member);
        }
    }
    return candidates.filter(entry => !excluded.has(entry));
}

function pickWeighted(entries, random) {
    const total = entries.reduce((sum, entry) => sum + Math.max(0, Number(entry.groupWeight ?? 100)), 0);
    if (total <= 0) return entries[0];
    let roll = random() * total;
    for (const entry of entries) {
        roll -= Math.max(0, Number(entry.groupWeight ?? 100));
        if (roll <= 0) return entry;
    }
    return entries.at(-1);
}

function isRoleString(value) {
    const num = Number(value);
    return WORLD_INFO_ROLE[num] || 'system';
}

function hasAnyOutput(result) {
    return Boolean(
        result.worldInfoBefore
        || result.worldInfoAfter
        || result.worldInfoDepth.length
        || result.worldInfoExamples.length
        || result.worldInfoAN.before.length
        || result.worldInfoAN.after.length
        || Object.keys(result.worldInfoOutlets).length,
    );
}

/**
 * Pure, DOM-free evaluator for native SillyTavern World Info books.
 * Evaluates chat, persona, character, and global unscoped books into
 * prompt-ready `worldInfoBefore`, `worldInfoAfter`, `worldInfoDepth`, etc.
 */
export function evaluateNativeWorldInfo({
    books = [],
    messages = [],
    settings = {},
    globalScanData = {},
    timedWorldInfo = null,
    dryRun = false,
    mode = 'normal',
    maxContext = DEFAULT_MAX_CONTEXT,
    expandMacros = value => value,
    regexScripts = [],
    random = Math.random,
} = {}) {
    const empty = {
        worldInfoBefore: '',
        worldInfoAfter: '',
        worldInfoDepth: [],
        worldInfoExamples: [],
        worldInfoAN: { before: [], after: [] },
        worldInfoOutlets: {},
        activated: [],
    };
    if (!Array.isArray(books) || !books.length) return empty;

    const defaults = {
        scanDepth: settings.world_info_depth ?? DEFAULT_SCAN_DEPTH,
        minActivations: Math.max(0, Math.trunc(Number(settings.world_info_min_activations) || 0)),
        minActivationsDepthMax: Math.max(0, Math.trunc(Number(settings.world_info_min_activations_depth_max) || 0)),
        caseSensitive: Boolean(settings.world_info_case_sensitive),
        matchWholeWords: Boolean(settings.world_info_match_whole_words),
        includeNames: settings.world_info_include_names !== false,
        recursive: Boolean(settings.world_info_recursive),
        useGroupScoring: Boolean(settings.world_info_use_group_scoring),
        maxRecursionSteps: Math.max(0, Math.trunc(Number(settings.world_info_max_recursion_steps) || 0)),
        characterStrategy: Number(settings.world_info_character_strategy ?? WORLD_INFO_INSERTION_STRATEGY.character_first),
    };

    const budgetPercent = Number(settings.world_info_budget ?? DEFAULT_BUDGET_PERCENT);
    const budgetCap = Number(settings.world_info_budget_cap ?? 0);
    const safeMaxContext = Math.max(256, Number(maxContext) || DEFAULT_MAX_CONTEXT);
    let budget = Math.round((safeMaxContext * Math.max(0, budgetPercent)) / 100);
    if (budgetPercent === 100) budget = safeMaxContext;
    if (budgetCap > 0 && budget > budgetCap) budget = budgetCap;

    const tagEntries = source => books
        .filter(book => book.source === source)
        .flatMap(book => (book.entries || []).map(entry => ({ ...entry, world: book.name })));

    const chatLore = tagEntries('chat').sort(compareEntriesByOrder);
    const personaLore = tagEntries('persona').sort(compareEntriesByOrder);
    const charLore = tagEntries('character');
    const globalLore = tagEntries('global');

    let combined;
    if (defaults.characterStrategy === WORLD_INFO_INSERTION_STRATEGY.evenly) {
        combined = [...globalLore, ...charLore].sort(compareEntriesByOrder);
    } else if (defaults.characterStrategy === WORLD_INFO_INSERTION_STRATEGY.global_first) {
        combined = [...globalLore.sort(compareEntriesByOrder), ...charLore.sort(compareEntriesByOrder)];
    } else {
        combined = [...charLore.sort(compareEntriesByOrder), ...globalLore.sort(compareEntriesByOrder)];
    }

    const sortedEntries = [...chatLore, ...personaLore, ...combined]
        .map(entry => {
            const [decorators, content] = parseDecorators(entry.content || '');
            return { ...entry, decorators, content };
        })
        .map(entry => ({
            ...entry,
            hash: entry.hash ?? getStringHash(JSON.stringify(entry)),
        }));
    if (!sortedEntries.length) return empty;

    const trigger = normalizeTrigger(mode);
    const scanLines = buildScanLines(messages, defaults.includeNames);
    const timedState = createTimedEffectsState(sortedEntries, scanLines.length, timedWorldInfo, Boolean(dryRun));
    const activatedEntries = new Map();
    const failedProbability = new Set();
    const recurseBuffer = [];
    const delayLevels = [...new Set(sortedEntries
        .filter(entry => entry.delayUntilRecursion)
        .map(entry => (entry.delayUntilRecursion === true ? 1 : Number(entry.delayUntilRecursion))))]
        .filter(level => Number.isFinite(level) && level > 0)
        .sort((a, b) => a - b);
    let currentDelayLevel = delayLevels.shift() ?? 0;

    let usedTokens = 0;
    let skew = 0;
    const baseScanDepth = Math.max(0, Math.min(MAX_SCAN_DEPTH, Number.isFinite(Number(defaults.scanDepth)) ? Math.floor(Number(defaults.scanDepth)) : DEFAULT_SCAN_DEPTH));
    let scanState = SCAN_STATE.INITIAL;
    let count = 0;

    while (scanState) {
        if (defaults.recursive && defaults.maxRecursionSteps > 0 && defaults.maxRecursionSteps <= count) {
            break;
        }
        count++;
        const currentScanDepth = baseScanDepth + skew;
        const activatedNow = [];
        for (const entry of sortedEntries) {
            const key = entryKey(entry);
            if (activatedEntries.has(key) || failedProbability.has(key)) continue;
            if (entry.disable === true) continue;
            if (Array.isArray(entry.triggers) && entry.triggers.length > 0 && !entry.triggers.includes(trigger)) continue;
            if (entry.characterFilter?.names?.length > 0 && globalScanData.characterFileName) {
                const included = entry.characterFilter.names.includes(globalScanData.characterFileName);
                if (entry.characterFilter.isExclude ? included : !included) continue;
            }
            if (entry.characterFilter?.tags?.length > 0 && Array.isArray(globalScanData.characterTags)) {
                const filterTags = new Set(entry.characterFilter.tags.map(String));
                const includesTag = globalScanData.characterTags.some(tag => filterTags.has(String(tag)));
                if (entry.characterFilter.isExclude ? includesTag : !includesTag) continue;
            }

            const isSticky = timedState.activeSticky.has(key);
            const isCooldown = timedState.activeCooldown.has(key);
            const isDelay = timedState.activeDelay.has(key);
            if (isDelay) continue;
            if (isCooldown && !isSticky) continue;
            if (scanState !== SCAN_STATE.RECURSION && entry.delayUntilRecursion && !isSticky) continue;
            if (scanState === SCAN_STATE.RECURSION && entry.delayUntilRecursion && (entry.delayUntilRecursion === true ? 1 : Number(entry.delayUntilRecursion)) > currentDelayLevel && !isSticky) continue;
            if (scanState === SCAN_STATE.RECURSION && defaults.recursive && entry.excludeRecursion && !isSticky) continue;

            if (entry.decorators.includes('@@activate')) {
                activatedNow.push(entry);
                continue;
            }
            if (entry.decorators.includes('@@dont_activate')) continue;

            if (entry.constant === true || isSticky) {
                activatedNow.push(entry);
                continue;
            }
            if (!Array.isArray(entry.key) || !entry.key.length) continue;

            const textToScan = buildBufferText(scanLines, recurseBuffer, entry, globalScanData, defaults, scanState, currentScanDepth);
            const primaryHit = entry.key.some(item => {
                const substituted = expandMacros ? expandMacros(String(item || '')) : String(item || '');
                return Boolean(substituted && matchKey(textToScan, substituted, entry, defaults));
            });
            if (!primaryHit) continue;

            const hasSecondary = Boolean(entry.selective && Array.isArray(entry.keysecondary) && entry.keysecondary.length);
            if (!hasSecondary || matchSecondary(entry, textToScan, defaults, expandMacros)) {
                activatedNow.push(entry);
            }
        }

        const filtered = filterByInclusionGroups(
            activatedNow,
            activatedEntries,
            scanLines,
            recurseBuffer,
            globalScanData,
            defaults,
            defaults.useGroupScoring,
            expandMacros,
            scanState,
            currentScanDepth,
            timedState,
            random,
        );

        const newlyActivatedForRecursion = [];
        for (const entry of filtered) {
            if (entry.useProbability && Number.isFinite(Number(entry.probability))) {
                const chance = Math.max(0, Math.min(100, Number(entry.probability)));
                if (chance < 100 && random() * 100 >= chance) {
                    failedProbability.add(entryKey(entry));
                    continue;
                }
            }
            const expanded = expandMacros ? expandMacros(entry.content || '') : String(entry.content || '');
            const tokens = estimateTokens(expanded);
            if (budget > 0 && !entry.ignoreBudget && usedTokens + tokens > budget) {
                continue;
            }
            if (!entry.ignoreBudget) usedTokens += tokens;
            activatedEntries.set(entryKey(entry), { ...entry, content: expanded });
            if (!entry.preventRecursion && expanded) {
                newlyActivatedForRecursion.push(expanded);
            }
        }

        const budgetFull = budget > 0 && usedTokens >= budget;
        let nextScanState = SCAN_STATE.NONE;
        if (defaults.recursive && !budgetFull && newlyActivatedForRecursion.length > 0) {
            nextScanState = SCAN_STATE.RECURSION;
        }
        if (defaults.recursive && !budgetFull && scanState === SCAN_STATE.MIN_ACTIVATIONS && recurseBuffer.length > 0) {
            nextScanState = SCAN_STATE.RECURSION;
        }
        const minActivationsNotSatisfied = defaults.minActivations > 0 && activatedEntries.size < defaults.minActivations;
        if (!nextScanState && !budgetFull && minActivationsNotSatisfied) {
            const overMax = (defaults.minActivationsDepthMax > 0 && currentScanDepth >= defaults.minActivationsDepthMax)
                || currentScanDepth >= scanLines.length;
            if (!overMax) {
                nextScanState = SCAN_STATE.MIN_ACTIVATIONS;
                skew++;
            }
        }
        if (nextScanState === SCAN_STATE.NONE && defaults.recursive && delayLevels.length) {
            nextScanState = SCAN_STATE.RECURSION;
            currentDelayLevel = delayLevels.shift();
        }
        scanState = nextScanState;
        if (scanState && newlyActivatedForRecursion.length > 0) {
            recurseBuffer.push(...newlyActivatedForRecursion);
        }
    }

    recordTimedEffects(timedState, activatedEntries.values(), scanLines.length, Boolean(dryRun));

    const before = [];
    const after = [];
    const depthEntries = [];
    const examples = [];
    const anBefore = [];
    const anAfter = [];
    const outlets = {};
    const activated = [];

    const ordered = [...activatedEntries.values()].sort(compareEntriesByOrder);
    for (const entry of ordered) {
        const position = Number(entry.position ?? WORLD_INFO_POSITION.before);
        const depth = position === WORLD_INFO_POSITION.atDepth
            ? Math.max(0, Math.trunc(Number(entry.depth ?? DEFAULT_INJECTION_DEPTH)))
            : null;
        const content = regexScripts.length
            ? applyPromptRegexScripts(entry.content, regexScripts, {
                placement: REGEX_PLACEMENT.WORLD_INFO,
                depth: depth ?? undefined,
                expandMacros,
            })
            : entry.content;
        if (!content || !content.trim()) continue;
        const automationId = String(entry.automationId ?? entry.extensions?.automation_id ?? '').trim();
        activated.push({
            book: entry.world,
            uid: entry.uid,
            comment: String(entry.comment || ''),
            position,
            ...(automationId ? { automationId } : {}),
        });

        switch (position) {
            case WORLD_INFO_POSITION.before:
                before.unshift(content);
                break;
            case WORLD_INFO_POSITION.after:
                after.unshift(content);
                break;
            case WORLD_INFO_POSITION.EMTop:
                examples.unshift({ position: 'before', content });
                break;
            case WORLD_INFO_POSITION.EMBottom:
                examples.unshift({ position: 'after', content });
                break;
            case WORLD_INFO_POSITION.ANTop:
                anBefore.unshift(content);
                break;
            case WORLD_INFO_POSITION.ANBottom:
                anAfter.unshift(content);
                break;
            case WORLD_INFO_POSITION.atDepth: {
                const role = isRoleString(entry.role);
                const existing = depthEntries.find(item => item.depth === depth && item.role === role);
                if (existing) existing.entries.unshift(content);
                else depthEntries.push({ depth, role, order: Number(entry.order ?? DEFAULT_ORDER), entries: [content] });
                break;
            }
            case WORLD_INFO_POSITION.outlet: {
                const name = String(entry.outletName || '').trim();
                if (!name) break;
                if (!outlets[name]) outlets[name] = [];
                outlets[name].push(content);
                break;
            }
            default:
                break;
        }
    }

    const result = {
        worldInfoBefore: before.join('\n'),
        worldInfoAfter: after.join('\n'),
        worldInfoDepth: depthEntries.map(item => ({
            depth: item.depth,
            role: item.role,
            order: item.order,
            content: item.entries.join('\n'),
        })),
        worldInfoExamples: examples,
        worldInfoAN: { before: anBefore, after: anAfter },
        worldInfoOutlets: outlets,
        activated,
        timedWorldInfo: timedState.state,
    };
    return hasAnyOutput(result) ? result : { ...empty, timedWorldInfo: timedState.state };
}
