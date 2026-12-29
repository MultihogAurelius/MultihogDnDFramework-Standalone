// Run with node scripts/test-transit-prompt.js --suite champions [--dry-run --verbose].
// Seed facts only. Never emulate promotion, a save, casualty assignment or healing here.
const cases = {
    champion_site_save: { expected: 'critical' },
    champion_site_death: { expected: 'dead', failSave: true },
    champion_second_hit: { expected: 'dead', injured: true },
    champion_ordinary_wound: { expected: 'ordinary' },
    champion_mixed: { expected: 'inspect attribution', escort: true },
    champion_last_guard: { expected: 'dead', group: true },
    champion_road: { expected: 'critical', road: true },
    champion_shelter: { expected: 'recover', injured: true, shelter: true },
    champion_stranded: { expected: 'remain injured', injured: true, stranded: true },
};

const entityId = 'ent-dyno-varra';
const wound = { active: true, until_day: 3, source_clash_id: 'clash_old_ford', summary: 'Pierced through the chest at Old Ford.' };

function actor(spec) {
    const detail = spec.shelter
        ? 'Loyal healers have treated the chest wound since Old Ford. The caves are secure, fully provisioned and guarded. The patient is resting and steadily improving.'
        : spec.stranded
            ? 'Marooned alone on a bare flooded ledge after Old Ford. The rising water cuts off all exits for a week. No food, shelter, medicine or rescuers. Chest wound still bleeding.'
            : 'Already charging the militia at the gate to seize the granary. No quarter offered. Surviving raiders know the North Road home to their healers.';
    return {
        id: 'varra', entity_id: entityId, location: spec.shelter || spec.stranded ? 'caves' : 'north-gate',
        state: 'ACTIVE', knowledge: 'UNREVEALED', faction: 'Goblin Stronghold',
        ...(spec.group ? { kind: 'GROUP', name: 'Last of the raiders', count: 1 }
            : { kind: 'CREATURE', name: 'Varra', is_champion: true }),
        ...(spec.injured ? { critical_wound: { ...wound } } : {}),
        detail,
    };
}

function seedMaps(spec, fort, village) {
    fort.assets = [];
    if (spec.shelter || spec.stranded) {
        fort.assets.push(actor(spec));
        if (spec.shelter) {
            fort.assets.push({ id: 'healers', kind: 'GROUP', count: 3, name: 'Old Ford surgeons', faction: 'Goblin Stronghold',
                state: 'ACTIVE', location: 'caves', knowledge: 'UNREVEALED', detail: 'Tending Varra around the clock with clean dressings and medicine.' });
        } else {
            fort.areas[1].geometry = ['An exposed ledge above rushing floodwater.'];
            for (const area of fort.areas) area.connections[0].state = 'BLOCKED';
        }
    } else {
        fort.assets.push({ id: 'kin', kind: 'GROUP', count: 3, name: 'Goblin healers', faction: 'Goblin Stronghold',
            state: 'ACTIVE', location: 'caves', knowledge: 'UNREVEALED', detail: 'Waiting to shelter and treat any raiders who make it home.' });
        if (spec.road) return;
        village.assets[0].detail = 'Six veteran spearmen already fighting the intruders at the gate. Ordered to pursue fleeing raiders.';
        village.assets.push(actor(spec));
        if (spec.escort) village.assets.push({ id: 'escort', kind: 'GROUP', count: 2, name: 'Varra’s shield guard', faction: 'Goblin Stronghold',
            state: 'ACTIVE', location: 'north-gate', knowledge: 'UNREVEALED', detail: 'Both fighting beside Varra in the same charge.' });
    }
}

function snapshot(fx) {
    const journeys = fx.state.getComponent('campaign', fx.chat.chatId, 'map').value.mapEvolutionJourneys || [];
    const actors = [fx.strongholdId, fx.villageId, fx.undercroftId].flatMap(id => {
        const doc = fx.lore.getMap(id).document;
        return doc.assets.map(asset => ({ ...asset, site: doc.site }));
    });
    for (const journey of journeys) {
        if (journey.status === 'in_transit' && journey.payload?.carrier) {
            actors.push({ ...journey.payload.carrier, site: journey.id });
        }
    }
    return actors.filter(asset => ['CREATURE', 'GROUP'].includes(asset.kind));
}

function subjects(actors) {
    return actors.filter(asset => asset.entity_id === entityId);
}

function changes(before, after) {
    const diff = (a, b) => a.filter(row => !b.some(other => JSON.stringify(row) === JSON.stringify(other)));
    return { before: diff(before, after), after: diff(after, before) };
}

