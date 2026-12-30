import { describe, expect, it } from 'vitest';
import { applyDungeonMapTransaction, formatDungeonMapForEvolution, normalizeDungeonMapDocument } from '../dungeon-reality.js';
import {
    MAX_CLASH_BATCH_SIZE,
    RESOLVE_CLASH_TOOL,
    RESOLVE_CLASH_TOOL_NAME,
    clashPairKey,
    executeResolveClash,
    executeResolveClashBatch,
    formatClashReceiptsForCorrection,
    reconcileClashCasualties,
} from '../map-clash-lib.js';

function makeDie(sequence) {
    let idx = 0;
    return (sides) => {
        const val = sequence[idx++ % sequence.length];
        return Math.max(1, Math.min(sides, val));
    };
}

function sampleDoc() {
    return normalizeDungeonMapDocument({
        version: 3,
        site: 'Millbrook Village',
        kind: 'SETTLEMENT',
        areas: [
            { id: 'approach', name: 'North Gate Approach', knowledge: 'KNOWN', geometry: ['Dirt road.'], connections: [{ to: 'gate', state: 'OPEN', detail: '' }] },
            { id: 'gate', name: 'North Gate', knowledge: 'KNOWN', geometry: ['Stone gatehouse.'], connections: [{ to: 'approach', state: 'OPEN', detail: '' }] },
        ],
        assets: [
            { id: 'raiders', kind: 'GROUP', name: 'Goblin raiders', location: 'approach', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 8, detail: 'Hungry raiders.' },
            { id: 'militia', kind: 'GROUP', name: 'Village militia', location: 'gate', state: 'ALERT', knowledge: 'KNOWN', count: 6, detail: 'Holding the gate.' },
            { id: 'captain', kind: 'CREATURE', name: 'Captain Varen', location: 'gate', state: 'ACTIVE', knowledge: 'KNOWN', detail: 'Veteran officer.' },
            { id: 'dead-scout', kind: 'CREATURE', name: 'Dead scout', location: 'approach', state: 'DEAD', knowledge: 'KNOWN', detail: 'Already fallen.' },
            { id: 'barricade', kind: 'OBJECT', name: 'Timber barricade', location: 'gate', state: 'INTACT', knowledge: 'KNOWN', detail: 'Oak hurdle.' },
        ],
    });
}

function baseArgs(overrides = {}) {
    return {
        attacker_ids: ['raiders'],
        defender_ids: ['militia'],
        attacker_quality: 'irregular',
        defender_quality: 'trained',
        fortification: 'none',
        tactical_edge: 'even',
        engagement: 'assault',
        objective: 'force the north gate',
        ...overrides,
    };
}

