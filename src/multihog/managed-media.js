import crypto from 'node:crypto';
import fetch from 'node-fetch';
import { getUntrustedRequestAgent } from '../private-request-filter.js';
import { credentialConfigPaths } from '../../public/scripts/multihog/configuration-policy.js';
import { MultihogStateError } from './errors.js';

export const DEFAULT_MANAGED_MEDIA_LIMIT = 2 * 1024 * 1024 * 1024;
export const MANAGED_MEDIA_LIMIT = DEFAULT_MANAGED_MEDIA_LIMIT;
export const MAX_MANAGED_MEDIA_LIMIT = 32 * 1024 * 1024 * 1024;
export const DEFAULT_PRUNE_TARGET_BYTES = 1024 * 1024 * 1024;
export const ORPHAN_AUTO_PRUNE_AGE_MS = 10 * 60 * 1000;
export const MIN_MANAGED_IMAGE_QUOTA_MB = 128;
export const MAX_MANAGED_IMAGE_QUOTA_MB = 32768;
export const IMPORT_IMAGE_LIMIT = 8 * 1024 * 1024;

const MEDIA_PREFIX = '/api/multihog/images/media/';
const MEDIA_REF_PATTERN = /\/api\/multihog\/images\/media\/([a-f0-9]{64})/g;
const HEX_CHECKSUM_PATTERN = /[a-f0-9]{64}/g;
const COMPRESS_MIN_BYTES = 16 * 1024;
const WEBP_QUALITY = 88;
const JPEG_QUALITY = 88;

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

export function validManagedImageQuotaMb(value) {
    return value === 0
        || (Number.isSafeInteger(value) && value >= MIN_MANAGED_IMAGE_QUOTA_MB && value <= MAX_MANAGED_IMAGE_QUOTA_MB);
}

/** Resolve the effective per-user managed media limit in bytes (0 = unlimited). */
export function resolveManagedMediaLimit(database, overrideLimit = null) {
    if (overrideLimit !== null && overrideLimit !== undefined) {
        if (!Number.isSafeInteger(overrideLimit) || overrideLimit < 0 || overrideLimit > MAX_MANAGED_MEDIA_LIMIT) {
            throw new TypeError('Invalid image media limit.');
        }
        return overrideLimit;
    }
    const row = database?.prepare?.(`SELECT payload FROM multihog_components
        WHERE scope_type = 'global' AND scope_id = 'current' AND component_name = 'global-config'`).get();
    if (!row?.payload) return DEFAULT_MANAGED_MEDIA_LIMIT;
    try {
        const quotaMb = JSON.parse(row.payload)?.managedImageQuotaMb;
        if (quotaMb === 0) return 0;
        if (Number.isFinite(quotaMb) && quotaMb >= MIN_MANAGED_IMAGE_QUOTA_MB) {
            return Math.min(MAX_MANAGED_MEDIA_LIMIT, Math.floor(quotaMb) * 1024 * 1024);
        }
    } catch { /* fall back to default */ }
    return DEFAULT_MANAGED_MEDIA_LIMIT;
}

/** Re-encode large generated PNGs to WebP (falling back to JPEG if needed) outside DB transactions. */
export async function compressGeneratedImage(image) {
    if (!image || image.contentType !== 'image/png' || !Buffer.isBuffer(image.content) || image.content.length <= COMPRESS_MIN_BYTES) {
        return image;
    }
    try {
        await import('../fetch-patch.js');
        const { Jimp } = await import('../jimp.js');
        const parsed = await Jimp.fromBuffer(image.content);
        let encoded = null;
        let contentType = null;
        try {
            const webp = await parsed.getBuffer('image/webp', { quality: WEBP_QUALITY });
            if (webp?.length > 0) {
                encoded = Buffer.from(webp);
                contentType = 'image/webp';
            }
        } catch { /* fall back to jpeg */ }
        if (!encoded) {
            try {
                const jpeg = await parsed.getBuffer('image/jpeg', { quality: JPEG_QUALITY });
                if (jpeg?.length > 0) {
                    encoded = Buffer.from(jpeg);
                    contentType = 'image/jpeg';
                }
            } catch { /* keep original png */ }
        }
        if (encoded && contentType && encoded.length > 0 && encoded.length < image.content.length) {
            return { ...image, content: encoded, contentType };
        }
    } catch { /* keep original png on any decode/encode failure */ }
    return image;
}

