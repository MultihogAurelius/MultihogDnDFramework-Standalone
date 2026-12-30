import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkManifest, emitManifest, writeRunMeta } from '../scripts/verify-spatial-evidence.js';

function makeTempRoot() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'mh-evidence-manifest-'));
}

function collectKeys(value, found = new Set()) {
    if (Array.isArray(value)) {
        for (const item of value) collectKeys(item, found);
    } else if (value && typeof value === 'object') {
        for (const [key, val] of Object.entries(value)) {
            found.add(key);
            collectKeys(val, found);
        }
    }
    return found;
}

describe('verify-spatial-evidence manifest', () => {
    let root;

    beforeEach(() => {
        root = makeTempRoot();
        const runA = path.join(root, 'run-a');
        fs.mkdirSync(runA, { recursive: true });
        fs.writeFileSync(path.join(runA, 'report.md'), '# Run A\n', 'utf8');
        fs.writeFileSync(path.join(runA, 'evidence.jsonl'), '{"type":"turn"}\n', 'utf8');
        writeRunMeta(runA, {
            id: 'run-a',
            kind: 'navigation-campaign',
            revision: 'abc1234',
            dirty: false,
            model: 'test-model',
            settings: { slots: 1, context: 65536, reasoningEffort: 'high', uncapped: true },
            seeds: [42],
            runs: 1,
            retries: 1,
            reproduce: 'node scripts/test-spatial-navigation-prompt.js --case cathedral --output run-a',
            summary: { agreeMapped: '1/1' },
            verdict: 'inconclusive',
        });
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('--emit is deterministic and idempotent with sorted keys', async () => {
        const first = await emitManifest({ root });
        const bytes1 = fs.readFileSync(first.manifestPath, 'utf8');
        const second = await emitManifest({ root });
        const bytes2 = fs.readFileSync(second.manifestPath, 'utf8');

        expect(bytes2).toBe(bytes1);
        expect(bytes1.endsWith('\n')).toBe(true);
        const parsed = JSON.parse(bytes1);
        expect(parsed.entries.map(e => e.id)).toEqual(['run-a']);
        const keys = collectKeys(parsed);
        expect(keys.has('prompt')).toBe(false);
        expect(keys.has('reasoning')).toBe(false);
        expect(keys.has('choices')).toBe(false);
    });

    test('--check detects tampered bytes', async () => {
        await emitManifest({ root });
        fs.writeFileSync(path.join(root, 'run-a', 'report.md'), '# Run X\n', 'utf8');
        const res = await checkManifest({ root });
        expect(res.ok).toBe(false);
        expect(res.errors.some(e => e.includes('run-a/report.md'))).toBe(true);
    });

    test('--check allows missing local (committed: false) artifacts', async () => {
        await emitManifest({ root });
        fs.rmSync(path.join(root, 'run-a', 'evidence.jsonl'));
        const res = await checkManifest({ root });
        expect(res.ok).toBe(true);
        expect(res.missingLocal).toEqual(['run-a/evidence.jsonl']);
    });

    test('--check fails on missing committed: true artifact', async () => {
        await emitManifest({ root });
        fs.rmSync(path.join(root, 'run-a', 'report.md'));
        const res = await checkManifest({ root });
        expect(res.ok).toBe(false);
        expect(res.errors.some(e => e.includes('Missing committed artifact: run-a/report.md'))).toBe(true);
    });

    test('--strict fails on unlisted file while non-strict passes', async () => {
        await emitManifest({ root });
        fs.writeFileSync(path.join(root, 'run-a', 'extra.txt'), 'unlisted', 'utf8');
        const lenient = await checkManifest({ root, strict: false });
        expect(lenient.ok).toBe(true);
        const strict = await checkManifest({ root, strict: true });
        expect(strict.ok).toBe(false);
        expect(strict.unlistedFiles).toEqual(['run-a/extra.txt']);
    });

    test('--emit normalizes paths and ignores sqlite / .tmp files', async () => {
        fs.writeFileSync(path.join(root, 'run-a', 'disposable.sqlite3'), 'fake', 'utf8');
        fs.mkdirSync(path.join(root, 'run-a', '.tmp'), { recursive: true });
        fs.writeFileSync(path.join(root, 'run-a', '.tmp', 'scratch.txt'), 'fake', 'utf8');
        const { manifest } = await emitManifest({ root });
        const paths = manifest.entries[0].artifacts.map(a => a.path);
        expect(paths.every(p => !p.includes('\\'))).toBe(true);
        expect(paths).not.toContain('disposable.sqlite3');
        expect(paths.some(p => p.startsWith('.tmp/'))).toBe(false);
    });

    test('test-spatial-navigation-prompt.js --dry-run does not write run-meta.json', () => {
        const outDir = path.join(root, 'dry-nav');
        execFileSync(process.execPath, [
            'scripts/test-spatial-navigation-prompt.js',
            '--dry-run',
            '--case', 'cathedral-sanctum-reload',
            '--output', outDir,
        ], { cwd: path.resolve(process.cwd(), '..'), stdio: 'pipe' });
        expect(fs.existsSync(path.join(outDir, 'run-meta.json'))).toBe(false);
    });

    test('test-shadow-spatial-prompt.js --dry-run does not write run-meta.json', () => {
        const outDir = path.join(root, 'dry-shadow');
        const corpusDir = path.join(root, 'sample-corpus');
        fs.mkdirSync(corpusDir, { recursive: true });
        fs.writeFileSync(path.join(corpusDir, 'evidence.jsonl'), JSON.stringify({
            type: 'run-start',
            revision: 'abc1234',
        }) + '\n', 'utf8');
        try {
            execFileSync(process.execPath, [
                'scripts/test-shadow-spatial-prompt.js',
                '--dry-run',
                '--corpus', corpusDir,
                '--output', outDir,
            ], { cwd: path.resolve(process.cwd(), '..'), stdio: 'pipe' });
        } catch {
            // Empty corpus exits nonzero ("No turns matched filters"), still must not write run-meta.json.
        }
        expect(fs.existsSync(path.join(outDir, 'run-meta.json'))).toBe(false);
    });
});
