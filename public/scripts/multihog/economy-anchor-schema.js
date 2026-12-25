/**
 * Pure Economy Anchor schema, formatting, and inventory currency matcher.
 * Zero browser or Node dependencies so both server generation and browser
 * rendering share one canonical contract.
 */

export const ECONOMY_SCHEMA_VERSION = 1;
export const ECONOMY_TIER_SLOTS = Object.freeze(['high', 'mid', 'low']);
export const ECONOMY_TIER_LABELS = Object.freeze({ high: 'High', mid: 'Mid', low: 'Low' });
export const ECONOMY_TONE_KEYS = Object.freeze(['gold', 'silver', 'copper', 'green', 'violet', 'crimson', 'steel']);
export const ECONOMY_TONE_COLORS = Object.freeze({
    gold: '#ffd700',
    silver: '#c0c0c0',
    copper: '#cd7f32',
    green: '#85bb65',
    violet: '#aa88ff',
    crimson: '#ff4466',
    steel: '#aaaaaa',
});
export const ECONOMY_SLOT_DEFAULT_TONE = Object.freeze({
    high: 'gold',
    mid: 'silver',
    low: 'copper',
});
export const ECONOMY_SLOT_DEFAULT_EMOJI = Object.freeze({
    high: '💰',
    mid: '🪙',
    low: '🪙',
});
export const MAX_ECONOMY_ANCHOR_CHARS = 2000;

const SLOT_RANK = Object.freeze({ high: 0, mid: 1, low: 2 });
const MAX_TIERS = 3;
const MAX_UNIT_CHARS = 32;
const MAX_NAME_CHARS = 48;
const MAX_ALIAS_COUNT = 12;
const MAX_EMOJI_CHARS = 12;
const MAX_VALUE = 1_000_000_000;
const MAX_USD_PEG_CHARS = 280;
const MAX_BENCHMARKS_CHARS = 1000;
const MAX_TRADE_RULE_CHARS = 700;

const PREFIX_SYMBOL_RE = /^[$€£¥₹₩₽฿₡₵¢]+$/;
const HAS_WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const PURE_ALPHA_RE = /^[A-Za-z]+$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/g;
const LEADING_BULLET_RE = /^\s*[-*+•–—](?:\s+|(?=[A-Za-z]))/;
const LEADING_EMOJI_RE = /^(?:(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\uFE0F?\u20E3)(?:\uFE0F|\uFE0E|\u200D(?:\p{Extended_Pictographic}|\p{Regional_Indicator})|\p{Emoji_Modifier})*\s*)+/u;
const LEADING_LABEL_RE = /^(Currency|Funds|Coins|Cash|Wealth|Money)\s*:\s*/i;
const RARITY_OR_EQUIPPED_TAG_RE = /\[(?:Common|Uncommon|Rare|Epic|Legendary|Artifact|E)\]/i;
const NUMBER_PATTERN = String.raw`(\d[\d,]*(?:\.\d+)?)`;
const AMOUNT_SEPARATOR_RE = /^(?:[\s,;/+|&]+|\s+and\s+)$/i;

export const ECONOMY_JSON_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        tiers: {
            type: 'array',
            minItems: 1,
            maxItems: 3,
            items: {
                type: 'object',
                properties: {
                    slot: { type: 'string', enum: ['high', 'mid', 'low'] },
                    name: { type: 'string' },
                    unit: { type: 'string' },
                    aliases: { type: 'array', items: { type: 'string' } },
                    emoji: { type: 'string' },
                    value: { type: 'integer', minimum: 1 },
                    prefix: { type: 'boolean' },
                    tone: { type: 'string', enum: ['gold', 'silver', 'copper', 'green', 'violet', 'crimson', 'steel'] },
                },
                required: ['slot', 'name', 'unit', 'emoji', 'value'],
                additionalProperties: false,
            },
        },
        usdPeg: { type: 'string' },
        benchmarks: { type: 'string' },
        tradeRule: { type: 'string' },
    },
    required: ['tiers', 'usdPeg', 'benchmarks', 'tradeRule'],
    additionalProperties: false,
});

