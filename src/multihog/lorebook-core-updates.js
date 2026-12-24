import { DEFAULT_NPC_SECTIONS, DEFAULT_PC_SECTIONS } from '../../public/scripts/extensions/multihog/src/state/schema-sections.js';
import {
    getEligibleCoreFieldNames,
    getEligiblePcCoreFieldNames,
    hasMutableVisualSection,
    isAppearanceField,
    isEquipmentField,
    patchLabeledSection,
} from '../../public/scripts/extensions/multihog/src/state/router-utils.js';
import { MultihogStateError } from './errors.js';

export function resolveLorebookCoreSections(settings, isPc = false) {
    if (isPc) return settings?.pcCoreSections?.length ? settings.pcCoreSections : DEFAULT_PC_SECTIONS;
    return settings?.npcCoreSections?.length ? settings.npcCoreSections : DEFAULT_NPC_SECTIONS;
}

export function eligibleLorebookCoreFields(settings, manual) {
    return getEligibleCoreFieldNames(resolveLorebookCoreSections(settings, false), manual);
}

export function eligibleLorebookPcCoreFields(settings) {
    return getEligiblePcCoreFieldNames(resolveLorebookCoreSections(settings, true));
}

export function resolveLorebookCoreMutability(settings, manual) {
    const npcSections = resolveLorebookCoreSections(settings, false);
    const pcSections = resolveLorebookCoreSections(settings, true);
    const npcCoreFields = getEligibleCoreFieldNames(npcSections, manual);
    const pcCoreFields = getEligiblePcCoreFieldNames(pcSections);
    return {
        npcSections,
        pcSections,
        npcCoreFields,
        pcCoreFields,
        coreFields: [...new Set([...npcCoreFields, ...pcCoreFields])],
        npcAppearanceAllowed: Boolean(manual) || hasMutableVisualSection(npcSections, isAppearanceField),
        npcEquipmentAllowed: Boolean(manual) || hasMutableVisualSection(npcSections, isEquipmentField),
        pcAppearanceAllowed: Boolean(manual) || hasMutableVisualSection(pcSections, isAppearanceField),
        pcEquipmentAllowed: Boolean(manual) || hasMutableVisualSection(pcSections, isEquipmentField),
    };
}

const invalid = message => { throw new MultihogStateError(message, 'LOREBOOK_AGENT_INVALID_ACTION', 502); };

