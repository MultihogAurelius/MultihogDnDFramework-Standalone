import fs from 'node:fs';
import path from 'node:path';

import { spatialScene } from './spatial-context.js';
import { MultihogStateError } from './errors.js';
import { read as readCharacterCard } from '../character-card-parser.js';
import { buildManagedMainPrompt, resolvePromptSettings } from '../../public/scripts/multihog/managed-main.js';
import { expandPromptMacros, mergeSnapshotSettings } from '../../public/scripts/multihog/prompt-snapshot.js';
import { resolveCampaignPlayer } from '../../public/scripts/extensions/multihog/src/state/player-identity.js';
import { getSillyTavernPromptOrder, LEGACY_PROMPTS, LEGACY_PROMPT_IDS, LEGACY_PROMPT_PRESET_DEFAULTS } from '../../public/scripts/multihog/sillytavern-legacy-prompts.js';
import { isPromptRegexScript, isWorldInfoRegexScript } from '../../public/scripts/multihog/prompt-regex.js';
import { evaluateNativeWorldInfo } from '../../public/scripts/multihog/native-world-info.js';

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(value) {
    return String(value || '').trim();
}

function promptById(prompts, identifier) {
    return (Array.isArray(prompts) ? prompts : []).find(item => item?.identifier === identifier) || null;
}

function metadataFromChat(chat) {
    if (chat?.metadata && typeof chat.metadata === 'object') return asObject(chat.metadata);
    if (typeof chat?.metadata_json === 'string') {
        try { return asObject(JSON.parse(chat.metadata_json)); } catch { return {}; }
    }
    return {};
}

const BUILTIN_PROMPT_IDS = new Set([
    'main',
    'jailbreak',
    'chatHistory',
    'worldInfoBefore',
    'worldInfoAfter',
    ...LEGACY_PROMPT_IDS,
]);

function mapPromptEntry(entry, prompt) {
    return {
        identifier: entry.identifier,
        enabled: entry.enabled === true,
        role: prompt.role,
        content: typeof prompt.content === 'string' ? prompt.content : '',
        depth: prompt.injection_position === 1 ? Number(prompt.injection_depth ?? 4) : null,
        priority: Number(prompt.injection_order ?? 100),
        triggers: Array.isArray(prompt.injection_trigger) ? prompt.injection_trigger.filter(value => typeof value === 'string') : [],
    };
}

function loadPromptManager(settings) {
    const openai = asObject(settings.oai_settings);
    const prompts = openai.prompts || settings.prompts || [];
    const order = getSillyTavernPromptOrder(openai.prompt_order);
    const promptOrder = order.filter(entry => typeof entry.identifier === 'string').map(entry => entry.identifier);
    const legacyPrompts = order.filter(entry => LEGACY_PROMPT_IDS.has(entry.identifier)).map(entry => {
        const prompt = promptById(prompts, entry.identifier)
            || LEGACY_PROMPTS.find(item => item.identifier === entry.identifier);
        return mapPromptEntry(entry, prompt);
    });
    const customPrompts = order
        .filter(entry => typeof entry.identifier === 'string' && !BUILTIN_PROMPT_IDS.has(entry.identifier))
        .map(entry => {
            const prompt = promptById(prompts, entry.identifier);
            if (!prompt || prompt.marker) return null;
            return {
                ...mapPromptEntry(entry, prompt),
                ...(typeof prompt.name === 'string' && prompt.name.trim() ? { label: prompt.name.trim() } : {}),
            };
        })
        .filter(Boolean);
    const worldInfoSlots = {};
    for (const id of ['worldInfoBefore', 'worldInfoAfter']) {
        const entry = order.find(item => item.identifier === id);
        if (entry) worldInfoSlots[id] = entry.enabled !== false;
    }
    return {
        main: text(promptById(prompts, 'main')?.content || openai.main_prompt),
        jailbreak: text(promptById(prompts, 'jailbreak')?.content || openai.jailbreak_prompt),
        nsfw: text(promptById(prompts, 'nsfw')?.content),
        ...(Object.keys(worldInfoSlots).length ? { worldInfoSlots } : {}),
        ...(legacyPrompts.length || customPrompts.length || Object.keys(worldInfoSlots).length ? { promptOrder } : {}),
        ...(legacyPrompts.length ? {
            legacyPrompts,
            legacyFormats: Object.fromEntries(Object.entries(LEGACY_PROMPT_PRESET_DEFAULTS).map(([key, fallback]) =>
                [key, typeof openai[key] === 'string' ? openai[key] : fallback])),
        } : {}),
        ...(customPrompts.length ? { customPrompts } : {}),
    };
}

