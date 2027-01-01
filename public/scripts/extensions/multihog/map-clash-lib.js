/**
 * Pure Jagged Alliance / Total War-style combat autoresolve helpers for
 * World Evolution. Shared by the server executor and Vitest unit tests.
 * No browser or Node-only imports.
 */

import { assignmentText, attributeCasualties } from './map-champions.js';
import { secureRollDie } from '../../multihog/dice-engine.js';
import {
    assetOccupiesMap,
    normalizeDungeonMapDocument,
    resolveAssetEffectiveArea,
} from './dungeon-reality.js';

export const RESOLVE_CLASH_TOOL_NAME = 'ResolveClash';
export const MAX_CLASH_TOOL_ROUNDS = 2;

export const CLASH_QUALITY_TIERS = Object.freeze(['rabble', 'irregular', 'trained', 'veteran', 'elite']);
export const CLASH_FORTIFICATIONS = Object.freeze(['none', 'light', 'barricaded', 'fortified']);
export const CLASH_TACTICAL_EDGES = Object.freeze(['attacker_ambush', 'attacker_edge', 'even', 'defender_edge', 'defender_ambush']);
export const CLASH_ENGAGEMENTS = Object.freeze(['skirmish', 'assault', 'desperate']);

const QUALITY_MULT = Object.freeze({
    rabble: 0.6,
    irregular: 0.85,
    trained: 1.0,
    veteran: 1.3,
    elite: 1.65,
});
const FORT_DEFENSE_BONUS = Object.freeze({
    none: 0,
    light: 1,
    barricaded: 2,
    fortified: 3,
});
const FORT_LETHALITY_MULT = Object.freeze({
    none: 1.0,
    light: 0.85,
    barricaded: 0.7,
    fortified: 0.55,
});
const TACTICAL_ATTACKER_BONUS = Object.freeze({
    attacker_ambush: 2,
    attacker_edge: 1,
    even: 0,
    defender_edge: -1,
    defender_ambush: -2,
});
const NON_LIVING_STATES = new Set(['DEAD', 'DESTROYED', 'LEFT', 'REMOVED']);

// [killPct, woundPct] indexed by [role][engagement]
const OUTCOME_RATES = Object.freeze({
    decisive_win: {
        skirmish: [3, 12],
        assault: [8, 22],
        desperate: [14, 30],
    },
    costly_win: {
        skirmish: [10, 25],
        assault: [18, 32],
        desperate: [28, 38],
    },
    stalemate: {
        skirmish: [10, 25],
        assault: [22, 34],
        desperate: [32, 38],
    },
    costly_loss: {
        skirmish: [18, 32],
        assault: [32, 38],
        desperate: [45, 36],
    },
    decisive_loss: {
        skirmish: [30, 38],
        assault: [52, 34],
        desperate: [72, 24],
    },
});

const CLASH_ITEM_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        attacker_ids: {
            type: 'array',
            description: '1 to 6 exact living CREATURE or GROUP asset IDs on this map initiating the clash.',
            items: { type: 'string' },
        },
        defender_ids: {
            type: 'array',
            description: '1 to 6 exact living CREATURE or GROUP asset IDs on this map defending.',
            items: { type: 'string' },
        },
        attacker_quality: {
            type: 'string',
            enum: [...CLASH_QUALITY_TIERS],
            description: 'Fighting quality of the attacking side (anchor rubric: rabble=unarmed/starving/panicked, irregular=bandits/raiders/levies, trained=militia/guards/soldiers, veteran=hardened/officers, elite=exceptional/specialists).',
        },
        defender_quality: {
            type: 'string',
            enum: [...CLASH_QUALITY_TIERS],
            description: 'Fighting quality of the defending side (same rubric).',
        },
        fortification: {
            type: 'string',
            enum: [...CLASH_FORTIFICATIONS],
            description: 'Physical cover/defense held by the defenders (none=open ground, light=fence/door/cart, barricaded=braced barricade/choke point, fortified=stone gatehouse/wall).',
        },
        tactical_edge: {
            type: 'string',
            enum: [...CLASH_TACTICAL_EDGES],
            description: 'Optional tactical advantage before contact (default "even").',
        },
        engagement: {
            type: 'string',
            enum: [...CLASH_ENGAGEMENTS],
            description: 'Commitment level: skirmish (probing/brief), assault (pressed attack), or desperate (all-out/cornered).',
        },
        objective: {
            type: 'string',
            description: 'Short description of what the clash contests (1-120 chars), e.g. "breach the north gatehouse".',
        },
    },
    required: ['attacker_ids', 'defender_ids', 'attacker_quality', 'defender_quality', 'fortification', 'engagement', 'objective'],
    additionalProperties: false,
});

