import { actorName, findMemoActorId, memoActors } from './memo-actor-identity.js';

export const restContinuation = 'The Long Rest and spell preparation are complete. The sheet includes preparation choices but still shows pre-rest time and resources. Resume at the wake-up time in the preceding narration. Do not repeat the rest or offer preparation again. Present the next decision and choices with one normal status footer reflecting recovery and elapsed time exactly once. Do not resolve player actions.';

export const longRestTool = {
    type: 'function',
    function: {
        name: 'long_rest',
        description: 'Finish a successful Long Rest and pause for spell preparation. Call alone, without other output. Never call in modern scenarios or any scenario with no spells to prepare. Never use for an interrupted or short rest.',
        parameters: {
            type: 'object', additionalProperties: false, required: ['narration'],
            properties: { narration: { type: 'string', description: 'Brief player-facing prose including who rested, elapsed time and wake-up time. No choices, status footer or markup.' } },
        },
    },
};

export function preparationRoster(tracker) {
    return memoActors(tracker).filter(a => ['CHARACTER', 'PARTY'].includes(a.tag)).map(a => ({
        label: a.label, player: a.tag === 'CHARACTER',
        id: a.tag === 'CHARACTER' ? 'player' : findMemoActorId(tracker.memoActorBindings, a.label),
    }));
}

export function eligibleCasters(text, roster) {
    const lines = text.trim().split(/\r?\n/);
    if (lines[0] === 'NONE' && lines.length === 1) return [];
    const result = lines.map(line => {
        const name = actorName(line.replace(/^\s*[-*•]\s+/, ''));
        const matches = roster.filter(a => actorName(a.label) === name
            || actorName(a.label).replace(/\s+\([^()]+\)$/, '') === name);
        if (matches.length !== 1) throw new Error('Unclear rest roster. Retry or use the memo editor.');
        return matches[0];
    });
    return [...new Set(result)];
}

function unclear() {
    throw new Error('Cannot isolate this spell section. Use one [SPELLS] block for the player or consecutive Spells: rows for a companion. Other layouts can be edited manually in Raw View.');
}

// Offsets belong only to the inspected memo revision. Never split names or descriptions.
export function spellTarget(tracker, actor) {
    const memo = tracker.currentMemo;
    const tag = actor.player ? 'SPELLS' : 'PARTY';
    const markers = [...memo.matchAll(/\[(\/?)(SPELLS|PARTY|CHARACTER|BENCHED PARTY)\]/gi)]
        .filter(m => m[2].toUpperCase() === tag);
    if (markers.length !== 2 || markers[0][1] || !markers[1][1]) unclear();
    const start = markers[0].index;
    const end = markers[1].index + markers[1][0].length;
    const actors = memoActors(tracker).filter(a => a.tag === (actor.player ? 'CHARACTER' : 'PARTY'));
    const matches = actors.filter(a => actorName(a.label) === actorName(actor.label));
    if (matches.length !== 1 || (actor.player && actors.length !== 1)
        || (actor.id && !actor.player && findMemoActorId(tracker.memoActorBindings, actor.label) !== actor.id)) unclear();
    if (actor.player) {
        const text = memo.slice(start, end);
        if (!validDraft(text, true)) unclear();
        return { start, end, text };
    }
    const body = memo.slice(start + markers[0][0].length, markers[1].index);
    const lines = [...body.trim().matchAll(/[^\n]*(?:\n|$)/g)];
    const first = matches[0].line;
    const next = actors.find(a => a.line > first)?.line;
    const rows = lines.slice(first + 1, next);
    const spells = rows.filter(m => /^\s*Spells?:/i.test(m[0]));
    if (!spells.length || rows.some(m => /^\s*(?:[-*•]|Name:|\[)|^[^:]+\([^)]+\):/i.test(m[0]))) unclear();
    const offset = start + markers[0][0].length + body.indexOf(body.trim());
    const from = offset + spells[0].index;
    const to = offset + spells.at(-1).index + spells.at(-1)[0].replace(/\r?\n$/, '').length;
    const text = memo.slice(from, to);
    if (!validDraft(text, false)) unclear();
    return { start: from, end: to, text };
}

export function validDraft(text, player) {
    if (!text.trim()) return false;
    const body = player ? text.trim().match(/^\[SPELLS\]\s*([\s\S]*?)\s*\[\/SPELLS\]$/i)?.[1] : text;
    return Boolean(body?.trim()) && !/^\s*\[\/?[A-Z][A-Z_ ]*\]/im.test(body)
        && !/\[\/?(?:SPELLS|PARTY|CHARACTER|BENCHED PARTY)\]/i.test(body)
        && (player || body.split(/\r?\n/).every(line => /^\s*Spells?:/i.test(line)));
}

export function proposal(reply, player) {
    const blocks = [...reply.matchAll(/\[SPELLS\][\s\S]*?\[\/SPELLS\]/gi)];
    if (blocks.length !== 1 || (reply.match(/\[\/?SPELLS\]/gi) || []).length !== 2) return null;
    const text = player ? blocks[0][0] : blocks[0][0].slice(8, -9).trim();
    return validDraft(text, player) ? text : null;
}

export function applyDraft(memo, target, draft, player) {
    if (memo.slice(target.start, target.end) !== target.text || !validDraft(draft, player)) unclear();
    const eol = target.text.includes('\r\n') ? '\r\n' : '\n';
    return memo.slice(0, target.start) + draft.replace(/\r?\n/g, eol) + memo.slice(target.end);
}
