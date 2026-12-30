/**
 * Balance metric extraction for the campaign-balancing harness.
 *
 * Parses the state tracker memo ([CHARACTER], [PARTY], [COMBAT] blocks) to
 * extract HP, spell slots, consumables, and combat state at each turn boundary.
 * Aggregates per-turn deltas into campaign-level balance metrics.
 *
 * This module is pure: it takes memo strings and returns structured data.
 * No repository or provider access.
 */

/**
 * Parse a single character sheet block into structured stats.
 * Handles both [CHARACTER] and [PARTY] member sheets.
 *
 * HP header format: "Name (Class): current/max HP"
 * Spell slots: "Spells: Level N (avail/max): Spell1, Spell2"
 * HD: "HD: dX (current/max)"
 * Status: "Status: Healthy" or "Status: Effect (duration)"
 */
export function parseCharacterSheet(block) {
    if (!block) return null;
    const text = String(block);

    // HP header: "Name (Class): 25/30 HP" or "Name: 25/30 HP" or "- Name (Class): 25/30 HP"
    const hpMatch = text.match(/^[\s]*(?:[-*•]\s*)?([^\n:]+?)(?:\s*\(([^)]+)\))?\s*:\s*(\d+)\s*\/\s*(\d+|\?)\s*HP\b/im);
    if (!hpMatch) return null;

    const name = hpMatch[1].trim();
    const cls = hpMatch[2]?.trim() || '';
    const hpCurrent = Number(hpMatch[3]);
    const hpMax = hpMatch[4] === '?' ? null : Number(hpMatch[4]);

    // Level line: "Level: 5 | XP: 1200/2000"
    const levelMatch = text.match(/^\s*Level:\s*(\d+)(?:\s*\|\s*XP:\s*(\d+)\s*\/\s*(\d+))?/im);
    const level = levelMatch ? Number(levelMatch[1]) : null;
    const xp = levelMatch?.[2] ? Number(levelMatch[2]) : null;

    // Status line
    const statusMatch = text.match(/^\s*Status:\s*(.+)$/im);
    const status = statusMatch ? statusMatch[1].trim() : 'Healthy';
    // Defeat detection: match only when the status STARTS with a defeat keyword
    // (optionally preceded by a (+)/(-) marker). Do NOT match defeat words inside
    // parenthetical descriptions or enemy names (e.g. "Risen Dead Seven").
    const statusPrimary = status.replace(/^[+-]\)\s*/, '').split(/\s*\(/)[0].trim();
    const isDefeated = /^(?:dead|dying|incapacitated|unconscious|defeated|slain)\b/i.test(statusPrimary) || hpCurrent <= 0;

    // Spell slots: "Spells: Level 3 (2/4): Fireball, Shield"
    const spellSlots = [];
    const spellRe = /^\s*Spells?:\s*Level\s+(\d+)\s*\((\d+)\s*\/\s*(\d+)\)\s*:?\s*(.*)$/gim;
    let spellMatch;
    while ((spellMatch = spellRe.exec(text)) !== null) {
        spellSlots.push({
            level: Number(spellMatch[1]),
            available: Number(spellMatch[2]),
            max: Number(spellMatch[3]),
            spells: spellMatch[4].split(',').map(s => s.trim()).filter(Boolean),
        });
    }

    // HD: "HD: d8 (3/5)"
    const hdMatch = text.match(/^\s*HD:\s*d(\d+)\s*\((\d+)\s*\/\s*(\d+)\)/im);
    const hd = hdMatch ? { die: Number(hdMatch[1]), current: Number(hdMatch[2]), max: Number(hdMatch[3]) } : null;

    // Ability counters: "Abilities: Rage (active; 2/3 per day)"
    const abilities = [];
    const abilityRe = /^\s*Abilities?:\s*(.+)$/gim;
    let abilityMatch;
    while ((abilityMatch = abilityRe.exec(text)) !== null) {
        const line = abilityMatch[1];
        const counterMatch = line.match(/^(.+?)\s*\(([^)]*?)(\d+)\s*\/\s*(\d+)[^)]*\)/);
        if (counterMatch) {
            abilities.push({
                name: counterMatch[1].trim(),
                available: Number(counterMatch[3]),
                max: Number(counterMatch[4]),
            });
        }
    }

    return {
        name, class: cls, hpCurrent, hpMax, level, xp, status, isDefeated,
        spellSlots, hd, abilities,
        hpPct: hpMax ? hpCurrent / hpMax : null,
        totalSpellSlotsAvailable: spellSlots.reduce((s, slot) => s + slot.available, 0),
        totalSpellSlotsMax: spellSlots.reduce((s, slot) => s + slot.max, 0),
    };
}

