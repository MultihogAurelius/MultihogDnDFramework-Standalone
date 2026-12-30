import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_EVIDENCE_ROOT = path.resolve(SCRIPT_DIR, '../docs/spatial-navigation-evidence');
export const MANIFEST_SCHEMA_VERSION = 1;
export const RUN_META_SCHEMA_VERSION = 1;

const IGNORED_SEGMENTS = new Set(['node_modules', '.tmp']);
const COMMITTED_BASENAMES = new Set(['report.md', 'run-meta.json']);

export function toPosixPath(value) {
    return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isIgnoredRelativePath(relPath) {
    const posix = toPosixPath(relPath);
    if (!posix || posix === 'manifest.json') return true;
    const parts = posix.split('/');
    if (parts.some(seg => IGNORED_SEGMENTS.has(seg))) return true;
    const base = parts.at(-1) || '';
    if (/\.sqlite3(?:-.*)?$/i.test(base)) return true;
    return false;
}

export function isCommittedArtifact(relPath) {
    const base = path.posix.basename(toPosixPath(relPath));
    return COMMITTED_BASENAMES.has(base);
}

function stableSortObject(value) {
    if (Array.isArray(value)) return value.map(stableSortObject);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(value).sort()) {
        if (value[key] !== undefined) out[key] = stableSortObject(value[key]);
    }
    return out;
}

export function formatCanonicalJson(value) {
    return JSON.stringify(stableSortObject(value), null, 2) + '\n';
}

export function hashFileSha256(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        stream.on('data', chunk => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', reject);
    });
}

export function computeTreeHash(artifacts) {
    const evidenceItems = [...(artifacts || [])]
        .filter(item => item && typeof item.path === 'string' && typeof item.sha256 === 'string')
        .filter(item => item.path.endsWith('.jsonl') || item.path === 'report.md' || item.path === 'prose-review.json' || item.path === 'failure-index.json')
        .sort((a, b) => a.path.localeCompare(b.path));
    const lines = evidenceItems.map(item => `${toPosixPath(item.path)}\0${item.sha256}\n`).join('');
    return crypto.createHash('sha256').update(lines, 'utf8').digest('hex');
}