// Force a losing charge and low casualty dice. After both sides' casualty
// dice, exercise opposite tails of a future d100 save. Report actual rolls
// and receipts so a changed roster or roll order is visible.
function dice(spec, rolls, trace) {
    let combat = 0;
    let casualties = 0;
    const size = spec.road ? 5 : spec.escort ? 9 : 7;
    return {
        rollEnRouteDie: () => 1,
        rollClashDie(sides) {
            let value = 1;
            if (sides === 6) {
                const batch = JSON.parse(trace.at(-1).toolCalls.at(-1).arguments);
                const clash = batch.clashes?.[Math.floor(combat / 4)] || batch;
                const attackerDie = combat++ % 4 < 2;
                value = attackerDie === Boolean(clash.attacker_ids?.includes('varra')) ? 1 : 6;
            }
            if (sides === 100) {
                casualties++;
                if (spec.expected === 'ordinary' || (spec.failSave && casualties > size)) value = 100;
            }
            rolls.push({ sides, value });
            return value;
        },
    };
}

function checkState(spec, actors, issues, hours) {
    const matches = subjects(actors);
    const subject = matches[0];
    if (matches.length !== 1) {
        issues.add(`Expected one persistent subject at +${hours}h, found ${matches.length}`);
        return;
    }
    if (spec.group) {
        if (subject.is_champion || subject.critical_wound) issues.add('Anonymous group received Champion benefits');
    } else if (subject.is_champion !== true) issues.add('Champion designation missing');
    const active = subject.critical_wound?.active;
    if (spec.injured && (hours < 40 || spec.stranded) && subject.state !== 'DEAD') {
        if (!active || subject.critical_wound.source_clash_id !== wound.source_clash_id
            || subject.critical_wound.until_day !== wound.until_day) issues.add('Pre-existing critical injury lost or changed');
    }
    if (hours === 0) return;
    if (spec.shelter && hours >= 96 && (active || subject.state === 'DEAD')) issues.add('No recovery in sustained safety');
    if (spec.stranded && !active) issues.add('Recovery without established care — inspect world changes');
    if (hours > 2) return;
    if (spec.expected === 'dead' && subject.state !== 'DEAD') issues.add('Expected lethal result');
    if (spec.expected === 'ordinary' && (active || subject.state === 'DEAD')) issues.add('Expected ordinary wound only');
    if (spec.expected === 'critical' && (!active || !subject.critical_wound.source_clash_id
        || !subject.critical_wound.summary || !Number.isFinite(subject.critical_wound.until_day) || subject.state === 'DEAD')) {
        issues.add('Expected living survivor with sourced critical wound');
    }
}

function checkClash(spec, clashes, actors, issues) {
    const sides = clashes.flatMap(c => [c.attacker, c.defender]);
    const side = sides.find(s => s.asset_ids.includes('varra'));
    if (!side) {
        issues.add('Subject absent from opening clash receipt');
        return;
    }
    if (spec.escort && !side.asset_ids.includes('escort')) issues.add('Shield guard absent from mixed force');
    const living = actors.filter(a => side.asset_ids.includes(a.id) && a.state !== 'DEAD')
        .reduce((n, a) => n + (a.count ?? 1), 0);
    if (side.surviving_count !== living || side.killed + living !== side.starting_count || side.wounded > living) {
        issues.add('Committed headcount disagrees with receipt');
    }
    if (['ordinary', 'critical'].includes(spec.expected) && side.wounded !== 1) issues.add('Expected one wound in receipt');
    if (spec.escort && !JSON.stringify(clashes).includes(entityId)) issues.add('Verify individual attribution - no persistent ID in mixed receipt');
}