export const MAX_CLASH_BATCH_SIZE = 6;

export const RESOLVE_CLASH_TOOL = Object.freeze({
    type: 'function',
    function: {
        name: RESOLVE_CLASH_TOOL_NAME,
        description: 'Resolve one or more simultaneous off-screen combat clashes, raids, ambushes, or assaults in one batch using server RNG (2d6 vs 2d6 Total War / Jagged Alliance autoresolve). Headcounts are read authoritatively from the current map. Call this BEFORE emitting final JSON whenever living forces fight; honor the exact returned outcomes, casualties, obligations, and morale without mentioning dice or modifiers in world prose.',
        parameters: {
            type: 'object',
            properties: {
                clashes: {
                    type: 'array',
                    description: 'List of 1 to 6 simultaneous clashes to resolve in one round-trip.',
                    minItems: 1,
                    maxItems: MAX_CLASH_BATCH_SIZE,
                    items: CLASH_ITEM_SCHEMA,
                },
            },
            required: ['clashes'],
            additionalProperties: false,
        },
    },
});

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function cleanIdList(raw) {
    if (!Array.isArray(raw)) return null;
    const out = [];
    const seen = new Set();
    for (const item of raw) {
        const id = typeof item === 'string' ? item.trim() : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

/** Canonical unordered pair key per side so validation retries cannot reroll the same clash. */
export function clashPairKey(attackerIds, defenderIds) {
    const att = (Array.isArray(attackerIds) ? attackerIds : []).map(id => String(id || '').trim()).filter(Boolean).sort();
    const def = (Array.isArray(defenderIds) ? defenderIds : []).map(id => String(id || '').trim()).filter(Boolean).sort();
    return `${att.join(',')}::${def.join(',')}`;
}

function headcountOf(asset) {
    return Number.isInteger(asset?.count) && asset.count > 0 ? asset.count : 1;
}

function resolveSideCasualties({
    startingCount,
    role,
    engagement,
    fortMult = 1.0,
    rollDie,
}) {
    const [baseKill, baseWound] = OUTCOME_RATES[role][engagement];
    const killPct = clamp(Math.round(baseKill * fortMult), 0, 95);
    const woundPct = clamp(Math.round(baseWound * (fortMult < 1 ? (1 + (1 - fortMult) * 0.4) : 1)), 0, 100 - killPct);

    let killed = 0;
    let wounded = 0;

    if (startingCount === 1) {
        const roll = rollDie(100);
        let soloKillPct = 0;
        let soloWoundPct = 0;
        if (role === 'decisive_loss') {
            soloKillPct = engagement === 'skirmish' ? 20 : engagement === 'assault' ? 48 : 68;
            soloWoundPct = 100 - soloKillPct;
        } else if (role === 'costly_loss') {
            soloKillPct = engagement === 'skirmish' ? 0 : engagement === 'assault' ? 14 : 42;
            soloWoundPct = engagement === 'skirmish' ? 75 : 100 - soloKillPct;
        } else if (role === 'stalemate') {
            soloKillPct = engagement === 'desperate' ? 15 : 0;
            soloWoundPct = engagement === 'skirmish' ? 45 : 70;
        } else if (role === 'costly_win') {
            soloKillPct = 0;
            soloWoundPct = engagement === 'skirmish' ? 40 : 65;
        } else {
            soloKillPct = 0;
            soloWoundPct = engagement === 'desperate' ? 35 : 15;
        }
        soloKillPct = Math.round(soloKillPct * fortMult);
        if (roll <= soloKillPct) killed = 1;
        else if (roll <= soloKillPct + soloWoundPct) wounded = 1;
    } else {
        for (let i = 0; i < startingCount; i++) {
            const roll = rollDie(100);
            if (roll <= killPct) killed++;
            else if (roll <= killPct + woundPct) wounded++;
        }
        // Keep outcome bands faithful for multi-fighter clashes.
        if (role === 'decisive_loss' && killed + wounded === 0) {
            if (engagement === 'skirmish') wounded = 1;
            else killed = 1;
        } else if (role === 'costly_win') {
            if (killed + wounded === 0) wounded = 1;
            const maxWinKilled = Math.max(1, Math.floor(startingCount * 0.45));
            if (killed > maxWinKilled) {
                wounded = Math.min(startingCount - maxWinKilled, wounded + (killed - maxWinKilled));
                killed = maxWinKilled;
            }
        } else if (role === 'decisive_win') {
            const maxDecisiveKilled = Math.floor(startingCount * 0.15);
            if (killed > maxDecisiveKilled) {
                wounded = Math.min(startingCount - maxDecisiveKilled, wounded + (killed - maxDecisiveKilled));
                killed = maxDecisiveKilled;
            }
        }
    }

    killed = clamp(killed, 0, startingCount);
    wounded = clamp(wounded, 0, startingCount - killed);
    const surviving_count = startingCount - killed;
    const morale = role === 'decisive_win' ? 'steady'
        : role === 'decisive_loss' ? 'broken'
            : role === 'costly_loss' ? 'shaken'
                : 'pressed';
    return { killed, wounded, surviving_count, morale };
}

function outcomeRoles(outcome) {
    if (outcome === 'decisive_attacker') return ['decisive_win', 'decisive_loss'];
    if (outcome === 'costly_attacker') return ['costly_win', 'costly_loss'];
    if (outcome === 'stalemate') return ['stalemate', 'stalemate'];
    if (outcome === 'costly_defender') return ['costly_loss', 'costly_win'];
    return ['decisive_loss', 'decisive_win'];
}

function describeOutcome(outcome, attNames, defNames, objective) {
    const att = attNames.join(', ');
    const def = defNames.join(', ');
    switch (outcome) {
        case 'decisive_attacker': return `${att} decisively overwhelmed ${def} (${objective}).`;
        case 'costly_attacker': return `${att} forced back ${def} at notable cost (${objective}).`;
        case 'stalemate': return `${att} and ${def} fought to a costly stalemate (${objective}).`;
        case 'costly_defender': return `${def} repelled ${att} at notable cost (${objective}).`;
        default: return `${def} decisively broke ${att} (${objective}).`;
    }
}

function describeObligation(outcome, engagement) {
    const heavy = engagement === 'assault' || engagement === 'desperate';
    switch (outcome) {
        case 'decisive_attacker':
            return heavy
                ? 'Attackers seize or breach the objective; defenders suffer heavy losses and must withdraw, break, or lose control of the contested position.'
                : 'Attackers win the exchange clearly and force defenders back from the contested spot.';
        case 'costly_attacker':
            return heavy
                ? 'Attackers gain or breach the objective, but must record real killed/wounded losses plus spent gear, damaged cover, or shaken momentum — do not downgrade to minor scrapes.'
                : 'Attackers edge forward, taking real casualties or lasting fatigue/damage in the exchange.';
        case 'stalemate':
            return heavy
                ? 'Neither side takes the objective; both sides must record real casualties, damage to barriers/gear, or lost positioning.'
                : 'Brief contested trade with neither side advancing; record the exact casualties and strained morale.';
        case 'costly_defender':
            return heavy
                ? 'Defenders hold the objective, but must record the exact killed/wounded losses plus real structural, gear, or resource damage — do not downgrade to minor scrapes.'
                : 'Defenders turn back the probe, taking real casualties or damage to cover/supplies.';
        default:
            return heavy
                ? 'Defenders break the assault decisively; attackers suffer severe losses and must retreat, scatter, or yield the field.'
                : 'Defenders drive the attackers off cleanly with minimal defender loss; attackers recoil shaken or broken.';
    }
}

/** Validate and resolve a single `ResolveClash` entry using authoritative map headcounts. */
export function executeResolveClash(rawArgs, document, {
    frozenAreaIds = [],
    rollDie = secureRollDie,
    day = 1,
    clashId = 'clash-1',
} = {}) {
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
        return { ok: false, error: 'Supply a JSON object with attacker_ids, defender_ids, qualities, fortification, engagement, and objective.' };
    }
    const attackerIds = cleanIdList(rawArgs.attacker_ids);
    const defenderIds = cleanIdList(rawArgs.defender_ids);
    if (!attackerIds || attackerIds.length < 1 || attackerIds.length > 6) {
        return { ok: false, error: '"attacker_ids" must be an array of 1 to 6 unique asset IDs.' };
    }
    if (!defenderIds || defenderIds.length < 1 || defenderIds.length > 6) {
        return { ok: false, error: '"defender_ids" must be an array of 1 to 6 unique asset IDs.' };
    }
    const overlap = attackerIds.find(id => defenderIds.includes(id));
    if (overlap) {
        return { ok: false, error: `Asset "${overlap}" cannot appear on both attacker_ids and defender_ids.` };
    }
    const attackerQuality = String(rawArgs.attacker_quality || '').trim().toLowerCase();
    const defenderQuality = String(rawArgs.defender_quality || '').trim().toLowerCase();
    const fortification = String(rawArgs.fortification || '').trim().toLowerCase();
    const tacticalEdge = String(rawArgs.tactical_edge || 'even').trim().toLowerCase();
    const engagement = String(rawArgs.engagement || '').trim().toLowerCase();
    const objective = String(rawArgs.objective || '').trim();
    if (!CLASH_QUALITY_TIERS.includes(attackerQuality)) {
        return { ok: false, error: `Invalid attacker_quality "${attackerQuality}". Use one of: ${CLASH_QUALITY_TIERS.join(', ')}.` };
    }
    if (!CLASH_QUALITY_TIERS.includes(defenderQuality)) {
        return { ok: false, error: `Invalid defender_quality "${defenderQuality}". Use one of: ${CLASH_QUALITY_TIERS.join(', ')}.` };
    }
    if (!CLASH_FORTIFICATIONS.includes(fortification)) {
        return { ok: false, error: `Invalid fortification "${fortification}". Use one of: ${CLASH_FORTIFICATIONS.join(', ')}.` };
    }
    if (!CLASH_TACTICAL_EDGES.includes(tacticalEdge)) {
        return { ok: false, error: `Invalid tactical_edge "${tacticalEdge}". Use one of: ${CLASH_TACTICAL_EDGES.join(', ')}.` };
    }
    if (!CLASH_ENGAGEMENTS.includes(engagement)) {
        return { ok: false, error: `Invalid engagement "${engagement}". Use one of: ${CLASH_ENGAGEMENTS.join(', ')}.` };
    }
    if (!objective || objective.length > 120) {
        return { ok: false, error: '"objective" must be a non-empty string up to 120 characters.' };
    }

    const normalized = normalizeDungeonMapDocument(structuredClone(document), document?.site);
    const frozenSet = new Set((Array.isArray(frozenAreaIds) ? frozenAreaIds : []).filter(Boolean));
    const lookupSide = (ids, sideLabel) => {
        const assets = [];
        for (const id of ids) {
            const asset = normalized.assets.find(item => item.id === id);
            if (!asset) return { error: `${sideLabel} asset "${id}" was not found on this map.` };
            if (!['CREATURE', 'GROUP'].includes(asset.kind)) {
                return { error: `${sideLabel} asset "${id}" is ${asset.kind}; only living CREATURE or GROUP assets can clash.` };
            }
            if (!assetOccupiesMap(asset) || NON_LIVING_STATES.has(String(asset.state || '').toUpperCase())) {
                return { error: `${sideLabel} asset "${id}" is ${asset.state} and cannot fight.` };
            }
            const area = resolveAssetEffectiveArea(normalized, asset);
            if (area && frozenSet.has(area.id)) {
                return { error: `PLAYER_BUBBLE_FROZEN: ${sideLabel} asset "${id}" is inside frozen area "${area.id}".` };
            }
            assets.push(asset);
        }
        return { assets };
    };

    const attLookup = lookupSide(attackerIds, 'Attacker');
    if (attLookup.error) return { ok: false, error: attLookup.error };
    const defLookup = lookupSide(defenderIds, 'Defender');
    if (defLookup.error) return { ok: false, error: defLookup.error };

    const attCount = attLookup.assets.reduce((sum, asset) => sum + headcountOf(asset), 0);
    const defCount = defLookup.assets.reduce((sum, asset) => sum + headcountOf(asset), 0);
    const power = (assets, quality) => {
        const lower = CLASH_QUALITY_TIERS[Math.max(0, CLASH_QUALITY_TIERS.indexOf(quality) - 1)];
        const injured = assets.filter(a => a.critical_wound?.active).length;
        const count = assets.reduce((sum, a) => sum + headcountOf(a), 0);
        return (count - injured) * QUALITY_MULT[quality] + injured * QUALITY_MULT[lower];
    };
    const attPower = power(attLookup.assets, attackerQuality);
    const defPower = power(defLookup.assets, defenderQuality);
    const ratioMod = clamp(Math.round(3 * Math.log2(attPower / defPower)), -4, 4);
    const edgeMod = TACTICAL_ATTACKER_BONUS[tacticalEdge];
    const fortMod = FORT_DEFENSE_BONUS[fortification];
    const netMod = clamp(ratioMod + edgeMod - fortMod, -6, 6);

    const attDice = [rollDie(6), rollDie(6)];
    const defDice = [rollDie(6), rollDie(6)];
    const attTotal = attDice[0] + attDice[1];
    const defTotal = defDice[0] + defDice[1];
    const margin = (attTotal - defTotal) + netMod;
    const outcome = margin >= 5 ? 'decisive_attacker'
        : margin >= 2 ? 'costly_attacker'
            : margin >= -1 ? 'stalemate'
                : margin >= -4 ? 'costly_defender'
                    : 'decisive_defender';

    const [attRole, defRole] = outcomeRoles(outcome);
    const attRaw = resolveSideCasualties({ startingCount: attCount, role: attRole, engagement, fortMult: 1.0, rollDie });
    const defRaw = resolveSideCasualties({ startingCount: defCount, role: defRole, engagement, fortMult: FORT_LETHALITY_MULT[fortification], rollDie });

    const fate = { rollDie, clashId, day, objective };
    const attCas = attributeCasualties(attLookup.assets, attRaw, fate);
    const defCas = attributeCasualties(defLookup.assets, defRaw, fate);
    const summary = describeOutcome(
        outcome,
        attLookup.assets.map(a => a.name),
        defLookup.assets.map(a => a.name),
        objective,
    );
    const obligation = describeObligation(outcome, engagement);
    const receipt = {
        clash_id: clashId,
        objective,
        engagement,
        fortification,
        tactical_edge: tacticalEdge,
        rolls: {
            attacker_dice: attDice,
            attacker_power: attPower,
            defender_power: defPower,
            attacker_total: attTotal,
            defender_dice: defDice,
            defender_total: defTotal,
            ratio_mod: ratioMod,
            edge_mod: edgeMod,
            fort_mod: -fortMod,
            net_mod: netMod,
            margin,
        },
        outcome,
        obligation,
        summary,
        attacker: {
            asset_ids: attackerIds,
            quality: attackerQuality,
            starting_count: attCount,
            ...attCas,
        },
        defender: {
            asset_ids: defenderIds,
            quality: defenderQuality,
            starting_count: defCount,
            ...defCas,
        },
        binding_instruction: `${obligation} Apply exact counts using evidence "EVOLVED": attacker killed=${attCas.killed} (set count=${attCas.surviving_count}, wounded=${attCas.wounded}, morale=${attCas.morale}); defender killed=${defCas.killed} (set count=${defCas.surviving_count}, wounded=${defCas.wounded}, morale=${defCas.morale}). Set state DEAD (with actor) if surviving reaches 0. Keep dice, rolls, and modifiers OUT of map detail and cause.` + assignmentText(attCas, defCas),
    };
    return { ok: true, receipt };
}

/**
 * Validate and resolve a `ResolveClash` batch (`{ clashes: [...] }`), or a
 * single flat clash object as a tolerant fallback. Enforces anti-reroll caching
 * via `cache` (`Map` keyed by `clashPairKey`).
 */
export function executeResolveClashBatch(rawArgs, document, {
    frozenAreaIds = [],
    rollDie = secureRollDie,
    cache = null,
    day = 1,
    clashPrefix = 'clash',
    nextClashIndex = 1,
} = {}) {
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
        return { ok: false, error: 'Supply an object with a non-empty "clashes" array (1 to 6 clashes).' };
    }
    const items = Array.isArray(rawArgs.clashes)
        ? rawArgs.clashes
        : (rawArgs.attacker_ids ? [rawArgs] : null);
    if (!items || items.length < 1 || items.length > MAX_CLASH_BATCH_SIZE) {
        return { ok: false, error: `"clashes" must be an array of 1 to ${MAX_CLASH_BATCH_SIZE} clash objects.` };
    }
    const results = [];
    const newReceipts = [];
    let index = nextClashIndex;
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            results.push({ ok: false, index: i, error: `Clash entry ${i + 1} must be an object.` });
            continue;
        }
        const pairKey = clashPairKey(item.attacker_ids, item.defender_ids);
        if (cache && pairKey !== '::' && cache.has(pairKey)) {
            results.push({ ok: true, cached: true, ...cache.get(pairKey) });
            continue;
        }
        const involved = [...(cleanIdList(item.attacker_ids) || []), ...(cleanIdList(item.defender_ids) || [])];
        const prior = cache ? [...cache.values()] : newReceipts;
        if (prior.some(r => [...r.attacker.asset_ids, ...r.defender.asset_ids].some(id => involved.includes(id)))) {
            results.push({ ok: false, index: i, error: 'An asset can participate in only one simultaneous clash.' });
            continue;
        }
        const resolved = executeResolveClash(item, document, {
            frozenAreaIds,
            rollDie,
            day,
            clashId: `${clashPrefix}-${index}`,
        });
        if (!resolved.ok) {
            results.push({ ok: false, index: i, error: resolved.error });
            continue;
        }
        index++;
        if (cache && pairKey !== '::') cache.set(pairKey, resolved.receipt);
        newReceipts.push(resolved.receipt);
        results.push({ ok: true, ...resolved.receipt });
    }
    const anyOk = results.some(r => r.ok);
    if (!anyOk) {
        return { ok: false, error: results.map(r => r.error).filter(Boolean).join(' ') };
    }
    return { ok: true, results, newReceipts };
}

