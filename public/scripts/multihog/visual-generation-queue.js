export const DEFAULT_CONFLICT_RETRIES = 6;

const campaignQueues = new Map();

function compactQueue(entry) {
    if (entry.head >= 64 && entry.head * 2 >= entry.items.length) {
        entry.items = entry.items.slice(entry.head);
        entry.head = 0;
    }
}

async function drainCampaignQueue(chatId, entry) {
    entry.draining = true;
    try {
        while (entry.head < entry.items.length) {
            const item = entry.items[entry.head];
            entry.items[entry.head] = undefined;
            entry.head++;
            compactQueue(entry);
            if (item.signal?.aborted) {
                item.resolve(undefined);
                continue;
            }
            try {
                const value = await item.task();
                item.resolve(value);
            } catch (error) {
                item.reject(error);
            }
        }
    } finally {
        entry.draining = false;
        if (campaignQueues.get(chatId) === entry) {
            campaignQueues.delete(chatId);
        }
    }
}

/**
 * Serialize visual generation and reference writes FIFO per campaign.
 * Uses a head-indexed array instead of chaining Promises so rapid bursts do
 * not accumulate deep promise chains or stall event-loop memory.
 */
export function enqueueCampaignVisualWork(chatId, task, { signal } = {}) {
    if (!chatId) {
        return Promise.resolve().then(() => (signal?.aborted ? undefined : task()));
    }
    let entry = campaignQueues.get(chatId);
    if (!entry) {
        entry = { items: [], head: 0, draining: false };
        campaignQueues.set(chatId, entry);
    }
    return new Promise((resolve, reject) => {
        entry.items.push({ task, signal, resolve, reject });
        if (!entry.draining) {
            void drainCampaignQueue(chatId, entry);
        }
    });
}

export function getCampaignVisualQueueDepth(chatId) {
    const entry = campaignQueues.get(chatId);
    if (!entry) return 0;
    return (entry.items.length - entry.head) + (entry.draining ? 1 : 0);
}

/**
 * Only retry before a server image job has been created (no jobId), so retries
 * can never duplicate provider work or billing.
 */
export function canRetryVisualConflict(error, attempt, { maxRetries = DEFAULT_CONFLICT_RETRIES } = {}) {
    return attempt < maxRetries
        && !error?.jobId
        && ['REVISION_CONFLICT', 'CHAT_CHANGED', 'IMAGE_SUBJECT_CONFLICT', 'IMAGE_QUEUE_FULL'].includes(error?.code);
}

function waitAbortable(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(Object.assign(new Error('The campaign changed before visual generation completed.'), { code: 'CAMPAIGN_CHANGED' }));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('The campaign changed before visual generation completed.'), { code: 'CAMPAIGN_CHANGED' }));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/**
 * Execute a visual inspect/prompt/queue operation, refreshing campaign state
 * and retrying on pre-job revision/subject/queue-full conflicts.
 */
export async function runWithVisualConflictRetry(operation, {
    assertCurrent,
    refreshCampaign,
    signal,
    maxRetries = DEFAULT_CONFLICT_RETRIES,
    retryDelayMs = 150,
    queueFullDelayMs = 1500,
} = {}) {
    for (let attempt = 0; ; attempt++) {
        if (signal?.aborted) {
            throw Object.assign(new Error('The campaign changed before visual generation completed.'), { code: 'CAMPAIGN_CHANGED' });
        }
        assertCurrent?.();
        try {
            return await operation(attempt);
        } catch (err) {
            if (signal?.aborted) {
                throw Object.assign(new Error('The campaign changed before visual generation completed.'), { code: 'CAMPAIGN_CHANGED' });
            }
            if (!canRetryVisualConflict(err, attempt, { maxRetries })) throw err;
            assertCurrent?.();
            if (typeof refreshCampaign === 'function') {
                try {
                    await refreshCampaign();
                } catch (refreshError) {
                    if (refreshError?.code === 'REVISION_CONFLICT') throw refreshError;
                }
            }
            const delayMs = err?.code === 'IMAGE_QUEUE_FULL' ? queueFullDelayMs : retryDelayMs;
            await waitAbortable(delayMs, signal);
            if (signal?.aborted) {
                throw Object.assign(new Error('The campaign changed before visual generation completed.'), { code: 'CAMPAIGN_CHANGED' });
            }
            assertCurrent?.();
        }
    }
}
