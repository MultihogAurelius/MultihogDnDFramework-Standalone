import { generateUuid } from './uuid.js';
import { multihogFetch } from './api-fetch.js';
import { getRequestHeaders } from '../../script.js';
import { readCampaignLoreContext, readManifestPinTarget } from './lore-catalog.js';
import { flushStateSaves, refreshDatabaseCampaign } from '../extensions/multihog/src/state/sqlite-state-store.js';

export function createManifestEntryController({ context = readCampaignLoreContext, targetFor = readManifestPinTarget,
    request = multihogFetch, headers = getRequestHeaders, flush = flushStateSaves, refresh = refreshDatabaseCampaign,
    mutationId = generateUuid, notify = detail => document.dispatchEvent(new CustomEvent('rt_lore_agent_updated', { detail })),
} = {}) {
    const pending = new WeakMap();
    const current = target => {
        const live = context();
        return Boolean(target && !target.signal?.aborted && live?.chatId === target.chatId && live?.scopeId === target.scopeId);
    };
    const assertCurrent = target => {
        if (!current(target)) throw Object.assign(new Error('The lore entry belongs to a previous campaign view. Reopen it.'), { code: 'CHAT_CHANGED' });
    };
    async function commit(item, action, fields) {
        const target = targetFor(item);
        if (!target || target.id !== item?.id || !Number.isSafeInteger(target.entryRevision) || target.entryRevision < 1
            || !['edit', 'delete'].includes(action)) {
            throw new TypeError('An inspected scoped entry and supported action are required.');
        }
        return submit(item, target, action, fields);
    }
    async function submit(item, target, action, fields, category) {
        if (!target || !['bookId', 'bookRevision'].every(key => Number.isSafeInteger(target[key]) && target[key] > 0)
            || !Number.isSafeInteger(target.revision) || target.revision < 0) {
            throw new TypeError('An inspected scoped book is required.');
        }
        assertCurrent(target);
        const creating = action === 'create';
        const signature = JSON.stringify({ action, bookId: target.bookId, fields, category });
        let state = pending.get(item);
        if (state && signature !== state.signature) throw new Error('Retry the pending entry action or reload before making another edit.');
        if (!state) {
            state = { signature, envelope: { chatId: target.chatId, scopeId: target.scopeId, bookId: target.bookId,
                expectedBookRevision: target.bookRevision, expectedScopeRevision: target.revision, mutationId: mutationId(), action,
                ...(creating ? { category } : { entryId: target.id, expectedEntryRevision: target.entryRevision }),
                ...(action !== 'delete' ? { fields: JSON.parse(JSON.stringify(fields)) } : {}) } };
            pending.set(item, state);
        }
        if (state.completed) return state.completed;
        if (state.running) return state.running;
        state.running = (async () => {
            await flush(); assertCurrent(target);
            if (!state.acknowledged) {
                const response = await request('/api/multihog/lore/entries/commit', { method: 'POST', headers: headers(), body: JSON.stringify(state.envelope) });
                const result = await response.json();
                if (!response.ok) {
                    if (creating && response.status === 400) pending.delete(item);
                    throw Object.assign(new Error(result.error || 'Lore entry action failed.'), { code: result.code, status: response.status });
                }
                const validId = creating ? typeof result.entryId === 'string' && /^[A-Z][A-Z0-9_]{0,31}:[1-9]\d*$/.test(result.entryId)
                    && result.entryId.split(':')[0] === category : result.entryId === target.id;
                if (result.ok !== true || result.chatId !== target.chatId || result.scopeId !== target.scopeId || !validId
                    || result.action !== action || result.mutationId !== state.envelope.mutationId || result.bookId !== target.bookId
                    || result.bookRevision !== target.bookRevision + 1 || !Array.isArray(result.affectedIds)
                    || result.affectedIds.length !== 1 || result.affectedIds[0] !== result.entryId
                    || !Number.isSafeInteger(result.scopeRevision) || result.scopeRevision < target.revision
                    || result.scopeRevision > target.revision + ((creating && fields?.location?.tier === 'T2') || action === 'delete' || (action === 'edit' && fields?.referenceOnly === true) ? 1 : 0)) {
                    throw new Error('Invalid entry acknowledgement. Reload before continuing.');
                }
                state.acknowledged = result;
            }
            if (current(target)) await refresh(target.chatId);
            state.completed = { ...state.acknowledged, detached: !current(target) };
            if (!state.completed.detached) notify({ chatId: target.chatId, scopeId: target.scopeId, entryId: state.completed.entryId, action, mutationId: state.envelope.mutationId });
            return state.completed;
        })().finally(() => { state.running = null; });
        return state.running;
    }
    return { commit, create: (draft, target, category, fields) => submit(draft, target, 'create', fields, category),
        isCurrent: item => current(targetFor(item)) };
}

const controller = createManifestEntryController();
export const commitManifestEntry = (item, action, fields) => controller.commit(item, action, fields);
export const createManifestEntry = (draft, target, category, fields) => controller.create(draft, target, category, fields);
export const isManifestEntryCurrent = item => controller.isCurrent(item);