describe('map-clash-lib (ResolveClash autoresolve)', () => {
    it('exports a valid batch OpenAI function tool schema and canonical pair key', () => {
        expect(RESOLVE_CLASH_TOOL.type).toBe('function');
        expect(RESOLVE_CLASH_TOOL.function.name).toBe(RESOLVE_CLASH_TOOL_NAME);
        expect(RESOLVE_CLASH_TOOL.function.parameters.required).toEqual(['clashes']);
        expect(RESOLVE_CLASH_TOOL.function.parameters.properties.clashes.minItems).toBe(1);
        expect(RESOLVE_CLASH_TOOL.function.parameters.properties.clashes.maxItems).toBe(MAX_CLASH_BATCH_SIZE);
        expect(RESOLVE_CLASH_TOOL.function.parameters.properties.clashes.items.required).toEqual([
            'attacker_ids', 'defender_ids', 'attacker_quality', 'defender_quality',
            'fortification', 'engagement', 'objective',
        ]);
        expect(clashPairKey(['b', 'a'], ['d', 'c'])).toBe(clashPairKey(['a', 'b'], ['c', 'd']));
    });

    it('keeps authoritative server rejection for empty and oversized clash batches', () => {
        const expected = { ok: false, error: `"clashes" must be an array of 1 to ${MAX_CLASH_BATCH_SIZE} clash objects.` };
        expect(executeResolveClashBatch({ clashes: [] }, sampleDoc())).toEqual(expected);
        expect(executeResolveClashBatch({
            clashes: Array.from({ length: MAX_CLASH_BATCH_SIZE + 1 }, () => baseArgs()),
        }, sampleDoc())).toEqual(expected);
    });

    it('resolves multiple simultaneous clashes in one batch, clamps net_mod to [-6, 6], and caches repeats', () => {
        const doc = sampleDoc();
        doc.assets.push(
            { id: 'rear-raiders', kind: 'GROUP', name: 'Rear raiders', location: 'approach', state: 'ACTIVE', knowledge: 'UNREVEALED', count: 3, detail: 'Flanking.' },
            { id: 'rear-guards', kind: 'GROUP', name: 'Rear guards', location: 'gate', state: 'ALERT', knowledge: 'KNOWN', count: 12, detail: 'Heavily armored.' },
        );
        const cache = new Map();
        const batch = executeResolveClashBatch({
            clashes: [
                baseArgs({ objective: 'north gate assault' }),
                baseArgs({
                    attacker_ids: ['rear-raiders'], defender_ids: ['rear-guards'],
                    attacker_quality: 'rabble', defender_quality: 'elite',
                    fortification: 'fortified', tactical_edge: 'defender_ambush',
                    objective: 'rear millrace door',
                }),
            ],
        }, doc, { rollDie: makeDie([4, 3, 3, 3, 50]), cache });
        expect(batch.ok).toBe(true);
        expect(batch.results).toHaveLength(2);
        expect(batch.newReceipts).toHaveLength(2);
        expect(batch.results[0].obligation.length).toBeGreaterThan(10);
        expect(batch.results[0].binding_instruction).toContain('evidence "EVOLVED"');
        expect(batch.results[0].binding_instruction).toContain('OUT of map detail and cause');
        // Extreme mismatch must still be clamped to -6 so boxcars vs snake eyes can upset.
        expect(batch.results[1].rolls.net_mod).toBe(-6);

        // Calling the same pair again returns the cached receipt without rerolling.
        const replay = executeResolveClashBatch({
            clashes: [baseArgs({ attacker_quality: 'elite', defender_quality: 'rabble', fortification: 'none' })],
        }, doc, { rollDie: makeDie([6, 6, 1, 1, 50]), cache, nextClashIndex: 3 });
        expect(replay.ok).toBe(true);
        expect(replay.newReceipts).toHaveLength(0);
        expect(replay.results[0].cached).toBe(true);
        expect(replay.results[0].rolls).toEqual(batch.results[0].rolls);

        // Single flat clash object fallback still works.
        const flat = executeResolveClashBatch(baseArgs(), doc, { rollDie: makeDie([4, 4, 3, 3, 50]) });
        expect(flat.ok).toBe(true);
        expect(flat.results).toHaveLength(1);
    });

    it('rejects missing, non-living, overlapping, dead, and frozen-area assets', () => {
        const doc = sampleDoc();
        expect(executeResolveClash(baseArgs({ attacker_ids: ['missing'] }), doc).ok).toBe(false);
        expect(executeResolveClash(baseArgs({ attacker_ids: ['barricade'] }), doc).ok).toBe(false);
        expect(executeResolveClash(baseArgs({ attacker_ids: ['dead-scout'] }), doc).ok).toBe(false);
        expect(executeResolveClash(baseArgs({ attacker_ids: ['raiders'], defender_ids: ['raiders'] }), doc).ok).toBe(false);
        expect(executeResolveClash(baseArgs(), doc, { frozenAreaIds: ['approach'] }).error).toContain('PLAYER_BUBBLE_FROZEN');
        expect(executeResolveClash(baseArgs({ attacker_quality: 'godlike' }), doc).ok).toBe(false);
    });

    it('reads authoritative headcounts directly from the map document', () => {
        const res = executeResolveClash(baseArgs({
            attacker_ids: ['raiders'],
            defender_ids: ['militia', 'captain'],
            attacker_count: 99,
        }), sampleDoc(), { rollDie: makeDie([4, 4, 3, 3, 50]) });
        expect(res.ok).toBe(true);
        expect(res.receipt.attacker.starting_count).toBe(8);
        expect(res.receipt.defender.starting_count).toBe(7);
    });

    it('maps margin thresholds cleanly to all five outcome bands', () => {
        const doc = sampleDoc();
        const cases = [
            { dice: [6, 6, 1, 1, 50], expected: 'decisive_attacker' }, // +10 + netMod(1) = +11
            { dice: [4, 4, 3, 3, 50], expected: 'costly_attacker' },   // +2 + netMod(1) = +3
            { dice: [3, 3, 4, 3, 50], expected: 'stalemate' },         // -1 + netMod(1) = 0
            { dice: [2, 3, 4, 4, 50], expected: 'costly_defender' },   // -3 + netMod(1) = -2
            { dice: [1, 1, 6, 5, 50], expected: 'decisive_defender' }, // -9 + netMod(1) = -8
        ];
        for (const c of cases) {
            const res = executeResolveClash(baseArgs(), doc, { rollDie: makeDie(c.dice) });
            expect(res.ok).toBe(true);
            expect(res.receipt.outcome).toBe(c.expected);
            const { attacker, defender } = res.receipt;
            expect(attacker.surviving_count).toBe(attacker.starting_count - attacker.killed);
            expect(attacker.wounded).toBeLessThanOrEqual(attacker.surviving_count);
            expect(defender.surviving_count).toBe(defender.starting_count - defender.killed);
            expect(defender.wounded).toBeLessThanOrEqual(defender.surviving_count);
        }
    });

    it('protects solo creatures during skirmish losses and preserves receipts in correction prompt', () => {
        const doc = sampleDoc();
        doc.assets.push({ id: 'lone-scout', kind: 'CREATURE', name: 'Lone scout', location: 'approach', state: 'ACTIVE', knowledge: 'UNREVEALED', detail: 'Scout.' });
        const res = executeResolveClash(baseArgs({
            attacker_ids: ['lone-scout'],
            defender_ids: ['captain'],
            attacker_quality: 'irregular',
            defender_quality: 'veteran',
            engagement: 'skirmish',
        }), doc, { rollDie: makeDie([2, 2, 4, 4, 50, 80]) });
        expect(res.ok).toBe(true);
        expect(res.receipt.attacker.killed).toBe(0);
        expect(res.receipt.attacker.wounded).toBe(1);
        const text = formatClashReceiptsForCorrection([res.receipt]);
        expect(text).toContain('RESOLVED CLASHES (BINDING');
        expect(text).toContain(res.receipt.outcome);
    });

    it('produces realistic Monte Carlo odds (fortified defenders win most, upsets still happen)', () => {
        const doc = sampleDoc();
        let seed = 1234567;
        const rng = (sides) => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return (seed % sides) + 1;
        };
        let defWins = 0;
        let attWins = 0;
        for (let i = 0; i < 2000; i++) {
            const res = executeResolveClash(baseArgs({ fortification: 'barricaded' }), doc, { rollDie: rng });
            expect(res.ok).toBe(true);
            if (res.receipt.outcome.endsWith('_defender')) defWins++;
            if (res.receipt.outcome.endsWith('_attacker')) attWins++;
        }
        expect(defWins).toBeGreaterThan(attWins * 2);
        expect(attWins).toBeGreaterThan(100); // Upsets remain genuinely possible
    });

    it('reconciles casualties with a ceiling, blocks ghost departures on 0 survivors, and avoids double-deducting', () => {
        const doc = sampleDoc();
        const receipts = [{
            clash_id: 'clash-1',
            objective: 'storm gate',
            attacker: { asset_ids: ['raiders'], starting_count: 8, killed: 5, wounded: 2, surviving_count: 3, morale: 'broken' },
            defender: { asset_ids: ['militia', 'captain'], starting_count: 7, killed: 2, wounded: 1, surviving_count: 5, morale: 'pressed' },
        }];

        // Case 1: Model already applied SET_ASSET count=3 on raiders and count=4 on militia (no double-deduction!).
        const alreadyReduced = structuredClone(doc);
        alreadyReduced.assets.find(a => a.id === 'raiders').count = 3;
        alreadyReduced.assets.find(a => a.id === 'militia').count = 3;
        const noopRes = reconcileClashCasualties(alreadyReduced, [], receipts, { currentTime: 'Day 1, 16:00' });
        expect(noopRes.changed).toBe(false);
        expect(noopRes.document.assets.find(a => a.id === 'raiders').count).toBe(3);
        expect(noopRes.document.assets.find(a => a.id === 'militia').count).toBe(3);

        // Case 2: Model forgot count on militia AND departed raiders with stale count=8.
        const mapWithDeparted = structuredClone(doc);
        const departedCarrier = mapWithDeparted.assets.find(a => a.id === 'raiders');
        mapWithDeparted.assets = mapWithDeparted.assets.filter(a => a.id !== 'raiders');
        const clamped = reconcileClashCasualties(mapWithDeparted, [{
            assetId: 'raiders',
            carrier: departedCarrier,
            cargo: [{ id: 'satchel', kind: 'OBJECT', name: 'Satchel', location: 'raiders', state: 'INTACT', knowledge: 'UNREVEALED', detail: '' }],
        }], receipts, { currentTime: 'Day 1, 16:00' });
        expect(clamped.changed).toBe(true);
        expect(clamped.departures).toHaveLength(1);
        expect(clamped.departures[0].carrier.count).toBe(3);
        expect(clamped.document.assets.find(a => a.id === 'militia').count).toBe(4); // 4 + captain(1) = 5
        expect(clamped.document.assets.find(a => a.id === 'captain').state).toBe('ACTIVE');

        // Case 3: Total wipe (surviving_count=0) blocks ghost departure and restores dead carrier + dropped cargo.
        const wiped = reconcileClashCasualties(mapWithDeparted, [{
            assetId: 'raiders',
            carrier: departedCarrier,
            cargo: [{ id: 'satchel', kind: 'OBJECT', name: 'Satchel', location: 'raiders', state: 'INTACT', knowledge: 'UNREVEALED', detail: '' }],
        }], [{
            clash_id: 'clash-2',
            objective: 'last stand',
            attacker: { asset_ids: ['raiders'], starting_count: 8, killed: 8, wounded: 0, surviving_count: 0, morale: 'broken' },
            defender: { asset_ids: ['militia'], starting_count: 6, killed: 0, wounded: 0, surviving_count: 6, morale: 'steady' },
        }], { currentTime: 'Day 1, 18:00' });
        expect(wiped.changed).toBe(true);
        expect(wiped.departures).toHaveLength(0);
        expect(wiped.document.assets.find(a => a.id === 'raiders')).toMatchObject({ state: 'DEAD', location: 'approach' });
        expect(wiped.document.assets.find(a => a.id === 'raiders').count).toBeUndefined();
        expect(wiped.document.assets.find(a => a.id === 'satchel')).toMatchObject({ location: 'approach' });
        expect(wiped.adjustments).toEqual([{ assetId: 'raiders', action: 'blocked_ghost_departure', fromCount: 8, toCount: 0 }]);
    });
});

