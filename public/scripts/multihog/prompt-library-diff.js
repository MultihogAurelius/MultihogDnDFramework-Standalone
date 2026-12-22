/**
 * Pure line-based diff engine for comparing live prompts against factory defaults.
 * Zero browser or Node dependencies.
 */

const MAX_LCS_CELLS = 4_000_000;

function splitLines(text) {
    const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
    if (normalized === '') return [];
    return normalized.split('\n');
}

/**
 * Compute a compact line diff with surrounding context hunks.
 * Falls back to a linear prefix/suffix diff when inputs are unusually huge.
 * @param {string} baselineText
 * @param {string} currentText
 * @param {{ contextLines?: number }} [options]
 */
export function computeLineDiff(baselineText, currentText, { contextLines = 3 } = {}) {
    const a = splitLines(baselineText);
    const b = splitLines(currentText);
    if (a.length === b.length && a.every((line, i) => line === b[i])) {
        return { identical: true, addedCount: 0, removedCount: 0, hunks: [] };
    }

    // Trim shared prefix and suffix to keep LCS minimal and fast.
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (
        suffix < a.length - prefix
        && suffix < b.length - prefix
        && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) suffix++;

    const aMid = a.slice(prefix, a.length - suffix);
    const bMid = b.slice(prefix, b.length - suffix);
    const ops = [];

    for (let i = 0; i < prefix; i++) {
        ops.push({ type: 'context', oldLine: i + 1, newLine: i + 1, text: a[i] });
    }

    if (aMid.length * bMid.length <= MAX_LCS_CELLS) {
        const m = aMid.length;
        const n = bMid.length;
        const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
        for (let i = m - 1; i >= 0; i--) {
            for (let j = n - 1; j >= 0; j--) {
                dp[i][j] = aMid[i] === bMid[j]
                    ? dp[i + 1][j + 1] + 1
                    : Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
        let i = 0;
        let j = 0;
        while (i < m || j < n) {
            if (i < m && j < n && aMid[i] === bMid[j]) {
                ops.push({ type: 'context', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: aMid[i] });
                i++;
                j++;
            } else if (i < m && (j === n || dp[i + 1][j] >= dp[i][j + 1])) {
                ops.push({ type: 'remove', oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
                i++;
            } else {
                ops.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
                j++;
            }
        }
    } else {
        for (let i = 0; i < aMid.length; i++) {
            ops.push({ type: 'remove', oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
        }
        for (let j = 0; j < bMid.length; j++) {
            ops.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
        }
    }

    for (let s = 0; s < suffix; s++) {
        const ai = a.length - suffix + s;
        const bi = b.length - suffix + s;
        ops.push({ type: 'context', oldLine: ai + 1, newLine: bi + 1, text: a[ai] });
    }

    let addedCount = 0;
    let removedCount = 0;
    const changeIndices = [];
    for (let k = 0; k < ops.length; k++) {
        if (ops[k].type === 'add') { addedCount++; changeIndices.push(k); }
        else if (ops[k].type === 'remove') { removedCount++; changeIndices.push(k); }
    }

    if (!changeIndices.length) {
        return { identical: true, addedCount: 0, removedCount: 0, hunks: [] };
    }

    // Group changes into context hunks.
    const ranges = [];
    for (const idx of changeIndices) {
        const start = Math.max(0, idx - contextLines);
        const end = Math.min(ops.length - 1, idx + contextLines);
        const prev = ranges.at(-1);
        if (prev && start <= prev.end + 1) prev.end = Math.max(prev.end, end);
        else ranges.push({ start, end });
    }

    const hunks = ranges.map(range => {
        const lines = ops.slice(range.start, range.end + 1);
        return { lines };
    });

    return { identical: false, addedCount, removedCount, hunks };
}

function defaultEscape(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** Render a computed diff into safe HTML rows. */
export function renderDiffHtml(diff, escapeHtml = defaultEscape) {
    if (!diff || diff.identical) {
        return '<div class="rt-pl-diff-empty">Matches factory default verbatim.</div>';
    }
    const header = `<div class="rt-pl-diff-summary"><span class="rt-pl-diff-stat-add">+${diff.addedCount} added</span> <span class="rt-pl-diff-stat-remove">−${diff.removedCount} removed</span></div>`;
    const body = diff.hunks.map((hunk, hunkIdx) => {
        const rows = hunk.lines.map(line => {
            const cls = line.type === 'add' ? 'rt-pl-diff-add' : line.type === 'remove' ? 'rt-pl-diff-remove' : 'rt-pl-diff-context';
            const sign = line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' ';
            const oldNum = line.oldLine ?? '';
            const newNum = line.newLine ?? '';
            return `<div class="rt-pl-diff-line ${cls}"><span class="rt-pl-diff-ln">${oldNum}</span><span class="rt-pl-diff-ln">${newNum}</span><span class="rt-pl-diff-sign">${sign}</span><span class="rt-pl-diff-text">${escapeHtml(line.text)}</span></div>`;
        }).join('');
        const divider = hunkIdx > 0 ? '<div class="rt-pl-diff-hunk">⋯</div>' : '';
        return divider + rows;
    }).join('');
    return `${header}<div class="rt-pl-diff-table">${body}</div>`;
}
