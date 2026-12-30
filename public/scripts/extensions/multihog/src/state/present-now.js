/**
 * Latest narrator/assistant chat message, walking newest-first.
 * User and system messages are skipped so Present Now stays on the last
 * narrator output instead of emptying when the player sends a turn.
 *
 * @param {Array<{ is_user?: boolean, is_system?: boolean, is_hidden?: boolean, extra?: object }>} chat
 * @param {{ includeHidden?: boolean }} [opts]
 * @returns {object|null}
 */
export function findMostRecentNarratorMessage(chat, { includeHidden = false } = {}) {
    if (!Array.isArray(chat) || chat.length === 0) return null;
    for (let i = chat.length - 1; i >= 0; i--) {
        const msg = chat[i];
        if (!msg || msg.is_user || msg.is_system) continue;
        if (!includeHidden && msg.is_hidden) continue;
        const extra = msg.extra || {};
        if (extra.summary || extra.is_summary || extra.summary_data) continue;
        return msg;
    }
    return null;
}

const CHOICES_BLOCK_RE = /<choices\b[^>]*>[\s\S]*?<\/choices\s*>/gi;
const ESCAPED_CHOICES_BLOCK_RE = /&lt;\s*choices\b[^&]*&gt;[\s\S]*?&lt;\s*\/\s*choices\s*&gt;/gi;
const CYOA_CHOICES_DIV_RE = /<div\b[^>]*\brt-cyoa-choices\b[^>]*>[\s\S]*?<\/div\s*>/gi;
const BUTTON_BLOCK_RE = /<button\b[^>]*>[\s\S]*?<\/button\s*>/gi;
const ESCAPED_BUTTON_BLOCK_RE = /&lt;\s*button\b[^&]*&gt;[\s\S]*?&lt;\s*\/\s*button\s*&gt;/gi;

export const OFFERED_OPTIONS_HEADER = 'OFFERED OPTION TEXT — not evidence of selection, observation, or completion; a later explicit Narrator outcome controls:';
export const OFFERED_OPTIONS_END = 'END OFFERED OPTION TEXT';
export const OFFERED_OPTIONS_EVIDENCE_RULE = 'Offered option text, player intents, attempts, and conditional plans in chat history are not completed actions or observations and cannot alone justify ADD_ASSET, KNOWN, observed:true, or a thread. Do not create or update lore, EVENT, or QUEST records from them alone. Story-derived updates require explicit play and a Narrator-established outcome; a later explicit Narrator outcome controls, and completed earlier facts may still be used for catch-up.';

const LEGACY_OFFERED_OPTIONS_HEADER = 'UNCHOSEN OPTIONS — offered only; not selected, observed, or completed:';
const LEGACY_OFFERED_OPTIONS_END = 'END UNCHOSEN OPTIONS';
const SOURCE_MARKER_PREFIXES = [
    OFFERED_OPTIONS_HEADER,
    OFFERED_OPTIONS_END,
    LEGACY_OFFERED_OPTIONS_HEADER,
    LEGACY_OFFERED_OPTIONS_END,
].map(value => value.toLowerCase());

/** Prevent source prose from forging trusted option-boundary lines in opted-in history. */
export function neutralizeOfferedOptionMarkerLines(text) {
    return String(text || '').split(/(\r\n|\n|\r)/).map((part, index) => {
        if (index % 2) return part;
        const candidate = part.trimStart().toLowerCase();
        if (!SOURCE_MARKER_PREFIXES.some(prefix => candidate.startsWith(prefix))) return part;
        return part.replace(/^(\s*)/, '$1[source literal] ');
    }).join('');
}