function loadPersona(settings, chatMetadata) {
    const power = asObject(settings.power_user);
    const metadata = asObject(chatMetadata);
    const avatar = text(metadata.persona || settings.user_avatar || power.default_persona);
    const named = asObject(power.personas)[avatar];
    const description = asObject(power.persona_descriptions)[avatar];
    const position = description?.position ?? power.persona_description_position;
    return {
        name: text(metadata.persona_name || (typeof named === 'string' ? named : named?.name)
            || power.persona_name || settings.name1),
        avatar,
        description: text(description?.description ?? named?.description ?? power.persona_description),
        ...(position != null ? { position: Number(position) } : {}),
    };
}

function characterFileCandidates(userRoot, ownerKey) {
    const key = text(ownerKey);
    if (!key) return [];
    const characters = path.join(userRoot, 'characters');
    const names = [key, key.endsWith('.png') ? key : `${key}.png`];
    return [...new Set(names)].map(name => path.join(characters, name));
}

function loadCharacterRecord(userRoot, ownerKind, ownerKey) {
    if (String(ownerKind || '') !== 'character') return null;
    for (const filePath of characterFileCandidates(userRoot, ownerKey)) {
        if (!fs.existsSync(filePath)) continue;
        try {
            const card = JSON.parse(readCharacterCard(fs.readFileSync(filePath)));
            const data = asObject(card.data || card);
            const fileName = path.basename(filePath);
            return {
                character: {
                    name: text(data.name || card.name),
                    description: text(data.description || card.description),
                    personality: text(data.personality || card.personality),
                    scenario: text(data.scenario || card.scenario),
                    ...(text(data.mes_example || card.mes_example) ? { messageExamples: text(data.mes_example || card.mes_example) } : {}),
                    systemPrompt: text(data.system_prompt),
                    postHistory: text(data.post_history_instructions),
                },
                world: text(data.extensions?.world),
                depthPrompt: text(data.extensions?.depth_prompt?.prompt),
                creatorNotes: text(data.creator_notes || card.creator_notes),
                fileName,
                fileStem: fileName.replace(/\.png$/i, ''),
            };
        } catch {
            continue;
        }
    }
    return null;
}

export function loadCharacter(userRoot, ownerKind, ownerKey) {
    return loadCharacterRecord(userRoot, ownerKind, ownerKey)?.character || null;
}

export function resolveNarratorName({ profile, promptSnapshot }) {
    const config = asObject(profile?.config);
    return String(promptSnapshot?.narratorName || promptSnapshot?.groupSpeaker?.character?.name
        || promptSnapshot?.groupVariantName || promptSnapshot?.character?.name
        || config.characterName || config.name || 'Narrator');
}

export function captureGroupSpeaker(userRoot, chat, avatar) {
    const safeName = value => typeof value === 'string' && value.length > 0 && value.length <= 255
        && !/[\\/:]/.test(value) && value !== '.' && value !== '..';
    let group;
    if (chat.owner_kind === 'group' && safeName(chat.owner_key) && safeName(avatar) && avatar.endsWith('.png')) {
        try {
            group = JSON.parse(fs.readFileSync(path.join(userRoot, 'groups', chat.owner_key + '.json'), 'utf8'));
        } catch {
            // A missing or unreadable group cannot authorize a speaker.
        }
    }
    const character = Array.isArray(group?.members) && group.members.includes(avatar)
        ? loadCharacter(userRoot, 'character', avatar) : null;
    if (!character?.name) throw new MultihogStateError('The requested group speaker is unavailable.', 'INVALID_GROUP_SPEAKER', 409);
    return { avatar, character };
}

