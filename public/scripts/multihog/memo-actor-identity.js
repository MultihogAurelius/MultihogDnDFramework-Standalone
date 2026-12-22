/** Shared exact label matching. Qualifiers are part of the label, not aliases. */
export const actorName = value => String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STAT_FIELD_LABELS = new Set([
    'spells', 'spell slots', 'slots', 'abilities', 'traits', 'feats', 'skills',
    'saves', 'attr', 'attributes', 'gear', 'equipment', 'inventory', 'proficiencies',
    'combat', 'hd', 'hit dice', 'status', 'hp', 'initiative', 'experience', 'xp', 'level', 'benched',
]);

export const isStatFieldLabel = value => STAT_FIELD_LABELS.has(actorName(value));

export function visualMemoBlocks(memo) {
    return Object.fromEntries([...String(memo || '').matchAll(/\[([A-Z][A-Z0-9_ ]*)\]([\s\S]*?)\[\/\1\]/gi)]
        .map(match => [match[1].toUpperCase(), match[2].trim()]));
}

/** Prose names locate committed roster rows; they are never persisted entity identities. */
export function memoActors(tracker) {
    const blocks = visualMemoBlocks(tracker.currentMemo);
    const actors = [];
    for (const tag of ['CHARACTER', 'PARTY', 'BENCHED PARTY', 'COMBAT']) {
        const lines = String(blocks[tag] || '').split('\n');
        const first = lines.findIndex(value => value.trim());
        for (const [index, original] of lines.entries()) {
            const raw = original.trim().replace(/^[-*+•–—](?:\s+|(?=[A-Za-z]))/, '');
            const marker = raw.match(/^\(\((HP|HPB|HPBAR|BAR|B)\)\)\s*(.*)$/i);
            const line = marker ? marker[2].trim() : raw;
            const inlineBar = !marker ? line.match(/^(.+?)\s*\(\(((?:BAR|B|HPBAR|HPB))[^)]*\)\)\s*(?:[+-]?[\d,]+|\?+)(?:\/(?:[\d,]+|\?+))?(?:\s*HP)?(?:\s*[:|,].*)?$/i) : null;
            const isGenericBar = (marker && !/^HP/i.test(marker[1])) || (inlineBar && !/^HP/i.test(inlineBar[2]));
            const hp = isGenericBar
                ? line.match(/^(.+?)(?::|\s*\(\((?:BAR|B)[^)]*\)\))\s*(?:[+-]?[\d,]+|\?+)(?:\/(?:[\d,]+|\?+))?\s*HP\b/i)
                : (inlineBar || (marker
                    ? line.match(/^(.+?):\s*(?:[+-]?[\d,]+|\?+)(?:\/(?:[\d,]+|\?+))?(?:\s*HP)?(?:\s*[:|,].*)?$/i)
                    : line.match(/^(.+?):\s*(?:[+-]?[\d,]+|\?+)(?:\/(?:[\d,]+|\?+))?\s*HP\b/i)));
            const primary = tag === 'CHARACTER' && index === first ? line.match(/^(?:Name:\s*)?([^:\n]+)(?::.*)?$/i)?.[1] : null;
            const pasted = ['PARTY', 'BENCHED PARTY'].includes(tag)
                && line.match(/^(?:Name:\s*([^|]+)|([^:|]+):\s*(?:Level\b|Benched\b))/i);
            const pastedName = pasted?.[1] || (pasted?.[2] && !isStatFieldLabel(pasted[2]) ? pasted[2] : null);
            const name = hp?.[1] || primary || pastedName;
            if (name?.trim() && !isStatFieldLabel(name)) actors.push({ label: name.trim(), tag, content: blocks[tag], line: index });
        }
    }
    return actors;
}

/** Resolve only an unambiguous committed binding; never allocate identity on a read. */
export function findMemoActorId(bindings, label) {
    const name = actorName(label);
    if (!name) return null;
    const matches = Object.entries(bindings || {}).filter(([id, record]) =>
        uuid.test(id) && typeof record?.label === 'string' && actorName(record.label) === name);
    return matches.length === 1 ? matches[0][0] : null;
}

/** Roster producers must resolve their committed UUID before any asynchronous work. */
export function memoActorSelector(bindings, label) {
    const actorId = findMemoActorId(bindings, label);
    if (!actorId) throw Object.assign(new Error('Save this roster before generating its portrait.'), { code: 'MEMO_ACTOR_IDENTITY_REQUIRED' });
    return Object.freeze({ kind: 'actor', actorId });
}