function decodeTagEntities(value) {
    return String(value || '')
        .replace(/&quot;/gi, String.fromCharCode(34))
        .replace(/&apos;/gi, String.fromCharCode(39))
        .replace(/&#0?39;/gi, String.fromCharCode(39))
        .replace(/&amp;/gi, '&');
}

/** Read actual attributes, rather than class-like text inside another value. */
function tagAttributes(token) {
    let source = String(token || '').trim();
    // Escaped CYOA tags need entity decoding only while inspecting this tag;
    // labels and the surrounding message remain encoded.
    if (/^&lt;/i.test(source)) {
        source = decodeTagEntities(source.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>'));
    }
    const opening = /^<\s*\/?\s*[a-z][a-z0-9-]*\b([\s\S]*)>$/i.exec(source);
    if (!opening) return [];
    const rest = opening[1].replace(/\/\s*$/, '');
    const attributes = [];
    const attributeRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let match;
    while ((match = attributeRe.exec(rest))) {
        attributes.push({
            name: match[1].toLowerCase(),
            value: decodeTagEntities(match[2] ?? match[3] ?? match[4] ?? ''),
        });
    }
    return attributes;
}

function hasCyoaChoicesClass(token) {
    return tagAttributes(token).some(attribute => attribute.name === 'class'
        && attribute.value.split(/\s+/).some(name => name.toLowerCase() === 'rt-cyoa-choices'));
}

const EVIDENCE_TRANSIENT_TAGS = new Set(['details', 'pre', 'thought', 'thinking', 'reasoning', 'think']);

/** Skip private containers, including nested elements of the same kind. */
export function stripEvidencePayloads(text) {
    const source = String(text || '');
    const tags = /<\s*(\/?)\s*([a-z][a-z0-9-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
    let hidden = '';
    let depth = 0;
    let cursor = 0;
    let output = '';
    for (const match of source.matchAll(tags)) {
        const [raw, closing, name] = match;
        const tag = name.toLowerCase();
        const selfClosing = /\/\s*>$/.test(raw);
        if (depth) {
            if (tag !== hidden || selfClosing) continue;
            depth += closing ? -1 : 1;
            if (!depth) cursor = match.index + raw.length;
            continue;
        }
        if (closing) continue;
        const privateMap = tag === 'div' && tagAttributes(raw).some(({ name }) =>
            name === 'data-dungeon-map' || name === 'data-dungeon-delta');
        if (!privateMap && !EVIDENCE_TRANSIENT_TAGS.has(tag)) continue;
        output += source.slice(cursor, match.index);
        cursor = match.index + raw.length;
        hidden = tag;
        depth = selfClosing ? 0 : 1;
    }
    return depth ? output : output + source.slice(cursor);
}

function optionTokenRe() {
    return /<\s*(\/?)\s*(choices|button|div)\b(?:(?:"[^"]*"|'[^']*'|[^'">])*)>|&lt;\s*(\/?)\s*(choices|button|div)\b(?:(?!&gt;)[\s\S])*?&gt;/gi;
}

function readOptionToken(match) {
    const escaped = match[4] !== undefined;
    return {
        index: match.index,
        end: match.index + match[0].length,
        raw: match[0],
        tag: String(escaped ? match[4] : match[2]).toLowerCase(),
        closing: Boolean(escaped ? match[3] : match[1]),
        escaped,
        selfClosing: !escaped && /\/\s*>$/.test(match[0]),
    };
}

function cleanChoiceLabel(value, escaped = false) {
    const text = String(value || '');
    const withoutTags = escaped
        ? text.replace(/&lt;\s*\/?\s*[a-z][a-z0-9-]*\b(?:(?!&gt;)[\s\S])*?&gt;/gi, ' ')
        : text.replace(/<\/?\s*[a-z][a-z0-9-]*\b(?:(?:"[^"]*"|'[^']*'|[^'">])*)>/gi, ' ');
    return withoutTags
        .replace(/&quot;/gi, '"')
        .replace(/&apos;/gi, '\'')
        .replace(/&#0?39;/gi, '\'')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Collect labels as containers close. Ignore ordinary prose divs outside offers. */
export function markCyoaChoiceBlocksUnchosen(text) {
    const raw = neutralizeOfferedOptionMarkerLines(stripEvidencePayloads(text));
    const stack = [];
    let offer = null;
    let labels = [];
    let cursor = 0;
    let output = '';
    let malformed = false;
    for (const match of raw.matchAll(optionTokenRe())) {
        const token = readOptionToken(match);
        if (token.selfClosing) continue;
        const top = stack.at(-1);
        // Encoded tags inside raw labels (and vice versa) are literal text.
        if (offer && token.escaped !== offer.escaped) continue;
        if (!token.closing) {
            if (token.tag === 'button' && top?.tag === 'button') return '';
            if (!offer && (token.tag !== 'div' || hasCyoaChoicesClass(token.raw))) {
                offer = token;
                labels = [];
            }
            token.labelCount = labels.length;
            stack.push(token);
            continue;
        }
        if (!top || top.tag !== token.tag || top.escaped !== token.escaped) {
            if (offer || token.tag !== 'div') return '';
            malformed = true;
            continue;
        }
        stack.pop();
        if (!offer) continue;
        // Prefer buttons over their containing div, then fall back to plain text.
        if (labels.length === top.labelCount && (top === offer || top.tag === 'button' || stack.at(-1) === offer)) {
            const label = cleanChoiceLabel(raw.slice(top.end, token.index), top.escaped);
            if (label) labels.push(label);
        }
        if (top !== offer) continue;
        output += raw.slice(cursor, offer.index);
        if (labels.length) output += '\n' + OFFERED_OPTIONS_HEADER + '\n- ' + labels.join('\n- ') + '\n' + OFFERED_OPTIONS_END + '\n';
        cursor = token.end;
        offer = null;
    }
    if (offer || (cursor && (malformed || stack.length))) return '';
    return (output + raw.slice(cursor)).replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Remove CYOA choice markup (and its inner text) so Present Now only sees
 * narrative prose. Hypothetical names in choice/button blocks are not scene presence.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripCyoaChoiceBlocks(text) {
    let raw = String(text || '');
    if (!raw) return '';
    raw = raw.replace(CHOICES_BLOCK_RE, '');
    raw = raw.replace(ESCAPED_CHOICES_BLOCK_RE, '');
    raw = raw.replace(CYOA_CHOICES_DIV_RE, '');
    raw = raw.replace(BUTTON_BLOCK_RE, '');
    raw = raw.replace(ESCAPED_BUTTON_BLOCK_RE, '');
    return raw.replace(/\n{3,}/g, '\n\n').trim();
}

/** Shared Unicode name-only matcher; recently recorded NPCs can require their full name. */
export function narrativeMentionsNpcName(narrativeText, npcLabel, opts = {}) {
    const text = String(narrativeText || '');
    const cleaned = String(npcLabel || '')
        .replace(/\s*\(.*?\)/g, '')
        .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned || text.length === 0) return false;

    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordBoundaryRe = (phrase) => new RegExp(
        `(?:^|[^\\p{L}\\p{N}])${phrase}(?:[^\\p{L}\\p{N}]|$)`,
        'u',
    );

    if (cleaned.length >= 2) {
        const fullPattern = escapeRe(cleaned).replace(/\s+/g, '\\s+');
        if (wordBoundaryRe(fullPattern).test(text)) return true;
    }

    if (opts.requireFullName) return false;

    const tokens = cleaned.split(/\s+/).filter(t => t.length >= 2);
    for (const token of tokens) {
        if (wordBoundaryRe(escapeRe(token)).test(text)) return true;
    }
    return false;
}