function loadPresetRegexScripts(userRoot, settings) {
    if (!userRoot) return [];
    const openai = asObject(settings.oai_settings);
    const presetName = text(openai.preset_settings_openai);
    if (!presetName || /[\\/]/.test(presetName) || presetName === '.' || presetName === '..') return [];
    const allowed = settings.extension_settings?.preset_allowed_regex?.openai;
    if (!Array.isArray(allowed) || !allowed.includes(presetName)) return [];
    try {
        const dir = path.resolve(userRoot, 'OpenAI Settings');
        const filePath = path.resolve(dir, `${presetName}.json`);
        if (!filePath.startsWith(dir + path.sep) || !fs.existsSync(filePath)) return [];
        const preset = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const scripts = preset?.extensions?.regex_scripts;
        return Array.isArray(scripts) ? scripts : [];
    } catch {
        return [];
    }
}

function loadScopedRegexScripts(userRoot, settings, ownerKind, ownerKey) {
    if (!userRoot || String(ownerKind || '') !== 'character') return [];
    const key = text(ownerKey);
    if (!key) return [];
    const allowed = settings.extension_settings?.character_allowed_regex;
    if (!Array.isArray(allowed)) return [];
    const candidates = [key, key.endsWith('.png') ? key : `${key}.png`];
    if (!candidates.some(name => allowed.includes(name))) return [];
    for (const filePath of characterFileCandidates(userRoot, key)) {
        if (!fs.existsSync(filePath)) continue;
        try {
            const card = JSON.parse(readCharacterCard(fs.readFileSync(filePath)));
            const scripts = card?.data?.extensions?.regex_scripts;
            return Array.isArray(scripts) ? scripts : [];
        } catch {
            continue;
        }
    }
    return [];
}

function loadAllRegexScripts(userRoot, settings, ownerKind, ownerKey) {
    const ext = asObject(settings.extension_settings);
    if (Array.isArray(ext.disabledExtensions) && ext.disabledExtensions.includes('regex')) return [];
    const globalScripts = Array.isArray(ext.regex) ? ext.regex : [];
    const scopedScripts = loadScopedRegexScripts(userRoot, settings, ownerKind, ownerKey);
    const presetScripts = loadPresetRegexScripts(userRoot, settings);
    // Match SillyTavern SCRIPT_TYPES priority order: GLOBAL (0), SCOPED (1), PRESET (2).
    return [...globalScripts, ...scopedScripts, ...presetScripts];
}

function readUnscopedLorebookEntries(database, name) {
    const trimmed = text(name);
    if (!trimmed) return [];
    const book = database.prepare(`SELECT id, name FROM lorebooks
        WHERE name = ? COLLATE NOCASE
        AND NOT EXISTS (SELECT 1 FROM scope_books WHERE lorebook_id = lorebooks.id)`).get(trimmed);
    if (!book) return [];
    const rows = database.prepare('SELECT id, uid, label, content, extra_json FROM entries WHERE lorebook_id = ? ORDER BY uid').all(book.id);
    const keywordStatement = database.prepare('SELECT kind, ordinal, value FROM entry_keywords WHERE entry_id = ? ORDER BY kind, ordinal');
    return rows.map(row => {
        const keywords = keywordStatement.all(row.id);
        let extra = {};
        try { extra = JSON.parse(row.extra_json || '{}') || {}; } catch { extra = {}; }
        return {
            ...extra,
            uid: Number(row.uid),
            comment: row.label,
            content: String(row.content || ''),
            key: keywords.filter(item => Number(item.kind) === 0).map(item => item.value),
            keysecondary: keywords.filter(item => Number(item.kind) === 1).map(item => item.value),
        };
    });
}