function cleanSingleLine(value, maxChars) {
    return String(value ?? '')
        .replace(CONTROL_CHAR_RE, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxChars);
}

function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseLocaleNumber(numStr) {
    const n = Number.parseFloat(String(numStr).replace(/,/g, ''));
    return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function isPrefixCurrencySymbol(unit) {
    return PREFIX_SYMBOL_RE.test(String(unit ?? '').trim());
}

export function normalizeEconomyTier(raw, fallbackSlot = 'low') {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rawSlot = String(raw.slot ?? fallbackSlot ?? 'low').trim().toLowerCase();
    const slot = ECONOMY_TIER_SLOTS.includes(rawSlot) ? rawSlot : (ECONOMY_TIER_SLOTS.includes(fallbackSlot) ? fallbackSlot : 'low');

    const unit = cleanSingleLine(raw.unit, MAX_UNIT_CHARS);
    if (!unit) return null;

    const name = cleanSingleLine(raw.name, MAX_NAME_CHARS) || unit;
    const unitLower = unit.toLowerCase();
    const nameLower = name.toLowerCase();

    const rawAliases = Array.isArray(raw.aliases)
        ? raw.aliases
        : (typeof raw.aliases === 'string' ? raw.aliases.split(/[,;]/) : []);
    const seenAliases = new Set([unitLower, nameLower]);
    const aliases = [];
    for (const candidate of rawAliases) {
        const clean = cleanSingleLine(candidate, MAX_NAME_CHARS);
        if (!clean) continue;
        const lower = clean.toLowerCase();
        if (seenAliases.has(lower)) continue;
        seenAliases.add(lower);
        aliases.push(clean);
        if (aliases.length >= MAX_ALIAS_COUNT) break;
    }

    const emoji = cleanSingleLine(raw.emoji, MAX_EMOJI_CHARS) || ECONOMY_SLOT_DEFAULT_EMOJI[slot];

    const numericValue = Number(raw.value);
    const value = Number.isFinite(numericValue) && numericValue >= 1
        ? Math.min(MAX_VALUE, Math.max(1, Math.round(numericValue)))
        : 1;

    const prefix = typeof raw.prefix === 'boolean' ? raw.prefix : isPrefixCurrencySymbol(unit);

    const rawTone = String(raw.tone ?? '').trim().toLowerCase();
    const tone = Object.hasOwn(ECONOMY_TONE_COLORS, rawTone) ? rawTone : ECONOMY_SLOT_DEFAULT_TONE[slot];

    return {
        slot,
        name,
        unit,
        aliases,
        emoji,
        value,
        prefix,
        tone,
    };
}

export function normalizeEconomySchema(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

    const rawTiersList = [];
    if (Array.isArray(raw.tiers)) {
        for (let i = 0; i < raw.tiers.length; i += 1) {
            const fallback = ECONOMY_TIER_SLOTS[Math.min(i, ECONOMY_TIER_SLOTS.length - 1)];
            rawTiersList.push({ item: raw.tiers[i], fallback });
        }
    } else if (raw.tiers && typeof raw.tiers === 'object') {
        for (const slot of ECONOMY_TIER_SLOTS) {
            if (raw.tiers[slot] && typeof raw.tiers[slot] === 'object') {
                rawTiersList.push({ item: { ...raw.tiers[slot], slot }, fallback: slot });
            }
        }
    }

    const usedSlots = new Set();
    const tiers = [];
    for (const { item, fallback } of rawTiersList) {
        if (tiers.length >= MAX_TIERS) break;
        const normalized = normalizeEconomyTier(item, fallback);
        if (!normalized) continue;
        if (usedSlots.has(normalized.slot)) {
            const nextSlot = ECONOMY_TIER_SLOTS.find(s => !usedSlots.has(s));
            if (!nextSlot) continue;
            normalized.slot = nextSlot;
        }
        usedSlots.add(normalized.slot);
        tiers.push(normalized);
    }

    tiers.sort((a, b) => (b.value - a.value) || ((SLOT_RANK[a.slot] ?? 9) - (SLOT_RANK[b.slot] ?? 9)));

    const usdPeg = cleanSingleLine(raw.usdPeg, MAX_USD_PEG_CHARS);
    const benchmarks = cleanSingleLine(raw.benchmarks, MAX_BENCHMARKS_CHARS);
    const tradeRule = cleanSingleLine(raw.tradeRule, MAX_TRADE_RULE_CHARS);

    if (!tiers.length && !usdPeg && !benchmarks && !tradeRule) {
        return null;
    }

    return {
        version: ECONOMY_SCHEMA_VERSION,
        tiers,
        usdPeg,
        benchmarks,
        tradeRule,
    };
}

export function hasEconomySchemaCurrencies(schema) {
    return Boolean(schema && typeof schema === 'object' && Array.isArray(schema.tiers) && schema.tiers.length > 0);
}

function formatTierRatio(tier, lowestTier) {
    if (!lowestTier || tier === lowestTier) return 'base unit';
    const ratio = tier.value / lowestTier.value;
    const formattedRatio = Number.isInteger(ratio)
        ? ratio.toLocaleString('en-US')
        : ratio.toLocaleString('en-US', { maximumFractionDigits: 2 });
    const upperLabel = tier.prefix ? tier.unit : tier.unit;
    const lowerLabel = lowestTier.unit;
    return `1 ${upperLabel} = ${formattedRatio} ${lowerLabel}`;
}

export function formatEconomyAnchorText(input) {
    if (typeof input === 'string') {
        return input.replace(/\r\n?/g, '\n').trim().slice(0, MAX_ECONOMY_ANCHOR_CHARS);
    }
    const schema = normalizeEconomySchema(input);
    if (!schema) return '';

    const lines = [];
    if (schema.tiers.length) {
        const lowest = schema.tiers[schema.tiers.length - 1];
        const tierDescriptions = schema.tiers.map(tier => {
            const label = tier.unit.toLowerCase() === tier.name.toLowerCase()
                ? tier.name
                : `${tier.name} (${tier.unit})`;
            const head = `${tier.emoji} ${label}`;
            if (schema.tiers.length === 1) return head;
            return `${head} [${formatTierRatio(tier, lowest)}]`;
        });
        const currencyLine = `Currency: ${tierDescriptions.join(' | ')}${schema.usdPeg ? `; ${schema.usdPeg}` : ''}`;
        lines.push(currencyLine);
    } else if (schema.usdPeg) {
        lines.push(`Currency: ${schema.usdPeg}`);
    }
    if (schema.benchmarks) lines.push(`Benchmarks: ${schema.benchmarks}`);
    if (schema.tradeRule) lines.push(`Trade Rule: ${schema.tradeRule}`);

    return lines.join('\n').trim().slice(0, MAX_ECONOMY_ANCHOR_CHARS);
}

export function formatEconomyAnchorPreview(anchorText, schema = null) {
    const normalized = schema ? normalizeEconomySchema(schema) : null;
    if (hasEconomySchemaCurrencies(normalized)) {
        const single = normalized.tiers.length === 1;
        const strip = normalized.tiers.map(tier => {
            const suffix = !single && tier.value > 1 ? ` (${tier.value.toLocaleString('en-US')})` : '';
            return `${tier.emoji} ${tier.unit}${suffix}`;
        }).join(' · ');
        const combined = normalized.usdPeg ? `${strip} — ${normalized.usdPeg}` : strip;
        return combined.length > 56 ? `${combined.slice(0, 55)}…` : combined;
    }
    const clean = String(anchorText || '').trim();
    if (!clean) return 'Not set';
    const firstLine = clean.split(/\r?\n/).find(line => line.trim()) || clean;
    const compact = firstLine.replace(/^Currency:\s*/i, '').trim();
    return compact.length > 56 ? `${compact.slice(0, 55)}…` : compact;
}

export function formatEconomyNotesText(schema) {
    const normalized = normalizeEconomySchema(schema);
    if (!normalized) return '';
    const lines = [];
    if (normalized.benchmarks) lines.push(`Benchmarks: ${normalized.benchmarks}`);
    if (normalized.tradeRule) lines.push(`Trade Rule: ${normalized.tradeRule}`);
    return lines.join('\n');
}

export function parseEconomyNotesText(text) {
    const clean = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    if (!clean) return { benchmarks: '', tradeRule: '' };

    const lines = clean.split('\n');
    let section = null;
    const benchmarksParts = [];
    const tradeRuleParts = [];
    let sawLabel = false;

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const bMatch = line.match(/^Benchmarks\s*:\s*(.*)$/i);
        if (bMatch) {
            sawLabel = true;
            section = 'benchmarks';
            if (bMatch[1].trim()) benchmarksParts.push(bMatch[1].trim());
            continue;
        }
        const tMatch = line.match(/^Trade\s*Rule\s*:\s*(.*)$/i);
        if (tMatch) {
            sawLabel = true;
            section = 'tradeRule';
            if (tMatch[1].trim()) tradeRuleParts.push(tMatch[1].trim());
            continue;
        }
        if (section === 'tradeRule') tradeRuleParts.push(line);
        else benchmarksParts.push(line);
    }

    if (!sawLabel) {
        return {
            benchmarks: cleanSingleLine(clean, MAX_BENCHMARKS_CHARS),
            tradeRule: '',
        };
    }

    return {
        benchmarks: cleanSingleLine(benchmarksParts.join(' '), MAX_BENCHMARKS_CHARS),
        tradeRule: cleanSingleLine(tradeRuleParts.join(' '), MAX_TRADE_RULE_CHARS),
    };
}