/**
 * Extract all character sheets from a memo string.
 * Returns { player: {...}, party: [...], combat: {...} }
 */
export function parseMemo(memo) {
    if (!memo) return { player: null, party: [], combat: null, raw: '' };
    const text = String(memo);

    const charMatch = text.match(/\[CHARACTER\]([\s\S]*?)\[\/CHARACTER\]/i);
    const partyMatch = text.match(/\[PARTY\]([\s\S]*?)\[\/PARTY\]/i);
    const combatMatch = text.match(/\[COMBAT\]([\s\S]*?)\[\/COMBAT\]/i);

    const player = charMatch ? parseCharacterSheet(charMatch[1]) : null;

    const party = [];
    if (partyMatch) {
        // Party members may be separated by blank lines OR by HP header lines
        // with optional "- " prefixes. Split on lines that look like HP headers.
        const block = partyMatch[1];
        const headerRe = /^[\s]*(?:[-*•]\s*)?[^\n:]+?(?:\s*\([^)]+\))?\s*:\s*\d+\s*\/\s*(?:\d+|\?)\s*HP\b/gim;
        const headers = [...block.matchAll(headerRe)];
        if (headers.length > 0) {
            for (let i = 0; i < headers.length; i++) {
                const start = headers[i].index;
                const end = i + 1 < headers.length ? headers[i + 1].index : block.length;
                const memberBlock = block.slice(start, end);
                const parsed = parseCharacterSheet(memberBlock);
                if (parsed) party.push(parsed);
            }
        } else {
            // Fallback: split by blank lines
            const members = block.split(/\n\s*\n/).filter(b => b.trim());
            for (const memberBlock of members) {
                const parsed = parseCharacterSheet(memberBlock);
                if (parsed) party.push(parsed);
            }
        }
    }

    let combat = null;
    if (combatMatch) {
        const combatText = combatMatch[1];
        const roundMatch = combatText.match(/Round:\s*(\d+)/i);
        const enemyMatch = combatText.match(/Enemies?:\s*(.+)/i);
        combat = {
            active: true,
            round: roundMatch ? Number(roundMatch[1]) : null,
            enemies: enemyMatch ? enemyMatch[1].trim() : null,
        };
    }

    return { player, party, combat, raw: text };
}

/**
 * Check if the memo indicates an active combat state.
 */
export function isCombatActive(memo) {
    if (!memo) return false;
    const text = String(memo);
    if (/\[COMBAT\]/i.test(text)) return true;
    // Also check for combat status in character sheets
    const parsed = parseMemo(text);
    if (parsed.player?.status && /\bcombat\b/i.test(parsed.player.status)) return true;
    return false;
}

/**
 * Compute the delta between two memo snapshots for balance tracking.
 */