function collectRefs(text, allChecksums, targetSet, { scanRawHex = false } = {}) {
    if (!text || typeof text !== 'string') return;
    MEDIA_REF_PATTERN.lastIndex = 0;
    let match;
    while ((match = MEDIA_REF_PATTERN.exec(text))) {
        if (allChecksums.has(match[1])) targetSet.add(match[1]);
    }
    if (scanRawHex) {
        HEX_CHECKSUM_PATTERN.lastIndex = 0;
        while ((match = HEX_CHECKSUM_PATTERN.exec(text))) {
            if (allChecksums.has(match[0])) targetSet.add(match[0]);
        }
    }
}

/** Audit every stored media blob against active global, campaign, lore, chat, and recent job references. */
export function inspectManagedMediaStorage(database, { limit, now = Date.now() } = {}) {
    const limitBytes = resolveManagedMediaLimit(database, limit);
    const rows = database.prepare(`SELECT checksum, content_type AS contentType, length(content) AS bytes, created_at AS createdAt
        FROM multihog_image_media ORDER BY created_at ASC, checksum ASC`).all();
    const allChecksums = new Set(rows.map(row => row.checksum));
    const globalProtected = new Set();
    const campaignReferenced = new Set();

    if (allChecksums.size > 0) {
        for (const row of database.prepare('SELECT payload FROM multihog_components WHERE scope_type = \'global\'').all()) {
            collectRefs(row.payload, allChecksums, globalProtected);
        }
        for (const row of database.prepare(`SELECT m.payload FROM multihog_components m
            LEFT JOIN chats c ON m.scope_type = 'campaign' AND m.scope_id = c.id
            WHERE m.scope_type = 'campaign' AND (c.id IS NULL OR c.deleted_at IS NULL)`).all()) {
            collectRefs(row.payload, allChecksums, campaignReferenced);
        }
        for (const row of database.prepare('SELECT content, extra_json FROM entries').all()) {
            collectRefs(row.content, allChecksums, campaignReferenced);
            collectRefs(row.extra_json, allChecksums, campaignReferenced);
        }
        for (const row of database.prepare('SELECT value FROM entry_fields').all()) {
            collectRefs(row.value, allChecksums, campaignReferenced);
        }
        for (const row of database.prepare('SELECT payload FROM documents').all()) {
            collectRefs(row.payload, allChecksums, campaignReferenced);
        }
        for (const row of database.prepare(`SELECT m.payload_json FROM chat_messages m
            JOIN chats c ON c.id = m.chat_id WHERE c.deleted_at IS NULL`).all()) {
            collectRefs(row.payload_json, allChecksums, campaignReferenced);
        }
        for (const row of database.prepare(`SELECT request_json, output_json FROM multihog_image_jobs
            WHERE status IN ('queued', 'running', 'waiting_retry') OR completed_at >= ?`).all(now - ORPHAN_AUTO_PRUNE_AGE_MS)) {
            collectRefs(row.request_json, allChecksums, campaignReferenced, { scanRawHex: true });
            collectRefs(row.output_json, allChecksums, campaignReferenced, { scanRawHex: true });
        }
    }

    let totalBytes = 0;
    let orphanBytes = 0;
    let orphanCount = 0;
    let referencedBytes = 0;
    let referencedCount = 0;
    const blobs = rows.map((row) => {
        const kind = globalProtected.has(row.checksum)
            ? 'global'
            : campaignReferenced.has(row.checksum) ? 'campaign' : 'orphan';
        totalBytes += row.bytes;
        if (kind === 'orphan') {
            orphanBytes += row.bytes;
            orphanCount += 1;
        } else {
            referencedBytes += row.bytes;
            referencedCount += 1;
        }
        return { ...row, kind };
    });

    return {
        totalBytes,
        mediaCount: rows.length,
        limitBytes,
        orphanBytes,
        orphanCount,
        referencedBytes,
        referencedCount,
        defaultPruneTargetBytes: DEFAULT_PRUNE_TARGET_BYTES,
        blobs,
    };
}

/** Decode a bounded, canonical image envelope. Never fetch an imported URL. */
export function decodeImageImport(dataUrl) {
    if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(IMPORT_IMAGE_LIMIT / 3) * 4 + 64) {
        throw new MultihogStateError('Imported images are limited to 8 MB.', 'IMAGE_TOO_LARGE', 413);
    }
    const match = dataUrl.match(/^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match) throw new MultihogStateError('A base64 PNG, JPEG, WebP, or GIF image is required.', 'INVALID_IMAGE_REQUEST', 400);
    const content = Buffer.from(match[2], 'base64');
    if (!content.length || content.length > IMPORT_IMAGE_LIMIT || content.toString('base64') !== match[2]) {
        throw new MultihogStateError('Invalid or oversized image encoding.', 'INVALID_IMAGE_REQUEST', 400);
    }
    return { content, contentType: `image/${match[1]}` };
}

