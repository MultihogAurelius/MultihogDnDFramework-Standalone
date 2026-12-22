import { actorName } from './memo-actor-identity.js';

const tag = /(?<tagStyle>\*{1,3}|_{1,3}|)\[XP:(?<target>[^:|[\]\r\n]+):(?<amount>\d+)\|(?<detail>[^[\]\r\n]+)\]\k<tagStyle>|(?<parenStyle>\*{1,3}|_{1,3}|)\(\s*XP:(?<parenTarget>[^:|()\r\n]+):(?<parenAmount>\d+)\|(?<parenDetail>[^()\r\n]+(?:\([^()\r\n]*\)[^()\r\n]*)*)\)\k<parenStyle>|(?<open>\*{1,2}|_{1,2}|)\(\s*(?:Party\s+XP\s*:?\s*\+?(?<p1>\d+)|XP\s*:?\s*\+(?<p2>\d+)|\+(?<p3>\d+)\s+(?:Party\s+)?XP)\s*[:|\-–—]\s*(?<reason>[^()\r\n]+(?:\([^()\r\n]*\)[^()\r\n]*)*)\)\k<open>/gi;
const stickyTag = new RegExp(tag.source, 'iy');

/** If a valid XP award starts at `start`, return its exclusive end index; otherwise -1. */
export function matchAwardEnd(text, start) {
    stickyTag.lastIndex = start;
    const match = stickyTag.exec(text);
    if (!match) return -1;
    const { target, amount, reason } = extractAward(match.groups);
    return validAward(target, Number(amount), reason) ? stickyTag.lastIndex : -1;
}

function extractAward(groups) {
    if (groups.parenTarget !== undefined) {
        return { target: groups.parenTarget, amount: groups.parenAmount, reason: groups.parenDetail };
    }
    if (groups.target !== undefined) {
        return { target: groups.target, amount: groups.amount, reason: groups.detail };
    }
    return {
        target: 'PARTY',
        amount: groups.p1 ?? groups.p2 ?? groups.p3,
        reason: groups.reason,
    };
}

function validAward(target, amount, reason) {
    return target.trim() && reason.trim() && Number.isSafeInteger(amount) && amount > 0;
}

export function stripAwards(text) {
    return String(text).replace(tag, (source, ...args) => {
        const { target, amount, reason } = extractAward(args.at(-1));
        return validAward(target, Number(amount), reason) ? '' : source;
    });
}

export function formatAwards(text) {
    // Keep model-supplied names and reasons literal through Markdown and HTML parsing.
    const literal = value => value.trim().replace(/[\p{P}\p{S}]/gu, char => `&#${char.codePointAt(0)};`);
    return text.replace(tag, (source, ...args) => {
        const { target, amount: raw, reason } = extractAward(args.at(-1));
        const amount = Number(raw);
        if (!validAward(target, amount, reason)) return source;
        const recipient = actorName(target) === 'party' ? 'the party' : literal(target);
        return `**+${amount.toLocaleString()} XP for ${recipient}** — ${literal(reason)}`;
    });
}

export function allocateAwards(rewards, roster, mode = 'shared', previous = []) {
    const awards = [];
    const remaining = previous.slice();
    const active = roster.filter(actor => !actor.benched);
    const eligible = active.filter(actor => actor.id && roster.filter(other => other.id === actor.id).length === 1);
    const softSplit = mode === 'split' || mode === 'individual';
    const playerOnly = mode === 'player-only';
    const partyRecipients = playerOnly ? eligible.filter(actor => actor.player) : eligible;
    for (const { target, amount, reason: detail } of rewards) {
        const name = actorName(target);
        const reason = detail.trim();
        if (!validAward(name, amount, reason)) continue;
        const index = remaining.findIndex(entry => entry.name === name && entry.amount === amount && entry.reason === reason);
        if (index >= 0) {
            awards.push(...remaining.splice(index, 1));
            continue;
        }
        const party = name === 'party';
        let recipients = partyRecipients;
        if (!party) {
            const matches = active.filter(actor => {
                const label = actorName(actor.label);
                return label === name || (!actor.player && label.replace(/\s+\([^()]+\)$/, '') === name);
            });
            if (matches.length !== 1 || !partyRecipients.includes(matches[0])) continue;
            if (softSplit || playerOnly) recipients = matches;
        }
        if (!recipients.length) continue;
        const perRecipient = party && softSplit ? Math.max(1, Math.round(amount / Math.sqrt(recipients.length))) : amount;
        const grants = Object.fromEntries(recipients.map(actor => [actor.id, perRecipient]));
        awards.push({ name, reason, amount, grants });
    }
    return awards;
}