function hasLorebookTables(database) {
    return Boolean(database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'lorebooks\'').get()
        && database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'entries\'').get()
        && database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'entry_keywords\'').get()
        && database.prepare('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = \'scope_books\'').get());
}

function resolveNativeWorldInfoBooks(database, settings, metadata, characterRecord) {
    if (!hasLorebookTables(database)) return [];
    const wiSettings = Object.keys(asObject(settings.world_info_settings)).length
        ? asObject(settings.world_info_settings)
        : settings;
    const wi = asObject(wiSettings.world_info ?? settings.world_info);
    const globalNames = Array.isArray(wi.globalSelect) ? wi.globalSelect.map(text).filter(Boolean) : [];
    const chatName = text(metadata?.world_info);
    const personaName = text(settings.power_user?.persona_description_lorebook);
    const charNames = [];
    if (characterRecord?.world) charNames.push(characterRecord.world);
    const charLoreList = Array.isArray(wi.charLore) ? wi.charLore : [];
    if (characterRecord?.fileStem || characterRecord?.fileName) {
        const extra = charLoreList.find(item => item?.name === characterRecord.fileStem || item?.name === characterRecord.fileName);
        if (Array.isArray(extra?.extraBooks)) {
            charNames.push(...extra.extraBooks.map(text).filter(Boolean));
        }
    }

    // Match SillyTavern deduplication precedence: global > chat > persona > character.
    const seen = new Set();
    const books = [];
    const add = (source, name) => {
        const lower = name.toLowerCase();
        if (!name || seen.has(lower)) return;
        seen.add(lower);
        const entries = readUnscopedLorebookEntries(database, name);
        if (entries.length) books.push({ source, name, entries });
    };
    for (const name of globalNames) add('global', name);
    if (chatName) add('chat', chatName);
    if (personaName) add('persona', personaName);
    for (const name of charNames) add('character', name);
    return books;
}

const SUMMARYCEPTION_MODULE_NAME = 'summaryception';
const SUMMARYCEPTION_DEFAULT_TEMPLATE = '\n\n<auto_injected_historical_context>\n[system guidance: this is a historical summary of messages that occurred prior to the oldest assistant message currently in context for this chat]\n{{summary}}\n</auto_injected_historical_context>\n\n';
const SUMMARYCEPTION_DEFAULT_DEPTH = 12;
const SUMMARYCEPTION_MAX_DEPTH = 100;
const SUMMARYCEPTION_TOP_DEPTH = 10_000;

function summaryceptionSpanStart(snippet) {
    const span = Array.isArray(snippet?.span)
        ? snippet.span
        : (Array.isArray(snippet?.turnRange) ? snippet.turnRange : null);
    return Number.isInteger(span?.[0]) ? span[0] : null;
}

