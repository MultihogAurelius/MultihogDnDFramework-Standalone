const plainLabel = String.raw`[\p{L}][\p{L}\p{M}'’.]*(?:-[\p{L}\p{M}'’.]+)*(?:\s+[\p{L}][\p{L}\p{M}'’.]*(?:-[\p{L}\p{M}'’.]+)*){0,4}`;
const wrappedName = String.raw`(?:\+\+[^+\r\n]{1,40}\+\+|[\p{L}][\p{L}\p{M}'’.-]*(?:\s+[\p{L}][\p{L}\p{M}'’.-]*){0,2})`;
const bracketNote = String.raw`(?:\s*(?:[—–,;:-]\s*|\s+)([^\s\]\r\n][^\]\r\n]{0,59}))?\s*`;
const bracketNoteNonCapturing = String.raw`(?:\s*(?:[—–,;:-]\s*|\s+)[^\s\]\r\n][^\]\r\n]{0,59})?\s*`;
const verdictClause = String.raw`(?:\s*[—–-]\s*[^()\r\n]{1,60})?`;
const targetMatch = String.raw`(?:(Touch\s+AC|Flat-Footed\s+AC|AC|DC|CMD)\s+(\d{1,3})|(${wrappedName}(?:['’]s?)?(?:\s+(?:AC|DC|CMD))?)\s+(\d{1,3})|(\d{1,3}))`;
const checkPattern = /^\(([\p{L}][\p{L}\p{M} '’-]{0,59}):\s*DC\s+(\d{1,3})(?:\s*[,;—–-][^()\r\n]{1,120})?\)$/iu;
const rollPattern = new RegExp(
    String.raw`^\(Roll:\s*([1-9]|1\d|20)(?:\s*\[Roll${bracketNoteNonCapturing}\])?\s*([+−-])\s*(\d{1,3})(?:\s*\[Mod${bracketNoteNonCapturing}\])?\s*=\s*(-?\d{1,4})${verdictClause}\)$`,
    'iu',
);
const attackTermMatch = String.raw`[+−-]\s*\d{1,3}(?:\s*\[[^\]\r\n]{1,40}\]|\s+${plainLabel})?`;
const attackTermCapture = String.raw`([+−-])\s*(\d{1,3})(?:\s*\[([^\]\r\n]{1,40})\]|\s+(${plainLabel}))?`;
const attackPattern = new RegExp(
    String.raw`^\(([\p{L}][\p{L}\p{M} '’-]{0,39}):\s*(?:(${wrappedName})\s+)?([1-9]|1\d|20)(?:\s*\/\s*([1-9]|1\d|20))?(?:\s*\[(?:Roll|d20)${bracketNote}\])?(?:\s*([+−-])\s*(\d{1,3})(?:\s*\[(?:Mod${bracketNote}|([^\s\]\r\n][^\]\r\n]{0,59}))\])?)?((?:\s*${attackTermMatch})*)\s*=\s*(-?\d{1,4})\s+vs\.?\s+${targetMatch}(?:\s*;\s*(?:(?:advantage|disadvantage)\s+rolls:\s*(?:[1-9]|1\d|20)\s*\/\s*(?:[1-9]|1\d|20)|disadvantage[—–-]\s*(?:[1-9]|1\d|20)\s+discarded))?${verdictClause}\)(?:\s+(\([^()\r\n]{1,120}\)(?:\s+\([^()\r\n]{1,120}\))*))?$`,
    'iu',
);
const extraAttackTermPattern = new RegExp(attackTermCapture, 'gu');
const unescapeBrackets = text => (text.includes('\\') ? text.replace(/\\([[\]])/g, '$1') : text);
const stripNameMarkers = text => text.replace(/\+\+/g, '').trim();
const damagePattern = /^\(Damage:\s*([^→\r\n]{1,100}?)\s*→\s*(?:(\d+(?:\s*[+−-]\s*\d+)+)\s*=\s*)?(\d{1,6})\s+([\p{L}][\p{L} -]{0,39}?)(?:\s*([—–;,]\s*[^()\r\n]{1,120}))?\)$/iu;
const diceTermLabel = String.raw`(?:\s*\[[\p{L}\p{N}][\p{L}\p{M}\p{N} '’.,:-]*\]|\s+${plainLabel})`;
const diceFormula = new RegExp(
    String.raw`^(?:[1-9]\d{0,2})?d[1-9]\d{0,2}${diceTermLabel}?(?:\s*[+−-]\s*(?:(?:[1-9]\d{0,2})?d[1-9]\d{0,2}|\d{1,3})${diceTermLabel}?)*$`,
    'iu',
);

function d20Roll(label, target, [, die, sign, modifier, total], attack = false) {
    const bonus = sign === '+' ? Number(modifier) : -Number(modifier);
    if (Number(die) + bonus !== Number(total)) return null;
    let success = Number(total) >= Number(target);
    if (attack && (die === '1' || die === '20')) success = die === '20';
    return {
        label, die, total, success, attack,
        target: (attack ? 'AC ' : 'DC ') + target,
        formula: `${die} ${sign} ${modifier} =`,
    };
}

function parseAttackRoll(match) {
    const [
        , rawLabel, rawActor, firstDie, secondDie, rollNote,
        sign, modifier, modNote, altModLabel, extraText, total,
        stdTargetKind, stdTarget, namedTargetKind, namedTarget, bareTarget,
        trailingNote,
    ] = match;
    const label = rawLabel.trim();
    const actor = rawActor ? stripNameMarkers(rawActor) : '';
    const attack = /\battack\b|\bstrike\b/i.test(label);
    const target = stdTargetKind
        ? `${stdTargetKind.toUpperCase()} ${stdTarget}`
        : namedTargetKind
            ? `${stripNameMarkers(namedTargetKind)} ${namedTarget}`
            : `vs ${bareTarget}`;
    const targetValue = Number(stdTarget ?? namedTarget ?? bareTarget);
    let die = firstDie;
    if (secondDie) {
        const a = Number(firstDie);
        const b = Number(secondDie);
        const taken = rollNote?.match(/\btake\s+([1-9]|1\d|20)\b/i)?.[1];
        if (taken && (Number(taken) === a || Number(taken) === b)) {
            die = taken;
        } else if (/\bdisadvantage\b/i.test(rollNote || '')) {
            die = String(Math.min(a, b));
        } else if (/\badvantage\b/i.test(rollNote || '')) {
            die = String(Math.max(a, b));
        }
    }
    let sum = Number(die);
    const head = secondDie
        ? `${firstDie} / ${secondDie}${rollNote ? ` [${rollNote.trim()}]` : ''}`
        : (rollNote ? `${die} [${rollNote.trim()}]` : die);
    const formulaParts = [actor ? `${actor} ${head}` : head];
    if (modifier !== undefined) {
        sum += sign === '+' ? Number(modifier) : -Number(modifier);
        const firstNote = (modNote ?? altModLabel)?.trim();
        const modPart = firstNote ? `${modifier} [${firstNote}]` : modifier;
        formulaParts.push(`${sign} ${modPart}`);
    }
    if (extraText) {
        extraAttackTermPattern.lastIndex = 0;
        let term;
        while ((term = extraAttackTermPattern.exec(extraText))) {
            const [, termSign, termValue, bracketLabel, bareLabel] = term;
            const termLabel = (bracketLabel ?? bareLabel)?.trim();
            sum += termSign === '+' ? Number(termValue) : -Number(termValue);
            formulaParts.push(`${termSign} ${termValue}${termLabel ? ` [${termLabel}]` : ''}`);
        }
    }
    if (sum !== Number(total)) return null;
    let success = Number(total) >= targetValue;
    if (attack && (die === '1' || die === '20')) success = die === '20';
    const result = {
        label,
        die,
        total,
        success,
        attack,
        target,
        formula: `${formulaParts.join(' ')} =`,
    };
    const note = trailingNote?.trim();
    if (note) result.note = note;
    return result;
}

export function parseSkillRoll(check, roll) {
    const target = checkPattern.exec(check);
    const result = rollPattern.exec(unescapeBrackets(roll));
    return target && result ? d20Roll(target[1], target[2], result) : null;
}

export function parseCombatRoll(text) {
    const normalized = unescapeBrackets(text);
    const attack = attackPattern.exec(normalized);
    if (attack) return parseAttackRoll(attack);

    const damage = damagePattern.exec(normalized);
    if (!damage) return null;
    const [, rawSource, breakdown, total, type, rawNote] = damage;

    // Extract inline parenthetical die breakdown, e.g. "2d10 (2 + 2) + 3" → source "2d10 + 3", inlineTerms ["2", "+ 2"]
    let source = rawSource;
    let inlineTerms = null;
    const inlineMatch = /^(.*?)\s*\(([\d\s+−-]+)\)\s*(.*)$/u.exec(rawSource);
    if (inlineMatch) {
        const [, before, inner, after] = inlineMatch;
        source = `${before} ${after}`.replace(/\s+/g, ' ').trim();
        inlineTerms = inner.match(/[+−-]?\s*\d+/g);
        if (!inlineTerms) return null;
    }

    const group = /^([1-9]\d{0,2})\s+[\p{L}-]+$/u.exec(source);
    const named = /^[\p{L}][\p{L}\p{M}\p{N} '’.:-]*$/u.exec(source);
    if (!diceFormula.test(source) && !((group || named) && (breakdown || inlineTerms))) return null;

    // Validate inline breakdown: die results plus flat modifiers (dice expressions excluded) must sum to total
    if (inlineTerms) {
        const flatSource = source.replace(/\d*d\d+/gi, ' ');
        const flatTerms = flatSource.match(/[+−-]?\s*\d+/g) || [];
        const sum = [...inlineTerms, ...flatTerms]
            .reduce((acc, term) => acc + Number(term.replace('−', '-').replace(/\s+/g, '')), 0);
        if (sum !== Number(total)) return null;
    }

    if (breakdown) {
        const terms = breakdown.match(/[+−-]?\s*\d+/g);
        if (!terms) return null;
        if (group && terms.length !== Number(group[1])) return null;
        const sum = terms.reduce((acc, term) => acc + Number(term.replace('−', '-').replace(/\s+/g, '')), 0);
        if (sum !== Number(total)) return null;
    }
    const formula = rawSource.trim() + ' →' + (breakdown ? ` ${breakdown} =` : '');
    const note = rawNote?.trim();
    return note ? { label: 'Damage', formula, total, type, note } : { label: 'Damage', formula, total, type };
}

export function parseCustomRoll(text) {
    const match = /^\(([^:|→()\r\n]{1,60}):([^|→\r\n]{1,100})→([^|→\r\n]{1,160})(?:\|([^|→\r\n]{1,60}))?\)$/u.exec(text);
    if (!match) return null;
    const [, label, method, result, verdict] = match.map(part => part?.trim());
    if (!label || !method || !result || verdict === '') return null;
    // Without an explicit verdict leave stock damage to its stricter parser.
    if (!verdict && /^(damage|attack|roll)$/i.test(label)) return null;
    return { label, formula: method + ' →', total: result, verdict, custom: true };
}

const singleWrappedRoll = /(\*{1,3}|_{1,3})(\([^\r\n]+?\))\1/y;
const twoLineRoll = /(\*{1,3}|_{1,3})(\([^\r\n)]+?\))\1\s*(?:<br\s*\/?>\s*)*(\*{1,3}|_{1,3})(\([^\r\n)]+?\))\3/y;

/** If a valid formatted roll (single-line or check+roll pair) starts at `start`, return its exclusive end index; otherwise -1. */
export function matchRollEnd(text, start) {
    const ch = text[start];
    if (ch !== '*' && ch !== '_') return -1;
    twoLineRoll.lastIndex = start;
    const pair = twoLineRoll.exec(text);
    if (pair && parseSkillRoll(pair[2], pair[4])) return twoLineRoll.lastIndex;
    singleWrappedRoll.lastIndex = start;
    const single = singleWrappedRoll.exec(text);
    if (single && (parseCombatRoll(single[2]) ?? parseCustomRoll(single[2]))) return singleWrappedRoll.lastIndex;
    return -1;
}

function rollBadge({ label, target, die, formula, total, success, attack, type, note, custom, verdict }) {
    const badge = document.createElement('span');
    badge.className = 'mh-skill-roll';
    if (die) badge.dataset.die = die;
    const icon = document.createElement('span');
    icon.className = custom ? 'fa-solid fa-dice' : type ? 'fa-solid fa-burst' : 'fa-solid fa-dice-d20';
    icon.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'mh-roll-name';
    name.textContent = label;
    badge.append(icon, name);
    if (target) {
        const difficulty = document.createElement('span');
        difficulty.className = 'mh-roll-dc';
        difficulty.textContent = target;
        badge.append(difficulty);
    }
    const equation = document.createElement('span');
    equation.className = 'mh-roll-equation';
    const value = document.createElement('strong');
    value.textContent = total;
    equation.append(formula + ' ', value);
    badge.append(equation);
    if (custom) {
        if (verdict) {
            const outcome = document.createElement('span');
            outcome.className = 'mh-roll-name';
            if (/^(critical )?(success|hit)$/i.test(verdict)) outcome.className = 'mh-roll-pass';
            if (/^(critical )?(failure|miss)$/i.test(verdict)) outcome.className = 'mh-roll-fail';
            outcome.textContent = verdict;
            badge.append(outcome);
        }
        return badge;
    }
    if (type) {
        equation.append(' ' + type + (note ? (/^[;,]/.test(note) ? note : ' ' + note) : ''));
        return badge;
    }
    const outcome = document.createElement('span');
    outcome.className = success ? 'mh-roll-pass' : 'mh-roll-fail';
    outcome.textContent = success ? '✓' : '✕';
    outcome.title = attack ? (success ? 'Hit' : 'Miss') : (success ? 'Success' : 'Failure');
    outcome.setAttribute('role', 'img');
    outcome.setAttribute('aria-label', outcome.title);
    badge.append(outcome);
    if (note) {
        const extra = document.createElement('span');
        extra.className = 'mh-roll-dc';
        extra.textContent = note;
        badge.append(extra);
    }
    return badge;
}

export function decorateChatRolls(root, message, usesStockChecks) {
    if (!root || message?.is_user || message?.is_system || !/(?:Roll|Attack|Save):|→|\bvs\.?\s/i.test(root.textContent)) return;
    let stock;
    for (const check of root.querySelectorAll('em, strong')) {
        if (check.childElementCount || check.closest('pre, code, button, a, choices, blockquote, q')) continue;
        const single = parseCombatRoll(check.textContent) ?? parseCustomRoll(check.textContent);
        if (single) {
            if ((single.attack || single.target) && !(stock ??= usesStockChecks())) continue;
            // Markdown can nest strong and em in either order for triple asterisks.
            const parent = check.parentElement;
            const wrapped = parent.matches('strong, em') && parent.childNodes.length === 1;
            (wrapped ? parent : check).replaceWith(rollBadge(single));
            continue;
        }
        if (check.nodeName !== 'EM' || !checkPattern.test(check.textContent)) continue;
        let next = check.nextSibling;
        while (next && (next.nodeName === 'BR' || (next.nodeType === 3 && !next.textContent.trim()))) {
            next = next.nextSibling;
        }
        if (next?.nodeName !== 'EM' || next.childElementCount) continue;
        const roll = parseSkillRoll(check.textContent, next.textContent);
        if (!roll || !(stock ??= usesStockChecks())) continue;

        const badge = rollBadge(roll);
        while (check.nextSibling !== next) check.nextSibling.remove();
        next.remove();
        check.replaceWith(badge);
    }
}
