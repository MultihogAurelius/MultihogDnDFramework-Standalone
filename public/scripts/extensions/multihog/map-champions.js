// Allocate the resolver's original totals before rolling any saves. Each living
// body has one slot, so a group neither shields nor exposes a named ally by order.
export function attributeCasualties(assets, totals, { rollDie, clashId, day, objective }) {
    if (!assets.some(a => a.kind === 'CREATURE' && !(a.count > 1))) return totals;
    const assignments = assets.map(asset => ({
        asset_id: asset.id,
        ...(asset.entity_id ? { entity_id: asset.entity_id } : {}),
        starting_count: asset.count || 1, killed: 0, wounded: 0,
    }));
    const slots = assignments.flatMap(row => Array(row.starting_count).fill(row));
    for (const field of ['killed', 'wounded']) {
        for (let n = 0; n < totals[field]; n++) {
            const index = slots.length === 1 ? 0 : rollDie(slots.length) - 1;
            slots[index][field]++;
            slots.splice(index, 1);
        }
    }
    const result = { ...totals, assignments };
    for (const [index, row] of assignments.entries()) {
        const asset = assets[index];
        if (row.killed && asset.kind === 'CREATURE' && row.starting_count === 1 && asset.is_champion === true) {
            if (asset.critical_wound?.active) {
                row.save = { blocked: 'critical_wound' };
            } else {
                const roll = rollDie(100);
                row.save = { roll, chance: 70, survived: roll <= 70 };
                if (row.save.survived) {
                    row.killed = 0;
                    row.wounded = 1;
                    row.critical_wound = {
                        active: true, source_clash_id: clashId, until_day: day + 3,
                        summary: `Critically wounded during the fight to ${objective}`,
                    };
                    result.killed--;
                    result.wounded++;
                    result.surviving_count++;
                }
            }
        }
        row.surviving_count = row.starting_count - row.killed;
    }
    return result;
}

export function assignmentText(...sides) {
    const rows = sides.flatMap(side => side.assignments || []);
    if (!rows.length) return '';
    return ' Binding casualties: ' + rows.map(row =>
        `${row.asset_id} alive=${row.surviving_count}, killed=${row.killed}, wounded=${row.wounded}`
        + (row.critical_wound ? ` (critical, earliest recovery Day ${row.critical_wound.until_day})` : ''),
    ).join('; ') + '.';
}
