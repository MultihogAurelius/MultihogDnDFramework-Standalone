import { compileCustomRng } from '../../public/scripts/multihog/custom-rng.js';
import crypto from 'node:crypto';
import { getFactoryCartridgePayload, CARTRIDGE_PAYLOAD_GROUPS } from '../../public/scripts/extensions/multihog/src/state/factory-and-diff.js';
import { resolvePromptSettings } from '../../public/scripts/multihog/managed-main.js';
import { coreRules } from '../../public/scripts/multihog/progression-guidance.js';
import {
    applyCartridgeLoad,
    progressionDocCopy,
    referencedProgressionDocIds,
    remapProgressionSettingsDocIds,
    validateAndNormalizeProgressionSettings,
    validateProgressionLibrary,
} from './cartridge-load.js';
import { MultihogStateError } from './errors.js';

const fail = message => { throw new MultihogStateError(message, 'INVALID_CARTRIDGE_OPERATION', 400); };
const specs = { rng: ['cartridgeId', 'customRng'], create: ['metadata'], update: ['cartridgeId'], metadata: ['cartridgeId', 'metadata'], delete: ['cartridgeId'], import: ['cartridge'], setDefault: ['cartridgeId'] };
const bounded = (value, max) => typeof value === 'string' && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value);
function metadata(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['name', 'description', 'icon'].includes(key))
        || !bounded(value.name, 160) || !value.name.trim() || !bounded(value.description, 8000) || !bounded(value.icon, 16) || !value.icon.trim()) fail('A bounded name, description and icon are required.');
    return { name: value.name.trim(), description: value.description.trim(), icon: value.icon.trim() };
}
export function validateCartridgeOperation(input) {
    const allowed = ['chatId', 'expectedChatRevision', 'expectedGlobalRevision', 'expectedCampaignRevision', 'mutationId', 'operation'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) fail('Only the revisioned cartridge operation contract is accepted.');
    const op = input.operation;
    if (!op || typeof op !== 'object' || Array.isArray(op) || !Object.hasOwn(specs, op.type)
        || Object.keys(op).some(key => key !== 'type' && !specs[op.type].includes(key)) || specs[op.type].some(key => !Object.hasOwn(op, key))) fail('Unknown or incomplete cartridge operation.');
    if ('cartridgeId' in op && !(op.type === 'setDefault' && op.cartridgeId === null)
        && (!bounded(op.cartridgeId, 160) || !op.cartridgeId || op.cartridgeId === '__stock__')) fail('An immutable stored cartridge ID is required.');
    if (op.type === 'rng' && op.customRng !== null) {
        try { compileCustomRng(op.customRng); } catch (error) { fail(error.message); }
    }
    if ('metadata' in op) metadata(op.metadata);
    if (op.type === 'import') {
        const value = op.cartridge;
        if (!value || typeof value !== 'object' || Array.isArray(value)
            || Object.keys(value).some(key => !['format', 'version', 'name', 'description', 'icon', 'payload', 'exportedAt'].includes(key))
            || value.format !== 'multihog-game-cartridge' || value.version !== 1 || Buffer.byteLength(JSON.stringify(value)) > 2 * 1024 * 1024) fail('A supported, bounded cartridge export is required.');
        metadata({ name: value.name, description: value.description, icon: value.icon });
    }
}