function loadSummaryceptionPrompt(settings, chatMetadata) {
    const ext = asObject(settings?.extension_settings);
    if (Array.isArray(ext.disabledExtensions) && ext.disabledExtensions.includes(SUMMARYCEPTION_MODULE_NAME)) {
        return null;
    }
    const config = asObject(ext[SUMMARYCEPTION_MODULE_NAME]);
    if (config.enabled === false) return null;
    const store = asObject(asObject(chatMetadata)[SUMMARYCEPTION_MODULE_NAME]);
    const layers = Array.isArray(store.layers) ? store.layers : [];
    if (!layers.length || layers.every(layer => !Array.isArray(layer) || layer.length === 0)) {
        return null;
    }
    const list = [];
    for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i];
        if (!Array.isArray(layer)) continue;
        for (const snippet of layer) {
            if (snippet) list.push(snippet);
        }
    }
    let carry = -Infinity;
    const keyed = list.map((snippet, index) => {
        const start = summaryceptionSpanStart(snippet);
        if (start !== null) carry = start;
        return { snippet, key: carry, index };
    });
    keyed.sort((a, b) => (a.key - b.key) || (a.index - b.index));
    const snippets = keyed.map(item => item.snippet?.text).filter(value => typeof value === 'string' && value.length > 0);
    if (!snippets.length) return null;
    const template = typeof config.injectionTemplate === 'string' && config.injectionTemplate
        ? config.injectionTemplate
        : SUMMARYCEPTION_DEFAULT_TEMPLATE;
    const summaryText = snippets.map((value, i) => `  ${i + 1}. ${value}`).join('\n');
    const content = text(template.replace('{{summary}}', () => summaryText));
    if (!content) return null;
    const rawPosition = config.injectionPosition || 'in_chat';
    const rawDepth = parseInt(config.injectionDepth, 10);
    let position = 'inChat';
    let depth = Number.isFinite(rawDepth)
        ? Math.min(Math.max(rawDepth, 0), SUMMARYCEPTION_MAX_DEPTH)
        : SUMMARYCEPTION_DEFAULT_DEPTH;
    if (rawPosition === 'before_main') {
        position = 'beforeMain';
        depth = null;
    } else if (rawPosition === 'after_main') {
        position = 'beforeHistory';
        depth = null;
    } else if (rawPosition === 'chat_top') {
        position = 'inChat';
        depth = SUMMARYCEPTION_TOP_DEPTH;
    }
    const role = ['system', 'user', 'assistant'].includes(config.injectionRole)
        ? config.injectionRole
        : 'user';
    return {
        content,
        position,
        depth,
        role,
        ...(config.disableGhosting === true ? { stripGhosted: true } : {}),
    };
}

function loadAuthorsNote(settings, chatMetadata, messages) {
    const ext = asObject(settings?.extension_settings);
    const defaults = asObject(ext.note);
    const metadata = asObject(chatMetadata);
    const content = text(metadata.note_prompt ?? defaults.default);
    if (!content) return null;
    const rawInterval = metadata.note_interval ?? defaults.defaultInterval ?? 1;
    const interval = Number.isFinite(Number(rawInterval)) ? Math.max(0, Math.trunc(Number(rawInterval))) : 1;
    if (interval === 0) return null;
    if (interval > 1) {
        const userCount = (Array.isArray(messages) ? messages : []).filter(item => {
            const payload = asObject(item?.payload || item);
            return payload.is_user && !payload.is_system;
        }).length;
        if (userCount % interval !== 0) return null;
    }
    const rawPosition = Number(metadata.note_position ?? defaults.defaultPosition ?? 1);
    let position = 'inChat';
    if (rawPosition === 0) position = 'beforeHistory';
    else if (rawPosition === 2) position = 'beforeMain';
    const rawDepth = metadata.note_depth ?? defaults.defaultDepth ?? 4;
    const depth = position === 'inChat'
        ? (Number.isFinite(Number(rawDepth)) ? Math.max(0, Math.trunc(Number(rawDepth))) : 4)
        : null;
    const rawRole = Number(metadata.note_role ?? defaults.defaultRole ?? 0);
    const role = rawRole === 1 ? 'user' : (rawRole === 2 ? 'assistant' : 'system');
    return { content, position, depth, role };
}

function parseStoppingStrings(raw, macroEnabled, macroContext) {
    if (!raw || typeof raw !== 'string') return [];
    let list;
    try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) list = parsed;
    } catch {
        return [];
    }
    if (!Array.isArray(list)) return [];
    return list
        .filter(item => typeof item === 'string' && item.length > 0)
        .map(item => (macroEnabled ? expandPromptMacros(item, macroContext) : item))
        .filter(item => item.length > 0);
}

