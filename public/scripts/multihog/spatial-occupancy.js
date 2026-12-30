import {
    findFooterLocationField,
    inspectMappedRoomFooter,
    isOpenCountryLocation,
    isReservedLocationMarker,
    normalizeDungeonLabel,
    pickActiveSiteForLocation,
    splitLocationSegments,
} from '../extensions/multihog/dungeon-reality.js';

export const SPATIAL_OCCUPANCY_VERSION = 1;

export const OCCUPANCY_KINDS = Object.freeze([
    'mapped',
    'open_country',
    'unmapped',
    'uncertain',
]);

function normalizeStringArray(value) {
    if (!Array.isArray(value)) return null;
    const out = [];
    for (const item of value) {
        if (typeof item !== 'string') return null;
        const trimmed = item.trim();
        if (trimmed) out.push(trimmed);
    }
    return out;
}

function normalizeCrossedGateways(raw) {
    if (raw === undefined || raw === null) return { ok: true, value: [] };
    if (!Array.isArray(raw)) {
        return { ok: false, errors: ['crossedGateways must be an array.'] };
    }
    const out = [];
    const errors = [];
    for (let i = 0; i < raw.length; i++) {
        const gw = raw[i];
        if (!gw || typeof gw !== 'object' || Array.isArray(gw)) {
            errors.push(`crossedGateways[${i}] must be an object.`);
            continue;
        }
        const fromSiteId = typeof gw.fromSiteId === 'string' ? gw.fromSiteId.trim() : '';
        const fromAreaId = typeof gw.fromAreaId === 'string' ? gw.fromAreaId.trim() : '';
        const toSiteId = typeof gw.toSiteId === 'string' ? gw.toSiteId.trim() : '';
        const toAreaId = typeof gw.toAreaId === 'string' ? gw.toAreaId.trim() : '';
        if (!fromSiteId || !fromAreaId || !toSiteId || !toAreaId) {
            errors.push(`crossedGateways[${i}] requires non-empty fromSiteId, fromAreaId, toSiteId, and toAreaId.`);
            continue;
        }
        out.push({ fromSiteId, fromAreaId, toSiteId, toAreaId });
    }
    return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

function indexMaps(mapsInput) {
    const rawList = Array.isArray(mapsInput)
        ? mapsInput
        : mapsInput && typeof mapsInput === 'object'
            ? Object.values(mapsInput)
            : [];
    const byId = new Map();
    for (const site of rawList) {
        const entryId = site?.entryId || site?.id;
        if (!entryId || !site?.document) continue;
        if (!byId.has(entryId)) byId.set(entryId, site);
    }
    return byId;
}

function siteLeafLabel(site) {
    const explicit = typeof site?.label === 'string' ? site.label.trim() : '';
    if (explicit) return explicit;
    const parts = splitLocationSegments(site?.siteRoot || site?.document?.site || '');
    return parts.at(-1) || '';
}

/**
 * Validate a versioned, engine-owned spatial occupancy record.
 * Keeps `uncertain` explicitly distinct from a confirmed stay.
 */
export function validateCommittedOccupancy(record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
        return { ok: false, errors: ['Occupancy record must be an object.'] };
    }
    const errors = [];
    if (record.version !== SPATIAL_OCCUPANCY_VERSION) {
        errors.push(`Unsupported occupancy version "${record.version}". Expected ${SPATIAL_OCCUPANCY_VERSION}.`);
    }
    const kind = typeof record.kind === 'string' ? record.kind.trim() : '';
    if (!OCCUPANCY_KINDS.includes(kind)) {
        errors.push(`Unknown occupancy kind "${kind}". Expected one of: ${OCCUPANCY_KINDS.join(', ')}.`);
        return { ok: false, errors };
    }

    const siteId = record.siteId == null || record.siteId === '' ? null : (typeof record.siteId === 'string' ? record.siteId.trim() : undefined);
    const areaId = record.areaId == null || record.areaId === '' ? null : (typeof record.areaId === 'string' ? record.areaId.trim() : undefined);
    if (siteId === undefined) errors.push('siteId must be a string or null.');
    if (areaId === undefined) errors.push('areaId must be a string or null.');

    const normalized = {
        version: SPATIAL_OCCUPANCY_VERSION,
        kind,
        siteId: null,
        areaId: null,
    };

    if (kind === 'mapped') {
        if (!siteId || !areaId) {
            errors.push('Mapped occupancy requires non-empty siteId and areaId.');
        } else {
            normalized.siteId = siteId;
            normalized.areaId = areaId;
        }
        const crumbs = normalizeStringArray(record.breadcrumbSnapshot);
        if (!crumbs) {
            errors.push('Mapped occupancy requires breadcrumbSnapshot as an array of strings.');
        } else {
            normalized.breadcrumbSnapshot = crumbs;
        }
        const gwResult = normalizeCrossedGateways(record.crossedGateways);
        if (!gwResult.ok) errors.push(...gwResult.errors);
        else if (gwResult.value.length) normalized.crossedGateways = gwResult.value;
    } else {
        if (siteId !== null || areaId !== null) {
            errors.push(`Occupancy kind "${kind}" must have null siteId and areaId.`);
        }
        if (kind === 'open_country') {
            if (record.territoryId !== undefined && record.territoryId !== null) {
                if (typeof record.territoryId !== 'string' || !record.territoryId.trim()) {
                    errors.push('territoryId must be a non-empty string or null.');
                } else {
                    normalized.territoryId = record.territoryId.trim();
                }
            } else {
                normalized.territoryId = null;
            }
            const crumbs = record.breadcrumbSnapshot === undefined ? [] : normalizeStringArray(record.breadcrumbSnapshot);
            if (!crumbs) errors.push('open_country breadcrumbSnapshot must be an array of strings.');
            else normalized.breadcrumbSnapshot = crumbs.filter(s => !isReservedLocationMarker(s));
        } else if (kind === 'unmapped') {
            const label = record.label == null ? '' : (typeof record.label === 'string' ? record.label.trim() : null);
            if (label === null) errors.push('unmapped label must be a string or null.');
            const crumbs = record.breadcrumbSnapshot === undefined ? [] : normalizeStringArray(record.breadcrumbSnapshot);
            if (!crumbs) errors.push('unmapped breadcrumbSnapshot must be an array of strings.');
            if (!label && (!crumbs || !crumbs.length)) {
                errors.push('unmapped occupancy requires a non-empty label or breadcrumbSnapshot.');
            }
            normalized.label = label || null;
            normalized.breadcrumbSnapshot = crumbs || [];
            if (record.parentSiteId !== undefined && record.parentSiteId !== null) {
                if (typeof record.parentSiteId !== 'string' || !record.parentSiteId.trim()) {
                    errors.push('parentSiteId must be a non-empty string or null.');
                } else {
                    normalized.parentSiteId = record.parentSiteId.trim();
                }
            } else {
                normalized.parentSiteId = null;
            }
        } else if (kind === 'uncertain') {
            const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
            if (!reason) errors.push('uncertain occupancy requires a non-empty reason.');
            normalized.reason = reason;
            if (record.priorOccupancy != null) {
                if (typeof record.priorOccupancy !== 'object' || Array.isArray(record.priorOccupancy)) {
                    errors.push('priorOccupancy must be an object or null.');
                } else {
                    const pSite = typeof record.priorOccupancy.siteId === 'string' ? record.priorOccupancy.siteId.trim() : '';
                    const pArea = typeof record.priorOccupancy.areaId === 'string' ? record.priorOccupancy.areaId.trim() : '';
                    normalized.priorOccupancy = pSite && pArea ? { siteId: pSite, areaId: pArea } : null;
                }
            } else {
                normalized.priorOccupancy = null;
            }
        }
    }

    if (typeof record.source === 'string' && record.source.trim()) {
        normalized.source = record.source.trim();
    }
    if (typeof record.reconciliation === 'string' && record.reconciliation.trim()) {
        normalized.reconciliation = record.reconciliation.trim();
    }
    if (typeof record.supportingPassage === 'string' && record.supportingPassage.trim()) {
        normalized.supportingPassage = record.supportingPassage.trim();
    }
    if (typeof record.reason === 'string' && record.reason.trim() && kind !== 'uncertain') {
        normalized.reason = record.reason.trim();
    }

    if (errors.length) return { ok: false, errors };
    return { ok: true, value: normalized };
}