describe('Champion casualties', () => {
    const clash = baseArgs({ defender_ids: ['captain'], engagement: 'desperate' });
    function fixture() {
        const doc = sampleDoc();
        doc.assets[2].is_champion = true;
        doc.assets[2].entity_id = 'persistent-id';
        return doc;
    }
    const defeat = (doc, hit, save) => executeResolveClash(clash, doc, {
        day: 5, rollDie: makeDie([6, 6, 1, 1, ...Array(8).fill(100), hit, save]),
    }).receipt;

    it('leaves the objective lost, binds the roll, blocks a second save and records recovery', () => {
        const doc = fixture();
        const receipt = defeat(doc, 1, 70);
        expect(receipt.outcome).toBe('decisive_attacker');
        expect(receipt.defender).toMatchObject({ killed: 0, wounded: 1, surviving_count: 1 });
        expect(formatClashReceiptsForCorrection([receipt])).toContain('captain alive=1');
        const hurt = reconcileClashCasualties(doc, [], [receipt]).document;
        expect(hurt.assets[2].critical_wound).toMatchObject({ active: true, until_day: 8 });
        expect(formatDungeonMapForEvolution(hurt)).toContain('is_champion=true');
        expect(reconcileClashCasualties(hurt, [], [receipt]).changed).toBe(false);
        const lethal = defeat(hurt, 1, 1);
        expect(lethal.defender.killed).toBe(1);
        expect(lethal.defender.assignments[0].save).toEqual({ blocked: 'critical_wound' });
        expect(lethal.rolls.defender_power).toBe(0.85);
        const cause = 'Safe behind the gate with four days of surgical care.';
        const heal = day => applyDungeonMapTransaction(hurt, { operation_id: 'recover-1', operations: [{
            op: 'SET_ASSET', evidence: 'EVOLVED', asset_id: 'captain', recover_critical: true, cause,
            detail: 'Walking unaided again.',
        }] }, { evolutionDay: day, currentTime: `Day ${day}, 12:00` });
        expect(heal(7).ok).toBe(false);
        const recovered = heal(8);
        expect(recovered.errors || []).toEqual([]);
        expect(recovered.document.assets[2].critical_wound).toMatchObject({ active: false, recovery_cause: cause });
        expect(defeat(recovered.document, 1, 70).defender.killed).toBe(0);
    });

    it('can die on the first hit and never rolls for an ordinary wound', () => {
        expect(defeat(fixture(), 1, 71).defender.killed).toBe(1);
        expect(defeat(fixture(), 100, 1).defender.assignments[0].save).toBeUndefined();
        const group = fixture();
        Object.assign(group.assets[2], { kind: 'GROUP', count: 1 });
        expect(defeat(group, 1, 1).defender.killed).toBe(1);
    });

    it('allocates mixed losses without replacing a saved casualty and carries the injury on departure', () => {
        const doc = fixture();
        const mixed = { ...clash, defender_ids: ['captain', 'militia'] };
        const rollDie = makeDie([6, 6, 1, 1, ...Array(8).fill(100), 1, ...Array(6).fill(100), 1, 1]);
        const cache = new Map();
        const receipt = executeResolveClashBatch(mixed, doc, { rollDie, cache }).newReceipts[0];
        expect(receipt.defender).toMatchObject({ killed: 0, wounded: 1, surviving_count: 7 });
        expect(receipt.defender.assignments[0].save.survived).toBe(true);
        const replay = executeResolveClashBatch(mixed, doc, { cache, rollDie: () => { throw Error('rerolled'); } });
        expect(replay.results[0].defender).toEqual(receipt.defender);
        const [carrier] = doc.assets.splice(2, 1);
        doc.assets[1].count = 5;
        const result = reconcileClashCasualties(doc, [{ carrier }], [receipt]);
        expect(result.document.assets[1].count).toBe(6);
        expect(result.departures[0].carrier.critical_wound.active).toBe(true);
    });
});