function sparsePayload(settings, { filterProgressionLibrary = true, filterNonMemberCatalogs = false } = {}) {
    const factory = getFactoryCartridgePayload();
    const values = { ...settings, cyoaConfig: { ...settings.cyoaConfig, ...settings.cyoaVisualConfig } };
    if (filterNonMemberCatalogs) {
        const keepMember = row => row && (row.scope === 'global' || row._chatSetupMember !== false);
        const stripMemberFlag = row => {
            const copy = structuredClone(row);
            delete copy._chatSetupMember;
            return copy;
        };
        for (const field of ['customFields', 'customSyspromptLibrary', 'gameSystems']) {
            if (Array.isArray(values[field])) {
                values[field] = values[field].filter(keepMember).map(stripMemberFlag);
            }
        }
    }
    if (filterProgressionLibrary) {
        const rawLibrary = Array.isArray(values.progressionLibrary) ? values.progressionLibrary : [];
        const validIds = new Set(rawLibrary.map(doc => doc?.id).filter(id => typeof id === 'string' && id));
        values.progressionSettings = validateAndNormalizeProgressionSettings(values.progressionSettings || {}, {
            allowedDocIds: validIds,
            stripNonPlayerActors: true,
            pruneMissingDocIds: true,
        });
        const referenced = referencedProgressionDocIds(values.progressionSettings);
        values.progressionLibrary = rawLibrary.filter(doc => referenced.has(doc.id)).map(doc => progressionDocCopy(doc));
        validateProgressionLibrary(values.progressionLibrary);
    }
    return Object.fromEntries(Object.keys(factory).filter(key => JSON.stringify(values[key]) !== JSON.stringify(factory[key]))
        .map(key => [key, structuredClone(values[key])]));
}
function uniqueName(name, library, id) {
    const taken = new Set(library.filter(row => row.id !== id).map(row => row.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    let n = 2, candidate;
    do { candidate = `${name.slice(0, 145)} (${n++})`; } while (taken.has(candidate.toLowerCase()));
    return candidate;
}

/** One receipt owns UUID allocation and source capture. No campaign data is saved. */
export function applyCartridgeOperation(libraryValue, settings, operation, now, { filterNonMemberCatalogs = false } = {}) {
    const library = structuredClone(libraryValue || []);
    if (!Array.isArray(library) || library.length > 32 || new Set(library.map(row => row.id)).size !== library.length) fail('The stored cartridge library is invalid.');
    const target = 'cartridgeId' in operation ? library.find(row => row.id === operation.cartridgeId) : null;
    if ('cartridgeId' in operation && !target) throw new MultihogStateError('The reviewed cartridge no longer exists.', 'CARTRIDGE_NOT_FOUND', 404);
    let result;
    if (operation.type === 'delete') {
        library.splice(library.indexOf(target), 1); result = { cartridgeId: target.id };
    } else if (operation.type === 'rng') {
        if (operation.customRng === null) delete target.payload.customRng;
        else target.payload.customRng = structuredClone(operation.customRng);
        target.updatedAt = now;
        result = { cartridgeId: target.id, cartridge: target };
    } else if (operation.type === 'metadata') {
        Object.assign(target, metadata(operation.metadata), { updatedAt: now });
        target.name = uniqueName(target.name, library, target.id); result = { cartridgeId: target.id, cartridge: target };
    } else if (operation.type === 'update') {
        target.payload = sparsePayload(settings, { filterNonMemberCatalogs }); target.updatedAt = now;
        result = { cartridgeId: target.id, cartridge: target };
    } else {
        let payload = sparsePayload(settings, { filterNonMemberCatalogs }), meta = operation.metadata;
        if (operation.type === 'import') {
            const imported = structuredClone(operation.cartridge); meta = imported;
            const ids = new Map();
            for (const field of ['customFields', 'customSyspromptLibrary', 'gameSystems']) {
                const rows = imported.payload?.[field];
                if (rows !== undefined && !Array.isArray(rows)) fail('Imported catalogs must be arrays.');
                for (const row of rows || []) {
                    if (!row || typeof row.id !== 'string' || ids.has(row.id)) fail('Imported catalog IDs must be present and unique.');
                    ids.set(row.id, crypto.randomUUID());
                }
            }
            for (const field of ['customFields', 'customSyspromptLibrary', 'gameSystems']) for (const row of imported.payload?.[field] || []) {
                row.id = ids.get(row.id);
                if (row.syspromptLibraryId) row.syspromptLibraryId = ids.get(row.syspromptLibraryId) || row.syspromptLibraryId;
            }
            if (Array.isArray(imported.payload?.syspromptSectionOrder)) imported.payload.syspromptSectionOrder = imported.payload.syspromptSectionOrder.map(key =>
                typeof key === 'string' && key.startsWith('lib:') && ids.has(key.slice(4)) ? `lib:${ids.get(key.slice(4))}` : key);
            const docIds = new Map();
            if (imported.payload?.progressionLibrary !== undefined) {
                const rows = imported.payload.progressionLibrary;
                if (!Array.isArray(rows)) fail('Imported progression library must be an array.');
                for (const row of rows) {
                    if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !row.id.trim() || row.id === coreRules.id || docIds.has(row.id)) {
                        fail('Imported progression document IDs must be present, unique and not use "core".');
                    }
                    docIds.set(row.id, crypto.randomUUID());
                }
                for (const row of rows) row.id = docIds.get(row.id);
            }
            if (imported.payload?.progressionSettings !== undefined) {
                const normalized = validateAndNormalizeProgressionSettings(imported.payload.progressionSettings, {
                    stripNonPlayerActors: true,
                });
                imported.payload.progressionSettings = remapProgressionSettingsDocIds(normalized, docIds);
            }
            const resolved = resolvePromptSettings({});
            applyCartridgeLoad(resolved, imported, CARTRIDGE_PAYLOAD_GROUPS.map(group => group.id));
            payload = sparsePayload(resolved, { filterProgressionLibrary: false });
        }
        const record = { id: crypto.randomUUID(), ...metadata({ name: meta.name, description: meta.description, icon: meta.icon }),
            format: 'multihog-game-cartridge', version: 1, createdAt: now, updatedAt: now, payload };
        record.name = uniqueName(record.name, library);
        library.push(record); result = { cartridgeId: record.id, cartridge: record };
    }
    if (library.length > 32 || library.some(row => Buffer.byteLength(JSON.stringify(row)) > 2 * 1024 * 1024)
        || Buffer.byteLength(JSON.stringify(library)) > 16 * 1024 * 1024) fail('Cartridge limits are 32 items, 2 MB per item and 16 MB total.');
    return { library, ...result };
}
