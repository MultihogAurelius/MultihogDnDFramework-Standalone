import { matchAwardEnd } from '../../../../../multihog/xp-awards.js';
import { computeXpBarPercentage } from '../../../../../multihog/xp-progression.js';

// Shared by preview validation, the Control Room reducer and chat rendering.
export const footerIcons = ['heart', 'bolt', 'gem', 'star', 'shield', 'brain', 'coins', 'clock', 'location-dot', 'fire', 'droplet', 'moon', 'sun', 'battery-half', 'eye', 'skull', 'dice', 'circle'];
export const footerColors = ['red', 'gold', 'blue', 'green', 'violet', 'muted'];
const defaults = new Map([
    ['hp', ['heart', 'red']], ['fp', ['bolt', 'gold']], ['xp', ['gem', 'blue']],
    ['cp', ['gem', 'gold']], ['character points', ['gem', 'gold']], ['level', ['star', 'gold']],
    ['location', ['location-dot', 'violet']], ['time', ['clock', 'gold']], ['sanity', ['brain', 'violet']],
]);
const plain = (s, max) => typeof s === 'string' && s.trim() && s.length <= max && !/[<>\r\n|]/.test(s);
export function validFooterLayout(layout) {
    return layout && Object.keys(layout).every(k => ['separator', 'fields'].includes(k))
        && (layout.separator === undefined || typeof layout.separator === 'string' && /^[^\w\s<>]{1,4}$/u.test(layout.separator))
        && Array.isArray(layout.fields) && layout.fields.length > 0 && layout.fields.length <= 32
        && layout.fields.every(f => f && Object.keys(f).every(k => ['label', 'icon', 'color', 'row', 'type'].includes(k))
            && plain(f.label, 48) && f.label === f.label.trim() && footerIcons.includes(f.icon) && footerColors.includes(f.color)
            && Number.isInteger(f.row) && f.row >= 1 && f.row <= 6 && ['auto', 'meter', 'badge', 'path'].includes(f.type))
        && new Set(layout.fields.map(f => f.label.toLowerCase())).size === layout.fields.length;
}

function fraction(value) {
    const m = value.match(/^(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:\/\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)|(%))$/);
    if (!m) return null;
    const max = m[3] ? 100 : Number(m[2].replaceAll(',', ''));
    const n = Number(m[1].replaceAll(',', ''));
    return max > 0 && Number.isFinite(max) && Number.isFinite(n) ? Math.min(1, Math.max(0, n / max)) : null;
}

function parseField(token, fields) {
    const text = token.replace(/^\((.*)\)$/u, '$1').trim();
    const lower = text.toLowerCase();
    // Support both "FP: 8/12" and "8/12 FP" without interpolating model text into a regex.
    const suffix = text.match(/^(-?[\d,.]+(?:\s*\/\s*[\d,.]+|%)?)\s+([\p{L}][\p{L} ._-]{0,47})$/u);
    const custom = fields.find(f => suffix ? suffix[2].toLowerCase() === f.label.toLowerCase()
        : lower.startsWith(f.label.toLowerCase()) && /^[\s:=]/.test(text.slice(f.label.length)));
    const match = text.match(/^([^\d:=][^:=]{0,47}?)\s*[:=]\s*(.+)$/u)
        || text.match(/^([^\d:=][^:=]{0,47}?)\s+(-?\d.*)$/u);
    let label = suffix?.[2] ?? (custom ? text.slice(0, custom.label.length) : match?.[1]?.trim());
    let value = suffix?.[1] ?? (custom ? text.slice(label.length).replace(/^\s*[:=]?\s*/, '') : match?.[2]);
    if (!value || !label) {
        label = '';
        value = token;
    }
    const key = label.toLowerCase();
    const [icon, color] = defaults.get(key) || ['circle', 'violet'];
    const type = custom?.type || (key === 'location' ? 'path' : 'auto');
    return { label, value, icon: custom?.icon || icon, color: custom?.color || color,
        row: custom?.row ?? (['location', 'time', 'day'].includes(key) || /^\d{1,2}:\d\d/.test(token) ? 2 : 1),
        ratio: label && ['auto', 'meter'].includes(type) ? fraction(key === 'status' ? value.replace(/ HP$/i, '') : value) : null,
        path: type === 'path', custom: !!custom };
}

// Require a recognizable boundary before touching ordinary narrator prose.
export function parseFlexibleFooter(source, layout, { stockProgression = true } = {}) {
    if (!source || source.length > 4096) return null;
    const fields = validFooterLayout(layout) ? [...layout.fields].sort((a, b) => b.label.length - a.label.length) : [];
    const text = source.trim();
    if (matchAwardEnd(text, 0) > 0) return null;
    const wrapped = text.match(/^\[status\]([\s\S]+?)\[\/status\]$/i);
    if (!wrapped && /\[\/?status\]/i.test(text)) return null;
    // Some prompts wrap several pipe-separated fields inside one (Status: ...) group.
    const body = (wrapped?.[1] ?? text).trim().replace(/^\(Status:\s*([^()|\n]+\|[^()\n]+)\)/i, '$1');
    const lines = body.split(/\n+/).map(line => line.trim()).filter(Boolean);
    if (!wrapped && lines.length > 1 && !lines[0].includes('|') && !parseField(lines[0], fields).custom
        && !defaults.has(parseField(lines[0], fields).label.toLowerCase())) return null;
    const parts = body.split(/\s*(?:\||\r?\n)\s*/).flatMap(s => fields.length && layout.separator ? s.split(layout.separator) : [s])
        .map(s => s.trim()).filter(Boolean);
    if (!parts.length || parts.length > 40 || parts.some(s => s.length > 512)) return null;
    const items = parts.map(s => parseField(s, fields));
    if (!wrapped) {
        const first = items[0];
        if (lines.slice(1).some(line => !line.includes('|') && !parseField(line, fields).label && !/^\d\d?:\d\d/.test(line))) return null;
        const explicit = /^\(Status:/i.test(text);
        const structured = first.label && items.filter(i => i.label).length >= 2
            && (first.custom || defaults.has(first.label.toLowerCase()) || items.some(i => i.ratio !== null)
                || items.every(i => /^-?[\d,.]+$/.test(i.value)) || /^\([^()]+:\s*.+\)/.test(body));
        if (!explicit && !structured && !(first.custom && items.length === 1 && first.ratio !== null)) return null;
        if (items.some(i => !i.label && !/^\d{1,2}:\d{2}\b/.test(i.value) && !explicit && !body.includes('|'))) return null;
    }
    const levelItem = items.find(i => /^(?:level|lv)$/i.test(i.label) && /^\d+$/.test(i.value.trim()));
    if (levelItem) {
        const floor = stockProgression ? undefined : 0;
        for (const item of items) {
            if (item.label.toLowerCase() !== 'xp' || item.ratio === null) continue;
            const m = item.value.match(/^(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*\/\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/);
            if (!m) continue;
            item.ratio = computeXpBarPercentage(
                Number(m[1].replaceAll(',', '')),
                Number(m[2].replaceAll(',', '')),
                levelItem.value,
                floor,
            ) / 100;
        }
    }
    return items;
}

export function validFooterPreview(result) {
    if (!validFooterLayout(result?.layout) || typeof result.sample !== 'string' || /[<>]/.test(result.sample)) return false;
    const items = parseFlexibleFooter(result.sample, result.layout);
    return !!items && result.layout.fields.every(f => items.some(i => i.label.toLowerCase() === f.label.toLowerCase()));
}