/** Format already-resolved clash receipts into a correction prompt so retries cannot reroll or ignore them. */
export function formatClashReceiptsForCorrection(receipts) {
    if (!Array.isArray(receipts) || !receipts.length) return '';
    const lines = receipts.map(r =>
        `- ${r.clash_id} (${r.objective}): ${r.outcome} — ${r.obligation || r.summary} `
        + `Attacker [${r.attacker.asset_ids.join(', ')}]: killed ${r.attacker.killed}, wounded ${r.attacker.wounded}, set count=${r.attacker.surviving_count}, morale ${r.attacker.morale}; `
        + `Defender [${r.defender.asset_ids.join(', ')}]: killed ${r.defender.killed}, wounded ${r.defender.wounded}, set count=${r.defender.surviving_count}, morale ${r.defender.morale}.` + assignmentText(r.attacker, r.defender),
    );
    return `\n\nRESOLVED CLASHES (BINDING — DO NOT REROLL OR OVERRIDE; use evidence "EVOLVED" and keep dice/roll math out of detail and cause)\n${lines.join('\n')}`;
}

function livingHeadcount(asset) {
    if (!asset) return 0;
    const state = String(asset.state || '').toUpperCase();
    if (NON_LIVING_STATES.has(state)) return 0;
    return Number.isInteger(asset.count) && asset.count > 0 ? asset.count : 1;
}