function loadReplyFormatting(settings, macroContext) {
    const power = asObject(settings?.power_user);
    const collapseNewlines = Boolean(power.collapse_newlines);
    const trimSentences = Boolean(power.trim_sentences);
    const startReplyWith = typeof power.user_prompt_bias === 'string' && power.user_prompt_bias.trim()
        ? power.user_prompt_bias
        : '';
    const stoppingStrings = parseStoppingStrings(
        power.custom_stopping_strings,
        power.custom_stopping_strings_macro !== false,
        macroContext,
    );
    if (!collapseNewlines && !trimSentences && !startReplyWith && !stoppingStrings.length) return null;
    return {
        collapseNewlines,
        trimSentences,
        ...(startReplyWith ? { startReplyWith } : {}),
        ...(stoppingStrings.length ? { stoppingStrings } : {}),
    };
}

/** Character, player identity, Prompt Manager text, and evaluated native World Info. Never copies secret values. */
function isDirectModeActive(database, chatId) {
    if (!database || !chatId) return false;
    try {
        const row = database.prepare('SELECT status FROM multihog_spectator_sessions WHERE chat_id = ?').get(chatId);
        return Boolean(row && row.status && row.status !== 'inactive');
    } catch {
        return false;
    }
}

export function loadPromptSources({ userRoot, chat, database, components = {}, messages = [], spatial, scopeId, mode = 'normal', dryRun = false, spatialOccupancy = undefined }) {
    if (!database) throw new Error('Prompt sources require the authoritative user database.');
    const document = database.prepare(`SELECT revision, payload FROM documents
        WHERE document_type = 'native-settings' AND document_key = 'current'`).get();
    const settings = document ? JSON.parse(document.payload) : {};
    const values = mergeSnapshotSettings({ components });
    const file = resolvePromptSettings(values).diceFunctionTool ? 'sysprompt.txt' : 'sysprompt_legacy.txt';
    const raw = fs.readFileSync(new URL(`../../public/scripts/extensions/multihog/${file}`, import.meta.url), 'utf8');
    const row = asObject(chat);
    const metadata = metadataFromChat(row);
    const player = resolveCampaignPlayer(values);
    const promptManager = loadPromptManager(settings);
    if (!values.customSysprompt) delete promptManager.main;
    const ownerKind = row.owner?.kind || row.owner_kind;
    const ownerKey = row.owner?.externalKey || row.owner_external_key;
    const characterRecord = loadCharacterRecord(userRoot, ownerKind, ownerKey);
    const character = characterRecord?.character || null;
    const usePlayer = values.enabled !== false && (player.name || player.bio);
    const persona = usePlayer ? null : loadPersona(settings, metadata);
    const allRegexScripts = loadAllRegexScripts(userRoot, settings, ownerKind, ownerKey);
    const promptRegexScripts = allRegexScripts.filter(isPromptRegexScript);
    const worldInfoRegexScripts = allRegexScripts.filter(isWorldInfoRegexScript);
    const ordinaryRegexScripts = allRegexScripts.filter(script => script && !script.disabled && !script.markdownOnly && !script.promptOnly);
    const nativeBooks = resolveNativeWorldInfoBooks(database, settings, metadata, characterRecord);
    const variables = asObject(metadata.variables);
    const globalVariables = asObject(settings.extension_settings?.variables?.global);
    const macroContext = {
        ...(usePlayer ? { player } : { persona }),
        character,
        variables,
        globalVariables,
    };
    const expandMacros = value => expandPromptMacros(value, macroContext);
    const chatMessagesForWI = Array.isArray(messages) && messages.length ? messages : (Array.isArray(row.messages) ? row.messages : []);
    const rawMaxContext = Number(settings.oai_settings?.openai_max_context);
    const maxContext = Number.isFinite(rawMaxContext) && rawMaxContext > 0 ? Math.trunc(rawMaxContext) : undefined;
    const wiSettings = Object.keys(asObject(settings.world_info_settings)).length
        ? { ...settings, ...asObject(settings.world_info_settings) }
        : settings;
    const tagMap = asObject(settings.tag_map);
    const tagKey = characterRecord?.fileName || (String(ownerKind || '') === 'group' ? text(ownerKey) : '');
    const characterTags = tagKey
        ? (Array.isArray(tagMap[tagKey]) ? tagMap[tagKey].map(String) : [])
        : undefined;
    const rawTimedWorldInfo = asObject(metadata.timedWorldInfo);
    const prevTimedWorldInfo = {
        sticky: asObject(rawTimedWorldInfo.sticky),
        cooldown: asObject(rawTimedWorldInfo.cooldown),
    };
    const nativeWorldInfo = nativeBooks.length ? evaluateNativeWorldInfo({
        books: nativeBooks,
        messages: chatMessagesForWI,
        settings: wiSettings,
        timedWorldInfo: prevTimedWorldInfo,
        dryRun,
        mode,
        maxContext: maxContext || 8192,
        expandMacros,
        regexScripts: worldInfoRegexScripts,
        globalScanData: {
            personaDescription: usePlayer ? text(player.bio) : text(persona?.description),
            characterDescription: text(character?.description),
            characterPersonality: text(character?.personality),
            characterDepthPrompt: text(characterRecord?.depthPrompt),
            scenario: text(metadata.scenario || character?.scenario),
            creatorNotes: text(characterRecord?.creatorNotes),
            characterFileName: text(characterRecord?.fileStem),
            ...(characterTags !== undefined ? { characterTags } : {}),
        },
    }) : null;
    const nextTimedWorldInfo = nativeWorldInfo?.timedWorldInfo;
    const timedChanged = Boolean(nextTimedWorldInfo && JSON.stringify(nextTimedWorldInfo) !== JSON.stringify(prevTimedWorldInfo));
    const hasNativeWI = Boolean(nativeWorldInfo && (
        nativeWorldInfo.worldInfoBefore
        || nativeWorldInfo.worldInfoAfter
        || nativeWorldInfo.worldInfoDepth.length
        || nativeWorldInfo.worldInfoExamples.length
        || nativeWorldInfo.worldInfoAN.before.length
        || nativeWorldInfo.worldInfoAN.after.length
        || Object.keys(nativeWorldInfo.worldInfoOutlets || {}).length
    ));
    const snapshotNativeWorldInfo = hasNativeWI ? { ...nativeWorldInfo } : null;
    if (snapshotNativeWorldInfo) delete snapshotNativeWorldInfo.timedWorldInfo;
    const summaryception = loadSummaryceptionPrompt(settings, metadata);
    const authorsNote = loadAuthorsNote(settings, metadata, chatMessagesForWI);
    const replyFormatting = loadReplyFormatting(settings, macroContext);
    const directMode = isDirectModeActive(database, row.id);
    return {
        promptManager,
        ...(directMode ? { directMode: true } : {}),
        ...(spatial ? { spatialScene: spatialScene(database, scopeId, spatial, messages, { chatId: row.id, spatialOccupancy }) } : {}),
        ...(maxContext ? { maxContext } : {}),
        ...(Object.keys(variables).length ? { variables } : {}),
        ...(Object.keys(globalVariables).length ? { globalVariables } : {}),
        ...(promptRegexScripts.length ? { promptRegexScripts } : {}),
        ...(ordinaryRegexScripts.length ? { ordinaryRegexScripts } : {}),
        ...(snapshotNativeWorldInfo ? { nativeWorldInfo: snapshotNativeWorldInfo } : {}),
        ...(timedChanged ? { nativeWorldInfoTimedEffects: nextTimedWorldInfo } : {}),
        ...(summaryception ? { summaryception } : {}),
        ...(authorsNote ? { authorsNote } : {}),
        ...(replyFormatting ? { replyFormatting } : {}),
        managedMain: values.customSysprompt ? null : buildManagedMainPrompt(raw, values),
        nativeSettingsRevision: Number(document?.revision || 0),
        ...(usePlayer
            ? { player }
            : { persona }),
        character,
    };
}
