export function simulationEntry({ loaded, mapCount, clockReady, copy }) {
    if (!loaded) return { guidance: 'Create a blank world or open an existing campaign.' };
    if (mapCount == null) return { guidance: 'Map information is unavailable. Reopen Simulate a World to retry.' };
    if (!mapCount && !clockReady) return { guidance: 'Create a world from a blank premise or open an existing campaign.' };
    if (!mapCount) return copy
        ? { guidance: 'This copy has no maps yet. Advance time with regional reports.', run: true }
        : { guidance: 'This world has no maps yet. Simulate regional events in a separate chat. The original stays unchanged.', branch: true };
    if (!clockReady) return { guidance: 'Set the starting time in the Evolution Sandbox before simulating this campaign.', exportable: true };
    if (copy) return { guidance: 'You are in a separate simulation chat. Running time here leaves the original campaign unchanged.', run: true, exportable: true };
    return { guidance: 'Start a simulation in a separate chat using the current campaign’s maps, history and clock. The original stays unchanged. You choose when to advance time.', branch: true, exportable: true };
}

/** Duration in hours, including a final short tick. A continuous run never
 * calculates an infinite list or queues a second tick while one is in flight. */
export function simulationSchedule(hours, step, continuous = false) {
    if (![hours, step].every(value => Number.isSafeInteger(value) && value > 0 && value <= 876000)) {
        throw new Error('Use whole hours between 1 and 876000.');
    }
    const count = continuous ? Infinity : Math.ceil(hours / step);
    const interval = continuous ? step : Math.min(step, hours);
    const last = continuous ? interval : hours - (count - 1) * interval;
    return { count, interval, last, label: continuous ? `Every ${interval} h until stopped`
        : `${count} tick${count === 1 ? '' : 's'} · ${interval} h each${last !== interval ? ' except the final ' + last + ' h' : ''} · ${hours} h total` };
}

export async function runSimulation({ schedule, instruction, send, stopped, afterTick }) {
    let ticks = 0;
    while (ticks < schedule.count && !stopped()) {
        const hours = ticks + 1 === schedule.count ? schedule.last : schedule.interval;
        const result = await send({ advanceMinutes: hours * 60, instruction: ticks ? '' : instruction });
        if (result.detached) throw new Error('The active world changed.');
        if (result.status === 'aborted' && stopped()) break;
        const map = result.jobs?.find(row => row.kind === 'map-evolution');
        if (map?.output?.timeLabel) {
            ticks++;
            await afterTick(ticks, map.output);
        }
        if (result.status !== 'finalized' || !map?.output?.timeLabel) {
            const error = result.jobs?.find(row => row.error)?.error;
            throw new Error([map?.output?.timeLabel ? 'Time committed. Check regional progression before continuing.' : 'Simulation stopped.',
                error?.message || result.status].join(' '));
        }
    }
    return ticks;
}

export function filterTimeline(records, { siteId, room, faction, subject }) {
    const matches = (text, query) => !query || String(text || '').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
    return records.map(tick => ({ ...tick, changes: tick.changes.filter(change =>
        (!siteId || change.siteId === siteId || change.after?.toSiteId === siteId)
        && (!room || change.rooms.includes(room))
        && (!faction || [change.before, change.after].some(row => matches(row?.faction, faction)))
        && matches(change.subject + ' ' + change.name, subject)) }));
}
