import { generateUuid } from './uuid.js';
import { getChatIdentity, getChatViewSignal } from '../chat-state-client.js';
import {
    readStateComponent,
    commitControlRoomValues,
} from '../extensions/multihog/src/state/sqlite-state-store.js';
import { resolvePromptSettings } from './managed-main.js';
import { PROMPT_LIBRARY_READ_FIELDS } from './prompt-registry.js';
import { findActiveUnlockedBaseOverride } from '../extensions/multihog/src/state/section-enabled.js';
import { commitNativeConfigurationValues } from './native-agent-configuration.js';
import { createStockModulePromptEditor } from './stock-module-prompt-editor.js';
import { createLoreDefinitionEditor } from './lore-definition-editor.js';
import { createCyoaConfigurationEditor } from './cyoa-configuration-editor.js';
import { createCustomModuleEditor } from './custom-module-editor.js';
import { captureUtilityEditorContext } from './utility-editor-context.js';
import { refreshPromptConfigurationViews } from './prompt-configuration-views.js';

/**
 * Unified read/save/reset adapter for the Prompt Library.
 * Strictly delegates every write to the existing authoritative component/catalog
 * owner — never introduces parallel storage or competing save controllers.
 */

export function readPromptLibraryState({ read = readStateComponent, identity = getChatIdentity } = {}) {
    const target = identity();
    const global = read('global-config', { fields: PROMPT_LIBRARY_READ_FIELDS['global-config'] });
    const raw = { ...(global?.value || {}) };
    const campaignLoaded = target.state === 'loaded' && Boolean(target.chatId);
    if (campaignLoaded) {
        const campaign = read('campaign-config', { chatId: target.chatId, fields: PROMPT_LIBRARY_READ_FIELDS['campaign-config'] });
        const scheduler = read('scheduler', { chatId: target.chatId, fields: PROMPT_LIBRARY_READ_FIELDS.scheduler });
        if (campaign?.value) Object.assign(raw, campaign.value);
        if (scheduler?.value) Object.assign(raw, scheduler.value);
    }
    const hydrated = resolvePromptSettings(raw);
    return {
        state: hydrated,
        chatId: campaignLoaded ? target.chatId : '',
        campaignLoaded,
        globalRevision: Number(global?.revision || 0),
    };
}

export function isPromptEntryWritable(entry, { campaignLoaded = false } = {}) {
    if (!entry || entry.access !== 'editable') return { writable: false, reason: entry?.readonlyReason || 'Read-only contract.' };
    const scope = entry.authority?.scope;
    if (scope === 'campaign' && !campaignLoaded) {
        return { writable: false, reason: 'Open a campaign chat to edit this campaign-scoped prompt.' };
    }
    return { writable: true, reason: '' };
}

function defaultNotifyRefresh(root) {
    refreshPromptConfigurationViews(root);
    void Promise.all([import('./settings-view.js'), import('./main-prompt-runtime.js')])
        .then(([sv, mp]) => {
            sv.refreshSettingsView(root);
            return mp.refreshManagedMain();
        })
        .catch(() => {});
}

