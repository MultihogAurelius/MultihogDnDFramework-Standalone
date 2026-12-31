import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    canRetryVisualConflict,
    enqueueCampaignVisualWork,
    getCampaignVisualQueueDepth,
    runWithVisualConflictRetry,
} from '../../../multihog/visual-generation-queue.js';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('campaign visual generation queue', () => {
    it('serializes work strictly FIFO per campaign while independent campaigns run in parallel', async () => {
        const events = [];
        let releaseA1;
        let releaseB1;
        const a1Started = new Promise(resolve => {
            void enqueueCampaignVisualWork('campaign-a', async () => {
                events.push('a1:start');
                resolve();
                await new Promise(done => { releaseA1 = done; });
                events.push('a1:end');
                return 'a1';
            });
        });
        const a2 = enqueueCampaignVisualWork('campaign-a', async () => {
            events.push('a2');
            return 'a2';
        });
        const b1 = enqueueCampaignVisualWork('campaign-b', async () => {
            events.push('b1:start');
            await new Promise(done => { releaseB1 = done; });
            events.push('b1:end');
            return 'b1';
        });

        await a1Started;
        await vi.waitFor(() => expect(events).toContain('b1:start'));
        expect(events).toEqual(['a1:start', 'b1:start']);
        expect(getCampaignVisualQueueDepth('campaign-a')).toBe(2);
        expect(getCampaignVisualQueueDepth('campaign-b')).toBe(1);

        releaseB1();
        expect(await b1).toBe('b1');
        expect(getCampaignVisualQueueDepth('campaign-b')).toBe(0);
        expect(events).not.toContain('a2');

        releaseA1();
        expect(await a2).toBe('a2');
        expect(events).toEqual(['a1:start', 'b1:start', 'b1:end', 'a1:end', 'a2']);
        expect(getCampaignVisualQueueDepth('campaign-a')).toBe(0);
    });

    it('handles 9,000+ rapid enqueues synchronously in exact FIFO order', async () => {
        const count = 9005;
        const order = [];
        const promises = [];
        for (let i = 0; i < count; i++) {
            promises.push(enqueueCampaignVisualWork('burst-campaign', async () => {
                order.push(i);
                return i;
            }));
        }
        expect(getCampaignVisualQueueDepth('burst-campaign')).toBe(count);
        const results = await Promise.all(promises);
        expect(results.length).toBe(count);
        expect(order.length).toBe(count);
        expect(order[0]).toBe(0);
        expect(order[count - 1]).toBe(count - 1);
        for (let i = 0; i < count; i++) {
            if (order[i] !== i) throw new Error(`Expected FIFO index ${i}, got ${order[i]}`);
        }
        expect(getCampaignVisualQueueDepth('burst-campaign')).toBe(0);
    });

    it('skips remaining aborted items from a 9,000-item burst without running them', async () => {
        const count = 9000;
        const controller = new AbortController();
        let releaseFirst;
        let executed = 0;
        const promises = [];

        promises.push(enqueueCampaignVisualWork('abort-burst', async () => {
            executed++;
            await new Promise(resolve => { releaseFirst = resolve; });
        }, { signal: controller.signal }));
        for (let i = 1; i < count; i++) {
            promises.push(enqueueCampaignVisualWork('abort-burst', async () => {
                executed++;
            }, { signal: controller.signal }));
        }

        await vi.waitFor(() => expect(executed).toBe(1));
        controller.abort();
        releaseFirst();
        await Promise.all(promises);

        expect(executed).toBe(1);
        expect(getCampaignVisualQueueDepth('abort-burst')).toBe(0);
    });

    it('retries transient pre-job conflicts after refreshing campaign and never retries once jobId exists', async () => {
        for (const code of ['REVISION_CONFLICT', 'CHAT_CHANGED', 'IMAGE_SUBJECT_CONFLICT', 'IMAGE_QUEUE_FULL']) {
            expect(canRetryVisualConflict({ code }, 0)).toBe(true);
            expect(canRetryVisualConflict({ code, jobId: 'existing-job' }, 0)).toBe(false);
        }
        expect(canRetryVisualConflict({ code: 'INVALID_REQUEST' }, 0)).toBe(false);

        const steps = [];
        const refreshCampaign = vi.fn(async () => { steps.push('refresh'); });
        let attempts = 0;
        const value = await runWithVisualConflictRetry(async attempt => {
            attempts++;
            steps.push(`attempt:${attempt}`);
            if (attempt < 2) {
                throw Object.assign(new Error('conflict'), { code: attempt === 0 ? 'REVISION_CONFLICT' : 'IMAGE_QUEUE_FULL' });
            }
            return 'ok';
        }, {
            refreshCampaign,
            retryDelayMs: 1,
            queueFullDelayMs: 1,
        });

        expect(value).toBe('ok');
        expect(attempts).toBe(3);
        expect(refreshCampaign).toHaveBeenCalledTimes(2);
        expect(steps).toEqual(['attempt:0', 'refresh', 'attempt:1', 'refresh', 'attempt:2']);

        const queuedError = Object.assign(new Error('conflict after queue'), { code: 'IMAGE_SUBJECT_CONFLICT', jobId: 'job-1' });
        const queuedRefresh = vi.fn();
        await expect(runWithVisualConflictRetry(async () => { throw queuedError; }, {
            refreshCampaign: queuedRefresh,
            retryDelayMs: 1,
        })).rejects.toBe(queuedError);
        expect(queuedRefresh).not.toHaveBeenCalled();
    });

    it('rethrows fatal REVISION_CONFLICT from refreshCampaign without retrying', async () => {
        const refreshConflict = Object.assign(new Error('Overlapping local draft'), { code: 'REVISION_CONFLICT' });
        const operation = vi.fn(async () => {
            throw Object.assign(new Error('stale visual'), { code: 'REVISION_CONFLICT' });
        });
        await expect(runWithVisualConflictRetry(operation, {
            refreshCampaign: async () => { throw refreshConflict; },
            retryDelayMs: 1,
        })).rejects.toBe(refreshConflict);
        expect(operation).toHaveBeenCalledTimes(1);
    });

    it('maps aborted signal errors in catch to CAMPAIGN_CHANGED instead of REVISION_CONFLICT', async () => {
        const controller = new AbortController();
        await expect(runWithVisualConflictRetry(async () => {
            controller.abort();
            throw Object.assign(new Error('The portrait editor context changed.'), { code: 'REVISION_CONFLICT' });
        }, {
            signal: controller.signal,
            retryDelayMs: 1,
        })).rejects.toMatchObject({ code: 'CAMPAIGN_CHANGED' });
    });
});
