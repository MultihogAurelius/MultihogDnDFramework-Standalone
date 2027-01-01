import { executeMapEvolutionJob, MAP_EVOLUTION_LEASE_MS } from './map-evolution-executor.js';
import { MultihogStateError } from './errors.js';

function workerError(error) {
    if (error instanceof MultihogStateError) return { code: error.code, message: error.message, details: error.details };
    return { code: 'MAP_EVOLUTION_EXECUTION_FAILED', message: 'The independent world tick failed unexpectedly.' };
}

/** Execute one claimed production World Evolution job with chats = null. */
export async function runWorldSimulationTick({ runtime, coordinator, worldId, jobId = null, runId = null,
    provider: suppliedProvider = null, signal } = {}) {
    let requestedRun = null;
    if (runId) {
        requestedRun = runtime.getGenerationRun(runId);
        const matchesWorld = requestedRun.worldId === worldId;
        const matchesJob = !jobId || requestedRun.jobs.some(job => job.id === jobId);
        if (!matchesWorld || !matchesJob) {
            throw new MultihogStateError('The requested world run and job do not match.', 'WORLD_SIMULATION_RUN_MISMATCH', 409);
        }
        // A run-only replay must never claim an unrelated eligible job.
        if (!jobId) return { queued: false, run: requestedRun };
    }
    const job = runtime.claimNextJob(worldId, { jobId });
    if (!job) return { queued: false, run: requestedRun };
    runtime.recordLiveProgress?.(worldId, job.runId, { reset: true, phase: 'Starting tick…' });
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) controller.abort();
    const upstream = suppliedProvider || coordinator?.provider || { async* dispatch() {
        throw new MultihogStateError('No generation provider is configured for independent simulation.', 'PROVIDER_UNAVAILABLE', 503);
    } };
    const renew = () => runtime.renewJobLease({ jobId: job.id, leaseToken: job.leaseToken, leaseMs: MAP_EVOLUTION_LEASE_MS });
    const heartbeat = setInterval(() => {
        if (controller.signal.aborted) return;
        try { renew(); } catch { controller.abort(); }
    }, Math.min(60000, MAP_EVOLUTION_LEASE_MS / 2));
    heartbeat.unref?.();
    let round = 0;
    const provider = {
        async* dispatch(request) {
            controller.signal.throwIfAborted();
            renew();
            round++;
            runtime.recordLiveProgress?.(worldId, job.runId, {
                round,
                phase: round > 1 ? `Model round ${round}…` : 'Waiting for model…',
            });
            const requestSignal = request.signal ? AbortSignal.any([controller.signal, request.signal]) : controller.signal;
            for await (const event of upstream.dispatch({ ...request, signal: requestSignal })) {
                controller.signal.throwIfAborted();
                if (event?.type === 'reasoning' && event.text) {
                    runtime.recordLiveProgress?.(worldId, job.runId, {
                        phase: round > 1 ? `Thinking (round ${round})…` : 'Thinking…',
                        reasoningDelta: event.text,
                    });
                } else if (event?.type === 'tool_call' && event.name) {
                    runtime.recordLiveProgress?.(worldId, job.runId, {
                        phase: `Calling ${event.name}`,
                        toolCall: event.name,
                    });
                } else if (event?.type === 'delta' && event.text) {
                    runtime.recordLiveProgress?.(worldId, job.runId, {
                        phase: round > 1 ? `Writing response (round ${round})…` : 'Writing response…',
                        outputDelta: event.text,
                    });
                }
                yield event;
            }
            controller.signal.throwIfAborted();
        },
    };
    try {
        await executeMapEvolutionJob({
            repository: runtime, chats: null, lore: runtime.lore, job, provider,
            directories: coordinator?.directories, readSecret: coordinator?.readSecret,
            testHooks: coordinator?.testHooks || {},
        });
    } catch (error) {
        if (!controller.signal.aborted) {
            try { runtime.completeJob({ jobId: job.id, leaseToken: job.leaseToken, error: workerError(error) }); } catch (completionError) {
                if (completionError.code !== 'GENERATION_JOB_LEASE_CONFLICT') throw completionError;
            }
        }
    } finally {
        clearInterval(heartbeat);
        signal?.removeEventListener('abort', onAbort);
        runtime.clearLiveProgress?.(worldId);
    }
    return { queued: true, run: runtime.getGenerationRun(job.runId) };
}
