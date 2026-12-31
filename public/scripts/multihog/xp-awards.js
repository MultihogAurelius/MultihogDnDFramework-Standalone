import { actorName } from './memo-actor-identity.js';

const xpAmount = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)`;
const tag = new RegExp(String.raw`(?<tagStyle>\*{1,3}|_{1,3}|)\[XP:(?<target>[^:|[\]\r\n]+?)(?::[ \t]*\+?|[ \t]+\+)(?<amount>${xpAmount})[ \t]*\|(?<detail>[^[\]\r\n]+)\]\k<tagStyle>|(?<parenStyle>\*{1,3}|_{1,3}|)\(\s*XP:(?<parenTarget>[^:|()\r\n]+?)(?::[ \t]*\+?|[ \t]+\+)(?<parenAmount>${xpAmount})[ \t]*\|(?<parenDetail>[^()\r\n]+(?:\([^()\r\n]*\)[^()\r\n]*)*)\)\k<parenStyle>|(?<open>\*{1,2}|_{1,2}|)\(\s*(?:Party\s+XP\s*:?\s*\+?(?<p1>${xpAmount})|XP\s*:?\s*\+?(?<p2>${xpAmount})|\+(?<p3>${xpAmount})\s+(?:Party\s+)?XP)\s*[:|\-–—]\s*(?<reason>[^()\r\n]+(?:\([^()\r\n]*\)[^()\r\n]*)*)\)\k<open>`, 'gi');
const stickyTag = new RegExp(tag.source, 'iy');

/** If a valid XP award starts at `start`, return its exclusive end index; otherwise -1. */
export function matchAwardEnd(text, start) {
    stickyTag.lastIndex = start;
    const match = stickyTag.exec(text);
    if (!match) return -1;
    const { target, amount, reason } = extractAward(match.groups);
    return validAward(target, amount, reason) ? stickyTag.lastIndex : -1;
}

function extractAward(groups) {
    const amount = Number((groups.amount ?? groups.parenAmount ?? groups.p1 ?? groups.p2 ?? groups.p3).replaceAll(',', ''));
    if (groups.parenTarget !== undefined) {
        return { target: groups.parenTarget, amount, reason: groups.parenDetail };
    }
    if (groups.target !== undefined) {
        return { target: groups.target, amount, reason: groups.detail };
    }
    return {
        target: 'PARTY',
        amount,
        reason: groups.reason,
    };
}

function validAward(target, amount, reason) {
    return target.trim() && reason.trim() && Number.isSafeInteger(amount) && amount > 0;
}

export function stripAwards(text) {
    return String(text).replace(tag, (source, ...args) => {
        const { target, amount, reason } = extractAward(args.at(-1));
        return validAward(target, amount, reason) ? '' : source;
    });
}

export function formatAwards(text) {
    // Keep model-supplied names and reasons literal through Markdown and HTML parsing.
    const literal = value => value.trim().replace(/[\p{P}\p{S}]/gu, char => `&#${char.codePointAt(0)};`);
    return text.replace(tag, (source, ...args) => {
        const { target, amount, reason } = extractAward(args.at(-1));
        if (!validAward(target, amount, reason)) return source;
        const recipient = actorName(target) === 'party' ? 'the party' : literal(target);
        return `**+${amount.toLocaleString()} XP for ${recipient}** — ${literal(reason)}`;
    });
}

const xpStrongPattern = /^\+\d{1,3}(?:,\d{3})* XP for .+$/;

export function decorateChatXpAwards(root, message) {
    if (!root || message?.is_user || message?.is_system || !root.textContent?.includes(' XP for ')) return;
    for (const strong of root.querySelectorAll('strong')) {
        if (strong.childElementCount || strong.closest('pre, code, button, a, choices, blockquote, q, .mh-xp-award')) continue;
        const heading = strong.textContent?.trim() || '';
        if (!xpStrongPattern.test(heading)) continue;
        const badge = document.createElement('span');
        badge.className = 'mh-xp-award';
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-gem';
        icon.setAttribute('aria-hidden', 'true');
        const amount = document.createElement('span');
        amount.className = 'mh-xp-amount';
        amount.textContent = heading;
        badge.append(icon, amount);

        const next = strong.nextSibling;
        if (next && next.nodeType === 3) {
            const match = /^\s*—\s*([^\r\n]+)/.exec(next.nodeValue || '');
            if (match) {
                const reason = document.createElement('span');
                reason.className = 'mh-xp-reason';
                reason.textContent = '— ' + match[1].trim();
                badge.append(reason);
                const rest = next.nodeValue.slice(match[0].length);
                if (rest) next.nodeValue = rest;
                else next.remove();
            }
        }
        strong.replaceWith(badge);
    }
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