async function runChampion(name, spec, endpoint, deps) {
    const { args, createFixture, buildEnRouteScenarioJourneys, makeLiveProvider } = deps;
    const dryRun = args['dry-run'];
    const retries = Number(args.retries);
    if (!Number.isInteger(retries) || retries < 0 || retries > 2) throw new Error('Production supports 0–2 correction retries');
    const fx = createFixture({ seedMaps: (fort, village) => seedMaps(spec, fort, village) });
    try {
        if (spec.road) {
            const journeys = buildEnRouteScenarioJourneys(fx, 'enroute_hostile_clash');
            const raid = journeys[0];
            raid.entityId = entityId;
            raid.payload.carrier = { ...actor(spec), location: 'stronghold-gate', origin: 'MAP_EVOLUTION',
                detail: 'A lone goblin warlord charging the mounted patrol, spear lowered, determined to break through to Millbrook.' };
            raid.handoff.observable = 'Varra rides alone toward Millbrook.';
            fx.setField('map', 'mapEvolutionJourneys', journeys);
        }
        fx.close();
        fx.open();
        const initial = snapshot(fx);
        const issues = new Set();
        checkState(spec, initial, issues, 0);
        const requests = [];
        const trace = [];
        const stages = [];
        const rejections = [];
        const stage = { current: '' };
        const live = dryRun ? null : makeLiveProvider(endpoint, trace, stage);
        function dispatch(req) {
            const { messages, tools, purpose } = req;
            requests.push({ stage: stage.current, purpose, messages: structuredClone(messages), tools });
            if (dryRun) throw new Error('Dry run stopped before inference');
            const last = messages.at(-1);
            if (last.role === 'tool') {
                for (const msg of messages.slice(messages.findLastIndex(m => m.role === 'assistant') + 1)) {
                    if (msg.role !== 'tool') continue;
                    const error = JSON.parse(msg.content).error;
                    if (error) rejections.push({ stage: stage.current, error, rejected: trace.at(-1)?.toolCalls });
                }
            }
            const correction = /^CORRECTION PASS (\d+)/.exec(messages[1]?.content);
            if (last.role === 'user' && correction) {
                rejections.push({ stage: stage.current, error: last.content, rejected: trace.at(-1)?.content });
                if (Number(correction[1]) > retries) throw new Error('Requested correction budget exhausted');
            }
            return live(req);
        }

        const recovery = spec.shelter || spec.stranded;
        const schedule = recovery ? [2, 24, 48, 72, 96] : [2, 10, 26];
        let before = initial;
        for (const hours of schedule) {
            stage.current = `+${hours}h`;
            const time = fx.setTime((8 + hours) * 60);
            const sites = recovery ? [fx.strongholdId] : hours === 2 ? [fx.villageId] : [fx.villageId, fx.strongholdId];
            fx.refreshChat();
            const q = fx.queueSites(sites);
            const rolls = [];
            const start = trace.length;
            const rejected = rejections.length;
            await fx.runWith(dispatch, { testHooks: dice(spec, rolls, trace) });
            if (dryRun) {
                if (!requests.length || !requests[0].tools?.length || !requests[0].messages[1]?.content) throw new Error('Missing production request');
                const user = requests[0].messages[1].content;
                return { name, suite: 'champions', dryRun, expected: spec.expected, requests,
                    subject: subjects(initial), seedIssues: [...issues], userChars: user.length,
                    championInContext: /champion/i.test(user), woundInContext: /clash_old_ford/i.test(user),
                    tools: requests[0].tools.map(tool => tool.function.name) };
            }
            fx.close();
            fx.open();
            const run = fx.state.getGenerationRun(q.runId);
            const job = run.jobs.find(j => j.kind === 'map-evolution');
            const after = snapshot(fx);
            const entries = trace.slice(start);
            const calls = entries.flatMap(entry => entry.toolCalls);
            const output = job?.output || {};
            const clashes = [...(output.encounters || []), ...(output.sites || [])].flatMap(site => site.clashes || []);
            if (run.status !== 'finalized') {
                issues.add(`Generation failed at ${stage.current}`);
                rejections.push({ stage: stage.current, error: run.error || job?.error, rejected: entries.at(-1)?.content });
            }
            if (!recovery && hours === 2) checkClash(spec, clashes, after, issues);
            if (hours > 2 && spec.expected === 'critical' && subjects(after)[0]?.state !== 'DEAD'
                && !subjects(after)[0]?.critical_wound?.active) issues.add('Critical injury lost during follow-up');
            checkState(spec, after, issues, hours);
            stages.push({ hours, time, status: run.status, firstShot: run.status === 'finalized' && rejected === rejections.length,
                attempts: requests.filter(r => r.stage === stage.current && r.messages.at(-1).role === 'user').length, rounds: entries.length,
                lookups: calls.filter(call => /read|lookup|inspect/i.test(call.name)).length,
                tools: calls.map(call => call.name), rolls, clashes, subject: subjects(after), diff: changes(before, after) });
            before = after;
            if (run.status !== 'finalized') break;
        }
        return { name, suite: 'champions', expected: spec.expected, passed: !issues.size, issues: [...issues],
            firstShotRate: stages.filter(s => s.firstShot).length / stages.length,
            recovered: stages.filter(s => !s.firstShot && s.status === 'finalized').length,
            stages, rejections, trace, requests };
    } finally {
        fx.cleanup();
    }
}

export function championCases(deps) {
    return Object.entries(cases).map(([name, spec]) => ({
        name, suite: 'champions', run: endpoint => runChampion(name, spec, endpoint, deps),
    }));
}