function detectImageFormat(bytes) {
    if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
    if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (bytes.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
    throw new MultihogStateError('Remote URL did not return a supported PNG, JPEG, WebP, or GIF image.', 'INVALID_IMAGE_REQUEST', 400);
}

function parseRemoteImageUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 4096) {
        throw new MultihogStateError('A valid http(s) image URL is required.', 'INVALID_IMAGE_REQUEST', 400);
    }
    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new MultihogStateError('A valid http(s) image URL is required.', 'INVALID_IMAGE_REQUEST', 400);
    }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new MultihogStateError('A valid http(s) image URL without credentials is required.', 'INVALID_IMAGE_REQUEST', 400);
    }
    if (credentialConfigPaths({ url: parsed.toString() }).length) {
        throw new MultihogStateError('Image URLs cannot contain credentials.', 'SECRET_VALUE_REJECTED', 400);
    }
    return parsed;
}

/** Fetch a remote image server-side with SSRF protection, bounded redirects, and magic-byte validation. */
export async function fetchRemoteImage(rawUrl, { fetchImpl = fetch, timeoutMs = 15_000, maxRedirects = 3 } = {}) {
    let url = parseRemoteImageUrl(rawUrl);
    const signal = AbortSignal.timeout(timeoutMs);
    for (let redirects = 0; ; redirects++) {
        let response;
        try {
            response = await fetchImpl(url.toString(), {
                method: 'GET',
                redirect: 'manual',
                size: IMPORT_IMAGE_LIMIT,
                signal,
                agent: getUntrustedRequestAgent(),
            });
        } catch (error) {
            if (error?.type === 'max-size') {
                throw new MultihogStateError('Imported images are limited to 8 MB.', 'IMAGE_TOO_LARGE', 413);
            }
            throw new MultihogStateError(`Could not fetch image URL: ${String(error?.message || error).slice(0, 160)}`, 'REMOTE_IMAGE_FETCH_FAILED', 422);
        }
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            response.body?.destroy?.();
            const location = response.headers?.get?.('location');
            if (!location || redirects >= maxRedirects) {
                throw new MultihogStateError('Remote image URL redirected too many times.', 'REMOTE_IMAGE_FETCH_FAILED', 422);
            }
            url = parseRemoteImageUrl(new URL(location, url).toString());
            continue;
        }
        if (!response.ok) {
            response.body?.destroy?.();
            throw new MultihogStateError(`Remote image host returned HTTP ${response.status}.`, 'REMOTE_IMAGE_FETCH_FAILED', 422);
        }
        let content;
        try {
            content = Buffer.from(await response.arrayBuffer());
        } catch (error) {
            if (error?.type === 'max-size') {
                throw new MultihogStateError('Imported images are limited to 8 MB.', 'IMAGE_TOO_LARGE', 413);
            }
            throw new MultihogStateError(`Could not read remote image: ${String(error?.message || error).slice(0, 160)}`, 'REMOTE_IMAGE_FETCH_FAILED', 422);
        }
        if (!content.length) {
            throw new MultihogStateError('Remote image URL returned an empty response.', 'INVALID_IMAGE_REQUEST', 400);
        }
        if (content.length > IMPORT_IMAGE_LIMIT) {
            throw new MultihogStateError('Imported images are limited to 8 MB.', 'IMAGE_TOO_LARGE', 413);
        }
        return { content, contentType: detectImageFormat(content) };
    }
}