export function captureGitProvenance(cwd = path.resolve(SCRIPT_DIR, '..')) {
    let revision = null;
    let dirtyPaths = [];
    let diffSha256 = null;
    try {
        revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    } catch {
        revision = null;
    }
    try {
        const status = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        dirtyPaths = status.split(/\r?\n/).filter(Boolean).map(line => toPosixPath(line.slice(3).trim())).sort();
    } catch {
        dirtyPaths = [];
    }
    const dirty = dirtyPaths.length > 0;
    if (dirty) {
        try {
            const diff = execFileSync('git', ['diff'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            diffSha256 = crypto.createHash('sha256').update(diff, 'utf8').digest('hex');
        } catch {
            diffSha256 = null;
        }
    }
    return { revision, dirty, diffSha256, dirtyPaths };
}

export function writeRunMeta(outputDir, meta) {
    const normalized = {
        schemaVersion: RUN_META_SCHEMA_VERSION,
        ...meta,
    };
    const filePath = path.join(outputDir, 'run-meta.json');
    fs.writeFileSync(filePath, formatCanonicalJson(normalized), 'utf8');
    return filePath;
}

function collectFilesRecursive(dir, baseDir, out = []) {
    let entries;
    try {
        entries = fs.readdirSync(dir);
    } catch {
        return out;
    }
    entries.sort();
    for (const name of entries) {
        const full = path.join(dir, name);
        let stat;
        try {
            stat = fs.lstatSync(full);
        } catch {
            continue;
        }
        if (stat.isSymbolicLink()) continue;
        const rel = toPosixPath(path.relative(baseDir, full));
        if (isIgnoredRelativePath(rel)) continue;
        if (stat.isDirectory()) {
            collectFilesRecursive(full, baseDir, out);
        } else if (stat.isFile()) {
            out.push({ abs: full, rel, bytes: stat.size });
        }
    }
    return out;
}

function inferKind(dirName, files) {
    if (dirName.startsWith('shadow-spatial-') || files.some(f => f.rel === 'shadow-evidence.jsonl')) {
        return 'shadow-replay';
    }
    if (dirName.includes('corpus') || dirName.includes('deterministic')) {
        return 'corpus';
    }
    return 'navigation-campaign';
}

function safeReadJson(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
        return null;
    }
}

export async function emitManifest({ root = DEFAULT_EVIDENCE_ROOT } = {}) {
    const resolvedRoot = path.resolve(root);
    const existingManifest = safeReadJson(path.join(resolvedRoot, 'manifest.json'));
    const existingById = new Map((existingManifest?.entries || []).map(entry => [entry.id, entry]));

    let topNames = [];
    try {
        topNames = fs.readdirSync(resolvedRoot).sort();
    } catch (err) {
        throw new Error(`Evidence root not readable: ${resolvedRoot}: ${err.message}`);
    }

    const entries = [];
    for (const name of topNames) {
        const dirPath = path.join(resolvedRoot, name);
        let stat;
        try {
            stat = fs.lstatSync(dirPath);
        } catch {
            continue;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
        if (IGNORED_SEGMENTS.has(name)) continue;

        const files = collectFilesRecursive(dirPath, dirPath);
        if (!files.length) continue;

        const runMeta = safeReadJson(path.join(dirPath, 'run-meta.json'));
        const prev = existingById.get(name);
        const artifacts = [];
        for (const file of files) {
            const sha256 = await hashFileSha256(file.abs);
            artifacts.push({
                path: toPosixPath(file.rel),
                bytes: file.bytes,
                sha256,
                committed: isCommittedArtifact(file.rel),
            });
        }
        artifacts.sort((a, b) => a.path.localeCompare(b.path));

        const kind = runMeta?.kind || prev?.kind || inferKind(name, files);
        const entry = {
            id: runMeta?.id || name,
            kind,
            localPath: toPosixPath(name),
            revision: runMeta?.revision ?? prev?.revision ?? null,
            dirty: runMeta?.dirty ?? prev?.dirty ?? null,
            model: runMeta?.model ?? prev?.model ?? null,
            settings: runMeta?.settings ?? prev?.settings ?? null,
            seeds: runMeta?.seeds ?? prev?.seeds ?? null,
            runs: runMeta?.runs ?? prev?.runs ?? null,
            retries: runMeta?.retries ?? prev?.retries ?? null,
            reproduce: runMeta?.reproduce ?? prev?.reproduce ?? null,
            artifacts,
            summary: runMeta?.summary ?? prev?.summary ?? null,
            verdict: runMeta?.verdict ?? prev?.verdict ?? null,
            docRefs: Array.isArray(runMeta?.docRefs)
                ? runMeta.docRefs
                : (Array.isArray(prev?.docRefs) ? prev.docRefs : []),
            metaSource: runMeta ? 'run-meta.json' : 'backfilled',
        };
        if (kind === 'corpus') {
            entry.treeHash = computeTreeHash(artifacts);
        }
        entries.push(entry);
    }

    entries.sort((a, b) => a.id.localeCompare(b.id));
    const manifest = {
        schemaVersion: MANIFEST_SCHEMA_VERSION,
        generatedBy: 'scripts/verify-spatial-evidence.js --emit',
        entries,
    };
    const manifestPath = path.join(resolvedRoot, 'manifest.json');
    fs.writeFileSync(manifestPath, formatCanonicalJson(manifest), 'utf8');
    return { manifestPath, manifest };
}

function validateManifestSchema(manifest) {
    const errors = [];
    if (!manifest || typeof manifest !== 'object') {
        errors.push('Manifest must be a JSON object.');
        return errors;
    }
    if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
        errors.push(`Unsupported schemaVersion: ${manifest.schemaVersion}`);
    }
    if (!Array.isArray(manifest.entries)) {
        errors.push('Manifest entries must be an array.');
        return errors;
    }
    const ids = new Set();
    for (const [idx, entry] of manifest.entries.entries()) {
        if (!entry || typeof entry !== 'object') {
            errors.push(`entries[${idx}] must be an object.`);
            continue;
        }
        if (typeof entry.id !== 'string' || !entry.id) {
            errors.push(`entries[${idx}].id must be a non-empty string.`);
        } else if (ids.has(entry.id)) {
            errors.push(`Duplicate entry id: ${entry.id}`);
        } else {
            ids.add(entry.id);
        }
        if (typeof entry.localPath !== 'string' || !entry.localPath) {
            errors.push(`entries[${idx}].localPath must be a non-empty string.`);
        }
        if (!Array.isArray(entry.artifacts)) {
            errors.push(`entries[${idx}].artifacts must be an array.`);
        } else {
            for (const [aIdx, art] of entry.artifacts.entries()) {
                if (!art || typeof art.path !== 'string' || !art.path) {
                    errors.push(`entries[${idx}].artifacts[${aIdx}].path invalid.`);
                }
                if (typeof art.bytes !== 'number' || !Number.isInteger(art.bytes) || art.bytes < 0) {
                    errors.push(`entries[${idx}].artifacts[${aIdx}].bytes invalid.`);
                }
                if (typeof art.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(art.sha256)) {
                    errors.push(`entries[${idx}].artifacts[${aIdx}].sha256 invalid.`);
                }
                if (typeof art.committed !== 'boolean') {
                    errors.push(`entries[${idx}].artifacts[${aIdx}].committed must be boolean.`);
                }
            }
        }
    }
    return errors;
}

export async function checkManifest({ root = DEFAULT_EVIDENCE_ROOT, strict = false } = {}) {
    const resolvedRoot = path.resolve(root);
    const manifestPath = path.join(resolvedRoot, 'manifest.json');
    const manifest = safeReadJson(manifestPath);
    if (!manifest) {
        return {
            ok: false,
            errors: [`Manifest missing or invalid JSON: ${toPosixPath(manifestPath)}`],
            missingLocal: [],
            unlistedFiles: [],
            checkedArtifacts: 0,
            entryCount: 0,
        };
    }

    const errors = validateManifestSchema(manifest);
    const missingLocal = [];
    const listedFiles = new Set();
    let checkedArtifacts = 0;

    for (const entry of manifest.entries || []) {
        const entryDir = path.join(resolvedRoot, entry.localPath);
        for (const art of entry.artifacts || []) {
            const relFromRoot = toPosixPath(path.posix.join(toPosixPath(entry.localPath), toPosixPath(art.path)));
            listedFiles.add(relFromRoot);
            const abs = path.join(entryDir, art.path);
            let stat;
            try {
                stat = fs.lstatSync(abs);
            } catch {
                if (art.committed) {
                    errors.push(`Missing committed artifact: ${relFromRoot}`);
                } else {
                    missingLocal.push(relFromRoot);
                }
                continue;
            }
            if (stat.isSymbolicLink() || !stat.isFile()) {
                errors.push(`Artifact is not a regular file: ${relFromRoot}`);
                continue;
            }
            checkedArtifacts++;
            if (stat.size !== art.bytes) {
                errors.push(`Byte size mismatch for ${relFromRoot}: expected ${art.bytes}, got ${stat.size}`);
                continue;
            }
            const actualSha = await hashFileSha256(abs);
            if (actualSha !== art.sha256) {
                errors.push(`SHA-256 mismatch for ${relFromRoot}: expected ${art.sha256}, got ${actualSha}`);
            }
        }
    }

    const unlistedFiles = [];
    if (strict) {
        const allFiles = collectFilesRecursive(resolvedRoot, resolvedRoot);
        for (const file of allFiles) {
            if (!listedFiles.has(file.rel)) {
                unlistedFiles.push(file.rel);
            }
        }
        for (const rel of unlistedFiles) {
            errors.push(`Unlisted file under evidence root: ${rel}`);
        }
    }

    return {
        ok: errors.length === 0,
        errors,
        missingLocal,
        unlistedFiles,
        checkedArtifacts,
        entryCount: (manifest.entries || []).length,
    };
}

async function main() {
    let parsed;
    try {
        parsed = parseArgs({
            options: {
                emit: { type: 'boolean' },
                check: { type: 'boolean' },
                strict: { type: 'boolean' },
                root: { type: 'string', default: DEFAULT_EVIDENCE_ROOT },
                json: { type: 'boolean' },
            },
        });
    } catch (err) {
        console.error(err.message);
        process.exit(2);
    }
    const { values } = parsed;
    if (!values.emit && !values.check) {
        console.error('Usage: node scripts/verify-spatial-evidence.js (--emit | --check) [--strict] [--root <dir>] [--json]');
        process.exit(2);
    }

    if (values.emit) {
        const { manifestPath, manifest } = await emitManifest({ root: values.root });
        if (values.json) {
            console.log(JSON.stringify({ ok: true, action: 'emit', manifestPath: toPosixPath(manifestPath), entries: manifest.entries.length }));
        } else {
            console.log(`Wrote ${manifest.entries.length} entries to ${toPosixPath(manifestPath)}`);
        }
    }

    if (values.check) {
        const result = await checkManifest({ root: values.root, strict: Boolean(values.strict) });
        if (values.json) {
            console.log(JSON.stringify(result, null, 2));
        } else if (result.ok) {
            console.log(`Evidence manifest OK (${result.entryCount} entries, ${result.checkedArtifacts} artifacts verified, ${result.missingLocal.length} missing local).`);
        } else {
            console.error(`Evidence manifest FAILED (${result.errors.length} error(s)):`);
            for (const err of result.errors) console.error('  - ' + err);
        }
        if (!result.ok) process.exit(1);
    }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    main().catch(err => {
        console.error(err);
        process.exit(1);
    });
}