export function createPromptLibraryPersistence({
    read = readStateComponent,
    identity = getChatIdentity,
    signal = getChatViewSignal,
    commitField = commitNativeConfigurationValues,
    stockEditor = createStockModulePromptEditor,
    loreEditor = createLoreDefinitionEditor,
    cyoaEditor = createCyoaConfigurationEditor,
    economyEditor,
    customModuleEditor = createCustomModuleEditor,
    commitControlRoom = commitControlRoomValues,
    captureContext = captureUtilityEditorContext,
    newId = generateUuid,
    afterCommit = root => defaultNotifyRefresh(root),
} = {}) {
    async function saveEntry(entry, nextText, { root = globalThis.document } = {}) {
        const target = identity();
        const fence = signal();
        const campaignLoaded = target.state === 'loaded' && Boolean(target.chatId);
        const check = isPromptEntryWritable(entry, { campaignLoaded });
        if (!check.writable) throw new Error(check.reason);

        const auth = entry.authority;
        const snapshot = readPromptLibraryState({ read, identity }).state;

        if (auth.kind === 'field') {
            const valueToStore = auth.emptyMeansDefault && String(nextText).trim() === entry.getDefault(snapshot).trim()
                ? ''
                : String(nextText);
            await commitField(auth.component, { [auth.key]: valueToStore }, {
                chatId: target.chatId || '',
                signal: fence,
                root,
            });
        } else if (auth.kind === 'stock-module') {
            const editor = stockEditor(auth.key, auth.tag, { read, signal: fence });
            const res = await editor.save(String(nextText), editor.pageSize);
            if (res?.detached) return { detached: true };
        } else if (auth.kind === 'narrator-base-section') {
            const context = { ...captureContext({ read, globalFields: [] }), viewSignal: fence };
            const override = findActiveUnlockedBaseOverride(snapshot.customSyspromptLibrary || [], auth.key);
            const ops = override
                ? [{ type: 'edit', id: override.id, tag: auth.key, content: String(nextText), description: override.description || `Unlocked override of <${auth.key}>` }]
                : (() => {
                    const id = newId();
                    return [
                        { type: 'unlock', id, tag: auth.key },
                        { type: 'edit', id, tag: auth.key, content: String(nextText), description: `Unlocked override of <${auth.key}>` },
                    ];
                })();
            const res = await commitControlRoom(ops, { context, mutationId: newId() });
            if (res?.detached) return { detached: true };
        } else if (auth.kind === 'narrator-library-snippet') {
            const context = { ...captureContext({ read, globalFields: [] }), viewSignal: fence };
            const res = await commitControlRoom([{
                type: 'edit',
                id: auth.key,
                tag: auth.tag,
                content: String(nextText),
                description: auth.description || '',
            }], { context, mutationId: newId() });
            if (res?.detached) return { detached: true };
        } else if (auth.kind === 'custom-tracker-module') {
            const editor = customModuleEditor(auth.key, { read, signal: fence });
            const existing = editor.field;
            if (!existing) throw new Error('The custom module no longer exists.');
            const pageSize = snapshot.modulePageSizes?.[existing.tag] ?? 5;
            const res = await editor.submit({
                type: 'edit',
                moduleId: auth.key,
                field: {
                    tag: String(existing.tag || ''),
                    label: String(existing.label || existing.tag || ''),
                    icon: String(existing.icon || '📌'),
                    prompt: String(nextText),
                    template: String(existing.template || ''),
                },
                pageSize: Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 99 ? pageSize : 5,
            });
            if (res?.detached) return { detached: true };
        } else if (auth.kind === 'lore-module') {
            const globalView = read('global-config', { fields: [] });
            const editor = loreEditor({ read, signal: () => fence });
            const res = await editor.submit({
                type: 'stock-set',
                id: auth.key,
                field: 'instruction',
                value: String(nextText),
            }, globalView.revision);
            if (res?.detached) return { detached: true };
        } else if (auth.kind === 'cyoa-custom') {
            const editor = await cyoaEditor({ identity, signal: () => fence });
            const res = await editor.commit({ type: 'settings', values: { customPromptText: String(nextText) } });
            if (res?.detached) return { detached: true };
        } else if (auth.kind === 'economy-anchor') {
            const createEcon = economyEditor || (await import('./economy-anchor-editor.js')).createEconomyAnchorEditor;
            const editor = createEcon({ identity, signal: () => fence, read });
            editor.stage(String(nextText), 0);
            await editor.flush();
        } else {
            throw new Error(`Unsupported prompt authority: ${auth.kind}`);
        }

        afterCommit(root);
        return { detached: false };
    }

    async function resetEntry(entry, { root = globalThis.document } = {}) {
        const target = identity();
        const fence = signal();
        const campaignLoaded = target.state === 'loaded' && Boolean(target.chatId);
        const check = isPromptEntryWritable(entry, { campaignLoaded });
        if (!check.writable) throw new Error(check.reason);

        const auth = entry.authority;
        if (auth.kind === 'narrator-base-section') {
            const snapshot = readPromptLibraryState({ read, identity }).state;
            const override = findActiveUnlockedBaseOverride(snapshot.customSyspromptLibrary || [], auth.key);
            if (!override) return { detached: false };
            const context = { ...captureContext({ read, globalFields: [] }), viewSignal: fence };
            const res = await commitControlRoom([{ type: 'relock', tag: auth.key }], { context, mutationId: newId() });
            if (res?.detached) return { detached: true };
            afterCommit(root);
            return { detached: false };
        }
        if (auth.kind === 'lore-module') {
            const globalView = read('global-config', { fields: [] });
            const editor = loreEditor({ read, signal: () => fence });
            const res = await editor.submit({ type: 'stock-reset', id: auth.key }, globalView.revision);
            if (res?.detached) return { detached: true };
            afterCommit(root);
            return { detached: false };
        }
        if (auth.kind === 'field' && auth.emptyMeansDefault) {
            await commitField(auth.component, { [auth.key]: '' }, {
                chatId: target.chatId || '',
                signal: fence,
                root,
            });
            afterCommit(root);
            return { detached: false };
        }
        const snapshot = readPromptLibraryState({ read, identity }).state;
        return saveEntry(entry, entry.getDefault(snapshot), { root });
    }

    return { saveEntry, resetEntry };
}