export function memoDelta(before, after) {
    const a = parseMemo(before);
    const b = parseMemo(after);

    const delta = {
        playerHpLoss: 0,
        playerHpGain: 0,
        partyHpLoss: 0,
        partyHpGain: 0,
        spellSlotsSpent: 0,
        hdSpent: 0,
        abilitiesSpent: 0,
        playerDefeated: false,
        partyDefeated: 0,
        combatStarted: false,
        combatEnded: false,
        newConditions: [],
    };

    // Player HP
    if (a.player && b.player) {
        const hpDiff = b.player.hpCurrent - a.player.hpCurrent;
        if (hpDiff < 0) delta.playerHpLoss = -hpDiff;
        if (hpDiff > 0) delta.playerHpGain = hpDiff;
        if (!a.player.isDefeated && b.player.isDefeated) delta.playerDefeated = true;

        // Spell slots
        for (const slot of b.player.spellSlots) {
            const beforeSlot = a.player.spellSlots.find(s => s.level === slot.level);
            if (beforeSlot) delta.spellSlotsSpent += Math.max(0, beforeSlot.available - slot.available);
        }

        // HD
        if (a.player.hd && b.player.hd) {
            delta.hdSpent = Math.max(0, a.player.hd.current - b.player.hd.current);
        }

        // Abilities
        for (const ability of b.player.abilities) {
            const beforeAbility = a.player.abilities.find(ab => ab.name === ability.name);
            if (beforeAbility) delta.abilitiesSpent += Math.max(0, beforeAbility.available - ability.available);
        }

        // New conditions
        if (a.player.status !== b.player.status && b.player.status !== 'Healthy') {
            delta.newConditions.push(b.player.status);
        }
    }

    // Party HP
    for (const member of b.party) {
        const beforeMember = a.party.find(m => m.name === member.name);
        if (beforeMember) {
            const hpDiff = member.hpCurrent - beforeMember.hpCurrent;
            if (hpDiff < 0) delta.partyHpLoss += -hpDiff;
            if (hpDiff > 0) delta.partyHpGain += hpDiff;
            if (!beforeMember.isDefeated && member.isDefeated) delta.partyDefeated++;
        }
    }

    // Combat state transitions
    delta.combatStarted = !isCombatActive(before) && isCombatActive(after);
    delta.combatEnded = isCombatActive(before) && !isCombatActive(after);

    return delta;
}

/**
 * Aggregate per-turn deltas into campaign-level balance metrics.
 */
export function aggregateCampaign(deltas, turns) {
    const total = {
        turns: turns,
        totalHpLoss: 0,
        totalHpGain: 0,
        totalSpellSlotsSpent: 0,
        totalHdSpent: 0,
        totalAbilitiesSpent: 0,
        combatTurns: 0,
        combatsStarted: 0,
        combatsEnded: 0,
        playerDefeated: false,
        partyDefeatedCount: 0,
        conditionsSuffered: [],
        netHpChange: 0,
    };

    for (const delta of deltas) {
        total.totalHpLoss += delta.playerHpLoss + delta.partyHpLoss;
        total.totalHpGain += delta.playerHpGain + delta.partyHpGain;
        total.totalSpellSlotsSpent += delta.spellSlotsSpent;
        total.totalHdSpent += delta.hdSpent;
        total.totalAbilitiesSpent += delta.abilitiesSpent;
        if (delta.combatStarted) total.combatsStarted++;
        if (delta.combatEnded) total.combatsEnded++;
        if (delta.playerDefeated) total.playerDefeated = true;
        total.partyDefeatedCount += delta.partyDefeated;
        total.conditionsSuffered.push(...delta.newConditions);
    }

    total.netHpChange = total.totalHpGain - total.totalHpLoss;
    return total;
}

/**
 * Parse creature assets from a map document to compute encounter difficulty.
 * Returns a threat assessment for each area.
 */
export function assessMapThreat(mapDocument) {
    if (!mapDocument?.areas) return [];
    const assessments = [];

    for (const area of mapDocument.areas) {
        const creatures = (mapDocument.assets || []).filter(asset =>
            asset.location === area.id && asset.kind === 'CREATURE' && asset.state === 'ACTIVE');

        let threatScore = 0;
        const threats = [];
        for (const creature of creatures) {
            const count = creature.count || 1;
            const isChampion = Boolean(creature.is_champion);
            // Rough threat heuristic from detail text
            const detail = String(creature.detail || '').toLowerCase();
            let tier = 1; // rabble
            if (detail.includes('veteran') || detail.includes('elite')) tier = 3;
            else if (detail.includes('trained') || detail.includes('irregular')) tier = 2;
            if (isChampion) tier = 5;

            const score = count * tier * (isChampion ? 3 : 1);
            threatScore += score;
            threats.push({ name: creature.name, count, tier, isChampion, score });
        }

        assessments.push({
            areaId: area.id,
            areaName: area.name,
            threatScore,
            threats,
            threatLevel: threatScore === 0 ? 'NONE'
                : threatScore <= 5 ? 'LOW'
                : threatScore <= 15 ? 'MODERATE'
                : threatScore <= 30 ? 'HIGH'
                : 'DEADLY',
        });
    }

    return assessments;
}