export function tierAliasesForInput(tier) {
    if (!tier || typeof tier !== 'object') return '';
    const unitLower = String(tier.unit ?? '').trim().toLowerCase();
    const seen = new Set(unitLower ? [unitLower] : []);
    const out = [];
    for (const item of [tier.name, ...(Array.isArray(tier.aliases) ? tier.aliases : [])]) {
        const clean = String(item ?? '').trim();
        if (!clean) continue;
        const lower = clean.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(clean);
    }
    return out.join(', ');
}

export function parseAliasesInput(unit, rawAliases) {
    const cleanUnit = cleanSingleLine(unit, MAX_UNIT_CHARS);
    const unitLower = cleanUnit.toLowerCase();
    const parts = String(rawAliases ?? '')
        .split(/[,;]/)
        .map(p => cleanSingleLine(p, MAX_NAME_CHARS))
        .filter(Boolean);
    if (!parts.length) {
        return { name: cleanUnit, aliases: [] };
    }
    const name = parts[0];
    const seen = new Set([unitLower, name.toLowerCase()]);
    const aliases = [];
    for (const part of parts.slice(1)) {
        const lower = part.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        aliases.push(part);
        if (aliases.length >= MAX_ALIAS_COUNT) break;
    }
    return { name, aliases };
}

function buildTokenPattern(token) {
    const trimmed = String(token ?? '').trim();
    if (!trimmed) return null;
    const isSymbolOnly = !HAS_WORD_CHAR_RE.test(trimmed);
    if (isSymbolOnly) {
        return {
            source: escapeRegExp(trimmed),
            isSymbolOnly: true,
        };
    }
    const words = trimmed.split(/\s+/);
    const patternParts = words.map((word, idx) => {
        const isLast = idx === words.length - 1;
        if (isLast && PURE_ALPHA_RE.test(word) && word.length >= 3) {
            const lower = word.toLowerCase();
            if (lower.endsWith('s') && !lower.endsWith('ss')) {
                return `${escapeRegExp(word.slice(0, -1))}s?`;
            }
            if (!lower.endsWith('s')) {
                return `${escapeRegExp(word)}s?`;
            }
        }
        return escapeRegExp(word);
    });
    return {
        source: patternParts.join(String.raw`\s+`),
        isSymbolOnly: false,
    };
}

