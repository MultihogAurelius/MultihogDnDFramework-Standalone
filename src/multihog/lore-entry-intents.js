import { MultihogStateError } from './errors.js';
import { hasStoredMap } from '../lorebooks/map-store.js';
import { isWorldMapsEnabledForScope } from '../lorebooks/spatial-world.js';

const invalid = (message, code = 'INVALID_LORE_ENTRY_INTENT', status = 400) => {
    throw new MultihogStateError(message, code, status);
};

export function validateLoreEntryIntent(input) {
    const creating = input?.action === 'create';
    const allowed = ['chatId', 'scopeId', 'entryId', 'bookId', 'expectedBookRevision', 'expectedEntryRevision',
        'expectedScopeRevision', 'mutationId', 'action', 'fields'];
    if (creating) allowed.push('category');
    if (!input || Object.keys(input).some(key => !allowed.includes(key))) invalid('Only an inspected entry intent is accepted.');
    if (!['create', 'edit', 'delete'].includes(input.action)) invalid('Unknown lore entry action.');
    if (creating && (Object.hasOwn(input, 'entryId') || Object.hasOwn(input, 'expectedEntryRevision'))) {
        invalid('Creation does not accept an existing entry identity or revision.');
    }
    if (typeof input.chatId !== 'string' || !input.chatId || typeof input.scopeId !== 'string' || !input.scopeId
        || (!creating && (!/^[A-Z][A-Z0-9_]{0,31}:[1-9]\d*$/.test(String(input.entryId || ''))
            || !Number.isSafeInteger(input.expectedEntryRevision) || input.expectedEntryRevision < 1))
        || !['bookId', 'expectedBookRevision'].every(key => Number.isSafeInteger(input[key]) && input[key] > 0)
        || !Number.isSafeInteger(input.expectedScopeRevision) || input.expectedScopeRevision < 0
        || typeof input.mutationId !== 'string' || !input.mutationId || input.mutationId.length > 200) {
        invalid('Captured revisions for the lore target are required.', 'REVISION_CONTRACT_REQUIRED', 428);
    }
    if (input.action === 'delete') {
        if (input.fields !== undefined) invalid('Deletion does not accept replacement entry fields.');
        return input;
    }
    const fields = input.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length || !Object.values(fields).some(value => value !== undefined)
        || Object.keys(fields).some(key => !['label', 'keys', 'content', 'entityFields', 'referenceOnly'].includes(key) && !(creating && input.category === 'LOC' && key === 'location'))) invalid('Supply only editable entry fields.');
    if ((creating || fields.label !== undefined) && (typeof fields.label !== 'string' || !fields.label.trim() || fields.label.length > 512)) invalid('A nonempty label of at most 512 characters is required.');
    if (creating && (typeof input.category !== 'string' || !/^[A-Z][A-Z0-9_]{0,31}$/.test(input.category))) {
        invalid('A valid lore category is required.');
    }
    if (fields.keys !== undefined && (!Array.isArray(fields.keys) || fields.keys.length > 6
        || fields.keys.some(key => typeof key !== 'string' || !key.trim() || key.length > 256))) invalid('Supply up to six nonempty bounded keywords.');
    if (fields.content !== undefined && (typeof fields.content !== 'string' || Buffer.byteLength(fields.content, 'utf8') > 1024 * 1024)) invalid('Entry content must be text of at most 1 MB.');
    if (fields.entityFields !== undefined && (fields.entityFields === null || typeof fields.entityFields !== 'object')) invalid('Supply valid structured entity fields.');
    if (fields.referenceOnly !== undefined && typeof fields.referenceOnly !== 'boolean') invalid('Reference only must be a boolean.');
    return { ...input, fields: { ...fields,
        ...(fields.label !== undefined ? { label: fields.label.trim() } : {}),
        ...(fields.keys !== undefined ? { keys: [...new Set(fields.keys.map(key => key.trim()))] } : {}),
    } };
}

/** Called only inside the owning unified write transaction; the browser never supplies scope state. */
export function applyLoreEntryIntent(repository, lore, input) {
    return lore.withTransaction(repository.database, view => applyInspectedEntry(repository, view, input));
}

