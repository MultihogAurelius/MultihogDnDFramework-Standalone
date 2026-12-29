import { randomUUID } from 'node:crypto';
import {
    MAP_ASSET_KINDS, MAP_ASSET_KNOWLEDGE, MAP_ASSET_STATES, MAP_HOSTED_GATEWAY_ASSET_KINDS,
    canAssetKindBeContainedBy, reconcileAssetAreaKnowledge, resolveAssetEffectiveArea, resolveMapLocationTarget,
} from '../../public/scripts/extensions/multihog/dungeon-reality.js';

const textFields = { name: 240, detail: 12000, behavior: 2000, faction: 240, owner: 240, duration: 240 };
const descriptiveFields = ['detail', 'knowledge'];
const editableFields = ['is_champion', ...Object.keys(textFields), 'kind', 'state', 'knowledge', 'count', 'location'];

/** Apply one manual asset edit to a copy of the authoritative map. */
export function editMapAsset(document, edit) {
    const fail = message => { throw Object.assign(new TypeError(message), { status: 400, code: 'MAP_ASSET_EDIT_INVALID' }); };
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) fail('An asset edit is required.');
    const { action, assetId, fields } = edit;
    if (!['add', 'update', 'remove'].includes(action) || Object.keys(edit).some(key => !['action', 'assetId', 'fields'].includes(key))) {
        fail('Invalid asset action.');
    }

    const updated = structuredClone(document);
    const { areas, assets } = updated;
    const areaIds = new Set(areas.map(area => area.id));
    const adding = action === 'add';
    const previous = adding ? null : assets.find(asset => asset.id === assetId);
    if (adding ? assetId !== undefined : !previous) fail('The asset is unavailable.');
    const gateway = MAP_HOSTED_GATEWAY_ASSET_KINDS.includes(previous?.kind);
    const children = previous && !areaIds.has(previous.id) ? assets.filter(asset => asset.location === previous.id) : [];

    if (action === 'remove') {
        if (fields !== undefined || gateway) fail('This asset cannot be removed here.');
        if (children.length) {
            const area = resolveAssetEffectiveArea(updated, previous);
            if (!area) fail('Move this asset to a room before removing it.');
            for (const child of children) child.location = area.id;
        }
        updated.assets = assets.filter(asset => asset !== previous);
        return reconcileAssetAreaKnowledge(updated);
    }

    const allowed = gateway ? descriptiveFields : editableFields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length
        || Object.keys(fields).some(key => !allowed.includes(key))) fail('This asset edit contains unsupported fields.');
    const next = previous || { id: `asset-${randomUUID()}`, detail: '', state: 'ACTIVE', knowledge: 'KNOWN', origin: 'MANUAL' };
    for (const [field, limit] of Object.entries(textFields)) {
        if (!Object.hasOwn(fields, field)) continue;
        const value = fields[field];
        if (typeof value !== 'string' || value.trim().length > limit) fail(`Use at most ${limit} characters for ${field}.`);
        const trimmed = value.trim();
        if (trimmed || field === 'detail') next[field] = trimmed;
        else if (field === 'name') fail('An asset name is required.');
        else delete next[field];
    }
    if (!next.name) fail('An asset name is required.');
    const kind = fields.kind ?? next.kind;
    if (adding || Object.hasOwn(fields, 'kind')) {
        if (!MAP_ASSET_KINDS.includes(fields.kind) || MAP_HOSTED_GATEWAY_ASSET_KINDS.includes(kind)
            || (kind === 'BUILDING' && document.kind !== 'SETTLEMENT')) fail('This asset kind is unavailable.');
        if (kind !== next.kind) {
            if (children.some(child => !canAssetKindBeContainedBy(child.kind, kind))) fail('Move this asset’s contents before changing its kind.');
            if (kind === 'BUILDING') next.notEntered = true;
            else delete next.notEntered;
        }
        next.kind = kind;
    }
    for (const [field, values] of [['state', MAP_ASSET_STATES], ['knowledge', MAP_ASSET_KNOWLEDGE]]) {
        if (!Object.hasOwn(fields, field)) continue;
        if (!values.includes(fields[field])) fail(`Choose a valid asset ${field}.`);
        next[field] = fields[field];
    }
    if (Object.hasOwn(fields, 'count')) {
        if (fields.count === null) delete next.count;
        else if (Number.isInteger(fields.count) && fields.count >= 1 && fields.count <= 99) next.count = fields.count;
        else fail('Count must be a whole number from 1 to 99.');
    }
    if (Object.hasOwn(fields, 'is_champion')) {
        if (typeof fields.is_champion !== 'boolean') fail('Champion must be a boolean.');
        if (fields.is_champion) next.is_champion = true;
        else delete next.is_champion;
    }
    if ((next.is_champion || next.critical_wound) && (kind !== 'CREATURE' || next.count > 1)) {
        fail('Champions and critical wounds belong to individual creatures only.');
    }
    if (Object.hasOwn(fields, 'location')) next.location = fields.location;
    if (adding || Object.hasOwn(fields, 'location') || Object.hasOwn(fields, 'kind') || next.location == null) {
        const parent = assets.find(asset => asset.id === next.location);
        const unplaced = !adding && next.state === 'REMOVED' && next.location === null;
        // The kind rules form an acyclic hierarchy, so legal placements cannot create container cycles.
        if (!unplaced && !areaIds.has(next.location) &&
            (!parent || parent === next || resolveMapLocationTarget(updated, parent.id, next.kind).container !== parent)) {
            fail('Choose an existing room or compatible container.');
        }
    }
    if (adding) assets.push(next);
    return reconcileAssetAreaKnowledge(updated);
}
