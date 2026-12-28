import { runWorldSimulationTick } from './world-simulation-worker.js';

/** Server-owned continuous author simulation. Schedules and jobs survive restarts. */
export class WorldSimulationScheduler {
    constructor({ runtime, coordinator, pollIntervalMs = 1000, execute = runWorldSimulationTick } = {}) {
        if (!runtime || !coordinator) throw new TypeError('World simulation scheduler dependencies are required.');
        this.runtime = runtime;
        this.coordinator = coordinator;
        this.pollIntervalMs = Math.max(25, Number(pollIntervalMs) || 1000);
        this.execute = execute;
        this.timer = null;
        this.running = null;
        this.controller = null;
        this.stopped = false;
    }

    start() {
        if (this.timer || this.controller) return;
        this.stopped = false;
        this.controller = new AbortController();
        const poll = () => {
            if ((this.stopped || this.controller?.signal.aborted)) return;
            void this.runDue().catch(error => console.error('[Multihog] World simulation scheduler failed.', error));
            if ((this.stopped || this.controller?.signal.aborted)) return;
            this.timer = setTimeout(poll, this.pollIntervalMs);
            this.timer.unref?.();
        };
        poll();
    }

    stop() {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.controller?.abort();
        this.controller = null;
    }

    async runDue() {
        if (this.running) return this.running;
        this.running = this.#runDue();
        try { return await this.running; } finally { this.running = null; }
    }

    async #runDue() {
        let processed = 0, queued = 0;
        for (const world of this.runtime.list()) {
            if ((this.stopped || this.controller?.signal.aborted)) break;
            try {
                // Resume durable manual or interrupted jobs even when their next
                // continuous slot is still in the future.
                const result = await this.execute({ runtime: this.runtime, coordinator: this.coordinator,
                    worldId: world.worldId, signal: this.controller?.signal });
                if (result?.queued) processed++;
                if (world.status === 'failed' || result?.run?.status === 'failed') continue;
                const tick = this.runtime.queueDueSchedule(world.worldId);
                if (!tick) continue;
                queued++;
                await this.execute({ runtime: this.runtime, coordinator: this.coordinator,
                    worldId: world.worldId, signal: this.controller?.signal });
            } catch (error) {
                if ((this.stopped || this.controller?.signal.aborted) || ['REVISION_CONFLICT', 'WORLD_SIMULATION_IN_PROGRESS',
                    'GENERATION_JOB_LEASE_CONFLICT'].includes(error?.code)) continue;
                console.error(`[Multihog] World simulation ${world.worldId} failed.`, error);
            }
        }
        return { processed, queued };
    }
}