/**
 * Authoritatively enforce `ResolveClash` casualty ceilings on the committed
 * map document and any `DEPART_ASSET` payloads produced in the same pass.
 *
 * Uses a ceiling (`Math.min(current, surviving_count)`) rather than blind
 * subtraction so model-applied `SET_ASSET count` edits are never double-deducted.
 * When `surviving_count === 0`, forces `DEAD` and blocks ghost departures,
 * restoring carried cargo at the carrier's death location.
 */
export function reconcileClashCasualties(document, departures = [], clashReceipts = [], { currentTime = '' } = {}) {
    const working = normalizeDungeonMapDocument(structuredClone(document), document?.site);
    const nextDepartures = Array.isArray(departures) ? departures.map(dep => structuredClone(dep)) : [];
    const adjustments = [];
    if (!Array.isArray(clashReceipts) || !clashReceipts.length) {
        return { changed: false, document: working, departures: nextDepartures, adjustments };
    }

    const findEntry = (id) => {
        const mapAsset = working.assets.find(asset => asset.id === id);
        if (mapAsset) return { kind: 'map', asset: mapAsset };
        const depIndex = nextDepartures.findIndex(dep => dep && (dep.assetId === id || dep.carrier?.id === id));
        if (depIndex >= 0) return { kind: 'departure', depIndex, dep: nextDepartures[depIndex], asset: nextDepartures[depIndex].carrier };
        return null;
    };

    const markDead = (entry, opposingActor) => {
        const fromCount = livingHeadcount(entry.asset);
        if (entry.kind === 'departure') {
            const dep = entry.dep;
            nextDepartures.splice(entry.depIndex, 1);
            const deadCarrier = {
                ...dep.carrier,
                state: 'DEAD',
                actor: dep.carrier.actor || opposingActor,
                cause: dep.carrier.cause || 'Wiped out in combat.',
                ...(currentTime ? { changed_at: currentTime } : {}),
            };
            delete deadCarrier.count;
            const dropLocation = deadCarrier.location || working.areas[0]?.id || null;
            working.assets.push(deadCarrier);
            for (const item of (Array.isArray(dep.cargo) ? dep.cargo : [])) {
                if (dropLocation) {
                    working.assets.push({ ...item, location: dropLocation });
                } else {
                    working.assets.push({ ...item });
                }
            }
            adjustments.push({ assetId: deadCarrier.id, action: 'blocked_ghost_departure', fromCount, toCount: 0 });
            return;
        }
        entry.asset.state = 'DEAD';
        delete entry.asset.count;
        if (!entry.asset.actor) entry.asset.actor = opposingActor;
        if (!entry.asset.cause) entry.asset.cause = 'Wiped out in combat.';
        if (currentTime) entry.asset.changed_at = currentTime;
        adjustments.push({ assetId: entry.asset.id, action: 'marked_dead', fromCount, toCount: 0 });
    };

    const applySideCeiling = (side, opposingSide) => {
        if (!side || !Array.isArray(side.asset_ids)) return;
        if (side.assignments) {
            for (const row of side.assignments) {
                const entry = findEntry(row.asset_id);
                if (!entry) continue;
                if (!row.surviving_count) {
                    if (entry.kind === 'departure' || livingHeadcount(entry.asset)) markDead(entry, opposingSide.asset_ids[0]);
                    continue;
                }
                if (entry.asset.kind === 'GROUP' && entry.asset.count !== row.surviving_count) {
                    adjustments.push({ assetId: row.asset_id, action: 'attributed_count', fromCount: entry.asset.count, toCount: row.surviving_count });
                    entry.asset.count = row.surviving_count;
                }
                if (row.critical_wound && entry.asset.critical_wound?.source_clash_id !== row.critical_wound.source_clash_id) {
                    entry.asset.critical_wound = { ...row.critical_wound };
                    adjustments.push({ assetId: row.asset_id, action: 'critical_wound' });
                }
            }
            return;
        }
        const survivingCeiling = Math.max(0, Number.isFinite(side.surviving_count) ? Math.floor(side.surviving_count) : 0);
        const opposingActor = opposingSide?.asset_ids?.[0] || 'combat';
        const liveEntries = [];
        for (const id of side.asset_ids) {
            const entry = findEntry(id);
            if (entry && livingHeadcount(entry.asset) > 0) liveEntries.push(entry);
        }
        const currentTotal = liveEntries.reduce((sum, entry) => sum + livingHeadcount(entry.asset), 0);
        if (currentTotal <= survivingCeiling) return;

        if (survivingCeiling === 0) {
            // Remove highest depIndex first so splice() indices stay valid.
            const ordered = [...liveEntries].sort((a, b) => (b.depIndex ?? -1) - (a.depIndex ?? -1));
            for (const entry of ordered) {
                markDead(entry, opposingActor);
            }
            return;
        }

        let excess = currentTotal - survivingCeiling;
        // First pass: trim multi-member GROUPs down to at least 1 survivor.
        const sortedForTrim = [...liveEntries].sort((a, b) => livingHeadcount(b.asset) - livingHeadcount(a.asset));
        for (const entry of sortedForTrim) {
            if (excess <= 0) break;
            const cur = livingHeadcount(entry.asset);
            if (cur <= 1) continue;
            const canTrim = Math.min(excess, cur - 1);
            const nextCount = cur - canTrim;
            entry.asset.count = nextCount;
            excess -= canTrim;
            adjustments.push({ assetId: entry.asset.id, action: 'clamped_count', fromCount: cur, toCount: nextCount });
        }
        // Second pass: if excess still remains, mark remaining solo entries DEAD.
        if (excess > 0) {
            const remaining = sortedForTrim.filter(entry => livingHeadcount(entry.asset) > 0).slice(-excess);
            const ordered = [...remaining].sort((a, b) => (b.depIndex ?? -1) - (a.depIndex ?? -1));
            for (const entry of ordered) {
                markDead(entry, opposingActor);
            }
        }
    };

    for (const receipt of clashReceipts) {
        if (!receipt) continue;
        applySideCeiling(receipt.attacker, receipt.defender);
        applySideCeiling(receipt.defender, receipt.attacker);
    }

    const changed = adjustments.length > 0;
    return {
        changed,
        document: normalizeDungeonMapDocument(working, working.site),
        departures: nextDepartures,
        adjustments,
    };
}