function stripLeadingEmojis(str) {
    return String(str ?? '').replace(LEADING_EMOJI_RE, '');
}

function rangesOverlap(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd && bStart < aEnd;
}

export function compileEconomyCurrencyMatcher(rawSchema) {
    const schema = normalizeEconomySchema(rawSchema);
    if (!hasEconomySchemaCurrencies(schema)) return null;

    const tiers = schema.tiers;
    const tokenEntries = [];
    const seenTokens = new Set();

    for (const tier of tiers) {
        const candidates = [tier.unit, tier.name, ...(tier.aliases || [])];
        for (const candidate of candidates) {
            const clean = String(candidate ?? '').trim();
            if (!clean) continue;
            const key = `${tier.slot}::${clean.toLowerCase()}`;
            if (seenTokens.has(key)) continue;
            seenTokens.add(key);
            const built = buildTokenPattern(clean);
            if (!built) continue;
            tokenEntries.push({
                raw: clean,
                length: clean.length,
                tier,
                ...built,
            });
        }
    }

    // Longer tokens first so multi-word names ("Silver Marks") beat shorter tokens ("Marks").
    tokenEntries.sort((a, b) => (b.length - a.length) || (b.tier.value - a.tier.value));

    const matchers = tokenEntries.map(entry => {
        if (entry.isSymbolOnly) {
            return {
                tier: entry.tier,
                prefixRx: new RegExp(`${entry.source}\\s*${NUMBER_PATTERN}(?![A-Za-z0-9])`, 'gi'),
                suffixRx: new RegExp(`${NUMBER_PATTERN}\\s*${entry.source}(?![A-Za-z0-9])`, 'gi'),
            };
        }
        return {
            tier: entry.tier,
            prefixRx: null,
            suffixRx: new RegExp(`${NUMBER_PATTERN}\\s*(?<![A-Za-z0-9])(?:${entry.source})(?![A-Za-z0-9])`, 'gi'),
        };
    });

    function findMatches(text) {
        const str = String(text ?? '');
        if (!str) return [];
        const accepted = [];

        const tryAccept = (start, end, num, tier) => {
            for (const existing of accepted) {
                if (rangesOverlap(start, end, existing.start, existing.end)) return;
            }
            accepted.push({ start, end, num, tier });
        };

        for (const entry of matchers) {
            if (entry.prefixRx) {
                entry.prefixRx.lastIndex = 0;
                let m;
                while ((m = entry.prefixRx.exec(str)) !== null) {
                    const num = parseLocaleNumber(m[1]);
                    tryAccept(m.index, m.index + m[0].length, num, entry.tier);
                }
            }
            if (entry.suffixRx) {
                entry.suffixRx.lastIndex = 0;
                let m;
                while ((m = entry.suffixRx.exec(str)) !== null) {
                    const num = parseLocaleNumber(m[1]);
                    tryAccept(m.index, m.index + m[0].length, num, entry.tier);
                }
            }
        }

        accepted.sort((a, b) => a.start - b.start);
        return accepted;
    }

    function parseAmount(text) {
        const matches = findMatches(text);
        if (!matches.length) {
            return { matched: false, totalBase: 0, tiersMatched: [], primaryTier: null };
        }
        let totalBase = 0;
        const tiersSeen = new Set();
        const tiersMatched = [];
        let primaryTier = matches[0].tier;
        for (const m of matches) {
            totalBase += m.num * m.tier.value;
            if (!tiersSeen.has(m.tier.slot)) {
                tiersSeen.add(m.tier.slot);
                tiersMatched.push(m.tier);
            }
            if (m.tier.value > primaryTier.value) {
                primaryTier = m.tier;
            }
        }
        return { matched: true, totalBase, tiersMatched, primaryTier, matches };
    }

    function matchWorth(worthText) {
        const parsed = parseAmount(worthText);
        if (!parsed.matched) {
            return { matched: false, totalBase: 0, primaryTier: null, color: '', emoji: '' };
        }
        return {
            matched: true,
            totalBase: parsed.totalBase,
            primaryTier: parsed.primaryTier,
            color: ECONOMY_TONE_COLORS[parsed.primaryTier.tone] || ECONOMY_TONE_COLORS.gold,
            emoji: parsed.primaryTier.emoji,
        };
    }

    function matchBareCurrencyLine(line) {
        const raw = String(line ?? '').trim().replace(LEADING_BULLET_RE, '').trim();
        if (!raw || raw.includes('(') || RARITY_OR_EQUIPPED_TAG_RE.test(raw)) {
            return { matched: false };
        }
        let rest = stripLeadingEmojis(raw).trim();
        let label = '';
        const labelMatch = rest.match(LEADING_LABEL_RE);
        if (labelMatch) {
            label = `${labelMatch[1]}:`;
            rest = stripLeadingEmojis(rest.slice(labelMatch[0].length)).trim();
        }
        if (!rest) return { matched: false };

        const parsed = parseAmount(rest);
        if (!parsed.matched) return { matched: false };

        // Verify the entire remaining text is strictly currency amounts + allowed separators.
        let cursor = 0;
        for (const m of parsed.matches) {
            const gap = rest.slice(cursor, m.start);
            if (cursor === 0) {
                if (gap.trim() !== '') return { matched: false };
            } else if (!AMOUNT_SEPARATOR_RE.test(gap)) {
                return { matched: false };
            }
            cursor = m.end;
        }
        if (rest.slice(cursor).trim() !== '') return { matched: false };

        const primaryTier = parsed.primaryTier;
        return {
            matched: true,
            totalBase: parsed.totalBase,
            primaryTier,
            color: ECONOMY_TONE_COLORS[primaryTier.tone] || ECONOMY_TONE_COLORS.gold,
            emoji: primaryTier.emoji,
            label,
            amountText: rest,
        };
    }

    function formatTotal(totalBase) {
        if (!(totalBase > 0)) return { text: '', emoji: '', color: '' };
        const roundedTotal = Math.round(totalBase * 100) / 100;

        if (tiers.length === 1) {
            const t = tiers[0];
            const amt = roundedTotal / t.value;
            const isWhole = Math.abs(amt - Math.round(amt)) < 1e-6;
            const formatted = amt.toLocaleString('en-US', {
                minimumFractionDigits: isWhole ? 0 : 2,
                maximumFractionDigits: 2,
            });
            return {
                text: t.prefix ? `${t.unit}${formatted}` : `${formatted} ${t.unit}`,
                emoji: t.emoji,
                color: ECONOMY_TONE_COLORS[t.tone] || ECONOMY_TONE_COLORS.gold,
            };
        }

        if (tiers.length === 2 && tiers[0].prefix && tiers[0].value === 100 && tiers[1].value === 1) {
            const amt = roundedTotal / 100;
            const isWhole = Math.abs(roundedTotal - Math.round(roundedTotal / 100) * 100) < 1e-6;
            const formatted = amt.toLocaleString('en-US', {
                minimumFractionDigits: isWhole ? 0 : 2,
                maximumFractionDigits: 2,
            });
            const t = tiers[0];
            return {
                text: `${t.unit}${formatted}`,
                emoji: t.emoji,
                color: ECONOMY_TONE_COLORS[t.tone] || ECONOMY_TONE_COLORS.gold,
            };
        }

        let remaining = roundedTotal;
        const parts = [];
        let topUsedTier = null;
        for (let i = 0; i < tiers.length; i += 1) {
            const t = tiers[i];
            const isLast = i === tiers.length - 1;
            let count = 0;
            if (isLast) {
                count = Math.round((remaining / t.value) * 100) / 100;
                remaining = 0;
            } else {
                count = Math.floor((remaining + 1e-9) / t.value);
                remaining = Math.round((remaining - count * t.value) * 100) / 100;
            }
            if (count > 0) {
                if (!topUsedTier) topUsedTier = t;
                const isWhole = Math.abs(count - Math.round(count)) < 1e-6;
                const formatted = count.toLocaleString('en-US', {
                    minimumFractionDigits: isWhole ? 0 : 2,
                    maximumFractionDigits: 2,
                });
                parts.push(t.prefix ? `${t.unit}${formatted}` : `${formatted} ${t.unit}`);
            }
        }

        const badgeTier = topUsedTier || tiers[0];
        return {
            text: parts.join(', '),
            emoji: badgeTier.emoji,
            color: ECONOMY_TONE_COLORS[badgeTier.tone] || ECONOMY_TONE_COLORS.gold,
        };
    }

    return {
        schema,
        tiers,
        parseAmount,
        matchWorth,
        matchBareCurrencyLine,
        formatTotal,
    };
}