function applyInspectedEntry(repository, lore, input) {
    const { chatId, scopeId, entryId, bookId, expectedEntryRevision, expectedBookRevision, expectedScopeRevision,
        action, fields, mutationId } = input;
    const database = repository.database;
    const config = repository.getStoredComponent('campaign', chatId, 'campaign-config');
    if ((config.value.lorebookScopeId || chatId) !== scopeId) invalid('The campaign lore scope changed.', 'REVISION_CONFLICT', 409);
    const book = database.prepare(`SELECT b.name, b.revision FROM lorebooks b JOIN scope_books s ON s.lorebook_id = b.id
        WHERE b.id = ? AND s.scope_id = ?`).get(bookId, scopeId);
    if (!book) invalid('The inspected book is no longer in this scope.', 'ENTRY_SCOPE_CONFLICT', 409);
    const scope = lore.getScopeState(scopeId);
    if (book.revision !== expectedBookRevision || scope.revision !== expectedScopeRevision) {
        invalid('Lore changed after inspection. Reload the editor.', 'REVISION_CONFLICT', 409);
    }
    if (database.prepare('SELECT count(*) n FROM scope_books WHERE lorebook_id = ?').get(bookId).n !== 1) {
        invalid('Shared lorebooks cannot be edited as private campaign records.', 'ENTRY_BOOK_SHARED', 409);
    }
    const row = action === 'create' ? null : database.prepare(`SELECT id, category, label, revision FROM entries
        WHERE public_id = ? AND lorebook_id = ?`).get(entryId, bookId);
    if (action !== 'create') {
        if (!row) invalid('The inspected entry is no longer in this scoped book.', 'ENTRY_SCOPE_CONFLICT', 409);
        if (row.revision !== expectedEntryRevision) invalid('Lore changed after inspection. Reload the editor.', 'REVISION_CONFLICT', 409);
        if ((action === 'delete' || (!scope.value.spatial && fields.label !== undefined && fields.label !== row.label)) && hasStoredMap(database, row.id)) {
            invalid('Remove the private map before deleting or renaming its location.', 'MAP_DETACH_REQUIRED', 409);
        }
        if (action === 'delete' && database.prepare('SELECT 1 FROM entries WHERE parent_id = ? LIMIT 1').get(row.id)) {
            invalid('Remove or move this location’s child entries before deleting it.', 'ENTRY_HAS_CHILDREN', 409);
        }
    }
    const category = row?.category ?? input.category;
    if (category === 'LOC' && /\[\/?MAP\]/i.test(fields?.content || '')) {
        invalid('Edit private map data through the Map Inspector.', 'MAP_EDITOR_REQUIRED', 409);
    }
    const operations = [];
    let scopeState, geography;
    if (action === 'create') {
        operations.push({ op: 'create', book: book.name, category, label: fields.label, content: fields.content,
            keys: fields.keys, fields: fields.entityFields,
            ...(fields.referenceOnly === true ? { extensions: { rpgReferenceOnly: true } } : {}) });
        if (scope.value.spatial && isWorldMapsEnabledForScope(database, scopeId) && category === 'LOC') {
            const loc = fields.location;
            if (!loc || !['T1', 'T2', 'T3'].includes(loc.tier) || (loc.parentId && typeof loc.parentId !== 'string')) invalid('Choose location tier and parent.');
            operations[0].extensions = { ...operations[0].extensions, locationTier: loc.tier, provisionalName: loc.provisional === true };
            operations[0].parentId = loc.parentId;
            if (loc.tier === 'T1') geography = { territories: [{ id: '$created:0', radius: loc.radius, placement: loc.placement }] };
            if (loc.tier === 'T2') geography = { sites: [{ id: '$created:0', placement: loc.placement }] };
        }
    } else if (action === 'delete') {
        operations.push({ op: 'delete', id: entryId });
        const next = structuredClone(scope.value);
        for (const key of ['activeRouterKeys', 'activeWorldKeys', 'pinnedRouterKeys', 'keywordActivatedKeys']) {
            if (Array.isArray(next[key])) next[key] = next[key].filter(id => id !== entryId);
        }
        if (JSON.stringify(next) !== JSON.stringify(scope.value)) scopeState = next;
    } else {
        if (fields.content !== undefined) operations.push({ op: 'replace', id: entryId, content: fields.content });
        if (fields.entityFields !== undefined) operations.push({ op: 'setFields', id: entryId, fields: fields.entityFields });
        if (fields.label !== undefined || fields.keys !== undefined || fields.referenceOnly !== undefined) {
            operations.push({ op: 'patch', id: entryId,
                ...(fields.label !== undefined ? { label: fields.label } : {}),
                ...(fields.keys !== undefined ? { keys: fields.keys } : {}),
                ...(fields.referenceOnly === true ? { extensions: { rpgReferenceOnly: true } } : {}),
                ...(fields.referenceOnly === false ? { removeExtensions: ['rpgReferenceOnly'] } : {}) });
        }
        if (fields.referenceOnly === true) {
            const next = structuredClone(scope.value);
            for (const key of ['activeRouterKeys', 'activeWorldKeys', 'pinnedRouterKeys']) {
                if (Array.isArray(next[key])) next[key] = next[key].filter(id => id !== entryId);
            }
            if (JSON.stringify(next) !== JSON.stringify(scope.value)) scopeState = next;
        }
    }
    let result;
    try {
        result = lore.commitEntries({ scopeId, chatId, geography,
            mutationId: `entry-intent:${mutationId}`, operations, expectedScopeRevision,
            expectedBookRevisions: { [book.name]: expectedBookRevision }, ...(scopeState ? { scopeState } : {}),
        });
    } catch (error) {
        if (action === 'create' && error instanceof TypeError) invalid(error.message);
        throw error;
    }
    return { ok: true, chatId, scopeId, entryId: result.created[0]?.id ?? entryId, action, mutationId, affectedIds: result.affectedIds,
        scopeRevision: result.scopeState.revision, bookId, bookRevision: lore.getBookRevision(book.name),
        undoAvailable: result.undoAvailable, projection: 'dirty' };
}