/**
 * Derive the canonical breadcrumb path strictly by `(siteId, areaId)` lookup
 * and `hostEntryId` / `hostAreaId` ancestry. Never uses array index or label identity.
 * Renames to parent maps, gateway areas, child maps, or occupied areas reflect automatically.
 */
export function deriveMappedBreadcrumb(mapsInput, siteId, areaId) {
    if (!siteId || !areaId) return null;
    const byId = indexMaps(mapsInput);
    const site = byId.get(siteId);
    if (!site?.document) return null;
    const areas = Array.isArray(site.document.areas) ? site.document.areas : [];
    const area = areas.find(item => item?.id === areaId);
    if (!area) return null;

    const visited = new Set();
    const deriveSitePath = (id) => {
        if (!id || visited.has(id)) return [];
        visited.add(id);
        const current = byId.get(id);
        if (!current?.document) return [];
        if (current.hostEntryId && byId.has(current.hostEntryId)) {
            const host = byId.get(current.hostEntryId);
            const hostPath = deriveSitePath(current.hostEntryId);
            const hostAreas = Array.isArray(host?.document?.areas) ? host.document.areas : [];
            const gateway = current.hostAreaId ? hostAreas.find(a => a?.id === current.hostAreaId) : null;
            const gatewayName = String(gateway?.name || '').trim();
            const leaf = siteLeafLabel(current);
            return [
                ...hostPath,
                ...(gatewayName ? [gatewayName] : []),
                ...(leaf ? [leaf] : []),
            ];
        }
        return splitLocationSegments(current.siteRoot || current.document.site || current.label || '');
    };

    const sitePath = deriveSitePath(siteId);
    const areaName = String(area.name || area.id).trim();
    return areaName ? [...sitePath, areaName] : sitePath;
}