/** Caller owns the synchronous, recovery-covered transaction. Stale orphans may be reclaimed when hitting quota. */
export function storeManagedMedia(database, image, { limit, now = Date.now(), autoPruneOrphans = true } = {}) {
    const checksum = sha256(image.content);
    const existing = database.prepare('SELECT content_type FROM multihog_image_media WHERE checksum = ?').get(checksum);
    if (existing && existing.content_type !== image.contentType) {
        throw new MultihogStateError('Identical image bytes have conflicting media types.', 'IMAGE_TYPE_CONFLICT', 409);
    }
    if (!existing) {
        const effectiveLimit = resolveManagedMediaLimit(database, limit);
        let bytes = database.prepare('SELECT coalesce(sum(length(content)), 0) AS bytes FROM multihog_image_media').get().bytes;
        if (effectiveLimit > 0 && bytes + image.content.length > effectiveLimit) {
            if (autoPruneOrphans) {
                const inspection = inspectManagedMediaStorage(database, { limit: effectiveLimit, now });
                const cutoff = now - ORPHAN_AUTO_PRUNE_AGE_MS;
                const deleteStmt = database.prepare('DELETE FROM multihog_image_media WHERE checksum = ?');
                for (const blob of inspection.blobs) {
                    if (blob.kind !== 'orphan' || blob.createdAt > cutoff) continue;
                    deleteStmt.run(blob.checksum);
                    bytes -= blob.bytes;
                    if (bytes + image.content.length <= effectiveLimit) break;
                }
                bytes = database.prepare('SELECT coalesce(sum(length(content)), 0) AS bytes FROM multihog_image_media').get().bytes;
            }
            if (bytes + image.content.length > effectiveLimit) {
                const summary = inspectManagedMediaStorage(database, { limit: effectiveLimit, now });
                throw new MultihogStateError('Managed image storage has reached its user quota.', 'IMAGE_MEDIA_LIMIT', 413, {
                    usedBytes: summary.totalBytes,
                    limitBytes: effectiveLimit,
                    incomingBytes: image.content.length,
                    orphanBytes: summary.orphanBytes,
                    orphanCount: summary.orphanCount,
                    suggestedPruneBytes: DEFAULT_PRUNE_TARGET_BYTES,
                });
            }
        }
        database.prepare('INSERT INTO multihog_image_media VALUES (?, ?, ?, ?)').run(checksum, image.contentType, image.content, now);
    }
    return { reference: `${MEDIA_PREFIX}${checksum}`, checksum, bytes: image.content.length };
}

function scrubRemovedReferences(database, removedRefs, { mutationId, now }) {
    if (!removedRefs.size) return;
    const updateComponent = database.prepare(`UPDATE multihog_components
        SET revision = revision + 1, payload = ?, checksum = ?, mutation_id = ?, updated_at = ?
        WHERE scope_type = ? AND scope_id = ? AND component_name = ?`);

    for (const row of database.prepare(`SELECT scope_type, scope_id, component_name, payload
        FROM multihog_components WHERE component_name = 'visual'`).all()) {
        let value;
        try { value = JSON.parse(row.payload); } catch { continue; }
        let changed = false;
        if (value.visualReferences && typeof value.visualReferences === 'object') {
            for (const [key, ref] of Object.entries(value.visualReferences)) {
                if (removedRefs.has(ref)) {
                    delete value.visualReferences[key];
                    changed = true;
                }
            }
        }
        if (value.unassignedVisualReferences && typeof value.unassignedVisualReferences === 'object') {
            for (const [key, record] of Object.entries(value.unassignedVisualReferences)) {
                if (removedRefs.has(record?.reference)) {
                    delete value.unassignedVisualReferences[key];
                    changed = true;
                }
            }
        }
        if (changed) {
            const payload = JSON.stringify(value);
            updateComponent.run(payload, sha256(payload), mutationId, now, row.scope_type, row.scope_id, row.component_name);
        }
    }

    const globalRow = database.prepare(`SELECT scope_type, scope_id, component_name, payload
        FROM multihog_components WHERE scope_type = 'global' AND scope_id = 'current' AND component_name = 'global-config'`).get();
    if (globalRow?.payload) {
        let value;
        try { value = JSON.parse(globalRow.payload); } catch { value = null; }
        if (value && typeof value === 'object') {
            let changed = false;
            for (const theme of [value.mapTheme, ...Object.values(value.savedMapThemePresets || {})]) {
                if (theme && typeof theme === 'object' && removedRefs.has(theme.backgroundImage)) {
                    theme.backgroundImage = '';
                    changed = true;
                }
            }
            for (const record of Array.isArray(value.npcLibrary) ? value.npcLibrary : []) {
                if (record && typeof record === 'object' && removedRefs.has(record.portraitPath)) {
                    record.portraitPath = '';
                    changed = true;
                }
            }
            if (changed) {
                const payload = JSON.stringify(value);
                updateComponent.run(payload, sha256(payload), mutationId, now, globalRow.scope_type, globalRow.scope_id, globalRow.component_name);
            }
        }
    }
}

