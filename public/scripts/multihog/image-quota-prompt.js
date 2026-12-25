import { getImageStorageStatus, pruneImageStorage } from './image-generation-client.js';

export const DEFAULT_PRUNE_TARGET_BYTES = 1024 * 1024 * 1024;

export function formatImageBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`;
    return `${value} B`;
}

export function formatStorageSummary(status) {
    const used = formatImageBytes(status?.mediaBytes ?? status?.usedBytes ?? 0);
    const limitBytes = status?.mediaLimitBytes ?? status?.limitBytes;
    const quota = limitBytes === 0 ? 'Unlimited' : formatImageBytes(limitBytes || 2 * 1024 * 1024 * 1024);
    const orphanBytes = Number(status?.orphanBytes) || 0;
    const orphanCount = Number(status?.orphanCount) || 0;
    const orphanNote = orphanBytes > 0 ? ` (${formatImageBytes(orphanBytes)} unused across ${orphanCount} image${orphanCount === 1 ? '' : 's'})` : '';
    return `${used} / ${quota}${orphanNote}`;
}

/**
 * Offer one-click cleanup when an image write hits IMAGE_MEDIA_LIMIT.
 * Returns true when space was freed and the caller should retry once.
 */
export async function promptImageQuotaRecovery(error, {
    headers = {},
    targetBytes = DEFAULT_PRUNE_TARGET_BYTES,
    callGenericPopup,
    POPUP_TYPE,
    toastr,
    fetchImpl,
} = {}) {
    if (error?.code !== 'IMAGE_MEDIA_LIMIT') return false;
    const notify = toastr || globalThis.toastr;
    let popup = callGenericPopup;
    let types = POPUP_TYPE;
    if (!popup || !types) {
        const mod = await import('../popup.js');
        popup = mod.callGenericPopup;
        types = mod.POPUP_TYPE;
    }
    let status = error.details || null;
    try {
        status = await getImageStorageStatus({ headers, fetchImpl });
    } catch { /* fall back to error.details */ }

    const usedBytes = status?.mediaBytes ?? status?.usedBytes ?? 0;
    const limitBytes = status?.mediaLimitBytes ?? status?.limitBytes ?? 0;
    const orphanBytes = Number(status?.orphanBytes) || 0;
    const pruneLabel = targetBytes === DEFAULT_PRUNE_TARGET_BYTES ? '~1 GB' : formatImageBytes(targetBytes);

    const content = document.createElement('div');
    content.style.cssText = 'text-align:left;line-height:1.45;';
    const heading = document.createElement('h3');
    heading.textContent = 'Managed Image Storage Full';
    const body = document.createElement('p');
    body.textContent = `You have reached your image storage quota (${formatImageBytes(usedBytes)}${limitBytes > 0 ? ` / ${formatImageBytes(limitBytes)}` : ''}).`;
    const detail = document.createElement('p');
    detail.textContent = orphanBytes > 0
        ? `Unused (unreferenced) images currently take ${formatImageBytes(orphanBytes)}. Delete oldest unused images only, or delete up to ${pruneLabel} of oldest images (unused first, then oldest saved images) and retry?`
        : `Delete up to ${pruneLabel} of the oldest saved images and retry? (You can also raise the quota or set it to Unlimited in Multihog Settings → Portraits.)`;
    content.append(heading, body, detail);

    const customButtons = orphanBytes > 0 ? [{
        text: `Clean unused only (${formatImageBytes(orphanBytes)})`,
        result: 2,
    }] : [];
    const choice = await popup(content, types.CONFIRM, '', {
        okButton: `Delete ${pruneLabel} & Retry`,
        cancelButton: 'Cancel',
        customButtons,
    });

    if (choice !== 1 && choice !== true && choice !== 2) return false;
    const includeReferenced = choice !== 2;
    const result = await pruneImageStorage(
        { targetBytes: includeReferenced ? targetBytes : null, includeReferenced },
        { headers, fetchImpl },
    );
    if (result.freedBytes > 0) {
        notify?.success?.(
            `Freed ${formatImageBytes(result.freedBytes)} (${result.deletedCount} image${result.deletedCount === 1 ? '' : 's'}). Retrying…`,
            'Image storage',
        );
        return true;
    }
    notify?.warning?.('No images could be deleted to free space.', 'Image storage');
    return false;
}