/**
 * Format a committed occupancy fact into the visible Location string.
 * Returns null for `uncertain` occupancy (never fabricates a stay).
 */
export function formatOccupancyLocation(occupancy, mapsInput = null) {
    if (!occupancy || typeof occupancy !== 'object') return null;
    if (occupancy.kind === 'mapped') {
        const derived = mapsInput ? deriveMappedBreadcrumb(mapsInput, occupancy.siteId, occupancy.areaId) : null;
        const segments = derived?.length ? derived : (Array.isArray(occupancy.breadcrumbSnapshot) ? occupancy.breadcrumbSnapshot : []);
        return segments.length ? segments.join(', ') : null;
    }
    if (occupancy.kind === 'open_country') {
        const base = (Array.isArray(occupancy.breadcrumbSnapshot) ? occupancy.breadcrumbSnapshot : [])
            .map(s => String(s || '').trim())
            .filter(s => s && !isReservedLocationMarker(s));
        return [...base, '[OPEN]'].join(', ');
    }
    if (occupancy.kind === 'unmapped') {
        const label = typeof occupancy.label === 'string' ? occupancy.label.trim() : '';
        const crumbs = (Array.isArray(occupancy.breadcrumbSnapshot) ? occupancy.breadcrumbSnapshot : [])
            .map(s => String(s || '').trim())
            .filter(Boolean);
        if (label) {
            if (crumbs.length) {
                const labelNorm = normalizeDungeonLabel(label);
                const firstNorm = normalizeDungeonLabel(crumbs[0]);
                if (firstNorm && !labelNorm.includes(firstNorm)) {
                    const lastNorm = normalizeDungeonLabel(crumbs.at(-1));
                    const prefix = lastNorm === labelNorm ? crumbs.slice(0, -1) : crumbs;
                    if (prefix.length) return [...prefix, label].join(', ');
                }
            }
            return label;
        }
        return crumbs.length ? crumbs.join(', ') : null;
    }
    return null;
}

/**
 * Render the visible `(Location: ...)` footer segment from the committed occupancy fact.
 * Preserves Status, HP, XP, Level, Time, asterisks, and all other text verbatim.
 */
export function projectLocationFooter(text, occupancy, mapsInput = null) {
    const raw = String(text ?? '');
    const locationText = formatOccupancyLocation(occupancy, mapsInput);
    if (!locationText) return raw;
    const field = findFooterLocationField(raw);
    const projected = `(Location: ${locationText})`;
    if (field) {
        return raw.slice(0, field.start) + projected + raw.slice(field.end);
    }
    const trimmed = raw.trimEnd();
    return trimmed ? `${trimmed}\n\n*${projected}*` : `*${projected}*`;
}

/**
 * Resolve a raw Location string or full assistant message into a structured candidate
 * (`mapped`, `open_country`, `unmapped`, or `null`).
 */
export function resolveFooterLocationToCandidate(mapsInput, locationOrMessage, { isFullMessage = false } = {}) {
    const rawLocation = isFullMessage
        ? (findFooterLocationField(locationOrMessage)?.location || '')
        : String(locationOrMessage || '').trim();
    if (!rawLocation) return null;

    if (isOpenCountryLocation(rawLocation)) {
        return {
            kind: 'open_country',
            breadcrumbSnapshot: splitLocationSegments(rawLocation),
            rawLocation,
        };
    }

    const mapsList = [...indexMaps(mapsInput).values()];
    if (!mapsList.length) {
        return {
            kind: 'unmapped',
            label: rawLocation,
            parentSiteId: null,
            breadcrumbSnapshot: splitLocationSegments(rawLocation),
            rawLocation,
        };
    }

    const mapsRecord = Object.fromEntries(mapsList.map(site => [site.entryId || site.id, site]));
    const inspection = inspectMappedRoomFooter(mapsRecord, `(Location: ${rawLocation})`);
    const site = pickActiveSiteForLocation(mapsList, rawLocation);

    if (site?.document?.areas?.length) {
        const areas = site.document.areas;
        let area = null;
        if (inspection.repair?.namedRoom) {
            area = areas.find(a => a?.name === inspection.repair.namedRoom) || null;
        }
        if (!area) {
            const parts = splitLocationSegments(rawLocation);
            const leafNorm = normalizeDungeonLabel(parts.at(-1));
            const matches = areas.filter(a => normalizeDungeonLabel(a?.name) === leafNorm);
            if (matches.length === 1) area = matches[0];
        }
        if (area) {
            return {
                kind: 'mapped',
                siteId: site.entryId || site.id,
                areaId: area.id,
                areaName: area.name,
                siteRoot: site.siteRoot || site.document.site || '',
                rawLocation,
            };
        }
        return {
            kind: 'unmapped',
            label: rawLocation,
            parentSiteId: site.entryId || site.id,
            breadcrumbSnapshot: splitLocationSegments(rawLocation),
            rawLocation,
        };
    }

    return {
        kind: 'unmapped',
        label: rawLocation,
        parentSiteId: null,
        breadcrumbSnapshot: splitLocationSegments(rawLocation),
        rawLocation,
    };
}