function validateFieldValue(content, existingFields, settings) {
    const headers = new Set([
        ...DEFAULT_NPC_SECTIONS.map(section => section?.name),
        ...DEFAULT_PC_SECTIONS.map(section => section?.name),
        ...(settings.npcCoreSections || []).map(section => section?.name),
        ...(settings.pcCoreSections || []).map(section => section?.name),
        ...(Array.isArray(existingFields) ? existingFields.map(item => item?.key) : []),
    ].filter(name => typeof name === 'string' && name));
    if (!Array.isArray(existingFields)) {
        for (const line of String(existingFields || '').split('\n')) {
            const header = line.trim().match(/^([A-Z][A-Za-z0-9 /&]+?)\s*:/);
            if (header) headers.add(header[1].trim());
        }
    }
    const pattern = [...headers].map(header => header.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    if (pattern && new RegExp(`\\b(?:${pattern})\\s*:`, 'i').test(content)) {
        invalid('A core-field update must contain only its new value, not other labeled identity fields.');
    }
}

/**
 * Prepare parameterized field updates (`setFields`) against `entry_fields` for
 * NPC entries, while keeping the State Tracker's PC card on `patchLabeledSection`.
 */
export function prepareLorebookCoreUpdates({ lore, catalog, args, settings, operations, tracker, manual }) {
    const {
        pcSections,
        npcCoreFields,
        pcCoreFields,
        npcAppearanceAllowed,
        npcEquipmentAllowed,
        pcAppearanceAllowed,
        pcEquipmentAllowed,
    } = resolveLorebookCoreMutability(settings, manual);
    const pcHeaders = pcSections.map(section => section?.name).filter(name => typeof name === 'string' && name);
    const updates = [
        ...(args.appearance || []).map(item => ({ ...item, kind: 'appearance', field: 'Body' })),
        ...(args.equipment || []).map(item => ({ ...item, kind: 'equipment', field: 'Worn Equipment' })),
        ...(args.core || []).map(item => ({ ...item, kind: 'core' })),
    ];
    const removed = new Set(operations.flatMap(op => op.op === 'delete' ? [op.id]
        : op.op === 'consolidate' ? op.targetIds || [] : []));
    const patchById = new Map();
    const fieldsById = new Map();
    const affected = new Set();
    let pcBio = tracker.value.playerCharacter?.bio || '';
    let pcChanged = false;
    for (const item of updates) {
        if (!item.content.trim() || /\[\/?(?:CORE|MAP)\]/i.test(item.content)) {
            invalid('Core-field content must be nonempty field text, not a CORE or MAP block.');
        }
        if (item.id === 'PC') {
            if (!tracker.value.playerCharacter
                || typeof tracker.value.playerCharacter !== 'object' || Array.isArray(tracker.value.playerCharacter)) {
                invalid('The linked PC supports only explicit Body and Worn Equipment updates.');
            }
            if (item.kind === 'appearance' && !pcAppearanceAllowed) {
                invalid('PC Body is not marked mutable for automatic updates. Remove PC appearance changes.');
            }
            if (item.kind === 'equipment' && !pcEquipmentAllowed) {
                invalid('PC Worn Equipment is not marked mutable for automatic updates. Remove PC equipment changes.');
            }
            if (item.kind === 'core') {
                const canonical = pcCoreFields.find(field => field.toLowerCase() === item.field.trim().toLowerCase());
                if (!canonical) {
                    invalid(pcCoreFields.length
                        ? `PC core.field must be one of: ${pcCoreFields.join(', ')}.`
                        : 'The linked PC supports only explicit Body and Worn Equipment updates.');
                }
                item.field = canonical;
            }
            validateFieldValue(item.content, pcBio, settings);
            const patched = patchLabeledSection(pcBio, item.field, item.content, { isPc: true, extraHeaders: pcHeaders });
            if (!patched.ok) invalid(`Could not patch the PC card: ${patched.error}`);
            pcBio = patched.text;
            pcChanged = true;
            affected.add('PC');
            continue;
        }
        const entry = catalog.find(row => row.id === item.id && String(row.category).toUpperCase() === 'NPC');
        if (!entry || removed.has(item.id)) invalid('Core updates require a surviving NPC compact ID in this campaign.');
        if (item.kind === 'appearance' && !npcAppearanceAllowed) {
            invalid('NPC Body is not marked mutable for automatic updates. Remove NPC appearance changes.');
        }
        if (item.kind === 'equipment' && !npcEquipmentAllowed) {
            invalid('NPC Worn Equipment is not marked mutable for automatic updates. Remove NPC equipment changes.');
        }
        if (item.kind === 'core') {
            const canonical = npcCoreFields.find(field => field.toLowerCase() === item.field.trim().toLowerCase());
            if (!canonical) {
                invalid(npcCoreFields.length
                    ? `core.field must be one of: ${npcCoreFields.join(', ')}.`
                    : 'Remove core changes. This pass has no eligible core fields.');
            }
            item.field = canonical;
        }
        if (!fieldsById.has(item.id)) {
            fieldsById.set(item.id, lore.readEntries([item.id])[0]?.fields || []);
        }
        const existingFields = fieldsById.get(item.id);
        validateFieldValue(item.content, existingFields, settings);
        const patch = patchById.get(item.id) || {};
        patch[item.field] = item.content.trim();
        patchById.set(item.id, patch);
        affected.add(item.id);
    }
    return {
        loreOperations: [...patchById].map(([id, patch]) => ({ op: 'setFields', id, patch })),
        trackerOperations: pcChanged ? [{ type: 'set', path: 'playerCharacter.bio', value: pcBio }] : [],
        affectedCoreIds: [...affected],
    };
}