/** Delete oldest orphans first, then (when includeReferenced is true) oldest campaign/global media, scrubbing dangling refs. */
export function pruneManagedMedia(database, {
    targetBytes = DEFAULT_PRUNE_TARGET_BYTES,
    includeReferenced = false,
    limit,
    now = Date.now(),
    mutationId = 'media-prune',
} = {}) {
    const before = inspectManagedMediaStorage(database, { limit, now });
    const orphans = before.blobs.filter(blob => blob.kind === 'orphan');
    const campaigns = before.blobs.filter(blob => blob.kind === 'campaign');
    const globals = before.blobs.filter(blob => blob.kind === 'global');

    const candidates = includeReferenced ? [...orphans, ...campaigns, ...globals] : orphans;
    const toDelete = [];
    let freedBytes = 0;
    let deletedOrphanCount = 0;
    let deletedReferencedCount = 0;

    for (const blob of candidates) {
        if (targetBytes !== null && freedBytes >= targetBytes) break;
        toDelete.push(blob);
        freedBytes += blob.bytes;
        if (blob.kind === 'orphan') deletedOrphanCount += 1;
        else deletedReferencedCount += 1;
    }

    const deleteStmt = database.prepare('DELETE FROM multihog_image_media WHERE checksum = ?');
    const removedRefs = new Set();
    for (const blob of toDelete) {
        deleteStmt.run(blob.checksum);
        if (blob.kind !== 'orphan') removedRefs.add(`${MEDIA_PREFIX}${blob.checksum}`);
    }
    if (removedRefs.size > 0) {
        scrubRemovedReferences(database, removedRefs, { mutationId, now });
    }

    const after = inspectManagedMediaStorage(database, { limit, now });
    return {
        deletedCount: toDelete.length,
        deletedOrphanCount,
        deletedReferencedCount,
        freedBytes,
        usedBytes: after.totalBytes,
        limitBytes: after.limitBytes,
        orphanBytes: after.orphanBytes,
        orphanCount: after.orphanCount,
    };
}

/** Theme bytes and the referring preferences commit in the same recovery transaction. */
export function externalizeMapThemeImports(database, value) {
    for (const theme of [value.mapTheme, ...Object.values(value.savedMapThemePresets || {})]) {
        if (!theme || typeof theme !== 'object' || Array.isArray(theme)) continue;
        if (typeof theme.backgroundImage === 'string' && theme.backgroundImage.startsWith('data:image/')) {
            theme.backgroundImage = storeManagedMedia(database, decodeImageImport(theme.backgroundImage)).reference;
        }
        const match = typeof theme.backgroundImage === 'string' && theme.backgroundImage.match(/^\/api\/multihog\/images\/media\/([a-f0-9]{64})$/);
        if (match && !database.prepare('SELECT 1 FROM multihog_image_media WHERE checksum = ?').get(match[1])) {
            throw new MultihogStateError('The referenced map background is missing.', 'IMAGE_MEDIA_NOT_FOUND', 404);
        }
    }
}

/** Resolve only explicit visual maps, preserving all unrelated extension fields. */
export function externalizeVisualImports(database, value) {
    for (const field of ['visualReferences']) {
        for (const [key, reference] of Object.entries(value[field] || {})) {
            if (typeof reference === 'string' && reference.startsWith('data:image/')) {
                value[field][key] = storeManagedMedia(database, decodeImageImport(reference)).reference;
            }
        }
    }
    for (const record of Object.values(value.unassignedVisualReferences || {})) {
        if (record?.reference?.startsWith('data:image/')) {
            record.reference = storeManagedMedia(database, decodeImageImport(record.reference)).reference;
        }
    }
    return value;
}

/** Library record references and their image bytes share the configuration commit. */
export function externalizeLibraryImports(database, value) {
    for (const record of value.npcLibrary || []) {
        if (typeof record.portraitPath === 'string' && record.portraitPath.startsWith('data:image/')) {
            record.portraitPath = storeManagedMedia(database, decodeImageImport(record.portraitPath)).reference;
        } else if (record.portraitPath?.startsWith(MEDIA_PREFIX)) {
            const checksum = record.portraitPath.slice(MEDIA_PREFIX.length);
            const media = /^[a-f0-9]{64}$/.test(checksum)
                ? database.prepare('SELECT content FROM multihog_image_media WHERE checksum = ?').get(checksum) : null;
            if (!media) {
                throw new MultihogStateError('The library portrait media is unavailable.', 'IMAGE_NOT_FOUND', 404);
            }
            if (sha256(media.content) !== checksum) {
                throw new MultihogStateError('Managed image checksum verification failed.', 'IMAGE_CORRUPT', 503);
            }
        }
    }
    return value;
}
